//! Overseer's own chat when its account can't serve a turn (production build 96c4f5cae: Overseer's Claude login could no longer be refreshed, every turn failed, and the chat
//! said nothing). Four REPLAYED accounts (fixtures/fake-harness/recorded-account.js): Personal
//! Claude, Work Claude, Personal ChatGPT and Work ChatGPT. Overseer's chat runs on Personal Claude;
//! its failure is the real run's own answer (fixtures/recorded-accounts/personal-claude/claude/
//! oauth-expired.jsonl: `authentication_failed`, then the error result, exit 1). No model, login or
//! network is used.
//! - Continuity off: one Notice card names the account by its label, offers its sign-in, and shows
//!   nothing of the harness's text (which goes to the daemon log); each failed turn says so.
//! - Continuity on, another account available: Overseer moves its chat there with the Continuity
//!   switch card, and the turn that failed is sent there once.
//! - Continuity on, nothing available: "no account is available", with why for each account.
//! - A usage limit can only move the chat to a different provider.

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use world::*;

const ACCOUNTS: [(&str, &str, &str, bool); 4] = [
    ("Personal Claude", "anthropic", "personal-claude", false),
    ("Work Claude", "anthropic", "work-claude", true),
    ("Personal ChatGPT", "openai", "personal-chatgpt", false),
    ("Work ChatGPT", "openai", "work-chatgpt", true),
];

struct Lab {
    _w: World,
    d: Daemon,
    _r: tempfile::TempDir,
    ids: BTreeMap<&'static str, String>,
    homes: BTreeMap<&'static str, PathBuf>,
    starts: PathBuf,
}

fn lab(continuity: bool) -> Lab {
    let w = World::new();
    let r = tmp();
    let fixture = repo_root().join("fixtures/fake-harness/recorded-account.js").display().to_string();
    let starts = r.path().join("starts.jsonl");
    let system = r.path().join("system-home");
    std::fs::create_dir_all(&system).unwrap();
    let (starts_s, system_s) = (starts.display().to_string(), system.display().to_string());
    let d = w.start(&no_ollama(), &[
        ("OVERSEER_CLAUDE_PATH", fixture.as_str()), ("OVERSEER_CODEX_PATH", fixture.as_str()),
        ("OVERSEER_OPENCODE_PATH", "/nonexistent/opencode"), ("OVERSEER_GEMINI_PATH", "/nonexistent/gemini"),
        ("OVERSEER_TEST_SYSTEM_HOME", system_s.as_str()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "RECORDED_START_LOG"), ("RECORDED_START_LOG", starts_s.as_str()),
        ("OVERSEER_TEST_RETRY_BASE_MS", "100"), ("OVERSEER_TEST_RETRY_CAP_MS", "400"),
    ]);
    d.call("auto.mode.set", json!({"enabled": false}));
    let work = d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    let (mut ids, mut homes) = (BTreeMap::new(), BTreeMap::new());
    for (label, provider, recording, in_work) in ACCOUNTS {
        let created = d.call("account.create", json!({"provider": provider, "name": label, "group_id": if in_work { work.as_str() } else { "personal" }}));
        let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(if provider == "anthropic" { "claude" } else { "codex" });
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("recorded-account.json"), json!({"recording": recording}).to_string()).unwrap();
        ids.insert(label, created["account"]["id"].as_str().unwrap().to_string());
        homes.insert(label, home);
    }
    // The Mac's default logins have nothing recorded: off, so only the four accounts run anything.
    for id in ["system-claude", "system-codex"] { d.call("account.set_enabled", json!({"id": id, "enabled": false})); }
    d.call("settings.set", json!({"values": {"enabled": continuity}}));
    d.call("overseer.session", json!({}));
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("client.preferences.set", json!({"manual": {"account": ids["Personal Claude"], "harness": "claude", "model": ""}}));
    Lab { _w: w, d, _r: r, ids, homes, starts }
}

impl Lab {
    fn mode(&self, label: &str, mode: &str) { std::fs::write(self.homes[label].join("mode"), mode).unwrap(); }
    fn session(&self) -> Value { self.d.call("overseer.session", json!({})) }
    fn hidden(&self, id: &str) -> Value {
        self.d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|x| x["id"] == id).cloned().unwrap_or(Value::Null)
    }
    fn until<T>(&self, what: &str, mut f: impl FnMut() -> Option<T>) -> T {
        let end = Instant::now() + Duration::from_secs(40);
        loop {
            if let Some(v) = f() { return v; }
            assert!(Instant::now() < end, "never: {what}\nsession: {}", self.session());
            std::thread::sleep(Duration::from_millis(60));
        }
    }
    /// Overseer's first reply, on Personal Claude: the conversation exists and its account works.
    fn first_reply(&self) -> String {
        self.d.call("overseer.send", json!({"text": "Reply OK", "surface": "ctl", "harness": "claude"}));
        let run = self.until("the first reply", || {
            let s = self.session();
            (s["run_status"] == "completed" && s["messages"].as_array().unwrap().iter().any(|m| m["source"] == "overseer")).then(|| s["run_id"].as_str().unwrap().to_string())
        });
        assert_eq!(self.hidden(&run)["profile_id"], self.ids["Personal Claude"]);
        run
    }
    fn notices(&self) -> Vec<Value> {
        self.session()["messages"].as_array().unwrap().iter().filter(|m| m["card"]["notice"].is_object()).cloned().collect()
    }
    fn starts_on(&self, recording: &str) -> Vec<Value> {
        std::fs::read_to_string(&self.starts).unwrap_or_default().lines().filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|e| e["account"] == recording).collect()
    }
    fn log(&self) -> String {
        let mut text = String::new();
        for entry in walk(self.d.home.path()) {
            if entry.file_name().is_some_and(|n| n == "overseerd.log") { text.push_str(&std::fs::read_to_string(&entry).unwrap_or_default()); }
        }
        text
    }
}

fn walk(dir: &std::path::Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = e.path();
        if p.is_dir() { out.extend(walk(&p)); } else { out.push(p); }
    }
    out
}

/// Nothing the harness said reaches the screen: no message or card in the chat carries its words.
fn nothing_raw(l: &Lab) {
    for m in l.session()["messages"].as_array().unwrap() {
        // The words the chat draws: the message, its card's reason, and its Notice's title, line
        // and buttons (ids and other data are never drawn).
        let n = &m["card"]["notice"];
        let mut shown: Vec<&str> = [&m["text"], &m["card"]["reason"], &n["title"], &n["body"]].into_iter().filter_map(Value::as_str).collect();
        shown.extend(n["actions"].as_array().into_iter().flatten().filter_map(|a| a["label"].as_str()));
        let shown = shown.join(" | ");
        for raw in ["Failed to authenticate", "OAuth", "authentication_failed", "could not be refreshed", "Not logged in", " 401", "usage limit reached", "last error ["] {
            assert!(!shown.contains(raw), "the chat shows the harness's own words ({raw:?}): {shown}");
        }
    }
}

