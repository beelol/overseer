//! Stuck, failed and limited agents come back to Overseer (AC-239). An agent that fails, hits a
//! usage limit, finds its account signed out, or says nothing for a long time while it runs is
//! noticed by the daemon with no model: the conversation gets a card that says what happened in
//! plain words (never an error class or an HTTP code) and what can be done, and Overseer gets a
//! turn with the reason, which explains it and offers the fix (at the Auto level, does it):
//! continue on another account or model, retry, or stop. What needs Overseer's turn waits for its
//! first turn like the agents' questions do (AC-248).

use crate::daemon::Daemon;
use crate::store::Run;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::sync::Arc;

/// How long a running agent may go with no event before it counts as stuck (10 minutes; the
/// owner, or a test, sets `overseer.silence_ms`).
pub const DEFAULT_SILENCE_MS: i64 = 10 * 60 * 1000;
/// The queue reason's prefix: kept until a turn of Overseer's can take it.
pub const REASON: &str = "trouble:";
/// How often the silence check reads the store (a test with a short limit is still found).
const SILENCE_EVERY_MS: i64 = 15_000;

fn ensure(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS overseer_trouble(run_id TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(run_id, kind, key));
        CREATE TABLE IF NOT EXISTS limit_retries(run_id TEXT PRIMARY KEY, at_ms INTEGER NOT NULL, ts INTEGER NOT NULL, by TEXT NOT NULL);")?;
    Ok(())
}

/// What went wrong, in the owner's words: the kind (limit, signed_out, failed, silent) and one
/// clause that follows the agent's name.
pub fn plain(class: Option<&str>, message: &str, exit_reason: &str) -> (&'static str, String) {
    plain_with_authority(class, message, exit_reason, true)
}

fn plain_with_authority(class: Option<&str>, message: &str, exit_reason: &str, semantic_authority: bool) -> (&'static str, String) {
    let text = if message.trim().is_empty() { exit_reason } else { message };
    // The kind is the harness's typed one (adapters); the words are only shown, never read.
    let class = class.unwrap_or("");
    if semantic_authority && matches!(class, "rate_limit" | "quota") {
        return ("limit", "reached its account's usage limit".to_string());
    }
    if semantic_authority && class == "auth" {
        return ("signed_out", "could not sign in: its account needs signing in again".to_string());
    }
    let cleaned = clean(text);
    ("failed", if cleaned.is_empty() { "failed".to_string() } else { format!("failed: {cleaned}") })
}

/// The same from a run's recorded end reason alone ("turn reported failure; last error [class]: message").
pub fn plain_from_exit(exit_reason: &str) -> (&'static str, String) {
    let class = exit_reason.find("last error [").and_then(|at| {
        let rest = &exit_reason[at + "last error [".len()..];
        rest.find(']').map(|end| rest[..end].to_string())
    });
    plain(class.as_deref(), "", exit_reason)
}

/// When a provider's own limit meter says the account is blocked until (B5): Claude's rejected
/// `rate_limit_event` (`resetsAt`, seconds) or a Codex window that is fully used.
pub fn meter_reset(raw: &Value) -> Option<i64> {
    let secs = |v: &Value| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)).map(|n| if n > 10_000_000_000 { n } else { n * 1000 });
    if let Some(info) = raw.get("rate_limit_info") {
        if info["status"] != "rejected" {
            return None;
        }
        if let Some(at) = secs(&info["resetsAt"]) {
            return Some(at);
        }
        let windows = info["unifiedWindows"].as_object()?;
        return windows.values().filter(|w| w["utilization"].as_f64().is_some_and(|u| u >= 1.0)).filter_map(|w| secs(&w["resetsAt"])).max();
    }
    let limits = raw.get("rateLimits").or_else(|| raw.get("rate_limits"))?;
    ["primary", "secondary"].iter().filter_map(|k| limits.get(*k)).filter(|w| {
        w.get("usedPercent").or_else(|| w.get("used_percent")).and_then(Value::as_f64).is_some_and(|u| u >= 100.0)
    }).filter_map(|w| w.get("resetsAt").or_else(|| w.get("resets_at")).and_then(|v| secs(v))).max()
}

