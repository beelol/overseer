//! What the daemon keeps of a run's prompts and process output, and how one run is removed or
//! exported for a bug report (AC-336).
//!
//! Retention: the parsed conversation (events, turns) stays until the owner deletes the run. The
//! raw process output (`output-*.log`) and the launch file (`launch.json`: program, arguments,
//! environment and the first prompt) are needed only while the process runs and for recent
//! debugging, so they are removed `RAW_RETENTION_MS` after the run ends.
//!
//! Deletion: `purge` removes one finished run and its descendants' prompts, conversation and
//! files, and overwrites the freed database pages (`secure_delete`), checkpointing the WAL so no
//! copy stays on disk. The run's row stays, marked deleted, so the records that refer to it
//! remain consistent.
//!
//! Export: `diagnostics` describes the store's shape (counts, versions, statuses) without any
//! prompt, output, title, path or account, for attaching to a bug report.
use crate::store::Store;
use anyhow::{bail, Result};
use rusqlite::{params_from_iter, OptionalExtension};
use serde_json::{json, Value};
use std::path::Path;

/// Raw output and launch files are kept for two weeks after a run ends.
pub const RAW_RETENTION_MS: i64 = 14 * 24 * 60 * 60 * 1000;
const DELETED_TITLE: &str = "Deleted run";

