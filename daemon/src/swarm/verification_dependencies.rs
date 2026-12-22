//! Optional, lockfile-pinned npm preparation for native Swarm verification.
use super::verification_source as source;
use super::verification_cargo as cargo;
pub(super) use super::verification_cargo::Request as CargoRequest;
use anyhow::{anyhow, bail, Result};
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256, Sha512};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::{ErrorKind, Read, Write},
    os::fd::AsRawFd,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

const MAX_PACKAGE_DIRS: usize = 16;
const MAX_TARBALLS: usize = 512;
const MAX_TARBALL_BYTES: usize = 128 * 1024 * 1024;
pub(super) const MAX_TOTAL_BYTES: usize = 1024 * 1024 * 1024;
const MAX_LOCK_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    #[serde(default)]
    pub npm: Option<NpmRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cargo: Option<cargo::Request>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct NpmRequest {
    pub package_dirs: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    pub npm: Vec<NpmPackage>,
    #[serde(default)]
    pub npm_program: Option<PathBuf>,
    #[serde(default)]
    pub npm_program_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cargo: Option<cargo::Plan>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NpmPackage {
    pub package_dir: String,
    pub package_json_sha256: String,
    pub package_lock_sha256: String,
    pub tarballs: Vec<Tarball>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub allow_scripts: BTreeMap<String, bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Tarball {
    pub resolved: String,
    pub integrity: String,
}

pub(super) fn validate_request(request: Option<Request>) -> Result<Option<Request>> {
    let Some(request) = request else {
        return Ok(None);
    };
    if request.npm.is_none() && request.cargo.is_none() {
        bail!("dependencies must name at least one supported package manager");
    }
    if let Some(npm) = &request.npm {
        if npm.package_dirs.is_empty() || npm.package_dirs.len() > MAX_PACKAGE_DIRS {
            bail!("npm package_dirs must contain 1-16 package directories");
        }
        let mut seen = BTreeSet::new();
        for directory in &npm.package_dirs {
            source::relative(directory, true).map_err(|_| {
                anyhow!("npm dependency directory must stay inside the committed source")
            })?;
            if !seen.insert(directory.to_lowercase()) {
                bail!("duplicate npm package directory");
            }
        }
    }
    if let Some(cargo) = &request.cargo {
        cargo::validate_request(cargo)?;
    }
    Ok(Some(request))
}

pub(super) fn pin(
    common: &Path,
    entries: &[source::Entry],
    request: Option<&Request>,
) -> Result<Option<Plan>> {
    let Some(request) = request else {
        return Ok(None);
    };
    let mut packages = Vec::new();
    let mut total_tarballs = 0;
    let mut local_bytes = 0;
    if let Some(npm) = &request.npm {
    for dir in &npm.package_dirs {
        let prefix = if dir == "." {
            String::new()
        } else {
            format!("{dir}/")
        };
        let manifest_path = format!("{prefix}package.json");
        let lock_path = format!("{prefix}package-lock.json");
        let manifest = blob(common, entries, &manifest_path, MAX_LOCK_BYTES)?;
        let lock = blob(common, entries, &lock_path, MAX_LOCK_BYTES)?;
        if manifest.len() > MAX_LOCK_BYTES || lock.len() > MAX_LOCK_BYTES {
            bail!("npm package manifest or lockfile exceeds its bound");
        }
        serde_json::from_slice::<Value>(&manifest)
            .map_err(|_| anyhow!("npm package.json is not valid JSON"))?;
        let document: Value = serde_json::from_slice(&lock)
            .map_err(|_| anyhow!("npm package-lock.json is not valid JSON"))?;
        if !matches!(document["lockfileVersion"].as_u64(), Some(2 | 3)) {
            bail!("npm requires package-lock.json lockfileVersion 2 or 3");
        }
        let map = document["packages"]
            .as_object()
            .ok_or_else(|| anyhow!("npm package-lock.json has no packages map"))?;
        if !map.contains_key("") {
            bail!("npm package-lock.json has no root package entry");
        }
        let tarballs = pin_tarballs(map, &prefix, entries, &mut total_tarballs, &mut local_bytes)?;
        packages.push(NpmPackage {
            package_dir: dir.clone(),
            package_json_sha256: source::digest(&manifest),
            package_lock_sha256: source::digest(&lock),
            tarballs,
            allow_scripts: BTreeMap::new(),
        });
    }
    }
    let cargo = cargo::pin(
        common,
        entries,
        request.cargo.as_ref(),
        &mut total_tarballs,
        &mut local_bytes,
    )?;
    Ok(Some(Plan {
        npm: packages,
        npm_program: None,
        npm_program_sha256: None,
        cargo,
    }))
}

/// Inspect the pinned sources, including transitive dependencies. A Cargo
/// archive mapping is optional and may cover only part of a workspace.
pub(super) fn require_committed_archives(plan: &Plan) -> Result<()> {
    for package in &plan.npm {
        if package.tarballs.iter().any(|t| !t.resolved.starts_with("file:")) {
            bail!("Local Swarm checks are offline. Use only committed file: tarballs for npm or run a check without dependency preparation.");
        }
    }
    if let Some(cargo) = &plan.cargo {
        if cargo.packages.iter().any(|p| !matches!(p.archive, cargo::ArchiveSource::Committed { .. })) {
            bail!("Local Swarm checks are offline. Supply a committed local_crate_archives entry for each Cargo dependency or run a check without dependency preparation.");
        }
    }
    Ok(())
}

/// Pin one already-reviewed package manifest and lockfile without consulting an
/// owner repository or npm configuration. This is shared by the Trail Mod's
/// private installer; registry URLs and every integrity value pass through the
/// same admission used by native Swarm verification.
pub(crate) fn pin_locked_package(package_json: &[u8], package_lock: &[u8]) -> Result<NpmPackage> {
    if package_json.len() > MAX_LOCK_BYTES || package_lock.len() > MAX_LOCK_BYTES {
        bail!("npm package manifest or lockfile exceeds its bound");
    }
    serde_json::from_slice::<Value>(package_json)
        .map_err(|_| anyhow!("npm package.json is not valid JSON"))?;
    let document: Value = serde_json::from_slice(package_lock)
        .map_err(|_| anyhow!("npm package-lock.json is not valid JSON"))?;
    if !matches!(document["lockfileVersion"].as_u64(), Some(2 | 3)) {
        bail!("npm requires package-lock.json lockfileVersion 2 or 3");
    }
    let map = document["packages"]
        .as_object()
        .filter(|map| map.contains_key(""))
        .ok_or_else(|| anyhow!("npm package-lock.json has no root package entry"))?;
    let mut total_tarballs = 0;
    let mut local_bytes = 0;
    let tarballs = pin_tarballs(map, "", &[], &mut total_tarballs, &mut local_bytes)?;
    if tarballs.iter().any(|tarball| tarball.resolved.starts_with("file:")) {
        bail!("private npm installation does not accept local dependency tarballs");
    }
    Ok(NpmPackage {
        package_dir: ".".into(),
        package_json_sha256: source::digest(package_json),
        package_lock_sha256: source::digest(package_lock),
        tarballs,
        allow_scripts: BTreeMap::new(),
    })
}

pub(super) fn private_plan(
    mut package: NpmPackage,
    runtime: &mut source::Runtime,
    allow_scripts: &[(&str, bool)],
) -> Result<Plan> {
    package.allow_scripts = allow_scripts
        .iter()
        .map(|(name, allowed)| (name.to_string(), *allowed))
        .collect();
    let mut plan = Plan {
        npm: vec![package],
        npm_program: None,
        npm_program_sha256: None,
        cargo: None,
    };
    bind_runtime(&mut plan, runtime)?;
    Ok(plan)
}

/// Admission reads only bounded manifests and existing committed metadata.
/// Tarball bodies are verified after durable intent and GO, inside the owned
/// child where Stop and the verification deadline can interrupt preparation.
fn pin_tarballs(
    map: &serde_json::Map<String, Value>,
    prefix: &str,
    entries: &[source::Entry],
    total_tarballs: &mut usize,
    local_bytes: &mut usize,
) -> Result<Vec<Tarball>> {
    let mut tarballs = BTreeMap::<String, Tarball>::new();
    for (name, package) in map {
        if name.is_empty() {
            continue;
        }
        if package["link"] == true {
            bail!("npm workspace/link dependencies are unsupported");
        }
        let resolved = package["resolved"]
            .as_str()
            .ok_or_else(|| anyhow!("npm dependency {name} has no locked tarball URL"))?;
        let integrity = package["integrity"]
            .as_str()
            .ok_or_else(|| anyhow!("npm dependency {name} has no integrity hash"))?;
        if let Some(existing) = tarballs.get(resolved) {
            if existing.integrity != integrity {
                bail!("npm lockfile assigns conflicting integrity values to one tarball URL");
            }
            continue;
        }
        if *total_tarballs >= MAX_TARBALLS {
            bail!("npm dependency request exceeds 512 locked tarballs total");
        }
        parse_integrity(integrity)?;
        if let Some(path) = resolved.strip_prefix("file:") {
            source::relative(path, false)?;
            let size = committed_tarball_size(entries, &format!("{prefix}{path}"))?;
            let next = local_bytes.saturating_add(size);
            if next > MAX_TOTAL_BYTES {
                bail!("npm dependencies exceed their total size bound");
            }
            *local_bytes = next;
        } else {
            validate_registry_url(resolved)?;
        }
        *total_tarballs += 1;
        tarballs.insert(
            resolved.to_owned(),
            Tarball {
                resolved: resolved.to_owned(),
                integrity: integrity.to_owned(),
            },
        );
    }
    if tarballs.is_empty() {
        bail!("npm package lock must resolve at least one locked tarball");
    }
    Ok(tarballs.into_values().collect())
}

pub(super) fn bind_runtime(plan: &mut Plan, runtime: &mut source::Runtime) -> Result<()> {
    if plan.cargo.is_some() && runtime.program.file_name().is_none_or(|name| name != "cargo") {
        bail!("Cargo dependencies require a Cargo check command");
    }
    if plan.npm.is_empty() {
        return Ok(());
    }
    // The sandbox PATH intentionally includes only selected runtime bins. npm
    // may come from a different installation than the chosen Node binary, so
    // resolve it from the daemon's inherited PATH and require the exact package
    // root already admitted by source::runtime. Never widen read access here.
    let path = std::env::var_os("PATH").ok_or_else(|| anyhow!("npm runtime PATH unavailable"))?;
    for directory in std::env::split_paths(&path) {
        let Some((package, program)) = source::npm_cli_from_bin(&directory.join("npm")) else {
            continue;
        };
        if runtime.roots.iter().any(|root| root == &package) {
            plan.npm_program_sha256 = Some(source::digest(&fs::read(&program)?));
            plan.npm_program = Some(program);
            return Ok(());
        }
    }
    bail!("npm is unavailable in the supported runtime roots")
}

fn blob(common: &Path, entries: &[source::Entry], path: &str, max: usize) -> Result<Vec<u8>> {
    let entry = entries
        .iter()
        .find(|entry| entry.path == path)
        .ok_or_else(|| anyhow!("committed npm input is missing: {path}"))?;
    if entry.mode != "100644" || entry.bytes > max {
        bail!("npm package input must be a bounded committed regular file");
    }
    let mut bytes = Vec::with_capacity(entry.bytes);
    source::blobs(common, &[entry], |_entry, size, reader| {
        if size > max {
            bail!("npm package input exceeds its bound");
        }
        reader.take(size as u64 + 1).read_to_end(&mut bytes)?;
        if bytes.len() != size {
            bail!("committed npm input size changed");
        }
        Ok(())
    })?;
    Ok(bytes)
}

fn committed_tarball_size(entries: &[source::Entry], path: &str) -> Result<usize> {
    let entry = entries
        .iter()
        .find(|entry| entry.path == path)
        .ok_or_else(|| {
            anyhow!("npm local tarball must be committed inside its package directory")
        })?;
    if entry.mode != "100644" || entry.bytes > MAX_TARBALL_BYTES {
        bail!("npm local tarball must be a committed regular file within the size bound");
    }
    Ok(entry.bytes)
}

fn validate_registry_url(value: &str) -> Result<()> {
    let rest = value.strip_prefix("https://registry.npmjs.org/")
        .ok_or_else(|| anyhow!("npm dependencies must use registry.npmjs.org HTTPS tarballs or committed file tarballs"))?;
    if !rest.ends_with(".tgz")
        || rest.starts_with('/')
        || rest.chars().any(|ch| matches!(ch, '?' | '#' | '\\'))
        || rest
            .bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        bail!("invalid public npm tarball URL");
    }
    Ok(())
}

fn parse_integrity(value: &str) -> Result<(String, Vec<u8>)> {
    let (algorithm, encoded) = value
        .split_once('-')
        .ok_or_else(|| anyhow!("npm integrity must be sha512 or sha256"))?;
    if !matches!(algorithm, "sha512" | "sha256") || encoded.contains('?') {
        bail!("npm integrity must be sha512 or sha256");
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| anyhow!("invalid npm integrity encoding"))?;
    let expected = if algorithm == "sha512" { 64 } else { 32 };
    if bytes.len() != expected {
        bail!("invalid npm integrity length");
    }
    Ok((algorithm.to_owned(), bytes))
}

pub(crate) fn integrity_matches(integrity: &str, bytes: &[u8]) -> Result<bool> {
    let (algorithm, expected) = parse_integrity(integrity)?;
    Ok(if algorithm == "sha512" {
        Sha512::digest(bytes).as_slice() == expected
    } else {
        Sha256::digest(bytes).as_slice() == expected
    })
}

fn fetch(
    tarball: &Tarball,
    package_dir: &Path,
    operation: &Path,
    deadline_ms: i64,
    remaining_bytes: usize,
) -> Result<PathBuf> {
    let target_dir = operation.join("scratch/npm-tarballs");
    fs::create_dir_all(&target_dir)?;
    fs::set_permissions(&target_dir, fs::Permissions::from_mode(0o700))?;
    let mut reader: Box<dyn Read> = if let Some(relative) = tarball.resolved.strip_prefix("file:") {
        let path = source::relative(relative, false)?;
        Box::new(
            OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW)
                .open(package_dir.join(path))?,
        )
    } else {
        validate_registry_url(&tarball.resolved)?;
        if crate::daemon::now() >= deadline_ms {
            bail!("verification deadline elapsed during npm preparation");
        }
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(5))
            .timeout_read(Duration::from_secs(5))
            .timeout_write(Duration::from_secs(5))
            .redirects(0)
            .build();
        let response = registry_response(&agent, &tarball.resolved)?;
        Box::new(response.into_reader())
    };
    let (algorithm, expected) = parse_integrity(&tarball.integrity)?;
    let temp = target_dir.join(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(libc::O_NOFOLLOW)
        .mode(0o600)
        .open(&temp)?;
    let copy = (|| -> Result<(usize, String)> {
        let mut total = 0usize;
        let mut sha256 = Sha256::new();
        let mut sha512 = Sha512::new();
        let mut chunk = [0; 16 * 1024];
        loop {
            if crate::daemon::now() >= deadline_ms {
                bail!("verification deadline elapsed during npm preparation");
            }
            let n = reader.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            total = total.saturating_add(n);
            if total > MAX_TARBALL_BYTES {
                bail!("npm tarball exceeds its size bound");
            }
            if total > remaining_bytes {
                bail!("npm dependencies exceed their total size bound");
            }
            sha256.update(&chunk[..n]);
            if algorithm == "sha512" {
                sha512.update(&chunk[..n]);
            }
            file.write_all(&chunk[..n])?;
        }
        let sha256 = sha256.finalize();
        let content_hash = format!("{sha256:x}");
        let matches = if algorithm == "sha512" {
            sha512.finalize().as_slice() == expected
        } else {
            sha256.as_slice() == expected
        };
        if !matches {
            bail!("npm tarball integrity does not match package-lock.json");
        }
        Ok((total, content_hash))
    })();
    let (size, name) = match copy {
        Ok(result) => result,
        Err(error) => {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
    };
    file.sync_all()?;
    drop(file);
    let path = target_dir.join(format!(
        "{name}-{}.tgz",
        source::digest(package_dir.to_string_lossy().as_bytes())
    ));
    fs::rename(&temp, &path)?;
    if size == 0 {
        bail!("npm tarball is empty");
    }
    Ok(path)
}

fn registry_response(agent: &ureq::Agent, url: &str) -> Result<ureq::Response> {
    let response = agent.get(url).call().map_err(|error| {
        anyhow!("npm tarball download failed without following redirects: {error}")
    })?;
    if response.status() != 200 {
        bail!("npm tarball server returned HTTP {}", response.status());
    }
    Ok(response)
}

pub(super) fn prepare(plan: &Plan, spec: &super::verification_supervisor::Spec) -> Result<()> {
    let mut total = 0usize;
    for value in spec.runtime.env.values() {
        let path = Path::new(value);
        if path.starts_with(&spec.scratch) {
            fs::create_dir_all(path)?;
        }
    }
    for package in &plan.npm {
        let root = fs::canonicalize(&spec.source)?;
        let package_dir =
            fs::canonicalize(root.join(source::relative(&package.package_dir, true)?))?;
        if !package_dir.starts_with(&root) || !package_dir.is_dir() {
            bail!("npm package directory escapes the committed source");
        }
        for input in ["package.json", "package-lock.json"] {
            let bytes = fs::read(package_dir.join(input))?;
            let digest = source::digest(&bytes);
            let expected = if input == "package.json" {
                &package.package_json_sha256
            } else {
                &package.package_lock_sha256
            };
            if &digest != expected {
                bail!("npm package input changed after verification was pinned");
            }
        }
        let cache = Path::new(&spec.runtime.env["npm_config_cache"]);
        fs::create_dir_all(cache)?;
        for tarball in &package.tarballs {
            if crate::daemon::now() >= spec.deadline_ms {
                bail!("verification deadline elapsed during npm preparation");
            }
            let path = fetch(
                tarball,
                &package_dir,
                &spec.operation,
                spec.deadline_ms,
                MAX_TOTAL_BYTES.saturating_sub(total),
            )?;
            let size = fs::metadata(&path)?.len() as usize;
            total = total.saturating_add(size);
            if total > MAX_TOTAL_BYTES {
                bail!("npm dependencies exceed their total size bound");
            }
            run_npm(
                spec,
                &package_dir,
                &["cache", "add", path.to_str().unwrap(), "--offline"],
            )?;
        }
        run_npm(
            spec,
            &package_dir,
            &[
                "ci",
                "--offline",
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
            ],
        )?;
        rebuild_allowed(spec, &package_dir, &package.allow_scripts)?;
    }
    if let Some(cargo_plan) = &plan.cargo {
        total = total.saturating_add(cargo::prepare(
            cargo_plan,
            spec,
            MAX_TOTAL_BYTES.saturating_sub(total),
        )?);
        if total > MAX_TOTAL_BYTES {
            bail!("npm and Cargo downloads exceed their 1 GiB combined bound");
        }
    }
    Ok(())
}

fn rebuild_allowed(
    spec: &super::verification_supervisor::Spec,
    root: &Path,
    allow_scripts: &BTreeMap<String, bool>,
) -> Result<()> {
    if allow_scripts.is_empty() { return Ok(()); }
    let manifest_path = root.join("package.json");
    let mut manifest: Value = serde_json::from_slice(&fs::read(&manifest_path)?)?;
    manifest.as_object_mut()
        .ok_or_else(|| anyhow!("npm package manifest must be an object"))?
        .insert("allowScripts".into(), serde_json::to_value(allow_scripts)?);
    let mut file = OpenOptions::new().write(true).truncate(true)
        .custom_flags(libc::O_NOFOLLOW).open(&manifest_path)?;
    file.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
    file.sync_all()?;
    let mut args: Vec<String> = vec!["rebuild".into()];
    args.extend(allow_scripts.iter().filter(|(_, allowed)| **allowed).map(|(name, _)| name.clone()));
    args.extend(["--foreground-scripts".into(), "--strict-allow-scripts".into()]);
    run_npm(spec, root, &args.iter().map(String::as_str).collect::<Vec<_>>())
}

fn run_npm(spec: &super::verification_supervisor::Spec, cwd: &Path, args: &[&str]) -> Result<()> {
    let npm = npm_program(spec)?;
    run_npm_parts(
        &spec.runtime,
        &spec.sandbox,
        &npm,
        spec.dependencies
            .as_ref()
            .and_then(|plan| plan.npm_program_sha256.as_deref())
            .unwrap_or_default(),
        cwd,
        args,
    )
}

fn run_npm_parts(
    runtime: &source::Runtime,
    sandbox: &str,
    npm: &Path,
    npm_sha256: &str,
    cwd: &Path,
    args: &[&str],
) -> Result<()> {
    if !runtime.roots.iter().any(|root| npm.starts_with(root))
        || source::digest(&fs::read(npm)?) != npm_sha256
    {
        bail!("pinned npm runtime changed before preparation");
    }
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command
        .arg("-p")
        .arg(sandbox)
        .arg(npm)
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(&runtime.env)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = command.spawn()?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| anyhow!("npm stderr pipe unavailable"))?;
    // Drain continuously so an untrusted lockfile cannot make npm fill a pipe
    // or grow daemon memory without bound. Keep only a small diagnostic prefix.
    let fd = stderr.as_raw_fd();
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        let _ = child.kill();
        let _ = child.wait();
        bail!("could not bound offline npm diagnostics");
    }
    const MAX_STDERR: usize = 4096;
    let mut captured = Vec::with_capacity(MAX_STDERR);
    let mut truncated = false;
    let mut eof = false;
    let mut status = None;
    let mut chunk = [0; 4096];
    loop {
        loop {
            match stderr.read(&mut chunk) {
                Ok(0) => {
                    eof = true;
                    break;
                }
                Ok(n) => {
                    let keep = n.min(MAX_STDERR.saturating_sub(captured.len()));
                    captured.extend_from_slice(&chunk[..keep]);
                    truncated |= keep < n;
                }
                Err(error) if error.kind() == ErrorKind::WouldBlock => break,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(error.into());
                }
            }
        }
        if status.is_none() {
            status = child.try_wait()?;
        }
        if status.is_some() && eof {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let status = status.expect("child status observed before stderr EOF");
    if !status.success() {
        let mut message = String::from_utf8_lossy(&captured).into_owned();
        if truncated {
            message.push_str("… (diagnostic output truncated)");
        }
        bail!(
            "offline npm preparation failed: {}",
            crate::overseer::bound(&message, MAX_STDERR + 64)
        );
    }
    Ok(())
}

