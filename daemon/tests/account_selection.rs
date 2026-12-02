//! AC-289 root authority fixtures. Provider programs and account identities are synthetic.

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;

fn rpc(socket: &Path, method: &str, params: Value) -> Value {
    let mut connection = UnixStream::connect(socket).unwrap();
    connection
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    connection
        .write_all(format!("{}\n", json!({"id":1,"method":method,"params":params})).as_bytes())
        .unwrap();
    let mut line = String::new();
    BufReader::new(connection).read_line(&mut line).unwrap();
    let reply: Value = serde_json::from_str(&line).unwrap();
    assert!(
        reply.get("error").is_none(),
        "concurrent RPC failed: {reply}"
    );
    reply["result"].clone()
}

struct Lab {
    d: Daemon,
    repo: PathBuf,
    personal: String,
    work: String,
    trace: PathBuf,
    meters: PathBuf,
    _world: world::World,
    _files: tempfile::TempDir,
}

impl Lab {
    fn new() -> Self {
        Self::new_with_work("codex")
    }

    fn new_with_work(work_harness: &str) -> Self {
        let files = tmp();
        let repo = repo(&files.path().join("repo"));
        let ids = files.path().join("identities");
        let meters = files.path().join("meters");
        let system = files.path().join("system");
        let trace = files.path().join("turn-receipts");
        for path in [&ids, &meters, &system.join(".claude")] {
            std::fs::create_dir_all(path).unwrap();
        }
        std::fs::write(system.join(".claude/signed-out"), "synthetic").unwrap();
        let world = world::World::new();
        let codex = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");
        let claude = repo_root().join("fixtures/fake-harness/claude-fixture.js");
        let d = world.start(&world::no_ollama(), &[
            ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
            ("OVERSEER_CLAUDE_PATH", claude.to_str().unwrap()),
            ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_MODE,CLAUDE_FIXTURE_MODE,FIXTURE_ACCOUNT_IDS_DIR,FIXTURE_QUOTA_MODES_DIR,FIXTURE_TRACE_FILE"),
            ("FIXTURE_MODE", "managed-models"),
            ("CLAUDE_FIXTURE_MODE", "prose"),
            ("FIXTURE_ACCOUNT_IDS_DIR", ids.to_str().unwrap()),
            ("FIXTURE_QUOTA_MODES_DIR", meters.to_str().unwrap()),
            ("FIXTURE_TRACE_FILE", trace.to_str().unwrap()),
            ("OVERSEER_TEST_CONTINUITY_TICK_MS", "600000"),
        ]);
        let profile = |name: &str, harness: &str| -> String {
            let value = d.call("profile.create", json!({"name":name,"harness":harness}));
            let id = value["id"].as_str().unwrap().to_string();
            if harness == "codex" {
                std::fs::write(ids.join(&id), format!("synthetic-{name}-identity")).unwrap();
                std::fs::write(meters.join(&id), "35").unwrap();
                std::fs::write(
                    PathBuf::from(value["home"].as_str().unwrap()).join("codex/auth.json"),
                    "{}",
                ).unwrap();
            }
            id
        };
        let personal = profile("Personal", "codex");
        let work = profile("Work", work_harness);
        Self {
            d,
            repo,
            personal,
            work,
            trace,
            meters,
            _world: world,
            _files: files,
        }
    }

    fn request(&self, unit: &str, profiles: Value, title: &str) -> Value {
        json!({"work_unit_id":unit,"repo":self.repo,"workspace_mode":"worktree",
            "prompt":"seed context","title":title,"allowed_profiles":profiles,
            "min_tier":"general","required_tools":[]})
    }

    fn receipts(&self) -> String {
        std::fs::read_to_string(&self.trace).unwrap_or_default()
    }

    fn root(&self, unit: &str) -> Value {
        let root = self.d.call("auto.start",
            self.request(unit, json!([self.personal]), "personal-only root"));
        assert_eq!(root["run"]["profile_id"], self.personal, "root setup: {root}");
        assert_eq!(self.d.wait_done(root["run"]["id"].as_str().unwrap(), 20)["status"], "completed");
        root
    }

