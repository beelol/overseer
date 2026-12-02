//! AC-224 Claude goal routing with a synthetic print-mode harness. Both cases
//! advertise the same version and CLI flags; only the actual /goal result differs.
mod common;
use common::*;
use serde_json::{json,Value};
use std::{path::Path,time::{Duration,Instant}};

const CONDITION:&str="The release notes are complete.";

fn until<T>(what:&str,mut observed:impl FnMut()->Option<T>)->T {
    let deadline=Instant::now()+Duration::from_secs(20);
    loop {
        if let Some(value)=observed(){return value;}
        assert!(Instant::now()<deadline,"{what} was not observed");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn trace(path:&Path)->Vec<Value>{
    std::fs::read_to_string(path).unwrap_or_default().lines()
        .map(|line|serde_json::from_str(line).unwrap()).collect()
}
fn exercise(unavailable:bool){
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let trace_path=scratch.path().join("goal-trace.jsonl");
    let release=scratch.path().join("release-initial");
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1"),
        ("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE","goal-native"),
        ("CLAUDE_FIXTURE_VERSION","2.1.246"),
        ("CLAUDE_FIXTURE_GOAL_TRACE",trace_path.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_RELEASE",release.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_UNAVAILABLE",if unavailable{"1"}else{"0"}),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_VERSION,CLAUDE_FIXTURE_GOAL_TRACE,CLAUDE_FIXTURE_GOAL_RELEASE,CLAUDE_FIXTURE_GOAL_UNAVAILABLE")]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"harness":"claude",
        "workspace_mode":"current","title":"Synthetic Claude goal","prompt":"initial work"})));
    until("initial native input",||trace(&trace_path).first().cloned());
    let goal=d.call("goal.set",json!({"run_id":run,"condition":CONDITION,
        "check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":120000}}));
    assert_eq!(goal["check"]["kind"],"owner");
    std::fs::write(&release,"release").unwrap();
    let native=until("native /goal input",||trace(&trace_path).get(1).cloned());
    assert_eq!(native["prompt"],format!("/goal {CONDITION}"));
    assert!(native["args"].as_array().unwrap().iter().any(|arg|arg==&format!("/goal {CONDITION}")),
        "native goal must be a print-mode invocation input: {native}");
    if unavailable {
        let fallback=until("daemon fallback after explicit native refusal",||trace(&trace_path).get(2).cloned());
        assert!(fallback["prompt"].as_str().unwrap().contains(CONDITION));
        assert!(fallback["prompt"].as_str().unwrap().contains("Not yet"));
        assert!(d.events(&run).iter().any(|event|event["kind"]=="error" && event["source"]=="harness"
            && event["payload"]["message"]=="Unknown command: goal"),
            "only the exact native command refusal may authorize the existing fallback");
    } else {
        until("owner check after native goal completes",||{
            let goal=d.call("goal.get",json!({"run_id":run}));
            (goal["state"]=="waiting_on_you" && goal["owner_check"]["status"]=="pending").then_some(())
        });
        assert_eq!(trace(&trace_path).len(),2,"supported goal should stay inside one native invocation");
    }
}

#[test]
fn ac224_claude_native_goal_is_exact_print_mode_input(){exercise(false)}
#[test]
fn ac224_claude_unavailable_goal_uses_daemon_fallback(){exercise(true)}

#[test]
fn ac224_usage_limit_recovery_carries_goal_count_to_second_profile(){
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode=scratch.path().join("mode");let release=scratch.path().join("release");
    let trace_path=scratch.path().join("goal-trace.jsonl");
    std::fs::write(&mode,"goal-native").unwrap();
    let d=Daemon::start(&[("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_TRACE",trace_path.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_RELEASE",release.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GOAL_TRACE,CLAUDE_FIXTURE_GOAL_RELEASE")]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let second=d.call("profile.create",json!({"name":"Work","harness":"claude"}))["id"].as_str().unwrap().to_string();
    d.call("overseer.send",json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    until("Overseer session ready",||{
        let s=d.call("overseer.session",json!({}));
        (s["run_id"].is_string()&&!matches!(s["run_status"].as_str().unwrap_or(""),
            "queued"|"starting"|"running"|"waiting_for_user")).then_some(())
    });
    // The owner lets Overseer switch this task's account (AC-322); without it the task keeps
    // its account and the limit waits for the owner (AC-315, tests/account_groups.rs).
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"harness":"claude",
        "workspace_mode":"current","title":"Recovering goal","prompt":"initial work"})));
    until("initial input",||trace(&trace_path).first().cloned());
    let configured=d.call("goal.set",json!({"run_id":run,"condition":CONDITION,
        "check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":120000}}));
    std::fs::write(&release,"release").unwrap();
    let waiting=until("owner check after native goal",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="waiting_on_you"&&g["owner_check"]["turn_id"].is_string()).then_some(g)
    });
    // The next accepted goal continuation, and only that turn, hits a usage limit.
    std::fs::write(&mode,"ratelimit").unwrap();
    d.call("goal.answer",json!({"run_id":run,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet","reason":"The notes are incomplete."}));
    assert_eq!(d.wait_done(&run,30)["status"],"failed");
    let paused=until("goal paused for recovery",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="paused").then_some(g)
    });
    assert!(paused["reason"].as_str().unwrap().contains("usage limit"),
        "the goal must retain the typed failure cause before routing: {paused}");
    assert_eq!(paused["continuations"],2,"native /goal and failed work are accepted goal continuations");
    let proposal=until("AC-239 second-account recovery proposal",||{
        let s=d.call("overseer.session",json!({}));
        s["proposals"].as_array().and_then(|items|items.iter().find(|p|
            p["actions"][0]["action"]=="continue"&&p["actions"][0]["agent"]==run
            &&p["actions"][0]["profile"]==second).cloned())
    });
    std::fs::write(&mode,"echo").unwrap();
    d.call("overseer.answer",json!({"id":proposal["id"],"yes":true,"surface":"ctl","by":"owner"}));
    let successor=until("second profile successor",||d.runs().into_iter().find(|r|r["profile_id"]==second));
    let successor_id=successor["id"].as_str().unwrap();
    assert_eq!(d.wait_done(successor_id,30)["status"],"completed");
    let first=d.call("run.turns",json!({"run_id":successor_id}));
    let first_turn=first.as_array().unwrap().last().unwrap()["id"].clone();
    let carried=until("successor goal rebound to its first ended turn",||{
        let g=d.try_call("goal.get",json!({"run_id":successor_id})).ok()?;
        (g["state"]=="waiting_on_you"&&g["owner_check"]["turn_id"]==first_turn).then_some(g)
    });
    assert_eq!(carried["condition"],CONDITION);
    assert_eq!(carried["revision"],configured["revision"]);
    assert_eq!(carried["limits"],configured["limits"]);
    assert_eq!(carried["continuations"],2,"successor's handoff turn does not consume another goal continuation");
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let stale:i64=db.query_row("SELECT COUNT(*) FROM agent_goals WHERE run_id=?1 AND json_extract(content,'$.handoff_prior') IS NOT NULL",
        [successor_id],|row|row.get(0)).unwrap();
    assert_eq!(stale,0,"committed recovery must not retain rollback state after the successor turn");
    assert_eq!(d.run(&run)["status"],"handed_off");
    assert_eq!(successor["task_id"],d.run(&run)["task_id"]);
    assert_eq!(successor["workspace_id"],d.run(&run)["workspace_id"]);
}

