//! Plan view on the REAL Claude Code CLI: an agent's own plan reaches the daemon as one live checklist
//! (`plan` events), when the test fixture enables the todo tools.
//! Claude Code talks to a synthetic Messages API (fixtures/fake-anthropic/server.js: scripted model
//! replies, a throwaway config folder and a fake key), so no account is read and no paid turn exists.
//! The fixture uses a scripted Haiku response.
//! Skipped unless the `claude` on PATH matches the current pin or the recording.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const FIXTURE_VERSION: &str = "2.1.311";
const MODEL: &str = "claude-haiku-5-5";

fn real_claude() -> Option<PathBuf> {
    let path = std::env::var("PATH").ok()?;
    let claude = path.split(':').map(|d| Path::new(d).join("claude")).find(|p| p.is_file())?;
    let empty = tempfile::tempdir().ok()?;
    let out = Command::new(&claude).arg("--version").env("HOME", empty.path()).env("CLAUDE_CONFIG_DIR", empty.path()).output().ok()?;
    let version = String::from_utf8_lossy(&out.stdout).split_whitespace().next()?.to_string();
    let pins: Value = serde_json::from_str(include_str!("../harness-pins.json")).ok()?;
    (version == FIXTURE_VERSION || pins["tools"]["claude"]["version"] == version).then_some(claude)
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

/// The tool_result blocks Claude Code sent the model, by tool_use id, with whether each was an error.
fn tool_results(fake: &Fake) -> Vec<(String, bool, String)> {
    let mut out: Vec<(String, bool, String)> = Vec::new();
    for request in fs::read_to_string(&fake.log).unwrap_or_default().lines().map(|l| serde_json::from_str::<Value>(l).unwrap()) {
        for message in request["body"]["messages"].as_array().into_iter().flatten() {
            for block in message["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_result") {
                let id = block["tool_use_id"].as_str().unwrap_or_default().to_string();
                let text = match &block["content"] {
                    Value::String(text) => text.clone(),
                    Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n"),
                    other => other.to_string(),
                };
                if !out.iter().any(|(seen, ..)| *seen == id) { out.push((id, block["is_error"] == true, text)); }
            }
        }
    }
    out
}

fn daemon(t: &Path, claude: &Path, fake: &Fake) -> Daemon {
    let config = t.join("claude-config");
    fs::create_dir_all(&config).unwrap();
    let wrapper = repo_root().join("fixtures/fake-anthropic/claude-wrapper.sh");
    let home = tempfile::Builder::new().prefix("ovs-plan-claude-").tempdir_in("/private/tmp").unwrap();
    let env: Vec<(String, String)> = [
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("FAKE_CLAUDE_BIN", claude.to_str().unwrap()),
        ("FAKE_CLAUDE_URL", &fake.url),
        ("FAKE_CLAUDE_CONFIG", config.to_str().unwrap()),
        ("CLAUDE_CODE_ENABLE_TASKS", "0"),
        ("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_CODE_ENABLE_TASKS,CLAUDE_CODE_ENABLE_TODO_TOOLS,FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.join("sys").to_str().unwrap()),
        ("OVERSEER_CODEX_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_OPENCODE_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_GEMINI_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_CONTINUITY_PROBES", "off"),
        ("OVERSEER_PUBLIC_STATUS", "off"),
    ].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let mut d = Daemon::new(home, env);
    d.spawn();
    d
}

/// Runs the task to its end, approving what Claude Code asks (its plan, a file write) as the owner would.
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

/// Each `plan` event: (done, total, the step in progress, whether a proposal is kept).
fn plans(d: &Daemon, run: &str) -> Vec<(u64, u64, Option<String>, bool)> {
    d.events(run).into_iter().filter(|e| e["kind"] == "plan").map(|e| {
        let p = &e["payload"];
        (p["done"].as_u64().unwrap(), p["total"].as_u64().unwrap(), p["current"].as_str().map(str::to_string), p["proposal"].is_string())
    }).collect()
}

fn todos(upto: usize) -> Value {
    let steps = [("Create greet.txt saying hello", "Creating greet.txt"), ("Create notes.txt that mentions greet.txt", "Creating notes.txt"), ("Read greet.txt back", "Reading greet.txt back")];
    json!(steps.iter().enumerate().map(|(i, (content, active))| json!({"content": content, "activeForm": active,
        "status": if i < upto { "completed" } else if i == upto { "in_progress" } else { "pending" }})).collect::<Vec<_>>())
}

#[test]
fn a_claude_agents_todo_list_is_its_live_plan() {
    let Some(claude) = real_claude() else { eprintln!("skipped: neither the pinned Claude Code nor {FIXTURE_VERSION} is on PATH"); return };
    let t = tempfile::Builder::new().prefix("ovs-plan-claude-t-").tempdir_in("/private/tmp").unwrap();
    let fake = fake_api(t.path(), json!([
        {"tool": {"name": "TodoWrite", "input": {"todos": todos(0)}}},
        {"tool": {"name": "TodoWrite", "input": {"todos": todos(1)}}},
        {"tool": {"name": "TodoWrite", "input": {"todos": todos(2)}}},
        {"tool": {"name": "TodoWrite", "input": {"todos": todos(3)}}},
        {"text": "Done."}
    ]));
    let d = daemon(t.path(), &claude, &fake);
    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": MODEL, "prompt": "Make greet.txt and notes.txt, then check greet.txt.", "workspace_mode": "worktree"})));
    let done = finish(&d, &run);
    assert_eq!(done["status"], "completed", "{done}; {:?}", d.events(&run));
    // Claude Code ran every TodoWrite call: the opt-in gave the current model the tool.
    let results = tool_results(&fake);
    assert_eq!(results.len(), 4, "{results:?}");
    assert!(results.iter().all(|(_, error, text)| !error && text.starts_with("Todos have been modified successfully")), "{results:?}");
    let want: Vec<(u64, u64, Option<String>, bool)> = vec![
        (0, 3, Some("Creating greet.txt".into()), false),
        (1, 3, Some("Creating notes.txt".into()), false),
        (2, 3, Some("Reading greet.txt back".into()), false),
        (3, 3, None, false),
    ];
    assert_eq!(plans(&d, &run), want, "one plan event per change, each the whole list");
    let last = d.events(&run).into_iter().filter(|e| e["kind"] == "plan").last().unwrap();
    assert_eq!(last["payload"]["items"][1]["text"], "Create notes.txt that mentions greet.txt");
    assert_eq!(last["payload"]["source"], "claude:TodoWrite");
}

#[test]
fn a_claude_agents_plan_mode_proposal_is_kept_with_its_checklist() {
    let Some(claude) = real_claude() else { eprintln!("skipped: neither the pinned Claude Code nor {FIXTURE_VERSION} is on PATH"); return };
    let t = tempfile::Builder::new().prefix("ovs-plan-mode-claude-t-").tempdir_in("/private/tmp").unwrap();
    let plan = "# Add a greeting\n\n1. Create `greet.txt` saying `hello`.\n2. Create `notes.txt` that mentions `greet.txt`.\n3. Read `greet.txt` back.";
    // As Claude Code 2.1.311 tells the model in a -p session: write the plan file, then ask.
    let fake = fake_api(t.path(), json!([
        {"tool": {"name": "Write", "input": {"file_path": "${PLAN_FILE}", "content": plan}}},
        {"tool": {"name": "ExitPlanMode", "input": {}}},
        {"tool": {"name": "TodoWrite", "input": {"todos": todos(0)}}},
        {"tool": {"name": "TodoWrite", "input": {"todos": todos(3)}}},
        {"text": "Done."}
    ]));
    let d = daemon(t.path(), &claude, &fake);
    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": MODEL, "permission_mode": "plan", "prompt": "Plan a greeting, then do it.", "workspace_mode": "worktree"})));
    let done = finish(&d, &run);
    assert_eq!(done["status"], "completed", "{done}; {:?}", d.events(&run));
    let want: Vec<(u64, u64, Option<String>, bool)> = vec![(0, 0, None, true), (0, 3, Some("Creating greet.txt".into()), true), (3, 3, None, true)];
    assert_eq!(plans(&d, &run), want);
    let last = d.events(&run).into_iter().filter(|e| e["kind"] == "plan").last().unwrap();
    assert_eq!(last["payload"]["proposal"], plan, "the plan file's text, as the owner approved it");
}
