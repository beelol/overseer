//! Keeping the work going (Continuity, AC-84, AC-91 to AC-93, AC-96 and the valve of AC-140).
//!
//! A turn that fails on the connection does not end its run. The run is **parked**
//! (`waiting_for_connection`) with its message kept, and a scheduler decides, every time the run
//! is due, what happens next:
//!
//! - the provider answers again: the same turn is **retried** through the harness's own resume;
//! - Continuity is on and another provider works: the work is **handed off** to it;
//! - Continuity is on and nothing online works: it is handed off to a **local** model that fits;
//! - otherwise it waits, with a backoff, for at most the owner's 36 hours.
//!
//! A handoff is a successor run in the same task and worktree, started with a bounded prompt
//! built from the daemon's own records. The predecessor ends as `handed_off`, never as failed.
//! Permission modes are carried over and never loosened; where the target cannot honour a mode,
//! nothing moves on its own and the move is offered instead.

use crate::accounts::provider_of;
use crate::continuity::{self, provider_name, Conn, Status, KNOWN_PROVIDERS};
use crate::daemon::{now, Daemon, TurnOpts, ACTIVE};
use crate::opencode_bridge;
use crate::gemini_bridge;
use crate::store::{Run, Turn};
use crate::sys::{self, Pressure};
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

pub const WAITING_FOR_CONNECTION: &str = "waiting_for_connection";
pub const WAITING_FOR_MEMORY: &str = "waiting_for_memory";
pub const HANDED_OFF: &str = "handed_off";
/// The states in which Continuity holds a turn to send again: not working, so the owner may move it.
pub const WAITING: [&str; 2] = [WAITING_FOR_CONNECTION, WAITING_FOR_MEMORY];

fn ensure_not_swarm(d: &Daemon, run: &Run) -> Result<()> {
    if d.store.lock().unwrap().is_swarm_linked_run(&run.id)? {
        bail!("Swarm owns this run; route changes and retries require director admission");
    }
    Ok(())
}

pub fn ensure_tables(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS continuity_waits(run_id TEXT PRIMARY KEY, turn_id TEXT NOT NULL, kind TEXT NOT NULL, provider TEXT NOT NULL, reason TEXT NOT NULL,
           attempts INTEGER NOT NULL DEFAULT 0, started_ms INTEGER NOT NULL, next_ms INTEGER NOT NULL, note TEXT, scheduled_ms INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS continuity_handoffs(id INTEGER PRIMARY KEY AUTOINCREMENT, predecessor TEXT NOT NULL, successor TEXT NOT NULL, reason TEXT NOT NULL, at_ms INTEGER NOT NULL,
           stay INTEGER NOT NULL DEFAULT 0, offered_ms INTEGER);
         CREATE TABLE IF NOT EXISTS continuity_recoveries(predecessor TEXT PRIMARY KEY, turn_id TEXT NOT NULL,
           process_generation INTEGER NOT NULL, target TEXT, decision TEXT NOT NULL,
           successor TEXT, created_ms INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS continuity_local_preparations(predecessor TEXT PRIMARY KEY,
           tag TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, updated_ms INTEGER NOT NULL);",
    )?;
    crate::way_back::ensure_table(conn)?;
    Ok(())
}

#[derive(Serialize, Clone, Debug)]
pub struct Wait {
    pub run_id: String,
    pub turn_id: String,
    /// `connection` or `memory`.
    pub kind: String,
    pub provider: String,
    pub reason: String,
    /// Checks made so far that found nothing to do but wait.
    pub attempts: i64,
    pub started_ms: i64,
    pub next_ms: i64,
    pub note: Option<String>,
    /// When the next look was set.
    pub scheduled_ms: i64,
}

fn waits(d: &Daemon) -> Vec<Wait> {
    let store = d.store.lock().unwrap();
    let Ok(mut stmt) = store.conn.prepare("SELECT run_id, turn_id, kind, provider, reason, attempts, started_ms, next_ms, note, scheduled_ms FROM continuity_waits ORDER BY started_ms") else { return Vec::new() };
    let rows = stmt.query_map([], |r| {
        Ok(Wait {
            run_id: r.get(0)?,
            turn_id: r.get(1)?,
            kind: r.get(2)?,
            provider: r.get(3)?,
            reason: r.get(4)?,
            attempts: r.get(5)?,
            started_ms: r.get(6)?,
            next_ms: r.get(7)?,
            note: r.get(8)?,
            scheduled_ms: r.get(9)?,
        })
    });
    rows.map(|r| r.flatten().collect()).unwrap_or_default()
}

fn wait_of(d: &Daemon, run: &str) -> Option<Wait> {
    waits(d).into_iter().find(|w| w.run_id == run)
}

/// A wait remains authoritative after recovery expires: the failed run still owns the preserved
/// message and the Retry/Stop actions until the owner resolves it.
pub fn has_wait(d: &Daemon, run: &str) -> bool {
    wait_of(d, run).is_some()
}

fn forget(d: &Daemon, run: &str) {
    let _ = d
        .store
        .lock()
        .unwrap()
        .conn
        .execute("DELETE FROM continuity_waits WHERE run_id=?1", [run]);
}

fn ms(var: &str, default: i64) -> i64 {
    crate::test_hooks::var(var)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

/// 5 s, doubling to the cap, with a fifth of jitter either way.
pub fn backoff(attempts: i64, cap_seconds: u64, jitter: f64) -> i64 {
    let base = ms("OVERSEER_TEST_RETRY_BASE_MS", 5000);
    let cap = ms("OVERSEER_TEST_RETRY_CAP_MS", cap_seconds as i64 * 1000);
    let plain = base.saturating_mul(1i64 << attempts.clamp(0, 20)).min(cap);
    (plain as f64 * (1.0 + 0.2 * jitter.clamp(-1.0, 1.0))) as i64
}

fn jitter(seed: &str, attempts: i64) -> f64 {
    use sha2::Digest;
    let h = sha2::Sha256::digest(format!("{seed}:{attempts}").as_bytes());
    (h[0] as f64 / 255.0) * 2.0 - 1.0
}

pub(crate) fn clock(ms: i64) -> String {
    let secs = (ms / 1000) as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&secs, &mut tm) };
    format!("{:02}:{:02}", tm.tm_hour, tm.tm_min)
}

fn local(ms: i64) -> libc::tm {
    let secs = (ms / 1000) as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&secs, &mut tm) };
    tm
}

/// "3:00 PM", "tomorrow 3:00 PM" or "Mon, Dec 14 3:00 PM": the limit card writes the same (conversation-text.js resetClock).
pub(crate) fn reset_clock(ms: i64, now: i64) -> String {
    const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let day = |tm: &libc::tm| (tm.tm_year, tm.tm_mon, tm.tm_mday);

    let at = local(ms);
    let hour = if at.tm_hour % 12 == 0 { 12 } else { at.tm_hour % 12 };
    let time = format!("{hour}:{:02} {}", at.tm_min, if at.tm_hour < 12 { "AM" } else { "PM" });
    let today = local(now);
    if day(&at) == day(&today) { return time; }

    let mut tomorrow = today;
    tomorrow.tm_mday += 1;
    tomorrow.tm_isdst = -1;
    unsafe { libc::mktime(&mut tomorrow) };
    if day(&at) == day(&tomorrow) { return format!("tomorrow {time}"); }

    format!("{}, {} {} {time}", DAYS[at.tm_wday as usize % 7], MONTHS[at.tm_mon as usize % 12], at.tm_mday)
}

pub fn harness_name(harness: &str) -> &'static str {
    match harness {
        "claude" => "Claude Code",
        "codex" | "codex-app" => "Codex",
        "opencode" | "opencode-serve" => "OpenCode",
        "gemini" => "Gemini",
        "antigravity" => "Antigravity",
        crate::pi::HARNESS => "Pi",
        _ => "the agent",
    }
}

/// Codex OSS shares Codex's parser but not its cloud provider. Connection and
/// return-online decisions follow the actual transport of this run.
fn provider_for_run(run: &Run) -> &'static str {
    if continuity::is_local(run) {
        "local"
    } else {
        provider_of(&run.harness)
    }
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    format!("{}…", s.chars().take(max).collect::<String>())
}

// ------------------------------------------------------------------ parking a run

/// Whether Overseer, with Continuity on, would send a signed-out run's next turn to another
/// signed-in account of the same agent (provider) that is on and keeps its permission mode.
fn continuity_would_move(d: &Daemon, run: &Run) -> bool {
    continuity::settings().enabled && next_account_target(d, run).is_some()
}

/// Whether Overseer, with Continuity on, would move a run at its usage limit by itself (AC-315):
/// to `limit_target`, else to a local model. With neither, the limit card shows.
fn limit_would_move(d: &Daemon, run: &Run) -> bool {
    continuity::settings().enabled && (limit_target(d, run).is_some() || local_ready(d, run))
}

/// The order a usage limit moves down (AC-315): Codex, Claude Code, Antigravity, then local
/// models (`own_local_target`). An agent outside it (Gemini) keeps to its own accounts.
pub const LIMIT_ORDER: [&str; 3] = ["openai", "anthropic", "antigravity"];

/// Where Overseer sends a run's next turn at its usage limit, with Continuity on (AC-315):
/// another allowed account of its agent first, else the first later agent in `LIMIT_ORDER` with
/// an allowed account available. Never an agent earlier in the order.
pub fn limit_target(d: &Daemon, run: &Run) -> Option<Target> {
    if crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &run.id) {
        return next_account_target(d, run);
    }
    same_agent_target(d, run).or_else(|| next_agent_target(d, run))
}

/// The first agent after the run's own in `LIMIT_ORDER` with an allowed account available.
fn next_agent_target(d: &Daemon, run: &Run) -> Option<Target> {
    let here = provider_for_run(run);
    let at = LIMIT_ORDER.iter().position(|p| *p == here)?;
    let later = LIMIT_ORDER[at + 1..].iter().map(|p| p.to_string()).collect();
    let status = continuity::status();
    let look = Look { lenient: true, take_limited: false, offer_gemini: false };
    targets_among(d, run, status.as_ref(), later, look)
        .into_iter()
        .find(|t| t.difference.is_none() && t.profile_id.is_some())
}

/// Whether a local model could take a run at its usage limit now, read without starting Ollama
/// or downloading: local fallback on, local models in the agent's own group (AC-325), the local
/// harness installed and a fitting model installed.
fn local_ready(d: &Daemon, run: &Run) -> bool {
    let settings = continuity::settings();
    if !settings.local_fallback_enabled {
        return false;
    }
    let own_group = crate::account_groups::require_own_group(&d.store.lock().unwrap().conn, run, opencode_bridge::LOCAL_PROFILE);
    let program = if settings.local_harness == "codex" { "codex-app" } else { opencode_bridge::HARNESS };
    if own_group.is_err() || crate::adapters::resolve_program(program).is_none() {
        return false;
    }
    continuity::pick_value(d).is_ok_and(|p| p["ollama"]["running"] == true && p["pick"]["chosen"]["installed"] == true)
}

/// Where Overseer sends a run's next turn when its account can't serve it (signed out, or at its
/// usage limit). An agent's task stays with its agent (`same_agent_target`). Overseer's own chat is
/// not an agent's task (AC-197, AC-323): Overseer moves its chat to the first available account in
/// Continuity's order (its own agent first, then the provider order), the same order and checks
/// that move it when its account is turned off (`switch_overseer`).
pub fn next_account_target(d: &Daemon, run: &Run) -> Option<Target> {
    if crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &run.id) {
        return switch_targets(d, run).into_iter().find(|t| t.to != "local" && t.difference.is_none() && t.profile_id.is_some());
    }
    same_agent_target(d, run)
}

/// Whether a task whose account was signed out moves by itself: its harness reports the sign-out in
/// typed fields (Codex's app server, `codexErrorInfo`; Claude Code, its `error` / `api_error_status`,
/// `adapters::claude_error_class`; Antigravity, its JSON-RPC error -32000, `gemini_bridge::agy_error_class`),
/// Continuity is on, and another signed-in account the task may use is there (`next_account_target`).
/// Otherwise the run ends with "Agent needs you to sign in".
fn signed_out_moves(d: &Daemon, run: &Run) -> bool {
    matches!(run.harness.as_str(), "codex-app" | "claude" | "antigravity") && continuity_would_move(d, run)
}

/// Another account of the same agent (the same provider and harness family), on, usable, signed
/// in, best first, in the same permission mode: where a signed-out task goes, and where a task at
/// its usage limit goes first (`limit_target`).
pub fn same_agent_target(d: &Daemon, run: &Run) -> Option<Target> {
    let provider = provider_for_run(run);
    switch_targets(d, run).into_iter().find(|t| t.to == provider && t.difference.is_none() && t.profile_id.is_some())
}

/// Called when a turn's process has ended, before the run is marked. Returns true when the run
/// was parked, in which case it is not marked as ended.
pub fn park(
    d: &Daemon,
    run: &Run,
    status: &str,
    last_error: Option<&(String, String)>,
    dir: &Path,
) -> Result<bool> {
    if last_error.is_some_and(|(class, _)| class == "auth") {
        // Typed auth failure: read the sign-in again next time.
        crate::harness::forget_sign_in(run.profile_id.as_deref().unwrap_or(&format!("system-{}", crate::daemon::profile_harness(&run.harness))));
    }
    let comparison_arm = d.store.lock().unwrap().conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM runs WHERE id=?1 AND json_extract(launch,'$.generic.mod_experiment.experiment_id') IS NOT NULL)",
        [&run.id], |row| row.get::<_, bool>(0))?;
    if comparison_arm {
        // A factorial arm is one frozen observation. Replacing its route would
        // invalidate the comparison, so the controller records failure and
        // never asks Continuity to continue it elsewhere.
        forget(d, &run.id);
        return Ok(false);
    }
    if d.store.lock().unwrap().is_swarm_linked_run(&run.id)? {
        forget(d, &run.id);
        return Ok(false);
    }
    if crate::setup_deadline::passed(dir).is_some() {
        // The chat says to send the message again: it never goes by itself, even when Continuity
        // asked for a stop as well.
        forget(d, &run.id);
        return Ok(false);
    }
    let class = last_error.map(|(c, _)| c.as_str()).unwrap_or_default();
    let message = last_error.map(|(_, message)| message.as_str()).unwrap_or_default();
    let required_tool_failure = class == "capability"
        && (message.starts_with("required tool unavailable:")
            || message.starts_with("required tool verification unavailable:"));
    // Managed children normally report back to their parent instead of owning a Continuity
    // wait. Required-tool preflight is the exception: no model turn has started, the exact work
    // and workspace are still intact, and retrying this same child is the safe recovery.
    if run.parent_run_id.is_some() && !required_tool_failure {
        return Ok(false);
    }
    if run.status == WAITING_FOR_CONNECTION || run.status == WAITING_FOR_MEMORY {
        // Already parked (the daemon restarted and read the ended process again): it stays parked.
        if wait_of(d, &run.id).is_some() {
            return Ok(true);
        }
    }
    let stalled = dir.join("stall.requested").exists();
    let squeezed = dir.join("memory.requested").exists();
    if status == "interrupted" || (!stalled && !squeezed && status != "failed") {
        forget(d, &run.id);
        return Ok(false);
    }
    let provider = provider_for_run(run);
    let offline = continuity::status().is_some_and(|s| s.state == Conn::Offline);
    let (kind, reason) = if squeezed && provider == "local" {
        (
            "memory",
            "the system reported critical memory pressure; the local model was unloaded"
                .to_string(),
        )
    } else if !KNOWN_PROVIDERS.contains(&provider) && !(class == "auth" && signed_out_moves(d, run)) {
        // Continuity's failover covers the providers it watches; a typed sign-out moves to another
        // account of the same agent whatever its provider (`signed_out_moves`), with no network check.
        return Ok(false);
    } else if stalled {
        // The marker carries the reason the turn was interrupted (offline silence, or reconnecting in vain).
        let why = std::fs::read_to_string(dir.join("stall.requested"))
            .ok()
            .filter(|s| s.contains(' '))
            .unwrap_or_else(|| {
                "no answer while offline; the turn was interrupted by Overseer".to_string()
            });
        ("connection", why)
    } else if required_tool_failure {
        (
            "environment",
            clip(message, 200),
        )
    } else if class == "quota" && (run.harness != "claude" || limit_would_move(d, run)) {
        // Claude Code's limit is its limit card's (retry at the reset or another account) unless
        // Continuity is on and would move the next turn by itself (AC-315).
        let goal_owns_recovery = d.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_goals WHERE run_id=?1
             AND json_extract(content,'$.state') NOT IN ('cleared','done','stuck'))",
            [&run.id], |row| row.get::<_, bool>(0))?;
        if goal_owns_recovery {
            forget(d, &run.id);
            return Ok(false);
        }
        (
            "quota",
            format!(
                "{} reached its usage limit: {}",
                provider_name(provider),
                clip(last_error.map(|(_, m)| m.as_str()).unwrap_or_default(), 200)
            ),
        )
    } else if class == "network" {
        // No HTTP answer came (a typed null status): the turn waits for the connection, and
        // whether this Mac is offline is still Overseer's own connection watch's to say.
        (
            "connection",
            format!(
                "the connection to {} failed: {}",
                provider_name(provider),
                clip(last_error.map(|(_, m)| m.as_str()).unwrap_or_default(), 200)
            ),
        )
    } else if class == "auth" && !offline && signed_out_moves(d, run) {
        // A sign-out in the middle of a task: the turn goes to the
        // next signed-in account the task may use, as for a usage limit. Only the typed auth
        // failures of Codex's app server and Claude Code count; with no such account left the run
        // ends with "Agent needs you to sign in".
        let goal_owns_recovery = d.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM agent_goals WHERE run_id=?1
             AND json_extract(content,'$.state') NOT IN ('cleared','done','stuck'))",
            [&run.id], |row| row.get::<_, bool>(0))?;
        if goal_owns_recovery {
            forget(d, &run.id);
            return Ok(false);
        }
        (
            "signed_out",
            format!(
                "the {} account was signed out: {}",
                provider_name(provider),
                clip(last_error.map(|(_, m)| m.as_str()).unwrap_or_default(), 200)
            ),
        )
    } else if class == "auth" && offline {
        // A sign-in cannot be checked without a connection: while offline this is the connection's failure.
        (
            "connection",
            format!(
                "{} could not check the sign-in while offline",
                provider_name(provider)
            ),
        )
    } else {
        forget(d, &run.id);
        return Ok(false);
    };
    let Some(turn) = d.store.lock().unwrap().turns(&run.id)?.pop() else {
        return Ok(false);
    };
    let settings = continuity::settings();
    let (attempts, started) = match wait_of(d, &run.id) {
        Some(w) if w.turn_id == turn.id => (w.attempts + 1, w.started_ms),
        _ => (0, now()),
    };
    // The first look is five seconds away; after a retry that failed again the backoff goes on.
    // A sign-out moves at the next look.
    let next = now()
        + if kind == "signed_out" {
            0
        } else if kind == "memory" {
            ms("OVERSEER_TEST_RETRY_BASE_MS", 5000)
        } else {
            backoff(
                attempts,
                settings.retry_cap_seconds,
                jitter(&run.id, attempts),
            )
        };
    let waiting = if kind == "memory" {
        WAITING_FOR_MEMORY
    } else {
        WAITING_FOR_CONNECTION
    };
    // `waiting_for_connection` is the transport state for both a broken connection and an
    // exhausted account. Carry the semantic cause in the ordered event too, so a UI never
    // has to race a later `continuity.ui` inventory read to name the wait correctly. The limit
    // card reads sign-ins (slow), so it is built first: the status and its event land together.
    let payload = crate::daemon::redact_value(json!({"status": waiting, "kind": kind, "provider": provider, "reason": reason, "turn": turn.id, "message_kept": true,
        "limit": if kind == "quota" { quota_card(d, &run.id) } else { Value::Null }}));
    let event = {
        let store = d.store.lock().unwrap();
        store.conn.execute(
            "INSERT INTO continuity_waits(run_id, turn_id, kind, provider, reason, attempts, started_ms, next_ms, scheduled_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
             ON CONFLICT(run_id) DO UPDATE SET turn_id=excluded.turn_id, kind=excluded.kind, provider=excluded.provider, reason=excluded.reason, attempts=excluded.attempts, started_ms=excluded.started_ms, next_ms=excluded.next_ms, scheduled_ms=excluded.scheduled_ms, note=NULL",
            rusqlite::params![run.id, turn.id, kind, provider, reason, attempts, started, next, now()],
        )?;
        store.update_run_status(&run.id, waiting, Some(&reason), None)?;
        store.set_run_attention(&run.id, None)?;
        store
            .conn
            .execute("UPDATE turns SET status='waiting' WHERE id=?1", [&turn.id])?;
        store.insert_event(now(), Some(&run.task_id), Some(&run.id), "status", "daemon", "exact", &payload)?
    };
    let _ = d.events.send(event);
    Ok(true)
}

