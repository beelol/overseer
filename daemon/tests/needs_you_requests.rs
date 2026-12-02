//! AC-337: every request a harness can wait on reaches Overseer and the owner. A real daemon
//! runs fixture harnesses (no paid turn) that wait on a prompt with no line end, on an idle
//! command (an editor, a pager), ask Claude Code or Codex requests Overseer cannot answer, and
//! have `opencode run` refuse a permission by itself. Each one shows as "Needs you" (or as a
//! declined request said in the agent's chat and the Overseer chat), with what to do, and the run
//! goes on afterwards; none hangs silently.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

fn wait<T>(what: &str, secs: u64, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn outputs(d: &Daemon, run: &str) -> Vec<Value> {
    d.events(run).into_iter().filter(|e| e["kind"] == "output").map(|e| e["payload"].clone()).collect()
}

fn overseer_cards(d: &Daemon, need: &str, run: &str) -> Vec<Value> {
    d.call("overseer.session", json!({}))["messages"].as_array().cloned().unwrap_or_default().into_iter()
        .filter(|m| m["card"]["need"] == need && m["card"]["agent"] == run).collect()
}

/// The surfaces all read the same run state: the grid tile, the phone's Needs you list, the menu
/// bar and the agent's chat header show "Needs you" for `waiting_for_user`.
fn assert_needs_you(d: &Daemon, run: &str, cause: &str) -> Value {
    let r = d.run(run);
    assert_eq!(r["status"], "waiting_for_user", "{r}");
    let att = r["attention"].clone();
    assert_eq!(att["kind"], "blocked", "{att}");
    assert_eq!(att["cause"], cause, "{att}");
    assert!(att["why"].as_str().is_some_and(|w| !w.is_empty()) && att["next"].as_str().is_some_and(|n| !n.is_empty()), "{att}");
    // The agent's chat and Audit: a system line that says why and what to do.
    assert!(outputs(d, run).iter().any(|o| o["role"] == "system" && o["blocked"] == att["request_id"]
        && o["text"].as_str().unwrap_or("").starts_with("Needs you:")), "{:?}", outputs(d, run));
    // The status event Audit, the grid and the phone follow (and Mac/phone notifications).
    assert!(d.events(run).iter().any(|e| e["kind"] == "status" && e["payload"]["status"] == "waiting_for_user" && e["payload"]["need"] == "blocked"));
    // Overseer's chat: by the one bubbling rule (bubbling.rs) a block reaches it
    // like a question, for a task Overseer started or one the owner asked about. These tasks are the
    // owner's own, so it stays in the agent's chat (overseer_relays_a_block_of_its_own_task covers the other side).
    std::thread::sleep(std::time::Duration::from_millis(500));
    assert!(overseer_cards(d, "blocked", run).is_empty(), "{:?}", overseer_cards(d, "blocked", run));
    att
}

fn generic(d: &Daemon, repo: &std::path::Path, script: &str, title: &str) -> String {
    run_id(&d.call("task.create", json!({"repo": repo, "harness": "generic", "program": "/bin/sh", "args": ["-c", script], "prompt": "", "title": title})))
}

/// The other side of the one bubbling rule: a task Overseer started that blocks is said in
/// Overseer's chat once, by itself, with why.
#[test]
fn overseer_relays_a_block_of_its_own_task() {
    let d = Daemon::start(&[("OVERSEER_STALL_MS", "1200")]);
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    // Its prompt (Overseer's mark first) arrives on stdin and is read away; then it waits on a prompt.
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "generic", "program": "/bin/sh",
        "args": ["-c", "read prompt; printf 'Continue? [y/N] '; read answer; echo \"answered $answer\""], "prompt": "From Overseer: check it", "title": "Overseer's own"})));
    wait("Needs you", 20, || (d.run(&run)["status"] == "waiting_for_user").then_some(()));
    let why = d.run(&run)["attention"]["why"].as_str().unwrap_or("").to_string();
    let told = wait("the Overseer chat to say it", 10, || { let c = overseer_cards(&d, "blocked", &run); (!c.is_empty()).then_some(c) });
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0]["text"].as_str().unwrap().contains(&why), "{told:?}");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "y"}));
    d.wait_done(&run, 20);
}

