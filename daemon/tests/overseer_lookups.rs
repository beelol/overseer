//! Overseer finds out instead of offering to (overseer/lookups.rs):
//! - a start the daemon keeps read-only, in the owner's own turn, goes out at Ask first with no
//!   yes and is recorded like any other action;
//! - the same start without the enforced mode, or in a turn Overseer started, still waits;
//! - when the agent ends, its report and the owner's question become a turn of Overseer's;
//! - a lookup that cannot start says so in plain words, and nothing is started.
//!
//! Uses the SYNTHETIC Claude Code fixture (fixtures/fake-harness/claude-fixture.js); no model runs
//! and no account is used.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

const QUESTION: &str = "Which files does the build folder hold?";
const SENT: &str = "Done: started Overseer's lookup: Build folder. Say in one short line that you sent it; its report comes back to you, then answer the owner from it.";

/// A daemon whose Claude is the fixture, with Auto routing and check-ins off: a start that names
/// nothing runs on Overseer's own tool, and every turn is one the test caused.
fn daemon(mode_file: &Path) -> Daemon {
    std::fs::write(mode_file, "overseer").unwrap();
    let mode = mode_file.display().to_string();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_MODE_FILE", &mode),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d
}

fn until<T>(what: &str, secs: u64, mut found: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        if let Some(value) = found() {
            return value;
        }
        assert!(Instant::now() < deadline, "never: {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn session(d: &Daemon) -> Value {
    d.call("overseer.session", json!({}))
}

fn wait_overseer_idle(d: &Daemon) -> Value {
    until("Overseer's turn ended", 60, || {
        let s = session(d);
        let status = s["run_status"].as_str().unwrap_or("").to_string();
        let idle = !s["run_id"].is_null() && !["queued", "starting", "running", "waiting_for_user"].contains(&status.as_str());
        idle.then_some(s)
    })
}

/// The owner asks Overseer the question, and Overseer's turn about it ends.
fn owner_asks(d: &Daemon) {
    d.call("overseer.send", json!({"text": QUESTION, "surface": "ctl", "harness": "claude"}));
    std::thread::sleep(Duration::from_millis(200));
    wait_overseer_idle(d);
}

fn db(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

/// What led to the chat's last turn, set the way a turn sets it (a state no client can ask for).
fn last_turn_was(d: &Daemon, cause: &str) {
    db(d).execute("UPDATE overseer_sessions SET last_cause=?1", [cause]).unwrap();
}

/// Overseer's propose from a turn started by `cause`, with the whole reply.
fn propose(d: &Daemon, cause: &str, action: Value) -> Value {
    last_turn_was(d, cause);
    let line = d.raw(format!("{}\n", json!({"id": 1, "method": "overseer.propose", "params": {"actions": [action], "source": "ctl"}})).as_bytes());
    serde_json::from_str(&line).unwrap()
}

/// A question for a new agent that the daemon keeps read-only.
fn lookup(repo: &Path) -> Value {
    json!({"action": "start", "repo": repo, "title": "Build folder", "prompt": "Which files does the build folder hold? List them.", "permission_mode": "read-only"})
}

fn agent_ids(d: &Daemon) -> Vec<Value> {
    d.runs().iter().map(|r| r["id"].clone()).collect()
}

fn open_proposals(d: &Daemon) -> Vec<Value> {
    session(d)["proposals"].as_array().cloned().unwrap_or_default()
}

fn lookups_kept(d: &Daemon) -> i64 {
    db(d).query_row("SELECT COUNT(*) FROM overseer_lookups", [], |r| r.get(0)).unwrap()
}

/// At Ask first, a question for a read-only agent is carried out at once: no proposal waits, the
/// agent runs in its tool's own read-only setting, and the chat has the card of what Overseer did.
#[test]
fn a_read_only_question_start_goes_out_at_ask_first_without_a_yes_and_is_recorded() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file);
    owner_asks(&d);
    assert_eq!(session(&d)["level"], "ask_first");
    std::fs::write(&mode_file, "echo").unwrap();
    let before = agent_ids(&d);

    let sent = propose(&d, "owner", lookup(&checkout));
    assert_eq!((&sent["result"]["done"], &sent["result"]["state"]), (&json!(true), &json!("yes")), "{sent}");
    assert_eq!(sent["result"]["result"], SENT, "{sent}");
    assert!(open_proposals(&d).is_empty(), "nothing waits for a yes: {sent}");

    let run = until("the lookup's agent", 20, || d.runs().into_iter().find(|x| !before.contains(&x["id"])));
    let id = run["id"].as_str().unwrap().to_string();
    assert_eq!((run["title"].as_str(), run["harness"].as_str()), (Some("Overseer's lookup: Build folder"), Some("claude")), "{run}");
    d.wait_done(&id, 30);
    assert_eq!(d.call("permission.run_mode", json!({"run_id": id}))["mode"], "plan", "the agent's tool keeps it read-only");
    let said: Vec<String> = d.events(&id).iter().filter(|e| e["kind"] == "output").filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).filter(|t| t.starts_with("ECHO ")).collect();
    assert!(!said.is_empty() && said.iter().all(|turn| turn.contains("\"--permission-mode\",\"plan\"")), "{said:?}");

    // Recorded like any other action: its card in the chat, its row, the event on the agent.
    let proposal = sent["result"]["proposal"].clone();
    let card = session(&d)["cards"].as_array().unwrap().iter().find(|c| c["id"] == proposal).cloned().unwrap_or_else(|| panic!("no card for {proposal}"));
    assert_eq!((card["state"].as_str(), card["answered_by"].as_str()), (Some("yes"), Some("the ask first level")), "{card}");
    assert!(card["lines"][0].as_str().unwrap().starts_with("Start “Overseer's lookup: Build folder” in "), "{card}");
    assert_eq!((&card["rows"][0]["run_id"], &card["rows"][0]["action"]), (&json!(id), &json!("start")), "{card}");
    let acted = d.events(&id).into_iter().any(|e| e["kind"] == "overseer_action" && e["payload"]["action"] == "start" && e["payload"]["proposal"] == proposal);
    assert!(acted, "the agent's own feed says Overseer started it");

    let kept: String = db(&d).query_row("SELECT question FROM overseer_lookups WHERE run_id=?1", [&id], |row| row.get(0)).unwrap();
    assert_eq!(kept, QUESTION, "the lookup is kept with the owner's question");
}

