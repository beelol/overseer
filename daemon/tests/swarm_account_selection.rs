//! AC-289 Swarm authority fixtures. Accounts and provider identity are synthetic.

mod common;
use common::*;
use serde_json::{json, Value};
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

fn create(d: &Daemon, category: &str, targets: Value) -> Value {
    d.call("swarm.create", json!({"category":category,"objective":"Synthetic pool isolation",
        "allowed_targets":targets,"request_id":category}))
}

fn change(d: &Daemon, id: &str, targets: Value, revision: i64) -> Result<Value, String> {
    d.try_call("swarm.targets.set", json!({"run_id":id,"allowed_targets":targets,
        "owner_confirmed":true,"expected_control_revision":revision,
        "request_id":format!("change-{revision}")}))
}

fn db(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

#[test]
fn swarm_create_cannot_inherit_a_default_pool() {
    let d = Daemon::start(&[]);
    d.call("swarm.policy.set", json!({"scope":"application","allowed_targets":["personal"]}));
    let result = d.try_call("swarm.create",
        json!({"category":"Missing selection","objective":"Synthetic"}));
    assert!(result.is_err(), "omission must never confirm suggested defaults: {result:?}");
    let count: i64 = db(&d).query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row.get(0)).unwrap();
    assert_eq!(count, 0);
}

