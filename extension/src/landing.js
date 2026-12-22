// Landing an agent's work (AC-232, AC-243): the Merge button on a finished agent's chat and review,
// one confirmation that lists the files (the untracked ones apart) with the commit message to edit
// and Squash / Merge commit / Rebase (G6, merge-dialog.js), Cancel for a merge that stopped
// on conflicts, and, for a repository with no GitHub remote, the local merge (or Publish to GitHub
// with a yes) instead of Open PR. Never a system alert for "no remote". What the work became comes
// from the daemon (`state.landings`), so every surface reads "Merged into main (commit)".
const vscode = require('vscode');
const path = require('path');
const Text = require('../media/landing-text.js');
const Plain = require('../media/plain-words.js');
const { center: noticeCenter } = require('./notice-center');

const ACTIVE = new Set(['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory']);
const HARNESS = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'the local model', antigravity: 'Antigravity', generic: 'the program' };

class Landing {
  /** deps: { pickAgent(arg, opts), hasWorktree(run), notice(runId, text), log(text), onMerged(runId), dialog: MergeDialog } */
  constructor(client, model, deps) {
    this.client = client; this.model = model; this.deps = deps;
    this.plans = new Map(); // workspace id -> { plan, key, at, loading }
    this.listeners = new Set();
    client.on?.('event', event => this.onEvent(event));
  }

  /**
   * A Reject in the review restores the base text in the worktree, so the files that would land
   * change while the agent's status does not: fetch the plan again at once (B6), so the chat's
   * "N files to land" agrees with the merge dialog.
   */
  onEvent(event) {
    if (event?.kind === 'review_reject' && event.run_id) this.refresh(event.run_id, { force: true });
  }

  onDidChange(fn) { this.listeners.add(fn); return { dispose: () => this.listeners.delete(fn) }; }

  root(runId) { const run = this.model.run(runId); return run && (this.model.rootRun(run) || run); }

  /** When a workspace's cached plan is out of date: its agent changed state, or its work landed. */
  key(run) {
    const turns = this.model.state?.turns?.[run.id] || [];
    return JSON.stringify([run.status, run.ended_ms, turns.length, this.model.state?.landings?.[run.workspace_id] || null]);
  }

  /**
   * Whether the agent's workstream has changes to propose, from the plan already read for it (no new
   * read): files that land, its worktree's uncommitted changes or commits its target does not have.
   * Unknown (no plan read since its last change) is no.
   */
  hasWork(runId) {
    const run = this.root(runId);
    const plan = run && this.currentPlan(run);
    return !!(plan?.ok && plan.files?.length);
  }

  currentPlan(run) {
    const ws = this.model.workspace(run.workspace_id);
    if (!ws || ws.removed_ms || ACTIVE.has(run.status)) return undefined;
    const entry = this.plans.get(ws.id);
    return entry?.key === this.key(run) ? entry.plan : undefined;
  }

  /** maxAge = 0 checks again but shares a pending read. Only force invalidates it. */
  async refresh(runId, { force = false, maxAge = 20000 } = {}) {
    const run = this.root(runId);
    const ws = run && this.model.workspace(run.workspace_id);
    if (!run || !ws || ws.kind !== 'worktree' || ws.removed_ms || ACTIVE.has(run.status) || !this.client.connected) return undefined;
    const key = this.key(run);
    const had = this.plans.get(ws.id);
    const same = had?.key === key;
    if (!force && same) {
      if (had.loading) return had.loading;
      if (maxAge > 0 && Date.now() - had.at < maxAge) return had.plan;
    }

    // A save, Reject or new turn can supersede an in-flight read of the same worktree.
    const entry = { key, plan: same ? had.plan : undefined };
    const publish = plan => {
      const current = this.plans.get(ws.id);
      if (current !== entry) return current?.loading || current?.plan;
      this.plans.set(ws.id, { plan, key, at: Date.now() });
      if (JSON.stringify(plan) !== JSON.stringify(entry.plan)) for (const fn of this.listeners) fn(run.id);
      return plan;
    };
    entry.loading = this.client.request('workspace.merge_plan', { workspace_id: ws.id }).then(publish, error => {
      this.deps.log?.('merge plan: ' + error.message);
      return publish(undefined);
    });
    this.plans.set(ws.id, entry);
    return entry.loading;
  }

