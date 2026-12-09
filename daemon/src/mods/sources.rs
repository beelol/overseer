//! Recipes over pinned sources (docs/rfcs/mods-recipes.md, R1 and R2). A schema 3 mod names its
//! sources in `[sources]`: a GitHub repository at an exact commit, or a file at a URL with its
//! SHA-256. Its steps name the files they use and the source each comes from (the mod's own
//! repository, `self`, when they name none). Overseer reads exactly those files, and nothing else,
//! and records them in the mod's lock (`.sources.lock`), whose pins and file digests make the
//! fingerprint: it changes exactly when a byte the mod uses changes, or a source's pin does.
use super::{error, github, hooks, manifest::Manifest};
use crate::server::ProtoError;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, BTreeSet}, io::Read, path::PathBuf};

pub const LOCK_FILE: &str = ".sources.lock";
const MAX_SOURCES: usize = 8;
/// A file downloaded from a URL is at most 256 MiB; a program a step runs directly, 32 MiB.
const URL_LIMIT: u64 = 256 * 1024 * 1024;
const MEMBER_LIMIT: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Default)]
#[serde(deny_unknown_fields)]
pub struct SourceSpec {
    /// `owner/repo` on GitHub.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<String>,
    /// The exact commit: 40 hex digits, never a branch or tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// Where newer versions are looked for: a branch, "tags" (the newest version tag) or "none".
    /// Absent: the default branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<String>,
    /// Files or folders kept besides those the steps name (a license, a notice).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub include: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    /// "tar.gz": steps then name members of the archive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpack: Option<String>,
    /// The only platform the source exists on ("macos-arm64", "macos-x64").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

fn hex(value: &str, len: usize) -> bool {
    value.len() == len && value.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}
fn name_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s != "." && s != ".."
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}
/// Whether a URL may be downloaded: HTTPS, with no credentials in it. A test daemon may also use
/// a loopback HTTP stand-in.
fn url_ok(url: &str) -> bool {
    let rest = if let Some(r) = url.strip_prefix("https://") { r } else if test_mode() {
        match url.strip_prefix("http://") { Some(r) if r.starts_with("127.0.0.1") || r.starts_with("localhost") => r, _ => return false }
    } else { return false };
    let host = rest.split('/').next().unwrap_or("");
    !host.is_empty() && !host.contains('@') && url.len() <= 2048 && !url.chars().any(|c| c.is_control() || c == ' ')
}
fn test_mode() -> bool {
    crate::test_hooks::var_os("OVERSEER_TEST_GITHUB_BASE").is_some()
}
pub fn this_platform() -> &'static str {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) { "macos-arm64" }
    else if cfg!(all(target_os = "macos", target_arch = "x86_64")) { "macos-x64" }
    else { "other" }
}

/// Validates `[sources]` (R1): names, one kind each, exact pins.
pub fn validate_specs(sources: &BTreeMap<String, SourceSpec>) -> Result<()> {
    let bad = |what: String| Err(error("invalid_mod", what));
    if sources.len() > MAX_SOURCES {
        return bad(format!("a mod declares at most {MAX_SOURCES} sources"));
    }
    for (name, s) in sources {
        if name == "self" {
            return bad("sources.self: self is the mod's own repository and is never declared".into());
        }
        if name.is_empty() || name.len() > 32 || !name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
            return bad(format!("sources.{name}: a source name is 1 to 32 lower-case letters, digits or hyphens"));
        }
        match (&s.github, &s.url) {
            (Some(_), Some(_)) => return bad(format!("sources.{name}: a source is either github or url, not both")),
            (None, None) => return bad(format!("sources.{name}: a source needs github (with commit) or url (with sha256)")),
            (Some(repo), None) => {
                let mut parts = repo.split('/');
                let (owner, r, extra) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next());
                if !name_ok(owner) || !name_ok(r) || extra.is_some() {
                    return bad(format!("sources.{name}.github: owner/repo"));
                }
                match &s.commit {
                    Some(c) if hex(c, 40) => {}
                    _ => return bad(format!("sources.{name}.commit: an exact commit of 40 lower-case hex digits, never a branch, tag or short commit")),
                }
                if let Some(track) = &s.track {
                    let ok = !track.is_empty() && track.len() <= 128 && !track.contains("..") && !track.starts_with('-')
                        && track.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'));
                    if !ok {
                        return bad(format!("sources.{name}.track: a branch name, \"tags\" or \"none\""));
                    }
                }
                if s.sha256.is_some() || s.unpack.is_some() || s.platform.is_some() {
                    return bad(format!("sources.{name}: sha256, unpack and platform belong to a url source"));
                }
            }
            (None, Some(url)) => {
                if !url_ok(url) {
                    return bad(format!("sources.{name}.url: an https URL with no credentials"));
                }
                match &s.sha256 {
                    Some(d) if hex(d, 64) => {}
                    _ => return bad(format!("sources.{name}.sha256: the file's SHA-256, 64 lower-case hex digits")),
                }
                if !matches!(s.unpack.as_deref(), None | Some("tar.gz")) {
                    return bad(format!("sources.{name}.unpack: tar.gz"));
                }
                if !matches!(s.platform.as_deref(), None | Some("macos-arm64" | "macos-x64")) {
                    return bad(format!("sources.{name}.platform: macos-arm64 or macos-x64"));
                }
                if s.commit.is_some() || s.track.is_some() {
                    return bad(format!("sources.{name}: commit and track belong to a github source"));
                }
            }
        }
        if s.include.len() > 32 {
            return bad(format!("sources.{name}.include: at most 32 entries"));
        }
        for path in &s.include {
            super::manifest::relative(path)?;
        }
    }
    Ok(())
}

