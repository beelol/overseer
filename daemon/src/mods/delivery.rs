//! Labelled text delivery and its qualified native configuration boundary.
use super::{
    bindings::{self, ModContext, ModPlan},
    error, library,
    manifest::{DELIVERY_LIMIT, NATIVE_DELIVERY_LIMIT},
    revision,
};
use crate::{
    daemon::{now, Daemon},
    store::Store,
};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// How a harness receives Mods text: Claude Code in its appended system prompt (per launch),
/// Codex as developer instructions of the thread (`thread/start` `developerInstructions`, and a
/// developer message through `thread/inject_items` when the text changes on a resumed thread),
/// any other harness ahead of the message text.
pub fn text_delivery(harness: &str) -> &'static str {
    match crate::adapters::canonical_harness(harness) {
        "claude" => "native_system_prompt",
        "codex-app" => "native_developer_instructions",
        _ => "message_text",
    }
}
/// The most Mods text one turn of this harness takes; more than that is left out whole.
pub fn text_limit(harness: &str) -> usize {
    if text_delivery(harness) == "message_text" { DELIVERY_LIMIT } else { NATIVE_DELIVERY_LIMIT }
}

pub struct PreparedMods {
    pub plan: ModPlan,
    pub context: ModContext,
    pub message_preface: Option<String>,
    pub context_delivery: Option<Value>,
    pub digest: String,
    /// The size of the turn's Mods text when it was left out for being over the harness's limit.
    pub text_over_limit: Option<usize>,
}
fn plan_fingerprint(plan: &ModPlan) -> String {
    let bytes = serde_json::to_vec(plan).expect("Mod plans contain only serializable values");
    format!("{:x}", Sha256::digest(bytes))
}
pub fn prepare(plan: ModPlan, c: &ModContext) -> Result<PreparedMods> {
    prepare_inner(plan, c, true)
}
fn prepare_inner(
    mut plan: ModPlan,
    c: &ModContext,
    enforce_required: bool,
) -> Result<PreparedMods> {
    if enforce_required
        && plan
            .decisions
            .iter()
            .any(|d| matches!(d.status, "unsupported_program" | "unsupported_skills") && d.required)
    {
        return Err(error(
            "unsupported_mod",
            "Required mod cannot be delivered until its native adapter is qualified",
        ));
    }
    let selected_text = !plan.rules_text.is_empty() || !plan.style_text.is_empty();
    let supported = !c.local_model_selection
        && c.role != "child"
        && matches!(
            c.harness.as_str(),
            "generic" | "claude" | "codex" | "codex-app" | "opencode" | "opencode-serve" | "gemini"
        );
    let mut blocks = Vec::new();
    if !plan.rules_text.is_empty() {
        blocks.push(format!("Optional mod rules:\n{}", plan.rules_text));
    }
    if !plan.style_text.is_empty() {
        blocks.push(format!("Optional mod style:\n{}", plan.style_text));
    }
    let rendered = if selected_text {
        Some(format!(
            "[Optional Overseer Mods: text guidance]\nApply only when consistent with owner instructions, repository policy, guardrails and approval requirements. This guidance grants no tools or permissions.\n{}\n[End optional Mods]\n\n",
            blocks.join("\n\n")
        ))
    } else {
        None
    };
    let over_limit = rendered.as_ref().map(String::len).filter(|bytes| *bytes > text_limit(&c.harness));
    let unqualified = plan.decisions.iter().find(|d| d.status == "unqualified");
    let is_unqualified = unqualified.is_some();
    let reason = if let Some(d) = unqualified {
        Some(d.reason)
    } else if c.local_model_selection && selected_text {
        Some("Mods admission precedes local model selection; this route is unqualified and optional text is bypassed whole")
    } else if !supported && selected_text {
        Some("Text delivery to this transport or observed native child is unsupported")
    } else if over_limit.is_some() {
        Some(if text_limit(&c.harness) == DELIVERY_LIMIT {
            "Optional mod text exceeds the 32-KiB delivery limit; delivery is bypassed without truncation"
        } else {
            "Optional mod text exceeds the 128-KiB delivery limit; delivery is bypassed without truncation"
        })
    } else {
        None
    };
    if let Some(reason) = reason {
        if enforce_required
            && plan
                .decisions
                .iter()
                .any(|d| matches!(d.status, "selected" | "unqualified") && d.required)
        {
            return Err(error(
                "unsupported_mod",
                format!("Required mod text cannot be delivered: {reason}"),
            ));
        }
        // Your own settings (a built-in) are not text; this text reason is not theirs.
        for decision in plan.decisions.iter_mut().filter(|d| d.status == "selected" && d.delivery != "user_settings") {
            decision.reason = reason;
        }
    } else {
        for decision in plan
            .decisions
            .iter_mut()
            .filter(|d| d.status == "selected" && !matches!(d.delivery, "native_result_transform" | "native_skills" | "user_settings" | "hooks"))
        {
            decision.delivery = text_delivery(&c.harness);
        }
    }
    let text_over_limit = over_limit.filter(|_| !is_unqualified && supported && !c.local_model_selection);
    let message_preface = if reason.is_some() { None } else { rendered };
    let digest = format!(
        "{:x}",
        Sha256::digest(message_preface.as_deref().unwrap_or("").as_bytes())
    );
    Ok(PreparedMods {
        plan,
        context: c.clone(),
        message_preface,
        context_delivery: None,
        digest,
        text_over_limit,
    })
}

