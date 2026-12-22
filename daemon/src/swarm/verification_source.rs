//! Exact committed files for native checks. No checkout, attributes, filters,
//! repository configuration, linked .git directory or owner work is copied.
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const MAX_SOURCE: usize = 2 * 1024 * 1024 * 1024;
const MAX_HEADER: usize = 128;
const MAX_LINK: usize = 4096;
const COPY_BUFFER: usize = 64 * 1024;
const SOURCE_TIMEOUT: Duration = Duration::from_secs(300);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_FILES: usize = 20_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Entry {
    pub path: String,
    pub mode: String,
    pub oid: String,
    pub sha256: String,
    pub bytes: usize,
}

pub(crate) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn relative(value: &str, allow_dot: bool) -> Result<PathBuf> {
    let path = Path::new(value);
    if value.is_empty()
        || value.contains('\0')
        || path.is_absolute()
        || path.components().any(|c| match c {
            Component::Normal(s) => s.to_string_lossy().eq_ignore_ascii_case(".git"),
            Component::CurDir => !allow_dot,
            _ => true,
        })
    {
        bail!("verification path must stay inside the private source");
    }
    Ok(path.to_path_buf())
}

fn identity_file(path: &Path) -> Result<String> {
    let mut raw = String::new();
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        bail!("Git identity must be a regular file");
    }
    file.take(4097).read_to_string(&mut raw)?;
    if raw.len() > 4096 {
        bail!("Git identity path exceeds its bound");
    }
    Ok(raw)
}

/// Resolve the already-approved worktree's Git identity without loading the
/// owner's Git configuration or invoking helpers during verification admission.
pub(crate) fn common_dir(repo: &Path) -> Result<PathBuf> {
    let marker = repo.join(".git");
    let metadata = fs::symlink_metadata(&marker)?;
    let git_dir = if metadata.is_dir() {
        fs::canonicalize(marker)?
    } else if metadata.is_file() {
        let raw = identity_file(&marker)?;
        let named = raw
            .trim()
            .strip_prefix("gitdir: ")
            .ok_or_else(|| anyhow!("invalid repository Git identity"))?;
        fs::canonicalize(repo.join(named))?
    } else {
        bail!("unsupported repository Git identity");
    };
    let common = git_dir.join("commondir");
    let common = match fs::symlink_metadata(&common) {
        Ok(_) => fs::canonicalize(git_dir.join(identity_file(&common)?.trim()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => git_dir,
        Err(e) => return Err(e.into()),
    };
    if !common.is_dir() {
        bail!("repository Git identity is not a directory");
    }
    Ok(common)
}

fn nonblocking(file: &impl std::os::fd::AsRawFd) -> Result<()> {
    let fd = file.as_raw_fd();
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

/// Read-only plumbing, with no global/system config or external Git helpers.
pub(super) fn objects(common: &Path, args: &[&str], limit: usize) -> Result<Vec<u8>> {
    object_input(common, None, args, limit, None)
}

fn object_input(
    common: &Path,
    workspace: Option<&Path>,
    args: &[&str],
    limit: usize,
    input: Option<Vec<u8>>,
) -> Result<Vec<u8>> {
    object_stream(
        common,
        workspace,
        args,
        limit,
        input,
        Duration::from_secs(10),
        |out| {
            let mut bytes = Vec::new();
            out.read_to_end(&mut bytes)?;
            Ok(bytes)
        },
    )
}

/// The pipe is nonblocking so both stalled Git and an overlong copy are bounded.
/// Only bounded metadata requests use `object_input`; blob payloads never enter it.
struct ObjectReader<R> {
    pipe: R,
    remaining: usize,
    deadline: Instant,
    last_progress: Instant,
}

impl<R: Read> Read for ObjectReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        loop {
            let now = Instant::now();
            if now >= self.deadline || now.duration_since(self.last_progress) >= IDLE_TIMEOUT {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "committed source read timed out",
                ));
            }
            // Allow one byte beyond the bound only to detect oversized output.
            let capacity = buf.len().min(self.remaining.saturating_add(1));
            match self.pipe.read(&mut buf[..capacity]) {
                Ok(n) => {
                    if n > self.remaining {
                        return Err(std::io::Error::other(
                            "verification source exceeds its bound",
                        ));
                    }
                    self.remaining -= n;
                    if n > 0 {
                        self.last_progress = Instant::now();
                    }
                    return Ok(n);
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(2));
                }
                Err(e) => return Err(e),
            }
        }
    }
}

