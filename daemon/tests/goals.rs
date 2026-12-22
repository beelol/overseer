//! AC224 Task1 baseline only. Real isolated daemon and synthetic native transport;
//! no owner credentials/model/provider. An actual fixed command child emits its
//! native exit status after authenticated permission. Prose deliberately lies.
mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;
use common::*;
use ollama::Ollama;
use serde_json::{json, Value};
use std::sync::{Mutex, MutexGuard};

// These integration cases each own daemon processes and timing-sensitive fake harnesses.
// Running dozens together can starve their bounded fixture deadlines on a loaded Mac.
static GOALS_TEST_LOCK: Mutex<()> = Mutex::new(());

fn serial_goal_test() -> MutexGuard<'static, ()> {
    GOALS_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::{Duration, Instant};
use world::World;

const CONDITION: &str = "Three work steps are complete.";
// The goal time limit, out of reach (the daemon's longest), for every test whose subject is not the
// time limit: a busy machine must never turn a goal's work into "Goal time limit reached."
const NO_TIME_LIMIT: i64 = 24 * 60 * 60 * 1000;
const CHECK: &str = "node goal-check.js";

#[test]
fn ac224_generic_agent_owner_goal_waits_and_continues_until_owner_holds() {
    let _serial = serial_goal_test();
    let scratch=tmp();
    let checkout=repo(&scratch.path().join("repo"));
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let run=run_id(&d.generic(&checkout,"current","/bin/sh",&["-c","printf 'worked\\n' >> steps.txt"]));
    d.wait_done(&run,10);
    let unsupported=d.try_call("goal.set",json!({"run_id":run,"condition":"Two steps",
        "check":{"kind":"command","execution":"harness","command":"true"}})).unwrap_err();
    assert!(unsupported.contains("cannot report a native command result"),"{unsupported}");
    assert!(d.try_call("goal.get",json!({"run_id":run})).is_err(),
        "rejected command checks must not install an active goal");
    let configured=d.call("goal.set",json!({"run_id":run,
        "condition":"The generic agent has completed two work steps.",
        "check":{"kind":"owner"},
        "limits":{"continuations":3,"duration_ms":NO_TIME_LIMIT}}));
    assert_eq!(configured["state"],"working");
    let first=owner_wait(&d,&run,1);
    assert_eq!(first["continuations"],0);
    let next=d.call("goal.answer",json!({"run_id":run,"revision":first["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"Only one step is complete; do another."}));
    assert_eq!(next["state"],"working");
    let second=owner_wait(&d,&run,2);
    assert_eq!(second["continuations"],1);
    let done=d.call("goal.answer",json!({"run_id":run,"revision":second["revision"],
        "turn_id":second["owner_check"]["turn_id"],"answer":"holds",
        "reason":"Both steps are complete."}));
    assert_eq!(done["state"],"done");
    assert_eq!(std::fs::read_to_string(checkout.join("steps.txt")).unwrap(),"worked\nworked\n");
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),2);
}

#[test]
fn ac224_opencode_owner_goal_continues_until_owner_holds() {
    let _serial = serial_goal_test();
    let scratch=tmp();
    let checkout=repo(&scratch.path().join("repo"));
    let fixture=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d=Daemon::start(&[("OVERSEER_OPENCODE_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let profile=d.call("profile.create",json!({"name":"Goal fixture","harness":"opencode"}));
    let created=d.call("task.create",json!({"repo":checkout,"workspace_mode":"current",
        "harness":"opencode","profile_id":profile["id"],"title":"OpenCode goal fixture",
        "prompt":"write steps.txt first"}));
    let run=run_id(&created);
    assert_eq!(d.wait_done(&run,15)["status"],"completed");
    assert_eq!(std::fs::read_to_string(checkout.join("steps.txt")).unwrap(),"first\n");
    let unqualified=d.try_call("goal.set",json!({"run_id":run,"condition":"Two steps",
        "check":{"kind":"command","execution":"harness","command":"true"}})).unwrap_err();
    assert!(unqualified.contains("command checks are not yet qualified"),"{unqualified}");
    let configured=d.call("goal.set",json!({"run_id":run,
        "condition":"The owner says the OpenCode work is complete.",
        "check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":NO_TIME_LIMIT}}));
    let first=owner_wait(&d,&run,1);
    assert_eq!(first["revision"],configured["revision"]);
    d.call("goal.answer",json!({"run_id":run,"revision":first["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":"Inspect the first step again."}));
    let second=owner_wait(&d,&run,2);
    assert_eq!(second["continuations"],1);
    let turns=d.call("run.turns",json!({"run_id":run}));
    assert!(turns[1]["prompt"].as_str().unwrap().contains("Inspect the first step again."));
    let done=d.call("goal.answer",json!({"run_id":run,"revision":second["revision"],
        "turn_id":second["owner_check"]["turn_id"],"answer":"holds",
        "reason":"The owner has inspected it."}));
    assert_eq!(done["state"],"done");
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),2);
}

#[test]
fn ac224_local_opencode_serve_owner_goal_continues_until_owner_holds() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let ollama=Ollama::start();
    ollama.install(ollama::qwen3_coder_30b()).install(ollama::qwen3_coder_30b_64k());
    let world=World::new();
    let fixture=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let d=world.start(&ollama.url(),&[("OVERSEER_OPENCODE_PATH",fixture.to_str().unwrap()),
        ("OVERSEER_TEST_AUTO_DISABLED","1")]);
    // Ask first, named: an unnamed mode is Auto (AC-328), which would not ask.
    let created=d.call("task.create",json!({"repo":checkout,"workspace_mode":"current","permission_mode":"manual",
        "harness":"opencode-serve","title":"Local OpenCode goal fixture",
        "prompt":"write steps.txt first"}));
    let run=run_id(&created);
    let waiting=d.wait_status(&run,|status|status=="waiting_for_user",20);
    let request=&waiting["attention"];
    assert_eq!(request["kind"],"permission");
    assert_eq!(request["tool"],"edit: steps.txt");
    d.call("run.permission",json!({"run_id":run,
        "request_id":request["request_id"],"allow":true}));
    assert_eq!(d.wait_done(&run,25)["status"],"completed");
    assert_eq!(std::fs::read_to_string(checkout.join("steps.txt")).unwrap(),"first\n");
    let unqualified=d.try_call("goal.set",json!({"run_id":run,"condition":"Two steps",
        "check":{"kind":"command","execution":"harness","command":"true"}})).unwrap_err();
    assert!(unqualified.contains("command checks are not yet qualified"),"{unqualified}");
    let configured=d.call("goal.set",json!({"run_id":run,
        "condition":"The owner says local OpenCode work is complete.",
        "check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":NO_TIME_LIMIT}}));
    let first=owner_wait(&d,&run,1);
    assert_eq!(first["revision"],configured["revision"]);
    // The fixture ignores prose. Ask it to recall the file from the first turn so
    // continuing the goal requires a real reply from the same native session.
    let reason = "Inspect the first step again; recall;";
    d.call("goal.answer",json!({"run_id":run,"revision":first["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"not_yet",
        "reason":reason}));
    let second=owner_wait(&d,&run,2);
    assert_eq!(second["continuations"],1);
    assert!(d.call("run.turns",json!({"run_id":run}))[1]["prompt"].as_str().unwrap()
        .contains(reason));
    assert!(d.events(&run).iter().any(|e| e["kind"] == "output"
        && e["payload"]["role"] == "assistant" && e["payload"]["text"] == "steps.txt"),
        "The second turn must remember the file the first turn wrote.");
    let done=d.call("goal.answer",json!({"run_id":run,"revision":second["revision"],
        "turn_id":second["owner_check"]["turn_id"],"answer":"holds",
        "reason":"The owner inspected the local run."}));
    assert_eq!(done["state"],"done");
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),2);
}

