//! Deterministic Claude lifecycle fixtures. No provider/model qualification.
use super::integration_tests::{call, ok, ready};
use super::*;

fn tool(name: &str, args: Value) -> Value {
    json!({"name":name,"args":args})
}
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}
fn prepared(write_work: bool, write_review: bool) -> World {
    let w = ready(json!([]));
    let work = w.dir.path().join("work-exit");
    let review = w.dir.path().join("review-start");
    let final_exit = w.dir.path().join("review-exit");
    std::fs::write(&w.script,json!({"trace":w.trace,"turn_counter":w.dir.path().join("turn-count"),
        "jobs":[{"id":"a","title":"Audit source","acceptance":"evidence without changes","deps":[]}],
        "serial_audit":[
            {"tools":[tool("swarm_work_here",json!({"job_id":"a"})),
                tool("swarm_result_here",json!({"job_id":"a","summary":"Inspected source","audit_outcome":"negative",
                    "evidence":[{"id":"audit-proof","kind":"finding","content":"No defect found"}]}))],
             "after_tools_gate":work,"write_after":if write_work {json!("a.txt")}else{Value::Null}},
            {"start_gate":review,"tools":[json!({"name":"swarm_inbox","inbox_until":"result"}),
                tool("swarm_decide",json!({"job_id":"a","decision":"accept","evidence":["audit-proof"]})),
                json!({"name":"swarm_inbox","inbox_until":"idle"}),
                tool("swarm_complete",json!({"summary":"Audit complete","verification":"Inspected pinned source",
                    "checks":[{"job_id":"a","outcome":"passed","evidence":["audit-proof"]}]}))],
             "after_tools_gate":final_exit,"write_after":if write_review {json!("a.txt")}else{Value::Null}}
        ]}).to_string()).unwrap();
    w
}
fn release(w: &World, gate: &str) {
    std::fs::write(w.dir.path().join(gate), "go").unwrap();
}
fn at_tool(w: &World, turn: i64, name: &str) -> Value {
    wait_trace(
        w,
        |t| t["step"] == "audit_tool" && t["turn"] == turn && t["name"] == name,
        name,
        30,
    )
}
fn wait_state(w: &World, run: &str, expected: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let state = w.d.call("swarm.get", json!({"id":run}));
        if state["status"] == expected {
            return state;
        }
        assert!(Instant::now() < deadline, "wanted {expected}: {state}");
        std::thread::sleep(Duration::from_millis(100));
    }
}
fn assert_review_inbox_applied(w: &World, run: &str) {
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_director_turn_messages t
        JOIN swarm_messages m ON m.seq=t.seq WHERE m.run_id=?1 AND m.kind='result'",
            run
        ),
        1,
        "the result must be reviewed before acknowledging its first delivery"
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_messages
        WHERE run_id=?1 AND kind='result' AND phase='applied'",
            run
        ),
        1
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_messages
        WHERE run_id=?1 AND recipient='director' AND phase!='applied'",
            run
        ),
        0
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_director_turns
        WHERE run_id=?1 AND (status='active' OR pending_review_count>0)",
            run
        ),
        0
    );
    let state = w.d.call("swarm.get", json!({"id":run}));
    assert_eq!(state["registered_attempts"], 0);
    assert_eq!(state["status"], "running");
    assert!(state["no_progress_turns"].as_i64().unwrap() < 2, "{state}");
}

