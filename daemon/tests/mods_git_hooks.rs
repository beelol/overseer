//! A mod's `git_hook` steps check the git commands an agent runs (AC-329), shown with the
//! synthetic git-guard fixture mod (`fixtures/mods/git-guard`). A fixture
//! harness runs git the way an agent would: an attributed commit and a `claude/` branch are
//! refused with the mod's reasons, a plain commit and branch go ahead, the repository's own hook
//! still runs, no repository, worktree or global git config changes, and the run's hook folder is
//! gone when the run ends. No model is called.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, time::{Duration, Instant}};

fn install(d: &Daemon, source: &Path) -> Value {
    let preview = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    let hooks: Vec<Value> = preview["permissions"][0]["git_hooks"].as_array().cloned().unwrap_or_default();
    assert_eq!(hooks, vec![json!("commit-msg"), json!("reference-transaction"), json!("pre-push")], "{preview}");
    assert_eq!(preview["permissions"][0]["network"], false);
    let version = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": version["id"], "version": version["version"],
        "fingerprint": version["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    version
}
fn capture(path: &Path, count: usize) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(path).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() >= count { return rows; }
        assert!(Instant::now() < deadline, "the fixture harness never reported: {rows:?}");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn settle(d: &Daemon, run: &str) {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let status = d.run(run)["status"].as_str().unwrap_or_default().to_string();
        if !["queued", "starting", "running"].contains(&status.as_str()) { return; }
        assert!(Instant::now() < deadline, "the fixture run did not end: {status}");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn step<'a>(row: &'a Value, name: &str) -> &'a Value {
    row["steps"].as_array().unwrap().iter().find(|s| s["name"] == name).unwrap_or_else(|| panic!("no step {name}: {row}"))
}
fn file_bytes(path: &Path) -> Option<Vec<u8>> {
    std::fs::read(path).ok()
}

