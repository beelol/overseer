//! Compare skills (A/B): one frozen task, run once per skill variant, one run at a time.
//!
//! The order rotates each set (A B C, then B C A, then C A B) so no variant always goes first.
//! Each set is written to `<data>/evals/skills/<group>/<set>/`: one file per run and a
//! `summary.json`. Runs launch through Compare Mods' frozen plan (`experiment::exact_plan`),
//! so each run gets exactly its variant's pinned skill bundle and nothing else.

use super::{
    bindings::ModContext,
    error,
    experiment::{self, FrozenRoute, Metrics},
    library,
};
use crate::{
    adapters,
    daemon::{now, Daemon, ACTIVE},
    git, paths,
    store::Store,
};
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const MAX_VARIANTS: usize = 8;
pub const MAX_SETS: usize = 20;
const KIND: &str = "skills";
const TEXT_LIMIT: usize = 16 * 1024;
const TRANSCRIPT_LIMIT: usize = 400;

// One controller at a time: create, advance and cancel read, change and launch together.
static CONTROL: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Variant {
    /// "A", "B", ... in the order the owner arranged them.
    pub key: String,
    pub name: String,
    /// None: the run without any skill bundle.
    pub mod_id: Option<String>,
    pub fingerprint: Option<String>,
    pub skills: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct SkillRun {
    pub set: usize,
    pub position: usize,
    pub variant: String,
    /// pending, launching, running, completed, failed, stopped, not_started or cancelled.
    pub state: String,
    pub run_id: Option<String>,
    pub workspace_id: Option<String>,
    pub launch_token: Option<String>,
    pub reason: Option<String>,
    pub metrics: Metrics,
    pub file: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub id: String,
    pub name: String,
    /// The group's folder name under `evals/skills`.
    pub folder: String,
    pub created_ms: i64,
    /// planned, running, completed, incomplete or cancelled.
    pub state: String,
    pub route: FrozenRoute,
    pub variants: Vec<Variant>,
    pub sets: usize,
    pub runs: Vec<SkillRun>,
    pub config_fingerprint: String,
}

/// The variant order of one set (0-based): each set starts one variant later.
pub fn order(variants: usize, set: usize) -> Vec<usize> {
    (0..variants).map(|i| (set + i) % variants).collect()
}

/// A folder name from the owner's group name: lower case letters, digits and dashes.
pub fn folder_name(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out: String = out.trim_end_matches('-').chars().take(60).collect();
    out.trim_end_matches('-').to_string()
}

pub fn set_name(set: usize) -> String {
    format!("set-{set:02}")
}

fn run_key(run: &SkillRun) -> String {
    format!("{}:{}", run.set, run.position)
}

fn plan(variants: &[Variant], sets: usize) -> Vec<SkillRun> {
    let mut runs = Vec::new();
    for set in 0..sets {
        for (position, index) in order(variants.len(), set).into_iter().enumerate() {
            runs.push(SkillRun {
                set: set + 1,
                position: position + 1,
                variant: variants[index].key.clone(),
                state: "pending".into(),
                run_id: None,
                workspace_id: None,
                launch_token: None,
                reason: None,
                metrics: Metrics::default(),
                file: None,
            });
        }
    }
    runs
}

pub fn build(
    id: &str,
    name: &str,
    created_ms: i64,
    route: FrozenRoute,
    variants: Vec<Variant>,
    sets: usize,
) -> Result<Group> {
    let folder = folder_name(name);
    if folder.is_empty() {
        return Err(error(
            "invalid_skill_group",
            "Give the group a name with letters or numbers.",
        ));
    }
    if variants.len() < 2 || variants.len() > MAX_VARIANTS {
        return Err(error(
            "invalid_skill_group",
            format!("Add between 2 and {MAX_VARIANTS} skills to compare."),
        ));
    }
    if sets == 0 || sets > MAX_SETS {
        return Err(error(
            "invalid_skill_group",
            format!("Choose between 1 and {MAX_SETS} sets."),
        ));
    }
    let mut seen = std::collections::BTreeSet::new();
    if !variants.iter().all(|v| seen.insert(v.fingerprint.clone())) {
        return Err(error(
            "invalid_skill_group",
            "Each skill can be in the group once.",
        ));
    }
    let config = json!({"route":route,"variants":variants,"sets":sets});
    Ok(Group {
        id: id.into(),
        name: name.trim().into(),
        folder,
        created_ms,
        state: "planned".into(),
        config_fingerprint: format!("{:x}", Sha256::digest(serde_json::to_vec(&config)?)),
        runs: plan(&variants, sets),
        route,
        variants,
        sets,
    })
}

impl Group {
    fn variant(&self, key: &str) -> Option<&Variant> {
        self.variants.iter().find(|v| v.key == key)
    }

    fn fingerprints(&self, run: &SkillRun) -> Vec<String> {
        self.variant(&run.variant)
            .and_then(|v| v.fingerprint.clone())
            .into_iter()
            .collect()
    }

    pub fn cancel(&mut self) {
        for run in &mut self.runs {
            if matches!(run.state.as_str(), "pending" | "launching" | "running") {
                run.state = "cancelled".into();
            }
        }
        self.state = "cancelled".into();
    }

    /// Per variant: how its runs went. Plain measurements; no winner is picked.
    pub fn report(&self) -> Value {
        let mean = |values: Vec<i64>| {
            (!values.is_empty()).then(|| values.iter().sum::<i64>() / values.len() as i64)
        };
        let rows: Vec<Value> = self.variants.iter().map(|v| {
            let runs: Vec<&SkillRun> = self.runs.iter().filter(|r| r.variant == v.key).collect();
            let done: Vec<&&SkillRun> = runs.iter().filter(|r| r.state == "completed").collect();
            let field = |f: fn(&Metrics) -> Option<i64>| mean(done.iter().filter_map(|r| f(&r.metrics)).collect());
            json!({"variant":v.key,"name":v.name,"runs":runs.len(),
                "settled":runs.iter().filter(|r| matches!(r.state.as_str(), "completed" | "failed" | "stopped")).count(),
                "completed":done.len(),
                "first":runs.iter().filter(|r| r.position == 1).count(),
                "mean_duration_ms":field(|m| m.duration_ms),
                "mean_input_tokens":field(|m| m.input_tokens),
                "mean_output_tokens":field(|m| m.output_tokens),
                "mean_tool_calls":field(|m| m.tool_calls)})
        }).collect();
        json!({"variants":rows,
            "notice":"Measurements from these agents only. A few agents show what happened, not which skill is better in general."})
    }
}

pub fn root() -> PathBuf {
    paths::data_dir().join("evals").join("skills")
}

fn group_dir(group: &Group) -> PathBuf {
    root().join(&group.folder)
}

pub fn save(store: &Store, group: &Group) -> Result<()> {
    store.conn.execute(
        "INSERT INTO skill_groups(id,content) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET content=excluded.content",
        rusqlite::params![group.id, serde_json::to_string(group)?],
    )?;
    Ok(())
}

pub fn load(store: &Store, id: &str) -> Result<Group> {
    let content: Option<String> = store
        .conn
        .query_row(
            "SELECT content FROM skill_groups WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    content
        .map(|text| serde_json::from_str(&text))
        .transpose()?
        .ok_or_else(|| error("invalid_skill_group", "That skill group no longer exists."))
}

pub fn all(store: &Store) -> Result<Vec<Group>> {
    let mut stmt = store
        .conn
        .prepare("SELECT content FROM skill_groups ORDER BY rowid DESC")?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .map(|row| Ok(serde_json::from_str(&row?)?))
        .collect();
    rows
}

/// What the Mods window reads. The prompt and account stay in the results files.
pub fn public(group: &Group) -> Value {
    json!({"id":group.id,"name":group.name,"created_ms":group.created_ms,"state":group.state,
        "folder":group_dir(group),
        "route":{"repo":group.route.repo,"commit":group.route.commit,"harness":group.route.harness,
            "harness_version":group.route.harness_version,"model":group.route.model,"effort":group.route.effort},
        "variants":group.variants,"sets":group.sets,
        "runs":group.runs.iter().map(|r| json!({"set":r.set,"set_name":set_name(r.set),"position":r.position,
            "variant":r.variant,"state":r.state,"run_id":r.run_id,"reason":r.reason,"metrics":r.metrics,"file":r.file})).collect::<Vec<_>>(),
        "report":group.report()})
}

// ------------------------------------------------------------------ results files

fn write_json(path: &Path, value: &Value) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    if let Some(dir) = path.parent() {
        paths::ensure_private_dir(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn route_json(route: &FrozenRoute) -> Value {
    json!({"repo":route.repo,"commit":route.commit,"harness":route.harness,"harness_version":route.harness_version,
        "model":route.model,"effort":route.effort,"permission_mode":route.permission_mode})
}

fn write_group_file(group: &Group) -> Result<()> {
    let orders: Vec<Vec<&str>> = (0..group.sets)
        .map(|set| {
            order(group.variants.len(), set)
                .into_iter()
                .map(|i| group.variants[i].key.as_str())
                .collect()
        })
        .collect();
    write_json(
        &group_dir(group).join("group.json"),
        &json!({"name":group.name,"id":group.id,
        "created_ms":group.created_ms,"prompt":group.route.prompt,"route":route_json(&group.route),
        "variants":group.variants,"sets":group.sets,
        "orders":orders.iter().enumerate().map(|(i, o)| json!({"set":set_name(i + 1),"order":o})).collect::<Vec<_>>()}),
    )
}

fn clip(text: &str) -> String {
    if text.len() <= TEXT_LIMIT {
        return text.to_string();
    }
    let mut end = TEXT_LIMIT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

/// The conversation as Overseer recorded it: the task, the agent's messages and its tool calls.
fn transcript(store: &Store, run_id: &str) -> Result<(Vec<Value>, Option<String>)> {
    let mut stmt = store.conn.prepare(
        "SELECT kind,payload FROM events WHERE run_id=?1 AND kind IN ('turn_started','output','tool') ORDER BY seq")?;
    let rows = stmt.query_map([run_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut entries: Vec<Value> = Vec::new();
    let mut tools: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut last = None;
    for row in rows {
        let (kind, payload) = row?;
        let Ok(p) = serde_json::from_str::<Value>(&payload) else {
            continue;
        };
        match kind.as_str() {
            "turn_started" => {
                let text = p["turn"]["prompt"].as_str().unwrap_or_default();
                entries.push(json!({"role":"user","text":clip(text)}));
            }
            "output" => {
                let text = p["text"].as_str().unwrap_or_default().trim();
                if text.is_empty() {
                    continue;
                }
                let role = p["role"].as_str().unwrap_or("assistant");
                if role == "assistant" {
                    last = Some(clip(text));
                }
                entries.push(json!({"role":role,"text":clip(text)}));
            }
            _ => {
                let entry = json!({"role":"tool","name":p["name"],"summary":p["summary"]});
                // A later update of the same call replaces its line.
                match p["id"].as_str().and_then(|id| tools.get(id).copied()) {
                    Some(at) => entries[at] = entry,
                    None => {
                        if let Some(id) = p["id"].as_str() {
                            tools.insert(id.to_string(), entries.len());
                        }
                        entries.push(entry);
                    }
                }
            }
        }
    }
    if entries.len() > TRANSCRIPT_LIMIT {
        let cut = entries.len() - TRANSCRIPT_LIMIT;
        entries.drain(..cut);
        entries.insert(
            0,
            json!({"role":"note","text":format!("{cut} earlier entries left out")}),
        );
    }
    Ok((entries, last))
}

fn run_file_name(run: &SkillRun, variant: &Variant) -> String {
    let name = folder_name(&variant.name);
    format!(
        "{}-{}{}.json",
        run.position,
        variant.key,
        if name.is_empty() {
            String::new()
        } else {
            format!("-{name}")
        }
    )
}

/// One run's result file. Its outcome is what the run did, never a judgement of the answer.
fn write_run_file(
    store: &Store,
    group: &Group,
    index: usize,
    detail: Option<&str>,
) -> Result<String> {
    let run = &group.runs[index];
    let variant = group
        .variant(&run.variant)
        .ok_or_else(|| error("invalid_skill_group", "unknown variant"))?;
    let (entries, final_answer) = match &run.run_id {
        Some(id) => transcript(store, id)?,
        None => (vec![], None),
    };
    let row = run
        .run_id
        .as_deref()
        .map(|id| store.run(id))
        .transpose()?
        .flatten();
    let m = &run.metrics;
    let name = run_file_name(run, variant);
    write_json(
        &group_dir(group).join(set_name(run.set)).join(&name),
        &json!({
        "group":group.name,"group_id":group.id,"set":set_name(run.set),"position":run.position,
        "variant":variant,"prompt":group.route.prompt,"route":route_json(&group.route),
        "run_id":run.run_id,"outcome":run.state,"status":row.as_ref().map(|r| r.status.clone()),
        "reason":run.reason,"detail":detail,
        "started_ms":row.as_ref().map(|r| r.created_ms),"ended_ms":row.as_ref().and_then(|r| r.ended_ms),
        "duration_ms":m.duration_ms,
        "tokens":{"input":m.input_tokens,"cached_input":m.cached_input_tokens,"output":m.output_tokens,"reasoning":m.reasoning_tokens},
        "cost_usd":m.cost_usd,"tool_calls":m.tool_calls,"changed_files":m.changed_files,
        "final_answer":final_answer,"transcript":entries}),
    )?;
    Ok(name)
}

fn write_summary(group: &Group, set: usize) -> Result<()> {
    let runs: Vec<&SkillRun> = group.runs.iter().filter(|r| r.set == set).collect();
    let state = if runs.iter().any(|r| r.state == "cancelled") {
        "cancelled"
    } else if runs.iter().any(|r| r.state == "not_started") {
        "incomplete"
    } else if runs
        .iter()
        .all(|r| matches!(r.state.as_str(), "completed" | "failed" | "stopped"))
    {
        "completed"
    } else {
        "running"
    };
    write_json(
        &group_dir(group).join(set_name(set)).join("summary.json"),
        &json!({
        "group":group.name,"group_id":group.id,"set":set_name(set),"state":state,
        "order":runs.iter().map(|r| r.variant.as_str()).collect::<Vec<_>>(),
        "runs":runs.iter().map(|r| {
            let v = group.variant(&r.variant);
            json!({"position":r.position,"variant":r.variant,"name":v.map(|v| v.name.clone()),
                "outcome":r.state,"duration_ms":r.metrics.duration_ms,"input_tokens":r.metrics.input_tokens,
                "output_tokens":r.metrics.output_tokens,"tool_calls":r.metrics.tool_calls,"file":r.file})
        }).collect::<Vec<_>>()}),
    )
}

// ------------------------------------------------------------------ launch authority

fn bounded<'a>(p: &'a Value, key: &str, max: usize) -> Result<&'a str> {
    p[key]
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= max && !text.chars().any(char::is_control))
        .ok_or_else(|| {
            error(
                "invalid_skill_group",
                format!("Compare skills needs a valid {key}"),
            )
        })
}

/// A launch carrying this group's frozen authority: the exact run, its token and its pins.
pub fn validate_launch(
    store: &Store,
    meta: &Value,
    run_id: Option<&str>,
    first_run: Option<&str>,
) -> Result<()> {
    let group = load(store, bounded(meta, "experiment_id", 128)?)?;
    validate_record(&group, meta, run_id, first_run)
}

fn validate_record(
    group: &Group,
    meta: &Value,
    run_id: Option<&str>,
    first_run: Option<&str>,
) -> Result<()> {
    let changed = || {
        error(
            "mod_experiment_changed",
            "Compare skills launch authority changed",
        )
    };
    let key = bounded(meta, "arm", 32)?;
    let run = group
        .runs
        .iter()
        .find(|r| run_key(r) == key)
        .ok_or_else(changed)?;
    let supplied: Vec<String> = serde_json::from_value(meta["fingerprints"].clone())?;
    let phase = match run_id {
        None => run.state == "launching" && run.run_id.is_none() && first_run.is_none(),
        Some(id) => {
            first_run == Some(id)
                && match run.state.as_str() {
                    "launching" => run.run_id.is_none(),
                    "running" => run.run_id.as_deref() == Some(id),
                    _ => false,
                }
        }
    };
    if group.state != "running"
        || !phase
        || supplied != group.fingerprints(run)
        || meta["config_fingerprint"].as_str() != Some(group.config_fingerprint.as_str())
        || meta["commit"].as_str() != Some(group.route.commit.as_str())
        || run.launch_token.as_deref() != meta["launch_token"].as_str()
    {
        return Err(changed());
    }
    Ok(())
}

pub fn is_skill_launch(meta: &Value) -> bool {
    meta["kind"] == KIND
}

// ------------------------------------------------------------------ methods

pub fn create(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let name = bounded(p, "name", 80)?;
    let repo = git::toplevel(Path::new(bounded(p, "repo", 4096)?))
        .map_err(|_| error("invalid_skill_group", "Choose a repository Overseer knows."))?;
    let commit = git::rev_parse(
        &repo,
        p["commit"]
            .as_str()
            .filter(|c| !c.is_empty())
            .unwrap_or("HEAD"),
    )
    .ok_or_else(|| {
        error(
            "invalid_skill_group",
            "The repository has no commit to start from.",
        )
    })?;
    let prompt = bounded(p, "prompt", 256 * 1024)
        .map_err(|_| error("invalid_skill_group", "Write the task every skill runs."))?;
    let harness = match bounded(p, "harness", 64)? {
        "codex" => "codex-app",
        other => other,
    };
    if !matches!(harness, "claude" | "codex-app" | "opencode") {
        return Err(error(
            "invalid_skill_group",
            "Compare skills runs on Claude Code, Codex or OpenCode.",
        ));
    }
    let profile = match p["profile_id"].as_str().filter(|id| !id.is_empty()) {
        Some(id) => d.profile(id)?,
        None => d.default_account(harness)?,
    };
    if profile.harness
        != if harness == "codex-app" {
            "codex"
        } else {
            harness
        }
    {
        return Err(error(
            "invalid_skill_group",
            "That account belongs to another tool.",
        ));
    }
    let harness_version = adapters::resolve_program(harness)
        .as_deref()
        .and_then(adapters::version_of)
        .ok_or_else(|| {
            error(
                "invalid_skill_group",
                "Overseer could not find the tool's version, so the agents could not be compared.",
            )
        })?;
    let sets = p["sets"].as_u64().map(|n| n as usize);
    let asked = p["variants"]
        .as_array()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| error("invalid_skill_group", "Add the skills to compare."))?;
    let versions = library::versions(&d.store.lock().unwrap())?;
    let context = ModContext {
        run_id: "skill-group-admission".into(),
        role: "agent".into(),
        repo_key: repo.display().to_string(),
        harness: harness.into(),
        harness_version: Some(harness_version.clone()),
        account_id: None,
        model: p["model"].as_str().map(str::to_string),
        native_thread_exists: false,
        local_model_selection: profile.id == crate::opencode_bridge::LOCAL_PROFILE,
    };
    let mut variants = Vec::new();
    for (i, item) in asked.iter().enumerate() {
        let key = char::from(b'A' + (i as u8).min(25)).to_string();
        let fingerprint = item
            .as_str()
            .or_else(|| item["fingerprint"].as_str())
            .filter(|f| !f.is_empty());
        let Some(fingerprint) = fingerprint else {
            variants.push(Variant {
                key,
                name: "No skill".into(),
                mod_id: None,
                fingerprint: None,
                skills: vec![],
            });
            continue;
        };
        let bundle = versions
            .iter()
            .find(|b| b.fingerprint == fingerprint)
            .ok_or_else(|| {
                error(
                    "invalid_skill_group",
                    "One of the skills is no longer installed. Refresh Mods.",
                )
            })?;
        let files = super::skills::skill_files(bundle).ok_or_else(|| {
            error(
                "invalid_skill_group",
                format!("{} has no skills.", bundle.manifest.name),
            )
        })?;
        if !super::skills::qualified(bundle, &context) {
            return Err(error(
                "invalid_skill_group",
                format!("{} cannot be delivered on this tool.", bundle.manifest.name),
            ));
        }
        variants.push(Variant {
            key,
            name: bundle.manifest.name.clone(),
            mod_id: Some(bundle.manifest.id.clone()),
            fingerprint: Some(bundle.fingerprint.clone()),
            skills: files.names,
        });
    }
    let text = |key: &str| {
        p[key]
            .as_str()
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    // Claude Code runs in the owner's default mode for tasks, frozen with the group.
    let permission_mode = text("permission_mode").or_else(|| {
        (harness == "claude").then(|| {
            crate::overseer::modes::harness_mode(
                harness,
                crate::overseer::modes::task_default(&d.store.lock().unwrap().conn),
            )
        })
    });
    let route = FrozenRoute {
        repo: repo.display().to_string(),
        commit,
        prompt: prompt.to_string(),
        harness: harness.into(),
        harness_version: Some(harness_version),
        profile_id: Some(profile.id),
        model: text("model"),
        effort: text("effort"),
        permission_mode,
        context_limit: p["context_limit"].as_u64(),
        program: None,
        args: vec![],
    };
    let count = variants.len();
    let id = format!("skg-{}", uuid::Uuid::new_v4().simple());
    let group = build(&id, name, now(), route, variants, sets.unwrap_or(count))?;
    {
        let _control = control()?;
        let store = d.store.lock().unwrap();
        if all(&store)?.iter().any(|g| g.folder == group.folder) || group_dir(&group).exists() {
            return Err(error(
                "invalid_skill_group",
                "A skill group with this name already has results. Choose another name.",
            ));
        }
        save(&store, &group)?;
        write_group_file(&group)?;
    }
    advance_id(d, &id)
}

pub fn get(d: &Daemon, p: &Value) -> Result<Value> {
    Ok(public(&load(
        &d.store.lock().unwrap(),
        bounded(p, "group_id", 128)?,
    )?))
}

pub fn list(d: &Daemon) -> Result<Value> {
    Ok(
        json!({"groups":all(&d.store.lock().unwrap())?.iter().map(public).collect::<Vec<_>>(),"folder":root()}),
    )
}

fn control() -> Result<std::sync::MutexGuard<'static, ()>> {
    CONTROL.lock().map_err(|_| {
        error(
            "mod_experiment_changed",
            "Compare skills is busy. Try again.",
        )
    })
}

pub fn cancel(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let _control = control()?;
    let mut group = load(&d.store.lock().unwrap(), bounded(p, "group_id", 128)?)?;
    if matches!(
        group.state.as_str(),
        "completed" | "cancelled" | "incomplete"
    ) {
        return Ok(public(&group));
    }
    for run in group
        .runs
        .iter()
        .filter(|r| r.state == "running")
        .filter_map(|r| r.run_id.as_deref())
    {
        if d.run(run)
            .is_ok_and(|run| ACTIVE.contains(&run.status.as_str()))
        {
            let _ = d.interrupt(run);
        }
    }
    group.cancel();
    save(&d.store.lock().unwrap(), &group)?;
    changed(d, &group);
    for set in 1..=group.sets {
        if group.runs.iter().any(|r| r.set == set && r.file.is_some()) {
            write_summary(&group, set)?;
        }
    }
    Ok(public(&group))
}

pub fn advance(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    advance_id(d, bounded(p, "group_id", 128)?)
}

/// Settle the running run and start the next one. Safe to call any number of times.
pub fn advance_id(d: &Arc<Daemon>, id: &str) -> Result<Value> {
    let _control = control()?;
    let mut group = load(&d.store.lock().unwrap(), id)?;
    let before = group.clone();
    let result = step(d, &mut group);
    if group != before {
        changed(d, &group);
    }
    result?;
    Ok(public(&group))
}

/// Windows showing the group read it again.
fn changed(d: &Daemon, group: &Group) {
    let _ = d.emit(
        None,
        None,
        "skill_group",
        "daemon",
        "exact",
        json!({"group_id":group.id,"state":group.state}),
    );
}

fn step(d: &Arc<Daemon>, group: &mut Group) -> Result<()> {
    if matches!(
        group.state.as_str(),
        "completed" | "cancelled" | "incomplete"
    ) {
        return Ok(());
    }
    if let Some(index) = group.runs.iter().position(|r| r.state == "launching") {
        recover_launch(d, group, index)?;
        if group.state == "incomplete" {
            return Ok(());
        }
    }
    if let Some(index) = group.runs.iter().position(|r| r.state == "running") {
        let run_id = group.runs[index].run_id.clone().unwrap_or_default();
        let run = d.run(&run_id)?;
        if ACTIVE.contains(&run.status.as_str()) {
            return Ok(());
        }
        settle(d, group, index, &run.status, run.exit_reason.as_deref())?;
    }
    let Some(index) = group.runs.iter().position(|r| r.state == "pending") else {
        group.state = "completed".into();
        return save(&d.store.lock().unwrap(), group);
    };
    launch(d, group, index)
}

fn settle(
    d: &Arc<Daemon>,
    group: &mut Group,
    index: usize,
    status: &str,
    exit: Option<&str>,
) -> Result<()> {
    let store = d.store.lock().unwrap();
    let run_id = group.runs[index].run_id.clone().unwrap_or_default();
    let run = &mut group.runs[index];
    run.metrics = experiment::metrics(&store, &run_id)?;
    run.state = match status {
        "completed" => "completed",
        "interrupted" | "cancelled" | "stopped" => "stopped",
        _ => "failed",
    }
    .into();
    if run.state != "completed" {
        run.reason = Some(
            if run.state == "stopped" {
                "The agent was stopped."
            } else {
                "The agent ended without finishing."
            }
            .into(),
        );
    }
    let file = write_run_file(&store, group, index, exit)?;
    group.runs[index].file = Some(file);
    save(&store, group)?;
    write_summary(group, group.runs[index].set)
}

fn not_started(
    d: &Arc<Daemon>,
    group: &mut Group,
    index: usize,
    reason: &str,
    detail: &str,
) -> Result<()> {
    group.runs[index].state = "not_started".into();
    group.runs[index].reason = Some(reason.into());
    group.state = "incomplete".into();
    let store = d.store.lock().unwrap();
    let detail = crate::redact::redact(detail);
    group.runs[index].file = Some(write_run_file(&store, group, index, Some(&detail))?);
    save(&store, group)?;
    write_summary(group, group.runs[index].set)
}

fn first_run(store: &Store, token: &str) -> Result<Option<(String, String)>> {
    Ok(store.conn.query_row(
        "SELECT id,workspace_id FROM runs WHERE json_extract(launch,'$.generic.mod_experiment.launch_token')=?1 OR json_extract(launch,'$.mod_experiment.launch_token')=?1 ORDER BY created_ms,id LIMIT 1",
        [token], |row| Ok((row.get(0)?, row.get(1)?))).optional()?)
}

/// A launch an earlier daemon started but did not record: its run, or an honest gap. Never retried.
fn recover_launch(d: &Arc<Daemon>, group: &mut Group, index: usize) -> Result<()> {
    let found = match group.runs[index].launch_token.as_deref() {
        Some(token) => first_run(&d.store.lock().unwrap(), token)?,
        None => None,
    };
    match found {
        Some((run_id, workspace_id)) => {
            let run = &mut group.runs[index];
            run.run_id = Some(run_id);
            run.workspace_id = Some(workspace_id);
            run.state = "running".into();
            save(&d.store.lock().unwrap(), group)
        }
        None => not_started(
            d,
            group,
            index,
            "Overseer restarted while starting this agent, so it was not started.",
            "launch outcome unknown after restart",
        ),
    }
}

fn launch(d: &Arc<Daemon>, group: &mut Group, index: usize) -> Result<()> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    group.runs[index].state = "launching".into();
    group.runs[index].launch_token = Some(token.clone());
    group.state = "running".into();
    save(&d.store.lock().unwrap(), group)?;
    let run = group.runs[index].clone();
    let variant = group
        .variant(&run.variant)
        .cloned()
        .ok_or_else(|| error("invalid_skill_group", "unknown variant"))?;
    let meta = json!({"kind":KIND,"experiment_id":group.id,"arm":run_key(&run),"launch_token":token,
        "config_fingerprint":group.config_fingerprint,"commit":group.route.commit,"fingerprints":group.fingerprints(&run)});
    let launch = json!({"repo":group.route.repo,"target_ref":group.route.commit,"workspace_mode":"worktree",
        "harness":group.route.harness,"prompt":group.route.prompt,
        "title":format!("{} · {} · {}", group.name, set_name(run.set), variant.name),
        "profile_id":group.route.profile_id,"model":group.route.model,"effort":group.route.effort,
        "permission_mode":group.route.permission_mode,"mod_experiment":meta});
    let created = match d.create_task(&launch) {
        Ok(created) => created,
        Err(e) => {
            return not_started(
                d,
                group,
                index,
                "Overseer could not start this agent.",
                &e.to_string(),
            )
        }
    };
    let run_id = created["run"]["id"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    group.runs[index].run_id = Some(run_id.clone());
    group.runs[index].workspace_id = created["workspace"]["id"].as_str().map(str::to_string);
    if d.run(&run_id)?.harness_version != group.route.harness_version {
        let _ = d.interrupt(&run_id);
        return not_started(
            d,
            group,
            index,
            "The tool was updated after the group was made, so the agents would not be comparable.",
            "harness version changed",
        );
    }
    group.runs[index].state = "running".into();
    save(&d.store.lock().unwrap(), group)
}

/// The skill group a run belongs to, from its frozen launch.
fn group_of(d: &Daemon, run_id: &str) -> Option<String> {
    d.store.lock().unwrap().conn.query_row(
        "SELECT coalesce(json_extract(launch,'$.generic.mod_experiment.experiment_id'),json_extract(launch,'$.mod_experiment.experiment_id')) FROM runs WHERE id=?1 AND coalesce(json_extract(launch,'$.generic.mod_experiment.kind'),json_extract(launch,'$.mod_experiment.kind'))=?2",
        rusqlite::params![run_id, KIND], |row| row.get::<_, Option<String>>(0)).ok().flatten()
}

/// The daemon moves each group on when its run ends, and goes on with groups an earlier daemon
/// left running; no window needs to be open.
pub fn watch(d: Arc<Daemon>) {
    let mut events = d.events.subscribe();
    tokio::spawn(async move {
        let resume = d.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let open: Vec<String> = all(&resume.store.lock().unwrap())
                .unwrap_or_default()
                .into_iter()
                .filter(|g| matches!(g.state.as_str(), "planned" | "running"))
                .map(|g| g.id)
                .collect();
            for id in open {
                if let Err(e) = advance_id(&resume, &id) {
                    crate::log(&format!("compare skills: group {id} could not go on: {e}"));
                }
            }
        })
        .await;
        loop {
            match events.recv().await {
                Ok(event) if event.kind == "status" => {
                    let ended = event.payload["status"]
                        .as_str()
                        .is_some_and(|s| !ACTIVE.contains(&s));
                    let Some(run) = event.run_id.clone().filter(|_| ended) else {
                        continue;
                    };
                    let d = d.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Some(id) = group_of(&d, &run) {
                            if let Err(e) = advance_id(&d, &id) {
                                crate::log(&format!(
                                    "compare skills: group {id} could not go on: {e}"
                                ));
                            }
                        }
                    })
                    .await;
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => return,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route() -> FrozenRoute {
        FrozenRoute {
            repo: "/repo".into(),
            commit: "abc".into(),
            prompt: "Fix it".into(),
            harness: "opencode".into(),
            harness_version: Some("1".into()),
            profile_id: None,
            model: None,
            effort: None,
            permission_mode: None,
            context_limit: None,
            program: None,
            args: vec![],
        }
    }

    fn variants(n: usize) -> Vec<Variant> {
        (0..n)
            .map(|i| Variant {
                key: char::from(b'A' + i as u8).to_string(),
                name: format!("Skill {i}"),
                mod_id: Some(format!("m{i}")),
                fingerprint: Some(format!("fp{i}")),
                skills: vec![],
            })
            .collect()
    }

    #[test]
    fn each_set_starts_one_variant_later() {
        assert_eq!(order(3, 0), vec![0, 1, 2]);
        assert_eq!(order(3, 1), vec![1, 2, 0]);
        assert_eq!(order(3, 2), vec![2, 0, 1]);
        assert_eq!(order(3, 3), vec![0, 1, 2]);
        let g = build("g", "Terse vs plain", 1, route(), variants(3), 3).unwrap();
        let firsts: Vec<_> = g
            .runs
            .iter()
            .filter(|r| r.position == 1)
            .map(|r| r.variant.as_str())
            .collect();
        assert_eq!(firsts, vec!["A", "B", "C"], "every variant goes first once");
        assert_eq!(g.runs.len(), 9);
    }

    #[test]
    fn folder_names_are_plain_and_never_empty_by_accident() {
        assert_eq!(folder_name("  Terse vs. Plain!! "), "terse-vs-plain");
        assert_eq!(folder_name("../../etc"), "etc");
        assert_eq!(folder_name("***"), "");
        assert!(build("g", "***", 1, route(), variants(2), 1).is_err());
    }

    #[test]
    fn a_group_needs_two_distinct_variants_and_a_bounded_number_of_sets() {
        assert!(build("g", "x", 1, route(), variants(1), 1).is_err());
        assert!(build("g", "x", 1, route(), variants(2), 0).is_err());
        assert!(build("g", "x", 1, route(), variants(2), MAX_SETS + 1).is_err());
        let mut same = variants(2);
        same[1].fingerprint = same[0].fingerprint.clone();
        assert!(build("g", "x", 1, route(), same, 1).is_err());
    }

    #[test]
    fn launch_authority_is_one_exact_run_and_cancel_revokes_it() {
        let mut g = build("g", "x", 1, route(), variants(2), 1).unwrap();
        g.state = "running".into();
        g.runs[0].state = "launching".into();
        g.runs[0].launch_token = Some("t".into());
        let meta = json!({"kind":"skills","experiment_id":"g","arm":"1:1","launch_token":"t",
            "config_fingerprint":g.config_fingerprint,"commit":"abc","fingerprints":["fp0"]});
        assert!(validate_record(&g, &meta, None, None).is_ok());
        assert!(validate_record(&g, &meta, None, Some("other")).is_err());
        let mut wrong = meta.clone();
        wrong["fingerprints"] = json!(["fp1"]);
        assert!(
            validate_record(&g, &wrong, None, None).is_err(),
            "a run gets only its own variant's pin"
        );
        g.runs[0].state = "running".into();
        g.runs[0].run_id = Some("r".into());
        assert!(validate_record(&g, &meta, Some("r"), Some("r")).is_ok());
        g.cancel();
        assert!(validate_record(&g, &meta, Some("r"), Some("r")).is_err());
    }

    #[test]
    fn report_counts_each_variant_and_keeps_unknowns_unknown() {
        let mut g = build("g", "x", 1, route(), variants(2), 2).unwrap();
        for (i, run) in g.runs.iter_mut().enumerate() {
            run.state = if i == 2 {
                "failed".into()
            } else {
                "completed".into()
            };
            run.metrics.duration_ms = Some(100 * (i as i64 + 1));
        }
        let report = g.report();
        let a = &report["variants"][0];
        assert_eq!(
            (
                a["runs"].as_u64(),
                a["completed"].as_u64(),
                a["first"].as_u64()
            ),
            (Some(2), Some(2), Some(1))
        );
        assert_eq!(
            a["mean_duration_ms"], 250,
            "A ran first in set 1 (100) and second in set 2 (400)"
        );
        assert!(a["mean_input_tokens"].is_null());
        assert_eq!(report["variants"][1]["completed"], 1);
    }
}
