//! Durable, local-only factorial comparisons for optional Mods.
//!
//! This module owns experiment truth. Harness launches and UI projections use
//! the same frozen arm records; they never infer an arm from mutable bindings.

use super::error;
use crate::{
    adapters,
    daemon::{now, Daemon},
    git,
    mods::{
        bindings::{self, ModBinding, ModContext, ModFilters, ModPlan, ModScope},
        library::{self, Bundle},
    },
    store::Store,
};
use anyhow::{bail, Result};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::{path::Path, sync::Arc};

// Serialize controller read/modify/launch transitions, including cancellation.
// Do not hold the Store lock while creating a task or interrupting a run.
static CONTROL: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub const ARMS: [&str; 4] = ["baseline", "trail", "rtk", "trail_rtk"];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct FrozenRoute {
    pub repo: String,
    pub commit: String,
    pub prompt: String,
    pub harness: String,
    pub harness_version: Option<String>,
    pub profile_id: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission_mode: Option<String>,
    pub context_limit: Option<u64>,
    #[serde(default)]
    pub program: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SelectedMods {
    pub trail: String,
    pub rtk: String,
    pub style: Option<String>,
    // Omit None to preserve the exact serialized bytes used by older hashes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Arm {
    pub id: String,
    pub label: String,
    pub fingerprints: Vec<String>,
    pub state: String,
    pub run_id: Option<String>,
    pub workspace_id: Option<String>,
    pub invalid_reason: Option<String>,
    #[serde(default)]
    pub launch_token: Option<String>,
    pub metrics: Metrics,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Metrics {
    pub input_tokens: Option<i64>,
    pub cached_input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
    pub reasoning_tokens: Option<i64>,
    #[serde(default)]
    pub cost_usd: Option<f64>,
    pub tool_calls: Option<i64>,
    pub raw_bytes: Option<i64>,
    pub transformed_bytes: Option<i64>,
    pub mod_overhead_bytes: Option<i64>,
    pub duration_ms: Option<i64>,
    pub changed_files: Option<i64>,
    pub tests_passed: Option<bool>,
    pub task_completed: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Experiment {
    pub id: String,
    pub created_ms: i64,
    pub state: String,
    pub route: FrozenRoute,
    pub selected: SelectedMods,
    pub config_fingerprint: String,
    pub arms: Vec<Arm>,
    pub seen_events: BTreeSet<String>,
}

fn config_fingerprint(route: &FrozenRoute, selected: &SelectedMods) -> Result<String> {
    let value = json!({"route":route,"selected":selected,"arms":ARMS});
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(&value)?)))
}

pub fn build(
    id: &str,
    created_ms: i64,
    route: FrozenRoute,
    selected: SelectedMods,
) -> Result<Experiment> {
    if id.is_empty()
        || route.repo.is_empty()
        || route.commit.is_empty()
        || route.prompt.is_empty()
        || route.harness.is_empty()
        || selected.trail.is_empty()
        || selected.rtk.is_empty()
    {
        return Err(error("invalid_mod_experiment", "Compare Mods needs a repository commit, prompt, route, Trail fingerprint and RTK fingerprint"));
    }
    let constant = selected.style.iter().chain(selected.skills.iter()).cloned().collect::<Vec<_>>();
    let arm = |label: &str, mut fingerprints: Vec<String>| {
        fingerprints.extend(constant.clone());
        Arm {
            id: format!("{id}:{label}"),
            label: label.into(),
            fingerprints,
            state: "pending".into(),
            run_id: None,
            workspace_id: None,
            invalid_reason: None,
            launch_token: None,
            metrics: Metrics::default(),
        }
    };
    let arms = vec![
        arm("baseline", vec![]),
        arm("trail", vec![selected.trail.clone()]),
        arm("rtk", vec![selected.rtk.clone()]),
        arm(
            "trail_rtk",
            vec![selected.trail.clone(), selected.rtk.clone()],
        ),
    ];
    Ok(Experiment {
        id: id.into(),
        created_ms,
        state: "planned".into(),
        config_fingerprint: config_fingerprint(&route, &selected)?,
        route,
        selected,
        arms,
        seen_events: BTreeSet::new(),
    })
}

impl Experiment {
    pub fn arm_mut(&mut self, label: &str) -> Result<&mut Arm> {
        self.arms
            .iter_mut()
            .find(|arm| arm.label == label)
            .ok_or_else(|| error("invalid_mod_experiment", "unknown Compare Mods arm"))
    }

    pub fn verify_frozen(
        &self,
        fingerprint: &str,
        commit: &str,
        fingerprints: &[String],
    ) -> Result<()> {
        if fingerprint != self.config_fingerprint || commit != self.route.commit {
            return Err(error(
                "mod_experiment_changed",
                "Compare Mods frozen route or starting snapshot changed",
            ));
        }
        let expected = self
            .arms
            .iter()
            .find(|arm| arm.fingerprints == fingerprints)
            .ok_or_else(|| {
                error(
                    "mod_experiment_changed",
                    "Compare Mods Mod fingerprints changed",
                )
            })?;
        if expected.invalid_reason.is_some() {
            return Err(error(
                "mod_experiment_changed",
                "Compare Mods arm is invalid",
            ));
        }
        Ok(())
    }

