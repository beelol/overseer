//! Keeping the work going (Continuity, AC-84, AC-91 to AC-93, AC-96, AC-138 and the valve of
//! AC-140) against the real daemon, its real bridge and supervisors. Everything outside the
//! daemon is SYNTHETIC: the network and the memory are files, Ollama is a loopback server, and
//! Codex, Claude Code and OpenCode are fixtures that act out a script and fail on command
//! (fixtures/fake-harness/continuity-harness.js, opencode-serve-fixture.js). No model runs, no
//! account is used, and time is shortened: the first look at a waiting run is 100 ms away and
//! the backoff stops at 400 ms.

mod common;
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

struct Lab {
    w: World,
    o: Ollama,
    d: Daemon,
    _r: tempfile::TempDir,
    repo: PathBuf,
}

const ONLINE: &str = r#"{"system": "connected", "baseline": {"by_name": true, "by_ip": true}, "providers": {"openai": true, "anthropic": true}}"#;
const OFFLINE: &str = r#"{"system": "none"}"#;
const OPENAI_DOWN: &str = r#"{"system": "connected", "baseline": {"by_name": true, "by_ip": true}, "providers": {"openai": "connect", "anthropic": true}}"#;
const CLAUDE_DOWN: &str = r#"{"system": "connected", "baseline": {"by_name": true, "by_ip": true}, "providers": {"openai": true, "anthropic": "connect"}}"#;
const BOTH_DOWN: &str = r#"{"system": "connected", "baseline": {"by_name": true, "by_ip": true}, "providers": {"openai": "connect", "anthropic": "timeout"}}"#;

fn lab_with(models: Vec<(Value, Value)>) -> Lab {
    lab_in(models, &[])
}

fn lab_in(models: Vec<(Value, Value)>, more: &[(&str, &str)]) -> Lab {
    let o = Ollama::start();
    for m in models {
        o.install(m);
    }
    o.state.lock().unwrap().loaded_size.insert("qwen3-coder:30b-64k".into(), 25_411_736_042);
    let w = World::new();
    let harness = repo_root().join("fixtures/fake-harness/continuity-harness.js");
    let opencode = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let (control, log) = (w.file("harness.json"), w.file("harness.log"));
    std::fs::write(&control, "{}").unwrap();
    // The logins the desktop apps share are a folder of the test, never the user's own.
    let system = w.file("system-home");
    std::fs::create_dir_all(system.join(".codex")).unwrap();
    let mut env: Vec<(&str, &str)> = vec![("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap())];
    env.extend_from_slice(
        &[
            ("OVERSEER_CODEX_PATH", harness.to_str().unwrap()),
            ("OVERSEER_CLAUDE_PATH", harness.to_str().unwrap()),
            ("OVERSEER_OPENCODE_PATH", opencode.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CONTINUITY_FIXTURE,CONTINUITY_LOG"),
            ("CONTINUITY_FIXTURE", control.to_str().unwrap()),
            ("CONTINUITY_LOG", log.to_str().unwrap()),
            ("OVERSEER_TEST_RETRY_BASE_MS", "100"),
            ("OVERSEER_TEST_RETRY_CAP_MS", "400"),
            // Silence counts as a stall only after a minute, so that a slow start on a busy
            // machine is not taken for one; the stall test shortens it.
            ("OVERSEER_TEST_STALL_MS", "60000"),
        ],
    );
    env.retain(|(name, _)| !more.iter().any(|(k, _)| k == name));
    env.extend_from_slice(more);
    let d = w.start(&o.url(), &env);
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    Lab { w, o, d, _r: r, repo }
}

fn lab() -> Lab {
    lab_with(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()])
}

fn enable_twelve_line_audio(d: &Daemon) -> tempfile::TempDir {
    let keys = [
        "agent_started", "agent_complete", "agent_permission_required", "agent_reply_required",
        "agent_sign_in_required", "agent_cannot_continue", "agent_failed",
        "agent_stopped_unexpectedly", "agents_need_attention", "swarm_initiated",
        "swarm_complete", "swarm_needs_attention",
    ];
    let pack = tempfile::Builder::new().prefix("ovs-handoff-pack").tempdir_in("/tmp").unwrap();
    std::fs::create_dir_all(pack.path().join("audio")).unwrap();
    let lines = keys.iter().map(|key| format!("    \"{key}\": \"audio/{key}.wav\"")).collect::<Vec<_>>();
    std::fs::write(pack.path().join("audio-pack.json"), format!("{{\n  \"schema\": 1,\n  \"id\": \"handoff-test\",\n  \"label\": \"Handoff test\",\n  \"lines\": {{\n{}\n  }}\n}}", lines.join(",\n"))).unwrap();
    for key in keys {
        std::fs::write(pack.path().join(format!("audio/{key}.wav")), b"RIFFsynthetic").unwrap();
    }
    assert_eq!(d.call("audio.pack.select", json!({"source":"folder", "path":pack.path()}))["valid"], true);
    assert_eq!(d.call("audio.set", json!({"enabled":true}))["enabled"], true);
    pack
}

fn audio_lines(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path).unwrap_or_default().lines().map(str::to_string).collect()
}

fn wait_for_audio(path: &Path, key: &str) -> Vec<String> {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let lines = audio_lines(path);
        if lines.iter().any(|line| line == &format!("folder:{key}")) {
            return lines;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("timed out waiting for {key}: {:?}", audio_lines(path));
}

impl Lab {
    fn net(&self, text: &str) {
        self.w.net(serde_json::from_str(text).unwrap());
    }
    fn offline(&self) {
        self.net(OFFLINE);
        wait_conn(&self.d, "offline", |s| s["state"] == "offline");
    }
    fn online(&self) {
        self.net(ONLINE);
        wait_conn(&self.d, "online", |s| s["state"] == "online" && s["providers"]["openai"]["reachable"] == true);
    }
    /// How Codex and Claude Code behave from now on: ok, network, outage or stall.
    fn behave(&self, codex: &str, claude: &str) {
        write_whole(&self.w.file("harness.json"), &json!({"codex": codex, "claude": claude}).to_string());
    }
    fn start(&self, harness: &str, prompt: &str, mode: Option<&str>) -> Value {
        // These tests are about how work moves: their tasks let Overseer switch accounts (AC-322).
        // A task the owner starts directly keeps its account (ac315 below).
        let mut p = json!({"repo": self.repo, "harness": harness, "prompt": prompt, "title": prompt});
        if let Some(m) = mode {
            p["permission_mode"] = json!(m);
        }
        let c = self.d.call("task.create", p);
        assert_eq!(c["launch_error"], Value::Null, "{c}");
        c
    }
    fn until(&self, run: &str, what: &str, pred: impl Fn(&Value) -> bool) -> Value {
        let at = Instant::now();
        loop {
            let r = self.d.run(run);
            if pred(&r) {
                return r;
            }
            assert!(at.elapsed() < Duration::from_secs(30), "run {run} never was {what}: it is {} ({})", r["status"], r["exit_reason"]);
            std::thread::sleep(Duration::from_millis(30));
        }
    }
    fn status(&self, run: &str, status: &'static str) -> Value {
        self.until(run, status, move |r| r["status"] == status)
    }
    /// Every start of Codex or Claude Code, from the fixture's own log.
    fn starts(&self, who: &str) -> Vec<Value> {
        std::fs::read_to_string(self.w.file("harness.log")).unwrap_or_default().lines().map(|l| serde_json::from_str::<Value>(l).unwrap()).filter(|s| s["who"] == who).collect()
    }
    fn asked_of_opencode(&self) -> Vec<Value> {
        let log = self.d.home.path().join("profiles/local-ollama/data/opencode/fixture-requests.jsonl");
        std::fs::read_to_string(log).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }
    fn kinds(&self, run: &str, kind: &str) -> Vec<Value> {
        self.d.events(run).into_iter().filter(|e| e["kind"] == kind).map(|e| e["payload"].clone()).collect()
    }
    fn said(&self, run: &str, role: &str) -> Vec<String> {
        self.kinds(run, "output").iter().filter(|p| p["role"] == role).map(|p| p["text"].as_str().unwrap().to_string()).collect()
    }
    fn turns(&self, run: &str) -> Vec<Value> {
        self.d.call("run.turns", json!({"run_id": run})).as_array().unwrap().clone()
    }
    fn handoffs(&self) -> Vec<Value> {
        self.d.call("continuity.handoffs", json!({}))["handoffs"].as_array().unwrap().clone()
    }
    fn successor(&self, run: &str) -> String {
        let at = Instant::now();
        loop {
            if let Some(h) = self.handoffs().iter().find(|h| h["predecessor"] == run) {
                return h["successor"].as_str().unwrap().to_string();
            }
            assert!(at.elapsed() < Duration::from_secs(30), "run {run} was never handed off: {}", self.d.run(run));
            std::thread::sleep(Duration::from_millis(30));
        }
    }
    fn workspace(&self, created: &Value) -> PathBuf {
        ws_path(&self.d, created)
    }
    fn degraded(&self, net: &str, reason: &'static str) {
        self.net(net);
        wait_conn(&self.d, reason, is("degraded", reason));
    }
    /// Waits for something in the run's events.
    fn event(&self, run: &str, kind: &str, what: &str, pred: impl Fn(&Value) -> bool) -> Value {
        let at = Instant::now();
        loop {
            if let Some(e) = self.kinds(run, kind).into_iter().find(|e| pred(e)) {
                return e;
            }
            assert!(at.elapsed() < Duration::from_secs(20), "run {run} never had {what}: {:?}", self.kinds(run, kind));
            std::thread::sleep(Duration::from_millis(30));
        }
    }
    /// What the waiting run was offered instead of being moved.
    fn offers(&self, run: &str) -> Vec<Value> {
        self.event(run, "retry", "an offer", |r| r["offers"].as_array().is_some_and(|o| !o.is_empty()))["offers"].as_array().unwrap().clone()
    }
    fn set(&self, values: Value) {
        self.d.call("settings.set", json!({"values": values}));
    }
    /// A local agent in Auto, on the picked model or a named one.
    fn local(&self, prompt: &str, model: Option<&str>) -> Value {
        let mut p = json!({"repo": self.repo, "harness": "opencode-serve", "prompt": prompt, "title": prompt, "permission_mode": "auto"});
        if let Some(m) = model {
            p["model"] = json!(m);
        }
        self.d.call("task.create", p)
    }
    /// Sends a message and waits for its turn to end.
    fn follow_up(&self, run: &str, prompt: &str) -> Value {
        let n = self.turns(run).len();
        self.d.call("run.follow_up", json!({"run_id": run, "prompt": prompt}));
        self.until(run, "done with its next turn", |_| self.turns(run).len() > n);
        self.until(run, "done with its next turn", |r| !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap()))
    }
    /// Loads Ollama was asked for (unloads are not counted).
    fn loads(&self) -> Vec<String> {
        self.o.asked("/api/generate").into_iter().filter(|b| b["keep_alive"] != 0).map(|b| b["model"].as_str().unwrap().to_string()).collect()
    }
    /// Moves the way back's simulated clock on (it stands still otherwise) and makes one pass:
    /// how long each local run's way back has held (`held`) and each task's steady wait (`wait`).
    fn clock(&self, advance_ms: i64) -> Value {
        self.d.call("continuity.test_clock", json!({"advance_ms": advance_ms}))
    }
    /// How long the local run's way back has held, at the simulated time, after one pass.
    fn held(&self, local: &str) -> Option<i64> {
        self.clock(0)["held"][local].as_i64()
    }
    /// Waits until Overseer sees the local run's way back hold (the connection and the account's
    /// check), or no longer hold. The simulated clock does not move meanwhile.
    fn holding(&self, local: &str, holds: bool) {
        let at = Instant::now();
        while self.held(local).is_some() != holds {
            assert!(at.elapsed() < Duration::from_secs(20), "the way back of {local} never {}", if holds { "held" } else { "stopped holding" });
            std::thread::sleep(Duration::from_millis(30));
        }
    }
    /// The moves back from a local model to a cloud account.
    fn backs(&self) -> Vec<Value> {
        self.handoffs().into_iter().filter(|h| h["reason"] == "back_online").collect()
    }
    /// The task's steady wait before it leaves the local model.
    fn steady_wait(&self, task: &str) -> i64 {
        self.clock(0)["wait"][task].as_i64().unwrap_or_else(|| panic!("no steady wait for {task}"))
    }
    /// What Codex reported about an account's limits, as its session log keeps it.
    fn quota(&self, codex_home: &std::path::Path, used_percent: f64, limited: bool) {
        let day = codex_home.join("sessions/2026/09/26");
        std::fs::create_dir_all(&day).unwrap();
        let mut limits = json!({"primary": {"used_percent": used_percent, "window_minutes": 300, "resets_at": 1790413619}, "plan_type": "team"});
        if limited {
            limits["rate_limit_reached_type"] = json!("primary");
        }
        write_whole(&day.join("rollout-fixture.jsonl"), &format!("{}\n", json!({"type": "event_msg", "payload": {"type": "token_count", "rate_limits": limits}})));
    }
}

// ---------------------------------------------------------------- AC-92

#[test]
fn ac92_wait_and_retry_never_fail() {
    let l = lab();
    l.d.call("settings.set", json!({"values": {"enabled": false}}));
    l.offline();
    l.behave("network", "ok");
    let prompt = "write retried.txt hello after the wait; say done";
    let c = l.start("codex", prompt, None);
    let run = run_id(&c);

    // The turn failed on the connection: the run waits, it does not fail, and its message is kept.
    let r = l.status(&run, "waiting_for_connection");
    assert!(r["exit_reason"].as_str().unwrap().starts_with("the connection to OpenAI failed: stream disconnected"), "{r}");
    assert_eq!(r["ended_ms"], Value::Null);
    let turns = l.turns(&run);
    assert_eq!((turns.len(), turns[0]["status"].as_str(), turns[0]["prompt"].as_str()), (1, Some("waiting"), Some(prompt)));
    let parked = l.kinds(&run, "status").into_iter().find(|s| s["status"] == "waiting_for_connection").unwrap();
    assert_eq!(parked["message_kept"], true);
    let session = r["native_id"].as_str().unwrap().to_string();

    // It is looked at with a backoff, and nothing is sent while the connection is gone.
    std::thread::sleep(Duration::from_millis(2200));
    let checks: Vec<Value> = l.kinds(&run, "retry");
    assert!(checks.len() >= 4 && checks.iter().all(|c| c["sending"] == false && c["continuity"] == false), "{checks:?}");
    for (i, c) in checks.iter().enumerate() {
        let attempt = (i + 1) as u32;
        assert_eq!(c["attempt"], attempt);
        let plain = (100u64 << attempt).min(400) as f64;
        let next = c["next_in_ms"].as_f64().unwrap();
        assert!((plain * 0.8 - 1.0..=plain * 1.2 + 1.0).contains(&next), "attempt {attempt}: {next} ms is not {plain} ms within a fifth");
        assert_eq!(c["gives_up_after_hours"], 36);
    }
    assert_eq!(l.starts("codex").len(), 1, "Codex was not started again while offline");
    assert_eq!(l.d.call("continuity.waits", json!({}))["waits"][0]["run_id"], run.as_str());

    // The connection returns: the same turn is sent once, through the harness's own resume.
    l.behave("ok", "ok");
    l.net(ONLINE);
    let done = l.status(&run, "completed");
    assert_eq!(done["native_id"], session.as_str());
    let starts = l.starts("codex");
    assert_eq!(starts.len(), 2, "exactly one more start");
    assert_eq!(starts[1]["prompt"], prompt, "the message that was kept");
    assert_eq!((starts[1]["method"].as_str(), starts[1]["session"].as_str()), (Some("thread/resume"), Some(session.as_str())), "through Codex's own resume");
    let turns = l.turns(&run);
    assert_eq!((turns.len(), turns[0]["status"].as_str()), (1, Some("completed")), "no second turn");
    assert_eq!(l.kinds(&run, "turn_started").len(), 1);
    assert_eq!(l.kinds(&run, "retry").iter().filter(|c| c["sending"] == true).count(), 1);
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("retried.txt")).unwrap(), "hello after the wait\n");
    assert_eq!(l.said(&run, "assistant"), ["codex fixture: done (retried.txt)"]);
    assert!(l.d.call("continuity.waits", json!({}))["waits"].as_array().unwrap().is_empty());

    // A retry that fails again goes back to waiting, with the next delay.
    l.behave("network", "ok");
    let c2 = l.start("codex", "say again", None);
    let run2 = run_id(&c2);
    l.status(&run2, "waiting_for_connection");
    let at = Instant::now();
    while l.starts("codex").iter().filter(|s| s["prompt"] == "say again").count() < 3 {
        assert!(at.elapsed() < Duration::from_secs(10), "while online a failed turn is tried again: {:?}", l.kinds(&run2, "retry"));
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(l.turns(&run2).len(), 1);
    // Stop ends the wait; nothing is started afterwards. Offline, Continuity starts nothing.
    // `continuity.waits` takes the lock every scheduler pass holds, so once it answers no pass
    // begun while online is still deciding; a retry one already started ends (the network still
    // fails) and parks again. Then the run is certainly waiting, and stays so.
    l.offline();
    l.d.call("continuity.waits", json!({}));
    l.until(&run2, "waiting in Continuity", |r| r["status"] == "waiting_for_connection");
    assert!(l.d.call("continuity.waits", json!({}))["waits"].as_array().unwrap().iter().any(|w| w["run_id"] == run2.as_str()));
    l.d.call("run.interrupt", json!({"run_id": run2}));
    let stopped = l.d.run(&run2);
    assert_eq!((stopped["status"].as_str(), stopped["exit_reason"].as_str()), (Some("interrupted"), Some("stopped by the user while waiting")));
    let n = l.starts("codex").len();
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(l.starts("codex").len(), n);

    // After 36 hours without a connection the run fails with the reason, keeps its message, and
    // offers to try again.
    l.offline();
    let c3 = l.start("codex", "write late.txt better late; say done", None);
    let run3 = run_id(&c3);
    l.status(&run3, "waiting_for_connection");
    l.d.call("continuity.test_age", json!({"run_id": run3, "by_ms": 36 * 3_600_000 - 5_000}));
    assert_eq!(l.d.run(&run3)["status"], "waiting_for_connection", "five seconds before the limit it still waits");
    let aged = l.d.call("continuity.test_age", json!({"run_id": run3, "by_ms": 10_000}))["run"].clone();
    assert_eq!((aged["status"].as_str(), aged["exit_reason"].as_str()), (Some("failed"), Some("no connection for 36 hours")));
    assert_eq!(aged["attention"], json!({"kind": "connection", "reason": "no connection for 36 hours", "message_kept": true, "turn": l.turns(&run3)[0]["id"], "actions": ["retry_now", "use_local"]}));
    l.behave("ok", "ok");
    l.online();
    l.d.call("run.retry_now", json!({"run_id": run3}));
    assert_eq!(l.status(&run3, "completed")["attention"], Value::Null);
    assert!(l.workspace(&c3).join("late.txt").exists());
    assert_eq!(l.turns(&run3).len(), 1);

    // "Use a local model now": with Continuity off the move is offered, and made at the user's word.
    l.offline();
    l.behave("network", "ok");
    let c4 = l.start("codex", "write now.txt local at once; say done", None);
    let run4 = run_id(&c4);
    l.status(&run4, "waiting_for_connection");
    assert_eq!(l.offers(&run4), vec![json!({"to": "local", "label": "qwen3-coder:30b", "account": null, "mode": "auto", "difference": null})]);
    assert!(l.handoffs().is_empty() && l.loads().is_empty(), "nothing moved and nothing was loaded on its own");
    let moved = l.d.call("run.handoff", json!({"run_id": run4, "to": "local"}));
    let next = moved["successor"]["id"].as_str().unwrap().to_string();
    assert_eq!(l.status(&next, "completed")["harness"], "opencode-serve");
    assert_eq!(std::fs::read_to_string(l.workspace(&c4).join("now.txt")).unwrap(), "local at once\n");
    // One thread: the switch card, by the owner, and no line about a move.
    assert!(l.said(&run4, "system").is_empty() && l.said(&next, "system").is_empty(), "{:?}", l.said(&run4, "system"));
    assert_eq!(l.event(&next, "account_switch", "the owner's switch to the local model", |_| true)["reason"], "owner");
    assert_eq!(l.d.run(&run4)["status"], "handed_off");
    // New agents started offline are local ones.
    assert_eq!(l.d.call("continuity.status", json!({}))["new_agents"]["local_only"], true);
}

