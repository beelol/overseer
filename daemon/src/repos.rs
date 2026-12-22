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
/// The bounded list supplied on each conversation turn.
pub(crate) const CHAT_PROJECT_LIMIT: usize = 20;
/// Repositories one `find_repos` call shows by default, and at most.
const SHOWN: usize = 20;
const SHOWN_MAX: usize = 50;
/// Spotlight results read for one name (each is then checked with Git).
const SPOTLIGHT_CAP: usize = 300;
/// Session folders read for one call.
const SESSION_FOLDERS_CAP: usize = 400;

/// Projects by a stable id (the daemon's `meta`): a project's folder may move, its id stays.
const PROJECTS_KEY: &str = "repos.projects";
/// A project's typed state: its folder is a checkout, or it is gone.
pub const READY: &str = "ready";
pub const FOLDER_MISSING: &str = "folder_missing";
/// Typed refusals of a start that names no usable project.
pub const UNKNOWN_PROJECT_CODE: &str = "unknown_project";
pub const FOLDER_MISSING_CODE: &str = "project_folder_missing";
pub const NOT_A_PROJECT_CODE: &str = "project_not_found";
/// Recorded commits tried for one missing project.
const EVIDENCE_COMMITS: usize = 20;

/// One project as the registry keeps it: where it is, where it was, and what Git said it is.
#[derive(serde::Serialize, serde::Deserialize, Clone, Default, Debug, PartialEq)]
struct Project {
    id: String,
    path: String,
    #[serde(default)]
    was: Vec<String>,
    #[serde(default)]
    also: Vec<String>,
    #[serde(default)]
    commits: Vec<String>,
    #[serde(default)]
    origin: Option<String>,
}

/// Where a start runs: the project's id (none for a checkout not yet a project) and its folder.
#[derive(Debug, PartialEq)]
pub(crate) struct Place {
    pub id: Option<String>,
    pub folder: String,
}

/// What Overseer's records hold of a project whose folder is gone.
struct Evidence {
    worktrees: Vec<String>,
    commits: Vec<String>,
}

/// A live project another one may be the same repository as.
struct Candidate {
    path: String,
    worktrees: Vec<PathBuf>,
    origin: Option<String>,
}

