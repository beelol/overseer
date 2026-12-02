//! AC-225 global goal authority. Synthetic daemon home; no provider turn or owner account.
mod common;
use common::{repo, Daemon};
use serde_json::json;
use std::time::{Duration, Instant};

fn due(daemon: &Daemon) -> Option<(i64, i64, i64)> {
    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    use rusqlite::OptionalExtension;
    db.query_row(
        "SELECT revision,due_seq,checked_seq FROM overseer_global_goal_due WHERE id=1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .unwrap()
}

fn goal_turns(daemon: &Daemon) -> i64 {
    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    db.query_row(
        "SELECT COUNT(*) FROM overseer_turns WHERE cause='goal'",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

/// By the one bubbling rule (daemon/src/overseer/bubbling.rs) a waiting
/// permission's Notice is its card in Overseer's chat, drawn by the app with Allow once / Deny: the
/// daemon adds no "needs" line or yes/no proposal of its own for it, before or after a restart.
fn assert_no_relay_of_its_own(daemon: &Daemon, run_id: &str) {
    let session = daemon.call("overseer.session", json!({}));
    let relayed: Vec<&serde_json::Value> = session["messages"].as_array().unwrap().iter()
        .filter(|m| m["card"]["kind"] == "needs" && m["card"]["agent"] == run_id).collect();
    assert!(relayed.is_empty(), "no relay of its own for the waiting permission: {relayed:?}");
    let proposed: Vec<&serde_json::Value> = session["proposals"].as_array().unwrap().iter()
        .filter(|p| p["cause"] == "needs" && p["actions"].as_array().is_some_and(|a| a.iter().any(|x| x["action"] == "permission" && x["agent"] == run_id))).collect();
    assert!(proposed.is_empty(), "no proposal of its own for the waiting permission: {proposed:?}");
}

#[test]
fn global_goal_holds_only_from_its_native_checker_turn() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "two-completed"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE",
        ),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    for name in ["first", "second"] {
        let created = daemon.generic(
            &checkout,
            "current",
            "/bin/sh",
            &["-c", &format!("printf '{name}\\n' > {name}.txt")],
        );
        daemon.wait_done(created["run"]["id"].as_str().unwrap(), 30);
    }
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "fixture Overseer owner turn did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "Both fixture agents finished.");
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "done" {
            assert_eq!(goal["checks"].as_array().unwrap().len(), 1);
            assert_eq!(goal["checks"][0]["result"], "holds");
            assert!(goal["checks"][0]["evidence"]
                .as_str()
                .unwrap()
                .contains("completed"));
            assert_eq!(goal_turns(&daemon), 1);
            let overseer = daemon.call("overseer.session", json!({}))["run_id"]
                .as_str()
                .unwrap()
                .to_string();
            let token = common::native_capability(&daemon, &overseer);
            let late = daemon.try_call(
                "overseer.tool",
                json!({"token":token,"name":"goal_check",
                "arguments":{"revision":1,"result":"holds","reason":"late result",
                    "evidence":"late evidence"}}),
            );
            assert!(
                late.is_err() || late.as_ref().is_ok_and(|r| r["is_error"] == true),
                "a completed native turn cannot submit a second goal result: {late:?}"
            );
            assert_eq!(daemon.call("goal.get", json!({"target":"overseer"})), goal);
            return;
        }
        assert!(
            Instant::now() < deadline,
            "native checker did not finish the global goal: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn review_two_agents_goal(restart_pending:bool) {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let gate = tempfile::tempdir().unwrap();
    let mut environment=vec![
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "review-two"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_REVIEW_GATE", gate.path().to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_REVIEW_GATE",
        ),
    ];
    if restart_pending {
        std::fs::write(gate.path().join("release"),"allow initial check").unwrap();
        environment.push(("OVERSEER_TEST_NET","1"));
        environment.push(("OVERSEER_TEST_GOAL_LAUNCH_GATE",gate.path().to_str().unwrap()));
    }
    let mut daemon=Daemon::start(&environment);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let first = daemon.generic(
        &checkout,
        "current",
        "/bin/sh",
        &["-c", "printf 'first\\n' > first.txt; test \"$(cat first.txt)\" = first && printf 'PASS:first\\n'"],
    );
    daemon.wait_done(first["run"]["id"].as_str().unwrap(), 30);
    let second = daemon.generic(
        &checkout,
        "current",
        "/bin/sh",
        &["-c", &format!(
            "while [ ! -e '{}' ]; do sleep 0.05; done; printf 'second\\n' > second.txt; test \"$(cat second.txt)\" = second && printf 'PASS:second\\n'",
            gate.path().join("release-agent").display()
        )],
    );
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "Both fixture agents finished and reviewed.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !gate.path().join("first-check-read").exists() {
        assert!(Instant::now() < deadline, "first review turn never read agent work");
        std::thread::sleep(Duration::from_millis(50));
    }
    if restart_pending {
        std::fs::remove_file(gate.path().join("release")).unwrap();
        std::fs::remove_file(gate.path().join("claimed")).unwrap();
    }
    std::fs::write(gate.path().join("release-agent"), "go").unwrap();
    daemon.wait_done(second["run"]["id"].as_str().unwrap(), 30);
    std::fs::write(gate.path().join("release-check"), "go").unwrap();
    if restart_pending {
        let deadline=Instant::now()+Duration::from_secs(20);
        while !gate.path().join("claimed").exists() {
            assert!(Instant::now()<deadline,"second due check never reached pre-turn claim");
            std::thread::sleep(Duration::from_millis(25));
        }
        assert_eq!(goal_turns(&daemon),1,"next due check must not have started yet");
        let before=daemon.call("goal.get",json!({"target":"overseer"}));
        assert_eq!(before["checks"].as_array().unwrap().len(),1);
        assert_eq!(before["checks"][0]["result"],"not_yet");
        daemon.kill9();
        std::fs::write(gate.path().join("release"),"admit recovered due check").unwrap();
        daemon.spawn();
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "done" {
            let checks = goal["checks"].as_array().unwrap();
            assert_eq!(checks.len(), 2, "one incomplete and one complete review: {goal}");
            assert_eq!(checks[0]["result"], "not_yet");
            assert_eq!(checks[1]["result"], "holds");
            assert_eq!(goal_turns(&daemon), 2);
            let evidence = checks[1]["evidence"].as_str().unwrap();
            for required in ["first.txt", "second.txt", "PASS:first", "PASS:second"] {
                assert!(evidence.contains(required), "missing {required} from review: {evidence}");
            }
            let session = daemon.call("overseer.session", json!({}));
            let reports: Vec<_> = session["messages"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|message| message["text"].as_str().is_some_and(|text| text.starts_with("Goal complete:")))
                .collect();
            assert_eq!(reports.len(), 1, "one durable terminal report: {session}");
            for required in ["first.txt", "second.txt", "PASS:first", "PASS:second"] {
                assert!(reports[0]["text"].as_str().unwrap().contains(required), "report omitted {required}: {}", reports[0]);
            }
            let report_id = goal["report_message_id"].as_str().unwrap();
            assert_eq!(reports[0]["id"], report_id);
            daemon.kill9();
            daemon.spawn();
            std::thread::sleep(Duration::from_millis(800));
            let restarted = daemon.call("overseer.session", json!({}));
            assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["report_message_id"], report_id);
            assert_eq!(restarted["messages"].as_array().unwrap().iter().filter(|m| m["id"] == report_id).count(), 1);
            assert_eq!(goal_turns(&daemon), 2, "terminal goal must not restart a paid turn");
            return;
        }
        assert!(Instant::now() < deadline, "reviewed goal did not finish: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_reviews_two_agents_work_across_counted_turns() {
    review_two_agents_goal(false);
}

#[test]
fn ac290_global_due_check_recovers_once_after_restart_without_cap_change() {
    review_two_agents_goal(true);
}

fn wait_overseer_checker_end(daemon: &Daemon) -> serde_json::Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if matches!(session["run_status"].as_str(), Some("completed" | "failed" | "interrupted")) {
            return session;
        }
        assert!(Instant::now() < deadline, "Overseer checker did not finish: {session}");
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn active_global_checker_owner_boundary(clear:bool) {
    let fixture=common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode=tempfile::NamedTempFile::new().unwrap();std::fs::write(mode.path(),"overseer").unwrap();
    let gate=tempfile::tempdir().unwrap();
    let mut daemon=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1"),
        ("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE",mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_PROPOSE_GATE_DIR",gate.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE,CLAUDE_FIXTURE_PROPOSE_GATE_DIR")]);
    daemon.call("overseer.send",json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline=Instant::now()+Duration::from_secs(30);
    let run=loop {
        let session=daemon.call("overseer.session",json!({}));
        if session["run_status"]=="completed" {break session["run_id"].as_str().unwrap().to_string();}
        assert!(Instant::now()<deadline,"owner turn did not finish");
        std::thread::sleep(Duration::from_millis(25));
    };
    std::fs::write(mode.path(),"overseer-gated-propose").unwrap();
    std::fs::write(gate.path().join("calls.json"),json!([{"tool":"goal_check","arguments":{
        "revision":1,"result":"not_yet","reason":"Fixture work is incomplete.","evidence":"Actual fixture check is incomplete."}}]).to_string()).unwrap();
    let proposal=propose_read_goal(&daemon,"The fixture work is complete.");
    daemon.call("overseer.answer",json!({"id":proposal["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline=Instant::now()+Duration::from_secs(20);
    while !gate.path().join("reached").exists() {
        assert!(Instant::now()<deadline,"active goal checker never reached its native tool gate");
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(goal_turns(&daemon),1);
    if clear {
        let cleared=daemon.call("goal.clear",json!({"target":"overseer","revision":1}));
        assert_eq!(cleared["state"],"cleared");assert_eq!(cleared["reason"],"Cleared by the owner.");
        std::fs::write(gate.path().join("release"),"submit obsolete checker call").unwrap();
        let deadline=Instant::now()+Duration::from_secs(20);
        loop {
            if let Ok(bytes)=std::fs::read(gate.path().join("replies.json")) {
                if let Ok(replies)=serde_json::from_slice::<serde_json::Value>(&bytes) {
                    assert_eq!(replies[0]["isError"],true,"Clear must withdraw native checker authority: {replies}");break;
                }
            }
            assert!(Instant::now()<deadline,"obsolete checker call never returned");
            std::thread::sleep(Duration::from_millis(25));
        }
    } else {
        daemon.call("run.interrupt",json!({"run_id":run}));
        assert_eq!(wait_overseer_checker_end(&daemon)["run_status"],"interrupted");
        assert!(daemon.events(&run).iter().any(|e|e["kind"]=="interrupt_requested"));
    }
    let expected=if clear {"cleared"} else {"paused"};
    let deadline=Instant::now()+Duration::from_secs(20);
    while daemon.call("goal.get",json!({"target":"overseer"}))["state"]!=expected {
        assert!(Instant::now()<deadline,"owner boundary did not settle the global goal");
        std::thread::sleep(Duration::from_millis(25));
    }
    wait_overseer_checker_end(&daemon);daemon.kill9();daemon.spawn();
    let deadline=Instant::now()+Duration::from_millis(1200);
    loop {
        let goal=daemon.call("goal.get",json!({"target":"overseer"}));
        assert_eq!(goal["state"],expected);
        assert_eq!(goal["reason"],if clear {"Cleared by the owner."} else {"Overseer finished a check turn without a bound goal answer."});
        assert!(goal["checks"].as_array().unwrap().is_empty());
        assert_eq!(goal_turns(&daemon),1,"owner Stop/Clear cannot be reinterpreted as nonblocking completion");
        assert_eq!(daemon.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),2);
        if clear {assert!(due(&daemon).is_none());}
        if Instant::now()>=deadline {break;}
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn ac290_global_active_owner_stop_suppresses_checker_after_restart() {
    active_global_checker_owner_boundary(false);
}

#[test]
fn ac290_global_active_clear_withdraws_checker_authority_after_restart() {
    active_global_checker_owner_boundary(true);
}

#[test]
fn global_goal_waits_for_approved_agent_action_then_reviews_its_work() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let marker = tempfile::NamedTempFile::new().unwrap();
    std::fs::remove_file(marker.path()).unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "approve-message"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER", marker.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'followup\\n' > followup.txt; printf 'PASS:followup\\n'; else printf 'initial\\n' > initial.txt; fi"]);
    let agent_id = agent["run"]["id"].as_str().unwrap().to_string();
    daemon.wait_done(&agent_id, 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "The fixture agent's followup work is reviewed.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(15);
    let action_id = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        let session = daemon.call("overseer.session", json!({}));
        let pending = session["proposals"].as_array().unwrap().iter()
            .find(|p| p["cause"] == "goal" && p["state"] == "open");
        if let Some(pending) = pending.filter(|_| goal["checks"].as_array().is_some_and(|checks| checks.len() == 1)) {
            assert_eq!(goal["state"], "waiting_on_you", "goal should wait for its own action: {goal}");
            assert_eq!(goal_turns(&daemon), 1);
            break pending["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < deadline, "goal never proposed a useful agent action: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    };
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(goal_turns(&daemon), 1, "pending approval must not burn another goal turn");
    assert_eq!(daemon.call("overseer.session", json!({}))["proposals"].as_array().unwrap().len(), 1);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(goal_turns(&daemon), 1, "restart must keep waiting for the same approval");
    daemon.call("overseer.answer", json!({"id":action_id,"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "done" {
            assert_eq!(goal_turns(&daemon), 2, "one recheck after useful work");
            assert_eq!(goal["checks"][0]["result"], "not_yet");
            assert_eq!(goal["checks"][1]["result"], "holds");
            let evidence = goal["checks"][1]["evidence"].as_str().unwrap();
            assert!(evidence.contains("followup.txt") && evidence.contains("PASS:followup"), "review omitted real work: {evidence}");
            return;
        }
        assert!(Instant::now() < deadline, "approved action did not complete the goal: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_quiet_action_runs_at_steer_and_auto_without_extra_checks() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    for level in ["steer", "auto"] {
        let mode = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(mode.path(), "overseer").unwrap();
        let marker = tempfile::NamedTempFile::new().unwrap();
        std::fs::remove_file(marker.path()).unwrap();
        let daemon = Daemon::start(&[
            ("OVERSEER_TEST_AUTO_DISABLED", "1"),
            ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
            ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
            ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "approve-message"),
            ("CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER", marker.path().to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER"),
        ]);
        let checkout = repo(&daemon.home.path().join("owned-repo"));
        let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
            "if [ -e initial.txt ]; then printf 'followup\\n' > followup.txt; printf 'PASS:followup\\n'; else printf 'initial\\n' > initial.txt; fi"]);
        daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
        daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
        let deadline = Instant::now() + Duration::from_secs(30);
        while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
            assert!(Instant::now() < deadline, "owner turn did not finish at {level}");
            std::thread::sleep(Duration::from_millis(50));
        }
        daemon.call("overseer.level", json!({"level":level}));
        let proposed = propose_read_goal(&daemon, "The fixture agent's followup work is reviewed.");
        if level == "steer" {
            assert_eq!(proposed["state"], "open");
            daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
        } else {
            assert_eq!(proposed["state"], "settling");
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let goal = daemon.try_call("goal.get", json!({"target":"overseer"}));
            if let Ok(ref goal) = goal {
                if goal["state"] == "done" {
                    assert_eq!(goal_turns(&daemon), 2, "one action turn, one review turn at {level}");
                    assert!(goal["checks"][1]["evidence"].as_str().unwrap().contains("PASS:followup"));
                    assert!(daemon.call("overseer.session", json!({}))["proposals"].as_array().unwrap().is_empty(), "quiet action should not wait for an owner yes at {level}");
                    break;
                }
            }
            assert!(Instant::now() < deadline, "quiet goal action failed at {level}: {goal:?}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

#[test]
fn global_goal_real_agent_work_resets_no_progress_then_stops_when_idle() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let marker = tempfile::NamedTempFile::new().unwrap();
    std::fs::remove_file(marker.path()).unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "progress-reset"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER", marker.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then sleep 1; printf 'useful work\\n' > progress.txt; printf 'PASS:progress\\n'; else printf 'initial\\n' > initial.txt; fi"]);
    let agent_id = agent["run"]["id"].as_str().unwrap();
    daemon.wait_done(agent_id, 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    daemon.call("overseer.level", json!({"level":"steer"}));
    let proposed = propose_read_goal(&daemon, "The fixture condition eventually holds.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "stuck" {
            let checks = goal["checks"].as_array().unwrap();
            assert_eq!(checks.len(), 5, "real work should reset the repeated-reason count: {goal}");
            assert_eq!(checks[2]["no_progress_streak"], 1, "the first check after agent work should reset the count: {goal}");
            assert_eq!(checks[4]["no_progress_streak"], 3);
            assert_eq!(goal_turns(&daemon), 5);
            assert_eq!(std::fs::read_to_string(checkout.join("progress.txt")).unwrap(), "useful work\n");
            let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
            let observed: i64 = db.query_row(
                "SELECT COUNT(*) FROM overseer_global_goal_progress WHERE revision=1 AND changed=1",
                [], |row| row.get(0),
            ).unwrap();
            assert_eq!(observed, 1, "the generic turn's actual tree change should be recorded once");
            return;
        }
        assert!(Instant::now() < deadline, "progress did not reset then stop: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_fast_generic_turn_records_progress_before_goal_settlement() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let marker = tempfile::NamedTempFile::new().unwrap();
    std::fs::remove_file(marker.path()).unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "progress-reset"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER", marker.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'useful work\\n' > progress.txt; else printf 'initial\\n' > initial.txt; fi"]);
    daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    daemon.call("overseer.level", json!({"level":"steer"}));
    let proposed = propose_read_goal(&daemon, "The fixture condition eventually holds.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "stuck" {
            let checks = goal["checks"].as_array().unwrap();
            let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
            let observed: i64 = db.query_row(
                "SELECT COUNT(*) FROM overseer_global_goal_progress WHERE revision=1 AND changed=1",
                [], |row| row.get(0),
            ).unwrap();
            let diagnostic: Vec<String> = db.prepare("SELECT turn_id || ':' || event_seq || ':' || changed FROM overseer_global_goal_progress").unwrap()
                .query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
            assert!(checks.len() >= 4, "fast real work must prevent a false three-check stop: {goal}; progress rows: {diagnostic:?}");
            assert_eq!(checks.last().unwrap()["no_progress_streak"], 3);
            assert_eq!(observed, 1, "a fast generic turn's tree change must be recorded once");
            let (recorded_seq, terminal_seq): (i64, i64) = db.query_row(
                "SELECT gp.event_seq,
                    (SELECT MIN(e.seq) FROM events e WHERE e.run_id=t.run_id AND e.kind='status'
                     AND json_extract(e.payload,'$.status')='completed' AND e.seq >
                       (SELECT b.seq FROM events b WHERE b.run_id=t.run_id AND b.kind='turn_started'
                        AND json_extract(b.payload,'$.turn.id')=t.id))
                 FROM overseer_global_goal_progress gp JOIN turns t ON t.id=gp.turn_id
                 WHERE gp.changed=1", [], |row| Ok((row.get(0)?,row.get(1)?))).unwrap();
            assert_eq!(recorded_seq, terminal_seq, "progress must be bound to the turn's terminal event");
            assert_eq!(std::fs::read_to_string(checkout.join("progress.txt")).unwrap(), "useful work\n");
            return;
        }
        assert!(Instant::now() < deadline, "fast generic work was not counted: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_auto_cannot_take_a_confirm_action() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "confirm-denied"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c", "printf 'done\\n' > fixture-agent.txt"]);
    let agent_id = agent["run"]["id"].as_str().unwrap();
    daemon.wait_done(agent_id, 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    daemon.call("overseer.level", json!({"level":"auto"}));
    let proposed = propose_read_goal(&daemon, "The fixture agent is archived only when I ask.");
    assert_eq!(proposed["state"], "settling");
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        if let Ok(goal) = daemon.try_call("goal.get", json!({"target":"overseer"})) {
            if goal["state"] == "waiting_on_you" {
                assert_eq!(goal_turns(&daemon), 1);
                let session = daemon.call("overseer.session", json!({}));
                assert!(session["proposals"].as_array().unwrap().is_empty(), "Confirm action must be refused before proposal: {session}");
                assert_eq!(session["messages"].as_array().unwrap().iter()
                    .filter(|message| message["card"]["kind"] == "needs" && message["card"]["state"] == "asked")
                    .count(), 1);
                let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
                let archived: Option<i64> = db.query_row("SELECT archived_ms FROM tasks WHERE id=?1", [agent["task"]["id"].as_str().unwrap()], |row| row.get(0)).unwrap();
                assert!(archived.is_none(), "Auto goal archived an agent without owner request");
                std::thread::sleep(Duration::from_millis(800));
                assert_eq!(goal_turns(&daemon), 1, "owner-blocked goal should not self-start again");
                return;
            }
        }
        assert!(Instant::now() < deadline, "Auto goal did not refuse its Confirm action");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn replacing_global_goal_stales_its_unanswered_action() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let marker = tempfile::NamedTempFile::new().unwrap();
    std::fs::remove_file(marker.path()).unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "approve-message"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER", marker.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_ACTION_MARKER"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'followup\\n' > followup.txt; else printf 'initial\\n' > initial.txt; fi"]);
    daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "The fixture agent's followup work is reviewed.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(15);
    let old_action = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        let session = daemon.call("overseer.session", json!({}));
        if goal["state"] == "waiting_on_you" {
            let proposal = session["proposals"].as_array().unwrap().iter().find(|p| p["cause"] == "goal").unwrap();
            break proposal["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < deadline, "first goal did not await its action: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    };
    daemon.call("overseer.send", json!({"text":"Change the goal now.","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "replacement owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let replacement = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"Wait for my own answer.","check":{"kind":"owner"}}]}));
    daemon.call("overseer.answer", json!({"id":replacement["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["revision"], 2);
    let answered = daemon.call("overseer.answer", json!({"id":old_action,"yes":true,"surface":"ctl","by":"owner"}));
    assert_eq!(answered["state"], "stale", "old goal action must not apply to replacement: {answered}");
    assert!(!checkout.join("followup.txt").exists(), "old action restarted the fixture agent");
}

#[test]
fn global_goal_not_yet_rechecks_then_stops_after_three_unchanged_results() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "not-yet"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE",
        ),
    ]);
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "owner fixture turn did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "Both fixture agents finished and reviewed.");
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(35);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "stuck" {
            assert_eq!(goal_turns(&daemon), 3);
            assert_eq!(goal["checks"].as_array().unwrap().len(), 3);
            assert!(goal["reason"].as_str().unwrap().contains("no progress"));
            let session = daemon.call("overseer.session", json!({}));
            let reports: Vec<_> = session["messages"].as_array().unwrap().iter()
                .filter(|message| message["text"].as_str().is_some_and(|text| text.starts_with("Goal stopped:")))
                .collect();
            assert_eq!(reports.len(), 1, "stuck goal needs one owner-visible report: {session}");
            assert!(reports[0]["text"].as_str().unwrap().contains("no progress"));
            std::thread::sleep(Duration::from_millis(800));
            assert_eq!(
                goal_turns(&daemon),
                3,
                "stuck goal started another paid turn"
            );
            return;
        }
        assert!(
            Instant::now() < deadline,
            "three unchanged checks did not stop the goal: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_needs_owner_asks_once_and_waits_for_exact_answer() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "needs-owner"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE",
        ),
    ]);
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "owner fixture turn did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "The fixture question is answered.");
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(15);
    let waiting = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "waiting_on_you" {
            break goal;
        }
        assert!(
            Instant::now() < deadline,
            "goal did not wait for the owner: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    let turn = waiting["checks"][0]["checker_turn_id"].as_str().unwrap();
    let revision = waiting["revision"].as_i64().unwrap();
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(
        goal_turns(&daemon),
        1,
        "waiting goal launched another check"
    );
    let session = daemon.call("overseer.session", json!({}));
    let cards: Vec<_> = session["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|message| {
            message["card"]["kind"] == "needs"
                && message["card"]["goal_revision"] == revision
                && message["card"]["checker_turn_id"] == turn
        })
        .collect();
    assert_eq!(cards.len(), 1, "one exact Needs-you card: {session}");
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(
        goal_turns(&daemon),
        1,
        "restart launched a turn while waiting"
    );
    let after_restart = daemon.call("overseer.session", json!({}));
    assert_eq!(
        after_restart["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|message| message["card"]["kind"] == "needs"
                && message["card"]["goal_revision"] == revision
                && message["card"]["checker_turn_id"] == turn)
            .count(),
        1,
        "restart duplicated or lost the exact Needs-you card"
    );
    assert!(daemon
        .try_call(
            "goal.answer",
            json!({"target":"overseer","revision":revision,
        "checker_turn_id":"wrong","answer":"holds","reason":"Owner checked."})
        )
        .is_err());
    let resumed = daemon.call(
        "goal.answer",
        json!({"target":"overseer","revision":revision,
        "checker_turn_id":turn,"answer":"not_yet","reason":"Try the owner-approved next step."}),
    );
    assert_eq!(resumed["state"], "working");
    let after_direction = daemon.call("overseer.session", json!({}));
    assert!(after_direction["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|message| message["card"]["checker_turn_id"] == turn
            && message["card"]["state"] == "continued"));
    assert!(daemon
        .try_call(
            "goal.answer",
            json!({"target":"overseer","revision":revision,
        "checker_turn_id":turn,"answer":"holds","reason":"Owner checked."})
        )
        .is_err());
    let deadline = Instant::now() + Duration::from_secs(15);
    let next = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "waiting_on_you" && goal["checks"].as_array().unwrap().len() >= 3 {
            break goal;
        }
        assert!(
            Instant::now() < deadline,
            "owner direction did not resume the goal: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    let next_turn = next["checks"][2]["checker_turn_id"].as_str().unwrap();
    assert_ne!(next_turn, turn);
    let done = daemon.call(
        "goal.answer",
        json!({"target":"overseer","revision":revision,
        "checker_turn_id":next_turn,"answer":"holds","reason":"Owner checked."}),
    );
    assert_eq!(done["state"], "done");
    let after_done = daemon.call("overseer.session", json!({}));
    assert!(after_done["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|message| message["card"]["checker_turn_id"] == next_turn
            && message["card"]["state"] == "answered"));
    daemon.call(
        "overseer.send",
        json!({"text":"Set a second fixture goal.",
        "surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "second owner turn did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let replacement = propose_read_goal(&daemon, "A second fixture question is answered.");
    daemon.call(
        "overseer.answer",
        json!({"id":replacement["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(12);
    let second = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["revision"] == 2 && goal["state"] == "waiting_on_you" {
            break goal;
        }
        assert!(
            Instant::now() < deadline,
            "second goal did not wait: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    let second_turn = second["checks"][0]["checker_turn_id"].as_str().unwrap();
    daemon.call("goal.clear", json!({"target":"overseer","revision":2}));
    let cleared = daemon.call("overseer.session", json!({}));
    assert!(cleared["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|message| message["card"]["checker_turn_id"] == second_turn
            && message["card"]["state"] == "cleared"));
}

#[test]
fn global_goal_keeps_reachable_part_working_beside_exact_pending_permission() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "partial-permission"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    std::fs::write(mode.path(), "permission").unwrap();
    let permission = daemon.call("task.create", json!({"repo":checkout,
        "harness":"claude","prompt":"Write the permission part", "title":"Permission part"}));
    let permission_id = permission["run"]["id"].as_str().unwrap().to_string();
    let waiting = daemon.wait_status(&permission_id, |status| status == "waiting_for_user", 30);
    let request_id = waiting["attention"]["request_id"].as_str().unwrap().to_string();
    assert_eq!(waiting["attention"]["kind"], "permission");

    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'reachable\\n' > reachable.txt; printf 'PASS:reachable\\n'; else printf 'initial\\n' > initial.txt; fi"]);
    daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
    std::fs::write(mode.path(), "overseer").unwrap();
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let condition = "Write the permission part and finish the independent reachable part.";
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":condition,"check":{"kind":"read"},"parts":[
                {"id":"permission","condition":"Write the permission part","run_id":permission_id},
                {"id":"reachable","condition":"Finish the independent reachable part"}
            ]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    let action_id = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        let session = daemon.call("overseer.session", json!({}));
        let action = session["proposals"].as_array().unwrap().iter()
            .find(|p| p["cause"] == "goal" && p["state"] == "open");
        if let Some(action) = action.filter(|_| goal["parts"][0]["state"] == "blocked") {
            assert_eq!(goal["condition"], condition);
            assert_eq!(goal["parts"][0]["need"]["run_id"], permission_id);
            assert_eq!(goal["parts"][0]["need"]["request_id"], request_id);
            assert_eq!(goal["parts"][1]["state"], "active");
            break action["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < deadline, "no partition and reachable action: {goal} / {session}");
        std::thread::sleep(Duration::from_millis(50));
    };
    daemon.kill9();
    daemon.spawn();
    let before = goal_turns(&daemon);
    daemon.call("overseer.answer", json!({"id":action_id,"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    let partial = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "partial" { break goal; }
        assert!(Instant::now() < deadline, "reachable work did not finish: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(partial["condition"], condition);
    assert_eq!(partial["parts"][0]["state"], "blocked");
    assert_eq!(partial["parts"][1]["state"], "done");
    assert!(goal_turns(&daemon) > before, "reachable work had no later check");
    let turns = goal_turns(&daemon);
    let unrelated = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "printf 'unrelated\\n' > unrelated.txt"]);
    daemon.wait_done(unrelated["run"]["id"].as_str().unwrap(), 30);
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(goal_turns(&daemon), turns, "unrelated agent end reawakened a partial goal");
    // The exact permission still waits for the owner, and Overseer's chat relays nothing of its own.
    assert_eq!(daemon.run(&permission_id)["attention"]["request_id"], request_id);
    assert_no_relay_of_its_own(&daemon, &permission_id);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(goal_turns(&daemon), turns, "partial goal retried the blocked part");
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["state"], "partial");
    daemon.call("run.permission", json!({"run_id":permission_id,"request_id":request_id,
        "allow":true,"message":"Owner approved the exact pending write."}));
    daemon.wait_done(&permission_id, 30);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "done" {
            assert_eq!(goal["condition"], condition);
            assert_eq!(goal["parts"][0]["state"], "done");
            assert_eq!(goal["parts"][1]["state"], "done");
            assert_eq!(goal_turns(&daemon), turns + 1, "only the resumed part needed one check");
            assert!(goal["checks"].as_array().unwrap().last().unwrap()["evidence"]
                .as_str().unwrap().contains("perm.txt"), "resumed part lacked work evidence: {goal}");
            break;
        }
        assert!(Instant::now() < deadline, "answer did not resume only the blocked part: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_recovers_allowed_permission_event_after_crash_before_session_hook() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let gate = tempfile::tempdir().unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_NET", "1"),
        ("OVERSEER_TEST_GOAL_PERMISSION_EVENT_GATE", gate.path().to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "partial-permission"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    std::fs::write(mode.path(), "permission").unwrap();
    let permission = daemon.call("task.create", json!({"repo":checkout,
        "harness":"claude","prompt":"Write the permission part", "title":"Permission part"}));
    let permission_id = permission["run"]["id"].as_str().unwrap().to_string();
    let permission_workspace = std::path::PathBuf::from(permission["workspace"]["path"].as_str().unwrap());
    let waiting = daemon.wait_status(&permission_id, |status| status == "waiting_for_user", 30);
    let request_id = waiting["attention"]["request_id"].as_str().unwrap().to_string();
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'reachable\\n' > reachable.txt; printf 'PASS:reachable\\n'; else printf 'initial\\n' > initial.txt; fi"]);
    daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
    std::fs::write(mode.path(), "overseer").unwrap();
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let condition = "Write the permission part and finish the independent reachable part.";
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":condition,"check":{"kind":"read"},"parts":[
                {"id":"permission","condition":"Write the permission part","run_id":permission_id},
                {"id":"reachable","condition":"Finish the independent reachable part"}
            ]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    let action_id = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        let session = daemon.call("overseer.session", json!({}));
        let action = session["proposals"].as_array().unwrap().iter()
            .find(|p| p["cause"] == "goal" && p["state"] == "open");
        if let Some(action) = action.filter(|_| goal["parts"][0]["state"] == "blocked") {
            break action["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < deadline, "no partition and reachable action: {goal} / {session}");
        std::thread::sleep(Duration::from_millis(50));
    };
    daemon.call("overseer.answer", json!({"id":action_id,"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("goal.get", json!({"target":"overseer"}))["state"] != "partial" {
        assert!(Instant::now() < deadline, "reachable work did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let turns = goal_turns(&daemon);
    daemon.call("run.permission", json!({"run_id":permission_id,"request_id":request_id,
        "allow":true,"message":"Owner approved the exact pending write."}));
    let deadline = Instant::now() + Duration::from_secs(10);
    while !gate.path().join("reached").exists() {
        assert!(Instant::now() < deadline, "session did not reach durable answer event gate");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["state"], "partial");
    daemon.kill9();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !permission_workspace.join("perm.txt").exists() {
        assert!(Instant::now() < deadline, "allowed native permission did not finish during downtime");
        std::thread::sleep(Duration::from_millis(20));
    }
    daemon.env.retain(|(key, _)| key != "OVERSEER_TEST_GOAL_PERMISSION_EVENT_GATE");
    daemon.spawn();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "done" {
            assert_eq!(goal["condition"], condition);
            assert_eq!(goal["parts"][0]["state"], "done");
            assert_eq!(goal["parts"][1]["state"], "done");
            break;
        }
        assert!(Instant::now() < deadline, "durable allowed event did not resume exact part: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(goal_turns(&daemon), turns + 1, "one resumed check suffices");
    // Allowed while the daemon was down: nothing about it was relayed into Overseer's chat.
    assert_no_relay_of_its_own(&daemon, &permission_id);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(goal_turns(&daemon), turns + 1, "second restart duplicated a goal check");
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["state"], "done");
}

#[test]
fn owner_revision_durably_removes_only_the_approved_blocked_goal_part() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "partial-permission"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    std::fs::write(mode.path(), "permission").unwrap();
    let permission = daemon.call("task.create", json!({"repo":checkout,
        "harness":"claude","prompt":"Write the permission part", "title":"Permission part"}));
    let permission_id = permission["run"]["id"].as_str().unwrap().to_string();
    let waiting = daemon.wait_status(&permission_id, |status| status == "waiting_for_user", 30);
    let request_id = waiting["attention"]["request_id"].as_str().unwrap().to_string();
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'reachable\\n' > reachable.txt; printf 'PASS:reachable\\n'; else printf 'initial\\n' > initial.txt; fi"]);
    daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
    std::fs::write(mode.path(), "overseer").unwrap();
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let original = "Write the permission part and finish the independent reachable part.";
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":original,"check":{"kind":"read"},"parts":[
                {"id":"permission","condition":"Write the permission part","run_id":permission_id},
                {"id":"reachable","condition":"Finish the independent reachable part"}
            ]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    let action_id = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        let session = daemon.call("overseer.session", json!({}));
        let action = session["proposals"].as_array().unwrap().iter()
            .find(|p| p["cause"] == "goal" && p["state"] == "open");
        if let Some(action) = action.filter(|_| goal["parts"][0]["state"] == "blocked") {
            break action["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < deadline, "no partition and reachable action: {goal} / {session}");
        std::thread::sleep(Duration::from_millis(50));
    };
    daemon.call("overseer.answer", json!({"id":action_id,"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    let partial = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "partial" { break goal; }
        assert!(Instant::now() < deadline, "reachable part did not finish: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(partial["condition"], original);
    assert_eq!(partial["parts"][0]["need"]["request_id"], request_id);
    let old_turns = goal_turns(&daemon);
    daemon.call("overseer.send", json!({"text":"Revise the goal to only require the reachable part.",
        "surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "revision owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let revised_condition = "The independent reachable part is complete.";
    let replacement = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":revised_condition,"check":{"kind":"read"},"parts":[
                {"id":"reachable","condition":"Finish the independent reachable part"}
            ]}]}));
    let before_yes = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(before_yes["revision"], 1);
    assert_eq!(before_yes["condition"], original);
    assert_eq!(before_yes["parts"], partial["parts"]);
    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    daemon.call("overseer.answer", json!({"id":replacement["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let revised = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(revised["revision"], 2);
    assert_eq!(revised["condition"], revised_condition);
    assert_eq!(revised["parts"].as_array().unwrap().len(), 1);
    assert_eq!(revised["parts"][0]["id"], "reachable");
    let (prior_raw, next_raw, removed, proposal_id, approved_by, approved_ms): (String,String,String,String,String,i64) = db.query_row(
        "SELECT prior_content,new_content,removed_part_ids,proposal_id,approved_by,approved_ms FROM overseer_global_goal_revisions WHERE revision=2",
        [], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?))).unwrap();
    let prior: serde_json::Value = serde_json::from_str(&prior_raw).unwrap();
    let next: serde_json::Value = serde_json::from_str(&next_raw).unwrap();
    assert_eq!(prior["condition"], original);
    assert_eq!(prior["parts"][0]["state"], "blocked");
    assert_eq!(prior["parts"][0]["need"]["request_id"], request_id);
    assert!(prior["parts"][0]["reason"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(prior["parts"][0]["evidence"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(next["condition"], revised_condition);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&removed).unwrap(), json!(["permission"]));
    assert_eq!(proposal_id, replacement["proposal"]);
    assert_eq!(approved_by, "owner");
    assert!(approved_ms > 0);
    let _ = daemon.try_call("overseer.answer", json!({"id":replacement["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    assert_eq!(db.query_row("SELECT COUNT(*) FROM overseer_global_goal_revisions WHERE revision=2", [], |row| row.get::<_,i64>(0)).unwrap(), 1);
    assert_eq!(daemon.run(&permission_id)["status"], "waiting_for_user");
    assert_eq!(daemon.run(&permission_id)["attention"]["request_id"], request_id);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["condition"], revised_condition);
    assert_eq!(db.query_row("SELECT COUNT(*) FROM overseer_global_goal_revisions WHERE revision=2", [], |row| row.get::<_,i64>(0)).unwrap(), 1);
    assert_eq!(daemon.run(&permission_id)["attention"]["request_id"], request_id);
    assert_no_relay_of_its_own(&daemon, &permission_id);
    assert!(goal_turns(&daemon) <= old_turns + 1, "old blocked part was retried");
}

#[test]
fn owner_revision_recovers_after_commit_before_goal_event() {
    let gate = tempfile::tempdir().unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_NET", "1"),
        (
            "OVERSEER_TEST_GOAL_REVISION_COMMIT_CRASH",
            gate.path().to_str().unwrap(),
        ),
    ]);
    daemon.call("overseer.session", json!({}));
    let original_condition = "Finish the reachable and owner-only parts.";
    let original = daemon.call(
        "overseer.propose",
        json!({"source":"fixture-conversation","actions":[{
            "action":"goal","op":"set","target":"overseer",
            "condition":original_condition,"check":{"kind":"read"},"parts":[
                {"id":"owner-only","condition":"Complete the owner-only part"},
                {"id":"reachable","condition":"Complete the reachable part"}
            ]
        }]}),
    );
    daemon.call(
        "overseer.answer",
        json!({"id":original["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );

    // Freeze the already-qualified AC-293 partial shape so this fixture exercises only
    // the replacement transaction and its post-commit publication boundary.
    let mut partial = daemon.call("goal.get", json!({"target":"overseer"}));
    partial["state"] = json!("partial");
    partial["reason"] = json!("Reachable work finished; the owner-only part still needs you.");
    partial["parts"][0]["state"] = json!("blocked");
    partial["parts"][0]["reason"] = json!("Only the owner can provide this dependency.");
    partial["parts"][0]["evidence"] = json!("The required owner input is unavailable.");
    partial["parts"][1]["state"] = json!("done");
    partial["parts"][1]["reason"] = json!("The independent work is complete.");
    {
        let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
        db.execute(
            "UPDATE overseer_global_goal SET content=?1 WHERE id=1 AND revision=1",
            [serde_json::to_string(&partial).unwrap()],
        )
        .unwrap();
    }

    let revised_condition = "The reachable part is complete.";
    let replacement = daemon.call(
        "overseer.propose",
        json!({"source":"fixture-conversation","actions":[{
            "action":"goal","op":"set","target":"overseer",
            "condition":revised_condition,"check":{"kind":"read"},"parts":[
                {"id":"reachable","condition":"Complete the reachable part"}
            ]
        }]}),
    );
    std::fs::write(gate.path().join("armed"), "crash after commit").unwrap();
    let answer = daemon.try_call(
        "overseer.answer",
        json!({"id":replacement["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    assert!(answer.is_err(), "the fixture must kill the daemon before the answer returns: {answer:?}");
    daemon.kill9();
    assert_eq!(
        std::fs::read_to_string(gate.path().join("reached")).unwrap(),
        "2",
        "the fixture must reach the exact committed replacement revision"
    );

    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    let (revision, current): (i64, String) = db
        .query_row(
            "SELECT revision,content FROM overseer_global_goal WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(revision, 2, "the replacement must commit before the crash");
    let current: serde_json::Value = serde_json::from_str(&current).unwrap();
    assert_eq!(current["condition"], revised_condition);
    assert_eq!(current["parts"].as_array().unwrap().len(), 1);
    assert_eq!(current["parts"][0]["id"], "reachable");
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM overseer_global_goal_revisions WHERE revision=2 AND proposal_id=?1",
            [replacement["proposal"].as_str().unwrap()],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        1
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM events WHERE kind='goal_set' AND json_extract(payload,'$.revision')=2",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        0,
        "the crash seam must be before goal_set publication"
    );
    drop(db);

    daemon
        .env
        .retain(|(key, _)| key != "OVERSEER_TEST_GOAL_REVISION_COMMIT_CRASH");
    daemon.spawn();
    let recovered = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(recovered["revision"], 2);
    assert_eq!(recovered["condition"], revised_condition);
    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    let (state, result): (String, String) = db
        .query_row(
            "SELECT state,result FROM overseer_proposals WHERE id=?1",
            [replacement["proposal"].as_str().unwrap()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(state, "yes", "a committed replacement is not unfinished");
    assert!(
        result.contains(revised_condition) && !result.contains("Ask again"),
        "recovered proposal must accurately report its committed effect: {result}"
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM overseer_global_goal_revisions WHERE revision=2",
            [],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        1
    );
    drop(db);
    assert!(
        daemon
            .try_call(
                "overseer.answer",
                json!({"id":replacement["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
            )
            .is_err(),
        "replaying the owner answer must not execute the revision again"
    );
}

#[test]
fn global_goal_rejects_a_permission_on_an_unapproved_agent() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "partial-permission-forged"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    std::fs::write(mode.path(), "permission").unwrap();
    let permission = daemon.call("task.create", json!({"repo":checkout,
        "harness":"claude","prompt":"Write the permission part", "title":"Permission part"}));
    let permission_id = permission["run"]["id"].as_str().unwrap().to_string();
    daemon.wait_status(&permission_id, |status| status == "waiting_for_user", 30);
    let agent = daemon.generic(&checkout, "current", "/bin/sh", &["-c", "printf 'initial\\n' > initial.txt; : reachable.txt"]);
    daemon.wait_done(agent["run"]["id"].as_str().unwrap(), 30);
    std::fs::write(mode.path(), "overseer").unwrap();
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"Both parts hold", "check":{"kind":"read"}, "parts":[
                {"id":"permission","condition":"Write the permission part","run_id":permission_id},
                {"id":"reachable","condition":"Finish reachable.txt"}
            ]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["checks"].as_array().is_some_and(|checks| !checks.is_empty()) {
            assert_eq!(goal["parts"][0]["state"], "active", "forged blocker was accepted: {goal}");
            assert!(goal["checks"][0]["evidence"].as_str().unwrap().contains("Forged blocker refused"), "{goal}");
            return;
        }
        assert!(Instant::now() < deadline, "forged blocker was not checked: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_sets_aside_a_daemon_verified_unavailable_dependency_and_finishes_reachable_work() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    let catalog = tempfile::NamedTempFile::new().unwrap();
    let unavailable_root = tempfile::tempdir().unwrap();
    let missing = unavailable_root.path().join("missing-sdk");
    std::fs::write(mode.path(), "overseer").unwrap();
    std::fs::write(catalog.path(), r#"{"version":1,"dependencies":[]}"#).unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "partial-unavailable-dependency"),
        ("OVERSEER_GLOBAL_GOAL_DEPENDENCY_CATALOG", catalog.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let dependency = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "printf 'missing-sdk unavailable\\n'; exit 2"]);
    let dependency_id = dependency["run"]["id"].as_str().unwrap().to_string();
    daemon.wait_status(&dependency_id, |status| status == "failed", 30);
    let reachable = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "if [ -e initial.txt ]; then printf 'reachable\\n' > reachable.txt; printf 'PASS:reachable\\n'; else printf 'initial\\n' > initial.txt; fi"]);
    daemon.wait_done(reachable["run"]["id"].as_str().unwrap(), 30);
    std::fs::write(mode.path(), "overseer").unwrap();
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let condition = "Use the fixture SDK and finish the independent reachable part.";
    std::fs::write(catalog.path(), serde_json::to_vec(&json!({"version":1,"dependencies":[{
        "id":"fixture-sdk","classification":"owner_provided","daemon_remedy":"none",
        "revision":1,"part_id":"dependency","run_id":dependency_id,
        "probe":{"kind":"path_exists","path":missing}
    }]})).unwrap()).unwrap();
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":condition,"check":{"kind":"read"},"parts":[
                {"id":"dependency","condition":"Use the fixture SDK","run_id":dependency_id,
                    "dependency_id":"fixture-sdk"},
                {"id":"reachable","condition":"Finish the independent reachable part"}
            ]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    let action_id = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        assert_ne!(goal["state"], "paused", "dependency authority was refused: {goal}");
        let session = daemon.call("overseer.session", json!({}));
        let action = session["proposals"].as_array().unwrap().iter()
            .find(|p| p["cause"] == "goal" && p["state"] == "open");
        if let Some(action) = action.filter(|_| goal["parts"][0]["state"] == "blocked") {
            assert_eq!(goal["condition"], condition);
            assert_eq!(goal["parts"][0]["need"]["run_id"], dependency_id);
            assert_eq!(goal["parts"][0]["need"]["dependency_id"], "fixture-sdk");
            assert_eq!(goal["parts"][1]["state"], "active");
            break action["id"].as_str().unwrap().to_string();
        }
        assert!(Instant::now() < deadline, "no verified partition and reachable action: {goal} / {session}");
        std::thread::sleep(Duration::from_millis(50));
    };
    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    assert_eq!(db.query_row("SELECT COUNT(*) FROM overseer_global_goal_blocker_diagnoses",
        [], |row| row.get::<_,i64>(0)).unwrap(), 1);
    drop(db);
    std::fs::write(catalog.path(), r#"{"version":1,"dependencies":[]}"#).unwrap();
    daemon.kill9();
    daemon.spawn();
    let before = goal_turns(&daemon);
    daemon.call("overseer.answer", json!({"id":action_id,"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    let partial = loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "partial" { break goal; }
        assert!(Instant::now() < deadline, "reachable work did not finish: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(partial["condition"], condition);
    assert_eq!(partial["parts"][0]["state"], "blocked");
    assert_eq!(partial["parts"][1]["state"], "done");
    assert!(goal_turns(&daemon) > before, "reachable work had no later check");
    let turns = goal_turns(&daemon);
    let session = daemon.call("overseer.session", json!({}));
    assert_eq!(session["messages"].as_array().unwrap().iter().filter(|m|
        m["card"]["kind"] == "needs" && m["card"]["goal_revision"] == 1
            && m["card"]["part_id"] == "dependency").count(), 1);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(goal_turns(&daemon), turns, "partial goal retried the blocked dependency");
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["state"], "partial");
}

#[test]
fn one_unavailable_dependency_waits_once_without_retrying() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    let catalog = tempfile::NamedTempFile::new().unwrap();
    let unavailable_root = tempfile::tempdir().unwrap();
    let missing = unavailable_root.path().join("missing-sdk");
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "unavailable-dependency-single"),
        ("OVERSEER_GLOBAL_GOAL_DEPENDENCY_CATALOG", catalog.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let dependency = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "printf 'missing-sdk unavailable\\n'; exit 2"]);
    let dependency_id = dependency["run"]["id"].as_str().unwrap().to_string();
    daemon.wait_status(&dependency_id, |status| status == "failed", 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    std::fs::write(catalog.path(), serde_json::to_vec(&json!({"version":1,"dependencies":[{
        "id":"fixture-sdk","classification":"owner_provided","daemon_remedy":"none",
        "revision":1,"part_id":"dependency","run_id":dependency_id,
        "probe":{"kind":"path_exists","path":missing}
    }]})).unwrap()).unwrap();
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"Use the fixture SDK.","check":{"kind":"read"},"parts":[
                {"id":"dependency","condition":"Use the fixture SDK","run_id":dependency_id,
                    "dependency_id":"fixture-sdk"}]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "waiting_on_you" {
            assert_eq!(goal["parts"][0]["state"], "blocked");
            break;
        }
        assert!(Instant::now() < deadline, "one dependency goal never waited: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(goal_turns(&daemon), 1);
    let session = daemon.call("overseer.session", json!({}));
    assert_eq!(session["messages"].as_array().unwrap().iter().filter(|message|
        message["card"]["kind"] == "needs" && message["card"]["part_id"] == "dependency").count(), 1);
    std::fs::write(catalog.path(), r#"{"version":1,"dependencies":[]}"#).unwrap();
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(goal_turns(&daemon), 1, "one unavailable dependency retried after restart");
    let session = daemon.call("overseer.session", json!({}));
    assert_eq!(session["messages"].as_array().unwrap().iter().filter(|message|
        message["card"]["kind"] == "needs" && message["card"]["part_id"] == "dependency").count(), 1);
}

#[test]
fn present_catalog_dependency_cannot_be_set_aside_by_checker_claim() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    let catalog = tempfile::NamedTempFile::new().unwrap();
    let available_root = tempfile::tempdir().unwrap();
    let present = available_root.path().join("missing-sdk");
    std::fs::write(&present, "available").unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "unavailable-dependency-single"),
        ("OVERSEER_GLOBAL_GOAL_DEPENDENCY_CATALOG", catalog.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    let dependency = daemon.generic(&checkout, "current", "/bin/sh", &["-c",
        "printf 'missing-sdk unavailable\\n'; exit 2"]);
    let dependency_id = dependency["run"]["id"].as_str().unwrap().to_string();
    daemon.wait_status(&dependency_id, |status| status == "failed", 30);
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    std::fs::write(catalog.path(), serde_json::to_vec(&json!({"version":1,"dependencies":[{
        "id":"fixture-sdk","classification":"owner_provided","daemon_remedy":"none",
        "revision":1,"part_id":"dependency","run_id":dependency_id,
        "probe":{"kind":"path_exists","path":present}
    }]})).unwrap()).unwrap();
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"Use the fixture SDK.","check":{"kind":"read"},"parts":[
                {"id":"dependency","condition":"Use the fixture SDK","run_id":dependency_id,
                    "dependency_id":"fixture-sdk"}]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "paused" {
            assert_eq!(goal["parts"][0]["state"], "active");
            break;
        }
        assert!(Instant::now() < deadline, "present dependency claim did not settle: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
    let db = rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    assert_eq!(db.query_row("SELECT COUNT(*) FROM overseer_global_goal_blocker_diagnoses",
        [], |row| row.get::<_,i64>(0)).unwrap(), 0);
    let session = daemon.call("overseer.session", json!({}));
    assert_eq!(session["messages"].as_array().unwrap().iter().filter(|message|
        message["card"]["kind"] == "needs" && message["card"]["part_id"] == "dependency").count(), 0);
}

#[test]
fn global_goal_with_only_one_owner_blocked_part_spends_no_more_turns() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "partial-permission-single"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    std::fs::write(mode.path(), "permission").unwrap();
    let permission = daemon.call("task.create", json!({"repo":checkout,
        "harness":"claude","prompt":"Write the permission part", "title":"Permission part"}));
    let permission_id = permission["run"]["id"].as_str().unwrap().to_string();
    daemon.wait_status(&permission_id, |status| status == "waiting_for_user", 30);
    std::fs::write(mode.path(), "overseer").unwrap();
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = daemon.call("overseer.propose", json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"The permission part holds", "check":{"kind":"read"}, "parts":[
                {"id":"permission","condition":"Write the permission part","run_id":permission_id}
            ]}]}));
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "waiting_on_you" {
            assert_eq!(goal["parts"][0]["state"], "blocked");
            break;
        }
        assert!(Instant::now() < deadline, "one-part goal never paused: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(goal_turns(&daemon), 1);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(goal_turns(&daemon), 1, "one blocked part retried after restart");
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"}))["condition"],
        "The permission part holds");
    // The one part's permission still waits for the owner, and Overseer's chat relays nothing of its own.
    assert_eq!(daemon.run(&permission_id)["status"], "waiting_for_user");
    assert_eq!(daemon.run(&permission_id)["attention"]["kind"], "permission");
    assert_no_relay_of_its_own(&daemon, &permission_id);
}

#[test]
fn global_goal_launches_one_bound_check_and_does_not_retry_missing_answer() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let path = fixture.to_str().unwrap();
    let mode_path = mode.path().to_str().unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", path),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_path),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE",
        ),
    ]);
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    let run = loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break session["run_id"].as_str().unwrap().to_string();
        }
        assert!(
            Instant::now() < deadline,
            "fixture Overseer did not finish its owner turn: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    let proposed = propose_read_goal(&daemon, "Both fixture agents finished and reviewed.");
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if goal_turns(&daemon) == 1 {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the durable due goal launched no check turn"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "goal checker did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let turns = daemon.call("run.turns", json!({"run_id":run}));
    assert_eq!(turns.as_array().unwrap().len(), 2);
    assert_eq!(
        daemon.call("overseer.session", json!({}))["usage"]["turns_today"],
        1,
        "the goal check counts in Overseer's existing daily self-start limit"
    );
    assert!(turns[1]["prompt"]
        .as_str()
        .unwrap()
        .contains("Both fixture agents finished and reviewed."));
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "paused" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "missing bound read result did not pause the goal: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(
        goal_turns(&daemon),
        1,
        "restart did not replay the failed checker"
    );
}

#[test]
fn global_goal_restarts_a_claim_that_never_started_a_turn() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let gate = tempfile::tempdir().unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_NET", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "two-completed"),
        ("OVERSEER_TEST_GOAL_LAUNCH_GATE", gate.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    for name in ["first", "second"] {
        let created = daemon.generic(&checkout, "current", "/bin/sh", &["-c", &format!("printf '{name}\\n' > {name}.txt")]);
        daemon.wait_done(created["run"]["id"].as_str().unwrap(), 30);
    }
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "Both fixture agents finished.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !gate.path().join("claimed").exists() {
        assert!(Instant::now() < deadline, "goal check was never claimed");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(goal_turns(&daemon), 0, "the gate is before a paid turn starts");
    daemon.kill9();
    std::fs::write(gate.path().join("release"), "go").unwrap();
    daemon.spawn();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "done" {
            assert_eq!(goal_turns(&daemon), 1, "one and only one paid check turn");
            assert_eq!(goal["checks"].as_array().unwrap().len(), 1);
            return;
        }
        assert!(Instant::now() < deadline, "safe pre-turn claim did not recover: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_does_not_replay_an_ambiguous_started_turn() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let gate = tempfile::tempdir().unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_NET", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "two-completed"),
        ("OVERSEER_TEST_GOAL_BOUND_GATE", gate.path().to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE"),
    ]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    for name in ["first", "second"] {
        let created = daemon.generic(&checkout, "current", "/bin/sh", &["-c", &format!("printf '{name}\\n' > {name}.txt")]);
        daemon.wait_done(created["run"]["id"].as_str().unwrap(), 30);
    }
    daemon.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "Both fixture agents finished.");
    daemon.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !gate.path().join("started").exists() {
        assert!(Instant::now() < deadline, "goal turn was never started");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(goal_turns(&daemon), 1, "the gate is after a paid turn starts");
    daemon.kill9();
    std::fs::write(gate.path().join("release"), "go").unwrap();
    daemon.spawn();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "paused" {
            assert!(goal["reason"].as_str().unwrap().contains("may have started"));
            std::thread::sleep(Duration::from_millis(800));
            assert_eq!(goal_turns(&daemon), 1, "ambiguous check must not replay a paid turn");
            return;
        }
        assert!(Instant::now() < deadline, "ambiguous check did not pause: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_due_survives_restart_and_coalesces_agent_turn_end() {
    let mut daemon = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let checkout = repo(&daemon.home.path().join("owned-repo"));
    daemon.call("overseer.session", json!({}));
    let proposed = propose_read_goal(&daemon, "The fixture agents are reviewed.");
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],
        "yes":true,"surface":"ctl","by":"owner"}),
    );
    let initial = due(&daemon).expect("one initial due check");
    assert_eq!(initial.0, 1);
    assert!(initial.1 > initial.2);
    let created = daemon.generic(
        &checkout,
        "current",
        "/bin/sh",
        &["-c", "printf 'done\\n' > result.txt"],
    );
    let run = created["run"]["id"].as_str().unwrap();
    daemon.wait_done(run, 30);
    let deadline = Instant::now() + Duration::from_secs(4);
    let advanced = loop {
        let now = due(&daemon).unwrap();
        if now.1 > initial.1 {
            break now;
        }
        assert!(
            Instant::now() < deadline,
            "agent end did not wake the global goal: due={now:?}, events={:?}",
            daemon
                .events(run)
                .iter()
                .map(|e| (
                    e["seq"].clone(),
                    e["kind"].clone(),
                    e["payload"]["status"].clone()
                ))
                .collect::<Vec<_>>()
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(advanced.0, initial.0);
    assert_eq!(
        advanced.2, initial.2,
        "a due check is not falsely marked completed"
    );
    daemon.kill9();
    daemon.spawn();
    assert_eq!(
        due(&daemon),
        Some(advanced),
        "restart retains exactly one due intent"
    );
    daemon.call("goal.clear", json!({"target":"overseer","revision":1}));
    assert!(due(&daemon).is_none(), "clear withdraws the pending check");
}

fn propose_read_goal(daemon: &Daemon, condition: &str) -> serde_json::Value {
    daemon.call(
        "overseer.propose",
        json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":condition,"check":{"kind":"read"}}]}),
    )
}

#[test]
fn actual_fixture_conversation_reads_global_goal_back_at_ask_first_and_steer() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    for level in ["ask_first", "steer"] {
        let mode = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(mode.path(), "overseer").unwrap();
        let daemon = Daemon::start(&[
            ("OVERSEER_TEST_AUTO_DISABLED", "1"),
            ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
            ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
            ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "conversation"),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE",
            ),
        ]);
        daemon.call("overseer.level", json!({"level":level}));
        daemon.call("overseer.cap", json!({"cap":1}));
        daemon.call(
            "overseer.send",
            json!({"text":"Keep going until both fixture agents finished and reviewed.",
            "surface":"ctl","harness":"claude"}),
        );
        let deadline = Instant::now() + Duration::from_secs(30);
        let session = loop {
            let session = daemon.call("overseer.session", json!({}));
            if session["run_status"] == "completed" {
                break session;
            }
            assert!(
                Instant::now() < deadline,
                "fixture conversation did not finish: {session}"
            );
            std::thread::sleep(Duration::from_millis(50));
        };
        let proposals: Vec<_> = session["proposals"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|proposal| proposal["actions"][0]["action"] == "goal")
            .collect();
        assert_eq!(
            proposals.len(),
            1,
            "one real native proposal at {level}: {session}"
        );
        let proposal = proposals[0];
        assert_eq!(proposal["state"], "open");
        assert_eq!(
            proposal["actions"][0]["condition"],
            "Both fixture agents finished and reviewed."
        );
        assert_eq!(proposal["actions"][0]["check"]["kind"], "read");
        assert!(session["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|message| message["source"] == "overseer"
                && message["text"]
                    .as_str()
                    .unwrap_or("")
                    .contains("I will check by reading")));
        assert!(
            daemon
                .try_call("goal.get", json!({"target":"overseer"}))
                .is_err(),
            "fixture conversation must wait for the owner's yes at {level}"
        );
        daemon.call(
            "overseer.answer",
            json!({"id":proposal["id"],"yes":true,
            "surface":"ctl","by":"owner"}),
        );
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        assert_eq!(goal["condition"], proposal["actions"][0]["condition"]);
        assert_eq!(goal["check"]["kind"], "read");
    }
}

#[test]
fn actual_fixture_conversation_auto_waits_two_seconds_and_can_be_stopped() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    let gate = tempfile::tempdir().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "conversation"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_PROPOSAL_GATE", gate.path().to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_PROPOSAL_GATE",
        ),
    ]);
    daemon.call("overseer.level", json!({"level":"auto"}));
    daemon.call("overseer.cap", json!({"cap":1}));
    let ask = || {
        daemon.call(
            "overseer.send",
            json!({"text":"Keep going until both fixture agents finished and reviewed.",
        "surface":"ctl","harness":"claude"}),
        )
    };
    ask();
    let reached = gate.path().join("reached");
    let release = gate.path().join("release");
    let deadline = Instant::now() + Duration::from_secs(12);
    while !reached.exists() {
        assert!(
            Instant::now() < deadline,
            "fixture did not reach the Auto proposal gate"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    std::fs::write(&release, "go").unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let first = loop {
        let session = daemon.call("overseer.session", json!({}));
        if let Some(proposal) = session["proposals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|proposal| proposal["actions"][0]["action"] == "goal")
        {
            break proposal.clone();
        }
        assert!(
            Instant::now() < deadline,
            "native Auto proposal did not appear: {session}"
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(first["state"], "settling");
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());
    daemon.call("overseer.cancel", json!({"id":first["id"],"by":"owner"}));
    std::thread::sleep(Duration::from_millis(2200));
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "first owner turn did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    std::fs::remove_file(&reached).unwrap();
    std::fs::remove_file(&release).unwrap();
    ask();
    let deadline = Instant::now() + Duration::from_secs(12);
    while !reached.exists() {
        assert!(
            Instant::now() < deadline,
            "fixture did not reach its second Auto gate"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    std::fs::write(&release, "go").unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    let second = loop {
        let session = daemon.call("overseer.session", json!({}));
        if let Some(proposal) = session["proposals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|proposal| {
                proposal["actions"][0]["action"] == "goal" && proposal["id"] != first["id"]
            })
        {
            break proposal.clone();
        }
        assert!(
            Instant::now() < deadline,
            "second native Auto proposal did not appear: {session}"
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(second["state"], "settling");
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(goal) = daemon.try_call("goal.get", json!({"target":"overseer"})) {
            assert_eq!(
                goal["condition"],
                "Both fixture agents finished and reviewed."
            );
            assert_eq!(goal["set_by"], "owner");
            return;
        }
        assert!(Instant::now() < deadline, "native Auto goal did not settle");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_duration_limit_stops_before_another_paid_turn() {
    let daemon = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    daemon.call("overseer.session", json!({}));
    let proposed = daemon.call(
        "overseer.propose",
        json!({"source":"fixture-conversation",
        "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"The fixture work is done.","check":{"kind":"read"},
            "limits":{"duration_ms":1}}]}),
    );
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "stuck" {
            assert!(goal["reason"].as_str().unwrap().contains("time limit"));
            assert_eq!(goal_turns(&daemon), 0);
            let session = daemon.call("overseer.session", json!({}));
            let reports: Vec<_> = session["messages"].as_array().unwrap().iter()
                .filter(|message| message["text"].as_str().is_some_and(|text| text.starts_with("Goal stopped:")))
                .collect();
            assert_eq!(reports.len(), 1, "expired goal needs one owner-visible report: {session}");
            assert!(reports[0]["text"].as_str().unwrap().contains("time limit"));
            assert_eq!(reports[0]["id"], goal["report_message_id"]);
            return;
        }
        assert!(
            Instant::now() < deadline,
            "expired goal did not stop: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_turn_limit_stops_exactly_at_its_frozen_cap_across_restart() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "not-yet"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE",
        ),
    ]);
    daemon.call("overseer.cap", json!({"cap":10}));
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    while daemon.call("overseer.session", json!({}))["run_status"] != "completed" {
        assert!(Instant::now() < deadline, "owner fixture turn did not finish");
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = daemon.call(
        "overseer.propose",
        json!({"source":"fixture-conversation","actions":[{
            "action":"goal","op":"set","target":"overseer",
            "condition":"The fixture work is done.","check":{"kind":"read"},
            "limits":{"turns":1}
        }]}),
    );
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["state"] == "stuck" {
            assert_eq!(goal["limits"]["turns"], 1);
            assert_eq!(goal["self_started_turns"], 1);
            assert!(goal["reason"].as_str().unwrap().contains("turn limit"));
            break;
        }
        assert!(Instant::now() < deadline, "turn-capped goal did not stop: {goal}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(goal_turns(&daemon), 1);
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(goal_turns(&daemon), 1, "restart bypassed the frozen turn cap");
    let restarted = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(restarted["state"], "stuck");
    assert!(restarted["reason"].as_str().unwrap().contains("turn limit"));
}

#[test]
fn global_goal_respects_daily_self_started_cap_across_restart() {
    let fixture = common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(mode.path(), "overseer").unwrap();
    let mut daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE", "not-yet"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE",
        ),
    ]);
    daemon.call("overseer.cap", json!({"cap":1}));
    daemon.call(
        "overseer.send",
        json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let session = daemon.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "owner fixture turn did not finish: {session}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let proposed = propose_read_goal(&daemon, "The fixture agents finished.");
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let goal = daemon.call("goal.get", json!({"target":"overseer"}));
        if goal["checks"].as_array().unwrap().len() == 1 {
            assert_eq!(goal["state"], "working");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the first goal check did not settle: {goal}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(goal_turns(&daemon), 1, "cap allowed a second goal turn");
    daemon.kill9();
    daemon.spawn();
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(goal_turns(&daemon), 1, "restart bypassed the daily cap");
    let goal = daemon.call("goal.get", json!({"target":"overseer"}));
    assert!(goal["reason"].as_str().unwrap().contains("daily self-started turn cap"));
    assert_eq!(
        daemon.call("overseer.cap", json!({}))["self_started_today"],
        1
    );
}

fn assert_duplicate_goal_completion_receipt(daemon: &Daemon) {
    let run=daemon.call("overseer.session",json!({}))["run_id"].as_str().unwrap().to_string();
    let raw=daemon.call("run.raw_output",json!({"run_id":run}));
    let results=raw["lines"].as_array().unwrap().iter().flat_map(|record|
        record["d"].as_str().unwrap_or("").lines()).filter_map(|line|
        serde_json::from_str::<serde_json::Value>(line).ok()).filter(|value|
        value["type"]=="result" && value["result"]=="goal check submitted" && value["is_error"]==false).count();
    assert_eq!(results,2,"actual synthetic native transport must contain duplicate successful ends: {raw}");
}

// Catches a lost due intent, a replayed successful checker, or bypassed cap.
// The native fixture emits each successful completion twice.
#[test]
fn ac290_global_completed_check_recovers_one_counted_next_check_after_restart() {
    let fixture=common::repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode=tempfile::NamedTempFile::new().unwrap();std::fs::write(mode.path(),"overseer").unwrap();
    let mut daemon=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1"),
        ("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.path().to_str().unwrap()),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_MODE","not-yet"),
        ("CLAUDE_FIXTURE_GLOBAL_GOAL_DUPLICATE_END","1"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,CLAUDE_FIXTURE_GLOBAL_GOAL_DUPLICATE_END")]);
    daemon.call("overseer.cap",json!({"cap":1}));
    daemon.call("overseer.send",json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let deadline=Instant::now()+Duration::from_secs(30);
    while daemon.call("overseer.session",json!({}))["run_status"]!="completed" {
        assert!(Instant::now()<deadline,"owner fixture turn did not finish");
        std::thread::sleep(Duration::from_millis(25));
    }
    let proposal=propose_read_goal(&daemon,"The fixture work is finished and reviewed.");
    daemon.call("overseer.answer",json!({"id":proposal["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    let deadline=Instant::now()+Duration::from_secs(20);
    loop {
        let goal=daemon.call("goal.get",json!({"target":"overseer"}));
        if goal["checks"].as_array().unwrap().len()==1 {break;}
        assert!(Instant::now()<deadline,"first completed check did not settle: {goal}");
        std::thread::sleep(Duration::from_millis(25));
    }
    let pending=due(&daemon).unwrap();assert!(pending.1>pending.2,"Not yet must leave one due check");
    assert_eq!(goal_turns(&daemon),1);
    assert_duplicate_goal_completion_receipt(&daemon);
    daemon.kill9();daemon.spawn();
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(due(&daemon),Some(pending),"restart preserves the exact due boundary");
    assert_eq!(goal_turns(&daemon),1,"restart cannot bypass the daily cap");
    assert_eq!(daemon.call("overseer.cap",json!({}))["self_started_today"],1);
    // Raising the cap is a control action; no new owner message drives this check.
    daemon.call("overseer.cap",json!({"cap":2}));
    let deadline=Instant::now()+Duration::from_secs(20);
    loop {
        let goal=daemon.call("goal.get",json!({"target":"overseer"}));
        if goal["checks"].as_array().unwrap().len()==2 {
            assert_eq!(goal["checks"][0]["result"],"not_yet");
            assert_eq!(goal["checks"][1]["result"],"not_yet");
            assert_ne!(goal["checks"][0]["checker_turn_id"],goal["checks"][1]["checker_turn_id"]);
            break;
        }
        assert!(Instant::now()<deadline,"recovered due check did not finish: {goal}");
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(goal_turns(&daemon),2);
    assert_duplicate_goal_completion_receipt(&daemon);
    assert_eq!(daemon.call("overseer.cap",json!({}))["self_started_today"],2);
    daemon.kill9();daemon.spawn();
    let deadline=Instant::now()+Duration::from_millis(1200);
    loop {
        assert_eq!(goal_turns(&daemon),2,"duplicate completion/restart must not replay a paid check");
        assert_eq!(daemon.call("goal.get",json!({"target":"overseer"}))["checks"].as_array().unwrap().len(),2);
        if Instant::now()>=deadline {break;}
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn global_goal_requires_yes_at_steer_and_auto_can_be_cancelled() {
    let daemon = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    daemon.call("overseer.session", json!({}));
    daemon.call("overseer.level", json!({"level":"steer"}));
    let proposed = propose_read_goal(&daemon, "Review both fixture agents.");
    assert_eq!(proposed["state"], "open");
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());
    daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],
        "yes":false,"surface":"ctl","by":"owner"}),
    );
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());

    daemon.call("overseer.level", json!({"level":"auto"}));
    let cancelled = propose_read_goal(&daemon, "The cancelled goal must never start.");
    assert_eq!(cancelled["state"], "settling");
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());
    daemon.call(
        "overseer.cancel",
        json!({"id":cancelled["proposal"],"by":"owner"}),
    );
    std::thread::sleep(Duration::from_millis(2200));
    assert!(daemon
        .try_call("goal.get", json!({"target":"overseer"}))
        .is_err());

    let accepted = propose_read_goal(&daemon, "Review the fixture evidence.");
    assert_eq!(accepted["state"], "settling");
    let deadline = Instant::now() + Duration::from_secs(4);
    loop {
        if let Ok(goal) = daemon.try_call("goal.get", json!({"target":"overseer"})) {
            assert_eq!(goal["condition"], "Review the fixture evidence.");
            assert_eq!(goal["set_by"], "owner");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "Auto did not settle its goal after two seconds"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn global_goal_freezes_revision_and_rejects_a_command_without_a_repository() {
    let daemon = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    daemon.call("overseer.session", json!({}));
    assert!(
        daemon
            .try_call(
                "overseer.propose",
                json!({"actions":[
                    {"action":"goal","op":"set","target":"overseer",
                     "condition":"Pass tests","check":{"kind":"command","command":"cargo test"}}
                ]})
            )
            .is_err(),
        "a global command needs an exact repository boundary"
    );
    let first = propose_read_goal(&daemon, "The first condition.");
    let stale = propose_read_goal(&daemon, "The stale condition.");
    daemon.call(
        "overseer.answer",
        json!({"id":first["proposal"],
        "yes":true,"surface":"ctl","by":"owner"}),
    );
    daemon.call(
        "overseer.answer",
        json!({"id":stale["proposal"],
        "yes":true,"surface":"ctl","by":"owner"}),
    );
    let goal = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(goal["condition"], "The first condition.");
    assert_eq!(goal["revision"], 1);
}

#[test]
fn ask_first_global_goal_reads_back_before_yes_then_survives_restart() {
    let mut daemon = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    daemon.call("overseer.session", json!({}));
    let proposed = daemon.call(
        "overseer.propose",
        json!({"source":"fixture-conversation",
            "actions":[{"action":"goal","op":"set","target":"overseer",
            "condition":"Both fixture agents finished and reviewed.",
            "check":{"kind":"read"},
            "surface":"ctl"}]
        }),
    );
    assert_eq!(
        proposed["state"], "open",
        "Ask first requires an explicit Yes"
    );
    let session = daemon.call("overseer.session", json!({}));
    let card = session["proposals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|card| card["id"] == proposed["proposal"])
        .unwrap();
    assert!(
        card["lines"][0].as_str().is_some_and(|line| line
            .contains("Both fixture agents finished and reviewed.")
            && line.contains("read")),
        "the exact goal and checker must be read back: {card}"
    );
    assert!(
        daemon
            .try_call("goal.get", json!({"target":"overseer"}))
            .is_err(),
        "a proposed goal is not yet active"
    );
    let answer = daemon.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],
        "yes":true,"surface":"ctl","by":"owner"}),
    );
    assert_eq!(answer["state"], "yes");
    let goal = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(goal["target"], "overseer");
    assert_eq!(
        goal["condition"],
        "Both fixture agents finished and reviewed."
    );
    assert_eq!(goal["check"]["kind"], "read");
    assert_eq!(goal["state"], "working");
    assert_eq!(goal["revision"], 1);
    assert_eq!(goal["set_by"], "owner");
    assert!(goal["set_ms"].as_i64().is_some_and(|t| t > 0));
    assert_eq!(
        daemon.call("state", json!({}))["overseer"]["goal"],
        goal,
        "home state must project the durable global goal"
    );
    assert_eq!(
        daemon.call("overseer.session", json!({}))["goal"],
        goal,
        "the conversation must project the same goal"
    );

    daemon.kill9();
    daemon.spawn();
    let restarted = daemon.call("goal.get", json!({"target":"overseer"}));
    assert_eq!(
        restarted, goal,
        "restart must retain the exact owner-approved goal"
    );
    assert_eq!(
        daemon.call("state", json!({}))["overseer"]["goal"],
        restarted
    );
    assert_eq!(
        daemon.call("overseer.session", json!({}))["goal"],
        restarted
    );
    assert!(
        daemon
            .try_call("goal.clear", json!({"target":"overseer","revision":2}))
            .is_err(),
        "a stale or invented revision cannot clear the goal"
    );
    assert_eq!(daemon.call("goal.get", json!({"target":"overseer"})), goal);
    let cleared = daemon.call("goal.clear", json!({"target":"overseer","revision":1}));
    assert_eq!(cleared["state"], "cleared");
    assert_eq!(
        daemon.call("goal.get", json!({"target":"overseer"})),
        cleared
    );
    assert_eq!(daemon.call("state", json!({}))["overseer"]["goal"], cleared);
    assert_eq!(daemon.call("overseer.session", json!({}))["goal"], cleared);
}
