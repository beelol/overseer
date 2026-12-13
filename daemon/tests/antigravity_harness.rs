//! The `antigravity` harness (docs/overseer-rfc.md, AC-352 to AC-375) against the real daemon and
//! the real bridge (`overseerd antigravity-bridge`). `agy acp` here is
//! fixtures/transcripts/antigravity-acp/replay.js, which answers with what agy 1.5.21 answered in
//! recorded sessions; no Google account is used and no paid turn is made. The account check's
//! no-turn session is answered from the same recordings.

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The prompts of the recorded sessions, word for word.
const ASK_EDIT: &str = "Append a line 'two' to a.txt using your file editing tool. Nothing else.";
const MISSING: &str = "Read missing.txt with your file reading tool (it does not exist), then say only: checked.";
const STEPS: &str = "Do these in order, briefly. 1) Write a three-step plan with your planning or task-list tool. 2) Say in one sentence what the attached image shows. 3) Read README.md. 4) Search this folder for the word hello. 5) Read missing.txt (it does not exist). 6) Append a line 'two' to a.txt. 7) Run the shell command: ls. Then stop.";
const CREATE_B: &str = "Create b.txt containing the single letter b. Nothing else.";
const SLEEP: &str = "Run the shell command: sleep 20 && echo done";
const SUBAGENT: &str = "Start a subagent that reads README.md. Wait for its result, then tell me README's first line.";
const PLAN: &str = "Plan adding a file c.txt containing the letter c. Do not do it, just plan in three short steps.";
const PROBE: &str = "Call the ping tool of the probe MCP server with text hi, and tell me its answer.";

struct A {
    d: Daemon,
    r: tempfile::TempDir,
    repo: PathBuf,
}

fn antigravity() -> A {
    antigravity_with(&[])
}

