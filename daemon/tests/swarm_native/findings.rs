//! Native tool transport with the raw Swarm mutation fixture API disabled.
//! Harness replies and endpoint observations are explicitly scripted; these
//! tests prove product plumbing and authority, not a live security finding.
use super::integration_tests::{call, ok};
use super::*;
use sha2::{Digest, Sha256};

const TOOLS: [&str; 5] = [
    "swarm_finding_record",
    "swarm_finding_merge",
    "swarm_reproduce",
    "swarm_findings",
    "swarm_report_final",
];
const ENDPOINT: &str = "PATCH /tasks/:id";

fn denied(w: &World, token: &str, name: &str, args: Value, reason: &str) {
    let reply = call(w, token, name, args);
    assert_eq!(reply["is_error"], true, "{name}: {reply}");
    assert!(
        reply["text"].as_str().unwrap().contains(reason),
        "{name}: {reply}"
    );
}

fn finding(artifact: &str, job: &str, endpoint: &str) -> Value {
    json!({"finding_id":"task-scope","title":"Scripted task ownership defect",
        "root_cause":"scripted helper trace",
        "evidence":[{"job_id":job,"artifact_id":artifact,"endpoint":endpoint}]})
}

fn reproducer(source: &str, budget: Value) -> Value {
    json!({"finding_id":"task-scope","source_message_id":source,
        "job":{"id":"repro","title":"Independent reproduction","acceptance":"Independent request and before/after evidence",
            "deps":[],"resource_claims":[{"resource":"separate-reproduction-db","mode":"write"}]},
        "budget_milli":budget})
}

fn entry(endpoint: &str, source: &str, observed: &Value) -> Value {
    json!({"endpoint":endpoint,"caller_permission":"scripted member Alice",
        "object_ownership":"scripted workspace B belongs to Bob","source_revision":source,
        "reproduction_command":"scripted fixture request; no live backend was called",
        "expected":"Scripted specification: deny without changing the foreign row",
        "observed":observed.to_string(),"root_cause":"Scripted analysis: lookup lacks owner predicate",
        "fix_direction":"Scripted recommendation: scope lookup by authorized workspace"})
}

