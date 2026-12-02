//! Mods from GitHub, pinned (MODHOOK-AC-01). A local bare repository stands in for GitHub
//! (`OVERSEER_TEST_GITHUB_BASE`); the daemon fetches it exactly as it fetches github.com.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{path::Path, time::{Duration, Instant}};

const MANIFEST: &str = "schema_version = 1\nid = \"gh-rules\"\nname = \"GitHub rules\"\nversion = \"VERSION\"\nsummary = \"Fixture: rules from GitHub.\"\nsource = \"github.com/example-owner/example-mod\"\n\n[rules]\nfiles = [\"rules.md\"]\n";

fn publish(work: &Path, version: &str, rules: &str, tag: &str) -> String {
    std::fs::write(work.join("mod.toml"), MANIFEST.replace("VERSION", version)).unwrap();
    std::fs::write(work.join("rules.md"), rules).unwrap();
    git(work, &["add", "-A"]);
    git(work, &["commit", "-q", "-m", version]);
    git(work, &["tag", "-f", tag]);
    git(work, &["push", "-q", "-f", "origin", "HEAD:refs/heads/main", &format!("refs/tags/{tag}")]);
    git(work, &["rev-parse", "HEAD"]).trim().to_string()
}

fn captures(path: &Path, count: usize) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(path).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() >= count { return rows; }
        assert!(Instant::now() < deadline, "capture missing: {rows:?}");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn appended(capture: &Value) -> String {
    let argv = capture["argv"].as_array().unwrap();
    argv.iter().position(|a| a == "--append-system-prompt").map(|at| argv[at + 1].as_str().unwrap().to_string()).unwrap_or_default()
}
fn evidence(name: &str, value: &Value) {
    if let Some(dir) = std::env::var_os("MODHOOK_EVIDENCE_DIR") {
        let text = serde_json::to_string_pretty(value).unwrap();
        let text = match std::env::var("HOME") { Ok(h) if !h.is_empty() => text.replace(&h, "~"), _ => text };
        std::fs::write(Path::new(&dir).join(name), text).unwrap();
    }
}

