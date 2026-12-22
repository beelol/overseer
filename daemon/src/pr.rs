//! Open a pull request from a run (AC-50). The daemon plans, commits, pushes the branch with the
//! owner's own Git sign-in and creates the pull request with their GitHub CLI (`workspace.pr_open`),
//! the one way the Mac, the phone and the TUI open one. It reads no token. Never automatic, and
//! nothing is merged.

use crate::daemon::{Daemon, ACTIVE};
use crate::git;
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::path::Path;

/// What Open PR says when the GitHub CLI is not installed, with the command that installs it.
pub const GH_MISSING: &str = "Install the GitHub CLI (gh) to open pull requests from Overseer.";
pub const GH_INSTALL: &str = "brew install gh";
/// What Open PR says when the GitHub CLI is installed but signed out.
pub const GH_SIGNED_OUT: &str = "GitHub CLI isn't signed in on this Mac. Run gh auth login in Terminal, then try again.";

fn gh_missing() -> crate::server::ProtoError {
    crate::server::ProtoError::new("gh_missing", GH_MISSING).with_data(json!({"install": GH_INSTALL}))
}

/// `owner/repo` from a GitHub remote URL (https, ssh or scp-like), or None for other hosts.
pub fn github_repo(url: &str) -> Option<(String, String)> {
    let rest = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("http://github.com/"))
        .or_else(|| url.strip_prefix("git@github.com:"))
        .or_else(|| url.strip_prefix("ssh://git@github.com/"))?;
    let rest = rest.trim_end_matches('/').trim_end_matches(".git");
    let mut parts = rest.splitn(2, '/');
    let owner = parts.next()?.to_string();
    let repo = parts.next()?.to_string();
    (!owner.is_empty() && !repo.is_empty() && !repo.contains('/')).then_some((owner, repo))
}

/// A remote's address without a user name or token written into it.
pub fn without_userinfo(url: &str) -> String {
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_once('/').map(|(a, p)| (a, format!("/{p}"))).unwrap_or((rest, String::new()));
            let host = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
            format!("{scheme}://{host}{path}")
        }
        None => url.to_string(),
    }
}

/// The local branch often contains the task title. Only reuse the branch of
/// a recorded PR on this same repository. Fresh publications get a neutral name.
fn publication_branch(workspace: &str, landing: &Value, owner: &str, repo: &str) -> String {
    let prefix = format!("https://github.com/{owner}/{repo}/pull/");
    if let (Some(url), Some(branch)) = (landing["url"].as_str(), landing["branch"].as_str()) {
        if landing["state"] == "pr" && url.starts_with(&prefix) {
            return branch.to_owned();
        }
    }
    let suffix = blake3::hash(workspace.as_bytes()).to_hex();
    format!("overseer/pr-{}", &suffix[..16])
}

/// Git can have a separate push URL or even several. Recheck after commit
/// hooks, immediately before pushing, using the repository the user reviewed.
fn push_destination(path: &Path, remote: &str, owner: &str, repo: &str) -> Result<String> {
    let destination = git::git(path, &["remote", "get-url", "--push", "--all", remote])
        .map_err(|_| anyhow!("Could not check the Git push destination. Check your remote."))?;
    if destination.lines().count() != 1 {
        bail!("Open PR needs a single Git push destination.");
    }
    let same_repo = github_repo(&destination)
        .is_some_and(|(name, project)| name == owner && project == repo);
    let local_fixture = crate::test_hooks::ENABLED && Path::new(&destination).is_absolute();
    if !same_repo && !local_fixture {
        bail!("The push destination differs from the pull request repository. Check your Git remote.");
    }
    Ok(destination)
}

/// A missing description stays empty. Reject oversize input before committing.
fn reviewed_text(params: &Value) -> Result<(&str, &str)> {
    let title = params["title"].as_str().unwrap_or_default().trim();
    let body = params["body"].as_str().unwrap_or_default();
    if title.is_empty() || title.chars().count() > 200 || title.contains(['\n', '\r', '\0']) {
        bail!("Give the pull request a single-line title of up to 200 characters.");
    }
    if body.chars().count() > 20_000 || body.contains('\0') {
        bail!("Use a pull request description of up to 20,000 characters without null characters.");
    }
    Ok((title, body))
}

