//! AC-291: real selected-account successor admission with synthetic native
//! Codex turns and quota observations. No owner login or paid provider call.
mod common;
use common::*;
use serde_json::json;
use std::{path::PathBuf, time::{Duration, Instant}};

const AUDIO_KEYS: [&str; 12] = [
    "agent_started", "agent_complete", "agent_permission_required", "agent_reply_required",
    "agent_sign_in_required", "agent_cannot_continue", "agent_failed",
    "agent_stopped_unexpectedly", "agents_need_attention", "swarm_initiated",
    "swarm_complete", "swarm_needs_attention",
];

fn enable_test_audio(d: &Daemon, root: &std::path::Path) -> PathBuf {
    let pack = root.join("audio-pack");
    std::fs::create_dir_all(pack.join("audio")).unwrap();
    let lines = AUDIO_KEYS.iter().map(|key| format!("    \"{key}\": \"audio/{key}.wav\""))
        .collect::<Vec<_>>().join(",\n");
    std::fs::write(pack.join("audio-pack.json"), format!(
        "{{\n  \"schema\": 1,\n  \"id\": \"ac281\",\n  \"label\": \"AC-281\",\n  \"lines\": {{\n{lines}\n  }}\n}}"
    )).unwrap();
    for key in AUDIO_KEYS {
        std::fs::write(pack.join(format!("audio/{key}.wav")), b"RIFFsynthetic").unwrap();
    }
    assert_eq!(d.call("audio.pack.select", json!({"source":"folder","path":pack}))["valid"], true);
    assert_eq!(d.call("audio.set", json!({"enabled":true}))["enabled"], true);
    root.join("audio.log")
}

fn audio_count(path: &std::path::Path, key: &str) -> usize {
    std::fs::read_to_string(path).unwrap_or_default().lines()
        .filter(|line| *line == format!("folder:{key}")).count()
}

fn observed<T>(what: &str, mut read: impl FnMut() -> Option<T>) -> T {
    // This file runs several real daemons and harness fixtures concurrently under the workspace
    // gate. Keep the observation bounded, but allow loaded recovery to cross its persisted gates.
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        if let Some(value) = read() { return value; }
        assert!(Instant::now() < end, "{what} was not observed");
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn account(d: &Daemon, ids: &std::path::Path, meters: &std::path::Path,
    name: &str, used: u8) -> String {
    let profile = d.call("profile.create", json!({"name":name,"harness":"codex"}));
    let id = profile["id"].as_str().unwrap().to_string();
    std::fs::write(ids.join(&id), format!("synthetic-{name}-identity")).unwrap();
    std::fs::write(meters.join(&id), used.to_string()).unwrap();
    std::fs::write(PathBuf::from(profile["home"].as_str().unwrap()).join("codex/auth.json"), "{}").unwrap();
    d.call("auto.quota.refresh", json!({"profile_id":id}));
    id
}

fn claude_account(d: &Daemon, name: &str) -> String {
    let profile = d.call("profile.create", json!({"name":name,"harness":"claude"}));
    let id = profile["id"].as_str().unwrap().to_string();
    let home = PathBuf::from(profile["home"].as_str().unwrap()).join("claude");
    std::fs::write(home.join("fixture-account.json"), json!({
        "email":format!("{}@example.test",name.to_ascii_lowercase()),
        "plan":"max"
    }).to_string()).unwrap();
    id
}

fn seed_claude_allowance(d: &Daemon, checkout: &std::path::Path, meter: &std::path::Path,
    profile: &str, name: &str) {
    let reset=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()+3600;
    std::fs::write(meter, json!({"used":0.20,"weekly":0.25,
        "resets_at":reset,"first":0.01,"last":0.02,"step":0.01}).to_string()).unwrap();
    let seeded = d.call("task.create", json!({"repo":checkout,"workspace_mode":"current",
        "harness":"claude","profile_id":profile,"model":"sonnet",
        "prompt":format!("seed the synthetic {name} allowance"),"title":format!("Seed {name}")}));
    assert_eq!(d.wait_done(&run_id(&seeded),20)["status"],"completed");
}

#[derive(Clone, Copy)]
enum RouteCase { Eligible, Excluded, Pinned, Exhausted }
#[derive(Clone, Copy)]
enum Boundary { Stop, Clear, Hold, Restart }

fn exercise(case: RouteCase, boundary: Option<Boundary>) {
    let files = tmp();
    let checkout = repo(&files.path().join("repo"));
    let ids = files.path().join("identities");
    let meters = files.path().join("meters");
    let system = files.path().join("system");
    let limited_file = files.path().join("limit-profile");
    let net = files.path().join("net.json");
    let recovery_gate = files.path().join("recovery-release");
    for dir in [&ids, &meters, &system] { std::fs::create_dir_all(dir).unwrap(); }
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let mut env=vec![
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR", ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR", meters.to_str().unwrap()),
        ("FIXTURE_GOAL_LIMIT_PROFILE_FILE", limited_file.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,FIXTURE_GOAL_LIMIT_PROFILE_FILE"),
    ];
    if boundary.is_some() {
        env.push(("OVERSEER_TEST_NET",net.to_str().unwrap()));
        env.push(("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()));
    }
    let mut d = Daemon::start(&env);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    let first = account(&d, &ids, &meters, "First", 20);
    let second = account(&d, &ids, &meters, "Second", 35);
    let excluded = account(&d, &ids, &meters, "Excluded", 5);
    d.call("overseer.level", json!({"level":"auto"}));
    let mut start=json!({"work_unit_id":"ac291-two-profiles",
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed context",
        "title":"Goal recovery root","allowed_profiles":[first,second],
        "min_tier":"general","required_tools":[],"sandbox":"workspace_write"});
    if matches!(case,RouteCase::Excluded) { start["allowed_profiles"]=json!([first]); }
    if matches!(case,RouteCase::Pinned) {
        start["pinned_route"]=json!(format!("{first}/gpt-6-sol/medium"));
    }
    let root = d.call("auto.start", start);
    let source = run_id(&root);
    let selected = root["run"]["profile_id"].as_str().unwrap();
    let successor_profile = if selected == first { &second } else { &first };
    assert!(selected == first || selected == second, "the root must use one reviewed account: {root}");
    if matches!(case,RouteCase::Exhausted) {
        std::fs::write(meters.join(successor_profile), "exhausted").unwrap();
        let observed_quota=d.call("auto.quota.refresh",json!({"profile_id":successor_profile}));
        assert_eq!(observed_quota["state"],"exhausted","candidate exhaustion must be observed: {observed_quota}");
    }
    std::fs::write(&limited_file, selected).unwrap();
    assert_eq!(d.wait_done(&source, 20)["status"], "completed");
    let configured = d.call("goal.set", json!({"run_id":source,
        "condition":"The release notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":3,"duration_ms":120000}}));
    let waiting = observed("owner goal check", || {
        let g=d.call("goal.get",json!({"run_id":source}));
        (g["state"]=="waiting_on_you").then_some(g)
    });
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"simulate direct 429 for goal recovery"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let predecessor_turns = d.call("run.turns",json!({"run_id":source}));
    assert_eq!(predecessor_turns.as_array().unwrap().len(),2);
    if let Some(boundary)=boundary {
        observed("recovery released its goal queue gate",||recovery_gate.with_extension("ready").exists().then_some(()));
        if matches!(boundary,Boundary::Restart) {
            d.child.as_mut().unwrap().kill().unwrap();
            d.child.as_mut().unwrap().wait().unwrap();
            d.child=None;
            std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
            d.spawn();
            observed("same pending recovery after restart",||recovery_gate.with_extension("ready").exists().then_some(()));
            std::fs::write(&recovery_gate,"release").unwrap();
        } else {
            match boundary {
                Boundary::Stop => { d.call("run.interrupt",json!({"run_id":source})); }
                Boundary::Clear => { d.call("goal.clear",json!({"run_id":source,"revision":configured["revision"]})); }
                Boundary::Hold => { d.call("agent.hold",json!({"run_id":source,"reason":"owner is reviewing","by":"owner"})); }
                Boundary::Restart => unreachable!(),
            }
            std::fs::write(&recovery_gate,"release").unwrap();
            observed("recovery settlement",||{
                let g=d.call("goal.get",json!({"run_id":source}));
                (g["state"]=="cleared" || g["reason"].as_str().is_some_and(|s|s.contains("Recovery could not start")))
                    .then_some(())
            });
            let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
            let next:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
                [&source],|r|r.get(0)).unwrap();
            assert_eq!(next,0,"owner control must win before a successor is booked");
            let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
                [&source],|r|r.get(0)).unwrap();
            assert_eq!(bookings,0,"owner control must stop shared successor booking");
            return;
        }
    }
    if !matches!(case,RouteCase::Eligible) {
        let reason=observed("stable ineligible route",||{
            let g=d.call("goal.get",json!({"run_id":source}));
            g["reason"].as_str().filter(|s|s.contains("Choose a route or wait"))
                .map(str::to_string)
        });
        assert!(reason.contains("Choose a route or wait"));
        match case {
            RouteCase::Excluded => assert!(reason.contains(
                "No other reviewed model or account has fresh verified allowance"),"{reason}"),
            RouteCase::Pinned => assert!(reason.contains("pinned route"),"{reason}"),
            RouteCase::Exhausted => assert!(reason.contains("selected account's allowance is exhausted"),"{reason}"),
            RouteCase::Eligible => unreachable!(),
        }
        d.child.as_mut().unwrap().kill().unwrap();
        d.child.as_mut().unwrap().wait().unwrap();
        d.child=None;
        d.spawn();
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(d.call("goal.get",json!({"run_id":source}))["reason"],reason,
            "replay cannot reopen selection or broaden the account set");
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let later:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
            [&source],|r|r.get(0)).unwrap();
        assert_eq!(later,0,"ineligible selection must not create a successor");
        let other_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id IN (?1,?2)",
            rusqlite::params![successor_profile,excluded],|r|r.get(0)).unwrap();
        assert_eq!(other_bookings,0,"no excluded or pin-breaking booking");
        if matches!(case,RouteCase::Exhausted) {
            let task_runs=d.runs().into_iter().filter(|r|r["task_id"]==root["run"]["task_id"]).count();
            assert_eq!(task_runs,1,"exhausted selected pool must not launch a native successor turn");
            assert_eq!(d.call("run.turns",json!({"run_id":source})).as_array().unwrap().len(),2,
                "recovery must not retry the failed paid turn");
        }
        return;
    }
    let successor = observed("one automatic booked successor", || {
        let runs=d.runs();
        runs.into_iter().find(|r|r["task_id"]==root["run"]["task_id"]
            && r["profile_id"]==successor_profile.as_str() && r["id"]!=source)
    });
    let next=successor["id"].as_str().unwrap();
    assert_eq!(d.wait_done(next,20)["status"],"completed");
    let carried=observed("goal on successor", || {
        let g=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (g["state"]=="waiting_on_you").then_some(g)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["revision"],configured["revision"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],1);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE run_id=?1 AND profile_id=?2",
        rusqlite::params![next,successor_profile],|r|r.get(0)).unwrap();
    assert_eq!(bookings,1,"successor must have exactly one shared account booking");
    let excluded_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
        [&excluded],|r|r.get(0)).unwrap();
    assert_eq!(excluded_bookings,0,"healthier excluded account must stay unused");
    let handoffs=d.call("continuity.handoffs",json!({}));
    assert_eq!(handoffs["handoffs"].as_array().unwrap().iter()
        .filter(|h|h["predecessor"]==source).count(),1);
    let announced=d.events(&source).into_iter().find(|e|e["kind"]=="handoff").unwrap();
    assert_eq!(announced["payload"]["target"]["profile_id"],successor_profile.as_str());
    assert!(announced["payload"]["target"]["label"].as_str().unwrap().contains("gpt-6-sol"));
    assert_eq!(d.run(&source)["status"],"handed_off");
}

