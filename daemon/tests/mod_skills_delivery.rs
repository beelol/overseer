//! Actual turn admission/launch and immutable native-skill inputs; no model call.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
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
            .unwrap();
        if r["status"] == "completed" {
            return;
        }
        assert!(
            !["failed", "cancelled", "interrupted"].contains(&r["status"].as_str().unwrap_or("")),
            "fixture failed: {r}"
        );
        assert!(Instant::now() < until, "run did not complete: {r}");
        std::thread::sleep(Duration::from_millis(20));
    }
}
fn bind(d: &Daemon, v: &Value, id: Option<&Value>, enabled: bool) -> Value {
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind",json!({"expected_revision":revision,"binding":{"id":id,"mod_id":v["id"],"version":v["version"],"fingerprint":v["fingerprint"],"scope":{"kind":"all_agents"},"enabled":enabled}}))["binding"].clone()
}
#[test]
fn claude_skill_mod_is_a_private_plugin_not_prompt_text_and_disable_changes_next_turn() {
    let t = tmp();
    let capture = t.path().join("capture.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
    ]);
    let r = repo(&t.path().join("repo"));
    let preview = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    // Skills arrive with an executable helper: installing needs the exact reviewed fingerprint.
    let refused = d.try_call("mods.install", json!({"preview_id":preview["id"],"confirm":true})).unwrap_err();
    assert!(refused.contains("exact reviewed fingerprint"), "{refused}");
    let v = d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    let binding = bind(&d, &v, None, true);
    let started=d.call("task.create",json!({"repo":r,"harness":"claude","model":"fixture","prompt":"Inspect the task only.","workspace_mode":"worktree","permission_mode":"manual"}));
    let id = run_id(&started);
    settle(&d, &id);
    let rows = fs::read_to_string(&capture).unwrap();
    let first: Value = serde_json::from_str(rows.lines().next().unwrap()).unwrap();
    let args = first["argv"].as_array().unwrap();
    let dir = args
        .windows(2)
        .find(|p| p[0] == "--plugin-dir")
        .expect("enabled skill Mod must use native plugin delivery")[1]
        .as_str()
        .unwrap();
    assert!(Path::new(dir).starts_with(d.home.path().join("runs").join(&id)));
    assert_eq!(
        fs::read(Path::new(dir).join("skills/full-stop/SKILL.md")).unwrap(),
        fs::read(repo_root().join("fixtures/mods/upstream/tstack/skills/full-stop/SKILL.md")).unwrap()
    );
    assert!(
        Path::new(dir).join("skills/full-send/SKILL.md").is_file(),
        "relative sibling dependency preserved"
    );
    assert!(Path::new(dir)
        .join("skills/babysit-pr/scripts/pr-wait")
        .is_file());
    assert!(
        !first["text"].as_str().unwrap().contains("FIXTURE-SKILL-COUNCIL"),
        "skill bodies must stay on demand"
    );
    assert!(
        !args.iter().any(|a| a == "--setting-sources"),
        "a skills mod never drops your own settings; only their built-in mod being off does"
    );
    assert!(args
        .windows(2)
        .any(|p| p[0] == "--permission-mode" && p[1] == "default"), "Ask first is Claude Code's default mode (AC-328): {args:?}");
    let why = d.call("mods.why", json!({"run_id":id}));
    assert_eq!(why["last_turn"]["delivery"], "native_skills");
    assert!(why["last_turn"]["planned_fingerprints"]
        .as_array()
        .unwrap()
        .contains(&v["fingerprint"]));
    bind(&d, &v, Some(&binding["id"]), false);
    d.call(
        "run.follow_up",
        json!({"run_id":id,"prompt":"Continue without the Mod."}),
    );
    settle(&d, &id);
    let rows = fs::read_to_string(&capture).unwrap();
    let last: Value = serde_json::from_str(rows.lines().last().unwrap()).unwrap();
    assert!(!last["argv"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a == "--plugin-dir"));
    assert_eq!(
        d.call("mods.why", json!({"run_id":id}))["last_turn"]["applied_fingerprints"],
        json!([])
    );
    assert!(
        !r.join(".claude").exists(),
        "native skill delivery must not write the owner repository"
    );
}
#[test]
fn unsupported_skill_snapshot_never_claims_no_mods() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let r = repo(&t.path().join("repo"));
    let p = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    let v = d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    bind(&d, &v, None, true);
    let start=d.call("task.create",json!({"repo":r,"harness":"generic","program":"/usr/bin/true","args":[],"workspace_mode":"worktree","prompt":"No native skills."}));
    let id = run_id(&start);
    settle(&d, &id);
    assert_eq!(
        d.call("mods.why", json!({"run_id":id}))["last_turn"]["delivery"],
        "unsupported"
    );
}

#[test]
fn opencode_private_native_skill_paths_preserve_permissions_and_disable_next_turn() {
    let t = tmp();
    let capture = t.path().join("skill-capture.jsonl");
    let native = t.path().join("native.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/opencode-skills-fixture.mjs");
    let mut d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_NATIVE_LOG", native.to_str().unwrap()),
        (
            "OPENCODE_CONFIG_CONTENT",
            r#"{"permission":{"bash":"ask","skill":"ask"},"skills":{"paths":[],"urls":[]}}"#,
        ),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "MOD_SKILL_CAPTURE,MOD_NATIVE_LOG,OPENCODE_CONFIG_CONTENT",
        ),
    ]);
    let r = repo(&t.path().join("repo"));
    let p = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    let v = d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    let binding = bind(&d, &v, None, true);
    let id=run_id(&d.call("task.create",json!({"repo":r,"harness":"opencode","profile_id":"system-opencode","model":"fixture/model","prompt":"Inspect the task only.","workspace_mode":"worktree"})));
    settle(&d, &id);
    let rows = fs::read_to_string(&capture).unwrap();
    let first: Value = serde_json::from_str(rows.lines().next().unwrap()).unwrap();
    let roots = first["config"]["skills"]["paths"]
        .as_array()
        .expect("enabled Mod must reach native OpenCode skill discovery");
    assert_eq!(roots.len(), 1);
    let root = Path::new(roots[0].as_str().unwrap());
    assert!(root.starts_with(d.home.path().join("runs").join(&id)));
    assert_eq!(fs::read_dir(root).unwrap().count(), 9);
    assert!(root.join("babysit-pr/scripts/pr-wait").is_file());
    assert!(root.join("full-stop/../full-send/SKILL.md").is_file());
    assert_eq!(first["config"]["permission"]["bash"], "ask");
    assert_eq!(first["config"]["permission"]["skill"], "ask");
    assert_eq!(first["config"]["skills"]["urls"], json!([]));
    assert_eq!(
        d.call("mods.why", json!({"run_id":id}))["last_turn"]["delivery"],
        "native_skills"
    );
    bind(&d, &v, Some(&binding["id"]), false);
    d.call(
        "run.follow_up",
        json!({"run_id":id,"prompt":"Continue without the Mod."}),
    );
    settle(&d, &id);
    let rows = fs::read_to_string(&capture).unwrap();
    let last: Value = serde_json::from_str(rows.lines().last().unwrap()).unwrap();
    assert_eq!(last["config"]["skills"]["paths"], json!([]));
    // Persistent off survives daemon restart; re-enabling creates a fresh turn-local tree.
    let mut child = d.child.take().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    d.spawn();
    assert_eq!(
        d.call("mods.why", json!({"run_id":id}))["desired"]["decisions"][0]["status"],
        "disabled"
    );
    bind(&d, &v, Some(&binding["id"]), true);
    d.call(
        "run.follow_up",
        json!({"run_id":id,"prompt":"Enable the reviewed skills again."}),
    );
    settle(&d, &id);
    let rows = fs::read_to_string(&capture).unwrap();
    let enabled: Value = serde_json::from_str(rows.lines().last().unwrap()).unwrap();
    assert_ne!(
        enabled["config"]["skills"]["paths"][0],
        first["config"]["skills"]["paths"][0]
    );
    assert!(
        root.join("full-stop/SKILL.md").is_file(),
        "old turn retains its captured bytes"
    );
    bind(&d, &v, Some(&binding["id"]), false);
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.remove",json!({"mod_id":v["id"],"fingerprint":v["fingerprint"],"expected_revision":revision,"confirm":true}));
    d.call(
        "run.follow_up",
        json!({"run_id":id,"prompt":"Continue after library removal."}),
    );
    settle(&d, &id);
    let rows = fs::read_to_string(&capture).unwrap();
    let removed: Value = serde_json::from_str(rows.lines().last().unwrap()).unwrap();
    assert_eq!(removed["config"]["skills"]["paths"], json!([]));
    assert!(
        root.join("full-stop/SKILL.md").is_file(),
        "removal must preserve historical turn evidence"
    );
    assert!(!r.join(".opencode").exists());
    assert!(!r.join(".agents").exists());
}

