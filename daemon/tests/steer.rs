//! Steering a working agent (the rule: Enter steers, Ctrl+Enter queues):
//! `run.steer` puts the message into the running turn through the harness's own mid-turn input,
//! or queues it, saying why, where the harness has none; `run.queue` delivers when the turn ends.
//! Real daemon, SYNTHETIC harness fixtures only (Claude Code stream-json shapes from 2.1.311's
//! SDK schema, Codex app-server's v2 `turn/steer`), no model and no paid turn.
mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

// Each case owns a daemon and timing-bound fixtures: one at a time on a loaded Mac.
static ONE: Mutex<()> = Mutex::new(());
fn one() -> MutexGuard<'static, ()> { ONE.lock().unwrap_or_else(|p| p.into_inner()) }

fn fixture(name: &str) -> String { repo_root().join("fixtures/fake-harness").join(name).display().to_string() }
fn until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < end, "never {what}");
        std::thread::sleep(Duration::from_millis(40));
    }
}
/// The run's second turn has run to its end (the run's own status can still say the first
/// turn's "completed" for a moment after the second turn is recorded).
fn second_done(d: &Daemon, run: &str) -> bool {
    let t = turns(d, run);
    t.len() == 2 && t[1]["status"] == "completed" && d.run(run)["status"] == "completed" && queued(d, run).is_empty()
}
fn turns(d: &Daemon, run: &str) -> Vec<Value> { d.call("run.turns", json!({"run_id": run})).as_array().unwrap().clone() }
fn queued(d: &Daemon, run: &str) -> Vec<Value> { d.call("run.queued", json!({"run_id": run}))["queued"].as_array().unwrap().clone() }
fn kinds(d: &Daemon, run: &str, kind: &str) -> Vec<Value> { d.events(run).into_iter().filter(|e| e["kind"] == kind).collect() }
fn said(d: &Daemon, run: &str) -> Vec<String> {
    kinds(d, run, "output").iter().filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).collect()
}
fn trace(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}
fn lines(path: &Path) -> Vec<String> { std::fs::read_to_string(path).unwrap_or_default().lines().map(str::to_string).collect() }

