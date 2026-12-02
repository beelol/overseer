//! Per-run supervisor process. The daemon starts one shim per harness process.
//! The shim owns the harness pipes, records output to append-only segment files,
//! and accepts stdin/signal commands on a private control socket. Because the shim
//! runs in its own session, harness work survives a daemon crash or restart and the
//! daemon can reattach by reading the run directory.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub(crate) mod native_reply;

pub const SEGMENT_BYTES: u64 = 8 * 1024 * 1024;
/// A harness's lines are recorded whole, however long (a long thread's resume answer lists every
/// turn). Only a runaway line past this guard is left out, with a plain notice in its place.
pub const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct LaunchFile {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: BTreeMap<String, String>,
    /// Text written to stdin immediately after spawn (for stream-json harnesses).
    #[serde(default)]
    pub initial_stdin: Option<String>,
    /// Close stdin after the initial write (one-shot CLIs).
    #[serde(default)]
    pub close_stdin: bool,
    pub control_socket: String,
    /// Absolute deadline for an Auto-managed child. The supervisor enforces it
    /// even when its owning daemon is unavailable.
    #[serde(default)]
    pub auto_execution_deadline_ms: Option<u64>,
    /// Present only for a daemon-qualified native codec launch. Old files cannot
    /// acquire typed reply authority merely by naming a control operation.
    #[serde(default)]
    pub native_reply_generation: Option<i64>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ShimInfo {
    pub shim_pid: u32,
    pub child_pid: u32,
    pub started_ms: u64,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ExitInfo {
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub spawn_error: Option<String>,
    pub ended_ms: u64,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn segment_path(dir: &Path, n: u64) -> PathBuf {
    dir.join(format!("output-{n:06}.log"))
}

struct SegmentWriter {
    dir: PathBuf,
    n: u64,
    file: std::fs::File,
    len: u64,
}

impl SegmentWriter {
    fn open(dir: &Path) -> std::io::Result<Self> {
        let mut n = 0;
        while segment_path(dir, n + 1).exists() {
            n += 1;
        }
        let file = std::fs::OpenOptions::new().create(true).append(true).open(segment_path(dir, n))?;
        let len = file.metadata()?.len();
        Ok(Self { dir: dir.to_path_buf(), n, file, len })
    }

    fn record(&mut self, stream: &str, data: &[u8]) {
        let text = String::from_utf8_lossy(data);
        let text = text.trim_end_matches(['\n', '\r']);
        let rec = serde_json::json!({"t": now_ms(), "s": stream, "d": text});
        let mut line = rec.to_string();
        line.push('\n');
        if self.len + line.len() as u64 > SEGMENT_BYTES && self.len > 0 {
            if let Ok(file) = std::fs::OpenOptions::new().create(true).append(true).open(segment_path(&self.dir, self.n + 1)) {
                self.n += 1;
                self.file = file;
                self.len = 0;
            }
        }
        if self.file.write_all(line.as_bytes()).is_ok() {
            self.len += line.len() as u64;
            let _ = self.file.flush();
        }
    }
}

fn write_json(path: &Path, value: &impl Serialize) {
    let tmp = path.with_extension("tmp");
    if let Ok(text) = serde_json::to_vec(value) {
        if std::fs::write(&tmp, text).is_ok() {
            let _ = std::fs::rename(&tmp, path);
        }
    }
}

type MetadataReplies = Arc<Mutex<HashMap<String, Sender<Result<serde_json::Value, String>>>>>;

fn private_metadata_response(line: &[u8], pending: &MetadataReplies) -> bool {
    const PREFIX: &str = "ovs-auto-meta-";
    // A timed-out response is still private. Never let a late metadata frame
    // enter the append-only transcript just because its waiter has gone away.
    if !line.windows(PREFIX.len()).any(|window| window == PREFIX.as_bytes()) {
        return false;
    }
    let parsed = if line.len() <= 1024 * 1024 {
        serde_json::from_slice::<serde_json::Value>(line).ok()
    } else { None };
    if let Some(id) = parsed.as_ref().and_then(|value| value["id"].as_str()).map(str::to_owned) {
        if id.starts_with(PREFIX) {
            if let Some(sender) = pending.lock().unwrap().remove(&id) {
                let answer = parsed.ok_or_else(|| "metadata response exceeded its bound".to_string());
                let _ = sender.send(answer);
            }
            return true;
        }
    }
    // Malformed private output is discarded as well; the waiting request
    // expires at its bounded deadline and cannot leak account data to logs.
    true
}

/// The daemon's own Codex account reads (`ovs-account`, `ovs-auto-quota`)
/// travel on the harness's stdout, so their replies would enter the
/// append-only transcript verbatim: the login e-mail, the raw account id and
/// the credit balance. Before recording, keep only what the daemon uses: the
/// account type and plan, the rate-limit windows and a domain-separated
/// account fingerprint in place of the raw id. A fingerprint supplied by the
/// harness itself is discarded; only one computed here from the id is kept.
fn redact_account_reply(line: &[u8]) -> Option<Vec<u8>> {
    const IDS: [&str; 2] = ["\"ovs-account\"", "\"ovs-auto-quota\""];
    if !IDS.iter().any(|id| line.windows(id.len()).any(|window| window == id.as_bytes())) {
        return None;
    }
    let mut value: serde_json::Value = if line.len() <= 1024 * 1024 {
        serde_json::from_slice(line).ok()?
    } else { return Some(b"{\"id\":\"ovs-account-redacted\"}\n".to_vec()) };
    match value["id"].as_str() {
        Some("ovs-account") => {
            if let Some(account) = value.pointer_mut("/result/account").and_then(|a| a.as_object_mut()) {
                account.retain(|key, _| matches!(key.as_str(), "type" | "planType"));
            }
        }
        Some("ovs-auto-quota") => {
            if let Some(result) = value.get_mut("result").and_then(|r| r.as_object_mut()) {
                result.remove(crate::auto_quota::ACCOUNT_FINGERPRINT_FIELD);
                let fingerprint = crate::auto_quota::account_fingerprint(
                    &serde_json::Value::Object(result.clone())).ok();
                result.remove("accountId");
                result.remove("credits");
                if let Some(fingerprint) = fingerprint {
                    result.insert(crate::auto_quota::ACCOUNT_FINGERPRINT_FIELD.into(),
                        serde_json::Value::String(fingerprint));
                }
                for key in ["rateLimitsByLimitId", "rateLimits"] {
                    match result.get_mut(key) {
                        Some(serde_json::Value::Object(limits)) if key == "rateLimitsByLimitId" => {
                            for limit in limits.values_mut() {
                                if let Some(limit) = limit.as_object_mut() { limit.remove("credits"); }
                            }
                        }
                        Some(serde_json::Value::Object(limit)) => { limit.remove("credits"); }
                        _ => {}
                    }
                }
            }
        }
        _ => return None,
    }
    let mut out = serde_json::to_vec(&value).ok()?;
    out.push(b'\n');
    Some(out)
}

fn pump<R: Read + Send + 'static>(reader: R, stream: &'static str,
    out: Arc<Mutex<SegmentWriter>>, pending: Option<MetadataReplies>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let dir = out.lock().unwrap().dir.clone();
        let mut reader = reader;
        let handle = |buf: &[u8]| {
            if pending.as_ref().is_some_and(|pending| private_metadata_response(buf, pending)) { return; }
            if stream == "o" {
                if let Some(redacted) = redact_account_reply(buf) {
                    out.lock().unwrap().record(stream, &redacted);
                    return;
                }
            }
            out.lock().unwrap().record(stream, buf);
        };
        // Complete lines are recorded exactly as before; what is left after the last line end
        // waits for its end (or for the stream's end).
        let mut rest: Vec<u8> = Vec::new();
        let mut chunk = vec![0u8; 64 * 1024];
        let mut shown = false;
        // Bytes of a runaway line being left out, until its end.
        let mut skipped: Option<usize> = None;
        let left_out = |bytes: usize| {
            let notice = format!("Overseer left out one line of this harness's output: it was over {} MB long ({} MB so far).",
                MAX_LINE_BYTES >> 20, bytes >> 20);
            out.lock().unwrap().record("e", notice.as_bytes());
        };
        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
                Ok(n) => {
                    let mut data = &chunk[..n];
                    if let Some(count) = skipped.as_mut() {
                        match data.iter().position(|b| *b == b'\n') {
                            None => { *count += n; continue; }
                            Some(at) => { left_out(*count + at); skipped = None; data = &data[at + 1..]; }
                        }
                    }
                    rest.extend_from_slice(data);
                    // What was already in `rest` has no line end: a long line still arriving is
                    // never scanned again.
                    if !data.contains(&b'\n') {
                        if rest.len() > MAX_LINE_BYTES {
                            skipped = Some(rest.len());
                            rest = Vec::new();
                        }
                        shown = show_partial(&dir, stream, &rest, shown);
                        continue;
                    }
                    let mut start = 0;
                    while let Some(at) = rest[start..].iter().position(|b| *b == b'\n') {
                        if at + 1 > MAX_LINE_BYTES { left_out(at + 1); } else { handle(&rest[start..start + at + 1]); }
                        start += at + 1;
                    }
                    rest.drain(..start);
                    if rest.len() > MAX_LINE_BYTES {
                        skipped = Some(rest.len());
                        rest = Vec::new();
                    }
                    shown = show_partial(&dir, stream, &rest, shown);
                }
            }
        }
        if let Some(count) = skipped { left_out(count); }
        if !rest.is_empty() { handle(&rest); }
        show_partial(&dir, stream, &[], shown);
    })
}

