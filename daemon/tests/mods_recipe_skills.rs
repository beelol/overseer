//! Skills from a source (docs/rfcs/mods-recipes.md, R5): the tstack recipe hands the harness the
//! same skill folder the schema 1 bundle did, byte for byte, read from a stand-in for
//! t3dotgg/tstack; `only` picks some skills; a SKILL.md that declares hooks is refused; and an
//! upstream change to one skill is an update showing that one file. No model is called.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{collections::BTreeMap, os::unix::fs::PermissionsExt, path::{Path, PathBuf}, time::{Duration, Instant}};

fn install(d: &Daemon, source: &str) -> Value {
    let p = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    let v = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"]}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"],
        "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    v
}
/// One fixture Claude Code launch; returns the plugin folder it was given.
fn plugin_dir(d: &Daemon, t: &Path, capture: &Path) -> PathBuf {
    let n = std::fs::read_to_string(capture).unwrap_or_default().lines().count();
    let r = repo(&t.join(format!("work-{n}")));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Inspect.", "workspace_mode": "worktree"})));
    d.wait_done(&run, 30);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() > n {
            let argv = rows[n]["argv"].as_array().unwrap().clone();
            let at = argv.iter().position(|a| a == "--plugin-dir").expect("native plugin delivery");
            return PathBuf::from(argv[at + 1].as_str().unwrap());
        }
        assert!(Instant::now() < deadline, "no launch captured");
        std::thread::sleep(Duration::from_millis(25));
    }
}
/// Every file under a folder: its bytes and whether it is executable.
fn tree(dir: &Path) -> BTreeMap<String, (Vec<u8>, bool)> {
    let mut out = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() { stack.push(p); continue; }
            let mode = std::fs::metadata(&p).unwrap().permissions().mode();
            out.insert(p.strip_prefix(dir).unwrap().display().to_string(), (std::fs::read(&p).unwrap(), mode & 0o111 != 0));
        }
    }
    out
}
fn start(t: &Path, extra: &[(&str, String)]) -> (Daemon, PathBuf) {
    let capture = t.join("claude.jsonl");
    let harness = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let mut env = vec![("OVERSEER_TEST_AUTO_DISABLED", "1".to_string()), ("OVERSEER_CLAUDE_PATH", harness.display().to_string()),
        ("MODS_CAPTURE_FILE", capture.display().to_string()), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE".into())];
    env.extend(extra.iter().cloned());
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    (Daemon::start(&env), capture)
}

#[test]
fn the_tstack_recipe_delivers_the_same_skill_folder_as_the_bundle_did() {
    let t = tmp();
    let (d, capture) = start(t.path(), &[]);
    let recipe = install(&d, "bundled:tstack");
    assert_eq!(recipe["manifest"]["schema_version"], 3);
    let from_recipe = tree(&plugin_dir(&d, t.path(), &capture));
    // A schema 1 skills bundle over the same synthetic upstream files, on its own switch.
    let p = d.call("mods.preview", json!({"source": schema1_skills_bundle(&t.path().join("bundle")).display().to_string(), "operation": "install"}));
    let legacy = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    let binding = d.call("mods.list", json!({}))["bindings"].as_array().unwrap().iter().find(|b| b["mod_id"] == "tstack").unwrap().clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"id": binding["id"], "mod_id": "tstack", "version": recipe["version"],
        "fingerprint": recipe["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": false}}));
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": "skills-sample", "version": legacy["version"],
        "fingerprint": legacy["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let from_bundle = tree(&plugin_dir(&d, t.path(), &capture));
    assert_eq!(from_recipe.keys().collect::<Vec<_>>(), from_bundle.keys().collect::<Vec<_>>());
    for (path, (bytes, exec)) in &from_bundle {
        if path == ".claude-plugin/plugin.json" { continue }
        assert_eq!(&from_recipe[path].0, bytes, "{path}");
        assert_eq!(from_recipe[path].1, *exec, "{path}: executable bit");
    }
    assert!(from_recipe["skills/babysit-pr/scripts/pr-wait"].1, "the helper stays executable");
    let names: Vec<&str> = from_recipe.keys().filter_map(|k| k.strip_prefix("skills/")?.strip_suffix("/SKILL.md")).collect();
    assert_eq!(names.len(), 9, "{names:?}");
}

