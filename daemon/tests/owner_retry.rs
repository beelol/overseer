//! The owner's standalone report, against the real daemon with the Claude Code fixture
//! (SYNTHETIC: no model runs, no account is used):
//! - Retry on a request Overseer could not answer sends the same words once (one message in the
//!   conversation, one turn), and only while nothing answered it;
//! - an agent's failed turn is sent again as the same turn, once;
//! - an expired sign-in is said as one, with the next step.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn until(what: &str, mut pred: impl FnMut() -> bool) {
    let at = Instant::now();
    while !pred() {
        assert!(at.elapsed() < Duration::from_secs(30), "never: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn hidden_run(d: &Daemon, id: &str) -> Value {
    d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap_or(Value::Null)
}

#[test]
fn overseer_retry_sends_the_same_words_once_after_an_expired_sign_in() {
    let root = tmp();
    let mode = root.path().join("overseer-mode");
    std::fs::write(&mode, "auth").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()), ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", mode.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_OVERSEER_MODE_FILE"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let words = "What is everyone doing in the web app?";
    let sent = d.call("overseer.send", json!({"text": words, "surface": "ctl", "harness": "claude"}));
    let id = sent["message"]["id"].as_str().unwrap().to_string();
    let run = sent["run_id"].as_str().unwrap().to_string();
    until("Overseer's turn failed and the conversation said why", || {
        d.call("overseer.session", json!({}))["messages"].as_array().unwrap().iter().any(|m| m["card"]["kind"] == "cannot_answer")
    });
    let card = d.call("overseer.session", json!({}))["messages"].as_array().unwrap().iter().find(|m| m["card"]["kind"] == "cannot_answer").cloned().unwrap();
    assert_eq!(card["card"]["sign_in"], true, "an expired sign-in is said as one: {card}");
    // Plain words that name the account, never the harness's own text; the card offers its sign-in.
    assert!(card["text"].as_str().unwrap().contains("is signed out") && !card["text"].as_str().unwrap().contains("authenticate"), "{card}");
    assert!(card["card"]["notice"]["actions"].as_array().unwrap().iter().any(|a| a["message"]["type"] == "overseerSignIn"), "{card}");

    // Retry with Overseer working again: the same turn, once; one copy of the words.
    std::fs::write(&mode, "overseer").unwrap();
    let turns_before = d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len();
    let retried = d.call("overseer.retry", json!({"message_id": id}));
    assert_eq!(retried["retried"], true, "{retried}");
    until("Overseer answered after Retry", || {
        d.call("overseer.session", json!({}))["messages"].as_array().unwrap().iter().any(|m| m["source"] == "overseer")
    });
    let s = d.call("overseer.session", json!({}));
    let copies = s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "owner" && m["text"] == words).count();
    assert_eq!(copies, 1, "the words are in the conversation once: {}", s["messages"]);
    assert_eq!(d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len(), turns_before, "the same turn was sent again, not a new one");
    until("the retried turn ended", || hidden_run(&d, &run)["status"] == "completed");
    // Answered: a second Retry sends nothing.
    let again = d.try_call("overseer.retry", json!({"message_id": id})).unwrap_err();
    assert!(again.contains("answered since"), "{again}");
    assert!(d.try_call("overseer.retry", json!({"message_id": "m-nope"})).unwrap_err().contains("not in this conversation"));
}

#[test]
fn an_agents_failed_turn_is_sent_again_once() {
    let root = tmp();
    let mode = root.path().join("mode");
    std::fs::write(&mode, "menubar").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()), ("CLAUDE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let repo = repo(&root.path().join("web-app"));
    let c = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "fail", "title": "failing"}));
    let run = run_id(&c);
    d.wait_status(&run, |s| s == "failed", 30);
    std::fs::write(&mode, "echo").unwrap();
    let r = d.call("run.retry_turn", json!({"run_id": run}));
    assert_eq!(r["retried"], true);
    // Sent again: the second Retry is refused while it works and after it is done.
    assert!(d.try_call("run.retry_turn", json!({"run_id": run})).is_err(), "never sent twice");
    let done = d.wait_done(&run, 30);
    assert_eq!(done["status"], "completed", "{done}");
    let turns = d.call("run.turns", json!({"run_id": run}));
    assert_eq!(turns.as_array().unwrap().len(), 1, "the same turn, not a second one: {turns}");
    assert!(d.try_call("run.retry_turn", json!({"run_id": run})).unwrap_err().contains("did not fail"));
    assert!(d.events(&run).iter().any(|e| e["kind"] == "turn_retry"), "the chat is told the turn was sent again");

}
