//! Rewind and Fork (standalone audit G4). Every turn starts with a checkpoint: `take_snapshot`
//! pins the agent's files (the index and every non-ignored file, untracked ones included) under
//! `refs/overseer/snapshots/<id>` through a private index, so the agent's branch, HEAD, index and
//! files are never touched by taking it. The owner's definition (gap-to-orchestrator):
//! rewind pauses the current task and undoes its last step.
//!
//! * Rewind to a message stops the agent if it is working, puts its files back as they were just
//!   before that message (its own worktree only: in the owner's checkout the files are left alone and
//!   the plan says why), and makes the next message continue the conversation from just before it.
//!   The message comes back for editing.
//! * Fork from a message makes a new agent in a new worktree from that checkpoint, continuing the
//!   conversation from the same point, and leaves the original as it is.
//!
//! How the conversation continues, by harness: Claude Code resumes its own session at the last
//! message before that point as a new session (`--resume <id> --resume-session-at <message>
//! --fork-session`); Codex forks a whole session (`codex exec fork <id>`), so only a fork of an
//! agent's whole conversation is native there. Anything else starts a new session with the
//! conversation so far as Overseer recorded it, ahead of the message (the fallback says so).
use crate::daemon::{now, Daemon, ACTIVE};
use crate::git;
use crate::paths;
use crate::store::{Run, Snapshot, Task, Turn, Workspace};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

pub const REWOUND: &str = "rewound";
/// The conversation handed to a new session is bounded; the latest part is kept.
const CONTEXT_LIMIT: usize = 24_000;
const MESSAGE_LIMIT: usize = 4_000;

/// How the conversation continues after a rewind or in a fork.
#[derive(Debug, Clone, PartialEq)]
enum Conversation {
    /// Nothing to continue (before the first message, or a harness that keeps no conversation).
    Fresh,
    /// The harness resumes its own session: at a message (Claude Code), or the whole of it.
    Native { session: String, at: Option<String> },
    /// A new session, given the conversation so far as Overseer recorded it.
    Handoff { context: String, why: String },
}

impl Conversation {
    fn kind(&self) -> &'static str {
        match self {
            Conversation::Fresh => "fresh",
            Conversation::Native { .. } => "native",
            Conversation::Handoff { .. } => "handoff",
        }
    }
    /// What the next launch does, kept in the run's launch record until it happens.
    fn launch(&self) -> Value {
        match self {
            Conversation::Fresh => json!({"mode": "fresh"}),
            Conversation::Native { session, at } => {
                json!({"mode": "native", "session": session, "at": at, "fork": true})
            }
            Conversation::Handoff { context, why } => {
                json!({"mode": "handoff", "context": context, "why": why})
            }
        }
    }
    fn from_launch(v: &Value) -> Option<Self> {
        match v["mode"].as_str()? {
            "fresh" => Some(Conversation::Fresh),
            "native" => Some(Conversation::Native {
                session: v["session"].as_str()?.to_string(),
                at: v["at"].as_str().map(str::to_string),
            }),
            "handoff" => Some(Conversation::Handoff {
                context: v["context"].as_str()?.to_string(),
                why: v["why"].as_str().unwrap_or_default().to_string(),
            }),
            _ => None,
        }
    }
    /// In the owner's words, for the confirmation and the chat.
    fn words(&self, harness: &str) -> String {
        let name = harness_name(harness);
        match self {
            Conversation::Fresh if harness == "generic" => "This agent keeps no conversation: its next message starts it again.".into(),
            Conversation::Fresh => "The conversation starts again from the beginning.".into(),
            Conversation::Native { at: Some(_), .. } => format!("{name} resumes its own session from just before this message (a copy; the original session is kept)."),
            Conversation::Native { at: None, .. } => format!("{name} continues a copy of its own session."),
            Conversation::Handoff { why, .. } => format!("{why} Overseer gives a new {name} session the conversation so far instead."),
        }
    }
}

