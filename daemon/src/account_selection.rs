//! Immutable account authority for Auto roots and durable waiting starts.

use anyhow::{anyhow, bail, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Serialize, Deserialize)]
struct SelectedProfile {
    id: String,
    harness: String,
    home: Option<String>,
    generation: Option<i64>,
    fingerprint: Option<String>,
}

fn identity(conn: &Connection, id: &str) -> Result<Option<(String, i64)>> {
    Ok(conn
        .query_row(
            "SELECT fingerprint,generation FROM auto_account_identity WHERE profile_id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?)
}

fn capture_profiles(
    conn: &Connection,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
) -> Result<Vec<SelectedProfile>> {
    capture_profiles_bounded(conn, profiles, evidence, 8)
}

fn capture_profiles_bounded(
    conn: &Connection,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
    limit: usize,
) -> Result<Vec<SelectedProfile>> {
    if profiles.len() > limit {
        bail!("invalid reviewed account selection");
    }
    let mut selected = Vec::new();
    for id in profiles {
        let (harness, home): (String, Option<String>) = conn.query_row(
            "SELECT harness,home FROM profiles WHERE id=?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let expected = evidence
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|value| value["profile_id"].as_str() == Some(id.as_str()))
            })
            .and_then(|value| value["account_generation"].as_i64());
        let current = identity(conn, id)?;
        if expected.is_some() && current.as_ref().map(|(_, generation)| *generation) != expected {
            bail!("selected account identity changed before root admission");
        }
        selected.push(SelectedProfile {
            id: id.clone(),
            harness,
            home,
            generation: expected,
            fingerprint: current
                .filter(|(_, generation)| Some(*generation) == expected)
                .map(|(fingerprint, _)| fingerprint),
        });
    }
    Ok(selected)
}

pub fn freeze(
    conn: &Connection,
    task: &str,
    root: &str,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
) -> Result<()> {
    if profiles.is_empty() {
        bail!("a selected root requires a nonempty account selection");
    }
    freeze_with_origin(conn, task, root, profiles, evidence, "auto_root")
}

pub fn freeze_manual_dispatch(
    conn: &Connection,
    task: &str,
    root: &str,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
) -> Result<()> {
    freeze_with_origin(conn, task, root, profiles, evidence, "manual_dispatch")
}

fn freeze_with_origin(
    conn: &Connection,
    task: &str,
    root: &str,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
    origin: &str,
) -> Result<()> {
    if conn.is_autocommit() {
        bail!("account selection requires an admission transaction");
    }
    let selected = capture_profiles(conn, profiles, evidence)?;
    conn.execute(
        "INSERT INTO auto_account_selections(task_id,root_run_id,profiles,origin) VALUES(?1,?2,?3,?4)",
        params![task, root, serde_json::to_string(&selected)?, origin])?;
    Ok(())
}

fn read(conn: &Connection, task: &str) -> Result<Option<Vec<SelectedProfile>>> {
    let saved: Option<String> = conn
        .query_row(
            "SELECT profiles FROM auto_account_selections WHERE task_id=?1",
            [task],
            |row| row.get(0),
        )
        .optional()?;
    let Some(saved) = saved else {
        return Ok(None);
    };
    if saved.len() > 32768 {
        bail!("invalid saved account selection");
    }
    let rows: Vec<SelectedProfile> = serde_json::from_str(&saved)?;
    if rows.len() > 8
        || rows
            .iter()
            .map(|row| &row.id)
            .collect::<BTreeSet<_>>()
            .len()
            != rows.len()
    {
        bail!("invalid saved account selection");
    }
    Ok(Some(rows))
}

