//! Skill versions. Each version is one `.md` (a SKILL.md). Agents always get the skill under its
//! one name; only this controller knows there are versions.
//!
//! `<data>/skill-versions/<skill>/versions.json` is the one record of the rotation: `last_index`,
//! `count` and `versions` (position = index; index 0 is the skill's own SKILL.md). The next version
//! is `(last_index + 1) % count`.
//!
//! Each agent turn is given its version before it starts, in its own folder (`assign`), so a tool
//! never needs to notice a file change and agents running at once get different versions. The
//! turn's hold on its version is `agents/<run>.json` beside `versions.json`. A use the tool reports
//! is written to `<data>/evals/skills/<skill>/set-NN/` and completed with the turn's result when
//! the turn ends (`finish_turn`); a turn that never used its version gives it back.
use super::error;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// At most this many added versions per skill, and bytes per version.
const MAX_VERSIONS: usize = 64;
const MAX_BYTES: usize = 256 * 1024;
/// The skill's own `.md` in `versions`: always index 0.
const OWN_NAME: &str = "own .md";
const OWN_FILE: &str = "SKILL.md";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Entry {
    pub name: String,
    pub file: String,
}

/// `versions.json`, exactly.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Record {
    pub last_index: usize,
    pub count: usize,
    pub versions: Vec<Entry>,
}
impl Record {
    fn own() -> Self {
        Record {
            last_index: 0,
            count: 1,
            versions: vec![Entry {
                name: OWN_NAME.into(),
                file: OWN_FILE.into(),
            }],
        }
    }
    pub fn next(&self) -> usize {
        (self.last_index + 1) % self.count
    }
    fn serve_next(&mut self, next: usize) {
        self.count = self.versions.len();
        self.last_index = (next + self.count - 1) % self.count;
    }
    /// A version's id: "own", or its file name without `.md`.
    pub fn id(&self, index: usize) -> String {
        if index == 0 {
            "own".into()
        } else {
            self.versions[index]
                .file
                .trim_end_matches(".md")
                .to_string()
        }
    }
    fn position(&self, file: &str) -> Option<usize> {
        self.versions.iter().position(|v| v.file == file)
    }
}

/// One agent turn's hold on a version: given before the turn starts, used at most once.
#[derive(Clone, Debug, Deserialize, Serialize)]
struct Hold {
    run: String,
    turn: String,
    /// The version's file (`SKILL.md` for the skill's own), so removing others never moves it.
    file: String,
    /// The served skill folder the tool reports a use from.
    dir: PathBuf,
    digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    used: Option<PathBuf>,
}

/// The one lock for every skill's record, holds and use files.
static LOCK: Mutex<()> = Mutex::new(());

/// Test-only crash points (`OVERSEER_TEST_SKILL_CRASH`).
fn crash_point(point: &str) {
    if crate::test_hooks::var("OVERSEER_TEST_SKILL_CRASH").as_deref() == Ok(point) {
        unsafe {
            libc::kill(libc::getpid(), libc::SIGKILL);
        }
        loop {
            std::thread::park();
        }
    }
}

