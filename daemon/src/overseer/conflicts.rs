//! Conflicts between agents in flight (AC-192), found by the daemon with no model.
//!
//! For two agents in the same repository, their working trees are captured through a private
//! index (`git::capture_trees`: nothing in a worktree, index or branch changes) and merged in
//! memory with `git merge-tree --write-tree` from the tree of their merge base. Files that fail
//! to merge are *same lines*; files both changed that merge cleanly are *same file*. A write
//! inside another agent's area is *area crossed*, and an agent whose work no longer merges into
//! its target branch has *target moved*. Scans run when an agent's events say it changed
//! something, after a short settle, and on a slow sweep for harnesses that report nothing.

mod previous;
mod recovery;

use crate::daemon::{Daemon, ACTIVE};
use crate::git;
use crate::store::{Run, Task, Workspace};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Events that mean an agent may have changed files or finished.
const TRIGGERS: &[&str] = &["file_activity", "turn_done", "status", "child"];
const SETTLE: Duration = Duration::from_secs(2);
const SWEEP: Duration = Duration::from_secs(8);
/// A run is not rescanned within this time unless its events ask again.
const MIN_GAP: Duration = Duration::from_millis(500);

/// What the daemon keeps between scans.
pub struct Coordination {
    pub dirty: Mutex<HashSet<String>>,
    pub notify: tokio::sync::Notify,
    scanned: Mutex<HashMap<String, (Instant, String)>>,
    /// Changed files per workspace from the last scan: path → status letter.
    changes: Mutex<HashMap<String, Vec<(String, String)>>>,
    scanning: Mutex<HashSet<String>>,
    /// Per run, what its worktree looked like at the last sweep (`worktree_fingerprint`).
    fingerprints: Mutex<HashMap<String, String>>,
    /// Per workspace, its captured trees and the fingerprint they were captured at: a scan
    /// captures only the worktrees that changed, so it writes nothing for the rest.
    trees: Mutex<HashMap<String, (String, git::SnapshotTrees, Instant)>>,
    /// Per pair of runs, how recent the worktrees were that the last recorded comparison read.
    /// Scans of different agents run side by side; one that read a worktree before it changed
    /// must not close or reopen what a scan that read it afterwards already recorded.
    views: Mutex<HashMap<(String, String), Instant>>,
}

impl Default for Coordination {
    fn default() -> Self {
        Self { dirty: Mutex::new(HashSet::new()), notify: tokio::sync::Notify::new(), scanned: Mutex::new(HashMap::new()), changes: Mutex::new(HashMap::new()), scanning: Mutex::new(HashSet::new()), fingerprints: Mutex::new(HashMap::new()), trees: Mutex::new(HashMap::new()), views: Mutex::new(HashMap::new()) }
    }
}

/// The kinds that need a decision; the others are advisory badges.
pub fn needs_decision(kind: &str, auto: bool) -> bool {
    kind == "same_lines" || (!auto && kind == "area_crossed")
}

fn git_out(cwd: &Path, args: &[&str]) -> Result<(i32, String)> {
    let mut cmd = std::process::Command::new("git");
    cmd.current_dir(cwd).args(args);
    for var in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"] {
        cmd.env_remove(var);
    }
    cmd.env("GIT_OPTIONAL_LOCKS", "0").env("GIT_TERMINAL_PROMPT", "0");
    let out = cmd.output()?;
    Ok((out.status.code().unwrap_or(-1), String::from_utf8_lossy(&out.stdout).to_string()))
}

/// What `git status` says about a worktree (read with optional locks off, so the index is not
/// rewritten), with the size and modification time of every path it names: it changes when a
/// file changes, and reading it writes nothing.
fn worktree_fingerprint(cwd: &Path) -> Option<String> {
    use sha2::Digest as _;
    let (code, out) = git_out(cwd, &["status", "--porcelain=v2", "-z", "--untracked-files=all", "--no-renames", "--branch"]).ok()?;
    if code != 0 {
        return None;
    }
    let mut h = sha2::Sha256::new();
    h.update(out.as_bytes());
    for rec in out.split('\0').filter(|r| !r.is_empty()) {
        let path = match rec.as_bytes()[0] {
            b'1' => rec.splitn(9, ' ').nth(8),
            b'u' => rec.splitn(11, ' ').nth(10),
            b'?' | b'!' => rec.get(2..),
            _ => None,
        };
        if let Some(path) = path {
            if let Ok(m) = std::fs::symlink_metadata(cwd.join(path)) {
                let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
                h.update(format!("{path}|{}|{mtime}\n", m.len()).as_bytes());
            }
        }
    }
    Some(format!("{:x}", h.finalize()))
}

/// `git merge-tree` of two trees from a base tree: the conflicted paths, or an empty list when
/// the merge is clean.
fn trial_merge(cwd: &Path, base_tree: &str, a: &str, b: &str) -> Result<Vec<String>> {
    let (code, out) = git_out(cwd, &["merge-tree", "--write-tree", "--name-only", &format!("--merge-base={base_tree}"), a, b])?;
    match code {
        0 => Ok(Vec::new()),
        1 => Ok(out.lines().skip(1).take_while(|l| !l.is_empty()).map(str::to_string).collect()),
        _ => Err(anyhow!("merge-tree failed: {}", out.trim())),
    }
}

