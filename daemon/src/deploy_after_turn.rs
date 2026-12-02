//! A deploy asked for by one of production's own agents (scripts/deploy run as a run's last step).
//!
//! Every harness process gets its run id and a random token for that one process
//! (`OVERSEER_RUN_ID`, `OVERSEER_RUN_TOKEN`; the token is kept only in the process's private
//! launch.json). scripts/deploy passes both back: when the token is the one the run's current
//! process was launched with, that run (and its native children) is left out of the deploy's
//! active-run count, and `daemon.deploy.after_turn` makes this daemon start the deploy's staged
//! install itself, right after the run's turn ends. The trigger is the run's typed `status` event
//! (the run settling); nothing is polled. Every other active run still holds the install back, as
//! a deploy's own wait does: the daemon waits for their `status` events too, up to the deploy's
//! `--wait` minutes. The run itself is left as it is: its conversation (Claude Code's session) is
//! in the store, and its next turn resumes it on the new build.
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use crate::daemon::Daemon;
use crate::server::ProtoError;
use crate::store::Run;

pub const RUN_ID_ENV: &str = "OVERSEER_RUN_ID";
pub const RUN_TOKEN_ENV: &str = "OVERSEER_RUN_TOKEN";

/// The latest scheduled install; an earlier one still waiting gives way to it.
static SCHEDULED: AtomicU64 = AtomicU64::new(0);

/// A fresh token for one harness process (128 random bits, hex).
pub fn new_token() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("no random bytes: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The run that asked (`asking_run`, `asking_token`), when the token is the one its current
/// process was launched with. Anything else (no token, another daemon's run, an old process's
/// token) is no asking run: the deploy counts every run, as it always did.
pub fn asking_run(d: &Daemon, p: &Value) -> Result<Option<String>> {
    let (Some(id), Some(token)) = (p["asking_run"].as_str(), p["asking_token"].as_str()) else { return Ok(None) };
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) { return Ok(None); }
    let Some((dir, _, _)) = d.store.lock().unwrap().run_process(id)? else { return Ok(None) };
    let Ok(bytes) = std::fs::read(Path::new(&dir).join("launch.json")) else { return Ok(None) };
    let launch: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Ok((launch["env"][RUN_ID_ENV].as_str() == Some(id) && launch["env"][RUN_TOKEN_ENV].as_str() == Some(token)).then(|| id.to_string()))
}

/// The asking run and every run under it (its native children end with its turn).
pub fn with_children(runs: &[Run], asker: &str) -> HashSet<String> {
    let mut set = HashSet::from([asker.to_string()]);
    loop {
        let before = set.len();
        for run in runs {
            if run.parent_run_id.as_ref().is_some_and(|parent| set.contains(parent)) { set.insert(run.id.clone()); }
        }
        if set.len() == before { return set; }
    }
}

/// `daemon.deploy.after_turn {asking_run, asking_token, program, args, wait_minutes}`: once the
/// asking run's turn has ended and no run is active, `program args` (the deploy's own install of
/// what it staged) is started in a session of its own, its output in deploys/after-turn.log.
/// `{"scheduled": false}` when the asking run is no longer active: the deploy installs at once.
pub fn schedule(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    if crate::paths::instance().is_some() {
        return Err(ProtoError::new("not_production", "Only production installs a deploy after a turn").into());
    }
    let asker = asking_run(d, p)?
        .ok_or_else(|| ProtoError::new("not_this_run", "The token is not the asking run's current process's"))?;
    let program = p["program"].as_str().filter(|path| Path::new(path).is_absolute() && Path::new(path).is_file())
        .ok_or_else(|| ProtoError::new("invalid_params", "program must be an existing absolute path"))?.to_string();
    let args = p["args"].as_array().filter(|a| a.len() <= 64)
        .and_then(|a| a.iter().map(|v| v.as_str().map(str::to_string)).collect::<Option<Vec<_>>>())
        .ok_or_else(|| ProtoError::new("invalid_params", "args must be a list of strings"))?;
    let wait_ms = p["wait_minutes"].as_u64().unwrap_or(60).min(24 * 60) * 60_000;
    // Subscribed before the check, so no status event between the two is missed.
    let events = d.events.subscribe();
    let runs = d.store.lock().unwrap().runs()?;
    let mine = with_children(&runs, &asker);
    if !runs.iter().any(|r| mine.contains(&r.id) && crate::server::deploy_active(r)) {
        return Ok(json!({"scheduled": false, "run_id": asker}));
    }
    let ticket = SCHEDULED.fetch_add(1, Ordering::SeqCst) + 1;
    crate::log(&format!("deploy: {asker} asked for an install after its turn; waiting for it to end"));
    let (d, waiting) = (d.clone(), asker.clone());
    tokio::runtime::Handle::current().spawn(async move {
        match wait_for_quiet(&d, events, ticket, &waiting, wait_ms).await {
            Ok(true) => if let Err(e) = start(&program, &args) { crate::log(&format!("deploy: the staged install could not start: {e}")) },
            Ok(false) => {}
            Err(e) => crate::log(&format!("deploy: stopped waiting to install: {e}")),
        }
    });
    Ok(json!({"scheduled": true, "run_id": asker}))
}

