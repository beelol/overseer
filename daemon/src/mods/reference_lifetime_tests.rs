//! Test-first internal lifecycle specifications. The historical test checkpoint
//! 0bb16397 was unregistered; the real boundary now includes these specifications.
//! No compile/RED/runtime claim follows from source authoring or absent APIs.
//! Real owner methods create the installed version, binding, run and open turn;
//! only the operation observer and injected malformed journal are test-specific.
use super::*;
use crate::{
    daemon::Daemon,
    mods::{bindings, delivery, library},
    paths, shim,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{atomic::AtomicBool, Arc},
    time::{Duration, Instant},
};

const ISOLATED: &str = "OVERSEER_MOD_REFERENCE_TEST_CHILD";
const SHIM: &str = "OVERSEER_MOD_REFERENCE_TEST_SHIM";
const SUPERVISOR: &str = "OVERSEER_MOD_REFERENCE_TEST_SUPERVISOR_FD";
static ISOLATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

// Holds the actual unreaped child, not a saved PID. A panic/watchdog signals
// only that owned group before reaping it; the original leader prevents reuse.
struct OwnedChild {
    child: Child,
    reaped: bool,
}
impl OwnedChild {
    fn new(child: Child) -> Self {
        Self {
            child,
            reaped: false,
        }
    }
}
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if self.reaped {
            return;
        }
        unsafe {
            libc::kill(-(self.child.id() as i32), libc::SIGKILL);
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn wait_exit(child: &mut OwnedChild, budget: Duration) -> std::process::ExitStatus {
    let end = Instant::now() + budget;
    loop {
        if let Some(status) = child.child.try_wait().unwrap() {
            child.reaped = true;
            return status;
        }
        assert!(
            Instant::now() < end,
            "owned fixture exceeded its bounded deadline"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}
fn private_file(path: &Path) -> fs::File {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .unwrap()
}
fn isolation(name: &str) -> bool {
    if let Some(dir) = std::env::var_os(SHIM) {
        shim::run(PathBuf::from(dir)).unwrap();
        return true;
    }
    if let Ok(fd) = std::env::var(SUPERVISOR) {
        // The production private-FD parser performs all authority validation.
        // This test forwarding branch grants no authority itself.
        supervisor::entry(fd.parse().unwrap()).unwrap();
        return true;
    }
    if std::env::var(ISOLATED).as_deref() == Ok("1") {
        return false;
    }
    // Each specification owns a nested daemon plus real child processes. Keep
    // those labs one-at-a-time inside this test binary so the workspace suite's
    // unrelated process-heavy tests cannot multiply them into startup flakes.
    let _isolation = ISOLATION_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let root = tempfile::Builder::new()
        .prefix("ovs-mod-reference-")
        .tempdir_in("/private/tmp")
        .unwrap();
    private_file(&root.path().join(".ovs-test-run"))
        .write_all(
            serde_json::to_vec(
                &json!({"run":crate::test_hooks::var("OVERSEER_TEST_RUN").ok(),"pid":std::process::id()}),
            )
            .unwrap()
            .as_slice(),
        )
        .unwrap();
    let output = root.path().join("fixture.log");
    let file = private_file(&output);
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--exact", name, "--nocapture"])
        .env_clear()
        .process_group(0)
        .env(ISOLATED, "1")
        .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
        .env("RUST_TEST_THREADS", "1")
        .env("TMPDIR", root.path())
        .env("OVERSEER_TEST_AUTO_DISABLED", "1")
        .env("OVERSEER_CHANNEL_DEFAULT", "off")
        .env("OVERSEER_CHECK_INS", "off")
        .stdout(Stdio::from(file.try_clone().unwrap()))
        .stderr(Stdio::from(file));
    for key in [
        "HOME",
        "OVERSEER_HOME",
        "OVERSEER_TEST_SYSTEM_HOME",
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
    ] {
        command.env(key, root.path());
    }
    for key in [
        "OVERSEER_CODEX_PATH",
        "OVERSEER_CLAUDE_PATH",
        "OVERSEER_OPENCODE_PATH",
    ] {
        command.env(key, "/nonexistent/mod-reference-fixture");
    }
    let mut owned = OwnedChild::new(command.spawn().unwrap());
    let status = wait_exit(&mut owned, Duration::from_secs(120));
    if !status.success() {
        let mut detail = Vec::new();
        fs::File::open(output)
            .unwrap()
            .take(65_536)
            .read_to_end(&mut detail)
            .unwrap();
        panic!(
            "isolated internal lifecycle fixture failed ({status}): {}",
            String::from_utf8_lossy(&detail)
        );
    }
    true
}

struct Lab {
    root: tempfile::TempDir,
    daemon: Arc<Daemon>,
    run: String,
    binding: String,
    version: Value,
    installed: Vec<u8>,
    test_name: &'static str,
}
impl Lab {
    fn new(test_name: &'static str) -> Self {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        fs::create_dir(&repo).unwrap();
        for args in [
            vec!["init", "-q"],
            vec![
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "--allow-empty",
                "-qm",
                "Fixture",
            ],
        ] {
            assert!(Command::new("/usr/bin/git")
                .args(args)
                .current_dir(&repo)
                .status()
                .unwrap()
                .success());
        }
        let source = root.path().join("program");
        fs::create_dir(&source).unwrap();
        let compiled = source.join("filter");
        let log = private_file(&root.path().join("compiler.log"));
        let mut cc = Command::new("/usr/bin/cc");
        cc.args(["-O0", "-Wall", "-Wextra", "-o"])
            .arg(&compiled)
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/mods/reference-filter.c"))
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .process_group(0)
            .stdout(Stdio::from(log.try_clone().unwrap()))
            .stderr(Stdio::from(log));
        assert!(
            wait_exit(
                &mut OwnedChild::new(cc.spawn().unwrap()),
                Duration::from_secs(15)
            )
            .success(),
            "synthetic helper compilation failed"
        );
        let installed = fs::read(&compiled).unwrap();
        let hash = format!("{:x}", Sha256::digest(&installed));
        fs::write(source.join("mod.toml"), format!("schema_version=1\nid='reference-fixture'\nname='Reference fixture'\nversion='1'\nsummary='Synthetic private filter'\nsource='local'\n[program]\nartifact='filter'\nsha256='{hash}'\nrecipe='stdin_filter_v1'\nsource='synthetic-owned-fixture'\ndependencies=[]\npermission_profile='isolated_stdin_v1'\n")).unwrap();
        let mut daemon = Daemon::open().unwrap();
        let wrapper = root.path().join("private-dispatch");
        let exe = std::env::current_exe()
            .unwrap()
            .display()
            .to_string()
            .replace('\'', "'\"'\"'");
        private_file(&wrapper).write_all(format!("#!/bin/sh\ncase \"$1\" in\nshim) export {SHIM}=\"$2\";;\nmod-artifact-supervisor) export {SUPERVISOR}=\"$2\";;\n*) exit 64;;\nesac\nexec '{exe}' --exact '{test_name}' --nocapture\n").as_bytes()).unwrap();
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o700)).unwrap();
        Arc::get_mut(&mut daemon).unwrap().exe = wrapper;
        let preview =
            library::preview(&daemon, &json!({"source":source,"operation":"install"})).unwrap();
        let version = library::install(&daemon, &json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true})).unwrap()["version"].clone();
        let revision = crate::mods::revision(&daemon.store.lock().unwrap()).unwrap();
        let binding = bindings::set(&daemon, &json!({"expected_revision":revision,
            "binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true}})).unwrap()["binding"]["id"].as_str().unwrap().to_string();
        let run = daemon.create_task(&json!({"repo":repo,"harness":"generic","workspace_mode":"current","program":"/bin/sleep","args":["45"],"prompt":"Synthetic held owner turn"})).unwrap()["run"]["id"].as_str().unwrap().to_string();
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let store = daemon.store.lock().unwrap();
            if store.run(&run).unwrap().unwrap().status == "running"
                && store
                    .turns(&run)
                    .unwrap()
                    .iter()
                    .any(|t| t.ended_ms.is_none())
            {
                break;
            }
            drop(store);
            assert!(
                Instant::now() < end,
                "actual generic owner turn did not start"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        Self {
            root,
            daemon,
            run,
            binding,
            version,
            installed,
            test_name,
        }
    }
    fn installed_path(&self) -> PathBuf {
        paths::mods_dir()
            .join("versions/reference-fixture")
            .join(self.version["fingerprint"].as_str().unwrap())
            .join("filter")
    }
    fn acquire(&self) -> ArtifactRef {
        let origin = capture_current(&self.daemon, &self.run).unwrap();
        let store = self.daemon.store.lock().unwrap();
        let saved = delivery::snapshot(&store, &origin.turn_id)
            .unwrap()
            .unwrap();
        assert!(saved["binding_snapshot"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["id"] == self.binding && b["enabled"] == true));
        assert!(saved["plan"]["decisions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["binding_id"] == self.binding && d["status"] == "unsupported_program"));
        drop(store);
        acquire(&self.daemon, &origin, &self.binding)
            .expect("actual captured optional program must grant its fixed internal reference")
    }
    fn remove(&self) -> Value {
        let revision = crate::mods::revision(&self.daemon.store.lock().unwrap()).unwrap();
        library::remove(&self.daemon, &json!({"mod_id":self.version["id"],"fingerprint":self.version["fingerprint"],"confirm":true,
            "expected_revision":revision})).unwrap()
    }
    fn wait_owner_closed(&self) -> bool {
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end {
            // Observe actual durable completion plus the recorded shim/child
            // disappearance; no production-private tail field or guessed join.
            let completed = {
                let store = self.daemon.store.lock().unwrap();
                store
                    .run(&self.run)
                    .ok()
                    .flatten()
                    .is_some_and(|run| !crate::daemon::ACTIVE.contains(&run.status.as_str()))
                    && store.turns(&self.run).ok().is_some_and(|turns| {
                        !turns.is_empty() && turns.iter().all(|turn| turn.ended_ms.is_some())
                    })
            };
            let process = self.daemon.store.lock().unwrap().run_process(&self.run);
            let gone = process.ok().flatten().is_some_and(|(dir, _, _)| {
                fs::read(Path::new(&dir).join("shim.json"))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<shim::ShimInfo>(&bytes).ok())
                    .is_some_and(|info| {
                        !crate::daemon::pid_alive(info.shim_pid)
                            && !crate::daemon::pid_alive(info.child_pid)
                    })
            });
            if completed && gone {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        let _ = self.daemon.interrupt(&self.run);
        let confirmed = self.wait_owner_closed();
        if !std::thread::panicking() {
            assert!(
                confirmed,
                "actual owner fixture did not complete/reap within cleanup deadline"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn confirmed_reference_requires_actual_open_turn_and_captured_enabled_binding() {
    const NAME: &str = "mods::references::tests::confirmed_reference_requires_actual_open_turn_and_captured_enabled_binding";
    if isolation(NAME) {
        return;
    }
    let lab = Lab::new(NAME);
    let origin = capture_current(&lab.daemon, &lab.run).unwrap();
    assert!(acquire(&lab.daemon, &origin, "uncaptured-binding").is_err());
    let reference = lab.acquire();
    let mut actual = Vec::new();
    reference
        .artifact
        .try_clone()
        .unwrap()
        .read_to_end(&mut actual)
        .unwrap();
    assert_eq!(actual, lab.installed);
    assert!(matches!(
        reference.recipe,
        crate::mods::manifest::ProgramRecipe::StdinFilterV1
    ));
    release_unstarted(&lab.daemon, reference).unwrap();
    lab.daemon.interrupt(&lab.run).unwrap();
    // Stop acknowledges the signal before the exit tail closes the actual turn.
    // This tests closed-turn revocation, not immediate Stop-window cancellation.
    assert!(
        lab.wait_owner_closed(),
        "actual owner turn must close before testing retained origin"
    );
    {
        let store = lab.daemon.store.lock().unwrap();
        let turn = store
            .turns(&lab.run)
            .unwrap()
            .into_iter()
            .find(|turn| turn.id == origin.turn_id)
            .unwrap();
        assert!(turn.ended_ms.is_some());
        assert_ne!(turn.status, "running");
    }
    assert!(capture_current(&lab.daemon, &lab.run).is_err());
    assert!(
        acquire(&lab.daemon, &origin, &lab.binding).is_err(),
        "retained caller origin must not authorize a closed owner turn"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn confirmed_remove_defers_exact_held_bytes_and_refuses_new_acquisition() {
    const NAME: &str = "mods::references::tests::confirmed_remove_defers_exact_held_bytes_and_refuses_new_acquisition";
    if isolation(NAME) {
        return;
    }
    let lab = Lab::new(NAME);
    let reference = lab.acquire();
    let origin = capture_current(&lab.daemon, &lab.run).unwrap();
    let generation = reference.generation.clone();
    let scratch = paths::mods_dir()
        .join("operations")
        .join(&generation)
        .join("scratch");
    let cancel = Arc::new(AtomicBool::new(false));
    let operation_cancel = cancel.clone();
    let daemon = lab.daemon.clone();
    let thread = std::thread::spawn(move || {
        run(
            &daemon,
            reference,
            b"H exact synthetic held input",
            &operation_cancel,
        )
    });
    let mut operation = OperationCleanup {
        thread: Some(thread),
        cancel,
        scratch: scratch.clone(),
    };
    wait_file(&scratch.join("executed"));
    assert_eq!(
        fs::read(scratch.join("executed")).unwrap(),
        b"once",
        "real fixed-recipe artifact must be running before removal"
    );
    let result = lab.remove();
    assert_eq!(result["removed"], true);
    assert_eq!(
        result["cleanup"], "deferred",
        "active exact reference must retain the installed artifact"
    );
    assert!(lab.installed_path().exists());
    assert!(bindings::stored(&lab.daemon.store.lock().unwrap())
        .unwrap()
        .iter()
        .all(|b| b.fingerprint != lab.version["fingerprint"]));
    assert!(acquire(&lab.daemon, &origin, &lab.binding).is_err());
    private_file(&scratch.join("release"))
        .write_all(b"release")
        .unwrap();
    let outcome = operation.thread.take().unwrap().join().unwrap().unwrap();
    assert_eq!(
        outcome,
        Outcome::Output(b"H exact synthetic held input".to_vec())
    );
    let proof: String = lab
        .daemon
        .store
        .lock()
        .unwrap()
        .conn
        .query_row(
            "SELECT terminal_proof FROM mod_artifact_references WHERE generation=?1",
            [&generation],
            |r| r.get(0),
        )
        .unwrap();
    let proof: Value = serde_json::from_str(&proof).unwrap();
    assert_eq!(proof["artifact_started"], true);
    assert_eq!(proof["reaped"], true);
    assert!(!lab.installed_path().exists());
    assert_eq!(lab.remove()["removed"], false);
    let first: String = lab.daemon.store.lock().unwrap().conn.query_row(
        "SELECT remove_receipt FROM mod_versions WHERE fingerprint=?1",
        [lab.version["fingerprint"].as_str().unwrap()], |r| r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&first).unwrap(), result,
        "private first receipt must survive later cleanup and public no-effect removal");
}

struct OperationCleanup {
    thread: Option<std::thread::JoinHandle<anyhow::Result<Outcome>>>,
    cancel: Arc<AtomicBool>,
    scratch: PathBuf,
}
impl Drop for OperationCleanup {
    fn drop(&mut self) {
        self.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        // Only a private existing scratch file is touched; cancellation through
        // the actual control FD is the authoritative cleanup path.
        if let Ok(mut release) = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(self.scratch.join("release"))
        {
            let _ = release.write_all(b"release");
        }
        if let Some(thread) = self.thread.take() {
            let end = Instant::now() + Duration::from_secs(9);
            while !thread.is_finished() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(5));
            }
            if thread.is_finished() {
                let _ = thread.join();
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn supervisor_journal_precedes_parent_publication_and_go_follows_commit() {
    const NAME: &str = "mods::references::tests::supervisor_journal_precedes_parent_publication_and_go_follows_commit";
    if isolation(NAME) {
        return;
    }
    let lab = Lab::new(NAME);
    let reference = lab.acquire();
    let generation = reference.generation.clone();
    let mut ready = false;
    let mut committed = false;
    let outcome = run_observed(
        &lab.daemon,
        reference,
        b"Exact synthetic bytes\0",
        &AtomicBool::new(false),
        &mut |point, view| match point {
            Point::SupervisorJournalReady => {
                ready = true;
                assert!(view.journal.exists());
                assert!(!view.scratch.join("executed").exists());
                let state: String = lab
                    .daemon
                    .store
                    .lock()
                    .unwrap()
                    .conn
                    .query_row(
                        "SELECT state FROM mod_artifact_references WHERE generation=?1",
                        [&generation],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(
                    state, "preparing",
                    "journal must be independent of parent publication"
                );
            }
            Point::AuthorityCommittedBeforeGo => {
                assert!(ready);
                committed = true;
                assert!(
                    !view.scratch.join("executed").exists(),
                    "artifact must not execute before committed GO"
                );
                let state: String = lab
                    .daemon
                    .store
                    .lock()
                    .unwrap()
                    .conn
                    .query_row(
                        "SELECT state FROM mod_artifact_references WHERE generation=?1",
                        [&generation],
                        |r| r.get(0),
                    )
                    .unwrap();
                assert_eq!(state, "active");
            }
        },
    )
    .unwrap();
    assert!(ready && committed);
    assert_eq!(
        outcome,
        Outcome::Output(b"Exact synthetic bytes\0".to_vec())
    );
    let state: String = lab
        .daemon
        .store
        .lock()
        .unwrap()
        .conn
        .query_row(
            "SELECT state FROM mod_artifact_references WHERE generation=?1",
            [&generation],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(state, "released");
}

fn bounded_json(path: &Path) -> Value {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .unwrap()
        .take(4097)
        .read_to_end(&mut bytes)
        .unwrap();
    assert!(
        bytes.len() <= 4096,
        "private fixture/journal receipt exceeded its bound"
    );
    serde_json::from_slice(&bytes).unwrap()
}
fn wait_file(path: &Path) {
    let end = Instant::now() + Duration::from_secs(10);
    while !path.exists() {
        assert!(
            Instant::now() < end,
            "owned handshake did not reach the required phase"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}
const OPERATION_OWNER: &str = "OVERSEER_MOD_REFERENCE_TEST_OPERATION_OWNER";

// Invokes the same internal captured-origin acquisition and production
// supervisor entry. The observer stops scheduling before the parent's identity
// publication; it never creates a fake PID/status or bypasses the GO protocol.
fn operation_owner() -> bool {
    let Some(path) = std::env::var_os(OPERATION_OWNER) else {
        return false;
    };
    let config = bounded_json(Path::new(&path));
    let mut daemon = Daemon::open().unwrap();
    Arc::get_mut(&mut daemon).unwrap().exe = PathBuf::from(config["wrapper"].as_str().unwrap());
    let origin = capture_current(&daemon, config["run"].as_str().unwrap()).unwrap();
    let reference = acquire(&daemon, &origin, config["binding"].as_str().unwrap()).unwrap();
    let generation = reference.generation.clone();
    let point = if config["after_commit"] == true {
        Point::AuthorityCommittedBeforeGo
    } else {
        Point::SupervisorJournalReady
    };
    let outcome =
        run_observed(
            &daemon,
            reference,
            b"H synthetic held input",
            &AtomicBool::new(false),
            &mut |observed, view| {
                if observed == point {
                    private_file(Path::new(config["ready"].as_str().unwrap())).write_all(json!({
                "generation":generation,"journal":view.journal,"scratch":view.scratch
            }).to_string().as_bytes()).unwrap();
                    // The outer real parent SIGKILLs this exact Child. Production's
                    // supervisor must observe EOF without any test-only GO behavior.
                    let end = Instant::now() + Duration::from_secs(15);
                    while Instant::now() < end {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                    panic!("fixture owner was not killed at the bounded publication window");
                }
            },
        )
        .unwrap();
    panic!("crash fixture unexpectedly completed instead of reaching its gate: {outcome:?}");
}

struct CrashOwner {
    child: OwnedChild,
    ready: PathBuf,
    daemon: Arc<Daemon>,
}
impl CrashOwner {
    fn start(lab: &Lab, after_commit: bool) -> Self {
        let config = lab.root.path().join("operation-owner.json");
        let ready = lab.root.path().join("operation-ready.json");
        private_file(&config)
            .write_all(
                json!({"run":lab.run,"binding":lab.binding,
            "wrapper":lab.daemon.exe,"ready":ready,"after_commit":after_commit})
                .to_string()
                .as_bytes(),
            )
            .unwrap();
        let log = private_file(&lab.root.path().join("owner-output.log"));
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args(["--exact", lab.test_name, "--nocapture"])
            .env_clear()
            .process_group(0)
            .env(ISOLATED, "1")
            .env(OPERATION_OWNER, &config)
            .env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .env("RUST_TEST_THREADS", "1")
            .env("OVERSEER_TEST_AUTO_DISABLED", "1")
            .env("OVERSEER_CHANNEL_DEFAULT", "off")
            .env("OVERSEER_CHECK_INS", "off")
            .stdout(Stdio::from(log.try_clone().unwrap()))
            .stderr(Stdio::from(log));
        for key in [
            "HOME",
            "OVERSEER_HOME",
            "OVERSEER_TEST_SYSTEM_HOME",
            "CODEX_HOME",
            "CLAUDE_CONFIG_DIR",
        ] {
            command.env(key, std::env::var_os(key).unwrap());
        }
        for key in [
            "OVERSEER_CODEX_PATH",
            "OVERSEER_CLAUDE_PATH",
            "OVERSEER_OPENCODE_PATH",
        ] {
            command.env(key, "/nonexistent/mod-reference-fixture");
        }
        let owner = Self {
            child: OwnedChild::new(command.spawn().unwrap()),
            ready,
            daemon: lab.daemon.clone(),
        };
        wait_file(&owner.ready);
        owner
    }
    fn kill_parent(&mut self) {
        // Child::kill uses the retained direct child. Do not signal its
        // unrelated agent or the independently grouped artifact supervisor.
        self.child.child.kill().unwrap();
        assert!(!wait_exit(&mut self.child, Duration::from_secs(5)).success());
    }
}

// Restores the exact descriptor-opened private journal even during assertion
// unwinding, then gives production recovery a bounded opportunity to settle
// the real parent-death operation. It cannot follow a substituted pathname.
struct JournalRestore {
    file: fs::File,
    original: Vec<u8>,
    daemon: Arc<Daemon>,
    generation: String,
}
impl JournalRestore {
    fn open(path: &Path, daemon: Arc<Daemon>, generation: String) -> Self {
        let mut file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
            .open(path)
            .unwrap();
        assert!(file.metadata().unwrap().is_file());
        let mut original = Vec::new();
        Read::by_ref(&mut file)
            .take(4097)
            .read_to_end(&mut original)
            .unwrap();
        assert!(original.len() <= 4096);
        Self {
            file,
            original,
            daemon,
            generation,
        }
    }
    fn bytes(&mut self, bytes: &[u8]) {
        self.file.seek(SeekFrom::Start(0)).unwrap();
        self.file.set_len(0).unwrap();
        self.file.write_all(bytes).unwrap();
        self.file.sync_all().unwrap();
    }
    fn restore(&mut self) {
        let original = self.original.clone();
        self.bytes(&original);
    }
}
impl Drop for JournalRestore {
    fn drop(&mut self) {
        // Cleanup must not panic while an assertion is already unwinding.
        if self.file.seek(SeekFrom::Start(0)).is_ok() && self.file.set_len(0).is_ok() {
            let _ = self.file.write_all(&self.original);
            let _ = self.file.sync_all();
        }
        let end = Instant::now() + Duration::from_secs(5);
        while Instant::now() < end {
            let _ = recover(&self.daemon);
            let released = self
                .daemon
                .store
                .lock()
                .unwrap()
                .conn
                .query_row(
                    "SELECT state='released' FROM mod_artifact_references WHERE generation=?1",
                    [&self.generation],
                    |r| r.get::<_, bool>(0),
                )
                .unwrap_or(false);
            if released {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
impl Drop for CrashOwner {
    fn drop(&mut self) {
        if !self.child.reaped {
            let _ = self.child.child.kill();
            let _ = wait_exit(&mut self.child, Duration::from_secs(5));
        }
        // Only the production generation/birth journal can authorize cleanup;
        // the test's recorded paths/PIDs are never signal authority.
        let _ = recover(&self.daemon);
    }
}
async fn parent_death_fixture(name: &'static str, after_commit: bool) {
    if isolation(name) || operation_owner() {
        return;
    }
    let lab = Lab::new(name);
    let mut owner = CrashOwner::start(&lab, after_commit);
    let ready = bounded_json(&owner.ready);
    let journal = PathBuf::from(ready["journal"].as_str().unwrap());
    let scratch = PathBuf::from(ready["scratch"].as_str().unwrap());
    assert!(journal.exists());
    assert!(
        !scratch.join("executed").exists(),
        "artifact executed before GO"
    );
    let removal = lab.remove();
    assert_eq!(removal["cleanup"], "deferred");
    owner.kill_parent();
    let reopened = Daemon::open().unwrap();
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        recover(&reopened).unwrap();
        let state: String = reopened
            .store
            .lock()
            .unwrap()
            .conn
            .query_row(
                "SELECT state FROM mod_artifact_references WHERE generation=?1",
                [ready["generation"].as_str().unwrap()],
                |r| r.get(0),
            )
            .unwrap();
        if state == "released" {
            break;
        }
        assert!(
            Instant::now() < end,
            "owned pre-GO supervisor was not reconciled/reaped"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(
        !scratch.join("executed").exists(),
        "restart must never resend input or execute without GO"
    );
    let terminal: String = reopened
        .store
        .lock()
        .unwrap()
        .conn
        .query_row(
            "SELECT terminal_proof FROM mod_artifact_references WHERE generation=?1",
            [ready["generation"].as_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    let terminal: Value = serde_json::from_str(&terminal).unwrap();
    assert_eq!(
        terminal["artifact_started"], false,
        "durable proof must distinguish no GO from erased scratch"
    );
    assert_eq!(terminal["reaped"], true);
    assert!(
        !lab.installed_path().exists(),
        "proven-reaped reference must finalize retiring bytes"
    );
    assert_eq!(lab.remove()["removed"], false);
    let first: String = lab.daemon.store.lock().unwrap().conn.query_row(
        "SELECT remove_receipt FROM mod_versions WHERE fingerprint=?1",
        [lab.version["fingerprint"].as_str().unwrap()], |r| r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&first).unwrap(), removal,
        "private first receipt must survive recovery and public no-effect removal");
    let cursor = reopened.store.lock().unwrap().max_seq().unwrap();
    recover(&reopened).unwrap();
    assert_eq!(
        reopened.store.lock().unwrap().max_seq().unwrap(),
        cursor,
        "recovery must not replay a settled operation"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn parent_death_after_ready_before_pid_publication_recovers_without_input_replay() {
    parent_death_fixture("mods::references::tests::parent_death_after_ready_before_pid_publication_recovers_without_input_replay",false).await;
}
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn parent_death_after_authority_commit_before_go_reaps_without_execution() {
    parent_death_fixture("mods::references::tests::parent_death_after_authority_commit_before_go_reaps_without_execution",true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn substituted_generation_and_unrelated_pid_never_authorize_recovery_signal_or_release() {
    const NAME: &str="mods::references::tests::substituted_generation_and_unrelated_pid_never_authorize_recovery_signal_or_release";
    if isolation(NAME) || operation_owner() {
        return;
    }
    let lab = Lab::new(NAME);
    let mut owner = CrashOwner::start(&lab, false);
    let ready = bounded_json(&owner.ready);
    let journal = PathBuf::from(ready["journal"].as_str().unwrap());
    let generation = ready["generation"].as_str().unwrap().to_string();
    let mut restoration = JournalRestore::open(&journal, lab.daemon.clone(), generation.clone());
    let original: Value = serde_json::from_slice(&restoration.original).unwrap();
    let mut unrelated = OwnedChild::new(
        Command::new("/bin/sleep")
            .arg("30")
            .env_clear()
            .process_group(0)
            .spawn()
            .unwrap(),
    );
    lab.remove();
    owner.kill_parent();
    // Independently qualify generation rejection, then correct-generation
    // unrelated PID with the old genuine birth. Neither is a fake run/turn.
    for vector in 0..3 {
        let mut forged = original.clone();
        if vector == 0 {
            forged["generation"] = json!("wrong-owned-generation");
        } else if vector == 1 {
            forged["pid"] = json!(unrelated.child.id());
        } else {
            forged["birth"] = json!([0, 0]);
        }
        restoration.bytes(forged.to_string().as_bytes());
        recover(&lab.daemon).unwrap();
        let terminated = unrelated.child.try_wait().unwrap().is_some();
        unrelated.reaped = terminated;
        assert!(
            !terminated,
            "forged private journal signalled an unrelated actual process"
        );
        assert!(
            lab.installed_path().exists(),
            "unqualified recovery evidence must retain the reference pin"
        );
        let state: String = lab
            .daemon
            .store
            .lock()
            .unwrap()
            .conn
            .query_row(
                "SELECT state FROM mod_artifact_references WHERE generation=?1",
                [&generation],
                |r| r.get(0),
            )
            .unwrap();
        assert_ne!(state, "released");
    }
    restoration.restore();
    let end = Instant::now() + Duration::from_secs(10);
    loop {
        recover(&lab.daemon).unwrap();
        let state: String = lab
            .daemon
            .store
            .lock()
            .unwrap()
            .conn
            .query_row(
                "SELECT state FROM mod_artifact_references WHERE generation=?1",
                [&generation],
                |r| r.get(0),
            )
            .unwrap();
        if state == "released" {
            break;
        }
        assert!(
            Instant::now() < end,
            "restored genuine supervisor proof failed to reconcile"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!lab.installed_path().exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn supervisor_spawn_failure_releases_proven_unstarted_reference() {
    let name =
        "mods::references::tests::supervisor_spawn_failure_releases_proven_unstarted_reference";
    if isolation(name) {
        return;
    }
    let lab = Lab::new(name);
    let reference = lab.acquire();
    let generation = reference.generation.clone();
    // A missing private dispatch executable proves Command::spawn returned
    // without a supervisor. No process/turn/status row is fabricated.
    fs::remove_file(&lab.daemon.exe).unwrap();
    assert!(run(
        &lab.daemon,
        reference,
        b"private synthetic input",
        &AtomicBool::new(false)
    )
    .is_err());
    let store = lab.daemon.store.lock().unwrap();
    let (state, outcome): (String, String) = store
        .conn
        .query_row(
            "SELECT state,outcome FROM mod_artifact_references WHERE generation=?1",
            [&generation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        state, "released",
        "known no-child failure must not consume a live reference slot"
    );
    assert_eq!(outcome, "supervisor_not_spawned");
    drop(store);
    assert!(!paths::mods_dir()
        .join("operations")
        .join(generation)
        .exists());
    assert_eq!(lab.remove()["cleanup"], "removed");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn exclusive_operation_creation_refusal_preserves_preexisting_directory() {
    let name = "mods::references::tests::exclusive_operation_creation_refusal_preserves_preexisting_directory";
    if isolation(name) {
        return;
    }
    let lab = Lab::new(name);
    let reference = lab.acquire();
    let root = paths::mods_dir()
        .join("operations")
        .join(&reference.generation);
    library::private_directory(&root, true).unwrap();
    let sentinel = root.join("unrelated-owned-sentinel");
    private_file(&sentinel).write_all(b"must remain").unwrap();
    assert!(run(
        &lab.daemon,
        reference,
        b"synthetic",
        &AtomicBool::new(false)
    )
    .is_err());
    recover(&lab.daemon).unwrap();
    assert_eq!(fs::read(&sentinel).unwrap(), b"must remain");
}

struct ReplacedOperation {
    root: PathBuf,
    saved: PathBuf,
    replacement: PathBuf,
    daemon: Arc<Daemon>,
}
impl ReplacedOperation {
    fn restore(&self) -> std::io::Result<()> {
        if self.saved.exists() {
            // Preserve the replacement and its sentinel, never recursively
            // clean it as if it belonged to the artifact operation.
            if self.root.exists() {
                fs::rename(&self.root, &self.replacement)?;
            }
            fs::rename(&self.saved, &self.root)?;
        }
        Ok(())
    }
}
impl Drop for ReplacedOperation {
    fn drop(&mut self) {
        let _ = self.restore();
        let _ = recover(&self.daemon);
    }
}
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn operation_directory_replacement_refuses_cleanup_and_preserves_sentinel() {
    let name = "mods::references::tests::operation_directory_replacement_refuses_cleanup_and_preserves_sentinel";
    if isolation(name) {
        return;
    }
    let lab = Lab::new(name);
    let reference = lab.acquire();
    let generation = reference.generation.clone();
    let root = paths::mods_dir().join("operations").join(&generation);
    let replacement = ReplacedOperation {
        root: root.clone(),
        saved: lab.root.path().join("actual-operation"),
        replacement: lab.root.path().join("unrelated-replacement"),
        daemon: lab.daemon.clone(),
    };
    let cancel = AtomicBool::new(false);
    assert!(run_observed(
        &lab.daemon,
        reference,
        b"never execute",
        &cancel,
        &mut |point, _| {
            if point == Point::AuthorityCommittedBeforeGo {
                fs::rename(&root, &replacement.saved).unwrap();
                library::private_directory(&root, true).unwrap();
                private_file(&root.join("sentinel"))
                    .write_all(b"unrelated")
                    .unwrap();
                cancel.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    )
    .is_err());
    assert_eq!(fs::read(root.join("sentinel")).unwrap(), b"unrelated");
    let store = lab.daemon.store.lock().unwrap();
    let state: String = store
        .conn
        .query_row(
            "SELECT state FROM mod_artifact_references WHERE generation=?1",
            [&generation],
            |r| r.get(0),
        )
        .unwrap();
    assert_ne!(
        state, "released",
        "replacement journal cannot prove original operation release"
    );
    drop(store);
    replacement.restore().unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    loop {
        recover(&lab.daemon).unwrap();
        let store = lab.daemon.store.lock().unwrap();
        let released: bool = store.conn.query_row("SELECT state='released' AND operation_cleanup_ms IS NOT NULL FROM mod_artifact_references WHERE generation=?1", [&generation], |r| r.get(0)).unwrap();
        drop(store);
        if released {
            break;
        }
        assert!(
            Instant::now() < end,
            "restored actual terminal proof must reconcile"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(!root.exists());
    assert_eq!(
        fs::read(replacement.replacement.join("sentinel")).unwrap(),
        b"unrelated"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn confirmed_program_reinstall_has_new_turn_authority_and_never_revives_old_capture() {
    const NAME: &str = "mods::references::tests::confirmed_program_reinstall_has_new_turn_authority_and_never_revives_old_capture";
    if isolation(NAME) { return; }
    let mut lab = Lab::new(NAME);
    let origin = capture_current(&lab.daemon, &lab.run).unwrap();
    let saved = delivery::snapshot(&lab.daemon.store.lock().unwrap(), &origin.turn_id).unwrap().unwrap();
    let mut legacy = saved.clone();
    legacy.as_object_mut().unwrap().remove("artifact_generations");
    lab.daemon.store.lock().unwrap().conn.execute("UPDATE turn_mods SET content=?2 WHERE turn_id=?1", rusqlite::params![origin.turn_id,legacy.to_string()]).unwrap();
    let missing_generation_refused = acquire(&lab.daemon, &origin, &lab.binding).is_err();
    lab.daemon.store.lock().unwrap().conn.execute("UPDATE turn_mods SET content=?2 WHERE turn_id=?1", rusqlite::params![origin.turn_id,saved.to_string()]).unwrap();
    assert!(missing_generation_refused, "injected legacy capture without incarnation must fail closed");
    let reference = lab.acquire();
    let preview = library::preview(&lab.daemon, &json!({"source":lab.root.path().join("program"),"operation":"install"})).unwrap();
    let removal = lab.remove();
    assert_eq!(removal["cleanup"], "deferred");
    assert!(library::install(&lab.daemon, &json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true})).is_err(), "held artifact cannot be replaced by a new installation");
    assert_eq!(fs::read(lab.installed_path()).unwrap(), lab.installed);
    assert_eq!(lab.daemon.store.lock().unwrap().conn.query_row("SELECT remove_receipt FROM mod_versions WHERE fingerprint=?1", [lab.version["fingerprint"].as_str().unwrap()], |r| r.get::<_, String>(0)).unwrap(), removal.to_string());
    release_unstarted(&lab.daemon, reference).unwrap();
    assert!(!lab.installed_path().exists());
    let fresh_preview = library::preview(&lab.daemon, &json!({"source":lab.root.path().join("program"),"operation":"install"})).unwrap();
    let reinstalled = library::install(&lab.daemon, &json!({"preview_id":fresh_preview["id"],"fingerprint":fresh_preview["fingerprint"],"confirm":true})).unwrap();
    let audit_count: i64 = lab.daemon.store.lock().unwrap().conn.query_row(
        "SELECT COUNT(*) FROM mod_previews WHERE removal_receipt=?1", [removal.to_string()], |r| r.get(0)).unwrap();
    assert!(audit_count > 0, "first incarnation removal audit must survive reinstall");
    assert_eq!(reinstalled["version"]["fingerprint"], lab.version["fingerprint"]);
    assert!(acquire(&lab.daemon, &origin, &lab.binding).is_err(), "same artifact bytes in a fresh incarnation cannot revive old captured authority");
    let revision = crate::mods::revision(&lab.daemon.store.lock().unwrap()).unwrap();
    lab.binding = bindings::set(&lab.daemon, &json!({"expected_revision":revision,"binding":{"mod_id":lab.version["id"],"version":lab.version["version"],"fingerprint":lab.version["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true}})).unwrap()["binding"]["id"].as_str().unwrap().to_string();
    lab.daemon.interrupt(&lab.run).unwrap();
    assert!(lab.wait_owner_closed());
    lab.run = lab.daemon.create_task(&json!({"repo":lab.root.path().join("repo"),"harness":"generic","workspace_mode":"current","program":"/bin/sleep","args":["45"],"prompt":"Synthetic new installation owner turn"})).unwrap()["run"]["id"].as_str().unwrap().to_string();
    let end = Instant::now() + Duration::from_secs(10);
    while capture_current(&lab.daemon, &lab.run).is_err() {
        assert!(Instant::now() < end, "new genuine owner turn did not become current");
        std::thread::sleep(Duration::from_millis(10));
    }
    let fresh = lab.acquire();
    assert_eq!(fs::read(lab.installed_path()).unwrap(), lab.installed);
    release_unstarted(&lab.daemon, fresh).unwrap();
    let public = delivery::applied(&lab.daemon, &lab.run).unwrap();
    assert!(public.to_string().find("artifact_generations").is_none(), "installation authority must stay private");
}
