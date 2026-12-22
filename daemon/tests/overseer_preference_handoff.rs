//! Real isolated daemon and gated protocol fixture, never a provider account.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

fn until(mut predicate: impl FnMut() -> bool, why: &str) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !predicate() {
        assert!(Instant::now() < deadline, "{why}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn run_field(d: &Daemon, run: &str, field: &str) -> String {
    assert!(["profile_id", "status"].contains(&field));
    let db = rusqlite::Connection::open_with_flags(d.home.path().join("overseer.sqlite"), rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    db.query_row(&format!("SELECT {field} FROM runs WHERE id=?1"), [run], |r| r.get(0)).unwrap()
}
fn wait_done(d: &Daemon, run: &str) {
    until(|| !["queued","starting","running","waiting_for_user"].contains(&run_field(d,run,"status").as_str()), "private primary run did not finish");
}

fn prompt_for_transfer(daemon: &Daemon, params: Value, count: usize) -> Value {
    let request = json!({"id": 1, "method": "client.preferences.set", "params": params});
    let response = daemon.raw(format!("{request}\n").as_bytes());
    let reply: Value = serde_json::from_str(&response).unwrap();
    assert_eq!(reply["error"]["code"], "confirm_pending_transfer", "{reply}");
    let data = &reply["error"]["data"];
    assert_eq!(data["count"], count);
    assert!(data["confirmation"].is_string());
    assert!(!response.contains("accepted handoff word"));
    data["confirmation"].clone()
}

#[test]
fn stale_chat_destination_stops_before_saving_or_dispatching() {
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
    ]);
    let account = d.call("profile.create", json!({"name":"Cloud fixture","harness":"claude"}));
    let cloud = json!({"account":account["id"],"harness":"claude","model":""});
    let local = json!({"account":"local-ollama","harness":"opencode-serve","model":"ollama/demo:4b"});
    // Another window chose a cloud account after the local send was prepared.
    d.call("client.preferences.set", json!({"manual":cloud}));
    for route in [
        local,
        json!({"account":account["id"],"harness":"claude","model":"different"}),
        json!({"account":account["id"],"harness":"codex","model":""}),
        json!({"account":account["id"]}),
        Value::Null,
    ] {
        let result = d.try_call("overseer.send", json!({
            "surface":"vscode", "text":"private fixture draft", "steer":true,
            "expected_route":route, "profile_id":route["account"],
            "harness":route["harness"], "model":route["model"]
        }));
        assert!(result.unwrap_err().contains("destination changed"));
    }
    let session = d.call("overseer.session", json!({}));
    assert!(session["run_id"].is_null());
    assert_eq!(session["pending"], 0);
    assert!(!session.to_string().contains("private fixture draft"));
    let sent = d.call("overseer.send", json!({"surface":"vscode","text":"approved","expected_route":cloud}));
    assert_eq!(sent["message"]["text"], "approved");
    wait_done(&d, sent["run_id"].as_str().unwrap());
}

