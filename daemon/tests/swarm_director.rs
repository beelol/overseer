mod common;

use common::*;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

#[test]
fn unreviewed_result_returns_to_director_after_batch_completion_and_restart() {
    let mut d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Durable result review",
        "objective":"Audit","allowed_targets":["system-codex"]}));
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}]}));
    let attempt = d.call("swarm.attempt.register", json!({"run_id":id,
        "generation":1,"revision":1,"job_id":"j"}));
    d.call("swarm.artifact.put", json!({"run_id":id,"job_id":"j",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "artifact_id":"proof","source_revision":1,"kind":"finding","content":"verified"}));
    d.call("swarm.report", json!({"run_id":id,"job_id":"j",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "message_id":"progress-1","type":"progress","revision":1,
        "payload":{"note":"ready for review"}}));
    d.call("swarm.report", json!({"run_id":id,"job_id":"j",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "message_id":"result-1","type":"result","revision":1,
        "payload":{"artifact_ids":["proof"]}}));
    let first = d.call("swarm.director.claim_batch", json!({"run_id":id,
        "generation":1,"revision":1,"now_ms":now()+6000}));
    assert_eq!(first["messages"].as_array().unwrap().len(), 2);
    let unreviewed = d.call("swarm.director.complete_batch", json!({"run_id":id,
        "generation":1,"turn_id":first["turn_id"],"token":first["token"]}));
    assert_eq!(unreviewed["applied"], 1);
    assert_eq!(unreviewed["pending_review"], 1);
    d.kill9();
    d.spawn();
    d.call("swarm.revise", json!({"id":id,"generation":1,"expected_revision":1,
        "reason":"Add an independent coverage check","jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]},
        {"id":"other","title":"Check logs","acceptance":"evidence","deps":[]}]}));
    let second = d.call("swarm.director.claim_batch", json!({"run_id":id,
        "generation":1,"revision":2,"now_ms":now()+6000}));
    assert_eq!(second["messages"].as_array().unwrap().len(), 1);
    assert_eq!(second["messages"][0]["message_id"], "result-1");
    d.call("swarm.decide", json!({"run_id":id,"generation":1,"revision":2,
        "job_id":"j","decision":"accept","evidence":["proof"]}));
    let reviewed = d.call("swarm.director.complete_batch", json!({"run_id":id,
        "generation":1,"turn_id":second["turn_id"],"token":second["token"]}));
    assert_eq!(reviewed["applied"], 1);
    assert_eq!(reviewed["pending_review"], 0);
    let first_replay = d.call("swarm.director.complete_batch", json!({"run_id":id,
        "generation":1,"turn_id":first["turn_id"],"token":first["token"]}));
    assert_eq!(first_replay["duplicate"], true);
    assert_eq!(first_replay["applied"], 1);
    assert_eq!(first_replay["pending_review"], 1);
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let (phase, decisions): (String, i64) = (
        db.query_row("SELECT phase FROM swarm_messages WHERE run_id=?1 AND message_id='result-1'",
            [id], |r| r.get(0)).unwrap(),
        db.query_row("SELECT COUNT(*) FROM swarm_decisions WHERE run_id=?1 AND job_id='j'",
            [id], |r| r.get(0)).unwrap(),
    );
    assert_eq!(phase, "applied");
    assert_eq!(decisions, 1);
}

#[test]
fn superseded_result_is_applied_after_delivery_without_accepting_old_evidence() {
    let d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Revision inbox",
        "objective":"Audit","allowed_targets":["system-codex"]}));
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"old evidence","deps":[]}]}));
    let attempt = d.call("swarm.attempt.register", json!({"run_id":id,
        "generation":1,"revision":1,"job_id":"j"}));
    d.call("swarm.report", json!({"run_id":id,"job_id":"j",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "message_id":"old-result","type":"result","revision":1,
        "payload":{"note":"before revision"}}));
    d.call("swarm.revise", json!({"id":id,"generation":1,"expected_revision":1,
        "reason":"Evidence requirement changed","jobs":[
        {"id":"j","title":"Inspect","acceptance":"new evidence","deps":[]}]}));
    let turn = d.call("swarm.director.claim_batch", json!({"run_id":id,
        "generation":1,"revision":2,"now_ms":now()+6000}));
    assert_eq!(turn["status"], "claimed");
    assert_eq!(turn["messages"][0]["message_id"], "old-result");
    assert_eq!(turn["messages"][0]["revision"], 1);
    let done = d.call("swarm.director.complete_batch", json!({"run_id":id,
        "generation":1,"turn_id":turn["turn_id"],"token":turn["token"]}));
    assert_eq!(done["pending_review"], 0);
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let (phase, decisions): (String, i64) = (
        db.query_row("SELECT phase FROM swarm_messages WHERE run_id=?1 AND message_id='old-result'",
            [id], |r| r.get(0)).unwrap(),
        db.query_row("SELECT COUNT(*) FROM swarm_decisions WHERE run_id=?1 AND job_id='j'",
            [id], |r| r.get(0)).unwrap(),
    );
    assert_eq!(phase, "applied");
    assert_eq!(decisions, 0);
}

