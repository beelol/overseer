//! Native skill bundles must import as immutable data without running their helpers.
//! These assertions catch rejected native-skill declarations, missing file-pin checks,
//! and accidental helper execution during preview or install.
mod common;
use common::*;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

fn skill_bundle(root: &Path) -> std::path::PathBuf {
    let folder = root.join("skill-mod");
    fs::create_dir_all(folder.join("skills/inspect/scripts")).unwrap();
    let skill = "---\nname: inspect\ndescription: Inspect a repository when asked.\n---\nUse scripts/helper only through normal approved agent tools.\n";
    let helper = format!("#!/bin/sh\nprintf executed > '{}'\n", root.join("helper-ran").display());
    fs::write(folder.join("skills/inspect/SKILL.md"), skill).unwrap();
    fs::write(folder.join("skills/inspect/scripts/helper"), &helper).unwrap();
    fs::write(folder.join("LICENSE"), "MIT fixture\n").unwrap();
    fs::write(folder.join("mod.toml"), format!(
        "schema_version=1\nid='skill-fixture'\nname='Skill fixture'\nversion='1'\nsummary='On-demand repository inspection'\nsource='local'\n\n[skills.files]\n'skills/inspect/SKILL.md'='{:x}'\n'skills/inspect/scripts/helper'='{:x}'\n'LICENSE'='{:x}'\n\n[[skills.entries]]\nname='inspect'\nentrypoint='skills/inspect/SKILL.md'\nhelpers=['skills/inspect/scripts/helper']\n",
        Sha256::digest(skill.as_bytes()), Sha256::digest(helper.as_bytes()), Sha256::digest(b"MIT fixture\n")
    )).unwrap();
    folder
}

#[test]
fn pinned_skill_import_is_immutable_data_and_never_enables_or_executes_helpers() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let folder = skill_bundle(t.path());
    let preview = d.call("mods.preview", json!({"source":folder,"operation":"install"}));
    assert_eq!(preview["version"]["manifest"]["skills"]["entries"][0]["name"], "inspect");
    let installed = d.call("mods.install", json!({"preview_id":preview["id"],"confirm":true}));
    let fingerprint = installed["version"]["fingerprint"].as_str().unwrap();
    let private = d.home.path().join("mods/versions/skill-fixture").join(fingerprint);
    assert_eq!(fs::read(private.join("skills/inspect/scripts/helper")).unwrap(), fs::read(folder.join("skills/inspect/scripts/helper")).unwrap());
    fs::write(folder.join("skills/inspect/SKILL.md"), "Changed after installation").unwrap();
    assert!(fs::read_to_string(private.join("skills/inspect/SKILL.md")).unwrap().contains("name: inspect"));
    assert!(d.call("mods.list", json!({}))["bindings"].as_array().unwrap().is_empty());
    assert!(!t.path().join("helper-ran").exists(), "import and installation must never execute third-party helpers");
}

#[test]
fn tampered_skill_file_is_refused_before_installation() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let folder = skill_bundle(t.path());
    fs::write(folder.join("skills/inspect/scripts/helper"), "replacement helper").unwrap();
    let error = d.try_call("mods.preview", json!({"source":folder,"operation":"install"})).unwrap_err();
    assert!(error.contains("SHA-256"), "must reject the pinned-file mismatch, not silently accept new helper bytes: {error}");
    assert!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().is_empty());
    assert!(!t.path().join("helper-ran").exists());
}

