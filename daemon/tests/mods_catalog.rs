//! Overseer's own mods live in their own GitHub repositories (AC-329). Local stand-ins replace
//! GitHub: folders for public reads, and a small HTTP server in front of `git http-backend` that
//! requires a login for a private repository. The login comes from a fixture `gh` the test
//! provides; the real GitHub CLI and github.com are never used.
mod common;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

fn preview(d: &Daemon, source: &str) -> Value {
    d.call("mods.preview", json!({"source": source, "operation": "install"}))
}
fn install(d: &Daemon, source: &str) -> Value {
    let p = preview(d, source);
    d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"]}))["version"].clone()
}

#[test]
fn the_mods_list_shows_every_catalog_mod_and_turning_one_on_downloads_it_with_its_reviewed_fingerprint() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let list = d.call("mods.list", json!({}));
    let available: Vec<Value> = list["available_bundled"].as_array().unwrap().clone();
    let ids: Vec<&str> = available.iter().map(|v| v["id"].as_str().unwrap()).collect();
    for id in ["caveman", "clear-prose", "overtune", "trail-code", "tstack"] {
        assert!(ids.contains(&id), "{ids:?}");
    }
    for v in &available {
        assert_eq!(v["source"], format!("bundled:{}", v["id"].as_str().unwrap()));
        assert_eq!(v["pin"]["repo"], format!("github.com/beelol/overseer-mod-{}", v["id"].as_str().unwrap()));
        assert_eq!(v["fingerprint"], catalog_fingerprint(v["id"].as_str().unwrap()));
        assert!(v["manifest"]["name"].is_string() && !v["files"].as_array().unwrap().is_empty(), "{v}");
    }
    assert!(list["installed"].as_array().unwrap().is_empty(), "listing downloads nothing");

    // tstack is a recipe over its upstream repository: it installs with the catalog's reviewed fingerprint.
    let tstack = install(&d, "bundled:tstack");
    assert_eq!(tstack["fingerprint"], catalog_fingerprint("tstack"));
    assert_eq!(tstack["source"], "bundled:tstack");
    assert_eq!(tstack["pin"]["repo"], "github.com/beelol/overseer-mod-tstack");
    assert_eq!(tstack["pin"]["commit"].as_str().unwrap().len(), 40);
    // Its GitHub source names the same mod.
    let same = preview(&d, "github.com/beelol/overseer-mod-tstack@v1.0.0");
    assert_eq!(same["fingerprint"], tstack["fingerprint"]);
    // Prepared in mod-owned storage, every file as reviewed.
    let tree = d.home.path().join("mods/versions/tstack").join(tstack["fingerprint"].as_str().unwrap());
    for f in tstack["files"].as_array().unwrap() {
        let bytes = std::fs::read(tree.join(f["path"].as_str().unwrap())).unwrap();
        assert_eq!(format!("{:x}", Sha256::digest(&bytes)), f["sha256"].as_str().unwrap());
    }

    // A pinned program: Less tool noise's filter (the stand-in's) arrives with its checksum verified.
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        let filter = format!("{:x}", Sha256::digest(std::fs::read(rtk_standin()).unwrap()));
        let noise = install(&d, "bundled:less-tool-noise");
        // A recipe over RTK's release file: the member is the pinned program, kept on disk, not in the database.
        assert!(noise["files"].as_array().unwrap().iter().any(|f| f["path"] == ".sources/rtk/rtk" && f["sha256"] == filter.as_str()), "{noise}");
        let rtk = std::fs::read(d.home.path().join("mods/versions/less-tool-noise").join(noise["fingerprint"].as_str().unwrap()).join(".sources/rtk/rtk")).unwrap();
        assert_eq!(format!("{:x}", Sha256::digest(&rtk)), filter);
    }
}