/// One repository with its own commit-msg hook (as husky and the like install), and what its
/// configuration looked like before any run.
struct Repo { dir: PathBuf, marker: PathBuf, config: Vec<u8> }
fn repository(root: &Path) -> Repo {
    let dir = repo(&root.join("repo"));
    let marker = root.join("repo-hook-ran");
    let hook = dir.join(".git/hooks/commit-msg");
    std::fs::write(&hook, format!("#!/bin/sh\necho \"$1\" >> '{}'\n", marker.display())).unwrap();
    std::fs::set_permissions(&hook, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let config = std::fs::read(dir.join(".git/config")).unwrap();
    Repo { dir, marker, config }
}

fn check(d: &Daemon, capture_file: &Path, nth: usize, run: &str, repo: &Repo, workspace: &str, harness: &str) -> Value {
    settle(d, run);
    let row = capture(capture_file, nth + 1)[nth].clone();
    let attributed = step(&row, "attributed");
    assert_ne!(attributed["status"], 0, "{harness} {workspace}: an attributed commit is refused: {row}");
    let why = attributed["stderr"].as_str().unwrap();
    assert!(why.contains("git-guard fixture") && why.contains("Co-Authored-By"), "{harness}: the reason names the trailer: {why}");
    assert_eq!(step(&row, "clean")["status"], 0, "{harness} {workspace}: a plain commit goes ahead: {row}");
    let branch = step(&row, "tool-branch");
    assert_ne!(branch["status"], 0, "{harness} {workspace}: a claude/ branch is refused: {row}");
    assert!(branch["stderr"].as_str().unwrap().contains("tool prefix"), "{row}");
    assert_eq!(step(&row, "plain-branch")["status"], 0, "{row}");
    // The repository's own hook still ran, once, for the commit that went ahead.
    let ran = std::fs::read_to_string(&repo.marker).unwrap_or_default();
    assert_eq!(ran.lines().count(), nth + 1, "{harness} {workspace}: the repository's own commit-msg hook runs after the mod's check: {ran:?}");
    // Git found the run's folder through its environment, not through any config file.
    let params = row["git_config_parameters"].as_str().unwrap_or_default();
    assert!(params.contains("'core.hooksPath'="), "{row}");
    let folder = d.home.path().join("runs").join(run).join("git-hooks");
    assert!(params.contains(&folder.display().to_string()) || params.contains(&std::fs::canonicalize(d.home.path()).unwrap().join("runs").join(run).join("git-hooks").display().to_string()), "{params}");
    assert_eq!(std::fs::read(repo.dir.join(".git/config")).unwrap(), repo.config, "the repository's config is untouched");
    assert!(!repo.dir.join(".git/config.worktree").exists());
    // The run's hook folder ends with the run.
    let deadline = Instant::now() + Duration::from_secs(10);
    while folder.exists() {
        assert!(Instant::now() < deadline, "the run's git hook folder outlived the run: {}", folder.display());
        std::thread::sleep(Duration::from_millis(25));
    }
    // Every check is recorded with what it decided.
    let calls = d.call("mods.hooks", json!({"run_id": run}))["calls"].as_array().cloned().unwrap();
    let git: Vec<&Value> = calls.iter().filter(|c| c["hook"] == "git_hook").collect();
    assert!(git.iter().any(|c| c["detail"]["git_hook"] == "commit-msg" && c["detail"]["decision"] == "refuse"), "{calls:?}");
    assert!(git.iter().any(|c| c["detail"]["git_hook"] == "commit-msg" && c["detail"]["decision"] == "allow"), "{calls:?}");
    assert!(git.iter().any(|c| c["detail"]["git_hook"] == "reference-transaction" && c["detail"]["decision"] == "refuse"), "{calls:?}");
    row
}

#[test]
fn every_harness_refuses_attributed_commits_and_tool_branches_and_keeps_the_repository_hook() {
    let t = tmp();
    let capture_file = t.path().join("git.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/git-hooks-cli.js");
    let global = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".gitconfig"));
    let global_before = global.as_deref().and_then(file_bytes);
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()),
        ("GIT_HOOKS_CAPTURE", capture_file.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "GIT_HOOKS_CAPTURE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);
    install(&d, &repo_root().join("fixtures/mods/git-guard"));
    let repo = repository(t.path());
    let mut nth = 0;
    let mut evidence = Vec::new();
    for (harness, workspace) in [("claude", "worktree"), ("codex", "worktree"), ("opencode", "worktree"), ("claude", "current")] {
        let mut task = json!({"repo": repo.dir, "harness": harness, "prompt": "Commit the fixture file.", "workspace_mode": workspace});
        if harness == "claude" { task["model"] = json!("fixture"); }
        if harness == "opencode" { task["profile_id"] = json!("system-opencode"); }
        let run = run_id(&d.call("task.create", task));
        let row = check(&d, &capture_file, nth, &run, &repo, workspace, harness);
        if harness == "claude" {
            // Claude Code also gets the settings file with the pull request guard.
            let argv = row["argv"].as_array().unwrap();
            assert!(argv.iter().any(|a| a == "--settings"), "{argv:?}");
        }
        evidence.push(json!({"harness": harness, "workspace": workspace, "steps": row["steps"]}));
        nth += 1;
    }
    assert_eq!(global.as_deref().and_then(file_bytes), global_before, "the global git config is untouched");
    if let Some(dir) = std::env::var_os("GIT_HOOKS_EVIDENCE_DIR") {
        let text = serde_json::to_string_pretty(&evidence).unwrap();
        let text = match std::env::var("HOME") { Ok(h) if !h.is_empty() => text.replace(&h, "~"), _ => text };
        std::fs::write(Path::new(&dir).join("git-hooks-every-harness.json"), text).unwrap();
    }
}

#[test]
fn git_hook_steps_are_checked_at_install() {
    let t = tmp();
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let source = t.path().join("bad");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("check.sh"), "printf '{}'\n").unwrap();
    let manifest = |hook: &str, git_hook: &str| format!("schema_version = 2\nid = \"bad-hook\"\nname = \"Bad\"\nversion = \"1\"\nsummary = \"Fixture\"\nsource = \"fixture\"\n\n[[hooks.{hook}]]\naction = \"git_hook\"\ngit_hook = \"{git_hook}\"\nfile = \"check.sh\"\ninterpreter = \"sh\"\n");
    std::fs::write(source.join("mod.toml"), manifest("before_launch", "post-checkout")).unwrap();
    let e = d.try_call("mods.preview", json!({"source": source, "operation": "install"})).unwrap_err();
    assert!(e.contains("git_hook names one of"), "{e}");
    std::fs::write(source.join("mod.toml"), manifest("turn", "commit-msg")).unwrap();
    let e = d.try_call("mods.preview", json!({"source": source, "operation": "install"})).unwrap_err();
    assert!(e.contains("git_hook belongs to before_launch"), "{e}");
    // A git_hook step is a program, nothing more: it cannot carry arguments or environment.
    std::fs::write(source.join("mod.toml"), manifest("before_launch", "commit-msg") + "env = { GIT_DIR = \"/x\" }\n").unwrap();
    assert!(d.try_call("mods.preview", json!({"source": source, "operation": "install"})).is_err());
}
