//! Twelve-line Audio Mode pack manifest loader and resolver (AC-287).
//!
//! The owner-directed twelve-line standard (`docs/rfcs/audio-lines.md`) requires one
//! manifest-driven loader/resolver shared by the Built-in and From-folder sources, with no
//! hard-coded key/file table, no missing-key fallback, and no path swap that can escape the
//! selected folder. This module is that loader: it validates a pack folder's `audio-pack.json`
//! against the folder contract with bounded, synthetic-testable checks and resolves a canonical
//! key to a playback file whose opened path is re-validated to stay inside the pack.
//!
//! A pack may map only some of the twelve keys; a key it
//! leaves out plays the Overseer tone. It can never add a key outside the twelve.
//!
//! A pack may ask for the system speech engine instead of files (`docs/rfcs/audio-lines.md`): with `"engine": "system-speech"` its `lines` map each
//! key it covers to the words the Mac says, and it has no files. The built-in System voice pack is
//! one of these ([`from_manifest_text`]); a folder pack may be one too.
//!
//! In scope here (synthetic packs, no owner audio): the manifest structure, the twelve keys (a
//! non-empty subset), byte-size bounds, supported extension, and path safety against absolute paths, parent
//! traversal, symlink escape and non-regular files. Out of scope and deferred to the owner's
//! guided audition (as the standard directs): audio duration (<= 15 s) and the spoken-content
//! check that each file says its canonical line once without clipping. Those need decoding and a
//! person listening, so this loader never claims them.
//!
//! The read-only [`inspect`] entry point drives the From-folder source's availability and
//! twelve-line preview (AC-288) without changing the current selection or playing anything; it is
//! the only caller wired so far. Selecting, migrating and playing a pack through `audio.rs` remain
//! for the larger migration.

use crate::daemon::Daemon;
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

/// Meta keys for the persisted source choice. Additive: the legacy `audio.*` keys are untouched.
pub const SOURCE_KEY: &str = "audio.pack.source";
const FOLDER_KEY: &str = "audio.pack.folder";
/// The voice pack bound as the source when `audio.pack.source` is `mod` (AC-327).
pub const MOD_KEY: &str = "audio.pack.mod";

