//! Pinned agent tools: Overseer runs the exact versions of
//! Codex, Claude Code and OpenCode named in `daemon/harness-pins.json`, never whatever is on the Mac.
//!
//! - **Pins.** One checked-in file: per tool the version and, per platform, the npm platform
//!   package (name, version, the registry's sha512 integrity) and the binary's path in it. Each
//!   pin's pnpm lockfile is that one package, limited to its platform (`supportedArchitectures`),
//!   generated from the pin and checked in beside it (`daemon/harness-pins/`). The owner bumps
//!   pins by hand; there is no updater.
//! - **Install.** On start the daemon installs Overseer's pinned pnpm (`mods::pnpm`), then the three
//!   tools, in the background, through the same path as npm mods (`mods::build::pnpm_install`):
//!   the registry's advisories for the locked set (fail closed), each tarball checked against its
//!   integrity, a loopback mirror, `pnpm install --offline --frozen-lockfile` in the sandbox, into
//!   `<data>/harnesses/<tool>/<version>/`. The binary must report the pinned version; its SHA-256
//!   and file identity are kept in a receipt. No sudo; nothing on the owner's PATH or global
//!   installs is read, run or changed; once installed nothing needs the network.
//! - **Deterministic repair.** Before each launch the binary and any pinned bundle are checked
//!   by metadata or a full rehash. A missing, changed or unexecutable tool or companion
//!   is reinstalled from the kept, verified tarball and the launch tried once more. A launch
//!   waits for an install rather than failing.
//! - **A failed install** is final: one attempt per daemon start, then the tool is `failed` with
//!   a typed reason (`FailureReason`) until the owner's Try again. A start on it is refused.
//! - **Vendor archives.** A tool its maker ships only as a release archive (Antigravity's `agy`:
//!   no npm package) is pinned by its archive URL on the maker's own host and the archive's
//!   sha512. The daemon downloads it, checks the digest, keeps it for repairs, and takes out only
//!   the pinned binary. It never runs the maker's install script, which edits shell profiles.
//! - **A changed pin** installs the new version the same way; launches switch once it verified;
//!   the old version is removed once no run of that tool is active.

use crate::daemon::{now, Daemon};
use crate::mods::build::{self as pbuild, Locked, Package};
use crate::paths;
use crate::server::ProtoError;
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const PINS_JSON: &str = include_str!("../harness-pins.json");
pub const TOOLS: &[&str] = &["codex", "claude", "opencode", "antigravity"];
/// The checked-in lockfiles, which must be what `lockfile` makes of each pin.
pub const LOCKS: &[(&str, &str, &str)] = &[
    ("codex", "darwin-arm64", include_str!("../harness-pins/codex-darwin-arm64.pnpm-lock.yaml")),
    ("codex", "darwin-x64", include_str!("../harness-pins/codex-darwin-x64.pnpm-lock.yaml")),
    ("claude", "darwin-arm64", include_str!("../harness-pins/claude-darwin-arm64.pnpm-lock.yaml")),
    ("claude", "darwin-x64", include_str!("../harness-pins/claude-darwin-x64.pnpm-lock.yaml")),
    ("opencode", "darwin-arm64", include_str!("../harness-pins/opencode-darwin-arm64.pnpm-lock.yaml")),
    ("opencode", "darwin-x64", include_str!("../harness-pins/opencode-darwin-x64.pnpm-lock.yaml")),
];
const INSTALL_DEADLINE: Duration = Duration::from_secs(20 * 60);

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Platform {
    pub package: String,
    pub package_version: String,
    pub integrity: String,
    pub binary: String,
    /// Unpacked npm package identity, including each file path, contents and executable bit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_blake3: Option<String>,
    pub os: String,
    pub cpu: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_engine: Option<String>,
    /// A vendor archive (`.tar.gz`) on the maker's own HTTPS host, instead of an npm package:
    /// `integrity` is its sha512 and `binary` the one member taken from it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Tool {
    pub name: String,
    pub version: String,
    /// What `--version` prints for this version (shown; the check is that it names `version`).
    pub reports: String,
    pub platforms: BTreeMap<String, Platform>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Pins {
    pub schema: u32,
    #[serde(default)]
    pub about: String,
    pub tools: BTreeMap<String, Tool>,
}

fn safe_relative(text: &str) -> Result<PathBuf> {
    let path = Path::new(text);
    if text.is_empty() || text.len() > 1024 || path.components().any(|c| !matches!(c, Component::Normal(_))) {
        bail!("{text:?} is not a plain relative path");
    }
    Ok(path.to_path_buf())
}

/// Parses and checks a pin file: known tools, plain versions, registry packages, sha512 integrity.
pub fn parse(text: &str) -> Result<Pins> {
    let pins: Pins = serde_json::from_str(text).map_err(|e| anyhow!("the harness pin file does not parse: {e}"))?;
    if pins.schema != 2 {
        bail!("the harness pin file has schema {}, not 2", pins.schema);
    }
    let plain = |v: &str| !v.is_empty() && v.len() <= 64 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    for (id, tool) in &pins.tools {
        if !TOOLS.contains(&id.as_str()) {
            bail!("the harness pin file names an unknown tool {id:?}");
        }
        if !plain(&tool.version) {
            bail!("{id}: version {:?} is not a plain version", tool.version);
        }
        if tool.platforms.is_empty() {
            bail!("{id}: no platform is pinned");
        }
        for (platform, p) in &tool.platforms {
            if !plain(&p.package_version) || !p.package_version.starts_with(&tool.version) {
                bail!("{id} {platform}: package version {:?} is not version {}", p.package_version, tool.version);
            }
            let name_ok = p.package.len() <= 214 && p.package.split('/').count() <= 2
                && p.package.trim_start_matches('@').split('/').all(|s| !s.is_empty() && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-_.".contains(&b)));
            if !name_ok {
                bail!("{id} {platform}: {:?} is not an npm package name", p.package);
            }
            let b64 = p.integrity.strip_prefix("sha512-").ok_or_else(|| anyhow!("{id} {platform}: integrity is not sha512"))?;
            use base64::Engine as _;
            if base64::engine::general_purpose::STANDARD.decode(b64).map(|b| b.len()).ok() != Some(64) {
                bail!("{id} {platform}: integrity is not a sha512 digest");
            }
            safe_relative(&p.binary).map_err(|e| anyhow!("{id} {platform}: binary {e}"))?;
            if p.package == "@openai/codex" && p.bundle_blake3.is_none() {
                bail!("{id} {platform}: the Codex package needs a bundle_blake3 digest");
            }
            if let Some(hash) = &p.bundle_blake3 {
                if p.url.is_some() || hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()) {
                    bail!("{id} {platform}: bundle_blake3 must be a lowercase BLAKE3 digest of an npm package");
                }
            }
            if !["darwin", "linux"].contains(&p.os.as_str()) || !["arm64", "x64"].contains(&p.cpu.as_str()) {
                bail!("{id} {platform}: os {} / cpu {} is not a platform Overseer runs on", p.os, p.cpu);
            }
            if p.node_engine.as_deref().is_some_and(|e| e.contains('\'') || e.contains('\n')) {
                bail!("{id} {platform}: node_engine is not plain");
            }
            if let Some(url) = &p.url {
                if !url.starts_with("https://") || url.len() > 512 || !url.ends_with(".tar.gz") || url.chars().any(|c| c.is_whitespace() || c == '?' || c == '#') {
                    bail!("{id} {platform}: url {url:?} is not a plain HTTPS .tar.gz URL");
                }
                if p.node_engine.is_some() {
                    bail!("{id} {platform}: a vendor archive has no node_engine");
                }
            }
        }
    }
    Ok(pins)
}

/// A pin's pnpm lockfile: its one platform package, from the registry by integrity.
pub fn lockfile(p: &Platform) -> String {
    let key = if p.package.starts_with('@') { format!("'{}'", p.package) } else { p.package.clone() };
    let entry = if p.package.starts_with('@') { format!("'{}@{}'", p.package, p.package_version) } else { format!("{}@{}", p.package, p.package_version) };
    let engines = p.node_engine.as_ref().map(|e| format!("    engines: {{node: '{e}'}}\n")).unwrap_or_default();
    format!("lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n      {key}:\n        specifier: {v}\n        version: {v}\n\npackages:\n\n  {entry}:\n    resolution: {{integrity: {i}}}\n{engines}    cpu: [{cpu}]\n    os: [{os}]\n\nsnapshots:\n\n  {entry}: {{}}\n",
        v = p.package_version, i = p.integrity, cpu = p.cpu, os = p.os)
}

/// The project pnpm installs: the package, only for its own platform, with no install scripts.
fn project(p: &Platform) -> (String, String) {
    let manifest = json!({"name": "overseer-harness", "private": true, "dependencies": {p.package.clone(): p.package_version.clone()}});
    let workspace = format!("nodeLinker: hoisted\npackageImportMethod: copy\nstrictDepBuilds: true\nminimumReleaseAge: 0\n\
        verifyStoreIntegrity: true\nsideEffectsCache: false\nenablePrePostScripts: false\nautoInstallPeers: true\nexcludeLinksFromLockfile: false\n\
        supportedArchitectures:\n  os: [{}]\n  cpu: [{}]\n", p.os, p.cpu);
    (format!("{}\n", serde_json::to_string_pretty(&manifest).unwrap_or_default()), workspace)
}

/// The pins this daemon uses: the checked-in file, or (a dev or test daemon only) the file
/// `OVERSEER_TEST_HARNESS_PINS` names.
pub fn pins() -> &'static std::result::Result<Pins, String> {
    static PINS: OnceLock<std::result::Result<Pins, String>> = OnceLock::new();
    PINS.get_or_init(|| {
        let text = match test_env("OVERSEER_TEST_HARNESS_PINS") {
            Some(file) => std::fs::read_to_string(&file).map_err(|e| format!("{file}: {e}"))?,
            None => PINS_JSON.to_string(),
        };
        parse(&text).map_err(|e| e.to_string())
    })
}

