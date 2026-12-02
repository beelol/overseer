//! Exact Trail Code runtime preparation. The official package and lockfile are
//! reviewed Mod bytes; dependency downloads are integrity-pinned and npm runs
//! offline inside the same private sandbox used by native Swarm verification.
use super::{error, library, manifest, library::Bundle};
use crate::{daemon::now, paths, swarm::{verification_dependencies as npm, verification_source as source}};
use anyhow::{bail, Result};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{Cursor, Read, Write},
    os::unix::{fs::{OpenOptionsExt, PermissionsExt}, process::CommandExt},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

const MAX_ARCHIVE_FILES: usize = 1_000;
const MAX_ARCHIVE_BYTES: usize = 16 * 1024 * 1024;
const MAX_RUNTIME_FILES: usize = 100_000;
const MAX_RUNTIME_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_RUNTIME_DEPTH: usize = 64;
const INSTALL_DEADLINE_MS: i64 = 10 * 60 * 1_000;
const MAX_QUERY_BYTES: usize = 4 * 1024;
pub(super) const MAX_QUERY_OUTPUT: usize = 256 * 1024;
const MAX_CONTEXT_BYTES: usize = 16 * 1024;
const MAX_HITS: usize = 128;
const MAX_DELIVERED_HITS: usize = 24;
const QUERY_DEADLINE_MS: i64 = 90_000;
const SCRIPT_POLICY: &[(&str, bool)] = &[
    ("@davisvaughan/tree-sitter-r", true),
    ("esbuild", false),
    ("fsevents", false),
    ("tree-sitter", true),
    ("tree-sitter-cli", false),
    ("tree-sitter-go", true),
    ("tree-sitter-java", true),
    ("tree-sitter-javascript", true),
    ("tree-sitter-kotlin", true),
    ("tree-sitter-php", true),
    ("tree-sitter-python", true),
    ("tree-sitter-swift", true),
    ("tree-sitter-typescript", true),
];

pub(crate) struct ContextResult {
    pub text: Option<String>,
    pub metadata: Value,
}

#[derive(Deserialize)]
struct QueryOutput {
    query: String,
    mode: String,
    hits: Vec<QueryHit>,
}

#[derive(Deserialize)]
struct QueryHit {
    kind: String,
    title: String,
    pointer: String,
    snippet: String,
}

pub(super) fn bypass(query: &str, revision: &str, reason: &str, returned_bytes: usize) -> ContextResult {
    ContextResult {
        text: None,
        metadata: serde_json::json!({
            "status":"bypassed", "bypass":reason, "query":query,
            "indexed_revision":revision, "freshness":"not_delivered",
            "sources":[], "returned_bytes":returned_bytes,
            "added_bytes":0, "estimated_tokens":0,
        }),
    }
}

fn safe_pointer(pointer: &str) -> bool {
    if pointer.is_empty() || pointer.len() > 512 || pointer.chars().any(char::is_control) {
        return false;
    }
    let (path, lines) = match pointer.rsplit_once(":L") {
        Some((path, lines)) => (path, Some(lines)),
        None => (pointer, None),
    };
    if manifest::relative(path).is_err()
        || Path::new(path).components().count() > 32
        || Path::new(path).components().any(|component| {
            matches!(component, Component::Normal(name) if name.to_string_lossy().eq_ignore_ascii_case(".git"))
        })
    {
        return false;
    }
    lines.is_none_or(|lines| {
        let mut range = lines.split('-');
        let start = range.next().and_then(|value| value.parse::<u64>().ok());
        let end = range
            .next()
            .map(|value| value.strip_prefix('L').unwrap_or(value).parse::<u64>().ok())
            .unwrap_or(start);
        range.next().is_none()
            && start.is_some_and(|line| line > 0)
            && end.is_some_and(|line| line >= start.unwrap())
    })
}

fn bounded_text(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && !value
            .chars()
            .any(|character| character.is_control() && !matches!(character, '\n' | '\r' | '\t'))
}