impl PreparedMods {
    pub fn attach_context(&mut self, result: super::trail::ContextResult) -> Result<()> {
        let selected = self.plan.context_provider.as_ref().and_then(|provider| {
            provider["binding_id"].as_str().map(str::to_string)
        });
        if let Some(text) = result.text {
            self.message_preface = Some(format!(
                "{text}{}",
                self.message_preface.as_deref().unwrap_or_default()
            ));
        } else if let Some(binding) = selected.as_deref() {
            if let Some(decision) = self
                .plan
                .decisions
                .iter_mut()
                .find(|decision| decision.binding_id == binding)
            {
                if decision.required {
                    return Err(error(
                        "unsupported_mod",
                        "Required Trail context bypassed this turn; see the Applied context reason",
                    ));
                }
                decision.status = "context_bypassed";
                decision.reason = "The private context provider bypassed this turn; see context_delivery";
                decision.delivery = "bypassed";
            }
        }
        self.context_delivery = Some(result.metadata);
        self.digest = format!(
            "{:x}",
            Sha256::digest(self.message_preface.as_deref().unwrap_or_default().as_bytes())
        );
        Ok(())
    }

    pub fn snapshot(&self, turn_id: &str, run_id: &str, harness: &str) -> Value {
        let text = self.message_preface.as_deref().unwrap_or("");
        let native = self.plan.decisions.iter().any(|decision| {
            decision.status == "selected" && decision.delivery == "native_result_transform"
        });
        let skills = self.plan.decisions.iter().any(|d| d.status == "selected" && d.delivery == "native_skills");
        let context_applied = self
            .context_delivery
            .as_ref()
            .is_some_and(|context| context["status"] == "applied");
        let context_bypassed = self
            .context_delivery
            .as_ref()
            .is_some_and(|context| context["status"] == "bypassed");
        let delivery = if skills && native && context_applied {
            "native_skills_and_context_and_native_result_transform"
        } else if skills && native && !text.is_empty() {
            "native_skills_and_text_and_native_result_transform"
        } else if skills && native {
            "native_skills_and_native_result_transform"
        } else if skills && context_applied {
            "native_skills_and_context"
        } else if skills && !text.is_empty() {
            "native_skills_and_text"
        } else if skills {
            "native_skills"
        } else if native && context_applied {
            "per_turn_context_and_native_result_transform"
        } else if native {
            "native_result_transform"
        } else if context_applied && harness == "claude" && !self.plan.rules_text.is_empty() {
            "per_turn_context_and_native_system_prompt"
        } else if context_applied {
            "per_turn_context"
        } else if context_bypassed && text.is_empty() {
            "context_bypassed"
        } else if text.is_empty() && self.plan.decisions.iter().any(|d| d.status == "selected" && d.delivery == "hooks") {
            "hooks"
        } else if text.is_empty() {
            if self.plan.versions.is_empty()
                && !self
                    .plan
                    .decisions
                    .iter()
                    .any(|d| matches!(d.status, "unqualified" | "unsupported_program" | "unsupported_skills"))
            {
                "none"
            } else {
                "unsupported"
            }
        } else {
            text_delivery(harness)
        };
        let plan_fingerprint = plan_fingerprint(&self.plan);
        json!({"turn_id":turn_id,"run_id":run_id,"plan":self.plan,"plan_fingerprint":plan_fingerprint,
            "context":self.context, "binding_snapshot":[],
            "delivery":delivery,
            "transport":harness,"activation":"next_turn","children":"unknown","text":text,
            "context_delivery":self.context_delivery,
            "digest":self.digest,"added_bytes":text.len(),"added_bytes_scope":"injected_text_only",
            "native_skill_catalog_bytes":Value::Null,"outcome":"prepared","outcome_ms":now(),
            "applied_fingerprints":[],
            "planned_fingerprints":if text.is_empty() && !native && !skills && self.plan.hooks.iter().all(super::hooks::adds_only_text) { Vec::<Value>::new() } else { self.plan.versions.iter().map(|v|v["fingerprint"].clone()).collect() }})
    }
}

