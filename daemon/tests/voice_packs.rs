//! AC-327: voice packs are a single choice beside Audio Mode, not mods: the built-in Overseer pack
//! or one local pack folder, which describes itself. Synthetic test packs only (generated silent WAVs whose sample bytes
//! carry a per-pack marker); no owner audio. Playback is captured by the daemon's test sink
//! (`OVERSEER_TEST_AUDIO_LOG`), which records a voice pack cue as `voice:<id>:<clip sha256[..12]>:<key>`,
//! so each capture names the exact file the shared resolver chose.
mod common;

use common::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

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

/// A silent-ish 8 kHz mono 8-bit WAV whose samples spell `marker` over and over.
fn wav(seconds: f64, marker: &str) -> Vec<u8> {
    let data = (8000.0 * seconds) as u32;
    let mut b = Vec::new();
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&8000u32.to_le_bytes());
    b.extend_from_slice(&8000u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&8u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data.to_le_bytes());
    b.extend(marker.bytes().cycle().take(data as usize));
    b
}

fn marker(pack: &str, key: &str) -> String {
    format!("VOICEPACK-MARKER<{pack}/{key}>")
}

fn sha12(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))[..12].to_string()
}

/// Writes a test voice pack: `mod.toml`, `audio-pack.json` and twelve clips. `extra_toml` is
/// appended to the manifest; `lines` overrides the key → file map.
fn write_pack(dir: &Path, id: &str, label: &str, tag: &str) {
    write_pack_with(dir, id, label, tag, "", None);
}
fn write_pack_with(dir: &Path, id: &str, label: &str, tag: &str, extra_toml: &str, lines: Option<Vec<(String, String)>>) {
    fs::create_dir_all(dir.join("audio")).unwrap();
    fs::write(
        dir.join("mod.toml"),
        format!("schema_version = 1\nid = \"{id}\"\nname = \"{label} mod\"\nversion = \"1.0.0\"\nsummary = \"Synthetic voice pack.\"\nsource = \"fixture\"\n\n[voice_pack]\nmanifest = \"audio-pack.json\"\n{extra_toml}"),
    )
    .unwrap();
    let lines = lines.unwrap_or_else(|| KEYS.iter().map(|k| (k.to_string(), format!("audio/{k}.wav"))).collect());
    let body: Vec<String> = lines.iter().map(|(k, v)| format!("    \"{k}\": \"{v}\"")).collect();
    fs::write(
        dir.join("audio-pack.json"),
        format!("{{\n  \"schema\": 1,\n  \"id\": \"{id}\",\n  \"label\": \"{label}\",\n  \"lines\": {{\n{}\n  }}\n}}\n", body.join(",\n")),
    )
    .unwrap();
    for key in KEYS {
        fs::write(dir.join(format!("audio/{key}.wav")), wav(0.25, &marker(tag, key))).unwrap();
    }
}

fn clip_sha(dir: &Path, key: &str) -> String {
    sha12(&fs::read(dir.join(format!("audio/{key}.wav"))).unwrap())
}

fn pack_dir(prefix: &str) -> (tempfile::TempDir, PathBuf) {
    let t = tempfile::Builder::new().prefix(prefix).tempdir_in("/tmp").unwrap();
    let path = fs::canonicalize(t.path()).unwrap();
    (t, path)
}

fn audio_lines(path: &Path) -> Vec<String> {
    fs::read_to_string(path).unwrap_or_default().lines().map(str::to_string).collect()
}

