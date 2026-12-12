//! A new agent worktree made the way the Claude and Codex apps make one, against the real daemon
//! binary, real Git and generic fixture agents: gitignored files listed in `.worktreeinclude` are
//! copied in, and the repository's setup command runs before the agent's first turn (success,
//! failure with the owner's answer, the time limit, Stop during it). Local agents get neither.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

/// A repository whose `.env` is ignored and listed in `.worktreeinclude`.
fn app_repo(dir: &Path) -> std::path::PathBuf {
    let repo = repo(dir);
    std::fs::write(repo.join(".gitignore"), "ignored/\n*.log\n.env\nnode_modules/\n").unwrap();
    std::fs::write(repo.join(".worktreeinclude"), ".env\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "worktreeinclude"]);
    std::fs::write(repo.join(".env"), "API_URL=http://localhost:3000\n").unwrap();
    std::fs::create_dir_all(repo.join("node_modules/pkg")).unwrap();
    std::fs::write(repo.join("node_modules/pkg/.env"), "not copied\n").unwrap();
    repo
}

fn start(d: &Daemon, repo: &Path, mode: &str, script: &str, setup: Option<&str>, timeout_ms: Option<u64>) -> Value {
    let mut p = json!({"repo": repo, "harness": "generic", "workspace_mode": mode, "program": "/bin/sh", "args": ["-c", script], "prompt": "", "title": "setup fixture"});
    if let Some(cmd) = setup { p["worktree_setup"] = json!(cmd); }
    if let Some(ms) = timeout_ms { p["worktree_setup_timeout_ms"] = json!(ms); }
    d.call("task.create", p)
}

fn kinds(d: &Daemon, run: &str) -> Vec<String> {
    d.events(run).iter().map(|e| match e["kind"].as_str().unwrap() {
        "worktree_setup" => format!("worktree_setup:{}", e["payload"]["phase"].as_str().unwrap_or("")),
        k => k.to_string(),
    }).collect()
}

fn wait_for(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[test]
fn worktree_gets_included_files_and_runs_setup_before_the_first_turn() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let d = Daemon::start(&[]);
    let created = start(&d, &repo, "worktree", "cat .env > seen-env.txt; cat ready.txt > seen-setup.txt", Some("echo installed > ready.txt; echo setting up"), None);
    let run = run_id(&created);
    assert_eq!(created["setup"], "running");
    let done = d.wait_done(&run, 30);
    assert_eq!(done["status"], "completed", "{done}");
    let ws = ws_path(&d, &created);
    assert_eq!(std::fs::read_to_string(ws.join(".env")).unwrap(), "API_URL=http://localhost:3000\n");
    assert!(!ws.join("node_modules").exists(), "`.env` does not reach into an ignored folder");
    assert_eq!(std::fs::read_to_string(ws.join("seen-env.txt")).unwrap(), "API_URL=http://localhost:3000\n", "the agent sees the copied file");
    assert_eq!(std::fs::read_to_string(ws.join("seen-setup.txt")).unwrap(), "installed\n", "the setup ran before the agent's first turn");
    let order = kinds(&d, &run);
    let at = |k: &str| order.iter().position(|x| x == k).unwrap_or_else(|| panic!("no {k} in {order:?}"));
    assert!(at("task_created") < at("worktree_files"));
    assert!(at("worktree_files") < at("worktree_setup:running"));
    assert!(at("worktree_setup:running") < at("worktree_setup:completed"));
    assert!(at("worktree_setup:completed") < at("turn_started"));
    let files = d.events(&run).into_iter().find(|e| e["kind"] == "worktree_files").unwrap();
    assert_eq!(files["payload"]["copied"], 1);
    assert_eq!(files["payload"]["summary"], "Copied .env from .worktreeinclude");
    let completed = d.events(&run).into_iter().find(|e| e["kind"] == "worktree_setup" && e["payload"]["phase"] == "completed").unwrap();
    assert!(completed["payload"]["output"].as_str().unwrap().contains("setting up"));

    // A start that names no setup (Overseer's, a phone's) runs the repository's remembered one.
    let again = start(&d, &repo, "worktree", "cat ready.txt > seen-setup.txt", None, None);
    let again_run = run_id(&again);
    assert_eq!(d.wait_done(&again_run, 30)["status"], "completed");
    assert_eq!(std::fs::read_to_string(ws_path(&d, &again).join("seen-setup.txt")).unwrap(), "installed\n");
    // An empty one clears it.
    let none = start(&d, &repo, "worktree", "test -f ready.txt && echo yes > had-setup.txt; exit 0", Some(""), None);
    let none_run = run_id(&none);
    assert!(none.get("setup").is_none());
    assert_eq!(d.wait_done(&none_run, 30)["status"], "completed");
    assert!(!ws_path(&d, &none).join("had-setup.txt").exists());
    assert!(!kinds(&d, &none_run).iter().any(|k| k.starts_with("worktree_setup")));
}

#[test]
fn local_agents_get_no_copy_and_no_setup() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let d = Daemon::start(&[]);
    let created = start(&d, &repo, "current", "echo local > local.txt", Some("echo should-not-run > ran-setup.txt"), None);
    let run = run_id(&created);
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(ws_path(&d, &created), repo, "a Local agent works in the checkout");
    assert!(repo.join("local.txt").exists());
    assert!(!repo.join("ran-setup.txt").exists());
    let order = kinds(&d, &run);
    assert!(!order.iter().any(|k| k.starts_with("worktree_setup") || k == "worktree_files"), "{order:?}");
}