#[test]
fn an_older_agent_card_keeps_its_own_goal_when_the_task_has_a_newer_run() {
    let _serial = serial_goal_test();
    let temp=tmp();
    let checkout=repo(&temp.path().join("repo"));
    let (d,run)=start(&checkout,temp.path());
    let goal=set_owner(&d,&run,None);
    let newer="fixture-newer-run";
    let conn=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    conn.execute("INSERT INTO runs(id,task_id,harness,workspace_id,status,created_ms,title)
        SELECT ?2,task_id,harness,workspace_id,'completed',created_ms+1,'Later agent'
        FROM runs WHERE id=?1",rusqlite::params![run,newer]).unwrap();
    let state=d.call("state",json!({}));
    let older=state["runs"].as_array().unwrap().iter().find(|r|r["id"]==run).unwrap();
    assert_eq!(older["goal"]["condition"],goal["condition"],
        "opening the older agent chat must still show the goal it owns");
    let later=state["runs"].as_array().unwrap().iter().find(|r|r["id"]==newer).unwrap();
    assert!(later["goal"].is_null(),"a newer unrelated run must not inherit the older run's goal");
    std::fs::write(temp.path().join("release-initial"),b"release").unwrap();
}

fn until<T>(description: &str, read: impl FnMut() -> Option<T>) -> T {
    until_observed(description,read,||{})
}
fn until_observed<T>(description: &str, mut read: impl FnMut() -> Option<T>, timeout: impl FnOnce()) -> T {
    // An upper bound only: every caller polls exact state. A goal's turns each start the account's
    // Codex app server afresh (it stops after its last agent), so ten turns take a while.
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        if let Some(value) = read() { return value; }
        if Instant::now()>=end {
            timeout();
            panic!("{description} did not reach its exact receipt");
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn trace(path: &Path) -> Vec<Value> {
    std::fs::read_to_string(path).unwrap_or_default().lines()
        .map(|line| serde_json::from_str(line).unwrap()).collect()
}
// Failure only, before fixture guards remove their owned homes. Read-only SQL
// avoids additional RPC/reconcile effects; a bounded busy wait cannot hide the
// original assertion. No launch capabilities, envelopes or owner data are dumped.
fn diagnostic(d:&Daemon,run:&str,path:&Path) {
    let observed=(|| -> rusqlite::Result<Value> {
        let conn=rusqlite::Connection::open_with_flags(d.home.path().join("overseer.sqlite"),rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        conn.busy_timeout(Duration::from_millis(50))?;
        let queries=[
            ("goal","SELECT json_object('revision',revision,'state',json_extract(content,'$.state'),'phase',json_extract(content,'$.phase'),'reason',json_extract(content,'$.reason'),'turn',json_extract(content,'$.turn'),'continuations',json_extract(content,'$.continuations'),'checks',json_extract(content,'$.checks')) FROM agent_goals WHERE run_id=?1"),
            ("run","SELECT json_object('status',status,'generation',process_generation,'exit_reason',exit_reason) FROM runs WHERE id=?1"),
            ("turns","SELECT json_object('id',id,'n',n,'status',status,'ended_ms',ended_ms,'prompt',substr(prompt,1,2048)) FROM turns WHERE run_id=?1 ORDER BY n DESC LIMIT 8"),
            ("queue","SELECT json_object('row',q.rowid,'source',q.source,'text',substr(q.text,1,2048),'delivered_ms',q.delivered_ms,'goal_revision',g.revision,'goal_role',g.role) FROM queued_messages q LEFT JOIN agent_goal_queue g ON g.queue_row=q.rowid WHERE q.run_id=?1 ORDER BY q.rowid DESC LIMIT 8"),
            ("bindings","SELECT json_object('turn',turn_id,'revision',revision,'role',role,'accepted',accepted,'native_turn',native_turn,'generation',generation) FROM agent_goal_turns WHERE run_id=?1 ORDER BY rowid DESC LIMIT 8"),
            ("requests","SELECT json_object('generation',generation,'revision',revision,'lifecycle',lifecycle,'family',json_extract(projection,'$.family')) FROM native_pending_requests WHERE process_run_id=?1 ORDER BY arrival_seq DESC LIMIT 8"),
            ("overseer_turns","SELECT json_object('session',session_id,'cause',cause,'turn',turn_id,'ts',ts) FROM overseer_turns WHERE ?1 IS NOT NULL ORDER BY rowid DESC LIMIT 8"),
            ("overseer_sessions","SELECT json_object('id',id,'run',run_id,'last_cause',last_cause,'last_turn_ms',last_turn_ms) FROM overseer_sessions WHERE ?1 IS NOT NULL ORDER BY started_ms DESC LIMIT 4")];
        let mut result=json!({});
        for (key,sql) in queries {
            let mut stmt=conn.prepare(sql)?;
            let rows=stmt.query_map([run],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
            result[key]=Value::Array(rows.into_iter().map(|s|serde_json::from_str(&s).unwrap()).collect());
        }
        Ok(result)
    })();
    let rows=std::fs::read_to_string(path).unwrap_or_default().lines()
        .filter_map(|line|serde_json::from_str::<Value>(line).ok()).collect::<Vec<_>>()
        .into_iter().rev().take(16).map(|mut row|{
        if let Some(prompt)=row["prompt"].as_str() {row["prompt"]=json!(prompt.chars().take(2048).collect::<String>());}
        row
    }).collect::<Vec<_>>();
    let log=std::fs::read_to_string(d.home.path().join("overseerd.log")).unwrap_or_default().lines()
        .filter(|line|line.contains("goal")||line.contains("queue")) .rev().take(16)
        .map(|line|line.chars().take(512).collect::<String>()).collect::<Vec<_>>();
    eprintln!("GOAL_TIMEOUT_OBSERVATION {}",json!({"state":observed.map_err(|e|e.to_string()),"native_trace_latest_first":rows,"goal_log_latest_first":log}));
}
fn start(checkout: &Path, scratch: &Path) -> (Daemon, String) {
    start_with(checkout,scratch,&[])
}
fn start_with(checkout:&Path,scratch:&Path,extra:&[(&str,&str)]) -> (Daemon,String) {
    std::fs::write(checkout.join("goal-check.js"),
        "const fs=require('fs'); const n=Number(fs.readFileSync('goal-progress','utf8'));\nconsole.log(n>=3?'holds: three work steps':'not yet: '+n+' of three work steps'); process.exit(n>=3?0:1);\n").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/goal-command-fixture.js");
    let log = scratch.join("native.jsonl"); let release = scratch.join("release-initial");
    let mut environment=vec![("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("GOAL_FIXTURE_TRACE", log.to_str().unwrap()),
        ("GOAL_FIXTURE_RELEASE", release.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "GOAL_FIXTURE_TRACE,GOAL_FIXTURE_RELEASE,GOAL_FIXTURE_NO_PROGRESS,GOAL_FIXTURE_ORDINARY_RELEASE,GOAL_FIXTURE_DUPLICATE_WORK_END,GOAL_FIXTURE_WORK_FAILURE"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1")];
    environment.extend_from_slice(extra);
    let d=Daemon::start(&environment);
    let run = run_id(&d.call("task.create", json!({"repo":checkout,"harness":"codex-app",
        "workspace_mode":"current","title":"Owned command goal","prompt":"initial work"})));
    until("actual first work turn before goal setting", || trace(&log).iter()
        .any(|row| row["role"] == "work").then_some(()));
    (d, run)
}
fn set(d: &Daemon, run: &str) -> Value {
    set_limits(d,run,json!({"continuations":3,"duration_ms":NO_TIME_LIMIT}))
}
fn set_limits(d:&Daemon,run:&str,limits:Value) -> Value {
    let result = d.try_call("goal.set", json!({"run_id":run,"condition":CONDITION,
        "check":{"kind":"command","command":CHECK,"execution":"harness"},
        "limits":limits}));
    assert!(result.is_ok(), "owner command goal must be accepted durably: {result:?}");
    let goal = result.unwrap();
    assert_eq!(goal["state"], "working");
    assert_eq!(goal["condition"], CONDITION);
    assert_eq!(goal["check"]["command"], CHECK);
    assert!(goal["revision"].as_i64().is_some_and(|n| n > 0));
    goal
}
fn pending(d: &Daemon) -> Option<(String, Value)> {
    for run in d.runs() {
        let id = run["id"].as_str().unwrap();
        let requests = d.call("run.requests", json!({"run_id":id}));
        for request in requests["requests"].as_array().unwrap() {
            if request["family"] == "command" && request["lifecycle"] == "pending" {
                return Some((id.to_string(), request.clone()));
            }
        }
    }
    None
}
fn approve(d: &Daemon, run: &str, request: &Value) {
    let vectors: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
    let answer = vectors.iter().find(|v| v["name"] == "command_command_accept").unwrap()["answer"].clone();
    d.call("run.request.answer", json!({"run_id":run,"request_key":request["key"],
        "revision":request["revision"],"answer":answer}));
}

#[test]
fn ac224_command_goal_continues_until_exact_native_exit_holds() {
    let _serial = serial_goal_test();
    let scratch = tmp(); let checkout = repo(&scratch.path().join("repo"));
    let (d, run) = start(&checkout, scratch.path());
    let configured = set(&d, &run);
    std::fs::write(scratch.path().join("release-initial"), "release").unwrap();
    let final_goal = until_observed("command goal holds after real command approvals", || {
        if let Some((checker, request)) = pending(&d) { approve(&d, &checker, &request); }
        let goal = d.call("goal.get", json!({"run_id":run}));
        (goal["state"] == "done").then_some(goal)
    }, ||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(final_goal["revision"], configured["revision"]);
    assert_eq!(final_goal["continuations"], 2, "two actual work continuations, not check/model turns");
    let rows = trace(&scratch.path().join("native.jsonl"));
    let work = rows.iter().filter(|row| row["role"] == "work").collect::<Vec<_>>();
    assert_eq!(work.len(), 3);
    for row in &work[1..] {
        let prompt = row["prompt"].as_str().unwrap();
        assert!(prompt.contains(CONDITION) && prompt.contains("not yet:"), "condition and actual failing output: {prompt}");
    }
    let commands = rows.iter().filter(|row| row["role"] == "check").collect::<Vec<_>>();
    assert_eq!(commands.iter().map(|row| row["exitCode"].as_i64().unwrap()).collect::<Vec<_>>(), vec![1,1,0],
        "assistant always claims passed: only actual native command status can settle");
    let checks = final_goal["checks"].as_array().unwrap();
    assert_eq!(checks.len(), 3);
    for (check, command) in checks.iter().zip(commands) {
        assert_eq!(check["goal_revision"], configured["revision"]);
        assert_eq!(check["command"], CHECK);
        assert_eq!(check["exit_code"], command["exitCode"]);
        assert_eq!(check["evidence"], command["output"]);
        assert!(!check["run_id"].as_str().unwrap().is_empty());
        assert!(!check["turn_id"].as_str().unwrap().is_empty());
        assert!(!check["tool_id"].as_str().unwrap().is_empty());
    }
    assert_eq!(std::fs::read_to_string(checkout.join("goal-progress")).unwrap(), "3\n");
    assert!(d.call("run.queued", json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
}

#[test]
fn ac292_owner_approved_missing_directory_is_repaired_once_across_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());
    std::fs::write(checkout.join("goal-check.js"),
        "const fs=require('fs'); if (!fs.existsSync('fixture-cache')) { console.log('OVERSEER_MISSING_DIRECTORY: fixture-cache'); process.exit(1); } console.log('holds: fixture-cache exists');\n").unwrap();
    let configured=d.call("goal.set",json!({"run_id":run,
        "condition":"The fixture-cache directory exists.",
        "check":{"kind":"command","command":CHECK,"execution":"harness"},
        "repair":{"kind":"create_directory","path":"fixture-cache"},
        "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let (checker,request)=until("first exact command approval",||pending(&d));
    d.call("agent.hold",json!({"run_id":run,"reason":"restart before bounded repair","by":"owner"}));
    approve(&d,&checker,&request);
    let planned=until("one durable repair plan from exact failed check",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["repairs"].as_array().is_some_and(|r|r.len()==1)).then_some(goal)
    });
    assert_eq!(planned["repairs"][0]["path"],"fixture-cache");
    assert_eq!(planned["repairs"][0]["status"],"planned");
    assert_eq!(planned["repairs"][0]["authority"],"owner_goal_set");
    let attempt_key=planned["repairs"][0]["key"].as_str().unwrap().to_string();
    assert!(attempt_key.contains("fixture-cache"));
    assert!(planned["repairs"][0]["diagnosis"].as_str().unwrap().contains("worktree confirms"));
    assert!(planned["repairs"][0]["permission_basis"].as_str().unwrap().contains("owner approved"));
    assert_eq!(planned["repairs"][0]["evidence"],"OVERSEER_MISSING_DIRECTORY: fixture-cache\n");
    assert!(!checkout.join("fixture-cache").exists(),"a hold must defer the repair effect");
    d.kill9();d.spawn();
    let restored=d.call("goal.get",json!({"run_id":run}));
    assert_eq!(restored["repairs"].as_array().unwrap().len(),1);
    assert_eq!(restored["repairs"][0]["key"],attempt_key);
    d.call("agent.release",json!({"run_id":run,"by":"owner"}));
    let done=until("bounded directory repair and exact recheck",||{
        if let Some((checker,request))=pending(&d){approve(&d,&checker,&request);}
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    });
    assert_eq!(done["revision"],configured["revision"]);
    assert_eq!(done["repairs"].as_array().unwrap().len(),1);
    assert_eq!(done["repairs"][0]["status"],"completed");
    assert_eq!(done["repairs"][0]["key"],attempt_key);
    assert_eq!(done["repairs"][0]["outcome"],"created the approved directory");
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(done["checks"][0]["evidence"],"OVERSEER_MISSING_DIRECTORY: fixture-cache\n");
    assert_eq!(done["continuations"],0,"repair rechecks without a generic work loop");
    assert!(checkout.join("fixture-cache").is_dir());
    d.kill9();d.spawn();
    assert_eq!(d.call("goal.get",json!({"run_id":run})),done,"restart must not replay a completed repair");
}

#[test]
fn ac292_repair_rejects_unsafe_paths_and_an_unconfirmed_missing_directory() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (d,run)=start(&checkout,scratch.path());
    for path in ["../escape",".hidden","nested/cache","bad name"] {
        let rejected=d.try_call("goal.set",json!({"run_id":run,"condition":"Directory exists",
            "check":{"kind":"command","command":CHECK,"execution":"harness"},
            "repair":{"kind":"create_directory","path":path}})).unwrap_err();
        assert!(rejected.contains("normalized"),"{path}: {rejected}");
    }
    assert!(d.try_call("goal.get",json!({"run_id":run})).is_err());
    std::fs::write(checkout.join("goal-check.js"),
        "console.log('OVERSEER_MISSING_DIRECTORY: fixture-cache'); process.exit(1);\n").unwrap();
    std::fs::write(checkout.join("fixture-cache"),"existing file").unwrap();
    let goal=d.call("goal.set",json!({"run_id":run,"condition":"Directory exists",
        "check":{"kind":"command","command":CHECK,"execution":"harness"},
        "repair":{"kind":"create_directory","path":"fixture-cache"},
        "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let (checker,request)=until("unconfirmed cause command approval",||pending(&d));
    approve(&d,&checker,&request);
    let paused=until("existing nondirectory target refuses repair",||{
        let current=d.call("goal.get",json!({"run_id":run}));
        (current["state"]=="paused").then_some(current)
    });
    assert_eq!(paused["revision"],goal["revision"]);
    assert!(paused["reason"].as_str().unwrap().contains("does not confirm"));
    assert!(paused["repairs"].as_array().unwrap().is_empty());
    assert_eq!(std::fs::read_to_string(checkout.join("fixture-cache")).unwrap(),"existing file");
    assert!(!scratch.path().join("escape").exists());
}

#[test]
fn ac292_repair_requires_matching_evidence_and_owner_approval() {
    let _serial = serial_goal_test();
    for (approved,marker) in [(false,"fixture-cache"),(true,"other-cache")] {
        let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
        let (d,run)=start(&checkout,scratch.path());
        std::fs::write(checkout.join("goal-check.js"),format!(
            "console.log('OVERSEER_MISSING_DIRECTORY: {marker}'); process.exit(1);\n")).unwrap();
        let mut input=json!({"run_id":run,"condition":"Directory exists",
            "check":{"kind":"command","command":CHECK,"execution":"harness"},
            "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}});
        if approved {input["repair"]=json!({"kind":"create_directory","path":"fixture-cache"});}
        d.call("goal.set",input);
        std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
        let (checker,request)=until("untrusted cause command approval",||pending(&d));
        d.call("agent.hold",json!({"run_id":run,"reason":"inspect first check","by":"owner"}));
        approve(&d,&checker,&request);
        let checked=until("first exact check without repair",||{
            let current=d.call("goal.get",json!({"run_id":run}));
            (current["checks"].as_array().is_some_and(|c|c.len()==1)).then_some(current)
        });
        assert!(checked["repairs"].as_array().unwrap().is_empty());
        assert!(!checkout.join("fixture-cache").exists());
    }
}

#[test]
fn ac292_denied_native_command_cannot_authorize_repair() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (d,run)=start(&checkout,scratch.path());
    std::fs::write(checkout.join("goal-check.js"),
        "console.log('OVERSEER_MISSING_DIRECTORY: fixture-cache'); process.exit(1);\n").unwrap();
    d.call("goal.set",json!({"run_id":run,"condition":"Directory exists",
        "check":{"kind":"command","command":CHECK,"execution":"harness"},
        "repair":{"kind":"create_directory","path":"fixture-cache"},
        "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let (checker,request)=until("command awaiting owner decision",||pending(&d));
    let vectors:Vec<Value>=serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
    let deny=vectors.iter().find(|v|v["name"]=="command_command_decline").unwrap()["answer"].clone();
    d.call("run.request.answer",json!({"run_id":checker,"request_key":request["key"],
        "revision":request["revision"],"answer":deny}));
    let paused=until("denied command pauses without exact result",||{
        let current=d.call("goal.get",json!({"run_id":run}));
        (current["state"]=="paused").then_some(current)
    });
    assert!(paused["repairs"].as_array().unwrap().is_empty());
    assert!(!checkout.join("fixture-cache").exists());
}

#[test]
fn ac292_owner_repair_cannot_widen_a_read_only_run() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let fixture=repo_root().join("fixtures/fake-harness/goal-command-fixture.js");
    let trace=scratch.path().join("native.jsonl");
    let release=scratch.path().join("release-initial");
    let d=Daemon::start(&[("OVERSEER_CODEX_PATH",fixture.to_str().unwrap()),
        ("GOAL_FIXTURE_TRACE",trace.to_str().unwrap()),
        ("GOAL_FIXTURE_RELEASE",release.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","GOAL_FIXTURE_TRACE,GOAL_FIXTURE_RELEASE"),
        ("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"harness":"codex-app",
        "workspace_mode":"current","sandbox":"read_only","title":"Read-only repair fixture",
        "prompt":"initial work"})));
    until("read-only run has an initial turn",||{
        let turns=d.call("run.turns",json!({"run_id":run}));
        (!turns.as_array()?.is_empty()).then_some(())
    });
    let error=d.try_call("goal.set",json!({"run_id":run,"condition":"Directory exists",
        "check":{"kind":"command","command":CHECK,"execution":"harness"},
        "repair":{"kind":"create_directory","path":"fixture-cache"}})).unwrap_err();
    assert!(error.contains("read-only"),"{error}");
    assert!(d.try_call("goal.get",json!({"run_id":run})).is_err());
    assert!(!checkout.join("fixture-cache").exists());
    std::fs::write(&release,"release").unwrap();
}

fn digest(bytes:&[u8])->String {format!("{:x}",Sha256::digest(bytes))}
fn file_repair_check(path:&str,before:&str,after:&str)->String {
    format!("const fs=require('fs'),crypto=require('crypto'); const p='{path}', b='{before}', a='{after}';\nconst value=fs.readFileSync(p); const actual=crypto.createHash('sha256').update(value).digest('hex');\nif (actual!==a) {{ console.log(`OVERSEER_FILE_CONTENT_MISMATCH: ${{p}}:${{actual}}:${{a}}`); process.exit(1); }} console.log('holds: exact fixture value');\n")
}
fn file_repair(path:&str,before:&str,after:&str,replacement:&str)->Value {
    json!({"kind":"replace_exact_text","path":path,"before_sha256":before,
        "after_sha256":after,"replacement":replacement})
}

#[test]
fn ac292_owner_approved_failing_test_is_repaired_once_across_post_write_crash() {
    let _serial = serial_goal_test();
    use std::os::unix::fs::MetadataExt;
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let net=scratch.path().join("net.json");std::fs::write(&net,"{}").unwrap();let net_s=net.to_str().unwrap();
    let crash=scratch.path().join("repair-written");let crash_s=crash.to_str().unwrap();
    let (mut d,run)=start_with(&checkout,scratch.path(),&[("OVERSEER_TEST_NET",net_s),
        ("OVERSEER_TEST_GOAL_FILE_REPAIR_CRASH",crash_s)]);
    let before=digest(b"wrong\n");let after=digest(b"right\n");
    std::fs::write(checkout.join("fixture-value.txt"),"wrong\n").unwrap();
    std::fs::write(checkout.join("goal-check.js"),file_repair_check("fixture-value.txt",&before,&after)).unwrap();
    let configured=d.call("goal.set",json!({"run_id":run,
        "condition":"The exact fixture test passes.",
        "check":{"kind":"command","command":CHECK,"execution":"harness"},
        "repair":file_repair("fixture-value.txt",&before,&after,"right\n"),
        "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
    assert_eq!(configured["approved_repair"]["kind"],"replace_exact_text");
    assert_eq!(configured["approved_repair"]["path"],"fixture-value.txt");
    assert_eq!(configured["approved_repair"]["before_sha256"],before);
    assert_eq!(configured["approved_repair"]["after_sha256"],after);
    assert!(!configured.to_string().contains("right\\n"),"public goal must omit replacement bytes");
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let (checker,request)=until("first exact failing-test command approval",||pending(&d));
    approve(&d,&checker,&request);
    until("post-write crash seam",||crash.exists().then_some(()));
    assert_eq!(std::fs::read_to_string(checkout.join("fixture-value.txt")).unwrap(),"right\n");
    let written_inode=std::fs::metadata(checkout.join("fixture-value.txt")).unwrap().ino();
    d.kill9();
    d.env.retain(|(key,_)|key!="OVERSEER_TEST_GOAL_FILE_REPAIR_CRASH");
    d.spawn();
    let done=until("recovered repair exact recheck",||{
        if let Some((checker,request))=pending(&d){approve(&d,&checker,&request);}
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    });
    assert_eq!(done["revision"],configured["revision"]);
    assert_eq!(done["continuations"],0,"repair and recheck spend no generic work turn");
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(done["repairs"].as_array().unwrap().len(),1);
    assert_eq!(done["repairs"][0]["status"],"completed");
    assert!(done["repairs"][0]["outcome"].as_str().unwrap().contains("already present"));
    assert_eq!(std::fs::metadata(checkout.join("fixture-value.txt")).unwrap().ino(),written_inode,
        "restart must reconcile the after digest without rewriting the file");
    d.kill9();d.spawn();
    assert_eq!(d.call("goal.get",json!({"run_id":run})),done);
    assert_eq!(std::fs::metadata(checkout.join("fixture-value.txt")).unwrap().ino(),written_inode);
}

#[test]
fn ac292_exact_text_repair_refuses_untrusted_ambiguous_or_unsafe_authority() {
    let _serial = serial_goal_test();
    let before=digest(b"wrong\n");let after=digest(b"right\n");
    {
        let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));let (d,run)=start(&checkout,scratch.path());
        for repair in [
            file_repair("fixture-value.txt","short",&after,"right\n"),
            file_repair("fixture-value.txt",&before,&digest(b"different"),"right\n"),
            file_repair("fixture-value.txt",&before,&digest(&vec![b'x';8193]),&"x".repeat(8193)),
        ] {
            assert!(d.try_call("goal.set",json!({"run_id":run,"condition":"Test passes",
                "check":{"kind":"command","command":CHECK,"execution":"harness"},"repair":repair})).is_err());
        }
        std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    }
    for path in ["../escape","/tmp/escape","nested/value.txt",".hidden"] {
        let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));let (d,run)=start(&checkout,scratch.path());
        let error=d.try_call("goal.set",json!({"run_id":run,"condition":"Test passes",
            "check":{"kind":"command","command":CHECK,"execution":"harness"},
            "repair":file_repair(path,&before,&after,"right\n")})).unwrap_err();
        assert!(error.contains("normalized"),"{path}: {error}");
        std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    }
    for (name,setup,output) in [
        ("forged prose",0,"ordinary assertion failure\n".to_string()),
        ("mismatched path",0,format!("OVERSEER_FILE_CONTENT_MISMATCH: other.txt:{before}:{after}\n")),
        ("mismatched digest",0,format!("OVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt:{}:{after}\n",digest(b"other"))),
        ("malformed",0,"OVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt\n".to_string()),
        ("conflicting",0,format!("OVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt:{before}:{after}\nOVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt:{before}:{after}\n")),
        ("directory",1,format!("OVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt:{before}:{after}\n")),
        ("symlink",2,format!("OVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt:{before}:{after}\n")),
        ("nonregular",3,format!("OVERSEER_FILE_CONTENT_MISMATCH: fixture-value.txt:{before}:{after}\n")),
    ] {
        let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));let (d,run)=start(&checkout,scratch.path());
        match setup {
            0=>std::fs::write(checkout.join("fixture-value.txt"),"wrong\n").unwrap(),
            1=>std::fs::create_dir(checkout.join("fixture-value.txt")).unwrap(),
            2=>{std::fs::write(checkout.join("outside.txt"),"wrong\n").unwrap();std::os::unix::fs::symlink("outside.txt",checkout.join("fixture-value.txt")).unwrap();},
            3=>{let _listener=std::os::unix::net::UnixListener::bind(checkout.join("fixture-value.txt")).unwrap();
                std::fs::write(checkout.join("goal-check.js"),format!("console.log({}); process.exit(1);\n",serde_json::to_string(output.trim()).unwrap())).unwrap();
                d.call("goal.set",json!({"run_id":run,"condition":"Test passes","check":{"kind":"command","command":CHECK,"execution":"harness"},"repair":file_repair("fixture-value.txt",&before,&after,"right\n"),"limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
                std::fs::write(scratch.path().join("release-initial"),"release").unwrap();let (checker,request)=until("unsafe repair check",||pending(&d));d.call("agent.hold",json!({"run_id":run,"reason":"inspect refusal","by":"owner"}));approve(&d,&checker,&request);
                let checked=until("unsafe repair refused",||{let g=d.call("goal.get",json!({"run_id":run}));(g["checks"].as_array().is_some_and(|v|v.len()==1)).then_some(g)});assert!(checked["repairs"].as_array().unwrap().is_empty(),"{name}: {checked}");continue;},
            _=>unreachable!(),
        }
        std::fs::write(checkout.join("goal-check.js"),format!("console.log({}); process.exit(1);\n",serde_json::to_string(output.trim()).unwrap())).unwrap();
        d.call("goal.set",json!({"run_id":run,"condition":"Test passes",
            "check":{"kind":"command","command":CHECK,"execution":"harness"},
            "repair":file_repair("fixture-value.txt",&before,&after,"right\n"),
            "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
        std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
        let (checker,request)=until("untrusted repair check",||pending(&d));
        d.call("agent.hold",json!({"run_id":run,"reason":"inspect refusal","by":"owner"}));approve(&d,&checker,&request);
        let checked=until("untrusted repair refused",||{let g=d.call("goal.get",json!({"run_id":run}));
            (g["checks"].as_array().is_some_and(|v|v.len()==1)).then_some(g)});
        assert!(checked["repairs"].as_array().unwrap().is_empty(),"{name}: {checked}");
        if setup==0 {assert_eq!(std::fs::read_to_string(checkout.join("fixture-value.txt")).unwrap(),"wrong\n");}
    }
}

#[test]
fn ac292_exact_text_repair_blocks_changed_content_or_changed_permission_before_effect() {
    let _serial = serial_goal_test();
    for permission_change in [false,true] {
        let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));let (d,run)=start(&checkout,scratch.path());
        let before=digest(b"wrong\n");let after=digest(b"right\n");
        std::fs::write(checkout.join("fixture-value.txt"),"wrong\n").unwrap();
        std::fs::write(checkout.join("goal-check.js"),file_repair_check("fixture-value.txt",&before,&after)).unwrap();
        d.call("goal.set",json!({"run_id":run,"condition":"Test passes",
            "check":{"kind":"command","command":CHECK,"execution":"harness"},
            "repair":file_repair("fixture-value.txt",&before,&after,"right\n"),
            "limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
        std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
        let (checker,request)=until("repair check before owner hold",||pending(&d));
        d.call("agent.hold",json!({"run_id":run,"reason":"change authority before effect","by":"owner"}));
        approve(&d,&checker,&request);
        let planned=until("durable exact text repair plan",||{let g=d.call("goal.get",json!({"run_id":run}));
            (g["repairs"].as_array().is_some_and(|v|v.len()==1)).then_some(g)});
        assert_eq!(planned["repairs"][0]["status"],"planned");
        if permission_change {
            let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
            db.execute("UPDATE runs SET launch=json_set(launch,'$.generic.sandbox','read-only') WHERE id=?1",[&run]).unwrap();
        } else {std::fs::write(checkout.join("fixture-value.txt"),"owner changed it\n").unwrap();}
        d.call("agent.release",json!({"run_id":run,"by":"owner"}));
        let blocked=until("changed authority blocks exact repair",||{let g=d.call("goal.get",json!({"run_id":run}));
            (g["state"]=="paused").then_some(g)});
        assert_eq!(blocked["repairs"][0]["status"],"blocked");
        assert_ne!(std::fs::read_to_string(checkout.join("fixture-value.txt")).unwrap(),"right\n");
    }
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let before=digest(b"wrong\n");let after=digest(b"right\n");
    let fixture=repo_root().join("fixtures/fake-harness/goal-command-fixture.js");
    let trace=scratch.path().join("native.jsonl");let release=scratch.path().join("release-initial");
    let d=Daemon::start(&[("OVERSEER_CODEX_PATH",fixture.to_str().unwrap()),("GOAL_FIXTURE_TRACE",trace.to_str().unwrap()),
        ("GOAL_FIXTURE_RELEASE",release.to_str().unwrap()),("OVERSEER_HARNESS_ENV_PASSTHROUGH","GOAL_FIXTURE_TRACE,GOAL_FIXTURE_RELEASE"),
        ("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"harness":"codex-app","workspace_mode":"current","sandbox":"read_only","title":"Read-only text repair","prompt":"initial work"})));
    until("read-only repair run",||{(!d.call("run.turns",json!({"run_id":run})).as_array()?.is_empty()).then_some(())});
    let error=d.try_call("goal.set",json!({"run_id":run,"condition":"Test passes","check":{"kind":"command","command":CHECK,"execution":"harness"},
        "repair":file_repair("fixture-value.txt",&before,&after,"right\n")})).unwrap_err();
    assert!(error.contains("read-only"),"{error}");std::fs::write(release,"release").unwrap();
}

// AC-290 suppression must be visible both in direct goal reads and the
// shared state projection consumed by clients.
fn assert_goal_suppression_reason(d:&Daemon,run:&str,state:&str,reason:&str) {
    let goal=d.call("goal.get",json!({"run_id":run}));
    assert_eq!(goal["state"],state);assert_eq!(goal["reason"],reason);
    let snapshot=d.call("state",json!({}));
    let visible=snapshot["runs"].as_array().unwrap().iter().find(|r|r["id"]==run).unwrap();
    assert_eq!(visible["goal"]["state"],state);assert_eq!(visible["goal"]["reason"],reason);
}

#[test]
fn ac224_clear_withdraws_only_goal_continuation_across_restart() {
    let _serial = serial_goal_test();
    let scratch = tmp(); let checkout = repo(&scratch.path().join("repo"));
    let (mut d, run) = start(&checkout, scratch.path());
    let configured = set(&d, &run);
    std::fs::write(scratch.path().join("release-initial"), "release").unwrap();
    let (checker, request) = until("exact command permission before held continuation", || pending(&d));
    d.call("agent.hold", json!({"run_id":run,"reason":"owner reviews queued work","by":"owner"}));
    approve(&d, &checker, &request);
    until("failed check creates held continuation", || {
        let goal = d.call("goal.get", json!({"run_id":run}));
        let queue = d.call("run.queued", json!({"run_id":run}));
        (goal["checks"].as_array().is_some_and(|rows| rows.len()==1)
            && queue["queued"].as_array().is_some_and(|rows| rows.len()==1)).then_some(())
    });
    d.call("run.queue", json!({"run_id":run,"text":"ordinary preserved"}));
    let cleared = d.call("goal.clear", json!({"run_id":run,"revision":configured["revision"]}));
    assert_eq!(cleared["state"], "cleared");
    let reason="Cleared by the owner; a turn already in flight may finish.";
    assert_goal_suppression_reason(&d,&run,"cleared",reason);
    let queue = d.call("run.queued", json!({"run_id":run}));
    assert_eq!(queue["queued"].as_array().unwrap().len(), 1);
    assert_eq!(queue["queued"][0]["text"], "ordinary preserved");
    d.kill9(); d.spawn();
    assert_goal_suppression_reason(&d,&run,"cleared",reason);
    d.call("agent.release", json!({"run_id":run,"by":"owner"}));
    until("ordinary owner message really completes after restart", || {
        let turns = d.call("run.turns", json!({"run_id":run}));
        turns.as_array().unwrap().iter().any(|turn| turn["prompt"] == "ordinary preserved"
            && turn["status"] == "completed" && !turn["ended_ms"].is_null()).then_some(())
    });
    assert_goal_suppression_reason(&d,&run,"cleared",reason);
    let rows = trace(&scratch.path().join("native.jsonl"));
    assert_eq!(rows.iter().filter(|row| row["role"] == "work").count(), 1, "cleared intent never starts");
    assert_eq!(rows.iter().filter(|row| row["role"] == "ordinary").count(), 1);
    assert_eq!(rows.iter().filter(|row| row["role"] == "check").count(), 1, "cleared goal never rechecks");
    assert_eq!(std::fs::read_to_string(checkout.join("goal-progress")).unwrap(), "1\n");
}

fn assert_suppressed_goal_work(d:&Daemon,run:&str,native:&Path,turns:usize,reason:&str,queued:usize) {
    let deadline=Instant::now()+Duration::from_millis(1200);
    loop {
        let goal=d.call("goal.get",json!({"run_id":run}));
        assert!(goal["reason"].as_str().unwrap().contains(reason),"suppression reason: {goal}");
        assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),turns);
        assert_eq!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().len(),queued);
        let rows=trace(native);
        assert_eq!(rows.iter().filter(|row|row["role"]=="work").count(),1,
            "suppression must prevent another actual work invocation");
        assert_eq!(rows.iter().filter(|row|row["role"]=="check_requested").count(),1,
            "suppression must not replay the checker");
        if Instant::now()>=deadline {break;}
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn ac290_owner_stop_suppresses_already_due_goal_work_across_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());
    let configured=set(&d,&run);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let (checker,request)=until("exact command permission",||pending(&d));
    d.call("agent.hold",json!({"run_id":run,"reason":"pause before queued work","by":"owner"}));
    approve(&d,&checker,&request);
    until("completed failed check queues one continuation",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        let q=d.call("run.queued",json!({"run_id":run}));
        (goal["checks"].as_array().is_some_and(|c|c.len()==1)&&q["queued"].as_array().is_some_and(|q|q.len()==1)).then_some(())
    });
    d.call("run.interrupt",json!({"run_id":run}));
    d.call("agent.release",json!({"run_id":run,"by":"owner"}));
    let native=scratch.path().join("native.jsonl");
    assert_suppressed_goal_work(&d,&run,&native,2,"paused by the owner",1);
    d.kill9();d.spawn();
    assert_suppressed_goal_work(&d,&run,&native,2,"paused by the owner",1);
    let goal=d.call("goal.get",json!({"run_id":run}));
    assert_eq!(goal["revision"],configured["revision"]);
    assert_eq!(goal["state"],"paused");assert_eq!(goal["continuations"],0);
    assert_eq!(std::fs::read_to_string(checkout.join("goal-progress")).unwrap(),"1\n");
}

#[test]
fn ac290_unanswered_native_check_permission_suppresses_goal_work_across_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());let configured=set(&d,&run);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let (checker,request)=until("unanswered exact command permission",||pending(&d));
    assert_eq!(checker,run);
    let native=scratch.path().join("native.jsonl");
    assert_suppressed_goal_work(&d,&run,&native,2,"needs your answer",0);
    d.kill9();d.spawn();
    assert_suppressed_goal_work(&d,&run,&native,2,"needs your answer",0);
    let (still_checker,still_request)=pending(&d).expect("same unanswered permission survives restart");
    assert_eq!(still_checker,checker);assert_eq!(still_request["key"],request["key"]);
    let goal=d.call("goal.get",json!({"run_id":run}));
    assert_eq!(goal["revision"],configured["revision"]);
    assert_eq!(goal["state"],"waiting_on_you");assert_eq!(goal["continuations"],0);
    assert!(goal["checks"].as_array().unwrap().is_empty(),"an unanswered permission is not a failed goal result");
    assert_eq!(std::fs::read_to_string(checkout.join("goal-progress")).unwrap(),"1\n");
    d.call("goal.clear",json!({"run_id":run,"revision":configured["revision"]}));
    d.call("run.interrupt",json!({"run_id":run}));
    d.wait_done(&run,10);
}

fn classified_unsuccessful_goal_stays_stopped(owner_interrupt:bool) {
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start_with(&checkout,scratch.path(),&[("GOAL_FIXTURE_WORK_FAILURE",if owner_interrupt {"0"} else {"1"})]);
    let configured=set(&d,&run);
    if owner_interrupt {d.call("run.interrupt",json!({"run_id":run}));}
    else {std::fs::write(scratch.path().join("release-initial"),"release").unwrap();}
    let expected=if owner_interrupt {"interrupted"} else {"failed"};
    assert_eq!(d.wait_done(&run,15)["status"],expected);
    until("unsuccessful work has a durable stopped goal",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="paused" && g["reason"]=="The agent stopped; review its result before continuing the goal.").then_some(())
    });
    let events=d.events(&run);
    if owner_interrupt {
        assert!(events.iter().any(|e|e["kind"]=="interrupt_requested"),"owner Stop must have exact daemon origin");
    } else {
        assert!(events.iter().any(|e|e["kind"]=="error" && e["source"]=="harness"
            && e["payload"]["class"]=="other" && e["payload"]["message"]=="Synthetic unclassified work failure."),
            "native failure must retain its unclassified error receipt: {events:?}");
    }
    for restarted in [false,true] {
        if restarted {d.kill9();d.spawn();}
        let deadline=Instant::now()+Duration::from_millis(1200);
        loop {
            assert_goal_suppression_reason(&d,&run,"paused","The agent stopped; review its result before continuing the goal.");
            let g=d.call("goal.get",json!({"run_id":run}));
            assert_eq!(g["revision"],configured["revision"]);assert_eq!(g["continuations"],0);
            assert!(g["checks"].as_array().unwrap().is_empty());
            assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),1);
            assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
            let rows=trace(&scratch.path().join("native.jsonl"));
            assert_eq!(rows.iter().filter(|r|r["role"]=="work").count(),1);
            assert_eq!(rows.iter().filter(|r|r["role"]=="check_requested").count(),0);
            if Instant::now()>=deadline {break;}
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

#[test]
fn ac290_unclassified_native_failed_goal_never_retries_after_restart() {
    let _serial = serial_goal_test();
    classified_unsuccessful_goal_stays_stopped(false);
}

#[test]
fn ac290_owner_interrupted_goal_never_retries_after_restart() {
    let _serial = serial_goal_test();
    classified_unsuccessful_goal_stays_stopped(true);
}

#[test]
fn ac290_completed_check_keeps_one_goal_continuation_across_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start_with(&checkout,scratch.path(),&[("GOAL_FIXTURE_DUPLICATE_WORK_END","1")]);
    // The initial completed work is still short of this exact owner condition.
    std::fs::write(checkout.join("goal-check.js"),
        "const fs=require('fs'); const n=Number(fs.readFileSync('goal-progress','utf8')); console.log(n>=2?'holds':'not yet: '+n+' of two work steps'); process.exit(n>=2?0:1);\n").unwrap();
    let configured=set(&d,&run);
    d.call("agent.hold",json!({"run_id":run,"reason":"restart before queued continuation","by":"owner"}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    // The owner hold must suppress delivery, but it must not lose the durable check.
    until("completed initial turn queues one check",||{
        let queue=d.call("run.queued",json!({"run_id":run}));
        (d.run(&run)["status"]=="completed" && queue["queued"].as_array().is_some_and(|q|q.len()==1))
            .then_some(())
    });
    assert_goal_suppression_reason(&d,&run,"paused","The owner has held this agent.");
    let raw=d.call("run.raw_output",json!({"run_id":run}));
    let ends=raw["lines"].as_array().unwrap().iter().flat_map(|record|
        record["d"].as_str().unwrap_or("").lines()).filter_map(|line|
        serde_json::from_str::<Value>(line).ok()).filter(|value|
        value["method"]=="turn/completed" && value["params"]["turn"]["status"]=="completed")
        .collect::<Vec<_>>();
    assert_eq!(ends.len(),2,"two actual native completion receipts before restart: {raw}");
    assert_eq!(ends[0],ends[1],"exact duplicate work-end payload");
    let events=d.events(&run);
    assert_eq!(events.iter().filter(|event|event["kind"]=="turn_done").count(),1,
        "one native end reaches daemon event delivery");
    assert_eq!(events.iter().filter(|event|event["kind"]=="native_request_diagnostic"
        && event["payload"]["reason_code"]=="native_context_conflict").count(),1,
        "duplicate work end is observed and rejected by the qualified native context gate");
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),1,
        "duplicate work ends cannot create another durable work turn");
    d.kill9();d.spawn();
    assert_eq!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().len(),1,
        "restart must keep exactly one check for the completed turn");
    let end=Instant::now()+Duration::from_millis(1200);
    loop {
        assert_goal_suppression_reason(&d,&run,"paused","The owner has held this agent.");
        assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),1);
        assert_eq!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().len(),1);
        if Instant::now()>=end {break;}
        std::thread::sleep(Duration::from_millis(25));
    }
    d.call("agent.release",json!({"run_id":run,"by":"owner"}));
    let done=until_observed("one goal-bearing continuation after restart",||{
        if let Some((checker,request))=pending(&d){approve(&d,&checker,&request);}
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    },||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(done["revision"],configured["revision"]);
    assert_eq!(done["continuations"],1);
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    let rows=trace(&scratch.path().join("native.jsonl"));
    let work=rows.iter().filter(|row|row["role"]=="work").collect::<Vec<_>>();
    assert_eq!(work.len(),2,"duplicate end/tick processing must not create another paid work turn");
    assert!(work[1]["prompt"].as_str().unwrap().contains(CONDITION));
    assert_eq!(rows.iter().filter(|row|row["role"]=="check_requested").count(),2,
        "one check per actual work turn despite duplicate ends");
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),4);
    let events=d.events(&run);
    assert_eq!(events.iter().filter(|event|event["kind"]=="turn_done").count(),4,
        "each actual work/check turn delivers one end event");
    assert_eq!(events.iter().filter(|event|event["kind"]=="native_request_diagnostic"
        && event["payload"]["reason_code"]=="native_context_conflict").count(),2,
        "each duplicated work end must be rejected rather than delivered twice");
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
}


#[test]
fn ac224_three_continuation_limit_stops_never_holding_goal() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());
    // Same exact native command; actual owned script stays failing beyond the
    // owner's three allowed work continuations. No exit/authority row is forged.
    std::fs::write(checkout.join("goal-check.js"),"const fs=require('fs'); const n=Number(fs.readFileSync('goal-progress','utf8')); console.log('not yet: '+n+' of 99 work steps'); process.exit(1);\n").unwrap();
    set(&d,&run);std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let final_goal=until_observed("real continuation limit",||{
        if let Some((checker,request))=pending(&d) {approve(&d,&checker,&request);}
        let goal=d.call("goal.get",json!({"run_id":run}));(goal["state"]=="stuck").then_some(goal)
    },||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(final_goal["continuations"],3);
    assert_eq!(final_goal["checks"].as_array().unwrap().len(),4);
    assert!(final_goal["reason"].as_str().unwrap().contains("Continuation limit reached after 3 tries"));
    assert_goal_suppression_reason(&d,&run,"stuck","Continuation limit reached after 3 tries.");
    let rows=trace(&scratch.path().join("native.jsonl"));
    assert_eq!(rows.iter().filter(|r|r["role"]=="work").count(),4);
    assert_eq!(rows.iter().filter(|r|r["role"]=="check"&&r["exitCode"]==1).count(),4);
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
    d.kill9();d.spawn();
    let end=Instant::now()+Duration::from_millis(1200);
    loop {
        assert_goal_suppression_reason(&d,&run,"stuck","Continuation limit reached after 3 tries.");
        assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),8);
        assert_eq!(trace(&scratch.path().join("native.jsonl")).iter().filter(|r|r["role"]=="work").count(),4);
        assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
        if Instant::now()>=end {break;}
        std::thread::sleep(Duration::from_millis(25));
    }

}

#[test]
fn ac224_no_progress_counts_three_real_continuations_not_initial_check() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (d,run)=start_with(&checkout,scratch.path(),&[("GOAL_FIXTURE_NO_PROGRESS","1")]);
    set_limits(&d,&run,json!({"continuations":10,"duration_ms":NO_TIME_LIMIT}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let final_goal=until_observed("three unchanged actual work continuations",||{
        if let Some((checker,request))=pending(&d) {approve(&d,&checker,&request);}
        let goal=d.call("goal.get",json!({"run_id":run}));(goal["state"]=="stuck").then_some(goal)
    },||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(final_goal["continuations"],3,"the initial check is not a work continuation");
    assert_eq!(final_goal["reason"],"No progress after three tries.");
    let checks=final_goal["checks"].as_array().unwrap();assert_eq!(checks.len(),4);
    assert!(checks.iter().all(|c|c["exit_code"]==1&&c["evidence"]==checks[0]["evidence"]));
    let rows=trace(&scratch.path().join("native.jsonl"));
    assert_eq!(rows.iter().filter(|r|r["role"]=="work").count(),4);
    assert_eq!(std::fs::read_to_string(checkout.join("goal-progress")).unwrap(),"1\n","all three continuations actually leave files unchanged");
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
}

#[test]
fn ac224_duration_limit_persists_without_followup_after_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());
    let configured=set_limits(&d,&run,json!({"continuations":3,"duration_ms":1000}));
    let stopped=until_observed("owner duration expiry while initial work held",||{
        let goal=d.call("goal.get",json!({"run_id":run}));(goal["state"]=="paused"&&goal["reason"]=="Goal time limit reached.").then_some(goal)
    },||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(stopped["revision"],configured["revision"]);assert_eq!(stopped["continuations"],0);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    until("exact initial work ends after duration stop",||{
        let turns=d.call("run.turns",json!({"run_id":run}));
        turns.as_array().unwrap().first().filter(|t|t["status"]=="completed"&&!t["ended_ms"].is_null()).map(|_|())
    });
    d.kill9();d.spawn();
    let saved=d.call("goal.get",json!({"run_id":run}));assert_eq!(saved["state"],"paused");assert_eq!(saved["reason"],"Goal time limit reached.");
    assert_eq!(saved["checks"].as_array().unwrap().len(),0);assert_eq!(saved["continuations"],0);
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),1);
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
    assert_eq!(trace(&scratch.path().join("native.jsonl")).iter().filter(|r|r["role"]=="check_requested").count(),0);
}


#[test]
fn ac224_changed_continuation_does_not_count_as_no_file_change_try() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (d,run)=start_with(&checkout,scratch.path(),&[("GOAL_FIXTURE_NO_PROGRESS","after-first-change")]);
    std::fs::write(checkout.join("goal-check.js"),"console.log('not yet: the same condition'); process.exit(1);\n").unwrap();
    set_limits(&d,&run,json!({"continuations":10,"duration_ms":NO_TIME_LIMIT}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let final_goal=until_observed("one changed then three unchanged actual continuations",||{
        if let Some((checker,request))=pending(&d) {approve(&d,&checker,&request);}
        let goal=d.call("goal.get",json!({"run_id":run}));(goal["state"]=="stuck").then_some(goal)
    },||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(final_goal["continuations"],4,"a continuation that changed files is not one of three no-file-change tries");
    assert_eq!(final_goal["reason"],"No progress after three tries.");
    let checks=final_goal["checks"].as_array().unwrap();assert_eq!(checks.len(),5);
    assert!(checks.iter().all(|c|c["exit_code"]==1&&c["evidence"]=="not yet: the same condition\n"));
    assert_eq!(std::fs::read_to_string(checkout.join("goal-progress")).unwrap(),"2\n","initial work and first continuation changed the file; next three leave it unchanged");
    assert_eq!(trace(&scratch.path().join("native.jsonl")).iter().filter(|r|r["role"]=="work").count(),5);
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
}


// Task2 owner-check baseline: local authenticated owner RPC is the authority;
// the synthetic assistant's completed text is deliberately not a goal answer.
fn set_owner(d: &Daemon, run: &str, revision: Option<&Value>) -> Value {
    let mut input=json!({"run_id":run,"condition":CONDITION,"check":{"kind":"owner"},
        "limits":{"continuations":3,"duration_ms":NO_TIME_LIMIT}});
    if let Some(revision)=revision { input["revision"]=revision.clone(); }
    let result=d.try_call("goal.set",input);
    assert!(result.is_ok(),"explicit owner-check goal must be accepted durably: {result:?}");
    let goal=result.unwrap();
    assert_eq!(goal["check"]["kind"],"owner");
    assert_eq!(goal["state"],"working");
    goal
}
fn owner_wait(d: &Daemon, run: &str, n: usize) -> Value {
    until_observed("exact ended work waits for owner goal answer",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        let turns=d.call("run.turns",json!({"run_id":run}));
        let rows=turns.as_array().unwrap();
        (rows.len()==n && rows.last().is_some_and(|t|t["status"]=="completed"&&!t["ended_ms"].is_null())
            && goal["state"]=="waiting_on_you"
            && goal["owner_check"]["turn_id"]==rows.last().unwrap()["id"]
            && goal["owner_check"]["status"]=="pending").then_some(goal)
    },||{} )
}
fn no_owner_check_effect(d: &Daemon,run:&str,path:&Path,turn_count:usize,expected:&Value) {
    // Observe more than two500ms scheduler ticks; never drive delivery or create
    // a check. Waiting is durable, not just one transient RPC projection.
    let end=Instant::now()+Duration::from_millis(1200);
    loop {
        assert_eq!(d.call("goal.get",json!({"run_id":run})),*expected);
        assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),turn_count);
        assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
        assert_eq!(trace(path).iter().filter(|r|r["role"]=="work").count(),turn_count);
        assert_eq!(trace(path).iter().filter(|r|r["role"]=="check_requested").count(),0,
            "owner checking spends no automatic harness command turn");
        if Instant::now()>=end {break;}
        std::thread::sleep(Duration::from_millis(25));
    }
}
#[test]
fn ac224_owner_check_waits_across_restart_and_only_exact_answer_continues() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());
    let configured=set_owner(&d,&run,None);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let waiting=owner_wait(&d,&run,1);
    assert_eq!(waiting["revision"],configured["revision"]);
    assert_eq!(waiting["continuations"],0);
    assert!(waiting["checks"].as_array().unwrap().is_empty(),"agent completion never says owner Holds");
    let native=scratch.path().join("native.jsonl");
    no_owner_check_effect(&d,&run,&native,1,&waiting);
    d.kill9();d.spawn();
    no_owner_check_effect(&d,&run,&native,1,&waiting);
    let exact=json!({"run_id":run,"revision":waiting["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet","reason":""});
    assert!(d.try_call("goal.answer",exact.clone()).is_err(),"Not yet requires the owner's next direction");
    assert_eq!(d.call("goal.get",json!({"run_id":run})),waiting);
    let reason="Please add the missing fourth section.";
    let mut answer=exact;answer["reason"]=json!(reason);
    d.call("goal.answer",answer.clone());
    let next=owner_wait(&d,&run,2);
    assert_eq!(next["revision"],waiting["revision"]);
    assert_eq!(next["continuations"],1);
    assert_ne!(next["owner_check"]["turn_id"],waiting["owner_check"]["turn_id"]);
    let rows=trace(&native);
    let work=rows.iter().filter(|r|r["role"]=="work").collect::<Vec<_>>();
    assert_eq!(work.len(),2);
    assert!(work[1]["prompt"].as_str().unwrap().contains(CONDITION));
    assert!(work[1]["prompt"].as_str().unwrap().contains(reason),"owner's exact reason is next direction");
    assert!(d.try_call("goal.answer",answer).is_err(),"already consumed ended-work identity cannot continue again");
    no_owner_check_effect(&d,&run,&native,2,&next);
    let done=d.call("goal.answer",json!({"run_id":run,"revision":next["revision"],
        "turn_id":next["owner_check"]["turn_id"],"answer":"holds","reason":"The missing section is present."}));
    assert_eq!(done["state"],"done");assert_eq!(done["continuations"],1);
    let checks=done["checks"].as_array().unwrap();assert_eq!(checks.len(),2);
    assert_eq!(checks[0]["answer"],"not_yet");assert_eq!(checks[0]["reason"],reason);
    assert_eq!(checks[0]["turn_id"],waiting["owner_check"]["turn_id"]);
    assert_eq!(checks[1]["answer"],"holds");assert_eq!(checks[1]["turn_id"],next["owner_check"]["turn_id"]);
    assert_eq!(checks[1]["reason"],"The missing section is present.");
    assert!(checks.iter().all(|c|c["goal_revision"]==configured["revision"]));
    d.kill9();d.spawn();no_owner_check_effect(&d,&run,&native,2,&done);
}
#[test]
fn ac224_owner_check_replacement_and_clear_refuse_stale_answers_without_effects() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (mut d,run)=start(&checkout,scratch.path());
    set_owner(&d,&run,None);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let first=owner_wait(&d,&run,1);
    let stale=json!({"run_id":run,"revision":first["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"not_yet","reason":"Stale direction must not launch."});
    let replacement=set_owner(&d,&run,Some(&first["revision"]));
    assert!(replacement["revision"].as_i64().unwrap()>first["revision"].as_i64().unwrap());
    let current=owner_wait(&d,&run,1);
    assert_eq!(current["revision"],replacement["revision"]);
    // The ended work can be the same: the goal revision is independently required.
    assert_eq!(current["owner_check"]["turn_id"],first["owner_check"]["turn_id"]);
    let native=scratch.path().join("native.jsonl");
    assert!(d.try_call("goal.answer",stale.clone()).is_err());
    no_owner_check_effect(&d,&run,&native,1,&current);
    let mut wrong_turn=stale;wrong_turn["revision"]=current["revision"].clone();wrong_turn["turn_id"]=json!("unbound-ended-turn");
    assert!(d.try_call("goal.answer",wrong_turn).is_err());
    no_owner_check_effect(&d,&run,&native,1,&current);
    let cleared=d.call("goal.clear",json!({"run_id":run,"revision":current["revision"]}));
    assert_eq!(cleared["state"],"cleared");
    d.kill9();d.spawn();
    assert!(d.try_call("goal.answer",json!({"run_id":run,"revision":current["revision"],
        "turn_id":current["owner_check"]["turn_id"],"answer":"holds","reason":"Late answer after clear."})).is_err());
    no_owner_check_effect(&d,&run,&native,1,&cleared);
}


#[test]
fn ac224_owner_answer_cannot_bypass_continuation_or_duration_limits() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (d,run)=start(&checkout,scratch.path());
    let configured=d.call("goal.set",json!({"run_id":run,"condition":CONDITION,
        "check":{"kind":"owner"},"limits":{"continuations":1,"duration_ms":NO_TIME_LIMIT}}));
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let first=owner_wait(&d,&run,1);
    d.call("goal.answer",json!({"run_id":run,"revision":configured["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"not_yet","reason":"One more section."}));
    let second=owner_wait(&d,&run,2);assert_eq!(second["continuations"],1);
    let stopped=d.call("goal.answer",json!({"run_id":run,"revision":configured["revision"],
        "turn_id":second["owner_check"]["turn_id"],"answer":"not_yet","reason":"Still missing a section."}));
    assert_eq!(stopped["state"],"stuck");assert_eq!(stopped["continuations"],1);
    assert_eq!(stopped["reason"],"Continuation limit reached after 1 tries.");
    let native=scratch.path().join("native.jsonl");no_owner_check_effect(&d,&run,&native,2,&stopped);
    // A new revision has its own duration but cannot revive the expired owner
    // answer. No forged clock, allowance/admission or private queue authority.
    let timed=d.call("goal.set",json!({"run_id":run,"revision":stopped["revision"],
        "condition":CONDITION,"check":{"kind":"owner"},"limits":{"continuations":3,"duration_ms":3000}}));
    let waiting=owner_wait(&d,&run,2);
    let expired=until("pending owner goal reaches its actual duration",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="paused"&&goal["reason"]=="Goal time limit reached.").then_some(goal)
    });
    assert_eq!(expired["revision"],timed["revision"]);
    assert!(d.try_call("goal.answer",json!({"run_id":run,"revision":waiting["revision"],
        "turn_id":waiting["owner_check"]["turn_id"],"answer":"not_yet","reason":"Late direction must not launch."})).is_err());
    no_owner_check_effect(&d,&run,&native,2,&expired);
}

#[test]
fn ac224_owner_wait_rebinds_after_real_ordinary_owner_work_without_accepting_stale_answer() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let release=scratch.path().join("release-ordinary");
    let (d,run)=start_with(&checkout,scratch.path(),&[("GOAL_FIXTURE_ORDINARY_RELEASE",release.to_str().unwrap())]);
    let configured=set_owner(&d,&run,None);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let first=owner_wait(&d,&run,1);
    let ordinary=d.call("run.follow_up",json!({"run_id":run,"prompt":"ordinary preserved"}));
    assert_eq!(ordinary["run_id"],run);
    let new_turn=ordinary["id"].as_str().unwrap();
    assert_ne!(new_turn,first["owner_check"]["turn_id"].as_str().unwrap());
    let native=scratch.path().join("native.jsonl");
    let working=until_observed("actual held ordinary work visibly replaces stale owner question",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        let turns=d.call("run.turns",json!({"run_id":run}));
        (trace(&native).iter().any(|r|r["role"]=="ordinary")
            &&turns.as_array().unwrap().last().is_some_and(|t|t["id"]==new_turn&&t["ended_ms"].is_null())
            &&goal["state"]=="working"&&goal.get("owner_check").is_none()).then_some(goal)
    },||diagnostic(&d,&run,&native));
    assert_eq!(working["revision"],first["revision"]);assert_eq!(working["continuations"],0);
    assert!(d.try_call("goal.answer",json!({"run_id":run,"revision":first["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"holds","reason":"Stale answer during live work."})).is_err());
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
    std::fs::write(release,"release").unwrap();
    until("actual ordinary owner's exact new work turn completes",||{
        d.call("run.turns",json!({"run_id":run})).as_array().unwrap().iter()
            .find(|t|t["id"]==new_turn&&t["prompt"]=="ordinary preserved"
                &&t["status"]=="completed"&&!t["ended_ms"].is_null()).map(|_|())
    });
    assert!(d.try_call("goal.answer",json!({"run_id":run,"revision":first["revision"],
        "turn_id":first["owner_check"]["turn_id"],"answer":"holds","reason":"Old work looked done."})).is_err(),
        "old pending question cannot settle the goal after actual new owner work");
    let current=until_observed("owner goal question tracks latest actual ended ordinary work",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="waiting_on_you"&&goal["owner_check"]["turn_id"]==new_turn
            &&goal["owner_check"]["status"]=="pending").then_some(goal)
    },||diagnostic(&d,&run,&native));
    assert_eq!(current["revision"],configured["revision"]);
    assert_eq!(current["continuations"],0,"ordinary owner work is not an automatic goal continuation");
    assert!(current["checks"].as_array().unwrap().is_empty());
    let done=d.call("goal.answer",json!({"run_id":run,"revision":current["revision"],
        "turn_id":new_turn,"answer":"holds","reason":"The latest owner-requested work is complete."}));
    assert_eq!(done["state"],"done");assert_eq!(done["continuations"],0);
    assert_eq!(done["checks"].as_array().unwrap().len(),1);
    assert_eq!(done["checks"][0]["turn_id"],new_turn);
    let end=Instant::now()+Duration::from_millis(1200);
    loop {
        assert_eq!(d.call("goal.get",json!({"run_id":run})),done);
        assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),2);
        assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
        let rows=trace(&native);
        assert_eq!(rows.iter().filter(|r|r["role"]=="work").count(),1);
        assert_eq!(rows.iter().filter(|r|r["role"]=="ordinary").count(),1);
        assert_eq!(rows.iter().filter(|r|r["role"]=="check_requested").count(),0);
        if Instant::now()>=end {break;}
        std::thread::sleep(Duration::from_millis(25));
    }
}


// Task2 read-work baseline: existing real native MCP gate, no invented token or
// result from assistant text. The gate records the exact checker prompt only.
fn read_environment<'a>(mode: &'a Path, gate: &'a Path, claude: &'a Path) -> Vec<(&'a str,&'a str)> {
    vec![("OVERSEER_CLAUDE_PATH",claude.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_PROPOSE_GATE_DIR",gate.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","GOAL_FIXTURE_TRACE,GOAL_FIXTURE_RELEASE,GOAL_FIXTURE_NO_PROGRESS,GOAL_FIXTURE_ORDINARY_RELEASE,CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE,CLAUDE_FIXTURE_PROPOSE_GATE_DIR")]
}
fn read_goal(d:&Daemon,run:&str,revision:Option<&Value>) -> Value {
    let mut input=json!({"run_id":run,"condition":CONDITION,"check":{"kind":"read"},
        "limits":{"continuations":3,"duration_ms":NO_TIME_LIMIT}});
    if let Some(revision)=revision {input["revision"]=revision.clone();}
    let actual=d.try_call("goal.set",input);
    assert!(actual.is_ok(),"explicit Overseer read-work goal must be accepted: {actual:?}");
    let goal=actual.unwrap();assert_eq!(goal["check"]["kind"],"read");goal
}
fn read_session_idle(d:&Daemon) -> Value {
    until("actual Overseer native turn is ended",||{
        let session=d.call("overseer.session",json!({}));
        let run=session["run_id"].as_str()?;
        let turns=d.call("run.turns",json!({"run_id":run}));
        (turns.as_array()?.last().is_some_and(|t|t["status"]=="completed"&&!t["ended_ms"].is_null())).then_some(session)
    })
}
fn start_read_session(d:&Daemon,gate:&Path) -> Value {
    // Initial owner-requested turn has no goal answer; it creates the real
    // session. Automatic read checks must never create this session themselves.
    std::fs::write(gate.join("calls.json"),"[]").unwrap();
    d.call("overseer.send",json!({"text":"Prepare to inspect the actual agent work.","surface":"ctl","harness":"claude"}));
    let session=read_session_idle(d);reset_read_gate(gate);session
}
fn reset_read_gate(gate:&Path) {
    for name in ["calls.json","reached","release","replies.json","reply.json","prompt.txt"] {
        let _=std::fs::remove_file(gate.join(name));
    }
}
fn self_started(d:&Daemon,sid:&str) -> i64 {
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_millis(50)).unwrap();
    db.query_row("SELECT COUNT(*) FROM overseer_turns WHERE session_id=?1 AND cause!='owner'",[sid],|r|r.get(0)).unwrap()
}
fn ended_work(d:&Daemon,run:&str,n:usize) -> Value {
    until("exact current ended agent work",||{
        let turns=d.call("run.turns",json!({"run_id":run}));let rows=turns.as_array()?;
        (rows.len()==n&&rows.last().is_some_and(|t|t["status"]=="completed"&&!t["ended_ms"].is_null())).then(||rows.last().unwrap().clone())
    })
}
fn read_calls(gate:&Path,calls:Value) {
    std::fs::write(gate.join("calls.json"),calls.to_string()).unwrap();
    until("real native check-in permission before held MCP call",||gate.join("reached").exists().then_some(()));
}
fn read_reply(gate:&Path) -> Vec<Value> {
    std::fs::write(gate.join("release"),"release").unwrap();
    until("real native MCP replies",||std::fs::read(gate.join("replies.json")).ok()
        .and_then(|bytes|serde_json::from_slice::<Vec<Value>>(&bytes).ok()))
}
fn read_call(run:&str,goal:&Value,work:&Value,result:&str) -> Value {
    json!({"tool":"check_in","arguments":{"agent":run,"result":result,
        "reason":if result=="holds"{"The actual final work meets the condition."}else{"Another work step is required."},
        "goal":{"revision":goal["revision"],"turn_id":work["id"]}}})
}

fn enable_ac280_audio_pack(d:&Daemon,scratch:&Path) -> std::path::PathBuf {
    let pack=scratch.join("ac280-audio-pack");std::fs::create_dir_all(pack.join("audio")).unwrap();
    let keys=["agent_started","agent_complete","agent_permission_required","agent_reply_required",
        "agent_sign_in_required","agent_cannot_continue","agent_failed","agent_stopped_unexpectedly",
        "agents_need_attention","swarm_initiated","swarm_complete","swarm_needs_attention"];
    let lines=keys.iter().map(|key|format!("    \"{key}\": \"audio/{key}.wav\"")).collect::<Vec<_>>();
    std::fs::write(pack.join("audio-pack.json"),format!(
        "{{\n  \"schema\": 1,\n  \"id\": \"ac280\",\n  \"label\": \"AC-280\",\n  \"lines\": {{\n{}\n  }}\n}}",lines.join(",\n"))).unwrap();
    for key in keys {std::fs::write(pack.join(format!("audio/{key}.wav")),b"RIFFac280").unwrap();}
    let selected=d.call("audio.pack.select",json!({"source":"folder","path":pack}));
    assert_eq!(selected["valid"],true,"{selected}");
    assert_eq!(d.call("audio.set",json!({"enabled":true}))["enabled"],true);
    pack
}
fn ac280_audio_lines(path:&Path)->Vec<String> {
    std::fs::read_to_string(path).unwrap_or_default().lines().map(str::to_string).collect()
}
fn wait_ac280_audio(path:&Path,key:&str,n:usize) {
    until("selected-pack dependency blocker cue",||{
        (ac280_audio_lines(path).iter().filter(|line|line.as_str()==key).count()>=n).then_some(())
    });
}

#[test]
fn ac280_ac293_agent_dependency_part_announces_once_then_resumes_exact_part() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let missing=scratch.path().join("owner-sdk");
    let catalog=scratch.path().join("dependencies.json");
    std::fs::write(&catalog,json!({"version":1,"dependencies":[]}).to_string()).unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let catalog_text=catalog.to_str().unwrap();
    let audio_log=scratch.path().join("audio.log");let audio_log_text=audio_log.to_str().unwrap();
    let mut environment=read_environment(&mode,&gate,&claude);
    environment.push(("OVERSEER_GLOBAL_GOAL_DEPENDENCY_CATALOG",catalog_text));
    environment.push(("OVERSEER_TEST_AUDIO_LOG",audio_log_text));
    environment.push(("OVERSEER_AUDIO_NEED_WINDOW_MS","250"));
    let (mut d,run)=start_with(&checkout,scratch.path(),&environment);
    let _pack=enable_ac280_audio_pack(&d,scratch.path());
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let session=start_read_session(&d,&gate);
    let configured=d.call("goal.set",json!({"run_id":run,
        "condition":"Both frozen work parts hold.","check":{"kind":"read"},
        "parts":[
            {"id":"dependency","condition":"Use the owner SDK.","dependency_id":"fixture-sdk"},
            {"id":"reachable","condition":"Finish the reachable work."}],
        "limits":{"continuations":3,"duration_ms":NO_TIME_LIMIT}}));
    assert_eq!(configured["parts"].as_array().unwrap().len(),2);
    assert_eq!(configured["parts"][0]["state"],"active");
    std::fs::write(&catalog,json!({"version":1,"dependencies":[{
        "id":"fixture-sdk","revision":configured["revision"],"part_id":"dependency",
        "run_id":run,"classification":"owner_provided","daemon_remedy":"none",
        "probe":{"kind":"path_exists","path":missing}}]}).to_string()).unwrap();
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let work=ended_work(&d,&run,1);
    let mut blocked=read_call(&run,&configured,&work,"not_yet");
    blocked["arguments"]["blocked_part"]=json!({"id":"dependency","dependency_id":"fixture-sdk"});
    let mut undeclared=blocked.clone();undeclared["arguments"]["blocked_part"]["id"]=json!("invented");
    read_calls(&gate,json!([undeclared,blocked]));
    let replies=read_reply(&gate);assert_eq!(replies[0]["isError"],true,"{replies:?}");
    assert_ne!(replies[1]["isError"],true,"{replies:?}");
    let reachable=ended_work(&d,&run,2);reset_read_gate(&gate);
    read_calls(&gate,json!([read_call(&run,&configured,&reachable,"holds")]));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let partial=until_observed("reachable part completes while dependency stays set aside",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="partial").then_some(goal)
    },||diagnostic(&d,&run,&scratch.path().join("native.jsonl")));
    assert_eq!(partial["parts"][0]["state"],"blocked");
    assert_eq!(partial["parts"][1]["state"],"done");
    assert_eq!(partial["continuations"],1);
    let needs=d.call("overseer.session",json!({}))["messages"].as_array().unwrap().iter()
        .filter(|message|message["card"]["kind"]=="needs"
            &&message["card"]["goal_target"]=="agent"
            &&message["card"]["goal_run_id"]==run
            &&message["card"]["goal_revision"]==configured["revision"]
            &&message["card"]["part_id"]=="dependency").cloned().collect::<Vec<_>>();
    assert_eq!(needs.len(),1);
    assert_eq!(needs[0]["card"]["need"],"dependency");
    assert_eq!(needs[0]["card"]["cause"],"fixture-sdk is not available.");
    assert_eq!(needs[0]["card"]["action"],"Provide fixture-sdk, then Retry.");
    wait_ac280_audio(&audio_log,"folder:agent_cannot_continue",1);
    assert_eq!(ac280_audio_lines(&audio_log).iter()
        .filter(|line|line.as_str()=="folder:agent_cannot_continue").count(),1);
    d.kill9();d.spawn();
    assert_eq!(d.call("goal.get",json!({"run_id":run}))["state"],"partial");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(ac280_audio_lines(&audio_log).iter()
        .filter(|line|line.as_str()=="folder:agent_cannot_continue").count(),1,
        "restart must not replay the durable blocker");
    for refused in [
        json!({"run_id":run,"revision":configured["revision"],"part_id":"dependency","answer":"resume"}),
        json!({"run_id":run,"revision":configured["revision"].as_i64().unwrap()+1,"part_id":"dependency","answer":"resume"}),
        json!({"run_id":run,"revision":configured["revision"],"part_id":"reachable","answer":"resume"})] {
        assert!(d.try_call("goal.need.answer",refused).is_err());
    }
    let original=std::fs::read_to_string(&catalog).unwrap();
    std::fs::write(&catalog,json!({"version":1,"dependencies":[{
        "id":"fixture-sdk","revision":configured["revision"],"part_id":"dependency",
        "run_id":run,"classification":"owner_provided","daemon_remedy":"none",
        "probe":{"kind":"path_exists","path":scratch.path().join("different-sdk")}}]}).to_string()).unwrap();
    std::fs::write(scratch.path().join("different-sdk"),"wrong").unwrap();
    assert!(d.try_call("goal.need.answer",json!({"run_id":run,
        "revision":configured["revision"],"part_id":"dependency","answer":"resume"})).is_err());
    std::fs::write(&catalog,original).unwrap();
    std::fs::write(&missing,"installed").unwrap();
    reset_read_gate(&gate);
    let resumed=d.call("goal.need.answer",json!({"run_id":run,
        "revision":configured["revision"],"part_id":"dependency","answer":"resume"}));
    assert_eq!(resumed["parts"][0]["state"],"active");
    let final_work=ended_work(&d,&run,3);
    read_calls(&gate,json!([read_call(&run,&configured,&final_work,"holds")]));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("resumed exact dependency part holds",||{
        let goal=d.call("goal.get",json!({"run_id":run}));(goal["state"]=="done").then_some(goal)
    });
    assert!(done["parts"].as_array().unwrap().iter().all(|part|part["state"]=="done"));
    std::thread::sleep(Duration::from_millis(350));
    assert_eq!(ac280_audio_lines(&audio_log).iter()
        .filter(|line|line.as_str()=="folder:agent_cannot_continue").count(),1,
        "answering and completing the dependency must not repeat its blocker cue");
    assert!(ac280_audio_lines(&audio_log).iter().all(|line|line.starts_with("folder:")),
        "the blocker uses only the selected pack");
    assert_eq!(d.try_call("goal.need.answer",json!({"run_id":run,
        "revision":configured["revision"],"part_id":"dependency","answer":"resume"})).is_err(),true);
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),3);
}

