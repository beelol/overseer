//! Durable swarm plan tests using the real daemon protocol and SQLite store.
mod common;

use common::*;
use serde_json::json;

#[test]
fn swarm_create_rejects_secret_shaped_category_and_objective_without_persisting_them() {
    let d = Daemon::start(&[]);
    let secret = "sk-abcdefghijklmnopqrstuv";
    for (category, objective) in [
        (format!("Audit {secret}"), "Inspect routes".to_string()),
        ("Backend audit".to_string(), format!("Inspect routes with {secret}")),
    ] {
        let error = d.try_call("swarm.create", json!({"category":category,
            "objective":objective,"allowed_targets":["system-codex"]})).unwrap_err();
        assert!(error.contains("sensitive text"), "{error}");
    }
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let count: i64 = db.query_row("SELECT COUNT(*) FROM swarm_runs", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 0);
    let valid = d.call("swarm.create", json!({"category":"Backend audit",
        "objective":"Inspect routes","allowed_targets":["system-codex"]}));
    assert_eq!(valid["status"], "planning");
}

#[test]
fn swarm_plan_rejects_secret_shaped_job_text_before_persistence() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Safe plan",
        "objective":"Inspect routes","allowed_targets":["system-codex"]}));
    let run = made["id"].as_str().unwrap();
    let secret = "sk-abcdefghijklmnopqrstuv";
    let error = d.try_call("swarm.plan", json!({"id":run,"generation":1,"revision":0,
        "jobs":[{"id":"inspect","title":format!("Inspect {secret}"),
            "acceptance":"evidence","deps":[]}]})).unwrap_err();
    assert!(error.contains("sensitive text"), "{error}");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let count: i64 = db.query_row("SELECT COUNT(*) FROM swarm_jobs WHERE run_id=?1", [run],
        |r| r.get(0)).unwrap();
    assert_eq!(count, 0);
}

#[test]
fn one_active_category_run_survives_restart() {
    let mut d = Daemon::start(&[]);
    let made = d.call(
        "swarm.create",
        json!({
            "category": "Backend security",
            "objective": "Audit tenant isolation",
            "allowed_targets": ["system-codex"]
        }),
    );
    let id = made["id"].as_str().unwrap();
    assert_eq!(made["status"], "planning");
    assert_eq!(made["generation"], 1);
    assert_eq!(made["revision"], 0);
    assert!(d
        .try_call(
            "swarm.create",
            json!({"category":"Backend security","objective":"Another audit"})
        )
        .is_err());
    d.kill9();
    d.spawn();
    let found = d.call("swarm.get", json!({"id": id}));
    assert_eq!(found["objective"], "Audit tenant isolation");
    assert_eq!(found["allowed_targets"], json!(["system-codex"]));
}

#[test]
fn swarm_list_pages_run_summaries_without_loading_job_rows() {
    let mut d = Daemon::start(&[]);
    let mut ids = Vec::new();
    for category in ["Backend", "QA", "Research"] {
        let made = d.call("swarm.create", json!({"category":category,
            "objective":"Inspect the fixture", "allowed_targets":["system-codex"]}));
        ids.push(made["id"].as_str().unwrap().to_string());
    }
    d.call("swarm.plan", json!({"id":ids[0],"generation":1,"revision":0,
        "jobs":[{"id":"j1","title":"Inspect","acceptance":"Evidence","deps":[]}]}));
    d.kill9();
    d.spawn();

    let first = d.call("swarm.list", json!({"limit":2}));
    let first_rows = first["runs"].as_array().unwrap();
    assert_eq!(first_rows.len(), 2);
    assert!(first["next_cursor"].is_string());
    let second = d.call("swarm.list", json!({"limit":2,
        "cursor":first["next_cursor"]}));
    let second_rows = second["runs"].as_array().unwrap();
    assert_eq!(second_rows.len(), 1);
    assert!(second["next_cursor"].is_null());
    let seen = first_rows.iter().chain(second_rows).map(|r| r["id"].as_str().unwrap())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(seen.len(), 3);
    for id in &ids { assert!(seen.contains(id.as_str())); }
    let backend = first_rows.iter().chain(second_rows)
        .find(|r| r["id"] == ids[0]).unwrap();
    assert_eq!(backend["job_counts"]["total"], 1);
    assert_eq!(backend["job_counts"]["by_status"]["ready"], 1);
    assert_eq!(backend["active_worker_processes"], 0);
    assert_eq!(backend["generation"], 1);
    assert_eq!(backend["revision"], 1);
    assert!(backend.get("jobs").is_none());
}