#[test]
fn a_catalog_mod_installs_its_reviewed_commit_and_newer_commits_are_updates_applied_only_on_accept() {
    let t = tmp();
    let base = t.path().join("github");
    let dir = base.join("beelol/overseer-mod-caveman.git");
    std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
    let status = Command::new("cp").arg("-Rp").arg(&catalog().base.join("beelol/overseer-mod-caveman.git")).arg(&dir).status().unwrap();
    assert!(status.success());
    // This catalog's Caveman follows the main branch, as Overtune follows its rules repository.
    let mut entries: Value = serde_json::from_str(&std::fs::read_to_string(&catalog().catalog).unwrap()).unwrap();
    let reviewed = {
        let caveman = entries.as_array_mut().unwrap().iter_mut().find(|e| e["id"] == "caveman").unwrap();
        caveman["ref"] = json!("main");
        caveman["commit"].as_str().unwrap().to_string()
    };
    let catalog_file = t.path().join("catalog.json");
    std::fs::write(&catalog_file, entries.to_string()).unwrap();
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", base.to_str().unwrap()),
        ("OVERSEER_TEST_MOD_CATALOG", catalog_file.to_str().unwrap())]);
    let commit = |message: &str| {
        std::fs::write(dir.join("style.md"), format!("{message}\n")).unwrap();
        git(&dir, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "fix: change"]);
        git(&dir, &["rev-parse", "HEAD"])
    };
    // The branch moved on before the first install: the install is still the reviewed commit.
    let newer = commit("NEWER-STYLE");
    let first = install(&d, "bundled:caveman");
    assert_eq!(first["pin"]["commit"], reviewed.as_str());
    assert_eq!(first["pin"]["ref"], "main");
    assert_eq!(first["fingerprint"], catalog_fingerprint("caveman"));
    // Files that no longer match the reviewed fingerprint are refused.
    let mut forged = entries.clone();
    forged.as_array_mut().unwrap().iter_mut().find(|e| e["id"] == "caveman").unwrap()["fingerprint"] = json!("0".repeat(64));
    std::fs::write(&catalog_file, forged.to_string()).unwrap();
    let e = d.try_call("mods.preview", json!({"source": "bundled:caveman", "operation": "install"})).unwrap_err();
    assert!(e.contains("does not match the reviewed files"), "{e}");
    std::fs::write(&catalog_file, entries.to_string()).unwrap();

    // The newer commit shows as an update; nothing changes until it is accepted.
    let list = d.call("mods.list", json!({"check_updates": true}));
    let update = list["updates"].as_array().unwrap().iter().find(|u| u["mod_id"] == "caveman").expect("an update").clone();
    assert_eq!(update["commit"], newer.as_str());
    assert_eq!(update["installed_commit"], reviewed.as_str());
    assert_eq!(update["fingerprint"], first["fingerprint"]);
    assert_eq!(list["installed"].as_array().unwrap().len(), 1);
    let p = d.call("mods.preview", json!({"source": update["source"], "operation": "update"}));
    assert_eq!(p["pin"]["commit"], newer.as_str());
    let changed = p["diff"]["files"].as_array().unwrap().iter().find(|f| f["path"] == "style.md").unwrap()["diff"].as_str().unwrap().to_string();
    assert!(changed.contains("+NEWER-STYLE"), "{changed}");
    let accepted = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"], "move_bindings": true}));
    assert_eq!(accepted["version"]["pin"]["commit"], newer.as_str());
    assert!(d.call("mods.list", json!({}))["updates"].as_array().unwrap().is_empty(), "applied: no longer an update");
}

