//! Lock-pinned crates.io preparation for native Swarm verification.
use super::{verification_source as source, verification_supervisor::Spec};
use anyhow::{anyhow, bail, Result};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Component, Path, PathBuf},
    time::Duration,
};

const MAX_PACKAGE_DIRS: usize = 16;
const MAX_CRATES: usize = 512;
const MAX_CRATE_BYTES: usize = 128 * 1024 * 1024;
pub(super) const MAX_TOTAL_BYTES: usize = 1024 * 1024 * 1024;
pub(super) const MAX_EXPANDED_BYTES: usize = 2 * 1024 * 1024 * 1024;
const MAX_VENDOR_FILES: usize = 100_000;
const MAX_ARCHIVE_PATH_BYTES: usize = 4096;
const MAX_TOTAL_ARCHIVE_PATH_BYTES: usize = 32 * 1024 * 1024;
const MAX_ARCHIVE_STREAM_BYTES: usize =
    MAX_EXPANDED_BYTES + MAX_VENDOR_FILES * 1024 + MAX_TOTAL_ARCHIVE_PATH_BYTES + 1024;
const MAX_LOCK_BYTES: usize = 8 * 1024 * 1024;
const CRATES_IO_SOURCE: &str = "registry+https://github.com/rust-lang/crates.io-index";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub package_dirs: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub local_crate_archives: Vec<LocalArchive>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct LocalArchive {
    pub name: String,
    pub version: String,
    pub path: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    pub workspaces: Vec<Workspace>,
    pub packages: Vec<Package>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Workspace {
    pub package_dir: String,
    pub manifest_sha256: String,
    pub lock_sha256: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Package {
    pub name: String,
    pub version: String,
    pub checksum: String,
    pub archive: ArchiveSource,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum ArchiveSource {
    CratesIo { url: String },
    Committed { path: String, source_sha256: String },
}

#[derive(Deserialize)]
struct LockFile {
    version: u64,
    package: Vec<LockPackage>,
}

#[derive(Deserialize)]
struct LockPackage {
    name: String,
    version: String,
    source: Option<String>,
    checksum: Option<String>,
}

pub(super) fn validate_request(request: &Request) -> Result<()> {
    if request.package_dirs.is_empty() || request.package_dirs.len() > MAX_PACKAGE_DIRS {
        bail!("Cargo package_dirs must contain 1-16 workspace roots");
    }
    let mut dirs = BTreeSet::new();
    for dir in &request.package_dirs {
        source::relative(dir, true)
            .map_err(|_| anyhow!("Cargo workspace root must stay inside committed source"))?;
        if !dirs.insert(dir.to_lowercase()) {
            bail!("duplicate Cargo workspace root");
        }
    }
    if request.local_crate_archives.len() > MAX_CRATES {
        bail!("Cargo local archive list exceeds 512 crates");
    }
    let mut archives = BTreeSet::new();
    for archive in &request.local_crate_archives {
        validate_name_version(&archive.name, &archive.version)?;
        source::relative(&archive.path, false)
            .map_err(|_| anyhow!("Cargo archive path must stay inside committed source"))?;
        if !archives.insert((archive.name.to_lowercase(), archive.version.clone())) {
            bail!("duplicate Cargo local archive mapping");
        }
    }
    Ok(())
}

pub(super) fn pin(
    common: &Path,
    entries: &[source::Entry],
    request: Option<&Request>,
    total_crates: &mut usize,
    local_bytes: &mut usize,
) -> Result<Option<Plan>> {
    let Some(request) = request else {
        return Ok(None);
    };
    validate_request(request)?;
    let mut local = BTreeMap::new();
    for archive in &request.local_crate_archives {
        if local
            .insert(
                (archive.name.to_lowercase(), archive.version.clone()),
                archive,
            )
            .is_some()
        {
            bail!("duplicate Cargo local archive mapping");
        }
    }
    let mut packages: BTreeMap<(String, String), Package> = BTreeMap::new();
    let mut workspaces = Vec::new();
    for dir in &request.package_dirs {
        let prefix = if dir == "." {
            String::new()
        } else {
            format!("{dir}/")
        };
        let manifest_path = format!("{prefix}Cargo.toml");
        let lock_path = format!("{prefix}Cargo.lock");
        let manifest = blob(common, entries, &manifest_path)?;
        let manifest_text =
            std::str::from_utf8(&manifest).map_err(|_| anyhow!("Cargo.toml is not UTF-8"))?;
        toml::from_str::<toml::Value>(manifest_text)
            .map_err(|_| anyhow!("Cargo.toml is not valid TOML"))?;
        let lock_bytes = blob(common, entries, &lock_path)?;
        let lock_text =
            std::str::from_utf8(&lock_bytes).map_err(|_| anyhow!("Cargo.lock is not UTF-8"))?;
        let lock: LockFile =
            toml::from_str(lock_text).map_err(|_| anyhow!("Cargo.lock is not valid TOML"))?;
        if lock.version != 4 {
            bail!("Cargo dependency preparation supports lockfile version 4 only");
        }
        workspaces.push(Workspace {
            package_dir: dir.clone(),
            manifest_sha256: source::digest(&manifest),
            lock_sha256: source::digest(&lock_bytes),
        });
        for locked in lock.package {
            let Some(source_name) = locked.source.as_deref() else {
                continue;
            };
            validate_registry_source(source_name)?;
            validate_name_version(&locked.name, &locked.version)?;
            let checksum = locked
                .checksum
                .ok_or_else(|| anyhow!("Cargo registry package has no lock checksum"))?
                .to_ascii_lowercase();
            validate_hex_sha256(&checksum)?;
            let identity = (locked.name.to_lowercase(), locked.version.clone());
            if let Some(existing) = packages.get(&identity) {
                if existing.checksum != checksum {
                    bail!("Cargo workspace locks disagree on a crates.io package checksum");
                }
                continue;
            }
            *total_crates = (*total_crates).saturating_add(1);
            if *total_crates > MAX_CRATES {
                bail!("npm and Cargo dependency preparation exceeds 512 locked archives total");
            }
            let archive = if let Some(local_archive) = local.remove(&identity) {
                let entry = entries
                    .iter()
                    .find(|entry| entry.path == local_archive.path)
                    .ok_or_else(|| {
                        anyhow!("committed Cargo archive is missing: {}", local_archive.path)
                    })?;
                if entry.mode != "100644" || entry.bytes > MAX_CRATE_BYTES {
                    bail!("committed Cargo archive must be a bounded regular file");
                }
                *local_bytes = (*local_bytes).saturating_add(entry.bytes);
                if *local_bytes > MAX_TOTAL_BYTES {
                    bail!("npm and Cargo committed archives exceed the 1 GiB combined bound");
                }
                ArchiveSource::Committed {
                    path: local_archive.path.clone(),
                    source_sha256: entry.sha256.clone(),
                }
            } else {
                ArchiveSource::CratesIo {
                    url: crate_url(&locked.name, &locked.version)?,
                }
            };
            packages.insert(
                identity,
                Package {
                    name: locked.name,
                    version: locked.version,
                    checksum,
                    archive,
                },
            );
        }
    }
    if !local.is_empty() {
        bail!("Cargo local archive does not match a locked crates.io package");
    }
    Ok(Some(Plan {
        workspaces,
        packages: packages.into_values().collect(),
    }))
}

fn blob(common: &Path, entries: &[source::Entry], path: &str) -> Result<Vec<u8>> {
    let entry = entries
        .iter()
        .find(|entry| entry.path == path)
        .ok_or_else(|| anyhow!("committed Cargo input is missing: {path}"))?;
    if entry.mode != "100644" || entry.bytes > MAX_LOCK_BYTES {
        bail!("Cargo manifest or lockfile must be a bounded committed regular file");
    }
    let mut bytes = Vec::with_capacity(entry.bytes);
    source::blobs(common, &[entry], |_entry, size, reader| {
        if size > MAX_LOCK_BYTES {
            bail!("Cargo input exceeds its bound");
        }
        reader.take(size as u64 + 1).read_to_end(&mut bytes)?;
        if bytes.len() != size {
            bail!("committed Cargo input size changed");
        }
        Ok(())
    })?;
    Ok(bytes)
}

fn validate_name_version(name: &str, version: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 128
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        || version.is_empty()
        || version.len() > 128
        || !version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'-'))
    {
        bail!("invalid Cargo package name or version");
    }
    Ok(())
}

fn validate_hex_sha256(checksum: &str) -> Result<()> {
    if checksum.len() != 64 || !checksum.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("Cargo lock checksum must be a SHA-256 hex digest");
    }
    Ok(())
}

