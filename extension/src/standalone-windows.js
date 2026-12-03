// Standalone presentation only. Code OSS owns editor transfer, dirty buffers and auxiliary windows.
// Every detached view remains in the same extension host and uses the same daemon/model instance.
const vscode = require('vscode');
const fs = require('fs');
const net = require('net');
const { standaloneWindowOwner } = require('./standalone');
const KEY = 'overseer.standalone.windows';
// The Agent view (VIEW, 'agentview') is the per-agent surface with Audit, Follow, Diffs and Chat. Popped
// out, it is one native window for the selected Agent's Agent view (and the editors it opens); it
// follows the selected Agent, and its display and size belong to the window, not to one Agent.
const VIEW = 'agentview';
// The main window's fixed slots, left to right: Agent view | Agent grid | Overseer chat. A piece popped out leaves its slot; the others keep their order and share its space.
const SLOTS = ['agentView', 'grid', 'chat'];
// The share of the main window's editor area each piece takes by default; with the Agent view and
// Overseer chat alone this is the shared default split (two thirds, one third). The owner can drag
// the dividers between the slots: their widths are remembered per workspace as these same weights (WIDTHS), so the pieces in
// main always share it in the owner's proportions, whatever the window's width, after a restart and
// after a pop-out and Send back. Reset Overseer Layout forgets them.
const WEIGHT = { agentView: 0.66, grid: 0.4, chat: 0.34 };
const WIDTHS = KEY + '.widths';
// No piece is squeezed to nothing: the narrowest each slot may be, in pixels.
const MIN_WIDTH = { agentView: 360, grid: 280, chat: 280 };
const total = values => values.reduce((sum, value) => sum + value, 0);
/**
 * Each piece's width in an editor area `width` px wide: its weight's share, raised to its minimum
 * (the others give that up in proportion). At `width` <= 10 these are plain fractions, no minimums.
 */
function fitWidths(pieces, weights, width = 1) {
  const w = pieces.map(piece => Math.max(0.01, Number(weights[piece]) || WEIGHT[piece] || 0.3));
  if (!(width > 10)) return w.map(x => width * x / total(w));
  const mins = pieces.map(piece => MIN_WIDTH[piece] || 0);
  // Too narrow for every minimum: each gets its minimum's share.
  if (total(mins) >= width) return mins.map(m => width * m / total(mins));
  const fixed = new Set(), sizes = [...w];
  for (;;) {
    const free = pieces.map((_, i) => i).filter(i => !fixed.has(i));
    const rest = width - total([...fixed].map(i => mins[i])), freeWeight = total(free.map(i => w[i]));
    for (const i of fixed) sizes[i] = mins[i];
    for (const i of free) sizes[i] = rest * w[i] / freeWeight;
    const low = free.filter(i => sizes[i] < mins[i]);
    if (!low.length) return sizes;
    for (const i of low) fixed.add(i);
  }
}
/** Remembered weights, or the defaults: only finite positive numbers for known pieces count. */
function savedWidths(state) {
  const saved = state?.get?.(WIDTHS), out = { ...WEIGHT };
  if (saved && typeof saved === 'object') for (const piece of Object.keys(WEIGHT)) if (Number.isFinite(saved[piece]) && saved[piece] > 0) out[piece] = saved[piece];
  return out;
}
/** Whether two lists of pixel widths agree within `px` each. */
const sameSizes = (a, b, px) => !!a && !!b && a.length === b.length && a.every((size, i) => Math.abs(size - b[i]) <= px);
const agentRole = role => typeof role === 'string' && (role === VIEW || role.startsWith('agent:'));
// The Agent Chat window ('agentchat') is the selected Agent's own Chat (its Agent view's Chat tab),
// on its own beside the Agent view and Overseer's chat. It follows the selected Agent too.
const CHAT = 'agentchat';
/** What the owner calls each piece: never its role name ('agentview', 'agentchat'). */
const pieceTitle = (role, model) => role === VIEW ? 'Agent view' : role === 'grid' ? 'Agent grid' : role === 'overseer' ? 'Overseer chat' : role === CHAT ? 'Agent chat'
  : String(role || '').startsWith('agent:') ? `Agent: ${model?.run(role.slice(6))?.title || 'Agent'}` : String(role || '').startsWith('tool:') ? role.slice(5) : 'Overseer window';
const viewTypeFor = role => role === 'overseer' ? 'overseer.center' : role === 'grid' ? 'overseer.grid' : role === CHAT ? 'overseer.agentChat' : 'overseer.review';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Tool windows' pages (each a window of its own, never a slot), as the workbench restores them.
const TOOL_VIEW_TYPES = ['overseer.pairing', 'overseer.mods', 'overseer.voicePack', 'overseer.compatibility'];

