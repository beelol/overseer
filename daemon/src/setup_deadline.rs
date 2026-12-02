//! A Codex turn that never starts ends, instead of showing "running" for hours.
//!
//! Before a turn starts, Overseer sends Codex one request at a time (`initialize`, the account and
//! tool checks, `thread/start` or `thread/resume`, the Mods text, `turn/start`), each after the
//! answer to the one before it. When the next step does not come within the deadline, Overseer
//! says so in the chat, stops the process and ends the turn as failed; the turn keeps the owner's
//! words, so Retry sends them. Once Codex says `turn/started` nothing is watched: a model may
//! think quietly for as long as it needs.
//!
//! Once `turn/start` was written, Codex may have the message whether it answers or not. The notice
//! says so, and only the owner sends that message again: Continuity does not keep the turn, the
//! queue waits as after Stop, and Overseer's own retry or move of it is refused.

use crate::daemon::{Daemon, ACTIVE};
use crate::shim;
use crate::store::Run;
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// What the owner reads in the chat when `turn/start` was never written.
const NOT_SENT: &str = "Codex didn't answer while starting this turn, so Overseer did not send your message. It is still in this chat: send it again.";

/// The same once `turn/start` was written: nobody knows whether Codex has the message.
const UNCONFIRMED: &str = "Codex didn't confirm it started this turn, so Overseer stopped waiting. It may already have received your message. Check the agent's work before you send it again.";

/// In the process's folder just before `turn/start` is written, so a daemon that restarts knows.
const TURN_START_WRITTEN: &str = "turn-start.written";

/// In the process's folder once its deadline passed, so `finalize` knows why it was stopped.
const MARKER: &str = "setup-deadline.passed";

/// Why this process was stopped, if its deadline passed.
pub fn passed(dir: &Path) -> Option<&'static str> {
    std::fs::read_to_string(dir.join(MARKER)).ok().map(|request| notice(&request))
}

fn notice(request: &str) -> &'static str {
    if request == "ovs-turn" { UNCONFIRMED } else { NOT_SENT }
}

fn limit() -> Duration {
    crate::test_hooks::var("OVERSEER_TEST_SETUP_REPLY_MS").ok().and_then(|ms| ms.parse().ok())
        .map(Duration::from_millis).unwrap_or(Duration::from_secs(120))
}

/// The one setup step Overseer waits on. `Instant` stands still while the Mac sleeps, so a sleep
/// never counts as Codex's silence.
#[derive(Default)]
pub struct Watch {
    waiting: Option<(String, Instant)>,
    started: bool,
    pub passed: bool,
}

impl Watch {
    /// A line Overseer is about to send: a setup request starts the wait for its answer.
    pub fn sending(&mut self, line: &str, dir: &Path, at: Instant) {
        let Ok(message) = serde_json::from_str::<Value>(line) else { return };
        if let (Some(id), true) = (message["id"].as_str().filter(|id| is_setup(id)), message["method"].is_string()) {
            if id == "ovs-turn" { let _ = std::fs::write(dir.join(TURN_START_WRITTEN), b""); }
            self.waiting = Some((id.to_string(), at));
        }
    }

    pub fn turn_started(&mut self) {
        self.started = true;
    }

    /// The request that went unanswered for `limit`.
    fn overdue(&self, at: Instant, limit: Duration) -> Option<&str> {
        self.waiting.as_ref().filter(|(_, sent)| !self.started && at.saturating_duration_since(*sent) >= limit)
            .map(|(id, _)| id.as_str())
    }
}

fn is_setup(id: &str) -> bool {
    matches!(id, "ovs-init" | "ovs-account" | "ovs-auto-quota" | "ovs-thread" | "ovs-auto-tools" | "ovs-mod-instructions" | "ovs-turn")
        || id.starts_with("ovs-mod-skills-")
}

