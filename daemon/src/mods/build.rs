//! The build of a schema 3 recipe (docs/rfcs/mods-recipes.md, R7), and the turn program that
//! uses it. `[build] kind = "pnpm"` pins one npm package by name, version and integrity, every
//! dependency through a pnpm lockfile, the lockfile's recorded audit, and the Node runtime as a
//! release archive. The build is refused if the recorded audit or the registry's advisories for
//! the exact locked set report a high or critical advisory. Overseer itself downloads every locked
//! package and checks each against its integrity, then Overseer's own pinned pnpm (`pnpm.rs`)
//! fetches them from a loopback mirror of only those files and installs them with no network in
//! the mod sandbox: it reads only the runtime, pnpm and the system's own files, writes only its
//! private build folder and Overseer's pnpm store, and stops at a time and output limit. Only the
//! packages in `scripts` run their install scripts; any other package that has one must be named
//! in `skip_scripts`, or pnpm refuses the install. The result is fingerprinted file by file and
//! kept in mod-owned storage (`mods/builds/<mod fingerprint>`), and every use checks it again: in
//! full after a build and on install, and before a turn by each file's metadata, with a full
//! rehash whenever the metadata differs and at least every 200 turns and once a day.
//!
//! A `run` step at `turn` with `output = "text"` is the generic form of Trail Code's context
//! provider: its program runs in the same sandbox with the build, the mod's own files and, with
//! `[permissions] workspace = "snapshot"`, a private read-only copy of the turn's revision. It
//! prints `{"text": "..."}`, which joins the turn inside Overseer's mod wrapper.
use super::{error, hooks, library::{self, Bundle}, manifest::Manifest, sources, trail::{self, ContextResult}};
use crate::{daemon::now, paths, swarm::{verification_dependencies as npm, verification_source as snapshot}};
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::unix::{fs::{OpenOptionsExt, PermissionsExt}, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

const MAX_ENTRIES: usize = 100_000;
const MAX_DEPTH: usize = 64;
const MAX_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_DOWNLOADS: u64 = 1024 * 1024 * 1024;
const MAX_LOG: u64 = 1024 * 1024;
const MAX_TEXT: usize = 16 * 1024;
const MAX_OUTPUT: usize = 256 * 1024;
const MAX_MESSAGE: usize = 64 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 10_000;
const RECEIPT: &str = "build.json";
const PRUNE_DEADLINE: Duration = Duration::from_secs(300);
static BUILDING: Mutex<()> = Mutex::new(());

fn build_deadline() -> Duration {
    // A test daemon may shorten the build's limit to show it is enforced.
    let test = crate::test_hooks::var_os("OVERSEER_TEST_GITHUB_BASE").is_some();
    match crate::test_hooks::var("OVERSEER_TEST_BUILD_DEADLINE_MS").ok().and_then(|v| v.parse().ok()) {
        Some(ms) if test => Duration::from_millis(ms),
        _ => Duration::from_secs(600),
    }
}

/// `[build]`, read from a manifest that `sources::validate_build` accepted.
#[derive(Clone, Debug)]
pub struct Spec {
    pub node: String,
    /// The one package the build installs, pinned exactly: npm name, version and integrity.
    pub package: Package,
    pub lock: (String, String),
    /// The recorded `pnpm audit --json` of the lock (`{lock_sha256, pnpm, report}`).
    pub audit: (String, String),
    pub scripts: Vec<String>,
    pub skip_scripts: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Package {
    pub name: String,
    pub version: String,
    pub integrity: String,
}
pub fn spec(m: &Manifest) -> Option<Spec> {
    let t = m.build.as_ref()?.as_table()?;
    let name = |k: &str| t.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let file = |k: &str| {
        let f = t.get(k)?.as_table()?;
        Some((f.get("source")?.as_str()?.to_string(), f.get("file")?.as_str()?.to_string()))
    };
    let list = |k: &str| -> Vec<String> {
        t.get(k).and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default()
    };
    let p = t.get("package")?.as_table()?;
    let field = |k: &str| p.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let package = Package { name: field("name")?, version: field("version")?, integrity: field("integrity")? };
    Some(Spec { node: name("node")?, package, lock: file("lock")?, audit: file("audit")?,
        scripts: list("scripts"), skip_scripts: list("skip_scripts") })
}
/// The sources a build unpacks itself: kept whole as one checked archive, never file by file.
pub fn inputs(m: &Manifest) -> BTreeSet<String> {
    spec(m).map(|s| [s.node].into_iter().collect()).unwrap_or_default()
}

/// The receipt kept beside a build: what went in and the identity of what came out.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Receipt {
    pub build: u32,
    pub kind: String,
    pub mod_fingerprint: String,
    pub node_sha256: String,
    /// `name@version` and its integrity, as the recipe pins it.
    pub package: String,
    pub package_integrity: String,
    pub lock_sha256: String,
    pub audit_sha256: String,
    /// Overseer's pnpm that installed it.
    pub pnpm: String,
    pub pnpm_sha256: String,
    pub scripts: Vec<String>,
    pub downloads: usize,
    /// What the registry's advisories said for the exact locked set when it was built.
    pub advisories: Value,
    /// BLAKE3 over every file's path, executable bit, size and BLAKE3, in path order.
    pub tree_blake3: String,
    pub entries: usize,
    pub bytes: u64,
    pub links_removed: usize,
    pub built_ms: i64,
    /// How long the build took, from the first download to the receipt.
    pub duration_ms: u64,
    /// Where that time went: advisories, downloads, pnpm, runtime, fetch, install, check.
    #[serde(default)]
    pub phases_ms: BTreeMap<String, u64>,
}

fn root() -> PathBuf {
    paths::mods_dir().join("builds")
}
/// Where a mod version's build lives.
pub fn path(bundle: &Bundle) -> PathBuf {
    root().join(&bundle.fingerprint)
}

fn input_archive(bundle: &Bundle, source: &str) -> Result<(Vec<u8>, String)> {
    let lock = bundle.lock().ok_or_else(|| error("mod_changed", "the recipe's lock is missing"))?;
    let entry = lock.sources.get(source).ok_or_else(|| error("mod_changed", format!("build: source {source} is not in the lock")))?;
    if entry.unavailable {
        return Err(error("unsupported_mod", format!("build: source {source} is not for this platform ({})", sources::this_platform())));
    }
    let file = entry.files.first().ok_or_else(|| error("mod_changed", format!("build: source {source} has no archive")))?;
    let key = hooks::source_key(Some(source), &file.path);
    let blob = lock.blobs.get(&key).ok_or_else(|| error("mod_changed", format!("build: {key} is not in mod-owned storage")))?;
    if Some(&blob.sha256) != entry.sha256.as_ref() {
        return Err(error("mod_changed", format!("build: {key} does not match its pinned SHA-256")));
    }
    Ok((sources::read_blob(&blob.sha256)?, blob.sha256.clone()))
}
/// A text input of the build (the lockfile, the package manifest): from the mod's files, or from
/// mod-owned storage when it is larger than a text file of the mod may be.
fn input_text(bundle: &Bundle, (source, file): &(String, String)) -> Result<String> {
    let key = hooks::source_key(Some(source), file);
    if let Some(text) = bundle.files.get(&key) {
        return Ok(text.clone());
    }
    let blob = bundle.lock().and_then(|l| l.blobs.get(&key).cloned())
        .ok_or_else(|| error("mod_changed", format!("build: {key} is missing from the mod's files")))?;
    if blob.bytes > 8 * 1024 * 1024 {
        return Err(error("invalid_mod", format!("build: {key} is larger than 8 MiB")));
    }
    String::from_utf8(sources::read_blob(&blob.sha256)?).map_err(|_| error("invalid_mod", format!("build: {key} is not UTF-8 text")))
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

// ---------------------------------------------------------------------------------------------
// Unpacking and measuring, with bounds.
// ---------------------------------------------------------------------------------------------

/// Unpacks a `.tar.gz` with one top-level folder into `dest`, dropping that folder. Plain files
/// and folders only: symbolic links are left out (and counted), and hard links, devices and paths
/// that escape are refused.
fn unpack(bytes: &[u8], dest: &Path, what: &str) -> Result<usize> {
    unpack_into(bytes, dest, what, true)
}
/// The same for a release archive whose members sit at its top (Overseer's pnpm).
pub(super) fn unpack_release(bytes: &[u8], dest: &Path, what: &str) -> Result<usize> {
    unpack_into(bytes, dest, what, false)
}
fn unpack_into(bytes: &[u8], dest: &Path, what: &str, strip: bool) -> Result<usize> {
    fs::create_dir(dest)?;
    fs::set_permissions(dest, fs::Permissions::from_mode(0o700))?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    let mut top: Option<String> = None;
    let (mut entries, mut total, mut links) = (0usize, 0u64, 0usize);
    let refuse = |why: String| -> anyhow::Error { error("invalid_mod", format!("build: {what}: {why}")) };
    for entry in archive.entries().map_err(|_| refuse("not a tar.gz archive".into()))? {
        let mut entry = entry.map_err(|_| refuse("not a readable tar.gz archive".into()))?;
        let name = entry.path().map_err(|_| refuse("an unreadable member name".into()))?.to_string_lossy().trim_start_matches("./").to_string();
        let name = name.trim_end_matches('/').to_string();
        if name.is_empty() {
            continue;
        }
        let (head, rest) = if !strip { (String::new(), name.clone()) } else {
            name.split_once('/').map(|(h, r)| (h.to_string(), r.to_string())).unwrap_or((name.clone(), String::new()))
        };
        match &top {
            _ if !strip => {}
            None => top = Some(head.clone()),
            Some(t) if *t != head => return Err(refuse("the archive must hold one top-level folder".into())),
            _ => {}
        }
        if rest.is_empty() {
            continue;
        }
        super::manifest::relative(&rest).map_err(|_| refuse(format!("member {rest} escapes the archive")))?;
        if Path::new(&rest).components().count() > MAX_DEPTH {
            return Err(refuse(format!("member {rest} is nested too deeply")));
        }
        entries += 1;
        if entries > MAX_ENTRIES {
            return Err(refuse("more than 100,000 members".into()));
        }
        let kind = entry.header().entry_type();
        let target = dest.join(&rest);
        if kind.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if kind.is_symlink() {
            links += 1;
            continue;
        }
        if kind == tar::EntryType::Link && !strip {
            // A release that stores a repeated file once (pnpm's licenses): a copy of a member
            // already unpacked, never a link to anything else.
            let to = entry.link_name().ok().flatten().map(|p| p.to_string_lossy().trim_start_matches("./").to_string())
                .ok_or_else(|| refuse(format!("member {rest} links to nothing")))?;
            super::manifest::relative(&to).map_err(|_| refuse(format!("member {rest} links outside the archive")))?;
            let source = dest.join(&to);
            if !fs::symlink_metadata(&source).is_ok_and(|m| m.is_file()) || fs::symlink_metadata(&target).is_ok() {
                return Err(refuse(format!("member {rest} links to {to}, which is not a file unpacked before it")));
            }
            fs::create_dir_all(target.parent().unwrap())?;
            total = total.saturating_add(fs::metadata(&source)?.len());
            if total > MAX_BYTES {
                return Err(refuse("larger than 1 GiB unpacked".into()));
            }
            fs::copy(&source, &target)?;
            continue;
        }
        if !kind.is_file() {
            return Err(refuse(format!("member {rest} is a hard link or special file")));
        }
        let size = entry.size();
        total = total.saturating_add(size);
        if total > MAX_BYTES {
            return Err(refuse("larger than 1 GiB unpacked".into()));
        }
        fs::create_dir_all(target.parent().unwrap())?;
        let exec = entry.header().mode().unwrap_or(0o644) & 0o111 != 0;
        let mut out = OpenOptions::new().write(true).create_new(true).mode(if exec { 0o700 } else { 0o600 })
            .custom_flags(libc::O_NOFOLLOW).open(&target).map_err(|_| refuse(format!("member {rest} appears twice")))?;
        let copied = std::io::copy(&mut entry.by_ref().take(size + 1), &mut out)?;
        if copied != size {
            return Err(refuse(format!("member {rest} changed size")));
        }
    }
    Ok(links)
}

/// Removes every symbolic link under `root` (npm's `.bin` command links), returning how many.
fn remove_links(root: &Path) -> Result<usize> {
    let mut removed = 0;
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut seen = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            bail!("build output is nested too deeply");
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            seen += 1;
            if seen > MAX_ENTRIES {
                bail!("build output has more than 100,000 entries");
            }
            let kind = entry.file_type()?;
            if kind.is_symlink() {
                fs::remove_file(entry.path())?;
                removed += 1;
            } else if kind.is_dir() {
                stack.push((entry.path(), depth + 1));
            }
        }
    }
    Ok(removed)
}

