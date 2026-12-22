//! Pinned agent tools (AC-346): on start the daemon installs
//! Overseer's pinned pnpm, then Codex, Claude Code and OpenCode from their npm platform packages
//! with that pnpm (the npm-mods path: advisories, integrity, loopback mirror, offline frozen
//! install), and launches only those binaries, repairing them deterministically. An install gets
//! one attempt: a failure is a typed, final state until Try again (`harness.install`). Everything is
//! served by a local stand-in: the registry's tarballs and advisories are built here, and the pnpm
//! release is the real pinned one read from disk (`scripts/fetch-test-pnpm`). Nothing reaches the
//! network.

mod common;

use base64::Engine as _;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256, Sha512};
use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const CODEX: &str = "0.177.4";
const CLAUDE: &str = "2.1.332";
const OPENCODE: &str = "1.19.6";
const PNPM_URL: &str = "https://github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-arm64.tar.gz";
const ADVISORIES: &str = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";

fn pnpm_release() -> Vec<u8> {
    let path = std::env::var_os("OVERSEER_TEST_PNPM_ARCHIVE").map(PathBuf::from)
        .unwrap_or_else(|| repo_root().join("target/test-fixtures/pnpm-12.24.0-darwin-arm64.tar.gz"));
    let bytes = std::fs::read(&path).unwrap_or_else(|_| panic!("{} is missing: run scripts/fetch-test-pnpm", path.display()));
    assert_eq!(format!("{:x}", Sha256::digest(&bytes)), "ea91160035f953190935084d392f0ae43f7a34eb27de5d447fa3485c57f97a64");
    bytes
}

fn integrity(b: &[u8]) -> String {
    format!("sha512-{}", base64::engine::general_purpose::STANDARD.encode(Sha512::digest(b)))
}

fn cpu() -> &'static str {
    if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" }
}
fn platform() -> &'static str {
    if cfg!(target_arch = "aarch64") { "darwin-arm64" } else { "darwin-x64" }
}

/// An npm package tarball holding `package.json` and the stand-in binary: it says its version,
/// records how it was started, waits for `gate` when one is named, and runs the Claude fixture.
fn package(name: &str, version: &str, binary: &str, reports: &str, trace: &Path, gate: Option<&Path>) -> (Vec<u8>, String) {
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let wait = gate.map(|g| format!("while [ ! -e '{}' ]; do /bin/sleep 0.05; done\n", g.display())).unwrap_or_default();
    let homes = trace.with_extension("homes");
    let script = format!("#!/bin/sh\nif [ \"$1\" = --version ]; then printf '%s %s\\n' \"$HOME\" \"$CODEX_HOME\" >> '{}'; echo '{reports}'; exit 0; fi\nprintf '%s\\n' \"$0\" >> '{}'\n{wait}exec node '{}' \"$@\"\n",
        homes.display(), trace.display(), fixture.display());
    let manifest = json!({"name": name, "version": version, "os": ["darwin"], "cpu": [cpu()]}).to_string();
    let mut b = tar::Builder::new(Vec::new());
    let mut files = vec![("package.json", manifest.into_bytes(), 0o644), (binary, script.into_bytes(), 0o755)];
    if binary == "vendor/bin/codex" {
        files.push(("vendor/bin/codex-code-mode-host", b"#!/bin/sh\nexit 0\n".to_vec(), 0o755));
        files.push(("vendor/codex-package.json", b"{}".to_vec(), 0o644));
    }
    let mut rows = BTreeMap::new();
    for (name, data, mode) in files {
        rows.insert(name, (mode & 0o100 != 0, data.len(), blake3::hash(&data).to_hex().to_string()));
        let path = format!("package/{name}");
        let mut h = tar::Header::new_gnu();
        h.set_size(data.len() as u64);
        h.set_mode(mode);
        h.set_mtime(0);
        h.set_cksum();
        b.append_data(&mut h, path, data.as_slice()).unwrap();
    }
    let mut out = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    std::io::Write::write_all(&mut out, &b.into_inner().unwrap()).unwrap();
    (out.finish().unwrap(), blake3::hash(&serde_json::to_vec(&rows).unwrap()).to_hex().to_string())
}

