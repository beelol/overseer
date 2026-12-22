//! AC-90's Apple Silicon MLX-LM lifecycle. The installer and HTTP server are fixtures;
//! no package or model is downloaded and nothing outside each test's isolated home is touched.

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use world::*;

struct Machine {
    _w: World,
    d: Daemon,
    url: String,
    install_log: PathBuf,
    serve_log: PathBuf,
}

fn free_url() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port())
}

fn machine(extra: &[(&str, &str)]) -> Machine {
    let w = World::new();
    let url = free_url();
    let install_log = w.file("mlx-install.jsonl");
    let serve_log = w.file("mlx-serve.jsonl");
    let installer = repo_root().join("fixtures/fake-harness/mlx-installer-fixture.js");
    let server = repo_root().join("fixtures/fake-harness/mlx-server-fixture.js");
    let mut env = vec![
        ("OVERSEER_MLX_URL", url.as_str()),
        ("OVERSEER_MLX_CANDIDATES", "/nonexistent/mlx_lm.server"),
        ("OVERSEER_TEST_MLX_PLATFORM", "macos-arm64"),
        ("OVERSEER_TEST_MLX_INSTALLER", installer.to_str().unwrap()),
        ("MLX_INSTALL_FIXTURE_SERVER", server.to_str().unwrap()),
        ("MLX_INSTALL_FIXTURE_LOG", install_log.to_str().unwrap()),
        ("MLX_FIXTURE_LOG", serve_log.to_str().unwrap()),
        ("OVERSEER_TEST_MLX_IDLE_MS", "1500"),
    ];
    for (key, value) in extra {
        env.retain(|(name, _)| name != key);
        env.push((key, value));
    }
    let d = w.start(&no_ollama(), &env);
    Machine {
        _w: w,
        d,
        url,
        install_log,
        serve_log,
    }
}

