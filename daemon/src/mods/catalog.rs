//! Overseer's own mods (AC-329): each lives in its own pinned GitHub repository, and Overseer
//! carries only this catalog of pins: where each mod is, the exact commit its tag named when it
//! was reviewed, the fingerprint of its files and each file's size and hash. No mod content, not
//! even its `mod.toml`, is in Overseer's repository or compiled into the daemon: the Mods list
//! reads a mod's `mod.toml` from its pinned commit and checks it against the pinned hash. Turning a mod on downloads it (`bundled:<id>` or its GitHub source
//! both name it) and refuses it unless the commit and every byte match; installing then prepares
//! it in mod-owned storage like any other mod.
//!
//! A catalog mod keeps the `bundled:<id>` source its installs have always had, so existing
//! installs, bindings and fingerprints stay exactly as they were.
use super::{error, github, library::Bundle, manifest};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct FileMeta {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Entry {
    pub id: String,
    /// `github.com/owner/repo`
    pub repo: String,
    #[serde(rename = "ref")]
    pub reference: String,
    /// The exact commit the ref named when this entry was reviewed; a moved tag is refused.
    pub commit: String,
    pub fingerprint: String,
    pub files: Vec<FileMeta>,
}

impl Entry {
    /// `github.com/owner/repo@ref`
    pub fn github_source(&self) -> String {
        format!("{}@{}", self.repo, self.reference)
    }
    pub fn source(&self) -> String {
        format!("bundled:{}", self.id)
    }
    /// The mod's `mod.toml`, read from its pinned commit (once, then kept in mod-owned storage)
    /// and refused unless its size and hash are the pinned ones.
    pub fn manifest(&self) -> Result<manifest::Manifest> {
        manifest::parse(&manifest_bytes(self)?)
    }
    /// The manifest when it was already read, without touching the network.
    pub fn cached_manifest(&self) -> Option<manifest::Manifest> {
        cached(self).and_then(|b| manifest::parse(&b).ok())
    }
    fn manifest_meta(&self) -> Result<&FileMeta> {
        self.files.iter().find(|f| f.path == "mod.toml")
            .ok_or_else(|| error("invalid_mod", format!("catalog entry {} pins no mod.toml", self.id)))
    }
    /// The same shape as an installed version's public record, without its contents.
    pub fn public(&self) -> Result<Value> {
        Ok(json!({"id": self.id, "version": self.manifest()?.version, "fingerprint": self.fingerprint,
            "manifest": self.manifest()?, "source": self.source(), "installed_ms": 0, "files": self.files,
            "pin": {"repo": self.repo, "ref": self.reference, "commit": self.commit},
            "skills": self.skill_names()}))
    }
    /// The skills a recipe's `add_skills` steps hand to the harness, read from the reviewed file
    /// list, so the Mods list can name them before the mod is downloaded.
    pub fn skill_names(&self) -> Vec<String> {
        let Some(set) = self.manifest().ok().and_then(|m| m.hooks).and_then(|h| super::hooks::steps(&h).ok()) else { return Vec::new() };
        let mut names = std::collections::BTreeSet::new();
        for step in set.get("before_launch").into_iter().flatten().filter(|s| s.action == "add_skills") {
            let dir = super::hooks::source_key(step.source.as_deref(), step.dir.as_deref().unwrap_or(""));
            let prefix = format!("{}/", dir.trim_end_matches('/'));
            for f in &self.files {
                if let Some((name, "SKILL.md")) = f.path.strip_prefix(&prefix).and_then(|r| r.split_once('/')) {
                    if step.only.is_empty() || step.only.iter().any(|o| o == name) { names.insert(name.to_string()); }
                }
            }
        }
        names.into_iter().collect()
    }
    fn total_bytes(&self) -> usize {
        self.files.iter().map(|f| f.bytes as usize).sum()
    }
}

/// The catalog compiled into the daemon. A test daemon whose GitHub is a local stand-in
/// (`OVERSEER_TEST_GITHUB_BASE`) reads its stand-in catalog from `OVERSEER_TEST_MOD_CATALOG`.
pub fn entries() -> Vec<Entry> {
    let text = match (crate::test_hooks::var_os("OVERSEER_TEST_GITHUB_BASE"), crate::test_hooks::var_os("OVERSEER_TEST_MOD_CATALOG")) {
        (Some(_), Some(path)) => std::fs::read_to_string(path).unwrap_or_default(),
        _ => include_str!("catalog.json").to_string(),
    };
    let entries: Vec<Entry> = serde_json::from_str(&text).unwrap_or_default();
    entries.into_iter()
        // The pinned RTK build is qualified only on Apple silicon.
        .filter(|e| e.id != "less-tool-noise" || cfg!(all(target_os = "macos", target_arch = "aarch64")))
        .collect()
}
pub fn find(id: &str) -> Option<Entry> {
    entries().into_iter().find(|e| e.id == id)
}
/// The catalog entry a pasted GitHub source names exactly (same repository, folder and ref).
pub fn matching(src: &github::Source) -> Option<Entry> {
    let repo = format!("github.com/{}/{}", src.owner, src.repo);
    entries().into_iter().find(|e| e.repo.eq_ignore_ascii_case(&repo) && src.path.is_empty() && e.reference == src.reference)
}
/// Every catalog mod as the Mods list shows it before it is installed. A `mod.toml` not read yet
/// is read now (the daemon also reads them in the background when it starts); one that cannot be
/// read (offline, or no GitHub login that can read the repository) leaves its mod out of the list
/// and is retried a minute later, not on every list.
pub fn available() -> Result<Vec<Value>> {
    Ok(entries().iter().filter(|e| e.cached_manifest().is_some() || try_manifest(e)).filter_map(|e| e.public().ok()).collect())
}
static FAILED: std::sync::Mutex<std::collections::BTreeMap<String, std::time::Instant>> = std::sync::Mutex::new(std::collections::BTreeMap::new());
fn try_manifest(entry: &Entry) -> bool {
    if FAILED.lock().unwrap().get(&entry.fingerprint).is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(60)) {
        return false;
    }
    match manifest_bytes(entry) {
        Ok(_) => true,
        Err(e) => {
            crate::log(&format!("mods: {} description deferred: {e}", entry.id));
            FAILED.lock().unwrap().insert(entry.fingerprint.clone(), std::time::Instant::now());
            false
        }
    }
}