fn changed_between(cwd: &Path, from: &str, to: &str) -> Result<Vec<(String, String)>> {
    let (code, out) = git_out(cwd, &["diff-tree", "-r", "--name-status", "--no-renames", from, to])?;
    if code != 0 {
        return Err(anyhow!("diff-tree failed"));
    }
    Ok(out
        .lines()
        .filter_map(|l| {
            let mut parts = l.splitn(2, '\t');
            let status = parts.next()?.chars().next()?.to_string();
            let path = parts.next()?.to_string();
            Some((path, status))
        })
        .collect())
}

/// Changed destination line numbers, from Git's zero-context hunk headers. Deletions use the old
/// line at which the deletion happened. The list is bounded because it is UI detail, not a diff.
fn changed_lines(cwd: &Path, from: &str, to: &str, paths: &BTreeSet<String>) -> Result<BTreeMap<String, BTreeSet<u64>>> {
    if paths.is_empty() { return Ok(BTreeMap::new()); }
    let mut args = vec!["diff".to_string(), "--unified=0".to_string(), "--no-color".to_string(), from.to_string(), to.to_string(), "--".to_string()];
    args.extend(paths.iter().cloned());
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let (code, out) = git_out(cwd, &refs)?;
    if code != 0 { return Err(anyhow!("git diff failed")); }
    let mut file = String::new();
    let mut lines: BTreeMap<String, BTreeSet<u64>> = BTreeMap::new();
    for line in out.lines() {
        if let Some(path) = line.strip_prefix("+++ b/") {
            file = path.to_string();
            continue;
        }
        let Some(hunk) = line.strip_prefix("@@ -") else { continue };
        let Some((old, rest)) = hunk.split_once(" +") else { continue };
        let Some(new) = rest.split_whitespace().next() else { continue };
        let parse = |part: &str| -> Option<(u64, u64)> {
            let mut p = part.split(',');
            Some((p.next()?.parse().ok()?, p.next().and_then(|n| n.parse().ok()).unwrap_or(1)))
        };
        let Some((old_start, _)) = parse(old) else { continue };
        let Some((new_start, new_count)) = parse(new) else { continue };
        let start = if new_count == 0 { old_start } else { new_start };
        let count = new_count.max(1).min(200);
        let set = lines.entry(file.clone()).or_default();
        for n in start..start.saturating_add(count) { set.insert(n.max(1)); }
    }
    Ok(lines)
}

fn lines_for(paths: &[String], a: &BTreeMap<String, BTreeSet<u64>>, b: Option<&BTreeMap<String, BTreeSet<u64>>>, overlap: bool) -> Value {
    let mut out = serde_json::Map::new();
    for path in paths {
        let left = a.get(path).cloned().unwrap_or_default();
        let right = b.and_then(|m| m.get(path)).cloned().unwrap_or_default();
        let mut nums: BTreeSet<u64> = if overlap { left.intersection(&right).copied().collect() } else { left.union(&right).copied().collect() };
        if nums.is_empty() { nums = left.union(&right).copied().collect(); }
        out.insert(path.clone(), json!(nums.into_iter().take(200).collect::<Vec<_>>()));
    }
    Value::Object(out)
}

fn tree_of(cwd: &Path, commit: &str) -> Option<String> {
    git::git(cwd, &["rev-parse", "--verify", "--quiet", &format!("{commit}^{{tree}}")]).ok().filter(|s| !s.is_empty())
}

fn inside(path: &str, area: &str) -> bool {
    let area = area.trim_end_matches('/');
    path == area || path.starts_with(&format!("{area}/"))
}

struct Finding {
    kind: String,
    a: String,
    b: Option<String>,
    target: Option<String>,
    paths: Vec<String>,
    lines: Value,
}

struct Party {
    run: Run,
    task: Task,
    ws: Workspace,
    head: String,
    tree: String,
    /// The worktree's fingerprint when its trees were taken.
    print: Option<String>,
    /// The trees hold every change made to the worktree before this instant.
    seen: Instant,
}

impl Daemon {
    pub fn changes_cache(&self, workspace_id: &str) -> Option<Vec<(String, String)>> {
        self.coord.changes.lock().unwrap().get(workspace_id).cloned()
    }

    /// The top-level run a run belongs to.
    fn root_of(&self, run_id: &str) -> Result<Run> {
        let mut run = self.run(run_id)?;
        while let Some(parent) = run.parent_run_id.clone() {
            run = self.run(&parent)?;
        }
        Ok(run)
    }

