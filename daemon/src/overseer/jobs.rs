//! A job Overseer took on is carried through: an action the daemon carried out for it that fails
//! is kept in `overseer_jobs` and handed back to Overseer in a follow-through turn (reports tick).
//! Stop rule: the same typed failure twice in a row, or `MAX_TRIES` failures, is blocked, said once.

use crate::daemon::{now, Daemon};
use crate::server::ProtoError;
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::sync::Arc;

/// The turn Overseer gets to finish a job.
pub const CAUSE: &str = "follow_through";
/// The refusal of an action identical to the one that just failed.
pub const SAME_ACTION_CODE: &str = "same_action_failed";
/// Failures of one job before it is blocked whatever their kinds.
const MAX_TRIES: i64 = 4;
/// After a follow-through turn ends, how long its job waits for what the turn did.
const SETTLE_MS: i64 = 2500;
/// How long a job waits for a busy Overseer before the daemon says it is blocked.
const WAIT_MS: i64 = 10 * 60 * 1000;
/// The actions that are jobs: what Overseer does for the owner, not looking or navigating.
const KINDS: &[&str] = &["start", "message", "redirect", "merge_back", "pull_request", "share", "report"];
/// What makes two actions of one job the same action.
const SAME: &[&str] = &["action", "agent", "repo", "project", "harness", "model", "profile_id", "effort", "permission_mode", "workspace_mode", "prompt", "text"];

/// One kept job, as the tick reads it.
struct Job {
    id: String,
    action: Value,
    code: String,
    words: String,
    tries: i64,
    facts: Value,
    asked: String,
    updated_ms: i64,
    turn_ms: Option<i64>,
}

/// A failure's type and its plain words: a typed refusal's own, else the action's kind alone.
fn typed(kind: &str, e: &anyhow::Error) -> (String, String, Value) {
    match e.downcast_ref::<ProtoError>() {
        Some(t) => {
            let words = t.data["what"].as_str().map(str::to_string).unwrap_or_else(|| t.message.clone());
            (t.code.to_string(), words, t.data.clone())
        }
        None => (format!("{kind}_failed"), String::new(), Value::Null),
    }
}

/// What a card says of a failure: a typed refusal's plain words, without its list for Overseer.
pub fn said(e: &anyhow::Error) -> String {
    let what = e.downcast_ref::<ProtoError>().and_then(|t| t.data["what"].as_str());
    what.map(str::to_string).unwrap_or_else(|| e.to_string())
}

/// Two actions are the same job when they are the same kind for the same agent or the same task.
fn same_job(a: &Value, b: &Value) -> bool {
    let same = |key: &str| a[key].as_str().unwrap_or("") == b[key].as_str().unwrap_or("");
    same("action") && same("agent") && (a["action"] != "start" || (same("prompt") && same("permission_mode")))
}

fn same_action(a: &Value, b: &Value) -> bool {
    SAME.iter().all(|key| a[*key].as_str().unwrap_or("") == b[*key].as_str().unwrap_or(""))
}

/// What the job was, in the owner's words: "start Build folder", "send your message to Phone".
fn doing(a: &Value) -> String {
    let title = a["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("the agent");
    match a["action"].as_str().unwrap_or("") {
        "start" => format!("start {title}"),
        "message" | "redirect" | "share" | "report" => format!("reach {title}"),
        "merge_back" => format!("merge {title}'s work"),
        "pull_request" => format!("open a pull request for {title}"),
        _ => "finish that".to_string(),
    }
}

/// What only the owner can do about a typed failure.
fn needed(code: &str) -> &'static str {
    match code {
        crate::repos::FOLDER_MISSING_CODE | crate::repos::NOT_A_PROJECT_CODE | crate::repos::UNKNOWN_PROJECT_CODE => "Tell me where the project is now, or add its folder again.",
        ACCOUNT_SIGNED_OUT_CODE => "Sign in to that account in Accounts, or name another account.",
        TOOL_NOT_INSTALLED_CODE => "Install it, or name another tool.",
        _ => "Tell me how you want to go on.",
    }
}

/// Typed refusals of a start that cannot work now (session.rs raises them).
pub const ACCOUNT_SIGNED_OUT_CODE: &str = "account_signed_out";
pub const TOOL_NOT_INSTALLED_CODE: &str = "tool_not_installed";
pub const WORKSPACE_UNTRUSTED_CODE: &str = "workspace_untrusted";

