//! AC-192: a decision lasts for one continuous overlap, across scans from either agent.
use super::*;

fn conflicts(d: &Daemon) -> Vec<Value> {
    let list = d.call("conflicts.list", json!({"include_closed": true}));
    list["conflicts"].as_array().unwrap().clone()
}

fn wait_for_sequence(d: &Daemon) {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        let s = session(d);
        if s["messages"].as_array().unwrap().iter().any(|m| {
            m["card"]["state"] == "resolved" && m["card"]["resolution"]["action"] == "sequence"
        }) {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "no sequence: {s}");
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[test]
fn ac192_clean_shared_edits_stay_advisory_in_auto_even_across_both_areas() {
    let _serial = heavy();
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    write_lines(
        &repo.join("a.txt"),
        &["one", "two", "three", "four", "five"],
    );
    git(&repo, &["commit", "-qam", "base"]);
    let d = Daemon::start(&[]);
    d.call("overseer.level", json!({"level": "auto"}));
    let (a, wa) = sleeper(&d, &repo, "First");
    let (b, wb) = sleeper(&d, &repo, "Second");
    for run in [&a, &b] {
        d.call("agent.area", json!({"run_id": run, "paths": ["a.txt"]}));
    }
    write_lines(&wa.join("a.txt"), &["A", "two", "three", "four", "five"]);
    write_lines(&wb.join("a.txt"), &["one", "two", "three", "four", "B"]);

    for run in [&a, &b, &a] {
        d.call("overseer.scan", json!({"run_id": run}));
    }
    let list = conflicts(&d);
    assert_eq!(list.len(), 3, "two crossings and a clean merge: {list:?}");
    assert!(list
        .iter()
        .all(|c| c["needs_decision"] == false && c["state"] == "open"));
    let state = d.call("state", json!({}));
    assert_eq!(state["overseer"]["conflicts_needing_decision"], 0);
    for run in [&a, &b] {
        assert_eq!(state["oversight"][run]["needs_decision"], false);
        assert_eq!(
            d.call("run.queued", json!({"run_id": run}))["queued"],
            json!([])
        );
        let events = d.events(run);
        assert!(events.iter().all(|e| !matches!(
            e["kind"].as_str(),
            Some("hold" | "steered" | "check_in_started")
        )));
    }
    let s = session(&d);
    assert!(s["messages"]
        .as_array()
        .unwrap()
        .iter()
        .all(|m| m["card"]["kind"] != "conflict"));
    assert!(s["run_id"].is_null());
}

#[test]
fn ac192_real_conflict_gets_one_sequence_and_no_deferred_turn() {
    let _serial = heavy();
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let d = Daemon::start(&[]);
    d.call("overseer.level", json!({"level": "auto"}));
    let (a, wa) = sleeper(&d, &repo, "First");
    let (b, wb) = sleeper(&d, &repo, "Second");
    write_lines(&wa.join("a.txt"), &["A"]);
    write_lines(&wb.join("a.txt"), &["B"]);
    d.call("overseer.scan", json!({"run_id": a}));
    wait_for_sequence(&d);

    write_lines(&wa.join("a.txt"), &["A", "more"]);
    for run in [&b, &a, &b] {
        let scan = d.call("overseer.scan", json!({"run_id": run}));
        assert_eq!(scan["opened"], json!([]), "{scan}");
    }
    let list = conflicts(&d);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["kind"], "same_lines");
    let then = list[0]["resolution"]["then"].as_str().unwrap();
    let events = d.events(then);
    for kind in ["conflict", "hold"] {
        assert_eq!(
            events.iter().filter(|e| e["kind"] == kind).count(),
            1,
            "{kind}"
        );
    }
    assert_eq!(
        d.call("run.queued", json!({"run_id": then}))["queued"],
        json!([])
    );
    let s = session(&d);
    let cards = s["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["card"]["kind"] == "conflict");
    assert_eq!(cards.count(), 1);
    assert!(s["run_id"].is_null());
}

#[test]
fn ac192_a_dismissal_survives_rescans_but_new_and_returning_paths_are_reported() {
    let _serial = heavy();
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let d = Daemon::start(&[]);
    d.call("agent.cadence", json!({"cadence": "off"}));
    let (a, wa) = sleeper(&d, &repo, "Writer");
    let (b, _) = sleeper(&d, &repo, "Owner");
    d.call(
        "agent.area",
        json!({"run_id": b, "paths": ["a.txt", "b.txt"]}),
    );

    write_lines(&wa.join("a.txt"), &["first"]);
    d.call("overseer.scan", json!({"run_id": a}));
    let first = conflicts(&d);
    assert_eq!(first.len(), 1);
    d.call("conflict.dismiss", json!({"id": first[0]["id"]}));
    d.call("overseer.scan", json!({"run_id": b}));
    assert_eq!(conflicts(&d).len(), 1);

    write_lines(&wa.join("b.txt"), &["second"]);
    d.call("overseer.scan", json!({"run_id": a}));
    let second = conflicts(&d);
    assert_eq!(second.len(), 2);
    assert_eq!(second[0]["state"], "open");
    assert_eq!(second[0]["paths"], json!(["a.txt", "b.txt"]));
    d.call("conflict.dismiss", json!({"id": second[0]["id"]}));

    git(&wa, &["restore", "a.txt", "b.txt"]);
    d.call("overseer.scan", json!({"run_id": a}));
    write_lines(&wa.join("a.txt"), &["first"]);
    d.call("overseer.scan", json!({"run_id": b}));
    let returned = conflicts(&d);
    assert_eq!(returned.len(), 3);
    assert_eq!(returned[0]["state"], "open");
    assert_eq!(returned[0]["paths"], json!(["a.txt"]));
    assert_eq!(returned[1]["state"], "dismissed");
    assert_eq!(returned[2]["state"], "dismissed");
}

#[test]
fn ac192_auto_does_not_wait_for_a_finished_agent_or_restart_its_peer() {
    let _serial = heavy();
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let mut d = Daemon::start(&[]);
    d.call("agent.cadence", json!({"cadence": "off"}));
    d.call("overseer.level", json!({"level": "auto"}));
    let (a, wa) = sleeper(&d, &repo, "Writer");
    let (b, wb) = sleeper(&d, &repo, "Owner");
    for run in [&a, &b] {
        d.call("run.interrupt", json!({"run_id": run}));
        d.wait_done(run, 10);
    }

    write_lines(&wa.join("a.txt"), &["changed"]);
    write_lines(&wb.join("a.txt"), &["conflicting"]);
    d.call("overseer.scan", json!({"run_id": a}));
    d.call("overseer.scan", json!({"run_id": b}));
    let list = conflicts(&d);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0]["state"], "open");
    d.call("conflict.dismiss", json!({"id": list[0]["id"]}));
    d.shutdown();
    d.spawn();
    d.call("overseer.scan", json!({"run_id": b}));
    assert_eq!(conflicts(&d).len(), 1);
    assert_eq!(d.call("agent.holds", json!({}))["holds"], json!([]));
    assert_eq!(
        d.call("run.queued", json!({"run_id": b}))["queued"],
        json!([])
    );
}