struct Claude { d: Daemon, _r: tempfile::TempDir, repo: PathBuf, mode: PathBuf, trace: PathBuf }
impl Claude {
    fn start(mode: &str, version: Option<&str>, extra: &[(&str, &str)]) -> Claude {
        let r = tmp();
        let repo = repo(&r.path().join("repo"));
        let mode_file = r.path().join("mode");
        std::fs::write(&mode_file, mode).unwrap();
        let trace = r.path().join("steer-trace.jsonl");
        let fixture = fixture("claude-fixture.js");
        let mut env: Vec<(&str, &str)> = vec![("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()),
            ("FIXTURE_STEER_TRACE", trace.to_str().unwrap()), ("FIXTURE_STEER_STEP_MS", "150"), ("FIXTURE_SLOW_MS", "2500"),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_STEER_TRACE,FIXTURE_STEER_STEP_MS,FIXTURE_STEER_HOLD_RESULT,FIXTURE_SLOW_MS")];
        if let Some(v) = version { env.push(("CLAUDE_FIXTURE_VERSION", v)); }
        env.extend_from_slice(extra);
        let d = Daemon::start(&env);
        Claude { d, _r: r, repo, mode: mode_file, trace }
    }
    fn task(&self, prompt: &str) -> String {
        let run = run_id(&self.d.call("task.create", json!({"repo": self.repo, "harness": "claude", "title": prompt, "prompt": prompt})));
        self.d.wait_status(&run, |s| s == "running", 30);
        run
    }
    fn release(&self) { std::fs::write(self.mode.with_extension("release"), "go").unwrap(); }
    fn at(&self, at: &str) -> Vec<Value> { trace(&self.trace).into_iter().filter(|e| e["at"] == at).collect() }
}

#[test]
fn claude_steer_reaches_the_live_process_mid_turn_without_stopping_it() {
    let _one = one();
    let c = Claude::start("steer", Some("2.1.311"), &[]);
    let run = c.task("original work");
    until("the turn takes steps", 30, || c.at("step").len() >= 2);
    let sent = c.d.call("run.steer", json!({"run_id": run, "text": "use the new name"}));
    assert_eq!(sent["delivery"], "steered", "{sent}");
    assert_eq!(sent["native"], true);
    // The running process folds it into the turn it is working on.
    until("the message reaches the running turn", 20, || c.at("folded").iter().any(|e| e["text"] == "use the new name"));
    assert_eq!(c.d.run(&run)["status"], "running", "the turn keeps going");
    assert_eq!(c.at("turn").len(), 1, "no second turn was started");
    assert!(kinds(&c.d, &run, "interrupt_requested").is_empty(), "steering never stops the agent");
    assert!(queued(&c.d, &run).is_empty(), "nothing waits in the queue");
    let steered = kinds(&c.d, &run, "steered");
    assert_eq!(steered.len(), 1);
    assert_eq!(steered[0]["payload"]["text"], "use the new name", "the owner's message is in the run's history");
    assert_eq!(steered[0]["source"], "owner");
    // The turn keeps taking steps after the message, in the same process.
    let steps = c.at("step").len();
    until("more steps after the message", 20, || c.at("step").len() > steps);
    c.release();
    assert_eq!(c.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(turns(&c.d, &run).len(), 1, "one turn, steered");
    assert!(said(&c.d, &run).iter().any(|t| t == "steered: use the new name"), "{:?}", said(&c.d, &run));
    let pids: std::collections::BTreeSet<i64> = trace(&c.trace).iter().filter_map(|e| e["pid"].as_i64()).collect();
    assert_eq!(pids.len(), 1, "one live process took the message");
}

#[test]
fn claude_steer_after_the_turns_last_model_call_runs_in_the_same_process() {
    let _one = one();
    let c = Claude::start("steer", Some("2.1.311"), &[("FIXTURE_STEER_HOLD_RESULT", "1")]);
    let run = c.task("original work");
    until("the turn takes steps", 30, || !c.at("step").is_empty());
    c.release();
    // Its last model call is over; the result has not been written yet.
    until("the turn reaches its end", 20, || !c.at("ending").is_empty());
    assert_eq!(c.d.call("run.steer", json!({"run_id": run, "text": "one more thing"}))["delivery"], "steered");
    until("Claude Code queues it", 20, || c.at("queued").iter().any(|e| e["text"] == "one more thing"));
    std::fs::write(c.mode.with_extension("release.result"), "go").unwrap();
    // The result counts it as still queued: the session stays open and runs it next.
    until("the steered message runs", 30, || c.at("turn").iter().any(|e| e["text"] == "one more thing"));
    assert_eq!(c.d.wait_done(&run, 30)["status"], "completed");
    let results = c.at("result");
    assert_eq!(results.len(), 2, "{results:?}");
    let pids: std::collections::BTreeSet<i64> = trace(&c.trace).iter().filter_map(|e| e["pid"].as_i64()).collect();
    assert_eq!(pids.len(), 1, "the same process took it: its stdin was not closed under it");
    assert!(said(&c.d, &run).iter().any(|t| t == "finished: one more thing"));
    assert!(queued(&c.d, &run).is_empty());
}

#[test]
fn claude_versions_not_checked_for_steering_queue_the_message_and_say_so() {
    let _one = one();
    let c = Claude::start("steer", None, &[]);
    let run = c.task("original work");
    until("the turn takes steps", 30, || !c.at("step").is_empty());
    let sent = c.d.call("run.steer", json!({"run_id": run, "text": "after this"}));
    assert_eq!(sent["delivery"], "queued", "{sent}");
    assert_eq!(sent["native"], false);
    assert!(sent["why"].as_str().unwrap().contains("not checked"), "{sent}");
    let q = queued(&c.d, &run);
    assert_eq!(q.len(), 1);
    assert_eq!(q[0]["why"], sent["why"], "the queue says why it waits");
    assert!(c.at("queued").is_empty(), "nothing was written to the running process");
    c.release();
    until("the queued message is delivered after the turn", 40, || second_done(&c.d, &run));
    assert_eq!(turns(&c.d, &run)[1]["prompt"], "after this");
}

#[test]
fn steering_an_idle_agent_is_a_normal_follow_up() {
    let _one = one();
    let c = Claude::start("steer", Some("2.1.311"), &[]);
    c.release();
    let run = run_id(&c.d.call("task.create", json!({"repo": c.repo, "harness": "claude", "title": "idle", "prompt": "original work"})));
    assert_eq!(c.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(c.d.call("run.steer", json!({"run_id": run, "text": "and now this"}))["delivery"], "sent");
    until("the follow-up turn", 30, || second_done(&c.d, &run));
    assert_eq!(turns(&c.d, &run)[1]["prompt"], "and now this");
    assert!(kinds(&c.d, &run, "steered").is_empty());
}

fn agent_destination(d: &Daemon, run: &str) -> Value {
    let current = d.run(run);
    json!({
        "account":current["profile_id"].as_str().unwrap_or_default(),
        "harness":current["harness"], "model":current["model"].as_str().unwrap_or_default()
    })
}

#[test]
fn stale_agent_destination_cannot_interrupt_queue_or_start_a_turn() {
    let _one = one();
    let c = Claude::start("steer", Some("2.1.311"), &[]);
    let run = c.task("keep working");
    until("the agent can steer", 30, || !c.at("step").is_empty());
    let local = json!({"account":"local-ollama","harness":"opencode-serve","model":"ollama/demo:4b"});
    for method in ["run.steer", "run.queue", "run.redirect"] {
        let result = c.d.try_call(method, json!({
            "run_id":run, "text":"private fixture", "options":{"expected_route":local}
        }));
        assert!(result.unwrap_err().contains("destination changed"));
    }
    assert_eq!(c.d.run(&run)["status"], "running");
    assert!(queued(&c.d, &run).is_empty());
    assert!(!c.d.events(&run).iter().any(|e| e.to_string().contains("private fixture")));
    std::fs::write(&c.mode, "echo").unwrap();
    c.release();
    c.d.wait_status(&run, |s| s == "completed", 30);
    let send = |expected: &Value| c.d.try_call("run.follow_up", json!({
        "run_id":run, "prompt":"next fixture message", "expected_route":expected, "model":"haiku"
    }));
    assert!(send(&local).unwrap_err().contains("destination changed"));
    assert_eq!(turns(&c.d, &run).len(), 1);
    send(&agent_destination(&c.d, &run)).unwrap();
    until("the accepted model change finishes", 30, || second_done(&c.d, &run));
    assert_eq!(c.d.run(&run)["model"], "haiku");
}

#[test]
fn message_options_survive_steer_queue_redirect_and_follow_up() {
    let _one = one();
    let c = Claude::start("steer", Some("2.1.311"), &[]);
    let run = c.task("original work");
    until("the agent can steer", 30, || !c.at("step").is_empty());
    let message = |method: &str, text: &str, model: &str, effort: &str| {
        c.d.call(
            method,
            json!({"run_id": run, "text": text, "options": {
                "model": model, "effort": effort, "expected_route":agent_destination(&c.d, &run)
            }}),
        )
    };
    c.d.call("run.queue", json!({"run_id": run, "text": "older direction"}));
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let image = c.d.call(
        "run.steer",
        json!({"run_id": run, "text": "describe the image",
        "options": {"images": [{"mime": "image/png", "data": png}]}}),
    );
    assert_eq!(image["delivery"], "queued", "a text-only steer would lose the image");
    let queued_event = c.d.events(&run).into_iter()
        .find(|e| e["kind"] == "queued" && e["payload"]["text"] == "describe the image")
        .expect("the queued message was announced");
    assert!(!queued_event.to_string().contains(png), "queue updates must not broadcast the image");
    let sent = message("run.steer", "first", "haiku", "low");
    assert_eq!(sent["delivery"], "queued", "a different model needs a new turn");
    assert!(sent["why"].as_str().unwrap().contains("next turn"));
    assert_eq!(message("run.queue", "second", "sonnet", "medium")["delivery"], "queued");
    std::fs::write(&c.mode, "echo").unwrap();
    c.release();

    let expected = |n: usize, model: &str, effort: &str| {
        until("the requested message finishes", 30, || {
            turns(&c.d, &run).len() == n && c.d.run(&run)["status"] == "completed" && queued(&c.d, &run).is_empty()
        });
        let current = c.d.run(&run);
        assert_eq!(current["model"], model);
        assert_eq!(current["effort"], effort);
    };
    expected(5, "sonnet", "medium");
    let prompts = turns(&c.d, &run);
    assert_eq!(prompts[1]["prompt"], "older direction");
    assert_eq!(prompts[2]["prompt"], "describe the image");
    assert_eq!(prompts[3]["prompt"], "first");
    assert_eq!(prompts[4]["prompt"], "second");
    let reply = |i: usize| {
        let replies: Vec<_> = said(&c.d, &run)
            .into_iter()
            .filter_map(|s| serde_json::from_str::<Value>(s.strip_prefix("ECHO ")?).ok())
            .collect();
        replies[i].clone()
    };
    assert_eq!(reply(0)["kinds"], json!(["text"]));
    assert!(reply(1)["kinds"][1].as_str().unwrap().starts_with("image:image/png:"));
    let argv = |i| reply(i)["argv"].as_array().unwrap().clone();
    let first = argv(2);
    assert!(first.windows(2).any(|a| a == [json!("--model"), json!("haiku")]));
    assert!(first.windows(2).any(|a| a == [json!("--effort"), json!("low")]));
    message("run.redirect", "third", "haiku", "low");
    expected(6, "haiku", "low");
    message("run.queue", "fourth", "sonnet", "high");
    expected(7, "sonnet", "high");
    c.d.call(
        "run.follow_up",
        json!({"run_id": run, "prompt": "defaults", "model": "", "effort": ""}),
    );
    c.d.wait_done(&run, 30);
    let reset = argv(6);
    assert!(!reset.contains(&json!("--model")) && !reset.contains(&json!("--effort")));
}

#[test]
fn claude_queue_delivers_after_the_turn() {
    let _one = one();
    let c = Claude::start("slow", None, &[]);
    let run = c.task("original work");
    assert_eq!(c.d.call("run.queue", json!({"run_id": run, "text": "queued for later"}))["delivery"], "queued");
    assert_eq!(turns(&c.d, &run).len(), 1, "it waits for the turn to end");
    until("the queued message is delivered", 40, || second_done(&c.d, &run));
    assert_eq!(turns(&c.d, &run)[1]["prompt"], "queued for later");
    assert!(said(&c.d, &run).iter().any(|t| t == "finished: queued for later"), "{:?}", said(&c.d, &run));
}

struct CodexApp { d: Daemon, _r: tempfile::TempDir, repo: PathBuf, release: PathBuf, trace: PathBuf }
impl CodexApp {
    fn start(mode: &str) -> CodexApp { Self::start_as(mode, None) }
    /// `version`: what `codex --version` says, so the daemon's qualified app-server codec
    /// (the owner's ChatGPT-bundled Codex) reads the turn's frames.
    fn start_as(mode: &str, version: Option<&str>) -> CodexApp {
        let r = tmp();
        let repo = repo(&r.path().join("repo"));
        let release = r.path().join("release");
        let trace = r.path().join("codex-trace.txt");
        let version_file = r.path().join("codex-version");
        if let Some(v) = version { std::fs::write(&version_file, v).unwrap(); }
        let d = Daemon::start(&[("OVERSEER_CODEX_PATH", &fixture("codex-app-fixture.js")), ("FIXTURE_MODE", mode),
            ("FIXTURE_STEER_RELEASE", release.to_str().unwrap()), ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()), ("FIXTURE_VERSION_FILE", version_file.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_STEER_RELEASE,FIXTURE_TRACE_FILE,FIXTURE_VERSION_FILE")]);
        CodexApp { d, _r: r, repo, release, trace }
    }
    fn task(&self, prompt: &str) -> String {
        let run = run_id(&self.d.call("task.create", json!({"repo": self.repo, "harness": "codex-app", "title": prompt, "prompt": prompt})));
        self.d.wait_status(&run, |s| s == "running", 30);
        until("the app server's turn starts", 30, || lines(&self.trace).iter().any(|l| l == &format!("steer_turn:{prompt}")));
        // The fixture's trace runs ahead of the daemon, which reads the app server's output on its
        // own poll: wait until the daemon has applied the turn's start (the turn id `turn/steer`
        // names), seen as the message the fixture sends right after `turn/started`.
        let working = format!("working on: {prompt}");
        until("the daemon reads the turn's start", 30, || said(&self.d, &run).iter().any(|t| t == &working));
        run
    }
    fn release(&self) { std::fs::write(&self.release, "go").unwrap(); }
}

#[test]
fn codex_app_steer_goes_into_the_active_turn() {
    let _one = one();
    let c = CodexApp::start("steer");
    let run = c.task("original work");
    let sent = c.d.call("run.steer", json!({"run_id": run, "text": "check the tests too"}));
    assert_eq!(sent["delivery"], "steered", "{sent}");
    until("turn/steer reaches the app server", 20, || lines(&c.trace).iter().any(|l| l == "steered:check the tests too"));
    assert_eq!(c.d.run(&run)["status"], "running", "the turn keeps going");
    assert!(kinds(&c.d, &run, "interrupt_requested").is_empty());
    c.release();
    assert_eq!(c.d.wait_done(&run, 30)["status"], "completed");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(turns(&c.d, &run).len(), 1, "taken in the same turn, not sent again");
    assert!(queued(&c.d, &run).is_empty());
    assert!(said(&c.d, &run).iter().any(|t| t == "steered: check the tests too"), "{:?}", said(&c.d, &run));
    assert_eq!(kinds(&c.d, &run, "steered")[0]["payload"]["text"], "check the tests too");
}

#[test]
fn codex_app_that_turns_a_steer_down_gets_it_after_the_turn() {
    let _one = one();
    let c = CodexApp::start("steer-unsupported");
    let run = c.task("original work");
    assert_eq!(c.d.call("run.steer", json!({"run_id": run, "text": "not lost"}))["delivery"], "steered");
    until("the app server answers", 20, || lines(&c.trace).iter().any(|l| l == "steer_refused:not lost"));
    until("the message is queued", 20, || queued(&c.d, &run).len() == 1);
    let q = queued(&c.d, &run);
    assert!(q[0]["why"].as_str().unwrap().contains("Codex did not take it mid-turn"), "{q:?}");
    assert_eq!(c.d.run(&run)["status"], "running", "the refusal does not fail the turn");
    c.release();
    until("the queued message is delivered after the turn", 40, || second_done(&c.d, &run));
    assert_eq!(turns(&c.d, &run)[1]["prompt"], "not lost");
    assert!(queued(&c.d, &run).is_empty());
}

/// Auto may steer once in this turn. Even an explicit refusal must leave no queued work.
#[test]
fn ac192_codex_conflict_hint_is_live_only_even_when_refused() {
    let _one = one();
    for (mode, reply) in [("steer", "steered:"), ("steer-unsupported", "steer_refused:")] {
        let c = CodexApp::start(mode);
        c.d.call("agent.cadence", json!({"cadence": "off"}));
        c.d.call("overseer.level", json!({"level": "auto"}));
        let a = c.task("first");
        let b = c.task("second");
        let state = c.d.call("state", json!({}));
        let workspaces = state["workspaces"].as_array().unwrap();
        for run in [&a, &b] {
            let id = c.d.run(run)["workspace_id"].clone();
            let ws = workspaces.iter().find(|item| item["id"] == id).unwrap();
            let path = Path::new(ws["path"].as_str().unwrap()).join("a.txt");
            std::fs::write(path, run).unwrap();
        }

        c.d.call("overseer.scan", json!({"run_id": a}));
        let prefix = format!("{reply}From Overseer: Git found conflicting edits");
        until("the harness answers the hint", 20, || {
            lines(&c.trace).iter().any(|l| l.starts_with(&prefix))
        });
        for run in [&b, &a, &b] {
            c.d.call("overseer.scan", json!({"run_id": run}));
        }

        c.release();
        for run in [&a, &b] {
            assert_eq!(c.d.wait_done(run, 30)["status"], "completed");
            assert_eq!(turns(&c.d, run).len(), 1);
            assert!(queued(&c.d, run).is_empty());
            assert!(kinds(&c.d, run, "queued").is_empty());
        }
        let attempts = lines(&c.trace).into_iter().filter(|l| l.starts_with(&prefix)).count();
        assert_eq!(attempts, 1);
        assert_eq!(kinds(&c.d, &a, "steered").len() + kinds(&c.d, &b, "steered").len(), 1);
    }
}

#[test]
fn codex_app_queue_delivers_after_the_turn() { codex_app_queue("steer", None) }

#[test]
fn codex_app_queue_delivers_after_the_turn_with_the_qualified_codec() { codex_app_queue("steer", Some("codex-cli 0.165.0-alpha.1.2")) }

#[test]
fn codex_app_steer_goes_into_the_active_turn_with_the_qualified_codec() {
    let _one = one();
    let c = CodexApp::start_as("steer", Some("codex-cli 0.165.0-alpha.1.2"));
    let run = c.task("original work");
    assert_eq!(c.d.run(&run)["harness_version"], "codex-cli 0.165.0-alpha.1.2");
    assert_eq!(c.d.call("run.steer", json!({"run_id": run, "text": "check the tests too"}))["delivery"], "steered");
    until("turn/steer reaches the app server", 20, || lines(&c.trace).iter().any(|l| l == "steered:check the tests too"));
    c.release();
    assert_eq!(c.d.wait_done(&run, 30)["status"], "completed");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(turns(&c.d, &run).len(), 1);
    assert!(queued(&c.d, &run).is_empty());
}

fn codex_app_queue(mode: &str, version: Option<&str>) {
    let _one = one();
    let c = CodexApp::start_as(mode, version);
    let run = c.task("original work");
    assert_eq!(c.d.call("run.queue", json!({"run_id": run, "text": "queued for later"}))["delivery"], "queued");
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(turns(&c.d, &run).len(), 1, "it waits for the turn to end");
    c.release();
    until("the queued message is delivered", 40, || second_done(&c.d, &run));
    assert_eq!(turns(&c.d, &run)[1]["prompt"], "queued for later");
    assert!(lines(&c.trace).iter().any(|l| l == "steer_done:queued for later"), "the app server ran it: {:?}", lines(&c.trace));
}

#[test]
fn opencode_queue_and_steer_deliver_after_the_turn() {
    let _one = one();
    let scratch = tmp();
    let checkout = repo(&scratch.path().join("repo"));
    let ollama = ollama::Ollama::start();
    ollama.install(ollama::qwen3_coder_30b()).install(ollama::qwen3_coder_30b_64k());
    let w = world::World::new();
    let gate = scratch.path().join("opencode-release");
    let d = w.start(&ollama.url(), &[("OVERSEER_OPENCODE_PATH", &fixture("opencode-serve-fixture.js")), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let prompt = format!("until {}; say first done", gate.display());
    let run = run_id(&d.call("task.create", json!({"repo": checkout, "workspace_mode": "current", "harness": "opencode-serve",
        "title": "OpenCode queue", "prompt": prompt, "permission_mode": "auto"})));
    d.wait_status(&run, |s| s == "running", 40);
    assert_eq!(d.call("run.queue", json!({"run_id": run, "text": "say queued done"}))["delivery"], "queued");
    let sent = d.call("run.steer", json!({"run_id": run, "text": "say steered done"}));
    assert_eq!(sent["delivery"], "queued", "{sent}");
    assert_eq!(sent["why"], "this agent can't take messages mid-turn");
    std::fs::write(&gate, "go").unwrap();
    until("both are delivered after the turn", 60, || { let t = turns(&d, &run); t.len() == 2 && t[1]["ended_ms"].is_i64() && !["queued", "starting", "running"].contains(&d.run(&run)["status"].as_str().unwrap_or("")) });
    assert_eq!(turns(&d, &run)[1]["prompt"], "say queued done\n\nsay steered done");
    assert_eq!(d.run(&run)["status"], "completed", "{}", d.run(&run));
}

#[test]
fn overseers_own_chat_takes_a_message_while_it_answers() {
    let _one = one();
    // Overseer's own turns play the same steering fixture.
    let r = tmp();
    let mode = r.path().join("mode");
    std::fs::write(&mode, "steer").unwrap();
    let trace_file = r.path().join("steer-trace.jsonl");
    let fixture = fixture("claude-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_VERSION", "2.1.311"), ("CLAUDE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", mode.to_str().unwrap()), ("FIXTURE_STEER_TRACE", trace_file.to_str().unwrap()), ("FIXTURE_STEER_STEP_MS", "150"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_STEER_TRACE,FIXTURE_STEER_STEP_MS"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let at = |what: &str| trace(&trace_file).into_iter().filter(|e| e["at"] == what).collect::<Vec<_>>();
    let sent = d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    let run = sent["run_id"].as_str().unwrap().to_string();
    until("Overseer's turn takes steps", 30, || !at("step").is_empty());
    let steered = d.call("overseer.send", json!({"text": "and the tests", "surface": "ctl", "harness": "claude", "steer": true}));
    assert_eq!(steered["steered"], true, "{steered}");
    assert_eq!(steered["queued"], false);
    until("the words reach Overseer's running turn", 20, || at("folded").iter().any(|e| e["text"] == "and the tests"));
    // Without steer the words wait for the answer's end, as before.
    let kept = d.call("overseer.send", json!({"text": "after that", "surface": "ctl", "harness": "claude"}));
    assert_eq!(kept["queued"], true, "{kept}");
    std::fs::write(mode.with_extension("release"), "go").unwrap();
    until("Overseer's kept words got their own turn", 40, || at("turn").iter().any(|e| e["text"].as_str().is_some_and(|t| t.contains("after that"))));
    assert!(!at("turn").iter().any(|e| e["text"].as_str().is_some_and(|t| t.contains("and the tests") && !t.contains("<overseer-state>"))),
        "the steered words were not sent again");
    let messages = d.call("overseer.session", json!({}))["messages"].as_array().unwrap().clone();
    assert!(messages.iter().any(|m| m["source"] == "owner" && m["text"] == "and the tests"), "the steered words are in Overseer's conversation");
    assert_eq!(kinds(&d, &run, "steered").len(), 1);
}