#[test]
fn swarm_status_distinguishes_estimated_and_measured_capacity_and_current_constraint() {
    let mut d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Capacity readout",
        "objective":"Audit one route","allowed_targets":["fixture-a"]}));
    let id = made["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,
        "jobs":[{"id":"a","title":"Audit route","acceptance":"Evidence","deps":[]}]}));
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let admitted = d.call("swarm.admit", json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"a","target_id":"fixture-a","request_id":"capacity-a","now_ms":at,
        "required_capabilities":["code"],"estimate_milli":{"points":1000},"purpose":"worker",
        "snapshot":{"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
          "targets":[{"id":"fixture-a","account_id":"fixture-account","pool_ids":["pool"],
            "capabilities":["code"],"health":"up","auth":"ok"}],
          "pools":[{"id":"pool","windows":[{"id":"week","unit":"points",
            "remaining_milli":100000,"protected_milli":0,"reserved_milli":0,
            "confidence":"exact","expires_ms":at+60000}]}]}}));
    assert_eq!(admitted["status"], "admitted");
    let state = d.call("swarm.get", json!({"id":id}));
    let capacity = &state["capacity"];
    assert_eq!(capacity["provider_usage_state"], "estimated");
    assert_eq!(capacity["selected_targets"][0]["id"], "fixture-a");
    assert_eq!(capacity["selected_targets"][0]["attempts"], 1);
    assert_eq!(capacity["windows"][0]["allocation_milli"], 10000);
    assert_eq!(capacity["windows"][0]["finishing_reserve_milli"], 2000);
    assert_eq!(capacity["windows"][0]["outstanding_estimate_milli"], 1000);
    assert_eq!(capacity["windows"][0]["measured_usage_milli"], 0);
    assert_eq!(capacity["windows"][0]["usage_state"], "estimated");
    assert_eq!(capacity["windows"][0]["available_after_reserve_milli"], 7000);
    assert_eq!(capacity["windows"][0]["unit"], "points");
    assert_eq!(capacity["current_constraint"]["kind"], "capacity_available");
    assert_eq!(capacity["current_constraint"]["worker_slots_remaining"], 7);
    assert!(!state.to_string().contains(admitted["token"].as_str().unwrap()));
    let attempt = admitted["attempt_id"].as_str().unwrap();
    let work_unit = format!("swarm/{attempt}");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("INSERT INTO shared_booking_intents(work_unit_id,request_hash,caller,route_id,
        profile_id,quota_profile_id,account_generation,quota_event_seq,phase,created_ms,updated_ms,
        run_id,settled_ms,outcome,draw_source,swarm_run_id,swarm_attempt_id)
        VALUES(?1,'hash','swarm','fixture-a','fixture-a','fixture-a',1,1,'released',?2,?2,
        NULL,?2,'observed_after_settlement','qualified',?3,?4)",
        rusqlite::params![work_unit,at,id,attempt]).unwrap();
    db.execute("INSERT INTO auto_pool_claims(work_unit_id,pool_id,account_generation,state,
        created_ms,released_ms) VALUES(?1,'pool',1,'released',?2,?2)",
        rusqlite::params![work_unit,at]).unwrap();
    db.execute("INSERT INTO shared_booking_windows(work_unit_id,pool_id,window_key,amount_milli,
        actual_milli,actual_event_seq) VALUES(?1,'pool','week',2000,2500,1)",
        [&work_unit]).unwrap();
    drop(db);
    let state = d.call("swarm.get", json!({"id":id}));
    let capacity = &state["capacity"];
    assert_eq!(capacity["provider_usage_state"], "mixed");
    assert_eq!(capacity["windows"][0]["outstanding_estimate_milli"], 1000);
    assert_eq!(capacity["windows"][0]["measured_usage_milli"], 2500);
    assert_eq!(capacity["windows"][0]["available_after_reserve_milli"], 4500);
    d.kill9();
    d.spawn();
    let listed = d.call("swarm.list",json!({"limit":20}));
    let again = listed["runs"].as_array().unwrap().iter().find(|run| run["id"] == id).unwrap();
    assert_eq!(again["capacity"], *capacity);
}

// A settled booking that drew nothing is measured usage of zero, not unknown: the window reports
// "measured" and the run's provider usage follows it.
#[test]
fn swarm_status_reports_settled_zero_usage_as_measured() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Zero usage",
        "objective":"Audit one route","allowed_targets":["fixture-a"]}));
    let id = made["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,
        "jobs":[{"id":"a","title":"Audit route","acceptance":"Evidence","deps":[]}]}));
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let admitted = d.call("swarm.admit", json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"a","target_id":"fixture-a","request_id":"zero-a","now_ms":at,
        "required_capabilities":["code"],"estimate_milli":{"points":1000},"purpose":"worker",
        "snapshot":{"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
          "targets":[{"id":"fixture-a","account_id":"fixture-account","pool_ids":["pool"],
            "capabilities":["code"],"health":"up","auth":"ok"}],
          "pools":[{"id":"pool","windows":[{"id":"week","unit":"points",
            "remaining_milli":100000,"protected_milli":0,"reserved_milli":0,
            "confidence":"exact","expires_ms":at+60000}]}]}}));
    assert_eq!(admitted["status"], "admitted");
    let attempt = admitted["attempt_id"].as_str().unwrap();
    let work_unit = format!("swarm/{attempt}");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    // Clear the outstanding reservation so the window carries no estimate, then settle its booking
    // window at zero drawn.
    db.execute("DELETE FROM swarm_reservations WHERE run_id=?1", [id]).unwrap();
    db.execute("INSERT INTO shared_booking_intents(work_unit_id,request_hash,caller,route_id,
        profile_id,quota_profile_id,account_generation,quota_event_seq,phase,created_ms,updated_ms,
        run_id,settled_ms,outcome,draw_source,swarm_run_id,swarm_attempt_id)
        VALUES(?1,'hash','swarm','fixture-a','fixture-a','fixture-a',1,1,'released',?2,?2,
        NULL,?2,'observed_after_settlement','qualified',?3,?4)",
        rusqlite::params![work_unit,at,id,attempt]).unwrap();
    db.execute("INSERT INTO auto_pool_claims(work_unit_id,pool_id,account_generation,state,
        created_ms,released_ms) VALUES(?1,'pool',1,'released',?2,?2)",
        rusqlite::params![work_unit,at]).unwrap();
    // The window is settled (actual_milli is not null) and drew nothing; its reserved amount is
    // positive but contributes no outstanding estimate once settled.
    db.execute("INSERT INTO shared_booking_windows(work_unit_id,pool_id,window_key,amount_milli,
        actual_milli,actual_event_seq) VALUES(?1,'pool','week',2000,0,1)",
        [&work_unit]).unwrap();
    drop(db);
    let state = d.call("swarm.get", json!({"id":id}));
    let capacity = &state["capacity"];
    assert_eq!(capacity["windows"][0]["outstanding_estimate_milli"], 0);
    assert_eq!(capacity["windows"][0]["measured_usage_milli"], 0);
    assert_eq!(capacity["windows"][0]["usage_state"], "measured", "{capacity}");
    assert_eq!(capacity["provider_usage_state"], "measured", "{capacity}");
}