/// The class is the enforced mode, never the task's words: a start that only says "change nothing",
/// and a read-only start in a turn Overseer started by itself, wait for a yes as before.
#[test]
fn the_same_start_without_enforced_read_only_still_waits_for_a_yes() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file);
    owner_asks(&d);
    std::fs::write(&mode_file, "echo").unwrap();
    let before = agent_ids(&d);

    let mut words_only = lookup(&checkout);
    words_only.as_object_mut().unwrap().remove("permission_mode");
    words_only["prompt"] = json!("Read only, change nothing: which files does the build folder hold?");
    let waits = propose(&d, "owner", words_only);
    assert_eq!((&waits["result"]["done"], &waits["result"]["state"]), (&json!(false), &json!("open")), "{waits}");

    let by_itself = propose(&d, "check_in", lookup(&checkout));
    assert_eq!((&by_itself["result"]["done"], &by_itself["result"]["state"]), (&json!(false), &json!("open")), "{by_itself}");

    // A mark the model wrote itself changes nothing.
    let mut claimed = lookup(&checkout);
    claimed.as_object_mut().unwrap().remove("permission_mode");
    claimed["lookup"] = json!({"question": QUESTION});
    let still_waits = propose(&d, "owner", claimed);
    assert_eq!(still_waits["result"]["done"], false, "{still_waits}");
    let stored = open_proposals(&d).into_iter().find(|p| p["id"] == still_waits["result"]["proposal"]).expect("its proposal waits");
    assert!(stored["actions"][0]["lookup"].is_null(), "{stored}");

    assert_eq!(open_proposals(&d).len(), 3, "each waits for its yes");
    assert_eq!(agent_ids(&d), before, "no agent started");
    assert_eq!(lookups_kept(&d), 0);
}

