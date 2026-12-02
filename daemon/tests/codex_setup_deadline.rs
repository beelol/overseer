//! Codex that never answers while Overseer starts a turn (production: `thread/resume`
//! got no readable answer and the run showed "running" for hours). The turn ends as failed, says
//! so, and keeps the owner's words; a turn that has started may be quiet past the deadline.
//!
//! Real daemon, a SYNTHETIC app server (its lines follow the shapes of Codex 0.165.0-alpha.1.2, as
//! in `codex_resume_big_thread.rs`), no model.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const CODEX_FIXTURE: &str = r#"#!/usr/bin/env node
const fs = require('fs');
if (process.argv[2] !== 'app-server') { console.log('codex-cli 0.165.0-alpha.1.2'); process.exit(0); }
const trace = o => fs.appendFileSync(process.env.CODEX_FIXTURE_TRACE, JSON.stringify(o) + '\n');
// The one method this server never answers, while the file names it.
const silent = method => { try { return fs.readFileSync(process.env.CODEX_FIXTURE_SILENT, 'utf8') === method; } catch { return false; } };
require(process.env.CODEX_FIXTURE_TRANSPORT).serve(process.argv, out => {
  let thread = '01a2337c-0000-7000-8000-000000000002';
  const note = (method, params) => out({ method, params, emittedAtMs: Date.now() });
  return { close() {}, onLine(line) {
    const m = JSON.parse(line);
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'overseer/0.165.0-alpha.1.2 (fixture)', codexHome: '/tmp/fixture-codex-home', platformFamily: 'unix', platformOs: 'macos' } });
    else if (m.method === 'thread/start' || m.method === 'thread/resume') {
      trace({ method: m.method });
      if (silent(m.method)) return;
      thread = m.params.threadId || thread;
      out({ id: m.id, result: { thread: { id: thread, cwd: m.params.cwd, turns: [], status: { type: 'idle' } } } });
    } else if (m.method === 'turn/start') {
      const prompt = m.params.input.filter(i => i.type === 'text').map(i => i.text).join('\n');
      trace({ method: m.method, prompt });
      if (silent(m.method)) return;
      out({ id: m.id, result: { turn: { id: 'turn-now', items: [], status: 'inProgress', error: null } } });
      note('turn/started', { threadId: thread, turn: { id: 'turn-now', items: [], status: 'inProgress', error: null } });
      setTimeout(() => {
        note('item/completed', { threadId: thread, turnId: 'turn-now', item: { type: 'agentMessage', id: 'reply', text: 'done: ' + prompt, phase: null, memoryCitation: null } });
        note('turn/completed', { threadId: thread, turn: { id: 'turn-now', items: [], status: 'completed', error: null } });
      }, Number(process.env.CODEX_FIXTURE_THINK_MS));
    } else if (m.id !== undefined && m.method) out({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
  } };
});
"#;

const NOTICE: &str = "Codex didn't answer while starting this turn, so Overseer did not send your message. It is still in this chat: send it again.";
const UNCONFIRMED: &str = "Codex didn't confirm it started this turn, so Overseer stopped waiting. It may already have received your message. Check the agent's work before you send it again.";
/// Long enough for the fixture to start on a busy Mac, which the deadline covers too.
const DEADLINE_MS: u64 = 10_000;

