//! Explicit offline removal of run history and managed account profiles.
//! App removal never calls this. Worktree files and external CLI logins survive.
use anyhow::{bail, Context, Result};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
};

const SELECTED: &[&str] = &[
    "overseer.sqlite",
    "overseer.sqlite-wal",
    "overseer.sqlite-shm",
    "overseer.sqlite.learning",
    "overseer.sqlite.learning-wal",
    "overseer.sqlite.learning-shm",
    "runs",
    "profiles",
];

fn root(home: &Path) -> Result<PathBuf> {
    let canonical = fs::canonicalize(home)?;
    if !home.is_absolute() || canonical != home || home.parent().is_none() {
        bail!("Use the exact, absolute Overseer data directory, without symbolic links");
    }
    let stat = fs::symlink_metadata(home)?;
    if !stat.is_dir() || stat.uid() != unsafe { libc::getuid() } || stat.mode() & 0o077 != 0 {
        bail!("Overseer data directory must be private and owned by this user");
    }
    Ok(canonical)
}

fn offline(home: &Path) -> Result<File> {
    // Never create or truncate a lock during preview. This is the same lifetime
    // lock serve holds, so a new daemon cannot start during the operation.
    let lock = OpenOptions::new()
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(home.join("overseerd.lock"))
        .context("Start and stop Overseer normally before removing its data")?;
    let meta = lock.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.uid() != unsafe { libc::getuid() } {
        bail!("Unsafe daemon lock");
    }
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        bail!("Close the app and stop its daemon before reviewing or removing data; active runs are never interrupted");
    }
    Ok(lock)
}

fn inventory(path: &Path, relative: &Path, out: &mut Vec<Value>) -> Result<()> {
    if out.len() >= 100_000 {
        bail!("Data inventory is too large for one removal preview");
    }
    let stat = fs::symlink_metadata(path)?;
    if stat.file_type().is_symlink()
        || (!stat.is_file() && !stat.is_dir())
        || stat.uid() != unsafe { libc::getuid() }
        || (stat.is_file() && stat.nlink() != 1)
    {
        bail!(
            "Removal refuses linked, special or unowned data: {}",
            relative.display()
        );
    }
    out.push(json!({"path":relative,"directory":stat.is_dir(),"device":stat.dev(),"inode":stat.ino(),"bytes":stat.len(),"mtime":stat.mtime(),"mtime_ns":stat.mtime_nsec(),"ctime":stat.ctime(),"ctime_ns":stat.ctime_nsec()}));
    if stat.is_dir() {
        let mut entries = fs::read_dir(path)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            inventory(&entry.path(), &relative.join(entry.file_name()), out)?;
        }
    }
    Ok(())
}

