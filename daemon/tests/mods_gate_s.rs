//! AC-269 Gate S: authenticated native reads are projections, never management authority.
//! Direct daemon boundary and real MCP-wire fixtures use isolated synthetic runs.
mod common;
use common::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn db(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

// Tool-call events are allowed. These private authority/configuration rows and
// admissions must stay byte-identical across a Look read or rejected request.
fn authority_snapshot(d: &Daemon) -> Value {
    let db = db(d);
    let tables = [
        "mod_versions",
        "mod_bindings",
        "mod_previews",
        "overseer_sessions",
        "overseer_proposals",
        "turns",
    ];
    let mut snapshot = serde_json::Map::new();
    for table in tables {
        let mut statement = db
            .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
            .unwrap();
        let columns = statement.column_count();
        let rows: Vec<Vec<String>> = statement
            .query_map([], |row| {
                (0..columns)
                    .map(|i| Ok(format!("{:?}", row.get_ref(i)?)))
                    .collect()
            })
            .unwrap()
            .map(Result::unwrap)
            .collect();
        snapshot.insert(table.into(), json!(rows));
    }
    let revision: String = db
        .query_row(
            "SELECT value FROM meta WHERE key='mods_revision'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    snapshot.insert("mods_revision".into(), json!(revision));
    json!(snapshot)
}

fn run(d: &Daemon, repo: &Path, title: &str) -> String {
    let created = d.call("task.create", json!({"repo":repo,"harness":"generic", "workspace_mode":"worktree", "program":"/usr/bin/true", "args":[], "prompt":"Synthetic read fixture.", "title":title}));
    let id = run_id(&created);
    d.wait_done(&id, 20);
    id
}

fn token(d: &Daemon, run: &str, role: &str) -> String {
    d.call("overseer.token", json!({"run_id":run,"role":role}))["token"]
        .as_str()
        .unwrap()
        .into()
}

fn wait_own_done(d: &Daemon, run: &str) {
    // Ordinary state hides Overseer's run; use durable status without forging
    // run visibility or borrowing the ordinary helper's state assumption.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let status: String = db(d)
            .query_row("SELECT status FROM runs WHERE id=?1", [run], |r| r.get(0))
            .unwrap();
        if !["queued", "starting", "running", "waiting_for_user"].contains(&status.as_str()) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "fixture Overseer did not finish: {status}"
        );
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn tool(d: &Daemon, token: &str, args: Value) -> Value {
    let result = d.try_call(
        "overseer.tool",
        json!({"token":token,"name":"mods","arguments":args}),
    );
    assert!(
        result.is_ok(),
        "authenticated Mods read was unavailable: {result:?}"
    );
    let reply = result.unwrap();
    assert_eq!(reply["is_error"], false, "Mods read refused: {reply}");
    serde_json::from_str(reply["text"].as_str().unwrap())
        .expect("successful native Mods reads return JSON metadata")
}

fn refuses(d: &Daemon, token: &str, name: &str, args: Value) {
    let result = d.try_call(
        "overseer.tool",
        json!({"token":token,"name":name,"arguments":args}),
    );
    match result {
        Err(error) => assert!(!error.is_empty()),
        Ok(reply) => assert_eq!(
            reply["is_error"], true,
            "native request acquired authority: {reply}"
        ),
    }
}

fn install_local(d: &Daemon, folder: &Path, id: &str, private: &str) -> Value {
    std::fs::create_dir_all(folder).unwrap();
    std::fs::write(folder.join("mod.toml"), format!("schema_version=1\nid='{id}'\nname='{id}'\nversion='1'\nsummary='Synthetic metadata'\nsource='local'\n[rules]\nfiles=['rules.md']\n")).unwrap();
    std::fs::write(folder.join("rules.md"), private).unwrap();
    let preview = d.call(
        "mods.preview",
        json!({"source":folder,"operation":"install"}),
    );
    d.call(
        "mods.install",
        json!({"preview_id":preview["id"],"confirm":true}),
    )["version"]
        .clone()
}

fn bind(d: &Daemon, version: &Value, run: &str) -> String {
    let current = d.call("mods.list", json!({}));
    let saved = d.call("mods.bind", json!({"expected_revision":current["revision"],"binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],"scope":{"kind":"agent","run_id":run},"enabled":true,"required":false,"locked":false,"filters":{"harnesses":[],"accounts":[],"models":[]}}}));
    saved["binding"]["id"].as_str().unwrap().into()
}

fn has_private_text(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.iter().any(|(key, value)| {
            [
                "rules_text",
                "style_text",
                "text",
                "contents",
                "binding_snapshot",
            ]
            .contains(&key.as_str())
                || has_private_text(value)
        }),
        Value::Array(values) => values.iter().any(has_private_text),
        _ => false,
    }
}

// The real stdio shim, with no inherited credentials or harness process. The
// guard closes/kills/waits even on failure; stdout is drained while it runs.
struct McpChild(Child);
impl Drop for McpChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn mcp_exchange(d: &Daemon, token: &str, requests: &[Value]) -> Vec<Value> {
    let mut child = McpChild(
        Command::new(BIN)
            .args(["mcp", "--socket", &d.socket().display().to_string()])
            .env_clear()
            .env("OVERSEER_MCP_TOKEN", token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let stdout = child.0.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        BufReader::new(stdout)
            .lines()
            .map(|line| serde_json::from_str::<Value>(&line.unwrap()).unwrap())
            .collect::<Vec<_>>()
    });
    let mut stdin = child.0.stdin.take().unwrap();
    for request in requests {
        writeln!(stdin, "{request}").unwrap();
    }
    drop(stdin);
    let deadline = Instant::now() + Duration::from_secs(15);
    let status = loop {
        if let Some(status) = child.0.try_wait().unwrap() {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.0.kill();
            let _ = child.0.wait();
            let _ = reader.join();
            panic!("finite MCP exchange did not exit within 15 seconds");
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let replies = reader.join().unwrap();
    assert!(status.success(), "MCP shim failed: {status}");
    replies
}
fn mcp_metadata(reply: &Value) -> Value {
    assert!(reply.get("error").is_none(), "MCP protocol error: {reply}");
    assert_eq!(
        reply["result"]["isError"], false,
        "Mods read refused: {reply}"
    );
    assert_eq!(reply["result"]["content"][0]["type"], "text");
    serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap())
        .expect("MCP Mods content is JSON metadata")
}
fn assert_mcp_discovery(reply: &Value) {
    let tools = reply["result"]["tools"].as_array().unwrap();
    let mods: Vec<_> = tools.iter().filter(|tool| tool["name"] == "mods").collect();
    assert_eq!(mods.len(), 1, "strict read tool is discoverable once");
    assert_eq!(
        mods[0]["inputSchema"]["properties"]["operation"]["enum"],
        json!(["list", "why"])
    );
    assert_eq!(mods[0]["inputSchema"]["additionalProperties"], false);
    assert!(!tools.iter().any(|tool| tool["name"]
        .as_str()
        .is_some_and(|name| name.starts_with("mods."))));
}

#[test]
fn native_overseer_reads_list_and_delivery_without_private_text_or_mutation() {
    // A real shared Overseer session/run with an inert local fixture; no fake
    // session cause, stored origin or fabricated caller ID is inserted.
    let t = tmp();
    let mode = t.path().join("mode");
    std::fs::write(&mode, "overseer").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    d.call(
        "overseer.send",
        json!({"text":"Report synthetic state only.","surface":"ctl","harness":"claude"}),
    );
    let session = d.call("overseer.session", json!({}));
    let own = session["run_id"].as_str().unwrap().to_string();
    wait_own_done(&d, &own);
    let version = install_local(
        &d,
        &t.path().join("source"),
        "read-own",
        "PRIVATE_BODY_NO_NATIVE_READ",
    );
    let current = d.call("mods.list", json!({}));
    d.call("mods.bind", json!({"expected_revision":current["revision"],"binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],"scope":{"kind":"overseer"},"enabled":true}}));
    let token = token(&d, &own, "overseer");
    let before = authority_snapshot(&d);
    let list = tool(&d, &token, json!({"operation":"list"}));
    assert!(list["installed"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["id"] == "read-own"));
    let why = tool(&d, &token, json!({"operation":"why","run_id":own}));
    assert_eq!(why["context"]["run_id"], own);
    assert_eq!(
        why["pending"], true,
        "binding enabled after last turn stays pending"
    );
    assert_eq!(
        why["desired"]["versions"][0]["fingerprint"],
        version["fingerprint"]
    );
    assert_eq!(why["support"]["installed_runtime_qualification"], "trail_context_and_opencode_and_claude_result_transform");
    for read in [list, why] {
        assert!(!read.to_string().contains("PRIVATE_BODY_NO_NATIVE_READ"));
        assert!(
            !has_private_text(&read),
            "native metadata exposed text or private snapshot: {read}"
        );
    }
    assert_eq!(
        authority_snapshot(&d),
        before,
        "Look changed saved authority/configuration or admitted a turn"
    );
}

#[test]
fn ordinary_native_reads_project_self_and_hide_unrelated_library() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let own = run(&d, &repo, "Own synthetic task");
    assert_eq!(d.run(&own)["status"], "completed");
    assert_eq!(d.run(&own)["exit_reason"], "exit 0");
    let other = run(&d, &repo, "Unrelated synthetic task");
    let visible = install_local(
        &d,
        &t.path().join("visible-source"),
        "read-self",
        "PRIVATE_SELF_BODY",
    );
    let hidden_source = t.path().join("UNRELATED_SOURCE_FOLDER");
    let hidden = install_local(
        &d,
        &hidden_source,
        "unrelated-private-mod",
        "PRIVATE_UNRELATED_BODY",
    );
    let mine = bind(&d, &visible, &own);
    let theirs = bind(&d, &hidden, &other);
    // Populate an actual immutable last-turn snapshot with both private text
    // and out-of-scope decisions; the native projection must hide those too.
    d.call(
        "run.follow_up",
        json!({"run_id":own,"prompt":"Continue the synthetic task."}),
    );
    d.wait_done(&own, 20);
    // task_created legitimately inserts a Started card and shared session.
    // These reads must preserve that existing session, not require its absence.
    let initial_sessions: i64 = db(&d)
        .query_row("SELECT count(*) FROM overseer_sessions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        initial_sessions, 1,
        "the ordinary start created its session card"
    );
    let token = token(&d, &own, "agent");
    let before = authority_snapshot(&d);
    let list = tool(&d, &token, json!({"operation":"list"}));
    assert!(list["installed"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["id"] == "read-self"));
    assert!(list["bindings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|b| b["id"] == mine));
    let why = tool(&d, &token, json!({"operation":"why","run_id":own}));
    assert_eq!(why["context"]["run_id"], own);
    assert_eq!(
        why["desired"]["versions"][0]["fingerprint"],
        visible["fingerprint"]
    );
    for read in [list, why] {
        let serialized = read.to_string();
        for private in [
            theirs.as_str(),
            "unrelated-private-mod",
            "UNRELATED_SOURCE_FOLDER",
            "PRIVATE_SELF_BODY",
            "PRIVATE_UNRELATED_BODY",
        ] {
            assert!(
                !serialized.contains(private),
                "self read disclosed unrelated/private data: {private}"
            );
        }
        assert!(!has_private_text(&read));
    }
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"why","run_id":other}),
    );
    assert_eq!(authority_snapshot(&d), before);
    let sessions: i64 = db(&d)
        .query_row("SELECT count(*) FROM overseer_sessions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(
        sessions, initial_sessions,
        "native self reads must not create an Overseer session"
    );
}

#[test]
fn existing_agent_watch_membership_changes_native_read_target_then_restores_self() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let watcher = run(&d, &repo, "Named watcher");
    let subject = run(&d, &repo, "Actual subject");
    let unrelated = run(&d, &repo, "Other subject");
    let watched = install_local(
        &d,
        &t.path().join("watched-source"),
        "subject-visible",
        "PRIVATE_SUBJECT_BODY",
    );
    let own = install_local(
        &d,
        &t.path().join("WATCHER_OWN_UNRELATED_SOURCE"),
        "watcher-own-hidden",
        "PRIVATE_WATCHER_BODY",
    );
    bind(&d, &watched, &subject);
    bind(&d, &own, &watcher);
    let token = token(&d, &watcher, "agent");
    let watch = d.call(
        "watch.start",
        json!({"subject":subject,"watcher":watcher,"brief":"Read the subject only.","by":"owner"}),
    );
    let before = authority_snapshot(&d);
    let list = tool(&d, &token, json!({"operation":"list"}));
    assert!(list.to_string().contains("subject-visible"));
    assert!(!list.to_string().contains("watcher-own-hidden"));
    assert!(!list.to_string().contains("WATCHER_OWN_UNRELATED_SOURCE"));
    assert!(!has_private_text(&list));
    let why = tool(&d, &token, json!({"operation":"why","run_id":subject}));
    assert_eq!(why["context"]["run_id"], subject);
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"why","run_id":watcher}),
    );
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"why","run_id":unrelated}),
    );
    refuses(
        &d,
        &token,
        "propose",
        json!({"actions":[{"action":"mod","operation":"unbind","binding_id":"not-owner-authority"}]}),
    );
    assert_eq!(authority_snapshot(&d), before);
    d.call("watch.end", json!({"id":watch["id"],"by":"owner"}));
    let restored = tool(&d, &token, json!({"operation":"why","run_id":watcher}));
    assert_eq!(restored["context"]["run_id"], watcher);
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"why","run_id":subject}),
    );
    let role: String = db(&d)
        .query_row(
            "SELECT COALESCE((SELECT role FROM run_roles WHERE run_id=?1),'agent')",
            [&watcher],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        role, "agent",
        "watch read capability must not change security role"
    );
}

