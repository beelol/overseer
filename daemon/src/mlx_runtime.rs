//! Overseer-owned MLX-LM setup and server lifecycle (Continuity, AC-90).
//!
//! A user server already answering on the configured loopback endpoint is reused and never
//! stopped. Otherwise Overseer may install a pinned MLX-LM into its private data directory and
//! start it only with a model already present in Overseer's private model directory.

use crate::continuity::{self, Conn};
use crate::daemon::{now, Daemon};
use crate::paths;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const VERSION: &str = "0.32.2";
const SERVER_KEY: &str = "continuity.mlx_server";

#[derive(Default)]
struct State {
    installing: Option<Value>,
    last_error: Option<String>,
    used_ms: i64,
}

static STATE: Mutex<State> = Mutex::new(State {
    installing: None,
    last_error: None,
    used_ms: 0,
});

fn state() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn own_dir() -> PathBuf {
    paths::data_dir().join("mlx")
}
fn runtime_dir() -> PathBuf {
    own_dir().join("runtime")
}
fn own_program() -> PathBuf {
    runtime_dir().join("bin/mlx_lm.server")
}
fn marker() -> PathBuf {
    runtime_dir().join(".complete")
}
fn models_dir() -> PathBuf {
    own_dir().join("models")
}
fn cache_dir() -> PathBuf {
    own_dir().join("cache")
}

fn emit(d: &Daemon, kind: &str, payload: Value) {
    let _ = d.emit(None, None, kind, "daemon", "exact", payload);
}

pub fn platform() -> String {
    let platform = crate::test_hooks::var("OVERSEER_TEST_MLX_PLATFORM")
        .unwrap_or_else(|_| format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH));
    match platform.as_str() {
        "macos-aarch64" => "macos-arm64".into(),
        _ => platform,
    }
}

pub fn supported() -> bool {
    platform() == "macos-aarch64" || platform() == "macos-arm64"
}

pub fn available() -> bool {
    program().is_some()
}

fn endpoint() -> Result<(String, String, u16)> {
    let raw = std::env::var("OVERSEER_MLX_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".into());
    let authority = raw
        .strip_prefix("http://")
        .ok_or_else(|| anyhow!("invalid MLX-LM address {raw:?}"))?;
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    if authority.contains('/') {
        bail!("MLX-LM must use a plain HTTP loopback address");
    }
    let (host, port) = authority
        .rsplit_once(':')
        .ok_or_else(|| anyhow!("MLX-LM address has no port"))?;
    if !matches!(host, "127.0.0.1" | "localhost") {
        bail!("MLX-LM must use a plain HTTP loopback address");
    }
    let port: u16 = port
        .parse()
        .map_err(|_| anyhow!("MLX-LM address has an invalid port"))?;
    Ok((format!("http://127.0.0.1:{port}"), "127.0.0.1".into(), port))
}

pub fn url() -> Result<String> {
    endpoint().map(|value| value.0)
}

fn directory_size(path: &Path) -> Result<u64> {
    let mut total = 0u64;
    for entry in std::fs::read_dir(path)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            bail!("MLX model folders may not contain symbolic links");
        }
        total = total.saturating_add(if file_type.is_dir() {
            directory_size(&entry.path())?
        } else if file_type.is_file() {
            entry.metadata()?.len()
        } else {
            0
        });
    }
    Ok(total)
}

