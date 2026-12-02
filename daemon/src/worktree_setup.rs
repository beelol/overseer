//! A new agent worktree, made the way the Claude and Codex apps make one.
//!
//! 1. Gitignored files the repository lists in `.worktreeinclude` (gitignore syntax, at the
//!    repository root) are copied into the new worktree, as Claude Code and Codex do: a file is
//!    copied only when it matches a pattern *and* Git ignores it, so tracked files are never
//!    duplicated. Like Claude Code, a pattern only reaches into a directory Git ignores as a whole
//!    when it names that directory (`vendor/**/config.json`, `**/.claude/skills/*.md`); `.env` does
//!    not reach into `node_modules/`. Links are never followed out of the repository, `.git` is
//!    never copied, nothing in the worktree is overwritten, and the copy is bounded.
//! 2. The repository's setup command (Codex's "local environment" setup script; Overseer's
//!    `overseer.worktree.setup` setting) runs in the new worktree before the agent's first turn,
//!    with a time limit. `run_setup` only runs it and reports; the daemon decides what follows.

use anyhow::{Context, Result};
use regex::Regex;
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const INCLUDE_FILE: &str = ".worktreeinclude";
/// At most this many files are copied into one worktree.
pub const MAX_FILES: usize = 10_000;
/// A single file larger than this is left out.
pub const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
/// The copy stops once this much has been copied.
pub const MAX_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
/// At most this many entries are looked at inside directories Git ignores as a whole.
const MAX_VISITED: usize = 200_000;
/// The setup command's time limit when the repository does not set one.
pub const DEFAULT_SETUP_TIMEOUT: Duration = Duration::from_secs(600);
/// How much of the setup command's output is kept (its end).
pub const OUTPUT_TAIL_BYTES: usize = 16 * 1024;

#[derive(Debug, Default, Clone, PartialEq, serde::Serialize)]
pub struct IncludeReport {
    /// Whether the repository has a `.worktreeinclude` at all.
    pub declared: bool,
    /// Paths copied, relative to the repository root.
    pub copied: Vec<String>,
    /// Paths left out, with the reason in plain words.
    pub refused: Vec<(String, String)>,
    /// Matching paths left out because a limit was reached.
    pub over_limit: usize,
    /// Matching paths already present in the worktree (never overwritten).
    pub kept: usize,
    pub bytes: u64,
}

#[derive(Debug, Clone)]
struct Pattern {
    negate: bool,
    dir_only: bool,
    /// The pattern without its `!`, leading `/` and trailing `/`.
    text: String,
    /// Contains a `/` before its end: matched from the repository root.
    anchored: bool,
    re: Regex,
}

/// `.worktreeinclude`'s patterns, in gitignore syntax.
#[derive(Debug, Clone, Default)]
pub struct Include { patterns: Vec<Pattern> }

fn glob_to_regex(glob: &str) -> String {
    let chars: Vec<char> = glob.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '*' if chars.get(i + 1) == Some(&'*') => {
                let at_start = i == 0 || chars[i - 1] == '/';
                let next = chars.get(i + 2);
                if at_start && next == Some(&'/') { out.push_str("(?:.*/)?"); i += 3; continue; }
                if at_start && next.is_none() { out.push_str(".*"); i += 2; continue; }
                out.push_str("[^/]*"); i += 2; continue;
            }
            '*' => out.push_str("[^/]*"),
            '?' => out.push_str("[^/]"),
            '[' => {
                if let Some(end) = chars[i + 1..].iter().position(|&x| x == ']').map(|p| p + i + 1).filter(|&e| e > i + 1) {
                    let mut class: String = chars[i + 1..end].iter().collect();
                    if class.starts_with('!') { class.replace_range(0..1, "^"); }
                    out.push('[');
                    out.push_str(&class.replace('\\', "\\\\").replace('[', "\\["));
                    out.push(']');
                    i = end + 1;
                    continue;
                }
                out.push_str("\\[");
            }
            '\\' if i + 1 < chars.len() => { out.push_str(&regex::escape(&chars[i + 1].to_string())); i += 2; continue; }
            _ => out.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    out
}

/// One path segment against one pattern segment (`*`, `?` and classes; no `/`).
fn segment_matches(glob: &str, name: &str) -> bool {
    Regex::new(&format!("^{}$", glob_to_regex(glob))).is_ok_and(|re| re.is_match(name))
}

impl Include {
    pub fn parse(text: &str) -> Include {
        let mut patterns = Vec::new();
        for raw in text.lines() {
            let mut line = raw.trim_end_matches(['\r']).to_string();
            // Trailing spaces are ignored unless escaped.
            while line.ends_with(' ') && !line.ends_with("\\ ") { line.pop(); }
            if line.is_empty() || line.starts_with('#') { continue; }
            let mut negate = false;
            if let Some(rest) = line.strip_prefix('!') { negate = true; line = rest.to_string(); }
            else if line.starts_with("\\!") || line.starts_with("\\#") { line.remove(0); }
            let dir_only = line.ends_with('/') && !line.ends_with("\\/");
            let mut body = line.trim_end_matches('/').to_string();
            let anchored = body.contains('/');
            if let Some(rest) = body.strip_prefix('/') { body = rest.to_string(); }
            if body.is_empty() { continue; }
            let re = if anchored { format!("^{}$", glob_to_regex(&body)) } else { format!("^(?:.*/)?{}$", glob_to_regex(&body)) };
            let Ok(re) = Regex::new(&re) else { continue };
            patterns.push(Pattern { negate, dir_only, text: body, anchored, re });
        }
        Include { patterns }
    }