#[test]
fn native_mods_read_rejects_authority_fields_and_every_mutation_operation() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let own = run(&d, &repo, "Read authority boundary");
    let token = token(&d, &own, "agent");
    let before = authority_snapshot(&d);
    tool(&d, &token, json!({"operation":"list"}));
    let offered = d.call("overseer.tools", json!({"token":token}));
    assert!(
        !offered["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"].as_str().unwrap().starts_with("mods.")),
        "native tools must expose the governed read tool only"
    );
    for field in [
        "class",
        "confirm",
        "role",
        "actor",
        "env",
        "binding",
        "expected_revision",
        "preview_id",
        "command_ref",
        "unknown",
    ] {
        let mut args = json!({"operation":"list"});
        args[field] = json!(true);
        refuses(&d, &token, "mods", args);
    }
    for operation in [
        "bind", "unbind", "preview", "install", "update", "remove", "lock", "execute", "unknown",
        "",
    ] {
        refuses(&d, &token, "mods", json!({"operation":operation}));
    }
    for name in [
        "mods.bind",
        "mods.unbind",
        "mods.preview",
        "mods.install",
        "mods.update",
        "mods.remove",
    ] {
        refuses(
            &d,
            &token,
            name,
            json!({"confirm":true,"role":"overseer","class":"look"}),
        );
    }
    refuses(&d, &token, "mods", json!({}));
    refuses(&d, &token, "mods", json!({"operation":"why"}));
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"list","run_id":"other"}),
    );
    assert_eq!(authority_snapshot(&d), before);
}

