//! Whole-Swarm owner attention (AC-286): the daemon's record of when a Swarm stops on a real
//! owner action after its director has exhausted the recovery it is allowed.
//!
//! Three stall reasons are that state. `planning_failed` (two failed planning or repair turns) and
//! `director_no_progress` (two director turns without material progress) cannot be cleared by
//! process recovery; only the owner can stop, redirect or revise the run (SWARM-48).
//! `serial_audit_reconciliation_required` is a serial audit the daemon could not continue safely:
//! its account ran out, its source changed, a review turn ended without a claim or a valid
//! completion, or a crash left it unknown whether the next turn's effect happened. The daemon marks
//! that turn blocked and never retries it, so only the owner's Stop clears it. The other stall
//! reasons (`director_termination_unknown`, `director_replacement_pending`) are the daemon's own
//! recovery of a supervised director's lease and stay quiet: it reattaches a director that is still
//! running and proves at startup a launch that never spawned, and a replacement waits only for the
//! old process's exit to be confirmed.
//! A run that reaches its deadline is stopped by the daemon (the owner set that deadline, and it
//! cannot be extended once passed), so nothing waits on the owner and it stays quiet too.
//!
//! Every stall happens inside a Swarm call or the serial audit's reconciliation, so those call
//! sites invoke [`observe`] afterwards. It compares the run's durable state with the last
//! `swarm_attention` event recorded for it and emits one `open` or `closed` edge: a replayed
//! call, a restart or a second observer never records the same edge twice, and a Swarm that stalls
//! again after the owner cleared it is a new need.

use crate::daemon::Daemon;
use anyhow::Result;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

/// Stall reasons that wait on the owner rather than on the daemon's own recovery.
pub const OWNER_STALLS: [&str; 3] = ["planning_failed", "director_no_progress", "serial_audit_reconciliation_required"];

static EDGES: Mutex<()> = Mutex::new(());

/// Whether a Swarm is stalled on an owner action right now.
pub fn stalled_on_owner(conn: &rusqlite::Connection, run: &str) -> bool {
    conn.query_row(
        "SELECT status, stall_reason FROM swarm_runs WHERE id=?1",
        [run],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
    )
    .optional()
    .ok()
    .flatten()
    .is_some_and(|(status, reason)| {
        status == "stalled" && reason.is_some_and(|reason| OWNER_STALLS.contains(&reason.as_str()))
    })
}

/// Record the run's attention edge, if it changed. Unknown runs are ignored.
pub fn observe(d: &Arc<Daemon>, run: &str) -> Result<()> {
    let _edges = EDGES.lock().unwrap_or_else(|e| e.into_inner());
    let (open, reason, generation, last) = {
        let store = d.store.lock().unwrap();
        let row: Option<(Option<String>, i64)> = store
            .conn
            .query_row(
                "SELECT stall_reason, generation FROM swarm_runs WHERE id=?1",
                [run],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((reason, generation)) = row else { return Ok(()) };
        let last: Option<String> = store
            .conn
            .query_row(
                "SELECT json_extract(payload,'$.state') FROM events WHERE kind='swarm_attention'
                 AND json_extract(payload,'$.swarm_run_id')=?1 ORDER BY seq DESC LIMIT 1",
                [run],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        (stalled_on_owner(&store.conn, run), reason, generation, last)
    };
    let was_open = last.as_deref() == Some("open");
    if open == was_open {
        return Ok(());
    }
    let payload: Value = if open {
        json!({"swarm_run_id": run, "state": "open", "reason": reason, "generation": generation})
    } else {
        json!({"swarm_run_id": run, "state": "closed", "generation": generation})
    };
    d.emit(None, None, "swarm_attention", "daemon", "exact", payload)?;
    Ok(())
}

/// The Swarm a call names, for the call sites that observe after each Swarm method.
pub fn named_run(p: &Value) -> Option<&str> {
    p["run_id"].as_str().or_else(|| p["id"].as_str())
}
