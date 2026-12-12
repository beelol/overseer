//! An agent whose folder was deleted takes no turn: a follow-up, a queued message, a steer or a
//! redirect, or Retry of its failed turn is refused with the typed `agent_folder_deleted`, and nothing
//! starts. SYNTHETIC fixture.
mod common;
use common::*;
use serde_json::{json, Value};

fn fixture() -> String { repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string() }

fn refused(d: &Daemon, method: &str, params: Value) {
    let line = d.raw(format!("{}\n", json!({"id": 1, "method": method, "params": params})).as_bytes());
    let msg: Value = serde_json::from_str(&line).unwrap_or_else(|e| panic!("{method}: {e}: {line}"));
    assert_eq!(msg["error"]["code"], "agent_folder_deleted", "{method}: {msg}");
}

#[test]
fn an_agent_whose_folder_was_deleted_takes_no_turn() {
    let r = tmp();
    let repo = repo(&r.path().join("shop-api"));
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", &fixture()), ("CLAUDE_FIXTURE_MODE", "ordinary-failure"), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE")]);
    let created = d.call("task.create", json!({"repo": repo, "harness": "claude", "workspace_mode": "worktree", "title": "Price rounding", "prompt": "Round every price"}));
    let run = run_id(&created);
    let ended = d.wait_done(&run, 30)["status"].clone();
    assert_eq!(d.call("run.turns", json!({"run_id": run}))[0]["status"], "failed", "a failed turn Retry could send again");

    let folder = ws_path(&d, &created);
    std::fs::remove_dir_all(&folder).unwrap();
    refused(&d, "run.follow_up", json!({"run_id": run, "prompt": "and the dollars"}));
    refused(&d, "run.queue", json!({"run_id": run, "text": "later"}));
    refused(&d, "run.steer", json!({"run_id": run, "text": "now"}));
    refused(&d, "run.redirect", json!({"run_id": run, "text": "instead"}));
    refused(&d, "run.retry_turn", json!({"run_id": run}));

    std::thread::sleep(std::time::Duration::from_millis(500));
    assert_eq!(d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len(), 1, "no turn started");
    assert!(d.call("run.queued", json!({"run_id": run}))["queued"].as_array().unwrap().is_empty(), "nothing waits to be sent");
    assert_eq!(d.run(&run)["status"], ended);
    assert!(!d.events(&run).iter().any(|e| e["kind"] == "turn_retry"), "no Retry was said to be sent");
}
