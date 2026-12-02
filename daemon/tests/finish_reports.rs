//! Every finish gets back to the owner, once. When an agent ends (done, failed or
//! stopped) the daemon owes a report, durably, and clears it only when the report is in Overseer's
//! conversation: written by Overseer's model when it can run, by the daemon (as Overseer, plainly)
//! when it cannot. Several ends together are one message; an agent the owner is looking at gets
//! none; a busy Overseer reports when its turn ends; a restart loses nothing and repeats nothing.
mod common;
use common::*;
use serde_json::{json, Value};
use std::io::Write;
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

fn fixture() -> String {
    repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string()
}

/// These tests start many fixture processes and wait on timing: one at a time.
fn heavy() -> std::sync::MutexGuard<'static, ()> {
    static HEAVY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    HEAVY.lock().unwrap_or_else(|e| e.into_inner())
}

/// A daemon whose Claude is the fixture; `forced` holds a mode for Overseer's own turns (empty or
/// missing: Overseer's fixture behaviour).
fn daemon(dir: &Path, extra: &[(&str, &str)]) -> Daemon {
    let mode = dir.join("mode");
    let forced = dir.join("overseer-mode");
    std::fs::write(&mode, "echo").unwrap();
    let (fixture, mode, forced) = (fixture(), mode.display().to_string(), forced.display().to_string());
    let mut env: Vec<(&str, &str)> = vec![("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_MODE_FILE", &mode), ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE", &forced), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE,FIXTURE_SLOW_MS")];
    env.extend_from_slice(extra);
    let d = Daemon::start(&env);
    sql(&d, "INSERT OR REPLACE INTO meta(key, value) VALUES('overseer.grace_ms', '500')");
    d
}

fn overseer_mode(dir: &Path, mode: &str) {
    std::fs::write(dir.join("overseer-mode"), mode).unwrap();
}

fn agent(d: &Daemon, dir: &Path, checkout: &Path, mode: &str, title: &str) -> String {
    std::fs::write(dir.join("mode"), mode).unwrap();
    run_id(&d.call("task.create", json!({"repo": checkout, "harness": "claude", "prompt": format!("do the {title} work"), "title": title})))
}

fn sql(d: &Daemon, statement: &str) -> String {
    let out = Command::new("sqlite3").args(["-cmd", ".timeout 5000"]).arg(d.home.path().join("overseer.sqlite")).arg(statement).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// The owed reports of one run: (state, how).
fn owed(d: &Daemon, run: &str) -> Vec<(String, String)> {
    sql(d, &format!("SELECT state || '|' || COALESCE(how,'') FROM owed_reports WHERE run_id='{run}' ORDER BY ended_ms"))
        .lines()
        .map(|l| {
            let (a, b) = l.split_once('|').unwrap();
            (a.to_string(), b.to_string())
        })
        .collect()
}

fn messages(d: &Daemon) -> Vec<Value> {
    d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().cloned().unwrap_or_default()
}

/// Overseer's messages that report this agent's end: its model's ("Report: …") or the daemon's
/// plain one (a `finish_report`).
fn reports_of(d: &Daemon, title: &str) -> Vec<Value> {
    messages(d)
        .into_iter()
        .filter(|m| m["source"] == "overseer" && m["text"].as_str().unwrap_or("").contains(title) && (m["card"]["kind"] == "finish_report" || m["text"].as_str().unwrap_or("").contains("Report:")))
        .collect()
}

fn wait_for(what: &str, secs: u64, mut ok: impl FnMut() -> bool, why: impl Fn() -> String) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < deadline, "{what}\n{}", why());
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn conversation(d: &Daemon) -> String {
    messages(d).iter().map(|m| format!("[{} {}] {}", m["source"], m["card"]["kind"], m["text"])).collect::<Vec<_>>().join("\n")
}

fn delivered(d: &Daemon, run: &str) -> bool {
    owed(d, run).iter().any(|(s, _)| s == "delivered")
}

fn wait_overseer_idle(d: &Daemon, secs: u64) {
    wait_for("Overseer's run did not finish", secs, || {
        let s = d.call("overseer.session", json!({}));
        !s["run_id"].is_null() && !["queued", "starting", "running", "waiting_for_user"].contains(&s["run_status"].as_str().unwrap_or(""))
    }, || conversation(d));
}

/// The owner has talked to Overseer once: its run exists and its model can answer.
fn talked(d: &Daemon) {
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(d, 40);
}

