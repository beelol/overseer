//! Skill versions. Each version is one `.md` (a SKILL.md). Agents always get the skill under its
//! one name; only this controller knows there are versions. On each use a tool reports, the use is
//! recorded against the version served, and the next one is served: `index = (index + 1) % count`.
//! Data: `<data>/skill-versions/<skill>/versions.json` plus one `.md` per version; uses go under
//! `<data>/evals/skills/<skill>/set-NN/`, one set per `count` uses.
use super::error;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// At most this many added versions per skill, and bytes per version.
const MAX_VERSIONS: usize = 64;
const MAX_BYTES: usize = 256 * 1024;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Version {
    pub id: String,
    pub label: String,
    pub file: String,
    pub added_ms: i64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Record {
    pub skill: String,
    /// The versions added to the skill's own `.md`, in serving order.
    pub versions: Vec<Version>,
    /// The version served next: 0 is the skill's own `.md`, `n` is `versions[n - 1]`.
    pub index: usize,
    /// The set being filled and how many uses it holds.
    pub set: u32,
    pub in_set: usize,
    /// The count when the set began; a change of count starts a new set.
    pub set_count: usize,
    pub next_id: u32,
}
impl Record {
    pub fn count(&self) -> usize {
        1 + self.versions.len()
    }
    fn clamp(&mut self) {
        if self.index >= self.count() {
            self.index = self.count() - 1;
        }
    }
    fn version_id(&self, index: usize) -> String {
        if index == 0 {
            "own".into()
        } else {
            self.versions[index - 1].id.clone()
        }
    }
}

/// The one lock for every skill's record and served files.
static LOCK: Mutex<()> = Mutex::new(());
/// Served SKILL.md files by skill, with the skill's own text: rewritten when the version changes.
static SERVED: Mutex<BTreeMap<String, BTreeMap<PathBuf, String>>> = Mutex::new(BTreeMap::new());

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
    serde_json::from_slice(&raw).ok()
}