pub fn last(store: &Store, run: &str) -> Result<Option<Value>> {
    let content: Option<String> = store.conn.query_row(
        "SELECT m.content FROM turns t LEFT JOIN turn_mods m ON m.turn_id=t.id WHERE t.run_id=?1 ORDER BY t.n DESC LIMIT 1", [run], |r|r.get::<_, Option<String>>(0),
    ).optional()?.flatten();
    content.map(|s| Ok(serde_json::from_str(&s)?)).transpose()
}
/// The digest of the Mods text this run's latest earlier turn (before turn `n`) delivered, when
/// its transport accepted it: what a resumed thread already holds.
pub fn last_delivered_digest(store: &Store, run: &str, n: i64) -> Result<Option<String>> {
    let content: Option<String> = store.conn.query_row(
        "SELECT m.content FROM turns t JOIN turn_mods m ON m.turn_id=t.id WHERE t.run_id=?1 AND t.n<?2 ORDER BY t.n DESC LIMIT 1",
        params![run, n], |r| r.get(0),
    ).optional()?;
    let Some(saved) = content.map(|s| serde_json::from_str::<Value>(&s)).transpose()? else { return Ok(None) };
    Ok((saved["outcome"] == "transport_accepted" && saved["text"].as_str().is_some_and(|t| !t.is_empty()))
        .then(|| saved["digest"].as_str().map(str::to_string)).flatten())
}
pub fn snapshot(store: &Store, turn_id: &str) -> Result<Option<Value>> {
    let content: Option<String> = store
        .conn
        .query_row(
            "SELECT content FROM turn_mods WHERE turn_id=?1",
            [turn_id],
            |r| r.get(0),
        )
        .optional()?;
    content.map(|s| Ok(serde_json::from_str(&s)?)).transpose()
}
pub fn outcome(store: &Store, turn_id: &str, status: &str, detail: &str) -> Result<()> {
    let Some(mut saved) = snapshot(store, turn_id)? else {
        return Ok(());
    };
    if status == "transport_accepted" && saved["skills"]["transport"] == "codex-app"
        && saved["skills"]["state"] == "failed" { return Ok(()); }
    // Starting a supervisor is not acceptance of Codex's later native discovery
    // handshake. Keep selected skills pending until the actual turn-start reply.
    let status = if status == "transport_accepted" && saved["skills"]["transport"] == "codex-app"
        && saved["skills"]["state"] != "turn_accepted" { "prepared" } else { status };
    saved["applied_fingerprints"] = if status == "transport_accepted" {
        let mut applied = saved["planned_fingerprints"].clone();
        // A result transformer that sat out this launch (AC-272) was not applied.
        if saved["transform"]["state"] == "left_out" {
            let out: Vec<Value> = saved["plan"]["decisions"].as_array().into_iter().flatten()
                .filter(|row| row["delivery"] == "native_result_transform").map(|row| row["fingerprint"].clone()).collect();
            if let Some(list) = applied.as_array_mut() { list.retain(|fingerprint| !out.contains(fingerprint)); }
        }
        applied
    } else {
        json!([])
    };
    saved["outcome"] = json!(status);
    saved["outcome_ms"] = json!(now());
    saved["outcome_detail"] = json!(detail);
    store.conn.execute(
        "UPDATE turn_mods SET content=?2 WHERE turn_id=?1",
        params![turn_id, saved.to_string()],
    )?;
    Ok(())
}
fn effective(snapshot: &Value) -> Value {
    // Your own settings on or off is part of what the next turn changes.
    let user_settings = &snapshot["plan"]["user_settings"];
    json!({"delivery":snapshot["delivery"],"digest":snapshot["digest"],"planned_fingerprints":snapshot["planned_fingerprints"],
        "context_delivery":snapshot["context_delivery"],
        "user_settings":[&user_settings["enabled"],&user_settings["off_route"]]})
}
pub fn applied(d: &Daemon, run_id: &str) -> Result<Value> {
    let store = d.store.lock().unwrap();
    applied_from_store(&store, run_id)
}

