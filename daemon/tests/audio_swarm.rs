//! AC-286 "Swarm needs attention" end to end: a real daemon turns whole-Swarm owner needs into the
//! one Swarm line and plays it through a selected synthetic From-folder pack. The capture sink
//! (`OVERSEER_TEST_AUDIO_LOG`) records each cue as `folder:<key>`; no sound, owner audio, paid
//! provider or real player is involved. Directors and workers are the synthetic Claude fixture on
//! the native Swarm path, or the daemon's fixture API for stalls.
mod common;

use common::*;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const KEYS: [&str; 12] = [
    "agent_started",
    "agent_complete",
    "agent_permission_required",
    "agent_reply_required",
    "agent_sign_in_required",
    "agent_cannot_continue",
    "agent_failed",
    "agent_stopped_unexpectedly",
    "agents_need_attention",
    "swarm_initiated",
    "swarm_complete",
    "swarm_needs_attention",
];

/// The individual agent lines a Swarm need must replace.
const AGENT_NEEDS: [&str; 7] = [
    "agent_permission_required",
    "agent_reply_required",
    "agent_sign_in_required",
    "agent_cannot_continue",
    "agent_failed",
    "agent_stopped_unexpectedly",
    "agents_need_attention",
];

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

fn write_pack(dir: &Path) {
    fs::create_dir_all(dir.join("audio")).unwrap();
    let lines: Vec<String> = KEYS.iter().map(|k| format!("\"{k}\": \"audio/{k}.wav\"")).collect();
    fs::write(dir.join("audio-pack.json"), format!(
        "{{\"schema\":1,\"id\":\"synthetic\",\"label\":\"Synthetic pack\",\"lines\":{{{}}}}}",
        lines.join(","))).unwrap();
    for key in KEYS {
        fs::write(dir.join(format!("audio/{key}.wav")), b"RIFFsynthetic").unwrap();
    }
}

fn pack_enabled(d: &Daemon) -> tempfile::TempDir {
    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path());
    let selected = d.call("audio.pack.select",
        json!({"source": "folder", "path": pack.path().to_str().unwrap()}));
    assert_eq!(selected["valid"], true, "{selected}");
    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    pack
}

fn lines(path: &Path) -> Vec<String> {
    fs::read_to_string(path).unwrap_or_default().lines().map(str::to_string).collect()
}

fn count(lines: &[String], key: &str) -> usize {
    lines.iter().filter(|l| *l == &format!("folder:{key}")).count()
}