fn harness_name(harness: &str) -> &'static str {
    match harness {
        "claude" => "Claude Code",
        "codex" | "codex-app" => "Codex",
        "opencode" | "opencode-serve" => "OpenCode",
        "gemini" => "Gemini",
        "antigravity" => "Antigravity",
        _ => "The agent",
    }
}

fn launch_meta(d: &Daemon, run_id: &str) -> Result<Value> {
    let store = d.store.lock().unwrap();
    let raw: Option<String> =
        store
            .conn
            .query_row("SELECT launch FROM runs WHERE id=?1", [run_id], |r| {
                r.get(0)
            })?;
    Ok(raw
        .as_deref()
        .and_then(|t| serde_json::from_str(t).ok())
        .unwrap_or_else(|| json!({})))
}

fn generic(launch: &Value) -> Value {
    launch
        .get("generic")
        .cloned()
        .filter(Value::is_object)
        .unwrap_or_else(|| {
            if launch.is_object() {
                launch.clone()
            } else {
                json!({})
            }
        })
}

/// The turns of a run that are still part of its conversation (not rewound).
fn live_turns(d: &Daemon, run_id: &str) -> Result<Vec<Turn>> {
    Ok(d.store
        .lock()
        .unwrap()
        .turns(run_id)?
        .into_iter()
        .filter(|t| t.status != REWOUND)
        .collect())
}

/// A run's events in order, up to (not including) `before` when given.
fn run_events(d: &Daemon, run_id: &str, before: Option<i64>) -> Result<Vec<crate::store::Event>> {
    let mut out = Vec::new();
    let mut after = 0;
    loop {
        let page = d
            .store
            .lock()
            .unwrap()
            .events_after(after, Some(run_id), 2000)?;
        if page.is_empty() {
            break;
        }
        after = page.last().map(|e| e.seq).unwrap_or(after);
        for e in page {
            if before.is_some_and(|b| e.seq >= b) {
                return Ok(out);
            }
            out.push(e);
        }
    }
    Ok(out)
}

/// Where a turn begins in the run's events (its `turn_started`).
fn turn_seq(d: &Daemon, run_id: &str, turn_id: &str) -> Result<Option<i64>> {
    let store = d.store.lock().unwrap();
    let seq: Option<i64> = store.conn.query_row(
        "SELECT MIN(seq) FROM events WHERE run_id=?1 AND kind='turn_started' AND json_extract(payload,'$.turn.id')=?2",
        rusqlite::params![run_id, turn_id], |r| r.get(0))?;
    Ok(seq)
}