fn wait_line(path: &Path, expected: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if audio_lines(path).iter().any(|l| l == expected) {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("timed out waiting for {expected}; got {:?}", audio_lines(path));
}

/// The local packs (every row but the built-in Overseer pack).
fn voice_rows(d: &Daemon) -> Vec<Value> {
    d.call("audio.voice_pack.list", json!({}))["packs"].as_array().cloned().unwrap_or_default().into_iter().filter(|r| r["builtin"] != true).collect()
}

/// A fresh install lists exactly two voices, both built in: the Overseer pack (selected) and
/// System voice. No other pack is named in Overseer.
#[test]
fn a_fresh_install_lists_exactly_overseer_and_system_voice() {
    let d = Daemon::start(&[]);
    let list = d.call("audio.voice_pack.list", json!({}));
    let packs = list["packs"].as_array().unwrap();
    let ids: Vec<&str> = packs.iter().map(|p| p["id"].as_str().unwrap()).collect();
    let labels: Vec<&str> = packs.iter().map(|p| p["label"].as_str().unwrap()).collect();
    assert_eq!(ids, ["builtin", "system"], "{list}");
    assert_eq!(labels, ["Overseer", "System voice"], "{list}");
    assert!(packs.iter().all(|p| p["builtin"] == true));
    assert_eq!(list["selected"], "builtin");
    assert_eq!(packs[0]["selected"], true);

    // Choosing System voice is the one choice; choosing Overseer goes back.
    d.call("audio.voice_pack.select", json!({"id": "system"}));
    assert_eq!(d.call("audio.voice_pack.list", json!({}))["selected"], "system");
    assert_eq!(d.call("audio.get", json!({}))["track"], "system");
    d.call("audio.voice_pack.select", json!({"id": "builtin"}));
    assert_eq!(d.call("audio.get", json!({}))["track"], "reactor");
    assert_eq!(d.call("audio.voice_pack.list", json!({}))["selected"], "builtin");
}
/// `speech:<id>:<sha256 of the words, 12>:<key>`, what the test sink records for a spoken line.
fn spoken(id: &str, words: &str, key: &str) -> String {
    format!("speech:{id}:{}:{key}", sha12(words.as_bytes()))
}

/// The owner's decision: System voice is the second built-in pack, not a mod. Its own
/// `audio-pack.json` asks for the system speech engine, so it previews and plays all twelve lines in
/// its words (the canonical lines) through the shared resolver, in the Mac voice the owner chose, and
/// ships no audio file. An old stored choice of it stays System voice: nothing is migrated.
#[test]
fn system_voice_is_a_built_in_pack_that_says_the_twelve_lines() {
    let root = tmp();
    let log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", log.to_str().unwrap())]);
    let manifest: Value = serde_json::from_str(&fs::read_to_string(repo_root().join("daemon/assets/system-voice/audio-pack.json")).unwrap()).unwrap();
    assert_eq!(manifest["engine"], "system-speech");
    let words = |key: &str| manifest["lines"][key].as_str().unwrap().to_string();

    let row = d.call("audio.voice_pack.list", json!({}))["packs"].as_array().unwrap().iter().find(|p| p["id"] == "system").cloned().unwrap();
    assert_eq!((row["builtin"].as_bool(), row["speaks"].as_bool(), row["selected"].as_bool()), (Some(true), Some(true), Some(false)), "{row}");
    assert_eq!(row["label"], "System voice");
    assert_eq!(row["voice"], "This Mac's default voice");
    let lines = row["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 12);
    assert!(lines.iter().all(|l| l["covered"] == true && l["resolvable"] == true), "{row}");

    // A preview with Audio Mode off, not chosen: its own words, no file.
    d.call("audio.voice_pack.preview", json!({"id": "system", "key": "agent_failed"}));
    wait_line(&log, &spoken("system", &words("agent_failed"), "agent_failed"));
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);

    // Chosen: every key of the live source is said in its words through the shared resolver.
    select(&d, "system");
    assert_eq!(selected(&d), "system");
    assert_eq!(d.call("audio.get", json!({}))["track"], "system");
    for key in KEYS {
        d.call("audio.pack.preview", json!({"key": key}));
        wait_line(&log, &spoken("system", &words(key), key));
    }
    // It speaks in the Mac voice the owner chose; choosing one keeps System voice.
    d.call("audio.set", json!({"voice": "Daniel"}));
    let list = d.call("audio.voice_pack.list", json!({}));
    assert_eq!(list["selected"], "system");
    assert_eq!(list["packs"].as_array().unwrap().iter().find(|p| p["id"] == "system").unwrap()["voice"], "Daniel");

    // The stored choice (Audio Mode's `system` track) is kept across a restart, with nothing to move.
    d.kill9();
    d.spawn();
    assert_eq!(selected(&d), "system");
    d.call("audio.pack.preview", json!({"key": "swarm_complete"}));
    wait_line(&log, &spoken("system", &words("swarm_complete"), "swarm_complete"));
    assert!(fs::read_dir(d.home.path()).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".aiff")), "speech writes no file");

    // Back to Overseer.
    select(&d, "builtin");
    assert_eq!(d.call("audio.get", json!({}))["track"], "reactor");
}

fn selected(d: &Daemon) -> Value {
    d.call("audio.voice_pack.list", json!({}))["selected"].clone()
}
fn select(d: &Daemon, id: &str) -> Value {
    d.call("audio.voice_pack.select", json!({"id": id}))
}
fn voice_row(d: &Daemon, id: &str) -> Value {
    voice_rows(d).into_iter().find(|r| r["id"] == id).unwrap_or(Value::Null)
}

fn install(d: &Daemon, source: &str) -> Value {
    d.call("audio.voice_pack.add", json!({"path": source, "confirm": true}))["voice_pack"].clone()
}

