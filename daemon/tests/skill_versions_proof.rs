//! Skill versions alternate exactly: across daemon restarts and crashes, back-to-back uses, agents
//! running at once, long runs with versions added and removed, mixed tools and agents moved to
//! another account or tool. The REAL Claude Code CLI runs against the synthetic Messages API
//! (fixtures/fake-anthropic) with a throwaway config folder; Codex, OpenCode and Antigravity run
//! through their fixtures, and the installed Codex against a loopback Responses mock. No account,
//! no paid turn. Every test checks the served sequence, by the served digest in each use file.
mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;
use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const SKILL: &str = "hello-skill";
/// Version bodies in serving order: index 0 is the skill's own SKILL.md.
const BODIES: [&str; 5] = [
    "BODY-OWN",
    "BODY-TWO",
    "BODY-THREE",
    "BODY-FOUR",
    "BODY-FIVE",
];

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
fn fake_api(dir: &Path, script: Value, per_conversation: bool) -> Fake {
    let log = dir.join("api.jsonl");
    let mut child = Command::new("node")
        .arg(repo_root().join("fixtures/fake-anthropic/server.js"))
        .arg("0")
        .env("FAKE_ANTHROPIC_SCRIPT", script.to_string())
        .env("FAKE_ANTHROPIC_LOG", &log)
        .env(
            "FAKE_ANTHROPIC_PER_CONVERSATION",
            if per_conversation { "1" } else { "0" },
        )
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
/// The main-conversation request bodies so far, in order.
fn main_bodies(fake: &Fake) -> Vec<String> {
    let log = std::fs::read_to_string(&fake.log).unwrap_or_default();
    let rows = log.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok());
    rows.filter(|r| r["body"]["tools"].as_array().is_some_and(|t| !t.is_empty()))
        .map(|r| r["body"].to_string())
        .collect()
}
fn main_requests(fake: &Fake) -> usize {
    main_bodies(fake).len()
}

fn claude_daemon(t: &tempfile::TempDir, claude: &Path, fake: &Fake) -> Daemon {
    let wrapper = repo_root().join("fixtures/fake-anthropic/claude-wrapper.sh");
    Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("FAKE_CLAUDE_BIN", claude.to_str().unwrap()),
        ("FAKE_CLAUDE_URL", &fake.url),
        ("FAKE_CLAUDE_CONFIG", "from-launch"),
        ("FAKE_CLAUDE_ROOT", "/tmp"),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG,FAKE_CLAUDE_ROOT",
        ),
        (
            "OVERSEER_TEST_SYSTEM_HOME",
            t.path().join("sys").to_str().unwrap(),
        ),
    ])
}

/// A mod with the one skill, its own body BODY-OWN, installed and on for every agent.
fn install_skill_mod(d: &Daemon, dir: &Path) {
    let body = format!(
        "---\nname: {SKILL}\ndescription: Says the fixture greeting.\n---\n{}\n",
        BODIES[0]
    );
    std::fs::create_dir_all(dir.join("skills").join(SKILL)).unwrap();
    std::fs::write(dir.join("skills").join(SKILL).join("SKILL.md"), &body).unwrap();
    let pin = format!("{:x}", Sha256::digest(body.as_bytes()));
    std::fs::write(dir.join("mod.toml"), format!("schema_version = 1\nid = \"hello-skills\"\nname = \"Hello skills\"\nversion = \"1\"\nsummary = \"Fixture: one skill.\"\nsource = \"fixture\"\n\n[skills.files]\n'skills/{SKILL}/SKILL.md' = '{pin}'\n\n[[skills.entries]]\nname = '{SKILL}'\nentrypoint = 'skills/{SKILL}/SKILL.md'\n")).unwrap();
    let source = std::fs::canonicalize(dir).unwrap();
    let preview = d.call(
        "mods.preview",
        json!({"source": source, "operation": "install"}),
    );
    let v = d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone();
    let list = d.call("mods.list", json!({}));
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": {"mod_id": v["id"], "version": v["version"],
        "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": true}}));
}

/// Adds versions with the given bodies; returns versions.json's count.
fn add_versions(d: &Daemon, bodies: &[&str]) -> u64 {
    let mut count = 0;
    for b in bodies {
        count = d.call(
            "mods.skills.versions.add",
            json!({"skill": SKILL, "text": format!("---\nname: {SKILL}\n---\n{b}\n")}),
        )["count"]
            .as_u64()
            .unwrap();
    }
    count
}

fn digest(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.trim().as_bytes()))
}

/// Every use file of the skill, in the order the uses happened.
fn use_rows(d: &Daemon) -> Vec<Value> {
    let dir = d.home.path().join("evals/skills").join(SKILL);
    let mut rows: Vec<Value> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .flat_map(|set| std::fs::read_dir(set.path()).unwrap().flatten())
        .filter(|f| f.path().extension().is_some_and(|x| x == "json"))
        .map(|f| serde_json::from_slice(&std::fs::read(f.path()).unwrap()).unwrap())
        .collect();
    rows.sort_by_key(|r| (r["used_ms"].as_i64(), r["set"].as_u64(), r["use"].as_u64()));
    rows
}

