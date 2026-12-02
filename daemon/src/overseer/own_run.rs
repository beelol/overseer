//! What Overseer's own run is doing when it is not answering, for the conversation: Overseer's Claude asked to use Glob outside its scratch folder, and the chat said
//! "Overseer is still thinking" with the typing dots for 19 minutes. Its run is kept out of every
//! agents list (role `overseer`), so its permission request reached no card the owner could see.
//!
//! `waiting_on` is the request Overseer's run waits on, with the same choices an agent's card
//! offers; the owner answers it through the same path (`run.request.answer`, or `run.permission`
//! for a harness on the boolean transport). Nothing here answers it: Overseer's reads get no
//! blanket access. `quiet` says the run has written nothing for a while with nothing to wait on,
//! so the conversation can say it isn't responding instead of spinning forever.

use crate::store::{Run, Store};
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::path::Path;

/// How long a working run may write nothing, with no request waiting and no tool running,
/// before the conversation says Overseer isn't responding.
pub const QUIET_MS: i64 = 3 * 60 * 1000;

fn quiet_ms() -> i64 {
    // The fixture tests shorten the wait; the owner's daemon never sets it.
    std::env::var("OVERSEER_OWN_RUN_QUIET_MS").ok().and_then(|v| v.parse().ok()).filter(|ms: &i64| *ms > 0).unwrap_or(QUIET_MS)
}

/// A short, redacted target for a tool request: the pattern, command, file or address it names.
pub fn short_target(input: &Value) -> Option<String> {
    let pick = |k: &str| input.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let text = pick("pattern").or_else(|| pick("command")).or_else(|| pick("file_path")).or_else(|| pick("notebook_path"))
        .or_else(|| pick("path")).or_else(|| pick("url")).or_else(|| pick("query")).or_else(|| pick("grantRoot")).or_else(|| pick("cwd"))?;
    let line = crate::redact::redact(text.lines().next().unwrap_or(""));
    let mut short: String = line.chars().take(80).collect();
    if line.chars().count() > 80 || text.lines().count() > 1 { short.push('…'); }
    Some(short)
}

/// The request Overseer's own run waits on, or null.
pub fn waiting_on(store: &Store, run: &Run) -> Result<Value> {
    let all = crate::pending_requests::collection(store, Some(&run.id), true)?;
    if let Some(p) = all["requests"].as_array().and_then(|a| a.iter().find(|p| p["lifecycle"] == "pending")) {
        let key = p["key"].as_str().unwrap_or_default();
        // The input stays in the protected table; only a short redacted target leaves it.
        let envelope: Option<String> = store.conn.query_row(
            "SELECT envelope FROM native_pending_requests WHERE key=?1", [key], |r| r.get(0)).optional()?;
        let envelope: Value = envelope.and_then(|e| serde_json::from_str(&e).ok()).unwrap_or(Value::Null);
        let input = if envelope["request"]["input"].is_object() { &envelope["request"]["input"] } else { &envelope["params"] };
        let target = short_target(input).or_else(|| p["target"].as_str().map(str::to_string));
        let permission = p["bool_compatible"] == true || p["family"] != "questions" && p["choices"].as_array().is_some_and(|c| c.iter().any(|c| c["effect"] == "allow_once"));
        return Ok(json!({"kind": if permission { "permission" } else { "request" }, "typed": true, "run_id": run.id,
            "request_key": key, "revision": p["revision"], "family": p["family"],
            "tool": p["capability"]["name"].as_str().unwrap_or("a tool"), "target": target, "choices": p["choices"]}));
    }
    if let Some(a) = run.attention.as_ref().filter(|a| a["kind"] == "permission" && a["typed_native"] != true) {
        return Ok(json!({"kind": "permission", "typed": false, "run_id": run.id, "request_id": a["request_id"],
            "tool": a["tool"].as_str().unwrap_or("a tool"), "target": short_target(&a["input"]),
            "always": a["always"]}));
    }
    Ok(Value::Null)
}