/// A test hook, honoured only by a dev or test daemon (never the standard one).
fn test_env(key: &str) -> Option<String> {
    if !paths::separate_instance() && !cfg!(test) {
        return None;
    }
    crate::test_hooks::var(key).ok().filter(|v| !v.is_empty())
}

pub fn platform_key() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-arm64",
        ("macos", "x86_64") => "darwin-x64",
        _ => "unsupported",
    }
}

/// The pinned tool a harness runs.
pub fn tool_for(harness: &str) -> Option<&'static str> {
    match harness {
        "codex" | "codex-app" => Some("codex"),
        "claude" => Some("claude"),
        "opencode" | "opencode-serve" => Some("opencode"),
        "antigravity" => Some("antigravity"),
        _ => None,
    }
}

fn harnesses_of(tool: &str) -> &'static [&'static str] {
    match tool {
        "codex" => &["codex", "codex-app"],
        "claude" => &["claude"],
        "opencode" => &["opencode", "opencode-serve"],
        "antigravity" => &["antigravity"],
        _ => &[],
    }
}

pub fn root() -> PathBuf {
    paths::data_dir().join("harnesses")
}

fn pin(tool: &str) -> Result<(&'static Tool, &'static Platform)> {
    let pins = pins().as_ref().map_err(|e| anyhow!("{e}"))?;
    let t = pins.tools.get(tool).ok_or_else(|| anyhow!("{tool} is not pinned"))?;
    let p = t.platforms.get(platform_key()).ok_or_else(|| anyhow!("{} {} is not pinned for {}", t.name, t.version, platform_key()))?;
    Ok((t, p))
}

/// Whether a launch override (`OVERSEER_<TOOL>_PATH`) stands in for the pin: tests and dev daemons.
pub fn overridden(tool: &str) -> bool {
    std::env::var_os(format!("OVERSEER_{}_PATH", tool.to_ascii_uppercase())).is_some()
}

/// Whether a launch of `harness` goes through a pinned tool (no override stands in).
pub fn pinned(harness: &str) -> Option<&'static str> {
    tool_for(harness).filter(|t| !overridden(t) && pin(t).is_ok())
}

/// Mod builds and npm harnesses share the download cache and pinned pnpm.
/// Keep a current harness's repair inputs even if no mod needs a build.
pub(crate) fn repair_archives() -> BTreeSet<String> {
    TOOLS.iter().filter_map(|tool| {
        let (t, p) = pin(tool).ok()?;
        if p.url.is_some() || (overridden(tool) && !version_dir(tool, &t.version).join("receipt.json").is_file()) {
            return None;
        }
        Some(pbuild::package_archive(&p.integrity))
    }).collect()
}

// ------------------------------------------------------------------ the receipt and its check

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
struct Receipt {
    schema: u32,
    tool: String,
    version: String,
    package: String,
    package_version: String,
    integrity: String,
    lock_sha256: String,
    binary: String,
    binary_sha256: String,
    /// The binary's identity when it was last checked in full: length, modified, changed, inode.
    identity: (u64, i64, i64, u64),
    reported: String,
    pnpm: String,
    advisories: Value,
    installed_ms: i64,
    duration_ms: u64,
    phases_ms: BTreeMap<String, u64>,
}

fn identity(meta: &std::fs::Metadata) -> (u64, i64, i64, u64) {
    (meta.len(), meta.mtime() * 1_000_000_000 + meta.mtime_nsec(), meta.ctime() * 1_000_000_000 + meta.ctime_nsec(), meta.ino())
}