fn object_stream<T>(
    common: &Path,
    workspace: Option<&Path>,
    args: &[&str],
    limit: usize,
    input: Option<Vec<u8>>,
    timeout: Duration,
    consume: impl FnOnce(&mut dyn Read) -> Result<T>,
) -> Result<T> {
    if !cfg!(target_os = "macos") {
        bail!("native source projection requires the macOS sandbox");
    }
    let program = [
        "/Library/Developer/CommandLineTools/usr/bin/git",
        "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
    ]
    .into_iter()
    .find(|p| Path::new(p).is_file())
    .ok_or_else(|| anyhow!("qualified local Git installation unavailable"))?;
    let mut metadata = std::collections::BTreeSet::new();
    for path in [common, Path::new(program)] {
        for ancestor in path.ancestors() {
            metadata.insert(format!("(literal {})", quoted(ancestor)?));
        }
    }
    let git_dir = if let Some(workspace) = workspace {
        let raw = identity_file(&workspace.join(".git"))?;
        let named = raw
            .trim()
            .strip_prefix("gitdir: ")
            .ok_or_else(|| anyhow!("private integration is not a linked worktree"))?;
        let path = fs::canonicalize(workspace.join(named))?;
        if !path.starts_with(common) {
            bail!("private integration Git identity changed");
        }
        for ancestor in workspace.ancestors() {
            metadata.insert(format!("(literal {})", quoted(ancestor)?));
        }
        path
    } else {
        common.to_path_buf()
    };
    let extra_read = workspace
        .map(|p| quoted(p).map(|q| format!("(subpath {q})")))
        .transpose()?
        .unwrap_or_default();
    let worktree_args: Vec<std::ffi::OsString> = workspace
        .map(|w| vec!["--work-tree".into(), w.as_os_str().to_owned()])
        .unwrap_or_default();
    // Even a Git version/configuration that tries to fetch a missing promisor
    // object cannot reach the network or start a credential/remote helper.
    let sandbox = format!(
        "(version 1) (deny default) (deny process-fork) \
        (allow process-exec (literal {})) (allow sysctl-read) \
        (allow file-read-metadata {}) \
        (allow file-read* {extra_read} (subpath {}) (literal {}) (subpath \"/usr/lib\") \
            (subpath \"/System/Library\") (subpath {}) (literal \"/dev/null\") \
            (subpath \"/Library/Apple/usr/libexec/oah\") (subpath \"/Library/Apple/usr/lib\")) \
        (allow file-read-data (literal \"/\")) \
        (allow file-write-data (literal \"/dev/null\"))",
        quoted(Path::new(program))?,
        metadata.into_iter().collect::<Vec<_>>().join(" "),
        quoted(common)?,
        quoted(Path::new(program))?,
        quoted(Path::new(program).parent().unwrap().parent().unwrap())?
    );
    let mut child = Command::new("/usr/bin/sandbox-exec")
        // Git resolves its working directory even with an explicit --git-dir.
        // Keep that lookup inside the already permitted metadata directory.
        .current_dir(common)
        .arg("-p")
        .arg(sandbox)
        .arg(program)
        .arg("--no-replace-objects")
        .arg("--git-dir")
        .arg(git_dir)
        .args(worktree_args)
        .args([
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
        ])
        .args(args)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()?;
    let writer = input.map(|bytes| {
        let mut pipe = child.stdin.take().unwrap();
        std::thread::spawn(move || pipe.write_all(&bytes))
    });
    let mut reaped = false;
    let result = (|| {
        let out = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("Git output unavailable"))?;
        nonblocking(&out)?;
        let deadline = Instant::now() + timeout;
        let mut reader = std::io::BufReader::with_capacity(
            COPY_BUFFER,
            ObjectReader {
                pipe: out,
                remaining: limit,
                deadline,
                last_progress: Instant::now(),
            },
        );
        let value = consume(&mut reader)?;
        // Successful consumers must read exactly the bounded response.
        if reader.read(&mut [0; 1])? != 0 {
            bail!("unexpected Git object response");
        }
        loop {
            if let Some(status) = child.try_wait()? {
                reaped = true;
                if !status.success() {
                    bail!("committed source could not be read");
                }
                return Ok(value);
            }
            if Instant::now() >= deadline {
                bail!("committed source read timed out");
            }
            std::thread::sleep(Duration::from_millis(2));
        }
    })();
    // Also settle helpers on every error; no owner Git process is addressed.
    if result.is_err() && !reaped {
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        let _ = child.wait();
    }
    if let Some(writer) = writer {
        let _ = writer.join();
    }
    result
}

pub(super) fn valid_oid(oid: &str) -> bool {
    [40, 64].contains(&oid.len()) && oid.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parse one batch without retaining payloads. The consumer must exhaust its
/// length-limited blob; neither a malformed size nor a partial copy can succeed.
fn consume_blobs(
    input: &mut dyn Read,
    entries: &[&Entry],
    mut consume: impl FnMut(&Entry, usize, &mut dyn Read) -> Result<()>,
) -> Result<()> {
    if entries.len() > MAX_FILES {
        bail!("verification source has too many files");
    }
    let mut total = 0usize;
    for entry in entries {
        if !valid_oid(&entry.oid) {
            bail!("invalid committed object identity");
        }
        let mut header = Vec::with_capacity(MAX_HEADER);
        loop {
            let mut byte = [0];
            input.read_exact(&mut byte)?;
            if byte[0] == b'\n' {
                break;
            }
            if header.len() == MAX_HEADER {
                bail!("Git object header exceeds its bound");
            }
            header.push(byte[0]);
        }
        let fields = std::str::from_utf8(&header)?.split(' ').collect::<Vec<_>>();
        if fields.len() != 3 || fields[0] != entry.oid || fields[1] != "blob" {
            bail!("committed object unavailable locally; offline verification cannot fetch it");
        }
        if fields[2].is_empty() || !fields[2].bytes().all(|b| b.is_ascii_digit()) {
            bail!("invalid Git object size");
        }
        let size: usize = fields[2].parse()?;
        total = total
            .checked_add(size)
            .ok_or_else(|| anyhow!("source size overflow"))?;
        if total > MAX_SOURCE || (entry.mode == "120000" && size > MAX_LINK) {
            bail!("verification source or symlink exceeds its bound");
        }
        let mut blob = (&mut *input).take(size as u64);
        consume(entry, size, &mut blob)?;
        if blob.limit() != 0 {
            bail!("incomplete Git object response");
        }
        let mut boundary = [0];
        input.read_exact(&mut boundary)?;
        if boundary != [b'\n'] {
            bail!("invalid Git object boundary");
        }
    }
    if input.read(&mut [0; 1])? != 0 {
        bail!("unexpected Git object response");
    }
    Ok(())
}

pub(super) fn blobs(
    common: &Path,
    entries: &[&Entry],
    consume: impl FnMut(&Entry, usize, &mut dyn Read) -> Result<()>,
) -> Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    if entries.len() > MAX_FILES || entries.iter().any(|e| !valid_oid(&e.oid)) {
        bail!("invalid or oversized committed object request");
    }
    let input = entries
        .iter()
        .map(|e| format!("{}\n", e.oid))
        .collect::<String>()
        .into_bytes();
    object_stream(
        common,
        None,
        &["cat-file", "--batch"],
        MAX_SOURCE + MAX_FILES * (MAX_HEADER + 2),
        Some(input),
        SOURCE_TIMEOUT,
        |out| consume_blobs(out, entries, consume),
    )
}

/// Hash and optionally copy through one fixed buffer, including integrity reads.
fn copy_hash(input: &mut dyn Read, output: Option<&mut fs::File>) -> Result<(usize, String)> {
    copy_hash_until(input, output, Instant::now() + SOURCE_TIMEOUT)
}

fn copy_hash_until(
    input: &mut dyn Read,
    mut output: Option<&mut fs::File>,
    deadline: Instant,
) -> Result<(usize, String)> {
    let mut hasher = Sha256::new();
    let mut total = 0usize;
    let mut buf = [0; COPY_BUFFER];
    loop {
        if Instant::now() >= deadline {
            bail!("verification source copy timed out");
        }
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total = total
            .checked_add(n)
            .ok_or_else(|| anyhow!("source size overflow"))?;
        if total > MAX_SOURCE {
            bail!("verification source exceeds its bound");
        }
        hasher.update(&buf[..n]);
        if let Some(file) = output.as_mut() {
            file.write_all(&buf[..n])?;
        }
    }
    Ok((total, format!("{:x}", hasher.finalize())))
}