// ------------------------------------------------------------------ where the work can go

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Target {
    /// `local` or a provider id.
    pub to: String,
    pub harness: String,
    pub profile_id: Option<String>,
    pub account: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The mode the successor runs in.
    pub mode: Option<String>,
    /// A session of the target harness to continue (switching back).
    pub resume: Option<String>,
    /// Why the move cannot be made without asking, if it cannot.
    pub difference: Option<String>,
    pub label: String,
}

/// The mode of `from` on `to` (AC-328): Overseer's mode is the same on every harness, so a move
/// keeps it exactly, by itself. A harness that cannot run in that mode says so, and is not a target.
pub fn carry_mode(from: &str, mode: Option<&str>, to: &str) -> (Option<String>, Option<String>) {
    use crate::overseer::modes;
    let mut m = ran_in(from, mode);
    // Gemini has no Auto: there Auto ran as Accept edits, so a move away from Gemini keeps what it
    // ran, never more (docs/rfcs/gemini-harness.md).
    if from == gemini_bridge::HARNESS && to != gemini_bridge::HARNESS && m == "auto" {
        m = "acceptEdits";
    }
    if !modes::honours(to, m) {
        return (None, Some(format!("{} cannot run in {}", harness_name(to), modes::label(m))));
    }
    // OpenCode's command line is launched with no mode at all (it runs Auto).
    if to == "opencode" { return (None, None); }
    (Some(modes::harness_mode(to, m)), None)
}

/// The Overseer mode a run ran in, from the mode kept with it. A Gemini run with none kept ran in
/// its bridge's own default, Ask first (a Gemini task keeps the default it starts in, so only an
/// earlier one has none): it is never taken for Auto, which would loosen it on the next harness.
fn ran_in(harness: &str, mode: Option<&str>) -> &'static str {
    if harness == gemini_bridge::HARNESS && mode.is_none() {
        return "manual";
    }
    crate::overseer::modes::overseer_mode(harness, mode)
}

fn mode_of(d: &Daemon, run: &Run) -> Option<String> {
    let launch: Option<String> = d
        .store
        .lock()
        .unwrap()
        .conn
        .query_row("SELECT launch FROM runs WHERE id=?1", [&run.id], |r| {
            r.get(0)
        })
        .ok()
        .flatten();
    let v: Value = launch
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    mode_in_launch(&run.harness, &v)
}

/// The mode a run's saved launch holds: an app-server thread's policy (AC-328), else the mode
/// kept with its turns; None when none was kept.
pub fn mode_in_launch(harness: &str, v: &Value) -> Option<String> {
    if harness == "codex-app" {
        let g = v.get("generic").unwrap_or(v);
        return Some(crate::overseer::modes::codex_app_mode(
            g["approval"].as_str().unwrap_or("on-request"),
            g["sandbox"].as_str().unwrap_or("workspace-write")).to_string());
    }
    v["generic"]["opts"]["mode"]
        .as_str()
        .or(v["opts"]["mode"].as_str())
        .map(str::to_string)
}

fn app_approval_of(d: &Daemon, run: &Run) -> Result<String> {
    if run.harness != "codex-app" {
        return Ok("on-request".into());
    }
    let launch: Option<String> = d.store.lock().unwrap().conn.query_row(
        "SELECT launch FROM runs WHERE id=?1",
        [&run.id],
        |r| r.get(0),
    )?;
    let launch: Value = launch
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let generic = launch.get("generic").unwrap_or(&launch);
    let approval = generic
        .get("approval")
        .or_else(|| launch.get("app").and_then(|a| a.get("approval")));
    Ok(match approval {
        None => "on-request",
        Some(Value::String(s))
            if matches!(
                s.as_str(),
                "on-request" | "on-failure" | "untrusted" | "never"
            ) =>
        {
            s
        }
        _ => bail!("saved Codex approval policy is unsupported; cannot carry it"),
    }
    .into())
}

fn target_harness(d: &Daemon, run: &Run, harness: &str, profile: Option<&str>) -> Result<String> {
    if harness == "codex"
        && crate::account_selection::expected_generation(
            &d.store.lock().unwrap().conn,
            &run.task_id,
            profile,
        )?
        .flatten()
        .is_some()
    {
        Ok("codex-app".into())
    } else {
        Ok(harness.into())
    }
}

/// Every account switch adds a line to the chat, from which account to which and why (AC-318).
pub fn record_switch(d: &Arc<Daemon>, from_run: &Run, successor: &Run, from: Option<&str>, by: &str) -> Result<()> {
    // The limit log's decision, when the run left a usage limit (limit_capture.rs).
    if by == "limit" || by == "owner" {
        let local = continuity::is_local(successor);
        let (decision, why) = match (by, local) {
            ("owner", _) => ("owner", "you moved it"),
            (_, true) => ("local", "its account reached its usage limit and no other allowed account was available, so a local model took the next turn"),
            _ => ("switched", "its account reached its usage limit, so Overseer sent the next turn to another allowed account"),
        };
        crate::limit_capture::log_decision(&from_run.id, decision, limit_route(d, successor), why, Some(&successor.id));
    }
    let to = successor.profile_id.as_deref();
    if to.is_none() || to == from {
        return Ok(());
    }
    let (from_g, from_a, to_g, to_a, started) = {
        let store = d.store.lock().unwrap();
        let c = &store.conn;
        let started: Option<String> = c.query_row("SELECT group_name || ' · ' || account FROM task_started_on WHERE task_id=?1", [&from_run.task_id], |r| r.get(0)).ok();
        (from.and_then(|f| crate::account_groups::group_of(c, f).ok()).map(|g| g.name),
         from.map(|f| crate::account_groups::words_for(c, f)),
         to.and_then(|t| crate::account_groups::group_of(c, t).ok()).map(|g| g.name),
         to.map(|t| crate::account_groups::words_for(c, t)), started)
    };
    let why = match by { "owner" => "you moved it", "account_group_off" => "its account can't be used now", "limit" => "its account reached its usage limit",
        "signed_out" => "its account was signed out", "back" => "a cloud account was available again", "offline" => "the connection was lost", "unreachable" => "no provider could be reached", _ => "Overseer moved it" };
    // What was turned off, by its name: the account's own checkbox, else its group's (asked, with "agent" for "task" as everywhere on screen: "Overseer moved this agent to Work · ChatGPT B: ChatGPT A was turned off").
    let off = if by == "account_group_off" {
        let store = d.store.lock().unwrap();
        from.and_then(|f| if crate::account_groups::account_enabled(&store.conn, f).unwrap_or(true) {
            crate::account_groups::group_of(&store.conn, f).ok().filter(|g| !g.enabled).map(|g| g.name)
        } else { from_a.clone() })
    } else { None };
    let to_name = [to_g.clone(), to_a.clone()].into_iter().flatten().collect::<Vec<_>>().join(" · ");
    let line = match &off {
        Some(off) => format!("Overseer moved this agent to {to_name}: {off} was turned off"),
        None => format!("Continued on {to_name}: {why}"),
    };
    // Kept on the same run when the switch kept it (one thread, AC-318): the chat it is in stays.
    d.emit(Some(&from_run.task_id), Some(&successor.id), "account_switch", if by == "owner" { "user" } else { "daemon" }, "exact",
        json!({"from": {"profile_id": from, "group": from_g, "account": from_a, "harness": from_run.harness}, "to": {"profile_id": to, "group": to_g, "account": to_a, "harness": successor.harness, "label": harness_name(&successor.harness)},
               "reason": by, "why": why, "started_on": started, "off": off, "same_run": from_run.id == successor.id, "line": line,
               // When the account it left lifts its limit, as the limit said.
               "resets_at_ms": if by == "limit" { limit_resets_ms(d, &from_run.id) } else { None }}))?;
    Ok(())
}

/// Where a run's next turn goes, for the limit log: its account, harness and model.
fn limit_route(d: &Daemon, run: &Run) -> Value {
    let account = run.profile_id.as_deref().map(|p| crate::account_groups::words_for(&d.store.lock().unwrap().conn, p));
    json!({"account": account, "profile": run.profile_id, "harness": run.harness, "model": run.model, "local": continuity::is_local(run)})
}

/// When the usage limit a run just hit lifts, as its last error said (`resets_at_ms`); `None` when
/// that error gave no time.
fn limit_resets_ms(d: &Daemon, run_id: &str) -> Option<i64> {
    let payload: String = d.store.lock().unwrap().conn.query_row(
        "SELECT payload FROM events WHERE run_id=?1 AND kind='error' ORDER BY seq DESC LIMIT 1",
        [run_id], |r| r.get(0)).ok()?;
    serde_json::from_str::<Value>(&payload).ok()?["resets_at_ms"].as_i64()
}

/// Whether the account's tool says it is at its usage limit now, for `task`. Codex's app server
/// reports the account's limits (`account_usage`); otherwise the newest limit a turn on the account
/// hit counts (`limit_report_holds`).
fn out_of_usage(d: &Daemon, profile_id: &str, task: &str) -> bool {
    let usage = d.account_usage(profile_id).unwrap_or(Value::Null);
    if usage["source"] == "Codex app server" {
        return usage["limited"] == true;
    }
    limit_report_holds(&d.store.lock().unwrap().conn, profile_id, task, now())
}

/// Whether the newest word from turns on this account is a usage limit that still holds: until the
/// reset it gave, or with none given only within the step that hit it (its task, until a turn there
/// completes), so each such account is tried at most once per step. A run switched in place ran its
/// earlier turns on the account its next switch left.
pub(crate) fn limit_report_holds(conn: &rusqlite::Connection, profile_id: &str, task: &str, now_ms: i64) -> bool {
    let rows: Vec<(String, Option<i64>, Option<String>, String, i64)> = conn
        .prepare(
            "SELECT e.kind, json_extract(e.payload,'$.resets_at_ms'),
                    COALESCE((SELECT json_extract(s.payload,'$.from.profile_id') FROM events s
                               WHERE s.run_id=e.run_id AND s.kind='account_switch' AND json_extract(s.payload,'$.same_run')=1 AND s.seq>e.seq ORDER BY s.seq LIMIT 1), r.profile_id),
                    r.task_id, e.ts
             FROM events e JOIN runs r ON r.id=e.run_id
             WHERE (r.profile_id=?1 OR EXISTS(SELECT 1 FROM events s WHERE s.run_id=r.id AND s.kind='account_switch' AND json_extract(s.payload,'$.same_run')=1 AND json_extract(s.payload,'$.from.profile_id')=?1))
               AND (e.kind='turn_started' OR (e.kind='error' AND json_extract(e.payload,'$.class') IN ('quota','rate_limit')))
             ORDER BY e.seq DESC",
        )
        .and_then(|mut statement| {
            statement
                .query_map([profile_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .unwrap_or_default();
    let Some((kind, resets, _, hit_task, hit_ms)) = rows.into_iter().find(|(_, _, on, _, _)| on.as_deref() == Some(profile_id)) else {
        return false;
    };
    if kind != "error" {
        return false;
    }
    if let Some(at) = resets {
        return at > now_ms;
    }
    let step_done: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM turns t JOIN runs r ON r.id=t.run_id WHERE r.task_id=?1 AND t.status='completed' AND t.ended_ms>=?2)",
        rusqlite::params![task, hit_ms], |r| r.get(0)).unwrap_or(false);
    hit_task == task && !step_done
}

/// The best other online provider that works now: reachable, its harness installed, an account
/// signed in. Among several accounts the one with the most quota left, then the most recently used.
pub fn failover_target(d: &Daemon, run: &Run, status: &Status) -> Option<Target> {
    failover_targets(d, run, status).into_iter().next()
}

/// The owner's order of online providers, every known provider after it, without the failing one.
pub fn provider_order(configured: &[String], failing: &str) -> Vec<String> {
    let mut order: Vec<String> = configured.to_vec();
    for p in KNOWN_PROVIDERS {
        if !order.iter().any(|o| o == p) {
            order.push(p.to_string());
        }
    }
    order.retain(|p| p != failing);
    order
}

/// Every other online provider that works now, best first.
pub fn failover_targets(d: &Daemon, run: &Run, status: &Status) -> Vec<Target> {
    failover_targets_with(d, run, status, false)
}

/// `offer_gemini`: the owner is choosing where to move the run, so Gemini is offered even when it
/// is not in the owner's provider order. Continuity moves a run to Gemini by itself only when the
/// owner put `google` in that order: a Vertex AI account is paid per use.
pub fn failover_targets_with(d: &Daemon, run: &Run, status: &Status, offer_gemini: bool) -> Vec<Target> {
    targets_in_order(d, run, Some(status), false, offer_gemini)
}

/// Where Overseer may move a task whose own account can't be used now (AC-322, owner decision
/// "Overseer may switch a task across harnesses in Continuity's order"): its own provider's other
/// accounts first, then Continuity's provider order, each by quota left, only accounts that are on.
/// Gemini only when the owner put it in that order, as for failover.
pub fn switch_targets(d: &Daemon, run: &Run) -> Vec<Target> {
    let status = continuity::status();
    targets_in_order(d, run, status.as_ref(), true, false)
}

/// How `targets_among` looks at providers and accounts.
#[derive(Clone, Copy)]
struct Look {
    /// Leave out only a provider Continuity found unreachable, not one it has not checked.
    lenient: bool,
    /// Keep a provider whose best account reports a usage warning.
    take_limited: bool,
    /// The owner is choosing: Gemini is offered and other groups are open.
    offer_gemini: bool,
}

fn targets_in_order(d: &Daemon, run: &Run, status: Option<&Status>, same_provider: bool, offer_gemini: bool) -> Vec<Target> {
    if !offer_gemini && continuity::is_local(run) && chosen_local(&d.store.lock().unwrap().conn, run) {
        return Vec::new();
    }
    let failing = provider_for_run(run);
    let settings = continuity::settings();
    let mut order = provider_order(&settings.provider_order, failing);
    if same_provider {
        order.insert(0, failing.to_string());
    }
    if offer_gemini && failing != gemini_bridge::PROVIDER && !order.iter().any(|p| p == gemini_bridge::PROVIDER) {
        order.push(gemini_bridge::PROVIDER.to_string());
    }
    targets_among(d, run, status, order, Look { lenient: same_provider, take_limited: same_provider, offer_gemini })
}

/// The best account of each provider in `order` that the run may move to now.
fn targets_among(d: &Daemon, run: &Run, status: Option<&Status>, order: Vec<String>, look: Look) -> Vec<Target> {
    let failing = provider_for_run(run);
    let settings = continuity::settings();
    let mut found = Vec::new();
    let (runs, stay) = {
        let store = d.store.lock().unwrap();
        // The owner choosing (`offer_gemini`) may leave the agent's group; Overseer by itself never.
        let stay = if look.offer_gemini { None } else { crate::account_groups::group_to_stay_in(&store.conn, run) };
        (store.runs().unwrap_or_default(), stay.map(|g| g.id))
    };
    for provider in order {
        // Reachable, when Continuity knows. A move for a turned-off account is not about the
        // network: there only a provider Continuity found unreachable is left out, not one it has not
        // checked (found by the UI scenario, where Continuity's probes are off: a Claude task was
        // told no other account was on while a Codex account was). Gemini's hosts are not probed:
        // it is offered unless its runs report it unreachable.
        let probed = !look.lenient && provider != gemini_bridge::PROVIDER && provider != "antigravity";
        let left_out = |h: Option<&continuity::Health>| if probed { h.is_none_or(|h| h.reachable != Some(true)) } else { h.is_some_and(|h| h.reachable == Some(false)) };
        if status.is_some_and(|status| left_out(status.providers.get(&provider)))
            && !(look.lenient && provider == failing)
        {
            continue;
        }
        // Codex runs on its app server, which takes every mode (AC-328).
        let harness = match provider.as_str() {
            "openai" => "codex-app",
            "anthropic" => "claude",
            "google" => gemini_bridge::HARNESS,
            "antigravity" => "antigravity",
            _ => continue,
        };
        if crate::adapters::resolve_program(harness).is_none() {
            continue;
        }
        let family = crate::daemon::profile_harness(harness);
        let profiles: Vec<_> = d
            .store
            .lock()
            .unwrap()
            .profiles()
            .unwrap_or_default()
            .into_iter()
            .filter(|p| p.harness == family)
            .collect();
        let mut accounts: Vec<(bool, i64, i64, crate::store::Profile)> = Vec::new();
        for p in profiles {
            if run.profile_id.as_deref() == Some(p.id.as_str()) {
                continue;
            }
            if why_not(d, &p.id, &run.task_id, &settings, stay.as_deref()).is_none() {
                let usage = d.account_usage(&p.id).unwrap_or(Value::Null);
                let used = usage["windows"].as_array().map(|w| {
                    w.iter()
                        .filter_map(|x| x["used"].as_f64())
                        .fold(0.0, f64::max)
                });
                let left = ((1.0 - used.unwrap_or(0.5)) * 1000.0) as i64;
                let last = runs
                    .iter()
                    .filter(|r| r.profile_id.as_deref() == Some(&p.id))
                    .map(|r| r.created_ms)
                    .max()
                    .unwrap_or(0);
                accounts.push((usage["limited"] == true, -left, -last, p));
            }
        }
        accounts.sort_by(|a, b| (a.0, a.1, a.2).cmp(&(b.0, b.1, b.2)));
        let Some((limited, _, _, account)) = accounts.into_iter().next() else {
            continue;
        };
        // A provider's usage warning keeps failover away from it; a task that lost its own
        // account may still go on there, best first (AC-314).
        if limited && !look.take_limited {
            continue;
        }
        // The model last used on that harness, otherwise the harness's own default.
        let model = runs
            .iter()
            .rev()
            .find(|r| r.harness == harness && r.model.is_some())
            .and_then(|r| r.model.clone());
        // A read-only run of the daemon's own is launched read-only on any harness it moves to.
        let (mode, difference) = if d.own_read_only(&run.id) == Some(true) {
            (None, None)
        } else {
            carry_mode(&run.harness, mode_of(d, run).as_deref(), harness)
        };
        // A harness that cannot run in the task's mode is not a target (AC-328).
        if difference.is_some() {
            continue;
        }
        found.push(Target {
            to: provider.clone(),
            harness: harness.into(),
            profile_id: Some(account.id.clone()),
            account: Some(account.name.clone()),
            model,
            effort: None,
            mode,
            resume: None,
            difference,
            label: harness_name(harness).into(),
        });
    }
    // Overseer's chat never goes where its tools can't be shown to the model (tool_offer).
    if crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &run.id) {
        found.retain(|t| crate::overseer::tool_offer::shows_tools(&t.harness));
    }
    found
}

/// Why Overseer can't send this run's next turn to an account, as a typed reason, or `None` when
/// it can: the same checks, in the same order, that choose a move's target (`targets_in_order`).
/// - `continuity_off`: the account is turned off for Continuity and Auto routing (the shared
///   per-account list, `excludedProfiles`);
/// - `out_of_usage`: its tool says it is at its usage limit now, for this task (`out_of_usage`);
/// - `account_off` / `group_off`: it, or its group, is off (AC-312, AC-324);
/// - `other_group`: outside `stay`, the group a move nobody asked for stays in (AC-322);
/// - `not_for_agent`: the owner unticked it for this agent;
/// - `signed_out`: its harness says it is not signed in. An off account's sign-in is not read.
/// Earlier moves off an account are history, never a reason here.
fn why_not(d: &Daemon, profile_id: &str, task: &str, settings: &continuity::Settings, stay: Option<&str>) -> Option<&'static str> {
    if !settings.allows_profile(profile_id) {
        return Some("continuity_off");
    }
    if out_of_usage(d, profile_id, task) {
        return Some("out_of_usage");
    }
    // Only accounts that are on (AC-315), chosen here so nothing is picked that the check would
    // then refuse.
    {
        let store = d.store.lock().unwrap();
        if let Ok(Some(refused)) = crate::account_groups::refusal(&store.conn, profile_id) {
            return Some(if refused.data["reason"] == "account_off" { "account_off" } else { "group_off" });
        }
        let group = crate::account_groups::group_of(&store.conn, profile_id).ok();
        if stay.is_some_and(|own| group.is_none_or(|g| g.id != own)) {
            return Some("other_group");
        }
        // Only the accounts the owner ticked for this agent.
        if !crate::account_groups::agent_allows(&store.conn, task, profile_id) {
            return Some("not_for_agent");
        }
    }
    if !d.profile_status(profile_id).map(|s| s["logged_in"] == true).unwrap_or(false) {
        return Some("signed_out");
    }
    None
}

