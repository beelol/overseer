//! The one durable goal for Overseer's conversation (AC-225).
//! Proposal validation is separate from the eventual effect: only an answered,
//! frozen Overseer proposal can create or replace the global goal.

use crate::daemon::{now, Daemon};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;

pub(super) fn prepare(action: &Value) -> Result<Value> {
    if action["target"] != "overseer" {
        bail!("a global goal must target Overseer");
    }
    let op = action["op"].as_str().unwrap_or("set");
    if op == "clear" {
        let revision = action["revision"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(|| anyhow!("clearing Overseer's goal needs its current revision"))?;
        return Ok(json!({"action":"goal","target":"overseer","op":"clear","revision":revision}));
    }
    if op != "set" {
        bail!("a goal action must set or clear the goal");
    }
    let condition = action["condition"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 4096)
        .ok_or_else(|| anyhow!("the goal needs a condition of at most 4096 bytes"))?;
    let check = if action["check"].is_null() {
        json!({"kind":"read"})
    } else {
        let kind = action["check"]["kind"]
            .as_str()
            .ok_or_else(|| anyhow!("the goal check needs a kind"))?;
        match kind {
            "read" | "owner" => json!({"kind":kind}),
            "command" => {
                let command = action["check"]["command"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 4096)
                    .ok_or_else(|| anyhow!("a command check needs an exact command"))?;
                let repo = action["check"]["repo"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| anyhow!("a global command check needs its named repository"))?;
                json!({"kind":"command","command":command,"repo":repo})
            }
            _ => bail!("the goal check must be read, owner or command"),
        }
    };
    let duration_ms = action["limits"]["duration_ms"]
        .as_i64()
        .unwrap_or(24 * 3600 * 1000);
    if !(1..=30 * 24 * 3600 * 1000).contains(&duration_ms) {
        bail!("the goal duration must be positive and at most 30 days");
    }
    let turns = action["limits"]["turns"].as_i64().unwrap_or(100);
    if !(1..=1_000).contains(&turns) {
        bail!("the goal turn limit must be from 1 to 1,000");
    }
    let mut parts = Vec::new();
    if let Some(declared) = action["parts"].as_array() {
        if declared.is_empty() || declared.len() > 16 {
            bail!("a partitioned goal needs 1 to 16 named parts");
        }
        let mut ids = std::collections::HashSet::new();
        for part in declared {
            let id = part["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 64
                && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
                .ok_or_else(|| anyhow!("a goal part needs a short stable id"))?;
            let part_condition = part["condition"].as_str().map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 1024)
                .ok_or_else(|| anyhow!("a goal part needs a bounded condition"))?;
            if !ids.insert(id) { bail!("goal part ids must be unique"); }
            let run_id = part["run_id"].as_str().filter(|s| !s.is_empty() && s.len() <= 128);
            if !part["run_id"].is_null() && run_id.is_none() {
                bail!("a goal part's agent must be a bounded run id");
            }
            let mut approved = json!({"id":id,"condition":part_condition});
            if let Some(run_id) = run_id { approved["run_id"] = json!(run_id); }
            let dependency_id = part["dependency_id"].as_str().filter(|s| !s.is_empty()
                && s.len() <= 64 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
            if !part["dependency_id"].is_null() && dependency_id.is_none() {
                bail!("a goal part's dependency needs a short stable id");
            }
            if dependency_id.is_some() && run_id.is_none() {
                bail!("a dependency-bound goal part needs its exact agent");
            }
            if let Some(dependency_id) = dependency_id { approved["dependency_id"] = json!(dependency_id); }
            parts.push(approved);
        }
    } else if !action["parts"].is_null() {
        bail!("goal parts must be a list");
    }
    let mut frozen = json!({"action":"goal","op":"set","target":"overseer",
        "condition":condition,"check":check,"limits":{"duration_ms":duration_ms,"turns":turns}});
    if !parts.is_empty() { frozen["parts"] = json!(parts); }
    Ok(frozen)
}

#[cfg(test)]
mod progress_tests {
    use super::*;

    #[test]
    fn frozen_global_goal_preserves_explicit_part_identities() {
        let action = json!({"action":"goal","target":"overseer","condition":"Both parts hold",
            "check":{"kind":"read"},"parts":[
                {"id":"permission","condition":"Owner-only permission"},
                {"id":"reachable","condition":"Independent reachable work"}
            ]});
        let frozen = prepare(&action).unwrap();
        assert_eq!(frozen["parts"], action["parts"]);
        assert_eq!(frozen["condition"], action["condition"]);
    }

    #[test]
    fn unrelated_agent_events_do_not_reset_global_goal_no_progress() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE events(seq INTEGER,kind TEXT,run_id TEXT,payload TEXT);
            CREATE TABLE overseer_proposals(id TEXT,cause TEXT,ts INTEGER);
            CREATE TABLE dispatches(card_id TEXT,run_id TEXT);
            CREATE TABLE overseer_global_goal_progress(turn_id TEXT,revision INTEGER,event_seq INTEGER,changed INTEGER);
            INSERT INTO overseer_proposals VALUES('goal-action','goal',110),('old-action','goal',90),('other-action','owner',120);
            INSERT INTO dispatches VALUES('goal-action','goal-agent'),('other-action','other-agent');
            INSERT INTO events VALUES(1,'status','other-agent','{\"status\":\"completed\"}');
            INSERT INTO events VALUES(2,'file_activity','other-agent','{}');
            INSERT INTO events VALUES(3,'overseer_action','goal-agent','{\"proposal\":\"goal-action\"}');
            INSERT INTO events VALUES(4,'file_activity','goal-agent','{}');
            INSERT INTO events VALUES(5,'overseer_action','old-agent','{\"proposal\":\"old-action\"}');
            INSERT INTO overseer_global_goal_progress VALUES('useful-turn',1,6,1);
        ").unwrap();
        assert!(!goal_scoped_progress(&conn, 0, 2, 100, 1).unwrap());
        assert!(goal_scoped_progress(&conn, 2, 3, 100, 1).unwrap());
        assert!(goal_scoped_progress(&conn, 3, 4, 100, 1).unwrap());
        assert!(!goal_scoped_progress(&conn, 4, 5, 100, 1).unwrap());
        assert!(goal_scoped_progress(&conn, 5, 6, 100, 1).unwrap());
        assert!(!goal_scoped_progress(&conn, 5, 6, 100, 2).unwrap());
    }
}

pub(super) fn prepare_for_proposal(daemon: &Daemon, action: &Value) -> Result<Value> {
    let mut frozen = prepare(action)?;
    // A later approved proposal must not replace a newer goal.
    frozen["prior_revision"] = json!(read(daemon)?
        .and_then(|g| g["revision"].as_i64())
        .unwrap_or(0));
    Ok(frozen)
}

pub(crate) fn read(daemon: &Daemon) -> Result<Option<Value>> {
    let store = daemon.store.lock().unwrap();
    let content: Option<String> = store
        .conn
        .query_row(
            "SELECT content FROM overseer_global_goal WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()?;
    content
        .map(|raw| serde_json::from_str(&raw).map_err(Into::into))
        .transpose()
}

fn close_waiting_cards(conn: &rusqlite::Connection, revision: i64, state: &str) -> Result<()> {
    conn.execute(
        "UPDATE overseer_messages SET card=json_set(card,'$.state',?1)
         WHERE json_extract(card,'$.kind')='needs'
           AND json_extract(card,'$.goal_revision')=?2
           AND json_extract(card,'$.state')='asked'",
        params![state, revision],
    )?;
    Ok(())
}

fn goal_scoped_progress(
    conn: &rusqlite::Connection,
    since: i64,
    until: i64,
    set_ms: i64,
    revision: i64,
) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM overseer_global_goal_progress gp
           WHERE gp.revision=?4 AND gp.changed=1 AND gp.event_seq>?1 AND gp.event_seq<=?2)
         OR EXISTS(SELECT 1 FROM events e WHERE e.seq>?1 AND e.seq<=?2 AND (
           (e.kind='overseer_action' AND EXISTS(
             SELECT 1 FROM overseer_proposals p
             WHERE p.id=json_extract(e.payload,'$.proposal') AND p.cause='goal' AND p.ts>=?3))
           OR (e.kind='file_activity' AND EXISTS(
             SELECT 1 FROM dispatches d JOIN overseer_proposals p ON p.id=d.card_id
             WHERE d.run_id=e.run_id AND p.cause='goal' AND p.ts>=?3))
         ))",
        params![since, until, set_ms, revision],
        |row| row.get(0),
    )?)
}

#[derive(Clone, PartialEq, Eq)]
enum GoalActionWait {
    Approval(String),
    AgentWork(String),
}

