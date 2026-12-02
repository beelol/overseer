//! End-to-end check of the read-only twelve-line pack inspection RPC (`audio.pack.inspect`),
//! which backs the From-folder source's availability and preview (AC-288). Uses synthetic packs;
//! no owner audio and no playback.
mod common;

use common::*;
use serde_json::json;
use std::fs;
use std::path::Path;

const KEYS: [&str; 12] = [
    "agent_started",
    "agent_complete",
    "agent_permission_required",
    "agent_reply_required",
    "agent_sign_in_required",
    "agent_cannot_continue",
    "agent_failed",
    "agent_stopped_unexpectedly",
    "agents_need_attention",
    "swarm_initiated",
    "swarm_complete",
    "swarm_needs_attention",
];

/// Write a synthetic pack whose manifest maps every canonical key to `audio/<key>.wav`, creating
/// each file except those in `skip`.
fn write_pack(dir: &Path, skip: &[&str]) {
    fs::create_dir_all(dir.join("audio")).unwrap();
    let lines: Vec<String> = KEYS
        .iter()
        .map(|k| format!("    \"{k}\": \"audio/{k}.wav\""))
        .collect();
    let manifest = format!(
        "{{\n  \"schema\": 1,\n  \"id\": \"synthetic\",\n  \"label\": \"Synthetic pack\",\n  \"lines\": {{\n{}\n  }}\n}}",
        lines.join(",\n")
    );
    fs::write(dir.join("audio-pack.json"), manifest).unwrap();
    for key in KEYS {
        if !skip.contains(&key) {
            fs::write(dir.join(format!("audio/{key}.wav")), b"RIFFsynthetic").unwrap();
        }
    }
}

#[test]
fn inspect_reports_a_valid_pack_with_the_twelve_line_preview() {
    let d = Daemon::start(&[]);
    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path(), &[]);

    let got = d.call("audio.pack.inspect", json!({ "path": pack.path().to_str().unwrap() }));
    assert_eq!(got["valid"], true, "{got}");
    assert_eq!(got["id"], "synthetic");
    assert_eq!(got["label"], "Synthetic pack");
    let lines = got["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 12, "all twelve keys are previewed");
    assert_eq!(lines[0]["key"], "agent_started");
    assert_eq!(lines[0]["line"], "Agent started.");
    assert_eq!(lines[1]["line"], "Agent complete.");
    assert_eq!(lines[2]["line"], "Agent needs permission.");
    assert_eq!(lines[11]["key"], "swarm_needs_attention");
    assert_eq!(lines[11]["line"], "Swarm needs attention.");
    assert!(
        lines.iter().all(|row| row["resolvable"] == true),
        "every file resolves in a valid pack: {got}"
    );
}

#[test]
fn inspect_reports_an_invalid_pack_without_playing_or_changing_selection() {
    let d = Daemon::start(&[]);
    // Audio Mode stays off and the legacy readout is untouched by inspection.
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);

    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path(), &["agent_complete"]);

    let got = d.call("audio.pack.inspect", json!({ "path": pack.path().to_str().unwrap() }));
    assert_eq!(got["valid"], false, "a missing file makes the pack invalid: {got}");
    assert!(got["reason"].is_string(), "a reason is given: {got}");
    assert!(
        !got["reason"].as_str().unwrap().contains(pack.path().to_str().unwrap()),
        "the reason must not disclose the folder path: {got}"
    );
    let lines = got["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 12, "the preview still lists all twelve keys");
    let missing = lines.iter().find(|r| r["key"] == "agent_complete").unwrap();
    assert_eq!(missing["resolvable"], false, "the missing line is not resolvable");

    // Inspection changed nothing: Audio Mode is still off and the daemon still reads its default.
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);
}

#[test]
fn inspect_requires_a_path() {
    let d = Daemon::start(&[]);
    assert!(d.try_call("audio.pack.inspect", json!({})).is_err());
}

