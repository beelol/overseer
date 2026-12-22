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
    // An older daemon fills a blank description with the user's private prompt.
    if (!plan.review) throw new Error('Update the Overseer daemon before publishing a pull request.');
    const hasCommit = plan.changes.length > 0;
    const count = plan.changes.length;
    const files = plan.files.map(file => ({
      status: file.status,
      path: file.old_path ? `${file.old_path} → ${file.path}` : file.path,
    }));
    const answer = await this.dialog.ask({
      mode: 'pr', title: 'Review pull request', confirm: 'Open PR', target: plan.target,
      intro: `${plan.owner}/${plan.repo} · ${plan.branch} → ${plan.target}`,
      files, commits: plan.commits, strategies: false, showMessage: hasCommit, prTitle: plan.title,
      messageLabel: `Commit message for ${count} uncommitted ${count === 1 ? 'file' : 'files'}`,
      message: hasCommit ? plan.title : '', source: 'files', canAsk: hasCommit && plan.can_ask, agent: Plain.harness(run.harness),
      notes: [`Pushes the branch to ${plan.remote} with your Git sign-in and opens the pull request with your GitHub CLI (gh). Nothing is merged.`],
      workspaceId: run.workspace_id, runId: run.id,
    });
    if (!answer) return;
    const { title, body, message } = answer;
    // The progress ends before any answer is shown, whatever the outcome: a dialog never sits
    // under a status that still says the pull request is being opened.
    let pr, failure;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Opening a pull request on ${plan.owner}/${plan.repo}…` }, async () => {
      try {
        pr = await this.client.request('workspace.pr_open', { workspace_id: run.workspace_id, review: plan.review, title, body, ...(hasCommit ? { message } : {}) });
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
    const actions = ['Open on GitHub'];
    if (pr.reused) actions.push('Copy Draft');
    const notice = pr.reused ? 'The branch was pushed. GitHub kept the existing title and description. ' : '';
    const detail = `${pr.url}\n\n${notice}Nothing was merged.`;
    vscode.window.showInformationMessage(`Pull request #${pr.number} is open.`, { modal: true, detail }, ...actions).then(choice => {
      if (choice === 'Open on GitHub') vscode.env.openExternal(vscode.Uri.parse(pr.url));
      if (choice === 'Copy Draft') vscode.env.clipboard.writeText([title, body].filter(Boolean).join('\n\n'));
    });
    return pr;
  }
}

module.exports = { PullRequests };
