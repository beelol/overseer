// Voice pack (AC-327): the one voice Audio Mode speaks with. Not a mod: mods stack, a voice pack is
// a single choice, the built-in Overseer pack or one local pack folder. The
// daemon reads and checks every pack; each pack describes itself (its label, description and voice)
// and no pack but the built-in one is named here. A folder's path goes to the daemon, never back to
// the page.
const vscode = require('vscode');
const { page, localRoots } = require('./webview-html');

const MUTATIONS = new Set(['select', 'add', 'preview', 'remove', 'macVoice']);

class VoicePackPanel {
  constructor({ context, client, log }) {
    Object.assign(this, { context, client, log }); this.disposed = false;
    this.onConnected = () => this.soon();
    this.onDisconnected = () => { this.data = undefined; this.error = 'Disconnected. Reconnect to read the voice packs.'; this.push(); };
    client.on('connected', this.onConnected); client.on('disconnected', this.onDisconnected);
    context.subscriptions.push(this);
  }
  soon() { if (!this.panel || this.disposed) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.refresh().catch(e => this.fail(e)), 120); }
  fail(e) { this.error = e.message; this.log?.('voice pack: ' + e.message); this.push(); }
  async open() {
    const create = viewColumn => {
      const panel = vscode.window.createWebviewPanel('overseer.voicePack', 'Voice Pack', this.windows ? { viewColumn, preserveFocus: false } : viewColumn ?? vscode.ViewColumn.Active,
        { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri), retainContextWhenHidden: true });
      this.panel = panel; panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
      const owner = this.windows ? require('./standalone').standalonePresentationOwner(this.context) : '';
      panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'Voice Pack', css: ['voice-pack.css'], js: ['voice-pack.js'],
        bodyAttrs: owner ? `data-standalone-owner='${owner}' data-tool='voice-pack'` : `data-tool='voice-pack'`,
        body: '<main id="voice-pack" aria-busy="true"><h1>Voice pack</h1><p role="status">Reading the voice packs…</p></main>' });
      panel.onDidDispose(() => { if (this.panel === panel) { this.panel = undefined; clearTimeout(this.timer); } });
      panel.webview.onDidReceiveMessage(m => this.handle(m).catch(e => { this.fail(e); this.refresh().then(() => this.fail(e)).catch(() => {}); }));
      return panel;
    };
    // Standalone: a window of its own, like Mods; never a slot of the main window.
    if (this.windows) await this.windows.openTool('voice-pack', 'Voice Pack', column => this.panel || create(column));
    else if (this.panel) this.panel.reveal(); else create();
    await this.refresh().catch(e => this.fail(e));
  }
  async refresh() {
    if (this.disposed || !this.panel) return;
    if (!this.client.connected) { this.onDisconnected(); return; }
    const [list, audio] = await Promise.all([this.client.request('audio.voice_pack.list', {}), this.client.request('audio.get', {}).catch(() => ({}))]);
    this.data = { ...list, audioOn: !!audio.enabled }; this.error = undefined; this.push();
  }
  push() { this.panel?.webview.postMessage({ type: 'voicePack', data: this.data, error: this.error, connected: this.client.connected }); }
  async confirm(title, detail, label) { return await vscode.window.showWarningMessage(title, { modal: true, detail }, label) === label; }
  pack(id) { return (this.data?.packs || []).find(p => p.id === id); }
  async handle(m = {}) {
    if (m.action === 'ready' || m.action === 'refresh') return this.refresh();
    if (!MUTATIONS.has(m.action)) return;
    if (!this.client.connected) throw new Error('Reconnect before changing the voice pack.');
    if (m.action === 'select') {
      await this.client.request('audio.voice_pack.select', { id: String(m.id) });
    } else if (m.action === 'add') {
      const chosen = await vscode.window.showOpenDialog({ title: 'Add a voice pack folder', canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Add voice pack' });
      const path = chosen?.[0]?.fsPath; if (!path) return this.push();
      // The daemon checks the pack's lines; the folder is read where it is, as it is, every time.
      await this.client.request('audio.voice_pack.add', { path, confirm: true });
    } else if (m.action === 'preview') {
      await this.client.request('audio.voice_pack.preview', { id: String(m.id), key: String(m.key) }); return this.push();
    } else if (m.action === 'macVoice') {
      // A pack that speaks says its lines in one of this Mac's installed voices.
      const p = this.pack(String(m.id)), voices = await this.client.request('audio.voices', {});
      const chosen = await vscode.window.showQuickPick([{ label: "This Mac's default voice", voice: '' }, ...voices.map(v => ({ label: v.name, description: v.locale, voice: v.name }))],
        { title: `The Mac voice ${p?.label || 'this pack'} speaks in`, matchOnDescription: true });
      if (!chosen) return this.push();
      await this.client.request('audio.set', { voice: chosen.voice });
    } else if (m.action === 'remove') {
      const id = String(m.id), p = this.pack(id);
      if (!await this.confirm(`Remove ${p?.label || id}?`, `Overseer forgets this pack. Its folder is left as it is.${p?.selected ? ' Audio Mode goes back to the Overseer pack.' : ''}`, 'Remove')) return this.push();
      await this.client.request('audio.voice_pack.remove', { id, confirm: true });
    }
    return this.refresh();
  }
  dispose() { this.disposed = true; clearTimeout(this.timer); this.client.off('connected', this.onConnected); this.client.off('disconnected', this.onDisconnected); this.panel?.dispose(); this.panel = undefined; }
}
module.exports = { VoicePackPanel };