#[test]
fn watcher_without_active_subject_has_no_native_mods_read_fallback() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let created = d.call("task.create", json!({"repo":repo,"harness":"generic","workspace_mode":"worktree","program":"/usr/bin/true","args":[],"prompt":"Synthetic watcher role.","title":"Unassigned watcher","role":"watcher"}));
    let run = run_id(&created);
    d.wait_done(&run, 20);
    let token = token(&d, &run, "watcher");
    // Tool availability does not supply a subject or mutation authority.
    let tools = d.call("overseer.tools", json!({"token":token}));
    assert!(
        tools["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["name"] == "mods"),
        "watcher metadata tool missing: {tools}"
    );
    let before = authority_snapshot(&d);
    refuses(&d, &token, "mods", json!({"operation":"list"}));
    refuses(&d, &token, "mods", json!({"operation":"why","run_id":run}));
    assert_eq!(authority_snapshot(&d), before);
}

#[test]
fn unknown_native_token_cannot_read_even_when_arguments_claim_owner() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    // A rejected unauthenticated read creates no session. The daemon may already
    // hold its own Overseer session from startup, so this compares counts.
    // Authenticated real-run reads retain the start card.
    let sessions_before: i64 = db(&d)
        .query_row("SELECT count(*) FROM overseer_sessions", [], |r| r.get(0))
        .unwrap();
    let fresh_before = authority_snapshot(&d);
    refuses(
        &d,
        "unrecognized-token",
        "mods",
        json!({"operation":"list","role":"overseer","actor":"owner"}),
    );
    assert_eq!(authority_snapshot(&d), fresh_before);
    let after_refusal: i64 = db(&d)
        .query_row("SELECT count(*) FROM overseer_sessions", [], |r| r.get(0))
        .unwrap();
    assert_eq!(after_refusal, sessions_before, "unknown-token refusal created a session");
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let own = run(&d, &repo, "Real reader");
    let good = token(&d, &own, "agent");
    tool(&d, &good, json!({"operation":"list"}));
    let before = authority_snapshot(&d);
    refuses(
        &d,
        "unrecognized-token",
        "mods",
        json!({"operation":"list","role":"overseer","actor":"owner"}),
    );
    assert_eq!(authority_snapshot(&d), before);
}