#[test]
fn director_batches_twenty_events_and_never_claims_two_active_turns() {
    let mut d = Daemon::start(&[]);
    let run = d.call(
        "swarm.create",
        json!({"category":"Batch","objective":"Audit","allowed_targets":["system-codex"]}),
    );
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[{"id":"j","title":"J","acceptance":"evidence","deps":[]}]}));
    let attempt = d.call(
        "swarm.attempt.register",
        json!({"run_id":id,"generation":1,"revision":1,"job_id":"j"}),
    );
    let aid = attempt["id"].as_str().unwrap();
    let token = attempt["token"].as_str().unwrap();
    for n in 0..21 {
        d.call(
            "swarm.report",
            json!({"run_id":id,"job_id":"j","attempt_id":aid,"token":token,
            "message_id":format!("event-{n}"),"type":"progress","revision":1,"payload":{"step":n}}),
        );
    }
    let first = d.call(
        "swarm.director.claim_batch",
        json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()}),
    );
    assert_eq!(first["status"], "claimed");
    assert_eq!(first["messages"].as_array().unwrap().len(), 20);
    assert_eq!(
        d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()+6000})
        )["status"],
        "busy"
    );
    d.kill9();
    d.spawn();
    assert_eq!(
        d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()+6000})
        )["status"],
        "busy"
    );
    let done = d.call(
        "swarm.director.complete_batch",
        json!({"run_id":id,"generation":1,"turn_id":first["turn_id"],"token":first["token"]}),
    );
    assert_eq!(done["applied"], 20);
    assert_eq!(
        d.call(
            "swarm.director.complete_batch",
            json!({"run_id":id,"generation":1,"turn_id":first["turn_id"],"token":first["token"]})
        )["duplicate"],
        true
    );
    let next = d.call(
        "swarm.director.claim_batch",
        json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()+6000}),
    );
    assert_eq!(next["messages"].as_array().unwrap().len(), 1);
}

#[test]
fn director_waits_for_age_or_byte_limit_without_background_inference() {
    let d = Daemon::start(&[]);
    let run = d.call(
        "swarm.create",
        json!({"category":"Byte batch","objective":"Audit","allowed_targets":["system-codex"]}),
    );
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[{"id":"j","title":"J","acceptance":"evidence","deps":[]}]}));
    let attempt = d.call(
        "swarm.attempt.register",
        json!({"run_id":id,"generation":1,"revision":1,"job_id":"j"}),
    );
    let aid = attempt["id"].as_str().unwrap();
    let token = attempt["token"].as_str().unwrap();
    assert_eq!(
        d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()})
        )["status"],
        "idle"
    );
    d.call(
        "swarm.report",
        json!({"run_id":id,"job_id":"j","attempt_id":aid,"token":token,
        "message_id":"one","type":"discovery","revision":1,"payload":{"finding":"x"}}),
    );
    assert_eq!(
        d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()})
        )["status"],
        "waiting"
    );
    let aged = d.call(
        "swarm.director.claim_batch",
        json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()+6000}),
    );
    assert_eq!(aged["status"], "claimed");
    assert_eq!(aged["messages"].as_array().unwrap().len(), 1);
}

