//! Mods v2 recipes on the REAL Claude Code CLI (MODHOOK-AC-10 MCP server, MODHOOK-AC-11 Claude
//! Code hooks): Claude Code talks to a synthetic Messages API (fixtures/fake-anthropic/server.js)
//! with a throwaway config folder and a fake key, so no account is read and no paid turn exists.
//! Skipped when no `claude` is on PATH.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

fn real_claude() -> Option<PathBuf> {
    let path = std::env::var("PATH").ok()?;
    path.split(':').map(|d| Path::new(d).join("claude")).find(|p| p.is_file())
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
    std::fs::read_to_string(&fake.log).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn daemon(t: &tempfile::TempDir, claude: &Path, fake: &Fake) -> Daemon {
    let config = t.path().join("claude-config");
    std::fs::create_dir_all(&config).unwrap();
    let wrapper = repo_root().join("fixtures/fake-anthropic/claude-wrapper.sh");
    Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("FAKE_CLAUDE_BIN", claude.to_str().unwrap()),
        ("FAKE_CLAUDE_URL", &fake.url),
        ("FAKE_CLAUDE_CONFIG", config.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ])
}

fn install_and_bind(d: &Daemon, folder: &str) -> Value {
    let source = repo_root().join("fixtures/mods").join(folder);
    let preview = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    let version = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    set_switch(d, &version, true);
    version
}
fn set_switch(d: &Daemon, version: &Value, on: bool) {
    let list = d.call("mods.list", json!({}));
    let existing = list["bindings"].as_array().unwrap().iter().find(|b| b["mod_id"] == version["id"] && b["scope"]["kind"] == "all_agents").cloned();
    let mut binding = json!({"mod_id": version["id"], "version": version["version"], "fingerprint": version["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": on});
    if let Some(b) = existing { binding["id"] = b["id"].clone(); }
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": binding}));
}
fn settle(d: &Daemon, run: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        let r = d.run(run);
        if !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap_or("")) { return r; }
        assert!(Instant::now() < deadline, "run did not settle: {r}");
        std::thread::sleep(Duration::from_millis(100));
    }
}
/// The tool names Claude Code offered the model in its main-conversation requests since `from`.
fn offered_tools(fake: &Fake, from: usize) -> Vec<String> {
    let mut names: Vec<String> = requests(fake).into_iter().skip(from)
        .filter(|r| r["body"]["tools"].as_array().is_some_and(|t| !t.is_empty()))
        .flat_map(|r| r["body"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect::<Vec<_>>())
        .collect();
    names.sort();
    names.dedup();
    names
}
/// Whether any main-conversation request since `from` showed the model `name` (as a tool, or in
/// the deferred-tools list Claude Code sends for MCP tools).
fn model_saw(fake: &Fake, from: usize, name: &str) -> bool {
    requests(fake).into_iter().skip(from).filter(|r| r["body"]["tools"].as_array().is_some_and(|t| !t.is_empty()))
        .any(|r| r["body"].to_string().contains(name))
}
fn evidence(name: &str, value: &Value) {
    if let Some(dir) = std::env::var_os("MODHOOK_EVIDENCE_DIR") {
        let text = serde_json::to_string_pretty(value).unwrap();
        let text = match std::env::var("HOME") { Ok(h) if !h.is_empty() => text.replace(&h, "~"), _ => text };
        std::fs::write(Path::new(&dir).join(name), text).unwrap();
    }
}

#[test]
fn an_mcp_server_mod_makes_its_tool_visible_to_claude_code_and_off_removes_it() {
    let Some(claude) = real_claude() else { eprintln!("skipped: no claude on PATH"); return };
    let t = tmp();
    let fake = fake_api(t.path(), json!([{"tool": {"name": "mcp__echo__echo", "input": {"text": "hello"}}}, {"text": "Echoed."}]));
    let d = daemon(&t, &claude, &fake);
    let version = install_and_bind(&d, "mcp-echo");
    let r = repo(&t.path().join("repo"));
    let task = json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "Use the echo tool.", "workspace_mode": "worktree"});
    let run = run_id(&d.call("task.create", task.clone()));
    // The scripted model calls the MCP tool; Claude Code asks the owner before running it, which
    // shows the call reached a real tool. The run waits there.
    let mut asked = None;
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        let r = d.run(&run);
        let status = r["status"].as_str().unwrap_or("").to_string();
        if status == "waiting_for_user" {
            asked = Some(r["attention"].clone());
            break;
        }
        if !["queued", "starting", "running"].contains(&status.as_str()) { break; }
        assert!(Instant::now() < deadline, "run did not settle: {r}");
        std::thread::sleep(Duration::from_millis(100));
    }
    let asked = asked.expect("Claude Code asked to run the MCP tool");
    assert_eq!(asked["kind"], "native_request", "{asked}");
    let on = offered_tools(&fake, 0);
    // The first request, before the scripted reply named the tool, already lists it.
    let first = requests(&fake).into_iter().find(|r| r["body"]["tools"].as_array().is_some_and(|t| !t.is_empty())).unwrap();
    assert!(first["body"].to_string().contains("mcp__echo__echo"), "the MCP tool reached the model: {on:?}");
    let _ = d.try_call("run.interrupt", json!({"run_id": run}));
    settle(&d, &run);
    let seen = requests(&fake).len();
    set_switch(&d, &version, false);
    let run2 = run_id(&d.call("task.create", task));
    settle(&d, &run2);
    let off = offered_tools(&fake, seen);
    assert!(!off.is_empty(), "the second run reached the model");
    assert!(!model_saw(&fake, seen, "mcp__echo"), "off: the MCP tool is absent: {off:?}");
    evidence("mcp-tool-on-off.json", &json!({"claude_code": String::from_utf8_lossy(&Command::new(&claude).arg("--version").output().unwrap().stdout).trim(),
        "on_tools": on, "permission_asked_for": asked, "off_tools": off, "hooks_on": d.call("mods.hooks", json!({"run_id": run}))["calls"]}));
}