/// The identity of a build's output: every file's path, executable bit, size and BLAKE3, hashed
/// on several threads. With `normalize`, folders become 0700 and files 0700 or 0600 first. A link
/// or special file fails.
pub(super) fn identity(root: &Path, normalize: bool) -> Result<(String, usize, u64)> {
    let mut files: Vec<(String, PathBuf, bool)> = Vec::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut seen = 0usize;
    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            bail!("build output is nested too deeply");
        }
        for entry in fs::read_dir(&dir)? {
            let entry = entry?;
            let child = entry.path();
            seen += 1;
            if seen > MAX_ENTRIES {
                bail!("build output has more than 100,000 entries");
            }
            let meta = fs::symlink_metadata(&child)?;
            let relative = child.strip_prefix(root)?.to_string_lossy().into_owned();
            if meta.is_dir() {
                if normalize {
                    fs::set_permissions(&child, fs::Permissions::from_mode(0o700))?;
                }
                stack.push((child, depth + 1));
                continue;
            }
            if !meta.is_file() {
                bail!("build output holds a link or special file: {relative}");
            }
            let exec = meta.permissions().mode() & 0o100 != 0;
            if normalize {
                fs::set_permissions(&child, fs::Permissions::from_mode(if exec { 0o700 } else { 0o600 }))?;
            }
            files.push((relative, child, exec));
        }
    }
    let hash_file = |path: &Path| -> Result<(u64, String)> {
        let mut file = OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
        let mut hash = blake3::Hasher::new();
        let mut bytes = 0u64;
        let mut chunk = vec![0u8; 256 * 1024];
        loop {
            let n = file.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            bytes += n as u64;
            if bytes > MAX_BYTES {
                bail!("build output is larger than 1 GiB");
            }
            hash.update(&chunk[..n]);
        }
        Ok((bytes, hash.finalize().to_hex().to_string()))
    };
    let next = std::sync::atomic::AtomicUsize::new(0);
    let results: Mutex<Vec<Option<Result<(u64, String)>>>> = Mutex::new((0..files.len()).map(|_| None).collect());
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some((_, path, _)) = files.get(i) else { break };
                let one = hash_file(path);
                results.lock().unwrap_or_else(|e| e.into_inner())[i] = Some(one);
            });
        }
    });
    let mut rows: BTreeMap<String, (bool, u64, String)> = BTreeMap::new();
    let mut total = 0u64;
    for ((relative, _, exec), result) in files.into_iter().zip(results.into_inner().unwrap_or_else(|e| e.into_inner())) {
        let (bytes, hash) = result.ok_or_else(|| anyhow::anyhow!("a build file was not hashed"))??;
        total = total.saturating_add(bytes);
        if total > MAX_BYTES {
            bail!("build output is larger than 1 GiB");
        }
        rows.insert(relative, (exec, bytes, hash));
    }
    let encoded = serde_json::to_vec(&rows)?;
    Ok((blake3::hash(&encoded).to_hex().to_string(), rows.len(), total))
}

// ---------------------------------------------------------------------------------------------
// The sandbox.
// ---------------------------------------------------------------------------------------------

/// The system's own read-only folders a build or a program may need (the shell, the compilers
/// and SDK for native modules). Never the owner's home, caches, npm configuration or keychain.
fn system_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = ["/bin", "/sbin", "/usr/bin", "/usr/sbin", "/usr/lib", "/usr/libexec", "/usr/share", "/System/Library",
        "/Library/Apple/usr/libexec/oah", "/Library/Apple/usr/lib", "/private/etc/ssl/openssl.cnf",
        "/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"]
        .iter().filter_map(|p| fs::canonicalize(p).ok()).collect();
    roots.sort();
    roots.dedup();
    roots
}

fn base_env(runtime: &Path, scratch: &Path) -> Result<BTreeMap<String, String>> {
    let mut env = BTreeMap::new();
    for (key, dir) in [("HOME", "home"), ("TMPDIR", "tmp"), ("XDG_CACHE_HOME", "xdg-cache"), ("XDG_CONFIG_HOME", "xdg-config"),
        ("XDG_DATA_HOME", "xdg-data"), ("XDG_STATE_HOME", "xdg-state"), ("XDG_RUNTIME_DIR", "xdg-runtime"), ("npm_config_cache", "npm-cache")] {
        let path = scratch.join(dir);
        fs::create_dir_all(&path)?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
        env.insert(key.to_string(), path.to_string_lossy().into_owned());
    }
    // Empty npm configuration of its own: never the owner's ~/.npmrc or a global one.
    let (user_npmrc, global_npmrc) = (scratch.join("npmrc-user"), scratch.join("npmrc-global"));
    fs::write(&user_npmrc, b"")?;
    fs::write(&global_npmrc, b"")?;
    env.insert("PATH".into(), format!("{}:/usr/bin:/bin:/usr/sbin:/sbin", runtime.join("bin").display()));
    for (k, v) in [("npm_config_offline", "true"), ("npm_config_update_notifier", "false"), ("npm_config_audit", "false"),
        ("npm_config_fund", "false"), ("DO_NOT_TRACK", "1"), ("CI", "1"), ("NO_COLOR", "1"), ("PYTHONNOUSERSITE", "1"),
        ("GIT_CONFIG_NOSYSTEM", "1"), ("GIT_CONFIG_GLOBAL", "/dev/null"), ("GIT_TERMINAL_PROMPT", "0"), ("OPENSSL_CONF", "/dev/null")] {
        env.insert(k.into(), v.into());
    }
    env.insert("npm_config_userconfig".into(), user_npmrc.to_string_lossy().into_owned());
    env.insert("npm_config_globalconfig".into(), global_npmrc.to_string_lossy().into_owned());
    if runtime.join("include/node/node.h").is_file() {
        // Native modules build against the pinned runtime's own headers, never a download.
        env.insert("npm_config_nodedir".into(), runtime.to_string_lossy().into_owned());
    }
    for developer in ["/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"] {
        let sdk = Path::new(developer).join("SDKs/MacOSX.sdk");
        if sdk.is_dir() {
            env.insert("DEVELOPER_DIR".into(), developer.into());
            env.insert("SDKROOT".into(), sdk.to_string_lossy().into_owned());
            let python = Path::new(developer).join("usr/bin/python3");
            if python.is_file() {
                env.insert("PYTHON".into(), python.to_string_lossy().into_owned());
            }
            break;
        }
    }
    Ok(env)
}

fn sandbox_command(policy: &str, argv: &[String], cwd: &Path, env: &BTreeMap<String, String>) -> Command {
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.arg("-p").arg(policy).args(argv).current_dir(cwd).env_clear().envs(env).stdin(Stdio::null()).process_group(0);
    command
}
fn stop(child: &mut Child) {
    unsafe {
        libc::killpg(child.id() as i32, libc::SIGKILL);
    }
    let _ = child.wait();
}
fn tail(log: &Path) -> String {
    let text = fs::read(log).unwrap_or_default();
    let start = text.len().saturating_sub(2048);
    crate::redact::redact(String::from_utf8_lossy(&text[start..]).trim())
}

