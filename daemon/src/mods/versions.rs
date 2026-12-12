//! Skill versions. Each version is one `.md` (a SKILL.md). Agents always get the skill under its
//! one name; only this controller knows there are versions. On each use a tool reports, the use is
//! recorded against the version served, and the next one is served: `(last_index + 1) % count`.
//! `<data>/skill-versions/<skill>/versions.json` is the one record of the rotation: `last_index`,
//! `count` and `versions` (position = index; index 0 is the skill's own SKILL.md). Each use is a file
//! under `<data>/evals/skills/<skill>/set-NN/`; a set holds `count` uses and is complete when it has
//! that many files.
use super::error;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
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
}

/// The one lock for every skill's record and served files.
static LOCK: Mutex<()> = Mutex::new(());
/// Served SKILL.md files by skill, with the skill's own text: rewritten when the version changes.
static SERVED: Mutex<BTreeMap<String, BTreeMap<PathBuf, String>>> = Mutex::new(BTreeMap::new());
/// Use files waiting for their turn's result, by (run, turn). Lost on restart: those stay "not reported".
static PENDING: Mutex<BTreeMap<(String, String), Vec<PathBuf>>> = Mutex::new(BTreeMap::new());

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
    let tmp = dir.join("versions.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(record)?)?;
    std::fs::rename(tmp, dir.join("versions.json"))?;
    Ok(())
}

fn write_json(path: &Path, value: &Value) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The body Claude Code echoes for a skill: its text after the front matter.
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
    let file = root(data, skill).join(&record.versions[index].file);
    let text = std::fs::read_to_string(file).unwrap_or_default();
    served_text(own, &text)
}

/// The text to serve now for `skill`, whose own `.md` is `own`.
pub fn current(data: &Path, skill: &str, own: &str) -> String {
    match load(data, skill) {
        Some(record) => version_text(data, skill, &record, record.next(), own),
        None => own.to_string(),
    }
}

/// Writes the current version to a served SKILL.md and keeps it current from then on.
pub fn serve(data: &Path, skill: &str, path: &Path, own: &str) -> Result<()> {
    let _guard = LOCK.lock().unwrap();
    write_served(path, &current(data, skill, own))?;
    SERVED
        .lock()
        .unwrap()
        .entry(skill.to_string())
        .or_default()
        .insert(path.to_path_buf(), own.to_string());
    Ok(())
}

