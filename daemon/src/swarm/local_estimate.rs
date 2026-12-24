//! Estimate the first ready local wave from daemon timings. A shared
//! inference slot can batch reports, but cannot decode two jobs at once.

use crate::store::Store;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};

/// Set the cold estimate to the worker wait budget until we have local samples.
pub(super) const WORKER_WAIT_MS: u64 = 120_000;

fn worker_time(store: &Store, model: &str) -> Result<(u64, &'static str)> {
    let sample: Option<u64> = store.conn.query_row(
        "SELECT MAX(duration) FROM (
            SELECT r.ended_ms-r.created_ms AS duration
            FROM swarm_worker_launches l JOIN runs r ON r.id=l.overseer_run_id
            WHERE r.model=?1 AND r.profile_id=?2 AND r.status='completed'
              AND r.ended_ms>r.created_ms ORDER BY r.ended_ms DESC LIMIT 8
        )",
        [model, crate::opencode_bridge::LOCAL_PROFILE],
        |row| row.get(0),
    )?;
    Ok(match sample {
        Some(ms) => (ms, "recent_local_workers"),
        None => (WORKER_WAIT_MS, "worker_wait_budget"),
    })
}

fn cost(ms: u64) -> Value {
    json!({"elapsed_ms":ms,"usage_milli":{"worker_seconds":ms}})
}

fn plan(ids: &[String], worker_ms: u64, delay: u64, width: u64) -> Value {
    // Charge every job for its own inference. The critical path includes
    // waiting for the other jobs sharing this model, with one inbox per wave.
    let elapsed = worker_ms.saturating_mul(width).saturating_add(delay);
    let mut workers = Vec::new();
    for id in ids {
        let mut worker = cost(worker_ms);
        worker["elapsed_ms"] = json!(elapsed);
        worker["id"] = json!(id);
        workers.push(worker);
    }

    json!({"planning":cost(0),"context":cost(0),"integration":cost(0),
        "review":cost(delay),"retries":cost(0),"workers":workers})
}

pub(super) fn expand(store: &Store, input: &Value, current: &Value) -> Result<Option<Value>> {
    let policy = &current["policy"]["effective"];
    let slots = policy["max_workers"].as_u64().unwrap_or(1);
    if slots < 2 {
        return Ok(None);
    }
    let jobs = input["jobs"]
        .as_array()
        .ok_or_else(|| anyhow!("expected jobs"))?;
    let limit = policy["ready_materialized_max"].as_u64().unwrap_or(100);
    let mut ids = Vec::new();
    let mut fully_claimed = true;
    let mut existing = store.conn.prepare(
        "SELECT 1 FROM swarm_jobs WHERE run_id=?1 AND id=?2 AND status NOT IN ('ready','reserved','running')"
    )?;
    for job in jobs {
        let id = job["id"]
            .as_str()
            .ok_or_else(|| anyhow!("missing local job id"))?;
        if job["deps"].as_array().is_some_and(|deps| !deps.is_empty())
            || existing.exists([current["id"].as_str(), Some(id)])?
        {
            continue;
        }
        fully_claimed &= job["resource_claims"]
            .as_array()
            .is_some_and(|a| !a.is_empty());
        ids.push(id.to_owned());
        if ids.len() as u64 >= slots.min(limit) {
            break;
        }
    }
    if ids.len() < 2 {
        return Ok(None);
    }

    let model = super::local::confirmed_model(current)
        .ok_or_else(|| anyhow!("missing approved local model"))?;
    let (worker_ms, source) = worker_time(store, model)?;
    let deadline = policy["deadline_ms"]
        .as_u64()
        .ok_or_else(|| anyhow!("missing deadline"))?;
    let allocation = deadline
        .checked_mul(slots)
        .ok_or_else(|| anyhow!("local allocation overflow"))?;
    let delay = super::director::MAX_DELAY_MS as u64;
    let width = ids.len() as u64;
    let estimate = json!({
        "independent": fully_claimed, "max_workers":slots,
        "allocation_milli":{"worker_seconds":allocation},
        "timing_source":source, "worker_ms":worker_ms,
        "serial":plan(&ids,worker_ms,delay,1),
        "parallel":plan(&ids,worker_ms,delay,width)
    });

    Ok(Some(estimate))
}

/// Save the actual comparison, including blocked plans, for the run receipt.
pub(super) fn check_deadline(
    current: &Value,
    estimate: &Value,
    result: &mut Value,
    now: i64,
) -> Result<()> {
    let created = current["created_ms"]
        .as_i64()
        .ok_or_else(|| anyhow!("missing local Swarm start time"))?;
    let deadline = current["policy"]["effective"]["deadline_ms"]
        .as_i64()
        .ok_or_else(|| anyhow!("missing local Swarm deadline"))?;
    let remaining = created.saturating_add(deadline).saturating_sub(now).max(0);
    result["remaining_ms"] = json!(remaining);
    result["timing_source"] = estimate["timing_source"].clone();
    result["worker_ms"] = estimate["worker_ms"].clone();
    let plan = match result["decision"].as_str() {
        Some("parallel") => "parallel",
        Some("serial") => "serial",
        _ => return Ok(()),
    };
    let elapsed = result[plan]["elapsed_ms"]
        .as_i64()
        .ok_or_else(|| anyhow!("missing local Swarm elapsed estimate"))?;
    result["estimated_ms"] = json!(elapsed);
    if elapsed > remaining {
        result["decision"] = json!("blocked");
        result["reason"] = json!("local_deadline_exceeded");
    }
    if !estimate["independent"].as_bool().unwrap_or(false) && result["reason"] == "dependent_jobs" {
        result["reason"] = json!("local_claims_required");
    }

    Ok(())
}
