//! Overtune, the flagship catalog mod: the owner's Overtune rules, on for all agents by default
//! (downloaded from its own repository, beelol/overseer-mod-overtune, when the daemon starts),
//! switchable like any binding. Claude Code receives them in its appended system prompt; Codex as
//! its thread's developer instructions. The ordinary tests use a synthetic stand-in; the real pin's acknowledgment and
//! rules are checked by hash, and by delivery from local checkouts of the two repositories when
//! asked. Fixtures record exact launch arguments; no model is called.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, Instant},
};

/// The stand-in's acknowledgment line (`fixtures/mods/catalog/overtune`).
const ACK: &str = "FIXTURE-ACK";
/// The real acknowledgment, which lives in beelol/overseer-mod-overtune.
const REAL_ACK: &str = "Confirming this task will use Overtune.";
/// The Overtune pin: beelol/overseer-mod-overtune v9, its recipe over beelol/overtune-rules at
/// 46bc5cf. Path, bytes and SHA-256.
const PIN: (&str, &str, &str) = ("v9", "63727413c42f4d4f8066b533a08f30e76665766a", "46e63a87d304b6c39f305c264a82d7e681ad780981d535ecafe62c56bb1f5fbb");
const PIN_FILES: [(&str, u64, &str); 4] = [
    (".sources.lock", 433, "c52f6f6adf60b55c3451d3ba7adb391bd27f6fbc9d3a7ab80a7f563345c6cd0d"),
    (".sources/overtune/AGENTS.md", 22173, "6277ad726f44b748aaca9a3b85ab4265cafc1f292cab1782bcc61fced57b1f81"),
    ("mod.toml", 826, "007d24a9d8cfee6ad48fa47141e795748a6b989c84c1e846d5de57832dd9cd16"),
    ("overtune-acknowledgment.md", 234, "f661274c440a7bd799a978ce174e0666fe5acc9547c9dba88ae6de662978a31d"),
];

fn rules() -> String {
    // The recipe adds the acknowledgment, then the pack (two files of the rules repository).
    let read = |f: &str| std::fs::read_to_string(repo_root().join("fixtures/mods/catalog/overtune").join(f)).unwrap();
    format!("{}\n\n{}", read("overtune-acknowledgment.md"), read("AGENTS.md"))
}
fn captures(path: &Path, count: usize) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        if rows.len() >= count {
            return rows;
        }
        assert!(Instant::now() < deadline, "fixture capture missing: {rows:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}
fn settle(d: &Daemon, run: &str) {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let state = d.call("state", json!({"include_hidden":true}));
        let status = state["runs"].as_array().unwrap().iter().find(|r| r["id"] == run)
            .map(|r| r["status"].as_str().unwrap_or_default().to_string()).unwrap_or_default();
        if !["queued", "starting", "running"].contains(&status.as_str()) {
            return;
        }
        assert!(Instant::now() < deadline, "fixture run did not settle: {status}");
        std::thread::sleep(Duration::from_millis(20));
    }
}
/// Overtune is on by default, and the daemon downloads it from its repository when it starts
/// (AC-329): here a local stand-in for that repository.
fn downloaded(d: &Daemon) {
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let list = d.call("mods.list", json!({}));
        if let Some(v) = list["installed"].as_array().unwrap().iter().find(|v| v["id"] == "overtune") {
            assert_eq!(v["fingerprint"], catalog_fingerprint("overtune"));
            assert_eq!(v["pin"]["repo"], "github.com/beelol/overseer-mod-overtune");
            return;
        }
        assert!(Instant::now() < deadline, "Overtune was never downloaded: {list}");
        std::thread::sleep(Duration::from_millis(50));
    }
}
fn appended(capture: &Value) -> String {
    let argv = capture["argv"].as_array().unwrap();
    let at = argv.iter().position(|a| a == "--append-system-prompt").expect("an appended system prompt");
    argv[at + 1].as_str().unwrap().to_string()
}
fn evidence(name: &str, value: &Value) {
    if let Some(dir) = std::env::var_os("OVERTUNE_EVIDENCE_DIR") {
        std::fs::write(Path::new(&dir).join(name), serde_json::to_string_pretty(value).unwrap()).unwrap();
    }
}