pub(super) fn parse_context(query: &str, revision: &str, output: &[u8]) -> ContextResult {
    if query.is_empty() || query.len() > MAX_QUERY_BYTES {
        return bypass(query, revision, "query_oversized", output.len());
    }
    if output.len() > MAX_QUERY_OUTPUT {
        return bypass(query, revision, "oversized", output.len());
    }
    let Ok(raw) = std::str::from_utf8(output) else {
        return bypass(query, revision, "malformed", output.len());
    };
    if crate::redact::redact(raw) != raw {
        return bypass(query, revision, "credential_like_output", output.len());
    }
    let Ok(parsed) = serde_json::from_slice::<QueryOutput>(output) else {
        return bypass(query, revision, "malformed", output.len());
    };
    if parsed.query != query {
        return bypass(query, revision, "query_mismatch", output.len());
    }
    if parsed.mode != "lexical" {
        return bypass(query, revision, "unsupported_mode", output.len());
    }
    if parsed.hits.is_empty() {
        return bypass(query, revision, "no_hits", output.len());
    }
    if parsed.hits.len() > MAX_HITS {
        return bypass(query, revision, "oversized", output.len());
    }
    let mut lines = vec![
        "[Optional Overseer Mod: Trail Code context]".to_string(),
        "Use this read-only lexical map only as a navigation hint; verify source before editing.".to_string(),
        format!("Indexed revision: {revision}"),
        format!("Query: {query}"),
        "Sources:".to_string(),
    ];
    let mut sources = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for hit in parsed.hits {
        if !matches!(hit.kind.as_str(), "symbol" | "file" | "text")
            || !bounded_text(&hit.title, 256)
            || !safe_pointer(&hit.pointer)
            || !bounded_text(&hit.snippet, 1024)
        {
            return bypass(query, revision, "unsafe_source", output.len());
        }
        if crate::redact::redact(&hit.title) != hit.title
            || crate::redact::redact(&hit.pointer) != hit.pointer
            || crate::redact::redact(&hit.snippet) != hit.snippet
        {
            return bypass(query, revision, "credential_like_output", output.len());
        }
        if !seen.insert((hit.pointer.clone(), hit.title.clone())) {
            continue;
        }
        let rendered = format!("- {} — {}\n  {}", hit.title, hit.pointer, hit.snippet);
        let closing = "[End Trail Code context]\n\n";
        let candidate_bytes = lines.iter().map(|line| line.len() + 1).sum::<usize>()
            + rendered.len()
            + 1
            + closing.len();
        if candidate_bytes > MAX_CONTEXT_BYTES || sources.len() == MAX_DELIVERED_HITS {
            break;
        }
        sources.push(serde_json::json!({
            "kind":hit.kind, "title":hit.title, "pointer":hit.pointer,
        }));
        lines.push(rendered);
    }
    if sources.is_empty() {
        return bypass(query, revision, "oversized", output.len());
    }
    lines.push("[End Trail Code context]".into());
    let text = format!("{}\n\n", lines.join("\n"));
    let bytes = text.len();
    ContextResult {
        text: Some(text),
        metadata: serde_json::json!({
            "status":"applied", "query":query, "indexed_revision":revision,
            "freshness":"fresh_exact_snapshot", "sources":sources,
            "returned_bytes":output.len(), "added_bytes":bytes,
            "estimated_tokens":(bytes as u64).div_ceil(4),
        }),
    }
}

#[derive(Deserialize, Serialize)]
struct Receipt {
    schema: u32,
    fingerprint: String,
    artifact_sha256: String,
    package_lock_sha256: String,
    node_path: String,
    node_sha256: String,
    tree_sha256: String,
    entries: usize,
    bytes: u64,
    installed_ms: i64,
}

fn safe_relative(path: &Path) -> Result<PathBuf> {
    let mut components = path.components();
    if components.next() != Some(Component::Normal("package".as_ref())) {
        bail!("Trail release archive must have one package root");
    }
    let relative: PathBuf = components.collect();
    let text = relative
        .to_str()
        .filter(|text| !text.is_empty() && text.len() <= 4096)
        .ok_or_else(|| error("invalid_mod", "Trail release contains an invalid path"))?;
    manifest::relative(text)?;
    if relative.components().count() > 16 {
        bail!("Trail release path exceeds its depth bound");
    }
    Ok(relative)
}

