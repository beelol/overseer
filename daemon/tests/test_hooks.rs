//! A release build ignores every `OVERSEER_TEST_*` hook (open-source audit, AC-330).
//!
//! 1. Every read of an `OVERSEER_TEST_*` variable in the daemon goes through
//!    `daemon/src/test_hooks.rs` (a source check).
//! 2. That module, compiled the way `cargo build --release` compiles it (no debug assertions, no
//!    `test-hooks` feature), returns nothing for a hook that is set; compiled as a debug build or
//!    with the feature, it returns the value.
//! 3. The `test-hooks` feature is off by default.

use std::path::{Path, PathBuf};
use std::process::Command;

fn src() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn every_test_hook_is_read_through_the_one_helper() {
    let mut files = Vec::new();
    rust_files(&src(), &mut files);
    let helper = src().join("test_hooks.rs");
    let mut direct = Vec::new();
    for file in files.iter().filter(|f| **f != helper) {
        let text = std::fs::read_to_string(file).unwrap();
        // Joined so a call split over lines is seen too.
        let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        for read in ["env::var(\"OVERSEER_TEST_", "env::var_os(\"OVERSEER_TEST_", "env::var( \"OVERSEER_TEST_", "env::var_os( \"OVERSEER_TEST_", "option_env!(\"OVERSEER_TEST_", "env!(\"OVERSEER_TEST_"] {
            if flat.contains(read) {
                direct.push(format!("{}: {read}", file.strip_prefix(src()).unwrap().display()));
            }
        }
    }
    assert!(direct.is_empty(), "OVERSEER_TEST_* read outside crate::test_hooks: {direct:#?}");
    // The helpers that take a hook's name read it through crate::test_hooks as well.
    for (file, helper) in [("continuity.rs", "fn millis("), ("handoff.rs", "fn ms("), ("gateway/mod.rs", "pub fn test_shorter("), ("harness_pins.rs", "fn test_env(")] {
        let text = std::fs::read_to_string(src().join(file)).unwrap();
        let body = &text[text.find(helper).unwrap_or_else(|| panic!("{file} has no {helper}"))..];
        let body = &body[..body.find("\n}").unwrap()];
        assert!(body.contains("crate::test_hooks::var("), "{file} {helper} must read through crate::test_hooks");
        assert!(!body.contains("std::env::var("), "{file} {helper} reads the environment directly");
    }
}

/// Builds a tiny program around `src/test_hooks.rs` with `flags` and returns what it prints with
/// a hook set.
fn probe(flags: &[&str]) -> String {
    let dir = tempfile::tempdir().unwrap();
    let main = dir.path().join("main.rs");
    std::fs::write(
        &main,
        format!(
            "#[path = {:?}] mod test_hooks;\nfn main() {{ println!(\"{{}} {{:?}} {{:?}} {{}}\", test_hooks::ENABLED, test_hooks::var(\"OVERSEER_TEST_PROBE\").ok(), test_hooks::var_os(\"OVERSEER_TEST_PROBE\"), test_hooks::is_set(\"OVERSEER_TEST_PROBE\")); }}\n",
            src().join("test_hooks.rs")
        ),
    )
    .unwrap();
    let bin = dir.path().join("probe");
    let rustc = std::env::var("RUSTC").unwrap_or_else(|_| "rustc".into());
    let built = Command::new(rustc).args(["--edition", "2021", "-o"]).arg(&bin).args(flags).arg(&main).output().unwrap();
    assert!(built.status.success(), "rustc {flags:?}: {}", String::from_utf8_lossy(&built.stderr));
    let out = Command::new(&bin).env("OVERSEER_TEST_PROBE", "fixture").output().unwrap();
    assert!(out.status.success());
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

#[test]
fn a_release_build_ignores_the_hooks() {
    // What `cargo build --release` passes: optimized, no debug assertions, no test-hooks feature.
    assert_eq!(probe(&["-C", "opt-level=3", "-C", "debug-assertions=off"]), "false None None false");
    // A debug build (cargo build, cargo test, dev daemons) reads them.
    assert_eq!(probe(&["-C", "debug-assertions=on"]), "true Some(\"fixture\") Some(\"fixture\") true");
    // So does an optimized test build (package.js --test-hooks).
    assert_eq!(
        probe(&["-C", "opt-level=3", "-C", "debug-assertions=off", "--cfg", "feature=\"test-hooks\""]),
        "true Some(\"fixture\") Some(\"fixture\") true"
    );
}

#[test]
fn the_test_hooks_feature_is_off_by_default() {
    let manifest = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    let value: toml::Value = toml::from_str(&manifest).unwrap();
    let features = value.get("features").and_then(|f| f.as_table()).expect("[features]");
    assert!(features.contains_key("test-hooks"));
    let default = features.get("default").and_then(|d| d.as_array()).cloned().unwrap_or_default();
    assert!(!default.iter().any(|f| f.as_str() == Some("test-hooks")), "test-hooks must not be a default feature");
}

#[test]
fn version_says_whether_hooks_are_read() {
    let out = Command::new(env!("CARGO_BIN_EXE_overseerd")).arg("version").output().unwrap();
    let text = String::from_utf8(out.stdout).unwrap();
    // Built in the same profile and with the same features as this test.
    let reads = cfg!(any(debug_assertions, feature = "test-hooks"));
    assert_eq!(text.trim_end().ends_with(" test-hooks"), reads, "{text}");
}
