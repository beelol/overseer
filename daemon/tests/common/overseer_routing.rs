//! A private desktop account for starts routed between the Claude and Codex fixtures.
use super::common::{repo_root, Daemon};
use std::path::Path;

pub fn start(mode_file: &Path, launch: fn(&Path, &[(&str, &str)]) -> Daemon) -> Daemon {
    let system = mode_file.with_file_name("system");
    // The app server advertises an account in managed-models mode. Its login status
    // command also requires a marker. Keep both probes inside this test's home.
    std::fs::create_dir_all(system.join(".codex")).unwrap();
    std::fs::write(system.join(".codex/auth.json"), "{}").unwrap();
    let codex = repo_root().join("fixtures/fake-harness/codex-app-fixture.js");

    launch(
        mode_file,
        &[
            ("OVERSEER_SYSTEM_HOME", system.to_str().unwrap()),
            ("OVERSEER_CODEX_PATH", codex.to_str().unwrap()),
            ("FIXTURE_MODE", "managed-models"),
            (
                "OVERSEER_HARNESS_ENV_PASSTHROUGH",
                "CLAUDE_FIXTURE_MODE_FILE,FIXTURE_MODE",
            ),
        ],
    )
}
