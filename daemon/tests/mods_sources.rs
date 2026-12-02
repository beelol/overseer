//! Recipes over pinned sources (docs/rfcs/mods-recipes.md, R2): a schema 3 mod reads exactly the
//! files its steps name, from GitHub commits and checksummed downloads, and records them in its
//! lock. Local stand-ins replace GitHub and the download host; nothing reaches the network.
mod common;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::{Path, PathBuf}, time::{Duration, Instant}};

/// A stand-in upstream repository at `base/owner/repo.git`: writes the files, commits, returns HEAD.
fn upstream(base: &Path, repo: &str, files: &[(&str, &str)]) -> String {
    let dir = base.join(format!("{repo}.git"));
    let fresh = !dir.exists();
    std::fs::create_dir_all(&dir).unwrap();
    if fresh { git(&dir, &["init", "-q", "-b", "main"]); }
    for (path, text) in files {
        let p = dir.join(path);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
    git(&dir, &["add", "-A"]);
    git(&dir, &["-c", "user.name=F", "-c", "user.email=f@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "chore: change"]);
    git(&dir, &["rev-parse", "HEAD"])
}
fn recipe(dir: &Path, body: &str, own: &[(&str, &str)]) -> String {
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 3\nid = \"recipe-fixture\"\nname = \"Recipe fixture\"\nversion = \"1\"\nsummary = \"Fixture recipe.\"\n{body}")).unwrap();
    for (p, t) in own { std::fs::write(dir.join(p), t).unwrap(); }
    dir.display().to_string()
}
fn preview(d: &Daemon, source: &str) -> Result<Value, String> {
    d.try_call("mods.preview", json!({"source": source, "operation": "install"}))
}
fn paths(p: &Value) -> Vec<String> {
    let mut v: Vec<String> = p["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_string()).collect();
    v.sort();
    v
}
fn install_and_bind(d: &Daemon, p: &Value) -> Value {
    let v = d.call("mods.install", json!({"preview_id": p["id"], "confirm": true, "fingerprint": p["fingerprint"]}))["version"].clone();
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision": revision, "binding": {"mod_id": v["id"], "version": v["version"],
        "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    v
}
fn launch_text(d: &Daemon, t: &Path, capture: &Path, n: usize) -> String {
    let r = repo(&t.join(format!("work-{n}")));
    let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "workspace_mode": "worktree"})));
    d.wait_done(&run, 30);
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(capture).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() > n {
            return rows[n]["argv"].as_array().unwrap().iter().map(|a| a.as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join("\n");
        }
        assert!(Instant::now() < deadline, "no launch captured");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn daemon(t: &Path, base: &Path, extra: &[(&str, &str)]) -> (Daemon, PathBuf) {
    let capture = t.join("claude.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/mods-cli.js");
    let mut env = vec![("OVERSEER_TEST_AUTO_DISABLED", "1".to_string()), ("OVERSEER_TEST_GITHUB_BASE", base.display().to_string()),
        ("OVERSEER_CLAUDE_PATH", fixture.display().to_string()), ("MODS_CAPTURE_FILE", capture.display().to_string()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODS_CAPTURE_FILE".into()), ("OVERSEER_TEST_SYSTEM_HOME", t.join("sys").display().to_string())];
    for (k, v) in extra { env.push((k, v.to_string())); }
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (*k, v.as_str())).collect();
    (Daemon::start(&env), capture)
}

#[test]
fn a_recipe_reads_only_the_files_it_names_and_only_their_bytes_change_its_fingerprint() {
    let t = tmp();
    let base = t.path().join("github");
    let mut many: Vec<(String, String)> = (0..300).map(|i| (format!("docs/f{i:03}.md"), format!("file {i}\n"))).collect();
    many.push(("LICENSE".into(), "Fixture license.\n".into()));
    many.push(("rules/a.md".into(), "UPSTREAM-RULE-ONE\n".into()));
    let refs: Vec<(&str, &str)> = many.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    let c1 = upstream(&base, "up/big", &refs);
    let source = |commit: &str| format!("[sources.big]\ngithub = \"up/big\"\ncommit = \"{commit}\"\ninclude = [\"LICENSE\"]\n\n[[hooks.turn]]\naction = \"add_text\"\ntarget = \"system\"\nsource = \"big\"\nfile = \"rules/a.md\"\n");
    let folder = recipe(&t.path().join("mod"), &source(&c1), &[("unused-own-file.md", "not read\n")]);
    let (d, capture) = daemon(t.path(), &base, &[]);
    let first = preview(&d, &folder).unwrap();
    assert_eq!(paths(&first), vec![".sources.lock", ".sources/big/LICENSE", ".sources/big/rules/a.md", "mod.toml"], "{first}");
    assert_eq!(first["version"]["sources"]["big"]["commit"], c1.as_str());
    assert_eq!(first["version"]["tier"], "text");
    // A commit upstream that changes a file the recipe does not use changes nothing it uses.
    let c2 = upstream(&base, "up/big", &[("docs/f007.md", "changed\n")]);
    recipe(&t.path().join("mod"), &source(&c2), &[]);
    let second = preview(&d, &folder).unwrap();
    assert_eq!(second["fingerprint"], first["fingerprint"], "an unused upstream change leaves the fingerprint");
    // A used byte changing changes it.
    let c3 = upstream(&base, "up/big", &[("rules/a.md", "UPSTREAM-RULE-TWO\n")]);
    recipe(&t.path().join("mod"), &source(&c3), &[]);
    let third = preview(&d, &folder).unwrap();
    assert_ne!(third["fingerprint"], first["fingerprint"]);
    // Installed, the turn gets the source file's exact text.
    install_and_bind(&d, &third);
    let text = launch_text(&d, t.path(), &capture, 0);
    assert!(text.contains("UPSTREAM-RULE-TWO") && !text.contains("UPSTREAM-RULE-ONE"), "{text}");
}

/// A gzip-compressed tar archive whose members are written raw (so a test can make links and
/// escaping names, which the tar crate's own path setters refuse).
fn archive(members: &[(&str, &[u8], u8, &str, u32)]) -> Vec<u8> {
    let mut builder = tar::Builder::new(Vec::new());
    for (name, data, kind, link, mode) in members {
        let mut header = tar::Header::new_gnu();
        {
            let gnu = header.as_gnu_mut().unwrap();
            gnu.name[..name.len()].copy_from_slice(name.as_bytes());
            gnu.linkname[..link.len()].copy_from_slice(link.as_bytes());
        }
        header.set_entry_type(tar::EntryType::new(*kind));
        header.set_size(data.len() as u64);
        header.set_mode(*mode);
        header.set_cksum();
        builder.append(&header, *data).unwrap();
    }
    let tarred = builder.into_inner().unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    std::io::Write::write_all(&mut gz, &tarred).unwrap();
    gz.finish().unwrap()
}
fn sha(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

#[test]
fn downloads_are_checked_unpacked_and_refused_when_they_do_not_match() {
    let t = tmp();
    let base = t.path().join("github");
    std::fs::create_dir_all(&base).unwrap();
    let served = t.path().join("served");
    let host = served.join("downloads.example.com");
    std::fs::create_dir_all(&host).unwrap();
    let good = archive(&[("tool-1.0/README.md", b"URL-SOURCE-TEXT\n", b'0', "", 0o644), ("tool-1.0/bin/tool", b"\x7fELF-binary\x00\x01", b'0', "", 0o755)]);
    std::fs::write(host.join("tool.tar.gz"), &good).unwrap();
    std::fs::write(host.join("linked.tar.gz"), archive(&[("t/README.md", b"x\n", b'0', "", 0o644), ("t/evil", b"", b'2', "/etc/hosts", 0o644)])).unwrap();
    std::fs::write(host.join("escape.tar.gz"), archive(&[("../README.md", b"x\n", b'0', "", 0o644)])).unwrap();
    let (files_base, _asked) = http::files(served.clone(), BTreeMap::from([("/downloads.example.com/moved.tar.gz".to_string(), "http://insecure.example.com/tool.tar.gz".to_string())]));
    let (d, capture) = daemon(t.path(), &base, &[("OVERSEER_TEST_URL_BASE", &files_base)]);
    let recipe_for = |url: &str, digest: &str, extra: &str| format!("[sources.tool]\nurl = \"https://downloads.example.com/{url}\"\nsha256 = \"{digest}\"\nunpack = \"tar.gz\"\n{extra}\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"tool\"\nfile = \"README.md\"\n");
    let folder = recipe(&t.path().join("mod"), &recipe_for("tool.tar.gz", &sha(&good), "include = [\"bin/tool\"]"), &[]);
    let p = preview(&d, &folder).unwrap();
    assert_eq!(paths(&p), vec![".sources.lock", ".sources/tool/README.md", ".sources/tool/bin/tool", "mod.toml"], "{p}");
    assert_eq!(p["version"]["sources"]["tool"]["sha256"], sha(&good));
    install_and_bind(&d, &p);
    assert!(launch_text(&d, t.path(), &capture, 0).contains("URL-SOURCE-TEXT"));
    // Refused, with nothing installed: a wrong checksum, a redirect to HTTP, links and escapes.
    let before = d.call("mods.list", json!({}))["installed"].as_array().unwrap().len();
    for (url, digest, why) in [("tool.tar.gz", "0".repeat(64), "SHA-256"), ("moved.tar.gz", sha(&good), "not HTTPS"),
        ("linked.tar.gz", sha(&std::fs::read(host.join("linked.tar.gz")).unwrap()), "link"),
        ("escape.tar.gz", sha(&std::fs::read(host.join("escape.tar.gz")).unwrap()), "escapes")] {
        recipe(&t.path().join("mod"), &recipe_for(url, &digest, ""), &[]);
        let e = preview(&d, &folder).unwrap_err();
        assert!(e.contains(why), "{url}: {e}");
    }
    assert_eq!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().len(), before);
    // A source for another platform: its steps sit out, the rest of the mod applies.
    let other = if cfg!(target_arch = "aarch64") { "macos-x64" } else { "macos-arm64" };
    let folder2 = recipe(&t.path().join("mod2"), &format!("[sources.native]\nurl = \"https://downloads.example.com/absent.tar.gz\"\nsha256 = \"{}\"\nunpack = \"tar.gz\"\nplatform = \"{other}\"\n\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"native\"\nfile = \"README.md\"\n\n[[hooks.turn]]\naction = \"add_text\"\nfile = \"own.md\"\n", "1".repeat(64)), &[("own.md", "OWN-TEXT-APPLIES\n")]);
    std::fs::write(t.path().join("mod2/mod.toml"), std::fs::read_to_string(t.path().join("mod2/mod.toml")).unwrap().replace("recipe-fixture", "recipe-native")).unwrap();
    let p2 = preview(&d, &folder2).unwrap();
    assert_eq!(p2["version"]["sources"]["native"]["unavailable"], true, "{p2}");
    install_and_bind(&d, &p2);
    let text = launch_text(&d, t.path(), &capture, 1);
    assert!(text.contains("OWN-TEXT-APPLIES") && text.contains("URL-SOURCE-TEXT"), "{text}");
}

#[test]
fn refused_sources_name_the_reason_and_an_installed_mod_works_with_the_sources_gone() {
    let t = tmp();
    let base = t.path().join("github");
    let c1 = upstream(&base, "up/repo", &[("rules/a.md", "OFFLINE-TEXT\n"), ("big.md", &"x".repeat(40 * 1024))]);
    let dir = base.join("up/repo.git");
    std::os::unix::fs::symlink("/etc/hosts", dir.join("rules/link.md")).unwrap();
    let c2 = upstream(&base, "up/repo", &[]);
    let (d, capture) = daemon(t.path(), &base, &[]);
    let step = |file: &str| format!("\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"up\"\nfile = \"{file}\"\n");
    let folder = t.path().join("mod");
    for (commit, file, why) in [("0".repeat(40), "rules/a.md", "source up"), (c2.clone(), "rules/link.md", "symlink"), (c2.clone(), "big.md", "text")] {
        recipe(&folder, &format!("[sources.up]\ngithub = \"up/repo\"\ncommit = \"{commit}\"\n{}", step(file)), &[]);
        let e = preview(&d, &folder.display().to_string()).unwrap_err();
        assert!(e.contains(why), "{file}: {e}");
    }
    recipe(&folder, &format!("[sources.up]\ngithub = \"up/repo\"\ncommit = \"{c1}\"\n{}", step("rules/a.md")), &[]);
    let p = preview(&d, &folder.display().to_string()).unwrap();
    install_and_bind(&d, &p);
    // The stand-ins go away: a new preview fails cleanly, and the installed mod still delivers.
    std::fs::rename(&base, t.path().join("gone")).unwrap();
    let e = preview(&d, &folder.display().to_string()).unwrap_err();
    assert!(e.contains("source up"), "{e}");
    assert!(launch_text(&d, t.path(), &capture, 0).contains("OFFLINE-TEXT"));
}

const TOKEN: &str = "gho_fixtureLoginForRecipeSources0123456";

#[test]
fn a_private_source_is_read_with_the_login_and_the_login_goes_nowhere_else() {
    let t = tmp();
    let served = t.path().join("served");
    upstream(&served, "owner/private", &[("rules/p.md", "PRIVATE-SOURCE-TEXT\n")]);
    let work = served.join("owner/private.git");
    let commit = git(&work, &["rev-parse", "HEAD"]);
    let bare = served.join("owner/private-bare.git");
    git(&served, &["clone", "-q", "--bare", work.to_str().unwrap(), bare.to_str().unwrap()]);
    std::fs::rename(&work, served.join("owner/work")).unwrap();
    std::fs::rename(&bare, &work).unwrap();
    let (base, seen) = http::git(served.clone(), TOKEN);
    let gh = t.path().join("gh");
    std::fs::write(&gh, format!("#!/bin/sh\n[ \"$1 $2\" = \"auth token\" ] || exit 1\necho {TOKEN}\n")).unwrap();
    std::fs::set_permissions(&gh, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let folder = recipe(&t.path().join("mod"), &format!("[sources.p]\ngithub = \"owner/private\"\ncommit = \"{commit}\"\n\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"p\"\nfile = \"rules/p.md\"\n"), &[]);
    let base_path = PathBuf::from(&base);
    {
        let (d, _) = daemon(t.path(), &base_path, &[]);
        let e = preview(&d, &folder).unwrap_err();
        assert!(e.contains("gh auth login"), "{e}");
    }
    let (d, capture) = daemon(t.path(), &base_path, &[("OVERSEER_TEST_GH", gh.to_str().unwrap())]);
    let p = preview(&d, &folder).unwrap();
    install_and_bind(&d, &p);
    assert!(seen.lock().unwrap().iter().any(|ok| *ok));
    let launch = launch_text(&d, t.path(), &capture, 0);
    assert!(launch.contains("PRIVATE-SOURCE-TEXT") && !launch.contains(TOKEN));
    let mut stack = vec![d.home.path().to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() { stack.push(path); continue; }
            let bytes = std::fs::read(&path).unwrap_or_default();
            assert!(!bytes.windows(TOKEN.len()).any(|w| w == TOKEN.as_bytes()), "the login is in {}", path.display());
        }
    }
}
