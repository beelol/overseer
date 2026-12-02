//! LIVE paid check: a throwaway text mod reaches each real harness as instructions and
//! the reply follows it, over three turns. Codex on `gpt-6-luna` at low effort, Claude Code on
//! Haiku, through the logins already on this Mac (no profile: the system account), in a private
//! test daemon. One attempt per turn, six paid turns in all. Run deliberately:
//! `OVERSEER_LIVE_CODEX=<pinned codex> OVERSEER_LIVE_CLAUDE=<claude> OVERSEER_LIVE_OUT=<file.json>
//!  cargo test -p overseerd --test mods_live -- --ignored --nocapture`
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

fn rule(n: u32) -> String {
    format!("Begin every reply with the exact token MODCHK-{n} on its own first line.")
}

/// Installs a one-rule mod and switches it on for all agents; returns (version, binding).
fn mod_with(d: &Daemon, dir: &Path, n: u32) -> (Value, Value) {
    let folder = dir.join(format!("modchk-{n}"));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("mod.toml"), format!("schema_version=1\nid='modchk-{n}'\nname='MODCHK {n}'\nversion='1'\nsummary='Live delivery check'\nsource='local'\n[rules]\nfiles=['rules.md']\n")).unwrap();
    std::fs::write(folder.join("rules.md"), rule(n)).unwrap();
    let preview = d.call("mods.preview", json!({"source":folder,"operation":"install"}));
    let version = d.call("mods.install", json!({"preview_id":preview["id"],"confirm":true}))["version"].clone();
    let binding = bind(d, &version, None, true);
    (version, binding)
}

fn bind(d: &Daemon, version: &Value, id: Option<&Value>, enabled: bool) -> Value {
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision":revision,"binding":{"id":id,"mod_id":version["id"],"version":version["version"],
        "fingerprint":version["fingerprint"],"scope":{"kind":"all_agents"},"enabled":enabled}}))["binding"].clone()
}

fn settle(d: &Daemon, run: &str) {
    let end = Instant::now() + Duration::from_secs(300);
    loop {
        let status = d.run(run)["status"].as_str().unwrap_or_default().to_string();
        if ["completed", "failed", "interrupted", "cancelled", "waiting_for_user"].contains(&status.as_str()) { return; }
        assert!(Instant::now() < end, "run {run} still {status}");
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// One turn's record: the reply's first line, what carried the Mods text, and the recorded prompt.
fn record(d: &Daemon, run: &str, n: usize, words: &str) -> Value {
    let replies: Vec<String> = d.events(run).iter()
        .filter(|e| e["kind"] == "output" && e["payload"]["role"] == "assistant")
        .filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).collect();
    let started: Vec<Value> = d.events(run).into_iter().filter(|e| e["kind"] == "turn_started").collect();
    let turns = d.call("run.turns", json!({"run_id":run}));
    let r = d.run(run);
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let launch: Value = db.query_row("SELECT launch FROM runs WHERE id=?1", [run], |row| row.get::<_, Option<String>>(0)).unwrap()
        .and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    // Each process of the run keeps its own launch (runs/<run>/p<N>/launch.json): this turn's is the newest.
    let newest = std::fs::read_dir(d.home.path().join("runs").join(run)).into_iter().flatten().flatten()
        .filter(|e| e.path().join("launch.json").is_file())
        .max_by_key(|e| e.file_name().to_string_lossy().trim_start_matches('p').parse::<u32>().unwrap_or(0))
        .map(|e| e.path().join("launch.json"));
    let file: Value = newest.and_then(|p| std::fs::read(p).ok()).and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    let marker = |s: &str| ["MODCHK-1", "MODCHK-2"].iter().filter(|m| s.contains(**m)).map(|m| m.to_string()).collect::<Vec<_>>();
    let carried = if r["harness"] == "claude" {
        let args: Vec<String> = file["args"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(str::to_string)).collect();
        let at = args.iter().position(|a| a == "--append-system-prompt");
        let stdin = file["initial_stdin"].as_str().unwrap_or_default();
        json!({"channel": if at.is_some() { "append-system-prompt" } else { "none" },
            "system_prompt_markers": at.map(|i| marker(&args[i + 1])).unwrap_or_default(),
            "message_markers": marker(stdin)})
    } else {
        let app = &launch["app"];
        json!({"channel": if app["developer_instructions"].is_string() { "developerInstructions" } else if app["inject_instructions"].is_string() { "inject_items" } else { "none (thread already holds it)" },
            "developer_instructions_markers": marker(app["developer_instructions"].as_str().unwrap_or_default()),
            "inject_markers": marker(app["inject_instructions"].as_str().unwrap_or_default()),
            "message_markers": marker(app["prompt"].as_str().unwrap_or_default())})
    };
    let reply = replies.last().cloned().unwrap_or_default();
    json!({"turn": n, "status": r["status"], "words": words,
        "first_line": reply.lines().find(|l| !l.trim().is_empty()).unwrap_or_default(),
        "reply_turns": replies.len(),
        "carried": carried,
        "recorded_prompt": turns[n - 1]["prompt"], "turn_started_prompt": started.get(n - 1).map(|e| e["payload"]["turn"]["prompt"].clone()),
        "delivery": d.call("mods.why", json!({"run_id":run}))["last_turn"]["delivery"]})
}

fn three_turns(harness: &str, model: &str, effort: Option<&str>) -> Vec<Value> {
    let program = std::env::var(if harness == "codex" { "OVERSEER_LIVE_CODEX" } else { "OVERSEER_LIVE_CLAUDE" })
        .expect("set OVERSEER_LIVE_CODEX and OVERSEER_LIVE_CLAUDE");
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let key = if harness == "codex" { "OVERSEER_CODEX_PATH" } else { "OVERSEER_CLAUDE_PATH" };
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1"), (key, &program)]);
    let (first, binding) = mod_with(&d, t.path(), 1);
    let mut out = Vec::new();
    let words = ["Name one primary colour.", "Name one fruit.", "Name one animal."];
    let mut create = json!({"repo":repo,"harness":harness,"model":model,"prompt":words[0],"title":"MODCHK live","workspace_mode":"current"});
    if let Some(e) = effort { create["effort"] = json!(e); }
    let run = run_id(&d.call("task.create", create));
    settle(&d, &run);
    out.push(record(&d, &run, 1, words[0]));
    let follow = |prompt: &str| {
        let mut p = json!({"run_id":run,"prompt":prompt});
        if let Some(e) = effort { p["effort"] = json!(e); }
        d.call("run.follow_up", p);
        settle(&d, &run);
    };
    follow(words[1]);
    out.push(record(&d, &run, 2, words[1]));
    // The rule changes: MODCHK-1 off, MODCHK-2 on.
    bind(&d, &first, Some(&binding["id"]), false);
    mod_with(&d, t.path(), 2);
    follow(words[2]);
    out.push(record(&d, &run, 3, words[2]));
    d.call("run.interrupt", json!({"run_id":run}));
    d.shutdown();
    out
}

#[test]
#[ignore = "LIVE paid: real Codex (gpt-6-luna, low) and Claude Code (Haiku) turns"]
fn live_mods_rule_is_followed_by_codex_and_claude_over_three_turns() {
    let codex = three_turns("codex", "gpt-6-luna", Some("low"));
    let claude = three_turns("claude", "haiku", None);
    let all = json!({"codex": codex, "claude": claude});
    if let Ok(path) = std::env::var("OVERSEER_LIVE_OUT") {
        std::fs::write(path, serde_json::to_vec_pretty(&all).unwrap()).unwrap();
    }
    println!("{}", serde_json::to_string_pretty(&all).unwrap());
}
