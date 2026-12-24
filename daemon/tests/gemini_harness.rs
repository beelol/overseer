//! Gemini CLI is retired. Saved accounts are history, never active credentials.

mod common;

use common::{repo, tmp, Daemon};
use rusqlite::{params, Connection};
use serde_json::json;
use std::os::unix::fs::PermissionsExt;

#[test]
fn gemini_is_not_an_account_or_harness_even_with_a_program_override() {
    let scratch = tmp();
    let program = scratch.path().join("probe");
    std::fs::write(&program, "#!/bin/sh\ntouch \"$0.called\"\nexit 1\n").unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_GEMINI_PATH", program.to_str().unwrap()),
    ]);
    let harnesses = daemon.call("harness.list", json!({}));
    let listed = harnesses.as_array().unwrap();
    assert!(!listed.iter().any(|h| h["harness"] == "gemini"));
    assert!(listed.iter().any(|h| h["harness"] == "antigravity"));
    let providers = daemon.call("account.list", json!({}));
    let offered = providers["providers"].as_array().unwrap();
    assert!(!offered.iter().any(|p| p["id"] == "google"));
    assert!(offered.iter().any(|p| p["id"] == "antigravity"));

    for this_computer in [false, true] {
        let add =
            json!({"provider": "google", "name": "Old account", "this_computer": this_computer});
        assert!(daemon.try_call("account.create", add).is_err());
    }
    let profile = json!({"harness": "gemini", "name": "Old account"});
    assert!(daemon.try_call("profile.create", profile).is_err());
    let work = repo(&scratch.path().join("repo"));
    let task = json!({"repo": work, "harness": "gemini", "prompt": "Read the report"});
    assert!(daemon
        .try_call("task.create", task)
        .unwrap_err()
        .contains("Gemini CLI"));
    assert!(!program.with_extension("called").exists());
}

#[test]
fn a_saved_gemini_account_stays_on_disk_without_login_or_launch() {
    let daemon = Daemon::start(&[
        ("OVERSEER_TEST_AUTO_DISABLED", "1"),
        ("OVERSEER_GEMINI_PATH", "/bin/false"),
    ]);
    let home = daemon.home.path().join("profiles/archive");
    let folder = home.join("gemini/.gemini");
    std::fs::create_dir_all(&folder).unwrap();
    let saved = folder.join("oauth_creds.json");
    std::fs::write(&saved, b"{}").unwrap();
    let db = Connection::open(daemon.home.path().join("overseer.sqlite")).unwrap();
    db.execute(
        "INSERT INTO profiles(id,name,harness,home,is_system,created_ms)
         VALUES('archive','Previous','gemini',?1,0,1)",
        params![home.to_str().unwrap()],
    )
    .unwrap();

    db.execute(
        "INSERT INTO workspaces(id,path,repo_root,common_dir,kind,created_ms)
         VALUES('ws',?1,?1,?1,'checkout',1)",
        params![home.to_str().unwrap()],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms)
         SELECT 'task','Status','Read the report',repo_root,id,1 FROM workspaces WHERE id='ws';
         INSERT INTO runs(id,task_id,harness,profile_id,workspace_id,status,created_ms,ended_ms,title)
         VALUES('past','task','gemini','archive','ws','completed',1,2,'Status');
         INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload)
         VALUES(2,'task','past','output','harness','exact','{\"role\":\"assistant\",\"text\":\"Ready\"}');",
    ).unwrap();
    let state = daemon.call("state", json!({}));
    let tasks = state["tasks"].as_array().unwrap();
    let past = tasks.iter().find(|task| task["id"] == "task").unwrap();
    assert_eq!(past["account"]["account"], "Previous");
    assert_eq!(past["account"]["off"], true);
    assert_eq!(daemon.run("past")["harness"], "gemini");
    assert!(daemon
        .events("past")
        .iter()
        .any(|event| event["payload"]["text"] == "Ready"));

    let account = json!({"id": "archive"});
    for method in [
        "profile.login_command",
        "profile.logout",
        "profile.device_login",
    ] {
        assert!(
            daemon.try_call(method, account.clone()).is_err(),
            "{method}"
        );
    }
    let status = daemon.call("profile.status", account);
    assert_eq!(status["installed"], false);
    assert!(status["detail"].as_str().unwrap().contains("Gemini CLI"));
    let list = daemon.call("account.list", json!({}));
    assert!(!list["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["id"] == "archive"));
    let profiles = daemon.call("profile.list", json!({}));
    assert!(!profiles
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["id"] == "archive"));
    let work = repo(&daemon.home.path().join("repo"));
    let task =
        json!({"repo": work, "harness": "gemini", "profile_id": "archive", "prompt": "Continue"});
    assert!(daemon
        .try_call("task.create", task)
        .unwrap_err()
        .contains("Gemini CLI"));

    let harness: String = db
        .query_row(
            "SELECT harness FROM profiles WHERE id='archive'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(harness, "gemini");
    assert_eq!(std::fs::read(&saved).unwrap(), b"{}");
    assert!(!home.join("gcloud").exists());
}

#[test]
fn the_gemini_bridge_subcommand_is_retired() {
    let output = std::process::Command::new(common::BIN)
        .arg("gemini-bridge")
        .env_clear()
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
}
