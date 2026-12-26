//! Local workers share the director's model. Reserve room for independent
//! contexts and check the current load again before increasing concurrency.
use crate::{daemon::Daemon, sys::Pressure};
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

#[cfg(target_os = "macos")]
fn power_status(query: &str) -> Option<String> {
    let output = std::process::Command::new("/usr/bin/pmset")
        .args(["-g", query])
        .env("LC_ALL", "C")
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

/// A manual limit can permit use on battery. A thermal warning always
/// prevents expansion. Never run a power probe while holding the store lock.
pub(super) fn power_refusal(automatic: bool) -> Option<&'static str> {
    if let Ok(source) = crate::test_hooks::var("OVERSEER_TEST_POWER_SOURCE") {
        return match source.as_str() {
            "hot" => Some("local_thermal_warning"),
            "ac" => None,
            _ if automatic => Some("local_power_saving"),
            _ => None,
        };
    }
    #[cfg(target_os = "macos")]
    {
        if automatic
            && !power_status("batt").is_some_and(|s| {
                s.lines().next().map(str::trim) == Some("Now drawing from 'AC Power'")
            })
        {
            return Some("local_power_saving");
        }
        if !power_status("therm").is_some_and(|s| {
            s.contains("No thermal warning level has been recorded")
                && s.contains("No performance warning level has been recorded")
                && s.lines().all(|line| {
                    let Some((name, value)) = line.split_once('=') else {
                        return true;
                    };
                    !matches!(name.trim(), "CPU_Speed_Limit" | "CPU_Scheduler_Limit")
                        || value.trim() == "100"
                })
        }) {
            return Some("local_thermal_warning");
        }
        None
    }
    #[cfg(not(target_os = "macos"))]
    automatic.then_some("local_power_saving")
}

fn fits(budget: u64, ceiling: u64, bytes: u64, extra: u64, loaded: bool) -> bool {
    let total = bytes.saturating_add(extra);
    bytes > 0 && extra > 0 && total <= ceiling && (if loaded { extra } else { total }) <= budget
}

pub(super) fn room_for_two(inventory: &Value, fit: &Value) -> bool {
    let budget = &inventory["budget"];
    budget["pressure"] == "normal"
        && fits(
            budget["budget"].as_u64().unwrap_or(0),
            budget["ceiling_share"].as_u64().unwrap_or(0),
            fit["bytes"].as_u64().unwrap_or(0),
            fit["context_bytes"].as_u64().unwrap_or(0),
            fit["already_loaded"] == true,
        )
}

/// Once a start commits, its confirmed policy is part of its idempotency
/// key. Replaying that same request on battery must not create a second run.
/// A new confirmation still has to match a freshly computed preview.
pub(super) fn automatic_limit(d: &Daemon, request: &Value, room: bool) -> Result<u64> {
    let saved_limit = {
        let store = d.store.lock().unwrap();
        if let (Some(id), Some(digest)) = (
            request["request_id"].as_str(),
            request["confirm_readback_sha256"].as_str(),
        ) {
            let previous: Option<u64> = store
                .conn
                .query_row(
                    "SELECT json_extract(c.readback,'$.ceiling.max_workers')
                 FROM swarm_create_requests r JOIN swarm_start_confirmations c ON c.run_id=r.run_id
                 WHERE r.request_scope=?1 AND r.request_id=?2 AND c.readback_sha256=?3
                 AND json_extract(c.readback,'$.ceiling.automatic')=1",
                    params![
                        request["request_scope"].as_str().unwrap_or("local"),
                        id,
                        digest
                    ],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(limit) = previous {
                return Ok(limit);
            }
        }
        let category = super::required(request, "category")?.trim();
        let (policy, _) = super::settings::resolve(&store, category, None, None)?;
        policy["effective"]["max_workers"].as_u64().unwrap_or(1)
    };
    Ok(
        if room && saved_limit > 1 && power_refusal(true).is_none() {
            2
        } else {
            1
        },
    )
}

pub(super) fn parallel_refusal(
    conn: &Connection,
    current: &Value,
    active: i64,
    claims: &[(String, String)],
) -> Result<Option<&'static str>> {
    if claims.is_empty() {
        return Ok(Some("local_claims_required"));
    }
    let mut stmt = conn.prepare(
        "SELECT c.resource,c.mode FROM swarm_attempts a
         LEFT JOIN swarm_claims c ON c.run_id=a.run_id AND c.job_id=a.job_id AND c.status='active'
         WHERE a.run_id=?1 AND a.status='registered'",
    )?;
    let mut rows = stmt.query([current["id"].as_str()])?;
    while let Some(row) = rows.next()? {
        let Some(path) = row.get::<_, Option<String>>(0)? else {
            return Ok(Some("local_claims_required"));
        };
        let mode: String = row.get(1)?;
        if claims.iter().any(|(resource, access)| {
            (mode == "write" || access == "write") && crate::claims::overlaps(&path, resource)
        }) {
            return Ok(Some("resource_conflict"));
        }
    }

    memory_refusal(conn, current, active)
}

pub(super) fn memory_refusal(
    conn: &Connection,
    current: &Value,
    active: i64,
) -> Result<Option<&'static str>> {
    let Ok(memory) = crate::sys::memory() else {
        return Ok(Some("local_memory_headroom"));
    };
    let opts = crate::continuity::load_settings_with_conn(conn).pick_options(false);
    let budget = crate::local::budget(&memory, &opts, 0);
    let extra = current["start"]["readback"]["ceiling"]["context_bytes"]
        .as_u64()
        .unwrap_or(0)
        .saturating_mul(active as u64);
    let resident = conn
        .query_row(
            // A cold launch can outgrow its estimate. A warm launch already
            // records measured bytes. Count shared weights just once.
            "SELECT MAX(CASE kind
                 WHEN 'local_load' THEN json_extract(payload,'$.measured.size')
                 ELSE json_extract(payload,'$.bytes') END)
             FROM events WHERE run_id=?1 AND kind IN ('local_model','local_load')",
            [current["director"]["overseer_run_id"].as_str()],
            |row| row.get::<_, Option<u64>>(0),
        )?
        .unwrap_or(0);
    if memory.pressure != Pressure::Normal
        || !fits(budget.budget, budget.ceiling_share, resident, extra, true)
    {
        return Ok(Some("local_memory_headroom"));
    }
    Ok(None)
}
