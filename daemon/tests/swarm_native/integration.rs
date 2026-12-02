use super::*;

pub(super) fn ready(jobs: Value) -> World {
    let w = world(&[("OVERSEER_SWARM_FIXTURE_API", "0")]);
    w.d.call("agents.limit.set", json!({"max_active":1}));
    w.d.call("swarm.policy.set", json!({"scope":"application","allowed_targets":["system-claude"]}));
    std::fs::write(&w.script, json!({"trace":w.trace,"gate":w.gate,
        "jobs":jobs,"dispatch":[]}).to_string()).unwrap();
    w
}

pub(super) fn call(w: &World, token: &str, name: &str, args: Value) -> Value {
    let reply = w.d.call("overseer.tool", json!({"token":token,"name":name,"arguments":args}));
    if reply["is_error"] == true { reply }
    else { serde_json::from_str(reply["text"].as_str().unwrap()).unwrap() }
}

pub(super) fn ok(w: &World, token: &str, name: &str, args: Value) -> Value {
    let reply = call(w, token, name, args);
    assert_ne!(reply["is_error"], true, "{name}: {reply}");
    reply
}

fn refused(w: &World, token: &str, args: Value, reason: &str) {
    let reply = call(w, token, "swarm_integrate", args);
    assert_eq!(reply["is_error"], true, "{reply}");
    assert!(reply["text"].as_str().unwrap().contains(reason), "{reply}");
}

pub(super) fn patch(file: &str, before: &str, after: &str) -> String {
    format!("diff --git a/{file} b/{file}\n--- a/{file}\n+++ b/{file}\n@@ -1 +1 @@\n-{before}\n+{after}\n")
}

pub(super) fn accept(w: &World, token: &str, job: &str, content: &str) {
    assert_eq!(ok(w, token, "swarm_work_here", json!({"job_id":job}))["status"], "admitted");
    let id = format!("{job}-patch");
    ok(w, token, "swarm_result_here", json!({"job_id":job,"summary":"Patch ready",
        "evidence":[{"id":id,"kind":"patch","content":content}]}));
    ok(w, token, "swarm_decide", json!({"job_id":job,"decision":"accept","evidence":[id]}));
}