    pub fn attach_run(
        &mut self,
        label: &str,
        event_id: &str,
        run_id: &str,
        workspace_id: &str,
    ) -> Result<bool> {
        if !self.seen_events.insert(event_id.into()) {
            return Ok(false);
        }
        let arm = self.arm_mut(label)?;
        if arm.run_id.is_some() {
            return Err(error(
                "duplicate_mod_experiment_arm",
                "Compare Mods runs each arm once",
            ));
        }
        arm.run_id = Some(run_id.into());
        arm.workspace_id = Some(workspace_id.into());
        arm.state = "running".into();
        self.state = "running".into();
        Ok(true)
    }

    pub fn finish_arm(
        &mut self,
        label: &str,
        event_id: &str,
        state: &str,
        metrics: Metrics,
    ) -> Result<bool> {
        if !self.seen_events.insert(event_id.into()) {
            return Ok(false);
        }
        if !matches!(state, "completed" | "failed" | "cancelled" | "incomplete") {
            return Err(error(
                "invalid_mod_experiment",
                "invalid Compare Mods arm outcome",
            ));
        }
        let arm = self.arm_mut(label)?;
        if arm.state != "running" {
            return Err(error(
                "invalid_mod_experiment",
                "only a running Compare Mods arm can finish",
            ));
        }
        arm.state = state.into();
        arm.metrics = metrics;
        if state == "incomplete" {
            self.state = "incomplete".into();
        } else if self
            .arms
            .iter()
            .all(|arm| !matches!(arm.state.as_str(), "pending" | "running"))
        {
            self.state = if self.arms.iter().all(|arm| arm.state == "completed") {
                "completed".into()
            } else {
                "incomplete".into()
            };
        }
        Ok(true)
    }

    pub fn cancel(&mut self) {
        for arm in &mut self.arms {
            if matches!(arm.state.as_str(), "pending" | "launching" | "running") {
                arm.state = "cancelled".into();
            }
        }
        self.state = "cancelled".into();
    }

    pub fn invalidate(&mut self, label: &str, reason: &str) -> Result<()> {
        let arm = self.arm_mut(label)?;
        arm.invalid_reason = Some(reason.into());
        arm.state = "invalid".into();
        self.state = "incomplete".into();
        Ok(())
    }

    pub fn report(&self) -> Value {
        fn value(arm: &Arm, field: fn(&Metrics) -> Option<i64>) -> Option<i64> {
            field(&arm.metrics)
        }
        fn diff(a: Option<i64>, b: Option<i64>) -> Option<i64> {
            Some(b? - a?)
        }
        let map: BTreeMap<_, _> = self
            .arms
            .iter()
            .map(|arm| (arm.label.as_str(), arm))
            .collect();
        let b = map["baseline"];
        let t = map["trail"];
        let r = map["rtk"];
        let tr = map["trail_rtk"];
        let metric = |name: &str, field: fn(&Metrics) -> Option<i64>| {
            let bv = value(b, field);
            let tv = value(t, field);
            let rv = value(r, field);
            let trv = value(tr, field);
            let interaction = match (bv, tv, rv, trv) {
                (Some(b), Some(t), Some(r), Some(tr)) => Some(tr - t - r + b),
                _ => None,
            };
            json!({"metric":name,"baseline":bv,"trail":tv,"rtk":rv,"trail_rtk":trv,
                "trail_difference":diff(bv,tv),"rtk_difference":diff(bv,rv),
                "interaction":interaction})
        };
        let rows = vec![
            metric("input_tokens", |m| m.input_tokens),
            metric("cached_input_tokens", |m| m.cached_input_tokens),
            metric("output_tokens", |m| m.output_tokens),
            metric("reasoning_tokens", |m| m.reasoning_tokens),
            metric("tool_calls", |m| m.tool_calls),
            metric("raw_bytes", |m| m.raw_bytes),
            metric("transformed_bytes", |m| m.transformed_bytes),
            metric("mod_overhead_bytes", |m| m.mod_overhead_bytes),
            metric("duration_ms", |m| m.duration_ms),
            metric("changed_files", |m| m.changed_files),
        ];
        let cost = |arm: &Arm| arm.metrics.cost_usd;
        let cost_row = {
            let (bv, tv, rv, trv) = (cost(b), cost(t), cost(r), cost(tr));
            json!({"metric":"cost_usd","baseline":bv,"trail":tv,"rtk":rv,"trail_rtk":trv,
                "trail_difference":tv.zip(bv).map(|(v,b)|v-b),
                "rtk_difference":rv.zip(bv).map(|(v,b)|v-b),
                "interaction":trv.zip(tv).zip(rv).zip(bv).map(|(((tr,t),r),b)|tr-t-r+b)})
        };
        let mut rows = rows;
        rows.push(cost_row);
        json!({"experiment_id":self.id,"state":self.state,"sample_size":self.arms.iter().filter(|a|a.state=="completed").count(),
            "config_fingerprint":self.config_fingerprint,"arms":self.arms,"paired_differences":rows,
            "notice":"This local frozen comparison reports paired observations and the Trail×RTK interaction. It does not establish causation, quality equivalence, dollars saved or generality beyond these tasks."})
    }
}

pub fn save(store: &Store, experiment: &Experiment) -> Result<()> {
    store.conn.execute(
        "INSERT INTO mod_experiments(id,content) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET content=excluded.content",
        rusqlite::params![experiment.id, serde_json::to_string(experiment)?],
    )?;
    Ok(())
}