#[test]
fn ac293_older_agent_goal_rows_deserialize_without_parts() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let (d,run)=start(&checkout,scratch.path());
    let goal=read_goal(&d,&run,None);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("UPDATE agent_goals SET content=json_remove(content,'$.parts') WHERE run_id=?1",[&run]).unwrap();
    let restored=d.call("goal.get",json!({"run_id":run}));
    assert_eq!(restored["revision"],goal["revision"]);
    assert!(restored["parts"].is_null());
}
fn assert_read_no_effect(d:&Daemon,run:&str,n:usize,checks:usize) {
    let end=Instant::now()+Duration::from_millis(1200);
    loop {
        assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),n);
        assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
        assert_eq!(d.call("goal.get",json!({"run_id":run}))["checks"].as_array().unwrap().len(),checks);
        if Instant::now()>=end {break;}std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn ac224_generic_agent_read_goal_uses_bound_overseer_result() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mut environment=read_environment(&mode,&gate,&claude);
    environment.push(("OVERSEER_TEST_AUTO_DISABLED","1"));
    let d=Daemon::start(&environment);
    let session=start_read_session(&d,&gate);
    let run=run_id(&d.generic(&checkout,"current","/bin/sh",&["-c","printf 'finished\\n' > steps.txt"]));
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let work=ended_work(&d,&run,1);
    let configured=read_goal(&d,&run,None);
    read_calls(&gate,json!([read_call(&run,&configured,&work,"holds")]));
    let prompt=std::fs::read_to_string(gate.join("prompt.txt")).unwrap();
    assert!(prompt.contains("steps.txt")&&prompt.contains("finished"),
        "Overseer must receive the generic program's actual file diff: {prompt}");
    let replies=read_reply(&gate);
    assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("bound Overseer read result settles generic goal",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    });
    assert_eq!(done["continuations"],0);
    assert_eq!(done["checks"].as_array().unwrap().len(),1);
    assert_eq!(done["checks"][0]["turn_id"],work["id"]);
    assert_eq!(done["checks"][0]["answer"],"holds");
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),1);
    assert_read_no_effect(&d,&run,1,1);
}