fn validate_registry_source(source: &str) -> Result<()> {
    if source != CRATES_IO_SOURCE {
        bail!("Cargo lock contains an unsupported non-crates.io dependency");
    }
    Ok(())
}

fn crate_url(name: &str, version: &str) -> Result<String> {
    validate_name_version(name, version)?;
    Ok(format!(
        "https://static.crates.io/crates/{name}/{name}-{version}.crate"
    ))
}

pub(super) fn prepare(plan: &Plan, spec: &Spec, remaining_download_bytes: usize) -> Result<usize> {
    let source_root = fs::canonicalize(&spec.source)?;
    for workspace in &plan.workspaces {
        let dir =
            fs::canonicalize(source_root.join(source::relative(&workspace.package_dir, true)?))?;
        if !dir.starts_with(&source_root) || !dir.is_dir() {
            bail!("Cargo workspace root escapes the committed source");
        }
        for (file, expected) in [
            ("Cargo.toml", &workspace.manifest_sha256),
            ("Cargo.lock", &workspace.lock_sha256),
        ] {
            let bytes = fs::read(dir.join(file))?;
            if source::digest(&bytes) != *expected {
                bail!("Cargo manifest or lockfile changed after verification was pinned");
            }
        }
    }
    let vendor = spec.scratch.join("cargo-vendor");
    fs::create_dir_all(&vendor)?;
    fs::set_permissions(&vendor, fs::Permissions::from_mode(0o700))?;
    let archives = spec.scratch.join("cargo-archives");
    fs::create_dir_all(&archives)?;
    fs::set_permissions(&archives, fs::Permissions::from_mode(0o700))?;
    let mut downloaded = 0usize;
    let mut expanded = 0usize;
    let mut file_count = 0usize;
    let mut header_count = 0usize;
    let mut archive_path_bytes = 0usize;
    for package in &plan.packages {
        if crate::daemon::now() >= spec.deadline_ms {
            bail!("verification deadline elapsed during Cargo preparation");
        }
        let (path, archive_bytes) = match &package.archive {
            ArchiveSource::Committed {
                path,
                source_sha256,
            } => {
                let relative = source::relative(path, false)?;
                let source_file = fs::canonicalize(spec.source.join(relative))?;
                if !source_file.starts_with(fs::canonicalize(&spec.source)?)
                    || source::digest(&fs::read(&source_file)?) != *source_sha256
                {
                    bail!("committed Cargo archive changed after verification was pinned");
                }
                let bytes = verify_archive_checksum(&source_file, &package.checksum)?;
                (source_file, bytes)
            }
            ArchiveSource::CratesIo { url } => {
                let expected_url = crate_url(&package.name, &package.version)?;
                if url != &expected_url {
                    bail!("pinned Cargo archive URL changed");
                }
                let destination =
                    archives.join(format!("{}-{}.crate", package.name, package.version));
                let (bytes, digest) = fetch(
                    url,
                    &destination,
                    spec.deadline_ms,
                    remaining_download_bytes.saturating_sub(downloaded),
                )?;
                if digest != package.checksum.to_ascii_lowercase() {
                    bail!("Cargo archive checksum does not match Cargo.lock");
                }
                downloaded = downloaded.saturating_add(bytes);
                (destination, bytes)
            }
        };
        if matches!(&package.archive, ArchiveSource::Committed { .. }) {
            downloaded = downloaded.saturating_add(archive_bytes);
            if downloaded > remaining_download_bytes {
                bail!("npm and Cargo archives exceed the 1 GiB combined download bound");
            }
        }
        extract_crate(
            &path,
            package,
            &vendor,
            spec.deadline_ms,
            &mut expanded,
            &mut file_count,
            &mut header_count,
            &mut archive_path_bytes,
        )?;
    }
    let config = cargo_config(&vendor)?;
    fs::write(spec.scratch.join("cargo-vendor.toml"), config)?;
    Ok(downloaded)
}