#[test]
fn ac192_restart_retires_only_obsolete_auto_waits_without_draining_the_queue() {
    let _serial = heavy();
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let mut d = Daemon::start(&[]);
    let (stopped, _) = sleeper(&d, &repo, "Stopped");
    d.call("run.interrupt", json!({"run_id": stopped}));
    d.wait_done(&stopped, 10);
    d.shutdown();
    let db = fixture_store(&d);
    for (id, kind, by, recipient) in [
        ("first", "area_crossed", "overseer:auto", "writer"),
        ("second", "area_crossed", "overseer:auto", "writer"),
        ("manual", "area_crossed", "owner", "manual-run"),
        ("merge", "same_lines", "overseer:auto", "merge-run"),
        ("expired", "same_lines", "overseer:auto", "expired-run"),
    ] {
        let keeper = if id == "expired" {
            stopped.as_str()
        } else {
            "keeper"
        };
        let resolution = json!({"action":"sequence","by":by,"first":keeper,"then":recipient});
        db.execute(
            "INSERT INTO conflicts(id,key,kind,repo,run_a,run_b,paths,first_ms,last_ms,state,resolution,closed_ms)
             VALUES(?1,?2,?2,'repo',?5,?3,'[]',10,20,'resolved',?4,20)",
            rusqlite::params![id,kind,recipient,resolution.to_string(),keeper],
        ).unwrap();
        if id != "expired" {
            db.execute(
                "INSERT INTO queued_messages(run_id,ts,source,text,detail)
             VALUES(?1,16,'overseer',?2,json_object('conflict',?2))",
                [recipient, id],
            )
            .unwrap();
        }
        db.execute(
            "INSERT OR IGNORE INTO holds(run_id,set_by,reason,set_ms,release_on)
             VALUES(?1,?2,'waiting',15,json_object('kind','agent_done','id',?3))",
            [recipient, by, keeper],
        )
        .unwrap();
    }
    db.execute_batch(
        "INSERT INTO queued_messages(run_id,ts,source,text,detail,delivered_ms) VALUES
          ('writer',21,'owner','my request','{}',NULL),
          ('writer',22,'overseer','unrelated','{}',NULL),
          ('writer',23,'overseer','history',json_object('conflict','first'),24);",
    )
    .unwrap();
    drop(db);

    for _ in 0..2 {
        d.spawn();
        let db = fixture_store(&d);
        let mut stmt = db
            .prepare("SELECT text FROM queued_messages ORDER BY text")
            .unwrap();
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
        let kept: Vec<_> = rows.map(Result::unwrap).collect();
        assert_eq!(
            kept,
            ["history", "manual", "merge", "my request", "unrelated"]
        );
        let holds = d.call("agent.holds", json!({}));
        let holds = holds["holds"].as_array().unwrap();
        assert_eq!(holds.len(), 2);
        assert!(holds.iter().any(|h| h["run_id"] == "merge-run"));
        assert!(holds.iter().any(|h| h["run_id"] == "manual-run"));
        let pending = d.call("run.queued", json!({"run_id":"writer"}));
        assert_eq!(pending["queued"].as_array().unwrap().len(), 2);
        d.shutdown();
    }
}
