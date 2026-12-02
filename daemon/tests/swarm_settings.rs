mod common;

use common::*;
use serde_json::json;

#[test]
fn app_agent_limit_is_not_a_swarm_policy_override() {
    let d = Daemon::start(&[]);
    d.call("agents.limit.set",json!({"max_active":3}));
    assert!(d.try_call("swarm.create",json!({"category":"No duplicate ceiling",
        "objective":"Audit","allowed_targets":[],"policy":{"max_executing":2}}))
        .unwrap_err().contains("unknown swarm policy setting max_executing"));
    assert_eq!(d.call("agents.limit.get",json!({}))["max_active"],3);
}

#[test]
fn a_saved_policy_setting_this_build_does_not_know_is_ignored_without_losing_the_rest() {
    let d = Daemon::start(&[]);
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute("INSERT INTO swarm_policy_settings(scope,scope_key,policy,allowed_targets,updated_ms)
        VALUES('application','*',?1,'[\"system-codex\"]',1)",
        [r#"{"max_executing":2,"retired_setting":true,"max_workers":4}"#]).unwrap();
    let run = d.call("swarm.create",json!({"category":"Saved policy","objective":"Audit",
        "allowed_targets":["system-codex"]}));
    assert_eq!(run["policy"]["effective"]["max_workers"],4);
    assert!(run["policy"]["effective"].get("max_executing").is_none());
    assert!(run["policy"]["effective"].get("retired_setting").is_none());
    assert_eq!(run["allowed_targets"],json!(["system-codex"]));
}

#[test]
fn policy_precedence_and_approved_targets_are_snapshotted_per_run() {
    let d = Daemon::start(&[]);
    d.call("swarm.policy.set",json!({"scope":"application","policy":{"max_workers":6,"deadline_ms":900000},"allowed_targets":["system-codex"]}));
    d.call("swarm.policy.set",json!({"scope":"category","category":"Backend","policy":{"max_workers":4},"allowed_targets":["system-claude"]}));
    let first = d.call(
        "swarm.create",
        json!({"category":"Backend","objective":"Audit routes",
            "allowed_targets":["system-claude"],"policy":{"max_workers":3}}),
    );
    let id = first["id"].as_str().unwrap();
    assert_eq!(first["policy"]["effective"]["max_workers"], 3);
    assert_eq!(first["policy"]["sources"]["max_workers"], "run");
    assert_eq!(first["policy"]["effective"]["deadline_ms"], 900000);
    assert_eq!(first["policy"]["sources"]["deadline_ms"], "application");
    assert!(first["policy"]["effective"].get("max_executing").is_none());
    assert_eq!(d.call("agents.limit.get",json!({}))["max_active"],9);
    assert_eq!(first["allowed_targets"], json!(["system-claude"]));
    assert_eq!(first["needs_account_selection"], false);
    d.call("swarm.policy.set",json!({"scope":"category","category":"Backend","policy":{"max_workers":2},"allowed_targets":["system-opencode"]}));
    let unchanged = d.call("swarm.get", json!({"id":id}));
    assert_eq!(unchanged["policy"]["effective"]["max_workers"], 3);
    assert_eq!(unchanged["allowed_targets"], json!(["system-claude"]));
    let other = d.call(
        "swarm.create",
        json!({"category":"QA","objective":"Audit checks","allowed_targets":["system-codex"]}),
    );
    assert_eq!(other["policy"]["effective"]["max_workers"], 6);
    assert_eq!(other["allowed_targets"], json!(["system-codex"]));
}

#[test]
fn empty_approval_requires_one_selection_and_invalid_overrides_fail() {
    let d = Daemon::start(&[]);
    let run = d.call(
        "swarm.create",
        json!({"category":"Research","objective":"Compare systems","allowed_targets":[]}),
    );
    assert_eq!(run["allowed_targets"], json!([]));
    assert_eq!(run["needs_account_selection"], true);
    assert_eq!(run["policy"]["effective"]["max_workers"], 8);
    assert!(d
        .try_call(
            "swarm.policy.set",
            json!({"scope":"application","policy":{"max_workers":0}})
        )
        .is_err());
    assert!(d.try_call("swarm.policy.set",json!({"scope":"application",
        "policy":{"run_allocation_percent":101}})).is_err());
    assert!(d
        .try_call(
            "swarm.create",
            json!({"category":"Bad","objective":"No","allowed_targets":[],
                "policy":{"unknown_switch":true}})
        )
        .is_err());
}

#[test]
fn category_limit_does_not_replace_the_explicit_account_selection() {
    let d = Daemon::start(&[]);
    d.call(
        "swarm.policy.set",
        json!({"scope":"application","allowed_targets":["system-codex"],"policy":{}}),
    );
    d.call(
        "swarm.policy.set",
        json!({"scope":"category","category":"QA","policy":{"max_workers":2}}),
    );
    let run = d.call(
        "swarm.create",
        json!({"category":"QA","objective":"Review","allowed_targets":["system-codex"]}),
    );
    assert_eq!(run["allowed_targets"], json!(["system-codex"]));
    assert_eq!(run["policy"]["allowed_targets_source"], "run");
}

#[test]
fn active_run_backlog_cap_can_be_raised_without_changing_worker_ceiling() {
    let mut d = Daemon::start(&[]);
    let run = d.call("swarm.create", json!({"category":"Backlog adjustment",
        "objective":"Audit three independent paths","allowed_targets":["fixture-local"],
        "policy":{"backlog_max":2,"max_workers":3}}));
    let id = run["id"].as_str().unwrap();
    let jobs = json!([
        {"id":"j1","title":"Path one","acceptance":"Evidence one","deps":[]},
        {"id":"j2","title":"Path two","acceptance":"Evidence two","deps":[]},
        {"id":"j3","title":"Path three","acceptance":"Evidence three","deps":[]}
    ]);
    assert!(d.try_call("swarm.plan", json!({"id":id,"generation":1,
        "revision":0,"jobs":jobs})).unwrap_err().contains("backlog"));
    let change = json!({"run_id":id,"request_id":"raise-backlog",
        "expected_limit_revision":0,"backlog_max":3});
    let raised = d.call("swarm.limit.set", change.clone());
    assert_eq!(raised["backlog_max"], 3);
    assert_eq!(raised["max_workers"], 3);
    assert_eq!(raised["limit_revision"], 1);
    let planned = d.call("swarm.plan", json!({"id":id,"generation":1,
        "revision":0,"jobs":jobs}));
    assert_eq!(planned["revision"], 1);
    assert!(d.try_call("swarm.limit.set", json!({"run_id":id,
        "request_id":"lower-too-far","expected_limit_revision":1,
        "backlog_max":2})).unwrap_err().contains("existing nonterminal"));
    d.kill9();
    d.spawn();
    assert_eq!(d.call("swarm.limit.set", change)["duplicate"], true);
    let current = d.call("swarm.get", json!({"id":id}));
    assert_eq!(current["limit_revision"], 1);
    assert_eq!(current["policy"]["effective"]["backlog_max"], 3);
    assert_eq!(current["policy"]["effective"]["max_workers"], 3);
    assert_eq!(current["policy"]["sources"]["backlog_max"], "run_update");
    assert!(d.try_call("swarm.limit.set", json!({"run_id":id,
        "request_id":"raise-backlog","expected_limit_revision":0,
        "backlog_max":4})).unwrap_err().contains("reused"));
    assert!(d.try_call("swarm.limit.set", json!({"run_id":id,
        "request_id":"stale-backlog","expected_limit_revision":0,
        "backlog_max":4})).unwrap_err().contains("stale limit revision"));
}

#[test]
fn swarm_list_skips_a_run_it_cannot_read_and_says_how_many() {
    let d = Daemon::start(&[]);
    d.call("swarm.create",json!({"category":"Readable","objective":"Audit","allowed_targets":["system-codex"]}));
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    // A run this build cannot read, as an older Overseer could leave one: a value of the wrong type.
    db.execute("INSERT INTO swarm_runs(id,category,category_key,objective,status,generation,revision,
        allowed_targets,policy,created_ms,updated_ms) VALUES('sw-old','Old','old','Old run','stopped','one',1,'[]','{}',1,1)", []).unwrap();
    let listed = d.call("swarm.list",json!({}));
    let ids: Vec<&str> = listed["runs"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert!(!ids.contains(&"sw-old"), "{listed}");
    assert_eq!(ids.len(), 1, "{listed}");
    assert_eq!(listed["skipped"], 1, "{listed}");
}


#[test]
fn a_run_without_an_account_selection_reads_as_nothing_selected_and_still_stops() {
    let d = Daemon::start(&[]);
    let current = d.call("swarm.create",json!({"category":"Current","objective":"Audit","allowed_targets":["system-codex"]}));
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    // Only builds before started a Swarm run without its reviewed account selection.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    db.execute("INSERT INTO swarm_runs(id,category,category_key,objective,status,generation,revision,
        allowed_targets,policy,created_ms,updated_ms) VALUES('sw-unselected','Unselected','unselected','Old run','paused',1,1,'[]','{}',?1,?1)",
        [now]).unwrap();
    let nothing = json!({"reviewed_targets":[],"eligible_profiles":[],"waiting_reason":"no_accounts_selected"});
    let listed = d.call("swarm.list",json!({}));
    assert_eq!(listed["skipped"], 0, "{listed}");
    let runs = listed["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 2, "{listed}");
    let unselected = runs.iter().find(|r| r["id"] == "sw-unselected").unwrap();
    assert_eq!(unselected["account_selection"], nothing);
    let kept = runs.iter().find(|r| r["id"] == current["id"]).unwrap();
    assert_eq!(kept["account_selection"], current["account_selection"], "a current run reads as before");
    assert_eq!(d.call("swarm.get",json!({"id":"sw-unselected"}))["account_selection"], nothing);
    d.call("swarm.stop",json!({"run_id":"sw-unselected"}));
    let status = d.call("swarm.get",json!({"id":"sw-unselected"}))["status"].clone();
    assert!(status == "stopped" || status == "stopping", "{status}");
}