fn wait_line(path: &Path, key: &str, secs: u64) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while count(&lines(path), key) == 0 {
        assert!(Instant::now() < deadline, "timed out waiting for {key}; got {:?}", lines(path));
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Keep the exact sink capture of a case when `OVERSEER_TEST_AUDIO_TRACE_OUT` names a file: the
/// retained synthetic playback trace (AC-286 evidence).
fn record(case: &str, lines: &[String]) {
    if let Some(out) = std::env::var_os("OVERSEER_TEST_AUDIO_TRACE_OUT") {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().create(true).append(true).open(out).unwrap();
        writeln!(file, "{case}: {}", if lines.is_empty() { "(silent)".into() } else { lines.join(" ") }).unwrap();
    }
}

fn assert_no_agent_needs(lines: &[String]) {
    for key in AGENT_NEEDS {
        assert_eq!(count(lines, key), 0, "a Swarm need replaces {key}: {lines:?}");
    }
}

fn attention_edges(d: &Daemon, run: &str) -> Vec<String> {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let mut q = db.prepare("SELECT json_extract(payload,'$.state') FROM events WHERE kind='swarm_attention'
        AND json_extract(payload,'$.swarm_run_id')=?1 ORDER BY seq").unwrap();
    q.query_map([run], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
}

struct World {
    d: Daemon,
    dir: tempfile::TempDir,
    checkout: PathBuf,
    audio: PathBuf,
    trace: PathBuf,
    script: PathBuf,
    workers: PathBuf,
    _pack: tempfile::TempDir,
}

/// The native Swarm path with the synthetic Claude fixture as director (and as native workers).
fn native_world(extra: &[(&str, &str)]) -> World {
    let dir = tmp();
    let checkout = repo(&dir.path().join("atlas"));
    let audio = dir.path().join("audio.log");
    let trace = dir.path().join("trace.jsonl");
    let script = dir.path().join("director.json");
    let workers = dir.path().join("workers.json");
    let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let mut env: Vec<(String, String)> = vec![
        ("OVERSEER_TEST_AUDIO_LOG".into(), audio.display().to_string()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS".into(), "300".into()),
        ("OVERSEER_CLAUDE_PATH".into(), claude),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH".into(),
            "CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_VERSION,CLAUDE_FIXTURE_SWARM_SCRIPT,CLAUDE_FIXTURE_SWARM_WORKERS".into()),
        ("CLAUDE_FIXTURE_MODE".into(), "swarm".into()),
        ("CLAUDE_FIXTURE_VERSION".into(), "2.1.246".into()),
        ("CLAUDE_FIXTURE_SWARM_SCRIPT".into(), script.display().to_string()),
        ("CLAUDE_FIXTURE_SWARM_WORKERS".into(), workers.display().to_string()),
    ];
    for (key, value) in extra {
        env.retain(|(k, _)| k != key);
        env.push((key.to_string(), value.to_string()));
    }
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let d = Daemon::start(&env);
    d.call("agents.limit.set", json!({"max_active": 5}));
    d.call("swarm.native_director.set", json!({"enabled": true}));
    let pack = pack_enabled(&d);
    World { d, dir, checkout, audio, trace, script, workers, _pack: pack }
}

fn start_swarm(w: &World, request: &str, targets: Value) -> (String, String) {
    let params = json!({"category": "Audio attention", "objective": "Prove whole-Swarm attention audio",
        "repositories": [w.checkout], "source_change_permission": "isolated", "allowed_targets": targets});
    let back = w.d.call("swarm.start", params.clone());
    let mut confirm = params;
    confirm["request_id"] = json!(request);
    confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = w.d.call("swarm.start", confirm);
    assert_eq!(started["status"], "started", "{started}");
    (started["run"]["id"].as_str().unwrap().to_string(),
        started["director"]["overseer_run_id"].as_str().unwrap().to_string())
}

/// A director with only the approved Claude account: its first turn is the fixture `mode`.
fn director_world(mode: &str, version: &str) -> (World, String, String) {
    let w = native_world(&[("CLAUDE_FIXTURE_MODE", mode), ("CLAUDE_FIXTURE_VERSION", version)]);
    w.d.call("swarm.policy.set", json!({"scope": "application", "allowed_targets": ["system-claude"]}));
    fixture_account_booking(&w.d, "system-claude", "claude-account", 0.0, 1);
    let (run, director) = start_swarm(&w, &format!("director-{mode}"), json!(["system-claude"]));
    (w, run, director)
}

/// AC-286 approval and clarification: the director stands for the whole Swarm, so its live
/// permission decision or question plays one `swarm_needs_attention` and never the individual
/// agent line. A restart does not replay it.
#[test]
fn a_director_permission_or_question_plays_one_swarm_need() {
    for (mode, version) in [("permission", "2.1.246"), ("reply", "2.1.288")] {
        let (mut w, _run, director) = director_world(mode, version);
        w.d.wait_status(&director, |s| s == "waiting_for_user", 30);
        wait_line(&w.audio, "swarm_needs_attention", 10);
        std::thread::sleep(Duration::from_millis(600));
        let heard = lines(&w.audio);
        assert_eq!(count(&heard, "swarm_needs_attention"), 1, "{mode}: {heard:?}");
        assert_eq!(count(&heard, "swarm_initiated"), 1, "{mode}: {heard:?}");
        assert_eq!(count(&heard, "agent_started"), 0, "{mode}: {heard:?}");
        assert_no_agent_needs(&heard);
        w.d.kill9();
        w.d.spawn();
        std::thread::sleep(Duration::from_millis(1000));
        let after = lines(&w.audio);
        assert_eq!(count(&after, "swarm_needs_attention"), 1, "{mode}: restart replays nothing: {after:?}");
        assert_no_agent_needs(&after);
        record(&format!("director.{mode}+restart"), &after);
    }
}

/// AC-286 authentication: a director whose login expired with no signed-in route left is a
/// whole-Swarm sign-in need, never `agent_sign_in_required` or `agent_failed`.
#[test]
fn a_director_sign_in_failure_plays_one_swarm_need() {
    let (w, _run, director) = director_world("auth", "2.1.246");
    w.d.wait_status(&director, |s| s == "failed", 30);
    wait_line(&w.audio, "swarm_needs_attention", 10);
    std::thread::sleep(Duration::from_millis(1500));
    let heard = lines(&w.audio);
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "{heard:?}");
    assert_eq!(count(&heard, "swarm_initiated"), 1, "{heard:?}");
    assert_no_agent_needs(&heard);
    record("director.sign_in", &heard);
}

/// AC-286 coalescing and silence: two native workers each asking the owner for a command are one
/// Swarm need (no individual permission lines, no plural). Answering both clears the need; a
/// worker's later question to its director is individual trouble the director handles, and it and
/// the workers' progress and results stay silent.
#[test]
fn worker_permissions_coalesce_into_one_swarm_need() {
    let draws = tmp();
    let draw_file = draws.path().join("draws.json");
    let w = native_world(&[("OVERSEER_SWARM_FIXTURE_API", "0"), ("OVERSEER_SHARED_BOOKING_FIXTURE_API", "1"),
        ("OVERSEER_SWARM_FIXTURE_DRAW", draw_file.to_str().unwrap())]);
    let workers_profile = w.d.call("profile.create", json!({"name": "workers", "harness": "claude"}))["id"]
        .as_str().unwrap().to_string();
    let booking = fixture_account_booking(&w.d, &workers_profile, "worker-account", 0.0, 3_000);
    fs::write(&draw_file, json!({workers_profile.clone(): booking}).to_string()).unwrap();
    w.d.call("swarm.policy.set", json!({"scope": "application",
        "allowed_targets": ["system-claude", workers_profile]}));
    let worker_gate = w.dir.path().join("worker-gate");
    fs::write(&w.script, json!({
        "trace": w.trace,
        "jobs": [{"id": "a", "title": "Tenant lookup", "acceptance": "evidence", "deps": []},
            {"id": "b", "title": "Role checks", "acceptance": "evidence", "deps": []}],
        "estimate": benefit(&["a", "b"]),
        "dispatch": [{"job": "a"}, {"job": "b"}],
        "answer": "Use the tenant id from the session",
        "complete": {"summary": "Three native workers reported", "verification": "Evidence accepted per job"}
    }).to_string()).unwrap();
    fs::write(&w.workers, json!({
        "trace": w.trace, "gate": worker_gate,
        "jobs": {
            "a": {"permission": "make check-a", "evidence": [{"id": "proof", "kind": "finding", "content": "a"}]},
            "b": {"permission": "make check-b", "ask": "Which tenant id should the lookup use?",
                "evidence": [{"id": "proof", "kind": "finding", "content": "b"}]}}
    }).to_string()).unwrap();
    let all = json!(["system-claude", workers_profile]);
    let (_run, _director) = start_swarm(&w, "worker-needs", all);
    let deadline = Instant::now() + Duration::from_secs(60);
    let worker_runs = loop {
        let launched: Vec<Value> = fs::read_to_string(&w.trace).unwrap_or_default().lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|t| t["step"] == "launched").collect();
        if launched.len() == 2 {
            break launched;
        }
        assert!(Instant::now() < deadline, "workers never launched: {:?}", fs::read_to_string(&w.trace));
        std::thread::sleep(Duration::from_millis(50));
    };
    let run_of = |job: &str| worker_runs.iter().find(|t| t["job"] == job).unwrap()["worker"]
        .as_str().unwrap().to_string();
    let (a, b) = (run_of("a"), run_of("b"));
    // Release the workers together so both owner asks fall inside one coalescing window.
    fs::write(&worker_gate, "open").unwrap();
    let a_wait = w.d.wait_status(&a, |s| s == "waiting_for_user", 30);
    let b_wait = w.d.wait_status(&b, |s| s == "waiting_for_user", 30);
    wait_line(&w.audio, "swarm_needs_attention", 10);
    std::thread::sleep(Duration::from_millis(800));
    let heard = lines(&w.audio);
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "{heard:?}");
    assert_eq!(count(&heard, "swarm_initiated"), 1, "{heard:?}");
    assert_eq!(count(&heard, "agent_started"), 0, "worker starts are constituent: {heard:?}");
    assert_no_agent_needs(&heard);
    for (run, waiting) in [(&a, &a_wait), (&b, &b_wait)] {
        let request = waiting["attention"]["request_id"].clone();
        w.d.call("run.permission", json!({"run_id": run, "request_id": request, "allow": true}));
    }
    let deadline = Instant::now() + Duration::from_secs(60);
    while fs::read_to_string(&w.trace).unwrap_or_default().matches("\"step\":\"submitted\"").count() < 2 {
        assert!(Instant::now() < deadline, "workers never submitted: {:?}", fs::read_to_string(&w.trace));
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(fs::read_to_string(&w.trace).unwrap().contains("\"step\":\"answered\""),
        "the director answered the worker's question");
    std::thread::sleep(Duration::from_millis(800));
    let after = lines(&w.audio);
    assert_eq!(count(&after, "swarm_needs_attention"), 1, "answered needs never repeat: {after:?}");
    assert_eq!(count(&after, "agent_complete"), 0, "worker results are constituent: {after:?}");
    assert_no_agent_needs(&after);
    record("workers.two_permissions+answered+director_question", &after);
}

fn benefit(jobs: &[&str]) -> Value {
    let cost = json!({"elapsed_ms": 10, "usage_milli": {"points": 1}});
    let workers: Vec<Value> = jobs.iter().map(|job| json!({"id": job, "elapsed_ms": 100, "usage_milli": {"points": 10}})).collect();
    let serial = json!({"planning": cost, "context": cost, "integration": cost, "review": cost, "retries": cost, "workers": workers});
    let mut parallel = serial.clone();
    parallel["context"] = json!({"elapsed_ms": 20, "usage_milli": {"points": 1}});
    json!({"independent": true, "max_workers": jobs.len(), "allocation_milli": {"points": 100000},
        "finishing_reserve_milli": {"points": 20000}, "serial": serial, "parallel": parallel})
}

/// A fixture-API Swarm with one planned job and a registered attempt, for stall tests.
fn planned_swarm(d: &Daemon, name: &str) -> (String, Value) {
    let made = d.call("swarm.create", json!({"category": name, "objective": "Audit",
        "allowed_targets": ["fixture"]}));
    let id = made["id"].as_str().unwrap().to_string();
    d.call("swarm.plan", json!({"id": id, "generation": 1, "revision": 0, "jobs": [
        {"id": "j", "title": "Inspect", "acceptance": "evidence", "deps": []}]}));
    let attempt = d.call("swarm.attempt.register",
        json!({"run_id": id, "generation": 1, "revision": 1, "job_id": "j"}));
    (id, attempt)
}

/// Two director turns without material progress: the run stalls `director_no_progress`.
fn stall_without_progress(d: &Daemon, id: &str, attempt: &Value) {
    for n in 0..2 {
        d.call("swarm.report", json!({"run_id": id, "job_id": "j", "attempt_id": attempt["id"],
            "token": attempt["token"], "message_id": format!("no-progress-{n}"),
            "type": "progress", "revision": 1, "payload": {"note": "still investigating"}}));
        let turn = d.call("swarm.director.claim_batch",
            json!({"run_id": id, "generation": 1, "revision": 1, "now_ms": now() + 6000}));
        assert_eq!(turn["status"], "claimed", "{turn}");
        let done = d.call("swarm.director.complete_batch", json!({"run_id": id, "generation": 1,
            "turn_id": turn["turn_id"], "token": turn["token"], "outcome": "no_progress"}));
        assert_eq!(done["status"], if n == 0 { "planning" } else { "stalled" }, "{done}");
        // A replayed completion of the same turn is a duplicate and records no second edge.
        assert_eq!(d.call("swarm.director.complete_batch", json!({"run_id": id, "generation": 1,
            "turn_id": turn["turn_id"], "token": turn["token"], "outcome": "no_progress"}))["duplicate"], true);
    }
}

/// AC-286 terminal blocking failure: a director that made no progress twice, or failed planning
/// twice, has exhausted its recovery and the whole Swarm waits on the owner: one Swarm line each.
/// Replayed calls and a restart record no second edge and play nothing more; Stop clears it.
#[test]
fn a_stalled_swarm_plays_one_need_and_stop_clears_it() {
    let root = tmp();
    let audio = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "300")]);
    let _pack = pack_enabled(&d);

    let (no_progress, attempt) = planned_swarm(&d, "No progress");
    stall_without_progress(&d, &no_progress, &attempt);
    wait_line(&audio, "swarm_needs_attention", 5);
    d.call("swarm.get", json!({"id": no_progress}));
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(attention_edges(&d, &no_progress), ["open"]);
    d.kill9();
    d.spawn();
    d.call("swarm.get", json!({"id": no_progress}));
    std::thread::sleep(Duration::from_millis(600));
    assert_eq!(attention_edges(&d, &no_progress), ["open"], "a restart records no second edge");
    assert_eq!(count(&lines(&audio), "swarm_needs_attention"), 1, "{:?}", lines(&audio));

    d.call("swarm.stop", json!({"run_id": no_progress}));
    assert_eq!(attention_edges(&d, &no_progress), ["open", "closed"]);

    let made = d.call("swarm.create", json!({"category": "Planning", "objective": "Audit",
        "allowed_targets": ["fixture"]}));
    let planning = made["id"].as_str().unwrap().to_string();
    for _ in 0..2 {
        assert!(d.try_call("swarm.plan", json!({"id": planning, "generation": 1, "revision": 0,
            "jobs": [{"id": "x", "title": "Cycle", "acceptance": "evidence", "deps": ["x"]}]})).is_err());
    }
    assert_eq!(d.call("swarm.get", json!({"id": planning}))["stall_reason"], "planning_failed");
    let deadline = Instant::now() + Duration::from_secs(5);
    while count(&lines(&audio), "swarm_needs_attention") < 2 {
        assert!(Instant::now() < deadline, "planning stall never announced: {:?}", lines(&audio));
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(600));
    let heard = lines(&audio);
    assert_eq!(count(&heard, "swarm_needs_attention"), 2, "one per stalled Swarm: {heard:?}");
    assert_no_agent_needs(&heard);

    // A whole Swarm that ends unsuccessfully (its run deadline passes) never announces completion
    // (AC-285), and neither do the stalled ones above.
    let (late, _) = planned_swarm(&d, "Deadline");
    let observed = d.call("swarm.availability.observe", json!({"run_id": late, "now_ms": now() + 86_400_000}));
    assert_eq!(observed["reason"], "run_deadline", "{observed}");
    std::thread::sleep(Duration::from_millis(600));
    let heard = lines(&audio);
    assert_eq!(count(&heard, "swarm_complete"), 0, "{heard:?}");
    assert_eq!(count(&heard, "agent_complete"), 0, "{heard:?}");
    // The owner set the deadline, and once it passes the daemon stops the Swarm and refuses an
    // extension: nothing waits on the owner, so no Swarm line either.
    let stopped = d.call("swarm.get", json!({"id": late}));
    assert!(["stopping", "stopped"].contains(&stopped["status"].as_str().unwrap_or("")), "{stopped}");
    assert_eq!(count(&heard, "swarm_needs_attention"), 2, "a deadline stop is not a need: {heard:?}");
    assert_no_agent_needs(&heard);
    record("stall.no_progress+replay+restart+stop then stall.planning_failed then deadline_stop", &heard);
}