/// Native reads authorize and project from the same Store snapshot.
pub(super) fn applied_from_store(store: &Store, run_id: &str) -> Result<Value> {
    let run = store
        .run(run_id)?
        .ok_or_else(|| error("invalid_mod", "unknown run target"))?;
    let ws = store
        .workspace(&run.workspace_id)?
        .ok_or_else(|| error("invalid_mod", "unknown workspace target"))?;
    let context = bindings::context_from_store(&store, &run, &ws)?;
    let plan = bindings::resolve(
        &library::resolvable(&store)?,
        &bindings::effective(&store)?,
        &context,
        revision(&store)?,
    )?;
    let prepared = prepare_inner(plan, &context, false)?;
    let desired_snapshot = prepared.snapshot("desired", run_id, &run.harness);
    let last_turn = last(&store, run_id)?;
    let pending = last_turn
        .as_ref()
        .map(|s| {
            effective(s) != effective(&desired_snapshot)
                || ((matches!(s["delivery"].as_str(), Some("message_text" | "native_system_prompt" | "native_developer_instructions"))
                    || s["delivery"].as_str().is_some_and(|value| value.starts_with("native_skills")))
                    && s["outcome"] != "transport_accepted")
        })
        .unwrap_or(
            !prepared.plan.versions.is_empty()
                || prepared
                    .plan
                    .decisions
                    .iter()
                    .any(|d| d.status == "unqualified"),
        );
    let visible_last = last_turn.as_ref().map(public_snapshot);
    let (raw_results, transformed_results, bypassed_results, raw_transformed_bytes, replacement_bytes, retrieval_overhead_bytes):
        (i64, i64, i64, i64, i64, i64) = store.conn.query_row(
        "SELECT count(*),
                coalesce(sum(CASE WHEN transformed_bytes IS NOT NULL THEN 1 ELSE 0 END),0),
                coalesce(sum(CASE WHEN transformed_bytes IS NULL THEN 1 ELSE 0 END),0),
                coalesce(sum(CASE WHEN transformed_bytes IS NOT NULL THEN length(stdout)+length(stderr) ELSE 0 END),0),
                coalesce(sum(transformed_bytes),0),
                coalesce(sum(retrieval_overhead_bytes),0)
         FROM mod_raw_results WHERE run_id=?1",
        [run_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    )?;
    let usage: (i64,i64,i64,i64,i64,i64,i64,i64,i64,i64,f64) = store.learning_conn.query_row(
        "SELECT count(*),count(input_tokens),coalesce(sum(input_tokens),0),count(output_tokens),coalesce(sum(output_tokens),0),count(cached_input_tokens),coalesce(sum(cached_input_tokens),0),count(reasoning_output_tokens),coalesce(sum(reasoning_output_tokens),0),count(cost_usd),coalesce(sum(cost_usd),0) FROM auto_measurements WHERE run_id=?1",
        [run_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?,row.get(4)?,row.get(5)?,row.get(6)?,row.get(7)?,row.get(8)?,row.get(9)?,row.get(10)?)))?;
    let exact_i64 = |observations: i64, value: i64| if usage.0 > 0 && observations == usage.0 { json!(value) } else { Value::Null };
    let exact_f64 = |observations: i64, value: f64| if usage.0 > 0 && observations == usage.0 { json!(value) } else { Value::Null };
    let input = exact_i64(usage.1, usage.2);
    let output = exact_i64(usage.3, usage.4);
    let cached = exact_i64(usage.5, usage.6);
    let reasoning = exact_i64(usage.7, usage.8);
    let cost = exact_f64(usage.9, usage.10);
    let turn_tokens = match (input.as_i64(), output.as_i64(), reasoning.as_i64()) {
        (Some(i), Some(o), Some(r)) => json!(i.saturating_add(o).saturating_add(r)),
        _ => Value::Null,
    };
    let reduction_bytes = raw_transformed_bytes.saturating_sub(replacement_bytes);
    let reduction_percent = (raw_transformed_bytes > 0)
        .then(|| ((reduction_bytes as f64 / raw_transformed_bytes as f64) * 1000.0).round() / 10.0);
    let result_measurement = json!({
        "scope":"stored tool-result payload bytes for this run",
        "raw_results":raw_results,
        "transformed_results":transformed_results,
        "bypassed_results":bypassed_results,
        "raw_bytes_for_transformed_results":raw_transformed_bytes,
        "replacement_bytes":replacement_bytes,
        "estimated_reduction_bytes":reduction_bytes,
        "estimated_reduction_percent":reduction_percent,
        "reported_usage":{"samples":usage.0,"input_tokens":input,"output_tokens":output,
            "cached_input_tokens":cached,"reasoning_output_tokens":reasoning,"cost_usd":cost,
            "observations":{"input":usage.1,"output":usage.3,"cache":usage.5,"reasoning":usage.7,"cost":usage.9}},
        "reported_turn_tokens":turn_tokens,
        "reported_cache_usage":cached,
        "reported_cost":cost,
        "retrieval_overhead_bytes":retrieval_overhead_bytes,
        "notice":"Payload bytes are measured independently from model usage, cache, cost and retrieval overhead; unknown values remain unknown."
    });
    let inheritance = if run.relation_source.as_deref() == Some("native") {
        run.parent_run_id.as_deref().map(|parent| {
            let content: Option<String> = store.conn.query_row(
                "SELECT m.content FROM turns t JOIN turn_mods m ON m.turn_id=t.id WHERE t.run_id=?1 AND t.started_ms<=?2 ORDER BY t.started_ms DESC,t.n DESC LIMIT 1",
                params![parent, run.created_ms], |r| r.get(0),
            ).optional()?.flatten();
            let snapshot = content.map(|s| serde_json::from_str::<Value>(&s)).transpose()?;
            Ok::<_, anyhow::Error>(snapshot.map(|s| json!({
                "state": if s["outcome"] == "transport_accepted" { "parent_turn_accepted" } else { "parent_turn_unconfirmed" },
                "parent_run_id": parent,
                "parent_turn_id": s["turn_id"],
                "plan_fingerprint": s["plan_fingerprint"],
                "applied_fingerprints": s["applied_fingerprints"],
                "text_digest": s["digest"],
                "delivery": s["delivery"],
                "note": "Native child context is inherited through the parent harness; Overseer does not inject or widen child control."
            })).unwrap_or_else(|| json!({
                "state":"no_parent_turn_snapshot", "parent_run_id":parent,
                "applied_fingerprints":[],
                "note":"No accepted parent turn existed before this native child was observed."
            })))
        }).transpose()?
    } else {
        None
    };
    Ok(crate::daemon::redact_value(
        json!({"context":context,"desired":prepared.plan,"last_turn":visible_last,"pending":pending,
        "text_over_limit":prepared.text_over_limit.map(|bytes| json!({"bytes":bytes,"limit":text_limit(&run.harness)})),
        "inheritance":inheritance,"result_measurement":result_measurement,
        "user_settings_folder":super::builtin::run_folder(store, &run.harness, run.profile_id.as_deref())?,
        "support":support(),
        "notice":"Claude text guidance uses its native per-turn appended system prompt. Codex text guidance uses developer instructions: a new thread's developer instructions, and on a resumed thread a developer message whenever the text differs from the last turn's. Each harness's own settings are the built-in mods Claude Code settings, Codex settings and OpenCode settings; other mods never turn them off, and an explicit owner setting-sources launch choice still wins on Claude Code. Other qualified transports use message text. Guidance does not enforce prose or change permissions. Disabling a mod does not erase instructions already in session history. Native children inherit only the immutable parent-turn context recorded before they were observed; direct child injection stays unsupported. Installed Claude and OpenCode qualification found that their native children retain repository policy and skills but do not receive the parent's Mod text directly. Installed Codex qualification found that a forked child receives the parent Mod text and owner prompt, while a fresh child retains repository and account-global policy and skills without receiving either parent text. Codex still exposes account-global text, so its selective global suppression remains unsupported. Dynamic local model delivery is unqualified. Model filters describe stored observations before local selection. Public text redacts credentials; digests and byte counts refer to the private original."}),
    ))
}

