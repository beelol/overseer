//! Accepted patches are applied in an Overseer-owned worktree, never in the user's checkout.
//! This is a fixture-qualified integration seam; crash reconciliation and combined checks
//! remain explicit prerequisites before any job can be called fully integrated.

use super::{get, required};
use crate::{git, paths, store::Store};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

const IDENTITY: [(&str, &str); 4] = [
    ("GIT_AUTHOR_NAME", "Overseer Integration"),
    ("GIT_AUTHOR_EMAIL", "overseer@localhost"),
    ("GIT_COMMITTER_NAME", "Overseer Integration"),
    ("GIT_COMMITTER_EMAIL", "overseer@localhost"),
];

fn ensure_no_active_commit_hooks(repo: &Path) -> Result<()> {
    if git::git(repo, &["config", "--get", "core.hooksPath"]).is_ok() {
        bail!("configured commit hook path blocks unattended integration");
    }
    let hooks = git::git(
        repo,
        &["rev-parse", "--path-format=absolute", "--git-path", "hooks"],
    )?;
    let path = Path::new(&hooks);
    if !path.exists() {
        return Ok(());
    }
    for entry in std::fs::read_dir(path)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().ends_with(".sample") {
            continue;
        }
        let metadata = entry.metadata()?;
        if metadata.is_file() && metadata.permissions().mode() & 0o111 != 0 {
            bail!("active commit hook blocks unattended integration");
        }
    }
    Ok(())
}

