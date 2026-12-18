//! A pending decision survives replay without repeating its check-in or queued answer.
mod common;
use common::*;
use serde_json::{json, Value};
use std::time::Duration;

fn database(d: &Daemon) -> rusqlite::Connection {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.busy_timeout(Duration::from_secs(5)).unwrap();
    db
}

fn answer(d: &Daemon, ask: &str, text: &str) -> Value {
    let proposal = d.call(
        "overseer.propose",
        json!({"actions":[{"action":"answer","ask":ask,"text":text}],"source":"ctl"}),
    );
    d.call(
        "overseer.answer",
        json!({"id":proposal["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    )
}

#[test]
fn repeated_asks_and_answers_keep_one_queue_entry_across_restart() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let mut d = Daemon::start(&[]);
    let created = d.generic(&repo, "worktree", "/bin/sh", &["-c", "echo ready"]);
    let run = run_id(&created);
    d.wait_done(&run, 20);
    d.call("overseer.session", json!({}));
    d.call("agent.channel", json!({"default":"on","by":"owner"}));
    let token = d.call("overseer.token", json!({"run_id":run,"role":"agent"}))["token"].clone();
    let ask = || json!({"token":token,"name":"ask","arguments":{"question":"Which documented API should I use?"}});
    d.call("overseer.tool", ask());
    let messages = d.call("channel.messages", json!({"run_id":run}));
    let id = messages["messages"][0]["id"].as_str().unwrap().to_string();
    // Recover receipt publication after the card was saved, without adding another card.
    database(&d)
        .execute(
            "UPDATE broker_envelopes SET phase='queued' WHERE message_id=?1",
            [&id],
        )
        .unwrap();
    d.call("overseer.tool", ask());
    let shown: i64 = database(&d).query_row(
        "SELECT COUNT(*) FROM overseer_messages WHERE json_extract(card,'$.kind')='ask' AND json_extract(card,'$.id')=?1",
        [&id], |r| r.get(0),
    ).unwrap();
    assert_eq!(shown, 1);
    // A consumed check-in is not rearmed when the sender retries the same envelope.
    database(&d)
        .execute(
            "DELETE FROM check_in_queue WHERE reason=?1",
            [format!("ask:{id}")],
        )
        .unwrap();
    for _ in 0..3 {
        d.call("overseer.tool", ask());
    }
    let queued: i64 = database(&d)
        .query_row(
            "SELECT COUNT(*) FROM check_in_queue WHERE reason=?1",
            [format!("ask:{id}")],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        queued, 0,
        "a known question remains available without another announcement turn"
    );
    database(&d)
        .execute(
            "INSERT OR REPLACE INTO queue_states(run_id,paused,serial) VALUES(?1,1,1)",
            [&run],
        )
        .unwrap();
    answer(&d, &id, "Use the public API.");
    answer(&d, &id, "Use the public API.");
    let queued = d.call("run.queued", json!({"run_id":run}));
    assert_eq!(queued["queued"].as_array().unwrap().len(), 1);
    assert_eq!(
        d.events(&run)
            .iter()
            .filter(|e| e["kind"] == "answer")
            .count(),
        1
    );

    d.kill9();
    d.spawn();
    for _ in 0..3 {
        d.call("overseer.session", json!({}));
    }
    answer(&d, &id, "Use the public API.");
    assert_eq!(
        d.call("run.queued", json!({"run_id":run}))["queued"],
        queued["queued"],
        "a reconnect cannot duplicate the queued reply"
    );
    let refused = answer(&d, &id, "Use a different API.");
    assert!(
        refused["result"]
            .as_str()
            .unwrap()
            .contains("already has an answer"),
        "{refused}"
    );
    d.call(
        "run.queue",
        json!({"run_id":run,"text":"Also document the API choice."}),
    );
    d.call(
        "overseer.tool",
        json!({"token":token,"name":"ask","arguments":{"question":"Which test suite covers it?"}}),
    );
    let messages = d.call("channel.messages", json!({"run_id":run}));
    let other = messages["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] != id)
        .unwrap()["id"]
        .as_str()
        .unwrap();
    answer(&d, other, "Use the public API.");
    assert_eq!(
        d.call("run.queued", json!({"run_id":run}))["queued"]
            .as_array()
            .unwrap()
            .len(),
        3,
        "distinct asks and deliberate follow-ups survive"
    );
}

#[test]
fn unchanged_check_in_keeps_one_card_but_changed_work_surfaces_again() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let d = Daemon::start(&[]);
    let created = d.generic(&repo, "worktree", "/bin/sh", &["-c", "echo ready"]);
    let run = run_id(&created);
    d.wait_done(&run, 20);
    let token = d.call(
        "overseer.token",
        json!({"run_id":"decision-checker","role":"overseer"}),
    )["token"]
        .clone();
    let check = |reason: &str| {
        d.call(
            "overseer.tool",
            json!({"token":token,"name":"check_in","arguments":{
                "agent":run,"result":"done","reason":reason,"left_out":"","did_it":true
            }}),
        )
    };
    for _ in 0..3 {
        check("The requested checks passed.");
    }
    let cards = || -> i64 {
        database(&d).query_row(
            "SELECT COUNT(*) FROM overseer_messages WHERE json_extract(card,'$.kind')='done' AND json_extract(card,'$.agent')=?1",
            [&run], |r| r.get(0),
        ).unwrap()
    };
    assert_eq!(
        cards(),
        1,
        "repeated check-ins do not repeat an unchanged verdict"
    );
    check("The additional checks passed too.");
    assert_eq!(cards(), 2, "materially changed findings remain available");
    d.call(
        "run.follow_up",
        json!({"run_id":run,"prompt":"Check the follow-up."}),
    );
    d.wait_done(&run, 20);
    check("The requested checks passed.");
    assert_eq!(cards(), 3, "a new turn can need the same decision again");
}

#[test]
fn a_proposal_reuses_its_queued_action_but_keeps_distinct_messages() {
    let root = tmp();
    let repo = repo(&root.path().join("repo"));
    let d = Daemon::start(&[]);
    let created = d.generic(&repo, "worktree", "/bin/sh", &["-c", "echo ready"]);
    let run = run_id(&created);
    d.wait_done(&run, 20);
    d.call("overseer.session", json!({}));
    database(&d)
        .execute(
            "INSERT OR REPLACE INTO queue_states(run_id,paused,serial) VALUES(?1,1,1)",
            [&run],
        )
        .unwrap();
    let proposal = d.call(
        "overseer.propose",
        json!({"source":"ctl","actions":[
            {"action":"message","agent":run,"text":"Check the documented API."},
            {"action":"message","agent":run,"text":"Also check its examples."}
        ]}),
    );
    // Simulate a crash after the first queue row committed, before its proposal finished.
    database(&d).execute(
        "INSERT INTO queued_messages(run_id,ts,source,text,detail) VALUES(?1,0,'overseer',?2,?3)",
        rusqlite::params![run, "From Overseer: Check the documented API.", json!({"proposal":proposal["proposal"],"by":"owner"}).to_string()],
    ).unwrap();
    d.call(
        "overseer.answer",
        json!({"id":proposal["proposal"],"yes":true,"surface":"ctl","by":"owner"}),
    );
    let queued = d.call("run.queued", json!({"run_id":run}));
    assert_eq!(
        queued["queued"].as_array().unwrap().len(),
        2,
        "one queue row per distinct proposal action"
    );
    for _ in 0..2 {
        d.call(
            "run.queue",
            json!({"run_id":run,"source":"owner","text":"Check the documented API."}),
        );
    }
    for _ in 0..2 {
        d.call(
            "run.queue",
            json!({"run_id":run,"source":"overseer","text":"An unkeyed follow-up."}),
        );
    }
    assert_eq!(
        d.call("run.queued", json!({"run_id":run}))["queued"]
            .as_array()
            .unwrap()
            .len(),
        6,
        "ordinary messages stay repeatable without an action identity"
    );
}
