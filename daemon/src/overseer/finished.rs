//! Overseer checks finished work (AC-238). When an agent finishes, the check-in that follows
//! reads its final message in full, its whole diff and its last test output (all bounded), so
//! Overseer can say whether it did what was asked and propose the next step: the merge, a pull
//! request, or a message with the fix. The daemon finds the test output with no model: the last
//! command the agent ran that looks like a test run, with its outcome as the harness typed it on
//! the tool's result (`is_error`, `status`, and Codex's `exitCode`), never from the output's words.

use crate::daemon::Daemon;
use anyhow::Result;
use serde_json::{json, Value};

/// What one finished agent's work may take of a check-in turn, at most.
pub const WORK_BYTES: usize = 12 * 1024;
const TEST_OUTPUT_CHARS: usize = 1500;

/// A command that runs tests (or a check that stands for them).
pub fn is_test_command(command: &str) -> bool {
    let c = command.to_ascii_lowercase();
    ["test", "pytest", "jest", "vitest", "mocha", "rspec", "phpunit", "ctest", "make check", "cargo check", "tox"].iter().any(|w| c.contains(w))
}

/// The last test run among a run's events (kind and payload, oldest first): its command, whether
/// it passed and the end of its output. Every harness reports a command's end as a `tool_result`
/// with the command in its input; the outcome is that result's own typed fields: `is_error`
/// (Claude Code's Bash tool errs on a failing exit code), `status` (`failed`, `declined`) and
/// Codex's `exitCode` (`exit_code` on the event).
fn test_run_in<'a>(events: impl IntoIterator<Item = (&'a str, &'a Value)>) -> Option<Value> {
    let mut commands = std::collections::HashMap::new();
    let mut last: Option<Value> = None;
    for (kind, p) in events {
        if kind != "tool_result" {
            continue;
        }
        let Some(id) = p["id"].as_str().filter(|id| !id.is_empty()) else { continue };
        if let Some(c) = p["input"]["command"].as_str().or(p["input"]["cmd"].as_str()) {
            commands.insert(id, c);
        }
        let status = p["status"].as_str();
        if matches!(status, Some("started" | "inProgress" | "running")) {
            continue;
        }
        let done = matches!(status, Some("completed" | "failed" | "declined"))
            || p["exit_code"].is_i64()
            || (p["is_error"].is_boolean() && !p["output"].is_null() && status.is_none());
        if !done {
            continue;
        }
        let Some(command) = commands.remove(id) else { continue };
        if !is_test_command(command) {
            continue;
        }
        let output = p["output"].as_str().map(str::to_string).unwrap_or_else(|| p["output"].to_string());
        let exited_ok = p["exit_code"].as_i64().is_none_or(|code| code == 0);
        let ok = p["is_error"] != true && !matches!(status, Some("failed" | "declined")) && exited_ok;
        last = Some(json!({"command": command, "ok": ok, "output": tail(&crate::redact::redact(&output), TEST_OUTPUT_CHARS)}));
    }
    last
}

fn tail(text: &str, chars: usize) -> String {
    let n = text.chars().count();
    if n <= chars {
        return text.to_string();
    }
    format!("…{}", text.chars().skip(n - chars).collect::<String>())
}

impl Daemon {
    /// The last test run of an agent: its command, whether it passed and the end of its output.
    pub(crate) fn last_test_run(&self, run_id: &str) -> Result<Option<Value>> {
        let events = self.store.lock().unwrap().events_after(0, Some(run_id), crate::store::EVENTS_PER_RUN)?;
        Ok(test_run_in(events.iter().map(|e| (e.kind.as_str(), &e.payload))))
    }

    /// An agent's finished work for a check-in: its final message in full, its whole diff and its
    /// last test run, within `budget` bytes.
    pub(crate) fn finished_work(&self, run_id: &str, budget: usize) -> Result<Value> {
        let budget = budget.clamp(2048, WORK_BYTES);
        let final_message: String = {
            let store = self.store.lock().unwrap();
            store.conn.query_row("SELECT json_extract(payload, '$.text') FROM events WHERE run_id=?1 AND kind='output' AND json_extract(payload, '$.role')='assistant' ORDER BY seq DESC LIMIT 1", [run_id], |r| r.get::<_, Option<String>>(0)).ok().flatten().unwrap_or_default()
        };
        let tests = self.last_test_run(run_id)?;
        let diff = self.whole_diff_text(run_id).unwrap_or_else(|e| format!("(no diff: {e})"));
        let message_room = budget / 3;
        let final_message = super::bound(&crate::redact::redact(&final_message), message_room);
        let diff_room = budget.saturating_sub(final_message.len() + tests.as_ref().map(|t| t.to_string().len()).unwrap_or(0)).max(1024);
        Ok(json!({"final_message": final_message, "diff": super::bound(&crate::redact::redact(&diff), diff_room), "tests": tests}))
    }

