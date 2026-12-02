//! Programs from a release file (docs/rfcs/mods-recipes.md, R6): a recipe's `tool_result` step
//! runs a member of a downloaded archive, pinned by its SHA-256, through the same qualified result
//! adapter as Less tool noise. The archive is built here from `fixtures/mods/transform-filter.c`
//! and served by a local stand-in; nothing reaches the network.
mod common;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, process::Command, time::{Duration, Instant}};

/// The filter, compiled, in a release archive: `filter-1.0/bin/filter` (executable) and a README.
fn release(dir: &Path) -> Vec<u8> {
    let program = dir.join("filter");
    assert!(Command::new("cc").args(["-O2", "-o"]).arg(&program).arg(repo_root().join("fixtures/mods/transform-filter.c")).status().unwrap().success());
    let bytes = fs::read(&program).unwrap();
    let mut b = tar::Builder::new(Vec::new());
    for (name, data, mode) in [("filter-1.0/bin/filter", bytes.as_slice(), 0o755), ("filter-1.0/README.md", b"Fixture filter.\n".as_slice(), 0o644)] {
        let mut h = tar::Header::new_gnu();
        h.set_size(data.len() as u64);
        h.set_mode(mode);
        h.set_cksum();
        b.append_data(&mut h, name, data).unwrap();
    }
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::Write::write_all(&mut gz, &b.into_inner().unwrap()).unwrap();
    gz.finish().unwrap()
}
fn sha(b: &[u8]) -> String { format!("{:x}", Sha256::digest(b)) }
fn recipe(dir: &Path, digest: &str, member: &str, extra: &str) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join("mod.toml"), format!("schema_version = 3\nid = \"release-filter\"\nname = \"Release filter\"\nversion = \"1\"\nsummary = \"Fixture.\"\n\n[sources.filter]\nurl = \"https://github.com/up/filter/releases/download/v1.0.0/filter.tar.gz\"\nsha256 = \"{digest}\"\nunpack = \"tar.gz\"\n{extra}\n\n[[hooks.tool_result]]\naction = \"run\"\nharness = [\"opencode\", \"opencode-serve\"]\nsource = \"filter\"\nfile = \"{member}\"\noutput = \"result\"\nwhen = {{ tool = \"bash\" }}\n")).unwrap();
    dir.to_path_buf()
}

struct Lab { d: Daemon, _root: tempfile::TempDir, run: String, turn: String, cap: PathBuf, release: PathBuf }
impl Lab {
    fn new() -> Lab {
        let root = tmp();
        let served = root.path().join("served");
        let at = served.join("github.com/up/filter/releases/download/v1.0.0");
        fs::create_dir_all(&at).unwrap();
        let archive = release(root.path());
        fs::write(at.join("filter.tar.gz"), &archive).unwrap();
        let (url_base, _) = http::files(served, BTreeMap::new());
        let fixture = repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
        let home = tempfile::Builder::new().prefix("ovs-release-").tempdir_in("/private/tmp").unwrap();
        let env = vec![("OVERSEER_TEST_AUTO_DISABLED".into(), "1".into()), ("OVERSEER_OPENCODE_PATH".into(), fixture.display().to_string()),
            ("OVERSEER_CODEX_PATH".into(), "/nonexistent/harness-disabled-in-tests".into()), ("OVERSEER_CLAUDE_PATH".into(), "/nonexistent/harness-disabled-in-tests".into()),
            ("OVERSEER_SWARM_FIXTURE_API".into(), "1".into()), ("OVERSEER_CONTINUITY_PROBES".into(), "off".into()), ("OVERSEER_PUBLIC_STATUS".into(), "off".into()),
            ("OVERSEER_TEST_URL_BASE".into(), url_base)];
        let mut d = Daemon::new(home, env);
        d.spawn();
        let folder = recipe(&root.path().join("mod"), &sha(&archive), "bin/filter", "");
        let p = d.call("mods.preview", json!({"source": folder, "operation": "install"}));
        assert_eq!(p["version"]["tier"], "programs");
        let v = d.call("mods.install", json!({"preview_id": p["id"], "fingerprint": p["fingerprint"], "confirm": true}))["version"].clone();
        let revision = d.call("mods.list", json!({}))["revision"].clone();
        d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"], "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
        let r = repo(&root.path().join("repo"));
        let release = root.path().join("release");
        let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "opencode", "profile_id": "system-opencode", "workspace_mode": "worktree", "prompt": format!("until {}", release.display())})));
        let deadline = Instant::now() + Duration::from_secs(10);
        let (turn, cap) = loop {
            let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
            let row = db.query_row("SELECT turn_id,content FROM turn_mods WHERE run_id=?1 ORDER BY rowid DESC LIMIT 1", [&run], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).ok();
            if let Some((turn, content)) = row {
                let saved: Value = serde_json::from_str(&content).unwrap();
                if let Some(path) = saved["transform_private"]["capability_path"].as_str() {
                    let state = d.run(&run);
                    if state["status"] == "running" && state["process_generation"] == 1 { break (turn, PathBuf::from(path)); }
                }
            }
            assert!(Instant::now() < deadline, "the result hook was not configured: {}", d.run(&run));
            std::thread::sleep(Duration::from_millis(25));
        };
        Lab { d, _root: root, run, turn, cap, release }
    }
    fn apply(&self, call: &str, command: Value, stdout: &[u8], status: Option<i64>) -> Value {
        let input = json!({"v":1,"run_id":self.run,"turn_id":self.turn,"call_id":call,"harness":"opencode","tool":"bash","command":command,"stdout_b64":B64.encode(stdout),"stderr_b64":"","exit_status":status,"completed":true,"interrupted":false,"truncated":false});
        self.d.call("mods.transform", json!({"capability_b64": B64.encode(fs::read(&self.cap).unwrap()), "input": input}))
    }
    fn original(&self, call: &str) -> Value {
        self.d.call("mods.original", json!({"capability_b64": B64.encode(fs::read(&self.cap).unwrap()),"run_id":self.run,"turn_id":self.turn,"harness":"opencode","call_id":call}))
    }
}
impl Drop for Lab {
    fn drop(&mut self) {
        let _ = fs::write(&self.release, b"go");
        let _ = self.d.wait_done(&self.run, 5);
    }
}
fn noisy() -> Vec<u8> { let mut v = b"running tests\n".repeat(80); v.extend_from_slice("warning: keep this café λ warning\ntest result: ok. 120 passed; 0 failed; 3 skipped\n".as_bytes()); v }

