//! Account groups (AC-308 to AC-325, docs/rfcs/account-groups.md). Every account (a profile,
//! including the Mac's default logins and local models) is in exactly one named group. A fresh
//! store has only Personal; an account with no recorded group is in Personal, so the accounts that
//! existed before groups, and the default logins the daemon makes itself, start there.
//!
//! Each group, and each account, is on or off, kept in the store (AC-311, AC-324). `require_usable`
//! is the one check that decides whether an account may be used: every launch path (a new task, a
//! turn, an Overseer reply, a watcher, a Swarm or Auto worker, a retry, a failover, a continuation,
//! an account booking, and the background reads: usage, sign-in status, model and tool lists)
//! calls it, and `tests::every_launch_path_calls_the_check` fails when one doesn't.
//!
//! Known limit: the switches are kept by the daemon, so an agent with
//! terminal access can reach the daemon's socket and turn a group back on itself. Groups keep
//! accounts apart for the owner; they are not a sandbox against an agent.

use crate::daemon::{now, Daemon};
use crate::server::ProtoError;
use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

/// The group every account starts in. It can be renamed but not deleted.
pub const PERSONAL: &str = "personal";
/// The refusal while an account's group is off.
pub const OFF_CODE: &str = "account_group_off";
/// The refusal while the account itself is off (AC-324).
pub const ACCOUNT_OFF_CODE: &str = "account_off";
/// The refusal for an account outside the groups a task or a message may use (AC-321, AC-322).
pub const NOT_ALLOWED_CODE: &str = "account_group_not_allowed";
/// The refusal when no allowed account can take the work (AC-322, AC-323).
pub const UNAVAILABLE_CODE: &str = "account_unavailable";

pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS account_groups(
            id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
            position INTEGER NOT NULL, created_ms INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS account_group_members(
            profile_id TEXT PRIMARY KEY, group_id TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS task_started_on(
            task_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, group_name TEXT NOT NULL,
            profile_id TEXT NOT NULL, account TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS task_account_policy(
            task_id TEXT PRIMARY KEY, may_switch INTEGER NOT NULL, allowed_groups TEXT,
            allowed_accounts TEXT);
         CREATE TABLE IF NOT EXISTS account_group_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS account_state(
            profile_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1);
         CREATE TABLE IF NOT EXISTS account_hidden(
            profile_id TEXT PRIMARY KEY, hidden_ms INTEGER NOT NULL);",
    )?;
    // allowed_accounts (AC-326): NULL is every account in the task's allowed groups.
    conn.execute(
        "INSERT OR IGNORE INTO account_groups(id, name, enabled, position, created_ms) VALUES(?1, 'Personal', 1, 0, ?2)",
        params![PERSONAL, now()],
    )?;
    // "Use:" starts with Personal checked; a group added later starts unchecked (AC-321).
    conn.execute(
        "INSERT OR IGNORE INTO account_group_settings(key, value) VALUES('overseer_use', ?1)",
        [serde_json::to_string(&[PERSONAL])?],
    )?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub enabled: bool,
}

impl Group {
    /// How a picker says why it can't be chosen (AC-313).
    pub fn notice(&self) -> String {
        format!("{} is off", self.name)
    }
}

pub fn groups(conn: &Connection) -> Result<Vec<Group>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, enabled FROM account_groups ORDER BY position, created_ms, id",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Group {
                id: r.get(0)?,
                name: r.get(1)?,
                enabled: r.get::<_, i64>(2)? != 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

fn group(conn: &Connection, id: &str) -> Result<Option<Group>> {
    Ok(conn
        .query_row(
            "SELECT id, name, enabled FROM account_groups WHERE id=?1",
            [id],
            |r| {
                Ok(Group {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    enabled: r.get::<_, i64>(2)? != 0,
                })
            },
        )
        .optional()?)
}

fn require_group(conn: &Connection, id: &str) -> Result<Group> {
    group(conn, id)?
        .ok_or_else(|| ProtoError::new("unknown_group", format!("no account group {id}")).into())
}

/// Codex on local models is the local models' account, so it follows their group and switch
/// (AC-325).
pub fn canonical(profile_id: &str) -> &str {
    if profile_id == crate::continuity::LOCAL_CODEX_PROFILE {
        crate::opencode_bridge::LOCAL_PROFILE
    } else {
        profile_id
    }
}

/// The group an account is in: its recorded group, else Personal.
pub fn group_of(conn: &Connection, profile_id: &str) -> Result<Group> {
    let profile_id = canonical(profile_id);
    let recorded: Option<String> = conn
        .query_row(
            "SELECT group_id FROM account_group_members WHERE profile_id=?1",
            [profile_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = recorded {
        if let Some(g) = group(conn, &id)? {
            return Ok(g);
        }
    }
    require_group(conn, PERSONAL)
}

/// Whether the account's own switch is on (AC-324).
pub fn account_enabled(conn: &Connection, profile_id: &str) -> Result<bool> {
    Ok(conn
        .query_row(
            "SELECT enabled FROM account_state WHERE profile_id=?1",
            [canonical(profile_id)],
            |r| r.get::<_, i64>(0),
        )
        .optional()?
        .is_none_or(|e| e != 0))
}

pub fn set_account_enabled(conn: &Connection, profile_id: &str, enabled: bool) -> Result<()> {
    require_profile(conn, profile_id)?;
    conn.execute(
        "INSERT INTO account_state(profile_id, enabled) VALUES(?1, ?2)
         ON CONFLICT(profile_id) DO UPDATE SET enabled=excluded.enabled",
        params![canonical(profile_id), enabled as i64],
    )?;
    Ok(())
}

/// Whether the owner hid the account: it leaves every account list and picker, and Overseer
/// chooses it for nothing, until it is shown again. Its sign-in is never touched.
pub fn account_hidden(conn: &Connection, profile_id: &str) -> Result<bool> {
    Ok(conn
        .query_row("SELECT 1 FROM account_hidden WHERE profile_id=?1", [canonical(profile_id)], |_| Ok(()))
        .optional()?
        .is_some())
}

/// The hidden accounts, in the order they were hidden.
pub fn hidden_accounts(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT profile_id FROM account_hidden ORDER BY hidden_ms, profile_id")?;
    let ids = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

pub fn set_account_hidden(conn: &Connection, profile_id: &str, hidden: bool) -> Result<()> {
    require_profile(conn, profile_id)?;
    if hidden {
        conn.execute(
            "INSERT OR IGNORE INTO account_hidden(profile_id, hidden_ms) VALUES(?1, ?2)",
            params![canonical(profile_id), now()],
        )?;
    } else {
        conn.execute("DELETE FROM account_hidden WHERE profile_id=?1", [canonical(profile_id)])?;
    }
    Ok(())
}

fn require_profile(conn: &Connection, profile_id: &str) -> Result<()> {
    let exists = conn
        .query_row("SELECT 1 FROM profiles WHERE id=?1", [profile_id], |_| {
            Ok(())
        })
        .optional()?
        .is_some();
    if !exists {
        bail!("no account {profile_id}");
    }
    Ok(())
}

fn profile_row(conn: &Connection, profile_id: &str) -> Result<Option<crate::store::Profile>> {
    Ok(conn
        .query_row(
            "SELECT p.name, p.harness, p.is_system, a.email FROM profiles p LEFT JOIN account_shown a ON a.profile_id = p.id WHERE p.id=?1",
            [profile_id],
            |r| {
                let email: Option<String> = r.get(3)?;
                Ok(crate::store::Profile {
                    id: profile_id.into(),
                    name: r.get(0)?,
                    harness: r.get(1)?,
                    home: None,
                    is_system: r.get::<_, i64>(2)? != 0,
                    created_ms: 0,
                    account: Some(json!({"email": email})),
                })
            },
        )
        .optional()?)
}

/// The account's name in a refusal or a label: "ChatGPT A", "ChatGPT · Mac's default login".
pub fn words_for(conn: &Connection, profile_id: &str) -> String {
    profile_row(conn, profile_id)
        .ok()
        .flatten()
        .map(|p| account_words(&p))
        .unwrap_or_else(|| profile_id.to_string())
}

/// Why an account can't be used now, as the typed refusal every surface shows, or `None`: the
/// account is off, or its group is (AC-312, AC-324). The Mac's default login is an account like
/// any other: nothing special happens when it changes identity.
pub fn refusal(conn: &Connection, profile_id: &str) -> Result<Option<ProtoError>> {
    let pid = canonical(profile_id);
    let g = group_of(conn, pid)?;
    let name = words_for(conn, pid);
    let (code, reason) = if !account_enabled(conn, pid)? {
        (ACCOUNT_OFF_CODE, "account_off")
    } else if !g.enabled {
        (OFF_CODE, "group_off")
    } else {
        return Ok(None);
    };
    // The owner's words (AC-314): "Not allowed to use this account: Work · ChatGPT A is off".
    Ok(Some(
        ProtoError::new(code, format!("Not allowed to use this account: {} · {name} is off", g.name))
            .with_data(json!({"group_id": g.id, "group": g.name, "profile_id": profile_id, "account": name, "reason": reason})),
    ))
}

/// THE check (AC-312, AC-324): an account can be used only while it and its group are on. The
/// refusal is typed and carries the group, so every surface says the same thing.
pub fn require_usable(conn: &Connection, profile_id: &str) -> Result<()> {
    match refusal(conn, profile_id)? {
        None => Ok(()),
        Some(e) => Err(e.into()),
    }
}

/// The check for a background read (usage, sign-in status, model and tool lists, AC-324): nothing
/// runs on an account that is off, or in a group that is off.
pub fn require_background(conn: &Connection, profile_id: &str) -> Result<()> {
    require_usable(conn, profile_id)
}

/// Usable, and in one of these groups (AC-321, AC-322).
pub fn require_in_groups(conn: &Connection, profile_id: &str, allowed: &[String], whose: &str) -> Result<()> {
    require_usable(conn, profile_id)?;
    let g = group_of(conn, profile_id)?;
    if !allowed.contains(&g.id) {
        return Err(ProtoError::new(
            NOT_ALLOWED_CODE,
            format!("{} is not one of {whose} groups", g.name),
        )
        .with_data(json!({"group_id": g.id, "group": g.name, "profile_id": profile_id, "allowed": allowed}))
        .into());
    }
    Ok(())
}

/// Whether the account can be used now and lies in these groups (a quiet filter for pickers,
/// failover, Auto and Continuity, so they never choose what the check would refuse; AC-322).
/// A hidden account is never picked, though an agent already on it goes on.
pub fn usable_in(conn: &Connection, profile_id: &str, allowed: Option<&[String]>) -> bool {
    if !matches!(refusal(conn, profile_id), Ok(None)) || account_hidden(conn, profile_id).unwrap_or(true) {
        return false;
    }
    match allowed {
        None => true,
        Some(ids) => group_of(conn, profile_id).is_ok_and(|g| ids.contains(&g.id)),
    }
}

pub(crate) fn is_overseer_run(conn: &Connection, run_id: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM run_roles WHERE run_id=?1 AND role='overseer'",
        [run_id],
        |_| Ok(()),
    )
    .optional()
    .ok()
    .flatten()
    .is_some()
}

fn task_of_run(conn: &Connection, run_id: &str) -> Option<String> {
    conn.query_row("SELECT task_id FROM runs WHERE id=?1", [run_id], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

/// Overseer's own reply refused (AC-323): which account, and why, with the setting to change it.
fn overseer_refusal(conn: &Connection, profile_id: &str, code: &'static str, why: &str) -> anyhow::Error {
    let g = group_of(conn, profile_id).ok();
    let group = g.as_ref().map(|g| g.name.clone()).unwrap_or_else(|| "Personal".into());
    let account = words_for(conn, profile_id);
    ProtoError::new(code, format!("Overseer's account ({group} · {account}) is {why}"))
        .with_data(json!({"group_id": g.map(|g| g.id), "group": group, "profile_id": profile_id, "overseer": true,
            "reason": why, "setting": "overseer.chat.account"}))
        .into()
}

/// The check for a run's turn. An agent's turn is checked against its account and, when the task
/// has them, its allowed groups. Overseer's own reply runs on Overseer's account while it and its
/// group are on (AC-323), and says which account when it can't.
pub fn require_run_usable(conn: &Connection, run_id: &str, profile_id: &str) -> Result<()> {
    if !is_overseer_run(conn, run_id) {
        require_usable(conn, profile_id)?;
        if let Some(task) = task_of_run(conn, run_id) {
            let (_, allowed) = policy(conn, &task)?;
            // A task keeps the account it started on; its groups bound where it may go next. An
            // account moved out of them after the start is refused like one turned off.
            if let Some(allowed) = allowed {
                let g = group_of(conn, profile_id)?;
                if !allowed.contains(&g.id) {
                    return Err(ProtoError::new(
                        NOT_ALLOWED_CODE,
                        format!("Not allowed to use this account: {} is not one of this task's groups", g.name),
                    )
                    .with_data(json!({"group_id": g.id, "group": g.name, "profile_id": profile_id, "allowed": allowed}))
                    .into());
                }
            }
        }
        return Ok(());
    }
    require_overseer_account(conn, profile_id)
}

/// Overseer's own account (AC-323): it follows the global switches only. "Use:" limits the tasks
/// Overseer starts, never its own model.
pub fn require_overseer_account(conn: &Connection, profile_id: &str) -> Result<()> {
    if let Some(e) = refusal(conn, profile_id)? {
        return Err(overseer_refusal(conn, profile_id, e.code, "turned off"));
    }
    Ok(())
}

/// Whether an error is one of the check's refusals for Overseer's own reply (AC-323).
pub fn is_overseer_refusal(e: &anyhow::Error) -> bool {
    e.downcast_ref::<ProtoError>().is_some_and(|p| p.data["overseer"] == true)
}

/// Overseer's reply has no allowed account to move to (AC-323).
pub fn overseer_unavailable(conn: &Connection, profile_id: &str) -> anyhow::Error {
    overseer_refusal(conn, profile_id, UNAVAILABLE_CODE, "unavailable")
}

/// The groups checked under Overseer's composer ("Use:", AC-321), kept on disk: the allowed set
/// each task Overseer starts copies. A group that is off never counts as checked; it keeps its
/// last state for when it comes back on.
fn saved_use(conn: &Connection) -> Result<Vec<String>> {
    let saved: Option<String> = conn
        .query_row(
            "SELECT value FROM account_group_settings WHERE key='overseer_use'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(saved
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_else(|| vec![PERSONAL.to_string()]))
}

pub fn overseer_use(conn: &Connection) -> Result<Vec<String>> {
    let saved = saved_use(conn)?;
    Ok(groups(conn)?
        .into_iter()
        .filter(|g| g.enabled && saved.contains(&g.id))
        .map(|g| g.id)
        .collect())
}

fn save_overseer_use(conn: &Connection, ids: &[String]) -> Result<()> {
    conn.execute(
        "INSERT INTO account_group_settings(key, value) VALUES('overseer_use', ?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [serde_json::to_string(ids)?],
    )?;
    Ok(())
}

/// Single accounts checked under "Use:" besides whole groups (AC-326): usable ones only, outside
/// the checked groups.
pub fn overseer_use_accounts(conn: &Connection) -> Result<Vec<String>> {
    let saved: Option<String> = conn
        .query_row("SELECT value FROM account_group_settings WHERE key='overseer_use_accounts'", [], |r| r.get(0))
        .optional()?;
    let saved: Vec<String> = saved.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
    let groups = overseer_use(conn)?;
    Ok(saved
        .into_iter()
        .filter(|id| profile_row(conn, id).ok().flatten().is_some())
        .filter(|id| group_of(conn, id).is_ok_and(|g| g.enabled && !groups.contains(&g.id)))
        .collect())
}

pub fn set_overseer_use_accounts(conn: &Connection, ids: &[String]) -> Result<Vec<String>> {
    for id in ids {
        require_profile(conn, id)?;
    }
    conn.execute(
        "INSERT INTO account_group_settings(key, value) VALUES('overseer_use_accounts', ?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [serde_json::to_string(ids)?],
    )?;
    overseer_use_accounts(conn)
}

/// What a task Overseer starts may use (AC-321, AC-326): the checked groups, plus the groups of
/// single checked accounts; and, when single accounts are checked, exactly those accounts and the
/// checked groups' accounts.
pub fn overseer_allowed(conn: &Connection) -> Result<(Vec<String>, Option<Vec<String>>)> {
    let mut groups = overseer_use(conn)?;
    let singles = overseer_use_accounts(conn)?;
    if singles.is_empty() {
        return Ok((groups, None));
    }
    let mut accounts: Vec<String> = Vec::new();
    for g in &groups {
        accounts.extend(members(conn, g)?);
    }
    for a in &singles {
        let g = group_of(conn, a)?.id;
        if !groups.contains(&g) {
            groups.push(g);
        }
        accounts.push(a.clone());
    }
    Ok((groups, Some(accounts)))
}

pub fn set_overseer_use(conn: &Connection, ids: &[String]) -> Result<Vec<String>> {
    let all = groups(conn)?;
    if let Some(bad) = ids.iter().find(|id| !all.iter().any(|g| &g.id == *id)) {
        bail!("no account group {bad}");
    }
    if let Some(off) = ids
        .iter()
        .filter_map(|id| all.iter().find(|g| &g.id == id))
        .find(|g| !g.enabled)
    {
        bail!(
            "{} is off; turn it on before checking it for Overseer",
            off.name
        );
    }
    // Groups that are off keep their remembered state (they can't be changed while off).
    let mut keep: Vec<String> = ids.to_vec();
    for g in all.iter().filter(|g| !g.enabled) {
        if saved_use(conn)?.contains(&g.id) && !keep.contains(&g.id) {
            keep.push(g.id.clone());
        }
    }
    save_overseer_use(conn, &keep)?;
    overseer_use(conn)
}

/// Whether Overseer may switch a task's account, and to which groups (AC-322). Every task now
/// keeps its allowed groups: a task the owner starts may use only its starting account's group
/// unless the owner ticks more (AC-1 of the plan review); a task Overseer starts, the groups
/// checked under its composer when it started (AC-321).
pub fn set_policy(
    conn: &Connection,
    task_id: &str,
    may_switch: bool,
    allowed: Option<&[String]>,
) -> Result<()> {
    conn.execute(
        "INSERT INTO task_account_policy(task_id, may_switch, allowed_groups) VALUES(?1, ?2, ?3)
         ON CONFLICT(task_id) DO UPDATE SET may_switch=excluded.may_switch,
           allowed_groups=COALESCE(excluded.allowed_groups, task_account_policy.allowed_groups)",
        params![
            task_id,
            may_switch as i64,
            allowed.map(|a| serde_json::to_string(a).unwrap())
        ],
    )?;
    Ok(())
}

/// "New tasks can use" (AC-326): only the group they start in (the default), or every group that
/// is on. It fills each new task's allowed groups; asked once when the second group is made.
pub const NEW_TASKS_START_GROUP: &str = "start_group";
pub const NEW_TASKS_ALL_ON: &str = "all_on";

pub fn new_tasks(conn: &Connection) -> Result<String> {
    Ok(conn
        .query_row("SELECT value FROM account_group_settings WHERE key='new_tasks'", [], |r| r.get::<_, String>(0))
        .optional()?
        .filter(|v| v == NEW_TASKS_ALL_ON)
        .unwrap_or_else(|| NEW_TASKS_START_GROUP.to_string()))
}

pub fn new_tasks_asked(conn: &Connection) -> Result<bool> {
    Ok(conn
        .query_row("SELECT 1 FROM account_group_settings WHERE key='new_tasks'", [], |_| Ok(()))
        .optional()?
        .is_some())
}

pub fn set_new_tasks(conn: &Connection, value: &str) -> Result<String> {
    if ![NEW_TASKS_START_GROUP, NEW_TASKS_ALL_ON].contains(&value) {
        bail!("new tasks can use \"{NEW_TASKS_START_GROUP}\" or \"{NEW_TASKS_ALL_ON}\"");
    }
    let first = !new_tasks_asked(conn)?;
    conn.execute(
        "INSERT INTO account_group_settings(key, value) VALUES('new_tasks', ?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [value],
    )?;
    // "Use:" starts from the answer (AC-326): Yes checks every group that is on now; the first No
    // keeps only Personal checked (the second group was checked with "every group selected").
    if first && value == NEW_TASKS_START_GROUP {
        save_overseer_use(conn, &[PERSONAL.to_string()])?;
    }
    if value == NEW_TASKS_ALL_ON {
        let on: Vec<String> = groups(conn)?.into_iter().filter(|g| g.enabled).map(|g| g.id).collect();
        save_overseer_use(conn, &on)?;
    }
    new_tasks(conn)
}

/// The groups a task the owner starts on this account may use (AC-326): its own group, or every
/// group that is on.
pub fn groups_for_new_task(conn: &Connection, profile_id: &str) -> Result<Vec<String>> {
    let start = group_of(conn, profile_id)?.id;
    if new_tasks(conn)? != NEW_TASKS_ALL_ON {
        return Ok(vec![start]);
    }
    // Its starting group first, then every other group that is on.
    let mut ids = vec![start.clone()];
    ids.extend(groups(conn)?.into_iter().filter(|g| g.enabled && g.id != start).map(|g| g.id));
    Ok(ids)
}

/// The accounts a task may use, when the owner narrowed them (AC-326); `None` is every account in
/// its allowed groups.
pub fn task_accounts(conn: &Connection, task_id: &str) -> Result<Option<Vec<String>>> {
    let row: Option<Option<String>> = conn
        .query_row("SELECT allowed_accounts FROM task_account_policy WHERE task_id=?1", [task_id], |r| r.get(0))
        .optional()?;
    Ok(row.flatten().and_then(|a| serde_json::from_str(&a).ok()))
}

/// THE question every path that picks an account asks for a task (AC-326): is it on, and is it in
/// this task's allowed set (its groups, and its accounts when the owner narrowed them).
pub fn usable_for_task(conn: &Connection, task_id: &str, profile_id: &str) -> bool {
    let Ok(groups) = switch_groups(conn, task_id) else { return false };
    if !usable_in(conn, profile_id, Some(&groups)) {
        return false;
    }
    match task_accounts(conn, task_id) {
        Ok(Some(ids)) => ids.iter().any(|id| id == canonical(profile_id)),
        Ok(None) => true,
        Err(_) => false,
    }
}

/// The refusing form of `usable_for_task`, with the check's own words.
pub fn require_in_task(conn: &Connection, task_id: &str, profile_id: &str) -> Result<()> {
    require_in_groups(conn, profile_id, &switch_groups(conn, task_id)?, "this task's")?;
    if let Some(ids) = task_accounts(conn, task_id)? {
        if !ids.iter().any(|id| id == canonical(profile_id)) {
            let name = words_for(conn, profile_id);
            return Err(ProtoError::new(NOT_ALLOWED_CODE, format!("{name} is not one of this task's accounts"))
                .with_data(json!({"profile_id": profile_id, "accounts": ids}))
                .into());
        }
    }
    Ok(())
}

/// The owner ticks the accounts one task may use (AC-326); `None` is every account in its groups.
/// Its starting account always stays in.
pub fn set_task_accounts(conn: &Connection, task_id: &str, ids: Option<&[String]>) -> Result<Option<Vec<String>>> {
    let keep = match ids {
        None => None,
        Some(ids) => {
            for id in ids {
                require_profile(conn, id)?;
            }
            let mut keep: Vec<String> = ids.to_vec();
            let start: Option<String> = conn
                .query_row("SELECT profile_id FROM task_started_on WHERE task_id=?1", [task_id], |r| r.get(0))
                .optional()?;
            if let Some(start) = start {
                if !keep.contains(&start) {
                    keep.insert(0, start);
                }
            }
            Some(keep)
        }
    };
    let (may, groups) = policy(conn, task_id)?;
    conn.execute(
        "INSERT INTO task_account_policy(task_id, may_switch, allowed_groups, allowed_accounts) VALUES(?1, ?2, ?3, ?4)
         ON CONFLICT(task_id) DO UPDATE SET allowed_accounts=excluded.allowed_accounts",
        params![task_id, may as i64, groups.map(|g| serde_json::to_string(&g).unwrap()), keep.as_ref().map(|k| serde_json::to_string(k).unwrap())],
    )?;
    Ok(keep)
}

/// The owner ticks the groups one task may use (AC-326): its starting group always stays in.
pub fn set_task_groups(conn: &Connection, task_id: &str, ids: &[String]) -> Result<Vec<String>> {
    let all = groups(conn)?;
    if let Some(bad) = ids.iter().find(|id| !all.iter().any(|g| &g.id == *id)) {
        bail!("no account group {bad}");
    }
    let mut keep: Vec<String> = ids.to_vec();
    if let Some(start) = started_group(conn, task_id)? {
        if !keep.contains(&start) {
            keep.insert(0, start);
        }
    }
    let (may, _) = policy(conn, task_id)?;
    conn.execute(
        "INSERT INTO task_account_policy(task_id, may_switch, allowed_groups) VALUES(?1, ?2, ?3)
         ON CONFLICT(task_id) DO UPDATE SET allowed_groups=excluded.allowed_groups",
        params![task_id, may as i64, serde_json::to_string(&keep)?],
    )?;
    Ok(keep)
}

/// Lets one more account into a task's allowed set (picking an account outside
/// the task's groups on its limit card "also allows it for this task"): its group joins the task's
/// groups and, so that only that account of the group comes in, the task's accounts are named, the
/// ones it could use before and this one. Nothing changes when it is allowed already. Returns the
/// groups and accounts kept.
pub fn allow_account_for_task(conn: &Connection, task_id: &str, profile_id: &str) -> Result<(Vec<String>, Option<Vec<String>>)> {
    require_profile(conn, profile_id)?;
    let groups = switch_groups(conn, task_id)?;
    let named = task_accounts(conn, task_id)?;
    let group = group_of(conn, profile_id)?.id;
    let pid = canonical(profile_id).to_string();
    let in_groups = groups.contains(&group);
    if in_groups && named.as_ref().is_none_or(|ids| ids.contains(&pid)) {
        return Ok((groups, named));
    }
    let before: Vec<String> = match &named {
        Some(ids) => ids.clone(),
        None => {
            let mut ids = Vec::new();
            for g in &groups {
                ids.extend(members(conn, g)?);
            }
            ids
        }
    };
    let mut ids = before;
    if !ids.contains(&pid) {
        ids.push(pid);
    }
    let mut next = groups.clone();
    if !in_groups {
        next.push(group);
    }
    let kept = set_task_groups(conn, task_id, &next)?;
    let accounts = set_task_accounts(conn, task_id, Some(&ids))?;
    Ok((kept, accounts))
}

fn started_group(conn: &Connection, task_id: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT group_id FROM task_started_on WHERE task_id=?1",
            [task_id],
            |r| r.get(0),
        )
        .optional()?)
}

/// A task's switch permission and allowed groups. A task from before groups keeps its account and
/// may move only inside Personal (owner decision, "Upgrade"); `None` groups is that case.
pub fn policy(conn: &Connection, task_id: &str) -> Result<(bool, Option<Vec<String>>)> {
    let row: Option<(i64, Option<String>)> = conn
        .query_row(
            "SELECT may_switch, allowed_groups FROM task_account_policy WHERE task_id=?1",
            [task_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(match row {
        Some((may, allowed)) => (
            may != 0,
            allowed.and_then(|a| serde_json::from_str(&a).ok()),
        ),
        None => (false, None),
    })
}

/// The groups a move of this task may land in: its own, or Personal for a task from before groups.
pub fn switch_groups(conn: &Connection, task_id: &str) -> Result<Vec<String>> {
    if let Some(groups) = policy(conn, task_id)?.1 {
        return Ok(groups);
    }
    // Auto's own tasks (and Swarm members) keep the accounts frozen for them: their groups.
    if let Some(pool) = crate::account_selection::allowed_profiles(conn, task_id)? {
        let mut ids: Vec<String> = Vec::new();
        for p in pool {
            let g = group_of(conn, &p)?.id;
            if !ids.contains(&g) {
                ids.push(g);
            }
        }
        if !ids.is_empty() {
            return Ok(ids);
        }
    }
    Ok(vec![PERSONAL.to_string()])
}

/// Overseer's own move of a task to another account (failover, Auto, Continuity): only with
/// Continuity on, only into the task's allowed groups, and only onto an account that is usable (AC-315,
/// AC-322). The owner's own choices ("Continue on another account", a Yes to a proposal) go
/// through `require_owner_move` instead.
pub fn require_switch_allowed(conn: &Connection, task_id: &str, to_profile: &str) -> Result<()> {
    // The owner: with Continuity on, Overseer sends any task's next turns to another
    // account the task may use; with Continuity off it shows the limit card and waits. There is no
    // per-task permission any more: the task's allowed groups and accounts are its control.
    if !crate::continuity::settings().enabled {
        return Err(ProtoError::new(
            "account_switch_not_allowed",
            "Continuity is off: Overseer leaves this task on its account, and it waits on its limit card",
        )
        .into());
    }
    require_in_task(conn, task_id, to_profile)
}

/// The owner moving a task (AC-315): any usable account in the task's allowed set. One outside it
/// is ticked for the task first, in its account menu (AC-326).
pub fn require_owner_move(conn: &Connection, task_id: &str, to_profile: &str) -> Result<()> {
    require_in_task(conn, task_id, to_profile)
}

/// Going local when offline (AC-325): with Continuity on, any task may move to a local model
/// without the switch permission, but only to local models in a group that is on and allowed for
/// that task.
pub fn require_local_allowed(conn: &Connection, task_id: &str, to_profile: &str) -> Result<()> {
    require_in_groups(conn, to_profile, &switch_groups(conn, task_id)?, "this task's")?;
    // Narrowed accounts bound cloud moves; the local models follow their group only.
    Ok(())
}

/// The group that keeps this account out of use, if any.
pub fn off_group(conn: &Connection, profile_id: &str) -> Result<Option<Group>> {
    let g = group_of(conn, profile_id)?;
    Ok((!g.enabled).then_some(g))
}

/// Whether an error is a refusal by the check: the account, or its group, is off, or it waits for
/// its group to be picked, or it is outside the allowed groups.
pub fn is_off(e: &anyhow::Error) -> bool {
    e.downcast_ref::<ProtoError>().is_some_and(|p| {
        [OFF_CODE, ACCOUNT_OFF_CODE, NOT_ALLOWED_CODE].contains(&p.code)
    })
}

fn clean_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        bail!("a group name is 1 to 40 characters");
    }
    Ok(name.to_string())
}

fn name_taken(conn: &Connection, name: &str, except: Option<&str>) -> Result<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM account_groups WHERE lower(name)=lower(?1) AND id<>COALESCE(?2, '')",
            params![name, except],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

pub fn add(conn: &Connection, name: &str) -> Result<Group> {
    let name = clean_name(name)?;
    if name_taken(conn, &name, None)? {
        bail!("there is already a group called {name}");
    }
    let id = format!("g-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), 0) + 1 FROM account_groups",
        [],
        |r| r.get(0),
    )?;
    // "Use:" with every group selected selects the new group too; with only some, it starts
    // unchecked (owner evening, AC-321).
    let all_selected = {
        let saved = saved_use(conn)?;
        groups(conn)?.iter().all(|g| saved.contains(&g.id))
    };
    conn.execute(
        "INSERT INTO account_groups(id, name, enabled, position, created_ms) VALUES(?1, ?2, 1, ?3, ?4)",
        params![id, name, position, now()],
    )?;
    if all_selected {
        let mut saved = saved_use(conn)?;
        saved.push(id.clone());
        save_overseer_use(conn, &saved)?;
    }
    Ok(Group {
        id,
        name,
        enabled: true,
    })
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<Group> {
    let mut g = require_group(conn, id)?;
    let name = clean_name(name)?;
    if name_taken(conn, &name, Some(id))? {
        bail!("there is already a group called {name}");
    }
    conn.execute(
        "UPDATE account_groups SET name=?2 WHERE id=?1",
        params![id, name],
    )?;
    g.name = name;
    Ok(g)
}

/// The accounts in a group, of those that exist.
pub fn members(conn: &Connection, id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT p.id FROM profiles p LEFT JOIN account_group_members m ON m.profile_id=p.id
         LEFT JOIN account_groups g ON g.id=m.group_id
         WHERE COALESCE(g.id, ?2)=?1 ORDER BY p.created_ms, p.id",
    )?;
    let rows = stmt
        .query_map(params![id, PERSONAL], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter(|p| p != crate::continuity::LOCAL_CODEX_PROFILE)
        .collect())
}

pub fn delete(conn: &Connection, id: &str) -> Result<()> {
    let g = require_group(conn, id)?;
    if id == PERSONAL {
        bail!("{} is where new accounts go; it can't be deleted", g.name);
    }
    let n = members(conn, id)?.len();
    if n > 0 {
        return Err(ProtoError::new(
            "group_not_empty",
            format!(
                "{} still has {n} account{}; move {} first",
                g.name,
                if n == 1 { "" } else { "s" },
                if n == 1 { "it" } else { "them" }
            ),
        )
        .into());
    }
    conn.execute("DELETE FROM account_group_members WHERE group_id=?1", [id])?;
    conn.execute("DELETE FROM account_groups WHERE id=?1", [id])?;
    Ok(())
}

pub fn set_enabled(conn: &Connection, id: &str, enabled: bool) -> Result<Group> {
    let mut g = require_group(conn, id)?;
    conn.execute(
        "UPDATE account_groups SET enabled=?2 WHERE id=?1",
        params![id, enabled as i64],
    )?;
    // A group is a label that remembers its last state: "Use:" keeps
    // it, shown unchecked while it is off, checked again when it comes back on.
    g.enabled = enabled;
    Ok(g)
}

/// Moves an account into a group.
pub fn move_account(conn: &Connection, profile_id: &str, group_id: &str) -> Result<Group> {
    let g = require_group(conn, group_id)?;
    require_profile(conn, profile_id)?;
    conn.execute(
        "INSERT INTO account_group_members(profile_id, group_id) VALUES(?1, ?2)
         ON CONFLICT(profile_id) DO UPDATE SET group_id=excluded.group_id",
        params![canonical(profile_id), group_id],
    )?;
    Ok(g)
}

pub fn forget_account(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM account_group_members WHERE profile_id=?1",
        [profile_id],
    )?;
    conn.execute("DELETE FROM account_state WHERE profile_id=?1", [profile_id])?;
    conn.execute("DELETE FROM account_hidden WHERE profile_id=?1", [profile_id])?;
    Ok(())
}

/// The account a task started on, kept with the task for good (AC-318): written once, when the
/// task is made; a continuation on another account never changes it.
pub fn record_started_on(
    conn: &Connection,
    task_id: &str,
    profile_id: &str,
    account: &str,
) -> Result<()> {
    let g = group_of(conn, profile_id)?;
    conn.execute(
        "INSERT OR IGNORE INTO task_started_on(task_id, group_id, group_name, profile_id, account) VALUES(?1, ?2, ?3, ?4, ?5)",
        params![task_id, g.id, g.name, profile_id, account],
    )?;
    Ok(())
}

/// A fork (or any copy of a task) keeps its started-on account and its switch policy.
pub fn copy_task(conn: &Connection, from: &str, to: &str) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO task_started_on(task_id, group_id, group_name, profile_id, account)
         SELECT ?2, group_id, group_name, profile_id, account FROM task_started_on WHERE task_id=?1",
        params![from, to],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO task_account_policy(task_id, may_switch, allowed_groups, allowed_accounts)
         SELECT ?2, may_switch, allowed_groups, allowed_accounts FROM task_account_policy WHERE task_id=?1",
        params![from, to],
    )?;
    Ok(())
}

