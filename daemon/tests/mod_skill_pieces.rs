//! Skill pieces: one piece per skill folder, an exact set per agent, and ordinary agents unchanged.
//! Fixture harnesses only; no model call.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

fn settle(d: &Daemon, id: &str) {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let state = d.call("state", json!({"include_hidden":true}));
        let r = state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()
            .clone();
        if r["status"] == "completed" {
            return;
        }
        assert!(
            !["failed", "cancelled", "interrupted"].contains(&r["status"].as_str().unwrap_or("")),
            "fixture failed: {r}"
        );
        assert!(Instant::now() < until, "agent did not finish: {r}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn install(d: &Daemon, source: &str) -> Value {
    let preview = d.call(
        "mods.preview",
        json!({"source":source,"operation":"install"}),
    );
    d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}),
    )["version"]
        .clone()
}

fn bind(d: &Daemon, binding: Value) -> Value {
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call(
        "mods.bind",
        json!({"expected_revision":revision,"binding":binding}),
    )["binding"]
        .clone()
}

fn on(d: &Daemon, v: &Value, skills: &[&str]) -> Value {
    bind(
        d,
        json!({"mod_id":v["id"],"version":v["version"],"fingerprint":v["fingerprint"],
        "scope":{"kind":"all_agents"},"enabled":true,"filters":{"skills":skills}}),
    )
}

fn builtin_off(d: &Daemon, id: &str) {
    let list = d.call("mods.list", json!({}));
    let row = list["builtin"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap()
        .clone();
    bind(
        d,
        json!({"id":format!("builtin-{id}-all-agents"),"mod_id":id,"version":"1",
        "fingerprint":row["fingerprint"],"scope":{"kind":"all_agents"},"enabled":false}),
    );
}

/// Every file under `root`, by relative path, with its bytes.
fn tree(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    let mut stack = vec![PathBuf::new()];
    while let Some(rel) = stack.pop() {
        for entry in fs::read_dir(root.join(&rel)).unwrap().flatten() {
            let rel = rel.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                stack.push(rel)
            } else {
                out.insert(rel.display().to_string(), fs::read(entry.path()).unwrap());
            }
        }
    }
    out
}

fn skill(root: &Path, name: &str, body: &str) {
    fs::create_dir_all(root.join(name)).unwrap();
    fs::write(
        root.join(name).join("SKILL.md"),
        format!("---\nname: {name}\ndescription: Test skill {name}.\n---\n{body}\n"),
    )
    .unwrap();
}

fn names(list: &Value, served_by: &str) -> Vec<String> {
    let mut out: Vec<String> = list["pieces"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["served_by"] == served_by)
        .map(|p| p["name"].as_str().unwrap().to_string())
        .collect();
    out.sort();
    out
}

fn plugin_dir(capture: &Path, line: usize) -> Option<PathBuf> {
    let rows = fs::read_to_string(capture).unwrap();
    let row: Value = serde_json::from_str(rows.lines().nth(line).unwrap()).unwrap();
    let args = row["argv"].as_array().unwrap().clone();
    args.windows(2)
        .find(|p| p[0] == "--plugin-dir")
        .map(|p| PathBuf::from(p[1].as_str().unwrap()))
}

fn fixture_daemon(t: &Path, extra: &[(&str, &str)]) -> (Daemon, PathBuf) {
    let capture = t.join("capture.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let mut env = vec![
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
    ];
    env.extend_from_slice(extra);
    let env: Vec<(&str, &str)> = env.into_iter().collect();
    (Daemon::start(&env), capture)
}

