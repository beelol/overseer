//! Private native requests. Public callers receive only daemon-issued selectors
//! and allowlisted projections, never native IDs, offers or response envelopes.
//! Slice1 deliberately cannot answer: generation-bound claims/receipts are Slice2.
pub(crate) mod answers;
mod projection;

use crate::adapters::{
    self,
    native_requests::{self, Family, NativeMessage, NativeRequest, Protocol},
};
use crate::store::{Event, Run, Store};
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Read};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// The native request tables as schema 27 has them (`store::SCHEMA_VERSION`); an existing
/// database is left untouched.
pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS native_pending_requests(
        key TEXT PRIMARY KEY, process_run_id TEXT NOT NULL REFERENCES runs(id),
        display_run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL,
        native_id TEXT NOT NULL, protocol TEXT NOT NULL, envelope TEXT NOT NULL,
        offer_digest TEXT NOT NULL, projection TEXT NOT NULL, revision INTEGER NOT NULL,
        lifecycle TEXT NOT NULL, arrival_seq INTEGER NOT NULL, changed_seq INTEGER NOT NULL,
        created_ms INTEGER NOT NULL, delivery_token TEXT, answer_digest TEXT,
        UNIQUE(process_run_id,generation,native_id));
        CREATE INDEX IF NOT EXISTS native_pending_owner ON native_pending_requests(process_run_id,generation,arrival_seq);
        CREATE TABLE IF NOT EXISTS native_turn_contexts(
        process_run_id TEXT NOT NULL REFERENCES runs(id), generation INTEGER NOT NULL,
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, active INTEGER NOT NULL,
        PRIMARY KEY(process_run_id,generation,thread_id));")?;
    answers::migrate(conn)
}

/// How long a launch waits for the harness's `--version`. A probe that runs out
/// leaves the launch unqualified, and then every native request of the run
/// (permissions, tool approvals) is quarantined unanswered. A harness is a Node
/// program, and on a loaded Mac its start alone took over the former two seconds
/// (AC-304's full suite). The bound only stops a hung binary.
const VERSION_PROBE_DEADLINE: Duration = Duration::from_secs(15);

/// Probe the executable actually selected for this launch, outside the store lock.
/// Stdout is read through a nonblocking pipe with a 4096-byte cap and the
/// VERSION_PROBE_DEADLINE; no output file can grow. The owned process group is killed/reaped
/// before return. This invokes --version only and publishes no arbitrary output.
pub fn launch_qualification(
    program: &Path,
    env: &std::collections::BTreeMap<String, String>,
    harness: &str,
) -> Value {
    if !matches!(harness, "codex-app" | "claude") {
        return Value::Null;
    }
    let probe = || -> Option<String> {
        let mut child = Command::new(program)
            .arg("--version")
            .current_dir(adapters::neutral_dir())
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
            if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
            {
                return None;
            }
            let deadline = Instant::now() + VERSION_PROBE_DEADLINE;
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
                    Err(e)
                        if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {}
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
    };
    let version = probe().unwrap_or_default();
    // Explicit installed schemas and previously qualified boolean transports.
    // Synthetic defaults are qualified only by their exact fixture version text.
    match (harness, version.as_str()) {
        ("codex-app", "codex-cli 0.158.0") => {
            json!({"qualification":"codec","protocol":"codex-0.158"})
        }
        ("codex-app", "codex-cli 0.164.0-alpha.11.1") => {
            json!({"qualification":"codec","protocol":"codex-0.164.0-alpha.11.1"})
        }
        ("codex-app", "codex-cli 0.165.0-alpha.1.2") => {
            json!({"qualification":"codec","protocol":"codex-0.165.0-alpha.1.2"})
        }
        ("codex-app", "codex-cli 0.174.0") => {
            json!({"qualification":"codec","protocol":"codex-0.174.0"})
        }
        ("codex-app", "codex-cli 0.177.4") => {
            json!({"qualification":"codec","protocol":"codex-0.177.4"})
        }
        ("claude", "2.1.311 (Claude Code)") => {
            json!({"qualification":"codec","protocol":"claude-2.1.311"})
        }
        ("claude", "2.1.332 (Claude Code)") => {
            json!({"qualification":"codec","protocol":"claude-2.1.332"})
        }
        ("claude", "2.1.288 (Claude Code)") => {
            json!({"qualification":"codec","protocol":"claude-2.1.288"})
        }
        ("claude", "2.1.306 (Claude Code)") => {
            json!({"qualification":"codec","protocol":"claude-2.1.306"})
        }
        ("codex-app", "codex-cli 0.155.0" | "codex-app-fixture 0.0.0 (synthetic)") => {
            json!({"qualification":"legacy","protocol":"codex-bool"})
        }
        ("claude", "2.1.246 (Claude Code)" | "claude-fixture 0.0.0 (synthetic)") => {
            json!({"qualification":"legacy","protocol":"claude-bool"})
        }
        _ => json!({"qualification":"unqualified"}),
    }
}

