//! Local Git checkouts. The repositories added to Overseer's projects (the composer's repository
//! chip and Overseer chat's `add_repo`, both through `Daemon::add_repo`), and finding checkouts on
//! this Mac for Overseer chat's `find_repos`.
//!
//! Finding uses standard tools only: Spotlight (`mdfind`) for folders whose name matches, the
//! folders Overseer already knows (added repositories, its tasks' and workspaces' repositories) and
//! the folders of past Claude Code and Codex sessions. Each candidate is confirmed with Git (`git
//! rev-parse --show-toplevel`), and its `origin`, branch and last commit are read from Git. A linked
//! worktree stands for its repository (`git::main_repo`): a worktree is never a project. A match
//! is a plain substring of the folder name or the `origin` URL, any case. It only reads.

use crate::daemon::{now, Daemon};
use crate::git;
use crate::paths;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Where the added repositories are kept (the daemon's `meta`), most recent first.
const ADDED_KEY: &str = "repos.added";
/// Added repositories remembered.
const ADDED_CAP: usize = 50;
/// Repositories one `find_repos` call shows by default, and at most.
const SHOWN: usize = 20;
const SHOWN_MAX: usize = 50;
/// Spotlight results read for one name (each is then checked with Git).
const SPOTLIGHT_CAP: usize = 300;
/// Session folders read for one call.
const SESSION_FOLDERS_CAP: usize = 400;

/// Folder names whose contents are copies, caches or the Trash, never the owner's checkout.
const COPIES: &[&str] = &["node_modules", "vendor", "bower_components"];
const CACHES: &[&str] = &[".Trash", ".cache", "Caches"];

/// What Spotlight answered for one folder name.
pub enum Spotlight {
    Found { folders: Vec<PathBuf>, capped: bool },
    Unavailable(String),
}

/// The Spotlight program: `/usr/bin/mdfind`, or a test's stand-in (`OVERSEER_TEST_MDFIND`, test
/// builds only; `unavailable` stands for a Mac without Spotlight).
fn mdfind_program() -> Option<PathBuf> {
    match crate::test_hooks::var_os("OVERSEER_TEST_MDFIND") {
        Some(p) if p == "unavailable" => None,
        Some(p) => Some(PathBuf::from(p)),
        None => Some(PathBuf::from("/usr/bin/mdfind")),
    }
}

/// The folder Spotlight searches: the home folder (a test's fixture home in test builds).
fn search_home() -> PathBuf {
    crate::test_hooks::var_os("OVERSEER_TEST_SYSTEM_HOME").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

/// Spotlight's query for folders whose name contains `name`, any case.
pub fn spotlight_query(name: &str) -> String {
    let mut escaped = String::new();
    for c in name.chars() {
        if matches!(c, '"' | '\\' | '*' | '?') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    format!("kMDItemFSName == \"*{escaped}*\"c && kMDItemContentType == \"public.folder\"")
}

/// Folders under `home` whose name contains `name`, from Spotlight.
pub fn spotlight(program: Option<&Path>, home: &Path, name: &str) -> Spotlight {
    let Some(program) = program else { return Spotlight::Unavailable("Spotlight is not available on this Mac".into()) };
    let out = std::process::Command::new(program).arg("-onlyin").arg(home).arg(spotlight_query(name))
        .stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output();
    match out {
        Err(e) => Spotlight::Unavailable(format!("Spotlight could not be run ({e})")),
        Ok(o) if !o.status.success() => Spotlight::Unavailable(format!("Spotlight did not answer ({})", o.status)),
        Ok(o) => {
            let text = String::from_utf8_lossy(&o.stdout);
            let all: Vec<PathBuf> = text.lines().filter(|l| l.starts_with('/')).map(PathBuf::from).collect();
            let capped = all.len() > SPOTLIGHT_CAP;
            Spotlight::Found { folders: all.into_iter().take(SPOTLIGHT_CAP).collect(), capped }
        }
    }
}

/// Why a checkout is left out, if it is.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum LeftOut {
    Overseer,
    Copy,
    Cache,
}

/// One checkout as `find_repos` shows it.
struct Found {
    root: PathBuf,
    origin: Option<String>,
    branch: Option<String>,
    last_commit: Option<(i64, String)>,
}

/// Tasks of watchers: a watcher's copy of its subject is filed as its own folder.
const WATCHER_TASKS: &str = "SELECT r.task_id FROM runs r JOIN run_roles w ON w.run_id=r.id WHERE w.role='watcher'";

/// A task whose merge back happens in its root: its target branch (?3) is checked out there.
const MERGES_INTO_ROOT: &str = "?3<>'' AND target_ref=?3 AND workspace_id IN (SELECT id FROM workspaces WHERE kind='worktree')";

/// The repository of a stored root that is still a checkout's top folder.
fn stored_root_repository(root: &str) -> Option<String> {
    let folder = Path::new(root);
    if !folder.is_absolute() || !folder.is_dir() {
        return None;
    }
    let (checkout, repo) = git::checkout_and_repo(folder).ok()?;
    let is_top = std::fs::canonicalize(folder).ok()? == checkout;
    is_top.then(|| repo.display().to_string())
}

fn under(path: &Path, dir: &Path) -> bool {
    let dir = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    path.starts_with(&dir)
}

impl Daemon {
    /// The repositories added to Overseer's projects, most recent first: `(path, added_ms)`.
    fn added_repos(&self) -> Vec<(String, i64)> {
        let stored = self.store.lock().unwrap().meta_get(ADDED_KEY).ok().flatten();
        stored.and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()).unwrap_or_default().iter()
            .filter_map(|v| Some((v["path"].as_str()?.to_string(), v["added_ms"].as_i64().unwrap_or(0))))
            .collect()
    }

    fn save_added_repos(&self, list: &[(String, i64)]) -> Result<()> {
        let stored: Vec<Value> = list.iter().map(|(p, at)| json!({"path": p, "added_ms": at})).collect();
        self.store.lock().unwrap().meta_set(ADDED_KEY, &serde_json::to_string(&stored)?)?;
        Ok(())
    }

    /// At start: rows filed under a linked worktree move to its repository. A watcher's copy and a
    /// task that merges back into its worktree's own branch keep their root.
    pub(crate) fn file_worktrees_under_repositories(&self) -> Result<usize> {
        let added = self.added_repos();
        let mut roots: Vec<String> = added.iter().map(|(path, _)| path.clone()).collect();
        {
            let store = self.store.lock().unwrap();
            let sql = format!("SELECT repo_root FROM tasks WHERE id NOT IN ({WATCHER_TASKS}) UNION SELECT repo_root FROM workspaces");
            let mut query = store.conn.prepare(&sql)?;
            let stored = query.query_map([], |row| row.get::<_, String>(0))?;
            for root in stored {
                let root = root?;
                if !roots.contains(&root) {
                    roots.push(root);
                }
            }
        }

        // One Git call for each root, outside the store's lock.
        let mut moved: Vec<(String, String)> = Vec::new();
        for root in roots {
            match stored_root_repository(&root) {
                Some(repo) if repo != root => moved.push((root, repo)),
                _ => {}
            }
        }
        if moved.is_empty() {
            return Ok(0);
        }

        {
            let store = self.store.lock().unwrap();
            let tx = rusqlite::Transaction::new_unchecked(&store.conn, rusqlite::TransactionBehavior::Immediate)?;
            let tasks = format!("UPDATE tasks SET repo_root=?2 WHERE repo_root=?1 AND id NOT IN ({WATCHER_TASKS}) AND NOT ({MERGES_INTO_ROOT})");
            for (root, repo) in &moved {
                let checked_out = git::head_branch(Path::new(root)).unwrap_or_default();
                tx.execute(&tasks, [root, repo, &checked_out])?;
                tx.execute("UPDATE workspaces SET repo_root=?2 WHERE repo_root=?1", [root, repo])?;
            }
            tx.commit()?;
        }

        let mut kept: Vec<(String, i64)> = Vec::new();
        for (path, at) in added {
            let repo = moved.iter().find(|(root, _)| *root == path).map(|(_, repo)| repo.clone()).unwrap_or(path);
            if !kept.iter().any(|(known, _)| *known == repo) {
                kept.push((repo, at));
            }
        }
        self.save_added_repos(&kept)?;
        Ok(moved.len())
    }

    /// `repo.added`: the repositories added to Overseer's projects that are still there.
    pub fn repos_added(&self) -> Result<Value> {
        let repos: Vec<Value> = self.added_repos().into_iter().filter(|(p, _)| Path::new(p).is_dir())
            .map(|(p, at)| json!({"path": p, "name": Path::new(&p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), "added_ms": at}))
            .collect();
        Ok(json!({"repos": repos}))
    }

    /// `repo.add`: a local Git repository added to Overseer's projects, from a folder in it (an
    /// absolute path, or `~/…`), from any caller (the composer's repository chip, `overseerd ctl`).
    /// Its `repo_added` event tells every client to show it (the Hierarchy's project folders, the
    /// composer's list). Refusals are plain words.
    pub fn add_repo(&self, path: &str) -> Result<Value> {
        let added = self.store_added_repo(path)?;
        self.emit(None, None, "repo_added", "user", "exact", json!({"path": added["path"], "name": added["name"]}))?;
        Ok(added)
    }

    /// The repository found from `path` and put first in the added list, with no event: each
    /// caller sends its own one (`repo_added`, or Overseer chat's `overseer_action`).
    fn store_added_repo(&self, path: &str) -> Result<Value> {
        let typed = path.trim();
        if typed.is_empty() {
            bail!("No folder was named: give the path of a folder in a Git repository.");
        }
        let full = if typed == "~" { search_home() } else if let Some(rest) = typed.strip_prefix("~/") { search_home().join(rest) } else { PathBuf::from(typed) };
        if !full.is_absolute() {
            bail!("{typed} is not a full path: it starts with / or ~.");
        }
        if !full.is_dir() {
            bail!("No folder at {}.", full.display());
        }
        let root = git::main_repo(&full).map_err(|_| anyhow!("{} is not in a Git repository.", full.display()))?;
        if crate::overseer::session::is_overseer_scratch(&root) {
            bail!("{}", crate::overseer::session::SCRATCH_REFUSED);
        }
        let root_s = root.display().to_string();
        let mut list = self.added_repos();
        list.retain(|(p, _)| *p != root_s);
        list.insert(0, (root_s.clone(), now()));
        list.truncate(ADDED_CAP);
        self.save_added_repos(&list)?;
        Ok(json!({"path": root_s, "name": root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), "branch": git::head_branch(&root)}))
    }

    /// Overseer chat's `add_repo`: `repo.add`, logged as Overseer's action, in words for the chat.
    /// Its one event is that `overseer_action`, which clients read as `repo_added` too.
    pub(crate) fn add_repo_tool_text(&self, run_id: &str, args: &Value) -> Result<String> {
        let path = args["path"].as_str().unwrap_or_default();
        let known_before = self.project_roots()?;
        let added = self.store_added_repo(path)?;
        let root = added["path"].as_str().unwrap_or_default().to_string();
        self.emit(None, Some(run_id), "overseer_action", "overseer", "exact", json!({"action": "add_repo", "path": root, "by": "overseer"}))?;
        let already = known_before.iter().any(|p| *p == root);
        Ok(format!("{} {} ({}) to Overseer's projects · branch {}. It now shows as a project folder in the hierarchy and in the composer's repository list; start agents there with propose start (repo {}).",
            if already { "Kept" } else { "Added" }, added["name"].as_str().unwrap_or_default(), root, added["branch"].as_str().unwrap_or("detached"), root))
    }

    /// Repositories already in Overseer's projects: added ones and those its tasks worked in.
    fn project_roots(&self) -> Result<Vec<String>> {
        let mut roots: Vec<String> = self.added_repos().into_iter().map(|(p, _)| p).collect();
        for t in self.store.lock().unwrap().tasks()? {
            if !roots.contains(&t.repo_root) {
                roots.push(t.repo_root);
            }
        }
        Ok(roots)
    }

    /// Overseer chat's `find_repos` with this Mac's Spotlight.
    pub(crate) fn find_repos_tool_text(&self, args: &Value) -> Result<String> {
        let program = mdfind_program();
        self.find_repos_text(args, &|name: &str| spotlight(program.as_deref(), &search_home(), name))
    }

    /// `find_repos` with the Spotlight search given (tests give a stand-in).
    pub(crate) fn find_repos_text(&self, args: &Value, spotlight: &dyn Fn(&str) -> Spotlight) -> Result<String> {
        let query = args["query"].as_str().map(str::trim).filter(|q| !q.is_empty()).map(str::to_string);
        let remote = args["remote"].as_str().map(|r| r.trim().trim_end_matches('/').trim_end_matches(".git").to_string()).filter(|r| !r.is_empty());
        let limit = args["limit"].as_u64().map(|l| (l as usize).clamp(1, SHOWN_MAX)).unwrap_or(SHOWN);
        // The name Spotlight looks for: the query, or the repository's name in the remote.
        let name = query.clone().or_else(|| remote.as_deref().and_then(|r| r.rsplit(['/', ':']).next()).filter(|n| !n.is_empty()).map(str::to_string));

        // Candidates: (folder, whether it must itself be the top of its repository).
        let mut candidates: Vec<(PathBuf, bool)> = Vec::new();
        let projects = self.project_roots()?;
        for p in &projects {
            candidates.push((PathBuf::from(p), false));
        }
        let (workspaces, overseer_worktrees) = {
            let all = self.store.lock().unwrap().workspaces()?;
            let roots: Vec<String> = all.iter().filter(|w| w.removed_ms.is_none()).map(|w| w.repo_root.clone()).collect();
            let worktrees: Vec<PathBuf> = all.iter().filter(|w| w.kind == "worktree").map(|w| std::fs::canonicalize(&w.path).unwrap_or_else(|_| PathBuf::from(&w.path))).collect();
            (roots, worktrees)
        };
        for p in workspaces {
            candidates.push((PathBuf::from(p), false));
        }
        let known = candidates.len();
        let sessions = self.session_folders(SESSION_FOLDERS_CAP)?;
        let session_count = sessions.len();
        for p in sessions {
            candidates.push((PathBuf::from(p), false));
        }
        let mut searched = vec![format!("{known} folders Overseer knows"), format!("{session_count} folders of past Claude Code and Codex sessions")];
        let mut spotlight_note = None;
        match name.as_deref() {
            Some(n) => match spotlight(n) {
                Spotlight::Found { folders, capped } => {
                    searched.insert(0, format!("Spotlight for folders named like {n:?} in the home folder{}", if capped { format!(" (its first {SPOTLIGHT_CAP} answers)") } else { String::new() }));
                    candidates.extend(folders.into_iter().map(|f| (f, true)));
                }
                Spotlight::Unavailable(why) => spotlight_note = Some(format!("{why}, so only the folders Overseer knows and past session folders were searched.")),
            },
            None => spotlight_note = Some("With no query or remote, Spotlight was not asked; these are the folders Overseer knows and past session folders.".into()),
        }

        let data = [paths::data_dir(), paths::standard_data_dir()];
        let mut seen: Vec<PathBuf> = Vec::new();
        let mut left_out: Vec<LeftOut> = Vec::new();
        let mut found: Vec<Found> = Vec::new();
        for (folder, must_be_top) in candidates {
            if !folder.is_absolute() || !folder.is_dir() {
                continue;
            }
            let Ok((checkout, repo)) = git::checkout_and_repo(&folder) else { continue };
            if must_be_top && std::fs::canonicalize(&folder).ok().as_deref() != Some(checkout.as_path()) {
                continue;
            }
            let overseers_own = data.iter().any(|d| under(&checkout, d)) || overseer_worktrees.iter().any(|w| *w == checkout) || crate::overseer::session::is_overseer_scratch(&checkout);
            // Anyone else's linked worktree is listed as its repository.
            let root = if overseers_own { checkout } else { repo };
            if seen.contains(&root) {
                continue;
            }
            seen.push(root.clone());
            let named: Vec<String> = root.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect();
            let why = if overseers_own {
                Some(LeftOut::Overseer)
            } else if named.iter().any(|c| COPIES.contains(&c.as_str())) {
                Some(LeftOut::Copy)
            } else if named.iter().any(|c| CACHES.contains(&c.as_str())) {
                Some(LeftOut::Cache)
            } else {
                None
            };
            let origin = git::git(&root, &["config", "--get", "remote.origin.url"]).ok().filter(|o| !o.is_empty());
            let folder_name = root.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
            let origin_l = origin.as_deref().unwrap_or_default().to_lowercase();
            let matches_query = query.as_ref().is_none_or(|q| { let q = q.to_lowercase(); folder_name.contains(&q) || origin_l.contains(&q) });
            let matches_remote = remote.as_ref().is_none_or(|r| origin_l.contains(&r.to_lowercase()));
            if !(matches_query && matches_remote) {
                continue;
            }
            if let Some(why) = why {
                left_out.push(why);
                continue;
            }
            let last_commit = git::git(&root, &["log", "-1", "--format=%ct%x09%cd", "--date=format-local:%Y-%m-%d %H:%M"]).ok()
                .and_then(|l| { let (t, d) = l.split_once('\t')?; Some((t.parse().ok()?, d.to_string())) });
            found.push(Found { branch: git::head_branch(&root), root, origin, last_commit });
        }
        found.sort_by(|a, b| b.last_commit.as_ref().map(|c| c.0).cmp(&a.last_commit.as_ref().map(|c| c.0)).then_with(|| a.root.cmp(&b.root)));

        let mut lines: Vec<String> = found.iter().take(limit).map(|f| {
            let root = f.root.display().to_string();
            format!("{} · origin {} · branch {} · last commit {} · {}", root, f.origin.as_deref().unwrap_or("none"), f.branch.as_deref().unwrap_or("detached"),
                f.last_commit.as_ref().map(|c| c.1.as_str()).unwrap_or("none"), if projects.contains(&root) { "already in Overseer's projects" } else { "not in Overseer's projects" })
        }).collect();
        if lines.is_empty() {
            let what = match (&query, &remote) {
                (Some(q), Some(r)) => format!("named like {q:?} with {r:?} in its origin"),
                (Some(q), None) => format!("with {q:?} in its folder name or origin"),
                (None, Some(r)) => format!("with {r:?} in its origin"),
                (None, None) => "at all".into(),
            };
            lines.push(format!("No Git checkout {what} was found."));
        }
        if found.len() > limit {
            lines.push(format!("{} more not shown (newest commit first); narrow the query or remote.", found.len() - limit));
        }
        if !left_out.is_empty() {
            let count = |k: LeftOut| left_out.iter().filter(|w| **w == k).count();
            let parts: Vec<String> = [(LeftOut::Overseer, "Overseer's own folders and worktrees"), (LeftOut::Copy, "copies inside node_modules or vendor folders"), (LeftOut::Cache, "caches or the Trash")]
                .iter().filter(|(k, _)| count(*k) > 0).map(|(k, words)| format!("{} in {words}", count(*k))).collect();
            lines.push(format!("Left out {} matching: {}.", left_out.len(), parts.join(", ")));
        }
        lines.push(format!("Searched: {}.", searched.join(", ")));
        if let Some(note) = spotlight_note {
            lines.push(note);
        }
        Ok(lines.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn spotlight_query_escapes_its_special_characters() {
        assert_eq!(super::spotlight_query("agent-engine"), r#"kMDItemFSName == "*agent-engine*"c && kMDItemContentType == "public.folder""#);
        assert_eq!(super::spotlight_query(r#"a"b*c\"#), r#"kMDItemFSName == "*a\"b\*c\\*"c && kMDItemContentType == "public.folder""#);
    }
}
