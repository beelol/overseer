//! A new agent's worktree starts from its repository's latest default branch: the daemon fetches the
//! remote first, so an agent never audits a local branch that is commits behind. Real daemon binary,
//! real Git, a local bare repository standing in for the remote. The owner's branches never move; a
//! base the owner chose is used as it is; offline or without a remote the agent starts from the local
//! branch and its chat says so in plain words.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// The owner's clone and its remote, with the remote's main `ahead` commits past the clone's main.
fn behind(root: &Path, ahead: usize) -> (PathBuf, PathBuf, String) {
    let seed = repo(&root.join("seed"));
    let remote = root.join("remote.git");
    git(root, &["clone", "-q", "--bare", seed.to_str().unwrap(), remote.to_str().unwrap()]);
    git(root, &["clone", "-q", remote.to_str().unwrap(), root.join("owner").to_str().unwrap()]);
    let owner = std::fs::canonicalize(root.join("owner")).unwrap();
    for i in 0..ahead {
        std::fs::write(seed.join(format!("merged-{i}.txt")), "merged\n").unwrap();
        git(&seed, &["add", "."]);
        git(&seed, &["commit", "-q", "-m", &format!("merged {i}")]);
    }
    git(&seed, &["push", "-q", remote.to_str().unwrap(), "main"]);
    let tip = git(&seed, &["rev-parse", "HEAD"]);
    (owner, remote, tip)
}

fn start(d: &Daemon, repo: &Path, extra: Value) -> Value {
    let mut p = json!({"repo": repo, "harness": "generic", "workspace_mode": "worktree", "program": "/bin/sh", "args": ["-c", "true"], "prompt": "", "title": "audit"});
    for (k, v) in extra.as_object().unwrap() { p[k] = v.clone(); }
    d.call("task.create", p)
}

fn base_notes(d: &Daemon, run: &str) -> Vec<String> {
    d.events(run).iter().filter(|e| e["kind"] == "worktree_base").map(|e| e["payload"]["summary"].as_str().unwrap_or("").to_string()).collect()
}

/// The owner's branches: every local branch except the ones Overseer made for its agents.
fn branches(repo: &Path) -> String {
    git(repo, &["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"]).lines().filter(|l| !l.starts_with("refs/heads/overseer/")).collect::<Vec<_>>().join("\n")
}

#[test]
fn a_new_worktree_starts_from_the_remote_tip_and_the_owners_branches_stay_put() {
    let tmp = tmp();
    let (owner, _remote, tip) = behind(tmp.path(), 3);
    let before = (branches(&owner), git(&owner, &["rev-parse", "HEAD"]), git(&owner, &["status", "--porcelain"]));
    let d = Daemon::start(&[]);
    let created = start(&d, &owner, json!({}));
    let run = run_id(&created);
    d.wait_done(&run, 30);
    let ws = ws_path(&d, &created);
    assert_eq!(git(&ws, &["rev-parse", "HEAD"]), tip, "the worktree has the remote's latest main");
    assert!(ws.join("merged-2.txt").exists());
    assert_eq!(created["task"]["fork_commit"], tip.as_str(), "the review's start is the commit it started from");
    assert_eq!((branches(&owner), git(&owner, &["rev-parse", "HEAD"]), git(&owner, &["status", "--porcelain"])), before,
        "the owner's local branches, checkout and files did not change");
    assert!(base_notes(&d, &run).is_empty(), "nothing to say when it started from the latest");
}

#[test]
fn a_base_the_owner_chose_is_used_as_it_is() {
    let tmp = tmp();
    let (owner, _remote, tip) = behind(tmp.path(), 2);
    let local = git(&owner, &["rev-parse", "main"]);
    let d = Daemon::start(&[]);
    let created = start(&d, &owner, json!({"target_ref": "main"}));
    let run = run_id(&created);
    d.wait_done(&run, 30);
    let ws = ws_path(&d, &created);
    assert_eq!(git(&ws, &["rev-parse", "HEAD"]), local);
    assert_ne!(local, tip);
    assert!(base_notes(&d, &run).is_empty());
}

#[test]
fn offline_or_without_a_remote_it_starts_from_the_local_branch_with_a_plain_note() {
    let tmp = tmp();
    let (owner, remote, _) = behind(tmp.path(), 1);
    let local = git(&owner, &["rev-parse", "HEAD"]);
    std::fs::rename(&remote, tmp.path().join("unreachable.git")).unwrap();
    let d = Daemon::start(&[]);
    let created = start(&d, &owner, json!({}));
    let run = run_id(&created);
    d.wait_done(&run, 30);
    assert_eq!(git(&ws_path(&d, &created), &["rev-parse", "HEAD"]), local);
    let notes = base_notes(&d, &run);
    assert_eq!(notes, vec![format!("Overseer couldn't reach origin to get its latest default branch, so the agent starts from your local main ({}), which may be behind.", &local[..7])]);

    let alone = repo(&tmp.path().join("alone"));
    let sha = git(&alone, &["rev-parse", "HEAD"]);
    let created = start(&d, &alone, json!({}));
    let run = run_id(&created);
    d.wait_done(&run, 30);
    assert_eq!(git(&ws_path(&d, &created), &["rev-parse", "HEAD"]), sha);
    assert_eq!(base_notes(&d, &run), vec![format!("This repository has no remote, so the agent starts from your local main ({}).", &sha[..7])]);
}
