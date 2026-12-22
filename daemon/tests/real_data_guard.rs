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

// The runner may itself have a temporary HOME. Query the account database
// independently, without changing the environment of any other test.
fn account_home() -> String {
    let mut buffer = vec![0; 16 * 1024];
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut result = std::ptr::null_mut();
    // SAFETY: getpwuid_r writes the record and its strings into our storage.
    // Copy the home directory only on success, while both buffers are alive.
    unsafe {
        let status = libc::getpwuid_r(
            libc::getuid(),
            entry.as_mut_ptr(),
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        );
        assert_eq!(status, 0, "account lookup failed");
        assert!(!result.is_null() && !(*result).pw_dir.is_null());
        std::ffi::CStr::from_ptr((*result).pw_dir).to_string_lossy().into_owned()
    }
}

#[test]
fn a_build_never_falls_back_to_the_real_data_folder() {
    let real = account_home();
    let refused = socket_path(&[("HOME", &real)]);
    assert!(!refused.status.success(), "the build accepted the real data folder");
    let stderr = String::from_utf8_lossy(&refused.stderr);
    let standard = if cfg!(target_os = "macos") {
        "Library/Application Support/Overseer"
    } else {
        ".local/share/overseer"
    };
    assert!(stderr.contains("set OVERSEER_HOME") && stderr.contains(standard));

    // Its own data folder, as every test daemon has, is used as usual.
    let t = tmp();
    let own = socket_path(&[("HOME", &real), ("OVERSEER_HOME", t.path().to_str().unwrap())]);
    assert!(own.status.success(), "isolated data folder was refused");
    // A stand-in home (the deploy and dev tests' temporary production) is not the real one.
    let stand_in = socket_path(&[("HOME", t.path().to_str().unwrap())]);
    assert!(stand_in.status.success(), "temporary home was refused");
    assert!(String::from_utf8_lossy(&stand_in.stdout).contains(t.path().file_name().unwrap().to_str().unwrap()));
}
