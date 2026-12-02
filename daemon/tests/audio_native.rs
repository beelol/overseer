//! Audio Mode lines for native owner requests across harnesses (AC-277, AC-278, AC-279). The
//! harness frames are the frozen installed-shape vectors in
//! `fixtures/transcripts/ac274/native-vectors.json` (Codex app-server 0.158.0 schemas, Claude Code
//! 2.1.288 source excerpts; see that folder's README and provenance.json), played through the
//! real fixture stdout, shim and daemon. The daemon writes each cue it would play to the test sink
//! (`OVERSEER_TEST_AUDIO_LOG`) as `folder:<key>`. Synthetic pack; no owner audio, no paid turn.
mod common;

use common::*;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const KEYS: [&str; 12] = ["agent_started", "agent_complete", "agent_permission_required", "agent_reply_required",
    "agent_sign_in_required", "agent_cannot_continue", "agent_failed", "agent_stopped_unexpectedly",
    "agents_need_attention", "swarm_initiated", "swarm_complete", "swarm_needs_attention"];
const DONE: &str = "native-audio-frames-sent";

fn vector(name: &str) -> Value {
    let vectors: Vec<Value> = serde_json::from_str(include_str!("../../fixtures/transcripts/ac274/native-vectors.json")).unwrap();
    vectors.iter().find(|v| v["name"] == name).unwrap_or_else(|| panic!("no vector {name}"))["request"].clone()
}

/// The vector bound to the fixture's live thread, turn and folder, with its own request id. Only
/// fields the vector already has are rebound; nothing is added.
fn frame(name: &str, id: Value) -> Value {
    let mut f = vector(name);
    if f.get("method").is_some() {
        if f.get("id").is_some() { f["id"] = id.clone(); }
        let p = f["params"].as_object_mut().unwrap();
        for (field, to) in [("threadId", "$THREAD"), ("conversationId", "$THREAD"), ("turnId", "$TURN"), ("cwd", "$CWD")] {
            if p.get(field).is_some_and(|v| !v.is_null()) { p.insert(field.into(), json!(to)); }
        }
        if p.contains_key("requestId") { p.insert("requestId".into(), id); }
    } else {
        f["request_id"] = json!(format!("request-{id}"));
    }
    f
}

struct Lab {
    daemon: Daemon,
    scratch: tempfile::TempDir,
    _pack: tempfile::TempDir,
    run: String,
}

fn audio_lines(path: &Path) -> Vec<String> {
    fs::read_to_string(path).unwrap_or_default().lines().map(str::to_string).collect()
}
fn count(lines: &[String], key: &str) -> usize {
    lines.iter().filter(|l| *l == &format!("folder:{key}")).count()
}
fn record(case: &str, lines: &[String]) {
    if let Some(out) = std::env::var_os("OVERSEER_TEST_AUDIO_TRACE_OUT") {
        use std::io::Write;
        let mut file = fs::OpenOptions::new().create(true).append(true).open(out).unwrap();
        writeln!(file, "{case}: {}", if lines.is_empty() { "(silent)".into() } else { lines.join(" ") }).unwrap();
    }
}

