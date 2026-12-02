//! Voice packs: the one voice Audio Mode speaks with (AC-327).
//!
//! A voice pack is not a mod. Mods stack; a voice pack is a single choice: exactly one is in use
//! at a time, either the built-in Overseer pack or one local pack the owner added. It has its own methods (`audio.voice_pack.*`) and its own section
//! beside Audio Mode, never the Mods list.
//!
//! A local pack is a folder on the Mac holding a schema-1 `audio-pack.json` that maps some or all
//! of the twelve canonical lines (AC-287); an alert it leaves out plays the Overseer tone. An optional `mod.toml` with one `[voice_pack]` section may name
//! it and give it a version and summary (the format packs written for #656 use). It is data, never
//! code: a manifest that declares hooks, a `run` step, a program, tools or permissions is refused.
//! The folder is read in place: Overseer stores only its path, privately, and never copies,
//! caches, uploads or ships a byte of its audio. No method returns the path.
//!
//! System voice is the second built-in pack (Overseer's tones by
//! default, System voice a different pack, not a mod). It is described by its own `audio-pack.json`
//! (`assets/system-voice`), which asks for the system speech engine: each of the twelve lines is
//! said by macOS speech, in the Mac voice the owner chose, and it ships no audio file. It is chosen
//! as Audio Mode's `system` track, as it always was.
//!
//! Choosing. `audio.voice_pack.select {id}` makes one pack Audio Mode's source in one transaction
//! (`audio.pack.source = mod`), replacing any other; `id = "builtin"` returns to the built-in
//! Overseer pack. Audio Mode's own on/off switch is untouched. The live loop resolves the twelve
//! keys through the same `audio_pack` resolver as every other pack, reading the folder as it is
//! now each time: a changed file simply plays as it now is.
//! Only a folder that went missing or no longer reads as a valid pack cannot play; it then plays
//! nothing and is never replaced by the built-in pack or another one.
use crate::mods::manifest;
use crate::voice_pack_media;
use crate::{audio_pack, daemon::{now, Daemon}, server::ProtoError};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const MANIFEST_FILE: &str = "audio-pack.json";
const MAX_CLIP_BYTES: u64 = 8 * 1024 * 1024;
/// The built-in Overseer pack's id in `audio.voice_pack.select`; no local pack may take it.
pub const BUILTIN: &str = "builtin";
/// The other built-in choice: System voice, macOS speech (no files). No local pack may take it.
pub const SYSTEM: &str = "system";
/// The built-in System voice pack: its lines are words for the system speech engine, not files.
const SYSTEM_PACK: &str = include_str!("../assets/system-voice/audio-pack.json");

/// The built-in System voice pack, through the shared loader.
pub fn system_pack() -> audio_pack::ValidatedPack {
    audio_pack::from_manifest_text(SYSTEM_PACK).expect("the built-in System voice pack is a valid speaking pack")
}
/// Keys a voice pack manifest may never carry anywhere: each would make it more than data.
const CODE_KEYS: &[&str] = &[
    "hooks", "run", "program", "programs", "permissions", "tools", "command", "commands", "exec",
    "script", "scripts", "context", "harness_options",
];
const TOP_LEVEL: &[&str] = &["schema_version", "id", "name", "version", "summary", "source", "homepage", "voice_pack"];

fn error(code: &'static str, message: impl Into<String>) -> anyhow::Error {
    ProtoError::new(code, message).into()
}

// ------------------------------------------------------------------------------------ manifest

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct VoiceManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub summary: String,
    /// The pack's `audio-pack.json`, relative to the mod folder.
    pub pack: String,
}

fn code_key(value: &toml::Value) -> Option<String> {
    match value {
        toml::Value::Table(t) => t.iter().find_map(|(k, v)| {
            if CODE_KEYS.contains(&k.as_str()) { Some(k.clone()) } else { code_key(v) }
        }),
        toml::Value::Array(a) => a.iter().find_map(code_key),
        _ => None,
    }
}

