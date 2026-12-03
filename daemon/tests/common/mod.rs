#![allow(dead_code)]
//! Black-box helpers: each test runs a real `overseerd` with its own OVERSEER_HOME,
//! talks to it over the Unix socket and uses real Git repositories.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::FileExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

// The gateway tests' reference phone speaks the daemon's own Noise code.
#[path = "../../src/gateway/base32.rs"]
pub mod base32;
#[path = "../../src/gateway/noise.rs"]
pub mod noise;
pub mod phone;
pub mod http;
pub mod gate;

pub const BIN: &str = env!("CARGO_BIN_EXE_overseerd");

pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

pub struct Daemon {
    pub home: tempfile::TempDir,
    pub child: Option<Child>,
    pub env: Vec<(String, String)>,
    socket_path: OnceLock<PathBuf>,
}

impl Daemon {
    pub fn new(home: tempfile::TempDir, mut env: Vec<(String, String)>) -> Self {
        // Flagship mods (Overtune) are on by default for the owner; fixtures start without them
        // unless a test turns them on, so exact-prompt fixtures stay exact.
        if !env.iter().any(|(k, _)| k == "OVERSEER_TEST_FLAGSHIP_DEFAULTS") {
            env.push(("OVERSEER_TEST_FLAGSHIP_DEFAULTS".to_string(), "off".to_string()));
        }
        // Catalog mods come from local stand-ins for their GitHub repositories, never github.com.
        if !env.iter().any(|(k, _)| k == "OVERSEER_TEST_GITHUB_BASE") {
            let c = catalog();
            env.push(("OVERSEER_TEST_GITHUB_BASE".to_string(), c.base.display().to_string()));
            env.push(("OVERSEER_TEST_MOD_CATALOG".to_string(), c.catalog.display().to_string()));
            if !env.iter().any(|(k, _)| k == "OVERSEER_TEST_URL_BASE") { env.push(("OVERSEER_TEST_URL_BASE".to_string(), c.url_base.clone())); }
        }
        Self { home, child: None, env, socket_path: OnceLock::new() }
    }