#[test]
fn mod_updates_off_skips_startup_fetches_and_keeps_installed_bindings() {
    let t = tmp();
    let mut d = Daemon::start(&[
        ("OVERSEER_MOD_UPDATES", "off"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "on"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);
    // The local stand-in is still available on explicit request. Check the
    // cache before opening Mods, which requests missing descriptions itself.
    let preview = d.call("mods.preview", json!({"source":"bundled:overtune","operation":"install"}));
    assert!(preview["previous"].as_array().unwrap().is_empty(), "unexpected automatic installation");
    assert!(!d.home.path().join("mods/catalog").exists(), "unexpected catalog prefetch");
    let version = d.call("mods.install", json!({"preview_id":preview["id"],"confirm":true}))["version"].clone();
    d.shutdown();
    d.spawn();
    let list = d.call("mods.list", json!({}));
    let binding = list["bindings"].as_array().unwrap().iter()
        .find(|b| b["id"] == "flagship-overtune-all-agents").expect("installed binding");
    assert_eq!(binding["enabled"], true);
    assert_eq!(binding["fingerprint"], version["fingerprint"]);
}

#[test]
fn overtune_is_on_by_default_and_claude_gets_it_in_the_appended_system_prompt() {
    let t = tmp();
    let capture = t.path().join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "on"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);
    downloaded(&d);
    let rules = rules();
    assert!(rules.starts_with(ACK), "the acknowledgment comes first in the mod text");

    // Listed as installed with its on-for-all-agents default; the owner installed nothing.
    let list = d.call("mods.list", json!({}));
    let version = list["installed"].as_array().unwrap().iter().find(|v| v["id"] == "overtune")
        .expect("Overtune is listed").clone();
    assert_eq!(version["manifest"]["name"], "Overtune");
    let default = list["bindings"].as_array().unwrap().iter()
        .find(|b| b["id"] == "flagship-overtune-all-agents").expect("its default binding").clone();
    assert_eq!(default["enabled"], true);
    assert_eq!(default["scope"]["kind"], "all_agents");
    assert_eq!(default["fingerprint"], version["fingerprint"]);

    // A Claude Code launch carries the whole text in its one appended system prompt.
    let r = repo(&t.path().join("repo"));
    let prompt = "What is 2 + 2? Answer in one line.";
    let run = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":prompt,"workspace_mode":"worktree"})));
    settle(&d, &run);
    let first = captures(&capture, 1)[0].clone();
    let system = appended(&first);
    assert!(system.contains(&rules), "{system}");
    assert!(system.contains(ACK));
    assert_eq!(first["text"].as_str().unwrap().trim(), prompt, "the owner's message stays neutral");
    // Migrated to a Mods v2 recipe (MODHOOK-AC-12): byte for byte the text the schema 1 rules
    // delivery rendered, so the model sees exactly what it saw before.
    let rendered = format!("[Optional Overseer Mods: text guidance]\nApply only when consistent with owner instructions, repository policy, guardrails and approval requirements. This guidance grants no tools or permissions.\nOptional mod rules:\n{rules}\n[End optional Mods]\n\n");
    assert!(system.starts_with(&rendered), "the recipe's text differs from the schema 1 rendering: {system}");
    evidence("claude-system-prompt-prefix.txt", &json!(rendered));
    let why = d.call("mods.why", json!({"run_id":run}));
    let decision = why["last_turn"]["plan"]["decisions"].as_array().unwrap().iter()
        .find(|row| row["binding_id"] == "flagship-overtune-all-agents").unwrap().clone();
    assert_eq!(decision["status"], "selected");
    assert_eq!(decision["delivery"], "native_system_prompt");
    evidence("claude-launch-fixture.json", &json!({"argv":first["argv"],"user_message":first["text"],"decision":decision}));

    // Rules, not a style: the owner's prose style still applies beside it, with no conflict.
    let preview = d.call("mods.preview", json!({"source":"bundled:clear-prose","operation":"install"}));
    let prose = d.call("mods.install", json!({"preview_id":preview["id"],"confirm":true}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision":revision,"binding":{"mod_id":prose["id"],"version":prose["version"],
        "fingerprint":prose["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true}}));
    let run = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":prompt,"workspace_mode":"worktree"})));
    settle(&d, &run);
    let both = appended(&captures(&capture, 2)[1]);
    assert!(both.contains(&rules), "{both}");
    assert!(both.contains(&std::fs::read_to_string(repo_root().join("fixtures/mods/catalog/clear-prose/style.md")).unwrap()), "{both}");

    // Switchable: off for all agents means the next launch carries none of it.
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision":revision,"binding":{"id":"flagship-overtune-all-agents",
        "mod_id":"overtune","version":version["version"],"fingerprint":version["fingerprint"],
        "scope":{"kind":"all_agents"},"enabled":false}}));
    let run = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":prompt,"workspace_mode":"worktree"})));
    settle(&d, &run);
    let second = captures(&capture, 3)[2].clone();
    let argv = second["argv"].as_array().unwrap();
    assert!(!argv.iter().any(|a| a.as_str().unwrap_or_default().contains(ACK)), "{argv:?}");

    // Not removable: it comes with Overseer.
    let removed = d.try_call("mods.remove", json!({"mod_id":"overtune","fingerprint":version["fingerprint"],"confirm":true}));
    assert!(removed.is_err());
}