/// A short line with no end yet (a prompt such as "Continue? [y/N] "), where the daemon's watch
/// for runs that wait on the owner can read it (AC-337). Removed once the line ends. Only short
/// text: a long JSON line still arriving is not a prompt.
pub const PARTIAL_PREFIX: &str = "partial-";
fn show_partial(dir: &Path, stream: &str, rest: &[u8], shown: bool) -> bool {
    let path = dir.join(format!("{PARTIAL_PREFIX}{stream}"));
    if !rest.is_empty() && rest.len() <= 1024 && rest.first() != Some(&b'{') {
        let _ = std::fs::write(&path, rest);
        true
    } else {
        if shown { let _ = std::fs::remove_file(&path); }
        false
    }
}

fn watch_auto_deadline(dir: PathBuf, child_pid: u32, deadline_ms: u64,
    out: Arc<Mutex<SegmentWriter>>) -> std::sync::mpsc::Sender<()> {
    use std::sync::mpsc::{channel, RecvTimeoutError};
    let (done, stopped) = channel();
    std::thread::spawn(move || {
        let wait_ms = deadline_ms.saturating_sub(now_ms());
        if !matches!(stopped.recv_timeout(Duration::from_millis(wait_ms)), Err(RecvTimeoutError::Timeout)) {
            return;
        }
        // The marker is written before the signal so a daemon that reattaches
        // can distinguish this stop from a user interrupt or harness failure.
        let _ = std::fs::write(dir.join("auto-budget.requested"), deadline_ms.to_string());
        out.lock().unwrap().record("x", b"auto execution budget elapsed");
        for (signal, next_wait) in [(libc::SIGINT, Some(10_000)),
            (libc::SIGTERM, Some(5_000)), (libc::SIGKILL, None)] {
            let _ = unsafe { libc::kill(-(child_pid as i32), signal) };
            if let Some(wait_ms) = next_wait {
                if !matches!(stopped.recv_timeout(Duration::from_millis(wait_ms)), Err(RecvTimeoutError::Timeout)) {
                    return;
                }
            }
        }
    });
    done
}