    pub fn start(env: &[(&str, &str)]) -> Daemon {
        let home = tempfile::Builder::new().prefix("ovs-t").tempdir_in("/tmp").unwrap();
        let mut env: Vec<(String, String)> = env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        if env.iter().any(|(key, _)| key == "OVERSEER_INSTANCE")
            && !env.iter().any(|(key, _)| key == "OVERSEER_SOCKET")
        {
            env.push(("OVERSEER_SOCKET".into(), home.path().join("overseerd.sock").display().to_string()));
        }
        // Tests must never reach a real (paid) harness: unset overrides point nowhere. A pinned-tool
        // test (OVERSEER_TEST_PINNED_HARNESSES=1) leaves them unset and brings fixture pins instead.
        let pinned = env.iter().any(|(k, v)| k == "OVERSEER_TEST_PINNED_HARNESSES" && v == "1");
        for key in ["OVERSEER_CODEX_PATH", "OVERSEER_CLAUDE_PATH", "OVERSEER_OPENCODE_PATH", "OVERSEER_GEMINI_PATH"] {
            if !pinned && !env.iter().any(|(k, _)| k == key) {
                env.push((key.to_string(), "/nonexistent/harness-disabled-in-tests".to_string()));
            }
        }
        // Antigravity is never pinned, so a pinned-tool test points it nowhere too: the Mac's own
        // agy (~/.local/bin) is a real, paid harness.
        if !env.iter().any(|(k, _)| k == "OVERSEER_ANTIGRAVITY_PATH") {
            env.push(("OVERSEER_ANTIGRAVITY_PATH".to_string(), "/nonexistent/harness-disabled-in-tests".to_string()));
        }
        let enable_auto = !env.iter().any(|(key, value)|
            key == "OVERSEER_TEST_AUTO_DISABLED" && value == "1");
        if !env.iter().any(|(k, _)| k == "OVERSEER_SWARM_FIXTURE_API") {
            env.push(("OVERSEER_SWARM_FIXTURE_API".to_string(), "1".to_string()));
        }
        // Nor the Mac's own Ollama, where a test could load a real model: a test that needs one brings
        // the made-up server (common/ollama.rs).
        if !env.iter().any(|(k, _)| k.starts_with("OVERSEER_OLLAMA_")) {
            env.push(("OVERSEER_OLLAMA_URL".to_string(), "http://127.0.0.1:9".to_string()));
            env.push(("OVERSEER_OLLAMA_CANDIDATES".to_string(), "/nonexistent/ollama".to_string()));
        }
        // Nor the network: Continuity's probes stay off unless a test brings its own network fixture.
        if !env.iter().any(|(k, _)| k == "OVERSEER_TEST_NET" || k == "OVERSEER_CONTINUITY_PROBES") {
            env.push(("OVERSEER_CONTINUITY_PROBES".to_string(), "off".to_string()));
        }
        // Nor the providers' public status pages: a real outage must not pick the fixtures' routes.
        if !env.iter().any(|(k, _)| k == "OVERSEER_PUBLIC_STATUS") {
            env.push(("OVERSEER_PUBLIC_STATUS".to_string(), "off".to_string()));
        }
        // OVERSEER_TEST_PHONE_ACCESS=on runs a whole suite with phone access turned on (AC-116):
        // what passed with it off must pass with it on.
        // The suites that switch phone access themselves (gateway, phone_methods) start from
        // off, as the owner's daemon does: for them the setting changes nothing.
        let own = std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string())).unwrap_or_default();
        let switches_itself = own.starts_with("gateway-") || own.starts_with("phone_methods-");
        let phone_access = !switches_itself && std::env::var("OVERSEER_TEST_PHONE_ACCESS").as_deref() == Ok("on");
        if phone_access && !env.iter().any(|(k, _)| k == "OVERSEER_GATEWAY_MDNS") {
            env.push(("OVERSEER_GATEWAY_MDNS".to_string(), "off".to_string()));
        }
        // Which test run made this folder, for scripts/test-all's check for leftovers (test/processes.js).
        let _ = std::fs::write(home.path().join(".ovs-test-run"), json!({"run": std::env::var("OVERSEER_TEST_RUN").ok(), "pid": std::process::id()}).to_string());
        let mut d = Daemon::new(home, env);
        d.spawn();
        if enable_auto {
            // Most existing Auto protocol fixtures opt in explicitly; the
            // default-off regression opts out through this test-only flag.
            d.call("auto.mode.set", json!({"enabled":true}));
        }
        if phone_access {
            let status = d.call("gateway.enable", json!({"port": 0}));
            assert_eq!(status["enabled"], true);
        }
        d
    }

    pub fn spawn(&mut self) {
        self.spawn_from(Path::new(BIN));
    }

    /// A restarted daemon starts only once the previous instance's lifetime lock is free. The
    /// daemon's flock belongs to its open lock file, which every child it forks shares until that
    /// child execs or exits. A child forked just before a kill keeps the lock after the daemon is
    /// reaped: measured at up to about 1.2 s on a loaded Mac, with no process showing the file.
    fn wait_for_previous_instance_lock(&self) {
        use std::os::unix::io::AsRawFd;
        let path = self.home.path().join("overseerd.lock");
        let Ok(lock) = std::fs::OpenOptions::new().write(true).open(&path) else { return };
        let deadline = Instant::now() + Duration::from_secs(30);
        while unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            assert!(Instant::now() < deadline, "the previous daemon's lock {} was never released", path.display());
            std::thread::sleep(Duration::from_millis(20));
        }
        // Closing `lock` releases it for the new instance.
    }

    pub fn spawn_from(&mut self, binary: &Path) {
        self.wait_for_previous_instance_lock();
        self.socket_path.take();
        #[cfg(target_os = "macos")]
        let deny_egress = self.env.iter().any(|(key, value)|
            key == "OVERSEER_TEST_DENY_EGRESS" && value == "1");
        #[cfg(target_os = "macos")]
        let mut cmd = if deny_egress {
            let mut sandbox = Command::new("/usr/bin/sandbox-exec");
            // Local Unix sockets stay open: an agent reaches its account's Codex server over one.
            sandbox.args(["-p", "(version 1) (allow default) (deny network-outbound) (allow network-outbound (remote ip \"localhost:*\")) (allow network-outbound (remote unix-socket))"])
                .arg(binary);
            sandbox
        } else { Command::new(binary) };
        #[cfg(not(target_os = "macos"))]
        let mut cmd = Command::new(binary);
        #[cfg(target_os = "macos")]
        if deny_egress {
            cmd.env_clear();
            for key in ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG"] {
                if let Some(value) = std::env::var_os(key) { cmd.env(key, value); }
            }
        }
        let startup_stderr = tempfile::tempfile().expect("private daemon startup stderr");
        cmd.arg("serve").env("OVERSEER_HOME", self.home.path()).stdout(Stdio::null())
            .stderr(startup_stderr.try_clone().unwrap());
        // A new agent's worktree fetches its repository's remote first: fixtures whose remotes name
        // github.com reach only local repositories, so no test touches the network (a test can override).
        cmd.env("GIT_ALLOW_PROTOCOL", "file");
        // Opt-in for release timing comparisons. Each private daemon otherwise
        // starts a Tokio worker for every logical CPU, even when Nextest is
        // already running several daemon fixtures in parallel.
        if let Some(workers) = std::env::var_os("OVERSEER_TEST_DAEMON_WORKERS") {
            let count = workers.to_str().and_then(|value| value.parse::<usize>().ok());
            assert!(count.is_some_and(|count| count > 0), "OVERSEER_TEST_DAEMON_WORKERS must be a positive integer");
            cmd.env("TOKIO_WORKER_THREADS", workers);
        }
        for (k, v) in &self.env {
            cmd.env(k, v);
        }
        self.child = Some(cmd.spawn().unwrap());
        // A workspace test run starts several isolated daemons at once. Startup remains bounded,
        // while allowing a low-priority loaded Mac enough time to schedule the child and socket.
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let error = match self.try_call("hello", json!({})) {
                Ok(_) => return,
                Err(error) => error,
            };
            if let Some(status) = self.child.as_mut().unwrap().try_wait().unwrap() {
                let mut buffer = [0; 2048];
                let n = startup_stderr.read_at(&mut buffer, 0).unwrap_or(0);
                let stderr = String::from_utf8_lossy(&buffer[..n]);
                panic!("fixture daemon exited before hello ({status}): {error}; startup stderr: {}", stderr.trim());
            }
            assert!(Instant::now() < deadline, "fixture daemon did not answer hello: {error}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    pub fn socket(&self) -> PathBuf {
        // Resolve with the real CLI once per daemon start, including custom sockets
        // and the long-path fallback. Polling still connects over a real Unix socket.
        self.socket_path.get_or_init(|| {
            let mut command = Command::new(BIN);
            command.arg("socket-path").env("OVERSEER_HOME", self.home.path());
            for (key, value) in &self.env {
                command.env(key, value);
            }
            let out = command.output().unwrap();
            PathBuf::from(String::from_utf8(out.stdout).unwrap().trim())
        }).clone()
    }

    pub fn try_call(&self, method: &str, params: Value) -> Result<Value, String> {
        let mut conn = UnixStream::connect(self.socket()).map_err(|e| e.to_string())?;
        conn.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
        conn.write_all(format!("{}\n", json!({"id": 1, "method": method, "params": params})).as_bytes()).map_err(|e| e.to_string())?;
        let mut line = String::new();
        BufReader::new(conn).read_line(&mut line).map_err(|e| e.to_string())?;
        let msg: Value = serde_json::from_str(&line).map_err(|e| format!("{e}: {line}"))?;
        if let Some(err) = msg.get("error") {
            return Err(err["message"].as_str().unwrap_or_default().to_string());
        }
        Ok(msg["result"].clone())
    }

    pub fn call(&self, method: &str, params: Value) -> Value {
        self.try_call(method, params.clone()).unwrap_or_else(|e| panic!("{method} {params} failed: {e}"))
    }

    pub fn raw(&self, text: &[u8]) -> String {
        let mut conn = UnixStream::connect(self.socket()).unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let _ = conn.write_all(text); // the server may close early on oversized input
        let mut line = String::new();
        let _ = BufReader::new(conn).read_line(&mut line);
        line
    }

    pub fn run(&self, id: &str) -> Value {
        self.call("state", json!({}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap()
    }

    pub fn runs(&self) -> Vec<Value> {
        self.call("state", json!({}))["runs"].as_array().unwrap().clone()
    }

    pub fn wait_status(&self, id: &str, pred: impl Fn(&str) -> bool, secs: u64) -> Value {
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            let run = self.run(id);
            if pred(run["status"].as_str().unwrap()) {
                return run;
            }
            if Instant::now() > deadline {
                let errors: Vec<String> = self.events(id).iter().filter(|e| e["kind"] == "error" || e["kind"] == "daemon_error" || (e["kind"] == "output" && e["payload"]["role"] == "stderr")).map(|e| e["payload"].to_string().chars().take(300).collect()).collect();
                panic!("run {id} stuck in {} (exit reason {}; errors {errors:?})", run["status"], run["exit_reason"]);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    pub fn wait_done(&self, id: &str, secs: u64) -> Value {
        self.wait_status(id, |s| !["queued", "starting", "running", "waiting_for_user"].contains(&s), secs)
    }

    pub fn events(&self, run: &str) -> Vec<Value> {
        self.call("events.list", json!({"run_id": run, "limit": 5000}))["events"].as_array().unwrap().clone()
    }

    pub fn kill9(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }

    pub fn shutdown(&mut self) {
        let _ = self.try_call("daemon.shutdown", json!({}));
        if let Some(mut c) = self.child.take() {
            let _ = c.wait();
        }
    }

    pub fn generic(&self, repo: &Path, mode: &str, program: &str, args: &[&str]) -> Value {
        self.call("task.create", json!({"repo": repo, "harness": "generic", "workspace_mode": mode, "program": program, "args": args, "prompt": "", "title": format!("{program} {}", args.join(" "))}))
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        // Stop supervisors this test started, then the daemon.
        if let Ok(state) = self.try_call("run.active", json!({})) {
            for run in state.as_array().cloned().unwrap_or_default() {
                let _ = self.try_call("run.interrupt", json!({"run_id": run["id"]}));
            }
        }
        self.kill9();
        // A harness runs in a process group of its own under its shim; killing only the shim (below)
        // left it running, reparented to launchd. Every group whose shim recorded no exit goes first.
        stop_harness_groups(&self.home.path().join("runs"), 0);
        // Teardown helpers produce no evidence. Do not lend the test runner's
        // capture pipes to OS cleanup commands. Real process cleanup remains checked.
        let _ = Command::new("pkill").arg("-9").arg("-f").arg(self.home.path())
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
}

/// Kills the process group of every harness under `dir` (a run's `shim.json` names it) that has
/// not exited (no `exit.json` beside it).
fn stop_harness_groups(dir: &Path, depth: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth < 3 {
                stop_harness_groups(&path, depth + 1);
            }
        } else if path.file_name().is_some_and(|n| n == "shim.json") && !path.with_file_name("exit.json").exists() {
            let info: Value = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
            if let Some(child) = info["child_pid"].as_u64().filter(|p| *p > 1) {
                let _ = Command::new("kill").args(["-9", "--", &format!("-{child}")])
                    .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
        }
    }
}

/// Overseer's catalog mods live in their own GitHub repositories (AC-329), and none of their content
/// is in Overseer's. Test daemons fetch synthetic stand-ins instead, written for these tests: one
/// repository per catalog id (`fixtures/mods/catalog-manifests.json` and the files in
/// `fixtures/mods/catalog/<id>`), tagged v1.0.0 under `beelol/overseer-mod-<id>`, and a catalog
/// naming their commits and fingerprints.
/// Built once per test process; removed when it exits.
pub struct Catalog {
    pub base: PathBuf,
    pub catalog: PathBuf,
    /// Where the stand-in release files are served (`OVERSEER_TEST_URL_BASE`).
    pub url_base: String,
}
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        use sha2::{Digest, Sha256};
        let root = std::env::temp_dir().join(format!("ovs-catalog-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        extern "C" fn clean() {
            let _ = std::fs::remove_dir_all(std::env::temp_dir().join(format!("ovs-catalog-{}", std::process::id())));
        }
        unsafe { libc::atexit(clean) };
        let base = root.join("github");
        let source = repo_root().join("fixtures/mods/catalog");
        let manifests = standin_manifests();
        let mut entries = Vec::new();
        let ids: Vec<String> = manifests.keys().cloned().collect();
        // Upstream repositories the recipes read from (synthetic files), at stand-in commits that
        // the recipes below are pointed at.
        let mut upstream: Vec<(String, String)> = Vec::new();
        for (name, from) in [("t3dotgg/tstack", "fixtures/mods/upstream/tstack")] {
            let dir = base.join(format!("{name}.git"));
            std::fs::create_dir_all(&dir).unwrap();
            assert!(Command::new("cp").arg("-Rp").arg(format!("{}/.", repo_root().join(from).display())).arg(&dir).status().unwrap().success());
            git(&dir, &["init", "-q", "-b", "main"]);
            git(&dir, &["add", "-A"]);
            git(&dir, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "feat: upstream stand-in"]);
            upstream.push((name.to_string(), git(&dir, &["rev-parse", "HEAD"])));
        }
        // Release files recipes download, served locally: the fixture filter built from
        // `fixtures/mods/rtk-standin.c` at RTK's release path, and a stand-in file at Node's (no
        // test here builds Trail Code).
        let served = root.join("served");
        let mut releases: Vec<(String, String)> = Vec::new();
        let filter = rtk_standin();
        for (url, member, bytes) in [("github.com/rtk-ai/rtk/releases/download/v0.51.0/rtk-aarch64-apple-darwin.tar.gz", "rtk", std::fs::read(filter).unwrap()),
            ("nodejs.org/dist/v24.22.2/node-v24.22.2-darwin-arm64.tar.gz", "node-v24.22.2-darwin-arm64/bin/node", b"#!/bin/sh\n# test stand-in for node\n".to_vec())] {
            let mut tarred = tar::Builder::new(Vec::new());
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tarred.append_data(&mut header, member, bytes.as_slice()).unwrap();
            let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
            std::io::Write::write_all(&mut gz, &tarred.into_inner().unwrap()).unwrap();
            let archive = gz.finish().unwrap();
            let path = served.join(url);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, &archive).unwrap();
            releases.push((format!("https://{url}"), format!("{:x}", Sha256::digest(&archive))));
        }
        let (url_base, _) = http::files(served, Default::default());
        for id in ids {
            let dir = base.join("beelol").join(format!("overseer-mod-{id}.git"));
            std::fs::create_dir_all(&dir).unwrap();
            if source.join(&id).is_dir() {
                let status = Command::new("cp").arg("-Rp").arg(format!("{}/.", source.join(&id).display())).arg(&dir).status().unwrap();
                assert!(status.success());
            }
            std::fs::write(dir.join("mod.toml"), &manifests[&id]).unwrap();
            let text = std::fs::read_to_string(dir.join("mod.toml")).unwrap();
            if let Some((_, commit)) = upstream.iter().find(|(name, _)| text.contains(&format!("github = \"{name}\""))) {
                let pinned = regex_commit(&text, commit);
                std::fs::write(dir.join("mod.toml"), pinned).unwrap();
            }
            if let Some((_, digest)) = releases.iter().find(|(url, _)| text.contains(&format!("url = \"{url}\""))) {
                let pinned: String = text.lines().map(|l| if l.starts_with("sha256 = \"") { format!("sha256 = \"{digest}\"") } else { l.to_string() })
                    .collect::<Vec<_>>().join("\n") + "\n";
                std::fs::write(dir.join("mod.toml"), pinned).unwrap();
            }
            git(&dir, &["init", "-q", "-b", "main"]);
            git(&dir, &["add", "-A"]);
            git(&dir, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
                "commit", "-q", "-m", "feat: fixture stand-in"]);
            git(&dir, &["tag", "v1.0.0"]);
            let commit = git(&dir, &["rev-parse", "HEAD"]);
            let manifest = std::fs::read_to_string(dir.join("mod.toml")).unwrap();
            if manifest.contains("schema_version = 3") {
                // A recipe: its lock and fingerprint as the daemon computes them, from these
                // stand-ins (a copy without the repository's own .git).
                let plain = root.join("plain").join(&id);
                std::fs::create_dir_all(&plain).unwrap();
                if source.join(&id).is_dir() {
                    assert!(Command::new("cp").arg("-Rp").arg(format!("{}/.", source.join(&id).display())).arg(&plain).status().unwrap().success());
                }
                std::fs::write(plain.join("mod.toml"), &manifest).unwrap();
                let out = Command::new(BIN).arg("mod-lock").arg(&plain).env("OVERSEER_TEST_GITHUB_BASE", &base).env("OVERSEER_TEST_URL_BASE", &url_base).output().unwrap();
                assert!(out.status.success(), "mod-lock {id}: {}", String::from_utf8_lossy(&out.stderr));
                let lock: Value = serde_json::from_slice(&out.stdout).unwrap();
                entries.push(json!({"id": id, "repo": format!("github.com/beelol/overseer-mod-{id}"), "ref": "v1.0.0",
                    "commit": commit, "fingerprint": lock["fingerprint"], "files": lock["files"]}));
                continue;
            }
            let mut paths: Vec<String> = git(&dir, &["ls-files", "-z"]).split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect();
            paths.sort();
            let mut hash = Sha256::new();
            let mut files = Vec::new();
            for path in &paths {
                let bytes = std::fs::read(dir.join(path)).unwrap();
                hash.update((path.len() as u64).to_be_bytes());
                hash.update(path.as_bytes());
                hash.update((bytes.len() as u64).to_be_bytes());
                hash.update(&bytes);
                files.push(json!({"path": path, "bytes": bytes.len(), "sha256": format!("{:x}", Sha256::digest(&bytes))}));
            }
            entries.push(json!({"id": id, "repo": format!("github.com/beelol/overseer-mod-{id}"), "ref": "v1.0.0",
                "commit": commit, "fingerprint": format!("{:x}", hash.finalize()), "files": files}));
        }
        let catalog = root.join("catalog.json");
        std::fs::write(&catalog, serde_json::to_string(&entries).unwrap()).unwrap();
        Catalog { base, catalog, url_base }
    })
}
/// The synthetic catalog stand-ins' manifests, by id (`fixtures/mods/catalog-manifests.json`).
pub fn standin_manifests() -> std::collections::BTreeMap<String, String> {
    serde_json::from_str(&std::fs::read_to_string(repo_root().join("fixtures/mods/catalog-manifests.json")).unwrap()).unwrap()
}
/// A catalog stand-in's manifest text.
pub fn standin_manifest(id: &str) -> String {
    standin_manifests().remove(id).unwrap_or_else(|| panic!("no stand-in for {id}"))
}
/// The fixture cargo test filter (`fixtures/mods/rtk-standin.c`), built once per test process.
pub fn rtk_standin() -> &'static Path {
    static BUILT: OnceLock<PathBuf> = OnceLock::new();
    BUILT.get_or_init(|| {
        let out = std::env::temp_dir().join(format!("ovs-rtk-standin-{}", std::process::id()));
        let status = Command::new("cc").args(["-O2", "-o"]).arg(&out).arg(repo_root().join("fixtures/mods/rtk-standin.c")).status().unwrap();
        assert!(status.success(), "cc rtk-standin.c");
        extern "C" fn clean() {
            let _ = std::fs::remove_file(std::env::temp_dir().join(format!("ovs-rtk-standin-{}", std::process::id())));
        }
        unsafe { libc::atexit(clean) };
        out
    })
}
/// A schema 1 skills bundle over the upstream skills stand-in (`fixtures/mods/upstream/tstack`),
/// written into `dir` with the id `skills-sample`: every file pinned by its hash.
pub fn schema1_skills_bundle(dir: &Path) -> PathBuf {
    use sha2::{Digest, Sha256};
    let from = repo_root().join("fixtures/mods/upstream/tstack");
    std::fs::create_dir_all(dir).unwrap();
    assert!(Command::new("cp").arg("-Rp").arg(format!("{}/.", from.display())).arg(dir).status().unwrap().success());
    let mut files: Vec<String> = walk(dir).iter().map(|p| p.strip_prefix(dir).unwrap().display().to_string()).collect();
    files.sort();
    let mut text = String::from("schema_version=1\nid='skills-sample'\nname='Skills sample'\nversion='1'\nsummary='Fixture skills bundle'\nsource='fixture'\n\n[skills.files]\n");
    for f in &files {
        text += &format!("'{f}'='{:x}'\n", Sha256::digest(std::fs::read(dir.join(f)).unwrap()));
    }
    let mut names: Vec<&str> = files.iter().filter_map(|f| f.strip_prefix("skills/").and_then(|r| r.strip_suffix("/SKILL.md"))).collect();
    names.sort();
    for n in names {
        text += &format!("\n[[skills.entries]]\nname='{n}'\nentrypoint='skills/{n}/SKILL.md'\n");
        if n == "babysit-pr" { text += "helpers=['skills/babysit-pr/scripts/pr-wait']\n"; }
    }
    std::fs::write(dir.join("mod.toml"), text).unwrap();
    dir.to_path_buf()
}
/// The recipe text with every `commit = "<40 hex>"` pointed at `commit`.
fn regex_commit(text: &str, commit: &str) -> String {
    text.lines().map(|l| {
        let t = l.trim_start();
        if t.starts_with("commit = \"") && !l.trim_start().starts_with('#') { format!("commit = \"{commit}\"") } else { l.to_string() }
    }).collect::<Vec<_>>().join("\n") + "\n"
}
/// A catalog stand-in's fingerprint (what the Mods list and installs name it by).
pub fn catalog_fingerprint(id: &str) -> String {
    let entries: Value = serde_json::from_str(&std::fs::read_to_string(&catalog().catalog).unwrap()).unwrap();
    entries.as_array().unwrap().iter().find(|e| e["id"] == id).unwrap()["fingerprint"].as_str().unwrap().to_string()
}

pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").current_dir(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8(out.stdout).unwrap().trim_end().to_string()
}

pub fn repo(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    // These fixed fixture values can be written together before the first commit.
    std::fs::OpenOptions::new()
        .append(true)
        .open(dir.join(".git/config"))
        .unwrap()
        .write_all(b"\n[user]\n\tname = T\n\temail = t@example.invalid\n[commit]\n\tgpgsign = false\n")
        .unwrap();
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    std::fs::write(dir.join("b.txt"), "b\n").unwrap();
    std::fs::write(dir.join(".gitignore"), "ignored/\n*.log\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", "base"]);
    std::fs::canonicalize(dir).unwrap()
}

/// Content fingerprint of a checkout: files, index, status, stash, HEAD.
pub fn fingerprint(dir: &Path) -> String {
    let mut files = Vec::new();
    for entry in walk(dir) {
        let rel = entry.strip_prefix(dir).unwrap().display().to_string();
        files.push(format!("{rel}={}", std::fs::read_to_string(&entry).unwrap_or_default()));
    }
    files.sort();
    format!("{}\n--status\n{}\n--index\n{}\n--stash\n{}\n--head\n{}", files.join("\n"), git(dir, &["status", "--porcelain=v1"]), git(dir, &["diff", "--cached"]), git(dir, &["stash", "list"]), git(dir, &["rev-parse", "HEAD"]))
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.file_name().unwrap() == ".git" {
            continue;
        }
        if p.is_dir() {
            out.extend(walk(&p));
        } else {
            out.push(p);
        }
    }
    out
}

