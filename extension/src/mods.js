// The daemon owns the library, revision and every turn snapshot. The panel only asks.
const vscode = require('vscode');
const T = require('./mods-text');
const { accountLabel } = require('./views');
const { page, localRoots } = require('./webview-html');
const SG = require('../media/skill-groups');
const MUTATIONS = new Set(['preview', 'local', 'github', 'install', 'bind', 'unbind', 'remove', 'compareCreate', 'compareAdvance', 'compareCancel', 'installAndEnable', 'skillVersionAdd', 'skillVersionRemove']);
const REFRESH = new Set(['mods_changed', 'mods_applied', 'turn_started', 'turn_ended', 'status']);
class ModsPanel {
  constructor({ context, client, model, log, openColumn }) {
    Object.assign(this, { context, client, model, log, openColumn }); this.story = []; this.disposed = false;
    this.onConnected = () => { this.preview = undefined; this.soon(); };
    this.onDisconnected = () => { this.sequence = (this.sequence || 0) + 1; this.preview = undefined; this.data = undefined; this.applied = undefined; this.error = 'Disconnected. Reconnect to read current daemon state.'; this.push(); };
    this.onEvent = ev => { if (REFRESH.has(ev.kind)) { if (ev.kind.startsWith('mods_')) { this.story = [...this.story, ev].slice(-30); } this.soon(); } };
    client.on('connected', this.onConnected); client.on('disconnected', this.onDisconnected); client.on('event', this.onEvent);
    context.subscriptions.push(this);
    if (model.onDidChange) context.subscriptions.push(model.onDidChange(() => { if (this.panel) this.push(); }));
    if (vscode.workspace.onDidGrantWorkspaceTrust) context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(() => this.push()));
  }
  soon() { if (!this.panel || this.disposed) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.refresh().catch(e => this.fail(e)), 120); }
  fail(e) { this.sequence = (this.sequence || 0) + 1; clearTimeout(this.timer); this.error = e.message; this.log?.('mods: ' + e.message); this.push(); }
  async open({ runId } = {}) {
    this.runId = runId || undefined;
    if (!this.panel) {
      // Standalone: Mods is always its own native window (system buttons; closing it is the way out),
      // never a slot of the main window. Elsewhere it opens in the inspection column.
      const column = this.windows ? undefined : await this.openColumn?.();
      if (!this.windows && this.openColumn && (!Number.isInteger(column) || column < 1)) throw Error('The inspection area is unavailable. Your conversation stays in place.');
      // Another request may finish arranging the same workspace first.
      if (this.panel) { this.panel.reveal(); await this.refresh().catch(e => this.fail(e)); return; }
      const create = viewColumn => {
        const panel = vscode.window.createWebviewPanel('overseer.mods', 'Mods', this.windows ? { viewColumn, preserveFocus: false } : viewColumn ?? vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri), retainContextWhenHidden: true });
        this.panel = panel; panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
        const owner = this.windows ? require('./standalone').standalonePresentationOwner(this.context) : '';
        panel.webview.html = page(panel.webview, this.context.extensionUri, { title: 'Mods', css: ['mods-panel.css'], js: ['skill-groups.js', 'mods-panel.js'], bodyAttrs: owner ? `data-standalone-owner='${owner}' data-tool='mods'` : '', body: '<main id="mods" aria-busy="true"><h1>Mods</h1><p role="status">Reading the daemon library…</p></main>' });
        panel.onDidDispose(() => { if (this.panel === panel) { this.panel = undefined; this.preview = undefined; clearTimeout(this.timer); } });
        panel.webview.onDidReceiveMessage(m => this.handle(m).catch(async e => { this.fail(e); if (/revision|changed/i.test(e.message)) { await this.refresh().catch(() => {}); this.fail(e); } }));
        return panel;
      };
      if (this.windows) await this.windows.openTool('mods', 'Mods', create); else create(column);
    } else if (this.windows) await this.windows.openTool('mods', 'Mods', () => this.panel);
    else this.panel.reveal();
    await this.refresh().catch(e => this.fail(e));
    // AC-329: opening Mods also asks whether a GitHub mod's ref names a newer commit (shown, never applied).
    if (this.client.connected) Promise.resolve().then(() => this.client.request('mods.list', { check_updates: true })).then(() => this.refresh()).catch(() => {});
  }
  async refresh() {
    if (this.disposed) return;
    if (!this.client.connected) { this.onDisconnected(); return; }
    const runId = this.runId, seq = this.sequence = (this.sequence || 0) + 1;
    const data = await this.client.request('mods.list', {});
    let comparisons = await this.client.request('mods.compare.list', {});
    for (const experiment of comparisons.experiments || []) if (['planned','running'].includes(experiment.state)) {
      await this.client.request('mods.compare.advance', { experiment_id:experiment.id });
    }
    if ((comparisons.experiments || []).some(experiment => ['planned','running'].includes(experiment.state))) {
      comparisons = await this.client.request('mods.compare.list', {});
    }
    // Compare skills: the skills one tool finds, and the chosen skill's versions.
    const skills = await this.client.request('mods.skills.list', { harness: this.skillTool || 'claude' }).catch(() => ({ pieces: [] }));
    const group = this.skillName ? await this.client.request('mods.skills.versions.get', { skill: this.skillName }).catch(() => undefined) : undefined;
    const applied = runId ? await this.client.request('mods.why', { run_id: runId }) : undefined;
    if (seq !== this.sequence || runId !== this.runId || !this.client.connected) return;
    this.data = data; this.comparisons = comparisons.experiments || []; this.skillPieces = skills.pieces || []; this.skillNote = skills.versions_note; this.skillGroup = group; this.applied = applied; this.error = undefined; this.push();
    // Replay a bounded page on open/reconnect; the daemon remains the story authority.
    try { const history = await this.client.request('events.list', { limit: 1000 }); if (seq === this.sequence) { const merged = new Map([...((history.events || []).filter(e => ['mods_changed', 'mods_applied'].includes(e.kind))), ...this.story].map(e => [e.seq || e.id, e])); this.story = [...merged.values()].slice(-30); this.push(); } } catch { /* Older daemon: current state still works. */ }
  }
  push() {
    this.panel?.webview.postMessage({ type: 'mods', data: this.data, library: T.library(this.data), builtins: T.builtins(this.data, { profile: id => { const p = (this.model.all?.profiles || []).find(p => p.id === id); return p && accountLabel(p); }, run: id => (this.model.all?.runs || []).find(r => r.id === id)?.title }), catalog: T.library({ ...this.data, installed: this.data?.available_bundled || [] }), applied: T.applied(this.applied), preview: this.preview, error: this.error,
      connected: this.client.connected, trusted: vscode.workspace.isTrusted, runId: this.runId,
      runs: (this.model.all?.runs || []).map(r => ({ id: r.id, title: r.title || 'Untitled agent' })),
      repositories: [...new Set((this.model.all?.workspaces || []).map(w => w.common_dir).filter(Boolean))],
      compareRepositories: [...new Set((this.model.all?.workspaces || []).map(w => w.repo_root || w.common_dir).filter(Boolean))],
      profiles: (this.model.all?.profiles || []).map(p => ({ id:p.id, name:p.name, harness:p.harness, account:p.account?.short || p.account?.label || '' })),
      comparisons: this.comparisons || [],
      skillTool: this.skillTool || 'claude', skillPieces: this.skillPieces || [], skillNote: this.skillNote, skillGroup: this.skillGroup,
      repoKey: this.applied?.context?.repo_key, story: this.story, qualification: T.qualification(this.data) });
  }
  revision(m) { if (!this.data || m.revision !== this.data.revision) throw new Error('Mods changed. Refresh and review the current bindings before trying again.'); return m.revision; }
  version(fp) { const v = [...(this.data?.installed || []), ...(this.data?.builtin || [])].find(v => v.fingerprint === fp); if (!v) throw new Error('That pinned version is no longer installed. Refresh the library.'); return v; }
  /** Stored bindings plus each built-in's effective ones (its defaults included). */
  bindings() { return [...(this.data?.bindings || []), ...(this.data?.builtin || []).flatMap(v => v.bindings || [])]; }
  /** A path the daemon listed on a built-in card; nothing else can be opened from the page. */
  async openPath(m) {
    const listed = (this.data?.builtin || []).flatMap(v => v.builtin?.folders || []).flatMap(f => [{ path: f.folder, folder: true }, ...(f.paths || [])]);
    const found = listed.find(p => p.path === m.path);
    if (!found) throw new Error('That path is not one of the listed settings files. Refresh the Mods list.');
    const uri = vscode.Uri.file(found.path);
    try { await vscode.workspace.fs.stat(uri); } catch { vscode.window.showInformationMessage(`${found.path} does not exist yet. The harness reads it once you create it.`); return; }
    if (found.folder) await vscode.commands.executeCommand('revealFileInOS', uri);
    else await this.files.show(uri);
  }
  /** A skill's results folder, only as the daemon listed it. */
  async openEvals(m) {
    if (!this.skillGroup?.results || this.skillGroup.skill !== m.skill) throw new Error('That skill is no longer open. Refresh Mods.');
    const uri = vscode.Uri.file(this.skillGroup.results);
    try { await vscode.workspace.fs.stat(uri); } catch { vscode.window.showInformationMessage('No results yet. The folder appears when an agent first uses the skill.'); return; }
    await vscode.commands.executeCommand('revealFileInOS', uri);
  }
  /** Versions chosen as .md files: each file's text is one version. */
  async addVersions(skill) {
    const picked = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { Markdown: ['md'] }, openLabel: 'Add versions' });
    for (const uri of picked || []) {
      const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
      const label = require('path').basename(uri.fsPath).replace(/\.md$/i, '');
      try { await this.client.request('mods.skills.versions.add', { skill, text, label }); } catch (e) { throw new Error(SG.plainError(e)); }
    }
  }
  async confirm(title, detail, label) { return await vscode.window.showWarningMessage(title, { modal: true, detail }, label) === label; }
  async handle(m = {}) {
    if (MUTATIONS.has(m.action) && !vscode.workspace.isTrusted) throw new Error('Managing Mods requires a trusted workspace. This view is read-only.');
    if (m.action === 'ready' || m.action === 'refresh') return this.refresh();
    if (m.action === 'inspect') { this.runId = m.runId || undefined; return this.refresh(); }
    if (m.action === 'openRun') { if (!m.runId) return; await vscode.commands.executeCommand('overseer.selectRun', String(m.runId)); return; }
    if (m.action === 'openPath') return this.openPath(m);
    if (m.action === 'openEvals') return this.openEvals(m);
    if (m.action === 'skillTool') { this.skillTool = SG.TOOLS.some(t => t[0] === m.harness) ? m.harness : 'claude'; this.skillName = undefined; return this.refresh(); }
    if (m.action === 'skillGroupOpen') { this.skillName = String(m.skill || '') || undefined; return this.refresh(); }
    if (m.action === 'link') { const u = T.safeUrl(m.url); if (!u) throw new Error('Only HTTP and HTTPS source links can be opened.'); return vscode.env.openExternal(vscode.Uri.parse(u)); }
    if (!MUTATIONS.has(m.action)) return;
    if (!this.client.connected) throw new Error('Reconnect before managing Mods.');
    if (m.action === 'local') {
      const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Preview text mod' });
      if (!chosen?.[0]) return this.push(); return this.handle({ action: 'preview', source: chosen[0].fsPath, operation: m.operation === 'update' ? 'update' : 'install' });
    }
    if (m.action === 'github') {
      // A pasted GitHub source: the exact commit its tag or commit names is pinned at preview.
      const source = await vscode.window.showInputBox({ title: 'Install a mod from GitHub', prompt: 'github.com/owner/repo@tag (or @commit; a folder goes before @)', placeHolder: 'github.com/owner/repo@v1.0.0', ignoreFocusOut: true, validateInput: v => /^(https?:\/\/)?github\.com\/[^\s@]+@[^\s@]+$/.test(v.trim()) ? undefined : 'Paste github.com/owner/repo@tag' });
      if (!source) return this.push();
      this.preview = await this.client.request('mods.preview', { source: source.trim(), operation: 'install' });
      // Already installed (another version of the same mod): this is an update, shown as a diff.
      if (this.preview.previous?.length) this.preview = await this.client.request('mods.preview', { source: source.trim(), operation: 'update' });
      this.push(); return;
    }
    if (m.action === 'preview') {
      if (!['install', 'update'].includes(m.operation)) throw new Error('Choose install or update.');
      // A recipe's source update moves that source's pin (recipes RFC, R4); otherwise a source to fetch.
      const params = m.move && typeof m.move === 'object' ? { mod_id: String(m.modId), operation: m.operation, move: m.move } : { source: String(m.source), operation: m.operation };
      this.preview = await this.client.request('mods.preview', params); this.push(); return;
    }
    if (m.action === 'installAndEnable') {
      // The row's switch on a mod that is not installed: its exact pinned version, one confirmation,
      // then installed and on for all agents.
      const p = await this.client.request('mods.preview', { source: String(m.source), operation: 'install' });
      const name = p.version?.manifest?.name || p.version?.id || 'this mod';
      if (!await this.confirm(`Install ${name} and turn it on for all agents?`, `Pinned version ${p.version?.version} · ${p.fingerprint || p.version?.fingerprint}.\nExpand its row to read its exact files first. It reaches agents from their next turn; Overseer's own session is not included.`, 'Install and turn on')) return this.push();
      if (!vscode.workspace.isTrusted || !this.client.connected) throw new Error('Trust or connection changed. Try again.');
      await this.client.request('mods.install', { preview_id: p.id, fingerprint: p.fingerprint || p.version.fingerprint, confirm: true });
      const list = await this.client.request('mods.list', {}); this.data = list;
      const v = (list.installed || []).find(x => x.fingerprint === (p.fingerprint || p.version.fingerprint));
      if (v) await this.client.request('mods.bind', { expected_revision: list.revision, binding: { id: null, mod_id: v.id, version: v.version, fingerprint: v.fingerprint, scope: { kind: 'all_agents' }, enabled: true, required: false, locked: false, filters: { harnesses: [], accounts: [], models: [] } } });
      return this.refresh();
    }
    if (m.action === 'install') {
      const p = this.preview; if (!p || p.id !== m.previewId) throw new Error('Preview this version again before installing.');
      const op = p.operation === 'update' ? 'update' : 'install';
      if (!await this.confirm(`${op === 'update' ? 'Update' : 'Install'} ${p.version.manifest.name}?`, `Pinned fingerprint: ${p.fingerprint || p.version.fingerprint}.\n${op === 'update' ? 'Its switches move to this version and the next turn uses it.' : 'Installation never enables a mod.'}`, op === 'update' ? 'Update' : 'Install')) return this.push();
      if (!vscode.workspace.isTrusted || !this.client.connected || this.preview !== p) throw new Error('Trust, connection or preview changed. Review a fresh preview.');
      // Accepting an update moves this mod's switches to the new version (MODHOOK-AC-01).
      await this.client.request('mods.install', { preview_id: p.id, fingerprint: p.fingerprint || p.version.fingerprint, confirm: true, ...(op === 'update' ? { move_bindings: true } : {}) }); this.preview = undefined;
    } else if (m.action === 'compareCreate') {
      const installed = this.data.installed || [], byId = id => installed.find(v => v.id === id);
      const trail = byId('trail-code'), rtk = byId('less-tool-noise');
      if (!trail || !rtk) throw new Error('Install Trail Code and Less tool noise before comparing them.');
      const profile = (this.model.all?.profiles || []).find(p => p.id === m.profile_id);
      if (!profile || profile.harness !== 'opencode') throw new Error('Choose an OpenCode account; Less tool noise is not yet qualified on Codex or Claude Code.');
      const style = m.style_fingerprint ? this.version(m.style_fingerprint) : undefined;
      const skills = m.skill_fingerprint ? this.version(m.skill_fingerprint) : undefined;
      if (skills && !skills.manifest?.skills && !(skills.skills || []).length) throw new Error('Choose a native skill bundle held constant across all arms.');
      const created = await this.client.request('mods.compare.create', { repo:String(m.repo), commit:'HEAD', prompt:String(m.prompt),
        harness:profile.harness === 'codex' ? 'codex-app' : profile.harness, profile_id:profile.id,
        model:m.model ? String(m.model) : undefined, effort:m.effort ? String(m.effort) : undefined,
        permission_mode:m.permission_mode ? String(m.permission_mode) : undefined, context_limit:Number(m.context_limit) || undefined,
        trail_fingerprint:trail.fingerprint, rtk_fingerprint:rtk.fingerprint, style_fingerprint:style?.fingerprint, ...(skills ? { skill_fingerprint:skills.fingerprint } : {}) });
      await this.client.request('mods.compare.advance', { experiment_id:created.id });
    } else if (m.action === 'skillVersionAdd') {
      await this.addVersions(String(m.skill));
    } else if (m.action === 'skillVersionRemove') {
      const ids = m.ids || [];
      if (ids.length > 1 && !await this.confirm(`Remove all ${ids.length} versions of ${m.skill}?`, 'Agents then get its own .md. The versions are deleted from Overseer; the results already saved stay.', 'Remove')) return this.push();
      try { await this.client.request('mods.skills.versions.remove', { skill: String(m.skill), ids: (m.ids || []).map(String) }); } catch (e) { throw new Error(SG.plainError(e)); }
    } else if (m.action === 'compareAdvance') {
      await this.client.request('mods.compare.advance', { experiment_id:String(m.experimentId) });
    } else if (m.action === 'compareCancel') {
      await this.client.request('mods.compare.cancel', { experiment_id:String(m.experimentId) });
    } else if (m.action === 'bind') {
      const revision = this.revision(m), v = this.version(m.fingerprint);
      let existing = m.bindingId ? this.bindings().find(b => b.id === m.bindingId && b.fingerprint === v.fingerprint) : undefined;
      if (m.bindingId && !existing) throw new Error('Binding changed. Refresh before editing it.');
      // A built-in's all-agents and Overseer settings are its default rows: change those, not a second row.
      if (!existing && v.builtin && ['all_agents', 'overseer'].includes(m.scope?.kind)) existing = (v.bindings || []).find(b => b.scope.kind === m.scope.kind && String(b.id).startsWith('builtin-'));
      const scope = existing?.scope || m.scope;
      if (!scope || !['all_agents', 'repository', 'watchers', 'agent', 'overseer'].includes(scope.kind)) throw new Error('Choose a supported scope.');
      const filters = m.filters || existing?.filters || { harnesses: [], accounts: [], models: [] };
      await this.client.request('mods.bind', { expected_revision: revision, binding: { id: existing?.id || null, mod_id: v.id, version: v.version, fingerprint: v.fingerprint, scope,
        enabled: m.enabled === true, required: m.required ?? existing?.required ?? false, locked: m.locked ?? existing?.locked ?? false, filters } });
    } else if (m.action === 'unbind') {
      const revision = this.revision(m); if (!this.bindings().some(b => b.id === m.bindingId)) throw new Error('Binding changed. Refresh before removing it.');
      await this.client.request('mods.unbind', { binding_id: m.bindingId, expected_revision: revision });
    } else if (m.action === 'remove') {
      const revision = this.revision(m), v = this.version(m.fingerprint);
      if (!await this.confirm(`Remove ${v.manifest.name} version ${v.version}?`, 'This removes its bindings for future turns. Active and historical turn snapshots remain. Instructions already in session history are not erased.', 'Remove')) return this.push();
      if (!vscode.workspace.isTrusted || !this.client.connected) throw new Error('Trust or connection changed. Review the library again.');
      this.revision(m); await this.client.request('mods.remove', { mod_id: v.id, fingerprint: v.fingerprint, confirm: true, expected_revision: revision });
    }
    return this.refresh();
  }
  dispose() { this.disposed = true; clearTimeout(this.timer); this.client.off('connected', this.onConnected); this.client.off('disconnected', this.onDisconnected); this.client.off('event', this.onEvent); this.panel?.dispose(); this.panel = undefined; }
}
module.exports = { ModsPanel };
