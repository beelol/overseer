//! Tests the daemon bridge with a Pi 1.11 RPC stand-in and no inference.
#![cfg(target_os = "macos")]

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::Ipv4Addr;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

const SESSION: &str = "12345678-1234-4123-8123-123456789abc";

#[test]
fn refuses_remote_provider_and_unqualified_model_before_prompt() {
    let remote = run("https://example.test", false);
    assert!(!remote.ok);
    assert!(remote.events.iter().any(|event| event["message"]
        .as_str()
        .is_some_and(|text| text.contains("loopback"))));

    let wrong_model = run(&fixture_endpoint(), true);
    assert!(!wrong_model.ok);
    assert!(wrong_model
        .events
        .iter()
        .any(|event| event["message"]
            == "Pi did not select the guarded local Ollama model and context"));
    assert!(wrong_model
        .events
        .iter()
        .all(|event| event["event"] != "running"));
}

#[test]
fn approval_reply_and_native_session_are_normalized() {
    let result = run(&fixture_endpoint(), false);
    assert!(result.ok, "{:?}", result.events);
    assert!(result
        .events
        .iter()
        .any(|event| event["event"] == "approval"
            && event["input"] == json!({"tool":"write","path":"sample.txt","content":"example"})));
    assert!(result
        .events
        .iter()
        .any(|event| event["event"] == "session" && event["id"] == SESSION));
    assert!(result.events.iter().any(|event| event["event"] == "context"
        && event["window"] == 8192
        && event["used"] == 112));
    assert_eq!(
        result.events.last().unwrap(),
        &json!({"event":"done","ok":true})
    );
}