// ---------------------------------------------------------------- AC-280

#[test]
fn ac280_exhausted_recovery_needs_the_owner_and_plays_cannot_continue() {
    let audio_root = tmp();
    let audio_log = audio_root.path().join("audio.log");
    let l = lab_in(
        vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()],
        &[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())],
    );
    let _audio_pack = enable_twelve_line_audio(&l.d);
    l.d.call("settings.set", json!({"values": {"enabled": false}}));
    l.offline();
    l.behave("network", "ok");

    let created = l.start("codex", "write blocked.txt recovered; say done", None);
    let run = run_id(&created);
    l.status(&run, "waiting_for_connection");
    let recovering_audio = audio_lines(&audio_log);
    assert!(!recovering_audio.iter().any(|line| line == "folder:agent_cannot_continue"), "active recovery stays silent");
    assert!(!recovering_audio.iter().any(|line| line == "folder:agent_failed"), "a recoverable turn failure is not a terminal task failure: {recovering_audio:?}");

    let aged = l.d.call("continuity.test_age", json!({"run_id": run, "by_ms": 36 * 3_600_000 + 10_000}))["run"].clone();
    assert_eq!((aged["status"].as_str(), aged["exit_reason"].as_str()), (Some("failed"), Some("no connection for 36 hours")));
    assert_eq!(aged["attention"], json!({"kind": "connection", "reason": "no connection for 36 hours", "message_kept": true, "turn": l.turns(&run)[0]["id"], "actions": ["retry_now", "use_local"]}));
    let terminal = l.kinds(&run, "status").into_iter().find(|payload| payload["status"] == "failed").expect("terminal failed status");
    assert_eq!(terminal["need"], "blocked", "the exhausted recovery is a semantic owner need: {terminal}");
    let waits = l.d.call("continuity.waits", json!({}))["waits"].as_array().unwrap().clone();
    let expired = waits.iter().find(|wait| wait["run_id"] == run).expect("expired recovery remains visible");
    assert_eq!(expired["note"], "expired");
    assert!(expired["reason"].as_str().is_some_and(|reason| reason.starts_with("the connection to OpenAI failed: stream disconnected")), "{expired}");
    let heard = wait_for_audio(&audio_log, "agent_cannot_continue");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_cannot_continue").count(), 1, "{heard:?}");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_failed").count(), 0, "blocked recovery is not generic failure: {heard:?}");

    l.behave("ok", "ok");
    l.online();
    l.d.call("run.retry_now", json!({"run_id": run}));
    assert_eq!(l.status(&run, "completed")["attention"], Value::Null);
    assert!(l.workspace(&created).join("blocked.txt").exists());
    assert!(l.d.call("continuity.waits", json!({}))["waits"].as_array().unwrap().is_empty());
}

/// AC-283 mixed blocked/permission needs: an exhausted Continuity blocker and a live harness
/// permission from distinct top-level agents share one playback batch, so the plural replaces both
/// individual lines.
#[test]
fn ac283_blocked_recovery_and_permission_play_one_plural_line() {
    let audio_root = tmp();
    let audio_log = audio_root.path().join("audio.log");
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let l = lab_in(
        vec![ollama::qwen3_coder_30b()],
        &[
            ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
            ("OVERSEER_AUDIO_NEED_WINDOW_MS", "1200"),
            ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
            ("FIXTURE_MODE", "permission"),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "CONTINUITY_FIXTURE,CONTINUITY_LOG,FIXTURE_MODE"),
        ],
    );
    let _audio_pack = enable_twelve_line_audio(&l.d);
    l.d.call("settings.set", json!({"values": {"enabled": false}}));
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    l.behave("network", "ok");

    let blocked = run_id(&l.start("codex", "wait for the connection", None));
    l.status(&blocked, "waiting_for_connection");
    let permission = run_id(&l.start("claude", "ask before writing", None));
    l.status(&permission, "waiting_for_user");
    let aged = l.d.call("continuity.test_age",
        json!({"run_id": blocked, "by_ms": 36 * 3_600_000 + 10_000}))["run"].clone();
    assert_eq!(aged["status"], "failed");
    assert_eq!(l.kinds(&blocked, "status").into_iter()
        .find(|payload| payload["status"] == "failed").unwrap()["need"], "blocked");

    let lines = wait_for_audio(&audio_log, "agents_need_attention");
    assert_eq!(lines.iter().filter(|line| *line == "folder:agents_need_attention").count(), 1,
        "{lines:?}");
    assert_eq!(lines.iter().filter(|line| *line == "folder:agent_permission_required").count(), 0,
        "plural replaces the permission line: {lines:?}");
    assert_eq!(lines.iter().filter(|line| *line == "folder:agent_cannot_continue").count(), 0,
        "plural replaces the blocked line: {lines:?}");
    l.d.call("run.interrupt", json!({"run_id": permission}));
    l.d.call("run.interrupt", json!({"run_id": blocked}));
}

#[test]
fn ac280_all_account_quota_routes_exhausted_need_the_owner_once() {
    let fixture = tmp();
    let claude_mode = fixture.path().join("claude-mode");
    std::fs::write(&claude_mode, "goal-account-quota").unwrap();
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let audio_root = tmp();
    let audio_log = audio_root.path().join("audio.log");
    let l = lab_in(
        vec![],
        &[
            ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
            ("CLAUDE_FIXTURE_MODE_FILE", claude_mode.to_str().unwrap()),
            ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "CONTINUITY_FIXTURE,CONTINUITY_LOG,CLAUDE_FIXTURE_MODE_FILE",
            ),
        ],
    );
    let _audio_pack = enable_twelve_line_audio(&l.d);
    l.online();
    l.behave("quota", "ok");

    // Every allowed route is exhausted: no other Codex account, Claude Code turned off and no local
    // model (AC-315), so the Codex run itself waits.
    l.d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    let created = l.start("codex", "say quota recovery", None);
    let first = run_id(&created);
    let claude_run = first.clone();
    let waiting = l.status(&claude_run, "waiting_for_connection");
    assert!(waiting["exit_reason"].as_str().is_some_and(|reason| reason.contains("usage limit")), "{waiting}");
    let waiting_event = l.kinds(&claude_run, "status").into_iter()
        .find(|payload| payload["status"] == "waiting_for_connection").expect("ordered wait event");
    assert_eq!((waiting_event["kind"].as_str(), waiting_event["provider"].as_str()),
        (Some("quota"), Some("openai")), "the live UI does not need an inventory race to name quota");
    let live_wait = l.d.call("continuity.ui", json!({}))["waiting"].as_array().unwrap().iter()
        .find(|wait| wait["run_id"] == claude_run).cloned().expect("quota wait is visible");
    assert_eq!(live_wait["kind"], "quota");
    assert!(!audio_lines(&audio_log).iter().any(|line| line == "folder:agent_cannot_continue"),
        "active quota recovery and route selection stay silent");

    let aged = l.d.call("continuity.test_age", json!({"run_id": claude_run, "by_ms": 36 * 3_600_000 + 10_000}))["run"].clone();
    let reason = "no allowed account or local model could continue for 36 hours";
    assert_eq!((aged["status"].as_str(), aged["exit_reason"].as_str()), (Some("failed"), Some(reason)));
    assert_eq!(aged["attention"], json!({"kind": "quota", "reason": reason, "message_kept": true,
        "turn": l.turns(&claude_run)[0]["id"], "actions": ["accounts", "local_models", "retry_now"]}));
    let terminal = l.kinds(&claude_run, "status").into_iter().find(|payload| payload["status"] == "failed").expect("terminal blocked status");
    assert_eq!(terminal["need"], "blocked");
    let expired = l.d.call("continuity.ui", json!({}))["waiting"].as_array().unwrap().iter()
        .find(|wait| wait["run_id"] == claude_run).cloned().expect("expired quota wait remains visible");
    assert_eq!((expired["kind"].as_str(), expired["note"].as_str(), expired["reason"].as_str()),
        (Some("quota"), Some("expired"), Some(reason)));
    let heard = wait_for_audio(&audio_log, "agent_cannot_continue");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_cannot_continue").count(), 1, "{heard:?}");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_failed").count(), 0, "{heard:?}");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_sign_in_required").count(), 0, "{heard:?}");
    assert!(l.handoffs().is_empty() && l.starts("claude").is_empty(), "nothing left to move to");
    l.d.call("run.interrupt", json!({"run_id": claude_run}));
    let stopped = l.d.run(&claude_run);
    assert_eq!((stopped["status"].as_str(), stopped["attention"].is_null()), (Some("interrupted"), true),
        "Stop dismisses the expired durable wait and its Needs You item");
    assert!(l.d.call("continuity.waits", json!({}))["waits"].as_array().unwrap().is_empty());
}

#[test]
fn ac280_persistent_memory_pressure_needs_the_owner_once() {
    let audio_root = tmp();
    let audio_log = audio_root.path().join("audio.log");
    let l = lab_in(
        vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()],
        &[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())],
    );
    let _audio_pack = enable_twelve_line_audio(&l.d);
    l.o.machine(&l.w.file("memory.json"), 128.0, 12.8);

    let prompt = "write memory-before.txt one; sleep 3; write memory-after.txt two; say done";
    let created = l.local(prompt, None);
    let run = run_id(&created);
    l.until(&run, "at work", |_| l.workspace(&created).join("memory-before.txt").exists());
    l.o.others(12.8, "critical");
    let waiting = l.status(&run, "waiting_for_memory");
    assert_eq!(waiting["exit_reason"], "the system reported critical memory pressure; the local model was unloaded");
    assert!(!audio_lines(&audio_log).iter().any(|line| line == "folder:agent_cannot_continue"),
        "active memory recovery stays silent");

    let refused = l.local("write queued-during-pressure.txt no; say done", None);
    assert!(refused["launch_error"].as_str().unwrap().contains("critical memory pressure"), "{refused}");
    let refused_audio = wait_for_audio(&audio_log, "agent_failed");
    assert!(!refused_audio.iter().any(|line| line == "folder:agent_cannot_continue"),
        "an immediately refused local launch is not a durable owner blocker");
    std::fs::write(&audio_log, "").unwrap();

    let aged = l.d.call("continuity.test_age", json!({"run_id": run, "by_ms": 36 * 3_600_000 + 10_000}))["run"].clone();
    let reason = "memory pressure stayed critical for 36 hours";
    assert_eq!((aged["status"].as_str(), aged["exit_reason"].as_str()), (Some("failed"), Some(reason)));
    assert_eq!(aged["attention"], json!({"kind": "memory", "reason": reason, "message_kept": true,
        "turn": l.turns(&run)[0]["id"], "actions": ["retry_now"]}));
    let terminal = l.kinds(&run, "status").into_iter()
        .find(|payload| payload["status"] == "failed").expect("terminal blocked status");
    assert_eq!(terminal["need"], "blocked");
    let expired = l.d.call("continuity.ui", json!({}))["waiting"].as_array().unwrap().iter()
        .find(|wait| wait["run_id"] == run).cloned().expect("expired memory wait remains visible");
    assert_eq!((expired["kind"].as_str(), expired["note"].as_str(), expired["reason"].as_str()),
        (Some("memory"), Some("expired"), Some(reason)));
    let heard = wait_for_audio(&audio_log, "agent_cannot_continue");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_cannot_continue").count(), 1, "{heard:?}");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_failed").count(), 0, "{heard:?}");

    l.o.others(12.8, "normal");
    l.d.call("run.retry_now", json!({"run_id": run}));
    assert_eq!(l.status(&run, "completed")["attention"], Value::Null);
    assert!(l.workspace(&created).join("memory-after.txt").exists());
    assert!(l.d.call("continuity.waits", json!({}))["waits"].as_array().unwrap().is_empty());
    assert_eq!(audio_lines(&audio_log).iter().filter(|line| *line == "folder:agent_cannot_continue").count(), 1,
        "retry and completion never replay the blocker cue");
}

#[test]
fn ac280_required_tool_recovers_or_needs_the_owner_once() {
    let w = World::new();
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let trace = w.file("required-tools-trace.txt");
    let mode = w.file("tool-mode.txt");
    let audio_log = w.file("audio.log");
    std::fs::write(&mode, "missing").unwrap();
    let codex = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let d = w.start(&no_ollama(), &[
        ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_TRACE_FILE,FIXTURE_TOOL_MODE_FILE"),
        ("FIXTURE_MODE", "managed-delegation"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
        ("FIXTURE_TOOL_MODE_FILE", mode.to_str().unwrap()),
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_TEST_RETRY_BASE_MS", "100"),
        ("OVERSEER_TEST_RETRY_CAP_MS", "400"),
    ]);
    let _audio_pack = enable_twelve_line_audio(&d);
    let wait_for = |run: &str, status: &str| {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let current = d.run(run);
            if current["status"] == status { break current; }
            assert!(Instant::now() < deadline, "run {run} never reached {status}: {current}");
            std::thread::sleep(Duration::from_millis(20));
        }
    };

    // A transient environment failure is active recovery, not an owner alert. Restoring the
    // required tool lets the exact preserved work complete without a replacement run or model turn.
    let recovering = run_id(&d.call("task.create", json!({"repo":repo,
        "harness":"codex-app","model":"gpt-6-sol","effort":"medium","prompt":"browser check",
        "required_tools":["browser/navigate"]})));
    let waiting = wait_for(&recovering, "waiting_for_connection");
    assert_eq!(waiting["exit_reason"], "required tool unavailable: browser/navigate");
    let active = d.call("continuity.ui", json!({}))["waiting"].as_array().unwrap().iter()
        .find(|wait| wait["run_id"] == recovering).cloned().expect("environment wait visible");
    assert_eq!((active["kind"].as_str(), active["reason"].as_str()),
        (Some("environment"), Some("required tool unavailable: browser/navigate")));
    assert!(!audio_lines(&audio_log).iter().any(|line| line == "folder:agent_cannot_continue"),
        "active tool recovery stays silent");
    std::fs::write(&mode, "available").unwrap();
    d.call("run.retry_now", json!({"run_id":recovering}));
    assert_eq!(d.wait_done(&recovering, 15)["status"], "completed");
    assert!(!audio_lines(&audio_log).iter().any(|line| line == "folder:agent_cannot_continue"),
        "automatic recovery never announces a blocker");

    // Persistent unavailability becomes one actionable owner need with the exact missing tool.
    std::fs::write(&mode, "missing").unwrap();
    let blocked = run_id(&d.call("task.create", json!({"repo":repo,
        "harness":"codex-app","model":"gpt-6-sol","effort":"medium","prompt":"browser check again",
        "required_tools":["browser/navigate"]})));
    wait_for(&blocked, "waiting_for_connection");
    let aged = d.call("continuity.test_age", json!({"run_id":blocked,"by_ms":36 * 3_600_000 + 10_000}))["run"].clone();
    let reason = "required tool stayed unavailable for 36 hours: browser/navigate";
    assert_eq!((aged["status"].as_str(), aged["exit_reason"].as_str()), (Some("failed"), Some(reason)));
    let turn = d.call("run.turns", json!({"run_id":blocked})).as_array().unwrap()[0]["id"].clone();
    assert_eq!(aged["attention"], json!({"kind":"environment","reason":reason,"message_kept":true,
        "turn":turn,"actions":["retry_now"]}));
    let terminal = d.events(&blocked).into_iter().find(|event|
        event["kind"] == "status" && event["payload"]["status"] == "failed").expect("terminal blocked status");
    assert_eq!(terminal["payload"]["need"], "blocked");
    let heard = wait_for_audio(&audio_log, "agent_cannot_continue");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_cannot_continue").count(), 1, "{heard:?}");
    assert_eq!(heard.iter().filter(|line| *line == "folder:agent_failed").count(), 0, "{heard:?}");
}

// ---------------------------------------------------------------- AC-91