/// The only twelve Audio Mode notification keys, in canonical order (`docs/rfcs/audio-lines.md`).
/// A pack cannot add, drop or rename a key; this is the whole exposed vocabulary.
pub const KEYS: [&str; 12] = [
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

/// The exact English line for each key in [`KEYS`], in the same order. The daemon classifies a
/// key; the pack resolves it to a file; this text is only for the owner-facing preview, never a
/// substitute for the recorded audio.
pub const LINES: [&str; 12] = [
    "Agent started.",
    "Agent complete.",
    "Agent needs permission.",
    "Agent needs a reply.",
    "Agent needs you to sign in.",
    "Agent cannot continue.",
    "Agent failed.",
    "Agent stopped unexpectedly.",
    "Several agents need attention.",
    "Swarm initiated.",
    "Swarm complete.",
    "Swarm needs attention.",
];

const MANIFEST_NAME: &str = "audio-pack.json";
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// The one engine a pack may ask for instead of files: the Mac's own speech (`say`).
pub const SPEECH_ENGINE: &str = "system-speech";
/// The most a spoken line may say, in characters.
const MAX_WORDS: usize = 200;

/// The shared manifest shape: `schema`, `id`, `label` and exactly the twelve `lines`. Additional
/// descriptive metadata (hashes, duration, provenance from the lab) may be present in the file and
/// is ignored here; it is never executed or treated as a new cue.
#[derive(Deserialize)]
struct Manifest {
    schema: u32,
    #[serde(default)]
    id: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    lines: BTreeMap<String, String>,
    /// `system-speech`: the lines are words to say, not files.
    #[serde(default)]
    engine: Option<String>,
}

/// A validated pack: its identity, its canonical directory, and the resolved playback file for
/// each of the twelve canonical keys. Holding this proves the folder passed the contract at
/// selection time; [`ValidatedPack::resolve`] re-checks a single file at playback.
#[derive(Debug)]
pub struct ValidatedPack {
    pub id: String,
    pub label: String,
    dir: PathBuf,
    files: BTreeMap<String, PathBuf>,
    /// A pack that speaks (`engine = "system-speech"`): the words it says for each key it covers.
    words: BTreeMap<String, String>,
}

impl ValidatedPack {
    /// Whether this pack has its own clip for `key`. A key it does not cover plays the Overseer
    /// tone instead; that is never a fault of the pack.
    pub fn covers(&self, key: &str) -> bool {
        self.files.contains_key(key) || self.words.contains_key(key)
    }

    /// The words a speaking pack says for `key`, when it covers it.
    pub fn words(&self, key: &str) -> Option<&str> {
        self.words.get(key).map(String::as_str)
    }

    /// Whether `key` plays from this pack now: spoken, or a file that still resolves.
    pub fn playable(&self, key: &str) -> bool {
        self.words.contains_key(key) || (self.files.contains_key(key) && self.resolve(key).is_ok())
    }

    /// Re-validate and return the playback file for one key. Revalidating here means a file that
    /// was removed, made unreadable, grown past the limit, or swapped for a symlink that escapes
    /// the folder since selection is refused now, without the caller replacing the selected
    /// source. An unknown key is a programming error, not a pack fault.
    pub fn resolve(&self, key: &str) -> Result<PathBuf> {
        if self.words.contains_key(key) {
            bail!("{key}: spoken by the system speech engine; it has no file");
        }
        let stored = self
            .files
            .get(key)
            .ok_or_else(|| if KEYS.contains(&key) { anyhow!("{key}: not in this pack; it plays the Overseer tone") } else { anyhow!("unknown audio key {key}") })?;
        // `stored` is already canonical; re-canonicalize to catch a since-swapped symlink, then
        // confirm containment and that it is still a regular file within the byte bound.
        let canon = stored
            .canonicalize()
            .map_err(|_| anyhow!("{key}: audio file is missing or unreadable"))?;
        confirm_contained_regular_file(&self.dir, &canon, key)?;
        Ok(canon)
    }
}

/// Read-only inspection of a From-folder pack for the UI's availability and twelve-line preview
/// (AC-288). Takes `{ "path": "<folder>" }`, never changes the selection and never plays anything.
/// The response always lists all twelve keys with their exact line and whether that file resolves,
/// so the preview is complete even for an invalid pack. It reports availability without disclosing
/// the folder path: the failure reason is the loader's own generic message, never the input path.
pub fn inspect(p: &Value) -> Result<Value> {
    let path = p["path"].as_str().unwrap_or("").trim();
    if path.is_empty() {
        bail!("a pack folder path is required");
    }
    let validated = validate(Path::new(path));
    let lines = preview_lines(validated.as_ref().ok());
    Ok(match validated {
        Ok(pack) => json!({ "valid": true, "id": pack.id, "label": pack.label, "lines": lines }),
        Err(e) => json!({ "valid": false, "reason": e.to_string(), "lines": lines }),
    })
}

/// The twelve keys with their exact line, whether `pack` has its own clip for each (`covered`; a key
/// it does not cover plays the Overseer tone) and whether that clip resolves (all unresolvable when
/// `pack` is `None`), so a preview is always complete.
fn preview_lines(pack: Option<&ValidatedPack>) -> Vec<Value> {
    KEYS.iter()
        .zip(LINES.iter())
        .map(|(key, line)| {
            let covered = pack.is_none_or(|p| p.covers(key));
            let resolvable = pack.is_some_and(|p| p.playable(key));
            json!({ "key": key, "line": line, "covered": covered, "resolvable": resolvable })
        })
        .collect()
}

fn meta(conn: &rusqlite::Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
        .optional()?)
}