fn antigravity_with(env: &[(&str, &str)]) -> A {
    let r = tmp();
    let fixtures = repo_root().join("fixtures/transcripts");
    let (agy, at) = (r.path().join("agy"), r.path().display().to_string());
    std::fs::write(&agy, format!(r##"#!/bin/sh
f="{f}"
case "$1" in
  --version) echo 1.5.21; exit 0 ;;
esac
if [ -e "{at}/signed-out" ]; then export AGY_REPLAY_SIGNED_OUT=1; fi
if [ -e "{at}/mode-change" ]; then export AGY_REPLAY_MODE_CHANGE="$(cat "{at}/mode-change")"; fi
if [ -e "{at}/effort-change" ]; then export AGY_REPLAY_EFFORT_CHANGE="$(cat "{at}/effort-change")"; fi
AGY_REPLAY_LOG="{at}/received" exec node "$f/antigravity-acp/replay.js" "$@"
"##, f = fixtures.display())).unwrap();
    std::fs::set_permissions(&agy, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let mut all = vec![("OVERSEER_ANTIGRAVITY_PATH", agy.to_str().unwrap())];
    all.extend_from_slice(env);
    let d = Daemon::start(&all);
    let repo = repo(&r.path().join("repo"));
    A { d, r, repo }
}

impl A {
    fn start(&self, prompt: &str, mode: &str, extra: Value) -> String {
        let mut p = json!({"repo": self.repo, "harness": "antigravity", "profile_id": "system-antigravity", "prompt": prompt, "title": "t", "permission_mode": mode});
        for (k, v) in extra.as_object().into_iter().flatten() {
            p[k] = v.clone();
        }
        let created = self.d.call("task.create", p);
        assert_eq!(created["launch_error"], Value::Null, "{created}");
        run_id(&created)
    }

    fn asked(&self, run: &str) -> Value {
        let r = self.d.wait_status(run, |s| s != "starting" && s != "running" && s != "queued", 30);
        assert_eq!(r["status"], "waiting_for_user", "{}", r["exit_reason"]);
        r["attention"].clone()
    }

    fn answer(&self, run: &str, request: &Value, allow: bool) {
        self.d.call("run.permission", json!({"run_id": run, "request_id": request["request_id"], "allow": allow, "always": false}));
    }

    fn kinds(&self, run: &str, kind: &str) -> Vec<Value> {
        self.d.events(run).into_iter().filter(|e| e["kind"] == kind).map(|e| e["payload"].clone()).collect()
    }

    /// The Overseer mode the agent is shown in.
    fn mode(&self, run: &str) -> String {
        let state = self.d.call("state", json!({}));
        let r = state["runs"].as_array().unwrap().iter().find(|r| r["id"] == run).cloned().unwrap();
        r["permission_mode"]["mode"].as_str().unwrap_or_default().to_string()
    }

    fn replies(&self, run: &str) -> Vec<String> {
        self.kinds(run, "output").iter().filter(|p| p["role"] == "assistant").map(|p| p["text"].as_str().unwrap().to_string()).collect()
    }

    /// Every message the replayed agy received, and each process's home folder and arguments.
    fn received(&self) -> Vec<Value> {
        std::fs::read_to_string(self.r.path().join("received")).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    fn sent(&self, method: &str) -> Vec<Value> {
        self.received().into_iter().filter(|m| m["method"] == method).map(|m| m["params"].clone()).collect()
    }

    fn follow_up(&self, run: &str, prompt: &str, replies: usize) {
        self.d.call("run.follow_up", json!({"run_id": run, "prompt": prompt}));
        let until = Instant::now() + Duration::from_secs(30);
        while self.replies(run).len() < replies && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

#[test]
fn the_account_shows_agys_own_sign_in() {
    let a = antigravity();
    let status = || a.d.call("profile.status", json!({"id": "system-antigravity"}));
    assert_eq!(status()["logged_in"], true);

    // The same no-turn session gives agy's models, thought levels and plan (AC-361, AC-362, AC-365).
    let catalog = a.d.call("antigravity.catalog", json!({"profile_id": "system-antigravity"}))["catalog"].clone();
    assert_eq!(catalog["models"], json!([{"id": "gemini-4-hydrogen", "name": "Gemini 4 Hydrogen"}]), "{catalog}");
    let efforts: Vec<&str> = catalog["efforts"].as_array().unwrap().iter().map(|e| e["id"].as_str().unwrap()).collect();
    assert_eq!(efforts, ["low", "medium", "high", "xhigh"]);
    assert_eq!(catalog["tier"], "Antigravity Starter Quota");
    let opened: Vec<Value> = a.received().into_iter().filter(|m| m["method"] == "session/new" || m["method"] == "session/prompt").collect();
    assert!(opened.iter().all(|m| m["method"] == "session/new"), "no turn: {opened:?}");

    std::fs::write(a.r.path().join("signed-out"), "").unwrap();
    assert_eq!(status()["logged_in"], false);
    let login = a.d.call("profile.login_command", json!({"id": "system-antigravity"}));
    assert_eq!(login["args"], json!(["acp", "--login"]));
}

#[test]
fn ask_first_waits_for_the_owner_before_an_edit_and_a_follow_up_resumes_the_conversation() {
    let a = antigravity();
    let run = a.start(ASK_EDIT, "manual", json!({}));

    // agy asks before its edit, with the file and the change.
    let ask = a.asked(&run);
    assert_eq!((ask["kind"].as_str(), ask["tool"].as_str()), (Some("permission"), Some("edit_file")), "{ask}");
    assert!(ask["input"]["Path"].as_str().unwrap().ends_with("/a.txt"), "agy's own input: {ask}");
    assert!(ask["input"]["path"].as_str().unwrap().ends_with("/a.txt"), "{ask}");
    assert_eq!(ask["input"]["diff"], "-one\n+one\n+two\n");
    a.answer(&run, &ask, true);
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");

    let received = a.received();
    let homes: Vec<&Value> = received.iter().filter(|m| m.get("argv").is_some()).collect();
    assert_eq!(homes[0]["argv"], json!(["acp"]), "agy runs over its protocol, nothing else on its command line");
    assert!(!received.iter().any(|m| m.to_string().contains("dangerously")));
    assert_eq!(a.sent("session/set_mode")[0]["modeId"], "default");
    let answer = received.iter().find(|m| m["result"]["outcome"].is_object()).unwrap();
    assert_eq!(answer["result"]["outcome"], json!({"outcome": "selected", "optionId": "allow"}), "agy's own option id for Allow");

    // What the turn shows: the reply once, the step with its input, the edited file, tokens and context.
    let reply = a.replies(&run).concat();
    assert!(reply.starts_with("Appended `two` to [a.txt](file://") && reply.ends_with("/a.txt)."), "{reply}");
    let tools = a.kinds(&run, "tool");
    assert!(tools.iter().any(|t| t["name"] == "edit_file"), "{tools:?}");
    let files = a.kinds(&run, "file_activity");
    assert!(files.iter().any(|f| f.to_string().contains("a.txt")), "{files:?}");
    let usage = a.kinds(&run, "usage");
    assert_eq!((usage[0]["tokens"]["input"].as_i64(), usage[0]["tokens"]["total"].as_i64()), (Some(29078), Some(74582)), "{usage:?}");
    let context = a.kinds(&run, "context");
    assert!(context.iter().any(|c| c.to_string().contains("1048576")), "{context:?}");

    // The follow-up resumes the same conversation; nothing earlier is shown again.
    a.follow_up(&run, MISSING, 2);
    assert_eq!(a.replies(&run).len(), 2, "{:?}", a.replies(&run));
    assert_eq!(a.replies(&run)[1], "checked.");
    let resumed = a.sent("session/resume");
    assert_eq!(resumed.len(), 1);
    assert_eq!(resumed[0]["sessionId"].as_str(), a.d.run(&run)["native_id"].as_str());
    let failed: Vec<Value> = a.kinds(&run, "tool_result").into_iter().filter(|t| t["status"] == "failed").collect();
    assert_eq!(failed.len(), 1, "the missing file is a failed step");
    assert_eq!(failed[0]["output"], "file does not exist");
}

#[test]
fn a_picture_goes_with_the_prompt_and_a_denied_command_ends_the_turn_as_agy_did() {
    let a = antigravity();
    use base64::Engine;
    let png = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nfixture");
    let run = a.start(STEPS, "manual", json!({"images": [{"mime": "image/png", "data": png}], "effort": "low"}));
    let ask = a.asked(&run);
    assert_eq!((ask["tool"].as_str(), ask["input"]["CommandLine"].as_str()), (Some("run_command"), Some("grep -rn \"hello\" .")), "{ask}");
    a.answer(&run, &ask, false);
    a.d.wait_done(&run, 30);

    let prompt = &a.sent("session/prompt")[0]["prompt"];
    assert_eq!(prompt[0]["text"], STEPS);
    assert_eq!((prompt[1]["type"].as_str(), prompt[1]["mimeType"].as_str(), prompt[1]["data"].as_str()), (Some("image"), Some("image/png"), Some(png.as_str())));
    let effort = a.sent("session/set_config_option");
    assert_eq!((effort[0]["configId"].as_str(), effort[0]["value"].as_str()), (Some("thought_level"), Some("low")), "effort is agy's thought level");

    // The plan is agy's typed steps tool; the denied command a failed step.
    let tools = a.kinds(&run, "tool");
    let plan = tools.iter().find(|t| t["name"] == "update_steps").expect("the plan step");
    assert!(plan["summary"].as_str().unwrap().contains("Inspect image and read README.md"), "{plan}");
    let details = a.kinds(&run, "tool_result");
    assert!(details.iter().any(|d| d["status"] == "failed"), "{details:?}");
    assert!(a.replies(&run).concat().contains("solid blue square"));
    let commands = a.kinds(&run, "harness_commands");
    assert_eq!(commands[0]["slash_commands"], json!(["goal", "compact", "schedule", "browser", "plan", "grill-me", "learn"]), "agy's own commands");
}

#[test]
fn accept_edits_runs_without_asking_for_edits_and_stop_cancels_the_turn() {
    let a = antigravity();
    let run = a.start(CREATE_B, "acceptEdits", json!({}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(a.sent("session/set_mode")[0]["modeId"], "accept-edits");
    assert!(a.kinds(&run, "file_activity").iter().any(|f| f.to_string().contains("b.txt")));

    // A command asks first; Stop cancels the turn.
    let run = a.start(SLEEP, "manual", json!({}));
    let ask = a.asked(&run);
    assert_eq!(ask["tool"], "run_command", "{ask}");
    assert!(ask["input"]["CommandLine"].as_str().unwrap().starts_with("sleep 20"), "{ask}");
    a.d.call("run.interrupt", json!({"run_id": run}));
    let ended = a.d.wait_done(&run, 30);
    assert_ne!(ended["status"], "completed", "{ended}");
    assert!(a.received().iter().any(|m| m["method"] == "session/cancel"), "Stop is agy's own cancel");
    assert!(a.received().iter().any(|m| m["result"]["outcome"] == json!({"outcome": "cancelled"})), "the open request is answered first");
}

#[test]
fn commands_a_delegated_subagent_a_plan_and_another_tool_show_as_agy_reported_them() {
    let a = antigravity();
    // Auto is agy's own Auto, which this session offers.
    let run = a.start(SUBAGENT, "auto", json!({}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(a.sent("session/set_mode")[0]["modeId"], "auto");
    let tools = a.kinds(&run, "tool");
    let sub = tools.iter().find(|t| t["name"] == "invoke_subagent").expect("the subagent step");
    assert!(sub["summary"].as_str().unwrap().contains("README Reader"), "{sub}");
    assert!(a.replies(&run).concat().ends_with("`# Demo`"));

    let run = a.start(PLAN, "plan", json!({}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(a.sent("session/set_mode").last().unwrap()["modeId"], "plan");
    let plan = a.kinds(&run, "tool").into_iter().find(|t| t["name"] == "write_file").expect("the plan agy wrote");
    assert!(plan["summary"].as_str().unwrap().contains("UserFacing"), "{plan}");
    assert!(a.kinds(&run, "file_activity").iter().all(|f| !f.to_string().contains("implementation_plan.md")), "agy's own notes are not the worktree's files");

    // A tool of another MCP server asks first, and its answer shows.
    let run = a.start(PROBE, "manual", json!({}));
    let ask = a.asked(&run);
    a.answer(&run, &ask, true);
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert!(a.kinds(&run, "tool_result").iter().any(|t| t["output"] == "pong hi"));
}

#[test]
fn a_signed_out_account_says_so_with_overseers_own_steps() {
    let a = antigravity();
    let add = a.d.call("account.create", json!({"provider": "antigravity", "name": "Out"}));
    let id = add["account"]["id"].as_str().unwrap().to_string();
    // No other account may take the turn, so the run ends asking for a sign-in.
    a.d.call("account.set_enabled", json!({"id": "system-antigravity", "enabled": false}));
    let folder = PathBuf::from(a.d.call("profile.login_command", json!({"id": id}))["env"]["HOME"].as_str().unwrap());
    std::fs::write(folder.join("signed-out"), "").unwrap();
    let created = a.d.call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": id, "prompt": "hi", "title": "t"}));
    let run = run_id(&created);
    let ended = a.d.wait_done(&run, 30);
    assert_eq!(ended["status"], "failed", "{ended}");
    let all = serde_json::to_string(&a.d.events(&run)).unwrap();
    assert!(all.contains("Antigravity is not signed in for this account"), "{all}");
    assert!(!all.to_lowercase().contains("verify"), "{all}");
    let homes: Vec<Value> = a.received().into_iter().filter(|m| m.get("home").is_some()).collect();
    assert_eq!(homes[0]["home"].as_str(), folder.to_str(), "agy ran with that account's own folder");
}

#[test]
fn bypass_and_protocol_arguments_never_reach_agy() {
    let a = antigravity();
    for arg in ["--dangerously-skip-permissions", "--mode=auto", "acp"] {
        let tried = a.d.try_call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": "system-antigravity",
            "prompt": "hi", "title": "t", "extra_args": [arg]}));
        let refused = match tried {
            Err(e) => e.contains("not allowed"),
            Ok(created) => created["launch_error"].as_str().is_some_and(|e| e.contains("not allowed")),
        };
        assert!(refused, "{arg}");
    }
    assert!(a.received().is_empty(), "agy never started");
}

/// AC-368: the owner turns an Antigravity agent's account off, and its next message goes to the
/// other Antigravity account. A conversation belongs to the account that made it, so that account
/// starts its own session with Overseer's briefing, and the chat shows the switch. Retry then sends
/// that account's failed turn once more, on the same session.
#[test]
fn a_move_to_another_account_starts_there_with_the_briefing_and_retry_resends_the_turn() {
    let a = antigravity();
    let work = a.d.call("account.create", json!({"provider": "antigravity", "name": "Work"}))["account"]["id"].as_str().unwrap().to_string();
    let home = a.d.call("profile.login_command", json!({"id": work}))["env"]["HOME"].as_str().unwrap().to_string();
    let run = a.start(CREATE_B, "acceptEdits", json!({}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");

    a.d.call("account.set_enabled", json!({"id": "system-antigravity", "enabled": false}));
    a.d.call("run.follow_up", json!({"run_id": run, "prompt": MISSING}));
    let task = a.d.run(&run)["task_id"].clone();
    let until = Instant::now() + Duration::from_secs(30);
    let next = loop {
        let runs: Vec<Value> = a.d.runs().into_iter().filter(|r| r["task_id"] == task).collect();
        if let Some(r) = runs.iter().find(|r| r["profile_id"] == work.as_str()) {
            break r["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < until, "the task did not move: {runs:?}");
        std::thread::sleep(Duration::from_millis(100));
    };
    let switch = a.d.events(&next).into_iter().chain(a.d.events(&run)).find(|e| e["kind"] == "account_switch").expect("the chat shows the switch");
    assert_eq!(switch["payload"]["to"]["profile_id"], work.as_str(), "{switch}");

    // The new account's agy starts a session of its own, with the briefing and the new message.
    let ended = a.d.wait_done(&next, 30);
    let processes: Vec<Value> = a.received().into_iter().filter(|m| m.get("home").is_some()).collect();
    assert_eq!(processes.last().unwrap()["home"].as_str(), Some(home.as_str()), "{processes:?}");
    let prompts = a.sent("session/prompt");
    let briefing = prompts.last().unwrap()["prompt"][0]["text"].as_str().unwrap().to_string();
    assert!(briefing.contains(&format!("Task: {CREATE_B}")) && briefing.contains("Created [b.txt]"), "the briefing carries the conversation so far: {briefing}");
    assert!(a.sent("session/resume").is_empty(), "the old account's session is not resumed on the new one");

    // The recordings hold no answer to that briefing, so its turn failed; Retry sends it once more,
    // on the session the new account started.
    assert_eq!(ended["status"], "failed", "{ended}");
    a.d.call("run.retry_turn", json!({"run_id": next}));
    a.d.wait_done(&next, 30);
    assert_eq!(a.kinds(&next, "turn_retry").len(), 1);
    let again = a.sent("session/prompt");
    let texts: Vec<&str> = again[prompts.len()..].iter().map(|p| p["prompt"][0]["text"].as_str().unwrap()).collect();
    assert_eq!(texts.iter().filter(|t| **t == briefing).count(), 1, "the same turn, once more: {texts:?}");
    assert_eq!(a.sent("session/resume").last().unwrap()["sessionId"], a.d.run(&next)["native_id"], "on the same session");
}

/// agy's typed sign-out (-32000) in the middle of a task: with Continuity on, Overseer sends the
/// turn to the other signed-in Antigravity account, with the switch card, as it does for Claude Code
/// and Codex.
#[test]
fn a_typed_sign_out_moves_the_turn_to_the_other_signed_in_account() {
    let a = antigravity();
    a.d.call("settings.set", json!({"values": {"enabled": true}}));
    let work = a.d.call("account.create", json!({"provider": "antigravity", "name": "Work"}))["account"]["id"].as_str().unwrap().to_string();
    let home = PathBuf::from(a.d.call("profile.login_command", json!({"id": work}))["env"]["HOME"].as_str().unwrap());
    let created = a.d.call("task.create", json!({"repo": a.repo, "harness": "antigravity", "profile_id": work, "prompt": CREATE_B, "title": "t", "permission_mode": "acceptEdits"}));
    let run = run_id(&created);
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");

    std::fs::write(home.join("signed-out"), "").unwrap();
    a.d.call("run.follow_up", json!({"run_id": run, "prompt": MISSING}));
    let task = a.d.run(&run)["task_id"].clone();
    let until = Instant::now() + Duration::from_secs(30);
    let switch = loop {
        let runs: Vec<String> = a.d.runs().into_iter().filter(|r| r["task_id"] == task).map(|r| r["id"].as_str().unwrap().to_string()).collect();
        if let Some(e) = runs.iter().flat_map(|r| a.d.events(r)).find(|e| e["kind"] == "account_switch") {
            break e;
        }
        assert!(Instant::now() < until, "no move: {:?}", a.d.events(&run).iter().map(|e| e["kind"].clone()).collect::<Vec<_>>());
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!((&switch["payload"]["reason"], &switch["payload"]["to"]["profile_id"]), (&json!("signed_out"), &json!("system-antigravity")), "{switch}");
}

/// An agent's channel back to Overseer reaches agy as Overseer's own MCP server on each session,
/// with the run's token in the server's environment only; another server's tool still asks (AC-372).
#[test]
fn an_agents_channel_reaches_agy_as_overseers_own_mcp_server() {
    let a = antigravity();
    let run = a.start(ASK_EDIT, "manual", json!({}));
    let ask = a.asked(&run);
    a.answer(&run, &ask, true);
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(a.sent("session/new")[0]["mcpServers"], json!([]), "no channel, no server");

    a.d.call("agent.channel", json!({"run_id": run, "briefing": false, "channel": true}));
    a.follow_up(&run, MISSING, 2);
    assert_eq!(a.replies(&run).last().map(String::as_str), Some("checked."), "{:?}", a.replies(&run));
    let resumed = a.sent("session/resume");
    let servers = resumed[0]["mcpServers"].as_array().expect("servers");
    assert_eq!(servers.len(), 1, "{servers:?}");
    let overseer = &servers[0];
    assert_eq!(overseer["name"], "overseer");
    assert!(overseer["command"].as_str().unwrap().ends_with("overseerd"), "{overseer}");
    assert_eq!(overseer["args"][0], "mcp");
    assert_eq!(overseer["env"][0]["name"], "OVERSEER_MCP_TOKEN");
    assert!(!overseer["env"][0]["value"].as_str().unwrap().is_empty());

    // The token is in the server's entry only: neither it nor the channel file's name is in agy's
    // own environment.
    let envs: Vec<Value> = a.received().into_iter().filter_map(|m| m.get("overseer_env").cloned()).collect();
    assert!(envs.len() >= 2 && envs.iter().all(|e| !e.to_string().contains("OVERSEER_MCP_TOKEN") && !e.to_string().contains("OVERSEER_ACP_MCP")), "{envs:?}");
    let file = a.d.home.path().join("runs").join(&run).join("overseer-acp-mcp.json");
    let mode = std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&file).unwrap().permissions());
    assert_eq!(mode & 0o777, 0o600);
}


/// The rows the Audit tab builds from a run's events (extension/media/agent-activity.js, the same
/// Timeline the agent page uses), as `[{kind, title, detail, state}]`.
fn audit_rows(a: &A, run: &str) -> Vec<Value> {
    let script = repo_root().join("extension/media/agent-activity.js");
    let mut child = std::process::Command::new("node")
        .args(["-e", &format!(r#"const {{ Timeline }} = require({:?}); let s = ''; process.stdin.on('data', d => s += d).on('end', () => {{
            const t = new Timeline(); for (const e of JSON.parse(s)) t.add(e, 'antigravity');
            console.log(JSON.stringify(t.rows().map(r => ({{ kind: r.kind || '', title: r.title, detail: r.detail, state: r.state }})))); }});"#, script.display())])
        .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).spawn().unwrap();
    use std::io::Write;
    child.stdin.take().unwrap().write_all(serde_json::to_string(&a.d.events(run)).unwrap().as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap()
}

/// A recorded Antigravity session in the Audit tab: each prompt, tool step and its result, the
/// permission request and the owner's answer, a failed step and a typed error (AC-373).
#[test]
fn an_antigravity_agents_audit_tab_has_each_prompt_step_permission_answer_and_error() {
    let a = antigravity();
    let run = a.start(ASK_EDIT, "manual", json!({}));
    let ask = a.asked(&run);
    a.answer(&run, &ask, true);
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    a.follow_up(&run, MISSING, 2);
    a.d.wait_done(&run, 30);
    let rows = audit_rows(&a, &run);
    let has = |f: &dyn Fn(&Value) -> bool, what: &str| assert!(rows.iter().any(|r| f(r)), "{what}: {rows:#?}");
    has(&|r| r["kind"] == "turn" && r["detail"] == ASK_EDIT, "the first prompt");
    has(&|r| r["kind"] == "turn" && r["detail"] == MISSING, "the follow-up prompt");
    has(&|r| r["title"] == "permission", "the permission request");
    has(&|r| r["title"] == "permission answered", "the owner's answer");
    has(&|r| r["title"] == "edit_file" && r["state"] == "completed" && r["detail"].as_str().unwrap_or("").contains("/a.txt"), "the edit step");
    has(&|r| r["title"] == "Changed" && r["detail"] == "a.txt", "the edited file");
    has(&|r| r["title"] == "read_file" && r["state"] == "failed" && r["detail"].as_str().unwrap_or("").contains("missing.txt"), "the failed step");

    // agy's typed refusal (-32000, signed out) is an error row in plain words.
    std::fs::write(a.r.path().join("signed-out"), "").unwrap();
    a.d.call("account.set_enabled", json!({"id": "system-antigravity", "enabled": true}));
    let out = a.start("hi", "manual", json!({}));
    assert_eq!(a.d.wait_done(&out, 30)["status"], "failed");
    let rows = audit_rows(&a, &out);
    assert!(rows.iter().any(|r| r["title"] == "error" && r["state"] == "failed" && r["detail"].as_str().unwrap_or("").contains("needs a sign-in")), "{rows:#?}");
}

/// What agy cannot do is said, not faked (AC-374): a message typed while a turn runs is queued,
/// never steered, and sent as the next prompt; the run's capability list is what the account's
/// agy said over its protocol.
#[test]
fn a_message_during_a_turn_is_queued_and_the_capabilities_are_agys_own() {
    let a = antigravity();
    assert_eq!(a.d.call("profile.status", json!({"id": "system-antigravity"}))["logged_in"], true);
    let run = a.start(SLEEP, "manual", json!({}));
    let caps = a.d.run(&run)["capabilities"].clone();
    assert_eq!(caps["resume"], "supported (session/resume)", "{caps}");
    assert_eq!(caps["images"], "supported (ACP image blocks)");
    assert!(caps["fork"].as_str().unwrap().starts_with("not offered by agy") && caps["rewind"].as_str().unwrap().starts_with("not offered by agy"), "{caps}");
    assert!(caps["steer"].as_str().unwrap().contains("queued for after the turn"), "{caps}");

    let ask = a.asked(&run);
    a.d.call("run.steer", json!({"run_id": run, "text": MISSING}));
    assert!(!a.kinds(&run, "queued").is_empty(), "shown queued");
    assert!(a.kinds(&run, "steered").is_empty(), "never steered");
    assert_eq!(a.sent("session/prompt").len(), 1, "nothing reaches agy mid-turn");
    a.answer(&run, &ask, false);
    let until = Instant::now() + Duration::from_secs(30);
    while !a.replies(&run).iter().any(|r| r == "checked.") && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    let prompts: Vec<String> = a.sent("session/prompt").iter().map(|p| p["prompt"][0]["text"].as_str().unwrap_or("").to_string()).collect();
    assert_eq!(prompts.len(), 2, "{prompts:?}");
    assert!(prompts[1].contains(MISSING), "the queued message is the next prompt: {prompts:?}");
    assert!(a.replies(&run).iter().any(|r| r == "checked."), "{:?}", a.replies(&run));
}

#[test]
fn agys_own_mode_change_becomes_the_agents_mode() {
    let a = antigravity();
    // Accept edits, shown as the agent's mode from its start.
    let run = a.start(CREATE_B, "acceptEdits", json!({}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(a.mode(&run), "acceptEdits");
    // agy's answer to the bridge's own set_mode is not a change.
    assert!(a.kinds(&run, "overseer_action").is_empty(), "{:?}", a.kinds(&run, "overseer_action"));

    // agy says it is in its default mode now (its recorded update): the agent shows Ask first, and
    // the change is in its record as agy's.
    std::fs::write(a.r.path().join("mode-change"), "default").unwrap();
    a.follow_up(&run, MISSING, 2);
    a.d.wait_done(&run, 30);
    assert_eq!(a.mode(&run), "manual");
    let changes = a.kinds(&run, "overseer_action");
    assert_eq!(changes.len(), 1, "{changes:?}");
    assert_eq!(changes[0]["mode"], "manual");
    assert_eq!(changes[0]["by"], "harness");
    assert_eq!(changes[0]["label"], "Ask first");
}

#[test]
fn agys_own_thought_level_change_becomes_the_agents_effort() {
    let a = antigravity();
    let run = a.start(CREATE_B, "acceptEdits", json!({"effort": "low"}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    let effort = |a: &A| a.d.call("state", json!({}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == run).unwrap()["effort"].clone();
    assert_eq!(effort(&a), "low");
    // agy's answer to the bridge's own thought level is not a change.
    assert!(a.kinds(&run, "overseer_action").is_empty(), "{:?}", a.kinds(&run, "overseer_action"));

    // agy says its thought level is high now (its recorded update): the agent's effort is high,
    // the change is in its record as agy's, and the next turn asks agy for high.
    std::fs::write(a.r.path().join("effort-change"), "high").unwrap();
    a.follow_up(&run, MISSING, 2);
    a.d.wait_done(&run, 30);
    assert_eq!(effort(&a), "high");
    let changes = a.kinds(&run, "overseer_action");
    assert_eq!(changes.len(), 1, "{changes:?}");
    assert_eq!((changes[0]["effort"].as_str(), changes[0]["by"].as_str()), (Some("high"), Some("harness")));
    std::fs::remove_file(a.r.path().join("effort-change")).unwrap();
    a.follow_up(&run, MISSING, 3);
    a.d.wait_done(&run, 30);
    let levels: Vec<Value> = a.sent("session/set_config_option").into_iter().filter(|p| p["configId"] == "thought_level").map(|p| p["value"].clone()).collect();
    assert_eq!(levels.last(), Some(&json!("high")), "{levels:?}");
}


/// A dev daemon's vault gives the built-in account a home of its own (`OVERSEER_ANTIGRAVITY_HOME`,
/// as `scripts/dev up --vault` sets): agy runs there, with its own keychain, never with the Mac's
/// own sign-in, as Claude's and Codex's built-in logins do in a dev daemon.
#[test]
fn a_dev_daemons_built_in_account_runs_agy_in_its_own_home() {
    let home = tmp();
    let dir = home.path().join("logins/antigravity");
    std::fs::create_dir_all(&dir).unwrap();
    let a = antigravity_with(&[("OVERSEER_ANTIGRAVITY_HOME", dir.to_str().unwrap())]);
    let run = a.start(CREATE_B, "acceptEdits", json!({}));
    assert_eq!(a.d.wait_done(&run, 30)["status"], "completed");
    let homes: Vec<String> = a.received().iter().filter(|m| m.get("argv").is_some()).filter_map(|m| m["home"].as_str().map(str::to_string)).collect();
    assert!(!homes.is_empty() && homes.iter().all(|h| Path::new(h) == dir), "agy's home is the instance's own: {homes:?}");
    assert!(dir.join("Library/Keychains/antigravity.keychain-db").exists(), "with its own keychain");
}