#[test]
fn signed_out_with_continuity_off_says_which_account_and_offers_its_sign_in() {
    let l = lab(false);
    let run = l.first_reply();
    l.mode("Personal Claude", "oauth-expired");
    let words = "What is everyone doing?";
    l.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
    let n = l.until("the signed-out notice", || l.notices().into_iter().find(|m| m["card"]["kind"] == "cannot_answer"));
    let notice = &n["card"]["notice"];
    assert_eq!(notice["kind"], "failed", "{n}");
    assert_eq!(notice["title"], "Overseer couldn't answer: your Claude account Personal Claude is signed out.", "{n}");
    assert_eq!(notice["actions"].as_array().unwrap().len(), 1, "{n}");
    assert_eq!(notice["actions"][0]["label"], "Sign in");
    assert_eq!(notice["actions"][0]["message"], json!({"type": "overseerSignIn", "profileId": l.ids["Personal Claude"]}));
    assert_eq!(n["card"]["sign_in"], true);
    assert!(n["text"].as_str().unwrap().starts_with("Overseer couldn't answer: your Claude account Personal Claude is signed out."), "{n}");
    // The chat stays where it is: Continuity is off, so nothing moved.
    assert_eq!(l.session()["run_id"], run.as_str());
    assert_eq!(l.hidden(&run)["status"], "failed");
    nothing_raw(&l);
    assert!(l.log().contains("OAuth session expired and could not be refreshed"), "the harness's words go to the daemon log");
    // The next failed turn says it again (the production chat said it once, a week earlier, and
    // then never again: the same words were found and nothing was added).
    l.d.call("overseer.send", json!({"text": "Are you there?", "surface": "ctl"}));
    l.until("a second notice for the second failed turn", || (l.notices().iter().filter(|m| m["card"]["kind"] == "cannot_answer").count() == 2).then_some(()));
    nothing_raw(&l);
}