// The current constraint mirrors the ordered admission guards: a review backlog at the hold mark
// binds admission before the worker ceiling, and the readout names it.
#[test]
fn swarm_current_constraint_reports_review_backlog() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Backlog readout",
        "objective":"Audit one route","allowed_targets":["fixture-a"]}));
    let id = made["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,
        "jobs":[{"id":"a","title":"Audit route","acceptance":"Evidence","deps":[]}]}));
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let admitted = d.call("swarm.admit", json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"a","target_id":"fixture-a","request_id":"backlog-a","now_ms":at,
        "required_capabilities":["code"],"estimate_milli":{"points":1000},"purpose":"worker",
        "snapshot":{"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
          "targets":[{"id":"fixture-a","account_id":"fixture-account","pool_ids":["pool"],
            "capabilities":["code"],"health":"up","auth":"ok"}],
          "pools":[{"id":"pool","windows":[{"id":"week","unit":"points",
            "remaining_milli":100000,"protected_milli":0,"reserved_milli":0,
            "confidence":"exact","expires_ms":at+60000}]}]}}));
    assert_eq!(admitted["status"], "admitted");
    // With room on the worker ceiling and no backlog, nothing binds yet.
    let before = d.call("swarm.get", json!({"id":id}));
    assert_eq!(before["capacity"]["current_constraint"]["kind"], "capacity_available",
        "{}", before["capacity"]["current_constraint"]);
    // Submitted (done, awaiting review) jobs at the hold mark make the backlog the binding guard,
    // checked ahead of the worker ceiling just as admission checks it.
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    for n in 0..8 {
        db.execute("INSERT INTO swarm_jobs(run_id,id,plan_revision,title,acceptance,deps,status,
            created_ms,updated_ms) VALUES(?1,?2,1,'Review me','Evidence','[]','submitted',?3,?3)",
            rusqlite::params![id, format!("done-{n}"), at]).unwrap();
    }
    drop(db);
    let state = d.call("swarm.get", json!({"id":id}));
    let constraint = &state["capacity"]["current_constraint"];
    assert_eq!(constraint["kind"], "review_backlog", "{constraint}");
    assert_eq!(constraint["pending_review"], 8, "{constraint}");
}

#[test]
fn stopped_empty_swarm_is_terminal_and_releases_category() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Reusable", "objective":"Audit",
        "allowed_targets":[]}));
    let id = made["id"].as_str().unwrap();
    let stopped = d.call("swarm.stop", json!({"run_id":id,"generation":1,"revision":0}));
    assert_eq!(stopped["status"],"stopped","{stopped}");
    assert_eq!(d.call("swarm.get",json!({"id":id}))["status"],"stopped");
    assert_eq!(d.call("swarm.get",json!({"id":id}))["stop_reason"],"requested");
    let coverage=d.call("swarm.coverage",json!({"run_id":id}));
    assert_eq!(coverage["outcome"],"incomplete","{coverage}");
    assert_eq!(coverage["rows"].as_array().unwrap().len(),0);
    let again = d.call("swarm.create",json!({"category":"Reusable", "objective":"Next audit",
        "allowed_targets":[]}));
    assert_ne!(again["id"],id);
}

#[test]
fn large_conflict_history_does_not_hide_terminal_coverage() {
    let d=Daemon::start(&[]);
    let made=d.call("swarm.create",json!({"category":"Long conflict history",
        "objective":"Preserve partial coverage","allowed_targets":[]}));
    let run=made["id"].as_str().unwrap();
    d.call("swarm.stop",json!({"run_id":run}));
    let mut db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let tx=db.transaction().unwrap();
    for n in 0..1001 {
        tx.execute("INSERT INTO swarm_conflicts(run_id,conflict_id,generation,revision,
            left_job_id,left_artifact_id,right_job_id,right_artifact_id,reason,status,
            outcome,created_ms,updated_ms)
            VALUES(?1,?2,1,0,'left','left-proof','right','right-proof',
                'different fixture responses','unresolved','unresolved',?3,?3)",
            rusqlite::params![run,format!("conflict-{n:04}"),n]).unwrap();
    }
    tx.commit().unwrap();
    let report=d.call("swarm.coverage",json!({"run_id":run}));
    assert_eq!(report["outcome"],"incomplete","{report}");
    assert_eq!(report["unresolved_conflict_count"],1001,"{report}");
    assert_eq!(report["conflicts_truncated"],true,"{report}");
    assert_eq!(report["conflicts"].as_array().unwrap().len(),100);
}

#[test]
fn user_stop_needs_only_the_run_id_even_after_a_plan_revision() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Stop from stale view",
        "objective":"Audit", "allowed_targets":["system-codex"]}));
    let id = made["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"inspect","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    let stopped = d.call("swarm.stop",json!({"run_id":id}));
    assert_eq!(stopped["status"],"stopped","{stopped}");
    assert_eq!(stopped["stop_reason"],"requested");
    let duplicate = d.call("swarm.stop",json!({"run_id":id,
        "generation":0,"revision":0}));
    assert_eq!(duplicate["status"],"stopped");
    assert_eq!(duplicate["duplicate"],true);
}

#[test]
fn partial_close_cannot_invent_exhaustion_or_override_user_stop() {
    let d=Daemon::start(&[]);
    let made=d.call("swarm.create",json!({"category":"Partial order",
        "objective":"Inspect a path","allowed_targets":["fixture"]}));
    let run=made["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":run,"generation":1,"revision":0,"jobs":[
        {"id":"inspect","title":"Inspect","acceptance":"proof"}
    ]}));
    let report=json!({"run_id":run,"generation":1,"revision":1,
        "expected_revision":1,"expected_control_revision":0,"request_id":"false-exhaustion",
        "incomplete_reason":"attempts_exhausted","summary":"Could not finish",
        "limitations":"No more attempts"});
    assert!(d.try_call("swarm.partial",report.clone()).unwrap_err()
        .contains("lacks recorded evidence"));
    assert_eq!(d.call("swarm.get",json!({"id":run}))["status"],"planning");
    assert_eq!(d.call("swarm.get",json!({"id":run}))["partial_report"],serde_json::Value::Null);
    assert_eq!(d.call("swarm.stop",json!({"run_id":run}))["status"],"stopped");
    assert!(d.try_call("swarm.partial",report).is_err());
    let after=d.call("swarm.get",json!({"id":run}));
    assert_eq!(after["stop_reason"],"requested");
    assert_eq!(after["partial_report"],serde_json::Value::Null);
}

