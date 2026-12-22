//! Real combined checks for a normally confirmed isolated-source Swarm.
//! Fixture verifier configuration never grants native execution or completion.
use super::{verification_dependencies as dependencies, verification_source as source, verification_supervisor as supervisor};
use crate::{daemon::Daemon, paths, store::Store};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    os::{
        fd::AsRawFd,
        unix::{fs::PermissionsExt, process::CommandExt},
    },
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use supervisor::{Journal, Spec};

pub(super) const DEFAULT_TIMEOUT_MS: u64 = 120_000;

pub(super) const LIMITATIONS: &str = "macOS checks in a private snapshot of at most 2 GiB and 20,000 committed files with UTF-8 paths (4 KiB paths/symlinks), bounded streaming reads and a destination storage reserve; no owner credentials or caches, .git metadata, submodules or detached services. Optional npm preparation supports package-lock v2/v3 with integrity-pinned public registry.npmjs.org HTTPS tarballs or committed local tarballs. Optional Cargo preparation supports Cargo.lock v4 crates.io SHA-256-pinned archives or committed local crate archives. Across both managers archives are capped at 128 MiB each, 512 total and 1 GiB compressed; Cargo vendor output is capped at 2 GiB expanded and 100,000 filesystem entries, with at most 100,000 physical tar headers and a bounded decompressed stream. Private registries and git dependencies are unsupported. Project check processes remain offline.";

pub(super) fn required(conn: &Connection, run: &str) -> Result<bool> {
    Ok(conn
        .prepare(
            "SELECT 1 FROM swarm_start_confirmations WHERE run_id=?1
        AND json_extract(readback,'$.director.kind')!='fixture_scripted'",
        )?
        .exists([run])?)
}

fn inputs(p: &Value) -> Result<(String, Vec<String>, String, u64, Option<dependencies::Request>)> {
    let id = super::required(p, "request_id")?;
    if id.is_empty() || id.len() > 128 || crate::redact::redact(id) != id {
        bail!("invalid verification request id");
    }
    let argv = p["argv"]
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 64)
        .ok_or_else(|| anyhow!("verification argv must contain 1-64 strings"))?
        .iter()
        .map(|v| {
            v.as_str()
                .filter(|s| !s.contains('\0'))
                .map(str::to_owned)
                .ok_or_else(|| anyhow!("invalid verification argument"))
        })
        .collect::<Result<Vec<_>>>()?;
    if argv[0].is_empty()
        || argv.iter().map(String::len).sum::<usize>() > 16 * 1024
        || argv.iter().any(|s| crate::redact::redact(s) != *s)
    {
        bail!("verification arguments are empty, too large or contain sensitive text");
    }
    let cwd = if p["cwd"].is_null() {
        "."
    } else {
        p["cwd"]
            .as_str()
            .ok_or_else(|| anyhow!("verification cwd must be a relative string"))?
    }
    .to_string();
    if cwd.len() > 4096 {
        bail!("verification cwd exceeds its bound");
    }
    source::relative(&cwd, true)?;
    let timeout = if p["timeout_ms"].is_null() {
        DEFAULT_TIMEOUT_MS
    } else {
        p["timeout_ms"]
            .as_u64()
            .ok_or_else(|| anyhow!("verification timeout must be an integer"))?
    };
    if !(1_000..=1_800_000).contains(&timeout) {
        bail!("verification timeout must be 1000-1800000 ms");
    }
    let dependency_request = p.get("dependencies").filter(|value| !value.is_null()).map(|value|
        serde_json::from_value::<dependencies::Request>(value.clone())).transpose()?;
    let dependency_request = dependencies::validate_request(dependency_request)?;
    Ok((id.into(), argv, cwd, timeout, dependency_request))
}

