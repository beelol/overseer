//! End-to-end capture of the twelve-line Audio Mode path (AC-275–288): a real daemon classifies
//! live agent events into the canonical vocabulary and plays them through a selected From-folder
//! pack. No sound is produced — the daemon writes each cue it would play to the test sink
//! (`OVERSEER_TEST_AUDIO_LOG`) as `folder:<canonical_key>`, so the captures are exact. Uses a
//! synthetic PCM pack; no owner audio and no real player.
mod common;

use common::*;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};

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

/// Write a synthetic twelve-line pack mapping every canonical key to `audio/<key>.wav`.
fn write_pack(dir: &Path) {
    fs::create_dir_all(dir.join("audio")).unwrap();
    let lines: Vec<String> = KEYS
        .iter()
        .map(|k| format!("    \"{k}\": \"audio/{k}.wav\""))
        .collect();
    let manifest = format!(
        "{{\n  \"schema\": 1,\n  \"id\": \"synthetic\",\n  \"label\": \"Synthetic pack\",\n  \"lines\": {{\n{}\n  }}\n}}",
        lines.join(",\n")
    );
    fs::write(dir.join("audio-pack.json"), manifest).unwrap();
    for key in KEYS {
        fs::write(dir.join(format!("audio/{key}.wav")), b"RIFFsynthetic").unwrap();
    }
}

fn audio_lines(path: &Path) -> Vec<String> {
    fs::read_to_string(path)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect()
}

fn wait_audio_lines(path: &Path, n: usize) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        if audio_lines(path).len() >= n {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    panic!("timed out waiting for {n} audio cues; got {:?}", audio_lines(path));
}

fn wait_audio_line(path: &Path, expected: &str) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while std::time::Instant::now() < deadline {
        if audio_lines(path).iter().any(|line| line == expected) {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    panic!("timed out waiting for audio cue {expected}; got {:?}", audio_lines(path));
}

#[test]
fn a_root_agent_plays_canonical_start_and_complete_through_the_selected_folder_pack() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);

    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path());
    let selected = d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": pack.path().to_str().unwrap() }),
    );
    assert_eq!(selected["source"], "folder");
    assert_eq!(selected["valid"], true, "{selected}");
    // Choosing a source never enables Audio Mode.
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);

    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);

    let finished = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    assert_eq!(d.wait_done(&finished, 10)["status"], "completed");
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));

    let lines = audio_lines(&audio_log);
    // The canonical keys play through the folder pack, exactly once each.
    assert_eq!(
        lines.iter().filter(|l| *l == "folder:agent_started").count(),
        1,
        "{lines:?}"
    );
    assert_eq!(
        lines.iter().filter(|l| *l == "folder:agent_complete").count(),
        1,
        "{lines:?}"
    );
    assert_eq!(
        lines.iter().filter(|l| *l == "folder:agent_sign_in_required").count(),
        0,
        "successful work never asks the owner to sign in: {lines:?}"
    );
    // No legacy track cue and no legacy vocabulary leaks onto the folder path.
    assert!(
        lines.iter().all(|l| l.starts_with("folder:")),
        "only folder-source cues play while a folder pack is selected: {lines:?}"
    );
    assert!(
        lines.iter().all(|l| !l.contains("agent_needs_attention")),
        "the legacy broad key never plays on the twelve-line path: {lines:?}"
    );
}

#[test]
fn a_selected_folder_pack_plays_nothing_while_audio_mode_is_off() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);

    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path());
    d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": pack.path().to_str().unwrap() }),
    );
    // Audio Mode stays off: a finished agent makes no cue.
    let finished = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    assert_eq!(d.wait_done(&finished, 10)["status"], "completed");
    std::thread::sleep(std::time::Duration::from_millis(800));
    assert!(audio_lines(&audio_log).is_empty(), "{:?}", audio_lines(&audio_log));
    assert!(!d.home.path().join("audio").exists());
}

#[test]
fn a_folder_pack_preview_plays_one_canonical_line_while_off() {
    let root = tmp();
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);

    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path());
    d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": pack.path().to_str().unwrap() }),
    );
    // A preview is an explicit action that works while Audio Mode is off.
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);
    let previewed = d.call("audio.pack.preview", json!({ "key": "swarm_complete" }));
    assert_eq!(previewed["queued"], true);
    wait_audio_lines(&audio_log, 1);
    std::thread::sleep(std::time::Duration::from_millis(150));
    assert_eq!(audio_lines(&audio_log), vec!["folder:swarm_complete".to_string()]);

    // An unknown key and a key with no selected pack are refused rather than played.
    assert!(d.try_call("audio.pack.preview", json!({ "key": "not_a_key" })).is_err());
}

#[test]
fn builtin_source_plays_nothing_because_its_assets_are_not_installed() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);

    // Built-in is the default source; its pack is not installed, so a folder preview is refused and
    // the legacy track path still drives Reactor cues (the built-in real audio is deferred).
    assert_eq!(d.call("audio.pack.state", json!({}))["source"], "builtin");
    assert!(d.try_call("audio.pack.preview", json!({ "key": "agent_started" })).is_err());

    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    let finished = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    assert_eq!(d.wait_done(&finished, 10)["status"], "completed");
    wait_audio_lines(&audio_log, 2);
    let lines = audio_lines(&audio_log);
    // With no twelve-line pack selected, the installed Reactor track behaviour is untouched.
    assert!(
        lines.iter().all(|l| l.starts_with("reactor:")),
        "built-in/default source keeps the legacy track path: {lines:?}"
    );
}

/// Select a synthetic twelve-line From-folder pack and enable Audio Mode. Returns the pack's temp
/// directory, which the caller keeps alive because the daemon reads the pack in place.
fn pack_enabled(d: &Daemon) -> tempfile::TempDir {
    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path());
    let selected = d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": pack.path().to_str().unwrap() }),
    );
    assert_eq!(selected["valid"], true, "{selected}");
    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    pack
}

/// Keep the exact sink capture of a case when `OVERSEER_TEST_AUDIO_TRACE_OUT` names a file: the
/// retained synthetic playback traces (AC-284, AC-285).
fn record(case: &str, lines: &[String]) {
    if let Some(out) = std::env::var_os("OVERSEER_TEST_AUDIO_TRACE_OUT") {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().create(true).append(true).open(out).unwrap();
        writeln!(file, "{case}: {}", if lines.is_empty() { "(silent)".into() } else { lines.join(" ") }).unwrap();
    }
}

fn count(lines: &[String], key: &str) -> usize {
    lines.iter().filter(|l| *l == &format!("folder:{key}")).count()
}

