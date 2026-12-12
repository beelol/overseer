//! Persistent owner-selected text bindings. Resolution uses only stored data.
use super::{
    advance, error, expect_revision,
    library::{self, Bundle},
};
use crate::{
    daemon::{now, Daemon},
    server,
    store::{Run, Store, Workspace},
};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::Arc,
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ModScope {
    AllAgents,
    Repository { repo_key: String },
    Watchers,
    Agent { run_id: String },
    Overseer,
}
impl ModScope {
    fn priority(&self) -> u8 {
        match self {
            Self::AllAgents => 0,
            Self::Repository { .. } => 1,
            Self::Watchers | Self::Overseer => 2,
            Self::Agent { .. } => 3,
        }
    }
    pub(super) fn matches(&self, c: &ModContext) -> bool {
        match self {
            Self::AllAgents => c.role == "agent",
            Self::Repository { repo_key } => {
                c.repo_key == *repo_key && matches!(c.role.as_str(), "agent" | "watcher")
            }
            Self::Watchers => c.role == "watcher",
            Self::Agent { run_id } => c.run_id == *run_id,
            Self::Overseer => c.role == "overseer",
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ModFilters {
    #[serde(default)]
    pub harnesses: Vec<String>,
    #[serde(default)]
    pub accounts: Vec<String>,
    #[serde(default)]
    pub models: Vec<String>,
    /// Which of the mod's skills this binding delivers, by skill name; empty means all of them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
}
impl ModFilters {
    fn normalize(&mut self) -> Result<()> {
        for values in [&mut self.harnesses, &mut self.accounts, &mut self.models, &mut self.skills] {
            if values.len() > 64
                || values
                    .iter()
                    .any(|v| v.is_empty() || v.len() > 512 || v.chars().any(char::is_control))
            {
                return Err(error(
                    "invalid_mod",
                    "filters need at most 64 nonempty exact identifiers of at most 512 bytes",
                ));
            }
            values.sort();
            values.dedup();
        }
        Ok(())
    }
    fn matches_route(&self, c: &ModContext) -> bool {
        fn matches(values: &[String], actual: Option<&str>) -> bool {
            values.is_empty() || actual.is_some_and(|a| values.iter().any(|v| v == a))
        }
        matches(&self.harnesses, Some(&c.harness))
            && matches(&self.accounts, c.account_id.as_deref())
    }
    fn matches(&self, c: &ModContext) -> bool {
        self.matches_route(c)
            && (self.models.is_empty() || c.model.as_ref().is_some_and(|m| self.models.contains(m)))
    }
    fn overlaps(&self, other: &Self) -> bool {
        fn overlaps(a: &[String], b: &[String]) -> bool {
            a.is_empty() || b.is_empty() || a.iter().any(|v| b.contains(v))
        }
        overlaps(&self.harnesses, &other.harnesses)
            && overlaps(&self.accounts, &other.accounts)
            && overlaps(&self.models, &other.models)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ModBindingInput {
    pub id: Option<String>,
    pub mod_id: String,
    pub version: String,
    pub fingerprint: String,
    pub scope: ModScope,
    pub enabled: bool,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub filters: ModFilters,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ModBinding {
    pub id: String,
    pub mod_id: String,
    pub version: String,
    pub fingerprint: String,
    pub scope: ModScope,
    pub enabled: bool,
    pub required: bool,
    pub locked: bool,
    pub filters: ModFilters,
    pub changed_ms: i64,
    pub actor: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct ModContext {
    pub run_id: String,
    pub role: String,
    pub repo_key: String,
    pub harness: String,
    pub harness_version: Option<String>,
    pub account_id: Option<String>,
    pub model: Option<String>,
    pub native_thread_exists: bool,
    /// Continuity can choose/rechoose this route's model after turn admission.
    pub local_model_selection: bool,
}
#[derive(Clone, Debug, Serialize)]
pub struct ModDecision {
    pub binding_id: String,
    pub mod_id: String,
    pub fingerprint: String,
    pub status: &'static str,
    pub reason: &'static str,
    pub required: bool,
    pub delivery: &'static str,
    pub activation: &'static str,
    pub children: &'static str,
    /// The skill pieces this agent gets from the mod (`pieces.rs`), by name.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct ModPlan {
    pub revision: i64,
    pub versions: Vec<Value>,
    pub execution_order: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_provider: Option<Value>,
    pub rules_text: String,
    pub style_text: String,
    pub decisions: Vec<ModDecision>,
    /// Whether the run's own harness settings (its built-in mod) load, and how "off" reaches the
    /// launch. Present for every harness that has a built-in; adapters read only `off_route`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_settings: Option<Value>,
    /// Mods v2 hook mods selected for this turn, each with its pinned steps (an additive slot;
    /// absent when empty, so plans without hook mods keep their exact fingerprints).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hooks: Vec<Value>,
}

/// Every binding resolution sees: the stored ones plus each built-in mod's default that the
/// owner has not changed (on for all agents, off for Overseer's session).
pub fn effective(store: &Store) -> Result<Vec<ModBinding>> {
    Ok(super::builtin::effective(stored(store)?, &super::library::versions(store)?))
}
/// A built-in default binding keeps its mod and scope; only on/off, lock and filters change.
/// Your own settings are read by the harness, never delivered, so they cannot be "required".
fn builtin_default_unchanged(input: &ModBindingInput) -> Result<()> {
    if super::builtin::is_builtin_id(&input.mod_id) && input.required {
        return Err(error("builtin_default", "A built-in mod for your own settings cannot be required"));
    }
    if let Some(default) = input.id.as_deref().and_then(super::builtin::default_binding) {
        if default.mod_id != input.mod_id || default.scope != input.scope {
            return Err(error("builtin_default", "A built-in mod's default binding keeps its mod and scope"));
        }
    }
    Ok(())
}
pub fn stored(store: &Store) -> Result<Vec<ModBinding>> {
    let mut stmt = store
        .conn
        .prepare("SELECT content FROM mod_bindings ORDER BY id")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|r| Ok(serde_json::from_str(&r?)?)).collect()
}

/// Callers already holding Store must use this form, never Daemon::run_role.
pub fn context_from_store(store: &Store, run: &Run, workspace: &Workspace) -> Result<ModContext> {
    let role: Option<String> = store
        .conn
        .query_row(
            "SELECT role FROM run_roles WHERE run_id=?1",
            [&run.id],
            |r| r.get(0),
        )
        .optional()?;
    let mut role = role.unwrap_or_else(|| {
        if run.parent_run_id.is_some() {
            "child".into()
        } else {
            "agent".into()
        }
    });
    // An existing ordinary agent may be assigned to a watch without a run_roles
    // mutation. This is a Mods selector only; it changes no tool/auth role. It
    // returns to the agents scope after its last active watch ends.
    if role == "agent" {
        let watching: bool = store.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM watches WHERE watcher=?1 AND ended_ms IS NULL)",
            [&run.id],
            |r| r.get(0),
        )?;
        if watching {
            role = "watcher".into();
        }
    }
    let account_id = run
        .profile_id
        .as_deref()
        .map(|id| store.auto_account_pool_id(id))
        .transpose()?
        .flatten();
    Ok(ModContext {
        run_id: run.id.clone(),
        role,
        repo_key: workspace.common_dir.clone(),
        harness: run.harness.clone(),
        harness_version: run.harness_version.clone(),
        account_id,
        model: run.model.clone(),
        native_thread_exists: run.native_id.is_some(),
        local_model_selection: crate::continuity::is_local(run),
    })
}
pub(super) fn context(store: &Store, id: &str) -> Result<ModContext> {
    let run = store
        .run(id)?
        .ok_or_else(|| error("invalid_mod", "unknown run target"))?;
    let ws = store
        .workspace(&run.workspace_id)?
        .ok_or_else(|| error("invalid_mod", "unknown workspace target"))?;
    context_from_store(store, &run, &ws)
}

/// A prose style: a schema 1 `[style]` or a schema 2 recipe adding text in the style slot.
pub(crate) fn is_style(v: &Bundle) -> bool {
    v.manifest.style.is_some() || super::hooks::is_style(v)
}
fn version<'a>(versions: &'a [Bundle], binding: &ModBinding) -> Result<&'a Bundle> {
    versions
        .iter()
        .find(|v| {
            v.manifest.id == binding.mod_id
                && v.manifest.version == binding.version
                && v.fingerprint == binding.fingerprint
        })
        .ok_or_else(|| {
            error(
                "mod_changed",
                "binding's pinned mod version is not installed",
            )
        })
}

pub fn resolve(
    versions: &[Bundle],
    bindings: &[ModBinding],
    c: &ModContext,
    revision: i64,
) -> Result<ModPlan> {
    let mut plan = resolve_inner(versions, bindings, c, revision)?;
    if !c.local_model_selection {
        return Ok(plan);
    }
    // This is qualification only, never model discovery or a changed security role.
    // Exact filters partition possible future models into declared ids plus one
    // unknown-model class. Reuse the same owner off/locked/style precedence.
    let known = |b: &&ModBinding| b.scope.matches(c) && b.filters.matches_route(c);
    let order = |a: &ModBinding, b: &ModBinding| {
        a.scope
            .priority()
            .cmp(&b.scope.priority())
            .then(a.id.cmp(&b.id))
    };
    let possible: Vec<_> = bindings
        .iter()
        .filter(known)
        .filter(|b| b.enabled && b.required)
        .filter(|b| {
            !bindings.iter().filter(known).any(|off| {
                off.mod_id == b.mod_id
                    && !off.enabled
                    && off.filters.models.is_empty()
                    && if off.locked {
                        !b.locked || order(off, b).is_le()
                    } else {
                        !b.locked && order(off, b).is_ge()
                    }
            })
        })
        .collect();
    if possible.is_empty() {
        return Ok(plan);
    }
    const MAX_DECLARED_MODELS: usize = 64;
    let mut models = BTreeSet::new();
    'scan: for b in bindings.iter().filter(known) {
        for m in &b.filters.models {
            models.insert(m.clone());
            if models.len() > MAX_DECLARED_MODELS {
                break 'scan;
            }
        }
    }
    let mut uncertain = BTreeSet::new();
    let mut reason = "Required applicability may change after local model selection; local text delivery is unqualified";
    if models.len() > MAX_DECLARED_MODELS {
        uncertain.extend(possible.iter().map(|b| b.id.as_str()));
        reason = "Local applicability exceeds 64 declared model candidates; narrow the model filters or disable required local bindings";
    } else {
        for model in std::iter::once(None).chain(models.into_iter().map(Some)) {
            let mut candidate = c.clone();
            candidate.model = model;
            candidate.local_model_selection = false;
            match resolve_inner(versions, bindings, &candidate, revision) {
                Ok(future) => {
                    for d in future
                        .decisions
                        .iter()
                        .filter(|d| d.required && d.status == "selected")
                    {
                        if let Some(b) = possible.iter().find(|b| b.id == d.binding_id) {
                            if !plan.decisions.iter().any(|now| {
                                now.binding_id == d.binding_id && now.status == "selected"
                            }) {
                                uncertain.insert(b.id.as_str());
                            }
                        }
                    }
                }
                Err(_) => {
                    // A future style conflict is not proof of non-applicability.
                    uncertain.extend(possible.iter().map(|b| b.id.as_str()));
                }
            }
        }
    }
    for d in &mut plan.decisions {
        if uncertain.contains(d.binding_id.as_str()) {
            d.status = "unqualified";
            d.reason = reason;
            d.delivery = "unsupported";
        }
    }
    Ok(plan)
}

fn resolve_inner(
    versions: &[Bundle],
    bindings: &[ModBinding],
    c: &ModContext,
    revision: i64,
) -> Result<ModPlan> {
    let mut candidates: BTreeMap<&str, Vec<&ModBinding>> = BTreeMap::new();
    let mut decisions = Vec::new();
    for b in bindings {
        let (status, reason) = if !b.scope.matches(c) {
            ("not_in_scope", "This binding targets another scope")
        } else if !b.filters.matches(c) {
            (
                "filtered",
                "The exact harness, account or model filter does not match",
            )
        } else {
            candidates.entry(&b.mod_id).or_default().push(b);
            ("overridden", "A narrower binding takes precedence")
        };
        decisions.push(ModDecision {
            binding_id: b.id.clone(),
            mod_id: b.mod_id.clone(),
            fingerprint: b.fingerprint.clone(),
            status,
            reason,
            required: b.required,
            delivery: "unsupported",
            activation: "next_turn",
            children: "unknown",
            skills: vec![],
        });
    }
    let mut selected = Vec::new();
    for bindings in candidates.values_mut() {
        bindings.sort_by(|a, b| {
            a.scope
                .priority()
                .cmp(&b.scope.priority())
                .then(a.id.cmp(&b.id))
        });
        let winner = bindings
            .iter()
            .find(|b| b.locked)
            .copied()
            .unwrap_or_else(|| *bindings.last().unwrap());
        let decision = decisions
            .iter_mut()
            .find(|d| d.binding_id == winner.id)
            .unwrap();
        if winner.enabled {
            decision.status = "selected";
            decision.reason = if winner.locked {
                "The owner's locked binding holds"
            } else {
                "The most specific matching binding is enabled"
            };
            // A switch never stops the owner chatting: an optional binding whose pinned
            // version is gone follows the mod's current version, or sits out this turn.
            match version(versions, winner) {
                Ok(v) => selected.push((winner, v)),
                Err(e) if winner.required => return Err(e),
                Err(_) => match versions.iter().rev().find(|v| v.manifest.id == winner.mod_id) {
                    Some(v) => {
                        decision.fingerprint = v.fingerprint.clone();
                        decision.reason = "The pinned version was replaced; the mod's current version applies";
                        selected.push((winner, v));
                    }
                    None => {
                        decision.status = "unavailable";
                        decision.reason = "The mod is not installed; this turn runs without it";
                    }
                },
            }
        } else {
            decision.status = "disabled";
            decision.reason = if winner.locked {
                "The owner's locked off binding holds"
            } else {
                "The most specific matching binding is off"
            };
        }
    }
    selected.sort_by(|(a, _), (b, _)| {
        a.scope
            .priority()
            .cmp(&b.scope.priority())
            .then(a.mod_id.cmp(&b.mod_id))
            .then(a.id.cmp(&b.id))
    });
    let style_priority = selected
        .iter()
        .filter(|(_, v)| is_style(v))
        .map(|(b, _)| b.scope.priority())
        .max();
    let locked_styles: Vec<_> = selected
        .iter()
        .filter(|(b, v)| b.locked && is_style(v))
        .collect();
    let locked_style_holds = !locked_styles.is_empty();
    let style_candidates: Vec<_> = if locked_style_holds {
        locked_styles
    } else {
        selected
            .iter()
            .filter(|(b, v)| {
                is_style(v) && Some(b.scope.priority()) == style_priority
            })
            .collect()
    };
    if style_candidates.len() > 1 {
        return Err(error(
            "style_conflict",
            format!(
                "Styles conflict: {}",
                style_candidates
                    .iter()
                    .map(|(b, _)| b.mod_id.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        ));
    }
    let mut rules = Vec::new();
    let mut style_text = String::new();
    let mut context_provider = None;
    let mut public = Vec::new();
    let context_count = selected
        .iter()
        .filter(|(_, version)| version.manifest.context.is_some() || super::build::text_step(version).is_some())
        .count();
    if context_count > 1 {
        return Err(error(
            "context_conflict",
            "Only one context provider may be active for a turn",
        ));
    }
    let program_count = selected.iter().filter(|(_, version)| library::result_program(version).is_some()).count();
    if program_count > 1 {
        return Err(error("program_conflict", "Only one result transformer may be active for a turn"));
    }
    let mut hooks = Vec::new();
    for (b, v) in &selected {
        if v.manifest.schema_version >= 2 && v.manifest.hooks.is_some() {
            let decision = decisions.iter_mut().find(|d| d.binding_id == b.id).unwrap();
            match super::hooks::plan_entry(&b.id, v) {
                Ok(entry) => {
                    let text = super::hooks::plan_text(&entry, &c.harness, !c.native_thread_exists);
                    let style_used = style_candidates.iter().any(|(chosen, _)| chosen.id == b.id);
                    if style_used {
                        style_text = super::hooks::plan_style(&entry, &c.harness, !c.native_thread_exists);
                    } else if super::hooks::is_style(v) && text.is_empty() {
                        // Another style applies this turn; this one sits out, as schema 1 styles do.
                        decision.status = "overridden";
                        decision.reason = if locked_style_holds { "The owner's locked style holds" } else { "A more specific style takes precedence" };
                        continue;
                    }
                    decision.reason = "The mod's hook steps run at their lifecycle moments this turn";
                    // A recipe that adds text is delivered exactly like rules text (system prompt or
                    // message); delivery then names that channel. Otherwise it is "hooks".
                    if text.is_empty() && !style_used {
                        decision.delivery = "hooks";
                    }
                    // A recipe's turn program whose text joins the turn (schema 3, R7): the turn's
                    // one context provider, run with its build and the workspace snapshot.
                    if super::build::text_step(v).is_some() {
                        if !c.local_model_selection && c.role != "child" && matches!(c.harness.as_str(),
                            "generic" | "claude" | "codex" | "codex-app" | "opencode" | "opencode-serve" | "gemini") {
                            decision.reason = "The pinned program supplies context from this turn's private workspace snapshot";
                            decision.delivery = "per_turn_context";
                            decision.children = "parent_turn";
                            context_provider = Some(serde_json::json!({
                                "binding_id": b.id, "mod_id": v.manifest.id, "version": v.manifest.version,
                                "fingerprint": v.fingerprint, "recipe": "run_text",
                                "permission_profile": if v.manifest.permissions.as_ref().and_then(|p| p.workspace.as_deref()) == Some("snapshot") { "workspace_snapshot" } else { "none" },
                            }));
                        } else if text.is_empty() {
                            decision.status = "unsupported_context";
                            decision.reason = "The isolated workspace-snapshot context adapter is unavailable for this route";
                            decision.delivery = "unsupported";
                            continue;
                        }
                    }
                    // A recipe's tool-result program (schema 3): the qualified native result adapter.
                    if library::result_program(v).is_some() {
                        if super::transform::result_adapter(c) {
                            decision.reason = "The qualified native result adapter applies after supported tool calls";
                            decision.delivery = "native_result_transform";
                            // Claude Code's settings hooks may also run for a subagent's tools: unproved.
                            decision.children = if c.harness == "claude" { "unknown" } else { "no" };
                        } else if text.is_empty() {
                            decision.status = "unsupported_program";
                            decision.reason = super::transform::result_gap(c);
                            decision.delivery = "unsupported";
                            continue;
                        }
                    }
                    // A recipe's `add_skills` (schema 3): delivered through the native skills route.
                    let chosen = super::pieces::chosen(v, &b.filters.skills);
                    if super::skills::skill_files(v).is_some() && !chosen.is_empty() {
                        if super::skills::qualified(v, c) {
                            decision.reason = "The reviewed pinned skills load on demand from a private native catalog";
                            decision.delivery = "native_skills";
                            decision.children = "unknown";
                            decision.skills = chosen;
                        } else {
                            decision.status = "unsupported_skills";
                            decision.reason = "Native on-demand skill delivery is not yet qualified for this route or bundle; no skill body was injected";
                            decision.delivery = "unsupported";
                            continue;
                        }
                    }
                    rules.extend(text);
                    hooks.push(entry);
                    public.push(v.public());
                }
                // A hook mod that cannot form its steps sits out the turn; it never blocks it.
                Err(_) if !b.required => {
                    decision.status = "unavailable";
                    decision.reason = "The mod's pinned hook files are unavailable; this turn runs without it";
                }
                Err(e) => return Err(e),
            }
            continue;
        }
        if v.manifest.skills.is_some() {
            let decision = decisions.iter_mut().find(|d| d.binding_id == b.id).unwrap();
            let chosen = super::pieces::chosen(v, &b.filters.skills);
            if chosen.is_empty() {
                decision.status = "filtered";
                decision.reason = "None of the binding's chosen skills is in this mod";
            } else if super::skills::qualified(v, c) {
                decision.reason = "The reviewed pinned skills load on demand from a private native catalog";
                decision.delivery = "native_skills";
                decision.children = "unknown";
                decision.skills = chosen;
                public.push(v.public());
            } else {
                decision.status = "unsupported_skills";
                decision.reason = "Native on-demand skill delivery is not yet qualified for this route or bundle; no skill body was injected";
                decision.delivery = "unsupported";
            }
            continue;
        }
        if let Some(context) = &v.manifest.context {
            let decision = decisions.iter_mut().find(|d| d.binding_id == b.id).unwrap();
            if !c.local_model_selection
                && c.role != "child"
                && matches!(
                    c.harness.as_str(),
                    "generic" | "claude" | "codex" | "codex-app" | "opencode" | "opencode-serve" | "gemini"
                )
            {
                decision.reason = "The pinned provider supplies context from this turn's private workspace snapshot";
                decision.delivery = "per_turn_context";
                decision.children = "parent_turn";
                context_provider = Some(serde_json::json!({
                    "binding_id": b.id,
                    "mod_id": v.manifest.id,
                    "version": v.manifest.version,
                    "fingerprint": v.fingerprint,
                    "recipe": context.recipe,
                    "permission_profile": context.permission_profile,
                }));
                public.push(v.public());
            } else {
                decision.status = "unsupported_context";
                decision.reason = "The isolated workspace-snapshot context adapter is unavailable for this route";
                decision.delivery = "unsupported";
            }
            continue;
        }
        if library::result_program(v).is_some() && v.manifest.hooks.is_none() {
            let decision = decisions.iter_mut().find(|d| d.binding_id == b.id).unwrap();
            if super::transform::result_adapter(c) {
                decision.reason = "The qualified native result adapter applies after supported tool calls";
                decision.delivery = "native_result_transform";
                // Claude Code's settings hooks may also run for a subagent's tools: unproved.
                decision.children = if c.harness == "claude" { "unknown" } else { "no" };
                public.push(v.public());
            } else {
                decision.status = "unsupported_program";
                decision.reason = super::transform::result_gap(c);
                decision.delivery = "unsupported";
            }
            continue;
        }
        let rules_used = if let Some(r) = &v.manifest.rules {
            for path in &r.files {
                rules.push(
                    v.files
                        .get(path)
                        .ok_or_else(|| error("mod_changed", "pinned rule text is missing"))?
                        .clone(),
                );
            }
            !r.files.is_empty()
        } else {
            false
        };
        let style_used = style_candidates.iter().any(|(chosen, _)| chosen.id == b.id);
        if style_used {
            style_text = v
                .files
                .get(&v.manifest.style.as_ref().unwrap().file)
                .ok_or_else(|| error("mod_changed", "pinned style text is missing"))?
                .clone();
        }
        if rules_used || style_used {
            public.push(v.public());
        }
        if !style_used && v.manifest.style.is_some() {
            let decision = decisions.iter_mut().find(|d| d.binding_id == b.id).unwrap();
            decision.reason = if locked_style_holds && rules_used {
                "Rules selected; the owner's locked style holds"
            } else if locked_style_holds {
                "The owner's locked style holds"
            } else if rules_used {
                "Rules selected; a more specific style takes precedence"
            } else {
                "A more specific style takes precedence"
            };
            if !rules_used {
                decision.status = "overridden";
            }
        }
    }
    let user_settings = user_settings(versions, &mut decisions, c);
    // Your own settings (the built-ins) are listed after the mods you installed.
    decisions.sort_by(|a, b| {
        super::builtin::is_builtin_id(&a.mod_id)
            .cmp(&super::builtin::is_builtin_id(&b.mod_id))
            .then(a.binding_id.cmp(&b.binding_id))
    });
    let mut execution_order = Vec::new();
    if context_provider.is_some() {
        execution_order.push("context_before_turn".into());
    }
    if decisions.iter().any(|d| d.status == "selected" && d.delivery == "native_skills") {
        execution_order.push("native_skills_at_launch".into());
    }
    if !rules.is_empty() || !style_text.is_empty() {
        execution_order.push("guidance_before_turn".into());
    }
    if !hooks.is_empty() {
        execution_order.push("hooks_at_lifecycle".into());
    }
    if decisions.iter().any(|decision| decision.status == "selected" && decision.delivery == "native_result_transform") {
        execution_order.push("results_before_next_input".into());
    }
    Ok(ModPlan {
        revision,
        versions: public,
        execution_order,
        context_provider,
        rules_text: rules.join("\n\n"),
        style_text,
        decisions,
        user_settings,
        hooks,
    })
}

/// The built-in harness-settings mods (mods RFC). A built-in for another harness is
/// marked as such; the run harness's own built-in says whether your settings load and, when off,
/// the exact launch switch or why this transport cannot apply it. No other mod changes this.
fn user_settings(versions: &[Bundle], decisions: &mut [ModDecision], c: &ModContext) -> Option<Value> {
    use super::builtin::{self, Off};
    let builtin_of = |d: &ModDecision| {
        versions
            .iter()
            .find(|v| v.manifest.id == d.mod_id && v.fingerprint == d.fingerprint)
            .and_then(builtin::of)
    };
    let own = builtin::for_harness(&c.harness);
    for d in decisions.iter_mut() {
        let Some(spec) = builtin_of(d) else { continue };
        if own.is_none_or(|own| own.id != spec.id) && matches!(d.status, "selected" | "disabled") {
            d.status = "not_for_harness";
            d.reason = spec.other_harness;
            d.delivery = "unsupported";
        }
    }
    let spec = own?;
    let base = json!({"mod_id":spec.id,"name":spec.name,"harness":c.harness});
    let row = |enabled: bool, binding: Option<&str>, applied: bool, off_route: Option<&str>, reason: &str| {
        let mut row = base.clone();
        row["enabled"] = json!(enabled);
        row["binding_id"] = json!(binding);
        row["applied"] = json!(applied);
        row["off_route"] = json!(off_route);
        row["reason"] = json!(reason);
        row
    };
    let Some(d) = decisions
        .iter_mut()
        .find(|d| d.mod_id == spec.id && matches!(d.status, "selected" | "disabled"))
    else {
        return Some(row(true, None, true, None,
            "No binding reaches this agent, so the harness loads its own settings as the plain CLI would"));
    };
    if d.status == "selected" {
        d.reason = "The harness's own settings load in place, as in the plain CLI; Overseer never copies or writes them";
        d.delivery = "user_settings";
        return Some(row(true, Some(&d.binding_id), true, None, d.reason));
    }
    match builtin::off_route(&c.harness) {
        Off::ClaudeProjectLocal => {
            d.reason = "Off: Claude Code loads project and local settings only";
            d.delivery = "user_settings_excluded";
            Some(row(false, Some(&d.binding_id), true, Some(builtin::CLAUDE_OFF), d.reason))
        }
        Off::CodexSettingsHome => {
            d.reason = "Off: Codex runs on a home holding only your login and sessions; ~/.agents/skills still loads";
            d.delivery = "user_settings_excluded";
            Some(row(false, Some(&d.binding_id), true, Some(builtin::CODEX_OFF), d.reason))
        }
        Off::NotApplied(reason) => {
            d.reason = reason;
            d.delivery = "unsupported";
            Some(row(false, Some(&d.binding_id), false, None, reason))
        }
    }
}

fn scope_overlaps(store: &Store, a: &ModScope, b: &ModScope) -> Result<bool> {
    use ModScope::*;
    Ok(match (a, b) {
        (Agent { run_id: a }, Agent { run_id: b }) => a == b,
        (Agent { run_id }, other) | (other, Agent { run_id }) => {
            other.matches(&context(store, run_id)?)
        }
        (Repository { repo_key: a }, Repository { repo_key: b }) => a == b,
        (AllAgents, Watchers | Overseer) | (Watchers | Overseer, AllAgents) => false,
        (Overseer, Repository { .. } | Watchers) | (Repository { .. } | Watchers, Overseer) => {
            false
        }
        _ => true,
    })
}
fn validate_set(
    store: &Store,
    versions: &[Bundle],
    previous: &[ModBinding],
    new: &ModBinding,
) -> Result<()> {
    let v = version(versions, new)?;
    if let ModScope::Agent { run_id } = &new.scope {
        context(store, run_id)?;
    }
    for old in previous.iter().filter(|b| b.id != new.id) {
        if !scope_overlaps(store, &old.scope, &new.scope)? || !old.filters.overlaps(&new.filters) {
            continue;
        }
        if old.mod_id == new.mod_id {
            if old.locked && old.scope.priority() <= new.scope.priority() {
                return Err(error(
                    "binding_locked",
                    format!(
                        "Locked binding {} must be unlocked by the owner first",
                        old.id
                    ),
                ));
            }
            if new.locked && new.scope.priority() <= old.scope.priority() {
                return Err(error(
                    "binding_locked",
                    "Remove narrower overlapping bindings before locking this parent",
                ));
            }
            if old.scope.priority() == new.scope.priority() {
                return Err(error("binding_conflict", "Overlapping bindings for the same mod at the same scope priority need an explicit binding-id update"));
            }
        }
        if old.enabled
            && new.enabled
            && is_style(v)
            && is_style(version(versions, old)?)
            && (old.scope.priority() == new.scope.priority() || old.locked || new.locked)
        {
            return Err(error(
                "style_conflict",
                format!("Styles conflict: {}, {}", old.mod_id, new.mod_id),
            ));
        }
    }
    Ok(())
}

fn owner_only() -> Result<()> {
    if server::actor().is_some() {
        return Err(error(
            "mac_only",
            "Mod bindings are changed by the local owner",
        ));
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SetRequest {
    binding: ModBindingInput,
    expected_revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UnsetRequest {
    binding_id: String,
    expected_revision: i64,
}

pub fn set(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    owner_only()?;
    set_as(d, p, "owner", None)
}

pub(crate) fn governed_set(d: &Arc<Daemon>, p: &Value, proposal: &str) -> Result<Value> {
    set_as(d, p, "overseer", Some(proposal))
}

fn set_as(d: &Arc<Daemon>, p: &Value, actor: &str, proposal: Option<&str>) -> Result<Value> {
    if let Some(kind) = p["binding"]["scope"]["kind"].as_str() {
        if !["all_agents", "repository", "watchers", "agent", "overseer"].contains(&kind) {
            return Err(error(
                "unsupported_scope",
                "This mod scope is not supported",
            ));
        }
    }
    let mut request: SetRequest = serde_json::from_value(p.clone())
        .map_err(|e| error("invalid_mod", format!("invalid binding: {e}")))?;
    request.binding.filters.normalize()?;
    if let ModScope::Repository { repo_key } = &mut request.binding.scope {
        if !Path::new(&*repo_key).is_absolute() {
            return Err(error(
                "invalid_mod",
                "repository key must be an absolute Git common directory",
            ));
        }
        *repo_key = std::fs::canonicalize(&*repo_key)?
            .to_string_lossy()
            .into_owned();
    }
    let (result, event) = {
        let store = d.store.lock().unwrap();
        expect_revision(
            &store,
            &json!({"expected_revision":request.expected_revision}),
        )?;
        let previous = effective(&store)?;
        if let Some(id) = &request.binding.id {
            if !previous.iter().any(|b| b.id == *id) {
                return Err(error("invalid_mod", "unknown binding id"));
            }
        }
        builtin_default_unchanged(&request.binding)?;
        let i = request.binding;
        if proposal.is_some() && i.locked {
            return Err(error("owner_only", "Only manual owner management can create a locked binding"));
        }
        if proposal.is_some() && i.id.as_ref().and_then(|id| previous.iter().find(|old| old.id == *id)).is_some_and(|old| old.locked) {
            return Err(error("binding_locked", "A locked binding must be changed by the owner"));
        }
        let binding = ModBinding {
            id: i
                .id
                .unwrap_or_else(|| format!("mb-{}", uuid::Uuid::new_v4().simple())),
            mod_id: i.mod_id,
            version: i.version,
            fingerprint: i.fingerprint,
            scope: i.scope,
            enabled: i.enabled,
            required: i.required,
            locked: i.locked,
            filters: i.filters,
            changed_ms: now(),
            actor: actor.into(),
        };
        let versions = library::resolvable(&store)?;
        if proposal.is_some() && library::result_program(version(&versions, &binding)?).is_some() {
            return Err(error("owner_only", "Overseer can steer bindings only for installed text Mods"));
        }
        validate_set(&store, &versions, &previous, &binding)?;
        let tx = store.conn.unchecked_transaction()?;
        tx.execute("INSERT INTO mod_bindings(id,content) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET content=excluded.content", params![binding.id,serde_json::to_string(&binding)?])?;
        let revision = advance(&store)?;
        let event = store.insert_event(
            now(),
            None,
            None,
            "mods_changed",
            actor,
            "exact",
            &json!({"operation":"bind","binding":binding,"revision":revision}),
        )?;
        let result = json!({"binding":binding,"revision":revision});
        library::value_receipt(&tx, proposal, &result)?;
        tx.commit()?;
        (result, event)
    };
    let _ = d.events.send(event);
    Ok(result)
}
pub fn unset(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    owner_only()?;
    unset_as(d, p, "owner", None)
}

pub(crate) fn governed_unset(d: &Arc<Daemon>, p: &Value, proposal: &str) -> Result<Value> {
    unset_as(d, p, "overseer", Some(proposal))
}

fn unset_as(d: &Arc<Daemon>, p: &Value, actor: &str, proposal: Option<&str>) -> Result<Value> {
    let request: UnsetRequest = serde_json::from_value(p.clone())
        .map_err(|e| error("invalid_mod", format!("invalid unbind: {e}")))?;
    let (result, event) = {
        let store = d.store.lock().unwrap();
        expect_revision(
            &store,
            &json!({"expected_revision":request.expected_revision}),
        )?;
        let bindings = stored(&store)?;
        let binding = bindings.iter().find(|b| b.id == request.binding_id)
            .ok_or_else(|| if super::builtin::default_binding(&request.binding_id).is_some() {
                error("builtin_default", "This is a built-in mod's default; turn it on or off instead")
            } else { error("invalid_mod", "unknown binding id") })?;
        if proposal.is_some() && binding.locked {
            return Err(error("binding_locked", "A locked binding must be changed by the owner"));
        }
        if proposal.is_some() && library::result_program(version(&library::resolvable(&store)?, binding)?).is_some() {
            return Err(error("owner_only", "Overseer can steer bindings only for installed text Mods"));
        }
        let tx = store.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM mod_bindings WHERE id=?1",
            [&request.binding_id],
        )?;
        let revision = advance(&store)?;
        let event = store.insert_event(
            now(),
            None,
            None,
            "mods_changed",
            actor,
            "exact",
            &json!({"operation":"unbind","binding_id":request.binding_id,"revision":revision}),
        )?;
        let result = json!({"revision":revision});
        library::value_receipt(&tx, proposal, &result)?;
        tx.commit()?;
        (result, event)
    };
    let _ = d.events.send(event);
    Ok(result)
}

/// Freeze the same checks that execution repeats after the owner acts.
pub(crate) fn review_governed(d: &Daemon, p: &Value, operation: &str) -> Result<Value> {
    let store = d.store.lock().unwrap();
    expect_revision(&store, p)?;
    match operation {
        "bind" => {
            let mut request: SetRequest = serde_json::from_value(p.clone())
                .map_err(|e| error("invalid_mod", format!("invalid binding: {e}")))?;
            request.binding.filters.normalize()?;
            if let ModScope::Repository { repo_key } = &mut request.binding.scope {
                if !Path::new(&*repo_key).is_absolute() {
                    return Err(error("invalid_mod", "repository key must be an absolute Git common directory"));
                }
                *repo_key = std::fs::canonicalize(&*repo_key)?.to_string_lossy().into_owned();
            }
            if request.binding.locked {
                return Err(error("owner_only", "Only manual owner management can create a locked binding"));
            }
            let previous = effective(&store)?;
            builtin_default_unchanged(&request.binding)?;
            if let Some(id) = &request.binding.id {
                let old = previous.iter().find(|binding| binding.id == *id)
                    .ok_or_else(|| error("invalid_mod", "unknown binding id"))?;
                if old.locked {
                    return Err(error("binding_locked", "A locked binding must be changed by the owner"));
                }
            }
            let expected_revision = request.expected_revision;
            let i = request.binding;
            let binding = ModBinding { id:i.id.unwrap_or_else(|| format!("review-{}", uuid::Uuid::new_v4().simple())), mod_id:i.mod_id,
                version:i.version, fingerprint:i.fingerprint, scope:i.scope, enabled:i.enabled,
                required:i.required, locked:false, filters:i.filters, changed_ms:now(), actor:"overseer".into() };
            let versions = library::resolvable(&store)?;
            if library::result_program(version(&versions, &binding)?).is_some() {
                return Err(error("owner_only", "Overseer can steer bindings only for installed text Mods"));
            }
            validate_set(&store, &versions, &previous, &binding)?;
            Ok(json!({"binding":binding,"revision":expected_revision}))
        }
        "unbind" => {
            let request: UnsetRequest = serde_json::from_value(p.clone())
                .map_err(|e| error("invalid_mod", format!("invalid unbind: {e}")))?;
            let binding = stored(&store)?.into_iter().find(|binding| binding.id == request.binding_id)
                .ok_or_else(|| error("invalid_mod", "unknown binding id"))?;
            if binding.locked {
                return Err(error("binding_locked", "A locked binding must be changed by the owner"));
            }
            if library::result_program(version(&library::resolvable(&store)?, &binding)?).is_some() {
                return Err(error("owner_only", "Overseer can steer bindings only for installed text Mods"));
            }
            Ok(json!({"binding":binding,"revision":request.expected_revision}))
        }
        _ => Err(error("invalid_mod", "Unknown binding operation")),
    }
}
pub fn why(d: &Daemon, p: &Value) -> Result<Value> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Request {
        run_id: String,
    }
    let request: Request = serde_json::from_value(p.clone())
        .map_err(|e| error("invalid_mod", format!("invalid run target: {e}")))?;
    super::delivery::applied(d, &request.run_id)
}

#[cfg(test)]
mod composition_tests {
    //! Deterministic composition of independent Mod slots into one turn plan
    //! (AC-300). `resolve` reads only stored data, so these fixtures exercise
    //! the full plan the daemon re-derives on every eligible turn and after a
    //! restart: order-independence, replay stability, slot independence and
    //! same-slot conflict refusal that never silently disables another slot.
    use super::*;
    use crate::mods::library::Bundle;
    use crate::mods::manifest::{
        ContextProvider, ContextRecipe, Manifest, PermissionProfile, Program, ProgramRecipe,
        Rules, SnapshotPermissionProfile, Style,
    };

    const REVISION: i64 = 7;

    fn manifest(id: &str) -> Manifest {
        Manifest {
            schema_version: 1,
            id: id.into(),
            name: format!("Fixture {id}"),
            version: "1".into(),
            summary: "Composition fixture".into(),
            source: "local".into(),
            homepage: None,
            rules: None,
            style: None,
            tools: None,
            hooks: None,
            context: None,
            program: None,
            programs: None,
            limits: None,
            harness_options: None,
            skills: None,
            defaults: None,
            permissions: None,
            sources: None,
            build: None,
        }
    }

    /// A text bundle carrying rules, style or both. `fp` is its pinned fingerprint.
    fn text_bundle(id: &str, fp: &str, rules: Option<&str>, style: Option<&str>) -> Bundle {
        let mut m = manifest(id);
        let mut files = std::collections::BTreeMap::new();
        if let Some(text) = rules {
            m.rules = Some(Rules {
                files: vec!["rules.md".into()],
            });
            files.insert("rules.md".to_string(), text.to_string());
        }
        if let Some(text) = style {
            m.style = Some(Style {
                file: "style.md".into(),
            });
            files.insert("style.md".to_string(), text.to_string());
        }
        Bundle {
            manifest: m,
            fingerprint: fp.into(),
            source: "local".into(),
            installed_ms: 1,
            files,
            artifact: None,
            pin: None,
        }
    }

    /// A result-transformer bundle (the Less tool noise slot).
    fn program_bundle(id: &str, fp: &str) -> Bundle {
        let mut m = manifest(id);
        m.program = Some(Program {
            artifact: "rtk".into(),
            sha256: "a".repeat(64),
            source: "local".into(),
            recipe: ProgramRecipe::RtkCargoTestV1,
            permission_profile: PermissionProfile::IsolatedStdinV1,
            dependencies: vec![],
        });
        Bundle {
            manifest: m,
            fingerprint: fp.into(),
            source: "local".into(),
            installed_ms: 1,
            files: std::collections::BTreeMap::new(),
            artifact: None,
            pin: None,
        }
    }

    /// A snapshot-scoped context provider (the Trail Code slot).
    fn context_bundle(id: &str, fp: &str) -> Bundle {
        let mut m = manifest(id);
        m.context = Some(ContextProvider {
            artifact: "trail-code.tgz".into(),
            sha256: "b".repeat(64),
            source: "https://registry.npmjs.org/@nanonets/graft/-/graft-0.21.1.tgz".into(),
            package_json: "package.json".into(),
            package_json_sha256: "c".repeat(64),
            package_lock: "package-lock.json".into(),
            package_lock_sha256: "d".repeat(64),
            recipe: ContextRecipe::TrailCodeV1,
            permission_profile: SnapshotPermissionProfile::IsolatedWorkspaceSnapshotV1,
        });
        Bundle {
            manifest: m,
            fingerprint: fp.into(),
            source: "local".into(),
            installed_ms: 1,
            files: std::collections::BTreeMap::from([
                ("package.json".into(), "{}".into()),
                ("package-lock.json".into(), "{}".into()),
            ]),
            artifact: None,
            pin: None,
        }
    }

    fn binding(id: &str, bundle: &Bundle, scope: ModScope, enabled: bool) -> ModBinding {
        ModBinding {
            id: id.into(),
            mod_id: bundle.manifest.id.clone(),
            version: bundle.manifest.version.clone(),
            fingerprint: bundle.fingerprint.clone(),
            scope,
            enabled,
            required: false,
            locked: false,
            filters: ModFilters::default(),
            changed_ms: 0,
            actor: "owner".into(),
        }
    }

    fn agent_ctx(harness: &str) -> ModContext {
        ModContext {
            run_id: "run-fixture".into(),
            role: "agent".into(),
            repo_key: "/repo".into(),
            harness: harness.into(),
            harness_version: None,
            account_id: None,
            model: None,
            native_thread_exists: false,
            local_model_selection: false,
        }
    }

    fn plan_json(versions: &[Bundle], bindings: &[ModBinding], c: &ModContext) -> Value {
        serde_json::to_value(resolve(versions, bindings, c, REVISION).expect("plan resolves"))
            .unwrap()
    }

    // The canonical fixture: a rules Mod, a style Mod and a result-transformer
    // Mod, each in its own independent slot, all enabled for the same turn.
    fn three_slot_fixture() -> (Vec<Bundle>, Vec<ModBinding>, ModContext) {
        let rules = text_bundle("rules-mod", "fp-rules", Some("RULE TEXT"), None);
        let style = text_bundle("style-mod", "fp-style", None, Some("STYLE TEXT"));
        let program = program_bundle("rtk-mod", "fp-rtk");
        let bindings = vec![
            binding("b-rules", &rules, ModScope::AllAgents, true),
            binding("b-style", &style, ModScope::AllAgents, true),
            binding("b-rtk", &program, ModScope::AllAgents, true),
        ];
        (
            vec![rules, style, program],
            bindings,
            agent_ctx("opencode"),
        )
    }

    #[test]
    fn a_stale_or_missing_switch_never_blocks_the_turn() {
        let current = text_bundle("rules-mod", "fp-new", Some("NEW RULES"), None);
        let mut stale = binding("b-stale", &current, ModScope::AllAgents, true);
        stale.fingerprint = "fp-old".into();
        let plan = resolve(&[current.clone()], &[stale.clone()], &agent_ctx("claude"), REVISION).unwrap();
        assert_eq!(plan.rules_text, "NEW RULES");
        assert_eq!(plan.decisions[0].fingerprint, "fp-new");
        let plan = resolve(&[], &[stale.clone()], &agent_ctx("claude"), REVISION).unwrap();
        assert_eq!(plan.decisions[0].status, "unavailable");
        assert!(plan.rules_text.is_empty());
        stale.required = true;
        assert!(resolve(&[], &[stale], &agent_ctx("claude"), REVISION).is_err());
    }

    #[test]
    fn independent_slots_compose_into_one_plan() {
        let (versions, bindings, c) = three_slot_fixture();
        let plan = resolve(&versions, &bindings, &c, REVISION).unwrap();
        assert_eq!(plan.rules_text, "RULE TEXT");
        assert_eq!(plan.style_text, "STYLE TEXT");
        // Every enabled slot appears exactly once, surfaced as a pinned version.
        assert_eq!(plan.versions.len(), 3);
        // The result-transformer slot is delivered once, before the model, on
        // the qualified OpenCode adapter; the two text slots are selected.
        let rtk = plan
            .decisions
            .iter()
            .find(|d| d.binding_id == "b-rtk")
            .unwrap();
        assert_eq!(rtk.status, "selected");
        assert_eq!(rtk.delivery, "native_result_transform");
        for id in ["b-rules", "b-style"] {
            assert_eq!(
                plan.decisions
                    .iter()
                    .find(|d| d.binding_id == id)
                    .unwrap()
                    .status,
                "selected"
            );
        }
    }

    #[test]
    fn plan_is_order_independent_over_binding_input() {
        let (versions, bindings, c) = three_slot_fixture();
        let canonical = plan_json(&versions, &bindings, &c);
        // Every permutation of the stored bindings resolves to the same plan,
        // including the exact decision order and pinned-version order.
        let perms = [
            [0usize, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ];
        for p in perms {
            let shuffled: Vec<ModBinding> = p.iter().map(|&i| bindings[i].clone()).collect();
            assert_eq!(
                plan_json(&versions, &shuffled, &c),
                canonical,
                "binding order {p:?} changed the resolved plan"
            );
        }
        // Version/library input order must not matter either.
        let rev_versions: Vec<Bundle> = versions.iter().rev().cloned().collect();
        assert_eq!(plan_json(&rev_versions, &bindings, &c), canonical);
    }

    #[test]
    fn plan_is_stable_on_replay() {
        // The daemon re-derives the plan on every eligible turn and after a
        // restart from the same stored bindings; repeated resolution is
        // byte-identical.
        let (versions, bindings, c) = three_slot_fixture();
        let first = plan_json(&versions, &bindings, &c);
        for _ in 0..5 {
            assert_eq!(plan_json(&versions, &bindings, &c), first);
        }
    }

    #[test]
    fn disabling_one_slot_changes_only_that_slot() {
        let (versions, mut bindings, c) = three_slot_fixture();
        let full = resolve(&versions, &bindings, &c, REVISION).unwrap();
        // Turn the style slot off; nothing else about the plan may move.
        bindings
            .iter_mut()
            .find(|b| b.id == "b-style")
            .unwrap()
            .enabled = false;
        let reduced = resolve(&versions, &bindings, &c, REVISION).unwrap();
        assert_eq!(reduced.style_text, "");
        assert_eq!(reduced.rules_text, full.rules_text);
        // The result-transformer decision is untouched.
        let before = full.decisions.iter().find(|d| d.binding_id == "b-rtk");
        let after = reduced.decisions.iter().find(|d| d.binding_id == "b-rtk");
        assert_eq!(
            serde_json::to_value(before).unwrap(),
            serde_json::to_value(after).unwrap()
        );
        // The rules slot is still selected.
        assert_eq!(
            reduced
                .decisions
                .iter()
                .find(|d| d.binding_id == "b-rules")
                .unwrap()
                .status,
            "selected"
        );
    }

    #[test]
    fn matrix_of_enabled_combinations_is_deterministic_and_correct() {
        // no-Mods, each slot alone, and every pair/triple resolve to one plan
        // with exactly the expected slots filled, and resolve identically twice.
        let rules = text_bundle("rules-mod", "fp-rules", Some("RULE TEXT"), None);
        let style = text_bundle("style-mod", "fp-style", None, Some("STYLE TEXT"));
        let program = program_bundle("rtk-mod", "fp-rtk");
        let versions = vec![rules.clone(), style.clone(), program.clone()];
        let c = agent_ctx("opencode");
        let all = [
            ("b-rules", &rules, "rules"),
            ("b-style", &style, "style"),
            ("b-rtk", &program, "rtk"),
        ];
        for mask in 0u8..8 {
            let bindings: Vec<ModBinding> = all
                .iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, (id, b, _))| binding(id, b, ModScope::AllAgents, true))
                .collect();
            let plan = resolve(&versions, &bindings, &c, REVISION).unwrap();
            assert_eq!(plan.rules_text.is_empty(), mask & 1 == 0);
            assert_eq!(plan.style_text.is_empty(), mask & 2 == 0);
            assert_eq!(plan.versions.len(), bindings.len());
            // Replay stability for this combination.
            assert_eq!(
                serde_json::to_value(&plan).unwrap(),
                plan_json(&versions, &bindings, &c)
            );
        }
    }

    #[test]
    fn same_slot_conflict_is_refused_without_touching_other_slots() {
        // Two styles at the same scope priority conflict; the whole resolution
        // is refused rather than silently dropping one. The result-transformer
        // in its separate slot is never consulted into a partial plan.
        let style_a = text_bundle("style-a", "fp-a", None, Some("A"));
        let style_b = text_bundle("style-b", "fp-b", None, Some("B"));
        let program = program_bundle("rtk-mod", "fp-rtk");
        let versions = vec![style_a.clone(), style_b.clone(), program.clone()];
        let bindings = vec![
            binding("b-a", &style_a, ModScope::AllAgents, true),
            binding("b-b", &style_b, ModScope::AllAgents, true),
            binding("b-rtk", &program, ModScope::AllAgents, true),
        ];
        let err = resolve(&versions, &bindings, &agent_ctx("opencode"), REVISION).unwrap_err();
        assert!(err.to_string().contains("Styles conflict"), "{err}");

        // Two result-transformers in the one transformer slot likewise refuse.
        let prog_b = program_bundle("rtk-two", "fp-rtk2");
        let versions = vec![program.clone(), prog_b.clone()];
        let bindings = vec![
            binding("b-rtk", &program, ModScope::AllAgents, true),
            binding("b-rtk2", &prog_b, ModScope::AllAgents, true),
        ];
        let err = resolve(&versions, &bindings, &agent_ctx("opencode"), REVISION).unwrap_err();
        assert!(
            err.to_string().contains("one result transformer"),
            "{err}"
        );
    }

    #[test]
    fn explicit_off_override_resolves_once_and_deterministically() {
        // A narrower explicit off beats a broader on for the same Mod, and the
        // decision is reproducible regardless of input order.
        let style = text_bundle("style-mod", "fp-style", None, Some("STYLE TEXT"));
        let versions = vec![style.clone()];
        let on = binding("b-all", &style, ModScope::AllAgents, true);
        let off = binding(
            "b-one",
            &style,
            ModScope::Agent {
                run_id: "run-fixture".into(),
            },
            false,
        );
        let a = plan_json(&versions, &[on.clone(), off.clone()], &agent_ctx("generic"));
        let b = plan_json(&versions, &[off, on], &agent_ctx("generic"));
        assert_eq!(a, b);
        let plan = resolve(
            &versions,
            &[
                binding("b-all", &style, ModScope::AllAgents, true),
                binding(
                    "b-one",
                    &style,
                    ModScope::Agent {
                        run_id: "run-fixture".into(),
                    },
                    false,
                ),
            ],
            &agent_ctx("generic"),
            REVISION,
        )
        .unwrap();
        assert_eq!(plan.style_text, "", "the narrower off override wins");
    }

    #[test]
    fn result_transformer_slot_is_harness_qualified() {
        // The transformer slot is honestly bypassed, never dropped, on a
        // harness without a qualified neutral post-result adapter.
        let program = program_bundle("rtk-mod", "fp-rtk");
        let versions = vec![program.clone()];
        let bindings = vec![binding("b-rtk", &program, ModScope::AllAgents, true)];
        let claude = resolve(&versions, &bindings, &agent_ctx("claude"), REVISION).unwrap();
        let d = claude.decisions.iter().find(|d| d.binding_id == "b-rtk").unwrap();
        assert_eq!(d.status, "unsupported_program");
        assert_eq!(d.delivery, "unsupported");
        // Still surfaced as a pinned version so the Applied view can explain it.
        let opencode = resolve(&versions, &bindings, &agent_ctx("opencode"), REVISION).unwrap();
        assert_eq!(
            opencode
                .decisions
                .iter()
                .find(|d| d.binding_id == "b-rtk")
                .unwrap()
                .delivery,
            "native_result_transform"
        );
    }

    #[test]
    fn context_provider_is_an_independent_deterministic_slot() {
        let trail = context_bundle("trail-code", "fp-trail");
        let style = text_bundle("style-mod", "fp-style", None, Some("STYLE TEXT"));
        let rtk = program_bundle("rtk-mod", "fp-rtk");
        let versions = vec![trail.clone(), style.clone(), rtk.clone()];
        let bindings = vec![
            binding("b-trail", &trail, ModScope::AllAgents, true),
            binding("b-style", &style, ModScope::AllAgents, true),
            binding("b-rtk", &rtk, ModScope::AllAgents, true),
        ];
        let plan = resolve(&versions, &bindings, &agent_ctx("opencode"), REVISION).unwrap();
        assert_eq!(plan.context_provider.as_ref().unwrap()["mod_id"], "trail-code");
        assert_eq!(plan.style_text, "STYLE TEXT");
        assert_eq!(
            plan.decisions.iter().find(|d| d.binding_id == "b-rtk").unwrap().delivery,
            "native_result_transform"
        );
        assert_eq!(
            plan.decisions.iter().find(|d| d.binding_id == "b-trail").unwrap().delivery,
            "per_turn_context"
        );

        let mut reversed_versions = versions.clone();
        reversed_versions.reverse();
        let mut reversed_bindings = bindings.clone();
        reversed_bindings.reverse();
        assert_eq!(
            serde_json::to_value(&plan).unwrap(),
            plan_json(&reversed_versions, &reversed_bindings, &agent_ctx("opencode"))
        );
    }

    #[test]
    fn trail_rtk_and_each_prose_style_cover_the_complete_composition_matrix() {
        let trail = context_bundle("trail-code", "fp-trail");
        let rtk = program_bundle("less-tool-noise", "fp-rtk");
        let clear = text_bundle("clear-prose", "fp-clear", None, Some("CLEAR STYLE"));
        let caveman = text_bundle("caveman", "fp-caveman", None, Some("CAVEMAN STYLE"));
        let versions = vec![trail.clone(), rtk.clone(), clear.clone(), caveman.clone()];

        for style in [None, Some(&clear), Some(&caveman)] {
            for mask in 0u8..4 {
                let mut bindings = Vec::new();
                if mask & 1 != 0 {
                    bindings.push(binding("b-trail", &trail, ModScope::AllAgents, true));
                }
                if mask & 2 != 0 {
                    bindings.push(binding("b-rtk", &rtk, ModScope::AllAgents, true));
                }
                if let Some(style) = style {
                    bindings.push(binding("b-style", style, ModScope::AllAgents, true));
                }
                let plan = resolve(&versions, &bindings, &agent_ctx("opencode"), REVISION).unwrap();
                assert_eq!(plan.context_provider.is_some(), mask & 1 != 0);
                assert_eq!(
                    plan.decisions.iter().any(|d| d.binding_id == "b-rtk" && d.delivery == "native_result_transform"),
                    mask & 2 != 0
                );
                assert_eq!(plan.style_text, style.map_or("", |bundle| {
                    if bundle.manifest.id == "clear-prose" { "CLEAR STYLE" } else { "CAVEMAN STYLE" }
                }));
                let expected_order: Vec<&str> = [
                    (mask & 1 != 0).then_some("context_before_turn"),
                    style.is_some().then_some("guidance_before_turn"),
                    (mask & 2 != 0).then_some("results_before_next_input"),
                ].into_iter().flatten().collect();
                assert_eq!(plan.execution_order, expected_order);
                let mut reversed = bindings.clone();
                reversed.reverse();
                assert_eq!(
                    serde_json::to_value(&plan).unwrap(),
                    plan_json(&versions, &reversed, &agent_ctx("opencode"))
                );
            }
        }
    }

    #[test]
    fn narrower_trail_off_changes_only_the_context_slot() {
        let trail = context_bundle("trail-code", "fp-trail");
        let rtk = program_bundle("less-tool-noise", "fp-rtk");
        let style = text_bundle("clear-prose", "fp-clear", None, Some("CLEAR STYLE"));
        let versions = vec![trail.clone(), rtk.clone(), style.clone()];
        let all = vec![
            binding("b-trail", &trail, ModScope::AllAgents, true),
            binding("b-rtk", &rtk, ModScope::AllAgents, true),
            binding("b-style", &style, ModScope::AllAgents, true),
        ];
        let full = resolve(&versions, &all, &agent_ctx("opencode"), REVISION).unwrap();
        let mut narrowed = all;
        narrowed.push(binding(
            "b-trail-off",
            &trail,
            ModScope::Agent { run_id: "run-fixture".into() },
            false,
        ));
        let off = resolve(&versions, &narrowed, &agent_ctx("opencode"), REVISION + 1).unwrap();
        assert!(off.context_provider.is_none());
        assert_eq!(off.style_text, full.style_text);
        for binding_id in ["b-rtk", "b-style"] {
            let before = full.decisions.iter().find(|d| d.binding_id == binding_id).unwrap();
            let after = off.decisions.iter().find(|d| d.binding_id == binding_id).unwrap();
            assert_eq!(serde_json::to_value(before).unwrap(), serde_json::to_value(after).unwrap());
        }
    }

    #[test]
    fn two_context_providers_conflict_without_becoming_transformers() {
        let first = context_bundle("trail-code", "fp-trail");
        let second = context_bundle("other-context", "fp-other");
        let rtk = program_bundle("rtk-mod", "fp-rtk");
        let versions = vec![first.clone(), second.clone(), rtk.clone()];
        let bindings = vec![
            binding("b-first", &first, ModScope::AllAgents, true),
            binding("b-second", &second, ModScope::AllAgents, true),
            binding("b-rtk", &rtk, ModScope::AllAgents, true),
        ];
        let error = resolve(&versions, &bindings, &agent_ctx("opencode"), REVISION).unwrap_err();
        assert!(error.to_string().contains("one context provider"), "{error}");
    }
    #[test]
    fn reviewed_native_skills_respect_explicit_roles_and_never_inject_native_children() {
        let bundle = crate::mods::library::bundled().unwrap().into_iter()
            .find(|bundle| bundle.manifest.id == "skills-sample").unwrap();
        let global = binding("global", &bundle, ModScope::AllAgents, true);
        for (role, scope) in [("agent", ModScope::AllAgents), ("watcher", ModScope::Watchers), ("overseer", ModScope::Overseer)] {
            let mut context = agent_ctx("claude"); context.role = role.into();
            let baseline = resolve(std::slice::from_ref(&bundle), std::slice::from_ref(&global), &context, REVISION).unwrap();
            assert_eq!(baseline.decisions.iter().any(|d| d.status == "selected" && d.delivery == "native_skills"), role == "agent",
                "all-agent bindings must not leak into {role}");
            let explicit = binding("explicit", &bundle, scope, true);
            let selected = resolve(std::slice::from_ref(&bundle), &[explicit], &context, REVISION).unwrap();
            assert!(selected.decisions.iter().any(|d| d.status == "selected" && d.delivery == "native_skills"));
        }
        let mut child = agent_ctx("claude"); child.role = "child".into();
        let explicit = binding("child", &bundle, ModScope::Agent { run_id: child.run_id.clone() }, true);
        let selected = resolve(&[bundle], &[explicit], &child, REVISION).unwrap();
        assert!(selected.decisions.iter().any(|d| d.status == "unsupported_skills"));
        assert!(!selected.decisions.iter().any(|d| d.delivery == "native_skills"));
    }

}