/// Waits on the daemon's own events: first for the asking run to settle (its turn ends; no
/// deadline, as the deploy is part of that turn), then up to `wait_ms` for every other run.
/// True once no run is active; false when another install was scheduled meanwhile or the wait ran out.
async fn wait_for_quiet(d: &Arc<Daemon>, mut events: tokio::sync::broadcast::Receiver<crate::store::Event>, ticket: u64, asker: &str, wait_ms: u64) -> Result<bool> {
    use tokio::sync::broadcast::error::RecvError;
    let mut deadline = None;
    loop {
        if SCHEDULED.load(Ordering::SeqCst) != ticket { return Ok(false); }
        let runs = d.store.lock().unwrap().runs()?;
        let mine = with_children(&runs, asker);
        let active: Vec<&Run> = runs.iter().filter(|r| crate::server::deploy_active(r)).collect();
        if active.is_empty() { return Ok(true); }
        if deadline.is_none() && !active.iter().any(|r| mine.contains(&r.id)) {
            crate::log(&format!("deploy: {asker}'s turn ended; {} other run(s) active, waiting for them", active.len()));
            deadline = Some(tokio::time::Instant::now() + std::time::Duration::from_millis(wait_ms));
        }
        // Only a run's status changes whether it is active.
        loop {
            let next = match deadline {
                Some(at) => match tokio::time::timeout_at(at, events.recv()).await {
                    Ok(next) => next,
                    Err(_) => {
                        crate::log("deploy: runs were still active when the deploy's wait ran out; the staged build was not installed");
                        return Ok(false);
                    }
                },
                None => events.recv().await,
            };
            match next {
                Ok(event) if event.kind == "status" => break,
                Ok(_) => {}
                // Missed events: the store says what is active now.
                Err(RecvError::Lagged(_)) => break,
                Err(RecvError::Closed) => return Ok(false),
            }
        }
    }
}

fn start(program: &str, args: &[String]) -> Result<()> {
    use std::os::unix::process::CommandExt;
    let dir = crate::paths::data_dir().join("deploys");
    std::fs::create_dir_all(&dir)?;
    let log = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("after-turn.log"))?;
    let home = std::env::var_os("HOME").unwrap_or_else(|| "/".into());
    let mut cmd = std::process::Command::new(program);
    cmd.args(args).current_dir(home).stdin(std::process::Stdio::null())
        .stdout(log.try_clone()?).stderr(log);
    // Its own session: it outlives this daemon, which it stops and replaces.
    unsafe { cmd.pre_exec(|| { libc::setsid(); Ok(()) }); }
    let mut child = cmd.spawn()?;
    crate::log(&format!("deploy: the asking run's turn ended and no run is active; started the staged install (pid {})", child.id()));
    std::thread::spawn(move || { let _ = child.wait(); });
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn tokens_are_fresh_hex() {
        let (a, b) = (super::new_token().unwrap(), super::new_token().unwrap());
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