/// Resolve only proposals bound to this goal revision and checker turn. An
/// approval takes precedence over work already running from another proposal.
fn goal_action_wait(conn: &rusqlite::Connection, revision: i64, checker_turn: &str) -> Result<Option<GoalActionWait>> {
    let mut stmt = conn.prepare(
        "SELECT p.id,p.state FROM overseer_global_goal_actions a JOIN overseer_proposals p ON p.id=a.proposal_id
         WHERE a.revision=?1 AND a.checker_turn_id=?2 ORDER BY p.ts,p.id",
    )?;
    let proposals: Vec<(String, String)> = stmt.query_map(params![revision, checker_turn],
        |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut pending_work = None;
    for (id, state) in proposals {
        if matches!(state.as_str(), "open" | "settling" | "answering") {
            return Ok(Some(GoalActionWait::Approval(id)));
        }
        if state == "yes" {
            let pending: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM dispatches d WHERE d.card_id=?1
                 AND d.action IN ('start','message','redirect','report','continue','retry','share','answer')
                 AND d.state NOT IN ('answered','failed','cancelled','not_sent')
                 AND NOT EXISTS(SELECT 1 FROM turns t JOIN turn_sources s ON s.turn_id=t.id
                   WHERE t.run_id=d.run_id AND t.ended_ms IS NOT NULL
                   AND json_extract(s.detail,'$.proposal')=d.card_id))",
                [&id], |row| row.get(0),
            )?;
            if pending && pending_work.is_none() {
                pending_work = Some(GoalActionWait::AgentWork(id));
            }
        }
    }
    Ok(pending_work)
}

fn pending_native_permission(store: &crate::store::Store, run_id: &str, request_id: &str) -> Result<bool> {
    let Some(run) = store.run(run_id)? else { return Ok(false); };
    Ok(run.parent_run_id.is_none() && run.status == "waiting_for_user"
        && run.attention.as_ref().is_some_and(|attention|
            attention["kind"] == "permission" && attention["request_id"] == request_id))
}

fn ensure_blocker_diagnosis_table(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS overseer_global_goal_blocker_diagnoses(
        id TEXT PRIMARY KEY,revision INTEGER NOT NULL,due_seq INTEGER NOT NULL,
        checker_turn_id TEXT NOT NULL,part_id TEXT NOT NULL,run_id TEXT NOT NULL,
        dependency_id TEXT NOT NULL,catalog_digest TEXT NOT NULL,
        classification TEXT NOT NULL,created_ms INTEGER NOT NULL,
        UNIQUE(revision,due_seq,checker_turn_id,part_id,run_id,dependency_id));")?;
    Ok(())
}

fn checked_dependency_part(store: &crate::store::Store, goal: &Value, proposed: &Value,
    revision: i64, due_seq: i64, checker: &str) -> Result<Option<Value>> {
    let Some(dependency_id) = proposed["dependency_id"].as_str() else { return Ok(None) };
    if dependency_id.is_empty() || dependency_id.len() > 64
        || !dependency_id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
        bail!("blocked part needs its frozen dependency id");
    }
    let id = proposed["id"].as_str().filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("blocked part needs its approved id"))?;
    let run_id = proposed["run_id"].as_str().filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("blocked part needs an exact agent"))?;
    if !goal["parts"].as_array().is_some_and(|parts| parts.iter().any(|part|
        part["id"] == id && part["state"] == "active" && part["run_id"] == run_id
            && part["dependency_id"] == dependency_id)) {
        bail!("blocked dependency does not match the owner-approved active part");
    }
    ensure_blocker_diagnosis_table(&store.conn)?;
    let existing: Option<(String,String)> = store.conn.query_row(
        "SELECT id,catalog_digest FROM overseer_global_goal_blocker_diagnoses
         WHERE revision=?1 AND due_seq=?2 AND checker_turn_id=?3 AND part_id=?4
           AND run_id=?5 AND dependency_id=?6",
        params![revision,due_seq,checker,id,run_id,dependency_id],
        |row| Ok((row.get(0)?,row.get(1)?))).optional()?;
    if let Some((receipt,digest)) = existing {
        return Ok(Some(json!({"id":id,"run_id":run_id,"request_id":receipt,
            "dependency_id":dependency_id,"authority":"diagnosis","catalog_digest":digest})));
    }
    let catalog_path = std::env::var_os("OVERSEER_GLOBAL_GOAL_DEPENDENCY_CATALOG")
        .ok_or_else(|| anyhow!("no daemon dependency catalog is configured"))?;
    let metadata = std::fs::metadata(&catalog_path)?;
    if metadata.len() > 64 * 1024 { bail!("daemon dependency catalog is too large"); }
    let raw = std::fs::read(&catalog_path)?;
    let catalog: Value = serde_json::from_slice(&raw)?;
    if catalog["version"] != 1 { bail!("unsupported daemon dependency catalog version"); }
    let entries = catalog["dependencies"].as_array().filter(|entries| entries.len() <= 128)
        .ok_or_else(|| anyhow!("daemon dependency catalog needs at most 128 entries"))?;
    for candidate in entries {
        let valid_id = |value: &Value, max: usize| value.as_str().is_some_and(|text|
            !text.is_empty() && text.len() <= max && text.bytes().all(|byte|
                byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
        let valid_path = candidate["probe"]["path"].as_str().is_some_and(|path|
            !path.is_empty() && path.len() <= 4096 && std::path::Path::new(path).is_absolute());
        if !valid_id(&candidate["id"],64) || !valid_id(&candidate["part_id"],64)
            || !valid_id(&candidate["run_id"],128) || candidate["revision"].as_i64().is_none()
            || candidate["classification"] != "owner_provided" || candidate["daemon_remedy"] != "none"
            || candidate["probe"]["kind"] != "path_exists" || !valid_path {
            bail!("daemon dependency catalog entry is invalid");
        }
    }
    let mut matching = entries.iter().filter(|entry| entry["id"] == dependency_id
        && entry["revision"] == revision && entry["part_id"] == id && entry["run_id"] == run_id);
    let entry = matching.next()
        .ok_or_else(|| anyhow!("the frozen dependency has no exact daemon catalog entry"))?;
    if matching.next().is_some() { bail!("the frozen dependency catalog binding is ambiguous"); }
    if entry["classification"] != "owner_provided" || entry["daemon_remedy"] != "none" {
        bail!("the dependency catalog does not establish an owner-only unavailable dependency");
    }
    if entry["probe"]["kind"] != "path_exists" { bail!("unsupported daemon dependency probe"); }
    let path = entry["probe"]["path"].as_str().filter(|path| !path.is_empty() && path.len() <= 4096)
        .map(std::path::Path::new).filter(|path| path.is_absolute())
        .ok_or_else(|| anyhow!("the daemon dependency probe needs a bounded absolute path"))?;
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Ok(_) => bail!("the named dependency exists and may not be set aside"),
        Err(error) => return Err(error.into()),
    }
    let digest = format!("{:x}", Sha256::digest(&raw));
    let receipt = format!("diag-{:x}", Sha256::digest(format!(
        "{revision}\0{due_seq}\0{checker}\0{id}\0{run_id}\0{dependency_id}\0{digest}"
    ).as_bytes()));
    Ok(Some(json!({"id":id,"run_id":run_id,"request_id":receipt,
        "dependency_id":dependency_id,"authority":"diagnosis","catalog_digest":digest,
        "diagnosis":{"revision":revision,"due_seq":due_seq,"checker_turn_id":checker,
            "part_id":id,"run_id":run_id,"dependency_id":dependency_id}})))
}

/// A checker may identify a part, but only a native, still-pending owner
/// permission lets it remove that part from active work. Agent prose is data.
fn checked_blocked_part(store: &crate::store::Store, goal: &Value, proposed: &Value,
    revision: i64, due_seq: i64, checker: &str) -> Result<Option<Value>> {
    if proposed.is_null() { return Ok(None); }
    if proposed["dependency_id"].is_string() {
        return checked_dependency_part(store,goal,proposed,revision,due_seq,checker);
    }
    let id = proposed["id"].as_str().filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("blocked part needs its approved id"))?;
    let run_id = proposed["run_id"].as_str().filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("blocked part needs an exact agent"))?;
    if !goal["parts"].as_array().is_some_and(|parts|
        parts.iter().any(|part| part["id"] == id && part["state"] == "active"
            && part["run_id"] == run_id)) {
        bail!("blocked part does not match the owner-approved active agent");
    }
    let request_id = proposed["request_id"].as_str().filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("blocked part needs an exact pending request"))?;
    if goal["parts"].as_array().is_some_and(|parts| parts.iter().any(|part|
        part["state"] == "blocked" && part["need"]["run_id"] == run_id
            && part["need"]["request_id"] == request_id)) {
        bail!("this owner need already belongs to a blocked goal part");
    }
    if !pending_native_permission(store, run_id, request_id)? {
        bail!("the named owner permission is not pending on that exact agent");
    }
    Ok(Some(json!({"id":id,"run_id":run_id,"request_id":request_id,
        "authority":"permission"})))
}