impl Daemon {
    pub fn pr_plan(&self, workspace_id: &str) -> Result<Value> {
        let ws = self.workspace(workspace_id)?;
        let refuse = |reason: String| Ok(json!({"ok": false, "reason": reason}));
        if ws.kind != "worktree" {
            return refuse("This task works directly in the current checkout, so there is no separate branch to open a pull request from.".into());
        }
        if ws.removed_ms.is_some() {
            return refuse("This task's worktree was removed.".into());
        }
        let (runs, task) = {
            let store = self.store.lock().unwrap();
            let runs: Vec<_> = store.runs()?.into_iter().filter(|r| r.workspace_id == ws.id).collect();
            let task = store.tasks()?.into_iter().find(|t| t.workspace_id == ws.id).ok_or_else(|| anyhow!("no task for this workspace"))?;
            (runs, task)
        };
        if let Some(active) = runs.iter().find(|r| ACTIVE.contains(&r.status.as_str())) {
            return refuse(format!("The run is still {} — wait for it to finish or interrupt it before opening a pull request.", active.status.replace('_', " ")));
        }
        let path = Path::new(&ws.path);
        let local = ws
            .branch
            .as_deref()
            .ok_or_else(|| anyhow!("worktree has no branch"))?;
        if git::head_branch(path).as_deref() != Some(local) {
            return refuse(
                "The worktree is on another branch. Switch it back before publishing.".into(),
            );
        }
        let remotes: Vec<String> = git::git(path, &["remote"])?.lines().map(str::to_string).collect();
        let Some(remote) = remotes.iter().find(|r| *r == "origin").or(remotes.first()).cloned() else {
            // AC-232: the surfaces offer the local merge (or Publish to GitHub) instead, by `why`.
            return Ok(json!({"ok": false, "why": "no_remote", "reason": format!("The repository {} has no Git remote, so there is no pull request to open. Merge the work into its branch here instead, or publish the repository to GitHub first.", task.repo_root)}));
        };
        // The configured URL (not `get-url`, which applies insteadOf rewrites).
        let url = git::git(path, &["config", "--get", &format!("remote.{remote}.url")])?;
        let Some((owner, repo)) = github_repo(&url) else {
            return Ok(json!({"ok": false, "why": "not_github", "reason": format!("The remote {remote} ({}) is not on GitHub; Open PR only supports github.com remotes.", without_userinfo(&url))}));
        };
        let landing = crate::merge::landing(&self.store.lock().unwrap().conn, workspace_id);
        let branch = publication_branch(workspace_id, &landing, &owner, &repo);
        let destination = match push_destination(path, &remote, &owner, &repo) {
            Ok(value) => value,
            Err(error) => return refuse(error.to_string()),
        };
        let target = task.target_ref.clone().filter(|t| !t.is_empty() && !t.contains("..")).and_then(|t| {
            let local = git::git(Path::new(&task.repo_root), &["show-ref", "--verify", "--quiet", &format!("refs/heads/{t}")]).is_ok();
            local.then_some(t)
        }).or_else(|| git::default_branch(Path::new(&task.repo_root)).map(|d| {
            // A clone's default is the remote-tracking `origin/master`; GitHub wants the branch name.
            d.strip_prefix(&format!("{remote}/")).or_else(|| d.strip_prefix("origin/")).unwrap_or(&d).to_string()
        }))
          .or_else(|| git::head_branch(Path::new(&task.repo_root)))
          .ok_or_else(|| anyhow!("no target branch"))?;
        // What to compare against locally: the branch if it exists here, else its remote-tracking ref.
        let base_ref = if git::git(Path::new(&task.repo_root), &["show-ref", "--verify", "--quiet", &format!("refs/heads/{target}")]).is_ok() { target.clone() } else { format!("{remote}/{target}") };
        // A merge back that stopped on conflicts leaves the worktree mid-merge; committing that
        // would publish the conflict markers.
        let open = crate::merge::unresolved(path)?;
        if !open.is_empty() {
            return refuse(format!("Merging {target} into {local} is unfinished: {} still {} conflicts. Resolve them, or cancel the merge back, before opening a pull request.", open.join(", "), if open.len() == 1 { "has" } else { "have" }));
        }
        // Resolved but not finished is still the middle of a merge (AC-243): finish or cancel it first.
        if crate::merge::merging(path) {
            return refuse(format!("Merging {target} into {local} is still in progress in the worktree. Finish the merge, or cancel it, before opening a pull request."));
        }
        let changes = git::uncommitted_changes(path)?;
        let uncommitted: Vec<_> = changes.iter().map(|change| &change.path).collect();
        let snapshot = git::capture_trees(path, &crate::paths::data_dir().join("tmp"))?;
        let head = snapshot
            .head
            .ok_or_else(|| anyhow!("No commit on the worktree branch."))?;
        let tree = snapshot.worktree_tree;
        if snapshot.index_tree != tree && crate::merge::partially_staged(&git::status(path)?) {
            return refuse(crate::merge::PARTIAL_STAGE.into());
        }
        let base = git::merge_base(path, &head, &base_ref).ok_or_else(|| {
            anyhow!("Cannot compare this branch with {target}. Check the base branch.")
        })?;
        let log = git::git(path, &["log", "--format=%s", &format!("{base}..{head}")])?;
        let commits: Vec<_> = log.lines().collect();
        if uncommitted.is_empty() && commits.is_empty() {
            return refuse(format!(
                "Nothing to propose: {branch} has no changes that are not already on {target}."
            ));
        }

        let files = git::diff_trees(path, &base, &tree)?;
        if files.is_empty() {
            return refuse(format!("No files would change on {target}."));
        }
        let title = crate::commit_message::publication_title(path, &base_ref, &files);
        let can_ask = runs
            .iter()
            .any(|r| r.parent_run_id.is_none() && r.harness != "generic");
        // Bind approval to the destination, history and exact file contents, even after a delay.
        let inputs = (
            workspace_id,
            &remote,
            &url,
            &destination,
            &branch,
            &target,
            &base,
            &head,
            &snapshot.index_tree,
            &tree,
            &title,
        );
        let review = blake3::hash(&serde_json::to_vec(&inputs)?)
            .to_hex()
            .to_string();
        Ok(json!({
            "ok": true, "title": title, "can_ask": can_ask,
            "remote": remote, "owner": owner, "repo": repo, "branch": branch, "target": target, "base_ref": base_ref,
            "uncommitted": uncommitted, "changes": changes, "commits": commits, "files": files,
            "head": head, "tree": tree, "review": review,
        }))
    }