fn write_served(path: &Path, text: &str) -> Result<()> {
    if std::fs::read_to_string(path).ok().as_deref() == Some(text) {
        return Ok(());
    }
    let tmp = path.with_extension("md.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(tmp, path)?;
    Ok(())
}

/// Rewrites every served copy of `skill` to the current version; copies that are gone are dropped.
fn refresh(data: &Path, skill: &str) {
    let mut served = SERVED.lock().unwrap();
    let Some(paths) = served.get_mut(skill) else {
        return;
    };
    paths.retain(|path, _| path.exists());
    for (path, own) in paths.iter() {
        let _ = write_served(path, &current(data, skill, own));
    }
}

/// The skill a served folder belongs to, by the folder Claude Code reports.
pub fn served_skill(dir: &Path) -> Option<(String, String)> {
    let real = std::fs::canonicalize(dir).ok();
    let same = |parent: &Path| {
        parent == dir || real.is_some() && std::fs::canonicalize(parent).ok() == real
    };
    let served = SERVED.lock().unwrap();
    served.iter().find_map(|(skill, paths)| {
        paths
            .iter()
            .find(|(path, _)| path.parent().is_some_and(same))
            .map(|(_, own)| (skill.clone(), own.clone()))
    })
}

fn sets_dir(data: &Path, skill: &str) -> PathBuf {
    data.join("evals/skills").join(skill)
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

/// The set the next use goes in and how many uses it holds: the last set while it is unfinished
/// and was made under this count, otherwise a new one.
fn open_set(data: &Path, skill: &str, count: usize) -> (u32, PathBuf, usize) {
    let last = set_dirs(data, skill).pop();
    if let Some((n, dir)) = &last {
        let files = use_files(dir);
        let same = files
            .iter()
            .all(|f| f.2["count"].as_u64() == Some(count as u64));
        if same && files.len() < count {
            return (*n, dir.clone(), files.len());
        }
    }
    let n = last.map_or(1, |(n, _)| n + 1);
    (n, sets_dir(data, skill).join(format!("set-{n:02}")), 0)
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
    std::fs::write(root(data, skill).join(&file), text)?;
    record.versions.push(Entry { name, file });
    record.serve_next(next);
    save(data, skill, &record)?;
    refresh(data, skill);
    Ok(record)
}

/// Removes added versions by id; the skill's own `.md` is never removed. The version served next
/// stays next when it stays; otherwise the index is clamped to the new count.
pub fn remove(data: &Path, skill: &str, ids: &[String]) -> Result<Record> {
    let _guard = LOCK.lock().unwrap();
    let mut record =
        load(data, skill).ok_or_else(|| error("not_found", "This skill has no versions"))?;
    let next = record.next();
    let next_file = record.versions[next].file.clone();
    let gone = |record: &Record, i: usize| i > 0 && ids.contains(&record.id(i));
    for i in (1..record.count).filter(|i| gone(&record, *i)) {
        let _ = std::fs::remove_file(root(data, skill).join(&record.versions[i].file));
    }
    let kept: Vec<Entry> = (0..record.count)
        .filter(|i| !gone(&record, *i))
        .map(|i| record.versions[i].clone())
        .collect();
    let next = kept
        .iter()
        .position(|v| v.file == next_file)
        .unwrap_or(next.min(kept.len() - 1));
    record.versions = kept;
    record.serve_next(next);
    save(data, skill, &record)?;
    refresh(data, skill);
    Ok(record)
}

/// Records one use the tool reported, against the version it was served (found by its text), and
/// moves to the next version. `served` is the text the tool echoed, when it echoes one. The use's
/// result is "not reported" until its turn ends (`settle`).
pub fn record_use(
    data: &Path,
    skill: &str,
    own: &str,
    served: Option<&str>,
    agent: &Value,
) -> Result<Option<Value>> {
    let _guard = LOCK.lock().unwrap();
    let Some(mut record) = load(data, skill) else {
        return Ok(None);
    };
    let expected = record.next();
    let index = match served {
        Some(text) => (0..record.count)
            .find(|i| digest(&version_text(data, skill, &record, *i, own)) == digest(text)),
        None => Some(expected),
    };
    let (set, dir, held) = open_set(data, skill, record.count);
    std::fs::create_dir_all(&dir)?;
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
    if index != Some(expected) {
        row.insert("expected_index".into(), json!(expected));
    }
    if let Some(text) = served {
        row.insert("served_digest".into(), json!(digest(text)));
    }
    row.insert("agent".into(), agent.clone());
    row.insert("used_ms".into(), json!(now_ms()));
    row.insert("result".into(), json!("not reported"));
    let row = Value::Object(row);
    let path = dir.join(format!("{}-{id}.json", held + 1));
    write_json(&path, &row)?;
    record.last_index = expected;
    save(data, skill, &record)?;
    refresh(data, skill);
    if let (Some(run), Some(turn)) = (agent["run_id"].as_str(), agent["turn_id"].as_str()) {
        PENDING
            .lock()
            .unwrap()
            .entry((run.into(), turn.into()))
            .or_default()
            .push(path);
    }
    Ok(Some(row))
}

/// The turns of `run` with uses still waiting for their result.
pub fn pending_turns(run: &str) -> Vec<String> {
    PENDING
        .lock()
        .unwrap()
        .keys()
        .filter(|(r, _)| r == run)
        .map(|(_, t)| t.clone())
        .collect()
}

/// Completes the uses made in a turn with that turn's result, as the tool reported it.
pub fn settle(run: &str, turn: &str, result: &Value) -> Result<()> {
    let Some(paths) = PENDING
        .lock()
        .unwrap()
        .remove(&(run.to_string(), turn.to_string()))
    else {
        return Ok(());
    };
    let _guard = LOCK.lock().unwrap();
    for path in paths {
        let Some(mut row) = std::fs::read(&path)
            .ok()
            .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        else {
            continue;
        };
        row["result"] = result.clone();
        write_json(&path, &row)?;
    }
    Ok(())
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

    fn agent() -> Value {
        json!({"run_id":"r","turn_id":"t","tool":"claude"})
    }

    fn ids(data: &Path) -> Vec<String> {
        let record = load(data, "example-skill").unwrap();
        (0..record.count).map(|i| record.id(i)).collect()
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
        let mut served = vec![];
        for _ in 0..7 {
            let text = current(data, "example-skill", OWN);
            served.push(body(&text).trim().to_string());
            record_use(data, "example-skill", OWN, Some(body(&text)), &agent()).unwrap();
        }
        assert_eq!(
            served,
            ["OWN BODY", "SECOND", "THIRD", "OWN BODY", "SECOND", "THIRD", "OWN BODY"]
        );
        assert!(
            current(data, "example-skill", OWN).starts_with("---\nname: example-skill\n"),
            "one name, whatever the version says"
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
    }

    #[test]
    fn the_index_is_clamped_when_the_count_shrinks() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        for i in 0..4 {
            add(data, "example-skill", &format!("V{i}"), None).unwrap();
        }
        for _ in 0..4 {
            record_use(data, "example-skill", OWN, None, &agent()).unwrap();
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
        record_use(data, "example-skill", OWN, None, &agent()).unwrap();
        assert_eq!(
            load(data, "example-skill").unwrap().next(),
            0,
            "wraps after the last"
        );
    }

    #[test]
    fn a_use_records_the_version_actually_served() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "example-skill", "SECOND", None).unwrap();
        // The tool still had the previous text (Claude Code reloads a changed file after about 4 s).
        let row = record_use(data, "example-skill", OWN, Some("OWN BODY\n"), &agent())
            .unwrap()
            .unwrap();
        assert_eq!(
            (row["index"].as_u64(), row.get("expected_index")),
            (Some(0), None)
        );
        let row = record_use(data, "example-skill", OWN, Some("OWN BODY\n"), &agent())
            .unwrap()
            .unwrap();
        assert_eq!(
            (row["index"].as_u64(), row["expected_index"].as_u64()),
            (Some(0), Some(1))
        );
        assert!(
            record_use(data, "other-skill", OWN, None, &agent())
                .unwrap()
                .is_none(),
            "a skill without versions records nothing"
        );
    }

    #[test]
    fn a_use_gets_its_turns_result_when_the_turn_ends() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        add(data, "result-skill", "SECOND", None).unwrap();
        let who = json!({"run_id":"run-result","turn_id":"turn-1","tool":"claude"});
        record_use(data, "result-skill", OWN, None, &who).unwrap();
        record_use(
            data,
            "result-skill",
            OWN,
            None,
            &json!({"run_id":"run-result","turn_id":"turn-2"}),
        )
        .unwrap();
        let file = |n: &str| -> Value {
            serde_json::from_slice(
                &std::fs::read(data.join("evals/skills/result-skill/set-01").join(n)).unwrap(),
            )
            .unwrap()
        };
        assert_eq!(
            file("1-own.json")["result"],
            "not reported",
            "written at the moment of use"
        );
        assert_eq!(pending_turns("run-result").len(), 2);
        let result = json!({"outcome":"finished","duration_ms":1200});
        settle("run-result", "turn-1", &result).unwrap();
        assert_eq!(file("1-own.json")["result"], result);
        assert_eq!(
            file("2-v2.json")["result"],
            "not reported",
            "a turn that never ends says so"
        );
        assert_eq!(pending_turns("run-result"), ["turn-2"]);
    }

    #[test]
    fn served_copies_follow_the_current_version() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        let file = t.path().join("served/served-skill/SKILL.md");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        serve(data, "served-skill", &file, OWN).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), OWN);
        add(data, "served-skill", "SECOND", None).unwrap();
        record_use(data, "served-skill", OWN, None, &agent()).unwrap();
        assert_eq!(body(&std::fs::read_to_string(&file).unwrap()), "SECOND");
        assert_eq!(
            served_skill(file.parent().unwrap()).unwrap().0,
            "served-skill"
        );
    }
}
