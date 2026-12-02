//! `overseerd ctl` prints a whole response however large it is: the client reads the socket up
//! to the response's newline, with no fixed buffer. UI scenarios read `events.list` and `state`
//! through it, and a cut response would fail them with a JSON error far from its cause.
mod common;
use common::*;
use serde_json::{json, Value};

#[test]
fn ctl_round_trips_a_response_larger_than_a_megabyte() {
    let d = Daemon::start(&[]);
    let dir = tmp();
    let repo = repo(dir.path());
    // 200 lines of 15,000 characters each: 3 MB of output, every line under the per-event cap.
    let script = "i=0; line=$(printf 'x%.0s' $(seq 1 15000)); while [ $i -lt 200 ]; do echo \"$i $line\"; i=$((i+1)); done";
    let created = d.generic(&repo, "current", "/bin/sh", &["-c", script]);
    let run = run_id(&created);
    d.wait_done(&run, 60);

    let out = std::process::Command::new(BIN)
        .args(["ctl", "events.list", &json!({"run_id": run, "limit": 5000}).to_string()])
        .env("OVERSEER_HOME", d.home.path())
        .output()
        .unwrap();
    assert!(out.status.success(), "ctl failed: {}", String::from_utf8_lossy(&out.stderr));
    assert!(out.stdout.len() > 1_000_000, "the response is over 1 MB ({} bytes)", out.stdout.len());
    assert_eq!(out.stdout.last(), Some(&b'\n'), "the whole line, ending in its newline");
    let response: Value = serde_json::from_slice(&out.stdout).expect("ctl printed the whole response as one JSON line");
    let text: String = response["result"]["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "output")
        .filter_map(|e| e["payload"]["text"].as_str())
        .collect();
    for i in [0, 100, 199] {
        assert!(text.contains(&format!("{i} xxxxxxxxxx")), "line {i} arrived");
    }
}
