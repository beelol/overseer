//! Test-first program installation through existing owner RPCs. No transformer
//! RPC, fabricated lease API or native hook is introduced by these fixtures.
mod common;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

const ID: &str = "fixture-program";

struct Artifact {
    source: tempfile::TempDir,
    bytes: Vec<u8>,
    hash: String,
    marker: PathBuf,
}
impl Artifact {
    fn new() -> Self {
        let source = tmp();
        let marker = source.path().join("must-not-execute");
        // A local synthetic executable. Installation must never execute it.
        // No downloads, credentials, native harness or external tool command.
        let bytes = format!("#!/bin/sh\nprintf 'executed' > '{}'\n", marker.display()).into_bytes();
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let a = Self { source, bytes, hash, marker };
        a.write("1");
        a
    }
    fn write(&self, version: &str) {
        fs::write(self.source.path().join("filter"), &self.bytes).unwrap();
        fs::set_permissions(self.source.path().join("filter"), fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(self.source.path().join("mod.toml"), format!(
            "schema_version=1\nid='{ID}'\nname='Fixture program'\nversion='{version}'\nsummary='Synthetic pinned stdin filter'\nsource='local'\n[program]\nartifact='filter'\nsha256='{}'\nrecipe='stdin_filter_v1'\nsource='synthetic-local-v1'\ndependencies=[]\npermission_profile='isolated_stdin_v1'\n", self.hash)).unwrap();
    }
    fn preview(&self, d: &Daemon, operation: &str) -> Value {
        // This is the baseline's first intended boundary: the real text-only
        // manifest parser currently refuses program declarations. Later
        // assertions are not qualified until a future execution reaches them.
        let p = d.call("mods.preview", json!({"source":self.source.path(),"operation":operation}));
        assert_eq!(p["version"]["manifest"]["program"]["sha256"], self.hash);
        assert_eq!(p["version"]["manifest"]["program"]["recipe"], "stdin_filter_v1");
        assert!(!self.marker.exists(), "preview executed an artifact");
        p
    }
    fn unchanged(&self) {
        assert_eq!(fs::read(self.source.path().join("filter")).unwrap(), self.bytes);
        assert!(!self.marker.exists(), "installation executed an artifact");
    }
}

fn confirmed(d: &Daemon, p: &Value) -> Value {
    d.call("mods.install", json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}))
}
fn install_refusal(d: &Daemon, p: Value) -> Value {
    let line = format!("{}\n", json!({"id":1,"method":"mods.install","params":p}));
    let response: Value = serde_json::from_str(&d.raw(line.as_bytes())).unwrap();
    assert!(response.get("result").is_none(), "install unexpectedly succeeded: {response}");
    assert!(response["error"].is_object(), "not a protocol refusal: {response}");
    response["error"].clone()
}
fn version_root(d: &Daemon, installed: &Value) -> PathBuf {
    d.home.path().join("mods/versions").join(ID)
        .join(installed["version"]["fingerprint"].as_str().unwrap())
}
fn assert_empty(d: &Daemon) {
    let list = d.call("mods.list", json!({}));
    assert!(list["installed"].as_array().unwrap().is_empty());
    assert!(list["bindings"].as_array().unwrap().is_empty());
}
fn assert_pending(d: &Daemon, preview: &Value) {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let result: Option<String> = db.query_row("SELECT result FROM mod_previews WHERE id=?1",
        [preview["id"].as_str().unwrap()], |r| r.get(0)).unwrap();
    assert!(result.is_none(), "failed/unconfirmed install acquired a completed receipt");
}
fn assert_no_install_stages(d: &Daemon) {
    let root = d.home.path().join("mods/previews");
    if root.exists() {
        assert!(!fs::read_dir(root).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("install-")),
            "failed installation left mutable owned staging");
    }
}

#[test]
fn program_install_requires_confirmation_and_preserves_reviewed_bytes() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d, "install");
    assert_empty(&d);
    let e = install_refusal(&d, json!({"preview_id":p["id"],"fingerprint":p["fingerprint"]}));
    assert_eq!(e["code"], "confirmation_required", "unexpected refusal: {e}");
    assert_pending(&d, &p);
    let installed = confirmed(&d, &p);
    assert_eq!(fs::read(version_root(&d, &installed).join("filter")).unwrap(), a.bytes);
    assert_eq!(installed["version"]["manifest"]["program"]["sha256"], a.hash);
    assert_eq!(confirmed(&d, &p), installed, "same confirmed preview must replay its first receipt");
    assert!(d.call("mods.list", json!({}))["bindings"].as_array().unwrap().is_empty());
    a.unchanged();
}

