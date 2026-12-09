// Open a pull request from a run (AC-50) with the owner's own sign-ins: the daemon commits the
// worktree, pushes the branch with the owner's Git credentials and runs their GitHub CLI
// (`workspace.pr_open`), the one way the Mac, the phone and the TUI open pull requests. Overseer
// reads no token. Never automatic, and nothing is merged.
const vscode = require('vscode');
const Plain = require('../media/plain-words.js');
const path = require('path');

class PullRequests {
  constructor(client, model, log) { this.client = client; this.model = model; this.log = log; }

  /** Quick pick of finished top-level runs in worktrees, newest first. */
  async pick() {
    const runs = this.model.state.runs.filter(r => !r.parent_run_id && this.model.workspace(r.workspace_id)?.kind === 'worktree' && !this.model.workspace(r.workspace_id)?.removed_ms)
      .sort((a, b) => b.created_ms - a.created_ms);
    if (!runs.length) { vscode.window.showInformationMessage('No agent to open a pull request from.', { modal: true, detail: 'Open PR works on an agent in its own worktree, and there are none yet. Start an agent in a new worktree first.' }); return undefined; }
    const choice = await vscode.window.showQuickPick(runs.map(r => {
      const task = this.model.task(r.task_id), ws = this.model.workspace(r.workspace_id);
      return { label: task?.title || r.title, description: `${path.basename(task?.repo_root || '')} · ${ws.branch}`, detail: `${Plain.harness(r.harness)}${r.model ? ' · ' + r.model : ''} · ${Plain.plain(r.status)}`, run: r };
    }), { title: 'Open a pull request for which run?', matchOnDescription: true });
    return choice?.run;
  }

  async open(runId) {
    if (!vscode.workspace.isTrusted) throw new Error('Opening pull requests requires a trusted workspace.');
    // From the Command Palette with no run selected: ask which run, never do nothing silently.
    const picked = this.model.run(runId) || await this.pick();
    if (!picked) return;
    const run = this.model.rootRun(picked);
    const plan = await this.client.request('workspace.pr_plan', { workspace_id: run.workspace_id });
    this.log(`open PR for ${run.id}: ${plan.ok ? `${plan.owner}/${plan.repo} ${plan.branch} → ${plan.target}` : plan.reason}`);
    // Dialogs, not toasts: this answers a click, and VS Code's Do Not Disturb hides warning and info toasts.
    // AC-232: no GitHub remote is not an error: the local merge (or Publish to GitHub) is offered
    // in the window instead, never as a system alert.
    if (!plan.ok && ['no_remote', 'not_github'].includes(plan.why) && this.landing) return this.landing.offerLocal(run.id, plan.reason);
    if (!plan.ok) { vscode.window.showWarningMessage('Open PR is unavailable.', { modal: true, detail: Plain.plain(plan.reason, 300) }); return; }
    // G6: the commit Open PR makes carries the owner's message (proposed in the repository's style,
    // editable), never "Overseer: <prompt>"; its subject is the pull request's title.
    const commits = plan.changes.length > 0;
    const proposed = commits ? await this.client.request('workspace.merge_message', { workspace_id: run.workspace_id }).catch(error => { this.log('PR message: ' + error.message); return null; }) : null;
    const agent = Plain.harness(run.harness);
    const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const answer = await this.dialog.ask({
      mode: 'pr', title: `Open a pull request for ${plan.branch}?`, confirm: 'Open PR', target: plan.target,
      intro: `${plan.owner}/${plan.repo}: ${plan.branch} → ${plan.target}. ${commits ? `Commits ${count(plan.changes.length, 'uncommitted file', 'uncommitted files')} to ${plan.branch} first:` : `${count(plan.commits.length, 'commit', 'commits')} on ${plan.branch}.`}`,
      // Each file as git's own status codes it (A new, M modified, D deleted, R renamed).
      files: commits ? plan.changes.map(c => ({ status: c.status, path: c.old_path ? `${c.old_path} → ${c.path}` : c.path })) : [], strategies: false, showMessage: commits,
      messageLabel: 'Commit message (its first line is the pull request\'s title)',
      message: proposed?.message || '', source: proposed?.source || 'files', canAsk: !!proposed?.can_ask, agent,
      notes: [`Pushes ${plan.branch} to ${plan.remote} with your Git sign-in and opens the pull request with your GitHub CLI (gh). Nothing is merged.`],
      workspaceId: run.workspace_id, runId: run.id,
    });
    if (!answer) return;
    const message = commits ? answer.message : undefined;
    const title = message ? message.split('\n')[0].trim() : plan.title;
    // The progress ends before any answer is shown, whatever the outcome: a dialog never sits
    // under a status that still says the pull request is being opened.
    let pr, failure;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Opening a pull request on ${plan.owner}/${plan.repo}…` }, async () => {
      try {
        pr = await this.client.request('workspace.pr_open', { workspace_id: run.workspace_id, title, ...(message ? { message } : {}) });
      } catch (error) { failure = error; }
    });
    if (failure) {
      // The GitHub CLI not installed, or signed out, on this Mac (the daemon's typed codes): one
      // plain sentence in a dialog (not a toast), and for a missing one the command that installs it.
      if (failure.code === 'gh_missing') {
        const install = String(failure.data?.install || 'brew install gh');
        this.log('open PR: ' + failure.message);
        vscode.window.showWarningMessage(failure.message, { modal: true, detail: install }, 'Copy Command').then(choice => { if (choice) vscode.env.clipboard.writeText(install); });
        return undefined;
      }
      if (failure.code !== 'mac_setup') throw failure;
      this.log('open PR: ' + failure.message);
      vscode.window.showWarningMessage(failure.message, { modal: true });
      return undefined;
    }
    this.log(`pull request ${pr.url}${pr.reused ? ' (already open)' : ''}`);
    vscode.window.showInformationMessage(`Pull request #${pr.number} is open.`, { modal: true, detail: `${pr.url}\n\nNothing was merged.` }, 'Open on GitHub').then(choice => { if (choice) vscode.env.openExternal(vscode.Uri.parse(pr.url)); });
    return pr;
  }
}

module.exports = { PullRequests };