#[test]
fn a_github_mod_installs_pinned_and_updates_only_on_accept() {
    let t = tmp();
    let base = t.path().join("github");
    let bare = base.join("example-owner/example-mod.git");
    std::fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "-q", "--bare", "."]);
    let work = t.path().join("author");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main", "."]);
    git(&work, &["config", "user.email", "author@example.test"]);
    git(&work, &["config", "user.name", "Mod author"]);
    git(&work, &["remote", "add", "origin", bare.to_str().unwrap()]);
    let first = publish(&work, "1.0.0", "Rule one: GH-FIRST.\n", "v1");

    let capture = t.path().join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_TEST_GITHUB_BASE", base.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);

    // Preview: manifest, files, permissions, fingerprint and the exact commit the tag named.
    let source = "https://github.com/example-owner/example-mod@v1";
    let preview = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    assert_eq!(preview["pin"]["commit"], first, "{preview}");
    assert_eq!(preview["pin"]["ref"], "v1");
    assert_eq!(preview["pin"]["repo"], "github.com/example-owner/example-mod");
    assert_eq!(preview["version"]["manifest"]["name"], "GitHub rules");
    assert_eq!(preview["contents"]["rules.md"], "Rule one: GH-FIRST.\n");
    assert!(preview["files"].as_array().unwrap().iter().all(|f| f["sha256"].as_str().is_some_and(|s| s.len() == 64)), "{preview}");
    assert_eq!(preview["permissions"], json!([]));
    assert!(preview["fingerprint"].as_str().is_some_and(|f| f.len() == 64));
    assert!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().iter().all(|v| v["id"] != "gh-rules"), "preview installs nothing");

    // Install on confirmation; the record names the commit and the fingerprints.
    let installed = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    assert_eq!(installed["pin"]["commit"], first);
    assert_eq!(installed["source"], "github.com/example-owner/example-mod@v1");
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    let bound = d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": "gh-rules", "version": "1.0.0",
        "fingerprint": installed["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let binding_id = bound["binding"]["id"].as_str().map(str::to_string).or_else(|| bound["id"].as_str().map(str::to_string));

    // The author moves the tag. The installed mod does not change, and turns keep its text.
    let second = publish(&work, "1.1.0", "Rule one: GH-SECOND.\n", "v1");
    assert_ne!(first, second);
    let list = d.call("mods.list", json!({}));
    let now = list["installed"].as_array().unwrap().iter().find(|v| v["id"] == "gh-rules").unwrap().clone();
    assert_eq!(now["pin"]["commit"], first, "the installed record keeps its commit");
    assert_eq!(now["fingerprint"], installed["fingerprint"]);
    let r = repo(&t.path().join("repo"));
    let task = json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"});
    let run = run_id(&d.call("task.create", task.clone()));
    d.wait_done(&run, 30);
    let text = appended(&captures(&capture, 1)[0]);
    assert!(text.contains("GH-FIRST") && !text.contains("GH-SECOND"), "{text}");

    // An update shows the diff and changes nothing until accepted.
    let update = d.call("mods.preview", json!({"source": source, "operation": "update"}));
    assert_eq!(update["pin"]["commit"], second);
    assert_eq!(update["diff"]["from"]["pin"]["commit"], first);
    assert_eq!(update["diff"]["to"]["pin"]["commit"], second);
    let files = update["diff"]["files"].as_array().unwrap();
    let rules = files.iter().find(|f| f["path"] == "rules.md").expect("rules.md changed");
    assert_eq!(rules["change"], "changed");
    let lines = rules["diff"].as_str().unwrap();
    assert!(lines.contains("-Rule one: GH-FIRST.") && lines.contains("+Rule one: GH-SECOND."), "{lines}");
    assert!(files.iter().any(|f| f["path"] == "mod.toml" && f["diff"].as_str().unwrap().contains("+version = \"1.1.0\"")), "{files:?}");
    let run = run_id(&d.call("task.create", task.clone()));
    d.wait_done(&run, 30);
    assert!(appended(&captures(&capture, 2)[1]).contains("GH-FIRST"), "not applied before accept");

    // Accept: installed, the mod's switch follows it, and the next turn uses it.
    let accepted = d.call("mods.install", json!({"preview_id": update["id"], "confirm": true, "fingerprint": update["fingerprint"], "move_bindings": true}));
    assert_eq!(accepted["version"]["pin"]["commit"], second);
    assert_eq!(accepted["moved_bindings"].as_array().unwrap().len(), 1, "{accepted}");
    let run = run_id(&d.call("task.create", task));
    d.wait_done(&run, 30);
    let text = appended(&captures(&capture, 3)[2]);
    assert!(text.contains("GH-SECOND") && !text.contains("GH-FIRST"), "{text}");
    evidence("github-install-and-update.json", &json!({"preview": {"pin": preview["pin"], "fingerprint": preview["fingerprint"], "files": preview["files"], "permissions": preview["permissions"]},
        "installed": {"pin": installed["pin"], "fingerprint": installed["fingerprint"], "source": installed["source"]},
        "after_tag_moved": {"pin": now["pin"], "fingerprint": now["fingerprint"]},
        "update_diff": update["diff"], "accepted": {"pin": accepted["version"]["pin"], "moved_bindings": accepted["moved_bindings"]},
        "binding": binding_id}));
}

#[test]
fn github_sources_refuse_links_submodules_and_missing_refs() {
    let t = tmp();
    let base = t.path().join("github");
    let bare = base.join("example-owner/linked.git");
    std::fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "-q", "--bare", "."]);
    let work = t.path().join("author");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main", "."]);
    git(&work, &["config", "user.email", "author@example.test"]);
    git(&work, &["config", "user.name", "Mod author"]);
    git(&work, &["remote", "add", "origin", bare.to_str().unwrap()]);
    std::fs::write(work.join("mod.toml"), MANIFEST.replace("VERSION", "1")).unwrap();
    std::os::unix::fs::symlink("/etc/hosts", work.join("rules.md")).unwrap();
    git(&work, &["add", "-A"]);
    git(&work, &["commit", "-q", "-m", "linked"]);
    git(&work, &["tag", "v1"]);
    git(&work, &["push", "-q", "origin", "HEAD:refs/heads/main", "refs/tags/v1"]);
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", base.to_str().unwrap())]);
    let e = d.try_call("mods.preview", json!({"source": "github.com/example-owner/linked@v1", "operation": "install"})).unwrap_err();
    assert!(e.contains("symlink or submodule"), "{e}");
    let e = d.try_call("mods.preview", json!({"source": "github.com/example-owner/linked@v9", "operation": "install"})).unwrap_err();
    assert!(e.contains("could not fetch the mod from GitHub"), "{e}");
    let e = d.try_call("mods.preview", json!({"source": "github.com/example-owner/linked", "operation": "install"})).unwrap_err();
    assert!(e.contains("needs a tag or commit"), "{e}");
}