/// AC-284: the normal confirmed Swarm path announces the director becoming live exactly once.
/// Auto Mode changes routing for ordinary work, but a Swarm still has the same explicit start
/// boundary. Constituent director/worker starts stay silent, and restart never replays history.
#[test]
fn manual_and_auto_swarm_entry_play_one_initiated_line_without_constituent_starts() {
    for auto_enabled in [false, true] {
        let root = tmp();
        let checkout = repo(&root.path().join("repo"));
        let audio_log = root.path().join("audio.log");
        let trace = root.path().join("director-trace.jsonl");
        let gate = root.path().join("director-gate");
        let fixture = repo_root().join("fixtures/swarm/s0-start-v1");
        let director = json!({
            "program": "/usr/bin/python3",
            "args": [fixture.join("director.py"), trace, gate]
        })
        .to_string();
        let mut d = Daemon::start(&[
            ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
            ("OVERSEER_SWARM_FIXTURE_DIRECTOR", director.as_str()),
        ]);
        let _pack = pack_enabled(&d);
        d.call("auto.mode.set", json!({"enabled": auto_enabled}));
        d.call("agents.limit.set", json!({"max_active": 5}));
        d.call(
            "swarm.policy.set",
            json!({"scope":"application","allowed_targets":["fixture-local","system-claude"]}),
        );

        let params = json!({
            "category": format!("Audio initiation {auto_enabled}"),
            "objective": "Prove the live Swarm audio boundary",
            "repositories": [checkout],
            "allowed_targets": ["fixture-local", "system-claude"]
        });
        let back = d.call("swarm.start", params.clone());
        let mut confirm = params;
        confirm["request_id"] = json!(format!("audio-init-{auto_enabled}"));
        confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
        let started = d.call("swarm.start", confirm);
        assert_eq!(started["status"], "started", "{started}");
        let director_run = started["director"]["overseer_run_id"].as_str().unwrap().to_string();
        d.wait_status(&director_run, |status| status == "running", 15);

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !fs::read_to_string(&trace).unwrap_or_default().contains("\"step\": \"dispatched\"") {
            assert!(std::time::Instant::now() < deadline, "director never dispatched: {}",
                fs::read_to_string(&trace).unwrap_or_default());
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        wait_audio_lines(&audio_log, 1);
        std::thread::sleep(std::time::Duration::from_millis(150));
        let lines = audio_lines(&audio_log);
        assert_eq!(count(&lines, "swarm_initiated"), 1, "auto={auto_enabled}: {lines:?}");
        assert_eq!(count(&lines, "agent_started"), 0,
            "director and worker starts are constituent noise: auto={auto_enabled}: {lines:?}");

        d.kill9();
        d.spawn();
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let after_restart = audio_lines(&audio_log);
        assert_eq!(count(&after_restart, "swarm_initiated"), 1,
            "restart must not replay the live boundary: auto={auto_enabled}: {after_restart:?}");
        record(&format!("initiation.{}+restart", if auto_enabled { "auto" } else { "manual" }), &after_restart);
    }
}

/// AC-285: completion must originate from the real verified objective boundary. While the
/// director waits on its work gate, neither it nor its constituent workers may announce success.
#[test]
fn verified_swarm_completion_plays_once_and_is_not_replayed_on_restart() {
    swarm_completion_case(false, false, false);
}

#[test]
fn recovered_swarm_completion_plays_once_and_is_not_replayed_on_restart() {
    swarm_completion_case(true, false, false);
}

#[test]
fn cancelled_swarm_does_not_announce_completion() {
    swarm_completion_case(false, true, false);
}

#[test]
fn invalidated_swarm_completion_is_dropped_at_the_player_boundary() {
    swarm_completion_case(false, false, true);
}

#[test]
fn partial_swarm_report_with_unresolved_conflict_never_announces_completion() {
    let root = tmp();
    let audio_log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);
    let made = d.call("swarm.create", json!({"category":"Incomplete audio",
        "objective":"Resolve two conflicting findings","allowed_targets":["fixture"]}));
    let run = made["id"].as_str().unwrap();
    d.call("swarm.plan", json!({"id":run,"generation":1,"revision":0,"jobs":[
        {"id":"left","title":"First probe","acceptance":"response evidence"},
        {"id":"right","title":"Second probe","acceptance":"response evidence"}]}));
    for (job, content) in [("left", "response 200"), ("right", "response 403")] {
        let attempt = d.call("swarm.attempt.register", json!({"run_id":run,
            "generation":1,"revision":1,"job_id":job}));
        let artifact = format!("{job}-evidence");
        d.call("swarm.artifact.put", json!({"run_id":run,"job_id":job,
            "attempt_id":attempt["id"],"token":attempt["token"],"artifact_id":artifact,
            "source_revision":1,"kind":"finding","content":content}));
        d.call("swarm.report", json!({"run_id":run,"job_id":job,
            "attempt_id":attempt["id"],"token":attempt["token"],
            "message_id":format!("{job}-result"),"type":"result","revision":1,
            "payload":{"artifact_ids":[artifact],"audit_outcome":"negative"}}));
        d.call("swarm.attempt.confirm_exit", json!({"run_id":run,"generation":1,
            "revision":1,"job_id":job,"attempt_id":attempt["id"]}));
        d.call("swarm.ack", json!({"run_id":run,"message_id":format!("{job}-result"),
            "recipient":"director","generation":1,"revision":1,"phase":"applied"}));
    }
    d.call("swarm.conflict.open", json!({"run_id":run,"generation":1,"revision":1,
        "conflict_id":"disagreement","left_job_id":"left","left_artifact_id":"left-evidence",
        "right_job_id":"right","right_artifact_id":"right-evidence","reason":"Responses disagree"}));
    d.call("swarm.conflict.resolve", json!({"run_id":run,"generation":1,
        "revision":1,"conflict_id":"disagreement","outcome":"unresolved"}));
    let owner = d.call("swarm.director.owner.begin", json!({"run_id":run,"generation":1}));
    let request = json!({"run_id":run,"generation":1,"revision":1,
        "expected_revision":1,"expected_control_revision":0,"owner_token":owner["owner_token"],
        "request_id":"partial-audio","incomplete_reason":"unresolved_conflict",
        "summary":"Two responses disagree","limitations":"No confirmed verdict"});
    assert_eq!(d.call("swarm.partial", request.clone())["status"], "stopped");
    assert_eq!(d.call("swarm.get", json!({"id":run}))["completion"], serde_json::Value::Null);
    std::thread::sleep(std::time::Duration::from_millis(500));
    let before_restart = audio_lines(&audio_log);
    assert_eq!(count(&before_restart, "swarm_complete"), 0, "{before_restart:?}");
    assert_eq!(count(&before_restart, "agent_complete"), 0, "{before_restart:?}");
    d.kill9();
    d.spawn();
    assert_eq!(d.call("swarm.partial", request)["duplicate"], true);
    std::thread::sleep(std::time::Duration::from_millis(500));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "swarm_complete"), 0, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
    record("completion.partial_report_unresolved_conflict+restart", &lines);
}

