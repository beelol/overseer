//! Mods from GitHub (MODHOOK-AC-01): `github.com/owner/repo@ref` or `github.com/owner/repo/sub/dir@ref`.
//! Installing pins the exact commit the ref named at preview time and a fingerprint of every file;
//! nothing is read from the remote again until the owner previews an update. Files come straight
//! out of Git's object store (`ls-tree` + `cat-file`), so no remote file is ever checked out,
//! linked or executed while fetching, and symlinks and submodules are refused.
use super::error;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Pin {
    /// `github.com/owner/repo`
    pub repo: String,
    /// The folder inside the repository that holds `mod.toml` ("" for the root).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub path: String,
    /// The tag, branch or commit the owner pasted.
    #[serde(rename = "ref")]
    pub reference: String,
    /// The exact commit that ref named when this version was previewed.
    pub commit: String,
}

pub struct Source {
    pub owner: String,
    pub repo: String,
    pub path: String,
    pub reference: String,
}

fn name_ok(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s != "." && s != ".."
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Parses a pasted GitHub source; `None` when it is not one.
pub fn parse(source: &str) -> Option<Result<Source>> {
    let s = source.trim();
    let s = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")).unwrap_or(s);
    let rest = s.strip_prefix("github.com/").or_else(|| s.strip_prefix("github:"))?;
    Some((|| {
        let (location, reference) = rest.rsplit_once('@')
            .ok_or_else(|| error("invalid_mod", "a GitHub mod needs a tag or commit: github.com/owner/repo@v1.0.0"))?;
        let mut parts = location.trim_end_matches('/').split('/');
        let owner = parts.next().unwrap_or("").to_string();
        let repo = parts.next().unwrap_or("").trim_end_matches(".git").to_string();
        let path: Vec<&str> = parts.collect();
        if !name_ok(&owner) || !name_ok(&repo) || path.iter().any(|p| !name_ok(p)) {
            return Err(error("invalid_mod", "GitHub owner, repository and folder names use letters, digits, - _ ."));
        }
        if reference.is_empty() || reference.len() > 200 || reference.starts_with('-') || reference.contains("..")
            || !reference.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/'))
        {
            return Err(error("invalid_mod", "the tag or commit after @ uses letters, digits, - _ . /"));
        }
        Ok(Source { owner, repo, path: path.join("/"), reference: reference.to_string() })
    })())
}

/// Where the repository is fetched from. Tests and dev daemons point this at local bare
/// repositories (`$OVERSEER_TEST_GITHUB_BASE/owner/repo.git`, a folder or an `http://` stand-in
/// for github.com); nothing else changes it. A release build ignores the variable
/// (`crate::test_hooks`), and an `http://` stand-in must be on this machine (127.0.0.1 or
/// localhost): any other plain-HTTP base, or another scheme, is refused (the GitHub CLI login is
/// sent to an HTTP remote, so it never travels in the clear to another machine).
fn test_base() -> Option<String> {
    crate::test_hooks::var("OVERSEER_TEST_GITHUB_BASE").ok().filter(|b| !b.is_empty())
}
fn base_allowed(base: &str) -> bool {
    match base.split_once("://") {
        None => true, // a local folder of bare repositories
        Some(("http", rest)) => {
            let host = rest.split('/').next().unwrap_or("");
            let name = host.rsplit_once(':').map_or(host, |(name, port)| if port.bytes().all(|b| b.is_ascii_digit()) { name } else { host });
            crate::test_hooks::ENABLED && matches!(name, "127.0.0.1" | "localhost" | "[::1]")
        }
        Some(_) => false,
    }
}
fn url(src: &Source) -> Result<String> {
    match test_base() {
        Some(base) if !base_allowed(&base) => Err(error("invalid_mod", "OVERSEER_TEST_GITHUB_BASE must be a folder or an http:// address on this machine; refused")),
        Some(base) => Ok(format!("{}/{}/{}.git", base.trim_end_matches('/'), src.owner, src.repo)),
        None => Ok(format!("https://github.com/{}/{}.git", src.owner, src.repo)),
    }
}

/// The Mac's existing GitHub CLI login for github.com, read for one fetch and dropped right after
/// it (AC-329). Overseer never stores it, logs it, writes it into a mod or a harness environment,
/// or sends it anywhere but GitHub. A test daemon never runs the real `gh`: it uses only the
/// program a test names in `OVERSEER_TEST_GH`.
struct Login(String);
impl Drop for Login {
    fn drop(&mut self) {
        // Best effort: overwrite the bytes before the allocation is freed.
        // SAFETY: zero bytes are valid UTF-8.
        unsafe { self.0.as_bytes_mut().fill(0) };
    }
}
fn login() -> Option<Login> {
    let program = if test_base().is_some() {
        PathBuf::from(crate::test_hooks::var_os("OVERSEER_TEST_GH")?)
    } else {
        let path = std::env::var("PATH").unwrap_or_default();
        ["/opt/homebrew/bin", "/usr/local/bin"].into_iter().map(str::to_string)
            .chain(path.split(':').map(str::to_string))
            .map(|d| Path::new(&d).join("gh"))
            .find(|p| p.is_file())?
    };
    let mut cmd = Command::new(program);
    cmd.args(["auth", "token", "--hostname", "github.com"]).env_clear();
    for key in ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "GH_CONFIG_DIR", "XDG_CONFIG_HOME"] {
        if let Some(v) = std::env::var_os(key) { cmd.env(key, v); }
    }
    let mut child = cmd.env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.by_ref().take(4096).read_to_end(&mut out);
        out
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let out = Login(String::from_utf8(reader.join().unwrap_or_default()).ok()?);
                let token = out.0.trim();
                let ok = status.success() && !token.is_empty() && token.len() <= 512
                    && token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
                return ok.then(|| Login(token.to_string()));
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

/// Git's environment: none of the daemon's own, no global or system Git config (so no
/// `insteadOf` rewrite, credential helper or proxy of the owner's applies), no prompts, and, for
/// the one fetch that needs it, the login as an HTTP header in Git's environment-carried config,
/// never on disk and never in the process's arguments.
fn git_env(cmd: &mut Command, login: Option<&Login>) {
    cmd.env_clear();
    for key in ["HOME", "PATH", "TMPDIR", "USER", "LANG"] {
        if let Some(v) = std::env::var_os(key) { cmd.env(key, v); }
    }
    cmd.env("GIT_CONFIG_NOSYSTEM", "1").env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0").env("GIT_ASKPASS", "/usr/bin/false").env("SSH_ASKPASS", "/usr/bin/false");
    if let Some(Login(token)) = login {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let header = format!("Authorization: Basic {}", STANDARD.encode(format!("x-access-token:{token}")));
        cmd.env("GIT_CONFIG_COUNT", "2")
            .env("GIT_CONFIG_KEY_0", "http.extraHeader").env("GIT_CONFIG_VALUE_0", header)
            .env("GIT_CONFIG_KEY_1", "http.followRedirects").env("GIT_CONFIG_VALUE_1", "false");
    }
}

fn git(dir: &Path, args: &[&str], deadline: Instant, login: Option<&Login>, limit: usize) -> Result<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.args(["-c", "credential.helper=", "-c", "core.hooksPath=/dev/null", "-c", "protocol.file.allow=always",
            "-c", "core.fsmonitor=false", "-c", "advice.detachedHead=false"])
        .args(args)
        .current_dir(dir);
    git_env(&mut cmd, login);
    let mut child = cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = stdout.by_ref().take(limit as u64 + 1).read_to_end(&mut out);
        out
    });
    loop {
        if let Some(status) = child.try_wait()? {
            let out = reader.join().unwrap_or_default();
            if !status.success() {
                let mut err = String::new();
                if let Some(mut e) = child.stderr.take() { let _ = e.read_to_string(&mut err); }
                let mut first = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("git failed").chars().take(200).collect::<String>();
                if let Some(Login(token)) = login { first = first.replace(token.as_str(), "[login]"); }
                return Err(error("github_unavailable", format!("could not fetch the mod from GitHub: {first}")));
            }
            if out.len() > limit {
                return Err(error("invalid_mod", "the mod's files exceed the bundle budget"));
            }
            return Ok(out);
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error("github_unavailable", "fetching the mod from GitHub timed out"));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The commit a source's ref names on GitHub now (for the Mods list's update check). Reads only
/// the ref list; nothing is fetched or installed.
pub fn remote_commit(src: &Source) -> Result<String> {
    if src.reference.len() == 40 && src.reference.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(src.reference.clone());
    }
    let deadline = Instant::now() + Duration::from_secs(30);
    let dir = crate::paths::mods_dir();
    crate::paths::ensure_private_dir(&dir)?;
    let remote = url(src)?;
    let login = if remote.contains("://") { login() } else { None };
    let out = git(&dir, &["ls-remote", &remote, &src.reference], deadline, login.as_ref(), 1024 * 1024)?;
    drop(login);
    let text = String::from_utf8_lossy(&out);
    let find = |suffix: String| text.lines().find_map(|l| l.split_once('\t').filter(|(_, r)| *r == suffix).map(|(c, _)| c.to_string()));
    // "HEAD" is the default branch's tip.
    (if src.reference == "HEAD" { find("HEAD".into()) } else { None })
        .or_else(|| find(format!("refs/tags/{}^{{}}", src.reference)))
        .or_else(|| find(format!("refs/heads/{}", src.reference)))
        .or_else(|| find(format!("refs/tags/{}", src.reference)))
        .filter(|c| c.len() == 40)
        .ok_or_else(|| error("github_unavailable", format!("github.com/{}/{} has no ref {}", src.owner, src.repo, src.reference)))
}