#[test]
fn ac91_transition_to_local_when_offline() {
    let l = lab();
    l.offline();
    l.behave("network", "ok");
    let prompt = "write handoff.txt hello from local; say done";
    let at = Instant::now();
    let c = l.start("codex", prompt, None);
    let first = run_id(&c);
    let next = l.successor(&first);
    let took = at.elapsed();
    assert!(took < Duration::from_secs(30), "the local run started {took:?} after the turn failed");

    // The successor is a local run in the same task and the same worktree.
    let done = l.status(&next, "completed");
    let before = l.d.run(&first);
    assert_eq!((done["harness"].as_str(), done["model"].as_str(), done["profile_id"].as_str()), (Some("opencode-serve"), Some("ollama/qwen3-coder:30b-64k"), Some("local-ollama")));
    assert_eq!((done["task_id"].clone(), done["workspace_id"].clone()), (before["task_id"].clone(), before["workspace_id"].clone()));
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("handoff.txt")).unwrap(), "hello from local\n");
    // The predecessor was handed off; it did not fail.
    assert_eq!((before["status"].as_str(), before["exit_reason"].as_str()), (Some("handed_off"), Some(format!("handed off to {next} (offline)").as_str())));
    assert!(before["ended_ms"].is_i64());
    assert!(!l.kinds(&first, "status").iter().any(|s| s["status"] == "failed"));
    assert_eq!(l.handoffs(), vec![json!({"predecessor": first, "successor": next, "reason": "offline", "at_ms": l.handoffs()[0]["at_ms"], "stay": false, "offered_ms": null, "one_thread": true})]);

    // One thread, like an account switch: only the Continuity card "Switched
    // this agent to …" on the local run, no "Transitioning" or "Continued from" line in either chat.
    assert!(l.said(&first, "system").is_empty() && l.said(&next, "system").is_empty(), "{:?} {:?}", l.said(&first, "system"), l.said(&next, "system"));
    let card = l.event(&next, "account_switch", "the switch to the local model", |_| true);
    assert_eq!((card["reason"].as_str(), card["why"].as_str(), card["to"]["harness"].as_str(), card["to"]["profile_id"].as_str(), card["same_run"].clone(), card.get("back")),
        (Some("offline"), Some("the connection was lost"), Some("opencode-serve"), Some("local-ollama"), json!(false), None));
    assert_eq!(l.kinds(&first, "account_switch").len(), 0, "the card is in the local run's first turn");
    let h = &l.kinds(&next, "handoff")[0];
    assert_eq!(h["one_thread"], true);
    assert_eq!((h["predecessor"].as_str(), h["reason"].as_str(), h["target"]["to"].as_str(), h["connection"]["state"].as_str()), (Some(first.as_str()), Some("offline"), Some("local"), Some("offline")));
    assert_eq!(l.kinds(&first, "handoff")[0]["successor"], next.as_str());
    assert_eq!(l.said(&next, "assistant"), ["done"]);

    // The handoff prompt is built from the record.
    let sent = l.asked_of_opencode().into_iter().find(|r| r["path"].as_str().is_some_and(|p| p.ends_with("/prompt_async"))).unwrap();
    let text = sent["body"]["parts"][0]["text"].as_str().unwrap();
    assert!(text.starts_with(&format!("You are continuing a task another agent started; its model became unreachable.\nTask: {prompt}\n")), "{text}");
    assert!(text.contains(&format!("working tree {}", l.workspace(&c).display())) && text.contains("Do not change branches."));
    assert!(text.contains("The previous agent had not reported anything yet.") && text.ends_with("do not redo finished work."));
    // AC-328: Codex in its sandbox with no prompts is Auto, so the local run is Auto too: no edit
    // or command rule asks (questions still go nowhere).
    let session = l.asked_of_opencode().into_iter().find(|r| r["method"] == "POST" && r["path"] == "/session").unwrap();
    let rule = |p: &str| session["body"]["permission"].as_array().unwrap().iter().find(|r| r["permission"] == p).map(|r| r["action"].clone());
    assert_eq!((rule("edit"), rule("bash"), rule("question")), (None, None, Some(json!("deny"))));
    // One writer at a time: Codex had ended before the local run was launched.
    assert_eq!(l.starts("codex").len(), 1);
    let ws = l.d.call("state", json!({}))["workspaces"].as_array().unwrap().iter().find(|w| w["id"] == done["workspace_id"]).cloned().unwrap();
    assert_eq!(ws["owner_run_id"], Value::Null, "the worktree is free again when the work is done");
    // The model passed the guard and was loaded under the watchdog.
    assert_eq!(l.kinds(&next, "local_model")[0]["auto"], true);
    assert_eq!(l.loads().len(), 1);
    // A message to the agent that handed off goes to the agent that has the work now.
    let turn = l.d.call("run.follow_up", json!({"run_id": first, "prompt": "write again.txt more; say done"}));
    assert_eq!(turn["run_id"], next.as_str(), "{turn}");
    l.until(&next, "done with the message", |r| r["status"] == "completed" && l.turns(&next).len() == 2);
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("again.txt")).unwrap(), "more\n");
    assert_eq!(l.turns(&first).len(), 1, "the handed-off agent got no turn of its own");

    // A read-only Codex run becomes Plan only, and changes nothing.
    let c = l.start("codex", "write never.txt nope; say blocked", Some("read-only"));
    let next = l.successor(&run_id(&c));
    assert_eq!(l.status(&next, "completed")["harness"], "opencode-serve");
    assert!(!l.workspace(&c).join("never.txt").exists());
    assert_eq!(l.asked_of_opencode().iter().filter(|r| r["method"] == "POST" && r["path"] == "/session").next_back().unwrap()["body"]["agent"], "plan");

    // A Claude Code run in Ask first keeps asking on the local model (AC-138).
    l.behave("ok", "network");
    let c = l.start("claude", "write asked.txt hello; say done", Some("manual"));
    let next = l.successor(&run_id(&c));
    let ask = l.status(&next, "waiting_for_user")["attention"].clone();
    assert_eq!(ask["tool"], "edit: asked.txt");
    assert!(!l.workspace(&c).join("asked.txt").exists());
    l.d.call("run.permission", json!({"run_id": next, "request_id": ask["request_id"], "allow": true}));
    l.status(&next, "completed");
    assert!(l.workspace(&c).join("asked.txt").exists());
    assert!(!l.said(&run_id(&c), "system").iter().any(|s| s.starts_with("Transitioning")) && l.kinds(&next, "account_switch").len() == 1, "{:?} {:?}", l.said(&run_id(&c), "system"), l.kinds(&next, "account_switch"));
}

#[test]
fn ac91_without_a_local_model_it_says_why_and_waits() {
    // Only a model that failed its check is installed.
    let l = lab_with(vec![ollama::qwen25_coder_14b()]);
    l.offline();
    l.behave("network", "ok");
    let c = l.start("codex", "write later.txt hello; say done", None);
    let run = run_id(&c);
    l.status(&run, "waiting_for_connection");
    let at = Instant::now();
    let note = loop {
        if let Some(n) = l.kinds(&run, "retry").iter().find_map(|r| r["note"].as_str().map(str::to_string)) {
            break n;
        }
        assert!(at.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(note, "no local model is installed that is verified and fits the memory budget of 51.2 GiB (qwen3-coder:30b: not installed, and downloads are off or the registry cannot be reached); downloads need a connection");
    assert!(l.handoffs().is_empty() && l.asked_of_opencode().is_empty() && l.o.asked("/api/generate").is_empty());
    assert_eq!(l.d.run(&run)["status"], "waiting_for_connection");
    // The model arrives (it was installed by other means): the next look hands the work off.
    l.o.install(ollama::qwen3_coder_30b()).install(ollama::qwen3_coder_30b_64k());
    let next = l.successor(&run);
    l.status(&next, "completed");
    assert!(l.workspace(&c).join("later.txt").exists());
}

#[test]
fn ac89_exhausted_online_routes_download_the_pick_and_resume_the_same_task() {
    let l = lab_with(vec![]);
    l.o.offer(ollama::qwen3_coder_30b());
    {
        let mut state = l.o.state.lock().unwrap();
        state.pull_steps = 20;
        state.pull_step_ms = 150;
    }
    // The owner already accepted the one-time download disclosure. Automatic recovery may use
    // that durable authorization, but must still obey the live setting and every resource gate.
    rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO meta(key,value) VALUES('continuity.first_pull_confirmed','fixture')",
            [],
        )
        .unwrap();
    l.set(json!({"allowModelDownloads": true}));
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");

    let created = l.start(
        "codex",
        "write downloaded.txt resumed through the downloaded model; say done",
        None,
    );
    let first = run_id(&created);
    l.status(&first, "waiting_for_connection");

    let until = Instant::now() + Duration::from_secs(8);
    while l.o.asked("/api/pull").is_empty() {
        assert!(
            Instant::now() < until,
            "Continuity never downloaded its fitting local pick; retries={:?}",
            l.kinds(&first, "retry")
        );
        std::thread::sleep(Duration::from_millis(30));
    }
    assert_eq!(
        l.d.run(&first)["status"],
        "waiting_for_connection",
        "the predecessor remains the visible owner while its local route is prepared"
    );
    assert!(l.handoffs().is_empty(), "no successor starts before the model is installed");

    let next = l.successor(&first);
    let done = l.status(&next, "completed");
    let before = l.d.run(&first);
    assert_eq!(l.o.asked("/api/pull"), vec![json!({"model": "qwen3-coder:30b", "stream": true})]);
    assert_eq!((done["task_id"].clone(), done["workspace_id"].clone()),
        (before["task_id"].clone(), before["workspace_id"].clone()));
    assert_eq!(done["harness"], "opencode-serve");
    assert_eq!(l.kinds(&next, "local_model")[0]["auto"], true);
    assert_eq!(l.handoffs().iter().filter(|handoff| handoff["predecessor"] == first).count(), 1);
    assert_eq!(l.asked_of_opencode().iter().filter(|request|
        request["path"].as_str().is_some_and(|path| path.ends_with("/prompt_async"))).count(), 1,
        "the downloaded route receives exactly one model turn");
    assert_eq!(
        std::fs::read_to_string(l.workspace(&created).join("downloaded.txt")).unwrap(),
        "resumed through the downloaded model\n"
    );
}

#[test]
fn ac89_cancelled_automatic_download_stays_waiting_without_a_retry_loop() {
    let mut l = lab_with(vec![]);
    l.o.offer(ollama::qwen3_coder_30b());
    {
        let mut state = l.o.state.lock().unwrap();
        state.pull_steps = 40;
        state.pull_step_ms = 100;
        // The download stays in progress until both goals have joined it and it is cancelled.
        state.pull_held = true;
    }
    rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO meta(key,value) VALUES('continuity.first_pull_confirmed','fixture')",
            [],
        )
        .unwrap();
    l.set(json!({"allowModelDownloads": true}));
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");
    let created = l.start("codex", "write cancelled.txt must wait; say done", None);
    let first = run_id(&created);
    l.status(&first, "waiting_for_connection");

    let until = Instant::now() + Duration::from_secs(30);
    while l.o.asked("/api/pull").is_empty() {
        assert!(Instant::now() < until, "automatic download never started");
        std::thread::sleep(Duration::from_millis(30));
    }
    let second_created = l.start("claude", "write second-cancelled.txt must wait; say done", None);
    let second = run_id(&second_created);
    l.status(&second, "waiting_for_connection");
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let prepared: i64 = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM continuity_local_preparations WHERE tag='qwen3-coder:30b'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        if prepared == 2 {
            break;
        }
        assert!(Instant::now() < until, "both waiting goals never observed the shared pull");
        std::thread::sleep(Duration::from_millis(30));
    }
    l.d.call("local.pull_cancel", json!({"tag": "qwen3-coder:30b"}));
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        let downloads = l.d.call("local.downloads", json!({}));
        if downloads["downloads"].as_array().unwrap().iter().any(|download|
            download["tag"] == "qwen3-coder:30b" && download["status"] == "cancelled") {
            break;
        }
        assert!(Instant::now() < until, "automatic download never settled as cancelled: {downloads}");
        std::thread::sleep(Duration::from_millis(30));
    }
    l.o.state.lock().unwrap().pull_held = false;
    std::thread::sleep(Duration::from_millis(1400));
    assert_eq!(l.o.asked("/api/pull").len(), 1, "Continuity must not restart a cancelled pull");
    l.d.child.as_mut().unwrap().kill().unwrap();
    l.d.child.as_mut().unwrap().wait().unwrap();
    l.d.child = None;
    l.d.spawn();
    std::thread::sleep(Duration::from_millis(1400));
    assert_eq!(l.o.asked("/api/pull").len(), 1,
        "a daemon restart must preserve the user's cancellation for every goal sharing the pull");
    assert!(l.handoffs().is_empty(), "cancellation launches no successor");
    assert_eq!(l.d.run(&first)["status"], "waiting_for_connection");
    assert_eq!(l.d.run(&second)["status"], "waiting_for_connection");
    assert!(!l.workspace(&created).join("cancelled.txt").exists());
    assert!(!l.workspace(&second_created).join("second-cancelled.txt").exists());
}

#[test]
fn ac89_revoking_download_permission_stops_preparation_and_launches_no_turn() {
    let l = lab_with(vec![]);
    l.o.offer(ollama::qwen3_coder_30b());
    {
        let mut state = l.o.state.lock().unwrap();
        state.pull_steps = 40;
        state.pull_step_ms = 100;
    }
    rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO meta(key,value) VALUES('continuity.first_pull_confirmed','fixture')",
            [],
        )
        .unwrap();
    l.set(json!({"allowModelDownloads": true}));
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");
    let created = l.start("codex", "write revoked.txt must not run; say done", None);
    let first = run_id(&created);
    l.status(&first, "waiting_for_connection");
    let until = Instant::now() + Duration::from_secs(8);
    while l.o.asked("/api/pull").is_empty() {
        assert!(Instant::now() < until, "automatic download never started");
        std::thread::sleep(Duration::from_millis(30));
    }

    l.set(json!({"allowModelDownloads": false}));
    std::thread::sleep(Duration::from_millis(4800));
    assert!(l.handoffs().is_empty(), "revoked download authority cannot launch a successor");
    assert_eq!(l.d.run(&first)["status"], "waiting_for_connection");
    assert_eq!(l.o.asked("/api/pull").len(), 1, "revocation must not create another pull");
    assert!(!l.workspace(&created).join("revoked.txt").exists());
    let downloads = l.d.call("local.downloads", json!({}));
    assert!(downloads["downloads"].as_array().unwrap().iter().any(|download|
        download["tag"] == "qwen3-coder:30b" && download["status"] == "cancelled"),
        "the active transfer must settle as cancelled after authorization is revoked: {downloads}");
}

#[test]
fn ac89_interrupted_automatic_download_resumes_after_restart_once() {
    let mut l = lab_with(vec![]);
    l.o.offer(ollama::qwen3_coder_30b());
    {
        let mut state = l.o.state.lock().unwrap();
        state.pull_steps = 40;
        state.pull_step_ms = 100;
        // Keep the last layer incomplete until the restarted daemon requests the resume.
        state.pull_held = true;
    }
    rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO meta(key,value) VALUES('continuity.first_pull_confirmed','fixture')",
            [],
        )
        .unwrap();
    l.set(json!({"allowModelDownloads": true}));
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");
    let created = l.start("codex", "write restarted.txt resumed once; say done", None);
    let first = run_id(&created);
    let total = 18_556_700_761u64;
    l.until(&first, "waiting with a partial download", |run| {
        let reached = l.o.state.lock().unwrap().pulled
            .get("qwen3-coder:30b").copied().unwrap_or(0);
        run["status"] == "waiting_for_connection" && reached > 0 && reached < total
    });
    assert_eq!(l.o.asked("/api/pull").len(), 1, "only the original request before restart");
    l.d.child.as_mut().unwrap().kill().unwrap();
    l.d.child.as_mut().unwrap().wait().unwrap();
    l.d.child = None;
    l.d.spawn();
    l.until(&first, "resuming the interrupted download", |_| l.o.asked("/api/pull").len() >= 2);
    l.o.state.lock().unwrap().pull_held = false;

    let next = l.successor(&first);
    assert_eq!(l.status(&next, "completed")["status"], "completed");
    assert_eq!(l.o.asked("/api/pull").len(), 2,
        "one interrupted request and one partial-layer resume are expected");
    assert_eq!(l.handoffs().iter().filter(|handoff| handoff["predecessor"] == first).count(), 1);
    assert_eq!(l.asked_of_opencode().iter().filter(|request|
        request["path"].as_str().is_some_and(|path| path.ends_with("/prompt_async"))).count(), 1);
    assert_eq!(
        std::fs::read_to_string(l.workspace(&created).join("restarted.txt")).unwrap(),
        "resumed once\n"
    );
}

#[test]
fn ac89_continuity_off_never_prepares_a_local_model_automatically() {
    let l = lab_with(vec![]);
    l.o.offer(ollama::qwen3_coder_30b());
    rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO meta(key,value) VALUES('continuity.first_pull_confirmed','fixture')",
            [],
        )
        .unwrap();
    l.set(json!({"allowModelDownloads": true, "enabled": false}));
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");
    let created = l.start("codex", "write continuity-off.txt must wait; say done", None);
    let first = run_id(&created);
    l.status(&first, "waiting_for_connection");
    std::thread::sleep(Duration::from_millis(1200));

    assert!(l.o.asked("/api/pull").is_empty(), "Continuity off cannot start model preparation");
    assert!(l.handoffs().is_empty());
    assert_eq!(l.d.run(&first)["status"], "waiting_for_connection");
    assert!(!l.workspace(&created).join("continuity-off.txt").exists());
}

#[test]
fn ac294_local_fallback_off_and_unchecked_models_never_launch_automatically() {
    let l = lab();
    l.set(json!({"localFallbackEnabled": false}));
    l.offline();
    l.behave("network", "ok");
    let c = l.start("codex", "write blocked.txt should not run locally; say done", None);
    let run = run_id(&c);
    l.status(&run, "waiting_for_connection");
    std::thread::sleep(Duration::from_millis(700));
    assert!(l.handoffs().is_empty() && l.asked_of_opencode().is_empty() && l.loads().is_empty());

    l.set(json!({"localFallbackEnabled": true, "allowedLocalModels": ["qwen2.5-coder:14b"]}));
    std::thread::sleep(Duration::from_millis(700));
    assert!(l.handoffs().is_empty() && l.asked_of_opencode().is_empty(), "the installed verified 30B model is unchecked");
    assert_eq!(l.d.run(&run)["status"], "waiting_for_connection");

    l.set(json!({"allowedLocalModels": ["qwen3-coder:30b"], "allowModelDownloads": false}));
    let next = l.successor(&run);
    let done = l.status(&next, "completed");
    assert_eq!(done["harness"], "opencode-serve");
    assert!(done["model"].as_str().is_some_and(|model| model.contains("qwen3-coder")) && !l.asked_of_opencode().is_empty(), "the checked installed model remains usable with downloads off: {done}");
}