    pub fn is_empty(&self) -> bool { self.patterns.is_empty() }

    /// The last pattern that matches `path` itself, as gitignore decides: `Some(true)` included,
    /// `Some(false)` negated, `None` no pattern.
    fn verdict(&self, path: &str, is_dir: bool) -> Option<bool> {
        let mut verdict = None;
        for p in &self.patterns {
            if p.dir_only && !is_dir { continue; }
            if p.re.is_match(path) { verdict = Some(!p.negate); }
        }
        verdict
    }

    /// Whether `path` (relative, `/`-separated) is included: it matches, or a directory it is in
    /// does (as in gitignore, a file cannot be taken back out of an included directory).
    pub fn matches(&self, path: &str, is_dir: bool) -> bool {
        let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        for n in 1..parts.len() {
            if self.verdict(&parts[..n].join("/"), true) == Some(true) { return true; }
        }
        self.verdict(&parts.join("/"), is_dir) == Some(true)
    }

    /// Whether some pattern can match something inside `dir`, a directory Git ignores as a whole
    /// (Claude Code's rule): an anchored pattern whose leading segments match the directory's, or a
    /// `**/` (or slash-free) pattern whose first name is one of the names in the directory's path.
    pub fn reaches(&self, dir: &str) -> bool {
        let comps: Vec<&str> = dir.split('/').filter(|s| !s.is_empty()).collect();
        self.patterns.iter().filter(|p| !p.negate).any(|p| {
            let any_depth = !p.anchored || p.text.starts_with("**/");
            if any_depth {
                let first = p.text.split('/').find(|s| *s != "**").unwrap_or("");
                return !first.is_empty() && comps.iter().any(|c| segment_matches(first, c));
            }
            let segs: Vec<&str> = p.text.split('/').collect();
            for (i, comp) in comps.iter().enumerate() {
                match segs.get(i) {
                    None => return false,
                    Some(&"**") => return true,
                    Some(seg) if !segment_matches(seg, comp) => return false,
                    _ => {}
                }
            }
            segs.len() > comps.len()
        })
    }
}

fn has_dot_git(rel: &str) -> bool { rel.split('/').any(|c| c == ".git") }

struct Copier<'a> {
    repo: &'a Path,
    worktree: &'a Path,
    include: &'a Include,
    report: IncludeReport,
    visited: usize,
    stopped: bool,
}

impl Copier<'_> {
    fn refuse(&mut self, rel: &str, why: &str) { self.report.refused.push((rel.to_string(), why.to_string())); }

    /// Every directory on the way to `dest` inside the worktree, made if missing; never through a link.
    fn make_parents(&self, rel: &str) -> std::result::Result<(), &'static str> {
        let parts: Vec<&str> = rel.split('/').collect();
        let mut at = self.worktree.to_path_buf();
        for part in &parts[..parts.len().saturating_sub(1)] {
            at.push(part);
            match std::fs::symlink_metadata(&at) {
                Ok(m) if m.file_type().is_symlink() => return Err("a folder on the way in the worktree is a link"),
                Ok(m) if m.is_dir() => {}
                Ok(_) => return Err("a file in the worktree is where its folder would go"),
                Err(_) => std::fs::create_dir(&at).map_err(|_| "its folder could not be made in the worktree")?,
            }
        }
        Ok(())
    }

    fn copy_one(&mut self, rel: &str) {
        if self.stopped || self.report.copied.len() >= MAX_FILES { self.report.over_limit += 1; self.stopped = true; return; }
        if has_dot_git(rel) { return; }
        let src = self.repo.join(rel);
        let dest = self.worktree.join(rel);
        let Ok(meta) = std::fs::symlink_metadata(&src) else { return };
        // Never read through a linked folder of the repository.
        match src.parent().and_then(|p| std::fs::canonicalize(p).ok()) {
            Some(parent) if parent.starts_with(self.repo) => {}
            _ => { self.refuse(rel, "it is reached through a link out of the repository"); return; }
        }
        if std::fs::symlink_metadata(&dest).is_ok() { self.report.kept += 1; return; }
        if meta.file_type().is_symlink() {
            let target = match std::fs::canonicalize(&src) {
                Ok(t) => t,
                Err(_) => { self.refuse(rel, "it is a link to nothing"); return; }
            };
            let Ok(inside) = target.strip_prefix(self.repo) else { self.refuse(rel, "it is a link out of the repository"); return; };
            if has_dot_git(&inside.to_string_lossy()) { self.refuse(rel, "it is a link into .git"); return; }
            if let Err(why) = self.make_parents(rel) { self.refuse(rel, why); return; }
            // The same place, in the worktree: never back into the owner's checkout.
            if std::os::unix::fs::symlink(self.worktree.join(inside), &dest).is_ok() { self.report.copied.push(rel.to_string()); }
            else { self.refuse(rel, "the link could not be made"); }
            return;
        }
        if !meta.is_file() { return; }
        if meta.len() > MAX_FILE_BYTES { self.refuse(rel, "it is larger than 256 MB"); return; }
        if self.report.bytes + meta.len() > MAX_TOTAL_BYTES { self.report.over_limit += 1; self.stopped = true; return; }
        if let Err(why) = self.make_parents(rel) { self.refuse(rel, why); return; }
        match std::fs::canonicalize(dest.parent().unwrap_or(self.worktree)) {
            Ok(parent) if parent.starts_with(self.worktree) => {}
            _ => { self.refuse(rel, "its folder in the worktree is outside it"); return; }
        }
        match std::fs::copy(&src, &dest) {
            Ok(n) => { self.report.bytes += n; self.report.copied.push(rel.to_string()); }
            Err(_) => self.refuse(rel, "it could not be read or written"),
        }
    }

    /// A directory: all of it when it is included, else only what a pattern reaches.
    fn walk(&mut self, rel_dir: &str, whole: bool) {
        if self.stopped || has_dot_git(rel_dir) { return; }
        let dir = self.repo.join(rel_dir);
        // Another repository or worktree inside this one is never copied.
        if std::fs::symlink_metadata(dir.join(".git")).is_ok() { return; }
        let Ok(entries) = std::fs::read_dir(&dir) else { return };
        let mut names: Vec<(String, std::fs::FileType)> = entries.flatten()
            .filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?))).collect();
        names.sort_by(|a, b| a.0.cmp(&b.0));
        for (name, kind) in names {
            self.visited += 1;
            if self.visited > MAX_VISITED { self.report.over_limit += 1; self.stopped = true; return; }
            if name == ".git" { continue; }
            let rel = format!("{rel_dir}/{name}");
            if kind.is_dir() {
                let all = whole || self.include.matches(&rel, true);
                if all || self.include.reaches(&rel) { self.walk(&rel, all); }
            } else if whole || self.include.matches(&rel, false) {
                self.copy_one(&rel);
            }
        }
    }
}