/// "<Group> · <Account>" for a task, by the group's current name (a rename follows). Tasks made
/// before groups existed read their first run's account, in Personal.
#[cfg(test)]
pub fn started_on(conn: &Connection, task_id: &str) -> Result<Option<Value>> {
    let row: Option<(String, String, String, String)> = conn
        .query_row(
            "SELECT s.group_id, COALESCE(g.name, s.group_name), s.profile_id, s.account FROM task_started_on s
             LEFT JOIN account_groups g ON g.id=s.group_id WHERE s.task_id=?1",
            [task_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    Ok(row.map(|(group_id, group, profile_id, account)| {
        json!({"group_id": group_id, "group": group, "profile_id": profile_id, "account": account,
               "label": format!("{group} · {account}")})
    }))
}

/// Everything `state` shows about groups, read once (a few queries, not several per task).
pub struct Snapshot {
    groups: Vec<Group>,
    members: std::collections::HashMap<String, String>,
    started: std::collections::HashMap<String, (String, String, String, String)>,
    policies: std::collections::HashMap<String, (bool, Option<Vec<String>>)>,
    /// Why each account can't be used now (AC-314, AC-324), read once.
    refused: std::collections::HashMap<String, String>,
    accounts_of: std::collections::HashMap<String, Vec<String>>,
}

impl Snapshot {
    pub fn read(conn: &Connection) -> Result<Self> {
        let groups = groups(conn)?;
        let mut members = std::collections::HashMap::new();
        let mut stmt = conn.prepare("SELECT profile_id, group_id FROM account_group_members")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (p, g) = row?;
            members.insert(p, g);
        }
        let mut started = std::collections::HashMap::new();
        let mut stmt = conn.prepare(
            "SELECT task_id, group_id, group_name, profile_id, account FROM task_started_on",
        )?;
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?),
            ))
        })? {
            let (t, v) = row?;
            started.insert(t, v);
        }
        let mut policies = std::collections::HashMap::new();
        let mut accounts_of = std::collections::HashMap::new();
        let mut stmt = conn.prepare("SELECT task_id, allowed_accounts FROM task_account_policy WHERE allowed_accounts IS NOT NULL")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (t, a) = row?;
            if let Ok(ids) = serde_json::from_str::<Vec<String>>(&a) {
                accounts_of.insert(t, ids);
            }
        }
        let mut stmt =
            conn.prepare("SELECT task_id, may_switch, allowed_groups FROM task_account_policy")?;
        for row in stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })? {
            let (t, may, allowed) = row?;
            policies.insert(
                t,
                (
                    may != 0,
                    allowed.and_then(|a| serde_json::from_str(&a).ok()),
                ),
            );
        }
        let mut refused = std::collections::HashMap::new();
        let ids: Vec<String> = conn
            .prepare("SELECT id FROM profiles")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in ids {
            if let Some(e) = refusal(conn, &id)? {
                refused.insert(id, e.message);
            }
        }
        Ok(Self {
            groups,
            members,
            started,
            policies,
            refused,
            accounts_of,
        })
    }
    pub fn group_of(&self, profile_id: &str) -> Option<&Group> {
        self.members
            .get(canonical(profile_id))
            .and_then(|g| self.groups.iter().find(|x| &x.id == g))
            .or_else(|| self.groups.iter().find(|g| g.id == PERSONAL))
    }
    fn label(&self, p: &crate::store::Profile) -> Value {
        let g = self.group_of(&p.id);
        let group = g
            .map(|g| g.name.clone())
            .unwrap_or_else(|| "Personal".into());
        let account = account_words(p);
        json!({"group_id": g.map(|g| g.id.clone()), "group": group, "profile_id": p.id, "account": account,
               "label": format!("{group} · {account}"), "off": self.refused.contains_key(canonical(&p.id))})
    }
    /// The account a task started on (AC-318); a task from before groups reads its first run's.
    pub fn started_on(
        &self,
        task_id: &str,
        first: Option<&crate::store::Profile>,
    ) -> Option<Value> {
        if let Some((group_id, saved_name, profile_id, account)) = self.started.get(task_id) {
            let group = self
                .groups
                .iter()
                .find(|g| &g.id == group_id)
                .map(|g| g.name.clone())
                .unwrap_or_else(|| saved_name.clone());
            return Some(
                json!({"group_id": group_id, "group": group, "profile_id": profile_id, "account": account,
                               "label": format!("{group} · {account}")}),
            );
        }
        first.map(|p| {
            let mut v = self.label(p);
            v.as_object_mut().unwrap().remove("off");
            v
        })
    }
    /// The account a task runs on now (AC-318).
    pub fn current(&self, p: &crate::store::Profile) -> Value {
        self.label(p)
    }
    pub fn policy(&self, task_id: &str) -> Value {
        let allowed = self.policies.get(task_id).cloned().and_then(|(_, g)| g);
        json!({"groups": allowed, "accounts": self.accounts_of.get(task_id)})
    }
    /// The notice of an account whose group is off (AC-314).
    pub fn off_notice(&self, profile_id: &str) -> Option<String> {
        self.refused.get(canonical(profile_id)).cloned()
    }
}