fn generation(w: &World, director: &str) -> i64 {
    db(&w.d)
        .query_row(
            "SELECT process_generation FROM runs WHERE id=?1",
            [director],
            |r| r.get(0),
        )
        .unwrap()
}
fn route(w: &World, director: &str) -> (String, String, Option<String>, Option<String>, String) {
    db(&w.d)
        .query_row(
            "SELECT harness,profile_id,model,effort,native_id FROM runs WHERE id=?1",
            [director],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap()
}
fn audit_turn(w: &World, turn: i64) -> Value {
    wait_trace(
        w,
        |t| t["step"] == "audit_turn" && t["turn"] == turn,
        "audit physical turn",
        30,
    )
}

pub(super) fn enable_completion_audio(w: &World) {
    let pack = w.dir.path().join("audio-pack");
    std::fs::create_dir_all(&pack).unwrap();
    let keys = ["agent_started", "agent_complete", "agent_permission_required", "agent_reply_required",
        "agent_sign_in_required", "agent_cannot_continue", "agent_failed", "agent_stopped_unexpectedly",
        "agents_need_attention", "swarm_initiated", "swarm_complete", "swarm_needs_attention"];
    let mut lines = serde_json::Map::new();
    for key in keys {
        let file = format!("{key}.wav");
        std::fs::write(pack.join(&file), b"RIFFsynthetic").unwrap();
        lines.insert(key.into(), json!(file));
    }
    std::fs::write(pack.join("audio-pack.json"), json!({"schema":1,"id":"audit-audio",
        "label":"Audit audio","lines":lines}).to_string()).unwrap();
    assert_eq!(w.d.call("audio.pack.select", json!({"source":"folder","path":pack}))["valid"], true);
    w.d.call("audio.set", json!({"enabled":true}));
}

pub(super) fn assert_no_completion_audio(w: &World) {
    std::thread::sleep(Duration::from_millis(300));
    let audio = std::fs::read_to_string(w.dir.path().join("audio.log")).unwrap_or_default();
    assert!(!audio.lines().any(|line| matches!(line, "folder:swarm_complete" | "folder:agent_complete")), "{audio}");
}

/// A serial audit the daemon cannot continue waits on the owner's Stop: one whole-Swarm line and
/// no agent line (AC-286). Returns the capture so the caller can check Stop adds nothing.
fn assert_one_swarm_need(w: &World) -> String {
    let path = w.dir.path().join("audio.log");
    let read = || std::fs::read_to_string(&path).unwrap_or_default();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !read().lines().any(|line| line == "folder:swarm_needs_attention") {
        assert!(Instant::now() < deadline, "the stalled audit played no Swarm line: {}", read());
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(1200));
    let audio = read();
    assert_eq!(audio.lines().filter(|line| *line == "folder:swarm_needs_attention").count(), 1, "{audio}");
    for key in ["agent_permission_required", "agent_reply_required", "agent_sign_in_required",
        "agent_cannot_continue", "agent_failed", "agent_stopped_unexpectedly", "agents_need_attention"] {
        assert!(!audio.lines().any(|line| line == format!("folder:{key}")), "{key}: {audio}");
    }
    audio
}

fn assert_stop_plays_nothing_more(w: &World, before: &str) {
    std::thread::sleep(Duration::from_millis(800));
    let after = std::fs::read_to_string(w.dir.path().join("audio.log")).unwrap_or_default();
    assert_eq!(after, before, "Stop plays nothing more");
}

#[test]
fn claude_audit_yields_restarts_and_checks_final_review_before_completion() {
    let mut w = prepared(false, false);
    enable_completion_audio(&w);
    let captured = || std::fs::read_to_string(w.dir.path().join("audio.log")).unwrap_or_default();
    let (run, director, back) = start(&w, "none", "audit-yield");
    assert_eq!(back["readback"]["director"]["permission_mode"], "plan");
    assert_eq!(
        at_tool(&w, 1, "swarm_result_here")["reply"]["status"],
        "awaiting_exit"
    );
    let selected = route(&w, &director);
    let token = member_token(&w.d, &director);
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_audit_checks WHERE run_id=?1",
            &run
        ),
        0
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
            &run
        ),
        0
    );
    assert_eq!(
        active(&w.d),
        1,
        "one director slot, even between physical turns"
    );
    w.d.kill9();
    w.d.spawn();
    assert_eq!(
        generation(&w, &director),
        1,
        "restart cannot repeat the work turn"
    );
    release(&w, "work-exit");
    let resumed = audit_turn(&w, 2);
    assert_eq!(resumed["resume"], true);
    assert_eq!(resumed["permission_mode"], "plan");
    for tool in [
        "Agent",
        "Task",
        "Edit",
        "Write",
        "MultiEdit",
        "NotebookEdit",
    ] {
        assert!(
            resumed["denied"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t == tool),
            "{resumed}"
        );
    }
    assert_eq!(
        route(&w, &director),
        selected,
        "same harness/account/model/effort/native session"
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_audit_checks WHERE run_id=?1 AND outcome='clean'",
            &run
        ),
        1
    );
    // The old attempt cannot submit another result in the review generation.
    let stale = call(
        &w,
        &token,
        "swarm_result_here",
        json!({"job_id":"a","summary":"late result",
        "evidence":[{"id":"late","kind":"finding","content":"must refuse"}]}),
    );
    assert_eq!(stale["is_error"], true, "{stale}");
    w.d.kill9();
    w.d.spawn();
    assert_eq!(generation(&w, &director), 2);
    release(&w, "review-start");
    let final_request = at_tool(&w, 2, "swarm_complete");
    assert_eq!(
        final_request["reply"]["status"], "awaiting_exit",
        "{final_request}"
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
            &run
        ),
        0,
        "a model's review does not prove that its process stopped writing"
    );
    assert_review_inbox_applied(&w, &run);
    assert!(!captured().contains("folder:swarm_complete"), "review intent is not verified completion");
    release(&w, "review-exit");
    wait_state(&w, &run, "completed");
    let deadline = Instant::now() + Duration::from_secs(5);
    while !captured().contains("folder:swarm_complete") {
        assert!(Instant::now() < deadline, "final audit exit did not announce: {}", captured());
        std::thread::sleep(Duration::from_millis(25));
    }
    let audio = captured();
    assert_eq!(audio.lines().filter(|line| *line == "folder:swarm_complete").count(), 1, "{audio}");
    assert!(!audio.lines().any(|line| line == "folder:agent_complete"), "{audio}");
    // Its director exits between turns and the daemon restarts it: recovery, never a Swarm need.
    assert!(!audio.lines().any(|line| line == "folder:swarm_needs_attention"), "{audio}");
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
            &run
        ),
        1
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_serial_audit_turns WHERE run_id=?1",
            &run
        ),
        2
    );
    assert_eq!(
        std::fs::read_to_string(w.dir.path().join("turn-count")).unwrap(),
        "2"
    );
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_worker_launches WHERE run_id=?1",
            &run
        ),
        0
    );
    assert_eq!(
        ok(&w, &token, "swarm_status", json!({}))["status"],
        "completed"
    );
}