/// Runs one build command in the sandbox, its output to `log`, until it ends, the deadline passes
/// or the log grows past 1 MiB. Nothing it started outlives it.
fn run_build_command(policy: &str, argv: &[String], cwd: &Path, env: &BTreeMap<String, String>, deadline: Instant, log: &Path, what: &str) -> Result<()> {
    let out = OpenOptions::new().create(true).append(true).mode(0o600).open(log)?;
    let mut child = sandbox_command(policy, argv, cwd, env).stdout(out.try_clone()?).stderr(out).spawn()?;
    loop {
        if let Some(status) = child.try_wait()? {
            stop(&mut child);
            if status.success() {
                return Ok(());
            }
            return Err(error("build_failed", format!("build: {what} failed: {}", tail(log))));
        }
        if Instant::now() >= deadline {
            stop(&mut child);
            return Err(error("build_failed", format!("build: {what} ran past the build's time limit")));
        }
        if fs::metadata(log).map(|m| m.len()).unwrap_or(0) > MAX_LOG {
            stop(&mut child);
            return Err(error("build_failed", format!("build: {what} printed more than 1 MiB")));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

// ---------------------------------------------------------------------------------------------
// The build.
// ---------------------------------------------------------------------------------------------

/// One package of the lockfile: `name@version` with its integrity.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Locked {
    pub name: String,
    pub version: String,
    pub integrity: String,
}
impl Locked {
    /// Its tarball's path on an npm registry.
    fn tarball_path(&self) -> String {
        let base = self.name.rsplit('/').next().unwrap_or(&self.name);
        format!("{}/-/{base}-{}.tgz", self.name, self.version)
    }
}

fn package_name_ok(name: &str) -> bool {
    let plain = |s: &str| !s.is_empty() && s.len() <= 214 && !s.starts_with('.') && !s.starts_with('-')
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_' | b'.'));
    match name.strip_prefix('@').map(|r| r.split_once('/')) {
        Some(Some((scope, rest))) => plain(scope) && plain(rest),
        Some(None) => false,
        None => plain(name),
    }
}
fn version_ok(v: &str) -> bool {
    !v.is_empty() && v.len() <= 64 && v.as_bytes()[0].is_ascii_digit() && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+'))
}

/// Reads a pnpm lockfile (format 9) and admits it only if it is what a recipe may pin: one
/// importer that depends on exactly the recipe's package at its exact version, and packages that
/// each come from the registry by name, version and SHA-512 integrity. No tarball URL, git,
/// directory or link resolution, no patches, overrides or package extensions: anything else is
/// refused before anything is downloaded.
pub(crate) fn read_lock(text: &str, package: &Package) -> Result<Vec<Locked>> {
    let bad = |why: String| -> anyhow::Error { error("invalid_mod", format!("build: the pnpm lockfile {why}")) };
    if text.len() > 8 * 1024 * 1024 || text.contains('\r') || text.contains('\t') {
        return Err(bad("is not a plain pnpm lockfile".into()));
    }
    let mut lines = text.lines().peekable();
    let mut section = "";
    let mut packages: Vec<Locked> = Vec::new();
    let mut importer: Vec<String> = Vec::new();
    let mut seen_version = false;
    while let Some(line) = lines.next() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        if !line.starts_with(' ') {
            let (key, value) = line.split_once(':').ok_or_else(|| bad(format!("has an unreadable line {line:?}")))?;
            match (key, value.trim()) {
                ("lockfileVersion", "'9.0'") => seen_version = true,
                ("lockfileVersion", _) => return Err(bad("is not lockfile format 9.0".into())),
                ("settings" | "importers" | "packages" | "snapshots", "") => {}
                (k, _) => return Err(bad(format!("has a top-level {k} section, which a recipe may not use"))),
            }
            section = key;
            continue;
        }
        match section {
            "settings" => {
                let t = line.trim();
                if !["autoInstallPeers: true", "excludeLinksFromLockfile: false"].contains(&t) {
                    return Err(bad(format!("has the setting {t:?}, which a recipe may not use")));
                }
            }
            "importers" => importer.push(line.to_string()),
            "packages" if !line.starts_with("    ") => {
                let key = line.trim().trim_end_matches(':').trim_matches('\'');
                let (name, version) = key.rsplit_once('@').filter(|(n, _)| !n.is_empty()).ok_or_else(|| bad(format!("names a package {key:?} without a version")))?;
                if !package_name_ok(name) || !version_ok(version) {
                    return Err(bad(format!("names a package {key:?} that is not a registry package")));
                }
                let resolution = lines.next().unwrap_or("").trim();
                let integrity = resolution.strip_prefix("resolution: {integrity: ").and_then(|r| r.strip_suffix('}'))
                    .filter(|i| i.starts_with("sha512-") && !i.contains(',') && !i.contains(' '))
                    .ok_or_else(|| bad(format!("resolves {key} other than from the registry by SHA-512 integrity")))?;
                packages.push(Locked { name: name.into(), version: version.into(), integrity: integrity.into() });
            }
            "packages" => {
                let t = line.trim();
                if t.starts_with("resolution:") || t.starts_with("tarball:") || t.starts_with("patched:") {
                    return Err(bad("resolves a package twice".into()));
                }
            }
            "snapshots" => {
                let t = line.trim();
                if t.contains("link:") || t.contains("file:") || t.contains("patch_hash=") || t.starts_with("patched:") {
                    return Err(bad("links or patches a package".into()));
                }
            }
            _ => return Err(bad("is not a pnpm lockfile".into())),
        }
    }
    if !seen_version {
        return Err(bad("is not lockfile format 9.0".into()));
    }
    let want = vec!["  .:".to_string(), "    dependencies:".into(), format!("      {}:", yaml_key(&package.name)),
        format!("        specifier: {}", package.version), format!("        version: {}", package.version)];
    if importer != want {
        return Err(bad(format!("must have one importer that depends on exactly {}@{}", package.name, package.version)));
    }
    let own = packages.iter().find(|p| p.name == package.name && p.version == package.version)
        .ok_or_else(|| bad(format!("does not lock {}@{}", package.name, package.version)))?;
    if own.integrity != package.integrity {
        return Err(error("mod_changed", format!("build: the lockfile's integrity for {}@{} is not the recipe's; refused", package.name, package.version)));
    }
    if packages.len() > 4096 {
        return Err(bad("locks more than 4,096 packages".into()));
    }
    Ok(packages)
}
fn yaml_key(name: &str) -> String {
    if name.starts_with('@') { format!("'{name}'") } else { name.to_string() }
}

/// The recorded audit of the lock: `{"lock_sha256", "pnpm", "report"}`, where `report` is what
/// `pnpm audit --json` printed for exactly this lock. It must be of this lock and report no high
/// or critical advisory.
pub(crate) fn check_recorded_audit(text: &str, lock_text: &str) -> Result<Value> {
    let audit: Value = serde_json::from_str(text).map_err(|_| error("invalid_mod", "build: the recorded audit is not JSON"))?;
    if audit["lock_sha256"].as_str() != Some(&digest(lock_text.as_bytes())) {
        return Err(error("blocked_mod", "build: the recorded audit is not of this lockfile; audit the lock again"));
    }
    let v = &audit["report"]["metadata"]["vulnerabilities"];
    let (Some(high), Some(critical)) = (v["high"].as_u64(), v["critical"].as_u64()) else {
        return Err(error("invalid_mod", "build: the recorded audit is not a pnpm audit report"));
    };
    if high + critical > 0 {
        return Err(error("blocked_mod", format!("build: the recorded audit reports {high} high and {critical} critical advisories; refused")));
    }
    Ok(audit["report"]["metadata"].clone())
}

/// The registry's advisories for exactly the locked set, asked when the build runs (the same
/// request `pnpm audit` makes). Any high or critical advisory refuses the build, and so does an
/// answer Overseer cannot read: the gate fails closed.
pub(crate) fn check_advisories(locked: &[Locked]) -> Result<Value> {
    let mut body: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for p in locked {
        body.entry(&p.name).or_default().push(&p.version);
    }
    let answer = sources::post_json(ADVISORIES, &serde_json::to_value(&body)?)
        .map_err(|e| error("source_unavailable", format!("build: the registry's advisories could not be checked: {e}")))?;
    let map = answer.as_object().ok_or_else(|| error("source_unavailable", "build: the registry's advisories answer is not a map"))?;
    let (mut counts, mut blocking) = (BTreeMap::<String, u64>::new(), Vec::new());
    for (name, list) in map {
        for a in list.as_array().into_iter().flatten() {
            let severity = a["severity"].as_str().unwrap_or("unknown").to_ascii_lowercase();
            *counts.entry(severity.clone()).or_default() += 1;
            if severity == "high" || severity == "critical" || severity == "unknown" {
                let id = a["url"].as_str().or(a["id"].as_str().map(|_| "")).unwrap_or("");
                blocking.push(format!("{name} ({severity}{}{id})", if id.is_empty() { "" } else { ", " }));
            }
        }
    }
    if !blocking.is_empty() {
        blocking.truncate(8);
        return Err(error("blocked_mod", format!("build: the registry reports advisories for the locked packages: {}; refused", blocking.join("; "))));
    }
    Ok(json!({"checked_ms": now(), "packages": locked.len(), "severities": counts}))
}
const ADVISORIES: &str = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";

/// A loopback registry for one build: it serves only the tarballs Overseer downloaded and checked,
/// at their registry paths, to pnpm in the sandbox, which may reach nothing else.
struct Mirror {
    port: u16,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Mirror {
    fn start(files: BTreeMap<String, PathBuf>) -> Result<Mirror> {
        use std::{io::{BufRead, BufReader}, net::TcpListener, sync::{atomic::{AtomicBool, Ordering}, Arc}};
        let listener = TcpListener::bind("127.0.0.1:0")?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let thread = std::thread::spawn(move || {
            while !flag.load(Ordering::Relaxed) {
                let Ok((stream, _)) = listener.accept() else { std::thread::sleep(Duration::from_millis(5)); continue };
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                let files = files.clone();
                std::thread::spawn(move || {
                    let mut stream = stream;
                    let Ok(clone) = stream.try_clone() else { return };
                    let mut reader = BufReader::new(clone);
                    let mut start = String::new();
                    if reader.read_line(&mut start).is_err() { return; }
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" { break; }
                    }
                    let mut parts = start.split(' ');
                    let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
                    let path = target.split('?').next().unwrap_or("").trim_start_matches('/').replace("%2F", "/").replace("%2f", "/");
                    match files.get(&path).filter(|_| method == "GET").and_then(|f| fs::read(f).ok()) {
                        Some(bytes) => {
                            let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).as_bytes());
                            let _ = stream.write_all(&bytes);
                        }
                        None => { let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
                    }
                });
            }
        });
        Ok(Mirror { port, stop, thread: Some(thread) })
    }
}
impl Drop for Mirror {
    fn drop(&mut self) {
        self.stop.store(true, std::sync::atomic::Ordering::Relaxed);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// Builds a recipe's `[build]` into mod-owned storage, or checks the build that is already
/// there. A failure leaves nothing behind.
pub fn install(bundle: &Bundle) -> Result<Receipt> {
    let spec = spec(&bundle.manifest).ok_or_else(|| error("invalid_mod", "this mod has no build"))?;
    let _one = BUILDING.lock().unwrap_or_else(|e| e.into_inner());
    if path(bundle).exists() {
        return verify(bundle);
    }
    paths::ensure_private_dir(&root())?;
    // A stable staging folder, so that paths a build records come out the same each time.
    let stage = root().join(format!(".staging-{}", bundle.fingerprint));
    if fs::symlink_metadata(&stage).is_ok() {
        library::discard_with_bounds(&stage, MAX_ENTRIES * 2, MAX_DEPTH)?;
    }
    paths::ensure_private_dir(&stage)?;
    let built = build_in(bundle, &spec, &stage);
    match built {
        Ok((receipt, entries)) => {
            // The build was hashed once, in staging, between two identical reads of its metadata.
            // Renaming its folder changes no entry's metadata, so that record vouches for it here.
            fs::rename(&stage, path(bundle))?;
            let dir = path(bundle);
            if stat_tree(&dir)? != entries {
                let _ = library::discard_with_bounds(&dir, MAX_ENTRIES * 2, MAX_DEPTH);
                return Err(error("mod_changed", "the mod's build changed after it was built"));
            }
            let _check = CHECKING.lock().unwrap_or_else(|e| e.into_inner());
            record(&dir, Stats { tree_blake3: receipt.tree_blake3.clone(), verified_ms: now(), entries })?;
            Ok(receipt)
        }
        Err(e) => {
            let _ = library::discard_with_bounds(&stage, MAX_ENTRIES * 2, MAX_DEPTH);
            Err(e)
        }
    }
}

/// The project a build installs: Overseer writes it, so a recipe names only the package.
fn project_files(spec: &Spec) -> (String, String) {
    let manifest = json!({"name": "overseer-mod-build", "private": true, "dependencies": {spec.package.name.clone(): spec.package.version.clone()}});
    // pnpm's own settings for the build. The lock was resolved and audited when the recipe was
    // made; here pnpm only installs it, so its release-age check (which asks the registry for
    // metadata) is off, and only the listed packages may run install scripts: strictDepBuilds
    // refuses any other package that has one.
    let mut yaml = String::from("nodeLinker: hoisted\npackageImportMethod: copy\nstrictDepBuilds: true\nminimumReleaseAge: 0\n\
        verifyStoreIntegrity: true\nsideEffectsCache: false\nenablePrePostScripts: false\nautoInstallPeers: true\nexcludeLinksFromLockfile: false\n");
    if !spec.scripts.is_empty() || !spec.skip_scripts.is_empty() {
        yaml.push_str("allowBuilds:\n");
        for (list, allowed) in [(&spec.scripts, true), (&spec.skip_scripts, false)] {
            for name in list {
                yaml.push_str(&format!("  '{name}': {allowed}\n"));
            }
        }
    }
    (format!("{}\n", serde_json::to_string_pretty(&manifest).unwrap_or_default()), yaml)
}

fn build_in(bundle: &Bundle, spec: &Spec, stage: &Path) -> Result<(Receipt, BTreeMap<String, Meta>)> {
    let started = Instant::now();
    let mut phases = BTreeMap::new();
    let mut lap = Instant::now();
    let mut mark = |name: &str, phases: &mut BTreeMap<String, u64>| { phases.insert(name.to_string(), lap.elapsed().as_millis() as u64); lap = Instant::now(); };
    let (stage_raw, stage) = (stage.to_path_buf(), fs::canonicalize(stage)?);
    let lock_text = input_text(bundle, &spec.lock)?;
    let audit_text = input_text(bundle, &spec.audit)?;
    let locked = read_lock(&lock_text, &spec.package)?;
    // The security gate, twice: the audit recorded with the lock, and the registry's advisories
    // for the same exact set now. Either one reporting a high or critical advisory refuses it.
    check_recorded_audit(&audit_text, &lock_text)?;
    let advisories = check_advisories(&locked)?;
    mark("advisories", &mut phases);
    let pnpm = super::pnpm::ensure()?;
    mark("pnpm", &mut phases);

    let runtime = stage.join("runtime");
    let package = stage.join("package");
    let (node_sha256, mut links) = runtime_from_cache(bundle, &spec.node, &runtime)?;
    if !runtime.join("bin/node").is_file() {
        return Err(error("invalid_mod", format!("build: source {} holds no bin/node", spec.node)));
    }
    paths::ensure_private_dir(&package)?;
    mark("runtime", &mut phases);
    let (manifest_text, workspace_text) = project_files(spec);
    let deadline = Instant::now() + build_deadline();
    pnpm_install(&PnpmProject { stage: &stage, runtime: &runtime, manifest: &manifest_text, workspace: &workspace_text,
        lock: &lock_text, locked: &locked, deadline }, &pnpm, &mut |name| mark(name, &mut phases))?;
    library::discard_with_bounds(&stage_raw.join("scratch"), MAX_ENTRIES * 2, MAX_DEPTH)?;
    // pnpm's own bookkeeping (store path, times) is not part of the build and would make it
    // differ from one Overseer to another.
    let modules = package.join("node_modules");
    for file in [".modules.yaml", ".pnpm-workspace-state-v1.json"] {
        let _ = fs::remove_file(modules.join(file));
    }
    if fs::symlink_metadata(modules.join(".pnpm")).is_ok() {
        library::discard_with_bounds(&stage_raw.join("package/node_modules/.pnpm"), MAX_ENTRIES * 2, MAX_DEPTH)?;
    }
    links += remove_links(&stage)?;
    // Normalize modes first (so the metadata below is final), then hash once between two reads.
    identity_normalize(&stage)?;
    let before = stat_tree(&stage)?;
    let (tree_blake3, entries, bytes) = identity_of(&stage, false)?;
    if stat_tree(&stage)? != before {
        return Err(error("build_failed", "build: the build changed while it was checked"));
    }
    mark("check", &mut phases);
    let receipt = Receipt {
        build: 3, kind: "pnpm".into(), mod_fingerprint: bundle.fingerprint.clone(), node_sha256,
        package: format!("{}@{}", spec.package.name, spec.package.version), package_integrity: spec.package.integrity.clone(),
        lock_sha256: digest(lock_text.as_bytes()), audit_sha256: digest(audit_text.as_bytes()),
        pnpm: pnpm.version.clone(), pnpm_sha256: pnpm.binary_sha256.clone(),
        scripts: spec.scripts.clone(), downloads: locked.len(), advisories, tree_blake3, entries, bytes, links_removed: links, built_ms: now(),
        duration_ms: started.elapsed().as_millis() as u64, phases_ms: phases,
    };
    let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(stage.join(RECEIPT))?;
    file.write_all(&serde_json::to_vec_pretty(&receipt)?)?;
    file.sync_all()?;
    Ok((receipt, before))
}

/// One pnpm project to install: Overseer writes its package.json, pnpm-workspace.yaml and lock
/// into `<stage>/package`, uses `<stage>/scratch` for the run, and reads `runtime` (a Node release,
/// or an empty folder when nothing needs Node).
pub(crate) struct PnpmProject<'a> {
    pub stage: &'a Path,
    pub runtime: &'a Path,
    pub manifest: &'a str,
    pub workspace: &'a str,
    pub lock: &'a str,
    pub locked: &'a [Locked],
    pub deadline: Instant,
}

/// Overseer's pinned fetch and install of a locked project: every locked tarball from the
/// registry (or mod-owned storage), checked against its integrity, served to Overseer's own pnpm
/// from a loopback mirror, then `pnpm install --offline --frozen-lockfile` in the sandbox, then
/// pnpm's own `pnpm store prune` on Overseer's store. Used by recipe builds and by the pinned
/// agent tools (`harness_pins`).
pub(crate) fn pnpm_install(p: &PnpmProject, pnpm: &super::pnpm::Installed, mark: &mut dyn FnMut(&str)) -> Result<()> {
    let (stage, runtime) = (p.stage, p.runtime);
    let (package, scratch) = (stage.join("package"), stage.join("scratch"));
    paths::ensure_private_dir(&package)?;
    fs::write(package.join("package.json"), p.manifest)?;
    fs::write(package.join("pnpm-workspace.yaml"), p.workspace)?;
    fs::write(package.join("pnpm-lock.yaml"), p.lock)?;
    paths::ensure_private_dir(&scratch)?;

    // Overseer's own pinned fetch: each tarball from the registry, checked against the lockfile.
    // A tarball already kept in mod-owned storage (`build-inputs/packages`, named by its integrity)
    // is checked against the lockfile again as it is read, and downloaded only if it does not match.
    let packages = inputs_root().join("packages");
    paths::ensure_private_dir(&packages)?;
    let mut served = BTreeMap::new();
    let mut total = 0u64;
    for p in p.locked.iter() {
        let url = format!("https://registry.npmjs.org/{}", p.tarball_path());
        let file = packages.join(package_archive(&p.integrity));
        let kept = fs::read(&file).ok().filter(|b| npm::integrity_matches(&p.integrity, b).unwrap_or(false));
        let bytes = match kept {
            Some(b) => b,
            None => {
                let bytes = sources::download(&url).map_err(|e| sources::unavailable("build", e))?;
                if !npm::integrity_matches(&p.integrity, &bytes)? {
                    return Err(error("mod_changed", format!("build: {url} does not match its integrity in the lockfile; refused")));
                }
                let tmp = packages.join(format!(".{}.tmp", uuid::Uuid::new_v4().simple()));
                fs::write(&tmp, &bytes)?;
                fs::rename(&tmp, &file)?;
                bytes
            }
        };
        total += bytes.len() as u64;
        if total > MAX_DOWNLOADS {
            return Err(error("invalid_mod", "build: the lockfile's packages are larger than 1 GiB"));
        }
        // The mirror serves a private copy, so nothing can change what was just checked.
        let copy = scratch.join(format!("pkg-{}.tgz", served.len()));
        fs::write(&copy, &bytes)?;
        served.insert(p.tarball_path(), copy);
    }
    mark("downloads");

    // pnpm in the sandbox: reads the runtime, Overseer's pnpm and the system's files; writes only
    // the package folder, its scratch and Overseer's pnpm store and cache.
    let (store, cache) = (fs::canonicalize(super::pnpm::store())?, fs::canonicalize(super::pnpm::cache())?);
    let pnpm_dir = fs::canonicalize(&pnpm.dir)?;
    let mut roots = system_roots();
    roots.push(runtime.to_path_buf());
    roots.push(pnpm_dir.clone());
    roots.push(store.clone());
    roots.push(cache.clone());
    let mut env = base_env(&runtime, &scratch)?;
    // node-gyp for native install scripts comes with Overseer's pnpm, never from the computer.
    env.insert("PATH".into(), format!("{}:{}:/usr/bin:/bin:/usr/sbin:/sbin", runtime.join("bin").display(), pnpm_dir.join("dist/node-gyp-bin").display()));
    let host = snapshot::Runtime { roots, env: env.clone(), program: pnpm_dir.join("pnpm"), program_sha256: None };
    let base = snapshot::policy(&package, &scratch, &host)?;
    let writes = format!("(allow file-write* (subpath {}) (subpath {}))\n", sandbox_quote(&store)?, sandbox_quote(&cache)?);
    let deadline = p.deadline;
    let log = scratch.join("build.log");
    let mirror = Mirror::start(served)?;
    let registry = format!("http://127.0.0.1:{}/", mirror.port);
    let argv = |args: &[&str]| -> Vec<String> {
        [pnpm_dir.join("pnpm").to_string_lossy().into_owned()].into_iter().chain(args.iter().map(|a| a.to_string()))
            .chain(["--store-dir".into(), store.to_string_lossy().into_owned(), "--cache-dir".into(), cache.to_string_lossy().into_owned(),
                "--registry".into(), registry.clone(), "--reporter".into(), "append-only".into()]).collect()
    };
    let _store = super::pnpm::STORE.lock().unwrap_or_else(|e| e.into_inner());
    // First the store, from the loopback mirror only; then the install, with no network at all.
    let fetch_policy = format!("{base}{writes}(allow network-outbound (remote ip \"localhost:{}\"))\n", mirror.port);
    let fetched = run_build_command(&fetch_policy, &argv(&["fetch", "--frozen-lockfile", "--prod"]), &package, &env, deadline, &log, "pnpm fetch");
    drop(mirror);
    mark("fetch");
    let installed = fetched.is_ok().then(|| run_build_command(&format!("{base}{writes}"), &argv(&["install", "--offline", "--frozen-lockfile", "--prod"]), &package, &env, deadline, &log, "pnpm install"));
    if matches!(installed, Some(Ok(()))) {
        mark("install");
    }
    // pnpm's own trim of the store, after every install that reached it: the packages no project
    // uses any more (earlier builds and tool installs keep their own copies) are removed. A prune
    // that fails leaves the store as it was and does not fail the install.
    let prune = [pnpm_dir.join("pnpm").to_string_lossy().into_owned(), "store".into(), "prune".into(),
        "--store-dir".into(), store.to_string_lossy().into_owned(), "--reporter".into(), "append-only".into()];
    if let Err(e) = run_build_command(&format!("{base}{writes}"), &prune, &package, &env, Instant::now() + PRUNE_DEADLINE, &scratch.join("prune.log"), "pnpm store prune") {
        crate::log(&format!("mods: Overseer's pnpm store was not pruned: {e}"));
    }
    mark("prune");
    fetched?;
    if let Some(Err(e)) = installed {
        let text = fs::read_to_string(&log).unwrap_or_default();
        if let Some(rest) = text.split("Ignored build scripts: ").nth(1) {
            let names = rest.lines().next().unwrap_or("").trim();
            return Err(error("blocked_mod", format!(
                "build: {names} has an install script that [build] does not list; name it in scripts to run it or in skip_scripts to leave it out")));
        }
        if text.contains("ERR_PNPM_EXECUTOR_LIFECYCLE_SCRIPT_FAILED") || text.contains("install: Failed") {
            return Err(error("build_failed", format!("build: the listed install scripts failed: {}", tail(&log))));
        }
        return Err(e);
    }
    Ok(())
}

pub(crate) fn package_archive(integrity: &str) -> String {
    format!("{}.tgz", blake3::hash(integrity.as_bytes()).to_hex())
}

fn inputs_root() -> PathBuf {
    paths::mods_dir().join("build-inputs")
}
/// The build's runtime: its pinned archive is unpacked and checked once into mod-owned storage
/// (`mods/build-inputs/runtime-<SHA-256>`), and each build clones that folder while its metadata
/// is still what the full check recorded; anything else unpacks the checked archive again.
fn runtime_from_cache(bundle: &Bundle, source: &str, dest: &Path) -> Result<(String, usize)> {
    let lock = bundle.lock().ok_or_else(|| error("mod_changed", "the recipe's lock is missing"))?;
    let sha = lock.sources.get(source).and_then(|e| e.sha256.clone())
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| error("mod_changed", format!("build: source {source} has no pinned SHA-256")))?;
    paths::ensure_private_dir(&inputs_root())?;
    let dir = inputs_root().join(format!("runtime-{sha}"));
    let record_path = inputs_root().join(format!("runtime-{sha}.json"));
    let record: Option<Vouched> = fs::read(&record_path).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let record = match record.filter(|r| dir.is_dir() && still(&dir, r)) {
        Some(r) => r,
        None => {
            let _ = fs::remove_file(&record_path);
            if fs::symlink_metadata(&dir).is_ok() {
                library::discard_with_bounds(&dir, MAX_ENTRIES * 2, MAX_DEPTH)?;
            }
            let (archive, checked) = input_archive(bundle, source)?;
            if checked != sha {
                return Err(error("mod_changed", format!("build: source {source} does not match its pinned SHA-256")));
            }
            let staging = inputs_root().join(format!(".staging-runtime-{sha}"));
            if fs::symlink_metadata(&staging).is_ok() {
                library::discard_with_bounds(&staging, MAX_ENTRIES * 2, MAX_DEPTH)?;
            }
            let unpacked = unpack(&archive, &staging, &format!("source {source}")).and_then(|links| {
                identity(&staging, true)?;
                Ok(links)
            });
            let links = match unpacked {
                Ok(l) => l,
                Err(e) => {
                    let _ = library::discard_with_bounds(&staging, MAX_ENTRIES * 2, MAX_DEPTH);
                    return Err(e);
                }
            };
            fs::rename(&staging, &dir)?;
            let r = vouch(&dir, links)?;
            fs::write(&record_path, serde_json::to_vec(&r)?)?;
            r
        }
    };
    clone_tree(&dir, dest)?;
    Ok((sha, record.links))
}
/// A copy of `from` at `to`: an APFS clone (no bytes copied) where the volume allows it, else a
/// plain copy of its folders and files.
fn clone_tree(from: &Path, to: &Path) -> Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let (a, b) = (CString::new(from.as_os_str().as_bytes())?, CString::new(to.as_os_str().as_bytes())?);
    if unsafe { libc::clonefile(a.as_ptr(), b.as_ptr(), 0x0001 /* CLONE_NOFOLLOW */) } == 0 {
        return Ok(());
    }
    fs::create_dir(to)?;
    let mut stack = vec![(from.to_path_buf(), to.to_path_buf())];
    while let Some((src, dst)) = stack.pop() {
        for entry in fs::read_dir(&src)? {
            let entry = entry?;
            let (s2, d2) = (entry.path(), dst.join(entry.file_name()));
            let kind = entry.file_type()?;
            if kind.is_dir() {
                fs::create_dir(&d2)?;
                stack.push((s2, d2));
            } else if kind.is_file() {
                fs::copy(&s2, &d2)?;
            } else {
                bail!("{} holds a link or special file", from.display());
            }
        }
    }
    Ok(())
}
/// Removes unpacked runtimes no installed build uses.
fn sweep_inputs(installed: &[Bundle], repairs: &BTreeSet<String>) -> Result<()> {
    let Ok(dir) = fs::read_dir(inputs_root()) else { return Ok(()) };
    let used: BTreeSet<String> = installed.iter().filter_map(|b| {
        let spec = spec(&b.manifest)?;
        b.lock()?.sources.get(&spec.node)?.sha256.clone()
    }).collect();
    for entry in dir {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "packages" && entry.file_type()?.is_dir() {
            if !used.is_empty() {
                continue;
            }
            if !repairs.is_empty() {
                // The last mod is gone. Only its tarballs can be discarded.
                for file in fs::read_dir(entry.path())? {
                    let file = file?;
                    let name = file.file_name();
                    if name.as_encoded_bytes().ends_with(b".tgz") && !repairs.contains(name.to_string_lossy().as_ref()) {
                        library::discard_with_bounds(&file.path(), MAX_ENTRIES * 2, MAX_DEPTH)?;
                    }
                }
                continue;
            }
        }
        let sha = name.trim_start_matches(".staging-").trim_start_matches("runtime-").trim_end_matches(".json").to_string();
        if !used.contains(&sha) || name.starts_with(".staging-") {
            if entry.file_type()?.is_dir() {
                library::discard_with_bounds(&entry.path(), MAX_ENTRIES * 2, MAX_DEPTH)?;
            } else {
                fs::remove_file(entry.path())?;
            }
        }
    }
    Ok(())
}