pub(super) fn drain(w: &World, token: &str, run: &str) {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let inbox = ok(w, token, "swarm_inbox", json!({}));
        if count(&w.d, "SELECT COUNT(*) FROM swarm_messages WHERE run_id=?1 AND phase<>'applied'", run) == 0
            && inbox["status"] != "claimed" { break; }
        assert!(Instant::now() < deadline, "messages did not drain: {inbox}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn dependency_world() -> Driven {
    let t = driven(&["alpha"], &[("alpha",0.0)], &["system-claude","alpha"],
        &["a","c","b"], &["b"]);
    std::fs::write(&t.w.script, json!({"trace":t.w.trace,"gate":t.w.gate,
        "jobs":[
            {"id":"a","title":"Change A","acceptance":"patch A","deps":[]},
            {"id":"c","title":"Change C","acceptance":"patch C","deps":[]},
            {"id":"b","title":"Read A","acceptance":"read integrated source","deps":["a"]}
        ],"dispatch":[]}).to_string()).unwrap();
    std::fs::write(&t.w.workers, json!({"trace":t.w.trace,"gate":t.worker_gate,
        "jobs":{"b":{
            "command":"test \"$(cat a.txt)\" = 'new A' && test \"$(cat b.txt)\" = b && printf observed > dependency-observed",
            "probe":[{"tool":"swarm_grant_artifact","args":{"job_id":"b","artifact_id":"a-patch"}}],
            "evidence":[{"id":"b-proof","kind":"finding","content":"Read the pinned source"}]
        }}}).to_string()).unwrap();
    t
}

fn denied_tool(w: &World, token: &str, name: &str, args: Value, reason: &str) {
    let reply = call(w, token, name, args);
    assert_eq!(reply["is_error"], true, "{reply}");
    assert!(reply["text"].as_str().unwrap().contains(reason), "{reply}");
}

#[test]
fn native_dependency_source_grant_resumes_same_admission_and_pins_commit_across_restart() {
    let mut t = dependency_world();
    let (run, director, _) = start(&t.w, "isolated", "dependency-source");
    wait_trace(&t.w, step("dispatched","director"), "waiting director", 30);
    let token = member_token(&t.w.d, &director);
    let director_path: String = db(&t.w.d).query_row(
        "SELECT w.path FROM runs r JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?1",
        [&director], |r| r.get(0)).unwrap();
    std::fs::write(Path::new(&director_path).join("unfinished.txt"), "director work").unwrap();
    std::fs::write(t.w.checkout.join("owner.txt"), "owner work").unwrap();
    let owner_before = fingerprint(&t.w.checkout);
    let director_before = fingerprint(Path::new(&director_path));
    // A keeps its assignment revision when only unrelated C changes. Its
    // later acceptance records the newer run revision.
    ok(&t.w, &token, "swarm_revise", json!({"reason":"Clarify unrelated C","jobs":[
        {"id":"a","title":"Change A","acceptance":"patch A","deps":[]},
        {"id":"c","title":"Change C","acceptance":"patch C after clarification","deps":[]},
        {"id":"b","title":"Read A","acceptance":"read integrated source","deps":["a"]}
    ]}));
    accept(&t.w, &token, "a", &patch("a.txt","a","new A"));
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_decisions d JOIN swarm_artifacts a
        ON a.attempt_id=d.attempt_id WHERE d.run_id=?1 AND d.job_id='a'
          AND d.revision>a.source_revision", &run), 1);
    let integrated = ok(&t.w, &token, "swarm_integrate", json!({"job_id":"a","artifact_id":"a-patch"}));
    // Serial work receives a reference, including on replay, without resetting
    // the director's older, dirty worktree.
    for _ in 0..2 {
        let claim = ok(&t.w, &token, "swarm_work_here", json!({"job_id":"c"}));
        assert_eq!(claim["integration"]["commit"], integrated["commit"]);
        assert!(claim["instruction"].as_str().unwrap().contains("never reset"));
    }
    accept(&t.w, &token, "c", &patch("b.txt","b","new C"));
    let request = json!({"job_id":"b","brief":"Job b: Read and check the accepted dependency source."});
    for key in ["target_ref","repo","source_commit"] {
        let mut forged = request.clone();
        forged[key] = json!("outside");
        denied_tool(&t.w, &token, "swarm_dispatch", forged, "unknown argument");
    }
    denied_tool(&t.w, &token, "swarm_dispatch", request.clone(), "a-patch");
    let (attempt, saved): (String,String) = db(&t.w.d).query_row(
        "SELECT l.attempt_id,l.source_binding FROM swarm_worker_launches l
         WHERE l.run_id=?1 AND l.job_id='b' AND l.overseer_run_id IS NULL",
        [&run], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&saved).unwrap()["commit"], integrated["commit"]);
    denied_tool(&t.w, &token, "swarm_grant_artifact",
        json!({"job_id":"b","artifact_id":"c-patch"}), "direct-dependency");
    denied_tool(&t.w, &token, "swarm_grant_artifact",
        json!({"job_id":"b","artifact_id":"a-patch","target_id":"other"}), "unknown argument");
    let mut changed = request.clone();
    changed["brief"] = json!("Job b: changed scope");
    denied_tool(&t.w, &token, "swarm_dispatch", changed, "saved request");
    t.w.d.kill9();
    t.w.d.spawn();
    // A later acknowledged patch is not silently added to the blocked launch.
    let later = ok(&t.w, &token, "swarm_integrate", json!({"job_id":"c","artifact_id":"c-patch"}));
    assert_ne!(later["commit"], integrated["commit"]);
    let grant = ok(&t.w, &token, "swarm_grant_artifact", json!({"job_id":"b","artifact_id":"a-patch"}));
    assert_eq!(grant["target_id"], t.ids["alpha"]);
    assert_eq!(ok(&t.w, &token, "swarm_grant_artifact",
        json!({"job_id":"b","artifact_id":"a-patch"}))["duplicate"], true);
    let launched = ok(&t.w, &token, "swarm_dispatch", request.clone());
    assert_eq!(launched["status"], "launched", "{launched}");
    assert_eq!(launched["attempt_id"], attempt);
    let worker = launched["worker_run_id"].as_str().unwrap();
    let (fork, path): (String,String) = db(&t.w.d).query_row(
        "SELECT t.fork_commit,w.path FROM runs r JOIN tasks t ON t.id=r.task_id
         JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?1",
        [worker], |r| Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(fork, integrated["commit"]);
    assert_eq!(git(Path::new(&path), &["rev-parse","HEAD"]), fork);
    assert_eq!(std::fs::read_to_string(Path::new(&path).join("a.txt")).unwrap(), "new A\n");
    assert_eq!(std::fs::read_to_string(Path::new(&path).join("b.txt")).unwrap(), "b\n");
    let replay = ok(&t.w, &token, "swarm_dispatch", request.clone());
    assert_eq!(replay["worker_run_id"], launched["worker_run_id"]);
    assert_eq!(replay["duplicate"], true);
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_admissions WHERE run_id=?1 AND job_id='b'", &run), 1);
    assert_eq!(fingerprint(&t.w.checkout), owner_before);
    assert_eq!(fingerprint(Path::new(&director_path)), director_before);
    git(&t.w.checkout, &["add","owner.txt"]);
    git(&t.w.checkout, &["commit","-qm","owner advanced after worker launch"]);
    assert_eq!(ok(&t.w, &token, "swarm_dispatch", request)["worker_run_id"], launched["worker_run_id"]);
    std::fs::write(&t.worker_gate, "open").unwrap();
    let observed = wait_trace(&t.w, |e| e["step"]=="ran" && e["job"]=="b", "worker reads dependency", 20);
    assert_eq!(observed["status"], 0, "{observed}");
    assert_eq!(std::fs::read_to_string(Path::new(&path).join("dependency-observed")).unwrap(), "observed");
    let probe = wait_trace(&t.w, |e| e["step"]=="probed" && e["tool"]=="swarm_grant_artifact",
        "worker cannot grant", 20);
    assert!(probe["error"].as_str().is_some_and(|e| e.contains("no tool")), "{probe}");
    t.w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_dependency_source_rejects_unrelated_cumulative_context_and_revoked_grants() {
    let t = dependency_world();
    let (run,director,_) = start(&t.w, "isolated", "dependency-denials");
    wait_trace(&t.w, step("dispatched","director"), "waiting director", 30);
    let token = member_token(&t.w.d, &director);
    for (job,file,before,after) in [("a","a.txt","a","new A"),("c","b.txt","b","new C")] {
        accept(&t.w, &token, job, &patch(file,before,after));
        ok(&t.w, &token, "swarm_integrate", json!({"job_id":job,"artifact_id":format!("{job}-patch")}));
    }
    let request = json!({"job_id":"b","brief":"Job b: Read the accepted dependency source."});
    denied_tool(&t.w, &token, "swarm_dispatch", request.clone(), "a-patch");
    ok(&t.w, &token, "swarm_grant_artifact", json!({"job_id":"b","artifact_id":"a-patch"}));
    denied_tool(&t.w, &token, "swarm_dispatch", request.clone(), "c-patch");
    denied_tool(&t.w, &token, "swarm_grant_artifact",
        json!({"job_id":"b","artifact_id":"c-patch"}), "direct-dependency");
    // Inject the durable revocation a prior owner action would leave. The normal
    // native path cannot restore it, even when an older grant already exists.
    db(&t.w.d).execute(
        "INSERT INTO swarm_artifact_revocations(run_id,artifact_id,target_id,created_ms)
         VALUES(?1,'a-patch',?2,1)", rusqlite::params![run,t.ids["alpha"]]).unwrap();
    denied_tool(&t.w, &token, "swarm_grant_artifact",
        json!({"job_id":"b","artifact_id":"a-patch"}), "revoked");
    denied_tool(&t.w, &token, "swarm_dispatch", request, "a-patch");
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_worker_launches WHERE run_id=?1 AND overseer_run_id IS NOT NULL", &run), 0);
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_admissions WHERE run_id=?1 AND job_id='b'", &run), 1);
    t.w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn grant_blocked_dependency_admissions_retire_on_replan_and_stop_across_restart() {
    let mut t = dependency_world();
    let (run,director,_) = start(&t.w, "isolated", "dependency-cancellation");
    wait_trace(&t.w, step("dispatched","director"), "waiting director", 30);
    let token = member_token(&t.w.d, &director);
    accept(&t.w, &token, "a", &patch("a.txt","a","new A"));
    ok(&t.w, &token, "swarm_integrate", json!({"job_id":"a","artifact_id":"a-patch"}));
    let request = json!({"job_id":"b","brief":"Job b: Read the accepted dependency source."});
    denied_tool(&t.w, &token, "swarm_dispatch", request.clone(), "a-patch");
    ok(&t.w, &token, "swarm_revise", json!({"reason":"Clarify the dependent check","jobs":[
        {"id":"a","title":"Change A","acceptance":"patch A","deps":[]},
        {"id":"c","title":"Change C","acceptance":"patch C","deps":[]},
        {"id":"b","title":"Read A again","acceptance":"read integrated source","deps":["a"]}
    ]}));
    let retired = "SELECT COUNT(*) FROM swarm_attempts a JOIN swarm_worker_launches l ON l.attempt_id=a.id
        JOIN shared_booking_intents b ON b.work_unit_id='swarm/'||a.id
        WHERE a.run_id=?1 AND a.job_id='b' AND a.status='finished'
          AND l.overseer_run_id IS NULL AND l.launch_phase='reserved' AND l.source_binding IS NOT NULL
          AND b.phase='released' AND b.slot_held=0 AND b.writer_held=0 AND b.effects_claimed_ms IS NULL";
    assert_eq!(count(&t.w.d, retired, &run), 1);
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_jobs WHERE run_id=?1 AND id='b' AND status='ready'", &run), 1);
    t.w.d.kill9();
    t.w.d.spawn();
    assert_eq!(count(&t.w.d, retired, &run), 1);
    denied_tool(&t.w, &token, "swarm_dispatch", request, "a-patch");
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_admissions WHERE run_id=?1 AND job_id='b'", &run), 2);
    t.w.d.call("swarm.stop", json!({"run_id":run}));
    assert_eq!(count(&t.w.d, retired, &run), 2);
    let deadline = Instant::now() + Duration::from_secs(15);
    while count(&t.w.d, "SELECT COUNT(*) FROM swarm_runs WHERE id=?1 AND status='stopped'", &run) == 0 {
        assert!(Instant::now() < deadline, "Stop did not finish after retiring unlaunched workers");
        std::thread::sleep(Duration::from_millis(100));
    }
    t.w.d.kill9();
    t.w.d.spawn();
    t.w.d.call("swarm.stop", json!({"run_id":run}));
    assert_eq!(count(&t.w.d, retired, &run), 2);
    assert_eq!(count(&t.w.d, "SELECT COUNT(*) FROM swarm_worker_launches WHERE run_id=?1 AND overseer_run_id IS NOT NULL", &run), 0);
}

#[test]
fn native_integration_preserves_source_and_replays_after_restart_without_claiming_verification() {
    let mut w = ready(json!([
        {"id":"a","title":"Change A","acceptance":"patch A","deps":[]},
        {"id":"b","title":"Change B","acceptance":"patch B","deps":["a"]}
    ]));
    super::serial_audit_tests::enable_completion_audio(&w);
    // Dirty/untracked owner work remains outside the integration branch.
    std::fs::write(w.checkout.join("owner.txt"), "unfinished owner work\n").unwrap();
    std::fs::write(w.checkout.join("b.txt"), "owner edit\n").unwrap();
    let source_head = git(&w.checkout, &["rev-parse","HEAD"]);
    let dirty = git(&w.checkout, &["status","--porcelain=v1"]);
    let (run, director, _) = start(&w, "isolated", "native-integration");
    wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&w.d, &director);
    let request = json!({"job_id":"a","artifact_id":"a-patch"});
    refused(&w, &token, request.clone(), "not accepted");
    accept(&w, &token, "a", &patch("a.txt","a","new A"));
    for key in ["repo","base_revision","run_id"] {
        let mut forged = request.clone();
        forged[key] = json!("outside");
        let reply = call(&w, &token, "swarm_integrate", forged);
        assert_eq!(reply["is_error"], true, "{reply}");
    }
    refused(&w, &token, json!({"job_id":"a","artifact_id":"other-run-patch"}), "missing patch artifact");
    let first = ok(&w, &token, "swarm_integrate", request.clone());
    let workspace = PathBuf::from(first["workspace_path"].as_str().unwrap());
    assert!(workspace.starts_with(std::fs::canonicalize(w.d.home.path()).unwrap()));
    assert_eq!(std::fs::read_to_string(workspace.join("a.txt")).unwrap(), "new A\n");
    assert_eq!(std::fs::read_to_string(workspace.join("b.txt")).unwrap(), "b\n");
    assert!(!workspace.join("owner.txt").exists());
    assert_eq!(ok(&w, &token, "swarm_integrate", request.clone())["duplicate"], true);
    w.d.kill9(); w.d.spawn();
    let replay = ok(&w, &token, "swarm_integrate", request.clone());
    assert_eq!(replay["commit"], first["commit"]);
    assert_eq!(replay["duplicate"], true);
    accept(&w, &token, "b", &patch("b.txt","b","new B"));
    let second = ok(&w, &token, "swarm_integrate", json!({"job_id":"b","artifact_id":"b-patch"}));
    assert_ne!(first["commit"], second["commit"]);
    let status = ok(&w, &token, "swarm_status", json!({}));
    assert_eq!(status["integration"]["commit"], second["commit"]);
    assert_eq!(status["integration"]["workspace_path"], second["workspace_path"]);
    assert_eq!(status["repositories"][0]["source_commit"], source_head);
    assert_eq!(git(&w.checkout, &["rev-parse","HEAD"]), source_head);
    assert_eq!(git(&w.checkout, &["status","--porcelain=v1"]), dirty);
    assert_eq!(std::fs::read_to_string(w.checkout.join("b.txt")).unwrap(), "owner edit\n");
    assert_eq!(std::fs::read_to_string(workspace.join("b.txt")).unwrap(), "new B\n");
    drain(&w, &token, &run);
    let completion = call(&w, &token, "swarm_complete", json!({
        "summary":"Both patches combined","verification":"director claims all passed",
        "checks":[{"job_id":"a","outcome":"passed","evidence":["a-patch"]},
            {"job_id":"b","outcome":"passed","evidence":["b-patch"]}]
    }));
    assert_eq!(completion["is_error"], true, "{completion}");
    assert!(completion["text"].as_str().unwrap().contains("verification"), "{completion}");
    super::serial_audit_tests::assert_no_completion_audio(&w);
    assert_ne!(w.d.call("swarm.get", json!({"id":run}))["status"], "completed");
    // A duplicate can recover its recorded commit even if the source advances.
    git(&w.checkout, &["add","owner.txt"]);
    git(&w.checkout, &["commit","-qm","owner advanced source"]);
    assert_eq!(ok(&w, &token, "swarm_integrate", request)["commit"], first["commit"]);
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_integrated_artifacts WHERE run_id=?1", &run), 2);
    w.d.call("swarm.stop", json!({"run_id":run}));
    assert_eq!(call(&w, &token, "swarm_integrate", json!({"job_id":"b","artifact_id":"b-patch"}))["is_error"], true);
}

#[test]
fn native_integration_refuses_audit_pause_and_ambiguous_repository_scope() {
    for permission in ["none","isolated"] {
        let w = ready(json!([{"id":"a","title":"A","acceptance":"patch","deps":[]}]));
        let other = repo(&w.dir.path().join("other"));
        let mut params = start_params(&w, permission);
        if permission == "isolated" { params["repositories"] = json!([w.checkout,other]); }
        let back = w.d.call("swarm.start", params.clone());
        params["request_id"] = json!(format!("scope-{permission}"));
        params["confirm_readback_sha256"] = back["readback_sha256"].clone();
        let started = w.d.call("swarm.start", params);
        let run = started["run"]["id"].as_str().unwrap();
        let director = started["director"]["overseer_run_id"].as_str().unwrap();
        wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
        let token = member_token(&w.d, director);
        let args = json!({"job_id":"a","artifact_id":"a-patch"});
        refused(&w, &token, args.clone(), if permission == "none" {
            "source changes are not permitted"
        } else { "exactly one approved repository" });
        w.d.call("swarm.pause", json!({"run_id":run,"generation":1,"revision":1}));
        refused(&w, &token, args, "cannot integrate");
        assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_integrations WHERE run_id=?1", run), 0);
        w.d.call("swarm.stop", json!({"run_id":run}));
    }
}

#[test]
fn native_integration_preserves_conflicts_and_checks_rename_ownership_from_git() {
    let w = ready(json!([
        {"id":"a","title":"A","acceptance":"first patch","deps":[]},
        {"id":"b","title":"B","acceptance":"second patch","deps":[]},
        {"id":"rename","title":"Rename","acceptance":"rename patch","deps":[]},
        {"id":"owner","title":"Owned file","acceptance":"owned result","deps":[],
         "resource_claims":[{"resource":"b.txt","mode":"write"}]}
    ]));
    let (run, director, _) = start(&w, "isolated", "native-integration-conflict");
    wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&w.d, &director);
    accept(&w, &token, "a", &patch("a.txt","a","first"));
    let first = ok(&w, &token, "swarm_integrate", json!({"job_id":"a","artifact_id":"a-patch"}));
    accept(&w, &token, "b", &patch("a.txt","a","conflicting"));
    let conflict = call(&w, &token, "swarm_integrate", json!({"job_id":"b","artifact_id":"b-patch"}));
    assert_eq!(conflict["is_error"], true, "{conflict}");
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_artifacts WHERE run_id=?1 AND kind='patch'", &run), 2);
    let workspace = Path::new(first["workspace_path"].as_str().unwrap());
    assert_eq!(git(workspace, &["rev-parse","HEAD"]), first["commit"].as_str().unwrap());
    assert_eq!(git(workspace, &["status","--porcelain=v1"]), "");
    // No ---/+++ headers: the prior parser missed this ownership violation.
    accept(&w, &token, "rename",
        "diff --git a/b.txt b/moved.txt\nsimilarity index 100%\nrename from b.txt\nrename to moved.txt\n");
    refused(&w, &token, json!({"job_id":"rename","artifact_id":"rename-patch"}), "which job owner owns");
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_integration_intents WHERE run_id=?1", &run), 0);
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_integrated_artifacts WHERE run_id=?1", &run), 1);
    assert_eq!(git(workspace, &["status","--porcelain=v1"]), "");
    assert!(workspace.join("b.txt").exists());
    assert!(!workspace.join("moved.txt").exists());
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn native_integration_checks_binary_manifest_and_quoted_path_ownership() {
    let quoted = "owned\"file.txt";
    let w = ready(json!([
        {"id":"binary","title":"Binary change","acceptance":"patch","deps":[]},
        {"id":"quoted","title":"Quoted change","acceptance":"patch","deps":[]},
        {"id":"owner","title":"Own quoted path","acceptance":"owned result","deps":[],
         "resource_claims":[{"resource":quoted,"mode":"write"}]}
    ]));
    std::fs::write(w.checkout.join("Cargo.lock"), b"old\0lock\n").unwrap();
    std::fs::write(w.checkout.join(quoted), "before\n").unwrap();
    git(&w.checkout, &["add","."]);
    git(&w.checkout, &["commit","-qm","extra path fixtures"]);
    std::fs::write(w.checkout.join("Cargo.lock"), b"new\0lock\n").unwrap();
    // Binary patch blocks require their final blank line; the common git()
    // helper trims output and is appropriate only for ordinary text diffs.
    let output = std::process::Command::new("git").current_dir(&w.checkout)
        .args(["diff","--binary","--","Cargo.lock"]).output().unwrap();
    assert!(output.status.success());
    let binary = String::from_utf8(output.stdout).unwrap();
    assert!(binary.contains("GIT binary patch"));
    std::fs::write(w.checkout.join("Cargo.lock"), b"old\0lock\n").unwrap();
    std::fs::write(w.checkout.join(quoted), "after\n").unwrap();
    let quoted_patch = format!("{}\n", git(&w.checkout, &["diff","--",quoted]));
    assert!(quoted_patch.contains("+++ \"b/"));
    std::fs::write(w.checkout.join(quoted), "before\n").unwrap();
    let (run, director, _) = start(&w, "isolated", "native-integration-paths");
    wait_trace(&w, step("dispatched", "director"), "waiting director", 30);
    let token = member_token(&w.d, &director);
    accept(&w, &token, "binary", &binary);
    refused(&w, &token, json!({"job_id":"binary","artifact_id":"binary-patch"}), "shared dependency file");
    accept(&w, &token, "quoted", &quoted_patch);
    refused(&w, &token, json!({"job_id":"quoted","artifact_id":"quoted-patch"}), "which job owner owns");
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_integration_intents WHERE run_id=?1", &run), 0);
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_integrated_artifacts WHERE run_id=?1", &run), 0);
    assert_eq!(git(&w.checkout, &["status","--porcelain=v1"]), "");
    w.d.call("swarm.stop", json!({"run_id":run}));
}