pub fn allowed_profiles(conn: &Connection, task: &str) -> Result<Option<BTreeSet<String>>> {
    if let Some(rows) = read(conn, task)? {
        return Ok(Some(rows.into_iter().map(|row| row.id).collect()));
    }
    let swarm: Option<String> = conn
        .query_row(
            "SELECT swarm_run_id FROM swarm_account_tasks WHERE task_id=?1",
            [task],
            |row| row.get(0),
        )
        .optional()?;
    let Some(swarm) = swarm else {
        return Ok(None);
    };
    let active: String = conn.query_row(
        "SELECT allowed_targets FROM swarm_runs WHERE id=?1",
        [&swarm],
        |row| row.get(0),
    )?;
    let active: BTreeSet<String> = serde_json::from_str(&active)?;
    Ok(Some(
        swarm_selection(conn, &swarm)?
            .1
            .into_iter()
            .map(|row| row.id)
            .filter(|id| active.contains(id))
            .collect(),
    ))
}

fn require_selected_profile(conn: &Connection, selected: &SelectedProfile) -> Result<()> {
    let current: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT harness,home FROM profiles WHERE id=?1",
            [&selected.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    if current.as_ref() != Some(&(selected.harness.clone(), selected.home.clone())) {
        bail!("selected account profile was removed or changed");
    }
    // Credential-free local OpenCode selections have no account identity.
    // A provider-backed OpenCode selection carries one and is held to the
    // same immutable generation/fingerprint check as Codex and Claude.
    if selected.harness != "opencode"
        || selected.generation.is_some()
        || selected.fingerprint.is_some()
    {
        let expected = selected.fingerprint.as_ref().zip(selected.generation);
        let current = identity(conn, &selected.id)?;
        if expected.is_none()
            || current
                .as_ref()
                .map(|(fingerprint, generation)| (fingerprint, *generation))
                != expected
        {
            bail!("selected account {} identity is unknown or changed; start a new agent with selected accounts", selected.id);
        }
    }
    Ok(())
}

pub fn require_profile(conn: &Connection, task: &str, profile: Option<&str>) -> Result<()> {
    let rows = read(conn, task)?;
    if rows.is_none() {
        let swarm: Option<String> = conn
            .query_row(
                "SELECT swarm_run_id FROM swarm_account_tasks WHERE task_id=?1",
                [task],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(swarm) = swarm {
            let profile = profile
                .ok_or_else(|| anyhow!("Swarm managed work requires a selected account profile"))?;
            return require_swarm_profile(conn, &swarm, profile);
        }
        return Ok(());
    }
    let rows = rows.unwrap();
    let profile =
        profile.ok_or_else(|| anyhow!("managed work requires a selected account profile"))?;
    let selected = rows
        .iter()
        .find(|row| row.id == profile)
        .ok_or_else(|| anyhow!("account is outside this agent's selected accounts"))?;
    require_selected_profile(conn, selected)
}

fn original_manual_source(conn: &Connection, task: &str, run: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM auto_account_selections
         WHERE task_id=?1 AND root_run_id=?2 AND origin='manual_dispatch')",
        params![task, run],
        |row| row.get(0),
    )?)
}

fn scripted_swarm_run(conn: &Connection, run: &str) -> Result<bool> {
    if std::env::var("OVERSEER_SWARM_FIXTURE_API").as_deref() != Ok("1") {
        return Ok(false);
    }
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM runs r
         JOIN swarm_account_tasks a ON a.task_id=r.task_id
         WHERE r.id=?1 AND r.harness='generic' AND r.profile_id IS NULL)",
        [run],
        |row| row.get(0),
    )?)
}

pub fn require_run(conn: &Connection, run: &str, allow_original_manual: bool) -> Result<()> {
    if scripted_swarm_run(conn, run)? {
        return Ok(());
    }
    let (task, profile, harness, relation): (String, Option<String>, String, Option<String>) = conn
        .query_row(
            "SELECT task_id,profile_id,harness,relation_source FROM runs WHERE id=?1",
            [run],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )?;
    if allow_original_manual && original_manual_source(conn, &task, run)? {
        return Ok(());
    }
    // A Continuity handoff to Overseer's own local runtime is governed by the task's frozen
    // checked-model list and the live machine guard, not by its cloud-account selection.
    if ((profile.as_deref() == Some(crate::opencode_bridge::LOCAL_PROFILE)
        && harness == crate::opencode_bridge::HARNESS)
        || (profile.as_deref() == Some(crate::continuity::LOCAL_CODEX_PROFILE)
            && matches!(harness.as_str(), "codex" | "codex-app")))
        && relation
            .as_deref()
            .is_some_and(|source| source.starts_with("handoff from "))
    {
        return Ok(());
    }
    require_profile(conn, &task, profile.as_deref())
}

