//! What Overseer's chat offers and starts (the owner's report from the installed app):
//! - a trouble card offers only accounts that can take the agent now, and follows a group that is
//!   turned on or off;
//! - a continue is tried once per account for one stop, and never on an account that is off or
//!   signed out;
//! - a turn of the chat that is sent again has its origin, so its actions are not refused;
//! - an agent started read-only keeps that mode on Auto's route and on its later turns.
//!
//! Uses the SYNTHETIC Claude Code fixture (fixtures/fake-harness/claude-fixture.js) and the Codex
//! app-server fixture; no model runs and no account is used.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::time::{Duration, Instant};

fn claude_fixture() -> String {
    repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string()
}

fn codex_app_fixture() -> String {
    repo_root().join("fixtures/fake-harness/codex-app-fixture.js").display().to_string()
}

/// A daemon whose Claude is the fixture: Overseer's turns answer as Overseer, each agent takes the
/// mode in the mode file when it starts. No check-ins, so every turn is one the test asked for.
fn daemon(mode_file: &Path, extra: &[(&str, &str)]) -> Daemon {
    std::fs::write(mode_file, "overseer").unwrap();
    let mode = mode_file.display().to_string();
    let fixture = claude_fixture();
    let mut env: Vec<(&str, &str)> = vec![("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_MODE_FILE", &mode), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE")];
    for (k, v) in extra {
        env.retain(|(key, _)| key != k);
        env.push((k, v));
    }
    let d = Daemon::start(&env);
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

/// Overseer's first reply: the conversation exists and the last turn was the owner's.
fn first_reply(d: &Daemon) -> Value {
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    std::thread::sleep(Duration::from_millis(200));
    wait_overseer_idle(d)
}

/// A run as the daemon lists it, Overseer's own hidden one included.
fn hidden(d: &Daemon, id: &str) -> Value {
    d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|r| r["id"] == id).cloned().unwrap_or(Value::Null)
}

fn db(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

/// What led to a turn of the chat, as its origin row has it.
fn origin_of(d: &Daemon, turn: &str) -> Option<String> {
    use rusqlite::OptionalExtension;
    db(d).query_row("SELECT cause FROM overseer_turns WHERE turn_id=?1", [turn], |r| r.get(0)).optional().unwrap()
}

/// What led to the chat's last turn, set the way a turn sets it (a state no client can ask for).
fn last_turn_was(d: &Daemon, cause: &str) {
    db(d).execute("UPDATE overseer_sessions SET last_cause=?1", [cause]).unwrap();
}

fn launch_of(d: &Daemon, run: &str) -> Value {
    let text: String = db(d).query_row("SELECT launch FROM runs WHERE id=?1", [run], |r| r.get(0)).unwrap();
    serde_json::from_str(&text).unwrap()
}

/// The whole reply, with its error code (`try_call` keeps only the message).
fn reply(d: &Daemon, method: &str, params: Value) -> Value {
    let line = d.raw(format!("{}\n", json!({"id": 1, "method": method, "params": params})).as_bytes());
    serde_json::from_str(&line).unwrap()
}

fn group(d: &Daemon, name: &str) -> String {
    d.call("account_group.add", json!({"name": name}))["group"]["id"].as_str().unwrap().to_string()
}

/// A Claude account in a group: its id and its Claude Code folder.
fn account(d: &Daemon, name: &str, group: &str) -> (String, std::path::PathBuf) {
    let created = d.call("account.create", json!({"provider": "anthropic", "name": name, "group_id": group}));
    let folder = Path::new(created["account"]["home"].as_str().unwrap()).join("claude");
    std::fs::create_dir_all(&folder).unwrap();
    (created["account"]["id"].as_str().unwrap().to_string(), folder)
}

/// The fixture reads a folder holding `signed-out` as signed out.
fn sign_out(folder: &Path) {
    std::fs::write(folder.join("signed-out"), "").unwrap();
}

fn claude_task(d: &Daemon, repo: &Path, mode_file: &Path, mode: &str, title: &str, prompt: &str) -> String {
    std::fs::write(mode_file, mode).unwrap();
    let created = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": prompt, "title": title}));
    run_id(&created)
}

/// An agent that reached its usage limit and came back to Overseer, whose turn about it ended.
fn limited_agent(d: &Daemon, repo: &Path, mode_file: &Path) -> String {
    limited_agent_in(d, repo, mode_file, "ratelimit")
}

/// The same, in the fixture's mode: `ratelimit-reset` says when the limit resets.
fn limited_agent_in(d: &Daemon, repo: &Path, mode_file: &Path, mode: &str) -> String {
    // Continuity off: with it on, a usage limit waits on the agent's own card and its run does not end.
    d.call("settings.set", json!({"values": {"enabled": false}}));
    let run = claude_task(d, repo, mode_file, mode, "Limited", "write the API");
    assert_eq!(d.wait_done(&run, 30)["status"], "failed");
    until("Overseer's turn about the limit", 60, || {
        let told: i64 = db(d).query_row("SELECT COUNT(*) FROM overseer_turns WHERE cause='trouble'", [], |r| r.get(0)).unwrap();
        (told > 0).then_some(())
    });
    wait_overseer_idle(d);
    run
}

/// The agent's trouble card as the conversation gives it now.
fn trouble_card(d: &Daemon, agent: &str) -> Value {
    until("the trouble card", 30, || {
        let all = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().cloned().unwrap_or_default();
        all.into_iter().find(|m| m["card"]["kind"] == "trouble" && m["card"]["agent"] == agent)
    })
}

/// The accounts a card offers to continue on.
fn continue_offers(card: &Value) -> Vec<String> {
    card["card"]["offers"].as_array().unwrap().iter().filter(|o| o["action"] == "continue").map(|o| o["profile"].as_str().unwrap().to_string()).collect()
}

fn proposal(d: &Daemon, id: &Value) -> Value {
    session(d)["proposals"].as_array().unwrap().iter().find(|p| &p["id"] == id).cloned().unwrap_or_else(|| panic!("no proposal {id}"))
}

fn yes(d: &Daemon, id: &Value) -> Value {
    d.call("overseer.answer", json!({"id": id, "yes": true, "surface": "ctl", "by": "owner"}))
}

/// Proposes a continue as the owner's own request, with the whole reply.
fn ask_continue(d: &Daemon, action: Value) -> Value {
    last_turn_was(d, "owner");
    reply(d, "overseer.propose", json!({"actions": [action], "source": "ctl"}))
}

/// What the fixture's echo mode printed for each turn of a run: the arguments it was started with.
fn echoes(d: &Daemon, run: &str) -> Vec<String> {
    d.events(run).iter().filter(|e| e["kind"] == "output").filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).filter(|t| t.starts_with("ECHO ")).collect()
}

// ---------------------------------------------------------------------- offers

/// A trouble card offers only an account that can take the agent now. With none, it says so and
/// names what the owner can do; turning the group on brings its account onto the card, and turning
/// it off takes it away at once.
#[test]
fn a_trouble_card_offers_only_accounts_usable_now_and_follows_a_group_turned_on() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[]);
    let work = group(&d, "Work");
    let (ready, _) = account(&d, "Claude B", &work);
    let (signed_out, folder) = account(&d, "Claude C", "personal");
    sign_out(&folder);
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    first_reply(&d);

    let limited = limited_agent(&d, &checkout, &mode_file);
    let card = trouble_card(&d, &limited);
    assert!(continue_offers(&card).is_empty(), "an account that is off or signed out is offered: {card}");
    let none = &card["card"]["none_usable"];
    assert_eq!(none["words"], "No other account can take this agent right now. You can turn on the group Work, or sign in to Claude C.", "{card}");
    assert_eq!(none["fixes"], json!([{"fix": "turn_on_group", "group_id": work, "name": "Work"}, {"fix": "sign_in", "profile_id": signed_out, "name": "Claude C"}]), "{card}");
    let raised = d.events(&limited).into_iter().find(|e| e["kind"] == "trouble").expect("the agent's own card");
    assert!(raised["payload"]["offers"].as_array().unwrap().iter().all(|o| o["action"] != "continue"), "{raised}");
    assert_eq!(raised["payload"]["none_usable"]["words"], none["words"], "{raised}");

    // The group is turned on: its account is offered, in the conversation and on the agent's card.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    let card = until("the card offers Claude B", 20, || {
        let card = trouble_card(&d, &limited);
        (continue_offers(&card) == vec![ready.clone()]).then_some(card)
    });
    assert!(card["card"]["none_usable"].is_null(), "{card}");
    until("the agent's own card was refreshed", 20, || {
        d.events(&limited).into_iter().find(|e| e["kind"] == "trouble" && e["payload"]["refreshed"] == true
            && e["payload"]["offers"].as_array().unwrap().iter().any(|o| o["action"] == "continue" && o["profile"] == ready.as_str()))
    });

    // Turned off again: gone when the card is read next, with no wait.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let card = trouble_card(&d, &limited);
    assert!(continue_offers(&card).is_empty(), "{card}");
    assert!(card["card"]["none_usable"]["words"].as_str().unwrap().starts_with("No other account can take this agent right now."), "{card}");
}