/// Gives every folder of the build 0700 and every file 0700 or 0600, before it is hashed.
fn identity_normalize(stage: &Path) -> Result<()> {
    let mut stack: Vec<PathBuf> = ["runtime", "package"].iter().map(|p| stage.join(p)).collect();
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir)? {
            let child = entry?.path();
            let meta = fs::symlink_metadata(&child)?;
            if meta.is_dir() {
                fs::set_permissions(&child, fs::Permissions::from_mode(0o700))?;
                stack.push(child);
            } else if meta.is_file() {
                let exec = meta.permissions().mode() & 0o100 != 0;
                fs::set_permissions(&child, fs::Permissions::from_mode(if exec { 0o700 } else { 0o600 }))?;
            }
        }
    }
    Ok(())
}

fn sandbox_quote(path: &Path) -> Result<String> {
    let text = path.to_str().filter(|s| !s.chars().any(char::is_control)).ok_or_else(|| anyhow::anyhow!("unsupported sandbox path"))?;
    Ok(format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\"")))
}

/// The identity of the two folders a build keeps, `runtime` and `package`.
fn identity_of(stage: &Path, normalize: bool) -> Result<(String, usize, u64)> {
    let mut rows = Vec::new();
    let (mut entries, mut bytes) = (0, 0);
    for part in ["runtime", "package"] {
        let (sha, n, b) = identity(&stage.join(part), normalize)?;
        rows.push((part, sha));
        entries += n;
        bytes += b;
    }
    Ok((blake3::hash(&serde_json::to_vec(&rows)?).to_hex().to_string(), entries, bytes))
}

