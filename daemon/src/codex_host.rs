//! One Codex app server per signed-in account.
//!
//! Codex keeps one sign-in per app-server process: the process builds a single `AuthManager` from
//! its startup config (`CODEX_HOME`) and every thread it hosts shares it (codex-rs
//! app-server/src/lib.rs, `AuthManager::shared_from_config`; message_processor.rs hands that one
//! manager to the `ThreadManager`). Everything else an Overseer agent needs is per thread:
//! `thread/start` and `thread/resume` take `cwd`, `model`, `approvalPolicy`, `sandbox` and a
//! `config` map of overrides (MCP servers, features), and `turn/start` takes `effort`,
//! `sandboxPolicy` and image input (app-server-protocol v2 thread.rs and turn.rs). So every agent on
//! one account is a thread inside one process, and only another account (or another process-level
//! environment) gets another process.
//!
//! The pieces:
//! - `overseerd codex-host <dir>` owns the one `codex app-server --listen unix://…` of an account.
//!   It starts when the first agent of the account needs it and stops when the last one has gone:
//!   each agent holds a lease (a connection to the host's lease socket, or the starting agent's
//!   stdin pipe), and when no lease is left the host stops Codex and exits. Nothing idles.
//! - `overseerd codex-attach <codex> <args…>` is what a run's supervisor starts in place of Codex:
//!   it takes a lease, opens its own connection to the account's server (a WebSocket on the Unix
//!   socket, as Codex's own `unix://` transport serves it) and relays the run's JSON-RPC lines.
//!   Codex gives each connection its own request ids, approvals and thread subscriptions; it also
//!   subscribes every connection to every sub-agent thread any agent spawns (lib.rs,
//!   `thread_created_rx` → `try_attach_thread_listener` with all initialized connections), so the
//!   attach drops the notifications and requests of sub-agent threads whose parent is not one of
//!   its own. Stopping one agent closes only its connection; the others go on.

use anyhow::{anyhow, bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::io::{BufRead, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio_tungstenite::tungstenite::Message;

/// What makes one app-server process: the Codex program, its process-level arguments and its
/// environment (which carries the account's `CODEX_HOME`). Anything that differs gets its own.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HostSpec {
    pub program: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// The server's own folder. Codex reads project configuration from it for requests that name
    /// no thread (`mcpServerStatus/list` without `threadId`), so a read of one project's tools
    /// gets a server of its own there; agents' servers run in a neutral folder.
    #[serde(default)]
    pub cwd: Option<String>,
}

impl HostSpec {
    pub fn key(&self) -> String {
        use sha2::Digest;
        let text = serde_json::to_string(self).unwrap_or_default();
        format!("{:x}", sha2::Sha256::digest(text.as_bytes()))[..24].to_string()
    }
}

pub fn hosts_root() -> PathBuf {
    crate::paths::data_dir().join("codex-hosts")
}

fn host_dir(key: &str) -> PathBuf {
    hosts_root().join(key)
}

fn lease_socket(key: &str) -> PathBuf {
    crate::paths::short_socket(&format!("cxl-{}.sock", &key[..12]))
}

fn app_socket(key: &str) -> PathBuf {
    crate::paths::short_socket(&format!("cxa-{}.sock", &key[..12]))
}

/// The hosts that are running now (a lease socket answers): for tests and the account view.
pub fn running_hosts() -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(hosts_root()) else { return Vec::new() };
    let mut keys: Vec<String> = entries.flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|key| key.len() >= 12 && std::os::unix::net::UnixStream::connect(lease_socket(key)).is_ok())
        .collect();
    keys.sort();
    keys
}

