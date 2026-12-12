//! A job Overseer took on is carried through, and the chat tells the truth in order:
//! - a start that names a folder that is gone is refused to Overseer with what is valid, and is
//!   never a card; the corrected start goes out;
//! - a start that fails when it is carried out becomes a job: Overseer gets a follow-through turn
//!   and its corrected action goes out; the same typed failure twice is blocked, said once;
//! - a job outlives a restart of the daemon;
//! - a card is done only when every action went through, and a queued action goes out only after
//!   the turn of Overseer's that queued it has ended.
//!
//! Uses the SYNTHETIC Claude Code fixture (fixtures/fake-harness/claude-fixture.js); no model runs
//! and no account is used.
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const QUESTION: &str = "Fix the failing build in shop-api.";
const BLOCKED: &str = "I could not start Fix the build: ";

/// Two unrelated projects Overseer knows, and a chat whose first turn has ended.
struct World {
    _dir: tempfile::TempDir,
    root: PathBuf,
    api: PathBuf,
    web: PathBuf,
    mode_file: PathBuf,
    forced: PathBuf,
    d: Daemon,
}

/// Agents take the mode in the mode file; Overseer's own turns take the one in `forced`, when it
/// is there. Auto routing and check-ins are off, so every turn is one the test or a job caused.
fn world() -> World {
    let dir = tmp();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    let api = repo(&root.join("old/shop-api"));
    let web = unrelated(&root.join("web"));
    let mode_file = root.join("mode");
    let forced = root.join("overseer-mode");
    std::fs::write(&mode_file, "echo").unwrap();

    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", forced.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE"), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("repo.add", json!({"path": api}));
    d.call("repo.add", json!({"path": web}));

    d.call("overseer.send", json!({"text": QUESTION, "surface": "ctl", "harness": "claude"}));
    std::thread::sleep(Duration::from_millis(200));
    wait_overseer_idle(&d);
    World { _dir: dir, root, api, web, mode_file, forced, d }
}

