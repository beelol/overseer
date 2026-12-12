//! Skill versions on the REAL Claude Code CLI against the synthetic Messages API
//! (fixtures/fake-anthropic/server.js): a throwaway config folder and a fake key, so no account is
//! read and no paid turn exists. Skipped when no `claude` is on PATH.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

fn real_claude() -> Option<PathBuf> {
    let path = std::env::var("PATH").ok()?;
    path.split(':')
        .map(|d| Path::new(d).join("claude"))
        .find(|p| p.is_file())
}

struct Fake {
    child: Child,
    url: String,
    log: PathBuf,
}
impl Drop for Fake {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn fake_api(dir: &Path, script: Value) -> Fake {
    let log = dir.join("api.jsonl");
    let mut child = Command::new("node")
        .arg(repo_root().join("fixtures/fake-anthropic/server.js"))
        .arg("0")
        .env("FAKE_ANTHROPIC_SCRIPT", script.to_string())
        .env("FAKE_ANTHROPIC_LOG", &log)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let port = line.trim().strip_prefix("listening ").unwrap().to_string();
    Fake {
        child,
        url: format!("http://127.0.0.1:{port}"),
        log,
    }
}
/// The main-conversation request bodies since `from`.
fn bodies(fake: &Fake, from: usize) -> (usize, Vec<String>) {
    let rows: Vec<Value> = std::fs::read_to_string(&fake.log)
        .unwrap_or_default()
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let main = rows
        .iter()
        .skip(from)
        .filter(|r| r["body"]["tools"].as_array().is_some_and(|t| !t.is_empty()))
        .map(|r| r["body"].to_string())
        .collect();
    (rows.len(), main)
}

fn daemon(t: &tempfile::TempDir, claude: &Path, fake: &Fake) -> Daemon {
    // The test's folder and the daemon's own data folder (Overseer's served config) are both in /tmp.
    let root = t.path().to_path_buf();
    let temp = "/tmp";
    let wrapper = repo_root().join("fixtures/fake-anthropic/claude-wrapper.sh");
    Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("FAKE_CLAUDE_BIN", claude.to_str().unwrap()),
        ("FAKE_CLAUDE_URL", &fake.url),
        // The config folder Overseer launches with (the account's own, or Overseer's served one).
        ("FAKE_CLAUDE_CONFIG", "from-launch"),
        ("FAKE_CLAUDE_ROOT", temp),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG,FAKE_CLAUDE_ROOT",
        ),
        (
            "OVERSEER_TEST_SYSTEM_HOME",
            root.join("sys").to_str().unwrap(),
        ),
    ])
}

fn settle(d: &Daemon, run: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        let r = d.run(run);
        if !["queued", "starting", "running"].contains(&r["status"].as_str().unwrap_or("")) {
            return r;
        }
        assert!(Instant::now() < deadline, "agent did not settle: {r}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn skill(root: &Path, name: &str, body: &str) {
    std::fs::create_dir_all(root.join(name)).unwrap();
    std::fs::write(
        root.join(name).join("SKILL.md"),
        format!("---\nname: {name}\ndescription: Fixture skill {name}.\n---\n{body}\n"),
    )
    .unwrap();
}

fn hello_bundle(dir: &Path) -> PathBuf {
    use sha2::{Digest, Sha256};
    let body = "---\nname: hello-skill\ndescription: Says the fixture greeting.\n---\nHELLO-OWN\n";
    std::fs::create_dir_all(dir.join("skills/hello-skill")).unwrap();
    std::fs::write(dir.join("skills/hello-skill/SKILL.md"), body).unwrap();
    let pin = format!("{:x}", Sha256::digest(body.as_bytes()));
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 1\nid = \"hello-skills\"\nname = \"Hello skills\"\nversion = \"1\"\nsummary = \"Fixture: one skill.\"\nsource = \"fixture\"\n\n[skills.files]\n'skills/hello-skill/SKILL.md' = '{pin}'\n\n[[skills.entries]]\nname = 'hello-skill'\nentrypoint = 'skills/hello-skill/SKILL.md'\n")).unwrap();
    std::fs::canonicalize(dir).unwrap()
}