#[test]
fn daemon_created_watcher_reads_only_its_actual_subject() {
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let mode = t.path().join("mode");
    std::fs::write(&mode, "gated-slow").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    // A generic quiet exit emits status, not an immediate turn_done wake.
    // Use the established local Claude fixture's genuine completion event.
    let created = d.call("task.create", json!({"repo":repo,"harness":"claude","prompt":"Synthetic watched turn.","title":"Actual watched subject"}));
    let subject = run_id(&created);
    // Wait until the subject has read its mode before switching the shared fixture to the watcher.
    d.wait_status(
        &subject,
        |status| {
            status == "running"
                && d.events(&subject).iter().any(|event| {
                    event["kind"] == "output"
                        && event["payload"]["text"]
                            .as_str()
                            .is_some_and(|text| text.starts_with("working on: "))
                })
        },
        20,
    );
    let version = install_local(
        &d,
        &t.path().join("subject-source"),
        "auto-subject-visible",
        "PRIVATE_AUTOWATCH_SUBJECT",
    );
    bind(&d, &version, &subject);
    let watch = d.call("watch.start", json!({"subject":subject,"brief":"Inspect this subject only.","harness":"claude","by":"owner"}));
    assert!(
        watch["watcher"].is_null(),
        "the daemon creates the watcher on the genuine first wake"
    );
    std::fs::write(&mode, "watcher").unwrap();
    gate::release(&mode.with_extension("slow.gate"));
    assert_eq!(d.wait_done(&subject, 20)["status"], "completed");
    let deadline = Instant::now() + Duration::from_secs(30);
    let watcher = loop {
        let saved = d.call("watch.list", json!({"run_id":subject}));
        if let Some(run) = saved["watches"]
            .as_array()
            .unwrap()
            .iter()
            .find(|w| w["id"] == watch["id"])
            .and_then(|w| w["watcher"].as_str())
            .filter(|run| !run.is_empty())
        {
            break run.to_string();
        }
        assert!(
            Instant::now() < deadline,
            "daemon did not create an actual watcher: {saved}"
        );
        std::thread::sleep(Duration::from_millis(30));
    };
    d.wait_done(&watcher, 30);
    let role: String = db(&d)
        .query_row(
            "SELECT role FROM run_roles WHERE run_id=?1",
            [&watcher],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(role, "watcher");
    let token = token(&d, &watcher, "watcher");
    let before = d.call("mods.list", json!({}));
    let list = tool(&d, &token, json!({"operation":"list"}));
    assert!(list.to_string().contains("auto-subject-visible"));
    assert!(!has_private_text(&list));
    let why = tool(&d, &token, json!({"operation":"why","run_id":subject}));
    assert_eq!(why["context"]["run_id"], subject);
    assert!(!why.to_string().contains("PRIVATE_AUTOWATCH_SUBJECT"));
    assert!(!has_private_text(&why));
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"why","run_id":watcher}),
    );
    refuses(
        &d,
        &token,
        "mods",
        json!({"operation":"why","run_id":"missing-subject"}),
    );
    refuses(
        &d,
        &token,
        "propose",
        json!({"actions":[{"action":"mod","operation":"bind","role":"overseer"}]}),
    );
    assert_eq!(d.call("mods.list", json!({})), before);
}