/// Copies what `repo/.worktreeinclude` lists (and Git ignores) into `worktree`.
pub fn copy_included(repo: &Path, worktree: &Path) -> Result<IncludeReport> {
    let repo = std::fs::canonicalize(repo).context("repository not found")?;
    let worktree = std::fs::canonicalize(worktree).context("worktree not found")?;
    let file = repo.join(INCLUDE_FILE);
    let mut report = IncludeReport::default();
    // Only a regular file at the root: a link is not followed.
    match std::fs::symlink_metadata(&file) {
        Ok(m) if m.is_file() && m.len() <= 64 * 1024 => {}
        Ok(_) => { report.declared = true; report.refused.push((INCLUDE_FILE.into(), "it is not a plain file of at most 64 KB".into())); return Ok(report); }
        Err(_) => return Ok(report),
    }
    report.declared = true;
    let include = Include::parse(&std::fs::read_to_string(&file).unwrap_or_default());
    if include.is_empty() { return Ok(report); }
    // What Git ignores (every gitignore source), wholly ignored directories ending in `/`.
    let listed = crate::git::git_env(&repo, &["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"], &[])?;
    let mut copier = Copier { repo: &repo, worktree: &worktree, include: &include, report, visited: 0, stopped: false };
    for entry in listed.split(|b| *b == 0).filter(|e| !e.is_empty()) {
        if copier.stopped { copier.report.over_limit += 1; continue; }
        let Ok(entry) = std::str::from_utf8(entry) else { continue };
        if Path::new(entry).components().any(|c| !matches!(c, Component::Normal(_))) { continue; }
        if let Some(dir) = entry.strip_suffix('/') {
            if has_dot_git(dir) { continue; }
            let all = include.matches(dir, true);
            if all || include.reaches(dir) { copier.walk(dir, all); }
        } else if include.matches(entry, false) {
            copier.copy_one(entry);
        }
    }
    Ok(copier.report)
}

#[derive(Debug, Clone, PartialEq)]
pub struct SetupOutcome {
    pub ok: bool,
    pub timed_out: bool,
    pub exit_code: Option<i32>,
    /// The end of what it printed (stdout and stderr together).
    pub output: String,
    pub elapsed_ms: u64,
}

/// The shell a setup command runs in: the owner's login shell (so their PATH, as in a terminal),
/// else `/bin/sh`.
fn shell() -> PathBuf {
    std::env::var_os("SHELL").map(PathBuf::from)
        .filter(|s| s.is_absolute() && s.exists())
        .unwrap_or_else(|| PathBuf::from("/bin/sh"))
}

