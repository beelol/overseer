//! Account groups (AC-308 to AC-326, docs/rfcs/account-groups.md): Personal first, groups kept on
//! disk, a group or an account that is off keeps every new use out, a task may use every account
//! that is on, a lost account moves a task to one, "Use:" for where the tasks Overseer starts
//! begin, Overseer's own account, and the owner's settings. Uses the SYNTHETIC Claude Code fixture (fixtures/fake-harness/claude-fixture.js,
//! menu-bar mode: "busy: <seconds>" in a prompt works that long); no real harness, account or model
//! is used.

mod common;
use common::*;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

struct Lab {
    d: Daemon,
    _r: tempfile::TempDir,
    repo: std::path::PathBuf,
    /// The fixture's mode for the next process it starts (read at start; "menubar" at first).
    mode: std::path::PathBuf,
    /// One line per fixture session process started (CLAUDE_FIXTURE_START_LOG).
    starts: std::path::PathBuf,
}

fn lab() -> Lab {
    lab_with(&[])
}

fn lab_with(extra: &[(&str, &str)]) -> Lab {
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let (mode, starts) = (r.path().join("mode"), r.path().join("starts.log"));
    std::fs::write(&mode, "menubar").unwrap();
    let (mode_s, starts_s) = (mode.display().to_string(), starts.display().to_string());
    let mut env = vec![
        ("OVERSEER_CLAUDE_PATH", fixture.as_str()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,CLAUDE_FIXTURE_AUTH_COUNTER_FILE,CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_START_LOG"),
        ("FIXTURE_MODE", "menubar"),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_s.as_str()),
        ("CLAUDE_FIXTURE_START_LOG", starts_s.as_str()),
    ];
    env.extend_from_slice(extra);
    let d = Daemon::start(&env);
    Lab { d, _r: r, repo, mode, starts }
}

/// The whole reply, with its error code (`try_call` keeps only the message).
fn reply(d: &Daemon, method: &str, params: Value) -> Value {
    let line =
        d.raw(format!("{}\n", json!({"id": 1, "method": method, "params": params})).as_bytes());
    serde_json::from_str(&line).unwrap()
}

fn groups(d: &Daemon) -> Vec<Value> {
    d.call("account_group.list", json!({}))["groups"]
        .as_array()
        .unwrap()
        .clone()
}

fn group_named(d: &Daemon, name: &str) -> Value {
    groups(d)
        .into_iter()
        .find(|g| g["name"] == name)
        .unwrap_or_else(|| panic!("no group {name}"))
}

