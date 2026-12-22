//! Supervised OpenCode fixture processes, with a loopback Ollama fixture.
//! The test drives their private Swarm tools. No model runs here.

use super::{integration_tests::ok, *};

const PROFILE: &str = "local-ollama";
const MODEL: &str = "ollama/qwen3-coder:30b-64k";

fn local_world() -> (World, ollama::Ollama) {
    let ollama = ollama::Ollama::start();
    ollama.install(ollama::qwen3_coder_30b_64k());
    let dir = tmp();
    let gate = dir.path().join("opencode-gate");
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
            ("OVERSEER_TEST_MEMORY", memory.to_str().unwrap()),
            ("OPENCODE_FIXTURE_RUN_GATE", gate.to_str().unwrap()),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "OPENCODE_FIXTURE_RUN_GATE",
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
    let (mut w, _ollama) = local_world();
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
    let (w, ollama) = local_world();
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
    let (w, ollama) = local_world();
    w.d.call("agents.limit.set", json!({"max_active":4}));
    let mut params = request(&w);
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
    let more =
        json!({"run_id":run,"request_id":"more","expected_limit_revision":0,"max_workers":2});
    assert!(w.d.try_call("swarm.limit.set", more).is_err());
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

#[test]
fn local_start_refuses_mixed_targets_and_unavailable_or_cloud_models() {
    let (w, ollama) = local_world();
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
        json!({"max_workers":2}),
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
    let (w, _ollama) = local_world();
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
    let worker_gate = w
        .dir
        .path()
        .join("opencode-gate")
        .with_extension(workspace.file_name().unwrap());
    std::fs::write(worker_gate, "open").unwrap();
    w.d.wait_done(worker, 15);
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
            "summary":"Updated deals", "verification":"Prose only",
            "checks":[{"job_id":"edit","outcome":"passed","evidence":result["artifact_ids"]}]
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
            "summary":"Updated deals", "verification":"Checked the isolated change",
            "checks":[{"job_id":"edit","outcome":"passed","evidence":result["artifact_ids"]}]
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
    let (w, server) = local_world();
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