pub fn expected_generation(
    conn: &Connection,
    task: &str,
    profile: Option<&str>,
) -> Result<Option<Option<i64>>> {
    require_profile(conn, task, profile)?;
    Ok(read(conn, task)?.map(|rows| {
        rows.into_iter()
            .find(|row| Some(row.id.as_str()) == profile)
            .and_then(|row| row.generation)
    }))
}

fn waiting_rows(conn: &Connection, unit: &str) -> Result<Option<Vec<SelectedProfile>>> {
    let saved: Option<String> = conn
        .query_row(
            "SELECT profiles FROM auto_account_waits WHERE work_unit_id=?1",
            [unit],
            |row| row.get(0),
        )
        .optional()?;
    let Some(saved) = saved else {
        return Ok(None);
    };
    if saved.len() > 32768 {
        bail!("invalid saved waiting selection");
    }
    let rows: Vec<SelectedProfile> = serde_json::from_str(&saved)?;
    if rows.len() > 8
        || rows
            .iter()
            .map(|row| &row.id)
            .collect::<BTreeSet<_>>()
            .len()
            != rows.len()
    {
        bail!("invalid saved waiting selection");
    }
    Ok(Some(rows))
}

pub fn replay_waiting(
    conn: &Connection,
    unit: &str,
    hash: &str,
    kind: &str,
    parent: Option<&str>,
) -> Result<Option<serde_json::Value>> {
    let row: Option<(String, String, Option<String>, String)> = conn
        .query_row(
            "SELECT w.request_hash,w.kind,w.parent_run_id,COALESCE(d.response,w.response)
         FROM auto_account_waits w LEFT JOIN auto_account_wait_decisions d USING(work_unit_id)
         WHERE w.work_unit_id=?1",
            [unit],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some((saved_hash, saved_kind, saved_parent, response)) = row else {
        return Ok(None);
    };
    if saved_hash != hash || saved_kind != kind || saved_parent.as_deref() != parent {
        bail!(
            "waiting work unit already owns a different reviewed request; use a new work identity"
        );
    }
    if response.len() > 262144 {
        bail!("invalid saved account waiting response");
    }
    let mut response: serde_json::Value = serde_json::from_str(&response)?;
    response["replayed"] = serde_json::json!(true);
    Ok(Some(response))
}

pub fn remember_waiting(
    store: &crate::store::Store,
    unit: &str,
    hash: &str,
    parent: Option<&crate::store::Run>,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
    mut response: serde_json::Value,
) -> Result<serde_json::Value> {
    let kind = if parent.is_some() { "child" } else { "root" };
    let tx = rusqlite::Transaction::new_unchecked(
        &store.conn,
        rusqlite::TransactionBehavior::Immediate,
    )?;
    if !store.auto_mode_enabled()? {
        bail!("Auto Mode was disabled before waiting admission");
    }
    let existing = replay_waiting(&tx, unit, hash, kind, parent.map(|run| run.id.as_str()))?;
    if store.auto_root_intent(unit)?.is_some()
        || store.auto_launch_intent(unit)?.is_some()
        || store.managed_work_unit(unit)?.is_some()
    {
        bail!("automatic work-unit identity was already used");
    }
    let selected = if existing.is_some() {
        let saved =
            waiting_rows(&tx, unit)?.ok_or_else(|| anyhow!("waiting authority disappeared"))?;
        if saved
            .iter()
            .map(|row| row.id.clone())
            .collect::<BTreeSet<_>>()
            != *profiles
        {
            bail!("waiting accounts differ from the immutable reviewed selection");
        }
        saved
    } else {
        capture_profiles(&tx, profiles, evidence)?
    };
    if let Some(parent) = parent {
        match allowed_profiles(&tx, &parent.task_id)? {
            Some(existing) if !profiles.is_subset(&existing) => {
                bail!("requested accounts are outside this agent's selected accounts")
            }
            Some(_) => {}
            None => freeze_manual_dispatch(&tx, &parent.task_id, &parent.id, profiles, evidence)?,
        }
    }
    response["selection_state"] = serde_json::json!("waiting");
    response["allowed_profiles"] = serde_json::json!(profiles);
    response["resume_policy"] = serde_json::json!("refresh_same_reviewed_work_identity");
    response["replayed"] = serde_json::json!(existing.is_some());
    let bytes = serde_json::to_string(&response)?;
    if bytes.len() > 262144 {
        bail!("account waiting response exceeds its bound");
    }
    if existing.is_none() {
        tx.execute(
            "INSERT INTO auto_account_waits(work_unit_id,request_hash,kind,parent_run_id,profiles,response)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![unit, hash, kind, parent.map(|run| run.id.as_str()),
                serde_json::to_string(&selected)?, bytes])?;
    }
    tx.execute(
        "INSERT INTO auto_account_wait_decisions(work_unit_id,response) VALUES(?1,?2)
         ON CONFLICT(work_unit_id) DO UPDATE SET response=excluded.response",
        params![unit, bytes],
    )?;
    tx.commit()?;
    Ok(response)
}