/// Actual stdio JSON-RPC, not a direct overseer.tool call: the shim carries
/// daemon-issued tokens for real ordinary and shared Overseer runs.
#[test]
fn actual_mcp_mods_reads_preserve_role_projection_and_private_authority() {
    let t = tmp();
    let repo = repo(&t.path().join("repo"));
    let mode = t.path().join("mode");
    std::fs::write(&mode, "overseer").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js");
    let d = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_CLAUDE_PATH", fixture.to_str().unwrap()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode.to_str().unwrap()),
        (
            "OVERSEER_HARNESS_ENV_PASSTHROUGH",
            "CLAUDE_FIXTURE_MODE_FILE",
        ),
    ]);
    d.call("agent.cadence", json!({"cadence":"off","by":"owner"}));
    let own = run(&d, &repo, "MCP ordinary reader");
    let other = run(&d, &repo, "MCP unrelated task");
    let visible = install_local(
        &d,
        &t.path().join("MCP_PRIVATE_SELF_SOURCE"),
        "wire-self",
        "PRIVATE_MCP_SELF_BODY",
    );
    let hidden = install_local(
        &d,
        &t.path().join("MCP_PRIVATE_UNRELATED_SOURCE"),
        "wire-unrelated",
        "PRIVATE_MCP_OTHER_BODY",
    );
    let mine = bind(&d, &visible, &own);
    let theirs = bind(&d, &hidden, &other);
    // Record actual private text in the ordinary run's immutable turn, then
    // disable its desired binding so pending differs from that saved delivery.
    d.call(
        "run.follow_up",
        json!({"run_id":own,"prompt":"Continue the synthetic task."}),
    );
    d.wait_done(&own, 20);
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision":revision,"binding":{"id":mine,"mod_id":visible["id"],"version":visible["version"],"fingerprint":visible["fingerprint"],"scope":{"kind":"agent","run_id":own},"enabled":false}}));
    d.call(
        "overseer.send",
        json!({"text":"Report synthetic state only.","surface":"ctl","harness":"claude"}),
    );
    let session = d.call("overseer.session", json!({}));
    let overseer = session["run_id"].as_str().unwrap().to_string();
    wait_own_done(&d, &overseer);
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    d.call("mods.bind", json!({"expected_revision":revision,"binding":{"mod_id":visible["id"],"version":visible["version"],"fingerprint":visible["fingerprint"],"scope":{"kind":"overseer"},"enabled":true}}));
    let ordinary_token = token(&d, &own, "agent");
    let overseer_token = token(&d, &overseer, "overseer");
    let before = authority_snapshot(&d);
    let ordinary = mcp_exchange(
        &d,
        &ordinary_token,
        &[
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mods-fixture","version":"1"}}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"mods","arguments":{"operation":"list"}}}),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"mods","arguments":{"operation":"why","run_id":own}}}),
            json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"mods","arguments":{"operation":"why","run_id":other}}}),
            json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"mods.bind","arguments":{"actor":"owner","role":"overseer"}}}),
        ],
    );
    assert_eq!(ordinary.len(), 6, "notification gets no reply");
    for (index, reply) in ordinary.iter().enumerate() {
        assert_eq!(reply["id"], index + 1);
        assert_eq!(reply["jsonrpc"], "2.0");
    }
    assert_eq!(ordinary[0]["result"]["serverInfo"]["name"], "overseer");
    assert_mcp_discovery(&ordinary[1]);
    let list = mcp_metadata(&ordinary[2]);
    assert_eq!(list["installed"].as_array().unwrap().len(), 1);
    assert_eq!(list["installed"][0]["fingerprint"], visible["fingerprint"]);
    // Besides the agent's own binding it sees the built-in defaults that reach it.
    let own_bindings: Vec<_> = list["bindings"].as_array().unwrap().iter()
        .filter(|b| b["actor"] != "default").collect();
    assert_eq!(own_bindings.len(), 1);
    assert_eq!(own_bindings[0]["id"], mine);
    assert!(list["bindings"].as_array().unwrap().iter().any(|b| b["id"] == "builtin-claude-settings-all-agents"));
    assert!(!list["bindings"].as_array().unwrap().iter().any(|b| b["scope"]["kind"] == "overseer"), "an agent sees no Overseer-scope binding");
    assert_eq!(list["builtin"].as_array().unwrap().len(), 3);
    let why = mcp_metadata(&ordinary[3]);
    assert_eq!(why["context"]["run_id"], own);
    assert_eq!(why["desired"]["versions"], json!([]));
    assert_eq!(
        why["last_turn"]["plan"]["versions"][0]["fingerprint"],
        visible["fingerprint"]
    );
    assert_eq!(why["last_turn"]["outcome"], "transport_accepted");
    assert_eq!(why["pending"], true);
    for denied in &ordinary[4..] {
        assert_eq!(
            denied["result"]["isError"], true,
            "MCP refusal must be a tool error"
        );
        assert!(denied.get("error").is_none());
        assert!(!denied["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .is_empty());
    }
    let owner = mcp_exchange(
        &d,
        &overseer_token,
        &[
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"mods-fixture","version":"1"}}}),
            json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"mods","arguments":{"operation":"list"}}}),
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"mods","arguments":{"operation":"why","run_id":overseer}}}),
        ],
    );
    assert_eq!(owner.len(), 4);
    for (index, reply) in owner.iter().enumerate() {
        assert_eq!(reply["id"], index + 1);
        assert_eq!(reply["jsonrpc"], "2.0");
    }
    assert_eq!(owner[0]["result"]["serverInfo"]["name"], "overseer");
    assert_mcp_discovery(&owner[1]);
    let owner_list = mcp_metadata(&owner[2]);
    assert_eq!(owner_list["installed"].as_array().unwrap().len(), 2);
    assert!(owner_list["installed"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["fingerprint"] == hidden["fingerprint"]));
    let owner_why = mcp_metadata(&owner[3]);
    assert_eq!(owner_why["context"]["run_id"], overseer);
    assert_eq!(
        owner_why["desired"]["versions"][0]["fingerprint"],
        visible["fingerprint"]
    );
    assert_eq!(
        owner_why["pending"], true,
        "new desired Overseer binding was not delivered"
    );
    for read in [&list, &why, &owner_list, &owner_why] {
        assert!(!has_private_text(read));
        for private in [
            "PRIVATE_MCP_SELF_BODY",
            "PRIVATE_MCP_OTHER_BODY",
            "MCP_PRIVATE_SELF_SOURCE",
            "MCP_PRIVATE_UNRELATED_SOURCE",
        ] {
            assert!(
                !read.to_string().contains(private),
                "MCP reply leaked private text/source: {private}"
            );
        }
    }
    for read in [&list, &why] {
        for private in ["wire-unrelated", theirs.as_str()] {
            assert!(
                !read.to_string().contains(private),
                "ordinary MCP read leaked unrelated metadata"
            );
        }
    }
    assert_eq!(
        authority_snapshot(&d),
        before,
        "MCP reads/refusals changed authority/configuration or admitted a turn"
    );
    for id in [&own, &overseer] {
        assert!(
            d.events(id)
                .iter()
                .any(|e| e["kind"] == "overseer_tool_call" && e["payload"]["name"] == "mods"),
            "the daemon recorded actual shim calls on the authenticated run"
        );
    }
}