/// A pack id: 1–64 lower-case letters, digits or hyphens, and never the built-in pack's.
fn check_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return Err(error("invalid_pack", "id must contain 1–64 lower-case letters, digits or hyphens"));
    }
    if id == BUILTIN || id == SYSTEM || id == "overseer" {
        return Err(error("invalid_pack", "that id belongs to a built-in voice; choose another id"));
    }
    Ok(())
}

/// Parses a voice pack's optional `mod.toml`. Refuses anything that would make it more than data.
pub fn parse_manifest(bytes: &[u8]) -> Result<VoiceManifest> {
    if bytes.len() > manifest::MANIFEST_LIMIT {
        return Err(error("invalid_pack", "manifest exceeds 64 KiB"));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| error("invalid_pack", "manifest must be UTF-8"))?;
    let raw: toml::Value = toml::from_str(text)
        .map_err(|_| error("invalid_pack", "invalid voice pack manifest; check TOML syntax"))?;
    if let Some(key) = code_key(&raw) {
        let what = match key.as_str() {
            "hooks" => "hooks",
            "run" | "command" | "commands" | "exec" | "script" | "scripts" => "a `run` step",
            "program" | "programs" => "a program",
            "permissions" => "file or network permissions",
            _ => "executable sections",
        };
        return Err(error("blocked_pack", format!("a voice pack is data, never code: it cannot declare {what}")));
    }
    let table = raw.as_table().ok_or_else(|| error("invalid_pack", "invalid voice pack manifest"))?;
    if let Some(other) = table.keys().find(|k| !TOP_LEVEL.contains(&k.as_str())) {
        return Err(error("unsupported_pack", format!("a voice pack's mod.toml holds only [voice_pack]; `{other}` belongs to mods")));
    }
    let s = |k: &str| table.get(k).and_then(toml::Value::as_str).unwrap_or("").to_string();
    if table.get("schema_version").and_then(toml::Value::as_integer) != Some(1) {
        return Err(error("unsupported_pack", "a voice pack's mod.toml uses schema_version = 1"));
    }
    let id = s("id");
    check_id(&id)?;
    let (name, version) = (s("name"), s("version"));
    if name.trim().is_empty() || name.len() > 120 || version.trim().is_empty() || version.len() > 32 {
        return Err(error("invalid_pack", "name and a 1–32 byte version are required"));
    }
    let section = table
        .get("voice_pack")
        .and_then(toml::Value::as_table)
        .ok_or_else(|| error("invalid_pack", "a voice pack's mod.toml needs a [voice_pack] section"))?;
    if section.keys().any(|k| k != "manifest") {
        return Err(error("unsupported_pack", "[voice_pack] names only its manifest"));
    }
    let pack = section.get("manifest").and_then(toml::Value::as_str).unwrap_or("").to_string();
    manifest::relative(&pack)?;
    if Path::new(&pack).file_name().and_then(|n| n.to_str()) != Some(MANIFEST_FILE) {
        return Err(error("invalid_pack", "[voice_pack] manifest must name an audio-pack.json"));
    }
    Ok(VoiceManifest { id, name, version, summary: s("summary"), pack })
}

// ---------------------------------------------------------------------------------- the scan

/// What reading a pack folder found just now: its manifest and how it describes itself.
#[derive(Clone, Debug)]
struct Scan {
    manifest: VoiceManifest,
    label: String,
    description: Option<String>,
    voice: Option<String>,
}

/// Refuses a relative path whose any component under `root` is a symlink or not what it should be.
fn plain_path(root: &Path, rel: &str) -> Result<PathBuf> {
    manifest::relative(rel).map_err(|_| error("invalid_pack", format!("{rel}: path must stay inside the pack")))?;
    let mut at = root.to_path_buf();
    let parts: Vec<_> = Path::new(rel).components().collect();
    for (n, part) in parts.iter().enumerate() {
        at.push(part);
        let meta = fs::symlink_metadata(&at).map_err(|_| error("pack_unavailable", format!("{rel} is missing")))?;
        if meta.file_type().is_symlink() {
            return Err(error("invalid_pack", format!("{rel}: symlinks are refused in a voice pack")));
        }
        let last = n + 1 == parts.len();
        if (last && !meta.is_file()) || (!last && !meta.is_dir()) {
            return Err(error("invalid_pack", format!("{rel} is not a regular file")));
        }
    }
    Ok(at)
}

