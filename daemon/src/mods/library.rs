use super::{
    advance, error, expect_revision,
    manifest::{self, Manifest},
    revision, text,
};
use crate::{
    daemon::{now, Daemon},
    paths,
    store::Store,
};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::Read,
    os::unix::{
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawFd, FromRawFd},
    },
    path::Path,
    sync::{Arc, Mutex},
};
pub(super) static FILE_OPERATIONS: Mutex<()> = Mutex::new(());

/// Only private database content contains artifact bytes. Public projections
/// expose path, size and digest; binary data never becomes text guidance.
#[derive(Clone, Debug, Serialize)]
pub struct BinaryArtifact {
    pub path: String,
    #[serde(with = "artifact_bytes")]
    pub bytes: Vec<u8>,
}
mod artifact_bytes {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde::Serializer;
    pub fn serialize<S: Serializer>(bytes: &[u8], serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&STANDARD.encode(bytes))
    }
}
#[derive(Clone, Debug, Serialize)]
pub struct Bundle {
    pub manifest: Manifest,
    pub fingerprint: String,
    pub source: String,
    pub installed_ms: i64,
    pub files: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artifact: Option<BinaryArtifact>,
    /// A GitHub mod's exact source: repository, folder, the ref the owner pasted and the commit it
    /// named at preview (MODHOOK-AC-01). The fingerprint still covers every file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<super::github::Pin>,
}

#[derive(Deserialize)]
struct StoredArtifact {
    path: String,
    bytes: String,
}
#[derive(Deserialize)]
struct StoredBundle {
    manifest: Manifest,
    fingerprint: String,
    source: String,
    installed_ms: i64,
    files: BTreeMap<String, String>,
    #[serde(default)]
    artifact: Option<StoredArtifact>,
    #[serde(default)]
    pin: Option<super::github::Pin>,
}
impl<'de> Deserialize<'de> for Bundle {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let stored = StoredBundle::deserialize(deserializer)?;
        let limit = artifact_limit(&stored.manifest, &stored.source);
        let artifact = stored
            .artifact
            .map(|artifact| {
                if artifact.bytes.len() > ((limit + 2) / 3) * 4 {
                    return Err(serde::de::Error::custom(
                        "artifact exceeds its private byte budget",
                    ));
                }
                let bytes = STANDARD
                    .decode(artifact.bytes)
                    .map_err(|_| serde::de::Error::custom("invalid private artifact encoding"))?;
                if bytes.len() > limit {
                    return Err(serde::de::Error::custom(
                        "artifact exceeds its private byte budget",
                    ));
                }
                Ok(BinaryArtifact {
                    path: artifact.path,
                    bytes,
                })
            })
            .transpose()?;
        Ok(Self {
            manifest: stored.manifest,
            fingerprint: stored.fingerprint,
            source: stored.source,
            installed_ms: stored.installed_ms,
            files: stored.files,
            artifact,
            pin: stored.pin,
        })
    }
}
impl Bundle {
    pub fn public(&self) -> Value {
        let mut files: Vec<Value> = self.files.iter().map(|(path,text)|
            json!({"path":path,"bytes":text.len(),"sha256":format!("{:x}",Sha256::digest(text.as_bytes()))})).collect();
        if let Some(artifact) = &self.artifact {
            files.push(json!({"path":artifact.path,"bytes":artifact.bytes.len(),
                "sha256":format!("{:x}",Sha256::digest(&artifact.bytes))}));
        }
        let lock = self.lock();
        for (key, blob) in lock.as_ref().map(|l| l.blobs.clone()).unwrap_or_default() {
            files.push(json!({"path": key, "bytes": blob.bytes, "sha256": blob.sha256}));
        }
        files.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
        let mut out = json!({"id":self.manifest.id,"version":self.manifest.version,"fingerprint":self.fingerprint,
            "manifest":self.manifest,"source":self.source,"installed_ms":self.installed_ms,"files":files,"pin":self.pin,
            "tier": super::hooks::tier(self)});
        // Schema 3: each source with its pin (docs/rfcs/mods-recipes.md), and the skills it adds.
        if let Some(lock) = lock {
            if let Some(skills) = super::skills::skill_files(self) {
                out["skills"] = json!(skills.names);
            }
            out["sources"] = json!(lock.sources.iter().map(|(name, s)| (name.clone(), json!({"github": s.github, "commit": s.commit,
                "tag": s.tag, "track": s.track, "url": s.url, "sha256": s.sha256, "bytes": s.bytes, "platform": s.platform,
                "unavailable": s.unavailable, "files": s.files.iter().map(|f| &f.path).collect::<Vec<_>>()}))).collect::<serde_json::Map<_, _>>());
        }
        // A recipe's build: what it installed, with which pnpm, and how long it took (R7).
        if let Some(build) = super::build::summary(self) {
            out["build"] = build;
        }
        out
    }
    /// A schema 3 mod's lock: each source's pin and the files read from it.
    pub fn lock(&self) -> Option<super::sources::Lock> {
        (self.manifest.schema_version == 3).then(|| self.files.get(super::sources::LOCK_FILE))
            .flatten().and_then(|t| super::sources::Lock::parse(t).ok())
    }
    pub(super) fn from_raw(raw: BTreeMap<String, Vec<u8>>, source: String) -> Result<Self> {
        Self::from_bytes(raw, source)
    }
    /// A schema 3 recipe's resolved files (`sources::resolve`): the mod's own files it uses, each
    /// source's files under `.sources/<name>/`, and the lock. Downloaded and binary files are kept
    /// on disk (`sources::store_blob`) and may be absent here once they are stored.
    fn from_recipe(raw: BTreeMap<String, Vec<u8>>, manifest: Manifest, source: String) -> Result<Self> {
        use super::sources::{Lock, LOCK_FILE};
        let lock_text = raw.get(LOCK_FILE).and_then(|b| std::str::from_utf8(b).ok())
            .ok_or_else(|| error("invalid_mod", "a schema 3 mod is installed from its sources; its lock is missing"))?;
        let lock = Lock::parse(lock_text)?;
        if raw.len() > manifest::FILE_LIMIT + 2 || lock.blobs.len() > manifest::FILE_LIMIT {
            return Err(error("invalid_mod", "a mod uses at most 128 files"));
        }
        let exec_of = |key: &str| lock.sources.iter().any(|(n, s)| s.files.iter().any(|f| f.exec && super::hooks::source_key(Some(n), &f.path) == key));
        let mut digests: BTreeMap<String, (String, u64, bool)> = BTreeMap::new();
        let mut files = BTreeMap::new();
        let mut text_bytes = 0usize;
        for (path, bytes) in raw {
            if path == LOCK_FILE {
                files.insert(path, String::from_utf8(bytes).unwrap_or_default());
                continue;
            }
            let sha = format!("{:x}", Sha256::digest(&bytes));
            if let Some(blob) = lock.blobs.get(&path) {
                if blob.sha256 != sha || blob.bytes != bytes.len() as u64 {
                    return Err(error("mod_changed", format!("{path} does not match the mod's lock")));
                }
                digests.insert(path, (sha, blob.bytes, blob.exec));
                continue;
            }
            let limit = if path == "mod.toml" { manifest::MANIFEST_LIMIT } else { manifest::TEXT_LIMIT };
            text_bytes += bytes.len();
            if bytes.len() > limit || text_bytes > manifest::BUNDLE_LIMIT {
                return Err(error("invalid_mod", "text exceeds its 32-KiB file or 1-MiB bundle budget"));
            }
            // The recipe counts without its pins: pins are data, and what they bring is counted
            // file by file, so moving a pin that changes no used byte changes nothing.
            let sha = if path == "mod.toml" { super::sources::recipe_digest(&bytes) } else { sha };
            digests.insert(path.clone(), (sha, bytes.len() as u64, exec_of(&path)));
            files.insert(path, String::from_utf8(bytes).map_err(|_| error("invalid_mod", "the mod's own files are text"))?);
        }
        for (key, blob) in &lock.blobs {
            digests.entry(key.clone()).or_insert_with(|| (blob.sha256.clone(), blob.bytes, blob.exec));
        }
        // Every file a step needs is there, except for sources that sit out on this platform.
        let unavailable = lock.unavailable();
        let set = super::hooks::steps(manifest.hooks.as_ref().ok_or_else(|| error("invalid_mod", "a schema 3 mod needs [hooks]"))?)?;
        for step in set.values().flatten() {
            if step.source.as_ref().is_some_and(|s| unavailable.contains(s)) {
                continue;
            }
            let has = |key: &str| files.contains_key(key) || lock.blobs.contains_key(key);
            if let Some(file) = &step.file {
                let key = super::hooks::source_key(step.source.as_deref(), file);
                if !has(&key) {
                    return Err(error("invalid_mod", format!("{key} is missing from the mod's sources")));
                }
                if matches!(step.action.as_str(), "write_file" | "add_text") {
                    let text = files.get(&key).ok_or_else(|| error("invalid_mod", format!("{key} must be UTF-8 text")))?;
                    if step.action == "write_file" {
                        if let Some(why) = super::hooks::blocked_file(text) {
                            return Err(error("blocked_mod", format!("{key}: {why}; mods can never write it")));
                        }
                    }
                }
            }
            if let Some(dir) = &step.dir {
                let prefix = format!("{}/", super::hooks::source_key(step.source.as_deref(), dir).trim_end_matches('/'));
                if !files.keys().chain(lock.blobs.keys()).any(|k| k.starts_with(&prefix)) {
                    return Err(error("invalid_mod", format!("{prefix} holds no files")));
                }
                // Skills carry instructions only (as for schema 1 bundles).
                for (key, text) in files.iter().filter(|(k, _)| k.starts_with(&prefix) && k.ends_with("SKILL.md")) {
                    let front = text.strip_prefix("---").and_then(|rest| rest.split_once("\n---")).map(|(f, _)| f).unwrap_or("");
                    if front.lines().any(|l| l.trim_start().starts_with("hooks:")) {
                        return Err(error("blocked_mod", format!("{key} declares hooks; skills carry instructions only and can never run commands")));
                    }
                }
            }
        }
        let fingerprint = super::sources::fingerprint(&manifest.id, &digests, &lock);
        Ok(Self { manifest, fingerprint, source, installed_ms: 0, files, artifact: None, pin: None })
    }
    fn from_bytes(raw: BTreeMap<String, Vec<u8>>, source: String) -> Result<Self> {
        let manifest = manifest::parse(
            raw.get("mod.toml")
                .ok_or_else(|| error("invalid_mod", "missing mod.toml"))?,
        )?;
        if manifest.schema_version == 3 {
            return Self::from_recipe(raw, manifest, source);
        }
        if raw.len() > manifest::FILE_LIMIT {
            return Err(error("invalid_mod", "bundle exceeds 128 files"));
        }
        let mut declared = manifest
            .rules
            .as_ref()
            .map(|r| r.files.clone())
            .unwrap_or_default();
        if let Some(skills) = &manifest.skills {
            if raw.len() != skills.files.len() + 1 {
                return Err(error("invalid_mod", "skill bundles must pin every file except mod.toml"));
            }
            for (path, digest) in &skills.files {
                let bytes = raw.get(path).ok_or_else(|| error("invalid_mod", "pinned skill file is missing"))?;
                if format!("{:x}", Sha256::digest(bytes)) != *digest {
                    return Err(error("invalid_mod", "skill file does not match its exact SHA-256 pin"));
                }
                // Skills carry instructions only: a skill whose frontmatter declares Claude Code
                // hooks would run commands, so it is refused here, before anything is installed.
                if path.ends_with("SKILL.md") {
                    let text = String::from_utf8_lossy(bytes);
                    let front = text.strip_prefix("---").and_then(|rest| rest.split_once("\n---")).map(|(f, _)| f).unwrap_or("");
                    if front.lines().any(|l| l.trim_start().starts_with("hooks:")) {
                        return Err(error("blocked_mod", format!("{path} declares hooks; skills carry instructions only and can never run commands")));
                    }
                }
            }
        }
        if let Some(style) = &manifest.style {
            declared.push(style.file.clone());
        }
        if let Some(context) = &manifest.context {
            declared.push(context.package_json.clone());
            declared.push(context.package_lock.clone());
        }
        for file in declared {
            if !raw.contains_key(&file) {
                return Err(error("invalid_mod", format!("missing text file {file}")));
            }
        }
        // A schema 2 hook mod: its steps' files are checked here; at most one binary program,
        // pinned by the bundle's fingerprint (the digest below is of its exact bytes).
        let hook_binary = match &manifest.hooks {
            Some(hooks) if manifest.schema_version == 2 => {
                let set = super::hooks::steps(hooks)?;
                super::hooks::check_bundle(&set, &raw)?;
                super::hooks::binary_program(&set, &raw)
                    .map(|path| { let digest = format!("{:x}", Sha256::digest(&raw[&path])); (path, digest) })
            }
            _ => None,
        };
        let artifact_pin = manifest
            .program
            .as_ref()
            .map(|program| (program.artifact.as_str(), program.sha256.as_str(), "program"))
            .or_else(|| hook_binary.as_ref().map(|(path, digest)| (path.as_str(), digest.as_str(), "program")))
            .or_else(|| {
                manifest.context.as_ref().map(|context| {
                    (context.artifact.as_str(), context.sha256.as_str(), "context")
                })
            });
        let artifact = if let Some((artifact_path, artifact_sha256, kind)) = artifact_pin {
            let bytes = raw
                .get(artifact_path)
                .ok_or_else(|| error("invalid_mod", format!("declared {kind} artifact is missing")))?;
            let artifact_limit = artifact_limit(&manifest, &source);
            if bytes.is_empty() || bytes.len() > artifact_limit {
                return Err(error(
                    "invalid_mod",
                    format!(
                        "{kind} artifact must contain 1 byte to {} MiB",
                        artifact_limit / 1024 / 1024
                    ),
                ));
            }
            if format!("{:x}", Sha256::digest(bytes)) != artifact_sha256 {
                return Err(error(
                    "invalid_mod",
                    format!("{kind} artifact does not match its exact SHA-256 pin"),
                ));
            }
            Some(BinaryArtifact {
                path: artifact_path.to_string(),
                bytes: bytes.clone(),
            })
        } else {
            None
        };
        if let Some(context) = &manifest.context {
            for (path, expected) in [
                (&context.package_json, &context.package_json_sha256),
                (&context.package_lock, &context.package_lock_sha256),
            ] {
                let bytes = raw
                    .get(path)
                    .ok_or_else(|| error("invalid_mod", "declared context package input is missing"))?;
                if format!("{:x}", Sha256::digest(bytes)) != *expected {
                    return Err(error(
                        "invalid_mod",
                        "context package input does not match its exact SHA-256 pin",
                    ));
                }
            }
        }
        let mut hash = Sha256::new();
        let mut files = BTreeMap::new();
        let mut text_bytes = 0;
        for (path, bytes) in raw {
            // Keep the existing text-only fingerprint framing byte-for-byte.
            hash.update((path.len() as u64).to_be_bytes());
            hash.update(path.as_bytes());
            hash.update((bytes.len() as u64).to_be_bytes());
            hash.update(&bytes);
            if artifact.as_ref().is_some_and(|a| a.path == path) {
                continue;
            }
            let limit = if path == "mod.toml" {
                manifest::MANIFEST_LIMIT
            } else if manifest.context.as_ref().is_some_and(|context| {
                path == context.package_json || path == context.package_lock
            }) {
                // Context dependency metadata is executable installation input,
                // pinned by its own digest and still covered by the 1-MiB bundle
                // budget. It may be larger than optional prose guidance.
                manifest::MANIFEST_LIMIT
            } else {
                manifest::TEXT_LIMIT
            };
            text_bytes += bytes.len();
            if bytes.len() > limit || text_bytes > manifest::BUNDLE_LIMIT {
                return Err(error(
                    "invalid_mod",
                    "text exceeds its 32-KiB file or 1-MiB bundle budget",
                ));
            }
            files.insert(
                path,
                String::from_utf8(bytes).map_err(|_| {
                    error(
                        "invalid_mod",
                        "only the declared executable artifact may contain binary bytes",
                    )
                })?,
            );
        }
        Ok(Self {
            manifest,
            fingerprint: format!("{:x}", hash.finalize()),
            source,
            installed_ms: 0,
            files,
            artifact,
            pin: None,
        })
    }
    pub(super) fn verify_private(&self) -> Result<()> {
        let mut raw: BTreeMap<String, Vec<u8>> = self
            .files
            .iter()
            .map(|(p, t)| (p.clone(), t.as_bytes().to_vec()))
            .collect();
        if let Some(a) = &self.artifact {
            if raw.insert(a.path.clone(), a.bytes.clone()).is_some() {
                return Err(error(
                    "mod_changed",
                    "private artifact overlaps a text file",
                ));
            }
        }
        let actual = Self::from_bytes(raw, self.source.clone())?;
        if actual.fingerprint != self.fingerprint
            || serde_json::to_value(&actual.manifest)? != serde_json::to_value(&self.manifest)?
        {
            return Err(error(
                "mod_changed",
                "private preview does not match its original fingerprint",
            ));
        }
        Ok(())
    }
}