fn clip(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_string();
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

/// The conversation as Overseer recorded it, up to `before`: the owner's messages and the agent's
/// replies, in order, bounded (the latest part is kept).
fn transcript(d: &Daemon, run_id: &str, before: Option<i64>) -> Result<String> {
    let mut parts: Vec<String> = Vec::new();
    // Rewound turns are not part of the conversation: a `rewind` event drops what came after its turn.
    let mut starts: Vec<(i64, usize)> = Vec::new();
    for e in run_events(d, run_id, before)? {
        match e.kind.as_str() {
            "turn_started" => {
                let n = e.payload["turn"]["n"].as_i64().unwrap_or(0);
                starts.push((n, parts.len()));
                // What was said, without the Mods text the turn started with: the next turn
                // applies Mods once itself.
                let prompt = crate::mods::delivery::sender_words(
                    &d.store.lock().unwrap(),
                    e.payload["turn"]["id"].as_str().unwrap_or_default(),
                    e.payload["turn"]["prompt"].as_str().unwrap_or_default(),
                );
                let prompt = prompt.trim();
                if !prompt.is_empty() {
                    parts.push(format!("You: {}", clip(prompt, MESSAGE_LIMIT)));
                }
            }
            "output" if e.payload["role"] == "assistant" => {
                let text = e.payload["text"].as_str().unwrap_or_default().trim();
                if !text.is_empty() {
                    parts.push(format!("Agent: {}", clip(text, MESSAGE_LIMIT)));
                }
            }
            "rewind" => {
                let n = e.payload["n"].as_i64().unwrap_or(i64::MAX);
                if let Some((_, at)) = starts.iter().find(|(tn, _)| *tn >= n) {
                    parts.truncate(*at);
                }
                starts.retain(|(tn, _)| *tn < n);
            }
            _ => {}
        }
    }
    let mut text = parts.join("\n\n");
    if text.len() > CONTEXT_LIMIT {
        let mut start = text.len() - CONTEXT_LIMIT;
        while !text.is_char_boundary(start) {
            start += 1;
        }
        text = format!("(earlier messages left out)\n\n{}", &text[start..]);
    }
    Ok(text)
}

fn handoff(
    d: &Daemon,
    run: &Run,
    before: Option<i64>,
    why: String,
    forked: bool,
) -> Result<Conversation> {
    let said = transcript(d, &run.id, before)?;
    if said.trim().is_empty() {
        return Ok(Conversation::Fresh);
    }
    let context = format!(
        "[From Overseer: this agent was {} to an earlier point of its conversation. Its own session cannot be resumed at that point, so this is the conversation up to there, as Overseer recorded it. The files are as they were at that point.]\n\n<conversation>\n{said}\n</conversation>",
        if forked { "forked" } else { "rewound" });
    Ok(Conversation::Handoff { context, why })
}

/// A Local agent whose project folder moved (repos.rs): Claude Code finds a session only from the folder it started in, so the next launch is a new session given the conversation so far.
pub(crate) fn folder_moved(d: &Daemon, run_id: &str, from: &str, to: &str) -> Result<()> {
    let said = transcript(d, run_id, None)?;
    let next = if said.trim().is_empty() {
        Conversation::Fresh
    } else {
        let why = format!("This project's folder moved from {from} to {to}, and Claude Code resumes a session only in the folder it started in.");
        let context = format!(
            "[From Overseer: this agent's project folder moved from {from} to {to}. Its own session stays with the old folder and cannot be resumed here, so this is the conversation so far, as Overseer recorded it. The files are as the agent left them: check them before editing and do not redo finished work.]\n\n<conversation>\n{said}\n</conversation>");
        Conversation::Handoff { context, why }
    };

    let mut launch = launch_meta(d, run_id)?;
    if launch.get("generic").is_some_and(Value::is_object) {
        launch["generic"]["rewind"] = next.launch();
    } else {
        launch["rewind"] = next.launch();
    }
    d.store.lock().unwrap().conn.execute("UPDATE runs SET launch=?2, native_id=NULL WHERE id=?1", rusqlite::params![run_id, launch.to_string()])?;
    Ok(())
}

/// The conversation so far for a task that keeps its run while its account changes (the thread stays where it is). The old account's session can't be resumed on the
/// new one, so a new session gets the conversation as Overseer recorded it, up to (not including)
/// `before_turn` when that turn is sent again. `None` when nothing was said yet.
pub(crate) fn account_switch_context(d: &Daemon, run: &Run, before_turn: Option<&str>, from: &str, to: &str, why: &str) -> Result<Option<String>> {
    let before = match before_turn { Some(id) => turn_seq(d, &run.id, id)?, None => None };
    let said = transcript(d, &run.id, before)?;
    if said.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "[From Overseer: this task moved from the account {from} to {to} ({why}). Its session there can't be resumed on this account, so this is the conversation so far, as Overseer recorded it. The files are as the task left them: check them before editing and do not redo finished work.]\n\n<conversation>\n{said}\n</conversation>")))
}

