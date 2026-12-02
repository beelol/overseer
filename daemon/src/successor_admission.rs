//! Selected-cloud successors use the existing shared account/resource ledger.
//! No model/public label mints a task permission. Local and daemon-role compatibility
//! remains on its existing path; local resource qualification is a separate obligation.
use crate::{
    account_booking as booking,
    daemon::{now, Daemon},
    store::{Run, Store},
};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::Value;
use std::{io::Read, path::Path};

pub(crate) fn applies(d: &Daemon, predecessor: &Run, successor: &Run) -> Result<bool> {
    let provider_backed_opencode = successor.harness == "opencode"
        && successor.profile_id.as_deref().is_some_and(|profile| {
            let store = d.store.lock().unwrap();
            store.auto_account_generation(profile).ok().flatten().is_some()
                && store.latest_auto_quota(profile).ok().flatten().is_some()
        });
    Ok(
        (matches!(successor.harness.as_str(), "codex" | "codex-app" | "claude")
            || provider_backed_opencode)
            && d.own_read_only(&predecessor.id).is_none()
            && crate::account_selection::allowed_profiles(
                &d.store.lock().unwrap().conn,
                &predecessor.task_id,
            )?
            .is_some(),
    )
}

/// Called with the stable Stop and workspace boundaries held, before any snapshot
/// or spawn. Store is the innermost lock. The slot is held by the booking only.
pub(crate) fn insert(
    store: &Store,
    predecessor: &Run,
    successor: &Run,
    request_hash: &str,
    launch: &Value,
    completing_predecessor: bool,
) -> Result<Vec<(&'static str, usize)>> {
    let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate)?;
    let source = store
        .run(&predecessor.id)?
        .ok_or_else(|| anyhow!("successor source disappeared"))?;
    if source.task_id != successor.task_id
        || source.workspace_id != successor.workspace_id
        || source.process_generation != predecessor.process_generation
        || source.status != predecessor.status
        || matches!(
            source.status.as_str(),
            "starting" | "running" | "waiting_for_user" | "handed_off"
        )
    {
        bail!("successor source changed before admission");
    }
    // A status string is not proof a supervisor stopped. Keep its resource
    // occupancy until its actual recorded exit is present.
    if let Some((dir, _, _)) = store.run_process(&source.id)? {
        let read = |name: &str| -> Result<Vec<u8>> {
            let mut bytes = Vec::new();
            std::fs::File::open(Path::new(&dir).join(name))?
                .take(4097)
                .read_to_end(&mut bytes)?;
            if bytes.len() > 4096 {
                bail!("source supervisor receipt exceeds bound");
            }
            Ok(bytes)
        };
        let exit: crate::shim::ExitInfo = serde_json::from_slice(&read("exit.json")?)?;
        let info: crate::shim::ShimInfo = serde_json::from_slice(&read("shim.json")?)?;
        if info.shim_pid <= 1
            || info.child_pid <= 1
            || info.started_ms == 0
            || exit.ended_ms < info.started_ms
            || exit.ended_ms > now() as u64
            || crate::daemon::pid_alive(info.shim_pid)
            || crate::daemon::pid_alive(info.child_pid)
        {
            bail!("source supervisor and native process are not confirmed gone");
        }
    } else if source.process_generation > 0 {
        bail!("source supervisor outcome is unavailable");
    }
    let workspace = store
        .workspace(&source.workspace_id)?
        .ok_or_else(|| anyhow!("successor workspace disappeared"))?;
    if workspace.removed_ms.is_some()
        || workspace
            .owner_run_id
            .as_deref()
            .is_some_and(|id| id != source.id)
    {
        bail!("successor workspace owner changed");
    }
    let profile = successor
        .profile_id
        .as_deref()
        .ok_or_else(|| anyhow!("successor account missing"))?;
    crate::account_selection::require_profile(&tx, &source.task_id, Some(profile))?;
    let generation = store
        .auto_account_generation(profile)?
        .ok_or_else(|| anyhow!("successor account identity unknown"))?;
    // A completed predecessor keeps its historic outcome. Continuity atomically
    // transfers its stopped occupancy so admission cannot count two agent slots.
    if completing_predecessor {
        store.update_run_status(
            &source.id,
            "handed_off",
            Some("successor admission committed"),
            Some(now()),
        )?;
        booking::settle_shared_launch_run_in_tx(&tx, &source.id, true, now())?;
        // Existing Auto roots/children have a whole-account claim without a
        // launch intent. Release only this proved-stopped source's actual rows.
        tx.execute("UPDATE auto_pool_claims SET state='released',released_ms=?2
            WHERE work_unit_id IN (SELECT work_unit_id FROM auto_root_intents WHERE run_id=?1
                UNION SELECT work_unit_id FROM managed_work_units WHERE child_run_id=?1)
            AND NOT EXISTS(SELECT 1 FROM shared_booking_intents b WHERE b.work_unit_id=auto_pool_claims.work_unit_id)",
            params![source.id,now()])?;
    }
    let id = format!("successor/{request_hash}");
    let route = format!(
        "{}/{}",
        successor.harness,
        successor.model.as_deref().unwrap_or("default")
    );
    let bucket = crate::upper_draw::DrawBucket::agent(
        &successor.harness,
        successor.model.as_deref(),
        successor.effort.as_deref(),
    );
    let snapshot_seq = store.latest_auto_quota(profile)?.map(|q| q.event_seq);
    let account = booking::AccountBookingRequest {
        id: &id,
        request_hash,
        caller: "successor",
        route_id: &route,
        profile_id: profile,
        quota_profile_id: profile,
        account_generation: generation,
        quota_event_seq: snapshot_seq.unwrap_or(0),
        now_ms: now(),
        draw: booking::BookingDraw::Qualified(&bucket),
        allocation_remaining_milli: None,
    };
    match booking::book_successor_launch_in_tx(
        &tx,
        &booking::LaunchBookingRequest {
            account: &account,
            workspace_path: Some(&workspace.path),
            consume_agent_slot: true,
            launch_hash: request_hash,
        },
        &source.id,
        &source.task_id,
        snapshot_seq,
    )? {
        booking::LaunchBookingDecision::Booked(_) => {}
        booking::LaunchBookingDecision::Blocked(reason) => {
            bail!("successor shared admission blocked: {reason}")
        }
        booking::LaunchBookingDecision::Replayed(_) => {
            bail!("successor admission already exists; reconcile its recorded run")
        }
    }
    if !booking::claim_shared_launch_effects_in_tx(&tx, &id)? {
        bail!("successor effects already claimed");
    }
    store.insert_run(successor)?;
    store.set_workspace_owner(&workspace.id, Some(&successor.id))?;
    store.conn.execute(
        "UPDATE runs SET launch=?2 WHERE id=?1",
        params![successor.id, launch.to_string()],
    )?;
    booking::bind_shared_launch_run_in_tx(&tx, &id, &successor.id, now())?;
    let moved = if completing_predecessor {
        Daemon::adopt_successor_rows_in_tx(store, &source.id, &successor.id)?
    } else {
        Vec::new()
    };
    tx.commit()?;
    Ok(moved)
}