pub fn valid_name(skill: &str) -> bool {
    !skill.is_empty()
        && skill.len() <= 64
        && skill
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn root(data: &Path, skill: &str) -> PathBuf {
    data.join("skill-versions").join(skill)
}

fn holds_dir(data: &Path, skill: &str) -> PathBuf {
    root(data, skill).join("agents")
}

fn sets_dir(data: &Path, skill: &str) -> PathBuf {
    data.join("evals/skills").join(skill)
}

/// Writes a file whole or not at all: a temporary file, synced, renamed over it, folder synced.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension(format!("tmp-{}", std::process::id()));
    {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    if let Some(dir) = path.parent() {
        std::fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    write_atomic(path, &serde_json::to_vec_pretty(value)?)
}

pub fn load(data: &Path, skill: &str) -> Option<Record> {
    let raw = std::fs::read(root(data, skill).join("versions.json")).ok()?;
    let mut record: Record = serde_json::from_slice(&raw).ok()?;
    if record.versions.first()?.file != OWN_FILE {
        return None;
    }
    record.count = record.versions.len();
    record.last_index %= record.count;
    Some(record)
}

fn save(data: &Path, skill: &str, record: &Record) -> Result<()> {
    let dir = root(data, skill);
    crate::paths::ensure_private_dir(&dir)?;
    write_json(&dir.join("versions.json"), record)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The body a tool echoes for a skill: its text after the front matter.
pub fn body(text: &str) -> &str {
    let rest = text
        .strip_prefix("---\n")
        .and_then(|r| r.find("\n---\n").map(|end| &r[end + 5..]));
    rest.unwrap_or(text).trim_start_matches('\n')
}

fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(body(text).trim().as_bytes()))
}

/// A version's text as served: the skill's own front matter (its one name and description) with
/// the version's body, so every tool keeps listing one skill under one name.
fn served_text(own: &str, version: &str) -> String {
    let front = own
        .strip_prefix("---\n")
        .and_then(|r| r.find("\n---\n").map(|end| &own[..end + 4 + 5]));
    match front {
        Some(front) => format!("{front}{}", body(version)),
        None => version.to_string(),
    }
}

fn version_text(data: &Path, skill: &str, record: &Record, index: usize, own: &str) -> String {
    if index == 0 {
        return own.to_string();
    }
    let text = std::fs::read_to_string(root(data, skill).join(&record.versions[index].file))
        .unwrap_or_default();
    served_text(own, &text)
}

/// The text the next agent turn would get, without giving it out.
#[cfg(test)]
pub fn current(data: &Path, skill: &str, own: &str) -> String {
    match load(data, skill) {
        Some(record) => version_text(data, skill, &record, record.next(), own),
        None => own.to_string(),
    }
}

fn holds(data: &Path, skill: &str) -> Vec<Hold> {
    std::fs::read_dir(holds_dir(data, skill))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice(&std::fs::read(e.path()).ok()?).ok())
        .collect()
}

fn hold_path(data: &Path, skill: &str, run: &str) -> PathBuf {
    holds_dir(data, skill).join(format!("{run}.json"))
}

/// Skills with versions.
fn skills(data: &Path) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(data.join("skill-versions"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().map(String::from))
        .filter(|s| valid_name(s))
        .collect();
    out.sort();
    out
}

/// A set's use files in order: (use number, file name, contents).
fn use_files(dir: &Path) -> Vec<(u32, String, Value)> {
    let mut rows: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let n = name.split('-').next()?.parse::<u32>().ok()?;
            let value = serde_json::from_slice(&std::fs::read(e.path()).ok()?).ok()?;
            name.ends_with(".json").then_some((n, name, value))
        })
        .collect();
    rows.sort_by_key(|r| r.0);
    rows
}

/// Set folders by number.
fn set_dirs(data: &Path, skill: &str) -> Vec<(u32, PathBuf)> {
    let mut sets: Vec<_> = std::fs::read_dir(sets_dir(data, skill))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            Some((
                e.file_name()
                    .to_string_lossy()
                    .strip_prefix("set-")?
                    .parse::<u32>()
                    .ok()?,
                e.path(),
            ))
        })
        .collect();
    sets.sort();
    sets
}

/// A set is complete when it holds as many use files as the count its uses were made under.
fn complete(files: &[(u32, String, Value)]) -> bool {
    files
        .first()
        .and_then(|f| f.2["count"].as_u64())
        .is_some_and(|count| files.len() as u64 == count)
}

/// Unfinished sets made under the current versions, oldest first, with the indices they hold. A
/// set started before a later set under another count, or holding a version since removed, is
/// left as it is.
fn open_sets(data: &Path, skill: &str, record: &Record) -> Vec<(u32, PathBuf, Vec<usize>, usize)> {
    let sets: Vec<_> = set_dirs(data, skill)
        .into_iter()
        .map(|(n, dir)| (n, use_files(&dir), dir))
        .collect();
    let count = record.count as u64;
    let current = |f: &(u32, String, Value)| {
        f.2["count"].as_u64() == Some(count)
            && f.2["index"].as_u64().is_some_and(|i| {
                record
                    .versions
                    .get(i as usize)
                    .is_some_and(|v| f.2["file"] == v.file.as_str())
            })
    };
    let since = sets
        .iter()
        .rposition(|s| {
            s.1.first()
                .is_some_and(|f| f.2["count"].as_u64() != Some(count))
        })
        .map_or(0, |i| i + 1);
    sets.into_iter()
        .skip(since)
        .filter(|(_, files, _)| {
            !files.is_empty() && files.len() < record.count && files.iter().all(current)
        })
        .map(|(n, files, dir)| {
            let held = files
                .iter()
                .filter_map(|f| f.2["index"].as_u64().map(|i| i as usize))
                .collect();
            (n, dir, held, files.len())
        })
        .collect()
}