pub fn tmp() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("ovs-r").tempdir_in("/tmp").unwrap()
}

pub fn run_id(created: &Value) -> String {
    created["run"]["id"].as_str().unwrap().to_string()
}

pub fn commit_beneficial_batch(d: &Daemon, run_id: &str, job_ids: &[String]) -> Value {
    assert!(job_ids.len() >= 2);
    let workers: Vec<Value> = job_ids.iter().map(|id| json!({
        "id":id,"elapsed_ms":100,"usage_milli":{"points":10}
    })).collect();
    let serial = json!({
        "planning":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "context":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "integration":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "review":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "retries":{"elapsed_ms":0,"usage_milli":{"points":1}},
        "workers":workers
    });
    let parallel = json!({
        "planning":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "context":{"elapsed_ms":20,"usage_milli":{"points":1}},
        "integration":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "review":{"elapsed_ms":10,"usage_milli":{"points":1}},
        "retries":{"elapsed_ms":0,"usage_milli":{"points":1}},
        "workers":workers
    });
    let committed = d.call("swarm.benefit.commit",json!({
        "run_id":run_id,"generation":1,"revision":1,
        "estimate":{"independent":true,"max_workers":job_ids.len(),
            "allocation_milli":{"points":100000},
            "finishing_reserve_milli":{"points":20000},
            "serial":serial,"parallel":parallel}
    }));
    assert_eq!(committed["decision"],"parallel","{committed}");
    committed
}