fn handoff(restart: bool) {
    let root = tmp();
    let gate = root.path().join("handoff"); std::fs::create_dir(&gate).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mut d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_HANDOFF_GATE", gate.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_HANDOFF_GATE"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    // Allows an exact preserved daemon binary to be measured as the control,
    // using identical test code and fixture. It never resolves an owner daemon.
    if let Ok(binary) = std::env::var("OVERSEER_HANDOFF_TEST_BINARY") {
        let mut child = d.child.take().unwrap(); child.kill().unwrap(); child.wait().unwrap();
        d.spawn_from(Path::new(&binary));
    }
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    let a = d.call("profile.create", json!({"name":"Handoff A","harness":"claude"}));
    let b = d.call("profile.create", json!({"name":"Handoff B","harness":"claude"}));
    let choose = |account: &Value| d.call("client.preferences.set", json!({"manual":{"account":account["id"],"harness":"claude","model":""}}));
    choose(&a);
    let first = d.call("overseer.send", json!({"text":"hold this first turn","surface":"desktop"}));
    let old_run = first["run_id"].as_str().unwrap().to_owned();
    until(|| std::fs::read_dir(&gate).unwrap().count() > 0, "first fixture did not acknowledge its prompt");
    let old_session = d.call("overseer.session", json!({}))["id"].clone();
    let one = d.call("overseer.send", json!({"text":"accepted handoff word alpha","surface":"desktop"}));
    let mut choice = json!({"manual":{"account":b["id"],"harness":"claude","model":""}});
    let previous = prompt_for_transfer(&d, choice.clone(), 1);
    let other = d.call("profile.create", json!({"name":"Another destination","harness":"claude"}));
    let mut wrong = choice.clone();
    wrong["manual"]["account"] = other["id"].clone();
    wrong["confirm_pending_transfer"] = previous.clone();
    prompt_for_transfer(&d, wrong, 1);
    let two = d.call("overseer.send", json!({"text":"accepted handoff word beta","surface":"desktop"}));
    assert_eq!(one["queued"],true);assert_eq!(two["queued"],true);
    choice["confirm_pending_transfer"] = previous;
    let confirmation = prompt_for_transfer(&d, choice.clone(), 2);
    let unchanged = d.call("overseer.session", json!({}));
    assert_eq!(unchanged["id"], old_session);
    assert_eq!(unchanged["pending_ids"], json!([one["message"]["id"], two["message"]["id"]]));
    assert_eq!(d.call("state", json!({}))["client_preferences"]["manual"]["account"], a["id"]);
    choose(&a);

    // An edit invalidates the previous confirmation even though the length is the same.
    let change = json!({
        "session_id": old_session, "message_id": one["message"]["id"], "action": "edit",
        "original": one["message"]["text"], "text": "accepted handoff word alpha edited",
    });
    d.call("overseer.queue_change", change.clone());
    assert!(d.try_call("overseer.queue_change", change).is_err(), "a stale edit must not overwrite a newer one");
    choice["confirm_pending_transfer"] = confirmation;
    let confirmation = prompt_for_transfer(&d, choice.clone(), 2);
    let mut one = one;
    one["message"]["text"] = json!("accepted handoff word alpha edited");

    let removed = d.call("overseer.send", json!({"text": "discarded instructions", "surface": "desktop"}));
    let remove = json!({
        "session_id": old_session, "message_id": removed["message"]["id"], "action": "remove",
        "original": removed["message"]["text"],
    });
    d.call("overseer.queue_change", remove.clone());
    assert!(d.try_call("overseer.queue_change", remove).is_err(), "a stale remove must fail");
    assert!(!d.call("overseer.session", json!({})).to_string().contains("discarded instructions"));
    choice["confirm_pending_transfer"] = confirmation;
    d.call("client.preferences.set", choice);
    let current = d.call("overseer.session",json!({}));
    assert_ne!(current["id"],old_session,"the account change creates independent primary context");
    for message in [&one["message"],&two["message"]] {
        assert!(current["messages"].as_array().unwrap().iter().any(|m|m["id"]==message["id"]&&m["text"]==message["text"]),"accepted words and IDs must remain visible after changing account: {current}");
    }
    assert_eq!(json!(run_field(&d,&old_run,"profile_id")),a["id"],"existing run stays frozen on A");
    if restart {
        d.kill9();
        if let Ok(binary) = std::env::var("OVERSEER_HANDOFF_TEST_BINARY") { d.spawn_from(Path::new(&binary)); } else { d.spawn(); }
        let restored = d.call("overseer.session",json!({}));
        assert_eq!(restored["id"], current["id"]);
        for message in [&one["message"],&two["message"]] {
            assert!(restored["messages"].as_array().unwrap().iter().any(|m|m["id"]==message["id"]),"queued message identity survives daemon restart");
        }
    }
    // The existing writer guard must keep working. Complete A's actual fixture
    // turn before requiring B to acquire the same private scratch checkout.
    std::fs::write(gate.join("release"),"").unwrap();
    wait_done(&d,&old_run);
    let new_run;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let state = d.call("overseer.session",json!({}));
        if let Some(id) = state["run_id"].as_str() { new_run = id.to_owned(); break; }
        assert!(Instant::now() < deadline,"migrated queue with no bound run never started: {state}\n{}",std::fs::read_to_string(d.home.path().join("overseerd.log")).unwrap_or_default());
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_ne!(new_run,old_run);
    assert_eq!(json!(run_field(&d,&old_run,"profile_id")),a["id"],"existing run stays frozen on A");
    assert_eq!(json!(run_field(&d,&new_run,"profile_id")),b["id"],"queued first turn uses explicit B");
    until(|| d.call("run.turns",json!({"run_id":new_run})).as_array().is_some_and(|turns| !turns.is_empty()), "new account first turn was not published");
    let turns=d.call("run.turns",json!({"run_id":new_run}));
    let turns=turns.as_array().or_else(||turns["turns"].as_array()).unwrap();
    assert_eq!(turns.len(),1,"queue starts one turn");
    let prompt=turns[0]["prompt"].as_str().unwrap();
    assert_eq!(prompt.matches("accepted handoff word alpha edited").count(),1);
    assert!(!prompt.contains("discarded instructions"));
    assert_eq!(prompt.matches("accepted handoff word beta").count(),1);
    assert!(prompt.find("word alpha")<prompt.find("word beta"),"accepted order retained");
    wait_done(&d,&new_run);
    until(||d.call("overseer.session",json!({}))["pending"]==0,"delivered queue was not removed");
    let turns=d.call("run.turns",json!({"run_id":new_run}));
    assert_eq!(turns.as_array().or_else(||turns["turns"].as_array()).unwrap().len(),1,"old completion and retry ticker cannot dispatch the words twice");
}

