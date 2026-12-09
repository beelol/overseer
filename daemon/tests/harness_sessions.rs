//! Open a session started in plain Claude Code or Codex (standalone audit G5), against the real
//! daemon binary, real Git, fixture transcripts in a temporary desktop-linked account folder
//! (`OVERSEER_TEST_SYSTEM_HOME`: its `.claude` and `.codex`, never the Mac's own) and synthetic
//! harnesses (no paid turns). The list reads each account's sessions for the folders asked, newest
//! first, and writes nothing; opening one makes an agent waiting for your message with the earlier
//! conversation in its chat, and its next message resumes the harness's own session in the
//! session's folder: `claude --resume <id>` and `codex exec resume <id>`.
mod common;
use common::*;
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};

const CLAUDE_OLD: &str = "5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e01";
const CLAUDE_NEW: &str = "5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e02";
const CLAUDE_ELSEWHERE: &str = "5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e03";
const CODEX: &str = "0199b2c4-1a2b-7c3d-8e4f-5a6b7c8d9e01";

fn write(path: &Path, lines: &[Value]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut f = std::fs::File::create(path).unwrap();
    for l in lines {
        writeln!(f, "{l}").unwrap();
    }
}

fn claude_dir(cwd: &Path) -> String {
    cwd.display().to_string().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// A Claude Code 2.x session file: your prompts, replies split into text and tool_use entries,
/// a tool result, a sub-agent's side chain and a command's wrapper.
fn claude_session(cwd: &Path, id: &str, day: &str, prompts: &[&str]) -> Vec<Value> {
    let cwd = cwd.display().to_string();
    let mut lines = vec![json!({"type": "summary", "summary": format!("Session {}", &id[id.len() - 2..]), "leafUuid": "x"})];
    for (i, prompt) in prompts.iter().enumerate() {
        let at = |s: u32| format!("2026-11-{day}T10:{:02}:{:02}.000Z", i, s);
        let u = |n: u32| format!("{id}-{i}-{n}");
        lines.extend([
            json!({"type": "user", "uuid": u(1), "isSidechain": false, "userType": "external", "sessionId": id, "cwd": cwd, "gitBranch": "main", "version": "2.1.311", "timestamp": at(1), "message": {"role": "user", "content": prompt}}),
            json!({"type": "assistant", "uuid": u(2), "isSidechain": false, "sessionId": id, "cwd": cwd, "gitBranch": "main", "timestamp": at(2), "message": {"id": u(20), "role": "assistant", "model": "claude-x", "content": [{"type": "text", "text": format!("Working on: {prompt}")}]}}),
            json!({"type": "assistant", "uuid": u(3), "isSidechain": false, "sessionId": id, "cwd": cwd, "gitBranch": "main", "timestamp": at(3), "message": {"id": u(20), "role": "assistant", "content": [{"type": "tool_use", "id": format!("toolu_{i}"), "name": "Read", "input": {"file_path": format!("{cwd}/README.md")}}]}}),
            json!({"type": "user", "uuid": u(4), "isSidechain": false, "sessionId": id, "cwd": cwd, "timestamp": at(4), "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": format!("toolu_{i}"), "content": "# repo"}]}}),
            json!({"type": "assistant", "uuid": u(5), "isSidechain": true, "sessionId": id, "cwd": cwd, "timestamp": at(5), "message": {"id": u(50), "role": "assistant", "content": [{"type": "text", "text": "a sub-agent's words"}]}}),
            json!({"type": "user", "uuid": u(6), "isSidechain": false, "isMeta": true, "sessionId": id, "cwd": cwd, "timestamp": at(6), "message": {"role": "user", "content": "<command-name>/model</command-name>"}}),
            json!({"type": "assistant", "uuid": u(7), "isSidechain": false, "sessionId": id, "cwd": cwd, "gitBranch": "main", "timestamp": at(7), "message": {"id": u(70), "role": "assistant", "content": [{"type": "text", "text": format!("Done: {prompt}")}]}}),
        ]);
    }
    lines
}