pub fn ws_path(d: &Daemon, created: &Value) -> PathBuf {
    let ws = created["workspace"]["id"].as_str().unwrap();
    PathBuf::from(d.call("state", json!({}))["workspaces"].as_array().unwrap().iter().find(|w| w["id"] == ws).unwrap()["path"].as_str().unwrap())
}

pub fn option(d: &Daemon, run: &str, mode: &str, branch: Option<&str>) -> Value {
    let opts = d.call("comparison.options", json!({"run_id": run, "branch": branch}));
    opts["options"].as_array().unwrap().iter().find(|o| o["mode"] == mode).cloned().unwrap_or(Value::Null)
}

pub fn diff_paths(d: &Daemon, created: &Value, base: &str) -> Vec<(String, String)> {
    let ws = created["workspace"]["id"].as_str().unwrap();
    let diff = d.call("workspace.diff", json!({"workspace_id": ws, "base": base}));
    let mut v: Vec<(String, String)> = diff["changes"].as_array().unwrap().iter().map(|c| (c["status"].as_str().unwrap().to_string(), c["path"].as_str().unwrap().to_string())).collect();
    v.sort();
    v
}

pub fn pid_alive(pid: i64) -> bool {
    unsafe { libc_kill(pid as i32, 0) == 0 }
}