#[test]
fn narrowing_scope_supersedes_queued_work_and_stops_an_active_excluded_attempt() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create",json!({"category":"Catalog scope",
        "objective":"Migrate resource modules","allowed_targets":["system-codex"]}));
    let run = made["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":run,"generation":1,"revision":0,"jobs":[
        {"id":"keep","title":"Keep module","acceptance":"cursor check","deps":[]},
        {"id":"omit_queued","title":"Omit queued","acceptance":"cursor check","deps":[]},
        {"id":"omit_active","title":"Omit active","acceptance":"cursor check","deps":[]}
    ]}));
    d.call("swarm.claim",json!({"run_id":run,"job_id":"omit_queued",
        "generation":1,"revision":1,"resource":"file:queued","mode":"write"}));
    let active=d.call("swarm.attempt.register",json!({"run_id":run,"generation":1,
        "revision":1,"job_id":"omit_active"}));
    d.call("swarm.artifact.put",json!({"run_id":run,"job_id":"omit_active",
        "attempt_id":active["id"],"token":active["token"],"artifact_id":"old-proof",
        "source_revision":1,"kind":"finding","content":"old work remains inspectable"}));
    d.call("swarm.report",json!({"run_id":run,"job_id":"omit_active",
        "attempt_id":active["id"],"token":active["token"],
        "message_id":"old-result","type":"result","revision":1,
        "payload":{"artifact_ids":["old-proof"]}}));
    let revised=d.call("swarm.revise",json!({"id":run,"generation":1,
        "expected_revision":1,"reason":"Owner narrowed the migration",
        "jobs":[{"id":"keep","title":"Keep module","acceptance":"cursor check","deps":[]}]}));
    assert_eq!(revised["revision"],2);
    assert_eq!(revised["superseded"],2);
    let jobs=d.call("swarm.jobs",json!({"id":run,"limit":10}));
    let status=|job:&str| jobs["jobs"].as_array().unwrap().iter()
        .find(|row| row["id"]==job).unwrap()["status"].clone();
    assert_eq!(status("keep"),"ready");
    assert_eq!(status("omit_queued"),"superseded");
    assert_eq!(status("omit_active"),"cancel_requested");
    assert_eq!(d.call("swarm.jobs",json!({"id":run,"status":"superseded"}))["jobs"]
        .as_array().unwrap().len(),1);
    let control=d.call("swarm.messages",json!({"run_id":run,"recipient":active["id"],
        "token":active["token"]}));
    assert!(control["messages"].as_array().unwrap().iter().any(|m|m["type"]=="stop"));
    assert!(d.try_call("swarm.decide",json!({"run_id":run,"generation":1,"revision":2,
        "job_id":"omit_active","decision":"accept","evidence":["old-proof"]})).is_err());
    d.call("swarm.attempt.confirm_exit",json!({"run_id":run,"job_id":"omit_active",
        "attempt_id":active["id"],"generation":1,"revision":2}));
    let after=d.call("swarm.jobs",json!({"id":run,"limit":10}));
    assert_eq!(after["jobs"].as_array().unwrap().iter()
        .find(|row|row["id"]=="omit_active").unwrap()["status"],"superseded");
    let coverage=d.call("swarm.coverage",json!({"run_id":run}));
    assert_eq!(coverage["rows"].as_array().unwrap().iter()
        .find(|row|row["job_id"]=="omit_active").unwrap()["coverage_state"],
        "excluded_by_scope");
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let proof: String=db.query_row("SELECT content FROM swarm_artifacts WHERE run_id=?1 AND id='old-proof'",
        [run],|row|row.get(0)).unwrap();
    assert_eq!(proof,"old work remains inspectable");
    let claim: String=db.query_row("SELECT status FROM swarm_claims WHERE run_id=?1 AND job_id='omit_queued'",
        [run],|row|row.get(0)).unwrap();
    assert_eq!(claim,"released");
}

#[test]
fn narrowed_scope_completion_requires_only_retained_jobs() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create",json!({"category":"Narrowed completion",
        "objective":"Inspect two modules","allowed_targets":["system-codex"]}));
    let run = made["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":run,"generation":1,"revision":0,"jobs":[
        {"id":"keep","title":"Keep","acceptance":"proof","deps":[]},
        {"id":"omit","title":"Omit","acceptance":"proof","deps":[]}
    ]}));
    d.call("swarm.revise",json!({"id":run,"generation":1,"expected_revision":1,
        "reason":"Owner narrowed scope","jobs":[
            {"id":"keep","title":"Keep","acceptance":"proof","deps":[]}]}));
    let attempt=d.call("swarm.attempt.register",json!({"run_id":run,
        "generation":1,"revision":2,"job_id":"keep"}));
    d.call("swarm.artifact.put",json!({"run_id":run,"job_id":"keep",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "artifact_id":"keep-proof","source_revision":1,"kind":"finding","content":"checked"}));
    d.call("swarm.report",json!({"run_id":run,"job_id":"keep",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "message_id":"keep-result","type":"result","revision":1,
        "payload":{"artifact_ids":["keep-proof"]}}));
    d.call("swarm.decide",json!({"run_id":run,"generation":1,"revision":2,
        "job_id":"keep","decision":"accept","evidence":["keep-proof"]}));
    d.call("swarm.attempt.confirm_exit",json!({"run_id":run,"job_id":"keep",
        "attempt_id":attempt["id"],"generation":1,"revision":2}));
    d.call("swarm.ack",json!({"run_id":run,"message_id":"keep-result",
        "recipient":"director","generation":1,"revision":1,"phase":"applied"}));
    rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap()
        .execute("UPDATE swarm_runs SET status='running' WHERE id=?1",[run]).unwrap();
    let check=json!({"job_id":"keep","outcome":"passed","evidence":["keep-proof"]});
    let extra=json!({"job_id":"omit","outcome":"passed","evidence":["keep-proof"]});
    let base=json!({"run_id":run,"generation":1,"revision":2,
        "request_id":"narrow-complete","summary":"One module checked",
        "verification":"Retained module evidence reviewed"});
    let mut bad=base.clone();
    bad["checks"]=json!([check.clone(),extra]);
    assert!(d.try_call("swarm.complete",bad).unwrap_err()
        .contains("every planned job"));
    let mut good=base;
    good["checks"]=json!([check]);
    assert_eq!(d.call("swarm.complete",good)["status"],"completed");
    let coverage=d.call("swarm.coverage",json!({"run_id":run}));
    assert_eq!(coverage["outcome"],"complete","{coverage}");
    assert_eq!(coverage["completion"]["valid"],true);
}