/// Plays every key of `id` (a pack preview, or the active source when `id` is None) one at a time,
/// and checks each capture names that pack's own clip.
fn play_all(d: &Daemon, log: &Path, id: Option<&str>, pack_id: &str, dir: &Path) {
    for key in KEYS {
        let expected = format!("voice:{pack_id}:{}:{key}", clip_sha(dir, key));
        let before = audio_lines(log).iter().filter(|l| **l == expected).count();
        match id {
            Some(id) => d.call("audio.voice_pack.preview", json!({"id": id, "key": key})),
            None => d.call("audio.pack.preview", json!({"key": key})),
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        while audio_lines(log).iter().filter(|l| **l == expected).count() <= before {
            assert!(Instant::now() < deadline, "no capture {expected}: {:?}", audio_lines(log));
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

#[test]
fn a_folder_pack_installs_in_place_previews_switches_replaces_and_survives_restart() {
    let root = tmp();
    let log = root.path().join("audio.log");
    let mut d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", log.to_str().unwrap())]);
    let (_a, a) = pack_dir("ovs-voice-a");
    let (_b, b) = pack_dir("ovs-voice-b");
    write_pack(&a, "test-pack-a", "Test pack A", "A");
    write_pack(&b, "test-pack-b", "Test pack B", "B");

    // Install from a folder: read in place, nothing about its files kept, no path anywhere in what is returned.
    let row = install(&d, a.to_str().unwrap());
    assert_eq!(row["label"], "Test pack A");
    assert_eq!(row["source_kind"], "folder");
    assert_eq!(row["available"], true, "{row}");
    assert_eq!(row["selected"], false, "adding never selects a pack");
    assert_eq!(selected(&d), "builtin", "the built-in Overseer pack is the default");
    for gone in ["files", "fingerprint", "changed", "update_id"] {
        assert!(row.get(gone).is_none(), "no stored file hashes or change state: {gone} in {row}");
    }
    let list = d.call("audio.voice_pack.list", json!({}));
    assert!(!list.to_string().contains(a.to_str().unwrap()), "the folder path never leaves the daemon: {list}");
    let mods = d.call("mods.list", json!({}));
    assert!(mods.get("voice_packs").is_none() && !mods.to_string().contains("test-pack-a"), "voice packs are not mods: {mods}");
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);
    assert_eq!(d.call("audio.pack.state", json!({}))["source"], "builtin");

    // The twelve previews, with Audio Mode off and the pack not selected.
    play_all(&d, &log, Some("test-pack-a"), "test-pack-a", &a);
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false, "previews never turn Audio Mode on");
    assert_eq!(voice_row(&d, "test-pack-a")["selected"], false, "previews never select the pack");

    // Selecting binds it as the Audio Mode source; Audio Mode's own switch stays off.
    let on = select(&d, "test-pack-a");
    assert_eq!(on["audio_source"]["source"], "mod");
    assert_eq!(on["audio_source"]["label"], "Test pack A");
    assert_eq!(on["audio_source"]["valid"], true);
    assert!(!on.to_string().contains(a.to_str().unwrap()));
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);
    // All twelve keys through the same resolver Built-in and From folder use.
    play_all(&d, &log, None, "test-pack-a", &a);

    // And through the live loop: an agent's start and completion play the pack's clips.
    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    let repo = repo(&root.path().join("repo"));
    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    assert_eq!(d.wait_done(&run, 10)["status"], "completed");
    wait_line(&log, &format!("voice:test-pack-a:{}:agent_started", clip_sha(&a, "agent_started")));
    wait_line(&log, &format!("voice:test-pack-a:{}:agent_complete", clip_sha(&a, "agent_complete")));
    assert_eq!(d.call("audio.set", json!({"enabled": false}))["enabled"], false);

    // A second pack replaces the first atomically: one selected, and every key resolves to its clips.
    install(&d, b.to_str().unwrap());
    select(&d, "test-pack-b");
    let rows = voice_rows(&d);
    assert_eq!(rows.iter().filter(|r| r["selected"] == true).count(), 1, "one voice pack at a time: {rows:?}");
    assert_eq!(voice_row(&d, "test-pack-b")["selected"], true);
    assert_eq!(selected(&d), "test-pack-b");
    let mark = audio_lines(&log).len();
    play_all(&d, &log, None, "test-pack-b", &b);
    let after: Vec<String> = audio_lines(&log)[mark..].to_vec();
    assert!(after.iter().all(|l| l.starts_with("voice:test-pack-b:")), "no mixed clips after the switch: {after:?}");
    let a_clips: Vec<String> = KEYS.iter().map(|k| clip_sha(&a, k)).collect();
    assert!(after.iter().all(|l| !a_clips.iter().any(|s| l.contains(s.as_str()))), "{after:?}");

    // The built-in Overseer pack is the other choice.
    let off = select(&d, "builtin");
    assert_eq!(off["audio_source"]["source"], "builtin");
    assert_eq!(selected(&d), "builtin");
    assert!(voice_rows(&d).iter().all(|r| r["selected"] == false));
    select(&d, "test-pack-a");
    assert_eq!(d.call("audio.pack.state", json!({}))["label"], "Test pack A");

    // The choice survives a restart.
    d.kill9();
    d.spawn();
    let state = d.call("audio.pack.state", json!({}));
    assert_eq!(state["source"], "mod", "{state}");
    assert_eq!(state["label"], "Test pack A");
    assert_eq!(state["valid"], true);
    assert_eq!(voice_row(&d, "test-pack-a")["selected"], true);
    assert_eq!(d.call("audio.get", json!({}))["enabled"], false);

    // Cache audit: no pack audio was copied anywhere under the daemon's data folder.
    let mut leaked = Vec::new();
    scan_for_markers(d.home.path(), &["A", "B"], &mut leaked);
    assert!(leaked.is_empty(), "pack audio found in daemon storage: {leaked:?}");
}

/// Every file under `dir` that holds a synthetic clip's marker bytes.
fn scan_for_markers(dir: &Path, tags: &[&str], found: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() {
            scan_for_markers(&path, tags, found);
        } else if meta.is_file() {
            let bytes = fs::read(&path).unwrap_or_default();
            let hit = tags.iter().any(|t| {
                let m = marker(t, "agent_started");
                bytes.windows(m.len()).any(|w| w == m.as_bytes())
            });
            if hit {
                found.push(path);
            }
        }
    }
}