    /// A worktree's trees and its fingerprint: captured again only when the fingerprint changed
    /// since the last capture (a capture writes objects to the shared repository, or re-timestamps
    /// them). A fingerprint checked within FRESH is taken as it is, so a burst of scans does not
    /// ask every worktree's status again for each agent.
    /// Also returns the instant before which every worktree change is in the trees.
    fn trees_of(&self, ws: &Workspace, tmp: &Path, fresh: bool) -> Option<(Option<String>, git::SnapshotTrees, Instant)> {
        const FRESH: Duration = Duration::from_millis(1500);
        if !fresh {
            if let Some((seen, trees, at)) = self.coord.trees.lock().unwrap().get(&ws.id) {
                if at.elapsed() < FRESH {
                    return Some((Some(seen.clone()), trees.clone(), *at));
                }
            }
        }
        // Taken before the worktree is read: a change made while it is read may be missed.
        let checked = Instant::now();
        let print = worktree_fingerprint(Path::new(&ws.path));
        if let Some(print) = &print {
            let mut cache = self.coord.trees.lock().unwrap();
            if let Some((seen, trees, at)) = cache.get_mut(&ws.id) {
                if seen == print {
                    *at = checked;
                    return Some((Some(print.clone()), trees.clone(), checked));
                }
            }
        }
        let trees = git::capture_trees(Path::new(&ws.path), tmp).ok()?;
        if let Some(print) = &print {
            self.coord.trees.lock().unwrap().insert(ws.id.clone(), (print.clone(), trees.clone(), checked));
        }
        Some((print, trees, checked))
    }

    /// The agents this run can collide with: top-level runs in the same repository, active or
    /// finished with their worktree still there, in another workspace. `asked`: a scan someone
    /// asked for (`overseer.scan`) looks at every worktree afresh.
    fn parties(&self, root: &Run, asked: bool) -> Result<(Option<Party>, Vec<Party>)> {
        let (runs, tasks, workspaces) = {
            let store = self.store.lock().unwrap();
            (store.runs()?, store.tasks()?, store.workspaces()?)
        };
        let me_task = tasks.iter().find(|t| t.id == root.task_id).cloned().ok_or_else(|| anyhow!("no task"))?;
        let tmp = crate::paths::data_dir().join("tmp");
        // The scanned agent is always looked at afresh. In the scan loop another agent's trees may
        // be up to FRESH old, since its own change makes its own scan compare it with everyone
        // again; a scan someone asked for answers with what every worktree holds now (a change made
        // just after another scan read that worktree would otherwise be missed until a sweep).
        let load = |r: &Run, fresh: bool| -> Option<Party> {
            let task = tasks.iter().find(|t| t.id == r.task_id)?.clone();
            let ws = workspaces.iter().find(|w| w.id == r.workspace_id)?.clone();
            if ws.removed_ms.is_some() || !Path::new(&ws.path).exists() {
                return None;
            }
            let (print, trees, seen) = self.trees_of(&ws, &tmp, fresh)?;
            Some(Party { run: r.clone(), task, ws, head: trees.head?, tree: trees.worktree_tree, print, seen })
        };
        let mut candidates: Vec<&Run> = Vec::new();
        for r in runs.iter().filter(|r| r.parent_run_id.is_none() && r.id != root.id) {
            let Some(task) = tasks.iter().find(|t| t.id == r.task_id) else { continue };
            if task.repo_root != me_task.repo_root || r.workspace_id == root.workspace_id || task.archived_ms.is_some() {
                continue;
            }
            let finished_but_here = !ACTIVE.contains(&r.status.as_str()) && workspaces.iter().any(|w| w.id == r.workspace_id && w.removed_ms.is_none());
            if ACTIVE.contains(&r.status.as_str()) || finished_but_here {
                candidates.push(r);
            }
        }
        // The worktrees are read in parallel, a few at a time: each is its own git process.
        let me = load(root, true);
        let mut others = Vec::new();
        for chunk in candidates.chunks(8) {
            let loaded: Vec<Option<Party>> = std::thread::scope(|s| {
                let handles: Vec<_> = chunk.iter().map(|r| s.spawn(|| load(r, asked))).collect();
                handles.into_iter().map(|h| h.join().ok().flatten()).collect()
            });
            others.extend(loaded.into_iter().flatten());
        }
        Ok((me, others))
    }