#[test]
fn cancelled_jobs_release_claims_for_later_swarms() {
    let d = Daemon::start(&[]);
    for (category, action) in [("Stop claim", "swarm.stop"), ("Off claim", "swarm.off")] {
        let made = d.call("swarm.create", json!({"category":category,"objective":"Audit",
            "allowed_targets":["system-codex"]}));
        let id = made["id"].as_str().unwrap();
        d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[
            {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
        ]}));
        d.call("swarm.claim",json!({"run_id":id,"job_id":"j","generation":1,
            "revision":1,"resource":"db:shared-stop","mode":"write"}));
        let ended = d.call(action,json!({"run_id":id,"generation":1,"revision":1}));
        assert_eq!(ended["status"],"stopped","{ended}");
        let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let status: String = db.query_row(
            "SELECT status FROM swarm_claims WHERE run_id=?1 AND job_id='j'",[id],|r|r.get(0)).unwrap();
        assert_eq!(status,"released");
    }
}

#[test]
fn stop_releases_claims_from_workers_that_already_finished() {
    let mut d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Finished worker claim",
        "objective":"Audit","allowed_targets":["system-codex"]}));
    let run = made["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":run,"generation":1,"revision":0,"jobs":[
        {"id":"safe","title":"Inspect safely","acceptance":"evidence","deps":[]},
        {"id":"unsafe","title":"Inspect with an effect","acceptance":"evidence","deps":[]}
    ]}));
    let mut attempts = Vec::new();
    for job in ["safe","unsafe"] {
        d.call("swarm.claim",json!({"run_id":run,"job_id":job,"generation":1,
            "revision":1,"resource":format!("file:finished-{job}"),"mode":"write"}));
        attempts.push((job,d.call("swarm.attempt.register",json!({"run_id":run,
            "job_id":job,"generation":1,"revision":1}))["id"].as_str().unwrap().to_string()));
    }
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("UPDATE swarm_attempts SET status='finished' WHERE run_id=?1",[run]).unwrap();
    db.execute("INSERT INTO swarm_effects(run_id,effect_id,job_id,attempt_id,revision,
        operation_sha256,outcome,created_ms,updated_ms)
        VALUES(?1,'unsafe-effect','unsafe',?2,1,'unsafe-operation','unknown',1,1)",
        [run,attempts.iter().find(|(job,_)| *job=="unsafe").unwrap().1.as_str()]).unwrap();

    let stopped = d.call("swarm.stop",json!({"run_id":run}));
    assert_eq!(stopped["status"],"stopped","{stopped}");
    let state = |job: &str| -> (String,String) { (
        db.query_row("SELECT status FROM swarm_jobs WHERE run_id=?1 AND id=?2",
            [run,job],|r|r.get(0)).unwrap(),
        db.query_row("SELECT status FROM swarm_claims WHERE run_id=?1 AND job_id=?2",
            [run,job],|r|r.get(0)).unwrap(),
    ) };
    assert_eq!(state("safe"),("cancelled".into(),"released".into()));
    assert_eq!(state("unsafe"),("blocked".into(),"active".into()));

    // Upgrade an old terminal row whose Stop predated this reconciliation.
    db.execute("UPDATE swarm_jobs SET status='cancel_requested' WHERE run_id=?1 AND id='safe'",
        [run]).unwrap();
    db.execute("UPDATE swarm_claims SET status='active' WHERE run_id=?1 AND job_id='safe'",
        [run]).unwrap();
    drop(db);
    d.kill9();
    d.spawn();
    let deadline = std::time::Instant::now()+std::time::Duration::from_secs(5);
    loop {
        let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        let state: (String,String) = db.query_row(
            "SELECT j.status,c.status FROM swarm_jobs j JOIN swarm_claims c
             ON c.run_id=j.run_id AND c.job_id=j.id
             WHERE j.run_id=?1 AND j.id='safe'",[run],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        if state == ("cancelled".into(),"released".into()) { break; }
        assert!(std::time::Instant::now()<deadline,"restart left a safe terminal claim: {state:?}");
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

#[test]
fn plan_validates_dependencies_and_revision_before_dispatch() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Backend", "objective":"Check routes", "allowed_targets":["system-codex"]}));
    let id = made["id"].as_str().unwrap();
    let cycle = json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"a","title":"A","acceptance":"evidence","deps":["b"]},
        {"id":"b","title":"B","acceptance":"evidence","deps":["a"]}
    ]});
    assert!(d
        .try_call("swarm.plan", cycle)
        .unwrap_err()
        .contains("cycle"));
    assert_eq!(d.call("swarm.get",json!({"id":id}))["failed_planning_turns"],1);
    let planned = d.call(
        "swarm.plan",
        json!({"id":id,"generation":1,"revision":0,"jobs":[
            {"id":"routes","title":"Inspect routes","acceptance":"route matrix","deps":[]},
            {"id":"verify","title":"Verify findings","acceptance":"reproduction","deps":["routes"]}
        ]}),
    );
    assert_eq!(planned["revision"], 1);
    assert_eq!(d.call("swarm.get",json!({"id":id}))["failed_planning_turns"],0);
    let jobs = d.call("swarm.jobs", json!({"id":id,"limit":10}));
    assert_eq!(jobs["jobs"].as_array().unwrap().len(), 2);
    assert_eq!(jobs["jobs"][0]["status"], "ready");
    assert_eq!(jobs["jobs"][1]["status"], "planned");
    let unchanged=d.call("swarm.plan",json!({"id":id,"generation":1,"revision":1,"jobs":[
        {"id":"routes","title":"Inspect routes","acceptance":"route matrix","deps":[]},
        {"id":"verify","title":"Verify findings","acceptance":"reproduction","deps":["routes"]}
    ]}));
    assert_eq!(unchanged["unchanged"],true);
    assert_eq!(unchanged["revision"],1);
    assert!(d
        .try_call(
            "swarm.plan",
            json!({"id":id,"generation":1,"revision":0,"jobs":[]})
        )
        .unwrap_err()
        .contains("revision"));
    assert!(d
        .try_call(
            "swarm.plan",
            json!({"id":id,"generation":0,"revision":1,"jobs":[]})
        )
        .unwrap_err()
        .contains("generation"));
}

