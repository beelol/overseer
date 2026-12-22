//! The account groups permutation matrix (AC-308 to AC-326), generated, on four REPLAYED accounts:
//! Work ChatGPT and Work Claude in Work, Personal ChatGPT and Personal Claude in Personal. Each
//! account's harness output, sign-in reads, usage-limit and signed-out answers were recorded once
//! from a real account and are played back by fixtures/fake-harness/recorded-account.js
//! (fixtures/recorded-accounts/, redacted). No model, login or network is used: it runs in the gate
//! with zero paid turns.
//!
//! The cases are generated from the dimensions below, every combination of each matrix (not picked
//! by hand), and each case's expected outcome comes from `Oracle`, the rules of
//! docs/rfcs/account-groups.md written once:
//! - start: which account x who starts it (the owner, or Overseer with "Use:" on that group, both
//!   groups, that single account, or the other group) x group on/off x account on/off;
//! - loss: an account or its group turned off after a turn x the other group on or off x its own
//!   group's other account on or off x each starting account: the next message moves to an account
//!   of its own group that is on (same provider first, else Codex<->Claude) and the conversation
//!   goes on there; with none in its group it fails with the reason and nothing starts, whatever
//!   the other group has on;
//! - limit: a usage limit x who started the task x Continuity x the starting harness x a second
//!   account of its agent in its own group on or off: with Continuity on it moves to that account,
//!   else down the Continuity order (Codex to its group's Claude Code, never back up, never another
//!   group, AC-315); with Continuity off or nothing left it waits;
//! - Overseer's own reply: its account x its group on/off x Continuity on/off.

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

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Acct { WorkChatgpt, WorkClaude, PersonalChatgpt, PersonalClaude }
use Acct::*;
const ALL: [Acct; 4] = [WorkChatgpt, WorkClaude, PersonalChatgpt, PersonalClaude];