#[test]
fn signed_out_with_another_account_moves_the_chat_and_sends_the_turn_there_once() {
    let l = lab(true);
    let first = l.first_reply();
    l.mode("Personal Claude", "oauth-expired");
    let words = "What is everyone doing in the parser?";
    l.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
    let next = l.until("Overseer answered on another account", || {
        let s = l.session();
        let id = s["run_id"].as_str()?.to_string();
        (id != first && s["run_status"] == "completed" && s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").count() >= 2).then_some(id)
    });
    // Continuity's order: Overseer's own agent first (Claude), then the provider order.
    let moved = l.hidden(&next);
    assert_eq!(moved["profile_id"], l.ids["Work Claude"], "{moved}");
    assert_eq!(l.hidden(&first)["status"], "handed_off");
    // The switch card agents get, with Overseer as the one who moved it.
    let n = l.until("the switch notice", || l.notices().into_iter().find(|m| m["card"]["notice"]["kind"] == "switched"));
    let notice = &n["card"]["notice"];
    assert_eq!(notice["title"], "Overseer moved its chat to Work · Work Claude", "{n}");
    assert_eq!(notice["body"], "your Claude account Personal Claude is signed out", "{n}");
    assert_eq!(notice["data"]["subject"], "overseer");
    assert_eq!(notice["data"]["to"], json!({"group": "Work", "account": "Work Claude", "harness": "claude"}));
    assert_eq!(notice["data"]["from"], json!({"group": "Personal", "account": "Personal Claude"}));
    assert_eq!(n["card"]["kind"], "continuity");
    // The turn that failed went once to the new account: one start there, one turn carrying the words.
    let turns = l.d.call("run.turns", json!({"run_id": next}));
    let turns = turns.as_array().unwrap();
    assert_eq!(turns.len(), 1, "{turns:?}");
    assert!(turns[0]["prompt"].as_str().unwrap().contains(words), "{}", turns[0]);
    assert_eq!(l.starts_on("work-claude").len(), 1, "one start on the new account");
    assert!(l.notices().iter().all(|m| m["card"]["kind"] != "cannot_answer"), "no failure card: the chat moved");
    assert!(l.session()["messages"].as_array().unwrap().iter().all(|m| m["card"]["kind"] != "cannot_answer"), "no wait card either: nothing waited");
    let copies = l.session()["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "owner" && m["text"] == words).count();
    assert_eq!(copies, 1, "the words are in the conversation once");
    nothing_raw(&l);
}

#[test]
fn signed_out_with_no_account_available_says_why_for_each() {
    let l = lab(true);
    let first = l.first_reply();
    // Every other account can't take it, each for its own reason.
    l.mode("Work Claude", "signed-out");
    l.d.call("settings.account.set", json!({"id": l.ids["Personal ChatGPT"], "allowed": false}));
    l.d.call("account.set_enabled", json!({"id": l.ids["Work ChatGPT"], "enabled": false}));
    l.mode("Personal Claude", "oauth-expired");
    l.d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl"}));
    let n = l.until("the no-account notice", || l.notices().into_iter().find(|m| m["card"]["kind"] == "cannot_answer"));
    let notice = &n["card"]["notice"];
    let title = notice["title"].as_str().unwrap();
    assert!(title.starts_with("Overseer can't answer: no account is available. "), "{title}");
    for part in ["Claude account Personal Claude is signed out", "Claude account Work Claude is signed out",
                 "ChatGPT account Personal ChatGPT is turned off for Continuity and Auto", "ChatGPT account Work ChatGPT is turned off"] {
        assert!(title.contains(part), "{part:?} in {title}");
    }
    assert!(!title.contains("free"), "available, never free: {title}");
    let why: BTreeMap<String, String> = notice["data"]["accounts"].as_array().unwrap().iter()
        .map(|a| (a["account"].as_str().unwrap().to_string(), a["why"].as_str().unwrap().to_string())).collect();
    for (account, reason) in [("Personal Claude", "signed_out"), ("Work Claude", "signed_out"), ("Personal ChatGPT", "continuity_off"), ("Work ChatGPT", "account_off")] {
        assert_eq!(why.get(account).map(String::as_str), Some(reason), "{account}: {why:?}");
    }
    // A sign-in for each account that is signed out, its own first.
    let actions: Vec<(String, Value)> = notice["actions"].as_array().unwrap().iter().map(|a| (a["label"].as_str().unwrap().to_string(), a["message"]["profileId"].clone())).collect();
    assert_eq!(actions, vec![("Sign in to Personal Claude".to_string(), json!(l.ids["Personal Claude"])), ("Sign in to Work Claude".to_string(), json!(l.ids["Work Claude"]))]);
    assert_eq!(l.session()["run_id"], first.as_str(), "nothing to move to: the chat stays");
    assert_eq!(l.hidden(&first)["status"], "failed");
    assert!(l.starts_on("work-claude").is_empty() && l.starts_on("personal-chatgpt").is_empty() && l.starts_on("work-chatgpt").is_empty(), "nothing started elsewhere");
    nothing_raw(&l);
}

#[test]
fn out_of_usage_skips_the_other_claude_account() {
    let l = lab(true);
    let first = l.first_reply();
    l.d.call("account.set_enabled", json!({"id": l.ids["Work ChatGPT"], "enabled": false}));
    l.mode("Personal Claude", "limit");
    let words = "Summarise the agents";
    l.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
    let next = l.until("Overseer answered on another account", || {
        let s = l.session();
        let id = s["run_id"].as_str()?.to_string();
        (id != first && s["run_status"] == "completed" && s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").count() >= 2).then_some(id)
    });
    assert_eq!(l.hidden(&next)["profile_id"], l.ids["Personal ChatGPT"]);
    let n = l.until("the switch notice", || l.notices().into_iter().find(|m| m["card"]["notice"]["kind"] == "switched"));
    assert_eq!(n["card"]["notice"]["title"], "Overseer moved its chat to Personal · Personal ChatGPT", "{n}");
    assert_eq!(n["card"]["notice"]["body"], "your Claude account Personal Claude is out of usage", "{n}");
    assert_eq!(n["card"]["notice"]["data"]["reason"], "limit");
    assert!(l.starts_on("work-claude").is_empty());
    assert_eq!(l.starts_on("personal-chatgpt").len(), 1);
    assert!(l.d.call("run.turns", json!({"run_id": next})).as_array().unwrap()[0]["prompt"].as_str().unwrap().contains(words));

    // A later sign-out can't route the chat through the still-limited provider's spare login.
    l.mode("Personal ChatGPT", "signed-out");
    l.d.call("overseer.send", json!({"text":"Which agents are still running?", "surface":"ctl"}));
    l.until("sign-out notice", || l.notices().into_iter().find(|m|
        m["card"]["notice"]["run_id"] == next && m["card"]["notice"]["data"]["why"] == "signed_out"));
    assert_eq!(l.session()["run_id"], next);
    assert!(l.starts_on("work-claude").is_empty());
    nothing_raw(&l);
}

/// Production's own case: the only other accounts were ChatGPT ones. Overseer's chat is not an
/// agent's task, so Overseer moves it to another agent's account when its own agent has none.
#[test]
fn signed_out_with_only_a_chatgpt_account_moves_the_chat_to_it() {
    let l = lab(true);
    let first = l.first_reply();
    l.d.call("account.set_enabled", json!({"id": l.ids["Work Claude"], "enabled": false}));
    l.d.call("account.set_enabled", json!({"id": l.ids["Work ChatGPT"], "enabled": false}));
    l.mode("Personal Claude", "oauth-expired");
    let words = "Which agents are stuck?";
    l.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
    let next = l.until("Overseer answered on the ChatGPT account", || {
        let s = l.session();
        let id = s["run_id"].as_str()?.to_string();
        (id != first && s["run_status"] == "completed" && s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").count() >= 2).then_some(id)
    });
    let moved = l.hidden(&next);
    assert_eq!(moved["profile_id"], l.ids["Personal ChatGPT"], "{moved}");
    assert_eq!(moved["harness"], "codex-app", "{moved}");
    let n = l.until("the switch notice", || l.notices().into_iter().find(|m| m["card"]["notice"]["kind"] == "switched"));
    assert_eq!(n["card"]["notice"]["title"], "Overseer moved its chat to Personal · Personal ChatGPT", "{n}");
    assert_eq!(n["card"]["notice"]["data"]["to"]["harness"], "codex-app");
    let starts = l.starts_on("personal-chatgpt");
    assert_eq!(starts.len(), 1, "the failed turn went once to the new account: {starts:?}");
    assert!(l.d.call("run.turns", json!({"run_id": next})).as_array().unwrap()[0]["prompt"].as_str().unwrap().contains(words));
    nothing_raw(&l);
}

/// The chat left Personal Claude (`leave`: its mode then) and moved to Work Claude; then Personal
/// Claude is in mode `now` and Work Claude in `work`. Only the two Claude accounts are on.
fn chat_left_personal_then_work_fails(leave: &str, now: &str, work: &str) -> (Lab, String) {
    let l = lab(true);
    let first = l.first_reply();
    for id in [l.ids["Personal ChatGPT"].clone(), l.ids["Work ChatGPT"].clone()] { l.d.call("account.set_enabled", json!({"id": id, "enabled": false})); }
    l.mode("Personal Claude", leave);
    l.d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl"}));
    let on_work = l.until("the chat moved to Work Claude", || {
        let s = l.session();
        let id = s["run_id"].as_str()?.to_string();
        (id != first && s["run_status"] == "completed" && s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").count() >= 2).then_some(id)
    });
    assert_eq!(l.hidden(&on_work)["profile_id"], l.ids["Work Claude"]);
    l.mode("Personal Claude", now);
    l.mode("Work Claude", work);
    l.d.call("overseer.send", json!({"text": "Are you there?", "surface": "ctl"}));
    (l, on_work)
}

/// Production: Personal Claude was left signed out once, and every later turn of the chat called
/// it signed out with a "Sign in" button though its sign-in was back.
#[test]
fn an_account_left_signed_out_takes_the_chat_again_once_signed_in() {
    let (l, on_work) = chat_left_personal_then_work_fails("oauth-expired", "ok", "signed-out");
    let back = l.until("the chat moved back to Personal Claude", || {
        let s = l.session();
        if let Some(n) = l.notices().into_iter().find(|m| m["card"]["kind"] == "cannot_answer") {
            panic!("no account was available: {}", n["card"]["notice"]["title"]);
        }
        let id = s["run_id"].as_str()?.to_string();
        (id != on_work && s["run_status"] == "completed").then_some(id)
    });
    assert_eq!(l.hidden(&back)["profile_id"], l.ids["Personal Claude"]);
    nothing_raw(&l);
}

#[test]
fn an_account_left_signed_out_and_still_signed_out_is_named_with_its_sign_in() {
    let (l, on_work) = chat_left_personal_then_work_fails("oauth-expired", "signed-out", "signed-out");
    let n = l.until("the no-account notice", || l.notices().into_iter().find(|m| m["card"]["kind"] == "cannot_answer"));
    let notice = &n["card"]["notice"];
    let title = notice["title"].as_str().unwrap();
    assert!(title.contains("Claude account Personal Claude is signed out"), "{title}");
    let personal = notice["data"]["accounts"].as_array().unwrap().iter().find(|a| a["account"] == "Personal Claude").cloned();
    assert_eq!(personal.map(|a| a["why"].clone()), Some(json!("signed_out")), "{n}");
    let signs_in: Vec<Value> = notice["actions"].as_array().unwrap().iter().map(|a| a["message"]["profileId"].clone()).collect();
    assert!(signs_in.contains(&json!(l.ids["Personal Claude"])), "{n}");
    assert_eq!(l.session()["run_id"], on_work.as_str(), "nothing to move to: the chat stays");
    nothing_raw(&l);
}

#[test]
fn a_limit_stays_visible_when_only_another_claude_account_is_available() {
    let l = lab(true);
    let first = l.first_reply();
    for name in ["Personal ChatGPT", "Work ChatGPT"] {
        l.d.call("account.set_enabled", json!({"id": l.ids[name], "enabled": false}));
    }
    l.mode("Personal Claude", "limit");
    l.d.call("overseer.send", json!({"text": "Summarise the agents", "surface": "ctl"}));
    let notice = l.until("limit notice", || l.notices().into_iter().find(|m| m["card"]["kind"] == "cannot_answer"));
    assert_eq!(notice["card"]["notice"]["data"]["why"], "out_of_usage");
    assert_eq!(l.session()["run_id"], first);
    assert!(l.starts_on("work-claude").is_empty());
    nothing_raw(&l);
}

/// What the new account's harness was given for the moved chat's first turn (the start log: the
/// whole text it received and the Overseer tools its thread was given).
fn moved_start(l: &Lab, recording: &str) -> (String, Vec<String>) {
    let starts = l.starts_on(recording);
    assert_eq!(starts.len(), 1, "the moved turn started once on {recording}: {starts:?}");
    let text = starts[0]["text"].as_str().unwrap().to_string();
    let tools = starts[0]["flags"]["tools"].as_array().unwrap().iter().map(|t| t.as_str().unwrap().to_string()).collect();
    (text, tools)
}

/// The moved chat's first turn is an ordinary Overseer turn (production build bc7664eb7: the move sent the agent hand-off prompt instead, with the state from the chat's
/// first turn and without the owner's question, and the new account answered something else).
fn assert_overseer_turn(text: &str, tools: &[String], words: &str, agent_title: &str) {
    assert!(text.contains(words), "the owner's words, verbatim: {text}");
    assert!(text.contains("You are Overseer, the orchestrator"), "Overseer's instructions: {text}");
    assert!(text.contains("Agents (JSON):") && text.contains(agent_title), "the state as it is now (an agent started after the chat's first turn): {text}");
    assert!(!text.contains("You are continuing a task another agent started"), "not the agent hand-off prompt: {text}");
    assert!(!text.contains("The user's last message"), "not the agent hand-off prompt: {text}");
    // Nothing is said to the model about the move: only the owner sees it (the Continuity card).
    for said in ["signed out", "moved", "previous account", "Continuity"] {
        assert!(!text.contains(said), "the model is told nothing about the move ({said:?}): {text}");
    }
    for tool in ["roster", "agent", "sessions", "open_session", "find_repos", "add_repo", "propose"] {
        assert!(tools.iter().any(|t| t == tool), "Overseer's {tool} tool is offered: {tools:?}");
    }
}

/// An agent started after the chat's first turn: in the state Overseer gets now, never in the
/// state captured when the chat began.
/// The moved chat's turn is the turn a typed message gets as the first of a session (the same
/// send function, `send_owner_words`): the chat's own first turn has the same instructions ahead
/// of the state, and the owner's exact words end it.
fn assert_sent_like_a_typed_message(l: &Lab, first: &str, next: &str, words: &str) {
    let prompt = |run: &str| l.d.call("run.turns", json!({"run_id": run})).as_array().unwrap()[0]["prompt"].as_str().unwrap().to_string();
    let (typed, moved) = (prompt(first), prompt(next));
    let head = |p: &str| p[p.find("<overseer-state>").unwrap()..p.find("Repositories (JSON):").unwrap()].to_string();
    assert_eq!(head(&moved), head(&typed), "the same instructions a session's first typed message gets");
    assert!(moved.ends_with(&format!("</overseer-state>\n\n{words}")), "the owner's exact words, as a typed message ends: {moved}");
    assert!(typed.ends_with("</overseer-state>\n\nReply OK"), "{typed}");
}

fn later_agent(l: &Lab) -> String {
    let repo = repo(&l._r.path().join("repo"));
    let title = "/bin/echo state-after-the-first-turn";
    let created = l.d.generic(&repo, "current", "/bin/echo", &["state-after-the-first-turn"]);
    l.d.wait_done(created["run"]["id"].as_str().unwrap(), 30);
    title.to_string()
}

#[test]
fn a_moved_chat_sends_the_owners_question_as_an_ordinary_overseer_turn() {
    let l = lab(true);
    let first = l.first_reply();
    let title = later_agent(&l);
    l.d.call("account.set_enabled", json!({"id": l.ids["Work Claude"], "enabled": false}));
    l.d.call("account.set_enabled", json!({"id": l.ids["Work ChatGPT"], "enabled": false}));
    l.mode("Personal Claude", "oauth-expired");
    let words = "Can you bring up my past agent session on PR 4821 from the parser repository?";
    l.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
    let next = l.until("Overseer answered on the ChatGPT account", || {
        let s = l.session();
        let id = s["run_id"].as_str()?.to_string();
        (id != first && s["run_status"] == "completed").then_some(id)
    });
    assert_eq!(l.hidden(&next)["harness"], "codex-app");
    let (text, tools) = moved_start(&l, "personal-chatgpt");
    assert_overseer_turn(&text, &tools, words, &title);
    assert_sent_like_a_typed_message(&l, &first, &next, words);
    nothing_raw(&l);
}

#[test]
fn a_moved_chat_with_a_text_mod_gets_the_owners_words_and_the_mod_text_once_as_developer_instructions() {
    let l = lab(true);
    let preview = l.d.call("mods.preview", json!({"source": "bundled:clear-prose", "operation": "install"}));
    let version = l.d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true}))["version"].clone();
    let revision = l.d.call("mods.list", json!({}))["revision"].clone();
    l.d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": version["id"], "version": version["version"],
        "fingerprint": version["fingerprint"], "scope": {"kind": "overseer"}, "enabled": true}}));
    let first = l.first_reply();
    let title = later_agent(&l);
    l.d.call("account.set_enabled", json!({"id": l.ids["Work Claude"], "enabled": false}));
    l.d.call("account.set_enabled", json!({"id": l.ids["Work ChatGPT"], "enabled": false}));
    l.mode("Personal Claude", "oauth-expired");
    let words = "Which agent touched the parser last week?";
    l.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
    let next = l.until("Overseer answered on the ChatGPT account", || {
        let s = l.session();
        let id = s["run_id"].as_str()?.to_string();
        (id != first && s["run_status"] == "completed").then_some(id)
    });
    assert_eq!(l.hidden(&next)["harness"], "codex-app");
    let (text, tools) = moved_start(&l, "personal-chatgpt");
    assert_overseer_turn(&text, &tools, words, &title);
    assert_sent_like_a_typed_message(&l, &first, &next, words);
    // The mod's own text (fixtures/mods/catalog/clear-prose/style.md), applied once the normal way.
    let style = std::fs::read_to_string(repo_root().join("fixtures/mods/catalog/clear-prose/style.md")).unwrap();
    let marker = style.lines().find(|l| l.contains("FIXTURE-CLEAR-PROSE")).unwrap();
    // Codex takes it as the thread's developer instructions, never in the message.
    assert!(!text.contains(marker) && !text.contains("[Optional Overseer Mods"), "no Mods text in the message: {text}");
    let starts = l.starts_on("personal-chatgpt");
    let developer = starts[0]["flags"]["developer_instructions"].as_str().unwrap_or_default();
    assert_eq!(developer.matches(marker).count(), 1, "the mod text once: {developer}");
    assert_eq!(developer.matches("[Optional Overseer Mods: text guidance]").count(), 1, "the Mods preamble once: {developer}");
    nothing_raw(&l);
}

