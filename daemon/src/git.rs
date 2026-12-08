//! Git plumbing. Every invocation passes arguments as a vector (never a shell string).
//! Snapshots use a private temporary index so the user's index, working tree, stash
//! and branches are never modified; snapshot commits are kept alive by hidden refs
//! under `refs/overseer/`.

use anyhow::{anyhow, bail, Context, Result};
use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::io::{Read, Seek, SeekFrom, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const SNAPSHOT_IDENTITY: [(&str, &str); 4] = [
    ("GIT_AUTHOR_NAME", "Overseer Snapshot"),
    ("GIT_AUTHOR_EMAIL", "overseer@localhost"),
    ("GIT_COMMITTER_NAME", "Overseer Snapshot"),
    ("GIT_COMMITTER_EMAIL", "overseer@localhost"),
];

pub fn git_env(cwd: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<Vec<u8>> {
    let _worktree_guard = if args.first() == Some(&"worktree") {
        worktree_metadata_lock(cwd, args.get(1) == Some(&"list"), None)?
    } else { None };
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd).args(args);
    // Never let a caller's GIT_DIR/GIT_INDEX_FILE leak into our plumbing.
    for var in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"] {
        cmd.env_remove(var);
    }
    cmd.env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0");
    for (k, v) in env {
        cmd.env(k, v);
    }
    let out = cmd.output().with_context(|| format!("running git {}", args.join(" ")))?;
    if !out.status.success() {
        bail!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(out.stdout)
}

pub fn git(cwd: &Path, args: &[&str]) -> Result<String> {
    Ok(String::from_utf8_lossy(&git_env(cwd, args, &[])?).trim_end_matches('\n').to_string())
}

/// Auto's external worktree effect must settle even when Git or a hook stalls.
/// Output is discarded because this command only needs a success status.
fn bounded_git_effect(cwd: &Path, args: &[&str], timeout: Duration) -> Result<()> {
    let deadline = Instant::now() + timeout;
    let _worktree_guard = worktree_metadata_lock(cwd, false, Some(deadline))?;
    bounded_git_until(cwd, args, deadline, None)
}

fn bounded_git_until(cwd: &Path, args: &[&str], deadline: Instant, output: Option<&File>) -> Result<()> {
    if Instant::now() >= deadline { bail!("bounded Git worktree effect timed out"); }
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd).args(args).stdin(Stdio::null())
        .stdout(match output { Some(file) => Stdio::from(file.try_clone()?), None => Stdio::null() })
        .stderr(Stdio::null()).process_group(0);
    for var in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"] {
        cmd.env_remove(var);
    }
    cmd.env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0");
    let mut child = cmd.spawn().context("starting bounded Git worktree effect")?;
    loop {
        if let Some(status) = child.try_wait()? {
            if status.success() { return Ok(()); }
            bail!("bounded Git worktree effect failed with {status}");
        }
        if Instant::now() >= deadline {
            // The launched Git process leads a separate group, so a helper or
            // hook cannot keep changing the worktree after this timeout.
            let _ = unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
            let _ = child.kill();
            let _ = child.wait();
            bail!("bounded Git worktree effect timed out");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Run Git with bytes on stdin, used for an already-reviewed patch without a disk copy.

// Git exposes a new .git/worktrees/<name> directory before all metadata exists.
// Its own per-worktree locks do not serialize other adds/removes scanning that
// directory. Coordinate Overseer callers across processes and linked checkouts.
// Keep this inode: unlinking it could give two callers different lock files.
const WORKTREE_LOCK: &str = "overseer-worktrees.lock";
fn read_only_lock_creation(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied || error.raw_os_error() == Some(libc::EROFS)
}
fn worktree_metadata_lock(cwd: &Path, shared: bool, deadline: Option<Instant>) -> Result<Option<File>> {
    let common = if let Some(deadline) = deadline {
        // Auto's original deadline covers discovery, lock contention and Git.
        // A file avoids a descendant retaining a capture pipe beyond that deadline.
        let mut output = tempfile::tempfile()?;
        bounded_git_until(cwd, &["rev-parse", "--path-format=absolute", "--git-common-dir"], deadline, Some(&output))?;
        if output.metadata()?.len() > 65536 { bail!("Git common directory output is too large"); }
        output.seek(SeekFrom::Start(0))?;
        let mut text = String::new(); output.read_to_string(&mut text)?;
        std::fs::canonicalize(text.trim_end_matches('\n'))?
    } else { common_dir(cwd)? };
    let file = common.join(WORKTREE_LOCK);
    let existing = || OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&file);
    let lock = if shared {
        match existing() {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                match OpenOptions::new().read(true).write(true).create(true).truncate(false)
                    .mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&file) {
                    Ok(file) => file,
                    Err(error) if read_only_lock_creation(&error) => {
                        // A read-only Git directory without a sentinel cannot be
                        // mutated by another Overseer under these credentials.
                        // Recheck in case a writer created its lock concurrently.
                        match existing() {
                            Ok(file) => file,
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                            Err(error) => return Err(error.into()),
                        }
                    }
                    Err(error) => return Err(error.into()),
                }
            }
            Err(error) => return Err(error.into()),
        }
    } else {
        OpenOptions::new().read(true).write(true).create(true).truncate(false)
            .mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&file)?
    };
    if !lock.metadata()?.is_file() { bail!("Git worktree lock must be a regular file"); }
    loop {
        let operation = (if shared { libc::LOCK_SH } else { libc::LOCK_EX })
            | if deadline.is_some() { libc::LOCK_NB } else { 0 };
        if unsafe { libc::flock(lock.as_raw_fd(), operation) } == 0 { return Ok(Some(lock)); }
        let error = std::io::Error::last_os_error();
        if error.kind() == std::io::ErrorKind::Interrupted { continue; }
        if deadline.is_some() && error.kind() == std::io::ErrorKind::WouldBlock {
            if Instant::now() >= deadline.unwrap() { bail!("bounded Git worktree effect timed out waiting for repository metadata"); }
            std::thread::sleep(Duration::from_millis(10));
        } else { return Err(error.into()); }
    }
}

