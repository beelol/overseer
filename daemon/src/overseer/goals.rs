//! Durable agent goals: explicit harness command checks and owner decisions.
//! Command checks cost extra turns; owner checks never launch a checker turn.
//! Queue/turn identities below are private daemon authority, not public labels.
use crate::{
    daemon::{now, Daemon},
    store::{Run, Store, Turn},
};
use anyhow::{anyhow, bail, Result};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::ffi::CString;
use std::io::{ErrorKind, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::sync::Arc;

#[derive(Clone, Debug)]
pub(crate) struct Intent {
    pub run_id: String,
    pub revision: i64,
    pub role: String,
    pub row: i64,
}
#[derive(Serialize, Deserialize, Clone)]
struct Goal {
    revision: i64,
    run_id: String,
    condition: String,
    command: String,
    #[serde(default = "command_kind")]
    kind: String,
    state: String,
    reason: String,
    phase: String,
    turn: String,
    continuations: i64,
    limit: i64,
    created_ms: i64,
    expires_ms: i64,
    check_started_ms: Option<i64>,
    last_reason: String,
    progress: String,
    last_progress: String,
    streak: i64,
    checks: Vec<Value>,
    #[serde(default)]
    repair: Option<DirectoryRepair>,
    #[serde(default)]
    repair_attempt: Option<RepairAttempt>,
    #[serde(default)]
    text_repair: Option<TextRepair>,
    #[serde(default)]
    text_repair_attempt: Option<TextRepairAttempt>,
    #[serde(default)]
    checker_turn: Option<String>,
    #[serde(default)]
    read_result: Option<Value>,
    #[serde(default)]
    native_goal_attempted: bool,
    #[serde(default)]
    handoff_prior: Option<RecoveryPrior>,
    #[serde(default)]
    recovery_class: Option<String>,
    #[serde(default)]
    recovery_profile: Option<String>,
    #[serde(default)]
    recovery_model: Option<String>,
    #[serde(default)]
    recovery_harness: Option<String>,
    #[serde(default)]
    recovery_route_id: Option<String>,
    #[serde(default)]
    recovery_endpoint: Option<String>,
    #[serde(default)]
    recovery_pool_id: Option<String>,
    #[serde(default)]
    recovery_attempted: bool,
    /// Trusted terminal routing verdict for Audio Mode: true only after route selection has
    /// inspected the frozen eligible set and found no successor for this failed logical task.
    #[serde(default)]
    recovery_exhausted: bool,
    #[serde(default)]
    parts: Vec<AgentGoalPart>,
}
#[derive(Serialize, Deserialize, Clone)]
struct AgentGoalPart {
    id: String,
    condition: String,
    state: String,
    #[serde(default)]
    dependency_id: Option<String>,
    #[serde(default)]
    reason: String,
    #[serde(default)]
    evidence: String,
    #[serde(default)]
    need: Option<Value>,
    #[serde(default)]
    prior_block: Option<Value>,
    #[serde(default)]
    blocked_ms: Option<i64>,
    #[serde(default)]
    resumed_ms: Option<i64>,
}
#[derive(Clone)]
struct RecoveryTarget {
    harness: String,
    route_id: Option<String>,
    profile: String,
    model: String,
    endpoint: Option<String>,
    pool_id: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
struct DirectoryRepair {
    path: String,
}
#[derive(Serialize, Deserialize, Clone)]
struct TextRepair {
    path: String,
    before_sha256: String,
    after_sha256: String,
    replacement: String,
}
#[derive(Serialize, Deserialize, Clone)]
struct RepairAttempt {
    key: String,
    path: String,
    status: String,
    diagnosis: String,
    evidence: String,
    authority: String,
    permission_basis: String,
    outcome: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
struct TextRepairAttempt {
    key: String,
    path: String,
    status: String,
    before_sha256: String,
    after_sha256: String,
    diagnosis: String,
    evidence: String,
    authority: String,
    permission_basis: String,
    outcome: Option<String>,
}
#[derive(Serialize, Deserialize, Clone)]
struct RecoveryPrior {
    run_id: String,
    state: String,
    phase: String,
    reason: String,
    turn: String,
    check_started_ms: Option<i64>,
    checker_turn: Option<String>,
    read_result: Option<Value>,
}
fn command_kind() -> String {
    "command".into()
}
fn repair_name(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 64
        && path.as_bytes()[0].is_ascii_alphanumeric()
        && path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn repair_file_name(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 128
        && path.as_bytes()[0].is_ascii_alphanumeric()
        && path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        && path != ".."
}
fn repair_target(worktree: &str, path: &str) -> Result<std::path::PathBuf> {
    if !repair_name(path) {
        bail!("repair path is no longer a normalized worktree component");
    }
    let root = std::fs::canonicalize(worktree)?;
    if !root.is_dir() {
        bail!("repair worktree is unavailable");
    }
    let target = root.join(path);
    if target.parent() != Some(root.as_path()) {
        bail!("repair path left its worktree");
    }
    Ok(target)
}
fn text_repair_root(worktree: &str) -> Result<std::fs::File> {
    let root = std::fs::canonicalize(worktree)?;
    if !root.is_dir() {
        bail!("repair worktree is unavailable");
    }
    Ok(std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(root)?)
}
fn text_repair_open(root: &std::fs::File, path: &str) -> Result<std::fs::File> {
    if !repair_file_name(path) {
        bail!("repair path is no longer a normalized direct worktree file");
    }
    let name = CString::new(path)?;
    let fd = unsafe {
        libc::openat(
            root.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(unsafe { std::fs::File::from_raw_fd(fd) })
}
fn repair_missing(target: &std::path::Path) -> Result<bool> {
    match std::fs::symlink_metadata(target) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(true),
        Ok(_) => Ok(false),
        Err(error) => Err(error.into()),
    }
}
fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
fn part_id(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|id| {
            !id.is_empty()
                && id.len() <= 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
        .ok_or_else(|| anyhow!("a goal part needs a short stable id"))
}
fn input_parts(value: &Value) -> Result<Vec<AgentGoalPart>> {
    if value.is_null() {
        return Ok(Vec::new());
    }
    let rows = value
        .as_array()
        .filter(|rows| !rows.is_empty() && rows.len() <= 16)
        .ok_or_else(|| anyhow!("a partitioned goal needs 1 to 16 named parts"))?;
    let mut ids = std::collections::HashSet::new();
    rows.iter()
        .map(|row| {
            let object = row
                .as_object()
                .ok_or_else(|| anyhow!("a goal part must be an object"))?;
            if object
                .keys()
                .any(|key| !matches!(key.as_str(), "id" | "condition" | "dependency_id"))
            {
                bail!("a goal part contains an undeclared field");
            }
            let id = part_id(&row["id"])?;
            if !ids.insert(id) {
                bail!("goal part ids must be unique");
            }
            let condition = row["condition"]
                .as_str()
                .map(str::trim)
                .filter(|text| !text.is_empty() && text.len() <= 1024)
                .ok_or_else(|| anyhow!("a goal part needs a bounded condition"))?;
            let dependency_id = if row["dependency_id"].is_null() {
                None
            } else {
                Some(part_id(&row["dependency_id"])?.to_string())
            };
            Ok(AgentGoalPart {
                id: id.into(),
                condition: condition.into(),
                state: "active".into(),
                dependency_id,
                reason: String::new(),
                evidence: String::new(),
                need: None,
                prior_block: None,
                blocked_ms: None,
                resumed_ms: None,
            })
        })
        .collect()
}
fn text_repair_bytes(worktree: &str, spec: &TextRepair) -> Result<Vec<u8>> {
    let root = text_repair_root(worktree)?;
    text_repair_bytes_at(&root, spec)
}
fn dependency_binding(goal: &Goal, part: &AgentGoalPart) -> Result<(String, std::path::PathBuf)> {
    let dependency_id = part
        .dependency_id
        .as_deref()
        .ok_or_else(|| anyhow!("goal part has no frozen dependency"))?;
    let catalog_path = std::env::var_os("OVERSEER_GLOBAL_GOAL_DEPENDENCY_CATALOG")
        .ok_or_else(|| anyhow!("no daemon dependency catalog is configured"))?;
    let metadata = std::fs::metadata(&catalog_path)?;
    if metadata.len() > 64 * 1024 {
        bail!("daemon dependency catalog is too large");
    }
    let raw = std::fs::read(&catalog_path)?;
    let catalog: Value = serde_json::from_slice(&raw)?;
    if catalog["version"] != 1 {
        bail!("unsupported daemon dependency catalog version");
    }
    let entries = catalog["dependencies"]
        .as_array()
        .filter(|entries| entries.len() <= 128)
        .ok_or_else(|| anyhow!("daemon dependency catalog needs at most 128 entries"))?;
    for entry in entries {
        let valid_id = |value: &Value, max: usize| {
            value.as_str().is_some_and(|text| {
                !text.is_empty()
                    && text.len() <= max
                    && text
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            })
        };
        let valid_path = entry["probe"]["path"].as_str().is_some_and(|path| {
            !path.is_empty() && path.len() <= 4096 && std::path::Path::new(path).is_absolute()
        });
        if !valid_id(&entry["id"], 64)
            || !valid_id(&entry["part_id"], 64)
            || !valid_id(&entry["run_id"], 128)
            || entry["revision"].as_i64().is_none()
            || entry["classification"] != "owner_provided"
            || entry["daemon_remedy"] != "none"
            || entry["probe"]["kind"] != "path_exists"
            || !valid_path
        {
            bail!("daemon dependency catalog entry is invalid");
        }
    }
    let mut matching = entries.iter().filter(|entry| {
        entry["id"] == dependency_id
            && entry["revision"] == goal.revision
            && entry["part_id"] == part.id
            && entry["run_id"] == goal.run_id
    });
    let entry = matching
        .next()
        .ok_or_else(|| anyhow!("the frozen dependency has no exact daemon catalog entry"))?;
    if matching.next().is_some() {
        bail!("the frozen dependency catalog binding is ambiguous");
    }
    if entry["classification"] != "owner_provided"
        || entry["daemon_remedy"] != "none"
        || entry["probe"]["kind"] != "path_exists"
    {
        bail!("the dependency catalog does not establish an owner-only unavailable dependency");
    }
    let path = entry["probe"]["path"]
        .as_str()
        .filter(|path| !path.is_empty() && path.len() <= 4096)
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or_else(|| anyhow!("the daemon dependency probe needs a bounded absolute path"))?;
    Ok((format!("{:x}", Sha256::digest(&raw)), path))
}
fn checked_agent_dependency(
    store: &Store,
    goal: &Goal,
    proposed: &Value,
    checker: &str,
) -> Result<Option<Value>> {
    if proposed.is_null() {
        return Ok(None);
    }
    let object = proposed
        .as_object()
        .ok_or_else(|| anyhow!("blocked part must be an object"))?;
    if object.len() != 2 || !object.contains_key("id") || !object.contains_key("dependency_id") {
        bail!("blocked part accepts only its frozen id and dependency id");
    }
    let id = part_id(&proposed["id"])?;
    let dependency_id = part_id(&proposed["dependency_id"])?;
    let part = goal
        .parts
        .iter()
        .find(|part| {
            part.id == id
                && part.state == "active"
                && part.dependency_id.as_deref() == Some(dependency_id)
        })
        .ok_or_else(|| {
            anyhow!("blocked dependency does not match the owner-approved active part")
        })?;
    let (digest, path) = dependency_binding(goal, part)?;
    match std::fs::symlink_metadata(&path) {
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Ok(_) => bail!("the named dependency exists and may not be set aside"),
        Err(error) => return Err(error.into()),
    }
    let receipt = format!(
        "agent-diag-{:x}",
        Sha256::digest(
            format!(
                "{}\0{}\0{}\0{}\0{}",
                goal.revision, checker, id, dependency_id, digest
            )
            .as_bytes()
        )
    );
    let _ = store;
    Ok(Some(
        json!({"id":id,"authority":"diagnosis","request_id":receipt,
        "dependency_id":dependency_id,"catalog_digest":digest}),
    ))
}
fn text_repair_bytes_at(root: &std::fs::File, spec: &TextRepair) -> Result<Vec<u8>> {
    let file = text_repair_open(root, &spec.path)?;
    if !file.metadata()?.is_file() {
        bail!("repair target is not a regular file");
    }
    let mut bytes = Vec::new();
    file.take(8193).read_to_end(&mut bytes)?;
    if bytes.len() > 8192 {
        bail!("repair target is larger than the bounded text repair");
    }
    Ok(bytes)
}
fn text_repair_marker(evidence: &str, spec: &TextRepair) -> bool {
    let prefix = "OVERSEER_FILE_CONTENT_MISMATCH: ";
    let markers = evidence
        .lines()
        .filter(|line| line.starts_with(prefix))
        .collect::<Vec<_>>();
    markers.len() == 1
        && markers[0]
            == format!(
                "{prefix}{}:{}:{}",
                spec.path, spec.before_sha256, spec.after_sha256
            )
}
fn apply_text_repair(worktree: &str, spec: &TextRepair) -> Result<&'static str> {
    let root = text_repair_root(worktree)?;
    let current = text_repair_bytes_at(&root, spec)?;
    let digest = sha256(&current);
    if digest == spec.after_sha256 {
        return Ok("approved replacement already present when the durable attempt resumed");
    }
    if digest != spec.before_sha256 {
        bail!("repair target changed after diagnosis");
    }
    let target = text_repair_open(&root, &spec.path)?;
    let metadata = target.metadata()?;
    if !metadata.is_file() {
        bail!("repair target is not a regular file");
    }
    let tmp = format!(".overseer-goal-{}.tmp", uuid::Uuid::new_v4().simple());
    let tmp_name = CString::new(tmp.as_str())?;
    let target_name = CString::new(spec.path.as_str())?;
    let written = (|| -> Result<()> {
        let fd = unsafe {
            libc::openat(
                root.as_raw_fd(),
                tmp_name.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let mut file = unsafe { std::fs::File::from_raw_fd(fd) };
        file.write_all(spec.replacement.as_bytes())?;
        file.set_permissions(std::fs::Permissions::from_mode(metadata.mode() & 0o7777))?;
        file.sync_all()?;
        let check = text_repair_bytes_at(&root, spec)?;
        let check_meta = text_repair_open(&root, &spec.path)?.metadata()?;
        if sha256(&check) != spec.before_sha256
            || check_meta.dev() != metadata.dev()
            || check_meta.ino() != metadata.ino()
        {
            bail!("repair target changed after diagnosis");
        }
        if unsafe {
            libc::renameat(
                root.as_raw_fd(),
                tmp_name.as_ptr(),
                root.as_raw_fd(),
                target_name.as_ptr(),
            )
        } < 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        root.sync_all()?;
        Ok(())
    })();
    if written.is_err() {
        unsafe {
            libc::unlinkat(root.as_raw_fd(), tmp_name.as_ptr(), 0);
        }
    }
    written?;
    if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_some() {
        if let Some(marker) = crate::test_hooks::var_os("OVERSEER_TEST_GOAL_FILE_REPAIR_CRASH") {
            std::fs::write(marker, b"written\n")?;
            std::process::exit(86);
        }
    }
    Ok("replaced the exact owner-approved text file")
}
fn repair_write_allowed(store: &Store, run: &str) -> Result<bool> {
    let raw: Option<String> =
        store
            .conn
            .query_row("SELECT launch FROM runs WHERE id=?1", [run], |r| r.get(0))?;
    let launch: Value = raw
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or(Value::Null);
    let saved = launch.get("generic").unwrap_or(&launch);
    Ok(saved["sandbox"] == "workspace-write" && saved["opts"]["mode"] != "read-only")
}
fn read(store: &Store, run: &str) -> Result<Option<Goal>> {
    let raw: Option<String> = store
        .conn
        .query_row(
            "SELECT content FROM agent_goals WHERE run_id=?1",
            [run],
            |r| r.get(0),
        )
        .optional()?;
    raw.map(|s| serde_json::from_str(&s).map_err(Into::into))
        .transpose()
}
fn write(store: &Store, goal: &Goal) -> Result<()> {
    store.conn.execute(
        "INSERT INTO agent_goals(run_id,revision,content) VALUES(?1,?2,?3)
        ON CONFLICT(run_id) DO UPDATE SET revision=excluded.revision,content=excluded.content",
        params![goal.run_id, goal.revision, serde_json::to_string(goal)?],
    )?;
    Ok(())
}
fn public(goal: &Goal) -> Value {
    let check = if goal.kind == "owner" {
        json!({"kind":"owner"})
    } else if goal.kind == "read" {
        json!({"kind":"read"})
    } else {
        json!({"kind":"command","command":goal.command,"execution":"harness",
            "usage":"Each check uses an additional harness turn and normal command permissions."})
    };
    let mut view = json!({"run_id":goal.run_id,"revision":goal.revision,"condition":goal.condition,
        "check":check,"state":goal.state,"reason":goal.reason,"continuations":goal.continuations,
        "limits":{"continuations":goal.limit,"duration_ms":goal.expires_ms-goal.created_ms},
        "set_ms":goal.created_ms,"checks":goal.checks});
    if let Some(repair) = &goal.repair {
        view["approved_repair"] =
            json!({"kind":"create_directory","path":repair.path,"authority":"owner_goal_set"});
    } else if let Some(repair) = &goal.text_repair {
        view["approved_repair"] = json!({"kind":"replace_exact_text","path":repair.path,
            "before_sha256":repair.before_sha256,"after_sha256":repair.after_sha256,
            "authority":"owner_goal_set"});
    }
    view["repairs"] = if let Some(attempt) = &goal.text_repair_attempt {
        json!([attempt])
    } else {
        json!(goal.repair_attempt.iter().collect::<Vec<_>>())
    };
    if goal.kind == "owner" && goal.phase == "owner_wait" && goal.state == "waiting_on_you" {
        view["owner_check"] = json!({"turn_id":goal.turn,"status":"pending"});
    }
    if !goal.parts.is_empty() {
        view["parts"] = json!(goal
            .parts
            .iter()
            .map(|part| json!({
        "id":part.id,"condition":part.condition,"state":part.state,
        "dependency_id":part.dependency_id,"reason":part.reason,"evidence":part.evidence,
        "blocked_ms":part.blocked_ms,"resumed_ms":part.resumed_ms}))
            .collect::<Vec<_>>());
    }
    view
}
// Observed restrictions affect presentation only. Durable stopped/terminal
// state retains its authoritative reason; no projection schedules goal work.
fn observed_public(goal: &Goal, status: Option<&str>, held: bool, paused: bool) -> Value {
    let mut view = public(goal);
    if goal.phase != "stopped" && !matches!(goal.state.as_str(), "cleared" | "done" | "stuck") {
        if status == Some("waiting_for_user") {
            view["state"] = json!("waiting_on_you");
            view["reason"] = json!("The agent needs your answer to its native request.");
        } else if held {
            view["state"] = json!("paused");
            view["reason"] = json!("The owner has held this agent.");
        } else if paused {
            view["state"] = json!("paused");
            view["reason"] = json!("Queued work is paused by the owner.");
        } else if status == Some(crate::handoff::WAITING_FOR_CONNECTION) {
            view["state"] = json!("paused");
            view["reason"]=json!("The connection was lost. The current goal turn is kept; Overseer will recheck connectivity with bounded backoff.");
        }
    }
    view
}
/// One read for the state snapshot, keyed by owner run. The public projection
/// matches goal.get; the daemon still validates revision and work-turn authority.
pub(crate) fn public_rows(store: &Store, run_ids: &[String]) -> Result<HashMap<String, Value>> {
    if run_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut rows = HashMap::new();
    for batch in run_ids.chunks(400) {
        let placeholders = vec!["?"; batch.len()].join(",");
        let mut stmt = store.conn.prepare(&format!("SELECT g.content,r.status,
            EXISTS(SELECT 1 FROM holds h WHERE h.run_id=g.run_id),
            EXISTS(SELECT 1 FROM queue_states q WHERE q.run_id=g.run_id AND q.paused=1)
            FROM agent_goals g LEFT JOIN runs r ON r.id=g.run_id WHERE g.run_id IN ({placeholders})"))?;
        for row in stmt.query_map(rusqlite::params_from_iter(batch), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, bool>(2)?,
                row.get::<_, bool>(3)?,
            ))
        })? {
            let (raw, status, held, paused) = row?;
            let goal: Goal = serde_json::from_str(&raw)?;
            rows.insert(
                goal.run_id.clone(),
                observed_public(&goal, status.as_deref(), held, paused),
            );
        }
    }
    Ok(rows)
}
fn withdraw(store: &Store, run: &str) -> Result<()> {
    store.conn.execute(
        "DELETE FROM queued_messages WHERE delivered_ms IS NULL AND rowid IN
        (SELECT queue_row FROM agent_goal_queue WHERE run_id=?1)",
        [run],
    )?;
    store
        .conn
        .execute("DELETE FROM agent_goal_queue WHERE run_id=?1", [run])?;
    Ok(())
}
pub(crate) fn require_handoff_ready(store: &Store, run: &str) -> Result<()> {
    if read(store, run)?.is_some_and(|goal| goal.phase == "queued") {
        bail!("finish or clear the queued goal continuation before moving this agent");
    }
    Ok(())
}

/// Local admission persists the successor before goal ownership moves. If the
/// daemon dies before its first turn, only the exact unchanged source recovery
/// is authority to resume the launch; cancellation still wins.
pub(crate) fn require_replayed_recovery_ready(
    store: &Store,
    predecessor: &str,
    harness: &str,
    route: &str,
    profile: Option<&str>,
    model: Option<&str>,
    endpoint: Option<&str>,
    pool: Option<&str>,
    revision: i64,
    turn: &str,
) -> Result<()> {
    let goal = read(store, predecessor)?
        .ok_or_else(|| anyhow!("reserved local successor lost its source goal"))?;
    let run = store.run(predecessor)?
        .ok_or_else(|| anyhow!("reserved local successor lost its source run"))?;
    let last = store.turns(predecessor)?.last().cloned();
    let paused: bool = store.conn.query_row(
        "SELECT paused FROM queue_states WHERE run_id=?1", [predecessor], |row| row.get(0),
    ).unwrap_or(false);
    if goal.phase != "recovery_pending"
        || goal.state != "paused"
        || goal.revision != revision
        || goal.turn != turn
        || goal.recovery_class.as_deref() != Some("usage_limit")
        || goal.recovery_harness.as_deref() != Some(harness)
        || goal.recovery_route_id.as_deref().unwrap_or_default() != route
        || goal.recovery_profile.as_deref() != profile
        || goal.recovery_model.as_deref() != model
        || goal.recovery_endpoint.as_deref() != endpoint
        || goal.recovery_pool_id.as_deref() != pool
        || now() >= goal.expires_ms
        || goal.continuations > goal.limit
        || last.as_ref().is_none_or(|turn| turn.id != goal.turn || turn.status != "failed")
        || run.status != "handed_off"
        || paused
        || run.attention.as_ref().is_some_and(|attention| attention["kind"] == "permission")
    {
        bail!("reserved local successor recovery was cancelled or changed");
    }
    Ok(())
}

/// Whether the run holds a goal that is still in play: one a move to a successor would adopt.
pub(crate) fn unfinished(store: &Store, run: &str) -> bool {
    read(store, run).ok().flatten().is_some_and(|goal| !matches!(goal.state.as_str(), "cleared" | "done" | "stuck"))
}

pub(crate) fn recovery_pending(store: &Store, run: &str) -> bool {
    read(store, run).ok().flatten().is_some_and(|goal| {
        goal.phase == "recovery_pending" && now() < goal.expires_ms
    })
}

pub(crate) fn stop_recovery_in_tx(store: &Store, run: &str, reason: &str) -> Result<()> {
    if store.conn.is_autocommit() {
        bail!("recovery settlement requires a transaction");
    }
    let Some(mut goal) = read(store, run)? else { return Ok(()); };
    if goal.phase != "recovery_pending" {
        return Ok(());
    }
    goal.phase = "stopped".into();
    goal.state = "paused".into();
    goal.reason = reason.into();
    goal.recovery_class = None;
    write(store, &goal)
}
/// Move one unfinished goal with the queue-owner adoption transaction. The
/// handoff's first turn is ordinary recovery work, not a counted goal intent;
/// its actual turn must finish before checking or continuing the goal.
pub(crate) fn adopt_successor_rows_in_tx(
    store: &Store,
    predecessor: &str,
    successor: &str,
) -> Result<()> {
    if store.conn.is_autocommit() {
        bail!("goal adoption requires a transaction");
    }
    let Some(mut goal) = read(store, predecessor)? else {
        return Ok(());
    };
    if matches!(goal.state.as_str(), "cleared" | "done" | "stuck") {
        return Ok(());
    }
    require_handoff_ready(store, predecessor)?;
    if read(store, successor)?.is_some() {
        bail!("successor already owns a goal");
    }
    // Remove any stale private queue authority before the successor starts.
    withdraw(store, predecessor)?;
    if goal
        .handoff_prior
        .as_ref()
        .is_some_and(|prior| prior.run_id == successor)
    {
        // The launch never reached a native process. Reverse adoption restores
        // the exact source state, including its failed-turn identity.
        let prior = goal.handoff_prior.take().unwrap();
        goal.state = prior.state;
        goal.phase = prior.phase;
        goal.reason = prior.reason;
        goal.turn = prior.turn;
        goal.check_started_ms = prior.check_started_ms;
        goal.checker_turn = prior.checker_turn;
        goal.read_result = prior.read_result;
    } else {
        goal.handoff_prior = Some(RecoveryPrior {
            run_id: predecessor.into(),
            state: goal.state.clone(),
            phase: goal.phase.clone(),
            reason: goal.reason.clone(),
            turn: goal.turn.clone(),
            check_started_ms: goal.check_started_ms,
            checker_turn: goal.checker_turn.clone(),
            read_result: goal.read_result.clone(),
        });
        goal.state = "paused".into();
        goal.phase = "recovering".into();
        goal.reason = "Waiting for the successor's first turn to finish.".into();
        goal.check_started_ms = None;
        goal.checker_turn = None;
        goal.read_result = None;
    }
    goal.run_id = successor.into();
    write(store, &goal)?;
    store
        .conn
        .execute("DELETE FROM agent_goals WHERE run_id=?1", [predecessor])?;
    Ok(())
}
pub(crate) fn queue_intent(store: &Store, row: i64) -> Result<Option<Intent>> {
    Ok(store
        .conn
        .query_row(
            "SELECT run_id,revision,role FROM agent_goal_queue WHERE queue_row=?1",
            [row],
            |r| {
                Ok(Intent {
                    run_id: r.get(0)?,
                    revision: r.get(1)?,
                    role: r.get(2)?,
                    row,
                })
            },
        )
        .optional()?)
}
pub(crate) fn require(store: &Store, run: &str, intent: &Intent, turn: Option<&str>) -> Result<()> {
    let goal = read(store, run)?.ok_or_else(|| anyhow!("goal was removed"))?;
    let same = queue_intent(store, intent.row)?
        .is_some_and(|i| i.run_id == run && i.revision == intent.revision && i.role == intent.role);
    let pending = store
        .conn
        .prepare(
            "SELECT 1 FROM queued_messages WHERE rowid=?1 AND run_id=?2 AND delivered_ms IS NULL",
        )?
        .exists(params![intent.row, run])?;
    let phase_ok = match turn {
        None => goal.phase == "queued",
        Some(turn) => {
            goal.turn == turn
                && goal.phase
                    == match intent.role.as_str() {
                        "check" => "checking",
                        "native" => "native_work",
                        _ => "work",
                    }
        }
    };
    if !phase_ok
        || !matches!(intent.role.as_str(), "check" | "work" | "native")
        || intent.run_id != run
        || goal.revision != intent.revision
        || !same
        || !pending
        || !matches!(goal.state.as_str(), "working" | "paused" | "waiting_on_you")
        || now() >= goal.expires_ms
        || (matches!(intent.role.as_str(), "work" | "native") && goal.continuations >= goal.limit)
    {
        bail!("goal continuation changed or reached its limit before admission");
    }
    Ok(())
}
/// Called inside the existing turn admission transaction, before publication/spawn.
pub(crate) fn bind(store: &Store, turn: &Turn, intent: &Intent) -> Result<()> {
    require(store, &turn.run_id, intent, None)?;
    let mut goal = read(store, &turn.run_id)?.unwrap();
    store.conn.execute(
        "INSERT INTO agent_goal_turns(turn_id,run_id,revision,role,accepted)
        VALUES(?1,?2,?3,?4,0)",
        params![turn.id, turn.run_id, intent.revision, intent.role],
    )?;
    goal.turn = turn.id.clone();
    goal.phase = match intent.role.as_str() {
        "check" => "checking",
        "native" => "native_work",
        _ => "work",
    }
    .into();
    goal.state = "working".into();
    goal.check_started_ms = (intent.role == "check").then_some(now());
    write(store, &goal)
}
/// Counts only accepted native launches, once; checks never consume a work continuation.
pub(crate) fn accepted(store: &Store, turn: &Turn, intent: &Intent) -> Result<()> {
    let tx = store.conn.unchecked_transaction()?;
    let changed = store.conn.execute(
        "UPDATE agent_goal_turns SET accepted=1 WHERE turn_id=?1 AND accepted=0",
        [&turn.id],
    )?;
    if changed > 0 && matches!(intent.role.as_str(), "work" | "native") {
        if let Some(mut goal) = read(store, &turn.run_id)?.filter(|g| g.revision == intent.revision)
        {
            goal.continuations += 1;
            write(store, &goal)?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn launch_failed(store: &Store, intent: &Intent) -> Result<()> {
    let tx = store.conn.unchecked_transaction()?;
    if let Some(mut goal) = read(store, &intent.run_id)?.filter(|g| g.revision == intent.revision) {
        goal.state = "paused".into();
        goal.phase = "stopped".into();
        goal.reason = "The goal turn was not confirmed. Review the agent before continuing.".into();
        withdraw(store, &intent.run_id)?;
        write(store, &goal)?;
    }
    tx.commit()?;
    Ok(())
}
/// Native turn/start comes from the currently owned process tail, under its gate/Store.
pub(crate) fn native_turn(store: &Store, run: &Run, native: &str) -> Result<()> {
    store.conn.execute("UPDATE agent_goal_turns SET native_turn=?2,generation=?3
        WHERE turn_id=(SELECT id FROM turns WHERE run_id=?1 AND ended_ms IS NULL ORDER BY n DESC LIMIT 1)
        AND role='check' AND native_turn IS NULL",params![run.id,native,run.process_generation])?;
    Ok(())
}
/// Typed native completion only. Child threads, old turns/generations and prose cannot bind.
pub(crate) fn command_result(
    store: &Store,
    run: &Run,
    native: &str,
    tool: &str,
    command: &str,
    cwd: &str,
    exit: i64,
    output: &str,
) -> Result<()> {
    let Some(goal) = read(store, &run.id)?.filter(|g| {
        g.kind == "command"
            && g.phase == "checking"
            && g.command == command
            && !matches!(g.state.as_str(), "cleared" | "done" | "stuck")
    }) else {
        return Ok(());
    };
    let bound = store
        .conn
        .prepare(
            "SELECT 1 FROM agent_goal_turns WHERE turn_id=?1 AND run_id=?2
        AND revision=?3 AND role='check' AND native_turn=?4 AND generation=?5",
        )?
        .exists(params![
            goal.turn,
            run.id,
            goal.revision,
            native,
            run.process_generation
        ])?;
    let ws = store
        .workspace(&run.workspace_id)?
        .ok_or_else(|| anyhow!("goal workspace unavailable"))?;
    if !bound || cwd != ws.path || tool.is_empty() || !(-255..=255).contains(&exit) {
        return Ok(());
    }
    let evidence = crate::redact::redact(
        &output
            .lines()
            .rev()
            .take(40)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n"),
    );
    let evidence = if output.ends_with('\n') {
        format!("{evidence}\n")
    } else {
        evidence
    };
    let evidence = evidence.chars().take(8192).collect::<String>();
    store.conn.execute(
        "INSERT OR IGNORE INTO agent_goal_results(turn_id,tool_id,exit_code,evidence)
        VALUES(?1,?2,?3,?4)",
        params![goal.turn, tool, exit, evidence],
    )?;
    Ok(())
}
fn enqueue(store: &Store, goal: &mut Goal, role: &str, text: &str) -> Result<()> {
    let tx = store.conn.unchecked_transaction()?;
    store.conn.execute(
        "INSERT INTO queued_messages(run_id,ts,source,text,detail)
        VALUES(?1,?2,'overseer',?3,?4)",
        params![
            goal.run_id,
            now(),
            text,
            json!({"by":"Overseer goal"}).to_string()
        ],
    )?;
    let row = store.conn.last_insert_rowid();
    store.conn.execute(
        "INSERT INTO agent_goal_queue(queue_row,run_id,revision,role) VALUES(?1,?2,?3,?4)",
        params![row, goal.run_id, goal.revision, role],
    )?;
    goal.phase = "queued".into();
    goal.state = "working".into();
    write(store, goal)?;
    tx.commit()?;
    Ok(())
}

/// Only an explicit native command refusal, emitted as an error by the same
/// Claude invocation, qualifies the daemon fallback. A model's prose and a
/// version/help string cannot claim that /goal was accepted or unavailable.
fn claude_goal_unavailable(store: &Store, run: &str, turn: &str) -> Result<bool> {
    let message:Option<String>=store.conn.query_row(
        "SELECT json_extract(e.payload,'$.message') FROM events e WHERE e.run_id=?1 AND e.kind='error'
         AND e.seq>(SELECT seq FROM events WHERE run_id=?1 AND kind='turn_started'
             AND json_extract(payload,'$.turn.id')=?2 ORDER BY seq DESC LIMIT 1)
         ORDER BY e.seq DESC LIMIT 1",params![run,turn],|r|r.get(0)).optional()?;
    Ok(message
        .as_deref()
        .is_some_and(|message| message.trim() == "Unknown command: goal"))
}

/// An exact failed Claude `/goal` turn is an internal capability fallback, not agent trouble.
/// The goal tick owns the failure and immediately queues ordinary continuation work.
pub(crate) fn handles_native_goal_fallback(store: &Store, run: &Run) -> Result<bool> {
    let Some(goal) = read(store, &run.id)? else { return Ok(false); };
    if run.harness != "claude" || goal.phase != "native_work"
        || !matches!(goal.state.as_str(), "working" | "paused" | "waiting_on_you")
    {
        return Ok(false);
    }
    let turns = store.turns(&run.id)?;
    let Some(turn) = turns.last().filter(|turn| turn.id == goal.turn) else {
        return Ok(false);
    };
    Ok(turn.status != "completed" && turn.ended_ms.is_some()
        && claude_goal_unavailable(store, &run.id, &turn.id)?)
}
impl Daemon {
    /// This first automatic recovery route is deliberately narrower than an
    /// owner-requested handoff: a measured, signed-in account of the same
    /// harness, already present in this task's immutable selection. The
    /// shared successor booking remains the final capacity authority.
    fn ensure_agent_goal_needs_card(&self, goal: &Goal) -> Result<()> {
        let Some(part) = goal.parts.iter().find(|part| {
            part.state == "blocked"
                && part
                    .need
                    .as_ref()
                    .is_some_and(|need| need["authority"] == "diagnosis")
        }) else {
            return Ok(());
        };
        let session = self.overseer_session()?;
        let sid = session["id"]
            .as_str()
            .ok_or_else(|| anyhow!("Overseer session unavailable"))?;
        let exists: bool = self.store.lock().unwrap().conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM overseer_messages WHERE session_id=?1
             AND json_extract(card,'$.kind')='needs' AND json_extract(card,'$.goal_target')='agent'
             AND json_extract(card,'$.goal_run_id')=?2 AND json_extract(card,'$.goal_revision')=?3
             AND json_extract(card,'$.part_id')=?4)",
            params![sid, goal.run_id, goal.revision, part.id],
            |row| row.get(0),
        )?;
        if !exists {
            let dependency = part.dependency_id.as_deref().unwrap_or("the required dependency");
            self.append_session_message(sid,"overseer",None,
                &format!("This agent cannot continue {} until {dependency} is available.",part.condition),
                Some(&json!({"kind":"needs","need":"dependency","state":"asked","goal_target":"agent",
                    "goal_run_id":goal.run_id,"goal_revision":goal.revision,"part_id":part.id,
                    "dependency_id":part.dependency_id,
                    "cause":format!("{dependency} is not available."),
                    "action":format!("Provide {dependency}, then Retry."),"by_itself":true})))?;
        }
        Ok(())
    }

    /// Read the one reviewed Auto decision that owns this recovery lineage.
    /// Successors never get authority from their own launch JSON alone: every
    /// route must still be present in the root decision for the same task.
    fn goal_recovery_root_decision(&self, run: &Run) -> Result<Option<Value>> {
        let payload: Option<String> = self.store.lock().unwrap().conn.query_row(
            "WITH RECURSIVE lineage(id) AS (
               SELECT ?1 UNION
               SELECT h.predecessor FROM continuity_handoffs h JOIN lineage l ON h.successor=l.id
             )
             SELECT e.payload FROM lineage l
             JOIN auto_root_intents i ON i.run_id=l.id AND i.task_id=?2
             JOIN events e ON e.seq=i.decision_event_seq LIMIT 1",
            params![run.id, run.task_id],
            |row| row.get(0),
        ).optional()?;
        payload.map(|value| serde_json::from_str(&value).map_err(Into::into)).transpose()
    }

    fn goal_recovery_source_is_frozen(payload: &Value, run: &Run) -> bool {
        let matches = |route: &Value| {
            route["harness"] == run.harness
                && route["profile_id"].as_str() == run.profile_id.as_deref()
                && route["model"].as_str() == run.model.as_deref()
        };
        matches(&payload["selected_route"])
            || payload["selection_input"]["routes"]
                .as_array()
                .is_some_and(|routes| routes.iter().any(matches))
    }

    fn goal_recovery_profile_eligible(&self, run: &Run, profile_id: &str) -> Result<bool> {
        if !matches!(run.harness.as_str(), "codex-app" | "claude" | "opencode")
            || run.profile_id.as_deref() == Some(profile_id)
            || self.overseer_session()?["level"] != "auto"
        {
            return Ok(false);
        }
        let profile = match self.profile(profile_id) {
            Ok(p) => p,
            Err(_) => return Ok(false),
        };
        if profile.harness != crate::daemon::profile_harness(&run.harness) {
            return Ok(false);
        }
        let quota = {
            let store = self.store.lock().unwrap();
            if crate::account_selection::allowed_profiles(&store.conn, &run.task_id)?.is_none()
                || crate::account_selection::require_profile(
                    &store.conn,
                    &run.task_id,
                    Some(profile_id),
                )
                .is_err()
            {
                return Ok(false);
            }
            // Only a task with an unpinned selected root is qualified in this
            // slice. Its Continuity successor inherits that same task-level
            // selection; native child runs remain ineligible for goals.
            let pinned: Option<Option<String>> = store
                .conn
                .query_row(
                    "SELECT json_extract(e.payload,'$.selection_input.work.pinned_route')
                 FROM auto_root_intents i JOIN events e ON e.seq=i.decision_event_seq
                 WHERE i.task_id=?1",
                    [&run.task_id],
                    |row| row.get(0),
                )
                .optional()?;
            if pinned.is_none() || pinned.flatten().is_some() {
                return Ok(false);
            }
            let already_limited = limited_in_chain(&store.conn, run, profile_id)?;
            if already_limited {
                return Ok(false);
            }
            let source_identity: Option<String> = run.profile_id.as_deref().and_then(|id| {
                store
                    .conn
                    .query_row(
                        "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
                        [id],
                        |row| row.get(0),
                    )
                    .optional()
                    .ok()
                    .flatten()
            });
            let target_identity: Option<String> = store
                .conn
                .query_row(
                    "SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1",
                    [profile_id],
                    |row| row.get(0),
                )
                .optional()?;
            if source_identity.is_none()
                || target_identity.is_none()
                || source_identity == target_identity
            {
                return Ok(false);
            }
            store.latest_auto_quota(profile_id)?
        };
        let Some(quota) = quota else {
            return Ok(false);
        };
        let model = run.model.as_deref().unwrap_or("default");
        if quota.snapshot.state_for(model, now())
            != crate::auto_quota::QuotaState::ObservedNonExhausted
        {
            return Ok(false);
        }
        // Codex and Claude recheck their native account login. Provider-backed
        // OpenCode has no common login RPC, so its typed identity generation
        // plus fresh provider quota are the account authority at this boundary.
        if run.harness != "opencode" && self.profile_status(profile_id)?["logged_in"] != true {
            return Ok(false);
        }
        if crate::handoff::overseer_target(
            self,
            run,
            &run.harness,
            Some(profile_id.into()),
            run.model.clone(),
        )
        .is_err()
        {
            return Ok(false);
        }
        // profile_status may refresh the selected identity; check it again.
        Ok(crate::account_selection::require_profile(
            &self.store.lock().unwrap().conn,
            &run.task_id,
            Some(profile_id),
        )
        .is_ok())
    }

    /// A same-account model move is qualified only from the root's exact
    /// reviewed decision. Current model-scoped native quota may remove the
    /// selected route, but cannot add a profile, model or capability.
    fn goal_recovery_model_candidate(&self, run: &Run) -> Result<Option<RecoveryTarget>> {
        if run.harness != "claude" || self.overseer_session()?["level"] != "auto" {
            return Ok(None);
        }
        let Some(profile_id) = run.profile_id.as_deref() else {
            return Ok(None);
        };
        let Some(source_model) = run.model.as_deref() else {
            return Ok(None);
        };
        let (generation, payload, quota) = {
            let store = self.store.lock().unwrap();
            crate::account_selection::require_profile(&store.conn, &run.task_id, Some(profile_id))?;
            let row: Option<(Option<i64>, String)> = store
                .conn
                .query_row(
                    "SELECT i.account_generation,e.payload FROM auto_root_intents i
                 JOIN events e ON e.seq=i.decision_event_seq WHERE i.task_id=?1 AND i.run_id=?2",
                    params![run.task_id, run.id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let Some((Some(generation), payload)) = row else {
                return Ok(None);
            };
            let Some(quota) = store.latest_auto_quota(profile_id)? else {
                return Ok(None);
            };
            (generation, serde_json::from_str::<Value>(&payload)?, quota)
        };
        let now_ms = now();
        let scopes = quota.snapshot.blocking_scopes(source_model, now_ms);
        if scopes.is_empty()
            || scopes
                .iter()
                .any(|scope| matches!(scope, crate::auto_quota::QuotaBlockScope::Account))
        {
            return Ok(None);
        }
        let work: crate::auto_select::WorkUnit =
            serde_json::from_value(payload["selection_input"]["work"].clone())?;
        if work.pinned_route.is_some() {
            return Ok(None);
        }
        let selected = &payload["selected_route"];
        if selected["harness"] != run.harness
            || selected["profile_id"] != profile_id
            || selected["model"] != source_model
        {
            return Ok(None);
        }
        let mut routes: Vec<crate::auto_select::Route> =
            serde_json::from_value(payload["selection_input"]["routes"].clone())?;
        if routes.len() > 128 {
            return Ok(None);
        }
        routes.retain(|route| {
            route.harness == run.harness
                && route.profile_id == profile_id
                && route.model != source_model
        });
        for route in &mut routes {
            route.quota =
                crate::auto_select::observed_allowance(Some(&quota.snapshot), &route.model, now_ms);
            route.quota_blocks = quota.snapshot.blocking_scopes(&route.model, now_ms);
        }
        let decision = crate::auto_select::select(&work, &routes);
        let Some(route) = decision
            .selected
            .as_deref()
            .and_then(|id| routes.iter().find(|route| route.id == id))
        else {
            return Ok(None);
        };
        if route.quota != crate::auto_select::Allowance::ObservedNonExhausted {
            return Ok(None);
        }
        if self.profile_status(profile_id)?["logged_in"] != true {
            return Ok(None);
        }
        {
            let store = self.store.lock().unwrap();
            if store.auto_account_generation(profile_id)? != Some(generation)
                || crate::account_selection::require_profile(
                    &store.conn,
                    &run.task_id,
                    Some(profile_id),
                )
                .is_err()
            {
                return Ok(None);
            }
        }
        if crate::handoff::overseer_target(
            self,
            run,
            &run.harness,
            Some(profile_id.into()),
            Some(route.model.clone()),
        )
        .is_err()
        {
            return Ok(None);
        }
        Ok(Some(RecoveryTarget {
            harness: run.harness.clone(),
            route_id: Some(route.id.clone()),
            profile: profile_id.into(),
            model: route.model.clone(),
            endpoint: None,
            pool_id: None,
        }))
    }

    /// Cross-harness recovery is restricted to an authoritative Claude
    /// account-wide stop and a fresh Codex app-server route already present
    /// in the root's reviewed decision. It cannot create or refresh a route.
    fn goal_recovery_cross_harness_candidate(&self, run: &Run) -> Result<Option<RecoveryTarget>> {
        if run.harness != "claude" || self.overseer_session()?["level"] != "auto" {
            return Ok(None);
        }
        let Some(source_profile) = run.profile_id.as_deref() else {
            return Ok(None);
        };
        let Some(source_model) = run.model.as_deref() else {
            return Ok(None);
        };
        let (payload, source_quota) = {
            let store = self.store.lock().unwrap();
            crate::account_selection::require_profile(
                &store.conn,
                &run.task_id,
                Some(source_profile),
            )?;
            let Some(quota) = store.latest_auto_quota(source_profile)? else {
                return Ok(None);
            };
            drop(store);
            let Some(payload) = self.goal_recovery_root_decision(run)? else {
                return Ok(None);
            };
            (payload, quota)
        };
        let now_ms = now();
        if source_quota.snapshot.state_for(source_model, now_ms)
            != crate::auto_quota::QuotaState::Exhausted
            || !source_quota
                .snapshot
                .blocking_scopes(source_model, now_ms)
                .iter()
                .any(|scope| matches!(scope, crate::auto_quota::QuotaBlockScope::Account))
        {
            return Ok(None);
        }
        let work: crate::auto_select::WorkUnit =
            serde_json::from_value(payload["selection_input"]["work"].clone())?;
        let Ok((sandbox, approval)) = crate::handoff::frozen_auto_policy(self, run) else {
            return Ok(None);
        };
        let policy_matches_work = matches!(
            (work.min_sandbox, work.max_sandbox, sandbox.as_str()),
            (crate::auto_select::Sandbox::WorkspaceWrite,
             crate::auto_select::Sandbox::WorkspaceWrite, "workspace-write")
                | (crate::auto_select::Sandbox::ReadOnly,
                   crate::auto_select::Sandbox::ReadOnly, "read-only")
        );
        if !policy_matches_work { return Ok(None); }
        if work.pinned_route.is_some() {
            return Ok(None);
        }
        if !Self::goal_recovery_source_is_frozen(&payload, run) {
            return Ok(None);
        }
        let mut routes: Vec<crate::auto_select::Route> =
            serde_json::from_value(payload["selection_input"]["routes"].clone())?;
        if routes.len() > 128 {
            return Ok(None);
        }
        routes.retain(|route| route.harness == "codex-app" && route.profile_id != source_profile);
        for route in &mut routes {
            let quota = self
                .store
                .lock()
                .unwrap()
                .latest_auto_quota(&route.profile_id)?;
            route.quota = crate::auto_select::observed_allowance(
                quota.as_ref().map(|value| &value.snapshot),
                &route.model,
                now_ms,
            );
            route.quota_blocks = quota
                .as_ref()
                .map(|value| value.snapshot.blocking_scopes(&route.model, now_ms))
                .unwrap_or_default();
        }
        let decision = crate::auto_select::select(&work, &routes);
        let Some(route) = decision
            .selected
            .as_deref()
            .and_then(|id| routes.iter().find(|route| route.id == id))
            .cloned()
        else {
            return Ok(None);
        };
        if route.quota != crate::auto_select::Allowance::ObservedNonExhausted {
            return Ok(None);
        }
        let expected_generation = payload["evidence"]
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item["profile_id"] == route.profile_id)
            })
            .and_then(|item| item["account_generation"].as_i64());
        let Some(expected_generation) = expected_generation else {
            return Ok(None);
        };
        let profile = match self.profile(&route.profile_id) {
            Ok(profile) => profile,
            Err(_) => return Ok(None),
        };
        if profile.harness != "codex"
            || self.profile_status(&route.profile_id)?["logged_in"] != true
        {
            return Ok(None);
        }
        {
            let store = self.store.lock().unwrap();
            if store.auto_account_generation(&route.profile_id)? != Some(expected_generation)
                || crate::account_selection::require_profile(
                    &store.conn,
                    &run.task_id,
                    Some(&route.profile_id),
                )
                .is_err()
                || store
                    .latest_auto_quota(&route.profile_id)?
                    .is_none_or(|quota| {
                        quota.snapshot.state_for(&route.model, now())
                            != crate::auto_quota::QuotaState::ObservedNonExhausted
                    })
            {
                return Ok(None);
            }
        }
        if crate::handoff::frozen_auto_codex_target(
            self,
            run,
            route.profile_id.clone(),
            route.model.clone(),
            &sandbox,
            &approval,
        )
        .is_err()
        {
            return Ok(None);
        }
        Ok(Some(RecoveryTarget {
            harness: route.harness.clone(),
            route_id: Some(route.id.clone()),
            profile: route.profile_id,
            model: route.model,
            endpoint: None,
            pool_id: None,
        }))
    }

    /// A credential-free local OpenCode route has no provider allowance. It
    /// may receive a proven account-wide stop in a reviewed recovery lineage
    /// only when the original Auto decision contains the exact read-only route.
    fn goal_recovery_local_candidate(&self, run: &Run) -> Result<Option<RecoveryTarget>> {
        if !matches!(run.harness.as_str(), "claude" | "codex-app")
            || self.overseer_session()?["level"] != "auto"
        {
            return Ok(None);
        }
        let Some(source_profile) = run.profile_id.as_deref() else {
            return Ok(None);
        };
        let Some(source_model) = run.model.as_deref() else {
            return Ok(None);
        };
        let (payload, source_quota, exact_codex_limit) = {
            let store = self.store.lock().unwrap();
            crate::account_selection::require_profile(
                &store.conn,
                &run.task_id,
                Some(source_profile),
            )?;
            let Some(quota) = store.latest_auto_quota(source_profile)? else {
                return Ok(None);
            };
            let exact_codex_limit = run.harness == "codex-app"
                && run.status == "failed"
                && store.conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM events WHERE run_id=?1 AND kind='error'
                     AND source='harness' AND confidence='exact'
                     AND json_extract(payload,'$.class') IN ('rate_limit','quota'))",
                    [&run.id],
                    |row| row.get::<_, bool>(0),
                )?;
            drop(store);
            let Some(payload) = self.goal_recovery_root_decision(run)? else {
                return Ok(None);
            };
            (payload, quota, exact_codex_limit)
        };
        let now_ms = now();
        let observed_account_limit = source_quota.snapshot.state_for(source_model, now_ms)
            == crate::auto_quota::QuotaState::Exhausted
            && source_quota
                .snapshot
                .blocking_scopes(source_model, now_ms)
                .iter()
                .any(|scope| matches!(scope, crate::auto_quota::QuotaBlockScope::Account));
        if !observed_account_limit && !exact_codex_limit {
            return Ok(None);
        }
        let work: crate::auto_select::WorkUnit =
            serde_json::from_value(payload["selection_input"]["work"].clone())?;
        let Ok((sandbox, approval)) = crate::handoff::frozen_auto_policy(self, run) else {
            return Ok(None);
        };
        let policy_matches_work = matches!(
            (work.min_sandbox, work.max_sandbox, sandbox.as_str(), approval.as_str()),
            (crate::auto_select::Sandbox::ReadOnly, crate::auto_select::Sandbox::ReadOnly,
                "read-only", "never")
                | (crate::auto_select::Sandbox::WorkspaceWrite,
                   crate::auto_select::Sandbox::WorkspaceWrite, "workspace-write", "never")
        );
        if work.pinned_route.is_some() || work.requires_approvals || !policy_matches_work {
            return Ok(None);
        }
        if !Self::goal_recovery_source_is_frozen(&payload, run) {
            return Ok(None);
        }
        let routes: Vec<crate::auto_select::Route> =
            serde_json::from_value(payload["selection_input"]["routes"].clone())?;
        if routes.len() > 128 {
            return Ok(None);
        }
        let local = routes
            .into_iter()
            .filter(|route| {
                route.harness == "opencode"
                    && route.profile_id != source_profile
                    && route.pool_id.starts_with("local-endpoint/")
                    && !route.unresolved_quota_pool_identity
            })
            .collect::<Vec<_>>();
        let Some(selected) = crate::auto_select::select(&work, &local).selected else {
            return Ok(None);
        };
        let Some(route) = local.into_iter().find(|route| route.id == selected) else {
            return Ok(None);
        };
        let profile = match self.profile(&route.profile_id) {
            Ok(profile) => profile,
            Err(_) => return Ok(None),
        };
        if profile.harness != "opencode" || profile.is_system {
            return Ok(None);
        }
        {
            let store = self.store.lock().unwrap();
            if crate::account_selection::require_profile(
                &store.conn,
                &run.task_id,
                Some(&route.profile_id),
            )
            .is_err()
                || store.auto_pool_claimed(&route.pool_id)?
            {
                return Ok(None);
            }
        }
        let workspace = self.workspace(&run.workspace_id)?;
        if crate::auto_opencode::auto_local_inline_config_with_policy(
            &profile,
            std::path::Path::new(&workspace.path),
            &route.model,
            &route.endpoint,
            &sandbox,
            &approval,
        )
        .is_err()
            || crate::auto_opencode::probe_local_endpoint(&route.endpoint)
                != crate::auto_opencode::EndpointProbe::Reachable
        {
            return Ok(None);
        }
        if crate::handoff::frozen_auto_opencode_target(
            self,
            run,
            route.profile_id.clone(),
            route.model.clone(),
            &route.endpoint,
            &sandbox,
            &approval,
        )
        .is_err()
        {
            return Ok(None);
        }
        Ok(Some(RecoveryTarget {
            harness: route.harness,
            route_id: Some(route.id),
            profile: route.profile_id,
            model: route.model,
            endpoint: Some(route.endpoint),
            pool_id: Some(route.pool_id),
        }))
    }

    fn goal_recovery_target_eligible(&self, run: &Run, target: &RecoveryTarget) -> Result<bool> {
        if target.harness != run.harness {
            if target.harness == "opencode" {
                return Ok(self
                    .goal_recovery_local_candidate(run)?
                    .is_some_and(|candidate| {
                        candidate.harness == target.harness
                            && candidate.route_id == target.route_id
                            && candidate.profile == target.profile
                            && candidate.model == target.model
                            && candidate.endpoint == target.endpoint
                            && candidate.pool_id == target.pool_id
                    }));
            }
            return Ok(self
                .goal_recovery_cross_harness_candidate(run)?
                .is_some_and(|candidate| {
                    candidate.harness == target.harness
                        && candidate.route_id == target.route_id
                        && candidate.profile == target.profile
                        && candidate.model == target.model
                }));
        }
        if run.profile_id.as_deref() == Some(target.profile.as_str()) {
            return Ok(self
                .goal_recovery_model_candidate(run)?
                .is_some_and(|candidate| {
                    candidate.profile == target.profile
                        && candidate.model == target.model
                        && (target.route_id.is_none() || candidate.route_id == target.route_id)
                }));
        }
        Ok(run.model.as_deref() == Some(target.model.as_str())
            && self.goal_recovery_profile_eligible(run, &target.profile)?)
    }

    fn goal_recovery_candidate(&self, run: &Run) -> Result<Option<RecoveryTarget>> {
        if let Some(target) = self.goal_recovery_model_candidate(run)? {
            return Ok(Some(target));
        }
        let ids = crate::account_selection::allowed_profiles(
            &self.store.lock().unwrap().conn,
            &run.task_id,
        )?;
        let Some(ids) = ids else {
            return Ok(None);
        };
        for id in ids {
            if self.goal_recovery_profile_eligible(run, &id)? {
                let Some(model) = run.model.clone() else {
                    continue;
                };
                return Ok(Some(RecoveryTarget {
                    harness: run.harness.clone(),
                    route_id: None,
                    profile: id,
                    model,
                    endpoint: None,
                    pool_id: None,
                }));
            }
        }
        if let Some(target) = self.goal_recovery_cross_harness_candidate(run)? {
            return Ok(Some(target));
        }
        if let Some(target) = self.goal_recovery_local_candidate(run)? {
            return Ok(Some(target));
        }
        Ok(None)
    }

    fn goal_recovery_no_route_reason(&self, run: &Run) -> Result<String> {
        let store = self.store.lock().unwrap();
        let selected = crate::account_selection::allowed_profiles(&store.conn, &run.task_id)?;
        let pinned: Option<Option<String>> = store
            .conn
            .query_row(
                "SELECT json_extract(e.payload,'$.selection_input.work.pinned_route')
             FROM auto_root_intents i JOIN events e ON e.seq=i.decision_event_seq
             WHERE i.task_id=?1",
                [&run.task_id],
                |row| row.get(0),
            )
            .optional()?;
        let alternatives: Vec<&str> = selected
            .as_ref()
            .into_iter()
            .flatten()
            .map(String::as_str)
            .filter(|id| run.profile_id.as_deref() != Some(*id))
            .collect();
        let mut selected_pool_exhausted = !alternatives.is_empty();
        for id in &alternatives {
            let observation = store.latest_auto_quota(id)?;
            if !observation.is_some_and(|quota| {
                quota
                    .snapshot
                    .state_for(run.model.as_deref().unwrap_or("default"), now())
                    == crate::auto_quota::QuotaState::Exhausted
            }) {
                selected_pool_exhausted = false;
                break;
            }
        }
        let source_quota = run
            .profile_id
            .as_deref()
            .and_then(|profile| store.latest_auto_quota(profile).ok().flatten());
        let source_model = run.model.as_deref().unwrap_or("default");
        let source_state = source_quota
            .as_ref()
            .map(|quota| quota.snapshot.state_for(source_model, now()));
        let source_scopes = source_quota
            .as_ref()
            .map(|quota| quota.snapshot.blocking_scopes(source_model, now()))
            .unwrap_or_default();
        let why = if pinned.flatten().is_some() {
            "This goal has a pinned route, so automatic recovery cannot switch its account or model."
        } else if source_state == Some(crate::auto_quota::QuotaState::Exhausted)
            && source_scopes
                .iter()
                .any(|scope| matches!(scope, crate::auto_quota::QuotaBlockScope::Account))
        {
            "The selected account's native allowance is exhausted, so another model on that account is not eligible."
        } else if source_state == Some(crate::auto_quota::QuotaState::Exhausted)
            && !source_scopes.is_empty()
        {
            "The stopped model has a native scoped limit, but no other model in the reviewed route set meets this goal's requirements."
        } else if selected.as_ref().is_some_and(|ids| {
            ids.iter()
                .all(|id| run.profile_id.as_deref() == Some(id.as_str()))
        }) {
            "No other reviewed model or account has fresh verified allowance for automatic recovery."
        } else if selected.is_none() {
            "This goal's task has no reviewed account selection for automatic recovery."
        } else if selected_pool_exhausted {
            "Every other selected account's allowance is exhausted for this goal's model."
        } else {
            "No other selected account is confirmed signed in, available, and compatible with this goal's permissions."
        };
        Ok(format!(
            "{why} Choose a route or wait for allowance to reset."
        ))
    }

    /// Called with handoff's predecessor queue gate held. A clear, owner Stop,
    /// hold, lower Overseer level or changed account identity must invalidate
    /// the pending effect before shared booking or process launch.
    pub(crate) fn require_goal_recovery_handoff(
        &self,
        run: &Run,
        profile_id: Option<&str>,
        model: Option<&str>,
        harness: &str,
        route_id: &str,
        endpoint: Option<&str>,
        pool_id: Option<&str>,
        revision: i64,
        failed_turn: &str,
    ) -> Result<()> {
        let store = self.store.lock().unwrap();
        let goal =
            read(&store, &run.id)?.ok_or_else(|| anyhow!("goal was cleared before recovery"))?;
        let last = store.turns(&run.id)?.last().cloned();
        let paused: bool = store
            .conn
            .query_row(
                "SELECT paused FROM queue_states WHERE run_id=?1",
                [&run.id],
                |row| row.get(0),
            )
            .unwrap_or(false);
        if goal.phase != "recovery_pending"
            || goal.state != "paused"
            || goal.revision != revision
            || goal.turn != failed_turn
            || goal.recovery_class.as_deref() != Some("usage_limit")
            || goal.recovery_profile.as_deref() != profile_id
            || goal.recovery_model.as_deref().or(run.model.as_deref()) != model
            || goal.recovery_harness.as_deref().unwrap_or(&run.harness) != harness
            || goal.recovery_route_id.as_deref().unwrap_or("") != route_id
            || goal.recovery_endpoint.as_deref() != endpoint
            || goal.recovery_pool_id.as_deref() != pool_id
            || now() >= goal.expires_ms
            || goal.continuations > goal.limit
            || last
                .as_ref()
                .is_none_or(|turn| turn.id != goal.turn || turn.status != "failed")
            || run.status != "failed"
            || paused
            || run
                .attention
                .as_ref()
                .is_some_and(|a| a["kind"] == "permission")
        {
            bail!("goal recovery changed or was stopped before successor admission");
        }
        drop(store);
        if self.hold_of(&run.id).is_some() {
            bail!("the owner held the goal before recovery");
        }
        let target = RecoveryTarget {
            harness: harness.into(),
            route_id: (!route_id.is_empty()).then(|| route_id.into()),
            profile: profile_id.unwrap_or("").into(),
            model: model.unwrap_or("").into(),
            endpoint: endpoint.map(str::to_string),
            pool_id: pool_id.map(str::to_string),
        };
        if !self.goal_recovery_target_eligible(run, &target)? {
            bail!("the selected successor account, model or permission is no longer eligible");
        }
        Ok(())
    }

    fn goal_recovery_test_gate(&self, run_id: &str) -> Result<()> {
        // Synthetic boundary seam: append every arriving attempt, then stop
        // it before handoff takes its effect locks. Never enabled without the
        // isolated network fixture flag.
        if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_some() {
            if let Some(path) = crate::test_hooks::var_os("OVERSEER_TEST_GOAL_RECOVERY_GATE") {
                if let Ok(harness) = crate::test_hooks::var("OVERSEER_TEST_GOAL_RECOVERY_GATE_HARNESS") {
                    if self.run(run_id)?.harness != harness {
                        return Ok(());
                    }
                }
                let path = std::path::PathBuf::from(path);
                writeln!(
                    std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(path.with_extension("ready"))?,
                    "{run_id}"
                )?;
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
                while !path.exists() {
                    if std::time::Instant::now() >= deadline {
                        bail!("fixture goal recovery gate was not released");
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
            }
        }
        Ok(())
    }

    fn agent_goal_recover_attempt(
        self: &Arc<Self>,
        run_id: &str,
        target: &crate::handoff::Target,
        route_id: &str,
        endpoint: Option<&str>,
        pool_id: Option<&str>,
        revision: i64,
        failed_turn: &str,
    ) -> Result<()> {
        self.goal_recovery_test_gate(run_id)?;
        let attempt_gate = self.work_unit_gate(&format!("goal-recovery:{run_id}"));
        let _attempt_guard = attempt_gate.lock().unwrap();
        {
            let store = self.store.lock().unwrap();
            let still_current = read(&store, run_id)?.is_some_and(|goal| {
                goal.phase == "recovery_pending"
                    && goal.revision == revision
                    && goal.turn == failed_turn
            });
            if !still_current {
                return Ok(());
            }
        }
        match crate::handoff::goal_handoff(
            self,
            &self.run(run_id)?,
            target,
            route_id,
            endpoint,
            pool_id,
            revision,
            failed_turn,
        ) {
            Ok(_) => Ok(()),
            Err(error) => {
                let gate = self.work_unit_gate(&format!("queue:{run_id}"));
                let _guard = gate.lock().unwrap();
                let store = self.store.lock().unwrap();
                if let Some(mut goal) = read(&store, run_id)?.filter(|g| {
                    g.phase == "recovery_pending" && g.revision == revision && g.turn == failed_turn
                }) {
                    goal.phase = "stopped".into();
                    goal.reason=format!("Recovery could not start: {error:#}. Choose another eligible account or wait for allowance to reset.");
                    write(&store, &goal)?;
                }
                Err(error)
            }
        }
    }

    fn agent_goal_recover(
        self: &Arc<Self>,
        run_id: &str,
        harness: &str,
        route_id: &str,
        profile_id: &str,
        model: &str,
        endpoint: Option<&str>,
        pool_id: Option<&str>,
        revision: i64,
        failed_turn: &str,
    ) -> Result<()> {
        let run = self.run(run_id)?;
        let target_result = (|| -> Result<crate::handoff::Target> {
            let target = if harness == run.harness {
                crate::handoff::overseer_target(
                    self,
                    &run,
                    harness,
                    Some(profile_id.into()),
                    Some(model.into()),
                )?
            } else if harness == "opencode" {
                let settings = crate::continuity::settings();
                let model_allowed = settings.allowed_local_models.as_ref().is_none_or(|allowed|
                    allowed.iter().any(|candidate| candidate == model
                        || model.strip_prefix("ollama/") == Some(candidate.as_str())));
                if !settings.enabled || !settings.local_fallback_enabled || !model_allowed
                    || !settings.allows_profile(profile_id)
                    || self.overseer_session()?["level"] != "auto"
                    || self.hold_of(run_id).is_some()
                {
                    bail!("reserved local recovery is no longer allowed");
                }
                crate::account_selection::require_profile(
                    &self.store.lock().unwrap().conn, &run.task_id, Some(profile_id),
                )?;
                let (sandbox, approval) = crate::handoff::frozen_auto_policy(self, &run)?;
                crate::handoff::frozen_auto_opencode_target(
                    self,
                    &run,
                    profile_id.into(),
                    model.into(),
                    endpoint.ok_or_else(|| anyhow!("local recovery endpoint missing"))?,
                    &sandbox,
                    &approval,
                )?
            } else {
                let launch: Option<String> = self.store.lock().unwrap().conn.query_row(
                    "SELECT launch FROM runs WHERE id=?1", [&run.id], |row| row.get(0)
                )?;
                let launch: Value = launch.as_deref().and_then(|value| serde_json::from_str(value).ok())
                    .ok_or_else(|| anyhow!("source Auto launch policy is unavailable"))?;
                let generic = launch.get("generic").unwrap_or(&launch);
                let sandbox = generic["sandbox"].as_str()
                    .ok_or_else(|| anyhow!("source Auto sandbox is unavailable"))?;
                let approval = generic["approval"].as_str()
                    .ok_or_else(|| anyhow!("source Auto approval policy is unavailable"))?;
                crate::handoff::frozen_auto_codex_target(
                    self,
                    &run,
                    profile_id.into(),
                    model.into(),
                    sandbox,
                    approval,
                )?
            };
            Ok(target)
        })();
        let target = match target_result {
            Ok(target) => target,
            Err(error) if harness == "opencode" => {
                let settled = crate::successor_admission::settle_refused_local_replay(
                    &self.store.lock().unwrap(), &run, &error.to_string(),
                )?;
                if settled {
                    bail!("reserved local recovery was refused and settled: {error}");
                }
                return Err(error);
            }
            Err(error) => return Err(error),
        };
        if crate::test_hooks::var_os("OVERSEER_TEST_NET").is_some()
            && crate::test_hooks::var("OVERSEER_TEST_GOAL_RECOVERY_RACE").as_deref() == Ok("2")
        {
            let gate = std::path::PathBuf::from(
                crate::test_hooks::var_os("OVERSEER_TEST_GOAL_RECOVERY_GATE")
                    .ok_or_else(|| anyhow!("fixture recovery race needs a gate"))?,
            );
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(gate.with_extension("spawned"))
            {
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => return Ok(()),
                Err(error) => return Err(error.into()),
            }
            for _ in 0..2 {
                let daemon = self.clone();
                let run_id = run_id.to_string();
                let route_id = route_id.to_string();
                let endpoint = endpoint.map(str::to_string);
                let pool_id = pool_id.map(str::to_string);
                let failed_turn = failed_turn.to_string();
                let target = target.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = daemon.agent_goal_recover_attempt(
                        &run_id,
                        &target,
                        &route_id,
                        endpoint.as_deref(),
                        pool_id.as_deref(),
                        revision,
                        &failed_turn,
                    );
                });
            }
            Ok(())
        } else {
            self.agent_goal_recover_attempt(
                run_id,
                &target,
                route_id,
                endpoint,
                pool_id,
                revision,
                failed_turn,
            )
        }
    }

    pub(super) fn agent_goal_read_result(
        &self,
        p: &Value,
        origin: &super::session::NativeOrigin,
    ) -> Result<String> {
        let run_id = p["agent"]
            .as_str()
            .ok_or_else(|| anyhow!("agent required"))?;
        let revision = p["goal"]["revision"]
            .as_i64()
            .ok_or_else(|| anyhow!("goal revision required"))?;
        let work_id = p["goal"]["turn_id"]
            .as_str()
            .ok_or_else(|| anyhow!("work turn required"))?;
        let answer = p["result"]
            .as_str()
            .filter(|a| matches!(*a, "holds" | "not_yet"))
            .ok_or_else(|| anyhow!("choose holds or not_yet"))?;
        let reason = p["reason"]
            .as_str()
            .filter(|r| !r.trim().is_empty() && r.len() <= 4096)
            .ok_or_else(|| anyhow!("bounded read reason required"))?;
        let gate = self.work_unit_gate(&format!("queue:{run_id}"));
        let _guard = gate.lock().unwrap();
        let store = self.store.lock().unwrap();
        let mut goal = read(&store, run_id)?.ok_or_else(|| anyhow!("read goal unavailable"))?;
        let checker = origin.turn["id"]
            .as_str()
            .ok_or_else(|| anyhow!("native checker turn unavailable"))?;
        let session_run = origin.session["run_id"].as_str();
        let work = store
            .turn(work_id)?
            .ok_or_else(|| anyhow!("work turn unavailable"))?;
        let latest = store.turns(run_id)?.last().cloned();
        if goal.kind != "read"
            || goal.revision != revision
            || goal.phase != "reading"
            || goal.turn != work_id
            || goal.checker_turn.as_deref() != Some(checker)
            || goal.read_result.is_some()
            || origin.cause != "goal_read"
            || session_run != Some(origin.caller_run.as_str())
            || work.run_id != run_id
            || work.status != "completed"
            || work.ended_ms.is_none()
            || latest.is_none_or(|turn| turn.id != work_id)
            || now() >= goal.expires_ms
        {
            bail!("read goal changed or native checker has no current captured authority");
        }
        if !p["blocked_part"].is_null() && answer != "not_yet" {
            bail!("only a not_yet result may set aside a blocked part");
        }
        let blocked = checked_agent_dependency(&store, &goal, &p["blocked_part"], checker)?;
        goal.read_result = Some(json!({"answer":answer,"reason":reason,"blocked_part":blocked}));
        write(&store, &goal)?;
        Ok(format!("Recorded {answer} for the exact current goal read; it settles when this native turn completes."))
    }

    fn agent_goal_read_tick(self: &Arc<Self>, goal: &mut Goal) -> Result<()> {
        let run_id = &goal.run_id;
        if goal.phase == "read_wait" {
            let session = self.overseer_session()?;
            let reason = if session["run_id"].is_null() {
                Some("Waiting for an existing Overseer session to read the work.")
            } else if self.self_started_today() >= self.cap_of() {
                Some("Waiting for Overseer's self-start cap before reading the work.")
            } else {
                None
            };
            if let Some(reason) = reason {
                if goal.state != "waiting_on_you" || goal.reason != reason {
                    goal.state = "waiting_on_you".into();
                    goal.reason = reason.into();
                    write(&self.store.lock().unwrap(), goal)?;
                }
                return Ok(());
            }
            let overseer = session["run_id"].as_str().unwrap();
            if crate::daemon::ACTIVE.contains(&self.run(overseer)?.status.as_str()) {
                return Ok(());
            }
            let _publication = super::session::native_turn_start_guard()?;
            // Recheck after taking the same publication gate as other native
            // turns. The callback waits on it until checker identity is saved.
            let session = self.overseer_session()?;
            let Some(overseer) = session["run_id"].as_str() else {
                return Ok(());
            };
            if self.self_started_today() >= self.cap_of()
                || crate::daemon::ACTIVE.contains(&self.run(overseer)?.status.as_str())
            {
                return Ok(());
            }
            let work = self.finished_work(run_id, 64 * 1024)?;
            let active=goal.parts.iter().filter(|part|part.state=="active")
                .map(|part|json!({"id":part.id,"condition":part.condition,"dependency_id":part.dependency_id}))
                .collect::<Vec<_>>();
            let prompt=format!("Read the actual finished work for agent {run_id}. Decide whether this exact goal condition holds: {}\nGoal revision: {}\nEnded work turn: {}\nOwner-frozen active parts: {}\nUse check_in with agent, result holds or not_yet, a concrete reason, and goal {{revision, turn_id}}. A not_yet result may nominate one frozen dependency with blocked_part {{id, dependency_id}}; the daemon verifies it. Ordinary done prose is not a goal answer.\nFinished work: {}",
                goal.condition,goal.revision,goal.turn,serde_json::to_string(&active)?,serde_json::to_string_pretty(&work)?);
            let started = self.overseer_turn_with_cause(
                &session,
                &prompt,
                session["harness"].as_str().unwrap_or("claude"),
                session["model"].as_str(),
                "goal_read",
            )?;
            goal.checker_turn = started["turn"].as_str().map(str::to_string);
            if goal.checker_turn.is_none() {
                bail!("native read checker had no turn");
            }
            goal.read_result = None;
            goal.phase = "reading".into();
            goal.state = "working".into();
            goal.reason = "Overseer is reading the finished work.".into();
            write(&self.store.lock().unwrap(), goal)?;
            return Ok(());
        }
        if goal.phase != "reading" {
            return Ok(());
        }
        let Some(checker) = goal.checker_turn.as_deref() else {
            return Ok(());
        };
        let checker_turn = self
            .store
            .lock()
            .unwrap()
            .turn(checker)?
            .ok_or_else(|| anyhow!("native read checker turn unavailable"))?;
        if checker_turn.ended_ms.is_none() {
            return Ok(());
        }
        let answer = goal.read_result.clone();
        if checker_turn.status != "completed" || answer.is_none() {
            goal.phase = "stopped".into();
            goal.state = "paused".into();
            goal.reason = "Overseer did not complete one exact native read answer.".into();
            write(&self.store.lock().unwrap(), goal)?;
            return Ok(());
        }
        let answer = answer.unwrap();
        let result = answer["answer"].as_str().unwrap_or("");
        let reason = answer["reason"].as_str().unwrap_or("").to_string();
        let blocked = answer["blocked_part"].clone();
        goal.checks.push(
            json!({"goal_revision":goal.revision,"run_id":run_id,"turn_id":goal.turn,
            "checker_turn_id":checker,"answer":result,"reason":reason,"blocked_part":blocked}),
        );
        if result == "holds" {
            for part in goal.parts.iter_mut().filter(|part| part.state == "active") {
                part.state = "done".into();
            }
            goal.state = if goal.parts.iter().any(|part| part.state == "blocked") {
                "partial"
            } else {
                "done"
            }
            .into();
            goal.phase = "stopped".into();
            goal.reason = reason;
            write(&self.store.lock().unwrap(), goal)?;
            self.ensure_agent_goal_needs_card(goal)?;
        } else {
            if let Some(id) = blocked["id"].as_str() {
                let part = goal
                    .parts
                    .iter_mut()
                    .find(|part| part.id == id && part.state == "active")
                    .ok_or_else(|| anyhow!("blocked goal part changed before settlement"))?;
                part.state = "blocked".into();
                part.reason = reason.clone();
                part.evidence = reason.clone();
                part.blocked_ms = Some(now());
                part.need = blocked.as_object().map(|_| blocked.clone());
            }
            if goal.continuations == 0 || goal.progress != goal.last_progress {
                goal.streak = 0;
            } else if reason == goal.last_reason {
                goal.streak += 1;
            } else {
                goal.streak = 1;
            }
            goal.last_reason = reason.clone();
            goal.last_progress = goal.progress.clone();
            if goal.continuations >= goal.limit || goal.streak >= 3 {
                goal.state = "stuck".into();
                goal.phase = "stopped".into();
                goal.reason = if goal.streak >= 3 {
                    "No progress after three tries.".into()
                } else {
                    format!("Continuation limit reached after {} tries.", goal.limit)
                };
                write(&self.store.lock().unwrap(), goal)?;
            } else {
                let active = goal
                    .parts
                    .iter()
                    .filter(|part| part.state == "active")
                    .map(|part| format!("{}: {}", part.id, part.condition))
                    .collect::<Vec<_>>()
                    .join("; ");
                let text = if active.is_empty() {
                    format!(
                        "From Overseer: Goal: {} Not yet: {} Keep going.",
                        goal.condition, reason
                    )
                } else {
                    format!("From Overseer: Goal: {} Not yet: {} Continue only these active parts: {}. Do not retry any set-aside part.",goal.condition,reason,active)
                };
                enqueue(&self.store.lock().unwrap(), goal, "work", &text)?;
                self.ensure_agent_goal_needs_card(goal)?;
            }
        }
        Ok(())
    }
    pub fn agent_goal_get(&self, run: &str) -> Result<Value> {
        let store = self.store.lock().unwrap();
        let goal = read(&store, run)?.ok_or_else(|| anyhow!("agent has no goal"))?;
        let current = store.run(run)?;
        let held = store
            .conn
            .prepare("SELECT 1 FROM holds WHERE run_id=?1")?
            .exists([run])?;
        let paused = store
            .conn
            .prepare("SELECT 1 FROM queue_states WHERE run_id=?1 AND paused=1")?
            .exists([run])?;
        Ok(observed_public(
            &goal,
            current.as_ref().map(|r| r.status.as_str()),
            held,
            paused,
        ))
    }
    pub fn agent_goal_set(self: &Arc<Self>, p: &Value) -> Result<Value> {
        let run = p["run_id"]
            .as_str()
            .ok_or_else(|| anyhow!("run_id required"))?;
        let actual = self.run(run)?;
        self.validate_follow_up_target(&actual)?;
        if actual.parent_run_id.is_some()
            || self.run_role(run) != "agent"
            || !matches!(
                actual.harness.as_str(),
                "codex-app" | "claude" | "opencode" | "opencode-serve" | "generic"
            )
        {
            bail!("goals currently require a top-level Codex app-server, Claude, OpenCode, or generic agent; other harnesses are not available yet");
        }
        let condition = p["condition"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 4096)
            .ok_or_else(|| anyhow!("a bounded goal condition is required"))?;
        let kind = p["check"]["kind"].as_str().unwrap_or("");
        if actual.harness == "claude" && kind == "command" {
            bail!("Claude command checks are not yet qualified; choose read or owner checking");
        }
        if actual.harness == "generic" && kind == "command" {
            bail!("generic programs cannot report a native command result; choose read or owner checking");
        }
        if matches!(actual.harness.as_str(), "opencode" | "opencode-serve") && kind == "command" {
            bail!("OpenCode command checks are not yet qualified; choose read or owner checking");
        }
        let command = match kind {
            "owner" => {
                if p["check"].as_object().is_none_or(|check| check.len() != 1) {
                    bail!("owner checks take no command or execution mode");
                }
                ""
            }
            "read" => {
                if p["check"].as_object().is_none_or(|check| check.len() != 1) {
                    bail!("read checks take no command or execution mode");
                }
                ""
            }
            "command" => {
                if p["check"]["execution"] != "harness" {
                    bail!("choose explicit harness command execution; checks use additional turns and normal permissions");
                }
                p["check"]["command"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty() && s.len() <= 8192)
                    .ok_or_else(|| anyhow!("an exact owner command is required"))?
            }
            _ => bail!("choose command, read, or explicit owner checking"),
        };
        let mut text_repair = None;
        let repair = if p["repair"].is_null() {
            None
        } else {
            let spec = p["repair"]
                .as_object()
                .ok_or_else(|| anyhow!("repair must be an owner-approved object"))?;
            if kind != "command" {
                bail!("repairs require a command goal");
            }
            let path = p["repair"]["path"]
                .as_str()
                .ok_or_else(|| anyhow!("repair path required"))?;
            match p["repair"]["kind"].as_str() {
                Some("create_directory") if spec.len() == 2 => {
                    if !repair_name(path) {
                        bail!("repair path must be one normalized, non-hidden worktree directory name");
                    }
                    Some(DirectoryRepair { path: path.into() })
                }
                Some("replace_exact_text") if spec.len() == 5 => {
                    if !repair_file_name(path) {
                        bail!("repair path must be one normalized, non-hidden direct worktree file name");
                    }
                    let before = p["repair"]["before_sha256"]
                        .as_str()
                        .filter(|v| valid_sha256(v))
                        .ok_or_else(|| {
                            anyhow!("repair before_sha256 must be a lowercase SHA-256")
                        })?;
                    let after = p["repair"]["after_sha256"]
                        .as_str()
                        .filter(|v| valid_sha256(v))
                        .ok_or_else(|| {
                            anyhow!("repair after_sha256 must be a lowercase SHA-256")
                        })?;
                    let replacement = p["repair"]["replacement"]
                        .as_str()
                        .filter(|v| v.len() <= 8192)
                        .ok_or_else(|| anyhow!("repair replacement must be bounded UTF-8 text"))?;
                    if sha256(replacement.as_bytes()) != after {
                        bail!("repair replacement does not match after_sha256");
                    }
                    text_repair = Some(TextRepair {
                        path: path.into(),
                        before_sha256: before.into(),
                        after_sha256: after.into(),
                        replacement: replacement.into(),
                    });
                    None
                }
                _ => bail!(
                    "only an explicit create_directory or replace_exact_text repair is supported"
                ),
            }
        };
        if (repair.is_some() || text_repair.is_some())
            && !repair_write_allowed(&self.store.lock().unwrap(), run)?
        {
            bail!("an approved repair cannot widen this agent's read-only permissions");
        }
        let limit = match p["limits"].get("continuations") {
            None => 20,
            Some(value) => value
                .as_i64()
                .ok_or_else(|| anyhow!("integer continuation limit required"))?,
        };
        let duration = match p["limits"].get("duration_ms") {
            None => 4 * 60 * 60 * 1000,
            Some(value) => value
                .as_i64()
                .ok_or_else(|| anyhow!("integer goal duration required"))?,
        };
        if !(1..=100).contains(&limit) || !(1000..=24 * 60 * 60 * 1000).contains(&duration) {
            bail!("goal limits are out of range");
        }
        let parts = input_parts(&p["parts"])?;
        let gate = self.work_unit_gate(&format!("queue:{run}"));
        let _guard = gate.lock().unwrap();
        if self.queue_owner(run) != run {
            bail!("goal target moved; use its current agent");
        }
        let goal = {
            let store = self.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            let previous = read(&store, run)?;
            if let Some(previous) = &previous {
                if p["revision"].as_i64() != Some(previous.revision) {
                    bail!("goal changed; read its revision before replacing it");
                }
            }
            let revision = previous.map_or(1, |g| g.revision + 1);
            let last = store
                .turns(run)?
                .last()
                .cloned()
                .ok_or_else(|| anyhow!("goal needs an existing work turn"))?;
            withdraw(&store, run)?;
            let goal = Goal {
                revision,
                run_id: run.into(),
                condition: condition.into(),
                command: command.into(),
                kind: kind.into(),
                state: "working".into(),
                reason: if kind == "owner" {
                    "The owner decides whether the goal holds."
                } else if kind == "read" {
                    "Overseer reads the finished work to decide whether the goal holds."
                } else {
                    "Each command check uses an additional harness turn and normal permissions."
                }
                .into(),
                phase: "work".into(),
                turn: last.id,
                continuations: 0,
                limit,
                created_ms: now(),
                expires_ms: now().saturating_add(duration),
                check_started_ms: None,
                last_reason: String::new(),
                progress: String::new(),
                last_progress: String::new(),
                streak: 0,
                checks: vec![],
                repair,
                repair_attempt: None,
                text_repair,
                text_repair_attempt: None,
                checker_turn: None,
                read_result: None,
                native_goal_attempted: false,
                handoff_prior: None,
                recovery_class: None,
                recovery_profile: None,
                recovery_model: None,
                recovery_harness: None,
                recovery_route_id: None,
                recovery_endpoint: None,
                recovery_pool_id: None,
                recovery_attempted: false,
                recovery_exhausted: false,
                parts,
            };
            write(&store, &goal)?;
            tx.commit()?;
            goal
        };
        let view = public(&goal);
        self.emit(
            Some(&actual.task_id),
            Some(run),
            "goal_set",
            "owner",
            "exact",
            view.clone(),
        )?;
        Ok(view)
    }
    /// Called only by authenticated control RPC, never from the model/tool bridge.
    /// The goal revision plus exact current ended work turn is decision authority.
    pub fn agent_goal_answer(self: &Arc<Self>, p: &Value) -> Result<Value> {
        let run_id = p["run_id"]
            .as_str()
            .ok_or_else(|| anyhow!("run_id required"))?;
        let revision = p["revision"]
            .as_i64()
            .filter(|r| *r > 0)
            .ok_or_else(|| anyhow!("positive goal revision required"))?;
        let turn_id = p["turn_id"]
            .as_str()
            .filter(|t| !t.is_empty())
            .ok_or_else(|| anyhow!("ended work turn required"))?;
        let answer = p["answer"]
            .as_str()
            .filter(|a| matches!(*a, "holds" | "not_yet"))
            .ok_or_else(|| anyhow!("choose Holds or Not yet"))?;
        let reason = p["reason"]
            .as_str()
            .filter(|r| r.len() <= 4096)
            .ok_or_else(|| anyhow!("bounded owner reason required"))?;
        if answer == "not_yet" && reason.trim().is_empty() {
            bail!("Not yet requires your next direction");
        }
        let gate = self.work_unit_gate(&format!("queue:{run_id}"));
        let guard = gate.lock().unwrap();
        if self.queue_owner(run_id) != run_id {
            bail!("goal target moved; use its current agent");
        }
        let (goal, task_id) = {
            let store = self.store.lock().unwrap();
            let mut goal = read(&store, run_id)?.ok_or_else(|| anyhow!("agent has no goal"))?;
            let run = store
                .run(run_id)?
                .ok_or_else(|| anyhow!("agent unavailable"))?;
            let turn = store
                .turn(turn_id)?
                .ok_or_else(|| anyhow!("work turn unavailable"))?;
            let latest = store.turns(run_id)?.last().cloned();
            if goal.kind != "owner"
                || goal.revision != revision
                || goal.phase != "owner_wait"
                || goal.state != "waiting_on_you"
                || goal.turn != turn_id
                || turn.run_id != run_id
                || turn.status != "completed"
                || turn.ended_ms.is_none()
                || latest.is_none_or(|t| t.id != turn_id)
                || crate::daemon::ACTIVE.contains(&run.status.as_str())
                || now() >= goal.expires_ms
            {
                bail!("goal answer changed, was consumed, or no longer matches the ended work");
            }
            goal.checks.push(
                json!({"goal_revision":revision,"run_id":run_id,"turn_id":turn_id,
                "answer":answer,"reason":reason}),
            );
            if answer == "holds" {
                goal.state = "done".into();
                goal.phase = "stopped".into();
                goal.reason = if reason.trim().is_empty() {
                    "The owner says the goal holds.".into()
                } else {
                    reason.into()
                };
                write(&store, &goal)?;
            } else {
                if goal.continuations == 0 || goal.progress != goal.last_progress {
                    goal.streak = 0;
                } else if reason == goal.last_reason {
                    goal.streak += 1;
                } else {
                    goal.streak = 1;
                }
                goal.last_reason = reason.into();
                goal.last_progress = goal.progress.clone();
                if goal.continuations >= goal.limit || goal.streak >= 3 {
                    goal.state = "stuck".into();
                    goal.phase = "stopped".into();
                    goal.reason = if goal.streak >= 3 {
                        "No progress after three tries.".into()
                    } else {
                        format!("Continuation limit reached after {} tries.", goal.limit)
                    };
                    write(&store, &goal)?;
                } else {
                    let text = format!(
                        "From Overseer: Goal: {} Not yet: {} Keep going.",
                        goal.condition, reason
                    );
                    // Check evidence, phase and private queue row commit together;
                    // an insertion failure leaves the pending owner answer intact.
                    enqueue(&store, &mut goal, "work", &text)?;
                }
            }
            (goal, run.task_id)
        };
        let view = public(&goal);
        self.emit(
            Some(&task_id),
            Some(run_id),
            "goal_state",
            "owner",
            "exact",
            view.clone(),
        )?;
        drop(guard);
        self.deliver_queued(run_id)?;
        Ok(view)
    }
    /// Explicit owner resume for one dependency-backed per-agent part. The
    /// durable need supplies the catalog binding; callers cannot select a path.
    pub fn agent_goal_dependency_answer(self: &Arc<Self>, p: &Value) -> Result<Value> {
        let run_id = p["run_id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(|| anyhow!("run_id required"))?;
        let revision = p["revision"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(|| anyhow!("positive goal revision required"))?;
        let id = part_id(&p["part_id"])?;
        if p["answer"] != "resume" {
            bail!("choose resume after providing the dependency")
        }
        if p.as_object().is_none_or(|object| {
            object
                .keys()
                .any(|key| !matches!(key.as_str(), "run_id" | "revision" | "part_id" | "answer"))
        }) {
            bail!("dependency resume contains an undeclared field");
        }
        let gate = self.work_unit_gate(&format!("queue:{run_id}"));
        let guard = gate.lock().unwrap();
        if self.queue_owner(run_id) != run_id {
            bail!("goal target moved; use its current agent")
        }
        let (goal, task_id) = {
            let store = self.store.lock().unwrap();
            let mut goal = read(&store, run_id)?.ok_or_else(|| anyhow!("agent has no goal"))?;
            if goal.revision != revision || goal.state != "partial" || goal.phase != "stopped" {
                bail!("dependency need changed or was consumed")
            }
            let index = goal
                .parts
                .iter()
                .position(|part| {
                    part.id == id
                        && part.state == "blocked"
                        && part
                            .need
                            .as_ref()
                            .is_some_and(|need| need["authority"] == "diagnosis")
                })
                .ok_or_else(|| anyhow!("dependency need changed or was consumed"))?;
            let (digest, path) = dependency_binding(&goal, &goal.parts[index])?;
            if goal.parts[index]
                .need
                .as_ref()
                .and_then(|need| need["catalog_digest"].as_str())
                != Some(digest.as_str())
            {
                bail!("the dependency catalog binding changed")
            }
            match std::fs::symlink_metadata(path) {
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    bail!("the owner-provided dependency is still unavailable")
                }
                Err(error) => return Err(error.into()),
            }
            let need = goal.parts[index].need.take().unwrap();
            goal.parts[index].state = "active".into();
            goal.parts[index].prior_block = Some(need);
            goal.parts[index].resumed_ms = Some(now());
            goal.state = "working".into();
            goal.reason =
                "The exact owner-provided dependency is available; continuing its frozen part."
                    .into();
            let tx = store.conn.unchecked_transaction()?;
            store.conn.execute(
                "INSERT INTO queued_messages(run_id,ts,source,text,detail)
                VALUES(?1,?2,'owner',?3,?4)",
                params![
                    run_id,
                    now(),
                    format!(
                        "Continue only the resumed goal part {}: {}",
                        id, goal.parts[index].condition
                    ),
                    json!({"by":"owner","goal_dependency_resume":true}).to_string()
                ],
            )?;
            let row = store.conn.last_insert_rowid();
            store.conn.execute("INSERT INTO agent_goal_queue(queue_row,run_id,revision,role) VALUES(?1,?2,?3,'work')",
                params![row,run_id,revision])?;
            goal.phase = "queued".into();
            write(&store, &goal)?;
            store.conn.execute("UPDATE overseer_messages SET card=json_set(card,'$.state','answered','$.answered_ms',?1)
                WHERE json_extract(card,'$.kind')='needs' AND json_extract(card,'$.state')='asked'
                AND json_extract(card,'$.goal_target')='agent' AND json_extract(card,'$.goal_run_id')=?2
                AND json_extract(card,'$.goal_revision')=?3 AND json_extract(card,'$.part_id')=?4",
                params![now(),run_id,revision,id])?;
            if store.conn.changes() != 1 {
                bail!("the exact dependency Needs card changed or was already answered")
            }
            tx.commit()?;
            (
                goal,
                store
                    .run(run_id)?
                    .ok_or_else(|| anyhow!("agent unavailable"))?
                    .task_id,
            )
        };
        let view = public(&goal);
        self.emit(
            Some(&task_id),
            Some(run_id),
            "goal_state",
            "owner",
            "exact",
            view.clone(),
        )?;
        drop(guard);
        self.deliver_queued(run_id)?;
        Ok(view)
    }
    pub fn agent_goal_clear(&self, run: &str, revision: i64) -> Result<Value> {
        let gate = self.work_unit_gate(&format!("queue:{run}"));
        let _guard = gate.lock().unwrap();
        let actual = self.run(run)?;
        let goal = {
            let store = self.store.lock().unwrap();
            let tx = store.conn.unchecked_transaction()?;
            let mut goal = read(&store, run)?.ok_or_else(|| anyhow!("agent has no goal"))?;
            if goal.revision != revision {
                bail!("goal changed; read the current revision before clearing");
            }
            withdraw(&store, run)?;
            goal.state = "cleared".into();
            goal.reason = "Cleared by the owner; a turn already in flight may finish.".into();
            write(&store, &goal)?;
            tx.commit()?;
            goal
        };
        let view = public(&goal);
        self.emit(
            Some(&actual.task_id),
            Some(run),
            "goal_cleared",
            "owner",
            "exact",
            view.clone(),
        )?;
        Ok(view)
    }
    pub(crate) fn agent_goals_tick(self: &Arc<Self>) -> Result<()> {
        let runs = {
            let store = self.store.lock().unwrap();
            let mut stmt = store.conn.prepare("SELECT run_id FROM agent_goals")?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for run in runs {
            if let Err(error) = self.agent_goal_tick(&run) {
                crate::log(&format!("goal paused: {error:#}"));
            }
        }
        Ok(())
    }
    fn agent_goal_tick(self: &Arc<Self>, run_id: &str) -> Result<()> {
        let gate = self.work_unit_gate(&format!("queue:{run_id}"));
        let guard = gate.lock().unwrap();
        let mut goal = match read(&self.store.lock().unwrap(), run_id)? {
            Some(g) => g,
            None => return Ok(()),
        };
        if matches!(goal.state.as_str(), "cleared" | "done" | "stuck") {
            return Ok(());
        }
        if matches!(
            goal.phase.as_str(),
            "repair_pending" | "repair_check_pending"
        ) {
            let run = self.run(run_id)?;
            let paused: bool = self
                .store
                .lock()
                .unwrap()
                .conn
                .query_row(
                    "SELECT paused FROM queue_states WHERE run_id=?1",
                    [run_id],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if paused
                || self.hold_of(run_id).is_some()
                || run
                    .attention
                    .as_ref()
                    .is_some_and(|a| a["kind"] == "permission")
                || run.status != "completed"
                || self.queue_owner(run_id) != run_id
            {
                return Ok(());
            }
            if now() >= goal.expires_ms {
                goal.state = "paused".into();
                goal.phase = "stopped".into();
                goal.reason = "Goal time limit reached before the approved repair.".into();
                write(&self.store.lock().unwrap(), &goal)?;
                return Ok(());
            }
            if !repair_write_allowed(&self.store.lock().unwrap(), run_id)? {
                if let Some(attempt) = goal.repair_attempt.as_mut() {
                    attempt.status = "blocked".into();
                    attempt.outcome=Some("The agent is now read-only; the approved repair cannot widen its permissions.".into());
                }
                if let Some(attempt) = goal.text_repair_attempt.as_mut() {
                    attempt.status = "blocked".into();
                    attempt.outcome=Some("The agent is now read-only; the approved repair cannot widen its permissions.".into());
                }
                goal.state = "paused".into();
                goal.phase = "stopped".into();
                goal.reason =
                    "The agent is read-only; the approved repair needs owner review.".into();
                write(&self.store.lock().unwrap(), &goal)?;
                return Ok(());
            }
            if goal.phase == "repair_pending" {
                let workspace = self.workspace(&run.workspace_id)?;
                if let (Some(spec), Some(attempt)) =
                    (goal.text_repair.as_ref(), goal.text_repair_attempt.as_mut())
                {
                    match apply_text_repair(&workspace.path, spec) {
                        Ok(outcome) => {
                            attempt.status = "completed".into();
                            attempt.outcome = Some(outcome.into());
                            goal.phase = "repair_check_pending".into();
                            goal.reason="The approved exact text repair is complete; checking the goal again.".into();
                        }
                        Err(error) => {
                            attempt.status = "blocked".into();
                            attempt.outcome = Some(error.to_string());
                            goal.phase = "stopped".into();
                            goal.state = "paused".into();
                            goal.reason="The approved exact text repair is no longer safe to apply; owner review is needed.".into();
                        }
                    }
                } else {
                    let path = goal
                        .repair_attempt
                        .as_ref()
                        .ok_or_else(|| anyhow!("repair attempt missing"))?
                        .path
                        .clone();
                    let target = repair_target(&workspace.path, &path)?;
                    let outcome = match std::fs::symlink_metadata(&target) {
                        Err(error) if error.kind() == ErrorKind::NotFound => {
                            match std::fs::create_dir(&target) {
                                Ok(()) => Ok("created the approved directory"),
                                Err(error)
                                    if error.kind() == ErrorKind::AlreadyExists
                                        && std::fs::symlink_metadata(&target).is_ok_and(|m| {
                                            m.is_dir() && !m.file_type().is_symlink()
                                        }) =>
                                {
                                    Ok("directory appeared during the approved attempt")
                                }
                                Err(error) => Err(error),
                            }
                        }
                        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                            Ok("directory already present when the durable attempt resumed")
                        }
                        Ok(_) => Err(std::io::Error::new(
                            ErrorKind::AlreadyExists,
                            "repair target is a file or symlink",
                        )),
                        Err(error) => Err(error),
                    };
                    let attempt = goal.repair_attempt.as_mut().unwrap();
                    match outcome {
                        Ok(outcome) => {
                            attempt.status = "completed".into();
                            attempt.outcome = Some(outcome.into());
                            goal.phase = "repair_check_pending".into();
                            goal.reason =
                                "The approved local repair is complete; checking the goal again."
                                    .into();
                        }
                        Err(error) => {
                            attempt.status = "failed".into();
                            attempt.outcome = Some(error.to_string());
                            goal.phase = "stopped".into();
                            goal.state = "paused".into();
                            goal.reason="The approved local repair could not be completed; owner review is needed.".into();
                        }
                    }
                }
                write(&self.store.lock().unwrap(), &goal)?;
                if goal.phase == "stopped" {
                    return Ok(());
                }
            }
            let text=format!("Check goal command: {}\nExecute only this exact owner-approved command in the current worktree using your normal sandbox and approvals. Report its actual command-tool completion; do not infer success from prose.",goal.command);
            enqueue(&self.store.lock().unwrap(), &mut goal, "check", &text)?;
            let view = public(&goal);
            self.emit(
                Some(&run.task_id),
                Some(run_id),
                "goal_state",
                "daemon",
                "exact",
                view,
            )?;
            drop(guard);
            return self.deliver_queued(run_id);
        }
        if goal.phase == "recovery_pending" {
            let run = self.run(run_id)?;
            let profile = goal
                .recovery_profile
                .clone()
                .ok_or_else(|| anyhow!("goal recovery target missing"))?;
            let model = goal
                .recovery_model
                .clone()
                .or_else(|| run.model.clone())
                .ok_or_else(|| anyhow!("goal recovery model missing"))?;
            let harness = goal
                .recovery_harness
                .clone()
                .unwrap_or_else(|| run.harness.clone());
            let route_id = goal.recovery_route_id.clone().unwrap_or_default();
            let endpoint = goal.recovery_endpoint.clone();
            let pool_id = goal.recovery_pool_id.clone();
            let (revision, turn) = (goal.revision, goal.turn.clone());
            drop(guard);
            return self.agent_goal_recover(
                run_id,
                &harness,
                &route_id,
                &profile,
                &model,
                endpoint.as_deref(),
                pool_id.as_deref(),
                revision,
                &turn,
            );
        }
        if goal.phase == "stopped" {
            if goal.recovery_class.as_deref() != Some("usage_limit")
                || goal.recovery_attempted
                || now() >= goal.expires_ms
                || goal.continuations > goal.limit
                || self.overseer_session()?["level"] != "auto"
            {
                return Ok(());
            }
            let run = self.run(run_id)?;
            let paused: bool = self
                .store
                .lock()
                .unwrap()
                .conn
                .query_row(
                    "SELECT paused FROM queue_states WHERE run_id=?1",
                    [run_id],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if paused
                || self.hold_of(run_id).is_some()
                || run
                    .attention
                    .as_ref()
                    .is_some_and(|a| a["kind"] == "permission")
            {
                return Ok(());
            }
            let Some(target) = self.goal_recovery_candidate(&run)? else {
                goal.reason = self.goal_recovery_no_route_reason(&run)?;
                goal.recovery_exhausted = true;
                write(&self.store.lock().unwrap(), &goal)?;
                return Ok(());
            };
            goal.recovery_attempted = true;
            goal.recovery_exhausted = false;
            goal.recovery_profile = Some(target.profile.clone());
            goal.recovery_model = Some(target.model.clone());
            goal.recovery_harness = Some(target.harness.clone());
            goal.recovery_route_id = target.route_id.clone();
            goal.recovery_endpoint = target.endpoint.clone();
            goal.recovery_pool_id = target.pool_id.clone();
            goal.phase = "recovery_pending".into();
            goal.reason = if target.harness != run.harness {
                format!(
                    "Continuing the goal on {} with the reviewed account and model.",
                    crate::handoff::harness_name(&target.harness)
                )
            } else if run.profile_id.as_deref() == Some(target.profile.as_str()) {
                "Continuing the goal on another eligible model for the same selected account."
                    .into()
            } else {
                "Continuing the goal on another eligible selected account.".into()
            };
            write(&self.store.lock().unwrap(), &goal)?;
            let (revision, turn) = (goal.revision, goal.turn.clone());
            drop(guard);
            return self.agent_goal_recover(
                run_id,
                &target.harness,
                target.route_id.as_deref().unwrap_or(""),
                &target.profile,
                &target.model,
                target.endpoint.as_deref(),
                target.pool_id.as_deref(),
                revision,
                &turn,
            );
        }
        if self.queue_owner(run_id) != run_id {
            goal.state = "paused".into();
            goal.phase = "stopped".into();
            goal.reason =
                "The agent moved to a successor. Review the goal on its current agent.".into();
            let store = self.store.lock().unwrap();
            withdraw(&store, run_id)?;
            write(&store, &goal)?;
            return Ok(());
        }
        if goal.phase == "recovering" {
            let (run, latest) = {
                let store = self.store.lock().unwrap();
                // Adoption precedes launch; only a recorded, successful
                // handoff may consume the recovery turn. A pre-launch failure
                // still needs the prior state for reverse adoption.
                let committed = store
                    .conn
                    .prepare("SELECT 1 FROM continuity_handoffs WHERE successor=?1")?
                    .exists([run_id])?;
                if !committed {
                    return Ok(());
                }
                (
                    store
                        .run(run_id)?
                        .ok_or_else(|| anyhow!("successor unavailable"))?,
                    store.turns(run_id)?.last().cloned(),
                )
            };
            let Some(latest) = latest else {
                return Ok(());
            };
            if latest.id == goal.turn
                || latest.ended_ms.is_none()
                || crate::daemon::ACTIVE.contains(&run.status.as_str())
            {
                return Ok(());
            }
            if latest.status != "completed" {
                // A successor's exact native limit is authoritative. Return the
                // durable goal to route selection so another reviewed route can
                // continue it; the frozen route set, exhausted-route lineage
                // and shared booking authority bound the chain.
                let error_class:Option<String>=self.store.lock().unwrap().conn.query_row(
                    "SELECT json_extract(payload,'$.class') FROM events
                     WHERE run_id=?1 AND kind='error' AND source='harness'
                       AND seq>(SELECT seq FROM events WHERE run_id=?1 AND kind='turn_started'
                         AND json_extract(payload,'$.turn.id')=?2 ORDER BY seq DESC LIMIT 1)
                       AND ts<=?3 AND (?4!='claude' OR json_extract(payload,'$.semantic_authority')=1)
                     ORDER BY seq DESC LIMIT 1",
                    params![run_id,latest.id,latest.ended_ms.unwrap_or(latest.started_ms),run.harness],
                    |row|row.get::<_,Option<String>>(0)).optional()?.flatten();
                let successor_limited = goal.recovery_attempted
                    && matches!(error_class.as_deref(), Some("rate_limit" | "quota"));
                goal.state = if successor_limited { "paused" } else { "stuck" }.into();
                goal.phase = "stopped".into();
                goal.turn = latest.id.clone();
                goal.handoff_prior = None;
                if successor_limited {
                    goal.recovery_attempted = false;
                    goal.recovery_exhausted = false;
                    goal.recovery_class = Some("usage_limit".into());
                    goal.reason="The successor reached its account's usage limit. Continuing on another eligible reviewed route or waiting for allowance reset.".into();
                } else {
                    goal.reason = format!(
                        "Recovery failed: {}",
                        crate::overseer::trouble::plain_from_exit(
                            run.exit_reason.as_deref().unwrap_or("")
                        )
                        .1
                    );
                }
                write(&self.store.lock().unwrap(), &goal)?;
                self.emit(
                    Some(&run.task_id),
                    Some(run_id),
                    "goal_state",
                    "daemon",
                    "exact",
                    public(&goal),
                )?;
                return Ok(());
            }
            goal.turn = latest.id;
            goal.phase = "work".into();
            goal.state = "working".into();
            goal.handoff_prior = None;
            goal.reason = "The successor is working toward the goal.".into();
            write(&self.store.lock().unwrap(), &goal)?;
        }
        // Ordinary owner work has no private goal intent. Observe its current
        // turn without counting/scheduling it, and withdraw the obsolete question
        // before it can be presented as the decision for new work.
        if goal.kind == "owner"
            && matches!(goal.phase.as_str(), "owner_wait" | "work")
            && now() < goal.expires_ms
        {
            let changed = {
                let store = self.store.lock().unwrap();
                let latest = store
                    .turns(run_id)?
                    .last()
                    .cloned()
                    .ok_or_else(|| anyhow!("goal work turn unavailable"))?;
                if latest.id != goal.turn {
                    goal.turn = latest.id;
                    goal.phase = "work".into();
                    goal.state = "working".into();
                    goal.reason = "The agent is working toward the goal.".into();
                    write(&store, &goal)?;
                    true
                } else {
                    false
                }
            };
            if changed {
                let run = self.run(run_id)?;
                self.emit(
                    Some(&run.task_id),
                    Some(run_id),
                    "goal_state",
                    "daemon",
                    "exact",
                    public(&goal),
                )?;
                return Ok(());
            }
        }
        let run = self.run(run_id)?;
        let turn = self
            .store
            .lock()
            .unwrap()
            .turn(&goal.turn)?
            .ok_or_else(|| anyhow!("goal work turn unavailable"))?;
        let checking = goal.phase == "checking";
        if now() >= goal.expires_ms
            || (checking
                && goal
                    .check_started_ms
                    .is_some_and(|ts| now() - ts >= 600_000))
        {
            goal.state = "paused".into();
            goal.phase = "stopped".into();
            goal.reason = "Goal time limit reached.".into();
            {
                let store = self.store.lock().unwrap();
                withdraw(&store, run_id)?;
                write(&store, &goal)?;
            }
            if checking
                && turn.ended_ms.is_none()
                && crate::daemon::ACTIVE.contains(&run.status.as_str())
            {
                let _ = self.interrupt_turn(run_id);
            }
        } else if goal.kind == "read" && matches!(goal.phase.as_str(), "read_wait" | "reading") {
            let before = public(&goal);
            self.agent_goal_read_tick(&mut goal)?;
            if public(&goal) != before {
                self.emit(
                    Some(&run.task_id),
                    Some(run_id),
                    "goal_state",
                    "daemon",
                    "exact",
                    public(&goal),
                )?;
            }
            drop(guard);
            return self.deliver_queued(run_id);
        } else if goal.phase == "owner_wait" {
            // One durable pending question. No automatic check/model turns and no
            // repeated state events while the owner has not answered it.
            return Ok(());
        } else if goal.phase == "queued" {
            // Removal of a queued intent never silently recreates it. The delete
            // trigger withdraws private authority before SQLite can reuse a rowid.
            let pending=self.store.lock().unwrap().conn.prepare("SELECT 1 FROM agent_goal_queue g JOIN queued_messages q ON q.rowid=g.queue_row WHERE g.run_id=?1 AND g.revision=?2 AND q.delivered_ms IS NULL")?.exists(params![run_id,goal.revision])?;
            if pending {
                drop(guard);
                return self.deliver_queued(run_id);
            }
            goal.state = "paused".into();
            goal.phase = "stopped".into();
            goal.reason = "The queued goal work was removed.".into();
            write(&self.store.lock().unwrap(), &goal)?;
        } else if turn.ended_ms.is_none() || crate::daemon::ACTIVE.contains(&run.status.as_str()) {
            return Ok(());
        } else if goal.phase == "native_work"
            && turn.status != "completed"
            && run.harness == "claude"
            && claude_goal_unavailable(&self.store.lock().unwrap(), run_id, &turn.id)?
        {
            goal.reason =
                "Claude Code did not accept /goal; the daemon will continue the goal.".into();
            let text = format!(
                "From Overseer: Goal: {} Not yet: Claude Code did not accept /goal. Keep going.",
                goal.condition
            );
            enqueue(&self.store.lock().unwrap(), &mut goal, "work", &text)?;
        } else if turn.status != "completed" {
            goal.state = "paused".into();
            goal.phase = "stopped".into();
            // A model's prose is not a blocker classification. Use only an
            // exact harness error recorded during this ended work turn.
            let error_class: Option<String> = self
                .store
                .lock()
                .unwrap()
                .conn
                .query_row(
                    "SELECT json_extract(payload,'$.class') FROM events
                 WHERE run_id=?1 AND kind='error' AND source='harness'
                   AND seq>(SELECT seq FROM events WHERE run_id=?1 AND kind='turn_started'
                     AND json_extract(payload,'$.turn.id')=?2 ORDER BY seq DESC LIMIT 1)
                   AND ts<=?3 AND (?4!='claude' OR json_extract(payload,'$.semantic_authority')=1)
                 ORDER BY seq DESC LIMIT 1",
                    params![
                        run_id,
                        turn.id,
                        turn.ended_ms.unwrap_or(turn.started_ms),
                        run.harness
                    ],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten();
            goal.recovery_exhausted = false;
            goal.recovery_class = match error_class.as_deref() {
                Some("rate_limit" | "quota") => Some("usage_limit".into()),
                _ => None,
            };
            goal.reason = match error_class.as_deref() {
                Some("rate_limit" | "quota") => {
                    "The agent reached its account's usage limit. Continue on an eligible route or wait for the limit to reset.".into()
                }
                Some("auth") => {
                    "The agent could not sign in. Choose an eligible signed-in account or restore this account's sign-in.".into()
                }
                _ => "The agent stopped; review its result before continuing the goal.".into(),
            };
            write(&self.store.lock().unwrap(), &goal)?;
        } else if checking {
            let results = {
                let store = self.store.lock().unwrap();
                let mut stmt = store.conn.prepare(
                    "SELECT tool_id,exit_code,evidence FROM agent_goal_results WHERE turn_id=?1",
                )?;
                let rows = stmt
                    .query_map([&goal.turn], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            let accepted = self
                .store
                .lock()
                .unwrap()
                .conn
                .prepare("SELECT 1 FROM agent_goal_turns WHERE turn_id=?1 AND accepted=1")?
                .exists([&goal.turn])?;
            if !accepted || results.len() != 1 {
                goal.state = "paused".into();
                goal.phase = "stopped".into();
                goal.reason =
                    "The check did not provide one exact native command exit result.".into();
                write(&self.store.lock().unwrap(), &goal)?;
            } else {
                let (tool, exit, evidence) = &results[0];
                goal.checks.push(json!({"goal_revision":goal.revision,"run_id":run_id,"turn_id":goal.turn,"tool_id":tool,"command":goal.command,"exit_code":exit,"evidence":evidence}));
                if *exit == 0 {
                    goal.state = "done".into();
                    goal.phase = "stopped".into();
                    goal.reason = evidence.clone();
                    write(&self.store.lock().unwrap(), &goal)?;
                } else if goal.repair_attempt.is_some() || goal.text_repair_attempt.is_some() {
                    goal.state = "stuck".into();
                    goal.phase = "stopped".into();
                    goal.reason="The one approved local repair did not make the check pass; review its exact result.".into();
                    write(&self.store.lock().unwrap(), &goal)?;
                } else if let Some(repair) = goal
                    .text_repair
                    .clone()
                    .filter(|repair| text_repair_marker(evidence, repair))
                {
                    let workspace = self.workspace(&run.workspace_id)?;
                    let observed = text_repair_bytes(&workspace.path, &repair)
                        .ok()
                        .map(|bytes| sha256(&bytes));
                    if !repair_write_allowed(&self.store.lock().unwrap(), run_id)? {
                        goal.state = "paused".into();
                        goal.phase = "stopped".into();
                        goal.reason="The agent is read-only; the approved repair cannot widen its permissions.".into();
                    } else if observed.as_deref() == Some(repair.before_sha256.as_str()) {
                        goal.text_repair_attempt=Some(TextRepairAttempt{
                            key:format!("{}:{}:{}:{}",goal.revision,goal.turn,repair.path,repair.after_sha256),
                            path:repair.path,
                            status:"planned".into(),
                            before_sha256:repair.before_sha256,
                            after_sha256:repair.after_sha256,
                            diagnosis:"The exact native failed test named the owner-approved file and digests, and an independent no-follow worktree read confirmed the before digest.".into(),
                            evidence:evidence.clone(),authority:"owner_goal_set".into(),
                            permission_basis:"The owner approved these exact before and after digests in goal.set; the saved run permits workspace writes, and holds or pending permissions defer the effect.".into(),
                            outcome:None,
                        });
                        goal.phase = "repair_pending".into();
                        goal.state = "working".into();
                        goal.reason = "One approved exact text repair is planned.".into();
                    } else {
                        goal.state = "paused".into();
                        goal.phase = "stopped".into();
                        goal.reason="The failed test named an exact text repair, but the worktree does not independently confirm its before digest.".into();
                    }
                    write(&self.store.lock().unwrap(), &goal)?;
                } else if let Some(repair) = goal.repair.clone().filter(|repair| {
                    evidence
                        .lines()
                        .any(|line| line == format!("OVERSEER_MISSING_DIRECTORY: {}", repair.path))
                }) {
                    let workspace = self.workspace(&run.workspace_id)?;
                    let target = repair_target(&workspace.path, &repair.path)?;
                    if !repair_write_allowed(&self.store.lock().unwrap(), run_id)? {
                        goal.state = "paused".into();
                        goal.phase = "stopped".into();
                        goal.reason="The agent is read-only; the approved repair cannot widen its permissions.".into();
                    } else if repair_missing(&target)? {
                        goal.repair_attempt=Some(RepairAttempt{
                            key:format!("{}:{}:{}",goal.revision,goal.turn,repair.path),
                            path:repair.path,
                            status:"planned".into(),
                            diagnosis:"The exact native check named the owner-approved directory, and the worktree confirms it is absent.".into(),
                            evidence:evidence.clone(),
                            authority:"owner_goal_set".into(),
                            permission_basis:"The owner approved this one directory in goal.set; the saved run permits workspace writes, and holds or pending permissions defer the effect.".into(),
                            outcome:None,
                        });
                        goal.phase = "repair_pending".into();
                        goal.state = "working".into();
                        goal.reason = "One approved local directory repair is planned.".into();
                    } else {
                        goal.state = "paused".into();
                        goal.phase = "stopped".into();
                        goal.reason="The check named a missing directory, but the worktree does not confirm it is absent.".into();
                    }
                    write(&self.store.lock().unwrap(), &goal)?;
                } else if goal.continuations >= goal.limit {
                    goal.state = "stuck".into();
                    goal.phase = "stopped".into();
                    goal.reason = format!("Continuation limit reached after {} tries.", goal.limit);
                    write(&self.store.lock().unwrap(), &goal)?;
                } else {
                    let reason = evidence.trim().to_string();
                    // The first check establishes the comparison baseline. Only
                    // actual accepted work continuations without file changes count.
                    // A changed tree establishes a fresh baseline, not a failed try.
                    if goal.continuations == 0 || goal.progress != goal.last_progress {
                        goal.streak = 0;
                    } else if reason == goal.last_reason && goal.progress == goal.last_progress {
                        goal.streak += 1;
                    } else {
                        goal.streak = 1;
                    }
                    goal.last_reason = reason.clone();
                    goal.last_progress = goal.progress.clone();
                    if goal.streak >= 3 {
                        goal.state = "stuck".into();
                        goal.phase = "stopped".into();
                        goal.reason = "No progress after three tries.".into();
                        write(&self.store.lock().unwrap(), &goal)?;
                    } else {
                        let text = format!(
                            "From Overseer: Goal: {} Not yet: {} Keep going.",
                            goal.condition, reason
                        );
                        enqueue(&self.store.lock().unwrap(), &mut goal, "work", &text)?;
                    }
                }
            }
        } else {
            // Existing snapshot boundary copies the index/checkout into private Git
            // objects. The queue gate stays held to serialize clear/set; Store and
            // profile/workspace admission locks are released during filesystem/Git work.
            let workspace = self.workspace(&run.workspace_id)?;
            let snapshot = self.take_snapshot(&workspace, "goal-work")?;
            goal.progress = format!("{}:{}", snapshot.index_tree, snapshot.worktree_tree);
            if run.harness == "claude"
                && !goal.native_goal_attempted
                && self.guardrail_preface(run_id).is_empty()
            {
                goal.native_goal_attempted = true;
                let text = format!("/goal {}", goal.condition);
                enqueue(&self.store.lock().unwrap(), &mut goal, "native", &text)?;
            } else if run.harness == "claude" && !goal.native_goal_attempted {
                // A native positional command cannot include the existing
                // message guardrails verbatim. Keep them on daemon turns.
                goal.native_goal_attempted = true;
                if goal.kind == "owner" {
                    goal.phase = "owner_wait".into();
                    goal.state = "waiting_on_you".into();
                    goal.reason = "Does the goal hold? Choose Holds or Not yet.".into();
                    write(&self.store.lock().unwrap(), &goal)?;
                } else if goal.kind == "read" {
                    goal.phase = "read_wait".into();
                    goal.state = "waiting_on_you".into();
                    goal.reason = "Waiting for Overseer to read the finished work.".into();
                    write(&self.store.lock().unwrap(), &goal)?;
                }
            } else if goal.kind == "owner" {
                let store = self.store.lock().unwrap();
                let current = store
                    .run(run_id)?
                    .ok_or_else(|| anyhow!("agent unavailable"))?;
                let latest = store.turns(run_id)?.last().cloned();
                // Git capture runs outside Store. A new owner admission during
                // that capture must not publish the old work as the new question.
                if latest.is_none_or(|t| {
                    t.id != goal.turn || t.ended_ms.is_none() || t.status != "completed"
                }) || crate::daemon::ACTIVE.contains(&current.status.as_str())
                {
                    return Ok(());
                }
                goal.phase = "owner_wait".into();
                goal.state = "waiting_on_you".into();
                goal.reason = "Does the goal hold? Choose Holds or Not yet.".into();
                write(&store, &goal)?;
            } else if goal.kind == "read" {
                goal.phase = "read_wait".into();
                goal.state = "waiting_on_you".into();
                goal.reason = "Waiting for Overseer to read the finished work.".into();
                write(&self.store.lock().unwrap(), &goal)?;
            } else {
                let text=format!("Check goal command: {}\nExecute only this exact owner-approved command in the current worktree using your normal sandbox and approvals. Report its actual command-tool completion; do not infer success from prose.",goal.command);
                enqueue(&self.store.lock().unwrap(), &mut goal, "check", &text)?;
            }
        }
        let view = public(&goal);
        self.emit(
            Some(&run.task_id),
            Some(run_id),
            "goal_state",
            "daemon",
            "exact",
            view,
        )?;
        drop(guard);
        self.deliver_queued(run_id)
    }
}

/// Whether a recovery chain may not go to this account now: its tool's last limit report there
/// still holds (`handoff::limit_report_holds`). The chain's moves alone never keep it out.
fn limited_in_chain(conn: &rusqlite::Connection, run: &Run, profile_id: &str) -> Result<bool> {
    Ok(crate::handoff::limit_report_holds(conn, profile_id, &run.task_id, now()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Workspace;
    use std::path::Path;

    /// A recovery chain that left account `a` at a limit whose reset has passed, or that gave no
    /// reset and whose step then completed: the chain's history alone never keeps `a` out.
    #[test]
    fn a_recovery_chain_may_go_back_to_an_account_whose_limit_is_over() {
        let chain = |error: serde_json::Value, then: &str| {
            let store = crate::store::Store::open(Path::new(":memory:")).unwrap();
            crate::handoff::ensure_tables(&store.conn).unwrap();
            store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,initial_dirty,created_ms) VALUES('w','/tmp','/tmp','/tmp','current','{}',0);
                INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','t','p','/tmp','w',0);
                INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,title,capabilities) VALUES('r-a','t','codex-app','a','w','handed_off',1,'goal','{}');
                INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,title,capabilities) VALUES('r-b','t','codex-app','b','w','failed',2,'goal','{}');
                INSERT INTO continuity_handoffs(predecessor,successor,reason,at_ms) VALUES('r-a','r-b','quota_exhausted:openai',2);").unwrap();
            store.conn.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(2,'t','r-a','error','harness','exact',?1)", [error.to_string()]).unwrap();
            store.conn.execute_batch(then).unwrap();
            let run = store.run("r-b").unwrap().unwrap();
            limited_in_chain(&store.conn, &run, "a").unwrap()
        };
        let hour = 3_600_000;
        let now = crate::daemon::now();
        assert!(chain(json!({"class": "quota", "resets_at_ms": now + hour}), ""), "reset ahead");
        assert!(!chain(json!({"class": "quota", "resets_at_ms": now - hour}), ""), "reset passed");
        assert!(chain(json!({"class": "quota"}), ""), "no reset, its step still going");
        let completed = "INSERT INTO turns(id,run_id,n,prompt,started_ms,ended_ms,status) VALUES('turn-b','r-b',1,'p',2,3,'completed');";
        assert!(!chain(json!({"class": "quota"}), completed), "no reset, its step completed");
    }

    fn goal() -> Goal {
        Goal {
            revision: 1,
            parts: vec![],
            run_id: "run".into(),
            condition: "holds".into(),
            command: "node check.js".into(),
            kind: command_kind(),
            state: "working".into(),
            reason: String::new(),
            phase: "work".into(),
            turn: "initial".into(),
            continuations: 0,
            limit: 3,
            created_ms: now(),
            expires_ms: now() + 60_000,
            check_started_ms: None,
            last_reason: String::new(),
            progress: String::new(),
            last_progress: String::new(),
            streak: 0,
            checks: vec![],
            repair: None,
            repair_attempt: None,
            text_repair: None,
            text_repair_attempt: None,
            checker_turn: None,
            read_result: None,
            native_goal_attempted: false,
            handoff_prior: None,
            recovery_class: None,
            recovery_profile: None,
            recovery_model: None,
            recovery_harness: None,
            recovery_route_id: None,
            recovery_endpoint: None,
            recovery_pool_id: None,
            recovery_attempted: false,
            recovery_exhausted: false,
        }
    }
    fn turn() -> Turn {
        Turn {
            id: "turn".into(),
            run_id: "run".into(),
            n: 2,
            prompt: "work".into(),
            snapshot_id: None,
            started_ms: now(),
            ended_ms: None,
            status: "running".into(),
        }
    }
    fn queued(store: &Store, goal: &mut Goal, role: &str) -> Intent {
        enqueue(store, goal, role, "private intent").unwrap();
        queue_intent(store, store.conn.last_insert_rowid())
            .unwrap()
            .unwrap()
    }
    #[test]
    fn public_goal_state_projection_is_bounded_and_omits_private_authority() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut current = goal();
        current.kind = "owner".into();
        current.state = "waiting_on_you".into();
        current.phase = "owner_wait".into();
        current.turn = "private-turn".into();
        write(&store, &current).unwrap();
        let rows = public_rows(&store, &["run".into(), "missing".into()]).unwrap();
        let view = &rows["run"];
        assert_eq!(view["state"], "waiting_on_you");
        assert_eq!(view["owner_check"]["turn_id"], "private-turn");
        assert!(view.get("phase").is_none());
        assert!(view.get("handoff_prior").is_none());
        assert_eq!(rows.len(), 1);
    }
    #[test]
    fn unlaunched_successor_rollback_restores_original_goal_state() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut original = goal();
        original.state = "paused".into();
        original.phase = "stopped".into();
        original.reason = "The agent stopped; review its result before continuing the goal.".into();
        original.continuations = 2;
        write(&store, &original).unwrap();
        {
            let tx = store.conn.unchecked_transaction().unwrap();
            adopt_successor_rows_in_tx(&store, "run", "successor").unwrap();
            tx.commit().unwrap();
        }
        assert!(read(&store, "run").unwrap().is_none());
        let moved = read(&store, "successor").unwrap().unwrap();
        assert_eq!(moved.phase, "recovering");
        assert_eq!(moved.continuations, 2);
        {
            let tx = store.conn.unchecked_transaction().unwrap();
            adopt_successor_rows_in_tx(&store, "successor", "run").unwrap();
            tx.commit().unwrap();
        }
        assert!(read(&store, "successor").unwrap().is_none());
        let restored = read(&store, "run").unwrap().unwrap();
        assert_eq!(restored.phase, original.phase);
        assert_eq!(restored.state, original.state);
        assert_eq!(restored.reason, original.reason);
        assert_eq!(restored.turn, original.turn);
        assert_eq!(restored.continuations, original.continuations);
        assert_eq!(restored.limit, original.limit);
        assert_eq!(restored.revision, original.revision);
    }
    #[test]
    fn queued_goal_handoff_cannot_discard_private_continuation() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut original = goal();
        let intent = queued(&store, &mut original, "work");
        let tx = store.conn.unchecked_transaction().unwrap();
        assert!(adopt_successor_rows_in_tx(&store, "run", "successor").is_err());
        tx.rollback().unwrap();
        assert_eq!(read(&store, "run").unwrap().unwrap().phase, "queued");
        assert!(read(&store, "successor").unwrap().is_none());
        assert!(queue_intent(&store, intent.row).unwrap().is_some());
    }
    #[test]
    fn removing_goal_queue_row_cannot_authorize_reused_ordinary_row() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut g = goal();
        let intent = queued(&store, &mut g, "work");
        store
            .conn
            .execute("DELETE FROM queued_messages WHERE rowid=?1", [intent.row])
            .unwrap();
        store.conn.execute("INSERT INTO queued_messages(run_id,ts,source,text,detail) VALUES('run',0,'overseer','private intent','{}')",[]).unwrap();
        assert_eq!(
            store.conn.last_insert_rowid(),
            intent.row,
            "exercise actual SQLite rowid reuse"
        );
        assert!(queue_intent(&store, intent.row).unwrap().is_none());
        assert!(
            require(&store, "run", &intent, None).is_err(),
            "a public label/text cannot recover private authority"
        );
    }
    #[test]
    fn goal_revision_turn_and_count_are_bound_before_effect_and_counted_once() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut g = goal();
        let intent = queued(&store, &mut g, "work");
        // Persisted Task1 records predate kind. Exercise their real admission,
        // not merely deserialization, with every existing identity/count guard.
        store
            .conn
            .execute(
                "UPDATE agent_goals SET content=json_remove(content,'$.kind') WHERE run_id='run'",
                [],
            )
            .unwrap();
        assert_eq!(
            public(&read(&store, "run").unwrap().unwrap())["check"]["kind"],
            "command"
        );
        let turn = turn();
        assert!(require(&store, "other", &intent, None).is_err());
        let stale = Intent {
            revision: 2,
            ..intent.clone()
        };
        assert!(require(&store, "run", &stale, None).is_err());
        bind(&store, &turn, &intent).unwrap();
        assert!(require(&store, "run", &intent, Some("other turn")).is_err());
        require(&store, "run", &intent, Some(&turn.id)).unwrap();
        accepted(&store, &turn, &intent).unwrap();
        accepted(&store, &turn, &intent).unwrap();
        assert_eq!(read(&store, "run").unwrap().unwrap().continuations, 1);
        let mut cleared = read(&store, "run").unwrap().unwrap();
        cleared.state = "cleared".into();
        write(&store, &cleared).unwrap();
        assert!(require(&store, "run", &intent, Some(&turn.id)).is_err());
    }
    #[test]
    fn command_result_requires_exact_native_turn_generation_command_and_worktree() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut g = goal();
        let ws = Workspace {
            id: "ws".into(),
            path: "/owned/worktree".into(),
            repo_root: "/owned/worktree".into(),
            common_dir: "/owned/git".into(),
            kind: "current".into(),
            branch: None,
            owner_run_id: None,
            initial_dirty: json!({}),
            created_ms: now(),
            removed_ms: None,
        };
        store.insert_workspace(&ws).unwrap();
        let run = Run {
            id: "run".into(),
            task_id: "task".into(),
            parent_run_id: None,
            harness: "codex-app".into(),
            harness_version: None,
            profile_id: None,
            model: None,
            effort: None,
            workspace_id: ws.id.clone(),
            native_id: Some("thread".into()),
            status: "running".into(),
            exit_reason: None,
            created_ms: now(),
            ended_ms: None,
            title: "goal".into(),
            relation_source: None,
            relation_confidence: None,
            capabilities: json!({}),
            process_generation: 7,
            attention: None,
        };
        let intent = queued(&store, &mut g, "check");
        let turn = turn();
        bind(&store, &turn, &intent).unwrap();
        store.conn.execute("UPDATE agent_goal_turns SET native_turn='native-turn',generation=7 WHERE turn_id='turn'",[]).unwrap();
        for (native, command, cwd, generation) in [
            ("stale", "node check.js", ws.path.as_str(), 7),
            ("native-turn", "other command", ws.path.as_str(), 7),
            ("native-turn", "node check.js", "/other", 7),
            ("native-turn", "node check.js", ws.path.as_str(), 6),
        ] {
            let mut current = run.clone();
            current.process_generation = generation;
            command_result(
                &store,
                &current,
                native,
                "tool",
                command,
                cwd,
                0,
                "prose says passed",
            )
            .unwrap();
        }
        let count = || {
            store
                .conn
                .query_row("SELECT count(*) FROM agent_goal_results", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap()
        };
        assert_eq!(count(), 0);
        command_result(
            &store,
            &run,
            "native-turn",
            "tool",
            "node check.js",
            &ws.path,
            1,
            "actual failure\n",
        )
        .unwrap();
        command_result(
            &store,
            &run,
            "native-turn",
            "tool",
            "node check.js",
            &ws.path,
            0,
            "changed duplicate",
        )
        .unwrap();
        assert_eq!(count(), 1);
        let recorded: (i64, String) = store
            .conn
            .query_row(
                "SELECT exit_code,evidence FROM agent_goal_results",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            recorded,
            (1, "actual failure\n".into()),
            "duplicate tool cannot replace the native result"
        );
    }
}