#[test]
fn two_invalid_planning_turns_stall_but_stale_calls_do_not_count() {
    let mut d=Daemon::start(&[]);
    let made=d.call("swarm.create",json!({"category":"Planning failures","objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id=made["id"].as_str().unwrap();
    let bad=json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"orphan","title":"Orphan","acceptance":"evidence","deps":["missing"]}
    ]});
    assert!(d.try_call("swarm.plan",json!({"id":id,"generation":0,"revision":0,
        "jobs":bad["jobs"]})).is_err());
    assert_eq!(d.call("swarm.get",json!({"id":id}))["failed_planning_turns"],0);
    assert!(d.try_call("swarm.plan",bad.clone()).unwrap_err().contains("unknown dependency"));
    assert_eq!(d.call("swarm.get",json!({"id":id}))["failed_planning_turns"],1);
    d.kill9();
    d.spawn();
    assert!(d.try_call("swarm.plan",bad).unwrap_err().contains("unknown dependency"));
    let stalled=d.call("swarm.get",json!({"id":id}));
    assert_eq!(stalled["status"],"stalled");
    assert_eq!(stalled["stall_reason"],"planning_failed");
    assert_eq!(stalled["failed_planning_turns"],2);
    assert!(d.try_call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"valid","title":"Valid","acceptance":"evidence","deps":[]}
    ]})).is_err());
    assert!(d.try_call("swarm.director.recover",json!({"run_id":id,"generation":1,
        "revision":0,"termination":"confirmed_dead"})).is_err());
    assert_eq!(d.call("swarm.stop",json!({"run_id":id,"generation":1,
        "revision":0}))["status"],"stopped");
}