/// While no account can take an agent at its usage limit, Overseer says what would help and
/// proposes nothing: its own retry, or a continue on the same account, is refused. Once an account
/// is usable, Overseer's continue on it is a proposal again.
#[test]
fn overseer_proposes_nothing_for_a_limited_agent_until_an_account_can_take_it() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[]);
    let (spare, _) = account(&d, "Claude B", "personal");
    d.call("account.set_enabled", json!({"id": spare, "enabled": false}));
    first_reply(&d);

    let limited = limited_agent_in(&d, &checkout, &mode_file, "ratelimit-reset");
    let help = "No other account can take this agent right now. You can turn on the account Claude B.";
    let card = trouble_card(&d, &limited);
    assert_eq!(card["card"]["none_usable"]["words"], help, "{card}");

    // Overseer's turn about it said the card's words and proposed nothing for the agent.
    let names_agent = |p: &Value| p["actions"].as_array().unwrap().iter().any(|a| a["agent"] == limited.as_str());
    let proposed: Vec<Value> = session(&d)["proposals"].as_array().unwrap().iter().filter(|p| names_agent(p)).cloned().collect();
    assert!(proposed.is_empty(), "a proposal that cannot work: {proposed:?}");
    let messages = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().cloned().unwrap();
    let said = messages.iter().filter(|m| m["source"] == "overseer").filter_map(|m| m["text"].as_str()).last().unwrap().to_string();
    assert!(said.starts_with("Limited reached its account's usage limit; it resets at ") && said.ends_with(help), "{said}");

    // The model asking anyway is refused, with when the limit resets and the same words.
    last_turn_was(&d, "trouble");
    for action in [json!({"action": "retry", "agent": limited}), json!({"action": "continue", "agent": limited})] {
        let refused = reply(&d, "overseer.propose", json!({"actions": [action], "source": "ctl"}));
        assert_eq!(refused["error"]["code"], "usage_limit_not_reset", "{refused}");
        assert!(refused["error"]["data"]["resets_at_ms"].as_i64().is_some(), "{refused}");
        let message = refused["error"]["message"].as_str().unwrap();
        assert!(message.contains("the turn would fail at once. It resets at ") && message.ends_with(help), "{refused}");
    }
    assert!(session(&d)["proposals"].as_array().unwrap().iter().all(|p| !names_agent(p)), "a refused action left a proposal");
    assert_eq!(d.runs().iter().filter(|x| x["task_id"] == d.run(&limited)["task_id"]).count(), 1, "nothing started");
    assert_eq!(d.run(&limited)["status"], "failed", "the agent was sent again");

    // Claude B is turned on: the card offers it, and Overseer's continue on it is proposed.
    d.call("account.set_enabled", json!({"id": spare, "enabled": true}));
    until("the card offers Claude B", 20, || (continue_offers(&trouble_card(&d, &limited)) == vec![spare.clone()]).then_some(()));
    last_turn_was(&d, "trouble");
    let asked = reply(&d, "overseer.propose", json!({"actions": [{"action": "continue", "agent": limited, "profile": spare}], "source": "ctl"}));
    let made = proposal(&d, &asked["result"]["proposal"]);
    assert_eq!((made["actions"][0]["action"].as_str(), made["actions"][0]["profile"].as_str()), (Some("continue"), Some(spare.as_str())), "{made}");
    // A retry on the limited account still cannot work before its reset.
    let refused = reply(&d, "overseer.propose", json!({"actions": [{"action": "retry", "agent": limited}], "source": "ctl"}));
    assert_eq!(refused["error"]["code"], "usage_limit_not_reset", "{refused}");
}