/// Validates `[build]` (R1). `kind = "npm"` is the one kind; installing a build waits for R7.
pub fn validate_build(build: &toml::Value, sources: &BTreeMap<String, SourceSpec>) -> Result<()> {
    let bad = |what: &str| Err(error("invalid_mod", format!("build: {what}")));
    let Some(table) = build.as_table() else { return bad("a table") };
    for key in table.keys() {
        if !["kind", "node", "package", "lock", "audit", "scripts", "skip_scripts"].contains(&key.as_str()) {
            return bad(&format!("unknown key {key}"));
        }
    }
    if table.get("kind").and_then(|k| k.as_str()) != Some("pnpm") {
        return bad("kind is \"pnpm\" (an npm package installed by Overseer's own pnpm from a pinned lockfile)");
    }
    let node = match table.get("node").and_then(|v| v.as_str()) {
        // The build's runtime is a whole release archive, pinned by SHA-256.
        Some(s) if sources.get(s).is_some_and(|spec| spec.url.is_some() && spec.unpack.as_deref() == Some("tar.gz")) => s,
        Some(s) if sources.contains_key(s) => return bad("node names a url source with unpack = \"tar.gz\""),
        _ => return bad("node names a declared source"),
    };
    let Some(package) = table.get("package").and_then(|v| v.as_table()) else { return bad("package is { name, version, integrity }") };
    let field = |k: &str| package.get(k).and_then(|v| v.as_str());
    match (field("name"), field("version"), field("integrity")) {
        (Some(n), Some(v), Some(i)) if package.len() == 3 && !n.is_empty() && n.len() <= 214 && !n.starts_with('-') && !n.starts_with('.')
            && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'@' | b'/' | b'-' | b'_' | b'.'))
            && !v.is_empty() && v.as_bytes()[0].is_ascii_digit() && v.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+'))
            && i.starts_with("sha512-") && i.len() == 95 => {}
        _ => return bad("package is { name, version, integrity } with an exact version and a sha512- integrity"),
    }
    for key in ["lock", "audit"] {
        let Some(t) = table.get(key).and_then(|v| v.as_table()) else { return bad(&format!("{key} is {{ source, file }}")) };
        match (t.get("source").and_then(|v| v.as_str()), t.get("file").and_then(|v| v.as_str())) {
            (Some(s), _) if s == node => return bad(&format!("{key} comes from a source other than node")),
            (Some(s), Some(f)) if (s == "self" || sources.contains_key(s)) && t.len() == 2 => super::manifest::relative(f)?,
            _ => return bad(&format!("{key} is {{ source, file }} with a declared source")),
        }
    }
    let mut named = BTreeSet::new();
    for key in ["scripts", "skip_scripts"] {
        let Some(list) = table.get(key) else { continue };
        let ok = list.as_array().is_some_and(|a| a.len() <= 64 && a.iter().all(|s| s.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 214
            && !s.starts_with('-') && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'@' | b'/' | b'-' | b'_' | b'.')))));
        if !ok {
            return bad(&format!("{key} lists package names"));
        }
        for name in list.as_array().into_iter().flatten().filter_map(|s| s.as_str()) {
            if !named.insert(name) {
                return bad(&format!("{name} is listed twice in scripts and skip_scripts"));
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// The files a mod uses.
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Use {
    File(String),
    Dir(String),
}
impl Use {
    fn covers(&self, path: &str) -> bool {
        match self {
            Use::File(f) => f == path,
            Use::Dir(d) => path.starts_with(&format!("{}/", d.trim_end_matches('/'))) || path == d,
        }
    }
}
/// Every file and folder a schema 3 mod's steps, build and includes name, by source ("self" for
/// the mod's own repository, which always contributes `mod.toml`).
pub fn used(m: &Manifest) -> BTreeMap<String, Vec<Use>> {
    let mut out: BTreeMap<String, Vec<Use>> = BTreeMap::new();
    out.entry("self".into()).or_default().push(Use::File("mod.toml".into()));
    let set = m.hooks.as_ref().and_then(|h| hooks::steps(h).ok()).unwrap_or_default();
    for step in set.values().flatten() {
        let source = step.source.clone().unwrap_or_else(|| "self".into());
        if let Some(f) = &step.file { out.entry(source.clone()).or_default().push(Use::File(f.clone())); }
        if let Some(d) = &step.dir { out.entry(source.clone()).or_default().push(Use::Dir(d.clone())); }
        if let Some(hooks::Interpreter::Source { source, file }) = &step.interpreter {
            out.entry(source.clone()).or_default().push(Use::File(file.clone()));
        }
    }
    if let Some(build) = m.build.as_ref().and_then(|b| b.as_table()) {
        for key in ["lock", "audit"] {
            if let Some(t) = build.get(key).and_then(|v| v.as_table()) {
                if let (Some(s), Some(f)) = (t.get("source").and_then(|v| v.as_str()), t.get("file").and_then(|v| v.as_str())) {
                    out.entry(s.to_string()).or_default().push(Use::File(f.to_string()));
                }
            }
        }
    }
    for (name, spec) in m.sources.iter().flatten() {
        let uses = out.entry(name.clone()).or_default();
        for inc in &spec.include {
            uses.push(Use::Dir(inc.clone()));
            uses.push(Use::File(inc.clone()));
        }
    }
    out
}

/// Picks the used paths out of a file list. A named file must be there; a folder must hold at
/// least one file; an include entry may be absent.
fn select<'a>(paths: impl Iterator<Item = &'a String>, uses: &[Use], includes: &[String], what: &str) -> Result<BTreeSet<String>> {
    let paths: Vec<&String> = paths.collect();
    let mut chosen = BTreeSet::new();
    for u in uses {
        let hits: Vec<&&String> = paths.iter().filter(|p| u.covers(p)).collect();
        let optional = match u { Use::File(f) | Use::Dir(f) => includes.contains(f) };
        if hits.is_empty() && !optional && !matches!(u, Use::File(f) if uses.contains(&Use::Dir(f.clone()))) {
            let name = match u { Use::File(f) => f, Use::Dir(d) => d };
            return Err(error("invalid_mod", format!("{what} has no {name}")));
        }
        chosen.extend(hits.into_iter().map(|p| p.to_string()));
    }
    Ok(chosen)
}

// ---------------------------------------------------------------------------------------------
// The lock and the fingerprint.
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct FileLock {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oid: Option<String>,
    pub sha256: String,
    pub bytes: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub exec: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Default)]
