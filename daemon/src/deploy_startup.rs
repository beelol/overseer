//! The installer's EX lock excludes client-initiated startup. Its replacement
//! receives the same open description through fd 3 and retains it until ready.
use anyhow::{bail, Context, Result};
use std::{fs::{File, OpenOptions}, os::{fd::{AsRawFd, FromRawFd, RawFd}, unix::fs::{MetadataExt, OpenOptionsExt}}, path::Path};
pub fn acquire() -> Result<Option<File>> {
    let inherited = std::env::var("OVERSEER_DEPLOY_FD").ok().map(|v|v.parse::<RawFd>().context("invalid deployment descriptor")).transpose()?;
    acquire_at(&crate::paths::data_dir(), inherited)
}
fn acquire_at(home: &Path, inherited: Option<RawFd>) -> Result<Option<File>> {
    let directory=home.join("deploys");crate::paths::ensure_private_dir(&directory)?;
    let lock=OpenOptions::new().create(true).truncate(false).read(true).write(true).mode(0o600)
        .custom_flags(libc::O_NOFOLLOW).open(directory.join("install.lock"))?;
    if !lock.metadata()?.is_file() {bail!("deployment lock must be a regular file");}
    if let Some(fd)=inherited {
        if fd<3 {bail!("invalid deployment descriptor");}
        // Duplicate first: never assume an untrusted number names an owned fd.
        let copied=unsafe {libc::fcntl(fd,libc::F_DUPFD_CLOEXEC,64)};
        if copied<0 {return Err(std::io::Error::last_os_error().into());}
        let copied=unsafe {File::from_raw_fd(copied)};
        let expected=lock.metadata()?;let actual=copied.metadata()?;
        if !actual.is_file() || actual.dev()!=expected.dev() || actual.ino()!=expected.ino() {bail!("deployment descriptor does not name the installation lock");}
        if unsafe {libc::flock(copied.as_raw_fd(),libc::LOCK_EX|libc::LOCK_NB)}!=0 {bail!("deployment descriptor does not share the installer's exclusive lock");}
        // Retain EX through socket readiness too: an independently opened, unlocked
        // descriptor for this inode must never bypass startup exclusion.
        // Do not unlock the shared description.
        unsafe {libc::close(fd)};
        return Ok(Some(copied));
    }
    loop {
        if unsafe {libc::flock(lock.as_raw_fd(),libc::LOCK_SH)}==0 {return Ok(Some(lock));}
        let error=std::io::Error::last_os_error();if error.kind()!=std::io::ErrorKind::Interrupted {return Err(error.into());}
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn file(home:&Path)->File {std::fs::create_dir_all(home.join("deploys")).unwrap();OpenOptions::new().create(true).truncate(false).read(true).write(true).open(home.join("deploys/install.lock")).unwrap()}
    fn exclusive(file:&File)->bool {unsafe {libc::flock(file.as_raw_fd(),libc::LOCK_EX|libc::LOCK_NB)==0}}
    #[test] fn shared_startup_lock_blocks_installer_until_ready() {
        let home=tempfile::tempdir().unwrap();let guard=acquire_at(home.path(),None).unwrap();let installer=file(home.path());
        assert!(!exclusive(&installer));drop(guard);assert!(exclusive(&installer));
    }
    #[test] fn parent_exclusive_description_authorizes_only_its_replacement() {
        let home=tempfile::tempdir().unwrap();let installer=file(home.path());assert!(exclusive(&installer));
        let unrelated=file(home.path());assert!(acquire_at(home.path(),Some(unrelated.as_raw_fd())).is_err());assert!(unrelated.metadata().is_ok(),"invalid capability stays open");
        let inherited=unsafe {libc::fcntl(installer.as_raw_fd(),libc::F_DUPFD_CLOEXEC,64)};assert!(inherited>=64);
        let startup=acquire_at(home.path(),Some(inherited)).unwrap();assert!(startup.is_some(),"replacement retains a startup guard until ready");
        assert_eq!(unsafe {libc::fcntl(inherited,libc::F_GETFD)},-1,"validated inherited copy closed");
        assert!(!exclusive(&unrelated),"parent still owns EX after child closes its reference");drop(startup);drop(installer);assert!(exclusive(&unrelated));
    }
    #[test] fn an_unlocked_same_inode_descriptor_cannot_bypass_startup_protection() {
        let home=tempfile::tempdir().unwrap();let file=file(home.path());
        let inherited=unsafe {libc::fcntl(file.as_raw_fd(),libc::F_DUPFD_CLOEXEC,64)};
        let startup=acquire_at(home.path(),Some(inherited)).unwrap();drop(file);
        let competitor=OpenOptions::new().read(true).write(true).open(home.path().join("deploys/install.lock")).unwrap();
        assert!(!exclusive(&competitor),"even an independently opened capability retains EX until ready");
        drop(startup);assert!(exclusive(&competitor));
    }
    #[test] fn arbitrary_fd_and_symlink_are_refused_without_closing_unowned_fd() {
        let home=tempfile::tempdir().unwrap();let other=tempfile::tempfile().unwrap();assert!(acquire_at(home.path(),Some(other.as_raw_fd())).is_err());assert!(other.metadata().is_ok());
        let lock=home.path().join("deploys/install.lock");std::fs::remove_file(&lock).unwrap();std::os::unix::fs::symlink(home.path().join("elsewhere"),lock).unwrap();assert!(acquire_at(home.path(),None).is_err());
    }
}
