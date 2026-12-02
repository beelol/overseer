//! AC-272 on the REAL Claude Code CLI: a result-transformer Mod's run-local PostToolUse hook
//! replaces a Bash result before the next model request. Claude Code talks to a synthetic Messages
//! API (fixtures/fake-anthropic/server.js) with a throwaway config folder and a fake key, so no
//! account is read and no paid turn exists. Skipped unless the `claude` on PATH is a version
//! Overseer qualified (mods::transform::CLAUDE_QUALIFIED).
mod common;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const QUALIFIED: &str = "2.1.311";

fn real_claude() -> Option<PathBuf> {
    let path = std::env::var("PATH").ok()?;
    let claude = path.split(':').map(|d| Path::new(d).join("claude")).find(|p| p.is_file())?;
    let empty = tempfile::tempdir().ok()?;
    let out = Command::new(&claude).arg("--version").env("HOME", empty.path()).env("CLAUDE_CONFIG_DIR", empty.path()).output().ok()?;
    let version = String::from_utf8_lossy(&out.stdout).split_whitespace().next()?.to_string();
    (version == QUALIFIED).then_some(claude)
}

struct Fake { child: Child, url: String, log: PathBuf }
impl Drop for Fake { fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); } }
fn fake_api(dir: &Path, script: Value) -> Fake {
    let log = dir.join("api.jsonl");
    let mut child = Command::new("node").arg(repo_root().join("fixtures/fake-anthropic/server.js")).arg("0")
        .env("FAKE_ANTHROPIC_SCRIPT", script.to_string()).env("FAKE_ANTHROPIC_LOG", &log)
        .stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
    let port = line.trim().strip_prefix("listening ").unwrap().to_string();
    Fake { child, url: format!("http://127.0.0.1:{port}"), log }
}
fn requests(fake: &Fake) -> Vec<Value> {
    fs::read_to_string(&fake.log).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}
/// The tool_result blocks Claude Code sent the model, by tool_use id, as text.
fn tool_results(fake: &Fake) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for request in requests(fake) {
        for message in request["body"]["messages"].as_array().into_iter().flatten() {
            for block in message["content"].as_array().into_iter().flatten() {
                if block["type"] == "tool_result" {
                    let text = match &block["content"] {
                        Value::String(text) => text.clone(),
                        Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
                        other => other.to_string(),
                    };
                    let id = block["tool_use_id"].as_str().unwrap_or_default().to_string();
                    if !out.iter().any(|(seen, _)| *seen == id) { out.push((id, text)); }
                }
            }
        }
    }
    out
}

