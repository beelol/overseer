//! AC303 exact native review routing through the real daemon and synthetic Codex only.
mod common;
use common::*;
use serde_json::{json, Value};

fn bridge(d: &Daemon, method: &str, params: Value) -> Value {
    d.try_call(method, params)
        .unwrap_or_else(|error| panic!("{method}: {error}"))
}

fn mcp(d: &Daemon, parent: &str, cap: &std::path::Path, messages: &[Value]) -> Vec<Value> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut child = Command::new(BIN)
        .args([
            "auto-mcp",
            parent,
            cap.to_str().unwrap(),
            d.socket().to_str().unwrap(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for message in messages {
        writeln!(stdin, "{message}").unwrap();
    }
    drop(stdin);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn ac303_reviews_pin_observed_routes_without_expanding_parent_authority() {
    let root = tmp();
    let project = repo(&root.path().join("repo"));
    let gate = root.path().join("parent-release");
    let trace = root.path().join("native-trace");
    let catalogs = root.path().join("model-catalogs");
    std::fs::create_dir(&catalogs).unwrap();
    let quota = root.path().join("quota-mode");
    std::fs::write(&quota, "available").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let d = Daemon::start(&[("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_TURN_DELAY_MS,FIXTURE_HOLD_PARENT_GATE,FIXTURE_TRACE_FILE,FIXTURE_QUOTA_MODE_FILE,FIXTURE_MODEL_CATALOGS_DIR"),
        ("FIXTURE_MODE", "managed-models"), ("FIXTURE_TURN_DELAY_MS", "2000"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
        ("FIXTURE_QUOTA_MODE_FILE", quota.to_str().unwrap()),
        ("FIXTURE_MODEL_CATALOGS_DIR", catalogs.to_str().unwrap()),
        ("FIXTURE_HOLD_PARENT_GATE", gate.to_str().unwrap())]);
    let account = d.call(
        "profile.create",
        json!({"name":"review fixture","harness":"codex"}),
    );
    std::fs::write(catalogs.join(account["id"].as_str().unwrap()), json!([
        {"model":"gpt-6-astra","isDefault":true,"defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"},{"reasoningEffort":"high"}],"inputModalities":["text"]},
        {"model":"fixture-review-next","isDefault":false,"defaultReasoningEffort":"high","supportedReasoningEfforts":[{"reasoningEffort":"high"}],"inputModalities":["text"]}
    ]).to_string()).unwrap();
    let parent = run_id(&d.call(
        "task.create",
        json!({"repo":project,"harness":"codex-app",
        "model":"gpt-6-astra","effort":"high","prompt":"hold parent", "approval_policy":"never",
        "auto_routing":true,"auto_allowed_profiles":[account["id"]]}),
    ));
    d.wait_status(&parent, |s| s == "running", 10);
    let (_, launch) = launch_info(&d, &parent);
    let cap = std::fs::read_to_string(launch.join("auto-bridge.cap")).unwrap();
    let authority = json!({"run_id":parent,"capability":cap.trim()});
    let catalog = bridge(&d, "auto.bridge.review_routes", authority.clone());
    let routes = catalog["routes"]
        .as_array()
        .expect("observed review routes");
    assert!(!routes.is_empty(), "{catalog}");
    assert!(
        routes.iter().all(|r| r["profile_id"] == account["id"]),
        "no outside account leaks into the catalog"
    );
    assert!(
        !catalog.to_string().contains(cap.trim()),
        "catalog must not reveal the capability"
    );
    assert_eq!(
        d.runs().len(),
        1,
        "metadata listing starts no model or child"
    );
    let tools = mcp(
        &d,
        &parent,
        &launch.join("auto-bridge.cap"),
        &[
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"auto_review_routes","arguments":{}}}),
        ],
    );
    let definitions = tools[0]["result"]["tools"].as_array().unwrap();
    assert!(definitions
        .iter()
        .any(|t| t["name"] == "auto_review" && t["inputSchema"]["additionalProperties"] == false));
    let exposed: Value =
        serde_json::from_str(tools[1]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        exposed["state"], "available",
        "catalog must be usable through the native MCP surface"
    );

    let sol = routes
        .iter()
        .find(|r| r["model"] == "fixture-review-next" && r["eligible"] == true)
        .expect("observed model must be available for an explicit read-only review without a hardcoded Auto prior")["route_id"]
        .clone();
    let mut request = authority.clone();
    request["work_unit_id"] = json!("review-exact-1");
    request["route_id"] = sol.clone();
    request["prompt"] = json!("Review this supplied scope. Do not edit files.");
    request["title"] = json!("Exact fixture review");
    for (key, value) in [
        ("allowed_profiles", json!(["system-codex"])),
        ("parent_run_id", json!("forged")),
        ("model", json!("invented")),
        ("sandbox", json!("workspace_write")),
        ("requires_approvals", json!(true)),
        ("review_parent_generation", json!(100)),
        ("review_only", json!(false)),
        ("execution_budget_ms", json!(300001)),
    ] {
        let mut forged = request.clone();
        forged[key] = value;
        assert!(
            d.try_call("auto.bridge.review", forged).is_err(),
            "must refuse {key}"
        );
    }
    let mut bad_cap = authority.clone();
    bad_cap["capability"] = json!("0".repeat(64));
    assert!(d.try_call("auto.bridge.review_routes", bad_cap).is_err());
    assert_eq!(d.runs().len(), 1);
    let mut absent = request.clone();
    absent["work_unit_id"] = json!("review-missing-1");
    absent["route_id"] = json!(format!(
        "{}/not-a-model/high",
        account["id"].as_str().unwrap()
    ));
    let missing = bridge(&d, "auto.bridge.review", absent);
    assert!(
        missing.get("run").is_none() || missing["run"].is_null(),
        "missing route cannot become a different model: {missing}"
    );
    assert_ne!(missing["state"], "ready");
    assert_eq!(d.runs().len(), 1);
    d.call(
        "settings.set",
        json!({"values":{"excludedProfiles":[account["id"]]}}),
    );
    let excluded = bridge(&d, "auto.bridge.review", request.clone());
    assert!(
        excluded.get("run").is_none() || excluded["run"].is_null(),
        "unchecked after discovery must not dispatch: {excluded}"
    );
    assert_eq!(d.runs().len(), 1);
    d.call("settings.set", json!({"values":{"excludedProfiles":[]}}));
    d.call("auto.mode.set", json!({"enabled":false}));
    assert!(d.try_call("auto.bridge.review", request.clone()).is_err());
    assert!(d
        .try_call("auto.bridge.review_routes", authority.clone())
        .is_err());
    d.call("auto.mode.set", json!({"enabled":true}));
    let mut arguments = request.clone();
    arguments.as_object_mut().unwrap().remove("run_id");
    arguments.as_object_mut().unwrap().remove("capability");
    let native = mcp(
        &d,
        &parent,
        &launch.join("auto-bridge.cap"),
        &[
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"auto_review","arguments":arguments}}),
        ],
    );
    assert_ne!(
        native[0]["result"]["isError"], true,
        "MCP review must reach the real admission handler"
    );
    let submitted: Value =
        serde_json::from_str(native[0]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(submitted["state"], "dispatched", "{submitted}");
    assert_eq!(
        submitted["run"]["model"], "fixture-review-next",
        "must not substitute its default Astra"
    );
    assert_eq!(submitted["run"]["profile_id"], account["id"]);
    let child = run_id(&submitted);
    let repeated = bridge(&d, "auto.bridge.review", request.clone());
    assert_eq!(
        run_id(&repeated),
        child,
        "a lost response cannot create another reviewer"
    );
    assert_eq!(d.runs().len(), 2);
    let mut changed = request.clone();
    changed["prompt"] = json!("different scope");
    assert!(d.try_call("auto.bridge.review", changed).is_err());
    let mut changed_route = request.clone();
    changed_route["route_id"] = json!("other/model/low");
    assert!(
        d.try_call("auto.bridge.review", changed_route).is_err(),
        "same work identity cannot change named reviewer"
    );
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let launch: String = db
        .query_row("SELECT launch FROM runs WHERE id=?1", [&child], |row| {
            row.get(0)
        })
        .unwrap();
    let native_launch: Value = serde_json::from_str(&launch).unwrap();
    let queued: String = db
        .query_row(
            "SELECT launch_request FROM auto_launch_intents WHERE work_unit_id='review-exact-1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let queued: Value = serde_json::from_str(&queued).unwrap();
    assert_eq!(
        queued["review_parent_generation"], 1,
        "queued workers must retain the original process authority"
    );
    assert_eq!(
        native_launch["app"]["sandbox"], "read-only",
        "review must never inherit workspace-write"
    );
    let mut result = authority.clone();
    result["child_run_id"] = json!(child);
    assert_ne!(
        bridge(&d, "auto.bridge.result", result.clone())["state"],
        "ready",
        "pending is not a review verdict"
    );
    assert_eq!(d.wait_done(&child, 15)["status"], "completed");
    let real_result = bridge(&d, "auto.bridge.result", result);
    assert_eq!(
        std::fs::read_to_string(&trace)
            .unwrap()
            .matches("thread_sandbox:read-only")
            .count(),
        1,
        "actual native thread receives the restricted sandbox"
    );
    assert_eq!(real_result["state"], "ready", "{real_result}");
    assert_eq!(real_result["run_id"], child);
    assert_eq!(real_result["parent_run_id"], parent);
    assert!(real_result["text"]
        .as_str()
        .is_some_and(|text| !text.is_empty()));
    assert_eq!(
        real_result["approved"],
        Value::Null,
        "never invent a reviewer verdict"
    );
    std::fs::write(&quota, "exhausted").unwrap();
    d.call("auto.quota.refresh", json!({"profile_id":account["id"]}));
    let mut exhausted = request.clone();
    exhausted["work_unit_id"] = json!("review-exhausted-1");
    let paused = bridge(&d, "auto.bridge.review", exhausted);
    assert_eq!(paused["state"], "paused");
    assert!(paused["decision"]["exclusions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["route_id"] == sol && row["reason"] == "quota_exhausted"));
    assert_eq!(
        d.runs().len(),
        2,
        "quota exhaustion starts no substitute reviewer"
    );
    std::fs::write(gate, "release").unwrap();
    d.wait_done(&parent, 10);
    assert!(
        d.try_call("auto.bridge.review_routes", authority).is_err(),
        "settled parent loses review launch authority"
    );
}

#[test]
fn ac303_review_authority_is_rechecked_after_parent_settlement_or_resume() {
    use std::{
        fs,
        time::{Duration, Instant},
    };
    for resume in [false, true] {
        let root = tmp();
        let project = repo(&root.path().join("repo"));
        let gates = root.path().join("model-gates");
        fs::create_dir(&gates).unwrap();
        let release_parent = root.path().join("release-parent");
        let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
        let d = Daemon::start(&[
            ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "FIXTURE_MODE,FIXTURE_HOLD_PARENT_GATE,FIXTURE_MODEL_GATE_DIR",
            ),
            ("FIXTURE_MODE", "managed-models"),
            ("FIXTURE_HOLD_PARENT_GATE", release_parent.to_str().unwrap()),
            ("FIXTURE_MODEL_GATE_DIR", gates.to_str().unwrap()),
        ]);
        let reviewer = d.call(
            "profile.create",
            json!({"name":"racing reviewer","harness":"codex"}),
        );
        let parent = run_id(&d.call("task.create",json!({"repo":project,"harness":"codex-app","model":"gpt-6-astra","effort":"high", "prompt":"hold parent","approval_policy":"never","auto_routing":true,"auto_allowed_profiles":[reviewer["id"]]})));
        d.wait_status(&parent, |status| status == "running", 10);
        let (_, launch) = launch_info(&d, &parent);
        let cap = fs::read_to_string(launch.join("auto-bridge.cap")).unwrap();
        let gate = gates.join(reviewer["id"].as_str().unwrap());
        fs::write(gate.with_extension("hold"), "hold").unwrap();
        let request = json!({"run_id":parent,"capability":cap.trim(),"work_unit_id":"review-race","route_id":format!("{}/gpt-6-sol/medium",reviewer["id"].as_str().unwrap()),"prompt":"Review the captured scope"});
        std::thread::scope(|scope| {
            let call = scope.spawn(|| d.try_call("auto.bridge.review", request));
            let until = Instant::now() + Duration::from_secs(5);
            while !gate.with_extension("entered").exists() {
                assert!(Instant::now() < until, "metadata did not enter barrier");
                std::thread::sleep(Duration::from_millis(10));
            }
            fs::write(&release_parent, "release").unwrap();
            d.wait_done(&parent, 10);
            if resume {
                fs::remove_file(&release_parent).unwrap();
                d.call(
                    "run.follow_up",
                    json!({"run_id":parent,"prompt":"hold parent"}),
                );
                d.wait_status(&parent, |status| status == "running", 10);
            }
            fs::remove_file(gate.with_extension("hold")).unwrap();
            let response = call.join().unwrap();
            assert!(response.is_err() || response.as_ref().is_ok_and(|value| value["state"]=="paused" && value.get("run").is_none()), "stale generation1 review must be refused: {response:?}");
            assert_eq!(
                d.runs().len(),
                1,
                "no reviewer may be created after the originating parent authority ends"
            );
        });
    }
}

#[test]
fn ac303_unsupported_claude_read_only_review_routes_are_not_advertised_eligible() {
    let root = tmp();
    let project = repo(&root.path().join("repo"));
    let gate = root.path().join("release");
    let codex = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FIXTURE_MODE,FIXTURE_HOLD_PARENT_GATE",
        ),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_HOLD_PARENT_GATE", gate.to_str().unwrap()),
    ]);
    let profile = d.call(
        "profile.create",
        json!({"name":"unsupported review adapter","harness":"claude"}),
    );
    let parent=run_id(&d.call("task.create",json!({"repo":project,"harness":"codex-app","model":"gpt-6-astra","effort":"high","prompt":"hold parent","auto_routing":true,"auto_allowed_profiles":[profile["id"]]})));
    d.wait_status(&parent, |status| status == "running", 10);
    let (_, launch) = launch_info(&d, &parent);
    let cap = std::fs::read_to_string(launch.join("auto-bridge.cap")).unwrap();
    let catalog = bridge(
        &d,
        "auto.bridge.review_routes",
        json!({"run_id":parent,"capability":cap.trim()}),
    );
    assert_eq!(
        catalog["state"], "unavailable",
        "unsupported native read-only adapter must not be offered: {catalog}"
    );
    assert!(catalog["routes"]
        .as_array()
        .unwrap()
        .iter()
        .all(|route| route["eligible"] == false));
    assert_eq!(d.runs().len(), 1);
}