fn source_result(w: &World, token: &str) -> String {
    assert_eq!(
        ok(w, token, "swarm_work_here", json!({"job_id":"source"}))["status"],
        "admitted"
    );
    ok(
        w,
        token,
        "swarm_result_here",
        json!({"job_id":"source","summary":"Scripted candidate",
        "evidence":[{"id":"source-proof","kind":"finding",
            "content":json!({"fixture":true,"status":200,"before":"Bob task","after":"changed"}).to_string()}]}),
    );
    // Native inbox coalesces for up to five seconds. Wait for the real
    // batch, then act on it; never acknowledge an ignored result batch.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let inbox = ok(w, token, "swarm_inbox", json!({}));
        if inbox["status"] == "claimed" {
            return inbox["messages"]
                .as_array()
                .unwrap()
                .iter()
                .find(|m| m["job_id"] == "source" && m["type"] == "result")
                .unwrap()["message_id"]
                .as_str()
                .unwrap()
                .to_string();
        }
        assert!(
            Instant::now() < deadline,
            "source result not delivered: {inbox}"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn accepted_source(w: &World, token: &str) -> String {
    let source = source_result(w, token);
    assert_eq!(
        ok(
            w,
            token,
            "swarm_finding_record",
            finding("source-proof", "source", ENDPOINT)
        )["status"],
        "candidate"
    );
    ok(
        w,
        token,
        "swarm_decide",
        json!({"job_id":"source","decision":"accept","evidence":["source-proof"]}),
    );
    source
}

fn finding_world(two_accounts: bool) -> Driven {
    let (names, accounts, pool): (&[&str], &[(&str, f64)], &[&str]) = if two_accounts {
        (
            &["alpha", "beta"],
            &[("alpha", 0.0), ("beta", 0.0)],
            &["system-claude", "alpha", "beta"],
        )
    } else {
        (&["alpha"], &[("alpha", 0.0)], &["system-claude", "alpha"])
    };
    let t = driven(names, accounts, pool, &["source", "negative"], &[]);
    // Unequal window draws make using the placeholder, minimum or first
    // window fail. The account booking validates these fixture-only inputs.
    let path = t._draws.path().join("draws.json");
    let mut draws: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    for value in draws.as_object_mut().unwrap().values_mut() {
        value["upper_draw_milli"] = json!([3_000, 5_000]);
    }
    std::fs::write(path, draws.to_string()).unwrap();
    std::fs::write(&t.w.script, json!({"trace":t.w.trace,"gate":t.w.gate,
        "jobs":[{"id":"source","title":"Source analysis","acceptance":"candidate evidence","deps":[],
            "resource_claims":[{"resource":"source-db","mode":"write"}]},
            {"id":"negative","title":"Negative check","acceptance":"denial evidence","deps":[]}],
        "estimate":benefit(&["source","negative"]),"dispatch":[]}).to_string()).unwrap();
    t
}

#[test]
fn native_findings_require_accepted_independent_reproduction_and_keep_report_provenance() {
    let mut t = finding_world(false);
    let observed = json!({"fixture":true,"namespace":"independent-reproducer",
        "status":200,"before":"Bob task","after":"changed by independent request"});
    let probes: Vec<Value> = TOOLS
        .iter()
        .map(|name| json!({"tool":name,"args":{}}))
        .collect();
    std::fs::write(&t.w.workers, json!({"trace":t.w.trace,"gate":t.worker_gate,"jobs":{
        "repro":{"probe":probes,"audit_outcome":"confirmed_defect",
            "evidence":[{"id":"repro-proof","kind":"reproduction","content":observed.to_string()}]}}}).to_string()).unwrap();
    let (run, director, _) = start(&t.w, "isolated", "native-findings");
    wait_trace(&t.w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&t.w.d, &director);
    let source = source_result(&t.w, &token);
    let initial = finding("source-proof", "source", ENDPOINT);
    let first = ok(&t.w, &token, "swarm_finding_record", initial.clone());
    assert_eq!(first["status"], "candidate");
    assert_eq!(
        ok(&t.w, &token, "swarm_finding_record", initial),
        first,
        "record replay must not duplicate evidence"
    );
    let request = reproducer(&source, json!({"percent_milli":5_000}));
    denied(
        &t.w,
        &token,
        "swarm_reproduce",
        request.clone(),
        "finish the active serial job",
    );
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_reproductions WHERE run_id=?1",
            &run
        ),
        0
    );
    assert_eq!(t.w.d.call("swarm.get", json!({"id":run}))["revision"], 1);
    ok(
        &t.w,
        &token,
        "swarm_decide",
        json!({"job_id":"source","decision":"accept","evidence":["source-proof"]}),
    );

    // Duplicate findings keep distinct endpoint evidence, without adding votes.
    let other_endpoint = "DELETE /tasks/:id";
    let mut duplicate = finding("source-proof", "source", other_endpoint);
    duplicate["finding_id"] = json!("duplicate");
    ok(&t.w, &token, "swarm_finding_record", duplicate);
    let merge = json!({"into":"task-scope","from":["duplicate"]});
    let merged = ok(&t.w, &token, "swarm_finding_merge", merge.clone());
    assert_eq!(ok(&t.w, &token, "swarm_finding_merge", merge), merged);
    assert_eq!(merged["endpoints"].as_array().unwrap().len(), 2);
    assert_eq!(merged["agreeing_jobs"], 1);
    assert_eq!(merged["status"], "candidate");
    let mut invalid = request.clone();
    invalid["job"]["deps"] = json!(["source"]);
    denied(
        &t.w,
        &token,
        "swarm_reproduce",
        invalid,
        "must be independent",
    );
    let mut invalid = request.clone();
    invalid["job"]["resource_claims"] = json!([{"resource":"source-db","mode":"read"}]);
    denied(
        &t.w,
        &token,
        "swarm_reproduce",
        invalid,
        "must be independent",
    );
    let mut invalid = request.clone();
    invalid["budget_milli"] = json!({"percent_milli":5_000,"tokens":100});
    denied(&t.w, &token, "swarm_reproduce", invalid, "exactly one unit");
    let mut invalid = request.clone();
    invalid["source_message_id"] = json!("outside-this-run");
    denied(&t.w, &token, "swarm_reproduce", invalid, "director's inbox");
    denied(
        &t.w,
        &token,
        "swarm_finding_record",
        finding("source-proof", "negative", ENDPOINT),
        "not an artifact of that job",
    );
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_reproductions WHERE run_id=?1",
            &run
        ),
        0
    );
    let created = ok(&t.w, &token, "swarm_reproduce", request.clone());
    assert_eq!(created["revision"], 2);
    assert_eq!(created["duplicate"], false);
    assert_eq!(
        ok(&t.w, &token, "swarm_reproduce", request)["duplicate"],
        true
    );
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_jobs WHERE run_id=?1 AND id='repro'",
            &run
        ),
        1
    );
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_worker_launches WHERE run_id=?1",
            &run
        ),
        0,
        "creating a reproducer grants no launch"
    );
    assert_eq!(
        ok(&t.w, &token, "swarm_work_here", json!({"job_id":"repro"}))["reason"],
        "reproduction_budget_unknown",
        "an unmeasured serial turn cannot bypass the explicit reproduction budget"
    );

    assert_eq!(
        ok(
            &t.w,
            &token,
            "swarm_work_here",
            json!({"job_id":"negative"})
        )["status"],
        "admitted"
    );
    ok(
        &t.w,
        &token,
        "swarm_result_here",
        json!({"job_id":"negative","summary":"Scripted denial",
        "audit_outcome":"negative","evidence":[{"id":"negative-proof","kind":"finding","content":"Scripted own-workspace request denied"}]}),
    );
    ok(
        &t.w,
        &token,
        "swarm_decide",
        json!({"job_id":"negative","decision":"accept","evidence":["negative-proof"]}),
    );
    let dispatch =
        json!({"job_id":"repro","brief":"Job repro: Independently check both task endpoints."});
    let launched = ok(&t.w, &token, "swarm_dispatch", dispatch.clone());
    assert_eq!(launched["status"], "launched", "{launched}");
    let replay = ok(&t.w, &token, "swarm_dispatch", dispatch);
    assert_eq!(replay["attempt_id"], launched["attempt_id"]);
    assert_eq!(replay["worker_run_id"], launched["worker_run_id"]);
    assert_eq!(replay["duplicate"], true);
    let charges: (i64, i64) = db(&t.w.d)
        .query_row(
            "SELECT COUNT(*),SUM(amount_milli) FROM swarm_reproduction_charges WHERE run_id=?1",
            [&run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        charges,
        (1, 5_000),
        "charge the largest actual booking window once"
    );
    let worker = launched["worker_run_id"].as_str().unwrap();
    let worker_token = member_token(&t.w.d, worker);
    for name in TOOLS {
        denied(
            &t.w,
            &worker_token,
            name,
            json!({}),
            "swarm_worker members have no tool",
        );
    }
    std::fs::write(&t.worker_gate, "open").unwrap();
    let submitted = wait_trace(
        &t.w,
        |v| v["step"] == "submitted" && v["job"] == "repro",
        "reproduction result",
        30,
    );
    assert!(submitted["error"].is_null(), "{submitted}");
    t.w.d.wait_done(worker, 30);
    let source_sha = git(&t.w.checkout, &["rev-parse", "HEAD"]);
    let mut proof = finding("repro-proof", "repro", ENDPOINT);
    proof["evidence"]
        .as_array_mut()
        .unwrap()
        .push(json!({"job_id":"repro","artifact_id":"repro-proof","endpoint":other_endpoint}));
    proof["entries"] = json!([
        entry(ENDPOINT, &source_sha, &observed),
        entry(other_endpoint, &source_sha, &observed)
    ]);
    let pending = ok(&t.w, &token, "swarm_finding_record", proof);
    assert_eq!(
        pending["status"], "candidate",
        "an exited worker and matching prose are not acceptance"
    );
    assert_eq!(pending["reproducer"]["job_id"], "repro");
    let before = ok(&t.w, &token, "swarm_report_final", json!({}));
    assert_eq!(before["entries"], json!([]));
    assert_eq!(before["coverage_matrix"]["confirmed_findings"], json!([]));
    assert!(before["coverage_matrix"]["unresolved"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["reason"] == "unconfirmed_finding"));
    ok(
        &t.w,
        &token,
        "swarm_decide",
        json!({"job_id":"repro","decision":"accept","evidence":["repro-proof"]}),
    );
    let listed = ok(&t.w, &token, "swarm_findings", json!({}));
    let kept = listed["findings"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["finding_id"] == "task-scope")
        .unwrap();
    assert_eq!(kept["status"], "confirmed");
    assert_eq!(kept["reproducer"]["spent_milli"], 5_000);
    let report = ok(&t.w, &token, "swarm_report_final", json!({}));
    assert_eq!(
        report,
        t.w.d.call("swarm.report.final", json!({"run_id":run})),
        "native report must preserve the underlying artifact exactly"
    );
    assert_eq!(report["incomplete_entries"], json!([]));
    assert_eq!(report["entries"].as_array().unwrap().len(), 2);
    for row in report["entries"].as_array().unwrap() {
        let expected = entry(row["endpoint"].as_str().unwrap(), &source_sha, &observed);
        for (field, value) in expected.as_object().unwrap() {
            assert_eq!(&row[field], value, "{row}");
        }
        assert_eq!(row["evidence"].as_array().unwrap().len(), 2);
        assert!(row["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["job_id"] == "repro"
                && e["artifact_id"] == "repro-proof"
                && e["confirming"] == true));
        assert!(row["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["job_id"] == "source"
                && e["artifact_id"] == "source-proof"
                && e["confirming"] == false));
    }
    assert_eq!(
        report["coverage_matrix"]["checked_paths"],
        json!([{"job_id":"negative","artifact_ids":["negative-proof"]}])
    );
    assert_eq!(report["coverage_matrix"]["unresolved"], json!([]));
    assert_eq!(report["coverage_matrix"]["excluded"], json!([]));
    let mut document = report.clone();
    document.as_object_mut().unwrap().remove("sha256");
    assert_eq!(
        report["sha256"],
        format!("{:x}", Sha256::digest(document.to_string().as_bytes()))
    );
    let stored: (String,i64) = db(&t.w.d).query_row("SELECT content,source_revision FROM swarm_artifacts WHERE run_id=?1 AND id='repro-proof'", [&run], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&stored.0).unwrap(), observed);
    assert_eq!(stored.1, 2);
    let probes: Vec<Value> = trace(&t.w.trace)
        .into_iter()
        .filter(|v| v["step"] == "probed")
        .collect();
    assert_eq!(probes.len(), TOOLS.len());
    assert!(probes
        .iter()
        .all(|v| v["error"].as_str().is_some_and(|s| s.contains("no tool"))));
    t.w.d.kill9();
    t.w.d.spawn();
    assert_eq!(
        ok(&t.w, &token, "swarm_report_final", json!({})),
        report,
        "recovery must not invent new report provenance"
    );
    t.w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_findings_refuse_forged_stale_and_expired_owner_identity() {
    for fault in ["generation", "lease"] {
        let w = integration_tests::ready(
            json!([{"id":"source","title":"Source","acceptance":"evidence","deps":[]}]),
        );
        let (run, director, _) = start(&w, "isolated", &format!("findings-{fault}"));
        wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
        let token = member_token(&w.d, &director);
        for name in TOOLS {
            for key in [
                "run_id",
                "id",
                "owner_token",
                "generation",
                "token",
                "revision",
                "target_id",
            ] {
                let mut forged = json!({});
                forged[key] = json!("foreign");
                denied(
                    &w,
                    &token,
                    name,
                    forged,
                    if key == "revision" || key == "target_id" {
                        "unknown argument"
                    } else {
                        "identity comes from your token"
                    },
                );
            }
            assert!(w
                .d
                .try_call(
                    "overseer.tool",
                    json!({"token":"0".repeat(32),"name":name,"arguments":{}})
                )
                .unwrap_err()
                .contains("unknown token"));
        }
        for method in [
            "swarm.finding.record",
            "swarm.finding.merge",
            "swarm.reproduce",
        ] {
            assert!(w
                .d
                .try_call(
                    method,
                    json!({"run_id":run,"generation":1,"owner_token":token})
                )
                .unwrap_err()
                .contains("fixture"));
        }
        let source = accepted_source(&w, &token);
        assert_eq!(
            ok(&w, &token, "swarm_findings", json!({}))["findings"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let mut params = vec![
            finding("source-proof", "source", ENDPOINT),
            json!({"into":"task-scope","from":["missing"]}),
            reproducer(&source, json!({"percent_milli":5_000})),
            json!({}),
            json!({}),
        ];
        // A restart/takeover can leave an old active-looking capability in
        // storage. Reads must check both owner lease and current run generation.
        db(&w.d)
            .execute(
                if fault == "generation" {
                    "UPDATE swarm_runs SET generation=generation+1 WHERE id=?1"
                } else {
                    "UPDATE swarm_director_owners SET lease_expires_ms=0 WHERE run_id=?1"
                },
                [&run],
            )
            .unwrap();
        for (name, args) in TOOLS.into_iter().zip(params.drain(..)) {
            match w.d.try_call(
                "overseer.tool",
                json!({"token":token,"name":name,"arguments":args}),
            ) {
                Ok(reply) => {
                    assert_eq!(reply["is_error"], true, "{name}: {reply}");
                    assert!(
                        reply["text"].as_str().is_some_and(
                            |s| s.contains("generation") || s.contains("lease expired")
                        ),
                        "{reply}"
                    );
                }
                Err(error) => assert!(error.contains("unknown token"), "{error}"),
            }
        }
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_reproductions WHERE run_id=?1",
                &run
            ),
            0
        );
        w.d.call("swarm.stop", json!({"run_id":run}));
    }
}