/// One account's switches and state, for every surface (AC-313, AC-324): whether its own switch is
/// on, and whether it can be used now and why not.
pub fn account_status(conn: &Connection, profile_id: &str) -> Result<Value> {
    let refused = refusal(conn, profile_id)?;
    let g = group_of(conn, profile_id)?;
    Ok(json!({"group_id": g.id, "group": g.name, "enabled": account_enabled(conn, profile_id)?,
        "usable": refused.is_none(), "unusable_reason": picker_notice(conn, profile_id)?, "refusal": refused.as_ref().map(|e| e.message.clone()),
        "unusable_code": refused.as_ref().map(|e| e.code)}))
}

/// How a picker says why an account can't be chosen (AC-313): "Work is off", "Off", or nothing
/// when it can be.
pub fn picker_notice(conn: &Connection, profile_id: &str) -> Result<Option<String>> {
    let Some(e) = refusal(conn, profile_id)? else { return Ok(None) };
    Ok(Some(match e.data["reason"].as_str() {
        Some("account_off") => "Off".to_string(),
        _ => format!("{} is off", e.data["group"].as_str().unwrap_or("Its group")),
    }))
}

/// Every group with its accounts and whether it is on, for every surface.
pub fn listing(conn: &Connection) -> Result<Value> {
    let checked = overseer_use(conn)?;
    let singles = overseer_use_accounts(conn)?;
    let mut out = Vec::new();
    for g in groups(conn)? {
        let accounts = members(conn, &g.id)?;
        let mut off = Vec::new();
        for a in &accounts {
            if !account_enabled(conn, a)? {
                off.push(a.clone());
            }
        }
        out.push(json!({"id": g.id, "name": g.name, "enabled": g.enabled, "accounts": accounts,
            "accounts_off": off,
            "overseer_use_accounts": accounts.iter().filter(|a| singles.contains(a)).collect::<Vec<_>>(),
            "deletable": g.id != PERSONAL && accounts.is_empty(), "overseer_use": checked.contains(&g.id), "notice": if g.enabled { Value::Null } else { json!(g.notice()) }}));
    }
    Ok(json!(out))
}

