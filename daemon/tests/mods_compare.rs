mod common;
use common::*;
use serde_json::{json, Value};

fn install(d: &Daemon, name: &str) -> Value {
    let preview = d.call(
        "mods.preview",
        json!({"source":format!("bundled:{name}"),"operation":"install"}),
    );
    d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}),
    )["version"]
        .clone()
}
fn pin_fixture(d: &Daemon, name: &str) -> Value {
    let preview = d.call(
        "mods.preview",
        json!({"source":format!("bundled:{name}"),"operation":"install"}),
    );
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let content: String = db
        .query_row(
            "SELECT content FROM mod_previews WHERE id=?1",
            [preview["id"].as_str().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    db.execute("INSERT INTO mod_versions(fingerprint,mod_id,content,install_generation) VALUES(?1,?2,?3,?4)",
        rusqlite::params![preview["fingerprint"].as_str().unwrap(),name,content,format!("fixture-{name}")]).unwrap();
    preview["version"].clone()
}
fn restart(d: &mut Daemon) {
    d.shutdown();
    d.spawn();
}

#[test]
fn frozen_four_arm_plan_survives_restart_and_cancel_without_network() {
    let mut d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_DENY_EGRESS", "1"),
    ]);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    // Catalog-only fixture: this test exercises the controller and never runs
    // either pinned program. Runtime qualification remains in their own suites.
    let trail = pin_fixture(&d, "trail-code");
    let rtk = pin_fixture(&d, "less-tool-noise");
    let style = pin_fixture(&d, "clear-prose");
    let created = d.call(
        "mods.compare.create",
        json!({"repo":repo,"commit":"HEAD","harness":"generic",
        "prompt":"Run the frozen fixture.","trail_fingerprint":trail["fingerprint"],
        "rtk_fingerprint":rtk["fingerprint"],"style_fingerprint":style["fingerprint"],
        "context_limit":64000,
        "program":"/usr/bin/true","args":[]}),
    );
    assert_eq!(created["state"], "planned");
    assert_eq!(created["route"]["prompt"], "Frozen locally");
    assert!(created.to_string().find("Run the frozen fixture").is_none());
    let arms = created["arms"].as_array().unwrap();
    assert_eq!(
        arms.iter()
            .map(|arm| arm["label"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["baseline", "trail", "rtk", "trail_rtk"]
    );
    assert_eq!(
        arms[0]["fingerprints"],
        json!([style["fingerprint"].clone()])
    );
    assert_ne!(created["config_fingerprint"], Value::Null);
    let id = created["id"].as_str().unwrap().to_string();
    let fingerprint = created["config_fingerprint"].clone();
    restart(&mut d);
    let read = d.call("mods.compare.get", json!({"experiment_id":id}));
    assert_eq!(read["config_fingerprint"], fingerprint);
    assert_eq!(
        d.call("mods.compare.list", json!({}))["experiments"][0]["id"],
        read["id"]
    );
    let started = d.call("mods.compare.advance", json!({"experiment_id":read["id"]}));
    assert_eq!(started["arms"][0]["state"], "running", "{started}");
    let run = started["arms"][0]["run_id"].as_str().unwrap();
    assert_eq!(d.wait_done(run, 10)["status"], "completed");
    let applied = d.call("mods.why", json!({"run_id":run}));
    assert_eq!(
        applied["last_turn"]["plan"]["versions"]
            .as_array()
            .unwrap()
            .len(),
        1,
        "baseline holds the optional style constant and excludes Trail/RTK"
    );
    assert_eq!(
        applied["last_turn"]["plan"]["versions"][0]["fingerprint"],
        style["fingerprint"]
    );
    let cancelled = d.call("mods.compare.cancel", json!({"experiment_id":read["id"]}));
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(
        cancelled["arms"][0]["state"], "cancelled",
        "a settled-but-not-yet-collected arm stays visibly cancelled instead of being replaced"
    );
    assert!(cancelled["arms"]
        .as_array()
        .unwrap()
        .iter()
        .skip(1)
        .all(|arm| arm["state"] == "cancelled"));
    assert_eq!(
        d.call("mods.compare.cancel", json!({"experiment_id":read["id"]})),
        cancelled,
        "cancel is idempotent and never launches replacement work"
    );
}

#[test]
fn plan_refuses_wrong_or_uninstalled_mod_roles() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let style = install(&d, "clear-prose");
    let request = json!({"repo":repo,"harness":"generic","prompt":"x",
        "trail_fingerprint":style["fingerprint"],"rtk_fingerprint":style["fingerprint"]});
    assert!(d
        .try_call("mods.compare.create", request)
        .unwrap_err()
        .contains("Trail fingerprint"));
    assert!(d
        .try_call(
            "mods.compare.create",
            json!({"repo":repo,"harness":"generic","prompt":"x",
        "trail_fingerprint":"missing","rtk_fingerprint":"missing"})
        )
        .unwrap_err()
        .contains("installed"));
}

#[test]
fn native_skill_pin_survives_restart_scope_changes_and_removal_without_substitution() {
    use std::fs;
    use sha2::{Digest, Sha256};
    let t = tmp();
    let capture = t.path().join("skills.jsonl");
    let native = t.path().join("native.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/opencode-skills-fixture.mjs");
    let mut d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_NATIVE_LOG", native.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MOD_SKILL_CAPTURE,MOD_NATIVE_LOG"),
    ]);
    let repo = repo(&t.path().join("repo"));
    // Trail/RTK are catalog-only here. Only the native-skills baseline executes.
    // Their runtime behavior is qualified separately, never inferred from this test.
    let trail = pin_fixture(&d, "trail-code");
    let rtk = pin_fixture(&d, "less-tool-noise");
    let skills = install(&d, "tstack");
    let style = install(&d, "clear-prose");
    let request = json!({"repo":repo,"harness":"opencode","profile_id":"system-opencode",
        "model":"fixture/model","context_limit":64000,"prompt":"Private constant skill baseline",
        "trail_fingerprint":trail["fingerprint"],"rtk_fingerprint":rtk["fingerprint"],
        "skill_fingerprint":skills["fingerprint"]});
    for (key,value) in [("effort","low"),("permission_mode","workspace-write")] {
        let mut unsupported=request.clone(); unsupported[key]=json!(value);
        assert!(d.try_call("mods.compare.create",unsupported).is_err(), "unsupported OpenCode {key} must fail before saving");
    }
    for bad in [json!("missing"), json!(true), json!(["bad"]), json!(style["fingerprint"].clone())] {
        let mut bad_request = request.clone(); bad_request["skill_fingerprint"] = bad;
        assert!(d.try_call("mods.compare.create", bad_request).is_err());
    }
    let source = t.path().join("unreviewed"); fs::create_dir_all(source.join("skills/inspect")).unwrap();
    let skill = "---\nname: inspect\ndescription: Private unreviewed fixture\n---\nDo nothing.\n";
    fs::write(source.join("skills/inspect/SKILL.md"), skill).unwrap();
    fs::write(source.join("mod.toml"), format!("schema_version=1\nid='unreviewed-skills'\nname='Unreviewed'\nversion='1'\nsummary='No qualified native adapter'\nsource='fixture'\n[skills.files]\n'skills/inspect/SKILL.md'='{:x}'\n[[skills.entries]]\nname='inspect'\nentrypoint='skills/inspect/SKILL.md'\n", Sha256::digest(skill.as_bytes()))).unwrap();
    let p = d.call("mods.preview", json!({"source":source,"operation":"install"}));
    let unreviewed = d.call("mods.install", json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}))["version"].clone();
    // Mods v2 (MODHOOK-AC-09): any installed skills bundle goes through the generic skills recipe,
    // so a bundle other than tstack is now qualified for its route like tstack is.
    assert!(d.call("mods.list", json!({}))["support"]["reviewed_skill_fingerprints"].as_array().unwrap().contains(&unreviewed["fingerprint"]));
    let mut generic=request.clone(); generic["harness"]=json!("generic"); generic["program"]=json!("/usr/bin/true"); generic["profile_id"]=Value::Null;
    assert!(d.try_call("mods.compare.create",generic).unwrap_err().contains("not qualified"));
    assert_eq!(d.call("mods.compare.list",json!({}))["experiments"], json!([]));
    let created=d.call("mods.compare.create",request);
    let id=created["id"].as_str().unwrap();
    let config=created["config_fingerprint"].clone();
    assert_eq!(created["selected"]["skills"],skills["fingerprint"]);
    for arm in created["arms"].as_array().unwrap() {
        assert_eq!(arm["fingerprints"].as_array().unwrap().iter().filter(|pin| **pin==skills["fingerprint"]).count(),1);
    }
    let revision=d.call("mods.list",json!({}))["revision"].clone();
    d.call("mods.bind",json!({"expected_revision":revision,"binding":{"mod_id":"tstack","version":skills["version"],"fingerprint":skills["fingerprint"],"scope":{"kind":"all_agents"},"enabled":false}}));
    restart(&mut d);
    let restored=d.call("mods.compare.get",json!({"experiment_id":id}));
    assert_eq!(restored["config_fingerprint"],config); assert_eq!(restored["arms"],created["arms"]);
    let started=d.call("mods.compare.advance",json!({"experiment_id":id}));
    let run=started["arms"][0]["run_id"].as_str().unwrap();
    assert_eq!(d.wait_done(run,10)["status"],"completed");
    let before=d.call("mods.why",json!({"run_id":run}))["last_turn"].clone();
    assert_eq!(before["delivery"],"native_skills");
    assert!(d.try_call("run.follow_up",json!({"run_id":run,"prompt":"A different unfrozen follow-up"})).is_err(), "completed baseline cannot admit a second turn before collection");
    assert_eq!(d.call("run.turns",json!({"run_id":run})).as_array().unwrap().len(),1);

    assert_eq!(before["plan"]["versions"].as_array().unwrap().len(),1);
    assert_eq!(before["plan"]["versions"][0]["fingerprint"],skills["fingerprint"]);
    let captured:Value=serde_json::from_str(fs::read_to_string(&capture).unwrap().lines().next().unwrap()).unwrap();
    let root=std::path::Path::new(captured["config"]["skills"]["paths"][0].as_str().unwrap());
    assert_eq!(fs::read_dir(root).unwrap().count(),9);
    let revision=d.call("mods.list",json!({}))["revision"].clone();
    d.call("mods.remove",json!({"mod_id":"tstack","fingerprint":skills["fingerprint"],"expected_revision":revision,"confirm":true}));
    let next=d.call("mods.compare.advance",json!({"experiment_id":id}));
    let refused=next["arms"][1]["run_id"].as_str().unwrap();
    assert_eq!(d.wait_done(refused,10)["status"],"failed");
    let saved=d.call("mods.compare.advance",json!({"experiment_id":id}));
    assert_eq!(saved["state"],"incomplete");
    assert!(saved["arms"][2]["run_id"].is_null(), "failed composition must stop before another arm");
    assert_eq!(saved["config_fingerprint"],config); assert_eq!(saved["selected"]["skills"],skills["fingerprint"]);
    assert_eq!(saved["arms"][0]["metrics"]["mod_overhead_bytes"],Value::Null);
    assert_eq!(saved["arms"][0]["metrics"]["input_tokens"],1);
    assert_eq!(saved["arms"][1]["state"],"incomplete");
    assert_eq!(d.call("mods.why",json!({"run_id":run}))["last_turn"],before);
    assert_eq!(fs::read_to_string(capture).unwrap().lines().count(),1,"no replacement native turn after removal");
}

