//! No test writes under the real data folder (the owner's production,
//! `~/Library/Application Support/Overseer`). The leak this guards against: a process started by a
//! test daemon that lost `OVERSEER_HOME` fell back to the standard folder. A build run straight from
//! a Cargo target folder (every test daemon and everything it starts) now refuses that fallback
//! when HOME is the real user's home (paths::data_dir). The proof uses `socket-path`, which only
//! prints a path, so even a broken guard would write nothing.
mod common;
use common::*;
use std::process::Command;

fn socket_path(env: &[(&str, &str)]) -> std::process::Output {
    let mut command = Command::new(BIN);
    command.arg("socket-path").env_clear().env("PATH", "/usr/bin:/bin");
    for (k, v) in env { command.env(k, v); }
    command.output().unwrap()
}

#[test]
fn a_build_never_falls_back_to_the_real_data_folder() {
    let real = std::env::var("HOME").unwrap();
    let refused = socket_path(&[("HOME", &real)]);
    assert!(!refused.status.success(), "{refused:?}");
    let stderr = String::from_utf8_lossy(&refused.stderr);
    assert!(stderr.contains("set OVERSEER_HOME") && stderr.contains("Library/Application Support/Overseer"), "{stderr}");

    // Its own data folder, as every test daemon has, is used as usual.
    let t = tmp();
    let own = socket_path(&[("HOME", &real), ("OVERSEER_HOME", t.path().to_str().unwrap())]);
    assert!(own.status.success(), "{own:?}");
    // A stand-in home (the deploy and dev tests' temporary production) is not the real one.
    let stand_in = socket_path(&[("HOME", t.path().to_str().unwrap())]);
    assert!(stand_in.status.success(), "{stand_in:?}");
    assert!(String::from_utf8_lossy(&stand_in.stdout).contains(t.path().file_name().unwrap().to_str().unwrap()));
}