impl Acct {
    fn label(self) -> &'static str { match self { WorkChatgpt => "Work ChatGPT", WorkClaude => "Work Claude", PersonalChatgpt => "Personal ChatGPT", PersonalClaude => "Personal Claude" } }
    fn recording(self) -> &'static str { match self { WorkChatgpt => "work-chatgpt", WorkClaude => "work-claude", PersonalChatgpt => "personal-chatgpt", PersonalClaude => "personal-claude" } }
    fn work(self) -> bool { matches!(self, WorkChatgpt | WorkClaude) }
    fn claude(self) -> bool { matches!(self, WorkClaude | PersonalClaude) }
    fn harness(self) -> &'static str { if self.claude() { "claude" } else { "codex" } }
    fn folder(self) -> &'static str { if self.claude() { "claude" } else { "codex" } }
    fn provider(self) -> &'static str { if self.claude() { "anthropic" } else { "openai" } }
    fn group(self) -> &'static str { if self.work() { "Work" } else { "Personal" } }
    /// The account of the other harness in the same group (a Codex<->Claude move).
    fn twin(self) -> Acct { match self { WorkChatgpt => WorkClaude, WorkClaude => WorkChatgpt, PersonalChatgpt => PersonalClaude, PersonalClaude => PersonalChatgpt } }
    /// The account of the same harness in the other group.
    fn mirror(self) -> Acct { match self { WorkChatgpt => PersonalChatgpt, WorkClaude => PersonalClaude, PersonalChatgpt => WorkChatgpt, PersonalClaude => WorkClaude } }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Starter { Owner, UseGroup, UseBoth, UseSingle, UseOther }
#[derive(Clone, Copy, Debug, PartialEq)]
enum Pre { None, GroupOff, AccountOff }
#[derive(Clone, Copy, Debug, PartialEq)]
enum Loss { AccountOff, GroupOff }

/// The rules, once: an account can be used when it and its group are on, and a move nobody asked
/// for stays in the group of the account the agent is on.
struct Oracle { group_on: BTreeMap<bool, bool>, account_on: BTreeMap<Acct, bool> }
impl Oracle {
    fn all_on() -> Oracle { Oracle { group_on: [(true, true), (false, true)].into(), account_on: ALL.iter().map(|a| (*a, true)).collect() } }
    fn usable(&self, a: Acct) -> bool { self.group_on[&a.work()] && self.account_on[&a] }
    /// Where a task that lost `from` goes on by itself: same provider first, then the other
    /// harness, on accounts of its own group that are on; empty when none is. The mode is
    /// Overseer's on every harness (AC-328), so a move never loosens how the task asks.
    fn next(&self, from: Acct) -> Vec<Acct> {
        let ok: Vec<Acct> = ALL.iter().copied().filter(|a| *a != from && a.work() == from.work() && self.usable(*a)).collect();
        let same: Vec<Acct> = ok.iter().copied().filter(|a| a.claude() == from.claude()).collect();
        if same.is_empty() { ok } else { same }
    }
}

/// The task's permission mode, Overseer's (AC-328): none named (the default, Auto), Auto, Accept
/// edits, Ask first, or Plan.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Mode { Default, Auto, AcceptEdits, Asks, Plan }
const MODES: [Mode; 5] = [Mode::Default, Mode::Auto, Mode::AcceptEdits, Mode::Asks, Mode::Plan];
impl Mode {
    fn name(self) -> Option<&'static str> { match self { Mode::Default => None, Mode::Auto => Some("auto"), Mode::AcceptEdits => Some("acceptEdits"), Mode::Asks => Some("manual"), Mode::Plan => Some("plan") } }
    /// The Overseer mode it runs in.
    fn effective(self) -> &'static str { self.name().unwrap_or("auto") }
}

/// Whether a launch's flags, as the replayed harness logged them, mean this Overseer mode: Claude
/// Code's `--permission-mode` (Ask first is its `default`), Codex's command line by its sandbox
/// (it cannot ask, so Auto or Plan only), Codex's app server by its approval policy and sandbox.
fn flags_mean(entry: &Value, mode: &str) -> bool {
    let f = &entry["flags"];
    match (entry["harness"].as_str(), f["transport"].as_str()) {
        (Some("claude"), _) => f["permission_mode"].as_str() == Some(if mode == "manual" { "default" } else { mode }),
        (_, Some("app-server")) => {
            let want = match mode { "acceptEdits" => ("untrusted", "workspace-write"), "manual" => ("on-request", "read-only"), "plan" => ("never", "read-only"), _ => ("never", "workspace-write") };
            (f["approval"].as_str(), f["sandbox"].as_str()) == (Some(want.0), Some(want.1))
        }
        _ => matches!((mode, f["sandbox"].as_str()), ("auto", Some("workspace-write")) | ("plan", Some("read-only"))),
    }
}

struct Lab {
    _w: World,
    d: Daemon,
    _r: tempfile::TempDir,
    repo: PathBuf,
    ids: BTreeMap<Acct, String>,
    homes: BTreeMap<Acct, PathBuf>,
    work: String,
    starts: PathBuf,
    /// Work Gemini and Personal Gemini (by `work`), when the lab has them: id and GEMINI_CLI_HOME.
    gemini: BTreeMap<bool, (String, PathBuf)>,
    _ollama: Option<ollama::Ollama>,
}

fn lab() -> Lab { lab_in(None, false) }

/// A lab with Work Gemini and Personal Gemini too (SYNTHETIC Gemini CLI, fixtures/gemini-acp).
fn lab_gemini() -> Lab { lab_in(None, true) }

/// A lab with local models on OpenCode's server too: SYNTHETIC Ollama and OpenCode
/// (fixtures/fake-harness/opencode-serve-fixture.js), no model.
fn lab_local() -> Lab {
    let o = ollama::Ollama::start();
    for m in [ollama::qwen3_coder_30b(), ollama::qwen3_coder_30b_64k()] { o.install(m); }
    o.state.lock().unwrap().loaded_size.insert("qwen3-coder:30b-64k".into(), 25_411_736_042);
    lab_in(Some(o), false)
}

fn lab_in(local: Option<ollama::Ollama>, with_gemini: bool) -> Lab {
    let w = World::new();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let fixture = repo_root().join("fixtures/fake-harness/recorded-account.js").display().to_string();
    let starts = r.path().join("starts.jsonl");
    let system = r.path().join("system-home");
    std::fs::create_dir_all(&system).unwrap();
    let (starts_s, system_s) = (starts.display().to_string(), system.display().to_string());
    let ollama_url = local.as_ref().map(|o| o.url()).unwrap_or_else(no_ollama);
    let opencode = if local.is_some() { repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js").display().to_string() } else { "/nonexistent/opencode".into() };
    let gemini_fixture = repo_root().join("fixtures/gemini-acp/fake-gemini.js").display().to_string();
    let d = w.start(&ollama_url, &[
        ("OVERSEER_CLAUDE_PATH", fixture.as_str()), ("OVERSEER_CODEX_PATH", fixture.as_str()),
        ("OVERSEER_OPENCODE_PATH", opencode.as_str()), ("OVERSEER_TEST_SYSTEM_HOME", system_s.as_str()),
        ("OVERSEER_GEMINI_PATH", if with_gemini { gemini_fixture.as_str() } else { "/nonexistent/gemini" }),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "RECORDED_START_LOG"), ("RECORDED_START_LOG", starts_s.as_str()),
        ("OVERSEER_TEST_RETRY_BASE_MS", "100"), ("OVERSEER_TEST_RETRY_CAP_MS", "400"),
    ]);
    d.call("auto.mode.set", json!({"enabled": false}));
    let work = d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    let mut ids = BTreeMap::new();
    let mut homes = BTreeMap::new();
    for a in ALL {
        let created = d.call("account.create", json!({"provider": a.provider(), "name": a.label(), "group_id": if a.work() { work.as_str() } else { "personal" }}));
        let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(a.folder());
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("recorded-account.json"), json!({"recording": a.recording()}).to_string()).unwrap();
        ids.insert(a, created["account"]["id"].as_str().unwrap().to_string());
        homes.insert(a, home);
    }
    // The Mac's default logins are signed out here (nothing recorded) and off, so only the four
    // recorded accounts can run anything.
    for id in ["system-claude", "system-codex"] { d.call("account.set_enabled", json!({"id": id, "enabled": false})); }
    let mut gemini = BTreeMap::new();
    if with_gemini {
        for work_group in [true, false] {
            let name = if work_group { "Work Gemini" } else { "Personal Gemini" };
            let created = d.call("account.create", json!({"provider": "google", "name": name, "group_id": if work_group { work.as_str() } else { "personal" }}));
            let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join("gemini");
            // What a sign-in in Gemini CLI leaves in the account's folder (no real credential).
            let dir = home.join(".gemini");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("settings.json"), r#"{"security":{"auth":{"selectedType":"oauth-personal"}}}"#).unwrap();
            std::fs::write(dir.join("oauth_creds.json"), r#"{"fixture":"not a credential"}"#).unwrap();
            gemini.insert(work_group, (created["account"]["id"].as_str().unwrap().to_string(), home));
        }
    }
    Lab { _w: w, d, _r: r, repo, ids, homes, work, starts, gemini, _ollama: local }
}

/// The daemon's whole reply (its result or its error), with the same patience as `Daemon::call`:
/// `Daemon::raw` stops reading after 10 s, and a reply that starts an agent can take longer on a
/// loaded Mac, which read as an empty line.
fn reply(d: &Daemon, method: &str, params: Value) -> Value {
    use std::io::{BufRead, Write};
    let mut conn = std::os::unix::net::UnixStream::connect(d.socket()).unwrap();
    conn.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
    conn.write_all(format!("{}\n", json!({"id": 1, "method": method, "params": params})).as_bytes()).unwrap();
    let mut line = String::new();
    std::io::BufReader::new(conn).read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap_or_else(|e| panic!("{method}: no reply within 60 s ({e}): {line:?}"))
}

impl Lab {
    fn id(&self, a: Acct) -> &str { &self.ids[&a] }
    fn acct(&self, id: &str) -> Option<Acct> { ALL.iter().copied().find(|a| self.ids[a] == id) }
    fn group_id(&self, work: bool) -> &str { if work { &self.work } else { "personal" } }
    fn started(&self) -> usize { std::fs::read_to_string(&self.starts).map(|t| t.lines().count()).unwrap_or(0) }
    /// The last launch the replayed harness logged for an account.
    fn last_launch(&self, a: Acct) -> Value {
        std::fs::read_to_string(&self.starts).unwrap_or_default().lines().filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|e| e["account"] == a.recording()).last().unwrap_or(Value::Null)
    }
    fn mode(&self, a: Acct, mode: &str) { std::fs::write(self.homes[&a].join("mode"), mode).unwrap(); }
    /// A second account of `a`'s agent in `a`'s own group, answering from the same recording.
    fn sibling(&self, a: Acct) -> String {
        let created = self.d.call("account.create", json!({"provider": a.provider(), "name": format!("{} 2", a.label()), "group_id": self.group_id(a.work())}));
        let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(a.folder());
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("recorded-account.json"), json!({"recording": a.recording()}).to_string()).unwrap();
        std::fs::write(home.join("mode"), "ok").unwrap();
        created["account"]["id"].as_str().unwrap().to_string()
    }
    /// Everything on, every account answering, the settings at their defaults.
    fn reset(&self, continuity: bool) {
        for g in [self.work.as_str(), "personal"] { self.d.call("account_group.set_enabled", json!({"id": g, "enabled": true})); }
        for a in ALL { self.d.call("account.set_enabled", json!({"id": self.id(a), "enabled": true})); self.mode(a, "ok"); }
        for (id, _) in self.gemini.values() { self.d.call("account.set_enabled", json!({"id": id, "enabled": true})); }
        // The local account is made with the first local task.
        if self._ollama.is_some() { let _ = reply(&self.d, "account.set_enabled", json!({"id": LOCAL, "enabled": true})); }
        self.d.call("settings.set", json!({"values": {"enabled": continuity}}));
    }
    fn apply(&self, o: &Oracle) {
        for (work, on) in &o.group_on { self.d.call("account_group.set_enabled", json!({"id": self.group_id(*work), "enabled": on})); }
        for (a, on) in &o.account_on { self.d.call("account.set_enabled", json!({"id": self.id(*a), "enabled": on})); }
    }
    fn set_use(&self, starter: Starter, a: Acct) {
        let (groups, accounts): (Vec<&str>, Vec<&str>) = match starter {
            Starter::Owner | Starter::UseBoth => (vec!["personal", self.work.as_str()], vec![]),
            Starter::UseGroup => (vec![self.group_id(a.work())], vec![]),
            Starter::UseOther => (vec![self.group_id(!a.work())], vec![]),
            Starter::UseSingle => (vec![], vec![self.id(a)]),
        };
        self.d.call("account_group.overseer_use.set", json!({"groups": groups, "accounts": accounts}));
    }
    fn start(&self, a: Acct, starter: Starter) -> Value { self.start_in(a, starter, Mode::Default) }
    fn start_in(&self, a: Acct, starter: Starter, mode: Mode) -> Value {
        let mut p = json!({"repo": self.repo, "harness": a.harness(), "profile_id": self.id(a), "prompt": "say OK", "title": format!("{a:?} {starter:?} {mode:?}")});
        if let Some(m) = mode.name() { p["permission_mode"] = json!(m); }
        if starter != Starter::Owner { p["started_by"] = json!("overseer"); }
        reply(&self.d, "task.create", p)
    }
    fn settled(&self, run: &str) -> Value { self.d.wait_status(run, |s| !["queued", "starting", "running"].contains(&s), 30) }
    fn said(&self, run: &str) -> Vec<String> {
        self.d.events(run).iter().filter(|e| e["kind"] == "output" && e["payload"]["role"] == "assistant").filter_map(|e| e["payload"]["text"].as_str().map(str::to_string)).collect()
    }
    /// The last things that happened to a run, for a failed case's line.
    fn trail(&self, run: &str) -> Vec<String> {
        let events = self.d.events(run);
        events.iter().rev().take(8).rev().map(|e| format!("{}:{}", e["kind"].as_str().unwrap_or(""), e["payload"].to_string().chars().take(90).collect::<String>())).collect()
    }
    fn task_runs(&self, task: &Value) -> Vec<Value> { self.d.runs().into_iter().filter(|r| &r["task_id"] == task).collect() }
    /// The run that has the task's work now.
    fn current(&self, task: &Value) -> Value {
        let runs = self.task_runs(task);
        runs.iter().find(|r| r["status"] != "handed_off").cloned().unwrap_or_else(|| runs.last().unwrap().clone())
    }
    fn wait<T>(&self, what: &str, secs: u64, mut f: impl FnMut() -> Option<T>) -> Option<T> {
        let end = Instant::now() + Duration::from_secs(secs);
        loop { if let Some(v) = f() { return Some(v); } if Instant::now() > end { let _ = what; return None; } std::thread::sleep(Duration::from_millis(60)); }
    }
}

