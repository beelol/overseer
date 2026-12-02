//! Serial work reuses the selected, already-authorized director process. It
//! creates durable job evidence, not a second process or a synthetic quota pool.

use super::*;

pub(super) fn claim(d: &Arc<Daemon>, run: &str, generation: i64, token: &str,
    revision: i64, a: &Value) -> Result<Value> {
    let job = required(a, "job_id")?;
    let _serial = d.swarm_launch_lock.lock().unwrap();
    if d.swarm_storage_blocked.load(Ordering::SeqCst) {
        bail!("swarm storage is blocked; recover write capacity before starting work");
    }
    let mut store = d.store.lock().unwrap();
    let auth = json!({"run_id":run,"generation":generation,"owner_token":token});
    super::super::owner::require(&store, run, &auth)?;
    let (process, profile, model, effort): (String,String,Option<String>,Option<String>) = store.conn.query_row(
        "SELECT r.id,r.profile_id,r.model,r.effort FROM swarm_director_owners o
         JOIN runs r ON r.id=o.overseer_run_id WHERE o.run_id=?1 AND o.generation=?2
         AND o.status='active' AND o.supervised_launch=1 AND r.ended_ms IS NULL
         AND r.status IN ('starting','running','waiting_for_user')",
        params![run,generation], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))
        .optional()?.ok_or_else(|| anyhow!("director process is not active"))?;
    let current = get(&store, run)?;
    if !matches!(current["status"].as_str(), Some("planning" | "running")) {
        return Ok(json!({"status":"blocked","reason":"run_not_admitting"}));
    }
    // Repeated calls recover the same claim without starting another attempt.
    let previous: Option<String> = store.conn.query_row(
        "SELECT a.id FROM swarm_attempts a JOIN swarm_jobs j ON j.run_id=a.run_id AND j.id=a.job_id
         WHERE a.run_id=?1 AND a.job_id=?2 AND a.revision=j.plan_revision
         AND a.executor='director' AND a.executor_run_id=?3 AND a.status='registered'
         AND j.status IN ('reserved','submitted')",
        params![run,job,process], |r| r.get(0)).optional()?;
    if let Some(attempt) = previous {
        if current["source_change_permission"] == "none" {
            super::super::serial_audit::require_submission(&store.conn, run, &attempt)?;
        }
        return Ok(json!({"status":"admitted","attempt_id":attempt,"executor_run_id":process,
            "accounting":"existing_director","duplicate":true,
            "integration":super::integration::state(&store, run)?,
            "instruction":"Keep your current workspace. Inspect the acknowledged integration commit as context; never reset your workspace or edit the integration worktree."}));
    }
    let now = crate::daemon::now();
    // Unknown usage permits serial continuation, but never erases a recorded
    // account/model exhaustion, including a reading on an alias of this account.
    if store.auto_account_quota_observations(&profile)?.iter().any(|reading|
        reading.snapshot.state_for(model.as_deref().unwrap_or("default"), now)
            == crate::auto_quota::QuotaState::Exhausted) {
        return Ok(json!({"status":"blocked","reason":"account_exhausted"}));
    }
    let (mut snapshot, _) = snapshot(&store, &current, job, &profile, Some(model.as_deref().unwrap_or("default")), effort.as_deref(), now)?;
    // The chosen director has not been routed for this job's special capability
    // requirements. Never qualify it merely by copying those requirements.
    for target in snapshot["targets"].as_array_mut().into_iter().flatten() {
        target["capabilities"] = json!([]);
        // OpenCode can use a provider without a subscription identity. This
        // authorizes continued work by the already-selected process only; it
        // does not qualify another launch, a local endpoint or a quota pool.
        if target["id"] == profile && target["harness"] == "opencode"
            && target["auth"] == "unknown" {
            if crate::account_selection::require_swarm_profile(&store.conn, run, &profile).is_err() {
                return Ok(json!({"status":"blocked","reason":"frozen_account_identity_unavailable_or_changed"}));
            }
            target["auth"] = json!("ok");
        }
    }
    let admitted = super::super::admission::admit_native_self(&mut store, &json!({
        "run_id":run,"generation":generation,"owner_token":token,"revision":revision,
        "job_id":job,"target_id":profile,"request_id":format!("serial-{}",uuid::Uuid::new_v4().simple()),
        "now_ms":now,"snapshot":snapshot,"required_capabilities":[],"estimate_milli":{},"purpose":"director_self"}))?;
    if admitted["status"] != "admitted" { return Ok(admitted); }
    Ok(json!({"status":"admitted","attempt_id":admitted["attempt_id"],"executor_run_id":process,
        "accounting":"existing_director","profile_id":profile,"model":model,"effort":effort,
        "integration":super::integration::state(&store, run)?,
        "instruction":if current["source_change_permission"] == "none" {
            "Audit only: keep source unchanged. Submit evidence with swarm_result_here, then end this turn. The daemon checks the exited process before resuming this same session for review."
        } else { "Work in your current isolated workspace. Inspect the acknowledged integration commit as context; never reset your workspace or edit the integration worktree. For source changes, submit kind `patch` whose content is the raw output of `git diff --binary --no-ext-diff -- <paths>`; file contents and `*** Begin Patch` blocks are not patch artifacts. Submit evidence with swarm_result_here, then review with swarm_decide." }}))
}