#[test]
fn a_claude_code_hooks_mod_formats_a_file_the_agent_edited_and_off_leaves_it() {
    let Some(claude) = real_claude() else { eprintln!("skipped: no claude on PATH"); return };
    let t = tmp();
    let write = json!({"tool": {"name": "Write", "input": {"file_path": "${CWD}/data.json", "content": "{\"b\":1,\"a\":[1,2]}"}}});
    let fake = fake_api(t.path(), json!([write, {"text": "Wrote data.json."}, write, {"text": "Wrote data.json."}]));
    let d = daemon(&t, &claude, &fake);
    let version = install_and_bind(&d, "format-on-edit");
    let r = repo(&t.path().join("repo"));
    let task = |title: &str| json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "Write data.json.",
        "title": title, "workspace_mode": "worktree", "permission_mode": "acceptEdits"});
    let created = d.call("task.create", task("formatted"));
    let run = run_id(&created);
    let ended = settle(&d, &run);
    let file = ws_path(&d, &created).join("data.json");
    let on = std::fs::read_to_string(&file).unwrap_or_else(|e| panic!("{e}: {ended}"));
    assert_eq!(on, "{\n  \"b\": 1,\n  \"a\": [\n    1,\n    2\n  ]\n}\n", "the hook formatted the edited file");
    set_switch(&d, &version, false);
    let created2 = d.call("task.create", task("unformatted"));
    settle(&d, &run_id(&created2));
    let off = std::fs::read_to_string(ws_path(&d, &created2).join("data.json")).unwrap();
    assert_eq!(off, "{\"b\":1,\"a\":[1,2]}", "off: Claude Code's own write, unformatted");
    evidence("format-on-edit.json", &json!({"claude_code": String::from_utf8_lossy(&Command::new(&claude).arg("--version").output().unwrap().stdout).trim(),
        "written_by_agent": "{\"b\":1,\"a\":[1,2]}", "on": on, "off": off, "hooks_on": d.call("mods.hooks", json!({"run_id": run}))["calls"]}));
}

fn skill_requests_after(fake: &Fake, from: usize) -> Vec<String> {
    requests(fake).into_iter().skip(from).filter(|r| r["body"]["tools"].as_array().is_some_and(|t| !t.is_empty()))
        .map(|r| r["body"].to_string()).collect()
}

