//! AUTO-AC-17 with Gate S present: Overseer-started agents take the same
//! admission as manual starts and Auto launches.

mod common;
use common::*;
use serde_json::{json, Value};
use std::time::Duration;

fn fixture(name: &str) -> String {
    repo_root().join("fixtures").join(name).display().to_string()
}

/// With one app slot left, two Overseer start proposals and one manual start
/// compete at the same moment and admit exactly one agent; both losers report
/// the agent limit. While that agent holds the slot, another manual start,
/// an Auto root and an Auto child are all refused by the same count. Once it
/// ends, the slot is free for the next admission. (Watchers launch through
/// the same `create_task` path as Overseer starts.)
#[test]
fn overseer_starts_manual_and_auto_launches_share_one_admission() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    std::fs::write(&mode_file, "permission").unwrap();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture("fake-harness/claude-fixture.js").as_str()),
        ("OVERSEER_CODEX_PATH", fixture("fake-harness/codex-app-fixture.js").as_str()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()), ("FIXTURE_MODE", "managed-models"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,FIXTURE_MODE")]);
    d.call("auto.mode.set", json!({"enabled":true}));
    let parent = run_id(&d.call("task.create", json!({"repo":checkout,"harness":"codex-app",
        "model":"gpt-6-astra","effort":"high","prompt":"seed context","approval_policy":"never"})));
    assert_eq!(d.wait_done(&parent, 15)["status"], "completed");
    d.call("agents.limit.set", json!({"max_active":1}));
    d.call("overseer.session", json!({}));
    rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap()
        .execute("UPDATE overseer_sessions SET last_cause='owner'", []).unwrap();
    let propose = |title: &str| -> String {
        d.call("overseer.propose", json!({"actions":[{"action":"start","repo":checkout,
            "harness":"claude","prompt":"hold for review","title":title}],"source":"ctl"}))
            ["proposal"].as_str().unwrap().to_string()
    };
    let (first, second) = (propose("overseer-one"), propose("overseer-two"));
    let manual_checkout = checkout.clone();
    let contenders: Vec<Result<Value, String>> = std::thread::scope(|scope| {
        let d = &d;
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
        let mut handles: Vec<_> = [first, second].into_iter().map(|id| {
            let barrier = barrier.clone();
            scope.spawn(move || {
                barrier.wait();
                d.try_call("overseer.answer", json!({"id":id,"yes":true,"surface":"ctl","by":"owner"}))
            })
        }).collect();
        let racing_barrier = barrier.clone();
        handles.push(scope.spawn(move || {
            racing_barrier.wait();
            d.try_call("task.create", json!({"repo":manual_checkout,"harness":"claude",
                "prompt":"hold for review","title":"manual-racer"}))
        }));
        barrier.wait();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let started: Vec<Value> = d.runs().into_iter()
        .filter(|run| run["title"].as_str().is_some_and(|t| t.starts_with("overseer-") || t == "manual-racer"))
        .collect();
    assert_eq!(started.len(), 1, "one slot admits exactly one of three starts: {contenders:?}");
    let denied = contenders.iter().filter(|outcome| match outcome {
        Ok(value) => value["result"].as_str().unwrap_or("").contains("agent limit"),
        Err(error) => error.contains("agent limit"),
    }).count();
    assert_eq!(denied, 2, "both losing starts report the shared agent limit: {contenders:?}");
    let holder = started[0]["id"].as_str().unwrap().to_string();
    d.wait_status(&holder, |s| s == "waiting_for_user", 20);

    let manual = d.try_call("task.create", json!({"repo":checkout,"harness":"codex-app",
        "model":"gpt-6-sol","effort":"medium","prompt":"manual","title":"manual"}));
    assert!(manual.unwrap_err().contains("agent limit"));
    let root = d.try_call("auto.start", json!({"work_unit_id":"root-1","repo":checkout,
        "workspace_mode":"worktree","prompt":"root","title":"root","allowed_profiles":["system-codex"],
        "min_tier":"general","required_tools":[],"sandbox":"workspace_write"}));
    assert!(root.unwrap_err().contains("agent limit"));
    let child = d.try_call("auto.dispatch", json!({"work_unit_id":"child-1","parent_run_id":parent,
        "min_tier":"general","required_tools":[],"allowed_profiles":["system-codex"],
        "prompt":"child","title":"child"}));
    assert!(child.unwrap_err().contains("agent limit"));
    let runs = d.runs().len();

    d.call("run.interrupt", json!({"run_id":holder}));
    d.wait_status(&holder, |s| !matches!(s, "queued" | "starting" | "running" | "waiting_for_user"), 20);
    std::thread::sleep(Duration::from_millis(300));
    let admitted = d.call("auto.dispatch", json!({"work_unit_id":"child-2","parent_run_id":parent,
        "min_tier":"general","required_tools":[],"allowed_profiles":["system-codex"],
        "prompt":"child","title":"child"}));
    assert_eq!(admitted["state"], "dispatched", "{admitted}");
    assert_eq!(d.runs().len(), runs + 1);
    assert_eq!(d.wait_done(&run_id(&admitted), 20)["status"], "completed");
}

/// AUTO-AC-32 with Gate S present: Overseer's own model turns enter the
/// same local metering path as any run. Each usage event of its run gives
/// exactly one local measurement (harness and run attributed), a second
/// Overseer turn adds only its own, and a daemon restart, which replays the
/// run's event log, adds none.
#[test]
fn overseer_turns_enter_the_same_metering_path_once() {
    let r = tmp();
    let mode_file = r.path().join("mode");
    std::fs::write(&mode_file, "overseer").unwrap();
    let mut d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture("fake-harness/claude-fixture.js").as_str()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE")]);
    d.call("overseer.session", json!({}));
    let idle = |d: &Daemon| -> String {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            let s = d.call("overseer.session", json!({}));
            let status = s["run_status"].as_str().unwrap_or("");
            if !s["run_id"].is_null() && !["queued", "starting", "running", "waiting_for_user"].contains(&status) {
                return s["run_id"].as_str().unwrap().to_string();
            }
            assert!(std::time::Instant::now() < deadline, "Overseer's run did not finish: {s}");
            std::thread::sleep(Duration::from_millis(100));
        }
    };
    let measured = |d: &Daemon, run: &str| -> Vec<Value> {
        d.call("auto.usage.list", json!({"limit":5000}))["measurements"].as_array().unwrap().iter()
            .filter(|m| m["run_id"] == run).cloned().collect()
    };
    let usage_events = |d: &Daemon, run: &str| d.events(run).iter().filter(|e| e["kind"] == "usage").count();

    d.call("overseer.send", json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    let run = idle(&d);
    let first = usage_events(&d, &run);
    assert!(first >= 1, "Overseer's turn reported usage");
    let rows = measured(&d, &run);
    assert_eq!(rows.len(), first, "one measurement per usage event: {rows:?}");
    assert!(rows.iter().all(|m| m["harness"] == "claude"), "{rows:?}");

    d.call("overseer.send", json!({"text":"Anything new?","surface":"ctl","harness":"claude"}));
    std::thread::sleep(Duration::from_millis(300));
    let run_again = idle(&d);
    let total: usize = [&run, &run_again].into_iter().collect::<std::collections::BTreeSet<_>>()
        .into_iter().map(|id| usage_events(&d, id)).sum();
    let measured_total: usize = [&run, &run_again].into_iter().collect::<std::collections::BTreeSet<_>>()
        .into_iter().map(|id| measured(&d, id).len()).sum();
    assert!(total > first, "the second turn reported its own usage");
    assert_eq!(measured_total, total, "the second turn adds only its own measurements");

    d.kill9();
    d.spawn();
    let after: usize = [&run, &run_again].into_iter().collect::<std::collections::BTreeSet<_>>()
        .into_iter().map(|id| measured(&d, id).len()).sum();
    assert_eq!(after, total, "a restart replays no measurement");
}

/// AC-196: when Auto routing is on, a new watcher prefers an eligible route
/// outside its subject's provider. The durable decision says what was chosen,
/// while the watcher keeps its read-only role and uses the shared admission.
#[test]
fn auto_routes_a_new_watcher_away_from_its_subject() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    std::fs::write(&mode_file, "slow").unwrap();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture("fake-harness/claude-fixture.js").as_str()),
        ("OVERSEER_CODEX_PATH", fixture("fake-harness/codex-app-fixture.js").as_str()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()), ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_EMIT_USAGE", "1"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,FIXTURE_MODE,FIXTURE_EMIT_USAGE")]);
    d.call("auto.mode.set", json!({"enabled":true}));
    d.call("overseer.session", json!({}));
    let subject = run_id(&d.call("task.create", json!({"repo":checkout,"harness":"claude",
        "prompt":"make one observable turn","title":"subject"})));
    d.wait_status(&subject, |status| status == "running", 20);
    d.call("watch.start", json!({"subject":subject,"brief":"check the result","by":"owner"}));
    let pinned = d.call("watch.start", json!({"subject":subject,"brief":"keep the named harness",
        "harness":"claude","by":"owner"}));
    assert_eq!(pinned["harness"], "claude", "an owner-pinned watcher route is kept");
    d.wait_done(&subject, 30);

    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let watcher = loop {
        if let Some(run) = d.events(&subject).iter().filter(|event| event["kind"] == "watch_wake")
            .filter_map(|event| event["payload"]["watcher"].as_str())
            .find(|run| d.run(run)["harness"] == "codex-app") {
            break run.to_string();
        }
        assert!(std::time::Instant::now() < deadline, "the watcher never started");
        std::thread::sleep(Duration::from_millis(100));
    };
    let subject_run = d.run(&subject);
    let watcher_run = d.run(&watcher);
    assert_eq!(subject_run["harness"], "claude");
    assert_eq!(watcher_run["harness"], "codex-app",
        "Auto should prefer another eligible provider: {watcher_run}");
    assert_eq!(d.call("agent.digest", json!({"run_id":watcher}))["digest"]["role"], "watcher");
    let decision = d.events(&watcher).into_iter().find(|event| event["kind"] == "auto_decision")
        .expect("the watcher keeps Auto's durable decision trace");
    assert_eq!(decision["payload"]["selected_route"]["provider"], "openai", "{decision}");
    assert_eq!(decision["payload"]["watch_subject"], subject);
    assert!(decision["payload"]["evidence"].as_array().unwrap().iter()
        .any(|item| item["source"] == "watch_subject_route" && item["subject"] == subject),
        "the trace explains why the subject's route was not reused: {decision}");
    assert_eq!(d.wait_done(&watcher, 30)["status"], "completed");
    let usage_events = d.events(&watcher).iter().filter(|event| event["kind"] == "usage").count();
    assert!(usage_events >= 1, "the watcher reported its actual harness usage");
    let measured = || d.call("auto.usage.list", json!({"limit":5000}))["measurements"]
        .as_array().unwrap().iter().filter(|row| row["run_id"] == watcher).cloned().collect::<Vec<_>>();
    assert_eq!(measured().len(), usage_events,
        "each watcher usage event enters the shared local metering path once");
    assert!(measured().iter().all(|row| row["harness"] == "codex-app"), "{:#?}", measured());

    // Reading an unchanged watch/session is observation only: it cannot synthesize another turn
    // or charge. This also lets the background reconciliation tick inspect the ended watch.
    let measured_before = measured().len();
    let turns_before = d.events(&watcher).iter().filter(|event| event["kind"] == "turn_started").count();
    d.call("watch.list", json!({"run_id":subject}));
    d.call("overseer.session", json!({}));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(d.events(&watcher).iter().filter(|event| event["kind"] == "turn_started").count(),
        turns_before, "an unchanged watch creates no work turn");
    assert_eq!(measured().len(), measured_before, "an unchanged watch creates no charge");
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let pinned_run = loop {
        let watch = d.call("watch.list", json!({"run_id":subject}))["watches"].as_array().unwrap()
            .iter().find(|watch| watch["id"] == pinned["id"]).cloned().unwrap();
        if let Some(run) = watch["watcher"].as_str() { break run.to_string(); }
        assert!(std::time::Instant::now() < deadline, "the pinned watcher never started");
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(d.run(&pinned_run)["harness"], "claude");
    assert!(!d.events(&pinned_run).iter().any(|event| event["kind"] == "auto_decision"),
        "an explicit route is not replaced by Auto");
}