fn swarm_completion_case(restart_before_completion: bool, cancel: bool, invalidate: bool) {
    let root = tmp();
    let checkout = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let trace = root.path().join("director-trace.jsonl");
    let gate = root.path().join("director-gate");
    let playback_gate = root.path().join("playback-gate");
    let fixture = repo_root().join("fixtures/swarm/s0-start-v1");
    let director = json!({"program":"/usr/bin/python3",
        "args":[fixture.join("director.py"), trace, gate]}).to_string();
    let mut env = vec![
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_SWARM_FIXTURE_DIRECTOR", director.as_str()),
    ];
    if invalidate {
        env.push(("OVERSEER_TEST_AUDIO_COMPLETION_GATE", playback_gate.to_str().unwrap()));
    }
    let mut d = Daemon::start(&env);
    let _pack = pack_enabled(&d);
    d.call("agents.limit.set", json!({"max_active":5}));
    d.call("swarm.policy.set", json!({"scope":"application",
        "allowed_targets":["fixture-local","system-claude"]}));
    let params = json!({"category":"Audio completion",
        "objective":"Verify whole objective completion audio", "repositories":[checkout],
        "allowed_targets":["fixture-local","system-claude"]});
    let back = d.call("swarm.start", params.clone());
    let mut confirm = params;
    confirm["request_id"] = json!("audio-complete");
    confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = d.call("swarm.start", confirm);
    assert_eq!(started["status"], "started", "{started}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while !fs::read_to_string(&trace).unwrap_or_default().contains("\"step\": \"dispatched\"") {
        assert!(std::time::Instant::now() < deadline, "Swarm did not dispatch");
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    assert_eq!(count(&audio_lines(&audio_log), "swarm_complete"), 0);
    if cancel {
        d.call("swarm.stop", json!({"run_id": started["run"]["id"]}));
        std::thread::sleep(std::time::Duration::from_secs(1));
        d.kill9();
        d.spawn();
        std::thread::sleep(std::time::Duration::from_secs(1));
        let lines = audio_lines(&audio_log);
        assert_eq!(count(&lines, "swarm_complete"), 0, "{lines:?}");
        assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
        record("completion.cancelled+restart", &lines);
        return;
    }
    if restart_before_completion {
        d.kill9();
        d.spawn();
        assert_eq!(count(&audio_lines(&audio_log), "swarm_complete"), 0);
    }
    fs::write(format!("{}.replay", gate.display()), "replay").unwrap();
    fs::write(&gate, "open").unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while !fs::read_to_string(&trace).unwrap_or_default().contains("\"step\": \"completed_duplicate\"") {
        assert!(std::time::Instant::now() < deadline, "Swarm did not complete: {}",
            fs::read_to_string(&trace).unwrap_or_default());
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    assert!(fs::read_to_string(&trace).unwrap().contains("\"duplicate\": true"));
    if invalidate {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while !playback_gate.with_extension("waiting").exists() {
            assert!(std::time::Instant::now() < deadline, "completion cue never reached the player");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
        db.execute("INSERT INTO swarm_completion_invalidations(run_id,reason,resource,created_ms)
            VALUES(?1,'fixture contamination','fixture-resource',1)",
            [started["run"]["id"].as_str().unwrap()]).unwrap();
        assert_eq!(count(&audio_lines(&audio_log), "swarm_complete"), 0);
        fs::write(&playback_gate, "release").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        d.kill9();
        d.spawn();
        std::thread::sleep(std::time::Duration::from_millis(500));
        let lines = audio_lines(&audio_log);
        assert_eq!(count(&lines, "swarm_complete"), 0, "{lines:?}");
        assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
        record("completion.invalidated_at_player+restart", &lines);
        return;
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while count(&audio_lines(&audio_log), "swarm_complete") == 0 {
        assert!(std::time::Instant::now() < deadline,
            "verified objective must play Swarm completion: {:?}", audio_lines(&audio_log));
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    d.kill9();
    d.spawn();
    std::thread::sleep(std::time::Duration::from_secs(1));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "swarm_complete"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 0, "constituent success stays silent: {lines:?}");
    record(&format!("completion.{}+duplicate_request+restart",
        if restart_before_completion { "recovered" } else { "verified" }), &lines);
}

/// AC-284 negatives: confirmation that cannot acquire the director slot and an explicitly empty
/// reviewed account pool never reach a live director, so neither may announce Swarm initiation.
#[test]
fn refused_admission_and_queued_swarm_setup_stay_silent() {
    let root = tmp();
    let checkout = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let trace = root.path().join("director-trace.jsonl");
    let gate = root.path().join("director-gate");
    let fixture = repo_root().join("fixtures/swarm/s0-start-v1");
    let director = json!({
        "program": "/usr/bin/python3",
        "args": [fixture.join("director.py"), trace, gate]
    })
    .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_SWARM_FIXTURE_DIRECTOR", director.as_str()),
    ]);
    d.call("agents.limit.set", json!({"max_active": 1}));
    let occupying = run_id(&d.generic(&checkout, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&occupying, |status| status == "running", 10);
    let _pack = pack_enabled(&d);

    let refused_params = json!({
        "category": "Refused audio initiation",
        "objective": "No slot for a director",
        "repositories": [checkout],
        "allowed_targets": ["fixture-local", "system-claude"]
    });
    let refused_back = d.call("swarm.start", refused_params.clone());
    let mut refused_confirm = refused_params;
    refused_confirm["request_id"] = json!("audio-refused");
    refused_confirm["confirm_readback_sha256"] = refused_back["readback_sha256"].clone();
    let refused = d.call("swarm.start", refused_confirm);
    assert_eq!(refused["status"], "blocked", "{refused}");

    let queued_params = json!({
        "category": "Queued audio initiation",
        "objective": "Wait for an allowed account",
        "repositories": [checkout],
        "allowed_targets": []
    });
    let queued_back = d.call("swarm.start", queued_params.clone());
    let mut queued_confirm = queued_params;
    queued_confirm["request_id"] = json!("audio-queued");
    queued_confirm["confirm_readback_sha256"] = queued_back["readback_sha256"].clone();
    let queued = d.call("swarm.start", queued_confirm);
    assert_eq!(queued["status"], "waiting", "{queued}");

    std::thread::sleep(std::time::Duration::from_millis(500));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "swarm_initiated"), 0, "{lines:?}");
    assert_eq!(count(&lines, "agent_started"), 0,
        "the pre-existing run began before Audio Mode was enabled: {lines:?}");
    record("initiation.refused_admission+queued_setup", &lines);
    d.call("run.interrupt", json!({"run_id": occupying}));
}

/// AC-277: a live owner permission decision plays `agent_permission_required` through the pack —
/// the specific permission line, never the generic reply line or the legacy broad attention key.
/// Resolving the permission then lets the task complete with one `agent_complete`.
#[test]
fn a_permission_request_plays_the_permission_line_distinct_from_a_reply() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE"),
        ("FIXTURE_MODE", "permission"),
    ]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "write perm.txt", "title": "permission cue"}),
    ));
    let waiting = d.wait_status(&run, |s| s == "waiting_for_user", 15);
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_permission_required"), 1, "{lines:?}");
    // The permission need must not be mistaken for a plain question (AC-278's line) or the legacy
    // broad key, and must play through the folder pack.
    assert_eq!(count(&lines, "agent_reply_required"), 0, "{lines:?}");
    assert!(lines.iter().all(|l| l.starts_with("folder:")), "{lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");

    // Resolving the permission lets the task finish: exactly one completion, no duplicate need.
    let request_id = waiting["attention"]["request_id"].as_str().unwrap();
    d.call("run.permission", json!({"run_id": run, "request_id": request_id, "allow": true}));
    assert_eq!(d.wait_done(&run, 15)["status"], "completed");
    wait_audio_lines(&audio_log, 3);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_complete"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_permission_required"), 1, "the need announces once: {lines:?}");
}

/// AC-278: a live free-text owner question (a typed `AskUserQuestion`, which is not a yes/no
/// permission) plays `agent_reply_required` through the pack — the specific reply line, distinct
/// from the permission line (`agent_permission_required`) and from the legacy broad key. Answering
/// the question lets the task complete with one `agent_complete`, with no duplicate need.
#[test]
fn a_free_text_question_plays_the_reply_line_distinct_from_a_permission() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        // The typed protocol (claude-2.1.288) is what makes the daemon read an AskUserQuestion as a
        // question that needs a reply rather than rejecting it as an unsupported bool permission.
        ("CLAUDE_FIXTURE_VERSION", "2.1.288"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,CLAUDE_FIXTURE_VERSION"),
        ("FIXTURE_MODE", "reply"),
    ]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "name a file", "title": "reply cue"}),
    ));
    d.wait_status(&run, |s| s == "waiting_for_user", 15);
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let lines = audio_lines(&audio_log);
    // The free-text question plays the reply line, never the permission line (AC-277's line) or the
    // legacy broad key, and it plays through the folder pack.
    assert_eq!(count(&lines, "agent_reply_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_permission_required"), 0, "{lines:?}");
    assert!(lines.iter().all(|l| l.starts_with("folder:")), "{lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");

    // The daemon classified it as a question (not a bool-compatible permission), which is why the
    // reply disposition was stamped.
    let requests = d.call("run.requests", json!({"run_id": run}))["requests"]
        .as_array()
        .unwrap()
        .clone();
    assert_eq!(requests.len(), 1, "{requests:?}");
    assert_eq!(requests[0]["family"], "questions", "{requests:?}");
    assert_eq!(requests[0]["bool_compatible"], false, "{requests:?}");

    // Answering the question resolves the need and lets the task finish: one completion, and the
    // reply line never repeats.
    let answered = d.call(
        "run.request.answer",
        json!({
            "run_id": run,
            "request_key": requests[0]["key"],
            "revision": requests[0]["revision"],
            // The owner answers the single projected question field (field-0), not the raw native
            // question text; the daemon maps the field back to the native request.
            "answer": {"kind": "questions", "answers": {"field-0": ["notes.txt"]}},
        }),
    );
    assert_ne!(answered["error"].is_object(), true, "the answer is accepted: {answered}");
    assert_eq!(d.wait_done(&run, 15)["status"], "completed");
    wait_audio_lines(&audio_log, 3);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_complete"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_reply_required"), 1, "the reply need announces once: {lines:?}");
}

/// AC-279: an authoritative authentication failure that has reached terminal status (so no
/// permitted automatic recovery remains) keeps its semantic class on that status and plays the
/// specific sign-in line. It is not a generic task failure and never uses the blocked/reply lines.
#[test]
fn an_exhausted_auth_failure_plays_the_sign_in_line_instead_of_failed() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE"),
        ("FIXTURE_MODE", "auth"),
    ]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "continue", "title": "sign-in cue"}),
    ));
    assert_eq!(d.wait_done(&run, 15)["status"], "failed");
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));

    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_sign_in_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 0, "authentication is a sign-in need: {lines:?}");
    assert_eq!(count(&lines, "agent_reply_required"), 0, "{lines:?}");
    assert_eq!(count(&lines, "agent_cannot_continue"), 0, "{lines:?}");

    let events = d.call("events.list", json!({"run_id": run, "after": 0, "limit": 500}));
    let status = events["events"].as_array().unwrap().iter().rev()
        .find(|event| event["kind"] == "status" && event["payload"]["status"] == "failed")
        .expect("terminal failed status");
    assert_eq!(status["payload"]["failure_class"], "auth", "{status}");
    assert_eq!(status["payload"]["need"], "sign_in", "{status}");
}

/// Two recorded Claude Code accounts (`fixtures/recorded-accounts/work-claude` and
/// `personal-claude`, replayed by `fixtures/fake-harness/recorded-account.js`: each account's real
/// turns and its real signed-out answer) on one daemon, with the Mac's default login signed out and
/// off. Each account's `mode` file says how it answers now (`ok` or `signed-out`).
struct RecordedClaude {
    d: Daemon,
    _root: tempfile::TempDir,
    _pack: tempfile::TempDir,
    repo: PathBuf,
    audio: PathBuf,
    accounts: [(String, PathBuf); 2],
}