#[test]
fn ac290_generic_completed_turn_resumes_unmet_read_goal_once_after_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let mut environment=read_environment(&mode,&gate,&claude);
    environment.push(("OVERSEER_TEST_AUTO_DISABLED","1"));
    let mut d=Daemon::start(&environment);let session=start_read_session(&d,&gate);
    let release=scratch.path().join("release-generic");
    let script=format!("printf 'step\\n' >> steps.txt; while [ ! -e '{}' ]; do sleep 0.05; done",release.display());
    let run=run_id(&d.generic(&checkout,"current","/bin/sh",&["-c",&script]));
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let configured=read_goal(&d,&run,None);
    std::fs::write(&release,"release").unwrap();let work=ended_work(&d,&run,1);
    // Duplicate checker evidence cannot queue a second continuation. This is
    // distinct from injecting a duplicate native work-end event.
    let answer=read_call(&run,&configured,&work,"not_yet");
    read_calls(&gate,json!([answer.clone(),answer]));
    d.call("agent.hold",json!({"run_id":run,"reason":"restart before generic goal delivery","by":"owner"}));
    let replies=read_reply(&gate);
    assert_ne!(replies[0]["isError"],true,"{replies:?}");assert_eq!(replies[1]["isError"],true,
        "duplicate current checker result must lose authority: {replies:?}");
    until("one held generic goal continuation",||{
        let q=d.call("run.queued",json!({"run_id":run}));
        (q["queued"].as_array().is_some_and(|q|q.len()==1)).then_some(())
    });
    read_session_idle(&d);reset_read_gate(&gate);d.kill9();d.spawn();
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),1);
    assert_eq!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().len(),1);
    d.call("agent.release",json!({"run_id":run,"by":"owner"}));
    let next=ended_work(&d,&run,2);
    assert!(next["prompt"].as_str().unwrap().contains(CONDITION));
    assert!(next["prompt"].as_str().unwrap().contains("Another work step is required."));
    assert_eq!(std::fs::read_to_string(checkout.join("steps.txt")).unwrap(),"step\nstep\n");
    read_calls(&gate,json!([read_call(&run,&configured,&next,"holds")]));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("exact final generic read settles goal",||{
        let g=d.call("goal.get",json!({"run_id":run}));(g["state"]=="done").then_some(g)
    });
    assert_eq!(done["revision"],configured["revision"]);assert_eq!(done["continuations"],1);
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),2);
    assert_read_no_effect(&d,&run,2,2);
}

