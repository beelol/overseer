//! Steering a working agent: the owner's message goes into the running turn, without stopping it,
//! through the harness's own mid-turn input (the rule: Enter steers, Ctrl+Enter queues).
//!
//! - Claude Code (stream-json input, verified against 2.1.311): a `user` message written to the
//!   live process's stdin with a client `uuid` enters Claude Code's command queue (priority
//!   `next`) and is folded into the running turn at its next model call. Claude Code reports its
//!   fate as `command_lifecycle` frames (`queued`, `started`, then `completed`, `cancelled`,
//!   `discarded` or `refused`); a `result` lists the uuids it consumed (`user_message_uuids`) and
//!   counts user sends still waiting (`queued_turn_count`, > 0 means another result follows).
//! - Codex app-server: `turn/steer` with the active turn's id (`expectedTurnId`); the request fails
//!   when that turn is no longer active.
//! - Everything else (Codex exec, OpenCode, a generic process): no mid-turn input; the message is
//!   queued for when the turn ends, and says so.
//!
//! A steer the harness turns down, or that cannot reach it before the turn ends, is put in the
//! queue rather than lost.
use crate::daemon::{now, Daemon, ACTIVE};
use crate::store::{Run, Store};
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

/// Why a harness cannot take a message mid-turn, as the chat says it.
pub const NOT_NATIVE: &str = "this agent can't take messages mid-turn";

/// The first Claude Code release whose stream-json steering was checked (its bundled SDK schema:
/// `command_lifecycle`, `user_message_uuids`, `queued_turn_count`).
const CLAUDE_STEER_FROM: (u64, u64, u64) = (2, 1, 311);

/// A steer written to a harness that has not yet said what became of it.
#[derive(Debug, Clone)]
pub struct Pending {
    pub text: String,
    pub source: String,
    /// Claude Code drained it into a turn (`command_lifecycle` `started`): the model has seen it.
    pub started: bool,
}

