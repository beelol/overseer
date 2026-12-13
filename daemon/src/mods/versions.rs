//! Skill versions. Each version is one `.md` (a SKILL.md); agents always get the skill under its
//! one name and only this module knows there are versions.
//!
//! `<data>/skill-versions/<skill>/versions.json` holds `last_index`, `count` and `versions`
//! (index 0 is the skill's own SKILL.md); the next version is `(last_index + 1) % count`. Each
//! agent turn is given its version before it starts (`assign`) and holds it in the store's
//! `skill_version_holds`. A use the tool reports goes to `<data>/evals/skills/<skill>/set-NN/`
//! and gets its turn's result when the turn ends (`finish_turn`); an unused version goes back.
use super::error;
use crate::store::Store;
use crate::test_hooks::crash_at;
use anyhow::Result;
use rusqlite::params;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// At most this many added versions per skill, and bytes per version.
const MAX_VERSIONS: usize = 64;
const MAX_BYTES: usize = 256 * 1024;
const OWN_FILE: &str = "SKILL.md";
const BAD_NAME: &str = "A skill name is lowercase letters, digits and dashes";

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
    /// A skill with no added versions: its own `.md` alone.
    fn own() -> Self {
        let own = Entry {
            name: "own .md".into(),
            file: OWN_FILE.into(),
        };
        Record {
            last_index: 0,
            count: 1,
            versions: vec![own],
        }
    }

    pub fn next(&self) -> usize {
        (self.last_index + 1) % self.count
    }

    /// A version's id: "own", or its file name without `.md`.
    pub fn id(&self, index: usize) -> String {
        match index {
            0 => "own".into(),
            _ => self.versions[index].file.trim_end_matches(".md").into(),
        }
    }

    fn position(&self, file: &str) -> Option<usize> {
        self.versions.iter().position(|v| v.file == file)
    }

    /// Replaces the versions, keeping `next` the one served next.
    fn set(&mut self, versions: Vec<Entry>, next: usize) {
        self.count = versions.len();
        self.versions = versions;
        self.last_index = (next + self.count - 1) % self.count;
    }
}

/// One agent turn's hold on a version: a row of `skill_version_holds`.
struct Hold {
    run: String,
    skill: String,
    turn: String,
    /// The version's file, so removing other versions never moves it.
    file: String,
    /// The served skill folder the tool reports a use from.
    dir: PathBuf,
    digest: String,
    used: Option<PathBuf>,
}

/// A set folder: its number, path and use files (name, contents) in use order.
type Set = (u32, PathBuf, Vec<(String, Value)>);

/// One lock for every skill's files.
static LOCK: Mutex<()> = Mutex::new(());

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

fn sets_dir(data: &Path, skill: &str) -> PathBuf {
    data.join("evals/skills").join(skill)
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    crate::paths::write_bytes_atomic(path, &serde_json::to_vec_pretty(value)?, 0o600)
}

pub fn load(data: &Path, skill: &str) -> Option<Record> {
    let mut record: Record = read_json(&root(data, skill).join("versions.json"))?;
    if record.versions.first()?.file != OWN_FILE {
        return None;
    }
    record.count = record.versions.len();
    record.last_index %= record.count;
    Some(record)
}

fn save(data: &Path, skill: &str, record: &Record) -> Result<()> {
    crate::paths::ensure_private_dir(&root(data, skill))?;
    write_json(&root(data, skill).join("versions.json"), record)
}

/// A SKILL.md split into its front matter (with both `---` lines) and its body.
fn split(text: &str) -> (&str, &str) {
    let end = text
        .strip_prefix("---\n")
        .and_then(|rest| rest.find("\n---\n"))
        .map_or(0, |at| at + 9);
    (&text[..end], text[end..].trim_start_matches('\n'))
}

/// The body a tool echoes for a skill: its text after the front matter.
pub fn body(text: &str) -> &str {
    split(text).1
}

fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(body(text).trim().as_bytes()))
}