static MANIFESTS: std::sync::Mutex<std::collections::BTreeMap<String, Vec<u8>>> = std::sync::Mutex::new(std::collections::BTreeMap::new());

fn manifest_cache(entry: &Entry) -> std::path::PathBuf {
    crate::paths::mods_dir().join("catalog").join(format!("{}.toml", entry.fingerprint))
}
fn matches_pin(entry: &Entry, bytes: &[u8]) -> bool {
    use sha2::{Digest, Sha256};
    entry.manifest_meta().is_ok_and(|m| m.bytes as usize == bytes.len() && format!("{:x}", Sha256::digest(bytes)) == m.sha256)
}
fn cached(entry: &Entry) -> Option<Vec<u8>> {
    if let Some(b) = MANIFESTS.lock().unwrap().get(&entry.fingerprint) {
        return Some(b.clone());
    }
    let bytes = std::fs::read(manifest_cache(entry)).ok().filter(|b| matches_pin(entry, b))?;
    MANIFESTS.lock().unwrap().insert(entry.fingerprint.clone(), bytes.clone());
    Some(bytes)
}
fn manifest_bytes(entry: &Entry) -> Result<Vec<u8>> {
    if let Some(bytes) = cached(entry) {
        return Ok(bytes);
    }
    let mut src = github::parse(&entry.github_source())
        .ok_or_else(|| error("invalid_mod", "catalog source is not a GitHub source"))??;
    src.reference = entry.commit.clone();
    let fetch = crate::paths::mods_dir().join("fetch");
    crate::paths::ensure_private_dir(&fetch)?;
    let scratch = fetch.join(uuid::Uuid::new_v4().simple().to_string());
    struct Clean(std::path::PathBuf);
    impl Drop for Clean { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }
    let _clean = Clean(scratch.clone());
    let tree = github::fetch_tree(&src, &scratch)?;
    if tree.commit != entry.commit {
        return Err(error("mod_changed", format!("{} did not serve the reviewed commit {}", entry.repo, entry.commit)));
    }
    let bytes = tree.read("mod.toml", manifest::MANIFEST_LIMIT)?;
    if !matches_pin(entry, &bytes) {
        return Err(error("mod_changed", format!("{}'s mod.toml at {} is not the reviewed one", entry.repo, entry.commit)));
    }
    let path = manifest_cache(entry);
    if crate::paths::ensure_private_dir(path.parent().unwrap()).is_ok() {
        let _ = std::fs::write(&path, &bytes);
    }
    MANIFESTS.lock().unwrap().insert(entry.fingerprint.clone(), bytes.clone());
    Ok(bytes)
}
/// Reads every catalog mod's `mod.toml` that is not kept yet, so the Mods list can describe it.
/// Returns the ids still unread (offline, or no GitHub login that can read the repository).
pub fn prefetch_manifests() -> Vec<String> {
    entries().iter().filter(|e| e.cached_manifest().is_none() && !try_manifest(e)).map(|e| e.id.clone()).collect()
}