fn upstream(base: &Path, files: &[(&str, &str)]) -> String {
    let dir = base.join("up/skills.git");
    if !dir.exists() { std::fs::create_dir_all(&dir).unwrap(); git(&dir, &["init", "-q", "-b", "main"]); }
    for (p, text) in files {
        let path = dir.join(p);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    git(&dir, &["add", "-A"]);
    git(&dir, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "chore: change"]);
    git(&dir, &["rev-parse", "HEAD"])
}
fn recipe(dir: &Path, commit: &str, only: &str) -> String {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 3\nid = \"skills-recipe\"\nname = \"Skills recipe\"\nversion = \"1\"\nsummary = \"Fixture.\"\n\n[sources.up]\ngithub = \"up/skills\"\ncommit = \"{commit}\"\ninclude = [\"LICENSE\"]\n\n[[hooks.before_launch]]\naction = \"add_skills\"\nsource = \"up\"\ndir = \"skills\"\n{only}\n")).unwrap();
    dir.display().to_string()
}

#[test]
fn only_picks_skills_hooks_are_refused_and_an_upstream_change_is_a_one_file_update() {
    let t = tmp();
    let base = t.path().join("github");
    let skill = |name: &str, body: &str| format!("---\nname: {name}\ndescription: Fixture skill {name}.\n---\n{body}\n");
    let c1 = upstream(&base, &[("LICENSE", "Fixture licence.\n"), ("skills/council/SKILL.md", &skill("council", "COUNCIL-V1")),
        ("skills/file-pr/SKILL.md", &skill("file-pr", "FILE-PR")), ("README.md", "not used\n")]);
    let (d, capture) = start(t.path(), &[("OVERSEER_TEST_GITHUB_BASE", base.display().to_string())]);
    let folder = recipe(&t.path().join("mod"), &c1, "only = [\"council\"]");
    let v = install(&d, &folder);
    assert_eq!(v["skills"], json!(["council"]));
    let delivered = tree(&plugin_dir(&d, t.path(), &capture));
    assert!(delivered.contains_key("skills/council/SKILL.md") && !delivered.contains_key("skills/file-pr/SKILL.md") && delivered.contains_key("LICENSE"), "{:?}", delivered.keys());
    // Upstream changes the one skill: an update with that one file's diff.
    upstream(&base, &[("README.md", "still not used\n")]);
    assert!(d.call("mods.list", json!({"check_updates": true}))["updates"].as_array().unwrap().is_empty());
    upstream(&base, &[("skills/council/SKILL.md", &skill("council", "COUNCIL-V2"))]);
    let updates = d.call("mods.list", json!({"check_updates": true}))["updates"].as_array().unwrap().clone();
    assert_eq!(updates.len(), 1, "{updates:?}");
    assert_eq!(updates[0]["files"], json!([".sources/up/skills/council/SKILL.md"]));
    let p = d.call("mods.preview", updates[0]["preview"].clone());
    let diff = p["diff"]["files"].as_array().unwrap().iter().find(|f| f["path"] == ".sources/up/skills/council/SKILL.md").unwrap()["diff"].as_str().unwrap().to_string();
    assert!(diff.contains("-COUNCIL-V1") && diff.contains("+COUNCIL-V2"), "{diff}");
    // A skill that declares hooks is refused, at install and as an update.
    let c3 = upstream(&base, &[("skills/council/SKILL.md", "---\nname: council\ndescription: x\nhooks:\n  PreToolUse: []\n---\nbody\n")]);
    recipe(&t.path().join("mod"), &c3, "");
    let e = d.try_call("mods.preview", json!({"source": folder, "operation": "install"})).unwrap_err();
    assert!(e.contains("declares hooks"), "{e}");
}