/// Entry point for `overseerd shim <run-dir>`.
pub fn run(dir: PathBuf) -> anyhow::Result<()> {
    let launch: LaunchFile = serde_json::from_slice(&std::fs::read(dir.join("launch.json"))?)?;
    unsafe {
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
        libc::signal(libc::SIGINT, libc::SIG_IGN);
        libc::signal(libc::SIGPIPE, libc::SIG_IGN);
    }
    let out = Arc::new(Mutex::new(SegmentWriter::open(&dir)?));
    let mut cmd = Command::new(&launch.program);
    cmd.args(&launch.args)
        .current_dir(&launch.cwd)
        .env_clear()
        .envs(&launch.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    unsafe {
        cmd.pre_exec(|| {
            libc::signal(libc::SIGINT, libc::SIG_DFL);
            libc::signal(libc::SIGHUP, libc::SIG_DFL);
            libc::signal(libc::SIGPIPE, libc::SIG_DFL);
            Ok(())
        });
    }
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(error) => {
            out.lock().unwrap().record("x", format!("spawn failed: {error}").as_bytes());
            write_json(&dir.join("exit.json"), &ExitInfo { code: None, signal: None, spawn_error: Some(error.to_string()), ended_ms: now_ms() });
            return Ok(());
        }
    };
    let child_pid = child.id();
    write_json(&dir.join("shim.json"), &ShimInfo { shim_pid: std::process::id(), child_pid, started_ms: now_ms() });
    let deadline_watch = launch.auto_execution_deadline_ms.map(|deadline|
        watch_auto_deadline(dir.clone(), child_pid, deadline, out.clone()));
    let stdin = Arc::new(Mutex::new(child.stdin.take()));
    let metadata_replies: MetadataReplies = Arc::new(Mutex::new(HashMap::new()));
    let t_out = pump(child.stdout.take().unwrap(), "o", out.clone(), Some(metadata_replies.clone()));
    let t_err = pump(child.stderr.take().unwrap(), "e", out.clone(), None);
    let sock_path = PathBuf::from(&launch.control_socket);
    let _ = std::fs::remove_file(&sock_path);
    let listener = UnixListener::bind(&sock_path)?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600));
    }
    let uid = unsafe { libc::getuid() };
    let native_replies = Arc::new(native_reply::Replies::new(&dir, launch.native_reply_generation));
    {
        let stdin = stdin.clone();
        let out = out.clone();
        let metadata_replies = metadata_replies.clone();
        std::thread::spawn(move || {
            for conn in listener.incoming().flatten() {
                if peer_uid(&conn) != Some(uid) {
                    continue;
                }
                let stdin = stdin.clone();
                let out = out.clone();
                let metadata_replies = metadata_replies.clone();
                let native_replies = native_replies.clone();
                std::thread::spawn(move || handle_control(conn, stdin, out, metadata_replies, native_replies, child_pid));
            }
        });
    }

    // Bring supervisor control online before writing initial input. A harness
    // that does not read stdin can fill the pipe; Stop must still be able to
    // signal that child and let this write return.
    if let Some(text) = &launch.initial_stdin {
        if let Some(pipe) = stdin.lock().unwrap().as_mut() {
            let _ = pipe.write_all(text.as_bytes());
            let _ = pipe.flush();
        }
        out.lock().unwrap().record("i", text.as_bytes());
    }
    if launch.close_stdin {
        stdin.lock().unwrap().take();
    }

    let status = child.wait();
    if let Some(done) = deadline_watch { let _ = done.send(()); }
    // Grandchildren may keep the pipes open; do not block exit on them forever.
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while (!t_out.is_finished() || !t_err.is_finished()) && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let (code, signal) = match status {
        Ok(status) => {
            use std::os::unix::process::ExitStatusExt;
            (status.code(), status.signal())
        }
        Err(_) => (None, None),
    };
    write_json(&dir.join("exit.json"), &ExitInfo { code, signal, spawn_error: None, ended_ms: now_ms() });
    let _ = std::fs::remove_file(&sock_path);
    Ok(())
}