/// Downloads a catalog mod from its repository into a private scratch folder and checks it is
/// exactly the reviewed one: the tag still names the reviewed commit and the files have the
/// reviewed fingerprint. Programs inside are then checked against their own pinned digests when
/// the bundle is built.
pub fn download(entry: &Entry) -> Result<Bundle> {
    let mut src = github::parse(&entry.github_source())
        .ok_or_else(|| error("invalid_mod", "catalog source is not a GitHub source"))??;
    // Fetch the reviewed commit itself, so a ref that moved on (a branch the mod follows, or a
    // re-pointed tag) still installs exactly what was reviewed; newer commits are updates.
    let reference = std::mem::replace(&mut src.reference, entry.commit.clone());
    let budget = github::ORDINARY_BUDGET.max(entry.total_bytes() + 64 * 1024);
    let mut bundle = super::library::from_github(&src, entry.source(), budget, None)?;
    let mut pin = bundle.pin.take().ok_or_else(|| error("mod_changed", "no pin"))?;
    if pin.commit != entry.commit {
        return Err(error("mod_changed", format!("{} did not serve the reviewed commit {}", entry.repo, entry.commit)));
    }
    if bundle.fingerprint != entry.fingerprint || bundle.manifest.id != entry.id {
        return Err(error("mod_changed", format!("{} at {} does not match the reviewed files; Overseer installs only the reviewed fingerprint", entry.repo, entry.commit)));
    }
    pin.reference = reference;
    bundle.pin = Some(pin);
    Ok(bundle)
}

// ---------------------------------------------------------------------------------------------
// Updates: a GitHub mod's ref may name a newer commit than the one installed. The Mods list says
// so; the owner previews the update as a diff and it applies only on accept. Never automatic.
// ---------------------------------------------------------------------------------------------

static UPDATES: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());

/// Checks each installed GitHub mod's ref (its newest installed version per mod) and remembers
/// which name a newer commit. Reads ref lists only.
pub fn check_updates(installed: &[Bundle]) -> Vec<Value> {
    let mut newest: std::collections::BTreeMap<&str, &Bundle> = Default::default();
    for v in installed.iter().filter(|v| v.pin.is_some()) {
        let keep = newest.get(v.manifest.id.as_str()).is_none_or(|n| v.installed_ms > n.installed_ms);
        if keep { newest.insert(&v.manifest.id, v); }
    }
    let mut found = Vec::new();
    // Schema 3 recipes: per source, and only when a file the mod uses changed.
    for v in installed.iter().filter(|v| v.lock().is_some()) {
        if installed.iter().any(|o| o.manifest.id == v.manifest.id && o.installed_ms > v.installed_ms) { continue }
        match super::sources::check(v) {
            Ok(mut u) => found.append(&mut u),
            Err(e) => crate::log(&format!("mods: update check for {} deferred: {e}", v.manifest.id)),
        }
    }
    for (id, v) in newest {
        if v.lock().is_some() { continue }
        let pin = v.pin.as_ref().unwrap();
        let source = format!("{}{}@{}", pin.repo, if pin.path.is_empty() { String::new() } else { format!("/{}", pin.path) }, pin.reference);
        let Some(Ok(src)) = github::parse(&source) else { continue };
        match github::remote_commit(&src) {
            Ok(commit) if commit != pin.commit => found.push(json!({"mod_id": id, "fingerprint": v.fingerprint,
                "source": source, "ref": pin.reference, "installed_commit": pin.commit, "commit": commit})),
            Ok(_) => {}
            Err(e) => crate::log(&format!("mods: update check for {id} deferred: {e}")),
        }
    }
    *UPDATES.lock().unwrap() = found.clone();
    found
}
/// The updates the last check found, plus catalog mods whose newest install is older than the
/// catalog's reviewed pin (a new Overseer release moved the pin); those need no network.
pub fn updates(installed: &[Bundle]) -> Vec<Value> {
    let mut found = UPDATES.lock().unwrap().clone();
    for entry in entries() {
        let Some(newest) = installed.iter().filter(|v| v.manifest.id == entry.id).max_by_key(|v| v.installed_ms) else { continue };
        if newest.source != entry.source() || newest.fingerprint == entry.fingerprint
            || installed.iter().any(|v| v.fingerprint == entry.fingerprint) {
            continue;
        }
        found.retain(|u| u["mod_id"] != entry.id.as_str());
        found.push(json!({"mod_id": entry.id, "fingerprint": newest.fingerprint, "source": entry.github_source(),
            "ref": entry.reference, "installed_commit": newest.pin.as_ref().map(|p| p.commit.clone()), "commit": entry.commit}));
    }
    found
}