/// Removes what Overseer made for one Codex home (`None`: this computer's own): the folders of
/// its stopped servers and its "settings off" folder of links.
pub fn forget_home(codex_home: Option<&str>) {
    let off = default_home(codex_home).map(|account| settings_off_dir(&crate::paths::data_dir(), &account));
    let off_home = off.as_ref().map(|dir| dir.display().to_string());
    let running = running_hosts();
    let mut in_use = false;

    for dir in std::fs::read_dir(hosts_root()).into_iter().flatten().flatten().map(|entry| entry.path()) {
        let key = dir.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let spec: Option<HostSpec> = std::fs::read(dir.join("spec.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
        let Some(spec) = spec else { continue };
        let home = spec.env.get("CODEX_HOME").map(String::as_str);
        if home != codex_home && (home.is_none() || home != off_home.as_deref()) {
            continue;
        }
        if running.contains(&key) {
            in_use = true;
            continue;
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
    if let (Some(off), false) = (off, in_use) {
        let _ = std::fs::remove_dir_all(off);
    }
}

/// The Codex home an account's login is in: the one given, else this computer's own.
fn default_home(codex_home: Option<&str>) -> Option<PathBuf> {
    codex_home.filter(|home| !home.is_empty()).map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".codex")))
}

fn lock_file(dir: &Path, operation: libc::c_int) -> Result<std::fs::File> {
    let file = std::fs::OpenOptions::new().create(true).read(true).write(true).truncate(false)
        .open(dir.join("start.lock"))?;
    use std::os::unix::io::AsRawFd;
    if unsafe { libc::flock(file.as_raw_fd(), operation) } != 0 {
        bail!("could not lock the Codex host folder: {}", std::io::Error::last_os_error());
    }
    Ok(file)
}

fn log_tail(path: &Path) -> String {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().rev().take(5).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join("\n")
}

/// A lease on an account's app server: while it is held the server keeps running. Dropping it
/// lets the server stop once no other agent holds one.
pub struct Lease {
    _lease: LeaseHandle,
    pub app_socket: PathBuf,
    /// The host's folder: where it writes Codex's exit code (`codex-exit`) when Codex ends.
    pub dir: PathBuf,
}

enum LeaseHandle {
    Socket(#[allow(dead_code)] std::os::unix::net::UnixStream),
    Started(#[allow(dead_code)] std::process::ChildStdin),
}

/// Take a lease on the server `spec` describes, starting it first when none runs.
pub fn lease(spec: &HostSpec) -> Result<Lease> {
    let key = spec.key();
    let dir = host_dir(&key);
    crate::paths::ensure_private_dir(&hosts_root())?;
    crate::paths::ensure_private_dir(&dir)?;
    let _lock = lock_file(&dir, libc::LOCK_EX)?;
    if let Ok(mut socket) = std::os::unix::net::UnixStream::connect(lease_socket(&key)) {
        let mut line = String::new();
        let mut reader = std::io::BufReader::new(socket.try_clone()?);
        if reader.read_line(&mut line).is_ok() && line.trim() == "ready" {
            let _ = socket.flush();
            return Ok(Lease { _lease: LeaseHandle::Socket(socket), app_socket: app_socket(&key), dir });
        }
        // A host that is stopping (it closed the lease before answering): start another.
    }
    // Only the starter may publish a spec. Hold start.lock through the host's read and ready signal.
    crate::paths::write_bytes_atomic(&dir.join("spec.json"), &serde_json::to_vec(spec)?, 0o600)?;
    let log = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("host.log"))?;
    let mut command = std::process::Command::new(std::env::current_exe()?);
    command.arg("codex-host").arg(&dir)
        .current_dir(crate::adapters::neutral_dir())
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(log);
    unsafe {
        use std::os::unix::process::CommandExt;
        // Its own session: stopping or interrupting one agent (a signal to that agent's process
        // group) never reaches the server the other agents use.
        command.pre_exec(|| { libc::setsid(); Ok(()) });
    }
    let mut child = command.spawn().context("starting the Codex host")?;
    let stdin = child.stdin.take().ok_or_else(|| anyhow!("the Codex host has no stdin"))?;
    let stdout = child.stdout.take().ok_or_else(|| anyhow!("the Codex host has no stdout"))?;
    let mut line = String::new();
    std::io::BufReader::new(stdout).read_line(&mut line)?;
    std::thread::spawn(move || { let _ = child.wait(); });
    if line.trim() != "ready" {
        bail!("the Codex app server did not start: {}", log_tail(&dir.join("host.log")));
    }
    Ok(Lease { _lease: LeaseHandle::Started(stdin), app_socket: app_socket(&key), dir })
}

/// Codex's exit code, written by the host into its folder when Codex ends while agents use it.
const EXIT_FILE: &str = "codex-exit";
/// `relay`'s result when the server closed the connection: the attach then exits as Codex did.
const SERVER_CLOSED: i32 = -1;

/// The code an agent whose server closed its connection exits with: Codex's own, as the host
/// recorded it (a server that ended cleanly ends the agent cleanly), or 1 when Codex did not end.
fn server_closed_code(dir: &Path) -> i32 {
    let end = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        if let Some(code) = std::fs::read_to_string(dir.join(EXIT_FILE)).ok().and_then(|t| t.trim().parse().ok()) {
            return code;
        }
        if std::time::Instant::now() >= end { return 1; }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// `overseerd codex-host <dir>`: run one account's app server for as long as leases are held.
pub fn host_main(args: &[String]) -> i32 {
    let Some(dir) = args.first() else { eprintln!("usage: overseerd codex-host <dir>"); return 2 };
    let runtime = match tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => { eprintln!("codex host: {error}"); return 1 }
    };
    match runtime.block_on(host(PathBuf::from(dir))) {
        Ok(()) => 0,
        Err(error) => { eprintln!("codex host: {error:#}"); 1 }
    }
}

async fn host(dir: PathBuf) -> Result<()> {
    unsafe {
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
        libc::signal(libc::SIGINT, libc::SIG_IGN);
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }
    let spec: HostSpec = serde_json::from_slice(&std::fs::read(dir.join("spec.json"))?)?;
    let key = spec.key();
    let _ = std::fs::remove_file(dir.join(EXIT_FILE));
    let app = app_socket(&key);
    let lease_path = lease_socket(&key);
    for socket in [&app, &lease_path] {
        if let Some(parent) = socket.parent() { crate::paths::ensure_private_dir(parent)?; }
    }
    let _ = std::fs::remove_file(&app);
    let _ = std::fs::remove_file(&lease_path);
    let codex_log = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("codex.log"))?;
    let mut child = tokio::process::Command::new(&spec.program)
        .args(&spec.args)
        .arg("--listen").arg(format!("unix://{}", app.display()))
        .env_clear().envs(&spec.env)
        .current_dir(spec.cwd.as_deref().map(PathBuf::from).unwrap_or_else(crate::adapters::neutral_dir))
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null())
        .stderr(codex_log)
        .kill_on_drop(true)
        .spawn().with_context(|| format!("starting {}", spec.program))?;
    // bind() creates the path before listen(). Probe only the transport, without starting a session.
    let started = std::time::Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            let _ = std::fs::remove_file(&app);
            bail!("codex app-server exited ({status}) before listening: {}", log_tail(&dir.join("codex.log")));
        }
        match tokio::net::UnixStream::connect(&app).await {
            Ok(_) => break,
            Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {}
            Err(error) => return Err(error).context("checking the Codex app-server listener"),
        }
        if started.elapsed() > std::time::Duration::from_secs(120) {
            let _ = child.start_kill();
            bail!("codex app-server did not open its socket");
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    let listener = tokio::net::UnixListener::bind(&lease_path)?;
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&lease_path, std::fs::Permissions::from_mode(0o600))?;
    }
    let leases = Arc::new(AtomicUsize::new(1)); // the starting attach's stdin pipe
    let changed = Arc::new(tokio::sync::Notify::new());
    {
        let (leases, changed) = (leases.clone(), changed.clone());
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut stdin = tokio::io::stdin();
            let mut buf = [0u8; 64];
            while matches!(stdin.read(&mut buf).await, Ok(n) if n > 0) {}
            leases.fetch_sub(1, Ordering::SeqCst);
            changed.notify_one();
        });
    }
    println!("ready");
    let _ = std::io::stdout().flush();
    unsafe {
        let null = libc::open(c"/dev/null".as_ptr(), libc::O_WRONLY);
        if null >= 0 { libc::dup2(null, 1); libc::close(null); }
    }
    let uid = unsafe { libc::getuid() };
    // When the last lease goes the host takes the start lock (without stopping its accept loop,
    // so an agent already on its way in is still answered), and stops only if still no lease is
    // held. It keeps the lock until Codex has exited and both sockets are gone: the next agent
    // then starts a new host and never meets this one's sockets.
    let (lock_tx, mut lock_rx) = tokio::sync::mpsc::channel::<Result<std::fs::File>>(1);
    let mut locking = false;
    let outcome: Result<std::fs::File> = loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((mut stream, _)) = accepted else { continue };
                let peer = { use std::os::unix::io::AsRawFd; crate::shim::peer_uid_fd(stream.as_raw_fd()) };
                if peer != Some(uid) { continue; }
                leases.fetch_add(1, Ordering::SeqCst);
                let (leases, changed) = (leases.clone(), changed.clone());
                tokio::spawn(async move {
                    use tokio::io::{AsyncReadExt, AsyncWriteExt};
                    if stream.write_all(b"ready\n").await.is_ok() {
                        let mut buf = [0u8; 64];
                        while matches!(stream.read(&mut buf).await, Ok(n) if n > 0) {}
                    }
                    leases.fetch_sub(1, Ordering::SeqCst);
                    changed.notify_one();
                });
            }
            _ = changed.notified() => {
                if leases.load(Ordering::SeqCst) == 0 && !locking {
                    locking = true;
                    let (lock_dir, tx) = (dir.clone(), lock_tx.clone());
                    tokio::task::spawn_blocking(move || { let _ = tx.blocking_send(lock_file(&lock_dir, libc::LOCK_EX)); });
                }
            }
            Some(lock) = lock_rx.recv() => {
                locking = false;
                let lock = lock?;
                if leases.load(Ordering::SeqCst) == 0 {
                    break Ok(lock);
                }
                drop(lock);
            }
            status = child.wait() => {
                // The agents' connections close with it: each one's attach exits with Codex's code.
                use std::os::unix::process::ExitStatusExt;
                let code = status.as_ref().ok().and_then(|s| s.code().or_else(|| s.signal().map(|n| 128 + n))).unwrap_or(1);
                let _ = std::fs::write(dir.join(EXIT_FILE), code.to_string());
                break Err(anyhow!("codex app-server exited ({}) while agents used it: {}",
                    status.map(|s| s.to_string()).unwrap_or_default(), log_tail(&dir.join("codex.log"))));
            }
        }
    };
    let (_guard, result) = match outcome {
        Ok(lock) => (lock, Ok(())),
        Err(error) => {
            // A competing starter owns stale socket cleanup. Waiting here could unlink its new sockets.
            let Ok(lock) = lock_file(&dir, libc::LOCK_EX | libc::LOCK_NB) else { return Err(error) };
            (lock, Err(error))
        }
    };
    drop(listener);
    let _ = std::fs::remove_file(&lease_path);
    if let Some(pid) = child.id() {
        unsafe { libc::kill(pid as i32, libc::SIGTERM); }
        if tokio::time::timeout(std::time::Duration::from_secs(10), child.wait()).await.is_err() {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
    }
    let _ = std::fs::remove_file(&app);
    result
}