fn save(data: &Path, record: &Record) -> Result<()> {
    let dir = root(data, &record.skill);
    crate::paths::ensure_private_dir(&dir)?;
    let tmp = dir.join("versions.json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(record)?)?;
    std::fs::rename(tmp, dir.join("versions.json"))?;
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

fn version_text(data: &Path, record: &Record, index: usize, own: &str) -> String {
    if index == 0 {
        return own.to_string();
    }
    let file = root(data, &record.skill).join(&record.versions[index - 1].file);
    let text = std::fs::read_to_string(file).unwrap_or_default();
    served_text(own, &text)
}

/// The text to serve now for `skill`, whose own `.md` is `own`.
pub fn current(data: &Path, skill: &str, own: &str) -> String {
    match load(data, skill) {
        Some(record) => version_text(data, &record, record.index, own),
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

fn close_set(data: &Path, record: &mut Record) -> Result<()> {
    if record.in_set > 0 {
        let dir = set_dir(data, record);
        let uses: Vec<Value> = std::fs::read_dir(&dir)
            .map(|rows| {
                let mut rows: Vec<_> = rows
                    .flatten()
                    .map(|e| e.path())
                    .filter(|p| p.file_name().is_some_and(|n| n != "summary.json"))
                    .collect();
                rows.sort();
                rows.into_iter()
                    .filter_map(|p| serde_json::from_slice(&std::fs::read(p).ok()?).ok())
                    .collect()
            })
            .unwrap_or_default();
        let complete = record.in_set == record.set_count;
        std::fs::write(
            dir.join("summary.json"),
            serde_json::to_vec_pretty(&json!({
                "skill":record.skill,"set":record.set,"count":record.set_count,"uses":uses.len(),"complete":complete,
                "versions":uses.iter().map(|u| u["version"].clone()).collect::<Vec<_>>(),
            }))?,
        )?;
    }
    // An empty set is reused: it only takes the new count.
    if record.in_set > 0 {
        record.set += 1;
    }
    record.in_set = 0;
    record.set_count = record.count();
    Ok(())
}

fn set_dir(data: &Path, record: &Record) -> PathBuf {
    data.join("evals/skills")
        .join(&record.skill)
        .join(format!("set-{:02}", record.set))
}

fn new_record(skill: &str) -> Record {
    Record {
        skill: skill.into(),
        set: 1,
        set_count: 1,
        next_id: 2,
        ..Default::default()
    }
}

/// Adds a version (the text of a SKILL.md). The skill's own `.md` stays version one.
pub fn add(data: &Path, skill: &str, text: &str, label: Option<&str>) -> Result<Record> {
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
    let mut record = load(data, skill).unwrap_or_else(|| new_record(skill));
    if record.versions.len() >= MAX_VERSIONS {
        return Err(error(
            "invalid_skill",
            "A skill has at most 64 added versions",
        ));
    }
    let id = format!("v{}", record.next_id);
    record.next_id += 1;
    let file = format!("{id}.md");
    crate::paths::ensure_private_dir(&root(data, skill))?;
    std::fs::write(root(data, skill).join(&file), text)?;
    record.versions.push(Version {
        label: label
            .filter(|l| !l.trim().is_empty())
            .unwrap_or(&id)
            .to_string(),
        id,
        file,
        added_ms: now_ms(),
    });
    close_set(data, &mut record)?;
    save(data, &record)?;
    refresh(data, skill);
    Ok(record)
}

/// Removes added versions by id; the skill's own `.md` is never removed. The index stays inside
/// the new count.
pub fn remove(data: &Path, skill: &str, ids: &[String]) -> Result<Record> {
    let _guard = LOCK.lock().unwrap();
    let mut record =
        load(data, skill).ok_or_else(|| error("not_found", "This skill has no versions"))?;
    let before = record.versions.len();
    let current = record
        .index
        .checked_sub(1)
        .map(|i| record.versions[i].id.clone());
    for version in record.versions.iter().filter(|v| ids.contains(&v.id)) {
        let _ = std::fs::remove_file(root(data, skill).join(&version.file));
    }
    record.versions.retain(|v| !ids.contains(&v.id));
    if record.versions.len() != before {
        // The version being served keeps being served when it stays; otherwise the index is clamped.
        match current.and_then(|id| record.versions.iter().position(|v| v.id == id)) {
            Some(at) => record.index = at + 1,
            None => record.clamp(),
        }
        close_set(data, &mut record)?;
    }
    save(data, &record)?;
    refresh(data, skill);
    Ok(record)
}

/// Records one use the tool reported, against the version it was served (found by its text), and
/// moves to the next version. `served` is the text the tool echoed, when it echoes one.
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
    if record.set_count != record.count() {
        close_set(data, &mut record)?;
    }
    let expected = record.index;
    let version = match served {
        Some(text) => (0..record.count())
            .find(|i| digest(&version_text(data, &record, *i, own)) == digest(text)),
        None => Some(expected),
    };
    let label = |i: usize| {
        if i == 0 {
            "own".to_string()
        } else {
            record.versions[i - 1].label.clone()
        }
    };
    record.in_set += 1;
    let dir = set_dir(data, &record);
    std::fs::create_dir_all(&dir)?;
    let id = version
        .map(|i| record.version_id(i))
        .unwrap_or_else(|| "unknown".into());
    let row = json!({
        "skill":skill,"set":record.set,"use":record.in_set,"version":id,"label":version.map(label),
        "expected_version":record.version_id(expected),"served_digest":served.map(digest),
        "agent":agent,"recorded_ms":now_ms(),
    });
    std::fs::write(
        dir.join(format!("{}-{id}.json", record.in_set)),
        serde_json::to_vec_pretty(&row)?,
    )?;
    record.index = (record.index + 1) % record.count();
    if record.in_set >= record.set_count {
        close_set(data, &mut record)?;
    }
    save(data, &record)?;
    refresh(data, skill);
    Ok(Some(row))
}

/// `skills.versions.get`: a skill's versions in serving order and the one served next.
pub fn describe(data: &Path, skill: &str) -> Value {
    let record = load(data, skill).unwrap_or_else(|| new_record(skill));
    let mut rows = vec![json!({"id":"own","label":"Its own .md","index":0})];
    rows.extend(
        record
            .versions
            .iter()
            .enumerate()
            .map(|(i, v)| json!({"id":v.id,"label":v.label,"index":i + 1})),
    );
    let results = data.join("evals/skills").join(skill);
    let mut sets: Vec<Value> = std::fs::read_dir(&results).into_iter().flatten().flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("set-"))
        .map(|e| {
            let mut uses: Vec<String> = std::fs::read_dir(e.path()).into_iter().flatten().flatten()
                .map(|f| f.file_name().to_string_lossy().to_string()).filter(|n| n != "summary.json").collect();
            uses.sort_by_key(|n| n.split('-').next().and_then(|i| i.parse::<u32>().ok()).unwrap_or(0));
            let summary: Value = std::fs::read(e.path().join("summary.json")).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or(Value::Null);
            json!({"name":e.file_name().to_string_lossy(),"path":e.path(),"uses":uses.iter().map(|u| u.trim_end_matches(".json").splitn(2, '-').nth(1).unwrap_or_default().to_string()).collect::<Vec<_>>(),
                "complete":summary["complete"] == true})
        }).collect();
    sets.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    json!({"skill":skill,"count":record.count(),"index":record.index,"next":record.version_id(record.index),
        "versions":rows,"set":record.set,"in_set":record.in_set,"results":results,"sets":sets})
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

    #[test]
    fn add_3_add_10_delete_5_delete_all_add_1_back() {
        let t = tempfile::tempdir().unwrap();
        let data = t.path();
        for i in 0..3 {
            add(data, "example-skill", &format!("V{i}"), None).unwrap();
        }
        assert_eq!(load(data, "example-skill").unwrap().count(), 4);
        for i in 0..10 {
            add(data, "example-skill", &format!("W{i}"), None).unwrap();
        }
        let record = load(data, "example-skill").unwrap();
        assert_eq!(record.count(), 14);
        let five: Vec<String> = record
            .versions
            .iter()
            .take(5)
            .map(|v| v.id.clone())
            .collect();
        assert_eq!(remove(data, "example-skill", &five).unwrap().count(), 9);
        let all: Vec<String> = load(data, "example-skill")
            .unwrap()
            .versions
            .iter()
            .map(|v| v.id.clone())
            .collect();
        let record = remove(data, "example-skill", &all).unwrap();
        assert_eq!(record.count(), 1, "the skill's own .md always stays");
        assert_eq!(
            current(data, "example-skill", OWN),
            OWN,
            "with no versions the skill is its own .md"
        );
        let record = add(data, "example-skill", "BACK", None).unwrap();
        assert_eq!(record.count(), 2);
        assert_eq!(record.versions[0].id, "v15", "ids are never reused");
        assert!(
            !root(data, "example-skill").join("v2.md").exists(),
            "removed versions leave no file"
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
            served.push(
                body(&current(data, "example-skill", OWN))
                    .trim()
                    .to_string(),
            );
            let text = current(data, "example-skill", OWN);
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
        for (set, files) in [
            ("set-01", ["1-own.json", "2-v2.json", "3-v3.json"]),
            ("set-02", ["1-own.json", "2-v2.json", "3-v3.json"]),
        ] {
            for file in files {
                assert!(sets.join(set).join(file).is_file(), "{set}/{file}");
            }
            let summary: Value = serde_json::from_slice(
                &std::fs::read(sets.join(set).join("summary.json")).unwrap(),
            )
            .unwrap();
            assert_eq!(summary["complete"], true);
            assert_eq!(summary["versions"], json!(["own", "v2", "v3"]));
        }
        assert!(
            sets.join("set-03/1-own.json").is_file(),
            "the seventh use starts the next set"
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
        assert_eq!(load(data, "example-skill").unwrap().index, 4);
        let record = remove(data, "example-skill", &["v4".into(), "v5".into()]).unwrap();
        assert_eq!(record.count(), 3);
        assert_eq!(
            record.index, 2,
            "v5 was being served and is gone: the last version is next"
        );
        let record = remove(data, "example-skill", &["v2".into()]).unwrap();
        assert_eq!(
            (record.count(), record.index),
            (2, 1),
            "v3 stays the one served"
        );
        record_use(data, "example-skill", OWN, None, &agent()).unwrap();
        assert_eq!(
            load(data, "example-skill").unwrap().index,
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
            (row["version"].as_str(), row["expected_version"].as_str()),
            (Some("own"), Some("own"))
        );
        let row = record_use(data, "example-skill", OWN, Some("OWN BODY\n"), &agent())
            .unwrap()
            .unwrap();
        assert_eq!(
            (row["version"].as_str(), row["expected_version"].as_str()),
            (Some("own"), Some("v2"))
        );
        assert!(
            record_use(data, "other-skill", OWN, None, &agent())
                .unwrap()
                .is_none(),
            "a skill without versions records nothing"
        );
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
