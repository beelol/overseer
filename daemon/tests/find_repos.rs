//! Overseer chat finds and adds local Git checkouts, against the real daemon binary and real Git on
//! temporary repositories. Spotlight is a stand-in program (`OVERSEER_TEST_MDFIND`) that records how
//! it was asked and answers with the folders a test names; the desktop accounts' session folders
//! are a fixture home (`OVERSEER_TEST_SYSTEM_HOME`). Nothing reads the Mac's own home.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const CODEX_SESSION: &str = "0199b2c4-1a2b-7c3d-8e4f-5a6b7c8d9e11";

struct Fixture {
    _dir: tempfile::TempDir,
    system: PathBuf,
    engine: PathBuf,
    vendored: PathBuf,
    widgets: PathBuf,
    plain: PathBuf,
    answer: PathBuf,
    asked: PathBuf,
    d: Daemon,
}

fn checkout(dir: &Path, origin: &str) -> PathBuf {
    let r = repo(dir);
    git(&r, &["remote", "add", "origin", origin]);
    r
}

fn fixture(spotlight: bool) -> Fixture {
    let dir = tmp();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let system = root.join("system");
    std::fs::create_dir_all(&system).unwrap();
    let engine = checkout(&system.join("code/agent-engine"), "git@github.com:acme/agent-engine.git");
    std::fs::create_dir_all(engine.join("src/inner")).unwrap();
    // A copy of the same project inside another one's vendor folder.
    let host = repo(&system.join("app"));
    let vendored = checkout(&host.join("vendor/agent-engine"), "git@github.com:acme/agent-engine.git");
    // A checkout whose folder name is not the repository's: only its origin says what it is.
    let widgets = checkout(&system.join("work/checkout-x"), "https://github.com/acme/widgets.git");
    // A folder named like the project that is not a Git repository.
    let plain = system.join("notes/agent-engine-notes");
    std::fs::create_dir_all(&plain).unwrap();
    // A past Codex session ran in the widgets checkout.
    let session = system.join(".codex/sessions/2026/11/12").join(format!("rollout-2026-11-12T09-00-00-{CODEX_SESSION}.jsonl"));
    std::fs::create_dir_all(session.parent().unwrap()).unwrap();
    std::fs::write(&session, format!("{}\n", json!({"timestamp": "2026-11-12T09:00:00.000Z", "type": "session_meta", "payload": {"id": CODEX_SESSION, "timestamp": "2026-11-12T09:00:00.000Z", "cwd": widgets.join("src").display().to_string(), "originator": "codex_cli_rs", "cli_version": "0.162.1", "source": "cli", "instructions": null}}))).unwrap();
    std::fs::create_dir_all(widgets.join("src")).unwrap();
    // Spotlight's stand-in: records its arguments, answers with the folders in `answer`.
    let answer = root.join("spotlight-answer.txt");
    let asked = root.join("spotlight-asked.txt");
    std::fs::write(&answer, "").unwrap();
    let program = root.join("mdfind");
    std::fs::write(&program, format!("#!/bin/sh\nfor a in \"$@\"; do printf '%s\\n' \"$a\"; done > '{}'\ncat '{}'\n", asked.display(), answer.display())).unwrap();
    std::fs::set_permissions(&program, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let mdfind = if spotlight { program.display().to_string() } else { "unavailable".to_string() };
    let d = Daemon::start(&[("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()), ("OVERSEER_TEST_MDFIND", &mdfind)]);
    Fixture { _dir: dir, system, engine, vendored, widgets, plain, answer, asked, d }
}

impl Fixture {
    fn spotlight_finds(&self, folders: &[&Path]) {
        std::fs::write(&self.answer, folders.iter().map(|f| format!("{}\n", f.display())).collect::<String>()).unwrap();
    }
    fn spotlight_asked(&self) -> Vec<String> {
        std::fs::read_to_string(&self.asked).unwrap_or_default().lines().map(str::to_string).collect()
    }
}

/// One call to an Overseer chat tool with Overseer's own token, as its harness makes it.
fn chat_tool(d: &Daemon, name: &str, arguments: Value) -> (String, bool) {
    let token = d.call("overseer.token", json!({"run_id": "overseer-chat", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    let r = d.call("overseer.tool", json!({"token": token, "name": name, "arguments": arguments}));
    (r["text"].as_str().unwrap().to_string(), r["is_error"].as_bool().unwrap())
}

fn line_of<'a>(text: &'a str, path: &Path) -> Option<&'a str> {
    text.lines().find(|l| l.starts_with(&format!("{} · ", path.display())))
}

#[test]
fn finds_a_checkout_by_folder_name_and_by_origin_and_leaves_out_copies_and_overseer_worktrees() {
    let f = fixture(true);
    f.spotlight_finds(&[&f.engine, &f.vendored, &f.plain, &f.engine.join("src/inner")]);

    // By folder name, any case: Spotlight is asked for folders named like it in the home folder.
    let (text, error) = chat_tool(&f.d, "find_repos", json!({"query": "AGENT-ENGINE"}));
    assert!(!error, "{text}");
    let asked = f.spotlight_asked();
    assert_eq!(asked, ["-onlyin".to_string(), f.system.display().to_string(), r#"kMDItemFSName == "*AGENT-ENGINE*"c && kMDItemContentType == "public.folder""#.to_string()], "{asked:?}");
    let line = line_of(&text, &f.engine).unwrap_or_else(|| panic!("the checkout is found: {text}"));
    assert!(line.contains("origin git@github.com:acme/agent-engine.git · branch main · last commit 20"), "{line}");
    assert!(line.ends_with("not in Overseer's projects"), "{line}");
    assert_eq!(text.lines().filter(|l| l.starts_with('/')).count(), 1, "one checkout: no vendor copy, no plain folder, no subfolder twice: {text}");
    assert!(line_of(&text, &f.vendored).is_none() && line_of(&text, &f.plain).is_none(), "{text}");
    assert!(text.contains("Left out 1 matching: 1 in copies inside node_modules or vendor folders."), "{text}");
    assert!(text.contains("Searched: Spotlight for folders named like \"AGENT-ENGINE\" in the home folder"), "{text}");

    // By origin: owner/name, though the folder is named otherwise (found through a past session's
    // folder; Spotlight is asked for the repository's name).
    let (text, error) = chat_tool(&f.d, "find_repos", json!({"remote": "acme/widgets"}));
    assert!(!error, "{text}");
    assert_eq!(f.spotlight_asked()[2], r#"kMDItemFSName == "*widgets*"c && kMDItemContentType == "public.folder""#);
    assert!(line_of(&text, &f.widgets).is_some_and(|l| l.contains("origin https://github.com/acme/widgets.git")), "{text}");
    assert!(line_of(&text, &f.engine).is_none(), "the remote must be in the origin: {text}");
    // Both: the folder name and the origin together.
    let (text, _) = chat_tool(&f.d, "find_repos", json!({"query": "agent", "remote": "acme/agent-engine"}));
    assert!(line_of(&text, &f.engine).is_some(), "{text}");

    // A worktree Overseer made for an agent is never offered as the owner's checkout.
    let created = f.d.generic(&f.engine, "worktree", "true", &[]);
    let worktree = std::fs::canonicalize(ws_path(&f.d, &created)).unwrap();
    f.d.wait_done(&run_id(&created), 30);
    f.spotlight_finds(&[&f.engine, &f.vendored, &worktree]);
    let (text, _) = chat_tool(&f.d, "find_repos", json!({"remote": "acme/agent-engine"}));
    assert!(line_of(&text, &f.engine).is_some_and(|l| l.ends_with("already in Overseer's projects")), "its agent made it a project: {text}");
    assert!(line_of(&text, &worktree).is_none(), "{text}");
    assert!(text.contains("Left out 2 matching: 1 in Overseer's own folders and worktrees, 1 in copies inside node_modules or vendor folders."), "{text}");

    // Bounded: a limit, and how many more.
    f.spotlight_finds(&[&f.engine, &f.widgets]);
    let (text, _) = chat_tool(&f.d, "find_repos", json!({"query": "acme", "limit": 1}));
    assert_eq!(text.lines().filter(|l| l.starts_with('/')).count(), 1, "{text}");
    assert!(text.contains("1 more not shown"), "{text}");
}

#[test]
fn without_spotlight_it_searches_known_and_session_folders_and_says_so() {
    let f = fixture(false);
    let (text, error) = chat_tool(&f.d, "find_repos", json!({"remote": "acme/widgets"}));
    assert!(!error, "{text}");
    assert!(line_of(&text, &f.widgets).is_some(), "a past session's folder: {text}");
    assert!(text.contains("Spotlight is not available on this Mac, so only the folders Overseer knows and past session folders were searched."), "{text}");
    let (text, _) = chat_tool(&f.d, "find_repos", json!({"query": "agent-engine"}));
    assert!(text.starts_with("No Git checkout with \"agent-engine\" in its folder name or origin was found."), "{text}");
    // Once added, it is a folder Overseer knows.
    chat_tool(&f.d, "add_repo", json!({"path": f.engine}));
    let (text, _) = chat_tool(&f.d, "find_repos", json!({"query": "agent-engine"}));
    assert!(line_of(&text, &f.engine).is_some_and(|l| l.ends_with("already in Overseer's projects")), "{text}");
}

/// Every event the daemon logged, any run or none.
fn all_events(d: &common::Daemon) -> Vec<Value> {
    d.call("events.list", json!({"limit": 5000}))["events"].as_array().unwrap().clone()
}

#[test]
fn add_repo_adds_the_checkout_to_overseers_projects_as_the_composer_does() {
    let f = fixture(true);
    let (text, error) = chat_tool(&f.d, "add_repo", json!({"path": f.engine.join("src/inner")}));
    assert!(!error, "{text}");
    assert_eq!(text, format!("Added agent-engine ({}) to Overseer's projects · branch main. It now shows as a project folder in the hierarchy and in the composer's repository list; start agents there with propose start (repo {}).", f.engine.display(), f.engine.display()));
    // The composer's list (`repo.added`) has it: the same list its repository chip adds to.
    let added = f.d.call("repo.added", json!({}));
    assert_eq!(added["repos"].as_array().unwrap().iter().map(|r| r["path"].as_str().unwrap()).collect::<Vec<_>>(), [f.engine.display().to_string()], "{added}");
    // Logged as Overseer's action.
    let logged: Vec<Value> = f.d.events("overseer-chat").into_iter()
        .filter(|e| e["kind"] == "overseer_action" && e["payload"]["action"] == "add_repo").collect();
    assert_eq!(logged.len(), 1, "{logged:?}");
    assert_eq!((logged[0]["source"].as_str(), logged[0]["payload"]["path"].as_str()), (Some("overseer"), f.engine.to_str()));
    // That action is its one event: no repo_added beside it.
    assert!(all_events(&f.d).iter().all(|e| e["kind"] != "repo_added"), "Overseer chat's add sends only its overseer_action");
    // The composer's chip (`repo.add`): most recent first, each once.
    let chip = f.d.call("repo.add", json!({"path": f.widgets}));
    assert_eq!((chip["path"].as_str(), chip["name"].as_str(), chip["branch"].as_str()), (f.widgets.to_str(), Some("checkout-x"), Some("main")));
    f.d.call("repo.add", json!({"path": format!("{}/", f.engine.display())}));
    let order: Vec<String> = f.d.call("repo.added", json!({}))["repos"].as_array().unwrap().iter().map(|r| r["path"].as_str().unwrap().to_string()).collect();
    assert_eq!(order, [f.engine.display().to_string(), f.widgets.display().to_string()]);
    // Every bare `repo.add` (the chip, `overseerd ctl`) sends one repo_added, so every client shows it.
    let sent: Vec<Value> = all_events(&f.d).into_iter().filter(|e| e["kind"] == "repo_added").collect();
    assert_eq!(sent.iter().map(|e| e["payload"]["path"].as_str().unwrap().to_string()).collect::<Vec<_>>(), [f.widgets.display().to_string(), f.engine.display().to_string()], "{sent:?}");
    assert_eq!(sent[0]["payload"]["name"], "checkout-x");
    let (text, _) = chat_tool(&f.d, "add_repo", json!({"path": f.engine}));
    assert!(text.starts_with("Kept agent-engine"), "{text}");
    assert_eq!(all_events(&f.d).iter().filter(|e| e["kind"] == "repo_added").count(), 2, "the chat's add adds no repo_added");
    // A refused add sends nothing.
    f.d.try_call("repo.add", json!({"path": f.plain})).unwrap_err();
    assert_eq!(all_events(&f.d).iter().filter(|e| e["kind"] == "repo_added").count(), 2);
    // Plain-word refusals.
    let (text, error) = chat_tool(&f.d, "add_repo", json!({"path": f.system.join("missing")}));
    assert!(error && text == format!("refused: No folder at {}.", f.system.join("missing").display()), "{text}");
    let (text, error) = chat_tool(&f.d, "add_repo", json!({"path": f.plain}));
    assert!(error && text == format!("refused: {} is not in a Git repository.", f.plain.display()), "{text}");
    let (text, error) = chat_tool(&f.d, "add_repo", json!({"path": "relative/folder"}));
    assert!(error && text.contains("is not a full path"), "{text}");
}