pub fn git_stdin(cwd: &Path, args: &[&str], input: &[u8]) -> Result<String> {
    git_stdin_env(cwd, args, input, &[])
}

pub fn git_stdin_env(cwd: &Path, args: &[&str], input: &[u8], env: &[(&str, &str)]) -> Result<String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd).args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for var in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"] {
        cmd.env_remove(var);
    }
    cmd.env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0");
    for (k, v) in env {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().with_context(|| format!("running git {}", args.join(" ")))?;
    child.stdin.take().ok_or_else(|| anyhow!("git stdin unavailable"))?.write_all(input)?;
    let out = child.wait_with_output()?;
    if !out.status.success() {
        bail!("git {} failed: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end_matches('\n').to_string())
}

pub fn toplevel(path: &Path) -> Result<PathBuf> {
    let top = git(path, &["rev-parse", "--show-toplevel"])?;
    Ok(std::fs::canonicalize(top)?)
}

pub fn common_dir(path: &Path) -> Result<PathBuf> {
    let dir = git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    Ok(std::fs::canonicalize(dir)?)
}

/// The main checkout of a repository: where its `.git` folder is, else the checkout itself.
pub fn main_checkout(toplevel: &Path, common_dir: &Path) -> PathBuf {
    let holds_git_folder = common_dir.file_name().is_some_and(|name| name == ".git");
    let main = if holds_git_folder { common_dir.parent() } else { None };
    main.unwrap_or(toplevel).to_path_buf()
}

/// A folder's own checkout and its repository's main checkout, in one Git call.
pub fn checkout_and_repo(path: &Path) -> Result<(PathBuf, PathBuf)> {
    let answer = git(path, &["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"])?;
    let (top, common) = answer.split_once('\n').ok_or_else(|| anyhow!("git rev-parse answered without a common directory"))?;

    let top = std::fs::canonicalize(top)?;
    let common = std::fs::canonicalize(common)?;
    let repo = main_checkout(&top, &common);
    Ok((top, repo))
}

/// The repository a folder belongs to: a linked worktree's main checkout, never the worktree.
pub fn main_repo(path: &Path) -> Result<PathBuf> {
    Ok(checkout_and_repo(path)?.1)
}

pub fn rev_parse(path: &Path, rev: &str) -> Option<String> {
    if rev.starts_with('-') {
        return None;
    }
    git(path, &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")]).ok().filter(|s| !s.is_empty())
}

pub fn head(path: &Path) -> Option<String> {
    rev_parse(path, "HEAD")
}

pub fn head_branch(path: &Path) -> Option<String> {
    git(path, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().filter(|s| !s.is_empty())
}

pub fn merge_base(path: &Path, a: &str, b: &str) -> Option<String> {
    git(path, &["merge-base", a, b]).ok().filter(|s| !s.is_empty())
}

pub fn branches(path: &Path) -> Vec<String> {
    git(path, &["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"])
        .map(|s| s.lines().filter(|l| !l.ends_with("/HEAD")).map(str::to_string).collect())
        .unwrap_or_default()
}

/// Configured integration branch (`overseer.integrationBranch`), else origin/HEAD, else main/master.
pub fn default_branch(path: &Path) -> Option<String> {
    if let Ok(configured) = git(path, &["config", "--get", "overseer.integrationBranch"]) {
        if !configured.is_empty() && rev_parse(path, &configured).is_some() {
            return Some(configured);
        }
    }
    if let Ok(origin) = git(path, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]) {
        if !origin.is_empty() {
            return Some(origin);
        }
    }
    ["main", "master", "origin/main", "origin/master"].into_iter().find(|b| rev_parse(path, b).is_some()).map(str::to_string)
}

/// Where a new agent worktree starts when no base was chosen: the remote's default branch as it
/// is now, after a fetch, so an agent never works on a stale local copy. `note` says, in plain
/// words for the chat, why it started from the local checkout instead (offline, no remote).
#[derive(Debug, Clone, PartialEq)]
pub struct WorktreeStart {
    pub sha: String,
    pub from: String,
    pub note: Option<String>,
}

/// How long the fetch for a new worktree may take before Overseer starts from the local branch.
pub const START_FETCH_TIMEOUT: Duration = Duration::from_secs(15);

/// The remote's default-branch tip after `git fetch <remote>`, or the local `HEAD` with a note.
/// Only remote-tracking refs move; the owner's branches, index and files are left as they are.
pub fn latest_default_start(repo: &Path, timeout: Duration) -> Result<WorktreeStart> {
    let sha = rev_parse(repo, "HEAD").ok_or_else(|| anyhow!("repository has no commit to branch from"))?;
    let local = git(repo, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().filter(|b| !b.is_empty());
    let here = match &local { Some(b) => format!("your local {b} ({})", &sha[..7.min(sha.len())]), None => format!("your checkout ({})", &sha[..7.min(sha.len())]) };
    let local_start = |note: String| WorktreeStart { sha: sha.clone(), from: local.clone().unwrap_or_else(|| "HEAD".into()), note: Some(note) };
    let remotes: Vec<String> = git(repo, &["remote"]).unwrap_or_default().lines().map(str::to_string).filter(|r| !r.is_empty()).collect();
    let remote = if remotes.iter().any(|r| r == "origin") { "origin".to_string() } else if remotes.len() == 1 { remotes[0].clone() } else {
        return Ok(local_start(if remotes.is_empty() { format!("This repository has no remote, so the agent starts from {here}.") }
            else { format!("This repository has several remotes and none is called origin, so the agent starts from {here}.") }));
    };
    let deadline = Instant::now() + timeout;
    if bounded_git_until(repo, &["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--", &remote], deadline, None).is_err() {
        return Ok(local_start(format!("Overseer couldn't reach {remote} to get its latest default branch, so the agent starts from {here}, which may be behind.")));
    }
    let head = format!("refs/remotes/{remote}/HEAD");
    let tracking = |head: &str| git(repo, &["symbolic-ref", "--quiet", head]).ok().filter(|r| !r.is_empty());
    // A clone records the remote's default branch; a remote added later has to be asked once.
    let default = tracking(&head).or_else(|| {
        bounded_git_until(repo, &["remote", "set-head", "--auto", "--", &remote], deadline, None).ok()?;
        tracking(&head)
    });
    let Some(default) = default else {
        return Ok(local_start(format!("Overseer couldn't tell {remote}'s default branch, so the agent starts from {here}.")));
    };
    match rev_parse(repo, &default) {
        Some(tip) => Ok(WorktreeStart { sha: tip, from: default.trim_start_matches("refs/remotes/").to_string(), note: None }),
        None => Ok(local_start(format!("{remote}'s default branch isn't available here, so the agent starts from {here}."))),
    }
}

fn valid_branch_name(path: &Path, name: &str) -> bool {
    !name.starts_with('-') && git(path, &["check-ref-format", "--branch", name]).is_ok()
}

/// Create a new worktree on a new branch. Existing branches and paths are never reused
/// or deleted: a numeric suffix is appended until both are free.
/// Overseer's worktree folders start with this. VS Code's Git (1.143 and later) keeps a worktree
/// whose folder starts with `agents-` out of the Source Control list, under its repository, so
/// agents' worktrees do not each appear there as a repository of their own (the standalone audit's
/// B7). Any other worktree, including the owner's own, is listed as before.
pub const WORKTREE_DIR_PREFIX: &str = "agents-";

pub fn plan_worktree_add(repo: &Path, parent_dir: &Path, name: &str) -> Result<(PathBuf, String)> {
    let slug: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c.to_ascii_lowercase() } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(40)
        .collect();
    let slug = if slug.is_empty() { "task".to_string() } else { slug };
    for n in 0..100 {
        let suffix = if n == 0 { String::new() } else { format!("-{}", n + 1) };
        let branch = format!("overseer/{slug}{suffix}");
        let path = parent_dir.join(format!("{WORKTREE_DIR_PREFIX}{slug}{suffix}"));
        if path.exists() || rev_parse(repo, &format!("refs/heads/{branch}")).is_some() || !valid_branch_name(repo, &branch) {
            continue;
        }
        return Ok((path, branch));
    }
    bail!("could not find a free branch/path name for {slug}")
}

/// Perform only the exact branch/path that was selected before the external Git
/// effect. Auto journals this plan first, so recovery never guesses a suffix.
pub fn worktree_add_planned(repo: &Path, path: &Path, branch: &str, start: &str) -> Result<(PathBuf, String)> {
    worktree_add_planned_inner(repo, path, branch, start, false)
}

pub fn worktree_add_planned_auto(repo: &Path, path: &Path, branch: &str, start: &str) -> Result<(PathBuf, String)> {
    worktree_add_planned_inner(repo, path, branch, start, true)
}

fn auto_launch_owner_ref(work_unit_id: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(work_unit_id.as_bytes());
    let key = digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
    format!("refs/overseer/auto-launches/{key}")
}

/// Create or recover Auto's exact worktree effect. The private ref is written
/// before `git worktree add`, so an existing branch/path is reusable only when
/// Overseer can prove that this launch reserved it and every observable Git
/// property still matches the journaled plan.
pub fn worktree_add_owned_auto(repo: &Path, path: &Path, branch: &str, start: &str,
    work_unit_id: &str) -> Result<(PathBuf, String, bool)> {
    let owner_ref = auto_launch_owner_ref(work_unit_id);
    let marker = rev_parse(repo, &owner_ref);
    let branch_commit = rev_parse(repo, &format!("refs/heads/{branch}"));
    let path_exists = path.exists();
    match marker.as_deref() {
        Some(commit) if commit != start => bail!("automatic launch ownership marker changed"),
        None if path_exists || branch_commit.is_some() =>
            bail!("planned worktree exists without an automatic launch ownership marker"),
        None => {
            let zero = "0000000000000000000000000000000000000000";
            if git(repo, &["update-ref", &owner_ref, start, zero]).is_err()
                && rev_parse(repo, &owner_ref).as_deref() != Some(start) {
                bail!("could not reserve automatic launch worktree");
            }
        }
        Some(_) => {}
    }
    if !path_exists && branch_commit.is_none() {
        let (created, branch) = worktree_add_planned_inner(repo, path, branch, start, true)?;
        return Ok((created, branch, false));
    }
    if !path_exists || branch_commit.as_deref() != Some(start) {
        bail!("owned automatic launch worktree no longer matches its plan");
    }
    let canonical = std::fs::canonicalize(path)?;
    if !worktree_list(repo).into_iter().filter_map(|candidate| std::fs::canonicalize(candidate).ok())
        .any(|candidate| candidate == canonical) {
        bail!("owned automatic launch path is not a registered worktree");
    }
    let state = status(&canonical)?;
    if state.branch.as_deref() != Some(branch) || state.head.as_deref() != Some(start)
        || !state.is_clean() {
        bail!("owned automatic launch worktree changed after creation");
    }
    Ok((canonical, branch.to_string(), true))
}

pub fn release_auto_launch_owner(repo: &Path, work_unit_id: &str, start: &str) -> Result<()> {
    let owner_ref = auto_launch_owner_ref(work_unit_id);
    if rev_parse(repo, &owner_ref).as_deref() == Some(start) {
        git(repo, &["update-ref", "-d", &owner_ref, start])?;
    }
    Ok(())
}

fn worktree_add_planned_inner(repo: &Path, path: &Path, branch: &str, start: &str,
    auto: bool) -> Result<(PathBuf, String)> {
    if path.exists() || rev_parse(repo, &format!("refs/heads/{branch}")).is_some()
        || !valid_branch_name(repo, branch) {
        bail!("planned worktree branch or path is no longer free");
    }
    std::fs::create_dir_all(path.parent().ok_or_else(|| anyhow!("worktree parent unavailable"))?)?;
    let path_str = path.to_str().ok_or_else(|| anyhow!("non-UTF-8 path"))?;
    let args = ["worktree", "add", "-b", branch, path_str, start];
    if auto { bounded_git_effect(repo, &args, Duration::from_secs(20))?; }
    else { git(repo, &args)?; }
    Ok((std::fs::canonicalize(path)?, branch.to_string()))
}

pub fn worktree_add(repo: &Path, parent_dir: &Path, name: &str, start: &str) -> Result<(PathBuf, String)> {
    let (path, branch) = plan_worktree_add(repo, parent_dir, name)?;
    worktree_add_planned(repo, &path, &branch, start)
}

#[derive(Debug, Clone, Serialize)]
pub struct SnapshotTrees {
    pub head: Option<String>,
    pub index_tree: String,
    pub worktree_tree: String,
}

fn index_path(workspace: &Path) -> Result<PathBuf> {
    let p = git(workspace, &["rev-parse", "--path-format=absolute", "--git-path", "index"])?;
    Ok(PathBuf::from(p))
}

/// Trees for the current index and the full nonignored working tree, computed through
/// a private copy of the index. Nothing in the repository's index or checkout changes.
pub fn capture_trees(workspace: &Path, tmp_dir: &Path) -> Result<SnapshotTrees> {
    std::fs::create_dir_all(tmp_dir)?;
    let tmp = tmp_dir.join(format!("index-{}", uuid::Uuid::new_v4().simple()));
    let real = index_path(workspace)?;
    if real.exists() {
        std::fs::copy(&real, &tmp)?;
    }
    let tmp_str = tmp.to_str().ok_or_else(|| anyhow!("non-UTF-8 temp path"))?.to_string();
    let result = (|| {
        let env = [("GIT_INDEX_FILE", tmp_str.as_str())];
        // Unmerged (conflicted) entries cannot be written as a tree. Resolve them to their
        // working-tree content inside the private index only; the real index keeps its stages.
        let unmerged = String::from_utf8_lossy(&git_env(workspace, &["diff", "--name-only", "--diff-filter=U", "-z"], &env)?).to_string();
        let unmerged: Vec<&str> = unmerged.split('\0').filter(|p| !p.is_empty()).collect();
        if !unmerged.is_empty() {
            let mut args = vec!["add", "-A", "--"];
            args.extend(unmerged.iter().copied());
            git_env(workspace, &args, &env)?;
        }
        let index_tree = String::from_utf8_lossy(&git_env(workspace, &["write-tree"], &env)?).trim().to_string();
        git_env(workspace, &["add", "-A", "--", "."], &env)?;
        let worktree_tree = String::from_utf8_lossy(&git_env(workspace, &["write-tree"], &env)?).trim().to_string();
        Ok(SnapshotTrees { head: head(workspace), index_tree, worktree_tree })
    })();
    let _ = std::fs::remove_file(&tmp);
    let _ = std::fs::remove_file(tmp.with_extension("lock"));
    result
}

/// Record a tree as a commit object pinned by a hidden ref. Returns the commit SHA.
pub fn pin_tree(workspace: &Path, tree: &str, parent: Option<&str>, message: &str, refname: &str) -> Result<String> {
    let mut args = vec!["commit-tree", tree, "-m", message];
    if let Some(p) = parent {
        args.push("-p");
        args.push(p);
    }
    let commit = String::from_utf8_lossy(&git_env(workspace, &args, &SNAPSHOT_IDENTITY)?).trim().to_string();
    git(workspace, &["update-ref", refname, &commit])?;
    Ok(commit)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Change {
    /// A, M, D, R, C, T, U (unmerged), ? (untracked)
    pub status: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
}

pub fn diff_trees(workspace: &Path, a: &str, b: &str) -> Result<Vec<Change>> {
    let raw = git_env(workspace, &["diff-tree", "-r", "-z", "--no-commit-id", "--name-status", "-M", a, b], &[])?;
    let mut parts = raw.split(|c| *c == 0).map(|s| String::from_utf8_lossy(s).to_string());
    let mut out = Vec::new();
    while let Some(status) = parts.next() {
        if status.is_empty() {
            continue;
        }
        let code = status[..1].to_string();
        if code == "R" || code == "C" {
            let old = parts.next().unwrap_or_default();
            let new = parts.next().unwrap_or_default();
            out.push(Change { status: code, path: new, old_path: Some(old) });
        } else {
            let path = parts.next().unwrap_or_default();
            out.push(Change { status: code, path, old_path: None });
        }
    }
    Ok(out)
}

/// What committing everything in the worktree would record, file by file, in git's own
/// `status --porcelain` codes: A for a new file (untracked or added), M modified, D deleted,
/// R renamed (with the old path, as git reports a staged rename). A file added and then deleted
/// again records nothing, so it is left out.
pub fn uncommitted_changes(workspace: &Path) -> Result<Vec<Change>> {
    let raw = git_env(workspace, &["status", "--porcelain=v1", "-z", "--untracked-files=all"], &[])?;
    let mut parts = raw.split(|c| *c == 0).map(|s| String::from_utf8_lossy(s).to_string());
    let mut out = Vec::new();
    while let Some(rec) = parts.next() {
        if rec.len() < 4 {
            continue;
        }
        let (x, y, path) = (&rec[..1], &rec[1..2], rec[3..].to_string());
        let old_path = if x == "R" || x == "C" { parts.next() } else { None };
        if x == "A" && y == "D" {
            continue;
        }
        let status = if x == "?" { "A" } else if y == "D" { "D" } else if x != " " { x } else { y };
        out.push(Change { status: status.to_string(), path, old_path });
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Status {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub staged: Vec<Change>,
    pub unstaged: Vec<Change>,
    pub untracked: Vec<String>,
    pub conflicted: Vec<String>,
}

impl Status {
    pub fn is_clean(&self) -> bool {
        self.staged.is_empty() && self.unstaged.is_empty() && self.untracked.is_empty() && self.conflicted.is_empty()
    }
}

pub fn status(workspace: &Path) -> Result<Status> {
    let raw = git_env(workspace, &["status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames"], &[])?;
    let mut st = Status { branch: head_branch(workspace), head: head(workspace), ..Default::default() };
    let mut records = raw.split(|c| *c == 0).map(|s| String::from_utf8_lossy(s).to_string());
    while let Some(rec) = records.next() {
        if rec.is_empty() {
            continue;
        }
        match &rec[..1] {
            "1" => {
                let fields: Vec<&str> = rec.splitn(9, ' ').collect();
                if fields.len() < 9 {
                    continue;
                }
                let (x, y) = (&fields[1][..1], &fields[1][1..2]);
                let path = fields[8].to_string();
                if x != "." {
                    st.staged.push(Change { status: x.to_string(), path: path.clone(), old_path: None });
                }
                if y != "." {
                    st.unstaged.push(Change { status: y.to_string(), path, old_path: None });
                }
            }
            "2" => {
                let fields: Vec<&str> = rec.splitn(10, ' ').collect();
                let orig = records.next().unwrap_or_default();
                if fields.len() < 10 {
                    continue;
                }
                let (x, y) = (&fields[1][..1], &fields[1][1..2]);
                let path = fields[9].to_string();
                if x != "." {
                    st.staged.push(Change { status: x.to_string(), path: path.clone(), old_path: Some(orig.clone()) });
                }
                if y != "." {
                    st.unstaged.push(Change { status: y.to_string(), path, old_path: Some(orig) });
                }
            }
            "u" => {
                let fields: Vec<&str> = rec.splitn(11, ' ').collect();
                if let Some(p) = fields.get(10) {
                    st.conflicted.push(p.to_string());
                }
            }
            "?" => st.untracked.push(rec[2..].to_string()),
            _ => {}
        }
    }
    Ok(st)
}

/// Does `path` exist in `tree_ish`?
pub fn tree_has(workspace: &Path, tree_ish: &str, path: &str) -> bool {
    git(workspace, &["cat-file", "-e", &format!("{tree_ish}:{path}")]).is_ok()
}

pub fn show_blob(workspace: &Path, tree_ish: &str, path: &str) -> Result<Vec<u8>> {
    git_env(workspace, &["cat-file", "blob", &format!("{tree_ish}:{path}")], &[])
}

pub fn is_ancestor(workspace: &Path, a: &str, b: &str) -> bool {
    Command::new("git").current_dir(workspace).args(["merge-base", "--is-ancestor", a, b]).status().map(|s| s.success()).unwrap_or(false)
}

pub fn worktree_list(repo: &Path) -> Vec<PathBuf> {
    git(repo, &["worktree", "list", "--porcelain"])
        .map(|s| s.lines().filter_map(|l| l.strip_prefix("worktree ")).map(PathBuf::from).collect())
        .unwrap_or_default()
}

/// The checkout of this repository that has `branch` checked out.
pub fn checkout_of_branch(repo: &Path, branch: &str) -> Option<PathBuf> {
    let listing = git(repo, &["worktree", "list", "--porcelain"]).ok()?;
    let wanted = format!("branch refs/heads/{branch}");

    let entry = listing.split("\n\n").find(|entry| entry.lines().any(|line| line == wanted))?;
    let path = entry.lines().find_map(|line| line.strip_prefix("worktree "))?;
    Some(PathBuf::from(path))
}

/// Which non-ignored files differ between two trees, without rename detection: `(status, path)`
/// with A (only in `to`), D (only in `from`), M or T. A rename is a D and an A.
pub fn tree_changes(workspace: &Path, from: &str, to: &str) -> Result<Vec<(char, String)>> {
    let raw = git_env(workspace, &["diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", "--name-status", from, to], &[])?;
    let mut parts = raw.split(|c| *c == 0).map(|s| String::from_utf8_lossy(s).to_string());
    let mut out = Vec::new();
    while let Some(status) = parts.next() {
        if status.is_empty() { continue; }
        let path = parts.next().unwrap_or_default();
        out.push((status.chars().next().unwrap_or('M'), path));
    }
    Ok(out)
}

/// Puts a checkout's files and index back exactly as a checkpoint recorded them (Rewind and Fork,
/// standalone audit G4): `current` is a tree of the checkout's non-ignored files now (from
/// `capture_trees`), `worktree_tree` and `index_tree` the checkpoint's. Files the checkpoint had are
/// written from it (contents and modes), files it did not have are removed, and the index becomes
/// the checkpoint's; ignored files are never touched. HEAD and branches are the caller's business.
pub fn restore_checkpoint(workspace: &Path, current: &str, worktree_tree: &str, index_tree: &str, tmp_dir: &Path) -> Result<Vec<(char, String)>> {
    let changes = tree_changes(workspace, current, worktree_tree)?;
    std::fs::create_dir_all(tmp_dir)?;
    let tmp = tmp_dir.join(format!("restore-index-{}", uuid::Uuid::new_v4().simple()));
    let tmp_str = tmp.to_str().ok_or_else(|| anyhow!("non-UTF-8 temp path"))?.to_string();
    let result = (|| -> Result<()> {
        // Removed first: a file may give way to a directory of the same name, or the other way round.
        for (status, path) in &changes {
            if *status == 'D' {
                let file = workspace.join(path);
                if file.symlink_metadata().is_ok() { std::fs::remove_file(&file).with_context(|| format!("removing {path}"))?; }
                let mut dir = file.parent();
                while let Some(d) = dir {
                    if d == workspace || std::fs::remove_dir(d).is_err() { break; }
                    dir = d.parent();
                }
            }
        }
        let written: Vec<&str> = changes.iter().filter(|(s, _)| *s != 'D').map(|(_, p)| p.as_str()).collect();
        if !written.is_empty() {
            let env = [("GIT_INDEX_FILE", tmp_str.as_str())];
            git_env(workspace, &["read-tree", worktree_tree], &env)?;
            let mut list = Vec::new();
            for p in &written { list.extend_from_slice(p.as_bytes()); list.push(0); }
            git_stdin_env(workspace, &["checkout-index", "-f", "-z", "--stdin"], &list, &env)?;
        }
        git(workspace, &["read-tree", index_tree])?;
        Ok(())
    })();
    let _ = std::fs::remove_file(&tmp);
    let _ = std::fs::remove_file(tmp.with_extension("lock"));
    result.map(|_| changes)
}

pub fn worktree_remove(repo: &Path, path: &Path) -> Result<()> {
    let p = path.to_str().ok_or_else(|| anyhow!("non-UTF-8 path"))?;
    git(repo, &["worktree", "remove", p])?;
    Ok(())
}

#[cfg(test)]
mod worktree_lock_tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::sync::Barrier;

    fn repository(root: &Path, name: &str) -> PathBuf {
        let repo = root.join(name);
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).unwrap();
        git(&repo, &["config", "core.hooksPath", "/dev/null"]).unwrap();
        std::fs::write(repo.join("file.txt"), "fixture\n").unwrap();
        git(&repo, &["add", "."]).unwrap();
        git(&repo, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
            "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"]).unwrap();
        repo
    }

    #[test]
    fn a_linked_worktree_belongs_to_its_main_checkout() {
        let root = tempfile::tempdir().unwrap();
        let repo = std::fs::canonicalize(repository(root.path(), "shop-api")).unwrap();
        let worktree = repo.join(".claude/worktrees/quiet-harbor");
        git(&repo, &["worktree", "add", "-q", "-b", "quiet-harbor", worktree.to_str().unwrap()]).unwrap();
        std::fs::create_dir_all(worktree.join("src")).unwrap();

        assert_eq!(main_repo(&repo).unwrap(), repo);
        assert_eq!(main_repo(&worktree.join("src")).unwrap(), repo);
        assert_eq!(checkout_and_repo(&worktree.join("src")).unwrap(), (worktree.clone(), repo.clone()));
        // A Git folder kept elsewhere names no main checkout: the checkout stands for itself.
        assert_eq!(main_checkout(&worktree, &root.path().join("shop-api.git")), worktree);
        assert!(main_repo(root.path()).is_err(), "not in a repository");
    }

    #[test]
    fn uncommitted_changes_use_git_status_codes() {
        let root = tempfile::tempdir().unwrap();
        let repo = repository(root.path(), "repo");
        for f in ["gone.txt", "old.txt"] { std::fs::write(repo.join(f), format!("{f} stays the same\n")).unwrap(); }
        git(&repo, &["add", "."]).unwrap();
        git(&repo, &["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "more"]).unwrap();
        std::fs::write(repo.join("file.txt"), "changed\n").unwrap();
        std::fs::write(repo.join("NOTES.md"), "new\n").unwrap();
        std::fs::remove_file(repo.join("gone.txt")).unwrap();
        git(&repo, &["mv", "old.txt", "new.txt"]).unwrap();
        std::fs::write(repo.join("brief.txt"), "added then removed\n").unwrap();
        git(&repo, &["add", "brief.txt"]).unwrap();
        std::fs::remove_file(repo.join("brief.txt")).unwrap();
        let mut got: Vec<(String, String, Option<String>)> = uncommitted_changes(&repo).unwrap().into_iter().map(|c| (c.status, c.path, c.old_path)).collect();
        got.sort();
        assert_eq!(got, vec![
            ("A".into(), "NOTES.md".into(), None),
            ("D".into(), "gone.txt".into(), None),
            ("M".into(), "file.txt".into(), None),
            ("R".into(), "new.txt".into(), Some("old.txt".into())),
        ]);
    }

    #[test]
    fn worktree_folders_carry_the_prefix_vs_code_keeps_out_of_source_control() {
        let root = tempfile::tempdir().unwrap();
        let repo = repository(root.path(), "repo");
        let (path, branch) = plan_worktree_add(&repo, &root.path().join("trees"), "Add a /health route").unwrap();
        assert_eq!(path.file_name().unwrap().to_str().unwrap(), "agents-add-a--health-route");
        assert_eq!(branch, "overseer/add-a--health-route", "only the folder changes; the branch keeps its name");
        let (created, _) = worktree_add_planned(&repo, &path, &branch, "HEAD").unwrap();
        let (next, _) = plan_worktree_add(&repo, &root.path().join("trees"), "Add a /health route").unwrap();
        assert!(created.file_name().unwrap().to_str().unwrap().starts_with(WORKTREE_DIR_PREFIX));
        assert_eq!(next.file_name().unwrap().to_str().unwrap(), "agents-add-a--health-route-2");
    }

    #[test]
    fn worktree_lock_uses_common_identity_and_keeps_auto_deadline() {
        let root = tempfile::tempdir().unwrap();
        let repo = repository(root.path(), "repo");
        let other = repository(root.path(), "other");
        let (linked, _) = worktree_add(&repo, &root.path().join("trees"), "linked", "HEAD").unwrap();
        let held = worktree_metadata_lock(&repo, false, None).unwrap();
        let contender = OpenOptions::new().read(true).open(common_dir(&linked).unwrap().join(WORKTREE_LOCK)).unwrap();
        assert_ne!(unsafe { libc::flock(contender.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) }, 0,
            "linked and primary checkouts must share the same OS lock");
        assert!(worktree_metadata_lock(&other, false, Some(Instant::now() + Duration::from_secs(1))).unwrap().is_some(),
            "unrelated repositories must remain independent");
        let error = bounded_git_effect(&linked, &["worktree", "list"], Duration::from_millis(20)).unwrap_err();
        assert!(error.to_string().contains("timed out"));
        drop(held);
        assert!(worktree_metadata_lock(&linked, true, None).unwrap().is_some());
    }

    #[test]
    fn worktree_read_only_listing_and_unsafe_lock_are_distinct() {
        assert!(read_only_lock_creation(&std::io::Error::from_raw_os_error(libc::EACCES)));
        assert!(read_only_lock_creation(&std::io::Error::from_raw_os_error(libc::EROFS)));
        for unsafe_error in [libc::ELOOP, libc::EIO, libc::ENOTDIR] {
            assert!(!read_only_lock_creation(&std::io::Error::from_raw_os_error(unsafe_error)));
        }
        let root = tempfile::tempdir().unwrap();
        let repo = repository(root.path(), "repo");
        let common = common_dir(&repo).unwrap();
        std::fs::set_permissions(&common, std::fs::Permissions::from_mode(0o555)).unwrap();
        let listing = git(&repo, &["worktree", "list", "--porcelain"]);
        std::fs::set_permissions(&common, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(listing.unwrap().contains("worktree "));
        // Root can create a sentinel despite mode0555; ordinary users use the
        // no-sentinel read-only path. Both must preserve the listing above.
        let file = common.join(WORKTREE_LOCK);
        if !file.exists() { std::fs::write(&file, "").unwrap(); }
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o444)).unwrap();
        let shared = worktree_metadata_lock(&repo, true, None).unwrap().unwrap();
        assert_eq!(unsafe { libc::fcntl(shared.as_raw_fd(), libc::F_GETFL) } & libc::O_ACCMODE, libc::O_RDONLY);
        drop(shared);
        std::fs::remove_file(&file).unwrap();
        let witness = root.path().join("unowned");
        std::fs::write(&witness, "keep").unwrap();
        symlink(&witness, &file).unwrap();
        assert!(worktree_metadata_lock(&repo, true, None).is_err(), "never follow a sentinel symlink");
        assert!(worktree_metadata_lock(&repo, false, None).is_err());
        assert_eq!(std::fs::read_to_string(witness).unwrap(), "keep");
        std::fs::remove_file(&file).unwrap();
        use std::os::unix::ffi::OsStrExt;
        let fifo = std::ffi::CString::new(file.as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        assert!(worktree_metadata_lock(&repo, true, None).is_err(), "a FIFO must be refused without waiting for a writer");
        assert!(worktree_metadata_lock(&repo, false, None).is_err());
    }

    #[test]
    fn concurrent_worktree_add_remove_and_list_keep_complete_metadata() {
        let root = tempfile::tempdir().unwrap();
        let repo = repository(root.path(), "repo");
        let parent = root.path().join("trees");
        let start = Barrier::new(4);
        std::thread::scope(|scope| {
            let mut workers = Vec::new();
            for worker in 0..4 {
                let (repo, parent, start) = (&repo, &parent, &start);
                workers.push(scope.spawn(move || {
                    start.wait();
                    for round in 0..4 {
                        let name = format!("worker-{worker}-round-{round}");
                        let (planned, branch) = plan_worktree_add(repo, parent, &name).unwrap();
                        let (created, _) = if worker % 2 == 0 {
                            worktree_add_planned_auto(repo, &planned, &branch, "HEAD").unwrap()
                        } else { worktree_add_planned(repo, &planned, &branch, "HEAD").unwrap() };
                        let listed = worktree_list(repo);
                        assert!(listed.iter().any(|path| std::fs::canonicalize(path).ok().as_ref() == Some(&created)));
                        if worker % 2 == 0 { worktree_remove(repo, &created).unwrap(); }
                        else { git(repo, &["worktree", "remove", "--force", created.to_str().unwrap()]).unwrap(); }
                        assert!(!created.exists());
                    }
                }));
            }
            for worker in workers { worker.join().unwrap(); }
        });
        assert_eq!(worktree_list(&repo).into_iter().map(|path| std::fs::canonicalize(path).unwrap()).collect::<Vec<_>>(), vec![std::fs::canonicalize(&repo).unwrap()]);
    }
}

#[cfg(test)]
mod latest_default_start_tests {
    use super::*;

    const ID: [&str; 6] = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false"];

    fn commit(repo: &Path, file: &str) -> String {
        std::fs::write(repo.join(file), format!("{file}\n")).unwrap();
        git(repo, &["add", "."]).unwrap();
        let mut args = ID.to_vec();
        args.extend(["commit", "-qm", file]);
        git(repo, &args).unwrap();
        rev_parse(repo, "HEAD").unwrap()
    }

    /// A bare "remote" whose main is `ahead` commits past the owner's clone, as on GitHub after
    /// other work merged. Returns (remote, owner's clone, remote main's tip).
    fn behind(root: &Path, ahead: usize) -> (PathBuf, PathBuf, String) {
        let seed = root.join("seed");
        std::fs::create_dir_all(&seed).unwrap();
        git(&seed, &["init", "-q", "-b", "main"]).unwrap();
        commit(&seed, "base.txt");
        let remote = root.join("remote.git");
        git(root, &["clone", "-q", "--bare", seed.to_str().unwrap(), remote.to_str().unwrap()]).unwrap();
        let owner = root.join("owner");
        git(root, &["clone", "-q", remote.to_str().unwrap(), owner.to_str().unwrap()]).unwrap();
        let mut tip = String::new();
        for i in 0..ahead {
            tip = commit(&seed, &format!("merged-{i}.txt"));
        }
        git(&seed, &["push", "-q", remote.to_str().unwrap(), "main"]).unwrap();
        (remote, owner, tip)
    }

    fn refs(repo: &Path) -> String {
        git(repo, &["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"]).unwrap()
    }

    #[test]
    fn starts_from_the_remote_default_branch_after_a_fetch_and_leaves_local_branches_alone() {
        let root = tempfile::tempdir().unwrap();
        let (_remote, owner, tip) = behind(root.path(), 3);
        let local = rev_parse(&owner, "main").unwrap();
        let before = refs(&owner);
        assert_ne!(local, tip);
        let start = latest_default_start(&owner, START_FETCH_TIMEOUT).unwrap();
        assert_eq!(start, WorktreeStart { sha: tip.clone(), from: "origin/main".into(), note: None });
        assert_eq!(refs(&owner), before, "the owner's local branches did not move");
        assert_eq!(rev_parse(&owner, "HEAD").unwrap(), local, "the checkout did not move");
        // A worktree made from it has the merged work.
        let (path, branch) = plan_worktree_add(&owner, &root.path().join("trees"), "audit").unwrap();
        let (created, _) = worktree_add_planned(&owner, &path, &branch, &start.sha).unwrap();
        assert!(created.join("merged-2.txt").exists());
    }

    #[test]
    fn a_remote_added_later_has_its_default_branch_asked_once() {
        let root = tempfile::tempdir().unwrap();
        let (remote, _, tip) = behind(root.path(), 2);
        let owner = root.path().join("added");
        std::fs::create_dir_all(&owner).unwrap();
        git(&owner, &["init", "-q", "-b", "main"]).unwrap();
        git(&owner, &["remote", "add", "upstream", remote.to_str().unwrap()]).unwrap();
        git(&owner, &["fetch", "-q", "upstream"]).unwrap();
        git(&owner, &["checkout", "-q", "-B", "main", "upstream/main~2"]).unwrap();
        let start = latest_default_start(&owner, START_FETCH_TIMEOUT).unwrap();
        assert_eq!((start.sha, start.from.as_str(), start.note), (tip, "upstream/main", None));
    }

    #[test]
    fn offline_or_without_a_remote_it_starts_from_the_local_branch_and_says_so() {
        let root = tempfile::tempdir().unwrap();
        let (remote, owner, _) = behind(root.path(), 1);
        let local = rev_parse(&owner, "HEAD").unwrap();
        std::fs::rename(&remote, root.path().join("gone.git")).unwrap();
        let start = latest_default_start(&owner, START_FETCH_TIMEOUT).unwrap();
        assert_eq!((start.sha.as_str(), start.from.as_str()), (local.as_str(), "main"));
        let note = start.note.unwrap();
        assert!(note.starts_with("Overseer couldn't reach origin") && note.contains(&format!("your local main ({})", &local[..7])), "{note}");
        assert!(!note.contains("fatal") && !note.contains("git "), "plain words, no raw Git error: {note}");

        let alone = root.path().join("alone");
        std::fs::create_dir_all(&alone).unwrap();
        git(&alone, &["init", "-q", "-b", "main"]).unwrap();
        let sha = commit(&alone, "only.txt");
        let start = latest_default_start(&alone, START_FETCH_TIMEOUT).unwrap();
        assert_eq!((start.sha, start.from.as_str()), (sha.clone(), "main"));
        assert_eq!(start.note.unwrap(), format!("This repository has no remote, so the agent starts from your local main ({}).", &sha[..7]));
    }

    #[test]
    fn a_fetch_that_hangs_is_cut_off_and_the_local_branch_is_used() {
        let root = tempfile::tempdir().unwrap();
        let (_, owner, _) = behind(root.path(), 1);
        let local = rev_parse(&owner, "HEAD").unwrap();
        // A transport that never answers stands in for an unreachable server (this test repo only).
        git(&owner, &["config", "protocol.ext.allow", "always"]).unwrap();
        git(&owner, &["remote", "set-url", "origin", "ext::sleep 30"]).unwrap();
        let started = Instant::now();
        let start = latest_default_start(&owner, Duration::from_secs(2)).unwrap();
        assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
        assert_eq!(start.sha, local);
        assert!(start.note.unwrap().starts_with("Overseer couldn't reach origin"));
    }
}