/// The account's name for a task label: its own label (every account has one,
/// this computer's sign-in too).
pub fn account_words(p: &crate::store::Profile) -> String {
    p.name.clone()
}

impl Daemon {
    /// After a group or an account goes off (AC-314, AC-319): a task waiting for a connection or a
    /// usage reset on such an account moves to another account in its allowed set that is on, or,
    /// with none, fails with "Not allowed to use this account" and keeps its message to send again.
    /// Nothing pauses: running turns finish, and a Swarm's next workers
    /// start on its other approved accounts (its admission skips accounts that are off).
    pub fn accounts_went_off(self: &std::sync::Arc<Self>) -> Result<()> {
        let waiting: Vec<String> = {
            let store = self.store.lock().unwrap();
            let mut stmt = store.conn.prepare("SELECT run_id FROM continuity_waits")?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        for run_id in waiting {
            let Ok(run) = self.run(&run_id) else { continue };
            if ![crate::handoff::WAITING_FOR_CONNECTION, crate::handoff::WAITING_FOR_MEMORY].contains(&run.status.as_str()) {
                continue;
            }
            let Some(pid) = run.profile_id.as_deref() else { continue };
            let refused = refusal(&self.store.lock().unwrap().conn, pid)?;
            if let Some(e) = refused {
                self.lose_waiting_account(&run, e.into())?;
            }
        }
        Ok(())
    }

    /// A waiting task whose account went off: another allowed account takes the wait's turn, or
    /// the task fails (AC-314).
    pub(crate) fn lose_waiting_account(self: &std::sync::Arc<Self>, run: &crate::store::Run, error: anyhow::Error) -> Result<()> {
        // The waiting turn goes with the move: the handoff carries it as its pending words.
        if let Ok(Some(_)) = crate::handoff::switch_lost_account(self, run) {
            self.store.lock().unwrap().conn.execute("DELETE FROM continuity_waits WHERE run_id=?1", [&run.id])?;
            return Ok(());
        }
        self.fail_waiting_account_off(run, error)
    }

    /// A waiting task whose account can't be used fails with the refusal; its message stays on
    /// its failed turn, to send again (AC-314).
    pub(crate) fn fail_waiting_account_off(&self, run: &crate::store::Run, error: anyhow::Error) -> Result<()> {
        let prompt: Option<String> = {
            let store = self.store.lock().unwrap();
            let turn: Option<String> = store
                .conn
                .query_row("SELECT turn_id FROM continuity_waits WHERE run_id=?1", [&run.id], |r| r.get(0))
                .optional()?;
            store.conn.execute("DELETE FROM continuity_waits WHERE run_id=?1", [&run.id])?;
            match turn {
                Some(t) => {
                    store.conn.execute(
                        "UPDATE turns SET status='failed', ended_ms=?2 WHERE id=?1 AND status='waiting'",
                        params![t, now()],
                    )?;
                    store
                        .conn
                        .query_row("SELECT prompt FROM turns WHERE id=?1", [&t], |r| r.get(0))
                        .optional()?
                }
                None => None,
            }
        };
        let messages: Vec<String> = prompt.into_iter().collect();
        self.fail_account_disabled(run, &error, &messages)
    }

    /// The check, through the daemon's store.
    pub fn require_account_usable(&self, profile_id: &str) -> Result<()> {
        require_usable(&self.store.lock().unwrap().conn, profile_id)
    }

    fn groups_changed(&self, action: &str, detail: Value) -> Result<Value> {
        let (groups, new_tasks, asked) = {
            let store = self.store.lock().unwrap();
            (listing(&store.conn)?, new_tasks(&store.conn)?, new_tasks_asked(&store.conn)?)
        };
        self.emit(
            None,
            None,
            "account_groups",
            "user",
            "exact",
            json!({"action": action, "detail": detail, "groups": groups, "new_tasks": new_tasks, "new_tasks_asked": asked}),
        )?;
        Ok(json!({"groups": groups, "new_tasks": new_tasks, "new_tasks_asked": asked}))
    }

    pub fn account_groups_dispatch(self: &std::sync::Arc<Self>, method: &str, p: &Value) -> Result<Value> {
        let s = |k: &str| {
            p[k].as_str()
                .ok_or_else(|| anyhow::anyhow!("missing string parameter {k}"))
        };
        match method {
            "account_group.list" => {
                let store = self.store.lock().unwrap();
                Ok(json!({"groups": listing(&store.conn)?, "new_tasks": new_tasks(&store.conn)?, "new_tasks_asked": new_tasks_asked(&store.conn)?, "overseer_use": overseer_use(&store.conn)?, "overseer_use_accounts": overseer_use_accounts(&store.conn)?}))
            }
            "account_group.add" => {
                let g = add(&self.store.lock().unwrap().conn, s("name")?)?;
                let mut out = self.groups_changed("added", json!({"id": g.id}))?;
                out["group"] = json!({"id": g.id, "name": g.name, "enabled": g.enabled});
                Ok(out)
            }
            "account_group.rename" => {
                let g = rename(&self.store.lock().unwrap().conn, s("id")?, s("name")?)?;
                self.groups_changed("renamed", json!({"id": g.id, "name": g.name}))
            }
            "account_group.delete" => {
                let id = s("id")?;
                delete(&self.store.lock().unwrap().conn, id)?;
                self.groups_changed("deleted", json!({"id": id}))
            }
            "account_group.set_enabled" => {
                let enabled = p["enabled"]
                    .as_bool()
                    .ok_or_else(|| anyhow::anyhow!("missing boolean parameter enabled"))?;
                let g = set_enabled(&self.store.lock().unwrap().conn, s("id")?, enabled)?;
                // Nothing starts by itself when a group comes back on (AC-319): a waiting task
                // goes on when the owner sends it a message.
                let out = self.groups_changed(
                    if enabled { "on" } else { "off" },
                    json!({"id": g.id, "enabled": enabled}),
                )?;
                if !enabled {
                    self.accounts_went_off()?;
                }
                Ok(out)
            }
            "account_group.overseer_use" => {
                let store = self.store.lock().unwrap();
                Ok(json!({"groups": overseer_use(&store.conn)?, "accounts": overseer_use_accounts(&store.conn)?}))
            }
            "account_group.overseer_use.set" => {
                let ids: Vec<String> = serde_json::from_value(p["groups"].clone())
                    .map_err(|_| anyhow::anyhow!("groups must be a list of group ids"))?;
                let use_now = set_overseer_use(&self.store.lock().unwrap().conn, &ids)?;
                let singles = match p.get("accounts").filter(|v| !v.is_null()) {
                    Some(v) => {
                        let ids: Vec<String> = serde_json::from_value(v.clone()).map_err(|_| anyhow::anyhow!("accounts must be a list of account ids"))?;
                        set_overseer_use_accounts(&self.store.lock().unwrap().conn, &ids)?
                    }
                    None => overseer_use_accounts(&self.store.lock().unwrap().conn)?,
                };
                let mut out = self.groups_changed("overseer_use", json!({"groups": use_now, "accounts": singles}))?;
                out["overseer_use"] = json!(use_now);
                out["overseer_use_accounts"] = json!(singles);
                Ok(out)
            }
            "account.move" => {
                let profile = s("id")?;
                let g = move_account(&self.store.lock().unwrap().conn, profile, s("group_id")?)?;
                let out = self.groups_changed("moved", json!({"profile_id": profile, "group_id": g.id}))?;
                self.accounts_went_off()?;
                Ok(out)
            }
            "account.set_enabled" => {
                let profile = s("id")?;
                let enabled = p["enabled"]
                    .as_bool()
                    .ok_or_else(|| anyhow::anyhow!("missing boolean parameter enabled"))?;
                set_account_enabled(&self.store.lock().unwrap().conn, profile, enabled)?;
                let out = self.groups_changed(
                    if enabled { "account_on" } else { "account_off" },
                    json!({"profile_id": profile, "enabled": enabled}),
                )?;
                if !enabled {
                    self.accounts_went_off()?;
                }
                Ok(out)
            }
            "account.set_hidden" => {
                // Hiding only changes what Overseer lists and picks: no sign-out, and an agent
                // running on the account goes on (nothing is turned off).
                let profile = s("id")?;
                let hidden = p["hidden"]
                    .as_bool()
                    .ok_or_else(|| anyhow::anyhow!("missing boolean parameter hidden"))?;
                {
                    let store = self.store.lock().unwrap();
                    set_account_hidden(&store.conn, profile, hidden)?;
                    if hidden {
                        crate::client_preferences::move_choices_off(&store, profile)?;
                    }
                }
                if hidden {
                    self.emit(None, None, "client_preferences", "user", "exact", json!({"changed": true}))?;
                }
                self.emit(None, None, "profile", "user", "exact",
                    json!({"profile_id": profile, "action": if hidden { "hidden" } else { "unhidden" }, "at": now()}))?;
                Ok(json!({"profile_id": profile, "hidden": hidden, "hidden_accounts": hidden_accounts(&self.store.lock().unwrap().conn)?}))
            }
            "task.account_groups.set" => {
                let task = s("task_id")?;
                self.task(task)?;
                let ids: Vec<String> = serde_json::from_value(p["groups"].clone())
                    .map_err(|_| anyhow::anyhow!("groups must be a list of group ids"))?;
                let kept = set_task_groups(&self.store.lock().unwrap().conn, task, &ids)?;
                // Its accounts too, when given (null: every account in its groups).
                let accounts = match p.get("accounts") {
                    None => task_accounts(&self.store.lock().unwrap().conn, task)?,
                    Some(Value::Null) => set_task_accounts(&self.store.lock().unwrap().conn, task, None)?,
                    Some(v) => {
                        let ids: Vec<String> = serde_json::from_value(v.clone()).map_err(|_| anyhow::anyhow!("accounts must be a list of account ids"))?;
                        set_task_accounts(&self.store.lock().unwrap().conn, task, Some(&ids))?
                    }
                };
                self.emit(Some(task), None, "account_switch_policy", "user", "exact", json!({"groups": kept, "accounts": accounts}))?;
                Ok(json!({"task_id": task, "groups": kept, "accounts": accounts}))
            }
            "account_group.new_tasks.set" => {
                let v = set_new_tasks(&self.store.lock().unwrap().conn, s("value")?)?;
                let mut out = self.groups_changed("new_tasks", json!({"value": v}))?;
                out["new_tasks"] = json!(v);
                Ok(out)
            }
            _ => bail!("unknown method {method}"),
        }
    }
}

pub fn handles(method: &str) -> bool {
    matches!(
        method,
        "account_group.list"
            | "account_group.add"
            | "account_group.rename"
            | "account_group.delete"
            | "account_group.set_enabled"
            | "account.move"
            | "account.set_enabled"
            | "account.set_hidden"
            | "task.account_groups.set"
            | "account_group.new_tasks.set"
            | "account_group.overseer_use"
            | "account_group.overseer_use.set"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Profile, Store};

    fn profile(id: &str, harness: &str, system: bool) -> Profile {
        Profile {
            id: id.into(),
            name: id.into(),
            harness: harness.into(),
            home: None,
            is_system: system,
            created_ms: 1,
            account: None,
        }
    }

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("state.db")).unwrap();
        (dir, store)
    }

    #[test]
    fn ac308_a_fresh_store_has_only_personal() {
        let (_d, store) = store();
        let all = groups(&store.conn).unwrap();
        assert_eq!(
            all,
            vec![Group {
                id: PERSONAL.into(),
                name: "Personal".into(),
                enabled: true
            }]
        );
    }

    #[test]
    fn ac308_add_rename_and_delete_only_when_empty() {
        let (_d, store) = store();
        let c = &store.conn;
        store
            .insert_profile(&profile("p-a", "codex", false))
            .unwrap();
        let work = add(c, "Work").unwrap();
        assert!(add(c, " work ").is_err(), "names are unique, ignoring case");
        assert!(add(c, "").is_err());
        assert_eq!(rename(c, &work.id, "Client A").unwrap().name, "Client A");
        move_account(c, "p-a", &work.id).unwrap();
        assert_eq!(members(c, &work.id).unwrap(), vec!["p-a"]);
        assert!(
            members(c, PERSONAL).unwrap().is_empty(),
            "an account is in exactly one group"
        );
        let refused = delete(c, &work.id).unwrap_err();
        assert!(
            refused.to_string().contains("still has 1 account"),
            "{refused}"
        );
        assert!(delete(c, PERSONAL).is_err(), "Personal is never deleted");
        move_account(c, "p-a", PERSONAL).unwrap();
        delete(c, &work.id).unwrap();
        assert_eq!(groups(c).unwrap().len(), 1);
    }

    #[test]
    fn ac312_the_check_refuses_an_account_whose_group_is_off_with_the_typed_notice() {
        let (_d, store) = store();
        let c = &store.conn;
        store
            .insert_profile(&profile("p-a", "codex", false))
            .unwrap();
        let work = add(c, "Work").unwrap();
        move_account(c, "p-a", &work.id).unwrap();
        require_usable(c, "p-a").unwrap();
        set_enabled(c, &work.id, false).unwrap();
        let e = require_usable(c, "p-a").unwrap_err();
        assert!(is_off(&e));
        assert_eq!(e.to_string(), "Not allowed to use this account: Work · p-a is off");
        require_usable(c, "system-codex").unwrap();
        set_enabled(c, &work.id, true).unwrap();
        require_usable(c, "p-a").unwrap();
        // An account's own switch (AC-324), and Codex on local models follows the local models'.
        set_account_enabled(c, "p-a", false).unwrap();
        assert_eq!(refusal(c, "p-a").unwrap().unwrap().code, ACCOUNT_OFF_CODE);
        store.insert_profile(&profile(crate::opencode_bridge::LOCAL_PROFILE, "opencode", true)).unwrap();
        move_account(c, crate::opencode_bridge::LOCAL_PROFILE, &work.id).unwrap();
        set_enabled(c, &work.id, false).unwrap();
        assert!(require_usable(c, crate::continuity::LOCAL_CODEX_PROFILE).is_err(), "local models follow their group (AC-325)");
    }

    /// A hidden account leaves every pick, but nothing refuses it: an agent already on it goes on.
    #[test]
    fn a_hidden_account_is_never_picked_and_shows_again_unchanged() {
        let (_d, store) = store();
        let c = &store.conn;
        store.insert_profile(&profile("system-claude", "claude", true)).unwrap();
        store.insert_profile(&profile("p-a", "claude", false)).unwrap();
        assert!(usable_in(c, "system-claude", None));
        set_account_hidden(c, "system-claude", true).unwrap();
        set_account_hidden(c, "system-claude", true).unwrap();
        assert!(account_hidden(c, "system-claude").unwrap());
        assert_eq!(hidden_accounts(c).unwrap(), vec!["system-claude".to_string()]);
        assert!(!usable_in(c, "system-claude", None), "a pick skips it");
        assert!(!usable_in(c, "system-claude", Some(&[PERSONAL.to_string()])));
        assert!(usable_in(c, "p-a", None), "other accounts are unchanged");
        require_usable(c, "system-claude").expect("an agent already on it is not refused");
        assert!(account_enabled(c, "system-claude").unwrap(), "hiding is not turning off");
        assert!(set_account_hidden(c, "nobody", true).is_err());
        set_account_hidden(c, "system-claude", false).unwrap();
        assert!(!account_hidden(c, "system-claude").unwrap());
        assert!(hidden_accounts(c).unwrap().is_empty());
        assert!(usable_in(c, "system-claude", None));
        set_account_hidden(c, "p-a", true).unwrap();
        forget_account(c, "p-a").unwrap();
        assert!(hidden_accounts(c).unwrap().is_empty(), "a removed account leaves nothing behind");
    }

    /// AC-325: going local needs no switch permission, but only into the task's groups.
    #[test]
    fn ac325_local_models_only_inside_the_tasks_groups() {
        let (_d, store) = store();
        let c = &store.conn;
        store.insert_profile(&profile(crate::opencode_bridge::LOCAL_PROFILE, "opencode", true)).unwrap();
        let work = add(c, "Work").unwrap();
        set_policy(c, "t-work", false, Some(&[work.id.clone()])).unwrap();
        set_policy(c, "t-personal", false, Some(&[PERSONAL.to_string()])).unwrap();
        require_local_allowed(c, "t-personal", crate::opencode_bridge::LOCAL_PROFILE).unwrap();
        let refused = require_local_allowed(c, "t-work", crate::opencode_bridge::LOCAL_PROFILE).unwrap_err();
        assert!(refused.to_string().contains("is not one of this task's groups"), "{refused}");
        // A cloud move by Overseer is checked against the task's set too (AC-322).
        assert!(require_in_task(c, "t-work", "system-claude").is_err());
    }

    /// AC-326 and the fork: a copy of a task keeps where it started and what it may use.
    #[test]
    fn a_fork_keeps_its_policy_and_started_on() {
        let (_d, store) = store();
        let c = &store.conn;
        store.insert_profile(&profile("p-a", "codex", false)).unwrap();
        let work = add(c, "Work").unwrap();
        move_account(c, "p-a", &work.id).unwrap();
        record_started_on(c, "t-1", "p-a", "ChatGPT A").unwrap();
        set_policy(c, "t-1", true, Some(&[work.id.clone()])).unwrap();
        set_task_accounts(c, "t-1", Some(&["p-a".to_string()])).unwrap();
        copy_task(c, "t-1", "t-fork").unwrap();
        assert_eq!(policy(c, "t-fork").unwrap(), (true, Some(vec![work.id.clone()])));
        assert_eq!(task_accounts(c, "t-fork").unwrap(), Some(vec!["p-a".to_string()]));
        assert_eq!(started_on(c, "t-fork").unwrap().unwrap()["label"], "Work · ChatGPT A");
    }

    #[test]
    fn ac318_the_started_on_label_is_written_once() {
        let (_d, store) = store();
        let c = &store.conn;
        store
            .insert_profile(&profile("p-a", "codex", false))
            .unwrap();
        let work = add(c, "Work").unwrap();
        move_account(c, "p-a", &work.id).unwrap();
        record_started_on(c, "t-1", "p-a", "ChatGPT A").unwrap();
        record_started_on(c, "t-1", "system-claude", "Claude · Mac's default login").unwrap();
        assert_eq!(
            started_on(c, "t-1").unwrap().unwrap()["label"],
            "Work · ChatGPT A"
        );
        rename(c, &work.id, "Office").unwrap();
        assert_eq!(
            started_on(c, "t-1").unwrap().unwrap()["label"],
            "Office · ChatGPT A"
        );
    }

    /// AC-312: every launch path goes through the one check. A function that starts harness work
    /// (it spawns a run's process, writes to a live one, makes a task or a successor, or books an
    /// account) must call `require_usable` / `require_account_usable` itself or reach them
    /// through a function that does. A new launch path that skips it fails here.
    #[test]
    fn every_launch_path_calls_the_check() {
        let src = |f: &str| {
            std::fs::read_to_string(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("src")
                    .join(f),
            )
            .unwrap()
        };
        fn body<'a>(text: &'a str, sig: &str) -> &'a str {
            let start = text.find(sig).unwrap_or_else(|| {
                panic!("{sig} is gone: update this test with the launch path that replaced it")
            });
            let rest = &text[start..];
            let open = rest.find('{').unwrap();
            let mut depth = 0;
            for (i, ch) in rest[open..].char_indices() {
                match ch {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            return &rest[..open + i + 1];
                        }
                    }
                    _ => {}
                }
            }
            rest
        }
        let checked = |b: &str| {
            [
                "require_account_usable(",
                "require_run_account_usable(",
                "account_groups::require_usable(",
                "account_groups::require_run_usable(",
                "account_groups::require_switch_allowed(",
            ]
            .iter()
            .any(|call| b.contains(call))
        };
        let daemon = src("daemon.rs");
        let handoff = src("handoff.rs");
        let booking = src("account_booking.rs");
        let session = src("overseer/session.rs");
        for (file, text, sig) in [
            ("daemon.rs", &daemon, "fn create_task_internal("),
            ("daemon.rs", &daemon, "fn start_turn_internal("),
            ("daemon.rs", &daemon, "fn spawn_process("),
            ("daemon.rs", &daemon, "pub fn handoff_run("),
            ("handoff.rs", &handoff, "fn handoff_checked("),
            (
                "account_booking.rs",
                &booking,
                "pub fn book_shared_account_in_tx(",
            ),
            (
                "account_booking.rs",
                &booking,
                "pub fn book_shared_launch_in_tx(",
            ),
            ("overseer/session.rs", &session, "pub fn queue_message("),
            (
                "overseer/session.rs",
                &session,
                "pub(crate) fn deliver_queued(",
            ),
        ] {
            assert!(
                checked(body(text, sig)),
                "{file} {sig} starts work on an account without the account-group check"
            );
        }
        // The run supervisor is the only way a harness turn's process starts, and the stdin
        // writer the only way a live one takes a new turn: both stay inside checked functions.
        let all: Vec<(String, String)> =
            walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
        for (name, text) in &all {
            let code = text.split("#[cfg(test)]").next().unwrap();
            for (needle, allowed) in [
                ("self.spawn_process(", vec!["daemon.rs"]),
                ("send_stdin_guarded(&run", vec!["daemon.rs"]),
                (
                    "insert_task_and_run_holding(",
                    vec!["daemon.rs", "store.rs"],
                ),
            ] {
                if code.contains(needle) {
                    assert!(allowed.contains(&name.as_str()), "{name} uses {needle}: route it through a function that calls the account-group check");
                }
            }
        }
        // In daemon.rs the process starts only from start_turn_internal (checked above).
        let spawns = daemon
            .split("#[cfg(test)]")
            .next()
            .unwrap()
            .matches("self.spawn_process(")
            .count();
        assert_eq!(
            spawns,
            body(&daemon, "fn start_turn_internal(")
                .matches("self.spawn_process(")
                .count(),
            "spawn_process is called outside start_turn_internal"
        );
    }

    fn walk(dir: &std::path::Path) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                out.extend(walk(&path));
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push((
                    path.file_name().unwrap().to_string_lossy().to_string(),
                    std::fs::read_to_string(&path).unwrap(),
                ));
            }
        }
        out
    }
}