#[test]
fn different_completed_runs_cannot_share_one_settlement_identity() {
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let t=tmp(); let repo=repo(&t.path().join("repo"));
    let trail=pin_fixture(&d,"trail-code"); let rtk=pin_fixture(&d,"less-tool-noise");
    let made=d.call("mods.compare.create",json!({"repo":repo,"harness":"generic","program":"/usr/bin/true","prompt":"Private recovery fixture","trail_fingerprint":trail["fingerprint"],"rtk_fingerprint":rtk["fingerprint"]}));
    let one=run_id(&d.generic(&repo,"worktree","/usr/bin/true",&[]));
    let two=run_id(&d.generic(&repo,"worktree","/usr/bin/true",&[]));
    assert_eq!(d.wait_done(&one,10)["status"],"completed"); assert_eq!(d.wait_done(&two,10)["status"],"completed");
    // A retained recovery fixture: both are real completed runs. Mark unrelated
    // pending arms cancelled so advance only collects the two retained outcomes.
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let mut record:Value=serde_json::from_str(&db.query_row("SELECT content FROM mod_experiments WHERE id=?1",[made["id"].as_str().unwrap()],|row|row.get::<_,String>(0)).unwrap()).unwrap();
    record["state"]=json!("running");
    for (i,run) in [&one,&two].iter().enumerate() { record["arms"][i]["state"]=json!("running"); record["arms"][i]["run_id"]=json!(run); }
    record["arms"][2]["state"]=json!("cancelled");record["arms"][3]["state"]=json!("cancelled");
    db.execute("UPDATE mod_experiments SET content=?1 WHERE id=?2",rusqlite::params![record.to_string(),made["id"].as_str().unwrap()]).unwrap();drop(db);
    let first=d.call("mods.compare.advance",json!({"experiment_id":made["id"]}));
    assert_eq!(first["arms"][0]["state"],"completed");
    let second=d.call("mods.compare.advance",json!({"experiment_id":made["id"]}));
    assert_eq!(second["arms"][1]["state"],"completed","same generation/status must still collect the second run");
    let third=d.call("mods.compare.advance",json!({"experiment_id":made["id"]}));
    assert_eq!(third,second,"collecting settled arms is idempotent");
}

