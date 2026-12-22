//! Synthetic profiles and harnesses only. No paid turns or real sign-ins.
use super::*;

fn preview_world(targets: &[&str]) -> World {
    let w = world(&[
        ("OVERSEER_SWARM_FIXTURE_API", "0"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE"),
        ("FIXTURE_MODE", "managed-models"),
    ]);
    w.d.call(
        "swarm.policy.set",
        json!({"scope":"application","allowed_targets":targets}),
    );
    w
}

fn codex_review(w: &World) -> Value {
    let mut params = start_params(w, "none");
    params["director"] = json!({
        "harness":"codex","profile_id":"system-codex",
        "model":"gpt-5.6-luna","effort":"low"
    });
    params
}

#[test]
fn automatic_director_uses_approved_codex_without_overriding_a_requested_route() {
    let w = preview_world(&["system-codex"]);
    fixture_account_booking(&w.d, "system-codex", "codex-director-account", 0.0, 1);
    let mut params = start_params(&w, "isolated");
    let back = w.d.call("swarm.start", params.clone());
    let route = &back["readback"]["director"];
    assert_eq!(route["state"], "qualified", "{route}");
    assert_eq!(route["harness"], "codex");
    assert_eq!(route["profile_id"], "system-codex");
    for director in [
        json!({"harness":"claude"}),
        json!({"profile_id":"system-claude"}),
        json!({"harness":"claude","profile_id":"system-codex"}),
    ] {
        params["director"] = director;
        let refusal = w.d.call("swarm.start", params.clone());
        assert_eq!(refusal["readback"]["director"]["state"], "blocked");
    }
    assert_eq!(w.d.call("swarm.list", json!({}))["runs"], json!([]));
}

#[test]
fn codex_only_automatic_build_can_work_in_one_slot_from_a_fresh_profile() {
    let w = preview_world(&["system-codex"]);
    w.d.call("agents.limit.set", json!({"max_active":1}));
    let (_, director, preview) = start(&w, "isolated", "single-slot-build");
    assert_eq!(preview["readback"]["director"]["harness"], "codex");
    assert_eq!(preview["readback"]["ceiling"]["workers"], 0);
    let prompt: String = db(&w.d)
        .query_row(
            "SELECT t.prompt FROM tasks t JOIN runs r ON r.task_id=t.id WHERE r.id=?1",
            [&director],
            |row| row.get(0),
        )
        .unwrap();
    assert!(prompt.contains("swarm_work_here"));
    assert!(prompt.contains("after swarm_result_here, call swarm_decide in this same turn"));
    w.d.wait_status(&director, |status| status == "completed", 30);
}

#[test]
fn a_cold_codex_review_needs_a_distinct_worker_account_before_start() {
    let w = preview_world(&["system-codex"]);
    let mut params = codex_review(&w);
    let back = w.d.call("swarm.start", params.clone());
    assert_eq!(
        back["readback"]["director"]["reason"],
        "codex_review_worker_account_unavailable"
    );
    assert!(back["readback"]["summary"]
        .as_str()
        .unwrap()
        .contains("another account"));
    params["request_id"] = json!("codex-review-account");
    params["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let denied = w.d.call("swarm.start", params);
    assert_eq!(denied["status"], "blocked");
    assert_eq!(denied["reason"], "codex_review_worker_account_unavailable");
    assert_eq!(w.d.call("swarm.list", json!({}))["runs"], json!([]));
}

#[test]
fn codex_review_requires_worker_capacity_even_if_the_limit_changes_during_confirmation() {
    let w = preview_world(&["system-codex", "system-claude"]);
    fixture_account_booking(&w.d, "system-codex", "codex-director-account", 0.0, 1);
    fixture_account_booking(&w.d, "system-claude", "worker-account", 0.0, 1);
    let mut params = codex_review(&w);
    let preview = w.d.call("swarm.start", params.clone());
    assert_eq!(preview["readback"]["director"]["state"], "qualified");

    w.d.call("agents.limit.set", json!({"max_active":1}));
    let busy = w.d.call("swarm.start", params.clone());
    assert_eq!(
        busy["readback"]["director"]["reason"],
        "codex_review_worker_slot_unavailable"
    );
    assert!(busy["readback"]["summary"]
        .as_str()
        .unwrap()
        .contains("two free agent slots"));
    params["request_id"] = json!("codex-review-capacity");
    params["confirm_readback_sha256"] = preview["readback_sha256"].clone();
    let denied = w.d.call("swarm.start", params);
    assert_eq!(denied["status"], "blocked");
    assert_eq!(denied["reason"], "codex_review_worker_slot_unavailable");
    assert_eq!(w.d.call("swarm.list", json!({}))["runs"], json!([]));
}

#[test]
fn codex_review_director_can_dispatch_but_cannot_claim_or_submit_its_own_audit() {
    let dir = tmp();
    let draws = dir.path().join("draws.json");
    let w = world_in(
        dir,
        &[
            ("OVERSEER_SWARM_FIXTURE_API", "0"),
            ("OVERSEER_SHARED_BOOKING_FIXTURE_API", "1"),
            ("OVERSEER_SWARM_FIXTURE_DRAW", draws.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "FIXTURE_MODE,FIXTURE_TURN_DELAY_MS,CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_VERSION,CLAUDE_FIXTURE_HELP,CLAUDE_FIXTURE_SWARM_WORKERS"),
            ("FIXTURE_MODE", "managed-models"),
            ("FIXTURE_TURN_DELAY_MS", "45000"),
        ],
    );
    let worker_account = w.d.call(
        "profile.create",
        json!({"name":"Reviewer","harness":"claude"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_string();
    w.d.call(
        "swarm.policy.set",
        json!({"scope":"application","allowed_targets":["system-codex",worker_account]}),
    );
    fixture_account_booking(&w.d, "system-codex", "codex-director-account", 0.0, 1);
    let booking = fixture_account_booking(&w.d, &worker_account, "worker-account", 0.0, 3_000);
    std::fs::write(draws, json!({worker_account.clone():booking}).to_string()).unwrap();
    std::fs::write(
        &w.workers,
        json!({"trace":w.trace,"gate":w.gate,"jobs":{"look":{
            "evidence":[{"id":"look-proof","kind":"finding","content":"unchanged"}]
        }}})
        .to_string(),
    )
    .unwrap();
    let mut params = codex_review(&w);
    let preview = w.d.call("swarm.start", params.clone());
    params["request_id"] = json!("codex-review-director");
    params["confirm_readback_sha256"] = preview["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    assert_eq!(started["director"]["status"], "launched", "{started}");
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    let run = started["run"]["id"].as_str().unwrap();
    let token = member_token(&w.d, director);
    let offered = w.d.call("overseer.tools", json!({"token":token}));
    let offers = |name: &str| {
        offered["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == name)
    };
    assert!(offers("swarm_dispatch"));
    let plan = director_tool(
        &w.d,
        director,
        "swarm_plan",
        json!({"jobs":[{"id":"look","title":"Inspect","acceptance":"evidence","deps":[]}]}),
    );
    assert_eq!(plan["is_error"], false, "{plan}");
    for name in ["swarm_work_here", "swarm_result_here"] {
        assert!(!offers(name), "offered {name}");
        let denied = director_tool(&w.d, director, name, json!({"job_id":"look"}));
        assert_eq!(denied["is_error"], true);
        assert!(
            denied["text"].as_str().unwrap().contains("separate worker"),
            "{denied}"
        );
    }
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1",
            run
        ),
        0
    );
    let launched = dispatch_job(
        &w.d,
        director,
        json!({"job_id":"look","brief":"Inspect without changes"}),
    );
    assert_eq!(launched["status"], "launched", "{launched}");
    let worker = launched["worker_run_id"].as_str().unwrap();
    let saved: String = db(&w.d)
        .query_row("SELECT launch FROM runs WHERE id=?1", [worker], |row| {
            row.get(0)
        })
        .unwrap();
    let saved: Value = serde_json::from_str(&saved).unwrap();
    let saved = saved.get("generic").unwrap_or(&saved);
    assert_eq!(saved["audit_read_only"], true);
    assert_eq!(saved["opts"]["mode"], "plan");
    assert_eq!(w.d.run(worker)["profile_id"], worker_account);
    w.d.call("swarm.stop", json!({"run_id":run}));
    end_run(&w.d, worker);
    end_run(&w.d, director);
}
