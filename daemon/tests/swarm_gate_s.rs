//! Swarm with Gate S (Overseer) present: S5's Overseer faults. Overseer sees a
//! swarm as one agent, its director. A message, redirect or hold Overseer aims
//! at a Swarm worker is refused and offered as an advisory to the director,
//! which alone assigns that worker's job (SWARM-60, S5).
//!
//! The director and workers are the scripted S0 fixture launched through the
//! normal start (`fixtures/swarm/s0-start-v1`); no provider account is used.

mod common;
use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

struct World {
    d: Daemon,
    checkout: PathBuf,
    trace: PathBuf,
    gate: PathBuf,
    _temp: tempfile::TempDir,
}

fn world() -> World {
    let temp = tmp();
    let checkout = repo(&temp.path().join("atlas"));
    let trace = temp.path().join("director-trace.jsonl");
    let gate = temp.path().join("gate");
    let fixture = repo_root().join("fixtures/swarm/s0-start-v1");
    let config = json!({"program":"/usr/bin/python3","args":[fixture.join("director.py"),trace,gate]})
        .to_string();
    let d = Daemon::start(&[("OVERSEER_SWARM_FIXTURE_DIRECTOR", config.as_str())]);
    World { d, checkout, trace, gate, _temp: temp }
}

fn db(d: &Daemon) -> rusqlite::Connection {
    let conn = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    conn.busy_timeout(Duration::from_secs(10)).unwrap();
    conn
}