#[test]
fn ac291_auto_goal_limit_books_one_eligible_successor_and_keeps_goal() {
    exercise(RouteCase::Eligible,None)
}

#[test]
fn ac291_two_eligible_successor_attempts_commit_one_effect() {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let ids=files.path().join("identities");
    let meters=files.path().join("meters");
    let system=files.path().join("system");
    let limited_file=files.path().join("limit-profile");
    let trace=files.path().join("turns.log");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("raced-recovery-release");
    for dir in [&ids,&meters,&system] {std::fs::create_dir_all(dir).unwrap();}
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture=repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CODEX_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_RACE","2"),
        ("FIXTURE_MODE","managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR",ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR",meters.to_str().unwrap()),
        ("FIXTURE_GOAL_LIMIT_PROFILE_FILE",limited_file.to_str().unwrap()),
        ("FIXTURE_TRACE_FILE",trace.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,FIXTURE_GOAL_LIMIT_PROFILE_FILE,FIXTURE_TRACE_FILE"),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let profile_a=account(&d,&ids,&meters,"RaceSource",10);
    let candidate_a=account(&d,&ids,&meters,"RaceA",20);
    let candidate_b=account(&d,&ids,&meters,"RaceB",30);
    let root=d.call("auto.start",json!({"work_unit_id":"ac291-raced-successors",
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed raced recovery context",
        "title":"Raced goal recovery","allowed_profiles":[profile_a,candidate_a,candidate_b],
        "min_tier":"general","required_tools":[],"sandbox":"workspace_write"}));
    let source=run_id(&root);
    let source_profile=root["run"]["profile_id"].as_str().unwrap().to_string();
    let candidates=[profile_a,candidate_a,candidate_b].into_iter()
        .filter(|profile|profile!=&source_profile).collect::<Vec<_>>();
    assert_eq!(candidates.len(),2);
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The raced recovery notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":3,"duration_ms":120000}}));
    let waiting=observed("raced owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&limited_file,&source_profile).unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"simulate direct 429 for goal recovery"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    observed("two overlapping recovery attempts",||{
        let arrivals=std::fs::read_to_string(recovery_gate.with_extension("ready")).ok()?;
        (arrivals.lines().count()>=2).then_some(())
    });
    let before={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    let target=before["recovery_profile"].as_str().unwrap().to_string();
    assert!(candidates.contains(&target),"one frozen eligible target must win: {before}");
    let loser=candidates.iter().find(|profile|**profile!=target).unwrap().clone();
    std::fs::write(&recovery_gate,"release").unwrap();
    let successor=observed("one raced successor",||{
        let runs=d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]
            && run["id"]!=source).collect::<Vec<_>>();
        (runs.len()==1).then(||runs[0].clone())
    });
    let next=successor["id"].as_str().unwrap().to_string();
    assert_eq!(successor["profile_id"],target);
    assert_eq!(d.wait_done(&next,20)["status"],"completed");
    let carried=observed("raced goal on winner",||{
        let goal=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["continuations"],1);
    let counts={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        let loser_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
            [&loser],|row|row.get(0)).unwrap();
        let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
            [&source],|row|row.get(0)).unwrap();
        let task_runs=d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count();
        (bookings,loser_bookings,handoffs,task_runs)
    };
    assert_eq!(counts,(1,0,1,2));
    let target_turn=format!("turn_profile:{target}");
    let trace_before=std::fs::read_to_string(&trace).unwrap();
    assert_eq!(trace_before.lines().filter(|line|*line==target_turn).count(),1,
        "the winning successor must launch one native turn: {trace_before}");
    assert_eq!(trace_before.lines().filter(|line|*line==format!("turn_profile:{loser}")).count(),0);
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    d.spawn();
    std::thread::sleep(Duration::from_millis(700));
    let after_counts={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        let loser_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
            [&loser],|row|row.get(0)).unwrap();
        let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
            [&source],|row|row.get(0)).unwrap();
        let task_runs=d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count();
        (bookings,loser_bookings,handoffs,task_runs)
    };
    assert_eq!(after_counts,(1,0,1,2),"restart must not replay either contender");
    let trace_after=std::fs::read_to_string(&trace).unwrap();
    assert_eq!(trace_after.lines().filter(|line|*line==target_turn).count(),1);
}