#[test]
fn ac91_a_turn_that_stalls_while_offline_is_interrupted_and_handed_off() {
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()], &[("OVERSEER_TEST_STALL_MS", "500")]);
    l.behave("stall", "ok");
    let c = l.start("codex", "write stalled.txt hello; say done", None);
    let run = run_id(&c);
    l.status(&run, "running");
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(l.d.run(&run)["status"], "running", "silence while online is not a stall");
    assert!(l.kinds(&run, "stall").is_empty());
    l.net(OFFLINE);
    let next = l.successor(&run);
    let stall = &l.kinds(&run, "stall")[0];
    assert_eq!((stall["action"].as_str(), stall["limit_ms"].as_i64(), stall["connection"].as_str()), (Some("interrupted by Overseer"), Some(500), Some("no network (system)")));
    assert!(stall["silent_ms"].as_i64().unwrap() >= 500);
    assert!(l.kinds(&run, "interrupt_requested").is_empty(), "it is Overseer's action, recorded as such, not the user's");
    let parked = l.kinds(&run, "status").into_iter().find(|s| s["status"] == "waiting_for_connection").unwrap();
    assert_eq!(parked["reason"], "no answer while offline; the turn was interrupted by Overseer");
    l.status(&next, "completed");
    assert_eq!(l.d.run(&run)["status"], "handed_off");
    assert!(l.workspace(&c).join("stalled.txt").exists());
}

// ---------------------------------------------------------------- AC-84

#[test]
fn ac84_fail_over_to_the_best_working_provider() {
    let l = lab();
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    l.behave("network", "ok");
    let prompt = "write failover.txt hello from the other provider; say done";
    let c = l.start("codex", prompt, None);
    let first = run_id(&c);
    // The owner: Continuity never moves a task to another agent by itself. The best
    // working provider is offered; the owner's yes moves the work there.
    l.status(&first, "waiting_for_connection");
    let offers = l.offers(&first);
    assert_eq!(offers[0]["to"], "anthropic", "{offers:?}");
    std::thread::sleep(Duration::from_millis(800));
    assert!(l.handoffs().is_empty() && l.starts("claude").is_empty(), "moved to another agent by itself");
    let moved = l.d.call("run.handoff", json!({"run_id": first, "to": "anthropic"}));
    let next = moved["successor"]["id"].as_str().unwrap().to_string();

    // The successor runs on the other provider, in the same task and the same worktree.
    let done = l.status(&next, "completed");
    let before = l.d.run(&first);
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str()), (Some("claude"), Some("system-claude")));
    assert_eq!((done["task_id"].clone(), done["workspace_id"].clone()), (before["task_id"].clone(), before["workspace_id"].clone()));
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("failover.txt")).unwrap(), "hello from the other provider\n");
    let since_start = option(&l.d, &next, "task_start", None);
    assert_eq!(diff_paths(&l.d, &c, since_start["base"].as_str().unwrap()), vec![("A".to_string(), "failover.txt".to_string())], "the review of the task shows the successor's work in the same worktree");
    // The predecessor was handed off; it did not fail.
    assert_eq!((before["status"].as_str(), before["exit_reason"].as_str()), (Some("handed_off"), Some(format!("handed off to {next} (user)").as_str())), "the owner's move");
    assert!(!l.kinds(&first, "status").iter().any(|s| s["status"] == "failed"));
    // The successor's chat says what happened.
    assert!(l.said(&next, "system")[0].starts_with(&format!("Continued from \"{prompt}\"")), "{:?}", l.said(&next, "system"));
    let h = &l.kinds(&next, "handoff")[0];
    assert_eq!((h["target"]["to"].as_str(), h["connection"]["state"].as_str()), (Some("anthropic"), Some("degraded")));
    // AC-328: the task's mode is Overseer's on every harness. Codex in its sandbox with no
    // prompts is Auto, so Claude Code continues in Auto.
    let started = l.starts("claude");
    let args: Vec<&str> = started[0]["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    assert!(args.windows(2).any(|w| w == ["--permission-mode", "auto"]), "{args:?}");
    assert!(started[0]["prompt"].as_str().unwrap().starts_with("You are continuing a task another agent started;"));
    // Local is used only when no online provider works: nothing was loaded, OpenCode never ran.
    assert!(l.loads().is_empty() && l.asked_of_opencode().is_empty());

    // Every provider failing: no failover, and the offline policy applies.
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");
    let c = l.start("codex", "write both.txt local took over; say done", None);
    let first = run_id(&c);
    let next = l.successor(&first);
    assert_eq!(l.status(&next, "completed")["harness"], "opencode-serve");
    assert!(l.said(&first, "system").is_empty(), "{:?}", l.said(&first, "system"));
    assert_eq!(l.event(&next, "account_switch", "the switch to the local model", |_| true)["why"], "no provider could be reached");
    assert!(!l.starts("claude").iter().any(|s| s["prompt"].as_str().unwrap().contains("both.txt")), "Claude Code was not tried while it cannot be reached");
    let local_run = next;

    // AC-328: Claude Code in Ask first, moved to Codex by the owner (Continuity offers it, never
    // moves to another agent by itself), keeps asking first there: Codex's app
    // server, read only and asking before anything more.
    let owner_moves = |run: &str, to: &str| -> String {
        l.status(run, "waiting_for_connection");
        let offered = l.offers(run);
        assert!(offered.iter().any(|o| o["to"] == to), "{to} offered: {offered:?}");
        assert!(!l.handoffs().iter().any(|h| h["predecessor"] == run), "moved to another agent by itself");
        l.d.call("run.handoff", json!({"run_id": run, "to": to}))["successor"]["id"].as_str().unwrap().to_string()
    };
    l.degraded(CLAUDE_DOWN, "Claude unreachable");
    l.behave("ok", "network");
    let c = l.start("claude", "write strict.txt only when asked; say done", Some("manual"));
    let run = run_id(&c);
    let next = owner_moves(&run, "openai");
    let moved = l.d.call("state", json!({}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == next.as_str()).cloned().unwrap();
    assert_eq!((moved["harness"].as_str(), moved["permission_mode"]["mode"].as_str()), (Some("codex-app"), Some("manual")), "{moved}");
    // Plan only is kept (read only) on the owner's move.
    let c = l.start("claude", "say what you would do", Some("plan"));
    let next = owner_moves(&run_id(&c), "openai");
    l.status(&next, "completed");
    let started = l.starts("codex").into_iter().next_back().unwrap();
    assert_eq!(started["sandbox"], "read-only", "Plan is the thread's read-only sandbox: {started}");

    // Accept edits too, and the way back (AC-328): Claude Code in Accept edits moved to Codex's app
    // server stays in Accept edits; once Claude can be reached again, Switch back starts Claude
    // Code in Accept edits again. The mode never changes on the way.
    let c = l.start("claude", "write edits.txt edits; say done", Some("acceptEdits"));
    let run = run_id(&c);
    let next = owner_moves(&run, "openai");
    let moved = l.d.call("state", json!({}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == next.as_str()).cloned().unwrap();
    assert_eq!((moved["harness"].as_str(), moved["permission_mode"]["mode"].as_str()), (Some("codex-app"), Some("acceptEdits")), "{moved}");
    l.until(&next, "settled", |r| !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap_or("")));
    l.behave("ok", "ok");
    l.online();
    // The owner moved it, so the owner moves it back.
    let back = l.d.call("run.handoff", json!({"run_id": next, "to": "anthropic"}));
    let back_id = back["successor"]["id"].as_str().unwrap_or_else(|| panic!("{back}")).to_string();
    let returned = l.status(&back_id, "completed");
    let returned = l.d.call("state", json!({}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == back_id.as_str()).cloned().unwrap_or(returned);
    assert_eq!((returned["harness"].as_str(), returned["permission_mode"]["mode"].as_str()), (Some("claude"), Some("acceptEdits")), "{returned}");
    let last = l.starts("claude").into_iter().next_back().unwrap();
    let args: Vec<&str> = last["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    assert!(args.windows(2).any(|w| w == ["--permission-mode", "acceptEdits"]), "back on Claude Code in Accept edits: {args:?}");
    l.degraded(CLAUDE_DOWN, "Claude unreachable");
    l.behave("ok", "network");

    // With two accounts of the target provider the one with the most quota left is offered; an
    // account at its limit is not; with the same quota, the one used last.
    let a = l.d.call("profile.create", json!({"name": "Work", "harness": "codex"}));
    let b = l.d.call("profile.create", json!({"name": "Personal", "harness": "codex"}));
    let home = |p: &Value| PathBuf::from(p["home"].as_str().unwrap()).join("codex");
    l.quota(&l.w.file("system-home").join(".codex"), 90.0, false);
    l.quota(&home(&a), 20.0, false);
    l.quota(&home(&b), 70.0, false);
    let moved_to = |prompt: &str| {
        let c = l.start("claude", prompt, Some("auto"));
        let first = run_id(&c);
        let next = owner_moves(&first, "openai");
        let done = l.status(&next, "completed");
        (done["profile_id"].as_str().unwrap().to_string(), String::new())
    };
    assert_eq!(moved_to("write q1.txt one; say done").0, a["id"].as_str().unwrap().to_string());
    l.quota(&home(&a), 100.0, true);
    assert_eq!(moved_to("write q2.txt two; say done").0, b["id"].as_str().unwrap());
    l.quota(&home(&a), 50.0, false);
    l.quota(&home(&b), 50.0, false);
    l.quota(&l.w.file("system-home").join(".codex"), 50.0, false);
    assert_eq!(moved_to("write q3.txt three; say done").0, b["id"].as_str().unwrap(), "the same quota left: the account used last");

    // The order is the owner's when both alternatives work.
    l.behave("ok", "ok");
    l.online();
    let order = |l: &Lab| -> Vec<String> { l.d.call("run.targets", json!({"run_id": local_run}))["online"].as_array().unwrap().iter().map(|t| t["to"].as_str().unwrap().to_string()).collect() };
    assert_eq!(order(&l), ["openai", "anthropic"]);
    l.set(json!({"providerOrder": ["anthropic", "openai"]}));
    assert_eq!(order(&l), ["anthropic", "openai"]);
    l.set(json!({"providerOrder": ["openai", "anthropic"]}));
    // The user may still take the second one.
    let moved = l.d.call("run.handoff", json!({"run_id": local_run, "to": "anthropic"}));
    assert_eq!(l.status(moved["successor"]["id"].as_str().unwrap(), "completed")["harness"], "claude");

    // With Continuity off the run waits (AC-92) and is offered the other provider.
    l.set(json!({"enabled": false}));
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    l.behave("network", "ok");
    let c = l.start("codex", "write offered.txt by request; say done", None);
    let run = run_id(&c);
    l.status(&run, "waiting_for_connection");
    let offers = l.offers(&run);
    assert_eq!((offers.len(), offers[0]["to"].as_str(), offers[0]["label"].as_str(), offers[0]["difference"].clone()), (1, Some("anthropic"), Some("Claude Code"), Value::Null));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(l.d.run(&run)["status"], "waiting_for_connection");
    assert!(!l.handoffs().iter().any(|h| h["predecessor"] == run.as_str()));
}

#[test]
fn ac91_a_usage_limit_with_local_fallback_off_waits_on_its_limit_card() {
    // With no other account of the same agent, Claude Code turned off and local fallback off
    // (AC-315), the task waits on its limit card and no local model is asked.
    let l = lab_with(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()]);
    l.set(json!({"localFallbackEnabled": false}));
    l.d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    l.online();
    l.behave("quota", "ok");
    let created = l.start("codex", "write provider-chain.txt continued locally; say done", None);
    let first = run_id(&created);
    let waiting = l.status(&first, "waiting_for_connection");
    assert!(waiting["exit_reason"].as_str().is_some_and(|reason| reason.contains("usage limit")), "{waiting}");
    std::thread::sleep(Duration::from_secs(2));
    assert!(l.handoffs().is_empty(), "moved: {:?}", l.handoffs());
    assert!(l.starts("claude").is_empty() && l.asked_of_opencode().is_empty() && l.loads().is_empty(), "another agent or a local model was asked");
    assert_eq!(l.d.run(&first)["status"], "waiting_for_connection");
}

#[test]
fn ac295_quota_failure_with_nothing_left_waits_visibly_as_one_task() {
    // With Continuity on, a usage limit with no other account of the same agent, Claude Code
    // turned off and local fallback off leaves the task waiting, visibly (AC-315); it does not go
    // local either, with the network down too.
    let l = lab();
    l.set(json!({"localFallbackEnabled": false}));
    l.d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    l.online();
    l.behave("quota", "ok");
    let created = l.start("codex", "write quota.txt continued; say done", None);
    let first = run_id(&created);
    l.status(&first, "waiting_for_connection");
    // The status event follows the run's new status by a moment: waited for, not read at once.
    l.event(&first, "status", "the task waits visibly on its usage limit", |event|
        event["status"] == "waiting_for_connection" && event["reason"].as_str()
            .is_some_and(|reason| reason.contains("usage limit")));
    std::thread::sleep(Duration::from_secs(2));
    assert!(l.handoffs().is_empty() && l.starts("claude").is_empty(), "Claude Code is off: {:?}", l.handoffs());
    // Nothing moved, so nothing switches back.
    no_way_back(&l, &first);

    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("quota", "network");
    let local_created = l.start("codex", "write local-quota.txt continued; say done", None);
    let local_first = run_id(&local_created);
    l.status(&local_first, "waiting_for_connection");
    std::thread::sleep(Duration::from_secs(2));
    assert!(!l.handoffs().iter().any(|h| h["predecessor"] == local_first.as_str()), "a usage limit never goes local");
    assert!(l.asked_of_opencode().is_empty());
}

#[test]
fn ac295_quota_failure_waits_when_continuity_is_off() {
    let l = lab();
    l.set(json!({"enabled": false}));
    l.online();
    l.behave("quota", "ok");
    let created = l.start("codex", "write later-quota.txt continued; say done", None);
    let run = run_id(&created);

    let waiting = l.status(&run, "waiting_for_connection");
    assert!(waiting["exit_reason"].as_str().is_some_and(|reason| reason.contains("usage limit")));
    // Continuity off: Overseer shows the limit card and waits; no other agent is offered by itself
    // (the card's select is where the owner may choose one).
    std::thread::sleep(Duration::from_millis(1500));
    assert!(l.kinds(&run, "retry").iter().all(|r| r["offers"].as_array().is_none_or(|o| o.iter().all(|x| x["to"] != "anthropic"))), "another agent offered: {:?}", l.kinds(&run, "retry"));
    assert!(l.handoffs().is_empty() && l.starts("claude").is_empty());
    assert_eq!(l.d.run(&run)["status"], "waiting_for_connection");
}

/// Three Codex accounts the task may use, the system ones off (Claude Code too, so a limit stays
/// with Codex, AC-315), and the fixture's behaviour per
/// account: `homes` maps an account's CODEX_HOME to how it answers (`ok`, `quota`, `quota-reset`).
struct Three { ids: [String; 3], homes: [String; 3] }

fn three_accounts(l: &Lab) -> Three {
    let mk = |name: &str| l.d.call("profile.create", json!({"name": name, "harness": "codex"}));
    let made = [mk("One"), mk("Two"), mk("Three")];
    for id in ["system-codex", "system-claude"] { l.d.call("account.set_enabled", json!({"id": id, "enabled": false})); }
    Three {
        ids: made.clone().map(|p| p["id"].as_str().unwrap().to_string()),
        homes: made.map(|p| PathBuf::from(p["home"].as_str().unwrap()).join("codex").display().to_string()),
    }
}

impl Three {
    fn behave(&self, l: &Lab, each: [&str; 3], reset_seconds: u64) {
        let homes: serde_json::Map<String, Value> = self.homes.iter().zip(each).map(|(h, b)| (h.clone(), json!(b))).collect();
        write_whole(&l.w.file("harness.json"), &json!({"codex": "ok", "claude": "ok", "reset_seconds": reset_seconds, "homes": homes}).to_string());
    }
    fn index(&self, id: &str) -> usize {
        self.ids.iter().position(|x| x == id).unwrap_or_else(|| panic!("not one of the three: {id}"))
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

/// The switches a run made for usage limits, in order: (from, to) as account indexes.
fn limit_switches(l: &Lab, three: &Three, run: &str) -> Vec<(usize, usize)> {
    l.kinds(run, "account_switch").iter().filter(|e| e["reason"] == "limit")
        .map(|e| (three.index(e["from"]["profile_id"].as_str().unwrap()), three.index(e["to"]["profile_id"].as_str().unwrap()))).collect()
}

/// Waits for the run's turn to complete on that account, saying where it went if it does not.
fn settled(l: &Lab, three: &Three, run: &str, on: usize) {
    let at = Instant::now();
    std::thread::sleep(Duration::from_millis(300));
    loop {
        let r = l.d.run(run);
        if r["status"] == "completed" && r["profile_id"] == three.ids[on].as_str() {
            return;
        }
        assert!(at.elapsed() < Duration::from_secs(20), "never completed on account {on}: {} on {}, switches {:?}", r["status"], r["profile_id"], limit_switches(l, three, run));
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Nothing jumps back between cloud accounts: no switch back and no line about one.
fn no_way_back(l: &Lab, run: &str) {
    assert!(l.backs().is_empty() && !l.kinds(run, "account_switch").iter().any(|e| e["reason"] == "back"), "{:?}", l.backs());
    let said = l.said(run, "system");
    assert!(!said.iter().any(|s| s.starts_with("Back online") || s.starts_with("Switched this agent") || s.contains("limit has reset")), "{said:?}");
}

#[test]
fn ac295_each_usage_limit_moves_to_whichever_allowed_account_is_available_never_to_one_still_at_its_limit() {
    // Overseer never switches the agent back by itself: it stays on the account it moved to; at that
    // one's limit Overseer moves it to whichever allowed account is available, which may again be the
    // first account once its reset has passed, or once more one whose limit gave no reset.
    let l = lab();
    l.online();
    let three = three_accounts(&l);
    three.behave(&l, ["quota-reset", "ok", "ok"], 12);
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "profile_id": three.ids[0], "prompt": "write one.txt one; say done", "title": "three accounts"}));
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    // 1. One's limit: the same run moves to another allowed account, in this thread.
    let first = l.event(&run, "account_switch", "the first switch", |e| e["reason"] == "limit");
    assert_eq!(first["same_run"], true, "{first}");
    let second = three.index(first["to"]["profile_id"].as_str().unwrap());
    l.until(&run, "done on the second account", |r| r["status"] == "completed" && r["profile_id"] == three.ids[second].as_str());
    let resets = l.kinds(&run, "error").iter().find_map(|e| e["resets_at_ms"].as_i64()).expect("One's limit says when it resets");
    std::thread::sleep(Duration::from_millis(1500));
    no_way_back(&l, &run);

    // 2. The second account's limit, One still at its own: it moves to the third.
    let third = 3 - second;
    let mut each = ["quota-reset", "ok", "ok"];
    each[second] = "quota";
    three.behave(&l, each, 12);
    assert!(now_ms() < resets, "One's limit has not reset yet");
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "write two.txt two; say done"}));
    settled(&l, &three, &run, third);
    assert_eq!(limit_switches(&l, &three, &run), vec![(0, second), (second, third)], "the second limit moves to the third account");

    // 3. After One's reset has passed (no card offered it meanwhile), the third account's limit
    // moves it on: picked as an available account, not as a way back. The second account's limit
    // gave no reset, so it held only for step 2 and may be tried once more here; One takes it.
    while now_ms() < resets + 1_500 {
        std::thread::sleep(Duration::from_millis(100));
    }
    no_way_back(&l, &run);
    assert_eq!(l.d.run(&run)["profile_id"], three.ids[third].as_str(), "it stayed where it was");
    three.behave(&l, ["ok", "quota", "quota"], 12);
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "write three.txt three; say done"}));
    settled(&l, &three, &run, 0);
    let switches = limit_switches(&l, &three, &run);
    let step3 = &switches[2..];
    assert_eq!(&switches[..2], &[(0, second), (second, third)], "{switches:?}");
    assert!(step3 == [(third, 0)] || step3 == [(third, second), (second, 0)], "each account at most once in this step: {switches:?}");
    assert!(l.handoffs().is_empty(), "one thread, no successor: {:?}", l.handoffs());
    no_way_back(&l, &run);
}

