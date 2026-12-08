//! Removing an account forgets it: nothing Overseer stored names the account afterwards. Uses the
//! SYNTHETIC account CLI (fixtures/fake-harness/account-cli.js); no real login is read.

mod common;
use common::*;
use serde_json::{json, Value};
use std::path::Path;

struct Lab { d: Daemon, t: tempfile::TempDir, next: std::path::PathBuf }

fn lab() -> Lab {
    let t = tmp();
    let sys = t.path().join("desktop-home");
    std::fs::create_dir_all(&sys).unwrap();
    let next = t.path().join("next-login");
    let cli = repo_root().join("fixtures/fake-harness/account-cli.js").display().to_string();
    let d = Daemon::start(&[("OVERSEER_CODEX_PATH", &cli), ("OVERSEER_CLAUDE_PATH", &cli), ("OVERSEER_TEST_SYSTEM_HOME", sys.to_str().unwrap()),
        ("OVERSEER_HARNESS_ENV_PASSTHROUGH", "FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME"), ("FIXTURE_LOGIN_ACCOUNT_FILE", next.to_str().unwrap())]);
    Lab { d, t, next }
}

impl Lab {
    fn sign_in(&self, id: &str, who: &str) {
        std::fs::write(&self.next, who).unwrap();
        let cmd = self.d.call("profile.login_command", json!({"id": id}));
        let mut c = std::process::Command::new(cmd["program"].as_str().unwrap());
        c.args(cmd["args"].as_array().unwrap().iter().map(|a| a.as_str().unwrap())).env("FIXTURE_LOGIN_ACCOUNT_FILE", &self.next);
        for (k, v) in cmd["env"].as_object().unwrap() { c.env(k, v.as_str().unwrap()); }
        assert!(c.status().unwrap().success());
        assert_eq!(self.d.call("profile.status", json!({"id": id}))["logged_in"], true);
    }
    /// A task on one account, waited for until it is no longer running.
    fn ran(&self, harness: &str, profile: &str, prompt: &str) -> String {
        let repo = repo(&self.t.path().join(format!("repo-{profile}")));
        let run = run_id(&self.d.call("task.create", json!({"repo": repo, "harness": harness, "profile_id": profile, "prompt": prompt, "title": prompt})));
        self.d.wait_status(&run, |s| ["completed", "failed"].contains(&s), 60);
        run
    }
}

/// Rows of the two database files with `word` in any column, by table.
fn rows_naming(home: &Path, word: &str) -> Vec<String> {
    let mut found = Vec::new();
    for file in ["overseer.sqlite", "overseer.sqlite.learning"] {
        let db = rusqlite::Connection::open(home.join(file)).unwrap();
        let tables: Vec<String> = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").unwrap()
            .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        for table in tables {
            let columns: Vec<String> = db.prepare("SELECT name FROM pragma_table_info(?1)").unwrap()
                .query_map([&table], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
            let any = columns.iter().map(|c| format!("instr(CAST(\"{c}\" AS TEXT), ?1) > 0")).collect::<Vec<_>>().join(" OR ");
            let count: i64 = db.query_row(&format!("SELECT count(*) FROM \"{table}\" WHERE {any}"), [word], |r| r.get(0)).unwrap();
            if count > 0 { found.push(format!("{file}:{table} ({count})")); }
        }
    }
    found
}

/// Files under Overseer's data folder whose bytes hold `word` (the database files included).
fn files_naming(dir: &Path, word: &str, found: &mut Vec<String>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            files_naming(&path, word, found);
        } else if std::fs::read(&path).is_ok_and(|bytes| bytes.windows(word.len()).any(|w| w == word.as_bytes())) {
            found.push(path.display().to_string());
        }
    }
}

fn count(d: &Daemon, table: &str, id: &str) -> i64 {
    let db = rusqlite::Connection::open(d.home.path().join("overseer.sqlite")).unwrap();
    let column = if table == "auto_quota_observations" { "pool_id" } else { "profile_id" };
    db.query_row(&format!("SELECT count(*) FROM {table} WHERE {column}=?1"), [id], |r| r.get(0)).unwrap()
}

#[test]
fn a_removed_account_leaves_nothing_about_it_in_overseers_data() {
    let mut lab = lab();
    let d = &lab.d;
    let home = d.home.path().to_path_buf();
    let work = d.call("account.create", json!({"provider": "openai", "name": "Work ChatGPT"}))["account"]["id"].as_str().unwrap().to_string();
    lab.sign_in("system-claude", "samuel:max:samuel@work.example");
    lab.sign_in(&work, "worker:team:worker@acme.example");
    // Each hits its usage limit: readings, a limit card naming both accounts, the limit log.
    let old = lab.ran("claude", "system-claude", "use up the limit");
    lab.ran("codex", &work, "say hi");
    let (mine, theirs) = ("sam…@work.example", "wor…@acme.example");
    assert!(!rows_naming(&home, mine).is_empty() && !rows_naming(&home, theirs).is_empty(), "the store names both before");
    assert!(count(d, "auto_quota_observations", "system-claude") > 0, "a usage reading was kept");
    let folder = d.call("profile.login_command", json!({"id": work}))["env"]["CODEX_HOME"].as_str().unwrap().to_string();

    d.call("account.remove", json!({"id": "system-claude"}));
    d.call("account.remove", json!({"id": work}));

    for word in [mine, theirs, "samuel@work.example", "worker@acme.example"] {
        assert_eq!(rows_naming(&home, word), Vec::<String>::new(), "{word} is still stored");
        let mut files = Vec::new();
        files_naming(&home, word, &mut files);
        assert_eq!(files, Vec::<String>::new(), "{word} is still in a file");
    }
    for table in ["account_shown", "account_group_members", "account_state", "auto_account_identity", "auto_account_plans",
        "auto_model_catalogs", "auto_run_account_evidence", "auto_quota_observations"] {
        for id in ["system-claude", work.as_str()] {
            assert_eq!(count(d, table, id), 0, "{table} still has {id}");
        }
    }
    assert!(!Path::new(&folder).exists(), "an added account's own folder is deleted");
    // This computer's own sign-in is untouched, and its tool's name is all that is kept.
    assert!(lab.t.path().join("desktop-home/.claude/.fixture-login.json").exists());
    let db = rusqlite::Connection::open(home.join("overseer.sqlite")).unwrap();
    let kept: Vec<String> = db.prepare("SELECT harness FROM removed_sign_ins").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(kept, ["claude"]);
    // The run stays, with its account's id and no usage reading; its task says "Removed account".
    let run = d.run(&old);
    assert_eq!(run["profile_id"], "system-claude");
    assert!(!d.events(&old).iter().any(|e| e["kind"] == "auto_quota" || e["payload"].get("rate_limits").is_some()), "its usage readings are gone");
    let task: Value = d.call("state", json!({}))["tasks"].as_array().unwrap().iter().find(|t| t["id"] == run["task_id"]).unwrap().clone();
    assert_eq!(task["started_on"]["account"], "Removed account", "{task}");
    // Nothing reads the sign-in again.
    assert!(d.try_call("profile.status", json!({"id": "system-claude"})).is_err());
    assert!(rows_naming(&home, mine).is_empty(), "a refused read stores nothing");
    // A restart reads this computer's other sign-ins, not the removed one.
    lab.d.shutdown();
    lab.d.spawn();
    let listed = lab.d.call("account.list", json!({})).to_string();
    assert!(listed.contains("system-codex") && !listed.contains("system-claude"), "{listed}");
    assert!(rows_naming(&home, mine).is_empty(), "a restart stores nothing about it");
}
