//! Removing an account forgets it: everything Overseer stored about the account goes, as if it had
//! never known it. Past runs keep the account's id and nothing else about it. This computer's own
//! sign-in leaves one row naming its tool, so a restart does not add it back by itself.

use crate::store::Store;
use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

/// What a kept label or message says in place of a removed account's name.
pub const REMOVED_WORDS: &str = "a removed account";

/// Tables whose rows are the account's own, by the column holding its id.
const BY_PROFILE: &[(&str, &str)] = &[
    ("account_shown", "profile_id"),
    ("account_group_members", "profile_id"),
    ("account_state", "profile_id"),
    ("auto_account_identity", "profile_id"),
    ("auto_account_plans", "profile_id"),
    ("auto_model_catalogs", "profile_id"),
    ("auto_run_account_evidence", "profile_id"),
    ("auto_measurements", "profile_id"),
    ("auto_daily_aggregates", "profile_id"),
    ("auto_thread_usage_observations", "profile_id"),
];

/// The learning file's tables, all the account's own.
const LEARNING: &[&str] = &[
    "auto_measurements",
    "auto_daily_aggregates",
    "auto_thread_usage_observations",
    "auto_work_observations",
    "auto_allowance_estimates",
];

/// Tables that keep a run's, a task's or a Swarm's history: the account's id stays there, alone.
#[cfg(test)]
const HISTORY: &[&str] = &[
    "runs",
    "task_started_on",
    "watches",
    "auto_pool_claims",
    "shared_booking_intents",
    "shared_booking_windows",
    "swarm_admissions",
    "swarm_allocations",
    "swarm_pool_caps",
    "swarm_reservations",
];

pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS removed_sign_ins(harness TEXT PRIMARY KEY);")?;
    Ok(())
}

/// The tools whose sign-in on this computer the owner removed.
pub fn removed_sign_ins(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT harness FROM removed_sign_ins ORDER BY harness")?;
    let harnesses = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(harnesses)
}

pub fn sign_in_removed(conn: &Connection, harness: &str) -> Result<bool> {
    let found = conn.query_row("SELECT 1 FROM removed_sign_ins WHERE harness=?1", [harness], |_| Ok(())).optional()?;
    Ok(found.is_some())
}

pub fn restore_sign_in(conn: &Connection, harness: &str) -> Result<()> {
    conn.execute("DELETE FROM removed_sign_ins WHERE harness=?1", [harness])?;
    Ok(())
}

/// Runs a removal so that what it deletes is overwritten in the file and leaves the write-ahead
/// log, instead of staying in freed pages.
pub fn erasing<T>(conn: &Connection, removal: impl FnOnce() -> Result<T>) -> Result<T> {
    conn.execute_batch("PRAGMA secure_delete=ON")?;
    let done = removal();
    let flushed = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    conn.execute_batch("PRAGMA secure_delete=OFF")?;
    flushed?;
    done
}

/// Forgets the account in the main file. The caller holds the transaction and deletes the profile.
pub fn forget_stored(store: &Store, profile_id: &str) -> Result<()> {
    let conn = &store.conn;
    let Some(profile) = store.profile(profile_id)? else { return Ok(()) };
    let words = erasable_words(conn, &profile)?;
    let pools = pools(conn, profile_id)?;

    for (table, column) in BY_PROFILE {
        conn.execute(&format!("DELETE FROM {table} WHERE {column}=?1"), [profile_id])?;
    }
    forget_usage(conn, &pools)?;
    forget_settings(conn, profile_id)?;
    forget_in_history(conn, profile_id, &pools)?;
    replace_words(conn, &words)?;

    if profile.is_system {
        conn.execute("INSERT OR IGNORE INTO removed_sign_ins(harness) VALUES(?1)", [&profile.harness])?;
    }
    Ok(())
}

/// Forgets the account in the learning file, which has no transaction with the main one. When
/// that file can't be written, the existing reset marker clears it before it is read again.
pub fn forget_learned(store: &Store, profile_id: &str) -> Result<()> {
    let deleted = erasing(&store.learning_conn, || delete_learned(store, profile_id));
    if !store.learning_persistent || deleted.is_err() {
        store.conn.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('auto_learning_reset_required','1')", [])?;
    }
    Ok(())
}