    fn manual_root(&self) -> Value {
        let root = self.d.call("task.create", json!({"repo":self.repo,
            "workspace_mode":"worktree","harness":"codex-app","profile_id":self.personal,
            "model":"gpt-6-sol","effort":"medium","prompt":"seed context",
            "title":"ordinary manual coordinator"}));
        assert_eq!(self.d.wait_done(root["run"]["id"].as_str().unwrap(), 20)["status"], "completed");
        root
    }

    fn excluded_bookings(&self) -> i64 {
        let db = rusqlite::Connection::open(self.d.home.path().join("overseer.sqlite")).unwrap();
        db.busy_timeout(Duration::from_secs(5)).unwrap();
        db.query_row("SELECT COUNT(*) FROM shared_booking_intents WHERE profile_id=?1",
            [&self.work], |row| row.get(0)).unwrap()
    }

    fn try_work_child(&self, parent: &str, unit: &str) -> Result<Value, String> {
        let result = self.d.try_call("auto.dispatch", json!({"work_unit_id":unit,
            "parent_run_id":parent,"min_tier":"general","required_tools":[],
            "allowed_profiles":[self.work],"pinned_route":format!("{}/gpt-6-sol/medium",self.work),
            "prompt":"browser check","title":"excluded work child"}));
        if let Ok(value) = &result {
            if let Some(id) = value["run"]["id"].as_str() { self.d.wait_done(id, 20); }
        }
        result
    }

    fn dispatch_pool(&self, parent: &str, unit: &str, allowed: Value, pin: &str) -> Value {
        let value = self.d.call("auto.dispatch", json!({"parent_run_id":parent,
            "work_unit_id":unit,"allowed_profiles":allowed,"pinned_route":pin,
            "min_tier":"general","required_tools":[],"prompt":"browser check",
            "title":"reviewed manual Auto dispatch"}));
        if let Some(id) = value["run"]["id"].as_str() {
            assert_eq!(self.d.wait_done(id, 20)["status"], "completed");
        }
        value
    }
}

#[test]
fn nonempty_root_wait_resumes_after_the_same_account_recovers() {
    let lab = Lab::new();
    std::fs::write(lab.meters.join(&lab.personal), "exhausted").unwrap();
    lab.d.call("auto.quota.refresh", json!({"profile_id":lab.personal}));
    let mut request = lab.request("recovering-root", json!([lab.personal]), "recovering root");
    request["pinned_route"] = json!(format!("{}/gpt-6-sol/medium", lab.personal));

    let waiting = lab.d.call("auto.start", request.clone());
    assert_eq!(waiting["selection_state"], "waiting", "{waiting}");
    assert_eq!(waiting["allowed_profiles"], json!([lab.personal]));

    std::fs::write(lab.meters.join(&lab.personal), "35").unwrap();
    lab.d.call("auto.quota.refresh", json!({"profile_id":lab.personal}));
    let resumed = lab.d.call("auto.start", request.clone());
    assert_eq!(resumed["state"], "launch_pending", "{resumed}");
    assert_eq!(resumed["run"]["profile_id"], lab.personal);
    assert_eq!(lab.d.wait_done(run_id(&resumed).as_str(), 20)["status"], "completed");

    let replay = lab.d.call("auto.start", request);
    assert_eq!(replay["run"]["id"], resumed["run"]["id"], "{replay}");
}

#[test]
fn empty_root_waiting_intent_survives_restart_and_refuses_new_accounts() {
    let mut lab = Lab::new();
    let request = lab.request("empty-restart", json!([]), "durable waiting");
    let first = lab.d.call("auto.start", request.clone());
    assert_eq!(first["selection_state"], "waiting", "{first}");
    assert_eq!(first["allowed_profiles"], json!([]));
    lab.d.kill9();
    lab.d.spawn();
    let replay = lab.d.call("auto.start", request.clone());
    assert_eq!(replay["selection_state"], "waiting", "{replay}");
    assert_eq!(replay["allowed_profiles"], json!([]));
    assert_eq!(replay["replayed"], true);
    let mut broader = request;
    broader["allowed_profiles"] = json!([lab.work]);
    assert!(lab.d.try_call("auto.start", broader).is_err());
    assert!(lab
        .receipts()
        .lines()
        .all(|line| !line.starts_with("turn_profile:")));
    assert!(lab.d.runs().is_empty());
}

