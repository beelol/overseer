//! AC-315: at a usage limit with Continuity on, Overseer sends the next turn to another allowed
//! account of the same agent first, then down the Continuity order: Codex, Claude Code,
//! Antigravity, then local models. It never moves back up by itself.
//!
//! The limits are each pinned harness's exact usage-limit reply, played by
//! fixtures/fake-harness/recorded-account.js from fixtures/recorded-accounts/*/limit*.jsonl (the
//! README there cites the source of each line). Antigravity is agy 1.5.21's recorded ACP answers
//! (fixtures/transcripts/antigravity-acp/replay.js); local models are the Ollama and OpenCode
//! fixtures. No model, login or network: zero paid turns.

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use ollama::Ollama;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use world::*;

struct Lab {
    _w: World,
    _o: Ollama,
    d: Daemon,
    r: tempfile::TempDir,
    repo: PathBuf,
    /// Account id and its harness folder, by name.
    accounts: Vec<(&'static str, String, PathBuf)>,
}

const CODEX_A: &str = "Codex A";
const CODEX_B: &str = "Codex B";
const CLAUDE_C: &str = "Claude C";

fn lab(extra: &[(&str, &str)]) -> Lab {
    let w = World::new();
    let o = Ollama::start();
    for m in [ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()] {
        o.install(m);
    }
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let recorded = repo_root().join("fixtures/fake-harness/recorded-account.js").display().to_string();
    let opencode = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js").display().to_string();
    // agy 1.5.21's recorded answers; a file named `agy-signed-out` signs it out.
    let agy = r.path().join("agy");
    let at = r.path().display().to_string();
    std::fs::write(&agy, format!(r##"#!/bin/sh
case "$1" in
  --version) echo 1.5.21; exit 0 ;;
esac
if [ -e "{at}/agy-signed-out" ]; then export AGY_REPLAY_SIGNED_OUT=1; fi
AGY_REPLAY_LOG="{at}/agy-received" exec node "{f}" "$@"
"##, f = repo_root().join("fixtures/transcripts/antigravity-acp/replay.js").display())).unwrap();
    std::fs::set_permissions(&agy, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let system = r.path().join("system-home");
    std::fs::create_dir_all(&system).unwrap();
    let starts = r.path().join("starts.jsonl").display().to_string();
    let (agy_s, system_s) = (agy.display().to_string(), system.display().to_string());
    let mut env: Vec<(&str, &str)> = vec![
        ("OVERSEER_CLAUDE_PATH", recorded.as_str()), ("OVERSEER_CODEX_PATH", recorded.as_str()),
        ("OVERSEER_OPENCODE_PATH", opencode.as_str()), ("OVERSEER_ANTIGRAVITY_PATH", agy_s.as_str()),
        ("OVERSEER_GEMINI_PATH", "/nonexistent/gemini"),
        ("OVERSEER_TEST_SYSTEM_HOME", system_s.as_str()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "RECORDED_START_LOG"), ("RECORDED_START_LOG", starts.as_str()),
        ("OVERSEER_TEST_RETRY_BASE_MS", "100"), ("OVERSEER_TEST_RETRY_CAP_MS", "400"),
        ("OVERSEER_TEST_STALL_MS", "60000"),
    ];
    for (k, v) in extra {
        env.retain(|(name, _)| name != k);
        env.push((k, v));
    }
    let d = w.start(&o.url(), &env);
    d.call("auto.mode.set", json!({"enabled": false}));
    d.call("settings.set", json!({"values": {"enabled": true, "localFallbackEnabled": true}}));
    let mut accounts = Vec::new();
    for (name, provider, folder, recording) in [(CODEX_A, "openai", "codex", "personal-chatgpt"),
        (CODEX_B, "openai", "codex", "work-chatgpt"), (CLAUDE_C, "anthropic", "claude", "personal-claude")] {
        let created = d.call("account.create", json!({"provider": provider, "name": name, "group_id": "personal"}));
        let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(folder);
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("recorded-account.json"), json!({"recording": recording}).to_string()).unwrap();
        std::fs::write(home.join("mode"), "ok").unwrap();
        accounts.push((name, created["account"]["id"].as_str().unwrap().to_string(), home));
    }
    // The Mac's own Codex and Claude Code logins are off: only the accounts above and the Mac's
    // Antigravity sign-in can run anything.
    for id in ["system-claude", "system-codex"] {
        d.call("account.set_enabled", json!({"id": id, "enabled": false}));
    }
    Lab { _w: w, _o: o, d, r, repo, accounts }
}

impl Lab {
    fn id(&self, name: &str) -> String {
        self.accounts.iter().find(|a| a.0 == name).unwrap().1.clone()
    }
    /// How the account answers from now on: `ok` or `limit` (its recorded usage-limit reply).
    fn mode(&self, name: &str, mode: &str) {
        let home = &self.accounts.iter().find(|a| a.0 == name).unwrap().2;
        std::fs::write(home.join("mode"), mode).unwrap();
    }
    /// One line per Codex or Claude Code session process started.
    fn starts(&self) -> Vec<Value> {
        std::fs::read_to_string(self.r.path().join("starts.jsonl")).unwrap_or_default().lines()
            .filter_map(|l| serde_json::from_str(l).ok()).collect()
    }
    fn starts_since(&self, before: usize, harness: &str) -> usize {
        self.starts().into_iter().skip(before).filter(|s| s["harness"] == harness).count()
    }
    /// Prompts agy was sent.
    fn agy_prompts(&self) -> usize {
        std::fs::read_to_string(self.r.path().join("agy-received")).unwrap_or_default().lines()
            .filter(|l| l.contains("\"session/prompt\"")).count()
    }
    fn wait<T>(&self, what: &str, mut f: impl FnMut() -> Option<T>) -> T {
        let end = Instant::now() + Duration::from_secs(60);
        loop {
            if let Some(v) = f() { return v; }
            assert!(Instant::now() < end, "timed out waiting for {what}; runs {:?}", self.d.runs().iter()
                .map(|r| (r["id"].clone(), r["harness"].clone(), r["profile_id"].clone(), r["status"].clone(), r["exit_reason"].clone())).collect::<Vec<_>>());
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    /// A task on `name` whose first turn completed.
    fn task(&self, name: &str, harness: &str, title: &str) -> (String, Value) {
        let got = self.d.call("task.create", json!({"repo": self.repo, "harness": harness, "profile_id": self.id(name), "prompt": "say OK", "title": title}));
        let run = got["run"]["id"].as_str().unwrap().to_string();
        assert_eq!(self.d.wait_done(&run, 60)["status"], "completed", "the first turn");
        (run, got["task"]["id"].clone())
    }
    /// The handoff's chat event: its target, and the goal it carries (the task's first prompt).
    fn announced(&self, run: &str, profile: &str) -> Value {
        let event = self.d.events(run).into_iter().find(|e| e["kind"] == "handoff").expect("the handoff's chat line");
        assert_eq!(event["payload"]["target"]["profile_id"], profile, "{event}");
        assert_eq!(event["payload"]["record"]["goal"], "say OK", "the goal goes with it: {event}");
        event
    }
    fn task_runs(&self, task: &Value) -> Vec<Value> {
        self.d.runs().into_iter().filter(|r| &r["task_id"] == task).collect()
    }
    fn switches(&self, run: &str) -> Vec<Value> {
        self.d.events(run).into_iter().filter(|e| e["kind"] == "account_switch").map(|e| e["payload"].clone()).collect()
    }
    fn handoffs_from(&self, run: &str) -> Vec<Value> {
        self.d.call("continuity.handoffs", json!({}))["handoffs"].as_array().unwrap().iter()
            .filter(|h| h["predecessor"] == run).cloned().collect()
    }
    /// Waits until the run's next turn completed on `name`, in the same run (one thread).
    fn went_on(&self, run: &str, name: &str) -> Value {
        let id = self.id(name);
        self.wait(&format!("the next turn on {name}"), || {
            let r = self.d.run(run);
            (r["profile_id"] == id.as_str() && r["status"] == "completed").then_some(r)
        })
    }
    fn stop_all(&self) {
        for r in self.d.runs() {
            let _ = self.d.try_call("run.interrupt", json!({"run_id": r["id"]}));
        }
    }
}

fn workspace_of(run: &Value) -> Value {
    run["workspace_id"].clone()
}

/// A Codex task moves to another Codex account first; with every allowed Codex account exhausted it
/// continues on Claude Code; with Claude Code exhausted too, on Antigravity. Each move is one
/// continuation with its chat line, in the same task and workspace, and nothing goes back up.
#[test]
fn ac315_a_codex_task_moves_down_the_order_one_step_at_a_time() {
    let l = lab(&[]);
    let (run, task) = l.task(CODEX_A, "codex", "down the order");
    let workspace = workspace_of(&l.d.run(&run));

    // A's limit: Codex B, the same agent, first. Claude Code is not started.
    l.mode(CODEX_A, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let on_b = l.went_on(&run, CODEX_B);
    assert_eq!(on_b["harness"], "codex-app");
    assert_eq!(l.starts_since(before, "claude"), 0, "Claude Code started before Codex B was tried");
    let first = l.switches(&run);
    assert_eq!(first.len(), 1, "{first:?}");
    assert_eq!((&first[0]["reason"], &first[0]["to"]["profile_id"]), (&json!("limit"), &json!(l.id(CODEX_B))));

    // B's limit too, and A's still holds: Claude Code, in the same run and workspace, once.
    l.mode(CODEX_B, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let on_c = l.went_on(&run, CLAUDE_C);
    assert_eq!(on_c["harness"], "claude");
    assert_eq!(l.task_runs(&task).len(), 1, "one thread");
    assert_eq!(workspace_of(&on_c), workspace, "the same workspace");
    let switches = l.switches(&run);
    assert_eq!(switches.len(), 2, "exactly one more move: {switches:?}");
    let to_claude = &switches[1];
    assert_eq!((&to_claude["reason"], &to_claude["to"]["profile_id"], &to_claude["to"]["harness"]),
        (&json!("limit"), &json!(l.id(CLAUDE_C)), &json!("claude")), "{to_claude}");
    assert!(to_claude["line"].as_str().is_some_and(|line| line.contains("Claude C") && line.ends_with("its account reached its usage limit")), "{to_claude}");
    assert_eq!(l.starts_since(before, "claude"), 1, "one Claude Code turn, no retry loop");
    let codex_since = l.starts_since(before, "codex");
    assert_eq!(codex_since, 1, "only B's limited turn ran on Codex");

    // Claude C's limit: Antigravity, a handoff in the same task and workspace with the reason. The
    // Codex accounts are not taken again: nothing moves back up the order.
    l.mode(CLAUDE_C, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let handoff = l.wait("the move to Antigravity", || l.handoffs_from(&run).into_iter().next());
    assert_eq!(handoff["reason"], "quota_exhausted:anthropic", "{handoff}");
    let successor = l.d.run(handoff["successor"].as_str().unwrap());
    assert_eq!((successor["harness"].as_str(), successor["profile_id"].as_str()), (Some("antigravity"), Some("system-antigravity")), "{successor}");
    assert_eq!((&successor["task_id"], &successor["workspace_id"]), (&task, &workspace));
    l.wait("Antigravity's turn", || (l.agy_prompts() >= 1).then_some(()));
    l.announced(&run, "system-antigravity");
    l.wait("the successor to settle", || (!["queued", "starting", "running"].contains(&l.d.run(successor["id"].as_str().unwrap())["status"].as_str().unwrap_or(""))).then_some(()));
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(l.handoffs_from(&run).len(), 1, "exactly one continuation");
    assert_eq!(l.agy_prompts(), 1, "one Antigravity turn, no retry loop");
    assert_eq!(l.starts_since(before, "codex"), 0, "never back up to Codex");
    assert_eq!(l.starts_since(before, "claude"), 1, "only C's limited turn ran on Claude Code");
    l.stop_all();
}

/// A task starting on Claude Code skips Codex: it goes to Antigravity, and with Antigravity off,
/// to a local model. Codex accounts that are available are never used.
#[test]
fn ac315_a_claude_task_skips_codex_then_goes_to_antigravity_then_local() {
    let l = lab(&[]);
    let (run, task) = l.task(CLAUDE_C, "claude", "skips codex");
    l.mode(CLAUDE_C, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let handoff = l.wait("the move to Antigravity", || l.handoffs_from(&run).into_iter().next());
    let successor = l.d.run(handoff["successor"].as_str().unwrap());
    assert_eq!((successor["harness"].as_str(), &successor["task_id"]), (Some("antigravity"), &task), "{successor}");
    l.announced(&run, "system-antigravity");
    assert_eq!(l.starts_since(before, "codex"), 0, "Codex is earlier in the order");
    l.stop_all();

    // Antigravity off: the next agent is a local model.
    l.d.call("account.set_enabled", json!({"id": "system-antigravity", "enabled": false}));
    l.mode(CLAUDE_C, "ok");
    let (run, task) = l.task(CLAUDE_C, "claude", "goes local");
    l.mode(CLAUDE_C, "limit");
    let before = l.starts().len();
    let prompts = l.agy_prompts();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let handoff = l.wait("the move to a local model", || l.handoffs_from(&run).into_iter().next());
    assert_eq!(handoff["reason"], "quota_exhausted:anthropic", "{handoff}");
    let local = l.d.run(handoff["successor"].as_str().unwrap());
    assert_eq!((local["harness"].as_str(), &local["task_id"]), (Some("opencode-serve"), &task), "{local}");
    assert_eq!(local["workspace_id"], l.d.run(&run)["workspace_id"], "the same workspace");
    l.announced(&run, local["profile_id"].as_str().unwrap());
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(l.handoffs_from(&run).len(), 1, "exactly one continuation");
    assert_eq!((l.starts_since(before, "codex"), l.agy_prompts()), (0, prompts), "neither Codex nor the turned-off Antigravity");
    l.stop_all();
}

/// Excluded and turned-off accounts are never used; with nothing left in the order the limit
/// card shows and nothing moves. With Continuity off the card shows though accounts are available.
#[test]
fn ac315_nothing_left_or_continuity_off_shows_the_card_and_nothing_moves() {
    let l = lab(&[]);
    // B is excluded from Continuity, Claude C and Antigravity are off, local fallback is off.
    l.d.call("settings.set", json!({"values": {"excludedProfiles": [l.id(CODEX_B)], "localFallbackEnabled": false}}));
    l.d.call("account.set_enabled", json!({"id": l.id(CLAUDE_C), "enabled": false}));
    l.d.call("account.set_enabled", json!({"id": "system-antigravity", "enabled": false}));
    let (run, task) = l.task(CODEX_A, "codex", "nothing left");
    l.mode(CODEX_A, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let waiting = l.wait("the limit card", || {
        let w = l.d.call("continuity.ui", json!({}))["waiting"].as_array().unwrap().iter().find(|w| w["run_id"] == run.as_str()).cloned();
        w.filter(|w| w["kind"] == "quota" && w["limit"].is_object())
    });
    assert!(waiting["limit"]["choices"].is_object(), "{waiting}");
    std::thread::sleep(Duration::from_millis(1500));
    let r = l.d.run(&run);
    assert_eq!((r["status"].as_str(), r["profile_id"].as_str()), (Some("waiting_for_connection"), Some(l.id(CODEX_A).as_str())));
    assert!(l.switches(&run).is_empty() && l.handoffs_from(&run).is_empty(), "nothing moved");
    assert_eq!(l.task_runs(&task).len(), 1);
    assert!(l.starts().into_iter().skip(before).all(|s| s["mode"] == "limit"), "only A ran: {:?}", l.starts());
    assert_eq!(l.agy_prompts(), 0);
    l.stop_all();

    // Continuity off: everything is available again, and still nothing moves.
    l.d.call("settings.set", json!({"values": {"enabled": false, "excludedProfiles": [], "localFallbackEnabled": true}}));
    for id in [l.id(CLAUDE_C), "system-antigravity".to_string()] {
        l.d.call("account.set_enabled", json!({"id": id, "enabled": true}));
    }
    l.mode(CODEX_A, "ok");
    let (run, task) = l.task(CODEX_A, "codex", "continuity off");
    l.mode(CODEX_A, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.wait("the wait on the limit", || (l.d.run(&run)["status"] == "waiting_for_connection").then_some(()));
    std::thread::sleep(Duration::from_millis(1500));
    assert!(l.switches(&run).is_empty() && l.handoffs_from(&run).is_empty(), "Continuity off: nothing moved");
    assert_eq!(l.task_runs(&task).len(), 1);
    assert!(l.starts().into_iter().skip(before).all(|s| s["mode"] == "limit"), "only A ran");
    assert_eq!(l.agy_prompts(), 0);
    l.stop_all();
}

/// A daemon restart in the middle of a move (the turn waits at its limit, the move not made yet)
/// keeps exactly one continuation.
#[test]
fn ac315_a_restart_mid_move_keeps_one_continuation() {
    // The first look at a waiting limit comes after four seconds: the daemon is stopped before it.
    let mut l = lab(&[("OVERSEER_TEST_RETRY_BASE_MS", "4000"), ("OVERSEER_TEST_RETRY_CAP_MS", "4000")]);
    l.d.call("account.set_enabled", json!({"id": l.id(CODEX_B), "enabled": false}));
    let (run, task) = l.task(CODEX_A, "codex", "restart mid move");
    l.mode(CODEX_A, "limit");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.wait("the turn to wait at its limit", || (l.d.run(&run)["status"] == "waiting_for_connection").then_some(()));
    assert!(l.switches(&run).is_empty(), "moved before the restart");
    l.d.kill9();
    l.d.spawn();
    let on_c = l.went_on(&run, CLAUDE_C);
    assert_eq!(on_c["harness"], "claude");
    // And once more after the move: still one.
    l.d.kill9();
    l.d.spawn();
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(l.switches(&run).len(), 1, "exactly one move: {:?}", l.switches(&run));
    assert_eq!(l.task_runs(&task).len(), 1);
    assert_eq!(l.starts_since(before, "claude"), 1, "one Claude Code turn");
    assert_eq!(l.d.run(&run)["profile_id"], l.id(CLAUDE_C));
    l.stop_all();
}