fn copy_directory(from: &Path, to: &Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            bail!("MLX model downloads may not contain symbolic links");
        }
        let target = to.join(entry.file_name());
        if file_type.is_dir() {
            copy_directory(&entry.path(), &target)?;
        } else if file_type.is_file() {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

pub fn installed_models() -> Result<Vec<crate::local::RuntimeModel>> {
    let root = models_dir();
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if !file_type.is_dir() || file_type.is_symlink() {
            continue;
        }
        let Some(model) = entry.file_name().to_str().map(str::to_string) else { continue };
        if local_model(&model).is_err() {
            continue;
        }
        let config: Value = serde_json::from_slice(&std::fs::read(entry.path().join("config.json"))?)
            .with_context(|| format!("MLX model {model:?} has an invalid config.json"))?;
        let layers = config["num_hidden_layers"].as_u64();
        let heads = config["num_key_value_heads"].as_u64();
        let head_dim = config["head_dim"].as_u64().or_else(|| {
            let hidden = config["hidden_size"].as_u64()?;
            let attention_heads = config["num_attention_heads"].as_u64()?;
            (attention_heads > 0).then_some(hidden / attention_heads)
        });
        let geometry = match (layers, heads, head_dim) {
            (Some(layers), Some(heads), Some(head_dim)) if layers > 0 && heads > 0 && head_dim > 0 => Some(crate::local::Geometry {
                kv_heads_per_layer: vec![heads; layers as usize],
                key_length: head_dim,
                value_length: head_dim,
            }),
            _ => None,
        };
        out.push(crate::local::RuntimeModel {
            runtime: "mlx".into(),
            model,
            size: directory_size(&entry.path())?,
            max_context: config["max_position_embeddings"].as_u64(),
            capabilities: Vec::new(),
            geometry,
        });
    }
    out.sort_by(|a, b| a.model.cmp(&b.model));
    Ok(out)
}

pub fn acquire(d: &Daemon, model: &str, by: &str, confirm: bool) -> Result<Value> {
    let settings = continuity::settings();
    if !settings.allow_model_downloads {
        bail!("{model} is not installed, and model downloads are off (overseer.continuity.allowModelDownloads)");
    }
    if continuity::status().is_some_and(|status| status.state == Conn::Offline) {
        bail!("downloads need a connection; Overseer is offline");
    }
    if !supported() {
        bail!("MLX model {model:?} requires Apple Silicon; this machine is {}", platform());
    }
    if installed_models()?.iter().any(|installed| installed.model == model) {
        return Ok(json!({"installed": true, "already": true, "model": model}));
    }
    let variant = crate::local::catalogue().into_iter().flat_map(|entry| entry.variants).find(|variant| variant.runtime == "mlx" && variant.model == model)
        .ok_or_else(|| anyhow!("MLX model {model:?} is not a pinned catalogue variant"))?;
    if !variant.platforms.is_empty() && !variant.platforms.iter().any(|candidate| candidate == &platform()) {
        bail!("MLX model {model:?} requires {}; this machine is {}", variant.platforms.join(" or "), platform());
    }
    let source = variant.source.as_deref().ok_or_else(|| anyhow!("MLX model {model:?} has no pinned source"))?;
    let revision = variant.revision.as_deref().ok_or_else(|| anyhow!("MLX model {model:?} has no pinned revision"))?;
    paths::ensure_private_dir(&own_dir())?;
    std::fs::create_dir_all(models_dir())?;
    if let Some(free) = crate::sys::disk_free(&models_dir()) {
        let needed = variant.disk_bytes + variant.disk_bytes / 10;
        if needed > free {
            bail!("{model} needs {} GiB with room to spare and the disk has {} GiB free: {} GiB are missing", crate::sys::gib(needed), crate::sys::gib(free), crate::sys::gib(needed - free));
        }
    }
    if continuity::meta_get(d, "continuity.first_pull_confirmed").is_none() {
        if !confirm || by != "user" {
            return Ok(json!({"needs_confirmation": true, "model": model, "bytes": variant.disk_bytes, "source": source}));
        }
        continuity::meta_set(d, "continuity.first_pull_confirmed", &now().to_string())?;
    }
    let partial = models_dir().join(format!(".partial-{model}"));
    let final_path = models_dir().join(model);
    let _ = std::fs::remove_dir_all(&partial);
    emit(d, "local_download", json!({"download": {"tag": model, "runtime": "mlx", "status": "starting", "completed": 0, "total": variant.disk_bytes, "by": by}}));
    let result = (|| -> Result<()> {
        if let Some(fixture) = crate::test_hooks::var_os("OVERSEER_TEST_MLX_DOWNLOAD_SOURCE") {
            copy_directory(&PathBuf::from(fixture), &partial)?;
        } else {
            install(d)?;
            let python = downloader_python().ok_or_else(|| anyhow!("the detected MLX-LM runtime has no Python downloader"))?;
            let code = "from huggingface_hub import snapshot_download; import sys; snapshot_download(repo_id=sys.argv[1], revision=sys.argv[2], local_dir=sys.argv[3])";
            let output = Command::new(python).args(["-c", code, source, revision, partial.to_str().unwrap_or_default()]).stdin(Stdio::null()).output()?;
            if !output.status.success() {
                bail!("MLX model download failed: {}", String::from_utf8_lossy(&output.stderr).trim());
            }
        }
        if !partial.join("config.json").is_file() {
            bail!("the downloaded MLX model has no config.json");
        }
        let size = directory_size(&partial)?;
        if size == 0 {
            bail!("the downloaded MLX model is empty");
        }
        std::fs::rename(&partial, &final_path)?;
        Ok(())
    })();
    if let Err(error) = result {
        let _ = std::fs::remove_dir_all(&partial);
        emit(d, "local_download", json!({"download": {"tag": model, "runtime": "mlx", "status": "failed", "reason": error.to_string(), "by": by}}));
        return Err(error);
    }
    let installed = installed_models()?.into_iter().find(|installed| installed.model == model).ok_or_else(|| anyhow!("the downloaded MLX model could not be inventoried"))?;
    emit(d, "local_download", json!({"download": {"tag": model, "runtime": "mlx", "status": "done", "completed": installed.size, "total": installed.size, "percent": 100, "by": by}}));
    Ok(json!({"installed": true, "already": false, "model": model, "size": installed.size, "source": source, "revision": revision}))
}