#[test]
fn ac295_with_no_allowed_account_available_a_usage_limit_waits_and_never_goes_back_to_one_still_at_its_limit() {
    // Every allowed account at its limit, local fallback off: the task waits on its one limit card.
    // It is not sent back and forth between accounts still at their limits (main did, a start every
    // half second).
    let l = lab();
    l.online();
    l.set(json!({"localFallbackEnabled": false}));
    let three = three_accounts(&l);
    three.behave(&l, ["quota-reset", "quota", "quota"], 60);
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "profile_id": three.ids[0], "prompt": "write none.txt none; say done", "title": "none available"}));
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    l.until(&run, "waiting on its limit", |r| r["status"] == "waiting_for_connection" && limit_switches(&l, &three, &run).len() == 2);
    let moves = limit_switches(&l, &three, &run);
    assert_eq!((moves[0].0, moves[1].0, moves[1].1), (0, moves[0].1, 3 - moves[0].1), "each account once: {moves:?}");
    std::thread::sleep(Duration::from_secs(3));
    assert_eq!(limit_switches(&l, &three, &run).len(), 2, "no more moves: {:?}", limit_switches(&l, &three, &run));
    // One turn per account (Codex's app-server, which reads the accounts' limits, is not a turn).
    let turns: Vec<Value> = l.starts("codex");
    assert_eq!(turns.len(), 3, "{turns:?}");
    assert_eq!(l.d.run(&run)["status"], "waiting_for_connection");
    assert!(l.kinds(&run, "status").iter().any(|e| e["status"] == "waiting_for_connection" && e["kind"] == "quota"), "the limit card");
    assert!(l.handoffs().is_empty() && l.loads().is_empty() && l.asked_of_opencode().is_empty(), "local fallback is off: {:?}", l.loads());
    no_way_back(&l, &run);
}

#[test]
fn ac93_with_every_allowed_account_at_its_limit_and_local_on_the_agent_goes_local_once() {
    // The owner: local models are the last resort. Every allowed account at its limit
    // and local fallback on: after each account once, Overseer moves the agent to a local model.
    let l = lab();
    l.online();
    let three = three_accounts(&l);
    three.behave(&l, ["quota", "quota", "quota"], 60);
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "profile_id": three.ids[0], "prompt": "write none.txt done locally; say done", "title": "none available"}));
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    let local = l.successor(&run);
    let done = l.status(&local, "completed");
    assert_eq!(done["harness"], "opencode-serve");
    assert_eq!(limit_switches(&l, &three, &run).len(), 2, "each other account once: {:?}", limit_switches(&l, &three, &run));
    let moved = l.handoffs();
    assert_eq!((moved.len(), moved[0]["reason"].as_str()), (1, Some("quota_exhausted:openai")), "{moved:?}");
    // One thread: the switch card on the local run, no line about a move.
    assert!(l.said(&run, "system").is_empty() && l.said(&local, "system").is_empty(), "{:?}", l.said(&run, "system"));
    let card = l.event(&local, "account_switch", "the switch to the local model", |_| true);
    assert_eq!((card["reason"].as_str(), card["to"]["profile_id"].as_str()), (Some("limit"), Some("local-ollama")));
    let turns: Vec<Value> = l.starts("codex");
    assert_eq!(turns.len(), 3, "one turn per account: {turns:?}");
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("none.txt")).unwrap(), "done locally\n");
}

// ---------------------------------------------------------------- AC-93

/// Offline, a Codex agent continues on the local model and finishes its turn there.
fn gone_local(l: &Lab, prompt: &str) -> (Value, String, String) {
    l.offline();
    l.behave("network", "ok");
    let c = l.start("codex", prompt, None);
    let first = run_id(&c);
    l.status(&first, "handed_off");
    let local = l.successor(&first);
    l.status(&local, "completed");
    (c, first, local)
}

#[test]
fn ac93_twenty_seconds_steady_switches_the_agent_back_once_after_its_turn() {
    let l = lab();
    let (c, first, local) = gone_local(&l, "write local.txt made offline; say done");
    let session = l.d.run(&first)["native_id"].as_str().unwrap().to_string();
    // Offline, a new agent can only be a local one, and the reason is given.
    let new = l.d.call("continuity.status", json!({}))["new_agents"].clone();
    assert_eq!((new["local_only"].clone(), new["default"]["harness"].as_str(), new["default"]["why"].as_str()), (json!(true), Some("opencode-serve"), Some("offline: no network (system)")));
    // Clients name Codex's one harness "codex" (harness.list); the daemon runs it as codex-app.
    assert_eq!(new["harnesses"][0], json!({"harness": "codex", "provider": "openai", "usable": false, "why": "offline: no network (system)"}));
    // A turn in progress on the local model, waiting for a file.
    l.d.call("run.follow_up", json!({"run_id": local, "prompt": "until go.txt; say done"}));
    l.status(&local, "running");

    // The connection returns, and Codex's account passes its check: 20 seconds steady.
    l.behave("ok", "ok");
    l.online();
    l.holding(&local, true);
    assert_eq!(l.steady_wait(l.d.run(&first)["task_id"].as_str().unwrap()), 20_000);
    l.clock(19_999);
    assert!(l.backs().is_empty(), "not before 20 seconds: {:?}", l.backs());
    // At 20 seconds and well after, the turn in progress is never interrupted.
    assert_eq!(l.clock(1)["held"][&local], 20_000);
    l.clock(60_000);
    std::thread::sleep(Duration::from_millis(500));
    assert!(l.backs().is_empty() && l.d.run(&local)["status"] == "running", "the turn finishes first: {:?}", l.backs());
    // New agents default to the online harness the user last chose.
    let new = l.d.call("continuity.status", json!({}))["new_agents"].clone();
    assert_eq!((new["local_only"].clone(), new["default"]["harness"].as_str(), new["default"]["local"].clone(), new["default"]["profile_id"].clone()), (json!(false), Some("codex"), json!(false), l.d.run(&first)["profile_id"].clone()));

    // The turn ends: Overseer switches the agent back, once, to its original harness and account,
    // resuming its own session in the same worktree.
    std::fs::write(l.workspace(&c).join("go.txt"), "").unwrap();
    let back = l.successor(&local);
    let done = l.status(&back, "completed");
    std::thread::sleep(Duration::from_millis(500));
    l.clock(60_000);
    assert_eq!(l.backs().len(), 1, "exactly one switch: {:?}", l.backs());
    assert_eq!((done["harness"].as_str(), done["native_id"].as_str(), done["workspace_id"].clone(), done["profile_id"].clone()), (Some("codex-app"), Some(session.as_str()), l.d.run(&first)["workspace_id"].clone(), l.d.run(&first)["profile_id"].clone()));
    let started = l.starts("codex").into_iter().next_back().unwrap();
    assert_eq!((started["method"].as_str(), started["session"].as_str()), (Some("thread/resume"), Some(session.as_str())));
    let text = started["prompt"].as_str().unwrap();
    assert!(text.starts_with("You are continuing a task another agent started; a cloud account is available again, so Overseer moved the work back from the local model.\n"), "{text}");
    assert!(text.contains("Done so far (the previous agent's last messages, newest last):\n- done\n- done\n") && text.contains("local.txt"), "what was done locally is told: {text}");
    // The chat says it, with no question: only the Continuity card "Switched this agent to …", the
    // account-switch card (never "back"), and no "Continued from" line.
    let card = l.event(&back, "account_switch", "the switch to the cloud account", |e| e["reason"] == "back");
    assert_eq!((card["why"].as_str(), card["to"]["harness"].as_str(), card["to"]["label"].as_str(), card["to"]["profile_id"].clone(), card.get("back")), (Some("a cloud account was available again"), Some("codex-app"), Some("Codex"), l.d.run(&first)["profile_id"].clone(), None));
    assert!(l.said(&local, "system").is_empty() && l.said(&back, "system").is_empty(), "{:?} {:?}", l.said(&local, "system"), l.said(&back, "system"));
    assert_eq!(l.kinds(&back, "handoff")[0]["one_thread"], true);
    let left = l.d.run(&local);
    assert_eq!((left["status"].as_str(), left["exit_reason"].as_str()), (Some("handed_off"), Some(format!("handed off to {back} (back_online)").as_str())));
    assert!(l.d.events(&local).iter().chain(l.d.events(&back).iter()).all(|e| e["kind"] != "back_online"), "no Back online offer");
    // Back on the cloud account, no agent uses the local model: Overseer unloaded it.
    assert!(l.o.loaded().is_empty(), "{:?}", l.o.loaded());
    assert!(l.kinds(&local, "local_load").iter().any(|e| e["unloaded"] == true), "{:?}", l.kinds(&local, "local_load"));
}

#[test]
fn ac93_an_account_check_failing_at_15_seconds_starts_the_count_again() {
    let l = lab();
    let (_, _, local) = gone_local(&l, "write check.txt made offline; say done");
    let home = l.w.file("system-home").join(".codex");
    l.behave("ok", "ok");
    l.online();
    l.holding(&local, true);
    assert_eq!(l.clock(15_000)["held"][&local], 15_000);
    // At 15 seconds Codex's account reports its usage limit: the check fails, the count stops.
    l.quota(&home, 100.0, true);
    l.holding(&local, false);
    l.clock(10_000);
    assert!(l.backs().is_empty());
    // The account is available again: 20 seconds from there, not 5.
    l.quota(&home, 10.0, false);
    l.holding(&local, true);
    l.clock(19_999);
    assert!(l.backs().is_empty(), "the count started again: {:?}", l.backs());
    l.clock(1);
    let back = l.successor(&local);
    assert_eq!(l.status(&back, "completed")["harness"], "codex-app");
    assert_eq!(l.backs().len(), 1);
}

#[test]
fn ac93_flapping_never_switches_and_each_forced_return_doubles_the_wait() {
    let l = lab();
    let (c, first, local) = gone_local(&l, "write flap.txt made offline; say done");
    let task = l.d.run(&first)["task_id"].as_str().unwrap().to_string();
    l.behave("ok", "ok");
    // 5 seconds on, 5 seconds off, 30 times: no switch.
    let flap = |l: &Lab, local: &str, times: usize| {
        for _ in 0..times {
            l.online();
            l.holding(local, true);
            assert_eq!(l.clock(5_000)["held"][local], 5_000);
            l.offline();
            l.holding(local, false);
            l.clock(5_000);
        }
    };
    flap(&l, &local, 30);
    assert!(l.backs().is_empty(), "no switch while flapping: {:?}", l.backs());
    assert_eq!(l.steady_wait(&task), 20_000);
    // Then steady: exactly one switch after 20 seconds.
    l.online();
    l.holding(&local, true);
    l.clock(19_999);
    assert!(l.backs().is_empty());
    l.clock(1);
    let back = l.successor(&local);
    l.status(&back, "completed");
    assert_eq!(l.backs().len(), 1);

    // The connection drops again within the hour: Overseer has to move it back to the local model,
    // and the next steady wait is 40 seconds.
    l.behave("network", "ok");
    l.offline();
    l.d.call("run.follow_up", json!({"run_id": back, "prompt": "write flap2.txt again offline; say done"}));
    let local2 = l.successor(&back);
    l.status(&local2, "completed");
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("flap2.txt")).unwrap(), "again offline\n");
    assert_eq!(l.steady_wait(&task), 40_000, "doubled after a forced return");
    l.behave("ok", "ok");
    flap(&l, &local2, 5);
    l.online();
    l.holding(&local2, true);
    l.clock(39_999);
    assert_eq!(l.backs().len(), 1, "not before 40 seconds: {:?}", l.backs());
    l.clock(1);
    let back2 = l.successor(&local2);
    l.status(&back2, "completed");
    l.clock(60_000);
    assert_eq!(l.backs().len(), 2, "exactly one more switch: {:?}", l.backs());
}

#[test]
fn ac93_a_usage_limit_goes_local_and_back_to_the_cloud_20_seconds_after_the_reset() {
    // Every allowed account at its limit (one here) and local fallback on: the agent continues on the
    // local model; once the limit has reset and the account has passed its check for 20 seconds,
    // Overseer switches it back to Codex. Claude Code is off, so the order leaves only local (AC-315).
    let l = lab();
    l.online();
    l.d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    write_whole(&l.w.file("harness.json"), &json!({"codex": "quota-reset", "claude": "ok", "reset_seconds": 6}).to_string());
    let c = l.start("codex", "write limit.txt done locally; say done", None);
    let first = run_id(&c);
    let local = l.successor(&first);
    assert_eq!(l.status(&local, "completed")["harness"], "opencode-serve");
    let moved = l.handoffs();
    assert_eq!(moved[0]["reason"], "quota_exhausted:openai", "{moved:?}");
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("limit.txt")).unwrap(), "done locally\n");
    let resets = l.kinds(&first, "error").iter().find_map(|e| e["resets_at_ms"].as_i64()).expect("the limit says when it resets");
    // Before the reset the account does not pass its check (asserted only while the reset is still
    // clearly ahead, so a slow machine never fails it).
    let held = l.held(&local);
    if now_ms() < resets - 1_000 {
        assert_eq!(held, None, "at its limit, the account is not available");
    }
    while now_ms() < resets + 200 {
        std::thread::sleep(Duration::from_millis(100));
    }
    l.behave("ok", "ok");
    l.holding(&local, true);
    l.clock(19_999);
    assert!(l.backs().is_empty());
    l.clock(1);
    let back = l.successor(&local);
    let done = l.status(&back, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].clone()), (Some("codex-app"), l.d.run(&first)["profile_id"].clone()));
    assert_eq!(l.backs().len(), 1);
    assert!(l.event(&back, "account_switch", "the switch to the cloud account", |e| e["reason"] == "back")["to"]["label"] == "Codex");
}

// ---------------------------------------------------------------- AC-86

#[test]
fn ac86_disk_shortage_keeps_the_goal_then_resumes_when_space_returns() {
    let disk_root = tmp();
    let disk = disk_root.path().join("disk-free");
    write_whole(&disk, &(3 * ollama::GIB).to_string());
    let disk_path = disk.to_string_lossy().to_string();
    let l = lab_in(vec![], &[("OVERSEER_TEST_DISK_FREE_FILE", &disk_path)]);
    l.o.offer(ollama::qwen3_coder_30b());
    rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite"))
        .unwrap()
        .execute(
            "INSERT INTO meta(key,value) VALUES('continuity.first_pull_confirmed','fixture')",
            [],
        )
        .unwrap();
    l.set(json!({"allowModelDownloads": true}));
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");

    let created = l.start("codex", "write recovered-disk.txt resumed; say done", None);
    let first = run_id(&created);
    l.status(&first, "waiting_for_connection");
    let until = Instant::now() + Duration::from_secs(8);
    loop {
        let retries = l.kinds(&first, "retry");
        if retries.iter().any(|retry| retry["note"].as_str().is_some_and(|note|
            note.contains("the disk has 3 GiB free") && note.contains("are missing"))) {
            break;
        }
        assert!(Instant::now() < until, "the waiting goal never explained the disk shortage: {retries:?}");
        std::thread::sleep(Duration::from_millis(30));
    }
    assert!(l.o.asked("/api/pull").is_empty(), "an over-budget download must not start");
    assert!(l.handoffs().is_empty(), "no successor starts while its model cannot be stored");
    assert_eq!(l.d.run(&first)["status"], "waiting_for_connection");

    write_whole(&disk, &(500 * ollama::GIB).to_string());
    let next = l.successor(&first);
    let done = l.status(&next, "completed");
    let before = l.d.run(&first);
    assert_eq!(l.o.asked("/api/pull"), vec![json!({"model": "qwen3-coder:30b", "stream": true})]);
    assert_eq!((done["task_id"].clone(), done["workspace_id"].clone()),
        (before["task_id"].clone(), before["workspace_id"].clone()));
    assert_eq!(l.handoffs().iter().filter(|handoff| handoff["predecessor"] == first).count(), 1);
    assert_eq!(
        std::fs::read_to_string(l.workspace(&created).join("recovered-disk.txt")).unwrap(),
        "resumed\n"
    );
}

// ---------------------------------------------------------------- AC-96