#[test]
fn claude_audit_rejects_source_writes_after_submission_and_after_final_review() {
    for final_review in [false, true] {
        let w = prepared(!final_review, final_review);
        enable_completion_audio(&w);
        let (run, director, _) = start(&w, "none", "audit-late-write");
        at_tool(&w, 1, "swarm_result_here");
        release(&w, "work-exit");
        if final_review {
            audit_turn(&w, 2);
            release(&w, "review-start");
            let final_request = at_tool(&w, 2, "swarm_complete");
            assert_eq!(
                final_request["reply"]["status"], "awaiting_exit",
                "{final_request}"
            );
            assert_review_inbox_applied(&w, &run);
            release(&w, "review-exit");
        }
        let state = wait_state(&w, &run, "stalled");
        assert_eq!(
            state["stall_reason"],
            "serial_audit_reconciliation_required"
        );
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
                &run
            ),
            0
        );
        assert_eq!(generation(&w, &director), if final_review { 2 } else { 1 });
        let reason: String = db(&w.d)
            .query_row(
                "SELECT reason FROM swarm_serial_audit_turns WHERE run_id=?1
            AND state='blocked'",
                [&run],
                |r| r.get(0),
            )
            .unwrap();
        assert!(reason.contains("audit_source_changed"), "{reason}");
        assert_no_completion_audio(&w);
        w.d.call("swarm.stop", json!({"run_id":run}));
    }
}

