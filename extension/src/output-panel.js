// Run panel: one agent's chat in its own editor tab (the dashboard shows the same chat inline).
// Streams the run's history and live events, sends follow-ups, stops it and answers permission
// requests. Messages only ever target this panel's run id.
const vscode = require('vscode');
const { RunFeed, runMessage } = require('./run-feed');
const { handleRunMessage, changesFetcher } = require('./run-actions');
const { page, localRoots } = require('./webview-html');
const Plain = require('../media/plain-words.js');

// What the chat of an agent whose folder was deleted may still do: read, and Remove agent.
const READS = new Set(['ready', 'ownerInput', 'raw', 'copy', 'openExternal', 'openEdit', 'removeAgent']);

class OutputPanels {
  constructor(context, client, model) {
    this.context = context; this.client = client; this.model = model;
    this.panels = new Map();
    this.chatStates = new Map(Object.entries(context.workspaceState?.get('overseer.agentChat', {}) || {}));
    this.changes = changesFetcher(client);
    model.onDidChange(() => { for (const [runId, entry] of this.panels) this.pushRun(runId, entry, { changed: true }); });
    client.on('event', event => {
      if (!['file_activity', 'turn_done', 'status'].includes(event.kind)) return;
      for (const [runId, entry] of this.panels) if (entry.feed.roots.get(runId)?.has(event.run_id)) this.pushChanges(runId, entry);
    });
  }

  /** `changed`: after a model change, sent only when this agent's own message differs. */
  pushRun(runId, entry, { changed = false } = {}) {
    const msg = runMessage(this.model, runId, this.steering);
    if (!msg) return;
    entry.feed.refreshDescendants();
    // The Agent view keeps its own title when it shows the chat of an agent whose folder was deleted.
    if (!entry.keepsTitle) entry.panel.title = msg.run.title.slice(0, 40) || 'Agent';

    const text = JSON.stringify(msg);
    if (changed && text === entry.sentRun) return;
    entry.sentRun = text;
    entry.panel.webview.postMessage({ type: 'run', ...msg });
  }

  /** A line under an agent's chat (what a merge did, or why it could not). */
  notice(runId, text) { this.panels.get(runId)?.panel.webview.postMessage({ type: 'notice', message: text, info: true }); }

  async pushChanges(runId, entry, force) {
    const run = this.model.run(runId);
    if (!run || run.parent_run_id) return;
    const changes = await this.changes(run.workspace_id, { force });
    if (changes) entry.panel.webview.postMessage({ type: 'changes', runId, changes });
  }

