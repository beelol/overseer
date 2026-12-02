//! Code the daemon (`overseerd`) and the TUI (`overseer-tui`) share, so the two read the same files
//! the same way (docs/rfcs/shared-code-migration.md). Standard library only: no async, no SQLite.

/// Dev instances (AC-212): the marker file next to a dev build's binaries.
pub mod instance {
    use std::path::Path;

    /// The file next to a dev build's binaries that marks them dev (`scripts/dev` writes it); its
    /// content is the instance name.
    pub const DEV_MARKER: &str = "overseer-dev-instance";

    /// The trimmed content of the dev marker next to `binary`, or None when there is no marker. An
    /// empty marker gives `Some("")`: each caller decides what an unnamed dev build is.
    pub fn read_marker(binary: &Path) -> Option<String> {
        let text = std::fs::read_to_string(binary.parent()?.join(DEV_MARKER)).ok()?;
        Some(text.trim().to_string())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reads_the_marker_next_to_a_binary() {
            let tmp = tempfile::tempdir().unwrap();
            let bin = tmp.path().join("overseerd");
            assert_eq!(read_marker(&bin), None);
            std::fs::write(tmp.path().join(DEV_MARKER), "  dev-a\n").unwrap();
            assert_eq!(read_marker(&bin).as_deref(), Some("dev-a"));
            std::fs::write(tmp.path().join(DEV_MARKER), "\n").unwrap();
            assert_eq!(read_marker(&bin).as_deref(), Some(""));
            assert_eq!(read_marker(Path::new("/")), None);
        }
    }
}