/// One case's result, for the summary printed at the end.
struct Report { cases: usize, failures: Vec<String>, started: Instant }
impl Report {
    fn new() -> Report { Report { cases: 0, failures: vec![], started: Instant::now() } }
    fn check(&mut self, case: &str, ok: bool, detail: String) { if !ok { self.failures.push(format!("{case}: {detail}")); } }
    fn finish(self, name: &str) {
        eprintln!("{name}: {} cases in {:.1} s, {} failed", self.cases, self.started.elapsed().as_secs_f64(), self.failures.len());
        assert!(self.failures.is_empty(), "{name}: {} of {} cases failed:\n{}", self.failures.len(), self.cases, self.failures.join("\n"));
    }
}

/// Start: every account x who starts it x group on/off x account on/off (and "Use:" outside).
#[test]
fn matrix_start_work_chatgpt() { start_for(WorkChatgpt) }
#[test]
fn matrix_start_work_claude() { start_for(WorkClaude) }
#[test]
fn matrix_start_personal_chatgpt() { start_for(PersonalChatgpt) }
#[test]
fn matrix_start_personal_claude() { start_for(PersonalClaude) }

/// One account's start cases: who starts it x group on/off x account on/off.
fn start_for(a: Acct) {
    let l = lab();
    let mut r = Report::new();
    {
        for starter in [Starter::Owner, Starter::UseGroup, Starter::UseBoth, Starter::UseSingle, Starter::UseOther] {
            for pre in [Pre::None, Pre::GroupOff, Pre::AccountOff] {
                r.cases += 1;
                let case = format!("start {a:?} by {starter:?} with {pre:?}");
                l.reset(false);
                l.set_use(starter, a);
                let mut o = Oracle::all_on();
                match pre { Pre::GroupOff => { o.group_on.insert(a.work(), false); } Pre::AccountOff => { o.account_on.insert(a, false); } Pre::None => {} }
                l.apply(&o);
                let expected: Option<&str> = match pre { Pre::GroupOff => Some("account_group_off"), Pre::AccountOff => Some("account_off"), Pre::None => if starter == Starter::UseOther { Some("account_group_not_allowed") } else { None } };
                let before = l.started();
                let got = l.start(a, starter);
                match expected {
                    Some(code) => {
                        let ok = got["error"]["code"] == code;
                        r.check(&case, ok, format!("expected refusal {code}, got {got}"));
                        std::thread::sleep(Duration::from_millis(150));
                        r.check(&case, l.started() == before, "a harness started on a refused account".into());
                        if code != "account_group_not_allowed" {
                            let words = got["error"]["message"].as_str().unwrap_or("");
                            r.check(&case, words.starts_with("Not allowed to use this account: ") && words.contains(&format!("{} · {}", a.group(), a.label())), format!("the refusal's words: {words}"));
                        }
                    }
                    None => {
                        let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("refused: {got}")); continue };
                        let done = l.settled(&run);
                        r.check(&case, done["status"] == "completed" && done["profile_id"] == l.id(a), format!("ran {} on {}", done["status"], done["profile_id"]));
                        r.check(&case, !l.said(&run).is_empty(), "no replayed reply".into());
                        let task = l.d.call("state", json!({}))["tasks"].as_array().unwrap().iter().find(|t| t["id"] == got["result"]["task"]["id"]).cloned().unwrap();
                        let label = task["account"]["label"].as_str().unwrap_or("");
                        r.check(&case, label == format!("{} · {}", a.group(), a.label()), format!("label {label}"));
                        // It keeps no set of its own: "Use:" chose where it started and nothing more.
                        r.check(&case, task.get("account_switch").is_none(), format!("a per-task set: {}", task["account_switch"]));
                    }
                }
            }
        }
    }
    r.finish(&format!("start matrix, {a:?}"));
}