pub fn freeze_root_for_unit(
    conn: &Connection,
    unit: &str,
    hash: &str,
    task: &str,
    root: &str,
    profiles: &BTreeSet<String>,
    evidence: &serde_json::Value,
) -> Result<()> {
    if replay_waiting(conn, unit, hash, "root", None)?.is_none() {
        return freeze(conn, task, root, profiles, evidence);
    }
    if conn.is_autocommit() {
        bail!("waiting selection requires an admission transaction");
    }
    let rows = waiting_rows(conn, unit)?.ok_or_else(|| anyhow!("waiting authority disappeared"))?;
    if rows
        .iter()
        .map(|row| row.id.clone())
        .collect::<BTreeSet<_>>()
        != *profiles
    {
        bail!("waiting accounts differ from the immutable reviewed selection");
    }
    conn.execute(
        "INSERT INTO auto_account_selections(task_id,root_run_id,profiles,origin)
         VALUES(?1,?2,?3,'auto_root')",
        params![task, root, serde_json::to_string(&rows)?],
    )?;
    Ok(())
}

pub fn require_waiting_admission(
    conn: &Connection,
    unit: &str,
    hash: &str,
    kind: &str,
    parent: Option<&str>,
    profiles: &BTreeSet<String>,
    profile: Option<&str>,
) -> Result<()> {
    if replay_waiting(conn, unit, hash, kind, parent)?.is_none() {
        return Ok(());
    }
    let rows = waiting_rows(conn, unit)?.ok_or_else(|| anyhow!("waiting authority disappeared"))?;
    if rows
        .iter()
        .map(|row| row.id.clone())
        .collect::<BTreeSet<_>>()
        != *profiles
    {
        bail!("waiting accounts differ from the immutable reviewed selection");
    }
    let selected = rows
        .iter()
        .find(|row| Some(row.id.as_str()) == profile)
        .ok_or_else(|| anyhow!("selected route is outside the waiting account authority"))?;
    require_selected_profile(conn, selected)
}