#[test]
fn ac96_several_local_agents_share_one_model() {
    let l = lab_with(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b(), ollama::qwen25_coder_32b()]);
    l.o.machine(&l.w.file("memory.json"), 128.0, 12.8);
    // Each agent works until the test lets it finish.
    let go = l.w.file("go");
    let started: Vec<Value> = ["a", "b", "c"].iter().map(|n| l.local(&format!("until {}; write {n}.txt {n}; say done", go.display()), None)).collect();
    let runs: Vec<String> = started.iter().map(|c| { assert_eq!(c["launch_error"], Value::Null, "{c}"); run_id(c) }).collect();
    for r in &runs {
        let now = l.d.run(r);
        assert!(["starting", "running"].contains(&now["status"].as_str().unwrap()), "all three work at once: {} ({})", now["status"], now["exit_reason"]);
    }
    // One copy of the model is loaded, once, and the agents that wait for it say so.
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
    assert_eq!(l.loads(), ["qwen3-coder:30b-64k"]);
    let queued = |r: &str| -> Vec<String> { l.said(r, "system").into_iter().filter(|t| t.starts_with("Queued")).collect() };
    assert!(queued(&runs[0]).is_empty());
    assert_eq!(queued(&runs[1]), ["Queued behind 1 local agent: they share one loaded model."]);
    assert_eq!(queued(&runs[2]), ["Queued behind 2 local agents: they share one loaded model."]);
    assert_eq!(l.kinds(&runs[2], "local_queue"), vec![json!({"behind": 2, "model": "ollama/qwen3-coder:30b-64k"})]);
    let models: Vec<(Value, Value)> = runs.iter().map(|r| { let m = l.kinds(r, "local_model")[0].clone(); (m["model"].clone(), m["already_loaded"].clone()) }).collect();
    assert_eq!(models, vec![(json!("ollama/qwen3-coder:30b-64k"), json!(false)), (json!("ollama/qwen3-coder:30b-64k"), json!(true)), (json!("ollama/qwen3-coder:30b-64k"), json!(true))]);

    // A second, different model loads only when both fit the share of memory.
    l.set(json!({"ramCeilingPercent": 30}));
    let refused = l.local("write big.txt no", Some("ollama/qwen2.5-coder:32b"));
    assert_eq!(refused["launch_error"], "qwen2.5-coder:32b does not fit beside qwen3-coder:30b-64k: 23.5 GiB and 23.7 GiB together are over 30% of 128 GiB (38.4 GiB)");
    assert_eq!(l.d.run(refused["run"]["id"].as_str().unwrap())["status"], "failed");
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k"]);
    let beside = l.local("write small.txt yes; say done", Some("ollama/qwen2.5-coder:14b"));
    assert_eq!(beside["launch_error"], Value::Null, "{beside}");
    let small = run_id(&beside);
    let m = l.kinds(&small, "local_model")[0].clone();
    assert_eq!((m["model"].as_str(), m["context"].as_u64()), (Some("ollama/overseer/qwen2.5-coder-14b:16k"), Some(16384)), "at 32k the two together would be over the share");
    assert_eq!(l.o.loaded(), ["qwen3-coder:30b-64k", "overseer/qwen2.5-coder-14b:16k"]);
    assert!(queued(&small).is_empty(), "it has its own model");
    std::fs::write(&go, "").unwrap();
    for ((r, c), name) in runs.iter().zip(&started).zip(["a", "b", "c"]) {
        assert_eq!(l.status(r, "completed")["status"], "completed");
        assert_eq!(std::fs::read_to_string(l.workspace(c).join(format!("{name}.txt"))).unwrap(), format!("{name}\n"));
    }
    l.status(&small, "completed");
    assert_eq!(l.loads(), ["qwen3-coder:30b-64k", "overseer/qwen2.5-coder-14b:16k"], "nothing was loaded twice");
}

#[test]
fn ac96_a_memory_squeeze_shrinks_the_next_pick_and_leaves_the_turn_alone() {
    let l = lab();
    l.o.state.lock().unwrap().loaded_size.insert("overseer/qwen3-coder-30b:32k".into(), 22_000_000_000);
    l.o.machine(&l.w.file("memory.json"), 128.0, 12.8);
    let c = l.local("write one.txt 1; sleep 2; write two.txt 2; say done", None);
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    l.until(&run, "at work", |_| l.workspace(&c).join("one.txt").exists());
    // Everything else on the machine takes more: 11.3 GiB are left, under the headroom of 12.8.
    l.o.others(93.0, "normal");
    let done = l.status(&run, "completed");
    assert_eq!(done["model"], "ollama/qwen3-coder:30b-64k");
    assert!(l.workspace(&c).join("two.txt").exists(), "the turn that was running finished");
    assert!(l.kinds(&run, "memory_valve").is_empty() && l.kinds(&run, "stall").is_empty() && l.turns(&run).len() == 1);
    assert!(l.o.loaded().is_empty(), "unloaded once its turn ended, not under it");

    // The next turn: the same model at a shorter context, one note.
    let next = l.follow_up(&run, "write three.txt 3; say done");
    assert_eq!((next["status"].as_str(), next["model"].as_str()), (Some("completed"), Some("ollama/overseer/qwen3-coder-30b:32k")));
    assert!(l.workspace(&c).join("three.txt").exists());
    let picked = l.kinds(&run, "local_model");
    assert_eq!((picked[1]["context"].as_u64(), picked[1]["replaced"].clone(), picked[1]["auto"].clone()), (Some(32768), json!([]), json!(true)));
    let asked: Vec<Value> = l.o.asked("/api/generate");
    let order: Vec<(String, bool)> = asked.iter().map(|b| (b["model"].as_str().unwrap().to_string(), b["keep_alive"] == 0)).collect();
    assert_eq!(order, [("qwen3-coder:30b-64k".to_string(), false), ("qwen3-coder:30b-64k".to_string(), true), ("overseer/qwen3-coder-30b:32k".to_string(), false), ("overseer/qwen3-coder-30b:32k".to_string(), true)], "each copy unloaded when its turn ended");
    let notes = |l: &Lab| -> Vec<String> { l.said(&run, "system").into_iter().filter(|t| t.starts_with("Memory is tighter")).collect() };
    assert_eq!(notes(&l), ["Memory is tighter now (35 GiB available). This turn uses qwen3-coder:30b at a 32k context instead of a 64k context."]);
    // The same memory at the turn after that: the same copy, and no second note.
    let third = l.follow_up(&run, "write four.txt 4; say done");
    assert_eq!((third["status"].as_str(), third["model"].as_str()), (Some("completed"), Some("ollama/overseer/qwen3-coder-30b:32k")));
    assert_eq!((notes(&l).len(), l.loads().len()), (1, 3));

    // A copy the user loaded in their own Ollama is never unloaded to make room.
    let l = lab();
    l.o.machine(&l.w.file("memory.json"), 128.0, 12.8);
    l.o.set_loaded("qwen3-coder:30b-64k", 25_411_736_042, 65536);
    l.o.others(93.0, "normal");
    let c = l.local("write shared.txt 1; say done", None);
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    assert_eq!(l.status(&run, "completed")["model"], "ollama/qwen3-coder:30b-64k");
    assert!(l.loads().is_empty() && l.o.asked("/api/generate").is_empty(), "it is shared as it is: nothing loaded, nothing unloaded");
    assert_eq!(l.kinds(&run, "local_model")[0]["already_loaded"], true);
}

// ---------------------------------------------------------------- AC-140 (the valve)

#[test]
fn ac140_critical_pressure_pauses_local_runs_and_resumes_them() {
    let l = lab();
    l.o.machine(&l.w.file("memory.json"), 128.0, 12.8);
    let prompt = "write before.txt one; sleep 3; write after.txt two; say done";
    let c = l.local(prompt, None);
    assert_eq!(c["launch_error"], Value::Null, "{c}");
    let run = run_id(&c);
    l.until(&run, "at work", |_| l.workspace(&c).join("before.txt").exists());
    l.o.others(12.8, "critical");
    let parked = l.status(&run, "waiting_for_memory");
    assert_eq!(parked["exit_reason"], "the system reported critical memory pressure; the local model was unloaded");
    assert_eq!(parked["ended_ms"], Value::Null);
    assert!(l.o.loaded().is_empty(), "/api/ps shows nothing loaded");
    assert_eq!(l.kinds(&run, "memory_valve"), vec![json!({"pressure": "critical", "action": "paused by Overseer; the message is kept", "model": "ollama/qwen3-coder:30b-64k"})]);
    assert!(l.kinds(&run, "interrupt_requested").is_empty(), "Overseer's action, not the user's");
    let turns = l.turns(&run);
    assert_eq!((turns.len(), turns[0]["status"].as_str(), turns[0]["prompt"].as_str()), (1, Some("waiting"), Some(prompt)));
    assert!(!l.workspace(&c).join("after.txt").exists());
    // While the pressure is critical nothing is loaded and nothing is sent.
    std::thread::sleep(Duration::from_millis(900));
    let checks = l.kinds(&run, "retry");
    assert!(!checks.is_empty() && checks.iter().all(|c| c["sending"] == false && c["note"] == "memory pressure is still critical"), "{checks:?}");
    assert_eq!(l.loads().len(), 1);
    let refused = l.local("write other.txt no", None);
    assert!(refused["launch_error"].as_str().unwrap().contains("critical memory pressure"), "{refused}");
    // The pressure is normal again: the turn is sent once, in the same session, and finishes.
    l.o.others(12.8, "normal");
    let done = l.status(&run, "completed");
    assert_eq!(done["native_id"], parked["native_id"]);
    assert!(l.workspace(&c).join("after.txt").exists());
    let turns = l.turns(&run);
    assert_eq!((turns.len(), turns[0]["status"].as_str()), (1, Some("completed")));
    assert_eq!(l.kinds(&run, "retry").iter().filter(|c| c["sending"] == true).count(), 1);
    assert_eq!(l.kinds(&run, "turn_started").len(), 1);
    let sent: Vec<Value> = l.asked_of_opencode().into_iter().filter(|r| r["path"].as_str().is_some_and(|p| p.ends_with("/prompt_async"))).collect();
    assert_eq!(sent.len(), 2, "once before the pause and once after it");
    assert_eq!(sent[0]["path"], sent[1]["path"], "the same session");
    assert_eq!(l.loads(), ["qwen3-coder:30b-64k", "qwen3-coder:30b-64k"], "loaded again through the guard");
    assert!(l.o.loaded().is_empty(), "unloaded once the run ended");
}

// ---------------------------------------------------------------- AC-138 (an OpenCode without a server)

#[test]
fn ac138_automatic_local_recovery_keeps_denial_and_cancellation() {
    let l = lab();
    l.offline();
    l.behave("ok", "network");

    // A denial belongs to the recovered Ask-first turn. It is not retried in a
    // looser mode and the rejected edit never becomes file activity.
    let c = l.start("claude", "write denied-after-recovery.txt no; say refused", Some("manual"));
    let first = run_id(&c);
    let next = l.successor(&first);
    let ask = l.status(&next, "waiting_for_user")["attention"].clone();
    assert_eq!(ask["tool"], "edit: denied-after-recovery.txt");
    l.d.call("run.permission", json!({"run_id": next, "request_id": ask["request_id"], "allow": false}));
    assert_eq!(l.status(&next, "completed")["harness"], "opencode-serve");
    assert!(!l.workspace(&c).join("denied-after-recovery.txt").exists());
    assert!(l.kinds(&next, "file_activity").is_empty());
    assert_eq!(l.kinds(&next, "permission_answered").last().unwrap()["allow"], false);
    assert_eq!(l.handoffs().iter().filter(|h| h["predecessor"] == first).count(), 1);

    // Interrupting a pending approval cancels that exact recovered turn. It
    // cannot answer itself, restart, or fall through to Auto.
    let c = l.start("claude", "write cancelled-after-recovery.txt no; say done", Some("manual"));
    let first = run_id(&c);
    let next = l.successor(&first);
    let ask = l.status(&next, "waiting_for_user")["attention"].clone();
    assert_eq!(ask["tool"], "edit: cancelled-after-recovery.txt");
    l.d.call("run.interrupt", json!({"run_id": next}));
    assert_eq!(l.status(&next, "interrupted")["attention"], Value::Null);
    assert!(!l.workspace(&c).join("cancelled-after-recovery.txt").exists());
    assert!(l.kinds(&next, "permission_answered").is_empty());
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(l.handoffs().iter().filter(|h| h["predecessor"] == first).count(), 1);
}

#[test]
fn ac138_selected_codex_oss_runtime_carries_the_tasks_mode() {
    // Codex OSS is a thread on the local Codex profile's own app server (no
    // `codex exec`): the local provider is the thread's `config`, the mode its policy.
    let l = lab();
    l.set(json!({"localHarness": "codex"}));
    l.offline();
    l.behave("ok", "network");

    let c = l.start("claude", "say planned", Some("plan"));
    let next = l.successor(&run_id(&c));
    let done = l.status(&next, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str(), done["model"].as_str()),
        (Some("codex-app"), Some("local-ollama-codex"), Some("qwen3-coder:30b-64k")));
    let starts = l.starts("codex");
    let start = starts.last().unwrap();
    assert_eq!(start["config"]["model_provider"], "ollama", "{start}");
    assert_eq!((start["approval"].as_str(), start["sandbox"].as_str()), (Some("never"), Some("read-only")), "Plan: {start}");
    assert!(start["codex_home"].as_str().is_some_and(|p| p.contains("local-ollama-codex/codex")), "{start}");

    // Auto: the workspace sandbox, never asking. The model edits through the same worktree and
    // guard, without reading a ChatGPT login.
    let c = l.start("claude", "write codex-oss-auto.txt local; say done", Some("auto"));
    let next = l.successor(&run_id(&c));
    assert_eq!(l.status(&next, "completed")["harness"], "codex-app");
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("codex-oss-auto.txt")).unwrap(), "local\n");
    let usage = l.kinds(&next, "usage");
    assert_eq!((usage.last().unwrap()["local"].clone(), usage.last().unwrap()["cost"].clone()),
        (json!(true), json!(0)));
    let start = l.starts("codex").last().unwrap().clone();
    assert_eq!((start["approval"].as_str(), start["sandbox"].as_str()), (Some("never"), Some("workspace-write")), "Auto: {start}");
    let follow = l.d.call("run.follow_up", json!({"run_id": run_id(&c),
        "prompt": "write codex-oss-follow-up.txt continued; say done"}));
    assert_eq!(follow["run_id"], next);
    l.until(&next, "completed follow-up", |run| run["status"] == "completed" && l.turns(&next).len() == 2);
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("codex-oss-follow-up.txt")).unwrap(), "continued\n");
    let resumed = l.starts("codex").last().unwrap().clone();
    assert_eq!((resumed["method"].as_str(), resumed["config"]["model_provider"].as_str()), (Some("thread/resume"), Some("ollama")), "{resumed}");
    let accounts = l.d.call("account.list", json!({}));
    assert!(!accounts["accounts"].as_array().unwrap().iter()
        .any(|account| account["id"] == "local-ollama-codex"),
        "the private transport profile is not a second account: {accounts}");
}

#[test]
fn ac138_without_the_server_a_local_agent_cannot_ask_so_the_move_is_offered() {
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k()], &[("OVERSEER_TEST_OPENCODE_NO_SERVE", "1")]);
    l.offline();
    l.behave("ok", "network");
    // Ask first cannot be kept by an agent that cannot ask: offered with the difference, not done.
    let c = l.start("claude", "write careful.txt hello; say done", Some("manual"));
    let run = run_id(&c);
    l.status(&run, "waiting_for_connection");
    assert_eq!(l.offers(&run), vec![json!({"to": "local", "label": "qwen3-coder:30b", "account": null, "mode": "auto", "difference": "this OpenCode has no server, so the local agent cannot ask before it edits or runs a command"})]);
    std::thread::sleep(Duration::from_millis(600));
    assert!(l.handoffs().is_empty() && l.loads().is_empty());
    let refused = l.d.try_call("run.handoff", json!({"run_id": run, "to": "local"})).unwrap_err();
    assert!(refused.contains("cannot ask before it edits or runs a command; to continue, accept the mode auto"), "{refused}");
    let moved = l.d.call("run.handoff", json!({"run_id": run, "to": "local", "accept_mode": "auto"}));
    let next = moved["successor"]["id"].as_str().unwrap().to_string();
    let done = l.status(&next, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str(), done["model"].as_str()), (Some("opencode"), Some("local-ollama"), Some("ollama/qwen3-coder:30b-64k")));
    assert_eq!(std::fs::read_to_string(l.workspace(&c).join("careful.txt")).unwrap(), "hello\n");
    assert_eq!(l.loads(), ["qwen3-coder:30b-64k"], "through the guard, as every local run");
    // A run that was in Auto loses nothing, so it moves on its own.
    let c = l.start("claude", "write free.txt hello; say done", Some("auto"));
    let next = l.successor(&run_id(&c));
    assert_eq!(l.status(&next, "completed")["harness"], "opencode");
    assert!(l.workspace(&c).join("free.txt").exists());
}

#[test]
fn ac84_an_agent_that_only_keeps_reconnecting_is_moved() {
    // The real Codex never fails its turn while its hosts are unreachable: it says "Reconnecting..."
    // for ever. With its provider unreachable and no progress, Overseer interrupts and moves the work.
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k()], &[("OVERSEER_TEST_RECONNECT_MS", "800")]);
    l.behave("reconnect", "ok");
    let c = l.start("codex", "write reconnect.txt hello; say done", None);
    let run = run_id(&c);
    l.status(&run, "running");
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(l.d.run(&run)["status"], "running", "reconnecting while the provider answers the probe is left alone");
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    // Overseer interrupts it and offers the provider that can be reached; the owner's yes moves the
    // work (never another agent by itself).
    l.status(&run, "waiting_for_connection");
    assert_eq!(l.offers(&run)[0]["to"], "anthropic");
    assert!(l.handoffs().is_empty());
    let next = l.d.call("run.handoff", json!({"run_id": run, "to": "anthropic"}))["successor"]["id"].as_str().unwrap().to_string();
    let stall = &l.kinds(&run, "stall")[0];
    assert_eq!((stall["reason"].as_str(), stall["limit_ms"].as_i64()), (Some("no progress while OpenAI could not be reached; the turn was interrupted by Overseer"), Some(800)));
    assert!(stall["reconnecting_ms"].as_i64().unwrap() >= 800);
    let parked = l.kinds(&run, "status").into_iter().find(|s| s["status"] == "waiting_for_connection").unwrap();
    assert_eq!(parked["reason"], "no progress while OpenAI could not be reached; the turn was interrupted by Overseer");
    let done = l.status(&next, "completed");
    assert_eq!(done["harness"], "claude", "the work moved to the provider that can be reached");
    assert!(l.workspace(&c).join("reconnect.txt").exists());
    assert_eq!(l.d.run(&run)["status"], "handed_off");
}

