// Modified for Overseer from Branch Diff (Local) review/panel.js
// (https://github.com/beelol/branch-diff @ fbc6eb807fd41d8fd1a004977e1aa637a4f7c900, MIT).
// Changes: sessions are opened for an Overseer-selected worktree and comparison base
// (not the active editor's repository), the toolbar shows the comparison/base icon,
// and one Follow icon (following / paused / manual) is wired to the host FollowController; panels can
// open in a given editor column (the Overseer view's review column). Overseer (AC-264): the review has
// two views, Follow (the file the agent is in, live, with All files) and Diffs only (with Changed).
const vscode = require('vscode');
const { randomBytes } = require('crypto');
const { Comparison, contains } = require('./comparison');
const { Editing } = require('./editing');
const { ProjectTests } = require('./project-tests');
const { PresentationCache } = require('./presentation');
const path = require('path');
const fsp = require('fs').promises;
const { openingPage } = require('../../src/inspection-empty');
const { localRoots } = require('../../src/webview-html');
const Plain = require('../../media/plain-words.js');

/** One folder of the worktree for the file navigator: folders first, then files; .git is left out. */
async function listDir(root, relPath) {
  const parts = relPath.split('/').filter(Boolean);
  if (parts.includes('..')) return { error: 'Invalid folder.' };
  const dir = path.join(root.fsPath, ...parts);
  if (path.relative(root.fsPath, dir).split(path.sep).includes('..')) return { error: 'Invalid folder.' };
  try {
    const items = await fsp.readdir(dir, { withFileTypes: true });
    const entries = items.filter(d => !(parts.length === 0 && d.name === '.git')).map(d => ({ name: d.name, dir: d.isDirectory() }))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    return { entries };
  } catch (error) { return { error: error.code === 'ENOENT' ? 'This folder no longer exists.' : Plain.failure(error, 'This folder could not be read.') }; }
}
/**
 * A file opened from Diffs in the standalone app: read for the work
 * surface's own file view, inside the agent's worktree only, never into a separate editor group.
 */
async function surfaceFile(root, relPath) {
  const parts = String(relPath || '').split('/').filter(Boolean);
  const abs = path.join(root.fsPath, ...parts);
  const inside = rel => rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  if (!parts.length || parts.includes('..') || !inside(path.relative(root.fsPath, abs))) return { path: relPath, problem: 'This file is outside the agent’s worktree.' };
  try {
    const [realRoot, real] = await Promise.all([fsp.realpath(root.fsPath), fsp.realpath(abs)]);
    if (!inside(path.relative(realRoot, real))) return { path: relPath, problem: 'This file points outside the agent’s worktree.' };
    const st = await fsp.stat(real);
    if (!st.isFile()) return { path: relPath, problem: `${relPath} is a folder.` };
    if (st.size > 5 * 1024 * 1024) return { path: relPath, problem: `${relPath} is too large to show here.` };
    const buf = await fsp.readFile(real);
    if (buf.subarray(0, 8000).includes(0)) return { path: relPath, problem: `${relPath} is a binary file.` };
    let editable = true; try { await fsp.access(real, require('fs').constants.W_OK); } catch { editable = false; }
    return { path: relPath, text: buf.toString('utf8'), mtimeMs: st.mtimeMs, editable };
  } catch (error) { return { path: relPath, problem: error.code === 'ENOENT' ? `${relPath} is no longer in the agent's worktree.` : Plain.failure(error, `${relPath} could not be read.`) }; }
}
const surfaceFiles = () => require('../../src/standalone').isStandaloneApp(vscode.env.appName);
const escapeAttribute = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