/// Modes (AC-328): every account x every mode (none named, Auto, Accept edits, Ask first, Plan):
/// the task starts on the harness that can run in it, with the flags that mean it.
#[test]
fn matrix_modes_start_each_harness_with_the_modes_flags() {
    let l = lab();
    let mut r = Report::new();
    for a in ALL {
        for mode in MODES {
            r.cases += 1;
            let case = format!("{a:?} in {mode:?}");
            l.reset(false);
            let got = l.start_in(a, Starter::Owner, mode);
            let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
            let done = l.settled(&run);
            r.check(&case, done["status"] == "completed" && done["profile_id"] == l.id(a), format!("ran {} on {}", done["status"], done["profile_id"]));
            let launch = l.last_launch(a);
            r.check(&case, flags_mean(&launch, mode.effective()), format!("launched with {}", launch["flags"]));
            // Codex runs only on its app server, in every mode.
            if !a.claude() {
                r.check(&case, done["harness"] == "codex-app", format!("harness {}", done["harness"]));
            }
        }
    }
    r.finish("mode matrix");
}

/// Loss: an account or its group off after a turn x the other group on or off x its own group's
/// other account on or off x Continuity x each starting account, in the default mode; and in every
/// other mode, the move to the other harness in its group and back. The next message moves to an
/// account of its own group that is on by itself, keeps the mode, and the conversation goes on
/// there; with none in its group it fails with the reason and nothing starts.
#[test]
fn matrix_loss_work_chatgpt() { loss_for(WorkChatgpt, false) }
#[test]
fn matrix_loss_work_claude() { loss_for(WorkClaude, false) }
#[test]
fn matrix_loss_personal_chatgpt() { loss_for(PersonalChatgpt, false) }
#[test]
fn matrix_loss_personal_claude() { loss_for(PersonalClaude, false) }
#[test]
fn matrix_loss_modes_work_chatgpt() { loss_for(WorkChatgpt, true) }
#[test]
fn matrix_loss_modes_work_claude() { loss_for(WorkClaude, true) }
#[test]
fn matrix_loss_modes_personal_chatgpt() { loss_for(PersonalChatgpt, true) }
#[test]
fn matrix_loss_modes_personal_claude() { loss_for(PersonalClaude, true) }

/// `modes`: every named mode, moved to the other harness and back; otherwise every combination in
/// the default mode. Each half on a daemon of its own, so they run side by side.
fn loss_for(a: Acct, modes: bool) {
    let l = lab();
    let mut r = Report::new();
    let mut cases: Vec<(Mode, bool, Loss, bool, bool)> = Vec::new();
    if !modes {
        for continuity in [false, true] { for loss in [Loss::AccountOff, Loss::GroupOff] { for other_group_on in [false, true] { for own_group_other_on in [false, true] {
            cases.push((Mode::Default, continuity, loss, other_group_on, own_group_other_on));
        } } } }
    } else {
        for mode in [Mode::Auto, Mode::AcceptEdits, Mode::Asks, Mode::Plan] { for continuity in [false, true] { for loss in [Loss::AccountOff, Loss::GroupOff] {
            cases.push((mode, continuity, loss, true, true));
        } } }
    }
    for (mode, continuity, loss, other_group_on, own_group_other_on) in cases {
        r.cases += 1;
        let case = format!("{a:?} ({mode:?}) loses {loss:?}, the other group on {other_group_on}, its group's other account on {own_group_other_on}, Continuity {continuity}");
        l.reset(continuity);
        let got = l.start_in(a, Starter::Owner, mode);
        let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
        let task = got["result"]["task"]["id"].clone();
        l.settled(&run);
        // What is on beside it: the other group or not, and its own group's other account or not.
        let mut o = Oracle::all_on();
        if !other_group_on { o.group_on.insert(!a.work(), false); }
        if !own_group_other_on { o.account_on.insert(a.twin(), false); }
        l.apply(&o);
        // Then the loss.
        match loss { Loss::AccountOff => { o.account_on.insert(a, false); } Loss::GroupOff => { o.group_on.insert(a.work(), false); } }
        l.apply(&o);
        let expect = o.next(a);
        let before = l.started();
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": run, "prompt": "say OK again"}));
        if expect.is_empty() {
            let failed = l.wait("failed", 15, || { let c = l.current(&task); (c["status"] == "failed").then_some(c) });
            r.check(&case, failed.is_some(), format!("no failure: {}", l.current(&task)));
            let words = failed.as_ref().and_then(|f| f["exit_reason"].as_str().map(str::to_string)).unwrap_or_default();
            r.check(&case, words.starts_with("Not allowed to use this account: "), format!("reason {words}"));
            let said = l.d.events(&run).into_iter().rev().find(|e| e["kind"] == "account_group_off").map(|e| e["payload"].clone()).unwrap_or(Value::Null);
            let why = said["why"].as_str().unwrap_or("");
            r.check(&case, why.starts_with("No other account can take this agent") && said["offer"].is_null(), format!("why {why:?}"));
            std::thread::sleep(Duration::from_millis(200));
            r.check(&case, l.started() == before, "a harness started with no account of its group on".into());
            continue;
        }
        // The run stays (one thread), inside one agent and to another agent's
        // account too.
        let moved = l.wait("moved", 20, || { let c = l.current(&task); (c["profile_id"] != l.id(a) && c["status"] == "completed").then_some(c) });
        let to = moved.as_ref().and_then(|m| m["profile_id"].as_str()).and_then(|id| l.acct(id));
        r.check(&case, to.is_some_and(|t| expect.contains(&t)), format!("moved to {to:?}, expected one of {expect:?}; runs {:?}", l.task_runs(&task).iter().map(|x| (x["harness"].clone(), x["profile_id"].clone(), x["status"].clone(), x["exit_reason"].clone())).collect::<Vec<_>>()));
        r.check(&case, moved.as_ref().is_some_and(|m| m["id"] == run.as_str()) && l.task_runs(&task).len() == 1, format!("not one thread: {:?}", l.task_runs(&task).iter().map(|x| (x["id"].clone(), x["harness"].clone())).collect::<Vec<_>>()));
        let (Some(m), Some(t)) = (moved, to) else { continue };
        r.check(&case, flags_mean(&l.last_launch(t), mode.effective()), format!("the move did not keep {mode:?}: {}", l.last_launch(t)["flags"]));
        let line = l.d.events(m["id"].as_str().unwrap()).into_iter().chain(l.d.events(&run)).find(|e| e["kind"] == "account_switch");
        let text = line.as_ref().map(|e| e["payload"]["line"].as_str().unwrap_or("").to_string()).unwrap_or_default();
        r.check(&case, text.contains(&format!("{} · {}", t.group(), t.label())), format!("switch line {text:?}"));
        // The conversation goes on there: one more message, on the same account.
        let next = m["id"].as_str().unwrap().to_string();
        let n = l.said(&next).len();
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": next, "prompt": "say OK once more"}));
        let went_on = l.wait("went on", 20, || { let c = l.current(&task); (c["status"] == "completed" && l.said(c["id"].as_str().unwrap()).len() > n).then_some(c) });
        r.check(&case, went_on.as_ref().is_some_and(|c| c["profile_id"] == l.id(t)), format!("the conversation did not go on on {t:?}: {went_on:?}"));
        // And back: the first account on again and the only one; the mode is kept again.
        if mode != Mode::Default {
            let mut o = Oracle::all_on();
            for x in ALL { if x != a { o.account_on.insert(x, false); } }
            l.apply(&o);
            let now = l.current(&task)["id"].as_str().unwrap_or_default().to_string();
            let _ = reply(&l.d, "run.follow_up", json!({"run_id": now, "prompt": "say OK, back"}));
            let back = l.wait("back", 20, || { let c = l.current(&task); (c["profile_id"] == l.id(a) && c["status"] == "completed").then_some(c) });
            r.check(&case, back.as_ref().is_some_and(|c| c["profile_id"] == l.id(a)) && flags_mean(&l.last_launch(a), mode.effective()),
                format!("did not come back to {a:?} in {mode:?}: {back:?} {}", l.last_launch(a)["flags"]));
        }
    }
    r.finish(&format!("loss matrix, {a:?}{}", if modes { " modes" } else { "" }));
}