impl Daemon {
    /// Called by the run's tail once it has read all output there is. The notice, when the
    /// deadline passed now.
    pub(crate) fn setup_deadline_check(self: &Arc<Self>, run: &Run, dir: &Path, watch: &mut Watch) -> Result<Option<&'static str>> {
        if run.harness != "codex-app" || run.status == "starting" || !ACTIVE.contains(&run.status.as_str())
            || watch.started || watch.passed {
            return Ok(None);
        }
        if watch.waiting.is_none() {
            // The supervisor sent `initialize` as the process started. A daemon that restarted in
            // the middle of the setup waits from now on; it knows only whether `turn/start` was written.
            watch.started = dir.join("turn.id").exists();
            let open = if dir.join(TURN_START_WRITTEN).exists() { "ovs-turn" } else { "ovs-init" };
            watch.waiting = Some((open.into(), Instant::now()));
            if dir.join(MARKER).exists() {
                // It restarted after the deadline passed: the notice is there, the stop goes on.
                watch.passed = true;
                self.stop_silent(run);
            }
            return Ok(None);
        }
        let Some(request) = watch.overdue(Instant::now(), limit()).map(str::to_string) else { return Ok(None) };
        let gate = self.native_process_gate(&run.id);
        let process = gate.lock().unwrap();
        let current = self.run(&run.id)?;
        if current.process_generation != run.process_generation || !ACTIVE.contains(&current.status.as_str())
            || dir.join("interrupt.requested").exists() || dir.join("exit.json").exists() {
            return Ok(None);
        }
        watch.passed = true;
        let notice = notice(&request);
        let mut said = json!({"class": "other", "message": notice, "request": request});
        if notice == UNCONFIRMED {
            let turn = self.store.lock().unwrap().turns(&run.id)?.pop();
            said["unconfirmed_turn"] = json!(turn.map(|t| t.id));
        }
        self.emit(Some(&run.task_id), Some(&run.id), "error", "daemon", "exact", said)?;
        std::fs::write(dir.join(MARKER), &request)?;
        // Delivering the queue takes these two gates the other way round.
        drop(process);
        if notice == UNCONFIRMED { self.pause_queue(&run.id, "daemon")?; }
        self.stop_silent(run);
        Ok(Some(notice))
    }

    /// Whether the turn a retry or a move would send again may already be with Codex: then only
    /// the owner sends it.
    pub(crate) fn require_confirmed_turn(&self, run: &Run) -> Result<()> {
        let store = self.store.lock().unwrap();
        let turns = store.turns(&run.id)?;
        // A retry takes the last turn that did not complete, a move the last that failed or waits.
        let again = [turns.iter().rfind(|t| t.status != "completed"), turns.iter().rfind(|t| matches!(t.status.as_str(), "failed" | "waiting"))];
        for turn in again.into_iter().flatten() {
            let unconfirmed: bool = store.conn.query_row("SELECT EXISTS(SELECT 1 FROM events WHERE run_id=?1 AND kind='error'
                AND json_extract(payload,'$.unconfirmed_turn')=?2)", [&run.id, &turn.id], |r| r.get(0))?;
            if unconfirmed {
                bail!("{} may already have received its last message; only you can send it again, after checking its work", run.title);
            }
        }
        Ok(())
    }

    /// As Stop does for a Codex turn that has not started.
    fn stop_silent(self: &Arc<Self>, run: &Run) {
        if let Ok(sock) = self.control_socket(run) {
            let _ = shim::native_reply::control(&sock, &json!({"op": "signal", "sig": libc::SIGINT}));
        }
        self.escalate_stop(run);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_setup_step_waited_on_can_be_overdue() {
        let (start, limit) = (Instant::now(), Duration::from_secs(120));
        let at = |secs| start + Duration::from_secs(secs);
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        let mut watch = Watch::default();
        assert_eq!(watch.overdue(at(999), limit), None);
        watch.sending("{\"id\":\"ovs-thread\",\"method\":\"thread/resume\"}\n", dir, at(0));
        assert!(!dir.join(TURN_START_WRITTEN).exists());
        assert_eq!(watch.overdue(at(119), limit), None);
        assert_eq!(watch.overdue(at(120), limit), Some("ovs-thread"));
        // Each step has its own deadline; other lines Overseer sends do not move it.
        watch.sending(r#"{"id":"ovs-turn","method":"turn/start"}"#, dir, at(100));
        assert!(dir.join(TURN_START_WRITTEN).exists());
        watch.sending(r#"{"id":"ovs-steer-1","method":"turn/steer"}"#, dir, at(200));
        watch.sending(r#"{"id":7,"result":{"decision":"accept"}}"#, dir, at(200));
        assert_eq!(watch.overdue(at(219), limit), None);
        assert_eq!(watch.overdue(at(220), limit), Some("ovs-turn"));
        watch.turn_started();
        assert_eq!(watch.overdue(at(99_999), limit), None);
    }
}