// ---------------------------------------------------------------------- the accounts tool

/// The accounts tool says, for each account, its group and whether that is on, whether the
/// account is on, its sign-in, and whether it can take work now.
#[test]
fn the_accounts_tool_says_each_accounts_group_switches_and_sign_in() {
    let r = tmp();
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[]);
    let work = group(&d, "Work");
    let (ready, _) = account(&d, "Claude B", &work);
    let (signed_out, folder) = account(&d, "Claude C", "personal");
    sign_out(&folder);
    let (off, _) = account(&d, "Claude D", "personal");
    d.call("account.set_enabled", json!({"id": off, "enabled": false}));

    let token = d.call("overseer.token", json!({"run_id": "t-overseer", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    let listed = || d.call("overseer.tool", json!({"token": token, "name": "accounts", "arguments": {}}))["text"].as_str().unwrap().to_string();
    let line = |text: &str, id: &str| text.lines().find(|l| l.starts_with(&format!("{id} · "))).unwrap_or_else(|| panic!("no line for {id}: {text}")).to_string();

    let text = listed();
    assert_eq!(line(&text, &ready), format!("{ready} · Claude B · claude · other · group Work (on) · account on · signed in · usable"));
    assert_eq!(line(&text, &signed_out), format!("{signed_out} · Claude C · claude · other · group Personal (on) · account on · signed out · not usable"));
    assert_eq!(line(&text, &off), format!("{off} · Claude D · claude · other · group Personal (on) · account off · sign-in not read · not usable"));
    assert!(text.contains("Start or continue an agent only on an account marked usable."), "{text}");

    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    assert_eq!(line(&listed(), &ready), format!("{ready} · Claude B · claude · other · group Work (off) · account on · sign-in not read · not usable"));
}

// ---------------------------------------------------------------------- one try per account

/// Even when the owner asks: a continue on an account that is off or signed out is refused with
/// its reason and never tried; an account the daemon refused is not tried again for the same stop
/// until the accounts change.
#[test]
fn a_continue_is_tried_once_per_account_and_never_where_it_cannot_run() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[]);
    let (ready, _) = account(&d, "Claude B", "personal");
    let (signed_out, folder) = account(&d, "Claude C", "personal");
    sign_out(&folder);
    let (off, _) = account(&d, "Claude D", "personal");
    d.call("account.set_enabled", json!({"id": off, "enabled": false}));
    let (spare, _) = account(&d, "Claude E", "personal");
    first_reply(&d);
    let limited = limited_agent(&d, &checkout, &mode_file);
    let attempts = || -> Vec<(String, String)> {
        let db = db(&d);
        let mut rows = db.prepare("SELECT account, outcome FROM overseer_continue_attempts WHERE run_id=?1 ORDER BY ts").unwrap();
        let found = rows.query_map([&limited], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|row| row.unwrap()).collect();
        found
    };
    let turns_before = d.call("run.turns", json!({"run_id": limited})).as_array().unwrap().len();

    // Off, or signed out: refused with which, and not tried.
    let refused = ask_continue(&d, json!({"action": "continue", "agent": limited, "profile": off}));
    assert_eq!(refused["error"]["code"], "account_off", "{refused}");
    let refused = ask_continue(&d, json!({"action": "continue", "agent": limited, "profile": signed_out}));
    assert_eq!(refused["error"]["code"], "account_signed_out", "{refused}");
    assert!(refused["error"]["message"].as_str().unwrap().starts_with("Claude C is signed out. It was not tried."), "{refused}");
    assert!(attempts().is_empty(), "an account that cannot run was tried: {:?}", attempts());

    // A try the daemon refuses (Claude B is not a Codex account) counts: not again for this stop.
    let asked = ask_continue(&d, json!({"action": "continue", "agent": limited, "profile": ready, "harness": "codex"}));
    let answered = yes(&d, &asked["result"]["proposal"]);
    assert!(answered["result"].as_str().unwrap().contains("is a claude account, not Codex"), "{answered}");
    assert_eq!(attempts(), vec![(ready.clone(), "refused".to_string())]);
    let again = ask_continue(&d, json!({"action": "continue", "agent": limited, "profile": ready}));
    assert_eq!(again["error"]["code"], "continue_already_tried", "{again}");
    assert_eq!(again["error"]["data"]["outcome"], "refused", "{again}");
    assert_eq!(d.call("run.turns", json!({"run_id": limited})).as_array().unwrap().len(), turns_before, "nothing was sent");

    // Another account still has its one try, and takes the agent.
    std::fs::write(&mode_file, "echo").unwrap();
    let asked = ask_continue(&d, json!({"action": "continue", "agent": limited, "profile": spare}));
    let answered = yes(&d, &asked["result"]["proposal"]);
    assert!(answered["result"].as_str().unwrap().contains("continued Limited on Claude Code (account Claude E)"), "{answered}");
    assert_eq!(attempts(), vec![(ready.clone(), "refused".to_string()), (spare.clone(), "continued".to_string())]);
    until("the agent went on on Claude E", 30, || d.runs().into_iter().find(|x| x["task_id"] == d.run(&limited)["task_id"] && x["profile_id"] == spare.as_str()));
}