/// Reads one plain file under `root` within `limit` bytes.
fn read_plain(root: &Path, rel: &str, limit: u64) -> Result<Vec<u8>> {
    let path = plain_path(root, rel)?;
    let mut file = fs::File::open(&path).map_err(|_| error("pack_unavailable", format!("{rel} is unreadable")))?;
    let mut out = Vec::new();
    file.by_ref().take(limit + 1).read_to_end(&mut out)?;
    if out.len() as u64 > limit {
        return Err(error("invalid_pack", format!("{rel} exceeds its size limit")));
    }
    Ok(out)
}

/// Clip checks are cached by file identity (size, modification time, inode), so reading a pack on
/// every cue costs only `stat`s, and a file that changed is checked again as it now is.
type ClipKey = (PathBuf, u64, i64, i64, u64);
static CLIPS: Mutex<Option<HashSet<ClipKey>>> = Mutex::new(None);

/// Checks one clip: a plain file, at most 8 MiB, the format its extension says, at most 15 s.
fn check_clip(root: &Path, rel: &str) -> Result<()> {
    let path = plain_path(root, rel)?;
    let meta = fs::metadata(&path)?;
    if meta.len() > MAX_CLIP_BYTES {
        return Err(error("invalid_pack", format!("{rel} is larger than 8 MiB")));
    }
    let key = (path.clone(), meta.len(), meta.mtime(), meta.mtime_nsec(), meta.ino());
    if CLIPS.lock().unwrap().as_ref().is_some_and(|m| m.contains(&key)) {
        return Ok(());
    }
    let ext = Path::new(rel).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    let bytes = read_plain(root, rel, MAX_CLIP_BYTES)?;
    voice_pack_media::probe(&ext, &bytes).map_err(|e| error("invalid_pack", format!("{rel}: {e}")))?;
    let mut cache = CLIPS.lock().unwrap();
    let set = cache.get_or_insert_with(HashSet::new);
    if set.len() > 512 {
        set.clear();
    }
    set.insert(key);
    Ok(())
}

/// Reads a pack folder in place and checks all of it: the voice manifest, the AC-287 contract
/// (through the shared `audio_pack` loader), no symlinks anywhere, and every clip's size, format
/// and duration. Returns the scan and the validated pack the resolver plays from.
fn scan(root: &Path) -> Result<(Scan, audio_pack::ValidatedPack)> {
    let meta = fs::symlink_metadata(root).map_err(|_| error("pack_unavailable", "the pack's folder is missing"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(error("invalid_pack", "a voice pack must be a plain folder, not a symlink"));
    }
    // `mod.toml` is optional: without it the pack is named by its own audio-pack.json.
    let toml_bytes = match fs::symlink_metadata(root.join("mod.toml")) {
        Ok(_) => Some(read_plain(root, "mod.toml", manifest::MANIFEST_LIMIT as u64)?),
        Err(_) => None,
    };
    let named = toml_bytes.as_deref().map(parse_manifest).transpose()?;
    let pack_rel = named.as_ref().map(|m| m.pack.clone()).unwrap_or_else(|| MANIFEST_FILE.to_string());
    let pack_bytes = read_plain(root, &pack_rel, manifest::MANIFEST_LIMIT as u64)?;
    let pack_dir_rel = Path::new(&pack_rel).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let pack_dir = if pack_dir_rel.is_empty() { root.to_path_buf() } else { root.join(&pack_dir_rel) };
    // The shared AC-287 loader: schema 1, id and label, exactly the twelve keys, contained files.
    let validated = audio_pack::validate(&pack_dir).map_err(|e| error("invalid_pack", e.to_string()))?;
    let manifest = match named {
        Some(m) => m,
        None => {
            check_id(&validated.id).map_err(|_| error("invalid_pack", "audio-pack.json's id must be 1–64 lower-case letters, digits or hyphens (or add a mod.toml naming the pack)"))?;
            VoiceManifest { id: validated.id.clone(), name: validated.label.clone(), version: String::new(), summary: String::new(), pack: pack_rel.clone() }
        }
    };
    // The pack describes itself: its label, and an optional description and voice. Nothing about any pack but the built-in one is written in Overseer's code.
    #[derive(Deserialize)]
    struct Lines {
        lines: BTreeMap<String, String>,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        voice: Option<String>,
    }
    let lines: Lines = serde_json::from_slice(&pack_bytes).map_err(|_| error("invalid_pack", "invalid audio-pack.json"))?;
    // Only the alerts the pack maps (validated above as a non-empty subset of the twelve); the
    // others play the Overseer tone and have no file to check.
    // A spoken line (a pack that asks for the system speech engine) has no file either.
    for key in audio_pack::KEYS {
        let Some(rel) = lines.lines.get(key).filter(|_| validated.words(key).is_none()) else { continue };
        let rel = rel.trim_start_matches("./");
        let rel = if pack_dir_rel.is_empty() { rel.to_string() } else { format!("{pack_dir_rel}/{rel}") };
        check_clip(root, &rel).map_err(|e| error("invalid_pack", format!("{key}: {e}")))?;
    }
    let label = validated.label.clone();
    let short = |v: Option<String>| v.map(|t| t.trim().chars().take(280).collect::<String>()).filter(|t| !t.is_empty());
    let description = short(lines.description).or_else(|| short(Some(manifest.summary.clone())));
    let voice = short(lines.voice);
    Ok((Scan { manifest, label, description, voice }, validated))
}

// --------------------------------------------------------------------------------- records

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Origin {
    /// Read in place. The path is private: it is never returned by any method.
    Folder { path: String },
}

/// An added pack: where its folder is and the name it had when added, shown only when the folder
/// cannot be read now. Nothing else about the folder is kept; it is read as it is every time.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Record {
    manifest: VoiceManifest,
    label: String,
    origin: Origin,
    installed_ms: i64,
}

