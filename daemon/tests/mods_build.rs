//! The build of a recipe (docs/rfcs/mods-recipes.md, R7): `[build] kind = "pnpm"` with a pinned
//! runtime archive, the package pinned by name, version and integrity, a pnpm lockfile and its
//! recorded audit. Everything is served by a local stand-in: the "Node release" is this machine's
//! own Node packed into an archive here, the package and its two dependencies are built here, and
//! Overseer's pinned pnpm release is the real one, read from disk (`scripts/fetch-test-pnpm`).
//! Nothing reaches the network.
mod common;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256, Sha512};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, sync::OnceLock, time::{Duration, Instant}};

fn sha(b: &[u8]) -> String { format!("{:x}", Sha256::digest(b)) }
fn integrity(b: &[u8]) -> String {
    use base64::Engine;
    format!("sha512-{}", base64::engine::general_purpose::STANDARD.encode(Sha512::digest(b)))
}
fn gz(entries: &[(&str, &[u8], u32)], links: &[(&str, &str)]) -> Vec<u8> {
    let mut b = tar::Builder::new(Vec::new());
    for (name, data, mode) in entries {
        let mut h = tar::Header::new_gnu();
        h.set_size(data.len() as u64);
        h.set_mode(*mode);
        h.set_mtime(0);
        h.set_cksum();
        b.append_data(&mut h, name, *data).unwrap();
    }
    for (name, target) in links {
        let mut h = tar::Header::new_gnu();
        h.set_entry_type(tar::EntryType::Symlink);
        h.set_size(0);
        h.set_mode(0o777);
        b.append_link(&mut h, name, target).unwrap();
    }
    let mut out = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    std::io::Write::write_all(&mut out, &b.into_inner().unwrap()).unwrap();
    out.finish().unwrap()
}

/// Overseer's pinned pnpm release (12.24.0 for this Mac), the real archive: from
/// `OVERSEER_TEST_PNPM_ARCHIVE`, or where `scripts/fetch-test-pnpm` puts it.
const PNPM_URL: &str = "https://github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-arm64.tar.gz";
fn pnpm_release() -> &'static Vec<u8> {
    static RELEASE: OnceLock<Vec<u8>> = OnceLock::new();
    RELEASE.get_or_init(|| {
        let path = std::env::var_os("OVERSEER_TEST_PNPM_ARCHIVE").map(PathBuf::from)
            .unwrap_or_else(|| repo_root().join("target/test-fixtures/pnpm-12.24.0-darwin-arm64.tar.gz"));
        let bytes = fs::read(&path).unwrap_or_else(|_| panic!("{} is missing: run scripts/fetch-test-pnpm", path.display()));
        assert_eq!(sha(&bytes), "ea91160035f953190935084d392f0ae43f7a34eb27de5d447fa3485c57f97a64", "{} is not pnpm 12.24.0", path.display());
        bytes
    })
}

/// A Node "release" built from the Node on this machine: `node-fixture/bin/node`, its headers
/// when it has them, and a `bin/npm` link (links are left out by the build).
fn node_release() -> &'static Vec<u8> {
    static RELEASE: OnceLock<Vec<u8>> = OnceLock::new();
    RELEASE.get_or_init(|| {
        let path = std::env::var_os("PATH").unwrap();
        let node = std::env::split_paths(&path).map(|d| d.join("node")).find(|p| p.is_file()).expect("node on PATH");
        let root = fs::canonicalize(node).unwrap().parent().unwrap().parent().unwrap().to_path_buf();
        let files: Vec<(String, Vec<u8>, u32)> = vec![("node-fixture/bin/node".into(), fs::read(root.join("bin/node")).unwrap(), 0o755)];
        let entries: Vec<(&str, &[u8], u32)> = files.iter().map(|(n, d, m)| (n.as_str(), d.as_slice(), *m)).collect();
        gz(&entries, &[("node-fixture/bin/npm", "../lib/node_modules/npm/bin/npm-cli.js")])
    })
}

/// One npm package tarball (`package/...`).
fn package(files: &[(&str, &str)]) -> Vec<u8> {
    let owned: Vec<(String, &[u8], u32)> = files.iter().map(|(n, d)| (format!("package/{n}"), d.as_bytes(), 0o644)).collect();
    let entries: Vec<(&str, &[u8], u32)> = owned.iter().map(|(n, d, m)| (n.as_str(), *d, *m)).collect();
    gz(&entries, &[])
}