pub struct SourceLock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub github: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    /// The version tag that named the commit or the release, when one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    /// The source is for another platform: its steps sit out here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unavailable: bool,
    #[serde(default)]
    pub files: Vec<FileLock>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Blob {
    pub sha256: String,
    pub bytes: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub exec: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Default)]
pub struct Lock {
    pub lock: u32,
    pub sources: BTreeMap<String, SourceLock>,
    /// Files kept on disk in mod-owned storage, not in the database (binaries, large files), by
    /// their key in the installed mod.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub blobs: BTreeMap<String, Blob>,
}
impl Lock {
    pub fn parse(text: &str) -> Result<Lock> {
        let lock: Lock = serde_json::from_str(text).map_err(|_| error("mod_changed", "the mod's lock is unreadable"))?;
        if lock.lock != 1 { return Err(error("mod_changed", "unsupported lock version")) }
        Ok(lock)
    }
    pub fn text(&self) -> String {
        serde_json::to_string_pretty(self).unwrap_or_default()
    }
    /// The sources whose steps sit out on this platform.
    pub fn unavailable(&self) -> BTreeSet<String> {
        self.sources.iter().filter(|(_, s)| s.unavailable).map(|(n, _)| n.clone()).collect()
    }
}

/// The schema 3 fingerprint: SHA-256 over the mod's id, every file it uses (key, digest, size,
/// executable bit) and which sources it has. Not over commits, the mod's own included, so a commit
/// that changes nothing the mod uses changes nothing (the Overtune fix of the recipes RFC).
pub fn fingerprint(id: &str, files: &BTreeMap<String, (String, u64, bool)>, lock: &Lock) -> String {
    #[derive(Serialize)]
    // Which source, not which commit: a pin that moves without changing a used byte (a commit
    // that touches other files) leaves the fingerprint as it was; the used files' digests above
    // carry every change that matters.
    struct Pin<'a> { github: &'a Option<String>, url: &'a Option<String>, platform: &'a Option<String>, unavailable: bool }
    #[derive(Serialize)]
    struct Input<'a> { fingerprint: u32, id: &'a str, files: Vec<(&'a String, &'a String, u64, bool)>, sources: BTreeMap<&'a String, Pin<'a>> }
    let input = Input {
        fingerprint: 3, id,
        files: files.iter().map(|(k, (sha, bytes, exec))| (k, sha, *bytes, *exec)).collect(),
        sources: lock.sources.iter().map(|(n, s)| (n, Pin { github: &s.github, url: &s.url, platform: &s.platform, unavailable: s.unavailable })).collect(),
    };
    format!("{:x}", Sha256::digest(serde_json::to_vec(&input).unwrap_or_default()))
}

/// The digest the fingerprint counts for a recipe's `mod.toml`: its parsed TOML with each source's
/// pin (`commit`, `sha256`) left out, so a recipe that only moves a pin counts as the same recipe.
pub fn recipe_digest(text: &[u8]) -> String {
    let Some(mut value) = std::str::from_utf8(text).ok().and_then(|t| toml::from_str::<toml::Value>(t).ok()) else {
        return format!("{:x}", Sha256::digest(text));
    };
    if let Some(sources) = value.get_mut("sources").and_then(|s| s.as_table_mut()) {
        for (_, source) in sources.iter_mut() {
            if let Some(t) = source.as_table_mut() {
                t.remove("commit");
                t.remove("sha256");
            }
        }
    }
    let canonical = serde_json::to_vec(&value).unwrap_or_default();
    format!("{:x}", Sha256::digest(&canonical))
}

// ---------------------------------------------------------------------------------------------
// Mod-owned storage for downloaded and binary files.
// ---------------------------------------------------------------------------------------------

fn blob_path(sha256: &str) -> PathBuf {
    crate::paths::mods_dir().join("blobs").join(sha256)
}
pub fn store_blob(bytes: &[u8]) -> Result<String> {
    let sha = format!("{:x}", Sha256::digest(bytes));
    let dir = crate::paths::mods_dir().join("blobs");
    crate::paths::ensure_private_dir(&dir)?;
    let path = blob_path(&sha);
    if read_blob(&sha).is_err() {
        let tmp = dir.join(format!(".{}", uuid::Uuid::new_v4().simple()));
        {
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&tmp)?;
            f.write_all(bytes)?;
            f.sync_all()?;
        }
        std::fs::rename(&tmp, &path)?;
    }
    Ok(sha)
}
/// A stored file's bytes, checked against its digest.
pub fn read_blob(sha256: &str) -> Result<Vec<u8>> {
    if !hex(sha256, 64) { return Err(error("mod_changed", "invalid blob digest")) }
    let bytes = std::fs::read(blob_path(sha256)).map_err(|_| error("mod_changed", "a downloaded file of the mod is missing; preview the mod again"))?;
    if format!("{:x}", Sha256::digest(&bytes)) != sha256 {
        return Err(error("mod_changed", "a downloaded file of the mod changed on disk; preview the mod again"));
    }
    Ok(bytes)
}

// ---------------------------------------------------------------------------------------------
// Resolving: the mod's own files plus each source's, and the lock.
// ---------------------------------------------------------------------------------------------