fn extract(bundle: &Bundle, root: &Path) -> Result<()> {
    let artifact = bundle
        .artifact
        .as_ref()
        .ok_or_else(|| error("mod_changed", "Trail release artifact is missing"))?;
    let decoder = GzDecoder::new(Cursor::new(&artifact.bytes));
    let mut archive = tar::Archive::new(decoder);
    let mut files = 0usize;
    let mut total = 0usize;
    for entry in archive.entries()? {
        let mut entry = entry?;
        files += 1;
        if files > MAX_ARCHIVE_FILES {
            bail!("Trail release archive exceeds its file bound");
        }
        let relative = safe_relative(&entry.path()?)?;
        let target = root.join(&relative);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            fs::create_dir_all(&target)?;
            fs::set_permissions(&target, fs::Permissions::from_mode(0o700))?;
            continue;
        }
        if !kind.is_file() {
            bail!("Trail release archive contains a link or special file");
        }
        let size = entry.size() as usize;
        total = total
            .checked_add(size)
            .ok_or_else(|| error("invalid_mod", "Trail release size overflow"))?;
        if total > MAX_ARCHIVE_BYTES {
            bail!("Trail release archive exceeds its expanded size bound");
        }
        fs::create_dir_all(target.parent().unwrap())?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&target)?;
        let copied = std::io::copy(&mut entry.by_ref().take(size as u64 + 1), &mut output)?;
        if copied != size as u64 {
            bail!("Trail release archive entry changed size while extracting");
        }
        output.sync_all()?;
    }
    Ok(())
}

fn bins(root: &Path, path: &Path, found: &mut Vec<PathBuf>, visited: &mut usize) -> Result<()> {
    *visited += 1;
    if *visited > MAX_RUNTIME_FILES {
        bail!("Trail runtime exceeds its entry bound");
    }
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let metadata = fs::symlink_metadata(entry.path())?;
        if metadata.is_dir() {
            if entry.file_name() == ".bin" {
                found.push(entry.path());
            } else {
                bins(root, &entry.path(), found, visited)?;
            }
        } else if metadata.file_type().is_symlink() && !entry.path().starts_with(root) {
            bail!("Trail runtime link escaped its private root");
        }
    }
    Ok(())
}

fn remove_command_links(root: &Path) -> Result<()> {
    let mut found = Vec::new();
    bins(root, root, &mut found, &mut 0)?;
    found.sort_by_key(|path| std::cmp::Reverse(path.components().count()));
    for path in found {
        library::discard_with_bounds(&path, MAX_RUNTIME_FILES, MAX_RUNTIME_DEPTH)?;
    }
    Ok(())
}

fn measure(root: &Path, path: &Path, rows: &mut BTreeMap<String, (u32, u64, String)>) -> Result<()> {
    if rows.len() >= MAX_RUNTIME_FILES {
        bail!("Trail runtime exceeds its entry bound");
    }
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let child = entry.path();
        if child == root.join("runtime.json") {
            continue;
        }
        let relative = child.strip_prefix(root)?.to_string_lossy().into_owned();
        let metadata = fs::symlink_metadata(&child)?;
        if metadata.file_type().is_symlink() || (!metadata.is_dir() && !metadata.is_file()) {
            bail!("Trail runtime contains a link or special file");
        }
        if metadata.is_dir() {
            fs::set_permissions(&child, fs::Permissions::from_mode(0o700))?;
            rows.insert(relative, (0o700, 0, String::new()));
            measure(root, &child, rows)?;
        } else {
            fs::set_permissions(&child, fs::Permissions::from_mode(0o600))?;
            let mut file = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(&child)?;
            let mut hash = Sha256::new();
            let mut bytes = 0u64;
            let mut chunk = [0u8; 32 * 1024];
            loop {
                let n = file.read(&mut chunk)?;
                if n == 0 { break; }
                bytes = bytes.saturating_add(n as u64);
                if bytes > MAX_RUNTIME_BYTES { bail!("Trail runtime exceeds its byte bound"); }
                hash.update(&chunk[..n]);
            }
            rows.insert(relative, (0o600, bytes, format!("{:x}", hash.finalize())));
        }
    }
    Ok(())
}

fn tree_identity(root: &Path) -> Result<(String, usize, u64)> {
    let mut rows = BTreeMap::new();
    measure(root, root, &mut rows)?;
    let bytes = rows.values().map(|(_, bytes, _)| *bytes).sum::<u64>();
    if bytes > MAX_RUNTIME_BYTES { bail!("Trail runtime exceeds its byte bound"); }
    let encoded = serde_json::to_vec(&rows)?;
    Ok((format!("{:x}", Sha256::digest(encoded)), rows.len(), bytes))
}