// ---------------------------------------------------------------------- groups stay separate

/// Offers list usable accounts of other groups too, the agent's own group first and each marked.
/// Overseer continues an agent in another group only when the owner's own message asked for it.
#[test]
fn overseer_continues_an_agent_in_another_group_only_when_the_owner_asked() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[]);
    let work = group(&d, "Work");
    let (elsewhere, _) = account(&d, "Claude B", &work);
    let (same, _) = account(&d, "Claude C", "personal");
    first_reply(&d);
    let limited = limited_agent(&d, &checkout, &mode_file);

    let card = trouble_card(&d, &limited);
    let offers: Vec<Value> = card["card"]["offers"].as_array().unwrap().iter().filter(|o| o["action"] == "continue")
        .map(|o| json!([o["profile"], o["group"], o["own_group"], o["label"]])).collect();
    assert_eq!(offers, vec![json!([same, "Personal", true, "Continue on Claude C"]), json!([elsewhere, "Work", false, "Continue on Claude B (in Work)"])], "{card}");

    // Overseer's own turn about the trouble: the other group's account is refused and not tried.
    last_turn_was(&d, "trouble");
    let other = json!({"action": "continue", "agent": limited, "profile": elsewhere});
    let refused = reply(&d, "overseer.propose", json!({"actions": [other.clone()], "source": "ctl"}));
    assert_eq!(refused["error"]["code"], "account_other_group", "{refused}");
    assert_eq!((refused["error"]["data"]["group"].as_str(), refused["error"]["data"]["own_group"].as_str()), (Some("Work"), Some("Personal")), "{refused}");
    assert!(refused["error"]["message"].as_str().unwrap().contains("It was not tried."), "{refused}");
    let tried: i64 = db(&d).query_row("SELECT COUNT(*) FROM overseer_continue_attempts WHERE run_id=?1", [&limited], |r| r.get(0)).unwrap();
    assert_eq!(tried, 0, "a refused group counted as a try");
    assert_eq!(d.runs().iter().filter(|x| x["task_id"] == d.run(&limited)["task_id"]).count(), 1, "nothing started");

    // The owner asks for it: Overseer continues the agent there.
    std::fs::write(&mode_file, "echo").unwrap();
    let asked = ask_continue(&d, other);
    let answered = yes(&d, &asked["result"]["proposal"]);
    assert!(answered["result"].as_str().unwrap().contains("continued Limited on Claude Code (account Claude B)"), "{answered}");
    let successor = until("the agent went on on Claude B", 30, || d.runs().into_iter().find(|x| x["task_id"] == d.run(&limited)["task_id"] && x["profile_id"] == elsewhere.as_str()));
    // Overseer acted on the agent: the windows that follow it are told which run.
    let told = until("the act is told", 15, || d.events(successor["id"].as_str().unwrap()).into_iter().find(|e| e["kind"] == "overseer_action"));
    assert_eq!(told["payload"]["action"], "continue", "{told}");
}