/// Runs `command` in `cwd` with a time limit. Its whole process group is stopped at the limit.
pub fn run_setup(command: &str, cwd: &Path, repo: &Path, timeout: Duration, on_start: &mut dyn FnMut(i32)) -> Result<SetupOutcome> {
    let started = Instant::now();
    let mut log = tempfile::tempfile()?;
    let mut child = Command::new(shell())
        .arg("-lc").arg(command)
        .current_dir(cwd)
        .env("OVERSEER_WORKTREE", cwd)
        .env("OVERSEER_REPO_ROOT", repo)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log.try_clone()?))
        .stderr(Stdio::from(log.try_clone()?))
        .process_group(0)
        .spawn()
        .context("the setup command could not be started")?;
    let pgid = child.id() as i32;
    on_start(pgid);
    let mut timed_out = false;
    let status = loop {
        if let Some(status) = child.try_wait()? { break Some(status); }
        if started.elapsed() >= timeout {
            timed_out = true;
            unsafe { libc::kill(-pgid, libc::SIGTERM); }
            let grace = Instant::now();
            while grace.elapsed() < Duration::from_secs(3) {
                if child.try_wait()?.is_some() { break; }
                std::thread::sleep(Duration::from_millis(50));
            }
            unsafe { libc::kill(-pgid, libc::SIGKILL); }
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    // Anything it left running in its group is stopped too.
    unsafe { libc::kill(-pgid, libc::SIGKILL); }
    let len = log.seek(SeekFrom::End(0))?;
    log.seek(SeekFrom::Start(len.saturating_sub(OUTPUT_TAIL_BYTES as u64)))?;
    let mut tail = Vec::new();
    log.read_to_end(&mut tail)?;
    let mut output = String::from_utf8_lossy(&tail).into_owned();
    if len > OUTPUT_TAIL_BYTES as u64 { output = format!("…{}", output.trim_start_matches(|c: char| !c.is_ascii() && c != '\n')); }
    let exit_code = status.and_then(|s| s.code());
    Ok(SetupOutcome { ok: !timed_out && status.is_some_and(|s| s.success()), timed_out, exit_code, output, elapsed_ms: started.elapsed().as_millis() as u64 })
}

/// A repository's setup command, as the daemon keeps it.
#[derive(Debug, Clone, PartialEq)]
pub struct Setup { pub command: String, pub timeout_ms: u64 }

fn setup_key(repo: &Path) -> String { format!("worktree.setup:{}", repo.display()) }

/// The setup command for a new worktree of `repo`. A start that names one (`worktree_setup`, the
/// window's `overseer.worktree.setup` for that folder; empty for none) also keeps it for the
/// repository, so a start from Overseer or a phone, which cannot read the window's settings, runs
/// the same setup.
pub fn declared_setup(store: &crate::store::Store, repo: &Path, p: &serde_json::Value) -> Result<Option<Setup>> {
    use rusqlite::OptionalExtension;
    let key = setup_key(repo);
    if let Some(named) = p.get("worktree_setup").filter(|v| !v.is_null()) {
        let command = named.as_str().ok_or_else(|| anyhow::anyhow!("worktree_setup must be a string"))?.trim().to_string();
        if command.len() > 4000 { anyhow::bail!("the worktree setup command is longer than 4000 characters"); }
        let timeout_ms = match p.get("worktree_setup_timeout_ms").filter(|v| !v.is_null()) {
            None => DEFAULT_SETUP_TIMEOUT.as_millis() as u64,
            Some(v) => v.as_u64().filter(|ms| (1_000..=7_200_000).contains(ms))
                .ok_or_else(|| anyhow::anyhow!("worktree_setup_timeout_ms must be 1000-7200000"))?,
        };
        if command.is_empty() {
            store.conn.execute("DELETE FROM meta WHERE key=?1", [&key])?;
            return Ok(None);
        }
        store.conn.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![key, serde_json::json!({"command": command, "timeout_ms": timeout_ms}).to_string()])?;
        return Ok(Some(Setup { command, timeout_ms }));
    }
    let saved: Option<String> = store.conn.query_row("SELECT value FROM meta WHERE key=?1", [&key], |r| r.get(0)).optional()?;
    Ok(saved.and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok()).and_then(|v| {
        let command = v["command"].as_str()?.trim().to_string();
        (!command.is_empty()).then(|| Setup { command, timeout_ms: v["timeout_ms"].as_u64().unwrap_or(DEFAULT_SETUP_TIMEOUT.as_millis() as u64) })
    }))
}

/// What Audit and the chat show about the copied files.
pub fn report_payload(report: &IncludeReport) -> serde_json::Value {
    serde_json::json!({
        "copied": report.copied.len(), "paths": report.copied.iter().take(20).collect::<Vec<_>>(),
        "refused": report.refused.iter().take(20).map(|(path, why)| serde_json::json!({"path": path, "why": why})).collect::<Vec<_>>(),
        "over_limit": report.over_limit, "kept": report.kept, "bytes": report.bytes,
        "summary": summary(report),
    })
}

fn summary(report: &IncludeReport) -> String {
    let n = report.copied.len();
    let mut text = match n {
        0 => "No files from .worktreeinclude to copy".to_string(),
        1 => format!("Copied {} from .worktreeinclude", report.copied[0]),
        _ => format!("Copied {n} files from .worktreeinclude"),
    };
    if !report.refused.is_empty() { text.push_str(&format!("; left out {}", report.refused.len())); }
    if report.over_limit > 0 { text.push_str("; stopped at the copy limit"); }
    text
}