#[test]
fn independent_roots_keep_distinct_immutable_account_sets() {
    let lab = Lab::new();
    let socket = lab.d.socket();
    let personal = lab.request("root-personal", json!([lab.personal]), "personal root");
    let work = lab.request("root-work", json!([lab.work]), "work root");
    let (first, second) = std::thread::scope(|scope| {
        let first = scope.spawn(|| rpc(&socket, "auto.start", personal));
        let second = scope.spawn(|| rpc(&socket, "auto.start", work));
        (first.join().unwrap(), second.join().unwrap())
    });
    for started in [&first, &second] {
        let id = started["run"]["id"].as_str().expect("fixture root run");
        assert_eq!(lab.d.wait_done(id, 20)["status"], "completed");
    }
    let db = rusqlite::Connection::open(lab.d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    let mut rows = db
        .prepare("SELECT task_id,profiles FROM auto_account_selections ORDER BY task_id")
        .unwrap();
    let rows: Vec<(String, String)> = rows
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(
        rows.len(),
        2,
        "each root owns an independent frozen selection: {rows:?}"
    );
    assert_ne!(
        rows[0].1, rows[1].1,
        "one root must not overwrite the other"
    );
    let mut frozen_ids = std::collections::BTreeSet::new();
    for (_, profiles) in rows {
        let saved: Value = serde_json::from_str(&profiles).unwrap();
        assert_eq!(saved.as_array().unwrap().len(), 1);
        let profile = &saved[0];
        frozen_ids.insert(profile["id"].as_str().unwrap().to_string());
        assert_eq!(profile["harness"], "codex");
        assert_eq!(profile["generation"], 1);
        assert!(profile["fingerprint"]
            .as_str()
            .is_some_and(|value| !value.is_empty()));
        assert!(profile["home"]
            .as_str()
            .is_some_and(|value| !value.is_empty()));
    }
    assert_eq!(
        frozen_ids,
        std::collections::BTreeSet::from([lab.personal.clone(), lab.work.clone()])
    );
    assert!(db
        .execute("UPDATE auto_account_selections SET profiles='[]'", [])
        .is_err());
    assert!(db
        .execute("DELETE FROM auto_account_selections", [])
        .is_err());
}

#[test]
fn missing_account_list_is_invalid_instead_of_inheriting_defaults() {
    let lab = Lab::new();
    let mut request = lab.request("missing-selection", json!([]), "missing selection");
    request.as_object_mut().unwrap().remove("allowed_profiles");
    assert!(lab.d.try_call("auto.start", request).is_err());
    assert!(lab.d.runs().is_empty());
}

#[test]
fn an_auto_child_cannot_broaden_its_roots_personal_only_selection() {
    let lab = Lab::new();
    let root = lab.root("personal-root-child");
    let result = lab.try_work_child(&run_id(&root), "excluded-work-child");
    assert!(result.is_err(), "excluded Work account launched: {result:?}");
    assert_eq!(lab.excluded_bookings(), 0);
    assert!(!lab.receipts().contains(&format!("turn_profile:{}", lab.work)));
}

#[test]
fn completed_continuation_retains_the_original_account_exclusion() {
    let lab = Lab::new();
    let root = lab.root("personal-root-continuation");
    let result = lab.d.try_call("run.handoff", json!({"source_run_id":run_id(&root),
        "harness":"codex-app","profile_id":lab.work,"model":"gpt-6-sol","effort":"medium",
        "handoff":{"corrections":[],"completed":["seed"],"remaining":["continue"],
            "tests":[],"limitations":[],"unresolved_actions":[]}}));
    assert!(result.is_err(), "excluded continuation account launched: {result:?}");
    assert_eq!(lab.excluded_bookings(), 0);
}

#[test]
fn continuity_cannot_launch_an_excluded_provider_account() {
    let lab = Lab::new_with_work("claude");
    let root = lab.root("personal-root-continuity");
    assert_eq!(lab.d.call("profile.status", json!({"id":lab.work}))["logged_in"], true);
    let result = lab.d.try_call("run.handoff",
        json!({"run_id":run_id(&root),"to":"anthropic"}));
    if let Ok(value) = &result {
        if let Some(id) = value["successor"]["id"].as_str() { lab.d.wait_done(id, 20); }
    }
    assert!(!lab.d.runs().iter().any(|run|
        run["task_id"] == root["run"]["task_id"] && run["profile_id"] == lab.work),
        "Continuity admitted excluded Work: {result:?}");
    assert_eq!(lab.excluded_bookings(), 0);
    assert!(result.is_err(), "{result:?}");
}

#[test]
fn first_manual_auto_dispatch_freezes_its_pool_and_plain_owner_follow_up_remains_manual() {
    let lab = Lab::new();
    let parent = lab.manual_root();
    let id = run_id(&parent);
    lab.dispatch_pool(&id, "first-manual-auto", json!([lab.work]),
        &format!("{}/gpt-6-sol/medium", lab.work));
    let excluded = lab.d.try_call("auto.dispatch", json!({"parent_run_id":id,
        "work_unit_id":"broaden-to-parent","allowed_profiles":[lab.personal],
        "min_tier":"general","required_tools":[],"prompt":"browser check","title":"excluded"}));
    assert!(excluded.is_err(), "manual coordinator broadened its frozen pool: {excluded:?}");
    lab.d.call("run.follow_up", json!({"run_id":id,"prompt":"another plain manual turn"}));
    assert_eq!(lab.d.wait_done(&id, 20)["status"], "completed");
    let receipts = lab.receipts();
    assert_eq!(receipts.lines().filter(|line|
        *line == format!("turn_profile:{}", lab.personal)).count(), 2,
        "the original coordinator's owner follow-up remains on its manually selected account: {receipts}");
}

#[test]
fn empty_child_selection_waits_durably_and_cannot_be_broadened_after_restart() {
    let mut lab = Lab::new();
    let parent = lab.manual_root();
    let id = run_id(&parent);
    let request = json!({"parent_run_id":id,"work_unit_id":"empty-child-wait",
        "allowed_profiles":[],"min_tier":"general","required_tools":[],
        "prompt":"wait for a reviewed account","title":"empty child"});
    let first = lab.d.call("auto.dispatch", request.clone());
    assert_eq!(first["selection_state"], "waiting", "{first}");
    assert_eq!(first["allowed_profiles"], json!([]));
    lab.d.kill9();
    lab.d.spawn();
    let replay = lab.d.call("auto.dispatch", request);
    assert_eq!(replay["selection_state"], "waiting", "{replay}");
    assert_eq!(replay["replayed"], true);
    assert!(lab.d.try_call("auto.dispatch", json!({"parent_run_id":id,
        "work_unit_id":"empty-child-wait","allowed_profiles":[lab.work],
        "min_tier":"general","required_tools":[],"prompt":"broaden",
        "title":"broaden"})).is_err());
    assert_eq!(lab.excluded_bookings(), 0);
}

#[test]
fn removed_account_and_same_name_replacement_do_not_inherit_frozen_authority() {
    let lab = Lab::new();
    let root = lab.root("removed-account-root");
    let id = run_id(&root);
    let before = lab.receipts().lines().filter(|line|
        *line == format!("turn_profile:{}", lab.personal)).count();
    lab.d.call("account.remove", json!({"id":lab.personal}));
    let replacement = lab.d.call("profile.create", json!({"name":"Personal","harness":"codex"}));
    let replacement_id = replacement["id"].as_str().unwrap();
    assert_ne!(replacement_id, lab.personal);
    assert!(lab.d.try_call("run.follow_up",
        json!({"run_id":id,"prompt":"must not use a removed account"})).is_err());
    assert!(lab.d.try_call("auto.dispatch", json!({"parent_run_id":id,
        "work_unit_id":"same-name-replacement","allowed_profiles":[replacement_id],
        "min_tier":"general","required_tools":[],"prompt":"must not broaden",
        "title":"replacement"})).is_err());
    assert_eq!(lab.receipts().lines().filter(|line|
        *line == format!("turn_profile:{}", lab.personal)).count(), before);
    assert_eq!(lab.excluded_bookings(), 0);
}