extern "C" {
    #[link_name = "kill"]
    fn libc_kill(pid: i32, sig: i32) -> i32;
}

pub fn signal(pid: i64, sig: i32) {
    unsafe {
        libc_kill(pid as i32, sig);
    }
}

/// Read the synthetic native launch capability through its real MCP config.
/// Agent/watcher configurations keep their existing environment token route.
pub fn native_capability_from_args(args: &[String], harness: &str) -> String {
    let command_args: Vec<String> = if harness == "claude" {
        let at = args.iter().position(|arg| arg == "--mcp-config").expect("actual MCP config");
        let config: Value = serde_json::from_slice(&std::fs::read(&args[at + 1]).unwrap()).unwrap();
        let server = &config["mcpServers"]["overseer"];
        if let Some(token) = server["env"]["OVERSEER_MCP_TOKEN"].as_str() { return token.to_string(); }
        server["args"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
    } else {
        let inline = args.iter().find_map(|arg| arg.strip_prefix("mcp_servers.overseer.args=")).expect("actual Codex MCP args");
        serde_json::from_str(inline).unwrap()
    };
    let at = command_args.iter().position(|arg| arg == "--capability-file").expect("immutable capability file");
    std::fs::read_to_string(&command_args[at + 1]).unwrap()
}

pub fn native_capability(d: &Daemon, run: &str) -> String {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    let dir: String = db.query_row("SELECT run_dir FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    let launch: Value = serde_json::from_slice(&std::fs::read(Path::new(&dir).join("launch.json")).unwrap()).unwrap();
    let args = launch["args"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect::<Vec<_>>();
    native_capability_from_args(&args, "claude")
}

pub fn launch_info(d: &Daemon, run: &str) -> (Value, PathBuf) {
    let dir = d.home.path().join("runs").join(run);
    let mut gens: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).collect();
    gens.sort();
    let last = gens.pop().unwrap();
    let shim: Value = loop {
        if let Ok(b) = std::fs::read(last.join("shim.json")) {
            break serde_json::from_slice(&b).unwrap();
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    (shim, last)
}

/// A fixture account for `profile`, written as Auto's own collector stores
/// one: an account identity (generation 1, fingerprint derived from
/// `account`) and one structured quota observation with a five-hour and a
/// weekly window, `used_percent` reported used in each. Returns the
/// `shared_booking` inputs a fixture caller cites, drawing `draw`
/// thousandths of a reported percentage point in each window. No provider is
/// asked and no allowance is spent; the daemon needs
/// OVERSEER_SHARED_BOOKING_FIXTURE_API=1 to accept the inputs.
pub fn fixture_account_booking(d: &Daemon, profile: &str, account: &str, used_percent: f64, draw: i64) -> Value {
    use sha2::{Digest, Sha256};
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(10)).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let fingerprint = format!("{:x}", Sha256::digest(account.as_bytes()));
    db.execute("INSERT INTO auto_account_identity(profile_id,fingerprint,generation,observed_ms)
        VALUES(?1,?2,1,?3) ON CONFLICT(profile_id) DO UPDATE SET fingerprint=excluded.fingerprint",
        rusqlite::params![profile, fingerprint, now]).unwrap();
    let window = |name: &str, minutes: i64| json!({"pool_id":profile,"bucket_id":name,"window":name,
        "model":null,"model_family":null,"plan_type":"fixture","used_percent":used_percent,
        "reset_ms":now + minutes * 60_000,"duration_mins":minutes,
        "observed_ms":now,"expires_ms":now + 600_000});
    let snapshot = json!({"ordinary_usage_allowed":true,"observed_ms":now,"expires_ms":now + 600_000,
        "windows":[window("five_hour", 300), window("weekly", 10_080)]});
    db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
        VALUES(?1,NULL,NULL,'quota_observed','fixture','exact','{}')", [now]).unwrap();
    let seq = db.last_insert_rowid();
    db.execute("INSERT INTO auto_quota_observations(event_seq,pool_id,source,observed_ms,snapshot)
        VALUES(?1,?2,'fixture/structured',?3,?4)",
        rusqlite::params![seq, profile, now, snapshot.to_string()]).unwrap();
    json!({"account_generation":1,"quota_event_seq":seq,"upper_draw_milli":[draw, draw]})
}