class ReviewManager {
  constructor(context, host) {
    this.editing = new Editing(context);
    this.presentations = new PresentationCache();
    this.context = context; this.host = host;
    this.sessions = new Map(); this.sessionSubscriptions = new Map(); this.panels = new Map(); this.subscriptions = []; this.activities = new Map();
    this.shells = new Map(); // run id -> its Agent view shown before its files are read
    this.identityReady = new WeakSet();
    // Worktree edits no event names (a command's own writes, edits made outside the app) can miss
    // the watcher: syncPoll() reads for them, only while an Agent view shows Follow or Diffs.
    this.poll = undefined;
    this.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('editor') || e.affectsConfiguration('workbench.colorTheme') || e.affectsConfiguration('overseer.review') || e.affectsConfiguration('files')) {
        for (const [session, panel] of this.panels) panel.webview.postMessage({ type: 'settings', settings: this.settings(session.repo) });
      }
    }));
  }

  /** The Agent views on screen in Follow or Diffs: the ones the poll reads for. */
  polled() {
    const shown = [];
    for (const [session, panel] of this.panels) {
      if (!panel.visible) continue;
      if (this.host.sessionKey && !['follow', 'diffs'].includes(this.host.view?.(session.overseer?.runId))) continue;
      shown.push([session, panel]);
    }
    return shown;
  }

  /** Starts the poll when an Agent view needs it and stops it when none does. */
  syncPoll() {
    const wanted = !this.disposed && this.polled().length > 0;
    // Visible comparisons compute and render within the two-second refresh budget.
    if (wanted && !this.poll) { this.poll = setInterval(() => this.pollTick(), 1250); this.poll.unref?.(); }
    if (!wanted && this.poll) { clearInterval(this.poll); this.poll = undefined; }
  }

  pollTick() {
    const shown = this.polled();
    if (!shown.length) { this.syncPoll(); return; }

    for (const [session, panel] of shown) {
      const runId = session.overseer?.runId;
      const follow = this.host.view?.(runId) === 'follow';

      if (!session.running) session.invalidate(true, undefined, { quiet: true });
      if (follow) panel.webview.postMessage({ type: 'refreshDirectories' });
      // Follow also reads the worktree itself (edits no harness event names), before a file is shown too.
      if (session.followShown || follow) this.host.followPoll?.(runId)?.catch?.(() => {});
    }
  }

  settings(repo) {
    const config = vscode.workspace.getConfiguration('editor', repo.rootUri);
    const review = vscode.workspace.getConfiguration('overseer.review', repo.rootUri);
    const threshold = review.get('largeDiffThreshold', 500);
    return { enableEditing: review.get('enableEditing', true), largeDiffThreshold: Number.isSafeInteger(threshold) && threshold > 0 ? threshold : 500, fontFamily: config.get('fontFamily'), fontSize: config.get('fontSize', 14),
      fontLigatures: config.get('fontLigatures', false), tabSize: config.get('tabSize', 4), wordWrap: config.get('wordWrap', 'off') };
  }

  /** target: { repo, workspaceId, runId, comparison: { base, label, detail, mode } } */
  sessionFor(target) {
    const key = this.host.sessionKey?.(target) || JSON.stringify([target.repo.rootUri.toString(), target.runId || '']);
    let session = this.sessions.get(key);
    if (!session) {
      const holder = {};
      session = new Comparison(target.repo, { mode: 'workingTree', target: target.comparison.base }, this.host.helpers(holder));
      holder.session = session;
      this.sessions.set(key, session);
      const subscriptions = [session.onDidChange(snapshot => this.publish(session, snapshot)),
        session.onDidProgress(progress => this.panels.get(session)?.webview.postMessage({ type: 'progress', ...progress }))];
      this.sessionSubscriptions.set(session, subscriptions);
    }
    session.overseer = { ...target, repo: undefined };
    session.configure('workingTree', target.comparison.base);
    return session;
  }

  panelFor(runId) {
    for (const [session, panel] of this.panels) if (session.overseer?.runId === runId) return { session, panel };
    return undefined;
  }

  /** The Agent's view on screen: loaded, or still opening. */
  viewFor(runId) { return this.panelFor(runId)?.panel || this.shells.get(runId)?.panel; }

  /** The Agent view at once, with the Agent's title; attach() fills it when its files are read. */
  async shell(runId, title, { viewColumn, preserveFocus = false } = {}) {
    const open = this.shells.get(runId);
    if (open) {
      if (open.problem) this.shellPage(open);
      open.panel.reveal(viewColumn, preserveFocus);
      return open;
    }
    await this.restoreNativeTab().catch(() => this.closeUnrestoredTabs());

    const panel = vscode.window.createWebviewPanel('overseer.review', `Agent: ${title || 'Agent'}`, { viewColumn: viewColumn || vscode.ViewColumn.One, preserveFocus }, { retainContextWhenHidden: false });
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    const entry = { panel, title: title || 'Agent' };
    entry.closed = new Promise(resolve => {
      entry.subscription = panel.onDidDispose(() => {
        resolve();
        if (this.shells.get(runId) !== entry) return;
        this.shells.delete(runId);
        this.host.closed?.(runId);
      });
    });
    this.shells.set(runId, entry);
    this.shellPage(entry);
    return entry;
  }

  /** What an opening Agent view says: that it is opening, or in plain words why it could not. */
  shellPage(entry, problem) {
    if (!entry) return;
    entry.problem = problem;
    entry.panel.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    entry.panel.webview.html = openingPage(entry.panel.webview, this.context.extensionUri, { title: entry.title, problem });
  }

  /** Agent views still opening close, except `keepRunId`'s: their reads end at once. */
  closeShells(keepRunId) {
    for (const [runId, entry] of [...this.shells]) {
      if (runId === keepRunId) continue;
      this.shells.delete(runId);
      entry.panel.dispose();
    }
  }

  /** A saved Agent tab that never restored would sit behind the Agent the owner opens: it closes. */
  async closeUnrestoredTabs() {
    const known = new Set([...this.panels.values(), ...[...this.shells.values()].map(entry => entry.panel)].map(panel => `${panel.viewColumn}:${panel.title}`));
    const stale = (vscode.window.tabGroups?.all || []).flatMap(group => group.tabs).filter(tab => /overseer\.review$/.test(tab.input?.viewType || '') && !known.has(`${tab.group.viewColumn}:${tab.label}`));
    if (stale.length) await Promise.resolve(vscode.window.tabGroups.close(stale, true)).catch(() => {});
  }

  publish(session, snapshot) {
    const panel = this.panels.get(session);
    if (panel) {
      const o = session.overseer || {};
      panel.title = `Agent: ${o.runTitle || 'Agent'}`;
      panel.webview.postMessage(this.message(session, snapshot));
      // A file shown in Follow that joined or left the agent's changes gets its marks.
      if (session.followShown) this.host.followPoll?.(o.runId)?.catch?.(() => {});
    }
  }

  /** Follow (AC-264): a file of the agent's worktree for the review's middle. */
  /**
   * The standalone app's one way to show a file (a file opened from the
   * app sat in the right-hand slot with no way to close it): inside this Agent's Agent view, one at
   * a time, with Back. `rel` is relative to the Agent's worktree. Sent again once a new view is ready.
   */
  async showSurfaceFile(runId, rel, { line, from } = {}) {
    const found = this.panelFor(runId);
    if (!found) return false;
    const value = { type: 'fileShow', seq: Date.now(), from: from || '', line: Number(line) || 0, ...await surfaceFile(found.session.repo.rootUri, String(rel || '')) };
    if (!this.identityReady?.has(found.panel)) found.session.pendingSurfaceFile = { path: rel, line, from, at: Date.now() };
    await found.panel.webview.postMessage(value).then(undefined, () => {});
    return true;
  }

  postFollow(runId, value) {
    const found = this.panelFor(runId);
    if (found) found.panel.webview.postMessage({ type: 'followFile', ...value }).then(undefined, () => {});
  }

  /** Follow's trail: how many of the agent's edits are still waiting their turn on screen. */
  postFollowTrail(runId, value) {
    const found = this.panelFor(runId);
    if (found) found.panel.webview.postMessage({ type: 'followTrail', queued: Number(value.queued) || 0 }).then(undefined, () => {});
  }

  overseerInfo(session) {
    const o = session.overseer || {};
    return { runId: o.runId, runTitle: o.runTitle, account: this.host.accountLabel?.(o.runId) || '', accountMenu: this.host.accountMenu?.(o.runId) || null, harness: o.harness, workspacePath: session.repo.rootUri.fsPath, workspaceKind: o.workspaceKind,
      comparison: o.comparison, scope: o.scope || 'all', view: this.host.view?.(o.runId) || 'diffs', viewAt: this.host.viewAt?.(o.runId) || 0, follow: this.host.followState(o.runId), followNote: this.host.followNote(o.runId), reviewed: this.host.reviewedKeys(o.runId), hideAccepted: !!this.host.hideAccepted?.(), idleWrites: this.host.idleWrites?.(o.runId) || [],
      land: this.host.land?.(o.runId), choices: this.host.choices?.(o.runId) };
  }

  message(session, snapshot) {
    return { type: 'snapshot', version: snapshot.version, description: snapshot.description, mode: snapshot.mode,
      repository: session.repo.rootUri.toString(), target: session.target || '', overseer: this.overseerInfo(session),
      checking: !!snapshot.checking, warning: snapshot.warning, error: snapshot.error, settings: this.settings(session.repo),
      entries: snapshot.entries.map(e => ({ id: e.id, path: e.relPath, oldPath: e.oldPath, status: e.browsed ? '' : this.host.statusLetter(e.status), browsed: !!e.browsed,
        pending: !!e.pending, unsaved: !!e.unsaved, conflicted: !!e.conflicted, readOnly: !!e.readOnly, revision: e.revision, problem: e.problem })) };
  }

  postOverseer(session) {
    this.panels.get(session)?.webview.postMessage({ type: 'overseer', overseer: this.overseerInfo(session) });
    this.startActivity(session);
    // The view may have changed (Follow, Diffs, Chat).
    this.syncPoll();
  }

  startActivity(session, reload = false) {
    const runId = session.overseer?.runId, panel = this.panels.get(session);
    if (!panel || !runId || !this.host.activity) return;
    let entry = this.activities.get(session);
    if (entry?.runId !== runId) {
      entry?.feed.dispose();
      entry = { runId };
      entry.feed = this.host.activity(runId, message => {
        if (this.activities.get(session) === entry && this.panels.get(session) === panel && session.overseer?.runId === runId)
          panel.webview.postMessage({ type: 'activity', runId, message });
      });
      this.activities.set(session, entry); reload = true;
    }
    if (reload) entry.feed.refresh().catch(() => panel.webview.postMessage({ type: 'activityError', runId }));
  }

  /** Hydrate a lazy native Agent before navigation decides it needs a new panel. */
  async restoreNativeTab() {
    if (this.host.sessionKey || this.panels.size || this.shells.size) return;
    if (this.nativeRestore) return this.nativeRestore;
    const groups = vscode.window.tabGroups?.all || [];
    const found = groups.flatMap(group => group.tabs.map((tab, index) => ({ group, tab, index })))
      .find(({ tab }) => /overseer\.review$/.test(tab.input?.viewType || '') && !this.restoredTabs?.has(tab));
    if (!found) return;
    const pending = (async () => {
      const names = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Last'];
      const name = names[found.group.viewColumn - 1];
      if (!name) throw new Error('Open the saved Agent tab to restore its view.');
      const epoch = this.nativeRestoreEpoch || 0;
      await vscode.commands.executeCommand('workbench.action.focus' + name + 'EditorGroup');
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', found.index);
      // Wait only for the serializer to start. Its actual work owns its existing connection/Git limits.
      for (let i = 0; i < 40 && !this.panels.size && !this.nativeRestorations?.size && (this.nativeRestoreEpoch || 0) === epoch; i++)
        await new Promise(resolve => setTimeout(resolve, 50));
      if (this.nativeRestorations?.size) await Promise.all([...this.nativeRestorations]);
      if (!this.panels.size && (this.nativeRestoreEpoch || 0) === epoch)
        throw new Error('The saved Agent view is still restoring. Open its tab before trying again.');
      (this.restoredTabs ||= new WeakSet()).add(found.tab);
    })();
    this.nativeRestore = pending;
    try { await pending; } finally { if (this.nativeRestore === pending) this.nativeRestore = undefined; }
  }

  async open(target, { reveal = true, preserveFocus = false, viewColumn } = {}) {
    await this.restoreNativeTab();
    const session = this.sessionFor(target);
    let panel = this.panels.get(session);
    if (panel) {
      if (reveal) panel.reveal(viewColumn, preserveFocus);
      this.postOverseer(session);
      if (session.display) this.publish(session, session.display);
      this.host.followInit?.(session.overseer?.runId)?.catch?.(() => {});
      return panel;
    }
    panel = vscode.window.createWebviewPanel('overseer.review', 'Agent', { viewColumn: viewColumn || vscode.ViewColumn.One, preserveFocus }, { retainContextWhenHidden: false });
    return this.attach(session, panel);
  }

  presentationIdentity(session) { return { repository: session.repo.rootUri.toString(), mode: session.mode, target: session.target || '', runId: session.overseer?.runId || '' }; }

  async attach(session, panel, { waitForComparison = false } = {}) {
    const assets = vscode.Uri.joinPath(this.context.extensionUri, 'branch-diff', 'dist');
    const codicons = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'vendor', 'codicons');
    // Overseer's design tokens (AC-101): the review uses the same sheet as every Overseer view.
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const tokens = vscode.Uri.joinPath(media, 'tokens.css');
    panel.webview.options = { enableScripts: true, localResourceRoots: [assets, media] };
    const opening = this.shells.get(session.overseer?.runId);
    if (opening?.panel === panel) { opening.subscription.dispose(); this.shells.delete(session.overseer.runId); }
    this.panels.set(session, panel);
    this.syncPoll();
    panel.title = `Agent: ${session.overseer?.runTitle || 'Agent'}`;
    const sendSnapshot = async () => {
      if (session.display) await panel.webview.postMessage(this.message(session, session.display));
      const snapshot = await session.ready();
      if (this.panels.get(session) === panel) await panel.webview.postMessage(this.message(session, snapshot));
    };
    const tests = new ProjectTests(vscode, session);
    let chatChannel;
    const chat = () => chatChannel || (chatChannel = this.host.chat?.(session.overseer?.runId, message => {
      if (this.panels.get(session) === panel) panel.webview.postMessage({ type: 'agentChatData', runId: session.overseer?.runId, message });
    }));
    const subscriptions = [
      panel.onDidChangeViewState(e => {
        if (!e.webviewPanel.visible) this.identityReady?.delete(panel);
        if (e.webviewPanel.visible) { session.invalidate(true); sendSnapshot().catch(() => {}); }
        this.syncPoll();
      }),
      panel.webview.onDidReceiveMessage(async message => {
        try {
          if (this.disposed || this.panels.get(session) !== panel || !message || typeof message !== 'object') return;
          const send = value => {
            if (value.type === 'editAccepted' && value.saved) this.host.refreshLanding?.(session.overseer?.runId);
            if (this.panels.get(session) === panel) panel.webview.postMessage(value).then(undefined, () => {});
          };
          if (message.type === 'ready') tests.restore(send);
          if (message.type === 'stopProjectTests') {
            if (message.runId === session.overseer?.runId) tests.stop();
            return;
          }
          if (message.type === 'projectTests') {
            if (message.runId === session.overseer?.runId) await tests.request(message.version, send);
            return;
          }
          if (this.editing.receive(session, message, send)) return;
          if (message.type === 'ready') { const queued = session.pendingSurfaceFile; session.pendingSurfaceFile = undefined; if (queued && Date.now() - queued.at < 30000) setTimeout(() => this.showSurfaceFile(session.overseer?.runId, queued.path, queued).catch(() => {}), 0); this.identityReady?.add(panel); if (!this.host.sessionKey) this.onNativeIdentityReady?.(session.overseer?.runId); this.editing.recoverStored(session).then(async drafts => send({ type: 'editRecovery', drafts, handedOff: await this.editing.handoffDrafts(session, message.drafts) })).catch(() => {}); await panel.webview.postMessage({ type: 'progress', stage: session.stage || 'Finding changed files…' }); this.startActivity(session, true); await sendSnapshot(); this.host.followReady(session.overseer?.runId); await this.host.followInit?.(session.overseer?.runId); return; }
          if (message.type === 'agentDrop') { await this.host.agentDrop?.(message.key); return; }
          if (message.type === 'ownerInput') { this.host.ownerInput?.(message.at); return; }
          if (message.type === 'reviewPresentation') { if (!this.disposed && !this.host.sessionKey && this.panels.get(session) === panel) this.presentations.put(message.state, this.presentationIdentity(session)); return; }
          if (['agentChatAction', 'agentChatState', 'agentChatWindow', 'agentChatRelease'].includes(message.type)
              && (!message.runId || message.runId !== session.overseer?.runId)) return;
          if (message.type === 'agentChatAction') { await chat()?.receive(message.message); return; }
          if (message.type === 'agentChatState') {
            if (message.state?.runId === message.runId) await this.host.rememberChat?.(message.runId, message.state);
            return;
          }
          if (message.type === 'agentChat') { await this.host.agentChat?.(session.overseer?.runId); return; }
          // Standalone: the Chat is in its own window, so this tab stops rendering it (and its channel).
          if (message.type === 'agentChatRelease') { chatChannel?.dispose(); chatChannel = undefined; return; }
          if (message.type === 'agentChatWindow') { await vscode.commands.executeCommand(message.out ? 'overseer.windows.sendBack' : 'overseer.windows.popOut', 'agentchat', session.overseer?.runId); return; }
          if (message.type === 'copyAudit') { if (!this.disposed && this.panels.get(session) === panel && typeof message.text === 'string' && message.text.length <= 8192) await vscode.env.clipboard.writeText(message.text); return; }
          if (message.type === 'overseerWindow') { await vscode.commands.executeCommand(message.out ? 'overseer.windows.sendBack' : 'overseer.windows.popOut', 'agentview', session.overseer?.runId); return; }
          // Overseer (AC-243): Merge, Open PR, Cancel merge and Clean up for the review's agent.
          if (message.type === 'land') { await this.host.land_action?.(session.overseer?.runId, String(message.action || '')); this.postOverseer(session); return; }
          // Follow or Diffs only (AC-233), from the review's own switch; both are this review (AC-264).
          if (message.type === 'setView') { await this.host.setView?.(session.overseer?.runId, String(message.view), Number(message.at) || 0); return; }
          // Follow (AC-264): a file picked in All files shows in the middle; "Follow the agent" goes back.
          // ⌘-click, ⌘Enter or Open beside: the File window, with VSCodium's own editor.
          if (message.type === 'openBeside') { await this.host.openBeside?.(session.overseer?.runId, String(message.path || ''), Number(message.line) || undefined); return; }
          if (message.type === 'showFile') { await this.host.followPick?.(session.overseer?.runId, String(message.path || '')); return; }
          if (message.type === 'fileOpen') { send({ type: 'fileShow', seq: Number(message.seq) || 0, from: String(message.from || ''), ...await surfaceFile(session.repo.rootUri, String(message.path || '')) }); return; }
          if (message.type === 'fileSave') {
            const rel = String(message.path || '');
            const reply = result => send({ type: 'fileSaved', path: rel, saveId: message.saveId, ...result });
            const current = await surfaceFile(session.repo.rootUri, rel);
            if (current.problem) { reply({ ok: false, error: current.problem }); return; }
            if (typeof message.text !== 'string' || Buffer.byteLength(message.text) > 5 * 1024 * 1024) {
              reply({ ok: false, error: 'This file is too large to save here.' }); return;
            }
            if (current.mtimeMs !== message.mtimeMs) {
              reply({ ok: false, conflict: true, error: `${rel} changed on disk since you opened it. Save again to replace it with your version.`, mtimeMs: current.mtimeMs });
              return;
            }
            try {
              const real = await fsp.realpath(path.join(session.repo.rootUri.fsPath, ...rel.split('/').filter(Boolean)));
              await fsp.writeFile(real, message.text);
              const st = await fsp.stat(real);
              reply({ ok: true, mtimeMs: st.mtimeMs });
            } catch (error) {
              reply({ ok: false, error: Plain.failure(error, 'Could not save this file.') }); return;
            }
            this.host.refreshLanding?.(session.overseer?.runId);
            session.invalidate(true); await sendSnapshot();
            return;
          }
          if (message.type === 'fileClosed') { this.host.fileClosed?.(session.overseer?.runId); return; }
          if (message.type === 'followAgain') { await this.host.followAgain?.(session.overseer?.runId); return; }
          if (message.type === 'followOff') { await this.host.followOff?.(session.overseer?.runId); return; }
          // The agent's account picker: a tick for this agent.
          if (message.type === 'accountMenu') {
            const result = await this.host.accountAction?.(session.overseer?.runId, message);
            if (result) send({ type: 'accountAllowed', ...result });
            this.postOverseer(session);
            return;
          }
          // Refresh reloads the whole Agent view: its Chat too, once it has one (its history again, as when it opened).
          if (message.type === 'refresh') {
            this.host.refreshLanding?.(session.overseer?.runId);
            session.invalidate(true);
            await sendSnapshot();
            this.startActivity(session, true);
            await chatChannel?.receive({ type: 'ready' });
            return;
          }
          if (message.type === 'pickComparison') { await this.host.pickComparison(session.overseer?.runId); return; }
          if (message.type === 'chooseComparison') { await this.host.chooseComparison?.(session.overseer?.runId, String(message.mode || '')); return; }
          if (message.type === 'scope') { this.host.setScope?.(session.overseer?.runId, String(message.scope)); await sendSnapshot(); return; }
          if (message.type === 'follow') { this.host.setFollow(session.overseer?.runId, message.enabled ? 'following' : 'off'); this.postOverseer(session); return; }
          if (message.type === 'followPause') { this.host.pauseFollow(session.overseer?.runId, String(message.reason || 'navigation')); this.postOverseer(session); return; }
          // Diffs' Hide accepted, remembered per workspace and the same in every window showing an Agent view.
          if (message.type === 'hideAccepted') {
            await this.host.setHideAccepted?.(!!message.value);
            for (const other of this.panels.keys()) this.postOverseer(other);
            return;
          }
          if (message.type === 'hunkReview') {
            await this.host.reviewHunk(session, message);
            send({ type: 'hunkReviewed', key: message.key, reviewed: !!message.reviewed });
            return;
          }
          // AC-99: the navigator's All files list (Follow's, AC-264) lists the worktree one folder at a time.
          if (message.type === 'listDir') { send({ type: 'dir', path: String(message.path || ''), ...await listDir(session.repo.rootUri, String(message.path || '')) }); return; }
          // All files' filter: the host searches the whole worktree, not only the folders listed here.
          if (message.type === 'findFiles') { await this.host.findFiles?.(session, String(message.query || ''), found => send({ type: 'filesFound', ...found })); return; }
          if (message.type === 'browse') { if (!session.browse(String(message.path || ''))) send({ type: 'notice', message: 'That file cannot be opened in the review.' }); return; }
          if (message.type === 'unbrowse') { session.unbrowse(String(message.path || '')); return; }
          if (message.type === 'followResume') { this.host.setFollow(session.overseer?.runId, 'following'); this.postOverseer(session); return; }
          if (!['body', 'open', 'openFile'].includes(message.type) || typeof message.id !== 'string' || !Number.isSafeInteger(message.version)) return;
          if (message.type === 'open' || message.type === 'openFile') {
            const entry = (session.display || await session.ready()).entries.find(e => e.id === message.id);
            if (!entry || entry.pending) return;
            // The standalone app opens the file in the Agent view itself, one at a time, with a
            // way back (it has no tabs to close an editor with).
            // Never a native editor or diff in a fixed slot: a deleted file says so here, its change stays in Diffs.
            if (surfaceFiles()) { send({ type: 'fileShow', seq: Number(message.seq) || 0, from: 'diffs', ...await surfaceFile(session.repo.rootUri, entry.relPath) }); return; }
            if (message.type === 'open') await this.host.openFileDiff(entry, session);
            else if (contains(session.repo.rootUri, entry.uri)) {
              // Resolve only host-owned paths. A missing file must not become a new empty editor.
              const dirty = vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.toString() === entry.uri.toString());
              if (!dirty) {
                let stat;
                try { stat = await vscode.workspace.fs.stat(entry.uri); }
                catch (error) {
                  if (error.code !== 'FileNotFound') throw error;
                  throw new Error(`${entry.relPath} no longer exists in the working tree. Use Open in Native Diff to review its changes.`);
                }
                if (stat.type & vscode.FileType.Directory) throw new Error(`${entry.relPath} is a directory, not a file.`);
              }
              await vscode.commands.executeCommand('vscode.open', entry.uri, { viewColumn: vscode.ViewColumn.Beside, preview: false });
            }
          } else {
            const body = await session.body(message.id, message.version, message.revision);
            if (body && !body.problem) {
              const entry = session.display?.entries.find(e => e.id === message.id);
              body.editable = false;
              // Only the working-tree file is editable (a staged side is the index).
              // A file not in UTF-8 is shown read-only here: saving from the review would change its encoding.
              if (!body.encoding && entry?.right && entry.right.scheme === 'file' && !entry.readOnly && !entry.pending && !entry.symbolicLink && this.editing.enabled(session)) {
                try { await this.editing.writable(session, entry.uri); body.editable = true; } catch { /* The native editor explains unavailable write access. */ }
              }
              body.documentVersion = entry && vscode.workspace.textDocuments.find(doc => doc.uri.toString() === entry.uri.toString())?.version;
            }
            if (this.panels.get(session) !== panel) return;
            await panel.webview.postMessage(body ? { type: 'body', ...body, request: message.request } :
              { type: 'retry', id: message.id, version: message.version, request: message.request });
          }
        } catch (error) {
          this.host.log?.('agent view: ' + (error?.message || String(error)));
          if (this.panels.get(session) === panel) await panel.webview.postMessage({ type: 'notice', message: Plain.failure(error) });
        }
      }),
    ];
    panel.onDidDispose(() => {
      tests.dispose();
      chatChannel?.dispose(); subscriptions.forEach(s => s.dispose());
      if (this.panels.get(session) !== panel) return;
      this.editing.close(session); this.panels.delete(session); this.syncPoll(); this.releaseComparison(session); this.host.closed?.(session.overseer?.runId);
    });
    const nonce = randomBytes(24).toString('base64');
    const asset = name => escapeAttribute(panel.webview.asWebviewUri(vscode.Uri.joinPath(assets, name)));
    const { chatScripts, chatStyles } = require('../../src/webview-html');
    const mediaAsset = name => escapeAttribute(panel.webview.asWebviewUri(vscode.Uri.joinPath(media, ...name.split('/'))));
    const chatCss = chatStyles.map(name => `<link rel="stylesheet" href="${mediaAsset(name)}">`).join('');
    const chatJs = [...chatScripts, 'agent-chat.js'].map(name => `<script nonce="${nonce}" src="${mediaAsset(name)}"></script>`).join('');
    const baseIcon = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1v4M8 11v4" stroke="currentColor" stroke-width="1.5"/></svg>';
    panel.webview.html = `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${panel.webview.cspSource} 'unsafe-inline'; font-src ${panel.webview.cspSource}; img-src ${panel.webview.cspSource} data:; worker-src blob:; connect-src 'none';">
<link rel="stylesheet" href="${escapeAttribute(panel.webview.asWebviewUri(vscode.Uri.joinPath(codicons, 'codicon.css')))}"><link rel="stylesheet" href="${escapeAttribute(panel.webview.asWebviewUri(tokens))}">${chatCss}<link rel="stylesheet" href="${asset('review.css')}"><title>Overseer Agent</title></head>
<body data-accounts-tree="${vscode.workspace?.getConfiguration?.('overseer')?.get?.('accountsTree') === 'full' ? 'full' : 'short'}" data-hide-accepted="${this.host.hideAccepted?.() ? '1' : ''}" data-standalone-owner="${require('../../src/standalone').standalonePresentationOwner(this.context)}" data-native-presentation="${this.host.sessionKey ? '0' : '1'}" data-presentation="${escapeAttribute(JSON.stringify(this.host.sessionKey ? {} : this.presentations.get(this.presentationIdentity(session)) || {}))}" data-agent-chat-state="${escapeAttribute(JSON.stringify(this.host.chatState?.(session.overseer?.runId) || {}))}" data-view="${escapeAttribute(this.host.view?.(session.overseer?.runId) || 'diffs')}" data-home="${escapeAttribute(require('os').homedir())}" data-run-id="${escapeAttribute(session.overseer?.runId || '')}" data-monaco="${asset('monaco.js')}" data-monaco-css="${asset('monaco.css')}" data-repository="${escapeAttribute(session.repo.rootUri.toString())}" data-mode="${escapeAttribute(session.mode)}" data-target="${escapeAttribute(session.target || '')}"><div id="agent-head"><header id="toolbar"><select id="scope" aria-label="Changes to show" title="Changes to show"><option value="all">All changes</option><option value="staged">Staged</option><option value="unstaged">Unstaged</option><option value="untracked">Untracked</option></select><strong id="comparison">Review</strong><span id="total"></span><span id="loading-stage" role="status"></span><span class="spacer"></span><span id="land" role="group" aria-label="The agent's work" hidden><span id="land-text"></span><button id="land-merge" class="land primary" hidden><span class="codicon codicon-git-merge" aria-hidden="true"></span><span class="land-word">Merge</span></button><button id="land-pr" class="land" hidden><span class="codicon codicon-git-pull-request" aria-hidden="true"></span><span class="land-word">Open PR</span></button><button id="land-cancel" class="land" hidden><span class="codicon codicon-discard" aria-hidden="true"></span><span class="land-word">Cancel merge</span></button><button id="land-cleanup" class="land" hidden><span class="codicon codicon-trash" aria-hidden="true"></span><span class="land-word">Clean up</span></button></span><button id="follow" class="icon" aria-pressed="false" aria-label="Follow the agent" title="Follow the agent's edits"><span class="codicon codicon-eye-closed" aria-hidden="true"></span></button><span id="follow-state" class="visually-hidden" role="status"></span><select id="layout" aria-label="Diff layout" title="Diff layout"><option value="unified">Unified</option><option value="split">Split</option></select><button id="refresh" class="icon" aria-label="Refresh" title="Refresh"><span class="codicon codicon-refresh" aria-hidden="true"></span></button><button id="ov-window" class="icon" aria-label="Pop out" title="Pop the Agent view out into its own window" hidden><span class="codicon codicon-link-external" aria-hidden="true"></span></button></header><div id="view-row"><span id="view-mode" role="group" aria-label="Agent view"><button id="agent-chat" class="seg" disabled data-view="chat" aria-pressed="false" aria-label="Chat" title="Chat with this agent"><span class="codicon codicon-comment-discussion" aria-hidden="true"></span><span class="seg-word">Chat</span></button><button class="seg" disabled data-view="follow" aria-pressed="false" aria-label="Code" title="Code: the file the agent is in, live, with all its files beside it. It follows the agent; the eye in the code view turns following off and on"><span class="codicon codicon-code" aria-hidden="true"></span><span class="seg-word">Code</span></button><button class="seg" disabled data-view="diffs" aria-pressed="false" aria-label="Diffs" title="Diffs only: what the agent changed, with the changed files beside it"><span class="codicon codicon-diff-multiple" aria-hidden="true"></span><span class="seg-word">Diffs</span></button><button class="seg" disabled data-view="audit" aria-pressed="false" aria-label="Audit" title="Audit: recorded actions and outcomes"><span class="codicon codicon-checklist" aria-hidden="true"></span><span class="seg-word">Audit</span></button></span><span class="spacer"></span><span id="agent-account-slot"><span id="agent-mode" role="note" aria-label="Permission mode" hidden></span><span id="agent-account-line" hidden><span id="agent-account" role="note" aria-label="Agent account" hidden></span><button id="agent-groups" class="icon" aria-haspopup="menu" aria-expanded="false" aria-label="Groups and accounts" title="Groups and accounts"><span class="codicon codicon-account" aria-hidden="true"></span></button></span></span></div></div>
<div id="file-toolbar" role="toolbar" aria-label="Agent files"><button id="toggle-navigator" class="icon" aria-label="File list" title="Hide the file list" aria-expanded="true" aria-pressed="true"><span class="codicon codicon-layout-sidebar-left" aria-hidden="true"></span></button><div id="compare" role="group" aria-label="Changes to compare" hidden><button class="cmp" data-mode="task_start" aria-pressed="false"><span class="codicon codicon-history" aria-hidden="true"></span><span class="cmp-word">Since task start</span></button><button class="cmp" data-mode="latest_run" aria-pressed="false"><span class="codicon codicon-play-circle" aria-hidden="true"></span><span class="cmp-word">Latest run</span></button><button class="cmp" data-mode="entire_worktree" aria-pressed="false"><span class="codicon codicon-repo" aria-hidden="true"></span><span class="cmp-word">Entire worktree</span></button><button id="base" class="base cmp-more" aria-pressed="false" title="Comparison base">${baseIcon}<span id="base-label">More…</span></button><span id="compare-note"></span></div><span id="hide-accepted-left" role="status" hidden></span><button id="hide-accepted" class="hide-accepted" aria-pressed="false"><span class="hide-accepted-track" aria-hidden="true"><span class="hide-accepted-thumb"></span></span><span class="hide-accepted-word">Hide accepted</span></button>
</div><div id="notice" role="status" hidden></div><div id="workspace-note" role="note"></div><main id="review"><section id="agent-chat-view" aria-label="Agent conversation"><div id="agent-chat-body"></div><div id="agent-chat-out" role="status" hidden><span class="codicon codicon-link-external" aria-hidden="true"></span><p>This Agent's chat is open in its own window.</p><button id="agent-chat-back" title="Bring the chat back into this Chat tab"><span class="codicon codicon-screen-normal" aria-hidden="true"></span>Bring it back</button></div></section><section id="audit-view" aria-label="Agent activity audit"><div id="audit-pages" role="group" aria-label="Activity pages"><button id="audit-earlier">Earlier</button><span id="audit-range" role="status"></span><button id="audit-later">Later</button><button id="audit-latest">Latest</button></div><p id="audit-retention" role="note" hidden>Some older activity is no longer retained. Showing the available records.</p><p id="audit-empty" role="status">Waiting for recorded activity…</p><ol id="audit-list"></ol></section><nav id="navigator" aria-label="Files"><div id="nav-head"><div id="list-title" role="heading" aria-level="2">Changed</div><input id="filter" placeholder="Filter…" aria-label="Filter files"></div><div id="tree" role="tree" aria-label="File tree"></div></nav><div id="resize" role="separator" tabindex="0" aria-label="Resize file navigator" aria-orientation="vertical"></div><section id="diffs" aria-label="All file diffs" tabindex="0"><p class="empty" role="status">Finding changed files…</p></section><section id="follow-view" aria-label="The file the agent is in"><header id="follow-head"><button id="follow-toggle" class="icon" role="switch" aria-checked="true" aria-label="Follow the agent" title="Following the agent: the view goes where the agent is. Click to keep it where it is"><span id="follow-icon" class="codicon codicon-eye" aria-hidden="true"></span></button><span id="follow-path"></span><span id="follow-trail" aria-label="Where Follow is"></span><span id="follow-why" role="status"></span><span class="spacer"></span><button id="follow-beside" class="icon" aria-label="Open beside" title="Open beside, in the File window (⌘-click a file)"><span class="codicon codicon-split-horizontal" aria-hidden="true"></span></button><button id="follow-again" hidden title="Show the file the agent is in again (Follow also goes there by itself when the agent moves to another file)"><span class="codicon codicon-eye" aria-hidden="true"></span>Follow the agent</button></header><div id="follow-editor"></div><p id="follow-problem" class="file-problem" hidden></p></section><section id="file-view" aria-label="Open file"><header id="file-head"><button id="file-back" title="Close this file and go back"><span class="codicon codicon-arrow-left" aria-hidden="true"></span><span id="file-back-label"></span></button><span id="file-icon" class="codicon codicon-file" aria-hidden="true"></span><span id="file-path"></span><span id="file-state" role="status"></span><span class="spacer"></span><button id="file-beside" class="icon" aria-label="Open beside" title="Open beside, in the File window (⌘-click a file)"><span class="codicon codicon-split-horizontal" aria-hidden="true"></span></button><button id="file-save" hidden title="Save your edits (⌘S)">Save</button><button id="file-close" class="icon" aria-label="Close file" title="Close file"><span class="codicon codicon-close" aria-hidden="true"></span></button></header><div id="file-editor"></div><p id="file-problem" class="file-problem" hidden></p></section></main>
${chatJs}<script nonce="${nonce}" src="${escapeAttribute(panel.webview.asWebviewUri(vscode.Uri.joinPath(media, 'agent-activity.js')))}"></script><script type="module" nonce="${nonce}" src="${asset('review.js')}"></script></body></html>`;
    if (waitForComparison) await session.ready(); else session.ready().catch(() => {});
    // A reopened comparison may already be cached and emit no change event for its new panel.
    if (session.display) this.publish(session, session.display);
    return panel;
  }

  postChat(runId, message) {
    const found = this.panelFor(runId);
    found?.panel.webview.postMessage({ type: 'agentChatData', runId, message });
  }

  /** Called by the follow controller, or with `user: true` for an edit opened from the conversation. */
  reveal(runId, message) {
    const found = this.panelFor(runId);
    if (!found) return false;
    const entry = found.session.display?.entries.find(e => e.relPath === message.path);
    found.panel.webview.postMessage({ type: 'reveal', id: entry?.id, path: message.path, line: message.line, attribution: message.attribution, user: !!message.user });
    return true;
  }

  async deserializeWebviewPanel(panel, state) {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    (this.nativeRestorations ||= new Set()).add(pending);
    try {
      try {
        const target = state && typeof state.repository === 'string' ? await this.host.restore(state) : undefined;
        if (!target) throw new Error('The saved review has no matching Overseer run. Select a run in the Overseer view to open its review.');
        const existing = this.panelFor(target.runId);
        if (existing) {
          existing.panel.dispose();
          // Disposal can arrive later. Remove the old binding before creating its replacement.
          if (this.panels.get(existing.session) === existing.panel) { this.editing.close(existing.session); this.panels.delete(existing.session); this.syncPoll(); }
          this.releaseComparison(existing.session);
        }
        const session = this.sessionFor(target);
        const shown = state.followPresentation;
        if (shown && typeof shown.runId === 'string' && shown.runId === target.runId && typeof shown.path === 'string') session.followShown = {
          runId: target.runId, path: shown.path, source: shown.source === 'user' ? 'user' : 'agent',
          inferred: shown.source !== 'user' && shown.inferred !== false, paused: this.host.view?.(target.runId) === 'follow',
        };
        await this.attach(session, panel);
      } catch (error) {
        // The standalone app: a saved Agent view with no run to show would hold the Agent view's fixed
        // slot with a dead page (opening an agent then did not show it); it closes instead, and the slot
        // shows the empty inspection. A known run whose worktree is gone still explains itself below.
        if (!error.runTitle && require('../../src/standalone').isStandaloneApp(vscode.env.appName)) { panel.dispose(); return; }
        // Explain instead of failing (for example a worktree that was cleaned up since).
        panel.webview.options = { enableScripts: false, localResourceRoots: [] };
        if (error.runTitle) panel.title = `Agent: ${error.runTitle} (unavailable)`;
        panel.webview.html = `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"></head><body style="font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:16px"><h2 style="font-size:1.1em">Review unavailable</h2><p id="restore-error">${escapeAttribute(Plain.failure(error, 'This agent\'s review could not be opened.'))}</p></body></html>`;
      }
    } finally {
      this.nativeRestoreEpoch = (this.nativeRestoreEpoch || 0) + 1;
      this.nativeRestorations.delete(pending); finish();
    }
  }

  releaseComparison(session) {
    let owned = false;
    for (const [key, value] of this.sessions) if (value === session) { this.sessions.delete(key); owned = true; }
    if (!owned) return;
    this.activities.get(session)?.feed.dispose(); this.activities.delete(session);
    for (const subscription of this.sessionSubscriptions.get(session) || []) subscription.dispose();
    this.sessionSubscriptions.delete(session); session.dispose();
  }

  releaseSession(runId) {
    this.presentations.dropRun(runId);
    for (const session of [...this.sessions.values()]) if (session.overseer?.runId === runId) {
      this.panels.get(session)?.dispose();
      this.releaseComparison(session);
    }
  }

  dispose() {
    for (const subscriptions of this.sessionSubscriptions.values()) for (const subscription of subscriptions) subscription.dispose();
    this.sessionSubscriptions.clear();
    this.disposed = true; clearInterval(this.poll); this.poll = undefined; this.presentations.clear();
    for (const panel of this.panels.values()) panel.dispose();
    this.closeShells();
    for (const session of this.sessions.values()) session.dispose();
    this.subscriptions.forEach(d => d.dispose());
    this.sessions.clear(); this.panels.clear();
  }
}
module.exports = { surfaceFiles, surfaceFile, ReviewManager };