/// The set a use of `index` goes in: the oldest unfinished set without it, otherwise a new one.
fn set_for(
    data: &Path,
    skill: &str,
    record: &Record,
    index: Option<usize>,
) -> (u32, PathBuf, usize) {
    if let Some((n, dir, _, held)) = open_sets(data, skill, record)
        .into_iter()
        .find(|s| index.is_some_and(|i| !s.2.contains(&i)))
    {
        return (n, dir, held);
    }
    let n = set_dirs(data, skill).last().map_or(1, |(n, _)| n + 1);
    (n, sets_dir(data, skill).join(format!("set-{n:02}")), 0)
}

/// The version the next agent turn gets: the next in order, passing over any the oldest unfinished
/// set already has or another running turn holds. When every version is taken, the next in order.
fn choose(data: &Path, skill: &str, record: &Record, run: &str) -> usize {
    let mut taken: Vec<usize> = open_sets(data, skill, record)
        .into_iter()
        .next()
        .map(|s| s.2)
        .unwrap_or_default();
    taken.extend(
        holds(data, skill)
            .iter()
            .filter(|h| h.used.is_none() && h.run != run)
            .filter_map(|h| record.position(&h.file)),
    );
    let start = record.next();
    (0..record.count)
        .map(|k| (start + k) % record.count)
        .find(|i| !taken.contains(i))
        .unwrap_or(start)
}

/// Gives a turn of `run` its version of `skill` before the turn starts; `dir` is the folder its
/// SKILL.md is served from. Returns the text to serve. A skill without versions is its own text.
pub fn assign(
    data: &Path,
    skill: &str,
    run: &str,
    turn: &str,
    dir: &Path,
    own: &str,
) -> Result<String> {
    let _guard = LOCK.lock().unwrap();
    let Some(mut record) = load(data, skill) else {
        return Ok(own.to_string());
    };
    // The run's previous turn, if it never finished here (a restart), ends first.
    finish_locked(data, skill, run, &|_| None)?;
    let index = choose(data, skill, &record, run);
    let text = version_text(data, skill, &record, index, own);
    crate::paths::ensure_private_dir(&holds_dir(data, skill))?;
    let hold = Hold {
        run: run.into(),
        turn: turn.into(),
        file: record.versions[index].file.clone(),
        dir: dir.to_path_buf(),
        digest: digest(&text),
        used: None,
    };
    write_json(&hold_path(data, skill, run), &hold)?;
    crash_point("after_hold");
    record.last_index = index;
    save(data, skill, &record)?;
    Ok(text)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b
        || std::fs::canonicalize(a)
            .ok()
            .is_some_and(|a| std::fs::canonicalize(b).ok() == Some(a))
}

/// The use file a run's turn already wrote, if any (a line read again after a restart).
fn written_use(data: &Path, skill: &str, run: &str, turn: &str) -> Option<PathBuf> {
    set_dirs(data, skill)
        .into_iter()
        .rev()
        .take(4)
        .find_map(|(_, dir)| {
            let files = use_files(&dir);
            files
                .into_iter()
                .find(|f| f.2["agent"]["run_id"] == run && f.2["agent"]["turn_id"] == turn)
                .map(|f| dir.join(f.1))
        })
}