/// What the mod list shows of a version's build, read from its receipt (not a check).
pub fn summary(bundle: &Bundle) -> Option<Value> {
    bundle.manifest.build.as_ref()?;
    let r: Receipt = serde_json::from_slice(&fs::read(path(bundle).join(RECEIPT)).ok()?).ok()?;
    Some(json!({"kind": r.kind, "package": r.package, "pnpm": r.pnpm, "downloads": r.downloads, "scripts": r.scripts,
        "built_ms": r.built_ms, "duration_ms": r.duration_ms, "phases_ms": r.phases_ms, "bytes": r.bytes, "entries": r.entries, "advisories": r.advisories}))
}

/// Checks a build against its receipt and the installed mod: the same inputs and, file by file,
/// the same output. This is the full check, run after a build and on every install; it records
/// the files' metadata so that a turn can check the build without hashing it (`check`).
pub fn verify(bundle: &Bundle) -> Result<Receipt> {
    let receipt = receipt_for(bundle)?;
    let _one = CHECKING.lock().unwrap_or_else(|e| e.into_inner());
    rehash(&path(bundle), &receipt)?;
    Ok(receipt)
}

/// The check before each turn uses the build: the receipt still matches the installed mod, and
/// every file's metadata still matches what the last full check recorded. Anything that differs,
/// or a missing record, means a full rehash; a full rehash is also due every `REHASH_TURNS`
/// checks and every `REHASH_MS`, so a change the metadata does not show is still caught.
pub fn check(bundle: &Bundle) -> Result<Receipt> {
    let receipt = receipt_for(bundle)?;
    current(&path(bundle), &receipt, Cadence::default())?;
    Ok(receipt)
}

/// The receipt, checked against the installed mod's pinned inputs (no output is read).
fn receipt_for(bundle: &Bundle) -> Result<Receipt> {
    let spec = spec(&bundle.manifest).ok_or_else(|| error("invalid_mod", "this mod has no build"))?;
    let dir = path(bundle);
    let receipt: Receipt = serde_json::from_slice(&fs::read(dir.join(RECEIPT)).map_err(|_| error("mod_changed", "the mod's build is missing; install it again"))?)
        .map_err(|_| error("mod_changed", "the mod's build receipt is unreadable"))?;
    let lock = bundle.lock().unwrap_or_default();
    let pinned = |source: &str| lock.sources.get(source).and_then(|s| s.sha256.clone()).unwrap_or_default();
    if receipt.build != 3 || receipt.mod_fingerprint != bundle.fingerprint || receipt.node_sha256 != pinned(&spec.node)
        || receipt.package != format!("{}@{}", spec.package.name, spec.package.version) || receipt.package_integrity != spec.package.integrity
        || receipt.lock_sha256 != digest(input_text(bundle, &spec.lock)?.as_bytes())
        || receipt.audit_sha256 != digest(input_text(bundle, &spec.audit)?.as_bytes())
    {
        return Err(error("mod_changed", "the mod's build does not match the installed mod"));
    }
    Ok(receipt)
}

// ---------------------------------------------------------------------------------------------
// The per-turn check: file metadata, with a full rehash when anything differs or one is due.
// ---------------------------------------------------------------------------------------------