/// Why Overseer's own chat has nowhere to go (Continuity found no account for it): every other
/// cloud account it could use, with the typed reason it can't (`why_not`), best known first. The
/// account it was on is the caller's to name (it failed its turn). Accounts of a harness that is
/// not installed are left out: there is nothing to use there.
pub fn unavailable_accounts(d: &Daemon, run: &Run) -> Vec<Value> {
    let settings = continuity::settings();
    let profiles = d.store.lock().unwrap().profiles().unwrap_or_default();
    let mut out = Vec::new();
    for harness in ["claude", "codex-app", gemini_bridge::HARNESS, "antigravity"] {
        if crate::adapters::resolve_program(harness).is_none() {
            continue;
        }
        let family = crate::daemon::profile_harness(harness);
        for p in profiles.iter().filter(|p| p.harness == family && run.profile_id.as_deref() != Some(p.id.as_str())) {
            if p.id == continuity::LOCAL_CODEX_PROFILE || p.id == crate::opencode_bridge::LOCAL_PROFILE {
                continue;
            }
            // Every check passed and still no target: its harness can't keep the chat's mode, or
            // its provider can't be reached (Continuity's own check). Neither is the account's.
            let Some(why) = why_not(d, &p.id, &run.task_id, &settings, None) else { continue };
            let label = crate::account_groups::words_for(&d.store.lock().unwrap().conn, &p.id);
            out.push(json!({"profile_id": p.id, "account": label, "harness": harness, "why": why}));
        }
    }
    out
}

/// For an Auto root, freeze one Continuity decision before any successor is
/// launched. Replays read the same target; current metadata is collected only
/// for the first decision.
fn auto_recovery_target(d: &Arc<Daemon>, run: &Run, wait: &Wait) -> Result<Option<Option<Target>>> {
    let saved = {
        let store = d.store.lock().unwrap();
        store
            .conn
            .query_row(
                "SELECT target,decision FROM continuity_recoveries WHERE predecessor=?1",
                [&run.id],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?)),
            )
            .ok()
    };
    if let Some((Some(encoded), _)) = &saved {
        return Ok(Some(Some(serde_json::from_str(encoded)?)));
    }
    let Some(preview) = crate::server::auto_recovery_preview(d, run)? else {
        return Ok(None);
    };
    let route = &preview["selected_route"];
    let (target, local_fallback) = if route.is_null() {
        match local_target(d, run) {
            Ok(target) => (Some(target), Some(json!({"selected":true}))),
            Err(error) => (
                None,
                Some(json!({"selected":false,"reason":crate::server::shown_error(&error)})),
            ),
        }
    } else if route["harness"] == "opencode" {
        match local_target(d, run) {
            Ok(target) => (Some(target), None),
            Err(error) => (
                None,
                Some(json!({"selected":false,"reason":crate::server::shown_error(&error)})),
            ),
        }
    } else {
        let harness = route["harness"]
            .as_str()
            .ok_or_else(|| anyhow!("recovery route has no harness"))?;
        let profile_id = route["profile_id"]
            .as_str()
            .ok_or_else(|| anyhow!("recovery route has no account"))?;
        let profile = d.profile(profile_id)?;
        let (mode, difference) = if d.own_read_only(&run.id) == Some(true) {
            (None, None)
        } else {
            carry_mode(&run.harness, mode_of(d, run).as_deref(), harness)
        };
        (
            Some(Target {
                to: provider_of(harness).to_string(),
                harness: harness.to_string(),
                profile_id: Some(profile_id.to_string()),
                account: Some(profile.name),
                model: route["model"].as_str().map(str::to_string),
                effort: route["effort"].as_str().map(str::to_string),
                mode,
                resume: None,
                difference,
                label: harness_name(harness).into(),
            }),
            None,
        )
    };
    let mut decision = preview["trace"].clone();
    if let Some(local) = local_fallback {
        decision["continuity_local_fallback"] = local;
    }
    decision["continuity_enabled"] = json!(continuity::settings().enabled);
    decision["recovery_target"] = target
        .as_ref()
        .map(|target| json!(target))
        .unwrap_or(Value::Null);
    let encoded_target = target.as_ref().map(serde_json::to_string).transpose()?;
    let encoded_decision = serde_json::to_string(&decision)?;
    let reserved = target
        .as_ref()
        .map(|_| format!("r-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]));
    let changed = saved
        .as_ref()
        .is_none_or(|(_, previous)| previous != &encoded_decision);
    d.store.lock().unwrap().conn.execute(
        "INSERT INTO continuity_recoveries(predecessor,turn_id,process_generation,target,decision,successor,created_ms)
         VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(predecessor) DO UPDATE SET turn_id=excluded.turn_id,
           process_generation=excluded.process_generation,target=excluded.target,
           decision=excluded.decision,successor=CASE WHEN excluded.target IS NULL THEN NULL
             ELSE COALESCE(continuity_recoveries.successor,excluded.successor) END,
           created_ms=excluded.created_ms",
        rusqlite::params![run.id, wait.turn_id, run.process_generation, encoded_target,
            encoded_decision, reserved, now()],
    )?;
    if changed {
        d.emit(
            Some(&run.task_id),
            Some(&run.id),
            "continuity_decision",
            "daemon",
            "exact",
            decision,
        )?;
    }
    let stored = d.store.lock().unwrap().conn.query_row(
        "SELECT target FROM continuity_recoveries WHERE predecessor=?1",
        [&run.id],
        |row| row.get::<_, Option<String>>(0),
    )?;
    Ok(Some(
        stored.map(|text| serde_json::from_str(&text)).transpose()?,
    ))
}

/// A durable decision is authority to try a route, not authority to bypass a setting or a
/// machine check that changed before launch. Return the current equivalent target.
fn revalidate_target(d: &Arc<Daemon>, run: &Run, target: &Target) -> Result<Target> {
    if target.to == "local" {
        return local_target(d, run);
    }
    if let Some(profile) = target.profile_id.as_deref() {
        if !continuity::settings().allows_profile(profile) {
            bail!("{} is no longer checked for Continuity", target.label);
        }
        crate::account_selection::require_profile(
            &d.store.lock().unwrap().conn,
            &run.task_id,
            Some(profile),
        )?;
    }
    Ok(target.clone())
}

/// Where Overseer moves an agent that stopped (AC-239: continue on another account or model):
/// the harness, account and model it names, with the agent's permission mode carried and never
/// loosened. A move that would loosen the mode is refused with the difference.
pub fn overseer_target(
    d: &Daemon,
    run: &Run,
    harness: &str,
    profile_id: Option<String>,
    model: Option<String>,
) -> Result<Target> {
    ensure_not_swarm(d, run)?;
    if crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &run.id) && !crate::overseer::tool_offer::shows_tools(harness) {
        bail!("{}", crate::overseer::tool_offer::not_shown_words(harness));
    }
    let (mode, difference) = if d.own_read_only(&run.id) == Some(true) {
        (None, None)
    } else {
        carry_mode(&run.harness, mode_of(d, run).as_deref(), harness)
    };
    if let Some(diff) = difference {
        bail!("{diff}; move it by hand from its menu if that is what you want");
    }
    let account = profile_id
        .as_deref()
        .and_then(|p| d.profile(p).ok())
        .map(|p| p.name);
    let label = format!(
        "{}{}{}",
        harness_name(harness),
        model
            .as_deref()
            .map(|m| format!(" · {m}"))
            .unwrap_or_default(),
        account
            .as_deref()
            .map(|a| format!(" (account {a})"))
            .unwrap_or_default()
    );
    Ok(Target {
        to: provider_of(harness).to_string(),
        harness: harness.to_string(),
        profile_id,
        account,
        model,
        effort: None,
        mode,
        resume: None,
        difference: None,
        label,
    })
}

/// A cross-harness goal recovery may use a Codex app-server route only when
/// the original Auto launch and frozen work both name this exact policy. This
/// does not infer a permission mode from a missing Claude per-turn mode.
pub fn frozen_auto_codex_target(
    d: &Daemon,
    run: &Run,
    profile_id: String,
    model: String,
    sandbox: &str,
    approval: &str,
) -> Result<Target> {
    ensure_not_swarm(d, run)?;
    if run.harness != "claude"
        || !matches!((sandbox, approval), ("workspace-write", "on-request")
            | ("workspace-write", "never") | ("read-only", "never"))
    {
        bail!("cross-harness goal recovery policy is not a reviewed exact policy");
    }
    let launch: Option<String> = d.store.lock().unwrap().conn.query_row(
        "SELECT launch FROM runs WHERE id=?1",
        [&run.id],
        |row| row.get(0),
    )?;
    let launch: Value = launch
        .as_deref()
        .and_then(|value| serde_json::from_str(value).ok())
        .ok_or_else(|| anyhow!("source Auto launch policy is unavailable"))?;
    let generic = launch.get("generic").unwrap_or(&launch);
    if generic["sandbox"] != sandbox || generic["approval"] != approval {
        bail!("source Auto launch policy changed before cross-harness recovery");
    }
    let harness = target_harness(d, run, "codex-app", Some(&profile_id))?;
    if harness != "codex-app" {
        bail!("frozen Codex app-server transport changed");
    }
    let account = d.profile(&profile_id).ok().map(|profile| profile.name);
    let label = format!(
        "{} · {model}{}",
        harness_name(&harness),
        account
            .as_deref()
            .map(|name| format!(" (account {name})"))
            .unwrap_or_default()
    );
    Ok(Target {
        to: provider_of(&harness).into(),
        harness,
        profile_id: Some(profile_id),
        account,
        model: Some(model),
        effort: None,
        // Keep the reviewed Auto sandbox explicit across the Claude-to-Codex
        // boundary. The app-server launch receipt uses this value when the
        // source run itself has no Codex permission-mode reading.
        mode: Some(sandbox.into()),
        resume: None,
        difference: None,
        label,
    })
}

/// The exact policy stored on a reviewed Auto run. This is the authority used
/// at every cross-harness and local successor boundary.
pub fn frozen_auto_policy(d: &Daemon, run: &Run) -> Result<(String, String)> {
    let launch: Option<String> = d.store.lock().unwrap().conn.query_row(
        "SELECT launch FROM runs WHERE id=?1", [&run.id], |row| row.get(0))?;
    let launch: Value = launch.as_deref().and_then(|value| serde_json::from_str(value).ok())
        .ok_or_else(|| anyhow!("source Auto launch policy is unavailable"))?;
    let generic = launch.get("generic").unwrap_or(&launch);
    let sandbox = generic["sandbox"].as_str()
        .ok_or_else(|| anyhow!("source Auto sandbox is unavailable"))?.to_string();
    let approval = generic["approval"].as_str()
        .ok_or_else(|| anyhow!("source Auto approval policy is unavailable"))?.to_string();
    if !matches!((sandbox.as_str(), approval.as_str()),
        ("read-only", "never") | ("workspace-write", "never")
            | ("workspace-write", "on-request")) {
        bail!("source Auto policy is unsupported for recovery");
    }
    Ok((sandbox, approval))
}

/// The exact credential-free local Auto route recorded for a goal.
/// This path never picks or downloads a model and never reads the user's own
/// OpenCode configuration. A reviewed cloud successor may use the same route;
/// its authority remains the root decision and the durable handoff lineage.
pub fn frozen_auto_opencode_target(
    d: &Daemon,
    run: &Run,
    profile_id: String,
    model: String,
    endpoint: &str,
    sandbox: &str,
    approval: &str,
) -> Result<Target> {
    ensure_not_swarm(d, run)?;
    if !matches!(run.harness.as_str(), "claude" | "codex-app") {
        bail!("local goal recovery source is not a reviewed cloud harness");
    }
    let policy = frozen_auto_policy(d, run)?;
    if policy != (sandbox.to_string(), approval.to_string())
        || !matches!((sandbox, approval), ("read-only", "never") | ("workspace-write", "never")) {
        bail!("local goal recovery policy is not an exact supported Auto policy");
    }
    let harness = target_harness(d, run, "opencode", Some(&profile_id))?;
    if harness != "opencode" {
        bail!("frozen local OpenCode transport changed");
    }
    let profile = d.profile(&profile_id)?;
    let workspace = d.workspace(&run.workspace_id)?;
    crate::auto_opencode::auto_local_inline_config_with_policy(
        &profile,
        Path::new(&workspace.path),
        &model,
        endpoint,
        sandbox,
        approval,
    )?;
    if crate::auto_opencode::probe_local_endpoint(endpoint)
        != crate::auto_opencode::EndpointProbe::Reachable
    {
        bail!("frozen local OpenCode endpoint is unavailable");
    }
    let label = format!("{} · {model}", harness_name(&harness));
    Ok(Target {
        to: "local".into(),
        harness,
        profile_id: Some(profile_id),
        account: None,
        model: Some(model),
        effort: None,
        mode: Some(sandbox.into()),
        resume: None,
        difference: None,
        label,
    })
}

/// The account a target names, in the owner's words: its account, else its profile's name.
fn account_words(d: &Daemon, t: &Target) -> String {
    t.account.clone()
        .or_else(|| t.profile_id.as_deref().and_then(|p| d.profile(p).ok()).map(|p| p.name))
        .unwrap_or_else(|| t.label.clone())
}

/// A local model taking over by itself: only local models in the agent's own group (AC-322).
fn own_local_target(d: &Arc<Daemon>, run: &Run) -> Result<Target> {
    {
        let store = d.store.lock().unwrap();
        crate::account_groups::require_own_group(&store.conn, run, opencode_bridge::LOCAL_PROFILE)
            .map_err(|e| anyhow!("local models can't take over: {e}"))?;
    }
    local_target(d, run)
}

/// The local model that would take the work, or why none can.
pub fn local_target(d: &Arc<Daemon>, run: &Run) -> Result<Target> {
    // Local models are an account in a group (AC-325): a task goes local only while they and
    // their group are on; otherwise it waits, and says why.
    {
        let store = d.store.lock().unwrap();
        crate::account_groups::require_usable(&store.conn, opencode_bridge::LOCAL_PROFILE)
            .map_err(|e| anyhow!("local models can't take over: {e}"))?;
    }
    let settings = continuity::settings();
    let local_harness = settings.local_harness.as_str();
    let program_harness = if local_harness == "codex" { "codex-app" } else { opencode_bridge::HARNESS };
    let Some(program) = crate::adapters::resolve_program(program_harness) else {
        bail!("{} is not installed, so no local model can take over",
            if local_harness == "codex" { "Codex" } else { "OpenCode" });
    };
    // Ollama is started, or installed first, when the owner allowed that (AC-90).
    if continuity::settings().allow_ollama_install && !crate::local::ollama_status().running {
        crate::ollama_install::ensure_running(d)?;
    }
    let served = local_harness != "opencode" || opencode_bridge::server_available(
        &program,
        &Daemon::profile_env(&opencode_bridge::local_profile(d)?),
    );
    let picked = continuity::pick_value(d)?;
    if picked["ollama"]["running"] != true {
        bail!(
            "{}",
            picked["ollama"]["detail"]
                .as_str()
                .unwrap_or("Ollama is not running")
        );
    }
    let chosen = &picked["pick"]["chosen"];
    if chosen.is_null() {
        let why = picked["pick"]["rejected"]
            .as_array()
            .and_then(|r| r.first())
            .map(|r| {
                format!(
                    "{}: {}",
                    r["tag"].as_str().unwrap_or_default(),
                    r["reason"].as_str().unwrap_or_default()
                )
            });
        bail!("no local model is installed that is verified and fits the memory budget of {} GiB{}; downloads need a connection", sys::gib(picked["pick"]["budget"]["budget"].as_u64().unwrap_or(0)), why.map(|w| format!(" ({w})")).unwrap_or_default());
    }
    let tag = chosen["tag"].as_str().unwrap_or_default().to_string();
    if chosen["installed"] != true {
        if !continuity::settings().enabled {
            bail!("{tag} is not installed; Continuity is off, so it will not be downloaded automatically");
        }
        let started = crate::downloads::pull_for_pick(d, &run.id, &tag)?;
        if started["needs_confirmation"] == true {
            bail!(
                "{tag} is the fitting local model, but the first download still needs your confirmation"
            );
        }
        bail!("downloading {tag}; this work will continue locally when it is ready");
    }
    // A run of the daemon's own (Overseer's chat, a read-only watcher) reads only through the tools
    // it is given on every harness, never through a plan agent: it moves with no mode of its own
    // (carry_role), and only where those tools can be shown to the model.
    let own = d.own_read_only(&run.id) == Some(true);
    let local_program = if local_harness == "codex" { "codex-app" } else if served { opencode_bridge::HARNESS } else { "opencode" };
    if crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &run.id)
        && !crate::overseer::tool_offer::shows_tools(local_program)
    {
        let account = if local_harness == "codex" { continuity::local_codex_profile(d)?.name } else { opencode_bridge::local_profile(d)?.name };
        return Err(anyhow::Error::new(crate::overseer::tool_offer::ToolsNotShown(crate::overseer::tool_offer::waiting_words(&account))));
    }
    if local_harness == "opencode" && !served {
        // Without the server the local agent runs through `opencode run`, which cannot ask. That
        // is looser than any mode but Auto, so the move is offered with the difference stated.
        let asked = opencode_bridge::carried_mode(&run.harness, mode_of(d, run).as_deref());
        let difference = (asked != "auto" && !own).then(|| "this OpenCode has no server, so the local agent cannot ask before it edits or runs a command".to_string());
        return Ok(Target {
            to: "local".into(),
            harness: "opencode".into(),
            profile_id: Some(opencode_bridge::local_profile(d)?.id),
            account: None,
            model: None,
            effort: None,
            mode: Some("auto".into()),
            resume: None,
            difference,
            label: tag,
        });
    }
    if local_harness == "codex" {
        let source_mode = mode_of(d, run);
        // Codex OSS runs on the local profile's own app server, which asks as any Codex thread does.
        let (mode, carried_difference) = if own { (None, None) } else { carry_mode(&run.harness, source_mode.as_deref(), "codex-app") };
        let difference = carried_difference.map(|message| message.replacen("Codex", "Codex OSS", 1));
        return Ok(Target {
            to: "local".into(),
            harness: "codex-app".into(),
            profile_id: Some(continuity::local_codex_profile(d)?.id),
            account: None,
            model: None,
            effort: None,
            mode,
            resume: None,
            difference,
            label: tag,
        });
    }
    let (mode, difference) = if own {
        (None, None)
    } else {
        carry_mode(&run.harness, mode_of(d, run).as_deref(), opencode_bridge::HARNESS)
    };
    // The model itself is chosen when the run is launched, on fresh numbers and through the guard.
    Ok(Target {
        to: "local".into(),
        harness: opencode_bridge::HARNESS.into(),
        profile_id: Some(opencode_bridge::local_profile(d)?.id),
        account: None,
        model: None,
        effort: None,
        mode,
        resume: None,
        difference,
        label: tag,
    })
}

// ------------------------------------------------------------------ the handoff

/// The prompt a successor starts with, built from the daemon's own records and bounded so that
/// it fits the smallest context Overseer runs.
pub fn handoff_prompt(
    task_prompt: &str,
    repo: &str,
    worktree: &str,
    branch: Option<&str>,
    messages: &[String],
    files: &Value,
    pending: Option<&str>,
    why: &str,
) -> String {
    let mut out = format!(
        "You are continuing a task another agent started; {why}.\nTask: {}\n",
        clip(task_prompt.trim(), 4000)
    );
    out.push_str(&format!(
        "Repository {repo}, working tree {worktree}{}. Do not change branches.\n",
        branch.map(|b| format!(", branch {b}")).unwrap_or_default()
    ));
    if messages.is_empty() {
        out.push_str("The previous agent had not reported anything yet.\n");
    } else {
        out.push_str("Done so far (the previous agent's last messages, newest last):\n");
        for m in messages
            .iter()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            out.push_str(&format!("- {}\n", clip(&m.replace('\n', " "), 600)));
        }
    }
    let names: Vec<&str> = files["names"]
        .as_array()
        .map(|a| a.iter().filter_map(|n| n.as_str()).collect())
        .unwrap_or_default();
    if names.is_empty() {
        out.push_str("No file has been changed since the task started.\n");
    } else {
        let more = files["files"]
            .as_u64()
            .unwrap_or(0)
            .saturating_sub(names.len() as u64);
        out.push_str(&format!(
            "Files changed since the task started (+{} −{}): {}{}\n",
            files["added"],
            files["removed"],
            names.join(", "),
            if more > 0 {
                format!(" and {more} more")
            } else {
                String::new()
            }
        ));
    }
    if let Some(p) = pending
        .map(str::trim)
        .filter(|p| !p.is_empty() && *p != task_prompt.trim())
    {
        out.push_str(&format!(
            "The user's last message, not yet answered: {}\n",
            clip(p, 4000)
        ));
    }
    out.push_str("Continue from here. Check the files before editing; do not redo finished work.");
    out
}