#[test]
fn a_failed_setup_waits_for_the_owner_who_continues_or_stops() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let d = Daemon::start(&[]);
    let created = start(&d, &repo, "worktree", "echo ran > agent-ran.txt", Some("echo 'npm ERR! missing' >&2; exit 4"), None);
    let run = run_id(&created);
    let waiting = d.wait_status(&run, |s| s == "waiting_for_user", 30);
    assert_eq!(waiting["attention"]["kind"], "setup_failed", "{waiting}");
    assert_eq!(waiting["attention"]["message"], "The setup failed (exit 4)");
    let ws = ws_path(&d, &created);
    assert!(!ws.join("agent-ran.txt").exists(), "a failed setup does not silently start the agent");
    assert!(!kinds(&d, &run).contains(&"turn_started".to_string()));
    let failed = d.events(&run).into_iter().find(|e| e["kind"] == "worktree_setup" && e["payload"]["phase"] == "failed").unwrap();
    assert!(failed["payload"]["output"].as_str().unwrap().contains("npm ERR! missing"));
    assert_eq!(failed["payload"]["exit_code"], 4);

    d.call("run.setup.resolve", json!({"run_id": run, "action": "continue"}));
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    assert!(ws.join("agent-ran.txt").exists(), "Continue starts the agent without the setup");
    assert!(kinds(&d, &run).contains(&"worktree_setup:continued".to_string()));
    let err = d.try_call("run.setup.resolve", json!({"run_id": run, "action": "continue"})).unwrap_err();
    assert!(err.contains("not waiting on its worktree setup"), "{err}");

    let stopped = start(&d, &repo, "worktree", "echo ran > agent-ran.txt", Some("exit 1"), None);
    let stopped_run = run_id(&stopped);
    d.wait_status(&stopped_run, |s| s == "waiting_for_user", 30);
    d.call("run.setup.resolve", json!({"run_id": stopped_run, "action": "stop"}));
    let ended = d.run(&stopped_run);
    assert_eq!(ended["status"], "interrupted", "{ended}");
    assert!(ended["attention"].is_null());
    assert!(!ws_path(&d, &stopped).join("agent-ran.txt").exists());
}

#[test]
fn a_retried_setup_runs_again() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let d = Daemon::start(&[]);
    // Fails the first time, passes the second (the marker is left by the first try).
    let created = start(&d, &repo, "worktree", "echo ran > agent-ran.txt", Some("if [ -f tried ]; then echo ok; else touch tried; exit 2; fi"), None);
    let run = run_id(&created);
    d.wait_status(&run, |s| s == "waiting_for_user", 30);
    d.call("run.setup.resolve", json!({"run_id": run, "action": "retry"}));
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    assert!(ws_path(&d, &created).join("agent-ran.txt").exists());
    let phases: Vec<String> = kinds(&d, &run).into_iter().filter(|k| k.starts_with("worktree_setup")).collect();
    assert_eq!(phases, ["worktree_setup:running", "worktree_setup:failed", "worktree_setup:retrying", "worktree_setup:running", "worktree_setup:completed"]);
}