impl Lab {
    /// One more exchange on the chat's account: the owner's words, then Overseer's reply.
    fn talk(&self, words: &str) {
        let replies = |s: &Value| s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").count();
        let before = replies(&self.session());
        self.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
        self.until("Overseer's reply", || { let s = self.session(); (s["run_status"] == "completed" && replies(&s) > before).then_some(()) });
    }
    /// Moves the chat to Personal ChatGPT (the only other account on) with `words`, and returns
    /// the text its harness received and the run the chat now has.
    fn move_with(&self, first: &str, words: &str) -> (String, Vec<String>, String) {
        self.d.call("account.set_enabled", json!({"id": self.ids["Work Claude"], "enabled": false}));
        self.d.call("account.set_enabled", json!({"id": self.ids["Work ChatGPT"], "enabled": false}));
        self.mode("Personal Claude", "oauth-expired");
        self.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
        let next = self.until("Overseer answered on the ChatGPT account", || {
            let s = self.session();
            let id = s["run_id"].as_str()?.to_string();
            (id != first && s["run_status"] == "completed").then_some(id)
        });
        assert_eq!(self.hidden(&next)["harness"], "codex-app");
        let (text, tools) = moved_start(self, "personal-chatgpt");
        (text, tools, next)
    }
    /// The conversation as the owner sees it before `words`: the owner's messages and Overseer's
    /// replies, in order, without system lines or cards.
    fn conversation_before(&self, words: &str) -> Vec<Value> {
        let messages = self.session()["messages"].as_array().unwrap().clone();
        let at = messages.iter().position(|m| m["source"] == "owner" && m["text"] == words).unwrap();
        messages[..at].iter().filter(|m| (m["source"] == "owner" || m["source"] == "overseer") && m["card"].is_null())
            .map(|m| json!({"from": m["source"], "text": m["text"]})).collect()
    }
}

