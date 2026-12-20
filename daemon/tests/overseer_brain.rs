//! Overseer's brain (the daemon side of the zero-friction goal): it starts agents on the right
//! harness, model and account (AC-237), checks finished work and offers the next step (AC-238),
//! brings stuck, failed and limited agents back (AC-239), never drops what it was told (AC-248)
//! and leads with what happened while the owner was away (AC-253).
mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

fn claude_fixture() -> String {
    repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string()
}

fn codex_app_fixture() -> String {
    repo_root().join("fixtures/fake-harness/codex-app-fixture.js").display().to_string()
}

/// The tests that spawn many fixture processes and assert on timing run one at a time.
fn heavy() -> std::sync::MutexGuard<'static, ()> {
    static HEAVY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    HEAVY.lock().unwrap_or_else(|e| e.into_inner())
}

/// A daemon whose Claude is the fixture (Overseer mode unless a task's mode file says otherwise).
fn overseer_daemon(mode_file: &Path, extra: &[(&str, &str)]) -> Daemon {
    std::fs::write(mode_file, "overseer").unwrap();
    let mode = mode_file.display().to_string();
    let fixture = claude_fixture();
    let mut env: Vec<(&str, &str)> = vec![("OVERSEER_CLAUDE_PATH", &fixture), ("CLAUDE_FIXTURE_MODE_FILE", &mode), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE")];
    for (k, v) in extra {
        env.retain(|(key, _)| key != k);
        env.push((k, v));
    }
    Daemon::start(&env)
}

fn claude_task(d: &Daemon, repo: &Path, mode_file: &Path, mode: &str, title: &str, prompt: &str) -> String {
    std::fs::write(mode_file, mode).unwrap();
    let created = d.call("task.create", json!({"repo": repo, "harness": "claude", "prompt": prompt, "title": title}));
    run_id(&created)
}

fn session(d: &Daemon) -> Value {
    d.call("overseer.session", json!({}))
}

fn wait_overseer_idle(d: &Daemon, secs: u64) -> Value {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        let s = session(d);
        let status = s["run_status"].as_str().unwrap_or("");
        if !s["run_id"].is_null() && !["queued", "starting", "running", "waiting_for_user"].contains(&status) {
            return s;
        }
        assert!(Instant::now() < deadline, "Overseer's run did not finish: {s}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Waits until the conversation has a message the predicate accepts.
fn wait_message(d: &Daemon, what: &str, secs: u64, pred: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        let all = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().cloned().unwrap_or_default();
        if let Some(m) = all.iter().find(|m| pred(m)) {
            return m.clone();
        }
        assert!(Instant::now() < deadline, "no message: {what}\n{}", all.iter().map(|m| format!("[{}] {}", m["source"], m["text"])).collect::<Vec<_>>().join("\n"));
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn replies(d: &Daemon) -> Vec<String> {
    d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().cloned().unwrap_or_default().iter().filter(|m| m["source"] == "overseer").map(|m| m["text"].as_str().unwrap_or("").to_string()).collect()
}

/// The SQL the tests use to put the daemon's store into a state a client cannot ask for.
fn sql(d: &Daemon, statement: &str) {
    let db = d.home.path().join("overseer.sqlite");
    let out = Command::new("sqlite3").args(["-cmd", ".timeout 5000"]).arg(&db).arg(statement).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
}

fn turns(d: &Daemon, run: &str) -> Vec<Value> {
    d.call("run.turns", json!({"run_id": run})).as_array().cloned().unwrap_or_default()
}

/// What Overseer's own run said and hit, for a failing assertion.
fn overseer_trace(d: &Daemon) -> String {
    let s = session(d);
    let run = s["run_id"].as_str().unwrap_or("").to_string();
    d.events(&run).iter().filter(|e| ["output", "error", "tool", "tool_result", "turn_started", "overseer_tool_call"].contains(&e["kind"].as_str().unwrap_or(""))).map(|e| format!("{} {}", e["kind"], serde_json::to_string(&e["payload"]).unwrap_or_default().chars().take(900).collect::<String>())).collect::<Vec<_>>().join("\n")
}

// ---------------------------------------------------------------------- AC-248

/// AC-248: an owner's message whose turn cannot start is not lost. It is kept, the conversation
/// says so in plain words, and it is sent again, as its own turn, once a turn can start.
#[test]
fn ac248_a_failed_turn_start_is_retried() {
    let r = tmp();
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    let s = wait_overseer_idle(&d, 30);
    let run = s["run_id"].as_str().unwrap().to_string();
    assert_eq!(replies(&d).len(), 1);
    // Overseer's scratch folder is taken away: its next turn cannot start.
    sql(&d, &format!("UPDATE workspaces SET removed_ms=1 WHERE id=(SELECT workspace_id FROM runs WHERE id='{run}')"));
    let sent = d.call("overseer.send", json!({"text": "Anything new?", "surface": "ctl"}));
    assert_eq!(sent["queued"], true, "the words are kept: {sent}");
    assert_eq!(session(&d)["pending"], 1);
    let note = wait_message(&d, "the words are kept", 10, |m| m["source"] == "system" && m["text"].as_str().unwrap_or("").contains("Your words are kept"));
    assert!(!note["text"].as_str().unwrap().contains("anyhow"), "{note}");
    // Still failing: tried again, and said once.
    std::thread::sleep(Duration::from_secs(5));
    let said = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().unwrap().iter().filter(|m| m["source"] == "system").count();
    assert_eq!(said, 1, "the reason is said once while it keeps failing");
    // The folder is back: the kept message goes out as a turn of its own and is answered.
    sql(&d, &format!("UPDATE workspaces SET removed_ms=NULL WHERE id=(SELECT workspace_id FROM runs WHERE id='{run}')"));
    let deadline = Instant::now() + Duration::from_secs(40);
    while (replies(&d).len() < 2 || session(&d)["pending"] != 0) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(250));
    }
    assert_eq!(session(&d)["pending"], 0, "the kept message went out\n{}", overseer_trace(&d));
    assert_eq!(replies(&d).len(), 2, "and was answered\n{}", overseer_trace(&d));
    assert!(turns(&d, &run).iter().any(|t| t["prompt"].as_str().unwrap_or("").ends_with("Anything new?")));
}

// ---------------------------------------------------------------------- AC-237

/// Overseer's own tools, as a harness would list them.
fn overseer_tools(d: &Daemon) -> Vec<Value> {
    let token = d.call("overseer.token", json!({"run_id": "t-overseer", "role": "overseer"}))["token"].as_str().unwrap().to_string();
    d.call("overseer.tools", json!({"token": token}))["tools"].as_array().unwrap().clone()
}

/// Sends the owner's words and waits for Overseer's answer; returns the open proposal it made.
fn ask_overseer(d: &Daemon, text: &str) -> Value {
    d.call("overseer.send", json!({"text": text, "surface": "ctl", "harness": "claude"}));
    std::thread::sleep(Duration::from_millis(200));
    let s = wait_overseer_idle(d, 60);
    s["proposals"].as_array().unwrap().last().cloned().unwrap_or_else(|| panic!("no proposal for {text:?}: {s}\n{}", overseer_trace(d)))
}

/// Says yes to a proposal and returns the agent it started.
fn yes_start(d: &Daemon, proposal: &Value) -> Value {
    let before: Vec<String> = d.runs().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect();
    let answer = d.call("overseer.answer", json!({"id": proposal["id"], "yes": true, "surface": "ctl", "by": "owner"}));
    assert_eq!(answer["state"], "yes", "{answer}");
    assert!(answer["result"].as_str().unwrap().contains("started"), "{answer}");
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(r) = d.runs().into_iter().find(|r| !before.contains(&r["id"].as_str().unwrap().to_string())) {
            return r;
        }
        assert!(Instant::now() < deadline, "no new agent after {answer}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// A daemon with Claude (the fixture) and Codex (the app-server fixture, with models to list),
/// and one agent in a repository so Overseer knows where to start new ones.
fn routing_daemon(r: &tempfile::TempDir) -> (Daemon, std::path::PathBuf, std::path::PathBuf) {
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let codex = codex_app_fixture();
    let d = overseer_daemon(&mode_file, &[("OVERSEER_CODEX_PATH", &codex), ("FIXTURE_MODE", "managed-models"), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,FIXTURE_MODE")]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let seed = claude_task(&d, &checkout, &mode_file, "echo", "Seed", "look around");
    d.wait_done(&seed, 30);
    std::fs::write(&mode_file, "overseer").unwrap();
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(&d, 30);
    (d, checkout, mode_file)
}

/// AC-237: the tool schema lists what a start can name (harness, model, account, effort,
/// permission mode) and Overseer can list the accounts to name one.
#[test]
fn ac237_the_start_schema_names_harness_model_account_effort_and_mode() {
    let d = Daemon::start(&[]);
    let tools = overseer_tools(&d);
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"accounts"), "{names:?}");
    let propose = tools.iter().find(|t| t["name"] == "propose").unwrap();
    let fields = &propose["inputSchema"]["properties"]["actions"]["items"]["properties"];
    for f in ["harness", "model", "profile", "effort", "permission_mode"] {
        assert!(fields.get(f).is_some(), "propose's start takes {f}: {fields}");
    }
    assert_eq!(fields["harness"]["enum"], json!(["claude", "codex", "opencode"]));
    let text = propose["description"].as_str().unwrap();
    assert!(text.contains("harness") && text.contains("Auto routing"), "{text}");
}

/// AC-237: the owner names the model, the account or the harness; the card says what was picked
/// and why, the reply says it in one line, and the run starts on exactly that.
#[test]
fn ac237_named_harness_model_and_account_start_there() {
    let _one = heavy();
    let r = tmp();
    let (d, _checkout, mode_file) = routing_daemon(&r);
    let work = d.call("profile.create", json!({"name": "Work", "harness": "claude"}))["id"].as_str().unwrap().to_string();
    std::fs::write(&mode_file, "echo").unwrap();

    // A named model.
    let p = ask_overseer(&d, "start an agent to write the notes with the model opus-fixture");
    let line = p["lines"][0].as_str().unwrap();
    assert!(line.contains("on Claude Code · opus-fixture"), "{line}");
    assert_eq!(p["actions"][0]["route"]["why"], "as asked");
    let run = yes_start(&d, &p);
    assert_eq!(run["harness"], "claude");
    assert_eq!(run["model"], "opus-fixture");
    let echo = d.wait_done(run["id"].as_str().unwrap(), 30);
    let _ = echo;
    let said = d.events(run["id"].as_str().unwrap()).iter().find(|e| e["kind"] == "output" && e["payload"]["text"].as_str().unwrap_or("").starts_with("ECHO ")).map(|e| e["payload"]["text"].as_str().unwrap().to_string()).unwrap();
    assert!(said.contains("\"--model\",\"opus-fixture\""), "the run's arguments: {said}");
    let reply = replies(&d).last().cloned().unwrap();
    assert!(reply.contains("opus-fixture") && reply.contains("as asked") && reply.lines().count() == 1, "one line says the pick and why: {reply}");

    // A named account ("my other account": Overseer lists the accounts and picks the other one).
    let p = ask_overseer(&d, "start an agent to draft the plan on my other account");
    assert!(p["lines"][0].as_str().unwrap().contains("Work"), "{p}");
    let run = yes_start(&d, &p);
    assert_eq!(run["profile_id"], work.as_str());
    assert_eq!(run["harness"], "claude");
    d.wait_done(run["id"].as_str().unwrap(), 30);

    // A named harness.
    let p = ask_overseer(&d, "start an agent to fix the tests on codex");
    assert!(p["lines"][0].as_str().unwrap().contains("Codex"), "{p}");
    let run = yes_start(&d, &p);
    assert_eq!(run["harness"], "codex-app");
    assert_eq!(run["profile_id"], "system-codex");
    let reply = replies(&d).last().cloned().unwrap();
    assert!(reply.contains("Codex"), "{reply}");
    d.wait_done(run["id"].as_str().unwrap(), 30);

    // A name that is not an account: refused with the accounts there are, nothing proposed.
    let refused = d.try_call("overseer.propose", json!({"actions": [{"action": "start", "repo": _checkout, "prompt": "x", "profile": "Nope"}], "source": "ctl"})).unwrap_err();
    assert!(refused.contains("no account named Nope") && refused.contains("Work"), "{refused}");
}

/// AC-107/AC-235: Talk to Overseer itself honors the exact account chosen by the owner; the
/// harness default is only the fallback when no profile ID is supplied.
#[test]
fn ac107_talk_to_overseer_starts_on_the_exact_selected_account() {
    let _one = heavy();
    let r = tmp();
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    let selected = d.call("profile.create", json!({"name": "Personal", "harness": "claude"}))["id"]
        .as_str()
        .unwrap()
        .to_string();

    let sent = d.call("overseer.send", json!({
        "text": "What is everyone doing?", "surface": "vscode", "harness": "claude",
        "profile_id": selected
    }));
    let run_id = sent["run_id"].as_str().unwrap();
    let run = d.call("state", json!({"include_hidden": true}))["runs"]
        .as_array().unwrap().iter().find(|run| run["id"] == run_id).unwrap().clone();
    assert_eq!(run["profile_id"], selected, "the chosen account reaches the hidden Overseer run: {run}");
}

/// AC-237: a start that names nothing follows Auto's route pick when Auto routing is on, and its
/// reason is on the card; with Auto routing off it runs on Overseer's own harness and says so.
#[test]
fn ac237_an_unnamed_start_follows_the_route_pick() {
    let _one = heavy();
    let r = tmp();
    let (d, _checkout, mode_file) = routing_daemon(&r);
    std::fs::write(&mode_file, "echo").unwrap();
    let p = ask_overseer(&d, "start an agent to tidy the readme");
    let action = &p["actions"][0];
    assert_eq!(action["route"]["how"], "auto", "{p}");
    let line = p["lines"][0].as_str().unwrap();
    assert!(line.contains("Auto's pick"), "the reason is on the card: {line}");
    assert!(!line.contains('_'), "in plain words: {line}");
    let run = yes_start(&d, &p);
    assert_eq!(run["harness"], action["harness"], "{run}");
    assert_eq!(run["model"], action["model"], "{run}");
    assert_eq!(run["profile_id"], action["profile_id"], "{run}");
    assert!(d.call("auto.usage.list", json!({"limit": 50})).is_object());
    d.wait_status(run["id"].as_str().unwrap(), |s| !["queued", "starting", "running"].contains(&s), 30);

    d.call("auto.mode.set", json!({"enabled": false}));
    let p = ask_overseer(&d, "start an agent to tidy the changelog");
    assert_eq!(p["actions"][0]["route"]["how"], "default", "{p}");
    assert_eq!(p["actions"][0]["route"]["why"], "Auto routing is off", "{p}");
    assert!(p["lines"][0].as_str().unwrap().ends_with("on Claude Code"), "{p}");
    assert!(replies(&d).last().unwrap().contains("Auto routing is off"), "the reply says why");
    let run = yes_start(&d, &p);
    assert_eq!(run["harness"], "claude");
    assert_eq!(run["profile_id"], "system-claude");
    d.wait_done(run["id"].as_str().unwrap(), 30);
}

// ---------------------------------------------------------------------- AC-239

/// The causes of the turns Overseer's run has taken, oldest first.
fn turn_causes(d: &Daemon) -> Vec<String> {
    let db = d.home.path().join("overseer.sqlite");
    let out = Command::new("sqlite3").args(["-cmd", ".timeout 5000"]).arg(&db).arg("SELECT cause FROM overseer_turns ORDER BY ts;").output().unwrap();
    String::from_utf8_lossy(&out.stdout).lines().map(str::to_string).collect()
}

fn trouble_turns(d: &Daemon) -> usize {
    turn_causes(d).iter().filter(|c| *c == "trouble").count()
}

/// Waits for Overseer's trouble turn number `n` to end with an open proposal whose first action
/// is `action` on `agent`.
fn wait_trouble_proposal(d: &Daemon, n: usize, action: &str, agent: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        if trouble_turns(d) >= n {
            let s = wait_overseer_idle(d, 60);
            if let Some(p) = s["proposals"].as_array().unwrap().iter().find(|p| p["actions"][0]["action"] == action && p["actions"][0]["agent"] == agent) {
                return p.clone();
            }
        }
        assert!(Instant::now() < deadline, "no {action} proposal for {agent} after trouble turn {n}: causes {:?}\n{}", turn_causes(d), overseer_trace(d));
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn trouble_card(d: &Daemon, agent: &str) -> Value {
    wait_message(d, "a trouble card", 30, |m| m["card"]["kind"] == "trouble" && m["card"]["agent"] == agent)
}

/// AC-239: a warning and pending messages are not answers from the agent.
#[test]
fn silence_waits_for_real_progress_before_warning_again() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    let run = claude_task(&d, &checkout, &mode_file, "gated-slow", "Quiet", "think hard");
    d.wait_status(&run, |s| s == "running", 20);
    let warnings = || {
        d.events(&run)
            .iter()
            .filter(|e| e["kind"] == "trouble" && e["payload"]["kind"] == "silent")
            .count()
    };
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let pending = || {
        db.query_row(
            "SELECT COUNT(*) FROM check_in_queue WHERE run_id=?1 AND reason='trouble:silent'",
            [&run],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    let wait = |ready: &dyn Fn() -> bool| {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !ready() {
            assert!(
                Instant::now() < deadline,
                "warnings {}, pending {}",
                warnings(),
                pending()
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    };
    wait_event(&d, &run, "first agent output", 15, |e| e["kind"] == "output");
    sql(
        &d,
        "INSERT OR REPLACE INTO meta(key, value) VALUES('overseer.silence_ms', '1500')",
    );
    wait(&|| warnings() == 1 && pending() == 1);
    assert_eq!(
        d.call("run.queue", json!({"run_id": run, "text": "keep this direction"}))["delivery"],
        "queued"
    );
    std::thread::sleep(Duration::from_millis(3500));
    assert_eq!(
        warnings(),
        1,
        "a silent agent should get one warning across multiple intervals"
    );
    assert_eq!(pending(), 1);

    // Progress retires only the silent check, leaving other reasons in this batch.
    db.execute(
        "INSERT INTO check_in_queue(run_id,reason,ts) VALUES(?1,'report:other',?2)",
        rusqlite::params![run, now_ms()],
    )
    .unwrap();
    db.execute("INSERT INTO events(ts,run_id,kind,source,confidence,payload) VALUES(?1,?2,'tool_result','harness','exact','{}')",
        rusqlite::params![now_ms(), run]).unwrap();
    wait(&|| pending() == 0);
    assert!(db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM check_in_queue WHERE run_id=?1 AND reason='report:other')",
            [&run],
            |r| r.get::<_, bool>(0)
        )
        .unwrap());
    wait(&|| warnings() == 2 && pending() == 1);
    let queued = d.call("run.queued", json!({"run_id": run}));
    assert_eq!(queued["queued"][0]["text"], "keep this direction");
    std::fs::write(r.path().join("mode.slow.gate"), "").unwrap();
    wait(&|| pending() == 0);
    wait(&|| turns(&d, &run).len() == 2);
    assert_eq!(turns(&d, &run)[1]["prompt"], "keep this direction");
    d.wait_done(&run, 15);
}

/// AC-239: a limited, a failed and a silent agent each come back to Overseer as one turn and one
/// card with a plain reason; Overseer offers the fix; "continue on the other account" goes on in
/// the same worktree on the second profile; no surface shows an error class or an HTTP code.
#[test]
fn ac239_stuck_failed_and_limited_agents_come_back_to_overseer() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[("FIXTURE_SLOW_MS", "60000"), ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE,FIXTURE_SLOW_MS")]);
    // Continuity off: with it on, a usage limit waits for its reset on the agent's own limit card
    // (handoff::park) instead of ending the run and coming back to Overseer.
    d.call("settings.set", json!({"values": {"enabled": false}}));
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let work = d.call("profile.create", json!({"name": "Work", "harness": "claude"}))["id"].as_str().unwrap().to_string();
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(&d, 30);

    // A usage limit: the card says so plainly and offers the other account; Overseer proposes it.
    let limited = claude_task(&d, &checkout, &mode_file, "ratelimit", "Limited", "write the API");
    assert_eq!(d.wait_done(&limited, 30)["status"], "failed");
    let card = trouble_card(&d, &limited);
    assert_eq!(card["text"], "Limited reached its account's usage limit.", "{card}");
    let shown = d.call("state", json!({}))["runs"].as_array().unwrap().iter().find(|x| x["id"] == limited.as_str()).unwrap()["plain_reason"].clone();
    assert_eq!(shown, "Reached its account's usage limit", "what every surface can show instead of the raw reason");
    assert!(card["card"]["offers"].as_array().unwrap().iter().any(|o| o["action"] == "continue" && o["profile"] == work.as_str()), "{card}");
    let p = wait_trouble_proposal(&d, 1, "continue", &limited);
    assert_eq!(p["actions"][0]["profile"], work.as_str());
    assert_eq!(trouble_turns(&d), 1, "one turn");
    let reply = replies(&d).last().cloned().unwrap();
    assert!(reply.contains("Limited reached its account's usage limit") && reply.contains("Work"), "{reply}");
    // Continue on the other account: the same worktree, the second profile.
    std::fs::write(&mode_file, "echo").unwrap();
    let yes = d.call("overseer.answer", json!({"id": p["id"], "yes": true, "surface": "ctl", "by": "owner"}));
    assert!(yes["result"].as_str().unwrap().contains("continued Limited on Claude Code (account Work)"), "{yes}");
    // An account switch keeps the agent's run (its thread, worktree and task) and goes on on Work.
    let next = d.runs().into_iter().find(|x| x["profile_id"] == work.as_str()).expect("a run on Work");
    assert_eq!(next["id"], limited.as_str(), "the same run, now on Work");
    assert_eq!(d.runs().into_iter().filter(|x| x["task_id"] == next["task_id"]).count(), 1, "no second run for the task");
    d.wait_done(&limited, 30);

    // A failure with its reason: said in the harness's own words, offered a retry.
    let broken = claude_task(&d, &checkout, &mode_file, "failed-reason", "Broken", "migrate the users");
    assert_eq!(d.wait_done(&broken, 30)["status"], "failed");
    let card = trouble_card(&d, &broken);
    assert_eq!(card["text"], "Broken failed: Migration failed: relation users_v2 does not exist.", "{card}");
    let p = wait_trouble_proposal(&d, 2, "retry", &broken);
    assert_eq!(trouble_turns(&d), 2, "one turn");
    std::fs::write(&mode_file, "echo").unwrap();
    let yes = d.call("overseer.answer", json!({"id": p["id"], "yes": true, "surface": "ctl", "by": "owner"}));
    assert!(yes["result"].as_str().unwrap().contains("retried Broken"), "{yes}");
    assert!(turns(&d, &broken).last().unwrap()["prompt"].as_str().unwrap().contains("migrate the users"), "the turn that did not finish, again");
    assert_eq!(d.wait_done(&broken, 30)["status"], "completed", "the retry went through");

    // Silence while running: stuck. At the Auto level Overseer does the fix itself (a stop).
    d.call("overseer.level", json!({"level": "auto"}));
    sql(&d, "INSERT OR REPLACE INTO meta(key, value) VALUES('overseer.silence_ms', '3000')");
    let quiet = claude_task(&d, &checkout, &mode_file, "slow", "Quiet", "think hard");
    d.wait_status(&quiet, |s| s == "running", 20);
    let card = trouble_card(&d, &quiet);
    assert_eq!(card["text"], "Quiet has said nothing for a while as it works.", "{card}");
    d.wait_status(&quiet, |s| s == "interrupted", 40);
    wait_overseer_idle(&d, 30);
    assert_eq!(trouble_turns(&d), 3, "one turn");
    let reply = replies(&d).last().cloned().unwrap();
    assert!(reply.starts_with("Quiet has said nothing") && reply.contains("and did"), "{reply}");

    // A failure that repeats is not a loop: at Auto, Overseer retries once by itself; the second
    // time the retry waits for the owner's yes.
    let again = claude_task(&d, &checkout, &mode_file, "failed-reason", "Again", "migrate the orders");
    let deadline = Instant::now() + Duration::from_secs(60);
    while turns(&d, &again).len() < 2 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(200));
    }
    assert_eq!(turns(&d, &again).len(), 2, "retried once by itself");
    let p = wait_trouble_proposal(&d, 5, "retry", &again);
    assert_eq!(p["state"], "open", "the second retry waits for a yes: {p}");
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(turns(&d, &again).len(), 2, "and nothing more ran");

    // No surface shows an error class or an HTTP code: the conversation, its cards, Overseer's
    // words and the agents' reasons in the daemon's state.
    // What is shown: each message's words and its card's reason and offers (not ids or times,
    // where "429" can appear by chance).
    let all: String = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().unwrap().iter().map(|m| format!("{} {} {}", m["text"].as_str().unwrap_or(""), m["card"]["reason"].as_str().unwrap_or(""), m["card"]["offers"].as_array().map(|o| o.iter().map(|x| x["label"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>().join(" ")).unwrap_or_default())).collect::<Vec<_>>().join("\n");
    let words = |t: &str| t.split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '[' && c != ']').map(str::to_string).collect::<Vec<_>>();
    let state = d.call("state", json!({}));
    let plain: Vec<String> = state["runs"].as_array().unwrap().iter().filter_map(|r| r["plain_reason"].as_str().map(str::to_string)).collect();
    assert!(plain.iter().any(|p| p.contains("users_v2")), "{plain:?}");
    for raw in ["[rate_limit]", "rate_limit", "429", "turn reported failure"] {
        let shown = |t: &str| if raw.contains(' ') { t.contains(raw) } else { words(t).iter().any(|w| w == raw) };
        assert!(!shown(&all), "{raw} in the conversation: {all}");
        assert!(plain.iter().all(|p| !shown(p)), "{raw} in a plain reason: {plain:?}");
    }
}

/// A proposal's state and result as the store holds them, open or closed.
fn proposal_state(d: &Daemon, id: &str) -> (String, String) {
    let db = d.home.path().join("overseer.sqlite");
    let out = Command::new("sqlite3").args(["-cmd", ".timeout 5000", "-separator", "\t"]).arg(&db).arg(format!("SELECT state, COALESCE(result,'') FROM overseer_proposals WHERE id='{id}';")).output().unwrap();
    let line = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let (state, result) = line.split_once('\t').unwrap_or((line.as_str(), ""));
    (state.to_string(), result.to_string())
}

fn wait_event(d: &Daemon, run: &str, what: &str, secs: u64, pred: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        if let Some(e) = d.events(run).into_iter().find(|e| pred(e)) {
            return e;
        }
        assert!(Instant::now() < deadline, "no event: {what}");
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// B5: a usage limit is one card in the agent's own chat that says when the limit resets and acts
/// in place. Its error and trouble events carry the reset the harness gave ("resets 5pm"); a retry
/// when it resets is scheduled and can be cancelled, and is sent when due; continuing on another
/// account goes on in the same worktree. Acting there closes Overseer's open proposal for the
/// same agent as already done.
#[test]
fn b5_the_limit_card_says_when_it_resets_and_acts_in_place() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    // Continuity off: this is the limit card's own path (retry at the reset, or another account);
    // with Continuity on the limit waits for its reset by itself (handoff::park).
    d.call("settings.set", json!({"values": {"enabled": false}}));
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    let work = d.call("profile.create", json!({"name": "Work", "harness": "claude"}))["id"].as_str().unwrap().to_string();
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(&d, 30);

    let limited = claude_task(&d, &checkout, &mode_file, "ratelimit-reset", "Limited", "write the API");
    assert_eq!(d.wait_done(&limited, 30)["status"], "failed");
    let now = now_ms();
    let errors: Vec<Value> = d.events(&limited).into_iter().filter(|e| e["kind"] == "error").collect();
    let resets = errors.iter().find_map(|e| e["payload"]["resets_at_ms"].as_i64()).unwrap_or_else(|| panic!("no reset on the limit's errors: {errors:?}"));
    assert!(resets > now + 2 * 3_600_000 - 120_000 && resets <= now + 3 * 3_600_000, "the next whole hour two to three hours away: {resets} at {now}");
    // The reset is the refusal's own rate_limit_info.resetsAt: no words are read for it.
    assert!(errors.iter().all(|e| e["payload"]["resets_text"].is_null()), "{errors:?}");
    let trouble = wait_event(&d, &limited, "the trouble event", 30, |e| e["kind"] == "trouble");
    assert_eq!(trouble["payload"]["resets_at_ms"], resets, "{trouble}");
    assert!(trouble["payload"]["offers"].as_array().unwrap().iter().any(|o| o["action"] == "continue" && o["profile"] == work.as_str()), "{trouble}");
    let card = trouble_card(&d, &limited);
    // The reset time is the payload's resets_at_ms (the card shows it); no words are made up for it.
    assert_eq!(card["text"], "Limited reached its account's usage limit.", "{card}");
    let p = wait_trouble_proposal(&d, 1, "continue", &limited);
    let pid = p["id"].as_str().unwrap().to_string();

    // Retry when it resets: scheduled, said in the chat, and cancelled. A retry is not what the
    // open proposal offers (another account), so it stays open.
    let s = d.call("run.limit_action", json!({"run_id": limited, "action": "retry_at", "at_ms": resets}));
    assert_eq!(s["scheduled_ms"], resets, "{s}");
    wait_event(&d, &limited, "the scheduled retry", 10, |e| e["kind"] == "limit_retry" && e["payload"]["state"] == "scheduled" && e["payload"]["at_ms"] == resets);
    assert_eq!(d.call("run.limit_action", json!({"run_id": limited, "action": "cancel_retry"}))["cancelled"], true);
    wait_event(&d, &limited, "the cancelled retry", 10, |e| e["kind"] == "limit_retry" && e["payload"]["state"] == "cancelled");
    assert_eq!(proposal_state(&d, &pid).0, "open");

    // Continue on Work from the card: the same task and worktree; Overseer's proposal closes.
    std::fs::write(&mode_file, "echo").unwrap();
    let moved = d.call("run.limit_action", json!({"run_id": limited, "action": "continue", "profile": work}));
    let next = d.run(moved["successor"].as_str().unwrap_or_else(|| panic!("{moved}")));
    // An account switch keeps the agent's run, so the same worktree and chat go on on Work.
    assert_eq!((next["id"].as_str(), next["profile_id"].as_str()), (Some(limited.as_str()), Some(work.as_str())), "{moved}");
    let (state, result) = proposal_state(&d, &pid);
    assert_eq!((state.as_str(), result.as_str()), ("stale", "Already done by you: Limited was continued on another account."));
    d.wait_done(next["id"].as_str().unwrap(), 30);

    // A retry when the limit resets is sent then: the turn that hit the limit, again; Overseer's
    // proposal for that agent closes as done.
    let again = claude_task(&d, &checkout, &mode_file, "ratelimit-reset", "Again", "write the docs");
    assert_eq!(d.wait_done(&again, 30)["status"], "failed");
    let p = wait_trouble_proposal(&d, 2, "continue", &again);
    std::fs::write(&mode_file, "echo").unwrap();
    d.call("run.limit_action", json!({"run_id": again, "action": "retry_at", "at_ms": now_ms() + 1500}));
    wait_event(&d, &again, "the retry sent at the reset", 30, |e| e["kind"] == "limit_retry" && e["payload"]["state"] == "sent");
    assert_eq!(d.wait_done(&again, 30)["status"], "completed");
    let sent = turns(&d, &again);
    assert_eq!(sent.len(), 2, "one retry");
    assert!(sent[1]["prompt"].as_str().unwrap().contains("write the docs"), "the turn that hit the limit, again");
    let (state, result) = proposal_state(&d, p["id"].as_str().unwrap());
    assert_eq!((state.as_str(), result.as_str()), ("stale", "Already done by you: Again was sent again."));
}

// ---------------------------------------------------------------------- AC-238

fn done_card(d: &Daemon, agent: &str) -> Value {
    wait_message(d, "a done card", 60, |m| m["card"]["kind"] == "done" && m["card"]["agent"] == agent)
}

fn open_proposal_for(d: &Daemon, action: &str, agent: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(40);
    loop {
        let s = wait_overseer_idle(d, 60);
        if let Some(p) = s["proposals"].as_array().unwrap().iter().find(|p| p["actions"][0]["action"] == action && p["actions"][0]["agent"] == agent) {
            return p.clone();
        }
        assert!(Instant::now() < deadline, "no open {action} proposal for {agent}: {s}\n{}", overseer_trace(d));
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// AC-238: when an agent finishes, Overseer reads its final message, whole diff and test output,
/// says whether it did what was asked (citing the tests) and proposes the next step from a turn
/// the owner did not start: the merge when the tests pass, a fix message when one fails. Neither
/// happens without the owner's yes at Ask first.
#[test]
fn ac238_overseer_checks_finished_work_and_offers_the_next_step() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    sql(&d, "INSERT OR REPLACE INTO meta(key, value) VALUES('overseer.grace_ms', '500')");
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(&d, 30);
    let head_before = git(&checkout, &["rev-parse", "HEAD"]);

    // Finished with passing tests: "did it", the test output cited, a merge proposed.
    let good = claude_task(&d, &checkout, &mode_file, "tested", "Totals", "add a total() function with tests");
    assert_eq!(d.wait_done(&good, 30)["status"], "completed");
    let card = done_card(&d, &good);
    let text = card["text"].as_str().unwrap();
    assert!(text.starts_with("Totals did it: ") && text.contains("npm test") && text.contains("3 passing"), "{card}");
    assert_eq!(card["card"]["did_it"], true);
    assert_eq!(card["card"]["tests"]["ok"], true, "{card}");
    assert_eq!(card["card"]["tests"]["command"], "npm test");
    let merge = open_proposal_for(&d, "merge_back", &good);
    assert_eq!(merge["cause"], "check_in", "from a turn the owner did not start: {merge}");
    // What Overseer read: the final message in full, the whole diff and the test output.
    let overseer = session(&d)["run_id"].as_str().unwrap().to_string();
    let prompt = turns(&d, &overseer).iter().map(|t| t["prompt"].as_str().unwrap_or("").to_string()).find(|p| p.contains("\"finished\"")).expect("a check-in with the finished work");
    for seen in ["Added total() in src/total.js with three tests; npm test passes.", "+module.exports = (a, b) => a + b;", "3 passing"] {
        assert!(prompt.contains(seen), "the check-in carries {seen:?}: {prompt}");
    }

    // Finished with a failing test: "not yet", the failure cited, a fix message proposed.
    let bad = claude_task(&d, &checkout, &mode_file, "tested-fail", "Negatives", "make total() handle negatives");
    assert_eq!(d.wait_done(&bad, 30)["status"], "completed");
    let card = done_card(&d, &bad);
    let text = card["text"].as_str().unwrap();
    assert!(text.starts_with("Negatives is not done yet: ") && text.contains("AssertionError"), "{card}");
    assert_eq!(card["card"]["did_it"], false);
    let fix = open_proposal_for(&d, "message", &bad);
    assert!(fix["actions"][0]["text"].as_str().unwrap().contains("npm test` fails"), "{fix}");

    // Nothing happened without a yes: no merge, no message.
    std::thread::sleep(Duration::from_secs(2));
    assert_eq!(git(&checkout, &["rev-parse", "HEAD"]), head_before, "not merged");
    assert_eq!(turns(&d, &bad).len(), 1, "no fix message sent");
    let s = session(&d);
    for p in [&merge, &fix] {
        assert!(s["proposals"].as_array().unwrap().iter().any(|o| o["id"] == p["id"] && o["state"] == "open"), "still waiting: {p}");
    }
    // The owner's yes sends the fix.
    std::fs::write(&mode_file, "echo").unwrap();
    let yes = d.call("overseer.answer", json!({"id": fix["id"], "yes": true, "surface": "ctl", "by": "owner"}));
    assert_eq!(yes["state"], "yes", "{yes}");
    assert!(turns(&d, &bad).last().unwrap()["prompt"].as_str().unwrap().contains("Please fix it"));
    // An archive stays the owner's own to ask for: a check-in cannot propose it.
    sql(&d, "UPDATE overseer_sessions SET last_cause='check_in'");
    let refused = d.try_call("overseer.propose", json!({"actions": [{"action": "archive", "agent": good}], "source": "ctl"})).unwrap_err();
    assert!(refused.contains("only when the owner asks"), "{refused}");
}

// ---------------------------------------------------------------------- AC-253

/// AC-253: eight agents finish across two repositories while Talk to Overseer is closed; opening
/// it leads with one line grouped by repository and outcome, as the newest message; asking
/// "what happened while I was away" gives the same line with no model turn; a visit with nothing
/// new adds nothing.
#[test]
fn ac253_overseer_leads_with_what_happened_while_you_were_away() {
    let r = tmp();
    let site = repo(&r.path().join("site"));
    let notes = repo(&r.path().join("notes"));
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    // The owner looks, then closes it.
    let first = d.call("overseer.visit", json!({"surface": "vscode"}));
    assert!(first["message"].is_null(), "nothing to say yet: {first}");
    std::thread::sleep(Duration::from_millis(50));
    let mut runs = Vec::new();
    for i in 0..4 {
        runs.push(run_id(&d.generic(&site, "worktree", "/bin/sh", &["-c", &format!("echo site {i}")])));
    }
    runs.push(run_id(&d.generic(&site, "worktree", "/bin/sh", &["-c", "exit 3"])));
    for i in 0..3 {
        runs.push(run_id(&d.generic(&notes, "worktree", "/bin/sh", &["-c", &format!("echo notes {i}")])));
    }
    for run in &runs {
        d.wait_done(run, 30);
    }
    // Reopened: the line leads.
    let visit = d.call("overseer.visit", json!({"surface": "vscode"}));
    let line = "While you were away: 4 finished and 1 failed in site; 3 finished in notes.";
    assert_eq!(visit["summary"]["text"], line, "{visit}");
    let messages = d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().unwrap().clone();
    let newest = messages.last().unwrap();
    assert_eq!(newest["text"], line);
    assert_eq!(newest["card"]["kind"], "while_away");
    assert_eq!(newest["card"]["groups"].as_array().unwrap().len(), 2, "{newest}");
    // A second surface opening it now: nothing new, nothing added.
    let again = d.call("overseer.visit", json!({"surface": "phone"}));
    assert!(again["message"].is_null(), "{again}");
    assert_eq!(d.call("overseer.messages", json!({"after": 0, "limit": 500}))["messages"].as_array().unwrap().len(), messages.len());
    // Asked: the same line, from the daemon, no model turn.
    let asked = d.call("overseer.send", json!({"text": "What happened while I was away?", "surface": "vscode", "harness": "claude"}));
    assert_eq!(asked["reply"]["text"], line, "{asked}");
    assert!(session(&d)["run_id"].is_null(), "no model turn");
}

/// AC-248: an agent's question asked while Overseer is at its daily cap is kept, not deleted, and
/// answered once Overseer may take a turn again.
#[test]
fn ac248_a_question_at_the_daily_cap_is_kept() {
    let _one = heavy();
    let r = tmp();
    let checkout = repo(&r.path().join("repo"));
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    d.call("overseer.level", json!({"level": "steer"}));
    d.call("agent.channel", json!({"default": "on", "by": "owner"}));
    d.call("overseer.send", json!({"text": "What is everyone doing?", "surface": "ctl", "harness": "claude"}));
    let s = wait_overseer_idle(&d, 30);
    // At the cap: one turn a day, and one already taken by itself.
    d.call("overseer.cap", json!({"cap": 1}));
    sql(&d, &format!("INSERT INTO overseer_turns(ts, session_id, cause, turn_id) VALUES({}, '{}', 'check_in', NULL)", now_ms(), s["id"].as_str().unwrap()));
    let asker = claude_task(&d, &checkout, &mode_file, "channel", "Asker", "ask: which port does the API use?");
    d.wait_done(&asker, 40);
    let answered = || d.call("channel.messages", json!({"run_id": asker}))["messages"].as_array().unwrap().iter().find(|m| m["kind"] == "ask").and_then(|m| m["answer"].as_str().map(str::to_string));
    std::thread::sleep(Duration::from_secs(8));
    assert!(answered().is_none(), "no turn at the cap");
    wait_message(&d, "the cap is said", 10, |m| m["text"].as_str().unwrap_or("").starts_with("At the cap"));
    let kept: usize = {
        let out = Command::new("sqlite3").arg(d.home.path().join("overseer.sqlite")).arg("SELECT COUNT(*) FROM check_in_queue WHERE reason LIKE 'ask:%'").output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
    };
    assert_eq!(kept, 1, "the question is kept at the cap");
    // The cap is raised: the question gets its turn.
    d.call("overseer.cap", json!({"cap": 10}));
    let deadline = Instant::now() + Duration::from_secs(40);
    while answered().is_none() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(250));
    }
    assert!(answered().is_some_and(|a| a.contains("From the roster")), "answered once Overseer may take a turn\n{}", overseer_trace(&d));
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

// ---------------------------------------------------------------------- AC-231

/// The first turn's prompt of an agent Overseer started (what the harness received: the fixture
/// in echo mode says it back).
fn echoed_prompt(d: &Daemon, run: &str) -> String {
    d.wait_done(run, 30);
    let said = d.events(run).iter().find(|e| e["kind"] == "output" && e["payload"]["text"].as_str().unwrap_or("").starts_with("ECHO ")).map(|e| e["payload"]["text"].as_str().unwrap().to_string()).unwrap_or_else(|| panic!("no echo from {run}"));
    let echo: Value = serde_json::from_str(said.trim_start_matches("ECHO ")).unwrap();
    echo["text"].as_str().unwrap().to_string()
}

/// AC-231: a conversation that names a file in another repository, then starts an agent: the
/// agent's prompt cites the file, names the repository and carries what the owner said, though
/// the request itself ("Please add the login page.") says none of it. The agent's chat shows what
/// was added. Both start paths: Auto's pick and Overseer's own harness.
#[test]
fn ac231_agents_start_with_what_overseer_knows() {
    let _one = heavy();
    let r = tmp();
    let site = repo(&r.path().join("site"));
    let api = repo(&r.path().join("api"));
    std::fs::create_dir_all(api.join("src")).unwrap();
    std::fs::write(api.join("src/login.rs"), "pub fn login() {}\n").unwrap();
    std::fs::write(api.join("src/session.rs"), "pub fn session() {}\n").unwrap();
    let mode_file = r.path().join("mode");
    let d = overseer_daemon(&mode_file, &[]);
    d.call("agent.cadence", json!({"cadence": "off", "by": "owner"}));
    // An agent in the site, so Overseer knows where new work goes.
    let seed = claude_task(&d, &site, &mode_file, "echo", "Seed", "look around");
    d.wait_done(&seed, 30);
    std::fs::write(&mode_file, "overseer").unwrap();
    let login = api.join("src/login.rs").display().to_string();
    d.call("overseer.send", json!({"text": format!("The login endpoint lives in {login}. The page must call it, not guess."), "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(&d, 30);

    // A start on Auto's pick (or Overseer's own harness when Auto has none).
    std::fs::write(&mode_file, "echo").unwrap();
    let p = ask_overseer(&d, "start an agent to add the login page");
    let run = yes_start(&d, &p);
    let run_id = run["id"].as_str().unwrap().to_string();
    let prompt = echoed_prompt(&d, &run_id);
    assert!(prompt.contains("Please add the login page."), "the request itself: {prompt}");
    assert!(prompt.contains(&login), "the file named in another repository is cited: {prompt}");
    assert!(prompt.contains(&format!("api at {} (another repository)", api.display())), "the other repository is named: {prompt}");
    assert!(prompt.contains("The page must call it, not guess."), "what the owner said: {prompt}");
    // Shown in the agent's chat, like a briefing; nothing added unseen.
    let shown = d.events(&run_id).into_iter().find(|e| e["kind"] == "briefing" && e["payload"]["how"] == "context").expect("the context is shown in the agent's chat");
    assert!(shown["payload"]["text"].as_str().unwrap().contains(&login));
    assert_eq!(shown["payload"]["line"], "Overseer added what it knows");

    // Auto routing off: the start runs on Overseer's own harness; a file named by its
    // repository's name ("api/src/session.rs") is found there.
    d.call("auto.mode.set", json!({"enabled": false}));
    std::fs::write(&mode_file, "overseer").unwrap();
    d.call("overseer.send", json!({"text": "Sessions are kept by api/src/session.rs.", "surface": "ctl", "harness": "claude"}));
    wait_overseer_idle(&d, 30);
    std::fs::write(&mode_file, "echo").unwrap();
    let p = ask_overseer(&d, "start an agent to add the sign-out button");
    assert_eq!(p["actions"][0]["route"]["how"], "default", "{p}");
    let run = yes_start(&d, &p);
    let prompt = echoed_prompt(&d, run["id"].as_str().unwrap());
    assert!(prompt.contains(&format!("{}/src/session.rs", api.display())) && prompt.contains(&login), "both files, in full: {prompt}");
    assert!(!prompt.contains(&format!("{}/src/session.rs", site.display())), "never placed in the wrong repository: {prompt}");
}