/// A folder with only an `audio-pack.json` is a voice pack: it names and describes itself (its
/// label, description and voice); nothing about it is in Overseer's code. GitHub sources are gone,
/// and no local pack may take the built-in Overseer pack's id.
#[test]
fn a_plain_audio_pack_folder_describes_itself_and_github_sources_are_refused() {
    let d = Daemon::start(&[]);
    let (_t, dir) = pack_dir("ovs-voice-plain");
    write_pack(&dir, "test-pack-plain", "Test pack plain", "plain");
    fs::remove_file(dir.join("mod.toml")).unwrap();
    let mut manifest: Value = serde_json::from_str(&fs::read_to_string(dir.join("audio-pack.json")).unwrap()).unwrap();
    manifest["description"] = json!("A generated test pack.");
    manifest["voice"] = json!("Test voice");
    fs::write(dir.join("audio-pack.json"), serde_json::to_string_pretty(&manifest).unwrap()).unwrap();
    let row = install(&d, dir.to_str().unwrap());
    assert_eq!(row["id"], "test-pack-plain", "{row}");
    assert_eq!(row["name"], "Test pack plain");
    assert_eq!(row["label"], "Test pack plain");
    assert_eq!(row["description"], "A generated test pack.");
    assert_eq!(row["voice"], "Test voice");
    assert_eq!(row["available"], true);
    assert!(row["lines"].as_array().unwrap().iter().all(|l| l["covered"] == true && l["resolvable"] == true), "all twelve lines: {row}");

    // A GitHub source is not a folder on this Mac.
    let err = d.try_call("audio.voice_pack.add", json!({"path": "github.com/example-owner/example-voice@v1", "confirm": true})).unwrap_err();
    assert!(err.contains("folder on this Mac"), "{err}");
    // The built-in pack's id is reserved.
    let (_t2, taken) = pack_dir("ovs-voice-builtin");
    write_pack(&taken, "builtin", "Test pack taken", "taken");
    assert!(d.try_call("audio.voice_pack.add", json!({"path": taken.to_str().unwrap(), "confirm": true})).unwrap_err().contains("built-in"));
    // The old mods methods are gone.
    assert!(d.try_call("audio.voice_pack.add", json!({"path": dir.to_str().unwrap(), "confirm": true})).is_err());
    assert_eq!(voice_rows(&d).len(), 1);
}

fn refused(d: &Daemon, dir: &Path) -> String {
    let err = d.try_call("audio.voice_pack.add", json!({"path": dir.to_str().unwrap(), "confirm": true})).unwrap_err();
    assert!(voice_rows(d).is_empty(), "a refused pack adds nothing");
    assert!(!err.contains(dir.to_str().unwrap()), "the refusal never names the folder: {err}");
    err
}

#[test]
fn a_voice_pack_manifest_with_code_or_permissions_is_refused() {
    let d = Daemon::start(&[]);
    for (name, extra) in [
        ("hooks", "\n[[hooks.before_launch]]\nkind = \"inject\"\ntext = \"hi\"\n"),
        ("run", "\n[[hooks.before_launch]]\nrun = \"/bin/sh\"\n"),
        ("run-top", "run = \"say hello\"\n"),
        ("program", "\n[program]\nartifact = \"bin/x\"\nsha256 = \"00\"\nsource = \"x\"\n"),
        ("files", "\n[permissions]\nfiles = [\"~/Documents\"]\n"),
        ("network", "\n[permissions]\nnetwork = true\n"),
    ] {
        let (_t, dir) = pack_dir("ovs-voice-code");
        write_pack_with(&dir, "bad-voice", "Bad", name, extra, None);
        let err = refused(&d, &dir);
        assert!(err.contains("data, never code"), "{name}: {err}");
    }
    let (_t, dir) = pack_dir("ovs-voice-rules");
    write_pack_with(&dir, "bad-voice", "Bad", "rules", "\n[rules]\nfiles = [\"rules.md\"]\n", None);
    assert!(refused(&d, &dir).contains("only [voice_pack]"));
}