/// Choose the audio source and persist it (`audio.pack.select`). `builtin` always succeeds;
/// `folder` validates the path first and is refused if the pack is invalid, leaving the previous
/// selection unchanged because nothing is written on failure. Selecting never enables Audio Mode
/// and plays nothing; it returns the new [`state`]. The selection persists across daemon restart.
pub fn select(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    match p["source"].as_str().unwrap_or("").trim() {
        "builtin" => {
            let store = d.store.lock().unwrap();
            store.conn.execute(
                "INSERT INTO meta(key,value) VALUES(?1,'builtin') ON CONFLICT(key) DO UPDATE SET value='builtin'",
                [SOURCE_KEY],
            )?;
        }
        "folder" => {
            let path = p["path"].as_str().unwrap_or("").trim();
            if path.is_empty() {
                bail!("a folder path is required");
            }
            // Validate before storing: an invalid pack returns here and changes nothing.
            validate(Path::new(path))?;
            let store = d.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            tx.execute(
                "INSERT INTO meta(key,value) VALUES(?1,'folder') ON CONFLICT(key) DO UPDATE SET value='folder'",
                [SOURCE_KEY],
            )?;
            tx.execute(
                "INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![FOLDER_KEY, path],
            )?;
            tx.commit()?;
        }
        _ => bail!("source must be \"builtin\" or \"folder\""),
    }
    state(d)
}

/// The persisted source and its availability and twelve-line preview (`audio.pack.state`), for the
/// From-folder / Built-in controls. Never plays. For `folder` it re-inspects the stored path; for
/// `builtin` it reports the source, with the built-in pack unavailable until its assets are
/// installed (a separate packaging step). The stored folder path is never returned.
pub fn state(d: &Arc<Daemon>) -> Result<Value> {
    let (chosen, folder) = {
        let store = d.store.lock().unwrap();
        let chosen = meta(&store.conn, SOURCE_KEY)?;
        // A voice pack's id travels in the folder slot; it is an id, never a path.
        let folder = if chosen.as_deref() == Some("mod") { meta(&store.conn, MOD_KEY)? } else { meta(&store.conn, FOLDER_KEY)? };
        (chosen, folder)
    };
    let (source, folder) = effective_source(chosen, folder);
    if source == "mod" {
        return Ok(crate::voice_pack::state(d, folder.as_deref().unwrap_or("")));
    }
    if source == "folder" {
        if let Some(path) = folder.as_deref().filter(|p| !p.is_empty()) {
            let mut inspected = inspect(&json!({ "path": path }))?;
            inspected["source"] = json!("folder");
            return Ok(inspected);
        }
    }
    Ok(json!({
        "source": "builtin",
        "valid": false,
        "reason": "the built-in pack is not installed yet",
        "lines": preview_lines(None),
    }))
}

/// The active From-folder pack, re-validated now, when it is the effective source; `None` for the
/// Built-in source or when the stored folder no longer validates. This is what the live audio loop
/// resolves canonical keys through: a selected folder that has since disappeared or become invalid
/// returns `None` so the loop plays nothing rather than a stale or escaping file, without changing
/// the persisted selection. It reads the store but plays nothing and never discloses the path.
pub fn active_folder_pack(d: &Arc<Daemon>) -> Option<ValidatedPack> {
    active_pack(d).map(|(_, pack)| pack)
}

/// Whether a voice pack is the chosen source, available or not. While one is, the live loop
/// stays on the twelve-line path: an unavailable pack plays nothing and is never replaced by the
/// Overseer tones (AC-327).
pub fn mod_source_selected(d: &Arc<Daemon>) -> bool {
    let store = d.store.lock().unwrap();
    meta(&store.conn, SOURCE_KEY).ok().flatten().as_deref() == Some("mod")
}

/// The active twelve-line pack and, when it is a voice pack, that mod's id (the test sink
/// records which pack played).
pub fn active_pack(d: &Arc<Daemon>) -> Option<(Option<String>, ValidatedPack)> {
    let (chosen, folder, mod_id, track) = {
        let store = d.store.lock().unwrap();
        (
            meta(&store.conn, SOURCE_KEY).ok()?,
            meta(&store.conn, FOLDER_KEY).ok()?,
            meta(&store.conn, MOD_KEY).ok()?,
            meta(&store.conn, "audio.track").ok()?,
        )
    };
    if chosen.as_deref() == Some("mod") {
        let id = mod_id?;
        let pack = crate::voice_pack::pack(d, &id)?;
        return Some((Some(id), pack));
    }
    let (source, folder) = effective_source(chosen, folder);
    // The built-in System voice is a speaking pack, chosen as Audio Mode's `system` track.
    if source == "builtin" && track.as_deref() == Some(crate::voice_pack::SYSTEM) {
        return Some((Some(crate::voice_pack::SYSTEM.to_string()), crate::voice_pack::system_pack()));
    }
    if source != "folder" {
        return None;
    }
    let path = folder.filter(|p| !p.trim().is_empty())?;
    validate(Path::new(&path)).ok().map(|pack| (None, pack))
}