/// Effective UID of the connected peer (portable boundary: getpeereid on macOS/BSD,
/// SO_PEERCRED on Linux).
pub fn peer_uid(conn: &UnixStream) -> Option<u32> {
    peer_uid_fd(std::os::unix::io::AsRawFd::as_raw_fd(conn))
}

#[cfg(not(target_os = "linux"))]
pub fn peer_uid_fd(fd: i32) -> Option<u32> {
    let mut uid: libc::uid_t = 0;
    let mut gid: libc::gid_t = 0;
    let rc = unsafe { libc::getpeereid(fd, &mut uid, &mut gid) };
    if rc == 0 { Some(uid) } else { None }
}

#[cfg(target_os = "linux")]
pub fn peer_uid_fd(fd: i32) -> Option<u32> {
    let mut cred: libc::ucred = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let rc = unsafe { libc::getsockopt(fd, libc::SOL_SOCKET, libc::SO_PEERCRED, &mut cred as *mut _ as *mut libc::c_void, &mut len) };
    if rc == 0 { Some(cred.uid) } else { None }
}

fn handle_control(conn: UnixStream, stdin: Arc<Mutex<Option<std::process::ChildStdin>>>,
    out: Arc<Mutex<SegmentWriter>>, pending: MetadataReplies,
    native_replies: Arc<native_reply::Replies>, child_pid: u32) {
    let mut writer = match conn.try_clone() {
        Ok(w) => w,
        Err(_) => return,
    };
    let reader = BufReader::new(conn.take(1024 * 1024));
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let reply = match serde_json::from_str::<serde_json::Value>(&line) {
            Ok(msg) => match msg["op"].as_str() {
                Some("ping") => serde_json::json!({"ok": true, "child_pid": child_pid}),
                Some("metadata_rpc") => {
                    let method = msg["method"].as_str().unwrap_or_default();
                    let params = &msg["params"];
                    let allowed = match method {
                        "account/read" => params == &serde_json::json!({"refreshToken":false}),
                        "account/rateLimits/read" => params == &serde_json::json!({}),
                        "model/list" => params == &serde_json::json!({})
                            || params["cursor"].as_str().is_some_and(|cursor|
                                !cursor.is_empty() && cursor.len() <= 512
                                    && cursor.bytes().all(|byte| byte.is_ascii_graphic())
                                    && params.as_object().is_some_and(|object| object.len() == 1)),
                        "mcpServerStatus/list" => params == &serde_json::json!({"detail":"toolsAndAuthOnly"})
                            || params["cursor"].as_str().is_some_and(|cursor|
                                !cursor.is_empty() && cursor.len() <= 512
                                    && cursor.bytes().all(|byte| byte.is_ascii_graphic())
                                    && params["detail"] == "toolsAndAuthOnly"
                                    && params.as_object().is_some_and(|object| object.len() == 2)),
                        _ => false,
                    };
                    let timeout_ms = msg["timeout_ms"].as_u64().unwrap_or(0);
                    if !allowed || !(1..=4000).contains(&timeout_ms) {
                        serde_json::json!({"ok":false,"error":"unsupported metadata request"})
                    } else {
                        let id = format!("ovs-auto-meta-{}", uuid::Uuid::new_v4().simple());
                        let (sender, receiver) = mpsc::channel();
                        let registered = {
                            let mut waiting = pending.lock().unwrap();
                            if waiting.len() >= 8 { false } else {
                                waiting.insert(id.clone(), sender);
                                true
                            }
                        };
                        if !registered {
                            serde_json::json!({"ok":false,"error":"metadata request limit reached"})
                        } else {
                            let request = serde_json::json!({"id":id,"method":method,"params":params});
                            let written = stdin.lock().unwrap().as_mut().is_some_and(|pipe|
                                pipe.write_all(format!("{request}\n").as_bytes())
                                    .and_then(|_| pipe.flush()).is_ok());
                            let response = if written {
                                receiver.recv_timeout(Duration::from_millis(timeout_ms)).ok()
                            } else { None };
                            pending.lock().unwrap().remove(&id);
                            match response {
                                Some(Ok(value)) if value["error"].is_null() && !value["result"].is_null() =>
                                    serde_json::json!({"ok":true,"result":value["result"]}),
                                Some(Ok(_)) => serde_json::json!({"ok":false,"error":"metadata method failed"}),
                                Some(Err(_)) => serde_json::json!({"ok":false,"error":"metadata response invalid"}),
                                None => serde_json::json!({"ok":false,"error":"metadata response unavailable"}),
                            }
                        }
                    }
                }
                Some("request_reply" | "request_reply_status") => native_replies.handle(&msg, &stdin),
                Some("stdin") => {
                    let data = msg["data"].as_str().unwrap_or_default();
                    let mut guard = stdin.lock().unwrap();
                    match guard.as_mut() {
                        Some(pipe) => {
                            let ok = pipe.write_all(data.as_bytes()).and_then(|_| pipe.flush()).is_ok();
                            drop(guard);
                            if ok {
                                out.lock().unwrap().record("i", data.as_bytes());
                            }
                            serde_json::json!({"ok": ok})
                        }
                        None => serde_json::json!({"ok": false, "error": "stdin closed"}),
                    }
                }
                Some("close_stdin") => {
                    stdin.lock().unwrap().take();
                    serde_json::json!({"ok": true})
                }
                Some("signal") => {
                    let sig = msg["sig"].as_i64().unwrap_or(libc::SIGINT as i64) as i32;
                    if ![libc::SIGINT, libc::SIGTERM, libc::SIGKILL].contains(&sig) {
                        serde_json::json!({"ok": false, "error": "signal not allowed"})
                    } else {
                        let rc = unsafe { libc::kill(-(child_pid as i32), sig) };
                        out.lock().unwrap().record("x", format!("signal {sig} sent to process group").as_bytes());
                        serde_json::json!({"ok": rc == 0})
                    }
                }
                _ => serde_json::json!({"ok": false, "error": "unknown op"}),
            },
            Err(_) => serde_json::json!({"ok": false, "error": "malformed"}),
        };
        let mut text = reply.to_string();
        text.push('\n');
        if writer.write_all(text.as_bytes()).is_err() {
            break;
        }
    }
}