#[test]
fn packs_that_break_the_twelve_line_contract_are_refused() {
    let d = Daemon::start(&[]);
    let all = || -> Vec<(String, String)> { KEYS.iter().map(|k| (k.to_string(), format!("audio/{k}.wav"))).collect() };

    // No key at all, and an extra one. (Some of the twelve is a partial pack, which is allowed.)
    let (_t, dir) = pack_dir("ovs-voice-none");
    write_pack_with(&dir, "v", "V", "m", "", Some(Vec::new()));
    assert!(refused(&d, &dir).contains("none of the twelve"));
    let (_t, dir) = pack_dir("ovs-voice-extra");
    let mut extra = all();
    extra.push(("agent_progress".into(), "audio/agent_started.wav".into()));
    write_pack_with(&dir, "v", "V", "x", "", Some(extra));
    assert!(refused(&d, &dir).contains("unknown line keys"));

    // Oversized, overlong and unsupported clips.
    let (_t, dir) = pack_dir("ovs-voice-big");
    write_pack(&dir, "v", "V", "big");
    let mut big = wav(1.0, "x");
    big.resize(8 * 1024 * 1024 + 1, 0);
    fs::write(dir.join("audio/agent_failed.wav"), big).unwrap();
    assert!(refused(&d, &dir).contains("8 MiB"));
    let (_t, dir) = pack_dir("ovs-voice-long");
    write_pack(&dir, "v", "V", "long");
    fs::write(dir.join("audio/swarm_complete.wav"), wav(16.0, "long")).unwrap();
    assert!(refused(&d, &dir).contains("longer than 15 seconds"));
    let (_t, dir) = pack_dir("ovs-voice-garbage");
    write_pack(&dir, "v", "V", "garbage");
    fs::write(dir.join("audio/agent_complete.wav"), b"RIFFsynthetic").unwrap();
    assert!(refused(&d, &dir).contains("not a WAV"));
    let (_t, dir) = pack_dir("ovs-voice-ogg");
    let mut ogg = all();
    ogg[0].1 = "audio/agent_started.ogg".into();
    write_pack_with(&dir, "v", "V", "ogg", "", Some(ogg));
    fs::write(dir.join("audio/agent_started.ogg"), b"OggS").unwrap();
    assert!(refused(&d, &dir).contains(".wav or .mp3"));

    // Traversal and symlinks.
    let (_t, dir) = pack_dir("ovs-voice-up");
    let mut up = all();
    up[3].1 = "../outside.wav".into();
    write_pack_with(&dir, "v", "V", "up", "", Some(up));
    assert!(refused(&d, &dir).contains("inside the pack"));
    let (_t, dir) = pack_dir("ovs-voice-link");
    write_pack(&dir, "v", "V", "link");
    fs::remove_file(dir.join("audio/agent_failed.wav")).unwrap();
    std::os::unix::fs::symlink(dir.join("audio/agent_complete.wav"), dir.join("audio/agent_failed.wav")).unwrap();
    assert!(refused(&d, &dir).contains("symlink"), "even a symlink that stays inside the pack");
    let (_t, real) = pack_dir("ovs-voice-real");
    write_pack(&real, "v", "V", "real");
    let (_t2, holder) = pack_dir("ovs-voice-holder");
    let linked = holder.join("pack");
    std::os::unix::fs::symlink(&real, &linked).unwrap();
    assert!(refused(&d, &linked).contains("not a symlink"));
    // A relative source and a missing folder.
    assert!(d.try_call("audio.voice_pack.add", json!({"path": "relative/pack", "confirm": true})).is_err());
    assert!(d.try_call("audio.voice_pack.add", json!({"path": "/nonexistent/voice/pack", "confirm": true})).is_err());
    // Confirmation is required.
    assert!(d.try_call("audio.voice_pack.add", json!({"path": real.to_str().unwrap()})).is_err());
    assert!(voice_rows(&d).is_empty());
}

