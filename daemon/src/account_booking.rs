//! One daemon-owned account commitment boundary for ordinary, Auto and Swarm work.

use crate::auto_quota::QuotaSnapshot;
use crate::store::Store;
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

/// Where a booking's upper draw comes from. It is in thousandths of a
/// reported percentage point for every window of the cited structured
/// observation; a token count or estimated credit amount is never one.
#[derive(Clone, Copy)]
pub enum BookingDraw<'a> {
    /// Supplied by a fixture caller (behind `OVERSEER_SHARED_BOOKING_FIXTURE_API`).
    Fixture(&'a [i64]),
    /// Computed in the booking's own transaction from the account's recorded
    /// observations around isolated runs of this bucket
    /// (`upper_draw::qualified_upper_draw_in_tx`); unknown refuses the booking.
    Qualified(&'a crate::upper_draw::DrawBucket),
}

pub struct AccountBookingRequest<'a> {
    pub id: &'a str,
    pub request_hash: &'a str,
    pub caller: &'a str,
    pub route_id: &'a str,
    pub profile_id: &'a str,
    pub quota_profile_id: &'a str,
    pub account_generation: i64,
    pub quota_event_seq: i64,
    pub now_ms: i64,
    pub draw: BookingDraw<'a>,
    pub allocation_remaining_milli: Option<&'a [i64]>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum BookingDecision {
    Booked,
    Replayed,
    Blocked(&'static str),
}

pub struct LaunchBookingRequest<'a> {
    pub account: &'a AccountBookingRequest<'a>,
    pub workspace_path: Option<&'a str>,
    pub consume_agent_slot: bool,
    /// Binds the caller's durable permission/launch inputs. The shared
    /// service also hashes the resource fields; this is not a spawn command.
    pub launch_hash: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct SharedLaunchIntent {
    pub work_unit_id: String,
    pub route_id: String,
    pub profile_id: String,
    pub account_generation: i64,
    pub phase: String,
    pub workspace_path: Option<String>,
    pub slot_held: bool,
    pub writer_held: bool,
    pub effects_claimed_ms: Option<i64>,
    /// The run this launch became. From binding on, that run is counted
    /// through this intent's holds and never again as an unbound run.
    pub run_id: Option<String>,
    pub settled_ms: Option<i64>,
    /// `released_unclaimed`, `effects_uncertain`, `not_started`, `settled`
    /// or `observed_after_settlement`; None while the launch is in progress.
    pub outcome: Option<String>,
}

/// Statuses in which a run may still own a process, its workspace and an
/// app slot. `unknown` and `disconnected` stay held until the daemon has
/// confirmed that the supervisor and the harness are gone.
const HOLDING_STATUSES: &str = "'queued','starting','running','waiting_for_user',
    'waiting_for_connection','waiting_for_memory','unknown','disconnected'";

/// An intent still holds its flagged slot/writer: it is unsettled and either
/// not yet bound, or bound to a run that may still own a process.
fn held_intent_sql(alias: &str) -> String {
    format!(
        "{alias}.settled_ms IS NULL AND ({alias}.run_id IS NULL OR EXISTS(SELECT 1 FROM runs hr
        WHERE hr.id={alias}.run_id AND (hr.status IN ({HOLDING_STATUSES})
            OR EXISTS(SELECT 1 FROM turns ht WHERE ht.run_id=hr.id
                AND ht.status='running' AND ht.ended_ms IS NULL))))"
    )
}

/// A run bound to a booking is counted through that booking only. After a
/// confirmed settlement, a lost (`disconnected`/`unknown`) bound run holds
/// nothing; a later follow-up that reactivates it counts as ordinary work.
fn unbound_run_sql(alias: &str) -> String {
    format!(
        "NOT EXISTS(SELECT 1 FROM shared_booking_intents bb WHERE bb.run_id={alias}.id
        AND (bb.settled_ms IS NULL OR {alias}.status IN ('disconnected','unknown')))"
    )
}

/// The app-wide agent ceiling (`agents.max_active`, default 9).
pub fn app_slot_limit(conn: &Connection) -> Result<i64> {
    let setting: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key='agents.max_active'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    match setting {
        None => Ok(9),
        Some(value) => value
            .parse::<i64>()
            .ok()
            .filter(|n| (1..=256).contains(n))
            .ok_or_else(|| anyhow!("invalid app agent limit")),
    }
}

/// The work unit id of the shared booking that holds a Swarm worker
/// attempt's account commitment and app slot.
pub fn swarm_attempt_booking_id(attempt_id: &str) -> String {
    format!("swarm/{attempt_id}")
}

/// The one count of app slots in use, consulted by every admission path
/// (ordinary starts and follow-ups, Auto roots and children, Swarm directors
/// and workers, booked starts) inside its own admission transaction. Each
/// occupant is counted exactly once, by the first rule that holds it:
///
/// 1. a durable slot hold taken before an ordinary start's or a follow-up's
///    run row exists (`app_slot_holds`, deleted in the commit that inserts
///    the run, and cleared at startup: the old daemon's requests are gone);
/// 2. a shared booking that holds a slot (`slot_held`), bound or not, until
///    its run is confirmed to have no process;
/// 3. an Auto child admitted but not yet recorded as a managed child;
/// 4. a registered Swarm worker attempt whose booking does not hold a slot
///    (an unbooked fixture worker, or a booking already settled);
/// 5. an active Swarm category's director slot;
/// 6. any other top-level or managed-delegation run that may still own a
///    process (including `unknown`/`disconnected`), except Overseer's own
///    coordinating run, which by the Swarm/Auto contract holds no slot.
///
/// A director run bound to a booking that took no slot
/// (`consume_agent_slot: false`) is counted by rule 5 while its category is
/// active and by rule 6 while it is still planning, never twice.
pub fn app_slots_in_use(conn: &Connection) -> Result<i64> {
    let held = held_intent_sql("b");
    let swarm_held = held_intent_sql("sb");
    Ok(conn.query_row(
        &format!(
            "SELECT
            (SELECT COUNT(*) FROM app_slot_holds)
          + (SELECT COUNT(*) FROM shared_booking_intents b WHERE b.slot_held=1 AND {held})
          + (SELECT COUNT(*) FROM auto_launch_intents i
               JOIN auto_pool_claims c ON c.work_unit_id=i.work_unit_id
               WHERE c.state IN ('active','uncertain')
               AND NOT EXISTS(SELECT 1 FROM managed_work_units m WHERE m.work_unit_id=i.work_unit_id))
          + (SELECT COUNT(*) FROM swarm_attempts a
               WHERE a.status='registered' AND a.executor='worker'
               AND NOT EXISTS(SELECT 1 FROM shared_booking_intents sb
                   WHERE sb.work_unit_id='swarm/'||a.id AND sb.slot_held=1 AND {swarm_held}))
          + (SELECT COUNT(*) FROM swarm_runs WHERE status IN ('running','paused','stalled','stopping'))
          + (SELECT COUNT(*) FROM runs r
               WHERE (r.parent_run_id IS NULL OR r.relation_source='managed-delegation')
               AND (r.status IN ({HOLDING_STATUSES})
                   OR EXISTS(SELECT 1 FROM turns t WHERE t.run_id=r.id
                       AND t.status='running' AND t.ended_ms IS NULL))
               AND NOT EXISTS(SELECT 1 FROM shared_booking_intents bb WHERE bb.run_id=r.id
                   AND ((bb.settled_ms IS NULL AND bb.slot_held=1)
                     OR (bb.settled_ms IS NOT NULL AND r.status IN ('disconnected','unknown'))))
               AND NOT EXISTS(SELECT 1 FROM run_roles rr WHERE rr.run_id=r.id AND rr.role='overseer')
               AND NOT EXISTS(SELECT 1 FROM swarm_worker_launches l
                   JOIN swarm_attempts wa ON wa.id=l.attempt_id
                   WHERE l.overseer_run_id=r.id AND wa.status='registered')
               AND NOT EXISTS(SELECT 1 FROM swarm_director_owners o
                   JOIN swarm_runs s ON s.id=o.run_id
                   WHERE o.overseer_run_id=r.id
                   AND s.status IN ('running','paused','stalled','stopping')))"
        ),
        [],
        |row| row.get(0),
    )?)
}

#[derive(Debug, PartialEq, Eq)]
pub enum SlotHold {
    Held,
    Full { active: i64, limit: i64 },
}

/// Take a durable app-slot hold for an admission whose run row does not
/// exist yet (an ordinary start before its workspace is prepared, a
/// follow-up that reactivates an ended run). Call inside an IMMEDIATE
/// transaction; the hold is deleted in the commit that inserts the run.
pub fn hold_app_slot_in_tx(conn: &Connection, id: &str, kind: &str, now_ms: i64) -> Result<SlotHold> {
    if conn.is_autocommit() {
        return Err(anyhow!("an app slot hold requires an admission transaction"));
    }
    let active = app_slots_in_use(conn)?;
    let limit = app_slot_limit(conn)?;
    if active >= limit {
        return Ok(SlotHold::Full { active, limit });
    }
    conn.execute(
        "INSERT INTO app_slot_holds(id,kind,created_ms) VALUES(?1,?2,?3)",
        params![id, kind, now_ms],
    )?;
    Ok(SlotHold::Held)
}

/// A booked Swarm worker whose attempt is no longer registered (cancelled,
/// failed or finished before its launch claimed effects) never requested an
/// effect: release its booking with its slot and account commitment. Called
/// in the admission and startup transactions, so a Swarm attempt and its
/// booking never disagree for longer than one admission.
pub fn release_orphaned_swarm_bookings_in_tx(conn: &Connection, now_ms: i64) -> Result<usize> {
    let orphaned: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT b.work_unit_id FROM shared_booking_intents b
            WHERE b.caller='swarm' AND b.phase='booked' AND b.effects_claimed_ms IS NULL
              AND b.launch_hash IS NOT NULL
              AND NOT EXISTS(SELECT 1 FROM swarm_attempts a
                  WHERE 'swarm/'||a.id=b.work_unit_id AND a.status='registered')
            ORDER BY b.work_unit_id",
        )?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for id in &orphaned {
        conn.execute(
            "UPDATE shared_booking_intents SET phase='released',slot_held=0,writer_held=0,
            outcome='released_unclaimed',updated_ms=?2 WHERE work_unit_id=?1",
            params![id, now_ms],
        )?;
        conn.execute(
            "UPDATE auto_pool_claims SET state='released',released_ms=?2
            WHERE work_unit_id=?1 AND state IN ('active','uncertain')",
            params![id, now_ms],
        )?;
    }
    Ok(orphaned.len())
}

/// One window of the structured observation a booking must cite: its pool,
/// its window key and its reported remaining allowance in thousandths of a
/// percentage point. None when the cited observation is not the latest for
/// that profile's account (the booking would refuse it anyway).
pub fn cited_windows_in_tx(
    conn: &Connection,
    quota_profile_id: &str,
    quota_event_seq: i64,
) -> Result<Option<Vec<(String, String, i64)>>> {
    let fingerprint: Option<String> = conn
        .query_row(
            "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
            [quota_profile_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(fingerprint) = fingerprint else {
        return Ok(None);
    };
    let observation: Option<(i64, String)> = conn
        .query_row(
            "SELECT event_seq,snapshot FROM auto_quota_observations WHERE pool_id=?1
         ORDER BY observed_ms DESC,event_seq DESC LIMIT 1",
            [quota_profile_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((event_seq, encoded)) = observation else {
        return Ok(None);
    };
    if event_seq != quota_event_seq {
        return Ok(None);
    }
    let quota: QuotaSnapshot = serde_json::from_str(&encoded)?;
    let pool = format!("account/{fingerprint}");
    let mut windows = Vec::with_capacity(quota.windows.len());
    for window in &quota.windows {
        if !window.used_percent.is_finite() || !(0.0..=100.0).contains(&window.used_percent) {
            return Ok(None);
        }
        windows.push((
            pool.clone(),
            window_key(window)?,
            ((100.0 - window.used_percent) * 1000.0).floor() as i64,
        ));
    }
    Ok(Some(windows))
}

#[derive(Debug, PartialEq, Eq)]
pub enum LaunchBookingDecision {
    Booked(SharedLaunchIntent),
    Replayed(SharedLaunchIntent),
    Blocked(&'static str),
}

fn launch_intent(conn: &Connection, id: &str) -> Result<Option<SharedLaunchIntent>> {
    Ok(conn
        .query_row(
            "SELECT work_unit_id,route_id,profile_id,account_generation,phase,
        workspace_path,slot_held,writer_held,effects_claimed_ms,run_id,settled_ms,outcome
        FROM shared_booking_intents WHERE work_unit_id=?1 AND launch_hash IS NOT NULL",
            [id],
            |row| {
                Ok(SharedLaunchIntent {
                    work_unit_id: row.get(0)?,
                    route_id: row.get(1)?,
                    profile_id: row.get(2)?,
                    account_generation: row.get(3)?,
                    phase: row.get(4)?,
                    workspace_path: row.get(5)?,
                    slot_held: row.get(6)?,
                    writer_held: row.get(7)?,
                    effects_claimed_ms: row.get(8)?,
                    run_id: row.get(9)?,
                    settled_ms: row.get(10)?,
                    outcome: row.get(11)?,
                })
            },
        )
        .optional()?)
}

/// Private authority for a launch whose native run has not been inserted yet.
/// Worker identity survives director replacement; director identity does not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SwarmLaunchAuthority {
    Worker { run: String, attempt: String },
    Director { run: String, generation: i64 },
}

// Final claims hold an IMMEDIATE transaction. Force the migrated per-attempt
// admission index instead of SQLite's equally ranked run-wide primary key;
// all admission identity/hash checks still apply after this candidate lookup.
const SWARM_WORKER_AUTHORITY_SQL: &str = "SELECT a.run_id,a.id,d.request_sha256,b.launch_hash,
        b.workspace_path,b.slot_held FROM shared_booking_intents b
        JOIN swarm_attempts a ON b.work_unit_id='swarm/'||a.id
        JOIN swarm_admissions d INDEXED BY swarm_admissions_attempt
        ON d.attempt_id=a.id AND d.run_id=a.run_id AND d.job_id=a.job_id
        JOIN swarm_jobs j ON j.run_id=a.run_id AND j.id=a.job_id
        WHERE b.work_unit_id=?1 AND a.id=?2 AND b.caller='swarm' AND a.status='registered'
        AND a.executor='worker' AND a.revision=j.plan_revision
        AND d.target_profile_id=b.profile_id AND d.target_id=b.route_id
        AND d.target_harness IN ('claude','codex','codex-app','opencode')";

fn worker_launch_authority(
    conn: &Connection,
    id: &str,
    attempt: &str,
) -> Result<SwarmLaunchAuthority> {
    // Use the stored attempt's primary key. The actual stored admission,
    // attempt, job revision and exact booked route/profile/hash must all agree.
    // Neither candidate spelling nor an ID prefix supplies authority.
    let mut stmt = conn.prepare(SWARM_WORKER_AUTHORITY_SQL)?;
    let rows = stmt
        .query_map(params![id, attempt], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, bool>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let qualified = rows
        .into_iter()
        .filter_map(|(run, attempt, request, launch, workspace, slot)| {
            // launch_hash stores the existing resource hash, not the raw request.
            let resource = serde_json::to_vec(&(request, workspace, slot)).ok()?;
            (format!("{:x}", Sha256::digest(resource)) == launch).then_some((run, attempt))
        })
        .collect::<Vec<_>>();
    let [(run, attempt)] = qualified.as_slice() else {
        return Err(anyhow!(
            "Swarm launch has no unique registered admission authority"
        ));
    };
    Ok(SwarmLaunchAuthority::Worker {
        run: run.clone(),
        attempt: attempt.clone(),
    })
}

fn require_swarm_launch_authority(
    conn: &Connection,
    id: &str,
    authority: &SwarmLaunchAuthority,
) -> Result<()> {
    match authority {
        SwarmLaunchAuthority::Worker { run, attempt } => {
            if worker_launch_authority(conn, id, attempt)? != *authority {
                return Err(anyhow!("Swarm launch admission authority changed"));
            }
            let profile: String = conn.query_row(
                "SELECT profile_id FROM shared_booking_intents
                WHERE work_unit_id=?1 AND caller='swarm'",
                [id],
                |r| r.get(0),
            )?;
            crate::account_selection::require_swarm_profile(conn, run, &profile)
        }
        SwarmLaunchAuthority::Director { run, generation } => {
            let profile: String = conn.query_row(
                "SELECT profile_id FROM shared_booking_intents
                WHERE work_unit_id=?1 AND caller='swarm_director'",
                [id],
                |r| r.get(0),
            )?;
            let current = conn
                .prepare(
                    "SELECT 1 FROM swarm_director_owners o
                JOIN swarm_runs s ON s.id=o.run_id AND s.generation=o.generation
                WHERE o.run_id=?1 AND o.generation=?2 AND o.status='active'
                AND o.supervised_launch=1 AND o.launch_phase='reserved'
                AND o.overseer_run_id IS NULL",
                )?
                .exists(params![run, generation])?;
            if !current {
                return Err(anyhow!("Swarm director launch owner is no longer current"));
            }
            crate::account_selection::require_swarm_profile(conn, run, &profile)
        }
    }
}

/// Called in the same admission transaction as the booking and real relation.
/// Existing attribution is immutable, including when a booking is replayed.
pub(crate) fn record_swarm_launch_authority_in_tx(
    conn: &Connection,
    id: &str,
    authority: &SwarmLaunchAuthority,
) -> Result<()> {
    if conn.is_autocommit() {
        return Err(anyhow!(
            "Swarm launch authority requires an admission transaction"
        ));
    }
    require_swarm_launch_authority(conn, id, authority)?;
    let (run, attempt, generation) = match authority {
        SwarmLaunchAuthority::Worker { run, attempt } => (run, Some(attempt.as_str()), None),
        SwarmLaunchAuthority::Director { run, generation } => (run, None, Some(*generation)),
    };
    let changed = conn.execute(
        "UPDATE shared_booking_intents SET swarm_run_id=?2,
        swarm_attempt_id=?3,swarm_owner_generation=?4 WHERE work_unit_id=?1
        AND ((swarm_run_id IS NULL AND swarm_attempt_id IS NULL AND swarm_owner_generation IS NULL)
        OR (swarm_run_id=?2 AND swarm_attempt_id IS ?3 AND swarm_owner_generation IS ?4))",
        params![id, run, attempt, generation],
    )?;
    if changed != 1 {
        return Err(anyhow!(
            "Swarm launch authority is missing or conflicts with its admission"
        ));
    }
    Ok(())
}

fn require_launch_authority_in_tx(conn: &Connection, id: &str, profile: &str) -> Result<()> {
    let (lineage, lineage_caller): ((Option<String>, Option<String>), String) = conn.query_row(
        "SELECT predecessor_run_id,successor_task_id,caller FROM shared_booking_intents WHERE work_unit_id=?1",
        [id], |r| Ok(((r.get(0)?, r.get(1)?),r.get(2)?)))?;
    if lineage_caller == "successor" && (lineage.0.is_none() || lineage.1.is_none()) {
        return Err(anyhow!("successor launch authority is absent"));
    }
    match lineage {
        (Some(predecessor), Some(task)) => {
            let (actual_task, generation, current): (String, i64, Option<i64>) = conn.query_row(
                "SELECT r.task_id,b.account_generation,a.generation FROM shared_booking_intents b
                 JOIN runs r ON r.id=b.predecessor_run_id
                 LEFT JOIN auto_account_identity a ON a.profile_id=b.profile_id WHERE b.work_unit_id=?1",
                [id], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            if task != actual_task || current != Some(generation) {
                return Err(anyhow!("successor account or task authority changed before claim"));
            }
            // The stored predecessor is checked, never a work-unit string prefix.
            let same: bool = conn.query_row("SELECT task_id=?2 FROM runs WHERE id=?1",
                params![predecessor,task], |r|r.get(0))?;
            if !same { return Err(anyhow!("successor predecessor changed")); }
            crate::account_selection::require_profile(conn, &task, Some(profile))?;
        }
        (None, None) => {}
        _ => return Err(anyhow!("successor launch authority is incomplete")),
    }

    let (caller, run, attempt, generation): (String, Option<String>, Option<String>, Option<i64>) =
        conn.query_row(
            "SELECT caller,swarm_run_id,swarm_attempt_id,swarm_owner_generation
            FROM shared_booking_intents WHERE work_unit_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
    let authority = match (caller.as_str(), run, attempt, generation) {
        ("swarm", Some(run), Some(attempt), None) => SwarmLaunchAuthority::Worker { run, attempt },
        ("swarm_director", Some(run), None, Some(generation)) => {
            SwarmLaunchAuthority::Director { run, generation }
        }
        ("swarm" | "swarm_director", _, _, _) => {
            return Err(anyhow!("Swarm launch authority is absent or incomplete"))
        }
        _ => return crate::account_selection::require_work_unit(conn, id, profile),
    };
    require_swarm_launch_authority(conn, id, &authority)
}

/// Reserve account windows, an app slot and the planned workspace writer in
/// one transaction. The returned intent is inspectable state, not permission
/// to attempt effects: the launch worker must win claim_shared_launch_effects.
pub fn book_shared_launch_in_tx(
    conn: &Connection,
    req: &LaunchBookingRequest<'_>,
) -> Result<LaunchBookingDecision> {
    // An account whose group is off is never booked (AC-312).
    crate::account_groups::require_usable(conn, req.account.profile_id)?;
    book_shared_launch_impl(conn, req, false)
}

fn book_shared_launch_impl(conn: &Connection, req: &LaunchBookingRequest<'_>,
    unknown_snapshot: bool) -> Result<LaunchBookingDecision> {
    if conn.is_autocommit() {
        return Err(anyhow!(
            "shared launch booking requires an admission transaction"
        ));
    }
    if !valid_label(req.launch_hash, 128)
        || req.workspace_path.is_some_and(|path| {
            !valid_label(path, 4096)
                || !std::path::Path::new(path).is_absolute()
                || std::path::Path::new(path).components().any(|part| {
                    matches!(
                        part,
                        std::path::Component::ParentDir | std::path::Component::CurDir
                    )
                })
        })
    {
        return Err(anyhow!("invalid shared launch resource identity"));
    }
    let prior: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT launch_hash,workspace_path FROM shared_booking_intents WHERE work_unit_id=?1",
            [req.account.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if let Some((prior_hash, prior_workspace)) = prior {
        // A worktree name is selected and journaled after account admission.
        // A replay repeats the caller's original inputs (no path yet), so bind
        // it to that saved path rather than treating the durable plan as an
        // input change.
        let replay_workspace = req.workspace_path.or(prior_workspace.as_deref());
        let resource_hash = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(
                req.launch_hash,
                replay_workspace,
                req.consume_agent_slot
            ))?)
        );
        if prior_hash.as_deref() != Some(&resource_hash) {
            return Err(anyhow!(
                "shared launch id reused with different resource inputs"
            ));
        }
        let replay = if unknown_snapshot {
            let (hash,draw,seq): (String,String,i64) = conn.query_row(
                "SELECT request_hash,draw_source,quota_event_seq FROM shared_booking_intents WHERE work_unit_id=?1",
                [req.account.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            if hash != account_request_hash(req.account)? || draw != "whole_account" || seq != 0 {
                return Err(anyhow!("unknown-snapshot launch replay differs from saved admission"));
            }
            BookingDecision::Replayed
        } else { book_shared_account_in_tx(conn,req.account)? };
        match replay {
            BookingDecision::Replayed => {
                return Ok(LaunchBookingDecision::Replayed(
                    launch_intent(conn, req.account.id)?
                        .ok_or_else(|| anyhow!("shared launch intent disappeared"))?,
                ))
            }
            _ => return Err(anyhow!("shared launch replay lost its account booking")),
        }
    }
    let resource_hash = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(
            req.launch_hash,
            req.workspace_path,
            req.consume_agent_slot
        ))?)
    );
    if let Some(path) = req.workspace_path {
        let held: bool = conn.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM shared_booking_intents b
            WHERE b.workspace_path=?1 AND b.writer_held=1 AND {})",
                held_intent_sql("b")
            ),
            [path],
            |row| row.get(0),
        )?;
        let active_writer: bool = conn.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM runs r
            JOIN workspaces w ON w.id=r.workspace_id WHERE w.path=?1 AND w.removed_ms IS NULL
            AND (r.status IN ({HOLDING_STATUSES})
                OR EXISTS(SELECT 1 FROM turns t WHERE t.run_id=r.id
                    AND t.status='running' AND t.ended_ms IS NULL)) AND {})",
                unbound_run_sql("r")
            ),
            [path],
            |row| row.get(0),
        )?;
        let planned_writer: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM auto_launch_intents i
            JOIN auto_pool_claims c ON c.work_unit_id=i.work_unit_id
            WHERE i.planned_path=?1 AND c.state IN ('active','uncertain'))",
            [path],
            |row| row.get(0),
        )?;
        if held || active_writer || planned_writer {
            return Ok(LaunchBookingDecision::Blocked("workspace_writer_busy"));
        }
    }
    if req.consume_agent_slot && app_slots_in_use(conn)? >= app_slot_limit(conn)? {
        return Ok(LaunchBookingDecision::Blocked("global_agent_limit"));
    }
    let account = if unknown_snapshot {
        book_whole_successor_account_in_tx(conn, req.account, true)?
    } else { book_shared_account_in_tx(conn, req.account)? };
    match account {
        BookingDecision::Blocked(reason) => return Ok(LaunchBookingDecision::Blocked(reason)),
        BookingDecision::Replayed => {
            return Err(anyhow!(
                "account booking cannot be promoted to a launch implicitly"
            ))
        }
        BookingDecision::Booked => {}
    }
    conn.execute(
        "UPDATE shared_booking_intents SET launch_hash=?2,workspace_path=?3,
        slot_held=?4,writer_held=?5 WHERE work_unit_id=?1",
        params![
            req.account.id,
            resource_hash,
            req.workspace_path,
            req.consume_agent_slot,
            req.workspace_path.is_some()
        ],
    )?;
    Ok(LaunchBookingDecision::Booked(
        launch_intent(conn, req.account.id)?
            .ok_or_else(|| anyhow!("shared launch intent was not recorded"))?,
    ))
}