#[test]
fn overseer_governs_text_bindings_without_acquiring_locked_owner_authority() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let version = install_local(
        &d,
        &t.path().join("governed-text"),
        "governed-text",
        "Keep the answer concrete.",
    );
    d.call("overseer.session", json!({}));
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    let proposed = d.call(
        "overseer.propose",
        json!({"source":"test","actions":[{"action":"mod","operation":"bind","expected_revision":revision,
            "binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],
                "scope":{"kind":"overseer"},"enabled":true}}]}),
    );
    assert_eq!(proposed["state"], "open", "Ask first keeps Steer reviewable");
    let answer = d.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"vscode","by":"owner"}),
    );
    assert_eq!(answer["state"], "yes", "{answer}");
    let listed = d.call("mods.list", json!({}));
    let binding = listed["bindings"].as_array().unwrap().iter()
        .find(|binding| binding["mod_id"] == "governed-text").unwrap();
    assert_eq!(binding["actor"], "overseer");
    assert_eq!(binding["locked"], false);

    let unbind = d.call("overseer.propose", json!({"source":"test","actions":[{
        "action":"mod","operation":"unbind","expected_revision":listed["revision"],"binding_id":binding["id"]}]}));
    let answer = d.call("overseer.answer", json!({"id":unbind["proposal"],"yes":true,"surface":"tui","by":"owner"}));
    assert_eq!(answer["state"], "yes", "{answer}");
    let unbound = d.call("mods.list", json!({}));
    assert!(unbound["bindings"].as_array().unwrap().is_empty());

    let locked = d.call("mods.bind", json!({"expected_revision":unbound["revision"],"binding":{
        "mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],
        "scope":{"kind":"overseer"},"enabled":true,"locked":true}}));
    let refused = d.try_call(
        "overseer.propose",
        json!({"source":"test","actions":[{"action":"mod","operation":"unbind",
            "expected_revision":locked["revision"],"binding_id":locked["binding"]["id"]}]}),
    ).unwrap_err();
    assert!(refused.contains("locked"), "{refused}");
    assert_eq!(d.call("mods.list", json!({}))["bindings"][0]["locked"], true);
}