fn account_group(d: &Daemon, id: &str) -> String {
    let list = d.call("account.list", json!({}));
    list["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["id"] == id)
        .unwrap()["group_id"]
        .as_str()
        .unwrap()
        .to_string()
}

fn turns(d: &Daemon, run: &str) -> usize {
    d.call("state", json!({}))["turns"][run]
        .as_array()
        .map(Vec::len)
        .unwrap_or(0)
}

/// A successor's first turn is the handoff envelope; the fixture may wait for the owner after it.
fn settled(d: &Daemon, run: &str) -> Value {
    d.wait_status(run, |s| !["queued", "starting", "running"].contains(&s), 30)
}

fn until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

impl Lab {
    /// Session processes the fixture started so far (not --version or sign-in reads).
    fn started(&self) -> usize {
        std::fs::read_to_string(&self.starts).map(|t| t.lines().count()).unwrap_or(0)
    }
    fn work_account(&self) -> (String, String) {
        let work = self.d.call("account_group.add", json!({"name": "Work"}))["group"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let created = self.d.call(
            "account.create",
            json!({"provider": "anthropic", "name": "Claude A", "group_id": work}),
        );
        assert_eq!(created["group"], "Work");
        (work, created["account"]["id"].as_str().unwrap().to_string())
    }
    fn account(&self, group: &str, name: &str) -> String {
        self.d.call("account.create", json!({"provider": "anthropic", "name": name, "group_id": group}))["account"]["id"]
            .as_str().unwrap().to_string()
    }
    fn task(&self, task_id: &Value) -> Value {
        self.d.call("state", json!({}))["tasks"].as_array().unwrap().iter().find(|t| &t["id"] == task_id).unwrap().clone()
    }
    fn start(&self, profile: &str, prompt: &str) -> Value {
        reply(
            &self.d,
            "task.create",
            json!({"repo": self.repo, "harness": "claude", "profile_id": profile, "prompt": prompt, "title": prompt}),
        )
    }
}

#[test]
fn ac308_ac309_a_fresh_daemon_has_only_personal_and_accounts_go_into_the_group_they_are_added_from()
{
    let l = lab();
    let d = &l.d;
    let all = groups(d);
    assert_eq!(all.len(), 1, "{all:?}");
    assert_eq!(
        (
            all[0]["id"].as_str(),
            all[0]["name"].as_str(),
            all[0]["enabled"].as_bool()
        ),
        (Some("personal"), Some("Personal"), Some(true))
    );
    // The Mac's default logins and local models are in Personal from the start.
    for id in ["system-codex", "system-claude"] {
        assert_eq!(account_group(d, id), "personal");
    }
    // Added from anywhere else: Personal. Added from a group's row: that group.
    let plain = d.call(
        "account.create",
        json!({"provider": "openai", "name": "ChatGPT B"}),
    );
    assert_eq!(plain["group_id"], "personal");
    let (work, a) = l.work_account();
    assert_eq!(account_group(d, &a), work);
    // Rename, refuse to delete a group with accounts, delete it once empty.
    d.call(
        "account_group.rename",
        json!({"id": work, "name": "Office"}),
    );
    assert_eq!(group_named(d, "Office")["accounts"], json!([a]));
    let refused = reply(d, "account_group.delete", json!({"id": work}));
    assert_eq!(refused["error"]["code"], "group_not_empty", "{refused}");
    assert!(
        reply(d, "account_group.delete", json!({"id": "personal"}))["error"].is_object(),
        "Personal is never deleted"
    );
    d.call("account.move", json!({"id": a, "group_id": "personal"}));
    d.call("account_group.delete", json!({"id": work}));
    assert_eq!(groups(d).len(), 1);
    assert_eq!(account_group(d, &a), "personal");
}

#[test]
fn ac311_groups_membership_and_on_off_survive_a_daemon_restart() {
    let mut l = lab();
    let (work, a) = l.work_account();
    l.d.call(
        "account_group.rename",
        json!({"id": work, "name": "Client A"}),
    );
    l.d.call(
        "account.move",
        json!({"id": "system-codex", "group_id": work}),
    );
    l.d.call(
        "account_group.set_enabled",
        json!({"id": work, "enabled": false}),
    );
    l.d.shutdown();
    l.d.spawn();
    let g = group_named(&l.d, "Client A");
    assert_eq!(g["enabled"], false);
    assert_eq!(g["accounts"], json!(["system-codex", a]));
    assert_eq!(account_group(&l.d, "system-codex"), work);
    // The state every surface reads says the same.
    let state = l.d.call("state", json!({}));
    assert!(state["account_groups"]
        .as_array()
        .unwrap()
        .iter()
        .any(|g| g["id"] == work.as_str() && g["enabled"] == false));
}

#[test]
fn ac312_ac324_a_group_or_an_account_that_is_off_refuses_a_new_task_and_starts_nothing() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let before = d.runs().len();
    let refused = l.start(&a, "say hi");
    assert_eq!(refused["error"]["code"], "account_group_off", "{refused}");
    assert_eq!(refused["error"]["message"], "Not allowed to use this account: Work · Claude A is off");
    assert_eq!(refused["error"]["data"]["group"], "Work");
    assert_eq!(d.runs().len(), before, "no task, run or harness process was made");
    // On in an off group, and off in an on group: both refuse.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    d.call("account.set_enabled", json!({"id": a, "enabled": false}));
    let refused = l.start(&a, "say hi");
    assert_eq!(refused["error"]["code"], "account_off", "{refused}");
    assert_eq!(refused["error"]["message"], "Not allowed to use this account: Work · Claude A is off");
    assert_eq!(d.runs().len(), before);
    let listed = d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().find(|x| x["id"] == a.as_str()).unwrap().clone();
    assert_eq!((listed["enabled"].as_bool(), listed["usable"].as_bool(), listed["unusable_reason"].as_str()), (Some(false), Some(false), Some("Off")));
    // Personal stays usable, and its task says where it started.
    let ok = l.start("system-claude", "say hi");
    let run = run_id(&ok["result"]);
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    let task = l.task(&ok["result"]["task"]["id"]);
    // This computer's sign-in by its label: its provider's name until its email has been read.
    assert_eq!(task["started_on"]["label"], "Personal · Claude");
}

#[test]
fn ac324_no_background_read_runs_on_an_account_that_is_off() {
    let r = tmp();
    let counter = r.path().join("auth-reads");
    let l = lab_with(&[("CLAUDE_FIXTURE_AUTH_COUNTER_FILE", counter.to_str().unwrap())]);
    let d = &l.d;
    let (work, a) = l.work_account();
    let reads = || std::fs::read_to_string(&counter).ok().and_then(|t| t.trim().parse::<u64>().ok()).unwrap_or(0);
    // On: the sign-in read starts the harness.
    assert_eq!(d.call("profile.status", json!({"id": a}))["logged_in"], true);
    let after_on = reads();
    assert!(after_on >= 1, "the sign-in read ran while on");
    // Off: nothing is read, and it says "off".
    d.call("account.set_enabled", json!({"id": a, "enabled": false}));
    let status = d.call("profile.status", json!({"id": a}));
    assert_eq!((status["off"].as_bool(), status["logged_in"].is_null()), (Some(true), true), "{status}");
    let usage = d.call("account.usage", json!({"id": a}));
    assert_eq!(usage["off"], true, "{usage}");
    let quota = reply(d, "auto.quota.refresh", json!({"profile_id": a}));
    assert_eq!(quota["error"]["code"], "account_off", "{quota}");
    let models = reply(d, "auto.models.refresh", json!({"profile_id": a}));
    assert_eq!(models["error"]["code"], "account_off", "the model list is not read: {models}");
    assert_eq!(reads(), after_on, "no harness process started for a background read on an account that is off");
    // On, in a group that is off: the same, with the group's refusal.
    d.call("account.set_enabled", json!({"id": a, "enabled": true}));
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let status = d.call("profile.status", json!({"id": a}));
    assert_eq!((status["off"].as_bool(), status["logged_in"].is_null()), (Some(true), true), "{status}");
    assert_eq!(d.call("account.usage", json!({"id": a}))["off"], true);
    for method in ["auto.quota.refresh", "auto.models.refresh"] {
        let refused = reply(d, method, json!({"profile_id": a}));
        assert_eq!(refused["error"]["code"], "account_group_off", "{method}: {refused}");
    }
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(reads(), after_on, "no harness process started for a background read in a group that is off");
}

#[test]
fn ac314_a_lost_account_moves_the_next_turn_to_an_account_of_its_group_that_is_on() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    // This computer's own sign-in (Personal) stays on: the move still stays in Work (AC-322).
    let created = l.start(&a, "busy: 3");
    let run = run_id(&created["result"]);
    d.wait_status(&run, |s| s == "running", 20);
    assert_eq!(d.call("run.queue", json!({"run_id": run, "text": "say again"}))["delivery"], "queued");
    // Off mid-turn: the running turn finishes, then the queued message goes on Claude B, the other
    // account that is on, with a line in the chat. The task keeps its run, so
    // its chat is one thread: no successor, no handoff turn.
    d.call("account.set_enabled", json!({"id": a, "enabled": false}));
    until("the running turn finished", 30, || d.events(&run).iter().any(|e| e["kind"] == "turn_done"));
    let task_id = created["result"]["task"]["id"].clone();
    until("the queued message went on Claude B", 30, || turns(d, &run) == 2 && l.started() == 2);
    until("its turn ended", 30, || d.events(&run).iter().filter(|e| e["kind"] == "turn_done").count() == 2);
    assert_eq!(d.runs().iter().filter(|r| r["task_id"] == task_id).count(), 1, "the same run: one thread");
    let now = d.runs().into_iter().find(|r| r["id"] == run.as_str()).unwrap();
    assert_eq!(now["profile_id"], b.as_str(), "it moved to the account that is on");
    let line = d.events(&run).into_iter().rev().find(|e| e["kind"] == "account_switch").expect("the chat says the account changed");
    assert_eq!((line["payload"]["from"]["profile_id"].as_str(), line["payload"]["to"]["profile_id"].as_str()), (Some(a.as_str()), Some(b.as_str())));
    assert_eq!(line["payload"]["reason"], "account_group_off");
    assert_eq!(line["payload"]["same_run"], true);
    assert_eq!(line["payload"]["line"], "Overseer moved this agent to Work · Claude B: Claude A was turned off");
    // One model call for the message: two session processes in all (the first turn, then the
    // message on Claude B in a new session given the conversation so far), never a handoff turn.
    let starts = std::fs::read_to_string(&l.starts).unwrap();
    let starts: Vec<&str> = starts.lines().collect();
    assert_eq!(starts.len(), 2, "{starts:?}");
    let last = starts[1];
    let b_home = d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().find(|x| x["id"] == b.as_str()).map(|x| x["home"].as_str().unwrap_or("").to_string()).unwrap_or_default();
    assert!(b_home.is_empty() || last.starts_with(&b_home), "the message ran on Claude B's folder: {last}");
    assert!(last.contains("[From Overseer: this task moved from the account Claude A to Claude B") && last.contains("You: busy: 3"), "the conversation so far beside the message: {last}");
    let sent = d.call("run.turns", json!({"run_id": run}));
    assert_eq!(sent.as_array().unwrap().last().unwrap()["prompt"], "say again", "the turn is the owner's message, not a brief");
    assert!(!last.contains("You are continuing a task") && !last.contains("--resume"), "a new session, no handoff brief: {last}");
    // Its words say why it moved, never Continuity's offline words (review), and no
    // "Back online" offer follows: nothing went offline.
    let said: Vec<String> = d.events(&run).into_iter()
        .filter(|e| e["kind"] == "output" && e["payload"]["continuity"] == true).map(|e| e["payload"]["text"].as_str().unwrap_or("").to_string()).collect();
    assert!(!said.iter().any(|t| t.contains("connection") || t.contains("unreachable") || t.contains("Back online")), "{said:?}");
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!d.events(&run).iter().any(|e| e["kind"] == "handoff" || e["payload"]["reason"] == "back"), "no handoff and no way back for an account move");
    let task = l.task(&task_id);
    assert_eq!(task["started_on"]["label"], "Work · Claude A", "where it started is kept");
    assert_eq!(task["account"]["label"], "Work · Claude B");
}

#[test]
fn ac314_ac319_with_no_other_account_on_in_its_group_the_message_fails_and_nothing_restarts_by_itself() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    let created = l.start(&a, "busy: 3");
    let run = run_id(&created["result"]);
    d.wait_status(&run, |s| s == "running", 20);
    assert_eq!(d.call("run.queue", json!({"run_id": run, "text": "say again"}))["delivery"], "queued");
    // Off mid-turn, and no other account of Work is on. Personal's sign-in is on and is not taken.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    until("the running turn finished", 30, || d.events(&run).iter().any(|e| e["kind"] == "turn_done"));
    let failed = d.wait_status(&run, |s| s == "failed", 30);
    assert_eq!(failed["exit_reason"], "Not allowed to use this account: Work · Claude A is off");
    assert_eq!(turns(d, &run), 1, "no turn started for the queued message");
    let said = d.events(&run).into_iter().rev().find(|e| e["kind"] == "account_group_off").expect("the chat says why");
    assert_eq!(said["payload"]["messages"], json!(["say again"]), "the message stays visible to send again");
    assert!(d.call("run.queued", json!({"run_id": run}))["queued"].as_array().unwrap().is_empty(), "it is never sent by itself");
    let direct = reply(d, "run.follow_up", json!({"run_id": run, "prompt": "say more"}));
    assert_eq!(direct["error"]["code"], "account_group_off", "{direct}");
    assert_eq!(turns(d, &run), 1);
    // Back on: usable at once, and nothing restarts by itself.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(turns(d, &run), 1, "turning the group on started nothing");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "and now"}));
    until("the task ran again on the owner's message", 30, || turns(d, &run) == 2);
    let resumed = d.wait_done(&run, 30);
    assert_eq!((resumed["status"].as_str(), resumed["profile_id"].as_str()), (Some("completed"), Some(a.as_str())));
}