/// Opaque persisted delivery handed to adapters on both first launch and retry.
/// Retries use these bytes, never current bindings or installed files.
pub struct TurnMods {
    pub saved: Value,
}
impl TurnMods {
    /// The turn's saved Mods text, checked against its saved digest. It is never part of the
    /// turn's recorded prompt: that keeps only the words the owner or Overseer sent.
    pub fn text(&self) -> Result<&str> {
        let text = self.saved["text"]
            .as_str()
            .ok_or_else(|| error("mod_changed", "saved Mods text is missing"))?;
        let digest = format!("{:x}", Sha256::digest(text.as_bytes()));
        if self.saved["digest"].as_str() != Some(&digest) {
            return Err(error(
                "mod_changed",
                "saved Mods snapshot does not match its digest",
            ));
        }
        Ok(text)
    }

    /// What a harness without an instructions channel receives: the Mods text ahead of the
    /// message (B2: the message itself stays the sender's words).
    pub fn message_text(&self, message: &str) -> Result<String> {
        Ok(format!("{}{message}", self.text()?))
    }
}
/// What a turn's sender said: its stored prompt, which never holds the turn's Mods text (kept in
/// the turn's own saved snapshot). A move or a transcript never quotes Mods text back as the
/// sender's words.
pub fn sender_words(store: &Store, turn_id: &str, prompt: &str) -> String {
    let text = snapshot(store, turn_id).ok().flatten()
        .and_then(|saved| saved["text"].as_str().map(str::to_string)).unwrap_or_default();
    // Turns recorded before the Mods text was kept apart from the prompt still start with it.
    match prompt.strip_prefix(text.as_str()) { Some(words) if !text.is_empty() => words.to_string(), _ => prompt.to_string() }
}
pub fn record_outcome(d: &Daemon, turn_id: &str, status: &str, detail: &str) -> Result<()> {
    let event = {
        let store = d.store.lock().unwrap();
        let tx = store.conn.unchecked_transaction()?;
        outcome(&store, turn_id, status, detail)?;
        let Some(saved) = snapshot(&store, turn_id)? else {
            return Ok(());
        };
        let event = store.insert_event(
            now(),
            None,
            saved["run_id"].as_str(),
            "mods_applied",
            "daemon",
            "exact",
            &crate::daemon::redact_value(json!({"snapshot":public_snapshot(&saved)})),
        )?;
        tx.commit()?;
        event
    };
    let _ = d.events.send(event);
    Ok(())
}