fn sha256_file(path: &Path) -> Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}

fn version_dir(tool: &str, version: &str) -> PathBuf {
    root().join(tool).join(version)
}

fn binary_in(dir: &Path, p: &Platform) -> PathBuf {
    if p.url.is_some() {
        return dir.join("package").join(&p.binary);
    }
    dir.join("package/node_modules").join(&p.package).join(&p.binary)
}

/// Codex needs sibling executables and resources even when its CLI can answer
/// --version. Check the complete package before probing it and on every reuse,
/// including existing installations whose receipts describe only the CLI.
fn check_bundle(dir: &Path, p: &Platform) -> Result<()> {
    let Some(expected) = &p.bundle_blake3 else { return Ok(()) };
    let mut root = dir.to_path_buf();
    for part in ["package", "node_modules"].into_iter().chain(p.package.split('/')) {
        root.push(part);
        if !std::fs::symlink_metadata(&root)?.is_dir() {
            bail!("the installed package is not a plain folder");
        }
    }
    pbuild::verify_package(&root, expected)
}

/// What a receipt records of the pin's source: its lockfile for an npm package, its URL for a
/// vendor archive (whose digest is `integrity`).
fn source_digest(p: &Platform) -> String {
    match &p.url {
        Some(url) => format!("{:x}", Sha256::digest(url.as_bytes())),
        None => format!("{:x}", Sha256::digest(lockfile(p).as_bytes())),
    }
}

/// Whether `reported` (the first line of `--version`) names `version`. A vendor build may add its
/// build number (`1.5.21-6662629461196800`).
fn names_version(reported: &str, version: &str, vendor: bool) -> bool {
    reported.split(|c: char| c.is_whitespace() || c == '(' || c == ')' || c == ',').any(|w| {
        let w = w.trim_start_matches('v');
        w == version || (vendor && w.strip_prefix(version).and_then(|rest| rest.strip_prefix('-')).is_some_and(|b| !b.is_empty() && b.chars().all(|c| c.is_ascii_digit())))
    })
}

/// Why the installed binary in `dir` cannot be used, if it cannot: its receipt must match the pin,
/// and the binary its receipt (by identity, else by SHA-256, recorded again when it matches).
fn check_dir(dir: &Path, tool: &str) -> std::result::Result<PathBuf, String> {
    check_install(dir, tool, true)
}

/// `check_dir` for an install this daemon may only read (the standard Overseer's, from a dev
/// daemon): a binary that matches by SHA-256 is used, and its receipt is left as it is.
fn check_dir_read_only(dir: &Path, tool: &str) -> std::result::Result<PathBuf, String> {
    check_install(dir, tool, false)
}

fn check_install(dir: &Path, tool: &str, record: bool) -> std::result::Result<PathBuf, String> {
    let (t, p) = pin(tool).map_err(|e| e.to_string())?;
    let receipt_path = dir.join("receipt.json");
    let mut receipt: Receipt = std::fs::read(&receipt_path).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or("not installed")?;
    if receipt.schema != 2 || receipt.tool != tool || receipt.version != t.version || receipt.integrity != p.integrity || receipt.binary != p.binary
        || receipt.lock_sha256 != source_digest(p) {
        return Err("installed for another pin".into());
    }
    check_bundle(dir, p).map_err(|_| "its package is missing or changed".to_string())?;
    let binary = binary_in(dir, p);
    let meta = std::fs::symlink_metadata(&binary).map_err(|_| "its binary is missing".to_string())?;
    if !meta.is_file() {
        return Err("its binary is not a file".into());
    }
    if std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o100 == 0 {
        return Err("its binary cannot be executed".into());
    }
    if identity(&meta) == receipt.identity {
        return Ok(binary);
    }
    if sha256_file(&binary).ok().as_deref() != Some(receipt.binary_sha256.as_str()) {
        return Err("its binary changed after it was installed".into());
    }
    if record {
        receipt.identity = identity(&meta);
        let _ = std::fs::write(&receipt_path, serde_json::to_vec_pretty(&receipt).unwrap_or_default());
    }
    Ok(binary)
}

/// The pinned binary, when that exact version is installed and still what was installed: in this
/// daemon's own folder, or (a dev daemon with `OVERSEER_HARNESS_FROM_STANDARD=1`, as `scripts/dev`
/// sets for the owner's logins) the standard Overseer's, read only.
pub fn installed(tool: &str) -> Option<PathBuf> {
    let (t, _) = pin(tool).ok()?;
    check_dir(&version_dir(tool, &t.version), tool).ok().or_else(|| {
        (paths::separate_instance() && std::env::var("OVERSEER_HARNESS_FROM_STANDARD").ok().as_deref() == Some("1"))
            .then(|| check_dir_read_only(&paths::standard_data_dir().join("harnesses").join(tool).join(&t.version), tool).ok()).flatten()
    })
}

// ------------------------------------------------------------------ state

/// Why a tool could not be installed, as every surface names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureReason {
    /// The pinned download is not there (HTTP 404 or 410).
    NotFound,
    /// The download's host could not be reached, or answered another error.
    Network,
    /// What was downloaded is not what the pin names.
    ChecksumMismatch,
    /// The binary reports another version than the pin.
    WrongVersion,
    /// This daemon may not download (a dev or test daemon).
    DownloadsOff,
    Other,
}

impl FailureReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NotFound => "not_found",
            Self::Network => "network",
            Self::ChecksumMismatch => "checksum_mismatch",
            Self::WrongVersion => "wrong_version",
            Self::DownloadsOff => "downloads_off",
            Self::Other => "other",
        }
    }

    fn parse(text: &str) -> Self {
        [Self::NotFound, Self::Network, Self::ChecksumMismatch, Self::WrongVersion, Self::DownloadsOff]
            .into_iter().find(|r| r.as_str() == text).unwrap_or(Self::Other)
    }
}

const INSTALL_FAILED: &str = "tool_install_failed";
/// The code of a start refused because its tool's install failed.
pub const NOT_INSTALLED: &str = "tool_not_installed";

/// An install failure that names its own reason.
fn failure(reason: FailureReason, message: impl Into<String>) -> anyhow::Error {
    ProtoError::new(INSTALL_FAILED, message).with_data(json!({"reason": reason.as_str()})).into()
}

/// The typed reason of an install's error: its own, else by the download's typed error.
fn reason_of(error: &anyhow::Error) -> FailureReason {
    let Some(typed) = error.downcast_ref::<ProtoError>() else { return FailureReason::Other };
    match typed.code {
        INSTALL_FAILED => FailureReason::parse(typed.data["reason"].as_str().unwrap_or_default()),
        "source_unavailable" => match typed.data["http_status"].as_u64() {
            Some(404 | 410) => FailureReason::NotFound,
            _ => FailureReason::Network,
        },
        "mod_changed" => FailureReason::ChecksumMismatch,
        _ => FailureReason::Other,
    }
}