/// Limit: a usage limit x who started it x Continuity x a second account of its agent in its own
/// group on or off, in the default mode; and in every other mode, Continuity on. With Continuity
/// on, Overseer sends the task's next turn to that account, in the same mode; with that account off, a Codex
/// task goes down the Continuity order to its group's Claude Code account (AC-315). Never to the
/// other group (whose account of the same agent stays on throughout) and never back up: a Claude
/// Code task with nothing left stays on its limit card. With Continuity off it waits (Codex) or
/// stays on its limit card (Claude Code).
#[test]
fn matrix_limit_work_chatgpt() { limit_for(WorkChatgpt) }
#[test]
fn matrix_limit_work_claude() { limit_for(WorkClaude) }
#[test]
fn matrix_limit_personal_chatgpt() { limit_for(PersonalChatgpt) }
#[test]
fn matrix_limit_personal_claude() { limit_for(PersonalClaude) }

fn limit_for(a: Acct) {
    let l = lab();
    let sibling = l.sibling(a);
    let mut r = Report::new();
    let mut cases: Vec<(Mode, Starter, bool, bool)> = Vec::new();
    for starter in [Starter::Owner, Starter::UseBoth] { for continuity in [false, true] { for sibling_off in [false, true] {
        cases.push((Mode::Default, starter, continuity, sibling_off));
    } } }
    for mode in [Mode::Auto, Mode::AcceptEdits, Mode::Asks, Mode::Plan] { for sibling_off in [false, true] {
        cases.push((mode, Starter::Owner, true, sibling_off));
    } }
    for (mode, starter, continuity, sibling_off) in cases {
        r.cases += 1;
        let case = format!("{a:?} ({mode:?}) by {starter:?} hits its limit; Continuity {continuity}, its group's other account of the same agent off {sibling_off}");
        l.reset(continuity);
        l.set_use(starter, a);
        let got = l.start_in(a, starter, mode);
        let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
        let task = got["result"]["task"]["id"].clone();
        l.settled(&run);
        // The other group's account of the same agent stays on: nothing moves there by itself.
        l.d.call("account.set_enabled", json!({"id": sibling, "enabled": !sibling_off}));
        l.mode(a, "limit");
        let before = l.started();
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
        // The owner: with Continuity on, Overseer sends any task's next turn to another account
        // of the same agent in its group, else to the next agent in the order in its group (Codex
        // to Claude Code, never back up); never another group; nothing left, the card.
        let may = continuity && !sibling_off;
        let down = continuity && sibling_off && !a.claude();
        let (twin_before, mirror_before) = (l.last_launch(a.twin()), l.last_launch(a.mirror()));
        if down {
            let moved = l.wait("moved down", 25, || { let c = l.current(&task); (c["profile_id"] == l.id(a.twin()) && c["status"] == "completed").then_some(c) });
            r.check(&case, moved.is_some(), format!("did not move to {:?}: {} on {}: {:?}", a.twin(), l.current(&task)["status"], l.current(&task)["profile_id"], l.trail(&run)));
            let launch = l.last_launch(a.twin());
            r.check(&case, launch != twin_before && launch["mode"] == "ok" && flags_mean(&launch, mode.effective()), format!("the move did not keep {mode:?}: {launch}"));
            r.check(&case, l.last_launch(a.mirror()) == mirror_before, "an account of the other group was started".into());
        } else if may {
            // The same run on the other account (one thread), its turn sent again there.
            let moved = l.wait("moved", 25, || { let c = l.current(&task); (c["profile_id"] != l.id(a) && c["status"] == "completed").then_some(c) });
            // The Codex app server (Ask first, Accept edits) keeps a managed account per run: a successor there.
            r.check(&case, moved.as_ref().is_some_and(|m| m["harness"] == "codex-app" || (m["id"] == run.as_str() && l.task_runs(&task).len() == 1)), format!("not the same run: {:?}", l.task_runs(&task).iter().map(|x| (x["id"].clone(), x["harness"].clone())).collect::<Vec<_>>()));
            let to = moved.as_ref().and_then(|m| m["profile_id"].as_str()).unwrap_or_default().to_string();
            r.check(&case, to == sibling, format!("moved to {to:?}, expected its group's other account {sibling}; now {} on {}: {:?}", l.current(&task)["status"], l.current(&task)["profile_id"], l.trail(&run)));
            // The second account answers from the same recording: its launch is the last one logged.
            let launch = l.last_launch(a);
            r.check(&case, launch["mode"] == "ok" && flags_mean(&launch, mode.effective()), format!("the move did not keep {mode:?}: {launch}"));
            r.check(&case, l.last_launch(a.twin()) == twin_before, "another agent was started".into());
            r.check(&case, l.last_launch(a.mirror()) == mirror_before, "an account of the other group was started".into());
        } else {
            let waited = l.wait("waiting", 15, || { let c = l.current(&task); (c["id"] == run.as_str() && ["waiting_for_connection", "failed"].contains(&c["status"].as_str().unwrap_or(""))).then_some(c) });
            r.check(&case, waited.is_some(), format!("did not wait: {} on {}: {:?}", l.current(&task)["status"], l.current(&task)["profile_id"], l.trail(&run)));
            // The decision is made when the turn ends, before the run waits or fails: from then on
            // the task's runs and the harness's own start log say whether anything moved. Only `a`
            // answers with its limit, so every start since the follow-up is `a`'s (its own retries).
            let runs = l.task_runs(&task);
            r.check(&case, runs.len() == 1 && runs[0]["profile_id"] == l.id(a), format!("it moved: {:?}", runs.iter().map(|x| x["profile_id"].clone()).collect::<Vec<_>>()));
            let since: Vec<Value> = std::fs::read_to_string(&l.starts).unwrap_or_default().lines().skip(before).filter_map(|x| serde_json::from_str(x).ok()).collect();
            r.check(&case, !since.is_empty() && since.iter().all(|x| x["account"] == a.recording() && x["mode"] == "limit"), format!("another account started: {since:?}"));
        }
        // Stop whatever waits, so the next case starts clean.
        for run in l.task_runs(&task) { let _ = reply(&l.d, "run.interrupt", json!({"run_id": run["id"]})); }
        l.mode(a, "ok");
    }
    r.finish(&format!("limit matrix, {a:?}"));
}