/// Atomically moves one stopped Auto root onto its exact credential-free
/// local endpoint pool. Local inference has no provider allowance and must
/// never create an account booking.
pub(crate) fn insert_local(
    store: &Store,
    predecessor: &Run,
    successor: &Run,
    route_id: &str,
    pool_id: &str,
    launch: &Value,
) -> Result<Vec<(&'static str, usize)>> {
    if successor.harness != "opencode" || !pool_id.starts_with("local-endpoint/") {
        bail!("invalid local successor admission");
    }
    let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate)?;
    let source = store
        .run(&predecessor.id)?
        .ok_or_else(|| anyhow!("successor source disappeared"))?;
    if source.task_id != successor.task_id
        || source.workspace_id != successor.workspace_id
        || source.process_generation != predecessor.process_generation
        || source.status != predecessor.status
        || matches!(
            source.status.as_str(),
            "starting" | "running" | "waiting_for_user" | "handed_off"
        )
    {
        bail!("successor source changed before admission");
    }
    if let Some((dir, _, _)) = store.run_process(&source.id)? {
        let read = |name: &str| -> Result<Vec<u8>> {
            let mut bytes = Vec::new();
            std::fs::File::open(Path::new(&dir).join(name))?
                .take(4097)
                .read_to_end(&mut bytes)?;
            if bytes.len() > 4096 {
                bail!("source supervisor receipt exceeds bound");
            }
            Ok(bytes)
        };
        let exit: crate::shim::ExitInfo = serde_json::from_slice(&read("exit.json")?)?;
        let info: crate::shim::ShimInfo = serde_json::from_slice(&read("shim.json")?)?;
        if info.shim_pid <= 1
            || info.child_pid <= 1
            || info.started_ms == 0
            || exit.ended_ms < info.started_ms
            || exit.ended_ms > now() as u64
            || crate::daemon::pid_alive(info.shim_pid)
            || crate::daemon::pid_alive(info.child_pid)
        {
            bail!("source supervisor and native process are not confirmed gone");
        }
    } else if source.process_generation > 0 {
        bail!("source supervisor outcome is unavailable");
    }
    let workspace = store
        .workspace(&source.workspace_id)?
        .ok_or_else(|| anyhow!("successor workspace disappeared"))?;
    if workspace.removed_ms.is_some()
        || workspace
            .owner_run_id
            .as_deref()
            .is_some_and(|id| id != source.id)
    {
        bail!("successor workspace owner changed");
    }
    // Local OpenCode has no subscription account to add to the reviewed cloud
    // account set. Keep the original source account authorized while the exact
    // frozen local route, checked-model policy and endpoint identity are
    // revalidated by the goal recovery boundary.
    crate::account_selection::require_profile(
        &tx,
        &source.task_id,
        source.profile_id.as_deref(),
    )?;
    let root: Option<(String, String, Option<i64>)> = tx
        .query_row(
            "WITH RECURSIVE lineage(id) AS (
               SELECT ?2 UNION
               SELECT h.predecessor FROM continuity_handoffs h JOIN lineage l ON h.successor=l.id
             )
             SELECT i.work_unit_id,i.route_id,i.account_generation
             FROM lineage l JOIN auto_root_intents i ON i.run_id=l.id AND i.task_id=?1 LIMIT 1",
            params![source.task_id, source.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((work_unit, _, _)) = root else {
        bail!("local successor needs the frozen Auto root");
    };
    // Transfer the proved-stopped predecessor's slot inside this transaction
    // before checking capacity, so a full app can replace one run with one
    // successor without briefly counting both. Any later refusal rolls back.
    store.update_run_status(
        &source.id,
        "handed_off",
        Some("local successor admission committed"),
        Some(now()),
    )?;
    booking::settle_shared_launch_run_in_tx(&tx, &source.id, true, now())?;
    if booking::app_slots_in_use(&tx)? >= booking::app_slot_limit(&tx)? {
        bail!("successor shared admission blocked: global_agent_limit");
    }
    if store.auto_pool_claimed(pool_id)? {
        bail!("local successor pool is already occupied");
    }
    tx.execute("INSERT INTO auto_pool_claims(work_unit_id,pool_id,account_generation,state,created_ms,released_ms)
        VALUES(?1,?2,NULL,'active',?3,NULL)
        ON CONFLICT(work_unit_id) DO UPDATE SET pool_id=excluded.pool_id,account_generation=NULL,
            state='active',created_ms=excluded.created_ms,released_ms=NULL",
        params![work_unit,pool_id,now()])?;
    store.insert_run(successor)?;
    store.set_workspace_owner(&workspace.id, Some(&successor.id))?;
    store.conn.execute(
        "UPDATE runs SET launch=?2 WHERE id=?1",
        params![successor.id, launch.to_string()],
    )?;
    tx.execute(
        "UPDATE auto_root_intents SET run_id=?2,route_id=?3,account_generation=NULL
        WHERE work_unit_id=?1",
        params![work_unit, successor.id, route_id],
    )?;
    tx.commit()?;
    // Goal/queue ownership moves immediately before launch, after the fixture
    // crash seam. Keeping it on the predecessor here lets startup retry the
    // exact durable admission and still honor a cancellation.
    Ok(Vec::new())
}

