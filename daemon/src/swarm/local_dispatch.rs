//! Local directors share an inference slot with their workers. Collect a wave
//! in one call so the first worker cannot monopolize the model before the
//! director asks for the second. Each launch still goes through admission.

use super::{get, native};
use crate::daemon::Daemon;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc};

pub(super) fn schema(limit: u64) -> Value {
    json!({
        "type":"object","additionalProperties":false,
        "properties":{"job_ids":{"type":"array","minItems":1,"maxItems":limit,
            "uniqueItems":true,"items":{"type":"string","minLength":1}}},
        "required":["job_ids"]
    })
}

/// Resolve the whole request against one plan before starting any job.
/// Admission still checks the revision and live constraints on every launch.
fn assignments(
    store: &crate::store::Store,
    run: &str,
    revision: i64,
    input: &Value,
) -> Result<Vec<Value>> {
    let current = get(store, run)?;
    if super::local::confirmed_model(&current).is_none() || current["revision"] != revision {
        bail!("batch dispatch requires the current approved local plan");
    }
    let limit = current["policy"]["effective"]["max_workers"]
        .as_u64()
        .unwrap_or(1);
    let ids = input["job_ids"]
        .as_array()
        .ok_or_else(|| anyhow!("supply a job_ids array"))?;
    if input.as_object().is_none_or(|obj| obj.len() != 1)
        || ids.is_empty()
        || ids.len() as u64 > limit
    {
        bail!("supply only job_ids with 1 to {limit} entries");
    }
    let mut select = store.conn.prepare(
        "SELECT title,acceptance FROM swarm_jobs WHERE run_id=?1 AND id=?2 AND status!='superseded'",
    )?;
    let mut jobs = Vec::new();
    let mut seen = HashSet::new();
    for id in ids {
        let id = id
            .as_str()
            .ok_or_else(|| anyhow!("job_ids must be strings"))?;
        if !seen.insert(id) {
            bail!("duplicate job in dispatch");
        }
        let (title, acceptance): (String, String) = select
            .query_row([run, id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| match e {
                rusqlite::Error::QueryReturnedNoRows => {
                    anyhow!("dispatch only known job_ids from the plan")
                }
                other => other.into(),
            })?;
        jobs.push(json!({"job_id":id,"brief":format!("{title}. {acceptance}")}));
    }
    Ok(jobs)
}

pub(super) fn launch(
    d: &Arc<Daemon>,
    run: &str,
    generation: i64,
    token: &str,
    revision: i64,
    input: &Value,
) -> Result<Value> {
    let jobs = assignments(&d.store.lock().unwrap(), run, revision, input)?;
    let mut started = Vec::new();
    for job in &jobs {
        // Admission rechecks the revision, dependencies, worker limit, claims,
        // benefit, power and memory for each launch. Never retry on refusal.
        let mut result = match native::dispatch(d, run, generation, token, revision, job) {
            Ok(result) => result,
            Err(err) if started.is_empty() => return Err(err),
            Err(err) => json!({"status":"blocked","reason":err.to_string()}),
        };
        result["job_id"] = job["job_id"].clone();
        if result["status"] != "launched" {
            if started.is_empty() {
                return Ok(result);
            }
            return Ok(
                json!({"status":"partial","jobs":started,"stopped_at":result,
                "next":"Collect launched jobs with overseer_swarm_inbox. Check the blocked job before any further dispatch."}),
            );
        }
        started.push(
            json!({"job_id":job["job_id"],"worker_run_id":result["worker_run_id"],
            "duplicate":result["duplicate"]==true}),
        );
    }
    Ok(json!({"status":"launched","jobs":started,
        "next":"Call overseer_swarm_inbox now. Review each reported result with overseer_swarm_decide."}))
}