/// The mod's own repository: a fetched commit or a local folder's files.
pub enum SelfFiles<'a> {
    Tree(&'a github::Tree),
    Map(&'a BTreeMap<String, Vec<u8>>),
}

/// Resolves a schema 3 recipe: reads the files it uses from `self` and from each source at its
/// pin, and returns them keyed as the installed mod holds them, with `.sources.lock`.
pub fn resolve(m: &Manifest, own: SelfFiles, pins: &BTreeMap<String, SourceSpec>) -> Result<BTreeMap<String, Vec<u8>>> {
    let uses = used(m);
    let mut raw: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let self_uses = uses.get("self").cloned().unwrap_or_default();
    match own {
        SelfFiles::Tree(tree) => {
            for path in select(tree.entries.keys(), &self_uses, &[], "the mod's repository")? {
                raw.insert(path.clone(), tree.read(&path, super::manifest::MANIFEST_LIMIT.max(super::manifest::TEXT_LIMIT))?);
            }
        }
        SelfFiles::Map(map) => {
            for path in select(map.keys(), &self_uses, &[], "the mod's folder")? {
                raw.insert(path.clone(), map[&path].clone());
            }
        }
    }
    if raw.keys().any(|k| k == LOCK_FILE || k.starts_with(&format!("{}/", hooks::SOURCES_DIR))) {
        return Err(error("invalid_mod", ".sources/ and .sources.lock are reserved for a mod's sources"));
    }
    let mut lock = Lock { lock: 1, ..Default::default() };
    let build_inputs = super::build::inputs(m);
    for (name, spec) in pins {
        let uses = uses.get(name).cloned().unwrap_or_default();
        let (files, entry) = if spec.platform.as_deref().is_some_and(|p| p != this_platform()) {
            (Vec::new(), SourceLock { url: spec.url.clone(), sha256: spec.sha256.clone(), platform: spec.platform.clone(), unavailable: true, ..Default::default() })
        } else if build_inputs.contains(name) {
            // The build's runtime and package stay whole, as the one checked archive in
            // mod-owned storage; only the build unpacks them (R7).
            build_input(name, spec)?
        } else if spec.github.is_some() {
            github_source(name, spec, &uses)?
        } else {
            url_source(name, spec, &uses)?
        };
        for (path, bytes, exec) in files {
            let key = hooks::source_key(Some(name), &path);
            if exec || std::str::from_utf8(&bytes).is_err() || bytes.len() > super::manifest::TEXT_LIMIT {
                let sha = store_blob(&bytes)?;
                lock.blobs.insert(key.clone(), Blob { sha256: sha, bytes: bytes.len() as u64, exec });
            }
            raw.insert(key, bytes);
        }
        lock.sources.insert(name.clone(), entry);
    }
    raw.insert(LOCK_FILE.into(), lock.text().into_bytes());
    Ok(raw)
}

fn github_source(name: &str, spec: &SourceSpec, uses: &[Use]) -> Result<(Vec<(String, Vec<u8>, bool)>, SourceLock)> {
    let repo = spec.github.clone().unwrap_or_default();
    let commit = spec.commit.clone().unwrap_or_default();
    let (owner, r) = repo.split_once('/').unwrap_or(("", ""));
    let src = github::Source { owner: owner.into(), repo: r.into(), path: String::new(), reference: commit.clone() };
    let scratch = crate::paths::mods_dir().join("fetch").join(uuid::Uuid::new_v4().simple().to_string());
    struct Clean(PathBuf);
    impl Drop for Clean { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    let _clean = Clean(scratch.clone());
    crate::paths::ensure_private_dir(&crate::paths::mods_dir().join("fetch"))?;
    let tree = github::fetch_tree(&src, &scratch)
        .map_err(|e| error("github_unavailable", format!("source {name} (github.com/{repo}@{}): {e}", &commit[..12.min(commit.len())])))?;
    if tree.commit != commit {
        return Err(error("mod_changed", format!("source {name}: github.com/{repo} did not serve commit {commit}")));
    }
    let chosen = select(tree.entries.keys(), uses, &spec.include, &format!("source {name} (github.com/{repo})"))?;
    if chosen.len() > super::manifest::FILE_LIMIT {
        return Err(error("invalid_mod", format!("source {name}: more than 128 files are used")));
    }
    let mut files = Vec::new();
    let mut locks = Vec::new();
    for path in chosen {
        let bytes = tree.read(&path, MEMBER_LIMIT).map_err(|e| error("invalid_mod", format!("source {name}: {e}")))?;
        let exec = tree.executable(&path);
        locks.push(FileLock { path: path.clone(), oid: tree.entries.get(&path).map(|e| e.oid.clone()), sha256: format!("{:x}", Sha256::digest(&bytes)), bytes: bytes.len() as u64, exec });
        files.push((path, bytes, exec));
    }
    Ok((files, SourceLock { github: Some(repo), commit: Some(commit), track: spec.track.clone(), files: locks, ..Default::default() }))
}

/// A test daemon serves `https://host/path` from `$OVERSEER_TEST_URL_BASE/host/path`.
fn effective_url(url: &str) -> String {
    match (test_mode(), crate::test_hooks::var("OVERSEER_TEST_URL_BASE")) {
        (true, Ok(base)) if !base.is_empty() => match url.strip_prefix("https://") {
            Some(rest) => format!("{}/{rest}", base.trim_end_matches('/')),
            None => url.to_string(),
        },
        _ => url.to_string(),
    }
}

/// POSTs JSON to an HTTPS URL with no credentials and no redirects, and reads a JSON answer of at
/// most 16 MiB (the registry's advisories for a locked set).
pub fn post_json(url: &str, body: &serde_json::Value) -> Result<serde_json::Value> {
    let agent = ureq::AgentBuilder::new().redirects(0).timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(60)).build();
    let current = effective_url(url);
    if !url_ok(&current) {
        return Err(error("invalid_mod", format!("{url} is not HTTPS; refused")));
    }
    let response = match agent.post(&current).set("content-type", "application/json").send_string(&body.to_string()) {
        Ok(r) => r,
        Err(ureq::Error::Status(code, _)) => return Err(error("source_unavailable", format!("{url} answered {code}"))),
        Err(e) => return Err(error("source_unavailable", format!("{url} could not be reached: {}", e.kind()))),
    };
    let mut bytes = Vec::new();
    response.into_reader().take(16 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err(error("source_unavailable", format!("{url} answered more than 16 MiB")));
    }
    serde_json::from_slice(&bytes).map_err(|_| error("source_unavailable", format!("{url} answered something other than JSON")))
}

/// A download's failure under `prefix`, keeping its HTTP status.
pub fn unavailable(prefix: &str, e: anyhow::Error) -> anyhow::Error {
    let data = e.downcast_ref::<ProtoError>().map(|p| p.data.clone()).unwrap_or_default();
    ProtoError::new("source_unavailable", format!("{prefix}: {e}")).with_data(data).into()
}

/// Downloads a URL with no credentials, following at most five redirects, each to HTTPS.
pub fn download(url: &str) -> Result<Vec<u8>> {
    let agent = ureq::AgentBuilder::new().redirects(0).timeout_connect(std::time::Duration::from_secs(10))
        .timeout_read(std::time::Duration::from_secs(120)).build();
    let mut current = effective_url(url);
    for _ in 0..6 {
        if !url_ok(&current) {
            return Err(error("invalid_mod", format!("{url} redirects to a URL that is not HTTPS; refused")));
        }
        let response = match agent.get(&current).call() {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) if (300..400).contains(&code) => r,
            Err(ureq::Error::Status(code, _)) => return Err(ProtoError::new("source_unavailable", format!("{url} answered {code}"))
                .with_data(serde_json::json!({"http_status": code})).into()),
            Err(e) => return Err(error("source_unavailable", format!("{url} could not be reached: {}", e.kind()))),
        };
        if (300..400).contains(&response.status()) {
            let Some(next) = response.header("location") else { return Err(error("source_unavailable", format!("{url} redirected nowhere"))) };
            current = if next.starts_with('/') {
                let origin: String = current.splitn(4, '/').take(3).collect::<Vec<_>>().join("/");
                format!("{origin}{next}")
            } else { next.to_string() };
            continue;
        }
        let mut bytes = Vec::new();
        response.into_reader().take(URL_LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > URL_LIMIT {
            return Err(error("invalid_mod", format!("{url} is larger than 256 MiB")));
        }
        return Ok(bytes);
    }
    Err(error("source_unavailable", format!("{url} redirects too many times")))
}

/// A `.tar.gz` archive's plain files, with a single top-level folder dropped. Links, devices and
/// paths that escape are refused.
pub fn unpack(bytes: &[u8], what: &str) -> Result<BTreeMap<String, (Vec<u8>, bool)>> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    let mut out: BTreeMap<String, (Vec<u8>, bool)> = BTreeMap::new();
    let mut total = 0usize;
    for entry in archive.entries().map_err(|_| error("invalid_mod", format!("{what} is not a tar.gz archive")))? {
        let mut entry = entry.map_err(|_| error("invalid_mod", format!("{what} is not a readable tar.gz archive")))?;
        let kind = entry.header().entry_type();
        let path = entry.path().map_err(|_| error("invalid_mod", format!("{what} has an unreadable member name")))?
            .to_string_lossy().trim_start_matches("./").to_string();
        if kind.is_dir() || path.is_empty() { continue }
        if !kind.is_file() {
            return Err(error("invalid_mod", format!("{what}: member {path} is a link or special file; refused")));
        }
        super::manifest::relative(&path).map_err(|_| error("invalid_mod", format!("{what}: member {path} escapes the archive; refused")))?;
        let mode = entry.header().mode().unwrap_or(0o644);
        let mut data = Vec::new();
        entry.by_ref().take(MEMBER_LIMIT as u64 + 1).read_to_end(&mut data)?;
        total += data.len();
        if data.len() > MEMBER_LIMIT || total > URL_LIMIT as usize || out.len() >= 4096 {
            return Err(error("invalid_mod", format!("{what}: the archive is larger than allowed")));
        }
        out.insert(path, (data, mode & 0o111 != 0));
    }
    let tops: BTreeSet<&str> = out.keys().map(|p| p.split('/').next().unwrap_or("")).collect();
    if tops.len() == 1 && out.keys().all(|p| p.contains('/')) {
        let top = format!("{}/", tops.iter().next().unwrap());
        out = out.into_iter().map(|(p, v)| (p[top.len()..].to_string(), v)).collect();
    }
    Ok(out)
}

