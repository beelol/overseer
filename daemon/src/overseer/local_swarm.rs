//! Local chat may suggest a Swarm, never approve it or choose its accounts.
//! Use the same preview, fresh read-back comparison and launch as Start Swarm.

use crate::daemon::Daemon;
use crate::opencode_bridge::{HARNESS, LOCAL_PROFILE};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};

pub(super) fn tool() -> Value {
    json!({
        "name":"start_swarm",
        "description":"Propose a local Swarm only when the owner asks for one to implement changes. Workers share the selected local model, with automatic edits and offline checks in isolated worktrees. Wait for owner approval.",
        "inputSchema":{
            "type":"object","additionalProperties":false,
            "required":["repo","category","objective"],
            "properties":{
                "repo":{"type":"string","minLength":1,"description":"One added project by unique name or full path"},
                "category":{"type":"string","minLength":1,"maxLength":160,"description":"Short name for this Swarm"},
                "objective":{"type":"string","minLength":1,"maxLength":8000,"description":"Complete task including acceptance checks"}
            }
        }
    })
}

pub(super) fn actions(args: &Value) -> Result<Value> {
    const FIELDS: [&str; 3] = ["repo", "category", "objective"];
    if args.as_object().map(|o| o.len()) != Some(FIELDS.len())
        || FIELDS
            .iter()
            .any(|&k| args[k].as_str().is_none_or(|v| v.trim().is_empty()))
    {
        bail!("Provide only repo, category and objective. The owner must confirm the separate Swarm proposal.");
    }
    Ok(
        json!([{"action":"swarm","op":"start","category":args["category"],
        "objective":args["objective"],"repositories":[args["repo"]],
        "source_change_permission":"isolated"}]),
    )
}

// A changed picker can precede the next turn. In particular, do not let a
// still-open cloud card act on a new local conversation, or vice versa.
fn model<'a>(d: &Daemon, session: &'a Value) -> Result<Option<&'a str>> {
    let preferences = crate::client_preferences::read(&d.store.lock().unwrap())?;
    let manual = &preferences["manual"];
    let local = session["harness"] == HARNESS;
    if !local && manual["account"] != LOCAL_PROFILE {
        if let Some(id) = session["run_id"].as_str() {
            if crate::continuity::is_local(&d.run(id)?) {
                bail!("Choose Local models in Overseer and ask again, or use Start Swarm with a local model.");
            }
        }
        return Ok(None);
    }
    let selected = &session["model"];
    if !local
        || preferences.get("manual").is_some()
            && (manual["account"] != LOCAL_PROFILE
                || manual["harness"] != HARNESS
                || manual["model"] != *selected)
    {
        bail!("Overseer's model changed. Ask for a new Swarm proposal with the selected model.");
    }
    let model = selected
        .as_str()
        .filter(|s| s.starts_with("ollama/") && s.len() > 7)
        .ok_or_else(|| {
            anyhow!("Choose an installed Ollama model in Overseer before starting a local Swarm.")
        })?;
    Ok(Some(model))
}

fn pin(d: &Daemon, a: &mut Value, selected: &str) -> Result<()> {
    let fields = a
        .as_object()
        .ok_or_else(|| anyhow!("Expected a Swarm proposal"))?;
    if fields.keys().any(|key| {
        !matches!(
            key.as_str(),
            "action"
                | "op"
                | "category"
                | "objective"
                | "repositories"
                | "source_change_permission"
                | "why"
        )
    }) || a["source_change_permission"] != "isolated"
    {
        bail!("Use overseer_start_swarm for local implementation in isolated worktrees. Account, model and policy overrides are unavailable.");
    }
    let repositories = a["repositories"]
        .as_array()
        .filter(|r| r.len() == 1 && r[0].is_string())
        .ok_or_else(|| anyhow!("Choose one added project for the local Swarm."))?;
    let mut target = json!({"repo":repositories[0]});
    d.local_project_name(&mut target)?;
    let place = d.start_place(&target)?;
    if super::session::is_overseer_scratch(std::path::Path::new(&place.folder)) {
        bail!(super::session::SCRATCH_REFUSED);
    }
    if !d
        .usable_projects()?
        .iter()
        .any(|p| p["folder"] == place.folder)
    {
        bail!("Add this project to Overseer first, then ask for a Swarm in its root folder.");
    }
    a["repositories"] = json!([place.folder]);
    a["director"] = json!({"profile_id":LOCAL_PROFILE,"harness":"opencode","model":selected});
    a["allowed_targets"] = json!([LOCAL_PROFILE]);
    Ok(())
}

fn check(a: &Value, selected: &str) -> Result<()> {
    let view = &a["start_readback"];
    if view["director"]["reason"] == "local_worker_slot_unavailable" {
        bail!(
            "{}",
            view["summary"]
                .as_str()
                .unwrap_or("Local Swarm needs two free agent slots.")
        );
    }
    if view["director"]["state"] != "qualified" || !view["waiting_reason"].is_null() {
        bail!("Local Swarm unavailable. Check that Ollama is running and the selected model fits and supports tools. Use Start Swarm to review the requirements.");
    }
    if view["ceiling"]["workers"].as_u64().unwrap_or_default() == 0 {
        bail!("Local Swarm needs one worker slot. Check your agent limit and try again.");
    }
    if view["director"]["harness"] != "opencode"
        || view["director"]["profile_id"] != LOCAL_PROFILE
        || view["director"]["model"] != selected
        || view["worker_route"]["model"] != selected
        || view["account_pool"]["targets"] != json!([LOCAL_PROFILE])
        || view["source_change_permission"] != "isolated"
        || a["repositories"] != json!([view["repositories"][0]["repo_root"]])
    {
        bail!("The local Swarm destination or model changed. Ask for a new proposal.");
    }
    Ok(())
}