fn daemon(t: &Path, claude: &Path, fake: &Fake) -> Daemon {
    let config = t.join("claude-config");
    fs::create_dir_all(&config).unwrap();
    let wrapper = repo_root().join("fixtures/fake-anthropic/claude-wrapper.sh");
    // The home is under /private/tmp, not the /tmp symlink: the Mod program runner's sandbox
    // matches real paths (as tests/mods_transform.rs does).
    let home = tempfile::Builder::new().prefix("ovs-transform-claude-").tempdir_in("/private/tmp").unwrap();
    let env: Vec<(String, String)> = [
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("FAKE_CLAUDE_BIN", claude.to_str().unwrap()),
        ("FAKE_CLAUDE_URL", &fake.url),
        ("FAKE_CLAUDE_CONFIG", config.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.join("sys").to_str().unwrap()),
        ("OVERSEER_CODEX_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_OPENCODE_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_GEMINI_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_SWARM_FIXTURE_API", "1"),
        ("OVERSEER_CONTINUITY_PROBES", "off"),
        ("OVERSEER_PUBLIC_STATUS", "off"),
    ].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let mut d = Daemon::new(home, env);
    d.spawn();
    d
}
/// A synthetic stdin filter (fixtures/mods/transform-filter.c), as tests/mods_transform.rs builds it.
fn filter_mod(root: &Path) -> PathBuf {
    let source = root.join("source");
    fs::create_dir(&source).unwrap();
    let program = source.join("filter");
    assert!(Command::new("cc").args(["-O2", "-o"]).arg(&program).arg(repo_root().join("fixtures/mods/transform-filter.c")).status().unwrap().success());
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    let hash = format!("{:x}", Sha256::digest(fs::read(&program).unwrap()));
    fs::write(source.join("mod.toml"), format!("schema_version=1\nid='less-tool-noise-fixture'\nname='Less tool noise fixture'\nversion='1'\nsummary='Synthetic result transformer'\nsource='fixture'\n[program]\nartifact='filter'\nsha256='{hash}'\nrecipe='stdin_filter_v1'\nsource='fixture-c-v1'\ndependencies=[]\npermission_profile='isolated_stdin_v1'\n")).unwrap();
    source
}
fn install_and_bind(d: &Daemon, source: &Path) {
    let preview = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    let version = d.call("mods.install", json!({"preview_id": preview["id"], "fingerprint": preview["fingerprint"], "confirm": true}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": version["id"], "version": version["version"], "fingerprint": version["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
}
/// Runs the task to its end, allowing each Bash call Claude Code asks about (as the owner would).
fn finish(d: &Daemon, run: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let r = d.run(run);
        let status = r["status"].as_str().unwrap_or("").to_string();
        if status == "waiting_for_user" {
            for request in d.call("run.requests", json!({"run_id": run}))["requests"].as_array().cloned().unwrap_or_default() {
                let _ = d.try_call("run.request.answer", json!({"run_id": run, "request_key": request["key"], "revision": request["revision"], "answer": {"kind": "tool", "allow": true}}));
            }
        } else if !["queued", "starting", "running"].contains(&status.as_str()) {
            return r;
        }
        assert!(Instant::now() < deadline, "run did not settle: {r}");
        std::thread::sleep(Duration::from_millis(100));
    }
}
fn noisy_command(count: &Path, exit: i32) -> String {
    format!("printf 'x\\n' >> '{}'; for i in $(seq 1 80); do echo running tests; done; echo 'warning: keep this café λ warning'; echo 'test result: ok. 120 passed; 0 failed; 3 skipped'; exit {exit}", count.display())
}
fn evidence(name: &str, value: &Value) {
    if let Some(dir) = std::env::var_os("AC272_EVIDENCE_DIR") {
        let text = serde_json::to_string_pretty(value).unwrap();
        let text = match std::env::var("HOME") { Ok(h) if !h.is_empty() => text.replace(&h, "~"), _ => text };
        fs::write(Path::new(&dir).join(name), text).unwrap();
    }
}

#[test]
fn claude_code_sends_the_model_the_replacement_and_runs_the_command_once() {
    let Some(claude) = real_claude() else { eprintln!("skipped: no Claude Code {QUALIFIED} on PATH"); return };
    let t = tempfile::Builder::new().prefix("ovs-transform-claude-t-").tempdir_in("/private/tmp").unwrap();
    let count = t.path().join("executions.txt");
    let fake = fake_api(t.path(), json!([
        {"tool": {"name": "Bash", "input": {"command": noisy_command(&count, 0), "description": "Run the tests"}}},
        {"tool": {"name": "Bash", "input": {"command": noisy_command(&count, 3), "description": "Run the failing tests"}}},
        {"text": "Done."}
    ]));
    let d = daemon(t.path(), &claude, &fake);
    install_and_bind(&d, &filter_mod(t.path()));
    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "Run the tests.", "workspace_mode": "worktree"})));
    let done = finish(&d, &run);
    assert_eq!(done["status"], "completed", "{done}; {:?}", d.events(&run));
    let why = d.call("mods.why", json!({"run_id": run}));
    assert_eq!(why["desired"]["decisions"][0]["delivery"], "native_result_transform", "{why}");

    // Each command ran exactly once: the hook never reruns it.
    assert_eq!(fs::read_to_string(&count).unwrap(), "x\nx\n");
    let results = tool_results(&fake);
    assert_eq!(results.len(), 2, "{results:?}");
    // The successful command: the model got the replacement, with its evidence, and no raw body.
    let (_, first) = &results[0];
    assert!(first.contains("[Compressed tool result") && first.contains("warning: keep this café λ warning") && first.contains("120 passed"), "{first}");
    assert!(!first.contains("running tests\nrunning tests"), "the raw body reached the model: {first}");
    // The failing command (exit 3) is Claude Code's PostToolUseFailure, not PostToolUse: the model
    // gets its own error result, untouched.
    let (_, second) = &results[1];
    assert!(!second.contains("[Compressed tool result") && second.contains("running tests\nrunning tests"), "{second}");

    // The original is archived once and recoverable byte for byte through the run's capability.
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let rows: Vec<(String, String, String, Vec<u8>)> = db.prepare("SELECT call_id,disposition,raw_sha256,stdout FROM mod_raw_results WHERE run_id=?1").unwrap()
        .query_map([&run], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).unwrap().map(Result::unwrap).collect();
    assert_eq!(rows.len(), 1, "only the successful call reached the hook: {rows:?}");
    let (call, disposition, sha, stdout) = &rows[0];
    assert_eq!(disposition, "transformed");
    assert_eq!(String::from_utf8_lossy(stdout).matches("running tests").count(), 80);
    let (turn, content): (String, String) = db.query_row("SELECT turn_id,content FROM turn_mods WHERE run_id=?1", [&run], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    let saved: Value = serde_json::from_str(&content).unwrap();
    let cap = fs::read(saved["transform_private"]["capability_path"].as_str().unwrap()).unwrap();
    let original = d.call("mods.original", json!({"capability_b64": B64.encode(&cap), "run_id": run, "turn_id": turn, "harness": "claude", "call_id": call}));
    let bytes = B64.decode(original["stdout_b64"].as_str().unwrap()).unwrap();
    assert_eq!(&bytes, stdout);
    assert_eq!(&format!("{:x}", Sha256::digest(&bytes)), sha);
    // The launch carried one --settings: the run's own hook file, nothing in the repository.
    assert!(saved["transform_private"]["claude_settings"].as_str().is_some_and(|p| !p.starts_with(r.to_str().unwrap())));
    assert!(!r.join(".claude").exists());
    evidence("claude-replacement.json", &json!({
        "claude_code": String::from_utf8_lossy(&Command::new(&claude).arg("--version").env("HOME", t.path()).env("CLAUDE_CONFIG_DIR", t.path().join("claude-config")).output().unwrap().stdout).trim(),
        "decision": why["desired"]["decisions"][0], "executions": 2,
        "model_saw_first_result": first, "model_saw_failing_result_bytes": second.len(),
        "archived": {"call": call, "disposition": disposition, "raw_sha256": sha, "raw_bytes": stdout.len()},
        "measurement": why["result_measurement"],
    }));
}

