//! The four text mods as recipes (docs/rfcs/mods-recipes.md, R3): Overtune, Clear prose, No
//! watermarks and Caveman install from stand-ins for their repositories, and a fixture launch gets
//! the exact text of each file the recipe names. Installs from before the recipes keep working and
//! see the recipe as an update. No model is called.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{path::Path, time::{Duration, Instant}};

fn install(d: &Daemon, source: &str) -> Value {
    let p = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    let v = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"]}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"],
        "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    v
}
fn unbind_all(d: &Daemon) {
    for b in d.call("mods.list", json!({}))["bindings"].as_array().unwrap().clone() {
        if b["enabled"] == true && !b["id"].as_str().unwrap_or("").starts_with("builtin-") {
            let revision = d.call("mods.list", json!({}))["revision"].clone();
            let mut binding = json!({});
            for k in ["id", "mod_id", "version", "fingerprint", "scope", "required", "locked", "filters"] { binding[k] = b[k].clone(); }
            binding["enabled"] = json!(false);
            d.call("mods.bind", json!({"expected_revision": revision, "binding": binding}));
        }
    }
}
/// One fixture Claude Code launch: its whole command line, the appended system prompt included.
fn launch(d: &Daemon, t: &Path, capture: &Path) -> String {
    let n = std::fs::read_to_string(capture).unwrap_or_default().lines().count();
    let r = repo(&t.join(format!("work-{n}")));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"})));
    d.wait_done(&run, 30);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() > n {
            return rows[n]["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join("\n");
        }
        assert!(Instant::now() < deadline, "no launch captured");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn fixture(name: &str) -> String {
    std::fs::read_to_string(repo_root().join(format!("fixtures/mods/{name}"))).unwrap()
}
fn start(t: &Path, catalog: Option<(&Path, &Path)>) -> (Daemon, std::path::PathBuf) {
    let capture = t.join("claude.jsonl");
    let harness = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let mut env = vec![("OVERSEER_TEST_AUTO_DISABLED".to_string(), "1".to_string()),
        ("OVERSEER_CLAUDE_PATH".into(), harness.display().to_string()), ("MODS_CAPTURE_FILE".into(), capture.display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH".into(), "MODS_CAPTURE_FILE".into()), ("OVERSEER_TEST_SYSTEM_HOME".into(), t.join("sys").display().to_string())];
    if let Some((base, catalog)) = catalog {
        env.push(("OVERSEER_TEST_GITHUB_BASE".into(), base.display().to_string()));
        env.push(("OVERSEER_TEST_MOD_CATALOG".into(), catalog.display().to_string()));
    }
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    (Daemon::start(&env), capture)
}

#[test]
fn the_four_text_mods_deliver_the_exact_text_their_recipes_name() {
    let t = tmp();
    let (d, capture) = start(t.path(), None);
    // Overtune reads three files of its repository: the recipe, the acknowledgment and AGENTS.md.
    let overtune = install(&d, "bundled:overtune");
    let mut files: Vec<&str> = overtune["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
    files.sort();
    assert_eq!(files, vec![".sources.lock", "AGENTS.md", "mod.toml", "overtune-acknowledgment.md"], "{overtune}");
    let text = launch(&d, t.path(), &capture);
    let ack = fixture("catalog/overtune/overtune-acknowledgment.md");
    let pack = fixture("catalog/overtune/AGENTS.md");
    let (a, p) = (text.find(ack.trim()).expect("the acknowledgment"), text.find(pack.trim()).expect("the pack"));
    assert!(a < p, "the acknowledgment comes first: {text}");
    unbind_all(&d);
    // Caveman and Clear prose: their style text, exactly.
    install(&d, "bundled:caveman");
    assert!(launch(&d, t.path(), &capture).contains(fixture("catalog/caveman/style.md").trim()));
    unbind_all(&d);
    install(&d, "bundled:clear-prose");
    assert!(launch(&d, t.path(), &capture).contains(fixture("catalog/clear-prose/style.md").trim()));
    unbind_all(&d);
    // A schema 3 recipe with git hooks: its rules and its Claude Code settings file.
    let nw = install(&d, &repo_root().join("fixtures/mods/git-guard").display().to_string());
    assert_eq!(nw["manifest"]["schema_version"], 3);
    assert_eq!(nw["tier"], "harness_commands");
    let text = launch(&d, t.path(), &capture);
    assert!(text.contains(fixture("git-guard/rules.md").lines().next().unwrap()) && text.contains("--settings"), "{text}");
}

#[test]
fn caveman_and_clear_prose_share_the_one_style_slot() {
    let t = tmp();
    let (d, capture) = start(t.path(), None);
    install(&d, "bundled:caveman");
    // A second style at the same scope is refused: there is one style slot.
    let p = d.call("mods.preview", json!({"source": "bundled:clear-prose", "operation": "install"}));
    let prose = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    let e = d.try_call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": prose["id"], "version": prose["version"],
        "fingerprint": prose["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}})).unwrap_err();
    assert!(e.contains("Styles conflict"), "{e}");
    let text = launch(&d, t.path(), &capture);
    assert!(text.contains(fixture("catalog/caveman/style.md").trim()) && !text.contains(fixture("catalog/clear-prose/style.md").trim()), "{text}");
}

#[test]
fn an_install_from_before_the_recipes_keeps_its_text_and_sees_the_recipe_as_an_update() {
    let t = tmp();
    // GitHub as it was before the recipes: Caveman at a schema 2 commit.
    let base = t.path().join("github");
    std::fs::create_dir_all(base.join("beelol")).unwrap();
    let dir = base.join("beelol/overseer-mod-caveman.git");
    assert!(std::process::Command::new("cp").arg("-Rp").arg(catalog().base.join("beelol/overseer-mod-caveman.git")).arg(&dir).status().unwrap().success());
    let recipe_commit = git(&dir, &["rev-parse", "HEAD"]);
    git(&dir, &["checkout", "-q", "-b", "old"]);
    let old = t.path().join("old-caveman");
    std::fs::create_dir_all(&old).unwrap();
    std::fs::write(old.join("mod.toml"), "schema_version = 2\nid = \"caveman\"\nname = \"Caveman\"\nversion = \"2\"\nsummary = \"Terse replies.\"\nsource = \"Overseer bundled\"\n\n[[hooks.turn]]\naction = \"add_text\"\ntarget = \"system\"\nslot = \"style\"\nfile = \"style.md\"\n").unwrap();
    std::fs::write(old.join("style.md"), "FIXTURE-CAVEMAN-BEFORE-RECIPES\n").unwrap();
    std::fs::copy(old.join("mod.toml"), dir.join("mod.toml")).unwrap();
    std::fs::copy(old.join("style.md"), dir.join("style.md")).unwrap();
    git(&dir, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "chore: before recipes"]);
    git(&dir, &["tag", "v0"]);
    let old_commit = git(&dir, &["rev-parse", "HEAD"]);
    git(&dir, &["checkout", "-q", "main"]);
    let out = std::process::Command::new(BIN).arg("mod-lock").arg(&old).output().unwrap();
    let old_lock: Value = serde_json::from_slice(&out.stdout).unwrap();
    let mut entries: Value = serde_json::from_str(&std::fs::read_to_string(&catalog().catalog).unwrap()).unwrap();
    let new_entry = entries.as_array().unwrap().iter().find(|e| e["id"] == "caveman").unwrap().clone();
    {
        let e = entries.as_array_mut().unwrap().iter_mut().find(|e| e["id"] == "caveman").unwrap();
        e["ref"] = json!("v0");
        e["commit"] = json!(old_commit);
        e["fingerprint"] = old_lock["fingerprint"].clone();
        e["manifest"] = json!(std::fs::read_to_string(old.join("mod.toml")).unwrap());
    }
    let before = t.path().join("catalog-before.json");
    std::fs::write(&before, entries.to_string()).unwrap();
    let (mut d, capture) = start(t.path(), Some((&base, &before)));
    let installed = install(&d, "bundled:caveman");
    assert!(launch(&d, t.path(), &capture).contains("FIXTURE-CAVEMAN-BEFORE-RECIPES"));
    // A new Overseer: the catalog names the recipe. The install and its switch are unchanged.
    let after = t.path().join("catalog-after.json");
    let mut entries = entries.clone();
    *entries.as_array_mut().unwrap().iter_mut().find(|e| e["id"] == "caveman").unwrap() = new_entry.clone();
    std::fs::write(&after, entries.to_string()).unwrap();
    d.shutdown();
    for (k, v) in d.env.iter_mut() { if k == "OVERSEER_TEST_MOD_CATALOG" { *v = after.display().to_string(); } }
    d.spawn();
    let list = d.call("mods.list", json!({}));
    assert!(list["installed"].as_array().unwrap().iter().any(|v| v["fingerprint"] == installed["fingerprint"]));
    assert!(launch(&d, t.path(), &capture).contains("FIXTURE-CAVEMAN-BEFORE-RECIPES"), "the old switch keeps its version");
    let update = list["updates"].as_array().unwrap().iter().find(|u| u["mod_id"] == "caveman").expect("the recipe is an update").clone();
    assert_eq!(update["commit"], recipe_commit.as_str());
    let p = d.call("mods.preview", json!({"source": update["source"], "operation": "update"}));
    assert_eq!(p["fingerprint"], new_entry["fingerprint"]);
    let accepted = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"], "move_bindings": true}));
    assert_eq!(accepted["moved_bindings"].as_array().unwrap().len(), 1, "{accepted}");
    let text = launch(&d, t.path(), &capture);
    assert!(text.contains(fixture("catalog/caveman/style.md").trim()) && !text.contains("BEFORE-RECIPES"), "{text}");
}
