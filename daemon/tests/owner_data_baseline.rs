//! The owner's data stays readable (no backward compatibility with old Overseer
//! versions, but the database and settings production wrote must keep opening). Production runs
//! build 3fa8912f0; `fixtures/baseline-3fa8912f0/` holds a data folder that build wrote (how it
//! was made: its README). This daemon opens it and must read back what 3fa8912f0 read back, with
//! every table, column and row it wrote still there, and a database it makes new has every table
//! and column 3fa8912f0 makes.

mod common;
use common::*;
use rusqlite::{types::ValueRef, Connection};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const HOME_MARK: &str = "/OVERSEER_BASELINE_HOME";
const REPO_MARK: &str = "/OVERSEER_BASELINE_REPO";

fn fixture() -> PathBuf {
    repo_root().join("fixtures/baseline-3fa8912f0")
}

/// Writes the fixture's SQL into a database file, with the folders it names put back.
fn restore(sql: &str, to: &Path, home: &Path, repo: &Path) {
    let sql = sql.replace(HOME_MARK, &home.display().to_string()).replace(REPO_MARK, &repo.display().to_string());
    let conn = Connection::open(to).unwrap();
    conn.execute_batch(&sql).unwrap();
}

/// Every table's and index's definition, by name.
fn schema(conn: &Connection) -> BTreeMap<String, String> {
    let mut stmt = conn.prepare("SELECT type, name, coalesce(sql, '') FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").unwrap();
    stmt.query_map([], |r| Ok((format!("{} {}", r.get::<_, String>(0)?, r.get::<_, String>(1)?), r.get::<_, String>(2)?)))
        .unwrap().map(Result::unwrap).collect()
}

/// Every table's columns, by table.
fn columns(conn: &Connection) -> BTreeMap<String, BTreeSet<String>> {
    let tables: Vec<String> = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").unwrap()
        .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    tables.into_iter().map(|t| {
        let cols = conn.prepare(&format!("SELECT name FROM pragma_table_info('{t}')")).unwrap()
            .query_map([], |r| r.get::<_, String>(0)).unwrap().map(Result::unwrap).collect();
        (t, cols)
    }).collect()
}

/// Every row of every table, each as one line of text.
fn rows(conn: &Connection) -> BTreeMap<String, BTreeSet<String>> {
    let tables: Vec<String> = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").unwrap()
        .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    tables.into_iter().map(|t| {
        let mut stmt = conn.prepare(&format!("SELECT * FROM \"{t}\"")).unwrap();
        let names: Vec<String> = stmt.column_names().into_iter().map(str::to_string).collect();
        let lines = stmt.query_map([], |r| {
            Ok(names.iter().enumerate().map(|(i, name)| format!("{name}={}", match r.get_ref(i).unwrap() {
                ValueRef::Null => "null".to_string(),
                ValueRef::Integer(n) => n.to_string(),
                ValueRef::Real(f) => f.to_string(),
                ValueRef::Text(s) => format!("{:?}", String::from_utf8_lossy(s)),
                ValueRef::Blob(b) => format!("x'{}'", b.iter().map(|x| format!("{x:02x}")).collect::<String>()),
            })).collect::<Vec<_>>().join(" "))
        }).unwrap().map(Result::unwrap).collect();
        (t, lines)
    }).collect()
}

fn daemon_on(home: tempfile::TempDir) -> Daemon {
    let env: Vec<(String, String)> = [
        ("OVERSEER_CODEX_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_CLAUDE_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_OPENCODE_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_GEMINI_PATH", "/nonexistent/harness-disabled-in-tests"),
        ("OVERSEER_SWARM_FIXTURE_API", "1"),
        ("OVERSEER_CONTINUITY_PROBES", "off"),
        ("OVERSEER_PUBLIC_STATUS", "off"),
    ].into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    let mut d = Daemon::new(home, env);
    d.spawn();
    d
}