fn announce(d: &Daemon, run: &Run, text: &str) {
    let _ = d.emit(
        Some(&run.task_id),
        Some(&run.id),
        "output",
        "daemon",
        "exact",
        json!({"role": "system", "text": text, "continuity": true}),
    );
}

fn structured_record(
    goal: &str,
    turns: &[Turn],
    messages: &[String],
    files: &Value,
    why: &str,
) -> Value {
    let corrections = turns
        .iter()
        .skip(1)
        .map(|turn| clip(turn.prompt.trim(), 4_000))
        .filter(|prompt| !prompt.is_empty())
        .take(16)
        .collect::<Vec<_>>();
    let progress_messages = messages
        .iter()
        .rev()
        .take(8)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|message| clip(&message.replace('\n', " "), 600))
        .collect::<Vec<_>>();
    let changed_files = files["names"]
        .as_array()
        .map(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .take(100)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    json!({
        "goal": clip(goal.trim(), 4_000),
        "corrections": corrections,
        "progress": {
            "messages": progress_messages,
            "files": changed_files,
            "added_lines": files["added"],
            "removed_lines": files["removed"]
        },
        "tests": [],
        "limitations": [why, "The prior native session and tool messages are not transferred."],
        "unresolved_actions": []
    })
}

/// Moves the work of `predecessor` to a successor run on `target`. The predecessor must have no
/// process running. On success the predecessor is `handed_off`; on failure it stays as it was.
pub fn handoff(d: &Arc<Daemon>, predecessor: &Run, target: &Target, reason: &str) -> Result<Run> {
    handoff_with_goal(d, predecessor, target, reason, None, None)
}

/// The owner's own "continue on another account" (or "switch back"): the one way work leaves an
/// account whose group is off (AC-315).
pub fn handoff_by_owner(d: &Arc<Daemon>, predecessor: &Run, target: &Target, reason: &str) -> Result<Run> {
    OWNER_MOVE.with(|owner| owner.set(true));
    let moved = handoff_with_goal(d, predecessor, target, reason, None, None);
    OWNER_MOVE.with(|owner| owner.set(false));
    moved
}

thread_local! {
    /// Set only for the length of `handoff_by_owner`.
    static OWNER_MOVE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// Set only for the length of `account_switch`.
    static ACCOUNT_SWITCH: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// A move that is an account switch, from an agent's account menu, its usage-limit card or
/// Overseer's proposal to continue on another account: it keeps the task's run
/// even when the account belongs to another agent. Continuity's provider moves (`run.handoff`, a
/// provider that can't be reached) still start a successor.
pub fn account_switch<R>(f: impl FnOnce() -> R) -> R {
    ACCOUNT_SWITCH.with(|s| s.set(true));
    let out = f();
    ACCOUNT_SWITCH.with(|s| s.set(false));
    out
}

fn handoff_with_id(
    d: &Arc<Daemon>,
    predecessor: &Run,
    target: &Target,
    reason: &str,
    successor_id: Option<&str>,
) -> Result<Run> {
    handoff_with_goal(d, predecessor, target, reason, None, successor_id)
}

/// A goal's exact failed turn is private handoff authority, never supplied by
/// a model or a client. The effect boundary checks it after taking the goal
/// queue gate and before admitting an account or spawning a successor.
pub(crate) fn goal_handoff(
    d: &Arc<Daemon>,
    predecessor: &Run,
    target: &Target,
    route_id: &str,
    endpoint: Option<&str>,
    pool_id: Option<&str>,
    revision: i64,
    failed_turn: &str,
) -> Result<Run> {
    handoff_with_goal(
        d,
        predecessor,
        target,
        "goal_recovery",
        Some((revision, failed_turn, route_id, endpoint, pool_id)),
        None,
    )
}

fn handoff_with_goal(
    d: &Arc<Daemon>,
    predecessor: &Run,
    target: &Target,
    reason: &str,
    goal_authority: Option<(i64, &str, &str, Option<&str>, Option<&str>)>,
    successor_id: Option<&str>,
) -> Result<Run> {
    if predecessor.harness == crate::pi::HARNESS || target.harness == crate::pi::HARNESS {
        bail!("Pi sessions start and stay on their individual local Ollama route");
    }
    // Every account switch, by the owner or by Overseer, is a line in the chat (AC-318).
    let by = switch_by(reason);
    if goal_authority.is_none() && successor_id.is_none() {
        if let Some(same) = switch_in_place(d, predecessor, target, reason, by)? {
            return Ok(same);
        }
    }
    let successor = handoff_checked(d, predecessor, target, reason, goal_authority, successor_id)?;
    // A move between a cloud account and a local model said its card when the successor started.
    if successor.created_ms >= now() - 60_000 && !one_thread(d, predecessor, &successor) {
        record_switch(d, predecessor, &successor, predecessor.profile_id.as_deref(), by)?;
    }
    Ok(successor)
}

/// Who or what moved the work, as the switch card says it (AC-318).
fn switch_by(reason: &str) -> &'static str {
    if reason == "user" || OWNER_MOVE.with(|owner| owner.get()) { "owner" }
    else if reason == "account_group_off" { "account_group_off" }
    else if reason.starts_with("quota_exhausted:") { "limit" }
    else if reason.starts_with("signed_out:") { "signed_out" }
    else if reason == "back_online" { "back" }
    else { "overseer" }
}

/// A move between a cloud account and a local model reads like an account switch: one thread, with only the Continuity card "Switched this agent to <harness> ·
/// <account>", no "Continued from" line and no handoff prompt in the chat. The daemon still starts
/// a successor run (the model changes); the chat and the side bar show the runs as one agent and
/// the Audit lists each run. Overseer's own conversation keeps its handoff words (AC-197).
pub fn one_thread(d: &Daemon, predecessor: &Run, successor: &Run) -> bool {
    (continuity::is_local(predecessor) || continuity::is_local(successor))
        && d.run_role(&predecessor.id) != "overseer" && d.run_role(&successor.id) != "overseer"
}

/// The card's why for a move to or from a local model.
fn thread_by(reason: &str, to_local: bool, offline: bool) -> &'static str {
    match switch_by(reason) {
        "owner" => "owner",
        "back" => "back",
        // A limit stays "limit": the account is not available until its reset (out_of_usage).
        "limit" => "limit",
        "signed_out" => "signed_out",
        _ if to_local && offline => "offline",
        _ if to_local => "unreachable",
        other => other,
    }
}

/// Harnesses whose turn on another account is the same run with a new session: the account is
/// only the credential folder the next launch uses, and the harness only the program it starts,
/// so a switch between them (another agent's account included) keeps the run. The Codex app server keeps a managed account
/// The Codex app server's thread is per account too: its next launch starts a new thread on the
/// new account with the policy that means the task's mode. An account Auto selected (its managed
/// handshake) and OpenCode's server session still move to a successor.
const SWITCH_IN_PLACE: [&str; 4] = ["codex", "codex-app", "claude", "gemini"];

/// An account switch inside one agent keeps the task's run, so the chat the owner looks at stays
/// where it is. The run takes the new account; its next launch
/// starts a new session there with the conversation so far ahead of the next message, in one model
/// call (no handoff turn of its own). The chat gets one line, from which account to which and why.
/// A turn left waiting (a usage limit, a wait for the connection) is sent again on the new account;
/// with nothing to send, nothing runs until the next message. `None` when the switch is not one it
/// can make in place: another agent, a local model, the Codex app server, Overseer's own
/// conversation, a goal's recovery, or an account selection Auto made. Those move to a successor.
fn switch_in_place(d: &Arc<Daemon>, run: &Run, target: &Target, reason: &str, by: &str) -> Result<Option<Run>> {
    let owner = by == "owner";
    let Some(to) = target.profile_id.as_deref() else { return Ok(None) };
    if !(owner || reason == "account_group_off" || reason.starts_with("quota_exhausted:") || reason.starts_with("signed_out:"))
        || target.to == "local" || target.resume.is_some() || run.parent_run_id.is_some()
        || !SWITCH_IN_PLACE.contains(&target.harness.as_str()) || !SWITCH_IN_PLACE.contains(&run.harness.as_str())
        || target.difference.is_some()
        || run.profile_id.as_deref() == Some(to) || run.profile_id.is_none()
    {
        return Ok(None);
    }
    let other_agent = target.harness != run.harness;
    // Another agent's account: an account switch (a lost account, a usage limit, the account menu
    // or the limit card), never Continuity's move off a provider that can't be reached.
    if other_agent && !(reason == "account_group_off" || reason.starts_with("quota_exhausted:") || reason.starts_with("signed_out:") || ACCOUNT_SWITCH.with(|s| s.get())) {
        return Ok(None);
    }
    {
        let store = d.store.lock().unwrap();
        if crate::account_groups::is_overseer_run(&store.conn, &run.id)
            || crate::account_selection::allowed_profiles(&store.conn, &run.task_id)?.is_some()
            || store.is_swarm_linked_run(&run.id)?
            // A run with an unfinished goal moves to a successor, which adopts the goal, its
            // count and its recovery (goals::adopt_successor_rows_in_tx).
            || crate::overseer::goals::unfinished(&store, &run.id)
        {
            return Ok(None);
        }
    }
    if target_harness(d, run, &target.harness, Some(to))? != target.harness {
        return Ok(None);
    }
    ensure_not_swarm(d, run)?;
    // Stop and a goal's queue see the same boundary as a move to a successor.
    let stop_gate = d.work_unit_gate(&format!("handoff-stop:{}", run.task_id));
    let _stop_guard = stop_gate.lock().unwrap();
    let run = d.run(&run.id)?;
    if ["starting", "running", "waiting_for_user"].contains(&run.status.as_str()) {
        bail!("the agent is still working; stop it before moving its work");
    }
    {
        let store = d.store.lock().unwrap();
        // The same checks as a move to a successor (AC-312, AC-314).
        if !(owner || reason == "account_group_off") {
            crate::account_groups::require_switch_allowed(&store.conn, to)?;
        }
        // A move nobody asked for stays in the agent's group (AC-322) and its ticked accounts.
        if !owner {
            crate::account_groups::require_own_group(&store.conn, &run, to)?;
            crate::account_groups::require_for_agent(&store.conn, &run.task_id, to)?;
        }
        crate::account_groups::require_usable(&store.conn, to)?;
        if owner {
            crate::account_groups::allow_for_agent(&store.conn, &run.task_id, to)?;
        }
        crate::account_selection::require_profile(&store.conn, &run.task_id, Some(to))?;
        crate::overseer::goals::require_handoff_ready(&store, &run.id)?;
    }
    let from = run.profile_id.clone();
    let words = |id: &str| crate::account_groups::words_for(&d.store.lock().unwrap().conn, id);
    let (from_words, to_words) = (from.as_deref().map(words).unwrap_or_default(), words(to));
    // What goes again on the new account: the turn a wait holds, or, for a limit or the owner's
    // move, the last turn when it did not finish. A message that is on its way (an account that
    // was turned off while the owner wrote) is sent by its caller, after the switch.
    let wait = wait_of(d, &run.id);
    let turns = d.store.lock().unwrap().turns(&run.id)?;
    let resend: Option<Turn> = match &wait {
        Some(w) => turns.iter().find(|t| t.id == w.turn_id).cloned(),
        None if reason != "account_group_off" => turns.last().filter(|t| t.status == "failed").cloned(),
        None => None,
    };
    let why = match by { "owner" => "you moved it", "account_group_off" => "its account was turned off", "limit" => "its account reached its usage limit",
        "signed_out" => "its account was signed out", _ => "Overseer moved it" };
    let context = crate::rewind::account_switch_context(d, &run, resend.as_ref().map(|t| t.id.as_str()), &from_words, &to_words, why)?;
    // Read before the store is locked below (it reads the store itself).
    let read_only = d.own_read_only(&run.id) == Some(true);
    {
        let store = d.store.lock().unwrap();
        let raw: Option<String> = store.conn.query_row("SELECT launch FROM runs WHERE id=?1", [&run.id], |r| r.get(0))?;
        let mut launch: Value = raw.as_deref().and_then(|v| serde_json::from_str(v).ok()).unwrap_or_else(|| json!({}));
        let generic = if launch.get("generic").is_some_and(Value::is_object) { &mut launch["generic"] } else { &mut launch };
        // The next launch starts a new session: the old one belongs to the other account.
        generic["rewind"] = match (&context, &resend) {
            (Some(context), None) => json!({"mode": "handoff", "context": context, "why": why}),
            _ => json!({"mode": "fresh"}),
        };
        if other_agent {
            // Another agent's account: the same mode in that harness's words (AC-328), and its own
            // model and effort, never the last harness's.
            if !generic["opts"].is_object() { generic["opts"] = json!({}); }
            {
                let opts = generic["opts"].as_object_mut().expect("opts is an object");
                // The app server takes its thread's policy, not a mode per turn.
                match &target.mode { Some(m) if target.harness != "codex-app" => { opts.insert("mode".into(), json!(m)); } _ => { opts.remove("mode"); } }
                match &target.effort { Some(e) => { opts.insert("effort".into(), json!(e)); } None => { opts.remove("effort"); } }
                opts.remove("model");
            }
            if target.harness == "codex-app" {
                let m = target.mode.as_deref().unwrap_or("auto");
                let (approval, sandbox) = crate::overseer::modes::codex_app_policy(m);
                generic["approval"] = json!(approval);
                generic["sandbox"] = json!(if read_only { "read-only" } else { sandbox });
            }
        }
        let tx = store.conn.unchecked_transaction()?;
        tx.execute("UPDATE runs SET profile_id=?2, native_id=NULL, launch=?3 WHERE id=?1", rusqlite::params![run.id, to, launch.to_string()])?;
        if other_agent {
            tx.execute("UPDATE runs SET harness=?2, harness_version=?3, model=?4, effort=?5, capabilities=?6 WHERE id=?1",
                rusqlite::params![run.id, target.harness, crate::adapters::resolve_program(&target.harness).and_then(|p| crate::adapters::version_of(&p)),
                    target.model, target.effort, crate::adapters::capabilities(&target.harness).to_string()])?;
        }
        if let (Some(context), Some(turn)) = (&context, &resend) {
            // A turn sent again keeps its record; the conversation so far goes beside it.
            let kept: Option<String> = tx.query_row("SELECT text FROM turn_prefaces WHERE turn_id=?1", [&turn.id], |r| r.get(0)).ok();
            let text = [context.clone(), kept.unwrap_or_default()].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n");
            tx.execute("INSERT OR REPLACE INTO turn_prefaces(turn_id, text) VALUES(?1, ?2)", rusqlite::params![turn.id, text])?;
        }
        if wait.is_some() {
            tx.execute("DELETE FROM continuity_waits WHERE run_id=?1", [&run.id])?;
        }
        tx.commit()?;
    }
    let moved = d.run(&run.id)?;
    record_switch(d, &run, &moved, from.as_deref(), by)?;
    if let Err(e) = continuity::release_unused_model(d, &run, "the agent moved off the local model") {
        crate::log(&format!("local: the model could not be unloaded: {e}"));
    }
    if let Some(turn) = resend {
        let opts = TurnOpts { retry_of: Some(turn.id.clone()), ..redirect_options(d, &moved, &turn)? };
        d.start_turn(&moved.id, &turn.prompt, false, &opts)?;
    }
    Ok(Some(d.run(&run.id)?))
}