pub fn load(store: &Store, id: &str) -> Result<Experiment> {
    let content: Option<String> = store
        .conn
        .query_row(
            "SELECT content FROM mod_experiments WHERE id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    content
        .map(|text| serde_json::from_str(&text))
        .transpose()?
        .ok_or_else(|| error("invalid_mod_experiment", "unknown Compare Mods experiment"))
}

pub fn all(store: &Store) -> Result<Vec<Experiment>> {
    let mut stmt = store
        .conn
        .prepare("SELECT content FROM mod_experiments ORDER BY rowid DESC")?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .map(|row| Ok(serde_json::from_str(&row?)?))
        .collect();
    rows
}

pub fn public(experiment: &Experiment) -> Value {
    // Route/account identifiers are useful only for equality checks and never
    // leave this local owner surface. The report uses a stable fingerprint.
    json!({"id":experiment.id,"created_ms":experiment.created_ms,"state":experiment.state,
        "route":{"repo":experiment.route.repo,"commit":experiment.route.commit,
            "prompt":"Frozen locally","harness":experiment.route.harness,
            "harness_version":experiment.route.harness_version,
            "model":experiment.route.model,"effort":experiment.route.effort,
            "permission_mode":experiment.route.permission_mode,"context_limit":experiment.route.context_limit},
        "selected":experiment.selected,"config_fingerprint":experiment.config_fingerprint,
        "arms":experiment.arms,"report":experiment.report()})
}

pub fn exact_plan(
    versions: &[Bundle],
    context: &ModContext,
    revision: i64,
    fingerprints: &[String],
) -> Result<ModPlan> {
    let wanted: BTreeSet<&str> = fingerprints.iter().map(String::as_str).collect();
    if wanted.len() != fingerprints.len() {
        return Err(error(
            "mod_experiment_changed",
            "Compare Mods contains duplicate Mod fingerprints",
        ));
    }
    let mut selected = Vec::new();
    for fingerprint in fingerprints {
        let bundle = versions
            .iter()
            .find(|bundle| bundle.fingerprint == *fingerprint)
            .ok_or_else(|| {
                error(
                    "mod_experiment_changed",
                    "a frozen Compare Mods version is no longer installed",
                )
            })?;
        selected.push(ModBinding {
            id: format!("compare:{}:{}", context.run_id, bundle.manifest.id),
            mod_id: bundle.manifest.id.clone(),
            version: bundle.manifest.version.clone(),
            fingerprint: bundle.fingerprint.clone(),
            scope: ModScope::Agent {
                run_id: context.run_id.clone(),
            },
            enabled: true,
            required: true,
            locked: true,
            filters: ModFilters::default(),
            changed_ms: 0,
            actor: "compare_mods".into(),
        });
    }
    bindings::resolve(versions, &selected, context, revision)
}

fn bounded_text<'a>(p: &'a Value, key: &str, max: usize) -> Result<&'a str> {
    p[key]
        .as_str()
        .filter(|text| !text.is_empty() && text.len() <= max && !text.chars().any(char::is_control))
        .ok_or_else(|| {
            error(
                "invalid_mod_experiment",
                format!("Compare Mods needs a valid {key}"),
            )
        })
}