fn persisted_blocked_part(store: &crate::store::Store, revision: i64, due_seq: i64,
    checker: &str, id: &str, run_id: &str, request_id: &str) -> Result<Option<Value>> {
    if pending_native_permission(store,run_id,request_id)? {
        return Ok(Some(json!({"id":id,"run_id":run_id,"request_id":request_id,
            "authority":"permission"})));
    }
    ensure_blocker_diagnosis_table(&store.conn)?;
    let dependency: Option<String> = store.conn.query_row(
        "SELECT dependency_id FROM overseer_global_goal_blocker_diagnoses
         WHERE id=?1 AND revision=?2 AND due_seq=?3 AND checker_turn_id=?4
           AND part_id=?5 AND run_id=?6 AND classification='owner_provided'",
        params![request_id,revision,due_seq,checker,id,run_id], |row| row.get(0)).optional()?;
    Ok(dependency.map(|dependency_id| json!({"id":id,"run_id":run_id,
        "request_id":request_id,"dependency_id":dependency_id,"authority":"diagnosis"})))
}

type ReportEvent = (String, Option<String>, Value);

/// Insert the owner-visible terminal report in the same transaction as the goal
/// state change. Returning its event payload lets surfaces refresh immediately;
/// the message row remains authoritative after a crash before event emission.
fn insert_terminal_report(conn: &rusqlite::Connection, goal: &mut Value) -> Result<Option<ReportEvent>> {
    if !matches!(goal["state"].as_str(), Some("done" | "stuck" | "partial"))
        || goal["report_message_id"].is_string()
    {
        return Ok(None);
    }
    let revision = goal["revision"].as_i64().ok_or_else(|| anyhow!("goal revision missing"))?;
    let title = match goal["state"].as_str() {
        Some("done") => "Goal complete",
        Some("partial") => "Reachable work complete; goal still needs you",
        _ => "Goal stopped",
    };
    let evidence = goal["checks"].as_array().and_then(|checks| checks.last())
        .and_then(|check| check["evidence"].as_str())
        .unwrap_or("No completed check before this stop.");
    let text = crate::redact::redact(&format!(
        "{title}: {}\nReason: {}\nEvidence: {evidence}",
        goal["condition"].as_str().unwrap_or(""),
        goal["reason"].as_str().unwrap_or("")
    ));
    let id = format!("m-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
    let (session_id, session_run): (String, Option<String>) = conn.query_row(
        "SELECT id,run_id FROM overseer_sessions WHERE archived_ms IS NULL ORDER BY started_ms DESC LIMIT 1",
        [], |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let ts = now();
    let card = json!({"kind":"goal_report","revision":revision,"state":goal["state"]});
    conn.execute(
        "INSERT INTO overseer_messages(id,session_id,ts,source,surface,text,card) VALUES(?1,?2,?3,'overseer',NULL,?4,?5)",
        params![id, session_id, ts, text, card.to_string()],
    )?;
    let seq = conn.last_insert_rowid();
    goal["report_message_id"] = json!(id);
    Ok(Some((session_id, session_run, json!({"seq":seq,"id":id,"ts":ts,
        "source":"overseer","surface":null,"text":text,"card":card}))))
}

impl Daemon {
    fn ensure_global_goal_needs_card(&self, goal: &Value) -> Result<()> {
        if !matches!(goal["state"].as_str(), Some("waiting_on_you" | "partial")) {
            return Ok(());
        }
        let revision = goal["revision"].as_i64().ok_or_else(|| anyhow!("goal revision missing"))?;
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().ok_or_else(|| anyhow!("Overseer session unavailable"))?;
        if let Some(part) = goal["parts"].as_array().and_then(|parts| parts.iter().find(|part|
            part["state"] == "blocked" && part["need"]["authority"] == "diagnosis")) {
            let part_id = part["id"].as_str().ok_or_else(|| anyhow!("blocked goal part missing"))?;
            let exists: bool = self.store.lock().unwrap().conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1
                 AND json_extract(card,'$.kind')='needs'
                 AND json_extract(card,'$.goal_revision')=?2
                 AND json_extract(card,'$.part_id')=?3)",params![sid,revision,part_id],|row|row.get(0))?;
            if !exists {
                self.append_session_message(sid,"overseer",None,
                    &format!("This goal still needs the owner-provided dependency for: {}",
                        part["condition"].as_str().unwrap_or("blocked work")),
                    Some(&json!({"kind":"needs","state":"asked","goal_revision":revision,
                        "part_id":part_id,"agent":part["run_id"],"dependency_id":part["dependency_id"],
                        "by_itself":true})))?;
            }
            return Ok(());
        }
        if goal["state"] != "waiting_on_you" { return Ok(()); }
        let Some(check) = goal["checks"].as_array().and_then(|checks| checks.last()) else {
            return Ok(());
        };
        if check["result"] != "needs_owner" {
            return Ok(());
        }
        let checker = check["checker_turn_id"]
            .as_str()
            .ok_or_else(|| anyhow!("checker turn missing"))?;
        let exists: bool = self.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1
             AND json_extract(card,'$.kind')='needs'
             AND json_extract(card,'$.goal_revision')=?2
             AND json_extract(card,'$.checker_turn_id')=?3)",
            params![sid, revision, checker],
            |row| row.get(0),
        )?;
        if !exists {
            let reason = check["reason"]
                .as_str()
                .unwrap_or("The goal needs your answer.");
            self.append_session_message(
                sid,
                "overseer",
                None,
                &format!("I need your answer before continuing this goal: {reason}"),
                Some(
                    &json!({"kind":"needs","state":"asked","goal_revision":revision,
                    "checker_turn_id":checker,"by_itself":true}),
                ),
            )?;
        }
        Ok(())
    }

    pub fn overseer_global_goal_get(&self) -> Result<Value> {
        read(self)?.ok_or_else(|| anyhow!("Overseer has no goal yet"))
    }

    /// An exact owner permission answer reactivates only its matching blocked
    /// part. The native permission record, not an agent report, is authority.
    pub(crate) fn overseer_global_goal_permission_answered(
        &self, seq: i64, run_id: &str, request_id: &str,
    ) -> Result<()> {
        let gate = self.work_unit_gate("global_goal");
        let _guard = gate.lock().unwrap();
        let Some(mut goal) = read(self)? else { return Ok(()); };
        let revision = goal["revision"].as_i64().unwrap_or(0);
        let store = self.store.lock().unwrap();
        let allowed: bool = store.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM permission_answers WHERE run_id=?1 AND request_id=?2 AND allow=1)
                AND EXISTS(SELECT 1 FROM events WHERE seq=?3 AND run_id=?1 AND kind='permission_answered'
                    AND json_extract(payload,'$.request_id')=?2 AND json_extract(payload,'$.allow')=1)",
            params![run_id, request_id, seq], |row| row.get(0))?;
        if !allowed { return Ok(()); }
        let Some(parts) = goal["parts"].as_array_mut() else { return Ok(()); };
        let Some(part) = parts.iter_mut().find(|part| part["state"] == "blocked"
            && part["need"]["run_id"] == run_id && part["need"]["request_id"] == request_id)
        else { return Ok(()); };
        part["state"] = json!("active");
        part["resumed_ms"] = json!(now());
        part["prior_block"] = part["need"].clone();
        part.as_object_mut().unwrap().remove("need");
        goal["state"] = json!("working");
        goal["reason"] = json!("The owner answered the exact permission; checking the resumed part.");
        goal.as_object_mut().unwrap().remove("report_message_id");
        let tx = store.conn.unchecked_transaction()?;
        store.conn.execute("UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
            params![serde_json::to_string(&goal)?, revision])?;
        store.conn.execute("DELETE FROM overseer_global_goal_check WHERE id=1 AND revision=?1 AND phase='settled'",
            [revision])?;
        // Answering the permission is not evidence that the write finished.
        // Normally the exact agent's later turn_done supplies the next due
        // check. If its turn ended before this event was processed, recover
        // the due intent here so event-bus ordering cannot strand the goal.
        let finished: bool = store.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM turns WHERE id=(SELECT id FROM turns
             WHERE run_id=?1 ORDER BY n DESC LIMIT 1) AND ended_ms IS NOT NULL)",
            [run_id], |row| row.get(0))?;
        if finished {
            let due = store.max_seq()?.max(seq) + 1;
            store.conn.execute("UPDATE overseer_global_goal_due SET due_seq=MAX(due_seq,?1),
                reason='answered part finished',run_id=?2,turn_id=NULL,updated_ms=?3 WHERE id=1 AND revision=?4",
                params![due,run_id,now(),revision])?;
        }
        tx.commit()?;
        drop(store);
        self.emit(None, None, "goal_state", "daemon", "exact", goal)?;
        Ok(())
    }

    /// The session loop starts after reconciliation and intentionally skips
    /// older events. Restore an exact allowed answer that was committed before
    /// a crash but never applied to its blocked goal part. A claim row alone
    /// is insufficient: it is written before native delivery.
    pub(crate) fn overseer_global_goal_reconcile_permission_answers(&self) -> Result<()> {
        let Some(goal) = read(self)? else { return Ok(()) };
        let blocked = goal["parts"].as_array().map(|parts| parts.iter()
            .filter(|part| part["state"] == "blocked")
            .filter_map(|part| Some((part["need"]["run_id"].as_str()?.to_string(),
                part["need"]["request_id"].as_str()?.to_string())))
            .collect::<Vec<_>>()).unwrap_or_default();
        for (run_id, request_id) in blocked {
            let answered_seq: Option<i64> = {
                let store = self.store.lock().unwrap();
                store.conn.query_row(
                    "SELECT MAX(e.seq) FROM events e JOIN permission_answers a
                       ON a.run_id=e.run_id AND a.request_id=json_extract(e.payload,'$.request_id')
                     WHERE e.run_id=?1 AND a.request_id=?2 AND a.allow=1
                       AND e.kind='permission_answered' AND json_extract(e.payload,'$.allow')=1",
                    params![run_id, request_id], |row| row.get(0))?
            };
            if let Some(seq) = answered_seq {
                self.overseer_global_goal_permission_answered(seq, &run_id, &request_id)?;
            }
        }
        Ok(())
    }

    pub fn overseer_global_goal_clear(&self, revision: i64) -> Result<Value> {
        let gate = self.work_unit_gate("global_goal");
        let _guard = gate.lock().unwrap();
        let mut goal = read(self)?.ok_or_else(|| anyhow!("Overseer has no goal yet"))?;
        if goal["revision"].as_i64() != Some(revision) {
            bail!("Overseer's goal changed; read it again before clearing");
        }
        if goal["state"] == "cleared" {
            return Ok(goal);
        }
        let previous = serde_json::to_string(&goal)?;
        goal["state"] = json!("cleared");
        goal["reason"] = json!("Cleared by the owner.");
        goal["cleared_ms"] = json!(now());
        let store = self.store.lock().unwrap();
        let tx = store.conn.unchecked_transaction()?;
        let changed = store.conn.execute(
            "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2 AND content=?3",
            params![serde_json::to_string(&goal)?, revision, previous],
        )?;
        if changed != 1 {
            bail!("Overseer's goal changed; read it again before clearing");
        }
        store.conn.execute(
            "DELETE FROM overseer_global_goal_due WHERE id=1 AND revision=?1",
            [revision],
        )?;
        store.conn.execute(
            "DELETE FROM overseer_global_goal_check WHERE id=1 AND revision=?1",
            [revision],
        )?;
        close_waiting_cards(&store.conn, revision, "cleared")?;
        tx.commit()?;
        drop(store);
        self.emit(None, None, "goal_cleared", "owner", "exact", goal.clone())?;
        Ok(goal)
    }

    pub(super) fn overseer_global_goal_apply(
        self: &Arc<Self>,
        action: &Value,
        proposal: &str,
        by: &str,
    ) -> Result<String> {
        let frozen = prepare(action)?;
        // The action must be the exact sole action saved in an answered proposal.
        let store = self.store.lock().unwrap();
        let (raw, state, surface): (String, String, Option<String>) = store.conn.query_row(
            "SELECT actions,state,surface FROM overseer_proposals WHERE id=?1",
            [proposal],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let actions: Vec<Value> = serde_json::from_str(&raw)?;
        if state != "answering" || actions.len() != 1 || actions[0] != *action {
            bail!("the goal proposal changed or was not answered");
        }
        drop(store);
        if frozen["op"] == "clear" {
            self.overseer_global_goal_clear(frozen["revision"].as_i64().unwrap())?;
            return Ok("cleared Overseer's goal".into());
        }
        let gate = self.work_unit_gate("global_goal");
        let _guard = gate.lock().unwrap();
        let old = read(self)?;
        let prior = action["prior_revision"]
            .as_i64()
            .ok_or_else(|| anyhow!("the goal proposal has no frozen revision"))?;
        if old
            .as_ref()
            .and_then(|g| g["revision"].as_i64())
            .unwrap_or(0)
            != prior
        {
            bail!("Overseer's goal changed after this proposal; read it again");
        }
        let revision = old
            .as_ref()
            .and_then(|g| g["revision"].as_i64())
            .unwrap_or(0)
            + 1;
        let set_ms = now();
        let mut goal = json!({"target":"overseer","revision":revision,
            "condition":frozen["condition"],"check":frozen["check"],"limits":frozen["limits"],
            "state":"working","reason":"Waiting for the first check.","set_ms":set_ms,
            "set_by":if by == "the settle window" { "owner" } else { by },
            "surface":surface.unwrap_or_else(|| "conversation".into()),
            "checks":[],"self_started_turns":0});
        if let Some(parts) = frozen["parts"].as_array() {
            goal["parts"] = json!(parts.iter().map(|part| {
                let mut active = json!({"id":part["id"], "condition":part["condition"], "state":"active"});
                if !part["run_id"].is_null() { active["run_id"] = part["run_id"].clone(); }
                if !part["dependency_id"].is_null() { active["dependency_id"] = part["dependency_id"].clone(); }
                active
            }).collect::<Vec<_>>());
        }
        let store = self.store.lock().unwrap();
        let transaction = store.conn.unchecked_transaction()?;
        let current: Option<i64> = store
            .conn
            .query_row(
                "SELECT revision FROM overseer_global_goal WHERE id=1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        if current != old.as_ref().and_then(|g| g["revision"].as_i64()) {
            bail!("Overseer's goal changed; read it again before setting a new one");
        }
        if let Some(previous) = old.as_ref() {
            let kept: std::collections::HashSet<&str> = goal["parts"].as_array().into_iter().flatten()
                .filter_map(|part| part["id"].as_str()).collect();
            let removed: Vec<&str> = previous["parts"].as_array().into_iter().flatten()
                .filter_map(|part| part["id"].as_str()).filter(|id| !kept.contains(id)).collect();
            store.conn.execute(
                "INSERT INTO overseer_global_goal_revisions(
                    revision,prior_revision,prior_content,new_content,removed_part_ids,proposal_id,approved_by,approved_ms)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![revision,prior,serde_json::to_string(previous)?,serde_json::to_string(&goal)?,
                    serde_json::to_string(&removed)?,proposal,by,set_ms],
            )?;
        }
        store.conn.execute(
            "INSERT INTO overseer_global_goal(id,revision,content) VALUES(1,?1,?2)
             ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,content=excluded.content",
            params![revision, serde_json::to_string(&goal)?],
        )?;
        if prior > 0 {
            close_waiting_cards(&store.conn, prior, "replaced")?;
        }
        let due_seq = store.max_seq()? + 1;
        store.conn.execute(
            "INSERT INTO overseer_global_goal_due(id,revision,due_seq,checked_seq,reason,run_id,turn_id,updated_ms)
             VALUES(1,?1,?2,0,'initial goal check',NULL,NULL,?3)
             ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,due_seq=excluded.due_seq,
               checked_seq=0,reason=excluded.reason,run_id=NULL,turn_id=NULL,updated_ms=excluded.updated_ms",
            params![revision, due_seq, set_ms],
        )?;
        store
            .conn
            .execute("DELETE FROM overseer_global_goal_check WHERE id=1", [])?;
        transaction.commit()?;
        // Fixture-only boundary: the replacement and its audit receipt are committed,
        // but no goal_set event or proposal outcome has been published yet.
        if prior > 0 && crate::test_hooks::var("OVERSEER_TEST_NET").as_deref() == Ok("1") {
            if let Some(dir) = crate::test_hooks::var_os("OVERSEER_TEST_GOAL_REVISION_COMMIT_CRASH") {
                let dir = std::path::PathBuf::from(dir);
                if dir.join("armed").exists() {
                    std::fs::write(dir.join("reached"), revision.to_string())?;
                    unsafe { libc::kill(libc::getpid(), libc::SIGKILL); }
                    // Signal delivery is asynchronous. Do not cross the publication boundary.
                    loop { std::thread::park(); }
                }
            }
        }
        drop(store);
        self.emit(None, None, "goal_set", "owner", "exact", goal.clone())?;
        Ok(format!(
            "set Overseer's goal: {}",
            goal["condition"].as_str().unwrap_or("")
        ))
    }

    /// Generic programs have no native file-change events. For a completed turn
    /// caused by this goal's exact proposal, compare its saved start tree with
    /// the worktree once and bind that observation to the agent-end event.
    pub(super) fn record_generic_goal_progress(&self, _seq: i64, run_id: &str) -> Result<()> {
        let turn_id: Option<String> = {
            let store = self.store.lock().unwrap();
            store.conn.query_row(
                "SELECT t.id FROM turns t JOIN turn_sources src ON src.turn_id=t.id
                 JOIN overseer_global_goal_actions a ON a.proposal_id=json_extract(src.detail,'$.proposal')
                 JOIN runs r ON r.id=t.run_id JOIN overseer_global_goal g ON g.revision=a.revision
                 WHERE t.run_id=?1 AND r.harness='generic' AND t.status='completed'
                   AND t.ended_ms IS NOT NULL
                   AND NOT EXISTS(SELECT 1 FROM overseer_global_goal_progress gp WHERE gp.turn_id=t.id)
                 ORDER BY t.n DESC LIMIT 1",
                [run_id], |row| row.get(0)).optional()?
        };
        if let Some(turn_id) = turn_id { self.record_generic_goal_progress_turn(&turn_id)?; }
        Ok(())
    }

    fn record_generic_goal_progress_turn(&self, turn_id: &str) -> Result<()> {
        let run_id: Option<String> = self.store.lock().unwrap().conn.query_row(
            "SELECT run_id FROM turns WHERE id=?1", [turn_id], |row| row.get(0)).optional()?;
        let Some(run_id) = run_id else { return Ok(()); };
        let gate = self.work_unit_gate(&format!("global_goal_progress:{run_id}"));
        let _guard = gate.lock().unwrap();
        let candidate: Option<(i64, String, String, Option<i64>)> = {
            let store = self.store.lock().unwrap();
            store.conn.query_row(
                "SELECT a.revision,s.worktree_tree,w.path,
                    (SELECT MIN(e.seq) FROM events e WHERE e.run_id=t.run_id AND e.seq>b.seq
                     AND e.seq<COALESCE((SELECT MIN(next.seq) FROM events next
                       WHERE next.run_id=t.run_id AND next.kind='turn_started' AND next.seq>b.seq),9223372036854775807)
                     AND (e.kind='turn_done' OR (e.kind='status' AND json_extract(e.payload,'$.status')='completed')))
                 FROM turns t JOIN turn_sources src ON src.turn_id=t.id
                 JOIN overseer_global_goal_actions a ON a.proposal_id=json_extract(src.detail,'$.proposal')
                 JOIN snapshots s ON s.id=t.snapshot_id
                 JOIN runs r ON r.id=t.run_id JOIN workspaces w ON w.id=r.workspace_id
                 JOIN events b ON b.run_id=t.run_id AND b.kind='turn_started'
                   AND json_extract(b.payload,'$.turn.id')=t.id
                 JOIN overseer_global_goal g ON g.revision=a.revision
                 WHERE t.id=?1 AND r.harness='generic' AND t.status='completed'
                   AND t.ended_ms IS NOT NULL
                   AND NOT EXISTS(SELECT 1 FROM overseer_global_goal_progress gp WHERE gp.turn_id=t.id)
                 LIMIT 1",
                [turn_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            ).optional()?
        };
        let Some((revision, start_tree, workspace, Some(end_seq))) = candidate else { return Ok(()); };
        let root = std::path::Path::new(&workspace);
        let changed = (|| -> Result<bool> {
            let current = crate::git::capture_trees(root, &crate::paths::data_dir().join("tmp"))?;
            Ok(!crate::git::diff_trees(root, &start_tree, &current.worktree_tree)?.is_empty())
        })();
        let changed = match changed {
            Ok(changed) => changed,
            Err(error) => {
                crate::log(&format!("global goal: could not inspect generic turn {turn_id}: {error}"));
                return Ok(());
            }
        };
        self.store.lock().unwrap().conn.execute(
            "INSERT OR IGNORE INTO overseer_global_goal_progress(turn_id,revision,event_seq,changed)
             SELECT ?1,?2,?3,?4 WHERE EXISTS(SELECT 1 FROM overseer_global_goal WHERE id=1 AND revision=?2)",
            params![turn_id, revision, end_seq, changed],
        )?;
        Ok(())
    }

    /// A generic agent can finish before the session loop attributes its work.
    /// Settle every already-completed, goal-bound turn before taking the check's
    /// progress snapshot, rather than losing a late row behind that boundary.
    fn flush_completed_generic_goal_progress(&self, revision: i64) -> Result<()> {
        let pending: Vec<String> = {
            let store = self.store.lock().unwrap();
            let mut stmt = store.conn.prepare(
                "SELECT t.id FROM turns t JOIN turn_sources src ON src.turn_id=t.id
                 JOIN overseer_global_goal_actions a ON a.proposal_id=json_extract(src.detail,'$.proposal')
                 JOIN runs r ON r.id=t.run_id
                 WHERE a.revision=?1 AND r.harness='generic' AND t.status='completed'
                   AND t.ended_ms IS NOT NULL
                   AND NOT EXISTS(SELECT 1 FROM overseer_global_goal_progress gp WHERE gp.turn_id=t.id)
                 ORDER BY t.started_ms,t.id")?;
            let pending = stmt.query_map([revision], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            pending
        };
        for turn_id in pending { self.record_generic_goal_progress_turn(&turn_id)?; }
        Ok(())
    }

    /// Coalesce ended turns into one durable pending check. The event sequence
    /// is the deduplication key; a replay cannot create another wake.
    pub(crate) fn overseer_global_goal_due(
        &self,
        seq: i64,
        run_id: &str,
        reason: &str,
    ) -> Result<()> {
        self.record_generic_goal_progress(seq, run_id)?;
        let store = self.store.lock().unwrap();
        let pending: bool = store.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_global_goal_due WHERE id=1 AND due_seq<?1)",
            [seq],
            |row| row.get(0),
        )?;
        if !pending {
            return Ok(());
        }
        let turn_id: Option<String> = store
            .conn
            .query_row(
                "SELECT id FROM turns WHERE run_id=?1 ORDER BY n DESC LIMIT 1",
                [run_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(turn_id) = turn_id else {
            return Ok(());
        };
        store.conn.execute(
            "UPDATE overseer_global_goal_due
             SET reason=CASE WHEN due_seq<?1 THEN ?3 ELSE reason END,
                 run_id=CASE WHEN due_seq<?1 THEN ?2 ELSE run_id END,
                 turn_id=CASE WHEN due_seq<?1 THEN ?4 ELSE turn_id END,
                 updated_ms=CASE WHEN due_seq<?1 THEN ?5 ELSE updated_ms END,
                 due_seq=MAX(due_seq,?1)
             WHERE id=1 AND revision=(SELECT revision FROM overseer_global_goal WHERE id=1)
               AND due_seq<?1 AND (turn_id IS NULL OR turn_id<>?4)
               AND json_extract((SELECT content FROM overseer_global_goal WHERE id=1),'$.state')='working'",
            params![seq, run_id, reason, turn_id, now()],
        )?;
        Ok(())
    }

    /// A model's prose is never a check result. The reply must come through the
    /// native tool capability of this exact goal-check turn and revision.
    pub(super) fn overseer_global_goal_result(
        &self,
        input: &Value,
        origin: &super::session::NativeOrigin,
    ) -> Result<String> {
        let revision = input["revision"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(|| anyhow!("positive goal revision required"))?;
        let result = input["result"]
            .as_str()
            .filter(|s| matches!(*s, "holds" | "not_yet" | "needs_owner"))
            .ok_or_else(|| anyhow!("choose holds, not_yet or needs_owner"))?;
        let reason = input["reason"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 4096)
            .ok_or_else(|| anyhow!("a bounded reason is required"))?;
        let evidence = input["evidence"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 16384)
            .ok_or_else(|| anyhow!("bounded evidence from the actual work is required"))?;
        let checker = origin.turn["id"]
            .as_str()
            .ok_or_else(|| anyhow!("native checker turn unavailable"))?;
        if origin.cause != "goal"
            || origin.session["run_id"].as_str() != Some(origin.caller_run.as_str())
        {
            bail!("this native turn is not the global goal checker");
        }
        let gate = self.work_unit_gate("global_goal");
        let _guard = gate.lock().unwrap();
        let store = self.store.lock().unwrap();
        let (current,kind,state,raw_goal):(i64,String,String,String)=store.conn.query_row(
            "SELECT revision,json_extract(content,'$.check.kind'),json_extract(content,'$.state'),content FROM overseer_global_goal WHERE id=1",
            [],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))?;
        let (check_revision, due_seq, phase, turn_id): (i64, i64, String, Option<String>) =
            store.conn.query_row(
                "SELECT revision,due_seq,phase,turn_id FROM overseer_global_goal_check WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?;
        let turn = store
            .turn(checker)?
            .ok_or_else(|| anyhow!("checker turn unavailable"))?;
        if current != revision
            || check_revision != revision
            || kind != "read"
            || state != "working"
            || phase != "running"
            || turn_id.as_deref() != Some(checker)
            || turn.run_id != origin.caller_run
            || turn.ended_ms.is_some()
        {
            bail!("the global goal or its native checker changed");
        }
        if !input["blocked_part"].is_null() && result != "not_yet" {
            bail!("only an incomplete check may set aside a blocked part");
        }
        let goal: Value = serde_json::from_str(&raw_goal)?;
        let blocked = checked_blocked_part(&store, &goal, &input["blocked_part"],revision,due_seq,checker)?;
        let existing:Option<(i64,i64,String,String,String)>=store.conn.query_row(
            "SELECT revision,due_seq,result,reason,evidence FROM overseer_global_goal_result WHERE turn_id=?1",
            [checker],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?))).optional()?;
        if let Some(prior) = existing {
            if prior
                != (
                    revision,
                    due_seq,
                    result.into(),
                    reason.into(),
                    evidence.into(),
                )
            {
                bail!("the checker already recorded a different result");
            }
            let recorded_part: Option<(String,String,String)> = store.conn.query_row(
                "SELECT part_id,run_id,request_id FROM overseer_global_goal_part_result WHERE turn_id=?1",
                [checker], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?;
            let expected = blocked.as_ref().map(|part| (
                part["id"].as_str().unwrap().to_string(),
                part["run_id"].as_str().unwrap().to_string(),
                part["request_id"].as_str().unwrap().to_string()));
            if recorded_part != expected { bail!("the checker already recorded a different blocked part"); }
            return Ok("The exact current goal check was already recorded.".into());
        }
        let tx = store.conn.unchecked_transaction()?;
        if let Some(part) = blocked.as_ref() {
            if let Some(diagnosis) = part["diagnosis"].as_object() {
                tx.execute("INSERT OR IGNORE INTO overseer_global_goal_blocker_diagnoses(
                    id,revision,due_seq,checker_turn_id,part_id,run_id,dependency_id,catalog_digest,
                    classification,created_ms) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'owner_provided',?9)",
                    params![part["request_id"].as_str(),diagnosis["revision"].as_i64(),
                        diagnosis["due_seq"].as_i64(),diagnosis["checker_turn_id"].as_str(),
                        diagnosis["part_id"].as_str(),diagnosis["run_id"].as_str(),
                        diagnosis["dependency_id"].as_str(),part["catalog_digest"].as_str(),now()])?;
            }
        }
        tx.execute("INSERT INTO overseer_global_goal_result(turn_id,revision,due_seq,result,reason,evidence,recorded_ms)
            VALUES(?1,?2,?3,?4,?5,?6,?7)",params![checker,revision,due_seq,result,reason,evidence,now()])?;
        if let Some(part) = blocked {
            tx.execute("INSERT INTO overseer_global_goal_part_result(turn_id,revision,due_seq,part_id,run_id,request_id)
                VALUES(?1,?2,?3,?4,?5,?6)", params![checker,revision,due_seq,
                    part["id"].as_str(),part["run_id"].as_str(),part["request_id"].as_str()])?;
        }
        tx.commit()?;
        Ok("Recorded for this goal-check turn; the result settles when the turn ends.".into())
    }

    /// An owner control answers the exact pending checker turn, never a later
    /// goal revision or a model's unbound prose.
    pub fn overseer_global_goal_answer(&self, input: &Value) -> Result<Value> {
        let revision = input["revision"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(|| anyhow!("positive goal revision required"))?;
        let checker = input["checker_turn_id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("checker turn required"))?;
        let answer = input["answer"]
            .as_str()
            .filter(|s| matches!(*s, "holds" | "not_yet"))
            .ok_or_else(|| anyhow!("choose Holds or Not yet"))?;
        let reason = input["reason"]
            .as_str()
            .map(str::trim)
            .filter(|s| s.len() <= 4096 && (answer == "holds" || !s.is_empty()))
            .ok_or_else(|| anyhow!("Not yet needs bounded owner direction"))?;
        let gate = self.work_unit_gate("global_goal");
        let _guard = gate.lock().unwrap();
        let mut goal = read(self)?.ok_or_else(|| anyhow!("Overseer has no goal yet"))?;
        if goal["revision"] != revision
            || goal["state"] != "waiting_on_you"
            || goal["checks"]
                .as_array()
                .and_then(|checks| checks.last())
                .is_none_or(|check| {
                    check["checker_turn_id"] != checker || check["result"] != "needs_owner"
                })
        {
            bail!("goal answer changed, was consumed, or does not match the pending check");
        }
        let store = self.store.lock().unwrap();
        let (phase, bound_turn): (String, Option<String>) = store.conn.query_row(
            "SELECT phase,turn_id FROM overseer_global_goal_check WHERE id=1 AND revision=?1",
            [revision],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if phase != "settled" || bound_turn.as_deref() != Some(checker) {
            bail!("the pending goal check changed");
        }
        let due_seq = store.max_seq()? + 1;
        goal["checks"].as_array_mut().unwrap().push(json!({
            "revision":revision,"checker_turn_id":checker,"result":answer,
            "reason":reason,"source":"owner","answered_ms":now(),
        }));
        goal["reason"] = if answer == "holds" {
            json!(if reason.is_empty() {
                "The owner says the goal holds."
            } else {
                reason
            })
        } else {
            json!(format!("The owner says not yet: {reason}"))
        };
        goal["state"] = json!(if answer == "holds" { "done" } else { "working" });
        let tx = store.conn.unchecked_transaction()?;
        store.conn.execute(
            "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
            params![serde_json::to_string(&goal)?, revision],
        )?;
        store.conn.execute(
            "UPDATE overseer_messages SET card=json_set(card,'$.state',?1)
             WHERE json_extract(card,'$.kind')='needs'
               AND json_extract(card,'$.goal_revision')=?2
               AND json_extract(card,'$.checker_turn_id')=?3
               AND json_extract(card,'$.state')='asked'",
            params![
                if answer == "holds" {
                    "answered"
                } else {
                    "continued"
                },
                revision,
                checker
            ],
        )?;
        if answer == "not_yet" {
            store.conn.execute(
                "DELETE FROM overseer_global_goal_check WHERE id=1 AND revision=?1",
                [revision],
            )?;
            store.conn.execute(
                "UPDATE overseer_global_goal_due SET due_seq=MAX(due_seq,?1),reason=?2,
                run_id=NULL,turn_id=NULL,updated_ms=?3 WHERE id=1 AND revision=?4",
                params![
                    due_seq,
                    format!("owner direction: {reason}"),
                    now(),
                    revision
                ],
            )?;
        }
        tx.commit()?;
        drop(store);
        self.emit(None, None, "goal_state", "owner", "exact", goal.clone())?;
        Ok(goal)
    }

    /// One durable pending check is launched through Overseer's ordinary turn
    /// admission. A missing native answer pauses it instead of spending again.
    pub(crate) fn overseer_global_goal_tick(self: &Arc<Self>) -> Result<()> {
        let gate = self.work_unit_gate("global_goal");
        let _guard = gate.lock().unwrap();
        let Some(mut goal) = read(self)? else {
            return Ok(());
        };
        if matches!(goal["state"].as_str(), Some("working" | "waiting_on_you"))
            && goal["set_ms"]
                .as_i64()
                .zip(goal["limits"]["duration_ms"].as_i64())
                .is_some_and(|(set_ms, duration_ms)| now() >= set_ms.saturating_add(duration_ms))
        {
            goal["state"] = json!("stuck");
            goal["reason"] = json!("Stopped: the goal's time limit was reached.");
            let revision = goal["revision"].as_i64().unwrap_or(0);
            let store = self.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            let report_event = insert_terminal_report(&store.conn, &mut goal)?;
            store.conn.execute(
                "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                params![serde_json::to_string(&goal)?, revision],
            )?;
            store.conn.execute("UPDATE overseer_global_goal_check SET phase='failed',reason=?1 WHERE id=1 AND revision=?2 AND phase IN ('launching','running')",
                params![goal["reason"].as_str(), revision])?;
            close_waiting_cards(&store.conn, revision, "expired")?;
            tx.commit()?;
            drop(store);
            if let Some((session_id, session_run, message)) = report_event {
                self.emit(None, session_run.as_deref(), "overseer_message", "daemon", "exact",
                    json!({"session":session_id,"message":message,"turn":null}))?;
            }
            self.emit(None, None, "goal_state", "daemon", "exact", goal)?;
            return Ok(());
        }
        if let Some(checker_turn) = goal["awaiting_action_turn"].as_str().map(str::to_string) {
            let revision = goal["revision"].as_i64().unwrap_or(0);
            let waiting = {
                let store = self.store.lock().unwrap();
                goal_action_wait(&store.conn, revision, &checker_turn)?
            };
            if let Some(waiting) = waiting {
                let (state, reason, kind, proposal) = match waiting {
                    GoalActionWait::Approval(id) => ("waiting_on_you", "Waiting for your answer to a goal action proposal.", "approval", id),
                    GoalActionWait::AgentWork(id) => ("working", "Waiting for the proposed agent work to finish.", "agent", id),
                };
                if goal["state"] != state || goal["awaiting_kind"] != kind || goal["awaiting_proposal"] != proposal {
                    goal["state"] = json!(state);
                    goal["reason"] = json!(reason);
                    goal["awaiting_kind"] = json!(kind);
                    goal["awaiting_proposal"] = json!(proposal);
                    self.store.lock().unwrap().conn.execute(
                        "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                        params![serde_json::to_string(&goal)?, revision],
                    )?;
                    self.emit(None, None, "goal_state", "daemon", "exact", goal)?;
                }
                return Ok(());
            }
            // The proposal was declined, or every dispatched work item ended.
            // Recheck once from the durable due intent; never replay the action.
            for key in ["awaiting_action_turn", "awaiting_kind", "awaiting_proposal"] {
                goal.as_object_mut().unwrap().remove(key);
            }
            goal["state"] = json!("working");
            goal["reason"] = json!("Checking again after the proposed action was resolved.");
            let store = self.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            let next_due = store.max_seq()? + 1;
            store.conn.execute(
                "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                params![serde_json::to_string(&goal)?, revision],
            )?;
            store.conn.execute(
                "UPDATE overseer_global_goal_due SET due_seq=MAX(due_seq,?1),reason='proposed action resolved',run_id=NULL,turn_id=NULL,updated_ms=?2 WHERE id=1 AND revision=?3",
                params![next_due, now(), revision],
            )?;
            tx.commit()?;
            drop(store);
            self.emit(None, None, "goal_state", "daemon", "exact", goal)?;
            return Ok(());
        }
        if goal["state"] != "working" {
            self.ensure_global_goal_needs_card(&goal)?;
            return Ok(());
        }
        let revision = goal["revision"].as_i64().unwrap_or(0);
        let check: Option<(i64, i64, String, Option<String>, Option<String>)> = {
            let store = self.store.lock().unwrap();
            store.conn.query_row(
                "SELECT revision,due_seq,phase,turn_id,reason FROM overseer_global_goal_check WHERE id=1",
                [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?))
            ).optional()?
        };
        if let Some((checked_revision, checked_due, phase, turn_id, launch_reason)) = check {
            if checked_revision != revision {
                return Ok(());
            }
            if phase == "launching" {
                // The claim is durable before start_turn writes a turn. After a crash,
                // a unique marker proves whether that paid turn was ever created.
                // Without a matching turn, dropping only this claim is safe; the due
                // intent remains and the next tick may try its first real turn.
                if launch_reason.as_deref().is_some_and(|r| r.starts_with("global-goal-launch:")) {
                    let store = self.store.lock().unwrap();
                    let started: bool = store.conn.query_row(
                        "SELECT EXISTS(SELECT 1 FROM turns WHERE instr(prompt,?1)>0)",
                        [launch_reason.as_deref().unwrap()], |row| row.get(0),
                    )?;
                    if !started {
                        store.conn.execute(
                            "DELETE FROM overseer_global_goal_check WHERE id=1 AND revision=?1 AND due_seq=?2 AND phase='launching' AND reason=?3",
                            params![revision, checked_due, launch_reason],
                        )?;
                        return Ok(());
                    }
                }
                goal["state"] = json!("paused");
                goal["reason"] = json!(
                    "The goal check's launch was interrupted after a turn may have started; it needs a fresh owner direction."
                );
            } else if phase == "running" {
                let Some(turn_id) = turn_id else {
                    return Ok(());
                };
                let turn = self.store.lock().unwrap().turn(&turn_id)?;
                if turn.as_ref().is_none_or(|t| t.ended_ms.is_none()) {
                    return Ok(());
                }
                let answer: Option<(String, String, String)> = {
                    let store = self.store.lock().unwrap();
                    store
                        .conn
                        .query_row(
                            "SELECT result,reason,evidence FROM overseer_global_goal_result
                        WHERE turn_id=?1 AND revision=?2 AND due_seq=?3",
                            params![turn_id, revision, checked_due],
                            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                        )
                        .optional()?
                };
                if turn.as_ref().is_some_and(|t| t.status == "completed") {
                    if let Some((result, reason, evidence)) = answer {
                        self.flush_completed_generic_goal_progress(revision)?;
                        let (settled_seq, progress_since_last, action_wait, blocked_part) = {
                            let store = self.store.lock().unwrap();
                            let settled_seq = store.max_seq()?;
                            let previous_seq = goal["checks"]
                                .as_array()
                                .and_then(|checks| checks.last())
                                .and_then(|check| check["settled_seq"].as_i64())
                                .unwrap_or(0);
                            let progress = goal_scoped_progress(
                                &store.conn,
                                previous_seq,
                                settled_seq,
                                goal["set_ms"].as_i64().unwrap_or(0),
                                revision,
                            )?;
                            let action_wait = if result == "not_yet" {
                                goal_action_wait(&store.conn, revision, &turn_id)?
                            } else { None };
                            let pending: Option<(String,String,String)> = store.conn.query_row(
                                "SELECT part_id,run_id,request_id FROM overseer_global_goal_part_result
                                 WHERE turn_id=?1 AND revision=?2 AND due_seq=?3",
                                params![turn_id, revision, checked_due],
                                |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?;
                            let blocked_part = match pending {
                                Some((id,run,request)) => persisted_blocked_part(&store,revision,
                                    checked_due,&turn_id,&id,&run,&request)?,
                                None => None,
                            };
                            (settled_seq, progress, action_wait, blocked_part)
                        };
                        let prior = goal["checks"].as_array().and_then(|checks| checks.last());
                        let streak = if result == "not_yet"
                            && prior.is_some_and(|check| {
                                check["result"] == "not_yet" && check["reason"] == reason
                            })
                            && !progress_since_last
                        {
                            prior
                                .and_then(|check| check["no_progress_streak"].as_i64())
                                .unwrap_or(1)
                                + 1
                        } else if result == "not_yet" {
                            1
                        } else {
                            0
                        };
                        goal["checks"].as_array_mut().ok_or_else(||anyhow!("goal checks unavailable"))?
                            .push(json!({"revision":revision,"due_seq":checked_due,"checker_turn_id":turn_id,
                                "result":result.clone(),"reason":reason.clone(),"evidence":evidence,
                                "settled_seq":settled_seq,"no_progress_streak":streak}));
                        goal["self_started_turns"] =
                            json!(goal["self_started_turns"].as_i64().unwrap_or(0) + 1);
                        let turn_limit_reached = result == "not_yet"
                            && goal["self_started_turns"].as_i64().unwrap_or(0)
                                >= goal["limits"]["turns"].as_i64().unwrap_or(100);
                        if let Some(parts) = goal["parts"].as_array_mut() {
                            if let Some(blocked) = blocked_part.as_ref() {
                                if let Some(part) = parts.iter_mut().find(|part|
                                    part["id"] == blocked["id"] && part["state"] == "active") {
                                    part["state"] = json!("blocked");
                                    part["reason"] = json!(reason);
                                    part["evidence"] = json!(evidence);
                                    part["need"] = blocked.clone();
                                    part["blocked_ms"] = json!(now());
                                }
                            }
                            if result == "holds" {
                                for part in parts.iter_mut().filter(|part| part["state"] == "active") {
                                    part["state"] = json!("done");
                                    part["evidence"] = json!(evidence);
                                }
                            }
                        }
                        let blocked_count = goal["parts"].as_array().map_or(0, |parts|
                            parts.iter().filter(|part| part["state"] == "blocked").count());
                        let active_count = goal["parts"].as_array().map_or(0, |parts|
                            parts.iter().filter(|part| part["state"] == "active").count());
                        let done_count = goal["parts"].as_array().map_or(0, |parts|
                            parts.iter().filter(|part| part["state"] == "done").count());
                        let action_wait = if blocked_count > 0 && active_count == 0 {
                            None
                        } else { action_wait };
                        goal["reason"] = json!(reason.clone());
                        goal["state"] = json!(match result.as_str() {
                            _ if blocked_count > 0 && active_count == 0 && done_count == 0 => "waiting_on_you",
                            _ if blocked_count > 0 && active_count == 0 => "partial",
                            "holds" => "done",
                            "needs_owner" => "waiting_on_you",
                            _ if matches!(&action_wait, Some(GoalActionWait::Approval(_))) => "waiting_on_you",
                            _ if action_wait.is_some() => "working",
                            _ if turn_limit_reached || streak >= 3 => "stuck",
                            _ => "working",
                        });
                        if result == "not_yet" {
                            goal["reason"] = json!(match &action_wait {
                                _ if blocked_count > 0 && active_count == 0 && done_count == 0 =>
                                    "All active work waits on an exact owner permission.".to_string(),
                                _ if blocked_count > 0 && active_count == 0 =>
                                    "Reachable work is complete; an owner-only part remains incomplete.".to_string(),
                                Some(GoalActionWait::Approval(_)) => "Waiting for your answer to a goal action proposal.".to_string(),
                                Some(GoalActionWait::AgentWork(_)) => "Waiting for the proposed agent work to finish.".to_string(),
                                None if turn_limit_reached => format!("Stopped: the goal's turn limit was reached. {reason}"),
                                None if streak >= 3 => format!("Stopped: no progress after three checks. {reason}"),
                                None => format!("Not yet: {reason} Checking again."),
                            });
                            if let Some(waiting) = &action_wait {
                                goal["awaiting_action_turn"] = json!(turn_id);
                                let (kind, proposal) = match waiting {
                                    GoalActionWait::Approval(id) => ("approval", id),
                                    GoalActionWait::AgentWork(id) => ("agent", id),
                                };
                                goal["awaiting_kind"] = json!(kind);
                                goal["awaiting_proposal"] = json!(proposal);
                            }
                        }
                        let store = self.store.lock().unwrap();
                        let tx = store.conn.unchecked_transaction()?;
                        let report_event = insert_terminal_report(&store.conn, &mut goal)?;
                        store.conn.execute(
                            "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                            params![serde_json::to_string(&goal)?, revision],
                        )?;
                        if result == "not_yet" && (blocked_count == 0 || active_count > 0)
                            && ((!turn_limit_reached && streak < 3) || action_wait.is_some()) {
                            store.conn.execute(
                                "DELETE FROM overseer_global_goal_check WHERE id=1 AND revision=?1",
                                [revision],
                            )?;
                            if action_wait.is_none() {
                                // Keep the completed checker's identity on its retry intent.
                                // A late terminal event from the same turn must not move the due
                                // boundary again, including after daemon restart.
                                store.conn.execute("UPDATE overseer_global_goal_due
                                    SET due_seq=MAX(due_seq,?1),reason=?2,run_id=NULL,
                                        turn_id=CASE WHEN due_seq<=?1 THEN ?5 ELSE turn_id END,updated_ms=?3
                                    WHERE id=1 AND revision=?4",
                                    params![settled_seq+1, format!("previous check: {reason}"), now(), revision, turn_id])?;
                            }
                        } else {
                            store.conn.execute("UPDATE overseer_global_goal_check SET phase='settled',reason=?1 WHERE id=1 AND revision=?2",
                                params![reason,revision])?;
                        }
                        store.conn.execute("UPDATE overseer_global_goal_due SET checked_seq=MAX(checked_seq,?1) WHERE id=1 AND revision=?2",
                            params![checked_due,revision])?;
                        tx.commit()?;
                        drop(store);
                        if let Some((session_id, session_run, message)) = report_event {
                            self.emit(None, session_run.as_deref(), "overseer_message", "daemon", "exact",
                                json!({"session":session_id,"message":message,"turn":null}))?;
                        }
                        self.emit(None, None, "goal_check", "overseer", "exact", goal.clone())?;
                        self.emit(None, None, "goal_state", "daemon", "exact", goal.clone())?;
                        self.ensure_global_goal_needs_card(&goal)?;
                        return Ok(());
                    }
                }
                goal["state"] = json!("paused");
                goal["reason"] =
                    json!("Overseer finished a check turn without a bound goal answer.");
            } else {
                return Ok(());
            }
            let store = self.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            store.conn.execute(
                "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                params![serde_json::to_string(&goal)?, revision],
            )?;
            store.conn.execute("UPDATE overseer_global_goal_check SET phase='failed',reason=?1 WHERE id=1 AND revision=?2",
                params![goal["reason"].as_str(),revision])?;
            tx.commit()?;
            drop(store);
            self.emit(None, None, "goal_state", "daemon", "exact", goal)?;
            return Ok(());
        }
        let due: Option<(i64, i64, i64, String, Option<String>)> = {
            let store = self.store.lock().unwrap();
            store.conn.query_row("SELECT revision,due_seq,checked_seq,reason,run_id FROM overseer_global_goal_due WHERE id=1",
                [],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?))).optional()?
        };
        let Some((due_revision, due_seq, checked_seq, reason, source_run)) = due else {
            return Ok(());
        };
        if due_revision != revision || due_seq <= checked_seq {
            return Ok(());
        }
        // Later slices will add command and owner checks. Do not start a model
        // turn for a check kind it cannot yet finish.
        if goal["check"]["kind"] != "read" {
            return Ok(());
        }
        let session = self.overseer_session()?;
        let Some(overseer) = session["run_id"].as_str() else {
            return Ok(());
        };
        if self.self_started_today() >= self.cap_of() {
            let waiting = "Waiting: Overseer's daily self-started turn cap was reached.";
            if goal["reason"] != waiting {
                goal["reason"] = json!(waiting);
                self.store.lock().unwrap().conn.execute(
                    "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                    params![serde_json::to_string(&goal)?, revision],
                )?;
                self.emit(None, None, "goal_state", "daemon", "exact", goal.clone())?;
            }
            return Ok(());
        }
        let overseer_run = self.run(overseer)?;
        if crate::daemon::ACTIVE.contains(&overseer_run.status.as_str()) {
            if overseer_run.status == "waiting_for_user"
                && overseer_run.attention.as_ref().is_some_and(|a| a["kind"] == "permission")
            {
                let waiting = "Waiting for the owner's answer to Overseer's permission request.";
                if goal["reason"] != waiting {
                    goal["reason"] = json!(waiting);
                    self.store.lock().unwrap().conn.execute(
                        "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                        params![serde_json::to_string(&goal)?, revision],
                    )?;
                    self.emit(None, None, "goal_state", "daemon", "exact", goal.clone())?;
                }
            }
            return Ok(());
        }
        let _publication = super::session::native_turn_start_guard()?;
        // The publication guard freezes the new turn's native origin until its
        // revision and turn identity are stored below.
        let session = self.overseer_session()?;
        let Some(overseer) = session["run_id"].as_str() else {
            return Ok(());
        };
        if self.self_started_today() >= self.cap_of()
            || crate::daemon::ACTIVE.contains(&self.run(overseer)?.status.as_str()) {
            return Ok(());
        }
        let launch_token = format!("global-goal-launch:{}", uuid::Uuid::new_v4().simple());
        {
            let store = self.store.lock().unwrap();
            store.conn.execute("INSERT INTO overseer_global_goal_check(id,revision,due_seq,phase,turn_id,reason,created_ms)
                VALUES(1,?1,?2,'launching',NULL,?3,?4)",params![revision,due_seq,launch_token,now()])?;
        }
        if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_some() {
          if let Some(dir) = crate::test_hooks::var_os("OVERSEER_TEST_GOAL_LAUNCH_GATE") {
            let dir = std::path::PathBuf::from(dir);
            std::fs::write(dir.join("claimed"), "check launch claimed")?;
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while !dir.join("release").exists() {
                if std::time::Instant::now() >= deadline { bail!("fixture goal launch gate timed out"); }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
          }
        }
        let parts = goal["parts"].as_array().map(|parts| {
            let active = parts.iter().filter(|part| part["state"] == "active")
                .map(|part| format!("{}: {}", part["id"].as_str().unwrap_or(""),part["condition"].as_str().unwrap_or("")))
                .collect::<Vec<_>>().join("; ");
            let blocked = parts.iter().filter(|part| part["state"] == "blocked")
                .map(|part| format!("{}: {}", part["id"].as_str().unwrap_or(""),part["condition"].as_str().unwrap_or("")))
                .collect::<Vec<_>>().join("; ");
            format!("\nOwner-approved active parts: {active}\nSet-aside owner-only parts (do not retry them): {blocked}\nA Holds result means only the active parts hold while any part remains blocked. To set aside a part, goal_check may include blocked_part with its approved id and exact run_id, plus a native request_id or the dependency_id already frozen on that part; the daemon independently verifies the authority.")
        }).unwrap_or_default();
        let prompt=format!("Check your global goal: {}\nCheck: read the agents' actual work and say whether the condition holds. Use the roster and agent tools for evidence. Report progress plainly, and use goal_check with revision {}, result holds or not_yet, a reason and evidence. Ordinary prose is not a bound goal answer.{}\nThis check is due because {}{}.\nCheck launch: {}",
            goal["condition"].as_str().unwrap_or(""),revision,parts,reason,
            source_run.as_deref().map(|r|format!(" (agent {r})")).unwrap_or_default(),launch_token);
        match self.overseer_turn_with_cause(
            &session,
            &prompt,
            session["harness"].as_str().unwrap_or("claude"),
            session["model"].as_str(),
            "goal",
        ) {
            Ok(started) => {
                if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_some() {
                  if let Some(dir) = crate::test_hooks::var_os("OVERSEER_TEST_GOAL_BOUND_GATE") {
                    let dir = std::path::PathBuf::from(dir);
                    std::fs::write(dir.join("started"), "check turn started")?;
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
                    while !dir.join("release").exists() {
                        if std::time::Instant::now() >= deadline { bail!("fixture goal binding gate timed out"); }
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                  }
                }
                let turn = started["turn"]
                    .as_str()
                    .ok_or_else(|| anyhow!("goal check had no turn"))?;
                self.store.lock().unwrap().conn.execute(
                    "UPDATE overseer_global_goal_check SET phase='running',turn_id=?1 WHERE id=1 AND revision=?2 AND due_seq=?3 AND phase='launching'",
                    params![turn,revision,due_seq])?;
            }
            Err(error) => {
                goal["state"] = json!("paused");
                goal["reason"] = json!(format!(
                    "Overseer could not start the global goal check: {error}"
                ));
                let store = self.store.lock().unwrap();
                let tx = store.conn.unchecked_transaction()?;
                store.conn.execute(
                    "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=?2",
                    params![serde_json::to_string(&goal)?, revision],
                )?;
                store.conn.execute("UPDATE overseer_global_goal_check SET phase='failed',reason=?1 WHERE id=1 AND revision=?2",
                    params![goal["reason"].as_str(),revision])?;
                tx.commit()?;
                return Ok(());
            }
        }
        Ok(())
    }
}