    /// Scan one agent against every agent it can collide with, and record what is found.
    /// `asked`: the owner or Overseer asked for it, so every worktree is read as it is now.
    pub fn scan_conflicts(self: &Arc<Self>, run_id: &str, asked: bool) -> Result<Value> {
        let root = self.root_of(run_id)?;
        // A scan of the same agent already under way (the sweep's) is waited out, so a caller
        // always gets a scan of what is there now, never a silent skip.
        let started = Instant::now();
        loop {
            let mut scanning = self.coord.scanning.lock().unwrap();
            if scanning.insert(root.id.clone()) {
                break;
            }
            drop(scanning);
            if started.elapsed() > Duration::from_secs(20) {
                return Ok(json!({"run_id": root.id, "skipped": "already scanning"}));
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let result = self.scan_conflicts_inner(&root, asked);
        self.coord.scanning.lock().unwrap().remove(&root.id);
        result
    }

    fn scan_conflicts_inner(self: &Arc<Self>, root: &Run, asked: bool) -> Result<Value> {
        let started = Instant::now();
        let (me, mut others) = self.parties(root, asked)?;
        let Some(me) = me else {
            return Ok(json!({"run_id": root.id, "skipped": "no worktree"}));
        };
        let cwd = Path::new(&me.ws.path);
        self.coord.scanned.lock().unwrap().insert(root.id.clone(), (Instant::now(), me.tree.clone()));
        // What the sweep compares against next, so it does not scan this again for nothing.
        if let Some(print) = &me.print {
            self.coord.fingerprints.lock().unwrap().insert(root.id.clone(), print.clone());
        }
        // This agent's own changes, cached for the digest and the roster.
        if let Some(base) = self.task_base(&me.task, cwd) {
            if let Ok(changed) = changed_between(cwd, &base, &me.tree) {
                let paths: Vec<String> = changed.iter().map(|(p, _)| p.clone()).collect();
                self.coord.changes.lock().unwrap().insert(me.ws.id.clone(), changed);
                self.check_guardrails(&root.id, &paths)?;
            }
        }
        let mut found: BTreeMap<String, Finding> = BTreeMap::new();
        let mut note = |key: String, kind: &str, a: &str, b: Option<&str>, target: Option<&str>, paths: Vec<String>, lines: Value| {
            found.insert(key, Finding {
                kind: kind.into(), a: a.into(), b: b.map(str::to_string),
                target: target.map(str::to_string), paths, lines,
            });
        };
        let my_area = self.area_of(&me.run.id);
        let mut base_trees = HashMap::new();
        let mut own_changes = HashMap::new();
        for other in &others {
            let base_tree = match base_trees.entry(other.head.clone()) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    let Some(base) = git::merge_base(cwd, &me.head, &other.head) else { continue };
                    let Some(tree) = tree_of(cwd, &base) else { continue };
                    entry.insert(tree)
                }
            }.as_str();
            let conflicted = trial_merge(cwd, base_tree, &me.tree, &other.tree)?;
            // Peers often share a base. This side's captured tree stays fixed for the scan.
            let (mine, mine_lines) = match own_changes.entry(base_tree.to_owned()) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    let paths = changed_between(cwd, base_tree, &me.tree)?
                        .into_iter().map(|(path, _)| path).collect();
                    let lines = changed_lines(cwd, base_tree, &me.tree, &paths)?;
                    entry.insert((paths, lines))
                }
            };
            let theirs: BTreeSet<String> = changed_between(cwd, base_tree, &other.tree)?.into_iter().map(|(p, _)| p).collect();
            let same_file: Vec<String> = mine.intersection(&theirs).filter(|p| !conflicted.contains(p)).cloned().collect();
            // Line details are needed only when this peer contributes a conflict or crossing.
            let crossed_by_them: Vec<String> = theirs.iter().filter(|p| my_area.iter().any(|ar| inside(p, ar))).cloned().collect();
            let their_lines = if conflicted.is_empty() && same_file.is_empty() && crossed_by_them.is_empty() {
                BTreeMap::new()
            } else {
                changed_lines(cwd, base_tree, &other.tree, &theirs)?
            };
            let (a, b) = if me.run.id < other.run.id { (&me.run.id, &other.run.id) } else { (&other.run.id, &me.run.id) };
            if !conflicted.is_empty() {
                let lines = lines_for(&conflicted, mine_lines, Some(&their_lines), true);
                note(format!("same_lines:{a}:{b}"), "same_lines", a, Some(b), None, conflicted, lines);
            }
            if !same_file.is_empty() {
                let lines = lines_for(&same_file, mine_lines, Some(&their_lines), false);
                note(format!("same_file:{a}:{b}"), "same_file", a, Some(b), None, same_file, lines);
            }
            // Writes inside another agent's area, in both directions.
            let their_area = self.area_of(&other.run.id);
            let crossed_by_me: Vec<String> = mine.iter().filter(|p| their_area.iter().any(|ar| inside(p, ar))).cloned().collect();
            if !crossed_by_me.is_empty() {
                let lines = lines_for(&crossed_by_me, mine_lines, None, false);
                note(format!("area_crossed:{}:{}", me.run.id, other.run.id), "area_crossed", &me.run.id, Some(&other.run.id), None, crossed_by_me, lines);
            }
            if !crossed_by_them.is_empty() {
                let lines = lines_for(&crossed_by_them, &their_lines, None, false);
                note(format!("area_crossed:{}:{}", other.run.id, me.run.id), "area_crossed", &other.run.id, Some(&me.run.id), None, crossed_by_them, lines);
            }
        }
        // The target branch moved under this agent.
        let repo = Path::new(&me.task.repo_root);
        if let Some(target) = self.merge_target(repo, me.task.target_ref.as_deref()) {
            if let Some(tip) = git::rev_parse(repo, &target) {
                let ancestor = git::is_ancestor(cwd, &tip, &me.head);
                if !ancestor && tip != me.head {
                    if let Some(base) = git::merge_base(cwd, &me.head, &tip) {
                        if let (Some(base_tree), Some(tip_tree)) = (tree_of(cwd, &base), tree_of(cwd, &tip)) {
                            let conflicted = trial_merge(cwd, &base_tree, &me.tree, &tip_tree)?;
                            if !conflicted.is_empty() {
                                let mine: BTreeSet<String> = changed_between(cwd, &base_tree, &me.tree)?.into_iter().map(|(p, _)| p).collect();
                                let tip: BTreeSet<String> = changed_between(cwd, &base_tree, &tip_tree)?.into_iter().map(|(p, _)| p).collect();
                                let lines = lines_for(&conflicted, &changed_lines(cwd, &base_tree, &me.tree, &mine)?, Some(&changed_lines(cwd, &base_tree, &tip_tree, &tip)?), true);
                                note(format!("target_moved:{}:{target}", me.run.id), "target_moved", &me.run.id, None, Some(&target), conflicted, lines);
                            }
                        }
                    }
                }
            }
        }
        // A missing common base is not evidence that an overlap ended.
        others.retain(|peer| base_trees.contains_key(&peer.head));
        let report = self.record_conflicts(&me, &others, found)?;
        Ok(json!({"run_id": root.id, "compared_with": others.len(), "ms": started.elapsed().as_millis() as u64, "open": report["open"], "opened": report["opened"], "closed": report["closed"]}))
    }

    /// The base a run's changes are counted from: the task's start snapshot, else its head.
    fn task_base(&self, task: &Task, cwd: &Path) -> Option<String> {
        let snap = {
            let store = self.store.lock().unwrap();
            task.start_snapshot.as_deref().and_then(|id| store.snapshot(id).ok().flatten()).map(|s| s.commit_sha)
        };
        snap.or_else(|| git::head(cwd))
    }

    fn record_conflicts(&self, me: &Party, others: &[Party], mut found: BTreeMap<String, Finding>) -> Result<Value> {
        let now = crate::daemon::now();
        let title = |id: &str| -> String {
            if id == me.run.id {
                me.run.title.clone()
            } else {
                others.iter().find(|p| p.run.id == id).map(|p| p.run.title.clone()).unwrap_or_else(|| id.to_string())
            }
        };
        let mut opened = Vec::new();
        let mut closed = Vec::new();
        let mut events = Vec::new();
        {
            let store = self.store.lock().unwrap();
            let auto = store.overseer_level_auto();
            // A pair a later look at both worktrees already recorded keeps that record: this
            // scan read at least one of them before then.
            let stale: HashSet<&str> = {
                let mut views = self.coord.views.lock().unwrap();
                others.iter().filter(|other| {
                    let pair = if me.run.id < other.run.id { (me.run.id.clone(), other.run.id.clone()) }
                        else { (other.run.id.clone(), me.run.id.clone()) };
                    let view = me.seen.min(other.seen);
                    if views.get(&pair).is_some_and(|recorded| *recorded > view) {
                        return true;
                    }
                    views.insert(pair, view);
                    false
                }).map(|other| other.run.id.as_str()).collect()
            };
            // Only a fresh comparison can retire a decision or close an open conflict.
            let compared: HashSet<&str> = others.iter().map(|p| p.run.id.as_str())
                .filter(|id| !stale.contains(id)).collect();
            let mut open = HashMap::new();
            for prior in previous::Previous::for_run(&store.conn, &me.run.id)? {
                let previous::Previous { id, key, kind, run_a: a, run_b: b, .. } = &prior;
                let other = if a == &me.run.id { b.as_deref() } else { Some(a.as_str()) };
                if kind != "target_moved" && !other.is_some_and(|o| compared.contains(o)) {
                    continue;
                }
                if !prior.open {
                    let paths = found.get(key).map(|entry| entry.paths.as_slice()).unwrap_or_default();
                    if prior.covers(&store.conn, paths)? {
                        found.remove(key);
                    }
                    continue;
                }
                if found.contains_key(key) {
                    open.insert(prior.key, (prior.id, prior.paths));
                    continue;
                }
                store.conn.execute("UPDATE conflicts SET state='gone', closed_ms=?2, last_ms=?2 WHERE id=?1", rusqlite::params![id, now])?;
                closed.push(id.clone());
                for run in [Some(a.as_str()), b.as_deref()].into_iter().flatten() {
                    events.push((run.to_string(), "conflict_closed", json!({"id": id, "kind": kind, "state": "gone", "why": "the overlap is gone"})));
                }
            }
            for (key, Finding { kind, a, b, target, paths, lines }) in &found {
                let other = if a == &me.run.id { b.as_deref() } else { Some(a.as_str()) };
                if other.is_some_and(|other| stale.contains(other)) {
                    continue;
                }
                let paths_json = serde_json::to_string(paths)?;
                match open.remove(key) {
                    Some((id, old_paths)) => {
                        store.conn.execute("UPDATE conflicts SET paths=?2, lines=?3, last_ms=?4 WHERE id=?1", rusqlite::params![id, paths_json, lines.to_string(), now])?;
                        if old_paths != paths_json {
                            for run in [Some(a.as_str()), b.as_deref()].into_iter().flatten() {
                                events.push((run.to_string(), "conflict", json!({"id": id, "kind": kind, "state": "open", "changed": true, "paths": paths, "run_a": a, "run_b": b, "target": target, "title_a": title(a), "title_b": b.as_deref().map(title)})));
                            }
                        }
                    }
                    None => {
                        let id = format!("c-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
                        store.conn.execute(
                            "INSERT INTO conflicts(id, key, kind, repo, run_a, run_b, target, paths, first_ms, last_ms, state, lines) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, 'open', ?10)",
                            rusqlite::params![id, key, kind, me.task.repo_root, a, b, target, paths_json, now, lines.to_string()],
                        )?;
                        opened.push(id.clone());
                        for run in [Some(a.as_str()), b.as_deref()].into_iter().flatten() {
                            events.push((run.to_string(), "conflict", json!({"id": id, "kind": kind, "state": "open", "paths": paths, "run_a": a, "run_b": b, "target": target, "title_a": title(a), "title_b": b.as_deref().map(title), "needs_decision": needs_decision(kind, auto)})));
                        }
                    }
                }
            }
        }
        for (run, kind, payload) in events {
            let task = self.run(&run).ok().map(|r| r.task_id);
            self.emit(task.as_deref(), Some(&run), kind, "daemon", "exact", payload)?;
        }
        for id in opened.iter().chain(closed.iter()) { self.publish_conflict_card(id)?; }
        let open = self.open_conflicts_of(&me.run.id)?.len();
        Ok(json!({"open": open, "opened": opened, "closed": closed}))
    }

    /// Open conflicts naming a run, as the digest and the roster show them.
    pub fn open_conflicts_of(&self, run_id: &str) -> Result<Vec<Value>> {
        let store = self.store.lock().unwrap();
        let mut stmt = store.conn.prepare("SELECT id, kind, run_a, run_b, target, paths, first_ms, last_ms, lines FROM conflicts WHERE state='open' AND (run_a=?1 OR run_b=?1) ORDER BY first_ms")?;
        let rows = stmt.query_map([run_id], |r| {
            let a: String = r.get(2)?;
            let b: Option<String> = r.get(3)?;
            let other = if a == run_id { b.clone() } else { Some(a.clone()) };
            Ok(json!({"id": r.get::<_, String>(0)?, "kind": r.get::<_, String>(1)?, "run_a": a, "run_b": b, "other": other, "target": r.get::<_, Option<String>>(4)?, "paths": serde_json::from_str::<Value>(&r.get::<_, String>(5)?).unwrap_or(json!([])), "first_ms": r.get::<_, i64>(6)?, "last_ms": r.get::<_, i64>(7)?, "lines": serde_json::from_str::<Value>(&r.get::<_, String>(8)?).unwrap_or(json!({}))}))
        })?;
        let mut out: Vec<Value> = rows.collect::<rusqlite::Result<_>>()?;
        drop(stmt);
        let auto = store.overseer_level_auto();
        for c in &mut out {
            let other = c["other"].as_str().map(str::to_string);
            let title = other.as_deref().and_then(|o| store.run(o).ok().flatten()).map(|r| r.title).or_else(|| c["target"].as_str().map(|t| format!("branch {t}")));
            c["other_title"] = json!(title);
            c["needs_decision"] = json!(needs_decision(c["kind"].as_str().unwrap_or(""), auto));
        }
        Ok(out)
    }

    /// Every conflict, open first; closed ones from the last hour follow when asked.
    pub fn conflicts_list(&self, run_id: Option<&str>, include_closed: bool) -> Result<Value> {
        let conflicts = self.conflict_rows(run_id, include_closed, None)?;
        Ok(json!({"conflicts": conflicts}))
    }

    // Publishing one card must not rehydrate the entire conflict history.
    fn conflict_rows(&self, run_id: Option<&str>, include_closed: bool, id: Option<&str>) -> Result<Vec<Value>> {
        let store = self.store.lock().unwrap();
        let since = crate::daemon::now() - 3600 * 1000;
        let mut stmt = store.conn.prepare("SELECT id, kind, repo, run_a, run_b, target, paths, first_ms, last_ms, state, resolution, closed_ms, lines FROM conflicts WHERE (state='open' OR (?2 AND last_ms > ?3)) AND (?1 IS NULL OR run_a=?1 OR run_b=?1) AND (?4 IS NULL OR id=?4) ORDER BY state='open' DESC, first_ms")?;
        let rows = stmt.query_map(rusqlite::params![run_id, include_closed, since, id], |r| {
            Ok(json!({"id": r.get::<_, String>(0)?, "kind": r.get::<_, String>(1)?, "repo": r.get::<_, String>(2)?, "run_a": r.get::<_, String>(3)?, "run_b": r.get::<_, Option<String>>(4)?, "target": r.get::<_, Option<String>>(5)?,
                "paths": serde_json::from_str::<Value>(&r.get::<_, String>(6)?).unwrap_or(json!([])), "first_ms": r.get::<_, i64>(7)?, "last_ms": r.get::<_, i64>(8)?, "state": r.get::<_, String>(9)?,
                "resolution": r.get::<_, Option<String>>(10)?.and_then(|s| serde_json::from_str::<Value>(&s).ok()), "closed_ms": r.get::<_, Option<i64>>(11)?, "lines": serde_json::from_str::<Value>(&r.get::<_, String>(12)?).unwrap_or(json!({}))}))
        })?;
        let mut out: Vec<Value> = rows.collect::<rusqlite::Result<_>>()?;
        drop(stmt);
        let auto = store.overseer_level_auto();
        for c in &mut out {
            for side in ["run_a", "run_b"] {
                if let Some(id) = c[side].as_str() {
                    c[format!("title_{}", &side[4..])] = json!(store.run(id).ok().flatten().map(|r| r.title));
                }
            }
            c["needs_decision"] = json!(needs_decision(c["kind"].as_str().unwrap_or(""), auto));
        }
        Ok(out)
    }

    /// A conflict is one durable conversation card. Updating the row and re-emitting the same
    /// message lets every surface replace it instead of leaving an obsolete open card behind.
    pub(crate) fn publish_conflict_card(&self, id: &str) -> Result<()> {
        use rusqlite::OptionalExtension;
        // The scanner and Auto can publish the same card concurrently.
        let gate = self.work_unit_gate(&format!("conflict-card:{id}"));
        let _guard = gate.lock().unwrap();
        let mut rows = self.conflict_rows(None, true, Some(id))?;
        let conflict = rows.pop().ok_or_else(|| anyhow!("unknown conflict {id}"))?;
        let kind = conflict["kind"].as_str().unwrap_or("conflict");
        let a = conflict["title_a"].as_str().unwrap_or("an agent");
        let b = conflict["title_b"].as_str().or(conflict["target"].as_str()).unwrap_or("its target");
        let label = match kind { "same_lines" => "changed the same lines", "same_file" => "changed the same file", "area_crossed" => "crossed an assigned area", "target_moved" => "no longer merges into its target", _ => "conflict" };
        let places = conflict["paths"].as_array().cloned().unwrap_or_default().iter().map(|p| {
            let path = p.as_str().unwrap_or("");
            let nums = conflict["lines"][path].as_array().cloned().unwrap_or_default().iter().filter_map(Value::as_u64).map(|n| n.to_string()).collect::<Vec<_>>();
            if nums.is_empty() { path.to_string() } else { format!("{path}:{}", nums.join(",")) }
        }).collect::<Vec<_>>().join(", ");
        let state = conflict["state"].as_str().unwrap_or("open");
        let resolution = conflict["resolution"].clone();
        let text = if state == "resolved" && resolution["action"] == "sequence" && resolution["by"] == "overseer:auto" {
            let files = conflict["paths"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join(", ");
            format!("Auto sequenced {a} then {b} for conflicting edits in {files}.")
        } else if state == "resolved" {
            format!("Resolved: {a} and {b} — {}.", resolution["action"].as_str().unwrap_or("settled"))
        } else if state == "gone" {
            format!("Closed: the overlap between {a} and {b} is gone.")
        } else if state == "dismissed" {
            format!("Dismissed: {a} and {b} on {places}.")
        } else {
            format!("Conflict: {a} and {b} {label} in {places}.")
        };
        let card = json!({"kind": "conflict", "id": id, "conflict_kind": kind, "state": state, "run_a": conflict["run_a"], "run_b": conflict["run_b"], "title_a": conflict["title_a"], "title_b": conflict["title_b"], "target": conflict["target"], "paths": conflict["paths"], "lines": conflict["lines"], "needs_decision": conflict["needs_decision"], "actions": ["assign", "sequence", "share", "dismiss"], "default_keeper": conflict["run_a"], "resolution": resolution});
        let session = self.overseer_session()?;
        let sid = session["id"].as_str().unwrap_or_default().to_string();
        let old: Option<(i64, String, i64, String, Option<String>)> = {
            let store = self.store.lock().unwrap();
            store.conn.query_row("SELECT seq,id,ts,source,surface FROM overseer_messages WHERE session_id=?1 AND json_valid(card) AND json_extract(card,'$.kind')='conflict' AND json_extract(card,'$.id')=?2 ORDER BY seq DESC LIMIT 1", rusqlite::params![sid, id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).optional()?
        };
        if let Some((seq, message_id, ts, source, surface)) = old {
            let changed = self.store.lock().unwrap().conn.execute(
                "UPDATE overseer_messages SET text=?2,card=?3 WHERE id=?1 AND (text IS NOT ?2 OR card IS NOT ?3)",
                rusqlite::params![message_id, text, card.to_string()],
            )?;
            if changed == 0 { return Ok(()); }
            let message = json!({"seq": seq, "id": message_id, "ts": ts, "source": source, "surface": surface, "text": text, "card": card});
            let run_id = session["run_id"].as_str();
            self.emit(None, run_id, "overseer_message", "daemon", "exact", json!({"session": sid, "message": message}))?;
        } else {
            let advisory = session["level"] == "auto" && matches!(kind, "same_file" | "area_crossed");
            if state == "gone" || (advisory && state == "open") { return Ok(()); }
            self.append_session_message(&sid, "card", None, &text, Some(&card))?;
        }
        Ok(())
    }

    /// Only a failed trial merge can schedule Auto coordination. The two event copies
    /// share a decision, including when one agent finished before the event was handled.
    pub(crate) fn auto_settle_conflict(self: &Arc<Self>, id: &str) -> Result<bool> {
        let keeper = {
            use rusqlite::OptionalExtension;
            let store = self.store.lock().unwrap();
            if !store.overseer_level_auto() {
                return Ok(false);
            }
            store.conn.query_row(
                "SELECT run_a FROM conflicts WHERE id=?1 AND state='open' AND kind='same_lines' AND run_b IS NOT NULL",
                [id], |row| row.get::<_, String>(0),
            ).optional()?
        };
        if let Some(keeper) = keeper {
            self.conflict_resolve(id, "sequence", Some(&keeper), "overseer:auto")?;
        }
        Ok(true)
    }

    /// The owner (or Overseer) says this one is fine.
    pub fn conflict_dismiss(&self, id: &str, by: &str) -> Result<Value> {
        let now = crate::daemon::now();
        let (kind, a, b) = {
            let store = self.store.lock().unwrap();
            let row: (String, String, Option<String>, String) = store.conn.query_row("SELECT kind, run_a, run_b, state FROM conflicts WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(|_| anyhow!("unknown conflict {id}"))?;
            if row.3 != "open" {
                return Err(anyhow!("conflict {id} is already {}", row.3));
            }
            store.conn.execute("UPDATE conflicts SET state='dismissed', resolution=?2, closed_ms=?3, last_ms=?3 WHERE id=?1", rusqlite::params![id, json!({"action": "dismiss", "by": by}).to_string(), now])?;
            (row.0, row.1, row.2)
        };
        for run in [Some(a.as_str()), b.as_deref()].into_iter().flatten() {
            let task = self.run(run).ok().map(|r| r.task_id);
            self.emit(task.as_deref(), Some(run), "conflict_closed", by, "exact", json!({"id": id, "kind": kind, "state": "dismissed"}))?;
        }
        self.publish_conflict_card(id)?;
        Ok(json!({"id": id, "state": "dismissed"}))
    }

    /// Mark a run for the next scan (the events loop and the tests call this).
    pub fn conflicts_touch(&self, run_id: &str) {
        self.coord.dirty.lock().unwrap().insert(run_id.to_string());
        self.coord.notify.notify_one();
    }

    /// Whether an agent's worktree may have changed since the sweep last looked. It writes
    /// nothing: a tree capture would write (or re-timestamp) objects in the shared repository
    /// every sweep, and every tool watching that repository (VS Code's Git extension, the review)
    /// would refresh each time.
    fn needs_sweep(&self, run: &Run) -> bool {
        let Ok(ws) = self.workspace(&run.workspace_id) else { return false };
        if ws.removed_ms.is_some() || !Path::new(&ws.path).exists() {
            return false;
        }
        // Compared with what this agent's own last scan saw; only a scan records it.
        let Some(print) = worktree_fingerprint(Path::new(&ws.path)) else { return false };
        self.coord.fingerprints.lock().unwrap().get(&run.id) != Some(&print)
    }
}

/// The scan loop: agents whose events said they changed something are scanned after a short
/// settle; every active agent is checked on a slow sweep in case its harness reports nothing.
pub fn start(daemon: Arc<Daemon>) {
    let d = daemon.clone();
    tokio::spawn(async move {
        let mut live = d.events.subscribe();
        loop {
            match live.recv().await {
                Ok(e) => {
                    if let Some(run) = e.run_id.as_deref() {
                        if TRIGGERS.contains(&e.kind.as_str()) {
                            d.conflicts_touch(run);
                        }
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let runs = d.store.lock().unwrap().runs().unwrap_or_default();
                    for r in runs.iter().filter(|r| r.parent_run_id.is_none() && ACTIVE.contains(&r.status.as_str())) {
                        d.conflicts_touch(&r.id);
                    }
                }
                Err(_) => return,
            }
        }
    });
    tokio::spawn(async move {
        loop {
            let woke = tokio::time::timeout(SWEEP, daemon.coord.notify.notified()).await.is_ok();
            if woke {
                tokio::time::sleep(SETTLE).await;
            }
            let mut batch: Vec<String> = daemon.coord.dirty.lock().unwrap().drain().collect();
            if !woke {
                let runs = daemon.store.lock().unwrap().runs().unwrap_or_default();
                for r in runs.iter().filter(|r| r.parent_run_id.is_none() && ACTIVE.contains(&r.status.as_str())) {
                    if !batch.contains(&r.id) && daemon.needs_sweep(r) {
                        batch.push(r.id.clone());
                    }
                }
            }
            // Roots only, once each, and not again within the minimum gap.
            let mut roots: Vec<String> = Vec::new();
            for id in batch {
                if let Ok(root) = daemon.root_of(&id) {
                    let recent = daemon.coord.scanned.lock().unwrap().get(&root.id).map(|(at, _)| at.elapsed() < MIN_GAP).unwrap_or(false);
                    if !recent && !roots.contains(&root.id) {
                        roots.push(root.id);
                    }
                }
            }
            for root in roots {
                let d = daemon.clone();
                let result = tokio::task::spawn_blocking(move || d.scan_conflicts(&root, false)).await;
                if let Ok(Err(e)) = result {
                    crate::log(&format!("conflict scan failed: {e:#}"));
                }
            }
        }
    });
}
