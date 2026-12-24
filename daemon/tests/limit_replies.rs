//! What Overseer does with each pinned harness's exact usage-limit reply (Codex 0.177.4, the same
//! words and fields as 0.165.0-alpha.1.2
//! `exec --json`, Claude Code 2.1.311 stream-json), played by fixtures/fake-harness/recorded-account.js
//! from fixtures/recorded-accounts/*/limit.jsonl (the README there cites the source of each line).
//! No model, login or network: zero paid turns.
//!
//! Three accounts of one agent: Work A and Work B in Work, Personal P in Personal. A's turn ends on
//! its usage limit, and:
//! (a) Continuity on: the task stays on A until the owner selects B on the same thread;
//! (b) P turned off: B is still available but it never starts automatically;
//! (c) B and P off: no account of its agent is on, so it waits on A with the
//!     usage limit shown (the limit card's error event), and nothing else starts; the limit log says
//!     Codex waits, and for Claude Code has the limit with no decision, its card being the owner's;
//! (d) Continuity off: it waits on A with the limit shown, nothing else starts.
//! The daemon also keeps the reply it classified, scrubbed, under its data folder (limit_capture.rs).
//! Every wait is on explicit state (run status and account, the harness's own start log).

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use world::*;

struct Lab {
    _w: World,
    d: Daemon,
    _r: tempfile::TempDir,
    repo: PathBuf,
    /// (account id, its harness folder) for A, B, P.
    accounts: Vec<(String, PathBuf)>,
    starts: PathBuf,
    harness: &'static str,
}

const A: usize = 0;
const B: usize = 1;
const P: usize = 2;
/// Another agent's account (the other harness), in Personal.
const O: usize = 3;

fn lab(harness: &'static str) -> Lab {
    let w = World::new();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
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
    ]);
    d.call("auto.mode.set", json!({"enabled": false}));
    let work = d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    let (provider, folder, work_rec, personal_rec) = if harness == "claude" { ("anthropic", "claude", "work-claude", "personal-claude") } else { ("openai", "codex", "work-chatgpt", "personal-chatgpt") };
    let mut accounts = Vec::new();
    for (name, group, recording) in [("Work A", work.as_str(), work_rec), ("Work B", work.as_str(), work_rec), ("Personal P", "personal", personal_rec)] {
        let created = d.call("account.create", json!({"provider": provider, "name": name, "group_id": group}));
        let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(folder);
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("recorded-account.json"), json!({"recording": recording}).to_string()).unwrap();
        accounts.push((created["account"]["id"].as_str().unwrap().to_string(), home));
    }
    // Another agent's account, in Personal: outside the task's group (Work), so Overseer never moves
    // the task there by itself (AC-322); the owner may, from the limit card, and the thread stays.
    let (other_provider, other_folder, other_rec) = if harness == "claude" { ("openai", "codex", "personal-chatgpt") } else { ("anthropic", "claude", "personal-claude") };
    let created = d.call("account.create", json!({"provider": other_provider, "name": "Other O", "group_id": "personal"}));
    let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(other_folder);
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join("recorded-account.json"), json!({"recording": other_rec}).to_string()).unwrap();
    accounts.push((created["account"]["id"].as_str().unwrap().to_string(), home));
    // The Mac's own logins are off, so only these accounts can run anything.
    for id in ["system-claude", "system-codex"] { d.call("account.set_enabled", json!({"id": id, "enabled": false})); }
    Lab { _w: w, d, _r: r, repo, accounts, starts, harness }
}

