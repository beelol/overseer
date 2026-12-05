//! The `antigravity` harness (docs/overseer-rfc.md, AC-352 to AC-375) against the real daemon and
//! the real bridge (`overseerd antigravity-bridge`). `agy acp` here is
//! fixtures/transcripts/antigravity-acp/replay.js, which answers with what agy 1.5.21 answered in
//! recorded sessions; no Google account is used and no paid turn is made. `agy models`, which
//! Overseer asks for the sign-in, prints what agy printed (fixtures/transcripts/antigravity).

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;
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
    let r = tmp();
    let fixtures = repo_root().join("fixtures/transcripts");
    let (agy, at) = (r.path().join("agy"), r.path().display().to_string());
    std::fs::write(&agy, format!(r##"#!/bin/sh
f="{f}"
case "$1" in
  --version) echo 1.5.21; exit 0 ;;
  models) if [ "$HOME" != "{home}" ] && [ ! -e "$HOME/signed-in" ]; then cat "$f/antigravity/models-signed-out.stderr.txt" >&2; exit 1; fi
    if [ -e "{at}/signed-out" ]; then cat "$f/antigravity/models-signed-out.stderr.txt" >&2; exit 1; fi; cat "$f/antigravity/models.stdout.txt"; exit 0 ;;
esac
AGY_REPLAY_LOG="{at}/received" exec node "$f/antigravity-acp/replay.js" "$@"
"##, f = fixtures.display(), home = std::env::var("HOME").unwrap())).unwrap();
    std::fs::set_permissions(&agy, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let d = Daemon::start(&[("OVERSEER_ANTIGRAVITY_PATH", agy.to_str().unwrap())]);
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