pub fn require_work_unit(conn: &Connection, unit: &str, profile: &str) -> Result<()> {
    let task: Option<String> = conn
        .query_row(
            "SELECT task_id FROM auto_root_intents WHERE work_unit_id=?1
         UNION ALL SELECT r.task_id FROM auto_launch_intents i
           JOIN runs r ON r.id=i.parent_run_id WHERE i.work_unit_id=?1
         UNION ALL SELECT r.task_id FROM managed_work_units m
           JOIN runs r ON r.id=m.parent_run_id WHERE m.work_unit_id=?1 LIMIT 1",
            [unit],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(task) = task {
        require_profile(conn, &task, Some(profile))?;
    }
    Ok(())
}

/// Existing pure admission/resource unit fixtures must now provide a reviewed
/// permission snapshot too. This prepares synthetic data only; it does not
/// bypass the production membership/generation checks exercised by admissions.
#[cfg(test)]
pub(crate) fn seed_test_scope(store: &crate::store::Store, task: &str, root: &str, ids: &[&str]) {
    use sha2::{Digest, Sha256};
    for id in ids {
        store
            .conn
            .execute(
                "INSERT OR IGNORE INTO profiles(id,name,harness,home,is_system,created_ms)
            VALUES(?1,?1,'codex',NULL,0,0)",
                [id],
            )
            .unwrap();
        if identity(&store.conn, id).unwrap().is_none() {
            store
                .record_auto_account_identity(id, &format!("{:x}", Sha256::digest(id.as_bytes())))
                .unwrap();
        }
    }
    let profiles: BTreeSet<String> = ids.iter().map(|s| s.to_string()).collect();
    if let Some(existing) = allowed_profiles(&store.conn, task).unwrap() {
        assert_eq!(
            existing, profiles,
            "fixture must preserve the actual frozen scope"
        );
        return;
    }
    let evidence = serde_json::Value::Array(
        ids.iter()
            .map(|id| {
                serde_json::json!({
                    "profile_id": id,
                    "account_generation": identity(&store.conn, id).unwrap().unwrap().1
                })
            })
            .collect(),
    );
    let tx = store.conn.unchecked_transaction().unwrap();
    freeze_manual_dispatch(&tx, task, root, &profiles, &evidence).unwrap();
    tx.commit().unwrap();
}

/// Serialize the private profile identities behind a reviewed Swarm target list.
pub fn swarm_snapshot(conn: &Connection, targets: &[String]) -> Result<String> {
    if targets.len() > 100 || targets.iter().collect::<BTreeSet<_>>().len() != targets.len() {
        bail!("invalid reviewed Swarm account selection");
    }
    let mut profiles = BTreeSet::new();
    let mut evidence = Vec::new();
    for target in targets {
        let exists = conn
            .prepare("SELECT 1 FROM profiles WHERE id=?1")?
            .exists([target])?;
        if !exists {
            if std::env::var("OVERSEER_SWARM_FIXTURE_API").as_deref() != Ok("1") {
                bail!("selected Swarm account profile is not registered");
            }
            continue;
        }
        profiles.insert(target.clone());
        evidence.push(serde_json::json!({"profile_id":target,
            "account_generation":identity(conn, target)?.map(|(_, generation)| generation)}));
    }
    Ok(serde_json::to_string(&capture_profiles_bounded(
        conn,
        &profiles,
        &serde_json::json!(evidence),
        100,
    )?)?)
}

pub fn freeze_swarm(
    conn: &Connection,
    run: &str,
    targets: &[String],
    expected: Option<&str>,
) -> Result<()> {
    use sha2::{Digest, Sha256};
    if conn.is_autocommit() {
        bail!("Swarm account selection requires an admission transaction");
    }
    let rows = swarm_snapshot(conn, targets)?;
    let digest = format!("{:x}", Sha256::digest(rows.as_bytes()));
    if expected.is_some_and(|expected| expected != digest) {
        bail!("selected Swarm account identity changed before admission");
    }
    conn.execute(
        "INSERT INTO swarm_account_selections(run_id,targets,profiles)
        VALUES(?1,?2,?3)",
        params![run, serde_json::to_string(targets)?, rows],
    )?;
    Ok(())
}

/// A Swarm run's reviewed targets and their frozen identities. A run with no selection (only builds
/// before started one without it) reads as a run with nothing selected: it is listed,
/// shown and stopped like any other, and no account can launch for it.
fn swarm_selection(conn: &Connection, run: &str) -> Result<(Vec<String>, Vec<SelectedProfile>)> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT targets,profiles FROM swarm_account_selections WHERE run_id=?1",
            [run],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((targets, raw)) = row else {
        return Ok((Vec::new(), Vec::new()));
    };
    if raw.len() > 1_048_576 {
        bail!("invalid frozen Swarm selection");
    }
    let rows: Vec<SelectedProfile> = serde_json::from_str(&raw)?;
    if rows.len() > 100 {
        bail!("invalid frozen Swarm selection");
    }
    Ok((serde_json::from_str(&targets)?, rows))
}