/// The run and every run below it.
pub fn tree(store: &Store, root: &str) -> Result<Vec<String>> {
    let mut stmt = store.conn.prepare(
        "WITH RECURSIVE t(id) AS (SELECT id FROM runs WHERE id=?1
           UNION SELECT runs.id FROM runs JOIN t ON runs.parent_run_id=t.id) SELECT id FROM t")?;
    let ids = stmt.query_map([root], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    if ids.is_empty() { return Err(crate::server::unknown_run("")); }
    Ok(ids)
}

fn placeholders(n: usize) -> String { vec!["?"; n].join(",") }

/// What `purge` would remove, without changing anything.
pub fn preview(store: &Store, runs_dir: &Path, root: &str) -> Result<Value> {
    let ids = tree(store, root)?;
    let q = placeholders(ids.len());
    let active: i64 = store.conn.query_row(&format!("SELECT COUNT(*) FROM runs WHERE id IN ({q}) AND ended_ms IS NULL"),
        params_from_iter(ids.iter()), |r| r.get(0))?;
    let events: i64 = store.conn.query_row(&format!("SELECT COUNT(*) FROM events WHERE run_id IN ({q})"),
        params_from_iter(ids.iter()), |r| r.get(0))?;
    let turns: i64 = store.conn.query_row(&format!("SELECT COUNT(*) FROM turns WHERE run_id IN ({q})"),
        params_from_iter(ids.iter()), |r| r.get(0))?;
    let folders = ids.iter().filter(|id| run_folder(runs_dir, id).is_some()).count();
    Ok(json!({"runs": ids.len(), "active": active, "events": events, "turns": turns, "folders": folders}))
}

/// The run's own folder under the runs directory, only when it is a real directory there.
fn run_folder(runs_dir: &Path, id: &str) -> Option<std::path::PathBuf> {
    if id.is_empty() || id.contains('/') || id.contains("..") { return None; }
    let dir = runs_dir.join(id);
    std::fs::symlink_metadata(&dir).ok().filter(|m| m.file_type().is_dir()).map(|_| dir)
}

/// Removes one finished run tree's prompts, conversation and files.
pub fn purge(store: &Store, runs_dir: &Path, root: &str) -> Result<Value> {
    let ids = tree(store, root)?;
    let counted = preview(store, runs_dir, root)?;
    if counted["active"].as_i64().unwrap_or(0) > 0 {
        bail!("Stop the agent before deleting it: {} of its runs are still active", counted["active"]);
    }
    let q = placeholders(ids.len());
    let task: Option<String> = store.conn.query_row("SELECT task_id FROM runs WHERE id=?1", [root], |r| r.get(0)).optional()?;
    store.conn.pragma_update(None, "secure_delete", true)?;
    let tx = store.conn.unchecked_transaction()?;
    tx.execute(&format!("DELETE FROM events WHERE run_id IN ({q})"), params_from_iter(ids.iter()))?;
    tx.execute(&format!("UPDATE turns SET prompt='' WHERE run_id IN ({q})"), params_from_iter(ids.iter()))?;
    tx.execute(&format!("UPDATE runs SET title='{DELETED_TITLE}', launch=NULL, exit_reason=NULL, attention=NULL, run_dir=NULL WHERE id IN ({q})"),
        params_from_iter(ids.iter()))?;
    if let Some(task) = &task {
        // The task's own words go when no other run still belongs to it.
        let others: i64 = tx.query_row(&format!("SELECT COUNT(*) FROM runs WHERE task_id=?1 AND id NOT IN ({q})"),
            params_from_iter(std::iter::once(task).chain(ids.iter())), |r| r.get(0))?;
        if others == 0 {
            tx.execute("UPDATE tasks SET title=?2, prompt='' WHERE id=?1", rusqlite::params![task, DELETED_TITLE])?;
        }
    }
    tx.commit()?;
    // Write the overwritten pages back into the database file and empty the WAL.
    store.conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
    let mut removed = 0;
    for id in &ids {
        if let Some(dir) = run_folder(runs_dir, id) {
            std::fs::remove_dir_all(&dir)?;
            removed += 1;
        }
    }
    Ok(json!({"deleted": true, "runs": ids.len(), "events": counted["events"], "turns": counted["turns"], "folders": removed}))
}

/// Removes raw output and launch files of runs that ended more than `retention_ms` ago.
pub fn prune_raw(store: &Store, runs_dir: &Path, now_ms: i64, retention_ms: i64) -> Result<usize> {
    let cutoff = now_ms.saturating_sub(retention_ms);
    let mut stmt = store.conn.prepare("SELECT id FROM runs WHERE ended_ms IS NOT NULL AND ended_ms < ?1")?;
    let ended = stmt.query_map([cutoff], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut files = 0;
    for id in ended {
        let Some(dir) = run_folder(runs_dir, &id) else { continue };
        for generation in std::fs::read_dir(&dir)?.flatten() {
            if !generation.file_type().map(|t| t.is_dir()).unwrap_or(false) { continue; }
            for file in std::fs::read_dir(generation.path())?.flatten() {
                let name = file.file_name().to_string_lossy().to_string();
                let raw = name == "launch.json" || (name.starts_with("output-") && name.ends_with(".log"));
                if raw && file.file_type().map(|t| t.is_file()).unwrap_or(false) {
                    std::fs::remove_file(file.path())?;
                    files += 1;
                }
            }
        }
    }
    Ok(files)
}

/// The store's shape for a bug report: counts and versions only.
pub fn diagnostics(store: &Store) -> Result<Value> {
    let count = |sql: &str| -> Result<i64> { Ok(store.conn.query_row(sql, [], |r| r.get(0))?) };
    let mut by_status = serde_json::Map::new();
    let mut stmt = store.conn.prepare("SELECT status, COUNT(*) FROM runs GROUP BY status ORDER BY status")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (status, n) = row?;
        by_status.insert(safe_word(&status), json!(n));
    }
    let mut harnesses = serde_json::Map::new();
    let mut stmt = store.conn.prepare("SELECT harness, COALESCE(harness_version,''), COUNT(*) FROM runs GROUP BY 1,2 ORDER BY 1,2")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))? {
        let (harness, version, n) = row?;
        harnesses.insert(format!("{} {}", safe_word(&harness), safe_word(&version)).trim().to_string(), json!(n));
    }
    let mut kinds = serde_json::Map::new();
    let mut stmt = store.conn.prepare("SELECT kind, COUNT(*) FROM events GROUP BY kind ORDER BY kind")?;
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
        let (kind, n) = row?;
        kinds.insert(safe_word(&kind), json!(n));
    }
    let sqlite: String = store.conn.query_row("SELECT sqlite_version()", [], |r| r.get(0))?;
    let integrity: String = store.conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    Ok(json!({
        "daemon": env!("CARGO_PKG_VERSION"), "sqlite": sqlite, "integrity": safe_word(&integrity),
        "tasks": count("SELECT COUNT(*) FROM tasks")?, "runs": by_status, "harnesses": harnesses,
        "events": kinds, "profiles": count("SELECT COUNT(*) FROM profiles")?,
        "contains": "counts and versions only: no prompt, output, title, path, account or email",
    }))
}

/// Statuses, kinds and versions are short machine words; anything else is not exported.
fn safe_word(text: &str) -> String {
    if text.len() <= 40 && text.chars().all(|c| c.is_ascii_alphanumeric() || "._-+".contains(c)) { text.to_string() }
    else { "other".to_string() }
}