#[test]
fn a_task_may_use_every_account_that_is_on() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    let personal = l.account("personal", "Claude P");
    let spare = d.call("account_group.add", json!({"name": "Spare"}))["group"]["id"].as_str().unwrap().to_string();
    let c = l.account(&spare, "Claude C");
    // No per-task set and no setting for one: not kept, not shown, not settable.
    let listed = d.call("account_group.list", json!({}));
    assert!(listed.get("new_tasks").is_none() && listed.get("new_tasks_asked").is_none(), "{listed}");
    let created = l.start(&a, "say hi");
    let run = run_id(&created["result"]);
    d.wait_done(&run, 30);
    let t = created["result"]["task"]["id"].clone();
    assert!(l.task(&t).get("account_switch").is_none(), "{}", l.task(&t));
    assert!(d.call("state", json!({})).get("account_group_settings").is_none());
    for (method, params) in [("task.account_groups.set", json!({"task_id": t, "groups": ["personal"]})), ("account_group.new_tasks.set", json!({"value": "all_on"}))] {
        assert!(reply(d, method, params)["error"].is_object(), "{method} is gone");
    }
    // An account that is off, in a group that is off, or signed out takes no switch: the typed
    // reason, and nothing starts.
    let owner = |from: &str, to: &str| reply(d, "run.limit_action", json!({"run_id": from, "action": "continue", "by": "owner", "profile": to}));
    let made = d.call("account.create", json!({"provider": "anthropic", "name": "Claude S", "group_id": work}));
    let signed_out = made["account"]["id"].as_str().unwrap().to_string();
    let folder = std::path::PathBuf::from(made["account"]["home"].as_str().unwrap()).join("claude");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("signed-out"), "").unwrap();
    assert_eq!(d.call("profile.status", json!({"id": signed_out}))["logged_in"], false);
    let (runs, procs) = (d.runs().len(), l.started());
    let refused = owner(&run, &signed_out);
    assert_eq!((refused["error"]["code"].as_str(), refused["error"]["data"]["account"].as_str()), (Some("account_signed_out"), Some("Claude S")), "{refused}");
    d.call("account.set_enabled", json!({"id": b, "enabled": false}));
    let refused = owner(&run, &b);
    assert_eq!((refused["error"]["code"].as_str(), refused["error"]["data"]["account"].as_str()), (Some("account_off"), Some("Claude B")), "{refused}");
    d.call("account_group.set_enabled", json!({"id": spare, "enabled": false}));
    let refused = owner(&run, &c);
    assert_eq!((refused["error"]["code"].as_str(), refused["error"]["data"]["group"].as_str()), (Some("account_group_off"), Some("Spare")), "{refused}");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((d.runs().len(), l.started()), (runs, procs), "no successor and no process");
    // Another group's account that is on takes it: the task started in Work and was never given
    // Personal.
    let moved = owner(&run, &personal);
    let next = moved["result"]["successor"].as_str().unwrap_or_else(|| panic!("{moved}")).to_string();
    assert_eq!(settled(d, &next)["profile_id"], personal.as_str());
    // Spare turned on again: its account takes a task too.
    d.call("account_group.set_enabled", json!({"id": spare, "enabled": true}));
    let second = l.start(&a, "say hi");
    let run = run_id(&second["result"]);
    d.wait_done(&run, 30);
    let moved = owner(&run, &c);
    let next = moved["result"]["successor"].as_str().unwrap_or_else(|| panic!("{moved}")).to_string();
    assert_eq!(settled(d, &next)["profile_id"], c.as_str());
}

#[test]
fn ac322_overseer_switches_any_task_to_an_account_that_is_on_only_with_continuity_on() {
    // The owner: no per-task "Overseer may switch accounts" and no "Let Overseer
    // change my tasks' accounts". With Continuity on, Overseer may send any task's next turn to
    // another account that is on; with Continuity off it leaves it on its card.
    let l = lab();
    let d = &l.d;
    d.call("settings.set", json!({"values": {"enabled": false}}));
    assert!(reply(d, "task.account_switch.set", json!({"task_id": "x", "allowed": true}))["error"].is_object(), "the per-task setting is gone");
    assert!(reply(d, "account_group.overseer_changes.set", json!({"enabled": true}))["error"].is_object(), "the global setting is gone");
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    let owners = l.start(&a, "say hi");
    let orun = run_id(&owners["result"]);
    d.wait_done(&orun, 30);
    let by_overseer = |run: &str, to: &str| reply(d, "run.limit_action", json!({"run_id": run, "action": "continue", "by": "the auto level", "profile": to}));
    // Continuity off: Overseer leaves the owner's task on its account.
    let refused = by_overseer(&orun, &b);
    assert_eq!(refused["error"]["code"], "account_switch_not_allowed", "{refused}");
    // Continuity on: it may, but never onto an account that is off; nothing starts.
    d.call("settings.set", json!({"values": {"enabled": true}}));
    d.call("account.set_enabled", json!({"id": b, "enabled": false}));
    let (runs, procs) = (d.runs().len(), l.started());
    let refused = by_overseer(&orun, &b);
    assert_eq!(refused["error"]["code"], "account_off", "{refused}");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((d.runs().len(), l.started()), (runs, procs), "no successor and no process");
    // An account of another group that is on: Overseer by itself never takes it, and nothing starts.
    let (runs, procs) = (d.runs().len(), l.started());
    let refused = by_overseer(&orun, "system-claude");
    assert_eq!((refused["error"]["code"].as_str(), refused["error"]["data"]["group"].as_str(), refused["error"]["data"]["own_group"].as_str()),
        (Some("account_other_group"), Some("Personal"), Some("Work")), "{refused}");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((d.runs().len(), l.started()), (runs, procs), "no successor and no process");
    // The owner's own pick may: the task started in Work and goes on in Personal.
    let moved = reply(d, "run.limit_action", json!({"run_id": orun, "action": "continue", "by": "owner", "profile": "system-claude"}));
    let next = moved["result"]["successor"].as_str().unwrap_or_else(|| panic!("{moved}")).to_string();
    assert_eq!(settled(d, &next)["profile_id"], "system-claude");
    // A task Overseer started: the same rule. "Use:" chose where it started and nothing more.
    d.call("account.set_enabled", json!({"id": b, "enabled": true}));
    d.call("account_group.overseer_use.set", json!({"groups": [work]}));
    let started = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "prompt": "say hi", "title": "o", "started_by": "overseer"}));
    let srun = run_id(&started["result"]);
    d.wait_done(&srun, 30);
    let task = l.task(&started["result"]["task"]["id"]);
    assert!(task["account"]["group"] == "Work", "it started on an account Use allows: {task}");
    assert!(task.get("account_switch").is_none(), "it keeps no set of its own: {task}");
    let refused = by_overseer(&srun, "system-claude");
    assert_eq!(refused["error"]["code"], "account_other_group", "{refused}");
    // Inside its group Overseer may: Claude B is in Work and on.
    let on = d.runs().into_iter().find(|r| r["id"] == srun.as_str()).unwrap()["profile_id"].as_str().unwrap_or("").to_string();
    let other = if on == b { a.clone() } else { b.clone() };
    let moved = by_overseer(&srun, &other);
    let next = moved["result"]["successor"].as_str().unwrap_or_else(|| panic!("{moved}")).to_string();
    assert_eq!(settled(d, &next)["profile_id"], other.as_str());
}

#[test]
fn ac321_use_limits_only_the_tasks_overseer_starts_and_new_groups_follow_the_rule() {
    let l = lab();
    let d = &l.d;
    // "Use:" starts with Personal; every group selected selects a new group too.
    assert_eq!(d.call("account_group.overseer_use", json!({}))["groups"], json!(["personal"]));
    let (work, a) = l.work_account();
    assert_eq!(d.call("account_group.overseer_use", json!({}))["groups"], json!(["personal", work]), "all were selected, so Work is");
    // Only some selected: a new group starts unchecked.
    d.call("account_group.overseer_use.set", json!({"groups": ["personal"]}));
    let client = d.call("account_group.add", json!({"name": "Client"}))["group"]["id"].as_str().unwrap().to_string();
    assert_eq!(d.call("account_group.overseer_use", json!({}))["groups"], json!(["personal"]));
    // A task Overseer starts on an account outside "Use:" is refused; one inside starts.
    let refused = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "profile_id": a, "prompt": "say hi", "title": "x", "started_by": "overseer"}));
    assert_eq!(refused["error"]["code"], "account_group_not_allowed", "{refused}");
    let ok = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "prompt": "say hi", "title": "y", "started_by": "overseer"}));
    let run = run_id(&ok["result"]);
    d.wait_done(&run, 30);
    assert_eq!(d.run(&run)["profile_id"], "system-claude", "no account named: one Use allows");
    // Changing "Use:" later moves no running task.
    d.call("account_group.overseer_use.set", json!({"groups": [work, client]}));
    assert_eq!(d.run(&run)["profile_id"], "system-claude");
    // Single accounts: only that account.
    d.call("account_group.overseer_use.set", json!({"groups": [], "accounts": [a]}));
    let single = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "prompt": "say hi", "title": "z", "started_by": "overseer"}));
    let srun = run_id(&single["result"]);
    d.wait_done(&srun, 30);
    assert_eq!(d.run(&srun)["profile_id"], a.as_str());
    // A group that is off is remembered: unchecked while off, checked again when on.
    d.call("account_group.overseer_use.set", json!({"groups": ["personal", work]}));
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    assert_eq!(d.call("account_group.overseer_use", json!({}))["groups"], json!(["personal"]));
    d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    assert_eq!(d.call("account_group.overseer_use", json!({}))["groups"], json!(["personal", work]));
}