/// A harness's failure text without the plumbing around it: the daemon's own prefix, the error
/// class in brackets, "API Error", HTTP status codes and anything JSON-shaped.
pub fn clean(text: &str) -> String {
    let mut t = text.trim().to_string();
    if let Some(at) = t.find("last error [") {
        if let Some(end) = t[at..].find("]: ") {
            t = t[at + end + 3..].to_string();
        }
    }
    for prefix in ["turn reported failure", "API Error:", "Error:", "error:"] {
        if let Some(rest) = t.strip_prefix(prefix) {
            t = rest.trim_start_matches([';', ':', ' ']).to_string();
        }
    }
    // Bracketed classes and HTTP codes: "[rate_limit]", "(429)", "HTTP 503", "status 500".
    let mut out = String::new();
    let mut skip_to: Option<char> = None;
    for c in t.chars() {
        if let Some(end) = skip_to {
            if c == end {
                skip_to = None;
            }
            continue;
        }
        if c == '[' || c == '{' {
            skip_to = Some(if c == '[' { ']' } else { '}' });
            continue;
        }
        out.push(c);
    }
    let words: Vec<&str> = out.split_whitespace().collect();
    let mut kept: Vec<String> = Vec::new();
    for (i, w) in words.iter().enumerate() {
        let bare = w.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        let code = bare.len() == 3 && bare.chars().all(|c| c.is_ascii_digit()) && (bare.starts_with('4') || bare.starts_with('5'));
        let http = bare.eq_ignore_ascii_case("http") && words.get(i + 1).is_some_and(|n| n.trim_matches(|c: char| !c.is_ascii_alphanumeric()).chars().all(|c| c.is_ascii_digit()));
        if code || http || *w == "·" || w.is_empty() {
            continue;
        }
        kept.push(w.to_string());
    }
    let joined = kept.join(" ").replace("()", "").replace(" ,", ",").trim().trim_end_matches([',', ';', ':', '-']).trim().to_string();
    joined.chars().take(200).collect()
}

impl Daemon {
    /// A top-level agent's run (not Overseer's, not a watcher, not a native child).
    fn is_plain_agent(&self, run: &Run) -> bool {
        run.parent_run_id.is_none() && self.run_role(&run.id) == "agent"
    }