/// A Codex rollout file (codex-cli 0.162): its session_meta, the environment context, your
/// prompt as an event and as the model's input, a shell call and its output, the reply.
fn codex_session(cwd: &Path, id: &str, prompt: &str) -> Vec<Value> {
    let cwd = cwd.display().to_string();
    let at = |s: u32| format!("2026-11-12T09:00:{s:02}.000Z");
    vec![
        json!({"timestamp": at(0), "type": "session_meta", "payload": {"id": id, "timestamp": at(0), "cwd": cwd, "originator": "codex_cli_rs", "cli_version": "0.162.1", "source": "cli", "instructions": null, "git": {"commit_hash": "0000000", "branch": "main", "repository_url": null}}}),
        json!({"timestamp": at(1), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": format!("<environment_context>\n  <cwd>{cwd}</cwd>\n</environment_context>")}]}}),
        json!({"timestamp": at(2), "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": prompt}]}}),
        json!({"timestamp": at(2), "type": "event_msg", "payload": {"type": "user_message", "message": prompt, "images": [], "kind": "plain"}}),
        json!({"timestamp": at(3), "type": "response_item", "payload": {"type": "function_call", "name": "shell", "arguments": "{\"command\":[\"bash\",\"-lc\",\"git log --oneline -1\"]}", "call_id": "call_1"}}),
        json!({"timestamp": at(4), "type": "response_item", "payload": {"type": "function_call_output", "call_id": "call_1", "output": "{\"output\":\"abc init\\n\",\"metadata\":{\"exit_code\":0}}"}}),
        json!({"timestamp": at(5), "type": "event_msg", "payload": {"type": "agent_message", "message": "One commit so far."}}),
        json!({"timestamp": at(5), "type": "response_item", "payload": {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "One commit so far."}]}}),
    ]
}

/// A synthetic `codex exec`: records how it was started and reports the session it resumed.
/// A Codex app server (each connection one thread, as `codex app-server --listen unix://` serves
/// it, through fixtures/fake-harness/app-server-transport.js): it traces what each turn was given.
const CODEX_FIXTURE: &str = r#"#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('--version')) { console.log('codex-cli 0.162.1'); process.exit(0); }
if (process.argv[2] !== 'app-server') process.exit(1);
require(process.env.CODEX_FIXTURE_TRANSPORT).serve(process.argv, out => {
  let thread = 'new-thread', cwd = process.cwd();
  return { close() {}, onLine(line) {
    const m = JSON.parse(line);
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'fixture' } });
    else if (m.method === 'thread/start' || m.method === 'thread/resume') {
      thread = m.params.threadId || thread; cwd = m.params.cwd || cwd;
      out({ id: m.id, result: { thread: { id: thread } } });
      out({ method: 'thread/started', params: { thread: { id: thread, parentThreadId: null } } });
    } else if (m.method === 'turn/start') {
      const prompt = m.params.input.filter(i => i.type === 'text').map(i => i.text).join('\n');
      fs.appendFileSync(process.env.CODEX_FIXTURE_TRACE, JSON.stringify({ method: m.method, thread, prompt, cwd, codex_home: process.env.CODEX_HOME }) + '\n');
      out({ id: m.id, result: { turn: { id: 'u1', status: 'inProgress' } } });
      out({ method: 'turn/started', params: { threadId: thread, turn: { id: 'u1' } } });
      out({ method: 'item/completed', params: { threadId: thread, turnId: 'u1', item: { type: 'agentMessage', id: 'i1', text: 'resumed ' + thread } } });
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'u1', status: 'completed', error: null } } });
    } else if (m.id !== undefined && m.method) out({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
  } };
});
"#;

struct Fixture {
    dir: tempfile::TempDir,
    repo: PathBuf,
    system: PathBuf,
    d: Daemon,
}