impl Machine {
    fn status(&self) -> Value {
        self.d.call("mlx.status", json!({}))
    }
    fn allow(&self) {
        self.d.call(
            "settings.set",
            json!({"values": {"allowOllamaInstall": true}}),
        );
    }
    fn own(&self) -> PathBuf {
        self.d.home.path().join("mlx")
    }
    fn model(&self, name: &str) {
        std::fs::create_dir_all(self.own().join("models").join(name)).unwrap();
        std::fs::write(
            self.own().join("models").join(name).join("config.json"),
            "{}\n",
        )
        .unwrap();
    }
    fn sized_model(&self, name: &str, bytes: u64) {
        self.model(name);
        std::fs::write(self.own().join("models").join(name).join("config.json"), json!({
            "max_position_embeddings": 32768,
            "num_hidden_layers": 28,
            "num_key_value_heads": 4,
            "head_dim": 128
        }).to_string()).unwrap();
        std::fs::File::create(self.own().join("models").join(name).join("model.safetensors")).unwrap().set_len(bytes).unwrap();
    }
    fn until(&self, what: &str, pred: impl Fn() -> bool) {
        let began = Instant::now();
        while !pred() {
            assert!(began.elapsed() < Duration::from_secs(20), "never: {what}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

#[test]
fn ac87_mlx_inventory_is_a_runtime_aware_local_pick() {
    let m = machine(&[]);
    let model = "qwen-test-7b-4bit";
    m.sized_model(model, 4 * ollama::GIB);
    std::fs::write(m.d.home.path().join("local_catalogue.json"), json!({"models": [{
        "tag": "qwen-test:7b", "tier": 1, "parameters": 7_000_000_000u64,
        "disk_bytes": 8 * ollama::GIB, "max_context": 32768,
        "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
        "verified": {"opencode": {"status": "failed", "note": "Ollama variant failed"}},
        "variants": [{"runtime": "mlx", "model": model, "quantization": "4bit",
            "disk_bytes": 4 * ollama::GIB, "max_context": 32768,
            "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
            "platforms": ["macos-arm64"], "verified": {"opencode": {"status": "passed", "note": "fixture qualification"}}}]
    }]}).to_string()).unwrap();

    let inventory = m.d.call("mlx.inventory", json!({}));
    assert_eq!((inventory["models"][0]["model"].as_str(), inventory["models"][0]["max_context"].as_u64()), (Some(model), Some(32768)));
    assert!(inventory["models"][0]["size"].as_u64().unwrap() >= 4 * ollama::GIB, "installed size includes weights and config");
    let first = m.d.call("local.pick", json!({}))["pick"]["chosen"].clone();
    let second = m.d.call("local.pick", json!({}))["pick"]["chosen"].clone();
    assert_eq!((first["tag"].as_str(), first["runtime"].as_str(), first["model"].as_str()), (Some("qwen-test:7b"), Some("mlx"), Some(model)));
    assert_eq!(second, first, "the same eligible runtime remains selected across turns");
    assert!(first["rationale"].as_str().unwrap().contains("verified with opencode"));
    let shown = m.d.call("local.models", json!({}));
    assert_eq!((shown["pick"]["runtime"].as_str(), shown["pick"]["model"].as_str()), (Some("mlx"), Some(model)), "the UI receives the exact runtime and model it will launch");
}

#[test]
fn ac87_an_unverified_mlx_variant_is_available_only_with_the_owner_override() {
    let m = machine(&[]);
    let model = "qwen-unverified-7b-4bit";
    m.sized_model(model, 4 * ollama::GIB);
    std::fs::write(m.d.home.path().join("local_catalogue.json"), json!({"models": [{
        "tag": "qwen-unverified:7b", "tier": 1, "parameters": 7_000_000_000u64,
        "disk_bytes": 8 * ollama::GIB, "max_context": 32768,
        "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
        "verified": {"opencode": {"status": "failed", "note": "Ollama variant failed"}},
        "variants": [{"runtime": "mlx", "model": model, "disk_bytes": 4 * ollama::GIB,
            "max_context": 32768, "platforms": ["macos-arm64"],
            "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
            "verified": {"opencode": {"status": "unverified", "note": "qualification pending"}}}]
    }]}).to_string()).unwrap();
    assert_eq!(m.d.call("local.pick", json!({}))["pick"]["chosen"], Value::Null);
    m.d.call("settings.set", json!({"values": {"allowUnverifiedModels": true}}));
    let choice = m.d.call("local.pick", json!({}))["pick"]["chosen"].clone();
    assert_eq!((choice["runtime"].as_str(), choice["model"].as_str()), (Some("mlx"), Some(model)));
}

#[test]
fn ac87_mlx_download_uses_separate_authority_confirmation_and_private_storage() {
    let source = tmp();
    std::fs::write(source.path().join("config.json"), json!({
        "max_position_embeddings": 32768, "num_hidden_layers": 28,
        "num_key_value_heads": 4, "head_dim": 128
    }).to_string()).unwrap();
    std::fs::write(source.path().join("model.safetensors"), b"fixture weights").unwrap();
    let m = machine(&[("OVERSEER_TEST_MLX_DOWNLOAD_SOURCE", source.path().to_str().unwrap())]);
    let model = "qwen2.5-coder-7b-instruct-4bit";
    let refused = m.d.try_call("mlx.download", json!({"model": model, "confirm": true})).unwrap_err();
    assert!(refused.contains("model downloads are off"), "{refused}");
    m.d.call("settings.set", json!({"values": {"allowModelDownloads": true}}));
    let offered = m.d.call("mlx.download", json!({"model": model}));
    assert_eq!((offered["needs_confirmation"].as_bool(), offered["model"].as_str()), (Some(true), Some(model)));
    assert!(!m.own().join("models").join(model).exists(), "confirmation does not start the download");
    let downloaded = m.d.call("mlx.download", json!({"model": model, "confirm": true}));
    assert_eq!((downloaded["installed"].as_bool(), downloaded["already"].as_bool()), (Some(true), Some(false)));
    assert!(m.own().join("models").join(model).join("model.safetensors").is_file());
    assert_eq!(m.d.call("mlx.download", json!({"model": model}))["already"], true);
    assert_eq!(m.d.call("mlx.inventory", json!({}))["models"][0]["model"], model);
}

#[test]
fn ac87_an_mlx_pick_runs_through_the_isolated_opencode_provider() {
    let opencode = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    // This case verifies provider/session reuse, not idle expiry. Use the normal
    // production idle policy: the lifecycle test below separately retains the
    // compressed 1500ms timeout and checks the real server actually stops.
    // An empty test override falls back to continuity's configured idle minutes.
    let m = machine(&[("OVERSEER_OPENCODE_PATH", opencode.to_str().unwrap()),
        ("OVERSEER_TEST_MLX_IDLE_MS", "")]);
    let model = "qwen-test-7b-4bit";
    m.sized_model(model, 4 * ollama::GIB);
    std::fs::write(m.d.home.path().join("local_catalogue.json"), json!({"models": [{
        "tag": "qwen-test:7b", "tier": 1, "parameters": 7_000_000_000u64,
        "disk_bytes": 8 * ollama::GIB, "max_context": 32768,
        "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
        "verified": {"opencode": {"status": "failed", "note": "Ollama variant failed"}},
        "variants": [{"runtime": "mlx", "model": model, "quantization": "4bit",
            "disk_bytes": 4 * ollama::GIB, "max_context": 32768,
            "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
            "platforms": ["macos-arm64"], "verified": {"opencode": {"status": "passed", "note": "fixture qualification"}}}]
    }]}).to_string()).unwrap();
    m.allow();
    m.d.call("mlx.install", json!({}));
    let temp = tmp();
    let repository = repo(&temp.path().join("repo"));
    let created = m.d.call("task.create", json!({"repo": repository, "harness": "opencode-serve", "prompt": "say mlx", "title": "MLX route", "permission_mode": "auto"}));
    assert_eq!(created["launch_error"], Value::Null, "{created}");
    let run = run_id(&created);
    assert_eq!(m.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(m.d.run(&run)["model"], format!("mlx/{model}"));
    let requests = std::fs::read_to_string(m.d.home.path().join("profiles/local-ollama/data/opencode/fixture-requests.jsonl")).unwrap();
    let requests: Vec<Value> = requests.lines().map(|line| serde_json::from_str(line).unwrap()).collect();
    let started = requests.iter().find(|request| request["start"] == true).unwrap();
    assert_eq!((started["config"]["enabled_providers"].clone(), started["config"]["model"].as_str()), (json!(["mlx"]), Some("mlx/qwen-test-7b-4bit")));
    assert_eq!(started["config"]["provider"]["mlx"]["models"][model]["limit"],
        json!({"context": 32768, "input": 28672, "output": 4096}));
    let prompt = requests.iter().find(|request| request["path"].as_str().is_some_and(|path| path.ends_with("/prompt_async"))).unwrap();
    assert_eq!(prompt["body"]["model"], json!({"providerID": "mlx", "modelID": model}));
    let session = m.d.run(&run)["native_id"].as_str().unwrap().to_string();
    m.d.call("run.follow_up", json!({"run_id": run, "prompt": "say same model", "permission_mode": "auto"}));
    assert_eq!(m.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!((m.d.run(&run)["model"].as_str(), m.d.run(&run)["native_id"].as_str()), (Some("mlx/qwen-test-7b-4bit"), Some(session.as_str())));
    assert_eq!(lines(&m.serve_log).len(), 1, "the continued turn retains the same MLX server and model");
}

#[test]
fn ac87_a_confirmed_mlx_variant_is_acquired_automatically_for_the_pick() {
    let source = tmp();
    std::fs::write(source.path().join("config.json"), json!({
        "max_position_embeddings": 32768, "num_hidden_layers": 28,
        "num_key_value_heads": 4, "head_dim": 128
    }).to_string()).unwrap();
    std::fs::write(source.path().join("model.safetensors"), b"fixture weights").unwrap();
    let opencode = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let m = machine(&[("OVERSEER_OPENCODE_PATH", opencode.to_str().unwrap()), ("OVERSEER_TEST_MLX_DOWNLOAD_SOURCE", source.path().to_str().unwrap())]);
    let model = "qwen-auto-7b-4bit";
    std::fs::write(m.d.home.path().join("local_catalogue.json"), json!({"models": [{
        "tag": "qwen-auto:7b", "tier": 1, "parameters": 7_000_000_000u64,
        "disk_bytes": 8 * ollama::GIB, "max_context": 32768,
        "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
        "verified": {"opencode": {"status": "failed", "note": "Ollama variant failed"}},
        "variants": [{"runtime": "mlx", "model": model,
            "source": "fixture/qwen-auto", "revision": "fixture", "quantization": "4bit",
            "disk_bytes": 4 * ollama::GIB, "max_context": 32768,
            "geometry": {"block_count": 28, "head_count_kv": 4, "key_length": 128, "value_length": 128},
            "platforms": ["macos-arm64"], "verified": {"opencode": {"status": "passed", "note": "fixture qualification"}}}]
    }]}).to_string()).unwrap();
    m.d.call("settings.set", json!({"values": {"allowModelDownloads": true, "allowOllamaInstall": true, "allowedLocalModels": ["qwen-auto:7b"]}}));
    m.d.call("connection.check", json!({}));
    m.d.call("mlx.install", json!({}));
    m.d.call("mlx.download", json!({"model": model, "confirm": true}));
    std::fs::remove_dir_all(m.own().join("models").join(model)).unwrap();
    let pick = m.d.call("local.pick", json!({}));
    assert_eq!(pick["pick"]["chosen"]["runtime"], "mlx", "{pick}");
    let temp = tmp();
    let repository = repo(&temp.path().join("repo"));
    let created = m.d.call("task.create", json!({"repo": repository, "harness": "opencode-serve", "prompt": "say acquired", "title": "MLX acquire", "permission_mode": "auto"}));
    assert_eq!(created["launch_error"], Value::Null, "{created}");
    let run = run_id(&created);
    assert_eq!(m.d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(m.d.run(&run)["model"], format!("mlx/{model}"));
    assert!(m.own().join("models").join(model).join("model.safetensors").is_file(), "the selected pinned variant was reacquired inside Overseer's private model root");
}

fn lines(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn answers(url: &str) -> bool {
    ureq::get(&format!("{url}/v1/models"))
        .timeout(Duration::from_secs(1))
        .call()
        .is_ok()
}

#[test]
fn ac90_mlx_installation_is_denied_and_unsupported_platforms_stay_untouched() {
    let m = machine(&[]);
    let status = m.status();
    assert_eq!(
        (
            status["supported"].clone(),
            status["allowed"].clone(),
            status["installed"].clone(),
            status["running"].clone()
        ),
        (json!(true), json!(false), Value::Null, json!(false))
    );
    assert_eq!(m.d.try_call("mlx.install", json!({})).unwrap_err(),
        "MLX-LM is not installed, and installing local runtimes is off (overseer.continuity.allowOllamaInstall)");
    assert_eq!(m.d.try_call("mlx.start", json!({"model": "qwen-test"})).unwrap_err(),
        "MLX-LM is not running, and starting local runtimes is off (overseer.continuity.allowOllamaInstall)");
    assert!(
        !m.own().exists() && lines(&m.install_log).is_empty() && lines(&m.serve_log).is_empty()
    );

    let unsupported = machine(&[("OVERSEER_TEST_MLX_PLATFORM", "macos-x86_64")]);
    unsupported.allow();
    let error = unsupported
        .d
        .try_call("mlx.install", json!({}))
        .unwrap_err();
    assert!(error.contains("Apple Silicon"), "{error}");
    assert!(!unsupported.own().exists());
}

#[test]
fn ac90_mlx_is_installed_isolated_served_on_loopback_and_stopped_when_idle() {
    let m = machine(&[]);
    m.allow();
    let installed = m.d.call("mlx.install", json!({}));
    assert_eq!(
        (installed["installed"].clone(), installed["already"].clone()),
        (json!(true), json!(false))
    );
    assert_eq!(lines(&m.install_log).len(), 1);
    assert_eq!(lines(&m.install_log)[0]["version"], "0.32.2");
    let program = PathBuf::from(installed["program"].as_str().unwrap());
    assert!(program.starts_with(m.own()) && program.is_file());
    assert!(m.own().join("runtime/.complete").is_file());
    assert_eq!(m.d.call("mlx.install", json!({}))["already"], true);
    assert_eq!(lines(&m.install_log).len(), 1);

    let refused = m
        .d
        .try_call("mlx.start", json!({"model": "remote/repository"}))
        .unwrap_err();
    assert!(refused.contains("approved model"), "{refused}");
    assert!(lines(&m.serve_log).is_empty());

    m.model("qwen-test");
    let started = m.d.call("mlx.start", json!({"model": "qwen-test"}));
    assert_eq!(
        (
            started["started"].clone(),
            started["ours"].clone(),
            started["host"].as_str()
        ),
        (
            json!(true),
            json!(true),
            Some(m.url.trim_start_matches("http://"))
        )
    );
    assert!(answers(&m.url));
    let served = lines(&m.serve_log);
    assert_eq!(served.len(), 1);
    assert_eq!(
        (served[0]["host"].as_str(), served[0]["model"].as_str()),
        (Some("127.0.0.1"), Some(m.own().join("models/qwen-test").to_str().unwrap()))
    );
    assert!(Path::new(served[0]["hf_home"].as_str().unwrap()).starts_with(m.own()));
    assert!(m.own().join("cache/hub").is_dir(), "MLX-LM's isolated Hugging Face cache is initialized before its models endpoint is probed");
    let pid = served[0]["pid"].as_i64().unwrap();
    assert_eq!(m.status()["server"]["pid"], pid);
    assert_eq!(
        m.d.call("mlx.start", json!({"model": "qwen-test"}))["started"],
        false
    );
    assert_eq!(lines(&m.serve_log).len(), 1);

    m.until("Overseer's idle MLX server to stop", || {
        !pid_alive(pid) && !answers(&m.url)
    });
    assert_eq!(m.status()["server"], Value::Null);
}

#[test]
fn ac90_failed_mlx_setup_is_removed_and_reported() {
    let m = machine(&[("MLX_INSTALL_FIXTURE_FAIL", "1")]);
    m.allow();
    let error = m.d.try_call("mlx.install", json!({})).unwrap_err();
    assert!(
        error.contains("fixture setup failed") && error.contains("incomplete setup was deleted"),
        "{error}"
    );
    assert!(!m.own().join("runtime").exists());
    let status = m.status();
    assert_eq!(status["installed"], Value::Null);
    assert_eq!(status["last_error"], error);
}

struct UserServer(Child);
impl Drop for UserServer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn ac90_a_user_mlx_server_is_reused_and_never_stopped() {
    let m = machine(&[]);
    let server = repo_root().join("fixtures/fake-harness/mlx-server-fixture.js");
    let port = m.url.rsplit(':').next().unwrap();
    let child = Command::new(&server)
        .args([
            "--model",
            "user-model",
            "--host",
            "127.0.0.1",
            "--port",
            port,
        ])
        .env("MLX_FIXTURE_LOG", &m.serve_log)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let pid = child.id() as i64;
    let _server = UserServer(child);
    m.until("the user server", || answers(&m.url));

    let status = m.status();
    assert_eq!(
        (status["running"].clone(), status["server"].clone()),
        (json!(true), Value::Null)
    );
    assert_eq!(m.d.call("mlx.install", json!({}))["already"], true);
    let start = m.d.call("mlx.start", json!({"model": "ignored"}));
    assert_eq!(
        (start["started"].clone(), start["ours"].clone()),
        (json!(false), json!(false))
    );
    assert_eq!(m.d.call("mlx.stop", json!({}))["stopped"], false);
    std::thread::sleep(Duration::from_millis(1800));
    assert!(pid_alive(pid) && answers(&m.url));
    assert_eq!(lines(&m.install_log).len(), 0);
}
