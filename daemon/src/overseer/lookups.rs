//! Finds out, changes nothing: a new agent the daemon itself keeps read-only, started in the
//! owner's own turn to answer their question. The daemon carries such a start out at once at
//! every level, never a yes, and records it like any other action. The class comes from the
//! enforced mode of the start alone, never from the words of its task. When the agent ends, its
//! report rides the owed report's turn with the owner's question, so Overseer answers it.

use crate::daemon::Daemon;
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};

/// How a lookup agent is titled, so every list says who sent it and why.
pub const TITLE: &str = "Overseer's lookup: ";
/// How the daemon's words begin when a lookup did not start.
pub const COULD_NOT: &str = "Could not look it up: ";
/// What a started lookup's result tells Overseer's model (an operator note, never shown).
pub const SENT_NOTE: &str = "Say in one short line that you sent it; its report comes back to you, then answer the owner from it.";
/// The principle as the propose tool carries it (Overseer's instructions state it in full).
pub const TOOL_NOTE: &str = "A start with permission_mode read-only made in the owner's own turn starts at once at every level: when answering the owner needs a fact your tools do not hold, send one without asking; its report comes back to you, then answer the owner from it.";
/// What one lookup's report may take of the turn that answers it.
const REPORT_BYTES: usize = 8 * 1024;
/// What the daemon's own fallback line quotes of a report.
const PLAIN_CHARS: usize = 1200;

/// Whether the daemon enforces this start as read-only: the mode it carries and a tool that takes it.
pub fn finds_out(a: &Value) -> bool {
    let read_only = a["permission_mode"].as_str().is_some_and(super::modes::is_read_only);
    let enforced = a["harness"].as_str().is_some_and(|h| super::modes::require_read_only(h).is_ok());

    a["action"] == "start" && read_only && enforced
}

/// A read-only start the daemon refused, in words Overseer passes on; any other error is unchanged.
pub fn refused(a: &Value, owner_asked: bool, e: anyhow::Error) -> anyhow::Error {
    let read_only = a["permission_mode"].as_str().is_some_and(super::modes::is_read_only);
    if !owner_asked || !read_only {
        return e;
    }

    let message = format!("{COULD_NOT}{e}");
    match e.downcast::<crate::server::ProtoError>() {
        Ok(typed) => crate::server::ProtoError { message, ..typed }.into(),
        Err(_) => anyhow::anyhow!(message),
    }
}

/// The reason inside a carried-out proposal's result whose start failed.
fn failure_of(result: &str) -> String {
    let reason = result.trim_start_matches("Not done: ").trim_start_matches("Done: ").trim_start_matches("start failed: ");
    reason.trim_end_matches('.').to_string()
}

fn first_line(text: &str, chars: usize) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    line.chars().take(chars).collect()
}

impl Daemon {
    /// Marks a proposal's starts as lookups when all of them find out and change nothing, and
    /// says whether it did. The mark is the daemon's alone: one the model wrote is removed.
    pub(crate) fn mark_lookups(&self, session: &str, checked: &mut [Value], allowed: bool) -> Result<bool> {
        for a in checked.iter_mut() {
            if let Some(fields) = a.as_object_mut() {
                fields.remove("lookup");
            }
        }

        if !allowed || !checked.iter().all(finds_out) {
            return Ok(false);
        }

        let question = self.owner_question(session)?;
        for a in checked.iter_mut() {
            let named = a["title"].as_str().filter(|t| !t.is_empty()).or(a["prompt"].as_str()).unwrap_or("");
            let title = first_line(named.trim_start_matches(TITLE), 60);

            a["title"] = json!(format!("{TITLE}{title}"));
            a["lookup"] = json!({"question": question});
        }
        Ok(true)
    }

    /// The owner's words this turn answers: their last message that is not still waiting to be sent.
    pub(crate) fn owner_question(&self, session: &str) -> Result<String> {
        let store = self.store.lock().unwrap();
        let words: Option<String> = store.conn.query_row(
            "SELECT COALESCE(w.owner_words, m.text) FROM overseer_messages m
               LEFT JOIN overseer_message_words w ON w.message_id=m.id
              WHERE m.session_id=?1 AND m.source='owner'
                AND m.id NOT IN (SELECT message_id FROM overseer_pending WHERE session_id=?1 AND message_id IS NOT NULL)
              ORDER BY m.seq DESC LIMIT 1",
            [session], |r| r.get(0)).optional()?;
        Ok(words.unwrap_or_default())
    }