#[test]
fn a_newer_catalog_pin_is_an_update_and_an_installed_mod_is_not_offered_again() {
    let t = tmp();
    let base = t.path().join("github");
    let dir = base.join("beelol/overseer-mod-clear-prose.git");
    std::fs::create_dir_all(dir.parent().unwrap()).unwrap();
    assert!(Command::new("cp").arg("-Rp").arg(&catalog().base.join("beelol/overseer-mod-clear-prose.git")).arg(&dir).status().unwrap().success());
    let entries: Value = serde_json::from_str(&std::fs::read_to_string(&catalog().catalog).unwrap()).unwrap();
    let catalog_file = t.path().join("catalog.json");
    std::fs::write(&catalog_file, entries.to_string()).unwrap();
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", base.to_str().unwrap()),
        ("OVERSEER_TEST_MOD_CATALOG", catalog_file.to_str().unwrap())]);
    let first = install(&d, "bundled:clear-prose");
    let list = d.call("mods.list", json!({}));
    assert!(list["available_bundled"].as_array().unwrap().iter().all(|v| v["id"] != "clear-prose"), "installed: not offered again");
    assert!(list["updates"].as_array().unwrap().is_empty());
    // A new Overseer release pins a newer reviewed commit (here: a new tag and catalog entry).
    std::fs::write(dir.join("style.md"), "FIXTURE-CLEAR-PROSE-V2\n").unwrap();
    git(&dir, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "fix: wording"]);
    git(&dir, &["tag", "v1.1.0"]);
    let commit = git(&dir, &["rev-parse", "HEAD"]);
    let bytes = |p: &str| std::fs::read(dir.join(p)).unwrap();
    let mut hash = Sha256::new();
    for p in ["mod.toml", "style.md"] {
        let b = bytes(p);
        hash.update((p.len() as u64).to_be_bytes()); hash.update(p.as_bytes()); hash.update((b.len() as u64).to_be_bytes()); hash.update(&b);
    }
    let mut moved = entries.clone();
    let e = moved.as_array_mut().unwrap().iter_mut().find(|e| e["id"] == "clear-prose").unwrap();
    e["ref"] = json!("v1.1.0"); e["commit"] = json!(commit); e["fingerprint"] = json!(format!("{:x}", hash.finalize()));
    std::fs::write(&catalog_file, moved.to_string()).unwrap();
    let list = d.call("mods.list", json!({}));
    let update = list["updates"].as_array().unwrap().iter().find(|u| u["mod_id"] == "clear-prose").expect("the new pin is an update").clone();
    assert_eq!(update["commit"], commit.as_str());
    assert_eq!(update["fingerprint"], first["fingerprint"]);
    let p = d.call("mods.preview", json!({"source": update["source"], "operation": "update"}));
    assert_eq!(p["pin"]["commit"], commit.as_str());
    d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"], "move_bindings": true}));
    assert!(d.call("mods.list", json!({}))["updates"].as_array().unwrap().is_empty());
}

// ---------------------------------------------------------------------------------------------
// A private repository behind a login.
// ---------------------------------------------------------------------------------------------

const TOKEN: &str = "gho_fixtureLoginForAc329Tests0123456789";
fn private_repo(root: &Path) -> String {
    let work = root.join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    std::fs::write(work.join("mod.toml"), "schema_version = 1\nid = \"private-rules\"\nname = \"Private rules\"\nversion = \"1.0.0\"\nsummary = \"Fixture: rules from a private repository.\"\nsource = \"github.com/example-owner/private-mod\"\n\n[rules]\nfiles = [\"rules.md\"]\n").unwrap();
    std::fs::write(work.join("rules.md"), "PRIVATE-RULE\n").unwrap();
    git(&work, &["add", "-A"]);
    git(&work, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "commit", "-qm", "feat: private"]);
    git(&work, &["tag", "v1"]);
    let bare = root.join("served/example-owner/private-mod.git");
    std::fs::create_dir_all(bare.parent().unwrap()).unwrap();
    git(root, &["clone", "-q", "--bare", work.to_str().unwrap(), bare.to_str().unwrap()]);
    git(&work, &["rev-parse", "HEAD"])
}