#[test]
fn ac323_overseers_own_account_follows_the_switches_not_use() {
    let l = lab();
    let d = &l.d;
    // Continuity and Auto routing actually off (Continuity is on by default).
    d.call("settings.set", json!({"values": {"enabled": false}}));
    d.call("auto.mode.set", json!({"enabled": false}));
    assert_eq!(d.call("settings.get", json!({}))["settings"]["enabled"], false);
    let (work, a) = l.work_account();
    // "Use:" on Personal only: Overseer's own run on a Work account still answers.
    d.call("account_group.overseer_use.set", json!({"groups": ["personal"]}));
    let overseer = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "profile_id": a, "prompt": "hello", "title": "Talk to Overseer", "role": "overseer", "workspace_mode": "current"}));
    assert!(overseer["error"].is_null(), "{overseer}");
    let orun = run_id(&overseer["result"]);
    until("Overseer's first turn finished", 30, || d.events(&orun).iter().any(|e| e["kind"] == "turn_done"));
    let again = reply(d, "run.queue", json!({"run_id": orun, "text": "again"}));
    assert!(again["error"].is_null() && !again["result"]["delivery"].is_null(), "Use does not limit Overseer's own model: {again}");
    // Let what was accepted settle before the group goes off.
    std::thread::sleep(Duration::from_millis(1500));
    // Its account's group off (Continuity and Auto routing off): the message fails with which
    // account, and a link to the setting; nothing starts.
    let started = |run: &str| d.events(run).iter().filter(|e| e["kind"] == "turn_started").count();
    let before = started(&orun);
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let off = reply(d, "run.queue", json!({"run_id": orun, "text": "again"}));
    assert_eq!(off["error"]["message"], "Overseer's account (Work · Claude A) is turned off", "{off}");
    assert_eq!(off["error"]["data"]["setting"], "overseer.chat.account");
    assert_eq!(started(&orun), before, "no harness started for Overseer");
    let state = d.call("state", json!({"include_hidden": true}));
    let current = state["runs"].as_array().unwrap().iter().find(|r| r["id"] == orun.as_str()).unwrap().clone();
    assert_ne!(current["status"], "failed", "Overseer's conversation is not marked failed");
    assert_eq!(current["profile_id"], a.as_str(), "Use never moved Overseer's own account");
    // The same through Overseer's own chat (`overseer.send`), its account set to Claude A: the
    // message is refused with the account and the setting's link, and no harness starts.
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("client.preferences.set", json!({"manual": {"account": a, "harness": "claude", "model": ""}}));
    let procs = l.started();
    let sent = reply(d, "overseer.send", json!({"text": "are you there?", "surface": "ctl", "harness": "claude"}));
    let said = sent["result"]["refused"].clone();
    assert_eq!(sent["result"]["queued"], false, "{sent}");
    assert_eq!(said["message"], "Overseer's account (Work · Claude A) is turned off", "{sent}");
    assert_eq!(said["data"]["setting"], "overseer.chat.account", "{sent}");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(l.started(), procs, "no harness started for Overseer's reply");
}

