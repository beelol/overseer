//! Crash-reconcilable owner for one isolated Mod program invocation.
//!
//! The daemon publishes the supervisor's exact OS identity before sending GO.
//! Input therefore cannot be replayed after a parent crash: an uncommitted
//! supervisor sees EOF, waits for qualified recovery, and exits unstarted.
use super::{ArtifactRef, OperationView, Outcome, Point};
use crate::{
    daemon::{now, Daemon},
    mods::{library, runner},
    paths,
    store::Store,
};
use anyhow::{anyhow, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::CString,
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Read, Seek, SeekFrom, Write},
    mem::MaybeUninit,
    os::fd::{AsRawFd, FromRawFd, RawFd},
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};

const MAX_WIRE: u64 = 2 * 1024 * 1024;
const MAX_JOURNAL: u64 = 4096;
const OPERATION_DEADLINE: Duration = Duration::from_secs(12);
static TERMINATE: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct Identity {
    pid: u32,
    birth: [u64; 2],
}

#[derive(Debug, Serialize, Deserialize)]
struct Config {
    generation: String,
    operation_fd: RawFd,
    program: PathBuf,
    sha256: String,
    recipe: crate::mods::manifest::ProgramRecipe,
    scratch: PathBuf,
}

#[derive(Debug, Serialize, Deserialize)]
struct Journal {
    generation: String,
    pid: u32,
    birth: [u64; 2],
    artifact_started: bool,
    reaped: bool,
    outcome: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Message {
    Ready {
        pid: u32,
        birth: [u64; 2],
    },
    Go {
        input: String,
    },
    Cancel,
    Result {
        output: Option<String>,
        bypass: Option<String>,
    },
}

fn write_message(
    stream: &mut std::os::unix::net::UnixStream,
    message: &impl Serialize,
) -> Result<()> {
    let mut bytes = serde_json::to_vec(message)?;
    if bytes.len() as u64 > MAX_WIRE {
        return Err(anyhow!("private operation message exceeds its bound"));
    }
    bytes.push(b'\n');
    stream.write_all(&bytes)?;
    stream.flush()?;
    Ok(())
}

fn read_message<T: for<'a> Deserialize<'a>>(
    reader: &mut BufReader<std::os::unix::net::UnixStream>,
) -> Result<Option<T>> {
    let mut bytes = Vec::new();
    let read = reader
        .by_ref()
        .take(MAX_WIRE + 2)
        .read_until(b'\n', &mut bytes)?;
    if read == 0 {
        return Ok(None);
    }
    if bytes.len() as u64 > MAX_WIRE + 1 || bytes.last() != Some(&b'\n') {
        return Err(anyhow!("invalid private operation message"));
    }
    bytes.pop();
    Ok(Some(serde_json::from_slice(&bytes)?))
}

#[cfg(target_os = "macos")]
fn process_birth(pid: u32) -> Option<[u64; 2]> {
    let mut info = MaybeUninit::<libc::proc_bsdinfo>::zeroed();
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
    (info.pbi_pid == pid).then_some([info.pbi_start_tvsec, info.pbi_start_tvusec])
}

#[cfg(not(target_os = "macos"))]
fn process_birth(_pid: u32) -> Option<[u64; 2]> {
    None
}

fn identity(pid: u32) -> Result<Identity> {
    Ok(Identity {
        pid,
        birth: process_birth(pid).ok_or_else(|| anyhow!("process identity unavailable"))?,
    })
}

fn same_process(value: &Identity) -> bool {
    process_birth(value.pid).is_some_and(|birth| birth == value.birth)
}

fn set_inherited(fd: RawFd) -> Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFD, flags & !libc::FD_CLOEXEC) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

fn set_cloexec(fd: RawFd) -> Result<()> {
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFD) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