#[test]
fn ac84_successive_usage_limits_continue_once_per_eligible_account() {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let ids=files.path().join("identities");
    let meters=files.path().join("meters");
    let system=files.path().join("system");
    let source_limit=files.path().join("source-limit-profile");
    let successor_limit=files.path().join("successor-limit-profile");
    let trace=files.path().join("turns.log");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("repeated-limit-release");
    for dir in [&ids,&meters,&system] {std::fs::create_dir_all(dir).unwrap();}
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture=repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CODEX_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("FIXTURE_MODE","managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR",ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR",meters.to_str().unwrap()),
        ("FIXTURE_GOAL_LIMIT_PROFILE_FILE",source_limit.to_str().unwrap()),
        ("FIXTURE_RECOVERY_LIMIT_PROFILE_FILE",successor_limit.to_str().unwrap()),
        ("FIXTURE_TRACE_FILE",trace.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,FIXTURE_GOAL_LIMIT_PROFILE_FILE,FIXTURE_RECOVERY_LIMIT_PROFILE_FILE,FIXTURE_TRACE_FILE"),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let profile_a=account(&d,&ids,&meters,"RepeatedSource",10);
    let candidate_a=account(&d,&ids,&meters,"RepeatedA",20);
    let candidate_b=account(&d,&ids,&meters,"RepeatedB",30);
    let root=d.call("auto.start",json!({"work_unit_id":"ac291-repeated-successor-limit",
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed repeated-limit context",
        "title":"Repeated-limit goal recovery","allowed_profiles":[profile_a,candidate_a,candidate_b],
        "min_tier":"general","required_tools":[],"sandbox":"workspace_write"}));
    let source=run_id(&root);
    let source_profile=root["run"]["profile_id"].as_str().unwrap().to_string();
    let candidates=[profile_a,candidate_a,candidate_b].into_iter()
        .filter(|profile|profile!=&source_profile).collect::<Vec<_>>();
    assert_eq!(candidates.len(),2);
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The repeated-limit recovery notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":3,"duration_ms":180000}}));
    let waiting=observed("repeated-limit owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&source_limit,&source_profile).unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"simulate direct 429 for goal recovery"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    observed("first recovery boundary",||recovery_gate.with_extension("ready").exists().then_some(()));
    let before={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    let target=before["recovery_profile"].as_str().unwrap().to_string();
    let target_model=before["recovery_model"].as_str().unwrap().to_string();
    assert!(before["checks"].as_array().is_some_and(|checks|!checks.is_empty()));
    assert!(before["progress"].as_str().is_some_and(|progress|!progress.is_empty()));
    assert!(candidates.contains(&target),"first recovery must select one frozen candidate: {before}");
    let third=candidates.iter().find(|profile|**profile!=target).unwrap().clone();
    for profile in [&target,&third] {
        let quota=d.call("auto.quota.state",json!({"profile_id":profile,
            "harness":"codex-app","model":target_model}));
        assert_eq!(quota["state"],"observed_non_exhausted","both frozen successors begin eligible: {quota}");
    }
    std::fs::write(&successor_limit,&target).unwrap();
    std::fs::write(&recovery_gate,"release").unwrap();
    let successor=observed("one limited successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source));
    let next=successor["id"].as_str().unwrap().to_string();
    assert_eq!(successor["profile_id"],target);
    assert_eq!(d.wait_done(&next,20)["status"],"failed");
    let final_run=observed("second automatic successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source && run["id"]!=next));
    let final_id=final_run["id"].as_str().unwrap().to_string();
    assert_eq!(final_run["profile_id"],third);
    assert_eq!(d.wait_done(&final_id,20)["status"],"completed");
    let carried=observed("goal carried through the second recovery",||{
        let goal=d.call("goal.get",json!({"run_id":final_id}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["checks"],before["checks"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],1);
    let after={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&final_id],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    assert_eq!(after["recovery_attempted"],true);
    assert_eq!(after["progress"],before["progress"]);
    assert_eq!(after["checks"],before["checks"]);
    let counts=|daemon:&Daemon|{
        let db=rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
        let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id IN (?1,?2)",
            rusqlite::params![&source,&next],|row|row.get(0)).unwrap();
        let third_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
            [&third],|row|row.get(0)).unwrap();
        let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor IN (?1,?2)",
            rusqlite::params![&source,&next],|row|row.get(0)).unwrap();
        let runs=daemon.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count();
        (bookings,third_bookings,handoffs,runs)
    };
    assert_eq!(counts(&d),(2,1,2,3));
    let target_turn=format!("turn_profile:{target}");
    let third_turn=format!("turn_profile:{third}");
    let trace_before=std::fs::read_to_string(&trace).unwrap();
    assert_eq!(trace_before.lines().filter(|line|*line==target_turn).count(),1);
    assert_eq!(trace_before.lines().filter(|line|*line==third_turn).count(),1);
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(counts(&d),(2,1,2,3),"repeated ticks must not duplicate either successor");
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    d.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(counts(&d),(2,1,2,3),"restart must preserve both recovery settlements");
    let trace_after=std::fs::read_to_string(&trace).unwrap();
    assert_eq!(trace_after.lines().filter(|line|*line==target_turn).count(),1);
    assert_eq!(trace_after.lines().filter(|line|*line==third_turn).count(),1);
    assert_eq!(d.call("goal.get",json!({"run_id":final_id})),carried);
}

/// AC-281: failed runs inside a logical goal-recovery chain are attempts, not final outcomes. The
/// source and first successor stay silent; after the last reviewed account also fails and no
/// successor remains, the selected pack receives exactly one `agent_failed`. Restart cannot replay
/// any of the historical failed statuses.
#[test]
fn ac281_exhausted_successor_chain_plays_one_final_failure() {
    let files = tmp();
    let checkout = repo(&files.path().join("repo"));
    let ids = files.path().join("identities");
    let meters = files.path().join("meters");
    let system = files.path().join("system");
    let source_limit = files.path().join("source-limit-profile");
    let successor_limit = files.path().join("successor-limit-profile");
    let trace = files.path().join("turns.log");
    let net = files.path().join("net.json");
    for dir in [&ids, &meters, &system] { std::fs::create_dir_all(dir).unwrap(); }
    std::fs::write(&net, r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let audio_log = files.path().join("audio.log");
    let mut d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
        ("OVERSEER_TEST_NET", net.to_str().unwrap()),
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR", ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR", meters.to_str().unwrap()),
        ("FIXTURE_GOAL_LIMIT_PROFILE_FILE", source_limit.to_str().unwrap()),
        ("FIXTURE_RECOVERY_LIMIT_PROFILE_FILE", successor_limit.to_str().unwrap()),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,FIXTURE_GOAL_LIMIT_PROFILE_FILE,FIXTURE_RECOVERY_LIMIT_PROFILE_FILE,FIXTURE_TRACE_FILE"),
    ]);
    let selected_log = enable_test_audio(&d, files.path());
    assert_eq!(selected_log, audio_log);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level", json!({"level":"auto"}));
    let first = account(&d, &ids, &meters, "FailureSource", 10);
    let second = account(&d, &ids, &meters, "FailureSuccessor", 20);
    let root = d.call("auto.start", json!({
        "work_unit_id":"ac281-exhausted-successor", "repo":checkout,
        "workspace_mode":"worktree", "prompt":"seed failure-chain context",
        "title":"Exhausted failure chain", "allowed_profiles":[first, second],
        "min_tier":"general", "required_tools":[], "sandbox":"workspace_write"
    }));
    let source = run_id(&root);
    let source_profile = root["run"]["profile_id"].as_str().unwrap().to_string();
    let successor_profile = [first, second].into_iter().find(|id| id != &source_profile).unwrap();
    assert_eq!(d.wait_done(&source, 20)["status"], "completed");
    let configured = d.call("goal.set", json!({"run_id":source,
        "condition":"The exhausted-chain notes are complete.", "check":{"kind":"owner"},
        "limits":{"continuations":3,"duration_ms":120000}}));
    let waiting = observed("AC-281 owner check", || {
        let goal = d.call("goal.get", json!({"run_id":source}));
        (goal["state"] == "waiting_on_you").then_some(goal)
    });
    std::fs::write(&source_limit, &source_profile).unwrap();
    std::fs::write(&successor_limit, &successor_profile).unwrap();
    d.call("goal.answer", json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"simulate direct 429 for goal recovery"}));
    assert_eq!(d.wait_done(&source, 20)["status"], "failed");
    let successor = observed("AC-281 successor", || d.runs().into_iter().find(|run|
        run["task_id"] == root["run"]["task_id"] && run["id"] != source));
    let final_id = successor["id"].as_str().unwrap().to_string();
    assert_eq!(successor["profile_id"], successor_profile);
    assert_eq!(d.wait_done(&final_id, 20)["status"], "failed");
    observed("exhausted route settlement", || {
        let goal = d.call("goal.get", json!({"run_id":final_id}));
        goal["reason"].as_str().is_some_and(|reason| reason.contains("Choose a route or wait")).then_some(())
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while audio_count(&audio_log, "agent_failed") < 1 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    assert_eq!(audio_count(&audio_log, "agent_failed"), 1,
        "only the exhausted logical task may announce: {}", std::fs::read_to_string(&audio_log).unwrap_or_default());
    // AC-275: the Auto start announces once; the successor that continues the same work is not a
    // new start.
    assert_eq!(audio_count(&audio_log, "agent_started"), 1,
        "one Auto start for the whole chain: {}", std::fs::read_to_string(&audio_log).unwrap_or_default());

    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child = None;
    d.spawn();
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(audio_count(&audio_log, "agent_failed"), 1,
        "restart must not replay a historical failed attempt");
    assert_eq!(audio_count(&audio_log, "agent_started"), 1, "restart must not replay a start");
}

#[test]
fn ac291_auto_goal_limit_never_uses_excluded_healthy_account() {
    exercise(RouteCase::Excluded,None)
}

#[test]
fn ac291_auto_goal_limit_respects_pinned_route() {
    exercise(RouteCase::Pinned,None)
}

#[test]
fn ac291_auto_goal_limit_refuses_exhausted_selected_pool() {
    exercise(RouteCase::Exhausted,None)
}

#[test]
fn ac291_owner_stop_before_successor_booking_withdraws_recovery() {
    exercise(RouteCase::Eligible,Some(Boundary::Stop))
}

#[test]
fn ac291_goal_clear_before_successor_booking_withdraws_recovery() {
    exercise(RouteCase::Eligible,Some(Boundary::Clear))
}

#[test]
fn ac291_owner_hold_before_successor_booking_withdraws_recovery() {
    exercise(RouteCase::Eligible,Some(Boundary::Hold))
}

#[test]
fn ac291_pending_recovery_keeps_exact_target_across_daemon_restart() {
    exercise(RouteCase::Eligible,Some(Boundary::Restart))
}

#[test]
fn ac291_claude_limit_restarts_on_one_conservatively_booked_selected_account() {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let system=files.path().join("system");
    let meter=files.path().join("claude-meter.json");
    let mode=files.path().join("claude-mode");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("claude-recovery-release");
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&mode,"prose").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",meter.to_str().unwrap()),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let first=claude_account(&d,"First");
    let second=claude_account(&d,"Second");
    let excluded=claude_account(&d,"Excluded");
    for (profile,name) in [(&first,"First"),(&second,"Second"),(&excluded,"Excluded")] {
        seed_claude_allowance(&d,&checkout,&meter,profile,name);
    }
    let root=d.call("auto.start",json!({"work_unit_id":"ac291-claude-two-profiles",
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed Claude recovery context",
        "title":"Claude goal recovery root","allowed_profiles":[first,second],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":"workspace_write","approval_policy":"on-request"}));
    let source=run_id(&root);
    assert_eq!(root["run"]["harness"],"claude","fixture must select Claude: {root}");
    let selected=root["run"]["profile_id"].as_str().unwrap().to_string();
    let successor_profile=if selected==first {second.clone()} else {first.clone()};
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let status=d.call("profile.status",json!({"id":successor_profile}));
    assert_eq!(status["logged_in"],true,"successor fixture must remain signed in: {status}");
    let quota=d.call("auto.quota.state",json!({"profile_id":successor_profile,
        "harness":"claude","model":root["run"]["model"]}));
    assert_eq!(quota["state"],"observed_non_exhausted","successor fixture needs fresh native allowance: {quota}");
    {
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let source_identity:String=db.query_row("SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
            [&selected],|row|row.get(0)).unwrap();
        let target_identity:String=db.query_row("SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
            [&successor_profile],|row|row.get(0)).unwrap();
        assert_ne!(source_identity,target_identity,"successor must be another synthetic Claude account");
    }
    d.call("agent.guardrail",json!({"run_id":source,
        "words":"Keep the release-note evidence exact.","by":"owner"}));
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The Claude release notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":4,"duration_ms":180000}}));
    let waiting=observed("Claude owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&mode,"ratelimit").unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"release-note fixture evidence is still missing"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let gate_deadline=Instant::now()+Duration::from_secs(12);
    while !recovery_gate.with_extension("ready").exists() && Instant::now()<gate_deadline {
        std::thread::sleep(Duration::from_millis(30));
    }
    assert!(recovery_gate.with_extension("ready").exists(),
        "Claude recovery did not reach restart boundary: goal={}",
        d.call("goal.get",json!({"run_id":source})));
    let before_db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let before_raw:String=before_db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
        [&source],|row|row.get(0)).unwrap();
    let before:serde_json::Value=serde_json::from_str(&before_raw).unwrap();
    assert_eq!(before["checks"].as_array().unwrap().len(),1,"owner evidence must precede recovery");
    assert!(before["progress"].as_str().is_some_and(|value|!value.is_empty()));
    drop(before_db);
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&mode,"prose").unwrap();
    std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
    d.spawn();
    observed("same Claude recovery after restart",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    std::fs::write(&recovery_gate,"release").unwrap();
    let successor=observed("one Claude successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source));
    let next=successor["id"].as_str().unwrap();
    assert_eq!(successor["profile_id"],successor_profile);
    assert_eq!(successor["harness"],"claude");
    assert_eq!(successor["model"],root["run"]["model"],"same-harness recovery must retain the selected model");
    assert_eq!(d.wait_done(next,20)["status"],"completed");
    let carried=observed("Claude goal on successor",||{
        let goal=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["checks"],before["checks"]);
    assert_eq!(carried["revision"],configured["revision"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],1);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let after_raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
        [next],|row|row.get(0)).unwrap();
    let after:serde_json::Value=serde_json::from_str(&after_raw).unwrap();
    assert_eq!(after["progress"],before["progress"]);
    let (bookings,basis,reading):(i64,String,String)=db.query_row(
        "SELECT COUNT(*),MIN(b.draw_source),MIN(q.source) FROM shared_booking_intents b
         JOIN auto_quota_observations q ON q.event_seq=b.quota_event_seq
         WHERE b.predecessor_run_id=?1 AND b.profile_id=?2",
        rusqlite::params![source,successor_profile],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
    assert_eq!(bookings,1,"restart and replay must produce one successor booking");
    assert_eq!(basis,"whole_account","uncalibrated Claude recovery must book the account exclusively");
    assert_eq!(reading,"claude/native-rate-limit-event",
        "exclusive booking still requires the exact successor account's fresh native allowance");
    let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!(handoffs,1,"restart and replay must produce one Continuity successor");
    let frozen:String=db.query_row("SELECT profiles FROM auto_account_selections WHERE task_id=?1",
        [root["run"]["task_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
    let frozen:serde_json::Value=serde_json::from_str(&frozen).unwrap();
    let frozen=frozen.as_array().unwrap().iter().map(|profile|
        profile["id"].as_str().unwrap().to_string()).collect::<std::collections::BTreeSet<_>>();
    assert_eq!(frozen,std::collections::BTreeSet::from([selected.clone(),successor_profile.clone()]));
    let excluded_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
        [&excluded],|row|row.get(0)).unwrap();
    assert_eq!(excluded_bookings,0);
    let source_launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[&source],|row|row.get(0)).unwrap();
    let successor_launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[next],|row|row.get(0)).unwrap();
    let source_launch:serde_json::Value=serde_json::from_str(&source_launch).unwrap();
    let successor_launch:serde_json::Value=serde_json::from_str(&successor_launch).unwrap();
    assert_eq!(successor_launch["opts"]["mode"],source_launch["generic"]["opts"]["mode"],
        "same-harness recovery must retain the exact permission mode");
}

#[derive(Clone,Copy)]
enum CrossHarnessCase { Eligible, TamperedRoute, Pinned }

fn exercise_cross_harness(case:CrossHarnessCase) {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let ids=files.path().join("identities");
    let meters=files.path().join("meters");
    let system=files.path().join("system");
    let claude_meter=files.path().join("claude-meter.json");
    let claude_mode=files.path().join("claude-mode");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("cross-harness-recovery-release");
    for dir in [&ids,&meters,&system] { std::fs::create_dir_all(dir).unwrap(); }
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let codex_fixture=repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let claude_fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CODEX_PATH",codex_fixture.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH",claude_fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("FIXTURE_MODE","managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR",ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR",meters.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",claude_mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",claude_meter.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let claude=claude_account(&d,"ClaudeSource");
    seed_claude_allowance(&d,&checkout,&claude_meter,&claude,"ClaudeSource");
    let codex=account(&d,&ids,&meters,"CodexTarget",25);
    let mut start=json!({"work_unit_id":format!("ac291-cross-harness-cloud-{}",match case {
            CrossHarnessCase::Eligible=>"eligible",CrossHarnessCase::TamperedRoute=>"tampered",
            CrossHarnessCase::Pinned=>"pinned"}),
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed cross-harness recovery context",
        "title":"Cross-harness goal recovery","allowed_profiles":[claude,codex],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":"workspace_write","approval_policy":"on-request"});
    if matches!(case,CrossHarnessCase::Pinned) {
        start["pinned_route"]=json!(format!("{claude}/sonnet/medium"));
    }
    let root=d.call("auto.start",start);
    let source=run_id(&root);
    assert_eq!(root["run"]["harness"],"claude","fixture must begin on Claude: {root}");
    assert_eq!(root["run"]["profile_id"],claude);
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let decision_payload={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row(
            "SELECT e.payload FROM auto_root_intents i JOIN events e ON e.seq=i.decision_event_seq WHERE i.run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    assert_eq!(decision_payload["selection_input"]["work"]["min_sandbox"],"workspace_write");
    assert_eq!(decision_payload["selection_input"]["work"]["max_sandbox"],"workspace_write");
    let frozen_codex_routes=decision_payload["selection_input"]["routes"].as_array().unwrap().iter()
        .filter(|route|route["harness"]=="codex-app" && route["profile_id"]==codex)
        .cloned().collect::<Vec<_>>();
    assert!(!frozen_codex_routes.is_empty(),"reviewed decision must contain the exact Codex route: {decision_payload}");
    d.call("agent.guardrail",json!({"run_id":source,
        "words":"Keep the cross-harness evidence and workspace-write/on-request permission exact.","by":"owner"}));
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The cross-harness recovery notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":4,"duration_ms":180000}}));
    let waiting=observed("cross-harness owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&claude_mode,"goal-account-quota").unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"cross-harness fixture evidence is still missing"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let source_quota=d.call("auto.quota.state",json!({"profile_id":claude,
        "harness":"claude","model":root["run"]["model"]}));
    assert_eq!(source_quota["state"],"exhausted","Claude account-wide native block required: {source_quota}");
    let codex_model=frozen_codex_routes[0]["model"].as_str().unwrap();
    let target_quota=d.call("auto.quota.state",json!({"profile_id":codex,
        "harness":"codex-app","model":codex_model}));
    assert_eq!(target_quota["state"],"observed_non_exhausted",
        "Codex target needs a fresh native allowance: {target_quota}");
    if matches!(case,CrossHarnessCase::Pinned) {
        let refused=observed("pinned cross-harness refusal",||{
            let goal=d.call("goal.get",json!({"run_id":source}));
            goal["reason"].as_str().is_some_and(|reason|reason.contains("pinned route"))
                .then_some(goal)
        });
        assert_eq!(refused["state"],"paused");
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
            [&source],|row|row.get(0)).unwrap();
        assert_eq!((bookings,handoffs),(0,0),"pin must refuse before shared admission");
        assert_eq!(d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count(),1);
        return;
    }
    observed("cross-harness recovery boundary",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    let before={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    assert_eq!(before["recovery_harness"],"codex-app");
    assert_eq!(before["recovery_profile"],codex);
    let route_id=before["recovery_route_id"].as_str().expect("exact frozen recovery route");
    let frozen_route=frozen_codex_routes.iter().find(|route|route["id"]==route_id)
        .expect("durable target must name an original frozen route");
    assert_eq!(before["recovery_model"],frozen_route["model"]);
    assert_eq!(before["checks"].as_array().unwrap().len(),1);
    assert!(before["progress"].as_str().is_some_and(|value|!value.is_empty()));
    if matches!(case,CrossHarnessCase::TamperedRoute) {
        let mut tampered=before.clone();
        tampered["recovery_route_id"]=json!("not-in-the-frozen-decision");
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        db.execute("UPDATE agent_goals SET content=?2 WHERE run_id=?1",
            rusqlite::params![source,tampered.to_string()]).unwrap();
        std::fs::write(&recovery_gate,"release").unwrap();
        let refused=observed("tampered durable route refusal",||{
            let goal=d.call("goal.get",json!({"run_id":source}));
            goal["reason"].as_str().is_some_and(|reason|reason.contains("Recovery could not start"))
                .then_some(goal)
        });
        assert_eq!(refused["state"],"paused");
        let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
            [&source],|row|row.get(0)).unwrap();
        assert_eq!((bookings,handoffs),(0,0),"tampered route must refuse before shared admission");
        assert_eq!(d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count(),1);
        return;
    }
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
    d.spawn();
    observed("same cross-harness target after restart",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    std::fs::write(&recovery_gate,"release").unwrap();
    let successor=observed("one Codex-app successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source));
    let next=successor["id"].as_str().unwrap();
    assert_eq!(successor["harness"],"codex-app");
    assert_eq!(successor["profile_id"],codex);
    assert_eq!(successor["model"],frozen_route["model"]);
    assert_eq!(d.wait_done(next,20)["status"],"completed");
    let carried=observed("goal on Codex-app successor",||{
        let goal=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["checks"],before["checks"]);
    assert_eq!(carried["revision"],configured["revision"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],1);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let after_raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
        [next],|row|row.get(0)).unwrap();
    let after:serde_json::Value=serde_json::from_str(&after_raw).unwrap();
    assert_eq!(after["progress"],before["progress"]);
    let (bookings,reading):(i64,String)=db.query_row(
        "SELECT COUNT(*),MIN(q.source) FROM shared_booking_intents b
         JOIN auto_quota_observations q ON q.event_seq=b.quota_event_seq
         WHERE b.predecessor_run_id=?1 AND b.profile_id=?2",
        rusqlite::params![source,codex],|row|Ok((row.get(0)?,row.get(1)?))).unwrap();
    assert_eq!(bookings,1,"restart and replay must produce one shared target booking");
    assert_eq!(reading,"codex-app/metadata-read");
    let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!(handoffs,1);
    let frozen:String=db.query_row("SELECT profiles FROM auto_account_selections WHERE task_id=?1",
        [root["run"]["task_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
    let frozen:serde_json::Value=serde_json::from_str(&frozen).unwrap();
    let frozen=frozen.as_array().unwrap().iter().map(|profile|
        profile["id"].as_str().unwrap().to_string()).collect::<std::collections::BTreeSet<_>>();
    assert_eq!(frozen,std::collections::BTreeSet::from([claude,codex]));
    let successor_launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[next],|row|row.get(0)).unwrap();
    let successor_launch:serde_json::Value=serde_json::from_str(&successor_launch).unwrap();
    assert_eq!(successor_launch["generic"]["sandbox"],"workspace-write",
        "cross-harness recovery must preserve the reviewed workspace sandbox");
    assert_eq!(successor_launch["generic"]["approval"],"on-request",
        "cross-harness recovery must preserve the reviewed approval policy");
    assert_eq!(successor_launch["app"]["sandbox"],"workspace-write");
    assert_eq!(successor_launch["app"]["approval"],"on-request");
}

#[test]
fn ac291_claude_account_limit_restarts_on_frozen_codex_app_route() {
    exercise_cross_harness(CrossHarnessCase::Eligible)
}

fn exercise_local_post_admission_restart(change_config: bool) {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let system=files.path().join("system");
    let claude_meter=files.path().join("claude-meter.json");
    let claude_mode=files.path().join("claude-mode");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("local-recovery-release");
    let after_insert_gate=files.path().join("local-after-insert-release");
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"anthropic":true}}"#).unwrap();
    let endpoint=std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint_url=format!("http://127.0.0.1:{}/v1",endpoint.local_addr().unwrap().port());
    std::fs::write(checkout.join("opencode.json"),json!({
        "$schema":"https://opencode.ai/config.json","provider":{
            "local_fixture":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":endpoint_url},
                "models":{"gpt-oss-120b":{"name":"Local fixture","tool_call":true,
                    "reasoning":true,"limit":{"context":131072}}}}
        },"model":"local_fixture/gpt-oss-120b","small_model":"local_fixture/gpt-oss-120b",
        "autoupdate":false,"share":"disabled"
    }).to_string()).unwrap();
    git(&checkout,&["add","opencode.json"]);
    git(&checkout,&["commit","-q","-m","local recovery route"]);
    let claude_fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let opencode_fixture=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH",claude_fixture.to_str().unwrap()),
        ("OVERSEER_OPENCODE_PATH",opencode_fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("OVERSEER_TEST_HANDOFF_AFTER_INSERT_GATE",after_insert_gate.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",claude_mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",claude_meter.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let claude=claude_account(&d,"ClaudeLocalSource");
    seed_claude_allowance(&d,&checkout,&claude_meter,&claude,"ClaudeLocalSource");
    let local=d.call("profile.create",json!({"name":"Frozen local","harness":"opencode"}));
    let local_id=local["id"].as_str().unwrap().to_string();
    let root=d.call("auto.start",json!({"work_unit_id":"ac291-local-opencode-target",
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed local recovery context",
        "title":"Local OpenCode goal recovery","allowed_profiles":[claude,local_id],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":"read_only","requires_approvals":false,"approval_policy":"never"}));
    let source=root["run"]["id"].as_str().unwrap_or_else(||panic!("local recovery root did not start: {root}"));
    let source=source.to_string();
    assert_eq!(root["run"]["harness"],"claude","fixture must begin on Claude: {root}");
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let decision_payload={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row(
            "SELECT e.payload FROM auto_root_intents i JOIN events e ON e.seq=i.decision_event_seq WHERE i.run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    let frozen_route=decision_payload["selection_input"]["routes"].as_array().unwrap().iter()
        .find(|route|route["harness"]=="opencode" && route["profile_id"]==local_id)
        .cloned().expect("reviewed decision must contain exact local route");
    assert_eq!(decision_payload["selection_input"]["work"]["min_sandbox"],"read_only");
    assert_eq!(decision_payload["selection_input"]["work"]["max_sandbox"],"read_only");
    assert_eq!(decision_payload["selection_input"]["work"]["requires_approvals"],false);
    assert!(frozen_route["pool_id"].as_str().unwrap().starts_with("local-endpoint/"));
    assert_eq!(frozen_route["endpoint"],endpoint_url);
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The local recovery notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":4,"duration_ms":180000}}));
    let waiting=observed("local recovery owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&claude_mode,"goal-account-quota").unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"local recovery fixture evidence is still missing"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    observed("local recovery boundary",||recovery_gate.with_extension("ready").exists().then_some(()));
    let before={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    assert_eq!(before["recovery_harness"],"opencode");
    assert_eq!(before["recovery_route_id"],frozen_route["id"]);
    assert_eq!(before["recovery_profile"],local_id);
    assert_eq!(before["recovery_model"],frozen_route["model"]);
    assert_eq!(before["recovery_endpoint"],frozen_route["endpoint"]);
    assert_eq!(before["recovery_pool_id"],frozen_route["pool_id"]);
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
    d.spawn();
    observed("same local recovery after restart",||recovery_gate.with_extension("ready").exists().then_some(()));
    std::fs::write(&recovery_gate,"release").unwrap();
    observed("local successor durable after admission",||
        after_insert_gate.with_extension("entered").exists().then_some(()));
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&after_insert_gate,"release").unwrap();
    if change_config {
        std::fs::write(std::path::Path::new(root["workspace"]["path"].as_str().unwrap())
            .join("opencode.json"),"{}").unwrap();
    }
    d.spawn();
    let successor=observed("one local OpenCode successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source));
    let next=successor["id"].as_str().unwrap();
    if change_config {
        std::thread::sleep(Duration::from_millis(1200));
        let refused=d.call("goal.get",json!({"run_id":source}));
        assert_eq!(refused["state"],"paused");
        let refused_run=d.run(next);
        assert_eq!(refused_run["status"],"failed");
        assert_eq!(refused_run["process_generation"],0);
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        let stopped:serde_json::Value=serde_json::from_str(&raw).unwrap();
        assert_eq!(stopped["phase"],"stopped");
        assert!(stopped["reason"].as_str().unwrap().contains(
            "Reserved local recovery was refused before launch"),"{stopped}");
        let claim:String=db.query_row(
            "SELECT state FROM auto_pool_claims WHERE work_unit_id=?1 AND pool_id=?2",
            rusqlite::params!["ac291-local-opencode-target",
                frozen_route["pool_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
        assert_eq!(claim,"released");
        let owner:String=db.query_row(
            "SELECT run_id FROM auto_root_intents WHERE work_unit_id=?1",
            ["ac291-local-opencode-target"],|row|row.get(0)).unwrap();
        assert_eq!(owner,source);
        let workspace_owner:String=db.query_row(
            "SELECT owner_run_id FROM workspaces WHERE id=?1",
            [root["workspace"]["id"].as_str().unwrap()],|row|row.get(0)).unwrap();
        assert_eq!(workspace_owner,source);
        drop(db);
        let trace=std::path::Path::new(local["home"].as_str().unwrap()).join("data/fixture-run.jsonl");
        assert!(!trace.exists(),"changed config after admission must launch no local model");
        std::thread::sleep(Duration::from_millis(700));
        assert_eq!(d.run(next)["status"],"failed",
            "settled refusal must not be retried");
        assert!(!trace.exists(),"settled refusal must remain launch free");
        return;
    }
    assert_eq!(successor["harness"],"opencode");
    assert_eq!(successor["profile_id"],local_id);
    assert_eq!(successor["model"],frozen_route["model"]);
    let successor_done=d.wait_done(next,20);
    assert_eq!(successor_done["status"],"completed",
        "local successor did not complete: {}",successor_done);
    let carried=observed("goal on local OpenCode successor",||{
        let goal=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["checks"],before["checks"]);
    assert_eq!(carried["revision"],configured["revision"]);
    assert_eq!(carried["limits"],configured["limits"]);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    assert_eq!(carried["continuations"],before["continuations"],
        "the handoff itself must not consume another goal continuation");
    let after_raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
        [next],|row|row.get(0)).unwrap();
    let after:serde_json::Value=serde_json::from_str(&after_raw).unwrap();
    assert_eq!(after["progress"],before["progress"]);
    let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!(bookings,0,"a credential-free local route has no account allowance to book");
    let claims:i64=db.query_row("SELECT COUNT(*) FROM auto_pool_claims WHERE work_unit_id=?1 AND pool_id=?2",
        rusqlite::params!["ac291-local-opencode-target",frozen_route["pool_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
    assert_eq!(claims,1,"the exact local endpoint pool must have one transferred claim");
    let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!(handoffs,1);
    let frozen:String=db.query_row("SELECT profiles FROM auto_account_selections WHERE task_id=?1",
        [root["run"]["task_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
    let frozen:serde_json::Value=serde_json::from_str(&frozen).unwrap();
    let frozen=frozen.as_array().unwrap().iter().map(|profile|
        profile["id"].as_str().unwrap().to_string()).collect::<std::collections::BTreeSet<_>>();
    assert_eq!(frozen,std::collections::BTreeSet::from([claude,local_id.clone()]));
    let launch_raw:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[next],|row|row.get(0)).unwrap();
    let launch:serde_json::Value=serde_json::from_str(&launch_raw).unwrap();
    assert_eq!(launch["generic"]["auto_selected"],true);
    assert_eq!(launch["generic"]["auto_local_endpoint"],endpoint_url);
    assert_eq!(launch["generic"]["sandbox"],"read-only");
    assert_eq!(launch["generic"]["approval"],"never");
    assert_eq!(launch["generic"]["execution_budget_ms"],
        decision_payload["selection_input"]["work"]["execution_budget_ms"]);
    let trace=std::fs::read_to_string(
        std::path::Path::new(local["home"].as_str().unwrap()).join("data/fixture-run.jsonl")).unwrap();
    let launches=trace.lines().map(|line|serde_json::from_str::<serde_json::Value>(line).unwrap())
        .collect::<Vec<_>>();
    assert_eq!(launches.len(),1,"recovery must launch the local harness once");
    assert_eq!(launches[0]["noModelsFetch"],"true");
    assert_eq!(launches[0]["noDefaultPlugins"],"true");
}

#[test]
fn ac291_claude_account_limit_restarts_on_exact_frozen_local_opencode_route() {
    exercise_local_post_admission_restart(false)
}

#[test]
fn ac291_post_admission_restart_revalidates_changed_local_config_before_launch() {
    exercise_local_post_admission_restart(true)
}

fn exercise_two_provider_local_chain(cancel_second_boundary: bool, editable: bool) {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let ids=files.path().join("identities");
    let meters=files.path().join("meters");
    let system=files.path().join("system");
    let claude_meter=files.path().join("claude-meter.json");
    let claude_mode=files.path().join("claude-mode");
    let codex_limit=files.path().join("codex-limit-profile");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("provider-local-recovery-release");
    let trace=files.path().join("codex-trace");
    for dir in [&ids,&meters,&system] { std::fs::create_dir_all(dir).unwrap(); }
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let endpoint=std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint_url=format!("http://127.0.0.1:{}/v1",endpoint.local_addr().unwrap().port());
    std::fs::write(checkout.join("opencode.json"),json!({
        "$schema":"https://opencode.ai/config.json","provider":{
            "local_fixture":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":endpoint_url},
                "models":{"gpt-oss-120b":{"name":"Local fixture","tool_call":true,
                    "reasoning":true,"limit":{"context":131072}}}}
        },"model":"local_fixture/gpt-oss-120b","small_model":"local_fixture/gpt-oss-120b",
        "autoupdate":false,"share":"disabled"
    }).to_string()).unwrap();
    git(&checkout,&["add","opencode.json"]);
    git(&checkout,&["commit","-q","-m","provider local recovery route"]);
    let codex_fixture=repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let claude_fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let opencode_fixture=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CODEX_PATH",codex_fixture.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH",claude_fixture.to_str().unwrap()),
        ("OVERSEER_OPENCODE_PATH",opencode_fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE_HARNESS","codex-app"),
        ("FIXTURE_MODE","managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR",ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR",meters.to_str().unwrap()),
        ("FIXTURE_RECOVERY_LIMIT_PROFILE_FILE",codex_limit.to_str().unwrap()),
        ("FIXTURE_TRACE_FILE",trace.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",claude_mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",claude_meter.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,FIXTURE_RECOVERY_LIMIT_PROFILE_FILE,FIXTURE_TRACE_FILE,CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let claude=claude_account(&d,"ProviderChainClaude");
    seed_claude_allowance(&d,&checkout,&claude_meter,&claude,"ProviderChainClaude");
    let codex=account(&d,&ids,&meters,"ProviderChainCodex",25);
    let excluded=account(&d,&ids,&meters,"ExcludedHealthyCodex",1);
    let local=d.call("profile.create",json!({"name":"Provider chain local","harness":"opencode"}));
    let local_id=local["id"].as_str().unwrap().to_string();
    let root=d.call("auto.start",json!({"work_unit_id":if editable {"ac91-provider-provider-local-edit"} else {"ac84-provider-provider-local"},
        "repo":checkout,"workspace_mode":"worktree","prompt":if editable {"write provider-chain.txt continued locally; say done"} else {"seed provider-to-local recovery context"},
        "title":"Provider-to-local goal recovery","allowed_profiles":[claude,codex,local_id],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":if editable {"workspace_write"} else {"read_only"},
        "requires_approvals":false,"approval_policy":"never"}));
    let source=run_id(&root);
    assert_eq!(root["run"]["harness"],"claude","fixture must begin on Claude: {root}");
    assert_eq!(root["run"]["profile_id"],claude);
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let decision_payload={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row(
            "SELECT e.payload FROM auto_root_intents i JOIN events e ON e.seq=i.decision_event_seq WHERE i.run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    let routes=decision_payload["selection_input"]["routes"].as_array().unwrap();
    let codex_routes=routes.iter().filter(|route|route["harness"]=="codex-app" && route["profile_id"]==codex)
        .cloned().collect::<Vec<_>>();
    assert!(!codex_routes.is_empty(),"reviewed decision must contain Codex");
    let local_route=routes.iter().find(|route|route["harness"]=="opencode" && route["profile_id"]==local_id)
        .cloned().expect("reviewed decision must contain local OpenCode");
    assert!(local_route["pool_id"].as_str().unwrap().starts_with("local-endpoint/"));
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The same goal reaches the checked local model.","check":{"kind":"owner"},
        "limits":{"continuations":4,"duration_ms":180000}}));
    let waiting=observed("provider-chain owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&claude_mode,"goal-account-quota").unwrap();
    std::fs::write(&codex_limit,&codex).unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"provider chain fixture evidence is still missing"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let cloud=observed("limited Codex successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source && run["harness"]=="codex-app"));
    let cloud_id=cloud["id"].as_str().unwrap().to_string();
    assert_eq!(cloud["profile_id"],codex);
    assert_eq!(d.wait_done(&cloud_id,20)["status"],"failed");
    {
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[&cloud_id],|row|row.get(0)).unwrap();
        let launch:serde_json::Value=serde_json::from_str(&launch).unwrap();
        assert_eq!(launch["generic"]["sandbox"],if editable {"workspace-write"} else {"read-only"});
        assert_eq!(launch["generic"]["approval"],"never");
    }
    observed("second provider-to-local recovery boundary",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    let before={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&cloud_id],|row|row.get(0)).unwrap();
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    assert_eq!(before["recovery_profile"],local_id);
    assert_eq!(before["recovery_route_id"],local_route["id"]);
    if cancel_second_boundary {
        d.call("goal.clear",json!({"run_id":cloud_id,"revision":configured["revision"]}));
        std::fs::write(&recovery_gate,"release").unwrap();
        std::thread::sleep(Duration::from_millis(500));
        assert!(d.runs().into_iter().all(|run|run["task_id"]!=root["run"]["task_id"] || run["harness"]!="opencode"),
            "clearing at the second boundary must prevent a local successor");
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let claims:i64=db.query_row("SELECT COUNT(*) FROM auto_pool_claims WHERE work_unit_id=?1 AND pool_id=?2",
            rusqlite::params!["ac84-provider-provider-local",local_route["pool_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
        assert_eq!(claims,0,"cancellation must win before the local pool is claimed");
        return;
    }
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
    d.spawn();
    observed("same second provider-to-local target after restart",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    std::fs::write(&recovery_gate,"release").unwrap();
    let local_run=observed("local successor after two exhausted providers",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["harness"]=="opencode"));
    let local_run_id=local_run["id"].as_str().unwrap().to_string();
    assert_eq!(local_run["profile_id"],local_id);
    assert_eq!(local_run["model"],local_route["model"]);
    let local_done=d.wait_done(&local_run_id,20);
    assert_eq!(local_done["status"],"completed","{local_done}");
    {
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[&local_run_id],|row|row.get(0)).unwrap();
        let launch:serde_json::Value=serde_json::from_str(&launch).unwrap();
        assert_eq!(launch["generic"]["sandbox"],if editable {"workspace-write"} else {"read-only"});
        assert_eq!(launch["generic"]["approval"],"never");
    }
    if editable {
        assert_eq!(std::fs::read_to_string(std::path::Path::new(
            root["workspace"]["path"].as_str().unwrap())
            .join("provider-chain.txt")).unwrap(),"continued locally\n");
    }
    let carried=observed("goal carried to local after both providers",||{
        let goal=d.call("goal.get",json!({"run_id":local_run_id}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["checks"],before["checks"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],before["continuations"]);
    {
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
            [&local_run_id],|row|row.get(0)).unwrap();
        let after:serde_json::Value=serde_json::from_str(&raw).unwrap();
        if editable {
            assert_ne!(after["progress"],before["progress"],"the local edit must advance goal progress");
            assert_eq!(after["progress"].as_str().unwrap().split(':').next(),
                before["progress"].as_str().unwrap().split(':').next());
        } else {
            assert_eq!(after["progress"],before["progress"]);
        }
    }
    let counts=|daemon:&Daemon|{
        let db=rusqlite::Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
        let runs=daemon.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count();
        let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor IN (?1,?2)",
            rusqlite::params![&source,&cloud_id],|row|row.get(0)).unwrap();
        let codex_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1 AND profile_id=?2",
            rusqlite::params![&source,&codex],|row|row.get(0)).unwrap();
        let excluded_bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
            [&excluded],|row|row.get(0)).unwrap();
        let local_claims:i64=db.query_row("SELECT COUNT(*) FROM auto_pool_claims WHERE work_unit_id=?1 AND pool_id=?2",
            rusqlite::params![if editable {"ac91-provider-provider-local-edit"} else {"ac84-provider-provider-local"},local_route["pool_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
        (runs,handoffs,codex_bookings,excluded_bookings,local_claims)
    };
    assert_eq!(counts(&d),(3,2,1,0,1));
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    d.spawn();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(counts(&d),(3,2,1,0,1),"restart must not replay a cloud or local handoff");
    let local_trace=std::fs::read_to_string(
        std::path::Path::new(local["home"].as_str().unwrap()).join("data/fixture-run.jsonl")).unwrap();
    assert_eq!(local_trace.lines().count(),1,"the local harness must launch exactly once");
}

#[test]
fn ac84_two_provider_limits_continue_to_the_exact_frozen_local_route() {
    exercise_two_provider_local_chain(false,false)
}

#[test]
fn ac84_cancellation_wins_at_the_second_provider_to_local_boundary() {
    exercise_two_provider_local_chain(true,false)
}

#[test]
fn ac91_two_provider_goal_keeps_reviewed_edit_permission_on_local() {
    exercise_two_provider_local_chain(false,true)
}

#[derive(Clone,Copy,Debug)]
enum LocalRefusal {
    TamperedTarget,
    OccupiedPool,
    ChangedConfig,
    Pinned,
    WorkspaceWrite,
    RequiresApproval,
}

fn exercise_local_refusal(case:LocalRefusal) {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let system=files.path().join("system");
    let claude_meter=files.path().join("claude-meter.json");
    let claude_mode=files.path().join("claude-mode");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("local-recovery-refusal");
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&claude_mode,"prose").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"anthropic":true}}"#).unwrap();
    let endpoint=std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint_url=format!("http://127.0.0.1:{}/v1",endpoint.local_addr().unwrap().port());
    std::fs::write(checkout.join("opencode.json"),json!({
        "$schema":"https://opencode.ai/config.json","provider":{
            "local_fixture":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":endpoint_url},
                "models":{"gpt-oss-120b":{"name":"Local fixture","tool_call":true,
                    "reasoning":true,"limit":{"context":131072}}}}
        },"model":"local_fixture/gpt-oss-120b","small_model":"local_fixture/gpt-oss-120b",
        "autoupdate":false,"share":"disabled"
    }).to_string()).unwrap();
    git(&checkout,&["add","opencode.json"]);
    git(&checkout,&["commit","-q","-m","local recovery refusal route"]);
    let claude_fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let opencode_fixture=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d=Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH",claude_fixture.to_str().unwrap()),
        ("OVERSEER_OPENCODE_PATH",opencode_fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",claude_mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",claude_meter.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let claude=claude_account(&d,"ClaudeLocalRefusal");
    seed_claude_allowance(&d,&checkout,&claude_meter,&claude,"ClaudeLocalRefusal");
    let local=d.call("profile.create",json!({"name":"Frozen local refusal","harness":"opencode"}));
    let local_id=local["id"].as_str().unwrap().to_string();
    let mut start=json!({"work_unit_id":format!("ac291-local-refusal-{case:?}"),
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed local refusal context",
        "title":"Local OpenCode refusal","allowed_profiles":[claude,local_id],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":"read_only","requires_approvals":false,"approval_policy":"never"});
    match case {
        LocalRefusal::Pinned=>start["pinned_route"]=json!(format!("{claude}/sonnet/medium")),
        LocalRefusal::WorkspaceWrite=>start["sandbox"]=json!("workspace_write"),
        LocalRefusal::RequiresApproval=>{
            start["requires_approvals"]=json!(true);
            start["approval_policy"]=json!("on-request");
        }
        _=>{}
    }
    let root=d.call("auto.start",start);
    let source=root["run"]["id"].as_str().unwrap_or_else(||panic!("local refusal root did not start: {root}"));
    let source=source.to_string();
    assert_eq!(root["run"]["harness"],"claude","fixture source changed: {root}");
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let frozen_route={
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let raw:String=db.query_row(
            "SELECT e.payload FROM auto_root_intents i JOIN events e ON e.seq=i.decision_event_seq WHERE i.run_id=?1",
            [&source],|row|row.get(0)).unwrap();
        let payload:serde_json::Value=serde_json::from_str(&raw).unwrap();
        payload["selection_input"]["routes"].as_array().unwrap().iter()
            .find(|route|route["harness"]=="opencode" && route["profile_id"]==local_id)
            .cloned().unwrap()
    };
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The local refusal notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":4,"duration_ms":180000}}));
    let waiting=observed("local refusal owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&claude_mode,"goal-account-quota").unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"exercise exact local recovery refusal"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let boundary_case=matches!(case,LocalRefusal::TamperedTarget|LocalRefusal::OccupiedPool|LocalRefusal::ChangedConfig);
    if boundary_case {
        observed("local refusal recovery boundary",||recovery_gate.with_extension("ready").exists().then_some(()));
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        match case {
            LocalRefusal::TamperedTarget=>{
                let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
                    [&source],|row|row.get(0)).unwrap();
                let mut goal:serde_json::Value=serde_json::from_str(&raw).unwrap();
                goal["recovery_endpoint"]=json!("http://127.0.0.1:1/v1");
                goal["recovery_pool_id"]=json!("local-endpoint/tampered");
                db.execute("UPDATE agent_goals SET content=?2 WHERE run_id=?1",
                    rusqlite::params![source,goal.to_string()]).unwrap();
            }
            LocalRefusal::OccupiedPool=>{
                db.execute("UPDATE auto_pool_claims SET pool_id=?2,state='active',released_ms=NULL WHERE work_unit_id=?1",
                    rusqlite::params![format!("ac291-local-refusal-{case:?}"),frozen_route["pool_id"].as_str().unwrap()]).unwrap();
            }
            LocalRefusal::ChangedConfig=>{
                let workspace:String=db.query_row("SELECT w.path FROM runs r JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?1",
                    [&source],|row|row.get(0)).unwrap();
                std::fs::write(std::path::Path::new(&workspace).join("opencode.json"),"{}").unwrap();
                std::fs::create_dir_all(std::path::Path::new(local["home"].as_str().unwrap()).join("data/opencode")).unwrap();
                std::fs::write(std::path::Path::new(local["home"].as_str().unwrap()).join("data/opencode/auth.json"),"{}").unwrap();
            }
            _=>unreachable!(),
        }
        std::fs::write(&recovery_gate,"release").unwrap();
    }
    let refused=observed(&format!("local recovery refusal {case:?}"),||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        let reason=goal["reason"].as_str().unwrap_or_default();
        (goal["state"]=="paused" && if boundary_case {
            reason.contains("Recovery could not start")
        } else {
            !reason.contains("Continuing the goal")
        }).then_some(goal)
    });
    assert!(!refused["reason"].as_str().unwrap_or_default().is_empty(),
        "unexpected {case:?} refusal: {refused}");
    assert_eq!(refused["condition"],configured["condition"]);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
        [&source],|row|row.get(0)).unwrap();
    let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!((handoffs,bookings),(0,0),"{case:?} must refuse before successor admission");
    assert_eq!(d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count(),1);
    let trace=std::path::Path::new(local["home"].as_str().unwrap()).join("data/fixture-run.jsonl");
    assert!(!trace.exists(),"{case:?} must not launch OpenCode");
}

#[test]
fn ac291_local_opencode_recovery_refuses_changed_target_pool_config_pin_and_permissions() {
    for case in [LocalRefusal::TamperedTarget,LocalRefusal::OccupiedPool,
        LocalRefusal::ChangedConfig,LocalRefusal::Pinned,LocalRefusal::WorkspaceWrite,
        LocalRefusal::RequiresApproval] {
        exercise_local_refusal(case);
    }
}

#[test]
fn ac291_cross_harness_recovery_refuses_tampered_route_and_pin() {
    exercise_cross_harness(CrossHarnessCase::TamperedRoute);
    exercise_cross_harness(CrossHarnessCase::Pinned);
}

#[test]
fn ac291_claude_model_scoped_limit_restarts_on_eligible_model_same_account() {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let system=files.path().join("system");
    let meter=files.path().join("claude-meter.json");
    let mode=files.path().join("claude-mode");
    let net=files.path().join("net.json");
    let recovery_gate=files.path().join("claude-model-recovery-release");
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&mode,"prose").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",meter.to_str().unwrap()),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let profile=claude_account(&d,"Only");
    seed_claude_allowance(&d,&checkout,&meter,&profile,"Only");
    let root=d.call("auto.start",json!({"work_unit_id":"ac291-claude-same-account-model",
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed Claude model recovery context",
        "title":"Claude model recovery root","allowed_profiles":[profile],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":"workspace_write","approval_policy":"on-request"}));
    let source=run_id(&root);
    assert_eq!(root["run"]["harness"],"claude");
    assert_eq!(root["run"]["profile_id"],profile);
    assert_eq!(root["run"]["model"],"sonnet");
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    d.call("agent.guardrail",json!({"run_id":source,
        "words":"Keep the same-account model recovery evidence exact.","by":"owner"}));
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The model recovery notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":4,"duration_ms":180000}}));
    let waiting=observed("Claude model owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&mode,"goal-sonnet-quota").unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"model-scoped recovery evidence is still missing"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let source_quota=d.call("auto.quota.state",json!({"profile_id":profile,
        "harness":"claude","model":"sonnet"}));
    let target_quota=d.call("auto.quota.state",json!({"profile_id":profile,
        "harness":"claude","model":"opus"}));
    assert_eq!(source_quota["state"],"exhausted","native Sonnet family block required: {source_quota}");
    assert_eq!(target_quota["state"],"observed_non_exhausted","native Opus allowance required: {target_quota}");
    observed("same-account model recovery boundary",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    let before_db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let before_raw:String=before_db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
        [&source],|row|row.get(0)).unwrap();
    let before:serde_json::Value=serde_json::from_str(&before_raw).unwrap();
    assert_eq!(before["checks"].as_array().unwrap().len(),1);
    assert!(before["progress"].as_str().is_some_and(|value|!value.is_empty()));
    let identity_before:String=before_db.query_row(
        "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",[&profile],|row|row.get(0)).unwrap();
    let generation_before:i64=before_db.query_row(
        "SELECT generation FROM auto_account_identity WHERE profile_id=?1",[&profile],|row|row.get(0)).unwrap();
    drop(before_db);
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&mode,"prose").unwrap();
    std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
    d.spawn();
    observed("same model target after restart",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    std::fs::write(&recovery_gate,"release").unwrap();
    let successor={
        let end=Instant::now()+Duration::from_secs(12);
        loop {
            if let Some(run)=d.runs().into_iter().find(|run|
                run["task_id"]==root["run"]["task_id"] && run["id"]!=source) {break run;}
            if Instant::now()>=end {panic!("one same-account model successor was not observed; goal={}; events={}",
                d.call("goal.get",json!({"run_id":source})),json!(d.events(&source)));}
            std::thread::sleep(Duration::from_millis(30));
        }
    };
    let next=successor["id"].as_str().unwrap();
    assert_eq!(successor["profile_id"],profile);
    assert_eq!(successor["harness"],"claude");
    assert_eq!(successor["model"],"opus");
    assert_eq!(d.wait_done(next,20)["status"],"completed");
    let carried=observed("Claude goal on model successor",||{
        let goal=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["checks"],before["checks"]);
    assert_eq!(carried["revision"],configured["revision"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],1);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let after_raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",
        [next],|row|row.get(0)).unwrap();
    let after:serde_json::Value=serde_json::from_str(&after_raw).unwrap();
    assert_eq!(after["progress"],before["progress"]);
    let (identity_after,generation_after):(String,i64)=db.query_row(
        "SELECT fingerprint,generation FROM auto_account_identity WHERE profile_id=?1",
        [&profile],|row|Ok((row.get(0)?,row.get(1)?))).unwrap();
    assert_eq!(identity_after,identity_before);
    assert_eq!(generation_after,generation_before);
    let (bookings,basis,reading):(i64,String,String)=db.query_row(
        "SELECT COUNT(*),MIN(b.draw_source),MIN(q.source) FROM shared_booking_intents b
         JOIN auto_quota_observations q ON q.event_seq=b.quota_event_seq
         WHERE b.predecessor_run_id=?1 AND b.profile_id=?2",
        rusqlite::params![source,profile],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
    assert_eq!(bookings,1);
    assert_eq!(basis,"whole_account");
    assert_eq!(reading,"claude/native-rate-limit-event");
    let handoffs:i64=db.query_row("SELECT COUNT(*) FROM continuity_handoffs WHERE predecessor=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!(handoffs,1);
    let frozen:String=db.query_row("SELECT profiles FROM auto_account_selections WHERE task_id=?1",
        [root["run"]["task_id"].as_str().unwrap()],|row|row.get(0)).unwrap();
    let frozen:serde_json::Value=serde_json::from_str(&frozen).unwrap();
    assert_eq!(frozen.as_array().unwrap().len(),1);
    assert_eq!(frozen[0]["id"],profile);
    let source_launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[&source],|row|row.get(0)).unwrap();
    let successor_launch:String=db.query_row("SELECT launch FROM runs WHERE id=?1",[next],|row|row.get(0)).unwrap();
    let source_launch:serde_json::Value=serde_json::from_str(&source_launch).unwrap();
    let successor_launch:serde_json::Value=serde_json::from_str(&successor_launch).unwrap();
    assert_eq!(successor_launch["opts"]["mode"],source_launch["generic"]["opts"]["mode"]);
}

fn exercise_claude_model_refusal(mode_name:&str, pinned:bool, reason:&str) {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let system=files.path().join("system");
    let meter=files.path().join("claude-meter.json");
    let mode=files.path().join("claude-mode");
    std::fs::create_dir_all(system.join(".claude")).unwrap();
    std::fs::write(system.join(".claude/signed-out"),"synthetic").unwrap();
    std::fs::write(&mode,"prose").unwrap();
    let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d=Daemon::start(&[
        ("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME",system.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_METER_FILE"),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_METER_FILE",meter.to_str().unwrap()),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let profile=claude_account(&d,"Only");
    seed_claude_allowance(&d,&checkout,&meter,&profile,"Only");
    let mut start=json!({"work_unit_id":format!("ac291-claude-model-refusal-{mode_name}-{pinned}"),
        "repo":checkout,"workspace_mode":"worktree","prompt":"seed refused model recovery",
        "title":"Refused Claude model recovery","allowed_profiles":[profile],
        "preferred_harness":"claude","min_tier":"general","required_tools":[],
        "sandbox":"workspace_write","approval_policy":"on-request"});
    if pinned {start["pinned_route"]=json!(format!("{profile}/sonnet/medium"));}
    let root=d.call("auto.start",start);
    let source=run_id(&root);
    assert_eq!(root["run"]["model"],"sonnet");
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The refused recovery notes are complete.","check":{"kind":"owner"},
        "limits":{"continuations":2,"duration_ms":120000}}));
    let waiting=observed("refusal owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    std::fs::write(&mode,mode_name).unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"exercise a conservative model recovery refusal"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    let stopped={
        let end=Instant::now()+Duration::from_secs(12);
        loop {
            let goal=d.call("goal.get",json!({"run_id":source}));
            if goal["reason"].as_str().is_some_and(|value|value.contains(reason)) {break goal;}
            if Instant::now()>=end {panic!("specific model recovery refusal was not observed for {mode_name}/{pinned}; expected {reason}; goal={goal}");}
            std::thread::sleep(Duration::from_millis(30));
        }
    };
    assert_eq!(stopped["state"],"paused");
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(d.runs().into_iter().filter(|run|run["task_id"]==root["run"]["task_id"]).count(),1);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let bookings:i64=db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE predecessor_run_id=?1",
        [&source],|row|row.get(0)).unwrap();
    assert_eq!(bookings,0);
}

#[test]
fn ac291_claude_same_account_model_recovery_refuses_pin_account_scope_and_unknown_scope() {
    exercise_claude_model_refusal("goal-sonnet-quota",true,"pinned route");
    exercise_claude_model_refusal("goal-account-quota",false,
        "selected account's native allowance is exhausted");
    exercise_claude_model_refusal("goal-unknown-quota",false,
        "selected account's native allowance is exhausted");
}

#[test]
fn ac291_provider_backed_opencode_uses_typed_account_booking_across_restart() {
    let files=tmp();
    let checkout=repo(&files.path().join("repo"));
    let mode=files.path().join("opencode-mode");
    let recovery_gate=files.path().join("opencode-provider-recovery-release");
    let net=files.path().join("net.json");
    std::fs::write(&mode,"").unwrap();
    std::fs::write(&net,r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"synthetic":true}}"#).unwrap();
    let fixture=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let mut d=Daemon::start(&[
        ("OVERSEER_OPENCODE_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_NET",net.to_str().unwrap()),
        ("OVERSEER_TEST_GOAL_RECOVERY_GATE",recovery_gate.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","OPENCODE_FIXTURE_MODE_FILE"),
        ("OPENCODE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
    ]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level",json!({"level":"auto"}));
    let source_profile=d.call("profile.create",json!({"name":"Provider OpenCode A","harness":"opencode"}));
    let target_profile=d.call("profile.create",json!({"name":"Provider OpenCode B","harness":"opencode"}));
    let source_id=source_profile["id"].as_str().unwrap();
    let target_id=target_profile["id"].as_str().unwrap();
    fixture_account_booking(&d,source_id,"provider-opencode-a",20.0,100);
    fixture_account_booking(&d,target_id,"provider-opencode-b",20.0,100);
    let root=d.call("task.create",json!({"repo":checkout,"workspace_mode":"worktree",
        "harness":"opencode","profile_id":source_id,"model":"provider/coder",
        "title":"Provider OpenCode goal recovery","prompt":"say seeded"}));
    let source=run_id(&root);
    let task_id=root["run"]["task_id"].as_str().unwrap();
    let workspace_id=root["run"]["workspace_id"].as_str().unwrap();
    assert_eq!(d.wait_done(&source,20)["status"],"completed");
    // This fixture begins at the already-reviewed recovery boundary. The two
    // OpenCode profiles carry typed, generation-bound provider allowance;
    // unlike local OpenCode they are not credential-free endpoint routes.
    {
        let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let identity=|id:&str|db.query_row("SELECT fingerprint,generation FROM auto_account_identity WHERE profile_id=?1",
            [id],|row|Ok((row.get::<_,String>(0)?,row.get::<_,i64>(1)?))).unwrap();
        let (source_fp,source_generation)=identity(source_id);
        let (target_fp,target_generation)=identity(target_id);
        let profiles=json!([
            {"id":source_id,"harness":"opencode","home":source_profile["home"],
                "generation":source_generation,"fingerprint":source_fp},
            {"id":target_id,"harness":"opencode","home":target_profile["home"],
                "generation":target_generation,"fingerprint":target_fp}
        ]);
        let decision=json!({"selection_input":{"work":{"pinned_route":null}},
            "selected_route":{"harness":"opencode","profile_id":source_id,
                "model":"provider/coder"},
            "evidence":[{"profile_id":source_id,"account_generation":source_generation},
                {"profile_id":target_id,"account_generation":target_generation}]});
        let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
        db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
            VALUES(?1,?2,?3,'auto_decision','fixture','exact',?4)",
            rusqlite::params![now,task_id,source,decision.to_string()]).unwrap();
        let seq=db.last_insert_rowid();
        db.execute("INSERT INTO auto_account_selections(task_id,root_run_id,profiles,origin)
            VALUES(?1,?2,?3,'auto_root')",
            rusqlite::params![task_id,source,profiles.to_string()]).unwrap();
        db.execute("INSERT INTO auto_root_intents(work_unit_id,requirements_hash,repo_root,workspace_mode,
            route_id,account_generation,phase,task_id,run_id,workspace_id,created_ms,decision_event_seq)
            VALUES('ac291-provider-opencode','fixture',?1,'worktree',?2,?3,'child_created',?4,?5,?6,?7,?8)",
            rusqlite::params![checkout.display().to_string(),format!("{source_id}/provider/coder/default"),source_generation,
                task_id,source,workspace_id,now,seq]).unwrap();
    }
    let configured=d.call("goal.set",json!({"run_id":source,
        "condition":"The provider OpenCode recovery evidence is complete.",
        "check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":180000}}));
    let waiting=observed("provider OpenCode owner check",||{
        let goal=d.call("goal.get",json!({"run_id":source}));
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    // The source account is now authoritatively exhausted; the second selected
    // account retains a fresh typed allowance observation.
    fixture_account_booking(&d,source_id,"provider-opencode-a",100.0,100);
    std::fs::write(&mode,"provider-quota").unwrap();
    d.call("goal.answer",json!({"run_id":source,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"exercise provider-backed OpenCode recovery"}));
    assert_eq!(d.wait_done(&source,20)["status"],"failed");
    observed("provider OpenCode recovery boundary",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    d.child.as_mut().unwrap().kill().unwrap();
    d.child.as_mut().unwrap().wait().unwrap();
    d.child=None;
    std::fs::write(&mode,"").unwrap();
    std::fs::remove_file(recovery_gate.with_extension("ready")).unwrap();
    d.spawn();
    observed("provider OpenCode recovery after restart",||
        recovery_gate.with_extension("ready").exists().then_some(()));
    std::fs::write(&recovery_gate,"release").unwrap();
    let successor=observed("provider OpenCode successor",||d.runs().into_iter().find(|run|
        run["task_id"]==root["run"]["task_id"] && run["id"]!=source));
    let next=successor["id"].as_str().unwrap();
    assert_eq!(successor["harness"],"opencode");
    assert_eq!(successor["profile_id"],target_id);
    assert_eq!(successor["model"],"provider/coder");
    assert_eq!(d.wait_done(next,20)["status"],"completed");
    let carried=observed("provider OpenCode carried goal",||{
        let goal=d.try_call("goal.get",json!({"run_id":next})).ok()?;
        (goal["state"]=="waiting_on_you").then_some(goal)
    });
    assert_eq!(carried["condition"],configured["condition"]);
    assert_eq!(carried["check"],configured["check"]);
    assert_eq!(carried["continuations"],1);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let (bookings,draw):(i64,String)=db.query_row(
        "SELECT COUNT(*),MIN(draw_source) FROM shared_booking_intents WHERE predecessor_run_id=?1",
        [&source],|row|Ok((row.get(0)?,row.get(1)?))).unwrap();
    assert_eq!(bookings,1);
    assert_eq!(draw,"whole_account");
    let claims:i64=db.query_row("SELECT COUNT(*) FROM auto_pool_claims WHERE work_unit_id LIKE 'successor/%'",
        [],|row|row.get(0)).unwrap();
    assert_eq!(claims,1);
}

/// AC-276: work Auto Mode starts and finishes announces its completion once, and a restart replays
/// neither the start nor the completion.
#[test]
fn ac276_auto_completion_plays_once_and_is_not_replayed() {
    let files = tmp();
    let checkout = repo(&files.path().join("repo"));
    let ids = files.path().join("identities");
    let meters = files.path().join("meters");
    let system = files.path().join("system");
    let net = files.path().join("net.json");
    for dir in [&ids, &meters, &system] { std::fs::create_dir_all(dir).unwrap(); }
    std::fs::write(&net, r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let audio_log = files.path().join("audio.log");
    let mut d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
        ("OVERSEER_TEST_NET", net.to_str().unwrap()),
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR", ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR", meters.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR"),
    ]);
    assert_eq!(enable_test_audio(&d, files.path()), audio_log);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level", json!({"level":"auto"}));
    let profile = account(&d, &ids, &meters, "AutoCompletion", 10);
    let root = d.call("auto.start", json!({
        "work_unit_id":"ac276-auto-completion", "repo":checkout,
        "workspace_mode":"worktree", "prompt":"write the auto notes",
        "title":"Auto completion", "allowed_profiles":[profile],
        "min_tier":"general", "required_tools":[], "sandbox":"workspace_write"
    }));
    let run = run_id(&root);
    assert_eq!(d.wait_done(&run, 20)["status"], "completed");
    let deadline = Instant::now() + Duration::from_secs(5);
    while audio_count(&audio_log, "agent_complete") < 1 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    std::thread::sleep(Duration::from_millis(500));
    let heard = std::fs::read_to_string(&audio_log).unwrap_or_default();
    assert_eq!(audio_count(&audio_log, "agent_started"), 1, "{heard}");
    assert_eq!(audio_count(&audio_log, "agent_complete"), 1, "{heard}");
    assert_eq!(audio_count(&audio_log, "agent_failed"), 0, "{heard}");
    d.kill9();
    d.spawn();
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(std::fs::read_to_string(&audio_log).unwrap_or_default(), heard, "restart replays nothing");
}

/// AC-279 account fallback when an Auto start is chosen: Auto passes over an allowed account that
/// is signed out (Codex's `login status` says "Not logged in" and its `account/read` has no
/// account: the fixture's `signed-out` file) and runs on the signed-in one, so nothing needs the owner and no sign-in line
/// plays. With every allowed account signed out, the start is answered at once as paused and no
/// agent runs, so nothing plays either. A sign-in lost during a task is the stop and move cases in
/// `audio_twelve.rs`.
#[test]
fn ac279_auto_start_passes_a_signed_out_account_with_no_sign_in_line() {
    let files = tmp();
    let checkout = repo(&files.path().join("repo"));
    let ids = files.path().join("identities");
    let meters = files.path().join("meters");
    let system = files.path().join("system");
    let net = files.path().join("net.json");
    for dir in [&ids, &meters, &system] { std::fs::create_dir_all(dir).unwrap(); }
    std::fs::write(&net, r#"{"system":"connected","baseline":{"by_name":true,"by_ip":true},"providers":{"openai":true,"anthropic":true}}"#).unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let audio_log = files.path().join("audio.log");
    let d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
        ("OVERSEER_TEST_NET", net.to_str().unwrap()),
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_ACCOUNT_IDS_DIR", ids.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODES_DIR", meters.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR"),
    ]);
    assert_eq!(enable_test_audio(&d, files.path()), audio_log);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    d.call("overseer.level", json!({"level":"auto"}));
    // The signed-out account has the lighter usage, so only its sign-in keeps Auto off it.
    let away_profile = d.call("profile.create", json!({"name":"Away","harness":"codex"}));
    let away = away_profile["id"].as_str().unwrap().to_string();
    std::fs::write(ids.join(&away), "synthetic-Away-identity").unwrap();
    std::fs::write(meters.join(&away), "5").unwrap();
    std::fs::write(PathBuf::from(away_profile["home"].as_str().unwrap()).join("codex/signed-out"), "synthetic").unwrap();
    let _ = d.try_call("auto.quota.refresh", json!({"profile_id":away}));
    assert_eq!(d.call("profile.status", json!({"id":away}))["logged_in"], false);
    let ready = account(&d, &ids, &meters, "Ready", 40);

    let root = d.call("auto.start", json!({
        "work_unit_id":"ac279-usable-fallback", "repo":checkout,
        "workspace_mode":"worktree", "prompt":"write the sign-in notes",
        "title":"Usable fallback", "allowed_profiles":[away, ready],
        "min_tier":"general", "required_tools":[], "sandbox":"workspace_write"
    }));
    let run = run_id(&root);
    assert_eq!(root["run"]["profile_id"], ready.as_str(), "signed out {away}, ready {ready}: {root}");
    assert_eq!(d.wait_done(&run, 20)["status"], "completed");
    let deadline = Instant::now() + Duration::from_secs(5);
    while audio_count(&audio_log, "agent_complete") < 1 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
    }
    std::thread::sleep(Duration::from_millis(1200));
    let heard = std::fs::read_to_string(&audio_log).unwrap_or_default();
    assert_eq!(audio_count(&audio_log, "agent_started"), 1, "{heard}");
    assert_eq!(audio_count(&audio_log, "agent_complete"), 1, "{heard}");
    for key in ["agent_sign_in_required", "agent_failed", "agent_cannot_continue", "agents_need_attention"] {
        assert_eq!(audio_count(&audio_log, key), 0, "{key}: {heard}");
    }

    let paused = d.call("auto.start", json!({
        "work_unit_id":"ac279-no-signed-in-account", "repo":checkout,
        "workspace_mode":"worktree", "prompt":"write more sign-in notes",
        "title":"No signed-in account", "allowed_profiles":[away],
        "min_tier":"general", "required_tools":[], "sandbox":"workspace_write"
    }));
    assert_eq!(paused["state"], "paused", "{paused}");
    assert!(paused["run"].is_null(), "no agent runs: {paused}");
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(std::fs::read_to_string(&audio_log).unwrap_or_default(), heard, "nothing more plays");
}