impl RecordedClaude {
    fn start() -> RecordedClaude {
        let root = tmp();
        let repo = repo(&root.path().join("repo"));
        let audio = root.path().join("audio.log");
        let system = root.path().join("system");
        fs::create_dir_all(&system).unwrap();
        let fixture = repo_root().join("fixtures/fake-harness/recorded-account.js").display().to_string();
        let d = Daemon::start(&[
            ("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
            ("OVERSEER_CLAUDE_PATH", &fixture),
            ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
        ]);
        let pack = pack_enabled(&d);
        d.call("account.set_enabled", json!({"id": "system-claude", "enabled": false}));
        let account = |name: &str, recording: &str| {
            let made = d.call("profile.create", json!({"name": name, "harness": "claude"}));
            let home = PathBuf::from(made["home"].as_str().unwrap()).join("claude");
            fs::create_dir_all(&home).unwrap();
            fs::write(home.join("recorded-account.json"), json!({"recording": recording}).to_string()).unwrap();
            (made["id"].as_str().unwrap().to_string(), home)
        };
        let accounts = [account("Work Claude", "work-claude"), account("Personal Claude", "personal-claude")];
        RecordedClaude { d, _root: root, _pack: pack, repo, audio, accounts }
    }
    fn mode(&self, which: usize, mode: &str) {
        fs::write(self.accounts[which].1.join("mode"), mode).unwrap();
    }
    /// A task on the first account whose first turn completes; then that account is signed out
    /// and the owner's next message goes to it.
    fn signed_out_mid_task(&self) -> String {
        self.mode(0, "ok");
        let run = run_id(&self.d.call("task.create", json!({"repo": self.repo, "harness": "claude",
            "profile_id": self.accounts[0].0, "prompt": "Reply OK", "title": "signed out mid-task"})));
        assert_eq!(self.d.wait_done(&run, 20)["status"], "completed");
        wait_audio_line(&self.audio, "folder:agent_complete");
        self.mode(0, "signed-out");
        self.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
        run
    }
}

/// AC-279 stop case (a sign-in lost during a task moves it to another allowed
/// signed-in account, like a usage limit). The task's account is signed out mid-task (Claude Code
/// 2.1.311's recorded answer: `authentication_failed`, "Not logged in · Please run /login") and the
/// agent's other account is signed out too, so no allowed signed-in account is left: the task stops
/// on its own account with one sign-in line, never the failed line, and nothing moves.
#[test]
fn a_sign_in_lost_with_no_other_signed_in_account_left_stops_with_one_sign_in_line() {
    let lab = RecordedClaude::start();
    lab.mode(1, "signed-out");
    assert_eq!(lab.d.call("profile.status", json!({"id": lab.accounts[1].0}))["logged_in"], false);
    let run = lab.signed_out_mid_task();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while lab.d.run(&run)["status"] != "failed" {
        assert!(std::time::Instant::now() < deadline, "the turn never stopped: {}", lab.d.run(&run));
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    wait_audio_line(&lab.audio, "folder:agent_sign_in_required");
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let lines = audio_lines(&lab.audio);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 1, "the first turn only: {lines:?}");
    assert_eq!(count(&lines, "agent_sign_in_required"), 1, "{lines:?}");
    for key in ["agent_failed", "agent_cannot_continue", "agent_reply_required", "agents_need_attention"] {
        assert_eq!(count(&lines, key), 0, "{key}: {lines:?}");
    }
    assert_eq!(lab.d.run(&run)["profile_id"], lab.accounts[0].0.as_str(), "nothing moved");
    let events = lab.d.call("events.list", json!({"run_id": run, "after": 0, "limit": 500}));
    let events = events["events"].as_array().unwrap();
    assert!(!events.iter().any(|e| e["kind"] == "account_switch"), "no switch: {events:?}");
    let status = events.iter().rev().find(|e| e["kind"] == "status" && e["payload"]["status"] == "failed")
        .expect("terminal failed status");
    assert_eq!((status["payload"]["failure_class"].as_str(), status["payload"]["need"].as_str()),
        (Some("auth"), Some("sign_in")), "{status}");
    record("sign_in.signed_out_mid_task+no_signed_in_account_left", &lines);
}

/// AC-279 move case. The task's account is signed out mid-task
/// (Claude Code 2.1.311's recorded signed-out answer) while the agent's other account is signed in,
/// so Continuity moves the task there, as it does for a usage limit. The switch card is all the
/// owner gets: the next turn's completion plays, and never the sign-in or failed line.
#[test]
fn a_sign_in_lost_mid_task_moves_to_a_signed_in_account_with_no_line() {
    let lab = RecordedClaude::start();
    lab.mode(1, "ok");
    assert_eq!(lab.d.call("profile.status", json!({"id": lab.accounts[1].0}))["logged_in"], true);
    let run = lab.signed_out_mid_task();
    let task = lab.d.run(&run)["task_id"].clone();
    // The task, in the run it started in or a successor of it, finishes on the signed-in account.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        let state = lab.d.call("state", json!({}));
        let runs: Vec<&serde_json::Value> = state["runs"].as_array().unwrap().iter().filter(|r| r["task_id"] == task).collect();
        if runs.iter().any(|r| r["status"] == "completed" && r["profile_id"] == lab.accounts[1].0.as_str()) {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "never completed on the signed-in account: {runs:?}");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while count(&audio_lines(&lab.audio), "agent_complete") < 2 {
        assert!(std::time::Instant::now() < deadline, "{:?}", audio_lines(&lab.audio));
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let lines = audio_lines(&lab.audio);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 2, "both turns: {lines:?}");
    for key in ["agent_sign_in_required", "agent_failed", "agent_cannot_continue", "agents_need_attention"] {
        assert_eq!(count(&lines, key), 0, "the move needs nobody: {key}: {lines:?}");
    }
    record("sign_in.signed_out_mid_task+moved_to_signed_in_account", &lines);
}

/// AC-279 stop case with a signed-in account that is off: the agent's other account is
/// signed in but in a group that is off, so it is not a place to move to. The task
/// stops on its own account with one sign-in line, and nothing moves.
#[test]
fn a_sign_in_lost_with_the_signed_in_account_in_a_group_that_is_off_stops_with_one_sign_in_line() {
    let lab = RecordedClaude::start();
    lab.mode(1, "ok");
    let work = lab.d.call("account_group.add", json!({"name": "Work"}))["group"]["id"].as_str().unwrap().to_string();
    lab.d.call("account.move", json!({"id": lab.accounts[1].0, "group_id": work}));
    lab.d.call("account_group.set_enabled", json!({"id": work, "enabled": false}));
    lab.mode(0, "ok");
    let run = run_id(&lab.d.call("task.create", json!({"repo": lab.repo, "harness": "claude",
        "profile_id": lab.accounts[0].0, "prompt": "Reply OK", "title": "the other group off"})));
    assert_eq!(lab.d.wait_done(&run, 20)["status"], "completed");
    wait_audio_line(&lab.audio, "folder:agent_complete");
    lab.mode(0, "signed-out");
    lab.d.call("run.follow_up", json!({"run_id": run, "prompt": "Reply OK again"}));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while lab.d.run(&run)["status"] != "failed" {
        assert!(std::time::Instant::now() < deadline, "the turn never stopped: {}", lab.d.run(&run));
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    wait_audio_line(&lab.audio, "folder:agent_sign_in_required");
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let lines = audio_lines(&lab.audio);
    assert_eq!(count(&lines, "agent_sign_in_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 1, "the first turn only: {lines:?}");
    for key in ["agent_failed", "agent_cannot_continue", "agents_need_attention"] {
        assert_eq!(count(&lines, key), 0, "{key}: {lines:?}");
    }
    let task = lab.d.run(&run)["task_id"].clone();
    let state = lab.d.call("state", json!({}));
    assert!(!state["runs"].as_array().unwrap().iter()
        .any(|r| r["task_id"] == task && r["profile_id"] == lab.accounts[1].0.as_str()), "nothing moved into the group that is off");
    record("sign_in.signed_out_mid_task+signed_in_account_group_off", &lines);
}

/// AC-281: a logical task that ends unsuccessfully (recovery already exhausted — a generic harness
/// has none) plays the distinct `agent_failed` line, never completion or the legacy broad key.
#[test]
fn a_terminal_task_failure_plays_the_failed_line() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let failed = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 3"]));
    assert_eq!(d.wait_done(&failed, 10)["status"], "failed");
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 1, "{lines:?}");
    // A failure is never a completion and never the legacy attention key.
    assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");
}

fn terminal_claude_failure(mode: &str, title: &str) -> Vec<String> {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_MODE", mode),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE"),
    ]);
    let _pack = pack_enabled(&d);
    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "perform the required work", "title": title}),
    ));
    assert_eq!(d.wait_done(&run, 15)["status"], "failed");
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));
    audio_lines(&audio_log)
}