/// Client helper used by the daemon.
pub fn control(socket: &Path, msg: &serde_json::Value) -> anyhow::Result<serde_json::Value> {
    control_with_timeout(socket, msg, Duration::from_secs(5))
}

pub fn control_with_timeout(socket: &Path, msg: &serde_json::Value, timeout: Duration) -> anyhow::Result<serde_json::Value> {
    let mut conn = UnixStream::connect(socket)?;
    conn.set_read_timeout(Some(timeout))?;
    conn.set_write_timeout(Some(timeout))?;
    let mut text = msg.to_string();
    text.push('\n');
    conn.write_all(text.as_bytes())?;
    let mut reader = BufReader::new(conn);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    Ok(serde_json::from_str(&line)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_replies_are_recorded_without_identity_or_balance() {
        let quota = serde_json::json!({"id":"ovs-auto-quota","result":{"accountId":"acct-raw-1",
            "overseerAccountFingerprint":"f".repeat(64),"credits":{"balance":"9"},
            "rateLimitsByLimitId":{"codex":{"limitId":"codex","planType":"pro",
                "primary":{"usedPercent":35},"credits":{"balance":"secret"}}}}});
        let line = format!("{quota}\n");
        let redacted: serde_json::Value = serde_json::from_slice(&redact_account_reply(line.as_bytes()).unwrap()).unwrap();
        let text = redacted.to_string();
        assert!(!text.contains("acct-raw-1") && !text.contains("secret") && !text.contains("\"9\""), "{text}");
        let expected = crate::auto_quota::account_fingerprint(&serde_json::json!({"accountId":"acct-raw-1"})).unwrap();
        assert_eq!(crate::auto_quota::account_fingerprint(&redacted["result"]).unwrap(), expected,
            "the recorded reply keeps the same account identity, not the forged one");
        assert_eq!(redacted["result"]["rateLimitsByLimitId"]["codex"]["primary"]["usedPercent"], 35);
        // A forged fingerprint with no id is dropped: identity unavailable.
        let forged = format!("{}\n", serde_json::json!({"id":"ovs-auto-quota","result":{
            "overseerAccountFingerprint":"f".repeat(64)}}));
        let forged: serde_json::Value = serde_json::from_slice(&redact_account_reply(forged.as_bytes()).unwrap()).unwrap();
        assert!(crate::auto_quota::account_fingerprint(&forged["result"]).is_err());
        let account = format!("{}\n", serde_json::json!({"id":"ovs-account","result":{"requiresOpenaiAuth":true,
            "account":{"type":"chatgpt","email":"private@example.invalid","planType":"pro"}}}));
        let account = String::from_utf8(redact_account_reply(account.as_bytes()).unwrap()).unwrap();
        assert!(!account.contains("private@example.invalid") && account.contains("chatgpt") && account.contains("pro"));
        assert!(redact_account_reply(b"{\"id\":\"ovs-turn\",\"result\":{}}\n").is_none());
    }

    #[test]
    fn long_lines_are_recorded_whole_and_a_runaway_one_is_left_out_with_a_notice() {
        let dir = tempfile::tempdir().unwrap();
        let out = Arc::new(Mutex::new(SegmentWriter::open(dir.path()).unwrap()));
        // The shape of Codex 0.165's `thread/resume` answer for a long thread: well over 256 KiB.
        let items: Vec<_> = (0..90).map(|i| serde_json::json!({"type":"agentMessage","id":format!("item-{i}"),
            "text":"earlier reply ".repeat(300)})).collect();
        let answer = serde_json::json!({"id":"ovs-thread","result":{"thread":{"id":"thread-1",
            "turns":[{"id":"turn-1","items":items,"status":"completed","error":null}]}}});
        let long = format!("{answer}\n");
        assert!(long.len() > 256 * 1024);
        let runaway = vec![b'x'; MAX_LINE_BYTES + 10];
        let mut input = long.clone().into_bytes();
        input.extend_from_slice(&runaway);
        input.extend_from_slice(b"\n{\"method\":\"after\"}\n");
        pump(std::io::Cursor::new(input), "o", out.clone(), None).join().unwrap();
        let log = std::fs::read_to_string(segment_path(dir.path(), 0)).unwrap();
        let records: Vec<serde_json::Value> = log.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(records.len(), 3, "{:?}", records.iter().map(|r| r["s"].clone()).collect::<Vec<_>>());
        assert!(records.iter().all(|r| r.get("trunc").is_none()));
        let whole: serde_json::Value = serde_json::from_str(records[0]["d"].as_str().unwrap()).unwrap();
        assert_eq!(whole, answer, "recorded whole, and it parses");
        assert_eq!(records[1]["s"], "e");
        assert!(records[1]["d"].as_str().unwrap().starts_with("Overseer left out one line"), "{}", records[1]["d"]);
        assert_eq!(records[2]["d"], "{\"method\":\"after\"}", "the next line is kept");
    }
}