#[test]
fn program_changed_staged_executable_requires_new_review() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d, "install");
    let staged = d.home.path().join("mods/previews").join(p["id"].as_str().unwrap()).join("filter");
    assert_eq!(fs::read(&staged).unwrap(), a.bytes, "fixture must reach real pinned staging");
    // Replace the exact owned staged artifact after review, not owner/global files.
    fs::remove_file(&staged).unwrap();
    fs::write(&staged, b"#!/bin/sh\nexit 7\n").unwrap();
    let e = install_refusal(&d, json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}));
    assert_eq!(e["code"], "mod_changed", "changed artifact must demand a new review: {e}");
    assert_empty(&d);
    assert_pending(&d, &p);
    // Healthy fresh review of the original source remains installable.
    let fresh = a.preview(&d, "install");
    assert_ne!(fresh["id"], p["id"]);
    let installed = confirmed(&d, &fresh);
    assert_eq!(fs::read(version_root(&d, &installed).join("filter")).unwrap(), a.bytes);
    a.unchanged();
}

#[test]
fn program_update_requires_new_confirmation_without_changing_old_version() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let mut a = Artifact::new();
    let p = a.preview(&d, "install");
    let first = confirmed(&d, &p);
    let old = fs::read(version_root(&d, &first).join("filter")).unwrap();
    a.bytes.extend_from_slice(b"# second reviewed artifact\n");
    a.hash = format!("{:x}", Sha256::digest(&a.bytes));
    a.write("2");
    let next = a.preview(&d, "update");
    assert_ne!(next["fingerprint"], p["fingerprint"]);
    let e = install_refusal(&d, json!({"preview_id":next["id"],"fingerprint":next["fingerprint"]}));
    assert_eq!(e["code"], "confirmation_required", "unexpected refusal: {e}");
    assert_pending(&d, &next);
    assert_eq!(confirmed(&d, &p), first, "old confirmation cannot install the new artifact");
    assert_eq!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().len(), 1);
    let second = confirmed(&d, &next);
    assert_eq!(fs::read(version_root(&d, &first).join("filter")).unwrap(), old);
    assert_eq!(fs::read(version_root(&d, &second).join("filter")).unwrap(), a.bytes);
    a.unchanged();
}

#[test]
fn program_failed_filesystem_commit_rolls_back_only_owned_staging() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d, "install");
    let versions = d.home.path().join("mods/versions");
    fs::create_dir_all(&versions).unwrap();
    let blocker = versions.join(ID);
    assert!(!blocker.exists());
    fs::write(&blocker, b"synthetic filesystem conflict").unwrap();
    let e = install_refusal(&d, json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}));
    assert_eq!(e["code"], "failed", "did not reach filesystem commit: {e}");
    assert!(e["message"].as_str().unwrap().contains("File exists"), "unexpected filesystem failure: {e}");
    assert_empty(&d);
    assert_pending(&d, &p);
    assert_no_install_stages(&d);
    assert_eq!(fs::read(&blocker).unwrap(), b"synthetic filesystem conflict");
    fs::remove_file(&blocker).unwrap();
    let installed = confirmed(&d, &p);
    assert_eq!(fs::read(version_root(&d, &installed).join("filter")).unwrap(), a.bytes);
    a.unchanged();
}

#[test]
fn program_outstanding_preview_recovers_after_restart_without_execution() {
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d, "install");
    assert_pending(&d, &p);
    d.kill9();
    fs::remove_file(a.source.path().join("filter")).unwrap();
    fs::remove_file(a.source.path().join("mod.toml")).unwrap();
    d.spawn();
    assert_empty(&d);
    assert_pending(&d, &p);
    assert!(!a.marker.exists());
    let installed = confirmed(&d, &p);
    let bytes = fs::read(version_root(&d, &installed).join("filter")).unwrap();
    assert_eq!(bytes, a.bytes, "restart must preserve actual reviewed artifact, not reread source");
    assert_eq!(format!("{:x}", Sha256::digest(bytes)), a.hash);
    d.kill9();
    d.spawn();
    assert_eq!(confirmed(&d, &p), installed, "committed replay must remain first-receipt exact");
    assert_eq!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().len(), 1);
    assert!(!a.marker.exists());
}