#[test]
fn ac224_opencode_read_goal_uses_bound_overseer_result() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let opencode=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let mut environment=read_environment(&mode,&gate,&claude);
    environment.push(("OVERSEER_OPENCODE_PATH",opencode.to_str().unwrap()));
    environment.push(("OVERSEER_TEST_AUTO_DISABLED","1"));
    let d=Daemon::start(&environment);
    let session=start_read_session(&d,&gate);
    let profile=d.call("profile.create",json!({"name":"Read goal fixture","harness":"opencode"}));
    let created=d.call("task.create",json!({"repo":checkout,"workspace_mode":"current",
        "harness":"opencode","profile_id":profile["id"],"title":"OpenCode read fixture",
        "prompt":"write steps.txt first"}));
    let run=run_id(&created);
    let work=ended_work(&d,&run,1);
    let configured=read_goal(&d,&run,None);
    read_calls(&gate,json!([read_call(&run,&configured,&work,"holds")]));
    let prompt=std::fs::read_to_string(gate.join("prompt.txt")).unwrap();
    assert!(prompt.contains("steps.txt")&&prompt.contains("first"),
        "Overseer must receive OpenCode's actual file diff: {prompt}");
    let replies=read_reply(&gate);
    assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("bound Overseer read result settles OpenCode goal",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    });
    assert_eq!(done["continuations"],0);
    assert_eq!(done["checks"].as_array().unwrap().len(),1);
    assert_eq!(done["checks"][0]["turn_id"],work["id"]);
    assert_eq!(done["checks"][0]["answer"],"holds");
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),1);
    assert_read_no_effect(&d,&run,1,1);
}