#[test]
fn ac323_overseer_and_agents_have_no_way_to_change_switches_or_groups() {
    let l = lab();
    let d = &l.d;
    let (work, _) = l.work_account();
    let token = d.call("overseer.token", json!({"run_id": "pending-test", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    let tools = d.call("overseer.tools", json!({"token": token}));
    let names: Vec<String> = tools["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect();
    // Its only account tool reads ("accounts": what a new agent can start on); none changes a switch,
    // a group or membership.
    assert!(!names.iter().any(|n| n.contains("group") || n.contains("enable") || n.contains("move")), "no tool changes accounts or groups: {names:?}");
    // An agent's own client (its token) is refused the same changes.
    let agent = d.call("overseer.token", json!({"run_id": "agent-test", "role": "agent"}))["token"].as_str().unwrap().to_string();
    for t in [&token, &agent] {
        for (name, args) in [("account_group.set_enabled", json!({"id": work, "enabled": false})), ("account.set_enabled", json!({"id": "system-claude", "enabled": false})),
            ("account.move", json!({"id": "system-claude", "group_id": work})), ("account_group.add", json!({"name": "Sneaky"}))] {
            let refused = reply(d, "overseer.tool", json!({"token": t, "name": name, "arguments": args}));
            assert!(refused["error"].is_object() || refused["result"]["isError"] == true, "{name}: {refused}");
        }
    }
    assert_eq!(account_group(d, "system-claude"), "personal", "nothing moved");
    assert!(!groups(d).iter().any(|g| g["name"] == "Sneaky"), "no group was made");
    assert_eq!(group_named(d, "Work")["enabled"], true, "nothing changed");
}

/// AC-320: the phone switches a group through the gateway with the Mac's own method; the Mac's
/// store, and the phone's event stream, follow; a Mac-side switch reaches the phone; the daemon
/// refuses a phone's new task on an account whose group is off; the phone can't add or move.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ac320_the_phone_switches_groups_through_the_daemon_and_sees_the_macs_switches() {
    use common::phone::{self, pair, Phone};
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    // The repository is one Overseer knows (a phone starts agents only there).
    let known = run_id(&l.start("system-claude", "say hi")["result"]);
    d.wait_done(&known, 30);
    phone::enable(d);
    let (mut p, _) = pair(d, "Test Phone").await;
    p.send(&json!({"id": 5, "method": "events.subscribe", "params": {"after": 0}})).await.unwrap();
    // The same groups on both sides.
    assert_eq!(p.call("account_group.list", json!({})).await, d.call("account_group.list", json!({})));
    // Off from the phone: the Mac's store says so at once.
    let off = p.act("account_group.set_enabled", json!({"id": work, "enabled": false})).await;
    assert!(off.get("error").is_none(), "{off}");
    assert_eq!(group_named(d, "Work")["enabled"], false);
    // The daemon refuses the phone's new task on a Work account.
    let refused = p.act("task.create", json!({"repo": l.repo, "harness": "claude", "profile_id": a, "prompt": "say hi", "title": "x"})).await;
    assert_eq!(Phone::code(&refused), "account_group_off", "{refused}");
    let _ = &work;
    // On from the Mac: the phone hears it.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    let deadline = Instant::now() + Duration::from_secs(10);
    let heard = loop {
        let found = p.inbox.iter().chain(std::iter::empty()).find(|m| m["params"]["kind"] == "account_groups" && m["params"]["payload"]["action"] == "on").cloned();
        if let Some(found) = found { break found; }
        assert!(Instant::now() < deadline, "the phone never heard the Mac's switch: {:?}", p.inbox);
        if let Some(m) = p.next(Duration::from_millis(500)).await { p.inbox.push(m); }
    };
    assert!(heard["params"]["payload"]["groups"].as_array().unwrap().iter().any(|g| g["id"] == work.as_str() && g["enabled"] == true), "{heard}");
    // Adding, renaming and deleting stay on the Mac; the phone switches accounts and moves them
    // (owner evening: full parity for switches and moves).
    assert_eq!(Phone::code(&p.act("account_group.add", json!({"name": "Phone group"})).await), "mac_only");
    let moved = p.act("account.move", json!({"id": a, "group_id": "personal"})).await;
    assert!(moved.get("error").is_none(), "{moved}");
    assert_eq!(account_group(d, &a), "personal");
    let off = p.act("account.set_enabled", json!({"id": a, "enabled": false})).await;
    assert!(off.get("error").is_none(), "{off}");
    assert_eq!(d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().find(|x| x["id"] == a.as_str()).unwrap()["enabled"], false);
}

/// AC-312: the owner's Retry of a failed turn on an account whose group is off is refused with the
/// typed refusal, and nothing starts; the turn stays failed to send again later.
#[test]
fn ac312_a_retry_on_an_account_whose_group_is_off_is_refused_and_starts_nothing() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    let created = l.start(&a, "fail");
    let run = run_id(&created["result"]);
    d.wait_status(&run, |s| s == "failed", 30);
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let before = l.started();
    let refused = reply(d, "run.retry_turn", json!({"run_id": run}));
    assert_eq!(refused["error"]["code"], "account_group_off", "{refused}");
    assert_eq!(refused["error"]["message"], "Not allowed to use this account: Work · Claude A is off");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(l.started(), before, "no harness process started");
    assert_eq!(d.call("run.turns", json!({"run_id": run})).as_array().unwrap().last().unwrap()["status"], "failed");
    // On again, the same Retry runs.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": true}));
    std::fs::write(&l.mode, "menubar").unwrap();
    assert_eq!(d.call("run.retry_turn", json!({"run_id": run}))["retried"], true);
    until("the retried turn started a process", 20, || l.started() == before + 1);
}

/// AC-312: continuing a stopped task on another account (the usage-limit card's "Continue on
/// another account", by the owner or by Overseer) is refused when that account is off, before
/// anything starts.
#[test]
fn ac312_a_continuation_onto_an_account_that_is_off_is_refused_and_starts_nothing() {
    let l = lab();
    let d = &l.d;
    let (_work, a) = l.work_account();
    // Claude B sits in Spare, another group; first Spare is off, then B itself.
    let spare = d.call("account_group.add", json!({"name": "Spare"}))["group"]["id"].as_str().unwrap().to_string();
    let b = l.account(&spare, "Claude B");
    let created = l.start(&a, "say hi");
    let run = run_id(&created["result"]);
    d.wait_done(&run, 30);
    let (runs, before) = (d.runs().len(), l.started());
    for (kind, code) in [("group", "account_group_off"), ("account", "account_off")] {
        if kind == "group" { d.call("account_group.set_enabled", json!({"id": spare, "enabled": false})); }
        else { d.call("account_group.set_enabled", json!({"id": spare, "enabled": true})); d.call("account.set_enabled", json!({"id": b, "enabled": false})); }
        for by in ["owner", "the auto level"] {
            let refused = reply(d, "run.limit_action", json!({"run_id": run, "action": "continue", "by": by, "profile": b}));
            assert_eq!(refused["error"]["code"], code, "{kind} off, {by}: {refused}");
            assert_eq!(refused["error"]["message"], "Not allowed to use this account: Spare · Claude B is off");
        }
    }
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((d.runs().len(), l.started()), (runs, before), "no successor and no process");
}

/// AC-312: a watcher on an account that is off is never started: the subject's chat records the
/// refusal with the check's words, and the subject goes on.
#[test]
fn ac312_a_watcher_on_an_account_that_is_off_is_refused_and_starts_nothing() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    // The subject works until the test lets it finish (the fixture's gated-slow mode).
    std::fs::write(&l.mode, "gated-slow").unwrap();
    let created = l.start(&a, "look around");
    let subject = run_id(&created["result"]);
    d.wait_status(&subject, |s| s == "running", 20);
    until("the subject said it is working", 20, || d.events(&subject).iter().any(|e| e["kind"] == "output"));
    std::fs::write(&l.mode, "menubar").unwrap();
    // Before it wakes, every Claude Code account goes off: the default login (Personal) and Work
    // (the subject's running turn finishes; AC-314).
    let watch = d.call("watch.start", json!({"subject": subject, "brief": "watch for deleted tests", "harness": "claude", "by": "owner"}));
    d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let before = l.started();
    std::fs::write(l.mode.with_extension("slow.gate"), "").unwrap();
    until("the subject's turn ended", 30, || d.events(&subject).iter().any(|e| e["kind"] == "turn_done"));
    let mut refused = Value::Null;
    let deadline = Instant::now() + Duration::from_secs(15);
    while refused.is_null() {
        refused = d.events(&subject).into_iter().find(|e| e["kind"] == "watch_refused").unwrap_or(Value::Null);
        assert!(Instant::now() < deadline, "the wake was refused: {:?} {} {}", d.events(&subject).iter().map(|e| e["kind"].clone()).collect::<Vec<_>>(), d.call("watch.list", json!({"run_id": subject})),
            std::fs::read_to_string(d.home.path().join("overseerd.log")).unwrap_or_default().lines().filter(|l| l.contains("overseer")).collect::<Vec<_>>().join("\n"));
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(refused["payload"]["watch"], watch["id"], "{refused}");
    // No Claude Code account is on in any group: the check's own typed refusal (AC-312), naming
    // an account and its group.
    let (code, message) = (refused["payload"]["code"].as_str().unwrap_or(""), refused["payload"]["message"].as_str().unwrap_or(""));
    assert!(["account_group_off", "account_off"].contains(&code), "{refused}");
    assert!(message.starts_with("Not allowed to use this account: ") && message.ends_with(" is off"), "{refused}");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(l.started(), before, "no watcher process started");
    assert!(d.call("watch.list", json!({"run_id": subject}))["watches"][0]["watcher"].is_null(), "no watcher run");
    assert_eq!(d.wait_done(&subject, 30)["status"], "completed", "the subject finished as usual");
}

/// AC-312, AC-314: a Swarm worker is never admitted on an approved account that is off; the next
/// worker goes to the Swarm's other approved account, and nothing pauses.
#[test]
fn ac312_ac314_a_swarm_worker_skips_an_account_that_is_off_and_moves_to_the_other() {
    let l = lab_with(&[("OVERSEER_SHARED_BOOKING_FIXTURE_API", "1")]);
    let d = &l.d;
    let (work, a) = l.work_account();
    let spare = d.call("account_group.add", json!({"name": "Spare"}))["group"]["id"].as_str().unwrap().to_string();
    let b = l.account(&spare, "Claude B");
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let target = |id: &str, profile: &str, pool: &str| json!({"id": id, "harness": "claude", "profile_id": profile, "model": "test-model",
        "account_id": format!("account-{id}"), "pool_ids": [pool], "capabilities": ["code"], "health": "up", "auth": "ok"});
    let pool = |id: &str| json!({"id": id, "windows": [{"id": "week", "unit": "points", "remaining_milli": 100000, "protected_milli": 0,
        "reserved_milli": 0, "confidence": "exact", "expires_ms": at + 60000}]});
    let snapshot = json!({"version": 1, "observed_ms": at - 1000, "expires_ms": at + 60000,
        "targets": [target(&a, &a, "pool-a"), target(&b, &b, "pool-b")], "pools": [pool("pool-a"), pool("pool-b")]});
    let bookings = [fixture_account_booking(d, &a, &format!("account-{a}"), 0.0, 1000), fixture_account_booking(d, &b, &format!("account-{b}"), 0.0, 1000)];
    let swarm = d.call("swarm.create", json!({"category": "Groups audit", "objective": "Audit a backend", "allowed_targets": [a, b], "request_id": "groups-audit"}));
    assert_eq!(swarm["status"], "planning", "{swarm}");
    d.call("swarm.plan", json!({"id": swarm["id"], "generation": 1, "revision": 0, "jobs": [
        {"id": "j1", "title": "One", "acceptance": "Evidence", "deps": []}, {"id": "j2", "title": "Two", "acceptance": "Evidence", "deps": []}]}));
    let admit = |job: &str, target: &str, booking: &Value| d.call("swarm.admit", json!({"shared_booking": booking, "run_id": swarm["id"], "generation": 1,
        "revision": 1, "job_id": job, "target_id": target, "request_id": format!("{job}-{target}"), "snapshot": snapshot, "now_ms": at,
        "required_capabilities": ["code"], "estimate_milli": {"points": 1000}, "purpose": "worker"}));
    // Work (Claude A's group) goes off after the Swarm was approved on it: no worker is admitted
    // there, and the worker goes to Claude B, the Swarm's other approved account.
    d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    let held = admit("j1", &a, &bookings[0]);
    assert_eq!((held["status"].as_str(), held["reason"].as_str()), (Some("blocked"), Some("account_off")), "{held}");
    let moved = admit("j1", &b, &bookings[1]);
    assert_eq!(moved["status"], "admitted", "{moved}");
    assert_ne!(d.call("swarm.get", json!({"id": swarm["id"]}))["status"], "paused");
}

/// AC-321: a Swarm Overseer starts gets only the approved accounts inside "Use:", on accounts
/// that are on.
#[test]
fn ac321_a_swarm_start_is_cut_down_to_use() {
    let l = lab();
    let d = &l.d;
    let (work, a) = l.work_account();
    d.call("account_group.overseer_use.set", json!({"groups": ["personal"]}));
    let back = d.call("swarm.start", json!({"category": "Use audit", "objective": "Synthetic", "repositories": [l.repo], "allowed_targets": [a, "system-claude"]}));
    let targets = back["readback"]["account_pool"]["targets"].clone();
    assert_eq!(targets, json!(["system-claude"]), "Work is outside Use: {back}");
    // An account that is off is left out too, even inside Use.
    d.call("account_group.overseer_use.set", json!({"groups": ["personal", work]}));
    d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    let back = d.call("swarm.start", json!({"category": "Use audit 2", "objective": "Synthetic", "repositories": [l.repo], "allowed_targets": [a, "system-claude"]}));
    assert!(!back["readback"]["account_pool"]["targets"].as_array().unwrap().iter().any(|t| t == "system-claude"), "{back}");
}

/// AC-313: the limit card names the account the task goes on with and lists every account with
/// its own switch and its group's. No account is marked as outside a set of the task's.
#[test]
fn ac313_the_limit_card_names_the_next_account_and_lists_every_account() {
    let l = lab();
    let d = &l.d;
    // Continuity off: Overseer shows the card and waits.
    d.call("settings.set", json!({"values": {"enabled": false}}));
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    let c = l.account(&work, "Claude C");
    d.call("account.set_enabled", json!({"id": c, "enabled": false}));
    let client = d.call("account_group.add", json!({"name": "Client"}))["group"]["id"].as_str().unwrap().to_string();
    let e = l.account(&client, "Claude E");
    d.call("account_group.set_enabled", json!({"id": client, "enabled": false}));
    std::fs::write(&l.mode, "ratelimit-reset").unwrap();
    let created = l.start(&a, "write the API");
    let run = run_id(&created["result"]);
    d.wait_done(&run, 30);
    let trouble = |after: usize| {
        let mut found = None;
        until("the limit's trouble event", 30, || {
            found = d.events(&run).into_iter().filter(|e| e["kind"] == "trouble" && e["payload"]["kind"] == "limit").nth(after);
            found.is_some()
        });
        found.unwrap()
    };
    let first = trouble(0);
    let choices = &first["payload"]["choices"];
    assert_eq!(choices["next"]["profile"], b.as_str(), "the button continues on the next account that is on: {choices}");
    assert_eq!((choices["next"]["group"].as_str(), choices["next"]["account"].as_str()), (Some("Work"), Some("Claude B")));
    // Every group with its switch, and nothing else about it.
    let groups: Vec<Value> = choices["groups"].as_array().unwrap().clone();
    assert!(groups.contains(&json!({"id": work, "name": "Work", "enabled": true})) && groups.contains(&json!({"id": client, "name": "Client", "enabled": false})), "{choices}");
    assert!(groups.iter().all(|g| g.get("allowed").is_none()), "no group is marked for the task: {choices}");
    assert_eq!(choices["grouped"], true);
    let all = choices["accounts"].as_array().unwrap();
    assert!(all.iter().all(|x| x.get("outside").is_none()), "no account is outside a set: {choices}");
    let mut listed: Vec<(String, String, bool, bool, bool)> = all.iter().filter(|x| [&a, &b, &c, &e].iter().any(|id| x["id"] == id.as_str()))
        .map(|x| (x["id"].as_str().unwrap().to_string(), x["group_id"].as_str().unwrap().to_string(), x["enabled"] == true, x["current"] == true, x["next"] == true)).collect();
    listed.sort();
    let mut want = vec![(a.clone(), work.clone(), true, true, false), (b.clone(), work.clone(), true, false, true), (c.clone(), work.clone(), false, false, false), (e.clone(), client.clone(), true, false, false)];
    want.sort();
    assert_eq!(listed, want, "C off, E in a group that is off, A the one that hit its limit");
    assert_eq!(all.iter().find(|x| x["id"] == e.as_str()).unwrap()["signed_in"], false, "an account in a group that is off is not read");
    assert!(choices["why"].is_null());
    // Nothing else of Work on (Personal's sign-in is, and is another group): no next, and the card's words say so.
    d.call("account.set_enabled", json!({"id": b, "enabled": false}));
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    // The card is made again when the accounts change: the newest one is read.
    let mut second = json!(null);
    until("the card with no next account", 30, || {
        second = d.events(&run).into_iter().filter(|e| e["kind"] == "trouble" && e["payload"]["kind"] == "limit").last().unwrap_or_default();
        second["payload"]["choices"]["next"].is_null() && !second["payload"]["choices"]["why"].is_null()
    });
    assert_eq!(second["payload"]["choices"]["why"], "No other account can take this agent right now.", "{second}");
}

/// AC-321: the "Use" chip in the Overseer chat chooses where the tasks Overseer starts from now on
/// begin. It is not a set a task keeps: a task started with Use on Work stays where it is when the
/// chip changes, and the owner may send it on to any account that is on.
#[test]
fn ac321_the_use_chip_chooses_where_a_task_starts_and_nothing_more() {
    let l = lab();
    let d = &l.d;
    d.call("auto.mode.set", json!({"enabled": false}));
    let (work, a) = l.work_account();
    let personal = l.account("personal", "Claude P");
    d.call("account_group.overseer_use.set", json!({"groups": [work]}));
    let start = |profile: &str, title: &str| reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "profile_id": profile, "prompt": "say hi", "title": title, "started_by": "overseer"}));
    let refused = start(&personal, "outside Use");
    assert_eq!(refused["error"]["code"], "account_group_not_allowed", "{refused}");
    let started = start(&a, "o");
    let run = run_id(&started["result"]);
    d.wait_done(&run, 30);
    let task_id = started["result"]["task"]["id"].clone();
    assert!(l.task(&task_id).get("account_switch").is_none(), "{}", l.task(&task_id));
    // The chip changes to Personal only: the task stays on its account.
    d.call("account_group.overseer_use.set", json!({"groups": ["personal"]}));
    assert_eq!(d.call("account_group.overseer_use", json!({}))["groups"], json!(["personal"]));
    assert_eq!(d.run(&run)["profile_id"], a.as_str());
    // Personal is another group than the agent's: nobody but the owner sends its next turn there.
    d.call("settings.set", json!({"values": {"enabled": true}}));
    let kept = reply(d, "run.limit_action", json!({"run_id": run, "action": "continue", "by": "the auto level", "profile": personal}));
    assert_eq!(kept["error"]["code"], "account_other_group", "{kept}");
    let moved = reply(d, "run.limit_action", json!({"run_id": run, "action": "continue", "by": "owner", "profile": personal}));
    let next = moved["result"]["successor"].as_str().unwrap_or_else(|| panic!("{moved}")).to_string();
    assert_eq!(settled(d, &next)["profile_id"], personal.as_str());
    // A task Overseer starts now begins where the chip says: Personal, and Work is refused.
    let refused = start(&a, "outside Use now");
    assert_eq!(refused["error"]["code"], "account_group_not_allowed", "{refused}");
    let fresh = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "prompt": "say hi", "title": "p", "started_by": "overseer"}));
    assert!(l.task(&fresh["result"]["task"]["id"])["account"]["group"] == "Personal", "{fresh}");
}