#[test]
fn opencode_skill_name_conflict_stops_before_harness_execution() {
    let t = tmp();
    let capture = t.path().join("capture.jsonl");
    let native = t.path().join("native.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/opencode-skills-fixture.mjs");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_NATIVE_LOG", native.to_str().unwrap()),
        ("MOD_SKILL_EXISTING", r#"["council"]"#),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "MOD_SKILL_CAPTURE,MOD_NATIVE_LOG,MOD_SKILL_EXISTING",
        ),
    ]);
    let r = repo(&t.path().join("repo"));
    let p = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    let v = d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    bind(&d, &v, None, true);
    let result = d.try_call("task.create", json!({"repo":r,"harness":"opencode","profile_id":"system-opencode","model":"fixture/model","prompt":"No execution on conflicting names.","workspace_mode":"worktree"}));
    if let Ok(start) = &result {
        let id = run_id(start);
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let state = d.call("state", json!({"include_hidden":true}));
            let run = state["runs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == id)
                .unwrap();
            if run["status"] == "failed" {
                assert_eq!(
                    d.call("mods.why", json!({"run_id":id}))["pending"],
                    true,
                    "rejected native discovery is still pending delivery"
                );
                break;
            }
            assert!(
                Instant::now() < until,
                "conflicting skill launch must fail: {run}"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    } else {
        assert!(result.unwrap_err().contains("skill"));
    }
    assert!(
        !capture.exists(),
        "conflict must not start the harness turn"
    );
    assert!(!native.exists(), "conflict must not execute a tool");
}

#[test]
fn native_skills_and_bundled_rtk_compose_without_reexecuting_the_tool() {
    let t = tmp();
    let capture = t.path().join("capture.jsonl");
    let native = t.path().join("native.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/opencode-skills-fixture.mjs");
    // The restricted artifact runner deliberately rejects /tmp's symlink alias.
    let home = tempfile::Builder::new().prefix("ovs-skills-compose-").tempdir_in("/private/tmp").unwrap();
    let mut d = Daemon::new(home, vec![
            ("OVERSEER_TEST_AUTO_DISABLED".into(), "1".into()),
            (
                "OVERSEER_OPENCODE_PATH".into(),
                fixture.display().to_string(),
            ),
            (
                "OVERSEER_CODEX_PATH".into(),
                "/nonexistent/harness-disabled-in-tests".into(),
            ),
            (
                "OVERSEER_CLAUDE_PATH".into(),
                "/nonexistent/harness-disabled-in-tests".into(),
            ),
            ("OVERSEER_CONTINUITY_PROBES".into(), "off".into()),
            ("OVERSEER_PUBLIC_STATUS".into(), "off".into()),
            ("MOD_SKILL_CAPTURE".into(), capture.display().to_string()),
            ("MOD_NATIVE_LOG".into(), native.display().to_string()),
            ("MOD_NATIVE_REALISTIC".into(), "1".into()),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH".into(),
                "MOD_SKILL_CAPTURE,MOD_NATIVE_LOG,MOD_NATIVE_REALISTIC".into(),
            ),
        ]);
    d.spawn();
    let r = repo(&t.path().join("repo"));
    let mut fingerprints = Vec::new();
    for source in ["bundled:tstack", "bundled:less-tool-noise"] {
        let p = d.call(
            "mods.preview",
            json!({"source":source,"operation":"install"}),
        );
        let v = d.call(
            "mods.install",
            json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
        )["version"]
            .clone();
        bind(&d, &v, None, true);
        fingerprints.push(v["fingerprint"].clone());
    }
    let id=run_id(&d.call("task.create",json!({"repo":r,"harness":"opencode","profile_id":"system-opencode","model":"fixture/model","prompt":"Inspect with both Mods.","workspace_mode":"worktree"})));
    settle(&d, &id);
    let saved = d.call("mods.why", json!({"run_id":id}))["last_turn"].clone();
    assert_eq!(
        saved["delivery"],
        "native_skills_and_native_result_transform"
    );
    for fingerprint in fingerprints {
        assert!(saved["planned_fingerprints"]
            .as_array()
            .unwrap()
            .contains(&fingerprint));
    }
    let rows: Vec<Value> = fs::read_to_string(&native)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(rows.iter().filter(|row| row["execution"] == 1).count(), 1);
    let measurement = d.call("mods.why", json!({"run_id":id}))["result_measurement"].clone();
    let metadata = rows.iter().find(|row| row.get("after").is_some()).unwrap()["metadata"].clone();
    assert!(
        metadata.get("overseerHookError").is_none(),
        "native hook failed: {metadata}"
    );
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let disposition: String = db
        .query_row(
            "SELECT disposition FROM mod_raw_results WHERE run_id=?1",
            [&id],
            |row| row.get(0),
        )
        .unwrap();
    let program_outcome: Vec<String> = db
        .prepare("SELECT coalesce(outcome,'unknown') FROM mod_artifact_references WHERE run_id=?1")
        .unwrap()
        .query_map([&id], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(measurement["transformed_results"].as_i64().unwrap_or(0)>0,"no transformation: {measurement}; disposition={disposition}; program={program_outcome:?}; metadata={metadata}");
    let transformed = rows.iter().find_map(|row| row["after"].as_str()).unwrap();
    assert!(transformed.contains("120 passed"));
    assert!(
        !transformed.contains("test suite::case_"),
        "bundled RTK must compress recognized successful cargo output: {transformed}"
    );
    let capture: Value =
        serde_json::from_str(fs::read_to_string(capture).unwrap().lines().next().unwrap()).unwrap();
    assert_eq!(
        capture["config"]["skills"]["paths"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(capture["config"]["plugin"].as_array().unwrap().len(), 1);
}

#[test]
fn native_skill_scopes_keep_repository_off_and_agent_override_isolated_after_restart() {
    let t = tmp();
    let capture = t.path().join("scope-capture.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let mut d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("MODS_CAPTURE_FILE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE"),
    ]);
    let a = repo(&t.path().join("repo-a"));
    let b = repo(&t.path().join("repo-b"));
    let p = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    let v = d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    bind(&d, &v, None, true);
    let create = |d: &Daemon, repo: &Path| {
        run_id(&d.call("task.create", json!({"repo":repo,"harness":"claude","model":"fixture","prompt":"Inspect only.","workspace_mode":"worktree","permission_mode":"manual"})))
    };
    let delivered = |expected: bool| {
        let rows = fs::read_to_string(&capture).unwrap();
        let row: Value = serde_json::from_str(rows.lines().last().unwrap()).unwrap();
        assert_eq!(
            row["argv"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a == "--plugin-dir"),
            expected,
            "native launch must reflect only this turn's winning scope"
        );
    };
    let first = create(&d, &a);
    settle(&d, &first);
    delivered(true);
    let frozen = d.call("mods.why", json!({"run_id":first}))["last_turn"].clone();
    let scoped = |d: &Daemon, scope: Value, enabled: bool| {
        let revision = d.call("mods.list", json!({}))["revision"].clone();
        d.call("mods.bind",json!({"expected_revision":revision,"binding":{"mod_id":v["id"],"version":v["version"],"fingerprint":v["fingerprint"],"scope":scope,"enabled":enabled}}))["binding"].clone()
    };
    scoped(
        &d,
        json!({"kind":"repository","repo_key":frozen["context"]["repo_key"]}),
        false,
    );
    let second = create(&d, &a);
    settle(&d, &second);
    delivered(false);
    let other = create(&d, &b);
    settle(&d, &other);
    delivered(true);
    let one_agent = scoped(&d, json!({"kind":"agent","run_id":first}), true);
    let mut child = d.child.take().unwrap();
    child.kill().unwrap();
    child.wait().unwrap();
    d.spawn();
    d.call(
        "run.follow_up",
        json!({"run_id":first,"prompt":"Use this agent's explicit override."}),
    );
    settle(&d, &first);
    delivered(true);
    d.call(
        "run.follow_up",
        json!({"run_id":second,"prompt":"Other agent remains off."}),
    );
    settle(&d, &second);
    delivered(false);
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call(
        "mods.unbind",
        json!({"binding_id":one_agent["id"],"expected_revision":revision}),
    );
    d.call(
        "run.follow_up",
        json!({"run_id":first,"prompt":"Fall back to repository off."}),
    );
    settle(&d, &first);
    delivered(false);
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let original: String = db
        .query_row(
            "SELECT content FROM turn_mods WHERE turn_id=?1",
            [frozen["turn_id"].as_str().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    let original: Value = serde_json::from_str(&original).unwrap();
    assert_eq!(
        original["plan"], frozen["plan"],
        "later scope edits cannot rewrite an admitted turn"
    );
    assert!(!a.join(".claude").exists());
    assert!(!b.join(".claude").exists());
}

#[test]
fn codex_native_roots_are_verified_before_thread_start_and_removed_next_turn() {
    let t = tmp();
    let capture = t.path().join("codex-skills.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/codex-skills-fixture.mjs");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MOD_SKILL_CAPTURE"),
    ]);
    let r = repo(&t.path().join("repo"));
    let p = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    let v = d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    let binding = bind(&d, &v, None, true);
    let id=run_id(&d.call("task.create",json!({"repo":r,"harness":"codex-app","model":"fixture","prompt":"Inspect the task only.","workspace_mode":"worktree","sandbox":"read_only","approval_policy":"on-request"})));
    settle(&d, &id);
    let rows: Vec<Value> = fs::read_to_string(&capture)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let set = rows
        .iter()
        .position(|row| row["method"] == "skills/extraRoots/set")
        .expect("selected skills must use process-local roots, never global plugin installation");
    let thread = rows
        .iter()
        .position(|row| row["method"] == "thread/start")
        .unwrap();
    assert!(set > 0 && set < thread);
    assert_eq!(rows[set - 1]["method"], "skills/list");
    assert_eq!(rows[set + 1]["method"], "skills/list");
    assert_eq!(rows[thread]["params"]["sandbox"], "read-only");
    assert_eq!(rows[thread]["params"]["approvalPolicy"], "on-request");
    let root = Path::new(rows[set]["params"]["extraRoots"][0].as_str().unwrap());
    assert!(root.starts_with(d.home.path().canonicalize().unwrap().join("runs").join(&id)));
    assert_eq!(fs::read_dir(root).unwrap().count(), 9);
    assert!(root.join("babysit-pr/scripts/pr-wait").is_file());
    let turn = rows
        .iter()
        .find(|row| row["method"] == "turn/start")
        .unwrap();
    assert_eq!(turn["params"]["input"][0]["text"], "Inspect the task only.");
    assert_eq!(
        d.call("mods.why", json!({"run_id":id}))["last_turn"]["delivery"],
        "native_skills"
    );
    bind(&d, &v, Some(&binding["id"]), false);
    d.call(
        "run.follow_up",
        json!({"run_id":id,"prompt":"Continue without skills."}),
    );
    settle(&d, &id);
    let rows: Vec<Value> = fs::read_to_string(&capture)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let resumed = rows
        .iter()
        .rfind(|row| row["method"] == "thread/resume")
        .unwrap();
    assert_eq!(resumed["roots"], json!([]));
    assert_eq!(
        rows.iter()
            .filter(|row| row["method"] == "skills/extraRoots/set")
            .count(),
        1
    );
    assert!(root.join("full-stop/SKILL.md").is_file());
    assert!(!r.join(".codex").exists());
    assert!(!r.join(".agents").exists());
}

#[test]
fn codex_skill_conflicts_unsupported_rpc_and_incomplete_catalog_fail_before_native_turns() {
    for mode in ["conflict", "qualified-conflict", "unsupported", "missing", "foreign"] {
        let t = tmp();
        let capture = t.path().join("codex-refusal.jsonl");
        let fixture = repo_root().join("fixtures/fake-harness/codex-skills-fixture.mjs");
        let d = Daemon::start(&[
            ("OVERSEER_TEST_AUTO_DISABLED", "1"),
            ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
            ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
            ("MOD_SKILL_MODE", mode),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "MOD_SKILL_CAPTURE,MOD_SKILL_MODE",
            ),
        ]);
        let r = repo(&t.path().join("repo"));
        let p = d.call(
            "mods.preview",
            json!({"source":"bundled:tstack","operation":"install"}),
        );
        let v = d.call(
            "mods.install",
            json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
        )["version"]
            .clone();
        bind(&d, &v, None, true);
        let id=run_id(&d.call("task.create",json!({"repo":r,"harness":"codex-app","model":"fixture","prompt":"Must not start on refused discovery.","workspace_mode":"worktree"})));
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let run = d.run(&id);
            if run["status"] == "failed" {
                break;
            }
            assert!(
                Instant::now() < until,
                "{mode}: discovery did not fail: {run}"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        let rows: Vec<Value> = fs::read_to_string(&capture)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert!(
            !rows.iter().any(|row| row["method"] == "thread/start"
                || row["method"] == "thread/resume"
                || row["method"] == "turn/start"),
            "{mode}: failed discovery must precede every native thread/model turn"
        );
        assert_eq!(
            d.call("mods.why", json!({"run_id":id}))["pending"],
            true,
            "{mode}: selected but unaccepted skills must remain pending"
        );
        if mode == "conflict" {
            assert!(!rows
                .iter()
                .any(|row| row["method"] == "skills/extraRoots/set"));
        }
    }
}

#[test]
fn codex_native_acceptance_event_waits_for_the_real_turn_reply() {
    let t = tmp();
    let capture = t.path().join("codex-held.jsonl");
    let release = t.path().join("release");
    let fixture = repo_root().join("fixtures/fake-harness/codex-skills-fixture.mjs");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CODEX_PATH", fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_SKILL_MODE", "hold"),
        ("MOD_SKILL_RELEASE", release.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "MOD_SKILL_CAPTURE,MOD_SKILL_MODE,MOD_SKILL_RELEASE",
        ),
    ]);
    let r = repo(&t.path().join("repo"));
    let p = d.call(
        "mods.preview",
        json!({"source":"bundled:tstack","operation":"install"}),
    );
    let v = d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    bind(&d, &v, None, true);
    let id=run_id(&d.call("task.create",json!({"repo":r,"harness":"codex-app","model":"fixture","prompt":"Wait for native turn acknowledgment.","workspace_mode":"worktree"})));
    let until = Instant::now() + Duration::from_secs(10);
    while !fs::read_to_string(&capture)
        .unwrap_or_default()
        .contains("turn/start")
    {
        assert!(Instant::now() < until);
        std::thread::sleep(Duration::from_millis(20));
    }
    let before = d.call("mods.why", json!({"run_id":id}));
    assert_eq!(before["pending"], true);
    assert_eq!(before["last_turn"]["outcome"], "prepared");
    assert_eq!(before["last_turn"]["applied_fingerprints"], json!([]));
    fs::write(&release, b"go").unwrap();
    settle(&d, &id);
    let events = d.events(&id);
    let accepted = events
        .iter()
        .rev()
        .find(|event| event["kind"] == "mods_applied")
        .unwrap();
    assert_eq!(
        accepted["payload"]["snapshot"]["outcome"], "transport_accepted",
        "native acknowledgment must publish the normal Mods event"
    );
    assert_eq!(
        accepted["payload"]["snapshot"]["skills"]["state"],
        "turn_accepted"
    );
    assert_eq!(
        accepted["payload"]["snapshot"]["applied_fingerprints"],
        json!([v["fingerprint"]])
    );
    assert!(accepted["payload"]["snapshot"]
        .get("skills_private")
        .is_none());
}