fn fixture_account(conn: &Connection, id: &str) -> bool {
    std::env::var("OVERSEER_SWARM_FIXTURE_API").as_deref() == Ok("1")
        && match conn
            .query_row("SELECT is_system FROM profiles WHERE id=?1", [id], |row| {
                row.get::<_, bool>(0)
            })
            .optional()
        {
            Ok(Some(is_system)) => is_system,
            Ok(None) => true,
            Err(_) => false,
        }
}

pub fn require_swarm_subset(conn: &Connection, run: &str, targets: &[String]) -> Result<()> {
    let upper: BTreeSet<String> = swarm_selection(conn, run)?.0.into_iter().collect();
    if targets.iter().any(|target| {
        !upper.contains(target) && !(upper.is_empty() && fixture_account(conn, target))
    }) {
        bail!("account is outside this Swarm run's reviewed selection");
    }
    Ok(())
}

pub fn require_swarm_profile(conn: &Connection, run: &str, profile: &str) -> Result<()> {
    if fixture_account(conn, profile) {
        return Ok(());
    }
    require_swarm_subset(conn, run, &[profile.to_string()])?;
    let active: String = conn.query_row(
        "SELECT allowed_targets FROM swarm_runs WHERE id=?1",
        [run],
        |row| row.get(0),
    )?;
    let active: Vec<String> = serde_json::from_str(&active)?;
    if !active.iter().any(|target| target == profile) {
        bail!("selected Swarm account is disabled for future launches");
    }
    let (_, rows) = swarm_selection(conn, run)?;
    let selected = rows
        .iter()
        .find(|row| row.id == profile)
        .ok_or_else(|| anyhow!("selected Swarm account has no frozen identity"))?;
    require_selected_profile(conn, selected)
}

pub fn swarm_status(conn: &Connection, run: &str) -> Result<serde_json::Value> {
    let (targets, rows) = swarm_selection(conn, run)?;
    let active: String = conn.query_row(
        "SELECT allowed_targets FROM swarm_runs WHERE id=?1",
        [run],
        |row| row.get(0),
    )?;
    let active: Vec<String> = serde_json::from_str(&active)?;
    let fixture = std::env::var("OVERSEER_SWARM_FIXTURE_API").as_deref() == Ok("1");
    let fixture_system = |id: &str| {
        fixture
            && conn
                .query_row("SELECT is_system FROM profiles WHERE id=?1", [id], |row| {
                    row.get::<_, bool>(0)
                })
                .optional()
                .ok()
                .flatten()
                == Some(true)
    };
    let eligible: Vec<String> = rows
        .iter()
        .filter(|row| {
            active.contains(&row.id)
                && (require_selected_profile(conn, row).is_ok() || fixture_system(&row.id))
        })
        .map(|row| row.id.clone())
        .collect();
    let fixture_eligible = fixture
        && active.iter().any(|id| {
            !rows.iter().any(|row| &row.id == id)
                && conn
                    .prepare("SELECT 1 FROM profiles WHERE id=?1")
                    .and_then(|mut query| query.exists([id]))
                    .ok()
                    == Some(false)
        });
    Ok(
        serde_json::json!({"reviewed_targets":targets,"eligible_profiles":eligible,
        "waiting_reason":if active.is_empty() { Some("no_accounts_selected") }
            else if eligible.is_empty() && !fixture_eligible { Some("no_eligible_account") }
            else { None }}),
    )
}