fn current(conn: &Connection, spec: &Spec, active: bool) -> Result<bool> {
    let row: Option<(i64, i64, String, String, String, String)> = conn.query_row(
        "SELECT r.generation,r.revision,r.status,r.source_change_permission,i.current_commit,i.workspace_path
         FROM swarm_runs r JOIN swarm_integrations i ON i.run_id=r.id WHERE r.id=?1",
        [&spec.run], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).optional()?;
    Ok(
        row.is_some_and(|(generation, revision, status, permission, commit, path)| {
            generation == spec.generation
                && revision == spec.revision
                && permission == "isolated"
                && commit == spec.commit
                && Path::new(&path) == spec.integration
                && (!active || ["planning", "running"].contains(&status.as_str()))
        }) && super::integration::ensure_no_disputed_integrated_patch(conn, &spec.run, None)
            .is_ok(),
    )
}

fn same_request(
    saved_argv: &[String],
    saved_cwd: &str,
    saved_timeout_ms: u64,
    saved_dependencies: Option<&dependencies::Request>,
    argv: &[String],
    cwd: &str,
    timeout_ms: u64,
    dependency_request: Option<&dependencies::Request>,
) -> bool {
    saved_argv == argv
        && saved_cwd == cwd
        && saved_timeout_ms == timeout_ms
        && saved_dependencies == dependency_request
}

/// For a small local director, returning immediately with "running" can
/// exhaust a turn polling for the result. Wait on the existing request only.
/// No launch or integration lock is held between checks. Stop stays usable.
pub(super) fn verify(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(24);
    let mut result = launch(d, p)?;
    let run = super::required(p, "run_id")?;
    if result["status"] != "running" || !super::local::is_local_start(&d.store.lock().unwrap(), run)? {
        return Ok(result);
    }
    let request = super::required(p, "request_id")?;
    let duplicate = result["duplicate"] == true;
    while result["status"] == "running" && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(300));
        let store = d.store.lock().unwrap();
        super::owner::require(&store, run, p)?;
        result = receipt(&store.conn, run, request, duplicate)?;
    }
    Ok(result)
}