/// `got` has every field `want` has, with the same value (an answer may gain fields, never lose one).
fn holds(got: &Value, want: &Value, at: &str) {
    match (got, want) {
        (Value::Object(g), Value::Object(w)) => for (k, v) in w {
            holds(g.get(k).unwrap_or_else(|| panic!("{at}.{k} is gone; 3fa8912f0 read {v}")), v, &format!("{at}.{k}"));
        },
        (Value::Array(g), Value::Array(w)) => {
            assert_eq!(g.len(), w.len(), "{at} has {} entries, 3fa8912f0 read {}", g.len(), w.len());
            for (i, (g, w)) in g.iter().zip(w).enumerate() { holds(g, w, &format!("{at}[{i}]")); }
        }
        _ => assert_eq!(got, want, "{at}"),
    }
}

#[test]
fn a_data_folder_written_by_3fa8912f0_opens_with_nothing_lost() {
    let dir = fixture();
    let home = tempfile::Builder::new().prefix("ovs-t").tempdir_in("/tmp").unwrap();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let answers: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("answers.json")).unwrap()
        .replace(HOME_MARK, &home.path().display().to_string()).replace(REPO_MARK, &repo.display().to_string())).unwrap();
    let db = home.path().join("overseer.sqlite");
    restore(&std::fs::read_to_string(dir.join("overseer.sql")).unwrap(), &db, home.path(), &repo);
    restore(&std::fs::read_to_string(dir.join("learning.sql")).unwrap(), &home.path().join("overseer.sqlite.learning"), home.path(), &repo);
    let (before_schema, before_rows) = { let c = Connection::open(&db).unwrap(); (schema(&c), rows(&c)) };
    let home_path = home.path().to_path_buf();
    let mut d = daemon_on(home);
    let ids = &answers["ids"];
    // This Mac's Antigravity sign-in is an account Overseer did not have then.
    let mut groups = d.call("account_group.list", json!({}));
    for group in groups["groups"].as_array_mut().unwrap() {
        group["accounts"].as_array_mut().unwrap().retain(|a| a != "system-antigravity" && a["id"] != "system-antigravity");
    }
    let reads = [
        ("settings", d.call("settings.get", json!({}))),
        ("audio", d.call("audio.get", json!({}))),
        ("groups", groups),
        ("preferences", d.call("client.preferences.get", json!({}))),
        ("events_a", d.call("events.list", json!({"run_id": ids["a_run"], "limit": 5000}))),
        ("events_b", d.call("events.list", json!({"run_id": ids["b_run"], "limit": 5000}))),
    ];
    for (name, got) in &reads {
        holds(got, &answers["kept"][name], name);
    }
    let state = d.call("state", json!({}));
    for want in answers["kept"]["runs"].as_array().unwrap() {
        let got = state["runs"].as_array().unwrap().iter().find(|r| r["id"] == want["id"]).unwrap_or_else(|| panic!("run {} is gone", want["id"]));
        holds(got, want, &format!("run {}", want["id"]));
    }
    for want in answers["kept"]["tasks"].as_array().unwrap() {
        let got = state["tasks"].as_array().unwrap().iter().find(|t| t["id"] == want["id"]).unwrap_or_else(|| panic!("task {} is gone", want["id"]));
        holds(got, want, &format!("task {}", want["id"]));
    }
    d.shutdown();
    let after = Connection::open(home_path.join("overseer.sqlite")).unwrap();
    let (after_schema, after_rows) = (schema(&after), rows(&after));
    for (name, sql) in &before_schema {
        assert_eq!(after_schema.get(name), Some(sql), "{name} changed when this daemon opened the database");
    }
    let rewritten: BTreeSet<&str> = answers["rewritten_on_start"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    // This computer's sign-ins saved as "<harness> (existing login)" get their first label, their
    // provider's name, when the daemon starts (every account has a label); every
    // other column of their rows, and every other row, stays as 3fa8912f0 wrote it.
    let relabelled = answers["relabelled_on_start"].as_object().cloned().unwrap_or_default();
    let relabel = |table: &str, line: &str| -> String {
        if table != "profiles" { return line.to_string(); }
        for (id, label) in &relabelled {
            if !line.starts_with(&format!("id={id:?} ")) { continue; }
            let start = line.find("name=\"").expect("a profile row has a name") + "name=".len();
            let end = start + 1 + line[start + 1..].find('"').expect("a quoted name");
            return format!("{}{:?}{}", &line[..start], label.as_str().unwrap(), &line[end + 1..]);
        }
        line.to_string()
    };
    for (table, lines) in &before_rows {
        if rewritten.contains(table.as_str()) { continue; }
        let now = after_rows.get(table).unwrap_or_else(|| panic!("table {table} is gone"));
        let lost: Vec<_> = lines.iter().map(|l| relabel(table, l)).filter(|l| !now.contains(l)).collect();
        assert!(lost.is_empty(), "{table} lost or changed rows 3fa8912f0 wrote: {lost:?}");
    }
    let meta = &after_rows["meta"];
    for key in answers["kept"]["meta_keys"].as_array().unwrap() {
        let key = key.as_str().unwrap();
        let was = before_rows["meta"].iter().find(|l| l.starts_with(&format!("key={key:?} "))).unwrap_or_else(|| panic!("fixture has no meta {key}"));
        assert!(meta.contains(was), "meta {key} changed: was {was}");
    }
}