/// `overseerd run-data preview RUN | delete RUN --yes | export | prune`, against this data
/// folder (`OVERSEER_HOME` or the standard one).
pub fn cli(args: &[String]) -> Result<()> {
    let store = Store::open(&crate::paths::db_path())?;
    let runs = crate::paths::runs_dir();
    let output = match args {
        [command, run] if command == "preview" => preview(&store, &runs, run)?,
        [command, run, yes] if command == "delete" && yes == "--yes" => purge(&store, &runs, run)?,
        [command] if command == "export" => diagnostics(&store)?,
        [command] if command == "prune" => json!({"removed_files": prune_raw(&store, &runs, crate::daemon::now(), RAW_RETENTION_MS)?}),
        _ => bail!("usage: overseerd run-data preview RUN | delete RUN --yes | export | prune"),
    };
    println!("{}", serde_json::to_string_pretty(&output)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const SECRET_PROMPT: &str = "sk-synthetic-PROMPT-7f3a9c";
    const SECRET_OUTPUT: &str = "ghp_syntheticOUTPUT0000000000000000000000";
    const OTHER: &str = "synthetic-other-run-keeps-this";

    fn seed(store: &Store, runs_dir: &Path, run: &str, task: &str, parent: Option<&str>, words: &str, ended: Option<i64>) {
        let c = &store.conn;
        c.execute("INSERT OR IGNORE INTO workspaces(id,path,repo_root,common_dir,kind,created_ms) VALUES('w','/tmp/w','/tmp/w','/tmp/w/.git','main',1)", []).unwrap();
        c.execute("INSERT OR IGNORE INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES(?1,?2,?2,'/tmp/w','w',1)",
            rusqlite::params![task, format!("Task about {words}")]).unwrap();
        c.execute("INSERT INTO runs(id,task_id,parent_run_id,harness,workspace_id,status,created_ms,ended_ms,title,launch,run_dir)
            VALUES(?1,?2,?3,'codex','w',?4,1,?5,?6,?7,?8)",
            rusqlite::params![run, task, parent, if ended.is_some() { "completed" } else { "running" }, ended,
                format!("Run about {words}"), format!("{{\"initial_stdin\":\"{words}\"}}"), runs_dir.join(run).join("p1").display().to_string()]).unwrap();
        c.execute("INSERT INTO turns(id,run_id,n,prompt,started_ms,status) VALUES(?1,?2,1,?3,1,'done')",
            rusqlite::params![format!("{run}-t1"), run, words]).unwrap();
        c.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(1,?1,?2,'output','harness','exact',?3)",
            rusqlite::params![task, run, json!({"role":"assistant","text": words}).to_string()]).unwrap();
        let dir = runs_dir.join(run).join("p1");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("launch.json"), json!({"initial_stdin": words, "env": {"TOKEN": words}}).to_string()).unwrap();
        fs::write(dir.join("output-000000.log"), format!("{{\"s\":\"o\",\"d\":\"{words}\"}}\n")).unwrap();
    }

    fn on_disk(db: &Path, runs_dir: &Path, needle: &str) -> Vec<String> {
        let mut hits = Vec::new();
        let mut paths = vec![db.to_path_buf()];
        for suffix in ["-wal", "-shm"] {
            let mut p = db.as_os_str().to_os_string(); p.push(suffix); paths.push(p.into());
        }
        let mut stack = vec![runs_dir.to_path_buf()];
        while let Some(dir) = stack.pop() {
            for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
                if entry.file_type().unwrap().is_dir() { stack.push(entry.path()) } else { paths.push(entry.path()) }
            }
        }
        for path in paths {
            if let Ok(bytes) = fs::read(&path) {
                if bytes.windows(needle.len()).any(|w| w == needle.as_bytes()) { hits.push(path.display().to_string()); }
            }
        }
        hits
    }

    #[test]
    fn deleting_one_run_leaves_no_copy_of_its_prompt_or_output_and_keeps_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("overseer.sqlite");
        let runs_dir = dir.path().join("runs");
        let store = Store::open(&db).unwrap();
        let words = format!("{SECRET_PROMPT} {SECRET_OUTPUT}");
        seed(&store, &runs_dir, "root", "task-a", None, &words, Some(10));
        seed(&store, &runs_dir, "child", "task-a", Some("root"), &words, Some(10));
        seed(&store, &runs_dir, "other", "task-b", None, OTHER, Some(10));
        store.conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
        assert!(!on_disk(&db, &runs_dir, SECRET_PROMPT).is_empty(), "the fixture really wrote the secret");

        let plan = preview(&store, &runs_dir, "root").unwrap();
        assert_eq!((plan["runs"].as_i64(), plan["events"].as_i64(), plan["folders"].as_i64()), (Some(2), Some(2), Some(2)));
        let done = purge(&store, &runs_dir, "root").unwrap();
        assert_eq!(done["runs"], 2);

        for secret in [SECRET_PROMPT, SECRET_OUTPUT] {
            assert_eq!(on_disk(&db, &runs_dir, secret), Vec::<String>::new(), "{secret} left on disk");
        }
        assert!(!on_disk(&db, &runs_dir, OTHER).is_empty(), "the other run is intact");
        let title: String = store.conn.query_row("SELECT title FROM runs WHERE id='root'", [], |r| r.get(0)).unwrap();
        assert_eq!(title, DELETED_TITLE);
        let other_events: i64 = store.conn.query_row("SELECT COUNT(*) FROM events WHERE run_id='other'", [], |r| r.get(0)).unwrap();
        assert_eq!(other_events, 1);
        assert!(runs_dir.join("other").exists() && !runs_dir.join("root").exists());
        drop(store);
        // The store still opens and checks clean afterwards.
        let reopened = Store::open(&db).unwrap();
        let ok: String = reopened.conn.query_row("PRAGMA integrity_check", [], |r| r.get(0)).unwrap();
        assert_eq!(ok, "ok");
    }

    #[test]
    fn an_active_run_is_not_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let runs_dir = dir.path().join("runs");
        let store = Store::open(&dir.path().join("overseer.sqlite")).unwrap();
        seed(&store, &runs_dir, "live", "task", None, SECRET_PROMPT, None);
        let error = purge(&store, &runs_dir, "live").unwrap_err().to_string();
        assert!(error.contains("Stop the agent"), "{error}");
        assert!(runs_dir.join("live").exists());
        assert!(purge(&store, &runs_dir, "missing").is_err());
    }

    #[test]
    fn raw_output_and_launch_files_expire_after_the_retention_period() {
        let dir = tempfile::tempdir().unwrap();
        let runs_dir = dir.path().join("runs");
        let store = Store::open(&dir.path().join("overseer.sqlite")).unwrap();
        let now = 100 * RAW_RETENTION_MS;
        seed(&store, &runs_dir, "old", "t1", None, SECRET_PROMPT, Some(now - RAW_RETENTION_MS - 1));
        seed(&store, &runs_dir, "recent", "t2", None, OTHER, Some(now - 1000));
        seed(&store, &runs_dir, "running", "t3", None, OTHER, None);
        assert_eq!(prune_raw(&store, &runs_dir, now, RAW_RETENTION_MS).unwrap(), 2);
        assert!(!runs_dir.join("old/p1/launch.json").exists() && !runs_dir.join("old/p1/output-000000.log").exists());
        assert!(runs_dir.join("recent/p1/launch.json").exists() && runs_dir.join("running/p1/output-000000.log").exists());
        // The parsed conversation is kept until the owner deletes the run.
        let kept: i64 = store.conn.query_row("SELECT COUNT(*) FROM events WHERE run_id='old'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1);
    }

    #[test]
    fn the_diagnostic_export_has_counts_and_no_words() {
        let dir = tempfile::tempdir().unwrap();
        let runs_dir = dir.path().join("runs");
        let store = Store::open(&dir.path().join("overseer.sqlite")).unwrap();
        seed(&store, &runs_dir, "r1", "t1", None, &format!("{SECRET_PROMPT} /Users/example/private"), Some(5));
        store.conn.execute("UPDATE runs SET harness_version=?1 WHERE id='r1'", [format!("1.0 {SECRET_OUTPUT}")]).unwrap();
        let export = diagnostics(&store).unwrap().to_string();
        for leak in [SECRET_PROMPT, SECRET_OUTPUT, "/Users/", "/tmp/w", "Task about", "Run about"] {
            assert!(!export.contains(leak), "{leak} in {export}");
        }
        let value: Value = serde_json::from_str(&export).unwrap();
        assert_eq!(value["runs"]["completed"], 1);
        assert_eq!(value["events"]["output"], 1);
        assert_eq!(value["integrity"], "ok");
    }
}