/// Whether Overseer's working run has gone quiet: nothing written for `QUIET_MS`, no request
/// waiting and no tool running. Null while it is fine.
pub fn quiet(store: &Store, run: &Run, waiting: &Value) -> Result<Value> {
    if !waiting.is_null() || run.attention.is_some() || !matches!(run.status.as_str(), "queued" | "starting" | "running") {
        return Ok(Value::Null);
    }
    let turn_started = store.turns(&run.id)?.last().filter(|t| t.ended_ms.is_none()).map(|t| t.started_ms);
    let Some(turn_started) = turn_started else { return Ok(Value::Null) };
    // A tool still running (its start seen, no result yet in this turn) is not a stall.
    let mut stmt = store.conn.prepare("SELECT payload FROM events WHERE run_id=?1 AND kind='tool_result' AND ts>=?2 ORDER BY seq DESC LIMIT 400")?;
    let rows: Vec<String> = stmt.query_map(rusqlite::params![run.id, turn_started], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    drop(stmt);
    let mut last: std::collections::HashMap<String, String> = Default::default();
    for row in rows.iter().rev() {
        let v: Value = serde_json::from_str(row).unwrap_or(Value::Null);
        if let Some(id) = v["id"].as_str() { last.insert(id.to_string(), v["status"].as_str().unwrap_or("").to_string()); }
    }
    if last.values().any(|s| s == "started") {
        return Ok(Value::Null);
    }
    let event: Option<i64> = store.conn.query_row("SELECT MAX(ts) FROM events WHERE run_id=?1", [&run.id], |r| r.get(0))?;
    // The harness's raw output (stream deltas included, which are not stored as events).
    let raw = store.run_process(&run.id)?.and_then(|(dir, seg, _)| {
        std::fs::metadata(crate::shim::segment_path(Path::new(&dir), seg as u64)).ok()?.modified().ok()
    }).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64);
    let since = [Some(turn_started), event, raw].into_iter().flatten().max().unwrap_or(turn_started);
    let quiet = crate::daemon::now() - since;
    if quiet < quiet_ms() {
        return Ok(Value::Null);
    }
    Ok(json!({"since_ms": since, "quiet_ms": quiet}))
}

impl crate::daemon::Daemon {
    /// On the daemon's tick: once Overseer's working run has gone quiet, the conversation is told
    /// once per turn (an `overseer_session` event), so it stops the dots and offers Stop and Retry
    /// without waiting for an event that may never come.
    pub(crate) fn notice_quiet_overseer(&self) -> Result<()> {
        static NOTICED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        let (run, turn, quiet) = {
            let store = self.store.lock().unwrap();
            let run_id: Option<String> = store.conn.query_row(
                "SELECT run_id FROM overseer_sessions WHERE archived_ms IS NULL ORDER BY started_ms DESC LIMIT 1", [], |r| r.get(0)).optional()?.flatten();
            let Some(run) = run_id.and_then(|id| store.run(&id).ok().flatten()) else { return Ok(()) };
            if !matches!(run.status.as_str(), "queued" | "starting" | "running") { return Ok(()); }
            let turn = store.turns(&run.id)?.last().map(|t| t.id.clone()).unwrap_or_default();
            let waiting = waiting_on(&store, &run)?;
            let quiet = quiet(&store, &run, &waiting)?;
            (run, turn, quiet)
        };
        if quiet.is_null() { return Ok(()); }
        {
            let mut noticed = NOTICED.lock().unwrap_or_else(|e| e.into_inner());
            if noticed.as_deref() == Some(turn.as_str()) { return Ok(()); }
            *noticed = Some(turn.clone());
        }
        self.emit(None, None, "overseer_session", "daemon", "inferred",
            json!({"quiet": quiet, "turn": turn, "run_id": run.id}))?;
        Ok(())
    }
}
