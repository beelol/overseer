//! A long Codex conversation resumed for the owner's next message (production): Codex
//! answered `thread/resume` with every turn of the thread, a 270 KB line, the supervisor cut it at
//! its 256 KiB line cap, the daemon could not read the thread id from the cut line and never sent
//! `turn/start`; the message sat unsent for hours. Meanwhile the stall watch took an idle MCP
//! server Codex had started from its own config (`node_repl`) for a command the agent waited on.
//!
//! Real daemon, a SYNTHETIC app server (below; its lines follow the shapes recorded from Codex
//! 0.165.0-alpha.1.2 for that resume, not its content), no model. The fixture ignores
//! `excludeTurns`, as a Codex without it would, so the supervisor and the daemon must carry the
//! whole long answer.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const CODEX_FIXTURE: &str = r#"#!/usr/bin/env node
const fs = require('fs');
const { spawn } = require('child_process');
if (process.argv[2] !== 'app-server') { console.log('codex-cli 0.165.0-alpha.1.2'); process.exit(0); }
const trace = o => fs.appendFileSync(process.env.CODEX_FIXTURE_TRACE, JSON.stringify(o) + '\n');
// An MCP server from the account's Codex config: started with the thread, idle while it waits.
let mcp = null;
process.on('exit', () => { if (mcp) mcp.kill('SIGKILL'); });
require(process.env.CODEX_FIXTURE_TRANSPORT).serve(process.argv, out => {
  let thread = '01a2337c-0000-7000-8000-000000000001', cwd = process.cwd();
  const note = (method, params) => out({ method, params, emittedAtMs: Date.now() });
  return { close() {}, onLine(line) {
    const m = JSON.parse(line);
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'overseer/0.165.0-alpha.1.2 (fixture)', codexHome: '/tmp/fixture-codex-home', platformFamily: 'unix', platformOs: 'macos' } });
    else if (m.method === 'thread/start' || m.method === 'thread/resume') {
      trace({ method: m.method, params: m.params });
      thread = m.params.threadId || thread; cwd = m.params.cwd || cwd;
      if (!mcp) mcp = spawn('sleep', ['120'], { stdio: 'ignore' });
      if (m.method === 'thread/start') {
        out({ id: m.id, result: { thread: { id: thread, cwd, turns: [], status: { type: 'idle' } } } });
        return;
      }
      note('deprecationNotice', { summary: 'Full-history hydration is deprecated for paginated threads; use `excludeTurns: true`, then page with `thread/turns/list` and `thread/items/list`.', details: null });
      note('mcpServer/startupStatus/updated', { threadId: thread, name: 'node_repl', status: 'starting', error: null, failureReason: null });
      note('mcpServer/startupStatus/updated', { threadId: thread, name: 'node_repl', status: 'ready', error: null, failureReason: null });
      note('thread/status/changed', { threadId: thread, status: { type: 'idle' } });
      // Every earlier turn, with its items: well over the supervisor's 256 KiB line cap.
      const items = Array.from({ length: 90 }, (_, i) => ({ type: 'agentMessage', id: `item-${i}`, text: 'earlier reply '.repeat(300), phase: null, memoryCitation: null }));
      out({ id: m.id, result: { thread: {
        id: thread, environments: [{ environmentId: 'local', cwd, runtimeWorkspaceRoots: [cwd] }], extra: null,
        sessionId: thread, forkedFromId: null, parentThreadId: null, preview: 'first', ephemeral: false, section: null,
        sectionEnteredAt: null, projectId: null, historyMode: 'paginated', modelProvider: 'openai', model: 'fixture-model',
        reasoningEffort: 'medium', createdAt: 1796160128, updatedAt: 1796160806, recencyAt: 1796160265,
        status: { type: 'idle' }, path: `${cwd}/rollout.jsonl`, cwd, cliVersion: '0.165.0-alpha.1.2', originator: 'overseer',
        source: 'vscode', threadSource: null, agentNickname: null, agentRole: null, gitInfo: null, name: null,
        turns: [{ id: 'turn-earlier', items, status: 'completed', error: null }],
      } } });
      note('thread/tokenUsage/updated', { threadId: thread, turnId: 'turn-earlier', tokenUsage: { total: { totalTokens: 10, inputTokens: 8, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0 }, last: { totalTokens: 10, inputTokens: 8, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0 }, modelContextWindow: 100000 } });
      note('thread/goal/cleared', { threadId: thread });
    } else if (m.method === 'turn/start') {
      const prompt = m.params.input.filter(i => i.type === 'text').map(i => i.text).join('\n');
      trace({ method: m.method, thread: m.params.threadId, prompt });
      out({ id: m.id, result: { turn: { id: 'turn-now', items: [], status: 'inProgress', error: null } } });
      note('turn/started', { threadId: thread, turn: { id: 'turn-now', items: [], status: 'inProgress', error: null } });
      // The model thinks quietly for a while: no command runs, only the idle MCP server.
      setTimeout(() => {
        note('item/completed', { threadId: thread, turnId: 'turn-now', item: { type: 'agentMessage', id: 'reply', text: 'done: ' + prompt, phase: null, memoryCitation: null } });
        note('turn/completed', { threadId: thread, turn: { id: 'turn-now', items: [], status: 'completed', error: null } });
      }, Number(process.env.CODEX_FIXTURE_THINK_MS || 0));
    } else if (m.id !== undefined && m.method) out({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
  } };
});
"#;