fn agent(seconds: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(seconds))
        .timeout_read(Duration::from_secs(seconds))
        .build()
}

fn models() -> Result<Value> {
    let (url, _, _) = endpoint()?;
    let response = agent(2)
        .get(&format!("{url}/v1/models"))
        .call()
        .map_err(|e| anyhow!("MLX-LM is not answering on {url}: {e}"))?;
    let mut text = String::new();
    response.into_reader().read_to_string(&mut text)?;
    let value: Value = serde_json::from_str(&text)?;
    if !value["data"].is_array() {
        bail!("the server on {url} does not provide an OpenAI-compatible model list");
    }
    Ok(value)
}

fn candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(value) = std::env::var("OVERSEER_MLX_CANDIDATES") {
        out.extend(
            value
                .split(':')
                .filter(|v| !v.is_empty())
                .map(PathBuf::from),
        );
    } else {
        out.extend(
            std::env::var("PATH")
                .unwrap_or_default()
                .split(':')
                .filter(|v| !v.is_empty())
                .map(|dir| PathBuf::from(dir).join("mlx_lm.server")),
        );
        out.extend([
            PathBuf::from("/opt/homebrew/bin/mlx_lm.server"),
            PathBuf::from("/usr/local/bin/mlx_lm.server"),
        ]);
    }
    if marker().is_file() {
        out.push(own_program());
    }
    out
}

fn program() -> Option<PathBuf> {
    candidates().into_iter().find(|p| p.is_file())
}

fn downloader_python() -> Option<PathBuf> {
    let private = runtime_dir().join("bin/python");
    if private.is_file() {
        return Some(private);
    }
    let server = program()?;
    let first = std::fs::read_to_string(&server).ok()?.lines().next()?.to_string();
    let interpreter = first.strip_prefix("#!")?.split_whitespace().next().map(PathBuf::from)?;
    (interpreter.is_file() && interpreter.file_name()?.to_string_lossy().contains("python"))
        .then_some(interpreter)
}

fn run(program: &Path, args: &[&str]) -> Result<(bool, String)> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("{} could not be run", program.display()))?;
    Ok((
        output.status.success(),
        format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
        .trim()
        .to_string(),
    ))
}

fn verify_program(program: &Path) -> Result<()> {
    let (ok, text) = run(program, &["--help"])?;
    if !ok
        || !["--model", "--host", "--port"]
            .iter()
            .all(|flag| text.contains(flag))
    {
        bail!("{} is not a compatible mlx_lm.server", program.display());
    }
    Ok(())
}