#[test]
fn a_prompt_with_no_line_end_needs_you_and_your_reply_goes_on() {
    let d = Daemon::start(&[("OVERSEER_STALL_MS", "1200")]);
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let run = generic(&d, &repo, "printf 'Continue? [y/N] '; read answer; echo \"answered $answer\"; sleep 0.3", "Prompt");
    wait("Needs you", 20, || (d.run(&run)["status"] == "waiting_for_user").then_some(()));
    let att = assert_needs_you(&d, &run, "prompt");
    assert_eq!(att["tool"], "Continue? [y/N]");
    assert!(att["next"].as_str().unwrap().contains("Reply in its chat"), "{att}");
    // Answered from Overseer: the reply goes to its input, and it goes on.
    d.call("run.follow_up", json!({"run_id": run, "prompt": "y"}));
    let done = d.wait_done(&run, 20);
    assert_eq!(done["status"], "completed", "{done}");
    assert!(outputs(&d, &run).iter().any(|o| o["text"].as_str().is_some_and(|t| t.contains("answered y"))), "{:?}", outputs(&d, &run));
    assert!(d.run(&run)["attention"].is_null(), "the item went away");
}

#[test]
fn an_idle_command_needs_you_and_stop_what_it_waits_on_lets_it_go_on() {
    let d = Daemon::start(&[("OVERSEER_STALL_MS", "1200")]);
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    // An editor waiting for someone to type (`vi` without a terminal reads its input forever);
    // `sleep` stands in for it so the test needs no editor, named as Git names its editor.
    let editor = root.path().join("vim");
    std::fs::write(&editor, "#!/bin/sh\nexec sleep 600\n").unwrap();
    std::process::Command::new("chmod").arg("+x").arg(&editor).status().unwrap();
    let script = format!("echo writing; {} .git/COMMIT_EDITMSG; echo \"editor ended $?\"", editor.display());
    let run = generic(&d, &repo, &script, "Commit");
    wait("Needs you", 20, || (d.run(&run)["status"] == "waiting_for_user").then_some(()));
    let att = assert_needs_you(&d, &run, "command");
    assert!(att["tool"].as_str().unwrap().contains("sleep 600"), "{att}");
    assert!(att["next"].as_str().unwrap().contains("stop what it waits on"), "{att}");
    assert!(!att["pids"].as_array().unwrap().is_empty(), "{att}");
    // A busy command is never mistaken for one that waits (checked in the unit tests); a release
    // of another run's process is refused.
    assert!(d.try_call("run.release", json!({"run_id": "nope"})).is_err());
    // Answered from the Overseer chat, in the owner's words.
    let reply = d.call("overseer.send", json!({"text": "Stop what it waits on", "surface": "vscode"}));
    assert!(reply["reply"].as_str().unwrap_or("").starts_with("Ended `"), "{reply}");
    let done = d.wait_done(&run, 20);
    assert_eq!(done["status"], "completed", "{done}");
    assert!(outputs(&d, &run).iter().any(|o| o["text"].as_str().is_some_and(|t| t.starts_with("editor ended"))));
    assert!(d.run(&run)["attention"].is_null());
}

#[test]
fn a_command_that_keeps_working_never_needs_you() {
    let d = Daemon::start(&[("OVERSEER_STALL_MS", "800")]);
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    // Quiet output, but the command uses the CPU the whole time (a build, a test run).
    let run = generic(&d, &repo, "i=0; while [ $i -lt 400000 ]; do i=$((i+1)); done; echo built", "Build");
    let done = d.wait_done(&run, 60);
    assert_eq!(done["status"], "completed", "{done}");
    assert!(!d.events(&run).iter().any(|e| e["kind"] == "status" && e["payload"]["need"] == "blocked"), "a busy command waited on nobody");
}

struct Claude {
    d: Daemon,
    repo: std::path::PathBuf,
    root: tempfile::TempDir,
}

fn claude(version: &str) -> Claude {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let mode = root.path().join("mode");
    std::fs::write(&mode, "native-pending").unwrap();
    std::fs::create_dir_all(root.path().join("stdin")).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_MODE_FILE", &mode.display().to_string()),
        ("CLAUDE_FIXTURE_VERSION", version),
        ("FIXTURE_NATIVE_REQUESTS_FILE", &root.path().join("script.json").display().to_string()),
        ("FIXTURE_STDIN_LOG_DIR", &root.path().join("stdin").display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_STDIN_LOG_DIR"),
    ]);
    Claude { d, repo, root }
}

