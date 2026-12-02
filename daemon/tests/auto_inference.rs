//! AUTO-AC-34: routing inference is one metered, bounded managed child. Its
//! strict output can only narrow structured work requirements; deterministic
//! route eligibility and admission remain authoritative.

mod common;
use common::*;
use serde_json::{json, Value};

fn fixture(name: &str) -> String {
    repo_root()
        .join("fixtures")
        .join(name)
        .display()
        .to_string()
}

fn inference_event(d: &Daemon, parent: &str, unit: &str) -> Value {
    d.events(parent)
        .into_iter()
        .rev()
        .find(|event| {
            event["kind"] == "auto_decision" && event["payload"]["decision"]["work_unit_id"] == unit
        })
        .unwrap_or_else(|| panic!("no decision for {unit}"))
}

#[test]
fn one_bounded_inference_call_supplies_requirements_and_cannot_claim_route_authority() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let trace = r.path().join("trace");
    let mode = r.path().join("inference-mode");
    std::fs::write(&mode, "valid").unwrap();
    let d = Daemon::start(&[
        (
            "OVERSEER_CODEX_PATH",
            fixture("fake-harness/codex-app-fixture.js").as_str(),
        ),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FIXTURE_MODE,FIXTURE_TRACE_FILE,FIXTURE_INFERENCE_MODE_FILE,FIXTURE_EMIT_USAGE",
        ),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
        ("FIXTURE_INFERENCE_MODE_FILE", mode.to_str().unwrap()),
        ("FIXTURE_EMIT_USAGE", "1"),
    ]);
    d.call("auto.mode.set", json!({"enabled":true}));
    let parent = run_id(&d.call(
        "task.create",
        json!({"repo":checkout,"harness":"codex-app",
        "model":"gpt-6-astra","effort":"high","prompt":"seed context","approval_policy":"never"}),
    ));
    assert_eq!(d.wait_done(&parent, 20)["status"], "completed");

    let request = json!({"work_unit_id":"inferred-browser-1","parent_run_id":parent,
        "allowed_profiles":["system-codex"],"prompt":"check the public page","title":"browser check"});
    let selected = d.call("auto.dispatch", request.clone());
    assert!(
        matches!(
            selected["state"].as_str(),
            Some("dispatched" | "launch_pending")
        ),
        "{selected}"
    );
    let worker = run_id(&selected);
    assert_eq!(d.wait_done(&worker, 20)["status"], "completed");
    let decision = inference_event(&d, &parent, "inferred-browser-1");
    let inference = &decision["payload"]["inference"];
    assert_eq!(inference["state"], "used", "{decision}");
    assert_eq!(
        inference["output"]["required_tools"],
        json!(["browser/navigate"])
    );
    assert_eq!(inference["output"]["task_class"], "browser_check");
    assert!(inference["output"].get("model").is_none());
    assert!(inference["output"].get("allowance").is_none());
    assert_eq!(inference["classifier_calls"], 1);
    assert_eq!(inference["capability_escalation_limit"], 2);
    assert_eq!(inference["capability_escalations_used"], 0);
    assert_eq!(
        d.call("auto.decision.replay", json!({"event_seq":decision["seq"]}))["matches_recorded"],
        true,
        "the normalized inference output participates in deterministic replay"
    );

    let calls = std::fs::read_to_string(&trace).unwrap();
    assert_eq!(
        calls.matches("routing_classifier_call:valid").count(),
        1,
        "{calls}"
    );
    let classifier = inference["run_id"].as_str().unwrap();
    assert_ne!(classifier, worker);
    let usage = d
        .events(classifier)
        .iter()
        .filter(|event| event["kind"] == "usage")
        .count();
    assert!(usage >= 1);
    let measured = d.call("auto.usage.list", json!({"limit":5000}))["measurements"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["run_id"] == classifier)
        .count();
    assert_eq!(
        measured, usage,
        "the classifier uses the ordinary metering path once"
    );
    let replay = d.call("auto.dispatch", request);
    assert_eq!(run_id(&replay), worker);
    assert_eq!(
        std::fs::read_to_string(&trace)
            .unwrap()
            .matches("routing_classifier_call:valid")
            .count(),
        1,
        "replay cannot buy another classifier turn"
    );
}