/// A version as served: the skill's own front matter (its one name and description) with the
/// version's body, so every tool keeps listing one skill under one name.
fn version_text(data: &Path, skill: &str, record: &Record, index: usize, own: &str) -> String {
    if index == 0 {
        return own.to_string();
    }
    let path = root(data, skill).join(&record.versions[index].file);
    let version = std::fs::read_to_string(path).unwrap_or_default();
    format!("{}{}", split(own).0, body(&version))
}

fn holds(store: &Store) -> Result<Vec<Hold>> {
    let mut stmt = store.conn.prepare(
        "SELECT run_id, skill, turn_id, file, dir, digest, used FROM skill_version_holds",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Hold {
            run: r.get(0)?,
            skill: r.get(1)?,
            turn: r.get(2)?,
            file: r.get(3)?,
            dir: PathBuf::from(r.get::<_, String>(4)?),
            digest: r.get(5)?,
            used: r.get::<_, Option<String>>(6)?.map(PathBuf::from),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn mark_used(store: &Store, hold: &Hold, path: &Path) -> Result<()> {
    store.conn.execute(
        "UPDATE skill_version_holds SET used=?3 WHERE run_id=?1 AND skill=?2",
        params![hold.run, hold.skill, path.to_string_lossy()],
    )?;
    Ok(())
}

/// The skill's sets, by number.
fn sets(data: &Path, skill: &str) -> Vec<Set> {
    let folders = std::fs::read_dir(sets_dir(data, skill))
        .into_iter()
        .flatten()
        .flatten();
    let mut sets: Vec<Set> = folders
        .filter_map(|e| {
            let n = e.file_name().to_str()?.strip_prefix("set-")?.parse().ok()?;
            Some((n, e.path(), use_files(&e.path())))
        })
        .collect();
    sets.sort_by_key(|s| s.0);
    sets
}

fn use_files(dir: &Path) -> Vec<(String, Value)> {
    let files = std::fs::read_dir(dir).into_iter().flatten().flatten();
    let mut rows: Vec<(u32, String, Value)> = files
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            let n = name.split('-').next()?.parse().ok()?;
            let value = read_json(&e.path())?;
            name.ends_with(".json").then_some((n, name, value))
        })
        .collect();
    rows.sort_by_key(|r| r.0);
    rows.into_iter()
        .map(|(_, name, value)| (name, value))
        .collect()
}

/// A set is complete when it holds as many use files as the count its uses were made under.
fn complete(files: &[(String, Value)]) -> bool {
    let count = files.first().and_then(|f| f.1["count"].as_u64());
    count == Some(files.len() as u64)
}

/// The indices of the versions a set has used.
fn indices(set: &Set) -> Vec<usize> {
    let index = |f: &(String, Value)| f.1["index"].as_u64().map(|i| i as usize);
    set.2.iter().filter_map(index).collect()
}

/// Unfinished sets made under the current versions, oldest first. Each set holds one use of
/// each version.
fn open_sets<'a>(record: &'a Record, sets: &'a [Set]) -> impl Iterator<Item = &'a Set> {
    let current = |f: &(String, Value)| {
        let version = f.1["index"]
            .as_u64()
            .and_then(|i| record.versions.get(i as usize));
        f.1["count"].as_u64() == Some(record.count as u64)
            && version.is_some_and(|v| f.1["file"] == v.file.as_str())
    };
    sets.iter()
        .filter(move |s| s.2.len() < record.count && s.2.iter().all(current))
}

/// The version the next agent turn gets: the next in order, passing over any the oldest unfinished
/// set already has or another running turn holds; when all are taken, the next.
fn choose(store: &Store, data: &Path, skill: &str, record: &Record, run: &str) -> Result<usize> {
    let sets = sets(data, skill);
    let mut taken = open_sets(record, &sets).next().map_or(vec![], indices);
    for hold in holds(store)? {
        if hold.skill == skill && hold.run != run && hold.used.is_none() {
            taken.extend(record.position(&hold.file));
        }
    }
    let start = record.next();
    let free = (0..record.count)
        .map(|k| (start + k) % record.count)
        .find(|i| !taken.contains(i));
    Ok(free.unwrap_or(start))
}

/// Gives a turn of `run` its version of `skill` before the turn starts; `dir` is the folder its
/// SKILL.md is served from. Returns the text to serve. A skill without versions is its own text.
pub fn assign(
    store: &Store,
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
    for hold in holds(store)?
        .iter()
        .filter(|h| h.run == run && h.skill == skill)
    {
        finish(store, data, hold, &|_| None)?;
    }
    let index = choose(store, data, skill, &record, run)?;
    let text = version_text(data, skill, &record, index, own);
    store.conn.execute(
        "INSERT INTO skill_version_holds(run_id, skill, turn_id, file, dir, digest) VALUES(?1,?2,?3,?4,?5,?6)",
        params![run, skill, turn, record.versions[index].file, dir.to_string_lossy(), digest(&text)],
    )?;
    crash_at("OVERSEER_TEST_SKILL_CRASH", "after_hold");
    record.last_index = index;
    save(data, skill, &record)?;
    Ok(text)
}

fn same_dir(a: &Path, b: &Path) -> bool {
    a == b || std::fs::canonicalize(a).is_ok_and(|a| std::fs::canonicalize(b).is_ok_and(|b| a == b))
}

/// The use file a turn already wrote, if any (its line read again after a restart).
fn written_use(sets: &[Set], hold: &Hold) -> Option<PathBuf> {
    sets.iter().rev().find_map(|(_, dir, files)| {
        let mine = |f: &&(String, Value)| {
            f.1["agent"]["run_id"] == hold.run.as_str()
                && f.1["agent"]["turn_id"] == hold.turn.as_str()
        };
        files.iter().find(mine).map(|f| dir.join(&f.0))
    })
}

/// Records one use the tool reported from the served folder `dir` against the version that turn
/// was given. `served` is the text the tool echoed, if any; otherwise the turn's served file is
/// what it read. A turn counts one use.
pub fn record_use(
    store: &Store,
    data: &Path,
    dir: &Path,
    served: Option<&str>,
    agent: &Value,
) -> Result<Option<Value>> {
    let _guard = LOCK.lock().unwrap();
    let Some(hold) = holds(store)?.into_iter().find(|h| same_dir(&h.dir, dir)) else {
        return Ok(None);
    };
    let Some(record) = load(data, &hold.skill).filter(|_| hold.used.is_none()) else {
        return Ok(None);
    };
    let sets = sets(data, &hold.skill);
    if let Some(path) = written_use(&sets, &hold) {
        mark_used(store, &hold, &path)?;
        return Ok(None);
    }
    let served = served
        .map(String::from)
        .or_else(|| std::fs::read_to_string(dir.join(OWN_FILE)).ok());
    let matches = served
        .as_deref()
        .is_none_or(|text| digest(text) == hold.digest);
    let index = record.position(&hold.file).filter(|_| matches);
    // The oldest unfinished set without this version, otherwise a new one.
    let open = open_sets(&record, &sets).find(|s| index.is_some_and(|i| !indices(s).contains(&i)));
    let (set, set_dir, held) = match open {
        Some(open) => (open.0, open.1.clone(), open.2.len()),
        None => {
            let n = sets.last().map_or(1, |s| s.0 + 1);
            let dir = sets_dir(data, &hold.skill).join(format!("set-{n:02}"));
            (n, dir, 0)
        }
    };
    std::fs::create_dir_all(&set_dir)?;
    let mut agent = agent.clone();
    agent["run_id"] = json!(hold.run);
    agent["turn_id"] = json!(hold.turn);
    let mut row = json!({"skill": hold.skill, "set": set, "use": held + 1, "count": record.count,
        "agent": agent, "used_ms": crate::daemon::now(), "result": "not reported"});
    if let Some(i) = index {
        row["index"] = json!(i);
        row["version"] = json!(record.versions[i].name);
        row["file"] = json!(record.versions[i].file);
    }
    if let Some(text) = &served {
        row["served_digest"] = json!(digest(text));
    }
    let id = index.map_or("unknown".into(), |i| record.id(i));
    let path = set_dir.join(format!("{}-{id}.json", held + 1));
    write_json(&path, &row)?;
    crash_at("OVERSEER_TEST_SKILL_CRASH", "after_use");
    mark_used(store, &hold, &path)?;
    Ok(Some(row))
}

/// Ends one hold: a used version gets its turn's result (`result_of(turn)`, when the turn
/// reported one); an unused one is given back, so the next turn gets it.
fn finish(
    store: &Store,
    data: &Path,
    hold: &Hold,
    result_of: &dyn Fn(&str) -> Option<Value>,
) -> Result<()> {
    let used = hold
        .used
        .clone()
        .or_else(|| written_use(&sets(data, &hold.skill), hold));
    if let Some(file) = used {
        if let (Some(result), Some(mut row)) = (result_of(&hold.turn), read_json::<Value>(&file)) {
            row["result"] = result;
            write_json(&file, &row)?;
        }
    } else if let Some(mut record) = load(data, &hold.skill) {
        let last = Some(record.last_index);
        let others = holds(store)?;
        let shared = others.iter().any(|h| {
            h.run != hold.run && h.skill == hold.skill && record.position(&h.file) == last
        });
        if record.position(&hold.file) == last && !shared {
            record.last_index = (record.last_index + record.count - 1) % record.count;
            save(data, &hold.skill, &record)?;
        }
    }
    store.conn.execute(
        "DELETE FROM skill_version_holds WHERE run_id=?1 AND skill=?2",
        params![hold.run, hold.skill],
    )?;
    Ok(())
}

/// Ends every hold of `run` when its turn ends (or after a restart, for a run that has ended).
pub fn finish_turn(
    store: &Store,
    data: &Path,
    run: &str,
    result_of: &dyn Fn(&str) -> Option<Value>,
) -> Result<()> {
    let _guard = LOCK.lock().unwrap();
    for hold in holds(store)?.iter().filter(|h| h.run == run) {
        finish(store, data, hold, result_of)?;
    }
    Ok(())
}

/// Runs that hold a version.
pub fn holding_runs(store: &Store) -> Vec<String> {
    let mut runs: Vec<String> = holds(store)
        .unwrap_or_default()
        .into_iter()
        .map(|h| h.run)
        .collect();
    runs.sort();
    runs.dedup();
    runs
}

/// A file name for a version's `.md`, from its name, unique in the record.
fn file_for(record: &Record, name: &str) -> String {
    let lower = name.trim().to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    let slug: String = words.join("-").chars().take(48).collect();
    let slug = slug.trim_end_matches('-');
    let base = match slug {
        "" => "version".to_string(),
        "own" | "skill" => format!("version-{slug}"),
        _ => slug.to_string(),
    };
    let taken = |f: &str| {
        record
            .versions
            .iter()
            .any(|v| v.file.eq_ignore_ascii_case(f))
    };
    let mut file = format!("{base}.md");
    for n in 2.. {
        if !taken(&file) {
            break;
        }
        file = format!("{base}-{n}.md");
    }
    file
}

/// Adds a version (the text of a SKILL.md) last in serving order. The version served next stays next.
pub fn add(data: &Path, skill: &str, text: &str, name: Option<&str>) -> Result<Record> {
    if !valid_name(skill) {
        return Err(error("invalid_skill", BAD_NAME));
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
    let name = name.map(str::trim).filter(|n| !n.is_empty());
    let name = name.map_or_else(|| format!("v{}", record.count + 1), String::from);
    let file = file_for(&record, &name);
    crate::paths::ensure_private_dir(&root(data, skill))?;
    crate::paths::write_bytes_atomic(&root(data, skill).join(&file), text.as_bytes(), 0o600)?;
    let next = record.next();
    let mut versions = record.versions.clone();
    versions.push(Entry { name, file });
    record.set(versions, next);
    save(data, skill, &record)?;
    Ok(record)
}

/// Removes added versions by id; the skill's own `.md` is never removed. The version served next
/// stays next when it stays; otherwise the index is clamped to the new count. A turn that already
/// has a removed version keeps it in its own folder.
pub fn remove(data: &Path, skill: &str, ids: &[String]) -> Result<Record> {
    let _guard = LOCK.lock().unwrap();
    let mut record =
        load(data, skill).ok_or_else(|| error("not_found", "This skill has no versions"))?;
    let next = record.next();
    let next_file = record.versions[next].file.clone();
    let (gone, kept): (Vec<_>, Vec<_>) = (0..record.count)
        .map(|i| {
            (
                i > 0 && ids.contains(&record.id(i)),
                record.versions[i].clone(),
            )
        })
        .partition(|(gone, _)| *gone);
    let kept: Vec<Entry> = kept.into_iter().map(|(_, v)| v).collect();
    let next = kept
        .iter()
        .position(|v| v.file == next_file)
        .unwrap_or(next.min(kept.len() - 1));
    record.set(kept, next);
    save(data, skill, &record)?;
    for (_, version) in gone {
        let _ = std::fs::remove_file(root(data, skill).join(version.file));
    }
    Ok(record)
}

/// `mods.skills.versions.get`: a skill's versions in serving order, the one served next, and its sets.
pub fn describe(data: &Path, skill: &str) -> Value {
    let record = load(data, skill).unwrap_or_else(Record::own);
    let rows: Vec<Value> = (0..record.count)
        .map(|i| {
            let label = if i == 0 {
                "Its own .md"
            } else {
                record.versions[i].name.as_str()
            };
            json!({"id": record.id(i), "label": label, "file": record.versions[i].file, "index": i})
        })
        .collect();
    let sets: Vec<Value> = sets(data, skill)
        .into_iter()
        .map(|(_, dir, files)| {
            let id = |f: &(String, Value)| f.0.trim_end_matches(".json").split_once('-').map_or("", |x| x.1).to_string();
            let uses: Vec<String> = files.iter().map(id).collect();
            json!({"name": dir.file_name().map(|n| n.to_string_lossy()), "path": dir, "uses": uses, "complete": complete(&files)})
        })
        .collect();
    let next = record.next();
    json!({"skill": skill, "count": record.count, "last_index": record.last_index, "index": next,
        "next": record.id(next), "versions": rows, "results": sets_dir(data, skill), "sets": sets})
}

/// `mods.skills.versions.get`, `.add` and `.remove`.
pub fn rpc(method: &str, p: &Value) -> Result<Value> {
    let data = crate::paths::data_dir();
    let skill = p["skill"]
        .as_str()
        .filter(|s| valid_name(s))
        .ok_or_else(|| error("invalid_skill", BAD_NAME))?;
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

    const SKILL: &str = "example-skill";
    const OWN: &str = "---\nname: example-skill\ndescription: An example.\n---\nOWN BODY\n";

    fn store() -> Store {
        Store::open(Path::new(":memory:")).unwrap()
    }

    fn ids(data: &Path) -> Vec<String> {
        let record = load(data, SKILL).unwrap();
        (0..record.count).map(|i| record.id(i)).collect()
    }

    /// One agent turn: given its version, uses it (or not), ends. Returns the body it was served,
    /// after checking its use file names that body by digest.
    fn turn(store: &Store, data: &Path, run: &str, uses: bool) -> String {
        let dir = data.join("agents").join(run).join(SKILL);
        let text = assign(store, data, SKILL, run, &format!("{run}-turn"), &dir, OWN).unwrap();
        if uses {
            let row = record_use(
                store,
                data,
                &dir,
                Some(body(&text)),
                &json!({"tool": "claude"}),
            )
            .unwrap();
            assert_eq!(row.unwrap()["served_digest"], digest(&text));
        }
        finish_turn(store, data, run, &|_| Some(json!({"outcome": "finished"}))).unwrap();
        body(&text).trim().to_string()
    }

    #[test]
    fn add_3_add_10_delete_5_delete_all_add_1_back() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        for i in 0..3 {
            add(data, SKILL, &format!("V{i}"), None).unwrap();
        }
        assert_eq!(load(data, SKILL).unwrap().count, 4);
        for i in 0..10 {
            add(data, SKILL, &format!("W{i}"), None).unwrap();
        }
        assert_eq!(load(data, SKILL).unwrap().count, 14);
        let five: Vec<String> = ids(data)[1..6].to_vec();
        assert_eq!(remove(data, SKILL, &five).unwrap().count, 9);
        let all: Vec<String> = ids(data)[1..].to_vec();
        let record = remove(data, SKILL, &all).unwrap();
        assert_eq!(record.count, 1, "the skill's own .md always stays");
        assert_eq!(
            version_text(data, SKILL, &record, record.next(), OWN),
            OWN,
            "with no versions the skill is its own .md"
        );
        let record = add(data, SKILL, "BACK", Some("Back again")).unwrap();
        assert_eq!(
            record.versions[1],
            Entry {
                name: "Back again".into(),
                file: "back-again.md".into()
            }
        );
        assert!(
            !root(data, SKILL).join("v2.md").exists(),
            "removed versions leave no file"
        );
        let saved: Value = read_json(&root(data, SKILL).join("versions.json")).unwrap();
        assert_eq!(
            saved,
            json!({"last_index":1,"count":2,"versions":[{"name":"own .md","file":"SKILL.md"},{"name":"Back again","file":"back-again.md"}]}),
            "versions.json holds the rotation and nothing else"
        );
    }

    #[test]
    fn each_use_moves_to_the_next_version_and_wraps() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let data = t.path();
        add(data, SKILL, "---\nname: x\n---\nSECOND", None).unwrap();
        add(data, SKILL, "THIRD", None).unwrap();
        let got: Vec<String> = (0..7)
            .map(|i| turn(&store, data, &format!("r{i}"), true))
            .collect();
        assert_eq!(
            got,
            ["OWN BODY", "SECOND", "THIRD", "OWN BODY", "SECOND", "THIRD", "OWN BODY"]
        );
        let sets = data.join("evals/skills").join(SKILL);
        for set in ["set-01", "set-02"] {
            let names: Vec<String> = use_files(&sets.join(set))
                .into_iter()
                .map(|f| f.0)
                .collect();
            assert_eq!(
                names,
                ["1-own.json", "2-v2.json", "3-v3.json"],
                "{set}: one file per use, nothing else"
            );
            let use2: Value = read_json(&sets.join(set).join("2-v2.json")).unwrap();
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
        let described = describe(data, SKILL);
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
            holding_runs(&store).is_empty(),
            "every turn let go of its version"
        );
    }

    #[test]
    fn a_turn_that_never_uses_its_version_gives_it_back() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let data = t.path();
        add(data, SKILL, "SECOND", None).unwrap();
        add(data, SKILL, "THIRD", None).unwrap();
        let mut got = vec![];
        for (i, uses) in [true, false, false, true, false, true, true]
            .into_iter()
            .enumerate()
        {
            let body = turn(&store, data, &format!("r{i}"), uses);
            if uses {
                got.push(body);
            }
        }
        assert_eq!(
            got,
            ["OWN BODY", "SECOND", "THIRD", "OWN BODY"],
            "unused turns leave no gap"
        );
    }

    #[test]
    fn the_index_is_clamped_when_the_count_shrinks() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let data = t.path();
        for i in 0..4 {
            add(data, SKILL, &format!("V{i}"), None).unwrap();
        }
        for i in 0..4 {
            turn(&store, data, &format!("r{i}"), true);
        }
        assert_eq!(load(data, SKILL).unwrap().next(), 4);
        let record = remove(data, SKILL, &["v4".into(), "v5".into()]).unwrap();
        assert_eq!(
            (record.count, record.next()),
            (3, 2),
            "v5 was next and is gone: the last version is next"
        );
        let record = remove(data, SKILL, &["v2".into()]).unwrap();
        assert_eq!(
            (record.count, record.next()),
            (2, 1),
            "v3 stays the one served next"
        );
        turn(&store, data, "r9", true);
        assert_eq!(load(data, SKILL).unwrap().next(), 0, "wraps after the last");
    }

    #[test]
    fn a_second_use_in_one_turn_is_the_same_version_counted_once() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let data = t.path();
        add(data, SKILL, "SECOND", None).unwrap();
        let dir = data.join("agents/r1").join(SKILL);
        let text = assign(&store, data, SKILL, "r1", "t1", &dir, OWN).unwrap();
        assert!(
            record_use(&store, data, &dir, Some(body(&text)), &json!({}))
                .unwrap()
                .is_some()
        );
        assert!(
            record_use(&store, data, &dir, Some(body(&text)), &json!({}))
                .unwrap()
                .is_none()
        );
        let elsewhere =
            record_use(&store, data, &data.join("elsewhere"), None, &json!({})).unwrap();
        assert!(
            elsewhere.is_none(),
            "a folder Overseer did not serve records nothing"
        );
        finish_turn(&store, data, "r1", &|_| None).unwrap();
        assert_eq!(turn(&store, data, "r2", true), "SECOND");
    }

    #[test]
    fn more_agents_at_once_than_versions_fill_one_set_per_round() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let data = t.path();
        add(data, SKILL, "SECOND", None).unwrap();
        add(data, SKILL, "THIRD", None).unwrap();
        // Five turns start before any uses its version: three versions, so two repeat.
        let dirs: Vec<PathBuf> = (0..5)
            .map(|i| data.join(format!("agents/r{i}")).join(SKILL))
            .collect();
        let texts: Vec<String> = (0..5)
            .map(|i| assign(&store, data, SKILL, &format!("r{i}"), "t", &dirs[i], OWN).unwrap())
            .collect();
        for i in [4, 2, 0, 3, 1] {
            record_use(&store, data, &dirs[i], Some(body(&texts[i])), &json!({})).unwrap();
            finish_turn(&store, data, &format!("r{i}"), &|_| None).unwrap();
        }
        turn(&store, data, "r5", true);
        let sets: Vec<Vec<String>> = sets(data, SKILL)
            .iter()
            .map(|s| {
                let mut ids: Vec<String> =
                    s.2.iter()
                        .map(|f| f.0.split_once('-').unwrap().1.to_string())
                        .collect();
                ids.sort();
                ids
            })
            .collect();
        let all = ["own.json", "v2.json", "v3.json"];
        assert_eq!(sets, [all, all], "each set holds one use of each version");
    }

    #[test]
    fn a_use_gets_its_turns_result_when_the_turn_ends() {
        let (t, store) = (tempfile::tempdir().unwrap(), store());
        let data = t.path();
        add(data, SKILL, "SECOND", None).unwrap();
        let dir = data.join("agents/run-result").join(SKILL);
        assign(&store, data, SKILL, "run-result", "turn-1", &dir, OWN).unwrap();
        record_use(&store, data, &dir, None, &json!({"tool": "claude"})).unwrap();
        let file = || -> Value {
            read_json(
                &data
                    .join("evals/skills")
                    .join(SKILL)
                    .join("set-01/1-own.json"),
            )
            .unwrap()
        };
        assert_eq!(
            file()["result"],
            "not reported",
            "written at the moment of use"
        );
        assert_eq!(holding_runs(&store), ["run-result"]);
        let result = json!({"outcome": "finished", "duration_ms": 1200});
        finish_turn(&store, data, "run-result", &|turn| {
            (turn == "turn-1").then(|| result.clone())
        })
        .unwrap();
        assert_eq!(file()["result"], result);
        assert!(holding_runs(&store).is_empty());
    }
}