// ---------------------------------------------------------------------- the turn's origin

/// A turn of the chat that failed and is sent again is the same turn: it has its origin (the
/// owner's, whose words it carries) even when none was recorded the first time.
#[test]
fn a_chat_turn_sent_again_has_its_origin() {
    let r = tmp();
    let mode_file = r.path().join("mode");
    let overseer_mode = r.path().join("overseer-mode");
    std::fs::write(&overseer_mode, "auth").unwrap();
    let forced = overseer_mode.display().to_string();
    let d = daemon(&mode_file, &[("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", &forced), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let sent = d.call("overseer.send", json!({"text": "What is everyone doing in the web app?", "surface": "ctl", "harness": "claude"}));
    let (message, run) = (sent["message"]["id"].clone(), sent["run_id"].as_str().unwrap().to_string());
    until("Overseer's turn failed and the conversation said so", 30, || {
        session(&d)["messages"].as_array().unwrap().iter().any(|m| m["card"]["kind"] == "cannot_answer").then_some(())
    });
    let turn = d.call("run.turns", json!({"run_id": run})).as_array().unwrap()[0]["id"].as_str().unwrap().to_string();
    assert_eq!(origin_of(&d, &turn).as_deref(), Some("owner"), "the first send records it");
    // A turn whose origin was never written (a state no client can ask for).
    db(&d).execute("DELETE FROM overseer_turns WHERE turn_id=?1", [&turn]).unwrap();

    std::fs::write(&overseer_mode, "overseer").unwrap();
    let retried = d.call("overseer.retry", json!({"message_id": message}));
    assert_eq!(retried["retried"], true, "{retried}");
    assert_eq!(retried["turn"], turn.as_str(), "the same turn: {retried}");
    until("Overseer answered after Retry", 30, || {
        session(&d)["messages"].as_array().unwrap().iter().any(|m| m["source"] == "overseer").then_some(())
    });
    assert_eq!(origin_of(&d, &turn).as_deref(), Some("owner"), "the turn sent again has its origin");
}

/// The owner's report: the chat's account was turned off, the chat moved to another account, and
/// the continue Overseer asked for there was refused for a turn with no recorded origin. The first
/// turn on the new account has the owner's origin, and the continue goes through.
#[test]
fn the_chat_moved_to_another_account_has_its_origin_and_can_continue_an_agent() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[]);
    let work = group(&d, "Work");
    let (chat_account, _) = account(&d, "Claude W", &work);
    let (spare, _) = account(&d, "Claude B", "personal");
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude", "profile_id": chat_account}));
    std::thread::sleep(Duration::from_millis(200));
    let first = wait_overseer_idle(&d)["run_id"].as_str().unwrap().to_string();
    assert_eq!(hidden(&d, &first)["profile_id"], chat_account.as_str());
    let limited = limited_agent(&d, &checkout, &mode_file);

    // The chat's account goes off: the owner's next words are answered on another account.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let sent = d.call("overseer.send", json!({"text": "And now?", "surface": "ctl"}));
    let next = sent["run_id"].as_str().unwrap_or_else(|| panic!("the chat did not move: {sent}")).to_string();
    assert_ne!(next, first, "{sent}");
    until("the chat answered on its new account", 60, || (hidden(&d, &next)["status"] == "completed").then_some(()));
    assert_eq!(session(&d)["run_id"], next.as_str(), "the conversation follows the move");
    let turn = d.call("run.turns", json!({"run_id": next})).as_array().unwrap()[0]["id"].as_str().unwrap().to_string();
    assert_eq!(origin_of(&d, &turn).as_deref(), Some("owner"), "the first turn after the move carries the owner's words");

    // Overseer's own tool call from that turn, as its harness makes it.
    let token = native_capability(&d, &next);
    let asked = d.call("overseer.tool", json!({"token": token, "name": "propose", "arguments": {"actions": [{"action": "continue", "agent": limited, "profile": spare}]}}));
    assert_ne!(asked["is_error"], true, "{asked}");
    assert!(!asked["text"].as_str().unwrap().contains("no recorded origin"), "{asked}");
    let open = session(&d)["proposals"].as_array().unwrap().iter().rev()
        .find(|p| p["state"] == "open" && p["actions"][0]["action"] == "continue" && p["actions"][0]["profile"] == spare.as_str())
        .cloned().unwrap_or_else(|| panic!("no open continue on Claude B: {asked}"));
    std::fs::write(&mode_file, "echo").unwrap();
    let answered = yes(&d, &open["id"]);
    assert!(answered["result"].as_str().unwrap().contains("continued Limited on Claude Code (account Claude B)"), "{answered}");
    until("the agent went on on Claude B", 30, || d.runs().into_iter().find(|x| x["id"] == limited.as_str() && x["profile_id"] == spare.as_str()));
}

