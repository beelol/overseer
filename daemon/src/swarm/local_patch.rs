//! Capture a worker's requested changes directly from Git. A small model can
//! name the files without transcribing the diff, including its framing bytes.
use super::{broker, dependency_source, native::Holder};
use crate::{daemon::Daemon, git, paths};
use anyhow::{anyhow, bail, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeSet, path::PathBuf};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    summary: String,
    files: Vec<String>,
}

fn worker_checkout(d: &Daemon, holder: &Holder) -> Result<(PathBuf, String)> {
    let Holder::Worker {
        run,
        job,
        attempt,
        token,
        revision,
    } = holder
    else {
        bail!("only a worker can submit a patch");
    };
    // Resolve identity and source from the admission, never from tool arguments.
    // The ordinary result transaction rechecks the token after the Git work.
    let (root, source) = {
        let store = d.store.lock().unwrap();
        if broker::check_attempt(&store, run, job, attempt, token)? != *revision {
            bail!("assignment changed");
        }
        let source = dependency_source::receipt(&store.conn, attempt)?
            .ok_or_else(|| anyhow!("missing worker source"))?;
        dependency_source::validate(&store.conn, run, job, attempt, &source, false)?;
        let root: String = store.conn.query_row(
            "SELECT w.path FROM swarm_worker_launches l
             JOIN runs r ON r.id=l.overseer_run_id JOIN workspaces w ON w.id=r.workspace_id
             JOIN swarm_runs s ON s.id=l.run_id
             WHERE l.attempt_id=?1 AND r.profile_id=?2 AND w.kind='worktree'
             AND w.removed_ms IS NULL AND s.source_change_permission='isolated'",
            [attempt.as_str(), crate::opencode_bridge::LOCAL_PROFILE],
            |row| row.get(0),
        )?;
        (PathBuf::from(root), source)
    };
    let base = super::required(&source, "commit")?;
    let workspace = root.canonicalize()?;
    if !workspace.starts_with(paths::worktrees_dir().canonicalize()?)
        || workspace != git::toplevel(&workspace)?.canonicalize()?
        || git::common_dir(&workspace)?.to_str() != source["common_dir"].as_str()
        || git::head(&workspace).as_deref() != Some(base)
    {
        bail!("the worker checkout or base changed");
    }
    Ok((workspace, base.to_owned()))
}

/// A finding is text only. Once a worker has made changes, accepting a
/// finding would finish the assignment without delivering any of those edits.
/// Never guess which files the worker intended to include in its patch.
pub(super) fn require_clean_report(d: &Daemon, holder: &Holder) -> Result<()> {
    let (workspace, _) = worker_checkout(d, holder)?;
    if !git::status(&workspace)?.is_clean() {
        bail!("This worktree has changes. Submit your edits with overseer_swarm_patch using summary and files. A finding cannot deliver files.");
    }
    Ok(())
}

pub(super) fn submission(d: &Daemon, holder: &Holder, args: &Value) -> Result<Value> {
    let Request { summary, files } = serde_json::from_value(args.clone())?;
    if summary.trim().is_empty() || !(1..=64).contains(&files.len()) {
        bail!("provide a summary and 1–64 changed files");
    }
    for path in &files {
        if path.len() > 4096
            || path.contains('\0')
            || path
                .split('/')
                .any(|part| matches!(part, "" | "." | ".." | ".git"))
        {
            bail!("name only files relative to your worktree");
        }
    }
    let (workspace, base) = worker_checkout(d, holder)?;
    // The same private-index snapshot as other agent changes includes new,
    // nonignored files and never stages anything in the worker's index.
    let snapshot = git::capture_trees(&workspace, &paths::runtime_dir())?;
    let mut diff = vec![
        "--literal-pathspecs",
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--binary",
        &base,
        &snapshot.worktree_tree,
        "--",
    ];
    diff.extend(files.iter().map(String::as_str));
    let mut names = diff.clone();
    names.splice(2..2, ["--name-only", "-z"]);
    let changed = String::from_utf8(git::git_env(&workspace, &names, &[])?)?;
    let actual: BTreeSet<_> = changed.split_terminator('\0').collect();
    if actual.len() != files.len() || files.iter().any(|path| !actual.contains(path.as_str())) {
        bail!("name each changed file exactly once, without folders or patterns");
    }
    let patch = String::from_utf8(git::git_env(&workspace, &diff, &[])?)?;
    if patch.len() > 256 * 1024 || crate::redact::redact(&patch) != patch {
        bail!("the patch is too large or contains sensitive text");
    }
    Ok(json!({"summary":summary,"evidence":[{"kind":"patch","content":patch}]}))
}
