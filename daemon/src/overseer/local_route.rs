//! Keep new work on the same local provider the owner selected for Overseer.

use crate::opencode_bridge::{HARNESS, LOCAL_PROFILE};
use anyhow::{bail, Result};
use serde_json::{json, Value};

pub(super) fn worker(action: &mut Value, session: &Value, saved_mode: Option<&str>) -> Result<()> {
    let named = |key: &str| {
        action[key]
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty())
    };
    if let Some(harness) = named("harness") {
        if !matches!(harness, HARNESS | "opencode") {
            bail!("Overseer is running locally. Switch its account before delegating to another provider.");
        }
    }
    for field in ["profile_id", "profile"] {
        if named(field).is_some_and(|id| id != LOCAL_PROFILE && id != "Local models") {
            bail!("Local agents use the isolated local profile. Choose a different account in Overseer to switch.");
        }
    }
    if named("effort").is_some() {
        bail!("Local models do not support a separate effort setting.");
    }
    let selected = session["model"].as_str().unwrap_or_default();
    if named("model").is_some_and(|model| model != selected) {
        bail!("Choose the local model in Overseer before starting an agent with it.");
    }
    let selected_mode = saved_mode.unwrap_or(crate::opencode_bridge::DEFAULT_MODE);
    let mode = match named("permission_mode") {
        None => selected_mode,
        Some(mode) if super::modes::is_read_only(mode) => "plan",
        Some(mode) => {
            let requested = super::modes::normalize(mode);
            match requested {
                Some("manual") => "manual",
                Some("acceptEdits") if selected_mode != "manual" => "acceptEdits",
                Some("auto") if selected_mode == "auto" => "auto",
                _ => bail!("Choose a permission mode in Overseer before requesting wider access."),
            }
        }
    };
    action["permission_mode"] = json!(mode);
    action["profile_id"] = json!(LOCAL_PROFILE);
    action["harness"] = json!(HARNESS);
    action["model"] = session["model"].clone();
    action["route"] = json!({"how":"named", "why":"Using Overseer’s local model"});
    Ok(())
}

/// A proposal from a local session may still address a pre-existing online
/// agent. Pin the recipient we presented and require a real Yes outside Local.
fn sends(kind: &str) -> bool {
    matches!(
        kind,
        "message" | "share" | "answer" | "report" | "redirect" | "retry" | "continue" | "watch"
    )
}

fn recipient(d: &crate::daemon::Daemon, action: &Value) -> Result<Value> {
    let id = if action["action"] == "watch" {
        let Some(id) = action["watcher"].as_str().filter(|v| !v.is_empty()) else {
            if action["harness"] != HARNESS || action["profile_id"] != LOCAL_PROFILE {
                bail!("Select a local watcher before sending this work.");
            }
            return Ok(json!({"new_watcher":true, "outside":false}));
        };
        id
    } else {
        action["agent"].as_str().unwrap_or_default()
    };
    let run = d.run(id)?;
    if run.status == crate::handoff::HANDED_OFF {
        bail!("The agent moved. Select its current account before sending.");
    }
    let moving = action["action"] == "continue"
        && (action["profile"] != LOCAL_PROFILE
            || action["harness"].as_str().is_some_and(|h| h != HARNESS));
    Ok(
        json!({"agent":id, "account":run.profile_id, "harness":run.harness, "model":run.model,
        "outside": moving || !crate::continuity::is_local(&run)}),
    )
}

pub(super) fn pin_delivery(
    d: &crate::daemon::Daemon,
    action: &mut Value,
    session: &Value,
) -> Result<()> {
    if let Some(fields) = action.as_object_mut() {
        fields.remove("local_delivery");
    }
    let kind = action["action"].as_str().unwrap_or_default();
    if session["harness"] != HARNESS || !sends(kind) {
        return Ok(());
    }
    if kind == "watch" && action["watcher"].as_str().is_none_or(str::is_empty) {
        worker(action, session, Some("manual"))?;
    }
    let target = recipient(d, action)?;
    if target["outside"] == true {
        action["class"] = json!(super::control::CONFIRM);
    }
    action["local_delivery"] = target;
    Ok(())
}