/// Overseer's own reply: its account x that account's group, or the account, off x Continuity.
/// "Use:" never limits it; off, its message fails with which account and the setting, or with
/// Continuity on it answers on an account that is on and says which.
#[test]
fn matrix_overseer_reply_work_chatgpt() { overseer_reply_for(WorkChatgpt) }
#[test]
fn matrix_overseer_reply_work_claude() { overseer_reply_for(WorkClaude) }
#[test]
fn matrix_overseer_reply_personal_chatgpt() { overseer_reply_for(PersonalChatgpt) }
#[test]
fn matrix_overseer_reply_personal_claude() { overseer_reply_for(PersonalClaude) }

fn overseer_reply_for(a: Acct) {
    let mut r = Report::new();
    {
        for off in [Pre::GroupOff, Pre::AccountOff] {
            for continuity in [false, true] {
                r.cases += 1;
                let case = format!("Overseer on {a:?}, {off:?}, Continuity {continuity}");
                // A daemon of its own per case: Overseer's conversation starts fresh each time.
                let l = lab();
                l.d.call("overseer.session", json!({}));
                l.d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
                let hidden = |id: &str| l.d.call("state", json!({"include_hidden": true}))["runs"].as_array().unwrap().iter().find(|x| x["id"] == id).cloned().unwrap_or(Value::Null);
                let settle = |id: &str| l.wait("settled", 30, || { let x = hidden(id); (!x.is_null() && !["queued", "starting", "running"].contains(&x["status"].as_str().unwrap_or(""))).then_some(x) });
                l.reset(continuity);
                // "Use:" on the other group: it never limits Overseer's own replies.
                l.set_use(Starter::UseOther, a);
                l.d.call("client.preferences.set", json!({"manual": {"account": l.id(a), "harness": a.harness(), "model": ""}}));
                let first = reply(&l.d, "overseer.send", json!({"text": "Reply OK", "surface": "ctl", "harness": a.harness()}));
                let run = l.d.call("overseer.session", json!({}))["run_id"].as_str().map(str::to_string);
                let done = run.as_deref().and_then(|id| settle(id));
                r.check(&case, done.as_ref().is_some_and(|x| x["profile_id"] == l.id(a) && x["status"] == "completed"), format!("first reply: {first} {done:?}"));
                let mut o = Oracle::all_on();
                match off { Pre::GroupOff => { o.group_on.insert(a.work(), false); } _ => { o.account_on.insert(a, false); } }
                l.apply(&o);
                let sent = reply(&l.d, "overseer.send", json!({"text": "Reply OK again", "surface": "ctl"}));
                if continuity {
                    let to = sent["result"]["moved_to"].as_str().unwrap_or("").to_string();
                    let next = sent["result"]["run_id"].as_str().map(str::to_string);
                    let answered = next.as_deref().and_then(|id| settle(id));
                    let on = answered.as_ref().and_then(|x| x["profile_id"].as_str()).and_then(|id| l.acct(id));
                    r.check(&case, on.is_some_and(|t| o.usable(t)) && !to.is_empty(), format!("moved {to:?} to {on:?}: {sent}"));
                    let said = l.d.call("overseer.session", json!({}))["messages"].as_array().unwrap().iter().rev().find(|m| m["card"]["kind"] == "account_moved").map(|m| m["text"].as_str().unwrap_or("").to_string()).unwrap_or_default();
                    r.check(&case, said.starts_with(&format!("Overseer answers on {to}")), format!("the line {said:?}"));
                } else {
                    let words = sent["error"]["message"].as_str().or(sent["result"]["refused"]["message"].as_str()).unwrap_or("").to_string();
                    r.check(&case, words == format!("Overseer's account ({} · {}) is turned off", a.group(), a.label()), format!("refusal {sent}"));
                    // The refusal links to the setting, and nothing starts: no new reply run, and
                    // the conversation's run takes no new turn.
                    let link = sent["error"]["data"]["setting"].as_str().or(sent["result"]["refused"]["data"]["setting"].as_str()).unwrap_or("");
                    r.check(&case, link == "overseer.chat.account", format!("link {link:?}"));
                    std::thread::sleep(std::time::Duration::from_millis(500));
                    let still = l.d.call("overseer.session", json!({}))["run_id"].as_str().map(str::to_string);
                    let turns = run.as_deref().map(|id| l.d.events(id).iter().filter(|e| e["kind"] == "turn_started").count()).unwrap_or(0);
                    r.check(&case, still == run && turns == 1 && sent["result"]["run_id"].is_null(), format!("nothing started: run {still:?} (was {run:?}), {turns} turns"));
                }
            }
        }
    }
    r.finish(&format!("Overseer reply matrix, {a:?}"));
}

// ------------------------------------------------------------------ Gemini and OpenCode's server

/// Overseer's local models, the account OpenCode's server runs on (AC-325).
const LOCAL: &str = "local-ollama";

/// Gemini's approval mode for an Overseer mode: it has no Auto, so Auto runs as Accept edits.
fn gemini_mode(mode: &str) -> &'static str { match mode { "plan" => "plan", "manual" => "default", _ => "autoEdit" } }
/// The mode a move off Gemini carries: what Gemini ran, never looser (Auto ran as Accept edits).
fn off_gemini(mode: &str) -> &str { if mode == "auto" { "acceptEdits" } else { mode } }

/// OpenCode's agent and session rules for an Overseer mode, as its server is sent them.
fn opencode_means(agent: &str, rules: &Value, mode: &str) -> bool {
    let rule = |permission: &str, action: &str| json!({"permission": permission, "pattern": "*", "action": action});
    let q = rule("question", "deny");
    let (want_agent, want) = match mode {
        "plan" => ("plan", json!([q])),
        "manual" => ("build", json!([rule("edit", "ask"), rule("bash", "ask"), q])),
        "acceptEdits" => ("build", json!([rule("edit", "allow"), rule("bash", "ask"), q])),
        _ => ("build", json!([q])),
    };
    agent == want_agent && rules == &want
}