#[derive(Default, Clone)]
struct ToolState {
    installing: bool,
    /// The last attempt failed: final until the owner's Try again or the next daemon start.
    failed: Option<FailureReason>,
    /// The failure's own text, for the log and `ctl`; no screen shows it.
    error: Option<String>,
}

struct Shared {
    tools: Mutex<BTreeMap<String, ToolState>>,
    changed: Condvar,
    queue: Mutex<Option<std::sync::mpsc::Sender<String>>>,
}

fn shared() -> &'static Shared {
    static S: OnceLock<Shared> = OnceLock::new();
    S.get_or_init(|| Shared { tools: Mutex::new(BTreeMap::new()), changed: Condvar::new(), queue: Mutex::new(None) })
}

fn with_state<R>(tool: &str, f: impl FnOnce(&mut ToolState) -> R) -> R {
    let mut map = shared().tools.lock().unwrap_or_else(|e| e.into_inner());
    let r = f(map.entry(tool.to_string()).or_default());
    shared().changed.notify_all();
    r
}

fn enqueue(request: &str) -> bool {
    let queue = shared().queue.lock().unwrap_or_else(|e| e.into_inner());
    queue.as_ref().is_some_and(|tx| tx.send(request.to_string()).is_ok())
}

/// A launch needs `tool`: install (or repair) it in the background. Never blocks.
pub fn wanted(tool: &str) {
    if overridden(tool) || installed(tool).is_some() {
        return;
    }
    let start = with_state(tool, |s| { let go = !s.installing && s.failed.is_none(); if go { s.installing = true; } go });
    if start && !enqueue(tool) {
        with_state(tool, |s| s.installing = false);
    }
}

/// What every surface shows about a tool's pin: its version and whether it is ready.
pub fn status(tool: &str) -> Value {
    let (t, p) = match pin(tool) {
        Ok(found) => found,
        Err(e) => return json!({"tool": tool, "state": "unpinned", "error": e.to_string()}),
    };
    let s = shared().tools.lock().unwrap_or_else(|e| e.into_inner()).get(tool).cloned().unwrap_or_default();
    let ready = installed(tool);
    // A tool an override stands in for (OVERSEER_<TOOL>_PATH: a dev or test daemon's fixture) is
    // never installed by this daemon, so it is neither missing nor installing.
    let state_word = if ready.is_some() { "installed" } else if overridden(tool) { "overridden" } else if s.failed.is_some() { "failed" } else if s.installing { "installing" } else { "missing" };
    let reason = s.failed.filter(|_| state_word == "failed").map(FailureReason::as_str);
    json!({
        "tool": tool, "name": t.name, "version": t.version, "reports": t.reports, "state": state_word,
        "reason": reason, "program": ready, "error": s.error,
        "source": {"package": p.package, "package_version": p.package_version, "integrity": p.integrity, "url": p.url},
    })
}

// ------------------------------------------------------------------ install

/// Whether this daemon may fetch from the registry now; the reason when not.
fn may_download() -> Result<()> {
    if cfg!(test) {
        return Err(failure(FailureReason::DownloadsOff, "unit tests never download"));
    }
    let fixture = crate::test_hooks::var_os("OVERSEER_TEST_GITHUB_BASE").is_some() && crate::test_hooks::var_os("OVERSEER_TEST_URL_BASE").is_some();
    if paths::separate_instance() && !fixture && std::env::var("OVERSEER_HARNESS_DOWNLOADS").ok().as_deref() != Some("1") {
        return Err(failure(FailureReason::DownloadsOff, "a dev or test daemon does not download agent tools (OVERSEER_HARNESS_DOWNLOADS=1 allows it)"));
    }
    Ok(())
}

fn reported_version(binary: &Path) -> Result<String> {
    let mut child = std::process::Command::new(binary).arg("--version").current_dir(crate::adapters::neutral_dir()).env_clear()
        .envs(crate::adapters::probe_env(&binary.display().to_string()))
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn()
        .map_err(|e| anyhow!("the installed binary could not be run: {e}"))?;
    let started = Instant::now();
    while child.try_wait()?.is_none() {
        if started.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            let _ = child.wait();
            bail!("the installed binary did not say its version within 30 seconds");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut text = String::new();
    if let Some(mut out) = child.stdout.take() {
        let _ = out.read_to_string(&mut text);
    }
    Ok(text.lines().next().unwrap_or_default().trim().to_string())
}

/// Installs the pinned version of `tool` with Overseer's pnpm. Blocking; the worker calls it.
/// `force` reinstalls even a version that checks out (a launch could not execute it).
pub fn install(tool: &str, force: bool) -> Result<PathBuf> {
    let (t, p) = pin(tool)?;
    let final_dir = version_dir(tool, &t.version);
    if !force {
        if let Ok(ready) = check_dir(&final_dir, tool) {
            return Ok(ready);
        }
    }
    if p.url.is_some() {
        return install_archive(tool, t, p, &final_dir);
    }
    let started = Instant::now();
    let lock = lockfile(p);
    let locked: Vec<Locked> = pbuild::read_lock(&lock, &Package { name: p.package.clone(), version: p.package_version.clone(), integrity: p.integrity.clone() })?;
    if locked.len() != 1 {
        bail!("a harness lockfile locks exactly its platform package");
    }
    let phases = std::cell::RefCell::new(BTreeMap::new());
    let mut lap = Instant::now();
    let mut mark = |name: &str| { phases.borrow_mut().insert(name.to_string(), lap.elapsed().as_millis() as u64); lap = Instant::now(); };
    // Reinstalling from the kept, verified tarball needs no network; a first install does.
    let kept = paths::mods_dir().join("build-inputs/packages").join(pbuild::package_archive(&p.integrity));
    if !kept.is_file() {
        may_download()?;
    }
    let advisories = match pbuild::check_advisories(&locked) {
        Ok(a) => a,
        // A repair from the kept tarball was checked when it was first installed.
        Err(_) if kept.is_file() && final_dir.join("receipt.json").is_file() => json!({"offline_repair": true}),
        Err(e) => return Err(e),
    };
    mark("advisories");
    let pnpm = crate::mods::pnpm::ensure()?;
    mark("pnpm");
    let dir = root().join(tool);
    paths::ensure_private_dir(&dir)?;
    let stage = dir.join(format!(".staging-{}", uuid::Uuid::new_v4().simple()));
    paths::ensure_private_dir(&stage)?;
    let result = (|| -> Result<PathBuf> {
        let stage = std::fs::canonicalize(&stage)?;
        let runtime = stage.join("runtime");
        paths::ensure_private_dir(&runtime)?;
        let (manifest, workspace) = project(p);
        pbuild::pnpm_install(&pbuild::PnpmProject { stage: &stage, runtime: &runtime, manifest: &manifest, workspace: &workspace,
            lock: &lock, locked: &locked, deadline: Instant::now() + INSTALL_DEADLINE }, &pnpm, &mut mark)?;
        let _ = std::fs::remove_dir_all(stage.join("scratch"));
        let _ = std::fs::remove_dir_all(&runtime);
        check_bundle(&stage, p)?;
        let binary = binary_in(&stage, p);
        let meta = std::fs::symlink_metadata(&binary).map_err(|_| anyhow!("the package has no {}", p.binary))?;
        if !meta.is_file() {
            bail!("{} in the package is not a file", p.binary);
        }
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755))?;
        }
        let reported = reported_version(&binary)?;
        if !names_version(&reported, &t.version, false) {
            return Err(failure(FailureReason::WrongVersion, format!("the installed binary says {reported:?}, not version {}", t.version)));
        }
        mark("check");
        let receipt = Receipt {
            schema: 2, tool: tool.into(), version: t.version.clone(), package: p.package.clone(), package_version: p.package_version.clone(),
            integrity: p.integrity.clone(), lock_sha256: format!("{:x}", Sha256::digest(lock.as_bytes())), binary: p.binary.clone(),
            binary_sha256: sha256_file(&binary)?, identity: (0, 0, 0, 0), reported, pnpm: pnpm.version.clone(), advisories,
            installed_ms: now(), duration_ms: started.elapsed().as_millis() as u64, phases_ms: phases.borrow().clone(),
        };
        std::fs::write(stage.join("receipt.json"), serde_json::to_vec_pretty(&receipt)?)?;
        if final_dir.exists() {
            let old = dir.join(format!(".replaced-{}", uuid::Uuid::new_v4().simple()));
            std::fs::rename(&final_dir, &old)?;
            let _ = std::fs::remove_dir_all(&old);
        }
        std::fs::rename(&stage, &final_dir)?;
        check_dir(&final_dir, tool).map_err(|e| anyhow!("the installed {} {} does not verify: {e}", t.name, t.version))
    })();
    let _ = std::fs::remove_dir_all(&stage);
    result
}