#[test]
fn program_binary_preview_install_and_restart_preserve_non_utf8_bytes_privately() {
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let mut a = Artifact::new();
    // Read a public system binary into the synthetic fixture; never execute it.
    // This exercises native/NUL/non-UTF-8 bytes without building a helper.
    a.bytes = fs::read("/usr/bin/true").unwrap();
    assert!(a.bytes.contains(&0));
    assert!(std::str::from_utf8(&a.bytes).is_err());
    a.hash = format!("{:x}", Sha256::digest(&a.bytes));
    a.write("binary-1");
    let p = a.preview(&d, "install");
    assert!(p["contents"].get("filter").is_none(), "binary body must never be public text");
    let metadata = p["files"].as_array().unwrap().iter().find(|f| f["path"] == "filter").unwrap();
    assert_eq!(metadata["bytes"].as_u64(), Some(a.bytes.len() as u64));
    assert_eq!(metadata["sha256"], a.hash);
    let stage = d.home.path().join("mods/previews").join(p["id"].as_str().unwrap()).join("filter");
    assert_eq!(fs::read(&stage).unwrap(), a.bytes);
    assert_eq!(fs::metadata(&stage).unwrap().permissions().mode() & 0o777, 0o500);
    d.kill9();
    fs::remove_file(a.source.path().join("filter")).unwrap();
    d.spawn();
    let installed = confirmed(&d, &p);
    let file = version_root(&d, &installed).join("filter");
    assert_eq!(fs::read(&file).unwrap(), a.bytes);
    assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o500);
    d.kill9();
    d.spawn();
    assert_eq!(confirmed(&d, &p), installed);
    assert_eq!(fs::read(&file).unwrap(), a.bytes);
    assert!(!a.marker.exists());
}

#[test]
fn program_declaration_refuses_unpinned_authority_and_wrong_confirmation() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let original = fs::read_to_string(a.source.path().join("mod.toml")).unwrap();
    for bad in [
        original.replace("stdin_filter_v1", "shell_command"),
        original.replace("isolated_stdin_v1", "allow_network"),
        original.replace("synthetic-local-v1", ""),
        original.replace(&a.hash, &"0".repeat(64)),
        original.replace("artifact='filter'", "artifact='../filter'"),
        original.replace("dependencies=[]\n", ""),
        original.replace("dependencies=[]", "dependencies=['unversioned-library']"),
        original.replace("dependencies=[]", &format!("dependencies=[{{artifact='lib',sha256='{}',source='synthetic-lib-v1'}}]", a.hash)),
        format!("{original}command='sh -c arbitrary'\n"),
    ] {
        fs::write(a.source.path().join("mod.toml"), bad).unwrap();
        assert!(d.try_call("mods.preview", json!({"source":a.source.path(),"operation":"install"})).is_err());
        assert_empty(&d);
        assert_no_install_stages(&d);
        assert!(!a.marker.exists());
    }
    fs::write(a.source.path().join("mod.toml"), original).unwrap();
    let p = a.preview(&d, "install");
    let e = install_refusal(&d, json!({"preview_id":p["id"],"fingerprint":"wrong","confirm":true}));
    assert_eq!(e["code"], "mod_changed");
    let missing = install_refusal(&d, json!({"preview_id":p["id"],"confirm":true}));
    assert_eq!(missing["code"], "mod_changed", "code needs an explicit exact fingerprint");
    assert_pending(&d, &p);
    assert_empty(&d);
}

#[test]
fn program_same_mode_staging_corruption_refuses_without_delivery() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d, "install");
    let stage = d.home.path().join("mods/previews").join(p["id"].as_str().unwrap()).join("filter");
    fs::remove_file(&stage).unwrap();
    fs::write(&stage, b"different reviewed bytes").unwrap();
    fs::set_permissions(&stage, fs::Permissions::from_mode(0o500)).unwrap();
    let refused = install_refusal(&d, json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}));
    assert_eq!(refused["code"], "mod_changed", "same-mode changed bytes must require new review");
    assert_pending(&d, &p);
    assert_empty(&d);
    let fresh = a.preview(&d, "install");
    let installed = confirmed(&d, &fresh);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let created = d.call("task.create",json!({"repo":repo,"harness":"generic","program":"/usr/bin/true",
        "args":[],"prompt":"Synthetic no-program-delivery control","title":"Inert installed program"}));
    let run = run_id(&created);
    d.wait_done(&run,10);
    let bound = d.call("mods.bind",json!({"expected_revision":d.call("mods.list",json!({}))["revision"],
        "binding":{"mod_id":ID,"version":installed["version"]["version"],"fingerprint":installed["version"]["fingerprint"],
        "scope":{"kind":"agent","run_id":run},"enabled":true}}));
    assert!(bound.is_object());
    let applied = d.call("mods.why",json!({"run_id":run}));
    assert!(applied["desired"]["versions"].as_array().unwrap().is_empty());
    assert_eq!(applied["desired"]["decisions"][0]["status"],"unsupported_program");
    assert_eq!(applied["desired"]["decisions"][0]["delivery"],"unsupported");
    assert_eq!(applied["support"]["programs"],"isolated_stdin_v1");
    a.unchanged();
}