fn fetch(
    url: &str,
    destination: &Path,
    deadline_ms: i64,
    remaining: usize,
) -> Result<(usize, String)> {
    if !url.starts_with("https://static.crates.io/crates/")
        || url.contains('?')
        || url.contains('#')
    {
        bail!("Cargo archive URL is outside the public crates.io download host");
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(5))
        .timeout_write(Duration::from_secs(5))
        .redirects(0)
        .build();
    let response = agent.get(url).call().map_err(|error| {
        anyhow!("Cargo archive download failed without following redirects: {error}")
    })?;
    if response.status() != 200 {
        bail!(
            "crates.io archive server returned HTTP {}",
            response.status()
        );
    }
    let mut reader = response.into_reader();
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(destination)?;
    let mut hash = Sha256::new();
    let mut total = 0usize;
    let mut buffer = [0u8; 16 * 1024];
    loop {
        if crate::daemon::now() >= deadline_ms {
            bail!("verification deadline elapsed during Cargo preparation");
        }
        let count = reader.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total = total.saturating_add(count);
        if total > MAX_CRATE_BYTES || total > remaining {
            bail!("Cargo archive exceeds its bounded download allowance");
        }
        hash.update(&buffer[..count]);
        file.write_all(&buffer[..count])?;
    }
    file.sync_all()?;
    Ok((total, format!("{:x}", hash.finalize())))
}

fn hash_file(path: &Path, max: usize) -> Result<(usize, String)> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut total = 0usize;
    let mut buffer = [0u8; 16 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total = total.saturating_add(count);
        if total > max {
            bail!("Cargo crate exceeds its per-archive bound");
        }
        hash.update(&buffer[..count]);
    }
    Ok((total, format!("{:x}", hash.finalize())))
}

fn verify_archive_checksum(path: &Path, expected: &str) -> Result<usize> {
    let (bytes, digest) = hash_file(path, MAX_CRATE_BYTES)?;
    if digest != expected.to_ascii_lowercase() {
        bail!("Cargo archive checksum does not match Cargo.lock");
    }
    Ok(bytes)
}

fn extract_crate(
    path: &Path,
    package: &Package,
    vendor: &Path,
    deadline_ms: i64,
    expanded: &mut usize,
    file_count: &mut usize,
    header_count: &mut usize,
    archive_path_bytes: &mut usize,
) -> Result<()> {
    extract_crate_with_limits(
        path,
        package,
        vendor,
        deadline_ms,
        expanded,
        file_count,
        header_count,
        archive_path_bytes,
        ExtractionLimits::default(),
    )
}

#[derive(Clone, Copy)]
struct ExtractionLimits {
    stream_bytes: usize,
    expanded_bytes: usize,
    entries: usize,
    path_bytes: usize,
    total_path_bytes: usize,
}

impl Default for ExtractionLimits {
    fn default() -> Self {
        Self {
            stream_bytes: MAX_ARCHIVE_STREAM_BYTES,
            expanded_bytes: MAX_EXPANDED_BYTES,
            entries: MAX_VENDOR_FILES,
            path_bytes: MAX_ARCHIVE_PATH_BYTES,
            total_path_bytes: MAX_TOTAL_ARCHIVE_PATH_BYTES,
        }
    }
}

struct BoundedReader<R> {
    inner: R,
    remaining: usize,
    deadline_ms: i64,
}

impl<R> BoundedReader<R> {
    fn new(inner: R, max_bytes: usize, deadline_ms: i64) -> Self {
        Self {
            inner,
            remaining: max_bytes,
            deadline_ms,
        }
    }
}