pub(super) fn worktree_clean(common: &Path, workspace: &Path, commit: &str) -> Result<bool> {
    let head = object_input(
        common,
        Some(workspace),
        &["rev-parse", "--verify", "HEAD"],
        256,
        None,
    )?;
    if std::str::from_utf8(&head)?.trim() != commit {
        return Ok(false);
    }
    Ok(object_input(
        common,
        Some(workspace),
        &["status", "--porcelain=v1", "-z"],
        1024 * 1024,
        None,
    )?
    .is_empty())
}

pub(crate) fn manifest(common: &Path, commit: &str) -> Result<Vec<Entry>> {
    let tree = objects(
        common,
        &["ls-tree", "-r", "-z", "--full-tree", commit],
        8 * 1024 * 1024,
    )?;
    let mut entries = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in tree.split(|b| *b == 0).filter(|s| !s.is_empty()) {
        let text = std::str::from_utf8(raw)
            .map_err(|_| anyhow!("non-UTF8 source paths are unsupported"))?;
        let (meta, path) = text
            .split_once('\t')
            .ok_or_else(|| anyhow!("invalid committed tree"))?;
        relative(path, false)?;
        if path.len() > 4096 {
            bail!("verification source path exceeds its bound");
        }
        let fields: Vec<_> = meta.split_whitespace().collect();
        if fields.len() != 3
            || fields[1] != "blob"
            || !valid_oid(fields[2])
            || !["100644", "100755", "120000"].contains(&fields[0])
        {
            bail!("native verification does not support submodules or special source entries");
        }
        if !seen.insert(path.to_lowercase()) || entries.len() >= MAX_FILES {
            bail!("verification source has ambiguous paths or too many files");
        }
        entries.push(Entry {
            path: path.into(),
            mode: fields[0].into(),
            oid: fields[2].into(),
            sha256: String::new(),
            bytes: 0,
        });
    }
    let mut identities = Vec::with_capacity(entries.len());
    blobs(
        common,
        &entries.iter().collect::<Vec<_>>(),
        |entry, size, input| {
            let (bytes, hash) = if entry.mode == "120000" {
                let mut target = Vec::with_capacity(size);
                input.read_to_end(&mut target)?;
                safe_link(&entry.path, &target)?;
                (target.len(), digest(&target))
            } else {
                copy_hash(input, None)?
            };
            if bytes != size {
                bail!("incomplete Git object response");
            }
            identities.push((bytes, hash));
            Ok(())
        },
    )?;
    for (entry, (bytes, hash)) in entries.iter_mut().zip(identities) {
        entry.bytes = bytes;
        entry.sha256 = hash;
    }
    Ok(entries)
}

fn safe_link(path: &str, bytes: &[u8]) -> Result<PathBuf> {
    if bytes.len() > MAX_LINK {
        bail!("source symlink exceeds its bound");
    }
    let target = std::str::from_utf8(bytes).map_err(|_| anyhow!("unsupported source symlink"))?;
    if target.is_empty() || target.contains('\0') || Path::new(target).is_absolute() {
        bail!("source symlink leaves the private source");
    }
    let mut depth = Path::new(path).parent().unwrap().components().count();
    for part in Path::new(target).components() {
        match part {
            Component::Normal(s) if !s.to_string_lossy().eq_ignore_ascii_case(".git") => depth += 1,
            Component::CurDir => {}
            Component::ParentDir if depth > 0 => depth -= 1,
            _ => bail!("source symlink leaves the private source"),
        }
    }
    Ok(target.into())
}