#[test]
fn a_new_database_has_every_table_and_column_3fa8912f0_makes() {
    let dir = fixture();
    let home = tempfile::Builder::new().prefix("ovs-t").tempdir_in("/tmp").unwrap();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let old = home.path().join("baseline.sqlite");
    restore(&std::fs::read_to_string(dir.join("overseer.sql")).unwrap(), &old, home.path(), &repo);
    let fresh_home = tempfile::Builder::new().prefix("ovs-t").tempdir_in("/tmp").unwrap();
    let fresh_path = fresh_home.path().to_path_buf();
    let mut d = daemon_on(fresh_home);
    d.shutdown();
    let (want, got) = (columns(&Connection::open(&old).unwrap()), columns(&Connection::open(fresh_path.join("overseer.sqlite")).unwrap()));
    for (table, cols) in &want {
        let have = got.get(table).unwrap_or_else(|| panic!("a new database has no table {table}"));
        let missing: Vec<_> = cols.difference(have).collect();
        assert!(missing.is_empty(), "a new database's {table} has no {missing:?}");
    }
}

/// Each table's columns in order, with their types, defaults and keys.
fn layout(conn: &Connection) -> BTreeMap<String, Vec<String>> {
    let tables: Vec<String> = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").unwrap()
        .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    tables.into_iter().map(|t| {
        let cols = conn.prepare(&format!("SELECT name, type, \"notnull\", coalesce(dflt_value, ''), pk FROM pragma_table_info('{t}') ORDER BY cid")).unwrap()
            .query_map([], |r| Ok(format!("{} {} notnull={} default={} pk={}", r.get::<_, String>(0)?, r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?, r.get::<_, String>(3)?, r.get::<_, i64>(4)?))).unwrap().map(Result::unwrap).collect();
        (t, cols)
    }).collect()
}

/// A new database is schema 27 as 3fa8912f0 makes it, not only a superset of its columns: code that
/// reads or writes a row by position sees the same layout in a new database as in the owner's.
#[test]
fn a_new_database_lays_out_every_table_index_and_trigger_as_3fa8912f0_does() {
    let dir = fixture();
    let home = tempfile::Builder::new().prefix("ovs-t").tempdir_in("/tmp").unwrap();
    let r = tmp();
    let repo = repo(&r.path().join("repo"));
    let old = home.path().join("baseline.sqlite");
    restore(&std::fs::read_to_string(dir.join("overseer.sql")).unwrap(), &old, home.path(), &repo);
    let fresh_home = tempfile::Builder::new().prefix("ovs-t").tempdir_in("/tmp").unwrap();
    let fresh_path = fresh_home.path().to_path_buf();
    let mut d = daemon_on(fresh_home);
    d.shutdown();
    let (old, fresh) = (Connection::open(&old).unwrap(), Connection::open(fresh_path.join("overseer.sqlite")).unwrap());
    let got = layout(&fresh);
    for (table, cols) in layout(&old) {
        assert_eq!(got.get(&table), Some(&cols), "a new database's {table} is laid out differently from 3fa8912f0's");
    }
    let objects = |conn: &Connection| -> BTreeSet<String> {
        conn.prepare("SELECT type || ' ' || name FROM sqlite_master WHERE type IN ('index','trigger') AND name NOT LIKE 'sqlite_%'").unwrap()
            .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
    };
    let have = objects(&fresh);
    let missing: Vec<_> = objects(&old).into_iter().filter(|o| !have.contains(o)).collect();
    assert!(missing.is_empty(), "a new database has no {missing:?}");
}