#[test]
fn two_invalid_repair_revisions_share_the_planning_stall_limit() {
    let d=Daemon::start(&[]);
    let made=d.call("swarm.create",json!({"category":"Repair failures","objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id=made["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    let unchanged=d.call("swarm.revise",json!({"id":id,"generation":1,
        "expected_revision":1,"reason":"repeat","jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    assert_eq!(unchanged["unchanged"],true);
    assert_eq!(unchanged["revision"],1);
    let bad=json!({"id":id,"generation":1,"expected_revision":1,"reason":"repair",
        "jobs":[{"id":"j","title":"Inspect","acceptance":"evidence","deps":["missing"]}]});
    assert!(d.try_call("swarm.revise",json!({"id":id,"generation":0,
        "expected_revision":1,"reason":"repair","jobs":bad["jobs"]})).is_err());
    assert_eq!(d.call("swarm.get",json!({"id":id}))["failed_planning_turns"],0);
    for n in 1..=2 {
        assert!(d.try_call("swarm.revise",bad.clone()).unwrap_err().contains("unknown dependency"));
        assert_eq!(d.call("swarm.get",json!({"id":id}))["failed_planning_turns"],n);
    }
    let state=d.call("swarm.get",json!({"id":id}));
    assert_eq!(state["status"],"stalled");
    assert_eq!(state["stall_reason"],"planning_failed");
    assert_eq!(d.call("swarm.jobs",json!({"id":id}))["jobs"][0]["status"],"ready");
}

#[test]
fn partial_plan_keeps_independent_valid_subgraphs() {
    let d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Partial graph","objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id = run["id"].as_str().unwrap();
    let planned = d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,
        "allow_partial":true,"jobs":[
            {"id":"root","title":"Root","acceptance":"evidence","deps":[]},
            {"id":"child","title":"Child","acceptance":"evidence","deps":["root"]},
            {"id":"independent","title":"Independent","acceptance":"evidence","deps":[]},
            {"id":"missing","title":"Missing","acceptance":"evidence","deps":["unknown"]},
            {"id":"depends-on-bad","title":"Dependent","acceptance":"evidence","deps":["missing"]},
            {"id":"cycle-a","title":"Cycle A","acceptance":"evidence","deps":["cycle-b"]},
            {"id":"cycle-b","title":"Cycle B","acceptance":"evidence","deps":["cycle-a"]},
            {"id":"no-check","title":"No check","deps":[]},
            {"id":"duplicate","title":"One","acceptance":"evidence","deps":[]},
            {"id":"duplicate","title":"Two","acceptance":"evidence","deps":[]}
        ]}));
    assert_eq!(planned["job_count"], 3);
    assert_eq!(planned["rejected"].as_array().unwrap().len(), 7);
    let jobs = d.call("swarm.jobs",json!({"id":id,"limit":100}))["jobs"].as_array().unwrap().clone();
    assert_eq!(jobs.len(), 3);
    assert_eq!(jobs.iter().filter(|job| job["status"] == "ready").count(), 2);
    assert_eq!(jobs.iter().filter(|job| job["status"] == "planned").count(), 1);
}

#[test]
fn large_plan_pages_without_loading_every_job() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Catalog", "objective":"Audit modules", "allowed_targets":["system-codex"]}));
    let id = made["id"].as_str().unwrap();
    let jobs: Vec<_> = (0..100).map(|n| json!({"id":format!("job-{n:03}"),"title":format!("Module {n}"),"acceptance":"findings and evidence","deps":[]})).collect();
    d.call(
        "swarm.plan",
        json!({"id":id,"generation":1,"revision":0,"jobs":jobs}),
    );
    let first = d.call("swarm.jobs", json!({"id":id,"limit":30}));
    assert_eq!(first["jobs"].as_array().unwrap().len(), 30);
    let cursor = first["next_cursor"].as_str().unwrap();
    let second = d.call("swarm.jobs", json!({"id":id,"limit":30,"cursor":cursor}));
    assert_eq!(second["jobs"].as_array().unwrap().len(), 30);
    assert_ne!(first["jobs"][0]["id"], second["jobs"][0]["id"]);
    assert_eq!(
        d.call("state", json!({}))["tasks"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}

#[test]
fn large_run_readout_counts_states_without_inventing_live_workers() {
    let mut d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Large readout",
        "objective":"Audit one hundred modules","allowed_targets":["system-codex"]}));
    let id = made["id"].as_str().unwrap();
    let jobs: Vec<_> = (0..100).map(|n| json!({"id":format!("job-{n:03}"),
        "title":format!("Module {n}"),"acceptance":"evidence","deps":[]})).collect();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":jobs}));
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("UPDATE swarm_jobs SET status='running' WHERE run_id=?1 AND id<'job-032'",[id]).unwrap();
    db.execute("UPDATE swarm_jobs SET status='submitted' WHERE run_id=?1 AND id>='job-032' AND id<'job-040'",[id]).unwrap();
    db.execute("UPDATE swarm_jobs SET status='blocked' WHERE run_id=?1 AND id>='job-040' AND id<'job-044'",[id]).unwrap();
    let state = d.call("swarm.get",json!({"id":id}));
    assert_eq!(state["job_counts"]["total"],100);
    assert_eq!(state["job_counts"]["by_status"]["running"],32);
    assert_eq!(state["job_counts"]["by_status"]["submitted"],8);
    assert_eq!(state["job_counts"]["by_status"]["blocked"],4);
    assert_eq!(state["job_counts"]["by_status"]["ready"],56);
    assert_eq!(state["active_worker_processes"],0);
    assert_eq!(state["registered_attempts"],0);
    let first = d.call("swarm.jobs",json!({"id":id,"status":"running","limit":20}));
    assert_eq!(first["jobs"].as_array().unwrap().len(),20);
    let second = d.call("swarm.jobs",json!({"id":id,"status":"running","limit":20,
        "cursor":first["next_cursor"]}));
    assert_eq!(second["jobs"].as_array().unwrap().len(),12);
    assert!(second["next_cursor"].is_null());
    assert_eq!(d.call("swarm.jobs",json!({"id":id,"status":"blocked"}))["jobs"]
        .as_array().unwrap().len(),4);
    assert!(d.try_call("swarm.jobs",json!({"id":id,"status":"unknown"})).is_err());
    let owner = d.call("swarm.director.owner.begin",json!({"run_id":id,"generation":1}));
    let readout = d.call("swarm.get",json!({"id":id}));
    assert_eq!(readout["director"]["owner_status"],"active");
    assert!(readout["director"]["overseer_run_id"].is_null());
    assert!(!readout.to_string().contains(owner["owner_token"].as_str().unwrap()));
    d.kill9();
    d.spawn();
    assert_eq!(d.call("swarm.get",json!({"id":id}))["job_counts"],state["job_counts"]);
    assert_eq!(d.call("swarm.jobs",json!({"id":id,"status":"submitted"}))["jobs"]
        .as_array().unwrap().len(),8);
}

#[test]
fn ready_window_materializes_only_one_hundred_jobs_and_refills_after_admission() {
    let mut d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Ready window",
        "objective":"Inspect independent modules","allowed_targets":["system-codex"]}));
    let run = made["id"].as_str().unwrap();
    let mut jobs: Vec<_> = (0..130).map(|n| json!({"id":format!("job-{n:03}"),
        "title":format!("Module {n}"),"acceptance":"evidence","deps":[]})).collect();
    d.call("swarm.plan", json!({"id":run,"generation":1,"revision":0,"jobs":jobs.clone()}));
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let counts = || -> (i64,i64) {
        let ready = db.query_row("SELECT COUNT(*) FROM swarm_jobs WHERE run_id=?1 AND status='ready'",
            [run], |r| r.get(0)).unwrap();
        let planned = db.query_row("SELECT COUNT(*) FROM swarm_jobs WHERE run_id=?1 AND status='planned'",
            [run], |r| r.get(0)).unwrap();
        (ready, planned)
    };
    assert_eq!(counts(), (100,30));
    d.call("swarm.attempt.register", json!({"run_id":run,"generation":1,
        "revision":1,"job_id":"job-000"}));
    assert_eq!(counts(), (100,29));
    let promoted: String = db.query_row("SELECT status FROM swarm_jobs WHERE run_id=?1 AND id='job-100'",
        [run], |r| r.get(0)).unwrap();
    assert_eq!(promoted, "ready");
    d.kill9();
    d.spawn();
    assert_eq!(counts(), (100,29));
    jobs.push(json!({"id":"job-130","title":"Module 130","acceptance":"evidence","deps":[]}));
    d.call("swarm.revise", json!({"id":run,"generation":1,"expected_revision":1,
        "reason":"Add another independent module","jobs":jobs}));
    assert_eq!(counts(), (100,30));
}