#[derive(Debug, PartialEq)]
pub enum Plan {
    Claude,
    CodexApp,
    Queue(&'static str),
}

fn version_triplet(text: &str) -> Option<(u64, u64, u64)> {
    let word = text.split_whitespace().next()?;
    let mut parts = word.split('.').map(|p| p.parse::<u64>().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// Whether this harness (and version) takes a message mid-turn natively.
pub fn plan(harness: &str, version: Option<&str>) -> Plan {
    match harness {
        "claude" if version.and_then(version_triplet).is_some_and(|v| v >= CLAUDE_STEER_FROM) => Plan::Claude,
        "claude" => Plan::Queue("this Claude Code version is not checked for messages mid-turn"),
        "codex-app" => Plan::CodexApp,
        _ => Plan::Queue(NOT_NATIVE),
    }
}

/// Claude Code's stream-json user message, with the uuid its lifecycle frames name.
pub fn claude_line(uuid: &str, text: &str) -> String {
    format!("{}\n", json!({"type": "user", "uuid": uuid, "parent_tool_use_id": null, "priority": "next",
        "message": {"role": "user", "content": text}}))
}

/// Codex app-server's `turn/steer` for the active turn.
pub fn codex_request(uuid: &str, thread: &str, turn: &str, text: &str) -> String {
    format!("{}\n", json!({"id": format!("{RPC_PREFIX}{uuid}"), "method": "turn/steer",
        "params": {"threadId": thread, "expectedTurnId": turn, "clientUserMessageId": uuid,
            "input": [{"type": "text", "text": text, "text_elements": []}]}}))
}

pub const RPC_PREFIX: &str = "ovs-steer-";

enum Delivery<'a> {
    Message(&'a str),
    ConflictHint,
}

impl Daemon {
    /// `run.steer`: the message goes into the running turn where the harness allows it, else to the
    /// queue (said so); an agent that is not working gets it as a normal follow-up.
    pub fn steer_message(self: &Arc<Self>, run_id: &str, text: &str, source: &str, detail: Value) -> Result<Value> {
        let text = text.trim();
        if text.is_empty() { bail!("a message needs words"); }
        let owner = self.queue_owner(run_id);
        let run = self.run(&owner)?;
        crate::overseer::message_queue::check_agent(detail["options"].get("expected_route"), &run)?;
        self.validate_follow_up_target(&run)?;
        if run.parent_run_id.is_some() {
            bail!("{} is a native child; it is steered through its parent", run.title);
        }
        let queue = |why: Option<&str>| -> Result<Value> {
            let mut detail = detail.clone();
            if let Some(why) = why { detail["steer_fallback"] = json!(why); }
            let delivery = self.queue_message(&owner, text, source, detail)?;
            // A process that reads its input line by line (generic) took it at once.
            let why = if delivery == "queued" { why } else { None };
            Ok(json!({"delivery": delivery, "native": false, "why": why}))
        };
        // Idle, answering a question, held or paused: what the queue does with any message.
        let paused = self.queued_messages(&owner)?["paused"] == true;
        if !ACTIVE.contains(&run.status.as_str()) || self.open_question(&owner).is_some() || self.hold_of(&owner).is_some() || paused {
            return queue(None);
        }
        // Native mid-turn input carries text only and cannot change the running model.
        let options = &detail["options"];
        let changed = |key: &str, current: Option<&str>| options[key].as_str().is_some_and(|v| v != current.unwrap_or_default());
        if changed("model", run.model.as_deref()) || changed("effort", run.effort.as_deref())
            || options["permission_mode"].is_string() || options["images"].as_array().is_some_and(|images| !images.is_empty())
        {
            return queue(Some("these message settings need the next turn"));
        }
        match self.steer_into(&run, text, source)? {
            Ok(id) => Ok(json!({"delivery": "steered", "native": true, "id": id})),
            Err(why) => queue(Some(why)),
        }
    }

    /// Into this run's running turn if its harness takes it mid-turn: the steer's id, or why not.
    pub(crate) fn steer_into(self: &Arc<Self>, run: &Run, text: &str, source: &str) -> Result<std::result::Result<String, &'static str>> {
        let plan = plan(&run.harness, run.harness_version.as_deref());
        if let Plan::Queue(why) = plan { return Ok(Err(why)); }
        self.steer_native(run, plan, text, Delivery::Message(source))
    }

    /// A transient coordination hint is useful only inside this turn. It must never
    /// answer a pending question, go to a successor, or cause a follow-up turn.
    pub(crate) fn steer_conflict(self: &Arc<Self>, run_id: &str, text: &str) -> Result<()> {
        let run = self.run(run_id)?;
        let plan = plan(&run.harness, run.harness_version.as_deref());
        if matches!(plan, Plan::Queue(_)) || run.status != "running" || self.queue_owner(run_id) != run_id {
            return Ok(());
        }
        if self.open_question(run_id).is_some() || self.queued_messages(run_id)?["paused"] == true {
            return Ok(());
        }
        if self.validate_follow_up_target(&run).is_ok() {
            let _ = self.steer_native(&run, plan, text, Delivery::ConflictHint)?;
        }
        Ok(())
    }

    /// Writes the message to the live process, or says why it cannot (no live process or open
    /// turn yet, or the turn has just ended): the caller queues it instead.
    fn steer_native(self: &Arc<Self>, run: &Run, plan: Plan, text: &str, delivery: Delivery<'_>) -> Result<std::result::Result<String, &'static str>> {
        const NOT_YET: &str = "the agent is not running yet";
        const ENDING: &str = "its turn was ending";
        let source = match delivery {
            Delivery::Message(source) => source,
            Delivery::ConflictHint => "overseer",
        };
        let said = if source == "overseer" { format!("{}{text}", crate::overseer::session::FROM_OVERSEER) } else { text.to_string() };
        let uuid = uuid::Uuid::new_v4().to_string();
        // The tail reads the harness's output under this gate: once a turn's end is applied, its
        // open turn is closed, so a steer either lands in an open turn or is queued.
        let gate = self.native_process_gate(&run.id);
        let _process = gate.lock().unwrap();
        let line = {
            let store = self.store.lock().unwrap();
            let Some(current) = store.run(&run.id)? else { return Ok(Err(ENDING)) };
            if matches!(delivery, Delivery::ConflictHint) && current.status != "running" { return Ok(Err(ENDING)); }
            if current.process_generation != run.process_generation { return Ok(Err(ENDING)); }
            if !matches!(current.status.as_str(), "starting" | "running" | "waiting_for_user") { return Ok(Err(NOT_YET)); }
            if !store.turns(&run.id)?.iter().any(|t| t.ended_ms.is_none()) { return Ok(Err(ENDING)); }
            let Some((dir, _, _)) = store.run_process(&run.id)? else { return Ok(Err(NOT_YET)) };
            let line = match plan {
                Plan::Claude => claude_line(&uuid, &said),
                Plan::CodexApp => {
                    // turn/steer names the active turn; until the app server has said which, wait.
                    let turn = std::fs::read_to_string(Path::new(&dir).join("turn.id")).unwrap_or_default();
                    let (Some(thread), false) = (current.native_id.as_deref(), turn.trim().is_empty()) else { return Ok(Err(NOT_YET)) };
                    codex_request(&uuid, thread, turn.trim(), &said)
                }
                Plan::Queue(why) => return Ok(Err(why)),
            };
            // Only durable messages need a fallback when the harness rejects or drops a steer.
            if matches!(delivery, Delivery::Message(_)) {
                self.steers.lock().unwrap().entry(run.id.clone()).or_default()
                    .insert(uuid.clone(), Pending { text: said.clone(), source: source.to_string(), started: false });
            }
            line
        };
        if self.send_stdin_now(run, &line).is_err() {
            self.forget_steer(&run.id, &uuid);
            return Ok(Err(ENDING));
        }
        drop(_process);
        self.emit(Some(&run.task_id), Some(&run.id), "steered", source, "exact",
            json!({"text": text, "id": uuid, "harness": run.harness, "native": true}))?;
        Ok(Ok(uuid))
    }

    fn forget_steer(&self, run_id: &str, uuid: &str) -> Option<Pending> {
        let mut all = self.steers.lock().unwrap();
        let mine = all.get_mut(run_id)?;
        let gone = mine.remove(uuid);
        if mine.is_empty() { all.remove(run_id); }
        gone
    }

    /// At a turn's result: whether a steer sent to this run is still owed a turn. One Claude Code
    /// already drained into a turn was seen by the model and is done with.
    pub(crate) fn steers_outstanding(&self, run_id: &str) -> bool {
        let mut all = self.steers.lock().unwrap();
        let Some(mine) = all.get_mut(run_id) else { return false };
        mine.retain(|_, p| !p.started);
        let owed = !mine.is_empty();
        if !owed { all.remove(run_id); }
        owed
    }

    /// Claude Code said what became of a steer (`command_lifecycle`). A message it refused, or
    /// dropped before the model saw it, goes to the queue.
    pub(crate) fn steer_state(&self, store: &Store, run: &Run, uuid: &str, state: &str, out: &mut Vec<Requeued>) -> Result<()> {
        match state {
            "started" => { if let Some(p) = self.steers.lock().unwrap().get_mut(&run.id).and_then(|m| m.get_mut(uuid)) { p.started = true; } }
            "completed" => { self.forget_steer(&run.id, uuid); }
            "cancelled" | "discarded" | "refused" => {
                if let Some(p) = self.forget_steer(&run.id, uuid) {
                    if !p.started { requeue(store, run, &p, &format!("Claude Code {state} it mid-turn"), out)?; }
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// A result's consumed uuids: those steers reached the model.
    pub(crate) fn steers_consumed(&self, run_id: &str, ids: &[String]) {
        for id in ids { self.forget_steer(run_id, id); }
    }

    /// Codex's answer to `turn/steer`: taken, or turned down (then queued).
    pub(crate) fn steer_answered(&self, store: &Store, run: &Run, rpc_id: &str, error: Option<&Value>, out: &mut Vec<Requeued>) -> Result<()> {
        let uuid = rpc_id.trim_start_matches(RPC_PREFIX);
        let Some(p) = self.forget_steer(&run.id, uuid) else { return Ok(()) };
        if let Some(error) = error {
            let msg = error["message"].as_str().map(str::to_string).unwrap_or_else(|| error.to_string());
            requeue(store, run, &p, &format!("Codex did not take it mid-turn ({})", crate::adapters::truncate(&msg, 200)), out)?;
        }
        Ok(())
    }

    /// The process is ending its last turn: anything still unanswered goes to the queue (a steer
    /// Claude Code drained into the turn was seen by the model and is not sent twice).
    pub(crate) fn steers_closing(&self, store: &Store, run: &Run, out: &mut Vec<Requeued>) -> Result<()> {
        let left = self.steers.lock().unwrap().remove(&run.id).unwrap_or_default();
        for p in left.values().filter(|p| !p.started) {
            requeue(store, run, p, "its turn ended before it could take it", out)?;
        }
        Ok(())
    }

    /// Stdin write for a steer: the caller already holds the native process gate.
    fn send_stdin_now(&self, run: &Run, data: &str) -> Result<()> {
        let socket = self.control_socket(run)?;
        let reply = crate::shim::native_reply::control(&socket, &json!({"op": "stdin", "data": data}))?;
        if reply["ok"] != true { bail!("could not write to the harness"); }
        Ok(())
    }
}

/// A steer put in the queue: the `queued` event the tail writes for it (source, queue owner, payload).
pub type Requeued = (String, String, Value);

/// Into the run's queue (delivered when the turn ends), with why, inside the tail's transaction.
fn requeue(store: &Store, run: &Run, p: &Pending, why: &str, out: &mut Vec<Requeued>) -> Result<()> {
    // Overseer's own run: its kept messages go with its next turn, as any sent while it answers.
    let session: Option<String> = store.conn.query_row("SELECT id FROM overseer_sessions WHERE run_id=?1 AND archived_ms IS NULL", [&run.id], |r| r.get(0)).ok();
    if let Some(session) = session {
        store.conn.execute("INSERT INTO overseer_pending(session_id, message_id, ts, text) VALUES(?1, NULL, ?2, ?3)", rusqlite::params![session, now(), p.text])?;
        return Ok(());
    }
    let owner: String = store.conn.query_row("SELECT owner_id FROM queue_owners WHERE run_id=?1", [&run.id], |r| r.get(0)).unwrap_or_else(|_| run.id.clone());
    let detail = json!({"steer_fallback": why});
    store.insert_queued_message(&owner, &p.source, &p.text, &detail)?;
    let shown = p.text.strip_prefix(crate::overseer::session::FROM_OVERSEER).unwrap_or(&p.text);
    out.push((p.source.clone(), owner, json!({"text": shown, "detail": detail})));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_follow_the_harness_and_its_version() {
        assert_eq!(plan("claude", Some("2.1.311 (Claude Code)")), Plan::Claude);
        assert_eq!(plan("claude", Some("2.2.0 (Claude Code)")), Plan::Claude);
        assert!(matches!(plan("claude", Some("2.1.306 (Claude Code)")), Plan::Queue(_)));
        assert!(matches!(plan("claude", Some("claude-fixture 0.0.0 (synthetic)")), Plan::Queue(_)));
        assert!(matches!(plan("claude", None), Plan::Queue(_)));
        assert_eq!(plan("codex-app", None), Plan::CodexApp);
        for harness in ["codex", "opencode", "opencode-serve", "generic"] {
            assert_eq!(plan(harness, Some("1.0.0")), Plan::Queue(NOT_NATIVE));
        }
    }

    #[test]
    fn claude_codes_answers_are_read() {
        use crate::adapters::{parse_claude, Norm};
        assert_eq!(parse_claude(&json!({"type": "command_lifecycle", "command_uuid": "u-1", "state": "started", "uuid": "x", "session_id": "s"})),
            vec![Norm::SteerState { id: "u-1".into(), state: "started".into() }]);
        let result = parse_claude(&json!({"type": "result", "subtype": "success", "is_error": false, "result": "done",
            "user_message_uuid": "u-2", "user_message_uuids": ["u-1", "u-2"], "queued_turn_count": 1}));
        assert!(result.contains(&Norm::SteerConsumed { ids: vec!["u-1".into(), "u-2".into()], queued: 1 }), "{result:?}");
        let at = |n: &Norm| result.iter().position(|x| x == n).unwrap();
        assert!(at(&Norm::SteerConsumed { ids: vec!["u-1".into(), "u-2".into()], queued: 1 }) < result.iter().position(|x| matches!(x, Norm::TurnDone { .. })).unwrap(),
            "what the turn consumed is known before its end is applied");
        // An older producer's result (neither field): nothing about steering.
        let plain = parse_claude(&json!({"type": "result", "subtype": "success", "is_error": false, "result": "done"}));
        assert!(!plain.iter().any(|n| matches!(n, Norm::SteerConsumed { .. })));
    }

    #[test]
    fn the_lines_are_the_harnesses_own_shapes() {
        let line: Value = serde_json::from_str(claude_line("u-1", "use the new name").trim()).unwrap();
        assert_eq!(line["type"], "user");
        assert_eq!(line["uuid"], "u-1");
        assert_eq!(line["priority"], "next");
        assert_eq!(line["message"]["content"], "use the new name");
        let rpc: Value = serde_json::from_str(codex_request("u-2", "thr", "turn-9", "and tests").trim()).unwrap();
        assert_eq!(rpc["method"], "turn/steer");
        assert_eq!(rpc["id"], "ovs-steer-u-2");
        assert_eq!(rpc["params"]["expectedTurnId"], "turn-9");
        assert_eq!(rpc["params"]["threadId"], "thr");
        assert_eq!(rpc["params"]["input"][0]["text"], "and tests");
    }
}