#[test]
fn an_explicit_local_task_uses_the_guard_and_resumes_from_its_queue() {
    let world = world::World::new();
    let ollama = ollama::Ollama::start();
    let local = ollama::model(
        "fixture:latest",
        "",
        3 * ollama::GIB,
        "qwen2",
        24,
        json!(4),
        128,
        4_000_000_000,
        8192,
        Some(8192),
        &["completion", "tools"],
    );
    let mut remote = ollama::model(
        "remote-alias:latest",
        "",
        8 * ollama::GIB,
        "qwen2",
        24,
        json!(4),
        128,
        4_000_000_000,
        8192,
        Some(8192),
        &["completion", "tools"],
    );
    remote.1["remote_model"] = json!("fixture-remote");
    ollama.install(local).install(remote);
    let url = ollama.url();
    let scratch = tempfile::tempdir().unwrap();
    let program = scratch.path().join("pi");
    write_fixture(&program, &url, false);
    let daemon = world.start(
        &url,
        &[
            ("OVERSEER_ENABLE_PI", "1"),
            ("OVERSEER_PI_PATH", program.to_str().unwrap()),
        ],
    );
    daemon.call("settings.set", json!({"values":{"contextFloor":8192}}));
    let project = common::repo(&scratch.path().join("project"));
    let template = json!({"repo":project,"harness":"pi","model":"ollama/fixture:latest",
        "prompt":"Use the synthetic workspace.","workspace_mode":"current","permission_mode":"manual"});
    let list = daemon.call("harness.list", json!({}));
    assert!(list
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["harness"] == "pi"
            && item["installed"] == true
            && item["version"] == pi_rpc::VERSION));
    for (field, value) in [
        ("role", json!("watcher")),
        ("auto_routing", json!(true)),
        ("program", json!("other-program")),
        ("model", json!("cloud/fixture")),
    ] {
        let mut invalid = template.clone();
        invalid[field] = value;
        assert!(
            daemon.try_call("task.create", invalid).is_err(),
            "accepted {field}"
        );
    }
    let mut remote = template.clone();
    remote["model"] = json!("ollama/remote-alias:latest");
    let refused = daemon.call("task.create", remote);
    assert!(refused["launch_error"].is_string());
    assert!(ollama.asked("/api/generate").is_empty());

    // Test both the arrival of an edit under Auto and changing the level
    // while that same edit is waiting. Neither grants permission to Pi.
    daemon.call("overseer.level", json!({"level":"auto"}));
    let mut defaults = template;
    defaults.as_object_mut().unwrap().remove("permission_mode");
    let created = daemon.call("task.create", defaults);
    assert!(created["launch_error"].is_null(), "{created}");
    let run = created["run"]["id"].as_str().unwrap();
    let waiting = daemon.wait_status(
        run,
        |status| status == "waiting_for_user" || status == "failed",
        20,
    );
    assert_eq!(waiting["status"], "waiting_for_user", "{waiting}");
    assert!(waiting["profile_id"].is_null());
    let request = &waiting["attention"]["request_id"];
    assert!(request.is_string());
    daemon.call("overseer.level", json!({"level":"ask_first"}));
    let auto = daemon.call("overseer.level", json!({"level":"auto"}));
    assert_eq!(
        auto["answered"], 0,
        "global Auto must not approve Pi writes"
    );
    let saved_mode = daemon.call("run.mode", json!({"run_id":run}));
    assert_eq!(saved_mode["mode"], "manual");
    assert_eq!(saved_mode["from_level"], false);
    let effective = daemon.call("permission.run_mode", json!({"run_id":run}));
    assert_eq!(effective["mode"], "manual");
    let manual = daemon.call("run.mode", json!({"run_id":run,"mode":"manual"}));
    assert_eq!(manual["answered"], false);
    for mode in ["auto", "acceptEdits"] {
        assert!(
            daemon
                .try_call("run.mode", json!({"run_id":run,"mode":mode}))
                .is_err(),
            "Pi accepted {mode}"
        );
        let still_waiting = daemon.run(run);
        assert_eq!(still_waiting["status"], "waiting_for_user");
        assert_eq!(&still_waiting["attention"]["request_id"], request);
    }
    let queued = daemon.call(
        "run.follow_up",
        json!({"run_id":run,"prompt":"Synthetic next turn."}),
    );
    assert_eq!(queued["delivery"], "queued");
    daemon.call(
        "run.permission",
        json!({"run_id":run,"request_id":waiting["attention"]["request_id"],"allow":false}),
    );

    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let completed = daemon
            .events(run)
            .into_iter()
            .filter(|event| event["kind"] == "context" && event["payload"]["window"] == 8192)
            .count();
        if completed >= 2 {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the queued Pi follow-up did not report its context"
        );
        std::thread::sleep(Duration::from_millis(30));
    }
    assert_eq!(daemon.wait_done(run, 10)["native_id"], SESSION);
    assert!(!ollama.asked("/api/generate").is_empty());
}

#[test]
fn unsuccessful_turn_preserves_only_a_valid_native_transcript() {
    for scenario in ["failed_session", "closed_session", "broken_session"] {
        let result = run_scenario(&fixture_endpoint(), false, scenario);
        assert!(!result.ok);
        assert_eq!(
            result
                .events
                .iter()
                .any(|event| event["event"] == "session" && event["id"] == SESSION),
            scenario != "broken_session",
            "{scenario}: {:?}",
            result.events
        );
        assert_eq!(
            result.events.last().unwrap(),
            &json!({"event":"done","ok":false})
        );
    }
}

#[test]
fn unexpected_or_duplicate_blocking_dialogs_are_cancelled_without_an_approval() {
    for scenario in [
        "unsupported_ui",
        "malformed_ui",
        "spoofed_ui",
        "duplicate_ui",
    ] {
        let result = run_scenario(&fixture_endpoint(), false, scenario);
        assert!(!result.ok);
        assert_eq!(
            result
                .events
                .iter()
                .filter(|event| event["event"] == "approval")
                .count(),
            usize::from(scenario == "duplicate_ui"),
            "{scenario}: {:?}",
            result.events
        );
        assert!(
            result.events.iter().any(|event| event["event"] == "error"),
            "{scenario}"
        );
        assert!(
            result
                .events
                .iter()
                .any(|event| event["text"] == "Synthetic UI cancellation received"),
            "{scenario}: {:?}",
            result.events
        );
        assert_eq!(
            result.events.last().unwrap(),
            &json!({"event":"done","ok":false})
        );
    }
}