/// AC-286 freshness: a stall the owner clears before the coalescing window closes never plays,
/// and two different Swarms stalling in one window are two distinct units, so the plural line.
#[test]
fn a_stall_cleared_before_playback_is_silent_and_two_swarms_are_plural() {
    let root = tmp();
    let audio = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "1500")]);
    let _pack = pack_enabled(&d);
    let (cleared, attempt) = planned_swarm(&d, "Cleared");
    stall_without_progress(&d, &cleared, &attempt);
    d.call("swarm.stop", json!({"run_id": cleared}));
    std::thread::sleep(Duration::from_millis(2200));
    assert_eq!(attention_edges(&d, &cleared), ["open", "closed"]);
    let heard = lines(&audio);
    assert!(heard.is_empty(), "a resolved stall plays nothing: {heard:?}");
    record("stall.cleared_before_playback", &heard);

    let (one, a1) = planned_swarm(&d, "First");
    let (two, a2) = planned_swarm(&d, "Second");
    stall_without_progress(&d, &one, &a1);
    stall_without_progress(&d, &two, &a2);
    wait_line(&audio, "agents_need_attention", 5);
    std::thread::sleep(Duration::from_millis(400));
    let heard = lines(&audio);
    assert_eq!(count(&heard, "agents_need_attention"), 1, "{heard:?}");
    assert_eq!(count(&heard, "swarm_needs_attention"), 0, "{heard:?}");
    record("stall.two_swarms_one_window", &heard);
}