pub fn create(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let repo = git::toplevel(Path::new(bounded_text(p, "repo", 4096)?))?;
    let commit_name = p["commit"]
        .as_str()
        .filter(|value| !value.is_empty())
        .unwrap_or("HEAD");
    let commit = git::rev_parse(&repo, commit_name).ok_or_else(|| {
        error(
            "invalid_mod_experiment",
            "Compare Mods starting commit does not exist",
        )
    })?;
    let harness = bounded_text(p, "harness", 64)?;
    if !matches!(
        harness,
        "codex" | "codex-app" | "claude" | "opencode" | "generic"
    ) {
        bail!("unsupported Compare Mods harness");
    }
    if !matches!(harness, "opencode" | "generic") {
        bail!("Compare Mods needs OpenCode until Less tool noise has a qualified result-replacement adapter on this harness");
    }
    if harness == "opencode" {
        for key in ["effort", "permission_mode"] {
            if p.get(key).is_some_and(|value| !value.is_null() && value.as_str() != Some("")) {
                bail!("OpenCode comparisons use native defaults; {key} is unsupported");
            }
        }
    }
    let profile_id = p["profile_id"].as_str().map(str::to_string);
    if harness != "generic" {
        let profile = match profile_id.as_deref() {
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
            bail!("Compare Mods profile belongs to another harness");
        }
    }
    let harness_version = if harness == "generic" {
        p["program"]
            .as_str()
            .and_then(|program| adapters::version_of(Path::new(program)))
    } else {
        adapters::resolve_program(harness)
            .as_deref()
            .and_then(adapters::version_of)
    };
    if harness != "generic" && harness_version.is_none() {
        bail!("Compare Mods could not pin the selected harness version");
    }
    let trail = bounded_text(p, "trail_fingerprint", 128)?.to_string();
    let rtk = bounded_text(p, "rtk_fingerprint", 128)?.to_string();
    let style = p["style_fingerprint"]
        .as_str()
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let skills = match p.get("skill_fingerprint") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if value.is_empty() => None,
        Some(_) => Some(bounded_text(p, "skill_fingerprint", 128)?.to_string()),
    };
    let versions = library::versions(&d.store.lock().unwrap())?;
    let find = |fingerprint: &str| {
        versions
            .iter()
            .find(|bundle| bundle.fingerprint == fingerprint)
            .ok_or_else(|| {
                error(
                    "invalid_mod_experiment",
                    "Compare Mods requires installed pinned versions",
                )
            })
    };
    if find(&trail)?.manifest.id != "trail-code" {
        bail!("Trail fingerprint is not Trail Code");
    }
    if find(&rtk)?.manifest.id != "less-tool-noise" {
        bail!("RTK fingerprint is not Less tool noise");
    }
    if let Some(fingerprint) = &style {
        if !super::bindings::is_style(find(fingerprint)?) {
            bail!("optional Compare Mods style is not a prose style");
        }
    }
    if let Some(fingerprint) = &skills {
        let bundle = find(fingerprint)?;
        if super::skills::skill_files(bundle).is_none() {
            bail!("optional Compare Mods skills is not a native skill bundle");
        }
        let context = ModContext {
            run_id: "comparison-admission".into(), role: "agent".into(),
            repo_key: repo.display().to_string(), harness: harness.into(),
            harness_version: harness_version.clone(), account_id: None,
            model: p["model"].as_str().map(str::to_string), native_thread_exists: false,
            local_model_selection: profile_id.as_deref() == Some(crate::opencode_bridge::LOCAL_PROFILE),
        };
        if !super::skills::qualified(bundle, &context) {
            bail!("optional Compare Mods skills is not qualified for the pinned route");
        }
    }
    let id = format!("cmp-{}", uuid::Uuid::new_v4().simple());
    let route = FrozenRoute {
        repo: repo.display().to_string(),
        commit,
        prompt: bounded_text(p, "prompt", 256 * 1024)?.to_string(),
        harness: harness.into(),
        harness_version,
        profile_id,
        model: p["model"]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        effort: p["effort"]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        permission_mode: p["permission_mode"]
            .as_str()
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        context_limit: p["context_limit"].as_u64(),
        program: if harness == "generic" {
            p["program"].as_str().map(str::to_string)
        } else {
            None
        },
        args: if harness == "generic" {
            p["args"]
                .as_array()
                .map(|values| {
                    values
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        } else {
            vec![]
        },
    };
    let experiment = build(&id, now(), route, SelectedMods { trail, rtk, style, skills })?;
    save(&d.store.lock().unwrap(), &experiment)?;
    Ok(public(&experiment))
}

pub fn get(d: &Daemon, p: &Value) -> Result<Value> {
    let id = bounded_text(p, "experiment_id", 128)?;
    Ok(public(&load(&d.store.lock().unwrap(), id)?))
}

pub fn list(d: &Daemon) -> Result<Value> {
    Ok(
        json!({"experiments":all(&d.store.lock().unwrap())?.iter().map(public).collect::<Vec<_>>() }),
    )
}

pub fn cancel(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let _control = CONTROL.lock().map_err(|_| error("mod_experiment_changed", "comparison controller unavailable"))?;
    let id = bounded_text(p, "experiment_id", 128)?;
    let mut experiment = load(&d.store.lock().unwrap(), id)?;
    if matches!(experiment.state.as_str(), "completed" | "cancelled") {
        return Ok(public(&experiment));
    }
    for run in experiment
        .arms
        .iter()
        .filter(|arm| arm.state == "running")
        .filter_map(|arm| arm.run_id.as_deref())
    {
        if d.run(run)
            .is_ok_and(|run| crate::daemon::ACTIVE.contains(&run.status.as_str()))
        {
            let _ = d.interrupt(run);
        }
    }
    experiment.cancel();
    save(&d.store.lock().unwrap(), &experiment)?;
    Ok(public(&experiment))
}

pub fn validate_launch(store: &Store, meta: &Value, run_id: Option<&str>) -> Result<()> {
    let id = bounded_text(meta, "experiment_id", 128)?;
    if let Some(id) = run_id {
        if !store.turns(id)?.is_empty() {
            return Err(error("mod_experiment_changed", "Compare Mods permits one frozen turn per arm; follow-ups and retries are unavailable"));
        }
    }
    let token = bounded_text(meta, "launch_token", 128)?;
    let first_run: Option<String> = store.conn.query_row(
        "SELECT id FROM runs WHERE json_extract(launch,'$.generic.mod_experiment.launch_token')=?1 OR json_extract(launch,'$.mod_experiment.launch_token')=?1 ORDER BY created_ms,id LIMIT 1",
        [token], |row| row.get(0)).optional()?;
    // Compare skills launches through the same frozen path, with its own record.
    if super::skill_compare::is_skill_launch(meta) {
        return super::skill_compare::validate_launch(store, meta, run_id, first_run.as_deref());
    }
    let experiment = load(store, id)?;
    validate_launch_record(&experiment, meta, run_id, first_run.as_deref())
}

fn validate_launch_record(experiment: &Experiment, meta: &Value, run_id: Option<&str>, first_run: Option<&str>) -> Result<()> {
    let label = bounded_text(meta, "arm", 32)?;
    let arm = experiment.arms.iter().find(|arm| arm.label == label)
        .ok_or_else(|| error("invalid_mod_experiment", "unknown Compare Mods arm"))?;
    let supplied: Vec<String> = serde_json::from_value(meta["fingerprints"].clone())?;
    experiment.verify_frozen(bounded_text(meta, "config_fingerprint", 128)?, bounded_text(meta, "commit", 128)?, &supplied)?;
    // Task creation has no retained run yet. Delayed turn admission must belong
    // to that exact run, even after the controller has attached it as running.
    let phase_allowed = match run_id {
        None => arm.state == "launching" && arm.run_id.is_none() && first_run.is_none(),
        Some(id) => first_run == Some(id) && match arm.state.as_str() {
            "launching" => arm.run_id.is_none(),
            "running" => arm.run_id.as_deref() == Some(id),
            _ => false,
        },
    };
    if experiment.state != "running" || arm.fingerprints != supplied || !phase_allowed
        || arm.launch_token.as_deref() != meta["launch_token"].as_str() {
        return Err(error("mod_experiment_changed", "Compare Mods launch authority changed"));
    }
    Ok(())
}

pub(super) fn metrics(store: &Store, run_id: &str) -> Result<Metrics> {
    let usage: (i64, i64, i64, i64, i64, i64, i64, i64, i64, i64, f64) = store.learning_conn.query_row(
        "SELECT count(*),count(input_tokens),coalesce(sum(input_tokens),0),count(cached_input_tokens),coalesce(sum(cached_input_tokens),0),count(output_tokens),coalesce(sum(output_tokens),0),count(reasoning_output_tokens),coalesce(sum(reasoning_output_tokens),0),count(cost_usd),coalesce(sum(cost_usd),0) FROM auto_measurements WHERE run_id=?1",
        [run_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?,row.get(6)?,row.get(7)?,row.get(8)?,row.get(9)?,row.get(10)?)))?;
    let exact = |observations: i64, value: i64| {
        (usage.0 > 0 && observations == usage.0).then_some(value)
    };
    let cost = (usage.0 > 0 && usage.9 == usage.0).then_some(usage.10);
    let result:(i64,i64,i64)=store.conn.query_row(
        "SELECT coalesce(sum(length(stdout)+length(stderr)),0),coalesce(sum(transformed_bytes),0),coalesce(sum(retrieval_overhead_bytes),0) FROM mod_raw_results WHERE run_id=?1",
        [run_id],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?;
    let turns: (Option<i64>, Option<i64>) = store.conn.query_row(
        "SELECT min(started_ms),max(coalesce(ended_ms,started_ms)) FROM turns WHERE run_id=?1",
        [run_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let instruction_overhead: i64 = store.conn.query_row(
        "SELECT coalesce(sum(json_extract(content,'$.added_bytes')),0) FROM turn_mods WHERE run_id=?1",
        [run_id],
        |row| row.get(0),
    )?;
    // Native discovery adds a catalog outside the measured injected text. Do not
    // present that partial byte count as the total overhead of the experiment.
    let native_catalog: bool = store.conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM turn_mods m, json_each(m.content,'$.plan.decisions') d WHERE m.run_id=?1 AND json_extract(d.value,'$.status')='selected' AND json_extract(d.value,'$.delivery')='native_skills')",
        [run_id], |row| row.get(0),
    )?;
    // Each tool call is one `tool` event with the harness's call id (a later update of the same
    // call keeps its id).
    let tool_calls: i64 = store.conn.query_row(
        "SELECT count(DISTINCT coalesce(json_extract(payload,'$.id'),seq)) FROM events WHERE run_id=?1 AND kind='tool'",
        [run_id],
        |row| row.get(0),
    )?;
    // An arm whose run never started (no turn, usage, result or tool call) measured nothing: its
    // counts are unknown, not zero.
    let started = turns.0.is_some() || usage.0 > 0 || result.0 > 0 || tool_calls > 0;
    let changed_files = store
        .run(run_id)?
        .and_then(|run| store.workspace(&run.workspace_id).ok().flatten())
        .and_then(|workspace| git::status(Path::new(&workspace.path)).ok())
        .map(|status| {
            status
                .staged
                .into_iter()
                .map(|change| change.path)
                .chain(status.unstaged.into_iter().map(|change| change.path))
                .chain(status.untracked)
                .chain(status.conflicted)
                .collect::<BTreeSet<_>>()
                .len() as i64
        });
    Ok(Metrics {
        input_tokens: exact(usage.1, usage.2),
        cached_input_tokens: exact(usage.3, usage.4),
        output_tokens: exact(usage.5, usage.6),
        reasoning_tokens: exact(usage.7, usage.8),
        cost_usd: cost,
        tool_calls: started.then_some(tool_calls),
        raw_bytes: started.then_some(result.0),
        transformed_bytes: started.then_some(result.1),
        mod_overhead_bytes: (started && !native_catalog).then_some(instruction_overhead.saturating_add(result.2)),
        duration_ms: turns
            .0
            .zip(turns.1)
            .map(|(start, end)| end.saturating_sub(start)),
        changed_files: changed_files.filter(|_| started),
        tests_passed: None,
        task_completed: store.run(run_id)?.map(|run| run.status == "completed"),
    })
}

fn recover_launch(store: &Store, experiment: &mut Experiment, index: usize) -> Result<()> {
    let Some(token) = experiment.arms[index].launch_token.as_deref() else {
        experiment.arms[index].state = "incomplete".into();
        experiment.arms[index].invalid_reason =
            Some("launch authority was not retained; the arm was not retried".into());
        experiment.state = "incomplete".into();
        return Ok(());
    };
    let found=store.conn.query_row(
        "SELECT id,workspace_id FROM runs WHERE json_extract(launch,'$.generic.mod_experiment.launch_token')=?1 OR json_extract(launch,'$.mod_experiment.launch_token')=?1 ORDER BY created_ms DESC LIMIT 1",
        [token],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))).optional()?;
    if let Some((run_id, workspace_id)) = found {
        let label = experiment.arms[index].label.clone();
        experiment.attach_run(
            &label,
            &format!("recovered:{token}"),
            &run_id,
            &workspace_id,
        )?;
    } else {
        experiment.arms[index].state = "incomplete".into();
        experiment.arms[index].invalid_reason =
            Some("launch outcome was uncertain after restart; the arm was not retried".into());
        experiment.state = "incomplete".into();
    }
    Ok(())
}

