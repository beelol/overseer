//! Overseer's own run asks the owner (Overseer's Claude asked to use Glob
//! outside its scratch folder; the chat said "Overseer is still thinking" for 19 minutes and no
//! card appeared). Real daemon, Claude Code fixture at the qualified 2.1.311 shapes (SYNTHETIC: no
//! model, no account):
//! - the `can_use_tool` control_request arrives between `stream_event` deltas and is recorded;
//! - the Overseer session carries it as `waiting_on` (tool, short target, the agents' choices);
//! - an allow or a deny through the agents' own answer path (`run.request.answer`) reaches the
//!   harness once, and the turn completes;
//! - a run that writes nothing, with nothing waiting and no tool running, is reported quiet.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn until<T>(what: &str, secs: u64, mut f: impl FnMut() -> Option<T>) -> T {
    let at = Instant::now();
    loop {
        if let Some(v) = f() { return v; }
        assert!(at.elapsed() < Duration::from_secs(secs), "never: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn start(mode: &str, extra: &[(&str, &str)]) -> (Daemon, tempfile::TempDir) {
    let root = tmp();
    let file = root.path().join("overseer-mode");
    std::fs::write(&file, mode).unwrap();
    std::fs::create_dir_all(root.path().join("stdin")).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let stdin = root.path().join("stdin").display().to_string();
    let mut env = vec![("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap().to_string()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", file.display().to_string()),
        ("CLAUDE_FIXTURE_VERSION", "2.1.311".to_string()),
        ("FIXTURE_STDIN_LOG_DIR", stdin),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_OVERSEER_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_STDIN_LOG_DIR".to_string()),
        ("OVERSEER_TEST_AUTO_DISABLED", "1".to_string())];
    for (k, v) in extra { env.push((k, v.to_string())); }
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let d = Daemon::start(&env);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    (d, root)
}

fn session(d: &Daemon) -> Value { d.call("overseer.session", json!({})) }

fn replies(root: &tempfile::TempDir) -> Vec<Value> {
    std::fs::read_dir(root.path().join("stdin")).unwrap().flatten()
        .flat_map(|e| std::fs::read_to_string(e.path()).unwrap_or_default().lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|v| v["type"] == "control_response" && v["response"]["request_id"] == "req-operm-glob").collect::<Vec<_>>())
        .collect()
}

fn asks_and_answers(effect: &str, said: &str) {
    let (d, root) = start("overseer-permission", &[]);
    let sent = d.call("overseer.send", json!({"text": "Which projects have a package.json?", "surface": "ctl", "harness": "claude"}));
    let run = sent["run_id"].as_str().unwrap().to_string();

    // The request is recorded and put to the owner in the Overseer session.
    let waiting = until("Overseer's permission request reaches its session", 30, || {
        let s = session(&d);
        (!s["waiting_on"].is_null()).then(|| s["waiting_on"].clone())
    });
    assert_eq!(waiting["kind"], "permission", "{waiting:#}");
    assert_eq!(waiting["tool"], "Glob", "{waiting:#}");
    assert_eq!(waiting["target"], "*/package.json", "{waiting:#}");
    assert_eq!(waiting["run_id"], run.as_str());
    let choices = waiting["choices"].as_array().unwrap();
    assert!(choices.iter().any(|c| c["effect"] == "allow_once") && choices.iter().any(|c| c["effect"] == "deny"), "{waiting:#}");
    let s = session(&d);
    assert_eq!(s["run_status"], "waiting_for_user", "{s:#}");
    assert!(s["quiet"].is_null(), "waiting on the owner is not a stall: {s:#}");
    // Overseer's run stays out of the agents lists.
    let state = d.call("state", json!({}));
    assert!(!state["runs"].as_array().unwrap().iter().any(|r| r["id"] == run.as_str()), "Overseer's run is not an agent");

    // Answered through the agents' own path, once.
    let choice = choices.iter().find(|c| c["effect"] == effect).unwrap();
    let answered = d.call("run.request.answer", json!({"run_id": run, "request_key": waiting["request_key"], "revision": waiting["revision"],
        "answer": {"kind": "choice", "choice_key": choice["key"]}}));
    assert_eq!(answered["delivery"], "written", "{answered:#}");

    // The turn completes with what the answer allowed.
    let s = until("Overseer's turn completes", 30, || {
        let s = session(&d);
        let done = s["messages"].as_array().unwrap().iter().any(|m| m["source"] == "overseer" && m["text"].as_str().is_some_and(|t| t.starts_with(said)));
        (done && !["queued", "starting", "running", "waiting_for_user"].contains(&s["run_status"].as_str().unwrap_or(""))).then_some(s)
    });
    assert!(s["waiting_on"].is_null(), "{s:#}");
    let sent = replies(&root);
    assert_eq!(sent.len(), 1, "one answer reached the harness: {sent:?}");
    assert_eq!(sent[0]["response"]["response"]["behavior"], if effect == "deny" { "deny" } else { "allow" }, "{sent:?}");
}