/// The uses recorded for `skill`, in order: (set, use, version).
fn uses(d: &Daemon, skill: &str) -> Vec<(String, String)> {
    let dir = d.home.path().join("evals/skills").join(skill);
    let mut out = vec![];
    let mut sets: Vec<_> = std::fs::read_dir(&dir)
        .map(|r| r.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    sets.sort();
    for set in sets {
        let mut files: Vec<_> = std::fs::read_dir(&set)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        files.sort();
        out.extend(
            files
                .into_iter()
                .map(|f| (set.file_name().unwrap().to_string_lossy().to_string(), f)),
        );
    }
    out
}

#[test]
fn a_mod_skill_rotates_through_its_versions_one_use_at_a_time() {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke = json!({"tool": {"name": "Skill", "input": {"skill": "hello-skills:hello-skill"}}});
    let fake = fake_api(
        t.path(),
        json!([invoke, {"text": "One."}, invoke, {"text": "Two."}, invoke, {"text": "Three."}]),
    );
    let d = daemon(&t, &claude, &fake);
    let source = hello_bundle(&t.path().join("hello-skills"));
    let preview = d.call(
        "mods.preview",
        json!({"source": source, "operation": "install"}),
    );
    let v = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    let list = d.call("mods.list", json!({}));
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": {"mod_id": v["id"], "version": v["version"],
        "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
    let added = d.call(
        "mods.skills.versions.add",
        json!({"skill": "hello-skill", "text": "---\nname: hello-skill\n---\nHELLO-SECOND\n"}),
    );
    assert_eq!(
        (added["count"].as_u64(), added["next"].as_str()),
        (Some(2), Some("own"))
    );
    let r = repo(&t.path().join("repo"));
    let mut seen = 0;
    let mut served = vec![];
    for title in ["first", "second", "third"] {
        let run = run_id(&d.call(
            "task.create",
            json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "hello",
            "title": title, "workspace_mode": "worktree", "permission_mode": "acceptEdits"}),
        ));
        settle(&d, &run);
        let (next, main) = bodies(&fake, seen);
        seen = next;
        assert!(
            main.first()
                .is_some_and(|b| b.contains("hello-skills:hello-skill")),
            "listed under its one name"
        );
        served.push(if main.iter().any(|b| b.contains("HELLO-SECOND")) {
            "second"
        } else if main.iter().any(|b| b.contains("HELLO-OWN")) {
            "own"
        } else {
            "none"
        });
    }
    assert_eq!(served, ["own", "second", "own"]);
    assert_eq!(
        uses(&d, "hello-skill"),
        [
            ("set-01".into(), "1-own.json".into()),
            ("set-01".into(), "2-v2.json".into()),
            ("set-02".into(), "1-own.json".into())
        ]
    );
    let read = |p: &str| -> Value {
        serde_json::from_slice(&std::fs::read(d.home.path().join(p)).unwrap()).unwrap()
    };
    let used = read("evals/skills/hello-skill/set-01/2-v2.json");
    assert_eq!(
        (
            used["index"].as_u64(),
            used["count"].as_u64(),
            used["version"].as_str()
        ),
        (Some(1), Some(2), Some("v2"))
    );
    let result = &used["result"];
    assert_eq!(result["outcome"], "finished", "{used}");
    assert!(
        result["duration_ms"].as_i64().is_some_and(|ms| ms >= 0),
        "{used}"
    );
    assert!(
        result["usage"][0]["usage"]["output_tokens"].is_u64(),
        "Claude Code's own usage report: {used}"
    );
    assert_eq!(result["final_status"], "Two.", "{used}");
    assert!(
        result.get("files_changed").is_none(),
        "no file was changed, so none is listed: {used}"
    );
    assert_eq!(
        read("skill-versions/hello-skill/versions.json"),
        json!({"last_index": 0, "count": 2, "versions": [{"name": "own .md", "file": "SKILL.md"}, {"name": "v2", "file": "v2.md"}]})
    );
}

#[test]
fn the_owners_own_skill_is_served_with_versions_and_nothing_else_changes() {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke = json!({"tool": {"name": "Skill", "input": {"skill": "own-skill"}}});
    let fake = fake_api(
        t.path(),
        json!([invoke, {"text": "One."}, invoke, {"text": "Two."}, {"text": "Off."}]),
    );
    let d = daemon(&t, &claude, &fake);
    let account = t.path().join("sys/.claude");
    skill(&account.join("skills"), "own-skill", "OWN-TEXT");
    skill(&account.join("skills"), "other-skill", "OTHER-TEXT");
    std::fs::write(account.join("CLAUDE.md"), "OWNER-RULES-TEXT\n").unwrap();
    let before = std::fs::read(account.join("skills/own-skill/SKILL.md")).unwrap();
    d.call(
        "mods.skills.versions.add",
        json!({"skill": "own-skill", "text": "OWN-SECOND"}),
    );
    let r = repo(&t.path().join("repo"));
    let task = |title: &str| {
        json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "go",
        "title": title, "workspace_mode": "worktree", "permission_mode": "acceptEdits"})
    };
    let mut seen = 0;
    let mut served = vec![];
    for title in ["first", "second"] {
        let run = run_id(&d.call("task.create", task(title)));
        settle(&d, &run);
        let (next, main) = bodies(&fake, seen);
        seen = next;
        let first = main.first().unwrap();
        assert!(
            first.contains("own-skill") && first.contains("other-skill"),
            "every own skill is listed under its name"
        );
        assert!(
            first.contains("OWNER-RULES-TEXT"),
            "the account's CLAUDE.md still loads"
        );
        served.push(if main.iter().any(|b| b.contains("OWN-SECOND")) {
            "second"
        } else if main.iter().any(|b| b.contains("OWN-TEXT")) {
            "own"
        } else {
            "none"
        });
    }
    assert_eq!(served, ["own", "second"]);
    assert_eq!(uses(&d, "own-skill").len(), 2);
    assert_eq!(
        std::fs::read(account.join("skills/own-skill/SKILL.md")).unwrap(),
        before,
        "the owner's skill is never written"
    );

    // Claude Code settings off: the owner's own skills are neither listed nor sent.
    let list = d.call("mods.list", json!({}));
    let row = list["builtin"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "claude-settings")
        .unwrap()
        .clone();
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": {"id": "builtin-claude-settings-all-agents",
        "mod_id": "claude-settings", "version": "1", "fingerprint": row["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": false}}));
    let run = run_id(&d.call("task.create", task("off")));
    settle(&d, &run);
    let (_, main) = bodies(&fake, seen);
    assert!(
        main.iter()
            .all(|b| !b.contains("own-skill") && !b.contains("other-skill")),
        "off: not listed"
    );
    assert_eq!(uses(&d, "own-skill").len(), 2, "off: no use recorded");
}