/// A run's saved launch (its `runs.launch`).
pub fn launch_of(store: &crate::store::Store, run_id: &str) -> Result<serde_json::Value> {
    let text: Option<String> = store.conn.query_row("SELECT launch FROM runs WHERE id=?1", [run_id], |r| r.get(0))?;
    Ok(text.as_deref().and_then(|t| serde_json::from_str(t).ok()).unwrap_or(serde_json::Value::Null))
}

fn set_state(store: &crate::store::Store, run_id: &str, state: &str) -> Result<()> {
    let mut launch = launch_of(store, run_id)?;
    if launch["worktree_setup"].is_object() {
        launch["worktree_setup"]["state"] = serde_json::json!(state);
        store.conn.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run_id, launch.to_string()])?;
    }
    Ok(())
}

/// The process group of each setup that is running, by run.
fn running() -> &'static std::sync::Mutex<std::collections::HashMap<String, i32>> {
    static RUNNING: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, i32>>> = std::sync::OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

/// Whether a run is still before its first turn because of its setup: `Some(state)` then.
fn pending_state(store: &crate::store::Store, run: &crate::store::Run) -> Result<Option<String>> {
    if run.process_generation != 0 || !matches!(run.status.as_str(), "queued" | "waiting_for_user") { return Ok(None); }
    let launch = launch_of(store, &run.id)?;
    Ok(launch["worktree_setup"]["state"].as_str().filter(|s| matches!(*s, "pending" | "running" | "failed")).map(str::to_string))
}

const FAILED: &str = "setup_failed";

/// Whether process group `pgid` still leads with a process working in `dir` (a recycled id never does).
fn group_works_in(pgid: i32, dir: &Path) -> bool {
    if pgid <= 1 || unsafe { libc::getpgid(pgid) } != pgid { return false; }
    let Ok(out) = Command::new("lsof").args(["-a", "-p", &pgid.to_string(), "-d", "cwd", "-Fn"]).stderr(Stdio::null()).output() else { return false };
    let dir = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.strip_prefix('n'))
        .any(|cwd| std::fs::canonicalize(cwd).is_ok_and(|c| c == dir))
}

impl crate::daemon::Daemon {
    /// Runs the setup in its own thread; the first turn follows when it succeeds.
    pub(crate) fn spawn_worktree_setup(self: &std::sync::Arc<Self>, run_id: &str) {
        let daemon = self.clone();
        let id = run_id.to_string();
        let runtime = tokio::runtime::Handle::try_current().ok();
        let spawned = std::thread::Builder::new().name("worktree-setup".into()).spawn(move || {
            let _runtime = runtime.as_ref().map(|handle| handle.enter());
            if let Err(error) = daemon.worktree_setup_step(&id) {
                crate::log(&format!("worktree setup for {id}: {error}"));
                let _ = daemon.hold_for_setup(&id, &format!("The setup could not run: {}", crate::redact::redact(&error.to_string())));
            }
        });
        if let Err(error) = spawned {
            let _ = self.hold_for_setup(run_id, &format!("The setup could not run: {error}"));
        }
    }

    fn worktree_setup_step(self: &std::sync::Arc<Self>, run_id: &str) -> Result<()> {
        let run = self.run(run_id)?;
        let ws = self.workspace(&run.workspace_id)?;
        let task = self.task(&run.task_id)?;
        let launch = launch_of(&self.store.lock().unwrap(), run_id)?;
        let command = launch["worktree_setup"]["command"].as_str().unwrap_or_default().to_string();
        let timeout = Duration::from_millis(launch["worktree_setup"]["timeout_ms"].as_u64().unwrap_or(DEFAULT_SETUP_TIMEOUT.as_millis() as u64));
        set_state(&self.store.lock().unwrap(), run_id, "running")?;
        self.emit(Some(&task.id), Some(run_id), "worktree_setup", "daemon", "exact",
            serde_json::json!({"phase": "running", "command": command, "timeout_ms": timeout.as_millis() as u64}))?;
        let outcome = run_setup(&command, Path::new(&ws.path), Path::new(&task.repo_root), timeout,
            &mut |pgid| {
                running().lock().unwrap().insert(run_id.to_string(), pgid);
                // Kept so a restarted daemon can stop what this one left running.
                let store = self.store.lock().unwrap();
                if let Ok(mut launch) = launch_of(&store, run_id) {
                    launch["worktree_setup"]["pgid"] = serde_json::json!(pgid);
                    let _ = store.conn.execute("UPDATE runs SET launch=?2 WHERE id=?1", rusqlite::params![run_id, launch.to_string()]);
                }
            });
        running().lock().unwrap().remove(run_id);
        // Stopped while it ran: the stop already said so.
        let now = self.run(run_id)?;
        if now.status != "queued" { return Ok(()); }
        match outcome {
            Ok(out) if out.ok => {
                set_state(&self.store.lock().unwrap(), run_id, "done")?;
                self.emit(Some(&task.id), Some(run_id), "worktree_setup", "daemon", "exact",
                    serde_json::json!({"phase": "completed", "command": command, "elapsed_ms": out.elapsed_ms, "output": out.output, "status": "completed"}))?;
                self.first_turn_after_setup(run_id)?;
            }
            Ok(out) => {
                let message = if out.timed_out { format!("The setup did not finish within {} s", timeout.as_secs()) }
                    else { format!("The setup failed{}", out.exit_code.map(|c| format!(" (exit {c})")).unwrap_or_default()) };
                self.emit(Some(&task.id), Some(run_id), "worktree_setup", "daemon", "exact",
                    serde_json::json!({"phase": if out.timed_out { "timed_out" } else { "failed" }, "command": command,
                        "exit_code": out.exit_code, "elapsed_ms": out.elapsed_ms, "output": out.output, "message": message, "is_error": true}))?;
                self.hold_for_setup(run_id, &message)?;
            }
            Err(error) => {
                let message = format!("The setup could not run: {}", crate::redact::redact(&error.to_string()));
                self.emit(Some(&task.id), Some(run_id), "worktree_setup", "daemon", "exact",
                    serde_json::json!({"phase": "failed", "command": command, "message": message, "is_error": true}))?;
                self.hold_for_setup(run_id, &message)?;
            }
        }
        Ok(())
    }