impl Lab {
    fn start(harness: &str, version: &str, steps: Vec<Value>) -> Lab {
        let scratch = tmp();
        let repo = repo(&scratch.path().join("repo"));
        let file = scratch.path().join("script.json");
        fs::write(&file, json!({"steps": steps}).to_string()).unwrap();
        let version_file = scratch.path().join("version");
        fs::write(&version_file, version).unwrap();
        let audio = scratch.path().join("audio.log");
        let codex = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
        let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
        let daemon = Daemon::start(&[
            ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
            ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
            ("FIXTURE_MODE", "native-pending"),
            ("FIXTURE_NATIVE_REQUESTS_FILE", file.to_str().unwrap()),
            ("FIXTURE_VERSION_FILE", version_file.to_str().unwrap()),
            ("CLAUDE_FIXTURE_VERSION", version),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_VERSION_FILE,CLAUDE_FIXTURE_VERSION"),
            ("OVERSEER_TEST_AUTO_DISABLED", "1"),
            ("OVERSEER_TEST_AUDIO_LOG", audio.to_str().unwrap()),
            ("OVERSEER_AUDIO_NEED_WINDOW_MS", "300"),
        ]);
        daemon.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
        let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
        fs::create_dir_all(pack.path().join("audio")).unwrap();
        let lines: Vec<String> = KEYS.iter().map(|k| format!("\"{k}\": \"audio/{k}.wav\"")).collect();
        fs::write(pack.path().join("audio-pack.json"),
            format!("{{\"schema\": 1, \"id\": \"synthetic\", \"label\": \"Synthetic pack\", \"lines\": {{{}}}}}", lines.join(","))).unwrap();
        for k in KEYS { fs::write(pack.path().join(format!("audio/{k}.wav")), b"RIFFsynthetic").unwrap(); }
        assert_eq!(daemon.call("audio.pack.select", json!({"source": "folder", "path": pack.path()}))["valid"], true);
        assert_eq!(daemon.call("audio.set", json!({"enabled": true}))["enabled"], true);
        let created = daemon.call("task.create", json!({"repo": repo, "harness": harness, "prompt": "synthetic native audio",
            "title": "Native audio", "approval_policy": "untrusted"}));
        let run = run_id(&created);
        Lab { daemon, scratch, _pack: pack, run }
    }
    fn audio(&self) -> PathBuf { self.scratch.path().join("audio.log") }
    fn lines(&self) -> Vec<String> { audio_lines(&self.audio()) }
    fn marker(&self, marker: &str) {
        let deadline = Instant::now() + Duration::from_secs(20);
        while !self.daemon.events(&self.run).iter().any(|e| e["kind"] == "output" && e["payload"]["text"] == marker) {
            assert!(Instant::now() < deadline, "fixture output was not processed: {marker}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    /// Wait for the coalescing window to close and the player to settle.
    fn settle(&self) -> Vec<String> {
        std::thread::sleep(Duration::from_millis(1200));
        self.lines()
    }
    /// The requests still open (a resolved one stays in the collection, marked).
    fn requests(&self) -> Vec<Value> {
        self.daemon.call("run.requests", json!({"run_id": self.run}))["requests"].as_array().unwrap().iter()
            .filter(|r| r["lifecycle"] == "pending").cloned().collect()
    }
}

fn steps(frames: Vec<Value>) -> Vec<Value> {
    let mut s: Vec<Value> = frames.into_iter().map(|f| json!({"emit": f})).collect();
    s.push(json!({"mark": DONE}));
    s
}

const CODEX: (&str, &str) = ("codex-app", "codex-cli 0.158.0");
const CLAUDE: (&str, &str) = ("claude", "2.1.288");
const NEEDS: [&str; 5] = ["agent_permission_required", "agent_reply_required", "agent_sign_in_required",
    "agent_cannot_continue", "agents_need_attention"];

/// Play `frames` on one agent and return the cues once the coalescing window has closed.
fn played(harness: (&str, &str), frames: Vec<Value>) -> (Lab, Vec<String>) {
    let lab = Lab::start(harness.0, harness.1, steps(frames));
    lab.marker(DONE);
    let lines = lab.settle();
    (lab, lines)
}

/// Exactly one `key` and no other need line.
fn only(lines: &[String], key: &str, case: &str) {
    for need in NEEDS {
        assert_eq!(count(lines, need), usize::from(need == key), "{case}: {need}: {lines:?}");
    }
    assert_eq!(count(lines, "agent_started"), 1, "{case}: {lines:?}");
}

/// AC-277: command, network, file (current and legacy Codex shapes), a scoped grant (Codex
/// `item/permissions/requestApproval`) and a browser/site tool grant (Claude `can_use_tool` from a
/// browser MCP) each play one `agent_permission_required` and never the reply or sign-in line.
#[test]
fn permission_families_across_harnesses_play_one_permission_line() {
    for (harness, name, family) in [
        (CODEX, "command_command_accept", "command"),
        (CODEX, "command_network_accept", "command"),
        (CODEX, "file_accept", "file"),
        (CODEX, "legacy_execCommandApproval_allow", "command"),
        (CODEX, "legacy_applyPatchApproval_allow", "file"),
        (CODEX, "permissions_turn", "permissions"),
        (CLAUDE, "claude_allow_once", "tool"),
    ] {
        let (lab, lines) = played(harness, vec![frame(name, json!(7))]);
        let requests = lab.requests();
        assert_eq!(requests.len(), 1, "{name}: {requests:?}");
        assert_eq!(requests[0]["family"], family, "{name}: {requests:?}");
        only(&lines, "agent_permission_required", name);
        record(&format!("permission.{name}"), &lines);
    }
}

/// AC-277: a replayed native frame and a second request of the same agent are one need: one line.
#[test]
fn duplicate_native_requests_of_one_agent_coalesce_into_one_permission_line() {
    let command = frame("command_command_accept", json!(7));
    let (lab, lines) = played(CODEX, vec![command.clone(), command, frame("command_network_accept", json!(8))]);
    assert_eq!(lab.requests().len(), 2, "the replay is the same request; the network one is new");
    only(&lines, "agent_permission_required", "duplicate");
    record("permission.replayed_and_second_request", &lines);
}

/// AC-277/AC-278: a request the harness itself resolves or cancels before the window closes
/// (Codex `serverRequest/resolved`, Claude `control_cancel_request`) is obsolete: no line.
#[test]
fn requests_withdrawn_by_the_harness_before_playback_stay_silent() {
    for (harness, name, resolved) in [
        (CODEX, "command_command_accept", "resolved_integer"),
        (CODEX, "codex_question_id", "resolved_integer"),
        (CLAUDE, "claude_allow_once", "claude_cancel"),
    ] {
        let (lab, lines) = played(harness, vec![frame(name, json!(7)), frame(resolved, json!(7))]);
        assert!(lab.requests().is_empty(), "{name}: {:?}", lab.requests());
        for need in NEEDS {
            assert_eq!(count(&lines, need), 0, "{name}: {need}: {lines:?}");
        }
        record(&format!("withdrawn.{name}"), &lines);
    }
}

/// AC-278: structured, free-text (secret) and multi-question questions and an MCP form, on Codex
/// and Claude Code, each play one `agent_reply_required`, never the permission or sign-in line.
#[test]
fn codex_and_claude_question_families_play_one_reply_line() {
    for (harness, name, family) in [
        (CODEX, "codex_question_id", "questions"),
        (CODEX, "codex_question_free_text", "questions"),
        (CODEX, "codex_form_accept", "form"),
        (CLAUDE, "claude_question_text", "questions"),
        (CLAUDE, "claude_form_accept", "form"),
    ] {
        let (lab, lines) = played(harness, vec![frame(name, json!(7))]);
        let requests = lab.requests();
        assert_eq!(requests.len(), 1, "{name}: {requests:?}");
        assert_eq!(requests[0]["family"], family, "{name}: {requests:?}");
        only(&lines, "agent_reply_required", name);
        record(&format!("reply.{name}"), &lines);
    }
}

/// AC-278: a question the harness replaces with a newer one inside the window plays one reply
/// line, for the newer question only.
#[test]
fn a_question_replaced_by_a_newer_request_plays_one_reply_line() {
    let mut newer = frame("codex_question_id", json!(8));
    newer["params"]["questions"][0]["id"] = json!("newer-question");
    let (lab, lines) = played(CODEX, vec![frame("codex_question_id", json!(7)), frame("resolved_integer", json!(7)), newer]);
    let requests = lab.requests();
    assert_eq!(requests.len(), 1, "only the newer question is open: {requests:?}");
    only(&lines, "agent_reply_required", "replaced");
    record("reply.replaced_by_newer", &lines);
}

/// AC-279: an authorization in the browser (an MCP URL elicitation on Codex and Claude Code) and a
/// Codex user verification are an external sign-in: `agent_sign_in_required`, never permission.
#[test]
fn browser_authorization_requests_play_the_sign_in_line() {
    for (harness, name, family) in [
        (CODEX, "codex_elicitation_url_decline", "url"),
        (CLAUDE, "claude_elicitation_url_decline", "url"),
        (CODEX, "codex_elicitation_openai_userVerification_decline", "verification"),
    ] {
        let (lab, lines) = played(harness, vec![frame(name, json!(7))]);
        let requests = lab.requests();
        assert_eq!(requests.len(), 1, "{name}: {requests:?}");
        assert_eq!(requests[0]["family"], family, "{name}: {requests:?}");
        only(&lines, "agent_sign_in_required", name);
        record(&format!("sign_in.{name}"), &lines);
    }
}

/// AC-279: a token refresh the harness asks of its host (Codex `account/chatgptAuthTokens/refresh`,
/// Claude `oauth_token_refresh`) is machine work in progress, not an owner sign-in.
#[test]
fn token_refresh_callbacks_stay_silent() {
    for (harness, name) in [(CODEX, "machine_account_chatgptAuthTokens_refresh"), (CLAUDE, "claude_machine_oauth_token_refresh")] {
        let (_lab, lines) = played(harness, vec![frame(name, json!(7))]);
        for need in NEEDS {
            assert_eq!(count(&lines, need), 0, "{name}: {need}: {lines:?}");
        }
        record(&format!("refresh.{name}"), &lines);
    }
}

/// AC-277/AC-278/AC-279: a daemon restart while each need is still open replays no line.
#[test]
fn a_restart_with_open_needs_replays_no_line() {
    for (harness, name, key) in [
        (CODEX, "command_network_accept", "agent_permission_required"),
        (CODEX, "codex_question_id", "agent_reply_required"),
        (CLAUDE, "claude_elicitation_url_decline", "agent_sign_in_required"),
    ] {
        let (mut lab, before) = played(harness, vec![frame(name, json!(7))]);
        assert_eq!(count(&before, key), 1, "{name}: {before:?}");
        lab.daemon.kill9();
        lab.daemon.spawn();
        let after = lab.settle();
        assert_eq!(after, before, "{name}: restart replays nothing");
        assert_eq!(lab.requests().len(), 1, "{name}: the need is still open");
        record(&format!("restart.{name}"), &after);
    }
}

/// Play `first`, wait until its line has played and the coalescing window has closed, then let the
/// fixture send `later` (a replay of the same frame, then another request of the same agent).
fn played_then_later(harness: (&str, &str), first: Value, later: Vec<Value>, key: &str) -> (Lab, Vec<String>, Vec<String>) {
    let gates = tmp();
    let gate = gates.path().join("later");
    let mut s = vec![json!({"emit": first}), json!({"mark": "first-sent"}), json!({"gate": gate})];
    s.extend(later.into_iter().map(|f| json!({"emit": f})));
    s.push(json!({"mark": DONE}));
    let lab = Lab::start(harness.0, harness.1, s);
    lab.marker("first-sent");
    let deadline = Instant::now() + Duration::from_secs(10);
    while count(&lab.lines(), key) == 0 {
        assert!(Instant::now() < deadline, "{key} never played: {:?}", lab.lines());
        std::thread::sleep(Duration::from_millis(20));
    }
    let before = lab.settle();
    fs::write(&gate, "go").unwrap();
    lab.marker(DONE);
    let after = lab.settle();
    drop(gates);
    (lab, before, after)
}

/// AC-278 duplicates: a question frame the harness sends again after its line has already played,
/// and a second question of the same agent while the first is still open, are the same need: one
/// `agent_reply_required` in all, on Codex and Claude Code.
#[test]
fn a_question_replayed_after_its_line_and_a_second_question_play_one_reply_line() {
    for (harness, name) in [(CODEX, "codex_question_id"), (CLAUDE, "claude_question_text")] {
        let mut second = frame(name, json!(8));
        if harness == CODEX {
            second["params"]["questions"][0]["id"] = json!("second-question");
        }
        let (lab, before, after) = played_then_later(harness, frame(name, json!(7)),
            vec![frame(name, json!(7)), second], "agent_reply_required");
        only(&before, "agent_reply_required", name);
        assert_eq!(lab.requests().len(), 2, "{name}: the replay is the same request, the second is new");
        only(&after, "agent_reply_required", name);
        record(&format!("reply.replayed_late+second.{name}"), &after);
    }
}

/// AC-279 duplicates: a browser authorization the harness sends again after its line played, and
/// a second one of the same agent, are one `agent_sign_in_required` in all.
#[test]
fn a_sign_in_request_replayed_after_its_line_plays_one_sign_in_line() {
    for (harness, name) in [(CODEX, "codex_elicitation_url_decline"), (CLAUDE, "claude_elicitation_url_decline")] {
        let (lab, before, after) = played_then_later(harness, frame(name, json!(7)),
            vec![frame(name, json!(7)), frame(name, json!(8))], "agent_sign_in_required");
        only(&before, "agent_sign_in_required", name);
        assert_eq!(lab.requests().len(), 2, "{name}: {:?}", lab.requests());
        only(&after, "agent_sign_in_required", name);
        record(&format!("sign_in.replayed_late+second.{name}"), &after);
    }
}

/// AC-279 freshness: a browser authorization the harness withdraws before the coalescing window
/// closes (Codex `serverRequest/resolved`, Claude `control_cancel_request`) plays nothing.
#[test]
fn sign_in_requests_withdrawn_before_playback_stay_silent() {
    for (harness, name, resolved) in [
        (CODEX, "codex_elicitation_url_decline", "resolved_integer"),
        (CLAUDE, "claude_elicitation_url_decline", "claude_cancel"),
    ] {
        let (lab, lines) = played(harness, vec![frame(name, json!(7)), frame(resolved, json!(7))]);
        assert!(lab.requests().is_empty(), "{name}: {:?}", lab.requests());
        for need in NEEDS {
            assert_eq!(count(&lines, need), 0, "{name}: {need}: {lines:?}");
        }
        record(&format!("withdrawn.{name}"), &lines);
    }
}