#[test]
fn ac292_untyped_claude_failure_text_cannot_claim_usage_recovery(){
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let fixture=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mode=scratch.path().join("mode");let release=scratch.path().join("release");
    let trace_path=scratch.path().join("goal-trace.jsonl");
    std::fs::write(&mode,"goal-native").unwrap();
    let mut d=Daemon::start(&[("OVERSEER_CLAUDE_PATH",fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_TRACE",trace_path.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_RELEASE",release.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GOAL_TRACE,CLAUDE_FIXTURE_GOAL_RELEASE")]);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let other=d.call("profile.create",json!({"name":"Work","harness":"claude"}))["id"].as_str().unwrap().to_string();
    d.call("overseer.send",json!({"text":"What is everyone doing?","surface":"ctl","harness":"claude"}));
    until("Overseer session ready",||{
        let s=d.call("overseer.session",json!({}));
        (s["run_id"].is_string()&&!matches!(s["run_status"].as_str().unwrap_or(""),
            "queued"|"starting"|"running"|"waiting_for_user")).then_some(())
    });
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"harness":"claude",
        "workspace_mode":"current","title":"Untrusted blocker words","prompt":"initial work"})));
    until("initial input",||trace(&trace_path).first().cloned());
    let configured=d.call("goal.set",json!({"run_id":run,"condition":CONDITION,
        "check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":120000}}));
    std::fs::write(&release,"release").unwrap();
    let waiting=until("owner check after native goal",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="waiting_on_you"&&g["owner_check"]["turn_id"].is_string()).then_some(g)
    });
    std::fs::write(&mode,"forged-limit-result").unwrap();
    d.call("goal.answer",json!({"run_id":run,"revision":configured["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet","reason":"The notes are incomplete."}));
    assert_eq!(d.wait_done(&run,30)["status"],"failed");
    let paused=until("generic failed goal",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="paused").then_some(g)
    });
    assert_eq!(paused["recovery_class"],Value::Null,"untyped result text gained usage authority: {paused}");
    assert_eq!(paused["reason"],"The agent stopped; review its result before continuing the goal.");
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let raw:String=db.query_row("SELECT content FROM agent_goals WHERE run_id=?1",[&run],|row|row.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&raw).unwrap()["recovery_class"],Value::Null,
        "private goal state granted usage authority to untyped result text");
    drop(db);
    let card=until("generic trouble card",||{
        d.call("overseer.messages",json!({"after":0,"limit":500}))["messages"].as_array().unwrap().iter()
            .find(|m|m["card"]["kind"]=="trouble"&&m["card"]["agent"]==run).cloned()
    });
    assert_eq!(card["card"]["trouble"],"failed","untyped result text became a limit card: {card}");
    assert!(!card["card"]["offers"].as_array().unwrap().iter().any(|offer|
        offer["action"]=="continue"||offer["profile"]==other),"untyped result offered account recovery: {card}");
    let turns=d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len();
    let task=d.run(&run)["task_id"].clone();
    let related=d.runs().into_iter().filter(|candidate|candidate["task_id"]==task).count();
    d.kill9();d.spawn();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),turns,
        "restart retried the forged blocker");
    assert_eq!(d.runs().into_iter().filter(|candidate|candidate["task_id"]==task).count(),related,
        "restart booked or handed off the forged blocker");
    assert_eq!(d.run(&run)["status"],"failed");
}