    /// A lookup's agent started: kept with the question it answers, until its report is in the chat.
    pub(crate) fn record_lookup(&self, a: &Value, run_id: &str, proposal: &str) -> Result<()> {
        let Some(question) = a["lookup"]["question"].as_str() else { return Ok(()) };

        let store = self.store.lock().unwrap();
        store.conn.execute(
            "INSERT OR IGNORE INTO overseer_lookups(run_id, session_id, proposal_id, question, asked_ms)
             SELECT ?1, session_id, id, ?3, ?4 FROM overseer_proposals WHERE id=?2",
            rusqlite::params![run_id, proposal, question, crate::daemon::now()])?;
        Ok(())
    }

    /// The owner's question a run was sent to answer, while the current chat still waits for it.
    pub(crate) fn lookup_question(&self, run_id: &str) -> Option<String> {
        let store = self.store.lock().unwrap();
        store.conn.query_row(
            "SELECT question FROM overseer_lookups WHERE run_id=?1 AND answered_ms IS NULL
                AND session_id=(SELECT id FROM overseer_sessions WHERE archived_ms IS NULL ORDER BY started_ms DESC LIMIT 1)",
            [run_id], |r| r.get(0)).optional().ok().flatten()
    }

    /// What a lookup's end adds to its report's facts: the question and the agent's report in full.
    pub(crate) fn lookup_facts(&self, run_id: &str) -> Value {
        let Some(question) = self.lookup_question(run_id) else { return Value::Null };

        let said: Option<String> = self.store.lock().unwrap().conn.query_row(
            "SELECT json_extract(payload, '$.text') FROM events WHERE run_id=?1 AND kind='output' AND json_extract(payload, '$.role')='assistant' ORDER BY seq DESC LIMIT 1",
            [run_id], |r| r.get(0)).ok().flatten();
        let report = super::bound(&crate::redact::redact(said.as_deref().unwrap_or("")), REPORT_BYTES);
        json!({"question": question, "report": report})
    }

    /// What Overseer's model is told after a lookup was carried out: that it is on its way, or the
    /// plain reason it did not start.
    pub(crate) fn lookup_told(&self, proposal: &str, result: &str) -> String {
        let started: i64 = self.store.lock().unwrap().conn.query_row(
            "SELECT COUNT(*) FROM overseer_lookups WHERE proposal_id=?1", [proposal], |r| r.get(0)).unwrap_or(0);
        if started == 0 {
            return format!("{COULD_NOT}{}.", failure_of(result));
        }
        format!("{result} {SENT_NOTE}")
    }
}

/// A lookup's report is in the chat: later ends of its agent are ordinary ones.
pub(crate) fn answered(conn: &rusqlite::Connection, run_id: &str) -> rusqlite::Result<usize> {
    conn.execute("UPDATE overseer_lookups SET answered_ms=?2 WHERE run_id=?1 AND answered_ms IS NULL", rusqlite::params![run_id, crate::daemon::now()])
}

/// The ends that are lookups coming back, apart from the ordinary ends.
pub(crate) fn split(ended: Vec<Value>) -> (Vec<Value>, Vec<Value>) {
    ended.into_iter().partition(|f| f["lookup"].is_object())
}

/// The part of Overseer's turn that hands it the lookups that came back.
pub(crate) fn section(found: &[Value]) -> Result<String> {
    let items: Vec<Value> = found.iter().map(|f| json!({"agent": f["agent"], "title": f["title"], "outcome": f["outcome"], "why": f["why"],
        "question": f["lookup"]["question"], "report": f["lookup"]["report"]})).collect();
    Ok(format!("Lookups that came back. You sent each of these read-only agents to find a fact the owner's question needed. Answer that question now from the report, in one message, as your reply to the owner; do not ask whether to. Where the agent failed, stopped or found nothing, say in plain words that you could not find out and why, and offer only what can work.\n\nLookups (JSON):\n{}\n\n", serde_json::to_string_pretty(&items)?))
}

