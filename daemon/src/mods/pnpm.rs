//! Overseer's own pnpm (R7). A recipe's `[build] kind = "pnpm"` installs with a pnpm release that
//! Overseer pins here by version and SHA-256 and installs by itself into its own data folder
//! (`mods/pnpm`), the first time a build needs it: never when Overseer is installed, and never a
//! pnpm, npm or Node already on the computer. It has its own binary path (not on PATH), its own
//! store and cache, and runs with configuration of its own only (see `build::base_env`), so it
//! cannot collide with the owner's installs. After each install, pnpm's own `pnpm store prune`
//! trims the store to what projects still use (`build::pnpm_install`). When no installed mod has
//! a build any more, the whole folder, binary and store, is removed (`sweep`).
use super::{error, library, sources};
use crate::paths;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::{Path, PathBuf}, sync::Mutex};

/// pnpm 12.24.0, the newest 12.x, with no open advisory against it; it also carries
/// the tarball-reading fix of that release. The standalone binaries of pnpm 12 are native (the
/// Rust rewrite) and embed no Node; checked against the release's own published digests.
pub const VERSION: &str = "12.24.0";
struct Pin {
    platform: &'static str,
    url: &'static str,
    sha256: &'static str,
}
const PINS: &[Pin] = &[
    Pin { platform: "macos-arm64", url: "https://github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-arm64.tar.gz",
        sha256: "ea91160035f953190935084d392f0ae43f7a34eb27de5d447fa3485c57f97a64" },
    Pin { platform: "macos-x64", url: "https://github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-x64.tar.gz",
        sha256: "8e582cc1474c6cae67a10ab56362323a7f2f0a66f5827f3198c9664e5f42936b" },
];
const RECEIPT: &str = "pnpm.json";

static INSTALLING: Mutex<()> = Mutex::new(());
/// Held by each install with Overseer's pnpm from its fetch to the prune after it, so that a
/// prune never removes what another install has fetched and not installed yet.
pub(crate) static STORE: Mutex<()> = Mutex::new(());

/// Overseer's pnpm folder: `<version>/` (the release), `store/` and `cache/`.
pub fn home() -> PathBuf {
    paths::mods_dir().join("pnpm")
}
pub fn store() -> PathBuf {
    home().join("store")
}
pub fn cache() -> PathBuf {
    home().join("cache")
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Installed {
    pub version: String,
    /// The SHA-256 of the release archive it came from.
    pub archive_sha256: String,
    /// The SHA-256 of the `pnpm` binary, checked before each use.
    pub binary_sha256: String,
    #[serde(skip)]
    pub binary: PathBuf,
    #[serde(skip)]
    pub dir: PathBuf,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn pin() -> Result<&'static Pin> {
    PINS.iter().find(|p| p.platform == sources::this_platform())
        .ok_or_else(|| error("unsupported_mod", format!("build: Overseer has no pnpm for this platform ({})", sources::this_platform())))
}

fn record_path() -> PathBuf {
    home().join(format!("{VERSION}.checked.json"))
}
/// Overseer's pnpm as installed: trusted by metadata while every file is as the last full check
/// recorded it, else checked in full again (its binary's SHA-256 and the whole folder's identity).
fn checked(dir: &Path) -> Result<Installed> {
    let mut installed: Installed = serde_json::from_slice(&fs::read(dir.join(RECEIPT))?)?;
    if installed.version != VERSION || installed.archive_sha256 != pin()?.sha256 {
        return Err(error("mod_changed", "Overseer's pnpm is not the pinned release"));
    }
    let binary = dir.join("pnpm");
    let record: Option<super::build::Vouched> = fs::read(record_path()).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let fresh = record.as_ref().is_some_and(|r| super::build::still(dir, r));
    if !fresh {
        if digest(&fs::read(&binary)?) != installed.binary_sha256 {
            return Err(error("mod_changed", "Overseer's pnpm changed after it was installed"));
        }
        let now = super::build::vouch(dir, 0)?;
        if record.as_ref().is_some_and(|r| r.identity != now.identity) {
            return Err(error("mod_changed", "Overseer's pnpm changed after it was installed"));
        }
        fs::write(record_path(), serde_json::to_vec(&now)?)?;
    }
    installed.binary = binary;
    installed.dir = dir.to_path_buf();
    Ok(installed)
}

/// Overseer's pnpm, installed now if it is not there yet (or no longer matches its pin).
pub fn ensure() -> Result<Installed> {
    let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
    let pin = pin()?;
    let dir = home().join(VERSION);
    if dir.exists() {
        match checked(&dir) {
            Ok(i) => return Ok(i),
            Err(_) => {
                library::discard_with_bounds(&dir, 10_000, 32)?;
                let _ = fs::remove_file(record_path());
            }
        }
    }
    paths::ensure_private_dir(&home())?;
    let bytes = sources::download(pin.url).map_err(|e| error("source_unavailable", format!("build: Overseer's pnpm: {e}")))?;
    if digest(&bytes) != pin.sha256 {
        return Err(error("mod_changed", format!("build: {} does not have Overseer's pinned SHA-256; refused", pin.url)));
    }
    let stage = home().join(format!(".staging-{VERSION}"));
    if fs::symlink_metadata(&stage).is_ok() {
        library::discard_with_bounds(&stage, 10_000, 32)?;
    }
    let unpacked = super::build::unpack_release(&bytes, &stage, "Overseer's pnpm");
    let binary = stage.join("pnpm");
    let result = unpacked.and_then(|_| {
        if !binary.is_file() {
            return Err(error("invalid_mod", "build: Overseer's pnpm release holds no pnpm binary"));
        }
        let installed = Installed { version: VERSION.into(), archive_sha256: pin.sha256.into(), binary_sha256: digest(&fs::read(&binary)?),
            binary: PathBuf::new(), dir: PathBuf::new() };
        fs::write(stage.join(RECEIPT), serde_json::to_vec_pretty(&installed)?)?;
        Ok(())
    });
    if let Err(e) = result {
        let _ = library::discard_with_bounds(&stage, 10_000, 32);
        return Err(e);
    }
    fs::rename(&stage, &dir)?;
    paths::ensure_private_dir(&store())?;
    paths::ensure_private_dir(&cache())?;
    checked(&dir)
}

/// Removes Overseer's pnpm, its store and its cache when no installed mod has a build.
pub fn sweep(any_build: bool) -> Result<()> {
    let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
    if !any_build && fs::symlink_metadata(home()).is_ok() {
        library::discard_with_bounds(&home(), 2_000_000, 96)?;
    }
    Ok(())
}