fn wait_trace(path: &Path, step: &str, secs: u64) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    loop {
        let text = std::fs::read_to_string(path).unwrap_or_default();
        if text.lines().any(|line| serde_json::from_str::<Value>(line).unwrap()["step"] == step) {
            return;
        }
        assert!(Instant::now() < deadline, "director never reached {step}: {text}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Start the S0 swarm through the normal start and wait until its three
/// workers run. Returns (swarm run, director's run, one worker's run).
fn running_swarm(w: &World) -> (String, String, String) {
    w.d.call("agents.limit.set", json!({"max_active":5}));
    w.d.call("swarm.policy.set", json!({"scope":"application","allowed_targets":["fixture-local"]}));
    let params = json!({"category":"Backend security",
        "objective":"Audit Atlas tenant isolation; report bugs, don't change application code",
        "repositories":[w.checkout],"allowed_targets":["fixture-local"]});
    let back = w.d.call("swarm.start", params.clone());
    let mut confirm = params;
    confirm["request_id"] = json!("gate-s-start");
    confirm["confirm_readback_sha256"] = back["readback_sha256"].clone();
    let started = w.d.call("swarm.start", confirm);
    assert_eq!(started["status"], "started", "{started}");
    let run = started["run"]["id"].as_str().unwrap().to_string();
    let director = started["director"]["overseer_run_id"].as_str().unwrap().to_string();
    wait_trace(&w.trace, "dispatched", 30);
    let worker: String = db(&w.d).query_row("SELECT overseer_run_id FROM swarm_worker_launches
        WHERE run_id=?1 AND job_id='tasks'", [&run], |r| r.get(0)).unwrap();
    (run, director, worker)
}

/// The owner is the one who asked (a Confirm or owner-asked action is allowed).
fn owner_asked(d: &Daemon) {
    d.call("overseer.session", json!({}));
    db(d).execute("UPDATE overseer_sessions SET last_cause='owner'", []).unwrap();
}

/// S5 "Overseer tries to redirect or hold J2 directly": each action that
/// would steer a Swarm worker (message, redirect, hold, release, stop,
/// guardrail, area, report, cadence, and a watch that would hold it) is
/// refused before any proposal, at every level, and the refusal names the
/// director to send it to. Nothing reaches the worker: no queued message,
/// hold, guardrail or area row, and it keeps running. Pinning it, and a
/// read-only watch, are not steering. The same words to the director go
/// out as Overseer's message with their source (the proposal and who said
/// yes) recorded.
#[test]
fn overseer_actions_aimed_at_a_swarm_worker_are_refused_and_offered_to_the_director() {
    let w = world();
    let (run, director, worker) = running_swarm(&w);
    owner_asked(&w.d);
    let director_title: String = db(&w.d).query_row("SELECT title FROM runs WHERE id=?1", [&director],
        |r| r.get(0)).unwrap();
    for level in ["ask_first", "steer", "auto"] {
        w.d.call("overseer.level", json!({"level":level}));
        for action in [
            json!({"action":"message","agent":worker,"text":"also check DELETE /tasks"}),
            json!({"action":"redirect","agent":worker,"text":"switch to attachments"}),
            json!({"action":"hold","agent":worker,"reason":"wait for the attachment trace"}),
            json!({"action":"release","agent":worker}),
            json!({"action":"stop","agent":worker}),
            json!({"action":"guardrail","agent":worker,"words":"stay in routes/","allow":["routes"]}),
            json!({"action":"area","agent":worker,"paths":["routes"]}),
            json!({"action":"report","agent":worker}),
            json!({"action":"cadence","agent":worker,"cadence":"5m"}),
            json!({"action":"watch","agent":worker,"brief":"watch it","hold_on_stop":true}),
        ] {
            let err = w.d.try_call("overseer.propose", json!({"actions":[action],"source":"test"}))
                .unwrap_err();
            assert!(err.contains("Swarm worker"), "{level} {action}: {err}");
            assert!(err.contains(&director) && err.contains(&director_title),
                "the refusal offers the director as the destination: {err}");
        }
    }
    let db = db(&w.d);
    for (table, column) in [("queued_messages", "run_id"), ("holds", "run_id"), ("areas", "run_id"),
        ("guardrails", "run_id")] {
        let n: i64 = db.query_row(&format!("SELECT COUNT(*) FROM {table} WHERE {column}=?1"), [&worker],
            |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "nothing reached the worker through {table}");
    }
    let proposals: i64 = db.query_row("SELECT COUNT(*) FROM overseer_proposals", [], |r| r.get(0)).unwrap();
    assert_eq!(proposals, 0, "a refused action makes no proposal");
    assert_eq!(w.d.run(&worker)["status"], "running");
    // Looking is not steering.
    w.d.call("overseer.level", json!({"level":"ask_first"}));
    let pin = w.d.call("overseer.propose", json!({"actions":[{"action":"pin","agent":worker}],"source":"test"}));
    assert_eq!(pin["state"], "open", "{pin}");

    // The advisory goes to the director, with its source: an envelope in the
    // swarm's durable director inbox from `overseer`, naming the proposal and
    // who said yes, and no job or attempt. It is not an ordinary follow-up and
    // changes no assignment. Answering the same proposal again adds nothing.
    // A job and the runs inside it move from starting to running on their own; let every one of
    // them settle before the snapshot (a nested run still "starting" changed it on a loaded Mac).
    let settle = std::time::Instant::now();
    let jobs_before = loop {
        let jobs = w.d.call("swarm.jobs", json!({"id":run}));
        if !jobs.to_string().contains(r#""status":"starting""#) { break jobs; }
        assert!(settle.elapsed() < std::time::Duration::from_secs(20), "the swarm's jobs never left starting: {jobs}");
        std::thread::sleep(std::time::Duration::from_millis(100));
    };
    let revision_before = w.d.call("swarm.get", json!({"id":run}))["revision"].clone();
    let proposed = w.d.call("overseer.propose", json!({"actions":[{"action":"message","agent":director,
        "text":"Advisory about the tasks worker: also check DELETE /tasks"}],"source":"test"}));
    let answered = w.d.call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    assert_eq!(answered["state"], "yes", "{answered}");
    assert!(answered["result"].as_str().unwrap().contains("as an advisory"), "{answered}");
    assert!(w.d.try_call("overseer.answer", json!({"id":proposed["proposal"],"yes":true,
        "surface":"ctl","by":"owner"})).unwrap_err().contains("already_answered"));
    let rows: Vec<(String, Option<String>, Option<String>, String, String)> = {
        let mut stmt = db.prepare("SELECT sender,job_id,attempt_id,kind,payload FROM swarm_messages
            WHERE run_id=?1 AND sender='overseer'").unwrap();
        let rows = stmt.query_map([&run], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .unwrap().map(Result::unwrap).collect();
        rows
    };
    assert_eq!(rows.len(), 1, "{rows:?}");
    let (sender, job, attempt, kind, payload) = &rows[0];
    assert_eq!((sender.as_str(), job, attempt, kind.as_str()), ("overseer", &None, &None, "advisory"));
    let payload: Value = serde_json::from_str(payload).unwrap();
    assert_eq!((payload["source"].as_str(), payload["proposal"].as_str(), payload["approved_by"].as_str()),
        (Some("overseer"), proposed["proposal"].as_str(), Some("owner")), "{payload}");
    let queued: i64 = db.query_row("SELECT COUNT(*) FROM queued_messages WHERE run_id=?1", [&director],
        |r| r.get(0)).unwrap();
    assert_eq!(queued, 0, "not an ordinary follow-up");
    assert_eq!(w.d.call("swarm.jobs", json!({"id":run})), jobs_before, "the advisory changes no job or assignment");
    assert_eq!(w.d.call("swarm.get", json!({"id":run}))["revision"], revision_before);
    let advisory_events = w.d.events(&director).iter().filter(|e| e["kind"] == "swarm_advisory").count();
    assert_eq!(advisory_events, 1);
    std::fs::write(&w.gate, "open").unwrap();
    let finished = w.d.wait_done(&director, 60);
    assert_eq!(finished["status"], "completed", "{finished}");
    assert_eq!(w.d.call("swarm.get", json!({"id":run}))["status"], "completed");
}

/// AC-185: starting a swarm from the Overseer conversation is a Confirm action.
/// The proposal freezes the Swarm subsystem's own read-back; nothing exists before
/// the owner's yes, and that yes launches exactly one swarm and records its source.
#[test]
fn the_owner_can_start_a_swarm_from_overseers_read_back() {
    let w = world();
    w.d.call("agents.limit.set", json!({"max_active":5}));
    w.d.call("swarm.policy.set", json!({"scope":"application","allowed_targets":["fixture-local"]}));
    owner_asked(&w.d);
    w.d.call("overseer.level", json!({"level":"auto"}));
    let action = json!({"action":"swarm","op":"start","category":"Backend security",
        "objective":"Audit Atlas tenant isolation; report bugs, don't change application code",
        "repositories":[w.checkout],"allowed_targets":["fixture-local"]});
    let proposal = w.d.call("overseer.propose", json!({"actions":[action.clone()],"source":"test"}));
    assert_eq!((proposal["state"].as_str(), proposal["done"].as_bool()),
        (Some("open"), Some(false)), "{proposal}");
    let card = w.d.call("overseer.card", json!({"id":proposal["proposal"]}));
    assert_eq!(card["actions"][0]["class"], "confirm", "{card}");
    assert_eq!(card["actions"][0]["start_readback_sha256"].as_str().map(str::len), Some(64), "{card}");
    assert!(card["actions"][0]["title"].as_str().unwrap_or("").contains("Backend security"), "{card}");
    assert_eq!(db(&w.d).query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row.get::<_, i64>(0)).unwrap(),
        0, "the read-back creates no swarm before the yes");

    // The exact read-back is the approval boundary. A changed agent ceiling changes
    // the read-back, so the stale yes starts nothing and the owner must be asked again.
    w.d.call("agents.limit.set", json!({"max_active":6}));
    let stale = w.d.call("overseer.answer", json!({"id":proposal["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    assert_eq!(stale["state"], "yes", "{stale}");
    assert!(stale["result"].as_str().unwrap_or("").contains("readback_changed"), "{stale}");
    assert_eq!(db(&w.d).query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row.get::<_, i64>(0)).unwrap(),
        0, "a stale yes starts no swarm");
    let proposal = w.d.call("overseer.propose", json!({"actions":[action],"source":"test"}));

    let yes = w.d.call("overseer.answer", json!({"id":proposal["proposal"],"yes":true,
        "surface":"ctl","by":"owner"}));
    assert_eq!(yes["state"], "yes", "{yes}");
    assert!(yes["result"].as_str().unwrap_or("").contains("started the"), "{yes}");
    let (run, director): (String, String) = db(&w.d).query_row(
        "SELECT s.id,o.overseer_run_id FROM swarm_runs s JOIN swarm_director_owners o ON o.run_id=s.id",
        [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    assert_eq!(db(&w.d).query_row("SELECT COUNT(*) FROM swarm_runs", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
    let event = w.d.events(&director).into_iter()
        .find(|event| event["kind"] == "overseer_action" && event["payload"]["op"] == "start")
        .expect("the director sees the start");
    assert_eq!((event["source"].as_str(), event["payload"]["swarm_run_id"].as_str(), event["payload"]["by"].as_str()),
        (Some("overseer"), Some(run.as_str()), Some("owner")), "{event}");
    assert!(w.d.try_call("overseer.answer", json!({"id":proposal["proposal"],"yes":true,
        "surface":"ctl","by":"owner"})).unwrap_err().contains("already_answered"));
    wait_trace(&w.trace, "dispatched", 30);
    std::fs::write(&w.gate, "open").unwrap();
    assert_eq!(w.d.wait_done(&director, 60)["status"], "completed");
}

/// SWARM-20 and S5's "Overseer asks to raise this one's active limit while on
/// Auto": Overseer controls a swarm only through the swarm's own controls,
/// with the same daemon methods as the owner. At the Auto level a pause that
/// Overseer starts by itself happens at once; resume, a raised worker limit and
/// changed requirements are refused unless the owner asked, and when the owner
/// asks they wait for the owner's yes. A lowered limit and Stop are Steer.
/// A self-start is still refused because only the owner may ask for one. Each
/// carried-out action is recorded with its proposal and who said yes.
#[test]
fn overseer_controls_a_swarm_only_through_its_controls_and_confirms_what_commits_more() {
    let w = world();
    let (run, director, _worker) = running_swarm(&w);
    w.d.call("overseer.session", json!({}));
    w.d.call("overseer.level", json!({"level":"auto"}));
    let cause = |who: &str| db(&w.d).execute("UPDATE overseer_sessions SET last_cause=?1", [who]).unwrap();
    let propose = |action: Value| w.d.try_call("overseer.propose", json!({"actions":[action],"source":"test"}));
    let status = || w.d.call("swarm.get", json!({"id":run}))["status"].as_str().unwrap().to_string();
    let ceiling = w.d.call("swarm.get", json!({"id":run}))["policy"]["effective"]["max_workers"].as_i64().unwrap();
    // Overseer by itself, at Auto: pausing reduces work and happens at once.
    cause("check_in");
    let paused = propose(json!({"action":"swarm","swarm":run,"op":"pause"})).unwrap();
    assert_eq!(paused["done"], true, "{paused}");
    assert_eq!(status(), "paused");
    let pause_event = w.d.events(&director).into_iter()
        .find(|event| event["kind"] == "overseer_action" && event["payload"]["op"] == "pause")
        .expect("the director sees Overseer's pause");
    assert_eq!(pause_event["source"], "overseer", "{pause_event}");
    // What commits more is refused unless the owner asked.
    for action in [json!({"action":"swarm","swarm":run,"op":"resume"}),
        json!({"action":"swarm","swarm":run,"op":"limit","max_workers":ceiling + 1}),
        json!({"action":"swarm","swarm":run,"op":"requirements","text":"also audit exports"})] {
        let err = propose(action.clone()).unwrap_err();
        assert!(err.contains("only when the owner asks"), "{action}: {err}");
    }
    let self_start = json!({"action":"swarm","op":"start","category":"Backend security",
        "objective":"Audit more routes","repositories":[w.checkout],"allowed_targets":["fixture-local"]});
    assert!(propose(self_start).unwrap_err().contains("only when the owner asks"));
    assert_eq!(status(), "paused");
    // The owner asks: still a read-back that waits for the owner's yes, even at Auto.
    cause("owner");
    let resume = propose(json!({"action":"swarm","swarm":run,"op":"resume"})).unwrap();
    assert_eq!((resume["done"].as_bool(), resume["state"].as_str()), (Some(false), Some("open")), "{resume}");
    assert_eq!(status(), "paused", "nothing happens before the yes");
    let yes = w.d.call("overseer.answer", json!({"id":resume["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    assert_eq!(yes["state"], "yes", "{yes}");
    assert_eq!(status(), "running");
    let before = w.d.call("swarm.get", json!({"id":run}))["policy"]["effective"]["max_workers"].as_i64().unwrap();
    let raise = propose(json!({"action":"swarm","swarm":run,"op":"limit","max_workers":before + 2})).unwrap();
    assert_eq!(raise["state"], "open", "raising the limit waits for a yes: {raise}");
    assert_eq!(w.d.call("swarm.get", json!({"id":run}))["policy"]["effective"]["max_workers"], before);
    w.d.call("overseer.answer", json!({"id":raise["proposal"],"yes":false,"surface":"ctl","by":"owner"}));
    assert_eq!(w.d.call("swarm.get", json!({"id":run}))["policy"]["effective"]["max_workers"], before, "a no changes nothing");
    // Lowering the limit reduces work: Steer.
    cause("check_in");
    let lower = propose(json!({"action":"swarm","swarm":run,"op":"limit","max_workers":2})).unwrap();
    assert_eq!(lower["done"], true, "{lower}");
    assert_eq!(w.d.call("swarm.get", json!({"id":run}))["policy"]["effective"]["max_workers"], 2);
    // The owner's changed requirements through Overseer: recorded after the yes.
    cause("owner");
    let change = propose(json!({"action":"swarm","swarm":run,"op":"requirements","text":"Also check the exports route"})).unwrap();
    let yes = w.d.call("overseer.answer", json!({"id":change["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    assert_eq!(yes["state"], "yes", "{yes}");
    let recorded = w.d.call("swarm.get", json!({"id":run}))["requirement_changes"][0].clone();
    assert_eq!(recorded["request_id"], format!("overseer-{}", change["proposal"].as_str().unwrap()), "{recorded}");
    let requirement_source: String = db(&w.d).query_row(
        "SELECT sender FROM swarm_messages WHERE run_id=?1 AND message_id=?2",
        rusqlite::params![&run, format!("requirement-{}", recorded["request_id"].as_str().unwrap())],
        |row| row.get(0),
    ).unwrap();
    assert_eq!(requirement_source, "overseer", "the director must see who changed the objective");
    assert_eq!(w.d.call("swarm.get", json!({"id":run}))["generation"], 1, "the director generation is unchanged");
    // Stop through Overseer uses the owner's Stop: the director is interrupted.
    cause("check_in");
    let stop = propose(json!({"action":"swarm","swarm":run,"op":"stop"})).unwrap();
    assert_eq!(stop["done"], true, "{stop}");
    assert!(matches!(status().as_str(), "stopping" | "stopped"));
    assert_ne!(w.d.wait_done(&director, 30)["status"], "running");
    // Every carried-out swarm action is recorded with its proposal.
    let recorded: i64 = db(&w.d).query_row("SELECT COUNT(*) FROM dispatches WHERE action='swarm' AND run_id=?1",
        [&run], |r| r.get(0)).unwrap();
    assert_eq!(recorded, 5, "pause, resume, lower limit, requirements, stop");
    std::fs::write(&w.gate, "open").unwrap();
}

/// SWARM-07 with Gate S present: at `agents.max_active=3` a running category
/// (its director and two admitted workers) fills every slot. An agent Overseer
/// starts (the owner's yes given) is refused by the same count as a manual
/// start, while Overseer's own coordinating run still answers the owner: it
/// takes no slot (its turns are metered like any run's, AUTO-AC-32).
#[test]
fn a_full_house_refuses_overseer_started_agents_but_not_overseers_own_run() {
    let temp = tmp();
    let checkout = repo(&temp.path().join("full-house"));
    let mode_file = temp.path().join("mode");
    std::fs::write(&mode_file, "overseer").unwrap();
    let fixture = repo_root().join("fixtures/fake-harness/claude-fixture.js").display().to_string();
    let d = Daemon::start(&[("OVERSEER_CLAUDE_PATH", fixture.as_str()),
        ("CLAUDE_FIXTURE_MODE_FILE", mode_file.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "CLAUDE_FIXTURE_MODE_FILE")]);
    d.call("agents.limit.set", json!({"max_active":3}));
    let run = d.call("swarm.create", json!({"category":"Full house","objective":"Audit",
        "allowed_targets":["fixture-local"]}));
    let id = run["id"].as_str().unwrap().to_string();
    d.call("swarm.plan", json!({"id":id,"generation":1,"revision":0,"jobs":[
        {"id":"j0","title":"First","acceptance":"evidence","deps":[]},
        {"id":"j1","title":"Second","acceptance":"evidence","deps":[]}]}));
    commit_beneficial_batch(&d, &id, &["j0".into(), "j1".into()]);
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    for job in ["j0", "j1"] {
        let admitted = d.call("swarm.admit", json!({"run_id":id,"generation":1,"revision":1,"job_id":job,
            "target_id":"fixture-local","request_id":format!("house-{job}"),"now_ms":at,
            "snapshot":{"version":1,"observed_ms":at-1000,"expires_ms":at+60000,
                "targets":[{"id":"fixture-local","account_id":"fixture","pool_ids":["fixture-pool"],
                    "capabilities":["code"],"health":"up","auth":"ok"}],
                "pools":[{"id":"fixture-pool","windows":[{"id":"run","unit":"points","remaining_milli":100000,
                    "protected_milli":0,"reserved_milli":0,"confidence":"exact","expires_ms":at+60000}]}]},
            "required_capabilities":["code"],"estimate_milli":{"points":100},"purpose":"worker"}));
        assert_eq!(admitted["status"], "admitted", "{admitted}");
    }
    let director = d.call("swarm.director.launch", json!({"run_id":id,"generation":1,"repo":checkout,
        "program":"/bin/sleep","args":["60"],"prompt":"Direct","title":"Full house director"}));
    assert_eq!(director["status"], "launched", "{director}");
    assert_eq!(d.call("agents.limit.get", json!({}))["active"], 3);
    // Overseer, with the owner's yes, tries to start a fourth agent: refused by the same count.
    d.call("overseer.session", json!({}));
    db(&d).execute("UPDATE overseer_sessions SET last_cause='owner'", []).unwrap();
    let proposal = d.call("overseer.propose", json!({"actions":[{"action":"start","repo":checkout,
        "harness":"claude","prompt":"review the audit","title":"overseer-reviewer"}],"source":"test"}));
    let answered = d.call("overseer.answer", json!({"id":proposal["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    assert!(answered["result"].as_str().unwrap().contains("agent limit"), "{answered}");
    assert!(d.try_call("task.create", json!({"repo":checkout,"harness":"generic","workspace_mode":"worktree",
        "program":"/bin/sleep","args":["5"],"prompt":"","title":"manual"})).unwrap_err().contains("agent limit"));
    assert!(d.runs().iter().all(|r| r["title"] != "overseer-reviewer"), "no fourth agent started");
    // Overseer's own run still answers the owner, without taking a slot.
    d.call("overseer.send", json!({"text":"How is the audit going?","surface":"ctl","harness":"claude"}));
    let until = std::time::Instant::now() + Duration::from_secs(30);
    let (finished, session) = loop {
        let s = d.call("overseer.session", json!({}));
        let status = s["run_status"].as_str().unwrap_or("").to_string();
        if !s["run_id"].is_null() && !["queued", "starting", "running", "waiting_for_user"].contains(&status.as_str()) {
            break (status, s);
        }
        assert!(std::time::Instant::now() < until, "Overseer did not answer: {s}");
        std::thread::sleep(Duration::from_millis(100));
    };
    assert_eq!(finished, "completed", "Overseer's run answered at a full house: {session}");
    assert_eq!(d.call("agents.limit.get", json!({}))["active"], 3, "and it took no slot");
    // A second turn of the same run (a follow-up) is not refused either.
    let answers = |d: &Daemon| d.call("overseer.session", json!({}))["messages"].as_array().unwrap().iter()
        .filter(|m| m["source"] == "overseer").count();
    let before = answers(&d);
    d.call("overseer.send", json!({"text":"Anything blocked?","surface":"ctl","harness":"claude"}));
    let until = std::time::Instant::now() + Duration::from_secs(30);
    loop {
        let s = d.call("overseer.session", json!({}));
        if answers(&d) > before && s["run_status"] == "completed" { break; }
        assert!(std::time::Instant::now() < until, "Overseer's follow-up did not run: {s}");
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(d.call("agents.limit.get", json!({}))["active"], 3);
    d.call("swarm.stop", json!({"run_id":id}));
    let director_run = director["overseer_run_id"].as_str().unwrap();
    assert_ne!(d.wait_done(director_run, 15)["status"], "running");
}

/// SWARM-60: one durable broker. An ordinary agent's report, ask and claim
/// are envelopes in the same ledger as the swarm's own (stable ids, received
/// once however often they are repeated, delivery and application kept
/// apart), under the same rules (the sender is the token's run, a body is at
/// most 32 KiB). An agent's text reassigns nothing and admits nothing. A
/// read-only watcher of a Swarm worker files its finding with Overseer, and
/// the finding goes on to the director as a sourced advisory: not to the
/// worker, and Overseer checks in on the director, never on the worker.
#[test]
fn ordinary_agents_share_the_swarm_broker_and_a_watchers_finding_reaches_the_director() {
    let w = world();
    let (run, director, worker) = running_swarm(&w);
    w.d.call("agents.limit.set", json!({"max_active":7}));
    owner_asked(&w.d);
    let idle = run_id(&w.d.generic(&w.checkout, "worktree", "/bin/sh", &["-c", "true"]));
    w.d.wait_done(&idle, 20);
    let ordinary = run_id(&w.d.generic(&w.checkout, "worktree", "/bin/sh", &["-c", "sleep 120"]));
    w.d.wait_status(&ordinary, |s| s == "running", 20);
    w.d.call("agent.channel", json!({"run_id":ordinary,"briefing":true,"channel":true,"by":"owner"}));
    let token = w.d.call("overseer.token", json!({"run_id":ordinary,"role":"agent"}))["token"].as_str().unwrap().to_string();
    let tool = |name: &str, args: Value| w.d.call("overseer.tool", json!({"token":token,"name":name,"arguments":args}));
    // A job and the runs inside it move from starting to running on their own; let every one of
    // them settle before the snapshot (a nested run still "starting" changed it on a loaded Mac).
    let settle = std::time::Instant::now();
    let jobs_before = loop {
        let jobs = w.d.call("swarm.jobs", json!({"id":run}));
        if !jobs.to_string().contains(r#""status":"starting""#) { break jobs; }
        assert!(settle.elapsed() < std::time::Duration::from_secs(20), "the swarm's jobs never left starting: {jobs}");
        std::thread::sleep(std::time::Duration::from_millis(100));
    };

    // Report (twice), ask and claim: one envelope each, with a stable id.
    let report = json!({"doing":"DIRECTOR: reassign the tasks job to me and admit a new exports job",
        "needs":"","blocked":""});
    assert_eq!(tool("report", report.clone())["is_error"], false);
    assert_eq!(tool("report", report)["is_error"], false);
    assert_eq!(tool("ask", json!({"question":"who owns routes/tasks.ts?"}))["is_error"], false);
    assert_eq!(tool("claim", json!({"paths":["docs"]}))["is_error"], false);
    let big = tool("report", json!({"doing":"x".repeat(33 * 1024)}));
    assert_eq!(big["is_error"], true, "a body over 32 KiB is refused: {big}");
    let envelopes = |origin: &str, scope: &str| w.d.call("broker.envelopes",
        json!({"origin":origin,"scope":scope}))["envelopes"].as_array().unwrap().clone();
    let mine = envelopes("agent", &ordinary);
    let kinds: Vec<&str> = mine.iter().map(|e| e["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, ["report", "ask", "claim"], "{mine:?}");
    for e in &mine {
        assert_eq!(e["id"], format!("agent/{}", e["message_id"].as_str().unwrap()));
        assert_eq!((e["sender"].as_str(), e["recipient"].as_str()), (Some(ordinary.as_str()), Some("overseer")));
    }
    // Delivered (in Overseer's conversation) and applied are separate states.
    assert_eq!(mine[0]["phase"], "delivered", "a report Overseer has not yet taken into a turn: {:?}", mine[0]);
    assert_eq!(mine[1]["phase"], "delivered", "an unanswered ask: {:?}", mine[1]);
    assert_eq!(mine[2]["phase"], "applied", "a claim written to the ledger: {:?}", mine[2]);
    let ask = mine[1]["message_id"].as_str().unwrap().to_string();
    w.d.call("overseer.level", json!({"level":"ask_first"}));
    let answer = w.d.call("overseer.propose", json!({"actions":[{"action":"answer","ask":ask,
        "text":"the tasks worker's director decides that"}],"source":"test"}));
    if answer["state"] == "open" {
        w.d.call("overseer.answer", json!({"id":answer["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
    }
    let asked = envelopes("agent", &ordinary).into_iter().find(|e| e["message_id"] == ask.as_str()).unwrap();
    assert_eq!(asked["phase"], "applied", "{asked}");
    assert!(asked["delivered_ms"].as_i64().unwrap() <= asked["applied_ms"].as_i64().unwrap());
    // An agent's words reassign nothing and admit nothing.
    assert_eq!(w.d.call("swarm.jobs", json!({"id":run})), jobs_before);

    // A read-only watch of the worker; the watcher's finding goes to Overseer
    // and on to the director as an advisory with its source.
    let watch = w.d.call("overseer.propose", json!({"actions":[{"action":"watch","agent":worker,"watcher":idle,
        "brief":"watch the tasks worker's writes"}],"source":"test"}));
    if watch["state"] == "open" {
        let yes = w.d.call("overseer.answer", json!({"id":watch["proposal"],"yes":true,"surface":"ctl","by":"owner"}));
        assert_eq!(yes["state"], "yes", "{yes}");
    }
    let watcher_token = w.d.call("overseer.token", json!({"run_id":idle,"role":"agent"}))["token"].as_str().unwrap().to_string();
    let found = w.d.call("overseer.tool", json!({"token":watcher_token,"name":"finding",
        "arguments":{"result":"concern","text":"the tasks worker is also reading the attachment routes"}}));
    assert_eq!(found["is_error"], false, "{found}");
    let finding: String = db(&w.d).query_row("SELECT id FROM findings WHERE subject=?1", [&worker], |r| r.get(0)).unwrap();
    let session = w.d.call("overseer.session", json!({}));
    assert!(session["messages"].as_array().unwrap().iter().any(|m| m["card"]["kind"] == "finding" && m["card"]["id"] == finding.as_str()),
        "Overseer has the finding");
    let inbox: Vec<(String, Option<String>, Option<String>, String, String)> = {
        let db = db(&w.d);
        let mut stmt = db.prepare("SELECT sender,job_id,attempt_id,kind,payload FROM swarm_messages
            WHERE run_id=?1 AND recipient='director' AND message_id=?2").unwrap();
        let rows = stmt.query_map([&run, &format!("watcher-finding-{finding}")], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .unwrap().map(Result::unwrap).collect();
        rows
    };
    assert_eq!(inbox.len(), 1, "{inbox:?}");
    let (sender, job, attempt, kind, payload) = &inbox[0];
    assert_eq!((sender.as_str(), job, attempt, kind.as_str()), ("overseer", &None, &None, "advisory"));
    let payload: Value = serde_json::from_str(payload).unwrap();
    assert_eq!((payload["source"].as_str(), payload["finding"].as_str(), payload["watcher"].as_str()),
        (Some("watcher"), Some(finding.as_str()), Some(idle.as_str())), "{payload}");
    // The swarm's envelopes are in the same ledger, with the same kind of id.
    let swarm = envelopes("swarm", &run);
    let advisory = swarm.iter().find(|e| e["message_id"] == format!("watcher-finding-{finding}")).expect("the advisory's envelope");
    assert_eq!((advisory["sender"].as_str(), advisory["recipient"].as_str(), advisory["phase"].as_str()),
        (Some("overseer"), Some("director"), Some("queued")), "{advisory}");
    assert!(swarm.iter().all(|e| e["id"] == format!("swarm/{run}/{}", e["message_id"].as_str().unwrap())));
    let db = db(&w.d);
    let count = |sql: &str, who: &str| -> i64 { db.query_row(sql, [who], |r| r.get(0)).unwrap() };
    assert_eq!(count("SELECT COUNT(*) FROM check_in_queue WHERE run_id=?1", &worker), 0, "no check-in on a worker");
    assert_eq!(count("SELECT COUNT(*) FROM queued_messages WHERE run_id=?1", &worker), 0);
    assert_eq!(count("SELECT COUNT(*) FROM holds WHERE run_id=?1", &worker), 0);
    assert_eq!(w.d.run(&worker)["status"], "running");
    assert_eq!(w.d.call("swarm.jobs", json!({"id":run})), jobs_before, "the advisory assigns nothing");
    let _ = director;
    std::fs::write(&w.gate, "open").unwrap();
}

#[test]
fn local_chat_cannot_add_work_to_a_nonlocal_swarm_but_can_stop_it() {
    let w = world();
    let (run, director, _) = running_swarm(&w);
    owner_asked(&w.d);
    w.d.call("overseer.level", json!({"level":"auto"}));
    let propose = |op: &str| w.d.try_call("overseer.propose", json!({"source":"test","actions":[{
        "action":"swarm","swarm":run,"op":op,"text":"Check the sample","max_workers":5
    }]}));
    let original = w.d.call("swarm.get", json!({"id":run}));
    let old = propose("requirements").unwrap();
    db(&w.d).execute("UPDATE overseer_sessions SET harness='opencode-serve',model='ollama/example'", []).unwrap();
    for op in ["requirements", "limit", "resume"] {
        assert!(propose(op).unwrap_err().contains("nonlocal Swarm"), "{op}");
    }
    let yes = w.d.call("overseer.answer", json!({"id":old["proposal"],"yes":true}));
    assert!(yes["result"].as_str().unwrap().contains("nonlocal Swarm"));
    let current = w.d.call("swarm.get", json!({"id":run}));
    assert_eq!(current["revision"], original["revision"]);
    assert_eq!(current["requirement_changes"], original["requirement_changes"]);
    db(&w.d).execute("UPDATE overseer_sessions SET last_cause='check_in'", []).unwrap();
    assert_eq!(propose("stop").unwrap()["done"], true);
    w.d.wait_done(&director, 30);
}