/// Preview one canonical line of the active From-folder pack (`audio.pack.preview`). Returns the
/// resolved playback file for the live loop to sound; it works while Audio Mode is off because a
/// preview is an explicit owner action. `builtin` has no installed assets yet, so it is reported
/// unavailable rather than played. The folder path is never returned.
/// `None` is a key the pack does not cover (it previews the Overseer tone, as it would play) or one
/// it speaks (it has no file).
pub fn preview_file(d: &Arc<Daemon>, key: &str) -> Result<Option<PathBuf>> {
    if !KEYS.contains(&key) {
        bail!("unknown audio key {key}");
    }
    match active_folder_pack(d) {
        Some(pack) if pack.words(key).is_some() => Ok(None),
        Some(pack) if pack.covers(key) => pack.resolve(key).map(Some),
        Some(_) => Ok(None),
        None => bail!("no From-folder pack is selected and available to preview"),
    }
}

/// The effective source. With none chosen yet it is the built-in Overseer pack, the only built-in
/// (AC-327): an old install's remembered private folder or old track setting is not a source and
/// falls back to it, and that folder is left untouched (it can be added as a local voice pack once
/// it holds an `audio-pack.json`). A chosen source wins.
fn effective_source(chosen: Option<String>, folder: Option<String>) -> (String, Option<String>) {
    match chosen.as_deref() {
        Some("folder") => ("folder".into(), folder),
        Some("mod") => ("mod".into(), folder),
        _ => ("builtin".into(), None),
    }
}

/// Validate a pack folder against the twelve-line contract and resolve every key's file.
///
/// Bounded and non-eager: it reads only the manifest (capped at 64 KiB) and stats each audio file
/// (capped at 8 MiB); it never loads a whole pack into memory. On any failure the caller keeps its
/// previous selection unchanged — this function returns an error and changes nothing.
pub fn validate(dir: &Path) -> Result<ValidatedPack> {
    let dir = dir
        .canonicalize()
        .map_err(|_| anyhow!("audio pack folder is unavailable"))?;
    if !std::fs::metadata(&dir)?.is_dir() {
        bail!("audio pack path is not a folder");
    }

    let manifest_path = dir.join(MANIFEST_NAME);
    let meta = std::fs::metadata(&manifest_path).map_err(|_| anyhow!("missing {MANIFEST_NAME}"))?;
    if !meta.is_file() {
        bail!("{MANIFEST_NAME} is not a regular file");
    }
    if meta.len() > MAX_MANIFEST_BYTES {
        bail!("{MANIFEST_NAME} exceeds the 64 KiB limit");
    }
    let text = std::fs::read_to_string(&manifest_path)
        .map_err(|_| anyhow!("{MANIFEST_NAME} is unreadable"))?;
    let manifest = parse(&text)?;
    if manifest.engine.is_some() {
        return spoken(manifest, dir);
    }

    let mut files = BTreeMap::new();
    for key in KEYS {
        let Some(rel) = manifest.lines.get(key) else { continue };
        let path = resolve_relative(&dir, rel).map_err(|e| anyhow!("{key}: {e}"))?;
        files.insert(key.to_string(), path);
    }

    Ok(ValidatedPack {
        id: manifest.id,
        label: manifest.label,
        dir,
        files,
        words: BTreeMap::new(),
    })
}

