//! One Mods list, on and off (MODHOOK-AC-02): each target mod of the Mods v2 RFC is installed the
//! way the list installs it (bundled, from a folder), switched on, and the next turn shows it;
//! switched off, the next turn does not. Synthetic harnesses only; no model, login or network.
mod common;
use common::*;
use serde_json::{json, Value};
use std::{path::Path, time::{Duration, Instant}};

fn captures(path: &Path, count: usize) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let rows: Vec<Value> = std::fs::read_to_string(path).unwrap_or_default().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        if rows.len() >= count { return rows; }
        assert!(Instant::now() < deadline, "capture missing: {rows:?}");
        std::thread::sleep(Duration::from_millis(25));
    }
}
fn install(d: &Daemon, source: Value) -> Value {
    let preview = d.call("mods.preview", json!({"source": source, "operation": "install"}));
    d.call("mods.install", json!({"preview_id": preview["id"], "confirm": true, "fingerprint": preview["fingerprint"]}))["version"].clone()
}
fn switch(d: &Daemon, v: &Value, on: bool) {
    let list = d.call("mods.list", json!({}));
    let mut binding = json!({"mod_id": v["id"], "version": v["version"], "fingerprint": v["fingerprint"], "scope": {"kind": "all_agents"}, "enabled": on});
    if let Some(b) = list["bindings"].as_array().unwrap().iter().find(|b| b["mod_id"] == v["id"] && b["scope"]["kind"] == "all_agents") {
        binding["id"] = b["id"].clone();
    }
    d.call("mods.bind", json!({"expected_revision": list["revision"], "binding": binding}));
}
fn appended(cap: &Value) -> String {
    let argv = cap["argv"].as_array().unwrap();
    argv.iter().position(|a| a == "--append-system-prompt").map(|i| argv[i + 1].as_str().unwrap().to_string()).unwrap_or_default()
}
fn has_arg(cap: &Value, flag: &str) -> bool { cap["argv"].as_array().unwrap().iter().any(|a| a == flag) }
fn evidence(name: &str, value: &Value) {
    if let Some(dir) = std::env::var_os("MODHOOK_EVIDENCE_DIR") {
        let text = serde_json::to_string_pretty(value).unwrap();
        let text = match std::env::var("HOME") { Ok(h) if !h.is_empty() => text.replace(&h, "~"), _ => text };
        std::fs::write(Path::new(&dir).join(name), text).unwrap();
    }
}

#[test]
fn each_target_mod_switches_on_and_off_for_the_next_turn() {
    let t = tmp();
    let capture = t.path().join("capture.jsonl");
    let fixture = repo_root().join("fixtures/fake-harness/hooks-cli.js");
    let f = fixture.to_str().unwrap();
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_TEST_FLAGSHIP_DEFAULTS", "off"),
        ("OVERSEER_CLAUDE_PATH", f),
        ("OVERSEER_OPENCODE_PATH", f),
        ("MODHOOK_CAPTURE", capture.to_str().unwrap()),
        ("MODHOOK_SIMPLE", "1"),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "MODHOOK_CAPTURE,MODHOOK_SIMPLE"),
        ("OVERSEER_TEST_SYSTEM_HOME", t.path().join("sys").to_str().unwrap()),
    ]);
    let r = repo(&t.path().join("repo"));
    let overtune_rules = std::fs::read_to_string(repo_root().join("fixtures/mods/catalog/overtune/AGENTS.md")).unwrap();
    let caveman_style = std::fs::read_to_string(repo_root().join("fixtures/mods/catalog/caveman/style.md")).unwrap();
    type Check = Box<dyn Fn(&Value) -> bool>;
    let targets: Vec<(&str, Value, Check)> = vec![
        ("Overtune", json!("bundled:overtune"), Box::new(move |c: &Value| appended(c).contains(&overtune_rules))),
        ("Caveman", json!("bundled:caveman"), Box::new(move |c: &Value| appended(c).contains(&caveman_style))),
        ("tstack", json!("bundled:tstack"), Box::new(|c: &Value| has_arg(c, "--plugin-dir"))),
        ("MCP echo", json!(repo_root().join("fixtures/mods/mcp-echo")), Box::new(|c: &Value| has_arg(c, "--mcp-config"))),
        ("Format on edit", json!(repo_root().join("fixtures/mods/format-on-edit")), Box::new(|c: &Value| has_arg(c, "--settings"))),
    ];
    let mut n = 0;
    let mut record = Vec::new();
    for (name, source, shows) in &targets {
        let v = install(&d, source.clone());
        let mut turn = |label: &str| -> (Value, Value) {
            let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "claude", "model": "fixture", "prompt": "Hello", "title": format!("{name} {label}"), "workspace_mode": "worktree"})));
            d.wait_done(&run, 30);
            n += 1;
            let applied = d.call("mods.why", json!({"run_id": run}))["last_turn"]["plan"]["decisions"].as_array().unwrap().iter()
                .filter(|x| x["mod_id"] == v["id"]).map(|x| json!({"status": x["status"], "delivery": x["delivery"]})).collect::<Vec<_>>();
            (captures(&capture, n)[n - 1].clone(), json!(applied))
        };
        switch(&d, &v, true);
        let (on, on_plan) = turn("on");
        assert!(shows(&on), "{name} on: the next turn shows it: {on}");
        assert_eq!(on_plan[0]["status"], "selected", "{name}: {on_plan}");
        switch(&d, &v, false);
        let (off, off_plan) = turn("off");
        assert!(!shows(&off), "{name} off: the next turn does not show it: {off}");
        assert_eq!(off_plan[0]["status"], "disabled", "{name}: {off_plan}");
        record.push(json!({"mod": name, "kind_source": v["source"], "on": on_plan, "off": off_plan}));
    }
    // Less tool noise (RTK) reaches OpenCode only: its switch decides the OpenCode turn's plan.
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        let v = install(&d, json!("bundled:less-tool-noise"));
        let plan = |on: bool| {
            switch(&d, &v, on);
            let run = run_id(&d.call("task.create", json!({"repo": r, "harness": "opencode", "prompt": "Hello", "title": format!("RTK {on}"), "workspace_mode": "worktree"})));
            d.wait_done(&run, 30);
            let why = d.call("mods.why", json!({"run_id": run}));
            why["last_turn"]["plan"]["decisions"].as_array().unwrap().iter().find(|x| x["mod_id"] == "less-tool-noise").cloned().unwrap()
        };
        let on = plan(true);
        assert_eq!((on["status"].as_str(), on["delivery"].as_str()), (Some("selected"), Some("native_result_transform")), "{on}");
        let off = plan(false);
        assert_eq!(off["status"], "disabled", "{off}");
        record.push(json!({"mod": "Less tool noise (RTK)", "on": on, "off": off}));
    }
    evidence("switch-each-target-mod.json", &json!(record));
}
