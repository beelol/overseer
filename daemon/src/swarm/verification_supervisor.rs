//! One bounded project check, with a durable pre-GO identity and terminal
//! journal. The child can write source/scratch, never its launch or receipt.
//! Process-group cleanup covers ordinary subprocesses, not detached services.
use super::{verification_dependencies as dependencies, verification_source as source};
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd, RawFd},
        unix::{
            fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
            net::UnixStream,
            process::{CommandExt, ExitStatusExt},
        },
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

pub(super) const MAX_OUTPUT: usize = 256 * 1024;
const MAX_SPEC: u64 = 16 * 1024 * 1024;
static CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Identity {
    pub pid: u32,
    pub birth: [u64; 2],
}

#[cfg(target_os = "macos")]
pub(super) fn identity(pid: u32) -> Option<Identity> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>();
    let got = unsafe {
        libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size as i32,
        )
    };
    if got != size as i32 {
        return None;
    }
    let info = unsafe { info.assume_init() };
    (info.pbi_pid == pid).then_some(Identity {
        pid,
        birth: [info.pbi_start_tvsec, info.pbi_start_tvusec],
    })
}
#[cfg(not(target_os = "macos"))]
pub(super) fn identity(_pid: u32) -> Option<Identity> {
    None
}

pub(super) fn alive(value: &Identity) -> bool {
    identity(value.pid).as_ref() == Some(value)
}

pub(super) fn group_empty(pid: u32) -> bool {
    (unsafe { libc::kill(-(pid as i32), 0) }) != 0
        && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
}

#[cfg(target_os = "macos")]
fn drained_except_leader(pid: u32) -> bool {
    // PROC_PGRP_ONLY=2 from the platform's sys/proc_info.h. proc_listpids
    // returns bytes. A full/invalid response is uncertainty, never proof.
    let mut pids = [0i32; 4096];
    let capacity = std::mem::size_of_val(&pids);
    let bytes = unsafe { libc::proc_listpids(2, pid, pids.as_mut_ptr().cast(), capacity as i32) };
    bytes >= 0
        && (bytes as usize) < capacity
        && bytes as usize % std::mem::size_of::<i32>() == 0
        && pids[..bytes as usize / std::mem::size_of::<i32>()]
            .iter()
            .all(|p| *p == 0 || *p == pid as i32)
}
#[cfg(not(target_os = "macos"))]
fn drained_except_leader(_pid: u32) -> bool {
    false
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Spec {
    pub run: String,
    pub request: String,
    pub generation: i64,
    pub revision: i64,
    pub commit: String,
    pub common: PathBuf,
    pub integration: PathBuf,
    pub operation: PathBuf,
    pub source: PathBuf,
    pub scratch: PathBuf,
    pub argv: Vec<String>,
    pub cwd: String,
    pub timeout_ms: u64,
    pub deadline_ms: i64,
    pub entries: Vec<source::Entry>,
    pub runtime: source::Runtime,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) dependency_request: Option<dependencies::Request>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) dependencies: Option<dependencies::Plan>,
    pub sandbox: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Journal {
    pub spec_sha256: String,
    pub supervisor: Identity,
    #[serde(default)]
    pub child: Option<Identity>,
    pub started: bool,
    pub reaped: bool,
    pub status: String,
    pub exit_code: Option<i32>,
    pub signal: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub reason: Option<String>,
    pub finished_ms: Option<i64>,
}

impl Spec {
    pub(crate) fn for_context(
        request: String,
        commit: String,
        common: PathBuf,
        integration: PathBuf,
        operation: PathBuf,
        source: PathBuf,
        scratch: PathBuf,
        argv: Vec<String>,
        deadline_ms: i64,
        entries: Vec<source::Entry>,
        runtime: source::Runtime,
        sandbox: String,
    ) -> Self {
        Self {
            run: "trail-context".into(), request, generation: 1, revision: 1,
            commit, common, integration, operation, source, scratch, argv,
            cwd: ".".into(), timeout_ms: 90_000, deadline_ms, entries, runtime,
            dependency_request: None, dependencies: None, sandbox,
        }
    }