fn npm_program(spec: &super::verification_supervisor::Spec) -> Result<PathBuf> {
    let plan = spec
        .dependencies
        .as_ref()
        .ok_or_else(|| anyhow!("npm dependency plan unavailable"))?;
    let program = plan
        .npm_program
        .as_ref()
        .ok_or_else(|| anyhow!("npm runtime unavailable"))?;
    if !spec
        .runtime
        .roots
        .iter()
        .any(|root| program.starts_with(root))
        || source::digest(&fs::read(program)?)
            != plan.npm_program_sha256.as_deref().unwrap_or_default()
    {
        bail!("pinned npm runtime changed before verification");
    }
    Ok(program.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_npm_request_and_plan_json_round_trip_without_cargo_fields() {
        let request = serde_json::json!({"npm":{"package_dirs":["."]}});
        let decoded: Request = serde_json::from_value(request.clone()).unwrap();
        assert_eq!(serde_json::to_value(decoded).unwrap(), request);

        let plan = serde_json::json!({"npm":[],"npm_program":null,"npm_program_sha256":null});
        let decoded: Plan = serde_json::from_value(plan.clone()).unwrap();
        assert_eq!(serde_json::to_value(decoded).unwrap(), plan);
    }

    fn local_entry(path: &str, bytes: usize) -> source::Entry {
        source::Entry {
            path: path.into(),
            mode: "100644".into(),
            bytes,
            oid: "unavailable-object-body".into(),
            sha256: "metadata-only".into(),
        }
    }

    fn locked_map(count: usize, resolved: &str, integrity: &str) -> serde_json::Map<String, Value> {
        (0..count)
            .map(|n| {
                (
                    format!("node_modules/dep-{n:04}"),
                    serde_json::json!({
                        "resolved":resolved, "integrity":integrity
                    }),
                )
            })
            .collect()
    }

    #[test]
    fn offline_check_allows_committed_archives_but_rejects_partial_coverage() {
        let mut plan: Plan = serde_json::from_value(serde_json::json!({
            "npm":[{"package_dir":".","package_json_sha256":"","package_lock_sha256":"",
                "tarballs":[{"resolved":"file:vendor/dep.tgz","integrity":""}]}],
            "cargo":{"workspaces":[],"packages":[{"name":"dep","version":"1.0.0","checksum":"",
                "archive":{"kind":"committed","path":"dep.crate","source_sha256":""}}]}
        })).unwrap();
        require_committed_archives(&plan).unwrap();
        plan.npm[0].tarballs.push(Tarball {
            resolved: "https://registry.npmjs.org/transitive/-/transitive-1.0.0.tgz".into(),
            integrity: String::new(),
        });
        assert!(require_committed_archives(&plan).is_err());
        plan.npm[0].tarballs.pop();
        let packages = &mut plan.cargo.as_mut().unwrap().packages;
        packages.push(cargo::Package {
            name: "transitive".into(),
            archive: cargo::ArchiveSource::CratesIo { url: String::new() },
            ..packages[0].clone()
        });
        assert!(require_committed_archives(&plan).is_err());
    }

    #[test]
    fn local_pinning_deduplicates_metadata_without_reading_tarball_bodies() {
        let integrity = format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode([0; 64])
        );
        let map = locked_map(2048, "file:vendor/dep.tgz", &integrity);
        let entries = [local_entry("vendor/dep.tgz", MAX_TARBALL_BYTES)];
        let (mut count, mut bytes) = (0, 0);
        // The body is deliberately unavailable. Pinning has no Git/file read
        // capability; even thousands of occurrences consume one metadata slot.
        let tarballs = pin_tarballs(&map, "", &entries, &mut count, &mut bytes).unwrap();
        assert_eq!(tarballs.len(), 1);
        assert_eq!(count, 1);
        assert_eq!(bytes, MAX_TARBALL_BYTES);
    }

    #[test]
    fn pinning_rejects_conflicting_urls_and_aggregate_limits_before_fetch() {
        let integrity = format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode([0; 64])
        );
        let entries = [local_entry("vendor/dep.tgz", 16)];
        let mut map = locked_map(2, "file:vendor/dep.tgz", &integrity);
        map.get_mut("node_modules/dep-0001").unwrap()["integrity"] = Value::String(format!(
            "sha512-{}",
            base64::engine::general_purpose::STANDARD.encode([1; 64])
        ));
        let (mut count, mut bytes) = (0, 0);
        assert!(pin_tarballs(&map, "", &entries, &mut count, &mut bytes)
            .unwrap_err()
            .to_string()
            .contains("conflicting integrity"));
        let map = locked_map(1, "file:vendor/dep.tgz", &integrity);
        // Totals include previously pinned package directories.
        let (mut count, mut bytes) = (MAX_TARBALLS, 0);
        assert!(pin_tarballs(&map, "", &entries, &mut count, &mut bytes)
            .unwrap_err()
            .to_string()
            .contains("512 locked tarballs total"));
        let (mut count, mut bytes) = (1, MAX_TOTAL_BYTES - 15);
        assert!(pin_tarballs(&map, "", &entries, &mut count, &mut bytes)
            .unwrap_err()
            .to_string()
            .contains("total size bound"));
    }

    #[test]
    fn wrong_local_integrity_stops_preparation_before_any_npm_command() {
        let operation = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(operation.path()).unwrap();
        let source = root.join("source");
        let scratch = root.join("scratch");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&scratch).unwrap();
        fs::write(source.join("package.json"), "{}").unwrap();
        fs::write(source.join("package-lock.json"), "{}").unwrap();
        fs::write(source.join("dep.tgz"), "wrong body").unwrap();
        let plan = Plan {
            npm: vec![NpmPackage {
                package_dir: ".".into(),
                package_json_sha256: source::digest(b"{}"),
                package_lock_sha256: source::digest(b"{}"),
                tarballs: vec![Tarball {
                    resolved: "file:dep.tgz".into(),
                    integrity: format!(
                        "sha512-{}",
                        base64::engine::general_purpose::STANDARD
                            .encode(Sha512::digest(b"expected body"))
                    ),
                }],
                allow_scripts: BTreeMap::new(),
            }],
            npm_program: None,
            npm_program_sha256: None,
            cargo: None,
        };
        let spec = super::super::verification_supervisor::Spec {
            run: "fixture".into(),
            request: "bad-integrity".into(),
            generation: 1,
            revision: 1,
            commit: "fixture".into(),
            common: root.join("absent-git"),
            integration: root.join("absent-integration"),
            operation: root.clone(),
            source,
            scratch: scratch.clone(),
            argv: vec!["unavailable-check".into()],
            cwd: ".".into(),
            timeout_ms: 1000,
            deadline_ms: crate::daemon::now() + 1000,
            entries: vec![],
            runtime: source::Runtime {
                roots: vec![],
                env: BTreeMap::from([(
                    "npm_config_cache".into(),
                    scratch.join("cache").to_string_lossy().into_owned(),
                )]),
                program: root.join("unavailable-check"),
                program_sha256: None,
            },
            dependency_request: None,
            dependencies: Some(plan.clone()),
            sandbox: String::new(),
        };
        // npm has no bound program: reaching cache-add would return a different
        // error. Invalid bytes must stop here, before cache or check execution.
        let error = prepare(&plan, &spec).unwrap_err().to_string();
        assert!(
            error.contains("tarball integrity does not match"),
            "{error}"
        );
        assert_eq!(fs::read_dir(scratch.join("cache")).unwrap().count(), 0);
        assert_eq!(
            fs::read_dir(scratch.join("npm-tarballs")).unwrap().count(),
            0
        );
    }

    #[test]
    fn fetch_enforces_remaining_total_bytes_before_caching() {
        let operation = tempfile::tempdir().unwrap();
        let package = operation.path().join("package");
        fs::create_dir(&package).unwrap();
        fs::write(package.join("dep.tgz"), b"123456789").unwrap();
        let tarball = Tarball {
            resolved: "file:dep.tgz".into(),
            integrity: format!(
                "sha512-{}",
                base64::engine::general_purpose::STANDARD.encode(Sha512::digest(b"123456789"))
            ),
        };
        let error = fetch(
            &tarball,
            &package,
            operation.path(),
            crate::daemon::now() + 1000,
            8,
        )
        .unwrap_err()
        .to_string();
        assert!(error.contains("total size bound"), "{error}");
        assert_eq!(
            fs::read_dir(operation.path().join("scratch/npm-tarballs"))
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn only_public_registry_https_urls_and_committed_files_are_accepted() {
        assert!(
            validate_registry_url("https://registry.npmjs.org/example/-/example-1.0.0.tgz").is_ok()
        );
        assert!(
            validate_registry_url("https://registry.npmjs.org/@scope/name/-/name-1.0.0.tgz")
                .is_ok()
        );
        for url in [
            "http://registry.npmjs.org/example.tgz",
            "https://registry.npmjs.org.evil.invalid/example.tgz",
            "https://registry.npmjs.org/example.tgz?token=x",
            "https://user@registry.npmjs.org/example.tgz",
            "https://registry.npmjs.org\\@evil.invalid/example.tgz",
        ] {
            assert!(validate_registry_url(url).is_err(), "accepted {url}");
        }
    }

    #[test]
    fn tarball_integrity_is_checked_before_cache_use() {
        let body = b"locked npm package";
        let sha512 = base64::engine::general_purpose::STANDARD.encode(Sha512::digest(body));
        assert!(integrity_matches(&format!("sha512-{sha512}"), body).unwrap());
        assert!(!integrity_matches(&format!("sha512-{sha512}"), b"changed").unwrap());
        assert!(parse_integrity("sha1-AAAA").is_err());
    }

    #[test]
    fn registry_download_refuses_redirect_responses() {
        use std::{io::Write, net::TcpListener, thread};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://registry.npmjs.org/other.tgz\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let agent = ureq::AgentBuilder::new().redirects(0).build();
        assert!(registry_response(&agent, &format!("http://{address}/package.tgz")).is_err());
        server.join().unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn cached_registry_tarball_installs_offline_and_passes_real_npm_check() {
        use std::process::Command;

        fn git(path: &Path, args: &[&str]) {
            let output = Command::new("/usr/bin/git")
                .current_dir(path)
                .args(args)
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "git {args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }

        let repo = tempfile::tempdir().unwrap();
        git(repo.path(), &["init", "-q"]);
        git(repo.path(), &["config", "user.name", "Fixture"]);
        git(
            repo.path(),
            &["config", "user.email", "fixture@example.invalid"],
        );
        let vendor = repo.path().join("vendor");
        let package = vendor.join("fixture-dep");
        let contents = package.join("package");
        fs::create_dir_all(&contents).unwrap();
        fs::write(
            contents.join("package.json"),
            r#"{"name":"fixture-dep","version":"1.0.0","main":"index.js"}"#,
        )
        .unwrap();
        fs::write(
            contents.join("index.js"),
            "module.exports = { value: 17 };\n",
        )
        .unwrap();
        let tarball = vendor.join("fixture-dep-1.0.0.tgz");
        let packed = Command::new("/usr/bin/tar")
            .current_dir(&package)
            .args(["-czf", tarball.to_str().unwrap(), "package"])
            .output()
            .unwrap();
        assert!(
            packed.status.success(),
            "tar: {}",
            String::from_utf8_lossy(&packed.stderr)
        );
        let integrity = base64::engine::general_purpose::STANDARD
            .encode(Sha512::digest(fs::read(&tarball).unwrap()));
        fs::write(repo.path().join("package.json"), r#"{"name":"swarm-npm-fixture","version":"1.0.0","scripts":{"test":"node test.js"},"dependencies":{"fixture-dep":"1.0.0"}}"#).unwrap();
        fs::write(
            repo.path().join("test.js"),
            "if (require('fixture-dep').value !== 17) process.exit(1);\n",
        )
        .unwrap();
        let lock = serde_json::json!({
            "name":"swarm-npm-fixture", "version":"1.0.0", "lockfileVersion":3, "requires":true,
            "packages":{
                "":{"name":"swarm-npm-fixture","version":"1.0.0","dependencies":{"fixture-dep":"1.0.0"}},
                "node_modules/fixture-dep":{"version":"1.0.0","resolved":"https://registry.npmjs.org/fixture-dep/-/fixture-dep-1.0.0.tgz","integrity":format!("sha512-{integrity}")}
            }
        });
        fs::write(
            repo.path().join("package-lock.json"),
            serde_json::to_vec_pretty(&lock).unwrap(),
        )
        .unwrap();
        git(repo.path(), &["add", "."]);
        git(repo.path(), &["commit", "-qm", "fixture"]);
        let common = source::common_dir(repo.path()).unwrap();
        let commit = String::from_utf8(
            Command::new("/usr/bin/git")
                .current_dir(repo.path())
                .args(["rev-parse", "HEAD"])
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap()
        .trim()
        .to_owned();
        let entries = source::manifest(&common, &commit).unwrap();
        let request = Request {
            npm: Some(NpmRequest {
                package_dirs: vec![".".into()],
            }),
            cargo: None,
        };
        let mut plan = pin(&common, &entries, Some(&request)).unwrap().unwrap();
        let operation = tempfile::tempdir().unwrap();
        let operation_root = fs::canonicalize(operation.path()).unwrap();
        let source_path = operation_root.join("source");
        let scratch = operation_root.join("scratch");
        fs::create_dir(&scratch).unwrap();
        let mut runtime =
            source::runtime(&["npm".into(), "test".into()], ".", &source_path, &scratch).unwrap();
        bind_runtime(&mut plan, &mut runtime).unwrap();
        let sandbox = source::policy(&source_path, &scratch, &runtime).unwrap();
        source::materialize(&common, &source_path, &entries).unwrap();
        let spec = super::super::verification_supervisor::Spec {
            run: "fixture".into(),
            request: "local-tarball".into(),
            generation: 1,
            revision: 1,
            commit,
            common,
            integration: repo.path().to_path_buf(),
            operation: operation_root,
            source: source_path.clone(),
            scratch: scratch.clone(),
            argv: vec!["npm".into(), "test".into()],
            cwd: ".".into(),
            timeout_ms: 120_000,
            deadline_ms: crate::daemon::now() + 120_000,
            entries,
            runtime: runtime.clone(),
            dependency_request: Some(request),
            dependencies: Some(plan.clone()),
            sandbox: sandbox.clone(),
        };
        // Match production's canonical operation path and private environment
        // directories before invoking an isolated npm substep directly.
        for value in runtime.env.values() {
            if Path::new(value).starts_with(&scratch) {
                fs::create_dir_all(value).unwrap();
            }
        }
        // Seed the same private npm cache through the production cache-add
        // command, while package-lock resolves this exact integrity to the
        // normal public registry URL. `npm ci` remains completely offline.
        let local_tarball = source_path.join("vendor/fixture-dep-1.0.0.tgz");
        run_npm(
            &spec,
            &source_path,
            &["cache", "add", local_tarball.to_str().unwrap(), "--offline"],
        )
        .unwrap();
        run_npm(
            &spec,
            &source_path,
            &[
                "ci",
                "--offline",
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
            ],
        )
        .unwrap();
        let output = Command::new("/usr/bin/sandbox-exec")
            .arg("-p")
            .arg(&sandbox)
            .arg(&runtime.program)
            .args(["test"])
            .current_dir(&source_path)
            .env_clear()
            .envs(&runtime.env)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "npm test: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