#[test]
fn a_private_repository_is_read_with_the_github_cli_login_and_the_login_goes_nowhere_else() {
    let t = tmp();
    let commit = private_repo(t.path());
    let (base, seen) = http::git(t.path().join("served"), TOKEN);
    let gh = t.path().join("gh");
    std::fs::write(&gh, format!("#!/bin/sh\n[ \"$1 $2 $3 $4\" = \"auth token --hostname github.com\" ] || exit 1\necho {TOKEN}\n")).unwrap();
    std::fs::set_permissions(&gh, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let no_login = t.path().join("gh-signed-out");
    std::fs::write(&no_login, "#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n").unwrap();
    std::fs::set_permissions(&no_login, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let source = "github.com/example-owner/private-mod@v1";

    // Signed out: refused with a clear reason, and nothing changes.
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", &base), ("OVERSEER_TEST_GH", no_login.to_str().unwrap())]);
    let before = d.call("mods.list", json!({}))["revision"].clone();
    let e = d.try_call("mods.preview", json!({"source": source, "operation": "install"})).unwrap_err();
    assert!(e.contains("private or missing") && e.contains("gh auth login"), "{e}");
    assert_eq!(d.call("mods.list", json!({}))["revision"], before);
    assert!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().is_empty());
    drop(d);
    assert!(seen.lock().unwrap().iter().all(|ok| !ok));

    // Signed in: the login reads it, and the mod installs pinned as any GitHub mod does.
    let capture = t.path().join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", &base), ("OVERSEER_TEST_GH", gh.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()), ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"), ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap())]);
    let version = install(&d, source);
    assert_eq!(version["pin"]["commit"], commit);
    assert!(seen.lock().unwrap().iter().any(|ok| *ok), "the fetch carried the login");
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": version["id"], "version": version["version"],
        "fingerprint": version["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"})));
    d.wait_done(&run, 30);
    let deadline = Instant::now() + Duration::from_secs(20);
    while std::fs::read_to_string(&capture).unwrap_or_default().is_empty() {
        assert!(Instant::now() < deadline, "no launch captured");
        std::thread::sleep(Duration::from_millis(25));
    }
    let launch = std::fs::read_to_string(&capture).unwrap();
    assert!(launch.contains("PRIVATE-RULE"), "{launch}");

    // The login is in no record, log, mod file or harness environment or argument.
    assert!(!launch.contains(TOKEN));
    let encoded = B64.encode(format!("x-access-token:{TOKEN}"));
    let mut stack = vec![d.home.path().to_path_buf()];
    let mut scanned = 0;
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let kind = entry.file_type().unwrap();
            if kind.is_dir() { stack.push(path); continue; }
            if !kind.is_file() { continue; }
            let bytes = std::fs::read(&path).unwrap_or_default();
            scanned += 1;
            for needle in [TOKEN.as_bytes(), encoded.as_bytes()] {
                assert!(!bytes.windows(needle.len()).any(|w| w == needle), "the login is in {}", path.display());
            }
        }
    }
    assert!(scanned > 3, "scanned the daemon's home");
}

/// Someone who can't read the catalog's repositories (they are private, or the Mac is offline) sees
/// no catalog mods and no error, and an agent starts without the mods that are on by default.
#[test]
fn catalog_mods_the_login_cannot_read_are_left_out_and_agents_still_start() {
    let t = tmp();
    private_repo(t.path());
    let (base, _) = http::git(t.path().join("served"), TOKEN);
    let no_login = t.path().join("gh-signed-out");
    std::fs::write(&no_login, "#!/bin/sh\necho 'You are not logged into any GitHub hosts.' >&2\nexit 1\n").unwrap();
    std::fs::set_permissions(&no_login, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let capture = t.path().join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), ("OVERSEER_TEST_GITHUB_BASE", &base),
        ("OVERSEER_TEST_MOD_CATALOG", catalog().catalog.to_str().unwrap()), ("OVERSEER_TEST_GH", no_login.to_str().unwrap()),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "on"), ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap())]);
    let list = d.call("mods.list", json!({}));
    assert_eq!(list["available_bundled"], json!([]), "{list}");
    assert_eq!(list["installed"], json!([]), "{list}");

    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"})));
    d.wait_done(&run, 30);
    assert_eq!(d.run(&run)["status"], "completed", "{}", d.run(&run));
    assert!(std::fs::read_to_string(&capture).unwrap().contains("Hello"));
}