/// The owner's decision: a pack may map only some of the twelve alerts. It is listed
/// with which ones it covers, its own clips play for those, and every other alert plays the
/// Overseer tone, in a preview and in the live loop alike. The safety checks hold for what it maps.
#[test]
fn a_partial_pack_plays_its_own_clips_and_the_overseer_tone_for_the_rest() {
    let root = tmp();
    let log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", log.to_str().unwrap())]);
    let (_t, dir) = pack_dir("ovs-voice-partial");
    let covered = ["agent_complete", "agent_failed", "swarm_initiated"];
    write_pack_with(&dir, "test-partial", "Test partial", "P", "", Some(covered.iter().map(|k| (k.to_string(), format!("audio/{k}.wav"))).collect()));
    let row = install(&d, dir.to_str().unwrap());
    assert_eq!(row["available"], true, "{row}");
    let lines = row["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 12, "the preview still lists all twelve alerts");
    for line in lines {
        let own = covered.contains(&line["key"].as_str().unwrap());
        assert_eq!(line["covered"], own, "{line}");
        assert_eq!(line["resolvable"], own, "{line}");
    }

    // Previews: its own clip where it maps the alert, the Overseer tone everywhere else.
    for key in KEYS {
        let expected = if covered.contains(&key) { format!("voice:test-partial:{}:{key}", clip_sha(&dir, key)) } else { format!("tone:test-partial:{key}") };
        d.call("audio.voice_pack.preview", json!({"id": "test-partial", "key": key}));
        wait_line(&log, &expected);
    }
    assert!(d.try_call("audio.voice_pack.preview", json!({"id": "test-partial", "key": "agent_progress"})).is_err(), "only the twelve alerts");

    // Chosen, through the shared resolver and the live loop: the start is a tone, the completion its clip.
    select(&d, "test-partial");
    let state = d.call("audio.pack.state", json!({}));
    assert_eq!(state["valid"], true, "{state}");
    d.call("audio.pack.preview", json!({"key": "agent_reply_required"}));
    wait_line(&log, "tone:test-partial:agent_reply_required");
    assert_eq!(d.call("audio.set", json!({"enabled": true}))["enabled"], true);
    let repo = repo(&root.path().join("repo"));
    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    assert_eq!(d.wait_done(&run, 10)["status"], "completed");
    wait_line(&log, "tone:test-partial:agent_started");
    wait_line(&log, &format!("voice:test-partial:{}:agent_complete", clip_sha(&dir, "agent_complete")));
    assert_eq!(d.call("audio.set", json!({"enabled": false}))["enabled"], false);

    // A mapped clip that goes missing still makes the whole pack unavailable; nothing plays in its place.
    fs::remove_file(dir.join("audio/agent_failed.wav")).unwrap();
    let row = voice_row(&d, "test-partial");
    assert_eq!(row["available"], false, "{row}");
    assert!(d.try_call("audio.voice_pack.preview", json!({"id": "test-partial", "key": "agent_started"})).is_err());

    // The checks hold for what a partial pack maps: traversal, a symlink, a wrong format.
    drop(d);
    let d = Daemon::start(&[]);
    let (_t, bad) = pack_dir("ovs-voice-partial-up");
    write_pack_with(&bad, "v", "V", "up", "", Some(vec![("agent_failed".into(), "../outside.wav".into())]));
    assert!(refused(&d, &bad).contains("inside the pack"));
    let (_t, bad) = pack_dir("ovs-voice-partial-link");
    write_pack_with(&bad, "v", "V", "link", "", Some(vec![("agent_failed".into(), "audio/agent_failed.wav".into())]));
    fs::remove_file(bad.join("audio/agent_failed.wav")).unwrap();
    std::os::unix::fs::symlink(bad.join("audio/agent_complete.wav"), bad.join("audio/agent_failed.wav")).unwrap();
    assert!(refused(&d, &bad).contains("symlink"));
    let (_t, bad) = pack_dir("ovs-voice-partial-garbage");
    write_pack_with(&bad, "v", "V", "garbage", "", Some(vec![("agent_failed".into(), "audio/agent_failed.wav".into())]));
    fs::write(bad.join("audio/agent_failed.wav"), b"RIFFsynthetic").unwrap();
    assert!(refused(&d, &bad).contains("not a WAV"));
}

/// The owner's decision: Overseer reads a pack's folder as it is now, every time.
/// A changed file or a renamed pack simply plays and shows as it now is; there is no review step.
/// Only a folder that is gone or no longer a valid pack cannot play, and it says so plainly.
#[test]
fn a_folder_is_read_as_it_is_now_and_only_a_missing_or_invalid_one_cannot_play() {
    let root = tmp();
    let log = root.path().join("audio.log");
    let d = Daemon::start(&[("OVERSEER_TEST_AUDIO_LOG", log.to_str().unwrap())]);
    let (_a, a) = pack_dir("ovs-voice-change");
    write_pack(&a, "test-pack-a", "Test pack A", "A");
    let (_b, b) = pack_dir("ovs-voice-other");
    write_pack(&b, "test-pack-b", "Test pack B", "B");
    install(&d, a.to_str().unwrap());
    install(&d, b.to_str().unwrap());
    select(&d, "test-pack-a");

    // A clip changes in place and the pack renames itself: still available, still chosen, and it
    // plays the new clip straight away, with no review and nothing to accept.
    let old_clip = clip_sha(&a, "agent_failed");
    fs::write(a.join("audio/agent_failed.wav"), wav(0.5, "changed")).unwrap();
    let renamed = fs::read_to_string(a.join("audio-pack.json")).unwrap().replace("\"label\": \"Test pack A\"", "\"label\": \"Test pack A, recut\"");
    fs::write(a.join("audio-pack.json"), renamed).unwrap();
    let row = voice_row(&d, "test-pack-a");
    assert_eq!(row["available"], true, "{row}");
    assert_eq!(row["reason"], Value::Null, "{row}");
    assert_eq!(row["selected"], true);
    assert_eq!(row["label"], "Test pack A, recut", "the label is read from the folder as it is now: {row}");
    assert!(row.get("changed").is_none() && row.get("fingerprint").is_none(), "{row}");
    let state = d.call("audio.pack.state", json!({}));
    assert_eq!(state["valid"], true, "{state}");
    assert_eq!(state["label"], "Test pack A, recut");
    assert_ne!(clip_sha(&a, "agent_failed"), old_clip);
    play_all(&d, &log, None, "test-pack-a", &a);
    play_all(&d, &log, Some("test-pack-a"), "test-pack-a", &a);
    // The live loop plays the changed pack too.
    d.call("audio.set", json!({"enabled": true}));
    let repo = repo(&root.path().join("repo"));
    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    d.wait_done(&run, 10);
    wait_line(&log, &format!("voice:test-pack-a:{}:agent_complete", clip_sha(&a, "agent_complete")));
    d.call("audio.set", json!({"enabled": false}));
    // The methods that reviewed a change are gone.
    for method in ["audio.voice_pack.update", "audio.voice_pack.accept"] {
        assert!(d.try_call(method, json!({"id": "test-pack-a", "update_id": "x", "confirm": true})).is_err(), "{method}");
    }

    // An audio-pack.json that no longer reads is the one case that cannot play: it says why,
    // stays chosen, and nothing plays in its place.
    let good = fs::read(a.join("audio-pack.json")).unwrap();
    fs::write(a.join("audio-pack.json"), b"{ not json").unwrap();
    let row = voice_row(&d, "test-pack-a");
    assert_eq!(row["available"], false, "{row}");
    assert!(!row["reason"].as_str().unwrap().is_empty(), "{row}");
    assert_eq!(row["label"], "Test pack A", "the name it was added with: {row}");
    assert_eq!(row["selected"], true);
    let state = d.call("audio.pack.state", json!({}));
    assert_eq!(state["source"], "mod", "never silently replaced by Built-in: {state}");
    assert_eq!(state["valid"], false);
    assert!(d.try_call("audio.pack.preview", json!({"key": "agent_failed"})).is_err());
    assert!(d.try_call("audio.voice_pack.preview", json!({"id": "test-pack-a", "key": "agent_started"})).is_err());
    assert!(d.try_call("audio.voice_pack.select", json!({"id": "test-pack-a"})).is_err(), "validation must pass before selecting");
    assert!(!row.to_string().contains(a.to_str().unwrap()) && !state.to_string().contains(a.to_str().unwrap()));
    let mark = audio_lines(&log).len();
    d.call("audio.set", json!({"enabled": true}));
    let run = run_id(&d.generic(&repo, "worktree", "/bin/sh", &["-c", "exit 0"]));
    d.wait_done(&run, 10);
    std::thread::sleep(Duration::from_millis(1500));
    let played = audio_lines(&log)[mark..].to_vec();
    assert!(played.is_empty(), "an unreadable chosen pack plays nothing, and nothing plays in its place: {played:?}");
    d.call("audio.set", json!({"enabled": false}));
    fs::write(a.join("audio-pack.json"), good).unwrap();
    assert_eq!(voice_row(&d, "test-pack-a")["available"], true, "valid again, it plays again");

    // The folder disappears: unavailable, still chosen, the other pack untouched.
    let moved = a.with_extension("moved");
    fs::rename(&a, &moved).unwrap();
    let row = voice_row(&d, "test-pack-a");
    assert_eq!(row["available"], false);
    assert!(row["reason"].as_str().unwrap().contains("missing"), "{row}");
    assert_eq!(d.call("audio.pack.state", json!({}))["source"], "mod");
    assert_eq!(voice_row(&d, "test-pack-b")["selected"], false, "never replaced by another pack");
    // A pack whose folder is invalid cannot be selected, and the current choice stays.
    fs::remove_file(b.join("audio/agent_started.wav")).unwrap();
    assert!(d.try_call("audio.voice_pack.select", json!({"id": "test-pack-b"})).is_err());
    assert_eq!(voice_row(&d, "test-pack-a")["selected"], true);
    fs::rename(&moved, &a).unwrap();
    assert_eq!(voice_row(&d, "test-pack-a")["available"], true, "back where it was, it is the same pack");

    // Removing a folder pack leaves the folder exactly as it was.
    let before: Vec<(PathBuf, Vec<u8>)> = KEYS.iter().map(|k| { let p = a.join(format!("audio/{k}.wav")); let b = fs::read(&p).unwrap(); (p, b) }).collect();
    d.call("audio.voice_pack.remove", json!({"id": "test-pack-a", "confirm": true}));
    assert!(before.iter().all(|(p, b)| fs::read(p).unwrap() == *b));
    assert_eq!(d.call("audio.pack.state", json!({}))["source"], "builtin");
}

/// Source-tree and binary audit: the only audio checked in or compiled in is the Overseer pack's
/// twelve tones (AC-327); the packaged artifacts are checked by test/unit/packaged-audio.js.
#[test]
fn only_the_built_in_beeps_are_checked_in() {
    let out = std::process::Command::new("git").args(["ls-files", "-z"]).current_dir(repo_root()).output().unwrap();
    let audio: Vec<String> = out.stdout.split(|b| *b == 0).filter_map(|p| std::str::from_utf8(p).ok())
        .filter(|p| {
            let lower = p.to_ascii_lowercase();
            [".wav", ".mp3", ".m4a", ".aif", ".aiff", ".ogg", ".flac", ".caf", ".opus", ".aac"].iter().any(|e| lower.ends_with(e))
        })
        .map(str::to_string)
        .collect();
    assert!(!audio.is_empty());
    assert!(audio.iter().all(|p| p.starts_with("daemon/assets/reactor/")), "audio outside the built-in beeps: {audio:?}");
    let manifest: Value = serde_json::from_str(&fs::read_to_string(repo_root().join("daemon/assets/reactor/manifest.json")).unwrap()).unwrap();
    assert_eq!(audio.len(), 12, "{manifest}");

    // The binaries: every audio file compiled in (include_bytes!/include_str!) is one of those tones.
    let out = std::process::Command::new("git").args(["grep", "-n", "-E", "include_(bytes|str)!", "--", "daemon/src", "tui/src", "crates"]).current_dir(repo_root()).output().unwrap();
    let embedded: Vec<String> = String::from_utf8_lossy(&out.stdout).lines()
        .filter(|l| { let lower = l.to_ascii_lowercase(); [".wav", ".mp3", ".m4a", ".aif", ".ogg", ".flac", ".caf", ".opus", ".aac"].iter().any(|e| lower.contains(e)) })
        .map(str::to_string).collect();
    assert_eq!(embedded.len(), 12, "{embedded:?}");
    assert!(embedded.iter().all(|l| l.contains("../assets/reactor/")), "audio compiled in outside the Overseer tones: {embedded:?}");
}

/// Phone inspection: a paired phone (full and watch) sees each voice pack's label and
/// availability and no path, and cannot install, switch, preview or remove one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_phone_sees_label_and_availability_but_no_path_and_cannot_manage_packs() {
    use common::phone::{self, pair, Phone};
    let d = Daemon::start(&[("OVERSEER_GATEWAY_MDNS", "off")]);
    phone::enable(&d);
    let (_a, a) = pack_dir("ovs-voice-phone");
    write_pack(&a, "test-pack-a", "Test pack A", "P");
    let (_b, b) = pack_dir("ovs-voice-phone-b");
    write_pack(&b, "test-pack-b", "Test pack B", "Q");
    install(&d, a.to_str().unwrap());
    select(&d, "test-pack-a");
    let before = d.call("audio.voice_pack.list", json!({}));
    let folder = a.to_str().unwrap().to_string();

    for scope in ["full", "watch"] {
        let (mut remote, paired) = pair(&d, &format!("Voice {scope} fixture")).await;
        if scope == "watch" {
            d.call("gateway.device_scope", json!({"id": paired.device, "scope": "watch"}));
        }
        let seen = remote.call("audio.voice_pack.list", json!({})).await;
        let packs: Vec<Value> = seen["packs"].as_array().unwrap().iter().filter(|p| p["builtin"] != true).cloned().collect();
        assert_eq!(packs.len(), 1, "{seen}");
        assert_eq!(packs[0]["label"], "Test pack A");
        assert_eq!(packs[0]["available"], true);
        assert_eq!(packs[0]["selected"], true);
        assert_eq!(seen["selected"], "test-pack-a");
        let text = seen.to_string();
        assert!(!text.contains(&folder), "{scope}: a phone never sees the folder path");
        let packs_text = seen["packs"].to_string();
        assert!(!packs_text.contains("\"/") && !packs_text.contains("/tmp/"), "{scope}: no absolute path in a voice pack: {packs_text}");
        for (method, params) in [
            ("audio.voice_pack.add", json!({"path": b.to_str().unwrap(), "confirm": true})),
            ("audio.voice_pack.select", json!({"id": "builtin"})),
            ("audio.voice_pack.preview", json!({"id": "test-pack-a", "key": "agent_started"})),
            ("audio.voice_pack.remove", json!({"id": "test-pack-a", "confirm": true})),
            ("audio.pack.state", json!({})),
            ("audio.pack.preview", json!({"key": "agent_started"})),
            ("audio.pack.select", json!({"source": "builtin"})),
        ] {
            let reply = remote.act(method, params).await;
            assert_eq!(Phone::code(&reply), "mac_only", "{scope} {method}: {reply}");
        }
        assert_eq!(d.call("audio.voice_pack.list", json!({})), before, "{scope}: refused requests change nothing");
    }
}