fn until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < end, "never {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_resume_answer_over_the_line_cap_still_sends_the_owners_message() {
    let dir = tmp();
    let repo = repo(&dir.path().join("repo"));
    let codex = dir.path().join("codex-fixture.js");
    std::fs::write(&codex, CODEX_FIXTURE).unwrap();
    std::fs::set_permissions(&codex, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let trace = dir.path().join("codex-trace.jsonl");
    let mut d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
        ("CODEX_FIXTURE_TRACE", trace.to_str().unwrap()),
        ("CODEX_FIXTURE_TRANSPORT", repo_root().join("fixtures/fake-harness/app-server-transport.js").to_str().unwrap()),
        // The turn thinks for 3 s with only the MCP server below it; the watch looks after 0.4 s.
        ("CODEX_FIXTURE_THINK_MS", "3000"),
        ("OVERSEER_STALL_MS", "400"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CODEX_FIXTURE_TRACE,CODEX_FIXTURE_TRANSPORT,CODEX_FIXTURE_THINK_MS"),
    ]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let profile = d.call("profile.create", json!({"name": "Account A", "harness": "codex"}))["id"].as_str().unwrap().to_string();
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex-app", "profile_id": profile, "prompt": "first"})));
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    let thread = d.run(&run)["native_id"].as_str().unwrap().to_string();

    d.call("run.follow_up", json!({"run_id": run, "prompt": "second message"}));
    until("the follow-up's turn completes", 30, || d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len() == 2
        && d.run(&run)["status"] == "completed");

    let calls: Vec<Value> = std::fs::read_to_string(&trace).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
    let resume = calls.iter().find(|c| c["method"] == "thread/resume").expect("the follow-up resumes the thread");
    assert_eq!(resume["params"]["excludeTurns"], true, "Overseer asks for the thread without its turns: {resume}");
    let turn = calls.iter().rfind(|c| c["method"] == "turn/start").unwrap();
    assert_eq!((turn["thread"].as_str(), turn["prompt"].as_str()), (Some(thread.as_str()), Some("second message")),
        "the owner's message is sent on the resumed thread: {calls:?}");

    // The supervisor recorded the answer whole, every turn of it, and the daemon read it.
    let (_, process) = launch_info(&d, &run);
    let log = std::fs::read_to_string(process.join("output-000000.log")).unwrap();
    let record: Value = log.lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
        .find(|r| r["s"] == "o" && r["d"].as_str().is_some_and(|d| d.contains("\"ovs-thread\""))).unwrap();
    assert!(record.get("trunc").is_none() && record["d"].as_str().unwrap().len() > 256 * 1024);
    let answer: Value = serde_json::from_str(record["d"].as_str().unwrap()).expect("the recorded answer is whole JSON");
    assert_eq!((answer["id"].as_str(), answer["result"]["thread"]["id"].as_str()), (Some("ovs-thread"), Some(thread.as_str())));
    assert_eq!(answer["result"]["thread"]["turns"][0]["items"].as_array().unwrap().len(), 90);

    // The idle MCP server below Codex never made the agent "wait on a command".
    let blocked: Vec<Value> = d.events(&run).into_iter()
        .filter(|e| e["payload"]["blocked"].is_string() || e["payload"]["need"] == "blocked").collect();
    assert!(blocked.is_empty(), "no Needs you for an MCP server Codex started: {blocked:?}");
    d.shutdown();
}