#[test]
fn inline_batch_limit_defers_excess_and_stop_halts_future_turns() {
    let d = Daemon::start(&[]);
    let run = d.call(
        "swarm.create",
        json!({"category":"Large updates","objective":"Audit","allowed_targets":["system-codex"]}),
    );
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[{"id":"j","title":"J","acceptance":"evidence","deps":[]}]}));
    let attempt = d.call(
        "swarm.attempt.register",
        json!({"run_id":id,"generation":1,"revision":1,"job_id":"j"}),
    );
    let aid = attempt["id"].as_str().unwrap();
    let token = attempt["token"].as_str().unwrap();
    for n in 0..2 {
        d.call("swarm.report",json!({"run_id":id,"job_id":"j","attempt_id":aid,"token":token,
            "message_id":format!("large-{n}"),"type":"progress","revision":1,"payload":{"text":"x".repeat(20_000)}}));
    }
    let first = d.call(
        "swarm.director.claim_batch",
        json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()}),
    );
    assert_eq!(first["messages"].as_array().unwrap().len(), 1);
    assert_eq!(first["more_pending"], true);
    assert!(first["inline_bytes"].as_i64().unwrap() <= 32 * 1024);
    d.call(
        "swarm.director.complete_batch",
        json!({"run_id":id,"generation":1,"turn_id":first["turn_id"],"token":first["token"]}),
    );
    d.call(
        "swarm.stop",
        json!({"run_id":id,"generation":1,"revision":1}),
    );
    let halted = d.call(
        "swarm.director.claim_batch",
        json!({"run_id":id,"generation":1,"revision":1,"now_ms":now()+6000}),
    );
    assert_eq!(halted["status"], "halted");
}

#[test]
fn uncertain_director_stalls_and_confirmed_replacement_replays_unapplied_batch() {
    let mut d = Daemon::start(&[]);
    let run=d.call("swarm.create",json!({"category":"Director recovery","objective":"Audit",
        "allowed_targets":["codex-a"]}));
    let id=run["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    let at=now();
    let attempt=d.call("swarm.admit",json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"j","target_id":"codex-a","request_id":"director-recovery",
        "now_ms":at,"snapshot":{"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
            "targets":[{"id":"codex-a","account_id":"account-a","pool_ids":["shared"],
                "capabilities":["code"],"health":"up","auth":"ok"}],
            "pools":[{"id":"shared","windows":[{"id":"week","unit":"points",
                "remaining_milli":100000,"protected_milli":0,"reserved_milli":0,
                "confidence":"exact","expires_ms":at+60000}]}]},
        "required_capabilities":["code"],"estimate_milli":{"points":1000},"purpose":"worker"}));
    assert_eq!(attempt["status"],"admitted");
    d.call("swarm.report",json!({"run_id":id,"job_id":"j","attempt_id":attempt["attempt_id"],
        "token":attempt["token"],"message_id":"discovery","type":"discovery",
        "revision":1,"payload":{"finding":"trace"}}));
    let first=d.call("swarm.director.claim_batch",json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":at+6000}));
    assert_eq!(first["status"],"claimed");
    d.kill9();
    d.spawn();
    let uncertain=d.call("swarm.director.recover",json!({"run_id":id,"generation":1,
        "revision":1,"termination":"unknown"}));
    assert_eq!(uncertain["status"],"stalled");
    assert!(d.try_call("swarm.pause",json!({"run_id":id,"generation":1,"revision":1})).is_err());
    assert!(d.try_call("swarm.resume",json!({"run_id":id,"generation":1,"revision":1})).is_err());
    assert_eq!(d.call("swarm.director.claim_batch",json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":at+7000}))["status"],"stalled");
    assert!(d.try_call("swarm.direct",json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"j","attempt_id":attempt["attempt_id"],"message_id":"uncertain-director",
        "type":"redirect","payload":{}})).is_err());
    d.call("swarm.report",json!({"run_id":id,"job_id":"j","attempt_id":attempt["attempt_id"],
        "token":attempt["token"],"message_id":"late-result","type":"result",
        "revision":1,"payload":{"artifact_ids":[]}}));
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let active: i64=db.query_row("SELECT COUNT(*) FROM swarm_reservations WHERE run_id=?1 AND status='active'",[id],|r|r.get(0)).unwrap();
    assert_eq!(active,1);
    let replaced=d.call("swarm.director.recover",json!({"run_id":id,"generation":1,
        "revision":1,"termination":"confirmed_dead"}));
    assert_eq!(replaced["generation"],2);
    assert!(d.try_call("swarm.director.complete_batch",json!({"run_id":id,"generation":1,
        "turn_id":first["turn_id"],"token":first["token"]})).is_err());
    assert!(d.try_call("swarm.direct",json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"j","attempt_id":attempt["attempt_id"],"message_id":"old-director",
        "type":"redirect","payload":{}})).is_err());
    let replay=d.call("swarm.director.claim_batch",json!({"run_id":id,"generation":2,
        "revision":1,"now_ms":at+12000}));
    assert_eq!(replay["status"],"claimed");
    assert_eq!(replay["messages"].as_array().unwrap().len(),2);
    assert_eq!(replay["messages"][0]["message_id"],"discovery");
    assert_eq!(replay["messages"][1]["message_id"],"late-result");
}