/// Records one use the tool reported from the served folder `dir`, against the version that turn
/// was given. `served` is the text the tool echoed, when it echoes one; otherwise the turn's served
/// file is what it read. A turn counts one use:
/// the same version used again in that turn is not counted again.
pub fn record_use(
    data: &Path,
    dir: &Path,
    served: Option<&str>,
    agent: &Value,
) -> Result<Option<Value>> {
    let _guard = LOCK.lock().unwrap();
    let Some((skill, mut hold)) = skills(data).into_iter().find_map(|s| {
        holds(data, &s)
            .into_iter()
            .find(|h| same_dir(&h.dir, dir))
            .map(|h| (s, h))
    }) else {
        return Ok(None);
    };
    let Some(record) = load(data, &skill) else {
        return Ok(None);
    };
    if hold.used.is_some() {
        return Ok(None);
    }
    if let Some(path) = written_use(data, &skill, &hold.run, &hold.turn) {
        hold.used = Some(path);
        write_json(&hold_path(data, &skill, &hold.run), &hold)?;
        return Ok(None);
    }
    // A tool that does not echo the text (Codex) read this turn's own SKILL.md, written once.
    let served = served
        .map(String::from)
        .or_else(|| std::fs::read_to_string(dir.join("SKILL.md")).ok());
    let served = served.as_deref();
    let matches = served.is_none_or(|text| digest(text) == hold.digest);
    let index = record.position(&hold.file).filter(|_| matches);
    let (set, set_dir, held) = set_for(data, &skill, &record, index);
    std::fs::create_dir_all(&set_dir)?;
    let id = index
        .map(|i| record.id(i))
        .unwrap_or_else(|| "unknown".into());
    let mut row = Map::new();
    row.insert("skill".into(), json!(skill));
    row.insert("set".into(), json!(set));
    row.insert("use".into(), json!(held + 1));
    if let Some(i) = index {
        row.insert("index".into(), json!(i));
        row.insert("version".into(), json!(record.versions[i].name));
        row.insert("file".into(), json!(record.versions[i].file));
    }
    row.insert("count".into(), json!(record.count));
    if let Some(text) = served {
        row.insert("served_digest".into(), json!(digest(text)));
    }
    let mut agent = agent.clone();
    agent["run_id"] = json!(hold.run);
    agent["turn_id"] = json!(hold.turn);
    row.insert("agent".into(), agent);
    row.insert("used_ms".into(), json!(now_ms()));
    row.insert("result".into(), json!("not reported"));
    let row = Value::Object(row);
    let path = set_dir.join(format!("{}-{id}.json", held + 1));
    write_json(&path, &row)?;
    crash_point("after_use");
    hold.used = Some(path);
    write_json(&hold_path(data, &skill, &hold.run), &hold)?;
    Ok(Some(row))
}

/// Ends `run`'s hold on `skill`: a used version gets its turn's result (`result_of(turn)`, when the
/// turn reported one); an unused one is given back, so the next turn gets it.
fn finish_locked(
    data: &Path,
    skill: &str,
    run: &str,
    result_of: &dyn Fn(&str) -> Option<Value>,
) -> Result<()> {
    let path = hold_path(data, skill, run);
    let Some(mut hold) = std::fs::read(&path)
        .ok()
        .and_then(|raw| serde_json::from_slice::<Hold>(&raw).ok())
    else {
        return Ok(());
    };
    if hold.used.is_none() {
        hold.used = written_use(data, skill, &hold.run, &hold.turn);
    }
    match &hold.used {
        Some(file) => {
            if let (Some(result), Some(mut row)) = (
                result_of(&hold.turn),
                std::fs::read(file)
                    .ok()
                    .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok()),
            ) {
                row["result"] = result;
                write_json(file, &row)?;
            }
        }
        None => {
            if let Some(mut record) = load(data, skill) {
                if record.position(&hold.file) == Some(record.last_index)
                    && !holds(data, skill).iter().any(|h| {
                        h.run != run && record.position(&h.file) == Some(record.last_index)
                    })
                {
                    record.last_index = (record.last_index + record.count - 1) % record.count;
                    save(data, skill, &record)?;
                }
            }
        }
    }
    std::fs::remove_file(&path)?;
    // The folder goes with the last hold (removing a folder that still has files fails).
    let _ = std::fs::remove_dir(holds_dir(data, skill));
    Ok(())
}

/// Ends every hold of `run` when its turn ends (or after a restart, for a run that has ended).
pub fn finish_turn(
    data: &Path,
    run: &str,
    result_of: &dyn Fn(&str) -> Option<Value>,
) -> Result<()> {
    let _guard = LOCK.lock().unwrap();
    for skill in skills(data) {
        finish_locked(data, &skill, run, result_of)?;
    }
    Ok(())
}

/// Runs that hold a version: checked after a restart.
pub fn holding_runs(data: &Path) -> Vec<String> {
    let mut runs: Vec<String> = skills(data)
        .iter()
        .flat_map(|s| holds(data, s))
        .map(|h| h.run)
        .collect();
    runs.sort();
    runs.dedup();
    runs
}

/// Whether `run` holds a version of any skill.
pub fn holds_any(data: &Path, run: &str) -> bool {
    skills(data)
        .iter()
        .any(|s| hold_path(data, s, run).is_file())
}