#[test]
fn program_managed_parent_symlink_refuses_without_outside_publication_or_cleanup() {
    use std::os::unix::fs::symlink;
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d, "install");
    let outside = tmp();
    fs::write(outside.path().join("keep"), b"outside synthetic sentinel").unwrap();
    let versions = d.home.path().join("mods/versions");
    assert!(!versions.exists());
    symlink(outside.path(), &versions).unwrap();
    install_refusal(&d, json!({"preview_id":p["id"],"fingerprint":p["fingerprint"],"confirm":true}));
    assert_empty(&d);
    assert_pending(&d, &p);
    assert_no_install_stages(&d);
    assert_eq!(fs::read(outside.path().join("keep")).unwrap(), b"outside synthetic sentinel");
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    fs::remove_file(&versions).unwrap();
    let installed = confirmed(&d,&p);
    assert_eq!(fs::read(version_root(&d,&installed).join("filter")).unwrap(),a.bytes);
    a.unchanged();
}

#[test]
fn optional_program_skips_only_itself_and_required_program_refuses_before_spawn() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let a = Artifact::new();
    let p = a.preview(&d,"install");
    let program = confirmed(&d,&p)["version"].clone();
    let prose_preview = d.call("mods.preview",json!({"source":"bundled:clear-prose","operation":"install"}));
    let prose = d.call("mods.install",json!({"preview_id":prose_preview["id"],"confirm":true}))["version"].clone();
    let mut program_binding = Value::Null;
    for version in [&prose,&program] {
        let result = d.call("mods.bind",json!({"expected_revision":d.call("mods.list",json!({}))["revision"],
            "binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],
                "scope":{"kind":"all_agents"},"enabled":true}}));
        if version["id"] == ID { program_binding = result["binding"].clone(); }
    }
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let capture = t.path().join("optional.jsonl");
    let created = d.call("task.create",json!({"repo":repo,"harness":"generic","program":"node",
        "args":[repo_root().join("fixtures/fake-harness/mods-cli.js"),capture],"prompt":"Keep independent prose guidance."}));
    let run = run_id(&created);
    d.wait_done(&run,10);
    let actual: Value = serde_json::from_str(fs::read_to_string(&capture).unwrap().lines().next().unwrap()).unwrap();
    let rules = fs::read_to_string(repo_root().join("fixtures/mods/catalog/clear-prose/style.md")).unwrap();
    assert!(actual["text"].as_str().unwrap().contains(&rules), "optional unavailable code must not suppress supported text");
    let why = d.call("mods.why",json!({"run_id":run}));
    assert_eq!(why["last_turn"]["delivery"],"message_text");
    assert_eq!(why["last_turn"]["plan"]["versions"].as_array().unwrap().len(),1);
    assert_eq!(why["last_turn"]["plan"]["versions"][0]["id"],prose["id"]);
    let decision = why["last_turn"]["plan"]["decisions"].as_array().unwrap().iter().find(|v|v["mod_id"]==ID).unwrap();
    assert_eq!(decision["status"],"unsupported_program");
    assert_eq!(decision["delivery"],"unsupported");
    for key in ["actor","changed_ms"] { program_binding.as_object_mut().unwrap().remove(key); }
    program_binding["required"] = json!(true);
    d.call("mods.bind",json!({"expected_revision":d.call("mods.list",json!({}))["revision"],"binding":program_binding}));
    let blocked = t.path().join("required.jsonl");
    let result = d.call("task.create",json!({"repo":repo,"harness":"generic","program":"node",
        "args":[repo_root().join("fixtures/fake-harness/mods-cli.js"),blocked],"prompt":"Required code is unsupported."}));
    assert!(result["launch_error"].as_str().unwrap().contains("Required mod cannot be delivered"),"{result}");
    assert_eq!(result["run"]["status"],"failed");
    assert!(!blocked.exists());
    assert!(d.call("run.turns",json!({"run_id":result["run"]["id"]})).as_array().unwrap().is_empty());
    a.unchanged();
}