pub(super) fn check_delivery(
    d: &crate::daemon::Daemon,
    action: &Value,
    proposal: &str,
    by: &str,
) -> Result<()> {
    if !sends(action["action"].as_str().unwrap_or_default()) {
        return Ok(());
    }
    let expected = &action["local_delivery"];
    if expected.is_null() {
        // Old local proposals carry no receipt. Don't auto-send them on upgrade.
        let local: bool = d.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_proposals p JOIN overseer_sessions s ON p.session_id=s.id WHERE p.id=?1 AND s.harness=?2)",
            [proposal, HARNESS], |row| row.get(0))?;
        if !local {
            return Ok(());
        }
    }
    if *expected != recipient(d, action)? {
        bail!("The destination changed. Review a new proposal before sending.");
    }
    if expected["outside"] == true && !crate::daemon::Daemon::by_owner(by) {
        bail!("Only the owner can approve sending this work outside Local models.");
    }
    Ok(())
}

/// Small local models struggle with the nested proposal schema. This is only
/// shorthand for a single start, never a different approval or execution path.
pub(super) fn start_tool() -> Value {
    json!({
        "name":"start_agent",
        "description":"Propose one individual local agent. For a Swarm use start_swarm instead. Supply the project, title and complete task. Wait for owner approval if requested.",
        "inputSchema":{
            "type":"object", "additionalProperties":false,
            "required":["repo","title","prompt"],
            "properties":{
                "repo":{"type":"string","minLength":1,"description":"Unique project name or full repository path. For duplicate names ask the owner which folder to use."},
                "title":{"type":"string","minLength":1,"description":"Short task title"},
                "prompt":{"type":"string","minLength":1,"description":"Full task and expected result for the worker"}
            }
        }
    })
}

pub(super) fn start_actions(arguments: &Value) -> Result<Value> {
    const FIELDS: [&str; 3] = ["repo", "title", "prompt"];
    let Some(fields) = arguments.as_object() else {
        bail!("Expected a local task with repo, title and prompt.");
    };
    if fields.len() != FIELDS.len()
        || FIELDS
            .iter()
            .any(|&k| arguments[k].as_str().is_none_or(|v| v.trim().is_empty()))
    {
        bail!("Provide only repo, title and prompt. Local workers inherit the selected model.");
    }
    let mut start = arguments.clone();
    start["action"] = json!("start");
    Ok(json!([start]))
}

/// Keep the two start tools distinct for small models. This is prompt guidance
/// only. It cannot start work, choose a repository or bypass a confirmation.
pub(super) fn guide(text: &str) -> &'static str {
    let prefix = text
        .split_whitespace()
        .take(5)
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase();
    let request = prefix.strip_prefix("please ").unwrap_or(&prefix);
    let swarm = ["start a local swarm", "start a swarm"]
        .iter()
        .any(|start| {
            request
                .strip_prefix(start)
                .is_some_and(|s| s.is_empty() || s.starts_with([' ', ':', '.', ',']))
        });
    if swarm {
        "Use overseer_start_swarm for this request if it calls for implementation. \
         Pass repo, category and the full objective including all constraints and checks. \
         Use the exact project name from Repositories. If it is ambiguous, ask which project. \
         A single agent is a different action. Never substitute one for a Swarm. \
         Report the proposal result and stop. The owner must approve the Swarm separately."
    } else {
        "Only when the owner explicitly asks for a Swarm to implement changes call overseer_start_swarm \
         with repo, category and objective. For an ordinary new coding task call overseer_start_agent directly \
         with repo, title and prompt. The prompt must tell the worker what to implement and how to verify it. \
         Do not print JSON or use overseer_propose for a new coding task. Workers inherit the local model. \
         Stop after submitting the proposal. Report the tool's actual response, including whether it was refused \
         or needs approval. Do not poll workers."
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mention_is_not_a_request_for_a_swarm() {
        for text in [
            "Start a swarm in Atlas",
            " Please START a local swarm: edit",
            "start a local Swarm",
        ] {
            assert!(guide(text).contains("Use overseer_start_swarm for this request"));
        }
        for text in [
            "Don't start a swarm",
            "Explain Start a Swarm",
            "Start a swarmbot",
            "Start a local agent",
        ] {
            assert_eq!(guide(text), guide(""));
        }
    }

    #[test]
    fn shorthand_accepts_one_complete_local_task_only() {
        let task = json!({"repo":"Studio", "title":"Totals", "prompt":"Add up won deals"});
        assert_eq!(start_actions(&task).unwrap()[0]["action"], "start");
        for extra in ["permission_mode", "model", "action", "harness", "workspace"] {
            let mut injected = task.clone();
            injected[extra] = json!("override");
            assert!(start_actions(&injected).is_err());
        }
        assert!(start_actions(&json!({"repo":"Studio","title":"Totals","prompt":" "})).is_err());
    }
}