#[test]
fn ac290_opencode_completed_turn_resumes_unmet_read_goal_once_after_restart() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let opencode=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let mut environment=read_environment(&mode,&gate,&claude);
    environment.push(("OVERSEER_OPENCODE_PATH",opencode.to_str().unwrap()));
    environment.push(("OVERSEER_TEST_AUTO_DISABLED","1"));
    let mut d=Daemon::start(&environment);
    let session=start_read_session(&d,&gate);
    let release=scratch.path().join("release-opencode");
    let profile=d.call("profile.create",json!({"name":"Read goal recovery fixture","harness":"opencode"}));
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"workspace_mode":"current",
        "harness":"opencode","profile_id":profile["id"],"title":"OpenCode goal recovery",
        "prompt":format!("write steps.txt first; until {}",release.display())})));
    let configured=read_goal(&d,&run,None);
    std::fs::write(&release,"release").unwrap();
    let work=ended_work(&d,&run,1);
    d.call("agent.hold",json!({"run_id":run,"reason":"restart before continuation","by":"owner"}));
    read_calls(&gate,json!([read_call(&run,&configured,&work,"not_yet")]));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    until("unmet read queues one held goal continuation",||{
        let queue=d.call("run.queued",json!({"run_id":run}));
        (queue["queued"].as_array().is_some_and(|q|q.len()==1)).then_some(())
    });
    read_session_idle(&d);
    reset_read_gate(&gate);
    d.kill9();d.spawn();
    let queued=d.call("run.queued",json!({"run_id":run}));
    assert_eq!(queued["queued"].as_array().unwrap().len(),1);
    assert!(queued["queued"][0]["text"].as_str().unwrap().contains(CONDITION));
    d.call("agent.release",json!({"run_id":run,"by":"owner"}));
    let second=ended_work(&d,&run,2);
    assert!(second["prompt"].as_str().unwrap().contains(CONDITION));
    assert!(second["prompt"].as_str().unwrap().contains("Another work step is required."));
    let goal=until("second turn causes one bound read check",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="working"&&goal["continuations"]==1).then_some(goal)
    });
    assert_eq!(goal["revision"],configured["revision"]);
    read_calls(&gate,json!([read_call(&run,&configured,&second,"holds")]));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("second bound check settles goal",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    });
    assert_eq!(done["continuations"],1);
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),2);
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),2);
    assert!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().is_empty());
}