pub fn advance(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let _control = CONTROL.lock().map_err(|_| error("mod_experiment_changed", "comparison controller unavailable"))?;
    let id = bounded_text(p, "experiment_id", 128)?;
    let mut experiment = load(&d.store.lock().unwrap(), id)?;
    if matches!(
        experiment.state.as_str(),
        "completed" | "cancelled" | "incomplete"
    ) {
        return Ok(public(&experiment));
    }
    if let Some(index) = experiment
        .arms
        .iter()
        .position(|arm| arm.state == "launching")
    {
        recover_launch(&d.store.lock().unwrap(), &mut experiment, index)?;
        save(&d.store.lock().unwrap(), &experiment)?;
        if experiment.state == "incomplete" {
            return Ok(public(&experiment));
        }
    }
    if let Some(index) = experiment
        .arms
        .iter()
        .position(|arm| arm.state == "running")
    {
        let run_id = experiment.arms[index]
            .run_id
            .clone()
            .ok_or_else(|| error("invalid_mod_experiment", "running arm has no run"))?;
        let run = d.run(&run_id)?;
        if crate::daemon::ACTIVE.contains(&run.status.as_str()) {
            return Ok(public(&experiment));
        }
        let outcome = if run.status == "completed" {
            "completed"
        } else {
            "incomplete"
        };
        let observed = metrics(&d.store.lock().unwrap(), &run_id)?;
        let label = experiment.arms[index].label.clone();
        experiment.finish_arm(
            &label,
            &format!("settled:{}:{}:{}", run.id, run.process_generation, run.status),
            outcome,
            observed,
        )?;
        save(&d.store.lock().unwrap(), &experiment)?;
        if experiment.state == "incomplete" {
            return Ok(public(&experiment));
        }
    }
    if experiment.arms.iter().any(|arm| arm.state == "running") {
        return Ok(public(&experiment));
    }
    let Some(index) = experiment
        .arms
        .iter()
        .position(|arm| arm.state == "pending")
    else {
        if experiment.arms.iter().all(|arm| arm.state == "completed") {
            experiment.state = "completed".into();
        } else {
            experiment.state = "incomplete".into();
        }
        save(&d.store.lock().unwrap(), &experiment)?;
        return Ok(public(&experiment));
    };
    let token = uuid::Uuid::new_v4().simple().to_string();
    experiment.arms[index].state = "launching".into();
    experiment.arms[index].launch_token = Some(token.clone());
    experiment.state = "running".into();
    save(&d.store.lock().unwrap(), &experiment)?;
    let arm = experiment.arms[index].clone();
    let meta = json!({"experiment_id":experiment.id,"arm":arm.label,"launch_token":token,
        "config_fingerprint":experiment.config_fingerprint,"commit":experiment.route.commit,
        "fingerprints":arm.fingerprints});
    let mut launch = json!({"repo":experiment.route.repo,"target_ref":experiment.route.commit,
        "workspace_mode":"worktree","harness":experiment.route.harness,"prompt":experiment.route.prompt,
        "title":format!("Compare Mods · {}",arm.label),"profile_id":experiment.route.profile_id,
        "model":experiment.route.model,"effort":experiment.route.effort,
        "permission_mode":experiment.route.permission_mode,"mod_experiment":meta});
    if let Some(program) = &experiment.route.program {
        launch["program"] = json!(program);
        launch["args"] = json!(experiment.route.args);
    }
    let created = match d.create_task(&launch) {
        Ok(created) => created,
        Err(error) => {
            experiment.arms[index].state = "incomplete".into();
            experiment.arms[index].invalid_reason = Some(format!(
                "launch failed before a retained run: {}",
                crate::redact::redact(&error.to_string())
            ));
            experiment.state = "incomplete".into();
            save(&d.store.lock().unwrap(), &experiment)?;
            return Ok(public(&experiment));
        }
    };
    let created_run_id = created["run"]["id"].as_str().unwrap_or("");
    if d.run(created_run_id)?.harness_version != experiment.route.harness_version {
        let _ = d.interrupt(created_run_id);
        experiment.arms[index].state = "incomplete".into();
        experiment.arms[index].run_id = Some(created_run_id.into());
        experiment.arms[index].workspace_id =
            created["workspace"]["id"].as_str().map(str::to_string);
        experiment.arms[index].invalid_reason =
            Some("selected harness version changed after the comparison was frozen".into());
        experiment.state = "incomplete".into();
        save(&d.store.lock().unwrap(), &experiment)?;
        return Ok(public(&experiment));
    }
    experiment.attach_run(
        &arm.label,
        &format!("launch:{token}"),
        created_run_id,
        created["workspace"]["id"].as_str().unwrap_or(""),
    )?;
    save(&d.store.lock().unwrap(), &experiment)?;
    Ok(public(&experiment))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn experiment() -> Experiment {
        build(
            "cmp-1",
            1,
            FrozenRoute {
                repo: "/repo".into(),
                commit: "abc".into(),
                prompt: "Fix it".into(),
                harness: "codex-app".into(),
                harness_version: Some("codex 1".into()),
                profile_id: Some("personal".into()),
                model: Some("gpt-5.6-luna".into()),
                effort: Some("low".into()),
                permission_mode: Some("workspace-write".into()),
                context_limit: Some(64_000),
                program: None,
                args: vec![],
            },
            SelectedMods {
                trail: "trail-fp".into(),
                rtk: "rtk-fp".into(),
                style: Some("style-fp".into()),
                skills: None,
            },
        )
        .unwrap()
    }

    #[test]
    fn native_skills_are_frozen_in_every_arm_and_legacy_hash_bytes_stay_unchanged() {
        let old = experiment();
        let legacy = json!({"trail":"trail-fp","rtk":"rtk-fp","style":"style-fp"});
        let selected: SelectedMods = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(&selected).unwrap(), legacy);
        assert_eq!(config_fingerprint(&old.route, &selected).unwrap(), old.config_fingerprint);
        let selected: SelectedMods = serde_json::from_value(json!({"trail":"trail-fp","rtk":"rtk-fp","style":"style-fp","skills":"skill-fp"})).unwrap();
        let composed = build("with-skills", 2, old.route.clone(), selected).unwrap();
        assert_ne!(composed.config_fingerprint, old.config_fingerprint);
        for arm in &composed.arms {
            assert_eq!(arm.fingerprints.iter().filter(|pin| pin.as_str() == "skill-fp").count(), 1);
            assert!(arm.fingerprints.contains(&"style-fp".to_string()));
        }
        let serialized = serde_json::to_value(&composed).unwrap();
        let restored: Experiment = serde_json::from_value(serialized).unwrap();
        assert_eq!(restored.config_fingerprint, composed.config_fingerprint);
        assert!(restored.verify_frozen(&composed.config_fingerprint, &old.route.commit, &restored.arms[0].fingerprints).is_ok());
    }

    #[test]
    fn delayed_admission_requires_the_original_run_and_cancellation_revokes_it() {
        let mut e=experiment(); e.state="running".into();
        e.arms[0].state="launching".into();e.arms[0].launch_token=Some("token".into());
        let meta=json!({"arm":"baseline","config_fingerprint":e.config_fingerprint,"commit":e.route.commit,"fingerprints":e.arms[0].fingerprints,"launch_token":"token"});
        assert!(validate_launch_record(&e,&meta,None,None).is_ok());
        assert!(validate_launch_record(&e,&meta,None,Some("original")).is_err());
        assert!(validate_launch_record(&e,&meta,Some("original"),Some("original")).is_ok());
        e.arms[0].state="running".into(); e.arms[0].run_id=Some("original".into());
        assert!(validate_launch_record(&e,&meta,Some("original"),Some("original")).is_ok());
        assert!(validate_launch_record(&e,&meta,None,Some("original")).is_err());
        assert!(validate_launch_record(&e,&meta,Some("other"),Some("original")).is_err());
        e.cancel();
        assert!(validate_launch_record(&e,&meta,Some("original"),Some("original")).is_err());
    }

    #[test]
    fn four_arms_are_deterministic_and_hold_style_constant() {
        let a = experiment();
        let b = experiment();
        assert_eq!(a.config_fingerprint, b.config_fingerprint);
        assert_eq!(
            a.arms
                .iter()
                .map(|a| (
                    a.label.as_str(),
                    a.fingerprints
                        .iter()
                        .map(String::as_str)
                        .collect::<Vec<_>>()
                ))
                .collect::<Vec<_>>(),
            vec![
                ("baseline", vec!["style-fp"]),
                ("trail", vec!["trail-fp", "style-fp"]),
                ("rtk", vec!["rtk-fp", "style-fp"]),
                ("trail_rtk", vec!["trail-fp", "rtk-fp", "style-fp"]),
            ]
        );
    }

    #[test]
    fn duplicate_events_never_execute_or_finish_an_arm_twice() {
        let mut e = experiment();
        assert!(e.attach_run("baseline", "start-1", "r1", "w1").unwrap());
        assert!(!e.attach_run("baseline", "start-1", "r1", "w1").unwrap());
        assert!(e.attach_run("trail", "start-2", "r2", "w2").unwrap());
        assert!(e
            .finish_arm("baseline", "done-1", "completed", Metrics::default())
            .unwrap());
        assert!(!e
            .finish_arm("baseline", "done-1", "completed", Metrics::default())
            .unwrap());
        assert!(e.attach_run("baseline", "start-new", "r3", "w3").is_err());
        assert_ne!(e.arms[0].workspace_id, e.arms[1].workspace_id);
    }

    #[test]
    fn tampering_and_cancellation_are_retained_as_incomplete() {
        let mut e = experiment();
        assert!(e
            .verify_frozen(&e.config_fingerprint, "different", &e.arms[0].fingerprints)
            .is_err());
        e.invalidate("trail", "snapshot changed").unwrap();
        e.cancel();
        assert_eq!(e.arms[1].state, "invalid");
        assert_eq!(e.arms[2].state, "cancelled");
        assert_eq!(e.state, "cancelled");
    }

    #[test]
    fn report_keeps_unknowns_and_computes_factorial_interaction() {
        let mut e = experiment();
        for (n, (label, input)) in [
            ("baseline", 100),
            ("trail", 80),
            ("rtk", 70),
            ("trail_rtk", 40),
        ]
        .into_iter()
        .enumerate()
        {
            e.attach_run(label, &format!("s{n}"), &format!("r{n}"), &format!("w{n}"))
                .unwrap();
            e.finish_arm(
                label,
                &format!("d{n}"),
                "completed",
                Metrics {
                    input_tokens: Some(input),
                    cost_usd: Some(input as f64 / 1000.0),
                    ..Metrics::default()
                },
            )
            .unwrap();
        }
        let report = e.report();
        assert_eq!(report["sample_size"], 4);
        assert_eq!(report["paired_differences"][0]["trail_difference"], -20);
        assert_eq!(report["paired_differences"][0]["rtk_difference"], -30);
        assert_eq!(report["paired_differences"][0]["interaction"], -10);
        assert!(report["paired_differences"][1]["interaction"].is_null());
        assert_eq!(report["paired_differences"][10]["metric"], "cost_usd");
        assert_eq!(report["paired_differences"][10]["baseline"], 0.1);
        assert!(report["notice"]
            .as_str()
            .unwrap()
            .contains("does not establish causation"));
    }

    #[test]
    fn native_skill_catalog_overhead_is_unknown_instead_of_zero() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("state.sqlite")).unwrap();
        // Isolate the report projection from task admission; this is captured turn data.
        store.conn.pragma_update(None, "foreign_keys", false).unwrap();
        store.conn.execute("INSERT INTO turn_mods(turn_id,run_id,content) VALUES('turn','run',?1)",
            [json!({"added_bytes":17,"plan":{"decisions":[{"status":"selected","delivery":"native_skills"}]}}).to_string()]).unwrap();
        assert_eq!(metrics(&store, "run").unwrap().mod_overhead_bytes, None,
            "measured injected text excludes native catalog cost, so the total is unknown");
    }

    #[test]
    fn metrics_use_complete_learning_samples_not_the_retired_main_table() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("state.sqlite")).unwrap();
        store.conn.execute(
            "INSERT INTO auto_measurements(event_seq,observed_ms,task_id,run_id,harness,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens,cost_usd) VALUES(1,1,'task','run','opencode',999,999,999,999,999)",
            [],
        ).unwrap();
        store.learning_conn.execute(
            "INSERT INTO auto_measurements(event_seq,observed_ms,task_id,run_id,harness,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens,cost_usd) VALUES(2,2,'task','run','opencode',10,3,7,1,0.01)",
            [],
        ).unwrap();
        store.learning_conn.execute(
            "INSERT INTO auto_measurements(event_seq,observed_ms,task_id,run_id,harness,input_tokens,output_tokens,cached_input_tokens,reasoning_output_tokens,cost_usd) VALUES(3,3,'task','run','opencode',20,4,NULL,2,0.02)",
            [],
        ).unwrap();
        store.conn.execute(
            "INSERT INTO mod_raw_results(run_id,turn_id,call_id,harness,tool,command_json,stdout,stderr,exit_status,completed,interrupted,raw_sha256,disposition,transformed_bytes,retrieval_overhead_bytes,created_ms) VALUES('run','turn','call','opencode','bash','{}',X'61',X'',0,1,0,'hash','transformed',10,11,1)",
            [],
        ).unwrap();

        let measured = metrics(&store, "run").unwrap();
        assert_eq!(measured.input_tokens, Some(30));
        assert_eq!(measured.output_tokens, Some(7));
        assert_eq!(measured.reasoning_tokens, Some(3));
        assert!((measured.cost_usd.unwrap() - 0.03).abs() < 0.000001);
        assert_eq!(measured.mod_overhead_bytes, Some(11));
        assert_eq!(measured.cached_input_tokens, None,
            "one omitted cache observation keeps the comparison field unknown");
    }

    #[test]
    fn tool_calls_are_the_runs_tool_events_by_call_id_and_an_unstarted_run_measures_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("state.sqlite")).unwrap();
        let unstarted = metrics(&store, "run").unwrap();
        assert_eq!((unstarted.tool_calls, unstarted.raw_bytes, unstarted.transformed_bytes, unstarted.mod_overhead_bytes, unstarted.changed_files),
            (None, None, None, None, None), "a run that never started is unknown, not zero");
        for (id, payload) in [(1, r#"{"id":"call_a","name":"bash","summary":"[running]"}"#), (2, r#"{"id":"call_a","name":"bash","summary":"[completed]"}"#),
            (3, r#"{"id":"call_b","name":"read","summary":"[completed]"}"#)] {
            store.conn.execute("INSERT INTO events(seq,ts,run_id,kind,source,confidence,payload) VALUES(?1,1,'run','tool','harness','exact',?2)", rusqlite::params![id, payload]).unwrap();
        }
        store.conn.execute("INSERT INTO events(seq,ts,run_id,kind,source,confidence,payload) VALUES(4,1,'run','tool_result','harness','exact','{\"id\":\"call_a\"}')", []).unwrap();
        let measured = metrics(&store, "run").unwrap();
        assert_eq!(measured.tool_calls, Some(2));
        assert_eq!(measured.raw_bytes, Some(0));
    }
}
