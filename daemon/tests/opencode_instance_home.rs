//! OpenCode's desktop login in a dev or test daemon (dev-instance RFC, "Logins"): like Claude's and
//! Codex's, its config, data and auth folders are the instance's own, never the Mac's
//! (~/.config/opencode, ~/.local/share/opencode) or production's, and two daemons never share them.
mod common;

use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const KEYS: [&str; 5] = [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
];

/// A stand-in `opencode` that records the environment it was started with, in its own HOME.
fn recorder(dir: &Path) -> PathBuf {
    let path = dir.join("opencode");
    std::fs::write(&path, "#!/bin/sh\nenv > \"$HOME/launched-env\"\nexit 0\n").unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn login_env(d: &Daemon) -> Value {
    d.call("profile.login_command", json!({"id":"system-opencode"}))["env"].clone()
}

fn assert_under(env: &Value, root: &Path, layout: [(&str, &str); 5]) {
    for (key, sub) in layout {
        assert_eq!(
            env[key].as_str().map(PathBuf::from),
            Some(root.join(sub)),
            "{key}: {env}"
        );
    }
}

const OWN: [(&str, &str); 5] = [
    ("HOME", ""),
    ("XDG_CONFIG_HOME", "config"),
    ("XDG_DATA_HOME", "data"),
    ("XDG_STATE_HOME", "state"),
    ("XDG_CACHE_HOME", "cache"),
];

#[test]
fn a_test_daemon_keeps_opencode_in_its_own_folder_and_launches_it_there() {
    let t = tmp();
    let program = recorder(t.path());
    let d = Daemon::start(&[("OVERSEER_OPENCODE_PATH", program.to_str().unwrap())]);
    let e = Daemon::start(&[("OVERSEER_OPENCODE_PATH", program.to_str().unwrap())]);
    let own = d.home.path().join("logins/opencode");
    let env = login_env(&d);
    assert_under(&env, &own, OWN);
    for (_, sub) in OWN {
        assert!(
            own.join(sub).is_dir(),
            "the instance's own OpenCode folders are made"
        );
    }
    let other = login_env(&e);
    for key in KEYS {
        assert_ne!(
            env[key], other[key],
            "two daemons never share OpenCode's {key}"
        );
        let real = std::env::var("HOME").unwrap();
        assert!(
            !env[key].as_str().unwrap().starts_with(&format!("{real}/.")),
            "{key} is not the Mac's own"
        );
    }

    // A real launch on the desktop login gets the same folders.
    let r = repo(&t.path().join("repo"));
    let created = d.call(
        "task.create",
        json!({"repo":r,"harness":"opencode","profile_id":"system-opencode",
        "model":"fixture/model","prompt":"Record the environment.","workspace_mode":"worktree"}),
    );
    let id = run_id(&created);
    let file = own.join("launched-env");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while !file.exists() {
        assert!(
            std::time::Instant::now() < deadline,
            "the OpenCode launch never ran in its own HOME"
        );
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let _ = d.wait_status(
        &id,
        |status| !["queued", "starting", "running"].contains(&status),
        30,
    );
    let text = std::fs::read_to_string(&file).unwrap();
    for (key, sub) in OWN {
        let value = text
            .lines()
            .find_map(|line| line.strip_prefix(&format!("{key}=")))
            .map(PathBuf::from);
        assert_eq!(value, Some(own.join(sub)), "{key} in the launch: {text}");
    }
}

#[test]
fn a_chosen_opencode_folder_holds_the_login() {
    let t = tmp();
    let program = recorder(t.path());
    let chosen = t.path().join("vault/opencode");
    let d = Daemon::start(&[
        ("OVERSEER_OPENCODE_PATH", program.to_str().unwrap()),
        ("OVERSEER_OPENCODE_HOME", chosen.to_str().unwrap()),
    ]);
    assert_under(&login_env(&d), &chosen, OWN);
    assert!(
        chosen.join("data").is_dir(),
        "the chosen folder gets OpenCode's folders"
    );
    assert!(
        !d.home.path().join("logins/opencode").exists(),
        "the chosen folder wins"
    );
}

#[test]
fn the_fixture_desktop_home_keeps_opencodes_default_layout() {
    let t = tmp();
    let program = recorder(t.path());
    let system = t.path().join("system");
    std::fs::create_dir(&system).unwrap();
    let d = Daemon::start(&[
        ("OVERSEER_OPENCODE_PATH", program.to_str().unwrap()),
        ("OVERSEER_TEST_SYSTEM_HOME", system.to_str().unwrap()),
    ]);
    assert_under(
        &login_env(&d),
        &system,
        [
            ("HOME", ""),
            ("XDG_CONFIG_HOME", ".config"),
            ("XDG_DATA_HOME", ".local/share"),
            ("XDG_STATE_HOME", ".local/state"),
            ("XDG_CACHE_HOME", ".cache"),
        ],
    );
    assert!(
        !system.join(".config").exists(),
        "nothing is made in the desktop-linked folder"
    );
}

#[test]
fn xdg_folders_a_daemon_was_started_with_are_kept() {
    let t = tmp();
    let program = recorder(t.path());
    let (config, data) = (t.path().join("config"), t.path().join("data"));
    let d = Daemon::start(&[
        ("OVERSEER_OPENCODE_PATH", program.to_str().unwrap()),
        ("XDG_CONFIG_HOME", config.to_str().unwrap()),
        ("XDG_DATA_HOME", data.to_str().unwrap()),
    ]);
    let env = login_env(&d);
    for key in KEYS {
        assert!(
            env.get(key).is_none(),
            "{key} is the daemon's own choice: {env}"
        );
    }
}