/// AC-281: a harness that reports an unsuccessful terminal result is a logical task failure, not
/// merely a failed subprocess exit.
#[test]
fn a_terminal_harness_failure_plays_the_failed_line() {
    let lines = terminal_claude_failure("ordinary-failure", "terminal harness failure");
    assert_eq!(count(&lines, "agent_failed"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
}

/// AC-281: a failed required tool command becomes audible only when the agent itself ends the task
/// unsuccessfully; intermediate failed commands are covered by the repairable negatives below.
#[test]
fn a_terminal_tool_failure_plays_the_failed_line() {
    let lines = terminal_claude_failure("tool-terminal-failure", "terminal tool failure");
    assert_eq!(count(&lines, "agent_failed"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
}

/// AC-281: terminal validation failure has the same final semantic outcome while validation that
/// is still being repaired stays silent.
#[test]
fn a_terminal_validation_failure_plays_the_failed_line() {
    let lines = terminal_claude_failure("validation-terminal-failure", "terminal validation failure");
    assert_eq!(count(&lines, "agent_failed"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 0, "{lines:?}");
}

/// AC-282: an active top-level agent whose supervisor is lost mid-run (reattach impossible — the
/// process is gone) plays the distinct `agent_stopped_unexpectedly` line, not `agent_failed`.
#[test]
fn a_lost_supervisor_plays_stopped_unexpectedly() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&run, |s| s == "running", 10);
    wait_audio_lines(&audio_log, 1);
    let (shim, _) = launch_info(&d, &run);
    signal(shim["shim_pid"].as_i64().unwrap(), 9); // the supervisor is lost
    assert_eq!(d.wait_done(&run, 15)["status"], "disconnected");
    wait_audio_lines(&audio_log, 2);
    signal(shim["child_pid"].as_i64().unwrap(), 9);
    std::thread::sleep(std::time::Duration::from_millis(300));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_stopped_unexpectedly"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 0, "an unexpected loss is not a clean failure: {lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");

    d.kill9();
    d.spawn();
    std::thread::sleep(std::time::Duration::from_millis(1200));
    assert_eq!(count(&audio_lines(&audio_log), "agent_stopped_unexpectedly"), 1,
        "restart must not replay the historical loss");
}

/// AC-282: an externally killed harness is an execution crash, even though AC-06 retains the
/// lifecycle status `failed`; the structured terminal class selects the unexpected-stop line.
#[test]
fn a_crashed_harness_process_plays_stopped_unexpectedly() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&run, |s| s == "running", 10);
    wait_audio_lines(&audio_log, 1);
    let (shim, _) = launch_info(&d, &run);
    signal(shim["child_pid"].as_i64().unwrap(), 9);
    let crashed = d.wait_done(&run, 15);
    assert_eq!(crashed["status"], "failed", "AC-06 lifecycle compatibility: {crashed}");
    let status = d.events(&run).into_iter().rev()
        .find(|event| event["kind"] == "status" && event["payload"]["status"] == "failed")
        .expect("terminal crash status");
    assert_eq!(status["payload"]["failure_class"], "unexpected_process_loss", "{status}");
    wait_audio_lines(&audio_log, 2);
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_stopped_unexpectedly"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 0, "a process crash is not a task result: {lines:?}");
}

/// AC-282 positives and negatives around reattachment: a brief daemon loss and successful restore
/// are silent, but a later live supervisor loss after that restore is announced once.
#[test]
fn a_short_disconnect_reattaches_silently_then_a_live_loss_announces() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&run, |s| s == "running", 10);
    wait_audio_lines(&audio_log, 1);
    let (shim, _) = launch_info(&d, &run);
    d.kill9();
    std::thread::sleep(std::time::Duration::from_millis(200));
    d.spawn();
    assert_eq!(d.wait_status(&run, |s| s == "running", 10)["status"], "running");
    std::thread::sleep(std::time::Duration::from_millis(1200));
    assert_eq!(count(&audio_lines(&audio_log), "agent_stopped_unexpectedly"), 0,
        "short disconnect, daemon shutdown and successful reattach stay silent");

    signal(shim["shim_pid"].as_i64().unwrap(), 9);
    assert_eq!(d.wait_done(&run, 15)["status"], "disconnected");
    wait_audio_lines(&audio_log, 2);
    signal(shim["child_pid"].as_i64().unwrap(), 9);
    assert_eq!(count(&audio_lines(&audio_log), "agent_stopped_unexpectedly"), 1,
        "a later unrecoverable live transport loss announces once");
}

/// AC-282 freshness: durable resolution during the delayed verdict cancels stale playback.
#[test]
fn an_unexpected_loss_resolved_before_playback_stays_silent() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&run, |s| s == "running", 10);
    wait_audio_lines(&audio_log, 1);
    let (shim, _) = launch_info(&d, &run);
    signal(shim["shim_pid"].as_i64().unwrap(), 9);
    assert_eq!(d.wait_done(&run, 15)["status"], "disconnected");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(std::time::Duration::from_secs(5)).unwrap();
    db.execute("UPDATE runs SET status='running',exit_reason=NULL,ended_ms=NULL WHERE id=?1", [&run]).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1200));
    signal(shim["child_pid"].as_i64().unwrap(), 9);
    assert_eq!(count(&audio_lines(&audio_log), "agent_stopped_unexpectedly"), 0,
        "a resolved durable status cancels the pending stale cue");
}

/// AC-282 startup freshness: a loss discovered while reconciliation runs predates Audio Mode's
/// subscription and is never replayed after startup.
#[test]
fn a_loss_discovered_during_daemon_startup_stays_silent() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&run, |s| s == "running", 10);
    wait_audio_lines(&audio_log, 1);
    let (shim, _) = launch_info(&d, &run);
    d.kill9();
    signal(shim["child_pid"].as_i64().unwrap(), 9);
    signal(shim["shim_pid"].as_i64().unwrap(), 9);
    std::thread::sleep(std::time::Duration::from_millis(300));
    d.spawn();
    assert_eq!(d.run(&run)["status"], "disconnected");
    std::thread::sleep(std::time::Duration::from_millis(1200));
    assert_eq!(count(&audio_lines(&audio_log), "agent_stopped_unexpectedly"), 0,
        "startup-discovered history must not play after the subscription begins");
}

/// AC-282 negative: an agent the owner stops is expected, not an unexpected loss, so nothing plays
/// after its start on the twelve-line path.
#[test]
fn an_owner_requested_stop_is_silent_on_the_twelve_line_path() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 30"]));
    d.wait_status(&run, |s| s == "running", 10);
    wait_audio_lines(&audio_log, 1);
    d.call("run.interrupt", json!({"run_id": run}));
    assert_eq!(d.wait_done(&run, 15)["status"], "interrupted");
    std::thread::sleep(std::time::Duration::from_millis(500));
    let lines = audio_lines(&audio_log);
    assert_eq!(lines, vec!["folder:agent_started".to_string()], "{lines:?}");
}

/// AC-280 negatives: ordinary owner additions may wait behind active work, and Stop deliberately
/// pauses that queue. Neither is exhausted recovery or an owner blocker, so the selected pack must
/// never play `agent_cannot_continue`.
#[test]
fn ordinary_queueing_and_a_deliberately_paused_queue_do_not_play_cannot_continue() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_MODE", "slow"),
        ("FIXTURE_SLOW_MS", "30000"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE,FIXTURE_SLOW_MS",
        ),
    ]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "keep working", "title": "queue silence"}),
    ));
    d.wait_status(&run, |s| s == "running", 15);
    let queued = d.call(
        "run.queue",
        json!({"run_id": run, "text": "ordinary addition", "source": "owner"}),
    );
    assert_eq!(queued["delivery"], "queued", "{queued}");
    assert_eq!(d.call("run.queued", json!({"run_id":run}))["queued"].as_array().unwrap().len(), 1);
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert_eq!(count(&audio_lines(&audio_log), "agent_cannot_continue"), 0);

    d.call("run.interrupt", json!({"run_id": run}));
    assert_eq!(d.wait_done(&run, 15)["status"], "interrupted");
    assert_eq!(d.call("run.queued", json!({"run_id":run}))["paused"], true);
    std::thread::sleep(std::time::Duration::from_millis(300));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_cannot_continue"), 0, "{lines:?}");
    assert_eq!(lines, vec!["folder:agent_started".to_string()], "{lines:?}");
}