fn url_source(name: &str, spec: &SourceSpec, uses: &[Use]) -> Result<(Vec<(String, Vec<u8>, bool)>, SourceLock)> {
    let url = spec.url.clone().unwrap_or_default();
    let want = spec.sha256.clone().unwrap_or_default();
    let bytes = download(&url).map_err(|e| error("source_unavailable", format!("source {name}: {e}")))?;
    let got = format!("{:x}", Sha256::digest(&bytes));
    if got != want {
        return Err(error("mod_changed", format!("source {name}: {url} does not have the pinned SHA-256 (got {})", &got[..12])));
    }
    let file_name = url.rsplit('/').next().unwrap_or("download").to_string();
    let members: BTreeMap<String, (Vec<u8>, bool)> = match spec.unpack.as_deref() {
        Some("tar.gz") => unpack(&bytes, &format!("source {name}"))?,
        _ => BTreeMap::from([(file_name.clone(), (bytes.clone(), false))]),
    };
    let chosen = if uses.is_empty() && spec.unpack.is_none() { members.keys().cloned().collect() }
        else { select(members.keys(), uses, &spec.include, &format!("source {name} ({file_name})"))? };
    let mut files = Vec::new();
    let mut locks = Vec::new();
    for path in chosen {
        let (data, exec) = members[&path].clone();
        locks.push(FileLock { path: path.clone(), oid: None, sha256: format!("{:x}", Sha256::digest(&data)), bytes: data.len() as u64, exec });
        files.push((path, data, exec));
    }
    let tag = release_tag(&url).map(|(_, _, t, _)| t);
    Ok((files, SourceLock { url: Some(url), sha256: Some(want), bytes: Some(bytes.len() as u64), platform: spec.platform.clone(), tag, files: locks, ..Default::default() }))
}