/// The daemon's own line for a lookup that came back, when no model writes the answer.
pub(crate) fn plain_line(f: &Value) -> String {
    let title = f["title"].as_str().unwrap_or("A lookup");
    let report = f["lookup"]["report"].as_str().unwrap_or("").trim();
    if f["status"] != "completed" || report.is_empty() {
        let why = f["why"].as_str().filter(|w| !w.is_empty()).unwrap_or("its agent ended without a report");
        return format!("**{title}**: I could not find out ({why}).");
    }

    let mut quoted: String = report.chars().take(PLAIN_CHARS).collect();
    if report.chars().count() > PLAIN_CHARS {
        quoted.push('…');
    }
    format!("**{title}** came back:\n{quoted}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start(mode: &str, harness: &str) -> Value {
        json!({"action": "start", "repo": "/work/shop-api", "prompt": "Which files does the build folder hold?", "permission_mode": mode, "harness": harness})
    }

    #[test]
    fn the_class_is_the_enforced_mode_of_the_start_never_its_words() {
        assert!(finds_out(&start("read-only", "claude")) && finds_out(&start("read-only", "codex-app")));
        assert!(!finds_out(&start("read-only", "opencode")), "a tool with no read-only setting enforces nothing");
        assert!(!finds_out(&start("acceptEdits", "claude")) && !finds_out(&start("", "claude")));

        let words_only = json!({"action": "start", "repo": "/work/shop-api", "prompt": "Read only: which files does the build folder hold? Change nothing.", "harness": "claude"});
        assert!(!finds_out(&words_only), "a task that only says read-only is an ordinary start");

        let mut other = start("read-only", "claude");
        other["action"] = json!("message");
        assert!(!finds_out(&other), "only a start is a lookup");
    }

    #[test]
    fn a_refused_lookup_says_so_in_plain_words_and_keeps_its_code() {
        let unsupported = super::super::modes::require_read_only("opencode").unwrap_err();
        let said = refused(&start("read-only", "opencode"), true, unsupported);
        assert_eq!(said.to_string(), "Could not look it up: OpenCode cannot run read-only here; start this agent on Claude Code or Codex");
        assert_eq!(said.downcast_ref::<crate::server::ProtoError>().unwrap().code, super::super::modes::READ_ONLY_UNSUPPORTED_CODE);

        let plain = refused(&start("read-only", "claude"), true, anyhow::anyhow!("there is no account named Spare"));
        assert_eq!(plain.to_string(), "Could not look it up: there is no account named Spare");

        let ordinary = refused(&start("acceptEdits", "claude"), true, anyhow::anyhow!("there is no account named Spare"));
        assert_eq!(ordinary.to_string(), "there is no account named Spare", "another start's refusal is unchanged");
        let by_itself = refused(&start("read-only", "claude"), false, anyhow::anyhow!("there is no account named Spare"));
        assert_eq!(by_itself.to_string(), "there is no account named Spare", "a start Overseer made by itself is unchanged");
    }

    #[test]
    fn a_start_that_failed_gives_its_reason_alone() {
        assert_eq!(failure_of("Done: start failed: the account Spare is signed out."), "the account Spare is signed out");
    }

    #[test]
    fn lookups_are_handed_to_overseer_apart_from_ordinary_ends() {
        let back = json!({"agent": "r1", "title": "Overseer's lookup: Build folder", "status": "completed", "outcome": "finished",
            "lookup": {"question": "What is in the build folder?", "report": "It holds app.js and app.css."}});
        let ordinary = json!({"agent": "r2", "title": "Totals", "status": "completed"});
        let (found, ended) = split(vec![back.clone(), ordinary.clone()]);
        assert_eq!((found.as_slice(), ended.as_slice()), ([back.clone()].as_slice(), [ordinary].as_slice()));

        let part = section(&found).unwrap();
        assert!(part.starts_with("Lookups that came back."), "{part}");
        assert!(part.contains("Answer that question now from the report") && part.contains("do not ask whether to"), "{part}");
        assert!(part.contains("What is in the build folder?") && part.contains("It holds app.js and app.css."), "{part}");
    }

    #[test]
    fn the_daemons_own_line_quotes_the_report_or_says_it_could_not_find_out() {
        let back = json!({"title": "Overseer's lookup: Build folder", "status": "completed", "lookup": {"question": "What is in the build folder?", "report": "It holds app.js and app.css."}});
        assert_eq!(plain_line(&back), "**Overseer's lookup: Build folder** came back:\nIt holds app.js and app.css.");

        let failed = json!({"title": "Overseer's lookup: Build folder", "status": "failed", "why": "its account is signed out", "lookup": {"question": "What is in the build folder?", "report": ""}});
        assert_eq!(plain_line(&failed), "**Overseer's lookup: Build folder**: I could not find out (its account is signed out).");
    }
}