  /**
   * What a finished agent's chat, review and menus offer, from the cached plan (fetched when out of
   * date). merged / conflicts / pr come from the daemon's state; canMerge from the plan.
   */
  summary(runId) {
    const run = this.root(runId);
    if (!run) return undefined;
    const ws = this.model.workspace(run.workspace_id);
    const landing = this.model.state?.landings?.[run.workspace_id] || null;
    const active = ACTIVE.has(run.status);
    this.refresh(run.id);
    const plan = this.currentPlan(run);
    const midMerge = !!plan && (plan.state === 'resolving' || plan.state === 'resolved');
    return {
      runId: run.id, worktree: ws?.kind === 'worktree', removed: !!ws?.removed_ms, active,
      landing, text: Text.text(landing), merged: landing?.state === 'merged',
      conflicts: !active && (midMerge || landing?.state === 'conflicts') ? (plan?.conflicts?.length ? plan.conflicts : landing?.files || []) : null,
      canMerge: !active && !!plan?.ok, target: plan?.target || landing?.target || 'main',
      files: plan?.ok ? (plan.files || []).length : 0,
      github: !!plan?.remote?.github, remote: plan?.remote ? plan.remote.name : plan ? null : undefined,
      why: plan && !plan.ok ? Plain.plain(plan.reason, 300) : '',
    };
  }

  async plan(wsId) {
    const plan = await this.client.request('workspace.merge_plan', { workspace_id: wsId });
    return plan;
  }

  say(runId, text) { this.deps.notice?.(runId, text); this.deps.log?.(`landing ${runId}: ${text}`); }

  /** The Merge button (and Merge Back in the palette): one confirmation listing the files, then the merge. */
  async merge(arg) {
    if (!vscode.workspace.isTrusted) throw new Error('Overseer only controls agents in a trusted workspace.');
    const picked = this.model.run(await this.deps.pickAgent(arg, { title: 'Merge which agent?', fits: r => this.deps.hasWorktree(r) && !ACTIVE.has(r.status), none: 'No finished agent has a worktree to merge.' }));
    if (!picked) return undefined;
    const run = this.root(picked.id);
    const wsId = run.workspace_id;
    let plan = await this.plan(wsId);
    if (!plan.ok) {
      const landed = Text.text(plan.landing);
      this.say(run.id, plan.landing?.state === 'merged' ? `${landed}. Nothing new to merge.` : `Nothing to merge: ${Plain.plain(plan.reason, 300)}`);
      // Its chat is not on screen (Merge from the list): the window's line says it.
      if (!this.deps.chatShows?.(run.id)) noticeCenter.say(plan.landing?.state === 'merged' ? `“${run.title}” is already ${landed.replace(/^M/, 'm')}.` : `Nothing to merge in “${run.title}”: ${Plain.plain(plan.reason, 300)}`);
      return undefined;
    }
    // A merge that stopped on conflicts: finish it once the files are resolved.
    if (plan.state === 'resolving' || plan.state === 'resolved') {
      const res = await this.client.request('workspace.merge_resolved', { workspace_id: wsId });
      if (res.state !== 'ready') {
        this.say(run.id, `Conflict markers remain in ${res.remaining.join(', ')}. Resolve them (or ask the agent), then press Finish merge again, or cancel the merge.`);
        await this.refresh(run.id, { force: true });
        return undefined;
      }
      plan = await this.plan(wsId);
    }
    if (plan.blockers.length) {
      // Answers a click: a card in the agent's chat (and the window's line when that is not on screen).
      noticeCenter.problem(run.id, `Cannot merge into ${plan.target} yet`, plan.blockers.map(b => Plain.plain(b, 300).replace(/\.?$/, '.')).join(' '));
      return undefined;
    }
    const label = Text.mergeLabel(plan.target);
    const files = plan.files || [], untracked = plan.untracked || [];
    const agent = HARNESS[run.harness] || run.harness;
    // G6: the commit message (proposed in the repository's style, editable) and how it lands.
    const proposed = await this.client.request('workspace.merge_message', { workspace_id: wsId }).catch(error => { this.deps.log?.('merge message: ' + error.message); return null; });
    const answer = await this.deps.dialog.ask({
      mode: 'merge', title: `${label}: “${run.title}”?`, confirm: label, target: plan.target, repoName: path.basename(plan.repo),
      intro: `${files.length} file${files.length === 1 ? '' : 's'} land${files.length === 1 ? 's' : ''} on ${plan.target} in ${path.basename(plan.repo)}:`,
      files, untracked, strategies: true, strategy: plan.strategy || proposed?.strategy || 'squash',
      message: proposed?.message || '', source: proposed?.source || 'files', canAsk: !!(plan.can_ask && proposed?.can_ask), agent,
      notes: [`Git's hooks run. If ${plan.target} changed the same lines, ${agent} is asked to combine them, and you can cancel the merge from its chat.`, 'The worktree is kept until you clean it up.'],
      workspaceId: wsId, runId: run.id,
    });
    if (!answer) return undefined;
    const how = { strategy: answer.strategy, message: answer.message };
    if (plan.state === 'idle') {
      const prep = await this.client.request('workspace.merge_prepare', { workspace_id: wsId, handoff: true, ...how });
      await this.model.refresh();
      if (prep.state === 'conflicts') {
        const how = prep.handoff?.sent ? `${HARNESS[run.harness] || 'The agent'} was asked to combine them; press Finish merge when it is done` : 'Resolve them in the worktree, then press Finish merge';
        this.say(run.id, `The merge stopped: ${plan.target} changed the same lines in ${prep.files.join(', ')}. ${how}, or Cancel merge.`);
        await this.refresh(run.id, { force: true });
        return prep;
      }
    }
    const done = await this.client.request('workspace.merge_complete', { workspace_id: wsId, ...how });
    await this.model.refresh();
    await this.refresh(run.id, { force: true });
    const text = `Merged into ${done.target} (${Text.short(done.commit)})`;
    // R12: no note above the reply box. The chat already says it twice, as history (the merge
    // line) and as the merge bar with Clean up; a third "Merged into main" said nothing new.
    this.deps.log?.(`landing ${run.id}: ${text}. The worktree is kept until you clean it up.`);
    this.deps.onMerged?.(run.id);
    if (!this.deps.chatShows?.(run.id)) noticeCenter.say(`${text}: “${run.title}”. Its chat offers Clean up.`);
    return done;
  }

