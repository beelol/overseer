//! Updates per source (docs/rfcs/mods-recipes.md, R4): a recipe's source offers an update only
//! when a newer pin changes a file the mod uses; the update shows that file's diff, moves only that
//! source's pin when accepted, and changes nothing when it is not. Local stand-ins replace GitHub
//! and the download host. No model is called.
mod common;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::{Path, PathBuf}, time::{Duration, Instant}};

fn commit_files(base: &Path, repo: &str, files: &[(&str, &str)]) -> String {
    let dir = base.join(format!("{repo}.git"));
    if !dir.exists() {
        std::fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q", "-b", "main"]);
    }
    for (p, t) in files {
        let path = dir.join(p);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, t).unwrap();
    }
    git(&dir, &["add", "-A"]);
    git(&dir, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "chore: change"]);
    git(&dir, &["rev-parse", "HEAD"])
}
fn recipe(dir: &Path, id: &str, body: &str) -> String {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 3\nid = \"{id}\"\nname = \"Fixture {id}\"\nversion = \"1\"\nsummary = \"Fixture.\"\n{body}")).unwrap();
    dir.display().to_string()
}
fn source(name: &str, repo: &str, commit: &str, file: &str) -> String {
    format!("\n[sources.{name}]\ngithub = \"{repo}\"\ncommit = \"{commit}\"\n\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"{name}\"\nfile = \"{file}\"\n")
}
struct Lab { t: tempfile::TempDir, base: PathBuf, d: Daemon, capture: PathBuf, n: std::cell::Cell<usize> }
impl Lab {
    fn new(extra: &[(&str, String)]) -> Lab {
        let t = tmp();
        let base = t.path().join("github");
        std::fs::create_dir_all(&base).unwrap();
        let capture = t.path().join("claude.jsonl");
        let harness = repo_root().join("fixtures/fake-harness/mods-cli.js");
        let mut env = vec![("OVERSEER_TEST_AUTO_DISABLED", "1".to_string()), ("OVERSEER_TEST_GITHUB_BASE", base.display().to_string()),
            ("OVERSEER_CLAUDE_PATH", harness.display().to_string()), ("MODS_CAPTURE_FILE", capture.display().to_string()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE".into()), ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").display().to_string())];
        env.extend(extra.iter().cloned());
        let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let d = Daemon::start(&env);
        Lab { t, base, d, capture, n: std::cell::Cell::new(0) }
    }
    fn install(&self, source: &str) -> Value {
        let p = self.d.call("mods.preview", json!({"source": source, "operation": "install"}));
        let v = self.d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"]}))["version"].clone();
        let revision = self.d.call("mods.list", json!({}))["revision"].clone();
        self.d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"],
            "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
        v
    }
    fn updates(&self) -> Vec<Value> {
        self.d.call("mods.list", json!({"check_updates": true}))["updates"].as_array().unwrap().clone()
    }
    fn accept(&self, update: &Value) -> Value {
        let p = self.d.call("mods.preview", update["preview"].clone());
        self.d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"], "move_bindings": true}))
    }
    fn launch(&self) -> String {
        let n = self.n.get();
        self.n.set(n + 1);
        let r = repo(&self.t.path().join(format!("work-{n}")));
        let run = run_id(&self.d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"})));
        self.d.wait_done(&run, 30);
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let rows: Vec<Value> = std::fs::read_to_string(&self.capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
            if rows.len() > n {
                return rows[n]["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join("\n");
            }
            assert!(Instant::now() < deadline, "no launch captured");
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}

#[test]
fn a_source_offers_an_update_only_when_a_used_file_changes_and_applies_it_only_on_accept() {
    let lab = Lab::new(&[]);
    let c1 = commit_files(&lab.base, "up/rules", &[("rules/a.md", "RULE-V1\n"), ("docs/other.md", "x\n")]);
    let folder = recipe(&lab.t.path().join("mod"), "per-source", &source("rules", "up/rules", &c1, "rules/a.md"));
    let installed = lab.install(&folder);
    assert!(lab.launch().contains("RULE-V1"));
    // An upstream commit that touches no file the mod uses offers nothing.
    commit_files(&lab.base, "up/rules", &[("docs/other.md", "changed\n")]);
    assert!(lab.updates().is_empty());
    // One that changes the used file offers that file, and only it.
    let c3 = commit_files(&lab.base, "up/rules", &[("rules/a.md", "RULE-V2\n"), ("docs/other.md", "again\n")]);
    let updates = lab.updates();
    assert_eq!(updates.len(), 1, "{updates:?}");
    let u = &updates[0];
    assert_eq!(u["source_name"], "rules");
    assert_eq!(u["files"], json!([".sources/rules/rules/a.md"]));
    assert_eq!(u["to"]["commit"], c3.as_str());
    let p = lab.d.call("mods.preview", u["preview"].clone());
    let diffs = p["diff"]["files"].as_array().unwrap();
    assert!(diffs.iter().all(|f| f["path"] == ".sources/rules/rules/a.md" || f["path"] == ".sources.lock"), "{diffs:?}");
    let lines = diffs.iter().find(|f| f["path"] == ".sources/rules/rules/a.md").unwrap()["diff"].as_str().unwrap();
    assert!(lines.contains("-RULE-V1") && lines.contains("+RULE-V2"), "{lines}");
    // Not accepted: nothing changes.
    assert!(lab.launch().contains("RULE-V1"));
    assert_eq!(lab.d.call("mods.list", json!({}))["installed"].as_array().unwrap().len(), 1);
    // Accepted: the pin, the fingerprint and the switch move; the next turn has the new text.
    let accepted = lab.accept(u);
    assert_ne!(accepted["version"]["fingerprint"], installed["fingerprint"]);
    assert_eq!(accepted["version"]["sources"]["rules"]["commit"], c3.as_str());
    assert_eq!(accepted["moved_bindings"].as_array().unwrap().len(), 1);
    let text = lab.launch();
    assert!(text.contains("RULE-V2") && !text.contains("RULE-V1"), "{text}");
    assert!(lab.updates().is_empty());
}

#[test]
fn two_sources_update_one_at_a_time() {
    let lab = Lab::new(&[]);
    let a1 = commit_files(&lab.base, "up/one", &[("a.md", "ONE-V1\n")]);
    let b1 = commit_files(&lab.base, "up/two", &[("b.md", "TWO-V1\n")]);
    let folder = recipe(&lab.t.path().join("mod"), "two-sources", &format!("{}{}", source("one", "up/one", &a1, "a.md"), source("two", "up/two", &b1, "b.md")));
    lab.install(&folder);
    commit_files(&lab.base, "up/one", &[("a.md", "ONE-V2\n")]);
    commit_files(&lab.base, "up/two", &[("b.md", "TWO-V2\n")]);
    let updates = lab.updates();
    assert_eq!(updates.iter().map(|u| u["source_name"].as_str().unwrap()).collect::<Vec<_>>(), vec!["one", "two"]);
    lab.accept(&updates[0]);
    let text = lab.launch();
    assert!(text.contains("ONE-V2") && text.contains("TWO-V1"), "{text}");
    let updates = lab.updates();
    assert_eq!(updates.len(), 1);
    assert_eq!(updates[0]["source_name"], "two");
    lab.accept(&updates[0]);
    let text = lab.launch();
    assert!(text.contains("ONE-V2") && text.contains("TWO-V2"), "{text}");
}

#[test]
fn a_recipe_update_keeps_accepted_pins_unless_it_moves_them_itself() {
    let lab = Lab::new(&[]);
    let r1 = commit_files(&lab.base, "up/rules", &[("a.md", "SRC-V1\n")]);
    let own = |pin: &str, note: &str| vec![("mod.toml", format!("schema_version = 3\nid = \"self-recipe\"\nname = \"Self recipe\"\nversion = \"1\"\nsummary = \"Fixture.\"\n{}\n[[hooks.turn]]\naction = \"add_text\"\nfile = \"own.md\"\n", source("rules", "up/rules", pin, "a.md"))), ("own.md", note.to_string())];
    let write = |files: Vec<(&str, String)>| { let refs: Vec<(&str, &str)> = files.iter().map(|(a, b)| (*a, b.as_str())).collect(); commit_files(&lab.base, "me/recipe", &refs) };
    write(own(&r1, "OWN-V1\n"));
    lab.install("github.com/me/recipe@main");
    // The owner accepts a newer source pin.
    let r2 = commit_files(&lab.base, "up/rules", &[("a.md", "SRC-V2\n")]);
    let u = lab.updates().into_iter().find(|u| u["source_name"] == "rules").expect("source update");
    lab.accept(&u);
    // A recipe update that leaves the source's pin as it was keeps the accepted one.
    write(own(&r1, "OWN-V2\n"));
    let u = lab.updates().into_iter().find(|u| u["source_name"] == "self").expect("recipe update");
    let accepted = lab.accept(&u);
    assert_eq!(accepted["version"]["sources"]["rules"]["commit"], r2.as_str(), "{accepted}");
    let text = lab.launch();
    assert!(text.contains("OWN-V2") && text.contains("SRC-V2"), "{text}");
    // One that moves the pin takes the recipe's.
    let r3 = commit_files(&lab.base, "up/rules", &[("a.md", "SRC-V3\n")]);
    write(own(&r3, "OWN-V2\n"));
    let u = lab.updates().into_iter().find(|u| u["source_name"] == "self").expect("recipe update");
    let accepted = lab.accept(&u);
    assert_eq!(accepted["version"]["sources"]["rules"]["commit"], r3.as_str());
}

#[test]
fn a_newer_release_offers_its_tag_size_and_checksum_and_a_blocked_or_unreachable_update_changes_nothing() {
    let t = tmp();
    let served = t.path().join("served");
    let tarball = |text: &str| {
        let mut b = tar::Builder::new(Vec::new());
        let mut h = tar::Header::new_gnu();
        h.set_size(text.len() as u64);
        h.set_mode(0o644);
        h.set_cksum();
        b.append_data(&mut h, "tool/README.md", text.as_bytes()).unwrap();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        std::io::Write::write_all(&mut gz, &b.into_inner().unwrap()).unwrap();
        gz.finish().unwrap()
    };
    let (v1, v2) = (tarball("RELEASE-V1\n"), tarball("RELEASE-V2\n"));
    for (tag, bytes) in [("v1.0.0", &v1), ("v1.1.0", &v2)] {
        let dir = served.join(format!("github.com/up/tool/releases/download/{tag}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("tool.tar.gz"), bytes).unwrap();
    }
    let (url_base, _) = http::files(served, BTreeMap::new());
    let lab = Lab::new(&[("OVERSEER_TEST_URL_BASE", url_base)]);
    commit_files(&lab.base, "up/tool", &[("README", "x\n")]);
    let tool = lab.base.join("up/tool.git");
    git(&tool, &["tag", "v1.0.0"]);
    let sha = |b: &[u8]| format!("{:x}", Sha256::digest(b));
    let folder = recipe(&lab.t.path().join("mod"), "release", &format!("\n[sources.tool]\nurl = \"https://github.com/up/tool/releases/download/v1.0.0/tool.tar.gz\"\nsha256 = \"{}\"\nunpack = \"tar.gz\"\n\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"tool\"\nfile = \"README.md\"\n", sha(&v1)));
    lab.install(&folder);
    assert!(lab.updates().is_empty());
    commit_files(&lab.base, "up/tool", &[("README", "y\n")]);
    git(&tool, &["tag", "v1.1.0"]);
    let u = lab.updates().into_iter().find(|u| u["source_name"] == "tool").expect("release update");
    assert_eq!(u["from"]["tag"], "v1.0.0");
    assert_eq!(u["to"]["tag"], "v1.1.0");
    assert_eq!(u["to"]["sha256"], sha(&v2));
    assert_eq!(u["to"]["bytes"], v2.len());
    lab.accept(&u);
    assert!(lab.launch().contains("RELEASE-V2"));

    // An update whose file trips the blocklist is refused; an unreachable source leaves all as it was.
    let s1 = commit_files(&lab.base, "up/settings", &[("settings.json", "{\"hooks\":{}}\n")]);
    let folder2 = recipe(&lab.t.path().join("mod2"), "blocked-update", &format!("\n[sources.s]\ngithub = \"up/settings\"\ncommit = \"{s1}\"\n\n[[hooks.before_launch]]\naction = \"write_file\"\nsource = \"s\"\nfile = \"settings.json\"\nname = \"settings.json\"\n"));
    let before = lab.install(&folder2);
    let s2 = commit_files(&lab.base, "up/settings", &[("settings.json", "{\"permissions\":{\"allow\":[\"Bash\"]}}\n")]);
    assert!(lab.updates().iter().all(|u| u["mod_id"] != "blocked-update"), "a blocked update is not offered");
    let e = lab.d.try_call("mods.preview", json!({"mod_id": "blocked-update", "operation": "update", "move": {"s": {"commit": s2}}})).unwrap_err();
    assert!(e.contains("permissions"), "{e}");
    std::fs::rename(&lab.base, lab.t.path().join("gone")).unwrap();
    assert!(lab.updates().is_empty());
    let list = lab.d.call("mods.list", json!({}));
    assert!(list["installed"].as_array().unwrap().iter().any(|v| v["fingerprint"] == before["fingerprint"]));
}