// Explicitly missing successor observations use seq=0 (not an event citation)
// only in this private path; the normal account validator remains seq>=1.
fn book_whole_successor_account_in_tx(conn: &Connection, req: &AccountBookingRequest<'_>,
    unknown_snapshot: bool) -> Result<BookingDecision> {
    if conn.is_autocommit() || req.caller != "successor" || !valid_label(req.id,128)
        || !valid_label(req.request_hash,128) || !valid_label(req.route_id,256)
        || !valid_label(req.profile_id,128) || req.quota_profile_id != req.profile_id
        || req.account_generation < 1 || unknown_snapshot != (req.quota_event_seq == 0) {
        return Err(anyhow!("invalid successor whole-account identity"));
    }
    if unknown_snapshot && conn.query_row("SELECT EXISTS(SELECT 1 FROM auto_quota_observations WHERE pool_id=?1)",
        [req.profile_id], |r|r.get::<_,bool>(0))? {
        return Ok(BookingDecision::Blocked("snapshot_superseded"));
    }
    if !unknown_snapshot {
        let observation: Option<(i64, String)> = conn.query_row(
            "SELECT event_seq,snapshot FROM auto_quota_observations WHERE pool_id=?1
             ORDER BY observed_ms DESC,event_seq DESC LIMIT 1", [req.quota_profile_id],
            |r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        let Some((seq, encoded)) = observation else {
            return Ok(BookingDecision::Blocked("quota_unknown"));
        };
        if seq != req.quota_event_seq {
            return Ok(BookingDecision::Blocked("snapshot_superseded"));
        }
        let quota: QuotaSnapshot = serde_json::from_str(&encoded)?;
        let model = match req.draw {
            BookingDraw::Qualified(bucket) => bucket.model.as_str(),
            BookingDraw::Fixture(_) => {
                return Err(anyhow!(
                    "successor whole-account booking requires a model bucket"
                ))
            }
        };
        if let Some(reason) = known_successor_window_refusal(&quota, model)? {
            return Ok(BookingDecision::Blocked(reason));
        }
    }
    let identity: Option<(String,i64)> = conn.query_row(
        "SELECT fingerprint,generation FROM auto_account_identity WHERE profile_id=?1",
        [req.profile_id], |r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let Some((fingerprint,generation)) = identity else { return Ok(BookingDecision::Blocked("account_identity_unknown")); };
    if generation != req.account_generation { return Ok(BookingDecision::Blocked("account_identity_changed")); }
    let pool = format!("account/{fingerprint}");
    let busy: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM auto_pool_claims c
        WHERE (c.pool_id=?1 OR c.pool_id='legacy/unresolved') AND c.state IN ('active','uncertain'))",
        [&pool], |r|r.get(0))?;
    if busy || unbooked_run_on_account(conn,&fingerprint)? { return Ok(BookingDecision::Blocked("account_pool_busy")); }
    conn.execute("INSERT INTO shared_booking_intents(work_unit_id,request_hash,caller,route_id,
        profile_id,quota_profile_id,account_generation,quota_event_seq,phase,created_ms,updated_ms,draw_source)
        VALUES(?1,?2,'successor',?3,?4,?4,?5,?6,'booked',?7,?7,'whole_account')",
        params![req.id,account_request_hash(req)?,req.route_id,req.profile_id,generation,req.quota_event_seq,req.now_ms])?;
    conn.execute("INSERT INTO auto_pool_claims(work_unit_id,pool_id,account_generation,state,created_ms)
        VALUES(?1,?2,?3,'active',?4)",params![req.id,pool,generation,req.now_ms])?;
    Ok(BookingDecision::Booked)
}

// Unknown draw does not erase a known refusal. A whole-account successor still
// preserves account denial and the rounding reserve in every reported window
// applicable to its requested model. An exhausted sibling-family window does
// not block that model because the exclusive booking prevents concurrent use.
fn known_successor_window_refusal(
    quota: &QuotaSnapshot,
    model: &str,
) -> Result<Option<&'static str>> {
    if quota.ordinary_usage_allowed == Some(false) {
        return Ok(Some("account_exhausted"));
    }
    if quota.windows.len() > 32 {
        return Ok(Some("upper_draw_unknown"));
    }
    let mut seen = HashSet::new();
    for window in &quota.windows {
        if !seen.insert(window_key(window)?) {
            return Ok(Some("duplicate_window"));
        }
        if !window.used_percent.is_finite() || !(0.0..=100.0).contains(&window.used_percent) {
            return Ok(Some("upper_draw_unknown"));
        }
    }
    if quota
        .applicable_to(model)
        .into_iter()
        .any(|window| window_headroom_milli(window.used_percent) <= 0)
    {
        return Ok(Some("shared_pool_headroom"));
    }
    Ok(None)
}

/// Selected-cloud successors may occupy the whole account when draw is genuinely
/// unknown. All other refusals retain their meaning; no ordinary start fallback.
pub(crate) fn book_successor_launch_in_tx(conn: &Connection, req: &LaunchBookingRequest<'_>,
    predecessor: &str, task: &str, snapshot_seq: Option<i64>) -> Result<LaunchBookingDecision> {
    if snapshot_seq.is_some_and(|seq|seq<1) || req.account.quota_event_seq != snapshot_seq.unwrap_or(0) {
        return Err(anyhow!("successor observation differs from explicit snapshot state"));
    }
    crate::account_selection::require_profile(conn, task, Some(req.account.profile_id))?;
    let decision = book_shared_launch_impl(conn, req, snapshot_seq.is_none())?;
    let decision = match decision {
        LaunchBookingDecision::Blocked(reason @ ("upper_draw_unknown" | "account_allowance_unknown")) => {
            // A qualified vector rejected for malformed dimensions/amounts is
            // not an unknown draw. Preserve that refusal rather than promoting it.
            if reason == "upper_draw_unknown" {
                let BookingDraw::Qualified(bucket) = req.account.draw else {
                    return Ok(LaunchBookingDecision::Blocked(reason));
                };
                if matches!(crate::upper_draw::qualified_upper_draw_in_tx(conn,
                    req.account.quota_profile_id,req.account.quota_event_seq,bucket,req.account.now_ms)?,
                    crate::upper_draw::UpperDraw::Qualified { .. }) {
                    return Ok(LaunchBookingDecision::Blocked(reason));
                }
            }
            match book_whole_successor_account_in_tx(conn, req.account, false)? {
                BookingDecision::Booked => {
                    let resource_hash = format!("{:x}",Sha256::digest(serde_json::to_vec(&(
                        req.launch_hash, req.workspace_path, req.consume_agent_slot))?));
                    conn.execute("UPDATE shared_booking_intents SET launch_hash=?2,workspace_path=?3,
                        slot_held=?4,writer_held=?5 WHERE work_unit_id=?1",
                        params![req.account.id,resource_hash,req.workspace_path,req.consume_agent_slot,req.workspace_path.is_some()])?;
                    LaunchBookingDecision::Booked(launch_intent(conn,req.account.id)?.unwrap())
                }
                BookingDecision::Blocked(reason) => LaunchBookingDecision::Blocked(reason),
                BookingDecision::Replayed => return Err(anyhow!("whole-account booking unexpectedly replayed")),
            }
        }
        other => other,
    };
    if matches!(decision,LaunchBookingDecision::Booked(_)) {
        conn.execute("UPDATE shared_booking_intents SET predecessor_run_id=?2,successor_task_id=?3
            WHERE work_unit_id=?1",params![req.account.id,predecessor,task])?;
    }
    Ok(decision)
}

fn window_key(window: &crate::auto_quota::QuotaWindow) -> Result<String> {
    let encoded = serde_json::to_vec(&(
        &window.bucket_id,
        &window.window,
        &window.model,
        &window.model_family,
        &window.plan_type,
        window.reset_ms,
    ))?;
    Ok(format!("{:x}", Sha256::digest(&encoded)))
}

fn valid_label(label: &str, max: usize) -> bool {
    !label.is_empty() && label.len() <= max && !label.chars().any(char::is_control)
}

/// A run on this account that may be drawing with no known-window booking:
/// an ordinary unbooked run, or an Auto unit on an unknown-draw claim. Its
/// draw is unknown, so no known-window booking can share the account.
pub fn unbooked_run_on_account(conn: &Connection, fingerprint: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM runs r JOIN auto_account_identity a ON a.profile_id=r.profile_id
         WHERE a.fingerprint=?1 AND (r.status IN ('queued','starting','running','waiting_for_user')
           OR EXISTS(SELECT 1 FROM turns t WHERE t.run_id=r.id
              AND t.status='running' AND t.ended_ms IS NULL))
           -- A bound run's draw is already committed in its windows.
           AND NOT EXISTS(SELECT 1 FROM shared_booking_intents b
              WHERE b.run_id=r.id AND b.settled_ms IS NULL)
           -- So is an Auto root's or child's, booked under its work unit.
           AND NOT EXISTS(SELECT 1 FROM shared_booking_intents b
              WHERE b.caller='auto' AND b.settled_ms IS NULL AND b.work_unit_id IN (
                  SELECT work_unit_id FROM auto_root_intents WHERE run_id=r.id
                  UNION SELECT work_unit_id FROM managed_work_units WHERE child_run_id=r.id)))",
        [fingerprint], |row| row.get(0))?)
}

/// Claude Code's native `rate_limit_event`, recorded as a quota observation
/// of the run's profile.
pub const CLAUDE_READING_SOURCE: &str = "claude/native-rate-limit-event";
/// How long a Claude reading may back a booking. Claude has no reading between runs, so a one-minute term
/// would book only right after a run; the longer term is safe because every
/// draw committed on the account since the reading still counts against it
/// (a settled booking's draw is retained until a later reading), and
/// unbooked work since the reading refuses.
pub const CLAUDE_BOOKING_TERM_MS: i64 = 15 * 60_000;

/// The plan the latest Claude identity read reported for this profile.
pub fn recorded_plan(conn: &Connection, profile_id: &str) -> Result<Option<String>> {
    Ok(conn.query_row("SELECT plan FROM auto_account_plans WHERE profile_id=?1", [profile_id],
        |row| row.get::<_, Option<String>>(0)).optional()?.flatten())
}

/// When a stored reading stops backing a booking: its own expiry, or for a
/// Claude reading the end of its booking term (each window by its own
/// observation, a partial update carries an older one); never past a reset.
pub fn booking_term_end(source: &str, quota: &QuotaSnapshot) -> i64 {
    let term = |observed: i64, expires: i64| if source == CLAUDE_READING_SOURCE {
        observed.saturating_add(CLAUDE_BOOKING_TERM_MS)
    } else { expires };
    quota.windows.iter()
        .map(|w| term(w.observed_ms, w.expires_ms).min(w.reset_ms.unwrap_or(i64::MAX)))
        .fold(term(quota.observed_ms, quota.expires_ms), i64::min)
}

// Search only settlements at/after the cited reading, not all historical claims.
// The partial time index also excludes measured commitments and never-started work.
const UNMEASURED_SINCE_READING_SQL: &str = "SELECT EXISTS(SELECT 1 FROM shared_booking_intents b
    INDEXED BY shared_booking_unmeasured_since JOIN auto_pool_claims c USING(work_unit_id)
    WHERE b.draw_source='whole_account' AND b.settled_ms IS NOT NULL
    AND b.outcome IS NOT 'not_started' AND b.settled_ms>=?2 AND c.pool_id=?1)";

/// Whether the account's latest reading may back a booking now, and why not.
pub fn reading_backs_booking(
    conn: &Connection,
    fingerprint: &str,
    profile_id: &str,
    source: &str,
    quota: &QuotaSnapshot,
    now_ms: i64,
) -> Result<std::result::Result<(), &'static str>> {
    if quota.native_uncertain_until_ms.is_some_and(|until| now_ms < until)
        || now_ms < quota.observed_ms
        || quota.windows.iter().any(|w| now_ms < w.observed_ms)
        || now_ms >= booking_term_end(source, quota)
    {
        return Ok(Err("snapshot_expired"));
    }
    let observed = quota.windows.iter().map(|w|w.observed_ms).min().unwrap_or(quota.observed_ms)
        .min(quota.observed_ms);
    let unmeasured: bool = conn.query_row(UNMEASURED_SINCE_READING_SQL,
        params![format!("account/{fingerprint}"),observed],|r|r.get(0))?;
    if unmeasured { return Ok(Err("unmeasured_work_since_reading")); }
    if source != CLAUDE_READING_SOURCE {
        return Ok(Ok(()));
    }
    // The reading's plan is the identity read's that stood when it was taken;
    // a later identity read with another value is a new plan.
    if let Some(plan) = quota.reported_plan_type() {
        if recorded_plan(conn, profile_id)?.as_deref() != Some(plan) {
            return Ok(Err("plan_changed"));
        }
    }
    // Work started on the account after the reading, with no committed draw
    // (it would otherwise have its own later reading or its booking).
    let unbooked_since: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM runs r JOIN auto_account_identity a ON a.profile_id=r.profile_id
         WHERE a.fingerprint=?1 AND r.harness<>'generic' AND r.created_ms>?2
           AND NOT EXISTS(SELECT 1 FROM shared_booking_intents b WHERE b.run_id=r.id)
           AND NOT EXISTS(SELECT 1 FROM shared_booking_intents b
              WHERE b.caller='auto' AND b.work_unit_id IN (
                  SELECT work_unit_id FROM auto_root_intents WHERE run_id=r.id
                  UNION SELECT work_unit_id FROM managed_work_units WHERE child_run_id=r.id)))",
        params![fingerprint, quota.observed_ms], |row| row.get(0))?;
    if unbooked_since {
        return Ok(Err("unbooked_work_since_reading"));
    }
    Ok(Ok(()))
}