/// A file name for a version's `.md`, from its name, unique in the record.
fn file_for(record: &Record, name: &str) -> String {
    let mut slug = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug: String = slug.trim_end_matches('-').chars().take(48).collect();
    let base = if slug.is_empty() || slug == "own" || slug == "skill" {
        format!("version-{slug}").trim_end_matches('-').to_string()
    } else {
        slug
    };
    let taken = |f: &str| {
        record
            .versions
            .iter()
            .any(|v| v.file.eq_ignore_ascii_case(f))
    };
    let mut file = format!("{base}.md");
    let mut n = 2;
    while taken(&file) {
        file = format!("{base}-{n}.md");
        n += 1;
    }
    file
}

/// Adds a version (the text of a SKILL.md) last in serving order. The version served next stays next.
pub fn add(data: &Path, skill: &str, text: &str, name: Option<&str>) -> Result<Record> {
    if !valid_name(skill) {
        return Err(error(
            "invalid_skill",
            "A skill name is lowercase letters, digits and dashes",
        ));
    }
    if text.trim().is_empty() || text.len() > MAX_BYTES {
        return Err(error(
            "invalid_skill",
            "A version is a nonempty .md of at most 256 KB",
        ));
    }
    let _guard = LOCK.lock().unwrap();
    let mut record = load(data, skill).unwrap_or_else(Record::own);
    if record.count > MAX_VERSIONS {
        return Err(error(
            "invalid_skill",
            "A skill has at most 64 added versions",
        ));
    }
    let next = record.next();
    let name = name
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(String::from)
        .unwrap_or_else(|| format!("v{}", record.count + 1));
    let file = file_for(&record, &name);
    crate::paths::ensure_private_dir(&root(data, skill))?;
    write_atomic(&root(data, skill).join(&file), text.as_bytes())?;
    record.versions.push(Entry { name, file });
    record.serve_next(next);
    save(data, skill, &record)?;
    Ok(record)
}

/// Removes added versions by id; the skill's own `.md` is never removed. The version served next
/// stays next when it stays; otherwise the index is clamped to the new count. A version a running
/// turn already has stays in that turn's folder.
pub fn remove(data: &Path, skill: &str, ids: &[String]) -> Result<Record> {
    let _guard = LOCK.lock().unwrap();
    let mut record =
        load(data, skill).ok_or_else(|| error("not_found", "This skill has no versions"))?;
    let next = record.next();
    let next_file = record.versions[next].file.clone();
    let gone = |record: &Record, i: usize| i > 0 && ids.contains(&record.id(i));
    let kept: Vec<Entry> = (0..record.count)
        .filter(|i| !gone(&record, *i))
        .map(|i| record.versions[i].clone())
        .collect();
    let removed: Vec<String> = (1..record.count)
        .filter(|i| gone(&record, *i))
        .map(|i| record.versions[i].file.clone())
        .collect();
    let next = kept
        .iter()
        .position(|v| v.file == next_file)
        .unwrap_or(next.min(kept.len() - 1));
    record.versions = kept;
    record.serve_next(next);
    save(data, skill, &record)?;
    for file in removed {
        let _ = std::fs::remove_file(root(data, skill).join(file));
    }
    Ok(record)
}

/// `skills.versions.get`: a skill's versions in serving order, the one served next, and its sets.
pub fn describe(data: &Path, skill: &str) -> Value {
    let record = load(data, skill).unwrap_or_else(Record::own);
    let rows: Vec<Value> = (0..record.count)
        .map(|i| json!({"id":record.id(i),"label":if i == 0 { "Its own .md".to_string() } else { record.versions[i].name.clone() },"file":record.versions[i].file,"index":i}))
        .collect();
    let sets: Vec<Value> = set_dirs(data, skill)
        .into_iter()
        .map(|(_, dir)| {
            let files = use_files(&dir);
            let uses: Vec<String> = files.iter().map(|f| f.1.trim_end_matches(".json").split_once('-').map(|x| x.1).unwrap_or_default().to_string()).collect();
            json!({"name":dir.file_name().map(|n| n.to_string_lossy().to_string()),"path":dir,"uses":uses,"complete":complete(&files)})
        })
        .collect();
    let next = record.next();
    json!({"skill":skill,"count":record.count,"last_index":record.last_index,"index":next,"next":record.id(next),
        "versions":rows,"results":sets_dir(data, skill),"sets":sets})
}