/// What an ordinary GitHub mod may bring; a catalog mod with a reviewed larger program asks for more.
pub const ORDINARY_BUDGET: usize = super::manifest::ARTIFACT_LIMIT + super::manifest::BUNDLE_LIMIT;

/// Fetches the source's ref into a private scratch repository and returns its files and pin.
pub fn fetch(src: &Source, scratch: &Path) -> Result<(BTreeMap<String, Vec<u8>>, Pin)> {
    fetch_within(src, scratch, ORDINARY_BUDGET)
}
pub fn fetch_within(src: &Source, scratch: &Path, budget: usize) -> Result<(BTreeMap<String, Vec<u8>>, Pin)> {
    let tree = fetch_tree(src, scratch)?;
    let mut files = BTreeMap::new();
    let mut total = 0usize;
    for name in tree.entries.keys() {
        if files.len() >= super::manifest::FILE_LIMIT {
            return Err(error("invalid_mod", "bundle exceeds 128 files"));
        }
        let bytes = tree.read(name, budget.saturating_sub(total))?;
        total += bytes.len();
        if total > budget {
            return Err(error("invalid_mod", "the mod's files exceed the bundle budget"));
        }
        files.insert(name.to_string(), bytes);
    }
    let pin = tree.pin(src);
    Ok((files, pin))
}