/// AC-280 negative: a tool/test problem the agent can see and report is ordinary agent work, not
/// an exhausted owner blocker. It may complete with a failing-test report, but never uses the
/// cannot-continue line.
#[test]
fn an_agent_solvable_test_failure_does_not_play_cannot_continue() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_MODE", "tested-fail"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE"),
    ]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "implement and test", "title": "solvable failure"}),
    ));
    assert_eq!(d.wait_done(&run, 15)["status"], "completed");
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_cannot_continue"), 0, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 0, "a repairable validation failure is not terminal: {lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 1, "{lines:?}");
}

/// AC-283: two distinct top-level agents that each acquire an owner-actionable permission need
/// within the coalescing window announce the plural `agents_need_attention` line (not the reply
/// line). The aggregate counts distinct agents, so it fires exactly once.
#[test]
fn two_agents_needing_permission_coalesce_to_the_plural_line() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let barrier = root.path().join("release-permissions");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "250"),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_PERMISSION_BARRIER"),
        ("FIXTURE_MODE", "permission"),
        ("FIXTURE_PERMISSION_BARRIER", barrier.to_str().unwrap()),
    ]);
    let _pack = pack_enabled(&d);

    let one = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "one", "title": "permission one"})));
    let two = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "two", "title": "permission two"})));
    d.wait_status(&one, |s| s == "running", 10);
    d.wait_status(&two, |s| s == "running", 10);
    // Release both permission requests at once so the two needs fall inside one window.
    fs::write(&barrier, b"go").unwrap();
    d.wait_status(&one, |s| s == "waiting_for_user", 15);
    d.wait_status(&two, |s| s == "waiting_for_user", 15);
    // One or two start cues can already be present when the status waits return, depending on
    // whether the burst gate coalesced them. Wait for the aggregate itself instead of racing the
    // configured 250 ms need-coalescing window or assuming a total line count.
    wait_audio_line(&audio_log, "folder:agents_need_attention");
    let lines = audio_lines(&audio_log);
    // Two distinct agents with needs in the window announce the one plural line.
    assert_eq!(count(&lines, "agents_need_attention"), 1, "{lines:?}");
    // The plural REPLACES the individual lines (AC-283): the first agent's own need line is held
    // for the window and dropped once the second need joins, so no individual need line plays.
    assert_eq!(
        count(&lines, "agent_permission_required"),
        0,
        "the plural replaces, not follows, the individual lines: {lines:?}"
    );
    // The needs are permissions, never the reply line, and the legacy broad key never plays.
    assert_eq!(count(&lines, "agent_reply_required"), 0, "{lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");
    for run in [&one, &two] {
        d.call("run.interrupt", json!({"run_id": run}));
    }
}

fn two_permission_needs(window_ms: &str) ->
    (tempfile::TempDir, Daemon, tempfile::TempDir, PathBuf, String, String)
{
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let barrier = root.path().join("release-permissions");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", window_ms),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_PERMISSION_BARRIER"),
        ("FIXTURE_MODE", "permission"),
        ("FIXTURE_PERMISSION_BARRIER", barrier.to_str().unwrap()),
    ]);
    let pack = pack_enabled(&d);
    let one = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "one", "title": "permission one"})));
    let two = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "two", "title": "permission two"})));
    d.wait_status(&one, |s| s == "running", 10);
    d.wait_status(&two, |s| s == "running", 10);
    fs::write(&barrier, b"go").unwrap();
    d.wait_status(&one, |s| s == "waiting_for_user", 15);
    d.wait_status(&two, |s| s == "waiting_for_user", 15);
    (root, d, pack, audio_log, one, two)
}

/// AC-283 mixed kinds: permission, free-text reply and exhausted sign-in needs from three distinct
/// top-level agents share one batch and produce only the plural selected-pack line.
#[test]
fn mixed_permission_reply_and_sign_in_needs_play_one_plural_line() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let barrier = root.path().join("release-permission");
    let mode = root.path().join("claude-mode");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "2000"),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_VERSION", "2.1.288"),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
        ("FIXTURE_PERMISSION_BARRIER", barrier.to_str().unwrap()),
        ("FIXTURE_ATTENTION_BARRIER", barrier.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_VERSION,CLAUDE_FIXTURE_MODE_FILE,FIXTURE_PERMISSION_BARRIER,FIXTURE_ATTENTION_BARRIER"),
    ]);
    let _pack = pack_enabled(&d);
    let ready = |mode: &str| {
        let signal = barrier.with_file_name(format!("release-permission.{mode}.ready"));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        while !signal.exists() {
            assert!(std::time::Instant::now() < deadline, "{mode} fixture never reached its attention barrier");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    };

    fs::write(&mode, "permission").unwrap();
    let permission = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "permission", "title": "permission"})));
    d.wait_status(&permission, |s| s == "running", 10);
    ready("permission");

    fs::write(&mode, "reply").unwrap();
    let reply = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "reply", "title": "reply"})));
    ready("reply");

    fs::write(&mode, "auth").unwrap();
    let sign_in = run_id(&d.call("task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "sign in", "title": "sign in"})));
    ready("auth");
    fs::write(&barrier, b"go").unwrap();
    d.wait_status(&reply, |s| s == "waiting_for_user", 15);
    assert_eq!(d.wait_done(&sign_in, 15)["status"], "failed");
    d.wait_status(&permission, |s| s == "waiting_for_user", 15);

    std::thread::sleep(std::time::Duration::from_millis(2300));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agents_need_attention"), 1, "{lines:?}");
    for individual in ["agent_permission_required", "agent_reply_required", "agent_sign_in_required"] {
        assert_eq!(count(&lines, individual), 0, "plural replaces {individual}: {lines:?}");
    }
    d.call("run.interrupt", json!({"run_id": permission}));
    d.call("run.interrupt", json!({"run_id": reply}));
}

/// AC-283 playback freshness: resolving one of two needs before the batch deadline plays the one
/// surviving individual; resolving both produces no attention cue.
#[test]
fn plural_batch_resolves_down_to_one_or_zero_before_playback() {
    // The window is long enough for the interrupts to land inside it on a loaded machine; the test
    // then waits for what is played, never for a fixed time.
    {
        let (_root, d, _pack, audio_log, one, two) = two_permission_needs("3000");
        d.call("run.interrupt", json!({"run_id": one}));
        d.wait_status(&one, |s| s == "interrupted", 15);
        let lines = wait_count(&audio_log, "agent_permission_required", 1);
        assert_eq!(count(&lines, "agents_need_attention"), 0, "{lines:?}");
        assert_eq!(count(&lines, "agent_permission_required"), 1,
            "the one surviving live need keeps its specific line: {lines:?}");
        d.call("run.interrupt", json!({"run_id": two}));
    }
    {
        let (root, d, _pack, audio_log, one, two) = two_permission_needs("3000");
        d.call("run.interrupt", json!({"run_id": one}));
        d.call("run.interrupt", json!({"run_id": two}));
        d.wait_status(&one, |s| s == "interrupted", 15);
        d.wait_status(&two, |s| s == "interrupted", 15);
        // A later need's own line comes after anything the emptied batch could still have played:
        // once it is there, the two resolved needs were silent.
        let later = run_id(&d.call("task.create",
            json!({"repo": root.path().join("repo"), "harness": "claude", "prompt": "three", "title": "permission three"})));
        d.wait_status(&later, |s| s == "waiting_for_user", 15);
        let lines = wait_count(&audio_log, "agent_permission_required", 1);
        assert_eq!(count(&lines, "agents_need_attention"), 0, "{lines:?}");
        assert_eq!(count(&lines, "agent_permission_required"), 1,
            "zero surviving needs stay silent; only the later need speaks: {lines:?}");
        d.call("run.interrupt", json!({"run_id": later}));
    }
}

/// The audio cues once `key` has played `n` times (15 s at most, for a loaded machine).
fn wait_count(path: &Path, key: &str, n: usize) -> Vec<String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        let lines = audio_lines(path);
        if count(&lines, key) >= n || std::time::Instant::now() >= deadline {
            return lines;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

/// AC-283 restart freshness: an in-memory plural candidate is dropped on daemon restart and the
/// durable historical waiting statuses are not replayed into a stale aggregate.
#[test]
fn pending_plural_is_not_replayed_after_daemon_restart() {
    let (_root, mut d, _pack, audio_log, one, two) = two_permission_needs("900");
    d.kill9();
    d.spawn();
    std::thread::sleep(std::time::Duration::from_millis(1200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agents_need_attention"), 0, "{lines:?}");
    assert_eq!(count(&lines, "agent_permission_required"), 0, "{lines:?}");
    d.call("run.interrupt", json!({"run_id": one}));
    d.call("run.interrupt", json!({"run_id": two}));
}

/// AC-283 (a single need still speaks): one owner need, with no second distinct need to join its
/// window, plays its own individual line once the window closes. The line is deferred for the
/// window (so a second need could have replaced it with the plural), never dropped.
#[test]
fn a_single_need_plays_its_individual_line_after_the_window() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "250"),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE"),
        ("FIXTURE_MODE", "permission"),
    ]);
    let _pack = pack_enabled(&d);

    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "one", "title": "single need"}),
    ));
    d.wait_status(&run, |s| s == "waiting_for_user", 15);
    // agent_started plays at once; the permission line only after the 250 ms window closes.
    wait_audio_lines(&audio_log, 2);
    std::thread::sleep(std::time::Duration::from_millis(150));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_permission_required"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agents_need_attention"), 0, "a lone need is never plural: {lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");
    d.call("run.interrupt", json!({"run_id": run}));
}

