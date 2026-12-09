//! Overseer's own run takes its tools only from each turn's native launch (AC-200). Launch
//! arguments an older Overseer saved for that run (its tool group from before, with a
//! plain-text credential) are not read: the next turn starts from the native launch alone, never
//! with the old credential or a second tool configuration, and the saved record stays as it was.
//! The harnesses are synthetic fixtures.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

const DENIED: &str = "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Agent,Task,TodoWrite,KillShell,BashOutput,ToolSearch,AskUserQuestion,EnterPlanMode,ExitPlanMode";
// The 14-tool group the daemon generated before, as those builds saved it.
const OLD_TOOLS: &[&str] = &[
    "roster", "agent", "conflicts", "conversation", "changes", "diff", "file", "search",
    "usage", "accounts", "check_in", "rally", "answer", "propose",
];

fn idle(d: &Daemon) -> Value {
    let end = Instant::now() + Duration::from_secs(25);
    loop {
        let s = d.call("overseer.session", json!({}));
        if s["run_id"].is_string()
            && !["queued", "starting", "running", "waiting_for_user"]
                .contains(&s["run_status"].as_str().unwrap_or(""))
        {
            return s;
        }
        assert!(Instant::now() < end, "setup: native fixture did not settle: {s}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn start(harness: &str) -> Daemon {
    let executable = repo_root().join("fixtures/fake-harness/continuity-harness.js");
    let key = if harness == "claude" { "OVERSEER_CLAUDE_PATH" } else { "OVERSEER_CODEX_PATH" };
    let d = Daemon::start(&[(key, executable.to_str().unwrap()), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    d.call("overseer.chat_tools", json!({"mode": "restricted"}));
    d.call("overseer.send", json!({"text":"Summarize this synthetic fixture.","surface":"ctl","harness":harness}));
    idle(&d);
    d
}

/// The launch arguments an older build saved for Overseer's run, with a genuine unbound token.
fn old_saved_args(d: &Daemon, run: &str, harness: &str) -> (Vec<String>, String) {
    let token = d.call("overseer.token", json!({"run_id":run,"role":"overseer"}))["token"].as_str().unwrap().to_string();
    let mut args = vec!["--synthetic-unrelated-option".to_string()];
    if harness == "claude" {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let config = d.home.path().join("overseer/scratch/mcp.json");
        let mut file = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&config).unwrap();
        write!(file, "{}", json!({"mcpServers":{"overseer":{"type":"stdio","command":BIN,
            "args":["mcp","--socket",d.socket()],"env":{"OVERSEER_MCP_TOKEN":token}}}})).unwrap();
        args.extend(["--mcp-config".into(), config.display().to_string(), "--strict-mcp-config".into(),
            "--allowedTools".into(), OLD_TOOLS.iter().map(|n| format!("mcp__overseer__{n}")).collect::<Vec<_>>().join(","),
            "--disallowedTools".into(), DENIED.into()]);
    } else {
        args.extend(["-c".into(), format!("mcp_servers.overseer.command={}", json!(BIN)),
            "-c".into(), format!("mcp_servers.overseer.args=[\"mcp\",\"--socket\",{}]", json!(d.socket())),
            "-c".into(), format!("mcp_servers.overseer.env={{ OVERSEER_MCP_TOKEN = {} }}", json!(token))]);
        for name in OLD_TOOLS {
            args.extend(["-c".into(), format!("mcp_servers.overseer.tools.{name}.approval_mode=\"approve\"")]);
        }
    }
    (args, token)
}

fn saved_extra_args(db: &rusqlite::Connection, run: &str) -> Value {
    let raw: String = db.query_row("SELECT launch FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    serde_json::from_str::<Value>(&raw).unwrap()["generic"]["extra_args"].clone()
}

fn old_saved_tool_group_is_not_read(harness: &str) {
    let d = start(harness);
    let original = idle(&d);
    let run = original["run_id"].as_str().unwrap();
    let (args, old) = old_saved_args(&d, run, harness);
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let raw: String = db.query_row("SELECT launch FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    let mut meta: Value = serde_json::from_str(&raw).unwrap();
    meta["generic"]["extra_args"] = json!(args);
    db.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run, meta.to_string()]).unwrap();
    let current: Vec<String> = d.call("overseer.tools", json!({"token":old}))["tools"].as_array().unwrap()
        .iter().map(|tool| tool["name"].as_str().unwrap().to_string()).collect();
    // One real launch: the next turn never errors over what an older build saved.
    let follow = d.try_call("run.follow_up", json!({"run_id":run,"prompt":"Summarize again."}));
    assert!(follow.is_ok(), "{harness}: an old saved tool group must not stop Overseer's turn: {follow:?}");
    let after = idle(&d);
    assert_eq!(after["id"], original["id"]);
    assert_eq!(after["run_id"], original["run_id"]);
    let dir: String = db.query_row("SELECT run_dir FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    let launch: Value = serde_json::from_slice(&std::fs::read(Path::new(&dir).join("launch.json")).unwrap()).unwrap();
    let actual: Vec<String> = launch["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap().to_string()).collect();
    assert!(!actual.iter().any(|a| a == "--synthetic-unrelated-option"), "nothing saved is read: {actual:?}");
    assert!(!actual.iter().any(|a| a.contains(&old)), "the old plain-text credential is not carried forward");
    let new = if harness == "claude" {
        assert_eq!(actual.iter().filter(|a| *a == "--mcp-config").count(), 1, "{actual:?}");
        let at = actual.iter().position(|a| a == "--mcp-config").unwrap();
        assert_ne!(actual[at + 1], d.home.path().join("overseer/scratch/mcp.json").to_str().unwrap());
        assert!(actual.iter().any(|a| a == "--strict-mcp-config"));
        assert_eq!(actual.iter().filter(|a| *a == "--allowedTools").count(), 1);
        let allowed = actual.iter().position(|a| a == "--allowedTools").unwrap();
        assert_eq!(actual[allowed + 1], current.iter().map(|n| format!("mcp__overseer__{n}")).collect::<Vec<_>>().join(","));
        let denied = actual.iter().position(|a| a == "--disallowedTools").unwrap();
        assert_eq!(actual[denied + 1], DENIED, "Overseer stays read-only");
        native_capability_from_args(&actual, harness)
    } else {
        // Codex: Overseer's tools are the thread's configuration on the account's shared app server.
        assert!(!actual.iter().any(|a| a.starts_with("mcp_servers.")), "nothing per agent on the shared process: {actual:?}");
        let saved: String = db.query_row("SELECT launch FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
        let saved: Value = serde_json::from_str(&saved).unwrap();
        let config = saved["app"]["config"].as_object().cloned().unwrap_or_default();
        assert!(config["mcp_servers.overseer.command"].is_string(), "{config:?}");
        assert!(!config.contains_key("mcp_servers.overseer.env"), "{config:?}");
        let mut configured: Vec<String> = config.keys().filter(|k| k.starts_with("mcp_servers.overseer.tools.")).cloned().collect();
        configured.sort();
        let mut expected: Vec<String> = current.iter().map(|name| format!("mcp_servers.overseer.tools.{name}.approval_mode")).collect();
        expected.sort();
        assert_eq!(configured, expected);
        assert_eq!(saved["app"]["sandbox"], "read-only", "native Codex remains read-only");
        let command: Vec<String> = serde_json::from_value(config["mcp_servers.overseer.args"].clone()).unwrap();
        let at = command.iter().position(|a| a == "--capability-file").expect("immutable capability file");
        std::fs::read_to_string(&command[at + 1]).unwrap()
    };
    assert_ne!(new, old, "the new process gets a private bound credential");
    let counts: (i64, i64) = db.query_row("SELECT COUNT(*),SUM(revoked_ms IS NOT NULL) FROM overseer_tokens WHERE run_id=?1 AND native_turn_id IS NOT NULL",
        [run], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!(counts, (2, 1), "one new bound capability, predecessor revoked");
    assert_eq!(saved_extra_args(&db, run), json!(args), "the saved record is never rewritten");
}

#[test]
fn ac200_claude_old_saved_tool_group_is_not_read() {
    old_saved_tool_group_is_not_read("claude");
}

#[test]
fn ac200_codex_old_saved_tool_group_is_not_read() {
    old_saved_tool_group_is_not_read("codex");
}