fn delete_learned(store: &Store, profile_id: &str) -> Result<()> {
    let tx = store.learning_conn.unchecked_transaction()?;
    for table in LEARNING {
        tx.execute(&format!("DELETE FROM {table} WHERE profile_id=?1"), [profile_id])?;
    }
    tx.commit()?;
    Ok(())
}

/// The names the account is stored under. Each holds its email, so one search finds them all.
pub fn identity_words(profile: &crate::store::Profile) -> Vec<String> {
    let account = profile.account.clone().unwrap_or(Value::Null);
    let Some(email) = account["email"].as_str().filter(|email| !email.is_empty()) else { return Vec::new() };

    let mut words: Vec<String> = ["label", "short"].iter()
        .filter_map(|key| account[*key].as_str())
        .filter(|word| word.contains(email))
        .map(str::to_string)
        .collect();
    words.push(email.to_string());
    words.sort_by_key(|word| std::cmp::Reverse(word.len()));
    words.dedup();
    words
}

/// The names to take out of kept text: none while another account shows the same email, which
/// is then still that account's.
pub fn erasable_words(conn: &Connection, profile: &crate::store::Profile) -> Result<Vec<String>> {
    let words = identity_words(profile);
    let Some(email) = words.last() else { return Ok(words) };

    let shared: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM account_shown WHERE email=?1 AND profile_id<>?2)",
        params![email, profile.id], |row| row.get(0))?;
    Ok(if shared { Vec::new() } else { words })
}

/// The usage pools that are this account's alone: its id, and its identity's when no other
/// account is signed in to the same one.
pub fn pools(conn: &Connection, profile_id: &str) -> Result<Vec<String>> {
    let mut pools = vec![profile_id.to_string()];
    let fingerprint: Option<String> = conn
        .query_row("SELECT fingerprint FROM auto_account_identity WHERE profile_id=?1", [profile_id], |row| row.get(0))
        .optional()?;
    let Some(fingerprint) = fingerprint else { return Ok(pools) };

    let shared: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM auto_account_identity WHERE fingerprint=?1 AND profile_id<>?2)",
        params![fingerprint, profile_id], |row| row.get(0))?;
    if !shared {
        pools.push(format!("account/{fingerprint}"));
    }
    Ok(pools)
}