impl Record {
    fn root(&self) -> PathBuf {
        match &self.origin {
            Origin::Folder { path } => PathBuf::from(path),
        }
    }
    fn from_scan(scan: Scan, origin: Origin) -> Self {
        Record { manifest: scan.manifest, label: scan.label, origin, installed_ms: now() }
    }
    /// Reads the pack where it lives, as it is now.
    fn read(&self) -> Result<(Scan, audio_pack::ValidatedPack)> {
        scan(&self.root())
    }
    fn check(&self) -> Result<audio_pack::ValidatedPack> {
        Ok(self.read()?.1)
    }
}

fn tables(conn: &rusqlite::Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS voice_packs(id TEXT PRIMARY KEY, content TEXT NOT NULL);")?;
    Ok(())
}

fn load(d: &Daemon, id: &str) -> Result<Option<Record>> {
    let store = d.store.lock().unwrap();
    tables(&store.conn)?;
    let content: Option<String> = store.conn.query_row("SELECT content FROM voice_packs WHERE id=?1", [id], |r| r.get(0)).optional()?;
    // A row this build cannot read (a GitHub pack from the short-lived mods version) is not a pack.
    Ok(content.and_then(|c| serde_json::from_str(&c).ok()))
}

fn require(d: &Daemon, id: &str) -> Result<Record> {
    load(d, id)?.ok_or_else(|| error("not_found", format!("no voice pack {id} has been added")))
}

fn all(d: &Daemon) -> Result<Vec<Record>> {
    let store = d.store.lock().unwrap();
    tables(&store.conn)?;
    let mut stmt = store.conn.prepare("SELECT content FROM voice_packs ORDER BY id")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter_map(|c| serde_json::from_str(&c).ok()).collect())
}

fn meta(conn: &rusqlite::Connection, key: &str) -> Result<Option<String>> {
    Ok(conn.query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0)).optional()?)
}

/// The voice pack bound as the Audio Mode source, if one is.
pub fn active_id(d: &Daemon) -> Option<String> {
    let store = d.store.lock().unwrap();
    (meta(&store.conn, audio_pack::SOURCE_KEY).ok()?.as_deref() == Some("mod"))
        .then(|| meta(&store.conn, audio_pack::MOD_KEY).ok().flatten())
        .flatten()
}