fn socketpair() -> Result<(
    std::os::unix::net::UnixStream,
    std::os::unix::net::UnixStream,
)> {
    let mut fds = [-1; 2];
    if unsafe { libc::socketpair(libc::AF_UNIX, libc::SOCK_STREAM, 0, fds.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let parent = unsafe { std::os::unix::net::UnixStream::from_raw_fd(fds[0]) };
    let child = unsafe { std::os::unix::net::UnixStream::from_raw_fd(fds[1]) };
    set_cloexec(parent.as_raw_fd())?;
    set_cloexec(child.as_raw_fd())?;
    Ok((parent, child))
}

fn create_operation(generation: &str) -> Result<(File, File, PathBuf, PathBuf)> {
    let operations_path = paths::mods_dir().join("operations");
    let parent = library::private_directory(&operations_path, true)?;
    let name = CString::new(generation)?;
    if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    parent.sync_all()?;
    let operation_path = operations_path.join(generation);
    let operation = match library::child_directory(&parent, generation.as_ref(), false, true) {
        Ok(file) => file,
        Err(error) => return Err(error),
    };
    let scratch_name = CString::new("scratch")?;
    if unsafe { libc::mkdirat(operation.as_raw_fd(), scratch_name.as_ptr(), 0o700) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    operation.sync_all()?;
    Ok((
        parent,
        operation,
        operation_path.clone(),
        operation_path.join("scratch"),
    ))
}

fn operation_identity(file: &File) -> Result<String> {
    let stat = file.metadata()?;
    Ok(json!({"dev":stat.dev(),"ino":stat.ino()}).to_string())
}

fn cleanup_owned(parent: &File, operation: &File, generation: &str) -> Result<()> {
    let name = CString::new(generation)?;
    library::discard_owned_directory(parent, &name, operation)
}

fn mark_spawn_failure(d: &Daemon, reference: &ArtifactRef, parent: &File, operation: &File) {
    let _files = library::FILE_OPERATIONS.lock().unwrap();
    let store = d.store.lock().unwrap();
    let _ = store.conn.execute(
        "UPDATE mod_artifact_references SET state='released',released_ms=?2,outcome='supervisor_not_spawned' WHERE generation=?1 AND state='preparing'",
        params![reference.generation, now()],
    );
    let _ = cleanup_owned(parent, operation, &reference.generation);
    let _ = library::finalize_retiring(&store);
}

pub(super) fn operate(
    d: &Arc<Daemon>,
    reference: ArtifactRef,
    input: &[u8],
    cancel: &AtomicBool,
    observer: &mut dyn FnMut(Point, &OperationView),
) -> Result<Outcome> {
    if input.len() > 1024 * 1024 {
        return Err(anyhow!("private operation input exceeds its bound"));
    }
    let (parent_dir, operation, operation_path, scratch) = create_operation(&reference.generation)?;
    let view = OperationView {
        journal: operation_path.join("journal.json"),
        scratch: scratch.clone(),
    };
    let op_identity = operation_identity(&operation)?;
    {
        let store = d.store.lock().unwrap();
        let changed = store.conn.execute(
            "UPDATE mod_artifact_references SET state='preparing',operation_identity=?2 WHERE generation=?1 AND state='acquired'",
            params![reference.generation, op_identity],
        )?;
        if changed != 1 {
            return Err(anyhow!("artifact reference is no longer acquired"));
        }
    }

    let (mut control, child_control) = socketpair()?;
    set_inherited(child_control.as_raw_fd())?;
    set_inherited(operation.as_raw_fd())?;
    let config = Config {
        generation: reference.generation.clone(),
        operation_fd: operation.as_raw_fd(),
        program: reference.program_path.clone(),
        sha256: reference.sha256.clone(),
        recipe: reference.recipe.clone(),
        scratch: scratch.clone(),
    };
    // Queue configuration before spawn. Once spawn succeeds the child has all
    // information needed to publish its journal even if this parent dies in
    // the next instruction.
    write_message(&mut control, &config)?;
    let mut command = Command::new(&d.exe);
    command
        .arg("mod-artifact-supervisor")
        .arg(child_control.as_raw_fd().to_string())
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            mark_spawn_failure(d, &reference, &parent_dir, &operation);
            return Err(error).context("starting private Mod supervisor");
        }
    };
    // Only the just-spawned supervisor may inherit the owned directory.
    let _ = set_cloexec(operation.as_raw_fd());
    drop(child_control);
    control.set_read_timeout(Some(Duration::from_millis(50)))?;
    let mut reader = BufReader::new(control.try_clone()?);
    let deadline = Instant::now() + Duration::from_secs(5);
    let ready = loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = write_message(&mut control, &Message::Cancel);
            return Err(anyhow!("private Mod operation cancelled before GO"));
        }
        match read_message::<Message>(&mut reader) {
            Ok(Some(Message::Ready { pid, birth })) => break Identity { pid, birth },
            Ok(Some(_)) => return Err(anyhow!("invalid supervisor readiness")),
            Ok(None) => return Err(anyhow!("supervisor exited before readiness")),
            Err(error)
                if error.downcast_ref::<std::io::Error>().is_some_and(|e| {
                    matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    )
                }) => {}
            Err(error) => return Err(error),
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(anyhow!("supervisor readiness timed out"));
        }
    };
    if ready.pid != child.id() || !same_process(&ready) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(anyhow!("supervisor identity did not match spawned child"));
    }
    observer(Point::SupervisorJournalReady, &view);
    {
        let store = d.store.lock().unwrap();
        let changed = store.conn.execute(
            "UPDATE mod_artifact_references SET state='active',supervisor=?2 WHERE generation=?1 AND state='preparing'",
            params![reference.generation, serde_json::to_string(&ready)?],
        )?;
        if changed != 1 {
            return Err(anyhow!("artifact reference lost before GO"));
        }
    }
    observer(Point::AuthorityCommittedBeforeGo, &view);
    if cancel.load(Ordering::SeqCst) {
        write_message(&mut control, &Message::Cancel)?;
        let _ = child.wait();
        let _ = super::recover(d);
        return Err(anyhow!("private Mod operation cancelled before GO"));
    }
    write_message(
        &mut control,
        &Message::Go {
            input: B64.encode(input),
        },
    )?;
    let result = loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = write_message(&mut control, &Message::Cancel);
        }
        match read_message::<Message>(&mut reader) {
            Ok(Some(Message::Result { output, bypass })) => {
                break if let Some(output) = output {
                    Outcome::Output(B64.decode(output).context("decoding private Mod output")?)
                } else {
                    Outcome::Bypass(bypass_reason(
                        bypass.as_deref().unwrap_or("runner_unavailable"),
                    ))
                }
            }
            Ok(Some(_)) => return Err(anyhow!("invalid supervisor result")),
            Ok(None) => return Err(anyhow!("supervisor exited without a result")),
            Err(error)
                if error.downcast_ref::<std::io::Error>().is_some_and(|e| {
                    matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    )
                }) =>
            {
                continue
            }
            Err(error) => return Err(error),
        }
    };
    let _ = child.wait();
    super::recover(d)?;
    Ok(result)
}