/// The served sequence: each use's served digest as the body it is the digest of.
fn served(d: &Daemon) -> Vec<String> {
    use_rows(d)
        .iter()
        .map(|r| {
            let got = r["served_digest"].as_str().unwrap_or("none");
            BODIES
                .iter()
                .find(|b| digest(b) == got)
                .map(|b| b.to_string())
                .unwrap_or_else(|| format!("unknown {got}"))
        })
        .collect()
}

/// The bodies the rotation names for `n` uses from index `from` over the first `count` versions.
fn rotation(from: usize, count: usize, n: usize) -> Vec<String> {
    (0..n)
        .map(|k| BODIES[(from + k) % count].to_string())
        .collect()
}

fn agent(d: &Daemon, repo: &Path, harness: &str, title: &str) -> String {
    let mut task = json!({"repo": repo, "harness": harness, "prompt": "go", "title": title, "workspace_mode": "worktree"});
    match harness {
        "claude" => {
            task["model"] = json!("claude-haiku-4-5");
            task["permission_mode"] = json!("acceptEdits");
        }
        "codex-app" => {
            task["model"] = json!("fixture");
            task["sandbox"] = json!("read_only");
            task["approval_policy"] = json!("never");
        }
        // agy's recorded prompt; the replay sends agy's recorded read of the served skill first.
        "antigravity" => {
            task["profile_id"] = json!("system-antigravity");
            task["prompt"] = json!("Create b.txt containing the single letter b. Nothing else.");
            task["permission_mode"] = json!("acceptEdits");
        }
        // OpenCode's server, as local models run it: the fixture's script loads the skill.
        "opencode-serve" => {
            task["prompt"] = json!(format!("skill {SKILL}; say Used."));
            task["permission_mode"] = json!("auto");
        }
        _ => {
            task["profile_id"] = json!("system-opencode");
            task["model"] = json!("fixture/model");
        }
    }
    run_id(&d.call("task.create", task))
}