/// The validated pack for a local voice pack, read as it is now; `None` when its folder is missing
/// or no longer a valid pack (then nothing plays, and nothing replaces it).
pub fn pack(d: &Daemon, id: &str) -> Option<audio_pack::ValidatedPack> {
    if id == SYSTEM {
        return Some(system_pack());
    }
    load(d, id).ok().flatten()?.check().ok()
}

/// The label, availability and twelve lines of a voice pack, with no path (for `audio.pack.state`).
pub fn state(d: &Daemon, id: &str) -> Value {
    match load(d, id).ok().flatten() {
        None => json!({"source": "mod", "mod_id": id, "valid": false, "reason": "the voice pack is no longer added", "lines": lines(None)}),
        Some(record) => {
            let read = record.read();
            let label = read.as_ref().map(|(scan, _)| scan.label.as_str()).unwrap_or(&record.label);
            json!({"source": "mod", "mod_id": id, "id": record.manifest.id, "label": label, "valid": read.is_ok(),
                "reason": read.as_ref().err().map(|e| e.to_string()), "lines": lines(read.as_ref().ok().map(|(_, p)| p))})
        }
    }
}

fn lines(pack: Option<&audio_pack::ValidatedPack>) -> Vec<Value> {
    audio_pack::KEYS.iter().zip(audio_pack::LINES.iter())
        .map(|(key, line)| json!({"key": key, "line": line, "covered": pack.is_none_or(|p| p.covers(key)),
            "resolvable": pack.is_some_and(|p| p.playable(key))}))
        .collect()
}

/// One choice's worth, read from the folder as it is now: how the pack describes itself, whether
/// it can play and its twelve lines. When the folder cannot be read, the name it was added with and
/// why. Never a folder path.
fn row(record: &Record, active: Option<&str>) -> Value {
    let read = record.read();
    let (manifest, label, description, voice) = match &read {
        Ok((scan, _)) => (&scan.manifest, scan.label.as_str(), scan.description.as_deref(), scan.voice.as_deref()),
        Err(_) => (&record.manifest, record.label.as_str(), None, None),
    };
    json!({
        "id": record.manifest.id,
        "builtin": false,
        "name": manifest.name,
        "version": manifest.version,
        "label": label,
        "description": description,
        "voice": voice,
        "source_kind": "folder",
        "installed_ms": record.installed_ms,
        "selected": active == Some(record.manifest.id.as_str()),
        "available": read.is_ok(),
        "reason": read.as_ref().err().map(|e| e.to_string()),
        "lines": lines(read.as_ref().ok().map(|(_, p)| p)),
    })
}

/// `audio.voice_pack.list`: which voice is in use (`builtin`, a pack's id, or `folder` for a
/// From-folder pack chosen through `audio.pack.select`) and every added pack. No folder path.
pub fn list(d: &Arc<Daemon>, _p: &Value) -> Result<Value> {
    let records = all(d)?;
    let active = active_id(d);
    let source = audio_pack::state(d)?;
    let audio = crate::audio::get(d)?;
    let selected = match source["source"].as_str() {
        Some("mod") => active.clone().unwrap_or_default(),
        Some("folder") => "folder".to_string(),
        _ if audio["track"] == SYSTEM => SYSTEM.to_string(),
        _ => BUILTIN.to_string(),
    };
    // The two built-in voices come first, so a fresh install lists exactly these two: the Overseer
    // pack (its tones are the only audio Overseer ships) and System voice (macOS speech, no files).
    // Every other row is a local folder that names and describes itself.
    let builtin = |id: &str, label: &str, description: &str| json!({"id": id, "builtin": true, "name": label, "label": label,
        "description": description, "source_kind": "builtin", "selected": selected == id,
        "available": true, "reason": null, "lines": []});
    // System voice names and describes itself in its own pack manifest; it speaks its twelve lines
    // in the Mac voice the owner chose, or this Mac's default.
    let manifest: Value = serde_json::from_str(SYSTEM_PACK)?;
    let label = manifest["label"].as_str().unwrap_or_default();
    let mut system = builtin(SYSTEM, label, manifest["description"].as_str().unwrap_or_default());
    system["voice"] = if audio["voice"].as_str().is_some_and(|v| !v.is_empty()) { audio["voice"].clone() } else { manifest["voice"].clone() };
    system["speaks"] = json!(true);
    system["lines"] = json!(lines(Some(&system_pack())));
    system["available"] = json!(audio["track"] != SYSTEM || audio["available"] == true);
    let packs: Vec<Value> = [builtin(BUILTIN, "Overseer", "The tones built into Overseer."), system].into_iter()
        .chain(records.iter().map(|r| row(r, active.as_deref())))
        .collect();
    Ok(json!({"selected": selected, "packs": packs}))
}