// A missing native-to-daemon read boundary or a lost/replayed queue authority
// must fail these cases: successful native prose alone cannot settle the goal.
fn claude_completed_goal_recovers_once(unavailable: bool) {
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("checker-mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let trace_path=scratch.path().join("goal-trace.jsonl");
    let release=scratch.path().join("release-initial");
    let mut d=Daemon::start(&[("OVERSEER_CLAUDE_PATH",claude.to_str().unwrap()),
        ("OVERSEER_TEST_AUTO_DISABLED","1"),
        ("CLAUDE_FIXTURE_MODE","goal-native"),
        ("CLAUDE_FIXTURE_OVERSEER_MODE_FILE",mode.to_str().unwrap()),
        ("CLAUDE_FIXTURE_PROPOSE_GATE_DIR",gate.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_TRACE",trace_path.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_RELEASE",release.to_str().unwrap()),
        ("CLAUDE_FIXTURE_GOAL_UNAVAILABLE",if unavailable {"1"} else {"0"}),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH","CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE,CLAUDE_FIXTURE_PROPOSE_GATE_DIR,CLAUDE_FIXTURE_GOAL_TRACE,CLAUDE_FIXTURE_GOAL_RELEASE,CLAUDE_FIXTURE_GOAL_UNAVAILABLE")]);
    let session=start_read_session(&d,&gate);
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let run=run_id(&d.call("task.create",json!({"repo":checkout,"harness":"claude",
        "workspace_mode":"current","title":"Claude completed goal recovery","prompt":"initial work"})));
    until("initial Claude work is admitted",||std::fs::read_to_string(&trace_path).ok());
    let configured=read_goal(&d,&run,None);
    std::fs::write(&release,"release").unwrap();
    let initial_turns=if unavailable {3} else {2};
    let work=ended_work(&d,&run,initial_turns);
    if unavailable {
        assert!(work["prompt"].as_str().unwrap().contains("Claude Code did not accept /goal"));
    } else {
        assert_eq!(work["prompt"],format!("/goal {CONDITION}"));
    }
    read_calls(&gate,json!([read_call(&run,&configured,&work,"not_yet")]));
    d.call("agent.hold",json!({"run_id":run,"reason":"restart before goal delivery","by":"owner"}));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    until("one held Claude continuation",||{
        let q=d.call("run.queued",json!({"run_id":run}));
        (q["queued"].as_array().is_some_and(|q|q.len()==1)).then_some(())
    });
    read_session_idle(&d);reset_read_gate(&gate);
    d.kill9();d.spawn();
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),initial_turns,
        "restart must respect the owner hold");
    assert_eq!(d.call("run.queued",json!({"run_id":run}))["queued"].as_array().unwrap().len(),1);
    d.call("agent.release",json!({"run_id":run,"by":"owner"}));
    let next=ended_work(&d,&run,initial_turns+1);
    assert!(next["prompt"].as_str().unwrap().contains(CONDITION));
    assert!(next["prompt"].as_str().unwrap().contains("Another work step is required."));
    read_calls(&gate,json!([read_call(&run,&configured,&next,"holds")]));
    let replies=read_reply(&gate);
    if replies[0]["isError"] == true { diagnostic(&d,&run,&trace_path); }
    assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("Claude goal settled by exact read check",||{
        let g=d.call("goal.get",json!({"run_id":run}));(g["state"]=="done").then_some(g)
    });
    assert_eq!(done["revision"],configured["revision"]);
    assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(done["continuations"],if unavailable {3} else {2});
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),2);
    assert_read_no_effect(&d,&run,initial_turns+1,2);
}