#[test]
fn a_mod_with_nine_skills_is_nine_pieces_and_a_mod_with_none_is_none() {
    let t = tmp();
    let (d, _) = fixture_daemon(t.path(), &[]);
    let skills = install(&d, "bundled:tstack");
    let text = install(&d, "bundled:clear-prose");
    on(&d, &skills, &[]);
    on(&d, &text, &[]);
    let list = d.call("mods.skills.list", json!({"harness":"claude"}));
    let from = |id: &str| {
        list["pieces"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p["source"]["mod_id"] == id)
            .count()
    };
    let mut expected: Vec<String> =
        fs::read_dir(repo_root().join("fixtures/mods/upstream/tstack/skills"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
    expected.sort();
    assert_eq!(expected.len(), 9);
    assert_eq!(from(skills["id"].as_str().unwrap()), 9, "{list}");
    assert_eq!(names(&list, "overseer"), expected);
    assert_eq!(
        from(text["id"].as_str().unwrap()),
        0,
        "a mod without skills has no pieces"
    );
    let prints: std::collections::BTreeSet<_> = list["pieces"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["served_by"] == "overseer")
        .map(|p| p["fingerprint"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(prints.len(), 9, "each piece has its own fingerprint");
}

#[test]
fn an_ordinary_agent_gets_the_same_skill_files_as_before_pieces() {
    let t = tmp();
    let (d, capture) = fixture_daemon(t.path(), &[]);
    let r = repo(&t.path().join("repo"));
    let v = install(&d, "bundled:tstack");
    on(&d, &v, &[]);
    let id = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":"Look only.","workspace_mode":"worktree"})));
    settle(&d, &id);
    let dir = plugin_dir(&capture, 0).expect("the mod's skills arrive as one private plugin");
    // Before pieces: every file under the mod's skills/ plus its licence, byte for byte.
    let upstream = repo_root().join("fixtures/mods/upstream/tstack");
    let mut expected: BTreeMap<String, Vec<u8>> = tree(&upstream.join("skills"))
        .into_iter()
        .map(|(rel, bytes)| (format!("skills/{rel}"), bytes))
        .collect();
    expected.insert(
        "LICENSE".into(),
        fs::read(upstream.join("LICENSE")).unwrap(),
    );
    let mut delivered = tree(&dir);
    assert!(delivered.remove(".claude-plugin/plugin.json").is_some());
    assert_eq!(
        delivered.keys().collect::<Vec<_>>(),
        expected.keys().collect::<Vec<_>>()
    );
    assert_eq!(delivered, expected);
    let why = d.call("mods.why", json!({"run_id":id}));
    assert_eq!(why["last_turn"]["delivery"], "native_skills");
}

#[test]
fn an_agent_given_one_piece_has_only_that_skill() {
    let t = tmp();
    let (d, capture) = fixture_daemon(t.path(), &[]);
    let r = repo(&t.path().join("repo"));
    let v = install(&d, "bundled:tstack");
    let binding = on(&d, &v, &["full-stop"]);
    assert_eq!(binding["filters"]["skills"], json!(["full-stop"]));
    let list = d.call("mods.skills.list", json!({"harness":"claude"}));
    assert_eq!(names(&list, "overseer"), vec!["full-stop"]);
    let id = run_id(&d.call("task.create", json!({"repo":r,"harness":"claude","model":"fixture","prompt":"Look only.","workspace_mode":"worktree"})));
    settle(&d, &id);
    let dir = plugin_dir(&capture, 0).unwrap();
    let skills: Vec<_> = fs::read_dir(dir.join("skills"))
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(skills, vec!["full-stop"]);
    assert_eq!(
        fs::read(dir.join("skills/full-stop/SKILL.md")).unwrap(),
        fs::read(repo_root().join("fixtures/mods/upstream/tstack/skills/full-stop/SKILL.md"))
            .unwrap()
    );
    assert!(
        dir.join("LICENSE").is_file(),
        "the licence travels with every piece"
    );
    let decisions =
        d.call("mods.why", json!({"run_id":id}))["last_turn"]["plan"]["decisions"].clone();
    let row = decisions
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["mod_id"] == v["id"])
        .unwrap()
        .clone();
    assert_eq!(row["skills"], json!(["full-stop"]), "{row}");

    // A choice naming none of the mod's skills delivers nothing from it.
    bind(
        &d,
        json!({"id":binding["id"],"mod_id":v["id"],"version":v["version"],"fingerprint":v["fingerprint"],
        "scope":{"kind":"all_agents"},"enabled":true,"filters":{"skills":["not-in-this-mod"]}}),
    );
    d.call("run.follow_up", json!({"run_id":id,"prompt":"Again."}));
    settle(&d, &id);
    assert!(plugin_dir(&capture, 1).is_none());
}

#[test]
fn a_mod_that_is_off_has_no_skills_listed() {
    let t = tmp();
    let (d, _) = fixture_daemon(t.path(), &[]);
    let v = install(&d, "bundled:tstack");
    let binding = on(&d, &v, &[]);
    assert_eq!(
        names(
            &d.call("mods.skills.list", json!({"harness":"claude"})),
            "overseer"
        )
        .len(),
        9
    );
    bind(
        &d,
        json!({"id":binding["id"],"mod_id":v["id"],"version":v["version"],"fingerprint":v["fingerprint"],
        "scope":{"kind":"all_agents"},"enabled":false}),
    );
    assert!(names(
        &d.call("mods.skills.list", json!({"harness":"claude"})),
        "overseer"
    )
    .is_empty());
}

#[test]
fn the_owners_own_skills_follow_each_tools_settings_mod() {
    let t = tmp();
    let sys = t.path().join("sys");
    let home = t.path().join("home");
    skill(&sys.join(".claude/skills"), "own-claude", "CLAUDE-OWN");
    skill(&sys.join(".codex/skills"), "own-codex", "CODEX-OWN");
    skill(&home.join(".agents/skills"), "own-agents", "AGENTS-OWN");
    let (d, _) = fixture_daemon(
        t.path(),
        &[
            ("OVERSEER_TEST_SYSTEM_HOME", sys.to_str().unwrap()),
            ("HOME", home.to_str().unwrap()),
        ],
    );
    let r = t.path().join("repo");
    skill(&r.join(".claude/skills"), "project-claude", "PROJECT");

    // Settings on (the default): the owner's own skills are listed beside the project's.
    let claude = d.call("mods.skills.list", json!({"harness":"claude","repo":r}));
    assert_eq!(
        names(&claude, "tool"),
        vec!["own-claude", "project-claude"],
        "{claude}"
    );
    let codex = d.call("mods.skills.list", json!({"harness":"codex-app"}));
    assert_eq!(
        names(&codex, "tool"),
        vec!["own-agents", "own-codex"],
        "{codex}"
    );

    // Settings off: neither listed nor sent. Codex still reads ~/.agents/skills: a stated leak.
    builtin_off(&d, "claude-settings");
    builtin_off(&d, "codex-settings");
    let claude = d.call("mods.skills.list", json!({"harness":"claude","repo":r}));
    assert_eq!(names(&claude, "tool"), vec!["project-claude"], "{claude}");
    let codex = d.call("mods.skills.list", json!({"harness":"codex-app"}));
    let leaks: Vec<_> = codex["pieces"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["leak"] == true)
        .map(|p| p["name"].clone())
        .collect();
    assert_eq!(leaks, vec![json!("own-agents")], "{codex}");
    assert_eq!(names(&codex, "tool"), vec!["own-agents"]);
}