/// The history block in a turn's state: the plain note when the oldest part was left out, and the
/// messages as JSON, oldest first.
fn history_in(text: &str) -> (bool, Vec<Value>) {
    let head = "Conversation so far (JSON, oldest first):\n";
    let at = text.find(head).unwrap_or_else(|| panic!("the conversation so far is in the turn: {text}")) + head.len();
    let rest = &text[at..];
    let (omitted, rest) = match rest.strip_prefix("Earlier messages omitted.\n") { Some(r) => (true, r), None => (false, rest) };
    let line = rest.lines().next().unwrap();
    (omitted, serde_json::from_str::<Vec<Value>>(line).unwrap())
}

/// The owner's report (after PR #848): the new account answered without the chat so
/// far. Its first turn carries the earlier owner messages and Overseer replies, in order, then the
/// owner's new words; nothing about the move.
#[test]
fn a_moved_chat_carries_the_conversation_so_far() {
    let l = lab(true);
    let first = l.first_reply();
    let title = later_agent(&l);
    l.talk("Which agents are working on the parser?");
    let words = "And which of them is closest to done?";
    let (text, tools, _) = l.move_with(&first, words);
    let expected = l.conversation_before(words);
    assert_eq!(expected.len(), 4, "two exchanges before the move: {expected:?}");
    assert_eq!(expected[0], json!({"from": "owner", "text": "Reply OK"}));
    assert_eq!(expected[2], json!({"from": "owner", "text": "Which agents are working on the parser?"}));
    let (omitted, history) = history_in(&text);
    assert!(!omitted, "a short conversation is sent whole: {text}");
    assert_eq!(history, expected, "the earlier owner messages and Overseer replies, in order");
    assert_eq!(text.matches(words).count(), 1, "the new words once, after the history: {text}");
    assert!(text.find("Conversation so far").unwrap() < text.find(words).unwrap());
    assert!(text.ends_with(&format!("</overseer-state>\n\n{words}")), "{text}");
    // No move wording: the system line and the Continuity card are the owner's, not the model's.
    assert_overseer_turn(&text, &tools, words, &title);
    assert!(!text.contains("Overseer moved its chat"), "{text}");
    nothing_raw(&l);
}

