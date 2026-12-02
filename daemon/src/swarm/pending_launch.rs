//! Cancel a source-bound admission that provably never began a launch.
use anyhow::{bail, Result};
use rusqlite::{params, Connection};

/// The caller's control transaction prevents a launch from binding between
/// the proof and retirement. Keep the intent and its source receipt for replay.
pub(super) fn retire_in_tx(conn: &Connection, run: Option<&str>, now: i64) -> Result<usize> {
    if conn.is_autocommit() {
        bail!("pending launch retirement requires a transaction");
    }
    let mut stmt = conn.prepare(
        "SELECT a.id,a.run_id,a.job_id,j.status,j.stop_reason,j.plan_revision,a.revision,
                j.attempt_count,j.deadline_at_ms,r.status
         FROM swarm_attempts a
         JOIN swarm_admissions s ON s.attempt_id=a.id AND s.run_id=a.run_id AND s.job_id=a.job_id
         JOIN swarm_worker_launches l ON l.attempt_id=a.id AND l.run_id=a.run_id AND l.job_id=a.job_id
         JOIN swarm_jobs j ON j.run_id=a.run_id AND j.id=a.job_id
         JOIN swarm_runs r ON r.id=a.run_id
         LEFT JOIN shared_booking_intents b ON b.work_unit_id='swarm/'||a.id
         WHERE (?1 IS NULL OR a.run_id=?1) AND a.status='registered' AND a.executor='worker'
           AND l.overseer_run_id IS NULL AND l.launch_phase='reserved' AND l.source_binding IS NOT NULL
           AND ((b.work_unit_id IS NULL AND s.target_harness='generic')
                OR (b.caller='swarm' AND b.phase='booked' AND b.effects_claimed_ms IS NULL
                    AND b.run_id IS NULL AND b.launch_hash IS NOT NULL))
           AND NOT EXISTS (SELECT 1 FROM swarm_effects e WHERE e.run_id=a.run_id AND e.job_id=a.job_id
                           AND e.outcome IN ('unknown','applied'))
           AND (a.revision<>j.plan_revision
                OR j.status IN ('cancel_requested','blocked','cancelled','superseded','failed')
                OR r.status IN ('stopping','stopped','invalidated'))
         ORDER BY a.created_ms,a.id LIMIT 100")?;
    let rows = stmt.query_map([run], |r| Ok((
        r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,
        r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,i64>(5)?,
        r.get::<_,i64>(6)?,r.get::<_,i64>(7)?,r.get::<_,Option<i64>>(8)?,r.get::<_,String>(9)?
    )))?.collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    for (attempt,run,job,status,reason,revision,attempt_revision,count,deadline,run_status) in &rows {
        conn.execute("UPDATE swarm_attempts SET status='finished' WHERE id=?1 AND status='registered'", [attempt])?;
        // No process or external effect began, so these allocations have a
        // known zero draw; unlike exited workers they are not uncertain usage.
        conn.execute("UPDATE swarm_reservations SET status='reconciled'
            WHERE attempt_id=?1 AND status='active'", [attempt])?;
        conn.execute("UPDATE swarm_claims SET status='released',updated_ms=?3
            WHERE run_id=?1 AND job_id=?2 AND status='active'
              AND NOT EXISTS (SELECT 1 FROM swarm_attempts a
                  WHERE a.run_id=?1 AND a.job_id=?2 AND a.status='registered')", params![run,job,now])?;
        // Retirement settles cancellation, not unrelated worker instructions.
        conn.execute("UPDATE swarm_messages SET phase='applied',updated_ms=?2
            WHERE run_id=?3 AND attempt_id=?1 AND recipient=?1 AND sender IN ('director','control')
              AND (kind='stop' OR (kind='redirect' AND json_extract(payload,'$.action')='checkpoint-and-stop'))
              AND phase!='applied'", params![attempt,now,run])?;
        let next = if matches!(run_status.as_str(), "stopping" | "stopped" | "invalidated") {
            "cancelled"
        } else if reason.as_deref() == Some("scope_narrowed") {
            "superseded"
        } else if matches!(status.as_str(), "cancelled" | "superseded" | "failed") {
            status.as_str()
        } else if status == "blocked" {
            "blocked"
        } else if reason.as_deref() == Some("job_deadline") || deadline.is_some_and(|at| at <= now) {
            "failed"
        } else if revision != attempt_revision {
            if *count >= 2 { "failed" } else { "planned" }
        } else {
            // Preserve other control outcomes rather than inventing permission
            // to retry a revoked or disputed assignment.
            "blocked"
        };
        conn.execute("UPDATE swarm_jobs SET status=?3,updated_ms=?4
            WHERE run_id=?1 AND id=?2 AND NOT EXISTS (SELECT 1 FROM swarm_attempts a
                WHERE a.run_id=?1 AND a.job_id=?2 AND a.status='registered')",
            params![run,job,next,now])?;
    }
    if !rows.is_empty() {
        crate::account_booking::release_orphaned_swarm_bookings_in_tx(conn, now)?;
        let runs = rows.iter().map(|row| row.1.as_str()).collect::<std::collections::BTreeSet<_>>();
        for run in runs {
            super::materialize_ready(conn, run, now)?;
        }
    }
    Ok(rows.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use std::path::Path;

    fn fixture() -> Store {
        let store = Store::open(Path::new(":memory:")).unwrap();
        store.conn.execute_batch(
            "INSERT INTO swarm_runs(id,category,category_key,objective,status,generation,revision,
                allowed_targets,policy,created_ms,updated_ms)
             VALUES('run','Pending','pending','Check source','running',1,2,'[\"target\"]','{}',1,1);
             INSERT INTO swarm_jobs(run_id,id,plan_revision,title,acceptance,deps,status,
                attempt_count,created_ms,updated_ms)
             VALUES('run','job',2,'Check','Checked','[]','cancel_requested',1,1,1);
             INSERT INTO swarm_attempts(id,run_id,job_id,revision,token_sha256,status,created_ms)
             VALUES('attempt','run','job',1,'hash','registered',1);
             INSERT INTO swarm_admissions(run_id,request_id,request_sha256,job_id,attempt_id,
                target_id,target_harness,target_profile_id,created_ms)
             VALUES('run','request','hash','job','attempt','target','claude','target',1);
             INSERT INTO swarm_worker_launches(attempt_id,run_id,job_id,request_sha256,created_ms,
                launch_phase,source_binding)
             VALUES('attempt','run','job','hash',1,'reserved','{\"commit\":\"pinned\"}');
             INSERT INTO swarm_claims(resource,run_id,job_id,mode,status,revision,created_ms,updated_ms)
             VALUES('file','run','job','write','active',1,1,1);
             INSERT INTO swarm_reservations(attempt_id,run_id,pool_id,window_id,unit,amount_milli,status,created_ms)
             VALUES('attempt','run','pool','window','percent_milli',10,'active',1);
             INSERT INTO shared_booking_intents(work_unit_id,request_hash,caller,route_id,profile_id,
                quota_profile_id,account_generation,quota_event_seq,phase,created_ms,updated_ms,
                launch_hash,slot_held,writer_held,swarm_run_id,swarm_attempt_id)
             VALUES('swarm/attempt','hash','swarm','route','target','target',1,1,'booked',1,1,
                'launch',1,1,'run','attempt');
             INSERT INTO auto_pool_claims(work_unit_id,pool_id,state,created_ms)
             VALUES('swarm/attempt','pool','active',1);
             INSERT INTO swarm_messages(run_id,message_id,job_id,attempt_id,sender,recipient,kind,
                revision,payload,phase,created_ms,updated_ms)
             VALUES('run','stop','job','attempt','control','attempt','stop',1,'{}','queued',1,1),
                   ('run','redirect','job','attempt','director','attempt','redirect',2,
                    '{\"action\":\"checkpoint-and-stop\"}','queued',1,1),
                   ('run','advisory','job','attempt','director','attempt','advisory',1,'{}','queued',1,1),
                   ('run','checkpoint','job','attempt','control','attempt','checkpoint',1,'{}','queued',1,1);").unwrap();
        store
    }

    #[test]
    fn retirement_preserves_receipt_and_releases_only_proven_unused_capacity_once() {
        let store = fixture();
        let tx = store.conn.unchecked_transaction().unwrap();
        assert_eq!(retire_in_tx(&tx, Some("run"), 5).unwrap(), 1);
        assert_eq!(retire_in_tx(&tx, Some("run"), 6).unwrap(), 0);
        let state: (String,String,String,String,String,i64,i64,String) = tx.query_row(
            "SELECT a.status,j.status,c.status,v.status,b.phase,b.slot_held,b.writer_held,l.source_binding
             FROM swarm_attempts a JOIN swarm_jobs j ON j.run_id=a.run_id AND j.id=a.job_id
             JOIN swarm_claims c ON c.run_id=a.run_id AND c.job_id=a.job_id
             JOIN swarm_reservations v ON v.attempt_id=a.id
             JOIN shared_booking_intents b ON b.work_unit_id='swarm/'||a.id
             JOIN swarm_worker_launches l ON l.attempt_id=a.id",
            [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?))).unwrap();
        assert_eq!(state, ("finished".to_string(),"ready".to_string(),"released".to_string(),
            "reconciled".to_string(),"released".to_string(),0,0,"{\"commit\":\"pinned\"}".to_string()));
        let released: String = tx.query_row("SELECT state FROM auto_pool_claims", [], |r| r.get(0)).unwrap();
        assert_eq!(released, "released");
        for (kind, expected) in [("stop","applied"),("redirect","applied"),("advisory","queued"),("checkpoint","queued")] {
            let phase: String = tx.query_row("SELECT phase FROM swarm_messages WHERE kind=?1",
                [kind], |r| r.get(0)).unwrap();
            assert_eq!(phase, expected, "{kind}");
        }
        tx.commit().unwrap();
    }

    #[test]
    fn retirement_does_not_assume_linked_or_uncertain_launches_never_started() {
        for change in [
            "UPDATE swarm_worker_launches SET launch_phase='linked'",
            "UPDATE swarm_worker_launches SET launch_phase='spawn_requested'",
            "UPDATE swarm_worker_launches SET launch_phase=NULL",
            "UPDATE swarm_worker_launches SET source_binding=NULL",
            "UPDATE shared_booking_intents SET phase='uncertain',effects_claimed_ms=2",
            "UPDATE shared_booking_intents SET run_id='bound-run'",
            "UPDATE shared_booking_intents SET launch_hash=NULL",
            "DELETE FROM shared_booking_intents",
            "UPDATE swarm_attempts SET executor='director'",
            "UPDATE swarm_jobs SET plan_revision=1,status='reserved'",
        ] {
            let store = fixture();
            let tx = store.conn.unchecked_transaction().unwrap();
            tx.execute_batch(change).unwrap();
            assert_eq!(retire_in_tx(&tx, Some("run"), 5).unwrap(), 0, "{change}");
            let state: String = tx.query_row("SELECT status FROM swarm_attempts", [], |r| r.get(0)).unwrap();
            assert_eq!(state, "registered", "{change}");
            tx.rollback().unwrap();
        }
    }
}