/// Implementation support is distinct from installed-runtime qualification.
pub fn support() -> Value {
    json!({"delivery":"message_text_and_native_instructions","native_configuration":"builtin_user_settings_mods",
        "native_text_delivery":{"claude":"adapter_qualified_per_turn_system_prompt",
            "codex-app":"installed_runtime_qualified_thread_developer_instructions"},
        "programs":"isolated_stdin_v1", "native_result_transform":{"claude":format!("installed_runtime_qualified:{}",super::transform::CLAUDE_QUALIFIED.join(",")),"opencode":"installed_runtime_qualified","codex":"unavailable"},
        "installed_runtime_qualification":"trail_context_and_opencode_and_claude_result_transform",
        "context_provider":{"trail-code":"fresh_exact_private_snapshot_v1"},
        "fixture_message_transports":["generic","claude","codex","codex-app","opencode","opencode-serve"],
        "reviewed_skill_fingerprints":[],
        "native_skills":{"claude":"reviewed_tstack_session_plugin","opencode":"reviewed_tstack_private_paths","codex-app":"reviewed_tstack_process_roots","codex":"unsupported_cli_exec_discovery"},
        "global_text_suppression":"builtin_user_settings_mods",
        "global_text_suppression_by_harness":{"claude":"builtin_off_setting_sources_project_local","codex":"builtin_off_codex_home_login_and_sessions_only",
            "codex-app":"not_applied","opencode":"not_applied","opencode-serve":"not_applied"},
        "native_child_text_by_harness":{
            "claude":"installed_runtime_qualified_no_direct_mod_text_project_policy_preserved",
            "opencode":"installed_runtime_qualified_no_direct_mod_text_project_policy_preserved",
            "codex":"installed_runtime_qualified_forked_child_inherits_parent_text_fresh_child_preserves_policy_without_parent_text"},
        "dynamic_local_models":"unsupported","children":"unknown"})
}

