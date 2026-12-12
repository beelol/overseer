// Compare skills (A/B) with the fake OpenCode host: no model, account or network.
mod common;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};

/// A local skills bundle with one skill, installed after its preview.
fn skill_bundle(d: &Daemon, dir: &Path, id: &str, name: &str, skill: &str) -> Value {
    let source = dir.join(id);
    fs::create_dir_all(source.join(format!("skills/{skill}"))).unwrap();
    let text =
        format!("---\nname: {skill}\ndescription: Test skill {skill}\n---\nAnswer in one line.\n");
    fs::write(source.join(format!("skills/{skill}/SKILL.md")), &text).unwrap();
    fs::write(source.join("mod.toml"), format!("schema_version=1\nid='{id}'\nname='{name}'\nversion='1'\nsummary='Test skills'\nsource='fixture'\n[skills.files]\n'skills/{skill}/SKILL.md'='{:x}'\n[[skills.entries]]\nname='{skill}'\nentrypoint='skills/{skill}/SKILL.md'\n", Sha256::digest(text.as_bytes()))).unwrap();
    let p = d.call(
        "mods.preview",
        json!({"source":source,"operation":"install"}),
    );
    d.call(
        "mods.install",
        json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}),
    )["version"]
        .clone()
}

fn wait_state(d: &Daemon, id: &str, states: &[&str], secs: u64) -> Value {
    let until = Instant::now() + Duration::from_secs(secs);
    loop {
        let group = d.call("mods.compare_skills.get", json!({"group_id":id}));
        if states.contains(&group["state"].as_str().unwrap_or_default()) {
            return group;
        }
        assert!(
            Instant::now() < until,
            "group did not reach {states:?}: {group}"
        );
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn fake_opencode(t: &Path) -> Daemon {
    let fixture = repo_root().join("fixtures/fake-harness/opencode-skills-fixture.mjs");
    let (capture, native) = (t.join("skills.jsonl"), t.join("native.jsonl"));
    Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_OPENCODE_PATH", fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_NATIVE_LOG", native.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "MOD_SKILL_CAPTURE,MOD_NATIVE_LOG",
        ),
    ])
}

