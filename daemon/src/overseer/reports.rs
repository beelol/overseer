//! Every finish gets back to the owner. When an agent's run ends (done, failed or stopped)
//! the daemon records an owed report, durably, keyed by the run and the moment it ended, so each
//! finish is owed exactly once and survives a restart. A report is cleared only when it is in
//! Overseer's conversation:
//!
//! - Overseer's model writes it: due reports within a few seconds become one turn of Overseer's
//!   (with the AC-238 check-in of finished work), and the report is settled when that turn put an
//!   Overseer message in the conversation;
//! - otherwise the daemon writes a plain factual summary itself, as Overseer: when there is no
//!   model to run (no conversation run yet, the daily cap, a run parked on its connection, a turn
//!   that failed or wrote nothing), or when Overseer stays busy past `WAIT_MS`.
//!
//! A follow-up that starts the agent again within the grace period means it was not finished; an
//! agent the owner is looking at when it finishes gets no message (they saw it). A sweep finds
//! ends the event loop missed (the daemon restarting between the end and its event).

use crate::daemon::{Daemon, ACTIVE};
use anyhow::Result;
use serde_json::{json, Value};
use std::sync::Arc;

/// Reports due within this window are one message.
pub const BATCH_MS: i64 = 5000;
pub const BATCH_MAX: usize = 12;
/// How long a due report may wait for a busy Overseer (or its unfinished turn) before the daemon
/// writes it itself.
pub const WAIT_MS: i64 = 3 * 60 * 1000;
/// How often the sweep for missed ends reads the store.
const SWEEP_EVERY_MS: i64 = 10_000;
/// A turn's last words reach the conversation through the event loop just after its run ends.
const SETTLE_MS: i64 = 2500;
/// After a turn that could not start, the next try.
pub(super) const RETRY_MS: i64 = 3000;
pub(super) static RETRY_AFTER: std::sync::Mutex<i64> = std::sync::Mutex::new(0);
const SINCE: &str = "overseer.reports_since_ms";
/// What one report's facts take of the prompt, at most.
const FINAL_CHARS: usize = 600;

/// A finish's outcome in the owner's words.
fn outcome(status: &str) -> &'static str {
    match status {
        "completed" => "finished",
        "failed" => "failed",
        _ => "stopped",
    }
}

/// The first sentence (or line) of an agent's final message, bounded.
fn gist(text: &str, chars: usize) -> String {
    let text = text.trim();
    let line = text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#') && !l.starts_with("```")).unwrap_or("");
    let line = line.trim_start_matches(['-', '*', ' ']);
    let end = line.char_indices().find(|(i, c)| matches!(c, '.' | '!' | '?') && line[*i + c.len_utf8()..].starts_with(' ')).map(|(i, c)| i + c.len_utf8()).unwrap_or(line.len());
    let s = &line[..end];
    if s.chars().count() <= chars {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(chars).collect::<String>().trim_end())
    }
}

/// The plain summary the daemon writes when Overseer's model does not: one line per finish.
pub fn plain_lines(facts: &[Value]) -> String {
    let line = |f: &Value| -> String {
        let title = f["title"].as_str().unwrap_or("An agent");
        let mut s = match f["status"].as_str().unwrap_or("") {
            "completed" => {
                let g = f["final"].as_str().map(|t| gist(t, 180)).filter(|g| !g.is_empty());
                match g {
                    Some(g) => format!("**{title}** finished: {}", g.trim_end_matches('.')),
                    None => format!("**{title}** finished"),
                }
            }
            "failed" => format!("**{title}** failed: {}", f["why"].as_str().unwrap_or("its harness stopped with an error").trim_end_matches('.')),
            _ => format!("**{title}** stopped{}", f["why"].as_str().filter(|w| !w.is_empty()).map(|w| format!(" ({w})")).unwrap_or_default()),
        };
        s.push('.');
        if let Some(n) = f["changed"].as_u64().filter(|n| *n > 0) {
            s.push_str(&format!(" {n} file{} changed.", if n == 1 { "" } else { "s" }));
        }
        if let Some(t) = f["tests"].as_object() {
            s.push_str(&format!(" `{}` {}.", t.get("command").and_then(Value::as_str).unwrap_or("tests"), if t.get("ok") == Some(&json!(true)) { "passed" } else { "failed" }));
        }
        s.push_str(&format!(" {}", f["next"].as_str().unwrap_or("Nothing needed.")));
        s
    };
    let line = |f: &Value| -> String {
        if f["lookup"].is_object() { super::lookups::plain_line(f) } else { line(f) }
    };
    match facts.len() {
        1 => line(&facts[0]),
        n => format!("{n} agents ended:\n{}", facts.iter().map(|f| format!("- {}", line(f))).collect::<Vec<_>>().join("\n")),
    }
}