class StandaloneWindows {
  constructor({ context, center, grid, review, model, arrangement, log, viewChanges, chrome, outputs }) {
    Object.assign(this, { context, center, grid, review, model, arrangement, log, viewChanges, chrome });
    this.agentChat = new (require('./standalone-agent-chat').AgentChatWindow)({ context, outputs, model, log });
    // The owner closed the Agent Chat window itself: it is back in the Chat tab. A view that Code OSS
    // recreates while moving it presents itself again at once, so only a lasting close counts.
    this.agentChat.onClosed = () => setTimeout(() => {
      if (this.agentChat.panel || this.chatReturning || this.restoring || !this.roles.has(CHAT)) return;
      this.roles.delete(CHAT); this.save(); this.request('forget', { role: CHAT }).catch(() => {});
      this.log('standalone windows: the Agent chat window closed; the chat is back in its Chat tab');
    }, 1500);
    this.owner = standaloneWindowOwner(context);
    this.roles = new Set(context.workspaceState.get(KEY, []));
    this.agentViewRun = context.workspaceState.get(KEY + '.agentView');
    this.originalLayout = context.workspaceState.get(KEY + '.layout');
    this.agentViewPinned = false; // The Agent view window always follows the selected Agent (no Pin).
    this.operation = Promise.resolve();
    arrangement.detachedRun = id => this.roles.has(`agent:${id}`) || this.agentViewShows(id);
    // Following: every Agent selection shows in the Agent view window, and main keeps the conversation.
    arrangement.detachedAgentView = () => this.roles.has(VIEW) && !this.agentViewPinned;
    arrangement.agentViewShows = id => this.agentViewShows(id);
    arrangement.followAgentView = (id, options) => this.followAgentView(id, options);
    arrangement.agentViewClosed = id => this.agentViewClosed(id);
    arrangement.followChat = id => this.followChat(id);
    arrangement.detachedCenter = () => this.roles.has('overseer');
    arrangement.detachedGrid = () => this.roles.has('grid');
    // The main window's fixed slots: opening a piece never puts it in another piece's slot.
    arrangement.agentViewColumn = conversation => this.agentViewColumn(conversation);
    arrangement.slotGeometry = () => this.slotGeometryNow();
    // AC-66: an Agent view slot left empty goes, so Overseer chat (and the grid) take its width.
    arrangement.closeEmptyGroups = () => this.closeEmptySlots();
    arrangement.gridSlot = () => this.slotColumn('grid');
    arrangement.placeGrid = options => this.enqueue(() => this.showGrid(options), { propagate: true });
    arrangement.detachedGroup = group => [...this.roles].some(role => this.panel(role)?.viewColumn === group.viewColumn) || this.toolGroup(group);
    context.subscriptions.push(this);
    this.watchIdentityReady();
    const run = action => (...args) => this.invoke(action, args);
    for (const [command, action] of Object.entries({ detach: 'detach', detachOverseer: 'detachOverseer', detachGrid: 'detachGrid', detachAgent: 'detachAgent', rejoin: 'rejoin', move: 'move', reset: 'reset', cycle: 'cycle',
      popOutAgentView: 'popOutAgentView', popOutAgentChat: 'popOutAgentChat', returnAgentChat: 'returnAgentChat', returnAgentView: 'returnAgentView', returnChat: 'returnChat', returnGrid: 'returnGrid', returnAgent: 'returnAgent', popOut: 'popOut', sendBack: 'sendBack' }))
      context.subscriptions.push(vscode.commands.registerCommand(`overseer.windows.${command}`, run(action)));
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(event => {
      // A view revealed or restored gets this window's identity again (coalesced).
      clearTimeout(this.restamp); this.restamp = setTimeout(() => this.broadcast(), 200);
      if (this.restoring) return;
      for (const tab of event.closed) {
        const role = this.roleForTab(tab);
        if (role && this.roles.has(role) && !this.panel(role)) { this.roles.delete(role); this.save(); this.request('forget', { role }).catch(() => {}); }
      }
    }));
    this.status = vscode.window.createStatusBarItem('overseer.windows', vscode.StatusBarAlignment.Left, 44);
    this.status.name = 'Overseer windows'; this.status.text = '$(multiple-windows) Windows';
    this.status.tooltip = 'Pop out or send back the Agent view, the Agent grid or Overseer chat'; this.status.command = 'overseer.windows.menu';
    context.subscriptions.push(this.status, vscode.commands.registerCommand('overseer.windows.menu', () => this.menu()));
    context.subscriptions.push(vscode.commands.registerCommand('overseer.standalone.installVsix', () => this.enqueue(() => require('./standalone-extensions').installLocalVsix())));
    require('./standalone-update').registerUpdates(context, this.review.client, log);
    // A tool window open when the app quit (Phone Access, Mods, Extension compatibility) is not
    // brought back: without a serializer the workbench restored its window as an empty editor group
    // (an extra blank 1024×768 "Overseer" window with only Lock Group and Close Group). Restored, its page is closed at once, which closes its window, and any
    // window left empty is closed as a leftover. Opening the tool again makes a fresh window.
    for (const type of TOOL_VIEW_TYPES) context.subscriptions.push(vscode.window.registerWebviewPanelSerializer(type, { deserializeWebviewPanel: panel => this.dropRestoredTool(panel) }));
    context.subscriptions.push(vscode.commands.registerCommand('overseer.standalone.compatibility', () => {
      const native = process.env.OVERSEER_NATIVE_ROOT;
      if (!native) return;
      // A window of its own, like Mods: never a slot of the main window.
      return this.openTool('compatibility', 'Extension compatibility', column => {
        const panel = vscode.window.createWebviewPanel('overseer.compatibility', 'Extension compatibility', { viewColumn: column, preserveFocus: false }, { enableScripts: false });
        const owner = require('./standalone').standalonePresentationOwner(this.context);
        panel.webview.html = fs.readFileSync(require('path').join(native, 'compatibility.html'), 'utf8');
        return panel;
      });
    }));
    vscode.commands.executeCommand('setContext', 'overseer.standalone', true);
    this.agentViewContext();
    if (process.env.OVERSEER_NATIVE_BRIDGE) this.watchWidths();
  }
  /** A tool window (Mods, Pair a Phone, Extension compatibility, Settings): always its own native
   * window with the system window buttons, never a slot of the main window. Closing it is the way
   * out; the main window's three pieces never move. Opening it again focuses the open window.
   * create(viewColumn) makes the tool's webview in the new window's editor group and returns it. */
  openTool(tool, title, create) { return this.enqueue(() => this.toolWindow(tool, title, create), { propagate: true }); }
  async toolWindow(tool, title, create) {
    if (!/^[a-z-]+$/.test(tool)) throw new Error('Unknown Overseer tool window.');
    this.tools ||= new Map();
    const role = `tool:${tool}`, open = this.tools.get(tool);
    if (open) {
      let alive = false; try { void open.visible; alive = true; } catch {}
      if (alive) { await this.request('focus', { role }).catch(() => open.reveal(open.viewColumn, false)); return open; }
      this.tools.delete(tool);
    }
    // A new empty native window of this workspace: its editor group receives the tool, so the
    // main window's slots are not touched at all.
    const before = new Set(vscode.window.tabGroups.all);
    await this.real('workbench.action.newEmptyEditorWindow');
    let group;
    for (let i = 0; i < 60 && !group; i++) {
      group = vscode.window.tabGroups.all.find(g => !before.has(g));
      if (!group) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!group) throw new Error(`${title} could not open its own window. Nothing in the main window changed.`);
    const panel = await create(group.viewColumn);
    this.tools.set(tool, panel);
    panel.onDidDispose(() => { if (this.tools.get(tool) === panel) this.tools.delete(tool); this.request('forget', { role }).catch(() => {}); this.toolClosed?.(tool); });
    // The coordinator names the window, restores its saved display and size, and remembers changes.
    let bound = await this.request('bind', { role, title }).catch(error => ({ error }));
    for (let i = 0; i < 32 && !bound.detached; i++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      bound = await this.request('bind', { role, title }).catch(error => ({ error }));
    }
    if (!bound.detached) this.log(`standalone windows: ${title} opened in its own window, which the coordinator has not confirmed yet${bound.error ? ': ' + bound.error.message : ''}`);
    return panel;
  }
  /** A tool's page restored by the workbench after a relaunch: closed, and its window with it. */
  async dropRestoredTool(panel) {
    try { panel.dispose(); } catch {}
    this.log?.(`standalone windows: ${panel.title || 'a tool window'} was open when the app quit; it is not brought back`);
    // The page's window closes with its last editor; one left empty is a leftover. Closed once the
    // launch's restore is over, so a window still being restored is never judged half-made.
    await this.settled();
    const closed = await this.request('closeStray').catch(() => 0);
    if (closed) this.log?.(`standalone windows: closed ${closed} empty leftover window(s)`);
  }
  /** Whether this editor group is a tool window's own (never one of the main window's slots). */
  toolGroup(group) {
    for (const panel of (this.tools || new Map()).values()) { try { if (panel.viewColumn === group.viewColumn) return true; } catch {} }
    return (!!this.settingsGroup && group === this.settingsGroup || !!this.documentGroup && group === this.documentGroup) && vscode.window.tabGroups.all.includes(group);
  }
  /** Code OSS's Settings, asked for by an Overseer control: in a window of its own, never a slot. */
  openSettingsWindow(query) {
    return this.enqueue(async () => {
      const settingsTab = () => { const tab = vscode.window.tabGroups.activeTabGroup?.activeTab; return tab && !tab.input && /settings/i.test(tab.label) ? tab : undefined; };
      // Already open in its own window: it shows the new search there.
      if (this.settingsGroup && vscode.window.tabGroups.all.includes(this.settingsGroup)) {
        await this.focusGroup(this.settingsGroup).catch(() => {});
        await vscode.commands.executeCommand('workbench.action.openSettings', query); return;
      }
      const before = new Set(vscode.window.tabGroups.all);
      await vscode.commands.executeCommand('workbench.action.openSettings', query);
      for (let i = 0; i < 60 && !settingsTab(); i++) await new Promise(resolve => setTimeout(resolve, 50));
      if (!settingsTab()) return;
      // Settings moves straight into a window of its own; the main window keeps its slots.
      await this.real('workbench.action.moveEditorToNewWindow');
      let group;
      for (let i = 0; i < 60 && !(group = vscode.window.tabGroups.all.find(g => !before.has(g) && g.tabs.some(t => !t.input && /settings/i.test(t.label)))); i++) await new Promise(resolve => setTimeout(resolve, 50));
      this.settingsGroup = group;
      await this.fixedLayout();
    }, { propagate: true });
  }
  /**
   * A file Overseer shows on its own (Show Daemon Log: the standalone app has no Output panel; Show
   * Harness Capabilities' read-only page): in a window of its own, never a slot, scrolled to its end
   * unless `end` is false. Asked again, that window comes forward.
   */
  openDocumentWindow(uri, { end = true } = {}) {
    return this.enqueue(async () => {
      const key = uri.toString(), holds = group => !!group && vscode.window.tabGroups.all.includes(group) && group.tabs.some(t => t.input?.uri?.toString() === key);
      const toEnd = editor => {
        if (!end) return;

        const last = editor.document.lineCount;
        editor.revealRange(new vscode.Range(last, 0, last, 0), vscode.TextEditorRevealType.Default);
      };
      if (holds(this.documentGroup)) {
        await this.focusGroup(this.documentGroup).catch(() => {});
        toEnd(await vscode.window.showTextDocument(uri, { viewColumn: this.documentGroup.viewColumn, preview: false })); return;
      }
      const before = new Set(vscode.window.tabGroups.all);
      toEnd(await vscode.window.showTextDocument(uri, { preview: false }));
      await this.real('workbench.action.moveEditorToNewWindow');
      let group;
      for (let i = 0; i < 60 && !(group = vscode.window.tabGroups.all.find(g => !before.has(g) && holds(g))); i++) await new Promise(resolve => setTimeout(resolve, 50));
      this.documentGroup = group;
      this.documentTitle = require('path').basename(uri.fsPath);
      await this.fixedLayout();
    }, { propagate: true });
  }
  /** A window that is a tool's own (Settings and a shown document have no page identity, only a title). */
  toolTitle(title) {
    const t = String(title || '');
    return (/Settings/.test(t) && !!this.settingsGroup && vscode.window.tabGroups.all.includes(this.settingsGroup)) ||
      (!!this.documentTitle && t.includes(this.documentTitle) && !!this.documentGroup && vscode.window.tabGroups.all.includes(this.documentGroup));
  }
  /** Tool windows open now, by name (tests and Where am I). */
  openTools() { return [...(this.tools || new Map()).keys()]; }
  agentViewShows(id) { return !!id && !!this.roles?.has(VIEW) && this.agentViewRun === id; }
  chatShows(id) { return !!id && !!this.roles?.has(CHAT) && this.agentChat?.runId === id; }
  agentViewContext() {
    this.broadcast?.();
    vscode.commands.executeCommand('setContext', 'overseer.agentViewPoppedOut', this.roles.has(VIEW));
    vscode.commands.executeCommand('setContext', 'overseer.agentViewPinned', this.roles.has(VIEW) && this.agentViewPinned);
  }
  async saveAgentView() {
    this.agentViewContext();
    await this.context.workspaceState.update(KEY + '.agentView', this.agentViewRun);
    await this.context.workspaceState.update(KEY + '.agentViewPinned', this.agentViewPinned);
  }
  enqueue(operation, { propagate = false } = {}) {
    // While an operation is queued or running, slot widths are in flux: none is taken for the owner's.
    this.busy = (this.busy || 0) + 1;
    const next = this.operation.catch(() => {}).then(operation);
    next.then(() => { this.busy--; }, () => { this.busy--; });
    this.operation = next;
    if (propagate) return next; // Internal transactions must fail closed before changing main.
    return next.catch(error => { this.log('standalone windows: ' + error.message + (/disposed/i.test(error.message) ? ' ' + String(error.stack || '').split('\n').slice(1, 6).join(' | ') : '')); vscode.window.showWarningMessage(`Overseer windows: ${error.message}`); });
  }
  /** The window operations queued so far, finished (failed ones included). */
  settled() { return this.operation.catch(() => {}); }
  invoke(action, args = []) {
    // Capture the intended window before a previous asynchronous arrangement changes focus.
    const target = !args.length && ['detach', 'rejoin', 'move'].includes(action) ? this.targetRole().then(role => ({ args: [role || null] }), error => ({ error })) : Promise.resolve({ args });
    // A selection still arranging its views (an Agent picked just before Detach) finishes first:
    // detaching beside it moved the conversation into the first Agent's window and lost that
    // Agent. Waited for outside this queue, so a view change that itself waits on a window
    // operation (Reset Layout) never deadlocks with it.
    const settled = Promise.resolve(this.viewChanges?.()).catch(() => {});
    return settled.then(() => this.enqueue(async () => { const captured = await target; if (captured.error) throw captured.error; return this[action](...captured.args); }));
  }
  /** R13: whether a quick input (the command palette, Quick Open, an input box) is open in this workspace's focused window. */
  quickInputOpen() { return this.request('quickInput').then(open => open === true, () => false); }
  save() { this.agentViewContext(); this.broadcast(); return this.context.workspaceState.update(KEY, [...this.roles]); }
  /** Each piece's own Pop out / Send back button shows whether that piece is in its own window. */
  broadcast() {
    // Each page is also re-stamped with this window's identity now: a view restored from an earlier
    // session never keeps an identity the window no longer has.
    const owner = require('./standalone').standalonePresentationOwner(this.context);
    const post = (panel, out, extra) => { try { panel?.webview.postMessage({ type: 'overseerWindow', out, owner, ...extra }).then(undefined, () => {}); } catch {} };
    try {
      post(this.center?.panel, this.roles.has('overseer'));
      post(this.grid?.panel, this.roles.has('grid'));
      // An Agent's Chat tab shows that its chat is out, in the Agent Chat window, rather than a second copy.
      for (const [session, panel] of this.review?.manager?.panels || []) post(panel, this.agentViewShows(session.overseer?.runId), { chatOut: this.chatShows(session.overseer?.runId) });
    } catch {}
  }
  request(method, args = {}) {
    return new Promise((resolve, reject) => {
      let bridge;
      try { bridge = JSON.parse(fs.readFileSync(process.env.OVERSEER_NATIVE_BRIDGE, 'utf8')); }
      catch { reject(new Error('This build has no native window coordinator. Use the packaged standalone app.')); return; }
      const connection = net.createConnection(bridge.socket); let buffer = '', done = false;
      const finish = (error, result) => { if (done) return; done = true; connection.destroy(); error ? reject(error) : resolve(result); };
      connection.setEncoding('utf8'); connection.setTimeout(5000, () => finish(new Error('The native window coordinator did not answer. Your views stay open.')));
      connection.on('error', error => finish(error));
      // The Agent view window is presented by whichever Agent it shows now.
      const runId = args.role === VIEW ? this.agentViewRun : undefined;
      connection.on('connect', () => connection.write(JSON.stringify({ ...args, ...(runId ? { runId } : {}), method, owner: this.owner, token: bridge.token }) + '\n'));
      connection.on('data', chunk => {
        buffer += chunk; if (buffer.length > 65536) return finish(new Error('Invalid window response.'));
        if (!buffer.includes('\n')) return;
        try { const result = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))); finish(result.error ? new Error(result.error) : null, result.result); } catch (error) { finish(error); }
      });
      connection.on('end', () => { if (!done) finish(new Error('The native window connection closed. Your views stay open.')); });
    });
  }
  runFor(role) { return role === VIEW ? this.agentViewRun : role === CHAT ? this.agentChat.runId : role.slice(6); }
  panel(role) {
    const panel = role === 'overseer' ? this.center.panel : role === 'grid' ? this.grid.panel : role === CHAT ? this.agentChat.panel : this.review.manager.panelFor(this.runFor(role))?.panel;
    // A panel VS Code already disposed (a replaced preview tab) throws "Webview is disposed" on
    // every property: it is no panel at all, so the Agent's view is opened or found again.
    try { void panel?.visible; return panel; } catch { return undefined; }
  }
  roleForTab(tab) {
    const type = tab?.input?.viewType || '';
    if (type.endsWith('overseer.center') && (!this.center.isPrimaryTab || this.center.isPrimaryTab(tab))) return 'overseer';
    if (type.endsWith('overseer.grid')) return 'grid';
    if (type.endsWith('overseer.agentChat')) return CHAT;
    if (type.endsWith('overseer.review')) {
      let matches = [...this.review.manager.panels].filter(([, panel]) => panel.viewColumn === tab.group?.viewColumn && panel.title === tab.label);
      if (matches.length > 1 && tab === tab.group?.activeTab) matches = matches.filter(([, panel]) => panel.active);
      if (matches.length === 1) { const id = matches[0][0].overseer.runId; return this.agentViewShows(id) || this.poppingAgentView === id ? VIEW : `agent:${id}`; }
    }
  }
  async focusGroup(group) {
    // Numbered commands stop at eight, and "focus the first editor group" and "focus next group"
    // stay inside the ACTIVE window: with a popped-out window active they never reached the main
    // window's groups, so a piece sent back stayed in its neighbour's group (standalone-popout-
    // restart beside other work). Step within the active window first; if the group is not there,
    // switch to the main window (the workbench's own command) and step from its first group.
    const groups = vscode.window.tabGroups;
    if (groups.activeTabGroup === group) return;
    if (!groups.all.includes(group)) throw new Error('That editor group is no longer open. Its views stay in place.');
    const deadline = Date.now() + 1500 + 250 * groups.all.length;
    // One command, then the TabGroups update it causes (separate IPC messages): never a sleep.
    const step = async command => {
      const before = groups.activeTabGroup;
      let finish, timer, subscription;
      const observed = new Promise(resolve => { finish = resolve; });
      const check = () => { if (groups.activeTabGroup !== before || groups.activeTabGroup === group) finish(true); };
      try {
        subscription = groups.onDidChangeTabGroups?.(check);
        timer = setTimeout(() => finish(false), Math.max(0, Math.min(deadline - Date.now(), 1000)));
        await vscode.commands.executeCommand(command);
        check();
        return await observed;
      } finally { clearTimeout(timer); subscription?.dispose(); }
    };
    const walk = async () => {
      const seen = new Set([groups.activeTabGroup]);
      while (groups.activeTabGroup !== group && Date.now() < deadline) {
        if (!(await step('workbench.action.focusNextGroup')) || seen.has(groups.activeTabGroup)) return;
        seen.add(groups.activeTabGroup);
      }
    };
    await walk();
    if (groups.activeTabGroup !== group && Date.now() < deadline) {
      await step('workbench.action.switchToMainWindow');
      if (groups.activeTabGroup !== group) await step('workbench.action.focusFirstEditorGroup');
      await walk();
    }
    if (groups.activeTabGroup !== group) throw new Error('That editor group could not receive focus. Its views and buffers stay open.');
  }
  current() {
    const group = vscode.window.tabGroups.activeTabGroup;
    const direct = this.roleForTab(group.activeTab); if (direct) return direct;
    // A normal code/dirty tab still belongs to its one native role. Window actions must work
    // from that editor too, without borrowing another window's globally selected Agent.
    const roles = [...new Set((group.tabs || []).map(tab => this.roleForTab(tab)).filter(Boolean))];
    return roles.length === 1 ? roles[0] : undefined;
  }
  async commandAgent() {
    const native = await this.request('current');
    if (native === VIEW && this.roles.has(native)) return this.agentViewRun;
    if (native === 'agentchat' && this.roles.has(native)) return this.agentChat.runId;
    if (native?.startsWith('agent:') && this.roles.has(native)) return native.slice(6);
    if (native === 'main') return this.focusedAgent();
    if ((native === 'overseer' || native === 'grid') && this.roles.has(native)) return undefined;
    throw new Error('The focused window has not confirmed its Agent identity. Your editors stay open.');
  }
  async targetRole() {
    const role = this.current(); if (role) return role;
    // A code-only split has no Agent webview in its own group. Ask the authenticated native
    // coordinator for this workspace's ACTUAL focused window, never infer it from file paths
    // or another window's globally selected Agent. An unrecognized window has no role.
    const native = await this.request('current');
    return this.roles.has(native) ? native : undefined;
  }
  focusedAgent() {
    const group = vscode.window.tabGroups.activeTabGroup, tab = group.activeTab;
    const entries = [...this.review.manager.panels].filter(([session, panel]) => {
      const actual = this.roleGroup('agent:' + session.overseer?.runId);
      return actual ? actual === group : group.viewColumn !== undefined && panel.viewColumn === group.viewColumn;
    });
    if (/overseer\.review$/.test(tab?.input?.viewType || '')) {
      const active = entries.find(([, panel]) => panel.active && panel.title === tab.label);
      return active?.[0].overseer?.runId || (entries.length === 1 ? entries[0][0].overseer?.runId : undefined);
    }
    const editor = vscode.window.activeTextEditor;
    if (editor?.document.uri.scheme === 'file' && entries.length === 1) {
      const path = require('path'), root = entries[0][0].repo.rootUri.fsPath, relative = path.relative(root, editor.document.uri.fsPath);
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return entries[0][0].overseer?.runId;
    }
    return undefined;
  }
  async ensure(role, { tolerateFocus = false } = {}) {
    if (role === 'overseer') { if (!this.center.panel) await this.center.open({ column: vscode.ViewColumn.One }); }
    else if (role === 'grid') { if (!this.grid.panel) await this.grid.open({ column: this.roles.has('grid') ? vscode.ViewColumn.Beside : await this.slotColumn('grid') }); this.grid.setMode('grid'); }
    else if (role === CHAT) {
      const id = this.agentChat.runId; if (!id || !this.model.run(id)) throw new Error('That agent is no longer available.');
      if (!this.agentChat.panel) this.agentChat.open(id, { viewColumn: vscode.ViewColumn.Beside }); else this.agentChat.show(id);
    }
    else {
      const id = this.runFor(role); if (!id || !this.model.run(id)) throw new Error('That agent is no longer available.');
      if (!this.panel(role)) {
        const title = `Agent: ${this.model.run(id).title || 'Agent'}`;
        const candidates = vscode.window.tabGroups.all.flatMap(group => group.tabs.map((tab, index) => ({ tab, group, index }))).filter(x => x.tab.label === title && /overseer\.review$/.test(x.tab.input?.viewType || ''));
        for (const saved of candidates) {
          await this.focusGroup(saved.group);
          await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', saved.index);
          if (this.review.manager.nativeRestorations?.size) await Promise.all([...this.review.manager.nativeRestorations]);
          // Equal user titles do not identify an actor. Hydrate the actual serialized input and
          // only use the requested run's panel, never the first matching title or a new duplicate.
          if (this.panel(role)) break;
        }
        if (candidates.length && !this.panel(role)) throw new Error(`${title} is still restoring. Its saved views stay in place.`);
      }
      if (!this.panel(role)) await this.review.open(id, { viewColumn: vscode.ViewColumn.Beside });
    }
    const panel = this.panel(role); if (!panel) throw new Error('That view could not be opened.');
    // A newly opened visible panel already has its target group. Revealing it again before its
    // view-state event arrives can use a stale column and pull an auxiliary editor back to main.
    // Returning a window moves the view itself, so it does not need the focus a hidden or
    // background window may refuse; every other use does.
    if (!panel.visible) { try { await this.focusPanel(role, panel); } catch (error) { if (!tolerateFocus) throw error; } }
    const ready = () => role === 'overseer' ? this.center.identityReady : role === 'grid' ? this.grid.identityReady : role === CHAT ? this.agentChat.identityReady : this.review.manager.identityReady?.has(panel);
    if (!ready()) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`${panel.title} is still restoring. Its existing view stays open.`)), 10000);
      const finish = error => { clearTimeout(timer); messages.dispose(); closed.dispose(); error ? reject(error) : resolve(); };
      const messages = panel.webview.onDidReceiveMessage(message => { if (message?.type === 'ready') finish(); });
      const closed = panel.onDidDispose(() => finish(new Error('The view closed while it was restoring.')));
      if (ready()) finish();
    });
    return panel;
  }
  async focusPanel(role, panel) {
    const group = this.roleGroup(role);
    if (!group) throw new Error(`${panel.title} has no unambiguous editor group yet. Its existing view stays open.`);
    await this.focusGroup(group);
    const type = viewTypeFor(role);
    const candidates = group.tabs.map((tab, index) => ({ tab, index })).filter(({tab}) => (tab.input?.viewType || '').endsWith(type) && (!agentRole(role) || tab.label === panel.title));
    if (candidates.length === 1) await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', candidates[0].index);
    else if (candidates.length > 1) { if (role === 'overseer') await this.center.reveal(group.viewColumn, false); else panel.reveal(group.viewColumn, false); }
    else throw new Error(`${panel.title} is no longer in its editor group. Its other buffers stay open.`);
    if (vscode.window.tabGroups.activeTabGroup !== group) throw new Error('The intended editor group did not receive focus. No view was transferred.');
    // A newly created panel can report active before Code OSS changes its actual active group.
    // Explicit group/input commands select the move target; keep it pinned before another opens.
    await vscode.commands.executeCommand('workbench.action.keepEditor');
    return group;
  }
  watchIdentityReady() {
    for (const [source, roleFor] of [[this.center, () => 'overseer'], [this.grid, () => 'grid'], ...(this.agentChat ? [[this.agentChat, () => CHAT]] : []), [this.review.manager, id => this.agentViewShows(id) || this.poppingAgentView === id ? VIEW : `agent:${id}`]]) {
      const previous = source.onNativeIdentityReady;
      const listener = id => {
        previous?.(id);
        setTimeout(() => this.broadcast(), 0);
        const role = roleFor(id);
        return this.enqueue(() => this.roles.has(role) ? this.adoptPresented(role) : this.request('register', { role }));
      };
      source.onNativeIdentityReady = listener;
      this.context.subscriptions.push({ dispose: () => { if (source.onNativeIdentityReady === listener) source.onNativeIdentityReady = previous; } });
    }
  }
  async adoptPresented(role) {
    // Ready is actual surface readiness, not a focus request or a reason to recreate a panel.
    // A late serializer must still reconcile after an earlier role's hydration was refused.
    if (!this.roles.has(role)) return undefined;
    return this.bindPresented(role);
  }
  bindPresented(role) {
    const panel = this.panel(role);
    const title = role === VIEW ? this.agentViewTitle() : role === CHAT ? this.agentChat.title() : panel?.title || (role === 'overseer' ? 'Overseer conversation' : role === 'grid' ? 'Agent grid' : `Agent: ${this.model.run(role.slice(6))?.title || 'Agent'}`);
    return this.request('bind', { role, title });
  }
  async detach(role = this.current()) {
    if (!role) throw new Error('Focus Overseer, Agent grid or an Agent pane first.');
    // Restored native editor parts already exist before the extension host has reconciled
    // its panels/groups. Adopt the ACTUAL matching document before any focus-dependent API.
    const restored = this.roles.has(role) ? await this.bindPresented(role) : undefined;
    if (restored?.detached) {
      this.roles.add(role); await this.save();
      if (!this.restoring) await this.request('focus', { role });
      return;
    }
    const panel = await this.ensure(role);
    const sourceGroup = await this.focusPanel(role, panel);
    const title = role === VIEW ? this.agentViewTitle() : panel.title;
    const already = await this.request('bind', { role, title });
    if (already.detached) { this.roles.add(role); await this.save(); await this.request('focus', { role }); return; }
    const prepared = await this.request('prepare', { role, title }); if (prepared.existing) return;
    if (!this.roles.size && !this.originalLayout) {
      this.originalLayout = await vscode.commands.executeCommand('vscode.getEditorLayout');
      await this.context.workspaceState.update(KEY + '.layout', this.originalLayout);
    }
    const transferGroup = sourceGroup && !sourceGroup.tabs.some(tab => {
      const other = this.roleForTab(tab);
      // An inactive same-title Agent can be ambiguous in the public Tab API. Move only the
      // explicitly revealed panel in that case; never carry an unidentified Agent along with it.
      return /overseer\.(review|center|grid)$/.test(tab.input?.viewType || '') && other !== role;
    });
    // Popping out again right after Send back: the chat could still be the active editor while the
    // Agent's reveal settles, and the move took the conversation. Move only the intended piece.
    for (let i = 0; i < 60 && this.roleForTab(vscode.window.tabGroups.activeTabGroup?.activeTab) !== role; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (i % 10 === 4) await this.focusPanel(role, this.panel(role) || panel).catch(error => this.log(`standalone windows: focusing ${role} before its move: ${error.message}`));
    }
    if (this.roleForTab(vscode.window.tabGroups.activeTabGroup?.activeTab) !== role) { await this.request('cancel').catch(() => {}); this.log(`standalone windows: ${role} is not the active editor (${this.tabIdentity(vscode.window.tabGroups.activeTabGroup?.activeTab)}); nothing moved`); throw new Error(`${title} did not take focus, so nothing was moved. Try Pop out again.`); }
    try {
      // Keep normal text editors, including dirty buffers, beside this Agent when they share its
      // group. Other independent Overseer views stay in their existing presentations.
      await this.real(transferGroup ? 'workbench.action.moveEditorGroupToNewWindow' : 'workbench.action.moveEditorToNewWindow');
      // Columns are renumbered when an empty source group disappears. A successful native move
      // can therefore keep the SAME column number. The authenticated coordinator owns the actual
      // native identity; use its result rather than misclassify and leave the Agent unprotected.
      // A moved webview can be recreated in its new window (VS Code disposes the old panel), and
      // the new one presents itself a moment later: look again for up to eight seconds.
      let bound = await this.request('bind', { role, title });
      // A busy Mac can take several seconds to present the moved view in its new window.
      for (let i = 0; i < 32 && !bound.detached; i++) {
        await new Promise(resolve => setTimeout(resolve, 250));
        bound = await this.request('bind', { role, title });
        // Code OSS can drop the move of a group it made a moment ago (a slot just made for the grid):
        // still in main after two seconds, the piece is moved once more.
        if (i === 7 && !bound.detached && this.stillInMain(role)) {
          this.log(`standalone windows: the ${pieceTitle(role, this.model)} was still in the main window; moving it again`);
          await this.focusPanel(role, this.panel(role) || panel).catch(() => {});
          await this.real('workbench.action.moveEditorToNewWindow');
        }
      }
      if (!bound.detached) throw new Error(`${title} could not move to its own native window. Its original view and buffers stay open.`);
      // The native move already focused its destination. A post-move positional reveal can
      // move the same editor straight back while extension-host columns are still stale.
      this.roles.add(role); await this.save();
    } finally { await this.request('cancel').catch(() => {}); }
  }
  detachOverseer() { return this.detach('overseer'); }
  detachGrid() { return this.detach('grid'); }
  async detachAgent(arg) {
    let id = typeof arg === 'string' ? arg : arg?.run?.id;
    if (!id) {
      const source = this.model.all || this.model.state;
      const archived = new Set((source.tasks || []).filter(task => task.archived_ms).map(task => task.id));
      const runs = (source.runs || []).filter(run => !archived.has(run.task_id) && !this.model.hidden?.has(run.task_id));
      const names = new Map(runs.map(run => [run.id, run.title || run.id]));
      const items = runs.sort((a, b) => (b.updated_ms || b.ended_ms || b.created_ms || 0) - (a.updated_ms || a.ended_ms || a.created_ms || 0) || a.id.localeCompare(b.id)).map(run => ({ id: run.id, label: run.title || run.id,
        description: [run.harness, run.status, run.parent_run_id && `Child of ${names.get(run.parent_run_id) || run.parent_run_id}`, run.swarm_membership?.role && `Swarm ${run.swarm_membership.role}`].filter(Boolean).join(' · ') }));
      id = (await vscode.window.showQuickPick(items, { title: 'Detach an Agent workspace', matchOnDescription: true }))?.id;
    }
    if (id) await this.detach(`agent:${id}`);
  }
  agentViewTitle() { return `Agent view: ${this.model.run(this.agentViewRun)?.title || 'Agent'}`; }
  /** One click: the selected Agent's Agent view (Audit, Follow, Diffs, Chat, its editing and the
   * editors beside it) moves into its own native window. Main keeps the grid and the conversation. */
  async popOutAgentView(arg) {
    const id = (typeof arg === 'string' && arg) || arg?.run?.id || this.arrangement.runId || this.focusedAgent();
    // Already out: this Agent goes into it (also when pinned, since the owner asked for this one).
    if (this.roles.has(VIEW)) { if (id) await this.retarget(id); return; }
    if (!id || !this.model.run(id)) throw new Error('Select an Agent first. Its Agent view then opens in its own window.');
    if (this.roles.has(`agent:${id}`)) throw new Error(`${this.model.run(id).title || 'That Agent'} already has its own window.`);
    const previous = this.agentViewRun;
    this.agentViewRun = id; this.poppingAgentView = id;
    try { await this.detach(VIEW); }
    catch (error) { this.agentViewRun = previous; throw error; }
    finally { this.poppingAgentView = undefined; }
    if (!this.roles.has(VIEW)) return;
    this.agentViewPinned = false; await this.saveAgentView();
    this.arrangement.runId = id;
  }
  /** One click in the Agent view's Chat tab: that Agent's Chat opens in its own native window.
   * The Agent view stays where it is, free to show Follow, Diffs or Audit beside it. */
  async popOutAgentChat(arg) {
    const id = (typeof arg === 'string' && arg) || arg?.run?.id || this.arrangement.runId || this.focusedAgent();
    if (this.roles.has(CHAT)) { if (id) this.followChat(id); await this.request('focus', { role: CHAT }).catch(() => {}); return; }
    if (!id || !this.model.run(id)) throw new Error("Select an Agent first. Its chat then opens in its own window.");
    const previous = this.agentChat.runId, opened = !this.agentChat.panel;
    this.agentChat.runId = id;
    try { await this.detach(CHAT); }
    catch (error) {
      // Nothing is left half-moved: a view made for this pop-out closes, and the Chat tab keeps the chat.
      if (opened && !this.roles.has(CHAT)) { this.chatReturning = true; try { this.agentChat.panel?.dispose(); } finally { this.chatReturning = false; } }
      if (!this.roles.has(CHAT)) this.agentChat.runId = previous;
      throw error;
    }
    if (this.roles.has(CHAT)) await this.fixedLayout();
  }
  /** The Agent Chat window follows the selected Agent: it shows that Agent's chat in place of the last. */
  followChat(id) {
    if (!id || !this.roles.has(CHAT) || !this.model.run(id) || this.agentChat.runId === id) return;
    this.agentChat.show(id);
    this.broadcast();
    this.request('title', { role: CHAT, title: this.agentChat.title() }).catch(() => {});
  }
  /** Send back: the Agent Chat window closes and its chat is the Agent view's Chat tab again. */
  async returnAgentChat() {
    if (!this.roles.has(CHAT)) return;
    const id = this.agentChat.runId;
    this.chatReturning = true;
    try {
      this.agentChat.panel?.dispose();
      // Its now-empty native window closes with the view; the coordinator lets go of it once it has.
      let released = false;
      for (let i = 0; i < 50 && !released; i++) { released = await this.request('forget', { role: CHAT }).catch(() => false); if (!released) await sleep(100); }
      if (!released) this.log('standalone windows: the Agent chat window is still closing');
      this.roles.delete(CHAT); await this.save();
    } finally { this.chatReturning = false; }
    if (id && this.model.run(id) && this.review.manager.panelFor(id)) await this.review.openAgentChat?.(id);
  }
  /** The Agent view window shows another Agent (the owner selected it), in place of the one it had. */
  followAgentView(id, options) { return this.enqueue(() => this.retarget(id, options), { propagate: true }); }
  async retarget(id, { follow } = {}) {
    if (!id || !this.roles.has(VIEW) || !this.model.run(id)) return;
    const current = this.panel(VIEW);
    if (this.agentViewRun === id) {
      if (current && follow !== undefined) await this.review.open(id, { viewColumn: current.viewColumn, preserveFocus: true, follow });
      return;
    }
    if (this.roles.has(`agent:${id}`)) return; // That Agent has its own pinned window already.
    const group = this.roleGroup(VIEW);
    if (!current || !group) { this.log('standalone windows: the Agent view window is still restoring; it keeps showing its Agent'); return; }
    const old = this.agentViewRun;
    // The new Agent opens in the Agent view window before the old one closes, so the window never empties.
    await this.review.open(id, { viewColumn: group.viewColumn, preserveFocus: true, follow });
    this.agentViewRun = id; await this.saveAgentView();
    if (this.review.manager.panelFor(old)?.panel === current) {
      this.arrangement.quiet++;
      try { current.dispose(); } finally { this.arrangement.quiet--; }
    }
    await this.request('title', { role: VIEW, title: this.agentViewTitle() }).catch(() => {});
  }
  /** The owner closed the Agent view window itself: its Agent comes back to the Agent view slot. */
  agentViewClosed(id) {
    if (!this.agentViewShows(id) || this.restoring) return false;
    this.roles.delete(VIEW); this.agentViewPinned = false;
    Promise.all([this.save(), this.saveAgentView()]).catch(() => {});
    this.request('forget', { role: VIEW }).catch(() => {});
    this.log(`standalone windows: the Agent view window closed; ${id} returns to its slot`);
    setTimeout(() => { if (this.arrangement.runId === id && this.model.run(id)) this.arrangement.split(id).catch(error => this.log('standalone windows: ' + error.message)); }, 0);
    return true;
  }
  /** Send back the Agent view: its window closes and it is in its slot, left of the grid and the chat. */
  async returnAgentView() {
    if (!this.roles.has(VIEW)) return;
    const id = this.agentViewRun;
    await this.rejoin(VIEW);
    if (this.roles.has(VIEW)) return;
    this.agentViewPinned = false; await this.saveAgentView();
    // Main lays the Agent's Agent view out in its slot again.
    if (id && this.model.run(id)) { this.arrangement.runId = id; await this.arrangement.split(id); }
  }
  /** The one Pop out button of each piece, inside its own view: the Agent view (VIEW), its chat
   * (CHAT), Overseer chat ('overseer') or the Agent grid ('grid'). */
  async popOut(piece, runId) {
    if (piece === VIEW) await this.popOutAgentView(runId);
    else if (piece === CHAT) return this.popOutAgentChat(runId);
    else if (piece === 'overseer' || piece === 'grid') await this.detach(piece);
    else throw new Error('Only the Agent view, its chat, Overseer chat and the Agent grid pop out.');
    // The pieces left in main share its space, in their own order.
    await this.fixedLayout();
  }
  /** The one Send back button in a popped-out window: the piece returns to its fixed slot. */
  async sendBack(piece) {
    if (piece === VIEW) await this.returnAgentView();
    else if (piece === 'overseer') await this.returnChat();
    else if (piece === 'grid') await this.returnGrid();
    else if (piece === CHAT) { await this.returnAgentChat(); return; }
    else return;
    await this.fixedLayout();
  }
  /** Which fixed slot a main-window editor group is: Overseer chat, the Agent grid or the Agent view. */
  slotOf(group) {
    const types = group.tabs.map(tab => tab.input?.viewType || '');
    if (group.tabs.some(tab => this.center.isPrimaryTab ? this.center.isPrimaryTab(tab) : /overseer\.center$/.test(tab.input?.viewType || ''))) return 'chat';
    if (types.length && types.every(type => /overseer\.grid$/.test(type))) return 'grid';
    // The Agent view's slot also holds the files it opens and the empty inspection; an empty group is no slot yet.
    return types.length ? 'agentView' : undefined;
  }
  /** Whether an editor group holds a piece that is popped out (so it is that piece's own window). */
  isOut(group) {
    // A tool window (Mods, Settings and the like) is a window of its own, never a slot.
    try { if (this.toolGroup(group)) return true; } catch {}
    const types = group.tabs.map(tab => tab.input?.viewType || '');
    for (const role of this.roles || []) {
      if (role === 'grid' && types.some(type => /overseer\.grid$/.test(type))) return true;
      if (role === CHAT && types.some(type => /overseer\.agentChat$/.test(type))) return true;
      if (role === 'overseer' && group.tabs.some(tab => this.center.isPrimaryTab ? this.center.isPrimaryTab(tab) : /overseer\.center$/.test(tab.input?.viewType || ''))) return true;
      if (agentRole(role)) {
        let title; try { title = this.panel(role)?.title; } catch {}
        if (title && group.tabs.some(tab => tab.label === title && /overseer\.review$/.test(tab.input?.viewType || ''))) return true;
      }
    }
    return false;
  }
  /**
   * The main window's editor groups, left to right, each with the slot it is. Code OSS numbers the
   * main window's groups first, so main is every group before the first one holding a popped-out
   * piece (a webview's own column can be stale: a popped-out Agent Chat's window was once taken for
   * a main slot and split).
   */
  slots() {
    const sorted = [...vscode.window.tabGroups.all].sort((a, b) => a.viewColumn - b.viewColumn);
    const firstOut = sorted.findIndex(group => this.isOut(group));
    return (firstOut < 0 ? sorted : sorted.slice(0, firstOut)).map(group => ({ group, piece: this.slotOf(group) }));
  }
  /**
   * The main-window column of `piece`'s own slot (SLOTS order: Agent view | Agent grid | Overseer
   * chat). When it has none, an empty editor group is made in its place, beside its neighbours, so
   * a piece never lands in another piece's slot.
   */
  async slotColumn(piece) {
    const order = SLOTS.indexOf(piece), slots = this.slots();
    const fits = index => slots.every((other, i) => i === index || !other.piece || other.piece === piece || (SLOTS.indexOf(other.piece) < order) === (i < index));
    const own = slots.findIndex(slot => slot.piece === piece);
    if (own >= 0 && fits(own)) return slots[own].group.viewColumn;
    // An empty group already in this piece's place (the startup split's, or one just made) is its slot.
    const empty = slots.findIndex((slot, i) => !slot.piece && !slot.group.tabs.length && fits(i));
    if (empty >= 0) return slots[empty].group.viewColumn;
    const left = [...slots].reverse().find(slot => slot.piece && slot.piece !== piece && SLOTS.indexOf(slot.piece) < order);
    const right = slots.find(slot => slot.piece && slot.piece !== piece && SLOTS.indexOf(slot.piece) > order);
    if (!left && !right) return slots[0]?.group.viewColumn ?? vscode.ViewColumn.One;
    const before = new Set(vscode.window.tabGroups.all);
    await this.focusGroup((left || right).group);
    await this.real(left ? 'workbench.action.newGroupRight' : 'workbench.action.newGroupLeft');
    let made;
    for (let i = 0; i < 40 && !made; i++) { made = vscode.window.tabGroups.all.find(group => !before.has(group)); if (!made) await sleep(25); }
    if (!made) throw new Error('The main window could not make room for that view. Your views stay where they are.');
    if (!this.slots().some(slot => slot.group === made)) {
      // Code OSS made it in a popped-out window's editor part: it goes, and nothing is placed there.
      await Promise.resolve(vscode.window.tabGroups.close(made)).catch(() => {});
      throw new Error('The main window was not the active one, so no slot was made there.');
    }
    this.log(`standalone windows: made the ${piece} slot (column ${made.viewColumn}) ${left ? `right of the ${left.piece}` : `left of the ${right.piece}`}`);
    return made.viewColumn;
  }
  stillInMain(role) { try { const group = this.roleGroup(role); return !!group && this.slots().some(slot => slot.group === group); } catch { return false; } }
  /** Whether the main window's editor part is the active one (Code OSS focuses and splits only in it). */
  mainActive() { return this.slots().some(slot => slot.group === vscode.window.tabGroups.activeTabGroup); }
  /**
   * While a popped-out window is the active one, the main window cannot make a new group yet. The
   * piece then comes back into its neighbour's group first (which makes main the active part), and
   * unstage() gives it its own slot beside that neighbour at once. Undefined: no staging is needed.
   */
  stagingFor(piece, { force = false } = {}) {
    if (!force && this.mainActive()) return undefined;
    const order = SLOTS.indexOf(piece), slots = this.slots();
    const fits = index => slots.every((other, i) => i === index || !other.piece || other.piece === piece || (SLOTS.indexOf(other.piece) < order) === (i < index));
    if (slots.some((slot, i) => (slot.piece === piece || (!slot.piece && !slot.group.tabs.length)) && fits(i))) return undefined;
    const left = [...slots].reverse().find(slot => slot.piece && SLOTS.indexOf(slot.piece) < order);
    const right = slots.find(slot => slot.piece && SLOTS.indexOf(slot.piece) > order);
    // Never staged on top of a piece still in a preview tab: the view revealed there would replace
    // (and close) it. keep() pins a piece when its group can take focus; one that could not stays
    // in preview, so the other neighbour takes the view in passing.
    const preview = slot => !!slot && slot.group.tabs.some(tab => tab.isPreview);
    const neighbour = left && !(preview(left) && right && !preview(right)) ? left : right || left;
    return neighbour && { column: neighbour.group.viewColumn, side: neighbour === left ? 'Right' : 'Left' };
  }
  async unstage(role, staged, moving = []) {
    const group = this.roleGroup(role);
    if (!group || !this.slots().some(slot => slot.group === group)) return;
    const before = new Set(vscode.window.tabGroups.all);
    await this.focusGroup(group);
    await this.real(`workbench.action.newGroup${staged.side}`);
    let made;
    for (let i = 0; i < 40 && !made; i++) { made = vscode.window.tabGroups.all.find(g => !before.has(g)); if (!made) await sleep(25); }
    if (!made) throw new Error('The main window could not make room for that view. It is back in the main window.');
    await this.moveTo(role, made.viewColumn);
    // The files that came back with it (an Agent view's editors) go with it, never left in a neighbour's slot.
    const own = this.tabIdentity(this.roleGroup(role)?.activeTab);
    for (const identity of moving) {
      if (identity === own) continue;
      const from = this.slots().map(slot => slot.group).find(g => g !== made && g.tabs.some(tab => this.tabIdentity(tab) === identity));
      if (!from) continue;
      await this.focusGroup(from);
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', from.tabs.findIndex(tab => this.tabIdentity(tab) === identity));
      await this.real('moveActiveEditor', { to: 'position', by: 'group', value: made.viewColumn });
    }
    if (moving.length > 1) await this.moveTo(role, made.viewColumn);
    this.log(`standalone windows: the ${pieceTitle(role, this.model)} has its own slot again (column ${this.roleGroup(role)?.viewColumn})`);
  }
  /**
   * Pins the piece's own tab. A revealed webview lands as a preview tab, which the next view opened
   * in its group replaces and disposes: a grid sent back is staged in the Agent view's group, so an
   * Agent view still in preview there was closed and its slot showed "Agent inspection". Keep Editor
   * pins only the ACTIVE editor, and on a loaded Mac the reveal can still be on its way when it runs,
   * so the tab itself is looked up, made active, pinned and checked.
   */
  async keep(role) {
    // Bounded (about a second) and without walking the editor groups: this runs inside the window
    // queue, and a group that cannot take focus (a hidden window, another window active) must not
    // hold the next Pop out or Send back behind it.
    const type = viewTypeFor(role);
    for (let i = 0; i < 8; i++) {
      const group = this.roleGroup(role), panel = this.panel(role), title = panel?.title;
      const index = group ? group.tabs.findIndex(tab => (tab.input?.viewType || '').endsWith(type) && (!agentRole(role) || tab.label === title)) : -1;
      const tab = index >= 0 ? group.tabs[index] : undefined;
      if (tab && !tab.isPreview) return true;
      if (tab && vscode.window.tabGroups.activeTabGroup === group) {
        if (group.activeTab !== tab) await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
        if (group.activeTab === tab) await vscode.commands.executeCommand('workbench.action.keepEditor');
      } else if (tab && panel && i % 3 === 0) { try { panel.reveal(group.viewColumn, false); } catch {} }
      await sleep(i < 3 ? 25 : 150);
    }
    this.log(`standalone windows: the ${pieceTitle(role, this.model)} could not be kept as a pinned tab`);
    return false;
  }
  /** Moves one piece's view into a main-window column, keeping it (not a preview tab). */
  async moveTo(role, column) {
    const panel = this.panel(role); if (!panel) return;
    const primary = role === 'overseer' && this.center.primaryEditor?.registered;
    if (primary) await vscode.commands.executeCommand('vscode.openWith', this.center.primaryEditor.uri, 'overseer.center', { viewColumn: column, preview: false, preserveFocus: false });
    else panel.reveal(column, false);
    for (let i = 0; i < 40 && this.roleGroup(role)?.viewColumn !== column; i++) await sleep(50);
    if (!primary) await this.keep(role);
  }
  /** The Agent view's slot, for the arrangement (Overseer chat's column is the fallback's anchor). */
  async agentViewColumn(conversation) {
    try { return await this.slotColumn('agentView'); }
    catch (error) { this.log('standalone windows: ' + error.message); return conversation - 1; }
  }
  /** The owner's remembered slot weights (or the defaults). */
  widths() { return savedWidths(this.context?.workspaceState); }
  /** The slot sizes in pixels of the active editor part's current width. */
  async slotGeometryNow() {
    const current = await this.mainLayout();
    return this.slotGeometry(current?.width > 10 ? current.width : 1);
  }
  /** The main window's slot sizes: each piece in main its remembered share, in the fixed order. */
  slotGeometry(width = 1) {
    const pieces = this.slots().map(slot => slot.piece || 'agentView');
    return { orientation: 0, groups: fitWidths(pieces, this.widths(), width).map(size => ({ size })) };
  }
  /** The active editor part's groups' widths in pixels, left to right, and their sum. */
  async mainLayout() {
    const layout = await vscode.commands.executeCommand('vscode.getEditorLayout').then(value => value, () => undefined);
    // One row of groups only: a part split top and bottom is not the main window's slots.
    if (!Array.isArray(layout?.groups) || layout.orientation === 1 || layout.groups.some(group => Array.isArray(group.groups))) return undefined;
    const sizes = layout.groups.map(group => Number(group.size) || 0);
    return { sizes, width: total(sizes) };
  }
  /**
   * The main window's fixed slots share its editor area in the owner's proportions. Code OSS lays out
   * the active window's editor part, so while a popped-out window is the active one the sizes wait
   * until main is. Sizes are given in pixels of main's current editor width (fractions gave the Agent
   * view half a pixel) and computed afresh every time, never kept from another width.
   */
  async fixedLayout() {
    const slots = this.slots();
    if (slots.length < 2) { this.pendingSlots = false; this.sized = undefined; return; }
    if (!slots.some(slot => slot.group === vscode.window.tabGroups.activeTabGroup)) {
      this.pendingSlots = true; this.log(`standalone windows: slot sizes wait for the main window (${slots.map(slot => slot.piece).join(" | ")})`);
      if (!this.slotWatch) {
        this.slotWatch = vscode.window.tabGroups.onDidChangeTabGroups?.(() => { if (this.pendingSlots && !this.restoring) this.enqueue(() => this.fixedLayout()); });
        if (this.slotWatch) this.context.subscriptions.push(this.slotWatch);
      }
      return;
    }
    // The layout commands act on the active editor part: they run only when it has main's groups.
    const current = await this.mainLayout();
    if (current?.sizes.length !== slots.length || !(current.width > 10)) {
      this.pendingSlots = true; this.log(`standalone windows: slot sizes wait (the active editor part is ${current?.sizes.length ?? '?'} groups, ${Math.round(current?.width || 0)} px)`);
      return;
    }
    this.pendingSlots = false;
    const pieces = slots.map(slot => slot.piece || 'agentView'), key = pieces.join('|');
    const target = fitWidths(pieces, this.widths(), current.width);
    let after = current;
    // Code OSS keeps a group that was last laid out at its minimum width at its old pixel size (it
    // takes it out of the proportional layout): a second application, now from a wider layout, fixes it.
    for (let attempt = 0; attempt < 2 && !sameSizes(after.sizes, target, 2); attempt++) {
      await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: target.map(size => ({ size })) }).then(undefined, error => this.log(`standalone windows: slot sizes refused: ${error.message}`));
      after = await this.mainLayout() || { sizes: target, width: current.width };
    }
    this.sized = { key, width: after.width, sizes: after.sizes };
    this.log(`standalone windows: slots ${slots.map(slot => slot.piece || 'empty').join(' | ')} sized ${after.sizes.map(Math.round).join('/')} of ${Math.round(after.width)} px`);
  }
  /**
   * The owner drags the dividers between the main window's slots. Once a drag has held still for a
   * moment, the new widths are remembered (raised to each piece's minimum); a window that changed width
   * gets the remembered proportions back, and so does a main window whose slots changed by any other
   * way (a restored layout, a piece back from its own window). Nothing is read while a window
   * operation is queued or running, or while the app restores.
   */
  watchWidths() {
    const timer = setInterval(() => this.checkWidths().catch(error => this.log(`standalone windows: slot widths: ${error.message}`)), this.widthWatchMs ?? 700);
    timer.unref?.();
    this.context.subscriptions.push({ dispose: () => clearInterval(timer) });
  }
  async checkWidths() {
    if (this.checkingWidths || this.restoring || this.busy) return;
    this.checkingWidths = true;
    try {
      const slots = this.slots();
      if (slots.length < 2 || !this.mainActive()) { this.seenWidths = undefined; return; }
      const pieces = slots.map(slot => slot.piece || 'agentView'), key = pieces.join('|');
      const now = await this.mainLayout();
      if (this.busy || this.restoring || now?.sizes.length !== slots.length || !(now.width > 10)) return;
      const sized = this.sized;
      if (sized?.key === key && Math.abs(now.width - sized.width) <= 4 && sameSizes(now.sizes, sized.sizes, 3)) { this.seenWidths = undefined; return; }
      // Something changed: acted on once it has held still (two readings alike), never mid-drag or
      // mid-resize, so a divider the owner is still dragging is never pulled from under the mouse.
      if (!sameSizes(now.sizes, this.seenWidths, 1)) { this.seenWidths = now.sizes; return; }
      this.seenWidths = undefined;
      // A new arrangement of slots, the first look after launch, or a resized window: the proportions.
      if (!sized || sized.key !== key || Math.abs(now.width - sized.width) > 4) {
        if (!sized || sized.key !== key || !sameSizes(now.sizes, fitWidths(pieces, this.widths(), now.width), Math.max(3, now.width * 0.01))) await this.enqueue(() => this.fixedLayout());
        else this.sized = { key, width: now.width, sizes: now.sizes };
        return;
      }
      // A divider moved: the owner's widths.
      await this.enqueue(() => this.rememberWidths(pieces, now));
    } finally { this.checkingWidths = false; }
  }
  /** The owner's new widths, as weights of the pieces in main (the others keep theirs). */
  async rememberWidths(pieces, now) {
    if (this.slots().map(slot => slot.piece || 'agentView').join('|') !== pieces.join('|')) return;
    const fitted = fitWidths(pieces, Object.fromEntries(pieces.map((piece, i) => [piece, now.sizes[i]])), now.width);
    const weights = this.widths(), shared = total(pieces.map(piece => weights[piece]));
    pieces.forEach((piece, i) => { weights[piece] = shared * fitted[i] / now.width; });
    await this.context.workspaceState.update(WIDTHS, weights);
    this.log(`standalone windows: the owner set the slot widths ${pieces.join(' | ')} to ${now.sizes.map(Math.round).join('/')} px${sameSizes(fitted, now.sizes, 2) ? '' : ` (kept to the minimums: ${fitted.map(Math.round).join('/')})`}`);
    await this.fixedLayout();
  }
  /** Reset Overseer Layout: the slots share main in the default proportions again. */
  async forgetWidths() { this.sized = undefined; await this.context.workspaceState.update(WIDTHS, undefined); }
  /**
   * "Agent grid" (its button in the chat, the agents list or the command): popped out, its own
   * window comes forward and nothing in the main window moves; in main, it is in its middle slot.
   */
  async showGrid({ preserveFocus = false } = {}) {
    if (this.roles.has('grid')) {
      this.grid.panel && this.grid.setMode('grid');
      await this.request('focus', { role: 'grid' }).then(() => this.log('standalone windows: Agent grid: its own window came forward'),
        error => this.log(`standalone windows: Agent grid: ${error.message}`));
      return this.grid.panel;
    }
    if (this.gridClosed()) await this.context.workspaceState.update(KEY + '.gridClosed', undefined);
    // With no Agent in the Agent view, the grid goes beside Overseer chat and no Agent view slot is made (AC-66).
    const agentless = this.arrangement.agentShown && !this.arrangement.agentShown() && !this.roles.has(VIEW);
    if (!agentless) await this.arrangement.workspaceLayout();
    else if (!this.center.panel && !this.roles.has('overseer')) await this.center.open({ column: vscode.ViewColumn.One, preserveFocus: true });
    const staged = this.stagingFor('grid');
    const column = staged ? staged.column : await this.slotColumn('grid');
    const panel = await this.grid.open({ column, preserveFocus: staged ? false : preserveFocus });
    for (let i = 0; i < 40 && this.roleGroup('grid')?.viewColumn !== column; i++) await sleep(25);
    if (staged) await this.unstage('grid', staged);
    this.grid.setMode('grid');
    // A revealed webview lands as a preview tab, which the next view would replace: keep it.
    if (panel?.active) await vscode.commands.executeCommand('workbench.action.keepEditor').then(undefined, () => {});
    if (agentless) await this.arrangement.dropAgentView();
    await this.fixedLayout();
    return panel;
  }
  /** Whether the Agent grid is open in its main-window slot (not popped out). */
  gridInMain() { return !this.roles.has('grid') && !!this.panel('grid') && this.stillInMain('grid'); }
  /** Whether the owner closed the Agent grid (remembered across restarts until it opens again). */
  gridClosed() { return this.context.workspaceState.get(KEY + '.gridClosed') === true; }
  /**
   * The owner closed the Agent grid (its header's × or the Agent grid button): it leaves its middle
   * slot, and the Agent view and Overseer chat share that space in their own proportions. Its width
   * stays remembered, so Agent grid puts it back in the middle at that width. The Agent view and
   * Overseer chat have no close.
   */
  async closeGrid() {
    if (this.roles.has('grid')) return;
    await this.context.workspaceState.update(KEY + '.gridClosed', true);
    const panel = this.panel('grid');
    if (!panel) return;
    const group = this.roleGroup('grid');
    panel.dispose();
    for (let i = 0; i < 40 && this.panel('grid'); i++) await sleep(25);
    // Its now-empty slot goes too, so nothing is left in the middle.
    if (group && vscode.window.tabGroups.all.includes(group) && !group.tabs.length && this.slots().length > 1) await Promise.resolve(vscode.window.tabGroups.close(group)).catch(() => {});
    for (let i = 0; i < 40 && this.slots().some(slot => slot.piece === 'grid' || (!slot.piece && !slot.group.tabs.length)); i++) await sleep(25);
    this.sized = undefined;
    await this.fixedLayout();
    this.log(`standalone windows: the owner closed the Agent grid; slots ${this.slots().map(slot => slot.piece || 'empty').join(' | ')}`);
  }
  /**
   * After the owner closes the grid (its button in the Hierarchy's header, Overseer chat's or its own
   * ×), the keyboard goes back to the piece that had it (`was`, the active group before), or, when that
   * was the grid, to the piece now beside where it was: the Agent view when it is in the main window,
   * else Overseer chat. Without this it was on nothing (the Hierarchy's click-path audit):
   * typing went nowhere until the owner clicked a piece.
   */
  async focusAfterGrid(was) {
    const slots = this.slots();
    const slot = slots.find(x => x.piece && x.group === was) || slots.find(x => x.piece === 'agentView') || slots.find(x => x.piece === 'chat');
    if (!slot) return;
    await this.focusGroup(slot.group).catch(() => {});
    await Promise.resolve(this.real('workbench.action.focusActiveEditorGroup')).catch(() => {});
  }
  real(id, ...args) { return this.chrome ? this.chrome.run(id, ...args) : vscode.commands.executeCommand(id, ...args); }
  /** Return buttons in a popped-out Agent window: the following Agent view window or one Agent's own. */
  async returnAgent() {
    let role = await this.targetRole();
    // The button sits only on a popped-out Agent window. When the host's active group is still
    // another window's (a click that did not move focus, seen after a restart), the one popped-out
    // Agent is the one it means; with several, nothing is guessed.
    if (role !== VIEW && !role?.startsWith('agent:')) {
      const agents = [...this.roles].filter(r => r === VIEW || r.startsWith('agent:'));
      role = agents.length === 1 ? agents[0] : undefined;
    }
    if (role === VIEW || (!role && this.roles.has(VIEW))) return this.returnAgentView();
    if (role?.startsWith('agent:')) return this.rejoin(role);
  }
  async returnChat() {
    if (!this.roles.has('overseer')) return;
    await this.rejoin('overseer');
    if (!this.roles.has('overseer')) await this.arrangement.workspaceLayout({ preserveFocus: false });
  }
  async returnGrid() { if (this.roles.has('grid')) await this.rejoin('grid'); }
  async rejoin(role = this.current()) {
    if (!role || !this.roles.has(role)) return;
    const panel = await this.ensure(role, { tolerateFocus: true });
    // Each piece comes back to its own slot (made first, so the columns below are the final ones).
    const piece = role === 'overseer' ? 'chat' : role === 'grid' ? 'grid' : 'agentView';
    // Its own slot (or an empty group in its place) is there: straight back. Otherwise it comes back
    // into its neighbour's group first, which makes main the active editor part for certain, and only
    // then is its own slot made: a group made while a popped-out window was the active part landed in
    // that window, beside the piece it was meant to replace.
    const moving = (this.roleGroup(role)?.tabs || []).map(tab => this.tabIdentity(tab));
    const staged = this.stagingFor(piece, { force: true });
    const slot = staged ? staged.column : await this.slotColumn(piece);
    await this.rejoinTo(role, panel, slot);
    if (staged) await this.unstage(role, staged, moving);
  }
  /** Every empty editor group of the main window goes while another group holds a piece (AC-66). */
  async closeEmptySlots() {
    for (let i = 0; i < 20; i++) {
      const slots = this.slots(), empty = slots.find(slot => !slot.group.tabs.length);
      if (!empty || slots.length < 2) return;
      await Promise.resolve(vscode.window.tabGroups.close(empty.group)).catch(() => {});
      if (vscode.window.tabGroups.all.includes(empty.group)) await sleep(25);
    }
  }
  dropEmptySlot(column) {
    const group = this.slots().find(slot => slot.group.viewColumn === column && !slot.group.tabs.length)?.group;
    if (group) Promise.resolve(vscode.window.tabGroups.close(group)).then(undefined, () => {});
  }
  async rejoinTo(role, panel, slot) {
    // The role's own editor group, found by its actual input: a webview's viewColumn can lag (a
    // hidden window's grid reported the Agent view window's column, and Return moved the Agent view back
    // instead of the grid). The column is only the fallback.
    const group = this.roleGroup(role) || vscode.window.tabGroups.all.find(g => g.viewColumn === panel.viewColumn);
    const before = group?.viewColumn ?? panel.viewColumn;
    // Native group transfer keeps every editor input (including dirty/untitled buffers) alive.
    const tabs = [...(group?.tabs || [])];
    // A window holding only this one view (the grid, or one Agent with no code editors beside it)
    // moves by the view itself: focusing a group in another native window can leave the main
    // thread's active editor elsewhere, so a "move the active editor" step moved the Agent view window's
    // Agent instead of the grid, and after a restart the Agent view window's group could not be focused.
    const kind = tabs.length === 1 ? (tabs[0].input?.viewType || '') : '';
    const primary = role === 'overseer' && this.center.primaryEditor?.registered && kind.endsWith('overseer.center');
    const only = primary || (role === 'grid' ? kind.endsWith('overseer.grid') : role !== 'overseer' && kind.endsWith('overseer.review') && tabs[0].label === panel.title);
    if (only) {
      // The primary is a single-editor custom editor: opening its resource in main moves it there.
      if (primary) await vscode.commands.executeCommand('vscode.openWith', this.center.primaryEditor.uri, 'overseer.center', { viewColumn: slot, preview: false, preserveFocus: false });
      else panel.reveal(slot, false);
      for (let i = 0; i < 40 && vscode.window.tabGroups.all.includes(group) && group.tabs.includes(tabs[0]); i++) await new Promise(resolve => setTimeout(resolve, 50));
      // A revealed webview lands as a preview tab, which the next view would replace (and a
      // preview Agent could not pop out again): keep it, as the moved editor was.
      if (!primary) await this.keep(role);
    }
    for (const tab of only ? [] : tabs) {
      const index = group.tabs.indexOf(tab); if (index < 0) continue;
      await this.focusGroup(group);
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
      await this.real('moveActiveEditor', { to: 'position', by: 'group', value: slot });
      if (group.tabs.includes(tab)) throw new Error(`${tab.label} could not return safely. Its original window and buffer stay open.`);
    }
    if (!group || (this.roleGroup(role)?.viewColumn ?? panel.viewColumn) === before) throw new Error(`${panel.title} could not return safely. Its window and unsaved buffers stay open. Use Reset Windows to return the whole layout.`);
    await new Promise(resolve => setTimeout(resolve, 100));
    const released = await this.request('forget', { role });
    if (!released) throw new Error(`${panel.title} returned, but other editors remain in its window. They stay open with their buffers. Reset Windows returns the whole layout.`);
    this.roles.delete(role); await this.save();
    if (role === 'overseer') await this.center.reveal(panel.viewColumn, false); else panel.reveal(panel.viewColumn, false);
  }
  async move(role = this.current()) { await this.request('move', { role: role && this.roles.has(role) ? role : 'main' }); }
  cycle() { return this.request('cycle'); }
  async reset() {
    // The Agent Chat window has no editor to gather: it goes back into its Chat tab.
    if (this.roles.has(CHAT)) await this.returnAgentChat();
    const roles = [...this.roles];
    // Native ownership is process-local. Reconcile exact restored presentations first: an
    // empty owned-window list after a failed hydration is NOT proof that all views returned.
    // A lazy/closed identity must refuse without clearing persisted roles or editor state.
    // A remembered pop-out whose window never came back is not shown anywhere: Reset forgets it and
    // the piece goes back to its own slot instead of refusing (the owner was left with no way out).
    for (const role of roles) {
      const location = await this.bindPresented(role);
      if (location.present !== true) { this.roles.delete(role); this.log?.(`Reset: the ${pieceTitle(role, this.model)} had no restored window; it is back in its slot`); }
    }
    await this.save();
    // Code OSS restores the ACTIVE auxiliary part, not every native window at once.
    // Focus each real owned role and transfer its whole part, including ordinary dirty editors
    // and splits. Existing panels stay usable even when their archived actor left the model.
    // A refused transfer remains visible and is caught by the final native-window check.
    const detached = (await this.request('list')).filter(win => win.role && win.role !== 'main' && !win.role.startsWith('tool:'));
    for (const win of detached) {
      // Resolve the actual owned native part, not a persisted role's panel. On a retry that
      // panel may already be main while ordinary code/dirty splits still occupy its old part.
      // Calling Restore on main would collapse unrelated main groups instead of returning it.
      // Run from the command palette, Reset starts while the palette is closing: the main window
      // takes its document focus back just after the popped-out window got it, and the coordinator
      // refuses (visible AC-305 run). The palette's restore is over within a moment, so
      // that refusal gets two more tries; any other refusal, or a third, stands.
      for (let attempt = 1; ; attempt++) {
        try { await this.request('focus', { role: win.role }); break; }
        catch (error) { if (attempt >= 3 || !/exclusive document focus/.test(error.message)) throw error; await new Promise(resolve => setTimeout(resolve, 250)); }
      }
      await this.real('workbench.action.restoreEditorsToMainWindow');
    }
    await new Promise(resolve => setTimeout(resolve, 100));
    const remaining = (await this.request('list')).filter(w => w.role !== 'main' && !String(w.role || '').startsWith('tool:') && !this.toolTitle(w.title));
    if (remaining.length) throw new Error(`Some windows could not return safely: ${remaining.map(w => w.role ? this.panel(w.role)?.title || pieceTitle(w.role, this.model) : w.title || 'Unassigned editor window').join(', ')}. They remain open with their buffers.`);
    this.roles.clear(); this.agentViewPinned = false; await this.save(); await this.saveAgentView();
    for (const role of new Set([...roles, ...detached.map(win => win.role)])) await this.request('forget', { role });
    await this.forgetWidths();
    // Reset is an explicit return to the shared default, not a replay of an arbitrary split.
    await this.arrangement.workspaceLayout({ reset: true });
    // Gathering windows changes placement only. Keep the primary conversation and
    // any pending composer destination, including choices made while transfer awaited.
    this.originalLayout = undefined;
    await this.context.workspaceState.update(KEY + '.layout', undefined);
    await this.request('move', { role: 'main' });
    // Preserve the editors and their webview state; focus the existing orchestration conversation.
    if (this.center.panel) await this.center.reveal(this.center.panel.viewColumn, false);
  }
  tabIdentity(tab) {
    if (!tab) return undefined;
    const input = tab.input || {};
    return JSON.stringify({ label: tab.label, viewType: input.viewType, uri: input.uri?.toString(), original: input.original?.toString(), modified: input.modified?.toString() });
  }
  roleGroup(role) {
    const panel = this.panel(role);
    const type = viewTypeFor(role);
    const title = agentRole(role) ? panel?.title || `Agent: ${this.model.run(this.runFor(role))?.title || 'Agent'}` : undefined;
    const candidates = vscode.window.tabGroups.all.filter(group => group.tabs.some(tab => (tab.input?.viewType || '').endsWith(type) && (!title || tab.label === title)));
    if (candidates.length === 1) return candidates[0];
    // View columns may lag a newly created group. Unique actual inputs are authoritative;
    // use the panel column only to disambiguate genuinely equal Agent titles across groups.
    const inColumn = panel && candidates.filter(group => group.viewColumn === panel.viewColumn);
    return inColumn?.length === 1 ? inColumn[0] : undefined;
  }
  async restoreSelectedTab(role, identity) {
    const group = this.roleGroup(role); if (!group || !identity) return;
    // Already showing it (the usual case): nothing to focus.
    if (this.tabIdentity(group.activeTab) === identity) return;
    const index = group.tabs.findIndex(tab => this.tabIdentity(tab) === identity); if (index < 0) return;
    // Only a nicety after a relaunch: a window that cannot take focus yet (behind another app, or
    // still opening) keeps the tab it shows, with no warning.
    try {
      await this.focusGroup(group);
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
    } catch (error) { this.log?.(`standalone windows: the ${pieceTitle(role, this.model)} keeps its shown tab after the relaunch (${error.message})`); }
  }
  /** Whether the Agent a piece shows is gone for good: not in Overseer's records, or archived. */
  agentGone(id) {
    // Before the daemon's state is read (or with the daemon down) every Agent looks missing: none is gone.
    if (!this.model.loaded) return false;
    const run = id && this.model.run(id);
    if (!run) return true;
    return !!this.model.task?.(run.task_id)?.archived_ms;
  }
  /** One piece that was out when the app quit: adopt its restored window, or make it again. */
  async restoreOne(role) {
    const agentPiece = role === VIEW || role === CHAT || role.startsWith('agent:');
    // Code OSS presents a restored auxiliary part a moment after the extension starts, and an Agent
    // view's page only after its daemon state and comparison are loaded: wait for it before deciding,
    // so a late native window is adopted, never doubled by a newly made one. The wait ends as soon as
    // the page is presented anywhere, or once nothing is restoring any more.
    const restoring = () => role === CHAT ? !!this.agentChat.restoring : agentPiece && !!this.review.manager.nativeRestorations?.size;
    let at = await this.bindPresented(role).catch(() => ({}));
    const deadline = Date.now() + (this.restoreWaitMs ?? 4000), latest = Date.now() + (this.restoreMaxMs ?? 20000);
    while (!at.detached && at.present !== true && (Date.now() < deadline || (restoring() && Date.now() < latest))) {
      await sleep(250); at = await this.bindPresented(role).catch(() => ({}));
    }
    const id = agentPiece ? this.runFor(role) : undefined;
    // Its Agent is gone (archived, or no longer in Overseer's records): the piece is in its slot again.
    if (agentPiece && this.agentGone(id)) {
      if (at.detached) { await this.sendHome(role); this.log?.(`standalone windows: the ${pieceTitle(role, this.model)} is back in its slot on launch (its Agent is archived or gone)`); }
      else await this.backToSlot(role, 'its Agent is gone');
      return;
    }
    // Its display is no longer connected: it comes back in its main-window slot, not on another screen.
    if (at.detached && at.displayMissing) { await this.sendHome(role); this.log?.(`standalone windows: the ${pieceTitle(role, this.model)} is back in its slot on launch (its display is not connected)`); return; }
    if (at.detached) return;
    // A disconnected actor can still own a real restored pane and dirty editors. Not presented by
    // Code OSS (its window was not saved): it is made again, in its own window, at its saved place.
    await this.detach(role);
    if (!this.roles.has(role)) throw new Error('its window could not be made again');
  }
  /** A restored tab of this piece exists but its page has not loaded (so it cannot present itself yet). */
  pendingTab(role) {
    if (this.panel(role)) return false;
    const type = viewTypeFor(role), title = agentRole(role) ? `Agent: ${this.model.run(this.runFor(role))?.title || 'Agent'}` : undefined;
    return (vscode.window.tabGroups.all || []).some(group => group.tabs.some(tab => (tab.input?.viewType || '').endsWith(type) && (!title || tab.label === title)));
  }
  async settleLate(late) {
    for (const role of late) {
      if (!this.roles.has(role)) continue;
      const at = await this.bindPresented(role).catch(() => ({}));
      if (!at.detached) await this.backToSlot(role, 'its restored page never loaded');
    }
  }
  /** A restored popped-out piece goes back into the main window, as its Send back does. */
  async sendHome(role) {
    if (role === CHAT) return this.returnAgentChat();
    await this.rejoin(role);
    if (role === VIEW && !this.roles.has(VIEW)) { this.agentViewPinned = false; await this.saveAgentView(); }
  }
  /** It could not come back on its own: it is forgotten as popped out, so its slot is its home again. */
  async backToSlot(role, why) {
    this.roles.delete(role);
    if (role === VIEW) { this.agentViewPinned = false; await this.saveAgentView().catch(() => {}); }
    await this.save();
    await this.request('forget', { role }).catch(() => {});
    this.log?.(`standalone windows: the ${pieceTitle(role, this.model)} is back in its slot on launch (${why})`);
  }
  async restore() {
    this.restoring = true;
    const selectedGroups = new Map((vscode.window.tabGroups.all || []).map(group => [group, this.tabIdentity(group.activeTab)]));
    const selected = new Map([...this.roles].map(role => [role, this.tabIdentity(this.roleGroup(role)?.activeTab)])), late = new Set();
    try {
      await this.request('beginRestore');
      // Adopt EVERY already-ready document before the first lazy editor can refuse focus.
      for (const role of [...this.roles]) await this.adoptPresented(role).catch(() => {});
      // A piece comes back on launch only when it was out when the app quit, and never as a
      // second copy. Code OSS presents
      // a restored auxiliary part a moment after the extension starts: wait for it before deciding,
      // so a late native window is adopted, never doubled by a newly made one.
      for (const role of [...this.roles]) {
        // One piece that cannot come back never stops the others, and is never left half-restored:
        // it goes back to its main-window slot, quietly.
        try { await this.restoreOne(role); }
        catch (error) {
          // Its restored page is there but still loading (a lazy tab that cannot take focus yet): it
          // keeps its window, adopted when its page is ready. Nothing of it anywhere: back to its slot.
          if (this.pendingTab(role)) { late.add(role); this.log?.(`standalone windows: the ${pieceTitle(role, this.model)} is still loading after the relaunch; it keeps its window`); }
          else await this.backToSlot(role, error.message);
        }
      }
      // A late page that never presents itself after all is not left stuck as popped out.
      if (late.size) setTimeout(() => this.enqueue(() => this.settleLate(late)), this.lateRestoreMs ?? 30000).unref?.();
      await this.save();
      // Any other window of this workspace is a leftover (a duplicate or an empty restored part).
      const closed = await this.request('closeStray').catch(() => 0);
      if (closed) this.log?.(`standalone windows: closed ${closed} empty leftover window(s) on launch`);
      for (const [role, identity] of selected) await this.restoreSelectedTab(role, selectedGroups.get(this.roleGroup(role)) || identity);
    } finally { this.restoring = false; await this.request('endRestore').catch(() => {}); }
  }
  async menu() {
    const pieces = [[VIEW, 'Agent view'], ['grid', 'Agent grid'], ['overseer', 'Overseer chat'], [CHAT, 'Agent chat']];
    const items = pieces.map(([piece, name]) => this.roles.has(piece) ? { label: `Send back: ${name}`, action: 'sendBack', piece } : { label: `Pop out: ${name}`, action: 'popOut', piece });
    const pick = await vscode.window.showQuickPick(items, { title: 'Overseer windows' });
    if (pick) return this.invoke(pick.action, [pick.piece]);
  }
  dispose() { this.status.dispose(); }
}
module.exports = { StandaloneWindows, SLOTS, pieceTitle, fitWidths, MIN_WIDTH, WEIGHT };