/// The program a mod uses to replace tool results: schema 1 `[program]`, or a schema 3 recipe's
/// `tool_result` run step with `output = "result"` whose program is a file of one of its sources
/// (recipes RFC, R6). Steps for another platform sit out.
pub fn result_program(bundle: &Bundle) -> Option<manifest::Program> {
    if let Some(p) = &bundle.manifest.program {
        return Some(p.clone());
    }
    let lock = bundle.lock()?;
    let set = super::hooks::steps(bundle.manifest.hooks.as_ref()?).ok()?;
    let unavailable = lock.unavailable();
    let step = set.get("tool_result").into_iter().flatten()
        .find(|s| s.action == "run" && s.output.as_deref() == Some("result") && s.interpreter.is_none()
            && !s.source.as_ref().is_some_and(|n| unavailable.contains(n)))?;
    let key = super::hooks::source_key(step.source.as_deref(), step.file.as_deref()?);
    let blob = lock.blobs.get(&key)?;
    let when = step.when.clone();
    Some(manifest::Program {
        artifact: key,
        sha256: blob.sha256.clone(),
        source: "recipe".into(),
        recipe: manifest::ProgramRecipe::Step {
            args: step.args.clone(),
            raw: step.stdin.as_deref() == Some("raw"),
            tool: when.as_ref().map(|w| w.tool.clone()).unwrap_or_else(|| "bash".into()),
            command: when.and_then(|w| w.command),
            env: step.env.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        },
        permission_profile: manifest::PermissionProfile::IsolatedStdinV1,
        dependencies: Vec::new(),
    })
}
/// A program a step runs directly is at most 32 MiB (recipes RFC).
const RECIPE_PROGRAM_LIMIT: usize = 32 * 1024 * 1024;

pub(super) fn artifact_limit(manifest: &Manifest, source: &str) -> usize {
    if manifest.schema_version == 3 {
        return RECIPE_PROGRAM_LIMIT;
    }
    let _ = source;
    manifest::ARTIFACT_LIMIT
}
/// The installed versions this build can use. An install it cannot read (one an older Overseer
/// saved in a shape this build no longer accepts) and one with a `[context]` provider (this build
/// installs none: `trail::install_runtime` refuses them) sit out like a mod that is not
/// installed, so the catalog offers the mod again. Nothing errors and the row is left as it is.
pub fn versions(store: &Store) -> Result<Vec<Bundle>> {
    let mut stmt = store
        .conn
        .prepare("SELECT content FROM mod_versions WHERE retiring_ms IS NULL ORDER BY mod_id,fingerprint")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut usable = Vec::new();
    for row in rows {
        if let Ok(bundle) = serde_json::from_str::<Bundle>(&row?) {
            if bundle.manifest.context.is_none() {
                usable.push(bundle);
            }
        }
    }
    Ok(usable)
}

/// Flagship catalog mods: on for all agents (and Overseer) by default, switchable like any
/// binding (Overtune). The daemon downloads and installs them when it starts (AC-329); until one
/// is installed its default switch sits out like any missing mod.
pub const FLAGSHIP: &[&str] = &["overtune"];
pub fn is_flagship_id(id: &str) -> bool {
    FLAGSHIP.contains(&id)
}
/// The flagship catalog entries (their content, manifest included, arrives on download).
pub fn flagship() -> Vec<super::catalog::Entry> {
    super::catalog::entries().into_iter().filter(|e| is_flagship_id(&e.id)).collect()
}
/// Whether flagship mods are on by default. Test daemons turn this off
/// (`OVERSEER_TEST_FLAGSHIP_DEFAULTS=off`), as do the daemon's unit tests; there Overtune is an
/// ordinary catalog mod. `daemon/tests/mods_overtune.rs` covers it on.
pub fn flagship_active() -> bool {
    !cfg!(test) && crate::test_hooks::var("OVERSEER_TEST_FLAGSHIP_DEFAULTS").as_deref() != Ok("off")
}

/// Installed versions plus the built-in harness-settings mods, which are never stored.
pub fn resolvable(store: &Store) -> Result<Vec<Bundle>> {
    let mut versions = versions(store)?;
    versions.extend(super::builtin::bundles());
    Ok(versions)
}