    /// An agent's run ended failed: why, in plain words, and back to Overseer.
    pub(crate) fn trouble_on_status(self: &Arc<Self>, run_id: &str, status: &str) -> Result<()> {
        if status != "failed" {
            return Ok(());
        }
        let run = self.run(run_id)?;
        if !self.is_plain_agent(&run) || self.store.lock().unwrap().is_swarm_linked_run(&run.id)? {
            return Ok(());
        }
        // Claude's explicit `/goal` refusal is handled by the durable goal state machine as a
        // fallback to ordinary work. Reporting the same intermediate turn as agent trouble can
        // steal Overseer's bounded self-start slot from the goal's required read check.
        if super::goals::handles_native_goal_fallback(&self.store.lock().unwrap(), &run)? {
            return Ok(());
        }
        let last_error: Option<(String, String, bool)> = {
            let store = self.store.lock().unwrap();
            store.conn.query_row("SELECT json_extract(payload, '$.class'), json_extract(payload, '$.message'),
                    COALESCE(json_extract(payload, '$.semantic_authority'), 1)
                FROM events WHERE run_id=?1 AND kind='error'
                ORDER BY COALESCE(json_extract(payload, '$.semantic_authority'), 1) DESC, seq DESC LIMIT 1", [run_id], |r| Ok((r.get::<_, Option<String>>(0)?.unwrap_or_default(), r.get::<_, Option<String>>(1)?.unwrap_or_default(), r.get::<_, bool>(2)?))).ok()
        };
        let (class, message, semantic_authority) = last_error.map(|(c, m, a)| (Some(c), m, a)).unwrap_or((None, String::new(), true));
        let (kind, reason) = plain_with_authority(class.as_deref(), &message, run.exit_reason.as_deref().unwrap_or(""), run.harness != "claude" || semantic_authority);
        // One per ended run: its end time is the key.
        self.raise_trouble(&run, kind, &reason, &run.ended_ms.unwrap_or(0).to_string())
    }

    /// Running agents that have said nothing for the silence limit: stuck, back to Overseer, once
    /// per silence (a later event starts a new one).
    pub(crate) fn find_silent_agents(self: &Arc<Self>) -> Result<()> {
        use rusqlite::OptionalExtension;
        let limit = {
            let store = self.store.lock().unwrap();
            store.conn.query_row("SELECT value FROM meta WHERE key='overseer.silence_ms'", [], |r| r.get::<_, String>(0)).optional()?.and_then(|v| v.parse::<i64>().ok()).unwrap_or(DEFAULT_SILENCE_MS)
        };
        // Not on every tick: a silence is minutes long, and this reads the store.
        {
            static LAST: std::sync::Mutex<i64> = std::sync::Mutex::new(0);
            let now = crate::daemon::now();
            let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
            if now - *last < SILENCE_EVERY_MS.min(limit / 3) {
                return Ok(());
            }
            *last = now;
        }
        let now = crate::daemon::now();
        let quiet: Vec<(String, i64, i64)> = {
            let store = self.store.lock().unwrap();
            // The newest event by its number (the run's index), then its time by the key.
            let mut stmt = store.conn.prepare("SELECT r.id, r.created_ms, (SELECT MAX(seq) FROM events e WHERE e.run_id=r.id) FROM runs r WHERE r.status='running' AND r.parent_run_id IS NULL")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<i64>>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            drop(stmt);
            let mut out = Vec::new();
            for (id, created, seq) in rows {
                let ts = match seq { Some(seq) => store.conn.query_row("SELECT ts FROM events WHERE seq=?1", [seq], |r| r.get::<_, i64>(0)).optional()?.unwrap_or(created), None => created };
                out.push((id, ts, seq.unwrap_or(0)));
            }
            out
        };
        for (id, last_ms, last_seq) in quiet {
            if now - last_ms < limit {
                continue;
            }
            let Ok(run) = self.run(&id) else { continue };
            if !self.is_plain_agent(&run) || self.hold_of(&id).is_some() || self.store.lock().unwrap().is_swarm_linked_run(&id)? {
                continue;
            }
            let minutes = ((now - last_ms) / 60_000).max(1);
            let reason = if limit >= 60_000 { format!("has said nothing for {minutes} minute{} while working", if minutes == 1 { "" } else { "s" }) } else { "has said nothing for a while as it works".to_string() };
            self.raise_trouble(&run, "silent", &reason, &last_seq.to_string())?;
        }
        Ok(())
    }

    /// The card (no model) and Overseer's turn (queued, kept until a turn can take it).
    fn raise_trouble(self: &Arc<Self>, run: &Run, kind: &str, reason: &str, key: &str) -> Result<()> {
        let fresh = {
            let store = self.store.lock().unwrap();
            ensure(&store.conn)?;
            store.conn.execute("INSERT OR IGNORE INTO overseer_trouble(run_id, kind, key, ts, reason) VALUES(?1, ?2, ?3, ?4, ?5)", rusqlite::params![run.id, kind, key, crate::daemon::now(), reason])? == 1
        };
        if !fresh {
            return Ok(());
        }
        let offers = self.trouble_offers(run, kind);
        // When the limit lifts, as the harness said it (B5): the agent's own card offers a retry then.
        let (resets_at_ms, resets_text) = if kind == "limit" { self.limit_reset_of(&run.id) } else { (None, None) };
        let reason = match &resets_text {
            Some(words) if !reason.contains("resets") => format!("{reason}; it resets {words}"),
            _ => reason.to_string(),
        };
        let reason = reason.as_str();
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let text = format!("{} {reason}.", run.title);
        let card = json!({"kind": "trouble", "agent": run.id, "title": run.title, "trouble": kind, "reason": reason, "offers": offers});
        self.append_session_message(&sid, "card", None, &text, Some(&card))?;
        // The agent's own limit card: one "Continue on <next>" with the task's allowed set as a
        // select.
        let choices = if kind == "limit" { self.limit_choices(run) } else { Value::Null };
        self.emit(Some(&run.task_id), Some(&run.id), "trouble", "daemon", "exact", json!({"kind": kind, "reason": reason, "offers": offers, "choices": choices, "resets_at_ms": resets_at_ms, "resets_text": resets_text}))?;
        // With no allowed account available, waiting for the reset is the default:
        // Overseer retries the turn on the same account when its limit resets, unless the owner
        // picks another choice on the card first.
        if kind == "limit" && choices["next"].is_null() {
            if let Some(at) = resets_at_ms.filter(|at| *at > crate::daemon::now()) {
                let now = crate::daemon::now();
                {
                    let store = self.store.lock().unwrap();
                    ensure(&store.conn)?;
                    store.conn.execute("INSERT OR REPLACE INTO limit_retries(run_id, at_ms, ts, by) VALUES(?1, ?2, ?3, 'daemon')", rusqlite::params![run.id, at, now])?;
                }
                self.emit(Some(&run.task_id), Some(&run.id), "limit_retry", "daemon", "exact", json!({"state": "scheduled", "at_ms": at, "default": true}))?;
            }
        }
        // One queue entry per agent and kind; its details are read when the turn is composed.
        self.check_in_due(&run.id, &format!("{REASON}{kind}"))
    }

    /// When this run's latest usage limit lifts, as its error events recorded it in the turn that
    /// hit it (B5): the time when known, and the harness's words for it.
    pub(crate) fn limit_reset_of(&self, run_id: &str) -> (Option<i64>, Option<String>) {
        let store = self.store.lock().unwrap();
        store.conn.query_row(
            "SELECT json_extract(payload,'$.resets_at_ms'), json_extract(payload,'$.resets_text') FROM events
             WHERE run_id=?1 AND kind='error' AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE run_id=?1 AND kind='turn_started'), 0)
               AND (json_extract(payload,'$.resets_at_ms') IS NOT NULL OR json_extract(payload,'$.resets_text') IS NOT NULL)
             ORDER BY json_extract(payload,'$.resets_at_ms') IS NULL, seq DESC LIMIT 1",
            [run_id], |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, Option<String>>(1)?))).unwrap_or((None, None))
    }

    /// Whether a retry at the limit's reset was scheduled for this run since `since_ms` (B5).
    pub(crate) fn limit_retry_since(&self, run_id: &str, since_ms: i64) -> bool {
        let store = self.store.lock().unwrap();
        ensure(&store.conn).is_ok() && store.conn.query_row("SELECT EXISTS(SELECT 1 FROM limit_retries WHERE run_id=?1 AND ts>?2)", rusqlite::params![run_id, since_ms], |r| r.get::<_, bool>(0)).unwrap_or(false)
    }

    /// The agent's own limit card (B5): retry now, retry when the limit resets (and cancel that),
    /// or continue on another account. The same work Overseer's proposals do (`retry_run`,
    /// `continue_run`); a proposal of Overseer's for the same thing closes as already done.
    pub fn limit_action(self: &Arc<Self>, p: &Value) -> Result<Value> {
        let run_id = p["run_id"].as_str().ok_or_else(|| anyhow!("missing string parameter run_id"))?;
        let run = self.run(run_id)?;
        if !self.is_plain_agent(&run) || self.store.lock().unwrap().is_swarm_linked_run(&run.id)? {
            bail!("only an agent of yours can be retried or continued from its chat");
        }
        let by = p["by"].as_str().filter(|b| !b.is_empty()).unwrap_or("owner");
        let out = match p["action"].as_str().unwrap_or("") {
            "retry_now" => {
                self.cancel_limit_retry(&run, None)?;
                let (turn, _) = self.retry_run(&run.id, &run.title, Self::by_owner(by))?;
                json!({"turn": turn.id})
            }
            "retry_at" => {
                let at = p["at_ms"].as_i64().ok_or_else(|| anyhow!("missing integer parameter at_ms"))?;
                let now = crate::daemon::now();
                if at > now + 8 * 86_400_000 {
                    bail!("a retry can wait at most eight days");
                }
                if crate::daemon::ACTIVE.contains(&run.status.as_str()) {
                    bail!("{} is working already", run.title);
                }
                {
                    let store = self.store.lock().unwrap();
                    ensure(&store.conn)?;
                    store.conn.execute("INSERT OR REPLACE INTO limit_retries(run_id, at_ms, ts, by) VALUES(?1, ?2, ?3, ?4)", rusqlite::params![run.id, at, now, by])?;
                }
                self.emit(Some(&run.task_id), Some(&run.id), "limit_retry", by, "exact", json!({"state": "scheduled", "at_ms": at}))?;
                json!({"scheduled_ms": at})
            }
            "cancel_retry" => json!({"cancelled": self.cancel_limit_retry(&run, Some(by))?}),
            // Another group allowed from the card: the task may use it from now
            // on, and its next turn goes at once to the account of the same agent Continuity's path
            // picks there, when one is available.
            "allow_group" => {
                if !Self::by_owner(by) {
                    bail!("only you can allow another group for a task");
                }
                let group = p["group"].as_str().filter(|g| !g.is_empty()).ok_or_else(|| anyhow!("missing string parameter group"))?;
                let (groups, accounts) = {
                    let store = self.store.lock().unwrap();
                    let mut ids = crate::account_groups::switch_groups(&store.conn, &run.task_id)?;
                    if !ids.iter().any(|g| g == group) { ids.push(group.to_string()); }
                    let kept = crate::account_groups::set_task_groups(&store.conn, &run.task_id, &ids)?;
                    // Named accounts would keep the new group's out: its accounts join them.
                    let accounts = match crate::account_groups::task_accounts(&store.conn, &run.task_id)? {
                        Some(mut named) => {
                            for id in crate::account_groups::members(&store.conn, group)? { if !named.contains(&id) { named.push(id); } }
                            crate::account_groups::set_task_accounts(&store.conn, &run.task_id, Some(&named))?
                        }
                        None => None,
                    };
                    (kept, accounts)
                };
                self.emit(Some(&run.task_id), None, "account_switch_policy", "user", "exact", json!({"groups": groups, "accounts": accounts}))?;
                let moved = match crate::handoff::same_agent_target(self, &run) {
                    Some(t) if !crate::daemon::ACTIVE.contains(&run.status.as_str()) || crate::handoff::WAITING.contains(&run.status.as_str()) => {
                        let a = json!({"action": "continue", "agent": run.id, "profile": t.profile_id, "harness": t.harness});
                        let (successor, label) = self.continue_run(&a, &run.title, true)?;
                        self.cancel_limit_retry(&run, None)?;
                        json!({"successor": successor.id, "label": label})
                    }
                    _ => Value::Null,
                };
                json!({"groups": groups, "accounts": accounts, "moved": moved})
            }
            "continue" => {
                // Already there (a move Continuity made meanwhile): nothing to do.
                if let Some(pid) = p["profile"].as_str().filter(|pid| run.profile_id.as_deref() == Some(*pid)) {
                    crate::account_groups::require_usable(&self.store.lock().unwrap().conn, pid)?;
                    return Ok(json!({"same": run.id, "label": ""}));
                }
                if crate::daemon::ACTIVE.contains(&run.status.as_str()) && !crate::handoff::WAITING.contains(&run.status.as_str()) {
                    bail!("{} is still working; stop it first", run.title);
                }
                // An account outside the task's allowed set, picked on the card, is allowed for
                // this task first; only the owner's own pick may do that.
                if p["allow"] == true {
                    if !Self::by_owner(by) {
                        bail!("only you can allow another account for a task");
                    }
                    let pid = p["profile"].as_str().filter(|x| !x.is_empty()).ok_or_else(|| anyhow!("missing string parameter profile"))?;
                    let (groups, accounts) = crate::account_groups::allow_account_for_task(&self.store.lock().unwrap().conn, &run.task_id, pid)?;
                    self.emit(Some(&run.task_id), None, "account_switch_policy", "user", "exact", json!({"groups": groups, "accounts": accounts}))?;
                }
                let a = json!({"action": "continue", "agent": run.id, "profile": p["profile"], "harness": p["harness"], "model": p["model"]});
                let (successor, label) = self.continue_run(&a, &run.title, Self::by_owner(by))?;
                self.cancel_limit_retry(&run, None)?;
                json!({"successor": successor.id, "label": label})
            }
            other => bail!("unknown limit action {other}"),
        };
        self.recheck_open_proposals()?;
        Ok(out)
    }

    /// Drops a scheduled retry; said in the chat when the owner cancelled it (`by`).
    fn cancel_limit_retry(&self, run: &Run, by: Option<&str>) -> Result<bool> {
        let n = {
            let store = self.store.lock().unwrap();
            ensure(&store.conn)?;
            store.conn.execute("DELETE FROM limit_retries WHERE run_id=?1", [&run.id])?
        };
        if n > 0 {
            self.emit(Some(&run.task_id), Some(&run.id), "limit_retry", by.unwrap_or("daemon"), "exact", json!({"state": "cancelled"}))?;
        }
        Ok(n > 0)
    }

    /// Retries whose limit has reset (B5): the turn that did not finish is sent again. One that
    /// can no longer be done (the agent is gone, working, or was continued elsewhere) is dropped.
    pub(crate) fn run_due_limit_retries(self: &Arc<Self>) -> Result<()> {
        let due: Vec<(String, i64)> = {
            let store = self.store.lock().unwrap();
            ensure(&store.conn)?;
            let mut stmt = store.conn.prepare("SELECT run_id, ts FROM limit_retries WHERE at_ms<=?1")?;
            let rows = stmt.query_map([crate::daemon::now()], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for (run_id, since) in due {
            self.store.lock().unwrap().conn.execute("DELETE FROM limit_retries WHERE run_id=?1", [&run_id])?;
            let Ok(run) = self.run(&run_id) else { continue };
            let sent_since = self.store.lock().unwrap().turns(&run.id)?.iter().any(|t| t.started_ms > since);
            if sent_since || run.status == "handed_off" {
                self.emit(Some(&run.task_id), Some(&run.id), "limit_retry", "daemon", "exact", json!({"state": "dropped", "why": "it was sent again or continued since"}))?;
                continue;
            }
            match self.retry_run(&run.id, &run.title, false) {
                Ok(_) => self.emit(Some(&run.task_id), Some(&run.id), "limit_retry", "daemon", "exact", json!({"state": "sent"}))?,
                Err(e) => self.emit(Some(&run.task_id), Some(&run.id), "limit_retry", "daemon", "exact", json!({"state": "dropped", "why": e.to_string()}))?,
            };
        }
        Ok(())
    }

    /// What can be done, best first: another account (signed in) or the same account again for a
    /// limit or a sign-in; a retry for a failure; a stop or a question for one that is stuck.
    fn trouble_offers(&self, run: &Run, kind: &str) -> Vec<Value> {
        let mut offers = Vec::new();
        match kind {
            "limit" | "signed_out" => {
                for (id, name, harness) in self.other_accounts(run) {
                    offers.push(json!({"action": "continue", "profile": id, "harness": harness, "label": format!("Continue on {name}")}));
                }
                // The task's own accounts that are off are shown dimmed with why, and can't be
                // chosen (AC-313); accounts outside its set are never offered (AC-326).
                for (id, name, harness, why) in self.off_accounts_in_set(run) {
                    offers.push(json!({"action": "continue", "profile": id, "harness": harness, "label": format!("Continue on {name}"), "unusable": why}));
                }
                if kind == "limit" {
                    offers.push(json!({"action": "retry", "label": "Retry later on the same account"}));
                }
            }
            "failed" => offers.push(json!({"action": "retry", "label": "Retry"})),
            _ => {
                offers.push(json!({"action": "message", "label": "Ask what it is doing"}));
                offers.push(json!({"action": "stop", "label": "Stop it"}));
            }
        }
        offers
    }

    /// The limit card's one button and its select: `next` is the account
    /// Continuity's own path would pick, inside the task's allowed set (`switch_targets`, the same
    /// order a move takes by itself), and `accounts` is every account as the Accounts section
    /// draws it, under its groups and providers, each with what keeps it from being picked and
    /// `outside` when it is not in the task's allowed set; `groups` says which groups are
    /// `allowed`. When nothing in the set is available, `why` says so ("No other account this task may
    /// use (in Work) is on.") and there is no `next`: the card then offers the accounts outside the
    /// set too, another group, a local model, or the wait for the reset.
    pub(crate) fn limit_choices(&self, run: &Run) -> Value {
        let next = crate::handoff::switch_targets(self, run).into_iter().find(|t| t.difference.is_none() && t.profile_id.is_some());
        let mine = run.profile_id.clone().unwrap_or_default();
        let (all_groups, set, rows) = {
            let store = self.store.lock().unwrap();
            let conn = &store.conn;
            let all = crate::account_groups::groups(conn).unwrap_or_default();
            let set = crate::account_groups::switch_groups(conn, &run.task_id).unwrap_or_default();
            let named = crate::account_groups::task_accounts(conn, &run.task_id).ok().flatten();
            let mut profiles: Vec<crate::store::Profile> = store.profiles().unwrap_or_default().into_iter()
                .filter(|p| ["claude", "codex", "opencode"].contains(&p.harness.as_str()) && p.id != crate::continuity::LOCAL_CODEX_PROFILE).collect();
            profiles.sort_by_key(|p| (!p.is_system, p.created_ms));
            // The task's allowed set, and every other account too, marked `outside` (with no allowed account available, the card's select also offers the accounts
            // outside the task's groups; picking one allows it for the task).
            let rows: Vec<(crate::store::Profile, crate::account_groups::Group, bool, bool)> = profiles.into_iter()
                .filter_map(|p| crate::account_groups::group_of(conn, &p.id).ok().map(|g| (p, g)))
                .map(|(p, g)| {
                    let inside = set.contains(&g.id) && (p.id == mine || named.as_ref().is_none_or(|ids| ids.contains(&p.id)));
                    let on = crate::account_groups::account_enabled(conn, &p.id).unwrap_or(true);
                    (p, g, on, inside)
                })
                .collect();
            (all, set, rows)
        };
        let accounts: Vec<Value> = rows.into_iter().map(|(p, g, on, inside)| {
            let current = p.id == mine;
            // An account that is off is never read, not even its sign-in (AC-324).
            let installed = crate::adapters::resolve_program(&p.harness).is_some();
            let signed_in = on && g.enabled && !current && installed && self.profile_status(&p.id).map(|s| s["logged_in"] == true).unwrap_or(false);
            let provider = match p.harness.as_str() { "claude" => "anthropic", "codex" => "openai", _ => "local" };
            let name = p.name.clone();
            json!({"id": p.id, "name": name, "account": p.account, "words": crate::account_groups::account_words(&p), "provider": provider, "harness": p.harness, "group_id": g.id,
                   "enabled": on, "installed": installed, "signed_in": signed_in, "current": current, "outside": !inside,
                   "tip": p.account.as_ref().map(|shown| shown["tip"].clone()),
                   "next": next.as_ref().and_then(|t| t.profile_id.as_deref()) == Some(p.id.as_str())})
        }).collect();
        let groups: Vec<Value> = all_groups.iter().map(|g| json!({"id": g.id, "name": g.name, "enabled": g.enabled, "allowed": set.contains(&g.id)})).collect();
        let next = next.map(|t| {
            let pid = t.profile_id.clone().unwrap_or_default();
            let (group, words) = { let store = self.store.lock().unwrap(); (crate::account_groups::group_of(&store.conn, &pid).map(|g| g.name).unwrap_or_default(), crate::account_groups::words_for(&store.conn, &pid)) };
            json!({"profile": pid, "harness": t.harness, "group": group, "account": words})
        });
        let why = if next.is_none() { Value::String(crate::handoff::lost_account_why(self, run)) } else { Value::Null };
        json!({"next": next, "groups": groups, "grouped": all_groups.len() > 1, "accounts": accounts, "why": why})
    }

    /// Signed-in accounts other than the run's, on its harness first. Never one with an API key: the
    /// owner picks that from the limit card's list (AC-350).
    pub(crate) fn other_accounts(&self, run: &Run) -> Vec<(String, String, String)> {
        let family = crate::daemon::profile_harness(&run.harness).to_string();
        let mine = run.profile_id.clone().unwrap_or_else(|| format!("system-{family}"));
        let mut profiles: Vec<crate::store::Profile> = self.store.lock().unwrap().profiles().unwrap_or_default().into_iter().filter(|p| p.id != mine && ["claude", "codex", "opencode"].contains(&p.harness.as_str())).collect();
        profiles.sort_by_key(|p| (p.harness != family, !p.is_system, p.created_ms));
        // Only accounts the task may move to: usable, in its groups (AC-313, AC-322). The sign-in
        // read never runs on one that is off (AC-324).
        profiles
            .into_iter()
            .filter(|p| crate::account_groups::usable_for_task(&self.store.lock().unwrap().conn, &run.task_id, &p.id))
            .filter(|p| crate::adapters::resolve_program(&p.harness).is_some() && self.signed_in_for_automatic_use(&p.id))
            .take(3)
            .map(|p| { let name = crate::account_groups::account_words(&p); (p.id, name, p.harness) })
            .collect()
    }

    /// Accounts in the task's allowed set (its groups, and its accounts when it names them) that
    /// are off or in a group that is off, with the picker's words ("Work is off", "Off").
    pub(crate) fn off_accounts_in_set(&self, run: &Run) -> Vec<(String, String, String, String)> {
        let mine = run.profile_id.clone().unwrap_or_default();
        let store = self.store.lock().unwrap();
        let conn = &store.conn;
        let groups = crate::account_groups::switch_groups(conn, &run.task_id).unwrap_or_default();
        let named = crate::account_groups::task_accounts(conn, &run.task_id).ok().flatten();
        let mut profiles: Vec<crate::store::Profile> = store.profiles().unwrap_or_default().into_iter()
            .filter(|p| p.id != mine && ["claude", "codex", "opencode"].contains(&p.harness.as_str())).collect();
        profiles.sort_by_key(|p| (!p.is_system, p.created_ms));
        profiles.into_iter()
            .filter(|p| crate::account_groups::group_of(conn, &p.id).is_ok_and(|g| groups.contains(&g.id)))
            .filter(|p| named.as_ref().is_none_or(|ids| ids.contains(&p.id)))
            .filter_map(|p| crate::account_groups::picker_notice(conn, &p.id).ok().flatten().map(|why| { let name = crate::account_groups::account_words(&p); (p.id, name, p.harness, why) }))
            .take(3)
            .collect()
    }

    /// What Overseer reads about an agent in trouble, for its turn.
    pub(crate) fn trouble_item(&self, run_id: &str, kinds: &[&str]) -> Result<Option<Value>> {
        let run = self.run(run_id)?;
        let rows: Vec<(String, String)> = {
            let store = self.store.lock().unwrap();
            ensure(&store.conn)?;
            let mut stmt = store.conn.prepare("SELECT kind, reason FROM overseer_trouble WHERE run_id=?1 ORDER BY ts DESC")?;
            let rows = stmt.query_map([run_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        let Some((kind, reason)) = rows.into_iter().find(|(k, _)| kinds.contains(&k.as_str())) else { return Ok(None) };
        let account = run.profile_id.as_deref().and_then(|p| self.profile(p).ok()).map(|p| p.name);
        let others: Vec<Value> = self.other_accounts(&run).into_iter().map(|(id, name, harness)| json!({"id": id, "name": name, "harness": harness})).collect();
        Ok(Some(json!({"id": run.id, "title": run.title, "status": run.status, "kind": kind, "reason": reason, "harness": run.harness, "model": run.model, "account": account, "other_accounts": others, "offers": self.trouble_offers(&run, &kind).into_iter().filter(|o| o["unusable"].is_null()).collect::<Vec<_>>()})))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reasons_are_plain() {
        let (k, r) = plain(Some("rate_limit"), "API Error: Request rejected (429) · rate limited", "turn reported failure; last error [rate_limit]: API Error: Request rejected (429) · rate limited");
        assert_eq!((k, r.as_str()), ("limit", "reached its account's usage limit"));
        let (k, r) = plain(Some("quota"), "Claude usage limit reached. Your limit will reset at 5pm.", "");
        // The reset is the meter's (meter_reset), never read from the words.
        assert_eq!((k, r.as_str()), ("limit", "reached its account's usage limit"));
        // Words that sound like a limit or a sign-in are not one without the typed kind.
        assert_eq!(plain(Some("other"), "You've hit your usage limit", "").0, "failed");
        assert_eq!(plain(Some("other"), "Not logged in · Please run /login", "").0, "failed");
        let (k, r) = plain(Some("auth"), "Failed to authenticate: OAuth session expired", "");
        assert_eq!(k, "signed_out");
        assert!(!r.contains("OAuth"), "{r}");
        let (k, r) = plain(None, "", "turn reported failure; last error [turn_failed]: Migration failed: relation users_v2 does not exist");
        assert_eq!((k, r.as_str()), ("failed", "failed: Migration failed: relation users_v2 does not exist"));
        assert_eq!(plain_from_exit("turn reported failure; last error [rate_limit]: API Error: Request rejected (429) · rate limited").1, "reached its account's usage limit");
        assert_eq!(plain_from_exit("exit code 3").1, "failed: exit code 3");
        assert_eq!(clean("HTTP 503 Service Unavailable {\"type\":\"error\"}"), "Service Unavailable");
        assert_eq!(clean("stream error: 500 Internal Server Error"), "stream error: Internal Server Error");
    }

    /// B5: when a usage limit lifts, from the harness's own words and its limit meters.
    #[test]
    fn limit_meters_say_when_a_blocked_account_resets() {
        // Claude's rejected rate_limit_event (seconds).
        assert_eq!(meter_reset(&json!({"rate_limit_info": {"status": "rejected", "resetsAt": 1_800_003_600}})), Some(1_800_003_600_000));
        assert_eq!(meter_reset(&json!({"rate_limit_info": {"status": "allowed", "resetsAt": 1_800_003_600}})), None, "not blocked");
        assert_eq!(meter_reset(&json!({"rate_limit_info": {"status": "rejected", "unifiedWindows": {
            "five_hour": {"utilization": 1.0, "resetsAt": 1_800_003_600}, "seven_day": {"utilization": 0.4, "resetsAt": 1_800_500_000}}}})), Some(1_800_003_600_000));
        // Codex's windows (app-server camelCase and exec snake_case): only a full one blocks.
        assert_eq!(meter_reset(&json!({"rate_limits": {"primary": {"usedPercent": 100, "resetsAt": 1_800_003_600}, "secondary": {"usedPercent": 40, "resetsAt": 1_800_500_000}}})), Some(1_800_003_600_000));
        assert_eq!(meter_reset(&json!({"rate_limits": {"primary": {"used_percent": 100.0, "resets_at": 1_800_003_600}}})), Some(1_800_003_600_000));
        assert_eq!(meter_reset(&json!({"rate_limits": {"primary": {"usedPercent": 80, "resetsAt": 1_800_003_600}}})), None);
    }
}