pub(super) fn launch(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    if !cfg!(target_os = "macos") {
        bail!("native verification unavailable: macOS sandbox required");
    }
    let (request, argv, cwd, timeout_ms, dependency_request) = inputs(p)?;
    let _serial = d.swarm_integration_lock.lock().unwrap();
    let mut store = Store::connect_existing(&paths::db_path())?;
    let run = super::required(p, "run_id")?;
    super::owner::require(&store, run, p)?;
    if !required(&store.conn, run)? {
        bail!("native verification requires a confirmed normal Swarm start");
    }
    // Replays return the pinned request, even if the integration or owner HEAD
    // moved. They never recalculate source, launch, or grant more authority.
    if let Some(raw) = store
        .conn
        .query_row(
            "SELECT native_spec FROM swarm_verifications WHERE run_id=?1 AND request_id=?2",
            params![run, request],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
    {
        let saved: Spec = serde_json::from_str(
            &raw.ok_or_else(|| anyhow!("request belongs to a fixture verifier"))?,
        )?;
        if !same_request(&saved.argv, &saved.cwd, saved.timeout_ms, saved.dependency_request.as_ref(),
            &argv, &cwd, timeout_ms, dependency_request.as_ref()) {
            bail!("verification request id reused with different input");
        }
        reconcile_one(&mut store, run, &request)?;
        return receipt(&store.conn, run, &request, true);
    }
    let run_state = super::get(&store, run)?;
    if run_state["generation"] != p["generation"]
        || run_state["revision"] != p["revision"]
        || !matches!(run_state["status"].as_str(), Some("planning" | "running"))
    {
        bail!("stale verification owner, revision or run state");
    }
    if run_state["source_change_permission"] != "isolated"
        || run_state["start"]["readback"]["source_change_permission"] != "isolated"
    {
        bail!("native verification requires confirmed isolated source permission");
    }
    let scopes = run_state["repositories"]
        .as_array()
        .filter(|s| s.len() == 1)
        .ok_or_else(|| anyhow!("native verification requires exactly one approved repository"))?;
    let scope = &scopes[0];
    let root = Path::new(super::required(scope, "repo_root")?);
    let common = source::common_dir(root)?;
    if common.to_str() != scope["common_dir"].as_str() {
        bail!("approved repository identity changed");
    }
    let (workspace, commit, base, repo): (String,String,String,String) = store.conn.query_row(
        "SELECT workspace_path,current_commit,base_commit,repo_root FROM swarm_integrations WHERE run_id=?1",
        [run], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?
        .ok_or_else(|| anyhow!("no acknowledged integration commit to verify"))?;
    if scope["source_commit"] != base
        || Path::new(&repo) != root
        || source::common_dir(Path::new(&workspace))? != common
    {
        bail!("integration is outside the confirmed repository identity");
    }
    super::integration::ensure_no_disputed_integrated_patch(&store.conn, run, None)?;
    if !source::worktree_clean(&common, Path::new(&workspace), &commit)? {
        bail!("integration workspace requires reconciliation");
    }
    if store
        .conn
        .prepare("SELECT 1 FROM swarm_integration_intents WHERE run_id=?1")?
        .exists([run])?
        || store
            .conn
            .prepare("SELECT 1 FROM swarm_verifications WHERE run_id=?1 AND status='running'")?
            .exists([run])?
    {
        bail!("integration or verification already running or requires reconciliation");
    }
    let entries = source::manifest(&common, &commit)?;
    let mut dependency_plan = dependencies::pin(&common, &entries, dependency_request.as_ref())?;
    // Dependency preparation runs before the check's network sandbox.
    if let Some(plan) = &dependency_plan {
        if super::local::is_local_start(&store, run)? {
            dependencies::require_committed_archives(plan)?;
        }
    }
    let operation = fs::canonicalize(paths::data_dir())?
        .join("swarm-native-checks")
        .join(uuid::Uuid::new_v4().simple().to_string());
    let source_path = operation.join("source");
    let scratch = operation.join("scratch");
    let mut runtime = source::runtime(&argv, &cwd, &source_path, &scratch)?;
    if let Some(plan) = &mut dependency_plan {
        dependencies::bind_runtime(plan, &mut runtime)?;
    }
    let sandbox = source::policy(&source_path, &scratch, &runtime)?;
    let now = crate::daemon::now();
    let created = run_state["created_ms"]
        .as_i64()
        .ok_or_else(|| anyhow!("run start time unavailable"))?;
    let run_deadline = created.saturating_add(
        run_state["policy"]["effective"]["deadline_ms"]
            .as_i64()
            .ok_or_else(|| anyhow!("run deadline unavailable"))?,
    );
    let deadline_ms = now.saturating_add(timeout_ms as i64).min(run_deadline);
    if deadline_ms <= now {
        bail!("Swarm deadline elapsed");
    }
    let spec = Spec {
        run: run.into(),
        request: request.clone(),
        generation: p["generation"].as_i64().unwrap(),
        revision: p["revision"].as_i64().unwrap(),
        commit,
        common,
        integration: workspace.into(),
        operation: operation.clone(),
        source: source_path,
        scratch,
        argv,
        cwd,
        timeout_ms,
        deadline_ms,
        entries,
        runtime,
        dependency_request,
        dependencies: dependency_plan,
        sandbox,
    };
    let raw = serde_json::to_string(&spec)?;
    let hash = source::digest(raw.as_bytes());
    // Intent and exact input exist before filesystem/process effects. A crash
    // during preparation is interrupted, never replayed automatically.
    store.conn.execute(
        "INSERT INTO swarm_verifications(run_id,request_id,generation,revision,commit_sha,
        verifier_sha256,status,created_ms,native_spec) VALUES(?1,?2,?3,?4,?5,?6,'running',?7,?8)",
        params![
            run,
            request,
            spec.generation,
            spec.revision,
            spec.commit,
            hash,
            now,
            raw
        ],
    )?;
    let prepared = (|| -> Result<()> {
        paths::ensure_private_dir(operation.parent().unwrap())?;
        fs::create_dir(&operation)?;
        fs::set_permissions(&operation, fs::Permissions::from_mode(0o700))?;
        supervisor::write(&operation.join("spec.json"), &spec)?;
        source::materialize(&spec.common, &spec.source, &spec.entries)?;
        fs::create_dir(&spec.scratch)?;
        fs::set_permissions(&spec.scratch, fs::Permissions::from_mode(0o700))?;
        // Recheck after potentially expensive projection, immediately before
        // supervisor creation. Stop never needs our integration lock.
        if !current(&store.conn, &spec, true)? {
            bail!("verification cancelled before launch");
        }
        let (mut channel, child_channel) = supervisor::socketpair()?;
        let inherited = child_channel.as_raw_fd();
        let mut command = Command::new(&d.exe);
        command
            .arg("swarm-verification-supervisor")
            .arg(child_channel.as_raw_fd().to_string())
            .arg(&operation)
            .arg(&hash)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0);
        unsafe {
            command.pre_exec(move || supervisor::inherit(inherited, true));
        }
        // Persist uncertainty before spawning. A late supervisor without GO
        // exits unstarted; no recovered daemon guesses that it may replay.
        store.conn.execute(
            "UPDATE swarm_verifications SET native_phase='spawn_requested'
            WHERE run_id=?1 AND request_id=?2",
            params![run, request],
        )?;
        let spawned = command.spawn();
        drop(child_channel);
        let mut child = match spawned {
            Ok(child) => child,
            Err(error) => {
                store.conn.execute(
                    "UPDATE swarm_verifications SET native_phase='not_spawned'
                    WHERE run_id=?1 AND request_id=?2",
                    params![run, request],
                )?;
                return Err(error.into());
            }
        };
        let handshake = (|| -> Result<()> {
            let ready = supervisor::read_ready(&channel)?;
            if ready.pid != child.id() || !supervisor::alive(&ready) {
                bail!("verification supervisor identity mismatch");
            }
            store.conn.execute(
                "UPDATE swarm_verifications SET native_supervisor=?3,native_phase='ready'
                WHERE run_id=?1 AND request_id=?2 AND status='running'",
                params![run, request, serde_json::to_string(&ready)?],
            )?;
            let tx = store
                .conn
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            if !current(&tx, &spec, true)? {
                bail!("verification cancelled before GO");
            }
            channel.write_all(b"G")?;
            tx.commit()?;
            Ok(())
        })();
        if let Err(error) = handshake {
            drop(channel);
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Err(error);
        }
        let db_path = paths::db_path();
        let spec = spec.clone();
        std::thread::spawn(move || {
            // Holding this private channel is the parent lease. Daemon death
            // closes it; the supervisor cancels even before restart.
            let mut monitor = || -> Result<()> {
                let mut store = Store::connect_existing(&db_path)?;
                loop {
                    if !current(&store.conn, &spec, true)? {
                        let _ = channel.write_all(b"C");
                    }
                    reconcile_one(&mut store, &spec.run, &spec.request)?;
                    if child.try_wait()?.is_some() {
                        reconcile_one(&mut store, &spec.run, &spec.request)?;
                        return Ok(());
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            };
            let _ = monitor();
            drop(channel);
            let _ = child.wait();
        });
        Ok(())
    })();
    if let Err(error) = prepared {
        // A possibly spawned supervisor remains running until its no-GO or
        // terminal journal settles. Never release unknown process ownership.
        let phase: Option<String> = store.conn.query_row(
            "SELECT native_phase FROM swarm_verifications WHERE run_id=?1 AND request_id=?2",
            params![run, request],
            |r| r.get(0),
        )?;
        if phase.is_none() || phase.as_deref() == Some("not_spawned") {
            store.conn.execute(
                "UPDATE swarm_verifications SET status='interrupted',stderr=?3,finished_ms=?4
                WHERE run_id=?1 AND request_id=?2 AND status='running'",
                params![run, request, error.to_string(), crate::daemon::now()],
            )?;
        }
        return Err(error);
    }
    receipt(&store.conn, run, &request, false)
}

fn receipt(conn: &Connection, run: &str, request: &str, duplicate: bool) -> Result<Value> {
    let (raw, status, exit, stdout, stderr, terminal): (
        String,
        String,
        Option<i32>,
        String,
        String,
        Option<String>,
    ) = conn.query_row(
        "SELECT native_spec,status,exit_code,stdout,stderr,native_receipt FROM swarm_verifications
         WHERE run_id=?1 AND request_id=?2",
        params![run, request],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        },
    )?;
    let spec: Spec = serde_json::from_str(&raw)?;
    let proof = terminal
        .map(|s| serde_json::from_str::<Journal>(&s))
        .transpose()?;
    let unresolved = status == "running" && stderr.starts_with("reconciliation_required:");
    Ok(
        json!({"request_id":request,"status":if unresolved {"reconciliation_required"} else {&status},
        "reconciliation_required":unresolved,"commit":spec.commit,"revision":spec.revision,
        "argv":spec.argv,"cwd":spec.cwd,"timeout_ms":spec.timeout_ms,"exit_code":exit,
        "dependencies":spec.dependencies.as_ref().map(|plan| json!({"npm":plan.npm.iter().map(|p| json!({
            "package_dir":p.package_dir,"package_json_sha256":p.package_json_sha256,
            "package_lock_sha256":p.package_lock_sha256,"tarballs":p.tarballs.len()
        })).collect::<Vec<_>>(),"cargo":plan.cargo.as_ref().map(|cargo| json!({
            "workspaces":cargo.workspaces.iter().map(|w| json!({
                "package_dir":w.package_dir,"manifest_sha256":w.manifest_sha256,"lock_sha256":w.lock_sha256
            })).collect::<Vec<_>>(),"crates":cargo.packages.len()
        }))})),
        "stdout":crate::overseer::bound(&stdout, 8192),"stderr":crate::overseer::bound(&stderr,8192),
        "receipt":proof.map(|j|json!({"spec_sha256":j.spec_sha256,"started":j.started,"reaped":j.reaped,
            "signal":j.signal,"reason":j.reason,"finished_ms":j.finished_ms})),
        "duplicate":duplicate,"limitations":LIMITATIONS}),
    )
}

pub(super) fn state(conn: &Connection, run: &str) -> Result<Value> {
    let request: Option<String> = conn.query_row(
        "SELECT request_id FROM swarm_verifications WHERE run_id=?1 AND native_spec IS NOT NULL ORDER BY id DESC LIMIT 1",
        [run], |r| r.get(0)).optional()?;
    request
        .map(|r| receipt(conn, run, &r, false))
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}

fn reconcile_one(store: &mut Store, run: &str, request: &str) -> Result<()> {
    let row: Option<(String,String,Option<String>,Option<String>)> = store.conn.query_row(
        "SELECT native_spec,verifier_sha256,native_supervisor,native_phase FROM swarm_verifications
         WHERE run_id=?1 AND request_id=?2 AND status='running' AND native_spec IS NOT NULL",
        params![run,request], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
    let Some((raw, hash, identity, phase)) = row else {
        return Ok(());
    };
    let spec: Spec = serde_json::from_str(&raw)?;
    if source::digest(raw.as_bytes()) != hash {
        bail!("verification specification integrity failed");
    }
    let journal = supervisor::read::<Journal>(&spec.operation.join("journal.json"));
    if let Ok(mut journal) = journal {
        if journal.spec_sha256 != hash
            || (journal.started && identity.is_none())
            || identity.as_deref().is_some_and(|s| {
                serde_json::from_str::<supervisor::Identity>(s)
                    .ok()
                    .as_ref()
                    != Some(&journal.supervisor)
            })
        {
            bail!("verification supervisor receipt identity mismatch");
        }
        if !journal.reaped || journal.finished_ms.is_none() {
            if supervisor::alive(&journal.supervisor) {
                return Ok(());
            }
            // Never signal a reused PID/group. A live recorded leader pins its
            // original group; after its identity is gone only absence proves
            // settlement. Detached services are not covered by this contract.
            let settled = match &journal.child {
                Some(child) => {
                    if supervisor::alive(child)
                        && unsafe { libc::getpgid(child.pid as i32) } == child.pid as i32
                    {
                        unsafe {
                            libc::kill(-(child.pid as i32), libc::SIGKILL);
                        }
                    }
                    supervisor::group_empty(child.pid)
                }
                None => true, // Gate could not receive GO without this receipt.
            };
            if !settled {
                store.conn.execute("UPDATE swarm_verifications SET stderr=?3 WHERE run_id=?1 AND request_id=?2 AND status='running'",
                    params![run,request,"reconciliation_required: verification supervisor lost; owned process-group exit unconfirmed (no signal sent to an unmatched/reused identity)"])?;
                return Ok(());
            }
            journal.reaped = true;
            journal.status = "interrupted".into();
            journal.exit_code = None;
            journal.signal = None;
            journal.reason = Some("verification supervisor lost; owned process-group exit confirmed, result unavailable".into());
            journal.finished_ms = Some(crate::daemon::now());
            supervisor::write(&spec.operation.join("journal.json"), &journal)?;
        }
        let valid = current(&store.conn, &spec, true)?
            && source::integrity(&spec.source, &spec.entries).is_ok()
            && source::worktree_clean(&spec.common, &spec.integration, &spec.commit)
                .unwrap_or(false);
        let status = if valid && journal.started {
            journal.status.as_str()
        } else {
            "interrupted"
        };
        if !["passed", "failed", "interrupted"].contains(&status)
            || (status == "passed"
                && (journal.exit_code != Some(0)
                    || journal.signal.is_some()
                    || journal.child.is_none()))
        {
            bail!("invalid verification terminal receipt");
        }
        let reason = journal.reason.as_deref().unwrap_or("");
        let stderr = format!("{}\n{}", journal.stderr, reason);
        store.conn.execute("UPDATE swarm_verifications SET status=?3,exit_code=?4,stdout=?5,stderr=?6,
            native_receipt=?7,finished_ms=?8 WHERE run_id=?1 AND request_id=?2 AND status='running'",
            params![run,request,status,journal.exit_code,journal.stdout,stderr,serde_json::to_string(&journal)?,journal.finished_ms])?;
        super::finalize_control_if_idle(&store.conn, run, crate::daemon::now())?;
    } else if phase.is_none() || phase.as_deref() == Some("not_spawned") {
        // Only recovery calls this for rows whose preparation owner is gone.
        // The caller's integration lock excludes a live preparation.
        store.conn.execute("UPDATE swarm_verifications SET status='interrupted',stderr='verification preparation interrupted',
            finished_ms=?3 WHERE run_id=?1 AND request_id=?2 AND status='running'", params![run,request,crate::daemon::now()])?;
    } else {
        store.conn.execute("UPDATE swarm_verifications SET stderr=?3 WHERE run_id=?1 AND request_id=?2 AND status='running'",
            params![run,request,"reconciliation_required: verification launch was requested but its trusted supervisor journal is unavailable; execution will not be replayed"])?;
    }
    Ok(())
}

pub(crate) fn reconcile(d: &Arc<Daemon>) -> Result<()> {
    let Ok(_serial) = d.swarm_integration_lock.try_lock() else {
        return Ok(());
    };
    let mut store = Store::connect_existing(&paths::db_path())?;
    let rows = {
        let mut statement = store.conn.prepare(
            "SELECT run_id,request_id FROM swarm_verifications
            WHERE status='running' AND native_spec IS NOT NULL",
        )?;
        let rows = statement
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for (run, request) in rows {
        reconcile_one(&mut store, &run, &request)?;
    }
    Ok(())
}

pub(super) fn passed(conn: &Connection, run: &str, revision: i64) -> Result<bool> {
    let row: Option<(String, Option<String>, String, Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT status,native_spec,verifier_sha256,native_receipt,native_supervisor FROM swarm_verifications
         WHERE run_id=?1 ORDER BY id DESC LIMIT 1",
            [run],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()?;
    let Some((status, Some(raw), hash, Some(receipt), Some(identity))) = row else {
        return Ok(false);
    };
    if status != "passed" || source::digest(raw.as_bytes()) != hash {
        return Ok(false);
    }
    let spec: Spec = serde_json::from_str(&raw)?;
    let journal: Journal = serde_json::from_str(&receipt)?;
    let identity: supervisor::Identity = serde_json::from_str(&identity)?;
    Ok(spec.revision == revision
        && journal.spec_sha256 == hash
        && journal.supervisor == identity
        && journal.child.is_some()
        && journal.started
        && journal.reaped
        && journal.finished_ms.is_some()
        && journal.status == "passed"
        && journal.exit_code == Some(0)
        && journal.signal.is_none()
        && current(conn, &spec, true)?
        && source::integrity(&spec.source, &spec.entries).is_ok()
        && source::worktree_clean(&spec.common, &spec.integration, &spec.commit)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_request_rejects_npm_dependency_directory_escape() {
        let request = json!({
            "request_id": "npm-escape",
            "argv": ["npm", "test"],
            "cwd": ".",
            "dependencies": {
                "npm": {"package_dirs": ["../outside"]}
            }
        });
        let error = inputs(&request).expect_err(
            "an escaping dependency directory must be rejected before any verifier process starts",
        );
        assert!(error.to_string().contains("dependency"));
    }

    #[test]
    fn replay_refuses_changed_npm_dependency_input() {
        let locked = dependencies::Request {
            npm: Some(dependencies::NpmRequest { package_dirs: vec![".".into()] }),
            cargo: None,
        };
        let changed = dependencies::Request {
            npm: Some(dependencies::NpmRequest { package_dirs: vec!["packages/other".into()] }),
            cargo: None,
        };
        let argv = vec!["npm".into(), "test".into()];
        assert!(!same_request(&argv, ".", 120_000, Some(&locked), &argv, ".", 120_000, Some(&changed)));
        assert!(same_request(&argv, ".", 120_000, Some(&locked), &argv, ".", 120_000, Some(&locked)));
    }

    #[test]
    fn native_request_rejects_cargo_workspace_escape() {
        let request = json!({
            "request_id": "cargo-escape",
            "argv": ["cargo", "check"],
            "cwd": ".",
            "dependencies": {"cargo": {"package_dirs": ["../outside"]}}
        });
        let error = inputs(&request).expect_err("Cargo workspace roots must remain in committed source");
        assert!(error.to_string().contains("Cargo"));
    }

    #[test]
    fn replay_refuses_changed_cargo_dependency_inputs() {
        let locked = dependencies::Request {
            npm: None,
            cargo: Some(dependencies::CargoRequest {
                package_dirs: vec![".".into()],
                local_crate_archives: vec![],
            }),
        };
        let changed = dependencies::Request {
            npm: None,
            cargo: Some(dependencies::CargoRequest {
                package_dirs: vec!["daemon".into()],
                local_crate_archives: vec![],
            }),
        };
        let argv = vec!["cargo".into(), "check".into()];
        assert!(!same_request(&argv, ".", 120_000, Some(&locked), &argv, ".", 120_000, Some(&changed)));
        assert!(same_request(&argv, ".", 120_000, Some(&locked), &argv, ".", 120_000, Some(&locked)));
    }
}