/// AC-283 (window boundary): a second need that arrives only after the first need's window has
/// already closed is a fresh lone need, not a second-in-window. Each plays its own individual line
/// and the plural never fires, so a stale earlier need cannot be coalesced into a misleading plural.
/// The need window is set wider than the identical-key burst gate so the two individual lines are
/// each played rather than deduplicated.
#[test]
fn a_need_after_the_window_closes_plays_its_own_individual_line() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let barrier = root.path().join("release-permissions");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", "900"),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_PERMISSION_BARRIER"),
        ("FIXTURE_MODE", "permission"),
        ("FIXTURE_PERMISSION_BARRIER", barrier.to_str().unwrap()),
    ]);
    let _pack = pack_enabled(&d);

    // The first agent reaches its permission need; once its window closes, it plays its own line.
    let one = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "one", "title": "need one"}),
    ));
    d.wait_status(&one, |s| s == "running", 10);
    fs::write(&barrier, b"go").unwrap();
    d.wait_status(&one, |s| s == "waiting_for_user", 15);
    wait_audio_lines(&audio_log, 2); // agent_started + agent_permission_required for the first need
    assert_eq!(count(&audio_lines(&audio_log), "agent_permission_required"), 1);

    // The second agent is created only after the first window closed (the barrier is already
    // released, so it reaches its need on its own): a fresh lone need, outside the first window.
    let two = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "two", "title": "need two"}),
    ));
    d.wait_status(&two, |s| s == "waiting_for_user", 15);
    wait_audio_lines(&audio_log, 4); // + agent_started + agent_permission_required for the second
    std::thread::sleep(std::time::Duration::from_millis(150));
    let lines = audio_lines(&audio_log);
    // Two separate lone needs: each its own individual line, and never the plural.
    assert_eq!(count(&lines, "agent_permission_required"), 2, "{lines:?}");
    assert_eq!(count(&lines, "agents_need_attention"), 0, "{lines:?}");
    assert!(lines.iter().all(|l| !l.contains("agent_needs_attention")), "{lines:?}");
    for run in [&one, &two] {
        d.call("run.interrupt", json!({"run_id": run}));
    }
}

/// AC-275: a start refused at admission, a launch whose program cannot start, and a daemon
/// restart never announce a start.
#[test]
fn refused_and_failed_launches_and_a_restart_stay_silent() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap())]);
    let _pack = pack_enabled(&d);
    d.call("agents.limit.set", json!({"max_active": 1}));

    let first = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "sleep 2"]));
    wait_audio_line(&audio_log, "folder:agent_started");
    let refused = d.try_call("task.create", json!({"repo": repo, "harness": "generic", "workspace_mode": "worktree",
        "program": "/bin/sh", "args": ["-c", "exit 0"], "prompt": "", "title": "refused"}));
    assert!(refused.as_ref().is_err_and(|e| e.contains("agent limit")), "{refused:?}");
    std::thread::sleep(std::time::Duration::from_millis(900));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "a refused start is silent: {lines:?}");
    assert_eq!(d.wait_done(&first, 15)["status"], "completed");

    let missing = run_id(&d.generic(&repo, "worktree", "/nonexistent/overseer-ac275-program", &[]));
    let ended = d.wait_done(&missing, 15);
    assert_ne!(ended["status"], "completed", "{ended}");
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "a program that never ran did not start: {lines:?}");

    let before = audio_lines(&audio_log);
    d.kill9();
    d.spawn();
    std::thread::sleep(std::time::Duration::from_millis(1500));
    assert_eq!(audio_lines(&audio_log), before, "restart replays no start");
}

/// AC-275: a later turn of the same agent (a follow-up) is not a new start.
#[test]
fn a_follow_up_turn_does_not_announce_a_second_start() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let fixture = repo_root()
        .join("fixtures/fake-harness/claude-fixture.js")
        .display()
        .to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE"),
        ("FIXTURE_MODE", "echo"),
    ]);
    let _pack = pack_enabled(&d);
    let run = run_id(&d.call(
        "task.create",
        json!({"repo": repo, "harness": "claude", "prompt": "first", "title": "follow-up start"}),
    ));
    assert_eq!(d.wait_done(&run, 15)["status"], "completed");
    wait_audio_line(&audio_log, "folder:agent_complete");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    while count(&audio_lines(&audio_log), "agent_complete") < 2 && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    std::thread::sleep(std::time::Duration::from_millis(300));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "a later turn is not a start: {lines:?}");
}

fn claude_need_daemon(audio_log: &Path, mode: &str, version: &str, window_ms: &str, shape: &str) -> Daemon {
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_AUDIO_NEED_WINDOW_MS", window_ms),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_VERSION", version),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,CLAUDE_FIXTURE_VERSION,FIXTURE_REPLY_SHAPE"),
        ("FIXTURE_MODE", mode),
        ("FIXTURE_REPLY_SHAPE", shape),
    ])
}

/// AC-278: a structured single-choice question and a multi-question form (a choice plus a
/// free-text clarification) each play one `agent_reply_required`, never the permission line, and
/// answering every field lets the task finish with no second reply line.
#[test]
fn structured_questions_and_forms_play_one_reply_line() {
    for shape in ["options", "form"] {
        let root = tmp();
        let repo = repo(&root.path().join("repo"));
        let audio_log = root.path().join("audio.log");
        let d = claude_need_daemon(&audio_log, "reply", "2.1.288", "300", shape);
        let _pack = pack_enabled(&d);
        let run = run_id(&d.call("task.create",
            json!({"repo": repo, "harness": "claude", "prompt": "name a file", "title": "form cue"})));
        d.wait_status(&run, |s| s == "waiting_for_user", 15);
        wait_audio_line(&audio_log, "folder:agent_reply_required");
        let requests = d.call("run.requests", json!({"run_id": run}))["requests"].as_array().unwrap().clone();
        assert_eq!(requests.len(), 1, "{shape}: {requests:?}");
        assert_eq!(requests[0]["family"], "questions", "{shape}: {requests:?}");
        let mut answers = json!({"field-0": ["notes.txt"]});
        if shape == "form" {
            answers["field-1"] = json!(["the api folder"]);
        }
        let answered = d.call("run.request.answer", json!({"run_id": run, "request_key": requests[0]["key"],
            "revision": requests[0]["revision"], "answer": {"kind": "questions", "answers": answers}}));
        assert_ne!(answered["error"].is_object(), true, "{shape}: {answered}");
        assert_eq!(d.wait_done(&run, 15)["status"], "completed", "{shape}");
        wait_audio_line(&audio_log, "folder:agent_complete");
        std::thread::sleep(std::time::Duration::from_millis(400));
        let lines = audio_lines(&audio_log);
        assert_eq!(count(&lines, "agent_reply_required"), 1, "{shape}: {lines:?}");
        assert_eq!(count(&lines, "agent_permission_required"), 0, "{shape}: {lines:?}");
        assert_eq!(count(&lines, "agent_sign_in_required"), 0, "{shape}: {lines:?}");
        assert_eq!(count(&lines, "agent_complete"), 1, "{shape}: {lines:?}");
        record(&format!("reply.{shape}+answered"), &lines);
    }
}