/// Done, failed and stopped agents are each reported once, by Overseer's model, in its own words;
/// nothing is reported twice however long the daemon keeps running.
#[test]
fn done_failed_and_stopped_agents_are_each_reported_once() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let d = daemon(r.path(), &[("FIXTURE_SLOW_MS", "20000")]);
    talked(&d);

    let done = agent(&d, r.path(), &checkout, "echo", "Alpha");
    assert_eq!(d.wait_done(&done, 30)["status"], "completed");
    wait_for("the done agent is reported", 40, || delivered(&d, &done), || conversation(&d));

    let failed = agent(&d, r.path(), &checkout, "ordinary-failure", "Bravo");
    assert_eq!(d.wait_done(&failed, 30)["status"], "failed");
    wait_for("the failed agent is reported", 60, || delivered(&d, &failed), || conversation(&d));

    let stopped = agent(&d, r.path(), &checkout, "slow", "Charlie");
    d.wait_status(&stopped, |s| s == "running", 30);
    std::thread::sleep(Duration::from_millis(500));
    d.call("run.interrupt", json!({"run_id": stopped}));
    assert_eq!(d.wait_done(&stopped, 30)["status"], "interrupted");
    wait_for("the stopped agent is reported", 60, || delivered(&d, &stopped), || conversation(&d));

    for (run, title, outcome) in [(&done, "Alpha", "finished"), (&failed, "Bravo", "failed"), (&stopped, "Charlie", "stopped")] {
        assert_eq!(owed(&d, run), vec![("delivered".to_string(), "overseer".to_string())], "{title}: by Overseer's model\n{}", conversation(&d));
        let said = reports_of(&d, title);
        assert_eq!(said.len(), 1, "{title} reported once\n{}", conversation(&d));
        assert!(said[0]["text"].as_str().unwrap().contains(&format!("{title} {outcome}.")), "{title} {outcome}: {}", said[0]);
    }
    // Long after: still once each.
    std::thread::sleep(Duration::from_secs(8));
    for title in ["Alpha", "Bravo", "Charlie"] {
        assert_eq!(reports_of(&d, title).len(), 1, "no duplicate for {title}\n{}", conversation(&d));
    }
}

/// Agents that end together are one message; an agent the owner is looking at when it ends gets
/// none (they saw it).
#[test]
fn ends_together_are_one_message_and_a_watched_agent_gets_none() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let d = daemon(r.path(), &[]);
    talked(&d);
    let before = messages(&d).len();

    let a = agent(&d, r.path(), &checkout, "echo", "Delta");
    let b = agent(&d, r.path(), &checkout, "echo", "Echo");
    let c = agent(&d, r.path(), &checkout, "echo", "Foxtrot");
    // The owner looks at Foxtrot in a focused window until it has ended.
    let mut looking = UnixStream::connect(d.socket()).unwrap();
    looking.write_all(format!("{}\n", json!({"id": 1, "method": "ui.focus", "params": {"run_id": c, "focused": true}})).as_bytes()).unwrap();
    for run in [&a, &b, &c] {
        assert_eq!(d.wait_done(run, 30)["status"], "completed");
    }
    wait_for("both reported", 40, || delivered(&d, &a) && delivered(&d, &b), || conversation(&d));
    wait_for("the watched one settled quietly", 20, || owed(&d, &c).iter().any(|(s, _)| s == "quiet"), || conversation(&d));
    let delta = reports_of(&d, "Delta");
    let echo = reports_of(&d, "Echo");
    assert_eq!((delta.len(), echo.len()), (1, 1), "{}", conversation(&d));
    assert_eq!(delta[0]["id"], echo[0]["id"], "one message for both\n{}", conversation(&d));
    assert!(reports_of(&d, "Foxtrot").is_empty(), "nothing for the agent the owner watched\n{}", conversation(&d));
    assert_eq!(owed(&d, &c), vec![("quiet".to_string(), "watched".to_string())]);
    drop(looking);
    std::thread::sleep(Duration::from_secs(6));
    let reports_now = messages(&d)[before..].iter().filter(|m| m["source"] == "overseer" && m["text"].as_str().unwrap_or("").contains("Report:")).count();
    assert_eq!(reports_now, 1, "one report message in all\n{}", conversation(&d));
}

/// An end while Overseer is busy with the owner's turn waits for it and is reported after it, by
/// Overseer's model, never dropped.
#[test]
fn an_end_while_overseer_is_busy_is_reported_after_its_turn() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let d = daemon(r.path(), &[("FIXTURE_SLOW_MS", "9000")]);
    talked(&d);
    overseer_mode(r.path(), "slow");
    d.call("overseer.send", json!({"text": "Think about the plan for a while", "surface": "ctl", "harness": "claude"}));
    wait_for("Overseer is busy", 20, || d.call("overseer.session", json!({}))["run_status"] == "running", || conversation(&d));
    overseer_mode(r.path(), "");
    let run = agent(&d, r.path(), &checkout, "echo", "Golf");
    assert_eq!(d.wait_done(&run, 30)["status"], "completed");
    // Due while Overseer is busy: owed, not lost and not written over its turn.
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(d.call("overseer.session", json!({}))["run_status"], "running", "still busy");
    assert!(reports_of(&d, "Golf").is_empty(), "nothing while busy\n{}", conversation(&d));
    assert_eq!(owed(&d, &run).first().map(|o| o.0.clone()).as_deref(), Some("owed"));
    wait_for("reported once the turn ended", 60, || delivered(&d, &run), || conversation(&d));
    assert_eq!(owed(&d, &run), vec![("delivered".to_string(), "overseer".to_string())]);
    let all = messages(&d);
    let slow = all.iter().position(|m| m["source"] == "overseer" && m["text"].as_str().unwrap_or("").starts_with("finished: ")).expect("the busy turn's answer");
    let report = all.iter().position(|m| m["source"] == "overseer" && m["text"].as_str().unwrap_or("").contains("Golf finished.")).expect("the report");
    assert!(report > slow, "after the busy turn\n{}", conversation(&d));
    assert_eq!(reports_of(&d, "Golf").len(), 1);
}