/// AC-284 freshness: an accepted Swarm whose director program could not be spawned never became
/// a running director, so it initiates nothing (and no constituent start plays either). It is left
/// with no director, so it plays one Swarm need instead (AC-286).
#[test]
fn a_director_that_never_spawns_initiates_nothing() {
    let root = tmp();
    let checkout = repo(&root.path().join("repo"));
    let audio = root.path().join("audio.log");
    let not_a_program = root.path().join("director.txt");
    fs::write(&not_a_program, "not executable").unwrap();
    let director = json!({"program": not_a_program, "args": []}).to_string();
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
        ("OVERSEER_SWARM_FIXTURE_DIRECTOR", director.as_str())]);
    let _pack = pack_enabled(&d);
    d.call("agents.limit.set", json!({"max_active": 5}));
    d.call("swarm.policy.set", json!({"scope": "application", "allowed_targets": ["fixture-local"]}));
    let params = json!({"category": "Unspawnable", "objective": "No director process",
        "repositories": [checkout], "allowed_targets": ["fixture-local"]});
    let back = d.call("swarm.start", params.clone());
    let mut confirm = params;
    confirm["request_id"] = json!("unspawnable");
    confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = d.call("swarm.start", confirm);
    if let Some(run) = started["director"]["overseer_run_id"].as_str() {
        d.wait_status(run, |s| !["queued", "starting", "running"].contains(&s), 20);
    }
    std::thread::sleep(Duration::from_millis(1500));
    let heard = lines(&audio);
    assert_eq!(count(&heard, "swarm_initiated"), 0, "{started}: {heard:?}");
    assert_eq!(count(&heard, "agent_started"), 0, "{heard:?}");
    // The Swarm is still planning with a director that failed to start and nothing replaces it:
    // that is the whole Swarm waiting on the owner (AC-286), one Swarm line and no agent line.
    let swarm = d.call("swarm.get", json!({"id": started["run"]["id"]}));
    assert_eq!((swarm["status"].as_str(), swarm["director"]["process_status"].as_str()),
        (Some("planning"), Some("failed")), "{swarm}");
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "{heard:?}");
    assert_no_agent_needs(&heard);
    record("initiation.director_never_spawned", &heard);
}

