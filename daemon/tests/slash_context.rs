//! G3 (standalone audit): an agent's chat lists the commands its harness reports and shows how full
//! its context window is. Synthetic Claude print-mode fixture; no model call.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn until<T>(what: &str, mut observed: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        if let Some(value) = observed() { return value; }
        assert!(Instant::now() < deadline, "{what} was not observed");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn last(events: &[Value], kind: &str) -> Option<Value> { events.iter().rev().find(|e| e["kind"] == kind).map(|e| e["payload"].clone()) }

#[test]
fn g3_claude_commands_and_context_are_kept_with_the_run() {
    let scratch = tmp();
    let checkout = repo(&scratch.path().join("repo"));
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let session = scratch.path().join("fixture-session.json");
    let write = |used: u64| std::fs::write(&session, json!({
        "model": "claude-fixture-opus", "skills": ["deploy"], "terminal": ["statusline"],
        "commands": [{"name": "compact", "description": "Free up context", "builtin": true}, {"name": "review", "description": "Review a pull request"},
            {"name": "deploy", "description": "Ship it"}, {"name": "statusline", "description": "Set up the status line"}],
        "context": {"window": 200000, "max_output": 32000, "used": used}}).to_string()).unwrap();
    write(124_000);
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE", "echo"), ("CLAUDE_FIXTURE_SESSION_FILE", session.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_SESSION_FILE")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let run = run_id(&d.call("task.create", json!({"repo": checkout, "harness": "claude", "workspace_mode": "current", "title": "Slash", "prompt": "first turn"})));
    d.wait_done(&run, 30);
    let events = d.events(&run);
    let commands = last(&events, "harness_commands").expect("the init's commands are stored with the run");
    assert_eq!(commands["slash_commands"], json!(["compact", "review", "deploy", "statusline"]));
    assert_eq!(commands["skills"], json!(["deploy"]));
    assert_eq!(commands["terminal"], json!(["statusline"]));
    let context = last(&events, "context").expect("the turn's context use is stored");
    assert_eq!(context["used"], 124_000);
    assert_eq!(context["window"], 200_000);
    assert_eq!(context["fraction"], json!(0.62));
    assert_eq!(context["compact_at"], 167_000);
    assert_eq!(context["warn_at"], 147_000);
    assert_eq!(context["model"], "claude-fixture-opus");

    // A slash command reaches the harness exactly as typed, and the meter follows the next turn.
    write(160_000);
    d.call("run.follow_up", json!({"run_id": run, "prompt": "/review src/api.js"}));
    let echoed = until("the echoed slash command", || {
        d.events(&run).iter().filter(|e| e["kind"] == "output").filter_map(|e| e["payload"]["text"].as_str().and_then(|t| t.strip_prefix("ECHO ")).map(str::to_string)).last()
            .and_then(|t| serde_json::from_str::<Value>(&t).ok()).filter(|e| e["text"] != "first turn")
    });
    assert_eq!(echoed["text"], "/review src/api.js", "the slash command is passed through unchanged");
    d.wait_done(&run, 30);
    let context = until("the second turn's context", || last(&d.events(&run), "context").filter(|c| c["used"] == 160_000));
    assert!(context["used"].as_u64().unwrap() >= context["warn_at"].as_u64().unwrap(), "past Claude's own warning point");
}