impl Lab {
    fn gemini_id(&self, work: bool) -> &str { &self.gemini[&work].0 }
    /// Every message the synthetic Gemini of one account received.
    fn gemini_received(&self, work: bool) -> Vec<Value> {
        std::fs::read_to_string(self.gemini[&work].1.join(".gemini/fixture-requests.jsonl")).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
    }
    /// The approval mode that account's Gemini was last set to, through ACP and on its command line.
    fn gemini_last_mode(&self, work: bool) -> (Option<String>, Option<String>) {
        let got = self.gemini_received(work);
        let set = got.iter().rev().find(|m| m["method"] == "session/set_mode").and_then(|m| m["params"]["modeId"].as_str().map(str::to_string));
        let flag = got.iter().rev().find_map(|m| m["argv"].as_array().and_then(|a| a.iter().position(|x| x == "--approval-mode").and_then(|i| a.get(i + 1)).and_then(|v| v.as_str().map(str::to_string))));
        (set, flag)
    }
    fn gemini_ran_in(&self, work: bool, mode: &str) -> bool {
        let want = gemini_mode(mode);
        self.gemini_last_mode(work) == (Some(want.to_string()), Some(if want == "autoEdit" { "auto_edit".into() } else { want.to_string() }))
    }
    fn start_gemini(&self, work: bool, mode: Mode) -> Value {
        let mut p = json!({"repo": self.repo, "harness": "gemini", "profile_id": self.gemini_id(work), "prompt": "say OK", "title": format!("Gemini {work} {mode:?}")});
        if let Some(m) = mode.name() { p["permission_mode"] = json!(m); }
        reply(&self.d, "task.create", p)
    }
    /// What OpenCode's server was last asked for: the agent of its last prompt and the session's
    /// last permission rules.
    fn opencode_last(&self) -> (String, Value) {
        let log = self.d.home.path().join("profiles/local-ollama/data/opencode/fixture-requests.jsonl");
        let got: Vec<Value> = std::fs::read_to_string(log).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        let agent = got.iter().rev().find(|r| r["path"].as_str().is_some_and(|p| p.ends_with("/prompt_async"))).and_then(|r| r["body"]["agent"].as_str()).unwrap_or("").to_string();
        let rules = got.iter().rev().find(|r| r["body"].get("permission").is_some()).map(|r| r["body"]["permission"].clone()).unwrap_or(Value::Null);
        (agent, rules)
    }
    fn opencode_ran_in(&self, mode: &str) -> bool { let (agent, rules) = self.opencode_last(); opencode_means(&agent, &rules, mode) }
    fn start_local(&self, mode: Mode) -> Value {
        let mut p = json!({"repo": self.repo, "harness": "opencode-serve", "profile_id": LOCAL, "prompt": "say OK", "title": format!("Local {mode:?}")});
        if let Some(m) = mode.name() { p["permission_mode"] = json!(m); }
        reply(&self.d, "task.create", p)
    }
}

/// Modes (AC-328) on Gemini (AC-339): each Gemini account x every mode. None named starts in
/// Overseer's default, Auto, which Gemini runs as Accept edits, never in Gemini's own Ask first.
#[test]
fn matrix_modes_gemini_starts_with_the_modes_approval_mode() {
    let l = lab_gemini();
    let mut r = Report::new();
    for work in [true, false] {
        for mode in MODES {
            r.cases += 1;
            let case = format!("{} Gemini in {mode:?}", if work { "Work" } else { "Personal" });
            l.reset(false);
            let got = l.start_gemini(work, mode);
            let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
            let done = l.settled(&run);
            r.check(&case, done["status"] == "completed" && done["profile_id"] == l.gemini_id(work) && done["harness"] == "gemini", format!("ran {} on {} ({})", done["status"], done["profile_id"], done["exit_reason"]));
            r.check(&case, l.gemini_ran_in(work, mode.effective()), format!("Gemini was set to {:?}, expected {}", l.gemini_last_mode(work), gemini_mode(mode.effective())));
        }
    }
    r.finish("Gemini mode matrix");
}

/// Modes (AC-328) on OpenCode's server: every mode, the session's rules and agent that mean it.
#[test]
fn matrix_modes_opencode_serve_starts_with_the_modes_rules() {
    let l = lab_local();
    let mut r = Report::new();
    for mode in MODES {
        r.cases += 1;
        let case = format!("OpenCode serve in {mode:?}");
        l.reset(false);
        let got = l.start_local(mode);
        let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
        let done = l.settled(&run);
        r.check(&case, done["status"] == "completed" && done["harness"] == "opencode-serve", format!("ran {} on {} ({})", done["status"], done["harness"], done["exit_reason"]));
        r.check(&case, l.opencode_ran_in(mode.effective()), format!("OpenCode was sent {:?}", l.opencode_last()));
    }
    r.finish("OpenCode serve mode matrix");
}

/// Loss (AC-315) on Gemini, in every mode: the account or its group off after a turn. With its
/// account off it moves to an account of its own group; with only that group's Claude account on
/// (`narrowed`), it moves there carrying what Gemini ran (Auto ran as Accept edits: never looser),
/// and the owner moves it back to Gemini in that mode. The conversation goes on each time. With
/// its group off nothing of its group is left: the message fails and nothing starts, though the
/// other group's Gemini account is on.
#[test]
fn matrix_loss_modes_work_gemini() { loss_gemini(true) }
#[test]
fn matrix_loss_modes_personal_gemini() { loss_gemini(false) }

fn loss_gemini(work: bool) {
    let l = lab_gemini();
    let mut r = Report::new();
    let claude = if work { WorkClaude } else { PersonalClaude };
    for mode in MODES { for loss in [Loss::AccountOff, Loss::GroupOff] { for narrowed in [false, true] {
        r.cases += 1;
        let continuity = narrowed;
        let case = format!("{} Gemini ({mode:?}) loses {loss:?}, narrowed {narrowed}, Continuity {continuity}", if work { "Work" } else { "Personal" });
        l.reset(continuity);
        let got = l.start_gemini(work, mode);
        let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
        let task = got["result"]["task"]["id"].clone();
        l.settled(&run);
        if narrowed {
            let mut o = Oracle::all_on();
            for x in ALL { if x != claude { o.account_on.insert(x, false); } }
            l.apply(&o);
            l.d.call("account.set_enabled", json!({"id": l.gemini_id(!work), "enabled": false}));
        }
        match loss {
            Loss::AccountOff => { l.d.call("account.set_enabled", json!({"id": l.gemini_id(work), "enabled": false})); }
            Loss::GroupOff => { l.d.call("account_group.set_enabled", json!({"id": l.group_id(work), "enabled": false})); }
        }
        let before = l.started();
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": run, "prompt": "say OK again"}));
        if loss == Loss::GroupOff {
            // Nothing of its group is on: it stops there, whatever the other group has on.
            let failed = l.wait("failed", 15, || { let c = l.current(&task); (c["status"] == "failed").then_some(c) });
            let words = failed.as_ref().and_then(|f| f["exit_reason"].as_str().map(str::to_string)).unwrap_or_default();
            r.check(&case, words.starts_with("Not allowed to use this account: "), format!("did not stop with the reason: {}", l.current(&task)));
            std::thread::sleep(Duration::from_millis(200));
            r.check(&case, l.task_runs(&task).len() == 1 && l.started() == before, "something started in another group".into());
            continue;
        }
        let moved = l.wait("moved", 20, || { let c = l.current(&task); (c["profile_id"] != l.gemini_id(work) && c["status"] == "completed").then_some(c) });
        let Some(m) = moved else { r.check(&case, false, format!("did not move: {}", l.current(&task))); continue };
        let to = m["profile_id"].as_str().unwrap_or("").to_string();
        if narrowed {
            r.check(&case, to == l.id(claude), format!("moved to {to}, expected {claude:?}"));
            let carried = off_gemini(mode.effective());
            r.check(&case, flags_mean(&l.last_launch(claude), carried), format!("the move to Claude did not carry {carried}: {}", l.last_launch(claude)["flags"]));
        } else {
            r.check(&case, l.acct(&to).is_some_and(|t| t.work() == work), format!("moved to {to}, expected an account of its own group"));
        }
        let line = l.d.events(m["id"].as_str().unwrap()).into_iter().chain(l.d.events(&run)).find(|e| e["kind"] == "account_switch");
        r.check(&case, line.is_some(), "no line in the chat says where it went".into());
        // The conversation goes on there.
        let next = m["id"].as_str().unwrap().to_string();
        let n = l.said(&next).len();
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": next, "prompt": "say OK once more"}));
        let went_on = l.wait("went on", 20, || { let c = l.current(&task); (c["status"] == "completed" && l.said(c["id"].as_str().unwrap()).len() > n).then_some(c) });
        r.check(&case, went_on.as_ref().is_some_and(|c| c["profile_id"] == to.as_str()), format!("the conversation did not go on: {went_on:?}"));
        if narrowed {
            // And back: Gemini on again, and the owner moves it to Gemini (Continuity goes to
            // Gemini by itself only when the owner lists it); Gemini runs in the mode the move carried.
            l.reset(continuity);
            l.d.call("account.set_enabled", json!({"id": l.gemini_id(!work), "enabled": false}));
            let now = l.current(&task)["id"].as_str().unwrap_or_default().to_string();
            let asked = reply(&l.d, "run.handoff", json!({"run_id": now, "to": "google"}));
            let back = l.wait("back", 20, || { let c = l.current(&task); (c["profile_id"] == l.gemini_id(work) && c["status"] == "completed").then_some(c) });
            r.check(&case, back.is_some(), format!("the owner's move to Gemini: {asked}"));
            let carried = off_gemini(mode.effective());
            r.check(&case, back.as_ref().is_some_and(|c| c["profile_id"] == l.gemini_id(work)) && l.gemini_ran_in(work, carried),
                format!("did not come back to Gemini in {carried}: {back:?} {:?}", l.gemini_last_mode(work)));
        }
        for run in l.task_runs(&task) { let _ = reply(&l.d, "run.interrupt", json!({"run_id": run["id"]})); }
    } } }
    r.finish(&format!("Gemini loss matrix, {}", if work { "Work" } else { "Personal" }));
}