/// Usage readings, and the bookings and claims that are settled.
fn forget_usage(conn: &Connection, pools: &[String]) -> Result<()> {
    for pool in pools {
        conn.execute("DELETE FROM auto_quota_observations WHERE pool_id=?1", [pool])?;
        conn.execute("DELETE FROM auto_pool_claims WHERE pool_id=?1 AND state='released'", [pool])?;
        conn.execute(
            "DELETE FROM shared_booking_windows WHERE pool_id=?1 AND work_unit_id IN
               (SELECT work_unit_id FROM shared_booking_intents WHERE phase='released')", [pool])?;
    }
    conn.execute(
        "DELETE FROM shared_booking_intents WHERE phase='released' AND ?1 IN (profile_id, quota_profile_id)
           AND work_unit_id NOT IN (SELECT work_unit_id FROM shared_booking_windows)", [&pools[0]])?;
    Ok(())
}

/// Settings and caches kept under the account's id.
fn forget_settings(conn: &Connection, profile_id: &str) -> Result<()> {
    conn.execute("DELETE FROM meta WHERE substr(key, -length(?1))=?1", [format!(".{profile_id}")])?;
    conn.execute("UPDATE watches SET profile_id=NULL WHERE profile_id=?1", [profile_id])?;
    Ok(())
}

/// History stays, without what it said about the account.
fn forget_in_history(conn: &Connection, profile_id: &str, pools: &[String]) -> Result<()> {
    conn.execute("UPDATE task_started_on SET account=?2 WHERE profile_id=?1", params![profile_id, "Removed account"])?;
    conn.execute(
        "DELETE FROM events WHERE kind='profile' AND ?1 IN (json_extract(payload,'$.profile_id'), json_extract(payload,'$.profile.id'))",
        [profile_id])?;
    for pool in pools {
        conn.execute("DELETE FROM events WHERE kind='auto_quota' AND json_extract(payload,'$.pool_id')=?1", [pool])?;
    }
    conn.execute(
        "UPDATE events SET payload=json_remove(payload,'$.rate_limits')
          WHERE kind='usage' AND run_id IN (SELECT id FROM runs WHERE profile_id=?1)
            AND json_type(payload,'$.rate_limits') IS NOT NULL",
        [profile_id])?;

    drop_account_entries(conn, "events", "seq", "payload", pools)?;
    drop_account_entries(conn, "overseer_messages", "seq", "card", pools)?;
    Ok(())
}

/// Rewrites one JSON column without the list entries and fields that describe the account.
fn drop_account_entries(conn: &Connection, table: &str, key: &str, column: &str, ids: &[String]) -> Result<()> {
    for id in ids {
        let mut read = conn.prepare(&format!("SELECT {key}, {column} FROM {table} WHERE instr({column}, ?1) > 0"))?;
        let rows = read.query_map([id], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        for (row, text) in rows {
            let Ok(mut value) = serde_json::from_str::<Value>(&text) else { continue };
            if drop_account(&mut value, ids) {
                conn.execute(&format!("UPDATE {table} SET {column}=?2 WHERE {key}=?1"), params![row, value.to_string()])?;
            }
        }
    }
    Ok(())
}

/// Whether a stored JSON object describes one of these accounts.
fn is_account(value: &Value, ids: &[String]) -> bool {
    ["id", "profile_id", "profile", "pool_id"].iter()
        .filter_map(|key| value.get(key).and_then(Value::as_str))
        .any(|found| ids.iter().any(|id| id == found))
}

/// Drops the account's entries from lists and blanks the fields that are the account. True when
/// something changed.
pub(crate) fn drop_account(value: &mut Value, ids: &[String]) -> bool {
    match value {
        Value::Array(items) => {
            let before = items.len();
            items.retain(|item| !is_account(item, ids));
            let mut changed = items.len() != before;
            for item in items {
                changed |= drop_account(item, ids);
            }
            changed
        }
        Value::Object(fields) => {
            let mut changed = false;
            for field in fields.values_mut() {
                if is_account(field, ids) {
                    *field = Value::Null;
                    changed = true;
                } else {
                    changed |= drop_account(field, ids);
                }
            }
            changed
        }
        _ => false,
    }
}

/// Replaces the account's names in every text column of every table that may be rewritten.
/// The tables of the accounts themselves are left alone: what is left in them is other accounts'.
pub fn replace_words(conn: &Connection, words: &[String]) -> Result<()> {
    let Some(email) = words.last() else { return Ok(()) };
    let accounts_own = |table: &String| table == "profiles" || BY_PROFILE.iter().any(|(name, _)| name == table);
    for table in rewritable_tables(conn)?.into_iter().filter(|table| !accounts_own(table)) {
        let columns = text_columns(conn, &table)?;
        if columns.is_empty() {
            continue;
        }
        let replaced = |column: &String| words.iter().fold(format!("\"{column}\""), |text, word| {
            format!("replace({text}, {}, {})", quoted(word), quoted(REMOVED_WORDS))
        });
        let sets: Vec<String> = columns.iter().map(|column| format!("\"{column}\"={}", replaced(column))).collect();
        let finds: Vec<String> = columns.iter().map(|column| format!("instr(\"{column}\", ?1) > 0")).collect();
        conn.execute(&format!("UPDATE \"{table}\" SET {} WHERE {}", sets.join(", "), finds.join(" OR ")), [email])?;
    }
    Ok(())
}

fn quoted(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// Every table but the ones a trigger keeps from being updated (they hold ids only).
fn rewritable_tables(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
           AND name NOT IN (SELECT tbl_name FROM sqlite_master WHERE type='trigger' AND sql LIKE '%BEFORE UPDATE%')")?;
    let tables = stmt.query_map([], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(tables)
}

fn text_columns(conn: &Connection, table: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare("SELECT name FROM pragma_table_info(?1) WHERE upper(type) IN ('TEXT', '') AND pk=0")?;
    let columns = stmt.query_map([table], |row| row.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(columns)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn store() -> Store {
        Store::open(std::path::Path::new(":memory:")).unwrap()
    }

    fn account(store: &Store, id: &str, system: bool, email: &str) {
        store.insert_profile(&crate::store::Profile { id: id.into(), name: email.into(), harness: "claude".into(), home: None,
            is_system: system, created_ms: 1, account: None }).unwrap();
        store.record_account_shown(id, Some(email), Some("max"), 1).unwrap();
    }

    /// Every column that holds an account's id is either deleted with it or known history.
    #[test]
    fn every_table_keyed_by_an_account_is_decided() {
        let store = store();
        for conn in [&store.conn, &store.learning_conn] {
            let mut stmt = conn.prepare(
                "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c
                  WHERE m.type='table' AND c.name IN ('profile_id','quota_profile_id','target_profile_id','pool_id') GROUP BY m.name").unwrap();
            let tables: Vec<String> = stmt.query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
            for table in tables {
                let decided = BY_PROFILE.iter().any(|(name, _)| *name == table) || LEARNING.contains(&table.as_str())
                    || HISTORY.contains(&table.as_str()) || table == "auto_quota_observations";
                assert!(decided, "{table} holds an account's id: delete it with the account, or list it as history");
            }
        }
    }

    #[test]
    fn a_forgotten_account_leaves_no_name_and_its_marker_only() {
        let store = store();
        account(&store, "system-claude", true, "sam…@work.example");
        account(&store, "p-kept", false, "ana…@shop.example");
        let label = "Claude Max · sam…@work.example";
        store.conn.execute("INSERT INTO meta(key,value) VALUES('antigravity.catalog.system-claude','{}')", []).unwrap();
        store.insert_event(1, None, None, "profile", "daemon", "exact", &json!({"profile_id": "system-claude", "action": "account"})).unwrap();
        store.insert_event(2, None, None, "trouble", "daemon", "exact", &json!({"choices": {"accounts": [
            {"id": "system-claude", "account": {"plan": "Max", "label": label}}, {"id": "p-kept", "name": "ana…@shop.example"}]},
            "offers": [{"profile": "system-claude", "label": format!("Continue on {label}")}], "line": format!("Moved to {label}")})).unwrap();

        let tx = store.conn.unchecked_transaction().unwrap();
        forget_stored(&store, "system-claude").unwrap();
        store.delete_profile("system-claude").unwrap();
        tx.commit().unwrap();

        let kept: Vec<String> = store.conn.prepare("SELECT payload FROM events").unwrap().query_map([], |row| row.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(kept.len(), 1, "its own event is gone: {kept:?}");
        let trouble: Value = serde_json::from_str(&kept[0]).unwrap();
        assert_eq!(trouble["choices"]["accounts"], json!([{"id": "p-kept", "name": "ana…@shop.example"}]));
        assert_eq!(trouble["offers"], json!([]));
        assert_eq!(trouble["line"], "Moved to a removed account");
        let cached: i64 = store.conn.query_row("SELECT count(*) FROM meta WHERE key LIKE 'antigravity.catalog.%'", [], |row| row.get(0)).unwrap();
        assert_eq!(cached, 0);
        assert_eq!(removed_sign_ins(&store.conn).unwrap(), ["claude"]);
        assert!(store.profile("p-kept").unwrap().unwrap().account.unwrap()["email"] == "ana…@shop.example", "another account is untouched");

        restore_sign_in(&store.conn, "claude").unwrap();
        assert!(!sign_in_removed(&store.conn, "claude").unwrap());
    }

    /// Two accounts can show the same email (one address on two tools): the kept one keeps it.
    #[test]
    fn an_email_another_account_still_shows_is_left_alone() {
        let store = store();
        account(&store, "system-claude", true, "sam…@work.example");
        account(&store, "system-codex", true, "sam…@work.example");
        store.rename_profile("system-codex", "sam…@work.example").unwrap();
        store.insert_event(1, None, None, "trouble", "daemon", "exact", &json!({"line": "Moved to sam…@work.example"})).unwrap();

        forget_stored(&store, "system-claude").unwrap();
        store.delete_profile("system-claude").unwrap();

        let kept = store.profile("system-codex").unwrap().unwrap();
        assert_eq!(kept.name, "sam…@work.example");
        assert_eq!(kept.account.unwrap()["email"], "sam…@work.example");
        let line: String = store.conn.query_row("SELECT json_extract(payload,'$.line') FROM events", [], |row| row.get(0)).unwrap();
        assert_eq!(line, "Moved to sam…@work.example", "the email is still the other account's");
    }

    #[test]
    fn an_added_account_leaves_no_marker() {
        let store = store();
        account(&store, "p-gone", false, "sam…@work.example");
        forget_stored(&store, "p-gone").unwrap();
        assert!(removed_sign_ins(&store.conn).unwrap().is_empty());
    }
}
