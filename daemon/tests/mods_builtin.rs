//! Built-in "your settings" mods (mods RFC): listed with their paths, on for all
//! agents and off for Overseer's session by default, never dropped by another mod, and never
//! writing to the account folders. The Claude fixture records its exact launch arguments.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

fn captures(path: &Path, count: usize) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        if rows.len() >= count {
            return rows;
        }
        assert!(
            Instant::now() < deadline,
            "fixture capture missing: {rows:?}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}
fn settle(d: &Daemon, run: &str) {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let state = d.call("state", json!({"include_hidden":true}));
        let status = state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == run)
            .map(|r| r["status"].as_str().unwrap_or_default().to_string())
            .unwrap_or_default();
        if !["queued", "starting", "running"].contains(&status.as_str()) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "fixture run did not settle: {status}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}
fn sources(capture: &Value) -> Vec<String> {
    capture["argv"]
        .as_array()
        .unwrap()
        .windows(2)
        .filter(|pair| pair[0] == "--setting-sources")
        .map(|pair| pair[1].as_str().unwrap().to_string())
        .collect()
}
fn tree(root: &Path) -> Vec<(PathBuf, Vec<u8>, std::time::SystemTime)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let meta = std::fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                stack.push(path.clone());
            }
            let bytes = if meta.is_file() {
                std::fs::read(&path).unwrap()
            } else {
                vec![]
            };
            out.push((path, bytes, meta.modified().unwrap()));
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}
fn bind(d: &Daemon, binding: Value) -> Value {
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call(
        "mods.bind",
        json!({"expected_revision":revision,"binding":binding}),
    )["binding"]
        .clone()
}
fn builtin(list: &Value, id: &str) -> Value {
    list["builtin"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap()
        .clone()
}

#[test]
fn your_settings_are_builtin_mods_that_other_mods_never_turn_off() {
    let t = tmp();
    let sys = t.path().join("sys");
    let home = t.path().join("home");
    for (dir, file) in [
        (sys.join(".claude"), "CLAUDE.md"),
        (sys.join(".claude"), "settings.json"),
        (sys.join(".codex"), "AGENTS.md"),
        (sys.join(".codex"), "config.toml"),
        (home.join(".config/opencode"), "opencode.json"),
    ] {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(file), format!("the owner's own {file}\n")).unwrap();
    }
    let before_sys = tree(&sys);
    let before_home = tree(&home);
    let capture = t.path().join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
        ("OVERSEER_TEST_SYSTEM_HOME", sys.to_str().unwrap()),
        ("HOME", home.to_str().unwrap()),
    ]);

    // Listed with their exact paths; on for all agents, off for Overseer's session.
    let list = d.call("mods.list", json!({}));
    assert_eq!(
        list["installed"],
        json!([]),
        "built-ins are not library installs"
    );
    assert_eq!(list["bindings"], json!([]), "defaults are not stored rows");
    let names: Vec<_> = list["builtin"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["manifest"]["name"].clone())
        .collect();
    assert_eq!(
        names,
        vec![
            json!("Claude Code settings"),
            json!("Codex settings"),
            json!("OpenCode settings")
        ]
    );
    let claude = builtin(&list, "claude-settings");
    let folders = claude["builtin"]["folders"].as_array().unwrap();
    let desktop = folders
        .iter()
        .find(|row| row["kind"] == "desktop")
        .expect("the desktop-linked account's folder");
    assert_eq!(desktop["folder"], sys.join(".claude").display().to_string());
    assert!(desktop["paths"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["path"] == sys.join(".claude/CLAUDE.md").display().to_string()));
    let defaults = claude["bindings"].as_array().unwrap();
    assert!(defaults.iter().any(|b| b["scope"]["kind"] == "all_agents"
        && b["enabled"] == true
        && b["actor"] == "default"));
    assert!(defaults
        .iter()
        .any(|b| b["scope"]["kind"] == "overseer" && b["enabled"] == false));
    let opencode = builtin(&list, "opencode-settings");
    assert_eq!(
        opencode["builtin"]["off"][0]["applied"], false,
        "OpenCode off is marked as not applied"
    );
    assert!(opencode["builtin"]["folders"][0]["folder"]
        .as_str()
        .unwrap()
        .ends_with(".config/opencode"));
    let codex = builtin(&list, "codex-settings");
    assert_eq!(
        codex["builtin"]["off"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["harness"] == "codex-app")
            .unwrap()["launch"],
        "CODEX_HOME with login and sessions only"
    );

    // Built-ins cannot be removed, their defaults cannot be deleted, and their ids cannot be taken.
    let removed = d.try_call("mods.remove", json!({"mod_id":"claude-settings","fingerprint":claude["fingerprint"],"confirm":true,"expected_revision":list["revision"]}));
    assert!(removed.unwrap_err().contains("cannot be removed"));
    let unbound = d.try_call("mods.unbind", json!({"binding_id":"builtin-claude-settings-all-agents","expected_revision":list["revision"]}));
    assert!(unbound.unwrap_err().contains("turn it on or off"));
    let moved = d.try_call("mods.bind", json!({"expected_revision":list["revision"],"binding":{"id":"builtin-claude-settings-all-agents",
        "mod_id":"claude-settings","version":"1","fingerprint":claude["fingerprint"],"scope":{"kind":"watchers"},"enabled":true}}));
    assert!(moved.unwrap_err().contains("keeps its mod and scope"));
    let imposter = t.path().join("imposter");
    std::fs::create_dir_all(&imposter).unwrap();
    std::fs::write(
        imposter.join("mod.toml"),
        standin_manifest("caveman")
            .replace("id = \"caveman\"", "id = \"claude-settings\""),
    )
    .unwrap();
    std::fs::copy(
        repo_root().join("fixtures/mods/catalog/caveman/style.md"),
        imposter.join("style.md"),
    )
    .unwrap();
    let taken = d.try_call(
        "mods.preview",
        json!({"source":imposter,"operation":"install"}),
    );
    assert!(
        taken.unwrap_err().contains("built-in"),
        "a folder mod cannot claim a built-in id"
    );

    // G7: a text mod on all agents with your settings on keeps the user sources.
    let preview = d.call(
        "mods.preview",
        json!({"source":"bundled:clear-prose","operation":"install"}),
    );
    let prose = d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"confirm":true}),
    )["version"]
        .clone();
    bind(
        &d,
        json!({"mod_id":prose["id"],"version":prose["version"],"fingerprint":prose["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true}),
    );
    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":"Inspect only.","workspace_mode":"worktree"})));
    settle(&d, &run);
    let first = &captures(&capture, 1)[0];
    assert!(
        first["argv"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "--append-system-prompt"),
        "the text mod reached the agent"
    );
    assert_eq!(
        sources(first),
        Vec::<String>::new(),
        "a text mod must not drop the harness settings: {first}"
    );
    assert_eq!(
        first["config_dir"],
        sys.join(".claude").display().to_string()
    );
    let why = d.call("mods.why", json!({"run_id":run}));
    assert_eq!(why["desired"]["user_settings"]["enabled"], true);
    assert_eq!(
        why["last_turn"]["plan"]["user_settings"]["mod_id"],
        "claude-settings"
    );
    assert_eq!(
        why["user_settings_folder"]["folder"],
        sys.join(".claude").display().to_string()
    );
    let shown = why["desired"]["decisions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["binding_id"] == "builtin-claude-settings-all-agents")
        .unwrap()
        .clone();
    assert_eq!(shown["status"], "selected");
    assert_eq!(shown["delivery"], "user_settings");

    // Agent-scope off beats the all-agents default: from the next turn only.
    let off = bind(
        &d,
        json!({"mod_id":"claude-settings","version":"1","fingerprint":claude["fingerprint"],
        "scope":{"kind":"agent","run_id":run},"enabled":false}),
    );
    assert_eq!(d.call("mods.why", json!({"run_id":run}))["pending"], true);
    d.call("run.follow_up", json!({"run_id":run,"prompt":"Continue."}));
    settle(&d, &run);
    let second = &captures(&capture, 2)[1];
    assert_eq!(
        sources(second),
        vec!["project,local".to_string()],
        "{second}"
    );
    assert!(
        second["argv"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a == "--append-system-prompt"),
        "the text mod still applies"
    );
    let why = d.call("mods.why", json!({"run_id":run}));
    assert_eq!(why["desired"]["user_settings"]["binding_id"], off["id"]);
    assert_eq!(
        why["desired"]["user_settings"]["off_route"],
        "claude_setting_sources_project_local"
    );

    // Turning the default off everywhere is an update of the default binding; removing the
    // stored change restores the default.
    let everywhere = bind(
        &d,
        json!({"id":"builtin-claude-settings-all-agents","mod_id":"claude-settings","version":"1",
        "fingerprint":claude["fingerprint"],"scope":{"kind":"all_agents"},"enabled":false}),
    );
    assert_eq!(everywhere["actor"], "owner");
    let other = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":"Another.","workspace_mode":"worktree"})));
    settle(&d, &other);
    assert_eq!(
        sources(&captures(&capture, 3)[2]),
        vec!["project,local".to_string()]
    );
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call(
        "mods.unbind",
        json!({"binding_id":"builtin-claude-settings-all-agents","expected_revision":revision}),
    );
    let restored = builtin(&d.call("mods.list", json!({})), "claude-settings");
    assert!(restored["bindings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|b| b["id"] == "builtin-claude-settings-all-agents"
            && b["enabled"] == true
            && b["actor"] == "default"));

    // Overseer's own session: off by default, so only project and local settings.
    let sent = d.call(
        "overseer.send",
        json!({"text":"What is running?","harness":"claude","model":"fixture"}),
    );
    let overseer = sent["run_id"].as_str().unwrap().to_string();
    settle(&d, &overseer);
    let fourth = &captures(&capture, 4)[3];
    assert_eq!(
        sources(fourth),
        vec!["project,local".to_string()],
        "{fourth}"
    );
    assert_eq!(
        d.call("mods.why", json!({"run_id":overseer}))["desired"]["user_settings"]["enabled"],
        false
    );

    // Nothing was written under the account folders.
    assert_eq!(
        tree(&sys),
        before_sys,
        "nothing under the desktop-linked folders may change"
    );
    assert_eq!(
        tree(&home),
        before_home,
        "nothing under HOME's settings may change"
    );
}