/// The owner: with Continuity on, Overseer sends an owner-started task's next turn to
/// another account of the same agent that is on when its account reaches its usage
/// limit, and the chat says so; with no account of that agent available (here Claude B is off) it
/// shows the limit card and waits; with Continuity off it shows the card and waits too.
#[test]
fn ac315_continuity_sends_an_owner_task_to_a_same_agent_account_or_shows_the_card() {
    let l = lab();
    let d = &l.d;
    d.call("auto.mode.set", json!({"enabled": false}));
    d.call("settings.set", json!({"values": {"enabled": true}}));
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    let limit_card = |run: &str| d.events(run).into_iter().any(|e| e["kind"] == "trouble" && e["payload"]["kind"] == "limit");
    // Continuity on, Claude B available: the next turn goes to Claude B by itself, no card.
    let one = l.start(&a, "write the API");
    let run = run_id(&one["result"]);
    d.wait_done(&run, 30);
    std::fs::write(&l.mode, "ratelimit-reset").unwrap();
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    // The same run takes Claude B (one thread): no successor.
    until("Overseer sent the next turn to Claude B", 30, || d.runs().into_iter().any(|r| r["id"] == run.as_str() && r["profile_id"] == b.as_str()));
    assert_eq!(d.runs().iter().filter(|r| r["task_id"] == one["result"]["task"]["id"]).count(), 1, "the same run");
    assert!(!limit_card(&run), "no card when Overseer moved it");
    let mut line = String::new();
    until("the switch line", 15, || { line = d.events(&run).into_iter().find(|e| e["kind"] == "account_switch").map(|e| e["payload"]["line"].as_str().unwrap_or("").to_string()).unwrap_or_default(); !line.is_empty() });
    assert!(line.starts_with("Continued on Work · Claude B") && line.ends_with("its account reached its usage limit"), "{line}");
    for r in d.runs() { let _ = reply(d, "run.interrupt", json!({"run_id": r["id"]})); }
    // No other account of its group available (Claude B off; Personal's sign-in is on): the card, and nothing moves.
    std::fs::write(&l.mode, "menubar").unwrap();
    d.call("account.set_enabled", json!({"id": b, "enabled": false}));
    let two = l.start(&a, "write the docs");
    let run2 = run_id(&two["result"]);
    d.wait_done(&run2, 30);
    std::fs::write(&l.mode, "ratelimit-reset").unwrap();
    d.call("run.follow_up", json!({"run_id": run2, "prompt": "again"}));
    until("the limit card", 30, || limit_card(&run2));
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(d.runs().iter().filter(|r| r["task_id"] == two["result"]["task"]["id"]).count(), 1, "nothing moved");
    // Continuity off, Claude B on again: the card, and nothing moves.
    std::fs::write(&l.mode, "menubar").unwrap();
    d.call("account.set_enabled", json!({"id": b, "enabled": true}));
    d.call("settings.set", json!({"values": {"enabled": false}}));
    let three = l.start(&a, "write the tests");
    let run3 = run_id(&three["result"]);
    d.wait_done(&run3, 30);
    std::fs::write(&l.mode, "ratelimit-reset").unwrap();
    d.call("run.follow_up", json!({"run_id": run3, "prompt": "again"}));
    until("the limit card", 30, || limit_card(&run3));
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(d.runs().iter().filter(|r| r["task_id"] == three["result"]["task"]["id"]).count(), 1, "Continuity off: nothing moved");
}