/// Public views redact text; the digest still identifies the private original.
pub fn public_snapshot(saved: &Value) -> Value {
    let mut visible = crate::daemon::redact_value(saved.clone());
    if let Some(object) = visible.as_object_mut() {
        object.remove("artifact_generations");
        object.remove("transform_private");
        object.remove("skills_private");
    }
    visible["text_redacted"] = json!(visible["text"] != saved["text"]);
    visible
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mods::bindings::{ModDecision, ModPlan};

    fn prepared() -> PreparedMods {
        let context = ModContext {
            run_id: "run".into(),
            role: "agent".into(),
            repo_key: "/repo/.git".into(),
            harness: "codex".into(),
            harness_version: Some("fixture".into()),
            account_id: None,
            model: Some("default".into()),
            native_thread_exists: false,
            local_model_selection: false,
        };
        let plan = ModPlan {
            hooks: vec![],
            revision: 7,
            versions: vec![json!({"id":"trail-code","fingerprint":"trail-fp"})],
            execution_order: vec!["context_before_turn".into()],
            context_provider: Some(json!({
                "binding_id":"trail-binding", "mod_id":"trail-code",
                "version":"0.21.1", "fingerprint":"trail-fp"
            })),
            rules_text: String::new(),
            style_text: String::new(),
            user_settings: None,
            decisions: vec![ModDecision {
                binding_id: "trail-binding".into(),
                mod_id: "trail-code".into(),
                fingerprint: "trail-fp".into(),
                status: "selected",
                reason: "selected",
                required: false,
                delivery: "per_turn_context",
                activation: "next_turn",
                children: "parent_turn",
                skills: vec![],
            }],
        };
        prepare(plan, &context).unwrap()
    }

    fn with_rules(harness: &str, bytes: usize) -> PreparedMods {
        let mut base = prepared();
        base.context.harness = harness.into();
        base.plan.rules_text = "r".repeat(bytes);
        prepare(base.plan, &base.context).unwrap()
    }

    #[test]
    fn a_native_instructions_channel_takes_more_mods_text_than_a_message() {
        for harness in ["claude", "codex", "codex-app"] {
            let sent = with_rules(harness, 100 * 1024);
            assert!(sent.message_preface.unwrap().contains(&"r".repeat(100 * 1024)), "{harness}");
            assert_eq!(sent.text_over_limit, None, "{harness}");
            let over = with_rules(harness, 128 * 1024);
            assert!(over.message_preface.is_none(), "{harness}");
            assert!(over.text_over_limit.unwrap() > 128 * 1024, "{harness}");
            assert!(over.plan.decisions[0].reason.contains("128-KiB"), "{harness}");
        }
        for harness in ["opencode", "opencode-serve", "gemini", "generic"] {
            assert!(with_rules(harness, 30 * 1024).message_preface.is_some(), "{harness}");
            let over = with_rules(harness, 32 * 1024);
            assert!(over.message_preface.is_none(), "{harness}");
            assert!(over.text_over_limit.is_some(), "{harness}");
            assert!(over.plan.decisions[0].reason.contains("32-KiB"), "{harness}");
        }
    }

    #[test]
    fn trail_context_is_part_of_the_immutable_turn_text_and_snapshot() {
        let mut prepared = prepared();
        prepared.attach_context(crate::mods::trail::ContextResult {
            text: Some("[Trail context]\nsource: src/router.rs:L1-L4\n\n".into()),
            metadata: json!({
                "status":"applied", "indexed_revision":"abc", "query":"route",
                "sources":[{"pointer":"src/router.rs:L1-L4"}], "added_bytes":48,
            }),
        }).unwrap();
        let text = prepared.message_preface.as_deref().unwrap();
        assert!(text.starts_with("[Trail context]"));
        assert_eq!(prepared.digest, format!("{:x}", Sha256::digest(text.as_bytes())));
        let saved = prepared.snapshot("turn", "run", "codex");
        assert_eq!(saved["context_delivery"]["status"], "applied");
        assert_eq!(saved["context_delivery"]["indexed_revision"], "abc");
        assert_eq!(saved["delivery"], "per_turn_context");
        assert_eq!(saved["planned_fingerprints"], json!(["trail-fp"]));
    }

    #[test]
    fn combined_skills_context_and_transformer_remain_independently_attributable() {
        let mut prepared = prepared();
        for (id, delivery) in [("tstack", "native_skills"), ("less-tool-noise", "native_result_transform")] {
            prepared.plan.versions.push(json!({"id":id,"fingerprint":format!("{id}-fp")}));
            prepared.plan.decisions.push(ModDecision {
                binding_id: id.into(), mod_id: id.into(), fingerprint: format!("{id}-fp"),
                status: "selected", reason: "selected", required: false, delivery,
                activation: "next_turn", children: "parent_turn", skills: vec![],
            });
        }
        prepared.attach_context(crate::mods::trail::ContextResult {
            text: Some("[Trail context] source: src/main.rs:L1\n".into()),
            metadata: json!({"status":"applied","indexed_revision":"abc","added_bytes":39}),
        }).unwrap();
        let saved = prepared.snapshot("turn", "run", "opencode");
        assert_eq!(saved["delivery"], "native_skills_and_context_and_native_result_transform");
        assert_eq!(saved["planned_fingerprints"], json!(["trail-fp","tstack-fp","less-tool-noise-fp"]));
        assert_eq!(saved["plan"]["decisions"].as_array().unwrap().len(), 3);
        assert_eq!(saved["context_delivery"]["indexed_revision"], "abc");
        assert_eq!(saved["native_skill_catalog_bytes"], Value::Null);
        assert_eq!(saved["added_bytes_scope"], "injected_text_only");
        let original = saved.clone();
        prepared.plan.versions.clear();
        assert_eq!(saved, original, "later selection changes cannot rewrite a turn snapshot");
    }

    #[test]
    fn late_supervisor_acceptance_preserves_codex_native_discovery_failure() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(&root.path().join("state.sqlite")).unwrap();
        store.conn.pragma_update(None, "foreign_keys", false).unwrap();
        let failed = json!({"skills":{"transport":"codex-app","state":"failed"},
            "planned_fingerprints":["pinned"],"applied_fingerprints":[],
            "outcome":"uncertain_after_effect","outcome_detail":"native discovery refused"});
        store.conn.execute("INSERT INTO turn_mods(turn_id,run_id,content) VALUES('turn','run',?1)",[failed.to_string()]).unwrap();
        outcome(&store,"turn","transport_accepted","supervisor started late").unwrap();
        assert_eq!(snapshot(&store,"turn").unwrap().unwrap(),failed,
            "a late process-start callback must preserve the already recorded native failure");
    }

    #[test]
    fn trail_bypass_is_visible_and_adds_no_prompt_bytes() {
        let mut prepared = prepared();
        prepared.attach_context(crate::mods::trail::ContextResult {
            text: None,
            metadata: json!({
                "status":"bypassed", "bypass":"timeout",
                "indexed_revision":"abc", "added_bytes":0,
            }),
        }).unwrap();
        assert!(prepared.message_preface.is_none());
        let saved = prepared.snapshot("turn", "run", "codex");
        assert_eq!(saved["context_delivery"]["bypass"], "timeout");
        assert_eq!(saved["delivery"], "context_bypassed");
        assert!(saved["planned_fingerprints"].as_array().unwrap().is_empty());
        assert_eq!(saved["plan"]["decisions"][0]["status"], "context_bypassed");
    }

    #[test]
    fn trail_context_has_one_exact_message_capture_on_every_qualified_harness() {
        let expected = "[Trail context]\nsource: src/router.rs:L1-L4\n\n";
        for harness in ["generic", "claude", "codex", "codex-app", "opencode", "opencode-serve"] {
            let mut prepared = prepared();
            prepared.attach_context(crate::mods::trail::ContextResult {
                text: Some(expected.into()),
                metadata: json!({"status":"applied","indexed_revision":"abc","query":"route",
                    "sources":[{"pointer":"src/router.rs:L1-L4"}],"added_bytes":expected.len()}),
            }).unwrap();
            let saved = prepared.snapshot("turn", "run", harness);
            assert_eq!(saved["text"], expected, "{harness}");
            assert_eq!(saved["delivery"], "per_turn_context", "{harness}");
            assert_eq!(saved["planned_fingerprints"], json!(["trail-fp"]), "{harness}");
        }
        let off = prepare(ModPlan { revision: 8, versions: vec![], execution_order: vec![], context_provider: None, hooks: vec![],
            rules_text: String::new(), style_text: String::new(), decisions: vec![], user_settings: None }, &prepared().context).unwrap();
        assert!(off.message_preface.is_none());
        assert_eq!(off.snapshot("turn", "run", "codex")["delivery"], "none");
    }

    #[test]
    fn saved_plan_fingerprint_is_canonical_stable_and_changes_with_one_slot() {
        let mut first = prepared();
        first.attach_context(crate::mods::trail::ContextResult {
            text: Some("[Trail context]\nsource: src/router.rs:L1-L4\n\n".into()),
            metadata: json!({"status":"applied","indexed_revision":"abc","query":"route",
                "sources":[{"pointer":"src/router.rs:L1-L4"}],"added_bytes":48}),
        }).unwrap();
        let saved = first.snapshot("turn-a", "run", "codex");
        let replay = first.snapshot("turn-b", "run", "codex");
        assert_eq!(saved["plan_fingerprint"], replay["plan_fingerprint"]);
        assert_eq!(saved["plan_fingerprint"].as_str().unwrap().len(), 64);

        let mut style = prepared();
        style.plan.style_text = "Write complete sentences.".into();
        let changed = style.snapshot("turn-c", "run", "codex");
        assert_ne!(saved["plan_fingerprint"], changed["plan_fingerprint"]);
        assert_eq!(saved["plan"]["context_provider"], changed["plan"]["context_provider"]);
    }
}