/// A repository that shares nothing with the `repo` helper's: its own first commit.
fn unrelated(dir: &Path) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    std::fs::write(dir.join("catalog.txt"), "another project\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "another project"]);
    std::fs::canonicalize(dir).unwrap()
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

fn db(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

/// Overseer's propose from a turn started by `cause` (set the way a turn sets it), whole reply.
fn propose(d: &Daemon, cause: &str, actions: Value) -> Value {
    db(d).execute("UPDATE overseer_sessions SET last_cause=?1", [cause]).unwrap();
    let line = d.raw(format!("{}\n", json!({"id": 1, "method": "overseer.propose", "params": {"actions": actions, "source": "ctl"}})).as_bytes());
    serde_json::from_str(&line).unwrap()
}

fn start(repo: &Path) -> Value {
    json!({"action": "start", "repo": repo, "title": "Fix the build", "prompt": "Fix the failing build."})
}

fn yes(d: &Daemon, proposal: &Value) -> Value {
    d.call("overseer.answer", json!({"id": proposal, "yes": true}))
}

fn agent_ids(d: &Daemon) -> Vec<Value> {
    d.runs().iter().map(|r| r["id"].clone()).collect()
}

/// The folder a run's agent is filed under.
fn folder_of(d: &Daemon, run: &Value) -> String {
    db(d).query_row("SELECT t.repo_root FROM tasks t JOIN runs r ON r.task_id=t.id WHERE r.id=?1", [run["id"].as_str().unwrap()], |r| r.get(0)).unwrap()
}

/// The chat's one job: its id, state, typed failure, failures so far and the owner's words.
fn job(d: &Daemon) -> Option<(String, String, String, i64, String)> {
    use rusqlite::OptionalExtension;
    db(d).query_row("SELECT id, state, code, tries, asked FROM overseer_jobs", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).optional().unwrap()
}

fn job_is(d: &Daemon, state: &str) -> (String, String, String, i64, String) {
    until(&format!("the job is {state}"), 60, || job(d).filter(|j| j.1 == state))
}

fn turns_caused_by(d: &Daemon, cause: &str) -> i64 {
    db(d).query_row("SELECT COUNT(*) FROM overseer_turns WHERE cause=?1", [cause], |r| r.get(0)).unwrap()
}

/// What the daemon said of blocked jobs in the chat.
fn blocked_lines(d: &Daemon) -> Vec<String> {
    let all = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().cloned().unwrap_or_default();
    all.iter().filter_map(|m| m["text"].as_str()).filter(|text| text.starts_with(BLOCKED)).map(str::to_string).collect()
}

/// The owner's yes to a start whose folder went away after it was proposed: it fails when it is
/// carried out, with Overseer's own turns held at the fixture's gate from then on.
fn a_start_that_failed(w: &World) -> Value {
    let asked = propose(&w.d, "owner", json!([start(&w.api)]));
    assert_eq!(asked["result"]["state"], "open", "{asked}");
    std::fs::remove_dir_all(&w.api).unwrap();
    std::fs::write(&w.forced, "gated").unwrap();
    let answered = yes(&w.d, &asked["result"]["proposal"]);
    assert_eq!(answered["result"], format!("Not done: start failed: the project shop-api's folder is no longer at {}.", w.api.display()), "{answered}");
    asked["result"]["proposal"].clone()
}

fn open_the_gate(w: &World) {
    std::fs::write(format!("{}.gate", w.mode_file.display()), "").unwrap();
}

#[test]
fn a_start_naming_a_folder_that_is_gone_is_refused_with_what_is_valid_and_is_never_a_card() {
    let w = world();
    std::fs::remove_dir_all(&w.api).unwrap();
    let shown = || (session(&w.d)["cards"].as_array().map(Vec::len), session(&w.d)["proposals"].as_array().map(Vec::len), agent_ids(&w.d));
    let before = shown();

    let refused = propose(&w.d, "owner", json!([start(&w.api)]));
    assert_eq!(refused["error"]["code"], "project_folder_missing", "{refused}");
    let said = format!("the project shop-api's folder is no longer at {}. Projects an agent can start in: web ({}).", w.api.display(), w.web.display());
    assert_eq!(refused["error"]["message"], said.as_str(), "{refused}");
    let valid = &refused["error"]["data"]["valid"];
    let usable = valid["projects"].as_array().unwrap_or_else(|| panic!("{refused}"));
    assert_eq!(usable.len(), 1, "{refused}");
    assert_eq!((usable[0]["folder"].as_str(), usable[0]["state"].as_str()), (w.web.to_str(), Some("ready")), "{refused}");
    assert!(valid["accounts"].is_array(), "{refused}");
    assert_eq!(shown(), before, "nothing was proposed, queued or started");
    assert!(job(&w.d).is_none(), "a refusal is Overseer's to correct in the same turn, not a job");

    // Corrected from the valid list, by the project's id: it goes out where that project is.
    let corrected = json!({"action": "start", "project": usable[0]["id"], "title": "Fix the build", "prompt": "Fix the failing build."});
    let asked = propose(&w.d, "owner", json!([corrected]));
    assert_eq!(asked["result"]["state"], "open", "{asked}");
    let done = yes(&w.d, &asked["result"]["proposal"]);
    assert!(done["result"].as_str().unwrap().starts_with("Done: started Fix the build"), "{done}");
    let run = until("the agent", 20, || w.d.runs().into_iter().find(|x| !before.2.contains(&x["id"])));
    assert_eq!(folder_of(&w.d, &run), w.web.to_str().unwrap());
}

#[test]
fn a_start_naming_a_projects_old_folder_goes_out_where_the_project_is_now() {
    let w = world();
    let live = w.root.join("shop-api");
    std::fs::rename(&w.api, &live).unwrap();
    w.d.call("repo.add", json!({"path": live}));
    let before = agent_ids(&w.d);

    let asked = propose(&w.d, "owner", json!([start(&w.api)]));
    assert_eq!(asked["result"]["state"], "open", "{asked}");
    let open = session(&w.d)["proposals"].as_array().unwrap().iter().find(|p| p["id"] == asked["result"]["proposal"]).cloned().unwrap();
    assert_eq!(open["actions"][0]["repo"].as_str(), live.to_str(), "{open}");

    let done = yes(&w.d, &asked["result"]["proposal"]);
    assert!(done["result"].as_str().unwrap().starts_with("Done: started Fix the build"), "{done}");
    let run = until("the agent", 20, || w.d.runs().into_iter().find(|x| !before.contains(&x["id"])));
    assert_eq!(folder_of(&w.d, &run), live.to_str().unwrap());
}

#[test]
fn a_start_that_fails_gets_a_follow_through_turn_and_its_corrected_action_goes_out() {
    let w = world();
    let before = agent_ids(&w.d);
    a_start_that_failed(&w);

    // The job is Overseer's: a turn of its own, with the typed failure and what is valid now.
    let kept = job_is(&w.d, "turn");
    assert_eq!((kept.2.as_str(), kept.3, kept.4.as_str()), ("project_folder_missing", 1, QUESTION));
    until("its turn is under way", 30, || (turns_caused_by(&w.d, "follow_through") == 1 && session(&w.d)["run_status"] == "running").then_some(()));
    let run = session(&w.d)["run_id"].as_str().unwrap().to_string();
    let prompt: String = db(&w.d).query_row("SELECT prompt FROM turns WHERE run_id=?1 ORDER BY n DESC LIMIT 1", [&run], |r| r.get(0)).unwrap();
    assert!(prompt.contains("\"code\": \"project_folder_missing\"") && prompt.contains(w.web.to_str().unwrap()), "{prompt}");

    // Its second, different action is the same job: it goes out as the first one did, no new yes.
    let corrected = propose(&w.d, "follow_through", json!([start(&w.web)]));
    assert_eq!((&corrected["result"]["done"], &corrected["result"]["state"]), (&json!(true), &json!("yes")), "{corrected}");
    assert!(corrected["result"]["result"].as_str().unwrap().starts_with("Done: started Fix the build"), "{corrected}");
    let agent = until("the agent", 20, || w.d.runs().into_iter().find(|x| !before.contains(&x["id"])));
    assert_eq!(folder_of(&w.d, &agent), w.web.to_str().unwrap());
    assert_eq!(job_is(&w.d, "done").0, kept.0);

    // Done: no line about it, and no further turn.
    open_the_gate(&w);
    wait_overseer_idle(&w.d);
    std::thread::sleep(Duration::from_secs(4));
    assert!(blocked_lines(&w.d).is_empty(), "{:?}", blocked_lines(&w.d));
    assert_eq!(turns_caused_by(&w.d, "follow_through"), 1);
}

#[test]
fn the_same_typed_failure_twice_is_blocked_and_said_once_in_plain_words() {
    let w = world();
    let before = agent_ids(&w.d);
    a_start_that_failed(&w);
    let kept = job_is(&w.d, "turn");
    until("its turn is under way", 30, || (turns_caused_by(&w.d, "follow_through") == 1).then_some(()));

    // Another try at the same job, in another project whose folder goes away too.
    let again = propose(&w.d, "check_in", json!([start(&w.web)]));
    assert_eq!(again["result"]["state"], "open", "{again}");
    std::fs::remove_dir_all(&w.web).unwrap();
    yes(&w.d, &again["result"]["proposal"]);

    let blocked = job_is(&w.d, "blocked");
    assert_eq!((blocked.0.as_str(), blocked.2.as_str()), (kept.0.as_str(), "project_folder_missing"));
    let line = format!("{BLOCKED}the project web's folder is no longer at {}. Tell me where the project is now, or add its folder again.", w.web.display());
    assert_eq!(blocked_lines(&w.d), [line.clone()]);

    // Said once, and no turn is spent on it again.
    open_the_gate(&w);
    wait_overseer_idle(&w.d);
    std::thread::sleep(Duration::from_secs(4));
    assert_eq!(blocked_lines(&w.d), [line]);
    assert_eq!(turns_caused_by(&w.d, "follow_through"), 1);
    assert_eq!(agent_ids(&w.d), before, "no agent started");
}

#[test]
fn a_job_outlives_a_restart_of_the_daemon() {
    let mut w = world();
    a_start_that_failed(&w);
    let kept = job_is(&w.d, "turn");
    until("its turn is under way", 30, || (turns_caused_by(&w.d, "follow_through") == 1).then_some(()));

    let mut child = w.d.child.take().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    std::fs::write(&w.forced, "overseer").unwrap();
    open_the_gate(&w);
    w.d.spawn();

    // The same job, with the owner's words, gets its turn again.
    until("a follow-through turn after the restart", 90, || (turns_caused_by(&w.d, "follow_through") >= 2).then_some(()));
    let after = job(&w.d).expect("the job is kept");
    assert_eq!((after.0, after.2, after.4), (kept.0, kept.2, kept.4));
}

#[test]
fn a_card_is_done_only_when_every_action_went_through() {
    let w = world();
    let notes = json!({"action": "start", "repo": w.web, "title": "Update the notes", "prompt": "Update the release notes."});
    let asked = propose(&w.d, "owner", json!([start(&w.api), notes]));
    assert_eq!(asked["result"]["state"], "open", "{asked}");
    std::fs::remove_dir_all(&w.api).unwrap();

    let answered = yes(&w.d, &asked["result"]["proposal"]);
    let failure = format!("Partly done: start failed: the project shop-api's folder is no longer at {}; started Update the notes", w.api.display());
    assert!(answered["result"].as_str().unwrap().starts_with(&failure), "{answered}");
    let card = w.d.call("overseer.card", json!({"id": asked["result"]["proposal"]}));
    assert_eq!((card["state"].as_str(), card["outcome"].as_str()), (Some("yes"), Some("partly")), "{card}");
    let failed: Vec<&Value> = card["rows"].as_array().unwrap().iter().filter(|row| row["state"] == "failed").collect();
    assert_eq!(failed.len(), 1, "{card}");

    // Every action through: done. None through: not done.
    let all = propose(&w.d, "owner", json!([{"action": "start", "repo": w.web, "title": "Tidy the notes", "prompt": "Tidy the release notes."}]));
    yes(&w.d, &all["result"]["proposal"]);
    assert_eq!(w.d.call("overseer.card", json!({"id": all["result"]["proposal"]}))["outcome"], "done");

    let none = propose(&w.d, "owner", json!([{"action": "start", "repo": w.web, "title": "Check the notes", "prompt": "Check the release notes."}]));
    std::fs::remove_dir_all(&w.web).unwrap();
    yes(&w.d, &none["result"]["proposal"]);
    assert_eq!(w.d.call("overseer.card", json!({"id": none["result"]["proposal"]}))["outcome"], "not_done");
}

#[test]
fn a_queued_action_goes_out_only_after_the_turn_that_queued_it_has_ended() {
    let w = world();
    w.d.call("overseer.level", json!({"level": "steer"}));
    let before = agent_ids(&w.d);

    // Overseer's turn about the owner's words is still being written.
    std::fs::write(&w.forced, "gated").unwrap();
    w.d.call("overseer.send", json!({"text": "Yes, fix it in web.", "surface": "ctl"}));
    until("Overseer's turn is under way", 30, || (session(&w.d)["run_status"] == "running").then_some(()));
    let queued = propose(&w.d, "owner", json!([start(&w.web)]));
    assert_eq!(queued["result"]["state"], "settling", "{queued}");
    let state = || -> (String, Option<i64>) {
        db(&w.d).query_row("SELECT state, answered_ms FROM overseer_proposals WHERE id=?1", [queued["result"]["proposal"].as_str().unwrap()], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    };

    // Its window has passed, and it has not gone out: nothing can fail before Overseer said it is queued.
    std::thread::sleep(Duration::from_millis(3500));
    assert_eq!(state().0, "settling");
    assert_eq!(agent_ids(&w.d), before);

    open_the_gate(&w);
    wait_overseer_idle(&w.d);
    let went = until("the queued start went out", 30, || Some(state()).filter(|(state, _)| state == "yes"));
    let run = session(&w.d)["run_id"].as_str().unwrap().to_string();
    let turn_ended: i64 = db(&w.d).query_row("SELECT MAX(ended_ms) FROM turns WHERE run_id=?1", [&run], |r| r.get(0)).unwrap();
    assert!(went.1.unwrap() >= turn_ended, "carried out at {:?}, the turn ended at {turn_ended}", went.1);
    until("the agent", 20, || w.d.runs().into_iter().find(|x| !before.contains(&x["id"])));
}