// ------------------------------------------------------------------------------------ sources

/// A local folder: absolute, the folder itself not a symlink. Returns its canonical path.
fn folder(source: &str) -> Result<PathBuf> {
    let path = Path::new(source);
    if !path.is_absolute() {
        return Err(error("invalid_pack", "a voice pack is a folder on this Mac, named by its absolute path"));
    }
    let meta = fs::symlink_metadata(path).map_err(|_| error("pack_unavailable", "the folder is missing"))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(error("invalid_pack", "a voice pack must be a plain folder, not a symlink"));
    }
    Ok(fs::canonicalize(path)?)
}

// ------------------------------------------------------------------------------------ methods

fn confirmed(p: &Value, what: &str) -> Result<()> {
    if p["confirm"] != true {
        return Err(error("confirmation_required", format!("confirm:true is required to {what} a voice pack")));
    }
    Ok(())
}

fn text<'a>(p: &'a Value, key: &str) -> Result<&'a str> {
    p[key].as_str().filter(|s| !s.is_empty()).ok_or_else(|| error("invalid_pack", format!("missing {key}")))
}

/// `audio.voice_pack.add {path, confirm}`: a local folder, read in place. Adding checks the whole
/// pack and never selects it.
pub fn add(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    confirmed(p, "add")?;
    let path = folder(text(p, "path")?.trim())?;
    let (scan, _) = scan(&path)?;
    let record = Record::from_scan(scan, Origin::Folder { path: path.to_string_lossy().to_string() });
    {
        let store = d.store.lock().unwrap();
        tables(&store.conn)?;
        let exists: bool = store.conn.query_row("SELECT EXISTS(SELECT 1 FROM voice_packs WHERE id=?1)", [&record.manifest.id], |r| r.get(0))?;
        if exists {
            return Err(error("pack_exists", format!("{} has already been added", record.manifest.id)));
        }
        store.conn.execute("INSERT INTO voice_packs(id, content) VALUES(?1, ?2)", params![record.manifest.id, serde_json::to_string(&record)?])?;
    }
    Ok(json!({"voice_pack": row(&record, active_id(d).as_deref())}))
}

/// `audio.voice_pack.select {id}`: the one voice Audio Mode speaks with. A pack's id binds it as
/// the source in one transaction (replacing any other); `builtin` returns to the built-in Overseer
/// pack. Audio Mode's own switch is never changed.
pub fn select(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let id = text(p, "id")?.to_string();
    if id == BUILTIN || id == SYSTEM {
        // A built-in voice: Audio Mode's own track, which also returns the source to built-in.
        crate::audio::set(d, &json!({"track": if id == SYSTEM { "system" } else { "reactor" }}))?;
    } else {
        // The AC-287 checks and limits pass now, or nothing changes.
        require(d, &id)?.check()?;
        let store = d.store.lock().unwrap();
        let tx = store.conn.unchecked_transaction()?;
        for (key, value) in [(audio_pack::SOURCE_KEY, "mod"), (audio_pack::MOD_KEY, id.as_str())] {
            tx.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value])?;
        }
        tx.commit()?;
    }
    Ok(json!({"selected": id, "audio_source": audio_pack::state(d)?}))
}