/// The room a window leaves for new work, in thousandths of a reported
/// percentage point. A reading may be rounded by up to one whole point
/// until an adapter proves its meter's precision (the qualified upper
/// draw's reading error), so one point is held back: coarse precision can
/// only make a booking refuse, never admit work the meter could not take.
pub fn window_headroom_milli(used_percent: f64) -> i64 {
    ((100.0 - used_percent) * 1000.0).floor() as i64 - crate::upper_draw::READING_ERROR_MILLI
}

/// Draw already committed to one window of an account by live bookings.
fn committed_window_milli(conn: &Connection, account_pool: &str, key: &str) -> Result<i64> {
    Ok(conn.query_row(
        "SELECT COALESCE(SUM(w.amount_milli),0) FROM shared_booking_windows w
         JOIN auto_pool_claims c ON c.work_unit_id=w.work_unit_id
         WHERE w.pool_id=?1 AND w.window_key=?2 AND c.state IN ('active','uncertain')",
        params![account_pool, key],
        |row| row.get(0),
    )?)
}

/// One window of a selection-time fit preview, in thousandths of a
/// reported percentage point. Recorded in the decision trace so a replay
/// recomputes the same fit from the same numbers.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct WindowFitInput {
    pub bucket_id: String,
    pub window: String,
    /// [`window_headroom_milli`] of the cited reading.
    pub headroom_milli: i64,
    /// Live known-window bookings on the account in this window.
    pub committed_milli: i64,
    /// The bucket's qualified upper draw in this window.
    pub upper_draw_milli: i64,
}