fn snapshot(home: &Path) -> Result<Value> {
    let mut files = Vec::new();
    for name in SELECTED {
        let path = home.join(name);
        match fs::symlink_metadata(&path) {
            Ok(_) => inventory(&path, Path::new(name), &mut files)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    // SQLite can create SHM while reading WAL. Work only on a private copy so
    // preview and Cancel leave every original byte and directory entry intact.
    let copy = tempfile::tempdir()?;
    for name in ["overseer.sqlite", "overseer.sqlite-wal"] {
        if home.join(name).exists() {
            fs::copy(home.join(name), copy.path().join(name))?;
        }
    }
    let db = Connection::open_with_flags(
        copy.path().join("overseer.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let rows = |sql: &str| -> Result<Vec<Value>> {
        let mut statement = db.prepare(sql)?;
        let records = statement
            .query_map([], |row| {
                Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if records.len() > 100_000 {
            bail!("Too many records for one removal preview");
        }
        Ok(records)
    };
    let runs = rows("SELECT id,title FROM runs ORDER BY id")?;
    let accounts = rows("SELECT id,name FROM profiles ORDER BY id")?;
    let worktrees = rows("SELECT id,path FROM workspaces WHERE removed_ms IS NULL ORDER BY id")?;
    let active: i64 = db.query_row(
        "SELECT count(*) FROM runs WHERE status NOT IN ('completed','failed','interrupted')",
        [],
        |r| r.get(0),
    )?;
    if active != 0 {
        bail!("Stop or finish all recorded runs before removing data; no active run is stopped automatically");
    }
    let stat = fs::metadata(home)?;
    Ok(
        json!({"schema":1,"kind":"remove-run-and-account-data","home":home,"home_device":stat.dev(),"home_inode":stat.ino(),
        "runs":runs,"accounts":accounts,"worktrees_preserved":worktrees,"files":files,
        "preserves":"All worktree files, repositories, external CLI logins, editor profiles, installed apps and Mods. Stored run history and Overseer-managed account profiles are removed."}),
    )
}

fn digest(body: &Value) -> Result<String> {
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(body)?)))
}

pub fn preview(home: &Path) -> Result<Value> {
    let home = root(home)?;
    let _guard = offline(&home)?;
    let mut plan = snapshot(&home)?;
    plan["confirmation"] = json!(digest(&plan)?);
    Ok(plan)
}

pub fn remove(plan: &Value, confirmation: &str) -> Result<Value> {
    let mut body = plan.clone();
    let recorded = body
        .as_object_mut()
        .context("Invalid data-removal preview")?
        .remove("confirmation");
    if recorded.as_ref().and_then(Value::as_str) != Some(confirmation)
        || digest(&body)? != confirmation
    {
        bail!("Review the exact data-removal preview and provide its separate confirmation");
    }
    let home = root(Path::new(
        body["home"]
            .as_str()
            .context("Preview has no data directory")?,
    ))?;
    let _guard = offline(&home)?;
    if snapshot(&home)? != body {
        bail!("Overseer data changed since the preview; review a fresh preview");
    }
    // Keep the lifetime lock and all worktree directories. The same daemon can
    // initialize a fresh database afterward without losing the owner's files.
    for name in SELECTED {
        let path = home.join(name);
        match fs::symlink_metadata(&path) {
            Ok(stat) if stat.is_dir() => fs::remove_dir_all(path)?,
            Ok(_) => fs::remove_file(path)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(
        json!({"status":"removed","preserved":body["preserves"],"worktrees_preserved":body["worktrees_preserved"]}),
    )
}

pub fn cli(args: &[String]) -> Result<()> {
    let output = match args {
        [command, home] if command == "preview" => preview(Path::new(home))?,
        [command, file, confirmation] if command == "confirm" => {
            let plan: Value = serde_json::from_slice(&fs::read(file)?)?;
            remove(&plan, confirmation)?
        }
        _ => bail!("usage: overseerd data-removal preview ABSOLUTE_HOME | confirm PREVIEW_JSON CONFIRMATION"),
    };
    println!("{}", serde_json::to_string_pretty(&output)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    fn fixture() -> tempfile::TempDir {
        let home = tempfile::tempdir().unwrap();
        fs::set_permissions(home.path(), fs::Permissions::from_mode(0o700)).unwrap();
        File::create(home.path().join("overseerd.lock")).unwrap();
        let db = Connection::open(home.path().join("overseer.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE runs(id TEXT,title TEXT,status TEXT); CREATE TABLE profiles(id TEXT,name TEXT); CREATE TABLE workspaces(id TEXT,path TEXT,removed_ms INTEGER);
            INSERT INTO runs VALUES('r1','Build the app','completed'); INSERT INTO profiles VALUES('p1','Personal Codex'); INSERT INTO workspaces VALUES('w1','retained-worktree',NULL);").unwrap();
        for name in ["runs", "profiles", "worktrees", "mods"] {
            fs::create_dir(home.path().join(name)).unwrap();
            fs::write(home.path().join(name).join("keep-or-remove"), name).unwrap();
        }
        fs::write(
            home.path().join("overseer.sqlite.learning"),
            b"learning data",
        )
        .unwrap();
        home
    }
    fn bytes(home: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        fn collect(dir: &Path, root: &Path, result: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    collect(&path, root, result);
                } else {
                    result.push((
                        path.strip_prefix(root).unwrap().to_owned(),
                        fs::read(path).unwrap(),
                    ));
                }
            }
        }
        let mut result = Vec::new();
        collect(home, home, &mut result);
        result.sort();
        result
    }
    #[test]
    fn preview_and_cancel_preserve_all_bytes_and_name_the_affected_data() {
        let home = fixture();
        let home = fs::canonicalize(home.path()).unwrap();
        let before = bytes(&home);
        let plan = preview(&home).unwrap();
        assert_eq!(plan["runs"][0]["name"], "Build the app");
        assert_eq!(plan["accounts"][0]["name"], "Personal Codex");
        assert_eq!(plan["worktrees_preserved"][0]["name"], "retained-worktree");
        assert_eq!(
            bytes(&home),
            before,
            "preview/Cancel cannot mutate the original home"
        );
        assert!(remove(&plan, "wrong confirmation").is_err());
        assert_eq!(bytes(&home), before);
    }
    #[test]
    fn confirmed_removal_preserves_worktrees_mods_external_logins_and_lock() {
        let home = fixture();
        let root = fs::canonicalize(home.path()).unwrap();
        let outside = tempfile::tempdir().unwrap();
        let login = outside.path().join("login");
        fs::write(&login, "external credential fixture").unwrap();
        let plan = preview(&root).unwrap();
        let result = remove(&plan, plan["confirmation"].as_str().unwrap()).unwrap();
        assert_eq!(result["status"], "removed");
        for name in SELECTED {
            assert!(!root.join(name).exists(), "{name} should be removed");
        }
        assert_eq!(
            fs::read(root.join("worktrees/keep-or-remove")).unwrap(),
            b"worktrees"
        );
        assert_eq!(fs::read(root.join("mods/keep-or-remove")).unwrap(), b"mods");
        assert_eq!(fs::read(login).unwrap(), b"external credential fixture");
        assert!(root.join("overseerd.lock").is_file());
    }
    #[test]
    fn busy_daemon_and_active_runs_are_never_stopped_or_removed() {
        let home = fixture();
        let root = fs::canonicalize(home.path()).unwrap();
        let before = bytes(&root);
        let guard = offline(&root).unwrap();
        assert!(preview(&root)
            .unwrap_err()
            .to_string()
            .contains("stop its daemon"));
        drop(guard);
        assert_eq!(bytes(&root), before);
        let db = Connection::open(root.join("overseer.sqlite")).unwrap();
        db.execute("UPDATE runs SET status='running'", []).unwrap();
        drop(db);
        let before = bytes(&root);
        assert!(preview(&root)
            .unwrap_err()
            .to_string()
            .contains("recorded runs"));
        assert_eq!(bytes(&root), before);
    }
    #[test]
    fn stale_inventory_tampered_plan_and_linked_data_are_refused() {
        let home = fixture();
        let root = fs::canonicalize(home.path()).unwrap();
        let plan = preview(&root).unwrap();
        fs::write(root.join("runs/new-result"), b"valuable new work").unwrap();
        let before = bytes(&root);
        assert!(remove(&plan, plan["confirmation"].as_str().unwrap())
            .unwrap_err()
            .to_string()
            .contains("changed"));
        assert_eq!(bytes(&root), before);
        let mut tampered = plan.clone();
        tampered["accounts"][0]["name"] = json!("hidden");
        assert!(remove(&tampered, plan["confirmation"].as_str().unwrap()).is_err());
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("valuable"), b"keep").unwrap();
        symlink(outside.path(), root.join("runs/redirect")).unwrap();
        assert!(preview(&root).is_err());
        assert_eq!(fs::read(outside.path().join("valuable")).unwrap(), b"keep");
    }
    #[test]
    fn fifo_lock_is_refused_without_waiting_for_a_reader_or_touching_data() {
        use std::os::unix::{ffi::OsStrExt, fs::FileTypeExt};
        let home = fixture();
        let root = fs::canonicalize(home.path()).unwrap();
        let lock = root.join("overseerd.lock");
        fs::remove_file(&lock).unwrap();
        let name = std::ffi::CString::new(lock.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let before = fs::symlink_metadata(&lock).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let request = root.clone();
        let worker = std::thread::spawn(move || { tx.send(offline(&request).is_err()).unwrap(); });
        let completed = rx.recv_timeout(std::time::Duration::from_secs(1));
        // A regressed blocking writer must also be retired before reporting
        // failure: a private nonblocking reader releases it without any daemon.
        let rescue = if completed.is_err() {
            Some(OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(&lock).unwrap())
        } else { None };
        worker.join().unwrap();
        drop(rescue);
        assert_eq!(completed.expect("special lock open blocked waiting for a FIFO reader"), true);
        let after = fs::symlink_metadata(&lock).unwrap();
        assert!(after.file_type().is_fifo());
        assert_eq!((before.dev(), before.ino(), before.len()), (after.dev(), after.ino(), after.len()));
        assert!(root.join("overseer.sqlite").is_file());
    }
    #[test]
    fn wal_preview_reads_private_copy_and_does_not_create_original_sidecars() {
        let home = fixture();
        let root = fs::canonicalize(home.path()).unwrap();
        let db = Connection::open(root.join("overseer.sqlite")).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL; INSERT INTO runs VALUES('r2','WAL result','completed');",
        )
        .unwrap();
        let before = bytes(&root);
        let plan = preview(&root).unwrap();
        assert_eq!(plan["runs"].as_array().unwrap().len(), 2);
        assert_eq!(bytes(&root), before);
    }
    #[test]
    fn current_store_schema_is_read_without_initializing_the_original_database() {
        let home = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(home.path()).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        File::create(root.join("overseerd.lock")).unwrap();
        let store = crate::store::Store::open(&root.join("overseer.sqlite")).unwrap();
        drop(store);
        let before = bytes(&root);
        let plan = preview(&root).unwrap();
        assert!(plan["runs"].as_array().unwrap().is_empty());
        assert!(plan["accounts"].as_array().unwrap().is_empty());
        assert_eq!(bytes(&root), before);
    }
}