/// The kept, verified archive of a vendor pin, for repairs without the network.
fn kept_archive(p: &Platform) -> PathBuf {
    root().join("downloads").join(format!("{}.tar.gz", blake3::hash(p.integrity.as_bytes()).to_hex()))
}

fn sha512_integrity(bytes: &[u8]) -> String {
    use base64::Engine as _;
    use sha2::Sha512;
    format!("sha512-{}", base64::engine::general_purpose::STANDARD.encode(Sha512::digest(bytes)))
}

/// Takes the one member `name` out of a `.tar.gz` archive into `to`. Anything but a plain file
/// by that exact name is refused.
fn extract_member(archive: &[u8], name: &str, to: &Path) -> Result<()> {
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
    for entry in tar.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.to_string_lossy().trim_start_matches("./").to_string();
        if path != name {
            continue;
        }
        if !entry.header().entry_type().is_file() {
            bail!("{name} in the archive is not a plain file");
        }
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).open(to)?;
        std::io::copy(&mut entry.by_ref().take(1 << 30), &mut out)?;
        return Ok(());
    }
    bail!("the archive has no {name}")
}

/// Installs a vendor-archive pin: the archive from the maker's own URL (or the kept copy), checked
/// against its sha512, then only the pinned binary, checked against its version.
fn install_archive(tool: &str, t: &Tool, p: &Platform, final_dir: &Path) -> Result<PathBuf> {
    let started = Instant::now();
    let url = p.url.as_deref().unwrap_or_default();
    let phases = std::cell::RefCell::new(BTreeMap::new());
    let mut lap = Instant::now();
    let mut mark = |name: &str| { phases.borrow_mut().insert(name.to_string(), lap.elapsed().as_millis() as u64); lap = Instant::now(); };
    let kept = kept_archive(p);
    let bytes = match std::fs::read(&kept) {
        Ok(b) if sha512_integrity(&b) == p.integrity => b,
        _ => {
            may_download()?;
            let b = crate::mods::sources::download(url)?;
            if sha512_integrity(&b) != p.integrity {
                return Err(failure(FailureReason::ChecksumMismatch, format!("{url} does not have the pinned sha512; refused")));
            }
            paths::ensure_private_dir(&root().join("downloads"))?;
            let part = kept.with_extension(format!("part-{}", uuid::Uuid::new_v4().simple()));
            std::fs::write(&part, &b)?;
            std::fs::rename(&part, &kept)?;
            b
        }
    };
    mark("download");
    let dir = root().join(tool);
    paths::ensure_private_dir(&dir)?;
    let stage = dir.join(format!(".staging-{}", uuid::Uuid::new_v4().simple()));
    paths::ensure_private_dir(&stage)?;
    let result = (|| -> Result<PathBuf> {
        let stage = std::fs::canonicalize(&stage)?;
        let binary = binary_in(&stage, p);
        paths::ensure_private_dir(binary.parent().ok_or_else(|| anyhow!("no folder for {}", p.binary))?)?;
        extract_member(&bytes, &p.binary, &binary)?;
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755))?;
        }
        mark("unpack");
        let reported = reported_version(&binary)?;
        if !names_version(&reported, &t.version, true) {
            return Err(failure(FailureReason::WrongVersion, format!("the installed binary says {reported:?}, not version {}", t.version)));
        }
        mark("check");
        let receipt = Receipt {
            schema: 2, tool: tool.into(), version: t.version.clone(), package: p.package.clone(), package_version: p.package_version.clone(),
            integrity: p.integrity.clone(), lock_sha256: source_digest(p), binary: p.binary.clone(),
            binary_sha256: sha256_file(&binary)?, identity: (0, 0, 0, 0), reported, pnpm: String::new(), advisories: json!({"vendor_archive": url}),
            installed_ms: now(), duration_ms: started.elapsed().as_millis() as u64, phases_ms: phases.borrow().clone(),
        };
        std::fs::write(stage.join("receipt.json"), serde_json::to_vec_pretty(&receipt)?)?;
        if final_dir.exists() {
            let old = dir.join(format!(".replaced-{}", uuid::Uuid::new_v4().simple()));
            std::fs::rename(final_dir, &old)?;
            let _ = std::fs::remove_dir_all(&old);
        }
        std::fs::rename(&stage, final_dir)?;
        check_dir(final_dir, tool).map_err(|e| anyhow!("the installed {} {} does not verify: {e}", t.name, t.version))
    })();
    let _ = std::fs::remove_dir_all(&stage);
    result
}