#[test]
#[ignore = "requires installed OpenCode; loopback mock provider only, no owner account"]
fn installed_opencode_cli_helper_obeys_native_permissions_through_real_daemon() {
    use std::process::{Child, Command, Stdio};
    use sha2::{Digest, Sha256};
    struct Mock(Child);
    impl Drop for Mock { fn drop(&mut self) { let _=self.0.kill(); let _=self.0.wait(); } }
    let binary=std::env::var_os("OVERSEER_INSTALLED_OPENCODE").map(std::path::PathBuf::from)
        .unwrap_or_else(||std::path::PathBuf::from(std::env::var("HOME").unwrap()).join(".opencode/bin/opencode"));
    assert!(binary.is_file(),"installed OpenCode required");
    let helper_pin="90393f85b95b78bff1b039744bdfb09dc88ff2b430e1c3df687ee6f449c97214";
    let skill_body=fs::read_to_string(repo_root().join("fixtures/mods/upstream/tstack/skills/babysit-pr/SKILL.md")).unwrap();
    let mut observations=Vec::new();
    for permission in ["ask","allow"] {
        let scratch=tempfile::Builder::new().prefix("ovs-native-cli-helper-").tempdir_in("/private/tmp").unwrap();
        let home=scratch.path().join("home"); fs::create_dir(&home).unwrap();
        let daemon_home=tempfile::Builder::new().prefix("ovs-native-cli-daemon-").tempdir_in("/private/tmp").unwrap();
        let port_file=scratch.path().join("port");let capture=scratch.path().join("capture.jsonl");let errors=scratch.path().join("errors.log");let witness=daemon_home.path().join("helper-ran");
        let mock_config=scratch.path().join("mock.json");
        fs::write(&mock_config,json!({"home":daemon_home.path(),"port_file":port_file,"capture":capture,"errors":errors,"witness":witness,"helper_sha256":helper_pin}).to_string()).unwrap();
        let _mock=Mock(Command::new("node").arg(repo_root().join("fixtures/mock-native-helper/server.js")).arg(&mock_config)
            .env_clear().env("PATH",std::env::var("PATH").unwrap()).env("HOME",&home)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap());
        let deadline=Instant::now()+Duration::from_secs(10);
        while !port_file.exists() { assert!(Instant::now()<deadline,"mock provider did not start");std::thread::sleep(Duration::from_millis(20)); }
        let port=fs::read_to_string(&port_file).unwrap();
        let mut external=serde_json::Map::new();external.insert(format!("{}/**",daemon_home.path().display()),json!("allow"));
        let inline=json!({"enabled_providers":["mock"],"model":"mock/mock-coder","small_model":"mock/mock-coder",
            "provider":{"mock":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":format!("http://127.0.0.1:{port}/v1"),"apiKey":"fixture"},"models":{"mock-coder":{"name":"Private CLI helper fixture","limit":{"context":32000,"output":1024}}}}},
            "permission":{"*":"deny","skill":"allow","bash":permission,"external_directory":external},"skills":{"paths":[],"urls":[]}}).to_string();
        let mut d=Daemon::new(daemon_home, vec![
            ("HOME".into(),home.display().to_string()),("OVERSEER_TEST_SYSTEM_HOME".into(),home.display().to_string()),
            ("XDG_CONFIG_HOME".into(),home.join("config").display().to_string()),("XDG_DATA_HOME".into(),home.join("data").display().to_string()),("XDG_CACHE_HOME".into(),home.join("cache").display().to_string()),("XDG_STATE_HOME".into(),home.join("state").display().to_string()),
            ("OVERSEER_TEST_AUTO_DISABLED".into(),"1".into()),("OVERSEER_CONTINUITY_PROBES".into(),"off".into()),("OVERSEER_PUBLIC_STATUS".into(),"off".into()),
            ("OVERSEER_CODEX_PATH".into(),"/nonexistent/codex".into()),("OVERSEER_CLAUDE_PATH".into(),"/nonexistent/claude".into()),("OVERSEER_OPENCODE_PATH".into(),binary.display().to_string()),
            ("OPENCODE_CONFIG_CONTENT".into(),inline.clone()),("OPENCODE_DISABLE_AUTOUPDATE".into(),"1".into()),("OPENCODE_DISABLE_MODELS_FETCH".into(),"1".into()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH".into(),"OPENCODE_CONFIG_CONTENT,OPENCODE_DISABLE_AUTOUPDATE,OPENCODE_DISABLE_MODELS_FETCH".into()),("OVERSEER_NOTIFY_PROGRAM".into(),"/usr/bin/true".into())]);
        d.spawn();
        let profile=d.call("profile.create",json!({"name":"Private native CLI fixture","harness":"opencode"}));
        let repository=repo(&scratch.path().join("repo"));let initial_repo=fingerprint(&repository);
        let preview=d.call("mods.preview",json!({"source":"bundled:tstack","operation":"install"}));
        let version=d.call("mods.install",json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}))["version"].clone();
        bind(&d,&version,None,true);
        let made=d.call("task.create",json!({"repo":repository,"harness":"opencode","profile_id":profile["id"],"model":"mock/mock-coder","prompt":"Load babysit-pr and print its pinned helper help. No PR monitoring.","workspace_mode":"worktree","extra_args":["--pure","--title",format!("Private CLI helper {permission}")]}));
        let run=run_id(&made);let final_state=d.wait_done(&run,40);
        let allowed=permission=="allow";
        assert_eq!(final_state["status"],if allowed {"completed"} else {"unknown"},"unexpected native CLI final state: {final_state}; {:?}",d.events(&run));
        if !allowed {
            let raw=d.call("run.raw_output",json!({"run_id":run,"max_bytes":12000}));
            let error_frames=raw["lines"].as_array().unwrap().iter().filter_map(|line|line["d"].as_str()).flat_map(str::lines).filter_map(|line|serde_json::from_str::<Value>(line).ok()).filter(|frame|frame["part"]["state"]["status"]=="error").collect::<Vec<_>>();
            println!("NATIVE_CLI_REFUSAL {}",serde_json::to_string(&error_frames).unwrap());
            assert!(!error_frames.is_empty(), "actual native error frame missing");
        }
        assert!(!errors.exists(),"provider fixture failed: {}",fs::read_to_string(&errors).unwrap_or_default());
        let rows=fs::read_to_string(&capture).unwrap().lines().map(|line|serde_json::from_str::<Value>(line).unwrap()).collect::<Vec<_>>();
        assert_eq!(rows.len(),if allowed {3}else{2},"native CLI must not silently retry after ask/rejection");
        let initial=rows[0]["body"].to_string();
        for name in ["babysit-pr","council","file-pr","full-send","full-stop","leaving-pr-comments","modernize","sol-loop","takeover"] { assert!(initial.contains(name),"missing native catalog entry {name}"); }
        let on_demand=rows[1]["body"]["messages"].as_array().unwrap().iter().filter(|message|message["role"]=="tool").map(|message|message.to_string()).collect::<Vec<_>>().join("\n");
        let body=skill_body.splitn(3,"---").nth(2).unwrap().trim();let escaped=serde_json::to_string(body).unwrap();
        assert!(on_demand.contains(&escaped[1..escaped.len()-1]),"native skill body changed or absent");
        let helper=std::path::PathBuf::from(rows[1]["helper"].as_str().expect("provider must derive helper from actual native skill output"));
        assert!(helper.starts_with(d.home.path().join("runs").join(&run)));
        assert_eq!(format!("{:x}",Sha256::digest(fs::read(&helper).unwrap())),helper_pin);
        assert_eq!(witness.exists(),allowed,"native permission failed to control helper execution");
        if allowed {assert_eq!(fs::read_to_string(&witness).unwrap(),"qualified-once");assert!(rows[2]["body"].to_string().to_lowercase().contains("usage: pr-wait"));}
        let applied=d.call("mods.why",json!({"run_id":run}));
        assert_eq!(applied["last_turn"]["delivery"],"native_skills");
        assert_eq!(applied["last_turn"]["outcome"],"transport_accepted");
        assert_eq!(applied["last_turn"]["plan"]["versions"][0]["fingerprint"],version["fingerprint"]);
        assert_eq!(fingerprint(&repository),initial_repo,"native Mod route changed the initial repository");
        if !allowed {
            assert!(d.events(&run).iter().any(|event|event["kind"]=="tool_result" && event["payload"]["is_error"]==true && event["payload"]["output"].as_str().is_some_and(|text|text.to_lowercase().contains("reject"))),"native permission refusal reason must remain visible in Audit");
        }
        observations.push(json!({"permission":permission,"helper_executed_once":allowed,"provider_requests":rows.len(),"catalog_names":9,"exact_skill_body":true,"helper_sha256":helper_pin,"native_version":final_state["harness_version"],"normal_daemon_adapter":true,"owner_auth_used":false}));
    }
    println!("NATIVE_OPENCODE_CLI_HELPER {}",serde_json::to_string(&observations).unwrap());
}

#[test]
#[ignore = "requires installed Codex app-server; loopback provider only, no owner account"]
fn installed_codex_skill_read_and_helper_require_separate_native_approvals() {
    use std::process::{Child, Command, Stdio};
    use sha2::{Digest,Sha256};
    struct Mock(Child);
    impl Drop for Mock { fn drop(&mut self) { let _=self.0.kill();let _=self.0.wait(); } }
    let binary=Path::new("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex");
    assert!(binary.is_file(),"installed production Codex required");
    let helper_pin="90393f85b95b78bff1b039744bdfb09dc88ff2b430e1c3df687ee6f449c97214";
    let skill_body=fs::read_to_string(repo_root().join("fixtures/mods/upstream/tstack/skills/babysit-pr/SKILL.md")).unwrap();
    let mut observations=Vec::new();
    for decision in ["cancel","accept"] {
        let scratch=tempfile::Builder::new().prefix("ovs-codex-native-helper-").tempdir_in("/private/tmp").unwrap();
        let home=scratch.path().join("home");fs::create_dir(&home).unwrap();
        let daemon_home=tempfile::Builder::new().prefix("ovs-codex-helper-daemon-").tempdir_in("/private/tmp").unwrap();
        let port_file=scratch.path().join("port");let capture=scratch.path().join("capture.jsonl");let errors=scratch.path().join("errors.log");let witness=daemon_home.path().join("helper-ran");
        let mock_config=scratch.path().join("mock.json");fs::write(&mock_config,json!({"home":daemon_home.path(),"port_file":port_file,"capture":capture,"errors":errors,"witness":witness,"helper_sha256":helper_pin}).to_string()).unwrap();
        let _mock=Mock(Command::new("node").arg(repo_root().join("fixtures/mock-native-helper/codex.js")).arg(&mock_config)
            .env_clear().env("PATH",std::env::var("PATH").unwrap()).env("HOME",&home)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap());
        let deadline=Instant::now()+Duration::from_secs(10);
        while !port_file.exists() {assert!(Instant::now()<deadline,"mock did not start");std::thread::sleep(Duration::from_millis(20));}
        let port=fs::read_to_string(&port_file).unwrap();
        let mut d=Daemon::new(daemon_home, vec![
            ("HOME".into(),home.display().to_string()),("OVERSEER_TEST_SYSTEM_HOME".into(),home.display().to_string()),
            ("XDG_CONFIG_HOME".into(),home.join("config").display().to_string()),("XDG_DATA_HOME".into(),home.join("data").display().to_string()),("XDG_CACHE_HOME".into(),home.join("cache").display().to_string()),("XDG_STATE_HOME".into(),home.join("state").display().to_string()),
            ("OVERSEER_TEST_AUTO_DISABLED".into(),"1".into()),("OVERSEER_CONTINUITY_PROBES".into(),"off".into()),("OVERSEER_PUBLIC_STATUS".into(),"off".into()),
            ("OVERSEER_CODEX_PATH".into(),binary.display().to_string()),("OVERSEER_CLAUDE_PATH".into(),"/nonexistent/claude".into()),("OVERSEER_OPENCODE_PATH".into(),"/nonexistent/opencode".into()),("OVERSEER_NOTIFY_PROGRAM".into(),"/usr/bin/true".into())]);
        d.spawn();
        let profile=d.call("profile.create",json!({"name":"Private native Codex helper","harness":"codex"}));
        let config=Path::new(profile["home"].as_str().unwrap()).join("codex");fs::create_dir_all(&config).unwrap();
        let config_file=config.join("config.toml");let config_text=format!("model_provider='fixture'\n[model_providers.fixture]\nname='Loopback native helper'\nbase_url='http://127.0.0.1:{port}/v1'\nwire_api='responses'\nrequires_openai_auth=false\nsupports_websockets=false\nrequest_max_retries=0\nstream_max_retries=0\n");fs::write(&config_file,&config_text).unwrap();
        let repository=repo(&scratch.path().join("repo"));let initial=fingerprint(&repository);
        let p=d.call("mods.preview",json!({"source":"bundled:tstack","operation":"install"}));
        let version=d.call("mods.install",json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}))["version"].clone();bind(&d,&version,None,true);
        let made=d.call("task.create",json!({"repo":repository,"harness":"codex-app","profile_id":profile["id"],"model":"mock-model","effort":"low","sandbox":"read_only","approval_policy":"on-request","prompt":"Load babysit-pr on demand and print its pinned helper help only.","workspace_mode":"worktree"}));
        let run=run_id(&made);let mut keys=Vec::new();let mut helper_effect=String::new();
        for step in 0..2 {
            let deadline=Instant::now()+Duration::from_secs(30);
            let request=loop {
                let list=d.call("run.requests",json!({"run_id":run}))["requests"].as_array().unwrap().clone();
                if let Some(request)=list.into_iter().find(|request|request["lifecycle"]=="pending" && !keys.contains(&request["key"])) {break request;}
                let state=d.run(&run);
                if ["failed","completed","cancelled","unknown"].contains(&state["status"].as_str().unwrap_or("")) {
                    panic!("native turn ended before helper approval: {state}; mock errors={}",fs::read_to_string(&errors).unwrap_or_default());
                }
                assert!(Instant::now()<deadline,"native helper approval missing: {state}; errors={}",fs::read_to_string(&errors).unwrap_or_default());std::thread::sleep(Duration::from_millis(20));
            };
            assert_eq!(request["family"],"command");assert_eq!(request["run_id"],run);assert!(!witness.exists(),"helper executed before its own native approval");
            let choices=request["choices"].as_array().unwrap();
            let choice=if step==0 || decision=="accept" {choices.iter().find(|choice|choice["effect"]=="allow_once")} else {choices.iter().find(|choice|choice["effect"]=="cancel")}.expect("native request must expose the chosen action");
            if step==1 {helper_effect=choice["effect"].as_str().unwrap().to_string();}
            println!("NATIVE_CODEX_HELPER_CHOICE {}",json!({"step":step,"effect":choice["effect"]}));
            let sent=d.call("run.request.answer",json!({"run_id":run,"request_key":request["key"],"revision":request["revision"],"answer":{"kind":"choice","choice_key":choice["key"]}}));
            assert_eq!(sent["delivery"],"written");keys.push(request["key"].clone());
        }
        assert_ne!(keys[0],keys[1],"read approval must not authorize helper execution");
        let allowed=decision=="accept";
        let final_state=d.wait_done(&run,30);assert_eq!(final_state["status"],if allowed {"completed"} else {"failed"},"{final_state}; {:?}",d.events(&run));
        assert!(!errors.exists(),"mock fixture errors: {}",fs::read_to_string(&errors).unwrap_or_default());
        let rows=fs::read_to_string(&capture).unwrap().lines().map(|line|serde_json::from_str::<Value>(line).unwrap()).collect::<Vec<_>>();assert_eq!(rows.len(),if allowed {3} else {2},"native cancellation stops; approved helper continues without retries");
        let initial_input=rows[0]["body"].to_string();for name in ["babysit-pr","council","file-pr","full-send","full-stop","leaving-pr-comments","modernize","sol-loop","takeover"] {assert!(initial_input.contains(name),"native catalog missing {name}");}
        let second_input=rows[1]["body"].to_string();let escaped=serde_json::to_string(skill_body.trim()).unwrap();assert!(second_input.contains(&escaped[1..escaped.len()-1]),"exact on-demand skill body absent from next provider input");
        let helper=std::path::PathBuf::from(rows[0]["helper"].as_str().unwrap());assert!(helper.starts_with(d.home.path().join("runs").join(&run)));assert_eq!(format!("{:x}",Sha256::digest(fs::read(&helper).unwrap())),helper_pin);
        assert_eq!(witness.exists(),allowed,"helper decision did not control protected execution");
        if allowed {
            let final_input=rows[2]["body"]["input"].as_array().unwrap().iter().find(|row|row["type"]=="function_call_output" && row["call_id"]=="call_skill_helper").expect("native helper tool outcome missing").to_string().to_lowercase();
            assert_eq!(fs::read_to_string(&witness).unwrap(),"qualified-once");assert!(final_input.contains("usage: pr-wait"));
        } else {
            assert_eq!(helper_effect,"cancel");
            assert!(d.events(&run).iter().any(|event|event["kind"]=="turn_done" && event["payload"]["ok"]==false && event["payload"]["summary"]=="interrupted"),"native cancellation outcome must remain visible");
        }
        let snapshot=d.call("mods.why",json!({"run_id":run}))["last_turn"].clone();assert_eq!(snapshot["delivery"],"native_skills");assert_eq!(snapshot["outcome"],"transport_accepted");assert_eq!(snapshot["plan"]["versions"][0]["fingerprint"],version["fingerprint"]);
        assert_eq!(fingerprint(&repository),initial);assert_eq!(fs::read_to_string(&config_file).unwrap(),config_text);
        observations.push(json!({"decision":decision,"helper_choice_effect":helper_effect,"separate_read_and_helper_approvals":true,"helper_executed_once":allowed,"provider_requests":rows.len(),"exact_skill_body":true,"catalog_names":9,"helper_sha256":helper_pin,"native_version":final_state["harness_version"],"normal_daemon_adapter":true,"owner_auth_used":false}));
    }
    println!("NATIVE_CODEX_SKILL_HELPER {}",serde_json::to_string(&observations).unwrap());
}

