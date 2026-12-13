//! Actual serve startup must respect the installer's stable kernel lock.
mod common;
use common::*;
use std::{fs::OpenOptions, os::fd::AsRawFd, process::{Command,Stdio}, time::Duration};
#[test]
fn normal_client_cannot_start_daemon_during_installation() {
    let home=tmp();std::fs::create_dir_all(home.path().join("deploys")).unwrap();
    let lock=OpenOptions::new().create(true).truncate(false).read(true).write(true).open(home.path().join("deploys/install.lock")).unwrap();
    assert_eq!(unsafe {libc::flock(lock.as_raw_fd(),libc::LOCK_EX|libc::LOCK_NB)},0);
    let mut child=Command::new(env!("CARGO_BIN_EXE_overseerd")).arg("serve").env("OVERSEER_HOME",home.path()).env("OVERSEER_CONTINUITY_PROBES","off").env("OVERSEER_PUBLIC_STATUS","off").stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
    struct Kill(std::process::Child);impl Drop for Kill {fn drop(&mut self){let _=self.0.kill();let _=self.0.wait();}}
    std::thread::sleep(Duration::from_secs(3));
    let stopped=child.try_wait().unwrap();let mut cleanup=Kill(child);
    assert!(stopped.is_none(),"normal startup waits for installer instead of crashing");
    assert!(!home.path().join("overseer.sqlite").exists(),"client must not open store or start background work while installer holds lock");
    assert_eq!(unsafe {libc::flock(lock.as_raw_fd(),libc::LOCK_UN)},0);
    let deadline=std::time::Instant::now()+Duration::from_secs(5);
    while !home.path().join("run/overseerd.sock").exists() {
        assert!(cleanup.0.try_wait().unwrap().is_none());assert!(std::time::Instant::now()<deadline,"startup did not resume");std::thread::sleep(Duration::from_millis(25));
    }
    // The socket file appears at bind, just before the guard is dropped: allow that step to finish.
    let deadline=std::time::Instant::now()+Duration::from_secs(5);
    while unsafe {libc::flock(lock.as_raw_fd(),libc::LOCK_EX|libc::LOCK_NB)}!=0 {
        assert!(std::time::Instant::now()<deadline,"startup releases SH once ready");std::thread::sleep(Duration::from_millis(25));
    }
}