fn qualified_protocol(store: &Store, run: &Run) -> Result<(Option<Protocol>, bool)> {
    let launch: Option<String> =
        store
            .conn
            .query_row("SELECT launch FROM runs WHERE id=?1", [&run.id], |r| {
                r.get(0)
            })?;
    let metadata: Value = launch
        .as_deref()
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or(Value::Null);
    let q = &metadata["native_protocol"];
    Ok((
        q["protocol"].as_str().and_then(Protocol::from_label),
        q["qualification"] == "legacy",
    ))
}

fn control(harness: &str, frame: &Value) -> bool {
    match harness {
        "codex-app" => {
            (frame.get("id").is_some() && frame.get("method").is_some())
                || frame["method"] == "serverRequest/resolved"
        }
        "claude" => frame["type"]
            .as_str()
            .is_some_and(|s| s.starts_with("control_")),
        _ => false,
    }
}

/// Ordinary known output follows existing adapters. Unknown native JSON never
/// becomes public raw text, even if version qualification failed.
fn known_output(harness: &str, frame: &Value) -> bool {
    match harness {
        "codex-app" => {
            if frame.get("id").is_some() && frame.get("method").is_none() {
                // Answers to `turn/steer` (crate::steer) carry the steer's own id.
                if frame["id"].as_str().is_some_and(|id| id.starts_with(crate::steer::RPC_PREFIX)) {
                    return true;
                }
                return matches!(
                    frame["id"].as_str(),
                    Some(
                        "ovs-init"
                            | "ovs-account"
                            | "ovs-auto-quota"
                            | "ovs-auto-tools"
                            | "ovs-mod-skills-existing"
                            | "ovs-mod-skills-roots"
                            | "ovs-mod-skills-ready"
                            | "ovs-mod-instructions"
                            | "ovs-thread"
                            | "ovs-turn"
                            | "ovs-interrupt"
                    )
                );
            }
            matches!(
                frame["method"].as_str(),
                Some(
                    "thread/started"
                        | "turn/started"
                        | "turn/completed"
                        | "thread/tokenUsage/updated"
                        | "account/rateLimits/updated"
                        | "error"
                        | "item/started"
                        | "item/completed"
                )
            )
        }
        "claude" => match frame["type"].as_str() {
            Some("system") => matches!(
                frame["subtype"].as_str(),
                Some(
                    "init"
                        | "background_tasks_changed"
                        | "task_started"
                        | "task_progress"
                        | "task_notification"
                        // Claude Code compacted the conversation (fixtures/harness-compaction/claude).
                        | "compact_boundary"
                )
            ),
            // `stream_event`: the main agent's reply as it is written (Overseer's own run asks
            // for partial messages); the adapter keeps only text deltas, never stored.
            Some("assistant" | "user" | "result" | "rate_limit_event" | "stream_event") => true,
            // What became of a message steered into the turn (crate::steer).
            Some("command_lifecycle") => true,
            _ => false,
        },
        _ => true,
    }
}

/// Established adapters deliberately ignore these streaming fragments/replies.
/// Keep their bytes private without adding one diagnostic for every token.
fn ignored_frame(harness: &str, frame: &Value) -> bool {
    match harness {
        "claude" => matches!(
            frame["type"].as_str(),
            Some("control_response")
        ),
        "codex-app" => {
            frame.get("id").is_none()
                && matches!(
                    frame["method"].as_str(),
                    Some(
                        "item/agentMessage/delta"
                            | "item/plan/delta"
                            | "command/exec/outputDelta"
                            | "process/outputDelta"
                            | "item/commandExecution/outputDelta"
                            | "item/fileChange/outputDelta"
                            | "item/reasoning/summaryTextDelta"
                            | "item/reasoning/textDelta"
                            | "thread/realtime/item/transcript/delta"
                            | "thread/realtime/transcript/delta"
                            | "thread/realtime/outputAudio/delta"
                    )
                )
        }
        _ => false,
    }
}

/// This guard is independent of the decoder/version. Native request/reply and
/// unknown JSON bodies stay in 0600 shim segments, never raw-output RPC.
pub fn public_raw(harness: &str, stream: &str, data: &str) -> String {
    if matches!(harness, "codex-app" | "claude")
        && data.lines().any(|line| {
            match serde_json::from_str::<Value>(line) {
                Ok(frame) => {
                    stream == "i"
                        || stream == "e"
                        || (harness == "codex-app"
                            && frame.get("id").is_some()
                            && frame.get("method").is_none())
                        || control(harness, &frame)
                        || !known_output(harness, &frame)
                }
                // Malformed native JSON could contain private future controls.
                Err(_) => line.trim_start().starts_with(['{', '[']),
            }
        })
    {
        "[private native protocol frame]".to_string()
    } else {
        crate::redact::redact(data)
    }
}

fn diagnostic(store: &Store, run: &Run, reason: &str, out: &mut Vec<Event>) -> Result<()> {
    out.push(store.insert_event(
        crate::daemon::now(),
        Some(&run.task_id),
        Some(&run.id),
        "native_request_diagnostic",
        "harness",
        "exact",
        &json!({"reason_code":reason,
            "capability":"native request","action":"A qualified native capability is required"}),
    )?);
    Ok(())
}