/// AC-312, AC-324: both kinds of off (the account's group, and the account itself) refuse every
/// launch path that starts on a named account: a new task, a turn, a queued message, a retry, an
/// Overseer reply and a continuation; each with the check's typed refusal, and no harness process
/// starts. (Watchers, Swarm, Auto and failover have their own tests: they pick accounts.)
#[test]
fn ac324_every_launch_path_refuses_both_kinds_of_off() {
    let l = lab();
    let d = &l.d;
    d.call("settings.set", json!({"values": {"enabled": false}}));
    d.call("auto.mode.set", json!({"enabled": false}));
    let (work, a) = l.work_account();
    let done = l.start(&a, "say hi");
    let run = run_id(&done["result"]);
    d.wait_done(&run, 30);
    let failed = l.start(&a, "fail");
    let frun = run_id(&failed["result"]);
    d.wait_status(&frun, |s| s == "failed", 30);
    std::fs::write(&l.mode, "menubar").unwrap();
    let overseer = reply(d, "task.create", json!({"repo": l.repo, "harness": "claude", "profile_id": a, "prompt": "hello", "title": "Talk to Overseer", "role": "overseer", "workspace_mode": "current"}));
    let orun = run_id(&overseer["result"]);
    until("Overseer's first turn finished", 30, || d.events(&orun).iter().any(|e| e["kind"] == "turn_done"));
    std::thread::sleep(Duration::from_millis(800));
    // No other account is on, so a turn has nowhere to move to (AC-314).
    d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
    for (kind, code) in [("group", "account_group_off"), ("account", "account_off")] {
        if kind == "group" { d.call("account_group.set_enabled", json!({"id": work, "enabled": false})); }
        else { d.call("account_group.set_enabled", json!({"id": work, "enabled": true})); d.call("account.set_enabled", json!({"id": a, "enabled": false})); }
        let (runs, procs) = (d.runs().len(), l.started());
        let new_task = l.start(&a, "say hi");
        assert_eq!(new_task["error"]["code"], code, "{kind} off, new task: {new_task}");
        let turn = reply(d, "run.follow_up", json!({"run_id": run, "prompt": "again"}));
        assert_eq!(turn["error"]["code"], code, "{kind} off, turn: {turn}");
        let retry = reply(d, "run.retry_turn", json!({"run_id": frun}));
        assert_eq!(retry["error"]["code"], code, "{kind} off, retry: {retry}");
        let reply_ = reply(d, "run.queue", json!({"run_id": orun, "text": "again"}));
        assert_eq!(reply_["error"]["message"], "Overseer's account (Work · Claude A) is turned off", "{kind} off, Overseer reply: {reply_}");
        let cont = reply(d, "run.limit_action", json!({"run_id": frun, "action": "continue", "by": "owner", "profile": a}));
        assert!(cont["error"].is_object(), "{kind} off, continuation: {cont}");
        std::thread::sleep(Duration::from_millis(800));
        assert_eq!((d.runs().len(), l.started()), (runs, procs), "{kind} off: no run and no harness process");
    }
}

/// AC-328: bypassPermissions is never set. Asked for by name, it is refused and nothing starts;
/// every mode Overseer has (and none named) launches Claude Code with `--permission-mode` and
/// never with bypassPermissions or `--dangerously-skip-permissions`.
#[test]
fn ac328_bypass_permissions_is_never_set() {
    let l = lab();
    let d = &l.d;
    let before = l.started();
    for harness in ["claude", "codex", "codex-app", "opencode-serve"] {
        let asked = reply(d, "task.create", json!({"repo": l.repo, "harness": harness, "prompt": "say hi", "title": "bypass", "permission_mode": "bypassPermissions"}));
        let refused = asked["error"].is_object() || asked["result"]["launch_error"].is_string();
        assert!(refused, "{harness}: bypassPermissions was accepted: {asked}");
    }
    let tried = reply(d, "permission.task_mode", json!({"mode": "bypassPermissions"}));
    assert_ne!(d.call("permission.task_mode", json!({}))["mode"], "bypassPermissions", "{tried}");
    assert_eq!(l.started(), before, "nothing started for bypassPermissions");
    for mode in [None, Some("auto"), Some("acceptEdits"), Some("manual"), Some("plan")] {
        let mut p = json!({"repo": l.repo, "harness": "claude", "profile_id": "system-claude", "prompt": "say hi", "title": format!("{mode:?}")});
        if let Some(m) = mode { p["permission_mode"] = json!(m); }
        let started = reply(d, "task.create", p);
        d.wait_done(&run_id(&started["result"]), 30);
    }
    let log = std::fs::read_to_string(&l.starts).unwrap();
    let launches: Vec<Vec<String>> = log.lines().filter_map(|line| line.split('\t').nth(1)).map(|a| serde_json::from_str(a).unwrap()).collect();
    assert_eq!(launches.len(), 5, "{log}");
    let modes: Vec<String> = launches.iter().map(|args| args.windows(2).find(|w| w[0] == "--permission-mode").map(|w| w[1].clone()).unwrap_or_default()).collect();
    assert_eq!(modes, ["auto", "auto", "acceptEdits", "default", "plan"], "each mode's own flag; none named is Auto");
    assert!(launches.iter().flatten().all(|a| !a.contains("bypassPermissions") && a != "--dangerously-skip-permissions"), "{launches:?}");
}

fn listed(d: &Daemon, id: &str) -> bool {
    d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().any(|a| a["id"] == id)
}

fn sign_in_removed(d: &Daemon, provider: &str) -> Value {
    let list = d.call("account.list", json!({}));
    list["providers"].as_array().unwrap().iter().find(|p| p["id"] == provider).unwrap()["computer_sign_in_removed"].clone()
}