/// Downloads and installs every flagship mod that is not installed yet, exactly as the owner's
/// switch would (preview, then install of that reviewed fingerprint). Returns the ids installed.
pub fn ensure_flagship(d: &Arc<Daemon>) -> Result<Vec<String>> {
    let mut done = Vec::new();
    if !flagship_active() {
        return Ok(done);
    }
    for entry in flagship() {
        let installed = versions(&d.store.lock().unwrap())?.iter().any(|v| v.manifest.id == entry.id);
        if installed {
            continue;
        }
        let preview = preview(d, &json!({"source": entry.source(), "operation": "install"}))?;
        install(d, &json!({"preview_id": preview["id"], "fingerprint": preview["fingerprint"], "confirm": true}))?;
        done.push(entry.id.clone());
    }
    Ok(done)
}
/// Keeps trying `ensure_flagship` in the background (offline, or before `gh auth login`) until
/// every flagship mod is installed. Never blocks the daemon.
pub fn start_flagship(d: &Arc<Daemon>) {
    if !flagship_active() {
        return;
    }
    let weak = Arc::downgrade(d);
    let _ = std::thread::Builder::new().name("mods-flagship".into()).spawn(move || {
        let mut wait = std::time::Duration::from_secs(60);
        loop {
            let Some(d) = weak.upgrade() else { return };
            match ensure_flagship(&d) {
                Ok(ids) => {
                    if !ids.is_empty() {
                        crate::log(&format!("mods: installed {} from the catalog", ids.join(", ")));
                    }
                    return;
                }
                Err(e) => crate::log(&format!("mods: flagship download deferred: {e}")),
            }
            drop(d);
            std::thread::sleep(wait);
            wait = (wait * 2).min(std::time::Duration::from_secs(3600));
        }
    });
}

/// Catalog mods from their fixture stand-ins (`fixtures/mods/catalog`), for the daemon's own unit
/// tests. The daemon itself never reads these.
#[cfg(test)]
pub(super) fn bundled() -> Result<Vec<Bundle>> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                walk(root, &path, out);
            } else {
                out.insert(path.strip_prefix(root).unwrap().display().to_string(), fs::read(&path).unwrap());
            }
        }
    }
    // The synthetic catalog stand-ins that need no other source, and a schema 1 skills bundle
    // over the synthetic upstream skills.
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/mods");
    let manifests: BTreeMap<String, String> = serde_json::from_slice(&fs::read(fixtures.join("catalog-manifests.json"))?)?;
    let mut bundles = Vec::new();
    for id in ["caveman", "clear-prose", "overtune"] {
        let mut files = BTreeMap::new();
        let dir = fixtures.join("catalog").join(id);
        walk(&dir, &dir, &mut files);
        files.insert("mod.toml".into(), manifests[id].clone().into_bytes());
        let manifest = manifest::parse(&files["mod.toml"])?;
        if manifest.schema_version == 3 {
            files = super::sources::resolve(&manifest, super::sources::SelfFiles::Map(&files), &BTreeMap::new())?;
        }
        bundles.push(Bundle::from_bytes(files, format!("bundled:{id}"))?);
    }
    let dir = fixtures.join("upstream/tstack");
    let mut files = BTreeMap::new();
    walk(&dir, &dir, &mut files);

    let mut text = String::from("schema_version=1\nid='skills-sample'\nname='Skills sample'\nversion='1'\nsummary='Fixture skills'\nsource='fixture'\n\n[skills.files]\n");
    for (path, bytes) in &files {
        text += &format!("'{path}'='{:x}'\n", Sha256::digest(bytes));
    }
    for path in files.keys() {
        if let Some(name) = path.strip_prefix("skills/").and_then(|r| r.strip_suffix("/SKILL.md")) {
            text += &format!("\n[[skills.entries]]\nname='{name}'\nentrypoint='{path}'\n");
            if name == "babysit-pr" { text += "helpers=['skills/babysit-pr/scripts/pr-wait']\n"; }
        }
    }
    files.insert("mod.toml".into(), text.into_bytes());
    bundles.push(Bundle::from_bytes(files, dir.display().to_string())?);
    Ok(bundles)
}