fn expected_tree(workspace: &Path, patch: &str) -> Result<String> {
    let index = git::git(
        workspace,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?;
    let scratch = tempfile::NamedTempFile::new()?;
    std::fs::copy(index, scratch.path())?;
    let scratch_path = scratch
        .path()
        .to_str()
        .ok_or_else(|| anyhow!("non-UTF-8 scratch index"))?;
    let env = [("GIT_INDEX_FILE", scratch_path)];
    git::git_stdin_env(
        workspace,
        &["apply", "--cached", "--check", "-"],
        patch.as_bytes(),
        &env,
    )?;
    git::git_stdin_env(
        workspace,
        &["apply", "--cached", "-"],
        patch.as_bytes(),
        &env,
    )?;
    git::git_env(workspace, &["write-tree"], &env)
        .map(|bytes| String::from_utf8_lossy(&bytes).trim().to_string())
}

fn disputed_integrated_patch(
    conn: &rusqlite::Connection, run: &str, repair_job: Option<&str>,
) -> Result<bool> {
    let unresolved=conn.prepare("WITH RECURSIVE upstream(job_id) AS (
            SELECT DISTINCT job_id FROM swarm_integrated_artifacts WHERE run_id=?1
            UNION
            SELECT dep.value FROM upstream u
            JOIN swarm_jobs j ON j.run_id=?1 AND j.id=u.job_id
            JOIN json_each(j.deps) dep
        )
        SELECT 1 FROM upstream u JOIN swarm_conflicts c ON c.run_id=?1
        WHERE c.status!='resolved' AND (c.left_job_id=u.job_id OR c.right_job_id=u.job_id)")?
        .exists([run])?;
    if unresolved { return Ok(true); }
    let mut stmt=conn.prepare("SELECT DISTINCT i.job_id FROM swarm_integrated_artifacts i
        JOIN swarm_jobs j ON j.run_id=i.run_id AND j.id=i.job_id
        WHERE i.run_id=?1 AND (j.status!='accepted' OR NOT EXISTS (
            SELECT 1 FROM swarm_integrated_artifacts fresh
            JOIN swarm_artifacts a ON a.run_id=fresh.run_id
                AND a.job_id=fresh.job_id AND a.id=fresh.artifact_id
            WHERE fresh.run_id=i.run_id AND fresh.job_id=i.job_id
                AND a.source_revision=j.plan_revision))")?;
    let stale=stmt.query_map([run],|r|r.get::<_,String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if stale.is_empty() { return Ok(false); }
    if let Some(job)=repair_job {
        if stale.iter().any(|id|id==job) {
            let mut stmt=conn.prepare("WITH RECURSIVE upstream(job_id) AS (
                SELECT dep.value FROM swarm_jobs j JOIN json_each(j.deps) dep
                  WHERE j.run_id=?1 AND j.id=?2
                UNION
                SELECT dep.value FROM upstream u
                  JOIN swarm_jobs j ON j.run_id=?1 AND j.id=u.job_id
                  JOIN json_each(j.deps) dep
            ) SELECT job_id FROM upstream")?;
            let upstream=stmt.query_map(params![run,job],|r|r.get::<_,String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if !upstream.iter().any(|id|stale.contains(id)) {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

pub(super) fn ensure_no_disputed_integrated_patch(
    conn: &rusqlite::Connection, run: &str, repair_job: Option<&str>,
) -> Result<()> {
    if disputed_integrated_patch(conn,run,repair_job)? {
        bail!("disputed integrated patch holds this integration branch");
    }
    Ok(())
}

fn acknowledge(
    store: &mut Store,
    run: &str,
    job: &str,
    artifact: &str,
    prior: &str,
    commit: &str,
    generation: i64,
    revision: i64,
) -> Result<()> {
    let now = crate::daemon::now();
    let tx = store.conn.transaction()?;
    let current: (i64, i64, String) = tx.query_row(
        "SELECT generation,revision,status FROM swarm_runs WHERE id=?1",
        [run], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    if current.0 != generation || current.1 != revision
        || !["planning", "running"].contains(&current.2.as_str()) {
        bail!("run cannot integrate after its control state changed");
    }
    let accepted: bool = tx.prepare("SELECT 1 FROM swarm_jobs WHERE run_id=?1 AND id=?2
        AND status='accepted' AND stop_reason IS NULL")?.exists(params![run,job])?;
    if !accepted {
        bail!("job is not accepted after its evidence or control state changed");
    }
    ensure_no_disputed_integrated_patch(&tx,run,Some(job))?;
    let changed = tx.execute(
        "UPDATE swarm_integrations SET current_commit=?2,updated_ms=?3 WHERE run_id=?1 AND current_commit=?4",
        params![run,commit,now,prior],
    )?;
    if changed != 1 {
        bail!("integration revision changed during acknowledgement");
    }
    tx.execute(
        "INSERT INTO swarm_integrated_artifacts(run_id,artifact_id,job_id,commit_sha,created_ms)
         VALUES(?1,?2,?3,?4,?5)",
        params![run, artifact, job, commit, now],
    )?;
    tx.execute(
        "DELETE FROM swarm_integration_intents WHERE run_id=?1 AND artifact_id=?2",
        params![run, artifact],
    )?;
    super::artifacts::release_and_unlock(&tx, run, job, now)?;
    tx.commit().map_err(Into::into)
}

fn ensure_current(store: &Store, run: &str, job: &str, generation: i64, revision: i64) -> Result<()> {
    let current: (i64, i64, String) = store.conn.query_row(
        "SELECT generation,revision,status FROM swarm_runs WHERE id=?1",
        [run], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    if current.0 != generation || current.1 != revision
        || !["planning", "running"].contains(&current.2.as_str()) {
        bail!("run cannot integrate after its control state changed");
    }
    let accepted: bool = store.conn.prepare("SELECT 1 FROM swarm_jobs WHERE run_id=?1 AND id=?2
        AND status='accepted' AND stop_reason IS NULL")?.exists(params![run,job])?;
    if !accepted {
        bail!("job is not accepted after its evidence or control state changed");
    }
    ensure_no_disputed_integrated_patch(&store.conn,run,Some(job))?;
    Ok(())
}

/// Rewind only an unacknowledged integration whose exact private patch effect
/// is known. A conflicting or unfamiliar workspace is left intact for review.
pub fn reconcile_invalidated(store: &mut Store) -> Result<usize> {
    let mut stmt=store.conn.prepare(
        "SELECT i.run_id,i.artifact_id,i.job_id,i.prior_commit,i.expected_tree,
                g.workspace_path,g.current_commit
         FROM swarm_integration_intents i
         JOIN swarm_jobs j ON j.run_id=i.run_id AND j.id=i.job_id
         JOIN swarm_integrations g ON g.run_id=i.run_id
         WHERE (j.status='blocked' AND j.stop_reason='evidence_conflict')
           OR EXISTS (SELECT 1 FROM swarm_integrated_artifacts a
              JOIN swarm_jobs blocked ON blocked.run_id=a.run_id AND blocked.id=a.job_id
              WHERE a.run_id=i.run_id AND blocked.status='blocked'
                AND blocked.stop_reason='evidence_conflict')
         ORDER BY i.created_ms LIMIT 100")?;
    let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,
        r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,
        r.get::<_,String>(5)?,r.get::<_,String>(6)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    if rows.is_empty() { return Ok(0); }
    let private_root=match std::fs::canonicalize(paths::data_dir().join("swarm-integrations")) {
        Ok(path)=>path,
        Err(_)=>return Ok(0),
    };
    let data_root=std::fs::canonicalize(paths::data_dir())?;
    if private_root.parent()!=Some(data_root.as_path()) { return Ok(0); }
    let mut cleared=0;
    for (run,artifact,job,prior,tree,path,current) in rows {
        let result=(|| -> Result<bool> {
            if current!=prior { return Ok(false); }
            let workspace=std::fs::canonicalize(&path)?;
            if workspace==private_root || !workspace.starts_with(&private_root)
                || git::toplevel(&workspace)?!=workspace {
                return Ok(false);
            }
            let head=git::head(&workspace).ok_or_else(||anyhow!("integration workspace has no head"))?;
            let clean=git::git(&workspace,&["status","--porcelain=v1"])?.is_empty();
            if head==prior {
                if !clean && (git::git(&workspace,&["write-tree"])?!=tree
                    || !git::git(&workspace,&["diff","--name-only"])?.is_empty()
                    || !git::git(&workspace,&["ls-files","--others","--exclude-standard"])?.is_empty()) {
                    return Ok(false);
                }
            } else {
                let parents=git::git(&workspace,&["rev-list","--parents","-n","1","HEAD"])?;
                let committed_tree=git::git(&workspace,&["rev-parse","HEAD^{tree}"])?;
                let message=git::git(&workspace,&["log","-1","--format=%s"])?;
                if !clean || parents!=format!("{head} {prior}") || committed_tree!=tree
                    || message!=format!("Integrate Swarm {run} {job} {artifact}") {
                    return Ok(false);
                }
            }
            if head!=prior || !clean {
                git::git(&workspace,&["reset","--hard",&prior])?;
            }
            if git::head(&workspace).as_deref()!=Some(prior.as_str())
                || !git::git(&workspace,&["status","--porcelain=v1"])?.is_empty() {
                return Ok(false);
            }
            let removed=store.conn.execute(
                "DELETE FROM swarm_integration_intents WHERE run_id=?1 AND artifact_id=?2
                   AND job_id=?3 AND prior_commit=?4 AND (
                   EXISTS (SELECT 1 FROM swarm_jobs WHERE run_id=?1 AND id=?3
                    AND status='blocked' AND stop_reason='evidence_conflict') OR
                   EXISTS (SELECT 1 FROM swarm_integrated_artifacts a
                    JOIN swarm_jobs blocked ON blocked.run_id=a.run_id AND blocked.id=a.job_id
                    WHERE a.run_id=?1 AND blocked.status='blocked'
                      AND blocked.stop_reason='evidence_conflict'))",
                params![run,artifact,job,prior])?;
            Ok(removed==1)
        })();
        match result {
            Ok(true)=>cleared+=1,
            Ok(false)=>{},
            Err(error)=>crate::log(&format!("swarm invalidated integration recovery held for {run}: {error}")),
        }
    }
    Ok(cleared)
}

/// The paths a unified diff changes (both sides of a rename).
fn patch_paths(patch: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in patch.lines() {
        let path = line.strip_prefix("+++ b/").or_else(|| line.strip_prefix("--- a/"));
        if let Some(path) = path {
            let path = path.trim_end().to_string();
            if !path.is_empty() && !out.contains(&path) {
                out.push(path);
            }
        }
    }
    out
}

/// A dependency manifest or lockfile: a change to one is shared by every job.
fn dependency_manifest(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    matches!(name, "package.json" | "package-lock.json" | "npm-shrinkwrap.json" | "yarn.lock" | "pnpm-lock.yaml"
        | "bun.lockb" | "Cargo.toml" | "Cargo.lock" | "go.mod" | "go.sum" | "pyproject.toml" | "poetry.lock"
        | "uv.lock" | "Pipfile" | "Pipfile.lock" | "Gemfile" | "Gemfile.lock" | "composer.json" | "composer.lock"
        | "pom.xml" | "build.gradle" | "build.gradle.kts")
        || (name.starts_with("requirements") && name.ends_with(".txt"))
}

/// Shared changes need the director's ownership (S3): a patch may not change a file another
/// live job owns (its planned write claim), nor a dependency manifest unless the director
/// assigned that file to this job. The artifact is kept either way; only integration waits.
fn ensure_director_owned(conn: &rusqlite::Connection, run: &str, job: &str, patch: &str) -> Result<()> {
    ensure_paths_owned(conn, run, job, &patch_paths(patch))
}

fn ensure_paths_owned(conn: &rusqlite::Connection, run: &str, job: &str, paths: &[String]) -> Result<()> {
    let mut stmt = conn.prepare("SELECT id,resource_claims FROM swarm_jobs WHERE run_id=?1
        AND status NOT IN ('superseded','cancelled')")?;
    let jobs = stmt.query_map([run], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut mine = Vec::new();
    let mut others = Vec::new();
    for (id, raw) in jobs {
        let claims: Vec<super::plan::ResourceClaim> = serde_json::from_str(&raw).unwrap_or_default();
        for claim in claims.into_iter().filter(|c| c.mode == "write") {
            if id == job { mine.push(claim.resource) } else { others.push((id.clone(), claim.resource)) }
        }
    }
    for path in paths {
        if mine.iter().any(|owned| crate::claims::overlaps(owned, &path)) {
            continue;
        }
        if let Some((owner, _)) = others.iter().find(|(_, owned)| crate::claims::overlaps(owned, &path)) {
            bail!("patch changes {path}, which job {owner} owns; a shared change needs the director to assign it before it can integrate");
        }
        if dependency_manifest(&path) {
            bail!("patch changes the shared dependency file {path}; a dependency change needs the director to assign that file to this job before it can integrate");
        }
    }
    Ok(())
}

/// Git's resulting tree, rather than patch headers, is authoritative for
/// renames, binary changes and quoted filenames. Both sides of a rename count.
fn ensure_tree_owned(conn: &rusqlite::Connection, run: &str, job: &str,
    workspace: &Path, prior: &str, tree: &str) -> Result<()> {
    let names = git::git_env(workspace,
        &["diff", "--no-ext-diff", "--name-only", "--no-renames", "-z", prior, tree], &[])?;
    let paths = names.split(|byte| *byte == 0).filter(|name| !name.is_empty())
        .map(|name| std::str::from_utf8(name).map(str::to_string))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    ensure_paths_owned(conn, run, job, &paths)
}

pub fn integrate(store: &mut Store, p: &Value) -> Result<Value> {
    let run = required(p, "run_id")?;
    super::owner::require(store,run,p)?;
    let job = required(p, "job_id")?;
    let artifact = required(p, "artifact_id")?;
    let repo = Path::new(required(p, "repo")?);
    let requested_base = required(p, "base_revision")?;
    let generation = p["generation"]
        .as_i64()
        .ok_or_else(|| anyhow!("missing generation"))?;
    let revision = p["revision"]
        .as_i64()
        .ok_or_else(|| anyhow!("missing revision"))?;
    let current = get(store, run)?;
    if current["generation"] != generation {
        bail!("stale director generation");
    }
    if current["revision"] != revision {
        bail!("stale plan revision");
    }
    if ["stopping", "stopped", "stalled"].contains(&current["status"].as_str().unwrap_or("")) {
        bail!("run cannot integrate in this state");
    }
    if current["source_change_permission"] != "isolated" {
        bail!("source changes are not permitted for this run");
    }
    ensure_no_disputed_integrated_patch(&store.conn,run,Some(job))?;
    let root = git::toplevel(repo)?;
    if root != std::fs::canonicalize(repo)? {
        bail!("integration repo must be its root");
    }
    ensure_no_active_commit_hooks(&root)?;
    let base =
        git::rev_parse(&root, requested_base).ok_or_else(|| anyhow!("invalid base revision"))?;
    if base != requested_base {
        bail!("base revision must be a pinned commit SHA");
    }
    let (job_status, job_revision): (String, i64) = store
        .conn
        .query_row(
            "SELECT status,plan_revision FROM swarm_jobs WHERE run_id=?1 AND id=?2",
            params![run, job],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| anyhow!("unknown job"))?;
    // An unrelated plan edit advances the run revision but leaves an accepted
    // job's plan revision intact. Its evidence remains valid only at that job
    // revision; the caller must still hold the current run revision above.
    if job_status != "accepted" || job_revision > revision {
        bail!("job is not accepted at its retained revision");
    }
    let (attempt, source_revision, kind, content, digest): (String, i64, String, String, String) =
        store
            .conn
            .query_row(
                "SELECT attempt_id,source_revision,kind,content,sha256 FROM swarm_artifacts
         WHERE run_id=?1 AND job_id=?2 AND id=?3",
                params![run, job, artifact],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?
            .ok_or_else(|| anyhow!("missing patch artifact"))?;
    if source_revision != job_revision || kind != "patch" {
        bail!("stale or non-patch artifact");
    }
    if format!("{:x}", Sha256::digest(content.as_bytes())) != digest {
        bail!("artifact integrity check failed");
    }
    let finished: bool = store.conn.prepare(
        "SELECT 1 FROM swarm_attempts WHERE id=?1 AND run_id=?2 AND job_id=?3 AND revision=?4 AND status='finished'"
    )?.exists(params![attempt,run,job,job_revision])?;
    if !finished {
        bail!("worker exit is not confirmed");
    }
    let accepted = store.conn.prepare(
        "SELECT evidence FROM swarm_decisions WHERE run_id=?1 AND job_id=?2 AND attempt_id=?3 AND decision='accept'"
    )?.query_map(params![run,job,attempt], |r| r.get::<_,String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?.into_iter().any(|raw| {
            serde_json::from_str::<Vec<String>>(&raw).ok()
                .is_some_and(|ids| ids.iter().any(|id| id == artifact))
        });
    if !accepted {
        bail!("patch artifact was not accepted as evidence");
    }
    let uncertain: i64 = store.conn.query_row(
        "SELECT COUNT(*) FROM swarm_effects WHERE run_id=?1 AND job_id=?2 AND outcome='unknown'",
        params![run, job],
        |r| r.get(0),
    )?;
    if uncertain > 0 {
        bail!("unreconciled side effect blocks integration");
    }
    ensure_director_owned(&store.conn, run, job, &content)?;
    let duplicate: Option<String> = store
        .conn
        .query_row(
            "SELECT commit_sha FROM swarm_integrated_artifacts WHERE run_id=?1 AND artifact_id=?2",
            params![run, artifact],
            |r| r.get(0),
        )
        .optional()?;
    let pending_intent: bool = store
        .conn
        .prepare("SELECT 1 FROM swarm_integration_intents WHERE run_id=?1")?
        .exists([run])?;
    if duplicate.is_none() && !pending_intent && git::head(&root).as_deref() != Some(base.as_str())
    {
        bail!("source commit changed since the patch base was pinned");
    }
    let existing: Option<(String,String,String,String,String)> = store.conn.query_row(
        "SELECT repo_root,base_commit,workspace_path,branch,current_commit FROM swarm_integrations WHERE run_id=?1",
        params![run], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).optional()?;
    let root_str = root
        .to_str()
        .ok_or_else(|| anyhow!("non-UTF-8 repository path"))?;
    let (workspace, branch, prior_commit) = if let Some((
        saved_root,
        saved_base,
        path,
        branch,
        commit,
    )) = existing
    {
        if saved_root != root_str || saved_base != base {
            bail!("integration source or base changed");
        }
        (std::path::PathBuf::from(path), branch, commit)
    } else {
        let parent = paths::data_dir().join("swarm-integrations");
        paths::ensure_private_dir(&parent)?;
        let (path, branch) =
            git::worktree_add(&root, &parent, &format!("integration-{run}"), &base)?;
        let now = crate::daemon::now();
        store.conn.execute(
            "INSERT INTO swarm_integrations(run_id,repo_root,base_commit,workspace_path,branch,current_commit,created_ms,updated_ms)
             VALUES(?1,?2,?3,?4,?5,?3,?6,?6)",
            params![run,root_str,base,path.to_string_lossy(),branch,now],
        )?;
        (path, branch, base.clone())
    };
    let actual_head =
        git::head(&workspace).ok_or_else(|| anyhow!("integration workspace is missing"))?;
    let intent: Option<(String,String,String,String,String)> = store.conn.query_row(
        "SELECT artifact_id,job_id,prior_commit,expected_tree,artifact_sha256 FROM swarm_integration_intents WHERE run_id=?1",
        [run], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).optional()?;
    if intent.as_ref().is_some_and(
        |(saved_artifact, saved_job, saved_prior, _, saved_digest)| {
            saved_artifact != artifact
                || saved_job != job
                || saved_prior != &prior_commit
                || saved_digest != &digest
        },
    ) {
        bail!("another integration intent requires reconciliation");
    }
    let clean = git::git(&workspace, &["status", "--porcelain=v1"])?.is_empty();
    if intent.is_none() && (actual_head != prior_commit || !clean) {
        bail!("integration workspace requires reconciliation");
    }
    if let Some(commit) = duplicate {
        if intent.is_some() {
            bail!("integration intent requires reconciliation");
        }
        return Ok(
            json!({"status":"integrated","duplicate":true,"commit":commit,
            "workspace_path":workspace,"branch":branch}),
        );
    }
    if content.trim().is_empty() {
        bail!("empty patch artifact");
    }
    let message = format!("Integrate Swarm {run} {job} {artifact}");
    if let Some((_, _, _, tree, _)) = &intent {
        ensure_tree_owned(&store.conn, run, job, &workspace, &prior_commit, tree)?;
        if actual_head != prior_commit {
            let parents = git::git(&workspace, &["rev-list", "--parents", "-n", "1", "HEAD"])?;
            let committed_tree = git::git(&workspace, &["rev-parse", "HEAD^{tree}"])?;
            let committed_message = git::git(&workspace, &["log", "-1", "--format=%s"])?;
            if !clean
                || parents != format!("{actual_head} {prior_commit}")
                || &committed_tree != tree
                || committed_message != message
            {
                bail!("integration workspace requires reconciliation");
            }
            acknowledge(store, run, job, artifact, &prior_commit, &actual_head, generation, revision)?;
            return Ok(
                json!({"status":"integrated","duplicate":false,"recovered":true,
                "commit":actual_head,"workspace_path":workspace,"branch":branch}),
            );
        }
        if !clean {
            let staged_tree = git::git(&workspace, &["write-tree"])?;
            let unstaged = git::git(&workspace, &["diff", "--name-only"])?;
            let untracked = git::git(&workspace, &["ls-files", "--others", "--exclude-standard"])?;
            if staged_tree != *tree || !unstaged.is_empty() || !untracked.is_empty() {
                bail!("integration workspace requires reconciliation");
            }
        }
    } else {
        let tree = expected_tree(&workspace, &content)?;
        ensure_tree_owned(&store.conn, run, job, &workspace, &prior_commit, &tree)?;
        store.conn.execute(
            "INSERT INTO swarm_integration_intents(run_id,artifact_id,job_id,prior_commit,expected_tree,artifact_sha256,created_ms)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![run,artifact,job,prior_commit,tree,digest,crate::daemon::now()],
        )?;
    }
    if clean {
        git::git_stdin(
            &workspace,
            &["apply", "--index", "--check", "-"],
            content.as_bytes(),
        )?;
        git::git_stdin(&workspace, &["apply", "--index", "-"], content.as_bytes())?;
    }
    let expected: String = store.conn.query_row(
        "SELECT expected_tree FROM swarm_integration_intents WHERE run_id=?1",
        [run],
        |r| r.get(0),
    )?;
    if git::git(&workspace, &["write-tree"])? != expected
        || !git::git(&workspace, &["diff", "--name-only"])?.is_empty()
        || !git::git(&workspace, &["ls-files", "--others", "--exclude-standard"])?.is_empty()
    {
        bail!("integration workspace changed before commit");
    }
    if p["fixture_fault"] == "after_apply" {
        bail!("fixture interruption after patch apply");
    }
    // Test builds only: hold the integration just before its commit, so a test can act while it is
    // in flight (stop it, open a conflict) however slow the machine is. The integration writes
    // `<gate>.waiting` when it arrives and goes on once the test creates `<gate>`.
    if let Some(gate) = p.get("fixture_gate_before_commit") {
        if !crate::test_hooks::ENABLED { bail!("the fixture integration gate is for test builds only"); }
        let gate = std::path::PathBuf::from(gate.as_str().ok_or_else(|| anyhow!("invalid fixture integration gate"))?);
        std::fs::write(gate.with_extension("waiting"), b"waiting")?;
        // A hang guard only: the test releases the gate as soon as it has acted.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
        while !gate.exists() {
            if std::time::Instant::now() >= deadline { bail!("the fixture integration gate was not released"); }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    ensure_current(store, run, job, generation, revision)?;
    ensure_no_active_commit_hooks(&root)?;
    git::git_env(&workspace, &["commit", "-m", &message], &IDENTITY)?;
    let commit = git::head(&workspace).ok_or_else(|| anyhow!("integration commit missing"))?;
    if git::git(&workspace, &["rev-parse", "HEAD^{tree}"])? != expected
        || git::git(&workspace, &["rev-list", "--parents", "-n", "1", "HEAD"])?
            != format!("{commit} {prior_commit}")
        || !git::git(&workspace, &["status", "--porcelain=v1"])?.is_empty()
    {
        bail!("integration commit differs from accepted patch");
    }
    if p["fixture_fault"] == "after_commit" {
        bail!("fixture interruption after Git commit");
    }
    acknowledge(store, run, job, artifact, &prior_commit, &commit, generation, revision)?;
    Ok(
        json!({"status":"integrated","duplicate":false,"commit":commit,
        "workspace_path":workspace,"branch":branch}),
    )
}