/// A pack given as its `audio-pack.json` text alone, with no folder: the built-in System voice pack. It has no files to play, so it must ask for the system
/// speech engine.
pub fn from_manifest_text(text: &str) -> Result<ValidatedPack> {
    if text.len() as u64 > MAX_MANIFEST_BYTES {
        bail!("{MANIFEST_NAME} exceeds the 64 KiB limit");
    }
    let manifest = parse(text)?;
    if manifest.engine.is_none() {
        bail!("a voice pack with no folder of clips must set \"engine\": \"{SPEECH_ENGINE}\"");
    }
    spoken(manifest, PathBuf::new())
}

/// A speaking pack: each value is the words to say, bounded plain text.
fn spoken(manifest: Manifest, dir: PathBuf) -> Result<ValidatedPack> {
    let mut words = BTreeMap::new();
    for key in KEYS {
        let Some(text) = manifest.lines.get(key) else { continue };
        let text = text.trim();
        if text.is_empty() || text.chars().count() > MAX_WORDS || text.chars().any(char::is_control) || text.starts_with('-') {
            bail!("{key}: a spoken line is 1 to {MAX_WORDS} characters of plain text and does not start with -");
        }
        words.insert(key.to_string(), text.to_string());
    }
    Ok(ValidatedPack { id: manifest.id, label: manifest.label, dir, files: BTreeMap::new(), words })
}

/// The manifest's shared checks: schema 1, an id and label, a known engine, and a non-empty subset
/// of the twelve keys.
fn parse(text: &str) -> Result<Manifest> {
    let manifest: Manifest =
        serde_json::from_str(text).map_err(|e| anyhow!("invalid {MANIFEST_NAME}: {e}"))?;

    if manifest.schema != 1 {
        bail!("unsupported audio pack schema {}", manifest.schema);
    }
    if manifest.id.trim().is_empty() || manifest.label.trim().is_empty() {
        bail!("audio pack id and label are required");
    }

    // Only the twelve canonical keys, at least one of them: a
    // pack may cover some of the alerts, and an alert it does not cover plays the Overseer tone.
    // An unknown key is refused; nothing outside the twelve is ever a cue.
    let extra: Vec<&str> = manifest
        .lines
        .keys()
        .map(String::as_str)
        .filter(|k| !KEYS.contains(k))
        .collect();
    if !extra.is_empty() {
        bail!("manifest has unknown line keys: {extra:?}");
    }
    if manifest.lines.is_empty() {
        bail!("manifest maps none of the twelve lines");
    }
    if let Some(engine) = manifest.engine.as_deref().filter(|e| *e != SPEECH_ENGINE) {
        bail!("unsupported audio pack engine {engine:?}; the one engine is {SPEECH_ENGINE}");
    }
    Ok(manifest)
}

/// Resolve one relative manifest value to a safe, canonical file inside `dir`.
fn resolve_relative(dir: &Path, rel: &str) -> Result<PathBuf> {
    if rel.trim().is_empty() {
        bail!("empty file path");
    }
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        bail!("absolute file paths are not allowed");
    }
    // Only ordinary path components; `..`, a root, or a Windows prefix could leave the folder.
    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            _ => bail!("file path must stay inside the pack folder"),
        }
    }
    match rel_path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("wav") | Some("mp3") => {}
        _ => bail!("file must be a .wav or .mp3"),
    }

    let canon = dir
        .join(rel_path)
        .canonicalize()
        .map_err(|_| anyhow!("file is missing or unreadable"))?;
    confirm_contained_regular_file(dir, &canon, rel)?;
    Ok(canon)
}