  async show(runId, { preserveFocus = true, viewColumn } = {}) {
    const column = viewColumn || this.column?.();
    const entry = this.panels.get(runId);
    if (entry) { entry.panel.reveal(column, preserveFocus); return; }
    const panel = vscode.window.createWebviewPanel('overseer.output', 'Agent', { viewColumn: column || vscode.ViewColumn.Beside, preserveFocus }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: localRoots(this.context.extensionUri) });
    await this.attach(runId, panel);
  }

  /** The same chat stream/actions inside an Agent surface, with no second editor. */
  chatState(runId) { return this.chatStates.get(runId); }
  async rememberChat(runId, state) {
    if (!this.model.run(runId) || state?.runId !== runId) return;
    const recovery = (Array.isArray(state.recovery) ? state.recovery : [])
      .filter(d => d?.runId === runId && typeof d.text === 'string' && d.text.trim())
      .map(({ text, profile, draftFor }) => ({ runId, text,
        ...(typeof profile === 'string' ? { profile } : {}),
        ...(typeof draftFor === 'string' ? { draftFor } : {}) }));
    this.chatStates.delete(runId);
    this.chatStates.set(runId, { runId, draft: String(state.draft || ''), view: state.view === 'log' ? 'log' : 'conv',
      ...(recovery.length ? { recovery } : {}),
      ...(state.draft && typeof state.draftProfile === 'string' ? { draftProfile: state.draftProfile } : {}),
      ...(state.draft && typeof state.draftFor === 'string' ? { draftFor: state.draftFor } : {}),
      scrollTop: Number.isFinite(state.scrollTop) ? Math.max(0, state.scrollTop) : 0, stick: state.stick !== false });
    // Bound disposable view preferences; an unsent draft is work, never an eviction candidate.
    for (const [id, value] of this.chatStates) {
      if (this.chatStates.size <= 300) break;
      if (!value.draft && !value.recovery?.length) this.chatStates.delete(id);
    }
    await this.context.workspaceState?.update('overseer.agentChat', Object.fromEntries(this.chatStates));
  }

  bindEmbedded(runId, post) {
    let closed = false;
    const send = message => { if (!closed) post(message); };
    const feed = new RunFeed(this.client, this.model, send, { thread: true });
    let sentRun;
    const push = ({ changed = false } = {}) => {
      const msg = runMessage(this.model, runId, this.steering);
      if (!msg) return;
      feed.refreshDescendants();

      const text = JSON.stringify(msg);
      if (changed && text === sentRun) return;
      sentRun = text;
      send({ type: 'run', ...msg });
    };
    const changes = async force => {
      const run = this.model.run(runId);
      if (!run || run.parent_run_id) return;
      const value = await this.changes(run.workspace_id, { force });
      if (value) send({ type: 'changes', runId, changes: value });
    };
    const subscription = this.model.onDidChange(() => push({ changed: true }));
    const listener = event => { if (['file_activity', 'turn_done', 'status'].includes(event.kind) && feed.roots.get(runId)?.has(event.run_id)) changes().catch(() => {}); };
    this.client.on('event', listener);
    return {
      receive: async message => {
        if (closed) return;
        if (message?.type === 'ready') { push(); await feed.set([]); await feed.set([runId]); await changes(true); return; }
        if (this.onMessage && await this.onMessage(runId, message, send)) return;
        if (this.transform) message = this.transform(runId, message);
        return handleRunMessage(this, runId, message, send);
      },
      dispose: () => { closed = true; feed.dispose(); subscription?.dispose(); this.client.off('event', listener); },
    };
  }

  /** The agent's chat in `panel`, read-only when its folder was deleted. The entry's dispose() takes the chat out again. */
  async attach(runId, panel, { folderDeleted = false } = {}) {
    const feed = new RunFeed(this.client, this.model, m => panel.webview.postMessage(m), { thread: true });
    const entry = { panel, feed, keepsTitle: folderDeleted, folderDeleted };
    this.panels.set(runId, entry);
    // A panel view (Talk to Overseer) has no tab icon.
    if (!('onDidChangeVisibility' in panel)) panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    const messages = panel.webview.onDidReceiveMessage(message => this.receive(runId, message).catch(error => { this.client.log?.('agent chat: ' + error.message); return panel.webview.postMessage({ type: 'notice', message: Plain.failure(error) }); }));
    const closed = panel.onDidDispose(() => entry.dispose());
    entry.dispose = () => { feed.dispose(); messages?.dispose?.(); closed?.dispose?.(); if (this.panels.get(runId) === entry) this.panels.delete(runId); };
    panel.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'Agent', chat: true, js: ['run-panel.js'], css: ['run-panel.css'],
      body: '<main id="app"></main>', bodyAttrs: `data-run-id="${runId.replace(/[^A-Za-z0-9_-]/g, '')}"${folderDeleted ? ' data-folder-deleted="1"' : ''}` });
    return entry;
  }

  async receive(runId, message) {
    if (message?.type === 'ownerInput') { this.onOwnerInput?.(message.at); return; }
    if (this.panels.get(runId)?.folderDeleted && !READS.has(message?.type)) { this.client.log?.(`agent chat: ${message?.type} refused, the agent's folder was deleted`); return; }
    // Hooks for Talk to Overseer (AC-107): a proposal answered in its chat, and its messages wrapped with the agents' state.
    const reply = m => this.panels.get(runId)?.panel.webview.postMessage(m);
    if (this.onMessage && await this.onMessage(runId, message, reply)) return;
    if (this.transform) message = this.transform(runId, message);
    if (message?.type === 'ready') {
      const entry = this.panels.get(runId); if (!entry) return;
      this.pushRun(runId, entry);
      await entry.feed.set([runId]);
      this.pushChanges(runId, entry, true);
      return;
    }
    await handleRunMessage(this, runId, message, reply);
  }

  /** Opens an agent's chat as an editor for an overseer-chat: URI (an agent dropped from the side bar, AC-71). */
  chatEditorProvider() {
    return {
      openCustomDocument: uri => ({ uri, dispose() {} }),
      resolveCustomEditor: async (document, panel) => {
        const runId = document.uri.path.split('/').filter(Boolean)[0] || '';
        await this.client.waitConnected(20000).catch(() => {});
        if (!this.model.run(runId)) await this.model.refresh();
        // AC-104: dropped on the agent grid, the agent becomes a tile instead of a chat editor.
        if (this.model.run(runId) && this.intercept && await this.intercept(runId, panel, document.uri)) return;
        if (!this.model.run(runId)) { panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'Agent unavailable', body: '<div class="empty-state"><span class="codicon codicon-debug-disconnect"></span><div>This agent is no longer in Overseer.</div></div>' }); return; }
        await this.attach(runId, panel);
      },
    };
  }

  /** Restores run panels after a window reload or VS Code restart (webview state holds the run id). */
  async deserializeWebviewPanel(panel, state) {
    const runId = state && typeof state.runId === 'string' ? state.runId : undefined;
    try {
      await this.client.waitConnected(20000);
      await this.model.refresh();
    } catch { /* explained below */ }
    const run = runId && this.model.run(runId);
    if (!run || this.panels.has(runId)) {
      if (run) { panel.dispose(); return; }
      panel.webview.options = { enableScripts: false, localResourceRoots: localRoots(this.context.extensionUri) };
      panel.title = 'Agent unavailable';
      panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'Agent unavailable',
        body: `<div class="empty-state"><span class="codicon codicon-debug-disconnect"></span><div>${this.client.connected ? 'This agent is no longer in Overseer.' : 'Overseer is reconnecting. Reopen the agent from the Agents list.'}</div></div>` });
      return;
    }
    await this.attach(runId, panel);
  }
}

module.exports = { OutputPanels };