/// The one line the chat gets when a job is blocked: what was not done, why, and what is needed.
pub fn blocked_line(action: &Value, code: &str, words: &str) -> String {
    let what = doing(action);
    if words.is_empty() {
        return format!("I could not {what}: it failed the same way twice, so I stopped. {}", needed(code));
    }
    format!("I could not {what}: {}. {}", words.trim_end_matches('.'), needed(code))
}

/// The facts of a job for Overseer's follow-through turn.
fn prompt(job: &Job, valid: &Value) -> Result<String> {
    let facts = json!({"asked": job.asked, "action": job.action, "failure": {"code": job.code, "words": job.words}, "failed_times": job.tries, "valid": valid});
    Ok(format!("{}\nA job you took on for the owner did not go through. It is yours to finish: act again now with propose, changing what failed, from the facts below. The same action unchanged is refused. If only the owner can clear it, say in one plain sentence what you need from them.\n\nJob (JSON):\n{}\n{}\n\nFinish the job.",
        super::session::OPEN, serde_json::to_string_pretty(&facts)?, super::session::CLOSE))
}

impl Daemon {
    fn job_rows(&self, sql_where: &str, session: &str) -> Result<Vec<Job>> {
        let store = self.store.lock().unwrap();
        let sql = format!("SELECT id, action, code, words, tries, facts, asked, updated_ms, turn_ms FROM overseer_jobs WHERE session_id=?1 AND {sql_where} ORDER BY created_ms");
        let mut query = store.conn.prepare(&sql)?;
        let rows = query.query_map([session], |r| {
            Ok(Job { id: r.get(0)?, action: serde_json::from_str(&r.get::<_, String>(1)?).unwrap_or(Value::Null), code: r.get(2)?, words: r.get(3)?, tries: r.get(4)?,
                facts: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or(Value::Null), asked: r.get(6)?, updated_ms: r.get(7)?, turn_ms: r.get(8)? })
        })?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// The open job an action belongs to, if any.
    fn open_job(&self, session: &str, a: &Value) -> Result<Option<Job>> {
        Ok(self.job_rows("state IN ('failed','turn')", session)?.into_iter().find(|job| same_job(&job.action, a)))
    }

    /// The chat a proposal is in. A spoken one is none: its card's row and fix say it (AC-168).
    fn proposal_session(&self, proposal: &str) -> Option<String> {
        let found: Option<(String, Option<String>)> = self.store.lock().unwrap().conn.query_row(
            "SELECT session_id, cause FROM overseer_proposals WHERE id=?1", [proposal], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten();
        found.filter(|(_, cause)| cause.as_deref() != Some("voice")).map(|(session, _)| session)
    }

    fn set_job(&self, id: &str, state: &str) -> Result<()> {
        self.store.lock().unwrap().conn.execute("UPDATE overseer_jobs SET state=?2, updated_ms=?3 WHERE id=?1", rusqlite::params![id, state, now()])?;
        Ok(())
    }

    /// Blocked: the job is closed and the chat says once what is needed from the owner.
    fn block_job(&self, session: &str, job: &Job, code: &str, words: &str) -> Result<()> {
        self.set_job(&job.id, "blocked")?;
        self.append_session_message(session, "overseer", None, &blocked_line(&job.action, code, words), None)?;
        Ok(())
    }

    /// At start: a job whose follow-through turn died with the daemon gets another one.
    pub(crate) fn resume_jobs(&self) -> Result<usize> {
        let resumed = self.store.lock().unwrap().conn.execute("UPDATE overseer_jobs SET state='failed', turn_ms=NULL, updated_ms=?1 WHERE state='turn'", [now()])?;
        Ok(resumed)
    }

    /// An action the daemon carried out for Overseer failed: the job is kept for a follow-through
    /// turn, or blocked by the stop rule.
    pub(crate) fn job_failed(&self, proposal: &str, a: &Value, e: &anyhow::Error) -> Result<()> {
        let kind = a["action"].as_str().unwrap_or("");
        let Some(session) = self.proposal_session(proposal).filter(|_| KINDS.contains(&kind)) else { return Ok(()) };
        let (code, words, data) = typed(kind, e);
        let facts = if data["valid"].is_object() { data["valid"].clone() } else { Value::Null };
        let action = serde_json::to_string(a)?;

        let Some(job) = self.open_job(&session, a)? else {
            let id = format!("j-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
            let asked = self.owner_question(&session)?;
            self.store.lock().unwrap().conn.execute(
                "INSERT INTO overseer_jobs(id, session_id, asked, action, state, code, words, tries, facts, created_ms, updated_ms) VALUES(?1, ?2, ?3, ?4, 'failed', ?5, ?6, 1, ?7, ?8, ?8)",
                rusqlite::params![id, session, asked, action, code, words, facts.to_string(), now()])?;
            return Ok(());
        };

        // The stop rule: the same typed failure twice in a row, or too many failures of any kind.
        let tries = job.tries + 1;
        if job.code == code || tries >= MAX_TRIES {
            let last = Job { action: a.clone(), ..job };
            return self.block_job(&session, &last, &code, &words);
        }
        self.store.lock().unwrap().conn.execute(
            "UPDATE overseer_jobs SET state='failed', action=?2, code=?3, words=?4, tries=?5, facts=?6, updated_ms=?7, turn_ms=NULL WHERE id=?1",
            rusqlite::params![job.id, action, code, words, tries, facts.to_string(), now()])?;
        Ok(())
    }

    /// An action went through: the job it belongs to is done.
    pub(crate) fn job_done(&self, proposal: &str, a: &Value) -> Result<()> {
        let Some(session) = self.proposal_session(proposal) else { return Ok(()) };
        if let Some(job) = self.open_job(&session, a)? {
            self.set_job(&job.id, "done")?;
        }
        Ok(())
    }

    /// In a follow-through turn, an action of the job it was given goes out like the first one did.
    pub(crate) fn job_takes(&self, session: &str, a: &Value) -> bool {
        let jobs = self.job_rows("state='turn'", session).unwrap_or_default();
        jobs.iter().any(|job| same_job(&job.action, a) && a["workspace_mode"].as_str().unwrap_or("") == job.action["workspace_mode"].as_str().unwrap_or(""))
    }

    /// True when the job this action carries on was a lookup: its corrected start is one too.
    pub(crate) fn job_looks_up(&self, session: &str, a: &Value) -> bool {
        let jobs = self.job_rows("state='turn'", session).unwrap_or_default();
        jobs.iter().any(|job| same_job(&job.action, a) && job.action["lookup"].is_object())
    }

    /// The identical action that just failed is refused: no turn and no card is spent on it.
    pub(crate) fn job_refusal(&self, session: &str, a: &Value) -> Option<ProtoError> {
        let job = self.open_job(session, a).ok().flatten()?;
        if !same_action(&job.action, a) {
            return None;
        }
        let why = if job.words.is_empty() { "it did not work".to_string() } else { job.words.clone() };
        let refusal = ProtoError::new(SAME_ACTION_CODE, format!("that exact action just failed ({why}); change what failed before proposing it again"));
        Some(refusal.with_data(json!({"failure": {"code": job.code, "words": job.words}, "valid": job.facts})))
    }

    /// The reports tick's part for jobs: close the ones whose turn ended, then hand the oldest
    /// failed one to a turn of Overseer's. True while a job holds the tick.
    pub(crate) fn follow_through_jobs(self: &Arc<Self>, session: &Value, busy: bool, parked: bool) -> Result<bool> {
        let Some(sid) = session["id"].as_str().map(str::to_string) else { return Ok(false) };
        let at = now();

        // A turn that ended without finishing its job leaves it with the owner.
        let ended_ms = session["run_id"].as_str().and_then(|run| self.run(run).ok()).and_then(|run| run.ended_ms);
        let just_ended = ended_ms.is_some_and(|ended| at - ended < SETTLE_MS);
        for job in self.job_rows("state='turn'", &sid)? {
            let since = job.turn_ms.unwrap_or(job.updated_ms);
            if busy || just_ended || at - since < SETTLE_MS {
                return Ok(true);
            }
            let waits: bool = self.store.lock().unwrap().conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM overseer_proposals WHERE session_id=?1 AND ts>=?2 AND state IN ('open','settling','answering'))", rusqlite::params![sid, since], |r| r.get(0))?;
            let said: bool = self.store.lock().unwrap().conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1 AND source='overseer' AND ts>=?2)", rusqlite::params![sid, since], |r| r.get(0))?;
            if waits || said {
                self.set_job(&job.id, "blocked")?;
            } else {
                self.block_job(&sid, &job, &job.code, &job.words)?;
            }
        }

        let Some(job) = self.job_rows("state='failed'", &sid)?.into_iter().next() else { return Ok(false) };
        let waited = at - job.updated_ms;
        // No model can act on it: the daemon says what is needed.
        let nobody = session["run_id"].is_null() || parked || self.self_started_today() >= self.cap_of();
        if nobody || (busy && waited > WAIT_MS) {
            self.block_job(&sid, &job, &job.code, &job.words)?;
            return Ok(false);
        }
        let backing_off = at < *super::reports::RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner());
        if busy || backing_off {
            return Ok(true);
        }

        let _one_at_a_time = super::session::TURN_START.lock().unwrap_or_else(|e| e.into_inner());
        let under_way = self.overseer_session()?["run_status"].as_str().is_some_and(|status| ["queued", "starting", "running"].contains(&status));
        if under_way {
            return Ok(true);
        }
        let valid = json!({"projects": self.usable_projects().unwrap_or_default(), "accounts": self.usable_accounts()});
        let harness = session["harness"].as_str().unwrap_or("claude").to_string();
        // The job is in its turn before the turn can act on it.
        let text = prompt(&job, &valid)?;
        self.store.lock().unwrap().conn.execute("UPDATE overseer_jobs SET state='turn', turn_ms=?2 WHERE id=?1", rusqlite::params![job.id, now()])?;
        let Err(e) = self.overseer_turn_with_cause(session, &text, &harness, session["model"].as_str(), CAUSE) else { return Ok(true) };

        crate::log(&format!("jobs: Overseer's turn could not start: {e:#}"));
        self.store.lock().unwrap().conn.execute("UPDATE overseer_jobs SET state='failed', turn_ms=NULL WHERE id=?1", [&job.id])?;
        if waited > WAIT_MS {
            self.block_job(&sid, &job, &job.code, &job.words)?;
        } else {
            *super::reports::RETRY_AFTER.lock().unwrap_or_else(|e| e.into_inner()) = at + super::reports::RETRY_MS;
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start(folder: &str) -> Value {
        json!({"action": "start", "repo": folder, "title": "Build folder", "prompt": "Which files does the build folder hold?", "permission_mode": "read-only"})
    }

    #[test]
    fn a_typed_failure_keeps_its_code_and_plain_words_and_an_untyped_one_has_the_kind_alone() {
        let refusal = ProtoError::new(crate::repos::FOLDER_MISSING_CODE, "the project shop-api's folder is no longer at /work/old/shop-api. Projects an agent can start in: web (/work/web).")
            .with_data(json!({"what": "the project shop-api's folder is no longer at /work/old/shop-api", "valid": {"projects": []}}));
        let (code, words, data) = typed("start", &refusal.into());
        assert_eq!((code.as_str(), words.as_str()), ("project_folder_missing", "the project shop-api's folder is no longer at /work/old/shop-api"));
        assert!(data["valid"].is_object());

        let (code, words, _) = typed("start", &anyhow::anyhow!("spawn failed: os error 2"));
        assert_eq!((code.as_str(), words.as_str()), ("start_failed", ""), "an untyped error's text is never the owner's words");
    }

    #[test]
    fn a_carried_out_card_is_done_only_when_nothing_failed() {
        use super::super::session::outcome_of;
        assert_eq!(outcome_of("yes", "Done: started Build folder."), Some("done"));
        assert_eq!(outcome_of("yes", "Partly done: start failed: its folder is gone; sent \"hello\" to Phone."), Some("partly"));
        assert_eq!(outcome_of("yes", "Not done: start failed: its folder is gone."), Some("not_done"));
        assert_eq!(outcome_of("yes", "Waiting on you: Phone is blocked on your permission."), Some("waiting"));
        assert_eq!(outcome_of("no", "Declined."), None, "only a carried-out card has an outcome");
    }

    #[test]
    fn a_corrected_action_is_the_same_job_and_not_the_same_action() {
        let (first, corrected) = (start("/work/old/shop-api"), start("/work/shop-api"));
        assert!(same_job(&first, &corrected), "the same task for the owner");
        assert!(!same_action(&first, &corrected), "in another folder");
        assert!(same_action(&first, &start("/work/old/shop-api")));

        let mut another = start("/work/shop-api");
        another["prompt"] = json!("Delete the build folder.");
        assert!(!same_job(&first, &another), "another task is never carried out as this job");
    }

    #[test]
    fn the_blocked_line_says_what_was_not_done_why_and_what_is_needed() {
        let line = blocked_line(&start("/work/old/shop-api"), crate::repos::FOLDER_MISSING_CODE, "the project shop-api's folder is no longer at /work/old/shop-api");
        assert_eq!(line, "I could not start Build folder: the project shop-api's folder is no longer at /work/old/shop-api. Tell me where the project is now, or add its folder again.");

        let untyped = blocked_line(&json!({"action": "message", "title": "Phone"}), "message_failed", "");
        assert_eq!(untyped, "I could not reach Phone: it failed the same way twice, so I stopped. Tell me how you want to go on.");
    }
}