#[test]
fn swarm_empty_start_is_a_durable_wait_without_booking_or_director() {
    let mut d = Daemon::start(&[]);
    let files = tmp();
    let repo = repo(files.path());
    let request = json!({"category":"Empty reviewed selection","objective":"Synthetic",
        "repositories":[repo],"allowed_targets":[]});
    let back = d.call("swarm.start", request.clone());
    assert_eq!(back["readback"]["waiting_reason"], "no_accounts_selected", "{back}");
    let mut confirmed = request;
    confirmed["request_id"] = json!("empty-start");
    confirmed["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let result = d.call("swarm.start", confirmed.clone());
    assert_eq!(result["status"], "waiting", "{result}");
    let id = result["run"]["id"].as_str().unwrap().to_string();
    assert_eq!(result["run"]["allowed_targets"], json!([]));
    assert_eq!(db(&d).query_row("SELECT COUNT(*) FROM shared_booking_intents", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    assert_eq!(db(&d).query_row("SELECT COUNT(*) FROM swarm_director_owners", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(db(&d).query_row("SELECT COUNT(*) FROM runs", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    d.kill9();
    d.spawn();
    let list = d.call("swarm.list", json!({}));
    assert_eq!(list["runs"][0]["waiting_reason"], "no_accounts_selected");
    assert_eq!(list["runs"][0]["account_selection"]["reviewed_targets"], json!([]));
    let replay = d.call("swarm.start", confirmed);
    assert_eq!(replay["run"]["id"], id);
    assert_eq!(replay["status"], "waiting");
}

#[test]
fn swarm_targets_cannot_broaden_the_reviewed_upper_bound() {
    let d = Daemon::start(&[]);
    let run = create(&d, "Only Personal", json!(["personal"]));
    let id = run["id"].as_str().unwrap();
    assert!(change(&d, id, json!(["personal", "work"]), 0).is_err());
    assert_eq!(d.call("swarm.get", json!({"id":id}))["allowed_targets"], json!(["personal"]));
    assert_eq!(change(&d, id, json!([]), 0).unwrap()["allowed_targets"], json!([]));
    assert_eq!(change(&d, id, json!(["personal"]), 1).unwrap()["allowed_targets"], json!(["personal"]));
}

#[test]
fn swarm_pools_stay_independent_across_defaults_and_restart() {
    let mut d = Daemon::start(&[]);
    let personal = create(&d, "Personal pool", json!(["personal"]));
    let work = create(&d, "Work pool", json!(["work"]));
    d.call("swarm.policy.set", json!({"scope":"application","allowed_targets":["personal","work","new"]}));
    d.kill9();
    d.spawn();
    for (run, expected, excluded) in [
        (personal, json!(["personal"]), "work"),
        (work, json!(["work"]), "personal")]
    {
        let id = run["id"].as_str().unwrap();
        assert_eq!(d.call("swarm.get", json!({"id":id}))["allowed_targets"], expected);
        assert!(change(&d, id, json!([excluded]), 0).is_err());
    }
}

#[test]
fn swarm_readback_is_identity_bound_before_confirmation() {
    let d = Daemon::start(&[]);
    let files = tmp();
    let repo = repo(files.path());
    let profile = d.call("profile.create", json!({"name":"Personal","harness":"codex"}));
    let id = profile["id"].as_str().unwrap();
    fixture_account_booking(&d, id, "synthetic-personal", 0.0, 1);
    let request = json!({"category":"Identity race","objective":"Synthetic",
        "repositories":[repo],"allowed_targets":[id]});
    let back = d.call("swarm.start", request.clone());
    db(&d).execute("UPDATE auto_account_identity SET generation=generation+1,
        fingerprint='synthetic-replacement' WHERE profile_id=?1", [id]).unwrap();
    let mut confirm = request;
    confirm["request_id"] = json!("identity-race");
    confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let result = d.call("swarm.start", confirm);
    assert_eq!(result["status"], "readback_changed", "{result}");
    assert_eq!(db(&d).query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
}

#[test]
fn swarm_unknown_identity_wait_does_not_adopt_a_later_identity() {
    let d = Daemon::start(&[]);
    let profile = d.call("profile.create", json!({"name":"Personal","harness":"codex"}));
    let id = profile["id"].as_str().unwrap();
    let run = create(&d, "Unknown identity", json!([id]));
    let swarm = run["id"].as_str().unwrap();
    assert_eq!(run["account_selection"]["waiting_reason"], "no_eligible_account");
    fixture_account_booking(&d, id, "synthetic-later-identity", 0.0, 1);
    assert_eq!(d.call("swarm.get", json!({"id":swarm}))["account_selection"]["waiting_reason"],
        "no_eligible_account");
    assert!(change(&d, swarm, json!(["system-codex"]), 0).is_err());
}

#[test]
fn disabling_an_account_after_admission_stops_the_native_worker_before_launch() {
    let d = Daemon::start(&[("OVERSEER_SHARED_BOOKING_FIXTURE_API", "1")]);
    let files = tmp();
    let checkout = repo(files.path());
    let profile = d.call("profile.create", json!({"name":"Selected Claude","harness":"claude"}));
    let profile = profile["id"].as_str().unwrap();
    let booking = fixture_account_booking(&d, profile, "selected-account", 0.0, 1_000);
    let created = create(&d, "Disable after admission", json!([profile]));
    let run = created["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":run,"generation":1,"revision":0,"jobs":[
        {"id":"worker","title":"Inspect","acceptance":"Evidence","deps":[]}
    ]}));
    let at = now();
    let snapshot = json!({"version":1,"observed_ms":at-1_000,"expires_ms":at+60_000,
        "targets":[{"id":profile,"harness":"claude","profile_id":profile,
            "model":"haiku","account_id":"selected-account","pool_ids":["pool"],
            "capabilities":["code"],"health":"up","auth":"ok"}],
        "pools":[{"id":"pool","windows":[{"id":"week","unit":"points",
            "remaining_milli":100_000,"protected_milli":0,"reserved_milli":0,
            "confidence":"exact","expires_ms":at+60_000}]}]});
    let admitted = d.call("swarm.admit", json!({"shared_booking":booking,
        "run_id":run,"generation":1,"revision":1,"job_id":"worker",
        "target_id":profile,"request_id":"selected-worker","snapshot":snapshot,
        "now_ms":at,"required_capabilities":["code"],
        "estimate_milli":{"points":1_000},"purpose":"worker"}));
    assert_eq!(admitted["status"], "admitted", "{admitted}");
    assert_eq!(change(&d, run, json!([]), 0).unwrap()["allowed_targets"], json!([]));
    let before: i64 = db(&d).query_row("SELECT COUNT(*) FROM runs", [], |row| row.get(0)).unwrap();
    let launch = d.try_call("swarm.worker.launch", json!({"run_id":run,"job_id":"worker",
        "attempt_id":admitted["attempt_id"],"token":admitted["token"],"repo":checkout,
        "harness":"claude","args":[],"prompt":"Inspect","title":"Selected worker"}));
    assert!(launch.unwrap_err().contains("disabled for future launches"));
    assert_eq!(db(&d).query_row("SELECT COUNT(*) FROM runs", [], |row| row.get::<_, i64>(0)).unwrap(), before);
}