#[test]
fn codex_gets_overtune_as_developer_instructions() {
    let t = tmp();
    let capture = t.path().join("codex.jsonl");
    let fixture = t.path().join("codex-capture.js");
    // Codex runs on its app server: the rules are thread/start's developer instructions and the message
    // is the text of turn/start's input. One row per turn holds both.
    let transport = repo_root().join("fixtures/fake-harness/app-server-transport.js");
    std::fs::write(&fixture, format!(r#"#!/usr/bin/env node
if (process.argv.includes('--version')) {{ console.log('codex-capture 0.1'); process.exit(0); }}
require({transport:?}).serve(process.argv, out => ({{ close() {{}}, onLine(line) {{
  const m = JSON.parse(line), thread = 'thr-capture', turn = 'turn-capture';
  if (m.method === 'thread/start') globalThis.instructions = m.params.developerInstructions;
  if (m.method === 'initialize') out({{ id: m.id, result: {{ userAgent: 'codex-capture' }} }});
  else if (m.method === 'thread/start' || m.method === 'thread/resume') {{
    out({{ id: m.id, result: {{ thread: {{ id: thread }} }} }});
    out({{ method: 'thread/started', params: {{ thread: {{ id: thread }} }} }});
  }} else if (m.method === 'turn/start') {{
    const text = (m.params.input || []).filter(i => i.type === 'text').map(i => i.text).join('\n');
    require('fs').appendFileSync(process.env.MODS_CAPTURE_FILE, JSON.stringify({{ message: text, instructions: globalThis.instructions }}) + '\n');
    out({{ id: m.id, result: {{ turn: {{ id: turn, status: 'inProgress' }} }} }});
    out({{ method: 'turn/started', params: {{ threadId: thread, turn: {{ id: turn }} }} }});
    out({{ method: 'turn/completed', params: {{ threadId: thread, turn: {{ id: turn, status: 'completed', error: null }} }} }});
  }} else if (m.id !== undefined) out({{ id: m.id, error: {{ code: -32601, message: 'not in this fixture' }} }});
}} }}));
"#, transport = transport.display().to_string())).unwrap();
    std::fs::set_permissions(&fixture, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "on"),
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);
    downloaded(&d);
    let r = repo(&t.path().join("repo"));
    let prompt = "What is 2 + 2? Answer in one line.";
    let run = run_id(&d.call("task.create", json!({"repo":r,"harness":"codex","prompt":prompt,"workspace_mode":"worktree"})));
    settle(&d, &run);
    let first = captures(&capture, 1)[0].clone();
    let instructions = first["instructions"].as_str().expect("developer instructions");
    assert!(instructions.contains(&rules()), "{instructions}");
    assert!(instructions.contains(ACK));
    assert_eq!(first["message"], prompt, "the message is the words sent, alone");
    let why = d.call("mods.why", json!({"run_id":run}));
    let decision = why["last_turn"]["plan"]["decisions"].as_array().unwrap().iter()
        .find(|row| row["binding_id"] == "flagship-overtune-all-agents").unwrap().clone();
    assert_eq!(decision["delivery"], "native_developer_instructions");
    evidence("codex-launch-fixture.json", &json!({"instructions":instructions,"message":first["message"],"decision":decision}));
}

#[test]
fn the_catalog_pins_overtune_in_its_own_repository_at_v9_with_the_public_rules() {
    let entries: Value = serde_json::from_str(include_str!("../src/mods/catalog.json")).unwrap();
    let e = entries.as_array().unwrap().iter().find(|e| e["id"] == "overtune").unwrap();
    assert_eq!(e["repo"], "github.com/beelol/overseer-mod-overtune");
    assert_eq!((e["ref"].as_str().unwrap(), e["commit"].as_str().unwrap(), e["fingerprint"].as_str().unwrap()), PIN);
    let files: Vec<(&str, u64, &str)> = e["files"].as_array().unwrap().iter()
        .map(|f| (f["path"].as_str().unwrap(), f["bytes"].as_u64().unwrap(), f["sha256"].as_str().unwrap())).collect();
    assert_eq!(files, PIN_FILES, "the acknowledgment, the recipe, its lock and overtune-rules' AGENTS.md: nothing else");
    assert!(e.get("manifest").is_none(), "the catalog holds no mod content");
}

/// Only when asked (`OVERTUNE_MOD_DIR` and `OVERTUNE_RULES_DIR`: checkouts of
/// beelol/overseer-mod-overtune and beelol/overtune-rules): the daemon installs the real pin from
/// local copies of both repositories, refusing anything but the pinned fingerprint, and a Claude
/// Code turn's system prompt is the acknowledgment, then AGENTS.md with the resource cleanup rule,
/// each byte for byte the pinned file.
#[test]
#[ignore]
fn the_real_overtune_pin_delivers_the_acknowledgment_then_the_regenerated_rules() {
    use sha2::{Digest, Sha256};
    let t = tmp();
    let base = t.path().join("github");
    for (var, repo) in [("OVERTUNE_MOD_DIR", "overseer-mod-overtune"), ("OVERTUNE_RULES_DIR", "overtune-rules")] {
        let from = std::env::var(var).unwrap_or_else(|_| panic!("{var}"));
        std::fs::create_dir_all(base.join("beelol")).unwrap();
        git(&base.join("beelol"), &["clone", "-q", "--bare", &from, &format!("{repo}.git")]);
    }
    let entries: Value = serde_json::from_str(include_str!("../src/mods/catalog.json")).unwrap();
    let real: Vec<Value> = entries.as_array().unwrap().iter().filter(|e| e["id"] == "overtune").cloned().collect();
    let catalog = t.path().join("catalog.json");
    std::fs::write(&catalog, serde_json::to_string(&real).unwrap()).unwrap();
    let capture = t.path().join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "on"),
        ("OVERSEER_TEST_GITHUB_BASE", base.to_str().unwrap()),
        ("OVERSEER_TEST_MOD_CATALOG", catalog.to_str().unwrap()),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);
    let deadline = Instant::now() + Duration::from_secs(60);
    let version = loop {
        let list = d.call("mods.list", json!({}));
        if let Some(v) = list["installed"].as_array().unwrap().iter().find(|v| v["id"] == "overtune") { break v.clone(); }
        assert!(Instant::now() < deadline, "Overtune was never installed: {list}");
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(version["fingerprint"], PIN.2);
    assert_eq!(version["version"], "9");
    let r = repo(&t.path().join("repo"));
    let run = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":"Hello","workspace_mode":"worktree"})));
    settle(&d, &run);
    let system = appended(&captures(&capture, 1)[0]);
    let opening = "Optional mod rules:\n";
    let body = &system[system.find(opening).expect("the mods text") + opening.len()..];
    let body = &body[..body.find("\n[End optional Mods]").expect("its end")];
    // The two files in order, each joined by the delivery's blank line (a file's own last newline
    // is the delivery's line end).
    let sha = |b: &str| format!("{:x}", Sha256::digest(b.as_bytes()));
    let at = PIN_FILES[3].1 as usize;
    let ack = body[..at].to_string();
    let agents = format!("{}\n", body[at..].trim_start_matches('\n').trim_end_matches('\n'));
    let agents = agents.as_str();
    assert_eq!((ack.len() as u64, sha(&ack)), (PIN_FILES[3].1, PIN_FILES[3].2.to_string()), "the acknowledgment, byte for byte: {ack}");
    assert!(ack.contains(REAL_ACK));
    assert_eq!((agents.len() as u64, sha(agents)), (PIN_FILES[1].1, PIN_FILES[1].2.to_string()), "overtune-rules' AGENTS.md, byte for byte");
    assert!(agents.contains("close or remove it gracefully; do not wait for the whole task or turn to finish"), "the resource cleanup rule");
    evidence("real-overtune-system-prompt.txt", &json!(system));
}