impl Daemon {
    fn reports_since(&self) -> i64 {
        if let Some(t) = crate::continuity::meta_get(self, SINCE).and_then(|v| v.parse().ok()) {
            return t;
        }
        // From the first time this daemon owes reports: history before it is not reported now.
        let now = crate::daemon::now();
        let _ = self.store.lock().unwrap().conn.execute("INSERT OR IGNORE INTO meta(key, value) VALUES(?1, ?2)", rusqlite::params![SINCE, now.to_string()]);
        crate::continuity::meta_get(self, SINCE).and_then(|v| v.parse().ok()).unwrap_or(now)
    }

    /// Whether a finish of this run is the owner's news: a top-level agent or swarm director
    /// (workers report to their director; watchers and Overseer's own runs never do) whose task
    /// is not archived.
    fn reportable(&self, run: &crate::store::Run) -> bool {
        if run.parent_run_id.is_some() || !matches!(self.run_role(&run.id).as_str(), "agent" | "swarm_director") {
            return false;
        }
        self.task(&run.task_id).map(|t| t.archived_ms.is_none()).unwrap_or(false)
    }

    /// The owner is looking at this agent in a focused window (AC-129's focus): they saw it end.
    fn watched(&self, run_id: &str) -> bool {
        self.gateway.focus.lock().unwrap().values().any(|r| r == run_id)
    }

    /// A run ended: one report is owed for this end, once (its end time is the key).
    pub fn owe_report(&self, run_id: &str, status: &str) -> Result<()> {
        if !matches!(status, "completed" | "failed" | "interrupted") {
            return Ok(());
        }
        let Ok(run) = self.run(run_id) else { return Ok(()) };
        if !matches!(run.status.as_str(), "completed" | "failed" | "interrupted") || !self.reportable(&run) {
            return Ok(());
        }
        let now = crate::daemon::now();
        let ended = run.ended_ms.unwrap_or(now);
        // A lookup's report answers the owner's question: due at once, watched or not, no check-in.
        let lookup = self.lookup_question(run_id).is_some();
        let due = if lookup { ended } else { ended + self.grace_ms() };
        let watched = !lookup && self.watched(run_id);
        // Whether its report's turn also checks the finished work (AC-238), as the cadence said
        // when it ended: check-ins off still tells the owner, without a check-in.
        let checked = !lookup && status == "completed" && self.cadence_of(run_id) != super::checkin::Cadence::Off;
        let store = self.store.lock().unwrap();
        // A cadence check-in queued by the same turn's end waits for this report's turn and rides
        // it (run_due_check_ins holds it back): one turn, one message, for one end.
        store.conn.execute(
            "INSERT OR IGNORE INTO owed_reports(run_id, ended_ms, status, due_ms, created_ms, state, settled_ms, how, checked) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![run_id, ended, run.status, due, now, if watched { "quiet" } else { "owed" }, if watched { Some(now) } else { None }, if watched { Some("watched") } else { None }, checked],
        )?;
        Ok(())
    }