#[test]
#[ignore = "explicit installed OpenCode qualification with private loopback provider, never owner accounts"]
fn installed_opencode_council_reaches_controlled_missing_and_allowed_review_routes() {
    use sha2::{Digest, Sha256};
    use std::{
        fs,
        process::{Child, Command, Stdio},
        time::{Duration, Instant},
    };
    struct Mock(Child);
    impl Drop for Mock {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let binary = std::env::var_os("OVERSEER_INSTALLED_OPENCODE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| {
            std::path::PathBuf::from(std::env::var("HOME").unwrap()).join(".opencode/bin/opencode")
        });
    assert!(binary.is_file(), "installed OpenCode required");
    for skill in ["council", "sol-loop"] {
        let expected_model = if skill == "sol-loop" {
            "gpt-6.1-sol"
        } else {
            "gpt-6-sol"
        };
        let scratch = tempfile::Builder::new()
            .prefix("ovs-native-reviews-")
            .tempdir_in("/private/tmp")
            .unwrap();
        let private_home = scratch.path().join("home");
        fs::create_dir(&private_home).unwrap();
        let native_version = Command::new(&binary)
            .arg("--version")
            .env_clear()
            .env("PATH", std::env::var("PATH").unwrap())
            .env("HOME", &private_home)
            .output()
            .unwrap();
        assert!(native_version.status.success());
        let daemon_home = tempfile::Builder::new()
            .prefix("ovs-review-daemon-")
            .tempdir_in("/private/tmp")
            .unwrap();
        let port_file = scratch.path().join("port");
        let capture = scratch.path().join("capture.jsonl");
        let errors = scratch.path().join("errors");
        let config = scratch.path().join("mock.json");
        fs::write(&config, json!({"port_file":port_file,"capture":capture,"errors":errors,
        "expected_model":expected_model,"skill_name":skill,"skill":repo_root().join(format!("fixtures/mods/upstream/tstack/skills/{skill}/SKILL.md"))}).to_string()).unwrap();
        let _mock = Mock(
            Command::new("node")
                .arg(repo_root().join("fixtures/mock-native-review/server.js"))
                .arg(&config)
                .env_clear()
                .env("PATH", std::env::var("PATH").unwrap())
                .env("HOME", &private_home)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let deadline = Instant::now() + Duration::from_secs(10);
        while !port_file.exists() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(20));
        }
        let catalogs = scratch.path().join("native-models");
        fs::create_dir(&catalogs).unwrap();
        let port = fs::read_to_string(&port_file).unwrap();
        let mut external = serde_json::Map::new();
        external.insert(
            format!("{}/**", daemon_home.path().display()),
            json!("allow"),
        );
        let inline = json!({"enabled_providers":["mock"],"model":"mock/mock-coder","small_model":"mock/mock-coder",
        "provider":{"mock":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":format!("http://127.0.0.1:{port}/v1"),"apiKey":"fixture"},"models":{"mock-coder":{"name":"Private native review fixture","limit":{"context":64000,"output":1024}}}}},
        "permission":{"*":"deny","skill":"allow","overseer_auto_*":"allow","external_directory":external},"skills":{"paths":[],"urls":[]}}).to_string();
        let fixture = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
        let mut env = vec![
            ("HOME".into(), private_home.display().to_string()),
            (
                "OVERSEER_TEST_SYSTEM_HOME".into(),
                private_home.display().to_string(),
            ),
        ];
        for name in ["CONFIG", "DATA", "CACHE", "STATE"] {
            env.push((
                format!("XDG_{name}_HOME"),
                private_home.join(name.to_lowercase()).display().to_string(),
            ));
        }
        env.extend([
        ("OVERSEER_CONTINUITY_PROBES".into(), "off".into()), ("OVERSEER_PUBLIC_STATUS".into(), "off".into()),
        ("OVERSEER_CODEX_PATH".into(), fixture.display().to_string()), ("OVERSEER_CLAUDE_PATH".into(), "/nonexistent/claude".into()),
        ("OVERSEER_OPENCODE_PATH".into(), binary.display().to_string()), ("OPENCODE_CONFIG_CONTENT".into(), inline.clone()),
        ("OPENCODE_DISABLE_AUTOUPDATE".into(), "1".into()), ("OPENCODE_DISABLE_MODELS_FETCH".into(), "1".into()),
        ("FIXTURE_MODE".into(), "managed-models".into()),
        ("FIXTURE_MODEL_CATALOGS_DIR".into(), catalogs.display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH".into(), "FIXTURE_MODE,FIXTURE_MODEL_CATALOGS_DIR,OPENCODE_CONFIG_CONTENT,OPENCODE_DISABLE_AUTOUPDATE,OPENCODE_DISABLE_MODELS_FETCH".into()),
        ("OVERSEER_NOTIFY_PROGRAM".into(), "/usr/bin/true".into())]);
        let mut d = Daemon::new(daemon_home, env);
        d.spawn();
        d.call("auto.mode.set", json!({"enabled":true}));
        let profile = d.call(
            "profile.create",
            json!({"name":"Private native parent","harness":"opencode"}),
        );
        let reviewer = d.call(
            "profile.create",
            json!({"name":"Synthetic reviewer metadata","harness":"codex"}),
        );
        fs::write(catalogs.join(reviewer["id"].as_str().unwrap()), json!([
            {"model":"gpt-6-sol","isDefault":true,"defaultReasoningEffort":"medium","supportedReasoningEfforts":[{"reasoningEffort":"medium"}],"inputModalities":["text"]},
            {"model":"gpt-6.1-sol","isDefault":false,"defaultReasoningEffort":"high","supportedReasoningEfforts":[{"reasoningEffort":"high"}],"inputModalities":["text"]}
        ]).to_string()).unwrap();
        let project = repo(&scratch.path().join("repo"));
        let initial = fingerprint(&project);
        let preview = d.call(
            "mods.preview",
            json!({"source":"bundled:tstack","operation":"install"}),
        );
        let version = d.call(
            "mods.install",
            json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}),
        )["version"]
            .clone();
        let revision = d.call("mods.list", json!({}))["revision"].clone();
        d.call("mods.bind", json!({"expected_revision":revision,"binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true}}));
        let parent = run_id(&d.call("task.create", json!({"repo":project,"harness":"opencode","profile_id":profile["id"],
        "model":"mock/mock-coder","prompt":format!("Load {skill} and use only the controlled review tools. Report missing reviewers without substitution."),
        "workspace_mode":"worktree","auto_routing":true,"auto_allowed_profiles":[reviewer["id"]],"extra_args":["--pure","--title","Private council review boundary"]})));
        let until = Instant::now() + Duration::from_secs(40);
        let settled = loop {
            assert!(
                !errors.exists(),
                "{skill}: native provider boundary: {}",
                fs::read_to_string(&errors).unwrap_or_default()
            );
            let current = d
                .runs()
                .into_iter()
                .find(|run| run["id"] == parent)
                .unwrap();
            if !["queued", "starting", "running", "waiting_for_user"]
                .contains(&current["status"].as_str().unwrap_or(""))
            {
                break current;
            }
            assert!(
                Instant::now() < until,
                "{skill}: native boundary timed out after {} provider calls",
                fs::read_to_string(&capture)
                    .unwrap_or_default()
                    .lines()
                    .count()
            );
            std::thread::sleep(Duration::from_millis(50));
        };
        assert_eq!(
            settled["status"],
            "completed",
            "native parent failed; fixture errors: {}",
            fs::read_to_string(&errors).unwrap_or_default()
        );
        assert!(
            !errors.exists(),
            "{}",
            fs::read_to_string(&errors).unwrap_or_default()
        );
        let rows = fs::read_to_string(capture)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            rows.len(),
            6,
            "one native turn, six synthetic provider steps, no retries"
        );
        assert_eq!(
            d.runs().len(),
            2,
            "missing review starts no child; exact review starts one"
        );
        let child = rows[5]["child"].as_str().unwrap();
        let result = d.call("run.result", json!({"run_id":child}));
        assert_eq!(result["state"], "ready");
        let applied = d.call("mods.why", json!({"run_id":parent}));
        assert_eq!(
            applied["last_turn"]["plan"]["versions"][0]["fingerprint"],
            version["fingerprint"]
        );
        assert_eq!(
            fingerprint(&project),
            initial,
            "owner-like source repository stays unchanged"
        );
        println!(
            "NATIVE_REVIEW_BOUNDARY {}",
            json!({"provider_responses":rows.len(),"requested_model":rows[5]["model"],"actual_child_result":result["state"],"child_count":1,"paid_calls":0,"native_version":String::from_utf8_lossy(&native_version.stdout).trim(),"binary_sha256":format!("{:x}",Sha256::digest(fs::read(&binary).unwrap())),"skill":skill,"pinned_skill":version["fingerprint"]})
        );
    }
}
