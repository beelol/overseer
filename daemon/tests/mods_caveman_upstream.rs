//! A recipe whose style text is an upstream repository's own rule file, as the catalog's Caveman is
//! (docs/rfcs/mods-recipes.md, decision 1, option (a)). The catalog holds only Caveman's pin; the
//! upstream here is a synthetic stand-in (`fixtures/mods/upstream/caveman`) and the recipe is
//! written by the test. Nothing reaches the network.
mod common;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, time::{Duration, Instant}};

const UPSTREAM: &str = "JuliusBrussee/caveman";
const SKILL: &str = "skills/caveman/SKILL.md";

fn catalog_entry() -> Value {
    let entries: Value = serde_json::from_str(include_str!("../src/mods/catalog.json")).unwrap();
    entries.as_array().unwrap().iter().find(|e| e["id"] == "caveman").unwrap().clone()
}
fn upstream_file(path: &str) -> Vec<u8> {
    std::fs::read(repo_root().join("fixtures/mods/upstream/caveman").join(path)).unwrap()
}
fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[test]
fn the_catalog_caveman_is_a_pin_of_its_recipe_upstreams_rule_file_license_and_notice() {
    let e = catalog_entry();
    assert_eq!(e["repo"], "github.com/beelol/overseer-mod-caveman");
    // v5 is the repository's first public release.
    assert_eq!((e["ref"].as_str(), e["commit"].as_str()), (Some("v5"), Some("62f72cdadb548f7e1743e38ac4863d7a0c014997")));
    assert_eq!(e["fingerprint"], "9ab03ac44265ac35ed3f50758dffdb843af86953a2e85d290daf3f406eda80b4", "overseerd mod-lock of v5");
    assert!(e.get("manifest").is_none(), "the catalog holds no mod content");
    // The mod is its recipe, its lock and upstream's three files: nothing else of upstream's.
    let paths: Vec<&str> = e["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
    assert_eq!(paths, [".sources.lock", ".sources/caveman/LICENSE", ".sources/caveman/NOTICE", ".sources/caveman/skills/caveman/SKILL.md", "mod.toml"]);
    let skill = e["files"].as_array().unwrap().iter().find(|f| f["path"] == ".sources/caveman/skills/caveman/SKILL.md").unwrap();
    assert_eq!((skill["sha256"].as_str(), skill["bytes"].as_u64()), (Some("415d43518f2b1a9498c15a445d4657117b129ee5e81b19454ce348439cc6672b"), Some(4678)));
}

#[test]
fn the_lock_pins_that_commit_and_hash_and_the_style_text_is_upstreams_file() {
    let t = tmp();
    // Stand-in for github.com/JuliusBrussee/caveman: upstream's files plus one the mod must not read.
    let base = t.path().join("github");
    let up = base.join(format!("{UPSTREAM}.git"));
    for path in [SKILL, "LICENSE", "NOTICE"] {
        let p = up.join(path);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, upstream_file(path)).unwrap();
    }
    std::fs::write(up.join("README.md"), "NOT-READ-BY-THE-MOD\n").unwrap();
    git(&up, &["init", "-q", "-b", "main"]);
    git(&up, &["add", "-A"]);
    git(&up, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "chore: upstream stand-in"]);
    let stand_in = git(&up, &["rev-parse", "HEAD"]);
    // A recipe like the catalog's, written here, pinned to the stand-in's commit.
    let dir = t.path().join("caveman");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 3\nid = \"upstream-style\"\nname = \"Upstream style\"\nversion = \"1\"\nsummary = \"Fixture\"\n\n[sources.caveman]\ngithub = \"{UPSTREAM}\"\ncommit = \"{stand_in}\"\ntrack = \"tags\"\ninclude = [\"LICENSE\", \"NOTICE\"]\n\n[[hooks.turn]]\naction = \"add_text\"\ntarget = \"system\"\nslot = \"style\"\nsource = \"caveman\"\nfile = \"{SKILL}\"\n")).unwrap();

    let capture = t.path().join("claude.jsonl");
    let harness = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let env = [("OVERSEER_TEST_AUTO_DISABLED", "1".to_string()), ("OVERSEER_TEST_GITHUB_BASE", base.display().to_string()),
        ("OVERSEER_CLAUDE_PATH", harness.display().to_string()), ("MODS_CAPTURE_FILE", capture.display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE".into()), ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").display().to_string())];
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    let d = Daemon::start(&env);
    let p = d.call("mods.preview", json!({"source": dir.display().to_string(), "operation": "install"}));
    let skill = upstream_file(SKILL);
    assert_eq!(p["contents"][".sources/caveman/skills/caveman/SKILL.md"].as_str().unwrap().as_bytes(), &skill[..]);
    assert!(p["contents"].get(".sources/caveman/README.md").is_none(), "only the files the recipe names are read");

    // The lock pins the commit and exactly upstream's file and hash.
    let lock_text = p["contents"][".sources.lock"].as_str().unwrap();
    let lock: Value = serde_json::from_str(lock_text).unwrap();
    let source = &lock["sources"]["caveman"];
    assert_eq!((source["github"].as_str(), source["commit"].as_str()), (Some(UPSTREAM), Some(stand_in.as_str())));
    let skill_lock = source["files"].as_array().unwrap().iter().find(|f| f["path"] == SKILL).unwrap();
    assert_eq!((skill_lock["sha256"].as_str(), skill_lock["bytes"].as_u64()), (Some(sha256(&skill).as_str()), Some(skill.len() as u64)));
    for path in ["LICENSE", "NOTICE"] {
        assert_eq!(p["contents"][format!(".sources/caveman/{path}")].as_str().unwrap().as_bytes(), &upstream_file(path)[..], "{path} travels with the rule file");
    }

    // On, the next turn's style text is upstream's file.
    let v = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"]}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"],
        "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let argv = launch(&d, t.path(), &capture);
    let text = String::from_utf8(skill).unwrap();
    assert!(argv.contains(text.trim()), "the style text is upstream's SKILL.md: {argv}");
}

/// One fixture Claude Code launch: its whole command line, the appended system prompt included.
fn launch(d: &Daemon, t: &Path, capture: &Path) -> String {
    let r = repo(&t.join("work"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"})));
    d.wait_done(&run, 30);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if let Some(row) = rows.first() {
            return row["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join("\n");
        }
        assert!(Instant::now() < deadline, "no launch captured");
        std::thread::sleep(Duration::from_millis(25));
    }
}