/// AC-277/AC-278 freshness: a question or permission the owner answers, or work that is stopped,
/// before the coalescing window closes is obsolete at playback and plays nothing.
#[test]
fn needs_answered_or_withdrawn_before_playback_stay_silent() {
    for (mode, version, withdraw) in [("reply", "2.1.288", false), ("reply", "2.1.288", true),
        ("permission", "2.1.246", false), ("permission", "2.1.246", true)] {
        let root = tmp();
        let repo = repo(&root.path().join("repo"));
        let audio_log = root.path().join("audio.log");
        let d = claude_need_daemon(&audio_log, mode, version, "2000", "");
        let _pack = pack_enabled(&d);
        let run = run_id(&d.call("task.create",
            json!({"repo": repo, "harness": "claude", "prompt": "ask", "title": "stale need"})));
        let waiting = d.wait_status(&run, |s| s == "waiting_for_user", 15);
        if withdraw {
            d.call("run.interrupt", json!({"run_id": run}));
            d.wait_status(&run, |s| s != "waiting_for_user", 10);
        } else if mode == "reply" {
            let requests = d.call("run.requests", json!({"run_id": run}))["requests"].as_array().unwrap().clone();
            d.call("run.request.answer", json!({"run_id": run, "request_key": requests[0]["key"],
                "revision": requests[0]["revision"],
                "answer": {"kind": "questions", "answers": {"field-0": ["notes.txt"]}}}));
        } else {
            d.call("run.permission", json!({"run_id": run,
                "request_id": waiting["attention"]["request_id"], "allow": true}));
        }
        std::thread::sleep(std::time::Duration::from_millis(3000));
        let lines = audio_lines(&audio_log);
        let case = format!("{mode}.{}", if withdraw { "withdrawn" } else { "answered" });
        for key in ["agent_reply_required", "agent_permission_required", "agents_need_attention"] {
            assert_eq!(count(&lines, key), 0, "{case}: {key} is stale at playback: {lines:?}");
        }
        record(&format!("{case}_before_playback"), &lines);
    }
}

/// AC-276: an agent with a goal finishes a turn while its owner check is still pending, then is
/// told "not yet" and does a continuation turn. Neither the pending validation nor the
/// intermediate turn is the task's completion; the goal holding is, once. A restart replays nothing.
#[test]
fn a_goal_announces_completion_once_when_it_holds_not_at_each_turn() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()), ("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let _pack = pack_enabled(&d);
    let run = run_id(&d.generic(&repo, "current", "/bin/sh", &["-c", "sleep 1; printf 'worked\\n' >> steps.txt"]));
    let set = d.call("goal.set", json!({"run_id": run, "condition": "Two work steps are complete.", "check": {"kind": "owner"},
        "limits": {"continuations": 3, "duration_ms": 60000}}));
    assert_eq!(set["state"], "working", "{set}");
    let owner_check = |n: usize| {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        loop {
            let goal = d.call("goal.get", json!({"run_id": run}));
            let turns = d.call("run.turns", json!({"run_id": run})).as_array().unwrap().len();
            if turns == n && goal["state"] == "waiting_on_you" && goal["owner_check"]["status"] == "pending" {
                return goal;
            }
            assert!(std::time::Instant::now() < deadline, "no owner check for turn {n}: {goal}");
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    };
    let first = owner_check(1);
    std::thread::sleep(std::time::Duration::from_millis(1200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_complete"), 0, "a pending owner check is unresolved validation: {lines:?}");
    d.call("goal.answer", json!({"run_id": run, "revision": first["revision"], "turn_id": first["owner_check"]["turn_id"],
        "answer": "not_yet", "reason": "Only one step is complete; do another."}));
    let second = owner_check(2);
    std::thread::sleep(std::time::Duration::from_millis(1200));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_complete"), 0, "a continuation turn is intermediate: {lines:?}");
    let done = d.call("goal.answer", json!({"run_id": run, "revision": second["revision"], "turn_id": second["owner_check"]["turn_id"],
        "answer": "holds", "reason": "Both steps are complete."}));
    assert_eq!(done["state"], "done", "{done}");
    wait_audio_line(&audio_log, "folder:agent_complete");
    std::thread::sleep(std::time::Duration::from_millis(500));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_failed"), 0, "{lines:?}");
    d.kill9();
    d.spawn();
    std::thread::sleep(std::time::Duration::from_millis(1500));
    assert_eq!(audio_lines(&audio_log), lines, "restart replays nothing");
    record("complete.goal_pending_check+continuation+holds+restart", &lines);
}

/// AC-275: an agent Overseer proposes and the owner approves starts once, like a manual start;
/// Overseer's own turns never announce, and a proposal the owner declines starts nothing.
#[test]
fn an_approved_proposal_starts_once_and_a_declined_one_is_silent() {
    let root = tmp();
    let checkout = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let mode_file = root.path().join("mode");
    std::fs::write(&mode_file, "echo").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUDIO_LOG", audio_log.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", &fixture),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
    ]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let _pack = pack_enabled(&d);
    let seed = run_id(&d.call("task.create", json!({"repo": checkout, "harness": "claude", "prompt": "look around", "title": "Seed"})));
    assert_eq!(d.wait_done(&seed, 30)["status"], "completed");
    wait_audio_line(&audio_log, "folder:agent_complete");

    let propose = |text: &str| -> serde_json::Value {
        std::fs::write(&mode_file, "overseer").unwrap();
        let before = d.call("overseer.session", json!({}))["proposals"].as_array().map_or(0, Vec::len);
        d.call("overseer.send", json!({"text": text, "surface": "ctl", "harness": "claude"}));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        loop {
            let s = d.call("overseer.session", json!({}));
            let proposals = s["proposals"].as_array().cloned().unwrap_or_default();
            if proposals.len() > before && !["queued", "starting", "running"].contains(&s["run_status"].as_str().unwrap_or("")) {
                std::fs::write(&mode_file, "echo").unwrap();
                return proposals.last().unwrap().clone();
            }
            assert!(std::time::Instant::now() < deadline, "no proposal for {text:?}: {s}");
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    };
    let runs = |d: &Daemon| d.runs().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();

    let declined = propose("start an agent to tidy the changelog");
    let before = runs(&d);
    let answer = d.call("overseer.answer", json!({"id": declined["id"], "yes": false, "surface": "ctl", "by": "owner"}));
    assert_eq!(answer["state"], "no", "{answer}");
    std::thread::sleep(std::time::Duration::from_millis(1200));
    assert_eq!(runs(&d), before, "a declined proposal starts nothing");
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "only the seed has started: {lines:?}");

    let approved = propose("start an agent to tidy the readme");
    let before = runs(&d);
    let answer = d.call("overseer.answer", json!({"id": approved["id"], "yes": true, "surface": "ctl", "by": "owner"}));
    assert_eq!(answer["state"], "yes", "{answer}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    let started = loop {
        if let Some(id) = runs(&d).into_iter().find(|id| !before.contains(id)) {
            break id;
        }
        assert!(std::time::Instant::now() < deadline, "no agent after {answer}");
        std::thread::sleep(std::time::Duration::from_millis(100));
    };
    assert_eq!(d.wait_done(&started, 30)["status"], "completed");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while count(&audio_lines(&audio_log), "agent_complete") < 2 && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    std::thread::sleep(std::time::Duration::from_millis(500));
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 2, "the seed and the approved agent, never Overseer: {lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 2, "{lines:?}");
    // Each open proposal is Overseer asking the owner: its own reply line, never a start.
    assert_eq!(count(&lines, "agent_reply_required"), 2, "{lines:?}");
    record("start.approved_proposal+declined_proposal", &lines);
}

/// AC-275/AC-276: an agent whose turn delegates to a native child that delegates again (Claude
/// Code `Agent` tool calls, `claude-fixture.js` mode `nested`) is one top-level start and one
/// completion; the child and grandchild runs stay silent.
#[test]
fn native_children_neither_start_nor_complete_aloud() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let audio_log = root.path().join("audio.log");
    let d = claude_need_daemon(&audio_log, "nested", "2.1.246", "300", "");
    let _pack = pack_enabled(&d);
    let run = run_id(&d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": "delegate", "title": "nested"})));
    assert_eq!(d.wait_done(&run, 20)["status"], "completed");
    wait_audio_line(&audio_log, "folder:agent_complete");
    std::thread::sleep(std::time::Duration::from_millis(800));
    let children: Vec<serde_json::Value> = d.runs().into_iter().filter(|r| r["parent_run_id"].is_string()).collect();
    assert!(children.len() >= 2, "a child and a grandchild were recorded: {children:?}");
    let lines = audio_lines(&audio_log);
    assert_eq!(count(&lines, "agent_started"), 1, "{lines:?}");
    assert_eq!(count(&lines, "agent_complete"), 1, "{lines:?}");
    record("start.native_children", &lines);
}