/// `mods.skills.versions.get`, `.add` and `.remove`.
pub fn rpc(method: &str, p: &Value) -> Result<Value> {
    let data = crate::paths::data_dir();
    let skill = p["skill"]
        .as_str()
        .filter(|s| valid_name(s))
        .ok_or_else(|| {
            error(
                "invalid_skill",
                "A skill name is lowercase letters, digits and dashes",
            )
        })?;
    match method {
        "add" => {
            add(
                &data,
                skill,
                p["text"].as_str().unwrap_or_default(),
                p["label"].as_str(),
            )?;
        }
        "remove" => {
            let ids: Vec<String> = serde_json::from_value(p["ids"].clone()).unwrap_or_default();
            remove(&data, skill, &ids)?;
        }
        _ => {}
    }
    Ok(describe(&data, skill))
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWN: &str = "---\nname: example-skill\ndescription: An example.\n---\nOWN BODY\n";

    fn ids(data: &Path) -> Vec<String> {
        let record = load(data, "example-skill").unwrap();
        (0..record.count).map(|i| record.id(i)).collect()
    }

    /// One agent turn: given its version, uses it (or not), ends. Returns the body it was served.
    fn turn(data: &Path, run: &str, uses: bool) -> String {
        let dir = data.join("agents").join(run).join("example-skill");
        let text = assign(
            data,
            "example-skill",
            run,
            &format!("{run}-turn"),
            &dir,
            OWN,
        )
        .unwrap();
        if uses {
            record_use(data, &dir, Some(body(&text)), &json!({"tool":"claude"})).unwrap();
        }
        finish_turn(data, run, &|_| Some(json!({"outcome":"finished"}))).unwrap();
        body(&text).trim().to_string()
    }

    /// The bodies the recorded uses were served, in set order then use order.
    fn served(data: &Path, bodies: &[&str]) -> Vec<String> {
        let record = load(data, "example-skill").unwrap();
        let texts: Vec<String> = (0..record.count)
            .map(|i| version_text(data, "example-skill", &record, i, OWN))
            .collect();
        set_dirs(data, "example-skill")
            .into_iter()
            .flat_map(|(_, dir)| use_files(&dir))
            .map(|f| {
                let d = f.2["served_digest"].as_str().unwrap().to_string();
                texts
                    .iter()
                    .position(|t| digest(t) == d)
                    .map(|i| body(&texts[i]).trim().to_string())
                    .unwrap_or_else(|| {
                        bodies
                            .iter()
                            .find(|b| digest(b) == d)
                            .map(|b| b.to_string())
                            .unwrap_or(d)
                    })
            })
            .collect()
    }

    #[test]
    fn add_3_add_10_delete_5_delete_all_add_1_back() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        for i in 0..3 {
            add(data, "example-skill", &format!("V{i}"), None).unwrap();
        }
        assert_eq!(load(data, "example-skill").unwrap().count, 4);
        for i in 0..10 {
            add(data, "example-skill", &format!("W{i}"), None).unwrap();
        }
        assert_eq!(load(data, "example-skill").unwrap().count, 14);
        let five: Vec<String> = ids(data)[1..6].to_vec();
        assert_eq!(remove(data, "example-skill", &five).unwrap().count, 9);
        let all: Vec<String> = ids(data)[1..].to_vec();
        let record = remove(data, "example-skill", &all).unwrap();
        assert_eq!(record.count, 1, "the skill's own .md always stays");
        assert_eq!(
            current(data, "example-skill", OWN),
            OWN,
            "with no versions the skill is its own .md"
        );
        let record = add(data, "example-skill", "BACK", Some("Back again")).unwrap();
        assert_eq!(record.count, 2);
        assert_eq!(
            record.versions[1],
            Entry {
                name: "Back again".into(),
                file: "back-again.md".into()
            }
        );
        assert!(
            !root(data, "example-skill").join("v2.md").exists(),
            "removed versions leave no file"
        );
        let saved: Value = serde_json::from_slice(
            &std::fs::read(root(data, "example-skill").join("versions.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            saved,
            json!({"last_index":1,"count":2,"versions":[{"name":"own .md","file":"SKILL.md"},{"name":"Back again","file":"back-again.md"}]}),
            "versions.json holds the rotation and nothing else"
        );
    }

    #[test]
    fn each_use_moves_to_the_next_version_and_wraps() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "example-skill", "---\nname: x\n---\nSECOND", None).unwrap();
        add(data, "example-skill", "THIRD", None).unwrap();
        let got: Vec<String> = (0..7).map(|i| turn(data, &format!("r{i}"), true)).collect();
        assert_eq!(
            got,
            ["OWN BODY", "SECOND", "THIRD", "OWN BODY", "SECOND", "THIRD", "OWN BODY"]
        );
        assert_eq!(
            served(data, &[]),
            got,
            "the recorded uses, by served digest, are the same sequence"
        );
        let sets = data.join("evals/skills/example-skill");
        for set in ["set-01", "set-02"] {
            let names: Vec<String> = use_files(&sets.join(set))
                .into_iter()
                .map(|f| f.1)
                .collect();
            assert_eq!(
                names,
                ["1-own.json", "2-v2.json", "3-v3.json"],
                "{set}: one file per use, nothing else"
            );
            let use2: Value =
                serde_json::from_slice(&std::fs::read(sets.join(set).join("2-v2.json")).unwrap())
                    .unwrap();
            assert_eq!(
                (
                    use2["index"].as_u64(),
                    use2["count"].as_u64(),
                    use2["version"].as_str()
                ),
                (Some(1), Some(3), Some("v2"))
            );
            assert_eq!(use2["result"]["outcome"], "finished");
        }
        let described = describe(data, "example-skill");
        assert_eq!(
            described["sets"][0]["complete"], true,
            "three files of a count of three: complete"
        );
        assert_eq!(described["sets"][2]["complete"], false);
        assert_eq!(
            described["sets"][2]["uses"],
            json!(["own"]),
            "the seventh use starts the next set"
        );
        assert_eq!(
            (
                described["last_index"].as_u64(),
                described["index"].as_u64()
            ),
            (Some(0), Some(1))
        );
        assert!(
            holding_runs(data).is_empty(),
            "every turn let go of its version"
        );
        assert!(
            !holds_dir(data, "example-skill").exists(),
            "and no empty folder is left"
        );
    }

    #[test]
    fn a_turn_that_never_uses_its_version_gives_it_back() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "example-skill", "SECOND", None).unwrap();
        add(data, "example-skill", "THIRD", None).unwrap();
        let mut got = vec![];
        for (i, uses) in [true, false, false, true, false, true, true]
            .into_iter()
            .enumerate()
        {
            let body = turn(data, &format!("r{i}"), uses);
            if uses {
                got.push(body);
            }
        }
        assert_eq!(
            got,
            ["OWN BODY", "SECOND", "THIRD", "OWN BODY"],
            "unused turns leave no gap"
        );
        assert_eq!(served(data, &[]), got);
    }

    #[test]
    fn the_index_is_clamped_when_the_count_shrinks() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        for i in 0..4 {
            add(data, "example-skill", &format!("V{i}"), None).unwrap();
        }
        for i in 0..4 {
            turn(data, &format!("r{i}"), true);
        }
        assert_eq!(load(data, "example-skill").unwrap().next(), 4);
        let record = remove(data, "example-skill", &["v4".into(), "v5".into()]).unwrap();
        assert_eq!(record.count, 3);
        assert_eq!(
            record.next(),
            2,
            "v5 was next and is gone: the last version is next"
        );
        let record = remove(data, "example-skill", &["v2".into()]).unwrap();
        assert_eq!(
            (record.count, record.next()),
            (2, 1),
            "v3 stays the one served next"
        );
        turn(data, "r9", true);
        assert_eq!(
            load(data, "example-skill").unwrap().next(),
            0,
            "wraps after the last"
        );
    }

    #[test]
    fn a_second_use_in_one_turn_is_the_same_version_counted_once() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "example-skill", "SECOND", None).unwrap();
        let dir = data.join("agents/r1/example-skill");
        let text = assign(data, "example-skill", "r1", "t1", &dir, OWN).unwrap();
        assert!(record_use(data, &dir, Some(body(&text)), &json!({}))
            .unwrap()
            .is_some());
        assert!(record_use(data, &dir, Some(body(&text)), &json!({}))
            .unwrap()
            .is_none());
        assert!(
            record_use(data, &data.join("elsewhere"), None, &json!({}))
                .unwrap()
                .is_none(),
            "a folder Overseer did not serve records nothing"
        );
        finish_turn(data, "r1", &|_| None).unwrap();
        assert_eq!(turn(data, "r2", true), "SECOND");
    }

    #[test]
    fn agents_running_at_once_get_different_versions() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        for i in 0..4 {
            add(data, "example-skill", &format!("V{i}"), None).unwrap();
        }
        // Five turns start before any uses its version.
        let dirs: Vec<PathBuf> = (0..5)
            .map(|i| data.join(format!("agents/r{i}/example-skill")))
            .collect();
        let texts: Vec<String> = (0..5)
            .map(|i| assign(data, "example-skill", &format!("r{i}"), "t", &dirs[i], OWN).unwrap())
            .collect();
        let mut bodies: Vec<String> = texts.iter().map(|t| body(t).trim().to_string()).collect();
        bodies.sort();
        assert_eq!(
            bodies,
            ["OWN BODY", "V0", "V1", "V2", "V3"],
            "each a different version"
        );
        for i in [3, 0, 4, 1, 2] {
            record_use(data, &dirs[i], Some(body(&texts[i])), &json!({})).unwrap();
            finish_turn(data, &format!("r{i}"), &|_| None).unwrap();
        }
        let described = describe(data, "example-skill");
        assert_eq!(described["sets"].as_array().unwrap().len(), 1);
        assert_eq!(
            described["sets"][0]["complete"], true,
            "one complete set: nothing lost or counted twice"
        );
        assert_eq!(
            turn(data, "r9", true),
            "OWN BODY",
            "the next turn starts the next round"
        );
    }

    #[test]
    fn a_long_run_with_versions_added_and_removed_matches_the_rotation() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "example-skill", "B", None).unwrap();
        add(data, "example-skill", "C", None).unwrap();
        let mut want = vec![];
        let mut got = vec![];
        let order = |data: &Path| -> Vec<String> {
            let record = load(data, "example-skill").unwrap();
            (0..record.count)
                .map(|i| {
                    body(&version_text(data, "example-skill", &record, i, OWN))
                        .trim()
                        .to_string()
                })
                .collect()
        };
        let mut n = 0;
        let mut run = |data: &Path, k: usize, want: &mut Vec<String>, got: &mut Vec<String>| {
            for _ in 0..k {
                let record = load(data, "example-skill").unwrap();
                want.push(order(data)[record.next()].clone());
                got.push(turn(data, &format!("r{n}"), true));
                n += 1;
            }
        };
        run(data, 10, &mut want, &mut got);
        add(data, "example-skill", "D", None).unwrap();
        run(data, 9, &mut want, &mut got);
        remove(data, "example-skill", &["v2".into()]).unwrap();
        run(data, 7, &mut want, &mut got);
        add(data, "example-skill", "E", Some("e")).unwrap();
        run(data, 8, &mut want, &mut got);
        assert_eq!(got.len(), 34);
        assert_eq!(got, want, "every use got the version the rotation named");
        assert_eq!(
            served(data, &["B"]),
            got,
            "and the use files say the same, by served digest"
        );
        // No repeats or skips: each run of `count` uses between changes covers every version.
        assert_eq!(&got[..6], ["OWN BODY", "B", "C", "OWN BODY", "B", "C"]);
    }

    #[test]
    fn a_use_gets_its_turns_result_when_the_turn_ends() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "result-skill", "SECOND", None).unwrap();
        let dir = data.join("agents/run-result/result-skill");
        assign(data, "result-skill", "run-result", "turn-1", &dir, OWN).unwrap();
        record_use(data, &dir, None, &json!({"tool":"claude"})).unwrap();
        let file = || -> Value {
            serde_json::from_slice(
                &std::fs::read(data.join("evals/skills/result-skill/set-01/1-own.json")).unwrap(),
            )
            .unwrap()
        };
        assert_eq!(
            file()["result"],
            "not reported",
            "written at the moment of use"
        );
        assert_eq!(holding_runs(data), ["run-result"]);
        let result = json!({"outcome":"finished","duration_ms":1200});
        finish_turn(data, "run-result", &|turn| {
            (turn == "turn-1").then(|| result.clone())
        })
        .unwrap();
        assert_eq!(file()["result"], result);
        assert!(holding_runs(data).is_empty());
    }
}