#[test]
fn a_release_program_replaces_results_like_the_bundled_one_and_keeps_the_original() {
    let lab = Lab::new();
    let raw = noisy();
    let result = lab.apply("call-success", json!({"command": "cargo test"}), &raw, Some(0));
    assert_eq!(result["applied"], true, "{result}");
    let replacement = result["replacement"].as_str().unwrap();
    assert!(replacement.contains("warning: keep this café λ warning") && replacement.contains("120 passed") && replacement.len() < raw.len());
    let original = lab.original("call-success");
    assert_eq!(B64.decode(original["stdout_b64"].as_str().unwrap()).unwrap(), raw);
    let replay = lab.apply("call-success", json!({"command": "cargo test"}), &raw, Some(0));
    assert_eq!(replay["bypass"], "duplicate");
    // The golden bypasses hold on the schema 3 path: a failed command, a malformed or larger answer.
    assert_eq!(lab.apply("call-failed", json!({}), &raw, Some(1))["bypass"], "failed_command");
    let malformed = noisy();
    assert_eq!(lab.apply("call-malformed", json!({"mode": "malformed"}), &malformed, Some(0))["bypass"], "malformed");
    let larger = noisy();
    assert_eq!(lab.apply("call-larger", json!({"mode": "larger"}), &larger, Some(0))["bypass"], "unsafe_or_larger");
}

#[test]
fn a_wrong_checksum_a_missing_member_and_another_platform_are_handled() {
    let root = tmp();
    let served = root.path().join("served");
    let at = served.join("github.com/up/filter/releases/download/v1.0.0");
    fs::create_dir_all(&at).unwrap();
    let archive = release(root.path());
    fs::write(at.join("filter.tar.gz"), &archive).unwrap();
    let (url_base, _) = http::files(served, BTreeMap::new());
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_URL_BASE", &url_base)]);
    let preview = |folder: &Path| d.try_call("mods.preview", json!({"source": folder, "operation": "install"}));
    let e = preview(&recipe(&root.path().join("a"), &"0".repeat(64), "bin/filter", "")).unwrap_err();
    assert!(e.contains("SHA-256"), "{e}");
    let e = preview(&recipe(&root.path().join("b"), &sha(&archive), "bin/absent", "")).unwrap_err();
    assert!(e.contains("bin/absent"), "{e}");
    // A source for another platform: the step sits out, with its reason in the lock.
    let other = if cfg!(target_arch = "aarch64") { "macos-x64" } else { "macos-arm64" };
    let p = preview(&recipe(&root.path().join("c"), &sha(&archive), "bin/filter", &format!("platform = \"{other}\""))).unwrap();
    assert_eq!(p["version"]["sources"]["filter"]["unavailable"], true);
}

/// Only when asked (it downloads RTK's real release): the recipe's RTK member is the program
/// Overseer pinned before the recipes, byte for byte.
#[test]
#[ignore]
fn the_real_rtk_release_member_matches_the_pinned_program() {
    let bytes = Command::new("curl").args(["-fsSL", "https://github.com/rtk-ai/rtk/releases/download/v0.51.0/rtk-aarch64-apple-darwin.tar.gz"]).output().unwrap().stdout;
    assert_eq!(sha(&bytes), "8817d8b71afc02ac8bf06eb24bcc41c306592ab735b68e8fee9db1ba0de7cb59");
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes.as_slice()));
    let mut found = None;
    for entry in archive.entries().unwrap() {
        let mut entry = entry.unwrap();
        if entry.path().unwrap().file_name().is_some_and(|n| n == "rtk") {
            let mut data = Vec::new();
            std::io::Read::read_to_end(&mut entry, &mut data).unwrap();
            found = Some(sha(&data));
        }
    }
    assert_eq!(found.as_deref(), Some("02866e65968c0359b19495a5dc2d3ec643a1553fdd1c83c0ad33a8ad33bac3c9"));
}