/// Which threads this connection's agent owns. Codex subscribes every connection to every
/// sub-agent thread on the server; one whose parent is not ours belongs to another agent.
#[derive(Default)]
pub struct ThreadFilter {
    owned: HashSet<String>,
    foreign: HashSet<String>,
    /// Ids of our thread/start, thread/resume and thread/fork requests: their answer names a root.
    thread_requests: HashSet<String>,
    /// Turns of our own threads still running: interrupted when the agent goes.
    active: Vec<(String, String)>,
}

fn id_text(id: &Value) -> Option<String> {
    match id {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

impl ThreadFilter {
    /// A line the agent sends to Codex.
    pub fn outgoing(&mut self, line: &str) {
        let Ok(message) = serde_json::from_str::<Value>(line) else { return };
        if matches!(message["method"].as_str(), Some("thread/start" | "thread/resume" | "thread/fork")) {
            if let Some(id) = id_text(&message["id"]) { self.thread_requests.insert(id); }
        }
    }

    /// A message from Codex: whether it reaches this agent.
    pub fn incoming(&mut self, text: &str) -> bool {
        let Ok(message) = serde_json::from_str::<Value>(text) else { return true };
        if message.get("method").is_none() {
            if let Some(id) = id_text(&message["id"]) {
                if self.thread_requests.remove(&id) {
                    if let Some(thread) = message["result"]["thread"]["id"].as_str() {
                        self.owned.insert(thread.to_string());
                    }
                }
            }
            return true;
        }
        let params = &message["params"];
        if message["method"] == "thread/started" {
            let thread = &params["thread"];
            let Some(id) = thread["id"].as_str() else { return true };
            match thread["parentThreadId"].as_str() {
                Some(parent) if !self.owned.contains(parent) => {
                    self.foreign.insert(id.to_string());
                    return false;
                }
                _ => { self.owned.insert(id.to_string()); }
            }
            return true;
        }
        let Some(thread) = params["threadId"].as_str() else { return true };
        if self.foreign.contains(thread) {
            return false;
        }
        match message["method"].as_str() {
            Some("turn/started") => if let Some(turn) = params["turn"]["id"].as_str() {
                self.active.push((thread.to_string(), turn.to_string()));
            },
            Some("turn/completed") => if let Some(turn) = params["turn"]["id"].as_str() {
                self.active.retain(|(t, u)| !(t == thread && u == turn));
            },
            _ => {}
        }
        true
    }

    fn interrupts(&self) -> Vec<String> {
        self.active.iter().enumerate().map(|(n, (thread, turn))| json!({"id": format!("ovs-attach-interrupt-{n}"),
            "method": "turn/interrupt", "params": {"threadId": thread, "turnId": turn}}).to_string()).collect()
    }
}

/// A line in the hosts' own log, for a failure nobody else would see (a metadata read's attach
/// has no stderr): no message content, only what failed.
fn note(text: &str) {
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(hosts_root().join("attach.log")) {
        let _ = writeln!(file, "{} [{}] {text}", crate::daemon::now(), std::process::id());
    }
}

/// The arguments that start one agent's connection to its account's server: the daemon's own data
/// folder (a harness's environment never carries it), then Codex and its process-level arguments.
pub fn attach_args(program: &str, codex_args: &[String]) -> Vec<String> {
    attach_args_with(program, codex_args, None, false)
}

/// The same, for a server that runs in `cwd` (a project's own tool read).
pub fn attach_args_in(program: &str, codex_args: &[String], cwd: Option<&Path>) -> Vec<String> {
    attach_args_with(program, codex_args, cwd, false)
}

/// `settings_off`: the built-in "Codex: your settings" mod is off for this agent, so its server
/// runs on a Codex home holding only the account's login and sessions (see [`settings_off_home`]).
pub fn attach_args_with(program: &str, codex_args: &[String], cwd: Option<&Path>, settings_off: bool) -> Vec<String> {
    let mut args = vec!["codex-attach".to_string(), "--home".into(), crate::paths::data_dir().display().to_string()];
    if let Some(cwd) = cwd.filter(|c| *c != crate::adapters::neutral_dir()) {
        args.extend(["--cwd".to_string(), cwd.display().to_string()]);
    }
    if settings_off {
        args.push("--settings-off".into());
    }
    args.push(program.to_string());
    args.extend(codex_args.iter().cloned());
    args
}

/// Where an account's "settings off" Codex home is, made or not.
fn settings_off_dir(data: &Path, account_home: &Path) -> PathBuf {
    use sha2::Digest;
    let key = format!("{:x}", sha2::Sha256::digest(account_home.display().to_string().as_bytes()));
    data.join("codex-settings-off").join(&key[..16])
}

/// The Codex home a "settings off" server runs on. Codex reads its user layer from
/// `$CODEX_HOME/config.toml` and `$CODEX_HOME/AGENTS.md`, and its app server has no switch that
/// skips them (`codex app-server` builds `LoaderOverrides::default()`, cli/src/main.rs; only
/// `exec --ignore-user-config` sets `ignore_user_config`). So this folder, in Overseer's data,
/// holds only links to the account's `auth.json` (written in place by `FileAuthStorage::save`,
/// login/src/auth/storage.rs, so a refresh reaches the account) and `sessions/` (where
/// `find_thread_path_by_id_str` falls back to look, rollout/src/list.rs, so threads resume either
/// way and usage still reads them). Nothing of the account is copied.
pub fn settings_off_home(data: &Path, account_home: &Path) -> Result<PathBuf> {
    let home = settings_off_dir(data, account_home);
    std::fs::create_dir_all(&home)?;
    std::fs::create_dir_all(account_home.join("sessions"))?;
    for name in ["auth.json", "sessions"] {
        let link = home.join(name);
        let target = account_home.join(name);
        if std::fs::read_link(&link).ok().as_deref() != Some(target.as_path()) {
            let _ = std::fs::remove_file(&link);
            std::os::unix::fs::symlink(&target, &link)?;
        }
    }
    Ok(home)
}

/// `overseerd codex-attach --home <data> [--cwd <dir>] [--settings-off] <codex> <args…>`: one
/// agent's connection to its account's server.
pub fn attach_main(args: &[String]) -> i32 {
    let (Some("--home"), Some(home)) = (args.first().map(String::as_str), args.get(1)) else {
        eprintln!("usage: overseerd codex-attach --home <data> [--cwd <dir>] [--settings-off] <codex> <args…>"); return 2
    };
    let mut rest = &args[2..];
    let mut cwd = None;
    let mut settings_off = false;
    loop {
        match rest.first().map(String::as_str) {
            Some("--cwd") if rest.len() > 1 => { cwd = Some(rest[1].clone()); rest = &rest[2..]; }
            Some("--settings-off") => { settings_off = true; rest = &rest[1..]; }
            _ => break,
        }
    }
    let Some(program) = rest.first() else { eprintln!("codex-attach: no Codex program"); return 2 };
    // The hosts and their sockets live in the daemon's data folder; Codex never sees it.
    std::env::set_var("OVERSEER_HOME", home);
    // One server serves every agent on the account, so it carries no one agent's identity: the
    // run id and token (#834) stay out of its environment and so out of its key.
    let mut env: BTreeMap<String, String> = std::env::vars()
        .filter(|(k, _)| k != "OVERSEER_HOME" && k != crate::deploy_after_turn::RUN_ID_ENV && k != crate::deploy_after_turn::RUN_TOKEN_ENV)
        .collect();
    if settings_off {
        let account = env.get("CODEX_HOME").filter(|h| !h.is_empty()).map(PathBuf::from)
            .or_else(|| env.get("HOME").map(|h| Path::new(h).join(".codex")));
        let Some(account) = account else { eprintln!("codex-attach: no Codex home to read the login from"); return 1 };
        match settings_off_home(Path::new(home), &account) {
            Ok(off) => { env.insert("CODEX_HOME".into(), off.display().to_string()); }
            Err(error) => { note(&format!("settings off: {error:#}")); eprintln!("codex attach: {error:#}"); return 1 }
        }
    }
    let mut codex_args = rest[1..].to_vec();
    if settings_off {
        // That home is Overseer's own and starts empty: Codex's plugins (on by default) would sync
        // their curated repository into it at server startup, a `git fetch` of
        // github.com/openai/plugins.git (core-plugins startup_sync.rs, started from
        // app-server message_processor.rs). Plugins are the user's settings, which off leaves out:
        // Codex's typed feature switch turns them off for this server.
        codex_args.extend(["-c".to_string(), "features.plugins=false".to_string()]);
    }
    let spec = HostSpec { program: program.clone(), args: codex_args, env, cwd };
    let lease = match lease(&spec) {
        Ok(lease) => lease,
        Err(error) => { note(&format!("lease: {error:#}")); eprintln!("{error:#}"); return 1 }
    };
    let runtime = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => { eprintln!("codex attach: {error}"); return 1 }
    };
    let code = match runtime.block_on(relay(&lease.app_socket)) {
        Ok(code) => code,
        Err(error) => { note(&format!("relay: {error:#}")); eprintln!("codex attach: {error:#}"); 1 }
    };
    // Tokio's stdin read sits on a blocking thread that only stdin's end would release: never
    // wait for it, or an agent whose server went away would never exit.
    runtime.shutdown_background();
    let code = if code == SERVER_CLOSED { server_closed_code(&lease.dir) } else { code };
    drop(lease);
    code
}

async fn relay(app: &Path) -> Result<i32> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
    let stream = tokio::net::UnixStream::connect(app).await.context("connecting to the Codex app server")?;
    let (ws, _) = tokio_tungstenite::client_async("ws://localhost/", stream).await
        .context("opening the Codex app-server connection")?;
    let (mut sink, mut source) = ws.split();
    let filter = Arc::new(Mutex::new(ThreadFilter::default()));
    let mut stdin = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    let mut stdout = tokio::io::stdout();
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let mut int = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
    let code = loop {
        tokio::select! {
            line = stdin.next_line() => match line {
                Ok(Some(line)) => {
                    if line.trim().is_empty() { continue; }
                    filter.lock().unwrap().outgoing(&line);
                    if sink.send(Message::text(line)).await.is_err() { break 1; }
                }
                // The run is done with this turn: leave, stopping nothing of the others.
                _ => break 0,
            },
            message = source.next() => match message {
                Some(Ok(Message::Text(text))) => {
                    if filter.lock().unwrap().incoming(text.as_str()) {
                        stdout.write_all(text.as_bytes()).await?;
                        stdout.write_all(b"\n").await?;
                        stdout.flush().await?;
                    }
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_) | Message::Binary(_))) => {}
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => {
                    eprintln!("the Codex app server closed this agent's connection");
                    break SERVER_CLOSED;
                }
            },
            _ = term.recv() => break 143,
            _ = int.recv() => break 130,
        }
    };
    // An agent that goes while its turn runs stops that turn, so it does not go on unseen.
    let interrupts = filter.lock().unwrap().interrupts();
    for line in interrupts {
        let _ = sink.send(Message::text(line)).await;
    }
    let _ = sink.close().await;
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sub_agents_of_other_agents_are_filtered_and_ours_kept() {
        let mut f = ThreadFilter::default();
        f.outgoing(r#"{"id":"ovs-thread","method":"thread/start","params":{}}"#);
        assert!(f.incoming(r#"{"id":"ovs-thread","result":{"thread":{"id":"root-a"}}}"#));
        // Another agent's root is never sent to us; its sub-agent is, to every connection.
        assert!(!f.incoming(r#"{"method":"thread/started","params":{"thread":{"id":"child-b","parentThreadId":"root-b"}}}"#));
        assert!(!f.incoming(r#"{"method":"item/completed","params":{"threadId":"child-b","turnId":"t","item":{}}}"#));
        assert!(!f.incoming(r#"{"id":9,"method":"item/commandExecution/requestApproval","params":{"threadId":"child-b"}}"#));
        assert!(f.incoming(r#"{"method":"thread/started","params":{"thread":{"id":"child-a","parentThreadId":"root-a"}}}"#));
        assert!(f.incoming(r#"{"method":"thread/started","params":{"thread":{"id":"grand-a","parentThreadId":"child-a"}}}"#));
        assert!(f.incoming(r#"{"id":10,"method":"item/commandExecution/requestApproval","params":{"threadId":"grand-a"}}"#));
        // Account-wide notifications reach every agent on the account.
        assert!(f.incoming(r#"{"method":"account/rateLimits/updated","params":{"rateLimits":{}}}"#));
        assert!(f.incoming(r#"{"method":"turn/started","params":{"threadId":"root-a","turn":{"id":"u1"}}}"#));
        assert_eq!(f.interrupts().len(), 1);
        assert!(f.incoming(r#"{"method":"turn/completed","params":{"threadId":"root-a","turn":{"id":"u1","status":"completed"}}}"#));
        assert!(f.interrupts().is_empty());
    }

    #[test]
    fn a_host_is_one_account_and_process_environment() {
        let spec = |home: &str| HostSpec { program: "/bin/codex".into(), args: vec!["app-server".into()],
            env: [("CODEX_HOME".to_string(), home.to_string())].into_iter().collect(), cwd: None };
        assert_eq!(spec("/a").key(), spec("/a").key());
        assert_ne!(spec("/a").key(), spec("/b").key());
    }

    #[test]
    fn the_settings_off_home_links_only_the_login_and_the_sessions() {
        let t = tempfile::tempdir().unwrap();
        let account = t.path().join("profile/codex");
        std::fs::create_dir_all(&account).unwrap();
        std::fs::write(account.join("config.toml"), "model = \"mine\"\n").unwrap();
        std::fs::write(account.join("AGENTS.md"), "mine\n").unwrap();
        let data = t.path().join("data");
        let off = settings_off_home(&data, &account).unwrap();
        assert!(off.starts_with(data.join("codex-settings-off")));
        assert_eq!(settings_off_home(&data, &account).unwrap(), off, "the same account, the same home");
        let mut names: Vec<_> = std::fs::read_dir(&off).unwrap().map(|e| e.unwrap().file_name()).collect();
        names.sort();
        assert_eq!(names, ["auth.json", "sessions"]);
        // A login written through the link lands in the account (Codex truncates and writes in place).
        std::fs::write(off.join("auth.json"), "{\"tokens\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(account.join("auth.json")).unwrap(), "{\"tokens\":1}");
        assert!(account.join("sessions").is_dir() && off.join("sessions").is_dir());
        let other = t.path().join("other/codex");
        std::fs::create_dir_all(&other).unwrap();
        assert_ne!(settings_off_home(&data, &other).unwrap(), off, "each account has its own");
    }

}