#[test]
fn each_set_runs_every_skill_once_in_rotating_order_and_lands_in_its_own_folder() {
    let t = tmp();
    let d = fake_opencode(t.path());
    let repo = repo(&t.path().join("repo"));
    let terse = skill_bundle(&d, t.path(), "terse-skill", "Terse", "be-terse");
    let plain = skill_bundle(&d, t.path(), "plain-skill", "Plain", "be-plain");
    let made = d.call(
        "mods.compare_skills.create",
        json!({"name":"Terse vs Plain","repo":repo,
        "harness":"opencode","profile_id":"system-opencode","model":"fixture/model",
        "prompt":"Summarise the README in one line.",
        "variants":[terse["fingerprint"], plain["fingerprint"], null],"sets":2}),
    );
    assert_eq!(
        made["variants"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["name"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["Terse", "Plain", "No skill"]
    );
    assert!(
        made.to_string().find("Summarise the README").is_none(),
        "the prompt stays out of what windows read"
    );
    let id = made["id"].as_str().unwrap();
    let done = wait_state(&d, id, &["completed", "incomplete"], 60);
    assert_eq!(done["state"], "completed", "{done}");

    // The order alternates: A B C, then B C A.
    let order = |set: u64| {
        done["runs"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["set"] == set)
            .map(|r| r["variant"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(order(1), ["A", "B", "C"]);
    assert_eq!(order(2), ["B", "C", "A"]);
    assert!(done["runs"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["state"] == "completed"));

    // One run at a time, each with only its own skill: the host saw them in this exact order.
    let seen: Vec<Option<String>> = fs::read_to_string(t.path().join("skills.jsonl"))
        .unwrap()
        .lines()
        .map(|line| {
            let row: Value = serde_json::from_str(line).unwrap();
            row["config"]["skills"]["paths"][0].as_str().map(|root| {
                let names: Vec<String> = fs::read_dir(root)
                    .unwrap()
                    .map(|e| e.unwrap().file_name().into_string().unwrap())
                    .collect();
                names.join(",")
            })
        })
        .collect();
    let terse_seen = Some("be-terse".to_string());
    let plain_seen = Some("be-plain".to_string());
    assert_eq!(
        seen,
        [
            terse_seen.clone(),
            plain_seen.clone(),
            None,
            plain_seen,
            None,
            terse_seen
        ]
    );

    // evals/skills/<group>/<set>/: one file per run plus a summary, and the group's own file.
    let root = d.home.path().join("evals/skills/terse-vs-plain");
    assert_eq!(done["folder"], json!(root));
    assert!(root.join("group.json").is_file());
    for (set, files) in [
        (
            "set-01",
            ["1-A-terse.json", "2-B-plain.json", "3-C-no-skill.json"],
        ),
        (
            "set-02",
            ["1-B-plain.json", "2-C-no-skill.json", "3-A-terse.json"],
        ),
    ] {
        let mut listed: Vec<String> = fs::read_dir(root.join(set))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        listed.sort();
        let mut expected: Vec<String> = files
            .iter()
            .map(|f| f.to_string())
            .chain(["summary.json".to_string()])
            .collect();
        expected.sort();
        assert_eq!(listed, expected, "{set}");
        let summary: Value =
            serde_json::from_slice(&fs::read(root.join(set).join("summary.json")).unwrap())
                .unwrap();
        assert_eq!(summary["state"], "completed");
        assert_eq!(summary["order"].as_array().unwrap().len(), 3);
    }
    let run: Value =
        serde_json::from_slice(&fs::read(root.join("set-02/3-A-terse.json")).unwrap()).unwrap();
    assert_eq!(run["variant"]["name"], "Terse");
    assert_eq!(run["variant"]["skills"], json!(["be-terse"]));
    assert_eq!(run["prompt"], "Summarise the README in one line.");
    assert_eq!(run["outcome"], "completed");
    assert!(
        run["final_answer"]
            .as_str()
            .unwrap()
            .starts_with("model received:"),
        "{run}"
    );
    assert!(run["duration_ms"].is_i64());
    assert_eq!(run["tokens"]["input"], 1);
    assert!(run["transcript"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["role"] == "tool"));
    assert_eq!(done["report"]["variants"][0]["completed"], 2);
    assert_eq!(done["report"]["variants"][0]["first"], 1);
    assert!(
        d.call("events.list", json!({"limit":1000}))["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "skill_group"),
        "windows hear when a group moves on"
    );

    // A second group with the same name never writes over these results.
    let again = d.try_call("mods.compare_skills.create", json!({"name":"terse vs plain","repo":repo,
        "harness":"opencode","profile_id":"system-opencode","prompt":"x","variants":[terse["fingerprint"], null]}));
    assert!(again.unwrap_err().contains("already has results"));
}

#[test]
fn a_group_refuses_bundles_without_skills_and_cancel_stops_what_is_left() {
    let t = tmp();
    let d = fake_opencode(t.path());
    let repo = repo(&t.path().join("repo"));
    let terse = skill_bundle(&d, t.path(), "terse-skill", "Terse", "be-terse");
    let preview = d.call(
        "mods.preview",
        json!({"source":"bundled:clear-prose","operation":"install"}),
    );
    let style = d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"fingerprint":preview["fingerprint"],"confirm":true}),
    )["version"]
        .clone();
    let request = |variants: Value| json!({"name":"Refused","repo":repo,"harness":"opencode","profile_id":"system-opencode","prompt":"x","variants":variants});
    for bad in [
        json!([terse["fingerprint"]]),
        json!([terse["fingerprint"], terse["fingerprint"]]),
        json!([terse["fingerprint"], style["fingerprint"]]),
        json!([terse["fingerprint"], "missing"]),
    ] {
        assert!(
            d.try_call("mods.compare_skills.create", request(bad.clone()))
                .is_err(),
            "{bad}"
        );
    }
    assert_eq!(
        d.call("mods.compare_skills.list", json!({}))["groups"],
        json!([])
    );
    assert!(
        !d.home.path().join("evals/skills/refused").exists(),
        "a refused group writes nothing"
    );

    let made = d.call("mods.compare_skills.create", json!({"name":"Stopped early","repo":repo,"harness":"opencode",
        "profile_id":"system-opencode","prompt":"x","variants":[terse["fingerprint"], null],"sets":5}));
    let id = made["id"].as_str().unwrap();
    let cancelled = d.call("mods.compare_skills.cancel", json!({"group_id":id}));
    assert_eq!(cancelled["state"], "cancelled");
    assert!(cancelled["runs"]
        .as_array()
        .unwrap()
        .iter()
        .skip(1)
        .all(|r| r["state"] == "cancelled"));
    std::thread::sleep(Duration::from_millis(1500));
    let after = d.call("mods.compare_skills.get", json!({"group_id":id}));
    assert_eq!(after["state"], "cancelled");
    assert!(
        after["runs"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| !r["run_id"].is_null())
            .count()
            <= 1,
        "nothing starts after a cancel: {after}"
    );
}