/// Removes versions of `tool` other than the pinned one, unless a run of that tool is active;
/// returns what was removed.
pub fn remove_old(tool: &str, active: bool) -> Vec<String> {
    let Ok((t, _)) = pin(tool) else { return vec![] };
    if active || check_dir(&version_dir(tool, &t.version), tool).is_err() {
        return vec![];
    }
    let busy = shared().tools.lock().unwrap_or_else(|e| e.into_inner()).get(tool).is_some_and(|s| s.installing);
    let mut removed = vec![];
    if let Ok(entries) = std::fs::read_dir(root().join(tool)) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name == t.version || (busy && name.starts_with('.')) {
                continue;
            }
            if std::fs::remove_dir_all(e.path()).or_else(|_| std::fs::remove_file(e.path())).is_ok() {
                removed.push(name);
            }
        }
    }
    removed
}

fn active_runs(d: &Daemon, tool: &str) -> bool {
    let harnesses = harnesses_of(tool);
    let store = d.store.lock().unwrap_or_else(|e| e.into_inner());
    let list = harnesses.iter().map(|h| format!("'{h}'")).collect::<Vec<_>>().join(",");
    store.conn.query_row(
        &format!("SELECT COUNT(*) FROM runs WHERE harness IN ({list}) AND status IN ('starting','running','waiting_for_user','waiting_for_connection','waiting_for_memory','unknown','disconnected')"),
        [], |r| r.get::<_, i64>(0)).map(|n| n > 0).unwrap_or(true)
}

fn emit(d: &Daemon, payload: Value) {
    let _ = d.emit(None, None, "harness_install", "daemon", "exact", payload);
}

/// One tool, installed (or repaired) in one attempt: a failure is final until the owner's Try again.
fn run_one(d: &Daemon, tool: &str, force: bool) {
    if overridden(tool) || pin(tool).is_err() {
        with_state(tool, |s| s.installing = false);
        return;
    }
    let name = pin(tool).map(|(t, _)| format!("{} {}", t.name, t.version)).unwrap_or_default();
    with_state(tool, |s| { s.installing = true; s.failed = None; s.error = None; });
    emit(d, json!({"tool": tool, "installing": true, "name": name}));
    match install(tool, force) {
        Ok(program) => {
            with_state(tool, |s| *s = ToolState::default());
            crate::log(&format!("harnesses: {name} installed at {}", program.display()));
            emit(d, json!({"tool": tool, "installed": true, "name": name}));
            let removed = remove_old(tool, active_runs(d, tool));
            if !removed.is_empty() {
                crate::log(&format!("harnesses: removed {tool} {}", removed.join(", ")));
            }
        }
        Err(error) => {
            let reason = reason_of(&error);
            let message = crate::redact::redact(&error.to_string());
            crate::log(&format!("harnesses: {name} could not be installed ({}): {message}", reason.as_str()));
            with_state(tool, |s| { s.installing = false; s.failed = Some(reason); s.error = Some(message); });
            emit(d, json!({"tool": tool, "failed": reason.as_str(), "name": name}));
        }
    }
}

/// The reason `tool`'s install failed, while that failure stands.
fn failed(tool: &str) -> Option<FailureReason> {
    shared().tools.lock().unwrap_or_else(|e| e.into_inner()).get(tool).and_then(|s| s.failed)
}

/// The typed refusal of a start on a tool whose install failed.
fn not_installed(tool: &str, t: &Tool, reason: FailureReason) -> anyhow::Error {
    ProtoError::new(NOT_INSTALLED, format!("{} could not be installed. Try again from its row in Accounts.", t.name))
        .with_data(json!({"tool": tool, "name": t.name, "version": t.version, "state": "failed", "reason": reason.as_str()})).into()
}

/// Refuses a start on `harness` while its tool's install stands failed.
pub fn refuse_failed(harness: &str) -> Result<()> {
    let Some(tool) = pinned(harness) else { return Ok(()) };
    if installed(tool).is_some() {
        return Ok(());
    }
    match (failed(tool), pin(tool)) {
        (Some(reason), Ok((t, _))) => Err(not_installed(tool, t, reason)),
        _ => Ok(()),
    }
}

fn request_of(text: String) -> (String, bool) {
    match text.strip_prefix("repair:") { Some(t) => (t.to_string(), true), None => (text, false) }
}

