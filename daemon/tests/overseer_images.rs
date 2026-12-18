//! Synthetic PNG content reaches Claude and Codex through the public chat endpoint.
mod common;
use base64::Engine;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

const PNG: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

fn until(mut check: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(40);
    while !check() {
        assert!(Instant::now() < deadline, "image delivery timed out");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn large_image() -> Value {
    let mut png = base64::engine::general_purpose::STANDARD
        .decode(PNG)
        .unwrap();
    let mut comment = b"Comment\0".to_vec();
    comment.resize(1_100_000, b'x');
    let mut chunk = b"tEXt".to_vec();
    chunk.extend(&comment);
    let mut crc = flate2::Crc::new();
    crc.update(&chunk);
    let mut encoded = (comment.len() as u32).to_be_bytes().to_vec();
    encoded.extend(chunk);
    encoded.extend(crc.sum().to_be_bytes());
    png.splice(png.len() - 12..png.len() - 12, encoded);
    json!({"mime":"image/png", "data":base64::engine::general_purpose::STANDARD.encode(png)})
}

fn image() -> Value {
    json!({"mime":"image/png", "data":PNG, "name":"synthetic.png"})
}

fn claude_inputs(logs: &Path) -> Vec<Value> {
    let mut messages = Vec::new();
    for file in std::fs::read_dir(logs).unwrap() {
        let text = std::fs::read_to_string(file.unwrap().path()).unwrap();
        for line in text.lines() {
            if let Ok(value) = serde_json::from_str::<Value>(line) {
                if value["type"] == "user" {
                    messages.push(value);
                }
            }
        }
    }
    messages
}

#[test]
fn claude_first_queued_and_later_images_keep_actual_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let logs = temp.path().join("inputs");
    std::fs::create_dir(&logs).unwrap();
    let release = temp.path().join("release");
    let mode = temp.path().join("mode");
    std::fs::write(&mode, "slow").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", mode.to_str().unwrap()),
        ("FIXTURE_STDIN_LOG_DIR", logs.to_str().unwrap()),
        ("FIXTURE_SLOW_RELEASE", release.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_OVERSEER_MODE_FILE,FIXTURE_STDIN_LOG_DIR,FIXTURE_SLOW_RELEASE",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence":"off", "by":"owner"}));
    let first_image = large_image();
    d.call(
        "overseer.send",
        json!({"text":"", "harness":"claude", "images":[first_image]}),
    );
    until(|| !claude_inputs(&logs).is_empty());
    let queued = d.call(
        "overseer.send",
        json!({"text":"Inspect this too", "steer":true, "images":[image()]}),
    );
    assert_eq!(
        queued["queued"], true,
        "images queue rather than entering text-only steering"
    );
    std::fs::write(&release, "ready").unwrap();
    until(|| claude_inputs(&logs).len() >= 2);
    until(|| {
        d.call("overseer.session", json!({}))["pending"] == 0
            && d.call("overseer.session", json!({}))["run_status"] == "completed"
    });
    d.call(
        "overseer.send",
        json!({"text":"A later image", "images":[image()]}),
    );
    until(|| claude_inputs(&logs).len() >= 3);
    for (index, message) in claude_inputs(&logs).iter().take(3).enumerate() {
        let content = message["message"]["content"]
            .as_array()
            .expect("multimodal content");
        let image = content
            .iter()
            .find(|part| part["type"] == "image")
            .expect("image block");
        assert_eq!(image["source"]["media_type"], "image/png");
        assert_eq!(
            image["source"]["data"],
            if index == 0 {
                first_image["data"].clone()
            } else {
                json!(PNG)
            }
        );
    }
    assert!(d
        .try_call(
            "overseer.send",
            json!({"text":"bad", "images":[{"mime":"image/png", "data":"invalid!"}]})
        )
        .unwrap_err()
        .contains("base64"));
    assert!(d
        .try_call(
            "overseer.send",
            json!({"text":"bad", "images":vec![image();5]})
        )
        .unwrap_err()
        .contains("at most 4"));
}

#[test]
fn codex_receives_readable_local_png() {
    let temp = tempfile::tempdir().unwrap();
    let trace = temp.path().join("trace");
    let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("FIXTURE_MODE", "steer"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FIXTURE_MODE,FIXTURE_TRACE_FILE",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence":"off", "by":"owner"}));
    d.call(
        "overseer.send",
        json!({"text":"Inspect the synthetic image", "harness":"codex", "images":[image()]}),
    );
    until(|| {
        std::fs::read_to_string(&trace)
            .unwrap_or_default()
            .contains("steer_input:")
    });
    let text = std::fs::read_to_string(&trace).unwrap();
    let input: Value = serde_json::from_str(
        text.lines()
            .find_map(|line| line.strip_prefix("steer_input:"))
            .unwrap(),
    )
    .unwrap();
    let image = input["input"]
        .as_array()
        .unwrap()
        .iter()
        .find(|part| part["type"] == "localImage")
        .unwrap();
    assert_eq!(image["png"], true);
    assert_eq!(
        std::fs::read(image["path"].as_str().unwrap()).unwrap(),
        base64::engine::general_purpose::STANDARD
            .decode(PNG)
            .unwrap()
    );
}

#[test]
fn failed_image_turn_retries_with_the_same_bytes() {
    let temp = tempfile::tempdir().unwrap();
    let logs = temp.path().join("inputs");
    std::fs::create_dir(&logs).unwrap();
    let mode = temp.path().join("mode");
    std::fs::write(&mode, "stream-fail").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", mode.to_str().unwrap()),
        ("FIXTURE_STDIN_LOG_DIR", logs.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_OVERSEER_MODE_FILE,FIXTURE_STDIN_LOG_DIR",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence":"off", "by":"owner"}));
    let sent = d.call(
        "overseer.send",
        json!({"text":"Inspect this", "harness":"claude", "images":[image()]}),
    );
    until(|| d.call("overseer.session", json!({}))["run_status"] == "failed");
    std::fs::write(&mode, "overseer").unwrap();
    let retry = d.call(
        "overseer.retry",
        json!({"message_id": sent["message"]["id"]}),
    );
    assert_eq!(retry["retried"], true);
    until(|| d.call("overseer.session", json!({}))["run_status"] == "completed");
    let inputs = claude_inputs(&logs);
    assert_eq!(inputs.len(), 2, "one initial attempt and one retry");
    let content = inputs[1]["message"]["content"].as_array().unwrap();
    let received = content.iter().find(|part| part["type"] == "image").unwrap();
    assert_eq!(received["source"]["data"], PNG);
}
