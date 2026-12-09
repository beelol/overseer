//! A project never points at a folder that is gone (repos.rs), against the real daemon binary and
//! real Git on temporary repositories:
//! - a folder that moved becomes one project again, with its id and its agents, at start and on a read;
//! - a folder that is gone with no match keeps its project, typed `folder_missing`;
//! - two unrelated repositories with the same name are never made one.
//!
//! The agents are plain shell commands; no model runs and no account is used.
mod common;
use common::*;
use serde_json::json;
use std::path::{Path, PathBuf};

/// A project at `old/shop-api` that one agent worked in, with what the daemon filed for it.
struct Worked {
    _dir: tempfile::TempDir,
    root: PathBuf,
    old: PathBuf,
    worktree: PathBuf,
    id: String,
    d: Daemon,
}

fn worked() -> Worked {
    let dir = tmp();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let old = repo(&root.join("old/shop-api"));
    let d = Daemon::start(&[]);

    let created = d.generic(&old, "worktree", "/bin/sh", &["-c", "exit 0"]);
    d.wait_done(&run_id(&created), 30);
    let worktree = ws_path(&d, &created);

    let listed = projects(&d);
    assert_eq!(listed.len(), 1, "{listed:?}");
    let id = id_of(&listed[0]);
    assert_eq!(listed[0], format!("{id} · shop-api · {} · ready", old.display()));
    Worked { _dir: dir, root, old, worktree, id, d }
}

/// The projects tool's lines, as Overseer reads them.
fn projects(d: &Daemon) -> Vec<String> {
    let token = d.call("overseer.token", json!({"run_id": "t-overseer", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    let read = d.call("overseer.tool", json!({"token": token, "name": "projects", "arguments": {}}));
    let text = read["text"].as_str().unwrap_or_else(|| panic!("no projects: {read}")).to_string();
    text.lines().filter(|line| line.contains(" · ")).map(str::to_string).collect()
}

fn id_of(line: &str) -> String {
    line.split(" · ").next().unwrap().to_string()
}

/// How many agents are filed under a folder.
fn agents_under(d: &Daemon, folder: &Path) -> i64 {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    db.query_row("SELECT COUNT(*) FROM tasks WHERE repo_root=?1", [folder.to_str().unwrap()], |r| r.get(0)).unwrap()
}

fn restart(d: &mut Daemon) {
    let mut child = d.child.take().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    d.spawn();
}

/// A repository that shares nothing with the `repo` helper's: its own first commit.
fn unrelated(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    std::fs::write(dir.join("catalog.txt"), "another project\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "another project"]);
    std::fs::canonicalize(dir).unwrap()
}

#[test]
fn a_folder_that_moved_is_one_project_with_its_agents_after_a_start() {
    let mut w = worked();
    let live = w.root.join("shop-api");
    std::fs::rename(&w.old, &live).unwrap();
    w.d.call("repo.add", json!({"path": live}));

    restart(&mut w.d);

    let one = format!("{} · shop-api · {} · ready", w.id, live.display());
    assert_eq!(projects(&w.d), [one.clone()], "one project, with the id it had");
    assert_eq!((agents_under(&w.d, &live), agents_under(&w.d, &w.old)), (1, 0), "its agent moved with it");
    let added = w.d.call("repo.added", json!({}));
    let paths: Vec<&str> = added["repos"].as_array().unwrap().iter().filter_map(|r| r["path"].as_str()).collect();
    assert_eq!(paths, [live.to_str().unwrap()], "{added}");
    git(&w.worktree, &["status", "--short"]);

    // Again changes nothing.
    restart(&mut w.d);
    assert_eq!(projects(&w.d), [one]);
    assert_eq!(agents_under(&w.d, &live), 1);
}

#[test]
fn a_folder_that_is_gone_with_no_match_is_folder_missing_until_a_read_finds_it() {
    let w = worked();
    let elsewhere = w.root.join("elsewhere/shop-api");
    std::fs::create_dir_all(elsewhere.parent().unwrap()).unwrap();
    std::fs::rename(&w.old, &elsewhere).unwrap();

    // Nothing Overseer knows is that repository: the project stays, typed, and no disk is searched.
    for _ in 0..2 {
        let listed = projects(&w.d);
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert!(listed[0].starts_with(&format!("{} · shop-api · folder_missing (its folder is no longer at {})", w.id, w.old.display())), "{listed:?}");
        assert_eq!(agents_under(&w.d, &w.old), 1, "its agent stays filed with it");
    }

    // The owner adds where it is now: the next read makes them one, with no restart.
    w.d.call("repo.add", json!({"path": elsewhere}));
    assert_eq!(projects(&w.d), [format!("{} · shop-api · {} · ready", w.id, elsewhere.display())]);
    assert_eq!((agents_under(&w.d, &elsewhere), agents_under(&w.d, &w.old)), (1, 0));
}

#[test]
fn two_unrelated_repositories_with_the_same_name_are_never_one_project() {
    let mut w = worked();
    let other = unrelated(&w.root.join("shop-api"));
    w.d.call("repo.add", json!({"path": other}));
    std::fs::remove_dir_all(&w.old).unwrap();

    restart(&mut w.d);

    let listed = projects(&w.d);
    assert_eq!(listed.len(), 2, "{listed:?}");
    let gone = listed.iter().find(|line| line.starts_with(&w.id)).unwrap_or_else(|| panic!("{listed:?}"));
    assert!(gone.contains("folder_missing") && gone.contains(w.old.to_str().unwrap()), "{gone}");
    let there = listed.iter().find(|line| !line.starts_with(&w.id)).unwrap();
    assert!(there.ends_with(&format!(" · shop-api · {} · ready", other.display())), "{there}");
    assert_eq!((agents_under(&w.d, &w.old), agents_under(&w.d, &other)), (1, 0), "no agent moved to the other repository");
}