#[test]
fn unsafe_unavailable_or_over_budget_inference_pauses_without_worker_or_retry() {
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let trace = r.path().join("trace");
    let mode = r.path().join("inference-mode");
    std::fs::write(&mode, "invalid").unwrap();
    let d = Daemon::start(&[
        (
            "OVERSEER_CODEX_PATH",
            fixture("fake-harness/codex-app-fixture.js").as_str(),
        ),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FIXTURE_MODE,FIXTURE_TRACE_FILE,FIXTURE_INFERENCE_MODE_FILE,FIXTURE_EMIT_USAGE",
        ),
        ("FIXTURE_MODE", "managed-models"),
        ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
        ("FIXTURE_INFERENCE_MODE_FILE", mode.to_str().unwrap()),
        ("FIXTURE_EMIT_USAGE", "1"),
    ]);
    d.call("auto.mode.set", json!({"enabled":true}));
    let parent = run_id(&d.call(
        "task.create",
        json!({"repo":checkout,"harness":"codex-app",
        "model":"gpt-6-astra","effort":"high","prompt":"seed context","approval_policy":"never"}),
    ));
    assert_eq!(d.wait_done(&parent, 20)["status"], "completed");

    let partial = d
        .try_call(
            "auto.dispatch",
            json!({"work_unit_id":"infer-partial","parent_run_id":parent,
            "allowed_profiles":["system-codex"],"context_needed":12,
            "execution_budget_ms":6_000,"prompt":"classify this safely",
            "title":"unknown unit"}),
        )
        .expect_err("partial caller constraints must not be silently replaced by inference");
    assert!(partial.contains("omit every inferred requirement"), "{partial}");
    assert_eq!(
        std::fs::read_to_string(&trace)
            .unwrap_or_default()
            .matches("routing_classifier_call:")
            .count(),
        0,
        "rejecting partial constraints must not spend a classifier turn"
    );

    let attempt = |unit: &str, value: &str, budget: u64| {
        std::fs::write(&mode, value).unwrap();
        d.call(
            "auto.dispatch",
            json!({"work_unit_id":unit,"parent_run_id":parent,
            "allowed_profiles":["system-codex"],"execution_budget_ms":budget,
            "prompt":"classify this safely","title":"unknown unit"}),
        )
    };
    let invalid = attempt("infer-invalid", "invalid", 6_000);
    assert_eq!(invalid["state"], "paused", "{invalid}");
    assert_eq!(
        invalid["pause_reason"], "routing_inference_invalid",
        "{invalid}"
    );
    let injected = attempt("infer-injected", "injected", 6_000);
    assert_eq!(
        injected["pause_reason"], "routing_inference_invalid",
        "{injected}"
    );
    let model = attempt("infer-model", "disallowed-model", 6_000);
    assert_eq!(
        model["pause_reason"], "routing_inference_invalid",
        "{model}"
    );
    let budget = attempt("infer-budget", "valid", 1_000);
    assert_eq!(
        budget["pause_reason"], "routing_inference_budget_exhausted",
        "{budget}"
    );
    assert_eq!(budget["inference"]["classifier_calls"], 0);
    let unavailable = d.call(
        "auto.dispatch",
        json!({"work_unit_id":"infer-unavailable",
        "parent_run_id":parent,"allowed_profiles":[],"execution_budget_ms":6_000,
        "prompt":"classify this safely","title":"unknown unit"}),
    );
    assert_eq!(
        unavailable["pause_reason"], "routing_inference_unavailable",
        "{unavailable}"
    );
    assert_eq!(unavailable["inference"]["classifier_calls"], 0);
    let timeout = attempt("infer-timeout", "timeout", 6_000);
    assert_eq!(
        timeout["pause_reason"], "routing_inference_timeout",
        "{timeout}"
    );
    assert_eq!(timeout["inference"]["classifier_calls"], 1);
    let timed_out_run = timeout["inference"]["run_id"].as_str().unwrap();
    assert!(
        matches!(
            d.wait_done(timed_out_run, 15)["status"].as_str(),
            Some("interrupted" | "failed")
        ),
        "{timeout}"
    );
    let timed_out_work = d.call("auto.usage.work.list", json!({"limit":5000}))["work_units"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["run_id"] == timed_out_run)
        .cloned()
        .expect("the timed-out classifier still has a metering record");
    assert_eq!(timed_out_work["subscription_window_draw"], "unverified");

    for (unit, value) in [
        ("infer-invalid", "invalid"),
        ("infer-injected", "injected"),
        ("infer-model", "disallowed-model"),
    ] {
        let response = d.call(
            "auto.dispatch",
            json!({"work_unit_id":unit,"parent_run_id":parent,
            "allowed_profiles":["system-codex"],"execution_budget_ms":6_000,
            "prompt":"classify this safely","title":"unknown unit"}),
        );
        assert_eq!(response["replayed"], true, "{response}");
        assert_eq!(
            std::fs::read_to_string(&trace)
                .unwrap()
                .matches(&format!("routing_classifier_call:{value}"))
                .count(),
            1
        );
    }
    let timeout_replay = d.call(
        "auto.dispatch",
        json!({"work_unit_id":"infer-timeout",
        "parent_run_id":parent,"allowed_profiles":["system-codex"],"execution_budget_ms":6_000,
        "prompt":"classify this safely","title":"unknown unit"}),
    );
    assert_eq!(timeout_replay["replayed"], true, "{timeout_replay}");
    assert_eq!(
        std::fs::read_to_string(&trace)
            .unwrap()
            .matches("routing_classifier_call:timeout")
            .count(),
        1
    );
    assert!(
        !d.runs().iter().any(|run| run["title"] == "unknown unit"),
        "invalid inference must not start the requested worker"
    );
}