#[derive(Debug, PartialEq)]
pub enum AccountFitPreview {
    Windows {
        quota_event_seq: i64,
        observed_ms: i64,
        sample_count: usize,
        windows: Vec<WindowFitInput>,
    },
    Unknown(&'static str),
}

/// What the one booking would compare for a route of `bucket` on
/// `profile_id`'s account, without writing anything: the latest reading's
/// per-window headroom, the live commitments and the qualified upper draw.
/// Selection uses it to exclude a route whose known draw cannot fit and to
/// prefer one that fits; admission books (and rechecks) in its own
/// transaction. Anything the booking would refuse before comparing windows
/// is `Unknown`, never a fit.
pub fn preview_account_fit(
    conn: &Connection,
    profile_id: &str,
    bucket: &crate::upper_draw::DrawBucket,
    now_ms: i64,
) -> Result<AccountFitPreview> {
    preview_account_fit_with(conn, profile_id, PreviewDraw::Qualified(bucket), now_ms)
}

/// The draw a preview compares: the qualified draw of a bucket, or a fixture
/// caller's draw citing one observation (behind the booking's fixture API).
pub enum PreviewDraw<'a> {
    Qualified(&'a crate::upper_draw::DrawBucket),
    Fixture { quota_event_seq: i64, upper_draw_milli: &'a [i64] },
}

/// [`preview_account_fit`] for either kind of draw.
pub fn preview_account_fit_with(
    conn: &Connection,
    profile_id: &str,
    draw: PreviewDraw<'_>,
    now_ms: i64,
) -> Result<AccountFitPreview> {
    let fingerprint: Option<String> = conn
        .query_row(
            "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
            [profile_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(fingerprint) = fingerprint else {
        return Ok(AccountFitPreview::Unknown("account_identity_unknown"));
    };
    let observation: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT event_seq,snapshot,source FROM auto_quota_observations WHERE pool_id=?1
         ORDER BY observed_ms DESC,event_seq DESC LIMIT 1",
            [profile_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((event_seq, encoded, source)) = observation else {
        return Ok(AccountFitPreview::Unknown("quota_unknown"));
    };
    let quota: QuotaSnapshot = serde_json::from_str(&encoded)?;
    if let Err(reason) = reading_backs_booking(conn, &fingerprint, profile_id, &source, &quota, now_ms)? {
        return Ok(AccountFitPreview::Unknown(reason));
    }
    match quota.ordinary_usage_allowed {
        Some(true) => {}
        Some(false) => return Ok(AccountFitPreview::Unknown("account_exhausted")),
        None => return Ok(AccountFitPreview::Unknown("account_allowance_unknown")),
    }
    let (upper_draw_milli, sample_count) = match draw {
        PreviewDraw::Qualified(bucket) =>
            match crate::upper_draw::qualified_upper_draw_in_tx(conn, profile_id, event_seq, bucket, now_ms)? {
                crate::upper_draw::UpperDraw::Qualified { upper_draw_milli, provenance } => {
                    (upper_draw_milli, provenance.sample_count)
                }
                crate::upper_draw::UpperDraw::Unknown { .. } => {
                    return Ok(AccountFitPreview::Unknown("upper_draw_unknown"))
                }
            },
        PreviewDraw::Fixture { quota_event_seq, upper_draw_milli } => {
            if quota_event_seq != event_seq {
                return Ok(AccountFitPreview::Unknown("snapshot_superseded"));
            }
            (upper_draw_milli.to_vec(), 0)
        }
    };
    if quota.windows.is_empty() || quota.windows.len() > 32 || upper_draw_milli.len() != quota.windows.len() {
        return Ok(AccountFitPreview::Unknown("upper_draw_unknown"));
    }
    let account_pool = format!("account/{fingerprint}");
    let mut windows = Vec::with_capacity(quota.windows.len());
    for (n, window) in quota.windows.iter().enumerate() {
        if !(1..=100_000).contains(&upper_draw_milli[n])
            || !window.used_percent.is_finite()
            || !(0.0..=100.0).contains(&window.used_percent)
        {
            return Ok(AccountFitPreview::Unknown("upper_draw_unknown"));
        }
        let key = window_key(window)?;
        windows.push(WindowFitInput {
            bucket_id: window.bucket_id.clone(),
            window: window.window.clone(),
            headroom_milli: window_headroom_milli(window.used_percent),
            committed_milli: committed_window_milli(conn, &account_pool, &key)?,
            upper_draw_milli: upper_draw_milli[n],
        });
    }
    Ok(AccountFitPreview::Windows {
        quota_event_seq: event_seq,
        observed_ms: quota.observed_ms,
        sample_count,
        windows,
    })
}

/// Called inside the *caller's* IMMEDIATE SQLite transaction. This is the
fn account_request_hash(req: &AccountBookingRequest<'_>) -> Result<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(match req.draw {
            BookingDraw::Fixture(upper_draw_milli) => serde_json::to_vec(&(
                req.request_hash,
                req.caller,
                req.route_id,
                req.profile_id,
                req.quota_profile_id,
                req.account_generation,
                req.quota_event_seq,
                upper_draw_milli,
                req.allocation_remaining_milli
            ))?,
            BookingDraw::Qualified(bucket) => serde_json::to_vec(&(
                req.request_hash,
                req.caller,
                req.route_id,
                req.profile_id,
                req.quota_profile_id,
                req.account_generation,
                "qualified",
                bucket
            ))?,
        })
    ))
}

/// integration seam for Swarm's existing admission transaction. The same
/// auto_pool_claims row is the account booking for all caller types; no
/// second balance or allowance ledger is introduced.
pub fn book_shared_account_in_tx(
    conn: &Connection,
    req: &AccountBookingRequest<'_>,
) -> Result<BookingDecision> {
    if conn.is_autocommit() {
        return Err(anyhow!(
            "shared account booking requires an admission transaction"
        ));
    }
    if !valid_label(req.id, 128)
        || !valid_label(req.request_hash, 128)
        || !valid_label(req.caller, 32)
        || !valid_label(req.route_id, 256)
        || !valid_label(req.profile_id, 128)
        || !valid_label(req.quota_profile_id, 128)
        || req.account_generation < 1
        || req.quota_event_seq < 1
    {
        return Err(anyhow!("invalid shared booking identity"));
    }
    crate::account_selection::require_work_unit(conn, req.id, req.profile_id)?;
    crate::account_groups::require_usable(conn, req.profile_id)?;
    // A fixture draw is caller input and binds the booking. A qualified draw
    // and the observation it cites are derived when the booking is made, so
    // a replay of the same request binds to its bucket, not to a newer
    // reading that the replay happens to see.
    let request_hash = account_request_hash(req)?;
    let previous: Option<String> = conn
        .query_row(
            "SELECT request_hash FROM shared_booking_intents WHERE work_unit_id=?1",
            [req.id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(hash) = previous {
        if hash != request_hash {
            return Err(anyhow!("shared booking id reused with different input"));
        }
        return Ok(BookingDecision::Replayed);
    }
    settle_finished_shared_launches_in_tx(conn, req.now_ms)?;
    let profile_identity: Option<(String, i64)> = conn
        .query_row(
            "SELECT fingerprint,generation FROM auto_account_identity WHERE profile_id=?1",
            [req.profile_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let quota_identity: Option<String> = conn
        .query_row(
            "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
            [req.quota_profile_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some((fingerprint, generation)) = profile_identity else {
        return Ok(BookingDecision::Blocked("account_identity_unknown"));
    };
    if generation != req.account_generation || quota_identity.as_deref() != Some(&fingerprint) {
        return Ok(BookingDecision::Blocked("account_identity_changed"));
    }
    let account_pool = format!("account/{fingerprint}");
    let observation: Option<(i64, String, String)> = conn
        .query_row(
            "SELECT event_seq,snapshot,source FROM auto_quota_observations WHERE pool_id=?1
         ORDER BY observed_ms DESC,event_seq DESC LIMIT 1",
            [req.quota_profile_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((event_seq, encoded, source)) = observation else {
        return Ok(BookingDecision::Blocked("quota_unknown"));
    };
    if event_seq != req.quota_event_seq {
        return Ok(BookingDecision::Blocked("snapshot_superseded"));
    }
    let quota: QuotaSnapshot = serde_json::from_str(&encoded)?;
    if let Err(reason) =
        reading_backs_booking(conn, &fingerprint, req.quota_profile_id, &source, &quota, req.now_ms)?
    {
        return Ok(BookingDecision::Blocked(reason));
    }
    // Only an explicit allowance books. A reading that reports none (a
    // scoped Claude rejection, a reconciled out-of-order meter) is unknown,
    // not exhausted.
    match quota.ordinary_usage_allowed {
        Some(true) => {}
        Some(false) => return Ok(BookingDecision::Blocked("account_exhausted")),
        None => return Ok(BookingDecision::Blocked("account_allowance_unknown")),
    }
    let (upper_draw_milli, draw_source, draw_provenance) = match req.draw {
        BookingDraw::Fixture(draws) => (draws.to_vec(), "fixture", None),
        BookingDraw::Qualified(bucket) => match crate::upper_draw::qualified_upper_draw_in_tx(
            conn,
            req.quota_profile_id,
            req.quota_event_seq,
            bucket,
            req.now_ms,
        )? {
            crate::upper_draw::UpperDraw::Qualified {
                upper_draw_milli,
                provenance,
            } => (
                upper_draw_milli,
                "qualified",
                Some(serde_json::to_string(&provenance)?),
            ),
            crate::upper_draw::UpperDraw::Unknown { .. } => {
                return Ok(BookingDecision::Blocked("upper_draw_unknown"))
            }
        },
    };
    if quota.windows.is_empty()
        || quota.windows.len() > 32
        || upper_draw_milli.len() != quota.windows.len()
        || req
            .allocation_remaining_milli
            .is_some_and(|a| a.len() != quota.windows.len())
    {
        return Ok(BookingDecision::Blocked("upper_draw_unknown"));
    }
    let legacy_claim: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM auto_pool_claims c
         WHERE (c.pool_id=?1 OR c.pool_id='legacy/unresolved')
           AND c.state IN ('active','uncertain')
           AND NOT EXISTS(SELECT 1 FROM shared_booking_intents i WHERE i.work_unit_id=c.work_unit_id
             AND i.draw_source IS NOT 'whole_account'))",
        [&account_pool], |row| row.get(0))?;
    if legacy_claim {
        return Ok(BookingDecision::Blocked("account_pool_busy"));
    }
    if unbooked_run_on_account(conn, &fingerprint)? {
        return Ok(BookingDecision::Blocked("account_pool_busy"));
    }
    let mut windows = Vec::with_capacity(quota.windows.len());
    let mut seen = HashSet::new();
    for (n, window) in quota.windows.iter().enumerate() {
        let key = window_key(window)?;
        if !seen.insert(key.clone()) {
            return Ok(BookingDecision::Blocked("duplicate_window"));
        }
        let amount = upper_draw_milli[n];
        if !(1..=100_000).contains(&amount)
            || !window.used_percent.is_finite()
            || !(0.0..=100.0).contains(&window.used_percent)
        {
            return Ok(BookingDecision::Blocked("upper_draw_unknown"));
        }
        if req
            .allocation_remaining_milli
            .is_some_and(|a| amount > a[n])
        {
            return Ok(BookingDecision::Blocked("allocation_exhausted"));
        }
        let remaining = window_headroom_milli(window.used_percent);
        let committed = committed_window_milli(conn, &account_pool, &key)?;
        if amount > remaining.saturating_sub(committed) {
            return Ok(BookingDecision::Blocked("shared_pool_headroom"));
        }
        windows.push((key, amount));
    }
    conn.execute(
        "INSERT INTO shared_booking_intents(work_unit_id,request_hash,caller,route_id,
        profile_id,quota_profile_id,account_generation,quota_event_seq,phase,created_ms,updated_ms,
        draw_source,draw_provenance)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'booked',?9,?9,?10,?11)",
        params![
            req.id,
            request_hash,
            req.caller,
            req.route_id,
            req.profile_id,
            req.quota_profile_id,
            req.account_generation,
            req.quota_event_seq,
            req.now_ms,
            draw_source,
            draw_provenance
        ],
    )?;
    conn.execute(
        "INSERT INTO auto_pool_claims(work_unit_id,pool_id,account_generation,state,created_ms)
        VALUES(?1,?2,?3,'active',?4)",
        params![req.id, account_pool, req.account_generation, req.now_ms],
    )?;
    for (key, amount) in windows {
        conn.execute(
            "INSERT INTO shared_booking_windows(work_unit_id,pool_id,window_key,amount_milli)
            VALUES(?1,?2,?3,?4)",
            params![req.id, account_pool, key, amount],
        )?;
    }
    Ok(BookingDecision::Booked)
}

/// Bind a claimed launch to the run it became, in the transaction that
/// commits that run's row. From then on the intent's slot and writer holds
/// *are* the run's occupancy: the run is excluded from unbound-run counts,
/// so a held booking that becomes a process is counted once. The run must
/// still be queued with no supervisor identity: a caller spawns only after
/// this commit, so an unbound claimed intent has no model process.
pub fn bind_shared_launch_run_in_tx(
    conn: &Connection,
    id: &str,
    run_id: &str,
    now_ms: i64,
) -> Result<()> {
    if conn.is_autocommit() {
        return Err(anyhow!(
            "shared launch binding requires the run transaction"
        ));
    }
    let intent = launch_intent(conn, id)?.ok_or_else(|| anyhow!("shared launch is not booked"))?;
    let claim: Option<String> = conn
        .query_row(
            "SELECT state FROM auto_pool_claims WHERE work_unit_id=?1",
            [id],
            |row| row.get(0),
        )
        .optional()?;
    if intent.phase != "uncertain"
        || intent.effects_claimed_ms.is_none()
        || intent.run_id.is_some()
        || intent.outcome.is_some()
        || intent.settled_ms.is_some()
        || claim.as_deref() != Some("uncertain")
    {
        return Err(anyhow!(
            "shared launch cannot bind a run: effects are not claimed by this worker"
        ));
    }
    let run: Option<(Option<String>, String, Option<String>, String)> = conn
        .query_row(
            "SELECT r.profile_id,r.status,r.run_dir,w.path FROM runs r
            JOIN workspaces w ON w.id=r.workspace_id WHERE r.id=?1",
            [run_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((profile, status, run_dir, path)) = run else {
        return Err(anyhow!("shared launch run is not recorded"));
    };
    let task: String = conn.query_row("SELECT task_id FROM runs WHERE id=?1", [run_id], |r| r.get(0))?;
    crate::account_selection::require_profile(conn, &task, profile.as_deref())?;
    let lineage_task: Option<String> = conn.query_row("SELECT successor_task_id FROM shared_booking_intents WHERE work_unit_id=?1",
        [id],|r|r.get(0))?;
    if lineage_task.as_deref().is_some_and(|saved|saved != task) {
        return Err(anyhow!("successor run differs from its admitted task"));
    }
    if profile.as_deref() != Some(intent.profile_id.as_str())
        || status != "queued"
        || run_dir.is_some()
        || intent
            .workspace_path
            .as_deref()
            .is_some_and(|held| held != path)
    {
        return Err(anyhow!(
            "shared launch run does not match its booked profile or workspace"
        ));
    }
    let changed = conn.execute(
        "UPDATE shared_booking_intents SET run_id=?2,bound_ms=?3,updated_ms=?3
        WHERE work_unit_id=?1 AND run_id IS NULL",
        params![id, run_id, now_ms],
    )?;
    if changed != 1 {
        return Err(anyhow!("shared launch was bound concurrently"));
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub enum LaunchSettlement {
    /// No supervisor was ever recorded: no model process could have run, so
    /// the account commitment is released with the slot and writer.
    NotStarted,
    /// Unknown draw occupied the whole account until the process stopped.
    /// No numeric allowance was measured or retained. Older readings cannot
    /// back a subsequent qualified booking; new provider evidence is required.
    OccupancyReleased,
    /// A process ran and is confirmed gone: slot and writer are released;
    /// the account commitment is retained until a provider observation
    /// taken after settlement can include the work's actual draw.
    Retained,
}

/// Called in the run's terminal transaction. `process_gone` is the caller's
/// confirmation that neither the supervisor nor the harness can still act;
/// without it (a lost supervisor whose harness may live) every hold stays.
pub fn settle_shared_launch_run_in_tx(
    conn: &Connection,
    run_id: &str,
    process_gone: bool,
    now_ms: i64,
) -> Result<Option<LaunchSettlement>> {
    if conn.is_autocommit() {
        return Err(anyhow!(
            "shared launch settlement requires the run transaction"
        ));
    }
    if !process_gone {
        return Ok(None);
    }
    // A refused first spawn clears run_dir after advancing the generation
    // to 1; a refused later spawn (a Continuity retry) also clears it, but
    // an earlier generation may already have spent allowance.
    let bound: Option<(String, bool)> = conn
        .query_row(
            "SELECT i.work_unit_id,r.run_dir IS NULL AND r.process_generation<=1
            FROM shared_booking_intents i
            JOIN runs r ON r.id=i.run_id WHERE i.run_id=?1 AND i.settled_ms IS NULL",
            [run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((id, never_started)) = bound else {
        return Ok(None);
    };
    if never_started {
        conn.execute(
            "UPDATE shared_booking_intents SET phase='released',slot_held=0,writer_held=0,
            settled_ms=?2,outcome='not_started',updated_ms=?2 WHERE work_unit_id=?1",
            params![id, now_ms],
        )?;
        conn.execute(
            "UPDATE auto_pool_claims SET state='released',released_ms=?2
            WHERE work_unit_id=?1 AND state IN ('active','uncertain')",
            params![id, now_ms],
        )?;
        return Ok(Some(LaunchSettlement::NotStarted));
    }
    conn.execute(
        "UPDATE shared_booking_intents SET slot_held=0,writer_held=0,
        settled_ms=?2,outcome='settled',updated_ms=?2 WHERE work_unit_id=?1",
        params![id, now_ms],
    )?;
    let whole: bool = conn.query_row("SELECT draw_source='whole_account' FROM shared_booking_intents
        WHERE work_unit_id=?1",[&id],|r|r.get::<_,Option<bool>>(0))?.unwrap_or(false);
    if whole {
        conn.execute("UPDATE auto_pool_claims SET state='released',released_ms=?2 WHERE work_unit_id=?1",
            params![id,now_ms])?;
        conn.execute("UPDATE shared_booking_intents SET outcome='occupancy_released' WHERE work_unit_id=?1",[&id])?;
        return Ok(Some(LaunchSettlement::OccupancyReleased));
    }
    Ok(Some(LaunchSettlement::Retained))
}

/// A bound run that left every holding status by any path (including a
/// daemon stop that marks runs interrupted directly) no longer owns a
/// process. Settle its holds; lost `disconnected`/`unknown` runs are left
/// for the caller that can check their processes.
pub fn settle_finished_shared_launches_in_tx(conn: &Connection, now_ms: i64) -> Result<usize> {
    let finished: Vec<String> = {
        let mut stmt = conn.prepare(&format!(
            "SELECT i.run_id FROM shared_booking_intents i JOIN runs r ON r.id=i.run_id
            WHERE i.settled_ms IS NULL AND NOT (r.status IN ({HOLDING_STATUSES})
                OR EXISTS(SELECT 1 FROM turns t WHERE t.run_id=r.id
                    AND t.status='running' AND t.ended_ms IS NULL))"
        ))?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for run_id in &finished {
        settle_shared_launch_run_in_tx(conn, run_id, true, now_ms)?;
    }
    Ok(finished.len())
}

/// A retained commitment is released once a structured observation for the
/// same account was taken, in every window, after the run settled. That
/// observation is the one a later booking must cite, so the actual draw is
/// counted in its reported usage instead of in this reservation. This is
/// not a qualified attribution of the draw to this work.
pub fn release_observed_settled_bookings(
    conn: &Connection,
    quota_profile_id: &str,
    observation_event_seq: i64,
    snapshot: &QuotaSnapshot,
    now_ms: i64,
) -> Result<usize> {
    if snapshot.windows.is_empty()
        || snapshot
            .native_uncertain_until_ms
            .is_some_and(|until| now_ms < until)
    {
        return Ok(0);
    }
    let observed = snapshot
        .windows
        .iter()
        .map(|window| window.observed_ms)
        .min()
        .unwrap_or(i64::MIN)
        .min(snapshot.observed_ms);
    let fingerprint: Option<String> = conn
        .query_row(
            "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
            [quota_profile_id],
            |row| row.get(0),
        )
        .optional()?;
    let Some(fingerprint) = fingerprint else {
        return Ok(0);
    };
    let pool = format!("account/{fingerprint}");
    conn.execute_batch("SAVEPOINT shared_booking_observed")?;
    let released = (|| -> Result<usize> {
        let candidates: Vec<(String,String,Option<String>,Option<String>,i64,Option<String>)> = {
            let mut stmt=conn.prepare("SELECT i.work_unit_id,i.caller,i.run_id,i.draw_source,
                i.quota_event_seq,i.draw_provenance FROM shared_booking_intents i
                JOIN auto_pool_claims c ON c.work_unit_id=i.work_unit_id
                WHERE c.pool_id=?1 AND c.state IN ('active','uncertain')
                  AND i.outcome='settled' AND i.settled_ms < ?2 ORDER BY i.work_unit_id")?;
            let rows=stmt.query_map(params![pool,observed],|row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,
                row.get(3)?,row.get(4)?,row.get(5)?)))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        let mut released=0;
        for (id,caller,run,source,event_seq,encoded) in candidates {
            if caller=="swarm" && source.as_deref()==Some("qualified") {
                let Some(run)=run else { continue; };
                let Some(encoded)=encoded else { continue; };
                let provenance: crate::upper_draw::DrawProvenance=serde_json::from_str(&encoded)?;
                let draws=match crate::upper_draw::attributed_booked_run_in_tx(conn,&run,
                    quota_profile_id,event_seq,&provenance,now_ms)? {
                    Ok(draws)=>draws,
                    Err(_)=>{
                        conn.execute("UPDATE auto_pool_claims SET state='uncertain'
                            WHERE work_unit_id=?1 AND state='active'",[&id])?;
                        conn.execute("UPDATE shared_booking_intents SET phase='uncertain',updated_ms=?2
                            WHERE work_unit_id=?1",params![&id,now_ms])?;
                        continue;
                    }
                };
                let mut native=serde_json::Map::new();
                let mut maximum=0;
                for (window,actual) in draws {
                    let key=window_key(&window)?;
                    let changed=conn.execute("UPDATE shared_booking_windows SET actual_milli=?3,
                        actual_event_seq=?4 WHERE work_unit_id=?1 AND window_key=?2",
                        params![&id,key,actual,observation_event_seq])?;
                    if changed!=1 { return Err(anyhow!("booked usage window changed before settlement")); }
                    maximum=maximum.max(actual);
                    native.insert(key,serde_json::json!(actual));
                }
                let actual=serde_json::json!({"percent_milli":maximum,"windows":native});
                conn.execute("UPDATE swarm_benefit_attempt_outcomes SET actual_usage_milli=?2,
                    actual_source='provider_window_delta_inclusive',observed_ms=?3
                    WHERE attempt_id=(SELECT swarm_attempt_id FROM shared_booking_intents
                        WHERE work_unit_id=?1) AND actual_usage_milli IS NULL",
                    params![&id,actual.to_string(),now_ms])?;
            }
            released+=conn.execute("UPDATE auto_pool_claims SET state='released',released_ms=?2
                WHERE work_unit_id=?1 AND state IN ('active','uncertain')",params![&id,now_ms])?;
            conn.execute("UPDATE shared_booking_intents SET phase='released',
                outcome='observed_after_settlement',updated_ms=?2 WHERE work_unit_id=?1",
                params![&id,now_ms])?;
        }
        Ok(released)
    })();
    match released {
        Ok(count) => {
            conn.execute_batch("RELEASE shared_booking_observed")?;
            Ok(count)
        }
        Err(error) => {
            let _ = conn.execute_batch(
                "ROLLBACK TO shared_booking_observed; RELEASE shared_booking_observed",
            );
            Err(error)
        }
    }
}

/// A claimed launch that never bound a run cannot have started a model
/// process, but its Git effect is unknown. Release the account commitment
/// and the app slot; keep the workspace writer and the intent paused for
/// reconciliation. A replay never re-attempts it.
fn release_unbound_shared_launch_in_tx(conn: &Connection, id: &str, now_ms: i64) -> Result<bool> {
    let changed = conn.execute(
        "UPDATE shared_booking_intents SET slot_held=0,outcome='effects_uncertain',updated_ms=?2
        WHERE work_unit_id=?1 AND phase='uncertain' AND launch_hash IS NOT NULL
          AND run_id IS NULL AND outcome IS NULL",
        params![id, now_ms],
    )? == 1;
    if changed {
        conn.execute(
            "UPDATE auto_pool_claims SET state='released',released_ms=?2
            WHERE work_unit_id=?1 AND state IN ('active','uncertain')",
            params![id, now_ms],
        )?;
    }
    Ok(changed)
}

pub(crate) fn claim_shared_launch_effects_in_tx(conn: &Connection, id: &str) -> Result<bool> {
    if conn.is_autocommit() { return Err(anyhow!("launch effects require an admission transaction")); }
    if let Some(intent) = launch_intent(conn, id)? {
        // Claimed/released intents cannot be retried, even if authority has
        // subsequently changed. Only a new effect claim needs validation.
        if intent.phase != "booked" || intent.effects_claimed_ms.is_some() {
                return Ok(false);
        }
        require_launch_authority_in_tx(conn, id, &intent.profile_id)?;
    }
    let changed = conn.execute(
        "UPDATE shared_booking_intents SET phase='uncertain',
        effects_claimed_ms=?2,updated_ms=?2 WHERE work_unit_id=?1 AND phase='booked'
        AND launch_hash IS NOT NULL AND effects_claimed_ms IS NULL",
        params![id, crate::daemon::now()],
    )? == 1;
    if changed {
        conn.execute(
            "UPDATE auto_pool_claims SET state='uncertain'
            WHERE work_unit_id=?1 AND state='active'",
            [id],
        )?;
    }
    Ok(changed)
}

impl Store {
    pub fn book_shared_launch(
        &self,
        req: &LaunchBookingRequest<'_>,
    ) -> Result<LaunchBookingDecision> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let result = book_shared_launch_in_tx(&tx, req)?;
        tx.commit()?;
        Ok(result)
    }

    /// Exclusive durable permission for this launch worker to attempt effects.
    /// Record uncertainty *before* Git/spawn/stdin, so reconnect/restart cannot
    /// turn an unobserved outcome into a second attempt.
    pub fn claim_shared_launch_effects(&self, id: &str) -> Result<bool> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let changed = claim_shared_launch_effects_in_tx(&tx, id)?;
        tx.commit()?;
        Ok(changed)
    }

    /// Attach the exact workspace selected by the launch worker before its
    /// first Git effect. Swarm admits workers before their worktree names are
    /// known, so this upgrades the durable booking from account/slot-only to
    /// the same single-writer hold used by ordinary launches.
    pub fn prepare_shared_launch_workspace(
        &self,
        id: &str,
        path: &str,
        launch_input: &str,
    ) -> Result<()> {
        if !valid_label(path, 4096)
            || !std::path::Path::new(path).is_absolute()
            || std::path::Path::new(path).components().any(|part| {
                matches!(part, std::path::Component::ParentDir | std::path::Component::CurDir)
            })
        {
            return Err(anyhow!("invalid shared launch workspace"));
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let (phase, existing, writer, slot, saved_hash, profile):
            (String, Option<String>, bool, bool, String, String) = tx.query_row(
                "SELECT phase,workspace_path,writer_held,slot_held,launch_hash,profile_id
                 FROM shared_booking_intents WHERE work_unit_id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
            )?;
        if phase != "booked" {
            return Err(anyhow!("shared launch workspace can only be prepared before effects"));
        }
        let expected_old = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(launch_input, existing.as_deref(), slot))?)
        );
        if saved_hash != expected_old {
            return Err(anyhow!("shared launch workspace input differs from its admission"));
        }
        require_launch_authority_in_tx(&tx, id, &profile)?;
        if let Some(existing) = existing {
            if existing == path && writer {
                tx.commit()?;
                return Ok(());
            }
            return Err(anyhow!("shared launch workspace changed after admission"));
        }
        let held: bool = tx.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM shared_booking_intents b
                WHERE b.workspace_path=?1 AND b.writer_held=1 AND b.work_unit_id<>?2
                AND {})", held_intent_sql("b")),
            params![path, id], |row| row.get(0))?;
        let active_writer: bool = tx.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM runs r JOIN workspaces w ON w.id=r.workspace_id
                WHERE w.path=?1 AND w.removed_ms IS NULL
                AND (r.status IN ({HOLDING_STATUSES}) OR EXISTS(SELECT 1 FROM turns t
                    WHERE t.run_id=r.id AND t.status='running' AND t.ended_ms IS NULL))
                AND {})", unbound_run_sql("r")),
            [path], |row| row.get(0))?;
        let planned_writer: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM auto_launch_intents i
             JOIN auto_pool_claims c ON c.work_unit_id=i.work_unit_id
             WHERE i.planned_path=?1 AND c.state IN ('active','uncertain'))",
            [path], |row| row.get(0))?;
        if held || active_writer || planned_writer {
            return Err(anyhow!("workspace_writer_busy"));
        }
        let resource_hash = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&(launch_input, Some(path), slot))?)
        );
        let changed = tx.execute(
            "UPDATE shared_booking_intents SET launch_hash=?2,workspace_path=?3,
             writer_held=1,updated_ms=?4 WHERE work_unit_id=?1 AND phase='booked'
             AND workspace_path IS NULL AND writer_held=0",
            params![id, resource_hash, path, crate::daemon::now()],
        )?;
        if changed != 1 {
            return Err(anyhow!("shared launch workspace was prepared concurrently"));
        }
        tx.commit()?;
        Ok(())
    }

    /// The immutable request digest that admitted a Swarm worker; prepare and
    /// claim revalidate the booking against the registered admission before any effect.
    pub fn swarm_launch_input(&self, id: &str) -> Result<String> {
        let stored: Option<String> = self.conn.query_row(
            "SELECT swarm_attempt_id FROM shared_booking_intents
             WHERE work_unit_id=?1 AND caller='swarm'",
            [id], |row| row.get(0))?;
        let attempt = stored
            .ok_or_else(|| anyhow!("Swarm launch has no registered admission candidate"))?;
        Ok(self.conn.query_row(
            "SELECT request_sha256 FROM swarm_admissions WHERE attempt_id=?1",
            [&attempt], |row| row.get(0))?)
    }

    pub fn book_shared_account(&self, req: &AccountBookingRequest<'_>) -> Result<BookingDecision> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let result = book_shared_account_in_tx(&tx, req)?;
        tx.commit()?;
        Ok(result)
    }

    /// A confirmed pre-effect failure can release the held capacity. Once a
    /// launch is uncertain, this path cannot assert that no allowance was used.
    pub fn release_shared_booking_pre_effect(&self, id: &str) -> Result<bool> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE shared_booking_intents SET phase='released',updated_ms=?2,slot_held=0,writer_held=0
            WHERE work_unit_id=?1 AND phase='booked'",
            params![id, crate::daemon::now()],
        )? == 1;
        if changed {
            tx.execute(
                "UPDATE auto_pool_claims SET state='released',released_ms=?2
                WHERE work_unit_id=?1 AND state='active'",
                params![id, crate::daemon::now()],
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Settle a bound run inside the caller's terminal-run savepoint.
    pub fn settle_shared_launch_run(
        &self,
        run_id: &str,
        process_gone: bool,
    ) -> Result<Option<LaunchSettlement>> {
        settle_shared_launch_run_in_tx(&self.conn, run_id, process_gone, crate::daemon::now())
    }

    /// A run lost by an earlier daemon, whose supervisor and harness the
    /// caller has now confirmed gone.
    pub fn settle_lost_shared_launch(&self, run_id: &str) -> Result<bool> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let settled = settle_shared_launch_run_in_tx(&tx, run_id, true, crate::daemon::now())?;
        tx.commit()?;
        Ok(settled.is_some())
    }

    pub fn shared_launch_intent(&self, id: &str) -> Result<Option<SharedLaunchIntent>> {
        launch_intent(&self.conn, id)
    }

    /// Where a booking's upper draw came from (`fixture` or `qualified`,
    /// None for a booking made before this was recorded) and, when
    /// qualified, its provenance: bucket, samples and their observations.
    pub fn shared_booking_draw(
        &self,
        id: &str,
    ) -> Result<Option<(Option<String>, Option<crate::upper_draw::DrawProvenance>)>> {
        let row: Option<(Option<String>, Option<String>)> = self
            .conn
            .query_row(
                "SELECT draw_source,draw_provenance FROM shared_booking_intents WHERE work_unit_id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        row.map(|(source, provenance)| {
            Ok((
                source,
                provenance
                    .map(|encoded| serde_json::from_str(&encoded))
                    .transpose()?,
            ))
        })
        .transpose()
    }

    /// True while a run is the unsettled result of a shared launch booking:
    /// its admission was that booking, and its supervisor must be recorded
    /// before spawn so recovery can tell an unstarted run from a lost one.
    pub fn shared_launch_bound_unsettled(&self, run_id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM shared_booking_intents
            WHERE run_id=?1 AND settled_ms IS NULL)",
            [run_id],
            |row| row.get(0),
        )?)
    }

    /// The shared launch that holds this path's single writer, if any,
    /// other than the caller's own booking or bound run.
    pub fn shared_writer_hold(
        &self,
        path: &str,
        except_work_unit: Option<&str>,
        except_run: Option<&str>,
    ) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT b.work_unit_id FROM shared_booking_intents b
                WHERE b.workspace_path=?1 AND b.writer_held=1 AND {}
                  AND (?2 IS NULL OR b.work_unit_id<>?2)
                  AND (?3 IS NULL OR b.run_id IS NULL OR b.run_id<>?3)
                ORDER BY b.work_unit_id LIMIT 1",
                    held_intent_sql("b")
                ),
                params![path, except_work_unit, except_run],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// The claiming worker stopped before binding a run (an error or a
    /// dropped worker). See release_unbound_shared_launch_in_tx.
    pub fn release_unbound_shared_launch(&self, id: &str) -> Result<bool> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let changed = release_unbound_shared_launch_in_tx(&tx, id, crate::daemon::now())?;
        tx.commit()?;
        Ok(changed)
    }

    /// Startup reconciliation, before any supervisor is reattached. The old
    /// daemon's launch workers are gone. A booked but unclaimed intent never
    /// requested an effect and is released. A claimed intent with no bound
    /// run keeps its writer for reconciliation. A bound run that already
    /// left every holding status is settled. Bound runs that may still own a
    /// process are left to supervisor reconciliation, which reattaches them
    /// (the binding stays) or settles them once their processes are gone.
    pub fn reconcile_shared_launches_on_start(&self) -> Result<Vec<serde_json::Value>> {
        let now = crate::daemon::now();
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let mut report = Vec::new();
        // The daemon's own launch requests are gone: their slot holds go.
        tx.execute("DELETE FROM app_slot_holds", [])?;
        release_orphaned_swarm_bookings_in_tx(&tx, now)?;
        // A booked Swarm worker belongs to its durable, still registered
        // attempt, which dispatch recovery launches again: it keeps its
        // booking. Every other unclaimed booking had only a request.
        let unclaimed: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT work_unit_id FROM shared_booking_intents
                WHERE phase='booked' AND launch_hash IS NOT NULL AND effects_claimed_ms IS NULL
                  AND NOT (caller='swarm' AND EXISTS(SELECT 1 FROM swarm_attempts a
                      WHERE 'swarm/'||a.id=work_unit_id AND a.status='registered'))
                ORDER BY work_unit_id",
            )?;
            let rows = stmt.query_map([], |row| row.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for id in unclaimed {
            tx.execute(
                "UPDATE shared_booking_intents SET phase='released',slot_held=0,writer_held=0,
                outcome='released_unclaimed',updated_ms=?2 WHERE work_unit_id=?1",
                params![id, now],
            )?;
            tx.execute(
                "UPDATE auto_pool_claims SET state='released',released_ms=?2
                WHERE work_unit_id=?1 AND state IN ('active','uncertain')",
                params![id, now],
            )?;
            report.push(serde_json::json!({"work_unit_id": id, "result": "released_unclaimed"}));
        }
        let unbound: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT work_unit_id FROM shared_booking_intents
                WHERE phase='uncertain' AND launch_hash IS NOT NULL AND run_id IS NULL
                  AND outcome IS NULL ORDER BY work_unit_id",
            )?;
            let rows = stmt.query_map([], |row| row.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for id in unbound {
            if release_unbound_shared_launch_in_tx(&tx, &id, now)? {
                report.push(serde_json::json!({"work_unit_id": id, "result": "effects_uncertain"}));
            }
        }
        let settled = settle_finished_shared_launches_in_tx(&tx, now)?;
        if settled > 0 {
            report.push(serde_json::json!({"result": "settled_finished_runs", "count": settled}));
        }
        tx.commit()?;
        Ok(report)
    }

    pub fn mark_shared_booking_uncertain(&self, id: &str) -> Result<()> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE shared_booking_intents SET phase='uncertain',updated_ms=?2
            WHERE work_unit_id=?1 AND phase='booked'",
            params![id, crate::daemon::now()],
        )? == 1;
        if changed {
            tx.execute(
                "UPDATE auto_pool_claims SET state='uncertain'
            WHERE work_unit_id=?1 AND state='active'",
                [id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auto_quota::{QuotaSnapshot, QuotaWindow};
    use crate::store::Store;
    use std::path::Path;

    fn observed(store: &Store, profile: &str, used: [f64; 2]) -> i64 {
        observed_at(store, profile, used, 1000)
    }

    fn observed_at(store: &Store, profile: &str, used: [f64; 2], at_ms: i64) -> i64 {
        let snapshot = QuotaSnapshot {
            ordinary_usage_allowed: Some(true),
            observed_ms: at_ms,
            expires_ms: 60_000,
            native_uncertain_until_ms: None,
            windows: ["short", "long"]
                .into_iter()
                .zip(used)
                .map(|(name, used_percent)| QuotaWindow {
                    pool_id: profile.into(),
                    bucket_id: name.into(),
                    window: name.into(),
                    model: None,
                    model_family: None,
                    plan_type: Some("pro".into()),
                    used_percent,
                    reset_ms: Some(90_000),
                    duration_mins: Some(60),
                    observed_ms: at_ms,
                    expires_ms: 60_000,
                })
                .collect(),
        };
        let event = store
            .insert_event(
                at_ms,
                None,
                None,
                "quota",
                "fixture",
                "exact",
                &serde_json::json!({}),
            )
            .unwrap();
        store
            .insert_auto_quota(event.seq, profile, "fixture/structured", &snapshot)
            .unwrap();
        event.seq
    }

    /// A Claude reading as the daemon records one: an `allowed` event
    /// (explicit allowance) stamped with the identity read's plan, recorded
    /// by the run `run` it arrived in.
    fn claude_reading(store: &Store, run: Option<&str>, used: [f64; 2], plan: &str, at_ms: i64) -> i64 {
        reading_of(store, "claude", CLAUDE_READING_SOURCE, run, used, plan, at_ms)
    }

    fn reading_of(store: &Store, profile: &str, source: &str, run: Option<&str>, used: [f64; 2], plan: &str,
        at_ms: i64) -> i64 {
        let snapshot = QuotaSnapshot {
            ordinary_usage_allowed: Some(true),
            observed_ms: at_ms,
            expires_ms: at_ms + 60_000,
            native_uncertain_until_ms: None,
            windows: ["five_hour", "seven_day"].into_iter().zip(used)
                .map(|(name, used_percent)| QuotaWindow {
                    pool_id: profile.into(), bucket_id: name.into(), window: name.into(),
                    model: None, model_family: None, plan_type: Some(plan.into()), used_percent,
                    reset_ms: Some(at_ms + 36_000_000), duration_mins: None,
                    observed_ms: at_ms, expires_ms: at_ms + 60_000,
                }).collect(),
        };
        let event = store.insert_event(at_ms, None, run, "auto_quota", "harness", "normalized",
            &serde_json::json!({})).unwrap();
        assert!(store.insert_auto_quota(event.seq, profile, source, &snapshot).unwrap());
        event.seq
    }

    fn claude_run(store: &Store, run: &str, from: i64, to: i64) {
        store.conn.execute(
            "INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms)
            VALUES('w-'||?1,'/repo/'||?1,'/repo','/repo','worktree','{}',?2)", params![run, from]).unwrap();
        store.conn.execute(
            "INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms)
            VALUES('t-'||?1,'task','prompt','/repo','w-'||?1,?2)", params![run, from]).unwrap();
        store.conn.execute(
            "INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,ended_ms,title,capabilities)
            VALUES(?1,'t-'||?1,'claude','claude','w-'||?1,'completed',?2,?3,'run','{}')",
            params![run, from, to]).unwrap();
    }

    /// The owner's decision: a Claude reading backs a booking
    /// for up to 15 minutes, combined with every draw committed on the
    /// account since it; its plan is the identity read's, and a changed plan
    /// or unbooked work since the reading refuses. Other readings keep their
    /// own one-minute term.
    #[test]
    fn a_claude_reading_backs_a_booking_for_fifteen_minutes_with_the_draws_since() {
        const MIN: i64 = 60_000;
        let t0 = 10 * MIN;
        let store = Store::open(Path::new(":memory:")).unwrap();
        let auth = |plan: &str| crate::auto_collect::ClaudeAuth {
            fingerprint: "c".repeat(64), observed_ms: 0, plan: Some(plan.into()) };
        store.record_claude_identity("claude", &auth("max")).unwrap();
        // The reading arrived inside the run that last used the account.
        claude_run(&store, "reader", t0 - MIN, t0 + 5_000);
        let reading = claude_reading(&store, Some("reader"), [80.0, 10.0], "max", t0);
        let at = |id: &'static str, now: i64, draw: &'static [i64]| AccountBookingRequest {
            id, request_hash: id, caller: "ordinary", route_id: "claude/sonnet",
            profile_id: "claude", quota_profile_id: "claude", account_generation: 1,
            quota_event_seq: reading, now_ms: now, draw: BookingDraw::Fixture(draw),
            allocation_remaining_milli: None };
        // 19 points of room in the five-hour window (80% used, one point held back).
        assert_eq!(store.book_shared_account(&at("late", t0 + 15 * MIN, &[1_000, 1_000])).unwrap(),
            BookingDecision::Blocked("snapshot_expired"), "15 minutes is the whole term");
        assert_eq!(store.book_shared_account(&at("first", t0 + 2 * MIN, &[10_000, 1_000])).unwrap(),
            BookingDecision::Booked, "a two-minute-old Claude reading backs a booking");
        assert!(matches!(preview_account_fit_with(&store.conn, "claude",
            PreviewDraw::Fixture { quota_event_seq: reading, upper_draw_milli: &[1_000, 1_000] }, t0 + 14 * MIN).unwrap(),
            AccountFitPreview::Windows { .. }), "selection sees the same term");
        // Every draw committed since the reading counts against it.
        assert_eq!(store.book_shared_account(&at("second", t0 + 14 * MIN, &[10_000, 1_000])).unwrap(),
            BookingDecision::Blocked("shared_pool_headroom"));
        assert_eq!(store.book_shared_account(&at("third", t0 + 14 * MIN, &[8_000, 1_000])).unwrap(),
            BookingDecision::Booked);
        // Unbooked work since the reading has no committed draw: refused.
        claude_run(&store, "unbooked", t0 + 3 * MIN, t0 + 4 * MIN);
        assert_eq!(store.book_shared_account(&at("fourth", t0 + 5 * MIN, &[1, 1])).unwrap(),
            BookingDecision::Blocked("unbooked_work_since_reading"));
        store.conn.execute("DELETE FROM runs WHERE id='unbooked'", []).unwrap();
        assert_eq!(store.book_shared_account(&at("fifth", t0 + 5 * MIN, &[1, 1])).unwrap(),
            BookingDecision::Booked);
        // A new identity read with another plan: the reading is of the old plan.
        store.record_claude_identity("claude", &auth("pro")).unwrap();
        assert_eq!(store.book_shared_account(&at("sixth", t0 + 5 * MIN, &[1, 1])).unwrap(),
            BookingDecision::Blocked("plan_changed"));
        // Another source keeps its own one-minute term.
        store.record_auto_account_identity("codex", &"d".repeat(64)).unwrap();
        let codex = reading_of(&store, "codex", "codex-app/native-update", None, [10.0, 10.0], "pro", t0);
        let codex_at = |now: i64| AccountBookingRequest { id: "codex", request_hash: "codex", caller: "ordinary",
            route_id: "codex/sol", profile_id: "codex", quota_profile_id: "codex", account_generation: 1,
            quota_event_seq: codex, now_ms: now, draw: BookingDraw::Fixture(&[1, 1]),
            allocation_remaining_milli: None };
        assert_eq!(store.book_shared_account(&codex_at(t0 + 2 * MIN)).unwrap(),
            BookingDecision::Blocked("snapshot_expired"));
        assert_eq!(store.book_shared_account(&codex_at(t0 + 30_000)).unwrap(), BookingDecision::Booked);
    }

    #[test]
    fn linked_profiles_share_each_window_and_replay_one_booking() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let fingerprint = "a".repeat(64);
        store
            .record_auto_account_identity("codex", &fingerprint)
            .unwrap();
        store
            .record_auto_account_identity("alias", &fingerprint)
            .unwrap();
        let first_observation = observed(&store, "codex", [90.0, 92.0]);
        let alias_observation = observed(&store, "alias", [90.0, 92.0]);
        let first = AccountBookingRequest {
            id: "swarm/job-1",
            request_hash: "first",
            caller: "swarm",
            route_id: "codex/sol",
            profile_id: "codex",
            quota_profile_id: "codex",
            account_generation: 1,
            quota_event_seq: first_observation,
            now_ms: 2000,
            draw: BookingDraw::Fixture(&[4_000, 4_000]),
            allocation_remaining_milli: None,
        };
        assert!(
            book_shared_account_in_tx(&store.conn, &first).is_err(),
            "the composable primitive must refuse a call outside a transaction"
        );
        assert_eq!(
            store.book_shared_account(&first).unwrap(),
            BookingDecision::Booked
        );
        assert_eq!(
            store.book_shared_account(&first).unwrap(),
            BookingDecision::Replayed
        );
        let changed_route = AccountBookingRequest {
            route_id: "codex/astra",
            ..first
        };
        assert!(
            store.book_shared_account(&changed_route).is_err(),
            "a logical ID cannot replay a different route with the same caller hash"
        );
        let second = AccountBookingRequest {
            id: "auto/job-2",
            request_hash: "second",
            caller: "auto",
            route_id: "codex/sol",
            profile_id: "alias",
            quota_profile_id: "alias",
            account_generation: 1,
            quota_event_seq: alias_observation,
            now_ms: 2000,
            draw: BookingDraw::Fixture(&[5_000, 5_000]),
            allocation_remaining_milli: None,
        };
        assert_eq!(
            store.book_shared_account(&second).unwrap(),
            BookingDecision::Blocked("shared_pool_headroom")
        );
        store.mark_shared_booking_uncertain(first.id).unwrap();
        assert_eq!(
            store.book_shared_account(&second).unwrap(),
            BookingDecision::Blocked("shared_pool_headroom")
        );
        assert!(
            !store.release_shared_booking_pre_effect(first.id).unwrap(),
            "an uncertain effect cannot release its account commitment"
        );
    }

    #[test]
    fn delayed_swarm_usage_waits_for_native_children_and_settles_once() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let fingerprint = "a".repeat(64);
        store.record_auto_account_identity("codex", &fingerprint).unwrap();
        let before_seq = observed_at(&store, "codex", [10.0, 20.0], 1_000);
        let before = store.latest_auto_quota("codex").unwrap().unwrap().snapshot;

        let insert_run = |id: &str, parent: Option<&str>, relation: Option<&str>,
                          created: i64, ended: Option<i64>, status: &str| {
            store.conn.execute(
                "INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms)
                 VALUES('w-'||?1,'/repo/'||?1,'/repo','/repo','worktree','{}',?2)",
                params![id, created],
            ).unwrap();
            store.conn.execute(
                "INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms)
                 VALUES('t-'||?1,'task','prompt','/repo','w-'||?1,?2)",
                params![id, created],
            ).unwrap();
            store.conn.execute(
                "INSERT INTO runs(id,task_id,parent_run_id,harness,harness_version,profile_id,
                 model,effort,workspace_id,status,created_ms,ended_ms,title,relation_source,capabilities)
                 VALUES(?1,'t-'||?1,?2,'codex-app','0.155','codex','gpt-6-sol','medium',
                 'w-'||?1,?3,?4,?5,'run',?6,'{}')",
                params![id, parent, status, created, ended, relation],
            ).unwrap();
        };
        insert_run("swarm-parent", None, None, 1_100, Some(1_300), "completed");
        insert_run("swarm-child", Some("swarm-parent"), Some("native"), 1_150, None, "running");

        let provenance = crate::upper_draw::DrawProvenance {
            method: crate::upper_draw::METHOD.into(),
            bucket: crate::upper_draw::DrawBucket::agent(
                "codex-app", Some("gpt-6-sol"), Some("medium")),
            account_pool: format!("account/{fingerprint}"),
            account_generation: 1,
            plan_type: "pro".into(),
            harness_version: "0.155".into(),
            cited_quota_event_seq: before_seq,
            sample_count: 5,
            samples: Vec::new(),
            oldest_sample_ms: 0,
            newest_sample_ms: 0,
            age_ms: 0,
            windows: Vec::new(),
        };
        store.conn.execute(
            "INSERT INTO shared_booking_intents(work_unit_id,request_hash,caller,route_id,
             profile_id,quota_profile_id,account_generation,quota_event_seq,phase,created_ms,
             updated_ms,run_id,settled_ms,outcome,draw_source,draw_provenance)
             VALUES('swarm/attempt-usage','hash','swarm','codex/sol','codex','codex',1,?1,
             'uncertain',1100,1500,'swarm-parent',1500,'settled','qualified',?2)",
            params![before_seq, serde_json::to_string(&provenance).unwrap()],
        ).unwrap();
        store.conn.execute(
            "INSERT INTO auto_pool_claims(work_unit_id,pool_id,account_generation,state,created_ms)
             VALUES('swarm/attempt-usage',?1,1,'uncertain',1100)",
            [format!("account/{fingerprint}")],
        ).unwrap();
        for (window, amount) in before.windows.iter().zip([3_000_i64, 3_000]) {
            store.conn.execute(
                "INSERT INTO shared_booking_windows(work_unit_id,pool_id,window_key,amount_milli)
                 VALUES('swarm/attempt-usage',?1,?2,?3)",
                params![format!("account/{fingerprint}"), window_key(window).unwrap(), amount],
            ).unwrap();
        }

        observed_at(&store, "codex", [14.0, 21.0], 62_000);
        let state: String = store.conn.query_row(
            "SELECT state FROM auto_pool_claims WHERE work_unit_id='swarm/attempt-usage'",
            [], |row| row.get(0)).unwrap();
        assert_eq!(state, "uncertain", "an unfinished native child keeps the reservation");

        store.conn.execute(
            "UPDATE runs SET status='completed',ended_ms=1400 WHERE id='swarm-child'", []).unwrap();
        observed_at(&store, "codex", [14.0, 21.0], 63_000);
        let settled: (String, Vec<i64>, Vec<Option<i64>>) = {
            let state = store.conn.query_row(
                "SELECT state FROM auto_pool_claims WHERE work_unit_id='swarm/attempt-usage'",
                [], |row| row.get(0)).unwrap();
            let mut stmt = store.conn.prepare(
                "SELECT amount_milli,actual_milli FROM shared_booking_windows
                 WHERE work_unit_id='swarm/attempt-usage' ORDER BY window_key").unwrap();
            let rows: Vec<(i64,Option<i64>)> = stmt.query_map([], |row| Ok((row.get(0)?,row.get(1)?)))
                .unwrap().map(Result::unwrap).collect();
            (state, rows.iter().map(|x| x.0).collect(), rows.iter().map(|x| x.1).collect())
        };
        assert_eq!(settled.0, "released");
        assert_eq!(settled.1, vec![3_000, 3_000]);
        assert_eq!(settled.2, vec![Some(3_000), Some(6_000)],
            "parent and native child share one inclusive provider delta");

        observed_at(&store, "codex", [14.0, 21.0], 64_000);
        let actuals: Vec<i64> = store.conn.prepare(
            "SELECT actual_milli FROM shared_booking_windows
             WHERE work_unit_id='swarm/attempt-usage' ORDER BY window_key").unwrap()
            .query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(actuals, vec![3_000, 6_000], "later readings do not settle usage twice");
    }

    #[test]
    fn two_connections_cannot_commit_the_last_account_window_twice() {
        use std::sync::{Arc, Barrier};
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("booking.sqlite");
        let store = Store::open(&db).unwrap();
        store
            .record_auto_account_identity("codex", &"b".repeat(64))
            .unwrap();
        let event = observed(&store, "codex", [92.0, 92.0]);
        drop(store);
        let barrier = Arc::new(Barrier::new(2));
        let handles: Vec<_> = (0..2)
            .map(|n| {
                let db = db.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let store = Store::open(&db).unwrap();
                    let id = format!("client/{n}");
                    let req = AccountBookingRequest {
                        id: &id,
                        request_hash: "same-work",
                        caller: "swarm",
                        route_id: "codex/sol",
                        profile_id: "codex",
                        quota_profile_id: "codex",
                        account_generation: 1,
                        quota_event_seq: event,
                        now_ms: 2000,
                        draw: BookingDraw::Fixture(&[6_000, 6_000]),
                        allocation_remaining_milli: None,
                    };
                    barrier.wait();
                    store.book_shared_account(&req).unwrap()
                })
            })
            .collect();
        let outcomes: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        assert_eq!(
            outcomes
                .iter()
                .filter(|outcome| **outcome == BookingDecision::Booked)
                .count(),
            1
        );
        assert_eq!(
            outcomes
                .iter()
                .filter(|outcome| **outcome == BookingDecision::Blocked("shared_pool_headroom"))
                .count(),
            1
        );
        let reopened = Store::open(&db).unwrap();
        let active: i64 = reopened
            .conn
            .query_row(
                "SELECT COUNT(*) FROM auto_pool_claims
            WHERE state='active'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            active, 1,
            "restart retains exactly one durable account claim"
        );
    }

    #[test]
    fn stale_identity_snapshot_and_pre_effect_release_have_scoped_results() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        store
            .record_auto_account_identity("codex", &"c".repeat(64))
            .unwrap();
        let event = observed(&store, "codex", [90.0, 92.0]);
        let req = AccountBookingRequest {
            id: "ordinary/turn",
            request_hash: "ordinary",
            caller: "ordinary",
            route_id: "codex/sol",
            profile_id: "codex",
            quota_profile_id: "codex",
            account_generation: 1,
            quota_event_seq: event,
            now_ms: 2000,
            draw: BookingDraw::Fixture(&[4_000, 4_000]),
            allocation_remaining_milli: None,
        };
        let stale_generation = AccountBookingRequest {
            account_generation: 2,
            ..req
        };
        assert_eq!(
            store.book_shared_account(&stale_generation).unwrap(),
            BookingDecision::Blocked("account_identity_changed")
        );
        let expired = AccountBookingRequest {
            now_ms: 60_000,
            ..req
        };
        assert_eq!(
            store.book_shared_account(&expired).unwrap(),
            BookingDecision::Blocked("snapshot_expired")
        );
        let tiny_allocation = AccountBookingRequest {
            allocation_remaining_milli: Some(&[5_000, 3_000]),
            ..req
        };
        assert_eq!(
            store.book_shared_account(&tiny_allocation).unwrap(),
            BookingDecision::Blocked("allocation_exhausted")
        );
        assert_eq!(
            store.book_shared_account(&req).unwrap(),
            BookingDecision::Booked
        );
        assert_eq!(
            store.release_stale_unstarted_auto_pool_claims().unwrap(),
            0,
            "Auto restart reconciliation must not release a shared booking it does not own"
        );
        assert!(store.release_shared_booking_pre_effect(req.id).unwrap());
        assert!(!store.release_shared_booking_pre_effect(req.id).unwrap());
        let old_snapshot = AccountBookingRequest {
            id: "ordinary/next",
            ..req
        };
        let newer = observed(&store, "codex", [95.0, 95.0]);
        assert_eq!(
            store.book_shared_account(&old_snapshot).unwrap(),
            BookingDecision::Blocked("snapshot_superseded")
        );
        let current = AccountBookingRequest {
            quota_event_seq: newer,
            ..old_snapshot
        };
        assert_eq!(
            store.book_shared_account(&current).unwrap(),
            BookingDecision::Booked
        );
    }

    #[test]
    fn launch_booking_holds_writer_slot_and_claims_effects_once() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        for (profile, fingerprint) in [("first", "d".repeat(64)), ("second", "e".repeat(64))] {
            store
                .record_auto_account_identity(profile, &fingerprint)
                .unwrap();
        }
        let first_event = observed(&store, "first", [90.0, 90.0]);
        let second_event = observed(&store, "second", [90.0, 90.0]);
        store
            .conn
            .execute(
                "INSERT INTO meta(key,value) VALUES('agents.max_active','1')",
                [],
            )
            .unwrap();
        let first_account = AccountBookingRequest {
            id: "launch/first",
            request_hash: "first",
            // Ordinary start uses this shared writer/slot boundary without
            // a Swarm admission (daemon::launch_task caller provenance).
            caller: "ordinary",
            route_id: "codex/sol",
            profile_id: "first",
            quota_profile_id: "first",
            account_generation: 1,
            quota_event_seq: first_event,
            now_ms: 2000,
            draw: BookingDraw::Fixture(&[4_000, 4_000]),
            allocation_remaining_milli: None,
        };
        let first = LaunchBookingRequest {
            account: &first_account,
            workspace_path: Some("/repo/shared"),
            consume_agent_slot: true,
            launch_hash: "first-launch",
        };
        let admitted = store.book_shared_launch(&first).unwrap();
        assert!(
            matches!(admitted, LaunchBookingDecision::Booked(ref intent) if intent.phase == "booked")
        );
        let second_account = AccountBookingRequest {
            id: "launch/second",
            request_hash: "second",
            profile_id: "second",
            quota_profile_id: "second",
            quota_event_seq: second_event,
            ..first_account
        };
        let competing_writer = LaunchBookingRequest {
            account: &second_account,
            ..first
        };
        assert_eq!(
            store.book_shared_launch(&competing_writer).unwrap(),
            LaunchBookingDecision::Blocked("workspace_writer_busy")
        );
        let independent_writer = LaunchBookingRequest {
            workspace_path: Some("/repo/other"),
            ..competing_writer
        };
        assert_eq!(
            store.book_shared_launch(&independent_writer).unwrap(),
            LaunchBookingDecision::Blocked("global_agent_limit")
        );
        assert!(store.claim_shared_launch_effects(first_account.id).unwrap());
        assert!(
            !store.claim_shared_launch_effects(first_account.id).unwrap(),
            "only one reconnecting caller may attempt launch effects"
        );
        assert!(!store
            .release_shared_booking_pre_effect(first_account.id)
            .unwrap());
        let replay = store.book_shared_launch(&first).unwrap();
        assert!(
            matches!(replay, LaunchBookingDecision::Replayed(ref intent) if intent.phase == "uncertain")
        );
        let changed = LaunchBookingRequest {
            workspace_path: Some("/repo/changed"),
            ..first
        };
        assert!(store.book_shared_launch(&changed).is_err());
        let claims: i64 = store
            .conn
            .query_row("SELECT COUNT(*) FROM auto_pool_claims", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(
            claims, 1,
            "blocked writer/slot requests cannot retain account claims"
        );
    }

    fn account<'a>(
        id: &'a str,
        profile: &'a str,
        event: i64,
        draw: &'a [i64],
    ) -> AccountBookingRequest<'a> {
        AccountBookingRequest {
            id,
            request_hash: id,
            caller: "ordinary",
            route_id: "codex/sol",
            profile_id: profile,
            quota_profile_id: profile,
            account_generation: 1,
            quota_event_seq: event,
            now_ms: 2000,
            draw: BookingDraw::Fixture(draw),
            allocation_remaining_milli: None,
        }
    }

    fn launch<'a>(
        account: &'a AccountBookingRequest<'a>,
        path: &'a str,
    ) -> LaunchBookingRequest<'a> {
        LaunchBookingRequest {
            account,
            workspace_path: Some(path),
            consume_agent_slot: true,
            launch_hash: account.id,
        }
    }

    fn queued_run(store: &Store, run: &str, profile: &str, path: &str) {
        store
            .conn
            .execute(
                "INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms)
                VALUES('w-'||?1,?2,?2,?2,'current','{}',0)",
                params![run, path],
            )
            .unwrap();
        store
            .conn
            .execute(
                "INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms)
                VALUES('t-'||?1,'task','prompt',?2,'w-'||?1,0)",
                params![run, path],
            )
            .unwrap();
        store
            .conn
            .execute(
                "INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,title,capabilities)
                VALUES(?1,'t-'||?1,'codex-app',?2,'w-'||?1,'queued',0,'run','{}')",
                params![run, profile],
            )
            .unwrap();
    }

    fn bind(store: &Store, id: &str, run: &str) -> Result<()> {
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate)?;
        bind_shared_launch_run_in_tx(&tx, id, run, 2500)?;
        tx.commit()?;
        Ok(())
    }

    fn start(store: &Store, run: &str) {
        store
            .conn
            .execute(
                "UPDATE runs SET status='running',run_dir='/tmp/'||?1,process_generation=1 WHERE id=?1",
                [run],
            )
            .unwrap();
    }

    fn settle(store: &Store, run: &str, status: &str, at: i64) -> Option<LaunchSettlement> {
        store
            .conn
            .execute(
                "UPDATE runs SET status=?2,ended_ms=?3 WHERE id=?1",
                params![run, status, at],
            )
            .unwrap();
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        let settled = settle_shared_launch_run_in_tx(&tx, run, true, at).unwrap();
        tx.commit().unwrap();
        settled
    }

    fn claim_state(store: &Store, id: &str) -> String {
        store
            .conn
            .query_row(
                "SELECT state FROM auto_pool_claims WHERE work_unit_id=?1",
                [id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn identities(store: &Store, profiles: &[(&str, char)]) {
        for (profile, digit) in profiles {
            store
                .record_auto_account_identity(profile, &digit.to_string().repeat(64))
                .unwrap();
        }
    }

    fn agent_limit(store: &Store, limit: i64) {
        store
            .conn
            .execute(
                "INSERT INTO meta(key,value) VALUES('agents.max_active',?1)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                [limit.to_string()],
            )
            .unwrap();
    }

    #[test]
    fn bound_run_is_counted_once_and_settlement_releases_its_slot_and_writer() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        identities(
            &store,
            &[
                ("first", 'a'),
                ("alias", 'a'),
                ("second", 'b'),
                ("third", 'c'),
            ],
        );
        let first_event = observed(&store, "first", [90.0, 90.0]);
        let alias_event = observed(&store, "alias", [90.0, 90.0]);
        let second_event = observed(&store, "second", [90.0, 90.0]);
        let third_event = observed(&store, "third", [90.0, 90.0]);
        agent_limit(&store, 2);
        let a = account("launch/a", "first", first_event, &[4_000, 4_000]);
        assert!(matches!(
            store.book_shared_launch(&launch(&a, "/repo/a")).unwrap(),
            LaunchBookingDecision::Booked(_)
        ));
        assert!(store.claim_shared_launch_effects("launch/a").unwrap());
        queued_run(&store, "run-a", "first", "/repo/a");
        bind(&store, "launch/a", "run-a").unwrap();
        start(&store, "run-a");

        // One running run plus its own hold must count as one of two slots.
        let b = account("launch/b", "second", second_event, &[4_000, 4_000]);
        assert!(
            matches!(
                store.book_shared_launch(&launch(&b, "/repo/b")).unwrap(),
                LaunchBookingDecision::Booked(_)
            ),
            "a held booking that became a running process is counted once"
        );
        let c = account("launch/c", "third", third_event, &[4_000, 4_000]);
        assert_eq!(
            store.book_shared_launch(&launch(&c, "/repo/c")).unwrap(),
            LaunchBookingDecision::Blocked("global_agent_limit")
        );
        let same_writer = account("launch/writer", "third", third_event, &[4_000, 4_000]);
        assert_eq!(
            store
                .book_shared_launch(&launch(&same_writer, "/repo/a"))
                .unwrap(),
            LaunchBookingDecision::Blocked("workspace_writer_busy")
        );
        assert_eq!(
            store
                .shared_writer_hold("/repo/a", None, None)
                .unwrap()
                .as_deref(),
            Some("launch/a")
        );
        assert_eq!(
            store
                .shared_writer_hold("/repo/a", None, Some("run-a"))
                .unwrap(),
            None,
            "the bound run itself is the writer its booking holds"
        );

        // The bound run's draw is in its committed windows, so it does not
        // also occupy the whole account as if it were unmetered work.
        store.release_shared_booking_pre_effect("launch/b").unwrap();
        let alias = account("launch/alias", "alias", alias_event, &[5_000, 5_000]);
        assert!(matches!(
            store.book_shared_account(&alias).unwrap(),
            BookingDecision::Booked
        ));
        let too_much = account("launch/too-much", "alias", alias_event, &[2_000, 2_000]);
        assert_eq!(
            store.book_shared_account(&too_much).unwrap(),
            BookingDecision::Blocked("shared_pool_headroom"),
            "the running run's committed draw still counts in every window"
        );
        assert!(
            !store
                .auto_claim_conflicts_with_run("first", "run-a")
                .unwrap(),
            "the bound run's own turn is admitted by its booking"
        );
        assert!(
            store.auto_claim_conflicts_with_run("first", "").unwrap(),
            "unbooked manual work still sees the committed account"
        );
        store
            .release_shared_booking_pre_effect("launch/alias")
            .unwrap();

        assert_eq!(
            settle(&store, "run-a", "completed", 3000),
            Some(LaunchSettlement::Retained)
        );
        assert_eq!(
            store.shared_writer_hold("/repo/a", None, None).unwrap(),
            None
        );
        assert!(
            matches!(
                store.book_shared_launch(&launch(&c, "/repo/c")).unwrap(),
                LaunchBookingDecision::Booked(_)
            ),
            "settlement frees the slot"
        );
        assert_eq!(
            claim_state(&store, "launch/a"),
            "uncertain",
            "a process ran: its account draw stays committed after exit"
        );
        let after = account("launch/after", "alias", alias_event, &[7_000, 7_000]);
        assert_eq!(
            store.book_shared_account(&after).unwrap(),
            BookingDecision::Blocked("shared_pool_headroom")
        );
        observed_at(&store, "alias", [95.0, 95.0], 2900);
        assert_eq!(
            claim_state(&store, "launch/a"),
            "uncertain",
            "an observation taken before settlement cannot include the draw"
        );
        let fresh = observed_at(&store, "alias", [95.0, 95.0], 4000);
        assert_eq!(claim_state(&store, "launch/a"), "released");
        let intent = store.shared_launch_intent("launch/a").unwrap().unwrap();
        assert_eq!(intent.outcome.as_deref(), Some("observed_after_settlement"));
        let next = AccountBookingRequest {
            id: "launch/next",
            request_hash: "launch/next",
            quota_event_seq: fresh,
            now_ms: 5000,
            draw: BookingDraw::Fixture(&[4_000, 4_000]),
            ..after
        };
        assert_eq!(
            store.book_shared_account(&next).unwrap(),
            BookingDecision::Booked
        );
    }

    #[test]
    fn binding_needs_the_effects_claim_and_the_booked_profile_and_workspace() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        identities(&store, &[("first", 'a'), ("other", 'b')]);
        let event = observed(&store, "first", [50.0, 50.0]);
        let a = account("launch/a", "first", event, &[1_000, 1_000]);
        store.book_shared_launch(&launch(&a, "/repo/a")).unwrap();
        queued_run(&store, "run-a", "first", "/repo/a");
        queued_run(&store, "run-elsewhere", "first", "/repo/elsewhere");
        queued_run(&store, "run-other", "other", "/repo/a2");
        assert!(
            bind(&store, "launch/a", "run-a").is_err(),
            "no binding before the effects claim"
        );
        assert!(store.claim_shared_launch_effects("launch/a").unwrap());
        assert!(bind(&store, "launch/a", "run-elsewhere").is_err());
        assert!(bind(&store, "launch/a", "run-other").is_err());
        assert!(
            bind_shared_launch_run_in_tx(&store.conn, "launch/a", "run-a", 1).is_err(),
            "binding must share the run row's transaction"
        );
        bind(&store, "launch/a", "run-a").unwrap();
        queued_run(&store, "run-second", "first", "/repo/a3");
        assert!(
            bind(&store, "launch/a", "run-second").is_err(),
            "one launch binds one run"
        );
        match store.book_shared_launch(&launch(&a, "/repo/a")).unwrap() {
            LaunchBookingDecision::Replayed(intent) => {
                assert_eq!(intent.run_id.as_deref(), Some("run-a"));
                assert!(!intent.slot_held || intent.settled_ms.is_none());
            }
            other => panic!("expected replay, got {other:?}"),
        }
        assert!(store.shared_launch_bound_unsettled("run-a").unwrap());
    }

    #[test]
    fn a_bound_run_that_never_got_a_supervisor_releases_its_account_commitment() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        identities(&store, &[("first", 'a')]);
        let event = observed(&store, "first", [50.0, 50.0]);
        let a = account("launch/a", "first", event, &[1_000, 1_000]);
        store.book_shared_launch(&launch(&a, "/repo/a")).unwrap();
        assert!(store.claim_shared_launch_effects("launch/a").unwrap());
        queued_run(&store, "run-a", "first", "/repo/a");
        bind(&store, "launch/a", "run-a").unwrap();
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        assert_eq!(
            settle_shared_launch_run_in_tx(&tx, "run-a", false, 3000).unwrap(),
            None,
            "an unconfirmed process keeps every hold"
        );
        tx.commit().unwrap();
        assert_eq!(
            settle(&store, "run-a", "failed", 3000),
            Some(LaunchSettlement::NotStarted)
        );
        assert_eq!(claim_state(&store, "launch/a"), "released");
        let intent = store.shared_launch_intent("launch/a").unwrap().unwrap();
        assert_eq!(
            (intent.phase.as_str(), intent.slot_held, intent.writer_held),
            ("released", false, false)
        );
        assert_eq!(
            settle(&store, "run-a", "failed", 3100),
            None,
            "settlement happens once"
        );

        // A later generation whose spawn was refused also has no run_dir,
        // but its first generation may have spent allowance.
        let b = account("launch/b", "first", event, &[1_000, 1_000]);
        store.book_shared_launch(&launch(&b, "/repo/b")).unwrap();
        assert!(store.claim_shared_launch_effects("launch/b").unwrap());
        queued_run(&store, "run-b", "first", "/repo/b");
        bind(&store, "launch/b", "run-b").unwrap();
        store
            .conn
            .execute("UPDATE runs SET process_generation=2 WHERE id='run-b'", [])
            .unwrap();
        assert_eq!(
            settle(&store, "run-b", "failed", 3200),
            Some(LaunchSettlement::Retained)
        );
        assert_eq!(claim_state(&store, "launch/b"), "uncertain");
    }

    #[test]
    fn startup_recovery_releases_unclaimed_keeps_uncertain_writers_and_settles_finished_runs() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("recovery.sqlite");
        {
            let store = Store::open(&db).unwrap();
            identities(
                &store,
                &[
                    ("p1", '1'),
                    ("p2", '2'),
                    ("p3", '3'),
                    ("p4", '4'),
                    ("p5", '5'),
                    ("p6", '6'),
                ],
            );
            agent_limit(&store, 4);
            for (id, profile, path, claim, run, running) in [
                ("unclaimed", "p1", "/repo/unclaimed", false, None, false),
                ("unbound", "p2", "/repo/unbound", true, None, false),
                (
                    "interrupted",
                    "p3",
                    "/repo/interrupted",
                    true,
                    Some("run-interrupted"),
                    true,
                ),
                (
                    "running",
                    "p4",
                    "/repo/running",
                    true,
                    Some("run-running"),
                    true,
                ),
            ] {
                let event = observed(&store, profile, [10.0, 10.0]);
                let request = account(id, profile, event, &[1_000, 1_000]);
                assert!(
                    matches!(
                        store.book_shared_launch(&launch(&request, path)).unwrap(),
                        LaunchBookingDecision::Booked(_)
                    ),
                    "{id}"
                );
                if claim {
                    assert!(store.claim_shared_launch_effects(id).unwrap());
                }
                if let Some(run) = run {
                    queued_run(&store, run, profile, path);
                    bind(&store, id, run).unwrap();
                    if running {
                        start(&store, run);
                    }
                }
            }
            // A daemon stop marks runs interrupted without the settle hook.
            store
                .conn
                .execute(
                    "UPDATE runs SET status='interrupted',ended_ms=3000 WHERE id='run-interrupted'",
                    [],
                )
                .unwrap();
        }
        let store = Store::open(&db).unwrap();
        agent_limit(&store, 3);
        let report = store.reconcile_shared_launches_on_start().unwrap();
        assert!(
            report
                .iter()
                .any(|entry| entry["work_unit_id"] == "unclaimed"
                    && entry["result"] == "released_unclaimed"),
            "{report:?}"
        );
        assert!(
            report.iter().any(|entry| entry["work_unit_id"] == "unbound"
                && entry["result"] == "effects_uncertain"),
            "{report:?}"
        );

        let unclaimed = store.shared_launch_intent("unclaimed").unwrap().unwrap();
        assert_eq!(
            (
                unclaimed.phase.as_str(),
                unclaimed.slot_held,
                unclaimed.writer_held
            ),
            ("released", false, false)
        );
        assert_eq!(claim_state(&store, "unclaimed"), "released");

        let unbound = store.shared_launch_intent("unbound").unwrap().unwrap();
        assert_eq!(
            (
                unbound.phase.as_str(),
                unbound.slot_held,
                unbound.writer_held
            ),
            ("uncertain", false, true),
            "its Git effect is unknown: the writer stays held"
        );
        assert_eq!(
            claim_state(&store, "unbound"),
            "released",
            "no bound run means no model process could have spent allowance"
        );
        assert_eq!(
            store
                .shared_writer_hold("/repo/unbound", None, None)
                .unwrap()
                .as_deref(),
            Some("unbound")
        );
        assert!(
            !store.claim_shared_launch_effects("unbound").unwrap(),
            "an uncertain launch is never attempted again"
        );
        let event = observed(&store, "p2", [10.0, 10.0]);
        let replay = account("unbound", "p2", event, &[1_000, 1_000]);
        assert!(
            store
                .book_shared_launch(&launch(&replay, "/repo/unbound"))
                .is_err(),
            "a replay citing another observation is a different request"
        );

        let interrupted = store.shared_launch_intent("interrupted").unwrap().unwrap();
        assert_eq!(interrupted.outcome.as_deref(), Some("settled"));
        assert!(!interrupted.slot_held && !interrupted.writer_held);
        assert_eq!(
            claim_state(&store, "interrupted"),
            "uncertain",
            "its process ran: the account draw stays committed"
        );

        let running = store.shared_launch_intent("running").unwrap().unwrap();
        assert_eq!(running.run_id.as_deref(), Some("run-running"));
        assert!(
            running.slot_held && running.writer_held && running.settled_ms.is_none(),
            "a run that may still own a process keeps its binding for reattachment"
        );
        assert_eq!(claim_state(&store, "running"), "uncertain");

        assert!(
            Store::open(&db)
                .unwrap()
                .reconcile_shared_launches_on_start()
                .unwrap()
                .is_empty(),
            "a second restart finds nothing more to reconcile"
        );

        // Only the running launch occupies a slot now: two more fit under three.
        for (id, profile, path) in [
            ("new-1", "p5", "/repo/new-1"),
            ("new-2", "p6", "/repo/new-2"),
        ] {
            let event = observed(&store, profile, [10.0, 10.0]);
            let request = account(id, profile, event, &[1_000, 1_000]);
            assert!(
                matches!(
                    store.book_shared_launch(&launch(&request, path)).unwrap(),
                    LaunchBookingDecision::Booked(_)
                ),
                "{id}"
            );
        }
        let event = observed(&store, "p1", [10.0, 10.0]);
        let over = account("over", "p1", event, &[1_000, 1_000]);
        assert_eq!(
            store
                .book_shared_launch(&launch(&over, "/repo/over"))
                .unwrap(),
            LaunchBookingDecision::Blocked("global_agent_limit")
        );
    }

    #[test]
    fn two_connections_claim_one_booked_launch_exactly_once() {
        use std::sync::{Arc, Barrier};
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("claims.sqlite");
        {
            let store = Store::open(&db).unwrap();
            identities(&store, &[("first", 'a')]);
            let event = observed(&store, "first", [10.0, 10.0]);
            let request = account("launch/raced", "first", event, &[1_000, 1_000]);
            store
                .book_shared_launch(&launch(&request, "/repo/raced"))
                .unwrap();
        }
        {
            let barrier = Arc::new(Barrier::new(2));
            let handles: Vec<_> = (0..2)
                .map(|_| {
                    let db = db.clone();
                    let barrier = barrier.clone();
                    std::thread::spawn(move || {
                        let store = Store::open(&db).unwrap();
                        barrier.wait();
                        store.claim_shared_launch_effects("launch/raced").unwrap()
                    })
                })
                .collect();
            let won = handles
                .into_iter()
                .map(|h| h.join().unwrap())
                .filter(|won| *won)
                .count();
            assert_eq!(
                won, 1,
                "exactly one of two racing workers may claim the launch"
            );
        }
        let store = Store::open(&db).unwrap();
        let intent = store.shared_launch_intent("launch/raced").unwrap().unwrap();
        assert_eq!(intent.phase, "uncertain");
        assert!(intent.effects_claimed_ms.is_some());
        let claimed_once: i64 = store
            .conn
            .query_row(
                "SELECT COUNT(*) FROM shared_booking_intents WHERE work_unit_id='launch/raced'
            AND effects_claimed_ms IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(claimed_once, 1);
    }

    fn swarm_run(store: &Store, id: &str, status: &str) {
        store.conn.execute(
            "INSERT INTO swarm_runs(id,category,category_key,objective,status,generation,revision,
            allowed_targets,policy,created_ms,updated_ms) VALUES(?1,?1,?1,'objective',?2,1,1,'[]','{}',0,0)",
            params![id, status]).unwrap();
        store.conn.execute(
            "INSERT INTO swarm_jobs(run_id,id,plan_revision,title,acceptance,deps,status,created_ms,updated_ms)
            VALUES(?1,'j',1,'job','evidence','[]','reserved',0,0)", [id]).unwrap();
    }

    fn swarm_attempt(store: &Store, run: &str, attempt: &str) {
        store.conn.execute(
            "INSERT INTO swarm_attempts(id,run_id,job_id,revision,token_sha256,status,executor,created_ms)
            VALUES(?1,?2,'j',1,'hash','registered','worker',0)", params![attempt, run]).unwrap();
    }

    /// Admission has a genuine registered Swarm attempt but no native run yet.
    /// The final IMMEDIATE effect claim must recheck the owner's current subset,
    /// rather than relying on the later run-binding check to stop Git/spawn.
    #[test]
    fn ac289_unbound_swarm_effect_claim_refuses_owner_exclusion_transactionally() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        store.conn.execute(
            "INSERT INTO profiles(id,name,harness,home,is_system,created_ms)
             VALUES('personal','Synthetic Personal','codex',NULL,0,0)", [],
        ).unwrap();
        identities(&store, &[("personal", 'a')]);
        let event = observed(&store, "personal", [10.0, 10.0]);
        agent_limit(&store, 4);
        swarm_run(&store, "selected-swarm", "running");
        store.conn.execute(
            "UPDATE swarm_runs SET allowed_targets='[\"personal\"]',created_ms=?1
             WHERE id='selected-swarm'", [crate::daemon::now()],
        ).unwrap();
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        crate::account_selection::freeze_swarm(
            &tx, "selected-swarm", &["personal".to_string()], None,
        ).unwrap();
        tx.commit().unwrap();
        crate::account_selection::require_swarm_profile(
            &store.conn, "selected-swarm", "personal",
        ).unwrap();
        swarm_attempt(&store, "selected-swarm", "prepared-worker");
        let booking_id = swarm_attempt_booking_id("prepared-worker");
        let request = AccountBookingRequest {
            caller: "swarm", route_id: "personal",
            ..account(&booking_id, "personal", event, &[1_000, 1_000])
        };
        // Actual admission uses the same request hash for its durable row and
        // shared booking; do not manufacture an unrelated admission identity.
        store.conn.execute(
            "INSERT INTO swarm_admissions(run_id,request_id,request_sha256,job_id,attempt_id,
             target_id,target_harness,target_profile_id,target_model,target_effort,created_ms)
             VALUES('selected-swarm','admission',?1,'j','prepared-worker',
             'personal','codex-app','personal','sol','medium',2000)", [request.request_hash],
        ).unwrap();
        let launch = LaunchBookingRequest {
            account: &request, workspace_path: None, consume_agent_slot: true,
            launch_hash: &booking_id,
        };
        assert!(matches!(store.book_shared_launch(&launch).unwrap(), LaunchBookingDecision::Booked(_)));
        // Admission records the worker's authority with its booking (swarm/admission.rs).
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        record_swarm_launch_authority_in_tx(&tx, &booking_id, &SwarmLaunchAuthority::Worker {
            run: "selected-swarm".to_string(), attempt: "prepared-worker".to_string(),
        }).unwrap();
        tx.commit().unwrap();
        let before = store.shared_launch_intent(&booking_id).unwrap().unwrap();
        assert_eq!(before.phase, "booked");
        assert!(before.run_id.is_none() && before.effects_claimed_ms.is_none());
        assert_eq!(claim_state(&store, &booking_id), "active");
        let slots_before = app_slots_in_use(&store.conn).unwrap();

        // This is the real owner mutation API, not a fabricated deleted token
        // or terminal run. Reservations legitimately survive target exclusion.
        let changed = crate::swarm::set_run_targets(&mut store, &serde_json::json!({
            "run_id":"selected-swarm", "request_id":"exclude-personal",
            "owner_confirmed":true, "expected_control_revision":0, "allowed_targets":[],
        })).unwrap();
        assert_eq!(changed["control_revision"], 1);
        assert!(crate::account_selection::require_swarm_profile(
            &store.conn, "selected-swarm", "personal",
        ).is_err());
        let claim = store.claim_shared_launch_effects(&booking_id);
        assert!(claim.is_err(), "an unbound excluded Swarm admission must refuse effects: {claim:?}");
        let refused = store.shared_launch_intent(&booking_id).unwrap().unwrap();
        assert_eq!(refused.phase, "booked");
        assert!(refused.run_id.is_none() && refused.effects_claimed_ms.is_none());
        assert_eq!(claim_state(&store, &booking_id), "active");
        assert_eq!(app_slots_in_use(&store.conn).unwrap(), slots_before);
        let (bookings, runs): (i64, i64) = store.conn.query_row(
            "SELECT (SELECT COUNT(*) FROM shared_booking_intents), (SELECT COUNT(*) FROM runs)",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!((bookings, runs), (1, 0));

        // Positive control: an explicit owner restoration inside the original
        // frozen pool permits that exact existing intent, once, without rebook.
        crate::swarm::set_run_targets(&mut store, &serde_json::json!({
            "run_id":"selected-swarm", "request_id":"restore-personal",
            "owner_confirmed":true, "expected_control_revision":1,
            "allowed_targets":["personal"],
        })).unwrap();
        assert!(store.claim_shared_launch_effects(&booking_id).unwrap());
        assert!(!store.claim_shared_launch_effects(&booking_id).unwrap());
        let permitted = store.shared_launch_intent(&booking_id).unwrap().unwrap();
        assert_eq!(permitted.phase, "uncertain");
        assert!(permitted.run_id.is_none() && permitted.effects_claimed_ms.is_some());
        assert_eq!(claim_state(&store, &booking_id), "uncertain");
    }

    /// A native director's legitimate owner reservation and category booking
    /// exist before the native run is bound. Exclusion must refuse the same
    /// final effect transaction as a worker, even though no task mapping exists.
    #[test]
    fn ac289_unbound_director_effect_claim_refuses_owner_exclusion_transactionally() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        store.conn.execute(
            "INSERT INTO profiles(id,name,harness,home,is_system,created_ms)
             VALUES('personal','Synthetic Personal','claude',NULL,0,0)", [],
        ).unwrap();
        identities(&store, &[("personal", 'a')]);
        let event = observed(&store, "personal", [10.0, 10.0]);
        swarm_run(&store, "selected-director", "planning");
        store.conn.execute(
            "UPDATE swarm_runs SET allowed_targets='[\"personal\"]',created_ms=?1
             WHERE id='selected-director'", [crate::daemon::now()],
        ).unwrap();
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        crate::account_selection::freeze_swarm(
            &tx, "selected-director", &["personal".to_string()], None,
        ).unwrap();
        tx.commit().unwrap();
        // Use the existing owner API, not a fabricated linked native run.
        crate::swarm::begin_director_owner(&mut store, &serde_json::json!({
            "run_id":"selected-director", "generation":1, "supervised_launch":true,
        })).unwrap();
        let owner: (i64, String, i64, String, Option<String>) = store.conn.query_row(
            "SELECT generation,status,supervised_launch,launch_phase,overseer_run_id
             FROM swarm_director_owners WHERE run_id='selected-director'", [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        ).unwrap();
        assert_eq!(owner, (1, "active".into(), 1, "reserved".into(), None));
        let booking_id = "swarm-director/selected-director/g1/synthetic-launch";
        let request = AccountBookingRequest {
            caller: "swarm_director", route_id: "claude/sonnet",
            ..account(booking_id, "personal", event, &[1_000, 1_000])
        };
        let decision = crate::swarm::book_director_launch(
            &store, "selected-director", &request, None, false, "synthetic-director-launch",
        ).unwrap();
        assert!(matches!(decision, LaunchBookingDecision::Booked(_)), "{decision:?}");
        let before = store.shared_launch_intent(booking_id).unwrap().unwrap();
        assert_eq!(before.phase, "booked");
        assert!(before.run_id.is_none() && before.effects_claimed_ms.is_none());
        assert_eq!(claim_state(&store, booking_id), "active");
        let slots_before = app_slots_in_use(&store.conn).unwrap();
        let changed = crate::swarm::set_run_targets(&mut store, &serde_json::json!({
            "run_id":"selected-director", "request_id":"exclude-director-account",
            "owner_confirmed":true, "expected_control_revision":0, "allowed_targets":[],
        })).unwrap();
        assert_eq!(changed["control_revision"], 1);
        assert!(crate::account_selection::require_swarm_profile(
            &store.conn, "selected-director", "personal",
        ).is_err());
        let claim = store.claim_shared_launch_effects(booking_id);
        assert!(claim.is_err(), "an unbound excluded director must refuse effects: {claim:?}");
        let refused = store.shared_launch_intent(booking_id).unwrap().unwrap();
        assert_eq!(refused.phase, "booked");
        assert!(refused.run_id.is_none() && refused.effects_claimed_ms.is_none());
        assert_eq!(claim_state(&store, booking_id), "active");
        assert_eq!(app_slots_in_use(&store.conn).unwrap(), slots_before);
        assert_eq!(store.conn.query_row("SELECT COUNT(*) FROM runs", [],
            |row| row.get::<_, i64>(0)).unwrap(), 0);
        assert!(store.conn.prepare("SELECT 1 FROM swarm_director_owners
            WHERE run_id='selected-director' AND generation=1 AND status='active'
            AND supervised_launch=1 AND launch_phase='reserved' AND overseer_run_id IS NULL")
            .unwrap().exists([]).unwrap());

        // Owner restoration of the original selected account permits exactly
        // this durable booking once, without starting or binding a native run.
        crate::swarm::set_run_targets(&mut store, &serde_json::json!({
            "run_id":"selected-director", "request_id":"restore-director-account",
            "owner_confirmed":true, "expected_control_revision":1,
            "allowed_targets":["personal"],
        })).unwrap();
        assert!(store.claim_shared_launch_effects(booking_id).unwrap());
        assert!(!store.claim_shared_launch_effects(booking_id).unwrap());
        let permitted = store.shared_launch_intent(booking_id).unwrap().unwrap();
        assert_eq!(permitted.phase, "uncertain");
        assert!(permitted.run_id.is_none() && permitted.effects_claimed_ms.is_some());
    }

    fn selected_swarm_scope(store: &Store, run: &str) -> i64 {
        store
            .conn
            .execute(
                "INSERT INTO profiles(id,name,harness,home,is_system,created_ms)
            VALUES('personal','Synthetic Personal','codex',NULL,0,0)",
                [],
            )
            .unwrap();
        identities(store, &[("personal", 'a')]);
        let event = observed(store, "personal", [10.0, 10.0]);
        agent_limit(store, 8);
        swarm_run(store, run, "running");
        store
            .conn
            .execute(
                "UPDATE swarm_runs SET allowed_targets='[\"personal\"]',created_ms=?2
            WHERE id=?1",
                params![run, crate::daemon::now()],
            )
            .unwrap();
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        crate::account_selection::freeze_swarm(&tx, run, &["personal".to_string()], None).unwrap();
        tx.commit().unwrap();
        event
    }

    fn prepared_swarm_worker(
        store: &Store,
        run: &str,
        attempt: &str,
        event: i64,
        attributed: bool,
    ) -> String {
        swarm_attempt(store, run, attempt);
        let id = swarm_attempt_booking_id(attempt);
        let request = AccountBookingRequest {
            caller: "swarm", route_id: "personal",
            ..account(&id, "personal", event, &[1_000, 1_000])
        };
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        assert!(matches!(
            book_shared_launch_in_tx(
                &tx,
                &LaunchBookingRequest {
                    account: &request,
                    workspace_path: None,
                    consume_agent_slot: true,
                    launch_hash: &id,
                }
            )
            .unwrap(),
            LaunchBookingDecision::Booked(_)
        ));
        tx.execute(
            "INSERT INTO swarm_admissions(run_id,request_id,request_sha256,job_id,attempt_id,
            target_id,target_harness,target_profile_id,target_model,target_effort,created_ms)
            VALUES(?1,?2,?3,'j',?2,'personal','codex-app','personal','sol','medium',2000)",
            params![run, attempt, request.request_hash],
        )
        .unwrap();
        if attributed {
            record_swarm_launch_authority_in_tx(
                &tx,
                &id,
                &SwarmLaunchAuthority::Worker {
                    run: run.to_string(),
                    attempt: attempt.to_string(),
                },
            )
            .unwrap();
        }
        tx.commit().unwrap();
        id
    }

    /// Query the exact production statement, not a parallel approximation.
    /// Reopening an existing table also exercises idempotent index migration.
    #[test]
    fn ac289_worker_authority_lookup_uses_indexed_candidate_without_history_scan() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("lookup.sqlite");
        let id;
        {
            let store = Store::open(&db).unwrap();
            let event = selected_swarm_scope(&store, "indexed");
            id = prepared_swarm_worker(&store, "indexed", "indexed-worker", event, true);
            store
                .conn
                .execute_batch("DROP INDEX IF EXISTS swarm_admissions_attempt;")
                .unwrap();
        }
        let store = Store::open(&db).unwrap();
        let mut query = store
            .conn
            .prepare(&format!("EXPLAIN QUERY PLAN {SWARM_WORKER_AUTHORITY_SQL}"))
            .unwrap();
        // The test-first statement has one input; the indexed statement adds
        // the stored attempt as a second candidate input. Both are real SQL.
        let candidates = [id.as_str(), "indexed-worker"];
        let count = query.parameter_count();
        assert!((1..=2).contains(&count));
        let plan = query
            .query_map(
                rusqlite::params_from_iter(candidates.into_iter().take(count)),
                |r| r.get::<_, String>(3),
            )
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert!(
            !plan
                .iter()
                .any(|line| line.contains("SCAN a") || line.contains("SCAN d")),
            "atomic worker claim must not scan historical attempts/admissions: {plan:?}"
        );
        assert!(
            plan.iter()
                .any(|line| line.contains("swarm_admissions_attempt")),
            "admission lookup must use the persistent attempt index: {plan:?}"
        );
        assert!(
            plan.iter()
                .any(|line| line.contains("SEARCH a") && line.contains("(id=?)")),
            "attempt candidate must use its primary key: {plan:?}"
        );
        assert!(store.claim_shared_launch_effects(&id).unwrap());
        assert!(!store.claim_shared_launch_effects(&id).unwrap());
    }

    #[test]
    fn ac289_director_replacement_preserves_registered_worker_not_old_director_claim() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let event = selected_swarm_scope(&store, "replacement");
        crate::swarm::begin_director_owner(
            &mut store,
            &serde_json::json!({
                "run_id":"replacement","generation":1,"supervised_launch":true,
            }),
        )
        .unwrap();
        let worker = prepared_swarm_worker(&store, "replacement", "preserved-worker", event, true);
        let director = "swarm-director/replacement/g1/prepared";
        let account = AccountBookingRequest {
            caller: "swarm_director",
            ..account(director, "personal", event, &[1_000, 1_000])
        };
        assert!(matches!(
            crate::swarm::book_director_launch(
                &store,
                "replacement",
                &account,
                None,
                false,
                "prepared-director"
            )
            .unwrap(),
            LaunchBookingDecision::Booked(_)
        ));
        let recovered = crate::swarm::recover(&mut store, &serde_json::json!({
            "run_id":"replacement","generation":1,"revision":1,"termination":"confirmed_no_spawn",
        })).unwrap();
        assert_eq!(recovered["workers_preserved"], 1);
        assert_eq!(recovered["generation"], 2);
        crate::swarm::begin_director_owner(
            &mut store,
            &serde_json::json!({
                "run_id":"replacement","generation":2,"supervised_launch":true,
            }),
        )
        .unwrap();
        assert!(store.claim_shared_launch_effects(director).is_err());
        assert!(store
            .shared_launch_intent(director)
            .unwrap()
            .unwrap()
            .effects_claimed_ms
            .is_none());
        assert!(
            store.claim_shared_launch_effects(&worker).unwrap(),
            "registered workers remain valid when the director is replaced"
        );
        assert!(!store.claim_shared_launch_effects(&worker).unwrap());
    }

    #[test]
    fn ac289_a_worker_booking_without_its_attempt_never_claims() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let event = selected_swarm_scope(&store, "unbound");
        let id = prepared_swarm_worker(&store, "unbound", "unbound-worker", event, false);
        assert!(store.claim_shared_launch_effects(&id).is_err());
        assert!(store.swarm_launch_input(&id).is_err());
        let intent = store.shared_launch_intent(&id).unwrap().unwrap();
        assert_eq!(intent.phase, "booked");
        assert!(intent.effects_claimed_ms.is_none() && intent.run_id.is_none());
        assert_eq!(claim_state(&store, &id), "active");
    }

    #[test]
    fn ac289_legacy_director_absence_refuses_and_startup_releases_without_revival() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let event = selected_swarm_scope(&store, "legacy-director");
        crate::swarm::begin_director_owner(
            &mut store,
            &serde_json::json!({
                "run_id":"legacy-director","generation":1,"supervised_launch":true,
            }),
        )
        .unwrap();
        let id = "swarm-director/legacy-director/g1/prepared";
        let request = AccountBookingRequest {
            caller: "swarm_director",
            ..account(id, "personal", event, &[1_000, 1_000])
        };
        crate::swarm::book_director_launch(
            &store,
            "legacy-director",
            &request,
            None,
            false,
            "prepared-director",
        )
        .unwrap();
        store
            .conn
            .execute(
                "UPDATE shared_booking_intents SET swarm_run_id=NULL,
            swarm_owner_generation=NULL WHERE work_unit_id=?1",
                [id],
            )
            .unwrap();
        assert!(store.claim_shared_launch_effects(id).is_err());
        store.reconcile_shared_launches_on_start().unwrap();
        let intent = store.shared_launch_intent(id).unwrap().unwrap();
        assert_eq!(intent.phase, "released");
        assert!(intent.effects_claimed_ms.is_none());
        assert!(!store.claim_shared_launch_effects(id).unwrap());
        assert_eq!(claim_state(&store, id), "released");
    }

    #[test]
    fn one_count_takes_each_occupant_once_and_a_director_booking_takes_no_second_slot() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        identities(&store, &[("first", 'a'), ("second", 'b')]);
        let first = observed(&store, "first", [10.0, 10.0]);
        let second = observed(&store, "second", [10.0, 10.0]);
        let count = || app_slots_in_use(&store.conn).unwrap();
        assert_eq!(count(), 0);

        // An ordinary start's durable hold, before its run row exists.
        let hold = store.hold_app_slot("start").unwrap().unwrap();
        assert_eq!(count(), 1);
        // A booked start, not yet bound.
        let booked = account("launch/ordinary", "first", first, &[1_000, 1_000]);
        assert!(matches!(store.book_shared_launch(&launch(&booked, "/repo/ordinary")).unwrap(),
            LaunchBookingDecision::Booked(_)));
        assert_eq!(count(), 2);
        // Overseer's own coordinating run holds no slot (Swarm/Auto contract).
        queued_run(&store, "r-overseer", "overseer-profile", "/repo/overseer");
        store.conn.execute("INSERT INTO run_roles(run_id,role) VALUES('r-overseer','overseer')", []).unwrap();
        assert_eq!(count(), 2);
        // An active category: its director slot, and an unbooked (fixture) worker attempt.
        swarm_run(&store, "s-active", "running");
        swarm_attempt(&store, "s-active", "att-fixture");
        assert_eq!(count(), 4);
        // A booked Swarm worker attempt is counted through its booking only.
        swarm_attempt(&store, "s-active", "att-booked");
        let worker_id = swarm_attempt_booking_id("att-booked");
        let worker = AccountBookingRequest { caller: "swarm", ..account(&worker_id, "first", first, &[1_000, 1_000]) };
        let worker_launch = LaunchBookingRequest { account: &worker, workspace_path: None,
            consume_agent_slot: true, launch_hash: &worker_id };
        assert!(matches!(store.book_shared_launch(&worker_launch).unwrap(), LaunchBookingDecision::Booked(_)));
        assert_eq!(count(), 5, "a booked worker attempt is one slot, not two");

        // A director in a planning category, bound to a booking that took no
        // slot: its run is the one occupant while planning, and the category's
        // director slot is the one occupant once the category runs.
        swarm_run(&store, "s-plan", "planning");
        // Binding a real Swarm director also requires its reviewed selection;
        // counting slots does not exempt this fixture from that authority.
        store.conn.execute("INSERT INTO profiles(id,name,harness,home,is_system,created_ms)
            VALUES('second','Synthetic second','codex',NULL,0,0)", []).unwrap();
        store.conn.execute("UPDATE swarm_runs SET allowed_targets='[\"second\"]',created_ms=?1
            WHERE id='s-plan'", [crate::daemon::now()]).unwrap();
        let selection = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        crate::account_selection::freeze_swarm(&selection, "s-plan", &["second".to_string()], None).unwrap();
        selection.commit().unwrap();
        crate::account_selection::require_swarm_profile(&store.conn, "s-plan", "second").unwrap();
        let director = account("director/s-plan", "second", second, &[1_000, 1_000]);
        let director_launch = LaunchBookingRequest { account: &director, workspace_path: None,
            consume_agent_slot: false, launch_hash: "director/s-plan" };
        match store.book_shared_launch(&director_launch).unwrap() {
            LaunchBookingDecision::Booked(intent) => assert!(!intent.slot_held),
            other => panic!("{other:?}"),
        }
        assert_eq!(count(), 5, "a booking without a slot takes none");
        queued_run(&store, "r-director", "second", "/repo/director");
        // Match the actual run insertion's private task and workspace links,
        // not only the owner row (which alone is intentionally legacy/refused).
        let linked = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        linked.execute("INSERT INTO swarm_account_tasks(task_id,swarm_run_id)
            VALUES('t-r-director','s-plan')", []).unwrap();
        linked.execute(
            "INSERT INTO swarm_director_owners(run_id,generation,token_sha256,status,created_ms,renewed_ms,
            lease_expires_ms,overseer_run_id,supervised_launch,launch_phase)
            VALUES('s-plan',1,'hash','active',0,0,999999999999,'r-director',1,'linked')", []).unwrap();
        linked.execute("UPDATE workspaces SET owner_run_id='r-director' WHERE id='w-r-director'", []).unwrap();
        crate::account_selection::require_profile(&linked, "t-r-director", Some("second")).unwrap();
        linked.commit().unwrap();
        assert!(store.claim_shared_launch_effects("director/s-plan").unwrap());
        bind(&store, "director/s-plan", "r-director").unwrap();
        assert_eq!(count(), 6, "the planning director's run is counted once");
        store.conn.execute("UPDATE swarm_runs SET status='running' WHERE id='s-plan'", []).unwrap();
        assert_eq!(count(), 6, "a running category's director slot replaces its run, not adds to it");

        // Releasing the ordinary hold gives back exactly one slot.
        store.release_app_slot_hold(&hold).unwrap();
        assert_eq!(count(), 5);
        // A cancelled attempt's unlaunched booking is released with it.
        store.conn.execute("UPDATE swarm_attempts SET status='cancelled' WHERE id='att-booked'", []).unwrap();
        assert_eq!(count(), 5, "the booking still holds until reconciled");
        let tx = Transaction::new_unchecked(&store.conn, TransactionBehavior::Immediate).unwrap();
        assert_eq!(release_orphaned_swarm_bookings_in_tx(&tx, 3_000).unwrap(), 1);
        tx.commit().unwrap();
        assert_eq!(count(), 4);
        assert_eq!(claim_state(&store, &worker_id), "released");
    }

    #[test]
    fn four_admission_paths_race_for_the_last_slot_and_exactly_one_wins() {
        use std::sync::{Arc, Barrier};
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("slots.sqlite");
        {
            let store = Store::open(&db).unwrap();
            identities(&store, &[("first", 'a'), ("second", 'b')]);
            observed(&store, "first", [10.0, 10.0]);
            store.set_auto_mode_enabled(true).unwrap();
            // Two slots: an active category holds one; one is left.
            agent_limit(&store, 2);
            swarm_run(&store, "s-active", "running");
            store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms)
                VALUES('w-parent','/repo/parent','/repo','/repo','current','{}',0);
                INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms)
                VALUES('t-parent','parent','prompt','/repo','w-parent',0);
                INSERT INTO runs(id,task_id,harness,workspace_id,status,created_ms,title,capabilities)
                VALUES('parent','t-parent','codex-app','w-parent','completed',0,'parent','{}');").unwrap();
            crate::account_selection::seed_test_scope(&store,"t-parent","parent",&["route","second"]);
            assert_eq!(app_slots_in_use(&store.conn).unwrap(), 1);
        }
        let event: i64 = Store::open(&db).unwrap().conn.query_row(
            "SELECT MAX(event_seq) FROM auto_quota_observations WHERE pool_id='first'", [], |r| r.get(0)).unwrap();
        let barrier = Arc::new(Barrier::new(4));
        let handles: Vec<_> = (0..4).map(|path| {
            let db = db.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || -> (&'static str, bool, String) {
                let store = Store::open(&db).unwrap();
                barrier.wait();
                match path {
                    0 => match store.hold_app_slot("start").unwrap() {
                        Ok(_) => ("ordinary", true, String::new()),
                        Err((active, limit)) => ("ordinary", false, format!("limit {active}/{limit}")),
                    },
                    1 => {
                        let request = account("launch/booked", "first", event, &[1_000, 1_000]);
                        match store.book_shared_launch(&launch(&request, "/repo/booked")).unwrap() {
                            LaunchBookingDecision::Booked(_) => ("booked", true, String::new()),
                            other => ("booked", false, format!("{other:?}")),
                        }
                    }
                    2 => {
                        let parent = store.run("parent").unwrap().unwrap();
                        match store.insert_auto_selected_decision("child-1", &parent, "hash", "route",
                            "account/other-child", None, 300_000, &serde_json::json!({
                                "selection_input":{"work":{"allowed_profiles":["route"]}}})) {
                            Ok(Some(_)) => ("auto_child", true, String::new()),
                            Ok(None) => ("auto_child", false, "pool".into()),
                            Err(error) => ("auto_child", false, error.to_string()),
                        }
                    }
                    _ => {
                        let (ws, task, run) = auto_root_rows();
                        match store.insert_auto_root_selected("root-1", &"h".repeat(64), "route",
                            "account/other-root", None, &ws, &task, &run, &serde_json::json!({}),
                            &serde_json::json!({"selection_input":{"work":{"allowed_profiles":["second"]}},
                                "evidence":[{"profile_id":"second","account_generation":1}]})) {
                            Ok(Some(_)) => ("auto_root", true, String::new()),
                            Ok(None) => ("auto_root", false, "pool".into()),
                            Err(error) => ("auto_root", false, error.to_string()),
                        }
                    }
                }
            })
        }).collect();
        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        let winners: Vec<_> = results.iter().filter(|(_, won, _)| *won).collect();
        assert_eq!(winners.len(), 1, "exactly one path takes the last slot: {results:?}");
        for (path, won, why) in &results {
            if !won {
                assert!(why.contains("limit") || why.contains("global_agent_limit"),
                    "{path} was refused for the agent limit, not something else: {why}");
            }
        }
        // The winner's slot is durable: a fresh connection sees the limit
        // reached, and a late ordinary start and booked start are refused.
        let store = Store::open(&db).unwrap();
        assert_eq!(app_slots_in_use(&store.conn).unwrap(), 2, "{results:?}");
        assert!(store.hold_app_slot("start").unwrap().is_err());
        let late = account("launch/late", "first", event, &[1_000, 1_000]);
        assert_eq!(store.book_shared_launch(&launch(&late, "/repo/late")).unwrap(),
            LaunchBookingDecision::Blocked("global_agent_limit"));
    }

    fn auto_root_rows() -> (crate::store::Workspace, crate::store::Task, crate::store::Run) {
        let ws = crate::store::Workspace { id: "w-root".into(), path: "/repo/root".into(),
            repo_root: "/repo".into(), common_dir: "/repo/.git".into(), kind: "worktree".into(),
            branch: Some("root".into()), owner_run_id: None, initial_dirty: serde_json::json!({}),
            created_ms: 0, removed_ms: None };
        let task = crate::store::Task { id: "t-root".into(), title: "root".into(), prompt: "prompt".into(),
            repo_root: "/repo".into(), target_ref: None, workspace_id: "w-root".into(), start_snapshot: None,
            fork_commit: None, fork_provenance: None, created_ms: 0, archived_ms: None };
        let run = crate::store::Run { id: "r-root".into(), task_id: "t-root".into(), parent_run_id: None,
            harness: "codex-app".into(), harness_version: None, profile_id: Some("second".into()),
            model: Some("model".into()), effort: None, workspace_id: "w-root".into(), native_id: None,
            status: "queued".into(), exit_reason: None, created_ms: 0, ended_ms: None, title: "root".into(),
            relation_source: None, relation_confidence: None, capabilities: serde_json::json!({}),
            process_generation: 0, attention: None };
        (ws, task, run)
    }
    #[test]
    fn ac289_unknown_successor_snapshot_replay_keeps_one_canonical_claim_and_generation_fence() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        identities(&store,&[("personal",'a')]);
        queued_run(&store,"predecessor","personal","/repo/source");
        store.conn.execute("UPDATE runs SET status='completed' WHERE id='predecessor'",[]).unwrap();
        crate::account_selection::seed_test_scope(&store,"t-predecessor","predecessor", &["personal"]);
        let bucket=crate::upper_draw::DrawBucket::agent("codex-app",Some("sol"),Some("medium"));
        let req=AccountBookingRequest{caller:"successor",quota_event_seq:0,draw:BookingDraw::Qualified(&bucket),
            ..account("opaque-successor","personal",0,&[])};
        let launch=launch(&req,"/repo/source");
        let tx=store.conn.unchecked_transaction().unwrap();
        assert!(matches!(book_successor_launch_in_tx(&tx,&launch,"predecessor","t-predecessor",None).unwrap(),LaunchBookingDecision::Booked(_)));
        tx.commit().unwrap();
        let tx=store.conn.unchecked_transaction().unwrap();
        assert!(matches!(book_successor_launch_in_tx(&tx,&launch,"predecessor","t-predecessor",None).unwrap(),LaunchBookingDecision::Replayed(_)));
        tx.commit().unwrap();
        assert_eq!(store.conn.query_row("SELECT COUNT(*) FROM auto_pool_claims",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        store.conn.execute("UPDATE auto_account_identity SET generation=2 WHERE profile_id='personal'",[]).unwrap();
        assert!(store.claim_shared_launch_effects(req.id).is_err());
        assert_eq!(store.shared_launch_intent(req.id).unwrap().unwrap().phase,"booked");
        assert_eq!(claim_state(&store,req.id),"active");
    }

    #[test]
    fn ac289_unknown_successor_draw_preserves_known_window_refusals() {
        for (case, reason) in [
            ("exhausted", Some("shared_pool_headroom")),
            ("rounding_reserve", Some("shared_pool_headroom")),
            ("negative", Some("upper_draw_unknown")),
            ("over_hundred", Some("upper_draw_unknown")),
            ("duplicate", Some("duplicate_window")),
            ("too_many", Some("upper_draw_unknown")),
            ("unknown_allowance_exhausted", Some("shared_pool_headroom")),
            ("ordinary_denied", Some("account_exhausted")),
            ("unknown_allowance_valid_windows", None),
            ("unmeasured_windows", None),
            ("sibling_family_exhausted", None),
        ] {
            let store=Store::open(Path::new(":memory:")).unwrap();
            identities(&store,&[("personal",'a')]);
            queued_run(&store,"predecessor","personal","/repo/source");
            store.conn.execute("UPDATE runs SET status='completed' WHERE id='predecessor'",[]).unwrap();
            crate::account_selection::seed_test_scope(&store,"t-predecessor","predecessor", &["personal"]);
            let event=observed(&store,"personal",[10.0,10.0]);
            let encoded: String=store.conn.query_row("SELECT snapshot FROM auto_quota_observations WHERE event_seq=?1",
                [event],|r|r.get(0)).unwrap();
            let mut quota: QuotaSnapshot=serde_json::from_str(&encoded).unwrap();
            match case {
                "exhausted" => quota.windows[1].used_percent=100.0,
                "rounding_reserve" => quota.windows[1].used_percent=99.0,
                "negative" => quota.windows[1].used_percent=-1.0,
                "over_hundred" => quota.windows[1].used_percent=101.0,
                "duplicate" => quota.windows[1]=quota.windows[0].clone(),
                "too_many" => {
                    let base=quota.windows[0].clone();
                    quota.windows=(0..33).map(|n|crate::auto_quota::QuotaWindow{
                        bucket_id:format!("window-{n}"),..base.clone()}).collect();
                }
                "unknown_allowance_exhausted" => {
                    quota.ordinary_usage_allowed=None;
                    quota.windows[1].used_percent=100.0;
                }
                "ordinary_denied" => quota.ordinary_usage_allowed=Some(false),
                "unknown_allowance_valid_windows" => quota.ordinary_usage_allowed=None,
                "unmeasured_windows" => quota.windows.clear(),
                "sibling_family_exhausted" => {
                    quota.windows[1].model_family=Some("opus".into());
                    quota.windows[1].used_percent=100.0;
                }
                _ => unreachable!(),
            }
            store.conn.execute("UPDATE auto_quota_observations SET snapshot=?2 WHERE event_seq=?1",
                params![event,serde_json::to_string(&quota).unwrap()]).unwrap();
            let bucket=crate::upper_draw::DrawBucket::agent("codex-app",Some("sol"),Some("medium"));
            assert!(matches!(crate::upper_draw::qualified_upper_draw_in_tx(&store.conn,"personal",event,&bucket,2000).unwrap(),
                crate::upper_draw::UpperDraw::Unknown { .. }),"{case}: exercise actual unknown-draw fallback");
            let req=AccountBookingRequest{caller:"successor",draw:BookingDraw::Qualified(&bucket),
                ..account("refused-successor","personal",event,&[])};
            let tx=store.conn.unchecked_transaction().unwrap();
            let decision=book_successor_launch_in_tx(&tx,&launch(&req,"/repo/next"),
                "predecessor","t-predecessor",Some(event)).unwrap();
            if let Some(reason)=reason {
                assert_eq!(decision,LaunchBookingDecision::Blocked(reason),"{case}");
            } else {
                assert!(matches!(decision,LaunchBookingDecision::Booked(_)),"{case}: {decision:?}");
            }
            tx.commit().unwrap();
            for table in ["shared_booking_intents","auto_pool_claims","shared_booking_windows"] {
                let expected=if reason.is_some() || table=="shared_booking_windows" {0} else {1};
                assert_eq!(store.conn.query_row(&format!("SELECT COUNT(*) FROM {table}"),[],|r|r.get::<_,i64>(0)).unwrap(),expected,
                    "{case}: only accepted unknown capacity gets one whole-account claim");
            }
            assert_eq!(store.conn.query_row("SELECT COUNT(*) FROM runs",[],|r|r.get::<_,i64>(0)).unwrap(),1,"{case}");
        }
    }

    #[test]
    fn ac289_unmeasured_successor_reading_uses_indexed_settlement_range_after_restart() {
        let dir=tempfile::tempdir().unwrap();
        let db=dir.path().join("lookup.sqlite");
        {
            let store=Store::open(&db).unwrap();
            store.conn.execute_batch("DROP INDEX shared_booking_unmeasured_since").unwrap();
        }
        let store=Store::open(&db).unwrap();
        let mut stmt=store.conn.prepare(&format!("EXPLAIN QUERY PLAN {UNMEASURED_SINCE_READING_SQL}")).unwrap();
        let plan=stmt.query_map(params!["account/synthetic",2000],|r|r.get::<_,String>(3)).unwrap()
            .collect::<rusqlite::Result<Vec<_>>>().unwrap();
        assert!(plan.iter().any(|line|line.contains("SEARCH b USING INDEX shared_booking_unmeasured_since")
            && line.contains("settled_ms>")),"settlements must use the reading's time range: {plan:?}");
        assert!(plan.iter().any(|line|line.contains("SEARCH c") && line.contains("work_unit_id=?")),
            "each candidate must join only its claim primary key: {plan:?}");
        assert!(!plan.iter().any(|line|line.contains("SCAN b")||line.contains("SCAN c")),"no historic booking scan: {plan:?}");
    }

    #[test]
    fn ac289_whole_account_successor_releases_occupancy_without_reusing_old_allowance() {
        let store=Store::open(Path::new(":memory:")).unwrap();
        identities(&store,&[("personal",'a')]);
        queued_run(&store,"predecessor","personal","/repo/source");
        store.conn.execute("UPDATE runs SET status='completed' WHERE id='predecessor'",[]).unwrap();
        crate::account_selection::seed_test_scope(&store,"t-predecessor","predecessor", &["personal"]);
        let event=observed(&store,"personal",[10.0,10.0]);
        let bucket=crate::upper_draw::DrawBucket::agent("codex-app",Some("sol"),Some("medium"));
        let req=AccountBookingRequest{caller:"successor",draw:BookingDraw::Qualified(&bucket),
            ..account("unknown-draw","personal",event,&[])};
        let tx=store.conn.unchecked_transaction().unwrap();
        assert!(matches!(book_successor_launch_in_tx(&tx,&launch(&req,"/repo/next"),"predecessor","t-predecessor",Some(event)).unwrap(),LaunchBookingDecision::Booked(_)));
        tx.commit().unwrap();
        assert!(store.claim_shared_launch_effects(req.id).unwrap());
        queued_run(&store,"successor","personal","/repo/next");
        store.conn.execute("UPDATE runs SET task_id='t-predecessor' WHERE id='successor'",[]).unwrap();
        bind(&store,req.id,"successor").unwrap();
        start(&store,"successor");
        assert_eq!(settle(&store,"successor","completed",3000),Some(LaunchSettlement::OccupancyReleased));
        assert_eq!(claim_state(&store,req.id),"released");
        assert_eq!(store.book_shared_account(&account("old-allowance","personal",event,&[1000,1000])).unwrap(),
            BookingDecision::Blocked("unmeasured_work_since_reading"));
        let later=observed_at(&store,"personal",[15.0,15.0],4000);
        let next=AccountBookingRequest{now_ms:5000,..account("fresh-allowance","personal",later,&[1000,1000])};
        assert_eq!(store.book_shared_account(&next).unwrap(),BookingDecision::Booked);
    }

}