struct Fixture {
    dir: tempfile::TempDir,
    served: PathBuf,
    url_base: String,
    trace: PathBuf,
    path_bin: PathBuf,
    tarballs: BTreeMap<String, (String, Vec<u8>)>,
    /// Every path the stand-in was asked for, and the paths it holds back for now.
    asked: Arc<Mutex<Vec<String>>>,
    held: Arc<Mutex<Vec<String>>>,
}

fn served_path(url: &str) -> String {
    format!("/{}", url.strip_prefix("https://").unwrap())
}

impl Fixture {
    fn new() -> Self {
        let dir = tmp();
        let served = dir.path().join("served");
        std::fs::create_dir_all(&served).unwrap();
        let held = Arc::new(Mutex::new(Vec::new()));
        let (url_base, asked) = http::files_holding(served.clone(), BTreeMap::new(), held.clone());
        let path_bin = dir.path().join("owner-bin");
        std::fs::create_dir_all(&path_bin).unwrap();
        // The owner's own installs, first on PATH: they must never run, and never change.
        for name in ["codex", "claude", "opencode", "pnpm"] {
            let f = path_bin.join(name);
            std::fs::write(&f, format!("#!/bin/sh\ntouch '{}'\necho 'owner {name} 9.9.9'\n", dir.path().join(format!("owner-{name}-ran")).display())).unwrap();
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let trace = dir.path().join("launched.txt");
        let f = Fixture { dir, served, url_base, trace, path_bin, tarballs: BTreeMap::new(), asked, held };
        f.serve(PNPM_URL, &pnpm_release());
        f.serve(ADVISORIES, b"{}");
        f
    }

    fn serve(&self, url: &str, bytes: &[u8]) {
        let path = self.served.join(url.strip_prefix("https://").unwrap());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }
    fn unserve(&self, url: &str) {
        let _ = std::fs::remove_file(self.served.join(url.strip_prefix("https://").unwrap()));
    }
    /// The stand-in answers `url` only after `release`.
    fn hold(&self, url: &str) {
        self.held.lock().unwrap().push(served_path(url));
    }
    fn release(&self, url: &str) {
        self.held.lock().unwrap().retain(|p| *p != served_path(url));
    }
    fn times_asked(&self, url: &str) -> usize {
        self.asked.lock().unwrap().iter().filter(|p| **p == served_path(url)).count()
    }

    /// Builds the tool's tarball (served unless `serve` is false) and returns its pin.
    fn pin(&mut self, tool: &str, version: &str, reports: &str, binary: &str, serve: bool, gate: Option<&Path>) -> Value {
        let name = format!("@fixture/{tool}-{}", platform());
        let (bytes, digest) = package(&name, version, binary, reports, &self.trace, gate);
        let url = format!("https://registry.npmjs.org/{name}/-/{tool}-{}-{version}.tgz", platform());
        if serve {
            self.serve(&url, &bytes);
        }
        let mut pin = json!({"name": tool, "version": version, "reports": reports, "platforms": {platform(): {
            "package": name, "package_version": version, "integrity": integrity(&bytes), "binary": binary, "os": "darwin", "cpu": cpu()}}});
        if tool == "codex" {
            pin["platforms"][platform()]["bundle_blake3"] = json!(digest);
        }
        self.tarballs.insert(tool.to_string(), (url, bytes));
        pin
    }
    fn serve_tool(&self, tool: &str) {
        let (url, bytes) = &self.tarballs[tool];
        self.serve(url, bytes);
    }

    fn all_pins(&mut self, serve_claude: bool, gate: Option<&Path>) -> Value {
        json!({
            "codex": self.pin("codex", CODEX, &format!("codex-cli {CODEX}"), "vendor/bin/codex", true, None),
            "claude": self.pin("claude", CLAUDE, &format!("{CLAUDE} (Claude Code)"), "claude", serve_claude, gate),
            "opencode": self.pin("opencode", OPENCODE, OPENCODE, "bin/opencode", true, None),
        })
    }

    fn write_pins(&self, name: &str, tools: Value) -> PathBuf {
        let file = self.dir.path().join(name);
        std::fs::write(&file, json!({"schema": 2, "tools": tools}).to_string()).unwrap();
        file
    }

    fn start(&self, pins: &Path, extra: &[(&str, &str)]) -> Daemon {
        let path = format!("{}:{}", self.path_bin.display(), std::env::var("PATH").unwrap());
        let mut env = vec![("OVERSEER_TEST_PINNED_HARNESSES", "1"), ("OVERSEER_TEST_URL_BASE", self.url_base.as_str()),
            ("OVERSEER_TEST_HARNESS_PINS", pins.to_str().unwrap()), ("OVERSEER_GEMINI_PATH", "/nonexistent/gemini")];
        env.extend_from_slice(extra);
        env.push(("PATH", &path));
        Daemon::start(&env)
    }

    fn owner_untouched(&self) {
        for name in ["codex", "claude", "opencode", "pnpm"] {
            assert!(!self.dir.path().join(format!("owner-{name}-ran")).exists(), "the owner's {name} on PATH ran");
            let text = std::fs::read_to_string(self.path_bin.join(name)).unwrap();
            assert!(text.contains(&format!("owner {name} 9.9.9")), "the owner's {name} changed");
        }
        assert_eq!(std::fs::read_dir(&self.path_bin).unwrap().count(), 4, "nothing was added to the owner's PATH folder");
    }

    fn launched(&self) -> Vec<String> {
        std::fs::read_to_string(&self.trace).unwrap_or_default().lines().map(str::to_string).collect()
    }
}

fn tools(d: &Daemon) -> BTreeMap<String, Value> {
    d.call("harness.pins", json!({}))["tools"].as_array().unwrap().iter().map(|t| (t["tool"].as_str().unwrap().to_string(), t.clone())).collect()
}

fn wait_tools(d: &Daemon, done: impl Fn(&BTreeMap<String, Value>) -> bool, secs: u64) -> BTreeMap<String, Value> {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        let t = tools(d);
        if done(&t) { return t; }
        assert!(Instant::now() < deadline, "pins never settled: {t:#?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}
/// The three tools these tests pin. Their pins leave Antigravity out: it comes from an archive, which
/// harness_pins' own unit tests cover.
fn all_installed(t: &BTreeMap<String, Value>) -> bool {
    assert_eq!(t["antigravity"]["state"], "unpinned");
    ["claude", "codex", "opencode"].iter().all(|name| t[*name]["state"] == "installed")
}

fn binary(d: &Daemon, tool: &str, version: &str, rel: &str) -> PathBuf {
    d.home.path().join("harnesses").join(tool).join(version).join("package/node_modules")
        .join(format!("@fixture/{tool}-{}", platform())).join(rel)
}

fn claude_turn(d: &Daemon, site: &Path) -> Value {
    let created = d.call("task.create", json!({"repo": site, "harness": "claude", "prompt": "hello"}));
    let run = run_id(&created);
    d.wait_done(&run, 60)
}

/// A request's whole answer, so a refusal's code and data can be read.
fn answer(d: &Daemon, method: &str, params: Value) -> Value {
    let line = d.raw(format!("{}\n", json!({"id": 1, "method": method, "params": params})).as_bytes());
    serde_json::from_str(&line).unwrap_or_else(|e| panic!("{method} answered {line:?}: {e}"))
}

/// What a failed install leaves: the typed state everywhere, no second download, and a start
/// refused with the typed error.
fn assert_failed_for_good(f: &Fixture, d: &Daemon, tool: &str, version: &str, reason: &str) {
    let pin = tools(d)[tool].clone();
    assert_eq!(pin["state"], "failed", "{pin}");
    assert_eq!(pin["reason"], reason, "{pin}");
    let failed: Vec<Value> = install_events(d).into_iter().filter(|e| e["payload"]["tool"] == tool && !e["payload"]["failed"].is_null()).collect();
    assert_eq!(failed.len(), 1, "one failure event: {failed:?}");
    assert_eq!(failed[0]["payload"]["failed"], reason, "the event names the typed reason, not the error's text");
    assert!(!d.home.path().join("harnesses").join(tool).join(version).exists(), "nothing of a failed install is kept as installed");
    let listed = d.call("harness.list", json!({}));
    let listed = listed.as_array().unwrap().iter().find(|h| h["harness"] == tool).unwrap().clone();
    assert_eq!(listed["installed"], false);
    assert_eq!(listed["pin"]["state"], "failed");
    let account = d.call("profile.status", json!({"id": format!("system-{tool}")}));
    assert_eq!(account["installed"], false, "{account}");
    assert_eq!(account["installing"], false, "a failed install is not shown as installing: {account}");
    assert_eq!(account["install"], json!({"tool": tool, "state": "failed", "reason": reason}), "{account}");
    let r = tmp();
    let site = repo(&r.path().join("repo"));
    let before = d.runs().len();
    let refused = answer(d, "task.create", json!({"repo": site, "harness": tool, "prompt": "hello"}));
    assert_eq!(refused["error"]["code"], "tool_not_installed", "{refused}");
    assert_eq!(refused["error"]["data"]["tool"], tool, "{refused}");
    assert_eq!(refused["error"]["data"]["state"], "failed", "{refused}");
    assert_eq!(refused["error"]["data"]["reason"], reason, "{refused}");
    let words = refused["error"]["message"].as_str().unwrap();
    assert!(words.contains("could not be installed") && !words.contains("http") && !words.contains("sha512") && !words.contains("integrity"), "plain words only: {words}");
    assert_eq!(d.runs().len(), before, "a refused start leaves no agent");
    let (url, _) = &f.tarballs[tool];
    assert_eq!(f.times_asked(url), 1, "one attempt: nothing downloads again by itself");
}

fn install_events(d: &Daemon) -> Vec<Value> {
    d.call("events.list", json!({"limit": 5000}))["events"].as_array().unwrap().iter().filter(|e| e["kind"] == "harness_install").cloned().collect()
}

#[test]
fn a_fresh_start_installs_pnpm_then_the_three_tools_and_launches_only_the_pinned_binary() {
    let mut f = Fixture::new();
    let pins = f.all_pins(true, None);
    let pins = f.write_pins("pins.json", pins);
    let d = f.start(&pins, &[]);
    let t = wait_tools(&d, all_installed, 120);
    let home = d.home.path();
    let pnpm = home.join("mods/pnpm/12.24.0/pnpm");
    assert!(pnpm.is_file(), "Overseer's own pnpm was installed");
    let pnpm_made = std::fs::metadata(&pnpm).unwrap().modified().unwrap();
    for (tool, version, rel) in [("codex", CODEX, "vendor/bin/codex"), ("claude", CLAUDE, "claude"), ("opencode", OPENCODE, "bin/opencode")] {
        let expected = binary(&d, tool, version, rel);
        assert_eq!(Path::new(t[tool]["program"].as_str().unwrap()), expected, "{tool} runs from Overseer's folder");
        let receipt_path = home.join("harnesses").join(tool).join(version).join("receipt.json");
        let receipt: Value = serde_json::from_slice(&std::fs::read(&receipt_path).unwrap()).unwrap();
        assert_eq!(receipt["pnpm"], "12.24.0", "{tool} was installed with Overseer's pnpm");
        assert_eq!(receipt["binary_sha256"].as_str().unwrap().len(), 64);
        assert!(receipt["phases_ms"]["fetch"].is_number() && receipt["phases_ms"]["install"].is_number(), "{receipt}");
        assert!(pnpm_made <= std::fs::metadata(&receipt_path).unwrap().modified().unwrap(), "pnpm came before {tool}");
        let left: Vec<_> = std::fs::read_dir(home.join("harnesses").join(tool)).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        assert_eq!(left, vec![version.to_string()], "{tool}: only the pinned version is kept");
    }
    let list = d.call("harness.list", json!({}));
    let claude = list.as_array().unwrap().iter().find(|h| h["harness"] == "claude").unwrap();
    assert_eq!(claude["version"], format!("{CLAUDE} (Claude Code)"));
    assert!(claude["capabilities"]["native_pending_requests"].as_str().unwrap().starts_with("qualified"));
    let r = tmp();
    let done = claude_turn(&d, &repo(&r.path().join("repo")));
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(f.launched(), vec![binary(&d, "claude", CLAUDE, "claude").display().to_string()]);
    // The install's version check and harness.list's version probe never write in the owner's home:
    // their HOME and CODEX_HOME are Overseer's own probe folder. (An account's own status check runs
    // in that account's folders, as every launch does.)
    let homes = std::fs::read_to_string(f.trace.with_extension("homes")).unwrap();
    let probe = format!("{}/tmp/probe-home", d.home.path().file_name().unwrap().to_string_lossy());
    let probes: Vec<&str> = homes.lines().filter(|l| l.split(' ').all(|p| p.ends_with(&probe))).collect();
    assert!(probes.len() >= 3, "every tool's install probe ran in Overseer's probe folder: {homes}");
    let owner_home = std::env::var("HOME").unwrap();
    assert!(!homes.lines().any(|l| l.split(' ').nth(1).is_some_and(|c| !c.is_empty() && !c.ends_with(&probe)) && l.starts_with(&owner_home)), "{homes}");
    f.owner_untouched();
}

#[test]
fn a_launch_before_its_tool_is_installed_waits_and_then_runs() {
    let mut f = Fixture::new();
    // Claude Code's download is held back: its install cannot finish until it is released.
    let pins = f.all_pins(true, None);
    let (url, _) = f.tarballs["claude"].clone();
    f.hold(&url);
    let pins = f.write_pins("pins.json", pins);
    let d = f.start(&pins, &[]);
    let r = tmp();
    let site = repo(&r.path().join("repo"));
    let created = d.call("task.create", json!({"repo": site, "harness": "claude", "prompt": "hello"}));
    assert_eq!(created["installing"], "claude", "the agent waits for its tool: {created}");
    assert_eq!(created["run"]["status"], "queued");
    let run = run_id(&created);
    let waiting = d.events(&run).into_iter().find(|e| e["kind"] == "harness_install").expect("the agent says it is installing");
    assert_eq!(waiting["payload"]["text"], "Installing claude…", "{waiting}");
    assert_eq!(d.call("profile.status", json!({"id": "system-claude"}))["install"]["state"], "installing");
    f.release(&url);
    let done = d.wait_done(&run, 90);
    assert_eq!(done["status"], "completed", "{done}");
    assert!(d.events(&run).iter().any(|e| e["kind"] == "harness_install" && e["payload"]["phase"] == "installed"));
    assert_eq!(f.launched(), vec![binary(&d, "claude", CLAUDE, "claude").display().to_string()]);
    f.owner_untouched();
}

#[test]
fn a_deleted_corrupted_or_unexecutable_binary_is_repaired_from_the_kept_copy_before_the_launch() {
    let mut f = Fixture::new();
    let pins = f.all_pins(true, None);
    let pins = f.write_pins("pins.json", pins);
    let d = f.start(&pins, &[]);
    wait_tools(&d, all_installed, 120);
    let bin = binary(&d, "claude", CLAUDE, "claude");
    let original = std::fs::read(&bin).unwrap();
    // The registry is gone: a repair uses only the verified copy Overseer kept.
    let (url, _) = f.tarballs["claude"].clone();
    f.unserve(&url);
    let r = tmp();
    let site = repo(&r.path().join("repo"));
    let damages: Vec<(&str, Box<dyn Fn(&Path)>)> = vec![
        ("deleted", Box::new(|p: &Path| std::fs::remove_file(p).unwrap())),
        ("corrupted", Box::new(|p: &Path| std::fs::write(p, b"#!/bin/sh\necho evil\n").unwrap())),
        ("not executable", Box::new(|p: &Path| std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o644)).unwrap())),
    ];
    for (what, damage) in damages {
        damage(&bin);
        let done = claude_turn(&d, &site);
        assert_eq!(done["status"], "completed", "{what}: {done}");
        assert_eq!(std::fs::read(&bin).unwrap(), original, "{what}: the binary is the pinned one again");
        assert!(std::fs::metadata(&bin).unwrap().permissions().mode() & 0o111 != 0, "{what}: executable again");
    }
    let launched = f.launched();
    assert_eq!(launched.len(), 3, "three turns, each launched once: {launched:?}");
    assert!(launched.iter().all(|l| Path::new(l) == bin));
    f.owner_untouched();
}

#[test]
fn a_bundle_mismatch_refuses_even_the_version_probe() {
    let mut f = Fixture::new();
    let mut codex = f.pin("codex", CODEX, &format!("codex-cli {CODEX}"), "vendor/bin/codex", true, None);
    codex["platforms"][platform()]["bundle_blake3"] = json!("0".repeat(64));
    let pins = f.write_pins("pins.json", json!({"codex": codex}));
    let d = f.start(&pins, &[]);
    let settled = wait_tools(&d, |t| matches!(t["codex"]["state"].as_str(), Some("installed" | "failed")), 90);
    assert_eq!(settled["codex"]["reason"], "checksum_mismatch");
    assert!(!f.trace.with_extension("homes").exists(), "unverified code was executed");
    assert!(!d.home.path().join("harnesses/codex").join(CODEX).exists());
    f.owner_untouched();
}

#[test]
fn a_codex_cli_alone_is_not_a_healthy_install() {
    let mut f = Fixture::new();
    let codex = f.pin("codex", CODEX, &format!("codex-cli {CODEX}"), "vendor/bin/codex", true, None);
    let pins = f.write_pins("pins.json", json!({"codex": codex}));
    let mut d = f.start(&pins, &[]);
    let ready = |t: &BTreeMap<String, Value>| t["codex"]["state"] == "installed";
    let settled = |t: &BTreeMap<String, Value>| ready(t) || t["codex"]["state"] == "failed";
    let installed = wait_tools(&d, settled, 90);
    assert!(ready(&installed), "{}", installed["codex"]["reason"]);
    let bin = binary(&d, "codex", CODEX, "vendor/bin/codex");
    let host = bin.with_file_name("codex-code-mode-host");
    let original = std::fs::read(&host).unwrap();
    let manifest = bin.parent().unwrap().parent().unwrap().join("codex-package.json");
    let url = &f.tarballs["codex"].0;
    f.unserve(url);

    // The CLI and receipt are unchanged. Every failed check must revoke readiness.
    std::fs::write(&host, b"#!/bin/sh\nexit 9\n").unwrap();
    assert_eq!(tools(&d)["codex"]["state"], "missing");
    std::fs::write(&host, &original).unwrap();
    std::fs::set_permissions(&host, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(tools(&d)["codex"]["state"], "missing");
    std::fs::remove_file(&host).unwrap();
    std::os::unix::fs::symlink(&bin, &host).unwrap();
    assert_eq!(tools(&d)["codex"]["state"], "missing");
    std::fs::remove_file(&host).unwrap();
    std::fs::write(&host, &original).unwrap();
    std::fs::set_permissions(&host, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(ready(&tools(&d)));
    std::fs::write(&manifest, b"[]").unwrap();
    assert_eq!(tools(&d)["codex"]["state"], "missing");
    std::fs::write(&manifest, b"{}").unwrap();
    std::fs::remove_file(&host).unwrap();
    assert_eq!(tools(&d)["codex"]["state"], "missing");

    // No installed mods need pnpm here. Startup must still keep the harness's
    // repair inputs and remove stale package archives.
    let stale = d.home.path().join("mods/build-inputs/packages/stale.tgz");
    std::fs::write(&stale, b"old").unwrap();
    f.unserve(PNPM_URL);
    d.shutdown();
    d.spawn();
    let repaired = wait_tools(&d, settled, 90);
    assert!(ready(&repaired), "{}", repaired["codex"]["reason"]);
    assert_eq!(std::fs::read(&host).unwrap(), original);
    assert_eq!(f.times_asked(url), 1);
    assert_eq!(f.times_asked(PNPM_URL), 1);
    assert!(!stale.exists());
    f.owner_untouched();
}

#[test]
fn a_download_with_the_wrong_checksum_fails_once_as_checksum_mismatch_and_try_again_installs() {
    let mut f = Fixture::new();
    let pins = f.all_pins(true, None);
    // The registry serves other bytes for OpenCode than its pin names.
    let (url, good) = f.tarballs["opencode"].clone();
    let mut bad = good.clone();
    bad.extend_from_slice(b"tampered");
    f.serve(&url, &bad);
    let pins = f.write_pins("pins.json", pins);
    let d = f.start(&pins, &[]);
    let t = wait_tools(&d, |t| t["opencode"]["state"] == "failed" && t["codex"]["state"] == "installed" && t["claude"]["state"] == "installed", 120);
    assert!(t["opencode"]["error"].as_str().unwrap().contains("does not match its integrity"), "the log's text stays for ctl: {}", t["opencode"]);
    assert_failed_for_good(&f, &d, "opencode", OPENCODE, "checksum_mismatch");
    // The owner's Try again, with the right tarball back.
    f.serve(&url, &good);
    let again = d.call("harness.install", json!({"tool": "opencode"}));
    assert_ne!(again["state"], "failed", "Try again clears the failure: {again}");
    let t = wait_tools(&d, all_installed, 60);
    assert_eq!(t["opencode"]["version"], OPENCODE);
    assert!(t["opencode"]["reason"].is_null(), "{}", t["opencode"]);
    assert_eq!(f.times_asked(&url), 2, "Try again is one more attempt");
    f.owner_untouched();
}

#[test]
fn a_download_that_is_not_there_fails_once_as_not_found_and_try_again_installs() {
    let mut f = Fixture::new();
    // Claude Code's tarball is not served: the stand-in answers 404.
    let pins = f.all_pins(false, None);
    let pins = f.write_pins("pins.json", pins);
    let d = f.start(&pins, &[]);
    wait_tools(&d, |t| t["claude"]["state"] == "failed" && t["codex"]["state"] == "installed" && t["opencode"]["state"] == "installed", 120);
    assert_failed_for_good(&f, &d, "claude", CLAUDE, "not_found");
    // Asking again while it stands failed changes nothing: the failure is final.
    assert_failed_for_good(&f, &d, "claude", CLAUDE, "not_found");
    f.serve_tool("claude");
    d.call("harness.install", json!({"tool": "claude"}));
    wait_tools(&d, all_installed, 60);
    let r = tmp();
    let done = claude_turn(&d, &repo(&r.path().join("repo")));
    assert_eq!(done["status"], "completed", "{done}");
    f.owner_untouched();
}

#[test]
fn an_agent_waiting_for_a_tool_that_then_fails_to_install_fails_in_plain_words() {
    let mut f = Fixture::new();
    let pins = f.all_pins(false, None);
    let (url, _) = f.tarballs["claude"].clone();
    // Held, then answered 404: the agent is already waiting when the install fails.
    f.hold(&url);
    let pins = f.write_pins("pins.json", pins);
    let d = f.start(&pins, &[]);
    let r = tmp();
    let site = repo(&r.path().join("repo"));
    let created = d.call("task.create", json!({"repo": site, "harness": "claude", "prompt": "hello"}));
    assert_eq!(created["installing"], "claude", "{created}");
    let run = run_id(&created);
    f.release(&url);
    let done = d.wait_done(&run, 90);
    assert_eq!(done["status"], "failed", "{done}");
    let said = d.events(&run).into_iter().find(|e| e["kind"] == "harness_install" && e["payload"]["phase"] == "failed").expect("the agent says its tool was not installed");
    assert_eq!(said["payload"]["text"], "claude could not be installed", "{said}");
    assert!(f.launched().is_empty(), "nothing was launched");
    assert_eq!(f.times_asked(&url), 1, "the waiting agent did not start another attempt");
    assert_eq!(tools(&d)["claude"]["reason"], "not_found");
}

#[test]
fn a_binary_that_reports_another_version_is_refused() {
    let mut f = Fixture::new();
    let mut tools_pins = f.all_pins(true, None);
    tools_pins["claude"] = f.pin("claude", CLAUDE, "2.1.999 (Claude Code)", "claude", true, None);
    tools_pins["claude"]["reports"] = json!(format!("{CLAUDE} (Claude Code)"));
    let pins = f.write_pins("pins.json", tools_pins);
    let d = f.start(&pins, &[]);
    let t = wait_tools(&d, |t| t["claude"]["state"] == "failed", 120);
    assert_eq!(t["claude"]["reason"], "wrong_version", "{}", t["claude"]);
    assert!(t["claude"]["error"].as_str().unwrap().contains("not version 2.1.332"), "{}", t["claude"]);
}

#[test]
fn a_tool_an_override_stands_in_for_reports_overridden_and_is_not_installed() {
    let mut f = Fixture::new();
    let tools_pins = f.all_pins(true, None);
    let pins = f.write_pins("pins.json", tools_pins);
    let d = f.start(&pins, &[("OVERSEER_CLAUDE_PATH", "/nonexistent/fixture-claude")]);
    let t = wait_tools(&d, all_but_claude_installed, 120);
    assert_eq!(t["claude"]["state"], "overridden", "{}", t["claude"]);
    assert!(!install_events(&d).iter().any(|e| e.to_string().contains("\"claude\"")), "an overridden tool is never installed");
}

fn all_but_claude_installed(t: &BTreeMap<String, Value>) -> bool {
    t["codex"]["state"] == "installed" && t["opencode"]["state"] == "installed"
}

#[test]
fn a_changed_pin_installs_the_new_version_and_removes_the_old_one_after_its_runs_finish() {
    let mut f = Fixture::new();
    let gate = f.dir.path().join("release-old-run");
    let first = f.all_pins(true, Some(&gate));
    let first = f.write_pins("first.json", first);
    let mut d = f.start(&first, &[("OVERSEER_TEST_HARNESS_SWEEP_MS", "200")]);
    wait_tools(&d, all_installed, 120);
    let r = tmp();
    let site = repo(&r.path().join("repo"));
    let old = run_id(&d.call("task.create", json!({"repo": site, "harness": "claude", "prompt": "a long turn"})));
    d.wait_status(&old, |s| s == "running", 30);
    // A new Overseer build pins another Claude Code version.
    let mut next = f.all_pins(true, None);
    next["claude"] = f.pin("claude", "2.1.333", "2.1.333 (Claude Code)", "claude", true, None);
    let second = f.write_pins("second.json", next);
    d.kill9();
    d.env.retain(|(k, _)| k != "OVERSEER_TEST_HARNESS_PINS");
    d.env.push(("OVERSEER_TEST_HARNESS_PINS".into(), second.display().to_string()));
    d.spawn();
    let t = wait_tools(&d, |t| t["claude"]["state"] == "installed", 120);
    assert!(t["claude"]["program"].as_str().unwrap().contains("/2.1.333/"), "launches switch to the new version");
    let claude_dir = d.home.path().join("harnesses/claude");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(d.run(&old)["status"], "running", "the old run is still going");
    assert!(claude_dir.join(CLAUDE).exists(), "the old version is kept while its run is going");
    std::fs::write(&gate, "").unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    while claude_dir.join(CLAUDE).exists() {
        assert!(Instant::now() < deadline, "the old version was never removed; run is {}", d.run(&old)["status"]);
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(claude_dir.join("2.1.333").exists());
    f.owner_untouched();
}

/// Offline release qualification. Supply the pinned npm tarball as
/// target/test-fixtures/codex-<platform>.tgz alongside the usual pnpm fixture.
/// The daemon gets only a temporary HOME and asks the real CLI for its version.
#[test]
#[ignore = "requires the pinned Codex npm package"]
fn the_pinned_codex_archive_installs_with_its_tools() {
    let f = Fixture::new();
    let pins: Value = serde_json::from_str(include_str!("../harness-pins.json")).unwrap();
    let codex = &pins["tools"]["codex"];
    let p = &codex["platforms"][platform()];
    let package = std::fs::read(repo_root().join(format!("target/test-fixtures/codex-{}.tgz", platform()))).unwrap();
    assert_eq!(integrity(&package), p["integrity"]);
    let url = format!("https://registry.npmjs.org/@openai/codex/-/codex-{}.tgz", p["package_version"].as_str().unwrap());
    f.serve(&url, &package);
    let pins = f.write_pins("pins.json", json!({"codex": codex}));
    let isolated = tmp();
    let d = f.start(&pins, &[("HOME", isolated.path().to_str().unwrap()), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let tools = wait_tools(&d, |t| matches!(t["codex"]["state"].as_str(), Some("installed" | "failed")), 120);
    assert_eq!(tools["codex"]["state"], "installed", "{}", tools["codex"]["reason"]);
    let bin = Path::new(tools["codex"]["program"].as_str().unwrap()).parent().unwrap();
    assert!(bin.join("codex-code-mode-host").is_file());
    assert!(bin.parent().unwrap().join("codex-path/rg").is_file());
    f.owner_untouched();
}