    /// Commits the worktree's uncommitted work to the run's branch; returns the head to push.
    pub fn pr_prepare(&self, workspace_id: &str, message: Option<&str>) -> Result<Value> {
        let plan = self.ready_pr_plan(workspace_id)?;
        self.prepare_plan(workspace_id, plan, message)
    }

    fn ready_pr_plan(&self, workspace_id: &str) -> Result<Value> {
        let plan = self.pr_plan(workspace_id)?;
        if plan["ok"] != true {
            bail!(
                "{}",
                plan["reason"]
                    .as_str()
                    .unwrap_or("cannot open a pull request")
            );
        }
        Ok(plan)
    }

    fn prepare_plan(
        &self,
        workspace_id: &str,
        plan: Value,
        message: Option<&str>,
    ) -> Result<Value> {
        let ws = self.workspace(workspace_id)?;
        let path = Path::new(&ws.path);
        let proposed = plan["title"].as_str().unwrap_or("Update the branch");
        let message = message
            .map(str::trim)
            .filter(|m| !m.is_empty())
            .unwrap_or(proposed);
        let committed = crate::merge::commit_worktree(path, message)?;
        let head = git::head(path).ok_or_else(|| anyhow!("no HEAD"))?;

        // A Git hook or concurrent editor can change a commit after the review.
        let tree = git::git(path, &["rev-parse", &format!("{head}^{{tree}}")])?;
        let previous = if committed {
            git::git(path, &["show", "-s", "--format=%P", &head])?
        } else {
            head.clone()
        };
        if plan["tree"] != tree || plan["head"] != previous {
            bail!("The branch changed after review. Check the local commit before opening the pull request again.");
        }
        let mut commits = plan["commits"].as_array().cloned().unwrap_or_default();
        if committed {
            let written = git::git(path, &["show", "-s", "--format=%B", &head])?;
            if written != message {
                bail!("The commit message changed after review. Check the local commit before publishing.");
            }
            let subject = git::git(path, &["show", "-s", "--format=%s", &head])?;
            commits.insert(0, Value::String(subject));
        }
        Ok(
            json!({"plan": plan, "committed": committed, "head": head, "files": plan["files"], "commits": commits}),
        )
    }