#[test]
fn confirmed_director_replacement_preserves_a_paused_run() {
    let mut d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Paused director", "objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    assert_eq!(d.call("swarm.pause", json!({"run_id":id,"generation":1,"revision":1}))["status"], "paused");
    assert_eq!(d.call("swarm.director.recover", json!({"run_id":id,"generation":1,
        "revision":1,"termination":"unknown"}))["status"], "stalled");
    d.kill9();
    d.spawn();
    assert_eq!(d.call("swarm.director.recover", json!({"run_id":id,"generation":1,
        "revision":1,"termination":"unknown"}))["status"], "stalled");
    let replaced = d.call("swarm.director.recover", json!({"run_id":id,"generation":1,
        "revision":1,"termination":"confirmed_dead"}));
    assert_eq!(replaced["status"], "paused");
    assert_eq!(d.call("swarm.get", json!({"id":id}))["status"], "paused");
}
#[test]
fn two_no_progress_director_turns_stall_durably_without_replaying_completion() {
    let mut d = Daemon::start(&[]);
    let run = d.call(
        "swarm.create",
        json!({"category":"Stalled director", "objective":"Audit",
        "allowed_targets":["system-codex"]}),
    );
    let id = run["id"].as_str().unwrap();
    d.call(
        "swarm.plan",
        json!({"id":id,"generation":1,"revision":0,"jobs":[
            {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
        ]}),
    );
    let attempt = d.call(
        "swarm.attempt.register",
        json!({"run_id":id,"generation":1,
        "revision":1,"job_id":"j"}),
    );
    for n in 0..2 {
        d.call(
            "swarm.report",
            json!({"run_id":id,"job_id":"j","attempt_id":attempt["id"],
            "token":attempt["token"],"message_id":format!("no-progress-{n}"),
            "type":"progress","revision":1,"payload":{"note":"still investigating"}}),
        );
        let turn = d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,
            "generation":1,"revision":1,"now_ms":now()+6000}),
        );
        assert_eq!(turn["status"], "claimed");
        let done = d.call(
            "swarm.director.complete_batch",
            json!({"run_id":id,"generation":1,
            "turn_id":turn["turn_id"],"token":turn["token"],"outcome":"no_progress"}),
        );
        assert_eq!(done["no_progress_turns"], n + 1);
        assert_eq!(done["status"], if n == 0 { "planning" } else { "stalled" });
        assert_eq!(
            d.call(
                "swarm.director.complete_batch",
                json!({"run_id":id,
            "generation":1,"turn_id":turn["turn_id"],"token":turn["token"],
            "outcome":"no_progress"})
            )["duplicate"],
            true
        );
    }
    d.kill9();
    d.spawn();
    let stalled = d.call("swarm.get", json!({"id":id}));
    assert_eq!(stalled["status"], "stalled");
    assert_eq!(stalled["stall_reason"], "director_no_progress");
    assert_eq!(stalled["no_progress_turns"], 2);
    assert_eq!(
        d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,
        "generation":1,"revision":1,"now_ms":now()+12000})
        )["status"],
        "stalled"
    );
    assert!(d
        .try_call(
            "swarm.director.recover",
            json!({"run_id":id,
        "generation":1,"revision":1,"termination":"confirmed_dead"})
        )
        .is_err());
    assert_eq!(
        d.call(
            "swarm.stop",
            json!({"run_id":id,"generation":1,
        "revision":1})
        )["status"],
        "stopping"
    );
}

