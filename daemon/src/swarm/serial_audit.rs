//! Claude serial audits yield between work and review. Each source receipt is
//! bound to one physical process generation. A continuation intent is persisted
//! before starting a model turn and is never retried after an uncertain launch.
use super::{get, required};
use crate::daemon::{Daemon, SwarmDirectorIdentity};
use crate::store::Store;
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{atomic::Ordering, Arc},
};

pub(super) const BOUNDARY: &str = "Claude audit: plan mode and source-editing tools denied; each work and final review turn must exit before its pinned-source check. Same session and selected route. Checks cover this workspace and registered native descendants only, not external writes or detached shell/services. Codex/OpenCode serial audits remain unsupported.";

/// Serial review requires a process-bound source receipt and a same-session
/// continuation. A harness eligible as a read-only worker may still lack both.
pub(super) fn qualified(harness: &str) -> bool {
    harness == "claude"
}

pub(super) fn requires_worker(readback: &Value) -> bool {
    readback["source_change_permission"] == "none"
        && readback["director"]["harness"]
            .as_str()
            .is_some_and(|harness| super::audit::qualified(harness) && !qualified(harness))
}

fn director(conn: &Connection, run: &str) -> Result<Option<(String, i64)>> {
    Ok(conn
        .query_row(
            "SELECT r.id,o.generation FROM swarm_director_owners o
        JOIN swarm_runs s ON s.id=o.run_id AND s.generation=o.generation
        JOIN runs r ON r.id=o.overseer_run_id WHERE o.run_id=?1 AND o.status='active'
        AND o.supervised_launch=1 AND s.source_change_permission='none' AND r.harness='claude'",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

/// Only trusted native admission/continuation may create this binding. No
/// baseline, process generation, workspace or account is supplied by a model.
fn route(conn: &Connection, process: &str) -> Result<(i64, Value)> {
    let (generation, raw, profile, model, effort, native, workspace, pinned, dir): (
        i64,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
        String,
        String,
    ) = conn.query_row(
        "SELECT r.process_generation,r.launch,r.profile_id,r.model,r.effort,
            r.native_id,w.path,t.fork_commit,r.run_dir FROM runs r
            JOIN tasks t ON t.id=r.task_id JOIN workspaces w ON w.id=r.workspace_id
            WHERE r.id=?1 AND r.harness='claude' AND w.removed_ms IS NULL",
        [process],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        },
    )?;
    let launch: Value = serde_json::from_str(&raw)?;
    if generation < 1
        || launch["generic"]["audit_read_only"] != true
        || launch["generic"]["serial_audit_director"] != true
        || launch["generic"]["opts"]["mode"] != super::audit::READ_ONLY_MODE
        || native.as_deref().is_none_or(str::is_empty)
    {
        bail!(
            "director_audit_boundary_unqualified: read-only launch or resumable session is missing"
        );
    }
    Ok((
        generation,
        json!({"profile_id":profile,"model":model,"effort":effort,
        "native_id":native,"workspace":workspace,"pinned":pinned,"run_dir":dir}),
    ))
}

pub(super) fn bind(
    conn: &Connection,
    run: &str,
    owner: i64,
    process: &str,
    attempt: Option<&str>,
) -> Result<i64> {
    if director(conn, run)? != Some((process.to_owned(), owner)) {
        bail!("director audit ownership changed");
    }
    let active = conn
        .prepare(
            "SELECT 1 FROM runs WHERE id=?1 AND ended_ms IS NULL
        AND status IN ('starting','running','waiting_for_user')",
        )?
        .exists([process])?;
    if !active {
        bail!("director audit process is not active");
    }
    let (generation, binding) = route(conn, process)?;
    let old: Option<(String,Option<String>)> = conn.query_row(
        "SELECT route,attempt_id FROM swarm_serial_audit_turns WHERE executor_run_id=?1 AND process_generation=?2",
        params![process,generation], |r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if let Some((old, previous)) = old {
        if old != binding.to_string() || previous.as_deref() != attempt {
            bail!("one audit job or final review per process generation; end this turn first");
        }
    } else {
        conn.execute(
            "INSERT INTO swarm_serial_audit_turns(run_id,owner_generation,executor_run_id,
            process_generation,route,attempt_id,state,created_ms,updated_ms)
            VALUES(?1,?2,?3,?4,?5,?6,'working',?7,?7)",
            params![
                run,
                owner,
                process,
                generation,
                binding.to_string(),
                attempt,
                crate::daemon::now()
            ],
        )?;
    }
    Ok(generation)
}

pub(super) fn require_tool(conn: &Connection, run: &str, name: &str) -> Result<()> {
    let state: Option<String> = conn
        .query_row(
            "SELECT a.state FROM swarm_serial_audit_turns a
        JOIN runs r ON r.id=a.executor_run_id AND r.process_generation=a.process_generation
        WHERE a.run_id=?1 ORDER BY a.created_ms DESC LIMIT 1",
            [run],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(state) = state {
        if state != "working"
            && name != "swarm_status"
            && !(state == "submitted" && name == "swarm_result_here")
            && !(state == "completion_requested" && name == "swarm_complete")
        {
            bail!(
                "audit_source_check_pending: end this turn; its process-bound receipt is {state}"
            );
        }
    }
    Ok(())
}

pub(super) fn require_submission(conn: &Connection, run: &str, attempt: &str) -> Result<bool> {
    if director(conn, run)?.is_none() {
        return Ok(false);
    }
    let matches = conn
        .prepare(
            "SELECT 1 FROM swarm_serial_audit_turns a JOIN runs r
        ON r.id=a.executor_run_id AND r.process_generation=a.process_generation
        WHERE a.run_id=?1 AND a.attempt_id=?2 AND a.state IN ('working','submitted')
        AND r.ended_ms IS NULL AND r.status IN ('starting','running','waiting_for_user')",
        )?
        .exists(params![run, attempt])?;
    if !matches {
        bail!("audit result belongs to another process generation");
    }
    Ok(true)
}

pub(super) fn require_review(conn: &Connection, run: &str, attempt: &str) -> Result<()> {
    if director(conn, run)?.is_none() {
        return Ok(());
    }
    let checked = conn
        .prepare(
            "SELECT 1 FROM swarm_serial_audit_turns a JOIN runs r ON r.id=a.executor_run_id
        JOIN swarm_audit_checks c ON c.attempt_id=a.attempt_id AND c.outcome='clean'
        WHERE a.run_id=?1 AND a.attempt_id=?2 AND a.state IN ('resume_requested','resumed')
        AND r.process_generation>a.process_generation",
        )?
        .exists(params![run, attempt])?;
    if !checked {
        bail!("audit review requires the exited work generation's clean source receipt");
    }
    Ok(())
}

pub(super) fn submitted(conn: &Connection, attempt: &str) -> Result<Value> {
    let changed = conn.execute(
        "UPDATE swarm_serial_audit_turns SET state='submitted',updated_ms=?2
        WHERE attempt_id=?1 AND state IN ('working','submitted')",
        params![attempt, crate::daemon::now()],
    )?;
    if changed != 1 {
        bail!("audit submission lost its process receipt");
    }
    Ok(json!({"status":"awaiting_exit","attempt_id":attempt,
        "instruction":"End this turn now. The daemon will check source after process and registered descendant exits, then resume this same session once for review."}))
}

fn without_token(p: &Value) -> Value {
    let mut saved = p.clone();
    if let Some(object) = saved.as_object_mut() {
        object.remove("owner_token");
    }
    saved
}

pub(super) fn request_completion(store: &mut Store, p: &Value) -> Result<Value> {
    let run = required(p, "run_id")?;
    let Some((process, owner)) = director(&store.conn, run)? else {
        return super::complete(store, p);
    };
    // The ordinary completion validator runs before recording intent and again
    // after exit. The preview rolls its transaction back without publishing.
    super::completion::preview(store, p)?;
    let generation = bind(&store.conn, run, owner, &process, None)?;
    let saved = without_token(p).to_string();
    let old: Option<String> = store.conn.query_row(
        "SELECT completion FROM swarm_serial_audit_turns
        WHERE executor_run_id=?1 AND process_generation=?2",
        params![process, generation],
        |r| r.get(0),
    )?;
    if old.as_ref().is_some_and(|old| old != &saved) {
        bail!("audit completion replay changes its request");
    }
    store.conn.execute("UPDATE swarm_serial_audit_turns SET state='completion_requested',completion=?3,updated_ms=?4
        WHERE executor_run_id=?1 AND process_generation=?2 AND state IN ('working','completion_requested')",
        params![process,generation,saved,crate::daemon::now()])?;
    Ok(
        json!({"status":"awaiting_exit","instruction":"End this final review turn now. Completion is published only after this process and registered descendants exit and source remains unchanged."}),
    )
}

pub(super) fn require_completion(conn: &Connection, p: &Value) -> Result<()> {
    let run = required(p, "run_id")?;
    if director(conn, run)?.is_none() {
        return Ok(());
    }
    let saved = without_token(p).to_string();
    let checked = conn
        .prepare(
            "SELECT 1 FROM swarm_serial_audit_turns a JOIN runs r
        ON r.id=a.executor_run_id AND r.process_generation=a.process_generation
        WHERE a.run_id=?1 AND a.state IN ('completion_checked','completed') AND a.completion=?2
        AND r.ended_ms IS NOT NULL AND r.status='completed'",
        )?
        .exists(params![run, saved])?;
    if !checked {
        bail!("audit final review requires a current exited process source receipt");
    }
    Ok(())
}

pub(super) fn state(conn: &Connection, run: &str) -> Result<Value> {
    let mut stmt = conn.prepare(
        "SELECT executor_run_id,process_generation,attempt_id,state,report,reason
        FROM swarm_serial_audit_turns WHERE run_id=?1 ORDER BY created_ms,process_generation",
    )?;
    let rows=stmt.query_map([run],|r|Ok(json!({"executor_run_id":r.get::<_,String>(0)?,
        "process_generation":r.get::<_,i64>(1)?,"attempt_id":r.get::<_,Option<String>>(2)?,
        "state":r.get::<_,String>(3)?,"report":r.get::<_,Option<String>>(4)?.and_then(|s|serde_json::from_str::<Value>(&s).ok()),
        "reason":r.get::<_,Option<String>>(5)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"boundary":BOUNDARY,"turns":rows}))
}

fn blocked(conn: &Connection, run: &str, process: &str, generation: i64, why: &str) -> Result<()> {
    let reason = crate::redact::redact(why);
    conn.execute(
        "UPDATE swarm_serial_audit_turns SET state='blocked',reason=?3,updated_ms=?4
        WHERE executor_run_id=?1 AND process_generation=?2",
        params![process, generation, reason, crate::daemon::now()],
    )?;
    conn.execute("UPDATE swarm_runs SET stalled_from=CASE WHEN status='stalled' THEN stalled_from ELSE status END,
        status='stalled',stall_reason='serial_audit_reconciliation_required',updated_ms=?2
        WHERE id=?1 AND status IN ('planning','running','paused','stalled')", params![run,crate::daemon::now()])?;
    Ok(())
}

/// Mark the entire bounded batch before inspecting it. Paused turns and
/// unconfirmed descendants return early, but still move behind unpolled work.
/// Persisting this order also preserves fairness across daemon restarts.
fn poll_rows(conn: &Connection, now: i64) -> Result<Vec<(String, String, i64)>> {
    let tx = conn.unchecked_transaction()?;
    let rows = {
        let mut stmt = tx.prepare("SELECT a.run_id,a.executor_run_id,a.process_generation FROM swarm_serial_audit_turns a
            JOIN runs r ON r.id=a.executor_run_id JOIN swarm_runs s ON s.id=a.run_id
            WHERE (a.state IN ('working','submitted','checked','completion_requested','completion_checked','resume_requested')
                AND (r.ended_ms IS NOT NULL OR a.state='resume_requested' OR s.status IN ('stopping','stopped','completed')))
            OR (a.state='resumed' AND r.process_generation=a.process_generation+1 AND r.ended_ms IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM swarm_serial_audit_turns next
                    WHERE next.executor_run_id=r.id AND next.process_generation=r.process_generation))
            ORDER BY a.last_polled_ms,a.created_ms,a.executor_run_id,a.process_generation LIMIT 8")?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    // A frozen/backwards wall clock cannot give the old batch the same order
    // as untouched receipts. This field is scheduling metadata, not exit proof.
    let previous: i64 = tx.query_row(
        "SELECT COALESCE(MAX(last_polled_ms),0) FROM swarm_serial_audit_turns",
        [],
        |r| r.get(0),
    )?;
    let polled = now.max(previous.saturating_add(1));
    for (_, process, generation) in &rows {
        tx.execute(
            "UPDATE swarm_serial_audit_turns SET last_polled_ms=?3
            WHERE executor_run_id=?1 AND process_generation=?2",
            params![process, generation, polled],
        )?;
    }
    tx.commit()?;
    Ok(rows)
}

pub(crate) fn reconcile(d: &Arc<Daemon>) -> Result<()> {
    let Ok(_serial) = d.swarm_launch_lock.try_lock() else {
        return Ok(());
    };
    if d.swarm_storage_blocked.load(Ordering::SeqCst) {
        return Ok(());
    }
    let rows = poll_rows(&d.store.lock().unwrap().conn, crate::daemon::now())?;
    for (run, process, generation) in rows {
        if let Err(error) = reconcile_one(d, &run, &process, generation) {
            blocked(
                &d.store.lock().unwrap().conn,
                &run,
                &process,
                generation,
                &error.to_string(),
            )?;
            // The Swarm now waits on the owner's Stop (AC-286).
            if let Err(e) = super::attention::observe(d, &run) {
                crate::log(&format!("swarm attention: {e}"));
            }
        }
    }
    Ok(())
}

fn reconcile_one(d: &Arc<Daemon>, run: &str, process: &str, generation: i64) -> Result<()> {
    let mut store = d.store.lock().unwrap();
    let (owner, raw, attempt, state, completion): (
        i64,
        String,
        Option<String>,
        String,
        Option<String>,
    ) = store.conn.query_row(
        "SELECT owner_generation,route,attempt_id,state,completion FROM swarm_serial_audit_turns
         WHERE executor_run_id=?1 AND process_generation=?2",
        params![process, generation],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let current = get(&store, run)?;
    if current["status"] == "completed" && state == "completion_checked" && completion.is_some() {
        store.conn.execute(
            "UPDATE swarm_serial_audit_turns SET state='completed'
            WHERE executor_run_id=?1 AND process_generation=?2",
            params![process, generation],
        )?;
        return Ok(());
    }
    if matches!(
        current["status"].as_str(),
        Some("stopping" | "stopped" | "completed")
    ) {
        store.conn.execute(
            "UPDATE swarm_serial_audit_turns SET state='cancelled',reason='run_no_longer_active'
            WHERE executor_run_id=?1 AND process_generation=?2",
            params![process, generation],
        )?;
        return Ok(());
    }
    if director(&store.conn, run)? != Some((process.to_owned(), owner)) {
        bail!("audit owner generation changed; no continuation was issued");
    }
    let executor = store
        .run(process)?
        .ok_or_else(|| anyhow!("audit director disappeared"))?;
    if state == "resumed" {
        // A review has no receipt until it claims work or requests valid
        // completion. Its prior turn can expose an otherwise silent exit;
        // it cannot stand in for the successor's final source check.
        let successor_has_receipt = store
            .conn
            .prepare(
                "SELECT 1 FROM swarm_serial_audit_turns
            WHERE executor_run_id=?1 AND process_generation=?2",
            )?
            .exists(params![process, executor.process_generation])?;
        if executor.process_generation == generation + 1
            && executor.ended_ms.is_some()
            && !crate::daemon::ACTIVE.contains(&executor.status.as_str())
            && !successor_has_receipt
        {
            bail!("audit review generation {} ended without a new claim or valid completion request (process status: {}); no automatic continuation was issued",
                executor.process_generation, executor.status);
        }
        return Ok(());
    }
    // Intent was durable before start_turn. A restarted daemon only observes
    // this launch; it never resends the prompt, even if no child is visible.
    if state == "resume_requested" {
        if executor.process_generation == generation + 1 {
            let (_, mut observed) = route(&store.conn, process)?;
            let binding: Value = serde_json::from_str(&raw)?;
            let next_dir = required(&observed, "run_dir")?.to_owned();
            observed["run_dir"] = binding["run_dir"].clone();
            if observed != binding {
                bail!("audit continuation source or selected session changed");
            }
            let launch: crate::shim::LaunchFile =
                serde_json::from_slice(&std::fs::read(Path::new(&next_dir).join("launch.json"))?)?;
            let exited = Path::new(&next_dir).join("exit.json").exists();
            let reachable = crate::shim::control_with_timeout(
                Path::new(&launch.control_socket),
                &json!({"op":"ping"}),
                std::time::Duration::from_millis(250),
            )
            .is_ok_and(|reply| reply["ok"] == true);
            if !exited && !reachable {
                bail!("audit continuation supervisor outcome unknown; automatic replay is refused");
            }
            store.conn.execute(
                "UPDATE swarm_serial_audit_turns SET state='resumed',updated_ms=?3
                WHERE executor_run_id=?1 AND process_generation=?2",
                params![process, generation, crate::daemon::now()],
            )?;
            return Ok(());
        }
        bail!("audit continuation launch outcome unknown; automatic replay is refused");
    }
    if executor.process_generation != generation {
        bail!("audit process generation changed before source checking");
    }
    if executor.ended_ms.is_none() || crate::daemon::ACTIVE.contains(&executor.status.as_str()) {
        return Ok(());
    }
    if executor.status != "completed" {
        bail!(
            "audit process did not exit successfully: {}",
            executor.status
        );
    }
    let binding: Value = serde_json::from_str(&raw)?;
    let (_, observed) = route(&store.conn, process)?;
    if binding != observed {
        bail!("audit source, route or native session changed");
    }
    let exit_path = Path::new(required(&binding, "run_dir")?).join("exit.json");
    let bytes = match std::fs::read(exit_path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let exit: crate::shim::ExitInfo = serde_json::from_slice(&bytes)?;
    if exit.code != Some(0) || exit.signal.is_some() || exit.spawn_error.is_some() {
        bail!("audit supervisor did not confirm successful process exit");
    }
    let (unconfirmed, failed) = super::runtime::descendant_receipts(&store.conn, process)?;
    if unconfirmed > 0 {
        store.conn.execute(
            "UPDATE swarm_serial_audit_turns SET reason='registered_descendants_unconfirmed'
            WHERE executor_run_id=?1 AND process_generation=?2",
            params![process, generation],
        )?;
        return Ok(());
    }
    if failed > 0 {
        bail!("audit native descendant failed");
    }
    if state == "working" {
        bail!("audit turn exited without a submitted result or completion request");
    }
    if current["status"] == "paused" && matches!(state.as_str(), "checked" | "completion_checked") {
        // A held, exited turn needs no repeated Git scan while paused. Source
        // is checked again immediately before any eventual resume/publication.
        let now = crate::daemon::now();
        store.conn.execute(
            "UPDATE swarm_director_owners SET renewed_ms=?3,lease_expires_ms=?4
            WHERE run_id=?1 AND generation=?2 AND status='active' AND overseer_run_id=?5
            AND lease_expires_ms<=?6",
            params![run, owner, now, now + 30_000, process, now + 15_000],
        )?;
        return Ok(());
    }
    let workspace = Path::new(required(&binding, "workspace")?);
    let pinned = required(&binding, "pinned")?;
    let report = if let Some(attempt) = attempt.as_deref() {
        let job: String = store.conn.query_row(
            "SELECT job_id FROM swarm_attempts WHERE id=?1 AND run_id=?2
            AND status='registered'",
            params![attempt, run],
            |r| r.get(0),
        )?;
        // Reject superseded results instead of carrying them into a new turn.
        let valid = store
            .conn
            .prepare(
                "SELECT 1 FROM swarm_attempts a JOIN swarm_jobs j
            ON j.run_id=a.run_id AND j.id=a.job_id AND j.plan_revision=a.revision
            WHERE a.id=?1 AND j.status='submitted'",
            )?
            .exists([attempt])?;
        if !valid {
            bail!("audit result is no longer current");
        }
        super::audit::check_attempt(
            &store.conn,
            run,
            &job,
            attempt,
            process,
            crate::daemon::now(),
        )?
    } else {
        let changes = super::audit::source_changes(workspace, pinned)?;
        let evidence = if changes.is_empty() {
            None
        } else {
            let trees =
                crate::git::capture_trees(workspace, &crate::paths::data_dir().join("tmp"))?;
            let reference = format!("refs/overseer/audit/review-{process}-{generation}");
            crate::git::pin_tree(
                workspace,
                &trees.worktree_tree,
                trees.head.as_deref(),
                "serial audit final review boundary evidence",
                &reference,
            )?;
            Some(reference)
        };
        json!({"outcome":if changes.is_empty(){"clean"}else{"changed"},"changed":changes,"evidence_ref":evidence})
    };
    store.conn.execute(
        "UPDATE swarm_serial_audit_turns SET report=?3,reason=NULL,updated_ms=?4
        WHERE executor_run_id=?1 AND process_generation=?2",
        params![
            process,
            generation,
            report.to_string(),
            crate::daemon::now()
        ],
    )?;
    if report["outcome"] != "clean" {
        bail!("audit_source_changed: post-exit source check failed");
    }
    // Recheck on every continuation attempt after pause/restart. A prior clean
    // receipt is not authority to resume a subsequently modified workspace.
    if !super::audit::source_changes(workspace, pinned)?.is_empty() {
        bail!("audit_source_changed after receipt");
    }
    store.conn.execute("UPDATE swarm_serial_audit_turns SET state=?3 WHERE executor_run_id=?1 AND process_generation=?2",
        params![process,generation,if completion.is_some(){"completion_checked"}else{"checked"}])?;
    // The source check can take long enough for Pause/Resume or the deadline
    // timer to change the run. Use one fresh snapshot for both the deadline
    // and status gates before recording any continuation effect.
    let current = get(&store, run)?;
    let now = crate::daemon::now();
    let deadline = current["created_ms"].as_i64().unwrap_or(0).saturating_add(
        current["policy"]["effective"]["deadline_ms"]
            .as_i64()
            .unwrap_or(0),
    );
    if deadline <= now {
        return Ok(());
    } // Existing run deadline control owns Stop.
      // Exact exited identity plus the durable handoff replaces the live ping
      // during this bounded gap. It cannot revive a different or released owner.
    store.conn.execute(
        "UPDATE swarm_director_owners SET renewed_ms=?3,lease_expires_ms=?4
        WHERE run_id=?1 AND generation=?2 AND status='active' AND overseer_run_id=?5",
        params![run, owner, now, now + 30_000, process],
    )?;
    store.conn.execute(
        "UPDATE swarm_runs SET status=stalled_from,stalled_from=NULL,stall_reason=NULL
        WHERE id=?1 AND status='stalled' AND stall_reason='director_termination_unknown'",
        [run],
    )?;
    if current["status"] == "paused" {
        return Ok(());
    }
    if current["status"] != "running" {
        bail!("audit run is not admitting continuation");
    }
    let launch: crate::shim::LaunchFile = serde_json::from_slice(&std::fs::read(
        Path::new(required(&binding, "run_dir")?).join("launch.json"),
    )?)?;
    let token = super::native::config_token(&launch.args, &launch.env)
        .ok_or_else(|| anyhow!("audit continuation capability unavailable"))?;
    let auth = json!({"run_id":run,"generation":owner,"owner_token":token});
    super::owner::require(&store, run, &auth)?;
    if let Some(completion) = completion {
        store.conn.execute(
            "UPDATE swarm_serial_audit_turns SET state='completion_checked'
            WHERE executor_run_id=?1 AND process_generation=?2",
            params![process, generation],
        )?;
        let mut p: Value = serde_json::from_str(&completion)?;
        p["owner_token"] = json!(token);
        let result = super::complete(&mut store, &p)?;
        store.conn.execute(
            "UPDATE swarm_serial_audit_turns SET state='completed'
            WHERE executor_run_id=?1 AND process_generation=?2",
            params![process, generation],
        )?;
        drop(store);
        super::completion::announce(d, &result)?;
        return Ok(());
    }
    let profile = required(&binding, "profile_id")?;
    crate::account_selection::require_swarm_profile(&store.conn, run, profile)?;
    if store
        .auto_account_quota_observations(profile)?
        .iter()
        .any(|reading| {
            reading
                .snapshot
                .state_for(binding["model"].as_str().unwrap_or("default"), now)
                == crate::auto_quota::QuotaState::Exhausted
        })
    {
        bail!("account_exhausted: audit review was not launched");
    }
    // Commit the one permitted call before any snapshot, turn or spawn effect.
    let tx = store.conn.transaction()?;
    tx.execute(
        "UPDATE swarm_serial_audit_turns SET state='resume_requested',updated_ms=?3
        WHERE executor_run_id=?1 AND process_generation=?2",
        params![process, generation, now],
    )?;
    let changed = tx.execute(
        "UPDATE swarm_director_owners SET launch_phase='linked'
        WHERE run_id=?1 AND generation=?2 AND overseer_run_id=?3 AND status='active'
        AND launch_phase='spawn_requested'",
        params![run, owner, process],
    )?;
    if changed != 1 {
        bail!("audit continuation owner launch phase changed");
    }
    tx.commit()?;
    drop(store);
    let identity = SwarmDirectorIdentity {
        run_id: run.into(),
        generation: owner,
        token,
    };
    d.continue_swarm_audit(process,&identity,generation,
        "Your preceding audit work turn has exited. The daemon confirmed its registered descendants ended and the pinned workspace source is unchanged. Read swarm_inbox, review the submitted evidence using swarm_decide, then claim the next job or request swarm_complete. Keep the same audit restrictions. After your next result or completion request, end the turn immediately so the daemon can check it. Do not repeat the completed work.")?;
    d.store.lock().unwrap().conn.execute(
        "UPDATE swarm_serial_audit_turns SET state='resumed',updated_ms=?3
        WHERE executor_run_id=?1 AND process_generation=?2",
        params![process, generation, crate::daemon::now()],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn durable_polling_reaches_completion_behind_paused_and_unconfirmed_rows() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE runs(id TEXT PRIMARY KEY,ended_ms INTEGER,process_generation INTEGER);
            CREATE TABLE swarm_runs(id TEXT PRIMARY KEY,status TEXT);
            CREATE TABLE swarm_serial_audit_turns(run_id TEXT,executor_run_id TEXT,process_generation INTEGER,
                state TEXT,created_ms INTEGER,last_polled_ms INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY(executor_run_id,process_generation));").unwrap();
        for n in 0..17 {
            let run = format!("swarm-{n:02}");
            let process = format!("process-{n:02}");
            conn.execute("INSERT INTO runs VALUES(?1,1,1)", [&process])
                .unwrap();
            conn.execute(
                "INSERT INTO swarm_runs VALUES(?1,?2)",
                params![run, if n < 8 { "paused" } else { "running" }],
            )
            .unwrap();
            conn.execute("INSERT INTO swarm_serial_audit_turns(run_id,executor_run_id,process_generation,state,created_ms)
                VALUES(?1,?2,1,?3,?4)",params![run,process,if n<8{"checked"}else if n<16{"submitted"}else{"completion_requested"},n]).unwrap();
        }
        let mut observed = std::collections::HashSet::new();
        // Nothing settles: every older receipt behaves like an early return
        // for pause/unknown descendants. Even the clock does not advance.
        for _ in 0..3 {
            let batch = poll_rows(&conn, 100).unwrap();
            assert_eq!(batch.len(), 8);
            observed.extend(batch.into_iter().map(|(_, process, _)| process));
        }
        assert_eq!(
            observed.len(),
            17,
            "an unresolved older batch must not starve later completion"
        );
        let stamps: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM swarm_serial_audit_turns WHERE last_polled_ms>0",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(stamps, 17);
        let pending: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM swarm_serial_audit_turns
            WHERE state IN ('checked','submitted','completion_requested')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(pending, 17, "polling does not fabricate lifecycle progress");
    }
}