#[test]
fn ac265_stop_on_predecessor_pauses_and_interrupts_the_migrated_queue() {
    let l = lab(); l.set(json!({"enabled":false}));
    l.degraded(OPENAI_DOWN, "OpenAI unreachable"); l.behave("network", "stall");
    let c = l.start("codex", "say original work", None); let old = run_id(&c);
    l.status(&old, "waiting_for_connection");
    l.d.call("run.queue", json!({"run_id":old,"text":"typed direction"}));
    l.d.call("run.queue", json!({"run_id":old,"text":"spoken direction","source":"overseer"}));
    let moved = l.d.call("run.handoff", json!({"run_id":old,"to":"anthropic"}));
    let next = moved["successor"]["id"].as_str().unwrap();
    l.d.call("run.interrupt", json!({"run_id":old}));
    l.status(next, "interrupted");
    let queue = l.d.call("run.queued", json!({"run_id":next}));
    assert_eq!(queue["paused"], true, "a stale Stop control pauses the successor");
    assert_eq!(queue["queued"].as_array().unwrap().len(), 2);
    assert_eq!(queue["queued"][0]["text"], "typed direction");
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(l.turns(next).len(), 1, "migrated messages stay queued");
    let first = queue["queued"][0]["id"].as_i64().unwrap();
    assert_eq!(l.d.call("run.queued", json!({"run_id":old})), queue);
    assert_eq!(l.d.call("run.unqueue", json!({"run_id":old,"id":first}))["removed"], 1);
    l.d.call("run.queue", json!({"run_id":old,"text":"late addition"}));
    assert_eq!(l.d.call("run.clear_queue", json!({"run_id":old}))["removed"], 2);
    l.d.call("run.queue", json!({"run_id":old,"text":"send explicitly"}));
    l.behave("network", "ok");
    l.d.call("run.resume_queue", json!({"run_id":old}));
    l.status(next, "completed");
    assert_eq!(l.turns(next).len(), 2);
    assert_eq!(l.turns(next)[1]["prompt"], "send explicitly");
}

#[test]
fn ac265_stop_resolves_ownership_that_changes_after_its_queue_pause() {
    let t = tmp(); let gate = t.path().join("stop.gate");
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()],
        &[("OVERSEER_TEST_STOP_AFTER_PAUSE_GATE", gate.to_str().unwrap())]);
    l.set(json!({"enabled":false})); l.degraded(OPENAI_DOWN, "OpenAI unreachable"); l.behave("network", "stall");
    let c = l.start("codex", "say original work", None); let old = run_id(&c);
    l.status(&old, "waiting_for_connection");
    l.d.call("run.queue", json!({"run_id":old,"text":"first direction"}));
    l.d.call("run.queue", json!({"run_id":old,"text":"second direction"}));
    let next = std::thread::scope(|scope| {
        let stopped = scope.spawn(|| l.d.try_call("run.interrupt", json!({"run_id":old})));
        let end = Instant::now() + Duration::from_secs(10);
        while !gate.with_extension("paused").exists() {
            assert!(Instant::now() < end, "Stop never paused before the handoff");
            std::thread::sleep(Duration::from_millis(10));
        }
        let moved = l.d.call("run.handoff", json!({"run_id":old,"to":"anthropic"}));
        let next = moved["successor"]["id"].as_str().unwrap().to_string();
        assert_eq!(l.d.run(&old)["status"], "handed_off");
        assert_eq!(l.d.call("run.queued", json!({"run_id":next}))["paused"], true);
        std::fs::write(&gate, "release Stop").unwrap();
        assert_eq!(stopped.join().unwrap().unwrap()["ok"], true);
        next
    });
    l.status(&next, "interrupted");
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(l.turns(&next).len(), 1, "Stop cannot send the migrated queue");
    assert_eq!(l.d.call("run.queued", json!({"run_id":next}))["queued"].as_array().unwrap().len(), 2);
}

#[test]
fn manual_and_continuity_handoffs_keep_exact_mod_plans_without_relabelling_local_bypass() {
    let l = lab();
    let preview = l.d.call(
        "mods.preview",
        json!({"source":"bundled:clear-prose","operation":"install"}),
    );
    let version = l.d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"confirm":true}),
    )["version"]
        .clone();
    let revision = l.d.call("mods.list", json!({}))["revision"].clone();
    l.d.call("mods.bind", json!({"expected_revision":revision,"binding":{
        "mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],
        "scope":{"kind":"all_agents"},"enabled":true
    }}));
    l.set(json!({"enabled":false}));
    l.offline();
    l.behave("network", "ok");
    let first = run_id(&l.start("codex", "write manual-mod.txt manual; say done", None));
    l.status(&first, "waiting_for_connection");
    let moved =
        l.d.call("run.handoff", json!({"run_id":first,"to":"local"}));
    let manual = moved["successor"]["id"].as_str().unwrap();
    l.status(manual, "completed");
    // The turn left waiting is the task's own words: the successor is not handed them again as
    // "the user's last message" wrapped in the Mods text that turn started with (production: a long text mod filled the clipped message and cut the user's words off).
    let handed = l.turns(manual)[0]["prompt"].as_str().unwrap().to_string();
    assert!(!handed.contains("The user's last message"), "{handed}");
    assert!(!handed.contains("[Optional Overseer Mods"), "the Mods text is never the user's message: {handed}");
    let before = l.d.call("mods.why", json!({"run_id":first}))["last_turn"].clone();
    let after = l.d.call("mods.why", json!({"run_id":manual}))["last_turn"].clone();
    assert_eq!(
        before["applied_fingerprints"],
        json!([version["fingerprint"].clone()])
    );
    assert!(
        after["applied_fingerprints"].as_array().unwrap().is_empty(),
        "{after}"
    );
    assert_eq!(after["plan"]["decisions"][0]["delivery"], "unsupported");
    assert_eq!(after["text"], "");
    assert_ne!(
        before["plan_fingerprint"], after["plan_fingerprint"],
        "the new harness gets its own resolved plan"
    );
    assert_eq!(after["plan_fingerprint"].as_str().unwrap().len(), 64);

    l.set(json!({"enabled":true}));
    let automatic_first =
        run_id(&l.start("codex", "write automatic-mod.txt automatic; say done", None));
    let automatic = l.successor(&automatic_first);
    l.status(&automatic, "completed");
    let predecessor = l.d.call("mods.why", json!({"run_id":automatic_first}))["last_turn"].clone();
    let successor = l.d.call("mods.why", json!({"run_id":automatic}))["last_turn"].clone();
    assert_eq!(
        predecessor["applied_fingerprints"],
        json!([version["fingerprint"].clone()])
    );
    assert!(
        successor["applied_fingerprints"]
            .as_array()
            .unwrap()
            .is_empty(),
        "{successor}"
    );
    assert_eq!(successor["plan"]["decisions"][0]["delivery"], "unsupported");
    assert_eq!(successor["text"], "");
    assert_ne!(
        predecessor["plan_fingerprint"],
        successor["plan_fingerprint"]
    );
    assert_eq!(successor["plan_fingerprint"].as_str().unwrap().len(), 64);
}

/// Overseer's own conversation follows Continuity to the local model like any agent (AC-197):
/// offline, its Claude Code turn fails, and the conversation continues on the checked local model
/// with OpenCode, says so in the conversation, and the next words go to the local run.
#[test]
fn ac197_overseers_own_conversation_continues_on_the_local_model_offline() {
    let l = lab();
    l.d.call("overseer.chat_tools", json!({"mode": "restricted"}));
    l.d.call("overseer.session", json!({}));
    l.d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    // The owner chose Overseer's account (as every desktop client does).
    let account = l.d.call("profile.create", json!({"name": "Owner Claude", "harness": "claude"}));
    let manual = json!({"manual": {"account": account["id"], "harness": "claude", "model": ""}});
    l.d.call("client.preferences.set", manual.clone());
    l.offline();
    l.behave("ok", "network");
    l.d.call("overseer.send", json!({"text": "What is everyone doing?; say Two agents are working;", "surface": "ctl", "harness": "claude"}));
    let conversation = l.d.call("overseer.session", json!({}))["id"].clone();
    let first = l.d.call("overseer.session", json!({}))["run_id"].as_str().unwrap().to_string();
    let next = l.successor(&first);
    // Overseer's own runs are in no agents list: read them with the hidden ones.
    let hidden = |id: &str| l.d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap_or(Value::Null);
    let at = Instant::now();
    let done = loop {
        let r = hidden(&next);
        if r["status"] == "completed" { break r; }
        assert!(at.elapsed() < Duration::from_secs(30), "the local Overseer run never completed: {r}");
        std::thread::sleep(Duration::from_millis(30));
    };
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str()), (Some("opencode-serve"), Some("local-ollama")), "{done}");
    let s = l.d.call("overseer.session", json!({}));
    assert_eq!(s["id"], conversation, "the same conversation: {s}");
    assert_eq!(s["run_id"], next.as_str(), "the conversation follows the local successor: {s}");
    let messages = s["messages"].as_array().unwrap();
    assert!(messages.iter().any(|m| m["source"] == "system" && m["card"]["kind"] == "continuity"
        && m["text"].as_str().unwrap().contains("qwen3-coder:30b") && m["text"].as_str().unwrap().contains("local")), "the conversation says it went local: {messages:?}");
    // Overseer has the same access on the local model as on Claude Code and Codex: OpenCode's build agent, never its plan agent, with the daemon's `overseerd mcp`
    // server and the same built-ins off. Read-only comes from the tools, never from plan mode.
    let asked = l.asked_of_opencode();
    let session = asked.iter().find(|r| r["method"] == "POST" && r["path"] == "/session").unwrap();
    assert_eq!(session["body"]["agent"], "build", "{session}");
    assert!(asked.iter().filter(|r| r["path"].as_str().is_some_and(|p| p.ends_with("/prompt_async"))).all(|r| r["body"]["agent"] == "build"), "{asked:?}");
    let started = asked.iter().find(|r| r["start"] == true).unwrap();
    let inline: Value = serde_json::from_str(started["configContent"].as_str().expect("the server gets Overseer's inline config")).unwrap();
    let server = &inline["mcp"]["overseer"];
    assert_eq!((server["type"].as_str(), server["enabled"].as_bool(), server["command"][1].as_str()), (Some("local"), Some(true), Some("mcp")), "{inline}");
    for builtin in ["bash", "edit", "write", "patch", "multiedit", "webfetch", "websearch", "task", "todowrite", "question", "plan_enter", "plan_exit"] {
        assert_eq!(inline["tools"][builtin], false, "{builtin} is off: {inline}");
    }
    assert!(inline["tools"].as_object().unwrap().keys().all(|k| !k.starts_with("overseer")), "none of Overseer's tools is hidden: {inline}");
    let moved = l.kinds(&next, "role_moved");
    assert_eq!((moved[0]["role"].as_str(), moved[0]["mode"].as_str()), (Some("overseer"), None), "no plan mode is kept with it: {moved:?}");
    // A client writing the same choice again keeps the conversation (it is the route Overseer
    // started on); before, it compared the local successor's and archived the whole conversation.
    l.d.call("client.preferences.set", manual);
    assert_eq!(l.d.call("overseer.session", json!({}))["id"], conversation, "the conversation is kept");
    // The next words are Overseer's next turn on the local run, in the same conversation.
    let n = l.turns(&next).len();
    l.d.call("overseer.send", json!({"text": "And now?; say One agent is working;", "surface": "ctl"}));
    let at = Instant::now();
    while !(hidden(&next)["status"] == "completed" && l.turns(&next).len() == n + 1) {
        assert!(at.elapsed() < Duration::from_secs(30), "the next turn never ran on the local run: {}", hidden(&next));
        std::thread::sleep(Duration::from_millis(30));
    }
    let after = l.d.call("overseer.session", json!({}));
    assert_eq!((after["id"].clone(), after["run_id"].clone()), (conversation, json!(next)), "the same conversation, on the local run");
    assert!(after["messages"].as_array().unwrap().iter().any(|m| m["text"] == "What is everyone doing?; say Two agents are working;"), "the earlier words are still on screen");
}

/// A local server that can't show Overseer's chat its tools (here its config hides them) is never
/// where the chat goes: the launch is refused before anything starts, the owner's words stay, and
/// the chat says plainly why it waits. No session is opened on the local model.
#[test]
fn overseers_chat_waits_instead_of_moving_where_its_tools_cannot_be_shown() {
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()],
        &[("OVERSEER_TEST_OPENCODE_SERVE_HIDES_TOOLS", "1")]);
    l.d.call("overseer.session", json!({}));
    l.d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let account = l.d.call("profile.create", json!({"name": "Owner Claude", "harness": "claude"}));
    l.d.call("client.preferences.set", json!({"manual": {"account": account["id"], "harness": "claude", "model": ""}}));
    l.offline();
    l.behave("ok", "network");
    l.d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    let first = l.d.call("overseer.session", json!({}))["run_id"].as_str().unwrap().to_string();
    let words = "Waiting for a connection: Overseer's tools aren't available on Local models";
    let at = Instant::now();
    let messages = loop {
        let s = l.d.call("overseer.session", json!({}));
        let messages = s["messages"].as_array().unwrap().clone();
        if messages.iter().any(|m| m["source"] == "system" && m["text"].as_str().is_some_and(|t| t.starts_with(words))) { break messages; }
        assert!(at.elapsed() < Duration::from_secs(30), "the chat never said why it waits: {messages:?}");
        std::thread::sleep(Duration::from_millis(50));
    };
    // The owner's words are kept, on the run that holds them; nothing answered them.
    assert!(messages.iter().any(|m| m["text"] == "What is everyone doing?"), "{messages:?}");
    assert!(!messages.iter().any(|m| m["source"] == "overseer"), "answered without its tools: {messages:?}");
    assert_eq!(l.d.call("overseer.session", json!({}))["run_id"], first.as_str(), "the chat stays on the run that holds the words");
    let held = l.d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == first.as_str()).cloned().unwrap();
    assert_eq!(held["status"], "waiting_for_connection", "{held}");
    assert!(l.handoffs().iter().all(|h| h["predecessor"] != first.as_str()), "the chat moved: {:?}", l.handoffs());
    assert!(!l.asked_of_opencode().iter().any(|r| r["method"] == "POST" && r["path"] == "/session"), "a local session was opened");
}

// ---------------------------------------------------------------- AC-315, AC-322

/// A task never moves to another agent by itself: its provider unreachable, the
/// other provider is only offered; no failover, local model or other provider takes it (AC-315).
#[test]
fn ac315_a_task_the_owner_started_never_moves_to_another_account_by_itself() {
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()], &[("OVERSEER_TEST_STALL_MS", "500")]);
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    l.behave("network", "ok");
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "prompt": "write kept.txt hello; say done", "title": "kept"}));
    let run = run_id(&c);
    l.until(&run, "the turn failed on the network", |r| !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap_or("")));
    std::thread::sleep(Duration::from_secs(3));
    assert!(l.handoffs().is_empty(), "work moved to another account: {:?}", l.handoffs());
    assert!(l.starts("claude").is_empty() && l.asked_of_opencode().is_empty(), "another account was started");
    let state = l.d.call("state", json!({}));
    let task = state["tasks"].as_array().unwrap().iter().find(|t| t["id"] == c["task"]["id"]).unwrap();
    assert!(task.get("account_switch").is_none(), "no per-task switch permission or set: {task}");
}

/// Overseer moves a task only onto accounts that are on, in groups that are on (AC-312): a group
/// that is off is not a way out.
#[test]
fn ac322_a_switch_goes_only_to_an_account_that_is_on() {
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()], &[("OVERSEER_TEST_STALL_MS", "500")]);
    // The task's account is in Own; Claude is in Work, which is off.
    let own = l.d.call("account_group.add", json!({"name": "Own"}))["group"]["id"].as_str().unwrap().to_string();
    let work = l.d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    l.d.call("account.move", json!({"id": "system-codex", "group_id": own}));
    l.d.call("account.move", json!({"id": "system-claude", "group_id": work}));
    l.d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    l.behave("network", "ok");
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "prompt": "write moved.txt hello; say done", "title": "moved"}));
    let run = run_id(&c);
    l.until(&run, "the turn failed on the network", |r| !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap_or("")));
    std::thread::sleep(Duration::from_secs(3));
    assert!(l.handoffs().is_empty(), "work moved onto an account whose group is off: {:?}", l.handoffs());
    assert!(l.starts("claude").is_empty() && l.asked_of_opencode().is_empty());
    let targets = l.d.call("run.targets", json!({"run_id": run}));
    assert!(targets["online"].as_array().unwrap().iter().all(|t| t["profile_id"] != "system-claude"), "an off account was offered: {targets}");
    // The failover asked for by name is refused, and a move onto the account itself gets the
    // check's typed refusal (AC-312); nothing starts.
    let asked = l.d.try_call("run.handoff", json!({"run_id": run, "to": "anthropic"})).unwrap_err();
    assert!(asked.contains("cannot take the work now"), "{asked}");
    let typed = l.d.raw(format!("{}\n", json!({"id": 1, "method": "run.limit_action", "params": {"run_id": run, "action": "continue", "by": "the auto level", "profile": "system-claude"}})).as_bytes());
    let typed: Value = serde_json::from_str(&typed).unwrap();
    assert_eq!(typed["error"]["code"], "account_group_off", "{typed}");
    // The account itself off, in its group turned back on (AC-324): the same.
    l.d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    l.d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    let targets = l.d.call("run.targets", json!({"run_id": run}));
    assert!(targets["online"].as_array().unwrap().iter().all(|t| t["profile_id"] != "system-claude"), "an account that is off was offered: {targets}");
    assert!(l.handoffs().is_empty() && l.starts("claude").is_empty());
    // Back on: Claude is offered again, and the owner's pick moves the task there.
    l.d.call("account.set_enabled", json!({"id": "system-claude", "enabled": true}));
    let targets = l.d.call("run.targets", json!({"run_id": run}));
    assert!(targets["online"].as_array().unwrap().iter().any(|t| t["profile_id"] == "system-claude"), "{targets}");
}

/// AC-325: with Continuity on and the network down, a task goes local while the local models'
/// group (Personal) is on and comes back when the connection does; with that group off it waits
/// and says why.
#[test]
fn ac325_offline_goes_local_only_while_the_local_models_group_is_on() {
    let l = lab();
    l.offline();
    l.behave("network", "ok");
    // The local models are in Personal, which is on.
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "prompt": "write local.txt made offline; say done", "title": "personal"}));
    let first = run_id(&c);
    let local = l.successor(&first);
    let done = l.status(&local, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str()), (Some("opencode-serve"), Some("local-ollama")));
    // Back online: after 20 seconds steady, Overseer switches it back to Codex.
    l.behave("ok", "ok");
    l.online();
    l.holding(&local, true);
    l.clock(20_000);
    let back = l.successor(&local);
    assert_eq!(l.status(&back, "completed")["harness"], "codex-app", "it came back");

    // Personal off, the task's own account in Work (the default login moved there): offline, it
    // waits with the reason, and no local model is asked.
    let work = l.d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    l.d.call("account.move", json!({"id": "system-codex", "group_id": work}));
    l.d.call("account_group.set_enabled", json!({"id": "personal", "enabled": false}));
    l.offline();
    l.behave("network", "ok");
    let asked = l.asked_of_opencode().len();
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "prompt": "write work.txt hello; say done", "title": "work"}));
    let run = run_id(&c);
    l.status(&run, "waiting_for_connection");
    let at = Instant::now();
    let note = loop {
        if let Some(n) = l.kinds(&run, "retry").iter().find_map(|r| r["note"].as_str().map(str::to_string)) { break n; }
        assert!(at.elapsed() < Duration::from_secs(15), "no reason given: {:?}", l.kinds(&run, "retry"));
        std::thread::sleep(Duration::from_millis(50));
    };
    assert!(note.contains("Personal"), "the reason names the local models' group: {note}");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(l.d.run(&run)["status"], "waiting_for_connection");
    assert!(!l.handoffs().iter().any(|h| h["predecessor"] == run.as_str()), "it did not go local");
    assert_eq!(l.asked_of_opencode().len(), asked, "no local model was asked");
}