#[test]
fn the_setup_time_limit_holds_the_agent() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let d = Daemon::start(&[]);
    let started = Instant::now();
    let created = start(&d, &repo, "worktree", "echo ran > agent-ran.txt", Some("sleep 60"), Some(1000));
    let run = run_id(&created);
    let waiting = d.wait_status(&run, |s| s == "waiting_for_user", 30);
    assert!(started.elapsed() < Duration::from_secs(15));
    assert_eq!(waiting["attention"]["message"], "The setup did not finish within 1 s");
    assert!(kinds(&d, &run).contains(&"worktree_setup:timed_out".to_string()));
    assert!(!ws_path(&d, &created).join("agent-ran.txt").exists());
    let bad = d.try_call("task.create", json!({"repo": repo, "harness": "generic", "workspace_mode": "worktree", "program": "/bin/true", "args": [], "prompt": "", "worktree_setup": "true", "worktree_setup_timeout_ms": 5}));
    assert!(bad.unwrap_err().contains("worktree_setup_timeout_ms"));
}

#[test]
fn stop_during_the_setup_ends_it_and_the_agent() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let d = Daemon::start(&[]);
    let marker = tmp.path().join("setup-pid");
    let created = start(&d, &repo, "worktree", "echo ran > agent-ran.txt", Some(&format!("echo $$ > '{}'; sleep 60", marker.display())), None);
    let run = run_id(&created);
    wait_for("the setup to start", 20, || marker.exists() && !std::fs::read_to_string(&marker).unwrap_or_default().trim().is_empty());
    let pid: i64 = std::fs::read_to_string(&marker).unwrap().trim().parse().unwrap();
    d.call("run.interrupt", json!({"run_id": run}));
    let ended = d.run(&run);
    assert_eq!(ended["status"], "interrupted", "{ended}");
    wait_for("the setup's shell to end", 10, || !pid_alive(pid));
    std::thread::sleep(Duration::from_millis(500));
    assert!(!ws_path(&d, &created).join("agent-ran.txt").exists(), "no first turn after Stop");
    let order = kinds(&d, &run);
    assert!(order.contains(&"worktree_setup:stopped".to_string()) && !order.contains(&"turn_started".to_string()), "{order:?}");
}

#[test]
fn a_restart_during_the_setup_leaves_the_agent_waiting() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    let mut d = Daemon::start(&[]);
    let marker = tmp.path().join("started");
    let created = start(&d, &repo, "worktree", "echo ran > agent-ran.txt", Some(&format!("echo $$ > '{}'; sleep 60", marker.display())), None);
    let run = run_id(&created);
    wait_for("the setup to start", 20, || std::fs::read_to_string(&marker).is_ok_and(|t| !t.trim().is_empty()));
    let pid: i64 = std::fs::read_to_string(&marker).unwrap().trim().parse().unwrap();
    d.kill9();
    assert!(pid_alive(pid), "the setup outlives the killed daemon");
    d.spawn();
    let waiting = d.wait_status(&run, |s| s == "waiting_for_user", 30);
    assert_eq!(waiting["attention"]["kind"], "setup_failed", "{waiting}");
    wait_for("the restarted daemon to stop the old setup", 10, || !pid_alive(pid));
    d.call("run.setup.resolve", json!({"run_id": run, "action": "continue"}));
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
}

#[test]
fn overseer_starts_say_local_or_worktree_like_the_composer() {
    let tmp = tmp();
    let repo = app_repo(&tmp.path().join("repo"));
    // A start is only shown when its tool is installed (jobs.rs), so the daemon gets the fixture tool.
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", claude.as_str())]);
    d.call("overseer.level", json!({"level": "ask_first"}));
    let local = d.call("overseer.propose", json!({"actions": [{"action": "start", "repo": repo, "prompt": "fix the docs", "title": "Docs", "workspace": "local"}], "source": "ctl"}));
    assert_eq!(local["state"], "open", "{local}");
    let card = d.call("overseer.card", json!({"id": local["proposal"]}));
    assert_eq!(card["actions"][0]["workspace_mode"], "current", "{card}");
    let worktree = d.call("overseer.propose", json!({"actions": [{"action": "start", "repo": repo, "prompt": "fix the docs", "title": "Docs", "workspace": "worktree"}], "source": "ctl"}));
    let card = d.call("overseer.card", json!({"id": worktree["proposal"]}));
    assert_eq!(card["actions"][0]["workspace_mode"], "worktree", "{card}");
    let lines = d.call("overseer.session", json!({})).to_string();
    assert!(lines.contains("Start “Docs” in") && lines.contains(" · Local"), "the card's line says Local: {lines}");
    let bad = d.try_call("overseer.propose", json!({"actions": [{"action": "start", "repo": repo, "prompt": "x", "workspace": "somewhere"}], "source": "ctl"})).unwrap_err();
    assert!(bad.contains("workspace must be worktree or local"), "{bad}");
}