/// A long conversation keeps the turn within its bound (32 KiB): the newest messages go whole, the
/// oldest are left out with a plain note.
#[test]
fn a_moved_long_conversation_keeps_its_newest_part_within_the_turns_bound() {
    let l = lab(true);
    let first = l.first_reply();
    for i in 0..4 {
        l.talk(&format!("Note {i}: {}", "the parser agent keeps rewriting the tokenizer tables. ".repeat(160)));
    }
    let words = "What did I tell you about the parser?";
    let (text, _, next) = l.move_with(&first, words);
    let expected = l.conversation_before(words);
    let (omitted, history) = history_in(&text);
    assert!(omitted, "the oldest part is left out with a note: {text}");
    assert!(!history.is_empty() && history.len() < expected.len(), "{} of {}", history.len(), expected.len());
    assert_eq!(history[..], expected[expected.len() - history.len()..], "the newest messages, whole and in order");
    assert!(!history.iter().any(|m| m["text"] == "Reply OK"), "the oldest are the ones left out");
    let prompt = l.d.call("run.turns", json!({"run_id": next})).as_array().unwrap()[0]["prompt"].as_str().unwrap().to_string();
    assert!(prompt.len() <= 32 * 1024, "the turn's bound: {} bytes", prompt.len());
    assert!(prompt.ends_with(&format!("</overseer-state>\n\n{words}")));
}

// ---------------------------------------------------------------- Overseer's tools on Codex
//
// Production build 02c13c45b: Overseer's chat ran on the owner's ChatGPT account (the
// Codex app server). Asked "can you bring up my past agent session on PR … from <repository>?", it
// never called its `sessions` tool: it answered that it could not find the session, with an empty
// overseer-actions block, and the chat then said "I couldn't do that: No actions". Its thread had
// been given the tools, but Codex showed them to the model as deferred (found only by searching),
// so the model answered as a harness without tools. The account's app server here is the replayed
// Personal ChatGPT (fixtures/fake-harness/recorded-account.js), which shows the model only the
// tools the pinned Codex shows it.

/// The chat on Personal ChatGPT (the Codex app server), every other account off.
fn codex_lab() -> Lab {
    let l = lab(false);
    for label in ["Personal Claude", "Work Claude", "Work ChatGPT"] {
        l.d.call("account.set_enabled", json!({"id": l.ids[label], "enabled": false}));
    }
    l.d.call("client.preferences.set", json!({"manual": {"account": l.ids["Personal ChatGPT"], "harness": "codex", "model": ""}}));
    l
}

const OVERSEER_TOOLS: [&str; 7] = ["roster", "agent", "sessions", "open_session", "find_repos", "add_repo", "propose"];

impl Lab {
    /// The owner's words, then Overseer's reply on its account.
    fn ask(&self, words: &str) -> String {
        let replies = |s: &Value| s["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").count();
        let before = replies(&self.session());
        self.d.call("overseer.send", json!({"text": words, "surface": "ctl"}));
        self.until("Overseer's reply", || { let s = self.session(); (s["run_status"] == "completed" && replies(&s) > before).then(|| s["run_id"].as_str().unwrap().to_string()) })
    }
    /// The model of the next turn calls one of Overseer's tools.
    fn model_calls(&self, label: &str, name: &str, arguments: Value) {
        std::fs::write(self.homes[label].join("tool-call.json"), json!({"name": name, "arguments": arguments}).to_string()).unwrap();
    }
    fn tool_calls(&self, label: &str) -> Vec<Value> {
        std::fs::read_to_string(self.homes[label].join("tool-calls.jsonl")).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|t| t.as_str().unwrap().to_string()).collect()
}

/// Overseer's tools were given to the thread and its model is shown them.
fn shown_the_tools(start: &Value) {
    let (given, shown) = (strings(&start["flags"]["tools"]), strings(&start["flags"]["listed"]));
    for tool in OVERSEER_TOOLS {
        assert!(given.iter().any(|t| t == tool), "the thread is given Overseer's {tool} tool: {start}");
        assert!(shown.iter().any(|t| t == tool), "the model is shown Overseer's {tool} tool: {start}");
    }
}

/// No line says a proposal failed when the reply proposed nothing (the chat drew "I couldn't do
/// that: No actions" from "(The proposal could not be made: no actions)").
fn no_failed_proposal_line(l: &Lab) {
    for m in l.session()["messages"].as_array().unwrap() {
        let text = m["text"].as_str().unwrap_or_default();
        assert!(!text.starts_with("(The proposal could not be") && !text.to_lowercase().contains("no actions"), "{m}");
    }
}

#[test]
fn adding_a_project_without_a_task_does_not_expand_cloud_chat_context() {
    let l = codex_lab();
    let root = tmp();
    let path = repo(&root.path().join("AddedOnly"));
    l.d.call("repo.add", json!({"path":path}));
    let run = l.ask("Reply OK");
    l.ask("And now?");
    let turns = l.d.call("run.turns", json!({"run_id":run}));
    assert_eq!(turns.as_array().unwrap().len(), 2);
    for turn in turns.as_array().unwrap() {
        let prompt = turn["prompt"].as_str().unwrap();
        assert!(prompt.contains("Repositories (JSON):\n[]\n"));
        assert!(!prompt.contains("AddedOnly"));
    }
}

#[test]
fn a_codex_chat_shows_its_model_overseers_tools_on_its_first_and_resumed_turns() {
    let l = codex_lab();
    let run = l.ask("Reply OK");
    assert_eq!(l.hidden(&run)["harness"], "codex-app");
    l.ask("And now?");
    let starts = l.starts_on("personal-chatgpt");
    assert_eq!(starts.len(), 2, "{starts:?}");
    assert_eq!(starts[0]["flags"]["method"], "thread/start", "{}", starts[0]);
    assert_eq!(starts[1]["flags"]["method"], "thread/resume", "the second turn resumes the same thread: {}", starts[1]);
    shown_the_tools(&starts[0]);
    shown_the_tools(&starts[1]);
    assert_eq!(l.session()["run_id"], run.as_str());
}

#[test]
fn asking_for_a_past_session_on_codex_calls_the_sessions_tool() {
    let l = codex_lab();
    l.ask("Reply OK");
    l.model_calls("Personal ChatGPT", "sessions", json!({"query": "4821"}));
    l.ask("Can you bring up my past agent session on PR 4821 from the parser repository?");
    let calls = l.tool_calls("Personal ChatGPT");
    assert_eq!(calls.len(), 1, "the model called Overseer's sessions tool: {calls:?}");
    assert_eq!(calls[0]["name"], "sessions");
    assert!(strings(&calls[0]["listed"]).iter().any(|t| t == "sessions"), "the thread's tool server lists it: {}", calls[0]);
    assert_eq!(calls[0]["result"]["isError"], false, "the daemon answered the call: {}", calls[0]);
    assert!(calls[0]["result"]["content"][0]["text"].is_string(), "{}", calls[0]);
    no_failed_proposal_line(&l);
}