/// When the lookup's agent ends, Overseer gets a turn of its own with the owner's question and
/// the agent's report, and the report is settled in the chat without the owner asking again.
#[test]
fn a_lookups_report_leads_to_an_answer_turn() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file);
    owner_asks(&d);
    std::fs::write(&mode_file, "echo").unwrap();
    let before = agent_ids(&d);
    let overseer = session(&d)["run_id"].as_str().unwrap().to_string();
    let turns_before = d.call("run.turns", json!({"run_id": overseer})).as_array().unwrap().len();

    let sent = propose(&d, "owner", lookup(&checkout));
    assert_eq!(sent["result"]["done"], true, "{sent}");
    let run = until("the lookup's agent", 20, || d.runs().into_iter().find(|x| !before.contains(&x["id"])));
    let id = run["id"].as_str().unwrap().to_string();
    assert_eq!(d.wait_done(&id, 30)["status"], "completed");

    until("Overseer's turn about the lookup", 60, || {
        let told: i64 = db(&d).query_row("SELECT COUNT(*) FROM overseer_turns WHERE cause='lookup'", [], |row| row.get(0)).unwrap();
        (told > 0).then_some(())
    });
    let turns = d.call("run.turns", json!({"run_id": overseer})).as_array().cloned().unwrap();
    assert_eq!(turns.len(), turns_before + 1, "one turn answers it");
    let prompt = turns.last().unwrap()["prompt"].as_str().unwrap().to_string();
    assert!(prompt.contains("Lookups that came back."), "{prompt}");
    assert!(prompt.contains(QUESTION), "the owner's question goes with it: {prompt}");
    assert!(prompt.contains("ECHO "), "the agent's report goes with it: {prompt}");
    assert!(prompt.trim_end().ends_with("Answer the owner's question."), "{prompt}");
    assert!(!prompt.contains("Agents that ended."), "a lookup is not reported as an ordinary end: {prompt}");

    wait_overseer_idle(&d);
    let (state, message): (String, Option<String>) = until("the report is in the chat", 30, || {
        let row: (String, Option<String>) = db(&d).query_row("SELECT state, message_id FROM owed_reports WHERE run_id=?1", [&id], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        (row.0 == "delivered").then_some(row)
    });
    assert_eq!(state, "delivered");
    let message = message.expect("the report's message");
    let said = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().unwrap().iter().find(|m| m["id"] == message.as_str()).cloned().expect("the message is in the chat");
    assert_eq!(said["source"], "overseer", "{said}");
    let answered: Option<i64> = db(&d).query_row("SELECT answered_ms FROM overseer_lookups WHERE run_id=?1", [&id], |row| row.get(0)).unwrap();
    assert!(answered.is_some(), "the lookup is answered once");
}

/// A lookup that cannot start says so in plain words when it is asked for: a tool with no
/// read-only setting, and an account that is signed out. Nothing starts and no card is made.
#[test]
fn a_refused_lookup_says_so_in_plain_words() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file);
    let created = d.call("account.create", json!({"provider": "anthropic", "name": "Claude C", "group_id": "personal"}));
    let folder = Path::new(created["account"]["home"].as_str().unwrap()).join("claude");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("signed-out"), "").unwrap();
    owner_asks(&d);
    std::fs::write(&mode_file, "echo").unwrap();
    let before = agent_ids(&d);

    let mut unsupported = lookup(&checkout);
    unsupported["harness"] = json!("opencode");
    let refused = propose(&d, "owner", unsupported);
    assert_eq!(refused["error"]["code"], "read_only_unsupported", "{refused}");
    assert_eq!(refused["error"]["message"], "Could not look it up: OpenCode cannot run read-only here; start this agent on Claude Code or Codex", "{refused}");

    let mut signed_out = lookup(&checkout);
    signed_out["profile"] = json!("Claude C");
    let failed = propose(&d, "owner", signed_out);
    assert_eq!(failed["error"]["code"], "account_signed_out", "{failed}");
    assert_eq!(failed["error"]["message"], "Could not look it up: the account Claude C is signed out", "{failed}");
    assert!(failed["error"]["data"]["valid"]["accounts"].is_array(), "the accounts that can take it: {failed}");
    assert!(open_proposals(&d).is_empty(), "{failed}");

    assert_eq!(agent_ids(&d), before, "no agent started");
    assert_eq!(lookups_kept(&d), 0);
}
