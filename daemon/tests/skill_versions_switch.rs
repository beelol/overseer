//! Skill versions keep their rotation when Overseer moves an agent mid-task: to another account on
//! its usage limit (Continuity's own move), and to another tool from the limit card. The harnesses
//! replay recorded accounts (fixtures/fake-harness/recorded-account.js, as in limit_replies.rs),
//! each turn using the skill as its tool reports a use. No model, login or network.

mod common;
#[path = "common/ollama.rs"]
mod ollama;
#[path = "common/world.rs"]
mod world;

use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use world::*;

const SKILL: &str = "hello-skill";
const BODIES: [&str; 3] = ["BODY-OWN", "BODY-TWO", "BODY-THREE"];

fn wait<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < end, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn digest(body: &str) -> String {
    format!("{:x}", Sha256::digest(body.trim().as_bytes()))
}

/// The served sequence, by each use's served digest, in the order of use.
fn served(d: &Daemon) -> Vec<(String, String)> {
    let dir = d.home.path().join("evals/skills").join(SKILL);
    let mut rows: Vec<Value> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .flat_map(|set| std::fs::read_dir(set.path()).unwrap().flatten())
        .filter(|f| f.path().extension().is_some_and(|x| x == "json"))
        .map(|f| serde_json::from_slice(&std::fs::read(f.path()).unwrap()).unwrap())
        .collect();
    rows.sort_by_key(|r| r["used_ms"].as_i64());
    rows.iter()
        .map(|r| {
            let got = r["served_digest"].as_str().unwrap_or("none");
            let body = BODIES
                .iter()
                .find(|b| digest(b) == got)
                .map(|b| b.to_string())
                .unwrap_or_else(|| format!("unknown {got}"));
            (body, r["agent"]["tool"].as_str().unwrap_or("").to_string())
        })
        .collect()
}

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
    for b in &BODIES[1..] {
        d.call(
            "mods.skills.versions.add",
            json!({"skill": SKILL, "text": format!("---\nname: {SKILL}\n---\n{b}\n")}),
        );
    }
}

#[test]
fn moving_an_agent_to_another_account_and_another_tool_keeps_the_rotation() {
    let w = World::new();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let fixture = repo_root()
        .join("fixtures/fake-harness/recorded-account.js")
        .display()
        .to_string();
    let system = r.path().join("system-home");
    std::fs::create_dir_all(&system).unwrap();
    let d = w.start(
        &no_ollama(),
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
    let account =
        |provider: &str, name: &str, folder: &str, recording: &str| -> (String, PathBuf) {
            let created = d.call(
                "account.create",
                json!({"provider": provider, "name": name, "group_id": "personal"}),
            );
            let home = PathBuf::from(created["account"]["home"].as_str().unwrap()).join(folder);
            std::fs::create_dir_all(&home).unwrap();
            std::fs::write(
                home.join("recorded-account.json"),
                json!({"recording": recording}).to_string(),
            )
            .unwrap();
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
    install_skill_mod(&d, &r.path().join("mod"));

    let done_on = |run: &str, profile: &str, uses: usize| {
        wait("the turn on its account", || {
            let r = d.run(run);
            (r["profile_id"] == profile && r["status"] == "completed" && served(&d).len() == uses)
                .then_some(())
        });
    };
    let got = d.call("task.create", json!({"repo": repo, "harness": "claude", "profile_id": a.0, "prompt": "say OK", "title": "switching"}));
    let run = got["run"]["id"].as_str().unwrap().to_string();
    done_on(&run, &a.0, 1);
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &a.0, 2);

    // A hits its usage limit: Continuity sends the next turn to B, on the same run.
    mode(&a, "limit");
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &b.0, 3);
    assert!(
        d.events(&run).iter().any(|e| e["kind"] == "account_switch"),
        "Overseer moved the turn to B"
    );
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &b.0, 4);

    // B hits its limit too, with no other Claude Code account on: the owner moves the task to
    // Codex from the limit card, and the same run goes on there.
    mode(&b, "limit");
    d.call("account.set_enabled", json!({"id": a.0, "enabled": false}));
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    wait("the run to wait on its limit", || {
        ["waiting_for_connection", "failed"]
            .contains(&d.run(&run)["status"].as_str().unwrap_or(""))
            .then_some(())
    });
    wait("the owner's move to Codex", || {
        let st = d.run(&run)["status"].as_str().unwrap_or("").to_string();
        if ["running", "starting", "queued"].contains(&st.as_str()) {
            return None;
        }
        match d.try_call(
            "run.limit_action",
            json!({"run_id": run, "action": "continue", "profile": o.0, "by": "owner"}),
        ) {
            Ok(v) => Some(v),
            Err(e) if e.contains("still working") => None,
            Err(e) => panic!("{e}"),
        }
    });
    done_on(&run, &o.0, 5);
    assert!(
        d.run(&run)["harness"]
            .as_str()
            .unwrap()
            .starts_with("codex"),
        "{}",
        d.run(&run)
    );
    d.call("run.follow_up", json!({"run_id": run, "prompt": "again"}));
    done_on(&run, &o.0, 6);

    let seq = served(&d);
    eprintln!("SWITCH_SEQUENCE {seq:?}");
    let bodies: Vec<&str> = seq.iter().map(|s| s.0.as_str()).collect();
    assert_eq!(
        bodies,
        [
            "BODY-OWN",
            "BODY-TWO",
            "BODY-THREE",
            "BODY-OWN",
            "BODY-TWO",
            "BODY-THREE"
        ],
        "the rotation goes on across both moves"
    );
    let tools: Vec<&str> = seq.iter().map(|s| s.1.as_str()).collect();
    assert_eq!(&tools[..4], ["claude"; 4]);
    assert!(
        tools[4..].iter().all(|t| t.starts_with("codex")),
        "{tools:?}"
    );
    assert!(
        !d.home
            .path()
            .join("skill-versions")
            .join(SKILL)
            .join("agents")
            .exists(),
        "no turn still holds a version"
    );
}