pub(super) fn submit(d: &Arc<Daemon>, run: &str, generation: i64, token: &str, a: &Value) -> Result<Value> {
    let job = required(a, "job_id")?;
    let _serial = d.swarm_launch_lock.lock().unwrap();
    let (attempt, revision): (String,i64) = {
        let store = d.store.lock().unwrap();
        super::super::owner::require(&store, run,
            &json!({"run_id":run,"generation":generation,"owner_token":token}))?;
        store.conn.query_row(
            "SELECT a.id,a.revision FROM swarm_attempts a JOIN swarm_director_owners o
             ON o.run_id=a.run_id AND o.overseer_run_id=a.executor_run_id
             WHERE a.run_id=?1 AND a.job_id=?2 AND a.executor='director'
             AND a.status='registered' AND o.generation=?3 AND o.status='active'
             ORDER BY a.created_ms DESC,a.id DESC LIMIT 1", params![run,job,generation],
            |r| Ok((r.get(0)?,r.get(1)?))).optional()?
            .ok_or_else(|| anyhow!("no active serial job owned by this director"))?
    };
    let audit = super::super::serial_audit::require_submission(&d.store.lock().unwrap().conn, run, &attempt)?;
    let attempt_token = super::super::admission::native_self_token(token, &attempt);
    let mut result = a.clone();
    let evidence = result["evidence"].as_array_mut().filter(|items| !items.is_empty() && items.len() <= 20)
        .ok_or_else(|| anyhow!("a result needs 1-20 evidence items"))?;
    for (index, item) in evidence.iter_mut().enumerate() {
        let item = item.as_object_mut().ok_or_else(|| anyhow!("each evidence item must be an object"))?;
        if item.get("id").and_then(Value::as_str).is_none() {
            item.insert("id".into(), json!(format!("{attempt}-evidence-{}", index + 1)));
        }
    }
    let submitted = worker_call(d, run, job, &attempt, revision, &attempt_token, "swarm_result", &result)?;
    if audit { super::super::serial_audit::submitted(&d.store.lock().unwrap().conn, &attempt) }
    else { Ok(submitted) }
}

pub(super) fn finish_reviewed(store: &mut Store, auth: &Value) -> Result<()> {
    let run = required(auth, "run_id")?;
    let job = required(auth, "job_id")?;
    // decide has already verified that all evidence belongs to one attempt.
    // Match that exact evidence, including on replay after a lost response.
    let evidence = auth["evidence"].to_string();
    let serial: Option<String> = store.conn.query_row(
        "SELECT a.id FROM swarm_attempts a JOIN swarm_decisions d ON d.attempt_id=a.id
         AND d.run_id=a.run_id WHERE a.run_id=?1 AND a.job_id=?2 AND a.executor='director'
         AND d.evidence=?3 AND d.decision=?4 ORDER BY d.id DESC LIMIT 1",
        params![run,job,evidence,auth["decision"].as_str().unwrap_or_default()],
        |r| r.get(0)).optional()?;
    if let Some(attempt) = serial {
        super::super::serial_audit::require_review(&store.conn, run, &attempt)?;
        let mut p = auth.clone();
        p["attempt_id"] = json!(attempt);
        super::super::confirm_exit(store, &p)?;
    }
    Ok(())
}