/// The turn program: `build` is the installed package's own folder; its dependencies are hoisted
/// beside it.
const CONTEXT: &str = r#"import fs from 'node:fs';
import path from 'node:path';
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const [build, workspace] = process.argv.slice(2);
const own = JSON.parse(fs.readFileSync(path.join(build, 'package.json'), 'utf8')).name;
const dep = fs.readFileSync(path.join(build, '../dep-a/index.js'), 'utf8').trim();
const built = fs.readFileSync(path.join(build, '../dep-b/built.txt'), 'utf8').trim();
const files = fs.readdirSync(workspace).filter((f) => !f.startsWith('.')).sort();
process.stdout.write(JSON.stringify({
  text: `FIXTURE-BUILD-CONTEXT ${own} ${dep} ${built} files=${files.join(',')} message=${input.message}`,
  sources: [{ kind: 'file', title: files[0], pointer: files[0] }],
}));
"#;

const ADVISORIES: &str = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";

/// The stand-in "internet" for one recipe: the registry, nodejs.org and GitHub's release of pnpm,
/// served from `dir`.
struct Fixture { served: PathBuf, url_base: String, asked: std::sync::Arc<std::sync::Mutex<Vec<String>>> }
impl Fixture {
    fn new(dir: &Path) -> Fixture {
        let served = dir.join("served");
        fs::create_dir_all(&served).unwrap();
        let (url_base, asked) = http::files(served.clone(), BTreeMap::new());
        let f = Fixture { served, url_base, asked };
        f.serve(PNPM_URL, pnpm_release());
        f.advisories(&json!({}));
        f
    }
    fn serve(&self, url: &str, bytes: &[u8]) {
        let path = self.served.join(url.strip_prefix("https://").unwrap());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }
    /// What the registry answers for the advisories of the locked set.
    fn advisories(&self, answer: &Value) {
        self.serve(ADVISORIES, answer.to_string().as_bytes());
    }
    /// A recipe folder whose `dep-b` install script is `install_js`. `scripts` lists who may run;
    /// `tamper` names a download served with other bytes; `audit` is the recorded audit's
    /// (high, critical) counts.
    fn recipe(&self, dir: &Path, install_js: &str, scripts: &str, tamper: &str, audit: (u64, u64)) -> PathBuf {
        let reg = "https://registry.npmjs.org";
        let dep_a = package(&[("package.json", r#"{"name":"dep-a","version":"1.0.0"}"#), ("index.js", "DEP-A-OK\n")]);
        let dep_b = package(&[("package.json", r#"{"name":"dep-b","version":"1.0.0","scripts":{"install":"node install.js"}}"#), ("install.js", install_js)]);
        let manifest = r#"{"name":"fixture-app","version":"1.0.0","dependencies":{"dep-a":"1.0.0","dep-b":"1.0.0"}}"#;
        let app = package(&[("package.json", manifest), ("index.js", "export default 1;\n")]);
        let node = node_release();
        let node_url = "https://nodejs.org/dist/v0.0.0-fixture/node-fixture-darwin-arm64.tar.gz";
        // What the stand-ins serve, with a tampered file where asked.
        let tampered = |what: &str, bytes: &[u8]| -> Vec<u8> { if tamper == what { let mut b = bytes.to_vec(); b.extend_from_slice(b"tamper"); b } else { bytes.to_vec() } };
        self.serve(&format!("{reg}/dep-a/-/dep-a-1.0.0.tgz"), &tampered("dep", &dep_a));
        self.serve(&format!("{reg}/dep-b/-/dep-b-1.0.0.tgz"), &dep_b);
        self.serve(&format!("{reg}/fixture-app/-/fixture-app-1.0.0.tgz"), &tampered("package", &app));
        self.serve(node_url, &tampered("runtime", node));
        let lock = format!("lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n      fixture-app:\n        specifier: 1.0.0\n        version: 1.0.0\n\npackages:\n\n  dep-a@1.0.0:\n    resolution: {{integrity: {}}}\n\n  dep-b@1.0.0:\n    resolution: {{integrity: {}}}\n\n  fixture-app@1.0.0:\n    resolution: {{integrity: {}}}\n\nsnapshots:\n\n  dep-a@1.0.0: {{}}\n\n  dep-b@1.0.0: {{}}\n\n  fixture-app@1.0.0:\n    dependencies:\n      dep-a: 1.0.0\n      dep-b: 1.0.0\n",
            integrity(&dep_a), integrity(&dep_b), integrity(&app));
        let recorded = json!({"lock_sha256": sha(lock.as_bytes()), "pnpm": "12.24.0", "audited": "fixture",
            "report": {"advisories": {}, "metadata": {"vulnerabilities": {"info": 0, "low": 0, "moderate": 0, "high": audit.0, "critical": audit.1},
                "dependencies": 3, "devDependencies": 0, "optionalDependencies": 0, "totalDependencies": 3}}});
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("pnpm-lock.yaml"), &lock).unwrap();
        fs::write(dir.join("pnpm-audit.json"), serde_json::to_string_pretty(&recorded).unwrap()).unwrap();
        fs::write(dir.join("context.mjs"), CONTEXT).unwrap();
        fs::write(dir.join("mod.toml"), format!(r#"schema_version = 3
id = "fixture-build"
name = "Fixture build"
version = "1"
summary = "A fixture recipe with a build."

[sources.node]
url = "{node_url}"
sha256 = "{}"
unpack = "tar.gz"

[build]
kind = "pnpm"
node = "node"
package = {{ name = "fixture-app", version = "1.0.0", integrity = "{}" }}
lock = {{ source = "self", file = "pnpm-lock.yaml" }}
audit = {{ source = "self", file = "pnpm-audit.json" }}
scripts = [{scripts}]

[permissions]
workspace = "snapshot"

[[hooks.turn]]
action = "run"
interpreter = {{ source = "node", file = "bin/node" }}
file = "context.mjs"
args = ["${{build}}", "${{workspace}}"]
output = "text"
timeout_ms = 90000
"#, sha(node), integrity(&app))).unwrap();
        dir.to_path_buf()
    }
}

fn daemon(t: &Path, f: &Fixture, extra: &[(&str, &str)]) -> (Daemon, PathBuf) {
    let capture = t.join("claude.jsonl");
    let harness = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let mut env = vec![("OVERSEER_TEST_AUTO_DISABLED".to_string(), "1".to_string()), ("OVERSEER_TEST_URL_BASE".into(), f.url_base.clone()),
        ("OVERSEER_CLAUDE_PATH".into(), harness.display().to_string()), ("MODS_CAPTURE_FILE".into(), capture.display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH".into(), "MODS_CAPTURE_FILE".into()), ("OVERSEER_TEST_SYSTEM_HOME".into(), t.join("sys").display().to_string())];
    env.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    (Daemon::start(&env), capture)
}
fn preview(d: &Daemon, folder: &Path) -> Result<Value, String> {
    d.try_call("mods.preview", json!({"source": folder, "operation": "install"}))
}
fn install(d: &Daemon, folder: &Path) -> Result<Value, String> {
    let p = preview(d, folder)?;
    d.try_call("mods.install", json!({"preview_id": p["id"], "fingerprint": p["fingerprint"], "confirm": true})).map(|r| r["version"].clone())
}
fn builds(d: &Daemon) -> Vec<String> {
    fs::read_dir(d.home.path().join("mods/builds")).map(|r| r.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}
fn receipt(d: &Daemon, fingerprint: &str) -> Value {
    serde_json::from_slice(&fs::read(d.home.path().join("mods/builds").join(fingerprint).join("build.json")).unwrap()).unwrap()
}
fn installed(d: &Daemon) -> Vec<Value> {
    d.call("mods.list", json!({}))["installed"].as_array().unwrap().clone()
}
const BUILT: &str = "require('fs').writeFileSync('built.txt', 'DEP-B-BUILT\\n');\n";

#[test]
fn a_recipe_builds_offline_reproducibly_and_its_turn_program_reaches_the_launch() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let folder = f.recipe(&t.path().join("recipe"), BUILT, "\"dep-b\"", "", (0, 0));
    let (d, capture) = daemon(t.path(), &f, &[]);
    assert!(!d.home.path().join("mods/pnpm").exists(), "Overseer installs no pnpm before a build needs it");
    let p = preview(&d, &folder).unwrap();
    assert_eq!(p["version"]["tier"], "programs");
    let grant = &p["permissions"][0];
    assert_eq!(grant["build"]["scripts"], json!(["dep-b"]), "{grant}");
    assert_eq!(grant["build"]["pnpm"], "12.24.0", "{grant}");
    assert_eq!(grant["build"]["package"]["name"], "fixture-app", "{grant}");
    assert!(grant["workspace"].is_string(), "{grant}");
    let v = d.call("mods.install", json!({"preview_id": p["id"], "fingerprint": p["fingerprint"], "confirm": true}))["version"].clone();
    let fp = v["fingerprint"].as_str().unwrap().to_string();
    assert_eq!(builds(&d), vec![fp.clone()], "one build, no staging left behind");
    let r = receipt(&d, &fp);
    assert_eq!(r["downloads"], 3);
    assert_eq!(r["kind"], "pnpm");
    assert_eq!(r["pnpm"], "12.24.0");
    assert_eq!(r["package"], "fixture-app@1.0.0");
    assert_eq!(r["scripts"], json!(["dep-b"]));
    assert_eq!(r["advisories"]["packages"], 3, "{r}");
    assert!(r["links_removed"].as_u64().unwrap() >= 1, "{r}");
    assert!(r["duration_ms"].as_u64().unwrap() > 0, "{r}");
    // The mod list shows the build and how long it took.
    let listed = installed(&d).into_iter().find(|i| i["id"] == "fixture-build").unwrap();
    assert_eq!(listed["build"]["duration_ms"], r["duration_ms"], "{listed}");
    assert_eq!(listed["build"]["pnpm"], "12.24.0", "{listed}");
    let build = d.home.path().join("mods/builds").join(&fp);
    assert_eq!(fs::read_to_string(build.join("package/node_modules/dep-b/built.txt")).unwrap(), "DEP-B-BUILT\n");
    assert!(build.join("package/node_modules/fixture-app/package.json").is_file());
    assert!(build.join("runtime/bin/node").is_file() && !build.join("runtime/bin/npm").exists());
    assert!(!build.join("scratch").exists(), "the build's scratch (tarballs, pnpm's own folders) is gone");
    assert!(build.join("stats.json").is_file(), "the full check on install recorded the files' metadata for the per-turn check");
    // Overseer's own pnpm, store and cache, in its data folder.
    let pnpm = d.home.path().join("mods/pnpm");
    assert!(pnpm.join("12.24.0/pnpm").is_file() && pnpm.join("store").is_dir() && pnpm.join("cache").is_dir());
    // Only the declared downloads were asked for, once each, and the registry's advisories.
    let asked = f.asked.lock().unwrap().clone();
    assert!(asked.iter().all(|p| p.starts_with("/registry.npmjs.org/") || p.starts_with("/nodejs.org/") || p.starts_with("/github.com/pnpm/pnpm/releases/download/v12.24.0/")), "{asked:?}");
    assert_eq!(asked.iter().filter(|p| p.ends_with("/advisories/bulk")).count(), 1, "{asked:?}");
    assert_eq!(asked.iter().filter(|p| p.starts_with("/github.com/")).count(), 1, "{asked:?}");

    // Reproducible: another Overseer building the same recipe gets the same output, file by file.
    let t2 = tmp();
    let (d2, _) = daemon(t2.path(), &f, &[]);
    let v2 = install(&d2, &folder).unwrap();
    assert_eq!(v2["fingerprint"], v["fingerprint"]);
    assert_eq!(receipt(&d2, &fp)["tree_blake3"], r["tree_blake3"]);
    assert_eq!(receipt(&d2, &fp)["entries"], r["entries"]);

    // The turn program: run in the sandbox with the build and the workspace snapshot, its text
    // joins the turn inside the mod's wrapper.
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"], "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let r = repo(&t.path().join("work"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Where is routing?", "workspace_mode": "worktree"})));
    d.wait_done(&run, 60);
    let deadline = Instant::now() + Duration::from_secs(20);
    let argv = loop {
        let rows: Vec<Value> = fs::read_to_string(&capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if let Some(row) = rows.first() { break row["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join("\n"); }
        assert!(Instant::now() < deadline, "no launch captured: {}", d.run(&run));
        std::thread::sleep(Duration::from_millis(25));
    };
    assert!(argv.contains("[Optional Overseer Mod: Fixture build context]\nFIXTURE-BUILD-CONTEXT fixture-app DEP-A-OK DEP-B-BUILT files=a.txt,b.txt message=Where is routing?\n[End Fixture build context]"), "{argv}");
    let left = fs::read_dir(d.home.path().join("mods/runtime-operations")).map(|r| r.count()).unwrap_or(0);
    assert_eq!(left, 0, "the turn's private snapshot and scratch are gone");
    // Changing the build afterwards is caught: the next turn's program sits out.
    fs::write(build.join("package/node_modules/dep-a/index.js"), "CHANGED\n").unwrap();
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Again", "workspace_mode": "worktree"})));
    d.wait_done(&run, 60);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = fs::read_to_string(&capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() > 1 {
            let argv = rows[1]["argv"].to_string();
            assert!(!argv.contains("FIXTURE-BUILD-CONTEXT") && !argv.contains("CHANGED"), "{argv}");
            break;
        }
        assert!(Instant::now() < deadline, "no second launch captured");
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn a_tampered_runtime_is_refused_before_anything_is_built() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let (d, _) = daemon(t.path(), &f, &[]);
    let folder = f.recipe(&t.path().join("runtime"), BUILT, "\"dep-b\"", "runtime", (0, 0));
    let e = preview(&d, &folder).unwrap_err();
    assert!(e.contains("does not have the pinned SHA-256"), "{e}");
    assert!(builds(&d).is_empty());
}

/// The security gate: a recorded audit or the registry's advisories for the exact locked set
/// that report a high or critical advisory refuse the build; low and moderate ones do not.
#[test]
fn a_high_or_critical_advisory_refuses_the_build() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let (d, _) = daemon(t.path(), &f, &[]);
    for (name, audit, answer, expected) in [
        ("recorded-high", (1, 0), json!({}), "the recorded audit reports 1 high and 0 critical advisories"),
        ("recorded-critical", (0, 1), json!({}), "the recorded audit reports 0 high and 1 critical advisories"),
        ("registry-high", (0, 0), json!({"dep-a": [{"id": 1, "url": "https://github.com/advisories/GHSA-fixt-ure0-0001", "severity": "high", "vulnerable_versions": "<2.0.0"}]}),
            "the registry reports advisories for the locked packages: dep-a (high, https://github.com/advisories/GHSA-fixt-ure0-0001)"),
        ("registry-critical", (0, 0), json!({"fixture-app": [{"id": 2, "url": "https://github.com/advisories/GHSA-fixt-ure0-0002", "severity": "critical"}]}),
            "fixture-app (critical"),
    ] {
        f.advisories(&answer);
        let folder = f.recipe(&t.path().join(name), BUILT, "\"dep-b\"", "", audit);
        let e = install(&d, &folder).unwrap_err();
        assert!(e.contains(expected), "{name}: {e}");
        assert!(builds(&d).is_empty(), "{name}");
        assert!(installed(&d).iter().all(|v| v["id"] != "fixture-build"), "{name}");
    }
    assert!(!f.asked.lock().unwrap().iter().any(|p| p.ends_with(".tgz")), "a refused build downloads no package");
    // An unreadable answer fails closed too.
    fs::remove_file(f.served.join(ADVISORIES.strip_prefix("https://").unwrap())).unwrap();
    let folder = f.recipe(&t.path().join("registry-gone"), BUILT, "\"dep-b\"", "", (0, 0));
    let e = install(&d, &folder).unwrap_err();
    assert!(e.contains("advisories could not be checked"), "{e}");
    // Low and moderate advisories are recorded, and the build goes ahead.
    f.advisories(&json!({"dep-b": [{"id": 3, "url": "https://github.com/advisories/GHSA-fixt-ure0-0003", "severity": "moderate"}]}));
    let folder = f.recipe(&t.path().join("moderate"), BUILT, "\"dep-b\"", "", (0, 0));
    let v = install(&d, &folder).unwrap();
    assert_eq!(receipt(&d, v["fingerprint"].as_str().unwrap())["advisories"]["severities"], json!({"moderate": 1}));
}

#[test]
fn hostile_builds_fail_whole_and_leave_nothing_behind() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let secret = t.path().join("owner-secret.txt");
    fs::write(&secret, "OWNER-SECRET\n").unwrap();
    let (d, _) = daemon(t.path(), &f, &[("OVERSEER_TEST_BUILD_DEADLINE_MS", "20000")]);
    let canary = format!("{}/canary", f.url_base);
    let cases: Vec<(&str, String, &str, &str, &str)> = vec![
        // A dependency whose bytes differ from the lockfile's integrity value.
        ("integrity", BUILT.into(), "\"dep-b\"", "dep", "does not match its integrity"),
        // An install script the recipe does not list.
        ("unlisted", BUILT.into(), "", "", "has an install script that [build] does not list"),
        // A listed install script that reaches for the network.
        ("network", format!("require('http').get({canary:?}, () => process.exit(0)).on('error', (e) => {{ console.error('network refused', e.code); process.exit(3); }});\n"), "\"dep-b\"", "", "install scripts failed"),
        // A listed install script that reads a file the build was not given.
        ("file", format!("process.stdout.write(require('fs').readFileSync({:?}, 'utf8'));\n", secret.display().to_string()), "\"dep-b\"", "", "install scripts failed"),
        // A listed install script that never ends.
        ("slow", "setTimeout(() => {}, 600000);\n".into(), "\"dep-b\"", "", "time limit"),
    ];
    for (name, script, scripts, tamper, expected) in cases {
        let folder = f.recipe(&t.path().join(name), &script, scripts, tamper, (0, 0));
        let e = install(&d, &folder).unwrap_err();
        assert!(e.contains(expected), "{name}: {e}");
        if name == "unlisted" {
            assert!(e.contains("dep-b"), "{name}: {e}");
        }
        assert!(!e.contains("OWNER-SECRET"), "{name}: {e}");
        assert!(builds(&d).is_empty(), "{name}: {:?}", builds(&d));
        assert!(installed(&d).iter().all(|v| v["id"] != "fixture-build"), "{name}");
    }
    assert!(!f.asked.lock().unwrap().iter().any(|p| p == "/canary"), "the build reached the network");
}

/// Overseer keeps the runtime and its pnpm unpacked once and trusts them by metadata; a file
/// changed afterwards is noticed, and the next build unpacks or installs them again from their
/// checked archives instead of using the changed bytes.
#[test]
fn a_changed_runtime_or_pnpm_is_not_reused() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let (d, _) = daemon(t.path(), &f, &[]);
    let first = install(&d, &f.recipe(&t.path().join("one"), BUILT, "\"dep-b\"", "", (0, 0))).unwrap();
    let r1 = receipt(&d, first["fingerprint"].as_str().unwrap());
    let inputs = d.home.path().join("mods/build-inputs");
    // build-inputs also holds packages/; read_dir order is not fixed, so pick the runtime by name.
    let cached = fs::read_dir(&inputs).unwrap().flatten().map(|e| e.path())
        .find(|p| p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("runtime-"))).expect("an unpacked runtime");
    let node = cached.join("bin/node");
    let original = fs::read(&node).unwrap();
    fs::write(&node, b"#!/bin/sh\necho CHANGED\n").unwrap();
    let pnpm = d.home.path().join("mods/pnpm/12.24.0/pnpm");
    let mut bytes = fs::read(&pnpm).unwrap();
    bytes.extend_from_slice(b"changed");
    fs::write(&pnpm, &bytes).unwrap();
    // Another version of the same recipe builds from the checked archives again.
    let folder = f.recipe(&t.path().join("two"), BUILT, "\"dep-b\"", "", (0, 0));
    let text = fs::read_to_string(folder.join("mod.toml")).unwrap().replacen("version = \"1\"", "version = \"2\"", 1);
    fs::write(folder.join("mod.toml"), text).unwrap();
    let second = install(&d, &folder).unwrap();
    let r2 = receipt(&d, second["fingerprint"].as_str().unwrap());
    let built = d.home.path().join("mods/builds").join(second["fingerprint"].as_str().unwrap());
    assert_eq!(fs::read(built.join("runtime/bin/node")).unwrap(), original, "the changed runtime was used");
    assert_eq!(fs::read(&node).unwrap(), original, "the runtime was unpacked again");
    assert_ne!(fs::read(&pnpm).unwrap(), bytes, "Overseer's pnpm was installed again");
    assert_eq!(r1["pnpm_sha256"], r2["pnpm_sha256"]);
    assert_eq!(f.asked.lock().unwrap().iter().filter(|p| p.starts_with("/github.com/")).count(), 2, "pnpm was downloaded again");
}

/// The files under `root` whose bytes contain `needle`.
fn files_containing(root: &Path, needle: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in fs::read_dir(&dir).unwrap().flatten() {
            let meta = fs::symlink_metadata(e.path()).unwrap();
            if meta.is_dir() { stack.push(e.path()); }
            else if meta.is_file() && fs::read(e.path()).unwrap().windows(needle.len()).any(|w| w == needle.as_bytes()) { out.push(e.path()); }
        }
    }
    out
}

/// After each install Overseer trims its own store with pnpm's `pnpm store prune`: the packages of
/// an earlier build, which keeps its own copy of them, do not stay in the store, and the earlier
/// build is left as it was.
#[test]
fn overseers_pnpm_store_is_pruned_after_each_install() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let (d, _) = daemon(t.path(), &f, &[]);
    let first = install(&d, &f.recipe(&t.path().join("one"), &format!("{BUILT}// FIRST-BUILD-ONLY\n"), "\"dep-b\"", "", (0, 0))).unwrap();
    // Another mod, whose dep-b differs from the first one's.
    let folder = f.recipe(&t.path().join("two"), &format!("{BUILT}// SECOND-BUILD-ONLY\n"), "\"dep-b\"", "", (0, 0));
    let text = fs::read_to_string(folder.join("mod.toml")).unwrap().replacen("id = \"fixture-build\"", "id = \"fixture-build-two\"", 1);
    fs::write(folder.join("mod.toml"), text).unwrap();
    let second = install(&d, &folder).unwrap();
    let store = d.home.path().join("mods/pnpm/store");
    assert!(store.is_dir(), "the store itself stays");
    assert_eq!(files_containing(&store, "FIRST-BUILD-ONLY"), Vec::<PathBuf>::new(), "the first build's packages stayed in the store");
    let builds = d.home.path().join("mods/builds");
    let script = |v: &Value| fs::read_to_string(builds.join(v["fingerprint"].as_str().unwrap()).join("package/node_modules/dep-b/install.js")).unwrap();
    assert!(script(&first).contains("FIRST-BUILD-ONLY"), "the first build keeps its own copy");
    assert!(script(&second).contains("SECOND-BUILD-ONLY"));
    let ids: Vec<Value> = installed(&d).iter().map(|v| v["id"].clone()).collect();
    assert!(ids.contains(&json!("fixture-build")) && ids.contains(&json!("fixture-build-two")), "{ids:?}");
    let r1 = receipt(&d, first["fingerprint"].as_str().unwrap());
    assert!(r1["phases_ms"]["prune"].is_number(), "{r1}");
}

fn hash_tree(root: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for e in fs::read_dir(&dir).unwrap().flatten() {
            let meta = fs::symlink_metadata(e.path()).unwrap();
            let rel = e.path().strip_prefix(root).unwrap().display().to_string();
            if meta.is_dir() { out.insert(rel, "dir".into()); stack.push(e.path()); }
            else if meta.file_type().is_symlink() { out.insert(rel, format!("link {}", fs::read_link(e.path()).unwrap().display())); }
            else { out.insert(rel, sha(&fs::read(e.path()).unwrap())); }
        }
    }
    out
}

/// Overseer's pnpm never collides with the owner's: with a pnpm and npm of the owner's on PATH, a
/// hostile ~/.npmrc and pnpm configuration, and npm_config_* / PNPM_HOME in the daemon's
/// environment, the build uses only Overseer's pnpm, configuration and store, and leaves the
/// owner's files as they were. Removing the last mod with a build removes Overseer's pnpm.
#[test]
fn overseers_pnpm_ignores_the_owners_installs_and_goes_with_the_last_build() {
    let t = tmp();
    let f = Fixture::new(t.path());
    let canary = format!("{}/canary/", f.url_base);
    let user = t.path().join("user-home");
    let bin = t.path().join("user-bin");
    let marker = t.path().join("owner-tool-ran");
    fs::create_dir_all(&bin).unwrap();
    for tool in ["pnpm", "npm", "npx", "node-gyp", "corepack"] {
        let path = bin.join(tool);
        fs::write(&path, format!("#!/bin/sh\necho {tool} \"$@\" >> {}\nexit 0\n", marker.display())).unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let user_store = user.join("Library/pnpm/store");
    fs::create_dir_all(&user_store).unwrap();
    fs::write(user_store.join("owner-store-file"), "OWNER STORE\n").unwrap();
    fs::create_dir_all(user.join(".config/pnpm")).unwrap();
    fs::write(user.join(".npmrc"), format!("registry={canary}\nstore-dir={}\nignore-scripts=false\n", user_store.display())).unwrap();
    fs::write(user.join(".config/pnpm/rc"), format!("registry={canary}\nstore-dir={}\n", user_store.display())).unwrap();
    fs::write(user.join(".config/pnpm/config.yaml"), format!("registry: {canary}\nstoreDir: {}\ndangerouslyAllowAllBuilds: true\n", user_store.display())).unwrap();
    let before = hash_tree(&user);
    let path = format!("{}:{}", bin.display(), std::env::var("PATH").unwrap());
    let (store, home) = (user_store.display().to_string(), user.display().to_string());
    let (d, _) = daemon(t.path(), &f, &[("HOME", &home), ("PATH", &path), ("PNPM_HOME", &home), ("npm_config_registry", &canary),
        ("npm_config_store_dir", &store), ("pnpm_config_store_dir", &store), ("npm_config_ignore_scripts", "false"),
        ("npm_config_userconfig", &format!("{home}/.npmrc")), ("XDG_CONFIG_HOME", &format!("{home}/.config"))]);
    let folder = f.recipe(&t.path().join("recipe"), BUILT, "\"dep-b\"", "", (0, 0));
    let v = install(&d, &folder).unwrap();
    let r = receipt(&d, v["fingerprint"].as_str().unwrap());
    assert_eq!(r["pnpm"], "12.24.0");
    assert!(!marker.exists(), "an owner's tool ran: {}", fs::read_to_string(&marker).unwrap_or_default());
    assert_eq!(hash_tree(&user), before, "the owner's home changed");
    assert!(!f.asked.lock().unwrap().iter().any(|p| p.starts_with("/canary")), "the owner's registry was asked");
    let ours = d.home.path().join("mods/pnpm");
    assert!(fs::read_dir(ours.join("store")).unwrap().count() > 0, "the packages went into Overseer's store");
    // Removing the last mod with a build removes Overseer's pnpm, its store and its cache.
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.remove", json!({"mod_id": v["id"], "fingerprint": v["fingerprint"], "expected_revision": revision, "confirm": true}));
    let deadline = Instant::now() + Duration::from_secs(20);
    while ours.exists() {
        assert!(Instant::now() < deadline, "Overseer's pnpm stayed after its last build was removed");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(builds(&d).is_empty());
    assert_eq!(hash_tree(&user), before, "the owner's home changed");
}

/// Only when asked, with the network: the real Trail Code recipe (`TRAIL_RECIPE_DIR`, a checkout
/// of its recipe repository) builds from npm, nodejs.org and GitHub, and a turn gets Trail's map.
#[test]
#[ignore]
fn the_real_trail_code_recipe_builds_and_answers() {
    let folder = PathBuf::from(std::env::var("TRAIL_RECIPE_DIR").expect("TRAIL_RECIPE_DIR"));
    let t = tmp();
    let capture = t.path().join("claude.jsonl");
    let harness = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let (h, c, s) = (harness.display().to_string(), capture.display().to_string(), t.path().join("sys").display().to_string());
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", ""), ("OVERSEER_CLAUDE_PATH", &h),
        ("MODS_CAPTURE_FILE", &c), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"), ("OVERSEER_TEST_SYSTEM_HOME", &s)]);
    let started = Instant::now();
    // The real build outlasts the test client's 60-second read: wait for the version to appear.
    let v = match install(&d, &folder) {
        Ok(v) => v,
        Err(e) if e.contains("os error 35") => loop {
            assert!(started.elapsed() < Duration::from_secs(900), "the build did not finish");
            std::thread::sleep(Duration::from_secs(5));
            if let Some(v) = d.call("mods.list", json!({}))["installed"].as_array().unwrap().iter().find(|v| v["id"] == "trail-code") { break v.clone(); }
        },
        Err(e) => panic!("{e}"),
    };
    eprintln!("built in {:?}: {}", started.elapsed(), receipt(&d, v["fingerprint"].as_str().unwrap()));
    // A second build with Overseer's pnpm store already warm: the same lock in another version.
    let warm = t.path().join("warm-recipe");
    fs::create_dir_all(&warm).unwrap();
    for f in ["mod.toml", "context.mjs", "pnpm-lock.yaml", "pnpm-audit.json"] {
        let text = fs::read_to_string(folder.join(f)).unwrap();
        fs::write(warm.join(f), if f == "mod.toml" { text.replacen("version = \"2.0.0\"", "version = \"2.0.0-warm\"", 1) } else { text }).unwrap();
    }
    let again = Instant::now();
    let w = match install(&d, &warm) {
        Ok(w) => w,
        Err(e) if e.contains("os error 35") => loop {
            assert!(again.elapsed() < Duration::from_secs(900), "the warm build did not finish");
            std::thread::sleep(Duration::from_secs(2));
            if let Some(w) = d.call("mods.list", json!({}))["installed"].as_array().unwrap().iter().find(|x| x["version"] == "2.0.0-warm") { break w.clone(); }
        },
        Err(e) => panic!("warm: {e}"),
    };
    eprintln!("warm build in {:?}: {}", again.elapsed(), receipt(&d, w["fingerprint"].as_str().unwrap()));
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"], "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let r = repo(&t.path().join("work"));
    fs::create_dir_all(r.join("src")).unwrap();
    fs::write(r.join("src/router.js"), "export function routeTask(kind) {\n  return kind === 'build' ? 'builder' : 'reviewer';\n}\n").unwrap();
    git(&r, &["add", "."]);
    git(&r, &["commit", "-qm", "router"]);
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Where is routeTask decided?", "workspace_mode": "worktree"})));
    d.wait_done(&run, 180);
    let deadline = Instant::now() + Duration::from_secs(30);
    let argv = loop {
        let rows: Vec<Value> = fs::read_to_string(&capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if let Some(row) = rows.first() { break row["argv"].to_string(); }
        assert!(Instant::now() < deadline, "no launch captured");
        std::thread::sleep(Duration::from_millis(50));
    };
    eprintln!("{argv}");
    assert!(argv.contains("[Optional Overseer Mod: Trail Code context]") && argv.contains("src/router.js"), "{argv}");
}