/// The production run: Overseer's Codex thread was started by an older Overseer that recorded no
/// tools for it. The next owner message starts a new session with the tools, and the chat so far.
#[test]
fn a_codex_chat_whose_thread_has_no_recorded_tools_starts_a_fresh_session_with_them_and_the_history() {
    let l = codex_lab();
    let run = l.ask("Reply OK");
    l.ask("Which agents are working on the parser?");
    // What an older Overseer kept for the run: its launch without the tools its thread was given.
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    let raw: String = db.query_row("SELECT launch FROM runs WHERE id=?1", [&run], |r| r.get(0)).unwrap();
    let mut launch: Value = serde_json::from_str(&raw).unwrap();
    if let Some(generic) = launch["generic"].as_object_mut() { generic.remove("overseer_tools"); }
    db.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run, launch.to_string()]).unwrap();
    drop(db);
    let old_thread = l.hidden(&run)["native_id"].as_str().unwrap().to_string();
    l.model_calls("Personal ChatGPT", "sessions", json!({"query": "4821"}));
    let words = "Can you bring up my past agent session on PR 4821 from the parser repository?";
    assert_eq!(l.ask(words), run, "the same chat run");
    let starts = l.starts_on("personal-chatgpt");
    let last = starts.last().unwrap();
    assert_eq!(last["flags"]["method"], "thread/start", "a new session, not the toolless thread: {last}");
    shown_the_tools(last);
    let new_thread = l.hidden(&run)["native_id"].as_str().unwrap().to_string();
    assert_ne!(new_thread, old_thread, "the chat continues on the new thread");
    let text = last["text"].as_str().unwrap();
    assert!(text.contains("You are Overseer, the orchestrator"), "Overseer's instructions, as a session's first turn has them: {text}");
    let (_, history) = history_in(text);
    assert_eq!(history, l.conversation_before(words), "the chat so far");
    assert!(text.ends_with(&format!("</overseer-state>\n\n{words}")), "{text}");
    let calls = l.tool_calls("Personal ChatGPT");
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert_eq!(calls[0]["name"], "sessions");
    assert_eq!(calls[0]["thread"], new_thread.as_str());
    // The turn after it resumes the new thread: its tools are recorded now.
    l.ask("Thanks");
    let starts = l.starts_on("personal-chatgpt");
    assert_eq!(starts.last().unwrap()["flags"]["method"], "thread/resume");
    assert_eq!(l.hidden(&run)["native_id"], new_thread.as_str());
    no_failed_proposal_line(&l);
}

