//! Overseer's chat Unrestricted (`full`) or Limited (`restricted`) (overseer/chat_tools.rs): the setting, and what each
//! mode launches on Claude Code and on Codex, turn by turn. The restricted launch itself is held
//! by `overseer_old_launch_args.rs` and the tests pinned to it.
//!
//! The harnesses are the SYNTHETIC continuity fixture; no model runs and no account is used.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const DENIED: &str = "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Agent,Task,TodoWrite,KillShell,BashOutput,ToolSearch,AskUserQuestion,EnterPlanMode,ExitPlanMode";
const ONLY_FULL: &str = "You answer and find things out with your own tools";
const ONLY_RESTRICTED: &str = "You never write code, edit files or run commands";

/// A daemon whose tool is the fixture, with one project Overseer knows.
struct Chat {
    _dir: tempfile::TempDir,
    project: PathBuf,
    d: Daemon,
}

fn chat(harness: &str) -> Chat {
    let dir = tmp();
    let project = repo(&std::fs::canonicalize(dir.path()).unwrap().join("shop-api"));
    let executable = repo_root().join("fixtures/fake-harness/continuity-harness.js");
    let key = if harness == "claude" { "OVERSEER_CLAUDE_PATH" } else { "OVERSEER_CODEX_PATH" };
    let d = Daemon::start(&[(key, executable.to_str().unwrap()), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("repo.add", json!({"path": project}));
    Chat { _dir: dir, project, d }
}

fn idle(d: &Daemon) -> Value {
    let end = Instant::now() + Duration::from_secs(25);
    loop {
        let s = d.call("overseer.session", json!({}));
        let active = ["queued", "starting", "running", "waiting_for_user"].contains(&s["run_status"].as_str().unwrap_or(""));
        if s["run_id"].is_string() && !active {
            return s;
        }
        assert!(Instant::now() < end, "the chat's turn did not end: {s}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The owner says something, and the chat's turn about it ends. Returns the chat's run.
fn say(d: &Daemon, harness: &str, text: &str) -> String {
    d.call("overseer.send", json!({"text": text, "surface": "ctl", "harness": harness}));
    std::thread::sleep(Duration::from_millis(200));
    idle(d)["run_id"].as_str().unwrap().to_string()
}

fn db(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

/// The arguments of the run's last launch.
fn launched(d: &Daemon, run: &str) -> Vec<String> {
    let dir: String = db(d).query_row("SELECT run_dir FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    let launch: Value = serde_json::from_slice(&std::fs::read(Path::new(&dir).join("launch.json")).unwrap()).unwrap();
    launch["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect()
}

/// What Codex's app server was asked for the run's last turn.
fn asked_of_codex(d: &Daemon, run: &str) -> Value {
    let saved: String = db(d).query_row("SELECT launch FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    serde_json::from_str::<Value>(&saved).unwrap()["app"].clone()
}

fn last_prompt(d: &Daemon, run: &str) -> String {
    db(d).query_row("SELECT prompt FROM turns WHERE run_id=?1 ORDER BY n DESC LIMIT 1", [run], |r| r.get(0)).unwrap()
}

/// Checks delivery of the routing policy, not the fixture's ability to choose an agent.
#[test]
fn both_harnesses_receive_deliverable_routing_in_both_chat_modes() {
    for harness in ["claude", "codex"] {
        let c = chat(harness);
        let run = say(&c.d, harness, "Also add an export option to this project.");
        for mode in ["full", "restricted"] {
            if mode == "restricted" {
                c.d.call("overseer.chat_tools", json!({"mode": mode}));
                assert_eq!(
                    say(
                        &c.d,
                        harness,
                        "Keep the export in that agent, but change its format."
                    ),
                    run
                );
            }
            let prompt = last_prompt(&c.d, &run);
            for rule in [
                "Route implementation requests by deliverable",
                "a separate agent with its own worktree",
                "independently reviewable",
                "can run in parallel",
                "A shared repository",
                "A true follow-up or correction",
                "explicitly asks to reuse an agent",
                "share context",
            ] {
                assert!(prompt.contains(rule), "{harness} {mode} omitted {rule:?}");
            }
        }
        let session = c.d.call("overseer.session", json!({}));
        let stale = format!("{}:restricted", session["id"].as_str().unwrap());
        db(&c.d)
            .execute(
                "UPDATE meta SET value=?1 WHERE key='overseer.chat_tools_told'",
                [stale],
            )
            .unwrap();
        say(
            &c.d,
            harness,
            "Also add a separate feature for sharing books.",
        );
        assert!(last_prompt(&c.d, &run).contains("Route implementation requests by deliverable"));
        say(&c.d, harness, "What is everyone doing?");
        assert!(!last_prompt(&c.d, &run).contains("Route implementation requests by deliverable"));
    }
}

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).map(|i| args[i + 1].clone())
}

fn added(args: &[String]) -> Vec<String> {
    args.windows(2).filter(|w| w[0] == "--add-dir").map(|w| w[1].clone()).collect()
}

#[test]
fn the_chat_is_full_until_the_owner_restricts_it() {
    let d = Daemon::start(&[]);
    let read = d.call("overseer.chat_tools", json!({}));
    assert_eq!((read["mode"].as_str(), read["label"].as_str()), (Some("full"), Some("Unrestricted")), "{read}");
    let modes: Vec<(&str, &str)> = read["modes"].as_array().unwrap().iter().map(|m| (m["mode"].as_str().unwrap(), m["label"].as_str().unwrap())).collect();
    assert_eq!(modes, [("full", "Unrestricted"), ("restricted", "Limited")]);
    assert!(read["modes"].as_array().unwrap().iter().all(|m| m["hint"].as_str().is_some_and(|hint| !hint.is_empty())), "{read}");
    assert_eq!(d.call("overseer.session", json!({}))["chat_tools"], "full");

    let set = d.call("overseer.chat_tools", json!({"mode": "restricted"}));
    assert_eq!(set["mode"], "restricted", "{set}");
    assert_eq!(d.call("overseer.session", json!({}))["chat_tools"], "restricted");
    assert_eq!(d.call("overseer.chat_tools", json!({}))["mode"], "restricted", "it is kept");

    let refused = d.try_call("overseer.chat_tools", json!({"mode": "plan"}));
    assert!(refused.is_err(), "{refused:?}");
    assert_eq!(d.call("overseer.chat_tools", json!({}))["mode"], "restricted");
}

/// Claude Code. Full: its own tools on, the project a folder it may work in, the owner's default
/// permission mode. Restricted: its own tools off, no folder but its own, no mode. A switch is
/// the next turn's launch, on the same run, with that mode's instructions.
#[test]
fn claude_codes_launch_follows_the_mode_from_the_next_turn() {
    let c = chat("claude");
    let project = c.project.to_str().unwrap().to_string();

    let run = say(&c.d, "claude", "What is everyone doing?");
    let full = launched(&c.d, &run);
    assert_eq!(flag(&full, "--disallowedTools"), None, "its own tools are on: {full:?}");
    assert_eq!(added(&full), [project.clone()], "{full:?}");
    assert_eq!(flag(&full, "--permission-mode").as_deref(), Some("auto"), "the owner's default mode: {full:?}");
    assert!(flag(&full, "--allowedTools").unwrap().contains("mcp__overseer__propose"), "Overseer's tools as before: {full:?}");
    assert!(full.iter().any(|a| a == "--strict-mcp-config"));
    let first = last_prompt(&c.d, &run);
    assert!(first.contains(ONLY_FULL) && !first.contains(ONLY_RESTRICTED), "{first}");

    c.d.call("overseer.chat_tools", json!({"mode": "restricted"}));
    assert_eq!(say(&c.d, "claude", "And now?"), run, "the same chat");
    let restricted = launched(&c.d, &run);
    assert_eq!(flag(&restricted, "--disallowedTools").as_deref(), Some(DENIED), "{restricted:?}");
    assert!(added(&restricted).is_empty(), "{restricted:?}");
    assert_eq!(flag(&restricted, "--permission-mode"), None, "{restricted:?}");
    let told = last_prompt(&c.d, &run);
    assert!(told.contains(ONLY_RESTRICTED) && !told.contains(ONLY_FULL), "the restricted instructions came with the switch: {told}");

    // The same mode again says nothing new.
    say(&c.d, "claude", "Still?");
    let quiet = last_prompt(&c.d, &run);
    assert!(!quiet.contains(ONLY_RESTRICTED) && !quiet.contains(ONLY_FULL), "{quiet}");

    // Back to full, with the owner's mode changed meanwhile: Ask first is Claude Code's default.
    c.d.call("permission.task_mode", json!({"mode": "manual"}));
    c.d.call("overseer.chat_tools", json!({"mode": "full"}));
    say(&c.d, "claude", "And again?");
    let again = launched(&c.d, &run);
    assert_eq!(flag(&again, "--disallowedTools"), None, "{again:?}");
    assert_eq!(added(&again), [project]);
    assert_eq!(flag(&again, "--permission-mode").as_deref(), Some("default"), "{again:?}");
    assert!(last_prompt(&c.d, &run).contains(ONLY_FULL));

    // In no agents list, in either mode.
    assert!(!c.d.runs().iter().any(|r| r["id"] == run.as_str()));
}

/// Codex. Full: each turn carries the owner's default mode as its policy, with the project
/// writable. Restricted: read-only, and the first restricted turn after a full one sets the
/// thread's own policy back.
#[test]
fn codexs_turn_policy_follows_the_mode_from_the_next_turn() {
    let c = chat("codex");
    let project = c.project.to_str().unwrap().to_string();

    let run = say(&c.d, "codex", "What is everyone doing?");
    let full = asked_of_codex(&c.d, &run);
    assert_eq!(full["chat_policy"], json!({"approval": "never", "sandbox": "workspace-write", "writable_roots": [project]}), "{full}");
    assert_eq!((full["approval"].as_str(), full["sandbox"].as_str()), (Some("never"), Some("workspace-write")), "{full}");
    assert!(full["turn_mode"].is_null(), "{full}");
    assert!(full["config"]["mcp_servers.overseer.command"].is_string(), "Overseer's tools as before: {full}");

    c.d.call("overseer.chat_tools", json!({"mode": "restricted"}));
    assert_eq!(say(&c.d, "codex", "And now?"), run, "the same chat");
    let back = asked_of_codex(&c.d, &run);
    assert_eq!((back["turn_mode"].as_str(), back["sandbox"].as_str()), (Some("read-only"), Some("read-only")), "{back}");
    assert_eq!((back["chat_policy"]["sandbox"].as_str(), back["chat_policy"]["writable_roots"].as_array().map(Vec::len)), (Some("read-only"), Some(0)), "{back}");

    say(&c.d, "codex", "Still?");
    let restricted = asked_of_codex(&c.d, &run);
    assert!(restricted["chat_policy"].is_null(), "a restricted turn sends what it always did: {restricted}");
    assert_eq!((restricted["turn_mode"].as_str(), restricted["sandbox"].as_str()), (Some("read-only"), Some("read-only")), "{restricted}");

    // Back to full on Ask first: Codex asks, read-only until it is allowed more.
    c.d.call("permission.task_mode", json!({"mode": "manual"}));
    c.d.call("overseer.chat_tools", json!({"mode": "full"}));
    say(&c.d, "codex", "And again?");
    let asks = asked_of_codex(&c.d, &run);
    assert_eq!((asks["chat_policy"]["approval"].as_str(), asks["chat_policy"]["sandbox"].as_str()), (Some("on-request"), Some("read-only")), "{asks}");
}

/// A turn that is refused after a switch told the model nothing: the next turn still carries the
/// new mode's instructions.
#[test]
fn a_refused_turn_after_a_switch_leaves_the_instructions_for_the_next_turn() {
    let dir = tmp();
    let project = repo(&std::fs::canonicalize(dir.path()).unwrap().join("shop-api"));
    let fixture = repo_root().join("fixtures/fake-harness/continuity-harness.js");
    let tool = dir.path().join("claude");
    std::os::unix::fs::symlink(&fixture, &tool).unwrap();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", tool.to_str().unwrap()), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("repo.add", json!({"path": project}));

    let run = say(&d, "claude", "What is everyone doing?");
    assert!(last_prompt(&d, &run).contains(ONLY_FULL));

    // The tool is gone for one message: its turn is refused or fails before the model reads it.
    d.call("overseer.chat_tools", json!({"mode": "restricted"}));
    std::fs::remove_file(&tool).unwrap();
    let kept = d.call("overseer.send", json!({"text": "And now?", "surface": "ctl", "harness": "claude"}));
    assert_eq!(kept["retrying"], "claude executable not found", "{kept}");
    let failed: String = db(&d).query_row("SELECT status FROM turns WHERE run_id=?1 ORDER BY n DESC LIMIT 1", [&run], |r| r.get(0)).unwrap();
    assert_eq!(failed, "failed", "nothing was launched");

    std::os::unix::fs::symlink(&fixture, &tool).unwrap();
    say(&d, "claude", "And again?");
    let told = last_prompt(&d, &run);
    assert!(told.ends_with("And now?\n\nAnd again?"), "both messages go out together: {told}");
    assert!(told.contains(ONLY_RESTRICTED) && !told.contains(ONLY_FULL), "the restricted instructions reach the first turn that starts: {told}");
    assert_eq!(flag(&launched(&d, &run), "--disallowedTools").as_deref(), Some(DENIED));
}
