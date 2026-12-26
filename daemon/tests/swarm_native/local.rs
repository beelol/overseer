//! Supervised OpenCode fixture processes, with a loopback Ollama fixture.
//! The test drives their private Swarm tools. No model runs here.

use super::{integration_tests::ok, *};

const PROFILE: &str = "local-ollama";
const MODEL: &str = "ollama/qwen3-coder:30b-64k";

fn local_world(power: &str) -> (World, ollama::Ollama) {
    let ollama = ollama::Ollama::start();
    ollama.install(ollama::qwen3_coder_30b_64k());
    let dir = tmp();
    let gate = dir.path().join("opencode-gate");
    let mode = dir.path().join("opencode-mode");
    let memory = dir.path().join("memory.json");
    let state = json!({"total":128*ollama::GIB, "available":100*ollama::GIB, "pressure":"normal"});
    std::fs::write(&memory, state.to_string()).unwrap();
    let w = world_in(
        dir,
        &[
            ("OVERSEER_SWARM_FIXTURE_API", "0"),
            ("OVERSEER_TEST_AUTO_DISABLED", "1"),
            ("OVERSEER_OLLAMA_URL", &ollama.url()),
            ("OVERSEER_OLLAMA_CANDIDATES", "/nonexistent/ollama"),
            ("OVERSEER_TEST_POWER_SOURCE", power),
            ("OVERSEER_TEST_MEMORY", memory.to_str().unwrap()),
            ("OPENCODE_FIXTURE_RUN_GATE", gate.to_str().unwrap()),
            ("OPENCODE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "OPENCODE_FIXTURE_RUN_GATE,OPENCODE_FIXTURE_MODE_FILE",
            ),
        ],
    );
    (w, ollama)
}

fn request(w: &World) -> Value {
    json!({
        "category":"Pipeline", "objective":"Check the sample dataset",
        "repositories":[w.checkout], "source_change_permission":"isolated",
        "allowed_targets":[PROFILE],
        "director":{"harness":"opencode","profile_id":PROFILE,"model":MODEL}
    })
}