/// tstack is a recipe (recipes RFC, R5): its skills come from t3dotgg/tstack at a pinned commit,
/// byte for byte the files a schema 1 bundle of the same skills holds.
#[test]
fn bundled_tstack_reads_every_upstream_skill_file_from_its_source() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let bundled = d.call("mods.preview", json!({"source":"bundled:tstack","operation":"install"}));
    assert_eq!(bundled["version"]["manifest"]["schema_version"], 3);
    let mut names: Vec<_> = bundled["version"]["skills"].as_array().unwrap().iter().map(|e| e.as_str().unwrap()).collect();
    names.sort();
    assert_eq!(names, vec!["babysit-pr", "council", "file-pr", "full-send", "full-stop", "leaving-pr-comments", "modernize", "sol-loop", "takeover"]);
    let t = tmp();
    let legacy = schema1_skills_bundle(&t.path().join("bundle"));
    let manifest: toml::Value = toml::from_str(&fs::read_to_string(legacy.join("mod.toml")).unwrap()).unwrap();
    let pinned = manifest["skills"]["files"].as_table().unwrap();
    assert_eq!(pinned.len(), 15);
    let files = bundled["files"].as_array().unwrap();
    for (path, digest) in pinned {
        let key = format!(".sources/tstack/{path}");
        let row = files.iter().find(|f| f["path"] == key.as_str()).unwrap_or_else(|| panic!("{key} missing: {files:?}"));
        assert_eq!(row["sha256"], digest.as_str().unwrap());
        assert_eq!(format!("{:x}", Sha256::digest(fs::read(legacy.join(path)).unwrap())), digest.as_str().unwrap());
    }
    assert_eq!(files.iter().filter(|f| f["path"].as_str().unwrap().starts_with(".sources/tstack/")).count(), pinned.len(), "{files:?}");
    assert!(bundled["version"]["sources"]["tstack"]["github"] == "t3dotgg/tstack");
    // The same files as a schema 1 bundle from a folder: the same skills.
    let external = d.call("mods.preview", json!({"source": legacy.display().to_string(), "operation":"install"}));
    assert_eq!(external["version"]["manifest"]["schema_version"], 1);
}

#[test]
fn skill_import_refuses_missing_extra_symlinked_oversized_and_escaping_inputs() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    for case in ["missing", "extra", "symlink", "oversized", "escaping", "duplicate"] {
        let t = tmp();
        let folder = skill_bundle(t.path());
        let helper = folder.join("skills/inspect/scripts/helper");
        let manifest = folder.join("mod.toml");
        match case {
            "missing" => fs::remove_file(&helper).unwrap(),
            "extra" => fs::write(folder.join("unexpected.md"), "unlisted").unwrap(),
            "symlink" => {
                fs::remove_file(&helper).unwrap();
                std::os::unix::fs::symlink("/etc/hosts", &helper).unwrap();
            }
            "oversized" => {
                let bytes = vec![b'a'; 33 * 1024];
                let old = fs::read(&helper).unwrap();
                let m = fs::read_to_string(&manifest).unwrap().replace(&format!("{:x}", Sha256::digest(&old)), &format!("{:x}", Sha256::digest(&bytes)));
                fs::write(&manifest, m).unwrap(); fs::write(&helper, bytes).unwrap();
            }
            "escaping" => {
                let m = fs::read_to_string(&manifest).unwrap().replace("'LICENSE'=", "'../LICENSE'="); fs::write(&manifest, m).unwrap();
            }
            "duplicate" => {
                let mut m = fs::read_to_string(&manifest).unwrap(); m.push_str("\n[[skills.entries]]\nname='inspect'\nentrypoint='skills/inspect/SKILL.md'\n"); fs::write(&manifest, m).unwrap();
            }
            _ => unreachable!(),
        }
        assert!(d.try_call("mods.preview", json!({"source":folder,"operation":"install"})).is_err(), "accepted {case}");
        assert!(!t.path().join("helper-ran").exists());
    }
}

#[test]
fn enabling_imported_skills_runs_nothing_and_reports_unqualified_delivery() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp(); let folder = skill_bundle(t.path());
    let p = d.call("mods.preview", json!({"source":folder,"operation":"install"}));
    let v = d.call("mods.install", json!({"preview_id":p["id"],"confirm":true}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision":revision,"binding":{"mod_id":v["id"],"version":v["version"],"fingerprint":v["fingerprint"],"scope":{"kind":"all_agents"},"enabled":true,"required":false,"locked":false,"filters":{"harnesses":[],"accounts":[],"models":[]}}}));
    assert!(!t.path().join("helper-ran").exists());
    let r = repo(&t.path().join("repo"));
    let task = d.call("task.create", json!({"repo":r,"harness":"generic","workspace_mode":"worktree","program":"/usr/bin/true","args":[],"prompt":"Inspect nothing.","title":"Skill fixture"}));
    let effective = d.call("mods.why", json!({"run_id":run_id(&task)}));
    assert!(effective.to_string().contains("unsupported_skills"), "must disclose missing native adapter: {effective}");
}