/// Confirm a canonical path stays within `dir`, is a regular file (not a directory or special
/// file), and is within the per-file byte bound. `canonicalize` has already resolved any symlink,
/// so a symlink that escaped the folder fails the containment check here.
fn confirm_contained_regular_file(dir: &Path, canon: &Path, what: &str) -> Result<()> {
    if !canon.starts_with(dir) {
        bail!("{what}: file escapes the pack folder");
    }
    let meta = std::fs::metadata(canon).map_err(|_| anyhow!("{what}: file is unreadable"))?;
    if !meta.is_file() {
        bail!("{what}: not a regular file");
    }
    if meta.len() > MAX_FILE_BYTES {
        bail!("{what}: file exceeds the 8 MiB limit");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    /// A unique scratch directory removed when the guard drops, so tests leave no residue.
    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU32, Ordering};
            static N: AtomicU32 = AtomicU32::new(0);
            let unique = format!(
                "overseer-audio-pack-{}-{}-{}",
                std::process::id(),
                N.fetch_add(1, Ordering::Relaxed),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let dir = std::env::temp_dir().join(unique);
            fs::create_dir_all(dir.join("audio")).unwrap();
            TempDir(dir)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::File::create(path).unwrap().write_all(bytes).unwrap();
    }

    /// Write a manifest mapping every canonical key to `audio/<key>.wav` plus any `extra` entries,
    /// and create each referenced file unless it is one of `skip_files`.
    fn write_pack(dir: &Path, schema: u32, extra: &[(&str, &str)], skip_files: &[&str]) {
        let mut lines: Vec<String> = KEYS
            .iter()
            .map(|k| format!("  \"{k}\": \"audio/{k}.wav\""))
            .collect();
        for (k, v) in extra {
            lines.push(format!("  \"{k}\": \"{v}\""));
        }
        let manifest = format!(
            "{{\n  \"schema\": {schema},\n  \"id\": \"synthetic\",\n  \"label\": \"Synthetic pack\",\n  \"lines\": {{\n{}\n  }}\n}}",
            lines.join(",\n")
        );
        write(&dir.join(MANIFEST_NAME), manifest.as_bytes());
        for key in KEYS {
            if skip_files.contains(&key) {
                continue;
            }
            write(&dir.join(format!("audio/{key}.wav")), b"RIFFsynthetic");
        }
    }

    #[test]
    fn valid_pack_resolves_every_key_inside_the_folder() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        let pack = validate(t.path()).expect("valid pack");
        assert_eq!(pack.id, "synthetic");
        assert_eq!(pack.label, "Synthetic pack");
        for key in KEYS {
            let file = pack.resolve(key).unwrap();
            assert!(file.starts_with(t.path().canonicalize().unwrap()));
            assert!(file.ends_with(format!("audio/{key}.wav")));
        }
        assert!(pack.resolve("not_a_key").is_err());
    }

    #[test]
    fn a_partial_pack_covers_only_the_keys_it_maps() {
        let t = TempDir::new();
        // Eleven keys: agent_started is left out and plays the Overseer tone.
        let lines: Vec<String> = KEYS
            .iter()
            .skip(1)
            .map(|k| format!("  \"{k}\": \"audio/{k}.wav\""))
            .collect();
        let manifest = format!(
            "{{\n  \"schema\": 1,\n  \"id\": \"x\",\n  \"label\": \"X\",\n  \"lines\": {{\n{}\n  }}\n}}",
            lines.join(",\n")
        );
        write(&t.path().join(MANIFEST_NAME), manifest.as_bytes());
        for key in &KEYS[1..] {
            write(&t.path().join(format!("audio/{key}.wav")), b"RIFFsynthetic");
        }
        let pack = validate(t.path()).expect("a partial pack is valid");
        assert!(!pack.covers("agent_started"));
        assert!(KEYS[1..].iter().all(|k| pack.covers(k)));
        let err = pack.resolve("agent_started").unwrap_err().to_string();
        assert!(err.contains("Overseer tone"), "{err}");
        let preview = preview_lines(Some(&pack));
        assert_eq!(preview[0]["covered"], false);
        assert_eq!(preview[0]["resolvable"], false);
        assert_eq!(preview[1]["covered"], true);
        assert_eq!(preview[1]["resolvable"], true);
    }

    #[test]
    fn a_pack_that_maps_no_key_is_rejected() {
        let t = TempDir::new();
        write(&t.path().join(MANIFEST_NAME), b"{\"schema\": 1, \"id\": \"x\", \"label\": \"X\", \"lines\": {}}");
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("none of the twelve"), "{err}");
    }

    #[test]
    fn a_partial_pack_still_refuses_an_unsafe_or_missing_mapped_file() {
        let t = TempDir::new();
        write(&t.path().join(MANIFEST_NAME), b"{\"schema\": 1, \"id\": \"x\", \"label\": \"X\", \"lines\": {\"agent_failed\": \"../escape.wav\"}}");
        assert!(validate(t.path()).unwrap_err().to_string().contains("stay inside the pack folder"));
        write(&t.path().join(MANIFEST_NAME), b"{\"schema\": 1, \"id\": \"x\", \"label\": \"X\", \"lines\": {\"agent_failed\": \"audio/none.wav\"}}");
        assert!(validate(t.path()).unwrap_err().to_string().contains("missing"));
    }

    #[test]
    fn an_extra_key_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[("agent_queued", "audio/agent_queued.wav")], &[]);
        write(&t.path().join("audio/agent_queued.wav"), b"RIFFx");
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("unknown line keys"), "{err}");
    }

    #[test]
    fn an_unsupported_schema_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 2, &[], &[]);
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("unsupported audio pack schema 2"), "{err}");
    }

    #[test]
    fn an_oversized_manifest_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        // Pad the manifest past 64 KiB with a trailing comment-like blob of bytes.
        let mut big = fs::read(t.path().join(MANIFEST_NAME)).unwrap();
        big.extend(std::iter::repeat(b' ').take(64 * 1024 + 1));
        write(&t.path().join(MANIFEST_NAME), &big);
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("64 KiB"), "{err}");
    }

    #[test]
    fn an_absolute_path_value_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        // Overwrite one line with an absolute path by rewriting the manifest.
        let manifest = fs::read_to_string(t.path().join(MANIFEST_NAME))
            .unwrap()
            .replace("audio/agent_started.wav", "/etc/hosts");
        write(&t.path().join(MANIFEST_NAME), manifest.as_bytes());
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("absolute file paths"), "{err}");
    }

    #[test]
    fn a_parent_traversal_value_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        let manifest = fs::read_to_string(t.path().join(MANIFEST_NAME))
            .unwrap()
            .replace("audio/agent_started.wav", "../escape.wav");
        write(&t.path().join(MANIFEST_NAME), manifest.as_bytes());
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("stay inside the pack folder"), "{err}");
    }

    #[test]
    fn an_unsupported_extension_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        let manifest = fs::read_to_string(t.path().join(MANIFEST_NAME))
            .unwrap()
            .replace("audio/agent_started.wav", "audio/agent_started.txt");
        write(&t.path().join(MANIFEST_NAME), manifest.as_bytes());
        write(&t.path().join("audio/agent_started.txt"), b"not audio");
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains(".wav or .mp3"), "{err}");
    }

    #[test]
    fn a_missing_audio_file_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &["agent_complete"]);
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("agent_complete"), "{err}");
        assert!(err.contains("missing"), "{err}");
    }

    #[test]
    fn an_oversized_audio_file_is_rejected() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &["agent_started"]);
        // A sparse file just over 8 MiB; set_len avoids writing the bytes.
        let f = fs::File::create(t.path().join("audio/agent_started.wav")).unwrap();
        f.set_len(MAX_FILE_BYTES + 1).unwrap();
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("8 MiB"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_escaping_the_folder_is_rejected() {
        let outside = TempDir::new();
        write(&outside.path().join("secret.wav"), b"RIFFoutside");
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &["agent_started"]);
        std::os::unix::fs::symlink(
            outside.path().join("secret.wav"),
            t.path().join("audio/agent_started.wav"),
        )
        .unwrap();
        let err = validate(t.path()).unwrap_err().to_string();
        assert!(err.contains("escapes the pack folder"), "{err}");
    }

    #[cfg(unix)]
    #[test]
    fn resolve_refuses_a_file_swapped_for_an_escaping_symlink_after_selection() {
        let outside = TempDir::new();
        write(&outside.path().join("secret.wav"), b"RIFFoutside");
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        let pack = validate(t.path()).expect("valid at selection");
        // Swap the real file for a symlink that leaves the folder, as an attacker might.
        let target = t.path().join("audio/agent_started.wav");
        fs::remove_file(&target).unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret.wav"), &target).unwrap();
        let err = pack.resolve("agent_started").unwrap_err().to_string();
        assert!(err.contains("escapes the pack folder"), "{err}");
    }

    #[test]
    fn resolve_refuses_after_the_folder_is_removed() {
        let t = TempDir::new();
        write_pack(t.path(), 1, &[], &[]);
        let pack = validate(t.path()).expect("valid before removal");
        fs::remove_dir_all(t.path()).unwrap();
        assert!(pack.resolve("agent_started").is_err());
    }

    #[test]
    fn exactly_twelve_canonical_keys_are_defined() {
        assert_eq!(KEYS.len(), 12);
        let mut unique: Vec<&str> = KEYS.to_vec();
        unique.sort_unstable();
        unique.dedup();
        assert_eq!(unique.len(), 12, "keys must be distinct");
        assert_eq!(LINES.len(), 12, "every key has an exact line");
        assert!(LINES.iter().all(|l| !l.is_empty()));
    }

    #[test]
    fn a_chosen_source_wins_and_nothing_else_is_a_source() {
        assert_eq!(effective_source(Some("builtin".into()), Some("/x".into())), ("builtin".to_string(), None));
        assert_eq!(effective_source(Some("folder".into()), Some("/x".into())), ("folder".to_string(), Some("/x".to_string())));
        // The built-in Overseer pack is the default, whatever an old install remembered.
        assert_eq!(effective_source(None, None), ("builtin".to_string(), None));
        assert_eq!(effective_source(None, Some("/old".into())), ("builtin".to_string(), None));
    }
    /// A speaking pack's JSON: the words for each key in `keys`, with any `engine` given.
    fn speech_json(engine: Option<&str>, keys: &[(&str, &str)]) -> String {
        let lines: Vec<String> = keys.iter().map(|(k, w)| format!("\"{k}\": {}", serde_json::to_string(w).unwrap())).collect();
        let engine = engine.map(|e| format!(",\"engine\":\"{e}\"")).unwrap_or_default();
        format!("{{\"schema\":1,\"id\":\"spoken\",\"label\":\"Spoken\"{engine},\"lines\":{{{}}}}}", lines.join(","))
    }

    #[test]
    fn a_pack_may_ask_for_the_system_speech_engine_instead_of_files() {
        let text = speech_json(Some(SPEECH_ENGINE), &[("agent_started", "Agent started."), ("agent_complete", "Fini.")]);
        let pack = from_manifest_text(&text).expect("a speaking pack with no folder");
        assert_eq!(pack.words("agent_complete"), Some("Fini."), "the pack's own words, not Overseer's");
        assert!(pack.covers("agent_started") && pack.playable("agent_started"));
        assert!(!pack.covers("agent_failed"), "a line it leaves out plays the Overseer tone");
        assert!(pack.resolve("agent_started").is_err(), "a spoken line has no file");
        // The same manifest in a folder needs no files either.
        let t = TempDir::new();
        write(&t.path().join(MANIFEST_NAME), text.as_bytes());
        let folder = validate(t.path()).expect("a speaking folder pack");
        assert_eq!(folder.words("agent_started"), Some("Agent started."));
    }

    #[test]
    fn a_pack_without_files_must_speak_and_its_words_are_bounded_plain_text() {
        let no_engine = from_manifest_text(&speech_json(None, &[("agent_started", "Agent started.")])).unwrap_err().to_string();
        assert!(no_engine.contains("system-speech"), "{no_engine}");
        let other = from_manifest_text(&speech_json(Some("cloud-tts"), &[("agent_started", "Hi.")])).unwrap_err().to_string();
        assert!(other.contains("unsupported audio pack engine"), "{other}");
        let long = "x".repeat(201);
        for bad in ["", "   ", "-v Daniel", "line\u{0007}bell", long.as_str()] {
            let err = from_manifest_text(&speech_json(Some(SPEECH_ENGINE), &[("agent_started", bad)])).unwrap_err().to_string();
            assert!(err.contains("spoken line"), "{bad:?}: {err}");
        }
        let extra = from_manifest_text(&speech_json(Some(SPEECH_ENGINE), &[("agent_started", "Hi."), ("agent_sang", "La.")])).unwrap_err().to_string();
        assert!(extra.contains("unknown line keys"), "{extra}");
        assert!(from_manifest_text(&"x".repeat(64 * 1024 + 1)).is_err());
    }
}