// Every traversal and read is anchored to an already-open directory. No-follow
// openat prevents a source-directory race from importing files outside the bundle.
fn read_tree(
    dir: &File,
    prefix: &str,
    files: &mut BTreeMap<String, Vec<u8>>,
    total: &mut usize,
    visited: &mut usize,
    private_artifact: Option<(&str, usize)>,
) -> Result<()> {
    struct Directory(*mut libc::DIR);
    impl Drop for Directory {
        fn drop(&mut self) {
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
    let fd = unsafe { libc::dup(dir.as_raw_fd()) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let raw = unsafe { libc::fdopendir(fd) };
    if raw.is_null() {
        unsafe {
            libc::close(fd);
        }
        return Err(std::io::Error::last_os_error().into());
    }
    let entries = Directory(raw);
    loop {
        let entry = unsafe { libc::readdir(entries.0) };
        if entry.is_null() {
            break;
        }
        let name = unsafe { std::ffi::CStr::from_ptr((*entry).d_name.as_ptr()) };
        let bytes = name.to_bytes();
        if bytes == b"." || bytes == b".." {
            continue;
        }
        *visited += 1;
        if *visited > 256 {
            return Err(error(
                "invalid_mod",
                "bundle exceeds 256 total files and directories",
            ));
        }
        let name_text = std::str::from_utf8(bytes)
            .map_err(|_| error("invalid_mod", "file names must be UTF-8"))?;
        let path = format!("{prefix}{name_text}");
        manifest::relative(&path)?;
        let child = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if child < 0 {
            return Err(error(
                "invalid_mod",
                format!("cannot import {path}: symlinks and unreadable files are refused"),
            ));
        }
        let file = unsafe { File::from_raw_fd(child) };
        let meta = file.metadata()?;
        if meta.is_dir() {
            // Bound directory depth even for trees containing no regular files.
            if path.split('/').count() > 16 {
                return Err(error("invalid_mod", "bundle directories are too deep"));
            }
            read_tree(
                &file,
                &format!("{path}/"),
                files,
                total,
                visited,
                private_artifact,
            )?;
        } else if meta.is_file() {
            if private_artifact.is_some_and(|(artifact, _)| artifact == path)
                && (meta.uid() != unsafe { libc::geteuid() }
                    || meta.mode() & 0o777 != 0o500
                    || meta.nlink() != 1)
            {
                return Err(error(
                    "mod_changed",
                    "reviewed artifact must remain a private read-only regular file",
                ));
            }
            if files.len() >= manifest::FILE_LIMIT {
                return Err(error("invalid_mod", "bundle exceeds 128 files"));
            }
            let limit = if path == "mod.toml" {
                manifest::MANIFEST_LIMIT
            } else if let Some((_, limit)) =
                private_artifact.filter(|(artifact, _)| *artifact == path)
            {
                limit
            } else {
                manifest::ARTIFACT_LIMIT
            };
            let mut data = Vec::new();
            file.take((limit + 1) as u64).read_to_end(&mut data)?;
            if data.len() > limit {
                return Err(error(
                    "invalid_mod",
                    format!("file {path} exceeds its size limit"),
                ));
            }
            *total += data.len();
            let artifact_budget = private_artifact
                .map(|(_, limit)| limit)
                .unwrap_or(manifest::ARTIFACT_BUNDLE_LIMIT);
            if *total > manifest::BUNDLE_LIMIT + artifact_budget {
                return Err(error(
                    "invalid_mod",
                    "bundle exceeds separate text and artifact budgets",
                ));
            }
            files.insert(path, data);
        } else {
            return Err(error("invalid_mod", "special files are refused"));
        }
    }
    Ok(())
}

fn import(source: &str, operation: &str) -> Result<Bundle> {
    if let Some(parsed) = super::github::parse(source) {
        let src = parsed?;
        // A catalog mod's own repository and tag: downloaded and checked like `bundled:<id>`.
        if let Some(entry) = super::catalog::matching(&src).filter(|_| operation != "update") {
            return super::catalog::download(&entry);
        }
        let canonical = format!("github.com/{}/{}{}@{}", src.owner, src.repo, if src.path.is_empty() { String::new() } else { format!("/{}", src.path) }, src.reference);
        return from_github(&src, canonical, super::github::ORDINARY_BUDGET, None);
    }
    if let Some(id) = source.strip_prefix("bundled:") {
        let entry = super::catalog::find(id).ok_or_else(|| error("invalid_mod", format!("unknown bundled mod: {id}")))?;
        return super::catalog::download(&entry);
    }
    let path = Path::new(source);
    if !path.is_absolute() {
        return Err(error(
            "invalid_mod",
            "source must be an absolute folder or a known bundled mod",
        ));
    }
    if fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(error("invalid_mod", "source cannot be a symlink"));
    }
    let path = fs::canonicalize(path)?;
    // Open every source component with no-follow, including ancestor directories.
    let mut dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open("/")?;
    for component in path.components().skip(1) {
        let std::path::Component::Normal(name) = component else {
            return Err(error("invalid_mod", "source path has invalid components"));
        };
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::CString::new(name.as_bytes())?;
        let fd = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(error(
                "invalid_mod",
                "source folders cannot contain symlinks",
            ));
        }
        dir = unsafe { File::from_raw_fd(fd) };
    }
    let mut files = BTreeMap::new();
    let mut total = 0;
    read_tree(&dir, "", &mut files, &mut total, &mut 0, None)?;
    let manifest = manifest::parse(files.get("mod.toml").ok_or_else(|| error("invalid_mod", "missing mod.toml"))?)?;
    if manifest.schema_version == 3 {
        // A recipe: only the files it uses from the folder, and each source at its pin.
        let raw = super::sources::resolve(&manifest, super::sources::SelfFiles::Map(&files), manifest.sources.as_ref().unwrap_or(&BTreeMap::new()))?;
        return Bundle::from_bytes(raw, source.into());
    }
    Bundle::from_bytes(files, source.into())
}

/// `overseerd mod-lock <source>`: a mod's id, version, fingerprint, files and lock, resolved in a
/// private throwaway home (never a daemon's), for scripts/mod-catalog.
pub fn lock_of(source: &str) -> Result<Value> {
    let home = tempfile::Builder::new().prefix("ovs-mod-lock-").tempdir()?;
    std::env::set_var("OVERSEER_HOME", home.path());
    paths::ensure_private_dir(&paths::mods_dir())?;
    let bundle = import(source, "install")?;
    let mut out = bundle.public();
    out["manifest_text"] = json!(bundle.files.get("mod.toml"));
    out["lock"] = json!(bundle.lock());
    Ok(out)
}

/// A mod from a GitHub repository at a ref: a schema 3 recipe reads only the files it uses (and
/// its sources); an older mod is the whole folder. `pins` replaces the recipe's source pins (an
/// accepted or previewed source update).
pub(super) fn from_github(src: &super::github::Source, label: String, budget: usize,
    pins: Option<&BTreeMap<String, super::sources::SourceSpec>>) -> Result<Bundle> {
    let scratch = paths::mods_dir().join("fetch").join(uuid::Uuid::new_v4().simple().to_string());
    struct Clean(std::path::PathBuf);
    impl Drop for Clean { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    let _clean = Clean(scratch.clone());
    paths::ensure_private_dir(&paths::mods_dir().join("fetch"))?;
    let tree = super::github::fetch_tree(src, &scratch)?;
    let manifest = manifest::parse(&tree.read("mod.toml", manifest::MANIFEST_LIMIT)?)?;
    let raw = if manifest.schema_version == 3 {
        let declared = manifest.sources.clone().unwrap_or_default();
        super::sources::resolve(&manifest, super::sources::SelfFiles::Tree(&tree), pins.unwrap_or(&declared))?
    } else {
        let mut files = BTreeMap::new();
        let mut total = 0usize;
        for name in tree.entries.keys() {
            if files.len() >= manifest::FILE_LIMIT {
                return Err(error("invalid_mod", "bundle exceeds 128 files"));
            }
            let bytes = tree.read(name, budget.saturating_sub(total))?;
            total += bytes.len();
            if total > budget {
                return Err(error("invalid_mod", "the mod's files exceed the bundle budget"));
            }
            files.insert(name.to_string(), bytes);
        }
        files
    };
    let mut bundle = Bundle::from_bytes(raw, label)?;
    bundle.pin = Some(tree.pin(src));
    Ok(bundle)
}

/// Managed trees are rooted at the existing private daemon data directory.
/// Canonicalization resolves trusted OS aliases only; all managed components
/// are then opened/created relative to that pinned descriptor, never followed.
pub(super) fn private_directory(path: &Path, create: bool) -> Result<File> {
    let home = paths::data_dir();
    let relative = path
        .strip_prefix(&home)
        .map_err(|_| error("invalid_mod", "staging must stay inside daemon storage"))?;
    let home_metadata = fs::symlink_metadata(&home)?;
    if home_metadata.file_type().is_symlink() {
        return Err(error("invalid_mod", "daemon storage cannot be a symlink"));
    }
    let canonical = fs::canonicalize(&home)?;
    let mut dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open("/")?;
    for c in canonical.components().skip(1) {
        let std::path::Component::Normal(c) = c else {
            return Err(error("invalid_mod", "invalid storage root"));
        };
        dir = child_directory(&dir, c, false, false)?;
    }
    require_private_directory(&dir)?;
    let opened = dir.metadata()?;
    if opened.dev() != home_metadata.dev() || opened.ino() != home_metadata.ino() {
        return Err(error(
            "mod_changed",
            "daemon storage changed while opening its root",
        ));
    }
    for c in relative.components() {
        let std::path::Component::Normal(c) = c else {
            return Err(error("invalid_mod", "invalid staging component"));
        };
        dir = child_directory(&dir, c, create, true)?;
    }
    Ok(dir)
}
fn require_private_directory(dir: &File) -> Result<()> {
    let m = dir.metadata()?;
    if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 {
        return Err(error(
            "invalid_mod",
            "managed storage must be an owner-only directory",
        ));
    }
    Ok(())
}
pub(super) fn child_directory(
    parent: &File,
    name: &std::ffi::OsStr,
    create: bool,
    private: bool,
) -> Result<File> {
    use std::os::unix::ffi::OsStrExt;
    let name = std::ffi::CString::new(name.as_bytes())?;
    let mkdir_error =
        if create && unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } < 0 {
            let e = std::io::Error::last_os_error();
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(e.into());
            }
            Some(e)
        } else {
            None
        };
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(mkdir_error
            .unwrap_or_else(std::io::Error::last_os_error)
            .into());
    }
    let file = unsafe { File::from_raw_fd(fd) };
    if private {
        // A folder made by an ordinary create (`paths::ensure_private_dir`'s
        // parents, for one) has readable modes. Restrict it through the opened
        // descriptor; never add owner permissions or adopt a directory writable
        // by another identity.
        let m = file.metadata()?;
        if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o022 != 0 {
            return Err(error(
                "invalid_mod",
                "managed storage must be owned and not writable by other identities",
            ));
        }
        if m.mode() & 0o077 != 0 && unsafe { libc::fchmod(file.as_raw_fd(), (m.mode() & 0o700) as libc::mode_t) } != 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        require_private_directory(&file)?;
    }
    Ok(file)
}
fn write_file_at(dir: &File, path: &str, bytes: &[u8], mode: u32) -> Result<()> {
    use std::{io::Write, os::unix::ffi::OsStrExt};
    manifest::relative(path)?;
    let parts: Vec<_> = Path::new(path).components().collect();
    let mut parent = dir.try_clone()?;
    for c in &parts[..parts.len() - 1] {
        let std::path::Component::Normal(c) = c else {
            unreachable!()
        };
        parent = child_directory(&parent, c, true, true)?;
    }
    let name = std::ffi::CString::new(Path::new(path).file_name().unwrap().as_bytes())?;
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            mode,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let mut file = unsafe { File::from_raw_fd(fd) };
    file.write_all(bytes)?;
    file.sync_all()?;
    parent.sync_all()?;
    Ok(())
}
fn write_tree_at(dir: &File, bundle: &Bundle) -> Result<()> {
    bundle.verify_private()?;
    for (path, text) in &bundle.files {
        write_file_at(dir, path, text.as_bytes(), 0o600)?;
    }
    if let Some(artifact) = &bundle.artifact {
        write_file_at(dir, &artifact.path, &artifact.bytes, 0o500)?;
    }
    // Schema 3: downloaded and binary files come from mod-owned storage, checked on the way.
    for (key, blob) in bundle.lock().map(|l| l.blobs).unwrap_or_default() {
        let bytes = super::sources::read_blob(&blob.sha256)?;
        write_file_at(dir, &key, &bytes, if blob.exec { 0o500 } else { 0o400 })?;
    }
    dir.sync_all()?;
    Ok(())
}
fn verify_tree(root: &Path, bundle: &Bundle) -> Result<()> {
    if let Some(lock) = bundle.lock() {
        // Every file the recipe uses, byte for byte.
        let changed = || error("mod_changed", "installed tree does not match the reviewed bytes");
        for (key, text) in &bundle.files {
            if fs::read(root.join(key)).map_err(|_| changed())? != text.as_bytes() { return Err(changed()) }
        }
        for (key, blob) in &lock.blobs {
            let bytes = fs::read(root.join(key)).map_err(|_| changed())?;
            if format!("{:x}", Sha256::digest(&bytes)) != blob.sha256 { return Err(changed()) }
        }
        return Ok(());
    }
    let dir = private_directory(root, false)?;
    let mut bytes = BTreeMap::new();
    read_tree(
        &dir,
        "",
        &mut bytes,
        &mut 0,
        &mut 0,
        bundle.artifact.as_ref().map(|a| {
            (
                a.path.as_str(),
                artifact_limit(&bundle.manifest, &bundle.source),
            )
        }),
    )?;
    let actual = Bundle::from_bytes(bytes, bundle.source.clone())?;
    if actual.fingerprint != bundle.fingerprint {
        return Err(error(
            "mod_changed",
            "staged files changed after review; create a new preview",
        ));
    }
    Ok(())
}
/// The exclusive staging root and its pinned parent survive publication and
/// rollback. Ancestor substitution cannot redirect rename or owned cleanup.
pub(super) struct OwnedTree {
    parent: File,
    name: std::ffi::CString,
    dir: File,
    committed: bool,
    cleanup_limit: usize,
    cleanup_depth: usize,
}
impl OwnedTree {
    pub(super) fn create(path: &Path) -> Result<Self> {
        Self::create_with_bounds(path, 256, 16)
    }
    pub(super) fn create_with_bounds(
        path: &Path,
        cleanup_limit: usize,
        cleanup_depth: usize,
    ) -> Result<Self> {
        use std::os::unix::ffi::OsStrExt;
        let parent = private_directory(path.parent().unwrap(), true)?;
        let name = std::ffi::CString::new(path.file_name().unwrap().as_bytes())?;
        if unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let dir = match child_directory(&parent, path.file_name().unwrap(), false, true) {
            Ok(dir) => dir,
            Err(e) => {
                let _ = unsafe {
                    libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR)
                };
                return Err(e);
            }
        };
        Ok(Self {
            parent,
            name,
            dir,
            committed: false,
            cleanup_limit,
            cleanup_depth,
        })
    }
    pub(super) fn write(&self, path: &str, bytes: &[u8], mode: u32) -> Result<()> {
        write_file_at(&self.dir, path, bytes, mode)
    }
    pub(super) fn path_is(&self, path: &Path) -> Result<()> {
        let dir = private_directory(path, false)?;
        if dir.metadata()?.dev() != self.dir.metadata()?.dev()
            || dir.metadata()?.ino() != self.dir.metadata()?.ino()
        {
            return Err(error("mod_changed", "owned staging path changed"));
        }
        Ok(())
    }
    pub(super) fn publish(&mut self, target: &Path) -> Result<()> {
        use std::os::unix::ffi::OsStrExt;
        let parent = private_directory(target.parent().unwrap(), true)?;
        let name = std::ffi::CString::new(target.file_name().unwrap().as_bytes())?;
        self.publish_to(parent, name)
    }
    pub(super) fn commit(&mut self) {
        self.committed = true;
    }
    fn publish_to(&mut self, parent: File, name: std::ffi::CString) -> Result<()> {
        require_private_directory(&parent)?;
        same_directory(&self.parent, &self.name, &self.dir)?;
        // Publication must not replace even an empty existing directory.
        #[cfg(target_os = "macos")]
        let rc = unsafe {
            libc::renameatx_np(
                self.parent.as_raw_fd(),
                self.name.as_ptr(),
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        #[cfg(target_os = "linux")]
        let rc = unsafe {
            libc::syscall(
                libc::SYS_renameat2,
                self.parent.as_raw_fd(),
                self.name.as_ptr(),
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        } as i32;
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        return Err(error(
            "unsupported_mod",
            "exclusive artifact publication is unsupported on this platform",
        ));
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if rc != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        // Track the published inode before either directory sync can fail.
        let old_parent = std::mem::replace(&mut self.parent, parent);
        self.name = name;
        old_parent.sync_all()?;
        self.parent.sync_all()?;
        Ok(())
    }
}
impl Drop for OwnedTree {
    fn drop(&mut self) {
        if !self.committed {
            // If the leaf was substituted, refuse cleanup; never delete its
            // replacement. Startup reconciles the remaining private namespace.
            if same_directory(&self.parent, &self.name, &self.dir).is_ok() {
                let _ = discard_at_limit(
                    &self.parent,
                    &self.name,
                    0,
                    &mut 0,
                    self.cleanup_limit,
                    self.cleanup_depth,
                );
            }
        }
    }
}
fn same_directory(parent: &File, name: &std::ffi::CStr, dir: &File) -> Result<()> {
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    let actual = dir.metadata()?;
    if stat.st_dev as u64 != actual.dev()
        || stat.st_ino as u64 != actual.ino()
        || stat.st_mode & libc::S_IFMT != libc::S_IFDIR
    {
        return Err(error("mod_changed", "owned staging directory was replaced"));
    }
    Ok(())
}
fn write_tree(root: &Path, bundle: &Bundle) -> Result<()> {
    let mut tree = OwnedTree::create(root)?;
    write_tree_at(&tree.dir, bundle)?;
    tree.committed = true;
    Ok(())
}
// Cleanup uses only pinned directory descriptors. Leaf symlinks are unlinked,
// never followed; special files are removed without opening/blocking on them.
fn discard_at_limit(
    parent: &File,
    name: &std::ffi::CStr,
    depth: usize,
    visited: &mut usize,
    limit: usize,
    depth_limit: usize,
) -> Result<()> {
    if depth > depth_limit {
        return Err(error("invalid_mod", "owned cleanup tree is too deep"));
    }
    let mut stat = unsafe { std::mem::zeroed::<libc::stat>() };
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            name.as_ptr(),
            &mut stat,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } != 0
    {
        let e = std::io::Error::last_os_error();
        return if e.kind() == std::io::ErrorKind::NotFound {
            Ok(())
        } else {
            Err(e.into())
        };
    }
    if stat.st_uid != unsafe { libc::geteuid() } {
        return Err(error(
            "invalid_mod",
            "owned cleanup requires private ownership",
        ));
    }
    let directory = stat.st_mode & libc::S_IFMT == libc::S_IFDIR;
    if directory {
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let dir = unsafe { File::from_raw_fd(fd) };
        same_directory(parent, name, &dir)?;
        discard_contents_limit(&dir, depth, visited, limit, depth_limit)?;
        same_directory(parent, name, &dir)?;
    }
    if unsafe {
        libc::unlinkat(
            parent.as_raw_fd(),
            name.as_ptr(),
            if directory { libc::AT_REMOVEDIR } else { 0 },
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    parent.sync_all()?;
    Ok(())
}
fn discard_contents(dir: &File, depth: usize, visited: &mut usize) -> Result<()> {
    discard_contents_limit(dir, depth, visited, 256, 16)
}
fn discard_contents_limit(
    dir: &File,
    depth: usize,
    visited: &mut usize,
    limit: usize,
    depth_limit: usize,
) -> Result<()> {
    struct Entries(*mut libc::DIR);
    impl Drop for Entries {
        fn drop(&mut self) {
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
    let fd = unsafe { libc::dup(dir.as_raw_fd()) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let entries = unsafe { libc::fdopendir(fd) };
    if entries.is_null() {
        let e = std::io::Error::last_os_error();
        unsafe {
            libc::close(fd);
        }
        return Err(e.into());
    }
    let entries = Entries(entries);
    loop {
        let entry = unsafe { libc::readdir(entries.0) };
        if entry.is_null() {
            break;
        }
        let child = unsafe { std::ffi::CStr::from_ptr((*entry).d_name.as_ptr()) }.to_owned();
        if child.to_bytes() == b"." || child.to_bytes() == b".." {
            continue;
        }
        *visited += 1;
        if *visited > limit {
            return Err(error(
                "invalid_mod",
                "owned cleanup exceeds its entry limit",
            ));
        }
        discard_at_limit(dir, &child, depth + 1, visited, limit, depth_limit)?;
    }
    Ok(())
}
/// Clean the descriptor we actually own, never reopen a substituted root name.
/// A replacement refuses cleanup before touching its children; the root name is
/// checked again before unlinking after the held original directory is empty.
pub(super) fn discard_owned_directory(
    parent: &File,
    name: &std::ffi::CStr,
    dir: &File,
) -> Result<()> {
    require_private_directory(parent)?;
    require_private_directory(dir)?;
    same_directory(parent, name, dir)?;
    discard_contents(dir, 0, &mut 0)?;
    same_directory(parent, name, dir)?;
    if unsafe { libc::unlinkat(parent.as_raw_fd(), name.as_ptr(), libc::AT_REMOVEDIR) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    parent.sync_all()?;
    Ok(())
}
pub(super) fn discard(path: &Path) -> Result<()> {
    discard_bounded(path, 256)
}
pub(super) fn discard_bounded(path: &Path, limit: usize) -> Result<()> {
    discard_with_bounds(path, limit, 16)
}
pub(super) fn discard_with_bounds(path: &Path, limit: usize, depth_limit: usize) -> Result<()> {
    use std::os::unix::ffi::OsStrExt;
    let parent = match private_directory(path.parent().unwrap(), false) {
        Ok(parent) => parent,
        Err(e)
            if e.downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            return Ok(())
        }
        Err(e) => return Err(e),
    };
    let name = std::ffi::CString::new(path.file_name().unwrap().as_bytes())?;
    discard_at_limit(&parent, &name, 0, &mut 0, limit, depth_limit)
}

pub fn recover(store: &Store) -> Result<()> {
    let _files=FILE_OPERATIONS.lock().unwrap();
    super::references::recover_store(store)?;
    let stage = paths::mods_dir().join("previews");
    if stage.exists() {
        for entry in fs::read_dir(stage)? {
            let entry = entry?;
            let id = entry
                .file_name()
                .into_string()
                .map_err(|_| error("invalid_mod", "invalid staged file name"))?;
            let pending = store
                .conn
                .prepare("SELECT 1 FROM mod_previews WHERE id=?1 AND result IS NULL")?
                .exists([id])?;
            if !pending {
                discard(&entry.path())?;
            }
        }
    }
    let installed = versions(store)?;
    for name in ["runtime-staging", "runtime-operations"] {
        let root = paths::mods_dir().join(name);
        if root.exists() {
            for entry in fs::read_dir(root)? {
                discard_with_bounds(&entry?.path(), 100_000, 64)?;
            }
        }
    }
    super::build::sweep(&installed)?;
    let runtime_root = paths::mods_dir().join("runtimes");
    if runtime_root.exists() {
        for entry in fs::read_dir(&runtime_root)? {
            let entry = entry?;
            let known = installed.iter().any(|bundle| {
                bundle.manifest.context.is_some()
                    && entry.file_name() == bundle.fingerprint.as_str()
            });
            if !known {
                discard_with_bounds(&entry.path(), 100_000, 64)?;
            }
        }
    }
    let root = paths::mods_dir().join("versions");
    if root.exists() {
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                discard(&entry.path())?;
                continue;
            }
            for version in fs::read_dir(entry.path())? {
                let version = version?;
                let known = installed.iter().any(|v| {
                    entry.file_name() == v.manifest.id.as_str()
                        && version.file_name() == v.fingerprint.as_str()
                });
                let retiring = store.conn.prepare("SELECT 1 FROM mod_versions WHERE mod_id=?1 AND fingerprint=?2 AND retiring_ms IS NOT NULL AND cleanup_ms IS NULL")?
                    .exists(params![entry.file_name().to_string_lossy(),version.file_name().to_string_lossy()])?;
                if !known && !retiring {
                    discard(&version.path())?;
                }
            }
        }
    }
    for bundle in installed {
        let target = root.join(&bundle.manifest.id).join(&bundle.fingerprint);
        // Database copies are authoritative. Rebuild an incomplete or changed tree.
        bundle.verify_private()?;
        let intact = verify_tree(&target, &bundle).is_ok();
        if !intact {
            discard(&target)?;
            write_tree(&target, &bundle)?;
        }
    }
    finalize_retiring(store)?;
    Ok(())
}

/// Bind a Mod mutation to the exact proposal the owner is presently answering.
/// The proposal claim is the authority; a model-provided id or `confirm:true`
/// can never mint it. The first durable result also makes cross-surface retries
/// observable without repeating an effect.
pub(crate) fn value_receipt(conn: &rusqlite::Connection, proposal: Option<&str>, result: &Value) -> Result<()> {
    let Some(proposal) = proposal else { return Ok(()) };
    let (state, actions): (String, String) = conn.query_row(
        "SELECT state,actions FROM overseer_proposals WHERE id=?1",
        [proposal],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).map_err(|_| error("owner_only", "The Mod change has no owner proposal"))?;
    let actions: Vec<Value> = serde_json::from_str(&actions)?;
    if state != "answering" || !actions.iter().any(|action| action["action"] == "mod") {
        return Err(error("owner_only", "The Mod change is not owned by an answered Mod proposal"));
    }
    conn.execute(
        "INSERT OR IGNORE INTO mod_governed_receipts(proposal_id,result,created_ms) VALUES(?1,?2,?3)",
        params![proposal, result.to_string(), now()],
    )?;
    let first: String = conn.query_row(
        "SELECT result FROM mod_governed_receipts WHERE proposal_id=?1",
        [proposal],
        |row| row.get(0),
    )?;
    if first != result.to_string() {
        return Err(error("mod_changed", "This proposal already recorded a different Mod result"));
    }
    Ok(())
}

// Caller holds FILE_OPERATIONS before Store. Runner/supervisor I/O never holds
// either lock. A tombstone retains only the first receipt after private bytes
// are descriptor-deleted; it cannot reinstall or rebind the retired version.
pub(super) fn finalize_retiring(store: &Store) -> Result<()> {
    let mut stmt=store.conn.prepare("SELECT mod_id,fingerprint FROM mod_versions v WHERE retiring_ms IS NOT NULL AND cleanup_ms IS NULL AND NOT EXISTS(SELECT 1 FROM mod_artifact_references r WHERE r.fingerprint=v.fingerprint AND r.state!='released')")?;
    let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?.collect::<std::result::Result<Vec<_>,_>>()?;
    drop(stmt);
    for (id,fp) in rows {
        match discard(&paths::mods_dir().join("versions").join(&id).join(&fp)) {
            Ok(())=>{},
            Err(e) if e.downcast_ref::<std::io::Error>().is_some_and(|e|e.kind()==std::io::ErrorKind::NotFound)=>{},
            Err(e)=>return Err(e),
        }
        discard_with_bounds(&paths::mods_dir().join("runtimes").join(&fp), 100_000, 64)?;
        super::build::remove(&fp)?;
        store.conn.execute("UPDATE mod_versions SET content='{}',cleanup_ms=?2 WHERE fingerprint=?1 AND retiring_ms IS NOT NULL",params![fp,now()])?;
    }
    // Overseer's pnpm and its store go with the last installed version that has a build.
    super::build::sweep_pnpm(&versions(store)?)?;
    Ok(())
}
/// `mods.list`; with `check_updates: true` it first asks GitHub whether each installed GitHub
/// mod's ref names a newer commit (the daemon also checks by itself every few hours).
pub fn list_checked(d: &Daemon, p: &Value) -> Result<Value> {
    if p["check_updates"] == true {
        let installed = versions(&d.store.lock().unwrap())?;
        super::catalog::check_updates(&installed);
    }
    list(d)
}
/// Checks for updates in the background: soon after the daemon starts, then every six hours.
pub fn start_update_checks(d: &Arc<Daemon>) {
    let weak = Arc::downgrade(d);
    let _ = std::thread::Builder::new().name("mods-updates".into()).spawn(move || {
        // Catalog mods' descriptions (their pinned mod.toml), so the Mods list has them ready.
        super::catalog::prefetch_manifests();
        std::thread::sleep(std::time::Duration::from_secs(90));
        loop {
            let Some(d) = weak.upgrade() else { return };
            if let Ok(installed) = versions(&d.store.lock().unwrap()) {
                super::catalog::check_updates(&installed);
            }
            drop(d);
            std::thread::sleep(std::time::Duration::from_secs(6 * 3600));
        }
    });
}
pub fn list(d: &Daemon) -> Result<Value> {
    let store = d.store.lock().unwrap();
    let versions = versions(&store)?;
    let mut stmt = store
        .conn
        .prepare("SELECT content FROM mod_bindings ORDER BY id")?;
    let mut bindings: Vec<Value> = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .map(|r| Ok(serde_json::from_str(&r?)?))
        .collect::<Result<_>>()?;
    // Flagship mods keep their on-by-default binding until the owner changes it.
    for default in super::builtin::flagship_defaults_with(&versions) {
        if !bindings.iter().any(|b| b["id"] == default.id.as_str()) {
            bindings.push(serde_json::to_value(&default)?);
        }
    }
    Ok(
        json!({"revision":revision(&store)?,"installed":versions.iter().map(Bundle::public).collect::<Vec<_>>(),
        // A catalog mod already installed (any version) is not offered again; a newer pin is an update.
        "bindings":bindings,"available_bundled":super::catalog::available()?.into_iter().filter(|a| !versions.iter().any(|v| a["id"] == v.manifest.id.as_str())).collect::<Vec<_>>(),
        "builtin":builtin_rows(&store)?,
        "unavailable":if cfg!(all(target_os = "macos", target_arch = "aarch64")) { json!([]) } else { json!([{"id":"less-tool-noise","reason":"The pinned RTK bundle is currently qualified only on Apple silicon Macs"}]) },
        "support":skills_support(&versions),
        // An update shows until a version with its commit is installed.
        // An update shows until what it brings is installed, and only for a mod's newest version.
        "updates":super::catalog::updates(&versions).into_iter().filter(|u| {
            let id = u["mod_id"].as_str().unwrap_or("");
            let newest = versions.iter().filter(|v| v.manifest.id == id).max_by_key(|v| v.installed_ms);
            let current = newest.is_none_or(|n| u["fingerprint"] == n.fingerprint.as_str() || n.lock().is_none());
            let brought = match u["next_fingerprint"].as_str() {
                Some(next) => versions.iter().any(|v| v.fingerprint == next),
                None => versions.iter().any(|v| v.manifest.id == id && v.pin.as_ref().is_some_and(|p| u["commit"] == p.commit.as_str())),
            };
            current && !brought
        }).collect::<Vec<_>>()}),
    )
}
/// Every installed skills bundle goes through the generic skills recipe.
fn skills_support(versions: &[Bundle]) -> Value {
    let mut support = super::delivery::support();
    if let Some(list) = support["reviewed_skill_fingerprints"].as_array_mut() {
        for v in versions.iter().filter(|v| super::skills::skill_files(v).is_some()) {
            if !list.iter().any(|f| f == v.fingerprint.as_str()) {
                list.push(json!(v.fingerprint));
            }
        }
        // A catalog mod's skills are reviewed with its pinned commit and fingerprint.
        for e in super::catalog::entries().iter().filter(|e| !e.skill_names().is_empty()) {
            if !list.iter().any(|f| f == e.fingerprint.as_str()) {
                list.push(json!(e.fingerprint));
            }
        }
    }
    support
}
/// Built-in mods with their effective bindings (defaults included) for the Mods list.
fn builtin_rows(store: &Store) -> Result<Vec<Value>> {
    let bindings = super::bindings::effective(store)?;
    Ok(super::builtin::describe(store)?.into_iter().map(|mut row| {
        row["bindings"] = json!(bindings.iter().filter(|b| row["fingerprint"] == b.fingerprint.as_str()).collect::<Vec<_>>());
        row
    }).collect())
}
/// Check exact reviewed library identity under the same lock used by mutations.
fn governed_review(store: &Store, p: &Value, operation: &str) -> Result<Value> {
    expect_revision(store, p)?;
    match operation {
        "preview" => Ok(Value::Null),
        "install" | "update" => {
            let (content, prepared): (String, Option<String>) = store
                .conn
                .query_row(
                    "SELECT content,operation FROM mod_previews WHERE id=?1",
                    [text(p, "preview_id")?],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?
                .ok_or_else(|| error("invalid_mod", "The reviewed preview no longer exists"))?;
            let bundle: Bundle = serde_json::from_str(&content)?;
            if p["fingerprint"] != bundle.fingerprint || prepared.as_deref() != Some(operation) {
                return Err(error(
                    "mod_changed",
                    "Preview fingerprint or operation does not match; create a new preview",
                ));
            }
            Ok(bundle.public())
        }
        "remove" => {
            let bundle = versions(store)?
                .into_iter()
                .find(|b| p["mod_id"] == b.manifest.id && p["fingerprint"] == b.fingerprint)
                .ok_or_else(|| {
                    error(
                        "mod_changed",
                        "The reviewed installed version no longer exists",
                    )
                })?;
            let bindings = super::bindings::stored(store)?;
            if bindings
                .iter()
                .any(|b| b.fingerprint == bundle.fingerprint && b.locked)
            {
                return Err(error("owner_only", "A locked binding uses this version; only manual owner management can unlock it"));
            }
            let mut review = bundle.public();
            review["ended_bindings"] = json!(bindings
                .iter()
                .filter(|b| b.fingerprint == bundle.fingerprint)
                .collect::<Vec<_>>());
            Ok(review)
        }
        _ => Err(error("invalid_mod", "Unknown library operation")),
    }
}

pub(crate) fn review_governed(d: &Daemon, p: &Value, operation: &str) -> Result<Value> {
    governed_review(&d.store.lock().unwrap(), p, operation)
}

pub fn preview(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    preview_checked(d, p, None)
}
fn preview_checked(d: &Arc<Daemon>, p: &Value, proposal: Option<&str>) -> Result<Value> {
    let _files = FILE_OPERATIONS.lock().unwrap();
    if proposal.is_some() {
        expect_revision(&d.store.lock().unwrap(), p)?;
    }
    let requested = if proposal.is_some() {
        "preview"
    } else {
        text(p, "operation")?
    };
    if !matches!(requested, "install" | "update") && !(proposal.is_some() && requested == "preview")
    {
        return Err(error("invalid_mod", "operation must be install or update"));
    }
    // A source update of an installed recipe: `{"mod_id", "operation": "update", "move": {...}}`.
    let bundle = if let Some(mv) = p["move"].as_object().filter(|_| requested == "update") {
        let id = text(p, "mod_id")?;
        let installed = versions(&d.store.lock().unwrap())?.into_iter().filter(|v| v.manifest.id == id)
            .max_by_key(|v| v.installed_ms).ok_or_else(|| error("invalid_mod", format!("{id} is not installed")))?;
        super::sources::moved(&installed, mv)?
    } else {
        import(text(p, "source")?, requested)?
    };
    if super::builtin::is_builtin_id(&bundle.manifest.id) {
        return Err(error("builtin_mod", "That id belongs to a built-in mod; choose another id"));
    }
    let id = format!("mp-{}", uuid::Uuid::new_v4().simple());
    let root = paths::mods_dir().join("previews").join(&id);
    // Hold the revision lock across staging and insertion: a failed precondition writes no files.
    let store = d.store.lock().unwrap();
    if proposal.is_some() {
        expect_revision(&store, p)?;
    }
    let previous: Vec<Value> = versions(&store)?
        .iter()
        .filter(|v| v.manifest.id == bundle.manifest.id)
        .map(Bundle::public)
        .collect();
    let operation = if requested == "preview" {
        if previous.is_empty() {
            "install"
        } else {
            "update"
        }
    } else {
        requested
    };
    // An update shows exactly what changes against the newest installed version of this mod.
    let diff = versions(&store)?.into_iter().filter(|v| v.manifest.id == bundle.manifest.id)
        .max_by_key(|v| v.installed_ms).map(|old| update_diff(&old, &bundle));
    let mut staged = OwnedTree::create(&root)?;
    write_tree_at(&staged.dir, &bundle)?;
    let tx = store.conn.unchecked_transaction()?;
    if let Err(e) = tx.execute(
        "INSERT INTO mod_previews(id,content,operation) VALUES(?1,?2,?3)",
        params![id, serde_json::to_string(&bundle)?, operation],
    ) {
        return Err(e.into());
    }
    let result = json!({"id":id,"version":bundle.public(),"fingerprint":bundle.fingerprint,"files":bundle.public()["files"],
        "contents":bundle.files,"previous":previous,"diff":diff,"pin":bundle.pin,"operation":operation,"permissions":if bundle.manifest.hooks.is_some() { super::hooks::grants(&bundle) } else if bundle.manifest.program.is_some() { json!([{"profile":"isolated_stdin_v1","execution":"only on a qualified native result adapter"}]) } else { json!([]) },
        "unsupported":if bundle.manifest.context.is_some() { json!(["This context-provider recipe has no qualified private installer or turn adapter."]) } else if bundle.manifest.program.is_some() { json!(["Installed-runtime qualification is still required for native result delivery; installation never executes code"]) } else { json!([]) },
        "proposal":proposal,"notice":"Install copies this preview and never enables the mod"});
    let mut visible = crate::daemon::redact_value(result.clone());
    visible["contents_redacted"] = json!(visible["contents"] != result["contents"]);
    visible["notice"] = json!("Install copies the private original preview and never enables it. Public text redacts credentials; fingerprints and byte counts refer to original bytes.");
    value_receipt(&tx, proposal, &visible)?;
    tx.commit()?;
    staged.committed = true;
    Ok(visible)
}
/// What an update changes: each file added, removed or changed, with a line diff of text files.
fn update_diff(old: &Bundle, new: &Bundle) -> Value {
    let text = |b: &Bundle| -> BTreeMap<String, Option<String>> {
        let mut m: BTreeMap<String, Option<String>> = b.files.iter().map(|(k, v)| (k.clone(), Some(v.clone()))).collect();
        if let Some(a) = &b.artifact { m.insert(a.path.clone(), None); }
        m
    };
    let (a, b) = (text(old), text(new));
    let digest = |bundle: &Bundle, path: &str| bundle.public()["files"].as_array().and_then(|f| f.iter().find(|x| x["path"] == path).map(|x| x["sha256"].clone())).unwrap_or(Value::Null);
    let mut changes = Vec::new();
    for path in a.keys().chain(b.keys()).collect::<std::collections::BTreeSet<_>>() {
        let (before, after) = (a.get(path), b.get(path));
        let change = match (before, after) {
            (None, Some(_)) => "added",
            (Some(_), None) => "removed",
            _ if digest(old, path) == digest(new, path) => continue,
            _ => "changed",
        };
        let lines = match (before.cloned().flatten(), after.cloned().flatten()) {
            (Some(x), Some(y)) => Some(super::github::line_diff(&x, &y)),
            (None, Some(y)) if before.is_none() => Some(super::github::line_diff("", &y)),
            (Some(x), None) if after.is_none() => Some(super::github::line_diff(&x, "")),
            _ => None,
        };
        changes.push(json!({"path": path, "change": change, "diff": lines}));
    }
    json!({"from": {"version": old.manifest.version, "fingerprint": old.fingerprint, "pin": old.pin},
        "to": {"version": new.manifest.version, "fingerprint": new.fingerprint, "pin": new.pin},
        "files": changes, "unchanged": changes.is_empty()})
}
pub fn install(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    install_checked(d, p, None)
}
pub(crate) fn governed_install(d: &Arc<Daemon>, p: &Value, proposal: &str) -> Result<Value> {
    install_checked(d, p, Some(proposal))
}
fn install_checked(d: &Arc<Daemon>, p: &Value, proposal: Option<&str>) -> Result<Value> {
    let _files = FILE_OPERATIONS.lock().unwrap();
    if proposal.is_none() && p["confirm"] != true {
        return Err(error(
            "confirmation_required",
            "confirm:true is required to install a mod",
        ));
    }
    let store = d.store.lock().unwrap();
    if proposal.is_some() {
        governed_review(&store, p, text(p, "operation")?)?;
    }
    let id = text(p, "preview_id")?;
    let (content, result, preview_generation): (String, Option<String>, Option<String>) = store
        .conn
        .query_row(
            "SELECT content,result,install_generation FROM mod_previews WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .ok_or_else(|| error("invalid_mod", "unknown preview"))?;
    let mut bundle: Bundle = serde_json::from_str(&content)?;
    bundle.verify_private()?;
    let retired = store.conn.prepare("SELECT 1 FROM mod_versions WHERE fingerprint=?1 AND retiring_ms IS NOT NULL")?.exists([&bundle.fingerprint])?;
    if (bundle.manifest.program.is_some() || bundle.manifest.context.is_some() || bundle.manifest.build.is_some() || super::hooks::changes_launch(&bundle) || p.get("fingerprint").is_some())
        && p["fingerprint"] != bundle.fingerprint
    {
        return Err(error(
            "mod_changed",
            "confirmation must match the exact reviewed fingerprint",
        ));
    }
    if retired {
        if result.is_some() {
            return Err(error("mod_changed", "This preview was consumed by a removed installation; review a new preview"));
        }
        // A new owner confirmation can reinstall identical bytes only after
        // every old reference ended and descriptor-safe retirement completed.
        if store.conn.prepare("SELECT 1 FROM mod_artifact_references WHERE fingerprint=?1 AND state!='released'")?.exists([&bundle.fingerprint])? {
            return Err(error("mod_changed", "This removed version still has active artifact references"));
        }
        finalize_retiring(&store)?;
        discard(&paths::mods_dir().join("versions").join(&bundle.manifest.id).join(&bundle.fingerprint))?;
    }
    if let Some(result) = result {
        let result: Value = serde_json::from_str(&result)?;
        let current_generation: Option<String> = store.conn.query_row(
            "SELECT install_generation FROM mod_versions WHERE fingerprint=?1 AND retiring_ms IS NULL",
            [result["version"]["fingerprint"].as_str().unwrap_or("")], |r| r.get::<_, Option<String>>(0)).optional()?.flatten();
        let still_installed = preview_generation.is_some() && preview_generation == current_generation;
        if !still_installed {
            return Err(error(
                "mod_changed",
                "this preview's version was removed; create a new preview",
            ));
        }
        if bundle.manifest.context.is_some() {
            super::trail::verify_runtime(&bundle)?;
        }
        if bundle.manifest.build.is_some() {
            super::build::verify(&bundle)?;
        }
        if proposal.is_some() {
            let tx = store.conn.unchecked_transaction()?;
            value_receipt(&tx, proposal, &result)?;
            tx.commit()?;
        }
        // The durable first receipt wins even if already-completed staging
        // cleanup is unavailable. Recovery removes any remaining owned copy.
        let _ = discard(&paths::mods_dir().join("previews").join(id));
        return Ok(result);
    }
    if bundle.manifest.program.is_some() || bundle.manifest.context.is_some() || bundle.artifact.is_some() {
        verify_tree(&paths::mods_dir().join("previews").join(id), &bundle).map_err(|_| {
            error(
                "mod_changed",
                "reviewed program staging changed or is unavailable; create a new preview",
            )
        })?;
    }
    let target = paths::mods_dir()
        .join("versions")
        .join(&bundle.manifest.id)
        .join(&bundle.fingerprint);
    // The DB-held original remains authoritative; confirmation rechecks the
    // privately staged program before copying, never rereads the original source.
    let tmp = paths::mods_dir()
        .join("previews")
        .join(format!("install-{}", uuid::Uuid::new_v4().simple()));
    let mut files = OwnedTree::create(&tmp)?;
    let published = !target.exists();
    if bundle.manifest.context.is_some() {
        super::trail::install_runtime(&d.exe, &bundle)?;
    }
    // A recipe's build (R7) runs before the version exists; a failed build installs nothing.
    if bundle.manifest.build.is_some() {
        super::build::install(&bundle)?;
    }
    if published {
        write_tree_at(&files.dir, &bundle)?;
        files.publish(&target)?;
    }
    verify_tree(&target, &bundle).map_err(|_| {
        error(
            "mod_changed",
            "installed tree does not match the reviewed bytes",
        )
    })?;
    let (result, event) = {
        let tx = store.conn.unchecked_transaction()?;
        // Concurrent retries commit one version and one event.
        let prior: Option<String> =
            tx.query_row("SELECT result FROM mod_previews WHERE id=?1", [id], |r| {
                r.get(0)
            })?;
        if let Some(prior) = prior {
            let result: Value = serde_json::from_str(&prior)?;
            value_receipt(&tx, proposal, &result)?;
            tx.commit()?;
            files.committed = published;
            return Ok(result);
        }
        let existing: Option<String> = tx
            .query_row(
                "SELECT content FROM mod_versions WHERE fingerprint=?1 AND retiring_ms IS NULL",
                [&bundle.fingerprint],
                |r| r.get(0),
            )
            .optional()?;
        let event;
        if let Some(existing) = existing {
            bundle = serde_json::from_str(&existing)?;
            event = None;
        } else {
            bundle.installed_ms = now();
            let generation = uuid::Uuid::new_v4().simple().to_string();
            tx.execute(
                "INSERT INTO mod_versions(fingerprint,mod_id,content,install_generation) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(fingerprint) DO UPDATE SET content=excluded.content,install_generation=excluded.install_generation,
                    retiring_ms=NULL,cleanup_ms=NULL,remove_receipt=NULL",
                params![bundle.fingerprint,bundle.manifest.id,serde_json::to_string(&bundle)?,generation],
            )?;
            let revision = advance(&store)?;
            event = Some(store.insert_event(now(),None,None,"mods_changed","daemon","exact",&crate::daemon::redact_value(json!({"operation":"install","mod_id":bundle.manifest.id,"fingerprint":bundle.fingerprint,"revision":revision})))?);
        }
        // Accepting an update with move_bindings: the mod's switches follow the new version, so the
        // next turn uses it. Without it, existing switches stay on their pinned version.
        let mut moved = Vec::new();
        if p["move_bindings"] == true && proposal.is_none() {
            let rows: Vec<(String, String)> = {
                let mut stmt = tx.prepare("SELECT id,content FROM mod_bindings")?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            };
            for (id, content) in rows {
                let mut b: Value = serde_json::from_str(&content)?;
                if b["mod_id"] == bundle.manifest.id.as_str() && b["fingerprint"] != bundle.fingerprint.as_str() && b["locked"] != true {
                    b["fingerprint"] = json!(bundle.fingerprint);
                    b["version"] = json!(bundle.manifest.version);
                    b["changed_ms"] = json!(now());
                    b["actor"] = json!("owner");
                    tx.execute("UPDATE mod_bindings SET content=?2 WHERE id=?1", params![id, b.to_string()])?;
                    moved.push(id);
                }
            }
            // A flagship mod's on-by-default switches (stored only once changed) follow the newest
            // installed version by themselves (builtin::flagship_defaults_with).
            for default in super::builtin::flagship_defaults_with(&[]).into_iter().filter(|b| b.mod_id == bundle.manifest.id) {
                if !tx.prepare("SELECT 1 FROM mod_bindings WHERE id=?1")?.exists([&default.id])? { moved.push(default.id); }
            }
            if !moved.is_empty() {
                advance(&store)?;
            }
        }
        let result = json!({"version":bundle.public(),"revision":revision(&store)?,"moved_bindings":moved,
            "runtime":if bundle.manifest.context.is_some() { "ready" } else { "not_applicable" }});
        tx.execute(
            "UPDATE mod_previews SET result=?2,install_generation=(SELECT install_generation FROM mod_versions WHERE fingerprint=?3) WHERE id=?1",
            params![id, result.to_string(), bundle.fingerprint],
        )?;
        value_receipt(&tx, proposal, &result)?;
        tx.commit()?;
        (result, event)
    };
    files.committed = published;
    drop(store);
    if let Some(event) = event {
        let _ = d.events.send(event);
    }
    let _ = discard(&paths::mods_dir().join("previews").join(id));
    Ok(result)
}
pub fn remove(d: &Arc<Daemon>, p: &Value) -> Result<Value> {
    remove_checked(d, p, None)
}
pub(crate) fn governed_remove(d: &Arc<Daemon>, p: &Value, proposal: &str) -> Result<Value> {
    remove_checked(d, p, Some(proposal))
}
fn remove_checked(d: &Arc<Daemon>, p: &Value, proposal: Option<&str>) -> Result<Value> {
    let _files = FILE_OPERATIONS.lock().unwrap();
    if proposal.is_none() && p["confirm"] != true {
        return Err(error("confirmation_required", "confirm:true is required to remove a mod"));
    }
    let id=text(p,"mod_id")?;
    let fp=text(p,"fingerprint")?;
    if super::builtin::is_builtin_id(id) {
        return Err(error("builtin_mod","Built-in mods ship with Overseer and cannot be removed; turn them off where you want"));
    }
    if is_flagship_id(id) && flagship().iter().any(|f| f.fingerprint == fp) {
        return Err(error("builtin_mod","Overtune ships with Overseer and cannot be removed; turn it off where you want"));
    }
    if id.is_empty() || id.len()>64 || !id.bytes().all(|b|b.is_ascii_lowercase()||b.is_ascii_digit()||b==b'-')
        || fp.len()!=64 || !fp.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase()) {
        return Err(error("invalid_mod","invalid mod id or fingerprint"));
    }
    let store=d.store.lock().unwrap();
    let existing:Option<(Option<i64>,Option<String>)>=store.conn.query_row(
        "SELECT retiring_ms,remove_receipt FROM mod_versions WHERE mod_id=?1 AND fingerprint=?2",
        params![id,fp],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    if matches!(&existing, Some((Some(_), _))) || existing.is_none() {
        // Public repeated removal reports no new effect. Proposal replay uses
        // its own persisted first receipt, not a catalog receipt from a different action.
        if proposal.is_some() { governed_review(&store,p,"remove")?; }
        let result=json!({"revision":revision(&store)?,"ended_bindings":[],"removed":false});
        let tx=store.conn.unchecked_transaction()?;
        value_receipt(&tx,proposal,&result)?;
        tx.commit()?;
        finalize_retiring(&store)?;
        if !store.conn.prepare("SELECT 1 FROM mod_artifact_references WHERE fingerprint=?1 AND state!='released'")?.exists([fp])? {
            // Reconcile only the validated, private managed namespace. Cleanup
            // pins ancestors, checks ownership and unlinks symlinks without traversal.
            discard(&paths::mods_dir().join("versions").join(id).join(fp))?;
        }
        return Ok(result);
    }
    if proposal.is_some() {governed_review(&store,p,"remove")?;}
    expect_revision(&store,p)?;
    let tx=store.conn.unchecked_transaction()?;
    let bindings:Vec<(String,String)>={
        let mut stmt=tx.prepare("SELECT id,content FROM mod_bindings")?;
        let rows=stmt.query_map([],|r|Ok((r.get(0)?,r.get(1)?)))?.collect::<std::result::Result<_,_>>()?;
        rows
    };
    let mut ended=Vec::new();
    for (binding_id,content) in bindings {
        let b:Value=serde_json::from_str(&content)?;
        if b["fingerprint"]==fp {
            tx.execute("DELETE FROM mod_bindings WHERE id=?1",[&binding_id])?;
            ended.push(binding_id);
        }
    }
    let held=tx.prepare("SELECT 1 FROM mod_artifact_references WHERE fingerprint=?1 AND state!='released'")?.exists([fp])?;
    let revision=advance(&store)?;
    let result=json!({"revision":revision,"ended_bindings":ended,"removed":true,"cleanup":if held {"deferred"} else {"removed"}});
    tx.execute("UPDATE mod_versions SET retiring_ms=?2,remove_receipt=?3 WHERE fingerprint=?1",params![fp,now(),result.to_string()])?;
    tx.execute("UPDATE mod_previews SET removal_receipt=COALESCE(removal_receipt,?2)
        WHERE install_generation=(SELECT install_generation FROM mod_versions WHERE fingerprint=?1)",params![fp,result.to_string()])?;
    let event=store.insert_event(now(),None,None,"mods_changed","daemon","exact",&crate::daemon::redact_value(json!({
        "operation":"remove","mod_id":id,"fingerprint":fp,"revision":revision,"ended_bindings":ended,"cleanup":result["cleanup"]})))?;
    value_receipt(&tx,proposal,&result)?;
    tx.commit()?;
    let _=d.events.send(event);
    finalize_retiring(&store)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    #[test]
    fn migration_reopens_an_existing_database_without_losing_state() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("state.sqlite");
        {
            let store = crate::store::Store::open(&path).unwrap();
            store
                .conn
                .execute("INSERT INTO meta(key,value) VALUES('fixture','keep')", [])
                .unwrap();
            store.conn.execute_batch("INSERT INTO workspaces(id,path,repo_root,common_dir,kind,created_ms) VALUES('w','/fixture','/fixture','/fixture/.git','current',1); INSERT INTO tasks(id,title,prompt,repo_root,workspace_id,created_ms) VALUES('t','Keep task','Keep prompt','/fixture','w',1); INSERT INTO profiles(id,name,harness,home,is_system,created_ms) VALUES('p','Keep account','generic',NULL,0,1); INSERT INTO account_shown(profile_id,email,plan,observed_ms) VALUES('p','fixture@example.invalid','fixture',1);").unwrap();
            store.conn.execute_batch("DROP TABLE turn_mods; DROP TABLE mod_previews; DROP TABLE mod_bindings; DROP TABLE mod_versions; DELETE FROM meta WHERE key='mods_revision';").unwrap();
        }
        for _ in 0..2 {
            let store = crate::store::Store::open(&path).unwrap();
            let value: String = store
                .conn
                .query_row("SELECT value FROM meta WHERE key='fixture'", [], |r| {
                    r.get(0)
                })
                .unwrap();
            assert_eq!(value, "keep");
            assert_eq!(super::revision(&store).unwrap(), 0);
            let title: String = store
                .conn
                .query_row("SELECT title FROM tasks WHERE id='t'", [], |r| r.get(0))
                .unwrap();
            let email: String = store
                .conn
                .query_row(
                    "SELECT email FROM account_shown WHERE profile_id='p'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(title, "Keep task");
            assert_eq!(email, "fixture@example.invalid");
            assert!(super::versions(&store).unwrap().is_empty());
        }
    }
    #[test]
    fn the_catalog_names_each_mod_by_its_pinned_repository_and_reviewed_fingerprint() {
        let entries = super::super::catalog::entries();
        assert!(entries.len() >= 5, "{entries:?}");
        for e in &entries {
            // Every mod has its own repository, pinned at a version tag; the catalog holds only pins.
            assert_eq!(e.repo, format!("github.com/beelol/overseer-mod-{}", e.id));
            assert!(e.reference.starts_with('v'), "{}", e.reference);
            assert!(e.commit.len() == 40 && e.fingerprint.len() == 64);
            assert!(e.files.iter().any(|f| f.path == "mod.toml"), "{}", e.id);
        }
    }
    #[test]
    fn an_install_this_build_cannot_use_sits_out_and_is_left_as_it_is() {
        let tmp = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(&tmp.path().join("overseer.sqlite")).unwrap();
        let files = std::collections::BTreeMap::from([("mod.toml".to_string(), b"schema_version=1\nid='plain'\nname='Plain'\nversion='1'\nsummary='s'\nsource='fixture'\n[style]\nfile='style.md'\n".to_vec()), ("style.md".to_string(), b"Plain.\n".to_vec())]);
        let usable = super::Bundle::from_bytes(files, "bundled:plain".into()).unwrap();
        // A `[context]` provider as an earlier build installed Trail Code; this build
        // installs none.
        let mut context: serde_json::Value = serde_json::to_value(&usable).unwrap();
        context["manifest"]["id"] = "trail-code".into();
        context["manifest"]["context"] = serde_json::json!({"artifact":"trail-code.tgz","sha256":"b".repeat(64),
            "source":"https://registry.npmjs.org/fixture/-/fixture-1.tgz","package_json":"package.json",
            "package_json_sha256":"c".repeat(64),"package_lock":"package-lock.json","package_lock_sha256":"d".repeat(64),
            "recipe":"trail_code_v1","permission_profile":"isolated_workspace_snapshot_v1"});
        assert!(serde_json::from_value::<super::Bundle>(context.clone()).unwrap().manifest.context.is_some());
        // An install whose program is over today's byte budget, as the bundled Less tool noise
        // was saved before: this build cannot read it.
        let mut oversized = serde_json::to_value(&usable).unwrap();
        oversized["manifest"]["id"] = "less-tool-noise".into();
        oversized["artifact"] = serde_json::json!({"path":"rtk","bytes":"A".repeat(super::manifest::ARTIFACT_LIMIT / 3 * 4 + 8)});
        assert!(serde_json::from_value::<super::Bundle>(oversized.clone()).is_err());
        let rows = [("fp-usable", "plain", serde_json::to_string(&usable).unwrap()),
            ("fp-context", "trail-code", context.to_string()), ("fp-oversized", "less-tool-noise", oversized.to_string()),
            ("fp-old-shape", "old-shape", r#"{"manifest":{"id":"old-shape"},"fingerprint":"fp-old-shape"}"#.to_string())];
        for (fp, id, content) in &rows {
            store.conn.execute("INSERT INTO mod_versions(fingerprint,mod_id,content) VALUES(?1,?2,?3)",
                rusqlite::params![fp, id, content]).unwrap();
        }
        let versions = super::versions(&store).unwrap();
        assert_eq!(versions.iter().map(|v| v.manifest.id.as_str()).collect::<Vec<_>>(), ["plain"]);
        for (fp, _, content) in &rows {
            let kept: String = store.conn.query_row("SELECT content FROM mod_versions WHERE fingerprint=?1", [fp], |r| r.get(0)).unwrap();
            assert_eq!(&kept, content, "{fp} is never rewritten");
        }
    }
    #[test]
    fn owned_runtime_cleanup_has_an_explicit_larger_depth_bound() {
        let tmp = tempfile::tempdir().unwrap();
        std::env::set_var("OVERSEER_HOME", tmp.path().join("home"));
        crate::paths::ensure_private_dir(&crate::paths::data_dir()).unwrap();
        let root = crate::paths::mods_dir().join("runtime");
        let owned = super::OwnedTree::create_with_bounds(&root, 128, 64).unwrap();
        let mut leaf = root.clone();
        for n in 0..24 {
            leaf.push(format!("dependency-{n}"));
            std::fs::create_dir(&leaf).unwrap();
        }
        std::fs::write(leaf.join("payload"), b"owned").unwrap();
        drop(owned);
        assert!(!root.exists());

        let shallow = crate::paths::mods_dir().join("ordinary-mod");
        let mut leaf = shallow.clone();
        std::fs::create_dir(&leaf).unwrap();
        for n in 0..17 {
            leaf.push(format!("level-{n}"));
            std::fs::create_dir(&leaf).unwrap();
        }
        assert!(super::discard_with_bounds(&shallow, 128, 16).is_err());
        std::fs::remove_dir_all(shallow).unwrap();
    }
    #[test]
    fn larger_program_exception_cannot_be_claimed_by_a_local_bundle() {
        let bytes = vec![b'x'; super::manifest::ARTIFACT_LIMIT + 1];
        let hash = format!("{:x}", <sha2::Sha256 as sha2::Digest>::digest(&bytes));
        let manifest = format!("schema_version=1\nid='less-tool-noise'\nname='Less tool noise'\nversion='0.51.0'\nsummary='forgery'\nsource='local'\n[program]\nartifact='rtk'\nsha256='{hash}'\nsource='local'\nrecipe='rtk_cargo_test_v1'\npermission_profile='isolated_stdin_v1'\ndependencies=[]\n");
        let result = super::Bundle::from_bytes(
            std::collections::BTreeMap::from([
                ("mod.toml".into(), manifest.into_bytes()),
                ("rtk".into(), bytes),
            ]),
            "/tmp/local-forgery".into(),
        );
        assert!(result.unwrap_err().to_string().contains("1 byte to 4 MiB"));
    }
}