/// One entry of a fetched commit's file list.
#[derive(Clone, Debug)]
pub struct TreeEntry {
    pub mode: String,
    pub kind: String,
    pub oid: String,
}
/// A commit fetched into a private scratch repository: its file list, and its files read one by
/// one straight from Git's object store (nothing is checked out, linked or executed).
pub struct Tree {
    scratch: std::path::PathBuf,
    pub commit: String,
    /// Path (relative to the source's folder) to its entry.
    pub entries: BTreeMap<String, TreeEntry>,
    deadline: Instant,
}
impl Tree {
    /// A plain file's bytes, at most `limit`; a symlink or submodule is refused.
    pub fn read(&self, path: &str, limit: usize) -> Result<Vec<u8>> {
        let entry = self.entries.get(path).ok_or_else(|| error("invalid_mod", format!("{path} is not in commit {}", &self.commit[..12])))?;
        if entry.kind != "blob" || !matches!(entry.mode.as_str(), "100644" | "100755") {
            return Err(error("invalid_mod", format!("{path} is a symlink or submodule; mods contain plain files only")));
        }
        super::manifest::relative(path)?;
        git(&self.scratch, &["cat-file", "blob", &entry.oid], self.deadline, None, limit)
    }
    pub fn executable(&self, path: &str) -> bool {
        self.entries.get(path).is_some_and(|e| e.mode == "100755")
    }
    pub fn pin(&self, src: &Source) -> Pin {
        Pin { repo: format!("github.com/{}/{}", src.owner, src.repo), path: src.path.clone(), reference: src.reference.clone(), commit: self.commit.clone() }
    }
}