#[test]
fn configured_backlog_cap_counts_nonterminal_jobs_across_plan_and_revision() {
    let d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Small backlog",
        "objective":"Inspect modules","allowed_targets":["system-codex"],
        "policy":{"backlog_max":2}}));
    let run = made["id"].as_str().unwrap();
    let job = |id: &str| json!({"id":id,"title":format!("Inspect {id}"),
        "acceptance":"evidence","deps":[]});
    let over = d.try_call("swarm.plan", json!({"id":run,"generation":1,"revision":0,
        "jobs":[job("j0"),job("j1"),job("j2")]})).unwrap_err();
    assert!(over.contains("backlog limit"), "{over}");
    assert_eq!(d.call("swarm.jobs", json!({"id":run}))["jobs"].as_array().unwrap().len(), 0);
    d.call("swarm.plan", json!({"id":run,"generation":1,"revision":0,
        "jobs":[job("j0"),job("j1")]}));
    let attempt = d.call("swarm.attempt.register", json!({"run_id":run,
        "generation":1,"revision":1,"job_id":"j0"}));
    d.call("swarm.artifact.put", json!({"run_id":run,"job_id":"j0",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "artifact_id":"j0-proof","source_revision":1,"kind":"finding","content":"checked"}));
    d.call("swarm.report", json!({"run_id":run,"job_id":"j0",
        "attempt_id":attempt["id"],"token":attempt["token"],"message_id":"j0-result",
        "type":"result","revision":1,"payload":{"artifact_ids":["j0-proof"]}}));
    d.call("swarm.decide", json!({"run_id":run,"generation":1,"revision":1,
        "job_id":"j0","decision":"accept","evidence":["j0-proof"]}));
    d.call("swarm.attempt.confirm_exit", json!({"run_id":run,"generation":1,"revision":1,
        "job_id":"j0","attempt_id":attempt["id"]}));
    d.call("swarm.revise", json!({"id":run,"generation":1,"expected_revision":1,
        "reason":"Add one module after acceptance","jobs":[job("j0"),job("j1"),job("j2")]}));
    let over = d.try_call("swarm.revise", json!({"id":run,"generation":1,
        "expected_revision":2,"reason":"Try one more module",
        "jobs":[job("j0"),job("j1"),job("j2"),job("j3")]})).unwrap_err();
    assert!(over.contains("backlog limit"), "{over}");
    assert_eq!(d.call("swarm.jobs", json!({"id":run}))["jobs"].as_array().unwrap().len(), 3);
}

// A job stays `reserved` for its whole attempt, so the Swarm row's queued count
// must leave out jobs whose worker process is already running: one working
// worker and one admitted job still waiting read "1 working · 1 queued", not 2.
#[test]
fn queued_count_leaves_out_jobs_whose_worker_is_running() {
    let mut d = Daemon::start(&[]);
    let made = d.call("swarm.create", json!({"category":"Queued count",
        "objective":"Audit two routes","allowed_targets":["fixture-a"]}));
    let id = made["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"a","title":"Audit route a","acceptance":"Evidence","deps":[]},
        {"id":"b","title":"Audit route b","acceptance":"Evidence","deps":[]},
        {"id":"c","title":"Audit route c","acceptance":"Evidence","deps":[]}]}));
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let snapshot = json!({"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
        "targets":[{"id":"fixture-a","account_id":"fixture-account","pool_ids":["pool"],
            "capabilities":["code"],"health":"up","auth":"ok"}],
        "pools":[{"id":"pool","windows":[{"id":"week","unit":"points",
            "remaining_milli":100000,"protected_milli":0,"reserved_milli":0,
            "confidence":"exact","expires_ms":at+60000}]}]});
    // Two workers at once need a parallel benefit decision.
    let workers: Vec<serde_json::Value> = ["a","b"].iter().map(|job| json!({"id":job,
        "elapsed_ms":100,"usage_milli":{"points":10}})).collect();
    let phase = |ms: i64| json!({"elapsed_ms":ms,"usage_milli":{"points":1}});
    let costs = |context: i64| json!({"planning":phase(10),"context":phase(context),
        "integration":phase(10),"review":phase(10),"retries":phase(0),"workers":workers});
    let decision = d.call("swarm.benefit.commit", json!({"run_id":id,"generation":1,"revision":1,
        "estimate":{"independent":true,"max_workers":2,"allocation_milli":{"points":100000},
        "finishing_reserve_milli":{"points":20000},"serial":costs(10),"parallel":costs(20)}}));
    assert_eq!(decision["decision"], "parallel", "{decision}");
    let admit = |d: &Daemon, job: &str| d.call("swarm.admit", json!({"run_id":id,"generation":1,
        "revision":1,"job_id":job,"target_id":"fixture-a","request_id":format!("queued-{job}"),
        "now_ms":at,"required_capabilities":["code"],"estimate_milli":{"points":100},
        "purpose":"worker","snapshot":snapshot}));
    let a = admit(&d, "a");
    assert_eq!(a["status"], "admitted", "{a}");
    let b = admit(&d, "b");
    assert_eq!(b["status"], "admitted", "{b}");
    let before = d.call("swarm.get", json!({"id":id}));
    assert_eq!(before["queued_jobs"], 2, "both admitted jobs wait for a worker");

    let temp = tmp();
    let checkout = repo(&temp.path().join("queued-count"));
    let launched = d.call("swarm.worker.launch", json!({"run_id":id,"job_id":"a",
        "attempt_id":a["attempt_id"],"token":a["token"],"repo":checkout,
        "program":"/bin/sleep","args":["30"],"prompt":"Inspect","title":"Worker a"}));
    assert_eq!(launched["status"], "launched", "{launched}");
    let worker = launched["overseer_run_id"].as_str().unwrap();
    d.wait_status(worker, |status| status == "running", 15);
    let state = d.call("swarm.get", json!({"id":id}));
    assert_eq!(state["active_worker_processes"], 1);
    assert_eq!(state["job_counts"]["by_status"]["reserved"], 2,
        "a running worker's job is still reserved");
    assert_eq!(state["queued_jobs"], 1, "the working job is not also queued: {state}");
    let listed = d.call("swarm.list", json!({"limit":20}));
    let row = listed["runs"].as_array().unwrap().iter().find(|run| run["id"] == id).unwrap();
    assert_eq!(row["queued_jobs"], 1, "the list row carries the same count");
    d.call("swarm.stop", json!({"run_id":id}));
    d.wait_status(worker, |status| status != "running", 15);
}