#[test]
fn native_reproduction_budget_uses_booked_draw_and_rolls_back_refused_launches() {
    for (budget, reason) in [
        (json!({"percent_milli":4_999}), "reproduction_budget"),
        (json!({"points":100_000}), "reproduction_budget_unknown"),
    ] {
        let t = finding_world(false);
        let (run, director, _) = start(&t.w, "isolated", "reproduction-refusal");
        wait_trace(&t.w, step("dispatched", "director"), "waiting director", 30);
        let token = member_token(&t.w.d, &director);
        let source = accepted_source(&t.w, &token);
        ok(&t.w, &token, "swarm_reproduce", reproducer(&source, budget));
        let before_slots = active(&t.w.d);
        let before: (i64,i64,i64,i64) = db(&t.w.d).query_row(
            "SELECT (SELECT COUNT(*) FROM shared_booking_intents), (SELECT COUNT(*) FROM shared_booking_windows), (SELECT COUNT(*) FROM shared_booking_intents WHERE slot_held=1), (SELECT COUNT(*) FROM auto_pool_claims)", [],
            |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        for _ in 0..2 {
            let decisions_before = route_decisions(&t.w.d, &run, "repro").len();
            let refused = ok(
                &t.w,
                &token,
                "swarm_dispatch",
                json!({"job_id":"repro","brief":"Job repro: Independent reproduction."}),
            );
            if reason == "reproduction_budget" {
                assert_eq!(refused["reason"], "no_eligible_route", "{refused}");
                assert!(
                    refused["decision"]["exclusions"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|e| e["reason"] == "admission_refused:reproduction_budget"),
                    "{refused}"
                );
            } else {
                assert_eq!(refused["reason"], reason, "{refused}");
                assert_eq!(
                    route_decisions(&t.w.d, &run, "repro").len(),
                    decisions_before + 1,
                    "unknown budget units remain terminal, not route retries"
                );
            }
            assert_eq!(refused["status"], "blocked");
            assert_eq!(active(&t.w.d), before_slots);
            assert_eq!(
                count(
                    &t.w.d,
                    "SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1 AND job_id='repro'",
                    &run
                ),
                0
            );
            assert_eq!(
                count(
                    &t.w.d,
                    "SELECT COUNT(*) FROM swarm_reproduction_charges WHERE run_id=?1",
                    &run
                ),
                0
            );
            let after = db(&t.w.d).query_row(
                "SELECT (SELECT COUNT(*) FROM shared_booking_intents), (SELECT COUNT(*) FROM shared_booking_windows), (SELECT COUNT(*) FROM shared_booking_intents WHERE slot_held=1), (SELECT COUNT(*) FROM auto_pool_claims)", [],
                |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?,r.get::<_,i64>(3)?))).unwrap();
            assert_eq!(
                after, before,
                "refused reproduction must roll back its temporary booking and slot"
            );
        }
        t.w.d.call("swarm.stop", json!({"run_id":run}));
    }
}