#[test]
fn unsupported_progress_claim_does_not_reset_the_director_stall_counter() {
    let d = Daemon::start(&[]);
    let run = d.call(
        "swarm.create",
        json!({"category":"Director progress", "objective":"Audit",
        "allowed_targets":["system-codex"]}),
    );
    let id = run["id"].as_str().unwrap();
    d.call(
        "swarm.plan",
        json!({"id":id,"generation":1,"revision":0,"jobs":[
            {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
        ]}),
    );
    let attempt = d.call(
        "swarm.attempt.register",
        json!({"run_id":id,"generation":1,
        "revision":1,"job_id":"j"}),
    );
    for (n, outcome, expected) in [(0, "no_progress", 1), (1, "progress", 2)] {
        d.call(
            "swarm.report",
            json!({"run_id":id,"job_id":"j","attempt_id":attempt["id"],
            "token":attempt["token"],"message_id":format!("progress-reset-{n}"),
            "type":"progress","revision":1,"payload":{"step":n}}),
        );
        let turn = d.call(
            "swarm.director.claim_batch",
            json!({"run_id":id,
            "generation":1,"revision":1,"now_ms":now()+6000}),
        );
        let done = d.call(
            "swarm.director.complete_batch",
            json!({"run_id":id,"generation":1,
            "turn_id":turn["turn_id"],"token":turn["token"],"outcome":outcome}),
        );
        assert_eq!(done["no_progress_turns"], expected);
        assert_eq!(done["status"], if n == 0 { "planning" } else { "stalled" });
        if n == 0 {
            let replay=d.call("swarm.revise",json!({"id":id,"generation":1,
                "expected_revision":1,"reason":"repeat unchanged work","jobs":[
                {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
            ]}));
            assert_eq!(replay["unchanged"],true);
            assert_eq!(d.call("swarm.get",json!({"id":id}))["no_progress_turns"],1);
        }
    }
    assert_eq!(
        d.call("swarm.get", json!({"id":id}))["no_progress_turns"],
        2
    );
}

#[test]
fn accepted_evidence_resets_the_director_stall_counter() {
    let d=Daemon::start(&[]);
    let run=d.call("swarm.create",json!({"category":"Accepted progress","objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id=run["id"].as_str().unwrap();
    d.call("swarm.plan",json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    let attempt=d.call("swarm.attempt.register",json!({"run_id":id,"generation":1,
        "revision":1,"job_id":"j"}));
    d.call("swarm.report",json!({"run_id":id,"job_id":"j","attempt_id":attempt["id"],
        "token":attempt["token"],"message_id":"initial-progress","type":"progress",
        "revision":1,"payload":{"note":"investigating"}}));
    let first=d.call("swarm.director.claim_batch",json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":now()+6000}));
    assert_eq!(d.call("swarm.director.complete_batch",json!({"run_id":id,"generation":1,
        "turn_id":first["turn_id"],"token":first["token"],"outcome":"no_progress"}))["no_progress_turns"],1);
    d.call("swarm.artifact.put",json!({"run_id":id,"job_id":"j",
        "attempt_id":attempt["id"],"token":attempt["token"],
        "artifact_id":"proof","source_revision":1,"kind":"finding","content":"reproduced"}));
    d.call("swarm.report",json!({"run_id":id,"job_id":"j","attempt_id":attempt["id"],
        "token":attempt["token"],"message_id":"proof-result","type":"result",
        "revision":1,"payload":{"artifact_ids":["proof"]}}));
    let second=d.call("swarm.director.claim_batch",json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":now()+6000}));
    d.call("swarm.decide",json!({"run_id":id,"generation":1,"revision":1,"job_id":"j",
        "decision":"accept","evidence":["proof"]}));
    let done=d.call("swarm.director.complete_batch",json!({"run_id":id,"generation":1,
        "turn_id":second["turn_id"],"token":second["token"],"outcome":"progress"}));
    assert_eq!(done["no_progress_turns"],0);
    assert_eq!(done["status"],"planning");
}

#[test]
fn stop_wins_over_a_late_no_progress_turn_completion() {
    let d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Stop director", "objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id = run["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j","title":"Inspect","acceptance":"evidence","deps":[]}
    ]}));
    let attempt = d.call("swarm.attempt.register", json!({"run_id":id,"generation":1,
        "revision":1,"job_id":"j"}));
    for n in 0..2 {
        d.call("swarm.report", json!({"run_id":id,"job_id":"j","attempt_id":attempt["id"],
            "token":attempt["token"],"message_id":format!("stop-turn-{n}"),
            "type":"progress","revision":1,"payload":{"step":n}}));
        let turn = d.call("swarm.director.claim_batch", json!({"run_id":id,
            "generation":1,"revision":1,"now_ms":now()+6000}));
        if n == 1 {
            d.call("swarm.stop", json!({"run_id":id,"generation":1,"revision":1}));
        }
        let done = d.call("swarm.director.complete_batch", json!({"run_id":id,"generation":1,
            "turn_id":turn["turn_id"],"token":turn["token"],"outcome":"no_progress"}));
        assert_eq!(done["status"], if n == 0 { "planning" } else { "stopping" });
    }
    let state = d.call("swarm.get", json!({"id":id}));
    assert_eq!(state["status"], "stopping");
    assert_eq!(state["stop_reason"], "requested");
}

/// SWARM-33 joined: twenty workers' results (routine completions) reach the
/// director as one bounded review turn. The turn survives a daemon restart
/// (a second claim is `busy`), stale plan revisions are refused, and the
/// director reviews all twenty in that one turn. Stop, sent while the turn is
/// still open, takes effect at once: no further admission or attempt is
/// possible although the model turn has not finished. Completing the turn
/// applies the twenty notifications once; nothing is dropped or reviewed twice.
#[test]
fn twenty_results_are_one_review_turn_and_stop_does_not_wait_for_it() {
    let mut d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Twenty completions",
        "objective":"Audit","allowed_targets":["fixture"]}));
    let id = run["id"].as_str().unwrap().to_string();
    let mut jobs: Vec<serde_json::Value> = (0..20).map(|n| json!({"id":format!("j{n}"),
        "title":format!("Job {n}"),"acceptance":"evidence","deps":[]})).collect();
    jobs.push(json!({"id":"extra","title":"Queued","acceptance":"evidence","deps":[]}));
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":jobs}));
    for n in 0..20 {
        let job = format!("j{n}");
        let attempt = d.call("swarm.attempt.register", json!({"run_id":id,"generation":1,
            "revision":1,"job_id":job}));
        d.call("swarm.artifact.put", json!({"run_id":id,"job_id":job,"attempt_id":attempt["id"],
            "token":attempt["token"],"artifact_id":format!("proof-{n}"),"source_revision":1,
            "kind":"finding","content":format!("evidence {n}")}));
        d.call("swarm.report", json!({"run_id":id,"job_id":job,"attempt_id":attempt["id"],
            "token":attempt["token"],"message_id":format!("result-{n}"),"type":"result",
            "revision":1,"payload":{"artifact_ids":[format!("proof-{n}")]}}));
    }
    let stale = d.try_call("swarm.director.claim_batch", json!({"run_id":id,"generation":1,
        "revision":0,"now_ms":now()+6000})).unwrap_err();
    assert!(stale.contains("stale plan revision"), "{stale}");
    let turn = d.call("swarm.director.claim_batch", json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":now()+6000}));
    assert_eq!(turn["status"], "claimed", "{turn}");
    let messages = turn["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 20, "one turn holds the twenty completions");
    assert!(messages.iter().all(|m| m["type"] == "result"));
    d.kill9();
    d.spawn();
    assert_eq!(d.call("swarm.director.claim_batch", json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":now()+6000}))["status"], "busy", "the open turn survives a restart");
    for n in 0..20 {
        assert_eq!(d.call("swarm.decide", json!({"run_id":id,"generation":1,"revision":1,
            "job_id":format!("j{n}"),"decision":"accept","evidence":[format!("proof-{n}")]}))["status"],
            "accepted");
    }
    // Stop while the director's turn is still open: it answers without waiting for that turn to
    // close (nothing closes it here, so a Stop that waited would never answer).
    d.try_call("swarm.stop", json!({"run_id":id,"generation":1,"revision":1}))
        .unwrap_or_else(|e| panic!("Stop waited for the director's open turn: {e}"));
    assert!(d.try_call("swarm.attempt.register", json!({"run_id":id,"generation":1,
        "revision":1,"job_id":"extra"})).is_err(), "no new attempt after Stop");
    let at = now();
    let admitted = d.try_call("swarm.admit", json!({"run_id":id,"generation":1,"revision":1,
        "job_id":"extra","target_id":"fixture","request_id":"after-stop","now_ms":at,
        "snapshot":{"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
            "targets":[{"id":"fixture","account_id":"a","pool_ids":["p"],"capabilities":["audit"],
                "health":"up","auth":"ok"}],
            "pools":[{"id":"p","windows":[{"id":"w","unit":"points","remaining_milli":100000,
                "protected_milli":0,"reserved_milli":0,"confidence":"exact","expires_ms":at+60000}]}]},
        "required_capabilities":["audit"],"estimate_milli":{"points":100},"purpose":"worker"}));
    assert!(admitted.as_ref().map(|r| r["status"] != "admitted").unwrap_or(true), "{admitted:?}");
    let done = d.call("swarm.director.complete_batch", json!({"run_id":id,"generation":1,
        "turn_id":turn["turn_id"],"token":turn["token"],"outcome":"progress"}));
    assert_eq!(done["applied"], 20, "{done}");
    assert_eq!(d.call("swarm.director.complete_batch", json!({"run_id":id,"generation":1,
        "turn_id":turn["turn_id"],"token":turn["token"],"outcome":"progress"}))["duplicate"], true);
    assert_eq!(d.call("swarm.director.claim_batch", json!({"run_id":id,"generation":1,
        "revision":1,"now_ms":now()+6000}))["status"], "halted");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let (decisions, results, extra): (i64, i64, i64) = db.query_row("SELECT
        (SELECT COUNT(*) FROM swarm_decisions WHERE run_id=?1),
        (SELECT COUNT(*) FROM swarm_messages WHERE run_id=?1 AND kind='result' AND phase='applied'),
        (SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1 AND job_id='extra')",
        [&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    assert_eq!((decisions, results, extra), (20, 20, 0));
}

/// Regression (SWARM-41, S1): two director turns in a row that route a
/// discovery and resolve an overlap are progress, not a stall. Before the
/// fix, a turn counted as material only for a plan change, an acceptance or
/// a resolved conflict, so S1's first two coordination turns (D1 advisories,
/// then J4's redirect) stalled the run as `director_no_progress`. A turn that
/// records nothing still counts against the stall limit.
#[test]
fn coordination_turns_that_direct_workers_are_progress_but_empty_turns_are_not() {
    let d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Coordination progress","objective":"Audit",
        "allowed_targets":["system-codex"]}));
    let id = run["id"].as_str().unwrap().to_string();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j2","title":"Tasks","acceptance":"evidence","deps":[]},
        {"id":"j4","title":"Attachments","acceptance":"evidence","deps":[]}]}));
    let j2 = d.call("swarm.attempt.register", json!({"run_id":id,"generation":1,"revision":1,"job_id":"j2"}));
    let j4 = d.call("swarm.attempt.register", json!({"run_id":id,"generation":1,"revision":1,"job_id":"j4"}));
    let report = |attempt: &serde_json::Value, job: &str, message: &str, kind: &str| d.call("swarm.report",
        json!({"run_id":id,"job_id":job,"attempt_id":attempt["id"],"token":attempt["token"],
            "message_id":message,"type":kind,"revision":1,"payload":{"symbol":"TaskRepository.findById"}}));
    let turn = |message: &str, directive: Option<(&serde_json::Value, &str, &str)>| {
        let batch = d.call("swarm.director.claim_batch", json!({"run_id":id,"generation":1,"revision":1,
            "now_ms":now()+6000}));
        assert_eq!(batch["status"], "claimed", "{batch}");
        assert_eq!(batch["messages"][0]["message_id"], message);
        if let Some((attempt, job, kind)) = directive {
            d.call("swarm.direct", json!({"run_id":id,"generation":1,"revision":1,"job_id":job,
                "attempt_id":attempt["id"],"message_id":format!("{message}-{kind}"),"type":kind,
                "payload":{"focus":"signed URL boundary"}}));
        }
        d.call("swarm.director.complete_batch", json!({"run_id":id,"generation":1,
            "turn_id":batch["turn_id"],"token":batch["token"],"outcome":"progress"}))
    };
    report(&j2, "j2", "D1", "discovery");
    let first = turn("D1", Some((&j4, "j4", "advisory")));
    assert_eq!((first["material_progress"].as_bool(), first["no_progress_turns"].as_i64()), (Some(true), Some(0)), "{first}");
    report(&j4, "j4", "overlap", "claim");
    let second = turn("overlap", Some((&j4, "j4", "redirect")));
    assert_eq!((second["material_progress"].as_bool(), second["status"].as_str()), (Some(true), Some("planning")), "{second}");
    // Turns that record nothing still stall after two.
    report(&j2, "j2", "p1", "progress");
    assert_eq!(turn("p1", None)["no_progress_turns"], 1);
    report(&j2, "j2", "p2", "progress");
    let stalled = turn("p2", None);
    assert_eq!((stalled["status"].as_str(), stalled["no_progress_turns"].as_i64()), (Some("stalled"), Some(2)), "{stalled}");
}