    /// The agent waits for the owner: continue without the setup, run it again, or stop.
    fn hold_for_setup(&self, run_id: &str, message: &str) -> Result<()> {
        let run = self.run(run_id)?;
        if run.status != "queued" || run.process_generation != 0 { return Ok(()); }
        let launch = { let store = self.store.lock().unwrap(); set_state(&store, run_id, "failed")?; launch_of(&store, run_id)? };
        {
            let store = self.store.lock().unwrap();
            store.set_run_attention(run_id, Some(&serde_json::json!({"kind": FAILED, "request_id": format!("setup:{run_id}"), "input": {}, "command": launch["worktree_setup"]["command"], "message": message})))?;
            store.update_run_status(run_id, "waiting_for_user", None, None)?;
        }
        self.emit(Some(&run.task_id), Some(run_id), "status", "daemon", "exact",
            serde_json::json!({"status": "waiting_for_user", "why": "worktree setup", "message": message}))?;
        Ok(())
    }

    /// The owner's answer to a setup that failed: `continue` starts the agent without it,
    /// `retry` runs it again, `stop` ends the agent (its worktree stays).
    pub fn resolve_setup(self: &std::sync::Arc<Self>, run_id: &str, action: &str) -> Result<serde_json::Value> {
        let run = self.run(run_id)?;
        let state = pending_state(&self.store.lock().unwrap(), &run)?;
        match (action, state.as_deref()) {
            ("stop", Some(_)) => { self.stop_setup(&run, true)?; }
            ("continue" | "retry", Some("failed")) => {
                {
                    let store = self.store.lock().unwrap();
                    store.set_run_attention(run_id, None)?;
                    store.update_run_status(run_id, "queued", None, None)?;
                    set_state(&store, run_id, if action == "retry" { "pending" } else { "skipped" })?;
                }
                self.emit(Some(&run.task_id), Some(run_id), "worktree_setup", "user", "exact",
                    serde_json::json!({"phase": if action == "retry" { "retrying" } else { "continued" }, "by": "owner"}))?;
                if action == "retry" { self.spawn_worktree_setup(run_id); }
                else { return self.first_turn_after_setup(run_id); }
            }
            ("continue" | "retry" | "stop", _) => anyhow::bail!("this agent is not waiting on its worktree setup"),
            _ => anyhow::bail!("action must be continue, retry or stop"),
        }
        let run = self.run(run_id)?;
        Ok(serde_json::json!({"run": run}))
    }

    /// Stop during (or after a failed) setup: the setup's processes end, and so does the agent,
    /// which never had a turn. `None` when the run is not in its setup.
    pub(crate) fn stop_setup_if_pending(self: &std::sync::Arc<Self>, run_id: &str, by_owner: bool) -> Result<Option<serde_json::Value>> {
        let run = self.run(run_id)?;
        if pending_state(&self.store.lock().unwrap(), &run)?.is_none() { return Ok(None); }
        self.stop_setup(&run, by_owner)?;
        Ok(Some(serde_json::json!({"ok": true, "stopped": "worktree setup"})))
    }

    fn stop_setup(&self, run: &crate::store::Run, by_owner: bool) -> Result<()> {
        if let Some(pgid) = running().lock().unwrap().remove(&run.id) {
            unsafe { libc::kill(-pgid, libc::SIGTERM); }
        }
        set_state(&self.store.lock().unwrap(), &run.id, "stopped")?;
        self.emit(Some(&run.task_id), Some(&run.id), "interrupt_requested", if by_owner { "user" } else { "daemon" }, "exact",
            serde_json::json!({"by": if by_owner { "owner" } else { "overseer" }, "reason": "worktree setup"}))?;
        self.emit(Some(&run.task_id), Some(&run.id), "worktree_setup", if by_owner { "user" } else { "daemon" }, "exact",
            serde_json::json!({"phase": "stopped", "by": if by_owner { "owner" } else { "overseer" }}))?;
        self.mark_ended(&self.run(&run.id)?, "interrupted", "Stopped before its first turn, during its worktree setup")
    }