impl Claude {
    fn start(&self, steps: Vec<Value>) -> String {
        std::fs::write(self.root.path().join("script.json"), json!({"steps": steps}).to_string()).unwrap();
        run_id(&self.d.call("task.create", json!({"repo": self.repo, "harness": "claude", "prompt": "work", "title": "Native"})))
    }
    fn marked(&self, run: &str, prefix: &str) -> String {
        wait(prefix, 30, || outputs(&self.d, run).iter().filter_map(|o| o["text"].as_str()).find(|t| t.starts_with(prefix)).map(str::to_string))
    }
}

fn ask(id: &str, request: Value) -> Vec<Value> {
    vec![
        json!({"emit": {"type": "control_request", "request_id": id, "request": request}}),
        json!({"await_reply": id, "await_ms": 20000, "mark_answers": format!("REPLY-{id}:")}),
        json!({"mark": format!("WENT-ON-{id}")}),
    ]
}

/// A newer Claude Code than Overseer has checked: its permission, its question and its plan
/// approval each get an error reply at once (never consent), so the agent goes on, and the owner
/// is told in the agent's chat and the Overseer chat what was asked and what to do.
#[test]
fn claude_requests_overseer_cannot_answer_are_declined_and_said() {
    let lab = claude("2.1.999");
    let mut steps = ask("req-bash", json!({"subtype": "can_use_tool", "tool_name": "Bash", "input": {"command": "git push"}, "tool_use_id": "toolu-1"}));
    steps.extend(ask("req-question", json!({"subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": {"questions": [{"question": "Which?", "header": "Pick", "multiSelect": false, "options": [{"label": "A", "description": "a"}, {"label": "B", "description": "b"}]}]}, "tool_use_id": "toolu-2"})));
    steps.extend(ask("req-plan", json!({"subtype": "can_use_tool", "tool_name": "ExitPlanMode", "input": {"plan": "1. do it"}, "tool_use_id": "toolu-3"})));
    steps.extend(ask("req-hook", json!({"subtype": "hook_callback", "callback_id": "h1", "input": {}})));
    let run = lab.start(steps);
    lab.marked(&run, "WENT-ON-req-hook");
    for id in ["req-bash", "req-question", "req-plan", "req-hook"] {
        lab.marked(&run, &format!("WENT-ON-{id}"));
    }
    let declined: Vec<Value> = outputs(&lab.d, &run).into_iter().filter(|o| o["declined_request"].is_string()).collect();
    assert_eq!(declined.len(), 4, "{declined:?}");
    let texts: Vec<&str> = declined.iter().filter_map(|o| o["text"].as_str()).collect();
    assert!(texts[0].contains("asked for permission to use Bash") && texts[0].contains("2.1.999") && texts[0].contains("goes on without it"), "{texts:?}");
    assert!(texts[1].contains("asked you a question"), "{texts:?}");
    assert!(texts[2].contains("asked you to approve its plan"), "{texts:?}");
    assert!(declined[3]["owner_facing"] == false, "a host callback is not the owner's to answer: {declined:?}");
    // Never left waiting, never "Needs you" for something already declined.
    assert_ne!(lab.d.run(&run)["status"], "waiting_for_user");
    // Said once each in the Overseer chat (the three meant for the owner).
    let told = wait("the Overseer chat to say them", 10, || { let c = overseer_cards(&lab.d, "declined", &run); (c.len() >= 3).then_some(c) });
    assert_eq!(told.len(), 3, "{told:?}");
    assert!(told.iter().any(|m| m["text"].as_str().unwrap().contains("permission to use Bash")));
    lab.d.call("run.interrupt", json!({"run_id": run}));
    lab.d.wait_done(&run, 20);
}

/// A qualified Claude Code asking a request kind Overseer does not know yet (a future elicitation
/// mode): the non-actionable card stays in its chat, no fabricated answer is sent (Claude Code's
/// own deadline settles it), and the owner is told so in the agent's chat and the Overseer chat.
#[test]
fn an_unknown_request_kind_is_said_and_left_to_its_native_deadline() {
    let lab = claude("2.1.311");
    let steps = vec![
        json!({"emit": {"type": "control_request", "request_id": "req-future", "request": {"subtype": "elicitation", "mcp_server_name": "github", "message": "Sign in", "mode": "future-mode"}}}),
        json!({"mark": "ASKED"}),
    ];
    let run = lab.start(steps);
    lab.marked(&run, "ASKED");
    let declined = wait("the request to be said", 10, || {
        let d: Vec<Value> = outputs(&lab.d, &run).into_iter().filter(|o| o["declined_request"].is_string()).collect();
        (!d.is_empty()).then_some(d)
    });
    assert_eq!(declined.len(), 1, "{declined:?}");
    let text = declined[0]["text"].as_str().unwrap();
    assert!(text.contains("for input for its github tools") && text.contains("gives up on it by itself"), "{declined:?}");
    let requests = lab.d.call("run.requests", json!({"run_id": run}))["requests"].as_array().cloned().unwrap_or_default();
    assert!(requests.iter().any(|r| r["family"] == "unsupported"), "{requests:?}");
    wait("the Overseer chat to say it", 10, || (!overseer_cards(&lab.d, "declined", &run).is_empty()).then_some(()));
    lab.d.call("run.interrupt", json!({"run_id": run}));
    lab.d.wait_done(&run, 20);
}