/// A build input: the archive at its URL, checked against its SHA-256 and kept whole.
fn build_input(name: &str, spec: &SourceSpec) -> Result<(Vec<(String, Vec<u8>, bool)>, SourceLock)> {
    let url = spec.url.clone().unwrap_or_default();
    let want = spec.sha256.clone().unwrap_or_default();
    // A release archive already in mod-owned storage under its pinned SHA-256 (checked as it is
    // read) is not downloaded again.
    let bytes = match read_blob(&want) {
        Ok(b) => b,
        Err(_) => download(&url).map_err(|e| error("source_unavailable", format!("source {name}: {e}")))?,
    };
    let got = format!("{:x}", Sha256::digest(&bytes));
    if got != want {
        return Err(error("mod_changed", format!("source {name}: {url} does not have the pinned SHA-256 (got {})", &got[..12])));
    }
    let file_name = url.rsplit('/').next().filter(|f| name_ok(f)).unwrap_or("archive.tar.gz").to_string();
    let len = bytes.len() as u64;
    let file = FileLock { path: file_name.clone(), oid: None, sha256: got, bytes: len, exec: false };
    let tag = release_tag(&url).map(|(_, _, t, _)| t);
    Ok((vec![(file_name, bytes, false)], SourceLock { url: Some(url), sha256: Some(want), bytes: Some(len), platform: spec.platform.clone(), tag, files: vec![file], ..Default::default() }))
}

// ---------------------------------------------------------------------------------------------
// Updates, per source (R4).
// ---------------------------------------------------------------------------------------------

/// The pins an installed recipe runs at now: the recipe's sources with the lock's accepted pins.
pub fn accepted_specs(v: &super::library::Bundle) -> BTreeMap<String, SourceSpec> {
    let lock = v.lock().unwrap_or_default();
    v.manifest.sources.clone().unwrap_or_default().into_iter().map(|(name, mut spec)| {
        if let Some(l) = lock.sources.get(&name) {
            if spec.github.is_some() { spec.commit = l.commit.clone().or(spec.commit) }
            else if !l.unavailable { spec.url = l.url.clone().or(spec.url); spec.sha256 = l.sha256.clone().or(spec.sha256); }
        }
        (name, spec)
    }).collect()
}