/// A directly selected local profile stays local even when the owner let Overseer
/// choose which model fits. Only an explicit owner move may take that task to
/// the group's Claude account. Both directions keep the mode (AC-328).
#[test]
fn matrix_loss_modes_opencode_serve() {
    let l = lab_local();
    let mut r = Report::new();
    for mode in MODES { for loss in [Loss::AccountOff, Loss::GroupOff] {
        r.cases += 1;
        let case = format!("OpenCode serve ({mode:?}) loses {loss:?}");
        l.reset(false);
        let got = l.start_local(mode);
        let Some(run) = got["result"]["run"]["id"].as_str().map(str::to_string) else { r.check(&case, false, format!("{got}")); continue };
        let task = got["result"]["task"]["id"].clone();
        let first = l.settled(&run);
        r.check(&case, first["status"] == "completed" && l.opencode_ran_in(mode.effective()), format!("started {} with {:?}", first["status"], l.opencode_last()));
        let local_group = l.d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().find(|a| a["id"] == LOCAL).and_then(|a| a["group_id"].as_str().map(str::to_string)).unwrap_or_else(|| "personal".into());
        // Claude in the local account's own group: the only place a move by itself may go.
        let claude = if local_group == l.work { WorkClaude } else { PersonalClaude };
        let mut o = Oracle::all_on();
        for x in ALL { if x != claude { o.account_on.insert(x, false); } }
        l.apply(&o);
        match loss {
            Loss::AccountOff => { l.d.call("account.set_enabled", json!({"id": LOCAL, "enabled": false})); }
            Loss::GroupOff => { l.d.call("account_group.set_enabled", json!({"id": local_group, "enabled": false})); }
        }
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": run, "prompt": "say OK again"}));
        if loss == Loss::GroupOff {
            let failed = l.wait("failed", 15, || { let c = l.current(&task); (c["status"] == "failed").then_some(c) });
            let words = failed.as_ref().and_then(|f| f["exit_reason"].as_str().map(str::to_string)).unwrap_or_default();
            r.check(&case, words.starts_with("Not allowed to use this account: ") && l.task_runs(&task).len() == 1, format!("did not stop with the reason: {:?}", l.task_runs(&task).iter().map(|x| (x["harness"].clone(), x["status"].clone(), x["exit_reason"].clone())).collect::<Vec<_>>()));
            for run in l.task_runs(&task) { let _ = reply(&l.d, "run.interrupt", json!({"run_id": run["id"]})); }
            continue;
        }
        assert_eq!(l.task_runs(&task).len(), 1, "a local selection moved to another provider without consent");
        assert_eq!(l.current(&task)["status"], "failed");
        let requested = reply(&l.d, "run.handoff", json!({"run_id":run, "to":"anthropic"}));
        assert_eq!(requested["result"]["successor"]["profile_id"], l.id(claude), "{requested}");
        let moved = l.wait("moved", 20, || { let c = l.current(&task); (c["id"] != run.as_str() && c["status"] == "completed").then_some(c) });
        let Some(m) = moved else { r.check(&case, false, format!("did not move: {:?}", l.task_runs(&task).iter().map(|x| (x["harness"].clone(), x["status"].clone(), x["exit_reason"].clone())).collect::<Vec<_>>())); continue };
        r.check(&case, m["profile_id"] == l.id(claude), format!("moved to {}, expected {claude:?}", m["profile_id"]));
        r.check(&case, flags_mean(&l.last_launch(claude), mode.effective()), format!("the move did not keep {mode:?}: {}", l.last_launch(claude)["flags"]));
        let next = m["id"].as_str().unwrap().to_string();
        let n = l.said(&next).len();
        let _ = reply(&l.d, "run.follow_up", json!({"run_id": next, "prompt": "say OK once more"}));
        let went_on = l.wait("went on", 20, || { let c = l.current(&task); (c["status"] == "completed" && l.said(c["id"].as_str().unwrap()).len() > n).then_some(c) });
        r.check(&case, went_on.as_ref().is_some_and(|c| c["profile_id"] == l.id(claude)), format!("the conversation did not go on: {went_on:?}"));
        // Back to the local model, in the same mode.
        l.reset(false);
        let now = l.current(&task)["id"].as_str().unwrap_or_default().to_string();
        let back = reply(&l.d, "run.handoff", json!({"run_id": now, "to": "local"}));
        let successor = back["result"]["successor"]["id"].as_str().map(str::to_string);
        let done = successor.as_deref().map(|id| l.settled(id));
        r.check(&case, done.as_ref().is_some_and(|d| d["status"] == "completed" && d["harness"] == "opencode-serve") && l.opencode_ran_in(mode.effective()),
            format!("did not come back to OpenCode's server in {mode:?}: {back} {done:?} {:?}", l.opencode_last()));
        for run in l.task_runs(&task) { let _ = reply(&l.d, "run.interrupt", json!({"run_id": run["id"]})); }
    } }
    r.finish("OpenCode serve move matrix");
}