    /// The agent started another turn at `started_ms`: an end before it, still in its grace
    /// period, was not a finish. An end after it is that turn's own and stays owed: the event loop
    /// can read an end late, when the run's end time is already the next turn's (a queued briefing
    /// starts one at once), and that turn's start then comes after it.
    pub fn report_continued(&self, run_id: &str, started_ms: i64) -> Result<()> {
        self.store.lock().unwrap().conn.execute("UPDATE owed_reports SET state='continued', settled_ms=?2, how='continued' WHERE run_id=?1 AND state='owed' AND ended_ms<=?3", rusqlite::params![run_id, crate::daemon::now(), started_ms])?;
        Ok(())
    }

    /// Ends the event loop never saw (the daemon stopped between an end and its event, or a run
    /// was ended while it was down) are owed too.
    fn sweep_missed_ends(&self) -> Result<()> {
        {
            static LAST: std::sync::Mutex<i64> = std::sync::Mutex::new(0);
            let now = crate::daemon::now();
            let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
            if now - *last < SWEEP_EVERY_MS && *last != 0 {
                return Ok(());
            }
            *last = now;
        }
        let since = self.reports_since();
        let missed: Vec<(String, String)> = {
            let store = self.store.lock().unwrap();
            let mut stmt = store.conn.prepare(
                "SELECT r.id, r.status FROM runs r WHERE r.parent_run_id IS NULL AND r.status IN ('completed','failed','interrupted') AND r.ended_ms > ?1
                   AND NOT EXISTS(SELECT 1 FROM owed_reports o WHERE o.run_id=r.id AND o.ended_ms=r.ended_ms)",
            )?;
            let rows = stmt.query_map([since], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        for (run, status) in missed {
            self.owe_report(&run, &status)?;
        }
        Ok(())
    }

    /// The facts of one end, from the daemon's own records: what the agent said last, what it
    /// changed, its last test run, why it failed or stopped.
    fn report_facts(&self, run_id: &str, status: &str) -> Value {
        let Ok(run) = self.run(run_id) else { return json!({"agent": run_id, "title": run_id, "status": status}) };
        let final_message: String = {
            let store = self.store.lock().unwrap();
            store.conn.query_row("SELECT json_extract(payload, '$.text') FROM events WHERE run_id=?1 AND kind='output' AND json_extract(payload, '$.role')='assistant' ORDER BY seq DESC LIMIT 1", [run_id], |r| r.get::<_, Option<String>>(0)).ok().flatten().unwrap_or_default()
        };
        let final_message = super::bound(&crate::redact::redact(&final_message), FINAL_CHARS);
        let changed = self.digest(run_id).map(|d| d.changed_total).unwrap_or(0);
        let tests = if status == "completed" { self.last_test_run(run_id).ok().flatten().map(|mut t| { t["output"] = json!(""); t }) } else { None };
        let why = match status {
            "failed" => Some(super::trouble::plain_from_exit(run.exit_reason.as_deref().unwrap_or("")).1.trim_start_matches("failed: ").trim_start_matches("failed").trim().to_string()).filter(|w| !w.is_empty()),
            "interrupted" => run.exit_reason.as_deref().map(|r| if r.contains("by user") { "stopped by you or Overseer".to_string() } else { super::trouble::plain_from_exit(r).1 }),
            _ => None,
        };
        let asks = status == "completed" && final_message.trim_end().ends_with('?');
        let next = match status {
            "completed" if asks => "Needs you: it asked you a question.",
            "completed" if tests.as_ref().is_some_and(|t| t["ok"] == false) => "Needs you: its tests fail.",
            "completed" => "Nothing needed.",
            "failed" => "Needs you: retry it or continue it on another account.",
            _ => "Nothing needed unless you want it resumed.",
        };
        let mut facts = json!({"agent": run_id, "title": run.title, "status": status, "outcome": outcome(status), "final": final_message, "changed": changed, "tests": tests, "why": why, "next": next});
        let lookup = self.lookup_facts(run_id);
        if lookup.is_object() {
            facts["lookup"] = lookup;
        }
        facts
    }

    /// The daemon writes the reports itself, as Overseer, in one message.
    fn post_plain_reports(&self, rows: &[(String, i64, String)], how: &str) -> Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        let facts: Vec<Value> = rows.iter().map(|(run, _, status)| self.report_facts(run, status)).collect();
        let text = plain_lines(&facts);
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let card = json!({"kind": "finish_report", "agents": rows.iter().map(|r| r.0.clone()).collect::<Vec<_>>(), "plain": true, "why": how});
        let msg = self.append_session_message(&sid, "overseer", None, &text, Some(&card))?;
        self.settle_reports(rows, how, msg["id"].as_str())
    }

    fn settle_reports(&self, rows: &[(String, i64, String)], how: &str, message: Option<&str>) -> Result<()> {
        let now = crate::daemon::now();
        let store = self.store.lock().unwrap();
        for (run, ended, _) in rows {
            store.conn.execute("UPDATE owed_reports SET state='delivered', settled_ms=?3, how=?4, message_id=?5 WHERE run_id=?1 AND ended_ms=?2 AND state IN ('owed','turn')", rusqlite::params![run, ended, now, how, message])?;
            super::lookups::answered(&store.conn, run)?;
        }
        Ok(())
    }

    fn reports_in(&self, state: &str) -> Result<Vec<(String, i64, String, i64, Option<i64>)>> {
        let store = self.store.lock().unwrap();
        let mut stmt = store.conn.prepare("SELECT run_id, ended_ms, status, due_ms, turn_ms FROM owed_reports WHERE state=?1 ORDER BY due_ms, ended_ms")?;
        let rows = stmt.query_map([state], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// The session's tick: settle the report turns that ended, then deliver what is due.
    pub fn deliver_owed_reports(self: &Arc<Self>) -> Result<()> {
        self.sweep_missed_ends()?;
        let now = crate::daemon::now();
        let session = self.overseer_session()?;
        let overseer = session["run_id"].as_str().and_then(|r| self.run(r).ok());
        let busy = overseer.as_ref().is_some_and(|r| ACTIVE.contains(&r.status.as_str()));
        let parked = overseer.as_ref().is_some_and(|r| matches!(r.status.as_str(), crate::handoff::WAITING_FOR_CONNECTION | crate::handoff::WAITING_FOR_MEMORY));

        // Reports handed to a turn of Overseer's: settled when it ended (or the daemon restarted
        // under it). Its message in the conversation is the report; with none, the daemon writes it.
        let in_turn = self.reports_in("turn")?;
        if !in_turn.is_empty() {
            let started = in_turn.iter().filter_map(|r| r.4).min().unwrap_or(now);
            let ended = !busy && now - started >= SETTLE_MS && overseer.as_ref().and_then(|r| r.ended_ms).is_none_or(|t| now - t >= SETTLE_MS);
            let rows: Vec<(String, i64, String)> = in_turn.iter().map(|r| (r.0.clone(), r.1, r.2.clone())).collect();
            if ended || parked || now - started > WAIT_MS {
                let sid = session["id"].as_str().unwrap_or_default().to_string();
                let said: Option<String> = {
                    use rusqlite::OptionalExtension;
                    let store = self.store.lock().unwrap();
                    store.conn.query_row("SELECT id FROM overseer_messages WHERE session_id=?1 AND source='overseer' AND ts>=?2 AND (card IS NULL OR NOT json_valid(card) OR json_extract(card,'$.kind') IS NOT 'finish_report') ORDER BY seq DESC LIMIT 1", rusqlite::params![sid, started], |r| r.get(0)).optional()?
                };
                match said {
                    Some(id) if ended => self.settle_reports(&rows, "overseer", Some(&id))?,
                    _ => self.post_plain_reports(&rows, if ended { "the turn wrote no report" } else { "Overseer's turn did not end in time" })?,
                }
            }
            return Ok(());
        }

        // A job whose action failed takes the tick first (jobs.rs): Overseer acts again.
        if self.follow_through_jobs(&session, busy, parked)? {
            return Ok(());
        }

        // What is due, oldest first; one message (and one turn) takes a batch.
        let due: Vec<(String, i64, String, i64)> = self.reports_in("owed")?.into_iter().filter(|r| r.3 <= now).map(|r| (r.0, r.1, r.2, r.3)).take(BATCH_MAX).collect();
        if due.is_empty() {
            return Ok(());
        }
        // The owner is looking at it now: they see it end, no message.
        let mut rows = Vec::new();
        for (run, ended, status, due_ms) in due {
            if self.watched(&run) && self.lookup_question(&run).is_none() {
                self.store.lock().unwrap().conn.execute("UPDATE owed_reports SET state='quiet', settled_ms=?3, how='watched' WHERE run_id=?1 AND ended_ms=?2", rusqlite::params![run, ended, now])?;
            } else {
                rows.push((run, ended, status, due_ms));
            }
        }
        if rows.is_empty() {
            return Ok(());
        }
        let oldest = rows.iter().map(|r| r.3).min().unwrap_or(now);
        if now - oldest < BATCH_MS && rows.len() < BATCH_MAX {
            return Ok(());
        }
        let plain_rows: Vec<(String, i64, String)> = rows.iter().map(|r| (r.0.clone(), r.1, r.2.clone())).collect();
        // No model can write it: the daemon says it.
        if session["run_id"].is_null() {
            return self.post_plain_reports(&plain_rows, "no Overseer run yet");
        }
        if parked {
            return self.post_plain_reports(&plain_rows, "Overseer is waiting for its connection");
        }
        if busy {
            // Kept, and delivered when Overseer's turn ends; never lost to a long turn.
            if now - oldest > WAIT_MS {
                return self.post_plain_reports(&plain_rows, "Overseer stayed busy");
            }
            return Ok(());
        }
        if now < *RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner()) {
            return Ok(());
        }
        if self.self_started_today() >= self.cap_of() {
            return self.post_plain_reports(&plain_rows, "at the daily cap");
        }
        let _one_at_a_time = super::session::TURN_START.lock().unwrap_or_else(|e| e.into_inner());
        let session = self.overseer_session()?;
        if session["run_id"].is_null() || session["run_id"].as_str().and_then(|r| self.run(r).ok()).is_some_and(|r| ACTIVE.contains(&r.status.as_str())) {
            return Ok(());
        }
        // One turn: the check-in of finished work (AC-238) where the agent completed and is
        // followed, and the report of every end.
        // The cadence check-ins held back for these ends ride the same turn.
        let mut held: Vec<i64> = Vec::new();
        let mut per: Vec<(String, Vec<String>)> = Vec::new();
        for (run, ended, status) in &plain_rows {
            let cadence: Vec<(i64, String)> = {
                let store = self.store.lock().unwrap();
                let mut stmt = store.conn.prepare("SELECT rowid, reason FROM check_in_queue WHERE run_id=?1 AND reason LIKE 'turn %' ORDER BY rowid")?;
                let rows = stmt.query_map([run], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
                rows
            };
            let mut reasons: Vec<String> = Vec::new();
            for (rowid, reason) in cadence {
                held.push(rowid);
                if !reasons.contains(&reason) {
                    reasons.push(reason);
                }
            }
            let checked: bool = self.store.lock().unwrap().conn.query_row("SELECT checked FROM owed_reports WHERE run_id=?1 AND ended_ms=?2", rusqlite::params![run, ended], |r| r.get(0)).unwrap_or(false);
            if checked {
                reasons.push("finished".to_string());
            }
            reasons.push(format!("{REASON}{status}"));
            match per.iter_mut().find(|(r, _)| r == run) {
                Some((_, rs)) => rs.extend(reasons.into_iter().filter(|x| !x.starts_with(REASON))),
                None => per.push((run.clone(), reasons)),
            }
        }
        let prompt = match self.compose_check_in(&per) {
            Ok(p) => p,
            Err(e) => return self.post_plain_reports(&plain_rows, &format!("the report could not be composed: {e}")),
        };
        let harness = session["harness"].as_str().unwrap_or("claude").to_string();
        let turn_ms = crate::daemon::now();
        // A turn that only answers lookups is the owner's question coming back, not a check-in.
        let only_lookups = plain_rows.iter().all(|(run, _, _)| self.lookup_question(run).is_some());
        let cause = if only_lookups { "lookup" } else { "check_in" };
        match self.overseer_turn_with_cause(&session, &prompt, &harness, session["model"].as_str(), cause) {
            Ok(_) => {
                let store = self.store.lock().unwrap();
                for (run, ended, _) in &plain_rows {
                    store.conn.execute("UPDATE owed_reports SET state='turn', turn_ms=?3 WHERE run_id=?1 AND ended_ms=?2 AND state='owed'", rusqlite::params![run, ended, turn_ms])?;
                }
                for rowid in &held {
                    store.conn.execute("DELETE FROM check_in_queue WHERE rowid=?1", [rowid])?;
                }
                drop(store);
                for (run, reasons) in &per {
                    let checked: Vec<&String> = reasons.iter().filter(|r| !r.starts_with(REASON)).collect();
                    if !checked.is_empty() {
                        let task = self.run(run).ok().map(|r| r.task_id);
                        self.emit(task.as_deref(), Some(run), "check_in_started", "overseer", "exact", json!({"reasons": checked}))?;
                    }
                }
                Ok(())
            }
            // Kept and tried again (a turn that just ended may not take the next one yet); the
            // daemon writes it itself only once it has waited too long.
            Err(e) => {
                drop(_one_at_a_time);
                if now - oldest > WAIT_MS {
                    return self.post_plain_reports(&plain_rows, &format!("Overseer's turn could not start: {e}"));
                }
                *RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner()) = now + RETRY_MS;
                crate::log(&format!("finish reports: Overseer's turn could not start yet: {e:#}"));
                Ok(())
            }
        }
    }

    /// The reports a check-in turn carries: the facts of each end, for Overseer's one message.
    pub(crate) fn report_items(&self, per: &[(String, Vec<String>)]) -> Vec<Value> {
        per.iter()
            .filter_map(|(run, reasons)| reasons.iter().find_map(|r| r.strip_prefix(REASON)).map(|status| self.report_facts(run, status)))
            .collect()
    }
}

/// The queue reason a report rides a check-in turn with: `finish:<status>`.
pub const REASON: &str = "finish:";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plain_report_is_one_line_per_end() {
        let one = plain_lines(&[json!({"title": "Totals", "status": "completed", "final": "Added total() with three tests. npm test passes.", "changed": 2, "tests": {"command": "npm test", "ok": true}, "next": "Nothing needed."})]);
        assert_eq!(one, "**Totals** finished: Added total() with three tests. 2 files changed. `npm test` passed. Nothing needed.");
        let two = plain_lines(&[
            json!({"title": "A", "status": "failed", "why": "its harness exited", "next": "Needs you: retry it."}),
            json!({"title": "B", "status": "interrupted", "why": "stopped by you or Overseer", "next": "Nothing needed unless you want it resumed."}),
        ]);
        assert_eq!(two, "2 agents ended:\n- **A** failed: its harness exited. Needs you: retry it.\n- **B** stopped (stopped by you or Overseer). Nothing needed unless you want it resumed.");
    }

    #[test]
    fn the_gist_is_the_first_sentence() {
        assert_eq!(gist("## Done\nI fixed the bug. Then more.", 100), "I fixed the bug.");
        assert_eq!(gist("Short", 100), "Short");
        assert_eq!(gist("abcdefghij", 4), "abcd…");
    }
}