/// The record of a build's file metadata, kept beside it (outside `runtime` and `package`, so
/// it is not part of the tree it describes).
const STATS: &str = "stats.json";
/// A full rehash at least every this many checks of one build in one daemon...
const REHASH_TURNS: u32 = 200;
/// ...and at least once a day, across restarts.
const REHASH_MS: i64 = 24 * 60 * 60 * 1000;
static CHECKING: Mutex<()> = Mutex::new(());
/// The records this daemon has made or read, by build folder, with the checks since the last
/// full rehash. Once held in memory, a record is not read from disk again, so changing
/// `stats.json` while the daemon runs changes nothing.
static SEEN: Mutex<BTreeMap<PathBuf, (Stats, u32)>> = Mutex::new(BTreeMap::new());

/// One entry's metadata: mode (with its kind), device, inode, size, and the modification and
/// status change times in nanoseconds. The status change time (ctime) moves on every write and
/// every `chmod` or `utimes`, and no ordinary program can set it back, so a file changed and
/// then given its old mtime still differs here.
type Meta = (u32, u64, u64, u64, i128, i128);

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Stats {
    /// The receipt's tree this record vouches for.
    tree_blake3: String,
    /// When the last full rehash passed.
    verified_ms: i64,
    entries: BTreeMap<String, Meta>,
}

#[derive(Clone, Copy, Debug)]
struct Cadence {
    turns: u32,
    max_age_ms: i64,
}
impl Default for Cadence {
    fn default() -> Self {
        Cadence { turns: REHASH_TURNS, max_age_ms: REHASH_MS }
    }
}

/// How a check passed.
#[derive(Debug, PartialEq)]
enum Checked {
    Metadata,
    Rehashed,
}

fn meta_of(m: &fs::Metadata) -> Meta {
    use std::os::unix::fs::MetadataExt;
    (m.mode() as u32, m.dev() as u64, m.ino(), m.size(), m.mtime() as i128 * 1_000_000_000 + m.mtime_nsec() as i128,
        m.ctime() as i128 * 1_000_000_000 + m.ctime_nsec() as i128)
}
/// Every entry under `dir` (or under its `parts` only), by `lstat` alone, keyed by its path
/// relative to `dir`. A link or special file fails, as it does in `identity`.
pub(super) fn stat_all(dir: &Path, parts: &[&str]) -> Result<BTreeMap<String, Meta>> {
    let mut rows = BTreeMap::new();
    let mut stack = Vec::new();
    if parts.is_empty() {
        stack.push((dir.to_path_buf(), 0usize));
    }
    for part in parts {
        let top = dir.join(part);
        let m = fs::symlink_metadata(&top)?;
        if !m.is_dir() {
            bail!("build folder {part} is not a folder");
        }
        rows.insert(part.to_string(), meta_of(&m));
        stack.push((top, 0usize));
    }
    while let Some((folder, depth)) = stack.pop() {
        if depth > MAX_DEPTH {
            bail!("build output is nested too deeply");
        }
        for entry in fs::read_dir(&folder)? {
            let child = entry?.path();
            if rows.len() > MAX_ENTRIES {
                bail!("build output has more than 100,000 entries");
            }
            let m = fs::symlink_metadata(&child)?;
            let relative = child.strip_prefix(dir)?.to_string_lossy().into_owned();
            if m.is_dir() {
                stack.push((child, depth + 1));
            } else if !m.is_file() {
                bail!("build output holds a link or special file: {relative}");
            }
            rows.insert(relative, meta_of(&m));
        }
    }
    Ok(rows)
}
/// Every entry under the build's `runtime` and `package` folders.
fn stat_tree(dir: &Path) -> Result<BTreeMap<String, Meta>> {
    stat_all(dir, &["runtime", "package"])
}

/// A folder Overseer unpacked once and checked in full (a runtime, its pnpm): its identity and
/// every entry's metadata, so a later use trusts it only while no entry has changed.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct Vouched {
    pub identity: String,
    pub entries: BTreeMap<String, Meta>,
    #[serde(default)]
    pub links: usize,
}
/// Hashes `dir` and records its metadata, which must not change while it is hashed.
pub(super) fn vouch(dir: &Path, links: usize) -> Result<Vouched> {
    let before = stat_all(dir, &[])?;
    let (identity, _, _) = identity(dir, false)?;
    if stat_all(dir, &[])? != before {
        bail!("{} changed while it was checked", dir.display());
    }
    Ok(Vouched { identity, entries: before, links })
}
/// Whether `dir` is still exactly what `record` vouched for, by metadata alone.
pub(super) fn still(dir: &Path, record: &Vouched) -> bool {
    stat_all(dir, &[]).ok().as_ref() == Some(&record.entries)
}

/// A prebuilt package is pinned by the publisher archive and its unpacked tree.
/// Only cache a successful full verification in memory. A receipt on disk cannot
/// assert that changed helpers, libraries or permissions have already passed.
pub(crate) fn verify_package(dir: &Path, expected: &str) -> Result<()> {
    static VERIFIED: Mutex<BTreeMap<String, Vouched>> = Mutex::new(BTreeMap::new());
    let mut verified = VERIFIED.lock().unwrap_or_else(|e| e.into_inner());
    if verified.get(expected).is_some_and(|record| still(dir, record)) {
        return Ok(());
    }
    let record = vouch(dir, 0)?;
    if record.identity != expected {
        return Err(error("mod_changed", "the installed package does not match its pinned files"));
    }
    verified.insert(expected.into(), record);
    Ok(())
}

/// Hashes the whole build against its receipt and records its metadata. The metadata is read
/// before and after hashing and must not change in between, so the record never vouches for a
/// file that changed while it was being read.
fn rehash(dir: &Path, receipt: &Receipt) -> Result<Stats> {
    // Until this rehash passes, no record vouches for the build.
    SEEN.lock().unwrap_or_else(|e| e.into_inner()).remove(dir);
    let _ = fs::remove_file(dir.join(STATS));
    let before = stat_tree(dir)?;
    let (tree, entries, bytes) = identity_of(dir, false)?;
    if tree != receipt.tree_blake3 || entries != receipt.entries || bytes != receipt.bytes {
        return Err(error("mod_changed", "the mod's build changed after it was built"));
    }
    if stat_tree(dir)? != before {
        return Err(error("mod_changed", "the mod's build changed while it was checked"));
    }
    record(dir, Stats { tree_blake3: receipt.tree_blake3.clone(), verified_ms: now(), entries: before })
}
/// Keeps a passed full check's record of the build's metadata, on disk and in memory.
fn record(dir: &Path, stats: Stats) -> Result<Stats> {
    let tmp = dir.join(format!(".{STATS}.{}", uuid::Uuid::new_v4().simple()));
    let written = (|| -> Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
        file.write_all(&serde_json::to_vec(&stats)?)?;
        file.sync_all()?;
        fs::rename(&tmp, dir.join(STATS))?;
        Ok(())
    })();
    if written.is_err() {
        // The build is good and the record is held in memory; only a restart rehashes again.
        let _ = fs::remove_file(&tmp);
    }
    SEEN.lock().unwrap_or_else(|e| e.into_inner()).insert(dir.to_path_buf(), (stats.clone(), 0));
    Ok(stats)
}

/// The per-turn check of a build folder against its (already input-checked) receipt. Anything
/// uncertain (no record, an unreadable record, a record for another tree, an error reading the
/// metadata) falls through to the full rehash, and a failed rehash fails the check.
fn current(dir: &Path, receipt: &Receipt, cadence: Cadence) -> Result<Checked> {
    let _one = CHECKING.lock().unwrap_or_else(|e| e.into_inner());
    let held = SEEN.lock().unwrap_or_else(|e| e.into_inner()).get(dir).cloned();
    let held = held.or_else(|| {
        let stats: Stats = serde_json::from_slice(&fs::read(dir.join(STATS)).ok()?).ok()?;
        SEEN.lock().unwrap_or_else(|e| e.into_inner()).insert(dir.to_path_buf(), (stats.clone(), 0));
        Some((stats, 0))
    });
    let fresh = held.filter(|(stats, turns)| {
        let age = now() - stats.verified_ms;
        stats.tree_blake3 == receipt.tree_blake3 && *turns < cadence.turns && (0..cadence.max_age_ms).contains(&age)
    });
    if let Some((stats, _)) = fresh {
        if stat_tree(dir).ok().as_ref() == Some(&stats.entries) {
            if let Some((_, turns)) = SEEN.lock().unwrap_or_else(|e| e.into_inner()).get_mut(dir) {
                *turns += 1;
            }
            return Ok(Checked::Metadata);
        }
    }
    rehash(dir, receipt)?;
    Ok(Checked::Rehashed)
}

pub fn remove(fingerprint: &str) -> Result<()> {
    library::discard_with_bounds(&root().join(fingerprint), MAX_ENTRIES * 2, MAX_DEPTH)
}
/// At start: builds no installed version names, and staging an interrupted build left.
pub fn sweep(installed: &[Bundle]) -> Result<()> {
    sweep_pnpm(installed)?;
    let Ok(dir) = fs::read_dir(root()) else { return Ok(()) };
    for entry in dir {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !installed.iter().any(|b| b.manifest.build.is_some() && b.fingerprint == name) {
            library::discard_with_bounds(&entry.path(), MAX_ENTRIES * 2, MAX_DEPTH)?;
        }
    }
    Ok(())
}
/// Remove pnpm only when neither a harness nor a mod build needs it.
pub fn sweep_pnpm(installed: &[Bundle]) -> Result<()> {
    let repairs = crate::harness_pins::repair_archives();
    sweep_inputs(installed, &repairs)?;
    super::pnpm::sweep(!repairs.is_empty() || installed.iter().any(|b| b.manifest.build.is_some()))
}

// ---------------------------------------------------------------------------------------------
// The turn program: `run` at `turn` with `output = "text"`.
// ---------------------------------------------------------------------------------------------

/// The mod's step that adds a program's text to each turn, if it has one.
pub fn text_step(bundle: &Bundle) -> Option<hooks::Step> {
    if bundle.manifest.schema_version != 3 {
        return None;
    }
    let set = hooks::steps(bundle.manifest.hooks.as_ref()?).ok()?;
    set.get("turn")?.iter().find(|s| s.action == "run" && s.output.as_deref() == Some("text")).cloned()
}

fn workspace_grant(bundle: &Bundle) -> bool {
    bundle.manifest.permissions.as_ref().and_then(|p| p.workspace.as_deref()) == Some("snapshot")
}

#[derive(Deserialize)]
struct Reply {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    sources: Vec<Value>,
    /// Why the program adds nothing this turn, in its own words: a short snake_case reason.
    #[serde(default)]
    bypass: Option<String>,
}

