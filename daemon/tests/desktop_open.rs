//! Desktop opening uses the existing proposal authority and the selected live host.
mod common;
use common::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::time::Duration;

fn send(stream: &mut UnixStream, id: u64, method: &str, params: Value) {
    writeln!(
        stream,
        "{}",
        json!({"id":id,"method":method,"params":params})
    )
    .unwrap();
}

fn read(stream: &mut BufReader<UnixStream>) -> Value {
    let mut line = String::new();
    stream.read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

fn propose(d: &Daemon) -> Value {
    d.call("overseer.propose", json!({"actions":[{"action":"open_app","desktop":{"application":{"kind":"name","value":"TextEdit"}}}]}))
}

#[test]
fn desktop_open_waits_for_owner_then_returns_real_host_outcome_once() {
    let d = Daemon::start(&[]);
    let mut host = UnixStream::connect(d.socket()).unwrap();
    host.set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut reader = BufReader::new(host.try_clone().unwrap());
    send(
        &mut host,
        1,
        "hello",
        json!({"client":"vscode","desktop_open":1}),
    );
    assert!(read(&mut reader)["result"].is_object());
    let proposal = propose(&d);
    assert_eq!(proposal["done"], false);
    assert_eq!(proposal["state"], "open");
    let id = proposal["proposal"].as_str().unwrap();
    let declined = d.call(
        "overseer.answer",
        json!({"id":id,"yes":false,"surface":"test"}),
    );
    assert_eq!(declined["state"], "no");
    let proposal = propose(&d);
    let worker = std::thread::spawn(move || {
        let message = read(&mut reader);
        assert_eq!(message["method"], "desktop_open");
        assert_eq!(
            message["params"]["request"]["application"]["value"],
            "TextEdit"
        );
        let request = message["params"]["id"].clone();
        send(&mut host, 4, "overseer.session", json!({}));
        let session = read(&mut reader);
        let pending = &session["result"]["proposals"][0];
        assert_eq!(pending["state"], "answering", "{session}");
        assert_eq!(pending["actions"][0]["action"], "open_app");
        send(
            &mut host,
            2,
            "desktop.open.result",
            json!({"request_id":request,"result":{"status":"failed","message":"LaunchServices error -10827"}}),
        );
        assert_eq!(read(&mut reader)["result"]["ok"], true);
        send(
            &mut host,
            3,
            "desktop.open.result",
            json!({"request_id":request,"result":{"status":"accepted","message":"accepted"}}),
        );
        assert_eq!(read(&mut reader)["error"]["code"], "invalid_desktop_result");
    });
    let id = proposal["proposal"].as_str().unwrap();
    let result = d.call(
        "overseer.answer",
        json!({"id":id,"yes":true,"surface":"test"}),
    );
    assert!(
        result["result"].as_str().unwrap().contains("-10827"),
        "{result}"
    );
    assert!(d
        .try_call(
            "overseer.answer",
            json!({"id":id,"yes":true,"surface":"test"})
        )
        .unwrap_err()
        .contains("already_answered"));
    worker.join().unwrap();
    let session = d.call("overseer.session", json!({}));
    assert_eq!(session["proposals"], json!([]));
    let cards = session["cards"].as_array().unwrap();
    let card = cards.iter().find(|card| card["id"] == id).unwrap();
    assert_eq!(card["actions"][0]["action"], "open_app");
    assert_eq!(card["outcome"], "not_done");
    assert!(card["result"].as_str().unwrap().contains("-10827"));
}

#[test]
fn missing_desktop_and_unsupported_requests_refuse_without_shell_fallback() {
    let d = Daemon::start(&[]);
    let mixed = d.try_call(
        "overseer.propose",
        json!({"actions":[
            {"action":"open_app","desktop":{"application":{"kind":"name","value":"TextEdit"}}},
            {"action":"stop","agent":"example"}
        ]}),
    );
    assert!(mixed.unwrap_err().contains("separately"));
    let malformed = d.try_call("overseer.propose", json!({"actions":[{"action":"open_app","desktop":{"application":{"kind":"name","value":"TextEdit"},"args":["-c","exit"]}}]}));
    assert!(malformed.unwrap_err().contains("unknown field"));
    let proposal = propose(&d);
    let result = d.call(
        "overseer.answer",
        json!({"id":proposal["proposal"],"yes":true,"surface":"test"}),
    );
    assert!(
        result["result"]
            .as_str()
            .unwrap()
            .contains("No supported Overseer desktop host"),
        "{result}"
    );
}

#[test]
fn background_turn_cannot_propose_desktop_open_even_at_auto() {
    let d = Daemon::start(&[]);
    d.call("overseer.session", json!({}));
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute(
        "UPDATE overseer_sessions SET last_cause='check_in', level='auto'",
        [],
    )
    .unwrap();
    let result = d.try_call("overseer.propose", json!({"actions":[{"action":"open_app","desktop":{"application":{"kind":"name","value":"TextEdit"}},"owner_asked":true,"class":"look"}]}));
    assert!(result.unwrap_err().contains("only when the owner asks"));
}
