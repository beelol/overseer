//! A worker's source is an immutable, acknowledged commit, not a moving branch.
//! The original repository approval stays frozen. Integrated patches are also
//! context: every included artifact must remain visible to this exact consumer.
use super::{artifacts, context, required};
use crate::git;
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::BTreeSet, path::Path};

fn dependencies(conn: &Connection, run: &str, job: &str) -> Result<Vec<String>> {
    let raw: String = conn.query_row(
        "SELECT deps FROM swarm_jobs WHERE run_id=?1 AND id=?2",
        params![run, job], |r| r.get(0))?;
    Ok(serde_json::from_str(&raw)?)
}

fn required_patches(conn: &Connection, run: &str, job: &str) -> Result<Vec<String>> {
    // A decision records the run revision at review time, not the producing
    // job's revision. An unrelated replan may advance the former only.
    for dep in dependencies(conn, run, job)? {
        let current: bool = conn.prepare(
            "SELECT 1 FROM swarm_jobs j JOIN swarm_decisions d
               ON d.run_id=j.run_id AND d.job_id=j.id
             JOIN swarm_attempts a ON a.id=d.attempt_id AND a.run_id=d.run_id AND a.job_id=d.job_id
             WHERE j.run_id=?1 AND j.id=?2 AND j.status='accepted' AND j.stop_reason IS NULL
               AND a.revision=j.plan_revision AND d.decision='accept'
               AND d.id=(SELECT MAX(latest.id) FROM swarm_decisions latest
                         WHERE latest.run_id=j.run_id AND latest.job_id=j.id)
               AND NOT EXISTS (SELECT 1 FROM swarm_messages later
                   WHERE later.run_id=d.run_id AND later.job_id=d.job_id
                     AND later.attempt_id=d.attempt_id AND later.kind IN ('result','submit')
                     AND later.seq>d.reviewed_message_seq)")?.exists(params![run,dep])?;
        if !current {
            bail!("dependency {dep} has no current accepted review");
        }
    }
    let mut stmt = conn.prepare(
        "SELECT DISTINCT a.id FROM swarm_jobs consumer JOIN json_each(consumer.deps) dep
         JOIN swarm_artifacts a ON a.run_id=consumer.run_id AND a.job_id=dep.value
         JOIN swarm_jobs source ON source.run_id=a.run_id AND source.id=a.job_id
         JOIN swarm_attempts producer ON producer.id=a.attempt_id
           AND producer.run_id=a.run_id AND producer.job_id=a.job_id AND producer.revision=a.source_revision
         JOIN swarm_decisions d ON d.run_id=a.run_id AND d.job_id=a.job_id
           AND d.attempt_id=a.attempt_id
         JOIN json_each(d.evidence) evidence ON evidence.value=a.id
         WHERE consumer.run_id=?1 AND consumer.id=?2 AND a.kind='patch'
           AND source.plan_revision=a.source_revision AND d.decision='accept'
           AND d.id=(SELECT MAX(latest.id) FROM swarm_decisions latest
                     WHERE latest.run_id=a.run_id AND latest.job_id=a.job_id)
         ORDER BY a.id")?;
    let rows = stmt.query_map(params![run, job], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(rows)
}

/// Called inside the launch-intent transaction. Even a permission-blocked
/// launch keeps this receipt, so a later explicit grant cannot change its base.
pub(super) fn select(conn: &Connection, run: &str, job: &str, repo: &str,
    base: Option<&str>) -> Result<Value> {
    let common = base.map(|_| git::common_dir(Path::new(repo)))
        .transpose()?.map(|p| p.to_string_lossy().into_owned());
    let mut source = json!({"repository":repo,"common_dir":common,
        "base_commit":base,"commit":base,"artifacts":[]});
    if required_patches(conn, run, job)?.is_empty() {
        return Ok(source);
    }
    let state: Option<(String, String, String)> = conn.query_row(
        "SELECT repo_root,base_commit,current_commit FROM swarm_integrations WHERE run_id=?1",
        [run], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
    let (root, integrated_base, commit) = state
        .ok_or_else(|| anyhow!("dependency source is waiting for acknowledged patch integration"))?;
    if base != Some(integrated_base.as_str())
        || git::common_dir(Path::new(&root))?.to_str() != source["common_dir"].as_str() {
        bail!("dependency integration does not match the approved repository and base");
    }
    let mut stmt = conn.prepare(
        "SELECT i.artifact_id,i.job_id,i.commit_sha,a.source_revision,a.sha256
         FROM swarm_integrated_artifacts i JOIN swarm_artifacts a
           ON a.run_id=i.run_id AND a.id=i.artifact_id
         WHERE i.run_id=?1 ORDER BY i.artifact_id")?;
    let included = stmt.query_map([run], |r| Ok(json!({
        "id":r.get::<_,String>(0)?, "job_id":r.get::<_,String>(1)?,
        "commit":r.get::<_,String>(2)?, "revision":r.get::<_,i64>(3)?,
        "sha256":r.get::<_,String>(4)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    source["commit"] = json!(commit);
    source["artifacts"] = json!(included);
    Ok(source)
}

pub(super) fn receipt(conn: &Connection, attempt: &str) -> Result<Option<Value>> {
    let raw: Option<String> = conn.query_row(
        "SELECT source_binding FROM swarm_worker_launches WHERE attempt_id=?1",
        [attempt], |r| r.get(0)).optional()?.flatten();
    Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
}

pub(super) fn validate(conn: &Connection, run: &str, job: &str, attempt: &str,
    source: &Value, launching: bool) -> Result<()> {
    let (target, attempt_revision, job_revision, attempt_status, job_status, run_status,
        allowed, scope, permission, deadline): (String,i64,i64,String,String,String,String,Option<String>,String,Option<i64>)
        = conn.query_row(
        "SELECT s.target_id,a.revision,j.plan_revision,a.status,j.status,r.status,
                r.allowed_targets,r.repository_scope,r.source_change_permission,j.deadline_at_ms
         FROM swarm_admissions s JOIN swarm_attempts a ON a.id=s.attempt_id
         JOIN swarm_jobs j ON j.run_id=s.run_id AND j.id=s.job_id
         JOIN swarm_runs r ON r.id=s.run_id
         WHERE s.attempt_id=?1 AND s.run_id=?2 AND s.job_id=?3",
        params![attempt,run,job], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,
            r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?,r.get(9)?)))?;
    if attempt_revision != job_revision {
        bail!("dependency source belongs to a stale assignment");
    }
    if launching && (attempt_status != "registered"
        || !matches!(job_status.as_str(), "reserved" | "launching" | "running")
        || !matches!(run_status.as_str(), "planning" | "running")
        || deadline.is_some_and(|at| at <= crate::daemon::now())) {
        bail!("dependency source no longer has an active launch authority");
    }
    if !serde_json::from_str::<Vec<String>>(&allowed)?.iter().any(|id| id == &target) {
        bail!("dependency source destination is no longer allowed");
    }
    for dep in dependencies(conn, run, job)? {
        if !artifacts::dep_satisfied(conn, run, &dep)? {
            bail!("dependency source is waiting for accepted, integrated dependency {dep}");
        }
    }
    let repo = Path::new(required(source, "repository")?);
    let included = source["artifacts"].as_array()
        .ok_or_else(|| anyhow!("dependency source receipt has no artifact provenance"))?;
    let ids = included.iter().map(|a| required(a, "id").map(str::to_string))
        .collect::<Result<BTreeSet<_>>>()?;
    for patch in required_patches(conn, run, job)? {
        if !ids.contains(&patch) {
            bail!("pinned dependency source does not include current accepted patch {patch}; replan this job");
        }
    }
    if let Some(raw) = scope {
        let scopes: Vec<Value> = serde_json::from_str(&raw)?;
        let common = git::common_dir(repo)?;
        if common.to_str() != source["common_dir"].as_str()
            || !scopes.iter().any(|s| s["common_dir"] == source["common_dir"]
                && s["source_commit"] == source["base_commit"]) {
            bail!("dependency source is outside the frozen repository approval");
        }
        let base = required(source, "base_commit")?;
        let commit = required(source, "commit")?;
        if launching && git::rev_parse(repo, "HEAD").as_deref() != Some(base) {
            bail!("repository source revision changed since Swarm approval");
        }
        if git::rev_parse(repo, commit).as_deref() != Some(commit) {
            bail!("pinned dependency source commit is unavailable");
        }
        if !included.is_empty() {
            if scopes.len() != 1 {
                bail!("dependency source requires exactly one approved repository");
            }
            if permission != "isolated" {
                bail!("integrated dependency source requires isolated source permission");
            }
            super::integration::ensure_no_disputed_integrated_patch(conn, run, None)?;
            let (recorded_base, current): (String,String) = conn.query_row(
                "SELECT base_commit,current_commit FROM swarm_integrations WHERE run_id=?1",
                [run], |r| Ok((r.get(0)?,r.get(1)?)))?;
            if recorded_base != base
                || git::git(repo, &["merge-base","--is-ancestor",base,commit]).is_err()
                || git::git(repo, &["merge-base","--is-ancestor",commit,&current]).is_err() {
                bail!("dependency source is not an acknowledged integration ancestor");
            }
            let actual = git::git(repo, &["rev-list", &format!("{base}..{commit}")])?
                .lines().map(str::to_string).collect::<BTreeSet<_>>();
            let recorded = included.iter().map(|a| required(a,"commit").map(str::to_string))
                .collect::<Result<BTreeSet<_>>>()?;
            if actual != recorded {
                bail!("dependency source contains commits without accepted artifact provenance");
            }
        } else if commit != base {
            bail!("dependency source changed without artifact provenance");
        }
    } else if !included.is_empty() {
        bail!("integrated dependency source requires a frozen repository approval");
    }
    for artifact in included {
        let id = required(artifact, "id")?;
        let dep = required(artifact, "job_id")?;
        // Reuse the exact context boundary, including direct-dependency scope,
        // review freshness, content integrity, destination grants and revocation.
        let visible = context::visible_artifact(conn, run, job, &target, id)
            .map_err(|_| anyhow!("dependency source patch {id} from job {dep} is unavailable to destination {target}; use swarm_grant_artifact for an accepted direct dependency, or replan unsupported cumulative context"))?;
        if visible.0 != dep || visible.1 != "patch" || Some(visible.3.as_str()) != artifact["sha256"].as_str()
            || Some(visible.4) != artifact["revision"].as_i64() {
            bail!("dependency source artifact {id} changed since the launch was pinned");
        }
        let acknowledged = conn.prepare(
            "SELECT 1 FROM swarm_integrated_artifacts WHERE run_id=?1 AND artifact_id=?2
               AND job_id=?3 AND commit_sha=?4")?
            .exists(params![run,id,dep,required(artifact,"commit")?])?;
        if !acknowledged {
            bail!("dependency source artifact {id} is no longer acknowledged");
        }
    }
    Ok(())
}

/// Called in the task-binding / spawn transaction, after worktree creation.
pub(crate) fn validate_launch(conn: &Connection, attempt: &str,
    fork_commit: Option<&str>) -> Result<()> {
    let Some(source) = receipt(conn, attempt)? else { return Ok(()); };
    let (run,job): (String,String) = conn.query_row(
        "SELECT run_id,job_id FROM swarm_worker_launches WHERE attempt_id=?1",
        [attempt], |r| Ok((r.get(0)?,r.get(1)?)))?;
    validate(conn, &run, &job, attempt, &source, true)?;
    if source["commit"].as_str().is_some() && source["commit"].as_str() != fork_commit {
        bail!("worker worktree does not match its pinned dependency source");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    struct Fixture {
        _dir: tempfile::TempDir,
        conn: Connection,
        repo: String,
        base: String,
        commit: String,
        source: Value,
        scope: String,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git::git(root, &["init","-q"]).unwrap();
        git::git(root, &["config","user.name","Fixture"]).unwrap();
        git::git(root, &["config","user.email","fixture@localhost"]).unwrap();
        git::git(root, &["config","commit.gpgsign","false"]).unwrap();
        std::fs::write(root.join("contract"), "old\n").unwrap();
        git::git(root, &["add","."]).unwrap();
        git::git(root, &["commit","-qm","base"]).unwrap();
        let base = git::rev_parse(root,"HEAD").unwrap();
        std::fs::write(root.join("contract"), "new\n").unwrap();
        let patch = format!("{}\n", git::git(root, &["diff"]).unwrap());
        git::git(root, &["commit","-qam","accepted patch"]).unwrap();
        let commit = git::rev_parse(root,"HEAD").unwrap();
        git::git(root, &["checkout","-q","--detach",&base]).unwrap();
        let repo = root.to_string_lossy().into_owned();
        let common = git::common_dir(root).unwrap();
        let scope = json!([{"repo_root":repo,"common_dir":common,"source_commit":base}]).to_string();
        // Worker launches reference ordinary runs too, so use the complete
        // production schema rather than migrating only the Swarm tables.
        let conn = crate::store::Store::open(Path::new(":memory:")).unwrap().conn;
        conn.execute(
            "INSERT INTO swarm_runs(id,category,category_key,objective,repository_scope,
                source_change_permission,status,generation,revision,allowed_targets,policy,created_ms,updated_ms)
             VALUES('run','Source','source','Use a dependency',?1,'isolated','running',1,1,'[\"target\"]','{}',1,1)",
            [&scope]).unwrap();
        conn.execute_batch(
            "INSERT INTO swarm_jobs(run_id,id,plan_revision,title,acceptance,deps,status,created_ms,updated_ms)
             VALUES('run','a',1,'A','patch','[]','accepted',1,1),
                   ('run','b',1,'B','use A','[\"a\"]','reserved',1,1);
             INSERT INTO swarm_attempts(id,run_id,job_id,revision,token_sha256,status,created_ms)
             VALUES('producer','run','a',1,'hash','finished',1),('consumer','run','b',1,'hash','registered',1);
             INSERT INTO swarm_admissions(run_id,request_id,request_sha256,job_id,attempt_id,target_id,created_ms)
             VALUES('run','producer','digest','a','producer','target',1),
                   ('run','consumer','digest','b','consumer','target',1);
             INSERT INTO swarm_decisions(run_id,job_id,attempt_id,revision,decision,evidence,created_ms)
             VALUES('run','a','producer',1,'accept','[\"patch\"]',1);").unwrap();
        conn.execute(
            "INSERT INTO swarm_artifacts(id,run_id,job_id,attempt_id,source_revision,kind,content,sha256,created_ms)
             VALUES('patch','run','a','producer',1,'patch',?1,?2,1)",
            params![patch,format!("{:x}",Sha256::digest(patch.as_bytes()))]).unwrap();
        conn.execute("INSERT INTO swarm_integrations
            (run_id,repo_root,base_commit,workspace_path,branch,current_commit,created_ms,updated_ms)
            VALUES('run',?1,?2,?1,'integration',?3,1,1)", params![repo,base,commit]).unwrap();
        conn.execute("INSERT INTO swarm_integrated_artifacts(run_id,artifact_id,job_id,commit_sha,created_ms)
            VALUES('run','patch','a',?1,1)", [&commit]).unwrap();
        let source = select(&conn,"run","b",&repo,Some(&base)).unwrap();
        conn.execute("INSERT INTO swarm_worker_launches
            (attempt_id,run_id,job_id,request_sha256,created_ms,launch_phase,source_binding)
            VALUES('consumer','run','b','digest',1,'reserved',?1)", [source.to_string()]).unwrap();
        Fixture { _dir:dir,conn,repo,base,commit,source,scope }
    }

    #[test]
    fn pinned_source_rechecks_actual_fork_revision_control_and_revocation_before_spawn() {
        let f = fixture();
        validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap();
        assert!(validate_launch(&f.conn,"consumer",Some(&f.base)).unwrap_err().to_string().contains("worktree"));
        for (change, restore, expected) in [
            ("UPDATE swarm_jobs SET plan_revision=2 WHERE id='b'",
             "UPDATE swarm_jobs SET plan_revision=1 WHERE id='b'", "stale assignment"),
            ("UPDATE swarm_runs SET status='stopping'", "UPDATE swarm_runs SET status='running'", "launch authority"),
            ("UPDATE swarm_jobs SET deadline_at_ms=1 WHERE id='b'",
             "UPDATE swarm_jobs SET deadline_at_ms=NULL WHERE id='b'", "launch authority"),
            ("UPDATE swarm_jobs SET status='blocked' WHERE id='a'",
             "UPDATE swarm_jobs SET status='accepted' WHERE id='a'", "waiting for accepted"),
            ("UPDATE swarm_runs SET allowed_targets='[]'",
             "UPDATE swarm_runs SET allowed_targets='[\"target\"]'", "no longer allowed"),
            ("UPDATE swarm_runs SET source_change_permission='none'",
             "UPDATE swarm_runs SET source_change_permission='isolated'", "isolated source permission"),
        ] {
            f.conn.execute_batch(change).unwrap();
            let error = validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap_err().to_string();
            assert!(error.contains(expected), "{error}");
            f.conn.execute_batch(restore).unwrap();
        }
        f.conn.execute_batch("INSERT INTO swarm_artifact_revocations(run_id,artifact_id,target_id,created_ms)
            VALUES('run','patch','target',1);").unwrap();
        assert!(validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap_err().to_string().contains("unavailable"));
    }

    #[test]
    fn pinned_source_rejects_ambiguous_scope_and_unacknowledged_commit() {
        let f = fixture();
        let scopes: Vec<Value> = serde_json::from_str(&f.scope).unwrap();
        f.conn.execute("UPDATE swarm_runs SET repository_scope=?1",
            [json!([scopes[0],scopes[0]]).to_string()]).unwrap();
        assert!(validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap_err().to_string().contains("exactly one"));
        f.conn.execute("UPDATE swarm_runs SET repository_scope=?1", [&f.scope]).unwrap();
        let mut forged = f.source.clone();
        forged["common_dir"] = json!("/unapproved/.git");
        assert!(validate(&f.conn,"run","b","consumer",&forged,true).unwrap_err().to_string().contains("frozen"));
        // A real commit after the acknowledged one has no corresponding receipt.
        let root = Path::new(&f.repo);
        git::git(root, &["checkout","-q","--detach",&f.commit]).unwrap();
        std::fs::write(root.join("unaccepted"),"extra\n").unwrap();
        git::git(root, &["add","."]).unwrap();
        git::git(root, &["commit","-qm","unacknowledged"]).unwrap();
        let extra = git::rev_parse(root,"HEAD").unwrap();
        // A read-only duplicate/brief still refers to its existing immutable
        // source after owner HEAD moves; a fresh process must not launch.
        validate(&f.conn,"run","b","consumer",&f.source,false).unwrap();
        assert!(validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap_err().to_string().contains("source revision changed"));
        git::git(root, &["checkout","-q","--detach",&f.base]).unwrap();
        assert_eq!(select(&f.conn,"run","b",&f.repo,Some(&f.base)).unwrap(), f.source);
        forged = f.source.clone();
        forged["commit"] = json!(extra);
        assert!(validate(&f.conn,"run","b","consumer",&forged,true).unwrap_err().to_string().contains("acknowledged"));
        // Even a corrupted current-commit pointer cannot authorize extra code.
        f.conn.execute("UPDATE swarm_integrations SET current_commit=?1", [&extra]).unwrap();
        assert!(validate(&f.conn,"run","b","consumer",&forged,true).unwrap_err().to_string().contains("without accepted artifact"));
        validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap();
    }

    #[test]
    fn accepted_source_uses_job_revision_but_requires_the_latest_fresh_review() {
        let f = fixture();
        f.conn.execute_batch("UPDATE swarm_runs SET revision=2;
            UPDATE swarm_decisions SET revision=2;").unwrap();
        assert_eq!(select(&f.conn,"run","b",&f.repo,Some(&f.base)).unwrap(), f.source);
        validate_launch(&f.conn,"consumer",Some(&f.commit)).unwrap();
        for change in [
            "INSERT INTO swarm_decisions(run_id,job_id,attempt_id,revision,decision,evidence,created_ms)
             VALUES('run','a','producer',2,'reject','[\"patch\"]',2)",
            "INSERT INTO swarm_messages(run_id,message_id,job_id,attempt_id,sender,recipient,kind,
                revision,payload,phase,created_ms,updated_ms)
             VALUES('run','later','a','producer','producer','director','result',1,'{}','queued',2,2)",
            "UPDATE swarm_jobs SET status='blocked',stop_reason='evidence_conflict' WHERE id='a'",
            "UPDATE swarm_jobs SET plan_revision=2 WHERE id='a'",
        ] {
            let tx = f.conn.unchecked_transaction().unwrap();
            tx.execute_batch(change).unwrap();
            assert!(select(&tx,"run","b",&f.repo,Some(&f.base)).is_err(), "{change}");
            assert!(validate(&tx,"run","b","consumer",&f.source,false).is_err(), "{change}");
            tx.rollback().unwrap();
        }
    }
}