fn ended(d: &Daemon, run: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let r = d.run(run);
        if !["queued", "starting", "running", "waiting_for_user"]
            .contains(&r["status"].as_str().unwrap_or(""))
        {
            return r;
        }
        assert!(Instant::now() < deadline, "agent did not end: {r}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn wait_for(what: &str, secs: u64, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Restarts the daemon, set to SIGKILL itself at `crash` when given.
fn restart(d: &mut Daemon, crash: Option<&str>) {
    d.env.retain(|(k, _)| k != "OVERSEER_TEST_SKILL_CRASH");
    if let Some(point) = crash {
        d.env
            .push(("OVERSEER_TEST_SKILL_CRASH".into(), point.into()));
    }
    d.spawn();
}

/// Waits for the daemon to kill itself at its crash point.
fn crashed(d: &mut Daemon) {
    let mut child = d.child.take().expect("daemon running");
    let deadline = Instant::now() + Duration::from_secs(60);
    while child.try_wait().unwrap().is_none() {
        assert!(
            Instant::now() < deadline,
            "the daemon never reached its crash point"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Turns still holding a version, from the daemon's store.
fn holds(d: &Daemon) -> usize {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.query_row("SELECT COUNT(*) FROM skill_version_holds", [], |r| r.get(0)).unwrap()
}

#[test]
fn teardown_at_every_point_keeps_the_rotation_exact() {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke =
        json!({"tool": {"name": "Skill", "input": {"skill": format!("hello-skills:{SKILL}")}}});
    let slow_invoke = json!({"tool": {"name": "Skill", "input": {"skill": format!("hello-skills:{SKILL}")}}, "delay_ms": 6000});
    let text = |n: usize| json!({"text": format!("Done {n}.")});
    let slow_text = |n: usize| json!({"text": format!("Done {n}."), "delay_ms": 6000});
    // One reply pair per agent that reaches the API, in order (agent 4 never launches).
    let script = json!([
        invoke,
        text(1),
        invoke,
        text(2),
        invoke,
        text(3),
        invoke,
        text(5),
        invoke,
        text(6),
        invoke,
        slow_text(7),
        slow_invoke,
        text(8),
        invoke,
        slow_text(9),
        slow_invoke,
        text(10),
        invoke,
        text(11),
        invoke,
        text(12)
    ]);
    let fake = fake_api(t.path(), script, false);
    let mut d = claude_daemon(&t, &claude, &fake);
    install_skill_mod(&d, &t.path().join("mod"));
    assert_eq!(add_versions(&d, &BODIES[1..3]), 3);
    let r = repo(&t.path().join("repo"));
    let uses = |d: &Daemon| use_rows(d).len();

    // 1. A plain use.
    let a1 = agent(&d, &r, "claude", "a1");
    ended(&d, &a1);
    // 2. SIGKILL before a use.
    d.kill9();
    restart(&mut d, None);
    let a2 = agent(&d, &r, "claude", "a2");
    ended(&d, &a2);
    // 3. A clean stop before a use.
    d.shutdown();
    restart(&mut d, None);
    let a3 = agent(&d, &r, "claude", "a3");
    ended(&d, &a3);
    // 4. SIGKILL after a turn is given its version, before versions.json moves: never launched.
    d.shutdown();
    restart(&mut d, Some("after_hold"));
    let _ = d.try_call(
        "task.create",
        json!({"repo": r, "harness": "claude", "model": "claude-haiku-4-5", "prompt": "go",
        "title": "a4", "workspace_mode": "worktree", "permission_mode": "acceptEdits"}),
    );
    crashed(&mut d);
    restart(&mut d, None);
    let a4 = d
        .runs()
        .into_iter()
        .find(|run| run["title"] == "a4")
        .map(|run| run["id"].as_str().unwrap().to_string());
    if let Some(a4) = &a4 {
        ended(&d, a4);
    }
    wait_for("agent 4's hold to be given back", 30, || holds(&d) == 0);
    // 5. A plain use after it.
    let a5 = agent(&d, &r, "claude", "a5");
    ended(&d, &a5);
    // 6. SIGKILL right after the use is written, before the turn's hold records it.
    d.shutdown();
    restart(&mut d, Some("after_use"));
    let a6 = agent(&d, &r, "claude", "a6");
    crashed(&mut d);
    restart(&mut d, None);
    ended(&d, &a6);
    // 7. SIGKILL mid-turn, after the use.
    let a7 = agent(&d, &r, "claude", "a7");
    wait_for("agent 7's use", 60, || uses(&d) == 6);
    d.kill9();
    restart(&mut d, None);
    ended(&d, &a7);
    // 8. SIGKILL mid-turn, before the use.
    let before = main_requests(&fake);
    let a8 = agent(&d, &r, "claude", "a8");
    wait_for("agent 8's first request", 60, || {
        main_requests(&fake) > before
    });
    d.kill9();
    restart(&mut d, None);
    ended(&d, &a8);
    // 9. A clean stop mid-turn, after the use.
    let a9 = agent(&d, &r, "claude", "a9");
    wait_for("agent 9's use", 60, || uses(&d) == 8);
    d.shutdown();
    restart(&mut d, None);
    ended(&d, &a9);
    // 10. A clean stop mid-turn, before the use.
    let before = main_requests(&fake);
    let a10 = agent(&d, &r, "claude", "a10");
    wait_for("agent 10's first request", 60, || {
        main_requests(&fake) > before
    });
    d.shutdown();
    restart(&mut d, None);
    ended(&d, &a10);
    // 11, 12. Plain uses after all of it.
    let mut order = vec![a1, a2, a3, a5, a6, a7, a8, a9, a10];
    for title in ["a11", "a12"] {
        let run = agent(&d, &r, "claude", title);
        ended(&d, &run);
        order.push(run);
    }

    let want = rotation(0, 3, 11);
    assert_eq!(
        served(&d),
        want,
        "the served sequence continues exactly: no repeat, no skip"
    );
    let rows = use_rows(&d);
    let runs: Vec<&str> = rows
        .iter()
        .map(|r| r["agent"]["run_id"].as_str().unwrap())
        .collect();
    assert_eq!(runs, order, "one use per agent, in order");
    if let Some(a4) = &a4 {
        assert!(
            !runs.contains(&a4.as_str()),
            "the agent that never launched has no use"
        );
    }
    for row in &rows {
        assert_eq!(
            row["result"]["outcome"], "finished",
            "every use settled from its run's record: {row}"
        );
    }
    assert_eq!(holds(&d), 0, "no turn still holds a version");
    // Claude Code lists the one skill under its one name, and each use gets its turn's result as
    // Claude Code reported it.
    let first = &main_bodies(&fake)[0];
    assert!(first.contains(&format!("hello-skills:{SKILL}")) && !first.contains("BODY-TWO"));
    let result = &rows[0]["result"];
    assert!(result["duration_ms"].as_i64().is_some_and(|ms| ms >= 0), "{result}");
    assert!(result["usage"][0]["usage"]["output_tokens"].is_u64(), "Claude Code's own usage report: {result}");
    assert_eq!(result["final_status"], "Done 1.", "{result}");
    assert!(result.get("files_changed").is_none(), "no file was changed, so none is listed: {result}");
    let record: Value = serde_json::from_slice(
        &std::fs::read(d.home.path().join("skill-versions").join(SKILL).join("versions.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(
        record,
        json!({"last_index": 1, "count": 3, "versions": [{"name": "own .md", "file": "SKILL.md"},
            {"name": "v2", "file": "v2.md"}, {"name": "v3", "file": "v3.md"}]}),
        "versions.json holds the rotation and nothing else"
    );
    eprintln!(
        "TEARDOWN_SEQUENCE {}",
        serde_json::to_string(&served(&d)).unwrap()
    );
}

#[test]
fn back_to_back_uses_inside_claudes_refresh_window_alternate() {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke = json!({"tool": {"name": "Skill", "input": {"skill": SKILL}}});
    let fake = fake_api(t.path(), json!([invoke, {"text": "Done."}]), true);
    let d = claude_daemon(&t, &claude, &fake);
    // The owner's own skill: before this change every agent of the account shared one served folder.
    let account = t.path().join("sys/.claude");
    for (name, body) in [(SKILL, BODIES[0]), ("other-skill", "OTHER-TEXT")] {
        std::fs::create_dir_all(account.join("skills").join(name)).unwrap();
        let text = format!("---\nname: {name}\ndescription: Fixture.\n---\n{body}\n");
        std::fs::write(account.join("skills").join(name).join("SKILL.md"), text).unwrap();
    }
    std::fs::write(account.join("CLAUDE.md"), "OWNER-RULES-TEXT\n").unwrap();
    let own_file = account.join("skills").join(SKILL).join("SKILL.md");
    let before = std::fs::read(&own_file).unwrap();
    assert_eq!(add_versions(&d, &BODIES[1..3]), 3);
    let r = repo(&t.path().join("repo"));
    // Each next agent starts the moment the previous one's use is recorded.
    let mut runs = vec![];
    for n in 0..6 {
        runs.push(agent(&d, &r, "claude", &format!("b{n}")));
        wait_for("the use", 60, || use_rows(&d).len() == n + 1);
    }
    for run in &runs {
        ended(&d, run);
    }
    let rows = use_rows(&d);
    let gaps: Vec<i64> = rows
        .windows(2)
        .map(|w| w[1]["used_ms"].as_i64().unwrap() - w[0]["used_ms"].as_i64().unwrap())
        .collect();
    eprintln!("BACK_TO_BACK_GAPS_MS {gaps:?}");
    assert_eq!(served(&d), rotation(0, 3, 6));
    assert!(
        gaps.iter().all(|g| *g < 4000),
        "every use came inside Claude Code's ~4 s refresh window: {gaps:?}"
    );
    let dirs: Vec<String> = rows
        .iter()
        .map(|r| r["agent"]["run_id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(dirs, runs, "one use per agent");
    let first = &main_bodies(&fake)[0];
    assert!(first.contains(SKILL) && first.contains("other-skill"), "every own skill is listed under its name");
    assert!(first.contains("OWNER-RULES-TEXT"), "the account's CLAUDE.md still loads");
    assert_eq!(std::fs::read(&own_file).unwrap(), before, "the owner's skill is never written");

    // Claude Code settings off: the owner's own skills are neither listed nor sent.
    let list = d.call("mods.list", json!({}));
    let row = list["builtin"].as_array().unwrap().iter().find(|r| r["id"] == "claude-settings").unwrap().clone();
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": {"id": "builtin-claude-settings-all-agents",
        "mod_id": "claude-settings", "version": "1", "fingerprint": row["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": false}}));
    let seen = main_requests(&fake);
    ended(&d, &agent(&d, &r, "claude", "off"));
    let first = &main_bodies(&fake)[seen];
    assert!(!first.contains(SKILL) && !first.contains("other-skill"), "off: not listed");
    assert_eq!(use_rows(&d).len(), 6, "off: no use recorded");
}

/// `n` Claude agents start at once; each must get a different version and one use each.
fn at_once(n: usize, versions: usize) {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke =
        json!({"tool": {"name": "Skill", "input": {"skill": format!("hello-skills:{SKILL}")}}});
    let fake = fake_api(
        t.path(),
        json!([invoke, {"text": "Done.", "delay_ms": 1500}]),
        true,
    );
    let d = claude_daemon(&t, &claude, &fake);
    install_skill_mod(&d, &t.path().join("mod"));
    assert_eq!(add_versions(&d, &BODIES[1..versions]), versions as u64);
    let r = repo(&t.path().join("repo"));
    for round in 0..2 {
        let runs: Vec<String> = (0..n)
            .map(|k| agent(&d, &r, "claude", &format!("r{round}-{k}")))
            .collect();
        for run in &runs {
            let state = ended(&d, run);
            assert_eq!(state["status"], "completed", "{state}");
        }
        let rows = use_rows(&d);
        assert_eq!(
            rows.len(),
            n * (round + 1),
            "one use per agent: nothing lost or counted twice"
        );
        let this: Vec<&Value> = rows
            .iter()
            .filter(|r| runs.iter().any(|run| r["agent"]["run_id"] == run.as_str()))
            .collect();
        assert_eq!(this.len(), n);
        let mut got: Vec<String> = this
            .iter()
            .map(|r| r["served_digest"].as_str().unwrap().to_string())
            .collect();
        got.sort();
        got.dedup();
        assert_eq!(
            got.len(),
            n,
            "round {round}: each agent got a different version"
        );
    }
    let all = served(&d);
    let mut sorted = all.clone();
    sorted.sort();
    let mut want = rotation(0, versions, 2 * n);
    want.sort();
    assert_eq!(
        sorted, want,
        "across both rounds, every version as often as the rotation names it"
    );
    let described = d.call("mods.skills.versions.get", json!({"skill": SKILL}));
    eprintln!("AT_ONCE_{n} sets={} sequence={all:?}", described["sets"]);
    assert_eq!(holds(&d), 0);
}

#[test]
fn two_agents_at_once_get_different_versions() {
    at_once(2, 3);
}

#[test]
fn five_agents_at_once_get_different_versions() {
    at_once(5, 5);
}

#[test]
fn a_long_run_with_versions_added_and_removed_matches_the_rotation() {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke =
        json!({"tool": {"name": "Skill", "input": {"skill": format!("hello-skills:{SKILL}")}}});
    let fake = fake_api(t.path(), json!([invoke, {"text": "Done."}]), true);
    let d = claude_daemon(&t, &claude, &fake);
    install_skill_mod(&d, &t.path().join("mod"));
    add_versions(&d, &BODIES[1..3]);
    let r = repo(&t.path().join("repo"));
    let mut want: Vec<String> = vec![];
    let mut n = 0;
    let mut uses = |d: &Daemon, k: usize, want: &mut Vec<String>| {
        for _ in 0..k {
            let next = d.call("mods.skills.versions.get", json!({"skill": SKILL}));
            let file = next["versions"][next["index"].as_u64().unwrap() as usize]["file"]
                .as_str()
                .unwrap()
                .to_string();
            let body = match file.as_str() {
                "SKILL.md" => BODIES[0],
                "v2.md" => BODIES[1],
                "v3.md" => BODIES[2],
                "v4.md" => BODIES[3],
                _ => BODIES[4],
            };
            want.push(body.to_string());
            let run = agent(d, &r, "claude", &format!("l{n}"));
            n += 1;
            let state = ended(d, &run);
            assert_eq!(state["status"], "completed", "{state}");
        }
    };
    uses(&d, 10, &mut want);
    add_versions(&d, &[BODIES[3]]);
    uses(&d, 9, &mut want);
    d.call(
        "mods.skills.versions.remove",
        json!({"skill": SKILL, "ids": ["v2"]}),
    );
    uses(&d, 7, &mut want);
    d.call("mods.skills.versions.add", json!({"skill": SKILL, "text": format!("---\nname: {SKILL}\n---\n{}\n", BODIES[4]), "label": "five"}));
    uses(&d, 8, &mut want);
    assert_eq!(want.len(), 34);
    let got = served(&d);
    eprintln!("LONG_RUN_SEQUENCE {}", serde_json::to_string(&got).unwrap());
    assert_eq!(
        got, want,
        "34 uses: every one the version the rotation named"
    );
    // Between changes each stretch walks the versions in order with no repeat and no skip.
    assert_eq!(&got[..10], rotation(0, 3, 10).as_slice());
    let order = ["BODY-OWN", "BODY-TWO", "BODY-THREE", "BODY-FOUR"];
    let at = |b: &str| order.iter().position(|o| *o == b).unwrap();
    assert_eq!(
        got[10..19].iter().map(|b| at(b)).collect::<Vec<_>>(),
        (0..9).map(|k| (1 + k) % 4).collect::<Vec<_>>()
    );
    let sets = d.call("mods.skills.versions.get", json!({"skill": SKILL}))["sets"]
        .as_array()
        .unwrap()
        .len();
    assert!(sets >= 9, "several sets: {sets}");
    assert_eq!(holds(&d), 0);
}

fn fixture_rotation(harness: &str) {
    let t = tmp();
    let capture = t.path().join("capture.jsonl");
    let (key, fixture) = match harness {
        "codex-app" => (
            "OVERSEER_CODEX_PATH",
            "fixtures/fake-harness/codex-skills-fixture.mjs",
        ),
        _ => (
            "OVERSEER_OPENCODE_PATH",
            "fixtures/fake-harness/opencode-skills-fixture.mjs",
        ),
    };
    let fixture = repo_root().join(fixture);
    let mut d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        (key, fixture.to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_SKILL_USE", SKILL),
        // Codex's catalog with names as listed from a process root (no plugin prefix).
        ("MOD_SKILL_MODE", "bare"),
        (
            "OPENCODE_CONFIG_CONTENT",
            r#"{"skills":{"paths":[],"urls":[]}}"#,
        ),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "MOD_SKILL_CAPTURE,MOD_SKILL_USE,MOD_SKILL_MODE,OPENCODE_CONFIG_CONTENT",
        ),
    ]);
    install_skill_mod(&d, &t.path().join("mod"));
    add_versions(&d, &BODIES[1..3]);
    let r = repo(&t.path().join("repo"));
    for n in 0..7 {
        if n == 3 {
            d.kill9();
            restart(&mut d, None);
        }
        if n == 5 {
            d.shutdown();
            restart(&mut d, None);
        }
        let run = agent(&d, &r, harness, &format!("f{n}"));
        let state = ended(&d, &run);
        assert_eq!(state["status"], "completed", "{state}");
    }
    // What the tool itself read, from its own capture, and what Overseer recorded, agree.
    let read: Vec<String> = std::fs::read_to_string(&capture)
        .unwrap()
        .lines()
        .filter_map(|l| {
            serde_json::from_str::<Value>(l).ok()?["text"]
                .as_str()
                .map(String::from)
        })
        .map(|text| text.rsplit("\n---\n").next().unwrap().trim().to_string())
        .collect();
    let want = rotation(0, 3, 7);
    assert_eq!(read, want, "{harness}: the tool read each version in turn");
    assert_eq!(
        served(&d),
        want,
        "{harness}: and every use is recorded as that version"
    );
    assert_eq!(holds(&d), 0);
}

#[test]
fn codex_alternates_through_its_fixture_across_restarts() {
    fixture_rotation("codex-app");
}

#[test]
fn opencode_alternates_through_its_fixture_across_restarts() {
    fixture_rotation("opencode");
}

#[test]
#[ignore = "requires the installed Codex app server; loopback Responses mock, no account, no paid turn"]
fn installed_codex_alternates_against_a_loopback_mock() {
    struct Mock(Child);
    impl Drop for Mock {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let binary = std::env::var("OVERSEER_PROOF_CODEX").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"));
    assert!(binary.is_file(), "installed Codex required");
    let scratch = tempfile::Builder::new()
        .prefix("ovs-codex-rotation-")
        .tempdir_in("/private/tmp")
        .unwrap();
    let home = scratch.path().join("home");
    std::fs::create_dir(&home).unwrap();
    let (port_file, log) = (
        scratch.path().join("port"),
        scratch.path().join("mock.jsonl"),
    );
    let _mock = Mock(
        Command::new("node")
            .arg(repo_root().join("fixtures/codex-skill-read/rotation-mock.js"))
            .env_clear()
            .env("PATH", std::env::var("PATH").unwrap())
            .env("HOME", &home)
            .env("PORT_FILE", &port_file)
            .env("LOG", &log)
            .env("SKILL", SKILL)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    wait_for("the mock", 10, || port_file.exists());
    let port = std::fs::read_to_string(&port_file).unwrap();
    let daemon_home = tempfile::Builder::new()
        .prefix("ovs-codex-rotation-daemon-")
        .tempdir_in("/private/tmp")
        .unwrap();
    let mut d = Daemon::new(
        daemon_home,
        vec![
            ("HOME".into(), home.display().to_string()),
            (
                "OVERSEER_TEST_SYSTEM_HOME".into(),
                home.display().to_string(),
            ),
            (
                "XDG_CONFIG_HOME".into(),
                home.join("config").display().to_string(),
            ),
            (
                "XDG_DATA_HOME".into(),
                home.join("data").display().to_string(),
            ),
            (
                "XDG_CACHE_HOME".into(),
                home.join("cache").display().to_string(),
            ),
            (
                "XDG_STATE_HOME".into(),
                home.join("state").display().to_string(),
            ),
            ("OVERSEER_TEST_AUTO_DISABLED".into(), "1".into()),
            ("OVERSEER_CONTINUITY_PROBES".into(), "off".into()),
            ("OVERSEER_PUBLIC_STATUS".into(), "off".into()),
            ("OVERSEER_CODEX_PATH".into(), binary.display().to_string()),
            ("OVERSEER_CLAUDE_PATH".into(), "/nonexistent/claude".into()),
            (
                "OVERSEER_OPENCODE_PATH".into(),
                "/nonexistent/opencode".into(),
            ),
            ("OVERSEER_NOTIFY_PROGRAM".into(), "/usr/bin/true".into()),
        ],
    );
    d.spawn();
    let profile = d.call(
        "profile.create",
        json!({"name": "Loopback Codex", "harness": "codex"}),
    );
    let config = Path::new(profile["home"].as_str().unwrap()).join("codex");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join("config.toml"), format!("model_provider='fixture'\n[model_providers.fixture]\nname='Loopback'\nbase_url='http://127.0.0.1:{port}/v1'\nwire_api='responses'\nrequires_openai_auth=false\nsupports_websockets=false\nrequest_max_retries=0\nstream_max_retries=0\n")).unwrap();
    install_skill_mod(&d, &scratch.path().join("mod"));
    add_versions(&d, &BODIES[1..3]);
    let r = repo(&scratch.path().join("repo"));
    for n in 0..5 {
        if n == 3 {
            d.kill9();
            restart(&mut d, None);
        }
        let made = d.call("task.create", json!({"repo": r, "harness": "codex-app", "profile_id": profile["id"], "model": "mock-model", "effort": "low",
            "sandbox": "read_only", "approval_policy": "never", "prompt": "go", "title": format!("c{n}"), "workspace_mode": "worktree"}));
        let state = ended(&d, &run_id(&made));
        assert_eq!(
            state["status"],
            "completed",
            "{state}; mock log: {}",
            std::fs::read_to_string(&log).unwrap_or_default()
        );
    }
    let reads: Vec<String> = std::fs::read_to_string(&log)
        .unwrap()
        .lines()
        .filter_map(|l| {
            serde_json::from_str::<Value>(l).ok()?["file"]
                .as_str()
                .map(String::from)
        })
        .collect();
    assert_eq!(reads.len(), 5, "one read per agent: {reads:?}");
    let want = rotation(0, 3, 5);
    eprintln!(
        "INSTALLED_CODEX {} sequence={:?}",
        d.run(&d.runs()[0]["id"].as_str().unwrap().to_string())["harness_version"],
        served(&d)
    );
    assert_eq!(served(&d), want);
    assert_eq!(holds(&d), 0);
}

#[test]
fn one_rotation_across_claude_codex_and_opencode_and_a_restart() {
    mixed_rotation(&["claude", "codex-app", "opencode"], 13);
}

/// The same with OpenCode's server (`opencode-serve`), the path local models take.
#[test]
fn one_rotation_across_claude_codex_and_the_opencode_server_and_a_restart() {
    mixed_rotation(&["claude", "codex-app", "opencode-serve"], 13);
}

/// Antigravity between the others: Claude, Antigravity, Codex, Antigravity, through agy's replay.
#[test]
fn one_rotation_across_claude_antigravity_and_codex_and_a_restart() {
    mixed_rotation(&["claude", "antigravity", "codex-app", "antigravity"], 12);
}

fn mixed_rotation(tools: &[&str], uses: usize) {
    let Some(claude) = real_claude() else {
        eprintln!("skipped: no claude on PATH");
        return;
    };
    let t = tmp();
    let invoke =
        json!({"tool": {"name": "Skill", "input": {"skill": format!("hello-skills:{SKILL}")}}});
    let fake = fake_api(t.path(), json!([invoke, {"text": "Done."}]), true);
    let capture = t.path().join("capture.jsonl");
    let wrapper = repo_root().join("fixtures/fake-anthropic/claude-wrapper.sh");
    let codex = repo_root().join("fixtures/fake-harness/codex-skills-fixture.mjs");
    let agy = t.path().join("agy");
    std::fs::write(&agy, format!("#!/bin/sh\n[ \"$1\" = --version ] && {{ echo 1.5.21; exit 0; }}\nAGY_REPLAY_SKILL_USE={SKILL} exec node \"{}\" \"$@\"\n",
        repo_root().join("fixtures/transcripts/antigravity-acp/replay.js").display())).unwrap();
    std::fs::set_permissions(&agy, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let opencode = repo_root().join(if tools.contains(&"opencode-serve") {
        "fixtures/fake-harness/opencode-serve-fixture.js"
    } else {
        "fixtures/fake-harness/opencode-skills-fixture.mjs"
    });
    let ollama = ollama::Ollama::start();
    ollama.install(ollama::qwen3_coder_30b());
    let mut d = Daemon::start(&[
        ("OVERSEER_OLLAMA_URL", &ollama.url()),
        ("OVERSEER_OLLAMA_CANDIDATES", "/nonexistent/ollama"),
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", wrapper.to_str().unwrap()),
        ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
        ("OVERSEER_OPENCODE_PATH", opencode.to_str().unwrap()),
        ("OVERSEER_ANTIGRAVITY_PATH", agy.to_str().unwrap()),
        ("FAKE_CLAUDE_BIN", claude.to_str().unwrap()),
        ("FAKE_CLAUDE_URL", &fake.url),
        ("FAKE_CLAUDE_CONFIG", "from-launch"),
        ("FAKE_CLAUDE_ROOT", "/tmp"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
        ("MOD_SKILL_CAPTURE", capture.to_str().unwrap()),
        ("MOD_SKILL_USE", SKILL),
        ("MOD_SKILL_MODE", "bare"),
        ("OPENCODE_CONFIG_CONTENT", r#"{"skills":{"paths":[],"urls":[]}}"#),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG,FAKE_CLAUDE_ROOT,MOD_SKILL_CAPTURE,MOD_SKILL_USE,MOD_SKILL_MODE,OPENCODE_CONFIG_CONTENT"),
    ]);
    install_skill_mod(&d, &t.path().join("mod"));
    add_versions(&d, &BODIES[1..3]);
    let r = repo(&t.path().join("repo"));
    for n in 0..uses {
        if n == 7 {
            // A SIGKILL partway through: the rotation goes on where it was.
            d.kill9();
            restart(&mut d, None);
        }
        let run = agent(&d, &r, tools[n % tools.len()], &format!("m{n}"));
        let state = ended(&d, &run);
        assert_eq!(state["status"], "completed", "{state}");
    }
    let rows = use_rows(&d);
    let by: Vec<String> = rows
        .iter()
        .map(|r| r["agent"]["tool"].as_str().unwrap_or("").to_string())
        .collect();
    eprintln!(
        "MIXED_SEQUENCE {:?}",
        served(&d).iter().zip(&by).collect::<Vec<_>>()
    );
    assert_eq!(
        by,
        (0..uses)
            .map(|n| tools[n % tools.len()].to_string())
            .collect::<Vec<_>>(),
        "one use per agent, in order"
    );
    assert_eq!(
        served(&d),
        rotation(0, 3, uses),
        "one rotation per skill, whatever the tool"
    );
    assert_eq!(holds(&d), 0);
}

/// Overseer moves an agent mid-task: to another account on its usage limit (Continuity's own
/// move), then to another tool from the limit card. The harnesses replay recorded accounts
/// (fixtures/fake-harness/recorded-account.js, as in limit_replies.rs), each turn using the skill.
#[test]
fn moving_an_agent_to_another_account_and_another_tool_keeps_the_rotation() {
    let w = world::World::new();
    let t = tmp();
    let r = repo(&t.path().join("repo"));
    let fixture = repo_root().join("fixtures/fake-harness/recorded-account.js").display().to_string();
    let system = t.path().join("system-home");
    std::fs::create_dir_all(&system).unwrap();
    let d = w.start(
        &world::no_ollama(),
        &[
            ("OVERSEER_CLAUDE_PATH", fixture.as_str()),
            ("OVERSEER_CODEX_PATH", fixture.as_str()),
            ("OVERSEER_OPENCODE_PATH", "/nonexistent/opencode"),
            ("OVERSEER_GEMINI_PATH", "/nonexistent/gemini"),
            ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
            ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "RECORDED_SKILL_USE"),
            ("RECORDED_SKILL_USE", SKILL),
        ],
    );
    d.call("auto.mode.set", json!({"enabled": false}));
    d.call("settings.set", json!({"values": {"enabled": true}}));
    // Claude Code accounts A and B, and a Codex account O, each replaying a recorded account.
    let account = |provider: &str, name: &str, folder: &str, recording: &str| -> (String, PathBuf) {
        let created = d.call("account.create", json!({"provider": provider, "name": name, "group_id": "personal"}));
        let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(folder);
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(home.join("recorded-account.json"), json!({"recording": recording}).to_string()).unwrap();
        (created["account"]["id"].as_str().unwrap().to_string(), home)
    };
    let a = account("anthropic", "Claude A", "claude", "personal-claude");
    let b = account("anthropic", "Claude B", "claude", "work-claude");
    let o = account("openai", "Codex O", "codex", "personal-chatgpt");
    for id in ["system-claude", "system-codex"] {
        d.call("account.set_enabled", json!({"id": id, "enabled": false}));
    }
    let mode = |acct: &(String, PathBuf), m: &str| std::fs::write(acct.1.join("mode"), m).unwrap();
    for x in [&a, &b, &o] {
        mode(x, "ok");
    }
    install_skill_mod(&d, &t.path().join("mod"));
    add_versions(&d, &BODIES[1..3]);

    let done_on = |run: &str, profile: &str, uses: usize| {
        wait_for("the turn on its account", 60, || {
            let r = d.run(run);
            r["profile_id"] == profile && r["status"] == "completed" && use_rows(&d).len() == uses
        });
    };
    let got = d.call("task.create", json!({"repo": r, "harness": "claude", "profile_id": a.0, "prompt": "say OK", "title": "switching"}));
    let run = got["run"]["id"].as_str().unwrap().to_string();
    done_on(&run, &a.0, 1);
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &a.0, 2);

    // A hits its usage limit: Continuity sends the next turn to B, on the same run.
    mode(&a, "limit");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &b.0, 3);
    assert!(d.events(&run).iter().any(|e| e["kind"] == "account_switch"), "Overseer moved the turn to B");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &b.0, 4);

    // B hits its limit too, with no other Claude Code account on: the owner moves the task to
    // Codex from the limit card, and the same run goes on there.
    mode(&b, "limit");
    d.call("account.set_enabled", json!({"id": a.0, "enabled": false}));
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    wait_for("the run to wait on its limit", 60, || {
        ["waiting_for_connection", "failed"].contains(&d.run(&run)["status"].as_str().unwrap_or(""))
    });
    wait_for("the owner's move to Codex", 60, || {
        let st = d.run(&run)["status"].as_str().unwrap_or("").to_string();
        if ["running", "starting", "queued"].contains(&st.as_str()) {
            return false;
        }
        let moved = d.try_call("run.limit_action", json!({"run_id": run, "action": "continue", "profile": o.0, "by": "owner"}));
        match moved {
            Ok(_) => true,
            Err(e) if e.contains("still working") => false,
            Err(e) => panic!("{e}"),
        }
    });
    done_on(&run, &o.0, 5);
    assert!(d.run(&run)["harness"].as_str().unwrap().starts_with("codex"), "{}", d.run(&run));
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &o.0, 6);

    eprintln!("SWITCH_SEQUENCE {:?}", served(&d));
    assert_eq!(served(&d), rotation(0, 3, 6), "the rotation goes on across both moves");
    let tools: Vec<String> = use_rows(&d).iter().map(|r| r["agent"]["tool"].as_str().unwrap_or("").to_string()).collect();
    assert_eq!(&tools[..4], ["claude"; 4]);
    assert!(tools[4..].iter().all(|t| t.starts_with("codex")), "{tools:?}");
    assert_eq!(holds(&d), 0, "no turn still holds a version");
}