/// Remove Account on this computer's sign-in: refused while an agent runs on it, then it leaves
/// every list, a restart does not add it back, a start that names no account goes on another one,
/// every use of it is refused in plain words, and Add Account brings it back.
#[test]
fn a_removed_computer_sign_in_stays_removed_until_it_is_added_back() {
    let mut l = lab();
    let other = l.account("personal", "Claude A");
    let old = run_id(&l.start("system-claude", "busy: 3")["result"]);
    l.d.wait_status(&old, |s| s == "running", 20);
    let busy = l.d.try_call("account.remove", json!({"id": "system-claude"})).unwrap_err();
    assert!(busy.contains("has active runs"), "{busy}");
    assert_eq!(settled(&l.d, &old)["status"], "completed");

    assert_eq!(l.d.call("account.remove", json!({"id": "system-claude"}))["removed"], "system-claude");
    assert!(!listed(&l.d, "system-claude"));
    assert_eq!(sign_in_removed(&l.d, "anthropic"), true);
    assert_eq!(sign_in_removed(&l.d, "openai"), false);
    for method in ["profile.list", "state"] {
        let text = l.d.call(method, json!({})).to_string();
        assert!(!text.contains("\"id\":\"system-claude\""), "{method} still lists it");
    }
    assert_eq!(l.d.runs().into_iter().find(|r| r["id"] == old.as_str()).unwrap()["profile_id"], "system-claude", "its run keeps its history");

    l.d.shutdown();
    l.d.spawn();
    assert!(!listed(&l.d, "system-claude"), "a restart does not add it back");
    assert!(listed(&l.d, "system-codex"), "the other sign-ins stay");

    // A start that names no account goes on another account of the tool.
    let picked = reply(&l.d, "task.create", json!({"repo": l.repo, "harness": "claude", "prompt": "say hi", "title": "say hi"}));
    let picked_run = run_id(&picked["result"]);
    assert_eq!(l.d.runs().into_iter().find(|r| r["id"] == picked_run.as_str()).unwrap()["profile_id"], other.as_str(), "{picked}");
    settled(&l.d, &picked_run);

    // Naming it, or writing to its old agent, is refused in plain words.
    let plain = "This computer's Claude sign-in was removed from Overseer. Add it again in Accounts, or choose another account.";
    for refused in [l.start("system-claude", "say hi"), reply(&l.d, "run.queue", json!({"run_id": old, "text": "again"}))] {
        assert_eq!(refused["error"]["code"], "account_unavailable", "{refused}");
        assert_eq!(refused["error"]["message"], plain);
    }
    for read in ["profile.status", "account.usage"] {
        assert_eq!(l.d.try_call(read, json!({"id": "system-claude"})).unwrap_err(), plain, "{read} reads nothing");
    }

    // With no other account that can be used, the start is refused the usual way.
    l.d.call("account.set_enabled", json!({"id": other, "enabled": false}));
    let none = reply(&l.d, "task.create", json!({"repo": l.repo, "harness": "claude", "prompt": "say hi", "title": "say hi"}));
    assert_eq!(none["error"]["code"], "account_off", "{none}");
    assert!(!none["error"]["message"].as_str().unwrap().contains("profile"), "{none}");
    l.d.call("account.set_enabled", json!({"id": other, "enabled": true}));

    // Add Account brings it back, once.
    let back = l.d.call("account.create", json!({"provider": "anthropic", "this_computer": true}));
    assert_eq!((back["account"]["id"].as_str(), back["group"].as_str()), (Some("system-claude"), Some("Personal")));
    assert!(listed(&l.d, "system-claude"));
    assert_eq!(sign_in_removed(&l.d, "anthropic"), false);
    let twice = l.d.try_call("account.create", json!({"provider": "anthropic", "this_computer": true})).unwrap_err();
    assert_eq!(twice, "This computer's Claude sign-in is already in Accounts");
    l.d.call("run.queue", json!({"run_id": old, "text": "again"}));
    until("its old agent goes on", 30, || turns(&l.d, &old) == 2);
    settled(&l.d, &old);
}

/// The owner's per-agent account list (the agent's account picker): ticks are the agent's own,
/// never the global switches, and Continuity picks only from them.
#[test]
fn an_agents_ticked_accounts_limit_where_continuity_sends_it() {
    let l = lab();
    let d = &l.d;
    d.call("auto.mode.set", json!({"enabled": false}));
    d.call("settings.set", json!({"values": {"enabled": true}}));
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    let c = l.account(&work, "Claude C");
    let one = l.start(&a, "write the API");
    let run = run_id(&one["result"]);
    d.wait_done(&run, 30);
    let task_id = one["result"]["task"]["id"].clone();
    assert!(l.task(&task_id)["allowed_accounts"].is_null(), "every account until the owner unticks one");
    // Unticking Claude B for this agent leaves B on for every other agent.
    let set = d.call("run.accounts.allow", json!({"run_id": run, "kind": "account", "id": b, "allowed": false}));
    assert!(!set["accounts"].as_array().unwrap().iter().any(|x| x == b.as_str()), "{set}");
    assert!(d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().any(|x| x["id"] == b.as_str() && x["enabled"] != false), "B stays on");
    let listed = l.task(&task_id)["allowed_accounts"].clone();
    assert!(listed.as_array().unwrap().iter().any(|x| x == c.as_str()) && !listed.as_array().unwrap().iter().any(|x| x == b.as_str()), "{listed}");
    // A usage limit: Continuity skips B and sends the next turn to C.
    std::fs::write(&l.mode, "ratelimit-reset").unwrap();
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    until("Overseer sent the next turn to Claude C", 30, || d.runs().into_iter().any(|r| r["id"] == run.as_str() && r["profile_id"] == c.as_str()));
    // Another agent still has every account.
    std::fs::write(&l.mode, "menubar").unwrap();
    let two = l.start(&b, "write the docs");
    let run2 = run_id(&two["result"]);
    assert_eq!(d.wait_done(&run2, 30)["profile_id"], b.as_str());
    assert!(l.task(&two["result"]["task"]["id"])["allowed_accounts"].is_null());
}

/// Unticking the account an agent is on never stops its turn: Overseer moves it at its next one.
/// The last account it can use can't be unticked.
#[test]
fn unticking_an_agents_account_moves_it_at_its_next_turn_and_the_last_one_stays() {
    let l = lab();
    let d = &l.d;
    d.call("auto.mode.set", json!({"enabled": false}));
    // Continuity off: the owner's untick moves it all the same.
    d.call("settings.set", json!({"values": {"enabled": false}}));
    let (work, a) = l.work_account();
    let b = l.account(&work, "Claude B");
    let created = l.start(&a, "busy: 3");
    let run = run_id(&created["result"]);
    let task_id = created["result"]["task"]["id"].clone();
    d.wait_status(&run, |s| s == "running", 20);
    // Personal unticked, then Claude A mid-turn: only Claude B is left.
    d.call("run.accounts.allow", json!({"run_id": run, "kind": "group", "id": "personal", "allowed": false}));
    let left = d.call("run.accounts.allow", json!({"run_id": run, "kind": "account", "id": a, "allowed": false}));
    assert_eq!(left["accounts"], json!([b]), "{left}");
    until("the running turn finished on Claude A", 30, || d.events(&run).iter().any(|e| e["kind"] == "turn_done"));
    // turn_done precedes process exit. The next turn can switch accounts only once the run is idle.
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    assert_eq!(d.runs().into_iter().find(|r| r["id"] == run.as_str()).unwrap()["profile_id"], a.as_str(), "never moved mid-turn");
    assert!(d.call("account.list", json!({}))["accounts"].as_array().unwrap().iter().any(|x| x["id"] == a.as_str() && x["enabled"] != false), "A stays on globally");
    // The last one can't be unticked: a typed refusal, and nothing changes.
    let refused = reply(d, "run.accounts.allow", json!({"run_id": run, "kind": "account", "id": b, "allowed": false}));
    assert_eq!((refused["error"]["code"].as_str(), refused["error"]["message"].as_str()), (Some("agent_needs_an_account"), Some("An agent needs at least one account")), "{refused}");
    let whole = reply(d, "run.accounts.allow", json!({"run_id": run, "kind": "group", "id": work, "allowed": false}));
    assert_eq!(whole["error"]["code"], "agent_needs_an_account", "{whole}");
    assert_eq!(l.task(&task_id)["allowed_accounts"], json!([b]));
    // Its next turn goes on Claude B, the same run, with the switch line saying the owner moved it.
    d.call("run.follow_up", json!({"run_id": run, "prompt": "say again"}));
    until("the next turn went on Claude B", 30, || turns(d, &run) == 2);
    let now = d.wait_done(&run, 30);
    assert_eq!(now["profile_id"], b.as_str());
    assert_eq!(d.runs().iter().filter(|r| r["task_id"] == task_id).count(), 1, "the same run: one thread");
    let line = d.events(&run).into_iter().rev().find(|e| e["kind"] == "account_switch").expect("the chat says the account changed");
    assert_eq!(line["payload"]["reason"], "owner", "{line}");
    // Ticking Claude A again: the agent stays on B until something moves it.
    d.call("run.accounts.allow", json!({"run_id": run, "kind": "account", "id": a, "allowed": true}));
    assert_eq!(l.task(&task_id)["allowed_accounts"], json!([b, a]));
}