/// Runs a recipe's turn program for this turn and returns the text it adds, or why it sat out.
/// A failure never blocks the turn.
pub(crate) fn run_text(workspace: &Path, revision: &str, message: &str, bundle: &Bundle) -> ContextResult {
    let attempted = (|| -> Result<ContextResult> {
        let step = text_step(bundle).ok_or_else(|| error("invalid_mod", "this mod adds no program text"))?;
        let installed = paths::mods_dir().join("versions").join(&bundle.manifest.id).join(&bundle.fingerprint);
        let lock = bundle.lock().unwrap_or_default();
        let build = if bundle.manifest.build.is_some() { check(bundle)?; Some(fs::canonicalize(path(bundle))?) } else { None };
        let inputs = inputs(&bundle.manifest);
        let spec = spec(&bundle.manifest);
        // A file of a build input lives in the build: the runtime or the package.
        let locate = |source: Option<&str>, file: &str| -> Result<PathBuf> {
            super::manifest::relative(file)?;
            match (source, &build, &spec) {
                (Some(s), Some(b), Some(spec)) if inputs.contains(s) && s == spec.node => Ok(b.join("runtime").join(file)),
                _ => {
                    let key = hooks::source_key(source, file);
                    let path = fs::canonicalize(installed.join(&key))?;
                    let want = lock.blobs.get(&key).map(|b| b.sha256.clone()).or_else(|| bundle.files.get(&key).map(|t| digest(t.as_bytes())))
                        .ok_or_else(|| error("mod_changed", format!("{key} is not a file of this mod")))?;
                    if digest(&fs::read(&path)?) != want {
                        return Err(error("mod_changed", format!("{key} changed after install")));
                    }
                    Ok(path)
                }
            }
        };
        let file = step.file.clone().ok_or_else(|| error("invalid_mod", "the step names no program"))?;
        let program = locate(step.source.as_deref(), &file)?;
        let mut argv: Vec<String> = Vec::new();
        match &step.interpreter {
            Some(hooks::Interpreter::Source { source, file: exe }) => {
                argv.push(locate(Some(source), exe)?.to_string_lossy().into_owned());
                argv.push(program.to_string_lossy().into_owned());
            }
            Some(hooks::Interpreter::Named(n)) if n == "sh" => {
                argv.extend(["/bin/sh".into(), program.to_string_lossy().into_owned()]);
            }
            None => argv.push(program.to_string_lossy().into_owned()),
            Some(_) => return Err(error("invalid_mod", "unsupported interpreter")),
        }

        let id = uuid::Uuid::new_v4().simple().to_string();
        let operations = paths::mods_dir().join("runtime-operations");
        paths::ensure_private_dir(&operations)?;
        let operation_raw = operations.join(format!("text-{id}"));
        paths::ensure_private_dir(&operation_raw)?;
        let operation = fs::canonicalize(&operation_raw)?;
        struct Clean(PathBuf);
        impl Drop for Clean {
            fn drop(&mut self) {
                let _ = library::discard_with_bounds(&self.0, MAX_ENTRIES * 2, MAX_DEPTH);
            }
        }
        let _clean = Clean(operation_raw.clone());
        let source_dir = operation.join("source");
        let scratch = operation.join("scratch");
        let mut entries = Vec::new();
        if workspace_grant(bundle) {
            // The same private snapshot rules as Trail Code: no links, no credential-like files.
            let common = snapshot::common_dir(workspace)?;
            entries = snapshot::manifest(&common, revision)?;
            if entries.iter().any(|e| e.mode == "120000") {
                return Ok(trail::bypass(message, revision, "symlink_source", 0));
            }
            if entries.iter().any(|e| trail::credential_path(&e.path)) {
                return Ok(trail::bypass(message, revision, "credential_source", 0));
            }
            snapshot::materialize(&common, &source_dir, &entries)?;
        } else {
            fs::create_dir(&source_dir)?;
        }
        paths::ensure_private_dir(&scratch)?;
        let expand = |arg: &str| -> Result<String> {
            let mut out = arg.to_string();
            if out.contains("${build}") {
                let b = build.as_ref().ok_or_else(|| error("invalid_mod", "${build} without a build"))?;
                // The installed package's own folder, where its dependencies resolve from.
                let name = spec.as_ref().map(|s| s.package.name.clone()).unwrap_or_default();
                out = out.replace("${build}", &b.join("package/node_modules").join(name).to_string_lossy());
            }
            if out.contains("${workspace}") {
                out = out.replace("${workspace}", &source_dir.to_string_lossy());
            }
            while let Some(start) = out.find("${source:") {
                let end = out[start..].find('}').map(|e| start + e).ok_or_else(|| error("invalid_mod", "unclosed placeholder"))?;
                let name = out[start + 9..end].to_string();
                let dir = installed.join(hooks::source_key(Some(&name), ""));
                out.replace_range(start..=end, &dir.to_string_lossy());
            }
            Ok(out)
        };
        for arg in &step.args {
            argv.push(expand(arg)?);
        }
        let mut roots = system_roots();
        roots.push(fs::canonicalize(&installed)?);
        if let Some(b) = &build {
            roots.push(b.clone());
        }
        let runtime_dir = build.as_ref().map(|b| b.join("runtime")).unwrap_or_else(|| PathBuf::from("/nonexistent"));
        let mut env = base_env(&runtime_dir, &scratch)?;
        env.extend(step.env.iter().map(|(k, v)| (k.clone(), v.clone())));
        let host = snapshot::Runtime { roots, env: env.clone(), program: PathBuf::from(&argv[0]), program_sha256: None };
        let policy = snapshot::readonly_policy(&source_dir, &scratch, &host)?;
        let mut bounded = message.to_string();
        if bounded.len() > MAX_MESSAGE {
            let mut end = MAX_MESSAGE;
            while !bounded.is_char_boundary(end) { end -= 1; }
            bounded.truncate(end);
        }
        let input = json!({"hook": "turn", "mod_id": bundle.manifest.id, "message": bounded, "revision": revision});
        let timeout = Duration::from_millis(step.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS));
        let limit = step.output_limit.unwrap_or(MAX_OUTPUT).min(MAX_OUTPUT);
        let log = scratch.join("stderr.log");
        let err = OpenOptions::new().create(true).append(true).mode(0o600).open(&log)?;
        let mut child = sandbox_command(&policy, &argv, &scratch, &env).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(err).spawn()?;
        let mut stdin = child.stdin.take().unwrap();
        let body = input.to_string();
        let writer = std::thread::spawn(move || { let _ = stdin.write_all(body.as_bytes()); });
        let mut stdout = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            let mut out = Vec::new();
            let _ = (&mut stdout).take(limit as u64 + 1).read_to_end(&mut out);
            out
        });
        let started = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait()? {
                break Some(status);
            }
            if started.elapsed() >= timeout {
                break None;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        stop(&mut child);
        let _ = writer.join();
        let output = reader.join().unwrap_or_default();
        let Some(status) = status else {
            return Ok(trail::bypass(message, revision, "timeout", output.len()));
        };
        if !status.success() {
            crate::log(&format!("mods: {} turn program failed: {}", bundle.manifest.id, tail(&log)));
            return Ok(trail::bypass(message, revision, "execution_failed", output.len()));
        }
        Ok(parse_reply(&bundle.manifest.name, message, revision, &output, limit, workspace_grant(bundle).then_some(&entries[..])))
    })();
    attempted.unwrap_or_else(|e| {
        crate::log(&format!("mods: {} turn program sat out: {}", bundle.manifest.id, crate::redact::redact(&e.to_string())));
        trail::bypass(message, revision, if e.to_string().contains("deadline") { "timeout" } else { "execution_failed" }, 0)
    })
}

/// What a turn program printed, checked: JSON `{"text": "..."}` of at most 16 KiB with nothing
/// that looks like a credential, and any `sources` it names must be files of the snapshot.
pub(crate) fn parse_reply(name: &str, message: &str, revision: &str, output: &[u8], limit: usize, snapshot: Option<&[snapshot::Entry]>) -> ContextResult {
    let returned = output.len();
    if returned > limit {
        return trail::bypass(message, revision, "oversized", returned);
    }
    let Ok(raw) = std::str::from_utf8(output) else { return trail::bypass(message, revision, "malformed", returned) };
    if crate::redact::redact(raw) != raw {
        return trail::bypass(message, revision, "credential_like_output", returned);
    }
    let Ok(reply) = serde_json::from_str::<Reply>(raw) else { return trail::bypass(message, revision, "malformed", returned) };
    let Some(text) = reply.text.map(|t| t.trim_end().to_string()).filter(|t| !t.trim().is_empty()) else {
        let reason = reply.bypass.filter(|r| !r.is_empty() && r.len() <= 32 && r.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
        return trail::bypass(message, revision, reason.as_deref().unwrap_or("no_text"), returned);
    };
    if text.len() > MAX_TEXT {
        return trail::bypass(message, revision, "oversized", returned);
    }
    if text.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) {
        return trail::bypass(message, revision, "unsafe_text", returned);
    }
    let mut sources = Vec::new();
    if reply.sources.len() > 128 {
        return trail::bypass(message, revision, "oversized", returned);
    }
    let allowed: BTreeSet<&str> = snapshot.unwrap_or_default().iter().map(|e| e.path.as_str()).collect();
    for item in &reply.sources {
        let Some(pointer) = item["pointer"].as_str() else { return trail::bypass(message, revision, "source_mismatch", returned) };
        if snapshot.is_none() || !allowed.contains(trail::pointer_path(pointer)) {
            return trail::bypass(message, revision, "source_mismatch", returned);
        }
        sources.push(json!({"kind": item["kind"], "title": item["title"], "pointer": pointer}));
    }
    // Words are data: the program's text reaches the agent inside the mod's wrapper.
    let delivered = format!("[Optional Overseer Mod: {name} context]\n{text}\n[End {name} context]\n\n");
    let bytes = delivered.len();
    ContextResult {
        text: Some(delivered),
        metadata: json!({"status": "applied", "query": message, "indexed_revision": revision,
            "freshness": if snapshot.is_some() { "fresh_exact_snapshot" } else { "not_applicable" },
            "sources": sources, "returned_bytes": returned, "added_bytes": bytes, "estimated_tokens": (bytes as u64).div_ceil(4)}),
    }
}