fn bypass_reason(reason: &str) -> &'static str {
    match reason {
        "cancelled" => "cancelled",
        "timeout" => "timeout",
        "input_limit" => "input_limit",
        "output_limit" => "output_limit",
        "invalid_text" => "invalid_text",
        "exit_failure" => "exit_failure",
        "program_changed" => "program_changed",
        "runner_unavailable" => "runner_unavailable",
        _ => "runner_unavailable",
    }
}

extern "C" fn terminate(_: libc::c_int) {
    TERMINATE.store(true, Ordering::SeqCst);
}

fn journal_file(operation: &File) -> Result<File> {
    let name = CString::new("journal.json")?;
    let fd = unsafe {
        libc::openat(
            operation.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn write_journal(file: &mut File, journal: &Journal) -> Result<()> {
    let bytes = serde_json::to_vec(journal)?;
    if bytes.len() as u64 > MAX_JOURNAL {
        return Err(anyhow!("private operation journal exceeds its bound"));
    }
    file.seek(SeekFrom::Start(0))?;
    file.set_len(0)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    Ok(())
}

pub(crate) fn entry(fd: RawFd) -> Result<()> {
    TERMINATE.store(false, Ordering::SeqCst);
    unsafe {
        libc::signal(libc::SIGTERM, terminate as libc::sighandler_t);
    }
    let mut stream = unsafe { std::os::unix::net::UnixStream::from_raw_fd(fd) };
    stream.set_read_timeout(Some(Duration::from_millis(50)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let config: Config =
        read_message(&mut reader)?.ok_or_else(|| anyhow!("missing supervisor config"))?;
    if config.generation.len() != 32 || !config.generation.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(anyhow!("invalid supervisor generation"));
    }
    let operation = unsafe { File::from_raw_fd(config.operation_fd) };
    let stat = operation.metadata()?;
    if !stat.is_dir() || stat.uid() != unsafe { libc::geteuid() } || stat.mode() & 0o777 != 0o700 {
        return Err(anyhow!("unsafe supervisor operation directory"));
    }
    let me = identity(std::process::id())?;
    let mut journal = Journal {
        generation: config.generation,
        pid: me.pid,
        birth: me.birth,
        artifact_started: false,
        reaped: false,
        outcome: None,
    };
    let mut journal_fd = journal_file(&operation)?;
    write_journal(&mut journal_fd, &journal)?;
    operation.sync_all()?;
    write_message(
        &mut stream,
        &Message::Ready {
            pid: me.pid,
            birth: me.birth,
        },
    )?;

    let go_deadline = Instant::now() + Duration::from_secs(30);
    let input = loop {
        match read_message::<Message>(&mut reader) {
            Ok(Some(Message::Go { input })) => break Some(B64.decode(input)?),
            Ok(Some(Message::Cancel)) => break None,
            Ok(Some(_)) => return Err(anyhow!("invalid pre-GO supervisor message")),
            Ok(None) => {
                while !TERMINATE.load(Ordering::SeqCst) && Instant::now() < go_deadline {
                    std::thread::sleep(Duration::from_millis(10));
                }
                break None;
            }
            Err(error)
                if error.downcast_ref::<std::io::Error>().is_some_and(|e| {
                    matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    )
                }) =>
            {
                if TERMINATE.load(Ordering::SeqCst) || Instant::now() >= go_deadline {
                    break None;
                }
            }
            Err(error) => return Err(error),
        }
    };

    let result = if let Some(input) = input {
        journal.artifact_started = true;
        write_journal(&mut journal_fd, &journal)?;
        let cancel = Arc::new(AtomicBool::new(false));
        let runner_cancel = cancel.clone();
        let request = runner::Request {
            program: runner::Program {
                path: config.program,
                sha256: config.sha256,
            },
            scratch: config.scratch,
            args: match config.recipe {
                crate::mods::manifest::ProgramRecipe::StdinFilterV1 => Vec::new(),
                crate::mods::manifest::ProgramRecipe::RtkCargoTestV1 => vec!["pipe".into(), "--filter".into(), "cargo-test".into()],
                crate::mods::manifest::ProgramRecipe::Step { ref args, .. } => args.clone(),
            },
            deadline: OPERATION_DEADLINE,
            max_output_bytes: 1024 * 1024,
            read_files: Vec::new(),
            env: match &config.recipe { crate::mods::manifest::ProgramRecipe::Step { env, .. } => env.clone(), _ => Vec::new() },
        };
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let _ = tx.send(runner::run(&request, &input, &runner_cancel));
        });
        loop {
            if let Ok(outcome) = rx.try_recv() {
                break Some(outcome);
            }
            if TERMINATE.load(Ordering::SeqCst) {
                cancel.store(true, Ordering::SeqCst);
            }
            match read_message::<Message>(&mut reader) {
                Ok(Some(Message::Cancel)) | Ok(None) => cancel.store(true, Ordering::SeqCst),
                Ok(Some(_)) => {}
                Err(error)
                    if error.downcast_ref::<std::io::Error>().is_some_and(|e| {
                        matches!(
                            e.kind(),
                            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                        )
                    }) => {}
                Err(_) => cancel.store(true, Ordering::SeqCst),
            }
        }
    } else {
        None
    };
    journal.reaped = true;
    journal.outcome = Some(match &result {
        Some(Outcome::Output(_)) => "output".into(),
        Some(Outcome::Bypass(reason)) => (*reason).into(),
        None => "not_started".into(),
    });
    write_journal(&mut journal_fd, &journal)?;
    if let Some(result) = result {
        let message = match result {
            Outcome::Output(bytes) => Message::Result {
                output: Some(B64.encode(bytes)),
                bypass: None,
            },
            Outcome::Bypass(reason) => Message::Result {
                output: None,
                bypass: Some(reason.into()),
            },
        };
        let _ = write_message(&mut stream, &message);
    }
    Ok(())
}

fn read_bounded(path: &Path) -> Result<Vec<u8>> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(path)?;
    let stat = file.metadata()?;
    if !stat.is_file() || stat.uid() != unsafe { libc::geteuid() } || stat.mode() & 0o777 != 0o600 {
        return Err(anyhow!("unsafe operation journal"));
    }
    let mut bytes = Vec::new();
    Read::by_ref(&mut file)
        .take(MAX_JOURNAL + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_JOURNAL {
        return Err(anyhow!("operation journal exceeds its bound"));
    }
    Ok(bytes)
}

fn matches_operation(file: &File, expected: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(expected) else {
        return false;
    };
    let Ok(stat) = file.metadata() else {
        return false;
    };
    value["dev"].as_u64() == Some(stat.dev()) && value["ino"].as_u64() == Some(stat.ino())
}

pub(super) fn recover(store: &Store) -> Result<()> {
    let rows = {
        let mut statement = store.conn.prepare(
            "SELECT generation,state,supervisor,operation_identity FROM mod_artifact_references WHERE state IN ('preparing','active')",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for (generation, state, supervisor, op_identity) in rows {
        let Some(op_identity) = op_identity else {
            continue;
        };
        let path = paths::mods_dir().join("operations").join(&generation);
        let operation = match library::private_directory(&path, false) {
            Ok(file) => file,
            Err(_) => continue,
        };
        if !matches_operation(&operation, &op_identity) {
            continue;
        }
        let bytes = match read_bounded(&path.join("journal.json")) {
            Ok(bytes) => bytes,
            Err(_) => continue,
        };
        let journal: Journal = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if journal.generation != generation {
            continue;
        }
        let observed = Identity {
            pid: journal.pid,
            birth: journal.birth,
        };
        if let Some(saved) = supervisor.as_deref() {
            let Ok(saved) = serde_json::from_str::<Identity>(saved) else {
                continue;
            };
            if saved != observed {
                continue;
            }
        } else if state != "preparing" {
            continue;
        }
        if !journal.reaped {
            if same_process(&observed) {
                unsafe {
                    libc::kill(observed.pid as i32, libc::SIGTERM);
                }
            }
            continue;
        }
        let terminal = serde_json::to_string(&journal)?;
        let changed = store.conn.execute(
            "UPDATE mod_artifact_references SET state='released',released_ms=?2,outcome=?3,terminal_proof=?4 WHERE generation=?1 AND state IN ('preparing','active')",
            params![generation, now(), journal.outcome, terminal],
        )?;
        if changed == 0 {
            continue;
        }
        let parent = match library::private_directory(&paths::mods_dir().join("operations"), false)
        {
            Ok(file) => file,
            Err(_) => continue,
        };
        if cleanup_owned(&parent, &operation, &generation).is_ok() {
            store.conn.execute(
                "UPDATE mod_artifact_references SET operation_cleanup_ms=?2 WHERE generation=?1",
                params![generation, now()],
            )?;
        }
    }
    Ok(())
}
