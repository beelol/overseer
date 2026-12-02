//! Registration plans and fail-closed ownership receipts for gateway advertisers.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Registration {
    pub program: String,
    pub args: Vec<String>,
}

pub(super) fn registration(
    instance: Option<&str>,
    host: &str,
    port: u16,
    fingerprint: &str,
    macos: bool,
) -> Registration {
    let name = match instance {
        Some(instance) => format!("Overseer {instance} on {host}"),
        None => format!("Overseer on {host}"),
    };
    let service = if instance.is_some() {
        "_overseer-dev._tcp"
    } else {
        "_overseer._tcp"
    };
    let mut args = vec![if macos { "-R" } else { "-s" }.into(), name, service.into()];
    if macos {
        args.push("local".into());
    }
    args.extend([port.to_string(), format!("fp={fingerprint}")]);
    if let Some(instance) = instance {
        args.push(format!("inst={instance}"));
    }
    Registration {
        program: if macos {
            "/usr/bin/dns-sd"
        } else {
            "avahi-publish"
        }
        .into(),
        args,
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Receipt {
    v: u8,
    pub pid: i32,
    instance: Option<String>,
    port: u16,
    fingerprint: String,
    registration: Registration,
    started: String,
}
#[derive(Clone, Debug)]
pub(super) struct Process {
    pub started: String,
    pub command: String,
}
const MAX_RECEIPT: usize = 4096;
fn receipt_path(pid_path: &Path) -> std::path::PathBuf {
    pid_path.with_extension("json")
}
fn bounded_read(path: &Path, limit: usize) -> Option<Vec<u8>> {
    if !fs::symlink_metadata(path).ok()?.file_type().is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= limit).then_some(bytes)
}
fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::other("missing receipt filename"))?
        .to_string_lossy();
    let temp = path.with_file_name(format!(
        "{name}.{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
pub(super) fn process(pid: i32) -> Option<Process> {
    if pid <= 1 {
        return None;
    }
    let read = |field: &str| -> Option<String> {
        let output = std::process::Command::new("/bin/ps")
            .args(["-ww", "-o", field, "-p", &pid.to_string()])
            .output()
            .ok()?;
        if !output.status.success() || output.stdout.len() > MAX_RECEIPT {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?.trim().to_owned();
        (!text.is_empty()).then_some(text)
    };
    Some(Process {
        started: read("lstart=")?,
        command: read("command=")?,
    })
}
pub(super) fn remember(
    pid_path: &Path,
    pid: i32,
    instance: Option<&str>,
    port: u16,
    fingerprint: &str,
    registration: Registration,
) -> io::Result<()> {
    let current =
        process(pid).ok_or_else(|| io::Error::other("advertiser process identity unavailable"))?;
    let receipt = Receipt {
        v: 1,
        pid,
        instance: instance.map(str::to_owned),
        port,
        fingerprint: fingerprint.into(),
        registration,
        started: current.started,
    };
    let bytes = serde_json::to_vec(&receipt).map_err(io::Error::other)?;
    if bytes.len() > MAX_RECEIPT {
        return Err(io::Error::other("advertiser receipt exceeds bound"));
    }
    atomic_write(&receipt_path(pid_path), &bytes)?;
    atomic_write(pid_path, pid.to_string().as_bytes())
}
pub(super) fn load(pid_path: &Path) -> Option<Receipt> {
    let pid = std::str::from_utf8(&bounded_read(pid_path, 32)?)
        .ok()?
        .trim()
        .parse::<i32>()
        .ok()?;
    let receipt: Receipt =
        serde_json::from_slice(&bounded_read(&receipt_path(pid_path), MAX_RECEIPT)?).ok()?;
    (pid > 1
        && receipt.v == 1
        && receipt.pid == pid
        && receipt.port > 0
        && !receipt.started.is_empty())
    .then_some(receipt)
}
pub(super) fn owned(
    receipt: &Receipt,
    instance: Option<&str>,
    host: &str,
    fingerprint: &str,
    macos: bool,
) -> bool {
    receipt.v == 1
        && receipt.pid > 1
        && receipt.port > 0
        && receipt.instance.as_deref() == instance
        && receipt.fingerprint == fingerprint
        && receipt.registration == registration(instance, host, receipt.port, fingerprint, macos)
}
pub(super) fn matches_process(receipt: &Receipt, current: &Process) -> bool {
    let expected = format!(
        "{} {}",
        receipt.registration.program,
        receipt.registration.args.join(" ")
    );
    !receipt.started.is_empty() && receipt.started == current.started && expected == current.command
}
pub(super) fn forget(pid_path: &Path) {
    let _ = fs::remove_file(pid_path);
    let _ = fs::remove_file(receipt_path(pid_path));
}

#[cfg(test)]
mod tests {
    use super::*;
    fn arguments(plan: &Registration) -> Vec<String> {
        let mut command = std::process::Command::new(&plan.program);
        command.args(&plan.args);
        command
            .get_args()
            .map(|s| s.to_str().unwrap().to_owned())
            .collect()
    }
    #[test]
    fn mdns_standard_registration_keeps_existing_arguments_on_both_platforms() {
        assert_eq!(
            arguments(&registration(
                None,
                "test-host",
                43111,
                "abcdef0123456789",
                true
            )),
            [
                "-R",
                "Overseer on test-host",
                "_overseer._tcp",
                "local",
                "43111",
                "fp=abcdef0123456789"
            ]
        );
        assert_eq!(
            arguments(&registration(
                None,
                "test-host",
                43111,
                "abcdef0123456789",
                false
            )),
            [
                "-s",
                "Overseer on test-host",
                "_overseer._tcp",
                "43111",
                "fp=abcdef0123456789"
            ]
        );
    }
    #[test]
    fn mdns_dev_registration_never_uses_standard_service_and_names_exact_instance() {
        for macos in [true, false] {
            let args = arguments(&registration(
                Some("dev-a"),
                "test-host",
                43112,
                "abcdef0123456789",
                macos,
            ));
            assert!(args.iter().any(|s| s == "_overseer-dev._tcp"), "{args:?}");
            assert!(!args.iter().any(|s| s == "_overseer._tcp"));
            assert!(args.iter().any(|s| s == "inst=dev-a"));
            assert!(args.iter().any(|s| s == "fp=abcdef0123456789"));
            assert!(args[1].contains("dev-a"));
        }
    }
    fn receipt() -> Receipt {
        Receipt {
            v: 1,
            pid: 12345,
            instance: Some("dev-a".into()),
            port: 43112,
            fingerprint: "abcdef0123456789".into(),
            registration: registration(Some("dev-a"), "test-host", 43112, "abcdef0123456789", true),
            started: "Fri Oct 30 12:00:00 2026".into(),
        }
    }
    fn process_for(receipt: &Receipt) -> Process {
        Process {
            started: receipt.started.clone(),
            command: format!(
                "{} {}",
                receipt.registration.program,
                receipt.registration.args.join(" ")
            ),
        }
    }
    #[test]
    fn mdns_cleanup_requires_own_instance_fingerprint_and_exact_registration() {
        let original = receipt();
        assert!(owned(
            &original,
            Some("dev-a"),
            "test-host",
            "abcdef0123456789",
            true
        ));
        assert!(!owned(
            &original,
            None,
            "test-host",
            "abcdef0123456789",
            true
        ));
        assert!(!owned(
            &original,
            Some("dev-b"),
            "test-host",
            "abcdef0123456789",
            true
        ));
        assert!(!owned(
            &original,
            Some("dev-a"),
            "test-host",
            "owner-fingerprint",
            true
        ));
        assert!(!owned(
            &original,
            Some("dev-a"),
            "another-host",
            "abcdef0123456789",
            true
        ));
        let mutations: [fn(&mut Receipt); 6] = [
            |r: &mut Receipt| r.registration.program = "/bin/sleep".into(),
            |r: &mut Receipt| r.registration.args[2] = "_overseer._tcp".into(),
            |r: &mut Receipt| r.registration.args.push("foreign".into()),
            |r: &mut Receipt| r.port += 1,
            |r: &mut Receipt| r.pid = 0,
            |r: &mut Receipt| r.v = 2,
        ];
        for mutate in mutations {
            let mut changed = original.clone();
            mutate(&mut changed);
            assert!(!owned(
                &changed,
                Some("dev-a"),
                "test-host",
                "abcdef0123456789",
                true
            ));
        }
    }
    #[test]
    fn mdns_cleanup_refuses_foreign_process_or_reused_pid_even_with_service_substring() {
        let receipt = receipt();
        let exact = process_for(&receipt);
        assert!(matches_process(&receipt, &exact));
        for current in [
            Process {
                started: "Fri Oct 30 12:01:00 2026".into(),
                command: exact.command.clone(),
            },
            Process {
                started: exact.started.clone(),
                command: format!("/bin/echo {}", exact.command),
            },
            Process {
                started: exact.started.clone(),
                command: exact.command.replace("43112", "43113"),
            },
            Process {
                started: exact.started.clone(),
                command: exact.command.replace("dev-a", "dev-owner"),
            },
            Process {
                started: exact.started.clone(),
                command: exact
                    .command
                    .replace("abcdef0123456789", "owner-fingerprint"),
            },
        ] {
            assert!(!matches_process(&receipt, &current));
        }
        let mut missing_start = receipt;
        missing_start.started.clear();
        assert!(!matches_process(&missing_start, &exact));
    }
    #[test]
    fn mdns_receipt_is_bounded_atomic_and_pid_scoped_with_legacy_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("advertiser.pid");
        let receipt = receipt();
        atomic_write(&path, b"12345").unwrap();
        assert!(
            load(&path).is_none(),
            "legacy PID alone never authorizes a signal"
        );
        atomic_write(&receipt_path(&path), &serde_json::to_vec(&receipt).unwrap()).unwrap();
        assert_eq!(load(&path).unwrap().pid, 12345);
        atomic_write(&path, b"54321").unwrap();
        assert!(load(&path).is_none(), "PID files must agree");
        atomic_write(&path, b"12345").unwrap();
        atomic_write(&receipt_path(&path), &vec![b' '; MAX_RECEIPT + 1]).unwrap();
        assert!(load(&path).is_none());
        atomic_write(&receipt_path(&path), b"not-json").unwrap();
        assert!(load(&path).is_none());
        fs::remove_file(receipt_path(&path)).unwrap();
        std::os::unix::fs::symlink(&path, receipt_path(&path)).unwrap();
        assert!(load(&path).is_none(), "symlink receipt is not read");
        forget(&path);
        assert!(!path.exists());
        assert!(fs::symlink_metadata(receipt_path(&path)).is_err());
        assert!(
            fs::read_dir(dir.path()).unwrap().next().is_none(),
            "atomic writes leave no temporary files"
        );
    }
}