#[test]
fn overseers_own_permission_mid_stream_is_shown_and_an_allow_completes_the_turn() {
    asks_and_answers("allow_once", "OPERM-ALLOWED");
}

#[test]
fn overseers_own_permission_mid_stream_is_shown_and_a_deny_completes_the_turn() {
    asks_and_answers("deny", "OPERM-DENIED");
}

#[test]
fn overseer_that_writes_nothing_is_reported_quiet_and_stop_ends_it() {
    let (d, _root) = start("overseer-quiet", &[("OVERSEER_OWN_RUN_QUIET_MS", "1500")]);
    let sent = d.call("overseer.send", json!({"text": "Anything new?", "surface": "ctl", "harness": "claude"}));
    let run = sent["run_id"].as_str().unwrap().to_string();
    let s = until("Overseer's run is reported quiet", 30, || {
        let s = session(&d);
        (!s["quiet"].is_null()).then_some(s)
    });
    assert_eq!(s["run_status"], "running", "{s:#}");
    assert!(s["waiting_on"].is_null(), "{s:#}");
    assert!(s["quiet"]["quiet_ms"].as_i64().unwrap() >= 1500, "{s:#}");
    // The daemon tells the conversation once, without waiting for another event.
    until("the quiet notice event", 30, || {
        d.call("events.list", json!({"limit": 5000}))["events"].as_array().cloned().unwrap_or_default().into_iter().find(|e| e["kind"] == "overseer_session" && e["payload"]["quiet"].is_object() && e["payload"]["run_id"] == run.as_str())
    });
    // Stop ends it, and it is no longer quiet.
    d.call("run.interrupt", json!({"run_id": run}));
    let s = until("Overseer's turn stops", 30, || {
        let s = session(&d);
        (!["queued", "starting", "running"].contains(&s["run_status"].as_str().unwrap_or(""))).then_some(s)
    });
    assert!(s["quiet"].is_null(), "{s:#}");
    // Retry after that Stop sends the same words again as the same turn, once.
    let id = sent["message"]["id"].as_str().unwrap();
    let r = d.try_call("overseer.retry", json!({"message_id": id}));
    assert!(r.is_err(), "a plain Retry does not resend a stopped turn: {r:?}");
    let r = d.call("overseer.retry", json!({"message_id": id, "after_stop": true}));
    assert_eq!(r["retried"], true, "{r:#}");
    until("the same turn runs again", 30, || (d.events(&run).iter().any(|e| e["kind"] == "turn_retry" && e["payload"]["after"] == "not responding")
        && session(&d)["run_status"] == "running").then_some(()));
    d.call("run.interrupt", json!({"run_id": run}));
    until("the retried turn stops", 30, || (!["queued", "starting", "running"].contains(&session(&d)["run_status"].as_str().unwrap_or(""))).then_some(()));
}