fn runtime_path(bundle: &Bundle) -> PathBuf {
    paths::mods_dir().join("runtimes").join(&bundle.fingerprint)
}

pub(super) fn verify_runtime(bundle: &Bundle) -> Result<Value> {
    let root = runtime_path(bundle);
    let receipt: Receipt = serde_json::from_slice(&fs::read(root.join("runtime.json"))?)?;
    let context = bundle.manifest.context.as_ref().ok_or_else(|| error("invalid_mod", "not a context Mod"))?;
    if receipt.schema != 1
        || receipt.fingerprint != bundle.fingerprint
        || receipt.artifact_sha256 != context.sha256
        || receipt.package_lock_sha256 != context.package_lock_sha256
    {
        bail!("Trail runtime receipt does not match the installed Mod");
    }
    let (tree_sha256, entries, bytes) = tree_identity(&root)?;
    if tree_sha256 != receipt.tree_sha256 || entries != receipt.entries || bytes != receipt.bytes {
        bail!("Trail runtime changed after installation");
    }
    let node = Path::new(&receipt.node_path);
    if !node.is_file() || format!("{:x}", Sha256::digest(fs::read(node)?)) != receipt.node_sha256 {
        bail!("Trail runtime's pinned Node executable changed");
    }
    Ok(serde_json::json!({"runtime":root,"node":node,"receipt":receipt}))
}