/// A reply that ends with an empty overseer-actions block proposed nothing: the chat shows the
/// reply's words and nothing else. The reply is the one Codex gave in production.
#[test]
fn a_reply_with_an_empty_actions_block_shows_no_failure_line() {
    let l = codex_lab();
    l.ask("Reply OK");
    // A tool the model is not shown: it answers in text, with the recorded empty block.
    l.model_calls("Personal ChatGPT", "not_an_overseer_tool", json!({}));
    l.ask("Can you bring up my past agent session on PR 4821 from the parser repository?");
    let replies: Vec<String> = l.session()["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "overseer").map(|m| m["text"].as_str().unwrap().to_string()).collect();
    let last = replies.last().unwrap();
    assert!(last.starts_with("I cannot identify the parser PR 4821 session"), "{replies:?}");
    assert!(!last.contains("overseer-actions"), "the block is not shown: {last}");
    assert!(l.tool_calls("Personal ChatGPT").is_empty());
    no_failed_proposal_line(&l);
}

/// Every tool Overseer's chat has now, as the daemon gives it to the chat's tool server.
fn current_overseer_tools(l: &Lab, run: &str) -> Vec<String> {
    let token = l.d.call("overseer.token", json!({"run_id": run, "role": "overseer"}))["token"].as_str().unwrap().to_string();
    l.d.call("overseer.tools", json!({"token": token}))["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
}

/// What one start of a harness gave its model, from the replayed account's start log: Claude
/// Code's allowed tools (each `mcp__overseer__<name>`), or the Overseer tools the Codex model is
/// shown (`listed`, see recorded-account.js).
fn shown_at(start: &Value) -> Vec<String> {
    if start["harness"] == "claude" {
        strings(&start["flags"]["tools"]).iter().filter_map(|t| t.strip_prefix("mcp__overseer__").map(str::to_string)).collect()
    } else {
        strings(&start["flags"]["listed"])
    }
}

/// The owner's rule: Overseer's sessions always have Overseer's tools. Every way the
/// chat starts a turn, on each harness it runs on here (Claude Code and the Codex app server): its
/// first turn, a resumed turn, a check-in Overseer starts by itself, the first turn on another
/// account after Continuity moves the chat, a resumed turn there, and a new session for a thread
/// with no record of its tools. Each start shows the model every tool the chat has.
#[test]
fn every_way_the_chat_starts_a_turn_shows_the_model_every_overseer_tool() {
    let l = lab(true);
    let starts_on = |label: &str| l.starts_on(label);
    let mut checked: Vec<(&str, Value)> = Vec::new();
    let claude = l.first_reply();
    checked.push(("claude: first turn", starts_on("personal-claude").last().unwrap().clone()));
    l.talk("Which agents are working on the parser?");
    checked.push(("claude: resumed turn", starts_on("personal-claude").last().unwrap().clone()));
    // A check-in: Overseer's own turn after an agent's turn ends (every turn).
    let before = starts_on("personal-claude").len();
    l.d.call("agent.cadence", json!({"cadence": "every:1", "by": "owner"}));
    later_agent(&l);
    l.until("Overseer's check-in turn", || (starts_on("personal-claude").len() > before && l.session()["run_status"] == "completed").then_some(()));
    l.d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let check_in = starts_on("personal-claude").last().unwrap().clone();
    assert!(!check_in["text"].as_str().unwrap().contains("Which agents are working"), "a turn Overseer started: {check_in}");
    checked.push(("claude: check-in", check_in));
    // Continuity moves the chat to the Codex app server.
    let (_, _, moved) = l.move_with(&claude, "And which of them is closest to done?");
    let first_codex = starts_on("personal-chatgpt").last().unwrap().clone();
    assert_eq!(first_codex["flags"]["method"], "thread/start");
    checked.push(("codex: first turn after a move", first_codex));
    l.talk("Thanks, and the tokenizer?");
    let resumed = starts_on("personal-chatgpt").last().unwrap().clone();
    assert_eq!(resumed["flags"]["method"], "thread/resume");
    checked.push(("codex: resumed turn", resumed));
    // A thread with no record of its tools (an older Overseer's): a new session.
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    let raw: String = db.query_row("SELECT launch FROM runs WHERE id=?1", [&moved], |r| r.get(0)).unwrap();
    let mut launch: Value = serde_json::from_str(&raw).unwrap();
    launch["generic"].as_object_mut().unwrap().remove("overseer_tools");
    db.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![moved, launch.to_string()]).unwrap();
    drop(db);
    l.talk("One more question");
    let fresh = starts_on("personal-chatgpt").last().unwrap().clone();
    assert_eq!(fresh["flags"]["method"], "thread/start");
    checked.push(("codex: new session for a thread without recorded tools", fresh));
    let all = current_overseer_tools(&l, &moved);
    assert!(all.len() >= OVERSEER_TOOLS.len(), "{all:?}");
    for (path, start) in &checked {
        let shown = shown_at(start);
        let missing: Vec<&String> = all.iter().filter(|t| !shown.contains(t)).collect();
        assert!(missing.is_empty(), "{path}: the model is not shown {missing:?}: {start}");
    }
    assert_eq!(checked.len(), 6);
}

/// The model list a Codex account reports (`model/list`), recorded for `label` as the daemon keeps
/// it (auto_route::parse_codex_catalog): the pinned Codex 0.177.4's own list
/// (fixtures/codex-models), whose default model gpt-6.3-astra offers low to persistent and defaults to low.
fn record_codex_models(l: &Lab, label: &str) {
    let pinned: Value = serde_json::from_str(include_str!("../../fixtures/codex-models/model-list-0.177.4.json")).unwrap();
    let models: Vec<Value> = pinned["data"].as_array().unwrap().iter().filter(|m| m["hidden"] != true).map(|m| json!({
        "model": m["model"], "efforts": m["supportedReasoningEfforts"].as_array().unwrap().iter().map(|e| e["reasoningEffort"].clone()).collect::<Vec<_>>(),
        "default_effort": m["defaultReasoningEffort"], "is_default": m["isDefault"] == true, "modalities": m["inputModalities"],
    })).collect();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let catalog = json!({"observed_ms": now, "expires_ms": now + 3_600_000, "models": models});
    let db = rusqlite::Connection::open(l.d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("INSERT INTO auto_model_catalogs(profile_id,observed_ms,catalog) VALUES(?1,?2,?3)", rusqlite::params![l.ids[label], now, catalog.to_string()]).unwrap();
}

/// The effort one start of a harness was given, from the replayed account's start log: Claude
/// Code's `--effort`, or the Codex app server's `turn/start` `effort` (null when none was named).
fn effort_at(l: &Lab, recording: &str) -> Value {
    l.starts_on(recording).last().unwrap()["flags"]["effort"].clone()
}

/// The owner's report.
/// The effort chosen for Overseer's chat is kept per harness and model and goes with its next turn:
/// Claude Code's `--effort` on its first and later turns, nothing named for Claude's default, and,
/// after Continuity moves the chat to the Codex app server, the effort chosen for Codex there. An
/// effort the model's own list does not offer is its default, which the app server is told by name
/// (a turn's effort holds for later turns there).
#[test]
fn overseers_next_turn_runs_with_the_effort_chosen_for_its_harness_and_model() {
    let l = lab(true);
    record_codex_models(&l, "Personal ChatGPT");
    let choose = |efforts: Value| { l.d.call("client.preferences.set", json!({"manual": {"account": l.ids["Personal Claude"], "harness": "claude", "model": "", "efforts": efforts}})); };
    choose(json!({"claude/": "high", "codex/": "xhigh"}));
    assert_eq!(l.d.call("state", json!({}))["client_preferences"]["manual"]["efforts"], json!({"claude/": "high", "codex/": "xhigh"}));
    let claude = l.first_reply();
    assert_eq!(effort_at(&l, "personal-claude"), "high", "Claude's first turn");
    choose(json!({"claude/": "max", "codex/": "xhigh"}));
    l.talk("Which agents are working on the parser?");
    assert_eq!(effort_at(&l, "personal-claude"), "max", "a later Claude turn takes the new choice");
    assert_eq!(l.session()["run_id"], claude.as_str(), "an effort change keeps the conversation");
    choose(json!({"codex/": "xhigh"}));
    l.talk("And the tokenizer?");
    assert_eq!(effort_at(&l, "personal-claude"), Value::Null, "Default: Claude Code is given no effort");
    l.move_with(&claude, "And which of them is closest to done?");
    l.talk("Thanks, and the lexer?");
    assert_eq!(effort_at(&l, "personal-chatgpt"), "xhigh", "after the move, the effort chosen for Codex");
    choose(json!({"codex/": "ultra"}));
    l.talk("One more question");
    assert_eq!(effort_at(&l, "personal-chatgpt"), "ultra");
    choose(json!({"codex/": "minimal"}));
    l.talk("And another");
    assert_eq!(effort_at(&l, "personal-chatgpt"), "low", "an effort gpt-6.3-astra does not offer: its own default, by name");
}

/// Overseer chosen directly on a Codex account: its first turn on the app server already has the
/// effort chosen for Codex, and a model named in the choice is matched with its own efforts.
#[test]
fn overseers_first_codex_turn_runs_with_the_chosen_effort() {
    let l = lab(false);
    record_codex_models(&l, "Personal ChatGPT");
    l.d.call("client.preferences.set", json!({"manual": {"account": l.ids["Personal ChatGPT"], "harness": "codex", "model": "", "efforts": {"codex/": "high", "claude/": "max"}}}));
    l.talk("Reply OK");
    let first = l.starts_on("personal-chatgpt").last().unwrap().clone();
    assert_eq!(first["flags"]["method"], "thread/start", "{first}");
    assert_eq!(first["flags"]["effort"], "high", "{first}");
    assert!(l.starts_on("personal-claude").is_empty());
    // A model change on the same Codex account keeps the conversation.
    let session = l.session();
    l.d.call(
        "client.preferences.set",
        json!({"manual": {
            "account": l.ids["Personal ChatGPT"], "harness": "codex", "model": "gpt-5.6-luna",
            "efforts": {"codex/": "high", "codex/gpt-5.6-luna": "low"}
        }}),
    );
    assert_eq!(l.session()["id"], session["id"]);
    l.talk("What about the parser?");
    assert_eq!(l.session()["run_id"], session["run_id"]);
    assert_eq!(effort_at(&l, "personal-chatgpt"), "low");
    // Refused: an effort for a harness the chat does not run, or not an effort name at all.
    for bad in [json!({"gemini/": "high"}), json!({"codex/": "High Effort"}), json!({"codex/": 3})] {
        assert!(l.d.try_call("client.preferences.set", json!({"manual": {"account": l.ids["Personal ChatGPT"], "harness": "codex", "model": "", "efforts": bad}})).is_err(), "{bad}");
    }
}