fn handoff_checked(
    d: &Arc<Daemon>,
    predecessor: &Run,
    target: &Target,
    reason: &str,
    goal_authority: Option<(i64, &str, &str, Option<&str>, Option<&str>)>,
    successor_id: Option<&str>,
) -> Result<Run> {
    ensure_not_swarm(d, predecessor)?;
    if ["starting", "running", "waiting_for_user"].contains(&predecessor.status.as_str()) {
        bail!("the agent is still working; stop it before moving its work");
    }
    {
        let store = d.store.lock().unwrap();
        // An agent keeps its account (AC-315). The owner's own choice may move it to any usable
        // account that is on; Overseer (failover, Continuity, Auto) only with Continuity on
        // (AC-322); going local, only to local models in a group that is on (AC-325); returning
        // to its own account, while it is on. Overseer's own conversation follows Continuity onto any
        // account that is on and whose group is on; "Use:" never limits it (AC-321, AC-323).
        let owner = reason == "user" || OWNER_MOVE.with(|owner| owner.get());
        if !owner && target.to != "local" && chosen_local(&store.conn, predecessor) {
            bail!("This agent was started locally. Choose another account explicitly to move its work.");
        }
        let switching = target.profile_id.is_some() && target.profile_id != predecessor.profile_id;
        let overseer = crate::account_groups::is_overseer_run(&store.conn, &predecessor.id);
        if let Some(pid) = target.profile_id.as_deref() {
            if overseer {
                crate::account_groups::require_run_usable(&store.conn, &predecessor.id, pid)?;
            } else if target.to != "local" && !owner && reason != "back_online" && reason != "account_group_off" && switching {
                // Overseer's own move needs Continuity on; the owner's choice, a return to its own
                // account and a lost account's move (AC-314) need only the switches.
                crate::account_groups::require_switch_allowed(&store.conn, pid)?;
            }
            // A move nobody asked for stays in the agent's group (AC-322). Overseer's own
            // continue ("overseer") is checked where it knows whether the owner asked.
            if !overseer && !owner && switching && !matches!(reason, "overseer" | "back_online") {
                crate::account_groups::require_own_group(&store.conn, predecessor, pid)?;
            }
            // And the account it moves to must be usable (AC-312), and ticked for the agent; the
            // owner's own move ticks it.
            crate::account_groups::require_usable(&store.conn, pid)?;
            if !overseer && owner {
                crate::account_groups::allow_for_agent(&store.conn, &predecessor.task_id, pid)?;
            } else if !overseer {
                crate::account_groups::require_for_agent(&store.conn, &predecessor.task_id, pid)?;
            }
        }
    }
    if target.to != "local" {
        crate::account_selection::require_profile(
            &d.store.lock().unwrap().conn,
            &predecessor.task_id,
            target.profile_id.as_deref(),
        )?;
    }
    // Recompute transport at the effect boundary too: a caller's saved target
    // cannot bypass the selected-account handshake through legacy Codex exec.
    let mut effective = target.clone();
    effective.harness = if target.to == "local" {
        target.harness.clone()
    } else {
        target_harness(
            d,
            predecessor,
            &target.harness,
            target.profile_id.as_deref(),
        )?
    };
    if effective.harness != target.harness {
        effective.resume = None;
    }
    let target = &effective;
    use sha2::Digest;
    let recovery_route = goal_authority.map(|(_, _, route, _, _)| route);
    let recovery_endpoint = goal_authority.and_then(|(_, _, _, endpoint, _)| endpoint);
    let recovery_pool = goal_authority.and_then(|(_, _, _, _, pool)| pool);
    let request_hash = format!(
        "{:x}",
        sha2::Sha256::digest(serde_json::to_vec(&json!({
            "predecessor":predecessor.id,"task":predecessor.task_id,"harness":target.harness,
            "profile":target.profile_id,"model":target.model,"mode":target.mode,"resume":target.resume,
            "reason":reason,"recovery_route":recovery_route,"recovery_endpoint":recovery_endpoint,
            "recovery_pool":recovery_pool
        }))?)
    );
    // The exact durable request, not today's labels/defaults, owns its replay.
    let shared_prior: Option<String> = {
        use rusqlite::OptionalExtension;
        d.store
            .lock()
            .unwrap()
            .conn
            .query_row(
                "SELECT run_id FROM shared_booking_intents
            WHERE work_unit_id=?1 AND predecessor_run_id=?2 AND successor_task_id=?3",
                rusqlite::params![
                    format!("successor/{request_hash}"),
                    predecessor.id,
                    predecessor.task_id
                ],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
    };
    let local_prior = if recovery_pool.is_some() {
        local_successor_for_request(d, predecessor, &request_hash)?
    } else {
        None
    };
    let durable_prior = shared_prior.or(local_prior);
    if let Some(run) = durable_prior.as_ref() {
        let existing = d.run(&run)?;
        if existing.status != "queued"
            || existing.process_generation != 0
        {
            return Ok(existing);
        }
    }
    let app_thread = target.harness == "codex-app";
    // App-server accepts saved thread policy, not a per-turn permission mode.
    // Never widen read-only, and never add Auto scheduling/budget markers.
    let app_sandbox = if app_thread {
        Some(if d.own_read_only(&predecessor.id) == Some(true) {
            "read-only"
        } else {
            match target.mode.as_deref() {
                None | Some("workspace-write") => "workspace-write",
                Some("read-only") => "read-only",
                // Overseer's mode, kept on the app server as its thread policy (AC-328).
                Some(m @ ("auto" | "acceptEdits" | "manual" | "plan")) => crate::overseer::modes::codex_app_policy(m).1,
                _ => bail!("unsupported carried Codex sandbox"),
            }
        })
    } else {
        None
    };
    let app_approval = if app_thread {
        // Returning carries the original app thread's approval as well as its
        // sandbox. Goal recovery instead carries the exact reviewed Auto
        // policy from its cloud source, including read-only/never across a
        // harness boundary.
        let original = if reason == "back_online" {
            Some(
                d.run(
                    &predecessor_of(d, &predecessor.id)
                        .ok_or_else(|| anyhow!("return target has no predecessor"))?,
                )?,
            )
        } else {
            None
        };
        if reason == "goal_recovery" {
            let launch: Option<String> = d.store.lock().unwrap().conn.query_row(
                "SELECT launch FROM runs WHERE id=?1",
                [&predecessor.id],
                |row| row.get(0),
            )?;
            let launch: Value = launch
                .as_deref()
                .and_then(|value| serde_json::from_str(value).ok())
                .ok_or_else(|| anyhow!("source Auto approval policy is unavailable"))?;
            let generic = launch.get("generic").unwrap_or(&launch);
            match generic["approval"].as_str() {
                Some(value) if matches!(value, "on-request" | "never") => value.to_string(),
                _ => bail!("source Auto approval policy is unsupported"),
            }
        } else if let Some(m) = target.mode.as_deref().filter(|m| matches!(*m, "auto" | "acceptEdits" | "manual" | "plan")).filter(|_| reason != "back_online") {
            crate::overseer::modes::codex_app_policy(m).0.to_string()
        } else {
            app_approval_of(d, original.as_ref().unwrap_or(predecessor))?
        }
    } else {
        String::new()
    };
    let task = d.task(&predecessor.task_id)?;
    let ws = d.workspace(&predecessor.workspace_id)?;
    let turns = d.store.lock().unwrap().turns(&predecessor.id)?;
    // The words of the turn left unanswered, without the Mods text that turn started with: the
    // successor's own turn applies Mods once, the normal way, and the user's message is never
    // the Mods text (production: a long text mod filled the clipped message and the
    // user's words were cut off).
    let pending = turns
        .iter()
        .rev()
        .find(|t| t.status == "waiting" || t.status == "failed")
        .map(|t| crate::mods::delivery::sender_words(&d.store.lock().unwrap(), &t.id, &t.prompt))
        // A successor's first turn is the handoff envelope Overseer generated,
        // not a new user message. Do not nest that envelope again on a later
        // handoff; the original task and accumulated assistant output below
        // already carry the durable context forward.
        .filter(|prompt| !prompt.starts_with("You are continuing a task another agent started;"));
    // The previous agent's messages, through every predecessor of its own.
    let mut chain = vec![predecessor.id.clone()];
    while let Some(p) = predecessor_of(d, chain.last().unwrap()) {
        chain.push(p);
    }
    let mut messages: Vec<(i64, String)> = Vec::new();
    for id in &chain {
        for e in d.store.lock().unwrap().events_after(0, Some(id), 5000)? {
            if e.kind == "output" && e.payload["role"] == "assistant" {
                messages.push((
                    e.seq,
                    e.payload["text"].as_str().unwrap_or_default().to_string(),
                ));
            }
        }
    }
    messages.sort_by_key(|(seq, _)| *seq);
    let messages: Vec<String> = messages.into_iter().map(|(_, m)| m).collect();
    let files = d
        .workspace_changes(&ws.id)
        .unwrap_or(json!({"files": 0, "names": []}));
    let quota_provider = reason.strip_prefix("quota_exhausted:").map(provider_name);
    let why = match quota_provider.as_deref() {
        Some(provider) => format!("{provider} reached its usage limit"),
        None => match reason {
            "back_online" => "a cloud account is available again, so Overseer moved the work back from the local model".to_string(),
            "user" => "the user moved the work here".to_string(),
            "overseer" | "goal_recovery" => "the previous agent stopped (a usage limit, a sign-in or a failure) and Overseer moved the work here".to_string(),
            "account_group_off" => "the previous account was turned off and Overseer moved the work here".to_string(),
            r if r.starts_with("signed_out:") => "the previous account was signed out and Overseer moved the work here".to_string(),
            _ => "its model became unreachable".to_string(),
        },
    };
    let repo = Path::new(&task.repo_root)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    // Overseer's own chat is not an agent's task (AC-197): on the new account it sends the owner's
    // unanswered words the way a typed message is sent (`send_owner_words`), never the agent
    // hand-off prompt with the state captured when the chat began (production).
    let overseer_words = if crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &predecessor.id) {
        Some(d.overseer_unanswered_words(pending.as_deref())?)
    } else {
        None
    };
    let prompt = handoff_prompt(
        &task.prompt,
        &repo,
        &ws.path,
        ws.branch.as_deref(),
        &messages,
        &files,
        pending.as_deref(),
        &why,
    );
    let record = structured_record(&task.prompt, &turns, &messages, &files, &why);
    let successor = Run {
        id: successor_id
            .or(durable_prior.as_deref())
            .map(str::to_string)
            .unwrap_or_else(|| format!("r-{}", &uuid::Uuid::new_v4().simple().to_string()[..12])),
        task_id: predecessor.task_id.clone(),
        parent_run_id: None,
        harness: target.harness.clone(),
        harness_version: crate::adapters::resolve_program(&target.harness)
            .and_then(|p| crate::adapters::version_of(&p)),
        profile_id: target.profile_id.clone(),
        model: target.model.clone(),
        effort: target.effort.clone(),
        workspace_id: predecessor.workspace_id.clone(),
        native_id: target.resume.clone(),
        status: "queued".into(),
        exit_reason: None,
        created_ms: now(),
        ended_ms: None,
        title: predecessor.title.clone(),
        relation_source: Some(format!("handoff from {} ({reason})", predecessor.id)),
        relation_confidence: Some("exact (made by Overseer)".into()),
        capabilities: crate::adapters::capabilities(&target.harness),
        process_generation: 0,
        attention: None,
    };
    // Admission and launch share Stop's stable task boundary. Lock order is
    // Stop -> goal queue -> workspace -> Store; release workspace before start_turn.
    let stop_gate = d.work_unit_gate(&format!("handoff-stop:{}", predecessor.task_id));
    let _stop_guard = stop_gate.lock().unwrap();
    // Goal ticks can briefly release Store while taking a worktree snapshot.
    // Hold their source gate through the adoption transaction so an old tick
    // cannot write its predecessor row back after it has moved.
    let goal_gate = d.work_unit_gate(&format!("queue:{}", predecessor.id));
    let goal_guard = goal_gate.lock().unwrap();
    // A rival may have committed after our first replay lookup.
    let replay: Option<String> = {
        use rusqlite::OptionalExtension;
        d.store
            .lock()
            .unwrap()
            .conn
            .query_row(
                "SELECT run_id FROM shared_booking_intents
            WHERE work_unit_id=?1 AND predecessor_run_id=?2 AND successor_task_id=?3",
                rusqlite::params![
                    format!("successor/{request_hash}"),
                    predecessor.id,
                    predecessor.task_id
                ],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
    };
    let replay = replay
        .or_else(|| local_successor_for_request(d, predecessor, &request_hash).ok().flatten())
        .or_else(|| {
        d.run(&successor.id)
            .ok()
            .filter(|run| is_reserved_unlaunched_successor(d, &run.id))
            .map(|run| run.id)
    });
    let replaying = if let Some(run_id) = replay {
        let existing = d.run(&run_id)?;
        if existing.id != successor.id
            || existing.task_id != successor.task_id
            || existing.workspace_id != successor.workspace_id
            || existing.harness != successor.harness
            || existing.profile_id != successor.profile_id
            || existing.model != successor.model
        {
            bail!("reserved Continuity successor no longer matches its recovery decision");
        }
        if existing.status == "queued" && existing.process_generation == 0 {
            true
        } else {
            return Ok(existing);
        }
    } else {
        false
    };
    if reason == "goal_recovery" {
        if replaying {
            let (revision, turn, route, endpoint, pool) =
                goal_authority.ok_or_else(|| anyhow!("goal recovery authority missing"))?;
            crate::overseer::goals::require_replayed_recovery_ready(
                &d.store.lock().unwrap(),
                &predecessor.id,
                &target.harness,
                route,
                target.profile_id.as_deref(),
                target.model.as_deref(),
                endpoint,
                pool,
                revision,
                turn,
            )?;
        } else {
            let (revision, turn, route, endpoint, pool) =
                goal_authority.ok_or_else(|| anyhow!("goal recovery authority missing"))?;
            d.require_goal_recovery_handoff(
                predecessor,
                target.profile_id.as_deref(),
                target.model.as_deref(),
                &target.harness,
                route,
                endpoint,
                pool,
                revision,
                turn,
            )?;
        }
    }
    crate::overseer::goals::require_handoff_ready(&d.store.lock().unwrap(), &predecessor.id)?;
    let workspace_gate = d.workspace_gate(&predecessor.workspace_id);
    let workspace_guard = workspace_gate.lock().unwrap();
    let prior_workspace_owner = d.workspace(&ws.id)?.owner_run_id;
    let booked = crate::successor_admission::applies(d, predecessor, &successor)?;
    let local_pool = recovery_pool.filter(|pool|
        target.harness == "opencode" && pool.starts_with("local-endpoint/"));
    let launch = if replaying && local_pool.is_some() {
        let encoded: Option<String> = d.store.lock().unwrap().conn.query_row(
            "SELECT launch FROM runs WHERE id=?1", [&successor.id], |row| row.get(0),
        )?;
        encoded.as_deref().and_then(|value| serde_json::from_str(value).ok())
            .ok_or_else(|| anyhow!("reserved local successor launch receipt is unavailable"))?
    } else if let (Some(endpoint), Some(_)) = (recovery_endpoint, local_pool) {
        let execution_budget_ms: i64 = d.store.lock().unwrap().conn.query_row(
            "WITH RECURSIVE lineage(id) AS (
               SELECT ?2 UNION
               SELECT h.predecessor FROM continuity_handoffs h JOIN lineage l ON h.successor=l.id
             )
             SELECT json_extract(e.payload,'$.selection_input.work.execution_budget_ms')
             FROM lineage l JOIN auto_root_intents i ON i.run_id=l.id AND i.task_id=?1
             JOIN events e ON e.seq=i.decision_event_seq LIMIT 1",
            rusqlite::params![predecessor.task_id, predecessor.id],
            |row| row.get(0),
        )?;
        if !(1_000..=1_800_000).contains(&execution_budget_ms) {
            bail!("frozen local successor execution budget is unavailable");
        }
        let (sandbox, approval) = frozen_auto_policy(d, predecessor)?;
        if !matches!((sandbox.as_str(), approval.as_str()),
            ("read-only", "never") | ("workspace-write", "never")) {
            bail!("frozen local successor policy is unsupported");
        }
        json!({"generic":{"successor_hash":request_hash,"source_run_id":predecessor.id,
            "handoff_record":record,
            "sandbox":sandbox,"approval":approval,"extra_args":[],"required_tools":[],
            "auto_selected":true,"auto_local_endpoint":endpoint,
            "execution_budget_ms":execution_budget_ms,"opts":{"mode":null}}})
    } else {
        let extra_args = if target.to == "local" && target.harness == "codex-app" {
            json!(["--oss", "--local-provider", "ollama"])
        } else {
            json!([])
        };
        json!({"successor_hash":request_hash,"source_run_id":predecessor.id,
            "handoff_record":record,
            "sandbox":app_sandbox,"approval":app_approval,"extra_args":extra_args,"opts":{"mode":target.mode}})
    };
    let prior_occupancy = if !replaying && (booked || local_pool.is_some()) {
        Some(crate::successor_admission::OccupancyRollback::capture(
            &d.store.lock().unwrap(),
            predecessor,
        )?)
    } else {
        None
    };
    let moved = if replaying {
        Some(Vec::new())
    } else if booked {
        Some(crate::successor_admission::insert(
            &d.store.lock().unwrap(),
            predecessor,
            &successor,
            &request_hash,
            &launch,
            true,
        )?)
    } else if let Some(pool) = local_pool {
        Some(crate::successor_admission::insert_local(
            &d.store.lock().unwrap(),
            predecessor,
            &successor,
            recovery_route.unwrap_or_default(),
            pool,
            &launch,
        )?)
    } else {
        d.store.lock().unwrap().insert_run(&successor)?;
        None
    };
    // Fixture-only crash boundary: proves a persisted reserved successor is
    // reused when the daemon dies between admission and its first model turn.
    if !replaying {
        if let Some(path) = crate::test_hooks::var_os("OVERSEER_TEST_HANDOFF_AFTER_INSERT_GATE") {
            let path = std::path::PathBuf::from(path);
            let _ = std::fs::write(path.with_extension("entered"), "entered");
            while !path.exists() {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    }
    let preparation = (|| -> Result<_> {
        let own_mode = d.carry_role(&predecessor.id, &successor, &target.harness)?;
        if local_pool.is_some() {
            d.adopt_successor(&predecessor.id, &successor.id)?;
        } else if let Some(moved) = moved {
            d.publish_successor_adoption(&predecessor.id, &successor.id, moved)?;
        } else {
            d.adopt_successor(&predecessor.id, &successor.id)?;
        }
        Ok(own_mode)
    })();
    drop(workspace_guard);
    drop(goal_guard);
    // A policy write after adoption shares launch's rollback. Storage failure
    // cannot leave the queue/holds/workspace pointing at an unstarted successor.
    let launch_result = (|| -> Result<()> {
        let mode = preparation?.unwrap_or_else(|| target.mode.clone());
        let opts = TurnOpts {
            mode: mode.filter(|_| target.harness != "opencode" && !app_thread),
            handoff: true,
            overseer_cause: d.overseer_moved_cause(&predecessor.id),
            ..Default::default()
        };
        if target.to == "local" && target.harness == "codex-app" {
            let store = d.store.lock().unwrap();
            let current: Option<String> = store.conn.query_row(
                "SELECT launch FROM runs WHERE id=?1",
                [&successor.id],
                |row| row.get(0),
            )?;
            let mut current: Value = current
                .as_deref()
                .and_then(|value| serde_json::from_str(value).ok())
                .unwrap_or_else(|| json!({}));
            let generic = if current.get("generic").is_some() {
                &mut current["generic"]
            } else {
                &mut current
            };
            generic["extra_args"] = json!(["--oss", "--local-provider", "ollama"]);
            store.conn.execute(
                "UPDATE runs SET launch=?2 WHERE id=?1",
                rusqlite::params![successor.id, current.to_string()],
            )?;
        }
        if let Some(sandbox) = app_sandbox {
            let store = d.store.lock().unwrap();
            let launch: Option<String> = store.conn.query_row(
                "SELECT launch FROM runs WHERE id=?1",
                [&successor.id],
                |row| row.get(0),
            )?;
            let mut launch: Value = launch
                .as_deref()
                .and_then(|v| serde_json::from_str(v).ok())
                .unwrap_or_else(|| json!({}));
            let generic = if launch.get("generic").is_some() {
                &mut launch["generic"]
            } else {
                &mut launch
            };
            generic["sandbox"] = json!(sandbox);
            generic["approval"] = json!(app_approval);
            generic["opts"]["mode"] = Value::Null;
            store.conn.execute(
                "UPDATE runs SET launch=?2 WHERE id=?1",
                rusqlite::params![successor.id, launch.to_string()],
            )?;
        }
        match &overseer_words {
            Some(words) => { d.send_owner_words(&d.overseer_session()?, &successor.id, words, target.resume.is_some(), &opts)?; }
            None => { d.start_turn(&successor.id, &prompt, target.resume.is_some(), &opts)?; }
        }
        // A move between a cloud account and a local model: the switch card, in the successor's
        // first turn above its reply, the way an account switch's turn sent again shows it.
        if one_thread(d, predecessor, &successor) {
            let offline = continuity::status().is_some_and(|s| s.state == Conn::Offline);
            let by = thread_by(reason, target.to == "local", offline);
            if let Err(e) = record_switch(d, predecessor, &d.run(&successor.id)?, predecessor.profile_id.as_deref(), by) {
                crate::log(&format!("continuity: the switch card could not be said: {e:#}"));
            }
        }
        Ok(())
    })();
    if let Err(e) = launch_result {
        if (booked || local_pool.is_some())
            && d.store
                .lock()
                .unwrap()
                .run_process(&successor.id)?
                .is_some()
        {
            // A recorded supervisor after an error is not proof it never ran.
            // Keep adoption/booking for reconciliation; never resend on replay.
            d.spawn_tail(&successor.id);
            return Err(e);
        }
        let current = d.run(&successor.id)?;
        if ACTIVE.contains(&current.status.as_str()) {
            d.mark_ended(&current, "failed", &format!("not launched: {e}"))?;
        }
        // What moved goes back to the run that holds the work.
        d.uncarry_role(&successor.id, &predecessor.id)?;
        let rollback_gate = d.work_unit_gate(&format!("queue:{}", successor.id));
        let _rollback_guard = rollback_gate.lock().unwrap();
        d.adopt_successor(&successor.id, &predecessor.id)?;
        // The worktree goes back to the run that holds the work.
        {
            let store = d.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            store.set_workspace_owner(&ws.id, prior_workspace_owner.as_deref())?;
            if let Some(prior) = prior_occupancy {
                prior.restore(&store, predecessor)?;
            }
            tx.commit()?;
        }
        return Err(e);
    }
    let successor = d.run(&successor.id)?;
    let at = now();
    let lost = wait_of(d, &predecessor.id)
        .map(|w| w.started_ms)
        .unwrap_or(at);
    {
        let store = d.store.lock().unwrap();
        store.update_run_status(
            &predecessor.id,
            HANDED_OFF,
            Some(&format!("handed off to {} ({reason})", successor.id)),
            Some(at),
        )?;
        store.set_run_attention(&predecessor.id, None)?;
        store.finish_open_turns(&predecessor.id, HANDED_OFF, at)?;
        store.conn.execute("UPDATE turns SET status=?2, ended_ms=COALESCE(ended_ms, ?3) WHERE run_id=?1 AND status='waiting'", rusqlite::params![predecessor.id, HANDED_OFF, at])?;
        store.conn.execute(
            "DELETE FROM continuity_waits WHERE run_id=?1",
            [&predecessor.id],
        )?;
        store.conn.execute("INSERT INTO continuity_handoffs(predecessor, successor, reason, at_ms) VALUES(?1,?2,?3,?4)", rusqlite::params![predecessor.id, successor.id, reason, at])?;
        // Overseer moved the work to a local model: the steady wait before it goes back (doubled
        // when it is back here within an hour of leaving, AC-93).
        if target.to == "local" && reason != "user" {
            crate::way_back::went_local(&store.conn, &predecessor.task_id, crate::way_back::clock())?;
        }
    }
    let status = continuity::status();
    let said = if let Some(provider) = quota_provider.as_deref() {
        if target.to == "local" {
            format!("Transitioning to **{}** (local, Ollama) because {provider} reached its usage limit and no allowed account is available. This is the same task and files.", target.label)
        } else {
            format!("{provider} reached its usage limit; continuing with **{}**{} because it is the best working option.", target.label, target.account.as_ref().map(|a| format!(" (account \"{a}\")")).unwrap_or_default())
        }
    } else {
        match (target.to.as_str(), reason) {
            (_, "back_online") => format!("Switched this agent to **{}**{}.", target.label, target.account.as_ref().map(|a| format!(" · {a}")).unwrap_or_default()),
            (_, "overseer") => format!("Continuing with **{}**, as Overseer proposed. This is the same task and files.", target.label),
            // A move for an account that can't be used now (AC-314) is not about the connection:
            // it says why it moved (review: it read "unreachable").
            (_, "account_group_off") => format!("Its account can't be used now (it, or its group, was turned off); continuing with **{}**{}. This is the same task and files.", target.label, target.account.as_ref().map(|a| format!(" (account \"{a}\")")).unwrap_or_default()),
            (_, "goal_recovery") => format!("Continuing the goal with **{}** after an account usage limit. This is the same task and files.", target.label),
            ("local", "user") => format!("Moving to **{}** (local, Ollama) as you asked. This is the same task and files.", target.label),
            ("local", _) if status.as_ref().is_some_and(|s| s.state == Conn::Offline) => format!("Transitioning to **{}** (local, Ollama) because you've disconnected. This is the same task and files.", target.label),
            ("local", _) => format!("Transitioning to **{}** (local, Ollama) because no provider can be reached. This is the same task and files.", target.label),
            _ => format!("{} is unreachable; continuing with **{}**{} because it is the best working option.", provider_name(provider_for_run(predecessor)), target.label, target.account.as_ref().map(|a| format!(" (account \"{a}\")")).unwrap_or_default()),
        }
    };
    let opened = match quota_provider.as_deref() {
        Some(provider) => format!(
            "Continued from \"{}\" after {provider} reached its usage limit.",
            clip(&predecessor.title, 60)
        ),
        None => match reason {
            "user" | "overseer" | "goal_recovery" => {
                format!("Continued from \"{}\".", clip(&predecessor.title, 60))
            }
            "account_group_off" => format!("Continued from \"{}\": its account can't be used now.", clip(&predecessor.title, 60)),
            _ => format!(
                "Continued from \"{}\" after the connection was lost at {}.",
                clip(&predecessor.title, 60),
                clock(lost)
            ),
        },
    };
    let thread = one_thread(d, predecessor, &successor);
    let detail = json!({"predecessor": predecessor.id, "successor": successor.id,
        "reason": reason, "target": target, "at_ms": at, "one_thread": thread,
        "pending_message": pending.is_some(), "record": record,
        "connection": status.as_ref().map(|s| json!({"state": s.state, "reason": s.reason}))});
    d.emit(
        Some(&predecessor.task_id),
        Some(&predecessor.id),
        "handoff",
        "daemon",
        "exact",
        detail.clone(),
    )?;
    d.emit(Some(&predecessor.task_id), Some(&predecessor.id), "status", "daemon", "exact", json!({"status": HANDED_OFF, "reason": format!("handed off to {} ({reason})", successor.id), "successor": successor.id}))?;
    if let Err(e) = continuity::release_unused_model(d, predecessor, "the agent moved off the local model") {
        crate::log(&format!("local: the model could not be unloaded: {e}"));
    }
    // One thread: the switch card says it, nothing else.
    if !thread {
        announce(d, predecessor, &said);
    }
    // Overseer's own conversation is not an agent's chat: it says the move there too (AC-197).
    if d.run_role(&successor.id) == "overseer" {
        if let Err(e) = d.overseer_handed_off(predecessor, &successor.id, reason, &said, &target.to, &target.label) {
            crate::log(&format!("overseer: the handoff could not be said in the conversation: {e}"));
        }
    }
    d.emit(
        Some(&successor.task_id),
        Some(&successor.id),
        "handoff",
        "daemon",
        "exact",
        detail,
    )?;
    if !thread {
        announce(d, &successor, &opened);
    }
    Ok(successor)
}

fn reserved_successor(d: &Daemon, predecessor: &str) -> Option<String> {
    d.store
        .lock()
        .unwrap()
        .conn
        .query_row(
            "SELECT successor FROM continuity_recoveries WHERE predecessor=?1",
            [predecessor],
            |row| row.get(0),
        )
        .ok()
        .flatten()
}

/// The run row and its launch receipt are committed with local admission. They
/// are the durable request-to-successor mapping used when a daemon restart lands
/// between that commit and the first local model turn.
fn local_successor_for_request(
    d: &Daemon,
    predecessor: &Run,
    request_hash: &str,
) -> Result<Option<String>> {
    let store = d.store.lock().unwrap();
    let mut stmt = store.conn.prepare(
        "SELECT id,launch FROM runs
         WHERE task_id=?1 AND harness='opencode' AND launch IS NOT NULL
         ORDER BY created_ms DESC LIMIT 8",
    )?;
    let rows = stmt
        .query_map([&predecessor.task_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut found = None;
    for (id, encoded) in rows {
        let Ok(launch) = serde_json::from_str::<Value>(&encoded) else {
            continue;
        };
        let generic = launch.get("generic").unwrap_or(&launch);
        if generic["successor_hash"].as_str() == Some(request_hash)
            && generic["source_run_id"].as_str() == Some(predecessor.id.as_str())
        {
            if found.replace(id).is_some() {
                bail!("ambiguous local successor admission receipt");
            }
        }
    }
    Ok(found)
}

pub(crate) fn is_reserved_unlaunched_successor(d: &Daemon, successor: &str) -> bool {
    let store = d.store.lock().unwrap();
    let continuity = store.conn.prepare(
            "SELECT 1 FROM continuity_recoveries r
             WHERE r.successor=?1 AND NOT EXISTS(
               SELECT 1 FROM continuity_handoffs h
               WHERE h.predecessor=r.predecessor AND h.successor=r.successor)",
        )
        .and_then(|mut stmt| stmt.exists([successor]))
        .unwrap_or(false);
    if continuity {
        return true;
    }
    let launch: Option<String> = store.conn.query_row(
        "SELECT launch FROM runs WHERE id=?1 AND harness='opencode' AND status='queued' AND process_generation=0",
        [successor], |row| row.get(0),
    ).ok().flatten();
    let source = launch
        .as_deref()
        .and_then(|encoded| serde_json::from_str::<Value>(encoded).ok())
        .and_then(|launch| launch.get("generic").cloned().unwrap_or(launch)
            .get("source_run_id").and_then(Value::as_str).map(str::to_string));
    source.is_some_and(|source|
        crate::overseer::goals::recovery_pending(&store, &source))
}

pub fn predecessor_of(d: &Daemon, run: &str) -> Option<String> {
    d.store.lock().unwrap().conn.query_row("SELECT predecessor FROM continuity_handoffs WHERE successor=?1 ORDER BY id DESC LIMIT 1", [run], |r| r.get(0)).ok()
}

pub fn successor_of(d: &Daemon, run: &str) -> Option<String> {
    d.store.lock().unwrap().conn.query_row("SELECT successor FROM continuity_handoffs WHERE predecessor=?1 ORDER BY id DESC LIMIT 1", [run], |r| r.get(0)).ok()
}

pub fn handoffs(d: &Daemon) -> Value {
    let store = d.store.lock().unwrap();
    // `one_thread`: a move between a cloud account and a local model, which the chat and the side
    // bar show as one agent (`one_thread`; continuity::is_local in SQL).
    let local = |r: &str| format!("({r}.harness='{h}' OR ({r}.harness='opencode' AND {r}.profile_id='{p}') OR ({r}.harness='codex' AND {r}.profile_id='{c}'))",
        h = opencode_bridge::HARNESS, p = opencode_bridge::LOCAL_PROFILE, c = continuity::LOCAL_CODEX_PROFILE);
    let sql = format!("SELECT h.predecessor, h.successor, h.reason, h.at_ms, h.stay, h.offered_ms, COALESCE({} OR {}, 0) FROM continuity_handoffs h
        LEFT JOIN runs p ON p.id=h.predecessor LEFT JOIN runs s ON s.id=h.successor ORDER BY h.id", local("p"), local("s"));
    let Ok(mut stmt) = store.conn.prepare(&sql) else { return json!([]) };
    let rows = stmt.query_map([], |r| Ok(json!({"predecessor": r.get::<_, String>(0)?, "successor": r.get::<_, String>(1)?, "reason": r.get::<_, String>(2)?, "at_ms": r.get::<_, i64>(3)?, "stay": r.get::<_, i64>(4)? != 0, "offered_ms": r.get::<_, Option<i64>>(5)?, "one_thread": r.get::<_, i64>(6)? != 0})));
    json!(rows
        .map(|r| r.flatten().collect::<Vec<_>>())
        .unwrap_or_default())
}

// ------------------------------------------------------------------ the scheduler

fn reachable(status: &Status, provider: &str) -> bool {
    status.state != Conn::Offline
        && status.system.state != crate::net::SystemNet::NoNetwork
        && status
            .providers
            .get(provider)
            .is_none_or(|h| h.reachable != Some(false))
}

/// Offline redirects have no previous launch to inherit. Keep their settings on this harness only.
fn redirect_options(d: &Daemon, run: &Run, turn: &Turn) -> Result<TurnOpts> {
    use rusqlite::OptionalExtension;
    let store = d.store.lock().unwrap();
    let raw: Option<String> = store.conn.query_row(
        "SELECT json_extract(detail,'$.options') FROM turn_sources
         WHERE turn_id=?1 AND json_extract(detail,'$.redirect_harness')=?2 AND json_type(detail,'$.options')='object'",
        rusqlite::params![turn.id, run.harness],
        |row| row.get(0),
    ).optional()?;
    match raw {
        Some(options) => TurnOpts::from_message(&serde_json::from_str(&options)?),
        None => Ok(TurnOpts::default()),
    }
}

fn retry(d: &Arc<Daemon>, run: &Run, wait: &Wait) -> Result<()> {
    crate::account_selection::require_run(&d.store.lock().unwrap().conn, &run.id, false)?;
    let turn: Turn = d
        .store
        .lock()
        .unwrap()
        .turns(&run.id)?
        .into_iter()
        .find(|t| t.id == wait.turn_id)
        .ok_or_else(|| anyhow!("the waiting turn is gone"))?;
    d.emit(Some(&run.task_id), Some(&run.id), "retry", "daemon", "exact", json!({"attempt": wait.attempts + 1, "sending": true, "after_ms": now() - wait.started_ms, "turn": turn.id}))?;
    let opts = TurnOpts {
        retry_of: Some(turn.id.clone()),
        overseer_cause: d.overseer_retry_cause(&run.id, &turn.id),
        ..redirect_options(d, run, &turn)?
    };
    // The harness's own resume continues the session when one was reported; otherwise the turn starts it.
    d.start_turn(&run.id, &turn.prompt, run.native_id.is_some(), &opts)?;
    Ok(())
}

fn wait_more(
    d: &Daemon,
    run: &Run,
    wait: &Wait,
    note: Option<String>,
    offers: Vec<Value>,
) -> Result<()> {
    let settings = continuity::settings();
    let attempts = wait.attempts + 1;
    let mut delay = backoff(
        attempts,
        settings.retry_cap_seconds,
        jitter(&run.id, attempts),
    );
    // A usage limit is looked at again no later than its reset, when its turn goes again.
    if wait.kind == "quota" {
        if let Some(at) = d.limit_reset_of(&run.id).0.filter(|at| *at > now()) {
            delay = delay.min(at - now());
        }
    }
    d.store.lock().unwrap().conn.execute("UPDATE continuity_waits SET attempts=?2, next_ms=?3, note=?4, scheduled_ms=?5 WHERE run_id=?1", rusqlite::params![run.id, attempts, now() + delay, note, now()])?;
    d.emit(Some(&run.task_id), Some(&run.id), "retry", "daemon", "exact", json!({"attempt": attempts, "sending": false, "next_in_ms": delay, "waiting_ms": now() - wait.started_ms, "gives_up_after_hours": settings.retry_for_hours, "kind": wait.kind, "provider": wait.provider, "reason": wait.reason, "note": note, "offers": offers, "continuity": settings.enabled,
        "limit": if wait.kind == "quota" { quota_card(d, &run.id) } else { Value::Null }}))?;
    Ok(())
}

fn give_up(d: &Daemon, run: &Run, wait: &Wait) -> Result<()> {
    let hours = continuity::settings().retry_for_hours;
    let reason = if wait.kind == "memory" {
        format!("memory pressure stayed critical for {hours} hours")
    } else if wait.kind == "quota" {
        format!("no allowed account or local model could continue for {hours} hours")
    } else if wait.kind == "environment" {
        let detail = wait.reason.strip_prefix("required tool unavailable: ")
            .or_else(|| wait.reason.strip_prefix("required tool verification unavailable: "))
            .unwrap_or(&wait.reason);
        format!("required tool stayed unavailable for {hours} hours: {detail}")
    } else {
        format!("no connection for {hours} hours")
    };
    d.store.lock().unwrap().conn.execute(
        "UPDATE continuity_waits SET note='expired', next_ms=?2 WHERE run_id=?1",
        rusqlite::params![run.id, i64::MAX],
    )?;
    if wait.kind == "quota" {
        crate::limit_capture::log_decision(&run.id, "gave_up", Value::Null, &reason, None);
    }
    d.mark_blocked(run, &reason)?;
    let actions = match wait.kind.as_str() {
        "quota" => json!(["accounts", "local_models", "retry_now"]),
        "memory" | "environment" => json!(["retry_now"]),
        _ => json!(["retry_now", "use_local"]),
    };
    let attention = json!({"kind": wait.kind, "reason": reason, "message_kept": true, "turn": wait.turn_id, "actions": actions});
    d.store
        .lock()
        .unwrap()
        .set_run_attention(&run.id, Some(&attention))?;
    d.emit(
        Some(&run.task_id),
        Some(&run.id),
        "attention",
        "daemon",
        "exact",
        attention,
    )?;
    Ok(())
}

/// What the agent's one limit card shows for a usage limit Continuity holds:
/// the choices, when the limit resets and when Overseer sends the turn again. In the wait's own
/// events too, since not every chat reads Continuity's inventory.
fn quota_card(d: &Daemon, run_id: &str) -> Value {
    d.run(run_id).ok().map(|run| {
        let (at, text) = d.limit_reset_of(&run.id);
        json!({"choices": d.limit_choices(&run), "resets_at_ms": at, "resets_text": text, "retry_at_ms": at})
    }).unwrap_or(Value::Null)
}

/// The runs that wait, with what the last look found, for the user interface.
pub fn waiting(d: &Daemon) -> Vec<Value> {
    let hours = continuity::settings().retry_for_hours as i64;
    waits(d)
        .into_iter()
        .map(|w| {
            let offers = d.store.lock().unwrap().events_after(0, Some(&w.run_id), 5000).ok().and_then(|ev| ev.into_iter().rev().find(|e| e.kind == "retry" && e.payload["offers"].is_array()).map(|e| e.payload["offers"].clone())).unwrap_or(json!([]));
            let terminal_reason = (w.note.as_deref() == Some("expired"))
                .then(|| d.run(&w.run_id).ok().and_then(|run| run.attention)
                    .and_then(|attention| attention["reason"].as_str().map(str::to_string)))
                .flatten();
            // A usage limit's wait is drawn as the agent's one limit card: its
            // choices and when the limit resets come with it.
            let limit = if w.kind == "quota" && w.note.as_deref() != Some("expired") { quota_card(d, &w.run_id) } else { Value::Null };
            json!({"run_id": w.run_id, "kind": w.kind, "provider": w.provider, "reason": terminal_reason.unwrap_or(w.reason), "since_ms": w.started_ms, "next_ms": w.next_ms, "attempts": w.attempts, "note": w.note, "offers": offers, "gives_up_ms": w.started_ms + hours * 3_600_000, "limit": limit})
        })
        .collect()
}

/// One pass at a time: the scheduler and the user's own requests never act on the same run together.
static PASS: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// One pass over everything that waits. Called after every check of the connection.
pub fn tick(d: &Arc<Daemon>) -> Result<()> {
    let _one = PASS.lock().unwrap_or_else(|e| e.into_inner());
    pass(d)
}

fn pass(d: &Arc<Daemon>) -> Result<()> {
    let Some(status) = continuity::status() else {
        return Ok(());
    };
    let settings = continuity::settings();
    valve(d)?;
    stalls(d, &status, &settings)?;
    for wait in waits(d) {
        let Ok(run) = d.run(&wait.run_id) else {
            continue;
        };
        if run.status == HANDED_OFF {
            let recovery = {
                let store = d.store.lock().unwrap();
                store.conn.query_row(
                    "SELECT target,successor FROM continuity_recoveries
                     WHERE predecessor=?1 AND target IS NOT NULL AND successor IS NOT NULL",
                    [&run.id],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                ).ok()
            };
            if let Some((target, successor)) = recovery {
                if d.run(&successor).is_ok_and(|candidate|
                    candidate.status == "queued" && candidate.process_generation == 0)
                {
                    let target: Target = serde_json::from_str(&target)?;
                    let reason = if wait.kind == "quota" {
                        format!("quota_exhausted:{}", wait.provider)
                    } else if wait.kind == "signed_out" {
                        format!("signed_out:{}", wait.provider)
                    } else if target.to == "local" {
                        "offline".to_string()
                    } else {
                        format!("provider_unreachable:{}", wait.provider)
                    };
                    match revalidate_target(d, &run, &target).and_then(|current|
                        handoff_with_id(d, &run, &current, &reason, Some(&successor)))
                    {
                        Ok(_) => continue,
                        Err(error) => {
                            wait_more(
                                d,
                                &run,
                                &wait,
                                Some(format!("reserved successor could not resume: {error}")),
                                Vec::new(),
                            )?;
                            continue;
                        }
                    }
                }
            }
        }
        if d.store.lock().unwrap().is_swarm_linked_run(&run.id)? {
            forget(d, &run.id);
            if run.status == WAITING_FOR_CONNECTION || run.status == WAITING_FOR_MEMORY {
                d.mark_ended(
                    &run,
                    "failed",
                    "Swarm owns recovery of this attempt after the connection failed",
                )?;
            }
            continue;
        }
        if run.status != WAITING_FOR_CONNECTION && run.status != WAITING_FOR_MEMORY {
            if wait.note.as_deref() != Some("expired") {
                forget(d, &run.id);
            }
            continue;
        }
        // A wait on an account that is now off moves to an account that is on, or the task fails with
        // "Not allowed to use this account" and
        // waits for the owner (AC-314, AC-319); it is never retried by itself.
        if let Some(pid) = run.profile_id.as_deref() {
            let refused = crate::account_groups::refusal(&d.store.lock().unwrap().conn, pid)?;
            if let Some(e) = refused {
                d.lose_waiting_account(&run, e.into())?;
                continue;
            }
        }
        if now() - wait.started_ms > settings.retry_for_hours as i64 * 3_600_000 {
            give_up(d, &run, &wait)?;
            continue;
        }
        // A run is looked at when it is due, and at once when the connection has changed since
        // its next look was set. A provider that answers the probe while the agent still fails
        // is tried again with the backoff, not at every pass.
        let online_again = wait.kind == "connection" && reachable(&status, &wait.provider);
        let changed = wait.kind == "connection" && status.changed_ms > wait.scheduled_ms;
        // A usage limit with no other account taken: the turn goes again on the same account once
        // its limit has reset (waiting for the reset is the default).
        let reset = if wait.kind == "quota" { d.limit_reset_of(&run.id).0 } else { None };
        if reset.is_some_and(|at| now() >= at && at > wait.started_ms) {
            crate::limit_capture::log_decision(&run.id, "retried", limit_route(d, &run),
                "the limit reset, so Overseer sent the turn again on the same account", Some(&run.id));
            if let Err(e) = retry(d, &run, &wait) {
                wait_more(d, &run, &wait, Some(format!("not sent again after the reset: {e}")), Vec::new())?;
            }
            continue;
        }
        if now() < wait.next_ms && !changed {
            continue;
        }
        if wait.kind == "memory" {
            if sys::memory().is_ok_and(|m| m.pressure != Pressure::Critical) {
                if let Err(e) = retry(d, &run, &wait) {
                    wait_more(
                        d,
                        &run,
                        &wait,
                        Some(format!("not started again: {e}")),
                        Vec::new(),
                    )?;
                }
            } else {
                wait_more(
                    d,
                    &run,
                    &wait,
                    Some("memory pressure is still critical".into()),
                    Vec::new(),
                )?;
            }
            continue;
        }
        if wait.kind == "environment" {
            if let Err(e) = retry(d, &run, &wait) {
                wait_more(
                    d,
                    &run,
                    &wait,
                    Some(format!("required environment or tool is still unavailable: {e}")),
                    Vec::new(),
                )?;
            }
            continue;
        }
        if online_again {
            if let Err(e) = retry(d, &run, &wait) {
                wait_more(d, &run, &wait, Some(format!("not sent: {e}")), Vec::new())?;
            }
            continue;
        }
        // The provider cannot be reached. Where else can the work go?
        let quota = wait.kind == "quota";
        // A sign-out takes the limit's path: the next signed-in account of the same agent.
        let signed_out = wait.kind == "signed_out";
        let automatic = auto_recovery_target(d, &run, &wait)?;
        let degraded = status.state == Conn::Degraded && !status.acts_offline;
        // A usage limit: Overseer sends the next turn to another account of the same agent that
        // is on, else down the Continuity order (`limit_target`, AC-315); with none available the
        // task waits on its limit card. A provider that can't be reached: another provider's
        // account is offered, never taken by itself (a task changes agent only when it starts).
        // The daemon's own runs (Overseer's conversation, a watcher) follow Continuity whenever it
        // is on (AC-197, AC-323): they are not an agent's task.
        let offer_only = !quota && !signed_out && degraded && d.run_role(&run.id) == "agent";
        let elsewhere = if automatic.is_some() {
            None
        } else if quota && settings.enabled {
            limit_target(d, &run)
        } else if quota || signed_out {
            next_account_target(d, &run)
        } else if degraded {
            failover_target(d, &run, &status)
        } else {
            None
        };
        // A local model is the last resort: offline, any task may go local
        // (AC-325); at a usage limit, only when no allowed account is available and local fallback
        // is on. A usage limit whose local model can't take over keeps its one limit card.
        let local = if automatic.is_some() || elsewhere.is_some() || signed_out {
            None
        } else if quota {
            if settings.local_fallback_enabled { own_local_target(d, &run).ok().map(Ok) } else { None }
        } else if status.state == Conn::Offline || status.acts_offline {
            Some(own_local_target(d, &run))
        } else {
            None
        };
        let mut offers = Vec::new();
        let mut note = None;
        let target = match (&automatic, &elsewhere, &local) {
            (Some(Some(t)), _, _) => Some(t.clone()),
            (Some(None), _, _) => {
                note = Some(
                    "no route among the accounts that are on and current resource limits"
                        .into(),
                );
                None
            }
            (None, Some(t), _) => Some(t.clone()),
            (None, None, Some(Ok(t))) => Some(t.clone()),
            (None, None, Some(Err(e))) => {
                note = Some(e.to_string());
                None
            }
            _ => None,
        };
        let chat = crate::account_groups::is_overseer_run(&d.store.lock().unwrap().conn, &run.id);
        if let Some(t) = target {
            let reason = if quota {
                format!("quota_exhausted:{}", wait.provider)
            } else if signed_out {
                format!("signed_out:{}", wait.provider)
            } else if t.to == "local" {
                "offline".to_string()
            } else {
                format!("provider_unreachable:{}", wait.provider)
            };
            if settings.enabled && t.difference.is_none() && !(offer_only && t.to != "local") {
                match revalidate_target(d, &run, &t) {
                    Ok(current) => match handoff_with_id(
                        d,
                        &run,
                        &current,
                        &reason,
                        automatic
                            .as_ref()
                            .and_then(|_| reserved_successor(d, &run.id))
                            .as_deref(),
                    ) {
                        Ok(_) => continue,
                        // Overseer's chat whose tools the target can't show: it waits, and says so.
                        Err(e) if chat && crate::overseer::tool_offer::is_tools_not_shown(&e) => {
                            note = Some(crate::overseer::tool_offer::waiting_words(&account_words(d, &current)));
                        }
                        Err(e) => {
                            note =
                                Some(format!("the work could not move to {}: {e}", current.label))
                        }
                    },
                    Err(e) if chat && crate::overseer::tool_offer::is_tools_not_shown(&e) => {
                        note = Some(crate::overseer::tool_offer::waiting_words(&account_words(d, &t)));
                    }
                    Err(e) => note = Some(format!("the work could not move to {}: {e}", t.label)),
                }
            } else {
                // Continuity is off, the target cannot keep the run's permission mode, or it is
                // another agent: offered, not done.
                offers.push(json!({"to": t.to, "label": t.label, "account": t.account, "mode": t.mode, "difference": t.difference}));
            }
        }
        // Overseer's chat kept from a harness that can't show its tools: the owner's words stay
        // and the chat says why, in plain words (never an answer without the tools).
        if chat {
            if let Some(words) = note.as_deref().filter(|n| n.starts_with(crate::overseer::tool_offer::WAITING_PREFIX)) {
                if let Err(e) = d.overseer_tools_unavailable(&run.id, words) {
                    crate::log(&format!("continuity: Overseer's chat could not say why it waits: {e:#}"));
                }
            }
        }
        if signed_out {
            // No signed-in account it may use is left (or Continuity was turned off meanwhile):
            // the task stops and says so, "Agent needs you to sign in" (AC-279).
            forget(d, &run.id);
            d.mark_needs_sign_in(&run, &match note {
                Some(note) => format!("{}; {note}", wait.reason),
                None => wait.reason.clone(),
            })?;
            continue;
        }
        if quota {
            // Said once in the limit log: the turn waits for the reset, or for the owner's choice.
            let why = match (&note, offers.is_empty()) {
                (Some(note), _) => format!("the turn waits for the limit to reset: {note}"),
                (None, false) => "the turn waits for the limit to reset; another account is offered, not taken".to_string(),
                (None, true) => "no other account could take the agent, so the turn waits for the limit to reset".to_string(),
            };
            crate::limit_capture::log_decision(&run.id, "waiting", json!({"offers": offers}), &why, None);
        }
        wait_more(d, &run, &wait, note, offers)?;
    }
    way_back(d, &status)?;
    Ok(())
}

/// A turn that produces nothing while the connection is gone, or that only keeps reconnecting
/// while its provider cannot be reached (Codex prints "Reconnecting... waiting for network" for
/// ever, live), is interrupted by Overseer and then treated as a turn that failed on the connection.
fn stalls(d: &Arc<Daemon>, status: &Status, settings: &continuity::Settings) -> Result<()> {
    let offline = status.state == Conn::Offline;
    let limit = ms(
        "OVERSEER_TEST_STALL_MS",
        settings.stall_seconds as i64 * 1000,
    );
    // How long an agent may keep reconnecting with no progress before the work moves.
    let reconnect = ms("OVERSEER_TEST_RECONNECT_MS", limit.min(30_000));
    let runs = d.store.lock().unwrap().runs()?;
    for run in runs.iter().filter(|r| {
        r.parent_run_id.is_none()
            && ["starting", "running"].contains(&r.status.as_str())
            && KNOWN_PROVIDERS.contains(&provider_for_run(r))
    }) {
        if d.store.lock().unwrap().is_swarm_linked_run(&run.id)? {
            continue;
        }
        let provider = provider_for_run(run);
        let unreachable = offline
            || status
                .providers
                .get(provider)
                .is_some_and(|h| h.reachable == Some(false));
        if !unreachable {
            continue;
        }
        let events = d
            .store
            .lock()
            .unwrap()
            .events_after(0, Some(&run.id), 5000)?;
        let last = events
            .iter()
            .map(|e| e.ts)
            .max()
            .unwrap_or(0)
            .max(run.created_ms);
        let progress = events
            .iter()
            .filter(|e| {
                [
                    "turn_started",
                    "output",
                    "tool",
                    "tool_result",
                    "file_activity",
                    "permission",
                    "permission_answered",
                    "child",
                ]
                .contains(&e.kind.as_str())
            })
            .map(|e| e.ts)
            .max()
            .unwrap_or(run.created_ms);
        let first_error = events
            .iter()
            // The harness's own retry notices with no HTTP answer (a typed null status).
            .filter(|e| e.kind == "retry" && e.payload["http_status"].is_null() && e.ts >= progress)
            .map(|e| e.ts)
            .min();
        let silent = offline && now() - last >= limit && now() - status.since_ms >= limit;
        let reconnecting = first_error.is_some_and(|t| now() - t >= reconnect);
        if !silent && !reconnecting {
            continue;
        }
        let Some((dir, _, _)) = d.store.lock().unwrap().run_process(&run.id)? else {
            continue;
        };
        let marker = Path::new(&dir).join("stall.requested");
        if marker.exists() {
            continue;
        }
        let why = if silent {
            "no answer while offline; the turn was interrupted by Overseer".to_string()
        } else {
            format!(
                "no progress while {} could not be reached; the turn was interrupted by Overseer",
                provider_name(provider)
            )
        };
        std::fs::write(&marker, &why)?;
        d.emit(Some(&run.task_id), Some(&run.id), "stall", "daemon", "exact", json!({"silent_ms": now() - last, "limit_ms": if silent { limit } else { reconnect }, "reconnecting_ms": first_error.map(|t| now() - t), "action": "interrupted by Overseer", "reason": why, "connection": status.reason}))?;
        if let Ok(sock) = d.control_socket(run) {
            let _ = crate::shim::control(&sock, &json!({"op": "close_stdin"}));
            let _ = crate::shim::control(&sock, &json!({"op": "signal", "sig": libc::SIGINT}));
        }
    }
    Ok(())
}

/// At critical memory pressure local runs are paused with their message kept, and the model is
/// unloaded. It is the only case in which Overseer stops a working local turn.
fn valve(d: &Arc<Daemon>) -> Result<()> {
    if !sys::memory().is_ok_and(|m| m.pressure == Pressure::Critical) {
        return Ok(());
    }
    let runs = d.store.lock().unwrap().runs()?;
    for run in runs.iter().filter(|r| {
        r.parent_run_id.is_none()
            && continuity::is_local(r)
            && ["starting", "running", "waiting_for_user"].contains(&r.status.as_str())
    }) {
        let Some((dir, _, _)) = d.store.lock().unwrap().run_process(&run.id)? else {
            continue;
        };
        let marker = Path::new(&dir).join("memory.requested");
        if marker.exists() {
            continue;
        }
        std::fs::write(&marker, now().to_string())?;
        d.emit(Some(&run.task_id), Some(&run.id), "memory_valve", "daemon", "exact", json!({"pressure": "critical", "action": "paused by Overseer; the message is kept", "model": run.model}))?;
        if let Ok(sock) = d.control_socket(run) {
            let data = if run.harness == crate::pi::HARNESS { crate::pi::abort_line() }
                else { opencode_bridge::abort_line() };
            let _ = crate::shim::control(&sock, &json!({"op": "stdin", "data": data}));
            let _ = crate::shim::control(&sock, &json!({"op": "signal", "sig": libc::SIGINT}));
        }
        if let Some(tag) = run.model.as_deref().map(opencode_bridge::tag_of) {
            let unloaded = crate::local::unload(tag);
            crate::local::note_unloaded(&d.store.lock().unwrap().conn, tag);
            d.emit(Some(&run.task_id), Some(&run.id), "local_load", "daemon", "exact", json!({"tag": tag, "unloaded": unloaded.is_ok(), "why": "critical memory pressure", "error": unloaded.err().map(|e| e.to_string())}))?;
        }
    }
    Ok(())
}

/// Overseer's own moves to a local model: the connection was lost (offline, or no provider could be
/// reached), or every allowed account was at its usage limit. The owner's own move to a local model
/// ("user") stays where the owner put it.
const LOCAL_MOVE: &str = "(reason = 'offline' OR reason LIKE 'provider\\_unreachable:%' ESCAPE '\\' OR reason LIKE 'quota\\_exhausted:%' ESCAPE '\\')";

/// Choosing Local includes letting the daemon pick a model that fits. That
/// grants no permission to route work online. Only a recorded automatic move
/// to a local model may be reversed automatically.
fn chosen_local(conn: &rusqlite::Connection, run: &Run) -> bool {
    continuity::is_local(run) && !conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM continuity_handoffs WHERE successor=?1 AND {LOCAL_MOVE})"),
        [&run.id], |row| row.get::<_, bool>(0),
    ).unwrap_or(false)
}

/// What a local run's status allows: a turn in progress (or a question to the owner) finishes
/// first, and a run the owner stopped is left alone.
fn may_leave_local(status: &str) -> bool {
    matches!(status, "completed" | "failed" | WAITING_FOR_CONNECTION | WAITING_FOR_MEMORY)
}

/// Whether a cloud account passes its check now, with no turn: its service answers, the task may
/// use it, it is signed in and it is not at its usage limit.
fn account_ready(d: &Daemon, task: &str, target: &Target, status: &Status) -> bool {
    if target.to == "local" || target.difference.is_some() || !reachable(status, &target.to) {
        return false;
    }
    let Some(pid) = target.profile_id.as_deref() else {
        return false;
    };
    let usable = crate::account_groups::require_usable(&d.store.lock().unwrap().conn, pid).is_ok();
    if !usable || out_of_usage(d, pid, task) {
        return false;
    }
    d.profile_status(pid).is_ok_and(|s| s["logged_in"] == true)
        && d.account_usage(pid).map_or(true, |u| u["limited"] != true)
}

/// Where a local run goes back to now: the run's original harness and account when it passes its
/// check, otherwise the next available allowed account of the same agent through account routing.
fn way_back_target(d: &Daemon, run: &Run, status: &Status) -> Option<Target> {
    let first = d.run(&predecessor_of(d, &run.id)?).ok()?;
    if provider_for_run(&first) == "local" {
        return None;
    }
    if let Some(original) = back_target(d, run).ok().filter(|t| account_ready(d, &run.task_id, t, status)) {
        return Some(original);
    }
    // Another account of the same agent: Overseer never moves a task to another agent by itself.
    let provider = provider_for_run(&first);
    targets_in_order(d, &first, Some(status), true, false)
        .into_iter()
        .filter(|t| t.to == provider)
        // Another account only while Overseer may switch accounts by itself (Continuity on).
        .filter(|t| t.profile_id.as_deref().is_some_and(|pid|
            crate::account_groups::require_switch_allowed(&d.store.lock().unwrap().conn, pid).is_ok()))
        .find(|t| account_ready(d, &run.task_id, t, status))
}

/// Leaving a local model: a run Overseer moved to a local model goes back to a
/// cloud account by itself, with no question, once the connection and that account's check have
/// held for the task's steady wait (`way_back`), counted again from zero after any failure. A turn
/// in progress finishes first. The chat shows only the Continuity card "Switched this agent to …".
fn way_back(d: &Arc<Daemon>, status: &Status) -> Result<()> {
    let rows: Vec<String> = {
        let store = d.store.lock().unwrap();
        let mut stmt = store.conn.prepare(&format!("SELECT successor FROM continuity_handoffs WHERE {LOCAL_MOVE} ORDER BY id"))?;
        let rows = stmt.query_map([], |r| r.get(0))?.flatten().collect();
        rows
    };
    let clock = crate::way_back::clock();
    let mut watched = Vec::new();
    for local in rows {
        if watched.contains(&local) || successor_of(d, &local).is_some() {
            continue; // the work has already moved on from there
        }
        let Ok(run) = d.run(&local) else { continue };
        if provider_for_run(&run) != "local" || run.status == HANDED_OFF || run.status == "interrupted" {
            continue;
        }
        watched.push(local.clone());
        let online = status.state == Conn::Online && !status.acts_offline;
        let target = if online { way_back_target(d, &run, status) } else { None };
        let held = crate::way_back::with_steady(|s| s.observe(&run.id, target.is_some(), clock));
        let wait = crate::way_back::wait_of(&d.store.lock().unwrap().conn, &run.task_id);
        let (Some(held), Some(target)) = (held, target) else { continue };
        if held < wait || !may_leave_local(&run.status) {
            continue;
        }
        crate::way_back::with_steady(|s| s.forget(&run.id));
        match handoff(d, &run, &target, "back_online") {
            Ok(_) => crate::way_back::left_local(&d.store.lock().unwrap().conn, &run.task_id, clock)?,
            Err(e) => crate::log(&format!("continuity: {} could not go back to {}: {e:#}", run.id, target.label)),
        }
    }
    crate::way_back::with_steady(|s| s.keep_only(&watched));
    Ok(())
}

/// What a new agent can be started on now, and what the composer offers first: the online
/// harness and account the user last chose while they can be reached, a local model otherwise.
pub fn new_agents(d: &Daemon, status: &Status) -> Value {
    let runs = d.store.lock().unwrap().runs().unwrap_or_default();
    let mut harnesses = Vec::new();
    let mut usable: Vec<&str> = Vec::new();
    // Clients name Codex's one harness "codex" (harness.list); the daemon runs it as codex-app.
    let shown = |h: &str| -> String { if h == "codex-app" { "codex".into() } else { h.to_string() } };
    for harness in ["codex-app", "claude"] {
        let provider = provider_of(harness);
        let installed = crate::adapters::resolve_program(harness).is_some();
        let why = if !installed {
            Some(format!("{} is not installed", harness_name(harness)))
        } else if status.state == Conn::Offline {
            Some(format!("offline: {}", status.reason))
        } else if !reachable(status, provider) {
            Some(format!("{} cannot be reached", provider_name(provider)))
        } else {
            None
        };
        if why.is_none() {
            usable.push(harness);
        }
        harnesses.push(
            json!({"harness": shown(harness), "provider": provider, "usable": why.is_none(), "why": why}),
        );
    }
    let local_installed = crate::adapters::resolve_program(opencode_bridge::HARNESS).is_some();
    harnesses.push(json!({"harness": opencode_bridge::HARNESS, "provider": "local", "usable": local_installed, "why": if local_installed { Value::Null } else { json!("OpenCode is not installed") }}));
    // The user's own last choice: a run they started, not one Overseer moved the work to.
    let own = |r: &&Run| {
        r.parent_run_id.is_none()
            && !r
                .relation_source
                .as_deref()
                .is_some_and(|s| s.starts_with("handoff from "))
    };
    // Back online, the online harness the user last chose comes first; a local run made offline does not become the default.
    let last =
        runs.iter().rev().filter(own).find(|r| {
            usable.contains(&crate::adapters::canonical_harness(&r.harness)) && r.harness != opencode_bridge::HARNESS
        });
    let order = provider_order(&continuity::settings().provider_order, "");
    let first = order
        .iter()
        .filter_map(|p| match p.as_str() {
            "openai" => Some("codex-app"),
            "anthropic" => Some("claude"),
            _ => None,
        })
        .find(|h| usable.contains(h));
    let default = match (last, first) {
        (Some(r), _) => {
            json!({"harness": shown(&r.harness), "profile_id": r.profile_id, "local": false, "why": "the harness and account you last chose"})
        }
        (None, Some(h)) => {
            json!({"harness": shown(h), "profile_id": null, "local": false, "why": "the first provider in your order that can be reached"})
        }
        _ => {
            json!({"harness": opencode_bridge::HARNESS, "profile_id": opencode_bridge::LOCAL_PROFILE, "local": true, "why": if status.state == Conn::Offline { format!("offline: {}", status.reason) } else { "no online provider can be reached".to_string() }})
        }
    };
    json!({"default": default, "harnesses": harnesses, "local_only": usable.is_empty()})
}

/// The target that takes the work back to where it came from.
fn back_target(d: &Daemon, run: &Run) -> Result<Target> {
    let first_id = predecessor_of(d, &run.id)
        .ok_or_else(|| anyhow!("this agent did not come from another one"))?;
    let first = d.run(&first_id)?;
    // The first agent goes on in the mode the user gave it, unless the mode was changed since:
    // then the mode of now is carried, and what would be looser is said.
    let own = mode_of(d, &first);
    let given = carry_mode(&first.harness, own.as_deref(), &run.harness).0;
    let (mode, difference) = if mode_of(d, run) == given {
        (own, None)
    } else {
        carry_mode(&run.harness, mode_of(d, run).as_deref(), &first.harness)
    };
    Ok(Target {
        to: provider_of(&first.harness).into(),
        harness: first.harness.clone(),
        profile_id: first.profile_id.clone(),
        account: None,
        model: first.model.clone(),
        effort: first.effort.clone(),
        mode,
        resume: first.native_id.clone(),
        difference,
        label: harness_name(&first.harness).into(),
    })
}

/// A message to an agent that handed its work off goes to the agent that has the work now.
/// Returns the turn it started there.
pub fn before_follow_up(
    d: &Arc<Daemon>,
    run: &Run,
    prompt: &str,
    opts: &TurnOpts,
) -> Result<Option<Turn>> {
    if run.status == HANDED_OFF {
        let mut id = run.id.clone();
        while let Some(next) = successor_of(d, &id) {
            id = next;
        }
        if id != run.id {
            return Ok(Some(d.start_turn(&id, prompt, true, opts)?));
        }
    }
    Ok(None)
}

/// A redirect to a run that waits (AC-197): it has no process to stop, so the direction takes the
/// place of the message it kept. The wait goes on with the direction as its turn, which is sent
/// once when the wait ends, or travels as the pending message when the work is handed off.
pub fn replace_waiting_turn(d: &Daemon, run: &Run, prompt: &str, source: &str, detail: &Value) -> Result<Turn> {
    let _one = PASS.lock().unwrap_or_else(|e| e.into_inner());
    let wait = wait_of(d, &run.id).ok_or_else(|| anyhow!("the agent is not waiting any more"))?;
    let store = d.store.lock().unwrap();
    let n = store.turns(&run.id)?.len() as i64 + 1;
    let turn = Turn {
        id: format!("u-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
        run_id: run.id.clone(),
        n,
        prompt: prompt.into(),
        snapshot_id: None,
        started_ms: now(),
        ended_ms: None,
        status: "waiting".into(),
    };
    // Publish the replacement and its settings together before the scheduler can retry it.
    let tx = store.conn.unchecked_transaction()?;
    store.insert_turn(&turn)?;
    tx.execute(
        "INSERT INTO turn_sources(turn_id, source, detail) VALUES(?1, ?2, ?3)",
        rusqlite::params![turn.id, source, detail.to_string()],
    )?;
    tx.execute(
        "UPDATE turns SET status='interrupted', ended_ms=COALESCE(ended_ms, ?2) WHERE id=?1",
        rusqlite::params![wait.turn_id, now()],
    )?;
    tx.execute(
        "UPDATE continuity_waits SET turn_id=?2 WHERE run_id=?1",
        rusqlite::params![run.id, turn.id],
    )?;
    tx.commit()?;
    drop(store);
    d.emit(
        Some(&run.task_id),
        Some(&run.id),
        "turn_replaced",
        "daemon",
        "exact",
        json!({"replaced": wait.turn_id, "turn": turn, "while": run.status}),
    )?;
    Ok(turn)
}

// ------------------------------------------------------------------ what the user asks for

fn run_and_wait(d: &Daemon, run_id: &str) -> Result<(Run, Option<Wait>)> {
    let run = d.run(run_id)?;
    Ok((run, wait_of(d, run_id)))
}

/// Stop on a run that waits: the wait ends, and nothing is relaunched.
pub fn stop_waiting(d: &Daemon, run: &Run) -> Result<Value> {
    forget(d, &run.id);
    d.emit(
        Some(&run.task_id),
        Some(&run.id),
        "interrupt_requested",
        "user",
        "exact",
        json!({"while": run.status}),
    )?;
    d.mark_ended(run, "interrupted", "stopped by the user while waiting")?;
    Ok(json!({"ok": true}))
}

pub fn handles(method: &str) -> bool {
    matches!(
        method,
        "run.handoff"
            | "run.targets"
            | "run.retry_now"
            | "continuity.handoffs"
            | "continuity.waits"
            | "continuity.test_age"
            | "continuity.test_clock"
    )
}

pub fn dispatch(d: &Arc<Daemon>, method: &str, p: &Value) -> Result<Value> {
    let id = || {
        p["run_id"]
            .as_str()
            .ok_or_else(|| anyhow!("missing string parameter run_id"))
    };
    let _one = PASS.lock().unwrap_or_else(|e| e.into_inner());
    Ok(match method {
        "continuity.handoffs" => json!({"handoffs": handoffs(d)}),
        "continuity.waits" => json!({"waits": waits(d)}),
        "run.retry_now" => {
            let (run, wait) = run_and_wait(d, id()?)?;
            ensure_not_swarm(d, &run)?;
            let wait = wait.ok_or_else(|| anyhow!("this agent is not waiting for automatic recovery"))?;
            if run.status == "failed" {
                // Given up after the limit: the wait starts again, and the message is still there.
                d.store.lock().unwrap().conn.execute("UPDATE continuity_waits SET note=NULL, attempts=0, started_ms=?2, next_ms=?2 WHERE run_id=?1", rusqlite::params![run.id, now()])?;
                let store = d.store.lock().unwrap();
                store.update_run_status(
                    &run.id,
                    WAITING_FOR_CONNECTION,
                    Some(&wait.reason),
                    None,
                )?;
                store.conn.execute(
                    "UPDATE runs SET ended_ms=NULL, attention=NULL WHERE id=?1",
                    [&run.id],
                )?;
                store.conn.execute(
                    "UPDATE turns SET status='waiting', ended_ms=NULL WHERE id=?1",
                    [&wait.turn_id],
                )?;
            } else {
                d.store.lock().unwrap().conn.execute(
                    "UPDATE continuity_waits SET next_ms=?2 WHERE run_id=?1",
                    rusqlite::params![run.id, now()],
                )?;
            }
            d.emit(
                Some(&run.task_id),
                Some(&run.id),
                "retry",
                "user",
                "exact",
                json!({"retry_now": true}),
            )?;
            pass(d)?;
            json!({"run": d.run(&run.id)?})
        }
        // Where this agent's work could go now, best first; nothing is moved.
        "run.targets" => {
            let run = d.run(id()?)?;
            ensure_not_swarm(d, &run)?;
            let status =
                continuity::status().ok_or_else(|| anyhow!("Continuity has not started"))?;
            let local = match local_target(d, &run) {
                Ok(t) => json!({"target": t}),
                Err(e) => json!({"target": null, "why": e.to_string()}),
            };
            let back = back_target(d, &run)
                .ok()
                .filter(|_| status.state == Conn::Online);
            json!({"online": failover_targets_with(d, &run, &status, true), "local": local, "back": back, "connection": {"state": status.state, "reason": status.reason}})
        }
        "run.handoff" => {
            let (run, wait) = run_and_wait(d, id()?)?;
            ensure_not_swarm(d, &run)?;
            let to = p["to"].as_str().ok_or_else(|| {
                anyhow!("missing string parameter to (local or a provider)")
            })?;
            let status =
                continuity::status().ok_or_else(|| anyhow!("Continuity has not started"))?;
            let mut target = match to {
                "local" => local_target(d, &run)?,
                _ => failover_targets_with(d, &run, &status, true)
                    .into_iter()
                    .find(|t| t.to == to)
                    .ok_or_else(|| anyhow!("{} cannot take the work now", provider_name(to)))?,
            };
            if let Some(diff) = &target.difference {
                // The user is told the difference and accepts it by naming the mode.
                if p["accept_mode"].as_str() != target.mode.as_deref() {
                    bail!(
                        "{diff}; to continue, accept the mode {}",
                        target.mode.as_deref().unwrap_or("of that agent")
                    );
                }
                target.difference = None;
            }
            if run.status == "failed"
                && wait
                    .as_ref()
                    .is_some_and(|w| w.note.as_deref() == Some("expired"))
            {
                d.store.lock().unwrap().conn.execute(
                    "UPDATE turns SET status='waiting' WHERE id=?1",
                    [&wait.as_ref().unwrap().turn_id],
                )?;
            }
            let successor = handoff_by_owner(d, &run, &target, "user")?;
            json!({"successor": successor, "predecessor": d.run(&run.id)?})
        }
        // Tests only (a fixture network must be in use): moves the clock the way back counts its
        // steady wait on (`way_back::clock`), then makes one pass. Says how long each local run's
        // way back has held, and each task's steady wait.
        "continuity.test_clock" => {
            if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_none() {
                bail!("only with a fixture network");
            }
            let now = crate::way_back::advance(p["advance_ms"].as_i64().unwrap_or(0));
            pass(d)?;
            let steady = crate::way_back::with_steady(|s| s.held(now));
            let waits = crate::way_back::waits(&d.store.lock().unwrap().conn);
            json!({"now": now, "held": steady, "wait": waits})
        }
        // Tests only (a fixture network must be in use): ages a wait, as if time had passed.
        "continuity.test_age" => {
            if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_none() {
                bail!("only with a fixture network");
            }
            let by = p["by_ms"].as_i64().unwrap_or(0);
            d.store.lock().unwrap().conn.execute(
                "UPDATE continuity_waits SET started_ms=started_ms-?2, next_ms=?3 WHERE run_id=?1",
                rusqlite::params![id()?, by, now()],
            )?;
            pass(d)?;
            json!({"run": d.run(id()?)?})
        }
        other => bail!("unknown method {other}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Account `a`'s chat run `r-a` and the run `r-b` on `b` it was moved to, with the given SQL run after.
    fn moved_chat(then: &str) -> crate::store::Store {
        let store = crate::store::Store::open(std::path::Path::new(":memory:")).unwrap();
        ensure_tables(&store.conn).unwrap();
        store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
            INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);
            INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,title,capabilities) VALUES('r-a','t','claude','a','w','handed_off',1,'chat','{}');
            INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,title,capabilities) VALUES('r-b','t','claude','b','w','completed',2,'chat','{}');
            INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(1,'t','r-a','turn_started','daemon','exact','{}');").unwrap();
        store.conn.execute_batch(then).unwrap();
        store
    }

    fn limit_error(resets_at_ms: Option<i64>) -> String {
        let payload = serde_json::json!({"class": "quota", "resets_at_ms": resets_at_ms});
        format!("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(2,'t','r-a','error','harness','exact','{payload}');")
    }

    #[test]
    fn a_limit_the_tool_reported_holds_until_the_reset_it_gave() {
        let (t, hour) = (now(), 3_600_000);
        let holds = |sql: &str, profile: &str| limit_report_holds(&moved_chat(sql).conn, profile, "t", t);
        assert!(holds(&limit_error(Some(t + hour)), "a"), "reset ahead");
        assert!(!holds(&limit_error(Some(t - hour)), "a"), "reset passed");
        assert!(!holds(&limit_error(Some(t + hour)), "b"), "only its own account");
        let later = limit_error(None) + "INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(3,'t','r-a','turn_started','daemon','exact','{}');";
        assert!(!holds(&later, "a"), "a later turn on it");
        // A switch in place: `r-a` now runs on `c`; its limit was reported on `a`, its next turn on `c`.
        let in_place = limit_error(Some(t + hour)) + &format!("UPDATE runs SET profile_id='c' WHERE id='r-a';
            INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(3,'t','r-a','account_switch','daemon','exact','{}');
            INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(4,'t','r-a','turn_started','daemon','exact','{{}}');",
            serde_json::json!({"from": {"profile_id": "a"}, "to": {"profile_id": "c"}, "reason": "limit", "same_run": true}));
        assert!(holds(&in_place, "a"), "the account the limit was reported on");
        assert!(!holds(&in_place, "c"), "the account it switched to");
    }

    /// No reset given: the account is not tried again within the step that hit it, and is tried
    /// again once that step is over or by another task, when nothing else goes to it.
    #[test]
    fn a_limit_with_no_reset_holds_only_for_the_step_that_hit_it() {
        let t = now();
        let store = moved_chat(&limit_error(None));
        assert!(limit_report_holds(&store.conn, "a", "t", t), "the same step");
        assert!(!limit_report_holds(&store.conn, "a", "u", t), "another task");
        store.conn.execute_batch("INSERT INTO turns(id,run_id,n,prompt,started_ms,ended_ms,status) VALUES('turn-b','r-b',1,'p',2,3,'completed');").unwrap();
        assert!(!limit_report_holds(&store.conn, "a", "t", t), "its step completed on another account");
    }

    #[test]
    fn a_move_off_an_account_never_makes_it_unavailable_by_itself() {
        let t = now();
        let records = format!("INSERT INTO continuity_handoffs(predecessor,successor,reason,at_ms) VALUES('r-a','r-b','quota_exhausted:anthropic',2);
            INSERT INTO continuity_handoffs(predecessor,successor,reason,at_ms) VALUES('r-a','r-b','signed_out:anthropic',3);
            INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(4,'t','r-b','account_switch','daemon','exact','{}');",
            serde_json::json!({"from": {"profile_id": "a"}, "reason": "limit", "resets_at_ms": t + 3_600_000}));
        assert!(!limit_report_holds(&moved_chat(&records).conn, "a", "t", t));
    }

    #[test]
    fn the_backoff_doubles_to_the_cap() {
        let plain: Vec<i64> = (0..8).map(|a| backoff(a, 120, 0.0)).collect();
        assert_eq!(
            plain,
            [5000, 10_000, 20_000, 40_000, 80_000, 120_000, 120_000, 120_000]
        );
        assert_eq!(backoff(3, 120, 1.0), 48_000, "a fifth more");
        assert_eq!(backoff(3, 120, -1.0), 32_000, "a fifth less");
        assert_eq!(
            backoff(60, 30, 0.0),
            30_000,
            "many attempts do not overflow"
        );
        let j: Vec<f64> = (0..50).map(|a| jitter("r-1", a)).collect();
        assert!(
            j.iter().all(|x| (-1.0..=1.0).contains(x))
                && j.iter().any(|x| *x > 0.3)
                && j.iter().any(|x| *x < -0.3)
        );
    }

    #[test]
    fn a_mode_moving_to_or_from_gemini_is_never_loosened() {
        let c = |from: &str, mode: Option<&str>, to: &str| carry_mode(from, mode, to);
        assert_eq!(c("claude", Some("manual"), "gemini"), (Some("manual".into()), None));
        assert_eq!(c("claude", Some("plan"), "gemini"), (Some("plan".into()), None));
        // Nothing set is Auto (AC-328), which Gemini runs as Accept edits.
        assert_eq!(c("codex-app", None, "gemini"), (Some("auto".into()), None));
        assert_eq!(c("codex", Some("read-only"), "gemini"), (Some("plan".into()), None));
        // Auto stays Auto on Gemini (it runs as Accept edits there) …
        assert_eq!(c("claude", Some("auto"), "gemini"), (Some("auto".into()), None));
        // … and leaving Gemini keeps what it ran: Accept edits, never Auto.
        assert_eq!(c("gemini", Some("auto"), "claude"), (Some("acceptEdits".into()), None));
        assert_eq!(c("gemini", Some("auto"), "opencode-serve"), (Some("acceptEdits".into()), None));
        assert_eq!(c("gemini", Some("manual"), "claude"), (Some("manual".into()), None));
        assert_eq!(c("gemini", Some("auto"), "gemini"), (Some("auto".into()), None));
        // A Gemini run with no mode kept ran in its bridge's default, Ask first: a move keeps
        // that, never Auto or Accept edits.
        assert_eq!(c("gemini", None, "claude"), (Some("manual".into()), None));
        assert_eq!(c("gemini", None, "codex-app"), (Some("manual".into()), None));
        assert_eq!(c("gemini", None, "gemini"), (Some("manual".into()), None));
        assert!(c("gemini", None, "codex").0.is_none(), "Codex's command line cannot ask");
        // Codex's command line cannot ask: an Ask-first Gemini task is not moved there.
        let (mode, difference) = c("gemini", Some("manual"), "codex");
        assert!(mode.is_none() && difference.is_some_and(|d| d.starts_with("Codex cannot run in")));
        assert_eq!(harness_name("gemini"), "Gemini");
    }

    #[test]
    fn one_mode_is_kept_on_every_harness() {
        // AC-328: the mode is Overseer's; a move keeps it exactly, and a harness that cannot run in
        // it says so (and is not a target).
        let c = |from: &str, mode: Option<&str>, to: &str| carry_mode(from, mode, to);
        for (mode, codex_exec, claude) in [(Some("auto"), Some("workspace-write"), "auto"), (Some("plan"), Some("read-only"), "plan")] {
            assert_eq!(c("claude", mode, "codex"), (codex_exec.map(str::to_string), None));
            assert_eq!(c("codex", codex_exec, "claude"), (Some(claude.to_string()), None));
        }
        for mode in ["auto", "acceptEdits", "manual", "plan"] {
            assert_eq!(c("claude", Some(mode), "codex-app"), (Some(mode.to_string()), None), "{mode}");
            assert_eq!(c("claude", Some(mode), "opencode-serve"), (Some(mode.to_string()), None), "{mode}");
            assert_eq!(c("opencode-serve", Some(mode), "claude"), (Some(mode.to_string()), None), "{mode}");
        }
        // Nothing set means Auto, on every harness.
        assert_eq!(c("claude", None, "codex"), (Some("workspace-write".into()), None));
        assert_eq!(c("codex", None, "claude"), (Some("auto".into()), None));
        assert_eq!(c("codex-app", None, "opencode-serve"), (Some("auto".into()), None));
        // Codex's command line cannot ask: Accept edits and Ask first are not run there.
        for mode in ["acceptEdits", "manual"] {
            let (kept, why) = c("claude", Some(mode), "codex");
            assert!(kept.is_none() && why.is_some_and(|w| w.starts_with("Codex cannot run in")), "{mode}");
        }
        assert!(c("claude", Some("auto"), "generic").1.is_some());
    }

    #[test]
    fn the_handoff_prompt_is_built_from_the_record_and_bounded() {
        let files =
            json!({"files": 3, "added": 12, "removed": 4, "names": ["src/a.rs", "README.md"]});
        let messages: Vec<String> = (1..=12)
            .map(|i| format!("message {i}\nwith a second line"))
            .collect();
        let p = handoff_prompt(
            "Fix the login bug",
            "demo",
            "/work/demo",
            Some("overseer/fix-login"),
            &messages,
            &files,
            Some("Also add a test"),
            "its model became unreachable",
        );
        assert!(p.starts_with("You are continuing a task another agent started; its model became unreachable.\nTask: Fix the login bug\n"));
        assert!(p.contains("Repository demo, working tree /work/demo, branch overseer/fix-login. Do not change branches."));
        assert!(
            !p.contains("message 4 ")
                && p.contains("- message 5 with a second line\n")
                && p.contains("- message 12 with a second line\n"),
            "the last eight, newest last"
        );
        assert!(p.contains(
            "Files changed since the task started (+12 −4): src/a.rs, README.md and 1 more\n"
        ));
        assert!(p.contains("The user's last message, not yet answered: Also add a test\n"));
        assert!(p.ends_with(
            "Continue from here. Check the files before editing; do not redo finished work."
        ));
        // The first turn's message is the task itself: it is not repeated.
        let first = handoff_prompt(
            "Fix the login bug",
            "demo",
            "/w",
            None,
            &[],
            &json!({"files": 0, "names": []}),
            Some("Fix the login bug"),
            "x",
        );
        assert!(
            !first.contains("not yet answered")
                && first.contains("had not reported anything yet")
                && first.contains("No file has been changed")
        );
        // Long records are cut, so the prompt fits a 16k context with room for the work.
        let long = handoff_prompt(
            &"t".repeat(50_000),
            "demo",
            "/w",
            None,
            &vec!["m".repeat(5000); 20],
            &files,
            Some(&"p".repeat(50_000)),
            "x",
        );
        assert!(long.chars().count() < 14_000, "{}", long.chars().count());
    }

    #[test]
    fn the_owners_order_of_providers_is_kept() {
        let o = |configured: &[&str], failing: &str| {
            provider_order(
                &configured.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                failing,
            )
        };
        assert_eq!(
            o(&["openai", "anthropic"], "local"),
            ["openai", "anthropic"],
            "both alternatives, OpenAI first"
        );
        assert_eq!(
            o(&["anthropic", "openai"], "local"),
            ["anthropic", "openai"],
            "the owner's order"
        );
        assert_eq!(
            o(&["anthropic"], "none"),
            ["anthropic", "openai"],
            "a provider left out comes after the listed ones"
        );
        assert_eq!(
            o(&["openai", "anthropic"], "openai"),
            ["anthropic"],
            "never the failing one"
        );
        assert!(o(&["openai"], "openai").contains(&"anthropic".to_string()));
    }

    #[test]
    fn harnesses_are_named_for_people() {
        assert_eq!(
            (
                harness_name("claude"),
                harness_name("codex-app"),
                harness_name("opencode-serve")
            ),
            ("Claude Code", "Codex", "OpenCode")
        );
        assert_eq!(clock(0).len(), 5);
    }

    #[test]
    fn a_reset_time_reads_as_the_limit_card_writes_it() {
        let table: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/reset-clock/cases.json")).unwrap();
        let ms = |at: &serde_json::Value| {
            let n = |i: usize| at[i].as_i64().unwrap() as libc::c_int;
            let mut tm: libc::tm = unsafe { std::mem::zeroed() };
            (tm.tm_year, tm.tm_mon, tm.tm_mday, tm.tm_hour, tm.tm_min, tm.tm_isdst) = (n(0) - 1900, n(1) - 1, n(2), n(3), n(4), -1);
            unsafe { libc::mktime(&mut tm) as i64 * 1000 }
        };

        let cases = table["cases"].as_array().unwrap();
        assert!(cases.len() >= 9);
        for case in cases {
            assert_eq!(reset_clock(ms(&case["at"]), ms(&case["now"])), case["says"].as_str().unwrap(), "{case}");
        }
    }
}

/// AC-314: a task whose own account can't be used now (it, or its group, turned off) moves by
/// itself to another account that is on, in Continuity's order across
/// harnesses and by quota left; the chat says from which account to which and why. Losing an
/// account needs no switch permission: the switches are the owner's.
/// `None` when no allowed account is on: the task then fails with "Not allowed to use this
/// account".
/// Overseer's own reply when its account is off (AC-323): with Continuity or Auto routing on, the
/// conversation moves to another account that is on, in Continuity's order. `None` otherwise.
pub fn switch_overseer(d: &Arc<Daemon>, run: &Run) -> Result<Option<Run>> {
    let auto = d.store.lock().unwrap().auto_mode_enabled().unwrap_or(false);
    if !continuity::settings().enabled && !auto {
        return Ok(None);
    }
    let Some(target) = switch_targets(d, run).into_iter().find(|t| t.difference.is_none()) else { return Ok(None) };
    Ok(Some(handoff(d, run, &target, "account_group_off")?))
}

/// Why a task that lost its account could not go on by itself (AC-314): nothing else is on.
pub const LOST_ACCOUNT_WHY: &str = "No other account can take this agent right now.";

pub fn switch_lost_account(d: &Arc<Daemon>, run: &Run) -> Result<Option<Run>> {
    let Some(from) = run.profile_id.clone() else { return Ok(None) };
    if run.parent_run_id.is_some() || ensure_not_swarm(d, run).is_err() {
        return Ok(None);
    }
    let Some(mut target) = switch_targets(d, run).into_iter().find(|t| t.difference.is_none()) else { return Ok(None) };
    // The same harness keeps the task's model and effort; another takes its last model there.
    if target.harness == run.harness {
        target.model = run.model.clone();
        target.effort = run.effort.clone();
    }
    // The owner unticked its account for it: the move is theirs, across groups too.
    let unticked = !crate::account_groups::agent_allows(&d.store.lock().unwrap().conn, &run.task_id, &from);
    if unticked {
        return Ok(Some(account_switch(|| handoff_by_owner(d, run, &target, "account_group_off"))?));
    }
    Ok(Some(handoff(d, run, &target, "account_group_off")?))
}