/// An installed recipe with some sources moved to new pins: `{"<source>": {"commit": ...}}` for a
/// GitHub source, `{"<source>": {"url": ..., "sha256": ...}}` for a download, and
/// `{"self": {"commit": ...}}` for the mod's own repository (a recipe update: each other source
/// takes the new recipe's pin if the recipe changed it and keeps the accepted pin if not).
pub fn moved(v: &super::library::Bundle, mv: &serde_json::Map<String, serde_json::Value>) -> Result<super::library::Bundle> {
    use super::library::Bundle;
    if v.manifest.schema_version != 3 {
        return Err(error("invalid_mod", "only a schema 3 recipe moves its sources one at a time"));
    }
    if let Some(own) = mv.get("self") {
        let commit = own["commit"].as_str().filter(|c| hex(c, 40)).ok_or_else(|| error("invalid_mod", "move.self.commit is an exact commit"))?;
        let pin = v.pin.as_ref().ok_or_else(|| error("invalid_mod", "this mod has no repository of its own to update from"))?;
        let path = if pin.path.is_empty() { String::new() } else { format!("/{}", pin.path) };
        let src = github::parse(&format!("{}{path}@{commit}", pin.repo)).ok_or_else(|| error("invalid_mod", "unreadable pin"))??;
        let scratch = crate::paths::mods_dir().join("fetch").join(uuid::Uuid::new_v4().simple().to_string());
        struct Clean(PathBuf);
        impl Drop for Clean { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
        let _clean = Clean(scratch.clone());
        crate::paths::ensure_private_dir(&crate::paths::mods_dir().join("fetch"))?;
        let tree = github::fetch_tree(&src, &scratch)?;
        let next = super::manifest::parse(&tree.read("mod.toml", super::manifest::MANIFEST_LIMIT)?)?;
        if next.id != v.manifest.id {
            return Err(error("mod_changed", "the update is a different mod"));
        }
        let accepted = accepted_specs(v);
        let before = v.manifest.sources.clone().unwrap_or_default();
        let specs: BTreeMap<String, SourceSpec> = next.sources.clone().unwrap_or_default().into_iter().map(|(name, spec)| {
            let unchanged = before.get(&name).is_some_and(|b| b.commit == spec.commit && b.sha256 == spec.sha256 && b.github == spec.github);
            match (unchanged, accepted.get(&name)) {
                (true, Some(a)) => (name, SourceSpec { commit: a.commit.clone(), url: a.url.clone(), sha256: a.sha256.clone(), ..spec }),
                _ => (name, spec),
            }
        }).collect();
        let raw = if next.schema_version == 3 { resolve(&next, SelfFiles::Tree(&tree), &specs)? } else {
            return Err(error("invalid_mod", "the update is no longer a schema 3 recipe; preview it from its repository"));
        };
        let mut bundle = Bundle::from_raw(raw, v.source.clone())?;
        let mut pin = tree.pin(&src);
        pin.reference = v.pin.as_ref().map(|p| p.reference.clone()).unwrap_or(pin.reference);
        bundle.pin = Some(pin);
        return Ok(bundle);
    }
    let mut specs = accepted_specs(v);
    for (name, to) in mv {
        let spec = specs.get_mut(name).ok_or_else(|| error("invalid_mod", format!("move: {name} is not a source of this mod")))?;
        if spec.github.is_some() {
            spec.commit = to["commit"].as_str().map(str::to_string);
        } else {
            spec.url = to["url"].as_str().map(str::to_string).or(spec.url.clone());
            spec.sha256 = to["sha256"].as_str().map(str::to_string);
        }
    }
    validate_specs(&specs)?;
    let own: BTreeMap<String, Vec<u8>> = v.files.iter()
        .filter(|(k, _)| k.as_str() != LOCK_FILE && !k.starts_with(&format!("{}/", hooks::SOURCES_DIR)))
        .map(|(k, t)| (k.clone(), t.as_bytes().to_vec())).collect();
    let raw = resolve(&v.manifest, SelfFiles::Map(&own), &specs)?;
    let mut bundle = Bundle::from_raw(raw, v.source.clone())?;
    bundle.pin = v.pin.clone();
    Ok(bundle)
}

/// The files of an installed recipe that differ in `next` (by key), for an update's summary.
fn changed_files(v: &super::library::Bundle, next: &super::library::Bundle) -> Vec<String> {
    let a = v.public()["files"].clone();
    let b = next.public()["files"].clone();
    let map = |f: &serde_json::Value| -> BTreeMap<String, String> {
        f.as_array().into_iter().flatten().filter(|x| x["path"] != LOCK_FILE)
            .map(|x| (x["path"].as_str().unwrap_or("").to_string(), x["sha256"].as_str().unwrap_or("").to_string())).collect()
    };
    let (a, b) = (map(&a), map(&b));
    a.keys().chain(b.keys()).collect::<BTreeSet<_>>().into_iter().filter(|k| a.get(*k) != b.get(*k)).cloned().collect()
}

/// Checks an installed recipe's sources for newer versions that change a file it uses. Reads ref
/// lists, and fetches a newer commit or file only to compare the files the mod uses.
pub fn check(v: &super::library::Bundle) -> Result<Vec<serde_json::Value>> {
    use serde_json::json;
    let lock = v.lock().ok_or_else(|| error("invalid_mod", "not a recipe"))?;
    let self_source = v.pin.as_ref().map(|p| format!("{}{}@{}", p.repo, if p.path.is_empty() { String::new() } else { format!("/{}", p.path) }, p.reference));
    let mut out = Vec::new();
    let mut offer = |name: &str, mv: serde_json::Value, from: serde_json::Value, to: serde_json::Value, next: &super::library::Bundle| {
        let files = changed_files(v, next);
        if files.is_empty() { return }
        out.push(json!({"mod_id": v.manifest.id, "fingerprint": v.fingerprint, "source_name": name, "move": mv,
            "preview": {"mod_id": v.manifest.id, "operation": "update", "move": mv}, "from": from, "to": to, "files": files,
            "next_fingerprint": next.fingerprint,
            // The mod-level fields an older Mods list reads.
            "source": self_source, "ref": from["ref"].as_str().or(from["tag"].as_str()), "installed_commit": from["commit"], "commit": to["commit"].as_str().or(to["tag"].as_str())}));
    };
    if let (Some(pin), Some(src)) = (&v.pin, self_source.as_deref().and_then(github::parse).and_then(Result::ok)) {
        if let Ok(commit) = github::remote_commit(&src) {
            if commit != pin.commit {
                let mv = json!({"self": {"commit": commit}});
                match moved(v, mv.as_object().unwrap()) {
                    Ok(next) => offer("self", mv, json!({"repo": pin.repo, "ref": pin.reference, "commit": pin.commit}), json!({"repo": pin.repo, "ref": pin.reference, "commit": commit}), &next),
                    Err(e) => crate::log(&format!("mods: {} self update refused: {e}", v.manifest.id)),
                }
            }
        }
    }
    let declared = v.manifest.sources.clone().unwrap_or_default();
    for (name, s) in &lock.sources {
        if s.unavailable { continue }
        let track = declared.get(name).and_then(|d| d.track.clone());
        if let (Some(repo), Some(commit)) = (&s.github, &s.commit) {
            let (owner, r) = repo.split_once('/').unwrap_or(("", ""));
            let mut src = github::Source { owner: owner.into(), repo: r.into(), path: String::new(), reference: "HEAD".into() };
            let newer = match track.as_deref() {
                Some("none") => continue,
                Some("tags") => github::newest_tag(&src)?.map(|(tag, c)| (c, Some(tag))),
                Some(branch) => { src.reference = branch.into(); Some((github::remote_commit(&src)?, None)) }
                None => Some((github::remote_commit(&src)?, None)),
            };
            let Some((to, tag)) = newer else { continue };
            if &to == commit { continue }
            let mv = json!({name: {"commit": to}});
            let Ok(next) = moved(v, mv.as_object().unwrap()).map_err(|e| crate::log(&format!("mods: {} source {name} update refused: {e}", v.manifest.id))) else { continue };
            offer(name, mv, json!({"github": repo, "commit": commit, "tag": s.tag}), json!({"github": repo, "commit": to, "tag": tag}), &next);
        } else if let (Some(url), Some(sha)) = (&s.url, &s.sha256) {
            let Some((owner, repo, tag, _file)) = release_tag(url) else { continue };
            let src = github::Source { owner, repo, path: String::new(), reference: "HEAD".into() };
            let Some((newest, _)) = github::newest_tag(&src)? else { continue };
            if newest == tag { continue }
            let next_url = url.replace(&format!("/download/{tag}/"), &format!("/download/{newest}/"));
            let bytes = download(&next_url)?;
            let next_sha = format!("{:x}", Sha256::digest(&bytes));
            if &next_sha == sha { continue }
            let mv = json!({name: {"url": next_url, "sha256": next_sha}});
            let Ok(next) = moved(v, mv.as_object().unwrap()).map_err(|e| crate::log(&format!("mods: {} source {name} update refused: {e}", v.manifest.id))) else { continue };
            offer(name, mv, json!({"url": url, "tag": tag, "sha256": sha, "bytes": s.bytes}), json!({"url": next_url, "tag": newest, "sha256": next_sha, "bytes": bytes.len()}), &next);
        }
    }
    Ok(out)
}

/// `https://github.com/<owner>/<repo>/releases/download/<tag>/<file>` → (owner, repo, tag, file).
pub fn release_tag(url: &str) -> Option<(String, String, String, String)> {
    let rest = url.strip_prefix("https://github.com/")?;
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() == 6 && parts[2] == "releases" && parts[3] == "download" {
        Some((parts[0].into(), parts[1].into(), parts[4].into(), parts[5].into()))
    } else { None }
}

#[cfg(test)]
mod tests {
    use super::super::manifest;
    fn recipe(id: &str) -> String {
        // The synthetic catalog stand-ins, and the git-guard fixture.
        let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/mods");
        if id == "git-guard" { return std::fs::read_to_string(fixtures.join("git-guard/mod.toml")).unwrap() }
        let all: std::collections::BTreeMap<String, String> = serde_json::from_str(&std::fs::read_to_string(fixtures.join("catalog-manifests.json")).unwrap()).unwrap();
        all[id].clone()
    }
    fn refused(text: &str, field: &str) {
        let e = manifest::parse(text.as_bytes()).expect_err(text).to_string();
        assert!(e.contains(field), "expected a reason naming {field}: {e}");
    }
    const HEAD: &str = "schema_version = 3\nid = \"t\"\nname = \"T\"\nversion = \"1\"\nsummary = \"s\"\n";
    const TEXT: &str = "\n[[hooks.turn]]\naction = \"add_text\"\nfile = \"a.md\"\n";

    #[test]
    fn the_recipe_shapes_of_the_rfc_parse() {
        for id in ["overtune", "git-guard", "caveman", "less-tool-noise", "tstack", "trail-code"] {
            let m = manifest::parse(recipe(id).as_bytes()).unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(m.schema_version, 3, "{id}");
            assert_eq!(m.id, id);
        }
        let noise = manifest::parse(recipe("less-tool-noise").as_bytes()).unwrap();
        let used = super::used(&noise);
        assert!(used["rtk"].contains(&super::Use::File("rtk".into())), "{used:?}");
        assert!(used["self"] == vec![super::Use::File("mod.toml".into())], "{used:?}");
    }

    #[test]
    fn bad_pins_and_misplaced_fields_are_refused_with_the_field_named() {
        let src = |body: &str| format!("{HEAD}\n[sources.up]\n{body}\n{TEXT}");
        refused(&src("github = \"o/r\"\ncommit = \"main\""), "sources.up.commit");
        refused(&src("github = \"o/r\"\ncommit = \"v1.0.0\""), "sources.up.commit");
        refused(&src("github = \"o/r\"\ncommit = \"0123456\""), "sources.up.commit");
        refused(&src("url = \"https://example.com/a.tar.gz\""), "sources.up.sha256");
        refused(&src(&format!("url = \"http://example.com/a.tar.gz\"\nsha256 = \"{}\"", "a".repeat(64))), "sources.up.url");
        refused(&src(&format!("github = \"o/r\"\ncommit = \"{}\"\nurl = \"https://example.com/a\"\nsha256 = \"{}\"", "a".repeat(40), "b".repeat(64))), "not both");
        refused(&format!("{HEAD}\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"nope\"\nfile = \"a.md\"\n"), "source: nope");
        refused(&format!("{HEAD}\n[sources.self]\ngithub = \"o/r\"\ncommit = \"{}\"\n{TEXT}", "a".repeat(40)), "sources.self");
        refused(&format!("{HEAD}\n[sources.up]\ngithub = \"o/r\"\ncommit = \"{}\"\nbranch = \"main\"\n{TEXT}", "a".repeat(40)), "line");
        refused(&format!("{HEAD}\nsurprise = 1\n{TEXT}"), "line");
        let run = |hook: &str, extra: &str| format!("{HEAD}\n[[hooks.{hook}]]\naction = \"run\"\nfile = \"p.sh\"\ninterpreter = \"sh\"\n{extra}\n");
        refused(&run("turn", "stdin = \"raw\""), "stdin");
        refused(&run("turn", "output = \"result\""), "output");
        refused(&run("tool_result", "output = \"text\""), "output");
        refused(&run("turn", "output = \"text\"\nwhen = { tool = \"bash\" }"), "when");
        refused(&format!("{HEAD}\n[[hooks.before_launch]]\naction = \"add_skills\"\n"), "dir");
        // Sources are schema 3 only.
        refused("schema_version = 2\nid = \"t\"\nname = \"T\"\nversion = \"1\"\nsummary = \"s\"\nsource = \"x\"\n[[hooks.turn]]\naction = \"add_text\"\nsource = \"up\"\nfile = \"a.md\"\n", "source");
    }
}