fn fixture() -> Fixture {
    let dir = tmp();
    let repo = std::fs::canonicalize(repo(&dir.path().join("repo"))).unwrap();
    std::fs::write(repo.join("README.md"), "# repo\n").unwrap();
    let elsewhere = std::fs::canonicalize(dir.path()).unwrap().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    let system = dir.path().join("system");
    let projects = system.join(".claude/projects");
    write(&projects.join(claude_dir(&repo)).join(format!("{CLAUDE_OLD}.jsonl")), &claude_session(&repo, CLAUDE_OLD, "10", &["explain the parser", "make it faster"]));
    write(&projects.join(claude_dir(&repo)).join(format!("{CLAUDE_NEW}.jsonl")), &claude_session(&repo, CLAUDE_NEW, "13", &["fix the flaky test"]));
    write(&projects.join(claude_dir(&elsewhere)).join(format!("{CLAUDE_ELSEWHERE}.jsonl")), &claude_session(&elsewhere, CLAUDE_ELSEWHERE, "14", &["not this folder"]));
    write(&system.join(".codex/sessions/2026/11/12").join(format!("rollout-2026-11-12T09-00-00-{CODEX}.jsonl")), &codex_session(&repo, CODEX, "how many commits?"));
    let codex = dir.path().join("codex-fixture.js");
    std::fs::write(&codex, CODEX_FIXTURE).unwrap();
    std::fs::set_permissions(&codex, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let sessions = dir.path().join("fixture-sessions");
    let trace = dir.path().join("codex-trace.jsonl");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
        ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE", "history"),
        ("CLAUDE_FIXTURE_SESSIONS_DIR", sessions.to_str().unwrap()),
        ("CODEX_FIXTURE_TRACE", trace.to_str().unwrap()),
        ("CODEX_FIXTURE_TRANSPORT", repo_root().join("fixtures/fake-harness/app-server-transport.js").to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_SESSIONS_DIR,CODEX_FIXTURE_TRACE,CODEX_FIXTURE_TRANSPORT"),
    ]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    Fixture { dir, repo, system, d }
}

/// Every file under `dir` with its size and modification time.
fn files(dir: &Path) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            let m = std::fs::metadata(&p).unwrap();
            if m.is_dir() {
                stack.push(p.clone());
            }
            out.push((p, m.len(), m.modified().unwrap()));
        }
    }
    out.sort();
    out
}

fn trace(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path).unwrap_or_default().lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

impl Fixture {
    fn say(&self, run: &str, prompt: &str) -> Value {
        self.d.call("run.follow_up", json!({"run_id": run, "prompt": prompt}));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            let turns = self.d.call("run.turns", json!({"run_id": run}));
            if turns.as_array().unwrap().last().is_some_and(|t| !t["ended_ms"].is_null()) {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "the turn did not end: {turns:#}");
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        self.d.wait_done(run, 30)
    }
    fn chat(&self, run: &str) -> Vec<(String, Value)> {
        self.d.events(run).into_iter().map(|e| (e["kind"].as_str().unwrap_or_default().to_string(), e["payload"].clone())).collect()
    }
}

#[test]
fn g5_lists_each_accounts_sessions_for_the_folder_newest_first_and_writes_nothing() {
    let f = fixture();
    let before = files(&f.system);
    let listed = f.d.call("harness.sessions", json!({"folders": [f.repo]}));
    let ids: Vec<&str> = listed["sessions"].as_array().unwrap().iter().map(|s| s["session_id"].as_str().unwrap()).collect();
    assert_eq!(ids, [CLAUDE_NEW, CODEX, CLAUDE_OLD], "this folder's sessions only, newest first: {listed:#}");
    let old = &listed["sessions"][2];
    assert_eq!(old["harness"], "claude");
    assert_eq!(old["first_prompt"], "explain the parser");
    assert_eq!(old["title"], "Session 01");
    assert_eq!(old["messages"], 6, "two prompts and four replies; tool results, commands and the side chain are not messages");
    assert_eq!(old["branch"], "main");
    assert_eq!(old["cwd"], f.repo.display().to_string());
    assert_eq!(old["profile_id"], "system-claude");
    assert_eq!(old["account_kind"], "desktop");
    assert_eq!(old["git"], true);
    assert_eq!(old["last_activity_ms"].as_i64(), Some(1_794_304_867_000), "the last line's time (2026-11-10T10:01:07Z)");
    let codex = &listed["sessions"][1];
    assert_eq!((codex["harness"].as_str(), codex["first_prompt"].as_str(), codex["messages"].as_i64(), codex["profile_id"].as_str()), (Some("codex"), Some("how many commits?"), Some(2), Some("system-codex")));
    // It says which folders it read: each account's own.
    let read: Vec<(String, String)> = listed["read"].as_array().unwrap().iter().map(|r| (r["harness"].as_str().unwrap().into(), r["folder"].as_str().unwrap().into())).collect();
    assert!(read.contains(&("claude".into(), f.system.join(".claude/projects").display().to_string())), "{read:?}");
    assert!(read.contains(&("codex".into(), f.system.join(".codex/sessions").display().to_string())), "{read:?}");
    // One harness, one account.
    let only = f.d.call("harness.sessions", json!({"folders": [f.repo], "harness": "codex"}));
    assert_eq!(only["sessions"].as_array().unwrap().len(), 1);
    assert!(f.d.try_call("harness.sessions", json!({"folders": ["relative/path"]})).is_err());
    assert_eq!(files(&f.system), before, "listing writes nothing in the harness's folders");
    drop(f.dir);
}