/// How the conversation continues from just before `target` (None: after the last turn).
fn conversation(
    d: &Daemon,
    run: &Run,
    target: Option<&Turn>,
    before: Option<i64>,
    forked: bool,
) -> Result<Conversation> {
    if run.harness == "generic" {
        return Ok(Conversation::Fresh);
    }
    let turns = live_turns(d, &run.id)?;
    let prior: Vec<&Turn> = match target {
        Some(t) => turns.iter().filter(|x| x.n < t.n).collect(),
        None => turns.iter().collect(),
    };
    let name = harness_name(&run.harness);
    let Some(last) = prior.last() else {
        // Before this agent's first own message: a fork continues from where it was forked.
        let meta = generic(&launch_meta(d, &run.id)?);
        return Ok(Conversation::from_launch(&meta["fork_origin"]).unwrap_or(Conversation::Fresh));
    };
    if target.is_none() {
        if let Some(session) = run
            .native_id
            .clone()
            .filter(|_| matches!(run.harness.as_str(), "claude" | "codex"))
        {
            return Ok(Conversation::Native { session, at: None });
        }
    }
    if run.harness == "claude" {
        let entry: Option<(Option<String>, String)> = d
            .store
            .lock()
            .unwrap()
            .conn
            .query_row(
                "SELECT session, entry FROM turn_entries WHERE turn_id=?1",
                [&last.id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .ok();
        if let Some((Some(session), entry)) = entry {
            return Ok(Conversation::Native {
                session,
                at: Some(entry),
            });
        }
        return handoff(
            d,
            run,
            before,
            format!(
                "{name} did not report where its session stood after turn {}.",
                last.n
            ),
            forked,
        );
    }
    let why = match run.harness.as_str() {
        "codex" | "codex-app" => format!(
            "{name} can continue only the whole of its session, not from an earlier message."
        ),
        _ => format!("{name} cannot resume its session at an earlier message."),
    };
    handoff(d, run, before, why, forked)
}

impl Daemon {
    fn rewind_target(&self, run: &Run, turn_id: Option<&str>) -> Result<(Turn, Snapshot)> {
        let turns = live_turns(self, &run.id)?;
        let turn = match turn_id {
            Some(id) => turns.iter().find(|t| t.id == id).cloned().ok_or_else(|| {
                if self
                    .store
                    .lock()
                    .unwrap()
                    .turn(id)
                    .ok()
                    .flatten()
                    .is_some_and(|t| t.run_id == run.id)
                {
                    anyhow!("that message was already rewound")
                } else {
                    anyhow!("that message is not one of this agent's own messages")
                }
            })?,
            None => turns
                .last()
                .cloned()
                .ok_or_else(|| anyhow!("this agent has no step to rewind"))?,
        };
        let snapshot = turn
            .snapshot_id
            .as_deref()
            .and_then(|id| self.store.lock().unwrap().snapshot(id).ok().flatten())
            .ok_or_else(|| anyhow!("no checkpoint was taken before turn {}", turn.n))?;
        Ok((turn, snapshot))
    }

    fn rewindable(&self, run: &Run) -> Result<()> {
        if run.parent_run_id.is_some() {
            bail!("sub-agents are rewound through their parent");
        }
        let meta = generic(&launch_meta(self, &run.id)?);
        if meta["swarm_worker"] == true
            || meta["swarm_native_director"] == true
            || meta["auto_routing"] == true
            || meta["serial_audit_director"] == true
        {
            bail!("Rewind and Fork are not available for Swarm members or automatic routing");
        }
        let store = self.store.lock().unwrap();
        let swarm = store
            .conn
            .prepare("SELECT 1 FROM swarm_worker_launches WHERE overseer_run_id=?1")
            .and_then(|mut s| s.exists([run.id.as_str()]))
            .unwrap_or(false)
            || store
                .conn
                .prepare("SELECT 1 FROM swarm_director_owners WHERE overseer_run_id=?1")
                .and_then(|mut s| s.exists([run.id.as_str()]))
                .unwrap_or(false);
        if swarm {
            bail!("Rewind and Fork are not available for Swarm members");
        }
        if store
            .conn
            .query_row(
                "SELECT 1 FROM run_roles WHERE run_id=?1 AND role='overseer'",
                [&run.id],
                |_| Ok(()),
            )
            .is_ok()
        {
            bail!("Overseer's own conversation is not rewound");
        }
        Ok(())
    }

    /// What rewinding to `turn_id` (None: the last step) would do, for the owner's confirmation.
    pub fn rewind_plan(&self, run_id: &str, turn_id: Option<&str>) -> Result<Value> {
        let run = self.run(run_id)?;
        self.rewindable(&run)?;
        let ws = self.workspace(&run.workspace_id)?;
        if ws.removed_ms.is_some() {
            bail!("this agent's worktree was removed");
        }
        let (turn, snapshot) = self.rewind_target(&run, turn_id)?;
        let before = turn_seq(self, &run.id, &turn.id)?;
        let conv = conversation(self, &run, Some(&turn), before, false)?;
        let path = Path::new(&ws.path);
        let own = ws.kind == "worktree";
        let (files, files_reason) = if !own {
            (Vec::new(), Some("This agent works in your own checkout, so Overseer leaves its files as they are. Reject its changes in the review, or fork it to try again from here in a worktree.".to_string()))
        } else if crate::merge::merging(path) {
            bail!("A merge is in progress in this worktree. Finish or cancel it first.");
        } else {
            let now = git::capture_trees(path, &paths::data_dir().join("tmp"))?;
            (git::tree_changes(path, &now.worktree_tree, &snapshot.worktree_tree)?.into_iter()
                .map(|(s, p)| json!({"status": match s { 'A' => "restored", 'D' => "removed", _ => "changed" }, "path": p})).collect(), None)
        };
        let later = live_turns(self, &run.id)?
            .iter()
            .filter(|t| t.n >= turn.n)
            .count();
        Ok(json!({
            "run_id": run.id, "turn_id": turn.id, "n": turn.n, "prompt": turn.prompt,
            "active": ACTIVE.contains(&run.status.as_str()),
            "files": files, "files_restored": own, "files_reason": files_reason,
            "turns_dropped": later, "checkpoint": snapshot.commit_sha,
            "conversation": conv.kind(), "conversation_text": conv.words(&run.harness),
        }))
    }

    /// Stops the agent if it is working, without letting a queued message start a new turn.
    /// Returns whether its queue was paused here.
    fn stop_for_rewind(self: &Arc<Self>, run: &Run) -> Result<bool> {
        if !ACTIVE.contains(&run.status.as_str()) {
            return Ok(false);
        }
        let queue = self.queued_messages(&run.id)?;
        let paused_before = queue["paused"] == true;
        self.pause_queue(&run.id, "owner")?;
        let _ = self.interrupt_turn(&run.id);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while ACTIVE.contains(&self.run(&run.id)?.status.as_str()) {
            if std::time::Instant::now() >= deadline {
                bail!("{} did not stop; nothing was rewound", run.title);
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        Ok(!paused_before)
    }

    /// Rewind to `turn_id` (None: the last step): files back to that turn's checkpoint, the
    /// conversation continued from just before it, and its message returned for editing.
    pub fn rewind(self: &Arc<Self>, run_id: &str, turn_id: Option<&str>) -> Result<Value> {
        let plan = self.rewind_plan(run_id, turn_id)?;
        let run = self.run(run_id)?;
        let paused_here = self.stop_for_rewind(&run)?;
        let run = self.run(run_id)?;
        let ws = self.workspace(&run.workspace_id)?;
        let gate = self.workspace_gate(&ws.id);
        let _guard = gate.lock().unwrap();
        if ACTIVE.contains(&self.run(run_id)?.status.as_str()) {
            bail!("{} started again; nothing was rewound", run.title);
        }
        let (turn, snapshot) = self.rewind_target(&run, plan["turn_id"].as_str())?;
        let before = turn_seq(self, &run.id, &turn.id)?;
        let conv = conversation(self, &run, Some(&turn), before, false)?;
        let mut restored = Vec::new();
        let mut undo = None;
        if ws.kind == "worktree" {
            let path = Path::new(&ws.path);
            if crate::merge::merging(path) {
                bail!("A merge is in progress in this worktree. Finish or cancel it first.");
            }
            // The state being left is itself a checkpoint, so a rewind can be undone by hand.
            let left = self.take_snapshot(&ws, "rewind-undo")?;
            if let Some(head) = snapshot.head.as_deref() {
                if git::head(path).as_deref() != Some(head) {
                    // Commits the agent made after the checkpoint leave its branch (kept by `left`).
                    git::git(path, &["reset", "-q", "--soft", head])?;
                }
            }
            restored = git::restore_checkpoint(
                path,
                &left.worktree_tree,
                &snapshot.worktree_tree,
                &snapshot.index_tree,
                &paths::data_dir().join("tmp"),
            )?;
            undo = Some(left.commit_sha);
        }
        let mut launch = launch_meta(self, &run.id)?;
        let dropped = {
            let store = self.store.lock().unwrap();
            let n = store.conn.execute("UPDATE turns SET status=?3, ended_ms=COALESCE(ended_ms, ?4) WHERE run_id=?1 AND n>=?2 AND status<>?3",
                rusqlite::params![run.id, turn.n, REWOUND, now()])?;
            if launch.get("generic").is_some_and(Value::is_object) {
                launch["generic"]["rewind"] = conv.launch();
            } else {
                launch["rewind"] = conv.launch();
            }
            store.conn.execute(
                "UPDATE runs SET launch=?2, native_id=NULL WHERE id=?1",
                rusqlite::params![run.id, launch.to_string()],
            )?;
            n
        };
        if paused_here
            && self.queued_messages(&run.id)?["queued"]
                .as_array()
                .is_some_and(Vec::is_empty)
        {
            let _ = self.resume_queue(&run.id);
        }
        let files: Vec<Value> = restored.iter().map(|(s, p)| json!({"status": match s { 'A' => "restored", 'D' => "removed", _ => "changed" }, "path": p})).collect();
        self.emit(Some(&run.task_id), Some(&run.id), "rewind", "user", "exact", json!({
            "turn_id": turn.id, "n": turn.n, "files": files, "files_restored": ws.kind == "worktree",
            "files_reason": plan["files_reason"], "turns_dropped": dropped, "conversation": conv.kind(),
            "conversation_text": conv.words(&run.harness), "checkpoint": snapshot.commit_sha, "undo": undo,
        }))?;
        Ok(
            json!({"run_id": run.id, "turn_id": turn.id, "n": turn.n, "prompt": turn.prompt, "files": files,
            "files_restored": ws.kind == "worktree", "conversation": conv.kind(), "conversation_text": conv.words(&run.harness)}),
        )
    }

    /// Fork from `turn_id` (None: after the last turn, with the files as they are now): a new
    /// agent in a new worktree from that checkpoint, continuing the conversation from there.
    pub fn fork_run(self: &Arc<Self>, run_id: &str, turn_id: Option<&str>) -> Result<Value> {
        let source = self.run(run_id)?;
        self.rewindable(&source)?;
        let source_ws = self.workspace(&source.workspace_id)?;
        if source_ws.removed_ms.is_some() {
            bail!("this agent's worktree was removed");
        }
        let task = self.task(&source.task_id)?;
        let (target, snapshot, before) = match turn_id {
            Some(id) => {
                let (turn, snapshot) = self.rewind_target(&source, Some(id))?;
                let before = turn_seq(self, &source.id, &turn.id)?;
                (Some(turn), snapshot, before)
            }
            None => {
                if ACTIVE.contains(&source.status.as_str()) {
                    bail!("{} is still working; fork it when it has finished, or fork from one of its messages", source.title);
                }
                (None, self.take_snapshot(&source_ws, "fork")?, None)
            }
        };
        let conv = conversation(self, &source, target.as_ref(), before, true)?;
        let head = snapshot
            .head
            .clone()
            .ok_or_else(|| anyhow!("the checkpoint has no commit to branch from"))?;
        let repo = Path::new(&source_ws.repo_root);
        let title = format!("{} (fork)", source.title.trim_end_matches(" (fork)"));
        let parent = paths::project_worktrees_dir(repo, &source_ws.common_dir)?;
        std::fs::create_dir_all(&parent)?;
        let parent = std::fs::canonicalize(&parent)?;
        let (planned_path, planned_branch) = git::plan_worktree_add(repo, &parent, &title)?;
        let (path, branch) =
            git::worktree_add_planned(repo, &planned_path, &planned_branch, &head)?;
        let made = (|| -> Result<Value> {
            let _ = crate::worktree_setup::copy_included(repo, &path);
            let start_tree = git::git(&path, &["rev-parse", &format!("{head}^{{tree}}")])?;
            let now_tree = git::capture_trees(&path, &paths::data_dir().join("tmp"))
                .map(|t| t.worktree_tree)
                .unwrap_or(start_tree);
            git::restore_checkpoint(
                &path,
                &now_tree,
                &snapshot.worktree_tree,
                &snapshot.index_tree,
                &paths::data_dir().join("tmp"),
            )?;
            let ws = Workspace {
                id: format!(
                    "w-{}",
                    uuid::Uuid::new_v4()
                        .simple()
                        .to_string()
                        .get(..12)
                        .unwrap_or_default()
                ),
                path: path.display().to_string(),
                repo_root: source_ws.repo_root.clone(),
                common_dir: source_ws.common_dir.clone(),
                kind: "worktree".into(),
                branch: Some(branch.clone()),
                owner_run_id: None,
                initial_dirty: json!({"clean": false, "forked_from_snapshot": snapshot.id}),
                created_ms: now(),
                removed_ms: None,
            };
            let new_task = Task {
                id: format!("t-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
                title: title.clone(),
                prompt: task.prompt.clone(),
                repo_root: task.repo_root.clone(),
                target_ref: task.target_ref.clone(),
                workspace_id: ws.id.clone(),
                start_snapshot: task.start_snapshot.clone(),
                fork_commit: task.fork_commit.clone().or_else(|| Some(head.clone())),
                fork_provenance: Some(format!(
                    "recorded: forked from {} at {}",
                    source.title,
                    target
                        .as_ref()
                        .map(|t| format!("turn {}", t.n))
                        .unwrap_or_else(|| "its last turn".into())
                )),
                created_ms: now(),
                archived_ms: None,
            };
            let run = Run {
                id: format!("r-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]),
                task_id: new_task.id.clone(),
                parent_run_id: None,
                harness: source.harness.clone(),
                harness_version: source.harness_version.clone(),
                profile_id: source.profile_id.clone(),
                model: source.model.clone(),
                effort: source.effort.clone(),
                workspace_id: ws.id.clone(),
                native_id: None,
                status: "completed".into(),
                exit_reason: Some("forked; waiting for your message".into()),
                created_ms: now(),
                ended_ms: Some(now()),
                title: title.clone(),
                relation_source: None,
                relation_confidence: None,
                capabilities: source.capabilities.clone(),
                process_generation: 0,
                attention: None,
            };
            let mut meta = generic(&launch_meta(self, &source.id)?);
            if let Some(o) = meta.as_object_mut() {
                for key in [
                    "rewind",
                    "worktree_setup",
                    "first_turn",
                    "fork_origin",
                    "resume_first_turn",
                    "mod_experiment",
                ] {
                    o.remove(key);
                }
            }
            meta["rewind"] = conv.launch();
            meta["fork_origin"] = conv.launch();
            meta["forked_from"] = json!({"run_id": source.id, "turn_id": target.as_ref().map(|t| t.id.clone()), "n": target.as_ref().map(|t| t.n)});
            let history = run_events(self, &source.id, before)?;
            {
                let store = self.store.lock().unwrap();
                store.conn.execute_batch("SAVEPOINT fork_create")?;
                let writes = (|| -> Result<()> {
                    store.insert_workspace(&ws)?;
                    store.insert_task(&new_task)?;
                    store.insert_run(&run)?;
                    // A fork keeps where its task started and the groups it may use (AC-318, AC-322).
                    crate::account_groups::copy_task(&store.conn, &task.id, &new_task.id)?;
                    store.conn.execute(
                        "UPDATE runs SET launch=?2 WHERE id=?1",
                        rusqlite::params![run.id, json!({"generic": meta}).to_string()],
                    )?;
                    // The conversation up to the fork point, as the source's chat showed it.
                    let skip = [
                        "session",
                        "status",
                        "reattached",
                        "retention",
                        "interrupt_requested",
                        "queued",
                        "queue_changed",
                        "usage",
                        "quota",
                        "fork",
                        "forked",
                    ];
                    for e in history {
                        if skip.contains(&e.kind.as_str()) {
                            continue;
                        }
                        let mut payload = e.payload.clone();
                        if e.kind == "turn_started" {
                            payload["copied"] = json!(true);
                        }
                        store.insert_event(
                            e.ts,
                            Some(&new_task.id),
                            Some(&run.id),
                            &e.kind,
                            &e.source,
                            &e.confidence,
                            &payload,
                        )?;
                    }
                    Ok(())
                })();
                match writes {
                    Ok(()) => store.conn.execute_batch("RELEASE fork_create")?,
                    Err(error) => {
                        let _ = store
                            .conn
                            .execute_batch("ROLLBACK TO fork_create; RELEASE fork_create");
                        return Err(error);
                    }
                }
            }
            Ok(json!({"task": new_task, "run": run, "workspace": ws}))
        })();
        let made = match made {
            Ok(made) => made,
            Err(error) => {
                let _ = git::worktree_remove(repo, &path);
                let _ = git::git(repo, &["branch", "-D", &branch]);
                return Err(error);
            }
        };
        let run_id_new = made["run"]["id"].as_str().unwrap_or_default().to_string();
        let words = conv.words(&source.harness);
        self.emit(made["task"]["id"].as_str(), Some(&run_id_new), "forked", "user", "exact", json!({
            "from_run_id": source.id, "from_title": source.title, "turn_id": target.as_ref().map(|t| t.id.clone()),
            "n": target.as_ref().map(|t| t.n), "checkpoint": snapshot.commit_sha, "conversation": conv.kind(), "conversation_text": words}))?;
        self.emit(Some(&source.task_id), Some(&source.id), "fork", "user", "exact", json!({
            "run_id": run_id_new, "title": title, "turn_id": target.as_ref().map(|t| t.id.clone()), "n": target.as_ref().map(|t| t.n)}))?;
        Ok(
            json!({"task": made["task"], "run": self.run(&run_id_new)?, "workspace": made["workspace"],
            "prompt": target.as_ref().map(|t| t.prompt.clone()), "conversation": conv.kind(), "conversation_text": words}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_records_round_trip() {
        for c in [
            Conversation::Fresh,
            Conversation::Native {
                session: "s".into(),
                at: Some("u".into()),
            },
            Conversation::Native {
                session: "s".into(),
                at: None,
            },
            Conversation::Handoff {
                context: "c".into(),
                why: "w".into(),
            },
        ] {
            assert_eq!(Conversation::from_launch(&c.launch()), Some(c.clone()));
        }
        assert_eq!(Conversation::from_launch(&json!(null)), None);
    }

    #[test]
    fn clip_keeps_whole_characters() {
        assert_eq!(clip("héllo", 2), "h…");
        assert_eq!(clip("short", 10), "short");
    }
}