fn folder_name(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// True while `path` is a Git checkout's folder.
fn is_live(path: &str) -> bool {
    let folder = Path::new(path);
    folder.is_dir() && (folder.join(".git").exists() || git::checkout_and_repo(folder).is_ok())
}

/// A path with its existing part resolved, so a folder that is gone still compares.
fn resolved(path: &Path) -> PathBuf {
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    let mut at = path;
    loop {
        if let Ok(real) = std::fs::canonicalize(at) {
            return rest.iter().rev().fold(real, |full, part| full.join(part));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                at = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn same_folder(a: &str, b: &str) -> bool {
    a == b || resolved(Path::new(a)) == resolved(Path::new(b))
}

/// An origin URL without what differs between two spellings of one remote.
fn origin_key(url: &str) -> String {
    let url = url.trim().trim_end_matches('/').trim_end_matches(".git").to_lowercase();
    let url = url.strip_prefix("ssh://").unwrap_or(&url);
    let url = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")).unwrap_or(url);
    let url = url.split_once('@').map(|(_, host)| host).unwrap_or(url);
    url.replace(':', "/")
}

fn origin_of(path: &str) -> Option<String> {
    git::git(Path::new(path), &["config", "--get", "remote.origin.url"]).ok().filter(|o| !o.is_empty())
}

fn root_commits(path: &str) -> Vec<String> {
    let listed = git::git(Path::new(path), &["rev-list", "--max-parents=0", "HEAD"]).unwrap_or_default();
    listed.lines().take(5).map(str::to_string).collect()
}

fn has_commit(path: &str, commit: &str) -> bool {
    let is_hash = commit.len() >= 7 && commit.chars().all(|c| c.is_ascii_hexdigit());
    is_hash && git::git(Path::new(path), &["cat-file", "-e", &format!("{commit}^{{commit}}")]).is_ok()
}

/// Same repository, from Git alone (never a name): the candidate's own worktree records name the
/// gone folder or a worktree made from it, or it holds a commit recorded for the gone folder.
/// Two recorded origins that differ are never the same repository.
fn same_repository(gone: &Project, evidence: &Evidence, candidate: &Candidate) -> (bool, bool) {
    let origins_differ = match (&gone.origin, &candidate.origin) {
        (Some(a), Some(b)) => origin_key(a) != origin_key(b),
        _ => false,
    };
    if origins_differ {
        return (false, false);
    }

    let listed = |folder: &str| candidate.worktrees.iter().any(|w| resolved(w) == resolved(Path::new(folder)));
    let linked = listed(&gone.path) || evidence.worktrees.iter().any(|w| listed(w));
    let shared = evidence.commits.iter().any(|c| has_commit(&candidate.path, c));
    (linked || shared, linked)
}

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

    /// At start: rows filed under a linked worktree move to its repository. A watcher's copy keeps its root.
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
            let tasks = format!("UPDATE tasks SET repo_root=?2 WHERE repo_root=?1 AND id NOT IN ({WATCHER_TASKS})");
            for (root, repo) in &moved {
                tx.execute(&tasks, [root, repo])?;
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

    /// At start: worktree roots filed under their repositories, then projects whose folder is gone.
    pub(crate) fn reconcile_projects(&self) -> Result<(usize, usize)> {
        let filed = self.file_worktrees_under_repositories()?;
        let moved = self.reconcile_missing_projects()?;
        Ok((filed, moved))
    }

    fn stored_projects(&self) -> Vec<Project> {
        let stored = self.store.lock().unwrap().meta_get(PROJECTS_KEY).ok().flatten();
        stored.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    fn save_projects(&self, list: &[Project]) -> Result<()> {
        self.store.lock().unwrap().meta_set(PROJECTS_KEY, &serde_json::to_string(list)?)?;
        Ok(())
    }

    /// The folders that are projects: added repositories and those agents worked in.
    fn project_folders(&self) -> Result<Vec<String>> {
        let mut folders: Vec<String> = self.added_repos().into_iter().map(|(path, _)| path).collect();
        let worked_in: Vec<String> = {
            let store = self.store.lock().unwrap();
            let sql = format!("SELECT repo_root FROM tasks WHERE id NOT IN ({WATCHER_TASKS}) GROUP BY repo_root ORDER BY MAX(created_ms) DESC");
            let mut query = store.conn.prepare(&sql)?;
            let rows = query.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
            rows
        };
        for folder in worked_in {
            let own = folder.is_empty() || crate::overseer::session::is_overseer_scratch(Path::new(&folder));
            if !own && !folders.contains(&folder) {
                folders.push(folder);
            }
        }
        Ok(folders)
    }

    /// The registry brought up to date with the folders: a new folder gets an id, once.
    fn sync_projects(&self) -> Result<Vec<Project>> {
        let folders = self.project_folders()?;
        let stored = self.stored_projects();
        let mut list: Vec<Project> = stored.iter().filter(|p| folders.contains(&p.path)).cloned().collect();
        for folder in folders {
            if !list.iter().any(|p| p.path == folder) {
                // What Git says it is, kept from the first day: its root commits and its origin.
                let id = format!("pj-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
                let (commits, origin) = if is_live(&folder) { (root_commits(&folder), origin_of(&folder)) } else { (Vec::new(), None) };
                list.push(Project { id, path: folder, commits, origin, ..Project::default() });
            }
        }
        if list != stored {
            self.save_projects(&list)?;
        }
        Ok(list)
    }

    /// Every project with its stable id, its live folder and its typed state.
    pub(crate) fn projects(&self) -> Result<Vec<Value>> {
        let list = self.sync_projects()?;
        Ok(list.iter().map(|p| {
            let live = is_live(&p.path);
            json!({"id": p.id, "name": folder_name(&p.path), "folder": if live { json!(p.path) } else { Value::Null },
                "state": if live { READY } else { FOLDER_MISSING }, "was": if live { Value::Null } else { json!(p.path) }})
        }).collect())
    }

    /// The projects a start can name now.
    pub(crate) fn usable_projects(&self) -> Result<Vec<Value>> {
        Ok(self.projects()?.into_iter().filter(|p| p["state"] == READY).collect())
    }

    /// Overseer chat's `projects`: one line each, after one more look for a folder that is gone.
    pub(crate) fn projects_tool_text(&self) -> Result<String> {
        if self.projects()?.iter().any(|p| p["state"] == FOLDER_MISSING) {
            self.reconcile_missing_projects()?;
        }
        let lines: Vec<String> = self.projects()?.iter().map(|p| match p["folder"].as_str() {
            Some(folder) => format!("{} · {} · {} · {}", p["id"].as_str().unwrap_or_default(), p["name"].as_str().unwrap_or_default(), folder, READY),
            None => format!("{} · {} · {} (its folder is no longer at {}): no agent can start in it; ask the owner where it is now, then add_repo",
                p["id"].as_str().unwrap_or_default(), p["name"].as_str().unwrap_or_default(), FOLDER_MISSING, p["was"].as_str().unwrap_or_default()),
        }).collect();
        if lines.is_empty() {
            return Ok("No projects yet: add one with add_repo.".to_string());
        }
        Ok(format!("{}\nStart an agent with propose start (project: one of these ids).", lines.join("\n")))
    }

    /// Keep task order. Local chat can also use explicitly added projects before the first task.
    pub(crate) fn with_project_states(&self, mut repositories: Vec<Value>, local: bool) -> Vec<Value> {
        let projects = self.projects().unwrap_or_default();
        if local {
            for (path, _) in self.added_repos() {
                if repositories.len() >= CHAT_PROJECT_LIMIT {
                    break;
                }
                if !repositories.iter().any(|r| r["path"] == path)
                    && projects.iter().any(|p| p["folder"] == path) {
                    repositories.push(json!({"name":folder_name(&path), "path":path}));
                }
            }
        }
        for repository in repositories.iter_mut() {
            let path = repository["path"].as_str().unwrap_or_default().to_string();
            let known = projects.iter().find(|p| p["folder"] == path.as_str() || p["was"] == path.as_str());
            if let Some(project) = known {
                repository["id"] = project["id"].clone();
                repository["state"] = project["state"].clone();
            }
        }
        repositories
    }

    /// A start that names no usable project, with what is usable, for Overseer to correct itself.
    fn project_refusal(&self, code: &'static str, what: String) -> anyhow::Error {
        let usable = self.usable_projects().unwrap_or_default();
        self.project_choices(code, what, usable)
    }

    fn project_choices(&self, code: &'static str, what: String, usable: Vec<Value>) -> anyhow::Error {
        let named: Vec<String> = usable.iter().map(|p| format!("{} ({})", p["name"].as_str().unwrap_or_default(), p["folder"].as_str().unwrap_or_default())).collect();
        let choices = if named.is_empty() { "No project can take an agent yet; add one with add_repo.".to_string() } else { format!("Projects an agent can start in: {}.", named.join(", ")) };
        let valid = json!({"projects": usable, "accounts": self.usable_accounts()});
        crate::server::ProtoError::new(code, format!("{what}. {choices}")).with_data(json!({"what": what, "valid": valid})).into()
    }

    /// Resolve local shorthand only when it names one live project. Keep its id for approval.
    pub(crate) fn local_project_name(&self, action: &mut Value) -> Result<()> {
        let Some(name) = action["repo"].as_str().map(str::trim).filter(|s| !s.is_empty() && !s.contains('/')) else {
            return Ok(());
        };
        if action["project"].as_str().is_some_and(|id| !id.trim().is_empty()) {
            return Ok(());
        }
        let matches: Vec<_> = self.usable_projects()?.into_iter()
            .filter(|p| p["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name))).collect();
        match matches.as_slice() {
            [] => {}
            [project] => action["project"] = project["id"].clone(),
            _ => return Err(self.project_choices(UNKNOWN_PROJECT_CODE,
                format!("Ask the owner which project named {name} to use, then supply its full path"), matches)),
        }
        Ok(())
    }

    /// Where a start runs: a project by id, or a folder that is one. A folder that is gone is
    /// looked for once more, then refused with what is usable.
    pub(crate) fn start_place(&self, a: &Value) -> Result<Place> {
        let id = a["project"].as_str().map(str::trim).filter(|i| !i.is_empty());
        let folder = a["repo"].as_str().map(str::trim).filter(|f| !f.is_empty());
        let find = |list: &[Project]| -> Option<Project> {
            let by_id = id.and_then(|i| list.iter().find(|p| p.id == i || p.also.iter().any(|x| x == i)));
            let by_folder = || folder.and_then(|f| list.iter().find(|p| same_folder(&p.path, f) || p.was.iter().any(|w| same_folder(w, f))));
            by_id.or_else(by_folder).cloned()
        };

        let mut known = find(&self.sync_projects()?);
        if known.as_ref().is_some_and(|p| !is_live(&p.path)) {
            self.reconcile_missing_projects()?;
            known = find(&self.sync_projects()?);
        }
        match (known, id, folder) {
            (Some(p), _, _) if is_live(&p.path) => Ok(Place { id: Some(p.id), folder: p.path }),
            (Some(p), _, _) => Err(self.project_refusal(FOLDER_MISSING_CODE, format!("the project {}'s folder is no longer at {}", folder_name(&p.path), p.path))),
            (None, Some(_), None) => Err(self.project_refusal(UNKNOWN_PROJECT_CODE, "there is no project with that id".to_string())),
            (None, _, Some(f)) => self.checkout_place(f),
            (None, None, None) => Err(self.project_refusal(UNKNOWN_PROJECT_CODE, "the start names no project".to_string())),
        }
    }

    /// A folder that is not a project yet: its checkout's repository, or a refusal.
    fn checkout_place(&self, folder: &str) -> Result<Place> {
        let path = Path::new(folder);
        let repository = if path.is_absolute() && path.is_dir() { git::main_repo(path).ok() } else { None };
        let Some(repository) = repository else {
            return Err(self.project_refusal(NOT_A_PROJECT_CODE, format!("no project or Git repository is at {folder}")));
        };
        let root = repository.display().to_string();
        let known = self.sync_projects()?.into_iter().find(|p| same_folder(&p.path, &root));
        Ok(Place { id: known.map(|p| p.id), folder: folder.to_string() })
    }

    /// What the daemon recorded for a folder while it was there: its agents' worktrees and commits.
    fn recorded_evidence(&self, gone: &Project) -> Result<Evidence> {
        let store = self.store.lock().unwrap();
        let mut query = store.conn.prepare("SELECT path FROM workspaces WHERE repo_root=?1 AND kind='worktree'")?;
        let worktrees = query.query_map([&gone.path], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        let sql = format!("SELECT fork_commit FROM tasks WHERE repo_root=?1 AND fork_commit IS NOT NULL ORDER BY created_ms DESC LIMIT {EVIDENCE_COMMITS}");
        let mut query = store.conn.prepare(&sql)?;
        let mut commits = query.query_map([&gone.path], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        commits.extend(gone.commits.iter().cloned());
        Ok(Evidence { worktrees, commits })
    }

    /// A project whose folder is gone becomes one with the live project that is the same
    /// repository (`same_repository`), when exactly one is. Idempotent; reads nothing but the
    /// folders Overseer already knows. Returns how many moved.
    pub(crate) fn reconcile_missing_projects(&self) -> Result<usize> {
        let mut list = self.sync_projects()?;
        let before = list.clone();
        for project in list.iter_mut().filter(|p| p.commits.is_empty() && is_live(&p.path)) {
            project.commits = root_commits(&project.path);
            project.origin = origin_of(&project.path);
        }

        let gone: Vec<Project> = list.iter().filter(|p| !is_live(&p.path)).cloned().collect();
        let mut moved = 0;
        for project in gone {
            let evidence = self.recorded_evidence(&project)?;
            let candidates: Vec<Candidate> = list.iter().filter(|p| p.id != project.id && is_live(&p.path))
                .map(|p| Candidate { path: p.path.clone(), worktrees: git::worktree_list(Path::new(&p.path)), origin: origin_of(&p.path) })
                .collect();
            let same: Vec<(&Candidate, bool)> = candidates.iter().filter_map(|c| match same_repository(&project, &evidence, c) {
                (true, linked) => Some((c, linked)),
                _ => None,
            }).collect();
            // One match only: two live copies of it leave the owner to say which.
            let [(live, linked)] = same.as_slice() else { continue };

            self.repoint_project(&project.path, &live.path)?;
            if *linked {
                let _ = git::git(Path::new(&live.path), &["worktree", "repair"]);
            }
            let absorbed = list.iter().position(|p| p.path == live.path).map(|at| list.remove(at));
            if let Some(kept) = list.iter_mut().find(|p| p.id == project.id) {
                kept.was.push(project.path.clone());
                kept.path = live.path.clone();
                kept.origin = live.origin.clone().or(kept.origin.take());
                if let Some(other) = absorbed {
                    kept.also.push(other.id);
                    kept.was.extend(other.was);
                    kept.commits.extend(other.commits.into_iter().filter(|c| !project.commits.contains(c)));
                }
            }
            crate::log(&format!("projects: {} is now at {}; its agents moved with it", folder_name(&project.path), live.path));
            self.emit(None, None, "repo_added", "daemon", "exact", json!({"path": live.path, "name": folder_name(&live.path), "moved_from": project.path}))?;
            moved += 1;
        }
        if list != before {
            self.save_projects(&list)?;
        }
        Ok(moved)
    }

    /// Everything filed under `gone` is filed under `live`: agents, their workspaces, the added
    /// list and the repositories where Overseer may set Auto.
    fn repoint_project(&self, gone: &str, live: &str) -> Result<()> {
        let common = git::common_dir(Path::new(live))?.display().to_string();
        let local_sessions = self.folder_sessions_in(gone)?;
        {
            let store = self.store.lock().unwrap();
            let tx = rusqlite::Transaction::new_unchecked(&store.conn, rusqlite::TransactionBehavior::Immediate)?;
            tx.execute(&format!("UPDATE tasks SET repo_root=?2 WHERE repo_root=?1 AND id NOT IN ({WATCHER_TASKS})"), [gone, live])?;
            tx.execute("UPDATE workspaces SET path=?2 WHERE path=?1 AND kind<>'worktree'", [gone, live])?;
            tx.execute("UPDATE workspaces SET repo_root=?2, common_dir=?3 WHERE repo_root=?1", [gone, live, common.as_str()])?;
            tx.execute("UPDATE auto_root_intents SET repo_root=?2 WHERE repo_root=?1", [gone, live])?;
            tx.execute("UPDATE conflicts SET repo=?2 WHERE repo=?1", [gone, live])?;
            tx.commit()?;
        }

        let mut added: Vec<(String, i64)> = Vec::new();
        for (path, at) in self.added_repos() {
            let path = if path == gone { live.to_string() } else { path };
            if !added.iter().any(|(known, _)| *known == path) {
                added.push((path, at));
            }
        }
        self.save_added_repos(&added)?;
        for run_id in local_sessions {
            crate::rewind::folder_moved(self, &run_id, gone, live)?;
        }
        self.repoint_auto_repositories(gone, live)
    }

    /// The agents working in `folder` itself (Local) whose tool keeps a session with its folder: Claude Code's.
    fn folder_sessions_in(&self, folder: &str) -> Result<Vec<String>> {
        let store = self.store.lock().unwrap();
        let mut query = store.conn.prepare(
            "SELECT r.id FROM runs r JOIN workspaces w ON w.id=r.workspace_id WHERE w.path=?1 AND w.kind<>'worktree' AND r.harness='claude' AND r.native_id IS NOT NULL")?;
        let ids = query.query_map([folder], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        Ok(ids)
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
    use super::{origin_key, same_repository, Candidate, Evidence, Project};
    use std::path::PathBuf;

    fn gone(origin: Option<&str>) -> Project {
        Project { id: "pj-1".into(), path: "/work/old/shop-api".into(), origin: origin.map(str::to_string), ..Project::default() }
    }

    fn candidate(worktrees: &[&str], origin: Option<&str>) -> Candidate {
        Candidate { path: "/work/shop-api".into(), worktrees: worktrees.iter().map(PathBuf::from).collect(), origin: origin.map(str::to_string) }
    }

    #[test]
    fn one_remote_spelled_two_ways_is_one_origin() {
        assert_eq!(origin_key("git@github.com:acme/shop-api.git"), origin_key("https://github.com/acme/shop-api"));
        assert_ne!(origin_key("git@github.com:acme/shop-api.git"), origin_key("git@github.com:other/shop-api.git"));
    }

    #[test]
    fn a_name_alone_never_makes_two_folders_the_same_repository() {
        let nothing = Evidence { worktrees: vec![], commits: vec![] };
        assert_eq!(same_repository(&gone(None), &nothing, &candidate(&["/work/shop-api"], None)), (false, false));
    }

    #[test]
    fn a_worktree_record_makes_them_the_same_unless_their_origins_differ() {
        let made = Evidence { worktrees: vec!["/work/trees/shop-api/fix".into()], commits: vec![] };
        let listed = candidate(&["/work/shop-api", "/work/trees/shop-api/fix"], Some("git@github.com:acme/shop-api.git"));
        assert_eq!(same_repository(&gone(None), &made, &listed), (true, true));
        assert_eq!(same_repository(&gone(Some("https://github.com/acme/shop-api")), &made, &listed), (true, true));
        assert_eq!(same_repository(&gone(Some("git@github.com:other/shop-api.git")), &made, &listed), (false, false));
    }

    #[test]
    fn spotlight_query_escapes_its_special_characters() {
        assert_eq!(super::spotlight_query("agent-engine"), r#"kMDItemFSName == "*agent-engine*"c && kMDItemContentType == "public.folder""#);
        assert_eq!(super::spotlight_query(r#"a"b*c\"#), r#"kMDItemFSName == "*a\"b\*c\\*"c && kMDItemContentType == "public.folder""#);
    }
}