/// A newer Codex app server than Overseer has checked (the ChatGPT app's bundled 0.171): its command approval and its question are answered with an error at once, as
/// before, and are now said to the owner instead of passing unseen.
#[test]
fn codex_requests_overseer_cannot_answer_are_declined_and_said() {
    let scratch = tmp();
    let repo = repo(&scratch.path().join("repo"));
    let script = scratch.path().join("script.json");
    let thread = json!("$THREAD");
    let turn = json!("$TURN");
    std::fs::write(&script, json!({"steps": [
        {"emit": {"id": 41, "method": "item/commandExecution/requestApproval", "params": {"threadId": thread, "turnId": turn, "itemId": "i1", "command": "git push"}}},
        {"emit": {"id": 42, "method": "item/tool/requestUserInput", "params": {"threadId": thread, "turnId": turn, "itemId": "i2", "questions": []}}},
        {"mark": "ASKED"},
    ]}).to_string()).unwrap();
    let version = scratch.path().join("version");
    std::fs::write(&version, "codex-cli 0.171.0-alpha.13.2").unwrap();
    let codex = repo_root().join("fixtures/fake-harness/codex-app-fixture.js").display().to_string();
    let d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", &codex), ("FIXTURE_MODE", "native-pending"),
        ("FIXTURE_NATIVE_REQUESTS_FILE", &script.display().to_string()), ("FIXTURE_VERSION_FILE", &version.display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_VERSION_FILE"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
    ]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "codex-app", "prompt": "push", "title": "Codex", "approval_policy": "untrusted"})));
    let declined = wait("both declined requests to be said", 30, || {
        let found: Vec<Value> = outputs(&d, &run).into_iter().filter(|o| o["declined_request"].is_string()).collect();
        (found.len() >= 2).then_some(found)
    });
    let texts: Vec<&str> = declined.iter().filter_map(|o| o["text"].as_str()).collect();
    assert!(texts[0].contains("Codex asked for permission to run a command") && texts[0].contains("newer than the ones Overseer has checked"), "{texts:?}");
    assert!(texts[1].contains("Codex asked you a question"), "{texts:?}");
    assert_ne!(d.run(&run)["status"], "waiting_for_user");
    wait("the Overseer chat to say them", 10, || (overseer_cards(&d, "declined", &run).len() >= 2).then_some(()));
    d.call("run.interrupt", json!({"run_id": run}));
    d.wait_done(&run, 20);
}

/// `opencode run` cannot ask: it refuses a permission by itself, and Overseer says so; it is never
/// offered OpenCode's question tool, which it would wait on forever.
#[test]
fn opencode_run_refusals_are_said_and_its_question_tool_is_off() {
    let fixture = repo_root().join("fixtures/fake-harness/opencode-run-requests.mjs").display().to_string();
    let d = Daemon::start(&[("OVERSEER_OPENCODE_PATH", &fixture), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "opencode", "profile_id": "system-opencode", "prompt": "push it", "title": "Push"})));
    let done = d.wait_done(&run, 30);
    assert_eq!(done["status"], "completed", "{done}");
    let out = outputs(&d, &run);
    assert!(out.iter().any(|o| o["text"] == "question rule: deny"), "{out:?}");
    let declined: Vec<&Value> = out.iter().filter(|o| o["declined_request"].is_string()).collect();
    assert_eq!(declined.len(), 1, "{out:?}");
    assert!(declined[0]["text"].as_str().unwrap().contains("permission to use bash for git push origin main"), "{declined:?}");
    wait("the Overseer chat to say it", 10, || (!overseer_cards(&d, "declined", &run).is_empty()).then_some(()));
}