  /** Cancel merge: the worktree goes back to how it was before the merge (AC-243). */
  async cancel(runId) {
    if (!vscode.workspace.isTrusted) throw new Error('Overseer only controls agents in a trusted workspace.');
    const run = this.root(runId);
    if (!run) return undefined;
    const res = await this.client.request('workspace.merge_abort', { workspace_id: run.workspace_id });
    await this.model.refresh();
    await this.refresh(run.id, { force: true });
    this.say(run.id, res.was_merging ? `Merge cancelled. The worktree is as it was before the merge${res.uncommitted ? ', its changes uncommitted again' : ''}.` : 'No merge was in progress.');
    return res;
  }

  /**
   * A repository with no GitHub remote (AC-232): offered the local merge, or Publish to GitHub with
   * a yes, in the window (a quick pick), never a system alert.
   */
  async offerLocal(runId, reason) {
    const run = this.root(runId);
    if (!run) return undefined;
    const plan = await this.plan(run.workspace_id).catch(() => undefined);
    const target = plan?.target || 'main';
    const noRemote = !plan?.remote;
    const items = [
      { label: `$(git-merge) ${Text.mergeLabel(target)}`, detail: `Merge the agent's work into ${target} in this repository, on this Mac. Nothing is pushed.`, act: 'merge' },
      ...(noRemote ? [{ label: '$(github) Publish to GitHub…', detail: 'Create a GitHub repository for it first; you are asked before anything is created.', act: 'publish' }] : []),
    ];
    const title = noRemote ? 'This repository has no GitHub remote, so there is no pull request to open' : `No pull request: ${Plain.plain(reason || 'the remote is not on GitHub', 200)}`;
    const pick = await vscode.window.showQuickPick(items, { title, placeHolder: 'Choose what to do with the agent\'s work' });
    if (pick?.act === 'merge') return this.merge(run.id);
    if (pick?.act === 'publish') return this.publish(run.id);
    return undefined;
  }

  /** Publish to GitHub, only after a yes: VS Code's own Publish to GitHub (it asks private or public). */
  async publish(runId) {
    if (!vscode.workspace.isTrusted) throw new Error('Overseer only controls agents in a trusted workspace.');
    const run = this.root(runId);
    const task = run && this.model.task(run.task_id);
    if (!task) return undefined;
    const yes = await vscode.window.showQuickPick([
      { label: '$(github) Yes, publish to GitHub', detail: `Creates a GitHub repository for ${path.basename(task.repo_root)} with VS Code's GitHub sign-in and pushes it. VS Code asks whether it is private or public.`, yes: true },
      { label: 'No', detail: 'Nothing is created or pushed.' },
    ], { title: `Publish ${path.basename(task.repo_root)} to GitHub?` });
    if (!yes?.yes) return undefined;
    await vscode.commands.executeCommand('github.publish', vscode.Uri.file(task.repo_root));
    await this.refresh(run.id, { force: true });
    return true;
  }
}

module.exports = { Landing };