/// `audio.voice_pack.preview {id, key}`: plays one of a pack's twelve lines on the Mac, whether
/// or not it is selected and whether or not Audio Mode is on. Nothing is switched.
pub fn preview(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let id = text(p, "id")?;
    let key = text(p, "key")?;
    let pack = if id == SYSTEM { system_pack() } else { require(d, id)?.check()? };
    // A line the pack does not cover previews the Overseer tone, exactly as it would play.
    if !audio_pack::KEYS.contains(&key) || (pack.covers(key) && !pack.playable(key)) {
        return Err(error("invalid_pack", "unknown or unplayable line"));
    }
    crate::audio::voice_pack_preview(id, key)
}

/// `audio.voice_pack.remove {id, confirm}`: forgets the pack; its folder is left as it was. If it
/// was selected, Audio Mode returns to the built-in Overseer pack.
pub fn remove(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    confirmed(p, "remove")?;
    let id = text(p, "id")?.to_string();
    require(d, &id)?;
    let was_active = active_id(d).as_deref() == Some(id.as_str());
    {
        let store = d.store.lock().unwrap();
        let tx = store.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM voice_packs WHERE id=?1", [&id])?;
        if was_active {
            tx.execute("INSERT INTO meta(key,value) VALUES(?1,'builtin') ON CONFLICT(key) DO UPDATE SET value='builtin'", [audio_pack::SOURCE_KEY])?;
        }
        tx.commit()?;
    }
    Ok(json!({"removed": id, "audio_source": audio_pack::state(d)?}))
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "schema_version = 1\nid = \"calm\"\nname = \"Calm voice\"\nversion = \"1.0.0\"\nsummary = \"s\"\nsource = \"local\"\n";

    #[test]
    fn the_built_in_system_voice_pack_speaks_every_canonical_line() {
        let pack = system_pack();
        for (key, line) in audio_pack::KEYS.iter().zip(audio_pack::LINES.iter()) {
            assert_eq!(pack.words(key), Some(*line), "{key}");
        }
    }

    #[test]
    fn a_plain_voice_pack_manifest_parses() {
        let m = parse_manifest(format!("{BASE}[voice_pack]\nmanifest = \"audio-pack.json\"\n").as_bytes()).unwrap();
        assert_eq!(m.id, "calm");
        assert_eq!(m.pack, "audio-pack.json");
    }

    #[test]
    fn code_and_permissions_are_refused() {
        for extra in [
            "[hooks.before_launch]\nsteps = []\n",
            "[[hooks.before_launch]]\nrun = \"sh\"\n",
            "run = \"say hi\"\n",
            "[program]\nartifact = \"x\"\n",
            "[permissions]\nnetwork = true\n",
            "[permissions]\nfiles = [\"~/\"]\n",
        ] {
            let text = if extra.starts_with('[') {
                format!("{BASE}[voice_pack]\nmanifest = \"audio-pack.json\"\n{extra}")
            } else {
                format!("{extra}{BASE}[voice_pack]\nmanifest = \"audio-pack.json\"\n")
            };
            let err = parse_manifest(text.as_bytes()).unwrap_err().to_string();
            assert!(err.contains("data, never code"), "{extra}: {err}");
        }
        let nested = format!("{BASE}[voice_pack]\nmanifest = \"audio-pack.json\"\nrun = \"x\"\n");
        assert!(parse_manifest(nested.as_bytes()).is_err());
    }

    #[test]
    fn other_sections_and_bad_manifest_paths_are_refused() {
        assert!(parse_manifest(format!("{BASE}[voice_pack]\nmanifest = \"audio-pack.json\"\n[rules]\nfiles=[\"a.md\"]\n").as_bytes()).is_err());
        assert!(parse_manifest(format!("{BASE}[voice_pack]\nmanifest = \"../audio-pack.json\"\n").as_bytes()).is_err());
        assert!(parse_manifest(format!("{BASE}[voice_pack]\nmanifest = \"/abs/audio-pack.json\"\n").as_bytes()).is_err());
        assert!(parse_manifest(format!("{BASE}[voice_pack]\nmanifest = \"pack.json\"\n").as_bytes()).is_err());
        assert!(parse_manifest(BASE.as_bytes()).is_err(), "no [voice_pack]");
        assert!(parse_manifest(format!("{}[voice_pack]\nmanifest = \"audio-pack.json\"\n", BASE.replace("schema_version = 1", "schema_version = 2")).as_bytes()).is_err());
    }
}
