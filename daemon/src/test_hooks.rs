//! Test-only environment hooks (`OVERSEER_TEST_*`).
//!
//! Tests steer the daemon through `OVERSEER_TEST_*` variables: fixture homes, stand-in GitHub
//! and download servers, shorter timers, crash points. A release build ignores every one of them:
//! they are honoured only in a debug build (`cargo build`, `cargo test`, dev daemons) or a build
//! made with the `test-hooks` feature (`node extension/scripts/package.js --test-hooks`, which
//! the UI and standalone scenarios run against). Every read of an `OVERSEER_TEST_*` variable in
//! the daemon goes through this module; `daemon/tests/test_hooks.rs` enforces that and compiles
//! this file the way a release build does to show the hooks are gone there.

use std::ffi::OsString;

/// Whether this build honours `OVERSEER_TEST_*` hooks at all.
pub const ENABLED: bool = cfg!(any(debug_assertions, feature = "test-hooks"));

// Inlined, so a release build drops each hook's name with the dead read (release check looks for
// "OVERSEER_TEST_" in the daemon binary).
#[inline(always)]
fn checked(name: &str) -> bool {
    debug_assert!(name.starts_with("OVERSEER_TEST_"), "{name} is not a test hook");
    ENABLED
}

/// `std::env::var_os` for a test hook: always `None` in a release build.
#[inline(always)]
pub fn var_os(name: &str) -> Option<OsString> {
    if checked(name) { std::env::var_os(name) } else { None }
}

/// `std::env::var` for a test hook: always `Err(NotPresent)` in a release build.
#[inline(always)]
pub fn var(name: &str) -> Result<String, std::env::VarError> {
    if checked(name) { std::env::var(name) } else { Err(std::env::VarError::NotPresent) }
}

/// Whether a test hook is set (to anything, including the empty string).
#[inline(always)]
pub fn is_set(name: &str) -> bool {
    var_os(name).is_some()
}

/// A test crash point: SIGKILLs this process when hook `name` is set to `point`.
#[inline(always)]
pub fn crash_at(name: &str, point: &str) {
    if var(name).as_deref() == Ok(point) {
        // libc's own kill(2) and getpid(2): this file also builds alone (tests/test_hooks.rs).
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
            fn getpid() -> i32;
        }
        unsafe { kill(getpid(), 9) };
        // Delivery is asynchronous: make no further progress.
        loop {
            std::thread::park();
        }
    }
}