// ---------------------------------------------------------------------- read-only

/// A daemon with Claude (the fixture) and Codex (the app-server fixture, with models to list), and
/// Overseer's conversation started by the owner.
fn routing_daemon(mode_file: &Path, repo: &Path) -> Daemon {
    let codex = codex_app_fixture();
    let d = daemon(mode_file, &[("OVERSEER_CODEX_PATH", &codex), ("FIXTURE_MODE", "managed-models"), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,FIXTURE_MODE")]);
    let seed = claude_task(&d, repo, mode_file, "echo", "Seed", "look around");
    d.wait_done(&seed, 30);
    std::fs::write(mode_file, "overseer").unwrap();
    first_reply(&d);
    d
}

/// Proposes a read-only start as the owner's request, which goes out at once without a yes
/// (overseer/lookups.rs), and returns the proposal's action and the agent it started.
fn start(d: &Daemon, action: Value) -> (Value, Value) {
    let before: Vec<Value> = d.runs().iter().map(|r| r["id"].clone()).collect();
    last_turn_was(d, "owner");
    let asked = d.call("overseer.propose", json!({"actions": [action], "source": "ctl"}));
    assert_eq!(asked["done"], true, "{asked}");
    assert!(asked["result"].as_str().unwrap().contains("started"), "{asked}");
    let proposed = d.call("overseer.card", json!({"id": asked["proposal"]}))["actions"][0].clone();
    let run = until("the new agent", 20, || d.runs().into_iter().find(|r| !before.contains(&r["id"])));
    (proposed, run)
}

fn settled(d: &Daemon, run: &str) -> Value {
    d.wait_status(run, |s| !["queued", "starting", "running"].contains(&s), 30)
}

/// The read-only setting a run's harness is given, from its saved launch: Claude Code's plan
/// mode, or Codex's thread policy (never ask, read-only sandbox).
fn assert_kept_read_only(d: &Daemon, run: &Value, when: &str) {
    let id = run["id"].as_str().unwrap();
    let generic = launch_of(d, id)["generic"].clone();
    match run["harness"].as_str().unwrap() {
        "claude" => assert_eq!(generic["opts"]["mode"], "plan", "{when}: {generic}"),
        "codex-app" => assert_eq!((generic["approval"].as_str(), generic["sandbox"].as_str()), (Some("never"), Some("read-only")), "{when}: {generic}"),
        other => panic!("{when}: Auto picked {other}, which this test has no fixture for"),
    }
    assert_eq!(d.call("permission.run_mode", json!({"run_id": id}))["mode"], "plan", "{when}");
    if run["harness"] == "claude" {
        let said = echoes(d, id);
        assert!(!said.is_empty() && said.iter().all(|turn| turn.contains("\"--permission-mode\",\"plan\"")), "{when}: every turn was started in plan mode: {said:?}");
    }
}

/// Read-only names no harness or account: Auto still picks the route, and the agent starts in its
/// harness's read-only setting and keeps it on its next turn.
#[test]
fn a_read_only_start_keeps_its_mode_on_autos_route_and_on_the_next_turn() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = routing_daemon(&mode_file, &checkout);
    std::fs::write(&mode_file, "echo").unwrap();

    let (proposed, run) = start(&d, json!({"action": "start", "repo": checkout, "title": "Review", "prompt": "Review the parser. Change nothing.", "permission_mode": "plan"}));
    assert_eq!(proposed["route"]["how"], "auto", "read-only alone does not name a route: {proposed}");
    assert_eq!(proposed["permission_mode"], "read-only", "{proposed}");
    assert_eq!((&run["harness"], &run["profile_id"]), (&proposed["harness"], &proposed["profile_id"]), "{run}");
    let id = run["id"].as_str().unwrap().to_string();
    settled(&d, &id);
    assert_kept_read_only(&d, &run, "its first turn");

    d.call("run.follow_up", json!({"run_id": id, "prompt": "Now list what you would change."}));
    until("its second turn ended", 30, || {
        let turns = d.call("run.turns", json!({"run_id": id})).as_array().cloned().unwrap_or_default();
        (turns.len() == 2 && turns.iter().all(|t| t["status"] == "completed")).then_some(())
    });
    assert_kept_read_only(&d, &run, "its second turn");
}

/// With Auto routing off the read-only agent runs on Overseer's own harness in plan mode, on every
/// turn. Overseer does not lift it by itself; the owner's request does.
#[test]
fn a_read_only_agent_stays_read_only_until_the_owner_asks_for_edits() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    first_reply(&d);
    std::fs::write(&mode_file, "echo").unwrap();

    let (proposed, run) = start(&d, json!({"action": "start", "repo": checkout, "title": "Review", "prompt": "Review the parser. Change nothing.", "permission_mode": "read-only"}));
    assert_eq!(proposed["route"]["how"], "default", "{proposed}");
    assert_eq!(run["harness"], "claude", "{run}");
    let id = run["id"].as_str().unwrap().to_string();
    d.wait_done(&id, 30);
    assert_kept_read_only(&d, &run, "its first turn");

    d.call("run.follow_up", json!({"run_id": id, "prompt": "Now list what you would change."}));
    until("its second turn", 30, || (echoes(&d, &id).len() == 2).then_some(()));
    assert_kept_read_only(&d, &run, "its second turn");

    // A turn Overseer started by itself asks to let it edit: refused, with the rule's code.
    last_turn_was(&d, "check_in");
    let lift = json!({"actions": [{"action": "mode", "agent": id, "mode": "Accept edits", "why": "it found the fix"}], "source": "ctl"});
    let refused = reply(&d, "overseer.propose", lift.clone());
    assert_eq!(refused["error"]["code"], "read_only_kept", "{refused}");
    assert_eq!(d.call("permission.run_mode", json!({"run_id": id}))["mode"], "plan");

    // The owner asks: the mode is theirs to change.
    last_turn_was(&d, "owner");
    let asked = d.call("overseer.propose", lift);
    yes(&d, &asked["proposal"]);
    assert_eq!(d.call("permission.run_mode", json!({"run_id": id}))["mode"], "acceptEdits");
}

/// A harness with no read-only setting is never started "read-only" in words only: the start is
/// refused with the rule's code.
#[test]
fn a_read_only_start_on_a_harness_without_that_setting_is_refused() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = daemon(&mode_file, &[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    first_reply(&d);
    last_turn_was(&d, "owner");
    let refused = reply(&d, "overseer.propose", json!({"actions": [{"action": "start", "repo": checkout, "title": "Review", "prompt": "Review the parser.", "harness": "opencode", "permission_mode": "read-only"}], "source": "ctl"}));
    assert_eq!(refused["error"]["code"], "read_only_unsupported", "{refused}");
}
