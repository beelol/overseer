//! Overseer's reply streams into its chat as it is written, against the real daemon with the Claude Code
//! fixture (SYNTHETIC: no model runs, no account is used). The fixture streams `stream_event`
//! text deltas when it is launched with `--include-partial-messages`, as Claude Code does.
//! - Overseer's own run asks for partial messages;
//! - the deltas become in-progress updates on the live channel (`overseer.stream.subscribe`),
//!   growing and throttled, then one end, then exactly one finished message;
//! - nothing partial is stored, as a message or an event;
//! - a turn that fails after streaming some words clears them, and its error shows.
mod common;
use common::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

fn until(what: &str, mut pred: impl FnMut() -> bool) {
    let at = Instant::now();
    while !pred() {
        assert!(at.elapsed() < Duration::from_secs(30), "never: {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The live channel, with the time each update came.
struct Live { msgs: Arc<Mutex<Vec<(Instant, Value)>>> }

impl Live {
    fn open(d: &Daemon) -> Self {
        let mut conn = UnixStream::connect(d.socket()).unwrap();
        conn.write_all(format!("{}\n", json!({"id": 1, "method": "overseer.stream.subscribe", "params": {}})).as_bytes()).unwrap();
        let msgs: Arc<Mutex<Vec<(Instant, Value)>>> = Default::default();
        let sink = msgs.clone();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(conn).lines() {
                let Ok(line) = line else { break };
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                if v["id"] == 1 { let _ = ready_tx.send(v["result"]["subscribed"] == true); }
                if v["method"] == "overseer_partial" { sink.lock().unwrap().push((Instant::now(), v["params"].clone())); }
            }
        });
        assert!(ready_rx.recv_timeout(Duration::from_secs(10)).unwrap(), "subscribed");
        Self { msgs }
    }
    fn all(&self) -> Vec<(Instant, Value)> { self.msgs.lock().unwrap().clone() }
}

fn session(d: &Daemon) -> Value { d.call("overseer.session", json!({})) }

fn replies(s: &Value) -> Vec<Value> {
    s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer" && m["card"].is_null()).cloned().collect()
}

fn wait_idle(d: &Daemon) -> Value {
    let mut s = Value::Null;
    until("Overseer's turn ended", || {
        s = session(d);
        !s["run_id"].is_null() && !["queued", "starting", "running", "waiting_for_user"].contains(&s["run_status"].as_str().unwrap_or(""))
    });
    s
}

#[test]
fn overseers_reply_streams_in_then_the_finished_message_replaces_it() {
    let root = tmp();
    let mode = root.path().join("overseer-mode");
    std::fs::write(&mode, "overseer").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()), ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_STREAM_DELAY_MS", "150"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_OVERSEER_MODE_FILE,CLAUDE_FIXTURE_STREAM_DELAY_MS"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let live = Live::open(&d);

    // A reply that streams in.
    let sent = d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    let run = sent["run_id"].as_str().unwrap().to_string();
    wait_idle(&d);
    // The reply is captured from the run's events after the turn ends.
    let mut s = Value::Null;
    until("Overseer's reply was captured", || { s = session(&d); !replies(&s).is_empty() });
    let (_, dir) = launch_info(&d, &run);
    let launch: Value = serde_json::from_slice(&std::fs::read(dir.join("launch.json")).unwrap()).unwrap();
    assert!(launch["args"].as_array().unwrap().iter().any(|a| a == "--include-partial-messages"), "Overseer's run asks for partial messages: {launch}");
    let finished = replies(&s);
    assert_eq!(finished.len(), 1, "exactly one finished message: {finished:?}");
    let final_text = finished[0]["text"].as_str().unwrap().to_string();

    until("the streaming reply ended", || live.all().iter().any(|(_, p)| p["state"] == "final"));
    let updates = live.all();
    let streaming: Vec<&(Instant, Value)> = updates.iter().filter(|(_, p)| p["state"] == "streaming").collect();
    assert!(streaming.len() >= 3, "in-progress updates came while the reply was written: {updates:?}");
    let block = &streaming[0].1["block"];
    assert!(updates.iter().all(|(_, p)| p["run_id"] == run.as_str() && &p["block"] == block), "one reply of Overseer's run: {updates:?}");
    // Growing words, each the start of the finished message, never more often than ~20 a second.
    let mut before = String::new();
    for (_, p) in &streaming {
        let text = p["text"].as_str().unwrap();
        assert!(text.len() > before.len() && text.starts_with(&before), "the words grow: {before:?} then {text:?}");
        assert!(final_text.starts_with(text), "streamed words are the finished message's start: {text:?} / {final_text:?}");
        before = text.to_string();
    }
    assert!(before.len() < final_text.len() || before == final_text.trim_end());
    for pair in streaming.windows(2) {
        let gap = pair[1].0.duration_since(pair[0].0);
        assert!(gap >= Duration::from_millis(35), "throttled to about 20 a second: {gap:?}");
    }
    // Then one end, after every update.
    let ends: Vec<&(Instant, Value)> = updates.iter().filter(|(_, p)| p["state"] != "streaming").collect();
    assert_eq!(ends.len(), 1, "{updates:?}");
    assert_eq!(ends[0].1["state"], "final");
    assert!(ends[0].0 >= streaming.last().unwrap().0);

    // Nothing partial is stored: no message and no event carries the streamed words alone.
    let events = d.events(&run);
    for (_, p) in &streaming {
        let text = p["text"].as_str().unwrap();
        if text == final_text { continue; }
        assert!(!s["messages"].as_array().unwrap().iter().any(|m| m["text"] == text), "a partial was kept as a message: {text:?}");
        assert!(!events.iter().any(|e| e["payload"]["text"] == text), "a partial was kept as an event: {text:?}");
    }
    assert!(!events.iter().any(|e| e["kind"].as_str().unwrap_or("").contains("partial") || e["kind"] == "raw_unparsed"), "no stored partial or unparsed frame");
    assert_eq!(events.iter().filter(|e| e["kind"] == "output" && e["payload"]["role"] == "assistant").count(), 1, "one finished reply event");

    // A turn that fails after streaming some words: the words are cleared and the error shows.
    std::fs::write(&mode, "stream-fail").unwrap();
    let count = live.all().len();
    d.call("overseer.send", json!({"text": "And the frontend?", "surface": "ctl", "harness": "claude"}));
    until("the failed turn said why", || session(&d)["messages"].as_array().unwrap().iter().any(|m| m["card"]["kind"] == "cannot_answer"));
    until("the failed turn's words were cleared", || live.all()[count..].iter().any(|(_, p)| p["state"] == "cleared"));
    let failed: Vec<Value> = live.all()[count..].iter().map(|(_, p)| p.clone()).collect();
    assert!(failed.iter().any(|p| p["state"] == "streaming" && p["text"].as_str().unwrap().starts_with("Partial words")), "{failed:?}");
    assert_ne!(failed[0]["block"], *block, "a new reply");
    assert!(!failed.iter().any(|p| p["state"] == "final"), "{failed:?}");
    let s = session(&d);
    assert_eq!(replies(&s).len(), 1, "no message from the failed turn's words: {:?}", replies(&s));
    assert!(!s["messages"].as_array().unwrap().iter().any(|m| m["text"].as_str().unwrap_or("").contains("Partial words")), "partial words never kept");
}