    pub(crate) fn for_trail_install(
        request: String,
        operation: PathBuf,
        source: PathBuf,
        scratch: PathBuf,
        package: dependencies::NpmPackage,
        allow_scripts: &[(&str, bool)],
        mut runtime: source::Runtime,
        sandbox: String,
        deadline_ms: i64,
    ) -> Result<Self> {
        let dependencies = dependencies::private_plan(package, &mut runtime, allow_scripts)?;
        Ok(Self {
            run: "trail-install".into(), request, generation: 1, revision: 1,
            commit: "pinned-bundle".into(), common: source.clone(), integration: source.clone(),
            operation, source, scratch, argv: vec!["node".into(), "-e".into(), "process.exit(0)".into()],
            cwd: ".".into(), timeout_ms: 600_000, deadline_ms, entries: vec![], runtime,
            dependency_request: None, dependencies: Some(dependencies), sandbox,
        })
    }
}

pub(super) fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.len() > MAX_SPEC {
        bail!("invalid verification journal file");
    }
    let mut bytes = Vec::new();
    file.take(MAX_SPEC + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_SPEC {
        bail!("verification journal exceeds its bound");
    }
    Ok(serde_json::from_slice(&bytes)?)
}

pub(super) fn write(path: &Path, value: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() as u64 > MAX_SPEC {
        bail!("verification journal exceeds its bound");
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(libc::O_NOFOLLOW)
        .mode(0o600)
        .open(&tmp)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    fs::rename(&tmp, path)?;
    File::open(path.parent().unwrap())?.sync_all()?;
    Ok(())
}

pub(super) fn socketpair() -> Result<(UnixStream, UnixStream)> {
    let (parent, child) = UnixStream::pair()?;
    Ok((parent, child))
}

pub(super) fn inherit(fd: RawFd, yes: bool) -> std::io::Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags < 0
        || unsafe {
            libc::fcntl(
                fd,
                libc::F_SETFD,
                if yes {
                    flags & !libc::FD_CLOEXEC
                } else {
                    flags | libc::FD_CLOEXEC
                },
            )
        } < 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

extern "C" fn terminate(_: i32) {
    CANCEL.store(true, Ordering::SeqCst);
}

pub(crate) fn entry(fd: RawFd, operation: &Path, expected: &str) -> Result<()> {
    if !cfg!(target_os = "macos") {
        bail!("native verification is available on macOS only");
    }
    CANCEL.store(false, Ordering::SeqCst);
    unsafe {
        libc::signal(libc::SIGTERM, terminate as libc::sighandler_t);
        libc::signal(libc::SIGINT, terminate as libc::sighandler_t);
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }
    let mut channel = unsafe { UnixStream::from_raw_fd(fd) };
    inherit(fd, false)?; // Never give the project control over its supervisor.
    channel.set_read_timeout(Some(Duration::from_millis(50)))?;
    let meta = fs::symlink_metadata(operation)?;
    if !meta.is_dir()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.permissions().mode() & 0o777 != 0o700
    {
        bail!("unsafe verification operation directory");
    }
    let spec: Spec = read(&operation.join("spec.json"))?;
    if source::digest(&serde_json::to_vec(&spec)?) != expected || spec.operation != operation {
        bail!("verification specification integrity failed");
    }
    let me = identity(std::process::id())
        .ok_or_else(|| anyhow!("verification supervisor identity unavailable"))?;
    let mut journal = Journal {
        spec_sha256: expected.into(),
        supervisor: me.clone(),
        child: None,
        started: false,
        reaped: false,
        status: "running".into(),
        exit_code: None,
        signal: None,
        stdout: String::new(),
        stderr: String::new(),
        reason: None,
        finished_ms: None,
    };
    write(&operation.join("journal.json"), &journal)?;
    channel.write_all(format!("{}\n", serde_json::to_string(&me)?).as_bytes())?;
    // No program may start before the daemon durably binds this OS identity.
    let ready_until = Instant::now() + Duration::from_secs(5);
    let mut go = [0; 1];
    let authorized = loop {
        if CANCEL.load(Ordering::SeqCst) || Instant::now() >= ready_until {
            break false;
        }
        match channel.read(&mut go) {
            Ok(1) => break go[0] == b'G',
            Ok(_) => break false,
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(_) => break false,
        }
    };
    if authorized {
        journal.started = true;
        write(&operation.join("journal.json"), &journal)?;
        if let Err(error) = execute(&spec, &mut channel, &mut journal) {
            journal.status = "interrupted".into();
            journal.reason = Some(error.to_string());
            // execute owns cleanup once it spawns. Pre-spawn failure is settled.
        }
    } else {
        journal.status = "interrupted".into();
        journal.reason = Some("cancelled before GO".into());
        journal.reaped = true;
    }
    journal.finished_ms = Some(crate::daemon::now());
    write(&operation.join("journal.json"), &journal)
}

fn nonblocking(fd: RawFd) -> Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

struct Group(std::process::Child, bool);
impl Drop for Group {
    fn drop(&mut self) {
        // Keep the unreaped leader until signalling so its PID cannot be reused.
        if self.1 {
            unsafe {
                libc::kill(-(self.0.id() as i32), libc::SIGKILL);
            }
            let _ = self.0.wait();
        }
    }
}

fn collect(pipe: &mut impl Read, bytes: &mut Vec<u8>, total: &mut usize) -> Result<()> {
    loop {
        let mut chunk = [0; 8192];
        match pipe.read(&mut chunk) {
            Ok(0) => return Ok(()),
            Ok(n) => {
                let keep = n.min(MAX_OUTPUT.saturating_sub(*total));
                bytes.extend_from_slice(&chunk[..keep]);
                *total += n;
                if *total > MAX_OUTPUT {
                    bail!("verification output limit exceeded");
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.into()),
        }
    }
}

fn check_control(channel: &mut UnixStream, deadline_ms: i64) -> Result<()> {
    let mut input = [0; 1];
    match channel.read(&mut input) {
        Ok(_) => bail!("verification cancelled or daemon disconnected"),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted
            ) => {}
        Err(_) => bail!("verification control channel lost"),
    }
    if CANCEL.load(Ordering::SeqCst) {
        bail!("verification cancelled");
    }
    if crate::daemon::now() >= deadline_ms {
        bail!("verification deadline elapsed");
    }
    Ok(())
}

fn project_command(spec: &Spec) -> Result<Command> {
    if crate::daemon::now() >= spec.deadline_ms {
        bail!("verification deadline elapsed");
    }
    source::integrity(&spec.source, &spec.entries)?;
    let root = fs::canonicalize(&spec.source)?;
    let cwd = fs::canonicalize(root.join(source::relative(&spec.cwd, true)?))?;
    if !cwd.starts_with(&root) || !cwd.is_dir() {
        bail!("verification cwd escapes the private source");
    }
    let program = fs::canonicalize(&spec.runtime.program)?;
    let cargo_dependencies = spec
        .dependencies
        .as_ref()
        .is_some_and(|plan| plan.cargo.is_some());
    if cargo_dependencies && program.file_name().is_none_or(|name| name != "cargo") {
        bail!("Cargo dependencies require a Cargo check command");
    }
    if !program.starts_with(&root) && !spec.runtime.roots.iter().any(|p| program.starts_with(p)) {
        bail!("verification executable escaped runtime scope");
    }
    if let Some(hash) = &spec.runtime.program_sha256 {
        if source::digest(&fs::read(&program)?) != *hash {
            bail!("verification runtime changed before launch");
        }
    }
    for value in spec.runtime.env.values() {
        let path = Path::new(value);
        if path.starts_with(&spec.scratch) {
            fs::create_dir_all(path)?;
        }
    }
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.arg("-p").arg(&spec.sandbox).arg(program);
    if cargo_dependencies {
        command.arg("--config").arg(super::verification_cargo::config_path(spec));
        if !spec.argv.iter().any(|argument| argument == "--locked") {
            command.arg("--locked");
        }
        if !spec.argv.iter().any(|argument| argument == "--offline") {
            command.arg("--offline");
        }
    }
    command
        .args(&spec.argv[1..])
        .current_dir(cwd)
        .env_clear()
        .envs(&spec.runtime.env)
        .stdin(Stdio::null())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .process_group(0);
    unsafe {
        command.pre_exec(|| {
            libc::signal(libc::SIGINT, libc::SIG_DFL);
            libc::signal(libc::SIGTERM, libc::SIG_DFL);
            libc::signal(libc::SIGPIPE, libc::SIG_DFL);
            Ok(())
        });
    }
    Ok(command)
}

/// The process cannot exec any project code until the supervisor has recorded
/// this exact PID/birth. exec preserves that identity and its owned group.
pub(crate) fn child_entry(fd: RawFd, operation: &Path, expected: &str) -> Result<()> {
    let mut channel = unsafe { UnixStream::from_raw_fd(fd) };
    inherit(fd, false)?;
    channel.set_read_timeout(Some(Duration::from_secs(5)))?;
    let spec: Spec = read(&operation.join("spec.json"))?;
    if spec.operation != operation || source::digest(&serde_json::to_vec(&spec)?) != expected {
        bail!("verification child specification integrity failed");
    }
    let me = identity(std::process::id())
        .ok_or_else(|| anyhow!("verification child identity unavailable"))?;
    channel.write_all(format!("{}\n", serde_json::to_string(&me)?).as_bytes())?;
    let mut go = [0];
    channel.read_exact(&mut go)?;
    if go != [b'G'] {
        bail!("verification child cancelled before GO");
    }
    drop(channel);
    if let Some(plan) = &spec.dependencies {
        dependencies::prepare(plan, &spec)?;
    }
    let error = project_command(&spec)?.exec();
    Err(error.into())
}

#[cfg(test)]
mod compatibility_tests {
    use super::*;

    #[test]
    fn legacy_spec_deserialization_preserves_its_hash_serialization() {
        let legacy = r#"{"run":"r","request":"q","generation":1,"revision":2,"commit":"abc","common":"/repo/.git","integration":"/repo/worktree","operation":"/private/op","source":"/private/op/source","scratch":"/private/op/scratch","argv":["node","test.js"],"cwd":".","timeout_ms":1000,"deadline_ms":2000,"entries":[],"runtime":{"roots":[],"env":{},"program":"/usr/bin/node","program_sha256":null},"sandbox":"(version 1)"}"#;
        let spec: Spec = serde_json::from_str(legacy).unwrap();
        assert!(spec.dependency_request.is_none());
        assert!(spec.dependencies.is_none());
        assert_eq!(serde_json::to_string(&spec).unwrap(), legacy);
    }
}

fn execute(spec: &Spec, channel: &mut UnixStream, journal: &mut Journal) -> Result<()> {
    journal.reaped = true; // No child yet.
                           // Validate before launching the pre-exec gate, then validate again there.
    let _ = project_command(spec)?;
    let (mut gate, child_gate) = socketpair()?;
    let inherited = child_gate.as_raw_fd();
    let mut command = Command::new(std::env::current_exe()?);
    command
        .arg("swarm-verification-child")
        .arg(child_gate.as_raw_fd().to_string())
        .arg(&spec.operation)
        .arg(&journal.spec_sha256)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    unsafe {
        command.pre_exec(move || inherit(inherited, true));
    }
    let spawned = command.spawn();
    drop(child_gate);
    let mut group = Group(spawned?, true);
    journal.reaped = false;
    let pgid = group.0.id() as i32;
    let mut out = group.0.stdout.take().unwrap();
    let mut err = group.0.stderr.take().unwrap();
    nonblocking(out.as_raw_fd())?;
    nonblocking(err.as_raw_fd())?;
    nonblocking(channel.as_raw_fd())?;
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut total = 0;
    let mut exit = None;
    let outcome = (|| -> Result<()> {
        let child = read_ready(&gate)?;
        if child.pid != group.0.id() || !alive(&child) {
            bail!("verification child identity mismatch");
        }
        journal.child = Some(child);
        write(&spec.operation.join("journal.json"), journal)?;
        check_control(channel, spec.deadline_ms)?;
        gate.write_all(b"G")?;
        drop(gate);
        loop {
            collect(&mut out, &mut stdout, &mut total)?;
            collect(&mut err, &mut stderr, &mut total)?;
            check_control(channel, spec.deadline_ms)?;
            // WNOWAIT keeps the group leader reserved until cleanup signals it.
            let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
            let rc = unsafe {
                libc::waitid(
                    libc::P_PID,
                    group.0.id() as _,
                    &mut info,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
                )
            };
            if rc != 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            if unsafe { info.si_pid() } != 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    })();
    // A successful shell can leave children behind. Kill and drain the owned
    // process group before any terminal receipt, including success.
    unsafe {
        libc::kill(-pgid, libc::SIGKILL);
    }
    let settle = Instant::now() + Duration::from_secs(3);
    let gone = loop {
        if drained_except_leader(pgid as u32) {
            break true;
        }
        if Instant::now() >= settle {
            break false;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    // Keep the leader unreaped during group draining: its PID/birth remains a
    // valid recovery identity if the supervisor crashes during cleanup.
    if let Ok(status) = group.0.wait() {
        exit = Some(status);
    }
    group.1 = false;
    drop(group);
    let drain = collect(&mut out, &mut stdout, &mut total)
        .and_then(|_| collect(&mut err, &mut stderr, &mut total));
    journal.reaped = gone && exit.is_some();
    journal.exit_code = exit.as_ref().and_then(|e| e.code());
    journal.signal = exit.as_ref().and_then(|e| e.signal());
    journal.stdout = String::from_utf8_lossy(&stdout).into_owned();
    journal.stderr = String::from_utf8_lossy(&stderr).into_owned();
    outcome?;
    drain?;
    if !journal.reaped {
        bail!("verification process-group exit is unconfirmed");
    }
    source::integrity(&spec.source, &spec.entries)?;
    journal.status = if exit.is_some_and(|e| e.success()) {
        "passed"
    } else {
        "failed"
    }
    .into();
    Ok(())
}

pub(super) fn read_ready(channel: &UnixStream) -> Result<Identity> {
    channel.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut bytes = Vec::new();
    BufReader::new(channel.try_clone()?)
        .take(4096)
        .read_until(b'\n', &mut bytes)?;
    if bytes.last() != Some(&b'\n') {
        bail!("verification supervisor readiness unavailable");
    }
    Ok(serde_json::from_slice(&bytes)?)
}

/// Run one already-prepared private operation while retaining the control
/// channel as a daemon-lifetime lease. If this process exits, the supervisor
/// observes EOF and kills/drains the complete child process group.
pub(crate) fn run_owned(executable: &Path, spec: &Spec) -> Result<Journal> {
    let raw = serde_json::to_vec(spec)?;
    let hash = source::digest(&raw);
    write(&spec.operation.join("spec.json"), spec)?;
    let (mut channel, child_channel) = socketpair()?;
    let inherited = child_channel.as_raw_fd();
    let mut command = Command::new(executable);
    command
        .arg("swarm-verification-supervisor")
        .arg(inherited.to_string())
        .arg(&spec.operation)
        .arg(&hash)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    unsafe { command.pre_exec(move || inherit(inherited, true)); }
    let mut child = command.spawn()?;
    drop(child_channel);
    let ready = read_ready(&channel)?;
    if ready.pid != child.id() || !alive(&ready) {
        drop(channel);
        let _ = child.wait();
        bail!("verification supervisor identity mismatch");
    }
    channel.write_all(b"G")?;
    loop {
        if child.try_wait()?.is_some() { break; }
        if crate::daemon::now() >= spec.deadline_ms.saturating_add(5_000) {
            let _ = channel.write_all(b"C");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    drop(channel);
    let journal: Journal = read(&spec.operation.join("journal.json"))?;
    if journal.spec_sha256 != hash
        || journal.supervisor != ready
        || !journal.reaped
        || journal.finished_ms.is_none()
    {
        bail!("verification supervisor terminal receipt is incomplete");
    }
    Ok(journal)
}