#[test]
fn claude_audit_review_exit_without_a_claim_or_valid_completion_stalls() {
    for invalid_completion in [false, true] {
        let w = prepared(false, false);
        enable_completion_audio(&w);
        let mut script: Value =
            serde_json::from_str(&std::fs::read_to_string(&w.script).unwrap()).unwrap();
        // Empty review exits successfully. Rejected completion makes the
        // fixture fail. Neither creates a current-generation source receipt.
        let tools = if invalid_completion {
            json!([tool(
                "swarm_complete",
                json!({"summary":"Too early","verification":"Not reviewed",
                "checks":[{"job_id":"a","outcome":"passed","evidence":["audit-proof"]}]})
            )])
        } else {
            json!([])
        };
        script["serial_audit"][1] =
            json!({"start_gate":w.dir.path().join("review-start"),"tools":tools});
        std::fs::write(&w.script, script.to_string()).unwrap();
        let (run, director, _) = start(&w, "none", "audit-review-exit");
        at_tool(&w, 1, "swarm_result_here");
        release(&w, "work-exit");
        audit_turn(&w, 2);
        release(&w, "review-start");
        if invalid_completion {
            let refused = at_tool(&w, 2, "swarm_complete");
            assert!(refused["reply"]["error"].is_string(), "{refused}");
        }
        let state = wait_state(&w, &run, "stalled");
        assert_eq!(
            state["stall_reason"],
            "serial_audit_reconciliation_required"
        );
        let reason: String = db(&w.d)
            .query_row(
                "SELECT reason FROM swarm_serial_audit_turns WHERE run_id=?1 AND state='blocked'",
                [&run],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            reason.contains(
                "review generation 2 ended without a new claim or valid completion request"
            ),
            "{reason}"
        );
        assert_eq!(generation(&w, &director), 2);
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_serial_audit_turns WHERE run_id=?1",
                &run
            ),
            1
        );
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
                &run
            ),
            0
        );
        assert_eq!(
            std::fs::read_to_string(w.dir.path().join("turn-count")).unwrap(),
            "2"
        );
        assert_no_completion_audio(&w);
        let heard = assert_one_swarm_need(&w);
        w.d.call("swarm.stop", json!({"run_id":run}));
        assert_stop_plays_nothing_more(&w, &heard);
    }
}

#[test]
fn claude_audit_pause_then_stop_never_launches_the_review_turn() {
    let mut w = prepared(false, false);
    let (run, director, _) = start(&w, "none", "audit-stop");
    at_tool(&w, 1, "swarm_result_here");
    w.d.call(
        "swarm.pause",
        json!({"run_id":run,"generation":1,"revision":1}),
    );
    release(&w, "work-exit");
    w.d.wait_status(&director, |s| s == "completed", 15);
    let deadline = Instant::now() + Duration::from_secs(10);
    while count(
        &w.d,
        "SELECT COUNT(*) FROM swarm_audit_checks WHERE run_id=?1",
        &run,
    ) == 0
    {
        assert!(
            Instant::now() < deadline,
            "source check was not recorded while paused"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    w.d.kill9();
    w.d.spawn();
    assert_eq!(generation(&w, &director), 1);
    w.d.call("swarm.stop", json!({"run_id":run}));
    wait_state(&w, &run, "stopped");
    assert_eq!(generation(&w, &director), 1);
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
            &run
        ),
        0
    );
}

#[test]
fn claude_audit_known_quota_exhaustion_blocks_the_review_turn() {
    let mut w = prepared(false, false);
    enable_completion_audio(&w);
    let (run, director, _) = start(&w, "none", "audit-quota-handoff");
    at_tool(&w, 1, "swarm_result_here");
    w.d.call(
        "swarm.pause",
        json!({"run_id":run,"generation":1,"revision":1}),
    );
    release(&w, "work-exit");
    w.d.wait_status(&director, |s| s == "completed", 15);
    let deadline = Instant::now() + Duration::from_secs(10);
    while count(
        &w.d,
        "SELECT COUNT(*) FROM swarm_audit_checks WHERE run_id=?1 AND outcome='clean'",
        &run,
    ) == 0
    {
        assert!(Instant::now() < deadline, "source receipt was not recorded while paused");
        std::thread::sleep(Duration::from_millis(100));
    }

    let profile = route(&w, &director).1;
    let now = now_ms();
    let conn = db(&w.d);
    conn.execute(
        "INSERT INTO events(ts,kind,source,confidence,payload) VALUES(?1,'quota_observed','fixture','exact','{}')",
        [now],
    )
    .unwrap();
    let seq = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO auto_quota_observations(event_seq,pool_id,source,observed_ms,snapshot) VALUES(?1,?2,'fixture/structured',?3,?4)",
        rusqlite::params![seq,profile,now,json!({"ordinary_usage_allowed":false,"observed_ms":now,"expires_ms":now+60000,"windows":[]}).to_string()],
    )
    .unwrap();

    w.d.call(
        "swarm.resume",
        json!({"run_id":run,"generation":1,"revision":1}),
    );
    let blocked = wait_state(&w, &run, "stalled");
    assert_eq!(blocked["stall_reason"], "serial_audit_reconciliation_required");
    let reason: String = db(&w.d)
        .query_row(
            "SELECT reason FROM swarm_serial_audit_turns WHERE run_id=?1 AND process_generation=1",
            [&run],
            |r| r.get(0),
        )
        .unwrap();
    assert!(reason.contains("account_exhausted"), "{reason}");
    assert_eq!(generation(&w, &director), 1);
    assert_eq!(std::fs::read_to_string(w.dir.path().join("turn-count")).unwrap(), "1");
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_serial_audit_turns WHERE run_id=?1", &run), 1);
    let heard = assert_one_swarm_need(&w);
    w.d.call("swarm.stop", json!({"run_id":run}));
    wait_state(&w, &run, "stopped");
    assert_stop_plays_nothing_more(&w, &heard);
}