#[test]
fn overseer_confirmed_library_changes_freeze_preview_and_have_one_cross_surface_effect() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let source = t.path().join("confirm-source");
    std::fs::create_dir_all(&source).unwrap();
    std::fs::write(source.join("mod.toml"), "schema_version=1\nid='confirmed-text'\nname='Confirmed text'\nversion='1'\nsummary='Synthetic metadata'\nsource='local'\n[rules]\nfiles=['rules.md']\n").unwrap();
    std::fs::write(source.join("rules.md"), "Exact reviewed text.").unwrap();
    d.call("overseer.session", json!({}));
    let revision = d.call("mods.list", json!({}))["revision"].clone();
    db(&d).execute("UPDATE overseer_sessions SET last_cause='check_in'", []).unwrap();
    let autonomous = d.try_call(
        "overseer.propose",
        json!({"source":"test","actions":[{"action":"mod","operation":"install",
            "source":&source,"expected_revision":revision}]}),
    ).unwrap_err();
    assert!(autonomous.contains("only when the owner asks"), "{autonomous}");
    let previews: i64 = db(&d).query_row("SELECT count(*) FROM mod_previews", [], |row| row.get(0)).unwrap();
    assert_eq!(previews, 0, "a non-owner turn cannot even stage install bytes");
    db(&d).execute("UPDATE overseer_sessions SET last_cause='owner'", []).unwrap();
    let proposed = d.call(
        "overseer.propose",
        json!({"source":"test","actions":[{"action":"mod","operation":"install",
            "source":&source,"expected_revision":revision}]}),
    );
    assert_eq!(proposed["state"], "open", "Confirm always waits");
    let card = d.call("overseer.card", json!({"id":proposed["proposal"]}));
    assert!(card["actions"][0]["preview_id"].is_string(), "{card}");
    assert_eq!(card["actions"][0]["fingerprint"], card["actions"][0]["review"]["fingerprint"]);
    assert!(!d.call("mods.list", json!({}))["installed"].as_array().unwrap().iter().any(|v| v["id"] == "confirmed-text"));
    let first = d.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"tui","by":"owner"}),
    );
    assert_eq!(first["state"], "yes", "{first}");
    assert!(d.call("mods.list", json!({}))["installed"].as_array().unwrap().iter().any(|v| v["id"] == "confirmed-text"));
    let second = d.try_call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"vscode","by":"owner"}),
    ).unwrap_err();
    assert!(second.contains("already_answered"), "{second}");
    let receipts: i64 = db(&d).query_row(
        "SELECT count(*) FROM mod_governed_receipts WHERE proposal_id=?1",
        [proposed["proposal"].as_str().unwrap()],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(receipts, 1);

    let installed = d.call("mods.list", json!({}));
    let version = installed["installed"].as_array().unwrap().iter().find(|v| v["id"] == "confirmed-text").unwrap();
    let removed = d.call(
        "overseer.propose",
        json!({"source":"test","actions":[{"action":"mod","operation":"remove","mod_id":"confirmed-text",
            "fingerprint":version["fingerprint"],"expected_revision":installed["revision"]}]}),
    );
    let answer = d.call(
        "overseer.answer",
        json!({"id":removed["proposal"],"yes":true,"surface":"vscode","by":"owner"}),
    );
    assert_eq!(answer["state"], "yes", "{answer}");
    assert!(!d.call("mods.list", json!({}))["installed"].as_array().unwrap().iter().any(|v| v["id"] == "confirmed-text"));
}