fn hello_skill_bundle(dir: &Path) -> PathBuf {
    use sha2::{Digest, Sha256};
    let body = "---\nname: hello-skill\ndescription: Says the fixture greeting.\n---\n\n# Hello skill\n\nReply with HELLO-SKILL-BODY.\n";
    std::fs::create_dir_all(dir.join("skills/hello-skill")).unwrap();
    std::fs::write(dir.join("skills/hello-skill/SKILL.md"), body).unwrap();
    let pin = format!("{:x}", Sha256::digest(body.as_bytes()));
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 1\nid = \"hello-skills\"\nname = \"Hello skills\"\nversion = \"1\"\nsummary = \"Fixture: one skill.\"\nsource = \"fixture\"\n\n[skills.files]\n'skills/hello-skill/SKILL.md' = '{pin}'\n\n[[skills.entries]]\nname = 'hello-skill'\nentrypoint = 'skills/hello-skill/SKILL.md'\n")).unwrap();
    std::fs::canonicalize(dir).unwrap()
}

#[test]
fn skills_reach_claude_code_through_the_generic_recipe_and_off_removes_them() {
    let Some(claude) = real_claude() else { eprintln!("skipped: no claude on PATH"); return };
    let t = tmp();
    let invoke = |skill: &str| json!({"tool": {"name": "Skill", "input": {"skill": skill}}});
    let fake = fake_api(t.path(), json!([invoke("tstack:council"), {"text": "Council ready."}, invoke("hello-skills:hello-skill"), {"text": "Hello."}, {"text": "No skills."}]));
    let d = daemon(&t, &claude, &fake);
    // tstack (its synthetic stand-in), the bundled skills mod, and an unrelated fixture skills mod: the same recipe.
    let preview = d.call("mods.preview", json!({"source": "bundled:tstack", "operation": "install"}));
    let tstack = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    set_switch(&d, &tstack, true);
    let source = hello_skill_bundle(&t.path().join("hello-skills"));
    let preview = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    let hello = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    set_switch(&d, &hello, true);
    let r = repo(&t.path().join("repo"));
    let task = |title: &str| json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "council", "title": title,
        "workspace_mode": "worktree", "permission_mode": "acceptEdits"});

    let run = run_id(&d.call("task.create", task("tstack on")));
    settle(&d, &run);
    let on = skill_requests_after(&fake, 0);
    assert!(on.first().is_some_and(|b| b.contains("tstack:council")), "Claude Code listed the tstack skill to the model");
    assert!(on.iter().any(|b| b.contains("FIXTURE-SKILL-COUNCIL")), "invoking it loaded its SKILL.md body");
    let why = d.call("mods.why", json!({"run_id": run}));
    let decisions = why["last_turn"]["plan"]["decisions"].as_array().unwrap().clone();
    assert!(decisions.iter().any(|d| d["mod_id"] == "tstack" && d["delivery"] == "native_skills" && d["status"] == "selected"), "{decisions:?}");
    assert!(decisions.iter().any(|d| d["mod_id"] == "hello-skills" && d["delivery"] == "native_skills" && d["status"] == "selected"), "{decisions:?}");
    let seen = requests(&fake).len();
    let run2 = run_id(&d.call("task.create", task("hello on")));
    settle(&d, &run2);
    let hello_on = skill_requests_after(&fake, seen);
    assert!(hello_on.iter().any(|b| b.contains("HELLO-SKILL-BODY")), "the fixture skill is invoked the same way");

    set_switch(&d, &tstack, false);
    set_switch(&d, &hello, false);
    let seen = requests(&fake).len();
    let run3 = run_id(&d.call("task.create", task("skills off")));
    settle(&d, &run3);
    let off = skill_requests_after(&fake, seen);
    assert!(!off.is_empty());
    assert!(off.iter().all(|b| !b.contains("tstack:council") && !b.contains("hello-skills:hello-skill")), "off: the skills are absent");
    evidence("skills-on-off.json", &json!({"claude_code": String::from_utf8_lossy(&Command::new(&claude).arg("--version").output().unwrap().stdout).trim(),
        "tstack_listed_first_request": true, "council_body_loaded": true, "fixture_skill_body_loaded": true, "absent_when_off": true,
        "decisions": decisions}));
}