/// Settle a local admission that was durable but never launched because its
/// route failed current effect-boundary checks after restart.
pub(crate) fn settle_refused_local_replay(
    store: &Store,
    predecessor: &Run,
    error: &str,
) -> Result<bool> {
    let rows = {
        let mut stmt = store.conn.prepare(
            "SELECT id,launch,workspace_id FROM runs
             WHERE task_id=?1 AND harness='opencode' AND status='queued'
               AND process_generation=0 AND launch IS NOT NULL
             ORDER BY created_ms DESC LIMIT 8",
        )?;
        let rows = stmt.query_map([&predecessor.task_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    let mut reserved = None;
    for (id, encoded, workspace) in rows {
        let Ok(launch) = serde_json::from_str::<Value>(&encoded) else {
            continue;
        };
        let generic = launch.get("generic").unwrap_or(&launch);
        if generic["source_run_id"].as_str() == Some(predecessor.id.as_str()) {
            if reserved.replace((id, workspace)).is_some() {
                bail!("ambiguous refused local successor admission");
            }
        }
    }
    let Some((successor, workspace)) = reserved else {
        return Ok(false);
    };
    let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate)?;
    let root: (String, i64) = tx.query_row(
        "SELECT work_unit_id,decision_event_seq FROM auto_root_intents
         WHERE run_id=?1 AND task_id=?2",
        params![successor, predecessor.task_id], |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let payload: String = tx.query_row(
        "SELECT payload FROM events WHERE seq=?1", [root.1], |row| row.get(0),
    )?;
    let payload: Value = serde_json::from_str(&payload)?;
    let routes: Vec<crate::auto_select::Route> =
        serde_json::from_value(payload["selection_input"]["routes"].clone())?;
    let prior_route = routes.into_iter().find(|route|
        route.harness == predecessor.harness
            && predecessor.profile_id.as_deref() == Some(route.profile_id.as_str())
            && predecessor.model.as_deref() == Some(route.model.as_str()))
        .ok_or_else(|| anyhow!("refused local admission lost its predecessor route"))?;
    let generation = predecessor.profile_id.as_deref()
        .map(|profile| store.auto_account_generation(profile)).transpose()?.flatten();
    tx.execute(
        "UPDATE auto_root_intents SET run_id=?2,route_id=?3,account_generation=?4
         WHERE work_unit_id=?1",
        params![root.0, predecessor.id, prior_route.id, generation],
    )?;
    tx.execute(
        "UPDATE auto_pool_claims SET state='released',released_ms=?2
         WHERE work_unit_id=?1 AND state='active'",
        params![root.0, now()],
    )?;
    store.set_workspace_owner(&workspace, Some(&predecessor.id))?;
    let reason = format!("Reserved local recovery was refused before launch: {error}");
    store.update_run_status(&predecessor.id, "failed", Some(&reason), Some(now()))?;
    store.update_run_status(&successor, "failed", Some("local recovery refused before model turn"), Some(now()))?;
    crate::overseer::goals::stop_recovery_in_tx(store, &predecessor.id, &reason)?;
    tx.commit()?;
    Ok(true)
}

/// In-memory rollback receipt for this already-stopped predecessor only. This
/// is neither a second ledger nor authority to run: the Stop gate stays held.
pub(crate) struct OccupancyRollback {
    claims: Vec<(String, String, String, Option<i64>)>,
    intents: Vec<(String, i64, i64, Option<i64>, Option<String>, i64)>,
    root: Option<(String, String, Option<i64>, String)>,
}
impl OccupancyRollback {
    pub(crate) fn capture(store: &Store, source: &Run) -> Result<Self> {
        let claims = store
            .conn
            .prepare(
                "SELECT work_unit_id,pool_id,state,released_ms FROM auto_pool_claims
            WHERE work_unit_id IN (SELECT work_unit_id FROM auto_root_intents WHERE run_id=?1
                UNION SELECT work_unit_id FROM managed_work_units WHERE child_run_id=?1
                UNION SELECT work_unit_id FROM shared_booking_intents WHERE run_id=?1) LIMIT 9",
            )?
            .query_map([&source.id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let intents = store
            .conn
            .prepare(
                "SELECT work_unit_id,slot_held,writer_held,settled_ms,outcome,updated_ms
            FROM shared_booking_intents WHERE run_id=?1 LIMIT 2",
            )?
            .query_map([&source.id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if claims.len() > 8 || intents.len() > 1 {
            bail!("ambiguous predecessor admission");
        }
        let root = store
            .conn
            .query_row(
                "SELECT work_unit_id,route_id,account_generation,run_id
            FROM auto_root_intents WHERE run_id=?1",
                [&source.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        Ok(Self {
            claims,
            intents,
            root,
        })
    }
    /// Restore occupancy only after a confirmed pre-spawn failure. The caller
    /// has restored the actual original nullable workspace owner in this tx.
    pub(crate) fn restore(&self, store: &Store, source: &Run) -> Result<()> {
        if store.conn.is_autocommit() {
            bail!("occupancy rollback requires a transaction");
        }
        store.update_run_status(
            &source.id,
            &source.status,
            source.exit_reason.as_deref(),
            source.ended_ms,
        )?;
        if let Some((id, _, _, _)) = &self.root {
            if !self.claims.iter().any(|(claim, _, _, _)| claim == id) {
                store
                    .conn
                    .execute("DELETE FROM auto_pool_claims WHERE work_unit_id=?1", [id])?;
            }
        }
        for (id, pool, state, released) in &self.claims {
            store.conn.execute("UPDATE auto_pool_claims SET pool_id=?2,state=?3,released_ms=?4 WHERE work_unit_id=?1",
                params![id,pool,state,released])?;
        }
        if let Some((id, route, generation, run)) = &self.root {
            store.conn.execute(
                "UPDATE auto_root_intents SET route_id=?2,account_generation=?3,run_id=?4
                WHERE work_unit_id=?1",
                params![id, route, generation, run],
            )?;
        }
        for (id, slot, writer, settled, outcome, updated) in &self.intents {
            store.conn.execute(
                "UPDATE shared_booking_intents SET slot_held=?2,writer_held=?3,
                settled_ms=?4,outcome=?5,updated_ms=?6 WHERE work_unit_id=?1",
                params![id, slot, writer, settled, outcome, updated],
            )?;
        }
        Ok(())
    }
}