#[test]
fn native_reproduction_retry_keeps_spent_budget_across_daemon_restart() {
    let mut t = finding_world(true);
    let (run, director, _) = start(&t.w, "isolated", "reproduction-retry");
    wait_trace(&t.w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&t.w.d, &director);
    let source = accepted_source(&t.w, &token);
    ok(
        &t.w,
        &token,
        "swarm_reproduce",
        reproducer(&source, json!({"percent_milli":5_000})),
    );
    let dispatch = json!({"job_id":"repro","brief":"Job repro: Independent reproduction."});
    let first = ok(&t.w, &token, "swarm_dispatch", dispatch.clone());
    assert_eq!(first["status"], "launched", "{first}");
    assert_eq!(
        ok(&t.w, &token, "swarm_dispatch", dispatch.clone())["attempt_id"],
        first["attempt_id"]
    );
    // This test's worker is intentionally missing from the script. Opening
    // its private gate makes it fail before a result/effect, enabling retry.
    std::fs::write(&t.worker_gate, "open").unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let state: String = db(&t.w.d)
            .query_row(
                "SELECT status FROM swarm_jobs WHERE run_id=?1 AND id='repro'",
                [&run],
                |r| r.get(0),
            )
            .unwrap();
        if state == "ready" {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "failed reproducer not ready for retry: {state}"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    t.w.d.kill9();
    t.w.d.spawn();
    let refused = ok(&t.w, &token, "swarm_dispatch", dispatch);
    assert_eq!(refused["reason"], "no_eligible_route", "{refused}");
    assert!(
        refused["decision"]["exclusions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["reason"] == "admission_refused:reproduction_budget"),
        "{refused}"
    );
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1 AND job_id='repro'",
            &run
        ),
        1
    );
    let charges: (i64, i64) = db(&t.w.d)
        .query_row(
            "SELECT COUNT(*),SUM(amount_milli) FROM swarm_reproduction_charges WHERE run_id=?1",
            [&run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        charges,
        (1, 5_000),
        "replay does not recharge, and failed attempts do not erase spend"
    );
    t.w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_final_report_refuses_oversize_instead_of_returning_a_truncated_digest_document() {
    let w = integration_tests::ready(
        json!([{"id":"source","title":"Source","acceptance":"evidence","deps":[]}]),
    );
    let (run, director, _) = start(&w, "isolated", "large-native-report");
    wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&w.d, &director);
    ok(&w, &token, "swarm_work_here", json!({"job_id":"source"}));
    ok(
        &w,
        &token,
        "swarm_result_here",
        json!({"job_id":"source","summary":"Scripted reproduction",
        "evidence":[{"id":"source-proof","kind":"reproduction","content":"Explicitly scripted endpoint evidence"}]}),
    );
    ok(
        &w,
        &token,
        "swarm_decide",
        json!({"job_id":"source","decision":"accept","evidence":["source-proof"]}),
    );
    let evidence: Vec<Value> = (0..30).map(|n| json!({"job_id":"source","artifact_id":"source-proof","endpoint":format!("GET /fixture/{n}")})).collect();
    let entries: Vec<Value> = evidence
        .iter()
        .map(|e| {
            entry(
                e["endpoint"].as_str().unwrap(),
                "scripted-source",
                &json!({"fixture_observation":"observed fixture ".repeat(100)}),
            )
        })
        .collect();
    let mut record = finding("source-proof", "source", ENDPOINT);
    record["evidence"] = json!(evidence);
    record["entries"] = json!(entries);
    ok(&w, &token, "swarm_finding_record", record);
    denied(
        &w,
        &token,
        "swarm_report_final",
        json!({}),
        "32 KiB reply limit",
    );
    let full = w.d.call("swarm.report.final", json!({"run_id":run}));
    assert!(full.to_string().len() > 32 * 1024);
    assert_eq!(full["entries"].as_array().unwrap().len(), 30);
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_finding_merge_keeps_complete_fields_recorded_before_merge() {
    let w = integration_tests::ready(json!([
        {"id":"patch","title":"Patch check","acceptance":"evidence","deps":[]},
        {"id":"delete","title":"Delete check","acceptance":"evidence","deps":[]}
    ]));
    let (run, director, _) = start(&w, "isolated", "native-merge-report-fields");
    wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&w.d, &director);
    let source_sha = git(&w.checkout, &["rev-parse", "HEAD"]);
    let mut expected = Vec::new();
    for (job, id, endpoint) in [
        ("patch", "kept", ENDPOINT),
        ("delete", "duplicate", "DELETE /tasks/:id"),
    ] {
        ok(&w, &token, "swarm_work_here", json!({"job_id":job}));
        let observed =
            json!({"fixture":true,"endpoint":endpoint,"status":200,"foreign_row_changed":true});
        let artifact = format!("{job}-proof");
        ok(
            &w,
            &token,
            "swarm_result_here",
            json!({"job_id":job,"summary":"Explicitly scripted reproduction",
            "evidence":[{"id":artifact,"kind":"reproduction","content":observed.to_string()}]}),
        );
        ok(
            &w,
            &token,
            "swarm_decide",
            json!({"job_id":job,"decision":"accept","evidence":[artifact]}),
        );
        let fields = entry(endpoint, &source_sha, &observed);
        let mut record = finding(&artifact, job, endpoint);
        record["finding_id"] = json!(id);
        record["entries"] = json!([fields]);
        ok(&w, &token, "swarm_finding_record", record);
        expected.push((fields, job, artifact));
    }
    let merge = json!({"into":"kept","from":["duplicate"]});
    ok(&w, &token, "swarm_finding_merge", merge.clone());
    // No record call follows merge: all fields must survive from their
    // original findings, alongside their original endpoint artifact IDs.
    let report = ok(&w, &token, "swarm_report_final", json!({}));
    assert_eq!(report["incomplete_entries"], json!([]));
    assert_eq!(report["entries"].as_array().unwrap().len(), 2);
    for (fields, job, artifact) in expected {
        let row = report["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["endpoint"] == fields["endpoint"])
            .unwrap();
        assert_eq!(row["finding_id"], "kept");
        for (field, value) in fields.as_object().unwrap() {
            assert_eq!(&row[field], value);
        }
        assert_eq!(
            row["evidence"],
            json!([{"job_id":job,"artifact_id":artifact,"confirming":true}])
        );
    }
    ok(&w, &token, "swarm_finding_merge", merge);
    assert_eq!(
        ok(&w, &token, "swarm_report_final", json!({})),
        report,
        "merge replay must preserve the same document and digest"
    );
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_reproduction_falls_back_to_a_route_whose_actual_draw_fits_its_budget() {
    let t = finding_world(true);
    // Both accounts otherwise rank equally. Native selection breaks that tie
    // by profile ID, so make that first account's measured draw too large.
    let (expensive, fitting) = if t.ids["alpha"] < t.ids["beta"] {
        (&t.ids["alpha"], &t.ids["beta"])
    } else {
        (&t.ids["beta"], &t.ids["alpha"])
    };
    let path = t._draws.path().join("draws.json");
    let mut draws: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    draws[expensive]["upper_draw_milli"] = json!([3_000, 5_000]);
    draws[fitting]["upper_draw_milli"] = json!([2_000, 3_000]);
    std::fs::write(path, draws.to_string()).unwrap();
    let (run, director, _) = start(&t.w, "isolated", "reproduction-budget-fallback");
    wait_trace(&t.w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&t.w.d, &director);
    let source = accepted_source(&t.w, &token);
    ok(
        &t.w,
        &token,
        "swarm_reproduce",
        reproducer(&source, json!({"percent_milli":3_000})),
    );
    let slots_before = active(&t.w.d);
    let claims_before: i64 = db(&t.w.d)
        .query_row("SELECT COUNT(*) FROM auto_pool_claims", [], |r| r.get(0))
        .unwrap();
    let request =
        json!({"job_id":"repro","brief":"Job repro: Independent reproduction within its budget."});
    let launched = ok(&t.w, &token, "swarm_dispatch", request.clone());
    assert_eq!(launched["status"], "launched", "{launched}");
    assert_eq!(launched["target"], fitting.as_str());
    let decisions = route_decisions(&t.w.d, &run, "repro");
    assert_eq!(decisions.len(), 2, "{decisions:?}");
    let expensive_route = format!("{expensive}/sonnet/medium");
    assert_eq!(decisions[0]["decision"]["selected"], expensive_route);
    assert_eq!(
        decisions[1]["decision"]["selected"],
        format!("{fitting}/sonnet/medium")
    );
    assert_eq!(
        exclusion_reasons(&decisions[1])[&expensive_route],
        "admission_refused:reproduction_budget"
    );
    assert_eq!(
        active(&t.w.d),
        slots_before + 1,
        "only the fitting worker holds a new slot"
    );
    let conn = db(&t.w.d);
    let rejected_bookings: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
            [expensive],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        rejected_bookings, 0,
        "the first route's tentative booking must roll back"
    );
    let claims_after: i64 = conn
        .query_row("SELECT COUNT(*) FROM auto_pool_claims", [], |r| r.get(0))
        .unwrap();
    assert_eq!(claims_after, claims_before + 1);
    let charge: (i64, i64) = conn
        .query_row(
            "SELECT COUNT(*),SUM(amount_milli) FROM swarm_reproduction_charges WHERE run_id=?1",
            [&run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(charge, (1, 3_000));
    let booking = format!("swarm/{}", launched["attempt_id"].as_str().unwrap());
    let windows: (i64,i64,i64) = conn.query_row("SELECT COUNT(*),MIN(amount_milli),MAX(amount_milli) FROM shared_booking_windows WHERE work_unit_id=?1", [&booking], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
    assert_eq!(windows, (2, 2_000, 3_000));
    let replay = ok(&t.w, &token, "swarm_dispatch", request);
    assert_eq!(replay["attempt_id"], launched["attempt_id"]);
    assert_eq!(replay["worker_run_id"], launched["worker_run_id"]);
    assert_eq!(replay["duplicate"], true);
    assert_eq!(route_decisions(&t.w.d, &run, "repro").len(), 2);
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_attempts WHERE run_id=?1 AND job_id='repro'",
            &run
        ),
        1
    );
    assert_eq!(
        count(
            &t.w.d,
            "SELECT COUNT(*) FROM swarm_reproduction_charges WHERE run_id=?1",
            &run
        ),
        1
    );
    t.w.d.call("swarm.stop", json!({"run_id":run}));
}