    /// Opens the pull request from the daemon (Gate N): commits, pushes the branch with the
    /// owner's own Git credentials and creates it with their GitHub CLI. The daemon starts `git`
    /// and `gh`; it reads no token, and none is sent to the phone that asked. Reuses an open
    /// pull request for the branch. Nothing is merged.
    pub fn pr_open(&self, workspace_id: &str, p: &Value) -> Result<Value> {
        // The owner's GitHub CLI must be installed and signed in before anything is committed or
        // pushed, each known by exit status alone, never by gh's words:
        // installed when the binary runs and `gh --version` exits 0; signed in when
        // `gh auth status` does. Each state is one plain sentence, never a raw error.
        let gh = std::env::var("OVERSEER_GH").unwrap_or_else(|_| "gh".into());
        let ws_path = self.workspace(workspace_id)?.path;
        let quiet = |args: &[&str]| std::process::Command::new(&gh).args(args).current_dir(&ws_path).env("GH_PROMPT_DISABLED", "1")
            .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
        if !quiet(&["--version"]) {
            return Err(gh_missing().into());
        }
        if !quiet(&["auth", "status", "--hostname", "github.com"]) {
            return Err(crate::server::ProtoError::new("mac_setup", GH_SIGNED_OUT).into());
        }
        let (title, body) = reviewed_text(p)?;
        let plan = self.ready_pr_plan(workspace_id)?;
        if plan["review"] != p["review"] {
            bail!("The files, staging, history or destination changed. Open the pull request again to review them.");
        }
        // Clients without a separate commit editor may have changed the
        // suggested title. Commit only the reviewed wording in that case.
        let message = p["message"]
            .as_str()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or(title);
        let prepared = self.prepare_plan(workspace_id, plan, Some(message))?;
        let plan = &prepared["plan"];
        let text = |k: &str| plan[k].as_str().unwrap_or_default().to_string();
        let ws = self.workspace(workspace_id)?;
        let (remote, branch, target, repo) = (
            text("remote"),
            text("branch"),
            text("target"),
            format!("{}/{}", text("owner"), text("repo")),
        );
        let head = prepared["head"]
            .as_str()
            .ok_or_else(|| anyhow!("no prepared commit"))?;
        let refspec = format!("{head}:refs/heads/{branch}");
        push_destination(Path::new(&ws.path), &remote, &text("owner"), &text("repo"))?;
        let push = std::process::Command::new("git")
            .args([
                "-C",
                &ws.path,
                "push",
                "--no-follow-tags",
                "--",
                &remote,
                &refspec,
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()?;
        if !push.status.success() {
            bail!("git push failed: {}", crate::redact::redact(String::from_utf8_lossy(&push.stderr).trim()));
        }
        let mut args = vec!["pr", "create", "--repo", &repo, "--head", &branch, "--base", &target, "--title", title, "--body", body];
        if p["draft"].as_bool() == Some(true) {
            args.push("--draft");
        }
        let created = std::process::Command::new(&gh).args(&args).current_dir(&ws.path).output().map_err(|_| gh_missing())?;
        let out = String::from_utf8_lossy(&created.stdout).to_string();
        let err = String::from_utf8_lossy(&created.stderr).to_string();
        let (url, reused) = if created.status.success() {
            (out.lines().rev().find(|l| l.starts_with("https://")).map(str::to_string), false)
        } else if err.contains("already exists") {
            (err.lines().chain(out.lines()).find_map(|l| l.split_whitespace().find(|w| w.starts_with("https://")).map(str::to_string)), true)
        } else {
            bail!("gh pr create failed: {}", crate::redact::redact(err.trim()));
        };
        let url = url.ok_or_else(|| anyhow!("gh did not report the pull request's address"))?;
        let number = url.rsplit('/').next().and_then(|n| n.parse::<i64>().ok()).unwrap_or(0);
        self.record_pr(workspace_id, &url, number, &branch)?;
        Ok(
            json!({"url": url, "number": number, "reused": reused, "branch": branch, "target": target, "repo": repo, "committed": prepared["committed"], "head": prepared["head"]}),
        )
    }

    /// Records the PR the extension created. No prompt or transcript is stored.
    pub fn pr_opened(&self, workspace_id: &str, url: &str, number: i64) -> Result<Value> {
        let ws = self.workspace(workspace_id)?;
        self.record_pr(
            workspace_id,
            url,
            number,
            ws.branch.as_deref().unwrap_or_default(),
        )
    }

    fn record_pr(&self, workspace_id: &str, url: &str, number: i64, branch: &str) -> Result<Value> {
        let ws = self.workspace(workspace_id)?;
        let (task_id, run_id) = {
            let store = self.store.lock().unwrap();
            let task = store
                .tasks()?
                .into_iter()
                .find(|t| t.workspace_id == ws.id)
                .map(|t| t.id);
            let run = store
                .runs()?
                .into_iter()
                .find(|r| r.workspace_id == ws.id && r.parent_run_id.is_none())
                .map(|r| r.id);
            (task, run)
        };
        if !url.starts_with("https://") && !url.starts_with("http://127.0.0.1") && !url.starts_with("http://localhost") {
            bail!("not a pull request URL");
        }
        crate::merge::set_landing(&self.store.lock().unwrap().conn, &ws.id, "pr", None, Some(branch), None, Some(url), &[])?;
        self.emit(task_id.as_deref(), run_id.as_deref(), "pull_request", "user", "exact", json!({"url": url, "number": number, "branch": branch}))?;
        if let Err(e) = self.recheck_open_proposals() { crate::log(&format!("open proposals not rechecked after a pull request: {e}")); }
        Ok(json!({"recorded": true}))
    }
}

#[cfg(test)]
mod tests {
    use super::github_repo;
    #[test]
    fn parses_github_remotes_only() {
        let ok = |u: &str| github_repo(u).map(|(o, r)| format!("{o}/{r}"));
        assert_eq!(ok("https://github.com/beelol/overseer.git").as_deref(), Some("beelol/overseer"));
        assert_eq!(ok("https://github.com/beelol/overseer").as_deref(), Some("beelol/overseer"));
        assert_eq!(ok("git@github.com:beelol/overseer.git").as_deref(), Some("beelol/overseer"));
        assert_eq!(ok("ssh://git@github.com/beelol/overseer.git").as_deref(), Some("beelol/overseer"));
        assert_eq!(ok("https://gitlab.com/a/b.git"), None);
        assert_eq!(ok("/tmp/bare.git"), None);
        assert_eq!(ok("https://github.com/only-owner"), None);
        use super::without_userinfo;
        assert_eq!(without_userinfo("https://user:ghp_secret@github.com/o/r.git"), "https://github.com/o/r.git");
        assert_eq!(without_userinfo("https://github.com/o/r.git"), "https://github.com/o/r.git");
        assert_eq!(without_userinfo("ssh://git@github.com/o/r.git"), "ssh://github.com/o/r.git");
        assert_eq!(without_userinfo("git@github.com:o/r.git"), "git@github.com:o/r.git");
        assert_eq!(without_userinfo("https://tok@example.com"), "https://example.com");
    }
}