fn start(dir: &Path, think_ms: u64) -> (Daemon, PathBuf, PathBuf) {
    let codex = dir.join("codex-fixture.js");
    std::fs::write(&codex, CODEX_FIXTURE).unwrap();
    std::fs::set_permissions(&codex, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let (trace, silent) = (dir.join("codex-trace.jsonl"), dir.join("codex-silent"));
    let d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
        ("CODEX_FIXTURE_TRACE", trace.to_str().unwrap()),
        ("CODEX_FIXTURE_SILENT", silent.to_str().unwrap()),
        ("CODEX_FIXTURE_TRANSPORT", repo_root().join("fixtures/fake-harness/app-server-transport.js").to_str().unwrap()),
        ("CODEX_FIXTURE_THINK_MS", &think_ms.to_string()),
        ("OVERSEER_TEST_SETUP_REPLY_MS", &DEADLINE_MS.to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CODEX_FIXTURE_TRACE,CODEX_FIXTURE_SILENT,CODEX_FIXTURE_TRANSPORT,CODEX_FIXTURE_THINK_MS"),
    ]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    (d, trace, silent)
}

fn first_turn(d: &Daemon, dir: &Path) -> String {
    let repo = repo(&dir.join("repo"));
    let profile = d.call("profile.create", json!({"name": "Account A", "harness": "codex"}))["id"].as_str().unwrap().to_string();
    run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex-app", "profile_id": profile, "prompt": "first"})))
}

/// Every error the chat shows.
fn notices(d: &Daemon, run: &str) -> Vec<String> {
    d.events(run).iter().filter(|e| e["kind"] == "error").map(|e| e["payload"]["message"].as_str().unwrap().to_string()).collect()
}

fn until_traced(trace: &Path, what: &str) {
    let end = Instant::now() + Duration::from_secs(30);
    while !std::fs::read_to_string(trace).unwrap().contains(what) {
        assert!(Instant::now() < end, "Codex never received {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn prompts(trace: &Path) -> Vec<String> {
    std::fs::read_to_string(trace).unwrap().lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
        .filter(|c| c["method"] == "turn/start").map(|c| c["prompt"].as_str().unwrap().to_string()).collect()
}

#[test]
fn a_resume_codex_never_answers_fails_the_turn_and_keeps_the_owners_words() {
    let dir = tmp();
    let (mut d, trace, silent) = start(dir.path(), 0);
    let run = first_turn(&d, dir.path());
    assert_eq!(d.wait_done(&run, 60)["status"], "completed");

    std::fs::write(&silent, "thread/resume").unwrap();
    let sent = Instant::now();
    d.call("run.follow_up", json!({"run_id": run, "prompt": "second message"}));
    let ended = d.wait_status(&run, |s| s == "failed", 60);
    assert!(sent.elapsed() >= Duration::from_millis(DEADLINE_MS), "not before the deadline");
    assert!(ended["exit_reason"].as_str().unwrap().contains(NOTICE), "{ended}");
    assert_eq!(notices(&d, &run), [NOTICE], "the chat says it once");
    let (_, process) = launch_info(&d, &run);
    assert!(process.join("exit.json").exists(), "its process ended");
    assert_eq!(prompts(&trace), ["first"], "the message was not sent");
    let turns = d.call("run.turns", json!({"run_id": run}));
    let last = turns.as_array().unwrap().last().unwrap();
    assert_eq!((last["prompt"].as_str(), last["status"].as_str()), (Some("second message"), Some("failed")));

    // Codex answers again: Retry sends the same words, as the same turn.
    std::fs::remove_file(&silent).unwrap();
    assert_eq!(d.call("run.retry_turn", json!({"run_id": run}))["retried"], true);
    d.wait_status(&run, |s| s == "completed", 60);
    assert_eq!(prompts(&trace), ["first", "second message"]);
    assert_eq!(d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len(), 2);
    d.shutdown();
}

#[test]
fn a_started_turn_quiet_past_the_deadline_is_not_cut() {
    let dir = tmp();
    let (mut d, _, _) = start(dir.path(), DEADLINE_MS + 4_000);
    let run = first_turn(&d, dir.path());
    let ended = d.wait_done(&run, 90);
    assert_eq!(ended["status"], "completed", "{ended}");
    assert!(notices(&d, &run).is_empty());
    d.shutdown();
}

#[test]
fn a_daemon_that_restarts_while_codex_is_silent_still_ends_the_turn() {
    let dir = tmp();
    let (mut d, trace, silent) = start(dir.path(), 0);
    let run = first_turn(&d, dir.path());
    assert_eq!(d.wait_done(&run, 60)["status"], "completed");
    std::fs::write(&silent, "thread/resume").unwrap();
    d.call("run.follow_up", json!({"run_id": run, "prompt": "second message"}));
    until_traced(&trace, "thread/resume");
    d.kill9();
    d.spawn();
    d.wait_status(&run, |s| s == "failed", 60);
    assert_eq!(notices(&d, &run), [NOTICE]);
    assert_eq!(prompts(&trace), ["first"]);
    d.shutdown();
}

#[test]
fn a_turn_start_codex_never_confirms_says_so_and_is_never_sent_again_by_itself() {
    let dir = tmp();
    let (mut d, trace, silent) = start(dir.path(), 0);
    let run = first_turn(&d, dir.path());
    assert_eq!(d.wait_done(&run, 60)["status"], "completed");
    std::fs::write(&silent, "turn/start").unwrap();
    d.call("run.follow_up", json!({"run_id": run, "prompt": "second message"}));
    until_traced(&trace, "second message");
    assert_eq!(d.call("run.queue", json!({"run_id": run, "text": "third message"}))["delivery"], "queued");

    let ended = d.wait_status(&run, |s| s == "failed", 60);
    assert!(ended["exit_reason"].as_str().unwrap().contains(UNCONFIRMED), "{ended}");
    assert_eq!(notices(&d, &run), [UNCONFIRMED], "never the notice that it was not sent");
    let turns = d.call("run.turns", json!({"run_id": run}));
    let last = turns.as_array().unwrap().last().unwrap();
    assert_eq!((last["prompt"].as_str(), last["status"].as_str()), (Some("second message"), Some("failed")), "the words are kept");

    // Codex answers again, so anything sent now would arrive. Overseer's own retry is refused, and
    // neither the turn nor the queued message goes by itself.
    std::fs::remove_file(&silent).unwrap();
    let refused = d.try_call("run.limit_action", json!({"run_id": run, "action": "retry_now", "by": "the auto level"})).unwrap_err();
    assert!(refused.contains("only you can send it again"), "{refused}");
    std::thread::sleep(Duration::from_secs(8));
    assert_eq!(prompts(&trace), ["first", "second message"]);
    assert_eq!(d.run(&run)["status"], "failed");
    let queue = d.call("run.queued", json!({"run_id": run}));
    assert_eq!((&queue["paused"], queue["queued"].as_array().unwrap().len()), (&json!(true), 1), "{queue}");

    // The owner's own Retry sends it, and then the queue goes on.
    assert_eq!(d.call("run.retry_turn", json!({"run_id": run}))["retried"], true);
    let end = Instant::now() + Duration::from_secs(60);
    while prompts(&trace).len() < 4 {
        assert!(Instant::now() < end, "{:?}", prompts(&trace));
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(prompts(&trace), ["first", "second message", "second message", "third message"]);
    d.wait_status(&run, |s| s == "completed", 60);
    d.shutdown();
}

#[test]
fn a_daemon_that_restarts_after_turn_start_never_says_the_message_was_not_sent() {
    let dir = tmp();
    let (mut d, trace, silent) = start(dir.path(), 0);
    std::fs::write(&silent, "turn/start").unwrap();
    let run = first_turn(&d, dir.path());
    let end = Instant::now() + Duration::from_secs(30);
    while !trace.exists() { assert!(Instant::now() < end, "Codex never started"); std::thread::sleep(Duration::from_millis(50)); }
    until_traced(&trace, "turn/start");
    d.kill9();
    d.spawn();
    d.wait_status(&run, |s| s == "failed", 60);
    assert_eq!(notices(&d, &run), [UNCONFIRMED]);
    assert_eq!(prompts(&trace), ["first"]);
    d.shutdown();
}