#[test]
fn concurrent_advance_and_cancel_keep_one_run_and_a_terminal_cancellation() {
    let d=Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED","1")]);
    let t=tmp();let repo=repo(&t.path().join("repo"));
    let trail=pin_fixture(&d,"trail-code");let rtk=pin_fixture(&d,"less-tool-noise");
    let made=d.call("mods.compare.create",json!({"repo":repo,"harness":"generic","program":"/bin/sleep","args":["5"],"prompt":"Private controller race","trail_fingerprint":trail["fingerprint"],"rtk_fingerprint":rtk["fingerprint"]}));
    let gate=std::sync::Barrier::new(4);
    let results=std::thread::scope(|scope| {
        let handles=(0..3).map(|_|scope.spawn(|| {gate.wait(); d.try_call("mods.compare.advance",json!({"experiment_id":made["id"]}))})).collect::<Vec<_>>();
        gate.wait(); handles.into_iter().map(|h|h.join().unwrap()).collect::<Vec<_>>()
    });
    assert!(results.iter().all(Result::is_ok), "concurrent refreshes must not collide: {results:?}");
    let cancelled=d.call("mods.compare.cancel",json!({"experiment_id":made["id"]}));
    assert_eq!(cancelled["state"],"cancelled");
    assert_eq!(d.call("mods.compare.advance",json!({"experiment_id":made["id"]})),cancelled);
    let db=rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let count:i64=db.query_row("SELECT count(*) FROM runs WHERE json_extract(launch,'$.generic.mod_experiment.experiment_id')=?1 OR json_extract(launch,'$.mod_experiment.experiment_id')=?1",[made["id"].as_str().unwrap()],|row|row.get(0)).unwrap();
    assert_eq!(count,1,"only one baseline may be admitted under concurrent refresh");
}
