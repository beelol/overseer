//! Local runs through the `opencode-serve` harness (Continuity, AC-138 and AC-140) against the
//! real daemon and the real bridge. OpenCode and Ollama are SYNTHETIC here
//! (fixtures/fake-harness/opencode-serve-fixture.js and a loopback server): there is no model, and
//! a prompt is a script the fixture acts out. The live check with a real model is
//! test/local/opencode-serve-live.js.

mod common;
#[path = "local_runs/transfer.rs"]
mod transfer;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use ollama::Ollama;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use world::*;

struct Local {
    w: World,
    o: Ollama,
    d: Daemon,
    _r: tempfile::TempDir,
    repo: PathBuf,
}

fn local() -> Local {
    local_with_idle("1800000")
}

fn local_with_idle(idle: &str) -> Local {
    let o = Ollama::start();
    o.install(ollama::qwen3_coder_30b()).install(ollama::qwen3_coder_30b_64k()).install(ollama::qwen25_coder_14b()).install(ollama::qwen35_122b());
    o.state.lock().unwrap().loaded_size.insert("qwen3-coder:30b-64k".into(), 25_411_736_042);
    let w = World::new();
    let fixture = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d = w.start(&o.url(), &[("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()), ("OVERSEER_TEST_OLLAMA_IDLE_MS", idle)]);
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    Local { w, o, d, _r: r, repo }
}

impl Local {
    fn start(&self, prompt: &str, mode: Option<&str>) -> Value {
        let mut p = json!({"repo": self.repo, "harness": "opencode-serve", "prompt": prompt, "title": prompt});
        if let Some(m) = mode {
            p["permission_mode"] = json!(m);
        }
        let created = self.d.call("task.create", p);
        assert_eq!(created["launch_error"], Value::Null, "{created}");
        created
    }

    /// Waits until the run asks for permission; returns the request.
    fn asked(&self, run: &str) -> Value {
        let r = self.d.wait_status(run, |s| s != "starting" && s != "running" && s != "queued", 20);
        assert_eq!(r["status"], "waiting_for_user", "{}", r["exit_reason"]);
        r["attention"].clone()
    }

    fn answer(&self, run: &str, request: &Value, allow: bool) {
        self.d.call("run.permission", json!({"run_id": run, "request_id": request["request_id"], "allow": allow}));
    }

    fn done(&self, run: &str) -> Value {
        self.d.wait_done(run, 30)
    }

    /// What the bridge asked of the (synthetic) OpenCode server, from the server's own log.
    fn asked_of_opencode(&self) -> Vec<Value> {
        let log = self.d.home.path().join("profiles/local-ollama/data/opencode/fixture-requests.jsonl");
        std::fs::read_to_string(log).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    fn kinds(&self, run: &str, kind: &str) -> Vec<Value> {
        self.d.events(run).into_iter().filter(|e| e["kind"] == kind).map(|e| e["payload"].clone()).collect()
    }

    fn replies(&self, run: &str) -> Vec<String> {
        self.kinds(run, "output").iter().filter(|p| p["role"] == "assistant").map(|p| p["text"].as_str().unwrap().to_string()).collect()
    }
}

fn rule(rules: &Value, permission: &str) -> String {
    rules.as_array().unwrap().iter().find(|r| r["permission"] == permission).map(|r| r["action"].as_str().unwrap().to_string()).unwrap_or_else(|| "agent default".into())
}

#[test]
fn local_cli_cannot_mix_its_provider_with_an_automatic_delegate() {
    let l = local();
    l.d.call("client.preferences.set", json!({"agent_manual":{
        "account":"local-ollama","harness":"opencode-serve","model":"ollama/qwen3-coder:30b"
    }}));
    l.d.call("auto.mode.set", json!({"enabled":true}));
    let mixed = l.d.try_call("task.create", json!({
        "repo":l.repo, "harness":"opencode", "profile_id":"local-ollama",
        "model":"ollama/qwen3-coder:30b", "prompt":"say test", "auto_routing":true,
        "auto_allowed_profiles":["local-ollama","system-codex"]
    }));
    assert!(mixed.is_err_and(|error| error.contains("local profile cannot delegate through Auto")));
    assert!(l.d.runs().is_empty());
    assert!(l.o.asked("/api/generate").is_empty());
}

#[test]
fn resuming_a_legacy_local_cli_run_cannot_reactivate_automatic_delegation() {
    let l = local();
    l.d.call("client.preferences.set", json!({"agent_manual":{
        "account":"local-ollama","harness":"opencode-serve","model":"ollama/qwen3-coder:30b"
    }}));
    l.d.call("auto.mode.set", json!({"enabled":true}));
    let run = run_id(&l.d.call("task.create", json!({
        "repo":l.repo, "harness":"opencode", "profile_id":"local-ollama",
        "model":"ollama/qwen3-coder:30b", "prompt":"say done"
    })));
    assert_eq!(l.done(&run)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("UPDATE runs SET launch=json_set(launch, '$.generic.auto_routing',json('true'))
        WHERE id=?1", [&run]).unwrap();
    let resumed = l.d.try_call("run.follow_up", json!({"run_id":run, "prompt":"say test"}));
    assert!(resumed.is_err_and(|error| error.contains("local profile cannot delegate through Auto")));
    assert_eq!(l.kinds(&run,"turn_started").len(), 1);
}

/// A separate OpenCode profile may have credentials or provider settings of
/// its own. The local bridge must never write its config there, even on resume.
fn other_profile(d: &Daemon) -> (Value, PathBuf) {
    let profile = d.call("profile.create", json!({"name": "Other profile", "harness": "opencode"}));
    let dir = PathBuf::from(profile["home"].as_str().unwrap()).join("config/opencode");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("opencode.json");
    std::fs::write(&file, "{}").unwrap();
    (profile["id"].clone(), file)
}

#[test]
fn local_bridge_refuses_a_different_profile_before_task_creation() {
    let l = local();
    let (profile, file) = other_profile(&l.d);
    let created = l.d.try_call("task.create", json!({
        "repo": l.repo, "harness": "opencode-serve", "profile_id": profile,
        "model": "ollama/qwen3-coder:30b-64k", "prompt": "say test"
    }));
    assert_eq!(std::fs::read_to_string(file).unwrap(), "{}");
    assert!(created.unwrap_err().contains("isolated local profile"));
    assert!(l.d.call("state", json!({}))["runs"].as_array().unwrap().is_empty());
}

#[test]
fn local_bridge_refuses_a_different_profile_on_legacy_resume() {
    let l = local();
    let run = run_id(&l.start("say ready", None));
    assert_eq!(l.done(&run)["status"], "completed");
    let (profile, file) = other_profile(&l.d);
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("UPDATE runs SET profile_id=?1 WHERE id=?2",
        [profile.as_str().unwrap(), &run]).unwrap();
    let resumed = l.d.try_call("run.follow_up", json!({"run_id": run, "prompt": "say test"}));
    assert_eq!(std::fs::read_to_string(file).unwrap(), "{}");
    assert!(resumed.unwrap_err().contains("isolated local profile"));
}

// ---------------------------------------------------------------- AC-138

#[test]
fn ac138_permission_modes_through_opencode() {
    let l = local();

    // Plan only: nothing is changed and nothing is asked.
    let c = l.start("write plan.txt nope; say blocked", Some("plan"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    assert_eq!(l.done(&run)["status"], "completed");
    assert!(!ws.join("plan.txt").exists());
    assert!(l.kinds(&run, "permission").is_empty());
    assert!(l.kinds(&run, "tool_result").iter().any(|t| t["is_error"] == true && t["output"].as_str().unwrap().contains("rule which prevents")));
    assert!(l.kinds(&run, "file_activity").is_empty());
    let r = l.d.run(&run);
    assert_eq!((r["model"].as_str(), r["profile_id"].as_str(), r["harness"].as_str()), (Some("ollama/qwen3-coder:30b-64k"), Some("local-ollama"), Some("opencode-serve")));

    // Ask first: the write asks before anything is written; Allow lets it through; a command
    // in the same turn asks again.
    let c = l.start("write asked.txt hello from ask first; bash ls; say done", Some("manual"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    let ask = l.asked(&run);
    assert_eq!((ask["kind"].as_str(), ask["tool"].as_str()), (Some("permission"), Some("edit: asked.txt")));
    assert!(ask["input"]["path"].as_str().unwrap().ends_with("/asked.txt"));
    assert!(ask["input"]["diff"].as_str().unwrap().contains("+hello from ask first"));
    assert!(!ws.join("asked.txt").exists(), "nothing is written before the answer");
    l.answer(&run, &ask, true);
    let again = l.asked(&run);
    assert_eq!(again["tool"], "command: ls");
    assert!(ws.join("asked.txt").exists());
    l.answer(&run, &again, true);
    assert_eq!(l.done(&run)["status"], "completed");
    assert_eq!(std::fs::read_to_string(ws.join("asked.txt")).unwrap(), "hello from ask first\n");
    assert_eq!(l.kinds(&run, "file_activity")[0]["paths"], json!(["asked.txt"]));
    assert_eq!(l.replies(&run), ["done"]);
    assert_eq!(l.kinds(&run, "permission_answered").len(), 2);
    let usage = l.kinds(&run, "usage");
    assert_eq!((usage[0]["local"].clone(), usage[0]["cost"].clone(), usage[0]["model"].as_str()), (json!(true), json!(0), Some("ollama/qwen3-coder:30b-64k")));

    // Ask first: Deny blocks the write, and a denied write is not file activity.
    let c = l.start("write denied.txt should not exist; say refused", Some("manual"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    let ask = l.asked(&run);
    l.answer(&run, &ask, false);
    assert_eq!(l.done(&run)["status"], "completed");
    assert!(!ws.join("denied.txt").exists());
    assert!(l.kinds(&run, "file_activity").is_empty());
    assert_eq!(l.replies(&run), ["refused"]);

    // Accept edits: the edit is made without asking; the command asks.
    let c = l.start("write accepted.txt hello; bash ls; say done", Some("acceptEdits"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    let ask = l.asked(&run);
    assert_eq!(ask["tool"], "command: ls");
    assert!(ws.join("accepted.txt").exists(), "the edit was already made when the command asked");
    l.answer(&run, &ask, true);
    assert_eq!(l.done(&run)["status"], "completed");

    // Auto: both run without asking.
    let c = l.start("write auto.txt hello; bash ls; say done", Some("auto"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    assert_eq!(l.done(&run)["status"], "completed");
    assert!(ws.join("auto.txt").exists() && l.kinds(&run, "permission").is_empty());
    assert!(l.kinds(&run, "tool").iter().any(|t| t["name"] == "bash" && t["summary"].as_str().unwrap().ends_with("[completed]")));

    // No mode given: Overseer's default, Auto (AC-328): it runs without asking.
    let c = l.start("write default.txt hello; say done", None);
    let run = run_id(&c);
    assert_eq!(l.done(&run)["status"], "completed");
    assert!(l.kinds(&run, "permission").is_empty());

    // A mode that would bypass everything does not exist.
    let e = l.d.call("task.create", json!({"repo": l.repo, "harness": "opencode-serve", "prompt": "write x.txt x", "permission_mode": "bypassPermissions"}));
    assert!(e["launch_error"].as_str().unwrap().contains("does not take permission mode \"bypassPermissions\" (choose plan, manual, acceptEdits, auto)"), "{e}");

    // What the bridge asked of OpenCode: the rules travel with the session, every mode denies
    // the question tool, the model is the local one, and the server is behind a password.
    let asked = l.asked_of_opencode();
    let sessions: Vec<&Value> = asked.iter().filter(|r| r["method"] == "POST" && r["path"] == "/session").map(|r| &r["body"]).collect();
    let by_mode: Vec<(String, String, String, String)> = sessions.iter().map(|s| (s["agent"].as_str().unwrap().to_string(), rule(&s["permission"], "edit"), rule(&s["permission"], "bash"), rule(&s["permission"], "question"))).collect();
    let t = |a: &str, e: &str, b: &str| (a.to_string(), e.to_string(), b.to_string(), "deny".to_string());
    assert_eq!(by_mode, [t("plan", "agent default", "agent default"), t("build", "ask", "ask"), t("build", "ask", "ask"), t("build", "allow", "ask"), t("build", "agent default", "agent default"), t("build", "agent default", "agent default")]);
    for p in asked.iter().filter(|r| r["path"].as_str().is_some_and(|p| p.ends_with("/prompt_async"))) {
        assert_eq!(p["body"]["model"], json!({"providerID": "ollama", "modelID": "qwen3-coder:30b-64k"}));
    }
    let replies: Vec<&str> = asked.iter().filter(|r| r["path"].as_str().is_some_and(|p| p.starts_with("/permission/"))).map(|r| r["body"]["reply"].as_str().unwrap()).collect();
    assert_eq!(replies, ["once", "once", "reject", "once"], "only once and reject are ever sent (the unnamed mode is Auto, which asks nothing)");
    for r in asked.iter().filter(|r| r["body"]["reply"] == "once") {
        assert_eq!(r["body"]["message"], "", "an approval must never send a denial");
    }
    let starts: Vec<&Value> = asked.iter().filter(|r| r["start"] == true).collect();
    assert_eq!(starts.len(), 6, "one server per turn");
    for s in starts {
        assert_eq!(s["password"], true);
        assert_eq!(s["isolated"], true);
        assert_eq!(s["config"]["enabled_providers"], json!(["ollama"]));
        assert_eq!((s["config"]["model"].as_str(), s["config"]["small_model"].as_str()), (Some("ollama/qwen3-coder:30b-64k"), Some("ollama/qwen3-coder:30b-64k")));
        assert!(s["config"].get("permission").is_none());
    }
    // A burst of turns shares one guarded load.
    let load = json!({"model": "qwen3-coder:30b-64k", "prompt": "", "keep_alive": "30m", "options": {"num_ctx": 65536}});
    assert_eq!(l.o.asked("/api/generate"), [load]);
}

#[test]
fn ac138_interrupt_and_follow_up_in_the_same_session() {
    let l = local();
    let c = l.start("sleep 30; say done", Some("auto"));
    let run = run_id(&c);
    let until = Instant::now() + Duration::from_secs(20);
    while !l.kinds(&run, "tool").iter().any(|t| t["summary"].as_str().unwrap().contains("sleep 30")) {
        assert!(Instant::now() < until, "the command never started");
        std::thread::sleep(Duration::from_millis(50));
    }
    let at = Instant::now();
    l.d.call("run.interrupt", json!({"run_id": run}));
    let r = l.done(&run);
    assert_eq!(r["status"], "interrupted");
    assert!(at.elapsed() < Duration::from_secs(8), "long before the 30 s command would end ({:?})", at.elapsed());
    assert!(l.kinds(&run, "error").iter().any(|e| e["class"] == "aborted"));
    let home = l.d.home.path().display().to_string();
    std::thread::sleep(Duration::from_millis(300));
    let left = std::process::Command::new("pgrep").args(["-f", &format!("opencode-serve-fixture.js serve.*|{home}.*opencode")]).output().unwrap();
    let mine: Vec<String> = String::from_utf8_lossy(&left.stdout).lines().filter(|pid| std::process::Command::new("ps").args(["-Eww", "-p", pid, "-o", "command="]).output().is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&home))).map(str::to_string).collect();
    assert!(mine.is_empty(), "no server is left running: {mine:?}");

    // A follow-up continues the same session, and its mode applies from then on.
    let c = l.start("write first.txt one; say done", Some("auto"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    assert_eq!(l.done(&run)["status"], "completed");
    let session = l.d.run(&run)["native_id"].as_str().unwrap().to_string();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "recall; write second.txt two", "permission_mode": "manual"}));
    let ask = l.asked(&run);
    assert_eq!(ask["tool"], "edit: second.txt");
    l.answer(&run, &ask, true);
    assert_eq!(l.done(&run)["status"], "completed");
    assert_eq!(l.d.run(&run)["native_id"], session.as_str());
    assert_eq!(l.replies(&run), ["done", "first.txt"], "the continued session knows what it did before");
    assert!(ws.join("second.txt").exists());
    let asked = l.asked_of_opencode();
    let patched = asked.iter().find(|r| r["method"] == "PATCH" && r["path"] == format!("/session/{session}")).expect("the rules were set again on the continued session");
    assert_eq!((rule(&patched["body"]["permission"], "edit"), rule(&patched["body"]["permission"], "question")), ("ask".to_string(), "deny".to_string()));
    assert_eq!(asked.iter().filter(|r| r["method"] == "POST" && r["path"] == "/session").count(), 2, "no new session for the follow-up");
}

#[test]
fn ac138_a_tool_call_written_as_text_is_retried_once() {
    let l = local();
    let c = l.start("astext t.txt hello", Some("auto"));
    let (run, ws) = (run_id(&c), ws_path(&l.d, &c));
    assert_eq!(l.done(&run)["status"], "completed");
    assert!(ws.join("t.txt").exists(), "after the nudge the tool was really called");
    let notes: Vec<String> = l.kinds(&run, "output").iter().filter(|p| p["role"] == "system").map(|p| p["text"].as_str().unwrap().to_string()).collect();
    assert_eq!(notes, ["The model wrote a tool call as text, so nothing ran. Asking it once more to call the tool."]);
    // Twice in a row: the turn fails and says why.
    let c = l.start("astext-always", Some("auto"));
    let run = run_id(&c);
    let r = l.done(&run);
    assert_eq!(r["status"], "failed");
    let e = l.kinds(&run, "error");
    assert_eq!((e[0]["class"].as_str(), e[0]["message"].as_str()), (Some("tool_call_as_text"), Some("qwen3-coder:30b-64k wrote its tool call as text twice; nothing ran")));
    assert!(r["exit_reason"].as_str().unwrap().contains("turn reported failure"), "{r}");
}

#[test]
fn ac138_children_and_failures_of_the_local_model() {
    let l = local();
    let c = l.start("child hi from child; say delegated", Some("auto"));
    let run = run_id(&c);
    assert_eq!(l.done(&run)["status"], "completed");
    let kids: Vec<Value> = l.d.runs().into_iter().filter(|r| r["parent_run_id"] == run.as_str()).collect();
    assert_eq!(kids.len(), 1);
    assert_eq!((kids[0]["status"].as_str(), kids[0]["title"].as_str()), (Some("completed"), Some("hi from child (@general subagent)")));
    assert!(kids[0]["native_id"].as_str().unwrap().starts_with("ses_"));
    let child_out: Vec<Value> = l.d.events(kids[0]["id"].as_str().unwrap()).into_iter().filter(|e| e["kind"] == "output").collect();
    assert!(child_out.iter().any(|e| e["payload"]["text"] == "hi from child"));
    assert_eq!(l.replies(&run), ["delegated"], "the child's reply is the child's, not the root's");

    // Ollama stops answering in the middle of a turn: the error is a local one.
    let c = l.start("fail connect ECONNREFUSED 127.0.0.1:11434", Some("auto"));
    let run = run_id(&c);
    assert_eq!(l.done(&run)["status"], "failed");
    let e = l.kinds(&run, "error");
    assert_eq!((e[0]["class"].as_str(), e[0]["message"].as_str()), (Some("local_model"), Some("APIError: connect ECONNREFUSED 127.0.0.1:11434")));
    assert_eq!(conn(&l.d)["state"], "online", "a local model failing is not the connection failing");
}

// ---------------------------------------------------------------- AC-140

#[test]
fn ac140_a_local_run_passes_the_guard_before_it_starts() {
    let l = local();
    let refused = |params: Value, why: &str| {
        let c = l.d.call("task.create", params);
        assert!(c["launch_error"].as_str().unwrap_or_default().contains(why), "{c}");
        let r = l.d.run(c["run"]["id"].as_str().unwrap());
        assert_eq!(r["status"], "failed", "a refused run ends; it does not wait to launch");
        assert!(r["exit_reason"].as_str().unwrap().starts_with("not launched: ") && r["exit_reason"].as_str().unwrap().contains(why), "{r}");
    };
    let task = |extra: Value| {
        let mut p = json!({"repo": l.repo, "harness": "opencode-serve", "prompt": "write x.txt x", "permission_mode": "auto"});
        for (k, v) in extra.as_object().unwrap() {
            p[k] = v.clone();
        }
        p
    };
    // The 122B model, asked for by name as the composer would.
    refused(task(json!({"model": "ollama/qwen3.5:122b"})), "qwen3.5:122b is too big to load: 77.2 GiB at a 16k context is over the budget of 51.2 GiB");
    refused(task(json!({"model": "qwen3.5:122b"})), "is too big to load");
    refused(task(json!({"model": "ollama/not-installed:1b"})), "not-installed:1b is not installed in Ollama");
    // Memory is short now: the pick that fitted a moment ago is refused.
    l.w.memory(128.0, 20.0, "normal");
    refused(task(json!({})), "no local model that is installed and verified fits the memory budget of 7.2 GiB");
    refused(task(json!({"model": "ollama/qwen3-coder:30b-64k"})), "24.3 GiB at a 64k context is over the budget of 7.2 GiB");
    l.w.memory(128.0, 115.2, "critical");
    refused(task(json!({"model": "ollama/qwen2.5-coder:14b"})), "critical memory pressure; nothing may be loaded");
    l.w.memory(128.0, 115.2, "normal");
    // The user's own OpenCode profile is never used for a local run.
    // A non-local profile is rejected even before creating a task or reading its config.
    let error = l.d.try_call("task.create", task(json!({"profile_id": "system-opencode"}))).unwrap_err();
    assert!(error.contains("isolated local profile"), "{error}");
    assert!(l.o.asked("/api/generate").is_empty() && l.o.asked("/api/create").is_empty(), "nothing was loaded or created for a refused run");
    assert!(l.asked_of_opencode().is_empty(), "and OpenCode was never started");

    // A tag that sets no context gets the longest context that fits, through a tag of Overseer's
    // own that shares the weights.
    let c = l.d.call("task.create", task(json!({"model": "ollama/qwen3-coder:30b"})));
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    assert_eq!(l.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(l.d.run(&run)["model"], "ollama/qwen3-coder:30b-64k", "the installed tag that already sets 64k is used");
    let m = &l.kinds(&run, "local_model")[0];
    assert_eq!((m["context"].as_u64(), m["already_loaded"].clone(), gib(&m["budget"]["budget"])), (Some(65536), json!(false), 51.2));
    let loads: Vec<Value> = l.kinds(&run, "local_load").into_iter().filter(|e| e["unloaded"] != true).collect();
    assert_eq!(loads.len(), 1);
    assert!(loads[0]["memory_before"]["available"].is_u64() && loads[0]["measured"]["size"] == 25_411_736_042u64);
    let c = l.d.call("task.create", task(json!({"model": "ollama/qwen2.5-coder:14b"})));
    let run = run_id(&c);
    assert_eq!(l.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(l.d.run(&run)["model"], "ollama/overseer/qwen2.5-coder-14b:32k");
    assert_eq!(l.o.asked("/api/create"), vec![json!({"model": "overseer/qwen2.5-coder-14b:32k", "from": "qwen2.5-coder:14b", "parameters": {"num_ctx": 32768}, "stream": false})]);

    // Without Ollama nothing local can run, and the run says so.
    let w = World::new();
    let fixture = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d = w.start(&no_ollama(), &[("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap())]);
    let c = d.call("task.create", task(json!({})));
    assert_eq!(c["launch_error"], "Ollama is not installed; a local model cannot run");
    assert_eq!(d.run(c["run"]["id"].as_str().unwrap())["status"], "failed");
}

// ---------------------------------------------------------------- Unloading a model nobody uses

/// The unloads Ollama was asked for.
fn unloads(o: &Ollama) -> Vec<String> {
    o.asked("/api/generate").into_iter().filter(|b| b["keep_alive"] == 0).map(|b| b["model"].as_str().unwrap().to_string()).collect()
}

#[test]
fn a_model_idles_only_after_its_last_agent_and_reloads_on_resume() {
    let l = local_with_idle("1200");
    let (go_a, go_b) = (l.w.file("go-a"), l.w.file("go-b"));
    let a = run_id(&l.start(&format!("until {}; say done", go_a.display()), Some("auto")));
    let b = run_id(&l.start(&format!("until {}; say done", go_b.display()), Some("auto")));
    l.d.wait_status(&a, |s| s == "running", 20);
    l.d.wait_status(&b, |s| s == "running", 20);

    // One agent finishes: the other still uses the model, so it stays loaded.
    std::fs::write(&go_b, "").unwrap();
    assert_eq!(l.done(&b)["status"], "completed");
    std::thread::sleep(Duration::from_millis(1450));
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
    assert!(unloads(&l.o).is_empty() && l.kinds(&b, "local_load").iter().all(|e| e["unloaded"] != true));

    // A follow-up inside the grace period cancels the timer, even on the same run.
    std::fs::write(&go_a, "").unwrap();
    assert_eq!(l.done(&a)["status"], "completed");
    assert!(unloads(&l.o).is_empty());
    let session = l.d.run(&a)["native_id"].as_str().unwrap().to_string();
    let again = l.w.file("again");
    l.d.call("run.follow_up", json!({"run_id": a, "prompt": format!("until {}; say more", again.display())}));
    l.d.wait_status(&a, |s| s == "running", 20);
    std::thread::sleep(Duration::from_millis(1450));
    assert_eq!(l.o.asked("/api/generate").len(), 1, "shared the original load");
    std::fs::write(again, "").unwrap();
    assert_eq!(l.done(&a)["status"], "completed");
    std::thread::sleep(Duration::from_millis(500));
    assert!(unloads(&l.o).is_empty(), "a fresh grace period after the follow-up");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !l.kinds(&a, "local_load").iter().any(|e| e["unloaded"] == true) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(l.o.loaded().is_empty(), "{:?}", l.o.loaded());
    assert_eq!(unloads(&l.o), ["qwen3-coder:30b-64k"]);
    let unloaded: Vec<Value> = l.kinds(&a, "local_load").into_iter().filter(|e| e["unloaded"] == true).collect();
    assert_eq!(unloaded, vec![json!({"tag": "qwen3-coder:30b-64k", "unloaded": true, "why": "the last agent has been idle long enough", "error": null})]);

    l.d.call("run.follow_up", json!({"run_id": a, "prompt": "say resumed"}));
    assert_eq!(l.done(&a)["status"], "completed");
    assert_eq!(l.d.run(&a)["native_id"], session);
    assert_eq!(l.o.asked("/api/generate").len(), 3, "load, unload, reload");
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
}

#[test]
fn the_runtime_can_grant_less_context_than_requested() {
    let l = local();
    l.o.state.lock().unwrap().context_cap = Some(32768);
    let first = run_id(&l.start("say done", None));
    assert_eq!(l.done(&first)["status"], "completed");
    assert_eq!(l.kinds(&first, "local_model")[0]["context"], 32768);
    assert_eq!(l.kinds(&first, "context")[0]["window"], 32768);

    l.o.state.lock().unwrap().context_cap = Some(8192);
    let refused = l.d.call("task.create", json!({
        "repo": l.repo, "harness": "opencode-serve", "model": "ollama/qwen2.5-coder:14b",
        "prompt": "say done", "title": "Too small"
    }));
    assert!(refused["launch_error"].as_str().unwrap_or_default().contains("below the configured minimum"));
    // Refusing the second launch must not evict the first agent's warm copy.
    let created = l.o.asked("/api/create");
    let rejected = created.last().unwrap()["model"].as_str().unwrap();
    assert!(rejected.starts_with("overseer/qwen2.5-coder-14b:"));
    assert_eq!(unloads(&l.o), [rejected], "release only the rejected alias");
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
}

#[test]
fn shared_model_reports_its_smaller_window_to_opencode() {
    let l = local();
    let tag = "qwen3-coder:30b-64k";
    l.o.set_loaded(tag, 25_411_736_042, 32768);
    let created = l.d.call("task.create", json!({
        "repo": l.repo, "harness": "opencode-serve", "model": format!("ollama/{tag}"),
        "prompt": "say done", "title": "Shared window"
    }));
    let run = run_id(&created);
    assert_eq!(l.done(&run)["status"], "completed");
    assert_eq!(l.kinds(&run, "local_model")[0]["context"], 32768);

    let requests = l.asked_of_opencode();
    let start = requests.iter().find(|r| r["start"] == true).unwrap();
    let config = &start["config"];
    assert_eq!(config["provider"]["ollama"]["models"][tag]["limit"],
        json!({"context": 32768, "input": 28672, "output": 4096}));
    assert_eq!(config["compaction"]["reserved"], 4096);
    assert_eq!(config["compaction"]["auto"], true);
    let readings = l.kinds(&run, "context");
    assert_eq!(readings[0]["window"], 32768);
    assert_eq!(readings[0]["used"], 120);
    assert_eq!(readings[0]["compact_at"], 24576);
    assert!(l.o.asked("/api/generate").is_empty());
}

#[test]
fn a_model_overseer_did_not_load_stays_loaded() {
    let l = local_with_idle("150");
    l.o.set_loaded("qwen3-coder:30b-64k", 25_411_736_042, 65536);
    let run = run_id(&l.start("say done", Some("auto")));
    assert_eq!(l.done(&run)["status"], "completed");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
    assert!(unloads(&l.o).is_empty() && l.kinds(&run, "local_load").is_empty(), "the owner's own copy is left alone");
}

fn wait_for_idle_count(db: &rusqlite::Connection, expected: i64) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let count: i64 = db
            .query_row("SELECT COUNT(*) FROM local_idle", [], |row| row.get(0))
            .unwrap();
        if count == expected {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "expected {expected} pending idle records, found {count}"
        );
        std::thread::sleep(Duration::from_millis(30));
    }
}

// Same fixture sizes and ceiling as the two-agent local chat scenario.
fn local_chat_models() -> Local {
    let l = local();
    l.w.memory(32.0, 24.0, "normal");
    for (tag, size, parameters) in [
        ("qwen3.5:4b", 3, 4_000_000_000),
        ("qwen3.5:2b", 2, 2_000_000_000),
    ] {
        l.o.install(ollama::model(
            tag,
            "",
            size * ollama::GIB,
            "qwen35",
            32,
            json!(4),
            128,
            parameters,
            32768,
            None,
            &["completion", "tools"],
        ));
    }
    l
}

fn local_chat_fit(l: &Local, tag: &str) -> Value {
    let reply = l.d.call("local.models", json!({}));
    let models = reply["models"].as_array().unwrap();
    models.iter().find(|model| model["tag"] == tag).unwrap()["fit"].clone()
}

fn local_chat_agent(l: &Local, tag: &str, prompt: &str) -> Value {
    l.d.call("task.create", json!({"repo": l.repo, "harness": "opencode-serve", "model":format!("ollama/{tag}"), "prompt":prompt}))
}

#[test]
fn local_chat_switches_only_after_the_last_user_and_rechecks_on_launch() {
    let l = local_chat_models();
    let go = l.w.file("finish");
    let first = run_id(&local_chat_agent(
        &l,
        "qwen3.5:4b",
        &format!("until {}; say done", go.display()),
    ));
    l.d.wait_status(&first, |s| s == "running", 20);
    let second = run_id(&local_chat_agent(&l, "qwen3.5:4b", "say done"));
    assert_eq!(l.done(&second)["status"], "completed");
    assert_eq!(local_chat_fit(&l, "qwen3.5:2b")["status"], "too_big");
    let blocked = local_chat_agent(&l, "qwen3.5:2b", "say blocked");
    assert!(blocked["launch_error"]
        .as_str()
        .unwrap()
        .contains("does not fit beside"));
    assert!(unloads(&l.o).is_empty());
    assert!(all_events(&l.d, "local_idle").is_empty());

    std::fs::write(go, "").unwrap();
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    let fit = local_chat_fit(&l, "qwen3.5:2b");
    assert_eq!(fit["status"], "fits", "{fit}");
    assert_eq!(fit["context"], 32768);
    assert_eq!(fit["already_loaded"], false);
    assert!(l
        .d
        .try_call("local.approve", json!({"tag":"qwen3.5:2b","context":32768}))
        .is_err());
    assert!(
        unloads(&l.o).is_empty(),
        "previewing a model does not release anything"
    );

    let signals = all_events(&l.d, "local_idle");
    assert_eq!(signals.len(), 1);
    assert!(signals[0]["task_id"].is_null() && signals[0]["run_id"].is_null());
    assert_eq!(signals[0]["payload"], json!({}));

    let choice =
        json!({"harness":"opencode-serve","account":"local-ollama","model":"ollama/qwen3.5:2b"});
    l.d.call("client.preferences.set", json!({"manual": choice}));
    let (id, _) = local_chat_prompt(&l, "Check the sample board; say Board ready;");
    assert_eq!(
        l.kinds(&id, "local_model")[0]["model"],
        "ollama/overseer/qwen3.5-2b:32k"
    );
    assert_eq!(unloads(&l.o), ["overseer/qwen3.5-4b:32k"]);
    assert_eq!(l.o.loaded(), ["overseer/qwen3.5-2b:32k"]);
    let loads = l.o.asked("/api/generate");
    assert_eq!(loads.len(), 3);
    assert_eq!(loads[1]["keep_alive"], 0);
    assert_eq!(loads[2]["options"]["num_ctx"], 32768);

    wait_for_idle_count(&db, 1);
    let session = l.d.run(&first)["native_id"].clone();
    l.d.call(
        "run.follow_up",
        json!({"run_id": first, "prompt":"say resumed"}),
    );
    let resumed = l.done(&first);
    assert_eq!(resumed["status"], "completed");
    assert_eq!(resumed["native_id"], session);
    assert_eq!(l.o.loaded(), ["overseer/qwen3.5-4b:32k"]);
    assert_eq!(
        unloads(&l.o),
        ["overseer/qwen3.5-4b:32k", "overseer/qwen3.5-2b:32k"]
    );
}

#[test]
fn local_chat_switch_never_reclaims_an_unconfirmed_or_renewed_copy() {
    let l = local_chat_models();
    let first = run_id(&local_chat_agent(&l, "qwen3.5:4b", "say done"));
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    assert_eq!(local_chat_fit(&l, "qwen3.5:2b")["status"], "fits");
    for expiry in [Value::Null, json!("2030-01-01T00:00:00Z")] {
        l.o.state.lock().unwrap().loaded[0]["expires_at"] = expiry;
        assert_eq!(local_chat_fit(&l, "qwen3.5:2b")["status"], "too_big");
        let blocked = local_chat_agent(&l, "qwen3.5:2b", "say blocked");
        assert!(blocked["launch_error"]
            .as_str()
            .unwrap()
            .contains("does not fit beside"));
        assert!(unloads(&l.o).is_empty());
    }
}

#[test]
fn local_chat_switch_reuses_an_alias_and_preserves_a_copy_that_fits_beside_it() {
    let l = local_chat_models();
    let first = run_id(&local_chat_agent(&l, "qwen3.5:4b", "say done"));
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    l.d.call("settings.set", json!({"values":{"contextTarget":16384}}));
    let same = run_id(&local_chat_agent(&l, "qwen3.5:4b", "say again"));
    assert_eq!(l.done(&same)["status"], "completed");
    let selection = &l.kinds(&same, "local_model")[0];
    assert_eq!(selection["already_loaded"], true);
    assert_eq!(selection["context"], 16384);
    assert_eq!(l.o.asked("/api/generate").len(), 1);
    wait_for_idle_count(&db, 1);

    l.w.memory(64.0, 50.0, "normal");
    let beside = run_id(&local_chat_agent(&l, "qwen3.5:2b", "say done"));
    assert_eq!(l.done(&beside)["status"], "completed");
    assert!(unloads(&l.o).is_empty());
    assert_eq!(
        l.o.loaded(),
        ["overseer/qwen3.5-4b:32k", "overseer/qwen3.5-2b:16k"]
    );
}

fn start_short_context(l: &Local, prompt: &str) -> String {
    l.d.call("settings.set", json!({"values":{"contextTarget":16384}}));
    let first = run_id(&local_chat_agent(l, "qwen3.5:4b", prompt));
    l.d.wait_status(&first, |s| s == "running" || s == "completed", 20);
    assert_eq!(l.o.loaded(), ["overseer/qwen3.5-4b:16k"]);
    l.d.call(
        "settings.set",
        json!({"values":{"contextTarget":32768,"contextFloor":32768}}),
    );
    first
}

#[test]
fn local_chat_switch_upgrades_only_the_idle_short_copy_and_reuses_the_result() {
    let l = local_chat_models();
    // The current 16k copy leaves too little free memory for a second load.
    l.o.machine(&l.w.file("memory.json"), 32.0, 18.0);
    let first = start_short_context(&l, "say done");
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    let fit = local_chat_fit(&l, "qwen3.5:4b");
    assert_eq!(fit["status"], "fits", "{fit}");
    assert_eq!(fit["context"], 32768);
    assert_eq!(fit["already_loaded"], false);
    assert!(unloads(&l.o).is_empty(), "preview cannot evict a warm model");
    assert!(l.d.try_call("local.approve", json!({"tag":"qwen3.5:4b","context":32768})).is_err());

    for reused in [false, true] {
        let created = local_chat_agent(&l, "qwen3.5:4b", "say done");
        assert_eq!(created["launch_error"], Value::Null);
        let id = run_id(&created);
        assert_eq!(l.done(&id)["status"], "completed");
        let choice = &l.kinds(&id, "local_model")[0];
        assert_eq!(choice["context"], 32768);
        assert_eq!(choice["already_loaded"], reused);
        assert_eq!(unloads(&l.o), ["overseer/qwen3.5-4b:16k"]);
        assert_eq!(l.o.loaded(), ["overseer/qwen3.5-4b:32k"]);
        assert_eq!(l.o.asked("/api/generate").len(), 3);
        wait_for_idle_count(&db, 1);
    }
}

#[test]
fn local_chat_switch_preserves_protected_short_copies_even_with_free_memory() {
    let l = local_chat_models();
    let go = l.w.file("finish");
    let first = start_short_context(&l, &format!("until {}; say done", go.display()));
    let refused = || {
        let fit = local_chat_fit(&l, "qwen3.5:4b");
        assert_ne!(fit["status"], "fits", "{fit}");
        let blocked = local_chat_agent(&l, "qwen3.5:4b", "say blocked");
        assert!(blocked["launch_error"].as_str().unwrap().contains("context window"));
        assert_eq!(l.o.asked("/api/generate").len(), 1);
        assert_eq!(l.o.loaded(), ["overseer/qwen3.5-4b:16k"]);
    };
    refused(); // another agent is still running
    std::fs::write(go, "").unwrap();
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    let original = l.o.state.lock().unwrap().loaded[0].clone();
    for field in ["context_length", "expires_at"] {
        l.o.state.lock().unwrap().loaded[0][field] = Value::Null;
        refused();
        l.o.state.lock().unwrap().loaded[0] = original.clone();
    }
    l.o.state.lock().unwrap().loaded[0]["expires_at"] = json!("2030-01-01T00:00:00Z");
    refused();
    l.o.state.lock().unwrap().loaded[0] = original;
    db.execute("DELETE FROM local_loads", []).unwrap(); // no ownership record
    refused();
}

#[test]
fn local_chat_switch_rechecks_a_short_copy_renewed_during_tag_creation() {
    let l = local_chat_models();
    let first = start_short_context(&l, "say done");
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    assert_eq!(local_chat_fit(&l, "qwen3.5:4b")["status"], "fits");
    l.o.state.lock().unwrap().renew_on_create = Some("overseer/qwen3.5-4b:16k".into());
    let blocked = local_chat_agent(&l, "qwen3.5:4b", "say blocked");
    assert!(blocked["launch_error"].as_str().unwrap().contains("context window"));
    assert!(l.o.state.lock().unwrap().renew_on_create.is_none());
    assert_eq!(l.o.asked("/api/generate").len(), 1);
    assert_eq!(l.o.loaded(), ["overseer/qwen3.5-4b:16k"]);
}

#[test]
fn local_chat_switch_requires_actual_room_after_release() {
    let l = local_chat_models();
    let first = run_id(&local_chat_agent(&l, "qwen3.5:4b", "say done"));
    assert_eq!(l.done(&first)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);

    // A competing process consumes all the released memory.
    l.w.memory(32.0, 5.0, "normal");
    assert_eq!(local_chat_fit(&l, "qwen3.5:2b")["status"], "fits");
    let blocked = local_chat_agent(&l, "qwen3.5:2b", "say blocked");
    assert!(blocked["launch_error"]
        .as_str()
        .unwrap()
        .contains("too big to load"));
    assert_eq!(unloads(&l.o), ["overseer/qwen3.5-4b:32k"]);
    assert!(l.o.loaded().is_empty());
    assert_eq!(l.o.asked("/api/generate").len(), 2);
}

#[test]
fn a_model_without_a_reported_expiry_is_left_to_ollama() {
    for expiry in [None, Some(""), Some("  ")] {
        let l = local();
        let go = l.w.file("finish");
        let run = run_id(&l.start(&format!("until {}; say done", go.display()), Some("auto")));
        l.d.wait_status(&run, |s| s == "running", 20);
        {
            let mut state = l.o.state.lock().unwrap();
            let model = state.loaded[0].as_object_mut().unwrap();
            if let Some(value) = expiry {
                model.insert("expires_at".to_string(), json!(value));
            } else {
                model.remove("expires_at");
            }
        }

        std::fs::write(go, "").unwrap();
        assert_eq!(l.done(&run)["status"], "completed");
        let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
        wait_for_idle_count(&db, 1);
        db.execute("UPDATE local_idle SET since=1", []).unwrap();
        wait_for_idle_count(&db, 0);
        let owned: i64 = db
            .query_row("SELECT COUNT(*) FROM local_loads", [], |row| row.get(0))
            .unwrap();
        assert_eq!(owned, 0, "relinquish the tag when renewal is unknown");
        assert!(
            unloads(&l.o).is_empty(),
            "expiry {expiry:?} cannot identify the copy"
        );
        assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
    }
}

#[test]
fn a_model_renewed_before_a_refused_launch_stays_loaded() {
    let l = local();
    let run = run_id(&l.start("say done", Some("auto")));
    assert_eq!(l.done(&run)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    l.o.state.lock().unwrap().loaded[0]["expires_at"] = json!("2030-01-01T00:00:00Z");

    // Memory blocks this launch before it acquires any model.
    l.w.memory(128.0, 20.0, "critical");
    let rejected = l.d.call(
        "task.create",
        json!({"repo":l.repo, "harness":"opencode-serve",
        "model":"ollama/qwen3-coder:30b-64k","prompt":"say done"}),
    );
    assert!(rejected["launch_error"]
        .as_str()
        .unwrap()
        .contains("critical memory pressure"));
    assert!(
        unloads(&l.o).is_empty(),
        "a launch that never acquired this copy cannot release it"
    );
    db.execute("UPDATE local_idle SET since=1", []).unwrap();
    wait_for_idle_count(&db, 0);
    assert!(unloads(&l.o).is_empty());
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
}

#[test]
fn a_model_renewed_outside_overseer_during_idle_is_left_alone() {
    let l = local_with_idle("750");
    let run = run_id(&l.start("say done", Some("auto")));
    assert_eq!(l.done(&run)["status"], "completed");
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    wait_for_idle_count(&db, 1);
    l.o.state.lock().unwrap().loaded[0]["expires_at"] = json!("2030-01-01T00:00:00Z");
    wait_for_idle_count(&db, 0);
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
    assert!(unloads(&l.o).is_empty());
}

fn _unused(_: &Path) {}

/// AC-277, AC-278 on OpenCode (the AC-139 shapes of `opencode-serve-fixture.js`): an edit that
/// asks in Ask-first mode plays one `agent_permission_required` and, once allowed, one completion.
/// OpenCode's question tool is always denied (every mode's rules), so a session that tries to ask
/// never waits on the owner and plays no reply line.
#[test]
fn opencode_permission_plays_one_line_and_its_denied_question_none() {
    let keys = ["agent_started", "agent_complete", "agent_permission_required", "agent_reply_required",
        "agent_sign_in_required", "agent_cannot_continue", "agent_failed", "agent_stopped_unexpectedly",
        "agents_need_attention", "swarm_initiated", "swarm_complete", "swarm_needs_attention"];
    let o = Ollama::start();
    o.install(ollama::qwen3_coder_30b()).install(ollama::qwen3_coder_30b_64k()).install(ollama::qwen25_coder_14b());
    o.state.lock().unwrap().loaded_size.insert("qwen3-coder:30b-64k".into(), 25_411_736_042);
    let w = World::new();
    let audio = w.file("audio.log");
    let fixture = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d = w.start(&o.url(), &[("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()), ("OVERSEER_AUDIO_NEED_WINDOW_MS", "300")]);
    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    std::fs::create_dir_all(pack.path().join("audio")).unwrap();
    let lines: Vec<String> = keys.iter().map(|k| format!("\"{k}\": \"audio/{k}.wav\"")).collect();
    std::fs::write(pack.path().join("audio-pack.json"),
        format!("{{\"schema\": 1, \"id\": \"synthetic\", \"label\": \"Synthetic pack\", \"lines\": {{{}}}}}", lines.join(","))).unwrap();
    for k in keys { std::fs::write(pack.path().join(format!("audio/{k}.wav")), b"RIFFsynthetic").unwrap(); }
    assert_eq!(d.call("audio.pack.select", json!({"source": "folder", "path": pack.path()}))["valid"], true);
    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let heard = || std::fs::read_to_string(&audio).unwrap_or_default().lines().map(str::to_string).collect::<Vec<_>>();
    let count = |lines: &[String], key: &str| lines.iter().filter(|l| *l == &format!("folder:{key}")).count();

    let c = d.call("task.create", json!({"repo": checkout, "harness": "opencode-serve", "permission_mode": "manual",
        "prompt": "write asked.txt hello; say done", "title": "ask first"}));
    let run = run_id(&c);
    let waiting = d.wait_status(&run, |s| s == "waiting_for_user", 20);
    std::thread::sleep(Duration::from_millis(1000));
    let lines = heard();
    assert_eq!(count(&lines, "agent_permission_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_reply_required"), 0, "{lines:?}");
    d.call("run.permission", json!({"run_id": run, "request_id": waiting["attention"]["request_id"], "allow": true}));
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    // Identical lines within 800 ms are one burst: let the first completion clear it.
    let deadline = Instant::now() + Duration::from_secs(5);
    while count(&heard(), "agent_complete") < 1 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(1000));

    let c = d.call("task.create", json!({"repo": checkout, "harness": "opencode-serve", "permission_mode": "auto",
        "prompt": "question; say done", "title": "denied question"}));
    let asked = run_id(&c);
    assert_eq!(d.wait_done(&asked, 30)["status"], "completed");
    let deadline = Instant::now() + Duration::from_secs(5);
    while count(&heard(), "agent_complete") < 2 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(500));
    let lines = heard();
    assert_eq!(count(&lines, "agent_started"), 2, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 2, "{lines:?}");
    assert_eq!(count(&lines, "agent_permission_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_reply_required"), 0, "a denied question never waits on the owner: {lines:?}");
    drop(d);
}

#[test]
fn local_overseer_is_a_first_choice_and_keeps_its_workers_local() {
    let l = local();
    let d = &l.d;
    let choice = json!({
        "account": "local-ollama",
        "harness": "opencode-serve",
        "model": "ollama/qwen3-coder:30b",
    });
    d.call("client.preferences.set", json!({"manual": choice}));
    assert_eq!(d.call("client.preferences.get", json!({}))["manual"], choice);
    d.call("repo.add", json!({"path": l.repo}));
    let (id, projects) = ask_for_projects(&l);
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0]["path"], json!(l.repo));
    assert_eq!(projects[0]["state"], "ready");
    let tool_for = |role: &str| {
        let token = d.call("overseer.token", json!({"run_id":id, "role":role}))["token"].clone();
        let tools = d.call("overseer.tools", json!({"token":token}));
        tools["tools"].as_array().unwrap().iter().find(|t| t["name"]=="start_agent").cloned()
    };
    let schema = tool_for("overseer").expect("flat delegation for small local models");
    assert_eq!(schema["inputSchema"]["required"], json!(["repo", "title", "prompt"]));
    assert!(tool_for("agent").is_none());
    d.call("auto.mode.set", json!({"enabled": true}));
    let ask = |route: Value| {
        let mut action = json!({
            "action":"start", "title":"Totals", "repo":l.repo,
            "prompt":"Read the deals from the example and report the total.; say ready;"
        });
        action.as_object_mut().unwrap().extend(route.as_object().unwrap().clone());
        d.try_call("overseer.propose", json!({"source":"ctl","actions":[action]}))
    };
    assert!(ask(json!({"harness":"claude"})).is_err());
    let proposed = ask(json!({"repo":"repo"})).unwrap();
    let session = d.call("overseer.session", json!({}));
    let action = &session["proposals"][0]["actions"][0];
    assert_eq!(action["repo"], json!(l.repo));
    assert_eq!(action["project"], projects[0]["id"]);
    assert_eq!(action["harness"], "opencode-serve", "{proposed}");
    assert_eq!(action["model"], choice["model"]);
    assert_eq!(action["permission_mode"], "manual");
    assert_eq!(action["profile_id"], "local-ollama");
    let answered = d.call("overseer.answer", json!({"id": proposed["proposal"], "yes":true}));
    let state = d.call("state", json!({}));
    let worker = &state["runs"][0];
    let prompt = state["tasks"].as_array().unwrap().iter().find(|t| t["id"] == worker["task_id"]).unwrap()["prompt"].as_str().unwrap();
    assert!(prompt.contains("current worktree"), "{prompt}");
    assert!(prompt.contains(r#"filePath="a.txt""#), "{prompt}");
    assert!(!prompt.contains("./a.txt"), "{prompt}");
    assert_eq!(worker["profile_id"], "local-ollama", "{answered}");
    assert_eq!(worker["harness"], "opencode-serve");
    let worker_id = worker["id"].as_str().unwrap();
    assert_eq!(l.done(worker_id)["status"], "completed");
    assert_eq!(l.kinds(worker_id, "local_model")[0]["base"], "qwen3-coder:30b");
}

fn ask_for_projects(l: &Local) -> (String, Vec<Value>) {
    let (id, prompt) = local_chat_prompt(l, "What projects can you see? Check file repo/a.txt; say hello;");
    let (_, rows) = prompt.split_once("Repositories (JSON):\n").expect("chat repository list");
    (id, serde_json::from_str(rows.lines().next().unwrap()).unwrap())
}

fn local_chat_prompt(l: &Local, text: &str) -> (String, String) {
    let d = &l.d;
    let message = d.call("overseer.send", json!({"surface":"ctl","text":text}));
    let id = message["run_id"].as_str().expect("local chat starts");
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let session = d.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            assert_eq!(session["run_id"], id);
            break;
        }
        assert!(Instant::now() < deadline, "{session}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(l.kinds(id, "usage")[0]["local"], true);

    let requests = l.asked_of_opencode();
    let turn = requests.iter().rev().find(|r| r["path"].as_str().is_some_and(|p| p.ends_with("/prompt_async"))).unwrap();
    let prompt = turn["body"]["parts"][0]["text"].as_str().unwrap();
    (id.to_owned(), prompt.to_owned())
}

#[test]
fn local_overseer_distinguishes_a_swarm_request_from_a_single_worker() {
    let l = local();
    l.d.call("client.preferences.set", json!({"manual":{
        "account":"local-ollama", "harness":"opencode-serve", "model":"ollama/qwen3-coder:30b"
    }}));
    let text = "Start a local Swarm in Atlas. Update the board and run tests.; say ready;";
    let (_, prompt) = local_chat_prompt(&l, text);
    assert!(prompt.contains("Use overseer_start_swarm for this request"));
    assert!(!prompt.contains("call overseer_start_agent directly"));
    assert!(prompt.contains(text), "keep the owner's full instruction");
}

#[test]
fn local_overseer_keeps_its_delegation_guide_when_chat_context_is_compacted() {
    let l = local();
    l.d.call("client.preferences.set", json!({"manual":{
        "account":"local-ollama", "harness":"opencode-serve", "model":"ollama/qwen3-coder:30b"
    }}));
    let text = format!("{}; say hello;", "Sample notes. ".repeat(2400));
    let (_, prompt) = local_chat_prompt(&l, &text);
    assert!(prompt.contains(&text));
    for tool in ["overseer_start_agent", "overseer_start_swarm"] {
        assert!(prompt.contains(tool), "missing {tool}");
    }
}

#[test]
fn local_overseer_does_not_guess_between_projects_with_the_same_name() {
    let l = local();
    let d = &l.d;
    let first = repo(&l._r.path().join("first/Studio"));
    let second = repo(&l._r.path().join("second/Studio"));
    let _unrelated = repo(&l._r.path().join("NeverAdded"));
    let worker = run_id(&l.start("say ready", None));
    assert_eq!(l.done(&worker)["status"], "completed");
    for path in [&l.repo, &first, &second] {
        d.call("repo.add", json!({"path":path}));
    }
    d.call("client.preferences.set", json!({"manual":{
        "account":"local-ollama", "harness":"opencode-serve", "model":"ollama/qwen3-coder:30b-64k"
    }}));
    let (_, rows) = ask_for_projects(&l);
    let paths: Vec<_> = rows.iter().map(|p| p["path"].clone()).collect();
    assert_eq!(paths, [json!(l.repo), json!(second), json!(first)]);
    let propose = |project: &Path| d.try_call("overseer.propose", json!({"source":"ctl","actions":[{
        "action":"start", "title":"Totals", "repo":project, "prompt":"Report the total; say ready;"
    }]}));
    let refusal = propose(Path::new("Studio")).unwrap_err();
    assert!(refusal.contains("which project"));
    assert!(refusal.contains(first.to_str().unwrap()) && refusal.contains(second.to_str().unwrap()));
    assert!(!refusal.contains(l.repo.to_str().unwrap()));
    assert_eq!(d.call("overseer.session", json!({}))["proposals"], json!([]));
    assert_eq!(propose(&first).unwrap()["state"], "open");
    let session = d.call("overseer.session", json!({}));
    assert_eq!(session["proposals"][0]["actions"][0]["repo"], json!(first));
}

#[test]
fn local_qwen_hybrid_uses_declared_attention_layers_when_metadata_is_sparse() {
    let l = local();
    let (tag, mut info) = ollama::model("qwen3.5:4b", "", 3973305013, "qwen3_5", 32, json!(4), 256, 4538986496, 262144, None, &["completion", "tools"]);
    info["model_info"] = json!({
        "general.architecture": "qwen3_5", "general.parameter_count": 4538986496_u64,
        "qwen3_5.block_count":32, "qwen3_5.context_length":262144, "qwen3_5.embedding_length":2560
    });
    l.o.install((tag, info));
    let fit = l.d.call("local.approve", json!({"tag":"qwen3.5:4b","context":16384}));
    let kv = 8 * 4 * 256 * 2 * 2 * 16384u64;
    assert_eq!(fit["bytes"], 3973305013u64 + kv + ollama::GIB);
}

#[test]
fn local_silent_turn_gives_an_honest_recovery_hint() {
    let l = local();
    let c = l.start("write sample.txt hello", Some("acceptEdits"));
    let run = run_id(&c);
    assert_eq!(l.done(&run)["status"], "completed");
    assert!(l.kinds(&run,"output").iter().any(|p| p["role"] == "system"
        && p["text"].as_str().unwrap_or("").contains("without a final reply")));
    assert!(l.kinds(&run,"output").iter().all(|p| p["role"] != "assistant"));
}

#[test]
fn local_agent_choice_before_the_first_run_bootstraps_only_the_local_profile() {
    let l = local();
    let d = &l.d;
    let pick = json!({"account":"local-ollama","harness":"opencode-serve","model":"ollama/qwen3.5:4b"});
    assert!(d.try_call("client.preferences.set",json!({"agent_manual":{"account":"system-opencode","harness":"opencode-serve","model":"ollama/test"}})).is_err());
    assert!(d.try_call("client.preferences.set",json!({"agent_manual":{"account":"local-ollama","harness":"opencode-serve","model":"cloud/test"}})).is_err());
    let defaults = d.call("client.preferences.set",json!({"agent_manual":pick}));
    assert_eq!(defaults["agent_manual"], pick);
    assert!(defaults["manual"].is_null());
}

#[test]
fn local_empty_response_with_no_work_is_not_a_success() {
    let l = local();
    let c = l.start("say", Some("manual"));
    let run = run_id(&c);
    assert_eq!(l.done(&run)["status"], "failed");
    assert!(l.kinds(&run, "error").iter().any(|p|
        p["message"].as_str().is_some_and(|m|m.contains("without a reply"))));
}

#[test]
fn failed_first_local_chat_cannot_be_retried_on_another_account() {
    let o = Ollama::start();
    o.install(ollama::qwen3_coder_30b());
    let w = World::new();
    let fixtures = repo_root().join("fixtures/fake-harness");
    let mut d = w.start(&o.url(), &[
        ("OVERSEER_OPENCODE_PATH", fixtures.join("opencode-serve-fixture.js").to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", fixtures.join("claude-fixture.js").to_str().unwrap()),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
    ]);
    let account = d.call("profile.create", json!({"name":"Alternate fixture","harness":"claude"}));
    let other = json!({"account":account["id"],"harness":"claude","model":""});
    let local = json!({"account":"local-ollama","harness":"opencode-serve","model":"ollama/qwen3-coder:30b"});
    let text = "Local draft 482; say restored;";
    d.call("client.preferences.set", json!({"manual":local}));
    w.memory(128.0, 100.0, "critical");
    let refused = d.try_call("overseer.send", json!({"text":text,"surface":"vscode","expected_route":local}));
    assert!(refused.unwrap_err().contains("critical memory pressure"));
    let session = d.call("overseer.session", json!({}));
    assert!(session["run_id"].is_null());
    let message = session["messages"].as_array().unwrap().iter().find(|m| m["text"]==text).unwrap();
    assert_eq!(message["source"], "owner");
    let retry = json!({"message_id":message["id"]});
    let db = rusqlite::Connection::open_with_flags(d.home.path().join("overseer.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let run_count = || db.query_row("SELECT count(*) FROM runs", [], |r| r.get::<_, i64>(0)).unwrap();
    let original = run_count();
    d.call("client.preferences.set", json!({"manual":other}));
    d.kill9();
    // An older daemon left unbound local attempts as ordinary owner messages.
    rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap()
        .execute("INSERT INTO overseer_messages(id,session_id,ts,source,text)
            VALUES('legacy',?1,?2,'owner','Earlier private draft')",
            rusqlite::params![session["id"].as_str(),message["ts"].as_i64()]).unwrap();
    w.memory(128.0, 115.2, "normal");
    d.spawn();
    for manual in [other.clone(), Value::Null] {
        d.call("client.preferences.set", json!({"manual":manual}));
        for id in [message["id"].clone(), json!("legacy")] {
            let rejected = d.try_call("overseer.retry", json!({"message_id":id}));
            assert!(rejected.unwrap_err().contains("local model"));
        }
        assert_eq!(run_count(), original);
        assert!(d.call("overseer.session", json!({}))["messages"].as_array().unwrap()
            .iter().any(|m| m["id"]==message["id"] && m["text"]==text));
    }
    let wait = |run: &str| {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let session = d.call("overseer.session", json!({}));
            assert_eq!(session["run_id"], run);
            if session["run_status"] == "completed" { break; }
            assert!(Instant::now() < deadline, "{session}");
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    // A different, deliberate send must not carry the local draft along.
    d.call("client.preferences.set", json!({"manual":other}));
    let cloud = d.call("overseer.send", json!({"surface":"vscode","expected_route":other,"text":"Separate question"}));
    wait(cloud["run_id"].as_str().unwrap());
    let cloud_turns = d.call("run.turns", json!({"run_id":cloud["run_id"]}));
    assert!(!cloud_turns.to_string().contains(text));
    assert!(!cloud_turns.to_string().contains("Earlier private draft"));
    d.call("client.preferences.set", json!({"manual":local}));
    let sent = d.call("overseer.retry", retry);
    let run = sent["run_id"].as_str().unwrap();
    wait(run);
    let profile: String = db.query_row("SELECT profile_id FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    assert_eq!(profile, "local-ollama");
    let turns = d.call("run.turns", json!({"run_id":run}));
    assert_eq!(turns[0]["prompt"].as_str().unwrap().matches(text).count(), 1);
    assert_eq!(run_count(), original + 2);
    let delivered: i64 = db.query_row(
        "SELECT COUNT(*) FROM overseer_messages WHERE id=?1 AND source='owner'",
        [message["id"].as_str().unwrap()], |r| r.get(0)).unwrap();
    assert_eq!(delivered, 1);
}