#[test]
fn claude_audit_expired_run_deadline_stops_before_the_review_turn() {
    let mut w = prepared(false, false);
    let (run, director, _) = start(&w, "none", "audit-deadline-handoff");
    at_tool(&w, 1, "swarm_result_here");
    w.d.call(
        "swarm.pause",
        json!({"run_id":run,"generation":1,"revision":1}),
    );
    release(&w, "work-exit");
    w.d.wait_status(&director, |s| s == "completed", 15);
    let deadline = Instant::now() + Duration::from_secs(10);
    while count(
        &w.d,
        "SELECT COUNT(*) FROM swarm_audit_checks WHERE run_id=?1 AND outcome='clean'",
        &run,
    ) == 0
    {
        assert!(Instant::now() < deadline, "source receipt was not recorded while paused");
        std::thread::sleep(Duration::from_millis(100));
    }

    // Make the deadline expired and unpause atomically. The timer reconciles
    // the clean source receipt before its normal deadline Stop pass, so it
    // must decline the continuation and let Stop finalize the run.
    let conn = db(&w.d);
    let raw_policy: String = conn
        .query_row("SELECT policy FROM swarm_runs WHERE id=?1", [&run], |r| r.get(0))
        .unwrap();
    let policy: Value = serde_json::from_str(&raw_policy).unwrap();
    let deadline_ms = policy["effective"]["deadline_ms"].as_i64().unwrap();
    let expired_at = now_ms().saturating_sub(deadline_ms).saturating_sub(1);
    conn.execute(
        "UPDATE swarm_runs SET status='running',created_ms=?2,updated_ms=?3 WHERE id=?1",
        rusqlite::params![run,expired_at,now_ms()],
    )
    .unwrap();

    let stopped = wait_state(&w, &run, "stopped");
    assert_eq!(stopped["stop_reason"], "deadline");
    assert_eq!(generation(&w, &director), 1);
    assert_eq!(std::fs::read_to_string(w.dir.path().join("turn-count")).unwrap(), "1");
    assert_eq!(count(&w.d, "SELECT COUNT(*) FROM swarm_serial_audit_turns WHERE run_id=?1", &run), 1);
}

#[test]
fn claude_audit_lost_resume_intent_is_never_blindly_replayed() {
    let mut w = prepared(false, false);
    enable_completion_audio(&w);
    let (run, director, _) = start(&w, "none", "audit-lost-intent");
    at_tool(&w, 1, "swarm_result_here");
    w.d.call(
        "swarm.pause",
        json!({"run_id":run,"generation":1,"revision":1}),
    );
    release(&w, "work-exit");
    w.d.wait_status(&director, |s| s == "completed", 15);
    w.d.kill9();
    // Crash injection: intent committed, no successor process record. It is
    // intentionally ambiguous whether any transport effect happened.
    db(&w.d)
        .execute(
            "UPDATE swarm_serial_audit_turns SET state='resume_requested' WHERE run_id=?1",
            [&run],
        )
        .unwrap();
    w.d.spawn();
    let state = wait_state(&w, &run, "stalled");
    assert_eq!(
        state["stall_reason"],
        "serial_audit_reconciliation_required"
    );
    assert_eq!(generation(&w, &director), 1);
    assert_eq!(
        std::fs::read_to_string(w.dir.path().join("turn-count")).unwrap(),
        "1"
    );
    // A crash left it unknown whether the next turn's effect happened: the daemon will not guess,
    // so the whole Swarm waits on the owner (AC-286).
    let heard = assert_one_swarm_need(&w);
    w.d.call("swarm.stop", json!({"run_id":run}));
    assert_stop_plays_nothing_more(&w, &heard);
}