impl<R: Read> Read for BoundedReader<R> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if crate::daemon::now() >= self.deadline_ms {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Cargo archive deadline elapsed",
            ));
        }
        if output.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            let mut probe = [0u8; 1];
            return match self.inner.read(&mut probe)? {
                0 => Ok(0),
                _ => Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Cargo archive exceeds its decompressed stream bound",
                )),
            };
        }
        let limit = output.len().min(self.remaining);
        let count = self.inner.read(&mut output[..limit])?;
        self.remaining -= count;
        Ok(count)
    }
}

fn ensure_directory(path: &Path, count: &mut usize, max: usize) -> Result<()> {
    if path.is_dir() {
        return Ok(());
    }
    if path.exists() {
        bail!("Cargo archive path conflicts with an existing vendor entry");
    }
    let parent = path
        .parent()
        .ok_or_else(|| anyhow!("Cargo vendor path has no parent"))?;
    ensure_directory(parent, count, max)?;
    *count = (*count).saturating_add(1);
    if *count > max {
        bail!("Cargo vendor exceeds the 100,000 filesystem-entry bound");
    }
    fs::create_dir(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

fn extract_crate_with_limits(
    path: &Path,
    package: &Package,
    vendor: &Path,
    deadline_ms: i64,
    expanded: &mut usize,
    file_count: &mut usize,
    header_count: &mut usize,
    archive_path_bytes: &mut usize,
    limits: ExtractionLimits,
) -> Result<()> {
    let expected_root = format!("{}-{}", package.name, package.version);
    let crate_dir = vendor.join(&expected_root);
    ensure_directory(&crate_dir, file_count, limits.entries)?;
    let decoder = GzDecoder::new(File::open(path)?);
    let bounded = BoundedReader::new(decoder, limits.stream_bytes, deadline_ms);
    let mut archive = tar::Archive::new(bounded);
    let mut hashes = BTreeMap::new();
    let mut seen_paths = BTreeSet::new();
    let mut has_manifest = false;
    let mut pending_long_name: Option<String> = None;
    for item in archive.entries()?.raw(true) {
        if crate::daemon::now() >= deadline_ms {
            bail!("verification deadline elapsed during Cargo extraction");
        }
        let mut item = item?;
        *header_count = (*header_count).saturating_add(1);
        if *header_count > limits.entries {
            bail!("Cargo archives exceed the 100,000 physical header bound");
        }
        let entry_type = item.header().entry_type();
        if entry_type.is_gnu_longname() {
            if pending_long_name.is_some() {
                bail!("Cargo archive has consecutive GNU long-name headers");
            }
            let size = usize::try_from(item.header().size()?)?;
            if size == 0 || size > limits.path_bytes.saturating_add(1) {
                bail!("Cargo archive long path exceeds its bound");
            }
            let mut bytes = Vec::with_capacity(size);
            item.take(size as u64 + 1).read_to_end(&mut bytes)?;
            if bytes.len() != size
                || bytes.last() != Some(&0)
                || bytes[..bytes.len() - 1].contains(&0)
            {
                bail!("Cargo archive long path is malformed");
            }
            pending_long_name = Some(
                std::str::from_utf8(&bytes[..bytes.len() - 1])
                    .map_err(|_| anyhow!("Cargo archive long path is not UTF-8"))?
                    .to_owned(),
            );
            continue;
        }
        if !entry_type.is_file() && !entry_type.is_dir() {
            bail!("Cargo crate archive contains unsupported metadata, links, or special entries");
        }
        if pending_long_name.is_some() && entry_type.is_dir() {
            bail!("Cargo archive long path cannot describe a directory");
        }
        let archived_path = if let Some(name) = pending_long_name.take() {
            PathBuf::from(name)
        } else {
            item.path()?.into_owned()
        };
        if archived_path.as_os_str().len() > limits.path_bytes
            || archived_path.to_string_lossy().contains('\\')
        {
            bail!("Cargo archive path is too long or contains a backslash");
        }
        let mut components = archived_path.components();
        if components.next() != Some(Component::Normal(std::ffi::OsStr::new(&expected_root))) {
            bail!("Cargo crate archive has an unexpected root path");
        }
        let rest: PathBuf = components.collect();
        if rest
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
        {
            bail!("Cargo crate archive contains an unsafe path");
        }
        if rest.components().count() > 255
            || rest.components().any(|part| part.as_os_str().len() > 255)
        {
            bail!("Cargo archive path exceeds its component bounds");
        }
        let normalized = std::iter::once(expected_root.as_str())
            .chain(
                rest.components()
                    .filter_map(|part| part.as_os_str().to_str()),
            )
            .collect::<Vec<_>>()
            .join("/")
            .to_lowercase();
        *archive_path_bytes = (*archive_path_bytes)
            .saturating_add(normalized.len())
            .saturating_add(rest.as_os_str().len());
        if *archive_path_bytes > limits.total_path_bytes {
            bail!("Cargo archive paths exceed their aggregate bound");
        }
        if !seen_paths.insert(normalized) {
            bail!("Cargo crate archive contains a duplicate normalized path");
        }
        if rest.as_os_str().is_empty() {
            if !entry_type.is_dir() || item.header().size()? != 0 {
                bail!("Cargo crate archive has an invalid root entry");
            }
            continue;
        }
        let relative = rest
            .to_str()
            .ok_or_else(|| anyhow!("Cargo crate archive path is not UTF-8"))?
            .to_owned();
        let destination = crate_dir.join(&rest);
        if entry_type.is_dir() {
            if item.header().size()? != 0 {
                bail!("Cargo directory archive entry has data");
            }
            ensure_directory(&destination, file_count, limits.entries)?;
            continue;
        }
        if relative.eq_ignore_ascii_case(".cargo-checksum.json") {
            bail!("Cargo crate archive contains a reserved vendor checksum file");
        }
        let advertised = usize::try_from(item.header().size()?)?;
        if advertised > limits.expanded_bytes.saturating_sub(*expanded) {
            bail!("Cargo vendor exceeds the 2 GiB expanded-size bound");
        }
        if relative == "Cargo.toml" {
            has_manifest = true;
        }
        if let Some(parent) = destination.parent() {
            ensure_directory(parent, file_count, limits.entries)?;
        }
        *file_count = (*file_count).saturating_add(1);
        if *file_count > limits.entries {
            bail!("Cargo vendor exceeds the 100,000 filesystem-entry bound");
        }
        let archived_mode = item.header().mode()?;
        let file_mode = if archived_mode & 0o111 != 0 {
            0o700
        } else {
            0o600
        };
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(file_mode)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&destination)?;
        let mut hash = Sha256::new();
        let mut file_bytes = 0usize;
        let mut buffer = [0u8; 16 * 1024];
        loop {
            if crate::daemon::now() >= deadline_ms {
                bail!("verification deadline elapsed during Cargo extraction");
            }
            let count = item.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            file_bytes = file_bytes.saturating_add(count);
            if file_bytes > advertised
                || file_bytes > limits.expanded_bytes.saturating_sub(*expanded)
            {
                bail!("Cargo crate entry exceeds its advertised or expanded-size bound");
            }
            hash.update(&buffer[..count]);
            output.write_all(&buffer[..count])?;
        }
        if file_bytes != advertised {
            bail!("Cargo crate entry size differs from its header");
        }
        *expanded = (*expanded).saturating_add(file_bytes);
        fs::set_permissions(&destination, fs::Permissions::from_mode(file_mode))?;
        hashes.insert(relative, format!("{:x}", hash.finalize()));
    }
    let mut decoded_tail = archive.into_inner();
    io::copy(&mut decoded_tail, &mut io::sink())?;
    if pending_long_name.is_some() {
        bail!("Cargo archive ends after a GNU long-name header");
    }
    if !has_manifest {
        bail!("Cargo crate archive has no root Cargo.toml");
    }
    *file_count = (*file_count).saturating_add(1);
    if *file_count > limits.entries {
        bail!("Cargo vendor exceeds the 100,000 filesystem-entry bound");
    }
    let checksum =
        serde_json::to_vec(&serde_json::json!({"files":hashes,"package":package.checksum}))?;
    fs::write(crate_dir.join(".cargo-checksum.json"), checksum)?;
    Ok(())
}

fn cargo_config(vendor: &Path) -> Result<String> {
    let mut root = toml::map::Map::new();
    let source_dir = toml::Value::try_from(vendor.to_string_lossy().into_owned())?;
    let mut crates_io = toml::map::Map::new();
    crates_io.insert(
        "replace-with".into(),
        toml::Value::String("swarm-verified-vendor".into()),
    );
    let mut source_table = toml::map::Map::new();
    source_table.insert("crates-io".into(), toml::Value::Table(crates_io));
    let mut vendor_table = toml::map::Map::new();
    vendor_table.insert("directory".into(), source_dir);
    source_table.insert(
        "swarm-verified-vendor".into(),
        toml::Value::Table(vendor_table),
    );
    root.insert("source".into(), toml::Value::Table(source_table));
    Ok(toml::to_string(&toml::Value::Table(root))?)
}

pub(super) fn config_path(spec: &Spec) -> PathBuf {
    spec.scratch.join("cargo-vendor.toml")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn committed_locked_crate_prepares_and_cargo_check_runs_offline() {
        use flate2::{write::GzEncoder, Compression};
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
        fn archive(path: &Path) -> Vec<u8> {
            let encoder = GzEncoder::new(Vec::new(), Compression::default());
            let mut builder = tar::Builder::new(encoder);
            for (name, contents, mode) in [
                ("fixture-dep-1.0.0/Cargo.toml", b"[package]\nname='fixture-dep'\nversion='1.0.0'\nedition='2021'\n[lib]\npath='src/lib.rs'\n".as_slice(), 0o644),
                ("fixture-dep-1.0.0/src/lib.rs", b"pub fn answer() -> u32 { 42 }\n".as_slice(), 0o644),
                ("fixture-dep-1.0.0/build.rs", b"fn main() { let root = std::env::var_os(\"CARGO_MANIFEST_DIR\").unwrap(); let status = std::process::Command::new(\"./tools/check\").current_dir(root).status().unwrap(); assert!(status.success()); }\n".as_slice(), 0o644),
                ("fixture-dep-1.0.0/tools/check", b"#!/bin/sh\nexit 0\n".as_slice(), 0o755),
            ] {
                let mut header = tar::Header::new_gnu();
                header.set_size(contents.len() as u64);
                header.set_mode(mode);
                header.set_cksum();
                builder.append_data(&mut header, name, contents).unwrap();
            }
            builder.finish().unwrap();
            let bytes = builder.into_inner().unwrap().finish().unwrap();
            fs::write(path, &bytes).unwrap();
            bytes
        }

        let repo = tempfile::tempdir().unwrap();
        git(repo.path(), &["init", "-q"]);
        git(repo.path(), &["config", "user.name", "Fixture"]);
        git(
            repo.path(),
            &["config", "user.email", "fixture@example.invalid"],
        );
        fs::create_dir_all(repo.path().join("vendor")).unwrap();
        fs::create_dir_all(repo.path().join("src")).unwrap();
        let archive_path = "vendor/fixture-dep-1.0.0.crate";
        let bytes = archive(&repo.path().join(archive_path));
        let checksum = format!("{:x}", Sha256::digest(&bytes));
        fs::write(repo.path().join("Cargo.toml"), "[package]\nname='fixture-root'\nversion='0.1.0'\nedition='2021'\n[dependencies]\nfixture-dep='=1.0.0'\n").unwrap();
        fs::write(
            repo.path().join("src/lib.rs"),
            "pub fn value() -> u32 { fixture_dep::answer() }\n",
        )
        .unwrap();
        fs::write(repo.path().join("Cargo.lock"), format!(
            "version = 4\n\n[[package]]\nname = 'fixture-root'\nversion = '0.1.0'\ndependencies = ['fixture-dep']\n\n[[package]]\nname = 'fixture-dep'\nversion = '1.0.0'\nsource = '{CRATES_IO_SOURCE}'\nchecksum = '{checksum}'\n"
        )).unwrap();
        fs::create_dir_all(repo.path().join("secondary")).unwrap();
        fs::write(repo.path().join("secondary/Cargo.toml"), "[package]\nname='fixture-secondary'\nversion='0.1.0'\nedition='2021'\n[dependencies]\nfixture-dep='=1.0.0'\n").unwrap();
        fs::write(repo.path().join("secondary/Cargo.lock"), format!(
            "version = 4\n\n[[package]]\nname = 'fixture-secondary'\nversion = '0.1.0'\ndependencies = ['fixture-dep']\n\n[[package]]\nname = 'fixture-dep'\nversion = '1.0.0'\nsource = '{CRATES_IO_SOURCE}'\nchecksum = '{checksum}'\n"
        )).unwrap();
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
            package_dirs: vec![".".into(), "secondary".into()],
            local_crate_archives: vec![LocalArchive {
                name: "fixture-dep".into(),
                version: "1.0.0".into(),
                path: archive_path.into(),
            }],
        };
        let mut count = 0;
        let mut local_bytes = 0;
        let plan = pin(
            &common,
            &entries,
            Some(&request),
            &mut count,
            &mut local_bytes,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            plan.packages.len(),
            1,
            "one locked crate is downloaded and vendored once across roots"
        );
        let dependency_plan = super::super::verification_dependencies::Plan {
            npm: vec![],
            npm_program: None,
            npm_program_sha256: None,
            cargo: Some(plan),
        };

        let operation = tempfile::tempdir().unwrap();
        let operation_root = fs::canonicalize(operation.path()).unwrap();
        let source_path = operation_root.join("source");
        let scratch = operation_root.join("scratch");
        fs::create_dir(&scratch).unwrap();
        source::materialize(&common, &source_path, &entries).unwrap();
        let mut runtime = source::runtime(
            &["cargo".into(), "check".into()],
            ".",
            &source_path,
            &scratch,
        )
        .unwrap();
        for value in runtime.env.values() {
            if Path::new(value).starts_with(&scratch) {
                fs::create_dir_all(value).unwrap();
            }
        }
        let sandbox = source::policy(&source_path, &scratch, &runtime).unwrap();
        let spec = Spec {
            run: "fixture".into(),
            request: "cargo-offline".into(),
            generation: 1,
            revision: 1,
            commit,
            common,
            integration: repo.path().to_path_buf(),
            operation: operation_root,
            source: source_path.clone(),
            scratch: scratch.clone(),
            argv: vec!["cargo".into(), "check".into()],
            cwd: ".".into(),
            timeout_ms: 120_000,
            deadline_ms: crate::daemon::now() + 120_000,
            entries: entries.clone(),
            runtime: runtime.clone(),
            dependency_request: Some(super::super::verification_dependencies::Request {
                npm: None,
                cargo: Some(request.clone()),
            }),
            dependencies: Some(dependency_plan.clone()),
            sandbox: sandbox.clone(),
        };
        super::super::verification_dependencies::prepare(&dependency_plan, &spec).unwrap();
        let output = Command::new("/usr/bin/sandbox-exec")
            .arg("-p")
            .arg(&sandbox)
            .arg(&runtime.program)
            .arg("--config")
            .arg(config_path(&spec))
            .arg("--locked")
            .arg("--offline")
            .args(["check", "--manifest-path"])
            .arg(source_path.join("Cargo.toml"))
            .current_dir(&source_path)
            .env_clear()
            .envs(&runtime.env)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "cargo check: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_ne!(
            fs::metadata(scratch.join("cargo-vendor/fixture-dep-1.0.0/tools/check"))
                .unwrap()
                .permissions()
                .mode()
                & 0o100,
            0,
            "crate helper executable permission must be preserved for build.rs"
        );
        source::integrity(&source_path, &entries).unwrap();
    }

    #[cfg(target_os = "macos")]
    mod extraction_tests {
        use super::*;
        use flate2::{write::GzEncoder, Compression};

        fn archive(entries: &[(&str, &[u8], u32, u8)]) -> (tempfile::TempDir, PathBuf) {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("fixture.crate");
            let encoder = GzEncoder::new(Vec::new(), Compression::default());
            let mut builder = tar::Builder::new(encoder);
            for (name, bytes, mode, kind) in entries {
                let mut header = tar::Header::new_gnu();
                header.set_size(bytes.len() as u64);
                header.set_mode(*mode);
                header.set_entry_type(tar::EntryType::new(*kind));
                header.set_cksum();
                builder.append_data(&mut header, *name, *bytes).unwrap();
            }
            builder.finish().unwrap();
            let bytes = builder.into_inner().unwrap().finish().unwrap();
            fs::write(&path, bytes).unwrap();
            (dir, path)
        }

        fn package() -> Package {
            Package {
                name: "fixture-dep".into(),
                version: "1.0.0".into(),
                checksum: "a".repeat(64),
                archive: ArchiveSource::Committed {
                    path: "fixture.crate".into(),
                    source_sha256: "b".repeat(64),
                },
            }
        }

        fn extract(
            archive: &Path,
            vendor: &Path,
            limits: ExtractionLimits,
            deadline_ms: i64,
            headers: &mut usize,
            entries: &mut usize,
            expanded: &mut usize,
        ) -> Result<()> {
            let mut path_bytes = 0usize;
            extract_crate_with_limits(
                archive,
                &package(),
                vendor,
                deadline_ms,
                expanded,
                entries,
                headers,
                &mut path_bytes,
                limits,
            )
        }

        fn limits() -> ExtractionLimits {
            ExtractionLimits {
                stream_bytes: 16 * 1024,
                expanded_bytes: 16 * 1024,
                entries: 32,
                path_bytes: 128,
                total_path_bytes: 32 * 1024,
            }
        }

        #[test]
        fn rejects_decompressed_stream_over_limit_before_unbounded_expansion() {
            let huge = vec![b'x'; 4096];
            let (_dir, archive) = archive(&[("fixture-dep-1.0.0/Cargo.toml", &huge, 0o644, b'0')]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &archive,
                vendor.path(),
                ExtractionLimits {
                    stream_bytes: 1024,
                    ..limits()
                },
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result.unwrap_err().to_string().contains("stream bound"));
        }

        #[test]
        fn rejects_expanded_file_size_before_writing_it() {
            let body = b"12345";
            let (_dir, archive) = archive(&[("fixture-dep-1.0.0/Cargo.toml", body, 0o644, b'0')]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &archive,
                vendor.path(),
                ExtractionLimits {
                    expanded_bytes: 4,
                    ..limits()
                },
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("expanded-size bound"));
        }

        #[test]
        fn rejects_archive_checksum_mismatch() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("fixture.crate");
            fs::write(&path, b"not the pinned crate bytes").unwrap();
            let error = verify_archive_checksum(&path, &"a".repeat(64)).unwrap_err();
            assert!(error
                .to_string()
                .contains("checksum does not match Cargo.lock"));
        }

        #[test]
        fn rejects_oversized_pax_metadata_before_parsing_it() {
            let metadata = vec![b'x'; 4096];
            let (_dir, archive) = archive(&[("PaxHeaders/name", &metadata, 0o644, b'x')]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &archive,
                vendor.path(),
                limits(),
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("unsupported metadata"));
        }

        #[test]
        fn rejects_duplicate_directory_paths_and_counts_the_root_header() {
            let (_dir, duplicate_archive) = archive(&[
                ("fixture-dep-1.0.0/src/", &b""[..], 0o755, b'5'),
                ("fixture-dep-1.0.0/src/", &b""[..], 0o755, b'5'),
            ]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &duplicate_archive,
                vendor.path(),
                limits(),
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("duplicate normalized path"));

            let (_dir, root_archive) = archive(&[
                ("fixture-dep-1.0.0/", &b""[..], 0o755, b'5'),
                ("fixture-dep-1.0.0/Cargo.toml", &b"[package]"[..], 0o644, b'0'),
            ]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &root_archive,
                vendor.path(),
                ExtractionLimits {
                    entries: 1,
                    ..limits()
                },
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("physical header bound"));
        }

        #[test]
        fn counts_implicit_directories_toward_vendor_filesystem_limit() {
            let (_dir, archive) = archive(&[
                ("fixture-dep-1.0.0/Cargo.toml", b"[package]", 0o644, b'0'),
                ("fixture-dep-1.0.0/generated/file", b"x", 0o644, b'0'),
            ]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &archive,
                vendor.path(),
                ExtractionLimits {
                    entries: 2,
                    ..limits()
                },
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("filesystem-entry bound"));
        }

        #[test]
        fn rejects_archive_parent_traversal() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("fixture.crate");
            let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
            let mut header = tar::Header::new_gnu();
            header.set_size(1);
            header.set_mode(0o644);
            header.set_entry_type(tar::EntryType::new(b'0'));
            let unsafe_path = b"fixture-dep-1.0.0/../escape";
            header.as_mut_bytes()[..unsafe_path.len()].copy_from_slice(unsafe_path);
            header.set_cksum();
            builder.append(&header, b"x".as_slice()).unwrap();
            builder.finish().unwrap();
            fs::write(&path, builder.into_inner().unwrap().finish().unwrap()).unwrap();
            let archive = path;
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &archive,
                vendor.path(),
                limits(),
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result.unwrap_err().to_string().contains("unsafe path"));
            assert!(!vendor.path().join("escape").exists());
        }

        #[test]
        fn rejects_symlink_and_hard_link_entries() {
            // tar 0.4.45 fixed unpack_in following symlinks (RUSTSEC-2026-0067); Overseer
            // never unpacks links at all, whichever tar version is underneath.
            for kind in [b'2', b'1'] {
                let dir = tempfile::tempdir().unwrap();
                let path = dir.path().join("fixture.crate");
                let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
                let mut header = tar::Header::new_gnu();
                header.set_size(0);
                header.set_mode(0o777);
                header.set_entry_type(tar::EntryType::new(kind));
                header.set_path("fixture-dep-1.0.0/link").unwrap();
                header.set_link_name("../../outside").unwrap();
                header.set_cksum();
                builder.append(&header, std::io::empty()).unwrap();
                builder.finish().unwrap();
                fs::write(&path, builder.into_inner().unwrap().finish().unwrap()).unwrap();
                let vendor = tempfile::tempdir().unwrap();
                let (mut headers, mut entries, mut expanded) = (0, 0, 0);
                let result = extract(&path, vendor.path(), limits(), crate::daemon::now() + 10_000,
                    &mut headers, &mut entries, &mut expanded);
                assert!(result.unwrap_err().to_string().contains("links"), "entry type {}", kind as char);
                assert!(!vendor.path().join("fixture-dep-1.0.0/link").exists());
            }
        }

        #[test]
        fn accepts_bounded_gnu_long_path_without_preprocessing_metadata() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("fixture.crate");
            let long_path = format!("fixture-dep-1.0.0/{}.txt", "x".repeat(110));
            let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
            let mut header = tar::Header::new_gnu();
            header.set_size(9);
            header.set_mode(0o644);
            header.set_cksum();
            builder
                .append_data(
                    &mut header,
                    "fixture-dep-1.0.0/Cargo.toml",
                    b"[package]".as_slice(),
                )
                .unwrap();
            let name_bytes = format!("{long_path}\0").into_bytes();
            let mut long_header = tar::Header::new_gnu();
            long_header.set_size(name_bytes.len() as u64);
            long_header.set_mode(0o644);
            long_header.set_entry_type(tar::EntryType::new(b'L'));
            long_header.set_cksum();
            builder
                .append_data(&mut long_header, "LongLink", name_bytes.as_slice())
                .unwrap();
            let mut file_header = tar::Header::new_gnu();
            file_header.set_size(2);
            file_header.set_mode(0o644);
            file_header.set_cksum();
            builder
                .append_data(&mut file_header, "placeholder", b"ok".as_slice())
                .unwrap();
            builder.finish().unwrap();
            fs::write(&path, builder.into_inner().unwrap().finish().unwrap()).unwrap();

            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            extract(
                &path,
                vendor.path(),
                ExtractionLimits {
                    path_bytes: 256,
                    ..limits()
                },
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            )
            .unwrap();
            assert_eq!(
                fs::read(
                    vendor
                        .path()
                        .join("fixture-dep-1.0.0")
                        .join(format!("{}.txt", "x".repeat(110)))
                )
                .unwrap(),
                b"ok"
            );
        }

        #[test]
        fn rejects_oversized_gnu_long_name_before_path_parsing() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("fixture.crate");
            let name_bytes = format!("fixture-dep-1.0.0/{}\0", "x".repeat(32)).into_bytes();
            let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
            let mut long_header = tar::Header::new_gnu();
            long_header.set_size(name_bytes.len() as u64);
            long_header.set_mode(0o644);
            long_header.set_entry_type(tar::EntryType::new(b'L'));
            long_header.set_cksum();
            builder
                .append_data(&mut long_header, "LongLink", name_bytes.as_slice())
                .unwrap();
            builder.finish().unwrap();
            fs::write(&path, builder.into_inner().unwrap().finish().unwrap()).unwrap();

            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &path,
                vendor.path(),
                ExtractionLimits {
                    path_bytes: 16,
                    ..limits()
                },
                crate::daemon::now() + 10_000,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result
                .unwrap_err()
                .to_string()
                .contains("long path exceeds its bound"));
        }

        #[test]
        fn rejects_archive_after_deadline() {
            let (_dir, archive) =
                archive(&[("fixture-dep-1.0.0/Cargo.toml", b"[package]", 0o644, b'0')]);
            let vendor = tempfile::tempdir().unwrap();
            let mut headers = 0;
            let mut entries = 0;
            let mut expanded = 0;
            let result = extract(
                &archive,
                vendor.path(),
                limits(),
                crate::daemon::now() - 1,
                &mut headers,
                &mut entries,
                &mut expanded,
            );
            assert!(result.unwrap_err().to_string().contains("deadline"));
        }
    }

    #[test]
    fn accepts_only_locked_crates_io_and_safe_archive_names() {
        assert!(validate_registry_source(CRATES_IO_SOURCE).is_ok());
        assert!(validate_registry_source("registry+https://private.example/index").is_err());
        assert!(validate_registry_source("git+https://example.invalid/repo#abc").is_err());
        assert_eq!(
            crate_url("serde", "1.0.200").unwrap(),
            "https://static.crates.io/crates/serde/serde-1.0.200.crate"
        );
        assert!(crate_url("../serde", "1.0.0").is_err());
        assert!(crate_url("serde", "1.0.0/../../x").is_err());
        assert!(validate_hex_sha256(&"a".repeat(64)).is_ok());
        assert!(validate_hex_sha256("sha256-abcd").is_err());
    }

    #[test]
    fn cargo_source_config_uses_private_vendor_directory() {
        let config = cargo_config(Path::new("/private/run/scratch/cargo-vendor")).unwrap();
        assert!(config.contains("replace-with = \"swarm-verified-vendor\""));
        assert!(config.contains("/private/run/scratch/cargo-vendor"));
    }
}
