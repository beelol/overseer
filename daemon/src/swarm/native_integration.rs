//! Native directors may integrate accepted evidence only into their frozen
//! repository scope. The existing engine owns the intent, commit and replay.
use super::{get, required};
use crate::{daemon::Daemon, git, paths, store::Store};
use anyhow::{anyhow, bail, Result};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};

pub(super) fn integrate(d: &Arc<Daemon>, auth: &Value) -> Result<Value> {
    let _serial = d.swarm_integration_lock.lock().unwrap();
    // Git operations must not hold the shared store lock: Stop remains usable.
    let mut store = Store::connect_existing(&paths::db_path())?;
    let run = required(auth, "run_id")?;
    super::super::owner::require(&store, run, auth)?;
    let current = get(&store, run)?;
    if current["generation"] != auth["generation"] || current["revision"] != auth["revision"] {
        bail!("stale integration generation or revision");
    }
    if !matches!(current["status"].as_str(), Some("planning" | "running")) {
        bail!("run cannot integrate in this state");
    }
    let repositories = current["repositories"].as_array()
        .filter(|rows| rows.len() == 1)
        .ok_or_else(|| anyhow!("native integration requires exactly one approved repository"))?;
    let scope = &repositories[0];
    let root = Path::new(required(scope, "repo_root")?);
    let common = git::common_dir(root)?;
    if common.to_str() != scope["common_dir"].as_str() {
        bail!("approved repository identity changed");
    }
    let mut params = auth.clone();
    params["repo"] = scope["repo_root"].clone();
    params["base_revision"] = scope["source_commit"].clone();
    // Do not reject moved source HEAD before the engine has reconciled an
    // existing intent or duplicate. A fresh integration checks its pinned base.
    super::super::integrate(&mut store, &params)
}

pub(super) fn state(store: &Store, run: &str) -> Result<Value> {
    Ok(store.conn.query_row(
        "SELECT repo_root,base_commit,workspace_path,branch,current_commit
         FROM swarm_integrations WHERE run_id=?1",
        [run], |row| Ok(json!({
            "repository":row.get::<_,String>(0)?, "base_commit":row.get::<_,String>(1)?,
            "workspace_path":row.get::<_,String>(2)?, "branch":row.get::<_,String>(3)?,
            "commit":row.get::<_,String>(4)?
        }))).optional()?.unwrap_or(Value::Null))
}