#[test]
fn claude_audit_waits_for_registered_descendants_and_refuses_their_failure() {
    let w = prepared(false, false);
    let (run, director, _) = start(&w, "none", "audit-descendant");
    at_tool(&w, 1, "swarm_result_here");
    // Deterministic parser/reconciliation fault: a recorded native descendant
    // has no terminal receipt. No additional process is launched by this test.
    db(&w.d).execute("INSERT INTO runs(id,task_id,parent_run_id,harness,workspace_id,status,created_ms,title,native_id)
        SELECT 'audit-child',task_id,id,harness,workspace_id,'unknown',created_ms,'unconfirmed child','audit-child-session'
        FROM runs WHERE id=?1",[&director]).unwrap();
    release(&w, "work-exit");
    w.d.wait_status(&director, |s| s == "completed", 15);
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let reason: Option<String> = db(&w.d)
            .query_row(
                "SELECT reason FROM swarm_serial_audit_turns WHERE run_id=?1",
                [&run],
                |r| r.get(0),
            )
            .unwrap();
        if reason.as_deref() == Some("registered_descendants_unconfirmed") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "descendant state not observed: {reason:?}"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(generation(&w, &director), 1);
    assert_eq!(
        count(
            &w.d,
            "SELECT COUNT(*) FROM swarm_audit_checks WHERE run_id=?1",
            &run
        ),
        0
    );
    db(&w.d)
        .execute(
            "UPDATE runs SET status='failed',ended_ms=created_ms+1 WHERE id='audit-child'",
            [],
        )
        .unwrap();
    wait_state(&w, &run, "stalled");
    let reason: String = db(&w.d)
        .query_row(
            "SELECT reason FROM swarm_serial_audit_turns WHERE run_id=?1",
            [&run],
            |r| r.get(0),
        )
        .unwrap();
    assert!(reason.contains("descendant failed"), "{reason}");
    w.d.call("swarm.stop", json!({"run_id":run}));
}

#[test]
fn claude_audit_refuses_changed_session_and_revoked_account_before_review() {
    for revoke in [false, true] {
        let w = prepared(false, false);
        let (run, director, _) = start(&w, "none", "audit-frozen-route");
        at_tool(&w, 1, "swarm_result_here");
        if revoke {
            let current = w.d.call("swarm.get", json!({"id":run}));
            w.d.call("swarm.targets.set",json!({"run_id":run,"request_id":"revoke-review-account",
                "expected_control_revision":current["control_revision"],"owner_confirmed":true,"allowed_targets":[]}));
        } else {
            db(&w.d)
                .execute(
                    "UPDATE runs SET native_id='different-session' WHERE id=?1",
                    [&director],
                )
                .unwrap();
        }
        release(&w, "work-exit");
        wait_state(&w, &run, "stalled");
        assert_eq!(generation(&w, &director), 1);
        assert_eq!(
            count(
                &w.d,
                "SELECT COUNT(*) FROM swarm_completions WHERE run_id=?1",
                &run
            ),
            0
        );
        assert_eq!(
            std::fs::read_to_string(w.dir.path().join("turn-count")).unwrap(),
            "1"
        );
        w.d.call("swarm.stop", json!({"run_id":run}));
    }
}

#[test]
fn opencode_serial_audit_keeps_its_explicit_refusal() {
    let dir = tmp();
    let gate = dir.path().join("opencode-gate");
    let w = world_in(
        dir,
        &[
            ("OVERSEER_SWARM_FIXTURE_API", "0"),
            ("OPENCODE_FIXTURE_RUN_GATE", gate.to_str().unwrap()),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "OPENCODE_FIXTURE_RUN_GATE",
            ),
        ],
    );
    let profile = w.d.call(
        "profile.create",
        json!({"name":"audit unsupported","harness":"opencode"}),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    w.d.call("agents.limit.set", json!({"max_active":1}));
    w.d.call(
        "swarm.policy.set",
        json!({"scope":"application","allowed_targets":[profile]}),
    );
    let mut p = start_params(&w, "none");
    p["director"] = json!({"harness":"opencode","profile_id":profile,"model":"local/fixture"});
    let back = w.d.call("swarm.start", p.clone());
    assert_eq!(back["readback"]["director"]["state"], "blocked", "{back}");
    assert_eq!(back["readback"]["director"]["reason"],
        "audit_source_boundary_unqualified", "{back}");
    assert!(back["director"].is_null(), "no unsupported audit director launches: {back}");
}