    /// After a daemon restart: an agent whose setup was running (or had failed) waits for the
    /// owner instead of being marked never launched. `true` when this run was one.
    pub(crate) fn setup_on_restart(&self, run: &crate::store::Run) -> Result<bool> {
        let state = pending_state(&self.store.lock().unwrap(), run)?;
        match state.as_deref() {
            None => Ok(false),
            Some("failed") => Ok(true),
            Some(_) => {
                // The setup the stopped daemon left running ends, when it is still that setup.
                let launch = launch_of(&self.store.lock().unwrap(), &run.id)?;
                if let (Some(pgid), Ok(ws)) = (launch["worktree_setup"]["pgid"].as_i64(), self.workspace(&run.workspace_id)) {
                    if group_works_in(pgid as i32, Path::new(&ws.path)) { unsafe { libc::kill(-(pgid as i32), libc::SIGKILL); } }
                }
                self.emit(Some(&run.task_id), Some(&run.id), "worktree_setup", "daemon", "exact",
                    serde_json::json!({"phase": "failed", "message": "Overseer stopped while the setup was running", "is_error": true}))?;
                self.hold_for_setup(&run.id, "Overseer stopped while the setup was running")?;
                Ok(true)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn git(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").current_dir(dir).args(args)
            .env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@t").env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@t")
            .output().unwrap();
        assert!(ok.status.success(), "{}", String::from_utf8_lossy(&ok.stderr));
    }

    /// A repository with a commit, and an empty folder standing in for the new worktree.
    fn fixture(gitignore: &str, include: &str) -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let repo = root.path().join("repo");
        let wt = root.path().join("wt");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&wt).unwrap();
        git(&repo, &["init", "-q", "."]);
        fs::write(repo.join(".gitignore"), gitignore).unwrap();
        fs::write(repo.join(INCLUDE_FILE), include).unwrap();
        fs::write(repo.join("tracked.txt"), "tracked").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-qm", "init"]);
        (root, repo, wt)
    }

    fn write(path: &Path, text: &str) { fs::create_dir_all(path.parent().unwrap()).unwrap(); fs::write(path, text).unwrap(); }

    #[test]
    fn copies_ignored_files_the_include_lists() {
        let (_root, repo, wt) = fixture(".env\n.env.local\nconfig/secrets.json\nnode_modules/\n", ".env\n.env.local\nconfig/secrets.json\n");
        write(&repo.join(".env"), "TOKEN=1");
        write(&repo.join(".env.local"), "LOCAL=1");
        write(&repo.join("config/secrets.json"), "{}");
        write(&repo.join("node_modules/pkg/.env"), "not this one");
        let report = copy_included(&repo, &wt).unwrap();
        assert!(report.declared);
        assert_eq!(report.copied, vec![".env", ".env.local", "config/secrets.json"]);
        assert_eq!(fs::read_to_string(wt.join(".env")).unwrap(), "TOKEN=1");
        assert_eq!(fs::read_to_string(wt.join("config/secrets.json")).unwrap(), "{}");
        // `.env` does not reach into a directory Git ignores as a whole (Claude Code's rule).
        assert!(!wt.join("node_modules").exists());
    }

    #[test]
    fn a_file_that_is_not_ignored_is_not_copied() {
        let (_root, repo, wt) = fixture(".env\n", ".env\nnotes.txt\ntracked.txt\n");
        write(&repo.join(".env"), "A=1");
        write(&repo.join("notes.txt"), "untracked but not ignored");
        let report = copy_included(&repo, &wt).unwrap();
        assert_eq!(report.copied, vec![".env"]);
        assert!(!wt.join("notes.txt").exists());
        assert!(!wt.join("tracked.txt").exists(), "a tracked file is never copied");
    }

    #[test]
    fn nested_directories_and_named_ignored_folders() {
        let (_root, repo, wt) = fixture(".claude/\nvendor/\napps/*/.env\n", "apps/*/.env\n**/.claude/skills/*.md\nvendor/**/config.json\n");
        write(&repo.join("apps/web/.env"), "W=1");
        write(&repo.join("apps/api/.env"), "A=1");
        write(&repo.join(".claude/skills/review.md"), "skill");
        write(&repo.join(".claude/settings.local.json"), "{}");
        write(&repo.join("vendor/lib/deep/config.json"), "{}");
        write(&repo.join("vendor/lib/deep/other.json"), "{}");
        let mut copied = copy_included(&repo, &wt).unwrap().copied;
        copied.sort();
        assert_eq!(copied, vec![".claude/skills/review.md", "apps/api/.env", "apps/web/.env", "vendor/lib/deep/config.json"]);
        assert!(!wt.join(".claude/settings.local.json").exists());
        assert!(!wt.join("vendor/lib/deep/other.json").exists());
    }

