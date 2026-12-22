// The merge and pull-request confirmation (standalone audit G6). It lists exactly the files that
// land, as the modal it replaces did, and adds what Claude Code's own flow has: the commit message
// in an editable field (proposed by the daemon from the agent's summary and the files, in the
// repository's style; never the prompt) and, for a merge, how it lands: Squash, Merge commit or
// Rebase, remembered per repository by the daemon. "Ask <agent> to write it" sends the agent one
// short turn, only on that click. Closing the tab, Escape or Cancel changes nothing.
const vscode = require('vscode');
const { page, localRoots } = require('./webview-html');

const ACTIVE = new Set(['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory']);

class MergeDialog {
  /** deps: { context, client, model, log } */
  constructor({ context, client, model, log }) {
    Object.assign(this, { context, client, model, log });
    this.panel = undefined; this.finish = undefined;
  }

  /**
   * Resolves the confirmed strategy and message, plus title and body for a PR, or undefined.
   * spec: { mode: 'merge'|'pr', title, confirm, intro, files, untracked, notes, message, source,
   *         strategy, strategies (bool), messageLabel, showMessage, canAsk, agent, workspaceId, runId, target }
   */
  async ask(spec) {
    this.close();
    // The page opens as a group beside the agent; closing it handed its width to one neighbour
    // and left the chat column at a fraction of its size. The layout before comes back after.
    const before = await vscode.commands.executeCommand('vscode.getEditorLayout').then(l => l, () => undefined);
    return this.show(spec).finally(() => this.restoreLayout(before));
  }

  async restoreLayout(before) {
    if (!before) return;
    const leaves = l => (l?.groups || []).reduce((n, g) => n + (g.groups ? leaves(g) : 1), 0);
    // The panel's group closes asynchronously after dispose.
    for (let i = 0; i < 20; i++) {
      const now = await vscode.commands.executeCommand('vscode.getEditorLayout').then(l => l, () => undefined);
      if (now && leaves(now) === leaves(before)) {
        if (JSON.stringify(now) !== JSON.stringify(before)) await vscode.commands.executeCommand('vscode.setEditorLayout', before).then(() => {}, error => this.log?.('merge page layout: ' + error.message));
        return;
      }
      await new Promise(r => setTimeout(r, 50));
    }
  }

  show(spec) {
    // Beside the agent, never in its place: the Agent view does not keep its page while hidden,
    // so replacing it made it load again when this page closed (PR #502's follow-up).
    const column = vscode.ViewColumn.Beside;
    const panel = vscode.window.createWebviewPanel('overseer.merge', spec.confirm || 'Merge', { viewColumn: column, preserveFocus: false }, { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri), retainContextWhenHidden: true });
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    panel.webview.html = page(panel.webview, this.context.extensionUri, { title: spec.confirm || 'Merge', css: ['merge-dialog.css'], js: ['merge-dialog.js'], body: '<main id="merge-dialog" aria-busy="true"></main>' });
    this.panel = panel;
    return new Promise(resolve => {
      let done = false;
      // What the commit-message ask waits on: ended with the dialog.
      const waits = new Set();
      const end = answer => { if (done) return; done = true; for (const stop of [...waits]) stop(); this.finish = undefined; resolve(answer); if (this.panel === panel) { this.panel = undefined; panel.dispose(); } };
      this.finish = end;
      panel.onDidDispose(() => { if (this.panel === panel) this.panel = undefined; end(undefined); });
      panel.webview.onDidReceiveMessage(async m => {
        if (m?.type === 'ready') panel.webview.postMessage({ type: 'spec', spec });
        else if (m?.type === 'cancel') end(undefined);
        else if (m?.type === 'confirm') {
          const message = String(m.message || '').replace(/\r\n/g, '\n').trim();
          // No commit to make (an Open PR with nothing uncommitted) has no message to ask for.
          if (!message && spec.showMessage !== false) return;
          const strategy = ['squash', 'merge', 'rebase'].includes(m.strategy) ? m.strategy : undefined;
          if (spec.mode === 'pr') {
            const title = String(m.title || '').trim();
            if (!title || typeof m.body !== 'string') return;
            end({ message, strategy, title, body: m.body });
          } else end({ message, strategy });
        } else if (m?.type === 'ask') {
          try {
            const written = await this.askAgent(spec, { closed: () => done, waits });
            if (!done) panel.webview.postMessage({ type: 'asked', message: written?.message || '', source: written?.source || 'agent' });
          } catch (error) {
            this.log?.('merge message: ' + error.message);
            if (!done) panel.webview.postMessage({ type: 'asked', error: require('../media/plain-words.js').failure(error, 'The agent did not write a message. Edit the proposed one instead.') });
          }
        }
      });
    });
  }

  /** One short turn to the agent; waits for it to finish, then reads its reply. Nothing once the dialog closed. */
  async askAgent(spec, { closed = () => false, waits } = {}) {
    const asked = await this.client.request('workspace.merge_message_ask', { workspace_id: spec.workspaceId });
    const runId = asked.run_id || spec.runId;

    await this.pause(500, waits);
    if (closed()) return undefined;
    await this.model.refresh?.();

    const answered = await this.turnOver(runId, 180000, waits);
    if (closed()) return undefined;
    if (!answered) throw new Error('The agent did not answer within three minutes. Edit the proposed message instead.');

    const reply = await this.client.request('workspace.merge_message', { workspace_id: spec.workspaceId, after_seq: asked.after_seq });
    if (reply.source !== 'agent') throw new Error('The agent did not reply with a message. The proposed one is kept.');
    return reply;
  }

  /** Waits `ms`, or until the dialog closes. */
  pause(ms, waits) {
    return new Promise(resolve => {
      const stop = () => { clearTimeout(timer); waits?.delete(stop); resolve(); };
      const timer = setTimeout(stop, ms);
      waits?.add(stop);
    });
  }

  /** True once the agent's turn is over (its status event reloads the model); false after `ms` or when the dialog closes. */
  turnOver(runId, ms, waits) {
    const over = () => { const run = this.model.run?.(runId); return !!run && !ACTIVE.has(run.status); };
    if (over()) return Promise.resolve(true);

    return new Promise(resolve => {
      let subscription, timer;
      const finish = value => { subscription?.dispose?.(); clearTimeout(timer); waits?.delete(stop); resolve(value); };
      const stop = () => finish(false);

      subscription = this.model.onDidChange?.(() => { if (over()) finish(true); });
      timer = setTimeout(stop, ms);
      waits?.add(stop);
    });
  }

  close() { if (this.finish) this.finish(undefined); }
  dispose() { this.close(); }
}

module.exports = { MergeDialog };