#[test]
fn g5_opening_a_claude_session_resumes_it_in_its_own_folder_with_the_earlier_chat() {
    let f = fixture();
    let before = files(&f.system);
    let opened = f.d.call("harness.session.open", json!({"harness": "claude", "profile_id": "system-claude", "session_id": CLAUDE_OLD}));
    let run = opened["run"]["id"].as_str().unwrap().to_string();
    assert_eq!(opened["run"]["status"], "completed", "it waits for your message: {opened:#}");
    assert_eq!(opened["run"]["native_id"], CLAUDE_OLD);
    assert_eq!(opened["run"]["profile_id"], "system-claude");
    assert_eq!(opened["workspace"]["kind"], "current");
    assert_eq!(opened["workspace"]["path"], f.repo.display().to_string(), "Local: your checkout, the session's own folder");
    assert_eq!((opened["shown_turns"].as_i64(), opened["earlier"].as_bool()), (Some(2), Some(false)));
    let chat = f.chat(&run);
    let prompts: Vec<&str> = chat.iter().filter(|(k, _)| k == "turn_started").map(|(_, p)| p["turn"]["prompt"].as_str().unwrap()).collect();
    assert_eq!(prompts, ["explain the parser", "make it faster"]);
    assert!(chat.iter().filter(|(k, _)| k == "turn_started").all(|(_, p)| p["copied"] == true && p["turn"]["n"].as_i64().unwrap() <= 0), "earlier turns are numbered before the agent's own");
    let said: Vec<&str> = chat.iter().filter(|(k, p)| k == "output" && p["role"] == "assistant").map(|(_, p)| p["text"].as_str().unwrap()).collect();
    assert_eq!(said, ["Working on: explain the parser", "Done: explain the parser", "Working on: make it faster", "Done: make it faster"]);
    assert!(chat.iter().any(|(k, p)| k == "tool" && p["name"] == "Read"), "tool calls are in the chat");
    assert!(!chat.iter().any(|(_, p)| p.to_string().contains("a sub-agent's words")));
    let note = chat.iter().find(|(k, _)| k == "session_opened").expect("the chat says where it came from");
    assert!(note.1["how"].as_str().unwrap().contains(&format!("resumes Claude Code's own session {CLAUDE_OLD}")), "{note:?}");

    // The next message resumes Claude Code's own session there (`--resume <id>`, not a copy).
    let done = f.say(&run, "and the tests?");
    assert_eq!(done["status"], "completed");
    let resumed = trace(&f.dir.path().join("fixture-sessions/trace.jsonl")).pop().unwrap();
    let argv: Vec<&str> = resumed["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    assert_eq!(argv[argv.iter().position(|a| *a == "--resume").unwrap() + 1], CLAUDE_OLD, "{argv:?}");
    assert!(!argv.contains(&"--fork-session") && !argv.contains(&"--resume-session-at"), "{argv:?}");
    assert_eq!(resumed["cwd"], f.repo.display().to_string());
    assert_eq!(resumed["remembered"], json!(["explain the parser", "make it faster"]), "Claude found its session: {resumed:#}");
    assert_eq!(f.d.run(&run)["native_id"], CLAUDE_OLD);
    assert_eq!(files(&f.system), before, "Overseer wrote nothing in the account's folder");

    // In a new worktree Claude Code cannot find the session, so it is given the conversation.
    let wt = f.d.call("harness.session.open", json!({"harness": "claude", "profile_id": "system-claude", "session_id": CLAUDE_NEW, "workspace_mode": "worktree"}));
    assert_eq!(wt["workspace"]["kind"], "worktree");
    assert!(wt["run"]["native_id"].is_null());
    let wt_run = wt["run"]["id"].as_str().unwrap().to_string();
    f.say(&wt_run, "carry on");
    let fresh = trace(&f.dir.path().join("fixture-sessions/trace.jsonl")).pop().unwrap();
    let argv: Vec<&str> = fresh["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    assert!(!argv.contains(&"--resume"), "{argv:?}");
    let system = argv[argv.iter().position(|a| *a == "--append-system-prompt").unwrap() + 1];
    assert!(system.contains("You: fix the flaky test") && system.contains("Agent: Done: fix the flaky test"), "{system}");
    assert_eq!(fresh["cwd"], wt["workspace"]["path"]);
}

#[test]
fn g5_opening_a_codex_session_resumes_its_thread_on_the_app_server() {
    let f = fixture();
    let opened = f.d.call("harness.session.open", json!({"harness": "codex", "profile_id": "system-codex", "session_id": CODEX}));
    let run = opened["run"]["id"].as_str().unwrap().to_string();
    assert_eq!((opened["run"]["harness"].as_str(), opened["run"]["native_id"].as_str()), (Some("codex-app"), Some(CODEX)));
    let chat = f.chat(&run);
    let kinds: Vec<&str> = chat.iter().map(|(k, _)| k.as_str()).filter(|k| ["turn_started", "tool", "tool_result", "output", "turn_done"].contains(k)).collect();
    assert_eq!(kinds, ["turn_started", "tool", "tool_result", "tool_result", "output", "turn_done"], "{chat:?}");
    assert!(chat.iter().any(|(k, p)| k == "tool" && p["name"] == "shell" && p["summary"] == "git log --oneline -1"));
    f.say(&run, "and now?");
    let calls = trace(&f.dir.path().join("codex-trace.jsonl"));
    let last = calls.last().expect("codex was started");
    // Its thread resumed on the account's app server (thread/resume), the message its turn.
    assert_eq!(last["thread"], CODEX, "{last}");
    assert!(last["prompt"].as_str().unwrap().ends_with("and now?"), "{last}");
    assert_eq!(last["cwd"], f.repo.display().to_string());
    assert_eq!(last["codex_home"], f.system.join(".codex").display().to_string(), "the account the session belongs to");
    // A session is opened only with an account of its own harness, and only by a real id.
    assert!(f.d.try_call("harness.session.open", json!({"harness": "codex", "profile_id": "system-claude", "session_id": CODEX})).is_err());
    assert!(f.d.try_call("harness.session.open", json!({"harness": "claude", "profile_id": "system-claude", "session_id": "../../etc/passwd"})).is_err());
    assert!(f.d.try_call("harness.session.open", json!({"harness": "claude", "profile_id": "system-claude", "session_id": "5b0c41a2-0000-0000-0000-000000000000"})).is_err());
}

const CLAUDE_IN_WORKTREE: &str = "5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e04";
const CODEX_IN_WORKTREE: &str = "0199b2c4-1a2b-7c3d-8e4f-5a6b7c8d9e02";

/// The project is the repository and the agent is the worktree: a session that ran in a linked
/// worktree (as Claude Code's `--worktree` makes one) opens under the repository, and still
/// continues in its own folder.
#[test]
fn a_session_from_a_linked_worktree_opens_under_its_repository() {
    let f = fixture();
    let repo = f.repo.display().to_string();
    let worktree = f.repo.join(".claude/worktrees/quiet-harbor-1a2b3c");
    git(&f.repo, &["worktree", "add", "-q", "-b", "quiet-harbor", worktree.to_str().unwrap()]);
    std::fs::write(worktree.join("notes.txt"), "from the worktree\n").unwrap();
    git(&worktree, &["add", "notes.txt"]);
    git(&worktree, &["commit", "-q", "-m", "worktree work"]);
    let worktree_head = git(&worktree, &["rev-parse", "HEAD"]);
    let projects = f.system.join(".claude/projects");
    write(&projects.join(claude_dir(&worktree)).join(format!("{CLAUDE_IN_WORKTREE}.jsonl")), &claude_session(&worktree, CLAUDE_IN_WORKTREE, "15", &["tidy the importer"]));
    write(&f.system.join(".codex/sessions/2026/11/16").join(format!("rollout-2026-11-16T09-00-00-{CODEX_IN_WORKTREE}.jsonl")), &codex_session(&worktree, CODEX_IN_WORKTREE, "what changed here?"));

    // Local: filed under the repository, working in the session's own folder and branch.
    let opened = f.d.call("harness.session.open", json!({"harness": "claude", "profile_id": "system-claude", "session_id": CLAUDE_IN_WORKTREE}));
    assert_eq!(opened["task"]["repo_root"], repo, "the project is the repository: {opened:#}");
    assert_eq!(opened["workspace"]["repo_root"], repo);
    assert_eq!(opened["workspace"]["path"], worktree.display().to_string(), "the agent stays in its worktree");
    assert_eq!((opened["workspace"]["kind"].as_str(), opened["workspace"]["branch"].as_str()), (Some("current"), Some("quiet-harbor")));
    let run = opened["run"]["id"].as_str().unwrap().to_string();
    f.say(&run, "and the tests?");
    let resumed = trace(&f.dir.path().join("fixture-sessions/trace.jsonl")).pop().unwrap();
    assert_eq!(resumed["cwd"], worktree.display().to_string(), "Claude Code resumes where its session is");
    assert_eq!(resumed["remembered"], json!(["tidy the importer"]), "{resumed:#}");

    // An agent of Overseer's own in the repository shares that one project.
    let own = f.d.generic(&f.repo, "worktree", "true", &[]);
    f.d.wait_done(&run_id(&own), 30);
    let state = f.d.call("state", json!({}));
    let roots: std::collections::BTreeSet<&str> = state["tasks"].as_array().unwrap().iter().map(|t| t["repo_root"].as_str().unwrap()).collect();
    assert_eq!(roots.into_iter().collect::<Vec<_>>(), [repo.as_str()], "one project for the repository");

    // In a new worktree: made for the repository's project, from where the session's folder is.
    let wt = f.d.call("harness.session.open", json!({"harness": "codex", "profile_id": "system-codex", "session_id": CODEX_IN_WORKTREE, "workspace_mode": "worktree"}));
    assert_eq!((wt["task"]["repo_root"].as_str(), wt["workspace"]["repo_root"].as_str()), (Some(repo.as_str()), Some(repo.as_str())), "{wt:#}");
    let made = PathBuf::from(wt["workspace"]["path"].as_str().unwrap());
    assert_eq!(made.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()), Some("repo"), "under the repository's worktrees folder: {}", made.display());
    assert_eq!(git(&made, &["rev-parse", "HEAD"]), worktree_head, "it starts from the session's own commit");
}

/// Overseer chat's tools: one call to a tool
/// with Overseer's own token, as its harness makes it.
fn chat_tool(d: &Daemon, name: &str, arguments: Value) -> (String, bool) {
    let token = d.call("overseer.token", json!({"run_id": "overseer-chat", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    let r = d.call("overseer.tool", json!({"token": token, "name": name, "arguments": arguments}));
    (r["text"].as_str().unwrap().to_string(), r["is_error"].as_bool().unwrap())
}

fn lines_with<'a>(text: &'a str, id: &str) -> Vec<&'a str> {
    text.lines().filter(|l| l.starts_with(&format!("session {id} "))).collect()
}

#[test]
fn overseer_chat_finds_a_session_by_plain_text_and_says_what_it_left_out() {
    let f = fixture();
    let (text, error) = chat_tool(&f.d, "sessions", json!({}));
    assert!(error && text.contains("knows no folders"), "with no workspace known it asks for folders: {text}");
    let before = files(&f.system);
    let (text, error) = chat_tool(&f.d, "sessions", json!({"folders": [f.repo], "query": "PARSER"}));
    assert!(!error, "{text}");
    let found = lines_with(&text, CLAUDE_OLD);
    assert_eq!(found.len(), 1, "{text}");
    let repo = f.repo.display().to_string();
    for part in ["account system-claude", "Claude Code", &format!("folder {repo}"), "branch main", "Session 01", "first prompt: explain the parser", "2026-11-"] {
        assert!(found[0].contains(part), "{part:?} in {}", found[0]);
    }
    assert!(lines_with(&text, CLAUDE_NEW).is_empty() && lines_with(&text, CODEX).is_empty(), "only the session whose text has it: {text}");
    let (text, _) = chat_tool(&f.d, "sessions", json!({"folders": [f.repo], "query": "how many commits"}));
    assert_eq!(text.lines().filter(|l| l.starts_with("session ")).count(), 1, "{text}");
    assert!(lines_with(&text, CODEX)[0].contains("account system-codex · Codex"), "{text}");
    let (text, _) = chat_tool(&f.d, "sessions", json!({"folders": [f.repo], "query": "no session says this"}));
    assert!(text.starts_with("No Claude Code or Codex session in these folders has"), "{text}");
    // No query: every session in the folder, newest first; another folder's are not read.
    let (text, _) = chat_tool(&f.d, "sessions", json!({"folders": [f.repo]}));
    let ids: Vec<&str> = text.lines().filter_map(|l| l.strip_prefix("session ")).map(|l| l.split(' ').next().unwrap()).collect();
    assert_eq!(ids, [CLAUDE_NEW, CODEX, CLAUDE_OLD], "{text}");
    assert!(!text.contains("more not shown"));
    assert_eq!(files(&f.system), before, "reading wrote nothing in the account's folders");
    // At most 20 lines, and the rest counted.
    let projects = f.system.join(".claude/projects").join(claude_dir(&f.repo));
    for i in 0..21 {
        let id = format!("5b0c41a2-8f53-4d7e-9a61-0a1b2c3d5{i:03}");
        write(&projects.join(format!("{id}.jsonl")), &claude_session(&f.repo, &id, &format!("0{}", 1 + i % 9), &[&format!("older work {i}")]));
    }
    let (text, _) = chat_tool(&f.d, "sessions", json!({"folders": [f.repo]}));
    assert_eq!(text.lines().filter(|l| l.starts_with("session ")).count(), 20, "{text}");
    assert!(text.contains("4 more not shown"), "{text}");
    assert!(text.ends_with(&format!("Folders read: {repo}.")), "{text}");
    drop(f.dir);
}

#[test]
fn overseer_chat_opens_a_session_locally_with_no_turn_and_a_pr_style_review() {
    let f = fixture();
    let before = files(&f.system);
    let (text, error) = chat_tool(&f.d, "open_session", json!({"session": CLAUDE_OLD}));
    assert!(!error, "{text}");
    let repo = f.repo.display().to_string();
    assert!(text.contains(&format!("· Local · folder {repo} · branch main.")), "{text}");
    let run = text.split("as agent ").nth(1).unwrap().split(' ').next().unwrap().to_string();
    let r = f.d.run(&run);
    assert_eq!((r["status"].as_str(), r["native_id"].as_str(), r["profile_id"].as_str()), (Some("completed"), Some(CLAUDE_OLD), Some("system-claude")));
    // No harness turn: the run has no turns of its own and no harness was started.
    assert_eq!(f.d.call("run.turns", json!({"run_id": run})), json!([]));
    assert!(!f.dir.path().join("fixture-sessions/trace.jsonl").exists(), "Claude Code was not started");
    // Its Review works at once, including the PR-style comparison against main.
    let options = f.d.call("comparison.options", json!({"run_id": run}));
    let mb = options["options"].as_array().unwrap().iter().find(|o| o["mode"] == "branch_merge_base").expect("a merge-base option");
    assert_eq!((mb["available"].as_bool(), mb["label"].as_str()), (Some(true), Some("Merge-base with main (PR-style)")), "{options:#}");
    assert_eq!(options["workspace"]["path"], repo);
    // Now a workspace is known, its folder is read when no folders are named.
    let (text, _) = chat_tool(&f.d, "sessions", json!({"query": "flaky"}));
    assert_eq!(lines_with(&text, CLAUDE_NEW).len(), 1, "{text}");
    // Codex: the account is found from the id; still no turn.
    let (text, error) = chat_tool(&f.d, "open_session", json!({"session": CODEX, "account": "system-codex"}));
    assert!(!error, "{text}");
    let codex = text.split("as agent ").nth(1).unwrap().split(' ').next().unwrap().to_string();
    assert_eq!(f.d.run(&codex)["harness"], "codex-app");
    assert_eq!(f.d.call("run.turns", json!({"run_id": codex})), json!([]));
    assert!(!f.dir.path().join("codex-trace.jsonl").exists(), "Codex was not started");
    // Plain-word refusals.
    let (text, error) = chat_tool(&f.d, "open_session", json!({"session": CLAUDE_ELSEWHERE}));
    assert!(error && text.contains("is not in a Git repository"), "{text}");
    assert_eq!(files(&f.system), before, "opening wrote nothing in the account's folders");
    let gone = std::fs::canonicalize(f.dir.path()).unwrap().join("gone");
    std::fs::create_dir_all(&gone).unwrap();
    let gone_id = "5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e09";
    write(&f.system.join(".claude/projects").join(claude_dir(&gone)).join(format!("{gone_id}.jsonl")), &claude_session(&gone, gone_id, "15", &["in a folder since removed"]));
    std::fs::remove_dir(&gone).unwrap();
    let (text, error) = chat_tool(&f.d, "open_session", json!({"session": gone_id}));
    assert!(error && text.contains("is no longer there"), "{text}");
    let (text, error) = chat_tool(&f.d, "open_session", json!({"session": "5b0c41a2-0000-0000-0000-000000000000"}));
    assert!(error && text.contains("no Claude Code or Codex account has a session"), "{text}");
}

/// A project whose folder moved: its Local agent's Claude Code session stays with the old folder.
#[test]
fn a_local_agent_of_a_moved_project_continues_in_the_new_folder() {
    let f = fixture();
    let opened = f.d.call("harness.session.open", json!({"harness": "claude", "profile_id": "system-claude", "session_id": CLAUDE_OLD}));
    let run = opened["run"]["id"].as_str().unwrap().to_string();

    let live = f.repo.parent().unwrap().join("moved/repo");
    std::fs::create_dir_all(live.parent().unwrap()).unwrap();
    std::fs::rename(&f.repo, &live).unwrap();
    f.d.call("repo.add", json!({"path": live}));
    let token = f.d.call("overseer.token", json!({"run_id": "t-overseer", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    f.d.call("overseer.tool", json!({"token": token, "name": "projects", "arguments": {}}));

    // Claude Code would not find its session from the new folder: a new session gets the conversation.
    let done = f.say(&run, "and the tests?");
    assert_eq!(done["status"], "completed", "{done:#}");
    let fresh = trace(&f.dir.path().join("fixture-sessions/trace.jsonl")).pop().unwrap();
    let argv: Vec<&str> = fresh["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    assert!(!argv.contains(&"--resume"), "{argv:?}");
    let system = argv[argv.iter().position(|a| *a == "--append-system-prompt").unwrap() + 1];
    assert!(system.contains("project folder moved") && system.contains("You: explain the parser") && system.contains("Agent: Done: make it faster"), "{system}");
    assert_eq!(fresh["cwd"], live.display().to_string());

    // The next message resumes the new session as usual.
    let again = f.say(&run, "thanks");
    assert_eq!(again["status"], "completed", "{again:#}");
    let resumed = trace(&f.dir.path().join("fixture-sessions/trace.jsonl")).pop().unwrap();
    assert_eq!(resumed["resumed"], fresh["session"], "{resumed:#}");
}