/// Fetches the source's ref (a tag, branch or exact commit) and lists its files.
pub fn fetch_tree(src: &Source, scratch: &Path) -> Result<Tree> {
    let deadline = Instant::now() + Duration::from_secs(90);
    crate::paths::ensure_private_dir(scratch)?;
    let small = 64 * 1024;
    git(scratch, &["init", "-q", "--bare", "."], deadline, None, small)?;
    // github.com (or a test's HTTP stand-in for it): the Mac's GitHub CLI login reads private
    // repositories. A local folder needs none.
    let remote = url(src)?;
    let login = if remote.starts_with("https://") || remote.starts_with("http://") { login() } else { None };
    let fetched = git(scratch, &["fetch", "-q", "--depth", "1", "--no-tags", &remote, &src.reference], deadline, login.as_ref(), small);
    let had_login = login.is_some();
    drop(login);
    if let Err(e) = fetched {
        let why = e.to_string();
        let denied = ["Authentication failed", "could not read Username", "askpass", "401", "403", "not found"].iter().any(|s| why.contains(s));
        if denied && remote.contains("://") {
            let repo = format!("github.com/{}/{}", src.owner, src.repo);
            return Err(error("github_unavailable", if had_login {
                format!("could not fetch the mod from GitHub: the Mac's GitHub CLI login cannot read {repo} (it is missing, or private to another account)")
            } else {
                format!("could not fetch the mod from GitHub: {repo} is private or missing, and no GitHub CLI login on this Mac can read it (sign in with `gh auth login`)")
            }));
        }
        return Err(e);
    }
    let commit = String::from_utf8(git(scratch, &["rev-parse", "--verify", "FETCH_HEAD^{commit}"], deadline, None, small)?)?
        .trim().to_string();
    if commit.len() != 40 || !commit.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(error("github_unavailable", "GitHub did not name an exact commit"));
    }
    let tree = if src.path.is_empty() { commit.clone() } else { format!("{commit}:{}", src.path) };
    let listing = git(scratch, &["ls-tree", "-r", "-z", "--full-tree", &tree], deadline, None, 8 * 1024 * 1024)
        .map_err(|_| error("invalid_mod", format!("{} has no folder {}", src.repo, src.path)))?;
    let mut entries = BTreeMap::new();
    for entry in listing.split(|b| *b == 0).filter(|e| !e.is_empty()) {
        let line = std::str::from_utf8(entry).map_err(|_| error("invalid_mod", "file names must be UTF-8"))?;
        let (meta, name) = line.split_once('\t').ok_or_else(|| error("invalid_mod", "unreadable Git listing"))?;
        let mut meta = meta.split(' ');
        let (mode, kind, oid) = (meta.next().unwrap_or(""), meta.next().unwrap_or(""), meta.next().unwrap_or(""));
        entries.insert(name.to_string(), TreeEntry { mode: mode.into(), kind: kind.into(), oid: oid.into() });
    }
    Ok(Tree { scratch: scratch.to_path_buf(), commit, entries, deadline })
}