/// Private live context is learned only from qualified native frames under the
/// process gate and Store transaction. Request descriptors never set it.
fn observe_turn(store: &Store, run: &Run, frame: &Value, out: &mut Vec<Event>) -> Result<bool> {
    if run.harness != "codex-app" {
        return Ok(true);
    }
    let method = frame["method"].as_str().unwrap_or("");
    if !matches!(method, "turn/started" | "turn/completed") {
        return Ok(true);
    }
    let (Some(thread), Some(turn)) = (
        frame["params"]["threadId"]
            .as_str()
            .filter(|s| !s.is_empty()),
        frame["params"]["turn"]["id"]
            .as_str()
            .filter(|s| !s.is_empty()),
    ) else {
        diagnostic(store, run, "native_context_conflict", out)?;
        return Ok(false);
    };
    let previous: Option<(String, bool)> = store.conn.query_row(
        "SELECT turn_id,active FROM native_turn_contexts WHERE process_run_id=?1 AND generation=?2 AND thread_id=?3",
        params![run.id,run.process_generation,thread], |r| Ok((r.get(0)?,r.get(1)?))).optional()?;
    let completion = method == "turn/completed";
    if completion
        && !previous
            .as_ref()
            .is_some_and(|(id, active)| id == turn && *active)
    {
        diagnostic(store, run, "native_context_conflict", out)?;
        return Ok(false);
    }
    if completion || previous.as_ref().is_some_and(|(id, _)| id != turn) {
        let rows: Vec<(String,String)> = store.conn.prepare(
            "SELECT key,envelope FROM native_pending_requests WHERE process_run_id=?1 AND generation=?2 AND lifecycle IN ('pending','claimed','answered_awaiting_native','uncertain')")?
            .query_map(params![run.id,run.process_generation], |r| Ok((r.get(0)?,r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (key, envelope) in rows {
            let envelope: Value = serde_json::from_str(&envelope)?;
            if envelope["params"]["threadId"]
                .as_str()
                .or(envelope["params"]["conversationId"].as_str())
                == Some(thread)
            {
                change(store, &key, "native_resolved", out)?;
            }
        }
    }
    store.conn.execute("INSERT INTO native_turn_contexts(process_run_id,generation,thread_id,turn_id,active) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(process_run_id,generation,thread_id) DO UPDATE SET turn_id=excluded.turn_id,active=excluded.active",
        params![run.id,run.process_generation,thread,turn,!completion])?;
    refresh_attention(store, run)?;
    Ok(true)
}

/// Claude sends no frame that settles a `can_use_tool` request: its native completion is the
/// tool's own result (`tool_result` for the request's `tool_use_id`), or the turn's `result`.
/// Without this an allow that Claude acted on stayed "awaiting native" for the rest of the
/// process, and every surface kept saying native completion was still pending. Only requests already answered and written are settled; a pending one is not.
fn claude_progress(store: &Store, run: &Run, frame: &Value, out: &mut Vec<Event>) -> Result<()> {
    let kind = frame["type"].as_str().unwrap_or("");
    let finished: Vec<String> = match kind {
        "user" => frame["message"]["content"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .filter(|i| i["type"] == "tool_result")
                    .filter_map(|i| i["tool_use_id"].as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        "result" => Vec::new(),
        _ => return Ok(()),
    };
    if kind == "user" && finished.is_empty() {
        return Ok(());
    }
    let current = match store.run(&run.id)? {
        Some(current) if current.process_generation == run.process_generation => current,
        _ => return Ok(()),
    };
    let rows: Vec<(String, String)> = store.conn.prepare(
        "SELECT key,envelope FROM native_pending_requests WHERE process_run_id=?1 AND generation=?2 AND lifecycle IN ('answered_awaiting_native','uncertain')")?
        .query_map(params![run.id, run.process_generation], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut changed = false;
    for (key, envelope) in rows {
        let envelope: Value = serde_json::from_str(&envelope)?;
        let tool_use = envelope["request"]["tool_use_id"].as_str();
        if kind == "result" || tool_use.is_some_and(|id| finished.iter().any(|f| f == id)) {
            change(store, &key, "native_resolved", out)?;
            changed = true;
        }
    }
    if changed {
        refresh_attention(store, &current)?;
    }
    Ok(())
}

fn current_context(
    store: &Store,
    run: &Run,
    request: &NativeRequest,
) -> Result<native_requests::Context> {
    let mut context = request.context().clone();
    if run.harness == "codex-app" {
        if let Some(thread) = context.thread.as_deref() {
            let current: Option<(String,bool)> = store.conn.query_row(
                "SELECT turn_id,active FROM native_turn_contexts WHERE process_run_id=?1 AND generation=?2 AND thread_id=?3",
                params![run.id,run.process_generation,thread], |r| Ok((r.get(0)?,r.get(1)?))).optional()?;
            let Some((turn, true)) = current else {
                return Err(answers::refuse("request_resolved"));
            };
            if context.turn.as_ref().is_some_and(|old| old != &turn) {
                return Err(answers::refuse("request_resolved"));
            }
            if context.turn.is_some() {
                context.turn = Some(turn);
            }
        }
    }
    Ok(context)
}

/// Called under the existing tail/store transaction before any legacy parsing.
/// `true` consumes the private frame. No shim I/O occurs under this lock.
pub fn intercept(
    store: &Store,
    run: &Run,
    stream: &str,
    data: &str,
    out: &mut Vec<Event>,
    sends: &mut Vec<String>,
) -> Result<bool> {
    if !matches!(run.harness.as_str(), "codex-app" | "claude") || matches!(stream, "i" | "x") {
        return Ok(false);
    }
    let frame: Value = match serde_json::from_str(data) {
        Ok(frame) => frame,
        Err(_) if data.trim_start().starts_with(['{', '[']) => {
            diagnostic(store, run, "malformed_native_frame", out)?;
            return Ok(true);
        }
        Err(_) => return Ok(false),
    };
    if stream != "o" {
        // Native JSON printed on stderr is not an authenticated protocol request
        // and must not be echoed as an ordinary stderr body either.
        diagnostic(store, run, "native_stderr_frame", out)?;
        return Ok(true);
    }
    if ignored_frame(&run.harness, &frame) {
        return Ok(true);
    }
    if !control(&run.harness, &frame) {
        // A notification (never a request) goes to the parser, which keeps one the pinned app
        // server does not send as raw unparsed evidence with the parser version (AC-20).
        if run.harness == "codex-app" && frame.get("id").is_none() && frame["method"].is_string()
            && !known_output(&run.harness, &frame) {
            return Ok(false);
        }
        if !known_output(&run.harness, &frame) {
            diagnostic(store, run, "unsupported_native_kind", out)?;
            return Ok(true);
        }
        if matches!(
            frame["method"].as_str(),
            Some("turn/started" | "turn/completed")
        ) {
            let current = store
                .run(&run.id)?
                .ok_or_else(|| anyhow!("native process unavailable"))?;
            if current.process_generation != run.process_generation {
                return Ok(true);
            }
            if qualified_protocol(store, &current)?.0.is_some_and(Protocol::is_codex) {
                if !observe_turn(store, &current, &frame, out)? {
                    return Ok(true);
                }
            }
        }
        if run.harness == "claude" {
            claude_progress(store, run, &frame, out)?;
        }
        return Ok(false);
    }
    let current = store
        .run(&run.id)?
        .ok_or_else(|| anyhow!("native request process is unavailable"))?;
    if current.process_generation != run.process_generation {
        // Never associate an old tail frame with a replacement process.
        diagnostic(store, run, "stale_native_generation", out)?;
        return Ok(true);
    }
    let (protocol, legacy) = qualified_protocol(store, &current)?;
    if legacy {
        let bool_shape = match run.harness.as_str() {
            "codex-app" => matches!(
                frame["method"].as_str(),
                Some(
                    "execCommandApproval"
                        | "applyPatchApproval"
                        | "item/commandExecution/requestApproval"
                        | "item/fileChange/requestApproval"
                )
            ),
            "claude" => {
                frame["type"] == "control_request"
                    && frame["request"]["subtype"] == "can_use_tool"
                    && frame["request"]["tool_name"] != "AskUserQuestion"
            }
            _ => false,
        };
        let valid_identity = if run.harness == "codex-app" {
            (frame["id"].is_string() || frame["id"].as_i64().is_some())
                && frame["params"].is_object()
        } else {
            frame["request_id"].is_string()
                && frame["request"]["tool_name"].is_string()
                && frame["request"]["input"].is_object()
        };
        if bool_shape && valid_identity {
            return Ok(false);
        }
        diagnostic(store, run, "unsupported_native_kind", out)?;
        refuse(store, &current, &frame, "unsupported_native_kind", out, sends)?;
        return Ok(true);
    }
    let Some(protocol) = protocol else {
        diagnostic(store, run, "unqualified_native_version", out)?;
        refuse(store, &current, &frame, "unqualified_native_version", out, sends)?;
        return Ok(true);
    };
    match native_requests::decode(protocol, &frame) {
        Ok(NativeMessage::Owner(request)) => {
            if current_context(store, &current, &request).is_err() {
                diagnostic(store, run, "native_context_conflict", out)?;
                refuse(store, &current, &frame, "native_context_conflict", out, sends)?;
            } else if !insert(store, &current, protocol, &request, out)? {
                refuse(store, &current, &frame, "unknown_native_owner", out, sends)?;
            }
        }
        Ok(NativeMessage::Resolved { id, context }) => {
            let native_id = tagged(&id.value());
            let row: Option<(String, String)> = store.conn.query_row(
                "SELECT key,envelope FROM native_pending_requests WHERE process_run_id=?1 AND generation=?2 AND native_id=?3",
                params![run.id,run.process_generation,native_id], |r| Ok((r.get(0)?,r.get(1)?))).optional()?;
            if let Some((key, envelope)) = row {
                let original: Value = serde_json::from_str(&envelope)?;
                // Codex resolved frames must match the exact thread. Claude's
                // cancellation is scoped by owning pipe/generation and raw ID.
                if protocol.is_claude()
                    || context.thread.as_deref() == original["params"]["threadId"].as_str()
                {
                    change(
                        store,
                        &key,
                        if protocol.is_claude() {
                            "cancelled"
                        } else {
                            "native_resolved"
                        },
                        out,
                    )?;
                    refresh_attention(store, &current)?;
                } else {
                    diagnostic(store, run, "native_context_conflict", out)?;
                }
            }
        }
        Ok(NativeMessage::Machine { .. }) => {
            diagnostic(store, run, "machine_capability_unavailable", out)?;
            refuse(store, &current, &frame, "machine_capability_unavailable", out, sends)?;
        }
        Ok(NativeMessage::Unsupported(_)) => {
            diagnostic(store, run, "unsupported_native_kind", out)?;
            insert_unsupported(store, &current, protocol, &frame, out)?;
            refuse(store, &current, &frame, "unsupported_native_kind", out, sends)?;
        }
        Err(_) => {
            diagnostic(store, run, "invalid_native_request", out)?;
            refuse(store, &current, &frame, "invalid_native_request", out, sends)?;
        }
    }
    Ok(true)
}

/// A request Overseer cannot answer never leaves the harness waiting, and never passes silently
/// (AC-337): the harness gets a machine error at once (never consent, never a cancellation it
/// could read as the owner's), so the agent goes on without it, and the agent's chat says what
/// was asked, why Overseer could not answer, and what to do.
fn refuse(store: &Store, run: &Run, frame: &Value, reason: &str, out: &mut Vec<Event>, sends: &mut Vec<String>) -> Result<()> {
    // Claude Code's own dialogs and unknown kinds keep their native deadline: a host that did not
    // declare them must not answer them (not even with an error), so only the owner is told.
    let native_deadline = run.harness == "claude" && reason == "unsupported_native_kind";
    match run.harness.as_str() {
        "codex-app" if frame.get("method").is_some() && (frame["id"].is_string() || frame["id"].as_i64().is_some()) => {
            unsupported_codex_reply(frame, &run.harness, sends);
        }
        "claude" if frame["type"] == "control_request" && frame["request_id"].is_string() => {
            if !native_deadline {
                sends.push(format!("{}\n", json!({"type":"control_response","response":{"subtype":"error","request_id":frame["request_id"],
                    "error":"Native capability unavailable in Overseer"}})));
            }
        }
        _ => return Ok(()),
    }
    let Some((what, owner_facing)) = asked(frame) else { return Ok(()) };
    let harness = crate::stall::harness_words(&run.harness);
    let version = run.harness_version.as_deref().map(|v| format!(" ({})", crate::adapters::truncate(v, 60))).unwrap_or_default();
    let why = match reason {
        "unqualified_native_version" => format!("this {harness} version{version} is newer than the ones Overseer has checked its requests against"),
        "unsupported_native_kind" => "Overseer does not know this kind of request yet".to_string(),
        "machine_capability_unavailable" => format!("it asks for something {harness}'s host program provides, which Overseer does not"),
        _ => "it did not match what Overseer expects from this agent".to_string(),
    };
    let next = if native_deadline {
        format!("{harness} gives up on it by itself after its own time limit, and the agent goes on. If it stays stuck, stop the agent.")
    } else if owner_facing {
        format!("Overseer declined it, so the agent goes on without it. To allow it, do that step in {harness} directly, or update Overseer.")
    } else {
        "Overseer declined it, so the agent goes on without it.".to_string()
    };
    let text = crate::daemon::redact_value(json!(format!("{harness} asked {what}, and Overseer could not answer: {why}. {next}")));
    out.push(store.insert_event(crate::daemon::now(), Some(&run.task_id), Some(&run.id), "output", "daemon", "exact",
        &json!({"role": "system", "text": text, "declined_request": format!("{}:{}", run.process_generation, uuid::Uuid::new_v4().simple()), "reason_code": reason, "owner_facing": owner_facing}))?);
    Ok(())
}

/// What a native request asked for, in a few words, and whether it was meant for the owner.
/// Only public names (the tool, the kind of request), never its input.
fn asked(frame: &Value) -> Option<(String, bool)> {
    if let Some(method) = frame["method"].as_str() {
        let owner = matches!(method, "execCommandApproval" | "applyPatchApproval" | "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval" | "item/permissions/requestApproval" | "item/tool/requestUserInput" | "mcpServer/elicitation/request");
        let what = match method {
            "execCommandApproval" | "item/commandExecution/requestApproval" => "for permission to run a command".to_string(),
            "applyPatchApproval" | "item/fileChange/requestApproval" => "for permission to change files".to_string(),
            "item/permissions/requestApproval" => "for more file or network access".to_string(),
            "item/tool/requestUserInput" => "you a question".to_string(),
            "mcpServer/elicitation/request" => format!("for input for its {} tools (a form or a sign-in step)", frame["params"]["serverName"].as_str().map(|s| crate::adapters::truncate(s, 40)).unwrap_or_else(|| "MCP".into())),
            other => format!("for `{}`", crate::adapters::truncate(other, 60)),
        };
        return Some((what, owner));
    }
    let request = &frame["request"];
    let subtype = request["subtype"].as_str()?;
    Some(match subtype {
        "can_use_tool" if request["tool_name"] == "AskUserQuestion" => ("you a question".to_string(), true),
        "can_use_tool" if request["tool_name"] == "ExitPlanMode" => ("you to approve its plan".to_string(), true),
        "can_use_tool" => (format!("for permission to use {}", request["tool_name"].as_str().map(|t| crate::adapters::truncate(t, 60)).unwrap_or_else(|| "a tool".into())), true),
        "elicitation" => (format!("for input for its {} tools (a form or a sign-in step)", request["mcp_server_name"].as_str().map(|s| crate::adapters::truncate(s, 40)).unwrap_or_else(|| "MCP".into())), true),
        "request_user_dialog" => ("you to answer a dialog".to_string(), true),
        other => (format!("for `{}`", crate::adapters::truncate(other, 60)), false),
    })
}

fn unsupported_codex_reply(frame: &Value, harness: &str, sends: &mut Vec<String>) {
    if harness == "codex-app"
        && frame.get("method").is_some()
        && (frame["id"].is_string() || frame["id"].as_i64().is_some())
    {
        // This is a machine unsupported error, not owner consent or cancellation.
        sends.push(format!("{}\n", json!({"id":frame["id"],"error":{"code":-32601,"message":"Native capability unavailable in Overseer"}})));
    }
}

fn tagged(id: &Value) -> String {
    format!(
        "{}:{}",
        if id.is_string() { "string" } else { "integer" },
        id
    )
}
fn family(f: Family) -> &'static str {
    match f {
        Family::LegacyCommand | Family::Command => "command",
        Family::LegacyFile | Family::File => "file",
        Family::Permissions => "permissions",
        Family::Questions => "questions",
        Family::Tool => "tool",
        Family::Form => "form",
        Family::ExternalForm => "external_form",
        Family::Url => "url",
        Family::Verification => "verification",
    }
}
fn bool_choices(request: &NativeRequest) -> Vec<String> {
    let choices: &[&str] = match request.family() {
        Family::LegacyCommand | Family::LegacyFile => {
            &["approved", "approved_for_session", "abort"]
        }
        Family::Command | Family::File => &["accept", "acceptForSession", "decline", "cancel"],
        _ => &[],
    };
    choices
        .iter()
        .filter(|s| {
            native_requests::encode(
                request,
                request.context(),
                &native_requests::Answer::Decision { decision: json!(s) },
            )
            .is_ok()
        })
        .map(|s| (*s).to_string())
        .collect()
}
fn compatible(request: &NativeRequest) -> bool {
    if request.family() == Family::Tool {
        return true;
    }
    let choices = bool_choices(request);
    let allow = choices
        .iter()
        .any(|s| matches!(s.as_str(), "accept" | "approved"));
    let deny = choices
        .iter()
        .any(|s| matches!(s.as_str(), "decline" | "abort"));
    allow && deny
}

fn projection(request: &NativeRequest, run: &Run, display: &str, key: &str) -> Value {
    let public = json!({"key":key,"revision":1,"run_id":display,"process_run_id":run.id,
        "family":family(request.family()),"lifecycle":"pending","default_to_no":request.default_to_no(),
        "suppress_always":request.suppress_always(),"bool_compatible":compatible(request),
        "agent":{"run_id":display,"harness":run.harness}});
    projection::project(request, public)
}

/// Retain an unknown owner-facing request as a bounded, non-actionable public
/// card. The private frame stays in the same protected table as qualified
/// requests; the card never exposes its subtype, payload, native id or a choice
/// that could fabricate consent. A later native cancellation/timeout can still
/// settle the exact generation-bound identity.
fn insert_unsupported(store: &Store, run: &Run, protocol: Protocol, frame: &Value, out: &mut Vec<Event>) -> Result<()> {
    let id = if protocol.is_codex() {
        frame.get("id").filter(|id| id.is_string() || id.as_i64().is_some())
    } else {
        frame.get("request_id").filter(|id| id.is_string())
    };
    let Some(id) = id else { return Ok(()); };
    let native_id = tagged(id);
    let envelope = serde_json::to_string(frame)?;
    let digest = format!("{:x}", Sha256::digest(envelope.as_bytes()));
    let old: Option<String> = store.conn.query_row(
        "SELECT offer_digest FROM native_pending_requests WHERE process_run_id=?1 AND generation=?2 AND native_id=?3",
        params![run.id, run.process_generation, native_id], |row| row.get(0)).optional()?;
    if let Some(old) = old {
        if old != digest { diagnostic(store, run, "native_identity_conflict", out)?; }
        return Ok(());
    }
    let key = format!("req-{}", uuid::Uuid::new_v4().simple());
    let public = crate::daemon::redact_value(json!({
        "key":key,"revision":1,"run_id":run.id,"process_run_id":run.id,
        "family":"unsupported","lifecycle":"unsupported","default_to_no":false,
        "suppress_always":true,"bool_compatible":false,"reason_code":"unsupported_native_kind",
        "choices":[],"capability":{"name":"Unknown harness request"},
        "agent":{"run_id":run.id,"harness":run.harness}
    }));
    let created = crate::daemon::now();
    let event = store.insert_event(created, Some(&run.task_id), Some(&run.id), "pending_request",
        "harness", "exact", &public)?;
    store.conn.execute(
        "INSERT INTO native_pending_requests(key,process_run_id,display_run_id,generation,native_id,protocol,envelope,offer_digest,projection,revision,lifecycle,arrival_seq,changed_seq,created_ms) VALUES(?1,?2,?2,?3,?4,?5,?6,?7,?8,1,'unsupported',?9,?9,?10)",
        params![key,run.id,run.process_generation,native_id,protocol.label(),envelope,digest,public.to_string(),event.seq,created])?;
    out.push(event);
    Ok(())
}

fn insert(
    store: &Store,
    run: &Run,
    protocol: Protocol,
    request: &NativeRequest,
    out: &mut Vec<Event>,
) -> Result<bool> {
    let native_id = tagged(&request.id().value());
    // serde_json's map ordering is deterministic; descriptor remains private.
    let envelope = serde_json::to_string(request.envelope())?;
    let digest = format!("{:x}", Sha256::digest(envelope.as_bytes()));
    let old: Option<String> = store.conn.query_row("SELECT offer_digest FROM native_pending_requests WHERE process_run_id=?1 AND generation=?2 AND native_id=?3",
        params![run.id,run.process_generation,native_id], |r| r.get(0)).optional()?;
    if let Some(old) = old {
        if old != digest {
            diagnostic(store, run, "native_identity_conflict", out)?;
        }
        return Ok(true); // Same raw identity never acquires new authority in one generation.
    }
    let display = if run.harness == "codex-app" {
        if let Some(thread) = request
            .context()
            .thread
            .as_deref()
            .filter(|t| run.native_id.as_deref() != Some(*t))
        {
            let child: Option<String> = store.conn.query_row(
                "WITH RECURSIVE tree(id) AS (SELECT id FROM runs WHERE id=?1 UNION SELECT r.id FROM runs r JOIN tree t ON r.parent_run_id=t.id) SELECT r.id FROM runs r JOIN tree t ON r.id=t.id WHERE r.native_id=?2 LIMIT 1",
                params![run.id,thread], |r| r.get(0)).optional()?;
            let Some(child) = child else {
                diagnostic(store, run, "unknown_native_owner", out)?;
                return Ok(false);
            };
            child
        } else {
            run.id.clone()
        }
    } else {
        run.id.clone()
    };
    let key = format!("req-{}", uuid::Uuid::new_v4().simple());
    let public = projection(request, run, &display, &key);
    let created = crate::daemon::now();
    let event = store.insert_event(
        created,
        Some(&run.task_id),
        Some(&display),
        "pending_request",
        "harness",
        "exact",
        &public,
    )?;
    store.conn.execute("INSERT INTO native_pending_requests(key,process_run_id,display_run_id,generation,native_id,protocol,envelope,offer_digest,projection,revision,lifecycle,arrival_seq,changed_seq,created_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,1,'pending',?10,?10,?11)",
        params![key,run.id,display,run.process_generation,native_id,protocol.label(),envelope,digest,public.to_string(),event.seq,created])?;
    out.push(event);
    refresh_attention(store, run)?;
    if display != run.id {
        refresh_display_attention(store, &display)?;
    }
    // Stamp the semantic need for Audio Mode's twelve-line classifier (AC-277/AC-278/AC-279): a
    // bool-compatible request or a scoped grant (Codex `item/permissions/requestApproval`) is an
    // owner permission decision; a URL elicitation (authorize in the browser) or a user
    // verification is an external sign-in; anything else is a question that needs a reply.
    let need = match public["family"].as_str() {
        _ if public["bool_compatible"] == true => "permission",
        Some("permissions") => "permission",
        Some("url" | "verification") => "sign_in",
        _ => "reply",
    };
    out.push(store.insert_event(
        created,
        Some(&run.task_id),
        Some(&run.id),
        "status",
        "harness",
        "exact",
        &json!({"status":"waiting_for_user","need":need}),
    )?);
    Ok(true)
}

fn change(store: &Store, key: &str, lifecycle: &str, out: &mut Vec<Event>) -> Result<()> {
    let (owner,display,projection,revision,old): (String,String,String,i64,String) = store.conn.query_row(
        "SELECT process_run_id,display_run_id,projection,revision,lifecycle FROM native_pending_requests WHERE key=?1", [key], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?;
    if !matches!(
        old.as_str(),
        "pending" | "claimed" | "answered_awaiting_native" | "uncertain" | "unsupported"
    ) {
        return Ok(());
    }
    let mut public: Value = serde_json::from_str(&projection)?;
    public["revision"] = json!(revision + 1);
    public["lifecycle"] = json!(lifecycle);
    public["reason_code"] = json!(lifecycle);
    let run = store
        .run(&owner)?
        .ok_or_else(|| anyhow!("native request owner is unavailable"))?;
    let event = store.insert_event(
        crate::daemon::now(),
        Some(&run.task_id),
        Some(&display),
        "pending_request_changed",
        "harness",
        "exact",
        &public,
    )?;
    store.conn.execute("UPDATE native_pending_requests SET revision=?2,lifecycle=?3,projection=?4,changed_seq=?5 WHERE key=?1", params![key,revision+1,lifecycle,public.to_string(),event.seq])?;
    out.push(event);
    if display != owner {
        refresh_display_attention(store, &display)?;
    }
    Ok(())
}

/// Owning generation retirement is explicit. Lost supervisor ≠ native success.
pub fn retire(store: &Store, run: &Run, confirmed_exit: bool, out: &mut Vec<Event>) -> Result<()> {
    let mut stmt = store.conn.prepare("SELECT key FROM native_pending_requests WHERE process_run_id=?1 AND generation=?2 AND lifecycle IN ('pending','claimed','answered_awaiting_native','uncertain','unsupported')")?;
    let keys: Vec<String> = stmt
        .query_map(params![run.id, run.process_generation], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    drop(stmt);
    for key in keys {
        change(
            store,
            &key,
            if confirmed_exit {
                "process_ended"
            } else {
                "process_unknown"
            },
            out,
        )?;
    }
    Ok(())
}

fn attention(public: &Value) -> Value {
    json!({"kind":if public["bool_compatible"] == true {"permission"} else {"native_request"},
        "request_id":public["key"],"typed_native":true,"revision":public["revision"],
        "tool":format!("Native {} request",public["family"].as_str().unwrap_or("capability")),
        "input":{},"target":public["target"],"reason_code":public["reason_code"],
        // The harness's own tool name (Bash, Write…), already public in the projection: the
        // owner sees which tool asks, not "Native tool request" each time.
        "native_tool":public["capability"]["name"]})
}
fn refresh_display_attention(store: &Store, display: &str) -> Result<()> {
    let row: Option<String> = store.conn.query_row("SELECT p.projection FROM native_pending_requests p JOIN runs r ON r.id=p.process_run_id WHERE p.display_run_id=?1 AND p.generation=r.process_generation AND p.lifecycle='pending' ORDER BY p.arrival_seq LIMIT 1",[display],|r|r.get(0)).optional()?;
    if let Some(row) = row {
        let public: Value = serde_json::from_str(&row)?;
        store.set_run_attention(display, Some(&attention(&public)))?;
        store.update_run_status(display, "waiting_for_user", None, None)?;
    } else if store
        .run(display)?
        .and_then(|r| r.attention)
        .is_some_and(|a| a["typed_native"] == true)
    {
        store.set_run_attention(display, None)?;
        if store
            .run(display)?
            .is_some_and(|r| r.status == "waiting_for_user")
        {
            store.update_run_status(display, "running", None, None)?;
        }
    }
    Ok(())
}
pub fn refresh_attention(store: &Store, run: &Run) -> Result<()> {
    if !store
        .run(&run.id)?
        .is_some_and(|r| r.process_generation == run.process_generation)
    {
        return Ok(());
    }
    let rows = collection(store, Some(&run.id), true)?;
    let rows = rows["requests"].as_array().expect("collection array");
    let pending: Vec<&Value> = rows
        .iter()
        .filter(|p| p["lifecycle"] == "pending")
        .collect();
    if let Some(first) = pending
        .iter()
        .find(|p| p["bool_compatible"] == true)
        .copied()
        .or_else(|| pending.first().copied())
    {
        store.set_run_attention(&run.id, Some(&attention(first)))?;
        store.update_run_status(&run.id, "waiting_for_user", None, None)?;
    } else if store
        .run(&run.id)?
        .and_then(|r| r.attention)
        .is_some_and(|a| a["typed_native"] == true)
    {
        store.set_run_attention(&run.id, None)?;
        if store
            .run(&run.id)?
            .is_some_and(|r| r.status == "waiting_for_user")
        {
            store.update_run_status(&run.id, "running", None, None)?;
        }
    }
    Ok(())
}

/// Current process generations only. The cursor is durable collection change,
/// not global event activity; it includes past generation retirement changes.
pub fn collection(store: &Store, run: Option<&str>, include_hidden: bool) -> Result<Value> {
    if let Some(id) = run {
        if store.run(id)?.is_none() {
            return Err(crate::server::unknown_run(""));
        }
    }
    let mut stmt = store.conn.prepare("SELECT p.projection FROM native_pending_requests p JOIN runs r ON r.id=p.process_run_id
        WHERE p.generation=r.process_generation AND (?1 IS NULL OR p.process_run_id=?1 OR p.display_run_id=?1)
        AND (?2 OR NOT EXISTS(SELECT 1 FROM run_roles rr WHERE rr.run_id=p.process_run_id AND rr.role='overseer')) ORDER BY p.arrival_seq")?;
    let raw: Vec<String> = stmt
        .query_map(params![run, include_hidden], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let requests: Vec<Value> = raw
        .iter()
        .map(|s| serde_json::from_str(s))
        .collect::<serde_json::Result<_>>()?;
    // This watermark is global across the same visible collection as the event stream.
    // A per-run maximum cannot be compared with the phone's global invalidation cursor.
    let cursor: i64 = store.conn.query_row("SELECT COALESCE(MAX(p.changed_seq),0) FROM native_pending_requests p WHERE
        (?1 OR NOT EXISTS(SELECT 1 FROM run_roles rr WHERE rr.run_id=p.process_run_id AND rr.role='overseer'))",params![include_hidden],|r|r.get(0))?;
    Ok(json!({"requests":requests,"cursor":cursor}))
}