#[test]
#[ignore = "explicit pinned Trail runtime install plus installed OpenCode; loopback provider, no owner account"]
fn installed_opencode_composes_trail_tstack_and_rtk_through_real_daemon() {
    use std::process::{Child, Command, Stdio};
    use sha2::{Digest, Sha256};
    struct Mock(Child);
    impl Drop for Mock { fn drop(&mut self) { let _=self.0.kill(); let _=self.0.wait(); } }
    let binary=std::env::var_os("OVERSEER_INSTALLED_OPENCODE").map(std::path::PathBuf::from)
        .unwrap_or_else(||std::path::PathBuf::from(std::env::var("HOME").unwrap()).join(".opencode/bin/opencode"));
    assert!(binary.is_file(),"installed OpenCode required");
    let helper_pin="90393f85b95b78bff1b039744bdfb09dc88ff2b430e1c3df687ee6f449c97214";
    let skill_body=fs::read_to_string(repo_root().join("fixtures/mods/upstream/tstack/skills/babysit-pr/SKILL.md")).unwrap();
    let mut observations=Vec::new();
    {
        let permission="allow";
        let scratch=tempfile::Builder::new().prefix("ovs-native-cli-helper-").tempdir_in("/private/tmp").unwrap();
        let home=scratch.path().join("home"); fs::create_dir(&home).unwrap();
        let daemon_home=tempfile::Builder::new().prefix("ovs-native-cli-daemon-").tempdir_in("/private/tmp").unwrap();
        let port_file=scratch.path().join("port");let capture=scratch.path().join("capture.jsonl");let errors=scratch.path().join("errors.log");let witness=daemon_home.path().join("helper-ran");
        let mock_config=scratch.path().join("mock.json");
        fs::write(&mock_config,json!({"home":daemon_home.path(),"port_file":port_file,"capture":capture,"errors":errors,"witness":witness,"helper_sha256":helper_pin,"compose":true}).to_string()).unwrap();
        let _mock=Mock(Command::new("node").arg(repo_root().join("fixtures/mock-native-helper/server.js")).arg(&mock_config)
            .env_clear().env("PATH",std::env::var("PATH").unwrap()).env("HOME",&home)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap());
        let deadline=Instant::now()+Duration::from_secs(10);
        while !port_file.exists() { assert!(Instant::now()<deadline,"mock provider did not start");std::thread::sleep(Duration::from_millis(20)); }
        let port=fs::read_to_string(&port_file).unwrap();
        let mut external=serde_json::Map::new();external.insert(format!("{}/**",daemon_home.path().display()),json!("allow"));
        let inline=json!({"enabled_providers":["mock"],"model":"mock/mock-coder","small_model":"mock/mock-coder",
            "provider":{"mock":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":format!("http://127.0.0.1:{port}/v1"),"apiKey":"fixture"},"models":{"mock-coder":{"name":"Private CLI helper fixture","limit":{"context":32000,"output":1024}}}}},
            "permission":{"*":"deny","skill":"allow","bash":permission,"external_directory":external},"skills":{"paths":[],"urls":[]}}).to_string();
        let rust_bin=std::env::var("HOME").map(std::path::PathBuf::from).unwrap().join(".rustup/toolchains/stable-aarch64-apple-darwin/bin");
        assert!(rust_bin.join("cargo").is_file() && rust_bin.join("rustc").is_file());
        let mut d=Daemon::new(daemon_home, vec![
            ("PATH".into(),format!("{}:{}",rust_bin.display(),std::env::var("PATH").unwrap())),("CARGO_HOME".into(),home.join("cargo").display().to_string()),
            ("HOME".into(),home.display().to_string()),("OVERSEER_TEST_SYSTEM_HOME".into(),home.display().to_string()),
            ("XDG_CONFIG_HOME".into(),home.join("config").display().to_string()),("XDG_DATA_HOME".into(),home.join("data").display().to_string()),("XDG_CACHE_HOME".into(),home.join("cache").display().to_string()),("XDG_STATE_HOME".into(),home.join("state").display().to_string()),
            ("OVERSEER_TEST_AUTO_DISABLED".into(),"1".into()),("OVERSEER_CONTINUITY_PROBES".into(),"off".into()),("OVERSEER_PUBLIC_STATUS".into(),"off".into()),
            ("OVERSEER_CODEX_PATH".into(),"/nonexistent/codex".into()),("OVERSEER_CLAUDE_PATH".into(),"/nonexistent/claude".into()),("OVERSEER_OPENCODE_PATH".into(),binary.display().to_string()),
            ("OPENCODE_CONFIG_CONTENT".into(),inline.clone()),("OPENCODE_DISABLE_AUTOUPDATE".into(),"1".into()),("OPENCODE_DISABLE_MODELS_FETCH".into(),"1".into()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH".into(),"OPENCODE_CONFIG_CONTENT,OPENCODE_DISABLE_AUTOUPDATE,OPENCODE_DISABLE_MODELS_FETCH".into()),("OVERSEER_NOTIFY_PROGRAM".into(),"/usr/bin/true".into())]);
        d.spawn();
        let profile=d.call("profile.create",json!({"name":"Private native CLI fixture","harness":"opencode"}));
        let repository=repo(&scratch.path().join("repo"));
        fs::create_dir_all(repository.join("src")).unwrap();
        fs::write(repository.join("src/router.js"),"export function routeTask(task) { return task.agent; }\n").unwrap();
        fs::write(repository.join("Cargo.toml"),"[package]\nname=\"private-composition\"\nversion=\"0.1.0\"\nedition=\"2021\"\n").unwrap();
        let once=d.home.path().join("cargo-once");
        let mut code=format!("pub fn route_task() -> bool {{ true }}\n#[cfg(test)] mod suite {{\n#[test] fn once() {{ use std::io::Write; let mut f=std::fs::OpenOptions::new().create(true).append(true).open({:?}).unwrap(); f.write_all(b\"once\").unwrap(); }}\n",once.to_str().unwrap());
        for index in 0..120 {code.push_str(&format!("#[test] fn case_{index:03}() {{ assert!(super::route_task()); }}\n"));}code.push_str("}\n");fs::write(repository.join("src/lib.rs"),code).unwrap();
        assert!(Command::new("git").args(["add","Cargo.toml","src/lib.rs","src/router.js"]).current_dir(&repository).status().unwrap().success());
        assert!(Command::new("git").args(["-c","user.name=Fixture","-c","user.email=fixture@localhost","commit","-m","Private routing fixture"]).current_dir(&repository).stdout(Stdio::null()).status().unwrap().success());
        let initial_repo=fingerprint(&repository);
        let preview=d.call("mods.preview",json!({"source":"bundled:tstack","operation":"install"}));
        let version=d.call("mods.install",json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}))["version"].clone();
        bind(&d,&version,None,true);
        let mut pins=vec![version["fingerprint"].clone()];
        for source in ["bundled:trail-code","bundled:less-tool-noise"] {
            let p=d.call("mods.preview",json!({"source":source,"operation":"install"}));
            // The optional official pinned runtime installer can outlast ordinary RPCs.
            use std::io::{BufRead,BufReader,Write};use std::os::unix::net::UnixStream;
            let mut socket=UnixStream::connect(d.socket()).unwrap();socket.set_read_timeout(Some(Duration::from_secs(240))).unwrap();
            writeln!(socket,"{}",json!({"id":1,"method":"mods.install","params":{"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}})).unwrap();
            let mut reply=String::new();BufReader::new(socket).read_line(&mut reply).unwrap();let reply:Value=serde_json::from_str(&reply).unwrap();assert!(reply.get("error").is_none(),"pinned install failed: {reply}");
            let v=reply["result"]["version"].clone();pins.push(v["fingerprint"].clone());bind(&d,&v,None,true);
        }

        let made=d.call("task.create",json!({"repo":repository,"harness":"opencode","profile_id":profile["id"],"model":"mock/mock-coder","prompt":"routeTask","workspace_mode":"worktree","extra_args":["--title",format!("Private CLI helper {permission}")]}));
        let run=run_id(&made);let final_state=d.wait_done(&run,90);
        assert_eq!(final_state["status"],"completed","unexpected native CLI final state: {final_state}; {:?}",d.events(&run));
        assert!(!errors.exists(),"provider fixture failed: {}",fs::read_to_string(&errors).unwrap_or_default());
        let rows=fs::read_to_string(&capture).unwrap().lines().map(|line|serde_json::from_str::<Value>(line).unwrap()).collect::<Vec<_>>();
        assert_eq!(rows.len(),4,"the composition must use exactly four local provider requests");
        let initial=rows[0]["body"].to_string();
        for name in ["babysit-pr","council","file-pr","full-send","full-stop","leaving-pr-comments","modernize","sol-loop","takeover"] { assert!(initial.contains(name),"missing native catalog entry {name}"); }
        let on_demand=rows[1]["body"]["messages"].as_array().unwrap().iter().filter(|message|message["role"]=="tool").map(|message|message.to_string()).collect::<Vec<_>>().join("\n");
        let body=skill_body.splitn(3,"---").nth(2).unwrap().trim();let escaped=serde_json::to_string(body).unwrap();
        assert!(on_demand.contains(&escaped[1..escaped.len()-1]),"native skill body changed or absent");
        let helper=std::path::PathBuf::from(rows[1]["helper"].as_str().expect("provider must derive helper from actual native skill output"));
        assert!(helper.starts_with(d.home.path().join("runs").join(&run)));
        assert_eq!(format!("{:x}",Sha256::digest(fs::read(&helper).unwrap())),helper_pin);
        assert!(witness.exists(),"native permission failed to control helper execution");
        assert_eq!(fs::read_to_string(&witness).unwrap(),"qualified-once");assert!(rows[2]["body"].to_string().to_lowercase().contains("usage: pr-wait"));
        let applied=d.call("mods.why",json!({"run_id":run}));
        println!("NATIVE_COMPOSITION_CONTEXT {}",applied["last_turn"]["context_delivery"]);
        assert_eq!(applied["last_turn"]["delivery"],"native_skills_and_context_and_native_result_transform");
        assert_eq!(applied["last_turn"]["context_delivery"]["status"],"applied","{applied}");
        assert_eq!(applied["last_turn"]["context_delivery"]["freshness"],"fresh_exact_snapshot");
        for pin in &pins {assert!(applied["last_turn"]["planned_fingerprints"].as_array().unwrap().contains(pin));}
        assert!(initial.contains("[Optional Overseer Mod: Trail Code context]") && initial.contains("src/router.js"),"real Trail context absent from actual native provider input");
        let final_input=rows[3]["body"]["messages"].as_array().unwrap().iter().filter(|message|message["role"]=="tool").map(|message|message.to_string()).collect::<Vec<_>>().join("\n");
        assert!(final_input.contains("121 passed"),"RTK lost successful test fact: {final_input}");
        assert!(!final_input.contains("test suite::case_000"),"uncompressed duplicate tool body reached provider");
        assert_eq!(fs::read_to_string(&once).unwrap(),"once","test command executed more than once");
        assert!(applied["result_measurement"]["transformed_results"].as_u64().unwrap_or(0)>0,"RTK did not execute: {applied}");
        assert_eq!(applied["last_turn"]["outcome"],"transport_accepted");

        assert_eq!(fingerprint(&repository),initial_repo,"native Mod route changed the initial repository");
        observations.push(json!({"permission":permission,"helper_executed_once":true,"provider_requests":rows.len(),"catalog_names":9,"exact_skill_body":true,"helper_sha256":helper_pin,"native_version":final_state["harness_version"],"normal_daemon_adapter":true,"owner_auth_used":false,"three_mod_pins":pins,"trail_context":applied["last_turn"]["context_delivery"],"result_measurement":applied["result_measurement"],"cargo_executed_once":true}));
    }
    println!("NATIVE_THREE_MOD_COMPOSITION {}",serde_json::to_string(&observations).unwrap());
}