impl Lab {
    fn id(&self, i: usize) -> &str { &self.accounts[i].0 }
    fn mode(&self, i: usize, mode: &str) { std::fs::write(self.accounts[i].1.join("mode"), mode).unwrap(); }
    /// The harness's own start log: one line per session process it started.
    fn starts(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.starts).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }
    fn wait<T>(&self, what: &str, mut f: impl FnMut() -> Option<T>) -> T {
        let end = Instant::now() + Duration::from_secs(40);
        loop {
            if let Some(v) = f() { return v; }
            assert!(Instant::now() < end, "{}: timed out waiting for {what}; accounts {:?}; runs {:?}; events {:?}", self.harness, self.accounts.iter().map(|a| a.0.clone()).collect::<Vec<_>>(),
                self.d.runs().iter().map(|r| (r["id"].clone(), r["task_id"].clone(), r["status"].clone(), r["profile_id"].clone(), r["exit_reason"].clone())).collect::<Vec<_>>(),
                self.d.runs().iter().flat_map(|r| self.d.events(r["id"].as_str().unwrap())).filter(|e| !["output"].contains(&e["kind"].as_str().unwrap_or(""))).map(|e| format!("{} {}", e["kind"], e["payload"].to_string().chars().take(160).collect::<String>())).collect::<Vec<_>>());
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    /// A task on Work A whose first turn completed; then A answers with its usage limit.
    fn started(&self, title: &str) -> (String, Value) { self.started_then(title, "limit") }
    /// The same, with A answering in `mode` (its usage limit, or its signed-out answer) after it.
    fn started_then(&self, title: &str, mode: &str) -> (String, Value) {
        for i in [A, B, P, O] { self.mode(i, "ok"); self.d.call("account.set_enabled", json!({"id": self.id(i), "enabled": true})); }
        let got = self.d.call("task.create", json!({"repo": self.repo, "harness": self.harness, "profile_id": self.id(A), "prompt": "say OK", "title": title}));
        let run = got["run"]["id"].as_str().unwrap().to_string();
        let done = self.d.wait_done(&run, 40);
        assert_eq!(done["status"], "completed", "{}: the first turn: {done}", self.harness);
        self.mode(A, mode);
        (run, got["task"]["id"].clone())
    }
    /// After a sign-out with no signed-in account of its agent that is on: the run ends on A with the typed
    /// sign-in need ("Agent needs you to sign in", AC-279), and nothing started anywhere else.
    fn needs_sign_in(&self, run: &str, task: &Value, before: usize) {
        let r = self.wait("the run to end needing a sign-in", || { let r = self.d.run(run); (r["status"] == "failed").then_some(r) });
        assert_eq!(r["profile_id"], self.id(A), "{}: it stays on A", self.harness);
        let ended = self.d.events(run).into_iter().rev().find(|e| e["kind"] == "status" && e["payload"]["status"] == "failed").unwrap();
        assert_eq!((&ended["payload"]["failure_class"], &ended["payload"]["need"]), (&json!("auth"), &json!("sign_in")), "{}: {ended}", self.harness);
        assert!(!self.d.events(run).iter().any(|e| e["kind"] == "account_switch"), "{}: no switch", self.harness);
        assert_eq!(self.task_runs(task).len(), 1);
        let started: Vec<Value> = self.starts().into_iter().skip(before).collect();
        assert!(!started.is_empty() && started.iter().all(|s| s["mode"] == "signed-out"), "{}: only A started: {started:?}", self.harness);
    }
    fn task_runs(&self, task: &Value) -> Vec<Value> { self.d.runs().into_iter().filter(|r| &r["task_id"] == task).collect() }
    /// The usage-limit error event Overseer recorded for the run (what the limit card shows).
    fn limit_event(&self, run: &str) -> Option<Value> {
        // With when it resets, read from the harness's own words or meter.
        self.d.events(run).into_iter().rev().find(|e| e["kind"] == "error" && ["quota", "rate_limit"].contains(&e["payload"]["class"].as_str().unwrap_or("")) && e["payload"]["resets_at_ms"].as_i64().is_some_and(|at| at > 1_700_000_000_000))
    }
    /// After an owner choice or a sign-out the task may move accounts in the same thread.
    fn moved_to(&self, run: &str, task: &Value, before: usize) -> usize {
        let to = self.wait("the next turn on another account", || {
            let r = self.d.run(run);
            (r["profile_id"] != self.id(A) && r["status"] == "completed").then(|| r["profile_id"].as_str().unwrap().to_string())
        });
        assert_eq!(self.task_runs(task).len(), 1, "{}: one run, one thread", self.harness);
        let started: Vec<Value> = self.starts().into_iter().skip(before).collect();
        assert!(started.iter().all(|s| s["harness"] == if self.harness == "claude" { "claude" } else { "codex" }), "{}: another agent started: {started:?}", self.harness);
        [A, B, P, O].into_iter().find(|i| self.id(*i) == to).unwrap()
    }
    fn check_wait_on_a(&self, run: &str, task: &Value, before: usize) {
        let r = self.wait("the run to wait on its usage limit", || {
            let r = self.d.run(run);
            ["waiting_for_connection", "failed"].contains(&r["status"].as_str().unwrap_or("")).then_some(r)
        });
        assert_eq!(r["profile_id"], self.id(A), "{}: it stays on A", self.harness);
        assert!(self.limit_event(run).is_some(), "{}: the limit is shown: {:?}", self.harness, self.d.events(run).iter().filter(|e| e["kind"] == "error").collect::<Vec<_>>());
        assert_eq!(self.task_runs(task).len(), 1);
        // Only A answers with its limit (its `mode` file), so every start since the follow-up is
        // A's (Continuity's own retries on A included), none on B or P.
        let started: Vec<Value> = self.starts().into_iter().skip(before).collect();
        assert!(!started.is_empty() && started.iter().all(|s| s["mode"] == "limit"), "{}: only A started: {started:?}", self.harness);
        assert!(!self.d.events(run).iter().any(|e| e["kind"] == "account_switch"));
    }
    fn waits_on_a(&self, run: &str, task: &Value, before: usize) {
        self.check_wait_on_a(run, task, before);
        for x in self.task_runs(task) { let _ = self.d.try_call("run.interrupt", json!({"run_id": x["id"]})); }
        self.wait("the waiting run to stop", || (!["waiting_for_connection", "running", "starting", "queued"].contains(&self.d.run(run)["status"].as_str().unwrap_or(""))).then_some(()));
    }
}

fn limit_cases(harness: &'static str) {
    let l = lab(harness);

    // (a) Continuity does not rotate. The owner can still choose B for this thread.
    l.d.call("settings.set", json!({"values": {"enabled": true}}));
    let (run, task) = l.started("any account");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.check_wait_on_a(&run, &task, before);
    l.d.call("run.limit_action", json!({"run_id":run, "action":"continue", "by":"owner", "profile":l.id(B)}));
    let to = l.moved_to(&run, &task, before);
    assert_eq!(to, B);
    // The reply it classified is kept, scrubbed (limit_capture.rs).
    let kept = l.d.home.path().join("limit-replies");
    let files: Vec<PathBuf> = std::fs::read_dir(&kept).map(|r| r.filter_map(|e| e.ok().map(|e| e.path())).collect()).unwrap_or_default();
    assert_eq!(files.len(), 1, "{harness}: one kept reply in {}", kept.display());
    let text = std::fs::read_to_string(&files[0]).unwrap();
    assert!(text.contains("{{SESSION}}") && (text.contains("hit your usage limit") || text.contains("You've hit your weekly limit")), "{harness}: {text}");
    // The limit log (limit_capture.rs): the limit on A, the owner's move to another account of the
    // same agent and how that next turn went, joined by the limit's id; never the reply's words.
    let log_text = std::fs::read_to_string(l.d.home.path().join("limit-log.jsonl")).unwrap();
    let log: Vec<Value> = log_text.lines().map(|x| serde_json::from_str(x).unwrap())
        .filter(|x: &Value| x["decision"] != "waiting").collect();
    assert_eq!(log.iter().map(|x| x["kind"].as_str().unwrap()).collect::<Vec<_>>(), ["limit", "decision", "outcome"], "{harness}: {log:?}");
    assert!(log.iter().all(|x| x["id"] == log[0]["id"]), "{harness}: {log:?}");
    // The run's own harness: a Codex agent runs on its account's app server (codex-app).
    assert_eq!((&log[0]["run"], &log[0]["harness"], &log[0]["profile"]), (&json!(run), &l.d.run(&run)["harness"], &json!(l.id(A))), "{harness}: {log:?}");
    assert!(log[0]["account"].as_str().unwrap().contains("Work A"), "{harness}: {log:?}");
    if harness == "claude" {
        assert!(log[0]["fields"].as_array().unwrap().iter().any(|f| f["type"] == "rate_limit_event"), "{harness}: {log:?}");
    }
    assert_eq!((&log[1]["decision"], &log[1]["next_run"], &log[1]["to"]["profile"]), (&json!("owner"), &json!(run), &json!(l.id(to))), "{harness}: {log:?}");
    assert_eq!(log[2]["ok"], true, "{harness}: {log:?}");
    assert!(log[2]["elapsed_ms"].as_i64().unwrap() > 0, "{harness}: {log:?}");
    assert!(!log_text.contains("hit your") && !log_text.contains("Reply OK"), "{harness}: {log_text}");
    let summary = l.d.call("limits.log", json!({}));
    assert_eq!(summary["limits"], 1, "{harness}: {summary}");
    assert!(summary["summary"][0].as_str().unwrap().contains("owner 1; next turn succeeded 1 of 1"), "{harness}: {summary}");

    // (b) Personal P off: Work B is never taken automatically.
    let (run, task) = l.started("p off");
    l.d.call("account.set_enabled", json!({"id": l.id(P), "enabled": false}));
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.waits_on_a(&run, &task, before);

    // (c) B and P off: no account of its agent is on, so it waits on A. Another agent's account
    // (O) is on but in Personal, another group, so Overseer never moves the task there by itself.
    let (run, task) = l.started("nothing available");
    for i in [B, P] { l.d.call("account.set_enabled", json!({"id": l.id(i), "enabled": false})); }
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let logged = |kind: &str| -> Vec<Value> {
        std::fs::read_to_string(l.d.home.path().join("limit-log.jsonl")).unwrap_or_default().lines()
            .filter_map(|x| serde_json::from_str(x).ok()).filter(|x: &Value| x["run"] == run.as_str() && x["kind"] == kind).collect()
    };
    if harness == "claude" {
        // Claude Code: with no account to move to the run keeps its limit card, the owner's to answer,
        // and Overseer decides nothing, so the log has the limit and no decision for it.
        l.waits_on_a(&run, &task, before);
        assert_eq!(logged("limit").len(), 1, "{harness}: {:?}", logged("limit"));
        assert!(logged("decision").is_empty(), "{harness}: {:?}", logged("decision"));
    } else {
        // The limit log says it waits, once.
        let waiting = l.wait("the limit log's wait", || { let lines = logged("decision"); (!lines.is_empty()).then_some(lines) });
        assert_eq!((&waiting[0]["decision"], &waiting[0]["final"]), (&json!("waiting"), &json!(false)), "{harness}: {waiting:?}");
        l.waits_on_a(&run, &task, before);
    }

    // (d) Continuity off: it waits on A, though B and P are available.
    l.d.call("settings.set", json!({"values": {"enabled": false}}));
    let (run, task) = l.started("continuity off");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.waits_on_a(&run, &task, before);
}

/// A sign-out in the middle of a task: Overseer sends the turn to the
/// next signed-in account that is on (the same
/// switch card, one thread, nothing asked); with none left the run ends with "Agent needs you to
/// sign in". The sign-out is each account's recorded answer, typed as its harness types it (Codex's
/// app server: `codexErrorInfo` with HTTP 401; Claude Code: `error: authentication_failed`).
fn signed_out_cases(harness: &'static str) {
    let l = lab(harness);
    l.d.call("settings.set", json!({"values": {"enabled": true}}));

    // (a) A is signed out: the turn goes to B or P, on the same run, with the switch card.
    let (run, task) = l.started_then("signed out, moves", "signed-out");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let to = l.moved_to(&run, &task, before);
    assert!(to == B || to == P, "{harness}: (a) moved to {to}");
    let switch = l.d.events(&run).into_iter().find(|e| e["kind"] == "account_switch").unwrap();
    assert_eq!((&switch["payload"]["reason"], &switch["payload"]["why"], &switch["payload"]["from"]["profile_id"], &switch["payload"]["same_run"]),
        (&json!("signed_out"), &json!("its account was signed out"), &json!(l.id(A)), &json!(true)), "{harness}: {switch}");
    assert!(switch["payload"]["line"].as_str().unwrap().starts_with("Continued on "), "{harness}: {switch}");

    // (b) No signed-in account is left: B and P are signed out too.
    let (run, task) = l.started_then("signed out, none left", "signed-out");
    l.mode(B, "signed-out");
    l.mode(P, "signed-out");
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.needs_sign_in(&run, &task, before);

    // (c) B and P off: they are signed in, but an account that is off is never taken.
    let (run, task) = l.started_then("signed out, the others off", "signed-out");
    for i in [B, P] { l.d.call("account.set_enabled", json!({"id": l.id(i), "enabled": false})); }
    let before = l.starts().len();
    l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    l.needs_sign_in(&run, &task, before);
}

#[test]
fn codex_sign_out_moves_to_the_next_signed_in_account() { signed_out_cases("codex") }

#[test]
fn claude_code_sign_out_moves_to_the_next_signed_in_account() { signed_out_cases("claude") }

#[test]
fn codex_exact_usage_limit_reply() { limit_cases("codex") }

#[test]
fn claude_code_exact_usage_limit_reply() { limit_cases("claude") }

/// The one limit card's choices with no other account on: the card's data says so and lists every
/// account with its own switch, never a per-task set, and waiting for the reset is the default;
/// then each of the owner's choices keeps the task's thread: an account turned on again, another
/// agent's account. A continue onto an account that is off is refused with its typed reason.
fn none_free_choices(harness: &'static str) {
    let l = lab(harness);
    l.d.call("settings.set", json!({"values": {"enabled": true}}));
    // What the card is drawn from: the parked wait's limit (Codex), or the trouble event (Claude Code).
    let card = |run: &str| -> Value {
        l.wait("the limit card's choices", || {
            let ui = l.d.call("continuity.ui", json!({}));
            let parked = ui["waiting"].as_array().and_then(|w| w.iter().find(|w| w["run_id"] == run).cloned()).map(|w| w["limit"].clone()).filter(|x| !x.is_null());
            let trouble = l.d.events(run).into_iter().rev().find(|e| e["kind"] == "trouble" && e["payload"]["kind"] == "limit").map(|e| e["payload"].clone());
            parked.or(trouble)
        })
    };
    let nothing_free = |title: &str| -> (String, Value) {
        let (run, task) = l.started(title);
        for i in [B, P, O] { l.d.call("account.set_enabled", json!({"id": l.id(i), "enabled": false})); }
        l.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
        l.wait("the run to wait on its usage limit", || ["waiting_for_connection", "failed"].contains(&l.d.run(&run)["status"].as_str().unwrap_or("")).then_some(()));
        (run, task)
    };
    // The owner's choice on the card, made while the run waits (not while a retry of A runs).
    let choose = |run: &str, params: Value| {
        let mut params = params; params["run_id"] = json!(run); params["by"] = json!("owner");
        l.wait("the run to wait (not run a retry) for the owner's choice", || {
            let st = l.d.run(run)["status"].as_str().unwrap_or("").to_string();
            if ["running", "starting", "queued"].contains(&st.as_str()) { return None; }
            match l.d.try_call("run.limit_action", params.clone()) {
                Ok(v) => Some(v),
                Err(e) if e.contains("still working") => None,
                Err(e) => panic!("{harness}: {params}: {e}"),
            }
        })
    };
    let same_thread_on = |run: &str, task: &Value, to: usize, what: &str| {
        let r = l.wait(what, || { let r = l.d.run(run); (r["profile_id"] == l.id(to) && r["status"] == "completed").then_some(r) });
        assert_eq!(l.task_runs(task).len(), 1, "{harness}: {what}: one run, one thread: {:?}", l.task_runs(task));
        let switch = l.d.events(run).into_iter().rev().find(|e| e["kind"] == "account_switch").expect("the switch card's event");
        assert_eq!(switch["payload"]["same_run"], true, "{harness}: {what}: {switch}");
        assert_eq!(switch["payload"]["to"]["profile_id"], l.id(to));
        r
    };

    // The card: no other account is on; P and O are listed as off, with nothing of a per-task set.
    let (run, task) = nothing_free("account turned on");
    let c = card(&run);
    let choices = &c["choices"];
    assert!(choices["next"].is_null(), "{harness}: no other account is on: {choices}");
    assert_eq!(choices["why"], "No other account can take this agent right now.", "{harness}: {choices}");
    let listed = |i: usize| choices["accounts"].as_array().unwrap().iter().find(|a| a["id"] == l.id(i)).cloned().unwrap_or(Value::Null);
    for i in [P, O] {
        assert_eq!((listed(i)["enabled"].as_bool(), listed(i)["signed_in"].as_bool()), (Some(false), Some(false)), "{harness}: off: {}", listed(i));
        assert!(listed(i).get("outside").is_none(), "{harness}: {}", listed(i));
    }
    assert_eq!(listed(A)["current"], true);
    let personal = choices["groups"].as_array().unwrap().iter().find(|g| g["id"] == "personal").cloned().unwrap();
    assert!(personal["enabled"] == true && personal.get("allowed").is_none(), "{harness}: a group has its switch only: {personal}");
    // Waiting for the reset is the default: Overseer retries then.
    // Claude Code with no other account to move to keeps its limit card, which retries at the
    // reset; Codex's limit waits in Continuity, which retries at the reset the meter gave.
    if harness == "claude" {
        let scheduled = l.d.events(&run).into_iter().rev().find(|e| e["kind"] == "limit_retry").map(|e| e["payload"].clone()).unwrap_or(Value::Null);
        assert!(scheduled["state"] == "scheduled" && scheduled["default"] == true && scheduled["at_ms"].as_i64().is_some_and(|at| at > now_ms()), "{harness}: a retry at the reset: {scheduled}");
    } else {
        assert!(c["retry_at_ms"].as_i64().is_some_and(|at| at > now_ms()), "{harness}: the wait retries at the reset: {c}");
    }
    // The owner turns P on (another group's account) and runs it there: the same run goes on, and
    // the task keeps no set of its own.
    l.mode(A, "ok");
    l.d.call("account.set_enabled", json!({"id": l.id(P), "enabled": true}));
    choose(&run, json!({"action": "continue", "profile": l.id(P)}));
    same_thread_on(&run, &task, P, "the turn on P");
    let shown = l.d.call("state", json!({}))["tasks"].as_array().unwrap().iter().find(|t| t["id"] == task).cloned().unwrap();
    assert!(shown.get("account_switch").is_none(), "{harness}: no per-task set: {shown}");
    // An account that is off takes no turn, whoever asks: the typed reason, and nothing starts.
    let before = l.starts().len();
    for by in ["owner", "overseer"] {
        let line = l.d.raw(format!("{}\n", json!({"id": 1, "method": "run.limit_action", "params": {"run_id": run, "action": "continue", "by": by, "profile": l.id(O)}})).as_bytes());
        let refused: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(refused["error"]["code"], "account_off", "{harness}: {by}: {refused}");
    }
    assert_eq!((l.starts().len(), l.d.run(&run)["profile_id"].as_str()), (before, Some(l.id(P))), "{harness}: nothing started");
    // The limit card no longer widens anything.
    assert!(l.d.try_call("run.limit_action", json!({"run_id": run, "action": "allow_group", "by": "owner", "group": "personal"})).is_err());
    assert!(l.d.try_call("task.account_groups.set", json!({"task_id": task, "groups": ["personal"]})).is_err());

    // Another agent's account: the task's thread stays, now on the other harness, the conversation so far beside its next message.
    let (run, task) = nothing_free("another agent");
    let _ = card(&run);
    l.d.call("account.set_enabled", json!({"id": l.id(O), "enabled": true}));
    let before = l.starts().len();
    choose(&run, json!({"action": "continue", "profile": l.id(O)}));
    let r = same_thread_on(&run, &task, O, "the turn on the other agent");
    let other = if harness == "claude" { "codex" } else { "claude" };
    // Codex runs Overseer's chosen account on its app server.
    assert!(r["harness"].as_str().is_some_and(|h| h.starts_with(other)), "{harness}: the run is on the other agent now: {}", r["harness"]);
    let started: Vec<Value> = l.starts().into_iter().skip(before).collect();
    assert!(started.iter().any(|s| s["harness"] == other && s["account"] == if other == "claude" { "personal-claude" } else { "personal-chatgpt" }), "{harness}: {started:?}");
    // Beside the message: in Claude Code's appended system prompt, ahead of the message on Codex.
    let given = started.iter().rev().find(|s| s["harness"] == other).map(|s| format!("{} {}", s["system"].as_str().unwrap_or(""), s["prompt"].as_str().unwrap_or(""))).unwrap_or_default();
    assert!(given.contains("this task moved from the account"), "{harness}: the conversation so far goes with it: {given}");
}

fn now_ms() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64 }

#[test]
fn codex_none_free_one_card_choices() { none_free_choices("codex") }

#[test]
fn claude_code_none_free_one_card_choices() { none_free_choices("claude") }