#[test]
fn stop_after_a_failed_check_and_clean_exit_without_a_final_turn() {
    let (mut w, _ollama) = local_world("battery");
    let mut params = request(&w);
    let back = w.d.call("swarm.start", params.clone());
    params["request_id"] = json!("unknown-outcome");
    params["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    let run = started["run"]["id"].as_str().unwrap();
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    w.d.wait_status(director, |status| status == "running", 15);
    let conn = db(&w.d);
    // A failed verification stays failed. A process exit is not a passing check.
    conn.execute(
        "INSERT INTO swarm_verifications(run_id,request_id,generation,revision,commit_sha,
         verifier_sha256,status,exit_code,created_ms,finished_ms)
         VALUES(?1,'failed-check',1,0,'fixture','fixture','failed',1,1,2)",
        [run],
    )
    .unwrap();
    std::fs::write(w.dir.path().join("opencode-gate"), "no-turn").unwrap();
    let done = w.d.wait_done(director, 15);
    assert_eq!(done["status"], "unknown");
    let dir: String = conn
        .query_row("SELECT run_dir FROM runs WHERE id=?1", [director], |r| {
            r.get(0)
        })
        .unwrap();
    let receipt = std::path::Path::new(&dir).join("exit.json");
    let original = std::fs::read(&receipt).unwrap();
    // An unknown turn with no valid process receipt is still unsafe to release.
    std::fs::write(&receipt, "{}").unwrap();
    assert_eq!(
        w.d.call("swarm.stop", json!({"run_id":run}))["status"],
        "stopping"
    );
    let stopping = w.d.call("swarm.get", json!({"id":run}));
    assert_eq!(stopping["unconfirmed_exit_count"], 1);
    w.d.shutdown();
    std::fs::write(&receipt, original).unwrap();
    w.d.spawn();
    let deadline = Instant::now() + Duration::from_secs(10);
    while w.d.call("swarm.get", json!({"id":run}))["status"] != "stopped" {
        assert!(
            Instant::now() < deadline,
            "clean exit did not finish Stop after restart"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(w.d.run(director)["status"], "unknown");
    let check: String = conn
        .query_row(
            "SELECT status FROM swarm_verifications WHERE run_id=?1",
            [run],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(check, "failed");
    // A fresh run can actually take the same category and then stop.
    let mut next = request(&w);
    let back = w.d.call("swarm.start", next.clone());
    next["request_id"] = json!("next-run");
    next["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = w.d.call("swarm.start", next);
    let next = started["run"]["id"].as_str().unwrap();
    assert_ne!(next, run);
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    assert_eq!(w.d.wait_done(director, 15)["status"], "unknown");
    assert_eq!(
        w.d.call("swarm.stop", json!({"run_id":next}))["status"],
        "stopped"
    );
}

#[test]
fn local_swarm_needs_room_for_both_members_before_start() {
    let (w, ollama) = local_world("battery");
    w.d.call("agents.limit.set", json!({"max_active":1}));
    let mut params = request(&w);
    let blocked = w.d.call("swarm.start", params.clone());
    assert_eq!(blocked["readback"]["ceiling"]["workers"], 0);
    assert_eq!(
        blocked["readback"]["director"]["reason"],
        "local_worker_slot_unavailable"
    );
    params["request_id"] = json!("one-slot");
    params["confirm_readback_sha256"] = blocked["readback_sha256"].clone();
    assert_eq!(w.d.call("swarm.start", params)["status"], "blocked");
    assert_eq!(active(&w.d), 0);
    assert!(!ollama
        .state
        .lock()
        .unwrap()
        .requests
        .iter()
        .any(|(_, path, _)| path == "/api/generate"));

    // Two free slots qualify. Another request previewed at the same time
    // cannot start once the first director has taken one of those slots.
    w.d.call("agents.limit.set", json!({"max_active":2}));
    let mut first = request(&w);
    let mut other = request(&w);
    other["category"] = json!("Other");
    for p in [&mut first, &mut other] {
        let back = w.d.call("swarm.start", p.clone());
        assert_eq!(back["readback"]["ceiling"]["workers"], 1);
        p["request_id"] = p["category"].clone();
        p["confirm_readback_sha256"] = back["readback_sha256"].clone();
    }
    let started = w.d.call("swarm.start", first.clone());
    assert_eq!(started["status"], "started");
    let lead = started["director"]["overseer_run_id"].as_str().unwrap();
    w.d.wait_status(lead, |s| s == "running", 15);
    assert_eq!(active(&w.d), 1);
    assert_eq!(w.d.call("swarm.start", first)["duplicate"], true);
    let refused = w.d.call("swarm.start", other);
    assert_eq!(refused["status"], "blocked");
    assert_eq!(refused["reason"], "local_worker_slot_unavailable");
    assert_eq!(refused["readback"]["ceiling"]["workers"], 0);
    let preview = w.d.call("swarm.start", request(&w));
    assert_eq!(preview["readback"]["ceiling"]["workers"], 0);
    assert_eq!(preview["readback"]["director"]["state"], "blocked");
    assert_eq!(
        db(&w.d)
            .query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    w.d.call("swarm.stop", json!({"run_id":started["run"]["id"]}));
    w.d.wait_done(lead, 15);
}

#[test]
fn local_director_and_one_worker_share_the_guarded_model_and_have_separate_tools() {
    let (w, ollama) = local_world("battery");
    w.d.call("agents.limit.set", json!({"max_active":4}));
    let mut params = request(&w);
    params["policy"] = json!({"max_workers":1});
    let back = w.d.call("swarm.start", params.clone());
    let view = &back["readback"];
    assert_eq!(view["director"]["state"], "qualified", "{view}");
    assert_eq!(view["ceiling"]["workers"], 1);
    assert_eq!(view["worker_route"]["model"], MODEL);
    assert_eq!(view["account_pool"]["accounts"][0]["quota"], "local");
    assert!(!ollama
        .state
        .lock()
        .unwrap()
        .requests
        .iter()
        .any(|(_, path, _)| path == "/api/generate"));
    params["request_id"] = json!("local-swarm");
    params["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    assert_eq!(started["director"]["status"], "launched", "{started}");
    let run = started["run"]["id"].as_str().unwrap();
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    w.d.wait_status(director, |status| status == "running", 15);
    let token = member_token(&w.d, director);
    let offered = w.d.call("overseer.tools", json!({"token":token}));
    for name in ["swarm_plan", "swarm_revise"] {
        let tool = offered["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == name)
            .unwrap();
        let properties = &tool["inputSchema"]["properties"];
        assert!(properties.get("estimate").is_none());
        assert_eq!(
            properties["jobs"]["items"]["required"],
            json!(["id", "title", "acceptance", "deps"])
        );
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        let claims = &properties["jobs"]["items"]["properties"]["resource_claims"];
        assert_eq!(claims["type"], "array");
        assert_eq!(claims["items"]["required"], json!(["resource", "mode"]));
        assert!(claims["items"]["properties"]["mode"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("write")));
    }
    let verify = offered["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "swarm_verify")
        .unwrap();
    assert!(verify["description"]
        .as_str()
        .unwrap()
        .contains("No downloads"));
    let timeout = &verify["inputSchema"]["properties"]["timeout_ms"];
    assert_eq!(timeout["default"], 120_000);
    assert_eq!(timeout["minimum"], 1_000);
    assert!(timeout["description"].as_str().unwrap().contains("Omit"));
    let change = json!({"run_id":run,"request_id":"switch","expected_control_revision":0,
        "owner_confirmed":true,"allowed_targets":["system-claude"]});
    assert!(w.d.try_call("swarm.targets.set", change).is_err());
    ok(
        &w,
        &token,
        "swarm_plan",
        json!({"jobs":[
            {"id":"a","title":"Inspect","acceptance":"source evidence","deps":[]},
            {"id":"b","title":"Verify","acceptance":"test evidence","deps":[]}
        ]}),
    );
    let refused = dispatch_job(
        &w.d,
        director,
        json!({
            "job_id":"a","brief":"Inspect","requirements":{"min_tier":"frontier"}
        }),
    );
    assert_eq!(refused["reason"], "no_eligible_route", "{refused}");
    assert!(refused.get("next").is_none(), "No worker to wait for");
    let launched = dispatch_job(&w.d, director, json!({"job_id":"a","brief":"Inspect"}));
    assert_eq!(launched["status"], "launched", "{launched}");
    assert!(
        launched["next"]
            .as_str()
            .is_some_and(|n| n.contains("swarm_inbox")),
        "The director must stay in the turn to collect the worker result"
    );
    assert!(launched["shared_booking"].is_null());
    assert_eq!(
        admitted_routes(&w.d, run, "a"),
        vec![(PROFILE.into(), MODEL.into(), "default".into())]
    );
    let worker = launched["worker_run_id"].as_str().unwrap();
    w.d.wait_status(worker, |status| status == "running", 15);
    let turns = w.d.call("run.turns", json!({"run_id":worker}));
    let assignment = turns[0]["prompt"].as_str().unwrap();
    assert!(
        !assignment.contains(w.checkout.to_str().unwrap()),
        "The worker must not be directed back to the original checkout"
    );
    assert!(
        assignment.contains("filePath") && assignment.contains("omit the path"),
        "Give relative file and search instructions for the actual worker folder"
    );
    assert!(assignment.contains("source evidence"));
    assert!(assignment.contains(view["repositories"][0]["source_commit"].as_str().unwrap()));
    let worker_token = member_token(&w.d, worker);
    assert_ne!(token, worker_token);
    assert_eq!(active(&w.d), 2);
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_reservations WHERE run_id=?1",
            run
        ),
        0
    );
    for id in [director, worker] {
        let launch = launch_file(&w.d, id);
        let inline: Value =
            serde_json::from_str(launch["env"]["OPENCODE_CONFIG_CONTENT"].as_str().unwrap())
                .unwrap();
        assert_eq!(inline["tools"]["task"], false);
        assert_eq!(inline["tools"]["webfetch"], false);
        assert_eq!(
            inline["tools"]["bash"], false,
            "Local Swarm commands go through the integration verifier"
        );
        if id == director {
            assert!(
                inline["mcp"]["overseer"]["timeout"].as_u64().unwrap() > 130_000,
                "the local director must wait through delayed results and batch collection"
            );
            for tool in ["read", "grep", "glob", "list"] {
                assert_eq!(inline["tools"][tool], false,
                    "The director can't inspect the worker's edits from its own directory with {tool}");
            }
            assert_eq!(
                inline["tools"]["edit"], false,
                "the director delegates changes"
            );
        } else {
            assert_ne!(
                inline["tools"]["read"], false,
                "worker can inspect its files"
            );
            assert_ne!(
                inline["tools"]["edit"], false,
                "worker can edit its private copy"
            );
        }
        assert!(inline["mcp"]["overseer"]["command"].is_array());
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM events WHERE kind='local_model' AND run_id=?1",
                id
            ),
            1
        );
    }
    let busy = dispatch_job(&w.d, director, json!({"job_id":"b","brief":"Verify"}));
    assert_eq!(busy["reason"], "worker_limit", "{busy}");
    let more =
        json!({"run_id":run,"request_id":"more","expected_limit_revision":0,"max_workers":2});
    assert_eq!(w.d.call("swarm.limit.set", more)["max_workers"], 2);
    let unproven = dispatch_job(&w.d, director, json!({"job_id":"b","brief":"Verify"}));
    assert_eq!(unproven["reason"], "benefit_unproven", "{unproven}");
    assert_eq!(active(&w.d), 2);
    let exposed = w.d.call("overseer.tools", json!({"token":worker_token}));
    assert!(exposed["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "swarm_finding"));
    assert!(!offered["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "swarm_finding"));
    // The first local inbox request can precede the worker's result by a
    // fraction of a second. It must release the store and wait through batching.
    std::thread::scope(|scope| {
        let pending = scope.spawn(|| ok(&w, &token, "swarm_inbox", json!({})));
        std::thread::sleep(Duration::from_millis(300));
        let result = ok(
            &w,
            &worker_token,
            "swarm_finding",
            json!({"content":"a.txt contains a"}),
        );
        assert_eq!(result["status"], "submitted", "{result}");
        let inbox = pending.join().unwrap();
        assert_eq!(inbox["status"], "claimed", "{inbox}");
        assert!(
            inbox["messages"].as_array().unwrap().iter().any(|msg| {
                msg["job_id"] == "a" && msg["payload"]["artifact_ids"] == result["artifact_ids"]
            }),
            "{inbox}"
        );
    });
    assert_eq!(
        ollama
            .state
            .lock()
            .unwrap()
            .requests
            .iter()
            .filter(|(_, path, _)| path == "/api/generate")
            .count(),
        1
    );
    w.d.call("swarm.stop", json!({"run_id":run}));
    w.d.wait_done(worker, 15);
    w.d.wait_done(director, 15);
}

fn release_local_worker(w: &World, worker: &str, workspace: &Path) {
    let worker_gate = w
        .dir
        .path()
        .join("opencode-gate")
        .with_extension(workspace.file_name().unwrap());
    std::fs::write(worker_gate, "open").unwrap();
    w.d.wait_done(worker, 15);
}

#[test]
fn automatic_local_workers_follow_power_thermal_and_agent_limits_without_loading() {
    for (power, expected) in [("ac", 2), ("battery", 1), ("hot", 1), ("unknown", 1)] {
        let (w, ollama) = local_world(power);
        for (slots, workers) in [(4, expected), (2, 1)] {
            w.d.call("agents.limit.set", json!({"max_active":slots}));
            let preview = w.d.call("swarm.start", request(&w));
            let view = &preview["readback"];
            assert_eq!(view["director"]["state"], "qualified", "{power}: {view}");
            assert_eq!(view["ceiling"]["automatic"], true);
            assert_eq!(view["ceiling"]["workers"], workers, "{power}: {view}");
        }
        assert!(ollama.asked("/api/generate").is_empty());
        assert_eq!(active(&w.d), 0);
    }
}

#[test]
fn qwen4_missing_layout_uses_only_known_weights_and_never_loads_in_preview() {
    let (w, ollama) = local_world("ac");
    w.d.call(
        "settings.set",
        json!({"values":{"contextTarget":16384,"contextFloor":16384}}),
    );
    for (tag, digest, size) in [
        (
            "qwen4:35b-a3b-q4_K_M",
            "2590105c1e3ff8b0af8a47323af2ad954b1d4d547ff93b56ec765f9967d397cd",
            36_981_025_185u64,
        ),
        (
            "qwen4:35b-a3b-dflash2-nvfp4",
            "43527c09f44fa6a1a93595f6f666bdd36de03411cb3eee8848dfc8c6f6087b56",
            36_682_127_319u64,
        ),
        ("qwen4:unknown", "different", 36_981_025_185u64),
    ] {
        let (mut entry, mut show) = ollama::model(
            tag,
            "",
            size,
            "qwen4_moe",
            40,
            Value::Null,
            256,
            35_000_000_000,
            1_048_576,
            None,
            &["completion", "tools"],
        );
        entry["digest"] = json!(digest);
        show["model_info"]
            .as_object_mut()
            .unwrap()
            .remove("qwen4_moe.attention.head_count_kv");
        ollama.install((entry, show));
    }
    let inventory = w.d.call("local.models", json!({}));
    let entries = inventory["models"].as_array().unwrap();
    for tag in [
        "qwen4:35b-a3b-q4_K_M",
        "qwen4:35b-a3b-dflash2-nvfp4",
        "qwen4:unknown",
    ] {
        let m = entries.iter().find(|m| m["tag"] == tag).unwrap();
        if tag == "qwen4:unknown" {
            assert_ne!(m["fit"]["status"], "fits");
        } else {
            assert_eq!(m["fit"]["context"], 16384);
            assert_eq!(
                m["fit"]["context_bytes"],
                ollama::GIB + 16384 * 40 * 2 * 512 * 2
            );
            assert!(m["fit"]["bytes"].as_u64().unwrap() > 36_000_000_000);
        }
    }
    assert!(ollama.asked("/api/generate").is_empty());
}

#[test]
fn the_named_context_wins_over_a_smaller_default_for_local_workers() {
    let (w, ollama) = local_world("ac");
    w.d.call("settings.set", json!({"values":{"contextTarget":16384}}));
    let inventory = w.d.call("local.models", json!({}));
    let model = inventory["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["tag"] == MODEL.strip_prefix("ollama/").unwrap())
        .unwrap();
    assert_eq!(model["fit"]["context"], 65536);
    let preview = w.d.call("swarm.start", request(&w));
    assert_eq!(
        preview["readback"]["ceiling"]["context_bytes"],
        7 * ollama::GIB
    );
    assert!(ollama.asked("/api/generate").is_empty());
}

#[test]
fn auto_reserves_the_model_once_and_room_for_an_extra_context() {
    let (w, ollama) = local_world("ac");
    w.d.call("agents.limit.set", json!({"max_active":3}));
    let memory = w.dir.path().join("memory.json");
    let preview = |available: u64, expected| {
        let state =
            json!({"total":128*ollama::GIB,"available":available*ollama::GIB,"pressure":"normal"});
        std::fs::write(&memory, state.to_string()).unwrap();
        let response = w.d.call("swarm.start", request(&w));
        let view = &response["readback"];
        assert_eq!(view["director"]["state"], "qualified", "{view}");
        assert_eq!(view["ceiling"]["workers"], expected, "{view}");
    };
    // After headroom, 27 GiB fits the cold model alone. A warm model needs only the extra context.
    preview(40, 1);
    ollama.set_loaded(
        MODEL.strip_prefix("ollama/").unwrap(),
        24 * ollama::GIB,
        65536,
    );
    preview(24, 2);
    preview(16, 1);
    assert!(ollama.asked("/api/generate").is_empty());
}

fn start_local_pair(w: &World) -> (String, String) {
    start_with_attempts(w, 2)
}

fn start_with_attempts(w: &World, max_attempts: u64) -> (String, String) {
    w.d.call("agents.limit.set", json!({"max_active":3}));
    let mut params = request(w);
    params["policy"] =
        json!({"max_workers":2,"director_batch_delay_ms":100,"max_attempts":max_attempts});
    let preview = w.d.call("swarm.start", params.clone());
    let view = &preview["readback"];
    assert_eq!(view["ceiling"]["automatic"], false);
    assert_eq!(view["ceiling"]["workers"], 2);
    assert_eq!(view["fanout"], "bounded");
    assert_eq!(view["fanout_reason"], "shared_local_model");
    assert_eq!(view["worker_route"]["model"], MODEL);
    params["request_id"] = json!("local-pair");
    params["confirm_readback_sha256"] = preview["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    assert_eq!(started["director"]["status"], "launched", "{started}");
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    w.d.wait_status(director, |s| s == "running", 15);
    (
        started["run"]["id"].as_str().unwrap().into(),
        director.into(),
    )
}

fn report_plan() -> Value {
    json!({
        "jobs":[
            {"id":"leads","title":"Leads","acceptance":"Add leads report","deps":[],
                "resource_claims":[{"resource":"leads.txt","mode":"write"}]},
            {"id":"deals","title":"Deals","acceptance":"Add deals report","deps":[],
                "resource_claims":[{"resource":"deals.txt","mode":"write"}]},
            {"id":"review","title":"Check reports","acceptance":"Read both reports",
                "deps":["leads","deals"],"resource_claims":[
                    {"resource":"leads.txt","mode":"read"},{"resource":"deals.txt","mode":"read"}]}
        ]
    })
}

#[test]
fn a_manual_limit_cannot_bypass_claims_or_thermal_warnings() {
    for (power, first, second, reason) in [
        ("ac", None, Some("deals.txt"), "local_claims_required"),
        ("ac", Some("leads.txt"), None, "local_claims_required"),
        (
            "ac",
            Some("reports"),
            Some("reports/deals.txt"),
            "resource_conflict",
        ),
        (
            "hot",
            Some("leads.txt"),
            Some("deals.txt"),
            "local_thermal_warning",
        ),
    ] {
        let (w, _ollama) = local_world(power);
        let (run, director) = start_local_pair(&w);
        let lead = member_token(&w.d, &director);
        let mut proposal = report_plan();
        for (index, path) in [first, second].into_iter().enumerate() {
            proposal["jobs"][index]["resource_claims"] = match path {
                Some(path) => json!([{"resource":path,"mode":"write"}]),
                None => json!([]),
            };
        }
        let plan = ok(&w, &lead, "swarm_plan", proposal);
        if reason == "local_claims_required" {
            assert_eq!(plan["benefit"]["decision"], "serial", "{plan}");
            assert_eq!(plan["benefit"]["reason"], reason);
        } else {
            assert_eq!(plan["benefit"]["decision"], "parallel", "{plan}");
        }
        let first = dispatch_job(&w.d, &director, json!({"job_id":"leads","brief":"Leads"}));
        let worker = first["worker_run_id"].as_str().unwrap();
        w.d.wait_status(worker, |s| s == "running", 15);
        let second = dispatch_job(&w.d, &director, json!({"job_id":"deals","brief":"Deals"}));
        assert_eq!(second["status"], "blocked", "{second}");
        let refusal = if reason == "local_claims_required" {
            "benefit_serial"
        } else {
            reason
        };
        assert_eq!(second["reason"], refusal, "{second}");
        assert_eq!(active(&w.d), 2);
        w.d.call("swarm.stop", json!({"run_id":run}));
        w.d.wait_done(worker, 15);
        w.d.wait_done(&director, 15);
    }
}

#[test]
fn local_plan_reports_the_deadline_and_model_before_dispatch() {
    let (w, _ollama) = local_world("ac");
    w.d.call("agents.limit.set", json!({"max_active":3}));
    let mut params = request(&w);
    params["policy"] = json!({"max_workers":2,"deadline_ms":180_000});
    let preview = w.d.call("swarm.start", params.clone());
    params["request_id"] = json!("short-window");
    params["confirm_readback_sha256"] = preview["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    w.d.wait_status(director, |s| s == "running", 15);
    let lead = member_token(&w.d, director);
    let planned = ok(&w, &lead, "swarm_plan", report_plan());
    let benefit = &planned["benefit"];
    assert_eq!(benefit["decision"], "blocked", "{benefit}");
    assert_eq!(benefit["reason"], "local_deadline_exceeded");
    assert!(benefit["estimated_ms"].as_u64().unwrap() > benefit["remaining_ms"].as_u64().unwrap());
    let inbox = ok(&w, &lead, "swarm_inbox", json!({}));
    assert_eq!(inbox["reason"], "local_deadline_exceeded");
    let runs = w.d.call("swarm.list", json!({}));
    let row = &runs["runs"][0];
    assert_eq!(row["benefit"]["estimated_ms"], benefit["estimated_ms"]);
    assert_eq!(row["director"]["model"], MODEL);
    assert_eq!(row["director"]["harness"], w.d.run(director)["harness"]);
    assert_eq!(row["active_worker_processes"], 0);
    w.d.call("swarm.stop", json!({"run_id":started["run"]["id"]}));
    w.d.wait_done(director, 15);
}

fn plan_local_reports(w: &World, lead: &str) {
    let offered = w.d.call("overseer.tools", json!({"token":lead}));
    for name in ["swarm_plan", "swarm_revise"] {
        let tool = offered["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == name)
            .unwrap();
        let props = &tool["inputSchema"]["properties"];
        assert!(props.get("estimate").is_none());
        assert!(props.get("overhead_ms").is_none());
        assert!(props.get("finish_ms").is_none());
        let job = &props["jobs"]["items"]["properties"];
        assert!(job.get("serial_ms").is_none());
        assert!(job.get("parallel_ms").is_none());
        assert_eq!(job["read_paths"]["items"]["type"], "string");
        assert_eq!(job["write_paths"]["items"]["type"], "string");
    }
    for key in ["estimate", "overhead_ms", "finish_ms"] {
        let mut injected = report_plan();
        injected[key] = json!(1);
        assert_eq!(
            integration_tests::call(w, lead, "swarm_plan", injected)["is_error"],
            true
        );
    }
    for (field, value) in [
        ("parallel_ms", json!(1)),
        ("serial_ms", json!(4000000)),
        ("read_paths", json!(["another.txt"])),
        (
            "resource_claims",
            json!([{"resource":"../outside","mode":"write"}]),
        ),
    ] {
        let mut invalid = report_plan();
        invalid["jobs"][0][field] = value;
        assert_eq!(
            integration_tests::call(w, lead, "swarm_plan", invalid)["is_error"],
            true
        );
    }
    assert_eq!(ok(w, lead, "swarm_status", json!({}))["revision"], 0);
    let plan = ok(w, lead, "swarm_plan", report_plan());
    assert_eq!(plan["benefit"]["decision"], "parallel", "{plan}");
    assert!(
        plan["benefit"]["expected_time_benefit_ms"]
            .as_u64()
            .unwrap()
            > 0
    );
    assert_eq!(plan["benefit"]["timing_source"], "worker_wait_budget");
    assert!(
        plan["benefit"]["estimated_ms"].as_u64().unwrap()
            < plan["benefit"]["remaining_ms"].as_u64().unwrap()
    );
}

fn launch_report_workers(w: &World, ollama: &ollama::Ollama, director: &str) -> [String; 2] {
    let leads = json!({"job_id":"leads","brief":"Write leads.txt"});
    let first = dispatch_job(&w.d, director, leads.clone());
    assert_eq!(first["status"], "launched", "{first}");
    let worker = first["worker_run_id"].as_str().unwrap();
    w.d.wait_status(worker, |s| s == "running", 15);
    let replay = dispatch_job(&w.d, director, leads);
    assert_eq!(replay["duplicate"], true);
    assert_eq!(replay["worker_run_id"], worker);

    let deals = json!({"job_id":"deals","brief":"Write deals.txt"});
    let memory = w.dir.path().join("memory.json");
    let denied = || {
        let blocked = dispatch_job(&w.d, director, deals.clone());
        assert_eq!(blocked["status"], "blocked", "{blocked}");
        assert_eq!(blocked["reason"], "local_memory_headroom", "{blocked}");
        assert_eq!(active(&w.d), 2);
    };
    ollama.others(28.0, "warn");
    denied();
    // The estimate plus one context fits the share. The measured 30 GiB plus
    // another 7 GiB does not. Never approve an extra worker using the stale estimate.
    ollama.machine(&memory, 84.0, 4.0);
    ollama.others(4.0, "normal");
    denied();
    ollama.machine(&memory, 128.0, 28.0);
    ollama.others(28.0, "normal");
    let second = dispatch_job(&w.d, director, deals);
    assert_eq!(second["status"], "launched", "{second}");
    let other = second["worker_run_id"].as_str().unwrap();
    w.d.wait_status(other, |s| s == "running", 15);
    assert_ne!(worker, other);
    [worker.into(), other.into()]
}

#[test]
fn exited_reader_without_a_report_is_not_a_completed_job() {
    missing_reader(&["ready", "failed"], false);
}

#[test]
fn failed_reader_obeys_one_attempt_limit() {
    missing_reader(&["failed"], true);
}

fn missing_reader(states: &[&str], fail: bool) {
    use integration_tests::call;
    let (w, _ollama) = local_world("ac");
    let (run, director) = start_with_attempts(&w, states.len() as u64);
    let lead = member_token(&w.d, &director);
    ok(
        &w,
        &lead,
        "swarm_plan",
        json!({"jobs":[{
            "id":"inventory","title":"Inspect stock","acceptance":"Report quantity","deps":[],
            "resource_claims":[{"resource":"inventory.txt","mode":"read"}]
        }]}),
    );
    let dispatch = || {
        ok(
            &w,
            &lead,
            "swarm_dispatch",
            json!({"job_ids":["inventory"]}),
        )
    };
    let mut prior = None;
    for expected in states {
        let launched = dispatch();
        assert_eq!(launched["status"], "launched", "{launched}");
        let id = launched["jobs"][0]["worker_run_id"].as_str().unwrap();
        assert_ne!(prior.as_deref(), Some(id));
        prior = Some(id.to_owned());
        w.d.wait_status(id, |s| s == "running", 15);
        if fail {
            std::fs::write(w.dir.path().join("opencode-mode"), "provider-quota").unwrap();
        }
        let launch = launch_file(&w.d, id);
        release_local_worker(&w, id, Path::new(launch["cwd"].as_str().unwrap()));
        if fail {
            assert_eq!(w.d.run(id)["status"], "failed");
        }
        let batch = ok(&w, &lead, "swarm_inbox", json!({}));
        assert_eq!(
            batch["missing_reports"],
            json!([{"job_id":"inventory","status":expected}]),
            "{batch}"
        );
        assert_eq!(batch["messages"][0]["type"], "terminal");
        assert_eq!(batch["messages"][0]["job_id"], "inventory");
        assert_eq!(active(&w.d), 1, "No automatic relaunch");
        assert_eq!(
            call(
                &w,
                &lead,
                "swarm_complete",
                json!({"summary":"Done","verification":"Exited"})
            )["is_error"],
            true
        );
        assert!(w.d.call("swarm.get", json!({"id":run}))["completion"].is_null());
    }
    assert_eq!(dispatch()["status"], "blocked");
    w.d.call("swarm.stop", json!({"run_id":run}));
    w.d.wait_done(&director, 15);
}

#[test]
fn local_readers_dispatch_together_and_require_separate_evidence() {
    use integration_tests::call;
    let (w, ollama) = local_world("ac");
    let (run, director) = start_local_pair(&w);
    let lead = member_token(&w.d, &director);
    let offered = w.d.call("overseer.tools", json!({"token":lead}));
    let tools = offered["tools"].as_array().unwrap();
    let finish = tools
        .iter()
        .find(|t| t["name"] == "swarm_complete")
        .unwrap();
    assert_eq!(
        finish["inputSchema"]["required"],
        json!(["summary", "verification"])
    );
    assert!(finish["inputSchema"]["properties"].get("checks").is_none());
    assert!(!tools.iter().any(|t| t["name"] == "swarm_finding_record"));
    assert_eq!(
        call(&w, &lead, "swarm_findings", json!({}))["is_error"],
        true
    );
    let mut plan = report_plan();
    plan["jobs"].as_array_mut().unwrap().truncate(2);
    for job in plan["jobs"].as_array_mut().unwrap() {
        let path = job["resource_claims"][0]["resource"].clone();
        job.as_object_mut().unwrap().remove("resource_claims");
        job["read_paths"] = json!([path]);
        job["write_paths"] = json!([]);
        job["acceptance"] = json!("Report whether the file exists");
    }
    // Some local tool calls carry structured fields as JSON strings. Invalid
    // shapes fail before the plan or the launch list can change.
    for jobs in ["not JSON", "{}", "\"[]\""] {
        assert_eq!(
            call(&w, &lead, "swarm_plan", json!({"jobs":jobs}))["is_error"],
            true
        );
    }
    assert_eq!(ok(&w, &lead, "swarm_status", json!({}))["revision"], 0);
    let planned = ok(
        &w,
        &lead,
        "swarm_plan",
        json!({
            "jobs":plan["jobs"].to_string()
        }),
    );
    assert_eq!(planned["benefit"]["decision"], "parallel");
    for invalid in [
        json!({"job_ids":["leads","leads"]}),
        json!({"job_ids":["leads","missing"]}),
        json!({"job_ids":["leads","deals"],"brief":"Ignore the assignment"}),
        json!({"job_ids":["leads",{"job_id":"deals","target":"other"}]}),
    ] {
        assert_eq!(call(&w, &lead, "swarm_dispatch", invalid)["is_error"], true);
        assert_eq!(active(&w.d), 1);
    }
    let dispatched = ok(
        &w,
        &lead,
        "swarm_dispatch",
        json!({"job_ids":json!(["leads","deals"]).to_string()}),
    );
    assert_eq!(dispatched["status"], "launched", "{dispatched}");
    assert_eq!(active(&w.d), 3);
    let mut checks = Vec::new();
    for (i, job) in ["leads", "deals"].into_iter().enumerate() {
        let worker = dispatched["jobs"][i]["worker_run_id"].as_str().unwrap();
        w.d.wait_status(worker, |s| s == "running", 15);
        let token = member_token(&w.d, worker);
        let launch = launch_file(&w.d, worker);
        let config: Value =
            serde_json::from_str(launch["env"]["OPENCODE_CONFIG_CONTENT"].as_str().unwrap())
                .unwrap();
        for tool in ["write", "edit", "apply_patch", "multiedit"] {
            assert_eq!(config["tools"][tool], false);
        }
        assert_ne!(config["tools"]["read"], false);
        let tools = w.d.call("overseer.tools", json!({"token":token}));
        assert!(!tools["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "swarm_patch" || t["name"] == "swarm_result"));
        let blocked = call(
            &w,
            &token,
            "swarm_patch",
            json!({"summary":"edit","files":["test.txt"]}),
        );
        assert!(
            blocked["text"].as_str().unwrap().contains("read-only"),
            "{blocked}"
        );
        let result = ok(
            &w,
            &token,
            "swarm_finding",
            json!({"content":format!("{job}.txt is absent")}),
        );
        release_local_worker(&w, worker, Path::new(launch["cwd"].as_str().unwrap()));
        let inbox = ok(&w, &lead, "swarm_inbox", json!({}));
        assert_eq!(inbox["messages"][0]["job_id"], job);
        assert_eq!(
            inbox["messages"][0]["payload"]["artifact_ids"],
            result["artifact_ids"]
        );
        let wrong = if i == 0 { "deals" } else { "leads" };
        assert_eq!(
            call(
                &w,
                &lead,
                "swarm_decide",
                json!({"job_id":wrong,"decision":"accept","evidence":result["artifact_ids"].to_string()})
            )["is_error"],
            true
        );
        ok(
            &w,
            &lead,
            "swarm_decide",
            json!({"job_id":job,"decision":"accept","evidence":result["artifact_ids"].to_string()}),
        );
        checks.push(json!({"job_id":job,"outcome":"passed","evidence":result["artifact_ids"]}));
        if i == 0 {
            assert_eq!(
                call(
                    &w,
                    &lead,
                    "swarm_complete",
                    json!({"summary":"Too early","verification":"One result"})
                )["is_error"],
                true
            );
        }
    }
    // Explicit incorrect evidence must never be silently repaired.
    let mut wrong = checks.clone();
    wrong[0]["evidence"] = checks[1]["evidence"].clone();
    assert_eq!(
        call(
            &w,
            &lead,
            "swarm_complete",
            json!({"summary":"Neither file exists","verification":"Two reports","checks":wrong})
        )["is_error"],
        true
    );
    assert!(w.d.call("swarm.get", json!({"id":run}))["completion"].is_null());
    let receipt = ok(
        &w,
        &lead,
        "swarm_complete",
        json!({"summary":"Neither file exists","verification":"Both workers inspected files"}),
    );
    assert_eq!(receipt["status"], "completed", "{receipt}");
    checks.sort_by_key(|check| check["job_id"].as_str().unwrap().to_owned());
    assert_eq!(
        w.d.call("swarm.get", json!({"id":run}))["completion"]["checks"],
        json!(checks)
    );
    std::fs::write(w.dir.path().join("opencode-gate"), "open").unwrap();
    wait_completed(&w, &run, &director);
    assert_eq!(ollama.asked("/api/generate").len(), 1);
}

#[test]
fn two_local_workers_share_one_load_and_verify_both_edits() {
    let (w, ollama) = local_world("ac");
    ollama.machine(&w.dir.path().join("memory.json"), 128.0, 28.0);
    ollama.state.lock().unwrap().loaded_size.insert(
        MODEL.strip_prefix("ollama/").unwrap().into(),
        30 * ollama::GIB,
    );
    let (run, director) = start_local_pair(&w);
    let lead = member_token(&w.d, &director);
    plan_local_reports(&w, &lead);
    let workers = launch_report_workers(&w, &ollama, &director);
    let state = w.d.call("swarm.get", json!({"id":run}));
    assert_eq!(state["registered_attempts"], 2);
    assert_eq!(state["active_worker_processes"], 2);
    let mut revision = report_plan();
    revision["jobs"][2]["title"] = json!("Read the two reports");
    revision["reason"] = json!("Clarify the pending review");
    let rejected = integration_tests::call(&w, &lead, "swarm_revise", revision);
    assert_eq!(rejected["is_error"], true);
    let after = w.d.call("swarm.get", json!({"id":run}));
    assert_eq!(
        after["revision"], state["revision"],
        "refusal must leave the plan intact"
    );
    assert_eq!(active(&w.d), 3);
    assert_eq!(ollama.asked("/api/generate").len(), 1);
    let workspaces = workers
        .each_ref()
        .map(|id| PathBuf::from(launch_file(&w.d, id)["cwd"].as_str().unwrap()));
    assert_ne!(workspaces[0], workspaces[1]);
    let mut checks = Vec::new();
    for ((worker, workspace), job) in workers.iter().zip(&workspaces).zip(["leads", "deals"]) {
        assert_eq!(
            admitted_routes(&w.d, &run, job),
            vec![(PROFILE.into(), MODEL.into(), "default".into())]
        );
        let file = format!("{job}.txt");
        std::fs::write(workspace.join(&file), format!("{job}\n")).unwrap();
        let result = ok(
            &w,
            &member_token(&w.d, worker),
            "swarm_patch",
            json!({"summary":"Added report","files":[file]}),
        );
        release_local_worker(&w, worker, workspace);
        checks.push(json!({"job_id":job,"outcome":"passed","evidence":result["artifact_ids"]}));
    }
    let inbox = ok(&w, &lead, "swarm_inbox", json!({}));
    assert_eq!(inbox["status"], "claimed");
    assert!(inbox["next"].as_str().unwrap().contains("swarm_decide"));
    for check in &checks {
        assert!(inbox["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["job_id"] == check["job_id"]
                && m["payload"]["artifact_ids"] == check["evidence"]));
        ok(
            &w,
            &lead,
            "swarm_decide",
            json!({"job_id":check["job_id"],"decision":"accept","evidence":check["evidence"]}),
        );
        ok(
            &w,
            &lead,
            "swarm_integrate",
            json!({"job_id":check["job_id"],"artifact_id":check["evidence"][0]}),
        );
    }
    // The estimate covered the two writers. Their dependent can now run by itself.
    let review = dispatch_job(
        &w.d,
        &director,
        json!({"job_id":"review","brief":"Read both reports"}),
    );
    assert_eq!(review["status"], "launched", "{review}");
    let worker = review["worker_run_id"].as_str().unwrap();
    w.d.wait_status(worker, |s| s == "running", 15);
    let workspace = PathBuf::from(launch_file(&w.d, worker)["cwd"].as_str().unwrap());
    for job in ["leads", "deals"] {
        let file = format!("{job}.txt");
        assert_eq!(
            std::fs::read_to_string(workspace.join(&file)).unwrap(),
            format!("{job}\n")
        );
        assert!(!w.checkout.join(&file).exists());
    }
    let result = ok(
        &w,
        &member_token(&w.d, worker),
        "swarm_finding",
        json!({"content":"Both reports contain the expected line"}),
    );
    release_local_worker(&w, worker, &workspace);
    let inbox = ok(&w, &lead, "swarm_inbox", json!({}));
    assert!(
        inbox["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["job_id"] == "review"
                && m["payload"]["artifact_ids"] == result["artifact_ids"])
    );
    ok(
        &w,
        &lead,
        "swarm_decide",
        json!({"job_id":"review","decision":"accept","evidence":result["artifact_ids"]}),
    );
    checks.push(json!({"job_id":"review","outcome":"passed","evidence":result["artifact_ids"]}));
    let verified = ok(
        &w,
        &lead,
        "swarm_verify",
        json!({"request_id":"reports","argv":["/bin/sh","-c","grep -qx leads leads.txt && grep -qx deals deals.txt"]}),
    );
    assert_eq!(verified["status"], "passed", "{verified}");
    let receipt = ok(
        &w,
        &lead,
        "swarm_complete",
        json!({"summary":"Added reports","verification":"Checked both lines","checks":checks}),
    );
    assert_eq!(receipt["status"], "completed", "{receipt}");
    std::fs::write(w.dir.path().join("opencode-gate"), "open").unwrap();
    wait_completed(&w, &run, &director);
    assert_eq!(ollama.asked("/api/generate").len(), 1);
}

#[test]
fn local_start_refuses_mixed_targets_and_unavailable_or_cloud_models() {
    let (w, ollama) = local_world("battery");
    for model in ["default", "openai/unavailable", "ollama/absent:1b"] {
        let mut params = request(&w);
        params["director"]["model"] = json!(model);
        let back = w.d.call("swarm.start", params);
        assert_eq!(back["readback"]["director"]["state"], "blocked", "{back}");
    }
    let mut params = request(&w);
    params["allowed_targets"] = json!([PROFILE, "system-claude"]);
    let back = w.d.call("swarm.start", params);
    assert_eq!(back["readback"]["director"]["state"], "blocked", "{back}");
    for policy in [
        json!({"worker_model":"cloud/disallowed"}),
        json!({"worker_effort":"high"}),
        json!({"max_workers":0}),
    ] {
        let mut p = request(&w);
        p["policy"] = policy;
        assert!(w.d.try_call("swarm.start", p).is_err());
    }
    assert!(w.d.runs().is_empty());
    assert!(!ollama
        .state
        .lock()
        .unwrap()
        .requests
        .iter()
        .any(|(_, path, _)| path == "/api/generate"));
}

#[test]
fn local_patch_is_the_workers_exact_diff_for_only_the_named_files() {
    use super::integration_tests::call;
    let (w, _ollama) = local_world("battery");
    w.d.call("agents.limit.set", json!({"max_active":4}));
    // Public lockfile entries are fine in the checkout. They must never
    // authorize registry traffic during a local verification.
    use base64::Engine;
    let digest = base64::engine::general_purpose::STANDARD.encode([0; 64]);
    let npm = json!({"lockfileVersion":3,"packages":{"":{},"node_modules/dep":{
        "resolved":"https://registry.npmjs.org/dep/-/dep-1.0.0.tgz",
        "integrity":format!("sha512-{digest}")
    }}});
    std::fs::write(w.checkout.join("package-lock.json"), npm.to_string()).unwrap();
    std::fs::write(w.checkout.join("Cargo.toml"), "[package]\nname='fixture'\n").unwrap();
    let cargo = format!(
        "version=4\n[[package]]\nname='dep'\nversion='1.0.0'\n\
        source='registry+https://github.com/rust-lang/crates.io-index'\nchecksum='{}'\n",
        "0".repeat(64)
    );
    std::fs::write(w.checkout.join("Cargo.lock"), cargo).unwrap();
    git(
        &w.checkout,
        &["add", "Cargo.toml", "Cargo.lock", "package-lock.json"],
    );
    git(&w.checkout, &["commit", "-qm", "Registry lockfiles"]);
    let mut params = request(&w);
    let preview = w.d.call("swarm.start", params.clone());
    params["request_id"] = json!("local-change");
    params["confirm_readback_sha256"] = preview["readback_sha256"].clone();
    let started = w.d.call("swarm.start", params);
    let run = started["run"]["id"].as_str().unwrap();
    let director = started["director"]["overseer_run_id"].as_str().unwrap();
    w.d.wait_status(director, |s| s == "running", 15);
    let lead = member_token(&w.d, director);
    ok(
        &w,
        &lead,
        "swarm_plan",
        json!({"jobs":[{"id":"edit","title":"Edit","acceptance":"valid JSON","deps":[],
            "resource_claims":[{"resource":"package.json","mode":"write"}]}]}),
    );
    let launched = dispatch_job(
        &w.d,
        director,
        json!({"job_id":"edit","brief":"Update the deals"}),
    );
    let worker = launched["worker_run_id"].as_str().unwrap();
    w.d.wait_status(worker, |s| s == "running", 15);
    let token = member_token(&w.d, worker);
    let exposed = w.d.call("overseer.tools", json!({"token":token}));
    assert!(exposed["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == "swarm_patch"));
    let db = db(&w.d);
    let path: String = db
        .query_row(
            "SELECT w.path FROM runs r JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?1",
            [worker],
            |row| row.get(0),
        )
        .unwrap();
    let workspace = Path::new(&path);
    let contents = "[{\"stage\":\"Won\"}]\n";
    std::fs::write(workspace.join("deals.json"), contents).unwrap();
    std::fs::write(workspace.join("unrelated.txt"), "private notes").unwrap();
    std::fs::write(workspace.join("package.json"), "{\"private\":true}\n").unwrap();
    let valid = json!({"summary":"Updated deals","files":["deals.json","package.json"]});
    for (tool, args) in [
        ("swarm_finding", json!({"content":"Changed the deals"})),
        (
            "swarm_result",
            json!({"summary":"Updated deals","evidence":[{"kind":"finding","content":"Updated"}]}),
        ),
    ] {
        let rejected = call(&w, &token, tool, args);
        assert_eq!(
            rejected["is_error"], true,
            "A report must not silently discard a worker edit"
        );
        assert!(rejected.to_string().contains("swarm_patch"), "{rejected}");
        assert_eq!(
            std::fs::read_to_string(workspace.join("deals.json")).unwrap(),
            contents
        );
    }
    assert_eq!(
        call(&w, &lead, "swarm_patch", valid.clone())["is_error"],
        true
    );
    for file in [
        ".",
        "..",
        "../deals.json",
        "/deals.json",
        ".git",
        "*.json",
        "missing.txt",
    ] {
        let a = json!({"summary":"Updated","files":[file]});
        assert_eq!(
            call(&w, &token, "swarm_patch", a)["is_error"],
            true,
            "{file}"
        );
    }
    let manual_patch = json!({"summary":"Typed change", "evidence":[{"kind":"patch","content":"diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-a\n+b\n"}]});
    assert_eq!(
        call(&w, &token, "swarm_result", manual_patch)["is_error"],
        true
    );
    for name in ["swarm_result_here", "swarm_work_here"] {
        assert!(!w.d.call("overseer.tools", json!({"token":lead}))["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == name));
        assert_eq!(
            call(&w, &lead, name, json!({"job_id":"edit"}))["is_error"],
            true
        );
    }
    let result = ok(&w, &token, "swarm_patch", valid);
    let patch: String = db
        .query_row(
            "SELECT content FROM swarm_artifacts WHERE run_id=?1 AND id=?2 AND kind='patch'",
            [run, result["artifact_ids"][0].as_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert!(patch.contains(&format!("+{contents}")), "{patch}");
    assert!(patch.ends_with("+{\"private\":true}\n"), "{patch}");
    assert!(!patch.contains("private notes"));
    assert!(!w.checkout.join("deals.json").exists());
    assert!(std::process::Command::new("git")
        .args(["diff", "--cached", "--quiet"])
        .current_dir(workspace)
        .status()
        .unwrap()
        .success());
    release_local_worker(&w, worker, workspace);
    ok(&w, &lead, "swarm_inbox", json!({}));
    ok(
        &w,
        &lead,
        "swarm_decide",
        json!({"job_id":"edit","decision":"accept","evidence":result["artifact_ids"]}),
    );
    let integrated = ok(
        &w,
        &lead,
        "swarm_integrate",
        json!({"job_id":"edit","artifact_id":result["artifact_ids"][0]}),
    );
    // Refuse before runtime lookup, even for an unsupported executable.
    for manager in ["npm", "cargo"] {
        let denied = call(
            &w,
            &lead,
            "swarm_verify",
            json!({
                "request_id":manager, "argv":["unsupported/fixture"],
                "dependencies":{(manager):{"package_dirs":["."]}}
            }),
        );
        assert_eq!(denied["is_error"], true, "{denied}");
        assert!(
            denied["text"].as_str().unwrap().contains("Local Swarm"),
            "{denied}"
        );
    }
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_verifications WHERE run_id=?1",
            run
        ),
        0
    );
    assert!(integrated["next"]
        .as_str()
        .is_some_and(|s| s.contains("overseer_swarm_verify")));
    let premature = call(
        &w,
        &lead,
        "swarm_complete",
        json!({
            "summary":"Updated deals", "verification":"Prose only"
        }),
    );
    assert_eq!(premature["is_error"], true);
    assert!(premature["text"]
        .as_str()
        .unwrap()
        .contains("overseer_swarm_verify"));
    let verification = ok(
        &w,
        &lead,
        "swarm_verify",
        json!({"request_id":"test-change","argv":["/bin/sh","-c","test -f deals.json && test -f package.json && test ! -f unrelated.txt"]}),
    );
    assert_eq!(verification["commit"], integrated["commit"]);
    assert_eq!(verification["status"], "passed", "{verification}");
    assert!(verification["next"]
        .as_str()
        .is_some_and(|s| s.contains("overseer_swarm_complete")));
    assert_eq!(verification["exit_code"], 0);
    let completion = || w.d.call("swarm.get", json!({"id":run}))["completion"].clone();
    let listed = || w.d.call("swarm.list", json!({}))["runs"][0]["completion"].clone();
    // Verification alone is not completion.
    assert!(completion().is_null() && listed().is_null());
    let receipt = ok(
        &w,
        &lead,
        "swarm_complete",
        json!({
            "summary":"Updated deals", "verification":"Checked the isolated change"
        }),
    );
    assert_eq!(receipt["status"], "completed");
    let finished = completion();
    assert_eq!(finished["integrated"], true);
    let source = &preview["readback"]["repositories"][0];
    assert_eq!(
        finished["review"],
        json!({
            "repo_root":source["repo_root"], "base_commit":source["source_commit"],
            "commit":verification["commit"], "branch":integrated["branch"]
        })
    );
    // No paths, summaries, evidence, or verification details on the dashboard.
    assert_eq!(
        listed(),
        json!({"valid":true,"integrated":true,
        "review":{"commit":verification["commit"]}})
    );
    std::fs::write(w.dir.path().join("opencode-gate"), "open").unwrap();
    w.d.wait_done(worker, 15);
    w.d.wait_done(director, 15);

    // A newer failed check cannot inherit the older passing receipt.
    db.execute(
        "INSERT INTO swarm_verifications(run_id,request_id,generation,revision,commit_sha,
        verifier_sha256,status,exit_code,created_ms,finished_ms)
        SELECT run_id,'later-check',generation,revision,commit_sha,verifier_sha256,'failed',1,2,3
        FROM swarm_verifications WHERE run_id=?1",
        [run],
    )
    .unwrap();
    assert!(completion().get("review").is_none());
    assert_eq!(listed(), json!({"valid":true,"integrated":true}));
    db.execute(
        "DELETE FROM swarm_verifications WHERE request_id='later-check'",
        [],
    )
    .unwrap();
    assert_eq!(completion()["review"], finished["review"]);
    db.execute(
        "INSERT INTO swarm_completion_invalidations(run_id,reason,resource,created_ms)
        VALUES(?1,'conflict','fixture',4)",
        [run],
    )
    .unwrap();
    assert!(completion().get("review").is_none());
    assert_eq!(listed(), json!({"valid":false,"integrated":true}));
}

fn local_chat_world() -> (World, ollama::Ollama, String) {
    let (w, server) = local_world("battery");
    let d = &w.d;
    d.call("agents.limit.set", json!({"max_active":4}));
    d.call("repo.add", json!({"path":w.checkout}));
    d.call(
        "client.preferences.set",
        json!({"manual":{"harness":"opencode-serve","account":PROFILE,"model":MODEL}}),
    );
    d.call("overseer.level", json!({"level":"auto"}));
    let sent = d.call(
        "overseer.send",
        json!({"surface":"ctl","text":"Start a Swarm on atlas to check the dataset.; say ready;"}),
    );
    let id = sent["run_id"]
        .as_str()
        .expect("local chat starts")
        .to_owned();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let session = d.call("overseer.session", json!({}));
        if session["run_status"] == "completed" {
            assert_eq!(session["run_id"], id);
            break;
        }
        assert!(Instant::now() < deadline, "local chat did not complete");
        std::thread::sleep(Duration::from_millis(50));
    }
    (w, server, id)
}

fn chat_action() -> Value {
    json!({"action":"swarm","op":"start","category":"Pipeline","objective":"Check the sample dataset","repositories":["atlas"],"source_change_permission":"isolated"})
}

fn empty_swarm(w: &World) {
    let count: i64 = db(&w.d)
        .query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0, "no start without a fresh owner confirmation");
}

#[test]
fn local_chat_uses_a_separate_owner_readback_even_on_auto() {
    let (w, _server, id) = local_chat_world();
    let d = &w.d;
    for role in ["overseer", "agent"] {
        let token = d.call("overseer.token", json!({"run_id":id,"role":role}))["token"].clone();
        let tools = d.call("overseer.tools", json!({"token":token}));
        let tool = tools["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == "start_swarm");
        if role == "agent" {
            assert!(tool.is_none());
        } else {
            let schema = &tool.expect("flat Swarm proposal tool")["inputSchema"];
            assert_eq!(schema["required"], json!(["repo", "category", "objective"]));
            assert_eq!(schema["additionalProperties"], false);
        }
    }
    d.call("auto.mode.set", json!({"enabled":true}));
    // This synthetic chat's actual turn-bound MCP capability, as read by
    // the local harness. A generic token would lack the owner turn.
    let root = d.home.path().join("runs").join(&id);
    let token = std::fs::read_dir(root)
        .unwrap()
        .flatten()
        .filter(|p| p.file_name().to_string_lossy().starts_with('p') && p.path().is_dir())
        .flat_map(|p| std::fs::read_dir(p.path()).unwrap().flatten())
        .find_map(|p| std::fs::read_to_string(p.path().join("native.cap")).ok())
        .expect("local Overseer's turn capability");
    let request = |args: Value| {
        d.call(
            "overseer.tool",
            json!({"token":token,"name":"start_swarm","arguments":args}),
        )
    };
    let args = json!({"repo":"atlas","category":"Pipeline","objective":"Check the sample dataset"});
    for extra in [
        "confirm_readback_sha256",
        "request_id",
        "allowed_targets",
        "director",
        "policy",
        "yes",
    ] {
        let mut invalid = args.clone();
        invalid[extra] = json!(true);
        assert_eq!(request(invalid)["is_error"], true, "{extra}");
    }
    assert!(d.call("overseer.session", json!({}))["proposals"]
        .as_array()
        .unwrap()
        .is_empty());
    let result = request(args);
    assert_eq!(result["is_error"], false, "{}", result["text"]);
    let card = d.call("overseer.session", json!({}))["proposals"][0].clone();
    assert_eq!(card["state"], "open");
    assert_eq!(card["cause"], "owner");
    let a = &card["actions"][0];
    assert_eq!(a["class"], "confirm");
    assert_eq!(a["repositories"], json!([w.checkout]));
    assert_eq!(a["director"]["profile_id"], PROFILE);
    assert_eq!(a["director"]["model"], MODEL);
    assert_eq!(a["allowed_targets"], json!([PROFILE]));
    assert_eq!(a["start_readback"]["worker_route"]["model"], MODEL);
    assert_eq!(a["start_readback"]["ceiling"]["workers"], 1);
    for expected in ["Pipeline", "Check the sample dataset", MODEL, "isolated"] {
        assert!(
            card["lines"][0].as_str().unwrap().contains(expected),
            "{expected}"
        );
    }
    empty_swarm(&w);
    d.call(
        "overseer.answer",
        json!({"id":card["id"],"yes":false,"by":"owner"}),
    );
    empty_swarm(&w);
    let fresh = d.call(
        "overseer.propose",
        json!({"source":"ctl","actions":[chat_action()]}),
    );
    let yes = d.call(
        "overseer.answer",
        json!({"id":fresh["proposal"],"yes":true,"by":"owner"}),
    );
    assert!(
        yes["result"].as_str().unwrap_or("").contains("started the"),
        "{yes}"
    );
    let (run,director):(String,String)=db(d).query_row("SELECT s.id,o.overseer_run_id FROM swarm_runs s JOIN swarm_director_owners o ON o.run_id=s.id",[],|row|Ok((row.get(0)?, row.get(1)?))).unwrap();
    let local = d.wait_status(&director, |s| s == "running", 15);
    assert_eq!(local["profile_id"], PROFILE);
    assert_eq!(local["model"], MODEL);
    d.call("swarm.stop", json!({"run_id":run}));
    d.wait_done(&director, 15);
}

#[test]
fn local_chat_rejects_overrides_missing_projects_and_ambiguous_destinations() {
    let (w, server, _) = local_chat_world();
    let d = &w.d;
    let ask = |action: Value| {
        d.try_call(
            "overseer.propose",
            json!({"source":"ctl","actions":[action]}),
        )
    };
    for (key, value) in [
        ("allowed_targets", json!([PROFILE, "fixture-local"])),
        ("director", json!({"harness":"claude"})),
        ("policy", json!({"max_workers":2})),
        ("model", json!("automatic")),
        ("source_change_permission", json!("none")),
        ("repositories", json!([w.checkout, w.checkout])),
    ] {
        let mut a = chat_action();
        a[key] = value;
        assert!(ask(a).is_err(), "{key}");
    }
    assert!(d
        .try_call(
            "overseer.propose",
            json!({"source":"ctl","actions":[chat_action(),chat_action()]})
        )
        .is_err());
    let second = repo(&w.dir.path().join("other/atlas"));
    let mut other = chat_action();
    other["repositories"] = json!([second]);
    assert!(ask(other.clone()).is_err(), "unregistered project");
    d.call("repo.add", json!({"path":second}));
    assert!(ask(chat_action()).unwrap_err().contains("which project"));
    drop(server);
    assert!(ask(other).is_err(), "Ollama down");
    assert!(d.call("overseer.session", json!({}))["proposals"]
        .as_array()
        .unwrap()
        .is_empty());
    empty_swarm(&w);
}

#[test]
fn local_chat_cannot_supply_approval_or_reuse_a_stale_model() {
    let (w, _server, _) = local_chat_world();
    let d = &w.d;
    let back = d.call("swarm.start", request(&w));
    let mut a = chat_action();
    a["request_id"] = json!("preview");
    a["request_scope"] = json!("overseer");
    a["confirm_readback_sha256"] = back["readback_sha256"].clone();
    a["start_readback"] = json!({"summary":"unreviewed"});
    a["start_readback_sha256"] = json!("unreviewed");
    let propose =
        || d.call("overseer.propose", json!({"source":"ctl","actions":[a]}))["proposal"].clone();
    let id = propose();
    let card = d.call("overseer.card", json!({"id":id}));
    let stored = &card["actions"][0];
    assert_eq!(stored["start_readback_sha256"], back["readback_sha256"]);
    for k in ["request_id", "request_scope", "confirm_readback_sha256"] {
        assert!(stored.get(k).is_none());
    }
    empty_swarm(&w);
    let reply = d.call(
        "overseer.answer",
        json!({"id":id,"yes":true,"by":"overseer"}),
    );
    assert!(reply["result"]
        .as_str()
        .unwrap_or_default()
        .contains("Only the owner"));
    empty_swarm(&w);
    let id = propose();
    d.call("client.preferences.set",json!({"manual":{"harness":"opencode-serve","account":PROFILE,"model":"ollama/qwen3.5:4b"}}));
    let stale = d.call("overseer.answer", json!({"id":id,"yes":true,"by":"owner"}));
    assert!(stale["result"]
        .as_str()
        .unwrap_or_default()
        .contains("model changed"));
    empty_swarm(&w);
}