fn python() -> Option<PathBuf> {
    let names = ["python3.13", "python3.12", "python3.11", "python3"];
    let path = std::env::var("PATH").unwrap_or_default();
    names
        .iter()
        .flat_map(|name| {
            path.split(':')
                .map(move |dir| PathBuf::from(dir).join(name))
        })
        .find(|candidate| {
            if !candidate.is_file() {
                return false;
            }
            Command::new(candidate)
                .args([
                    "-c",
                    "import sys; raise SystemExit(sys.version_info < (3, 11))",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        })
}

fn install_private() -> Result<()> {
    if let Some(fixture) = crate::test_hooks::var_os("OVERSEER_TEST_MLX_INSTALLER") {
        let output = Command::new(fixture)
            .arg(runtime_dir())
            .arg(VERSION)
            .stdin(Stdio::null())
            .output()?;
        if !output.status.success() {
            bail!("{}", String::from_utf8_lossy(&output.stderr).trim());
        }
        return Ok(());
    }
    let python =
        python().ok_or_else(|| anyhow!("Python 3.11 or newer is required to install MLX-LM"))?;
    let runtime = runtime_dir().to_string_lossy().to_string();
    let (made, said) = run(&python, &["-m", "venv", &runtime])?;
    if !made {
        bail!("the private Python environment could not be created: {said}");
    }
    let pip = runtime_dir().join("bin/pip");
    let package = format!("mlx-lm=={VERSION}");
    let (installed, said) = run(&pip, &["install", "--disable-pip-version-check", &package])?;
    if !installed {
        bail!("MLX-LM could not be installed: {said}");
    }
    Ok(())
}

pub fn install(d: &Daemon) -> Result<Value> {
    if models().is_ok() {
        return Ok(
            json!({"installed": true, "already": true, "program": program(), "running": true}),
        );
    }
    if let Some(program) = program() {
        verify_program(&program)?;
        return Ok(
            json!({"installed": true, "already": true, "program": program, "owned": program == own_program()}),
        );
    }
    if !continuity::settings().allow_ollama_install {
        bail!("MLX-LM is not installed, and installing local runtimes is off (overseer.continuity.allowOllamaInstall)");
    }
    if !supported() {
        bail!(
            "MLX-LM acceleration requires Apple Silicon; this machine is {}",
            platform()
        );
    }
    if continuity::status().is_some_and(|s| s.state == Conn::Offline) {
        bail!("MLX-LM is not installed, and installing it needs a connection");
    }
    {
        let mut s = state();
        if s.installing.is_some() {
            bail!("MLX-LM is already being installed");
        }
        s.installing = Some(json!({"step": "setting_up", "version": VERSION}));
        s.last_error = None;
    }
    emit(
        d,
        "mlx_install",
        json!({"step": "setting_up", "version": VERSION, "directory": runtime_dir()}),
    );
    let _ = std::fs::remove_dir_all(runtime_dir());
    let result = (|| -> Result<()> {
        paths::ensure_private_dir(&own_dir())?;
        std::fs::create_dir_all(runtime_dir())?;
        install_private()?;
        verify_program(&own_program())?;
        std::fs::write(marker(), format!("mlx-lm={VERSION}\n"))?;
        Ok(())
    })();
    state().installing = None;
    match result {
        Ok(()) => {
            emit(
                d,
                "mlx_install",
                json!({"step": "installed", "version": VERSION, "program": own_program()}),
            );
            Ok(
                json!({"installed": true, "already": false, "program": own_program(), "owned": true, "version": VERSION}),
            )
        }
        Err(error) => {
            let _ = std::fs::remove_dir_all(runtime_dir());
            let error = anyhow!("{error}; incomplete setup was deleted");
            state().last_error = Some(error.to_string());
            emit(
                d,
                "mlx_install",
                json!({"step": "failed", "reason": error.to_string()}),
            );
            Err(error)
        }
    }
}

pub fn own_server(d: &Daemon) -> Option<Value> {
    let value: Value = serde_json::from_str(&continuity::meta_get(d, SERVER_KEY)?).ok()?;
    let pid = value["pid"].as_i64()?;
    let model = value["model"].as_str()?;
    let model_path = value["model_path"].as_str().unwrap_or(model);
    let host = value["host"].as_str()?;
    let start = Command::new("/bin/ps")
        .args(["-p", &pid.to_string(), "-o", "lstart="])
        .output()
        .ok()?;
    if !start.status.success()
        || String::from_utf8_lossy(&start.stdout).trim() != value["process_started"].as_str()?
    {
        return None;
    }
    let output = Command::new("/bin/ps")
        .args(["-p", &pid.to_string(), "-o", "command="])
        .output()
        .ok()?;
    let command = String::from_utf8_lossy(&output.stdout);
    let (_, port) = host.rsplit_once(':')?;
    (output.status.success()
        && command.contains(&format!("--model {model_path}"))
        && command.contains("--host 127.0.0.1")
        && command.contains(&format!("--port {port}")))
    .then_some(value)
}

fn local_model(name: &str) -> Result<PathBuf> {
    if name.is_empty() || name.contains('/') || name.contains('\\') || name == "." || name == ".." {
        bail!("MLX-LM may start only an approved model already in Overseer's local model folder");
    }
    let root = models_dir();
    let path = root.join(name);
    if !path.join("config.json").is_file() {
        bail!(
            "MLX-LM model {name:?} is not installed in {}",
            root.display()
        );
    }
    Ok(path)
}

pub fn start(d: &Daemon, model: &str) -> Result<Value> {
    if models().is_ok() {
        return Ok(json!({"running": true, "started": false, "ours": own_server(d).is_some()}));
    }
    if !continuity::settings().allow_ollama_install {
        bail!("MLX-LM is not running, and starting local runtimes is off (overseer.continuity.allowOllamaInstall)");
    }
    if !supported() {
        bail!(
            "MLX-LM acceleration requires Apple Silicon; this machine is {}",
            platform()
        );
    }
    let program = program().ok_or_else(|| anyhow!("MLX-LM is not installed"))?;
    verify_program(&program)?;
    let model_path = local_model(model)?;
    let model_arg = model_path.to_string_lossy().to_string();
    let (url, host, port) = endpoint()?;
    paths::ensure_private_dir(&own_dir())?;
    std::fs::create_dir_all(cache_dir().join("hub"))?;
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(own_dir().join("serve.log"))?;
    let mut command = Command::new(&program);
    command
        .args([
            "--model",
            &model_arg,
            "--host",
            &host,
            "--port",
            &port.to_string(),
        ])
        .current_dir(models_dir())
        .env("HF_HOME", cache_dir())
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .spawn()
        .with_context(|| format!("{} could not be started", program.display()))?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    let began = Instant::now();
    let process_started = loop {
        if let Ok(output) = Command::new("/bin/ps")
            .args(["-p", &pid.to_string(), "-o", "lstart="])
            .output()
        {
            let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if output.status.success() && !value.is_empty() {
                break value;
            }
        }
        if began.elapsed() >= Duration::from_secs(2) {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGTERM);
            }
            bail!("MLX-LM started, but its process identity could not be recorded safely");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let record = json!({"pid": pid, "program": program, "host": format!("{host}:{port}"), "model": model, "model_path": model_arg, "started_ms": now(), "process_started": process_started});
    continuity::meta_set(d, SERVER_KEY, &record.to_string())?;
    state().used_ms = now();
    let began = Instant::now();
    let readiness_seconds = crate::test_hooks::var("OVERSEER_TEST_MLX_START_SECONDS").ok().and_then(|value| value.parse().ok()).unwrap_or(120);
    while began.elapsed() < Duration::from_secs(readiness_seconds) {
        if models().is_ok() {
            emit(
                d,
                "mlx_server",
                json!({"action": "started", "pid": pid, "host": format!("{host}:{port}"), "model": model}),
            );
            return Ok(
                json!({"running": true, "started": true, "ours": true, "pid": pid, "host": format!("{host}:{port}"), "url": url, "model": model}),
            );
        }
        if unsafe { libc::kill(pid as libc::pid_t, 0) } != 0 {
            let _ = d.store.lock().unwrap().conn.execute("DELETE FROM meta WHERE key=?1", [SERVER_KEY]);
            let detail = std::fs::read_to_string(own_dir().join("serve.log")).unwrap_or_default();
            bail!("MLX-LM exited before it was ready: {}", detail.lines().rev().take(8).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | "));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = stop(d, "it did not answer");
    bail!("MLX-LM was started but did not answer on {url} within {readiness_seconds} s")
}

pub fn stop(d: &Daemon, why: &str) -> Result<bool> {
    let Some(server) = own_server(d) else {
        let _ = d
            .store
            .lock()
            .unwrap()
            .conn
            .execute("DELETE FROM meta WHERE key=?1", [SERVER_KEY]);
        return Ok(false);
    };
    let pid = server["pid"].as_i64().unwrap_or(0) as libc::pid_t;
    unsafe {
        libc::kill(pid, libc::SIGTERM);
    }
    let began = Instant::now();
    while began.elapsed() < Duration::from_secs(5) && unsafe { libc::kill(pid, 0) } == 0 {
        std::thread::sleep(Duration::from_millis(100));
    }
    if unsafe { libc::kill(pid, 0) } == 0 {
        unsafe {
            libc::kill(pid, libc::SIGKILL);
        }
    }
    d.store
        .lock()
        .unwrap()
        .conn
        .execute("DELETE FROM meta WHERE key=?1", [SERVER_KEY])?;
    emit(
        d,
        "mlx_server",
        json!({"action": "stopped", "pid": pid, "why": why}),
    );
    Ok(true)
}

fn idle_ms() -> i64 {
    crate::test_hooks::var("OVERSEER_TEST_MLX_IDLE_MS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(continuity::settings().ollama_idle_minutes as i64 * 60_000)
}

pub fn maintain(d: &Daemon) {
    let Some(server) = own_server(d) else { return };
    let working = d
        .store
        .lock()
        .unwrap()
        .runs()
        .map(|runs| {
            runs.iter().any(|run| {
                continuity::is_local(run) && crate::daemon::ACTIVE.contains(&run.status.as_str())
            })
        })
        .unwrap_or(false);
    let mut s = state();
    if s.used_ms == 0 {
        s.used_ms = server["started_ms"].as_i64().unwrap_or_else(now);
    }
    if working || s.installing.is_some() {
        s.used_ms = now();
        return;
    }
    let idle = now() - s.used_ms;
    drop(s);
    if idle >= idle_ms() {
        let _ = stop(d, &format!("no local work for {} s", idle / 1000));
    }
}

pub fn status(d: &Daemon) -> Value {
    let response = models().ok();
    let running = response.is_some();
    let found = program();
    let s = state();
    json!({
        "supported": supported(), "platform": platform(),
        "allowed": continuity::settings().allow_ollama_install,
        "installed": found, "owned": marker().is_file() && own_program().is_file(),
        "running": running, "url": endpoint().ok().map(|v| v.0), "models": response,
        "server": own_server(d), "installing": s.installing, "last_error": s.last_error,
        "version": VERSION, "idle_stop_minutes": continuity::settings().ollama_idle_minutes,
    })
}

pub fn handles(method: &str) -> bool {
    matches!(
        method,
        "mlx.status" | "mlx.inventory" | "mlx.download" | "mlx.install" | "mlx.start" | "mlx.stop"
    )
}

pub fn dispatch(d: &Arc<Daemon>, method: &str, p: &Value) -> Result<Value> {
    Ok(match method {
        "mlx.status" => status(d),
        "mlx.inventory" => json!({"models": installed_models()?, "directory": models_dir(), "platform": platform()}),
        "mlx.download" => acquire(
            d,
            p["model"].as_str().ok_or_else(|| anyhow!("missing string parameter model"))?,
            "user",
            p["confirm"].as_bool().unwrap_or(false),
        )?,
        "mlx.install" => install(d)?,
        "mlx.start" => start(
            d,
            p["model"]
                .as_str()
                .ok_or_else(|| anyhow!("missing string parameter model"))?,
        )?,
        "mlx.stop" => {
            json!({"stopped": stop(d, "asked by the user")?, "note": "only an MLX-LM server Overseer started is ever stopped"})
        }
        other => bail!("unknown method {other}"),
    })
}