/// Starts the worker: every pinned tool not installed yet, one at a time, Overseer's pnpm first
/// (the first install brings it); later requests (a launch, a repair, a Retry) come through the
/// queue. Each tool gets one attempt per start.
pub fn start(d: Arc<Daemon>) {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    *shared().queue.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    let mut pending: VecDeque<(String, bool)> = TOOLS.iter().filter(|t| pinned(t).is_some() && installed(t).is_none())
        .map(|t| (t.to_string(), false)).collect();
    for (t, _) in pending.iter() {
        with_state(t, |s| s.installing = true);
    }
    let _ = std::thread::Builder::new().name("harness-pins".into()).spawn(move || {
        if !pending.is_empty() {
            emit(&d, json!({"starting": pending.iter().map(|(t, _)| t.clone()).collect::<Vec<_>>()}));
            // Overseer's pnpm before any npm tool; a failure here is retried with the first tool.
            let npm = pending.iter().any(|(t, _)| pin(t).is_ok_and(|(_, p)| p.url.is_none()));
            if let Err(e) = if npm { crate::mods::pnpm::ensure().map(|_| ()) } else { Ok(()) } {
                crate::log(&format!("harnesses: Overseer's pnpm was not installed yet: {e}"));
            }
        }
        for t in TOOLS {
            if installed(t).is_some() {
                remove_old(t, active_runs(&d, t));
            }
        }
        let sweep = test_env("OVERSEER_TEST_HARNESS_SWEEP_MS").and_then(|v| v.parse().ok()).unwrap_or(600_000u64);
        loop {
            while let Ok(request) = rx.try_recv() {
                let (tool, force) = request_of(request);
                match pending.iter_mut().find(|(t, _)| *t == tool) {
                    Some(entry) => entry.1 |= force,
                    None => pending.push_back((tool, force)),
                }
            }
            if let Some((tool, force)) = pending.pop_front() {
                if force || installed(&tool).is_none() {
                    run_one(&d, &tool, force);
                } else {
                    with_state(&tool, |s| *s = ToolState::default());
                }
                continue;
            }
            match rx.recv_timeout(Duration::from_millis(sweep)) {
                Ok(request) => pending.push_back(request_of(request)),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    for tool in TOOLS {
                        if installed(tool).is_some() {
                            remove_old(tool, active_runs(&d, tool));
                        }
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}

/// Waits until `tool` is installed and checks out, installing or repairing it first; the launch
/// path calls it, so a launch never runs a tool that is not there. `repair` reinstalls even a
/// binary that checks out (it could not be executed).
pub fn ready(tool: &str, repair: bool, timeout: Duration) -> Result<PathBuf> {
    if !repair {
        if let Some(p) = installed(tool) {
            return Ok(p);
        }
    }
    let (t, _) = pin(tool)?;
    if let Some(reason) = failed(tool).filter(|_| !repair) {
        return Err(not_installed(tool, t, reason));
    }
    let busy = with_state(tool, |s| { let busy = s.installing; s.failed = None; s.installing = true; busy });
    if (!busy || repair) && !enqueue(&if repair { format!("repair:{tool}") } else { tool.to_string() }) {
        with_state(tool, |s| s.installing = false);
        bail!("{} {} is not installed and the install worker is not running", t.name, t.version);
    }
    let deadline = Instant::now() + timeout;
    let mut map = shared().tools.lock().unwrap_or_else(|e| e.into_inner());
    loop {
        let s = map.get(tool).cloned().unwrap_or_default();
        if !s.installing {
            drop(map);
            if let Some(p) = installed(tool) {
                return Ok(p);
            }
            return Err(not_installed(tool, t, s.failed.unwrap_or(FailureReason::Other)));
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            bail!("{} {} is still installing", t.name, t.version);
        }
        map = shared().changed.wait_timeout(map, left.min(Duration::from_secs(1))).unwrap_or_else(|e| e.into_inner()).0;
    }
}

/// Whether a launch error means the binary itself could not be executed (not a model error).
pub fn launch_failure(error: &str) -> bool {
    let e = error.to_ascii_lowercase();
    ["executable not found", "no such file or directory", "permission denied", "exec format error", "bad cpu type", "os error 2)", "os error 8)", "os error 13)"]
        .iter().any(|w| e.contains(w))
}

pub fn handles(method: &str) -> bool {
    matches!(method, "harness.pins" | "harness.install")
}

pub fn dispatch(_d: &Arc<Daemon>, method: &str, p: &Value) -> Result<Value> {
    Ok(match method {
        "harness.pins" => json!({"platform": platform_key(), "root": root(), "tools": TOOLS.iter().map(|t| status(t)).collect::<Vec<_>>()}),
        // The owner's Try again: one more attempt.
        "harness.install" => {
            let harness = p["harness"].as_str().or(p["tool"].as_str()).unwrap_or_default();
            let tool = tool_for(harness).or_else(|| TOOLS.iter().copied().find(|t| *t == harness)).ok_or_else(|| anyhow!("{harness:?} has no pinned tool"))?;
            pin(tool)?;
            if installed(tool).is_none() {
                let busy = with_state(tool, |s| { let busy = s.installing; if !busy { s.failed = None; s.error = None; s.installing = true; } busy });
                if !busy && !enqueue(tool) {
                    with_state(tool, |s| s.installing = false);
                    bail!("the install worker is not running");
                }
            }
            status(tool)
        }
        other => bail!("unknown method {other}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_checked_in_pins_parse_and_name_qualified_versions() {
        let pins = parse(PINS_JSON).unwrap();
        assert_eq!(pins.tools.keys().collect::<Vec<_>>(), vec!["antigravity", "claude", "codex", "opencode"]);
        assert_eq!(pins.tools["antigravity"].version, "1.5.21");
        assert_eq!(pins.tools["codex"].version, "0.177.4");
        for p in pins.tools["codex"].platforms.values() {
            assert!(p.bundle_blake3.is_some(), "Codex needs the complete vendor bundle");
        }
        assert_eq!(pins.tools["claude"].version, "2.1.332");
        assert_eq!(pins.tools["opencode"].version, "1.19.6");
        for tool in pins.tools.values() {
            assert!(tool.platforms.contains_key("darwin-arm64"), "{} has darwin-arm64", tool.name);
        }
        for (harness, tool) in [("codex-app", "codex"), ("claude", "claude")] {
            let caps = crate::adapters::capabilities_for(harness, Some(&pins.tools[tool].reports));
            assert!(caps["native_pending_requests"].as_str().unwrap().starts_with("qualified"), "{harness}: {caps}");
        }
    }

    #[test]
    fn the_checked_in_lockfiles_are_the_pins_and_pass_the_mods_lock_check() {
        let pins = parse(PINS_JSON).unwrap();
        for (tool, platform, text) in LOCKS {
            assert!(pins.tools[*tool].platforms[*platform].url.is_none(), "{tool} {platform} is an npm pin");
            let p = &pins.tools[*tool].platforms[*platform];
            assert_eq!(*text, lockfile(p), "daemon/harness-pins/{tool}-{platform}.pnpm-lock.yaml is not its pin's lockfile");
            let locked = pbuild::read_lock(text, &Package { name: p.package.clone(), version: p.package_version.clone(), integrity: p.integrity.clone() }).unwrap();
            assert_eq!(locked.len(), 1, "{tool} {platform} locks only its platform package");
        }
        assert_eq!(LOCKS.len(), pins.tools.values().flat_map(|t| t.platforms.values()).filter(|p| p.url.is_none()).count(), "every npm pin has a lockfile");
    }

    #[test]
    fn a_bad_pin_file_is_refused() {
        let good: Value = serde_json::from_str(PINS_JSON).unwrap();
        let refused = |edit: &dyn Fn(&mut Value)| { let mut v = good.clone(); edit(&mut v); parse(&v.to_string()).unwrap_err().to_string() };
        assert!(refused(&|v| v["schema"] = json!(1)).contains("schema"));
        assert!(refused(&|v| v["tools"]["gemini"] = v["tools"]["codex"].clone()).contains("unknown tool"));
        assert!(refused(&|v| v["tools"]["codex"]["platforms"]["darwin-arm64"]["package"] = json!("@x/../evil")).contains("npm package name"));
        assert!(refused(&|v| v["tools"]["codex"]["platforms"]["darwin-arm64"]["integrity"] = json!("sha256-abc")).contains("sha512"));
        assert!(refused(&|v| v["tools"]["codex"]["platforms"]["darwin-arm64"]["integrity"] = json!("sha512-AAAA")).contains("sha512 digest"));
        for invalid in [json!("abc"), Value::Null] {
            assert!(refused(&|v| v["tools"]["codex"]["platforms"]["darwin-arm64"]["bundle_blake3"] = invalid.clone()).contains("bundle_blake3"));
        }
        assert!(refused(&|v| v["tools"]["codex"]["platforms"]["darwin-arm64"]["binary"] = json!("../../bin/codex")).contains("plain relative"));
        assert!(refused(&|v| v["tools"]["codex"]["platforms"]["darwin-arm64"]["binary"] = json!("/usr/local/bin/codex")).contains("plain relative"));
        assert!(refused(&|v| v["tools"]["codex"]["version"] = json!("1.0; rm -rf")).contains("plain version"));
        assert!(refused(&|v| v["tools"]["codex"]["extra"] = json!(1)).contains("parse"));
        assert!(refused(&|v| v["tools"]["antigravity"]["platforms"]["darwin-arm64"]["url"] = json!("http://example.invalid/a.tar.gz")).contains("HTTPS"));
        assert!(refused(&|v| v["tools"]["antigravity"]["platforms"]["darwin-arm64"]["url"] = json!("https://example.invalid/a.sh")).contains("HTTPS"));
    }

    /// Antigravity ships only a release archive: its pin is Google's own URL and the archive's
    /// sha512 (the manifest antigravity.google/cli/install.sh reads), and only `antigravity` is taken.
    #[test]
    fn a_vendor_archive_pin_takes_only_its_binary_after_its_digest_checks() {
        let pins = parse(PINS_JSON).unwrap();
        for p in pins.tools["antigravity"].platforms.values() {
            assert!(p.url.as_deref().unwrap().starts_with("https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.21-"), "{p:?}");
            assert_eq!(p.binary, "antigravity");
        }
        let mut gz = Vec::new();
        {
            let mut b = tar::Builder::new(flate2::write::GzEncoder::new(&mut gz, flate2::Compression::fast()));
            for (name, body) in [("README", &b"no"[..]), ("antigravity", &b"#!/bin/sh\n"[..])] {
                let mut h = tar::Header::new_gnu();
                h.set_size(body.len() as u64);
                h.set_mode(0o755);
                h.set_cksum();
                b.append_data(&mut h, name, body).unwrap();
            }
            b.into_inner().unwrap().finish().unwrap();
        }
        assert!(sha512_integrity(&gz).starts_with("sha512-"));
        let dir = tempfile::tempdir().unwrap();
        extract_member(&gz, "antigravity", &dir.path().join("agy")).unwrap();
        assert_eq!(std::fs::read(dir.path().join("agy")).unwrap(), b"#!/bin/sh\n");
        assert!(extract_member(&gz, "missing", &dir.path().join("x")).unwrap_err().to_string().contains("no missing"));
        assert!(names_version("1.5.21-6662629461196800", "1.5.21", true));
        assert!(names_version("agy version v1.5.21", "1.5.21", true));
        assert!(!names_version("1.5.21-6662629461196800", "1.5.21", false));
        assert!(!names_version("1.5.210", "1.5.21", true));
        assert!(!names_version("1.5.21-beta", "1.5.21", true));
    }

    #[test]
    fn launch_failures_are_told_from_other_errors() {
        assert!(launch_failure("claude executable not found"));
        assert!(launch_failure("No such file or directory (os error 2)"));
        assert!(launch_failure("Permission denied (os error 13)"));
        assert!(launch_failure("Exec format error (os error 8)"));
        assert!(!launch_failure("rate limit reached for gpt-6"));
    }

    /// A dev daemon reads the standard Overseer's install and never writes there: a binary that
    /// matches its receipt by SHA-256 only (its file identity changed) is used, and the receipt is
    /// rewritten only for the daemon's own install.
    #[test]
    fn an_install_read_from_elsewhere_keeps_its_receipt() {
        let (t, p) = pin("claude").unwrap();
        let dir = tempfile::tempdir().unwrap();
        let binary = binary_in(dir.path(), p);
        std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
        std::fs::write(&binary, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&binary, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        let receipt = Receipt { schema: 2, tool: "claude".into(), version: t.version.clone(), package: p.package.clone(), package_version: p.package_version.clone(),
            integrity: p.integrity.clone(), lock_sha256: format!("{:x}", Sha256::digest(lockfile(p).as_bytes())), binary: p.binary.clone(),
            binary_sha256: sha256_file(&binary).unwrap(), identity: (0, 0, 0, 0), reported: t.reports.clone(), pnpm: "12.24.0".into(),
            advisories: json!({}), installed_ms: 1, duration_ms: 0, phases_ms: BTreeMap::new() };
        let written = serde_json::to_vec_pretty(&receipt).unwrap();
        std::fs::write(dir.path().join("receipt.json"), &written).unwrap();
        assert_eq!(check_dir_read_only(dir.path(), "claude").unwrap(), binary);
        assert_eq!(std::fs::read(dir.path().join("receipt.json")).unwrap(), written, "read only: the receipt is left as it is");
        assert_eq!(check_dir(dir.path(), "claude").unwrap(), binary);
        assert_ne!(std::fs::read(dir.path().join("receipt.json")).unwrap(), written, "its own install: the identity is recorded again");
    }

    #[test]
    fn unit_tests_never_download() {
        assert!(may_download().unwrap_err().to_string().contains("never download"));
    }

    #[test]
    fn an_install_error_has_a_typed_reason() {
        let answered = |status: u16| -> anyhow::Error {
            ProtoError::new("source_unavailable", format!("https://example.invalid/a.tar.gz answered {status}")).with_data(json!({"http_status": status})).into()
        };
        assert_eq!(reason_of(&answered(404)), FailureReason::NotFound);
        assert_eq!(reason_of(&answered(410)), FailureReason::NotFound);
        assert_eq!(reason_of(&answered(503)), FailureReason::Network);
        assert_eq!(reason_of(&crate::mods::sources::unavailable("build", answered(404))), FailureReason::NotFound, "the status survives the build's own wording");
        assert_eq!(reason_of(&crate::mods::error("source_unavailable", "it could not be reached: Dns")), FailureReason::Network);
        assert_eq!(reason_of(&crate::mods::error("mod_changed", "it does not match its integrity")), FailureReason::ChecksumMismatch);
        assert_eq!(reason_of(&failure(FailureReason::ChecksumMismatch, "not the pinned sha512")), FailureReason::ChecksumMismatch);
        assert_eq!(reason_of(&failure(FailureReason::WrongVersion, "another version")), FailureReason::WrongVersion);
        assert_eq!(reason_of(&may_download().unwrap_err()), FailureReason::DownloadsOff);
        assert_eq!(reason_of(&anyhow!("the archive has no antigravity")), FailureReason::Other);
        for reason in [FailureReason::NotFound, FailureReason::Network, FailureReason::ChecksumMismatch, FailureReason::WrongVersion, FailureReason::DownloadsOff, FailureReason::Other] {
            assert_eq!(FailureReason::parse(reason.as_str()), reason);
        }
    }

    #[test]
    fn a_start_refused_for_a_failed_install_is_typed_and_worded_plainly() {
        let (t, _) = pin("antigravity").unwrap();
        let error = not_installed("antigravity", t, FailureReason::NotFound);
        let typed = error.downcast_ref::<ProtoError>().unwrap();
        assert_eq!(typed.code, NOT_INSTALLED);
        assert_eq!(typed.data, json!({"tool": "antigravity", "name": "Antigravity", "version": t.version, "state": "failed", "reason": "not_found"}));
        assert_eq!(typed.message, "Antigravity could not be installed. Try again from its row in Accounts.");
    }
}
