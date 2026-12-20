//! Bounded --version queries for the agent picker, status and launch qualification.
use std::collections::{BTreeMap, BTreeSet};
use std::io::{ErrorKind, Read};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// A single picker request can include two transports for the same executable.
/// Probe each distinct binary once, concurrently, without caching failures across requests.
/// A missing version does not mean that the executable is missing.
pub(crate) fn for_picker<'a>(
    programs: impl Iterator<Item = &'a Path>,
) -> BTreeMap<&'a Path, String> {
    let programs: BTreeSet<_> = programs.collect();
    std::thread::scope(|scope| {
        let probes: Vec<_> = programs
            .into_iter()
            .filter_map(|program| {
                let thread = std::thread::Builder::new()
                    .spawn_scoped(scope, move || first_line(program, Duration::from_secs(4)))
                    .ok()?;
                Some((program, thread))
            })
            .collect();
        probes
            .into_iter()
            .filter_map(|(program, thread)| Some((program, thread.join().ok()??)))
            .collect()
    })
}

pub(super) fn first_line(program: &Path, timeout: Duration) -> Option<String> {
    let env = super::probe_env(&program.display().to_string());
    probe(program, &env, timeout)?
        .lines()
        .next()
        .map(String::from)
}

/// Return the full trimmed output for exact protocol qualification. Read at
/// most 4 KiB and reap the probe even if a descendant keeps stdout open.
pub(crate) fn probe(
    program: &Path,
    env: &BTreeMap<String, String>,
    timeout: Duration,
) -> Option<String> {
    let mut child = Command::new(program)
        .arg("--version")
        .current_dir(super::neutral_dir())
        .env_clear()
        .envs(env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .ok()?;
    let group = child.id() as i32;
    let result = (|| -> Option<String> {
        let mut output = child.stdout.take()?;
        let fd = output.as_raw_fd();
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return None;
        }
        let deadline = Instant::now() + timeout;
        let mut bytes = Vec::new();
        let mut exited = None;
        let mut eof = false;
        loop {
            let mut chunk = [0u8; 4097];
            match output.read(&mut chunk[..4097 - bytes.len()]) {
                Ok(0) => eof = true,
                Ok(n) => {
                    bytes.extend_from_slice(&chunk[..n]);
                    if bytes.len() > 4096 {
                        return None;
                    }
                }
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
                Err(_) => return None,
            }
            if exited.is_none() {
                exited = child.try_wait().ok()?;
            }
            if let Some(status) = exited.as_ref().filter(|_| eof) {
                return status
                    .success()
                    .then(|| String::from_utf8(bytes).ok())
                    .flatten()
                    .map(|s| s.trim().to_string());
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    })();
    // Only this newly spawned probe group is addressed; never a harness run,
    // owner daemon or caller-supplied process. Close pipes before cleanup.
    unsafe {
        libc::kill(-group, libc::SIGKILL);
    }
    let _ = child.wait();
    result
}
