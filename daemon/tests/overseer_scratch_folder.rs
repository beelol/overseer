//! The owner's standalone report: "Start as an agent" started a Codex agent "in
//! scratch", Overseer's own conversation folder. Against the real daemon (no harness runs): no agent
//! is started there, and `repo.inspect` marks it so no composer offers it as a project.
mod common;
use common::*;
use serde_json::json;

#[test]
fn no_agent_is_started_in_overseers_own_conversation_folder() {
    let root = tmp();
    let d = Daemon::start(&[("OVERSEER_CODEX_PATH", "/nonexistent/codex"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let repo = repo(&root.path().join("web-app"));
    // Overseer's own conversation folder: no agent there, and no composer offers it.
    let scratch = std::path::PathBuf::from(d.call("hello", json!({}))["data_dir"].as_str().unwrap()).join("overseer").join("scratch");
    d.call("overseer.session", json!({}));
    std::fs::create_dir_all(&scratch).unwrap();
    let scratch = repo_in(&scratch);
    let refused = d.try_call("task.create", json!({"repo": scratch, "harness": "claude", "prompt": "say done", "title": "in scratch"})).unwrap_err();
    assert!(refused.contains("Overseer's own conversation folder"), "{refused}");
    assert_eq!(d.call("repo.inspect", json!({"path": scratch}))["overseer_own"], true);
    assert_eq!(d.call("repo.inspect", json!({"path": repo}))["overseer_own"], false);
    // Overseer itself may not be asked to start one there either.
    let proposed = d.try_call("overseer.propose", json!({"actions": [{"action": "start", "repo": scratch, "prompt": "say done", "harness": "codex"}], "source": "api"})).unwrap_err();
    assert!(proposed.contains("Overseer's own conversation folder"), "{proposed}");
}

/// A Git repository at `dir` (already created), as Overseer's own folder is.
fn repo_in(dir: &std::path::Path) -> std::path::PathBuf {
    if !dir.join(".git").exists() {
        for args in [vec!["init", "-q", "-b", "main"], vec!["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "x"]] {
            assert!(std::process::Command::new("git").args(&args).current_dir(dir).status().unwrap().success());
        }
    }
    dir.to_path_buf()
}