#[test]
fn source_defaults_to_builtin_and_a_valid_folder_selection_persists_across_restart() {
    let mut d = Daemon::start(&[]);
    assert_eq!(d.call("audio.pack.state", json!({}))["source"], "builtin");

    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path(), &[]);
    let selected = d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": pack.path().to_str().unwrap() }),
    );
    assert_eq!(selected["source"], "folder");
    assert_eq!(selected["valid"], true, "{selected}");
    assert_eq!(selected["label"], "Synthetic pack");
    // Choosing a source does not enable Audio Mode.
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);

    d.kill9();
    d.spawn();
    let after = d.call("audio.pack.state", json!({}));
    assert_eq!(after["source"], "folder", "selection persists across restart: {after}");
    assert_eq!(after["valid"], true, "{after}");
    assert_eq!(after["label"], "Synthetic pack");
}

#[test]
fn an_invalid_folder_selection_leaves_the_previous_selection_unchanged() {
    let d = Daemon::start(&[]);
    let good = tempfile::Builder::new().prefix("ovs-good").tempdir_in("/tmp").unwrap();
    write_pack(good.path(), &[]);
    d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": good.path().to_str().unwrap() }),
    );

    let bad = tempfile::Builder::new().prefix("ovs-bad").tempdir_in("/tmp").unwrap();
    write_pack(bad.path(), &["agent_failed"]); // one file missing -> invalid pack
    assert!(d
        .try_call(
            "audio.pack.select",
            json!({ "source": "folder", "path": bad.path().to_str().unwrap() })
        )
        .is_err());

    let state = d.call("audio.pack.state", json!({}));
    assert_eq!(state["source"], "folder");
    assert_eq!(state["valid"], true, "previous valid selection is kept: {state}");
    assert_eq!(state["label"], "Synthetic pack");
}

#[test]
fn selecting_builtin_switches_source_without_enabling_audio() {
    let d = Daemon::start(&[]);
    let pack = tempfile::Builder::new().prefix("ovs-pack").tempdir_in("/tmp").unwrap();
    write_pack(pack.path(), &[]);
    d.call(
        "audio.pack.select",
        json!({ "source": "folder", "path": pack.path().to_str().unwrap() }),
    );
    let back = d.call("audio.pack.select", json!({ "source": "builtin" }));
    assert_eq!(back["source"], "builtin");
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);
}

#[test]
fn an_unknown_source_is_rejected() {
    let d = Daemon::start(&[]);
    assert!(d.try_call("audio.pack.select", json!({ "source": "network" })).is_err());
}

#[test]
fn a_legacy_private_folder_falls_back_to_the_overseer_pack() {
    let d = Daemon::start(&[]);
    let pack = tempfile::Builder::new().prefix("ovs-legacy").tempdir_in("/tmp").unwrap();
    write_pack(pack.path(), &[]);
    // A pre-migration install stored only the legacy private-folder path; no new source was chosen.
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    db.execute(
        "INSERT INTO meta(key,value) VALUES('audio.commander_dir',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [pack.path().to_str().unwrap()],
    )
    .unwrap();
    drop(db);
    let state = d.call("audio.pack.state", json!({}));
    assert_eq!(state["source"], "builtin", "the Overseer pack is the only built-in (AC-327): {state}");
    assert!(pack.path().join("audio-pack.json").exists(), "the old folder is left as it was");
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);
}

#[test]
fn classify_rpc_announces_top_level_and_coalesces_several_needs() {
    let d = Daemon::start(&[]);
    assert_eq!(
        d.call("audio.classify", json!({ "level": "top_level", "transition": "started" }))["key"],
        "agent_started"
    );
    // A child's progress is silent.
    let child = d.call("audio.classify", json!({ "level": "child", "transition": "completed" }));
    assert_eq!(child["silent"], true);
    // Two distinct needy top-level units coalesce to the plural line.
    assert_eq!(
        d.call(
            "audio.classify",
            json!({ "level": "top_level", "transition": "needs_permission", "distinct_need_units": 2 })
        )["key"],
        "agents_need_attention"
    );
    // An unknown transition is rejected, not silently misclassified.
    assert!(d
        .try_call("audio.classify", json!({ "level": "top_level", "transition": "napping" }))
        .is_err());
}