/// Failover moves a task only onto accounts that are on. With OpenAI down, a task goes to the
/// Claude Code account in its group, never to the default Claude login, whose group is off.
#[test]
fn failover_goes_only_to_accounts_whose_group_is_on() {
    let l = lab();
    let own = l.d.call("account_group.add", json!({"name": "Own"}))["group"]["id"].as_str().unwrap().to_string();
    let other = l.d.call("account_group.add", json!({"name": "Other"}))["group"]["id"].as_str().unwrap().to_string();
    l.d.call("account.move", json!({"id": "system-codex", "group_id": own}));
    l.d.call("account.move", json!({"id": "system-claude", "group_id": other}));
    let inside = l.d.call("account.create", json!({"provider": "anthropic", "name": "Claude Own", "group_id": own}))["account"]["id"].as_str().unwrap().to_string();
    l.d.call("account_group.set_enabled", json!({"id": other, "enabled": false}));
    l.degraded(OPENAI_DOWN, "OpenAI unreachable");
    l.behave("network", "ok");
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "prompt": "write failover.txt inside; say done", "title": "inside"}));
    let first = run_id(&c);
    // Offered, not taken: the offer is the Claude account that is on.
    l.status(&first, "waiting_for_connection");
    let offers = l.offers(&first);
    assert!(offers.iter().all(|o| o["account"] != "claude (existing login)") && offers[0]["to"] == "anthropic", "{offers:?}");
    let next = l.d.call("run.handoff", json!({"run_id": first, "to": "anthropic"}))["successor"]["id"].as_str().unwrap().to_string();
    let done = l.status(&next, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str()), (Some("claude"), Some(inside.as_str())), "{done}");
    let targets = l.d.call("run.targets", json!({"run_id": next}));
    assert!(targets["online"].as_array().unwrap().iter().all(|t| t["profile_id"] != "system-claude"), "its group is off: {targets}");
}

/// AC-315: an owner-started Codex task at its usage limit, with no other Codex account, goes on
/// on Claude Code in the same run; with Claude Code at its limit too, on a local model.
#[test]
fn ac315_a_usage_limit_moves_down_the_order_to_claude_code_then_local() {
    let l = lab();
    l.online();
    l.behave("quota", "ok");
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "codex", "prompt": "write limited.txt hi; say done", "title": "limited"}));
    let run = run_id(&c);
    let on_claude = l.until(&run, "done on Claude Code", |r| r["profile_id"] == "system-claude" && r["status"] == "completed");
    assert_eq!(on_claude["harness"], "claude");
    assert!(l.handoffs().is_empty(), "the same run: {:?}", l.handoffs());
    assert_eq!(l.starts("claude").len(), 1, "one Claude Code turn");
    l.behave("quota", "quota");
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "write more.txt hi; say done"}));
    let local = l.successor(&run);
    assert_eq!(l.status(&local, "completed")["harness"], "opencode-serve");
    std::thread::sleep(Duration::from_secs(1));
    let handoffs = l.handoffs();
    assert_eq!(handoffs.len(), 1, "{handoffs:?}");
    assert_eq!(handoffs[0]["reason"], "quota_exhausted:anthropic");
    assert_eq!(l.starts("claude").len(), 2, "no retry loop on Claude Code");
}

/// AC-323: Overseer's own account turned off with Continuity on: its reply moves to an account
/// that is on, and the conversation says which account answered.
#[test]
fn ac323_overseers_reply_moves_when_its_account_is_off_and_continuity_is_on() {
    let l = lab();
    l.online();
    l.behave("ok", "ok");
    l.d.call("overseer.session", json!({}));
    l.d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let work = l.d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    let account = l.d.call("account.create", json!({"provider": "anthropic", "name": "Claude W", "group_id": work}))["account"]["id"].as_str().unwrap().to_string();
    l.d.call("client.preferences.set", json!({"manual": {"account": account, "harness": "claude", "model": ""}}));
    let hidden = |id: &str| l.d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap_or(Value::Null);
    let settle = |id: &str| { let at = Instant::now(); loop { let r = hidden(id); if !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap_or("")) && !r.is_null() { return r; } assert!(at.elapsed() < Duration::from_secs(30), "{r}"); std::thread::sleep(Duration::from_millis(50)); } };
    l.d.call("overseer.send", json!({"text": "hello", "surface": "ctl", "harness": "claude"}));
    let first = l.d.call("overseer.session", json!({}))["run_id"].as_str().unwrap().to_string();
    assert_eq!(settle(&first)["profile_id"], account.as_str());
    // Work off: the next message moves to an account that is on, and says which.
    l.d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let sent = l.d.call("overseer.send", json!({"text": "and now?", "surface": "ctl"}));
    let next = sent["run_id"].as_str().unwrap_or_else(|| panic!("{sent}")).to_string();
    assert_ne!(next, first, "{sent}");
    let done = settle(&next);
    assert_eq!(done["status"], "completed", "{done}");
    assert_ne!(done["profile_id"], account.as_str());
    let s = l.d.call("overseer.session", json!({}));
    assert_eq!(s["run_id"], next.as_str(), "the conversation follows the move");
    let line = s["messages"].as_array().unwrap().iter().find(|m| m["card"]["kind"] == "account_moved").cloned().unwrap_or_else(|| panic!("{s}"));
    assert_eq!(line["text"].as_str().unwrap(), format!("Overseer answers on {}: Overseer's account (Work · Claude W) is turned off", sent["moved_to"].as_str().unwrap()));
    assert!(sent["moved_to"].as_str().unwrap().starts_with("Personal · "), "{sent}");
}

/// Gemini (docs/rfcs/gemini-harness.md): the owner can move a task to or from Gemini, only onto an
/// account the task may use, and never in a looser mode. Continuity moves a task to Gemini by itself
/// only when the owner lists `google` in the provider order.
#[test]
fn a_task_moves_to_and_from_gemini_within_its_accounts_and_mode() {
    let gemini = repo_root().join("fixtures/gemini-acp/fake-gemini.js");
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k()], &[("OVERSEER_GEMINI_PATH", gemini.to_str().unwrap())]);
    l.online();
    l.behave("ok", "ok");
    let account = l.d.call("account.create", json!({"provider": "google", "name": "Work Gemini"}))["account"].clone();
    let id = account["id"].as_str().unwrap().to_string();
    let dir = PathBuf::from(account["home"].as_str().unwrap()).join("gemini/.gemini");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("settings.json"), r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#).unwrap();
    std::fs::write(dir.join("oauth_creds.json"), "{}").unwrap();
    let gemini_args = || -> Vec<Vec<String>> {
        std::fs::read_to_string(dir.join("fixture-requests.jsonl")).unwrap_or_default().lines().map(|l| serde_json::from_str::<Value>(l).unwrap())
            .filter(|v| v.get("argv").is_some()).map(|v| v["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect()).collect()
    };

    // To Gemini: offered to the owner with the same mode, on the Gemini account.
    let c = l.start("claude", "say done", Some("manual"));
    let run = run_id(&c);
    l.status(&run, "completed");
    let targets = l.d.call("run.targets", json!({"run_id": run}))["online"].clone();
    let to_gemini = targets.as_array().unwrap().iter().find(|t| t["to"] == "google").cloned().expect("Gemini is offered");
    assert_eq!((to_gemini["label"].as_str(), to_gemini["account"].as_str(), to_gemini["mode"].as_str(), to_gemini["difference"].clone()), (Some("Gemini"), Some("Work Gemini"), Some("manual"), Value::Null));
    let moved = l.d.call("run.handoff", json!({"run_id": run, "to": "google"}));
    let on_gemini = moved["successor"]["id"].as_str().unwrap().to_string();
    let done = l.status(&on_gemini, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str()), (Some("gemini"), Some(id.as_str())));
    let last = gemini_args().pop().unwrap();
    assert_eq!(last[last.iter().position(|a| a == "--approval-mode").unwrap() + 1], "default", "Ask first stays Ask first");

    // From Gemini: Auto there ran as Accept edits, so it moves on as Accept edits, never Auto.
    let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "gemini", "profile_id": id, "prompt": "say from gemini", "title": "g", "permission_mode": "auto"}));
    let from = run_id(&c);
    l.status(&from, "completed");
    let targets = l.d.call("run.targets", json!({"run_id": from}))["online"].clone();
    assert!(!targets.as_array().unwrap().iter().any(|t| t["to"] == "google"), "not to itself");
    let to_claude = targets.as_array().unwrap().iter().find(|t| t["to"] == "anthropic").unwrap();
    assert_eq!(to_claude["mode"], "acceptEdits");
    let moved = l.d.call("run.handoff", json!({"run_id": from, "to": "anthropic"}));
    let on_claude = moved["successor"]["id"].as_str().unwrap().to_string();
    assert_eq!(l.status(&on_claude, "completed")["harness"], "claude");
    let started = l.starts("claude").into_iter().next_back().unwrap();
    let args: Vec<&str> = started["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap()).collect();
    assert_eq!(args[args.iter().position(|a| *a == "--permission-mode").unwrap() + 1], "acceptEdits");

    // An account the task may not use is never a target.
    l.set(json!({"excludedProfiles": [id]}));
    let c = l.start("claude", "say again", Some("manual"));
    let run = run_id(&c);
    l.status(&run, "completed");
    let targets = l.d.call("run.targets", json!({"run_id": run}))["online"].clone();
    assert!(!targets.as_array().unwrap().iter().any(|t| t["to"] == "google"), "{targets}");
    assert!(l.d.try_call("run.handoff", json!({"run_id": run, "to": "google"})).unwrap_err().contains("cannot take the work now"));
    l.set(json!({"excludedProfiles": []}));

    // By itself, Continuity does not move work to Gemini unless the owner listed it.
    l.degraded(BOTH_DOWN, "Claude and OpenAI unreachable");
    l.behave("network", "network");
    let c = l.start("claude", "write g2.txt two; say done", Some("auto"));
    let next = l.successor(&run_id(&c));
    assert_ne!(l.d.run(&next)["harness"], "gemini");
}

/// AC-341 inside account groups (AC-308): a Gemini account sits in a group like any other, and a
/// task may move to it only while that group is on.
#[test]
fn a_gemini_account_in_a_group_is_a_target_only_while_its_group_is_on() {
    let gemini = repo_root().join("fixtures/gemini-acp/fake-gemini.js");
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k()], &[("OVERSEER_GEMINI_PATH", gemini.to_str().unwrap())]);
    l.online();
    l.behave("ok", "ok");
    let own = l.d.call("account_group.add", json!({"name": "Own"}))["group"]["id"].as_str().unwrap().to_string();
    let work = l.d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    l.d.call("account.move", json!({"id": "system-claude", "group_id": own}));
    let created = l.d.call("account.create", json!({"provider": "google", "name": "Gemini W", "group_id": work}));
    assert_eq!(created["group_id"].as_str(), Some(work.as_str()), "{created}");
    let account = created["account"].clone();
    let id = account["id"].as_str().unwrap().to_string();
    let dir = PathBuf::from(account["home"].as_str().unwrap()).join("gemini/.gemini");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("settings.json"), r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#).unwrap();
    std::fs::write(dir.join("oauth_creds.json"), "{}").unwrap();
    let finished = |prompt: &str| {
        let c = l.d.call("task.create", json!({"repo": l.repo, "harness": "claude", "prompt": prompt, "title": prompt,
            "permission_mode": "manual"}));
        assert_eq!(c["launch_error"], Value::Null, "{c}");
        let run = run_id(&c);
        l.status(&run, "completed");
        run
    };

    // Work off: the Gemini account in it is never offered, and a move to it is refused.
    l.d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let run = finished("say own");
    let targets = l.d.call("run.targets", json!({"run_id": run}))["online"].clone();
    assert!(!targets.as_array().unwrap().iter().any(|t| t["to"] == "google"), "its group is off: {targets}");
    assert!(l.d.try_call("run.handoff", json!({"run_id": run, "to": "google"})).unwrap_err().contains("cannot take the work now"));

    // Work on: it is offered with the same mode, and the move lands on it.
    l.d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    let run = finished("say both");
    let targets = l.d.call("run.targets", json!({"run_id": run}))["online"].clone();
    let to_gemini = targets.as_array().unwrap().iter().find(|t| t["to"] == "google").cloned().unwrap_or_else(|| panic!("its group is on: {targets}"));
    assert_eq!((to_gemini["account"].as_str(), to_gemini["mode"].as_str()), (Some("Gemini W"), Some("manual")));
    let moved = l.d.call("run.handoff", json!({"run_id": run, "to": "google"}));
    let on_gemini = moved["successor"]["id"].as_str().unwrap().to_string();
    let done = l.status(&on_gemini, "completed");
    assert_eq!((done["harness"].as_str(), done["profile_id"].as_str()), (Some("gemini"), Some(id.as_str())));
}

/// AC-279, AC-276, AC-275: Claude Code's sign-in failure while the Mac is offline (the line it
/// prints when its OAuth refresh cannot reach Anthropic, as in
/// `fixtures/transcripts/claude-2.1.246-auth-expired-live.jsonl`) is the connection's trouble:
/// Continuity keeps the turn and plays nothing. Back online, the same run sends it again and
/// finishes: one start (the reconnect is not a start), one completion, no sign-in line.
#[test]
fn ac279_a_sign_in_failure_while_offline_waits_silently_and_the_reconnect_completes_once() {
    let fixture = tmp();
    let gate = fixture.path().join("gate");
    std::fs::create_dir_all(&gate).unwrap();
    let claude_mode = fixture.path().join("claude-mode");
    std::fs::write(&claude_mode, "auth").unwrap();
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let audio_log = fixture.path().join("audio.log");
    let l = lab_in(
        vec![],
        &[
            ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
            ("CLAUDE_FIXTURE_MODE_FILE", claude_mode.to_str().unwrap()),
            ("CLAUDE_FIXTURE_AUTH_RUN_GATE", gate.to_str().unwrap()),
            ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "CONTINUITY_FIXTURE,CONTINUITY_LOG,CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_AUTH_RUN_GATE"),
        ],
    );
    let _audio_pack = enable_twelve_line_audio(&l.d);
    l.online();
    let run = run_id(&l.start("claude", "say signed in", None));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !gate.join("agent-ready").exists() {
        assert!(Instant::now() < deadline, "the Claude turn never started");
        std::thread::sleep(Duration::from_millis(20));
    }
    l.offline();
    std::fs::write(&claude_mode, "echo").unwrap();
    std::fs::write(gate.join("agent-release"), "release").unwrap();
    let waiting = l.status(&run, "waiting_for_connection");
    assert!(waiting["exit_reason"].as_str().is_some_and(|r| r.contains("could not check the sign-in while offline")), "{waiting}");
    std::thread::sleep(Duration::from_millis(1500));
    let offline = audio_lines(&audio_log);
    for key in ["agent_sign_in_required", "agent_failed", "agent_cannot_continue", "agent_complete"] {
        assert!(!offline.contains(&format!("folder:{key}")), "temporary connectivity is silent: {key}: {offline:?}");
    }

    l.online();
    l.status(&run, "completed");
    wait_for_audio(&audio_log, "agent_complete");
    std::thread::sleep(Duration::from_millis(500));
    let heard = audio_lines(&audio_log);
    for (key, n) in [("agent_started", 1), ("agent_complete", 1), ("agent_sign_in_required", 0), ("agent_failed", 0), ("agent_cannot_continue", 0)] {
        assert_eq!(heard.iter().filter(|line| **line == format!("folder:{key}")).count(), n, "{key}: {heard:?}");
    }
    assert_eq!(l.turns(&run).len(), 1, "the same turn was sent again, not a new one");
}

/// A turn of Overseer's chat that waited for a connection and is sent again is the same turn: it
/// has its origin (the owner's, whose words it carries), so the actions Overseer asks for in it
/// are not refused, even when none was recorded the first time.
#[test]
fn overseers_waiting_turn_sent_again_has_its_origin() {
    let l = lab_in(vec![ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k(), ollama::qwen25_coder_14b()],
        &[("OVERSEER_TEST_OPENCODE_SERVE_HIDES_TOOLS", "1")]);
    l.d.call("overseer.session", json!({}));
    l.d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let account = l.d.call("profile.create", json!({"name": "Owner Claude", "harness": "claude"}));
    l.d.call("client.preferences.set", json!({"manual": {"account": account["id"], "harness": "claude", "model": ""}}));
    l.offline();
    l.behave("ok", "network");
    l.d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    let first = l.d.call("overseer.session", json!({}))["run_id"].as_str().unwrap().to_string();
    let chat_is = |status: &str| {
        let at = Instant::now();
        loop {
            let run = l.d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == first.as_str()).cloned().unwrap_or(Value::Null);
            if run["status"] == status { return; }
            assert!(at.elapsed() < Duration::from_secs(30), "the chat never was {status}: {run}");
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    chat_is("waiting_for_connection");
    let turn = l.turns(&first)[0]["id"].as_str().unwrap().to_string();
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    let origin = || db.query_row("SELECT cause FROM overseer_turns WHERE turn_id=?1", [&turn], |r| r.get::<_, String>(0)).ok();
    assert_eq!(origin().as_deref(), Some("owner"), "the first send records it");
    // A turn whose origin was never written (a state no client can ask for).
    db.execute("DELETE FROM overseer_turns WHERE turn_id=?1", [&turn]).unwrap();

    l.behave("ok", "ok");
    l.online();
    chat_is("completed");
    assert_eq!(l.turns(&first).len(), 1, "the same turn was sent again, not a new one");
    assert_eq!(origin().as_deref(), Some("owner"), "the turn sent again has its origin");
}