/// Resolve links component by component, including dangling targets. Lexical
/// validation alone misses a chain such as `a/up -> ..; link -> a/up/..`.
/// No target is opened, and a cycle or excessive expansion is refused.
fn confined_link(root: &Path, path: &Path) -> Result<()> {
    let mut current = fs::canonicalize(path.parent().unwrap())?;
    if !current.starts_with(root) {
        bail!("verification source parent escaped its snapshot");
    }
    let mut pending = vec![path.file_name().unwrap().to_os_string()];
    let mut followed = 0;
    while let Some(part) = pending.pop() {
        if part == "." || part.is_empty() {
            continue;
        }
        if part == ".." {
            if current == root || !current.pop() {
                bail!("source symlink leaves the private source");
            }
            continue;
        }
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => {
                followed += 1;
                if followed > 40 || meta.len() > MAX_LINK as u64 {
                    bail!("source symlink resolution exceeds its bound");
                }
                let target = fs::read_link(&current)?;
                let text = target
                    .to_str()
                    .filter(|s| s.len() <= MAX_LINK && !s.is_empty())
                    .ok_or_else(|| anyhow!("unsupported source symlink"))?;
                if target.is_absolute() {
                    bail!("source symlink leaves the private source");
                }
                current.pop();
                pending.extend(text.split('/').rev().map(std::ffi::OsString::from));
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

fn storage_required(entries: &[Entry]) -> Result<u64> {
    if entries.len() > MAX_FILES {
        bail!("verification source has too many files");
    }
    let mut bytes = 0u64;
    let mut allocation = 0u64;
    for entry in entries {
        let path = relative(&entry.path, false)?;
        if entry.path.len() > 4096
            || !["100644", "100755", "120000"].contains(&entry.mode.as_str())
            || (entry.mode == "120000" && entry.bytes > MAX_LINK)
        {
            bail!("verification source entry exceeds its bound or has an invalid mode");
        }
        bytes = bytes
            .checked_add(entry.bytes as u64)
            .ok_or_else(|| anyhow!("source size overflow"))?;
        if bytes > MAX_SOURCE as u64 {
            bail!("verification source exceeds its bound");
        }
        // Conservatively allow a filesystem block for each path component, even
        // shared parents, plus the rounded payload and a 64 MiB + 10% reserve.
        allocation = allocation
            .checked_add((entry.bytes as u64).div_ceil(4096) * 4096)
            .and_then(|n| n.checked_add(path.components().count() as u64 * 4096))
            .ok_or_else(|| anyhow!("source allocation overflow"))?;
    }
    allocation
        .checked_add(64 * 1024 * 1024 + bytes / 10)
        .ok_or_else(|| anyhow!("source allocation overflow"))
}

fn require_storage(entries: &[Entry], available: Option<u64>) -> Result<()> {
    let required = storage_required(entries)?;
    let available =
        available.ok_or_else(|| anyhow!("verification destination storage is unavailable"))?;
    if available < required {
        bail!("insufficient verification destination storage: need {required} bytes including reserve, have {available}");
    }
    Ok(())
}

pub(crate) fn materialize(common: &Path, source: &Path, entries: &[Entry]) -> Result<()> {
    require_storage(entries, crate::sys::disk_free(source))?;
    fs::create_dir(source)?;
    let result = (|| {
        fs::set_permissions(source, fs::Permissions::from_mode(0o700))?;
        // Separate bounded streams create symlinks last, so no write can ever
        // traverse a projected symlink. Only one symlink payload is retained.
        for links in [false, true] {
            let selected = entries
                .iter()
                .filter(|e| (e.mode == "120000") == links)
                .collect::<Vec<_>>();
            blobs(common, &selected, |entry, size, input| {
                if size != entry.bytes {
                    bail!("committed source changed during materialization");
                }
                let path = source.join(relative(&entry.path, false)?);
                fs::create_dir_all(path.parent().unwrap())?;
                let (bytes, hash) = if links {
                    let mut target = Vec::with_capacity(size);
                    input.read_to_end(&mut target)?;
                    if target.len() != size || digest(&target) != entry.sha256 {
                        bail!("committed source changed during materialization");
                    }
                    std::os::unix::fs::symlink(safe_link(&entry.path, &target)?, &path)?;
                    (target.len(), digest(&target))
                } else {
                    let mut file = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .custom_flags(libc::O_NOFOLLOW)
                        .mode(if entry.mode == "100755" { 0o755 } else { 0o644 })
                        .open(&path)?;
                    copy_hash(input, Some(&mut file))?
                };
                if bytes != entry.bytes || hash != entry.sha256 {
                    bail!("committed source changed during materialization");
                }
                Ok(())
            })?;
        }
        integrity(source, entries)
    })();
    if result.is_err() {
        // This directory was created by this invocation; never remove an
        // existing source on failed admission or leave a partial stream behind.
        fs::remove_dir_all(source)
            .map_err(|e| anyhow!("partial verification source cleanup failed: {e}"))?;
    }
    result
}

pub(crate) fn integrity(source: &Path, entries: &[Entry]) -> Result<()> {
    storage_required(entries)?;
    let root = fs::canonicalize(source)?;
    let deadline = Instant::now() + SOURCE_TIMEOUT;
    for entry in entries {
        if Instant::now() >= deadline {
            bail!("verification source integrity read timed out");
        }
        let path = source.join(relative(&entry.path, false)?);
        if !fs::canonicalize(path.parent().unwrap())?.starts_with(&root) {
            bail!("verification source parent escaped its snapshot");
        }
        let metadata = fs::symlink_metadata(&path)?;
        let (bytes, hash) = if entry.mode == "120000" {
            if !metadata.file_type().is_symlink() || metadata.len() > MAX_LINK as u64 {
                bail!("verification source mode changed");
            }
            use std::os::unix::ffi::OsStrExt;
            let target = fs::read_link(&path)?;
            let bytes = target.as_os_str().as_bytes();
            safe_link(&entry.path, bytes)?;
            confined_link(&root, &path)?;
            (bytes.len(), digest(bytes))
        } else {
            if !metadata.is_file()
                || metadata.len() != entry.bytes as u64
                || (metadata.permissions().mode() & 0o111 != 0) != (entry.mode == "100755")
            {
                bail!("verification source content or mode changed");
            }
            let file = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(&path)?;
            if !file.metadata()?.is_file() {
                bail!("verification source mode changed");
            }
            copy_hash_until(&mut file.take(entry.bytes as u64 + 1), None, deadline)?
        };
        if bytes != entry.bytes || hash != entry.sha256 {
            bail!("verification source content changed");
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Runtime {
    pub roots: Vec<PathBuf>,
    pub env: BTreeMap<String, String>,
    pub program: PathBuf,
    pub program_sha256: Option<String>,
}

/// The daemon's inherited PATH is host configuration, not model input. Discover
/// Node's executable and npm's own package without granting their enclosing
/// home/cache directories. Version-manager and bundled installations often do
/// not live in the system/Homebrew bin directories.
fn node_tools(path: Option<&std::ffi::OsStr>) -> BTreeMap<String, PathBuf> {
    let mut tools = BTreeMap::new();
    let Some(path) = path else { return tools };
    for name in ["node", "npm", "npx"] {
        for bin in std::env::split_paths(path) {
            let Ok(program) = fs::canonicalize(bin.join(name)) else { continue };
            if !fs::metadata(&program)
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            {
                continue;
            }
            if name != "node" {
                let actual = if name == "npm" {
                    let Some((_, cli)) = npm_cli_from_bin(&program) else { continue };
                    cli
                } else {
                    let Some(package) = program.parent().and_then(Path::parent) else { continue };
                    if program != package.join("bin/npx-cli.js") { continue; }
                    program.clone()
                };
                if name == "npx" {
                    let Some(package) = actual.parent().and_then(Path::parent) else { continue };
                    let Ok(file) = fs::File::open(package.join("package.json")) else { continue };
                    let mut bytes = Vec::new();
                    if file.take(64 * 1024).read_to_end(&mut bytes).is_err()
                        || serde_json::from_slice::<serde_json::Value>(&bytes)
                            .ok()
                            .is_none_or(|v| v["name"] != "npm")
                    {
                        continue;
                    }
                }
                tools.insert(name.into(), actual);
                break;
            }
            tools.insert(name.into(), program);
            break;
        }
    }
    tools
}

fn python_tool(path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    let path = path?;
    std::env::split_paths(path).find_map(|bin| {
        let program = fs::canonicalize(bin.join("python3")).ok()?;
        fs::metadata(&program)
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .then_some(program)
    })
}

/// Resolve either npm's direct CLI symlink or a version-manager shim to the
/// exact adjacent `lib/node_modules/npm` package. Never grant the enclosing
/// Node installation or global package directory as a read root.
pub(crate) fn npm_cli_from_bin(bin: &Path) -> Option<(PathBuf, PathBuf)> {
    let program = fs::canonicalize(bin).ok()?;
    let package = program
        .parent()
        .and_then(Path::parent)
        .filter(|root| program == root.join("bin/npm-cli.js"))
        .map(Path::to_path_buf)
        .or_else(|| {
            let node_root = program.parent()?.parent()?;
            fs::canonicalize(node_root.join("lib/node_modules/npm")).ok()
        })?;
    let package = fs::canonicalize(package).ok()?;
    let cli = fs::canonicalize(package.join("bin/npm-cli.js")).ok()?;
    if !cli.starts_with(&package)
        || !fs::metadata(&cli).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    {
        return None;
    }
    let file = fs::File::open(package.join("package.json")).ok()?;
    let mut bytes = Vec::new();
    if file.take(64 * 1024).read_to_end(&mut bytes).is_err()
        || serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .is_none_or(|value| value["name"] != "npm")
    {
        return None;
    }
    Some((package, cli))
}

/// Cargo resolves rustc and rustdoc via PATH. The Homebrew shims directory
/// is outside the sandbox, but the approved Cargo installation is readable.
fn prefer_cargo_bin(program: &Path, bins: &mut Vec<PathBuf>) {
    if program.file_name().is_some_and(|name| name == "cargo") {
        if let Some(bin) = program.parent().filter(|dir| dir.join("rustc").is_file()) {
            bins.retain(|other| other != bin);
            bins.insert(0, bin.to_path_buf());
        }
    }
}

/// Installation roots only. No model-provided read roots, account/profile env,
/// owner package caches, rustup settings, npmrc, keychain or Git config.
pub(crate) fn runtime(
    argv: &[String],
    cwd: &str,
    source: &Path,
    scratch: &Path,
) -> Result<Runtime> {
    let mut roots = Vec::new();
    for path in [
        "/bin",
        "/sbin",
        "/usr/bin",
        "/usr/sbin",
        "/usr/lib",
        "/usr/share",
        "/System/Library",
        "/Library/Apple/usr/libexec/oah",
        "/Library/Apple/usr/lib",
        // macOS LibreSSL can initialize from this OS-owned public configuration
        // even when OPENSSL_CONF is empty. No certificate/key directory is read.
        "/private/etc/ssl/openssl.cnf",
        "/Library/Developer/CommandLineTools",
        "/Applications/Xcode.app/Contents/Developer",
        "/opt/homebrew/Cellar",
        "/opt/homebrew/opt",
        "/usr/local/Cellar",
        "/usr/local/opt",
        "/usr/local/lib/node_modules",
    ] {
        if let Ok(path) = fs::canonicalize(path) {
            roots.push(path);
        }
    }
    let mut bins: Vec<PathBuf> = [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ]
    .iter()
    .map(PathBuf::from)
    .collect();
    let discovered = node_tools(std::env::var_os("PATH").as_deref());
    let developer_python_path = std::env::join_paths([
        "/Applications/Xcode.app/Contents/Developer/usr/bin",
        "/Library/Developer/CommandLineTools/usr/bin",
    ])?;
    // Prefer the exact developer Python over `/usr/bin/python3`, whose shim
    // consults xcode-select state outside this sandbox before it can run.
    let python = python_tool(Some(developer_python_path.as_os_str()))
        .or_else(|| python_tool(std::env::var_os("PATH").as_deref()))
        .filter(|program| roots.iter().any(|root| program.starts_with(root)));
    if let Some(node) = discovered.get("node") {
        roots.push(node.clone());
        bins.insert(0, node.parent().unwrap().to_path_buf());
        if let Some(node_root) = node.parent().and_then(Path::parent) {
            let headers = node_root.join("include/node");
            if headers.join("node.h").is_file() {
                roots.push(headers);
            }
        }
    }
    for name in ["npm", "npx"] {
        if let Some(program) = discovered.get(name) {
            roots.push(program.parent().unwrap().parent().unwrap().to_path_buf());
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        let toolchains = PathBuf::from(home).join(".rustup/toolchains");
        if let Ok(dirs) = fs::read_dir(&toolchains) {
            let mut installed: Vec<_> = dirs
                .flatten()
                .filter(|d| d.file_type().is_ok_and(|t| t.is_dir()))
                .filter_map(|d| fs::canonicalize(d.path()).ok())
                .filter(|p| fs::canonicalize(&toolchains).is_ok_and(|root| p.starts_with(root)))
                .filter(|p| p.join("bin/cargo").is_file())
                .collect();
            installed.sort_by_key(|p| {
                (
                    !p.file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("stable-"),
                    p.clone(),
                )
            });
            for p in installed.iter().rev() {
                bins.insert(0, p.join("bin"));
            }
            roots.extend(installed);
        }
    }
    roots.sort();
    roots.dedup();
    let named = Path::new(&argv[0]);
    let program = if argv[0].starts_with("./") {
        source
            .join(relative(cwd, true)?)
            .join(relative(&argv[0], true)?)
    } else {
        let candidates = if named.is_absolute() {
            vec![named.to_path_buf()]
        } else if named.components().count() == 1 {
            discovered
                .get(&argv[0])
                .cloned()
                .into_iter()
                .chain(bins.iter().map(|p| p.join(named)))
                .collect()
        } else {
            bail!("verification executable must be a supported runtime or ./source program");
        };
        candidates
            .into_iter()
            .filter_map(|p| fs::canonicalize(p).ok())
            .find(|p| {
                roots.iter().any(|r| p.starts_with(r))
                    && fs::metadata(p)
                        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            })
            .ok_or_else(|| {
                anyhow!("verification runtime unavailable in supported offline installation roots")
            })?
    };
    let program_sha256 = if program.starts_with(source) {
        None
    } else {
        prefer_cargo_bin(&program, &mut bins);
        Some(digest(&fs::read(&program)?))
    };
    let mut env = BTreeMap::new();
    for key in [
        "HOME",
        "TMPDIR",
        "TMP",
        "TEMP",
        "XDG_CACHE_HOME",
        "XDG_CONFIG_HOME",
        "CARGO_HOME",
        "CARGO_TARGET_DIR",
        "npm_config_cache",
        "PYTHONPYCACHEPREFIX",
    ] {
        env.insert(
            key.into(),
            scratch
                .join(key.to_lowercase())
                .to_string_lossy()
                .into_owned(),
        );
    }
    env.insert(
        "PATH".into(),
        std::env::join_paths(&bins)?.to_string_lossy().into_owned(),
    );
    env.insert("CARGO_NET_OFFLINE".into(), "true".into());
    env.insert("npm_config_offline".into(), "true".into());
    env.insert("npm_config_update_notifier".into(), "false".into());
    if let Some(node_root) = discovered
        .get("node")
        .and_then(|node| node.parent())
        .and_then(Path::parent)
        .filter(|root| root.join("include/node/node.h").is_file())
    {
        env.insert(
            "npm_config_nodedir".into(),
            node_root.to_string_lossy().into_owned(),
        );
    }
    env.insert("PYTHONNOUSERSITE".into(), "1".into());
    if let Some(python) = python {
        env.insert("PYTHON".into(), python.to_string_lossy().into_owned());
    }
    env.insert("GIT_CONFIG_NOSYSTEM".into(), "1".into());
    env.insert("GIT_CONFIG_GLOBAL".into(), "/dev/null".into());
    env.insert("GIT_TERMINAL_PROMPT".into(), "0".into());
    // Offline Cargo still initializes its TLS library. Use an empty private
    // configuration rather than reading host SSL configuration at startup.
    env.insert("OPENSSL_CONF".into(), "/dev/null".into());
    for developer in [
        "/Library/Developer/CommandLineTools",
        "/Applications/Xcode.app/Contents/Developer",
    ] {
        let sdk = Path::new(developer).join("SDKs/MacOSX.sdk");
        if sdk.is_dir() {
            env.insert("DEVELOPER_DIR".into(), developer.into());
            env.insert("SDKROOT".into(), sdk.to_string_lossy().into_owned());
            break;
        }
    }
    Ok(Runtime {
        roots,
        env,
        program,
        program_sha256,
    })
}

fn quoted(path: &Path) -> Result<String> {
    let text = path
        .to_str()
        .filter(|s| !s.chars().any(char::is_control))
        .ok_or_else(|| anyhow!("unsupported sandbox path"))?;
    Ok(format!(
        "\"{}\"",
        text.replace('\\', "\\\\").replace('"', "\\\"")
    ))
}

pub(crate) fn policy(source: &Path, scratch: &Path, runtime: &Runtime) -> Result<String> {
    let mut metadata = std::collections::BTreeSet::new();
    for path in runtime
        .roots
        .iter()
        .map(PathBuf::as_path)
        .chain([source, scratch])
    {
        for ancestor in path.ancestors() {
            metadata.insert(format!("(literal {})", quoted(ancestor)?));
        }
    }
    let reads = runtime
        .roots
        .iter()
        .map(|p| {
            Ok(format!(
                "({} {})",
                if p.is_file() { "literal" } else { "subpath" },
                quoted(p)?
            ))
        })
        .collect::<Result<Vec<_>>>()?
        .join(" ");
    // Fork/exec is necessary for compilers and test subprocesses. This policy
    // does not claim to prevent a child from detaching its process group.
    Ok(format!("(version 1)\n(deny default)\n\
        (allow process-fork)\n(allow process-exec)\n(allow signal (target same-sandbox))\n\
        (allow sysctl-read)\n\
        (allow file-read-metadata (literal \"/dev/null\") {})\n\
        (allow file-read* {reads} (subpath {}) (subpath {}))\n\
        (allow file-write* (subpath {}) (subpath {}))\n\
        (allow file-read-data (literal \"/\") (literal \"/dev/null\") (literal \"/dev/urandom\") (literal \"/dev/random\"))\n\
        (allow file-write-data (literal \"/dev/null\"))\n",
        metadata.into_iter().collect::<Vec<_>>().join(" "),
        quoted(source)?, quoted(scratch)?, quoted(source)?, quoted(scratch)?))
}

/// A context provider may inspect an exact private snapshot, but it may only
/// persist its index and caches under the operation scratch directory.
pub(crate) fn readonly_policy(source: &Path, scratch: &Path, runtime: &Runtime) -> Result<String> {
    let mut metadata = std::collections::BTreeSet::new();
    for path in runtime
        .roots
        .iter()
        .map(PathBuf::as_path)
        .chain([source, scratch])
    {
        for ancestor in path.ancestors() {
            metadata.insert(format!("(literal {})", quoted(ancestor)?));
        }
    }
    let reads = runtime
        .roots
        .iter()
        .map(|p| {
            Ok(format!(
                "({} {})",
                if p.is_file() { "literal" } else { "subpath" },
                quoted(p)?
            ))
        })
        .collect::<Result<Vec<_>>>()?
        .join(" ");
    Ok(format!("(version 1)\n(deny default)\n\
        (allow process-fork)\n(allow process-exec)\n(allow signal (target same-sandbox))\n\
        (allow sysctl-read)\n\
        (allow file-read-metadata (literal \"/dev/null\") {})\n\
        (allow file-read* {reads} (subpath {}) (subpath {}))\n\
        (allow file-write* (subpath {}))\n\
        (allow file-read-data (literal \"/\") (literal \"/dev/null\") (literal \"/dev/urandom\") (literal \"/dev/random\"))\n\
        (allow file-write-data (literal \"/dev/null\"))\n",
        metadata.into_iter().collect::<Vec<_>>().join(" "),
        quoted(source)?, quoted(scratch)?, quoted(scratch)?))
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn cargo_uses_its_canonical_bin_even_when_shims_are_unreadable() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("Cellar/rust/current/bin");
        let shims = dir.path().join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir(&shims).unwrap();
        for name in ["cargo", "rustc"] {
            fs::write(bin.join(name), "").unwrap();
            std::os::unix::fs::symlink(bin.join(name), shims.join(name)).unwrap();
        }
        let mut bins = vec![shims.clone()];
        let cargo = fs::canonicalize(shims.join("cargo")).unwrap();
        prefer_cargo_bin(&cargo, &mut bins);
        assert_eq!(bins[0], fs::canonicalize(bin).unwrap());
        assert_eq!(bins[1], shims);
    }

    #[test]
    fn node_discovery_uses_path_and_requires_the_npm_package() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("tools/bin");
        let package = dir.path().join("packages/npm");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(package.join("bin")).unwrap();
        for file in [bin.join("node"), package.join("bin/npm-cli.js")] {
            fs::write(&file, "#!/bin/sh\nexit 0\n").unwrap();
            fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::write(package.join("package.json"), r#"{"name":"npm"}"#).unwrap();
        std::os::unix::fs::symlink(package.join("bin/npm-cli.js"), bin.join("npm")).unwrap();
        let tools = node_tools(Some(bin.as_os_str()));
        assert_eq!(tools["node"], fs::canonicalize(bin.join("node")).unwrap());
        assert_eq!(tools["npm"], fs::canonicalize(package.join("bin/npm-cli.js")).unwrap());
        fs::write(package.join("package.json"), r#"{"name":"unrelated"}"#).unwrap();
        assert!(!node_tools(Some(bin.as_os_str())).contains_key("npm"));
    }

    #[test]
    fn python_discovery_returns_the_exact_executable_for_native_builds() {
        let dir = tempfile::tempdir().unwrap();
        let install = dir.path().join("python-version");
        let bin = install.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let exact = bin.join("python3.14");
        fs::write(&exact, "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(&exact, fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("python3.14", bin.join("python3")).unwrap();

        assert_eq!(
            python_tool(Some(bin.as_os_str())).unwrap(),
            fs::canonicalize(exact).unwrap()
        );
        fs::set_permissions(bin.join("python3.14"), fs::Permissions::from_mode(0o644)).unwrap();
        assert!(python_tool(Some(bin.as_os_str())).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn node_discovery_resolves_version_manager_npm_shim_to_exact_package() {
        let dir = tempfile::tempdir().unwrap();
        let install = dir.path().join("node-version");
        let bin = install.join("bin");
        let package = install.join("lib/node_modules/npm");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(package.join("bin")).unwrap();
        for file in [bin.join("node"), bin.join("npm"), package.join("bin/npm-cli.js")] {
            fs::write(&file, "#!/bin/sh\nexit 0\n").unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        fs::write(package.join("package.json"), r#"{"name":"npm"}"#).unwrap();

        let tools = node_tools(Some(bin.as_os_str()));
        assert_eq!(tools["npm"], fs::canonicalize(package.join("bin/npm-cli.js")).unwrap());
        assert_eq!(
            tools["npm"].parent().unwrap().parent().unwrap(),
            fs::canonicalize(&package).unwrap()
        );
    }

    fn git(repo: &Path, args: &[&str]) -> String {
        let output = Command::new("/usr/bin/git")
            .current_dir(repo)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_string()
    }
    fn repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        git(dir.path(), &["init", "-q"]);
        git(dir.path(), &["config", "user.name", "Fixture"]);
        git(
            dir.path(),
            &["config", "user.email", "fixture@example.invalid"],
        );
        git(dir.path(), &["config", "commit.gpgsign", "false"]);
        dir
    }
    fn commit(path: &Path) -> String {
        git(path, &["add", "."]);
        git(path, &["commit", "-qm", "fixture"]);
        git(path, &["rev-parse", "HEAD"])
    }

    #[test]
    #[ignore = "manual projection of an explicitly selected repository"]
    fn selected_repository_projection_preserves_exact_committed_files() {
        let repo = std::env::var_os("OVERSEER_PROJECTION_REPO")
            .expect("select the repository for this manual source check");
        let repo = Path::new(&repo);
        let common = common_dir(repo).unwrap();
        let commit = git(repo, &["rev-parse", "HEAD"]);
        let entries = manifest(&common, &commit).unwrap();
        let bytes: usize = entries.iter().map(|e| e.bytes).sum();
        let target = tempfile::tempdir().unwrap();
        let source = target.path().join("source");
        materialize(&common, &source, &entries).unwrap();
        integrity(&source, &entries).unwrap();
        assert!(!source.join(".git").exists());
        assert_eq!(git(repo, &["rev-parse", "HEAD"]), commit);
        eprintln!("projected commit={commit} files={} bytes={bytes}", entries.len());
    }

    fn entry(mode: &str, bytes: usize) -> Entry {
        Entry {
            path: "data".into(),
            mode: mode.into(),
            oid: "a".repeat(40),
            sha256: String::new(),
            bytes,
        }
    }

    #[test]
    fn batch_stream_rejects_malformed_oversized_and_incomplete_output() {
        let regular = entry("100644", 0);
        let link = entry("120000", 0);
        let cases = [
            (
                format!("{} blob 3\nabc!", regular.oid).into_bytes(),
                &regular,
            ),
            (
                format!("{} blob 5\nabc", regular.oid).into_bytes(),
                &regular,
            ),
            (
                format!("{} blob 0\n\nextra", regular.oid).into_bytes(),
                &regular,
            ),
            (
                format!("{} blob {}\n", regular.oid, MAX_SOURCE + 1).into_bytes(),
                &regular,
            ),
            (
                format!("{} blob {}\n", regular.oid, usize::MAX).into_bytes(),
                &regular,
            ),
            (
                format!("{} blob {}\n", regular.oid, MAX_LINK + 1).into_bytes(),
                &link,
            ),
            (format!("{} blob -1\n", regular.oid).into_bytes(), &regular),
            (format!("{} missing\n", regular.oid).into_bytes(), &regular),
            (
                format!("{} blob 0\n\n", "b".repeat(40)).into_bytes(),
                &regular,
            ),
            (vec![b'a'; MAX_HEADER + 1], &regular),
        ];
        for (bytes, entry) in cases {
            let mut input = std::io::Cursor::new(bytes);
            assert!(consume_blobs(&mut input, &[entry], |_, _, blob| {
                copy_hash(blob, None)?;
                Ok(())
            })
            .is_err());
        }
        let mut input = std::io::Cursor::new(format!("{} blob 3\nabc\n", regular.oid));
        assert!(
            consume_blobs(&mut input, &[&regular], |_, _, _| Ok(())).is_err(),
            "a consumer cannot leave an incomplete copy"
        );
        let mut input = std::io::Cursor::new(format!("{} blob 3\nabc\n", regular.oid));
        consume_blobs(&mut input, &[&regular], |_, size, blob| {
            let (bytes, hash) = copy_hash(blob, None)?;
            assert_eq!(bytes, size);
            assert_eq!(hash, digest(b"abc"));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn pipe_reader_enforces_output_and_absolute_deadline_bounds() {
        let now = Instant::now();
        let mut reader = ObjectReader {
            pipe: std::io::Cursor::new(b"abc"),
            remaining: 2,
            deadline: now + Duration::from_secs(1),
            last_progress: now,
        };
        assert!(reader.read_to_end(&mut Vec::new()).is_err());
        let mut reader = ObjectReader {
            pipe: std::io::Cursor::new(b"abc"),
            remaining: 3,
            deadline: now,
            last_progress: now,
        };
        assert_eq!(
            reader.read(&mut [0; 1]).unwrap_err().kind(),
            std::io::ErrorKind::TimedOut
        );
        let mut reader = ObjectReader {
            pipe: std::io::Cursor::new(b"abc"),
            remaining: 3,
            deadline: now + Duration::from_secs(1),
            last_progress: now - IDLE_TIMEOUT,
        };
        assert_eq!(
            reader.read(&mut [0; 1]).unwrap_err().kind(),
            std::io::ErrorKind::TimedOut
        );
    }

    #[test]
    fn projection_requires_available_storage_and_cleans_partial_sources() {
        let entries = vec![entry("100644", 4097)];
        let required = storage_required(&entries).unwrap();
        assert!(required > 64 * 1024 * 1024 + 8192);
        assert!(require_storage(&entries, None).is_err());
        assert!(require_storage(&entries, Some(required - 1)).is_err());
        require_storage(&entries, Some(required)).unwrap();
        assert!(storage_required(&[entry("100644", MAX_SOURCE + 1)]).is_err());
        assert!(storage_required(&[entry("100644", usize::MAX)]).is_err());
        let dir = repo();
        fs::write(dir.path().join("data"), b"payload").unwrap();
        let sha = commit(dir.path());
        let common = fs::canonicalize(dir.path().join(".git")).unwrap();
        let mut entries = manifest(&common, &sha).unwrap();
        entries[0].sha256 = digest(b"different");
        let target = tempfile::tempdir().unwrap();
        let source = target.path().join("source");
        assert!(materialize(&common, &source, &entries).is_err());
        assert!(
            !source.exists(),
            "failed copy must remove its private partial source"
        );
        fs::create_dir(&source).unwrap();
        fs::write(source.join("existing"), "keep").unwrap();
        assert!(materialize(&common, &source, &entries).is_err());
        assert_eq!(fs::read(source.join("existing")).unwrap(), b"keep");
    }

    #[test]
    fn projection_rejects_chained_symlink_escape_and_allows_confined_dangling_links() {
        let dir = repo();
        fs::create_dir(dir.path().join("a")).unwrap();
        std::os::unix::fs::symlink("..", dir.path().join("a/up")).unwrap();
        std::os::unix::fs::symlink("a/up/../missing", dir.path().join("escape")).unwrap();
        let sha = commit(dir.path());
        let common = fs::canonicalize(dir.path().join(".git")).unwrap();
        let entries = manifest(&common, &sha).unwrap();
        let target = tempfile::tempdir().unwrap();
        let source = target.path().join("source");
        assert!(materialize(&common, &source, &entries).is_err());
        assert!(!source.exists());
        git(dir.path(), &["rm", "-q", "escape"]);
        std::os::unix::fs::symlink("a/up/missing", dir.path().join("dangling")).unwrap();
        let sha = commit(dir.path());
        let entries = manifest(&common, &sha).unwrap();
        materialize(&common, &source, &entries).unwrap();
        integrity(&source, &entries).unwrap();
        fs::remove_file(source.join("dangling")).unwrap();
        std::os::unix::fs::symlink("dangling", source.join("dangling")).unwrap();
        assert!(integrity(&source, &entries).is_err());
        assert!(confined_link(
            &fs::canonicalize(&source).unwrap(),
            &source.join("dangling")
        )
        .is_err());
    }

    #[test]
    fn projection_streams_repository_larger_than_128_mib_and_detects_same_size_mutation() {
        use std::io::{Seek, SeekFrom};
        let dir = repo();
        let bytes = 128 * 1024 * 1024 + 1;
        // A sparse, compressible fixture exercises the real large Git stream
        // with minimal fixture allocation and a tiny compressed object database.
        fs::File::create(dir.path().join("large"))
            .unwrap()
            .set_len(bytes as u64)
            .unwrap();
        let sha = commit(dir.path());
        fs::remove_file(dir.path().join("large")).unwrap();
        let common = fs::canonicalize(dir.path().join(".git")).unwrap();
        let entries = manifest(&common, &sha).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].bytes, bytes);
        let target = tempfile::tempdir().unwrap();
        let source = target.path().join("source");
        materialize(&common, &source, &entries).unwrap();
        let mut file = OpenOptions::new()
            .write(true)
            .open(source.join("large"))
            .unwrap();
        file.seek(SeekFrom::Start(bytes as u64 / 2)).unwrap();
        file.write_all(&[1]).unwrap();
        drop(file);
        assert_eq!(
            fs::metadata(source.join("large")).unwrap().len(),
            bytes as u64
        );
        assert!(integrity(&source, &entries).is_err());
    }

    #[test]
    fn projection_keeps_export_ignored_binary_modes_and_links_without_filters() {
        let dir = repo();
        fs::write(
            dir.path().join(".gitattributes"),
            "binary export-ignore filter=unsafe\n",
        )
        .unwrap();
        fs::write(dir.path().join("binary"), [0, 1, 255, 10]).unwrap();
        fs::write(dir.path().join("check"), "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(dir.path().join("check"), fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("binary", dir.path().join("link")).unwrap();
        let sha = commit(dir.path());
        let common = fs::canonicalize(dir.path().join(".git")).unwrap();
        assert_eq!(common_dir(dir.path()).unwrap(), common);
        let linked_parent = tempfile::tempdir().unwrap();
        let linked = linked_parent.path().join("linked");
        git(
            dir.path(),
            &[
                "worktree",
                "add",
                "--detach",
                linked.to_str().unwrap(),
                &sha,
            ],
        );
        assert_eq!(common_dir(&linked).unwrap(), common);
        git(dir.path(), &["config", "filter.unsafe.smudge", "exit 99"]);
        let entries = manifest(&common, &sha).unwrap();
        let target = tempfile::tempdir().unwrap();
        let source = target.path().join("source");
        materialize(&common, &source, &entries).unwrap();
        assert_eq!(fs::read(source.join("binary")).unwrap(), [0, 1, 255, 10]);
        assert_eq!(
            fs::read_link(source.join("link")).unwrap(),
            Path::new("binary")
        );
        assert_ne!(
            fs::metadata(source.join("check"))
                .unwrap()
                .permissions()
                .mode()
                & 0o111,
            0
        );
        assert!(!source.join(".git").exists());
        fs::write(source.join("binary"), "mutated").unwrap();
        assert!(integrity(&source, &entries).is_err());
    }

    #[test]
    fn projection_refuses_external_symlinks_submodules_and_missing_promisor_objects() {
        let dir = repo();
        fs::write(dir.path().join("a"), "a").unwrap();
        let base = commit(dir.path());
        let common = fs::canonicalize(dir.path().join(".git")).unwrap();
        std::os::unix::fs::symlink("../outside", dir.path().join("escape")).unwrap();
        let bad = commit(dir.path());
        assert!(manifest(&common, &bad)
            .unwrap_err()
            .to_string()
            .contains("symlink"));
        git(dir.path(), &["rm", "-q", "escape"]);
        git(
            dir.path(),
            &[
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("160000,{base},module"),
            ],
        );
        git(dir.path(), &["commit", "-qm", "gitlink"]);
        let submodule = git(dir.path(), &["rev-parse", "HEAD"]);
        assert!(manifest(&common, &submodule)
            .unwrap_err()
            .to_string()
            .contains("submodules"));
        let blob = git(dir.path(), &["rev-parse", &format!("{base}:a")]);
        fs::remove_file(common.join("objects").join(&blob[..2]).join(&blob[2..])).unwrap();
        git(dir.path(), &["config", "remote.origin.promisor", "true"]);
        git(dir.path(), &["config", "remote.origin.url", "ext::false"]);
        git(dir.path(), &["config", "protocol.ext.allow", "always"]);
        assert!(
            manifest(&common, &base).is_err(),
            "missing objects must never be fetched"
        );
    }
}