#[test]
fn a_workspace_post_tool_use_hook_leaves_the_optional_transformer_out_instead_of_racing_it() {
    let Some(claude) = real_claude() else { eprintln!("skipped: no Claude Code {QUALIFIED} on PATH"); return };
    let t = tempfile::Builder::new().prefix("ovs-transform-claude-t-").tempdir_in("/private/tmp").unwrap();
    let count = t.path().join("executions.txt");
    let fake = fake_api(t.path(), json!([{"tool": {"name": "Bash", "input": {"command": noisy_command(&count, 0), "description": "Run the tests"}}}, {"text": "Done."}]));
    let d = daemon(t.path(), &claude, &fake);
    install_and_bind(&d, &filter_mod(t.path()));
    let r = repo(&t.path().join("repo"));
    fs::create_dir_all(r.join(".claude")).unwrap();
    fs::write(r.join(".claude/settings.json"), r#"{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"true"}]}]}}"#).unwrap();
    assert!(Command::new("git").args(["add", "."]).current_dir(&r).status().unwrap().success());
    assert!(Command::new("git").args(["-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "project hook"]).current_dir(&r).status().unwrap().success());
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "Run the tests.", "workspace_mode": "worktree"})));
    let done = finish(&d, &run);
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(fs::read_to_string(&count).unwrap(), "x\n");
    // The model got the command's own output; Overseer's hook never ran, and the turn says why.
    let results = tool_results(&fake);
    assert!(results.len() == 1 && results[0].1.contains("running tests\nrunning tests") && !results[0].1.contains("[Compressed tool result"), "{results:?}");
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let rows: i64 = db.query_row("SELECT count(*) FROM mod_raw_results WHERE run_id=?1", [&run], |row| row.get(0)).unwrap();
    assert_eq!(rows, 0);
    let content: String = db.query_row("SELECT content FROM turn_mods WHERE run_id=?1", [&run], |row| row.get(0)).unwrap();
    let saved: Value = serde_json::from_str(&content).unwrap();
    assert_eq!(saved["transform"]["state"], "left_out", "{saved}");
    assert_eq!(saved["outcome"], "transport_accepted", "{saved}");
    assert!(saved["applied_fingerprints"].as_array().unwrap().is_empty(), "the transformer is not applied: {saved}");
    assert!(saved["transform"]["reason"].as_str().unwrap().contains("the workspace's own Claude Code PostToolUse hook (.claude/settings.json)"), "{saved}");
}