    /// Every change in an agent's worktree against its task's base, as one diff.
    fn whole_diff_text(&self, run_id: &str) -> Result<String> {
        let run = self.run(run_id)?;
        let ws = self.workspace(&run.workspace_id)?;
        if ws.removed_ms.is_some() {
            anyhow::bail!("the worktree was removed");
        }
        let root = std::fs::canonicalize(&ws.path)?;
        let task = self.task(&run.task_id)?;
        let base = {
            let store = self.store.lock().unwrap();
            task.start_snapshot.as_deref().and_then(|id| store.snapshot(id).ok().flatten()).map(|s| s.commit_sha)
        }
        .or_else(|| task.fork_commit.clone())
        .or_else(|| crate::git::head(&root))
        .ok_or_else(|| anyhow::anyhow!("no base to diff against"))?;
        let trees = crate::git::capture_trees(&root, &crate::paths::data_dir().join("tmp"))?;
        let diff = crate::git::git(&root, &["diff", "--no-color", &base, &trees.worktree_tree])?;
        Ok(if diff.is_empty() { "No changes against the task's base.".to_string() } else { diff })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_commands_are_recognised() {
        assert!(is_test_command("npm test") && is_test_command("cargo test -p x") && is_test_command("python -m pytest -q"));
        assert!(!is_test_command("ls -la") && !is_test_command("git status"));
    }

    /// The outcome is the result's typed fields. A passing run whose output mentions failures
    /// (an expected failure, a test named after one) passed; a failing exit code failed, whatever
    /// the output says.
    #[test]
    fn a_test_run_passes_or_fails_by_its_typed_fields_not_its_words() {
        let run = |events: Vec<(&str, Value)>| {
            let owned: Vec<(String, Value)> = events.into_iter().map(|(k, p)| (k.to_string(), p)).collect();
            test_run_in(owned.iter().map(|(k, p)| (k.as_str(), p))).map(|t| (t["command"].as_str().unwrap().to_string(), t["ok"] == true))
        };
        // Claude Code: the tool_use's input, then its result with `is_error`.
        let claude = |is_error: bool, output: &str| vec![
            ("tool", json!({"name": "Bash", "id": "toolu_1", "summary": "{\"command\":\"npm test\"}"})),
            ("tool_result", json!({"id": "toolu_1", "input": {"command": "npm test"}, "output": null, "status": "started", "is_error": false})),
            ("tool_result", json!({"id": "toolu_1", "input": null, "output": output, "status": if is_error { "failed" } else { "completed" }, "is_error": is_error})),
        ];
        assert_eq!(run(claude(false, "  12 passing\n  1 pending\n\n  AssertionError expected and caught: 0 failing")), Some(("npm test".into(), true)));
        assert_eq!(run(claude(true, "Exit code 1\n  3 passing")), Some(("npm test".into(), false)));
        // Codex: the commandExecution item's `exitCode`, kept as its own field.
        let codex = |status: &str, exit_code: Option<i64>| {
            let mut done = json!({"id": "call_1", "input": {"command": "cargo test", "cwd": "/w"}, "output": "test result: ok. 3 passed; 0 failed", "status": status, "is_error": exit_code.is_some_and(|c| c != 0)});
            if let Some(code) = exit_code { done["exit_code"] = json!(code); }
            vec![
                ("tool", json!({"name": "shell", "id": "call_1", "summary": "cargo test [inProgress]"})),
                ("tool_result", json!({"id": "call_1", "input": {"command": "cargo test", "cwd": "/w"}, "output": null, "status": "inProgress", "is_error": false})),
                ("tool_result", done),
            ]
        };
        assert_eq!(run(codex("completed", Some(0))), Some(("cargo test".into(), true)));
        assert_eq!(run(codex("completed", Some(101))), Some(("cargo test".into(), false)), "a failing exit code, whatever the output's words");
        assert_eq!(run(codex("declined", None)), Some(("cargo test".into(), false)));
        for state in ["started", "inProgress", "running", "unknown"] {
            assert_eq!(run(codex(state, None)), None, "no verdict while {state}");
        }
        // A command that is not a test is not reported.
        assert_eq!(run(vec![("tool_result", json!({"id": "x", "input": {"command": "ls"}, "output": "a", "status": "completed", "is_error": false}))]), None);
    }
}