pub(super) fn install_runtime(supervisor_exe: &Path, bundle: &Bundle) -> Result<Value> {
    if bundle.manifest.context.is_some() {
        bail!("Overseer no longer installs context-provider mods; install the mod's current version from its own repository");
    }
    let target = runtime_path(bundle);
    if target.exists() {
        return verify_runtime(bundle);
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let stage_path = paths::mods_dir().join("runtime-staging").join(&id);
    let operation_path = paths::mods_dir().join("runtime-operations").join(&id);
    let mut stage = library::OwnedTree::create_with_bounds(
        &stage_path,
        MAX_RUNTIME_FILES,
        MAX_RUNTIME_DEPTH,
    )?;
    let mut operation = library::OwnedTree::create_with_bounds(
        &operation_path,
        MAX_RUNTIME_FILES,
        MAX_RUNTIME_DEPTH,
    )?;
    extract(bundle, &stage_path)?;
    stage.path_is(&stage_path)?;
    let context = bundle.manifest.context.as_ref().unwrap();
    fs::write(stage_path.join(&context.package_json), bundle.files[&context.package_json].as_bytes())?;
    fs::write(stage_path.join(&context.package_lock), bundle.files[&context.package_lock].as_bytes())?;
    let package = npm::pin_locked_package(
        bundle.files[&context.package_json].as_bytes(),
        bundle.files[&context.package_lock].as_bytes(),
    )?;
    let scratch = operation_path.join("scratch");
    fs::create_dir(&scratch)?;
    fs::set_permissions(&scratch, fs::Permissions::from_mode(0o700))?;
    let stage_real = fs::canonicalize(&stage_path)?;
    let operation_real = fs::canonicalize(&operation_path)?;
    let scratch_real = fs::canonicalize(&scratch)?;
    let runtime = source::runtime(&["node".into()], ".", &stage_real, &scratch_real)?;
    let sandbox = source::policy(&stage_real, &scratch_real, &runtime)?;
    let node = runtime.program.clone();
    let spec = crate::swarm::verification_supervisor::Spec::for_trail_install(
        id, operation_real.clone(), stage_real.clone(), scratch_real,
        package, SCRIPT_POLICY, runtime, sandbox,
        now().saturating_add(INSTALL_DEADLINE_MS),
    )?;
    let journal = crate::swarm::verification_supervisor::run_owned(supervisor_exe, &spec)?;
    if journal.status != "passed" {
        bail!(
            "Trail runtime preparation did not finish: {}",
            crate::overseer::bound(
                journal.reason.as_deref().unwrap_or(&journal.stderr),
                4096,
            )
        );
    }
    remove_command_links(&stage_path)?;
    let (tree_sha256, entries, bytes) = tree_identity(&stage_path)?;
    let receipt = Receipt {
        schema: 1,
        fingerprint: bundle.fingerprint.clone(),
        artifact_sha256: context.sha256.clone(),
        package_lock_sha256: context.package_lock_sha256.clone(),
        node_path: node.to_string_lossy().into_owned(),
        node_sha256: format!("{:x}", Sha256::digest(fs::read(&node)?)),
        tree_sha256,
        entries,
        bytes,
        installed_ms: now(),
    };
    let mut receipt_file = OpenOptions::new().write(true).create_new(true).mode(0o600)
        .open(stage_path.join("runtime.json"))?;
    receipt_file.write_all(&serde_json::to_vec(&receipt)?)?;
    receipt_file.sync_all()?;
    match stage.publish(&target) {
        Ok(()) => stage.commit(),
        Err(_error) if target.exists() => {
            verify_runtime(bundle)?;
            return Ok(serde_json::json!({"runtime":target,"duplicate":true}));
        }
        Err(error) => return Err(error),
    }
    operation.commit();
    library::discard_with_bounds(&operation_path, MAX_RUNTIME_FILES, MAX_RUNTIME_DEPTH)?;
    verify_runtime(bundle)
}

pub(super) fn remove_runtime(bundle: &Bundle) -> Result<()> {
    if bundle.manifest.context.is_some() {
        library::discard_with_bounds(
            &runtime_path(bundle),
            MAX_RUNTIME_FILES,
            MAX_RUNTIME_DEPTH,
        )?;
    }
    Ok(())
}

pub(super) fn pointer_path(pointer: &str) -> &str {
    pointer.rsplit_once(":L").map_or(pointer, |(path, _)| path)
}

pub(super) fn credential_path(path: &str) -> bool {
    let lowered = path.to_ascii_lowercase();
    let components = Path::new(&lowered)
        .components()
        .filter_map(|component| match component {
            Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>();
    let file = components.last().copied().unwrap_or("");
    components.iter().any(|component| matches!(*component, ".aws" | ".ssh" | ".gnupg"))
        || file == ".env"
        || file.starts_with(".env.")
        || matches!(file, "credentials" | "credentials.json" | "auth.json" | ".netrc" | ".npmrc" | ".pypirc" | "id_rsa" | "id_ed25519")
        || [".pem", ".key", ".p12", ".pfx"].iter().any(|suffix| file.ends_with(suffix))
}

fn validate_sources(result: ContextResult, entries: &[source::Entry], returned_bytes: usize) -> ContextResult {
    let allowed = entries.iter().map(|entry| entry.path.as_str()).collect::<std::collections::BTreeSet<_>>();
    if result.metadata["status"] == "applied" && result.metadata["sources"].as_array().is_some_and(|sources| {
        sources.iter().any(|item| item["pointer"].as_str().is_none_or(|pointer| !allowed.contains(pointer_path(pointer))))
    }) {
        return bypass(
            result.metadata["query"].as_str().unwrap_or(""),
            result.metadata["indexed_revision"].as_str().unwrap_or(""),
            "source_mismatch",
            returned_bytes,
        );
    }
    result
}

pub(crate) fn context_worker(args: &[String]) -> Result<()> {
    if args.len() != 5 { bail!("invalid Trail context worker request"); }
    let node = Path::new(&args[0]);
    let cli = Path::new(&args[1]);
    let index = Path::new(&args[2]);
    let source = Path::new(&args[3]);
    let query = &args[4];
    if !node.is_absolute() || !cli.is_absolute() || !index.is_absolute() || !source.is_absolute()
        || query.is_empty() || query.len() > MAX_QUERY_BYTES
    {
        bail!("invalid Trail context worker request");
    }
    let build = Command::new(node)
        .arg(cli).arg("--dir").arg(index).arg("build").arg(source)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::inherit()).status()?;
    if !build.success() { bail!("Trail private snapshot index failed"); }
    let error = Command::new(node)
        .arg(cli).arg("--dir").arg(index).arg("ask").arg(query).arg(source).arg("--json")
        .stdin(Stdio::null()).stdout(Stdio::inherit()).stderr(Stdio::inherit()).exec();
    Err(error.into())
}

/// Index and query exactly the pinned turn snapshot. All source is projected
/// from Git objects into a private read-only sandbox; Trail's index, HOME and
/// caches live only in the owned operation directory.
pub(crate) fn query_exact(
    daemon_exe: &Path,
    workspace: &Path,
    revision: &str,
    query: &str,
    bundle: &Bundle,
) -> ContextResult {
    let attempted = (|| -> Result<ContextResult> {
        if query.is_empty() || query.len() > MAX_QUERY_BYTES {
            return Ok(bypass(query, revision, "query_oversized", 0));
        }
        let verified = verify_runtime(bundle)?;
        let runtime_root = fs::canonicalize(PathBuf::from(verified["runtime"].as_str().ok_or_else(|| error("mod_changed", "Trail runtime path is missing"))?))?;
        let node = fs::canonicalize(PathBuf::from(verified["node"].as_str().ok_or_else(|| error("mod_changed", "Trail Node path is missing"))?))?;
        let cli = runtime_root.join("dist/cli.js");
        if !cli.is_file() { bail!("Trail runtime CLI is missing"); }
        let common = source::common_dir(workspace)?;
        let entries = source::manifest(&common, revision)?;
        if entries.iter().any(|entry| entry.mode == "120000") {
            return Ok(bypass(query, revision, "symlink_source", 0));
        }
        if entries.iter().any(|entry| credential_path(&entry.path)) {
            return Ok(bypass(query, revision, "credential_source", 0));
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        let operation_path = paths::mods_dir().join("runtime-operations").join(format!("trail-query-{id}"));
        let mut operation = library::OwnedTree::create_with_bounds(&operation_path, MAX_RUNTIME_FILES, MAX_RUNTIME_DEPTH)?;
        let operation_real = fs::canonicalize(&operation_path)?;
        let source_path = operation_real.join("source");
        let scratch_path = operation_real.join("scratch");
        source::materialize(&common, &source_path, &entries)?;
        fs::create_dir(&scratch_path)?;
        fs::set_permissions(&scratch_path, fs::Permissions::from_mode(0o700))?;
        let exe = fs::canonicalize(daemon_exe)?;
        let mut runtime = source::runtime(&["node".into()], ".", &source_path, &scratch_path)?;
        if fs::canonicalize(&runtime.program)? != fs::canonicalize(&node)? {
            bail!("Trail runtime's selected Node no longer matches the qualified runtime");
        }
        runtime.roots.extend([exe.clone(), runtime_root.clone()]);
        runtime.roots.sort(); runtime.roots.dedup();
        runtime.program = exe.clone();
        runtime.program_sha256 = Some(source::digest(&fs::read(&exe)?));
        runtime.env.insert("DO_NOT_TRACK".into(), "1".into());
        runtime.env.insert("CI".into(), "1".into());
        runtime.env.insert("NO_COLOR".into(), "1".into());
        let sandbox = source::readonly_policy(&source_path, &scratch_path, &runtime)?;
        let spec = crate::swarm::verification_supervisor::Spec::for_context(
            id, revision.into(), common, fs::canonicalize(workspace)?, operation_real.clone(), source_path.clone(),
            scratch_path.clone(), vec!["overseerd".into(), "trail-context-worker".into(), node.to_string_lossy().into_owned(),
                cli.to_string_lossy().into_owned(), scratch_path.join("index").to_string_lossy().into_owned(),
                source_path.to_string_lossy().into_owned(), query.into()],
            now().saturating_add(QUERY_DEADLINE_MS), entries.clone(), runtime, sandbox,
        );
        let journal = crate::swarm::verification_supervisor::run_owned(&exe, &spec)?;
        if journal.status != "passed" {
            crate::log(&format!(
                "Trail context worker {}: {}",
                journal.status,
                crate::redact::redact(journal.reason.as_deref().unwrap_or(&journal.stderr)),
            ));
            return Ok(bypass(query, revision, if journal.reason.as_deref().is_some_and(|r| r.contains("deadline")) { "timeout" } else { "execution_failed" }, journal.stdout.len()));
        }
        let result = validate_sources(parse_context(query, revision, journal.stdout.as_bytes()), &entries, journal.stdout.len());
        operation.commit();
        library::discard_with_bounds(&operation_path, MAX_RUNTIME_FILES, MAX_RUNTIME_DEPTH)?;
        Ok(result)
    })();
    attempted.unwrap_or_else(|error| {
        crate::log(&format!("Trail context bypassed: {}", crate::redact::redact(&error.to_string())));
        bypass(query, revision, if error.to_string().contains("deadline") { "timeout" } else { "execution_failed" }, 0)
    })
}

#[cfg(all(test, target_os = "macos", target_arch = "aarch64"))]
mod tests {
    #[test]
    fn context_output_is_query_bound_bounded_and_source_attributed() {
        let output = br#"{
          "query":"Where is task routing decided?",
          "mode":"lexical",
          "hits":[
            {"kind":"symbol","title":"routeTask \u00b7 function","pointer":"src/router.js:L1-L4","snippet":"function routeTask(kind)","score":1.5},
            {"kind":"file","title":"router.js","pointer":"src/router.js","snippet":"Routes tasks by kind.","score":0.8}
          ],
          "coverage":0.23,"coverageStrong":0.23
        }"#;
        let result = super::parse_context(
            "Where is task routing decided?",
            "abc123",
            output,
        );
        let text = result.text.expect("valid Trail output is delivered");
        assert!(text.contains("Trail Code context"));
        assert!(text.contains("Indexed revision: abc123"));
        assert!(text.contains("routeTask · function — src/router.js:L1-L4"));
        assert!(text.contains("function routeTask(kind)"));
        assert_eq!(result.metadata["status"], "applied");
        assert_eq!(result.metadata["indexed_revision"], "abc123");
        assert_eq!(result.metadata["query"], "Where is task routing decided?");
        assert_eq!(result.metadata["sources"].as_array().unwrap().len(), 2);
        assert_eq!(result.metadata["freshness"], "fresh_exact_snapshot");
        assert_eq!(result.metadata["added_bytes"], text.len());
        assert_eq!(
            result.metadata["estimated_tokens"],
            (text.len() as u64).div_ceil(4)
        );
    }

    #[test]
    fn unsafe_or_unusable_context_output_bypasses_whole() {
        let cases: Vec<(&str, Vec<u8>, &str)> = vec![
            ("q", b"not json".to_vec(), "malformed"),
            ("q", br#"{"query":"other","mode":"lexical","hits":[]}"#.to_vec(), "query_mismatch"),
            ("q", br#"{"query":"q","mode":"deep","hits":[]}"#.to_vec(), "unsupported_mode"),
            ("q", br#"{"query":"q","mode":"lexical","hits":[]}"#.to_vec(), "no_hits"),
            ("q", br#"{"query":"q","mode":"lexical","hits":[{"kind":"symbol","title":"x","pointer":"../owner/.ssh/id_rsa","snippet":"x","score":1}]}"#.to_vec(), "unsafe_source"),
            ("q", br#"{"query":"q","mode":"lexical","hits":[{"kind":"symbol","title":"x","pointer":"src/x.js:L1-L1","snippet":"sk-abcdefghijklmnopqrstuv","score":1}]}"#.to_vec(), "credential_like_output"),
            ("q", vec![b'x'; super::MAX_QUERY_OUTPUT + 1], "oversized"),
        ];
        for (query, output, reason) in cases {
            let result = super::parse_context(query, "revision", &output);
            assert!(result.text.is_none(), "{reason}");
            assert_eq!(result.metadata["status"], "bypassed", "{reason}");
            assert_eq!(result.metadata["bypass"], reason, "{reason}");
            assert_eq!(result.metadata["indexed_revision"], "revision", "{reason}");
            assert_eq!(result.metadata["added_bytes"], 0, "{reason}");
        }
    }

    #[test]
    fn a_valid_looking_hit_must_name_a_file_in_the_exact_snapshot() {
        let output = br#"{"query":"q","mode":"lexical","hits":[{"kind":"symbol","title":"routeTask","pointer":"src/router.js:L1-L2","snippet":"function routeTask(){}"}]}"#;
        let entries = vec![crate::swarm::verification_source::Entry {
            path: "src/other.js".into(), mode: "100644".into(), oid: "fixture".into(),
            sha256: "fixture".into(), bytes: 1,
        }];
        let result = super::validate_sources(super::parse_context("q", "rev", output), &entries, output.len());
        assert!(result.text.is_none());
        assert_eq!(result.metadata["bypass"], "source_mismatch");
        assert_eq!(result.metadata["indexed_revision"], "rev");
    }

    #[test]
    fn credential_paths_are_refused_before_trail_can_read_the_snapshot() {
        for path in [".env", ".env.local", ".aws/credentials", ".ssh/id_rsa", "config/auth.json", "certs/service.pem", "tokens/client.p12"] {
            assert!(super::credential_path(path), "{path}");
        }
        for path in ["src/auth.rs", "docs/credentials.md", "src/key.rs", "environment.js"] {
            assert!(!super::credential_path(path), "{path}");
        }
    }
}