#[cfg(test)]
mod tests {
    fn entry(path: &str) -> crate::swarm::verification_source::Entry {
        crate::swarm::verification_source::Entry { path: path.into(), mode: "100644".into(), oid: "x".into(), sha256: "x".into(), bytes: 1 }
    }
    #[test]
    fn a_turn_program_reply_is_bounded_wrapped_and_source_checked() {
        let entries = vec![entry("src/router.js")];
        let ok = super::parse_reply("Trail Code", "q", "rev", br#"{"text":"Query: q\n- routeTask - src/router.js:L1-L2","sources":[{"kind":"symbol","title":"routeTask","pointer":"src/router.js:L1-L2"}]}"#, 1 << 18, Some(&entries));
        let text = ok.text.unwrap();
        assert!(text.starts_with("[Optional Overseer Mod: Trail Code context]\nQuery: q\n"), "{text}");
        assert!(text.ends_with("[End Trail Code context]\n\n"));
        assert_eq!(ok.metadata["status"], "applied");
        assert_eq!(ok.metadata["freshness"], "fresh_exact_snapshot");
        for (output, reason) in [
            (br#"not json"#.to_vec(), "malformed"),
            (br#"{}"#.to_vec(), "no_text"),
            (br#"{"text":"key sk-abcdefghijklmnopqrstuv"}"#.to_vec(), "credential_like_output"),
            (format!("{{\"text\":\"{}\"}}", "x".repeat(16 * 1024 + 1)).into_bytes(), "oversized"),
            (br#"{"text":"a","sources":[{"pointer":"../.ssh/id_rsa"}]}"#.to_vec(), "source_mismatch"),
            (br#"{"text":"bell \u0007"}"#.to_vec(), "unsafe_text"),
        ] {
            let r = super::parse_reply("T", "q", "rev", &output, 1 << 18, Some(&entries));
            assert!(r.text.is_none(), "{reason}");
            assert_eq!(r.metadata["bypass"], reason);
        }
        assert_eq!(super::parse_reply("T", "q", "rev", &vec![b' '; 11], 10, None).metadata["bypass"], "oversized");
    }

    use super::{current, rehash, stat_tree, Cadence, Checked, Receipt, SEEN};
    use std::{fs, path::Path, time::{Duration, Instant, SystemTime}};

    /// A build folder of `files` small files, and its receipt.
    fn built(files: usize) -> (tempfile::TempDir, Receipt) {
        let t = tempfile::tempdir().unwrap();
        for n in 0..files {
            let part = if n % 2 == 0 { "runtime" } else { "package" };
            let dir = t.path().join(part).join(format!("d{}", n % 50));
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(format!("f{n}.js")), format!("file {n}\n")).unwrap();
        }
        let (tree_blake3, entries, bytes) = super::identity_of(t.path(), false).unwrap();
        let receipt = Receipt { build: 2, kind: "pnpm".into(), mod_fingerprint: "fp".into(), node_sha256: String::new(), package: String::new(),
            package_integrity: String::new(), lock_sha256: String::new(), audit_sha256: String::new(), pnpm: String::new(), pnpm_sha256: String::new(),
            scripts: vec![], downloads: 0, advisories: serde_json::Value::Null, tree_blake3, entries, bytes, links_removed: 0, built_ms: 0, duration_ms: 0, phases_ms: Default::default() };
        (t, receipt)
    }
    /// Changes a file's bytes but keeps its size and gives it back its old mtime.
    fn swap_bytes_keep_mtime(file: &Path) {
        let mtime = fs::metadata(file).unwrap().modified().unwrap();
        let mut bytes = fs::read(file).unwrap();
        bytes[0] ^= 0x20;
        fs::write(file, &bytes).unwrap();
        fs::File::options().write(true).open(file).unwrap().set_modified(mtime).unwrap();
        assert_eq!(fs::metadata(file).unwrap().modified().unwrap(), mtime);
    }
    const EVERY: Cadence = Cadence { turns: 1_000, max_age_ms: 24 * 60 * 60 * 1000 };

    #[test]
    fn a_turn_checks_metadata_and_rehashes_only_when_it_differs() {
        let (t, receipt) = built(20);
        let dir = t.path();
        // No record yet: the first check rehashes and records; the next ones only stat.
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Rehashed);
        assert!(dir.join("stats.json").is_file());
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Metadata);
        // A new mtime on unchanged bytes rehashes, passes, and is recorded.
        let file = dir.join("runtime/d0/f0.js");
        fs::File::options().write(true).open(&file).unwrap().set_modified(SystemTime::now() - Duration::from_secs(3600)).unwrap();
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Rehashed);
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Metadata);
        // A changed size rehashes, and the build sits out until it is installed again.
        fs::write(&file, "file 0 changed\n").unwrap();
        let e = current(dir, &receipt, EVERY).unwrap_err().to_string();
        assert!(e.contains("changed after it was built"), "{e}");
        assert!(current(dir, &receipt, EVERY).is_err(), "no record vouches for a failed build");
    }

    #[test]
    fn a_new_or_removed_file_or_a_lost_record_is_caught() {
        let (t, receipt) = built(20);
        let dir = t.path();
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Rehashed);
        // A daemon that starts again reads the record from disk; a missing record rehashes.
        SEEN.lock().unwrap().remove(dir);
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Metadata);
        SEEN.lock().unwrap().remove(dir);
        fs::remove_file(dir.join("stats.json")).unwrap();
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Rehashed);
        fs::write(dir.join("package/d1/extra.js"), "x").unwrap();
        assert!(current(dir, &receipt, EVERY).is_err());
        fs::remove_file(dir.join("package/d1/extra.js")).unwrap();
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Rehashed, "back as built");
        fs::remove_file(dir.join("package/d1/f1.js")).unwrap();
        assert!(current(dir, &receipt, EVERY).is_err());
    }

    #[test]
    fn a_byte_change_with_its_mtime_restored_is_caught() {
        // The status change time moves on the write, so the next turn already rehashes.
        let (t, receipt) = built(20);
        let dir = t.path();
        assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Rehashed);
        swap_bytes_keep_mtime(&dir.join("runtime/d0/f0.js"));
        assert!(current(dir, &receipt, EVERY).is_err());

        // And a change the metadata does not show at all (here, a record made to match it) is
        // caught by the periodic rehash: after `turns` checks, or once the record is a day old.
        let (t, receipt) = built(20);
        let dir = t.path();
        let cadence = Cadence { turns: 3, max_age_ms: 24 * 60 * 60 * 1000 };
        assert_eq!(current(dir, &receipt, cadence).unwrap(), Checked::Rehashed);
        swap_bytes_keep_mtime(&dir.join("package/d1/f1.js"));
        let hide = |dir: &Path| { let mut seen = SEEN.lock().unwrap(); let held = seen.get_mut(dir).unwrap(); held.0.entries = stat_tree(dir).unwrap(); held.1 = 0; };
        hide(dir);
        for _ in 0..3 {
            assert_eq!(current(dir, &receipt, cadence).unwrap(), Checked::Metadata);
        }
        assert!(current(dir, &receipt, cadence).is_err(), "the periodic rehash sees the bytes");

        let (t, receipt) = built(20);
        let dir = t.path();
        assert_eq!(current(dir, &receipt, cadence).unwrap(), Checked::Rehashed);
        swap_bytes_keep_mtime(&dir.join("package/d1/f1.js"));
        hide(dir);
        assert_eq!(current(dir, &receipt, cadence).unwrap(), Checked::Metadata);
        SEEN.lock().unwrap().get_mut(dir).unwrap().0.verified_ms -= 24 * 60 * 60 * 1000;
        assert!(current(dir, &receipt, cadence).is_err(), "a day-old record rehashes");
    }

    #[test]
    fn the_per_turn_check_of_five_thousand_files_is_fast() {
        let (t, receipt) = built(5_000);
        let dir = t.path();
        let started = Instant::now();
        rehash(dir, &receipt).unwrap();
        let full = started.elapsed();
        let mut times: Vec<Duration> = (0..5).map(|_| {
            let started = Instant::now();
            assert_eq!(current(dir, &receipt, EVERY).unwrap(), Checked::Metadata);
            started.elapsed()
        }).collect();
        times.sort();
        eprintln!("5,000 files: full rehash {full:?}, per-turn check median {:?} (max {:?})", times[2], times[4]);
        assert!(times[2] < Duration::from_millis(100), "{times:?}");
    }

    const INTEGRITY: &str = "sha512-0CSgoGx+FyzgCkFDhM94pvPnYaTU9jL19BixqMmZ0eyQK618GINPHhQ5Xtto7LcHdNiBGl5RFQcwJob6Mxq4nA==";
    fn package() -> super::Package {
        super::Package { name: "@scope/app".into(), version: "1.2.3".into(), integrity: INTEGRITY.into() }
    }
    fn lock(extra: &str) -> String {
        format!("lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n      '@scope/app':\n        specifier: 1.2.3\n        version: 1.2.3\n\npackages:\n\n  '@scope/app@1.2.3':\n    resolution: {{integrity: {INTEGRITY}}}\n    engines: {{node: '>=20'}}\n\n  dep@4.5.6:\n    resolution: {{integrity: sha512-AAAA}}\n{extra}\nsnapshots:\n\n  '@scope/app@1.2.3':\n    dependencies:\n      dep: 4.5.6\n\n  dep@4.5.6: {{}}\n")
    }

    #[test]
    fn a_pnpm_lock_is_admitted_only_with_registry_packages_and_the_exact_package() {
        let locked = super::read_lock(&lock(""), &package()).unwrap();
        assert_eq!(locked.len(), 2);
        assert_eq!(locked[0].tarball_path(), "@scope/app/-/app-1.2.3.tgz");
        assert_eq!(locked[1].tarball_path(), "dep/-/dep-4.5.6.tgz");
        let refused = |text: String, want: &str| {
            let e = super::read_lock(&text, &package()).unwrap_err().to_string();
            assert!(e.contains(want), "{want}: {e}");
        };
        refused(lock("\n  evil@1.0.0:\n    resolution: {tarball: https://example.com/evil.tgz}\n"), "other than from the registry");
        refused(lock("\n  evil@1.0.0:\n    resolution: {integrity: sha1-AAAA}\n"), "other than from the registry");
        refused(lock("\n  evil@git+https://example.com/x.git:\n    resolution: {integrity: sha512-AAAA}\n"), "not a registry package");
        refused(lock("").replace("specifier: 1.2.3", "specifier: ^1.2.3"), "exactly @scope/app@1.2.3");
        refused(lock("").replace(INTEGRITY, "sha512-BBBB"), "is not the recipe's");
        refused(format!("overrides:\n  dep: 9.9.9\n\n{}", lock("")), "top-level overrides");
        refused(format!("patchedDependencies:\n  dep: x\n\n{}", lock("")), "top-level patchedDependencies");
        refused(lock("").replace("lockfileVersion: '9.0'", "lockfileVersion: '6.0'"), "format 9.0");
        refused(lock("").replace("  dep@4.5.6: {}", "  dep@4.5.6:\n    dependencies:\n      other: link:../other"), "links or patches");
    }

    #[test]
    fn the_recorded_audit_must_be_of_this_lock_and_clean() {
        let text = lock("");
        let audit = |sha: &str, high: u64, critical: u64| serde_json::json!({"lock_sha256": sha, "pnpm": "12.24.0",
            "report": {"advisories": {}, "metadata": {"vulnerabilities": {"info": 0, "low": 1, "moderate": 2, "high": high, "critical": critical}}}}).to_string();
        let sha = super::digest(text.as_bytes());
        assert!(super::check_recorded_audit(&audit(&sha, 0, 0), &text).is_ok(), "low and moderate advisories do not refuse a build");
        let e = super::check_recorded_audit(&audit(&sha, 1, 0), &text).unwrap_err().to_string();
        assert!(e.contains("1 high and 0 critical"), "{e}");
        let e = super::check_recorded_audit(&audit(&sha, 0, 2), &text).unwrap_err().to_string();
        assert!(e.contains("0 high and 2 critical"), "{e}");
        let e = super::check_recorded_audit(&audit("0000", 0, 0), &text).unwrap_err().to_string();
        assert!(e.contains("not of this lockfile"), "{e}");
        let e = super::check_recorded_audit("{\"lock_sha256\": \"x\"}", &text).unwrap_err().to_string();
        assert!(e.contains("not of this lockfile"), "{e}");
    }
}