#[test]
fn overseer_mod_proposal_goes_stale_when_the_reviewed_revision_changes() {
    let d = Daemon::start(&[("OVERSEER_TEST_AUTO_DISABLED", "1")]);
    let t = tmp();
    let version = install_local(
        &d,
        &t.path().join("stale-text"),
        "stale-text",
        "Reviewed before the revision changes.",
    );
    d.call("overseer.session", json!({}));
    let before = d.call("mods.list", json!({}));
    let proposed = d.call(
        "overseer.propose",
        json!({"source":"test","actions":[{"action":"mod","operation":"bind","expected_revision":before["revision"],
            "binding":{"mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],
                "scope":{"kind":"overseer"},"enabled":true}}]}),
    );
    d.call("mods.bind", json!({"expected_revision":before["revision"],"binding":{
        "mod_id":version["id"],"version":version["version"],"fingerprint":version["fingerprint"],
        "scope":{"kind":"all_agents"},"enabled":true}}));
    let answer = d.call(
        "overseer.answer",
        json!({"id":proposed["proposal"],"yes":true,"surface":"vscode","by":"owner"}),
    );
    assert_eq!(answer["state"], "stale", "{answer}");
    assert!(answer["result"].as_str().unwrap().contains("Read the current Mods state"));
    let current = d.call("mods.list", json!({}));
    assert_eq!(current["bindings"].as_array().unwrap().len(), 1);
    assert_eq!(current["bindings"][0]["scope"]["kind"], "all_agents");
    let receipts: i64 = db(&d).query_row(
        "SELECT count(*) FROM mod_governed_receipts WHERE proposal_id=?1",
        [proposed["proposal"].as_str().unwrap()],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(receipts, 0, "a stale action records no successful receipt");
}