/// AC-284 director restart: after the first director is lost and the daemon installs a
/// replacement (generation 2), the replacement's first turn is recovery, not a second Swarm start.
#[test]
fn a_replacement_director_does_not_initiate_the_swarm_again() {
    let root = tmp();
    let checkout = repo(&root.path().join("repo"));
    let audio = root.path().join("audio.log");
    let director = json!({"program": "/bin/sh", "args": ["-c", "sleep 60"]}).to_string();
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
        ("OVERSEER_SWARM_FIXTURE_DIRECTOR", director.as_str())]);
    let _pack = pack_enabled(&d);
    d.call("agents.limit.set", json!({"max_active": 5}));
    d.call("swarm.policy.set", json!({"scope": "application", "allowed_targets": ["fixture-local"]}));
    let params = json!({"category": "Replaced director", "objective": "Survive a lost director",
        "repositories": [checkout], "allowed_targets": ["fixture-local"]});
    let back = d.call("swarm.start", params.clone());
    let mut confirm = params;
    confirm["request_id"] = json!("replaced");
    confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = d.call("swarm.start", confirm);
    assert_eq!(started["status"], "started", "{started}");
    let run = started["run"]["id"].as_str().unwrap().to_string();
    let first = started["director"]["overseer_run_id"].as_str().unwrap().to_string();
    d.wait_status(&first, |s| s == "running", 15);
    wait_line(&audio, "swarm_initiated", 10);

    d.call("run.interrupt", json!({"run_id": first}));
    d.wait_status(&first, |s| !["queued", "starting", "running"].contains(&s), 15);
    let deadline = Instant::now() + Duration::from_secs(10);
    let recovered = loop {
        let current = d.call("swarm.get", json!({"id": run}));
        match d.try_call("swarm.director.recover", json!({"run_id": run, "generation": 1,
            "revision": current["revision"], "termination": "confirmed_dead"})) {
            Ok(recovered) => break recovered,
            Err(e) => {
                assert!(Instant::now() < deadline, "director exit never confirmed: {e}");
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    };
    let generation = d.call("swarm.get", json!({"id": run}))["generation"].as_i64().unwrap();
    assert_eq!(generation, 2, "{recovered}");
    let replaced = d.call("swarm.director.launch", json!({"run_id": run, "generation": 2,
        "repo": checkout, "program": "/bin/sh", "args": ["-c", "sleep 60"],
        "prompt": "Continue the Swarm", "title": "Replacement director"}));
    assert_eq!(replaced["status"], "launched", "{replaced}");
    let second = replaced["overseer_run_id"].as_str().unwrap().to_string();
    d.wait_status(&second, |s| s == "running", 15);
    std::thread::sleep(Duration::from_millis(1500));
    let heard = lines(&audio);
    assert_eq!(count(&heard, "swarm_initiated"), 1, "a replacement is recovery: {heard:?}");
    assert_eq!(count(&heard, "agent_started"), 0, "{heard:?}");
    record("initiation.replacement_director", &heard);
    d.call("run.interrupt", json!({"run_id": second}));
}

/// AC-284 freshness: stopping a Swarm during the first director launch or after
/// its cue is queued must silence the line. The same live Swarm plays it once.
#[test]
fn a_swarm_stopped_between_director_spawn_and_cue_release_initiates_nothing() {
    for (stop, wait_for_queue) in [(true, false), (true, true), (false, true)] {
        let gate_dir = tmp();
        let gate = gate_dir.path().join("start-cue");
        let w = native_world(&[("CLAUDE_FIXTURE_MODE", "echo"), ("CLAUDE_FIXTURE_VERSION_DELAY_MS", "3000"),
            ("OVERSEER_TEST_AUDIO_INITIATION_GATE", gate.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_VERSION,CLAUDE_FIXTURE_SWARM_SCRIPT,CLAUDE_FIXTURE_SWARM_WORKERS,CLAUDE_FIXTURE_VERSION_DELAY_MS")]);
        w.d.call("swarm.policy.set", json!({"scope": "application", "allowed_targets": ["system-claude"]}));
        fixture_account_booking(&w.d, "system-claude", "claude-account", 0.0, 1);
        // The version probe is synchronous inside swarm.start. Observe the
        // recorded turn concurrently, while the program has not yet started.
        let run = std::thread::scope(|scope| {
            let start = scope.spawn(|| start_swarm(&w, "delayed-start", json!(["system-claude"])));
            let deadline = Instant::now() + Duration::from_secs(20);
            let (run, director) = loop {
                let page = w.d.call("swarm.list", json!({}));
                let swarm = &page["runs"][0];
                if let Some(director) = swarm["director"]["overseer_run_id"].as_str() {
                    if w.d.events(director).iter().any(|e| e["kind"] == "turn_started") {
                        break (swarm["id"].as_str().unwrap().to_string(), director.to_string());
                    }
                }
                assert!(Instant::now() < deadline, "the director's first turn was never recorded");
                std::thread::sleep(Duration::from_millis(10));
            };
            let director_now = w.d.run(&director);
            assert_ne!(director_now["status"], "running", "the program is not running yet: {director_now}");
            if stop && !wait_for_queue {
                w.d.call("swarm.stop", json!({"run_id": run}));
            }
            assert_eq!(start.join().unwrap(), (run.clone(), director));
            run
        });
        if wait_for_queue {
            let deadline = Instant::now() + Duration::from_secs(15);
            while !gate.with_extension("waiting").exists() {
                assert!(Instant::now() < deadline, "no initiation cue reached the player");
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(count(&lines(&w.audio), "swarm_initiated"), 0);
            if stop {
                w.d.call("swarm.stop", json!({"run_id": run}));
            }
        }
        fs::write(&gate, b"release").unwrap();
        std::thread::sleep(Duration::from_millis(5000));
        if wait_for_queue {
            assert!(gate.with_extension("released").exists(), "the player never resumed");
        }
        let heard = lines(&w.audio);
        assert_eq!(count(&heard, "swarm_initiated"), usize::from(!stop), "stop={stop}, queued={wait_for_queue}: {heard:?}");
        assert_eq!(count(&heard, "agent_started"), 0, "stop={stop}: {heard:?}");
        assert_no_agent_needs(&heard);
        record(if !stop { "initiation.slow_director_left_running" }
            else if wait_for_queue { "initiation.stopped_while_queued" }
            else { "initiation.stopped_before_release" }, &heard);
        if !stop {
            w.d.call("swarm.stop", json!({"run_id": run}));
        }
    }
}

/// AC-286 capacity: a director whose only allowed account reached its usage limit (Claude Code's
/// `rate_limit_event` with status `rejected`, then the failed result, as `claude-fixture.js` mode
/// `quota` replays them) cannot continue and nothing moves it: one Swarm line, never the agent's
/// own failed or cannot-continue line. A restart replays nothing; Stop clears it.
#[test]
fn a_director_blocked_on_capacity_plays_one_swarm_need() {
    let (mut w, run, director) = director_world("quota", "2.1.246");
    let ended = w.d.wait_status(&director, |s| s == "failed", 30);
    assert!(ended["exit_reason"].as_str().is_some_and(|r| r.contains("usage limit")), "{ended}");
    wait_line(&w.audio, "swarm_needs_attention", 10);
    std::thread::sleep(Duration::from_millis(1500));
    let heard = lines(&w.audio);
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "{heard:?}");
    assert_eq!(count(&heard, "swarm_initiated"), 1, "{heard:?}");
    assert_no_agent_needs(&heard);
    w.d.kill9();
    w.d.spawn();
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(lines(&w.audio), heard, "restart replays nothing");
    w.d.call("swarm.stop", json!({"run_id": run}));
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(lines(&w.audio), heard, "Stop plays nothing more");
    record("director.capacity+restart+stop", &heard);
}

/// AC-286 terminal blocking failure: a director whose run ends in failure (here an ordinary turn
/// failure, as `claude-fixture.js` mode `ordinary-failure` replays it) leaves its Swarm live with no
/// director, and nothing in the daemon replaces it: one Swarm line, never `agent_failed`. A restart
/// replays nothing; the owner's Stop clears it and plays nothing more.
#[test]
fn a_director_that_fails_plays_one_swarm_need() {
    let (mut w, run, director) = director_world("ordinary-failure", "2.1.246");
    w.d.wait_status(&director, |s| s == "failed", 30);
    wait_line(&w.audio, "swarm_needs_attention", 10);
    std::thread::sleep(Duration::from_millis(1500));
    let swarm = w.d.call("swarm.get", json!({"id": run}));
    assert!(["planning", "running"].contains(&swarm["status"].as_str().unwrap_or("")),
        "the Swarm is still live with a failed director: {swarm}");
    let heard = lines(&w.audio);
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "{heard:?}");
    assert_eq!(count(&heard, "swarm_initiated"), 1, "{heard:?}");
    assert_eq!(count(&heard, "agent_started"), 0, "{heard:?}");
    assert_no_agent_needs(&heard);
    w.d.kill9();
    w.d.spawn();
    std::thread::sleep(Duration::from_millis(1200));
    assert_eq!(lines(&w.audio), heard, "restart replays nothing");
    w.d.call("swarm.stop", json!({"run_id": run}));
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(lines(&w.audio), heard, "Stop plays nothing more");
    record("director.failed+restart+stop", &heard);
}

/// AC-284 and AC-286 replayed events: every director first-turn and status event, and every
/// `swarm_attention` edge, reaches the audio loop a second time 1.5 s later (test hook
/// `OVERSEER_TEST_AUDIO_REPLAY`), after the 800 ms burst window and the coalescing window have both
/// closed. The duplicates are the same transitions: still one `swarm_initiated` and one
/// `swarm_needs_attention`, and no agent line.
#[test]
fn replayed_swarm_events_after_the_windows_play_nothing_more() {
    let w = native_world(&[("CLAUDE_FIXTURE_MODE", "permission"),
        ("OVERSEER_TEST_AUDIO_REPLAY", "turn_started,status,swarm_attention:1500")]);
    w.d.call("swarm.policy.set", json!({"scope": "application", "allowed_targets": ["system-claude"]}));
    fixture_account_booking(&w.d, "system-claude", "claude-account", 0.0, 1);
    let (run, director) = start_swarm(&w, "replayed-director", json!(["system-claude"]));
    w.d.wait_status(&director, |s| s == "waiting_for_user", 30);
    wait_line(&w.audio, "swarm_needs_attention", 10);
    std::thread::sleep(Duration::from_millis(3000));
    let heard = lines(&w.audio);
    assert_eq!(count(&heard, "swarm_initiated"), 1, "a replayed first turn initiates nothing more: {heard:?}");
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "a replayed need status plays nothing more: {heard:?}");
    assert_eq!(count(&heard, "agent_started"), 0, "{heard:?}");
    assert_no_agent_needs(&heard);
    record("replayed.director_first_turn+permission", &heard);
    w.d.call("swarm.stop", json!({"run_id": run}));

    let root = tmp();
    let audio = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "300"), ("OVERSEER_TEST_AUDIO_REPLAY", "swarm_attention:1500")]);
    let _pack = pack_enabled(&d);
    let (stalled, attempt) = planned_swarm(&d, "Replayed stall");
    stall_without_progress(&d, &stalled, &attempt);
    wait_line(&audio, "swarm_needs_attention", 5);
    std::thread::sleep(Duration::from_millis(2500));
    assert_eq!(attention_edges(&d, &stalled), ["open"]);
    let heard = lines(&audio);
    assert_eq!(count(&heard, "swarm_needs_attention"), 1, "a replayed open edge plays nothing more: {heard:?}");
    record("replayed.stall_edge", &heard);
    d.call("swarm.stop", json!({"run_id": stalled}));
}
