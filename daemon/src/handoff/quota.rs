//! Automatic usage-limit recovery cannot rotate to another login at the same provider.

use super::{provider_for_run, provider_of, Daemon, Run, Target};
use crate::daemon::now;
use anyhow::Result;
use std::collections::BTreeSet;

/// Include providers already left while continuing this step, even across a daemon restart.
pub(crate) fn excluded_providers(d: &Daemon, run: &Run) -> Result<BTreeSet<&'static str>> {
    let mut excluded = prior_providers(d, run)?;
    excluded.insert(provider_for_run(run));
    Ok(excluded)
}

/// A later network failure or sign-out cannot turn a quota fallback into a round trip.
pub(super) fn prior_providers(d: &Daemon, run: &Run) -> Result<BTreeSet<&'static str>> {
    let mut excluded = BTreeSet::new();
    let store = d.store.lock().unwrap();
    let mut stmt = store.conn.prepare(
        "SELECT DISTINCT json_extract(e.payload,'$.from.harness')
         FROM events e WHERE e.task_id=?1 AND e.kind='account_switch'
           AND json_extract(e.payload,'$.reason')='limit'
           AND (json_extract(e.payload,'$.resets_at_ms') > ?2 OR (
             json_extract(e.payload,'$.resets_at_ms') IS NULL
             AND NOT EXISTS (SELECT 1 FROM turns t JOIN runs r ON r.id=t.run_id
                 WHERE r.task_id=e.task_id AND t.status='completed' AND t.ended_ms>=e.ts)))",
    )?;
    let rows = stmt.query_map(rusqlite::params![run.task_id, now()], |row| {
        row.get::<_, Option<String>>(0)
    })?;
    for row in rows {
        if let Some(harness) = row? {
            excluded.insert(provider_of(&harness));
        }
    }
    Ok(excluded)
}

/// A proposal can arrive before the failure card or while the original turn is parked.
pub(crate) fn at_limit(d: &Daemon, run: &Run) -> Result<bool> {
    if run.status != "failed" && !super::WAITING.contains(&run.status.as_str()) {
        return Ok(false);
    }
    let store = d.store.lock().unwrap();
    let limited = store.conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM continuity_waits WHERE run_id=?1 AND kind='quota')
           OR EXISTS(SELECT 1 FROM events WHERE run_id=?1 AND kind='error' AND source='harness'
              AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE run_id=?1 AND kind='turn_started'),0)
              AND json_extract(payload,'$.class') IN ('quota','rate_limit')
              AND COALESCE(json_extract(payload,'$.semantic_authority'),1)=1
              AND COALESCE(json_extract(payload,'$.resets_at_ms') > ?2,1))",
        rusqlite::params![run.id, now()], |row| row.get(0),
    )?;
    Ok(limited)
}

/// Codex OSS uses a local runtime even though its executable also runs cloud accounts.
pub(super) fn blocked_target(excluded: &BTreeSet<&str>, target: &Target) -> bool {
    if target.to == "local"
        && target.profile_id.as_deref() == Some(crate::continuity::LOCAL_CODEX_PROFILE)
    {
        return false;
    }
    excluded.contains(provider_of(&target.harness))
}

/// Apply the same rule before in-place switches, reserved successors and model-proposed moves.
pub(super) fn require_allowed(d: &Daemon, run: &Run, target: &Target, reason: &str) -> Result<()> {
    // A model-scoped goal fallback can stay on its already approved account.
    if run.profile_id.is_some() && target.profile_id == run.profile_id {
        return Ok(());
    }
    let excluded =
        if reason.starts_with("quota_exhausted:") || reason == "goal_recovery" || at_limit(d, run)?
        {
            excluded_providers(d, run)?
        } else {
            prior_providers(d, run)?
        };
    if blocked_target(&excluded, target) {
        return Err(crate::server::ProtoError::new(
            "quota_provider_blocked",
            "Overseer cannot automatically switch accounts with the same provider at a usage limit. Wait for the reset or choose a different provider.",
        ).into());
    }
    Ok(())
}

/// Before the first turn the old daemon could have atomically moved the queue and
/// workspace onto a now-forbidden login. Return them to the original wait exactly
/// once. A live process, a committed handoff or an intervening Stop always wins.
pub(super) fn restore_wait(d: &std::sync::Arc<Daemon>, run: &Run, successor: &str) -> Result<()> {
    let stop = d.work_unit_gate(&format!("handoff-stop:{}", run.task_id));
    let _stop = stop.lock().unwrap();
    let queue = d.work_unit_gate(&format!("queue:{successor}"));
    let _queue = queue.lock().unwrap();
    let workspace = d.workspace_gate(&run.workspace_id);
    let moved = {
        let _workspace = workspace.lock().unwrap();
        let store = d.store.lock().unwrap();
        let tx = store.conn.unchecked_transaction()?;
        let reserved = tx.prepare(
            "SELECT 1 FROM continuity_recoveries c
             JOIN continuity_waits w ON w.run_id=c.predecessor AND w.turn_id=c.turn_id
             JOIN runs p ON p.id=c.predecessor AND p.process_generation=c.process_generation
             JOIN runs s ON s.id=c.successor AND s.task_id=p.task_id AND s.workspace_id=p.workspace_id
             JOIN workspaces ws ON ws.id=s.workspace_id AND ws.owner_run_id=s.id
             WHERE p.id=?1 AND p.status='handed_off' AND s.id=?2
               AND s.status='queued' AND s.process_generation=0 AND s.run_dir IS NULL
               AND NOT EXISTS(SELECT 1 FROM continuity_handoffs WHERE predecessor=p.id)",
        )?.exists(rusqlite::params![run.id, successor])?;
        if !reserved {
            return Ok(());
        }
        crate::account_booking::settle_shared_launch_run_in_tx(&tx, successor, true, now())?;
        store.update_run_status(
            successor,
            "failed",
            Some("Account switch refused before launch at a usage limit"),
            Some(now()),
        )?;
        store.set_workspace_owner(&run.workspace_id, Some(&run.id))?;
        let moved = Daemon::adopt_successor_rows_in_tx(&store, successor, &run.id)?;
        tx.execute(
            "UPDATE overseer_sessions SET run_id=?1 WHERE run_id=?2",
            rusqlite::params![run.id, successor],
        )?;
        tx.execute(
            "DELETE FROM continuity_recoveries WHERE predecessor=?1",
            [&run.id],
        )?;
        store.update_run_status(
            &run.id,
            super::WAITING_FOR_CONNECTION,
            Some("Waiting for an eligible provider or a usage limit reset"),
            None,
        )?;
        tx.commit()?;
        moved
    };
    d.publish_successor_adoption(successor, &run.id, moved)?;
    d.emit(Some(&run.task_id), Some(&run.id), "status", "daemon", "exact", serde_json::json!({
        "status": super::WAITING_FOR_CONNECTION, "kind": "quota", "message_kept": true,
        "reason": "A saved switch to another account with this provider was cancelled before launch."
    }))?;
    Ok(())
}