/// The newest version tag of a repository (`v1.2.3` or `1.2.3`), with its commit, for sources that
/// track tags. Reads the ref list only.
pub fn newest_tag(src: &Source) -> Result<Option<(String, String)>> {
    let deadline = Instant::now() + Duration::from_secs(30);
    let dir = crate::paths::mods_dir();
    crate::paths::ensure_private_dir(&dir)?;
    let remote = url(src)?;
    let login = if remote.contains("://") { login() } else { None };
    let out = git(&dir, &["ls-remote", "--tags", &remote], deadline, login.as_ref(), 4 * 1024 * 1024)?;
    drop(login);
    let text = String::from_utf8_lossy(&out);
    let mut tags: BTreeMap<String, String> = BTreeMap::new();
    for line in text.lines() {
        let Some((commit, r)) = line.split_once('\t') else { continue };
        let Some(tag) = r.strip_prefix("refs/tags/") else { continue };
        match tag.strip_suffix("^{}") {
            Some(t) => { tags.insert(t.to_string(), commit.to_string()); }
            None => { tags.entry(tag.to_string()).or_insert_with(|| commit.to_string()); }
        }
    }
    let version = |t: &str| -> Option<Vec<u64>> {
        let v = t.strip_prefix('v').unwrap_or(t);
        v.split('.').map(|p| p.parse::<u64>().ok()).collect::<Option<Vec<_>>>().filter(|p| !p.is_empty())
    };
    Ok(tags.into_iter().filter_map(|(t, c)| version(&t).map(|v| (v, t, c))).max_by(|a, b| a.0.cmp(&b.0)).map(|(_, t, c)| (t, c)))
}

/// A line diff of two texts, bounded, in unified style (`-`/`+`/` ` prefixes, `@@` between hunks).
pub fn line_diff(old: &str, new: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    if a.len() * b.len() > 4_000_000 {
        return format!("(too large to show: {} lines before, {} after)", a.len(), b.len());
    }
    // Longest common subsequence table, then walk it.
    let mut lcs = vec![vec![0u32; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lcs[i][j] = if a[i] == b[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut ops: Vec<(char, &str)> = Vec::new();
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] { ops.push((' ', a[i])); i += 1; j += 1; }
        else if j < b.len() && (i == a.len() || lcs[i][j + 1] >= lcs[i + 1][j]) { ops.push(('+', b[j])); j += 1; }
        else { ops.push(('-', a[i])); i += 1; }
    }
    // Keep three lines of context around changes.
    let changed: Vec<usize> = ops.iter().enumerate().filter(|(_, (c, _))| *c != ' ').map(|(n, _)| n).collect();
    let mut out = String::new();
    let mut last_shown: Option<usize> = None;
    for (n, (c, line)) in ops.iter().enumerate() {
        let near = changed.iter().any(|&k| k.abs_diff(n) <= 3);
        if !near { continue; }
        if last_shown.is_some_and(|l| n > l + 1) || (last_shown.is_none() && n > 0) { out.push_str("@@\n"); }
        out.push(*c);
        out.push_str(line);
        out.push('\n');
        last_shown = Some(n);
        if out.len() > 64 * 1024 { out.push_str("(diff truncated)\n"); break; }
    }
    out
}

#[cfg(test)]
mod test_base_tests {
    use super::base_allowed;

    #[test]
    fn a_plain_http_base_must_be_on_this_machine() {
        assert!(base_allowed("/tmp/fixture/github"));
        assert!(base_allowed("http://127.0.0.1:4100"));
        assert!(base_allowed("http://localhost:4100/github"));
        assert!(base_allowed("http://[::1]:4100"));
        for refused in ["http://example.com", "http://127.0.0.1.example.com:80", "http://evil@127.0.0.1", "ftp://127.0.0.1", "https://example.com", "file:///tmp/x"] {
            assert!(!base_allowed(refused), "{refused} must be refused");
        }
    }
}