#[test]
fn pi_is_hidden_when_disabled_or_the_runtime_is_missing() {
    let world = world::World::new();
    let ollama = ollama::Ollama::start();
    let scratch = tempfile::tempdir().unwrap();
    let program = scratch.path().join("pi");
    write_fixture(&program, &ollama.url(), false);
    for (enabled, path) in [
        ("0", program),
        ("1", scratch.path().join("missing").join("pi")),
    ] {
        let daemon = world.start(
            &ollama.url(),
            &[
                ("OVERSEER_ENABLE_PI", enabled),
                ("OVERSEER_PI_PATH", path.to_str().unwrap()),
            ],
        );
        let list = daemon.call("harness.list", json!({}));
        let harnesses = list.as_array().unwrap();
        assert!(harnesses.iter().all(|item| item["harness"] != "pi"));
        assert!(harnesses
            .iter()
            .any(|item| item["harness"] == "opencode-serve"));
    }
}

struct ResultData {
    ok: bool,
    events: Vec<Value>,
}

fn run(url: &str, wrong_model: bool) -> ResultData {
    run_scenario(url, wrong_model, "normal")
}

fn run_scenario(url: &str, wrong_model: bool, scenario: &str) -> ResultData {
    let scratch = tempfile::tempdir().unwrap();
    let workspace = scratch.path().join("project");
    std::fs::create_dir(&workspace).unwrap();
    let state = scratch.path().join("pi-state");
    let program = scratch.path().join("pi");
    write_fixture_scenario(&program, &fixture_endpoint(), wrong_model, scenario);

    let mut process = Command::new(env!("CARGO_BIN_EXE_overseerd"))
        .arg("pi-bridge")
        .arg(program)
        .arg(&state)
        .current_dir(&workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut input = process.stdin.take().unwrap();
    let output = process.stdout.take().unwrap();
    let launch = json!({"prompt":"Use this synthetic workspace.","model":"fixture:latest","url":url,
        "context":8192,"reserve":1024,"read_only":false,"session":null,"runtime_path":"/usr/bin:/bin"});
    writeln!(input, "{launch}").unwrap();
    let mut events = Vec::<Value>::new();
    for line in BufReader::new(output).lines() {
        let event: Value = serde_json::from_str(&line.unwrap()).unwrap();
        if event["event"] == "approval" {
            // An unrelated request must not release the blocked tool.
            writeln!(
                input,
                "{}",
                json!({"type":"permission_reply","id":"other","allow":true})
            )
            .unwrap();
            writeln!(
                input,
                "{}",
                json!({"type":"permission_reply","id":event["id"],"allow":false})
            )
            .unwrap();
        }
        events.push(event);
    }
    let ok = process.wait().unwrap().success();
    ResultData { ok, events }
}

fn fixture_endpoint() -> String {
    format!("http://{}:45123", Ipv4Addr::LOCALHOST)
}

fn write_fixture(program: &Path, url: &str, wrong_model: bool) {
    write_fixture_scenario(program, url, wrong_model, "normal");
}

fn write_fixture_scenario(program: &Path, url: &str, wrong_model: bool, scenario: &str) {
    // Uses the shapes in Pi 1.11's rpc-types.d.ts and its agent_settled event.
    let fixture = include_str!("pi-rpc/fixture.sh");
    let provider = if wrong_model {
        "fixture-cloud"
    } else {
        "ollama"
    };
    let fixture = fixture
        .replace("FIXTURE_PROVIDER", provider)
        .replace("FIXTURE_URL", url)
        .replace("FIXTURE_SCENARIO", scenario);
    std::fs::write(program, fixture).unwrap();
    let permissions = std::fs::Permissions::from_mode(0o700);
    std::fs::set_permissions(program, permissions).unwrap();
}