#[test]
fn queued_owner_words_survive_account_change_and_start_once_on_new_account() { handoff(false); }

#[test]
fn queued_owner_words_survive_account_change_and_restart_before_dispatch() { handoff(true); }

#[test]
fn queued_owner_words_take_priority_without_dropping_a_due_check_in() {
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let daemon = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
    ]);
    daemon.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let account = daemon.call("profile.create", json!({"name": "Priority", "harness": "claude"}));
    daemon.call("client.preferences.set", json!({"manual": {"account": account["id"], "harness": "claude", "model": ""}}));
    let first = daemon.call("overseer.send", json!({"text": "Check the filter", "surface": "desktop"}));
    let run = first["run_id"].as_str().unwrap();
    wait_done(&daemon, run);
    let session = daemon.call("overseer.session", json!({}));
    let sid = session["id"].as_str().unwrap();

    // Reproduce a restored queue. A single transaction makes both items due on the same tick.
    let mut db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute("INSERT INTO overseer_messages(id, session_id, ts, source, surface, text)
        VALUES('waiting', ?1, 2, 'owner', 'desktop', 'Check mobile too')", [sid]).unwrap();
    tx.execute("INSERT INTO overseer_pending(session_id, message_id, ts, text)
        VALUES(?1, 'waiting', 2, 'Check mobile too')", [sid]).unwrap();
    tx.execute("INSERT INTO check_in_queue(run_id, reason, ts) VALUES(?1, 'turn 3', 1)", [run]).unwrap();
    tx.commit().unwrap();

    let causes = || {
        let mut q = db.prepare("SELECT cause FROM overseer_turns WHERE session_id=?1 ORDER BY rowid").unwrap();
        q.query_map([sid], |row| row.get::<_, String>(0)).unwrap()
            .collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    until(|| causes().len() >= 3, "waiting owner message and check-in must both run");
    wait_done(&daemon, run);
    assert_eq!(causes(), ["owner", "owner", "check_in"]);
    assert_eq!(daemon.call("overseer.session", json!({}))["pending"], 0);
}