/// With no model to run, the daemon writes the report itself, as Overseer: before the owner's
/// first word, and when Overseer's turn fails (its sign-in expired, as).
#[test]
fn with_no_model_the_daemon_writes_a_plain_report() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let d = daemon(r.path(), &[]);
    // No Overseer run yet.
    let first = agent(&d, r.path(), &checkout, "echo", "Hotel");
    assert_eq!(d.wait_done(&first, 30)["status"], "completed");
    wait_for("reported plainly", 30, || delivered(&d, &first), || conversation(&d));
    assert_eq!(owed(&d, &first), vec![("delivered".to_string(), "no Overseer run yet".to_string())]);
    let said = reports_of(&d, "Hotel");
    assert_eq!(said.len(), 1, "{}", conversation(&d));
    assert_eq!(said[0]["card"]["kind"], "finish_report");
    let text = said[0]["text"].as_str().unwrap();
    assert!(text.starts_with("**Hotel** finished: ECHO") && text.ends_with("Nothing needed."), "{text}");

    // Overseer's turn fails: the report is still written, once.
    talked(&d);
    overseer_mode(r.path(), "auth");
    let second = agent(&d, r.path(), &checkout, "echo", "India");
    assert_eq!(d.wait_done(&second, 30)["status"], "completed");
    wait_for("reported after the failed turn", 60, || delivered(&d, &second), || conversation(&d));
    assert_eq!(owed(&d, &second), vec![("delivered".to_string(), "the turn wrote no report".to_string())], "{}", conversation(&d));
    assert_eq!(reports_of(&d, "India").len(), 1, "{}", conversation(&d));
    std::thread::sleep(Duration::from_secs(4));
    assert_eq!(reports_of(&d, "India").len(), 1, "once\n{}", conversation(&d));
    assert_eq!(reports_of(&d, "Hotel").len(), 1, "once\n{}", conversation(&d));
}

/// A restart between an end and its report loses nothing and repeats nothing: an owed report is
/// delivered after the restart; an end whose event the daemon never handled is found by the
/// sweep; a report turn the restart cut short is written plainly.
#[test]
fn a_restart_between_an_end_and_its_report_delivers_it_once() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mut d = daemon(r.path(), &[]);
    talked(&d);
    // A long grace: the reports are still owed when the daemon goes down.
    sql(&d, "INSERT OR REPLACE INTO meta(key, value) VALUES('overseer.grace_ms', '4000')");
    let owed_one = agent(&d, r.path(), &checkout, "echo", "Juliet");
    let missed = agent(&d, r.path(), &checkout, "echo", "Kilo");
    for run in [&owed_one, &missed] {
        assert_eq!(d.wait_done(run, 30)["status"], "completed");
    }
    wait_for("owed", 10, || owed(&d, &owed_one).len() == 1 && owed(&d, &missed).len() == 1, || conversation(&d));
    // Kilo's end as if its event never reached the session loop.
    sql(&d, &format!("DELETE FROM owed_reports WHERE run_id='{missed}'"));
    d.kill9();
    d.spawn();
    wait_for("both reported after the restart", 60, || delivered(&d, &owed_one) && delivered(&d, &missed), || conversation(&d));
    for (run, title) in [(&owed_one, "Juliet"), (&missed, "Kilo")] {
        assert_eq!(owed(&d, run).len(), 1, "{title}: one owed report");
        assert_eq!(reports_of(&d, title).len(), 1, "{title} once\n{}", conversation(&d));
    }

    // A report turn the restart cut short (its harness gone with the daemon, its words never
    // written): written plainly, once.
    let cut = agent(&d, r.path(), &checkout, "echo", "Lima");
    assert_eq!(d.wait_done(&cut, 30)["status"], "completed");
    wait_for("owed", 10, || owed(&d, &cut).len() == 1, || conversation(&d));
    d.kill9();
    sql(&d, &format!("UPDATE owed_reports SET state='turn', turn_ms=CAST(strftime('%s','now') AS INTEGER)*1000 WHERE run_id='{cut}'"));
    d.spawn();
    wait_for("reported after the cut turn", 60, || delivered(&d, &cut), || conversation(&d));
    assert_eq!(owed(&d, &cut), vec![("delivered".to_string(), "the turn wrote no report".to_string())], "{}", conversation(&d));
    std::thread::sleep(Duration::from_secs(4));
    assert_eq!(reports_of(&d, "Lima").len(), 1, "once\n{}", conversation(&d));
    for title in ["Juliet", "Kilo"] {
        assert_eq!(reports_of(&d, title).len(), 1, "{title} still once\n{}", conversation(&d));
    }
}
