// Standalone only The
// selected Agent's own Chat (the Chat tab of its Agent view) in a window of its own, beside Overseer's
// chat and the Agent view's Follow. One view, the same renderer and channel as the Chat tab: while it
// is out, the Chat tab shows that and does not render the conversation a second time. It follows the
// selected Agent; Send back returns it to the Chat tab. The native window (role 'agentchat') is the
// coordinator's, like every other piece, so it remembers its display and size.
const vscode = require('vscode');
const { page, localRoots } = require('./webview-html');
const { standalonePresentationOwner } = require('./standalone');
const Plain = require('../media/plain-words.js');
const VIEW_TYPE = 'overseer.agentChat';

class AgentChatWindow {
  constructor({ context, outputs, model, log = () => {} }) {
    Object.assign(this, { context, outputs, model, log });
    this.runId = context.workspaceState.get('overseer.standalone.windows.chat');
    this.identityReady = false;
    context.subscriptions.push(this, vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      // Code OSS restores the popped-out window with its view after a restart: the same Agent, in place.
      // Serializers run during activation, before the daemon's state is loaded: wait for it, or every
      // restored Agent chat window was closed as if its Agent were gone.
      deserializeWebviewPanel: async panel => {
        this.restoring = (this.restoring || 0) + 1;
        try {
          await this.loaded();
          if (this.panel || !this.runId || !this.model.run(this.runId)) { panel.dispose(); return; }
          this.attach(panel, this.runId);
        } finally { this.restoring--; }
      },
    }));
  }
  /** The daemon's state has been read once (bounded: a daemon that never answers leaves it unloaded). */
  loaded(ms = 20000) {
    if (this.model.loaded || !this.model.onDidChange) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); subscription.dispose(); resolve(); };
      const timer = setTimeout(done, ms), subscription = this.model.onDidChange(() => { if (this.model.loaded) done(); });
    });
  }
  title(runId = this.runId) { return `Agent chat: ${this.model.run(runId)?.title || 'Agent'}`; }
  /** Opens the view for this Agent (not yet in its own window: the coordinator moves it). */
  open(runId, { viewColumn = vscode.ViewColumn.Beside } = {}) {
    if (this.panel) { this.show(runId); return this.panel; }
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, this.title(runId), { viewColumn, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: localRoots(this.context.extensionUri) });
    this.attach(panel, runId);
    return panel;
  }
  attach(panel, runId) {
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    panel.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    const subscriptions = [
      panel.webview.onDidReceiveMessage(message => this.receive(panel, message).catch(error => {
        this.log?.('agent chat: ' + error.message);
        if (this.isCurrent(panel, message)) return panel.webview.postMessage({ type: 'agentChatData', runId: this.runId, pageId: this.pageId, message: { type: 'notice', message: Plain.failure(error) } });
      })),
      panel.onDidChangeViewState(event => { if (!event.webviewPanel.visible) this.identityReady = false; }),
    ];
    panel.onDidDispose(() => {
      subscriptions.forEach(s => s.dispose()); this.channel?.dispose(); this.channel = undefined;
      if (this.panel !== panel) return;
      this.panel = undefined; this.identityReady = false;
      this.onClosed?.();
    });
    this.show(runId);
  }
  /** The window shows this Agent's chat: a fresh page and channel, so nothing of the previous Agent stays. */
  show(runId) {
    const panel = this.panel; if (!panel || !runId) return;
    if (this.runId === runId && this.channel) return;
    this.channel?.dispose(); this.channel = undefined; this.identityReady = false;
    this.runId = runId; this.context.workspaceState.update('overseer.standalone.windows.chat', runId).then(undefined, () => {});
    this.pageId = (this.pageId || 0) + 1;
    panel.title = this.title(runId);
    const owner = standalonePresentationOwner(this.context);
    panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'Overseer Agent chat', chat: true,
      js: ['agent-chat.js', 'agent-chat-window.js'], css: ['run-panel.css'], body: '<main id="app"></main>',
      bodyAttrs: `data-standalone-owner="${owner}" data-agent-chat-window="1" data-run-id="${escapeAttribute(runId)}" data-chat-page="${this.pageId}" data-agent-chat-state="${escapeAttribute(JSON.stringify(this.outputs.chatState?.(runId) || {}))}"` });
  }
  // A page can still post its final draft or a click after the window has switched A → B → A.
  isCurrent(panel, message) {
    return this.panel === panel && message?.runId === this.runId && message?.pageId === this.pageId;
  }
  async receive(panel, message) {
    if (!this.isCurrent(panel, message)) return;
    const { runId, pageId } = this;
    if (message.type === 'ready') {
      this.channel?.dispose();
      const channel = this.channel = this.outputs.bindEmbedded(runId, value => { if (this.channel === channel && this.panel === panel) panel.webview.postMessage({ type: 'agentChatData', runId, pageId, message: value }).then(undefined, () => {}); });
      this.identityReady = true; this.onNativeIdentityReady?.();
      return;
    }
    if (message.type === 'ownerInput') { this.outputs.onOwnerInput?.(message.at); return; }
    if (message.type === 'overseerWindow') { await vscode.commands.executeCommand('overseer.windows.sendBack', 'agentchat'); return; }
    if (message.type === 'agentChatAction') { await this.channel?.receive(message.message); return; }
    if (message.type === 'agentChatState' && message.state?.runId === runId) await this.outputs.rememberChat?.(runId, message.state);
  }
  dispose() { this.channel?.dispose(); }
}
function escapeAttribute(value) { return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
module.exports = { AgentChatWindow, VIEW_TYPE };