fn reduces_work(a: &Value) -> bool {
    matches!(a["op"].as_str(), Some("pause" | "stop" | "off"))
}

fn controls(d: &Daemon, a: &Value) -> Result<()> {
    let current = crate::swarm::get(
        &d.store.lock().unwrap(),
        a["swarm"].as_str().unwrap_or_default(),
    )?;
    if crate::swarm::local::confirmed_model(&current).is_none() {
        bail!(
            "Use the Swarm controls to change a nonlocal Swarm. Local chat cannot send work to it."
        );
    }
    Ok(())
}

pub(super) fn prepare(d: &std::sync::Arc<Daemon>, a: &mut Value, session: &Value) -> Result<()> {
    if reduces_work(a) {
        return Ok(());
    }
    let selected = model(d, session)?;
    if a["op"] != "start" {
        return if selected.is_some() {
            controls(d, a)
        } else {
            Ok(())
        };
    }
    // Always preview, even if a general proposal included launch metadata.
    let fields = a
        .as_object_mut()
        .ok_or_else(|| anyhow!("Expected a Swarm proposal"))?;
    for key in [
        "request_id",
        "request_scope",
        "confirm_readback_sha256",
        "start_readback",
        "start_readback_sha256",
    ] {
        fields.remove(key);
    }
    if let Some(selected) = selected {
        pin(d, a, selected)?;
    }
    let back = crate::swarm::start(d, a)?;
    if back["status"] != "readback" || !back["readback_sha256"].is_string() {
        bail!("the swarm start read-back could not be prepared");
    }
    a["start_readback"] = back["readback"].clone();
    a["start_readback_sha256"] = back["readback_sha256"].clone();
    if let Some(selected) = selected {
        check(a, selected)?;
    }
    Ok(())
}

pub(super) fn before_action(d: &Daemon, a: &Value, proposal: &str, by: &str) -> Result<()> {
    if a["op"] == "start" && !matches!(by, "owner" | "owner (voice)" | "owner (keyboard)") {
        bail!("Only the owner can approve starting a Swarm.");
    }
    if reduces_work(a) {
        return Ok(());
    }
    let session: Value = d.store.lock().unwrap().conn.query_row(
        "SELECT s.harness, s.model, s.run_id FROM overseer_proposals p
         JOIN overseer_sessions s ON p.session_id=s.id
         WHERE p.id=?1 AND s.archived_ms IS NULL",
        [proposal],
        |row| {
            Ok(json!({
                "harness":row.get::<_, Option<String>>(0)?,
                "model":row.get::<_, Option<String>>(1)?,
                "run_id":row.get::<_, Option<String>>(2)?
            }))
        },
    )?;
    if let Some(selected) = model(d, &session)? {
        if a["op"] == "start" {
            check(a, selected)?;
        } else {
            controls(d, a)?;
        }
    } else if a["op"] == "start" && a["start_readback"]["director"]["profile_id"] == LOCAL_PROFILE {
        bail!("Switch Overseer to the local model and ask for a fresh proposal.");
    }
    Ok(())
}

pub(super) fn title(a: &Value) -> Option<String> {
    let view = &a["start_readback"];
    if view["director"]["profile_id"] != LOCAL_PROFILE {
        return None;
    }
    let category = view["category"].as_str()?;
    let folder = view["repositories"][0]["repo_root"].as_str()?;
    let model = view["director"]["model"].as_str()?;
    let summary = view["summary"].as_str()?;
    let objective = view["objective"].as_str()?;
    Some(format!(
        "Start local Swarm “{category}” in {folder} · {model} · {summary} · automatic edits and checks in isolated worktrees · no cloud fallback\n{objective}"
    ))
}

/// A durable Swarm row can precede a failed or uncertain process launch.
/// Do not copy the harness error or suggest starting a second director.
pub(super) fn launch_receipt(result: &Value, run: &str) -> Result<String> {
    if result["status"] == "waiting" {
        return Ok(format!(
            "Swarm {run} is waiting. Its director has not started."
        ));
    }
    let director = &result["director"];
    match director["status"].as_str() {
        Some("launched") if director["overseer_run_id"].as_str().is_some_and(|s| !s.is_empty()) => {
            Ok(format!("started the {run} swarm"))
        }
        Some("launch_failed" | "blocked") => {
            bail!("Swarm {run} was created, but its director could not start. Open the Swarm to review the failure.")
        }
        _ => bail!("Swarm {run} was created, but the director launch is unconfirmed. Check the Swarm before trying again."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_confirmed_director_launch_reports_a_started_swarm() {
        let receipt = |director: Value| {
            launch_receipt(&json!({"status":"started", "director":director}), "example")
        };
        for status in ["launch_failed", "blocked", "launch_uncertain"] {
            let problem = receipt(
                json!({"status":status,"overseer_run_id":"run","error":"private diagnostics"}),
            )
            .unwrap_err();
            assert!(!problem.to_string().contains("private diagnostics"));
        }
        assert!(receipt(json!({"status":"launched"})).is_err());
        assert!(
            receipt(json!({"status":"launched","overseer_run_id":"run"}))
                .unwrap()
                .contains("started the")
        );
        assert!(launch_receipt(&json!({"status":"waiting"}), "example")
            .unwrap()
            .contains("waiting"));
    }
}