#[test]
fn ac290_claude_native_completed_turn_resumes_unmet_read_goal_once_after_restart() {
    let _serial = serial_goal_test();
    claude_completed_goal_recovers_once(false);
}

#[test]
fn ac290_claude_fallback_completed_turn_resumes_unmet_read_goal_once_after_restart() {
    let _serial = serial_goal_test();
    claude_completed_goal_recovers_once(true);
}

#[test]
fn ac224_local_opencode_serve_read_goal_uses_bound_overseer_result() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let opencode=repo_root().join("fixtures/fake-harness/opencode-serve-fixture.js");
    let ollama=Ollama::start();
    ollama.install(ollama::qwen3_coder_30b()).install(ollama::qwen3_coder_30b_64k());
    let world=World::new();
    let mut environment=read_environment(&mode,&gate,&claude);
    environment.push(("OVERSEER_OPENCODE_PATH",opencode.to_str().unwrap()));
    environment.push(("OVERSEER_TEST_AUTO_DISABLED","1"));
    let d=world.start(&ollama.url(),&environment);
    let session=start_read_session(&d,&gate);
    // Ask first, named: an unnamed mode is Auto (AC-328), which would not ask.
    let created=d.call("task.create",json!({"repo":checkout,"workspace_mode":"current","permission_mode":"manual",
        "harness":"opencode-serve","title":"Local OpenCode read fixture",
        "prompt":"write steps.txt first"}));
    let run=run_id(&created);
    let waiting=d.wait_status(&run,|status|status=="waiting_for_user",20);
    assert_eq!(waiting["attention"]["tool"],"edit: steps.txt");
    d.call("run.permission",json!({"run_id":run,
        "request_id":waiting["attention"]["request_id"],"allow":true}));
    let work=ended_work(&d,&run,1);
    let configured=read_goal(&d,&run,None);
    read_calls(&gate,json!([read_call(&run,&configured,&work,"holds")]));
    let prompt=std::fs::read_to_string(gate.join("prompt.txt")).unwrap();
    assert!(prompt.contains("steps.txt")&&prompt.contains("first"),
        "Overseer must receive the local OpenCode file diff: {prompt}");
    let replies=read_reply(&gate);
    assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("bound Overseer read result settles local OpenCode goal",||{
        let goal=d.call("goal.get",json!({"run_id":run}));
        (goal["state"]=="done").then_some(goal)
    });
    assert_eq!(done["continuations"],0);
    assert_eq!(done["checks"].as_array().unwrap().len(),1);
    assert_eq!(done["checks"][0]["turn_id"],work["id"]);
    assert_eq!(done["checks"][0]["answer"],"holds");
    assert_eq!(self_started(&d,session["id"].as_str().unwrap()),1);
    assert_read_no_effect(&d,&run,1,1);
}

#[test]
fn ac224_read_work_waits_without_session_and_at_cap_then_uses_bound_native_result() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let (mut d,run)=start_with(&checkout,scratch.path(),&read_environment(&mode,&gate,&claude));
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let configured=read_goal(&d,&run,None);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let work=ended_work(&d,&run,1);
    until("missing Overseer session is visibly waiting",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="waiting_on_you"&&g["reason"].as_str().is_some_and(|s|s.contains("Overseer"))).then_some(())
    });
    assert!(d.call("overseer.session",json!({}))["run_id"].is_null());
    assert_read_no_effect(&d,&run,1,0);
    d.kill9();d.spawn();
    assert_eq!(d.call("goal.get",json!({"run_id":run}))["revision"],configured["revision"]);
    assert_read_no_effect(&d,&run,1,0);
    d.call("overseer.cap",json!({"cap":1}));
    let session=start_read_session(&d,&gate);let sid=session["id"].as_str().unwrap();
    read_calls(&gate,json!([read_call(&run,&configured,&work,"not_yet")]));
    let prompt=std::fs::read_to_string(gate.join("prompt.txt")).unwrap();
    assert!(prompt.contains(CONDITION)&&prompt.contains(&run)&&prompt.contains(work["id"].as_str().unwrap()));
    assert!(prompt.contains("goal-progress")&&prompt.contains("Work finished."),"actual diff and final message must reach read checker: {prompt}");
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    read_session_idle(&d);reset_read_gate(&gate);
    let second=ended_work(&d,&run,2);
    until("exhausted self-start allowance visibly waits",||{
        let g=d.call("goal.get",json!({"run_id":run}));
        (g["state"]=="waiting_on_you"&&g["reason"].as_str().is_some_and(|s|s.to_lowercase().contains("cap"))).then_some(())
    });
    assert_eq!(self_started(&d,sid),1);assert_read_no_effect(&d,&run,2,1);
    d.call("overseer.cap",json!({"cap":2}));
    read_calls(&gate,json!([read_call(&run,&configured,&second,"holds")]));
    let replies=read_reply(&gate);assert_ne!(replies[0]["isError"],true,"{replies:?}");
    let done=until("exact current native read result settles goal",||{
        let g=d.call("goal.get",json!({"run_id":run}));(g["state"]=="done").then_some(g)
    });
    assert_eq!(done["continuations"],1);assert_eq!(done["checks"].as_array().unwrap().len(),2);
    assert_eq!(done["checks"][0]["turn_id"],work["id"]);assert_eq!(done["checks"][1]["turn_id"],second["id"]);
    let overseer_turns=d.call("run.turns",json!({"run_id":session["run_id"]}));
    assert!(done["checks"].as_array().unwrap().iter().all(|c|c["goal_revision"]==configured["revision"]
        &&overseer_turns.as_array().unwrap().iter().any(|t|t["id"]==c["checker_turn_id"]
            &&t["status"]=="completed"&&!t["ended_ms"].is_null())),"each result is tied to an actually completed native checker turn");
    assert_eq!(self_started(&d,sid),2);d.kill9();d.spawn();
    assert_eq!(d.call("goal.get",json!({"run_id":run})),done);assert_read_no_effect(&d,&run,2,2);
}

#[test]
fn ac224_read_work_stale_revision_cross_agent_and_plain_done_cannot_authorize_continuation() {
    let _serial = serial_goal_test();
    let scratch=tmp();let checkout=repo(&scratch.path().join("repo"));
    let gate=scratch.path().join("native-read");std::fs::create_dir(&gate).unwrap();
    let mode=scratch.path().join("mode");std::fs::write(&mode,"overseer-gated-propose").unwrap();
    let claude=repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let (d,run)=start_with(&checkout,scratch.path(),&read_environment(&mode,&gate,&claude));
    d.call("agent.cadence",json!({"cadence":"off","by":"owner"}));
    let session=start_read_session(&d,&gate);let sid=session["id"].as_str().unwrap();
    d.call("overseer.cap",json!({"cap":1}));
    let first=read_goal(&d,&run,None);
    std::fs::write(scratch.path().join("release-initial"),"release").unwrap();
    let work=ended_work(&d,&run,1);
    // Exact private launch capability belongs to a real read checker, not to
    // an owner RPC token fabricated for this test. Hold that native tool call.
    read_calls(&gate,json!([read_call(&run,&first,&work,"not_yet")]));
    let other_checkout=repo(&scratch.path().join("other-repo"));
    let other=run_id(&d.call("task.create",json!({"repo":other_checkout,"harness":"codex-app",
        "workspace_mode":"current","title":"Uncaptured read goal","prompt":"ordinary preserved"})));
    let other_work=ended_work(&d,&other,1);let other_goal=read_goal(&d,&other,None);
    let overseer=session["run_id"].as_str().unwrap();let token=native_capability(&d,overseer);
    // This real capability is the currently held checker. The independent goal
    // was created after its publication and cannot be added by a tool selector.
    let cross=d.call("overseer.tool",json!({"token":token,"name":"check_in",
        "arguments":read_call(&other,&other_goal,&other_work,"not_yet")["arguments"]}));
    assert_eq!(cross["is_error"],true,"uncaptured cross-agent result must refuse: {cross}");
    assert_read_no_effect(&d,&other,1,0);
    d.call("goal.clear",json!({"run_id":other,"revision":other_goal["revision"]}));
    let replacement=read_goal(&d,&run,Some(&first["revision"]));
    let replies=read_reply(&gate);assert_eq!(replies.len(),1);
    assert_eq!(replies[0]["isError"],true,"stale native result must refuse: {replies:?}");
    read_session_idle(&d);reset_read_gate(&gate);
    assert_read_no_effect(&d,&run,1,0);assert_read_no_effect(&d,&other,1,0);
    // Plain check-in 'done' is ordinary observation, not a goal answer. It may
    // record a card, but cannot settle or queue either goal.
    let plain=d.call("overseer.tool",json!({"token":token,"name":"check_in",
        "arguments":{"agent":run,"result":"done","reason":"Assistant prose says finished.","did_it":true}}));
    assert_eq!(plain["is_error"],false);assert_read_no_effect(&d,&run,1,0);
    assert_ne!(d.call("goal.get",json!({"run_id":run}))["state"],"done");
    d.call("overseer.cap",json!({"cap":2}));
    read_calls(&gate,json!([read_call(&other,&other_goal,&other_work,"not_yet"),
        read_call(&run,&replacement,&work,"holds")]));
    let replies=read_reply(&gate);assert_eq!(replies[0]["isError"],true,"cleared cross-agent selector has no current captured authority");
    assert_ne!(replies[1]["isError"],true,"current captured native result remains usable: {replies:?}");
    let done=until("current native result holds replacement only",||{
        let g=d.call("goal.get",json!({"run_id":run}));(g["state"]=="done").then_some(g)
    });
    assert_eq!(done["revision"],replacement["revision"]);assert_eq!(done["continuations"],0);
    assert_eq!(done["checks"].as_array().unwrap().len(),1);assert_read_no_effect(&d,&other,1,0);
    assert_eq!(self_started(&d,sid),2);
}