    #[test]
    fn an_included_directory_is_copied_whole_but_never_its_git() {
        let (_root, repo, wt) = fixture("secrets/\n", "secrets/\n");
        write(&repo.join("secrets/a.key"), "a");
        write(&repo.join("secrets/sub/b.key"), "b");
        write(&repo.join("secrets/.git/config"), "never");
        let report = copy_included(&repo, &wt).unwrap();
        assert!(report.copied.is_empty(), "a folder holding its own .git is another repository: {:?}", report.copied);
        fs::remove_dir_all(repo.join("secrets/.git")).unwrap();
        let mut copied = copy_included(&repo, &wt).unwrap().copied;
        copied.sort();
        assert_eq!(copied, vec!["secrets/a.key", "secrets/sub/b.key"]);
        assert!(!wt.join("secrets/.git").exists());
    }

    #[test]
    fn a_link_out_of_the_repository_is_refused() {
        let (root, repo, wt) = fixture(".env\nlinked/\n.env.inside\n", ".env\nlinked/\n.env.inside\n");
        let outside = root.path().join("outside");
        write(&outside.join("secret.txt"), "outside");
        std::os::unix::fs::symlink(outside.join("secret.txt"), repo.join(".env")).unwrap();
        std::os::unix::fs::symlink(&outside, repo.join("linked")).unwrap();
        write(&repo.join("real.txt"), "inside");
        std::os::unix::fs::symlink(repo.join("real.txt"), repo.join(".env.inside")).unwrap();
        let report = copy_included(&repo, &wt).unwrap();
        assert!(report.refused.iter().any(|(p, why)| p == ".env" && why.contains("out of the repository")), "{report:?}");
        assert!(fs::symlink_metadata(wt.join(".env")).is_err());
        assert!(!wt.join("linked").exists() && fs::symlink_metadata(wt.join("linked")).is_err());
        // A link inside the repository points at the same place in the worktree.
        let link = fs::read_link(wt.join(".env.inside")).unwrap();
        assert!(link.starts_with(fs::canonicalize(&wt).unwrap()), "{link:?}");
    }

    #[test]
    fn nothing_in_the_worktree_is_overwritten() {
        let (_root, repo, wt) = fixture(".env\n", ".env\n");
        write(&repo.join(".env"), "from the checkout");
        write(&wt.join(".env"), "already here");
        let report = copy_included(&repo, &wt).unwrap();
        assert_eq!(report.kept, 1);
        assert_eq!(fs::read_to_string(wt.join(".env")).unwrap(), "already here");
    }

    #[test]
    fn no_include_file_copies_nothing() {
        let (_root, repo, wt) = fixture(".env\n", "");
        fs::remove_file(repo.join(INCLUDE_FILE)).unwrap();
        write(&repo.join(".env"), "A=1");
        let report = copy_included(&repo, &wt).unwrap();
        assert!(!report.declared && report.copied.is_empty());
    }

    #[test]
    fn negation_takes_a_file_back_out() {
        let (_root, repo, wt) = fixture("*.env\n", "*.env\n!prod.env\n");
        write(&repo.join("dev.env"), "d");
        write(&repo.join("prod.env"), "p");
        assert_eq!(copy_included(&repo, &wt).unwrap().copied, vec!["dev.env"]);
    }

    #[test]
    fn setup_success_failure_and_timeout() {
        let dir = tempfile::tempdir().unwrap();
        let ok = run_setup("echo installing; echo done > ready.txt", dir.path(), dir.path(), Duration::from_secs(20), &mut |_| {}).unwrap();
        assert!(ok.ok && !ok.timed_out && ok.exit_code == Some(0), "{ok:?}");
        assert!(ok.output.contains("installing"));
        assert!(dir.path().join("ready.txt").exists(), "it runs in the worktree");

        let failed = run_setup("echo broken >&2; exit 3", dir.path(), dir.path(), Duration::from_secs(20), &mut |_| {}).unwrap();
        assert!(!failed.ok && !failed.timed_out);
        assert_eq!(failed.exit_code, Some(3));
        assert!(failed.output.contains("broken"), "stderr is kept: {failed:?}");

        let started = Instant::now();
        let slow = run_setup("sleep 30 & sleep 30", dir.path(), dir.path(), Duration::from_millis(400), &mut |_| {}).unwrap();
        assert!(slow.timed_out && !slow.ok, "{slow:?}");
        assert!(started.elapsed() < Duration::from_secs(10), "the time limit stops it");
    }

    #[test]
    fn setup_output_keeps_its_end() {
        let dir = tempfile::tempdir().unwrap();
        let out = run_setup("i=0; while [ $i -lt 3000 ]; do echo line-$i; i=$((i+1)); done", dir.path(), dir.path(), Duration::from_secs(20), &mut |_| {}).unwrap();
        assert!(out.ok);
        assert!(out.output.len() <= OUTPUT_TAIL_BYTES + 4);
        assert!(out.output.contains("line-2999") && !out.output.contains("line-1\n"));
    }

    #[test]
    fn reaches_follows_claude_codes_rule() {
        let inc = Include::parse("**/.claude/skills/*.md\nvendor/**/config.json\n.env\n");
        assert!(inc.reaches(".claude"));
        assert!(inc.reaches("vendor"));
        assert!(!inc.reaches("node_modules"));
        assert!(!inc.reaches("build/vendor-cache"));
        assert!(inc.matches(".claude/skills/a.md", false));
        assert!(inc.matches("deep/.env", false));
        assert!(!inc.matches(".claude/skills/a.txt", false));
    }
}
