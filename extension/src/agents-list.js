// The Hierarchy as Overseer's own list (the owner, 2026-11-22: "huge idea"; the VS Code tree under
// it limited what the list could do: grouping by project, status dots, summaries). A webview view
// that draws media/agents-list.js from the rows the native tree had (AgentsProvider in views.js),
// so Needs you, To review, the repositories, an agent's native children, its earlier agents, the
// Swarm folders and the Archived group stay one system and keep their order, ids, folding and
// commands. Each agent row adds what the tree could not show: its state as a dot at the front, a
// one-line summary of what it is doing or what it did, and the account it runs on as the Accounts
// list draws it (its label and plan chip). The owner picked the Rows layout (2026-11-29).
//
// Its buttons and menus are the native tree's, read from package.json (view/item/context for
// overseer.agents) and run with the same node as their argument; its empty list says what the
// tree's viewsWelcome entries said, read from package.json too. A webview's message names a row and
// one of those commands, never a command's arguments (AC-333).
//
// It stands where the TreeView stood for the rest of the extension: visible, selection, reveal(),
// description, badge, message and onDidChangeVisibility.
'use strict';
const vscode = require('vscode');
const path = require('path');
const { page, localRoots } = require('./webview-html');
const { ACTIVE, ago, accountName, planAndEmail } = require('./views');
const Rollup = require('../media/rollup.js');
const Landing = require('../media/landing-text.js');
const Goal = require('../media/goal-text.js');
const Plain = require('../media/plain-words.js');
const GroupWords = require('../media/account-groups-text.js');
const manifest = require('../package.json');

/** Events that change what an agent is doing now (the grid's activity, AC-228): its summary follows. */
const ACTIVITY = new Set(['tool', 'file_activity', 'output']);
/** What a row's click may run: the native rows' own commands. */
const OPEN = new Set(['overseer.selectRun', 'overseer.talk']);
const STATUS_TEXT = { working: 'Working', queued: 'Starting', needs: 'Needs you', review: 'Done, to review', done: 'Done', failed: 'Failed, to review', 'failed-seen': 'Failed', stopped: 'Stopped', waiting: 'Waiting', unknown: 'Unknown' };

/** A `when` clause's tokens, or undefined when it holds anything else. Values may have hyphens, as VS Code's do. */
function tokenize(when) {
  const src = String(when || '').trim();
  const tokens = src.match(/\s*(\(|\)|&&|\|\||!=|==|=~|!|'[^']*'|\/(?:\\.|[^/])*\/|[\w.][\w.-]*)/g)?.map(t => t.trim()) || [];
  return tokens.join('') === src.replace(/\s+/g, '') ? tokens : undefined;
}
/** Whether this list can read `when` (each clause package.json gives the view must be: a unit test checks). */
const parses = when => !!tokenize(when);
/**
 * A `when` clause, as package.json writes them for this view: names, !, ==, !=, =~ /re/, &&, || and
 * parentheses, over `keys` (a name's value; viewItem is the row's context value). Anything else is false.
 */
function evaluate(when, keys) {
  if (!String(when || '').trim()) return true;
  const tokens = tokenize(when);
  if (!tokens) return false;
  let at = 0;
  const value = name => (Object.prototype.hasOwnProperty.call(keys, name) ? keys[name] : undefined);
  const literal = t => /^'.*'$/.test(t) ? t.slice(1, -1) : t === 'true' ? true : t === 'false' ? false : /^\d+$/.test(t) ? Number(t) : t;
  const primary = () => {
    const t = tokens[at++];
    if (t === '!') return !primary();
    if (t === '(') { const v = or(); at++; return v; }
    const op = tokens[at];
    if (op === '==' || op === '!=') { at++; const right = literal(tokens[at++]); const equal = value(t) === right; return op === '==' ? equal : !equal; }
    if (op === '=~') { at++; const re = tokens[at++]; try { return new RegExp(re.slice(1, -1)).test(String(value(t) ?? '')); } catch { return false; } }
    return !!value(t);
  };
  const and = () => { let v = primary(); while (tokens[at] === '&&') { at++; const r = primary(); v = v && r; } return v; };
  const or = () => { let v = and(); while (tokens[at] === '||') { at++; const r = and(); v = v || r; } return v; };
  try { return !!or(); } catch { return false; }
}
/** A menu entry's `when` for one row: the Agents menus' clauses, with the row's context value. */
function matches(when, contextValue, config = () => undefined) {
  const keys = { view: 'overseer.agents', viewItem: contextValue || '' };
  for (const name of String(when || '').match(/config\.[\w.]+/g) || []) keys[name] = config(name.slice('config.'.length));
  return evaluate(when, keys);
}

const COMMANDS = new Map((manifest.contributes.commands || []).map(c => [c.command, c]));
const ITEM_MENU = (manifest.contributes.menus['view/item/context'] || []).filter(e => /(^|&&)\s*view == overseer\.agents\s*(&&|$)/.test(e.when || ''));
const MENU_COMMANDS = new Set(ITEM_MENU.map(e => e.command));
const BUTTON = /^\[([^\]]+)\]\(command:([\w.]+)\)$/;
/** The empty list's words and button: the tree's own viewsWelcome entries for this view. */
const WELCOME = (manifest.contributes.viewsWelcome || []).filter(e => e.view === 'overseer.agents').map(e => {
  const lines = String(e.contents || '').split('\n').map(l => l.trim());
  const button = lines.map(l => BUTTON.exec(l)).find(Boolean);
  return { when: e.when, text: lines.filter(l => l && !BUTTON.test(l)).join(' '), button: button ? { label: button[1], command: button[2] } : undefined };
});
const WELCOME_COMMANDS = new Set(WELCOME.map(w => w.button?.command).filter(Boolean));

/**
 * A row's inline buttons and its menu, as the native tree drew them for its context value: the
 * `inline` group as buttons, the others in their groups' order with a line between groups.
 */
function menusFor(contextValue, { config, trusted = true } = {}) {
  const order = e => { const [g, n] = String(e.group || '').split('@'); return [g === 'inline' ? '' : g, Number(n) || 0]; };
  const entries = ITEM_MENU.filter(e => matches(e.when, contextValue, config))
    .sort((a, b) => { const [ga, na] = order(a), [gb, nb] = order(b); return ga < gb ? -1 : ga > gb ? 1 : na - nb; });
  const actions = [], menu = [];
  let group;
  for (const e of entries) {
    const c = COMMANDS.get(e.command) || { title: e.command };
    const disabled = /isWorkspaceTrusted/.test(c.enablement || '') && !trusted;
    const g = String(e.group || '').split('@')[0];
    if (g === 'inline') { actions.push({ id: e.command, icon: String(c.icon || '').replace(/^\$\((.*)\)$/, '$1') || 'circle-small', label: c.title, ...(disabled ? { disabled } : {}) }); continue; }
    if (group !== undefined && g !== group) menu.push('sep');
    group = g;
    menu.push({ id: e.command, label: c.title, ...(disabled ? { disabled, why: 'Trust this workspace first' } : {}) });
  }
  return { actions, menu };
}

/** The first line of some words, without Markdown's heading or list marks, at most `max` long. */
function line(text, max = 140) {
  const first = String(text || '').split('\n').map(l => l.trim()).find(Boolean) || '';
  const plain = first.replace(/^(#{1,6}\s+|[-*+]\s+|>\s+|\d+\.\s+)/, '').replace(/\*\*|__|`/g, '');
  return plain.length > max ? plain.slice(0, max - 1).trimEnd() + '…' : plain;
}
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const rowId = node => String(node?.item?.id || '');

/**
 * The Hierarchy's rows, built from the native tree's nodes. `handlers`: attention() (Needs you),
 * activity(runId) (what an agent is doing now, the grid's words), selectedId() (the row selected),
 * uri(runId) (the agent's chat, for a drag into the editor area).
 */
class AgentsListRows {
  constructor({ agents, model, handlers = {}, config = () => undefined, trusted = () => true }) {
    Object.assign(this, { agents, model, handlers, config, trusted });
    this.nodes = new Map();
    // Stable across a list refresh during a drag, scoped to this view.
    this.dragPrefix = require('node:crypto').randomUUID() + ':';
    // The folds made in the list, by row id. A tree item's state is only its first one: the native tree
    // kept each row's fold under its id after that (a Swarm's Capacity, its "More jobs…", a worker), and
    // so does the list. views.js remembers the ones it persists (setCollapsed) as before.
    this.folds = new Map();
  }
  /** Folds or unfolds `node`'s row, as the owner did (a chevron, a reveal, Collapse All). */
  fold(node, collapsed) {
    const id = rowId(node);
    if (!id) return;
    this.agents.setCollapsed(node, collapsed);
    this.folds.set(id, collapsed);
  }
  /** Whether `node`'s row is open now: its fold in the list, else its item's state. */
  open(node) {
    const it = node?.item || {}, fold = this.folds.get(rowId(node));
    if (it.collapsibleState !== vscode.TreeItemCollapsibleState.Collapsed && it.collapsibleState !== vscode.TreeItemCollapsibleState.Expanded) return false;
    return fold === undefined ? it.collapsibleState === vscode.TreeItemCollapsibleState.Expanded : !fold;
  }
  status(run) {
    if (!run) return undefined;
    if (run.status === 'waiting_for_user') return 'needs';
    if (run.status === 'waiting_for_connection' || run.status === 'waiting_for_memory') return 'waiting';
    if (ACTIVE.has(run.status)) return run.status === 'running' ? 'working' : 'queued';
    const fresh = !run.parent_run_id && this.agents.unreviewed(run);
    if (Rollup.FAILED.has(run.status)) return fresh ? 'failed' : 'failed-seen';
    if (run.status === 'completed') return fresh ? 'review' : 'done';
    if (Rollup.DONE.has(run.status)) return fresh ? 'review' : 'stopped';
    if (run.status === 'handed_off') return 'stopped';
    return 'unknown';
  }
  /**
   * What it is doing now or what it did, in one line, from what Overseer already knows of it, and
   * whether that line quotes the agent or the owner (what it reported or asked, what it was asked)
   * rather than saying it in Overseer's words: `{ text, quoted }`.
   */
  summary(node) {
    const run = node.run, m = this.model;
    const ours = text => ({ text, quoted: false }), theirs = text => ({ text, quoted: !!text });
    const ask = (detail, label) => detail ? theirs(line(detail)) : ours(line(label));
    if (node.needs) return ask(node.needs.detail, node.needs.label);
    if (node.earlier) return ours(String(node.item.description || ''));
    if (!run) return ours('');
    const asks = (this.handlers.attention?.() || []).find(a => a.run_id === run.id);
    if (run.status === 'waiting_for_user' && asks) return ask(asks.detail, asks.label);
    const title = node.task?.title || run.title;
    const turns = (m.state.turns || {})[run.id] || (m.all?.turns || {})[run.id] || [];
    const asked = turns.length ? line(Plain.turnPrompt(turns[turns.length - 1].prompt || '')) : '';
    const doing = line(this.handlers.activity?.(run.id) || '');
    if (ACTIVE.has(run.status)) return theirs(doing || (same(asked, title) ? '' : asked));
    if (Rollup.FAILED.has(run.status)) { const why = line(run.plain_reason || Plain.plain(run.exit_reason || '', 200)); return why ? ours(why) : theirs(doing); }
    const landed = Landing.text((m.state.landings || {})[run.workspace_id]);
    return landed ? ours(landed) : theirs(doing || (same(asked, title) ? '' : asked));
  }
  /** The account it runs on, as the Accounts list draws it: its label, then its plan chip (#775), and
   * its usage as chips (#769), only the windows its harness reports. */
  account(run, task) {
    const profile = run?.profile_id ? this.model.profile(run.profile_id) : undefined;
    const name = profile ? accountName(profile) : '';
    if (!name) return {};
    // Its group first, once there is more than Personal (AC-318), as the tree's row said it.
    const label = GroupWords.prefixed(this.model.state.account_groups || [], task?.account?.group, name);
    const { plan } = planAndEmail(profile, profile, this.model.profileStatus?.get(profile.id) || { logged_in: true });
    const usage = this.model.accountUsage?.get(profile.id);
    const windows = usage?.reported && usage.windows?.map(({ label, used, resets_at_ms }) =>
      ({ label, used, ...(resets_at_ms ? { resets_at_ms } : {}) }));
    return { account: { label, plan: plan || '', ...(windows?.length ? { usage: { reported: true, windows } } : {}) } };
  }
  tally(repo) {
    const t = { working: 0, needs: 0, review: 0, failed: 0 };
    for (const task of this.agents.visibleTasks().filter(x => x.repo_root === repo)) {
      const s = this.status(this.agents.rootOf(task));
      if (s === 'working' || s === 'queued' || s === 'waiting') t.working++;
      else if (s === 'needs') t.needs++;
      else if (s === 'review') t.review++;
      else if (s === 'failed') t.failed++;
    }
    return t;
  }
  async build() {
    this.nodes = new Map();
    const top = await this.agents.rows();
    return Promise.all(top.map(n => this.row(n, undefined)));
  }
  async row(node, section) {
    const it = node.item || {};
    const id = String(it.id || `row:${this.nodes.size}`);
    this.nodes.set(id, node);
    const label = String(it.label?.label ?? it.label ?? '');
    const tooltip = typeof it.tooltip === 'string' ? it.tooltip : String(it.tooltip?.value || '').replace(/\*\*|`/g, '');
    const r = { id, label, title: tooltip, aria: it.accessibilityInformation?.label, desc: String(it.description || '') };
    const state = it.collapsibleState;
    const expandable = state === vscode.TreeItemCollapsibleState.Collapsed || state === vscode.TreeItemCollapsibleState.Expanded;
    if (node.section) Object.assign(r, { kind: 'section', tone: node.section, icon: it.iconPath?.id, count: Number(it.description) || node.list?.length || 0 });
    else if (node.repo) Object.assign(r, { kind: 'repo', icon: 'repo', tally: this.tally(node.repo), title: node.repo });
    else if (node.swarm || node.job || node.swarmPage || node.swarmCapacity) Object.assign(r, { kind: 'swarm', icon: it.iconPath?.id, description: String(it.description || '') });
    else if (node.run || node.needs) {
      const run = node.run, task = node.task || (run && this.model.task(run.task_id));
      const status = node.needs?.overseer ? 'needs' : this.status(run);
      const kind = node.earlier ? 'earlier' : node.task || section ? 'agent' : 'child';
      const said = this.summary(node);
      Object.assign(r, { kind, status, statusText: STATUS_TEXT[status] || status, harness: node.needs?.overseer ? undefined : run?.harness,
        summary: said.text, ...(said.quoted ? { quoted: true } : {}), time: run && !ACTIVE.has(run.status) ? ago(run.ended_ms || run.created_ms) : '',
        // In Needs you and To review the row's repository says where; its own row says its account.
        ...(section && task ? { where: path.basename(task.repo_root || '') } : kind === 'child' ? {} : this.account(run, task)) });
      if (node.needs?.overseer) { r.icon = 'comment-discussion'; r.label = 'Overseer'; }
      // The same agent also appears in its repository. Keep goal and oversight
      // marks there, so a pending request only repeats the action and repository.
      if (!section && run?.goal) r.marks = [`Goal: ${Goal.state(run.goal)}`];
      const o = run && (this.model.state.oversight || {})[run.id];
      if (!section && o) r.marks = [...(r.marks || []), o.held && 'Held', o.watched && 'Watched', o.conflicts && `${o.conflicts} conflict${o.conflicts === 1 ? '' : 's'}`].filter(Boolean);
      if (!r.marks?.length) delete r.marks;
      // Dragged into the editor area, it opens there (AC-71), as the tree's rows did.
      if (run && this.handlers.uri) {
        r.uri = String(this.handlers.uri(run.id));
        r.dragKey = this.dragPrefix + run.id;
      }
    } else Object.assign(r, { kind: 'note', icon: it.iconPath?.id, description: String(it.description || '') });
    if (it.command && OPEN.has(it.command.command)) r.open = true;
    if (this.handlers.selectedId?.() === id) r.selected = true;
    const { actions, menu } = menusFor(it.contextValue, { config: this.config, trusted: this.trusted() });
    if (actions.length) r.actions = actions;
    if (menu.length) r.menu = menu;
    if (expandable) {
      r.expandable = true; r.expanded = this.open(node);
      // Children come with their row, folded or not, so a chevron folds and unfolds at once. A Swarm
      // folder's jobs are read from the daemon only while it is open, as the native tree read them.
      const lazy = node.swarm || node.swarmPage || node.job || node.swarmCapacity;
      const inside = node.section && node.section !== 'archived' ? node : section;
      if (r.expanded || !lazy) r.children = await Promise.all((await this.agents.rows(node)).map(c => this.row(c, inside)));
    }
    return r;
  }
  droppedRun(key) {
    if (typeof key !== 'string' || !key.startsWith(this.dragPrefix)) return;
    const id = key.slice(this.dragPrefix.length);
    for (const node of this.nodes.values()) if (node.run?.id === id) return id;
  }
  nodeOf(id) { return this.nodes.get(id); }
}

/**
 * The view: the rows, sent when the native tree would have redrawn (the same pacing and signature),
 * when the agent shown changes, and when what an agent is doing changes. It answers for the TreeView
 * the rest of the extension used: visible, selection, reveal(), description, badge, message.
 */
class AgentsListView {
  constructor({ context, agents, model, client, handlers = {}, log }) {
    Object.assign(this, { context, agents, model, client, handlers, log });
    this.selectedId = undefined;
    this.rows = new AgentsListRows({ agents, model, handlers: { ...handlers, selectedId: () => this.selectedId },
      config: key => vscode.workspace.getConfiguration().get(key), trusted: () => vscode.workspace.isTrusted !== false });
    this.view = undefined;
    this.text = { description: undefined, message: '' };
    this.badgeValue = undefined;
    this.visibility = new vscode.EventEmitter();
    this.onDidChangeVisibility = this.visibility.event;
    this.selectionEmitter = new vscode.EventEmitter();
    this.onDidChangeSelection = this.selectionEmitter.event;
    agents.onDidChangeTreeData(() => this.push());
    // The agent shown changed, or an account's usage or plan was read: the rows draw them.
    const accountsSeen = () => JSON.stringify([[...(model.accountUsage || new Map())].map(([id, u]) => [id, u?.observed_ms]), [...(model.profileStatus || new Map())].map(([id, st]) => [id, st?.logged_in, st?.identity?.plan])]);
    model.onDidChange(() => {
      const shown = handlers.selected?.(), seen = accountsSeen();
      if (shown !== this.shownSelected || seen !== this.accountsSeen) { this.shownSelected = shown; this.accountsSeen = seen; this.push(); }
    });
    client?.on?.('event', e => { if (e && ACTIVITY.has(e.kind)) this.pushSoon(); });
  }
  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    view.webview.html = page(view.webview, this.context.extensionUri, { title: 'Hierarchy', css: ['agents-list.css'], js: ['agents-list.js', 'agents-list-view.js'],
      bodyAttrs: 'data-view="hierarchy"', body: '<main id="agents" aria-label="Hierarchy"></main>' });
    if (this.text.description !== undefined) view.description = this.text.description;
    if (this.badgeValue) view.badge = this.badgeValue;
    view.onDidDispose(() => { if (this.view === view) { this.view = undefined; this.focused(false); this.visibility.fire({ visible: false }); } });
    view.onDidChangeVisibility(() => { if (view.visible) this.push(); else this.focused(false); this.visibility.fire({ visible: view.visible }); });
    view.webview.onDidReceiveMessage(m => this.receive(m).catch(error => { this.log?.('hierarchy: ' + error.message); this.handlers.problem?.(error); }));
    this.visibility.fire({ visible: view.visible });
  }
  // What the TreeView was to the rest of the extension.
  get visible() { return !!this.view?.visible; }
  get selection() { const node = this.selectedId && this.rows.nodeOf(this.selectedId); return node ? [node] : []; }
  get description() { return this.text.description; }
  set description(value) { this.text.description = value; if (this.view) this.view.description = value; }
  get badge() { return this.badgeValue; }
  set badge(value) { this.badgeValue = value; if (this.view) this.view.badge = value; }
  get message() { return this.text.message; }
  set message(value) { if ((value || '') === this.text.message) return; this.text.message = value || ''; this.push(); }
  dispose() { this.visibility.dispose(); this.selectionEmitter.dispose(); clearTimeout(this.soon); }
  /**
   * Whether the list has the keyboard: `overseer.agentsFocused`, the context its keybindings read
   * (⌘⌫ archives, Escape clears the search), as they read the native tree's focusedView. VS Code never
   * sets focusedView for a webview view: its page sits over the view, outside the view's own element.
   */
  focused(on) {
    if (this.hasKeyboard === on) return undefined;
    this.hasKeyboard = on;
    return vscode.commands.executeCommand('setContext', 'overseer.agentsFocused', on);
  }
  /** Shows `node`: its groups open, selected when asked, scrolled into view, focused when asked. */
  async reveal(node, { select = false, focus = false, expand = false } = {}) {
    const id = rowId(node);
    if (!id) return;
    for (let p = node.parent; p; p = p.parent) this.rows.fold(p, false);
    if (expand) this.rows.fold(node, false);
    if (select && this.selectedId !== id) { this.selectedId = id; this.selectionEmitter.fire({ selection: [node] }); }
    await this.push();
    if (focus) await vscode.commands.executeCommand('overseer.agents.focus').then(undefined, () => {});
    await this.view?.webview.postMessage({ type: 'reveal', id, focus });
  }
  /**
   * Focus the Hierarchy (overseer.focusHierarchy): the view, then the keyboard on the row it had, from
   * inside the page. VS Code's own Focus on Hierarchy View can leave the keyboard in the frame around the
   * page when the page had it last, so the keys would not reach the rows.
   */
  async focusList() {
    await vscode.commands.executeCommand('overseer.agents.focus').then(undefined, () => {});
    await this.view?.webview.postMessage({ type: 'focus-row' });
  }
  /** Collapse All (overseer.collapseAgents): every group shut but Needs you and To review (#798). */
  collapseAll() {
    for (const node of this.rows.nodes.values()) {
      const it = node.item || {};
      if (!it.id || node.section === 'needs' || node.section === 'review') continue;
      if (this.rows.open(node)) this.rows.fold(node, true);
    }
    this.agents.refresh();
  }
  /** What the empty list says: the first of the tree's viewsWelcome entries whose `when` holds. */
  empty() {
    const trusted = vscode.workspace.isTrusted === true;
    const keys = { isWorkspaceTrusted: trusted, 'overseer.workspaceTrusted': trusted,
      'overseer.agentsNarrowed': !!(this.agents.filter || this.agents.statusFilter !== 'all'),
      'overseer.agentsFiltered': !!this.agents.filter, 'overseer.agentsFilter': this.agents.statusFilter || 'all' };
    const entry = WELCOME.find(w => evaluate(w.when, keys));
    return entry ? { text: entry.text, button: entry.button } : undefined;
  }
  pushSoon() { clearTimeout(this.soon); this.soon = setTimeout(() => this.push(), 450); this.soon.unref?.(); }
  async push() {
    if (!this.view) return;
    if (this.pushing) { this.again = true; return this.pushing; }
    this.pushing = (async () => {
      try {
        this.shownSelected = this.handlers.selected?.();
        const rows = await this.rows.build();
        await this.view?.webview.postMessage({ type: 'rows', rows, message: this.text.message, empty: rows.length ? undefined : this.empty() });
        // The rows are drawn: a reveal waiting for rows it could not place yet tries again (revealInTree).
        this.agents.loads = (this.agents.loads || 0) + 1; this.agents.loadEmitter?.fire(undefined);
      } catch (error) { this.log?.('hierarchy rows: ' + error.message); }
    })();
    try { await this.pushing; } finally { this.pushing = undefined; }
    if (this.again) { this.again = false; return this.push(); }
  }
  async receive(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'ready') return this.push();
    if (m.type === 'ownerInput') return this.handlers.ownerInput?.(m.at);
    if (m.type === 'focus') return this.focused(!!m.focused);
    if (m.type === 'command') {
      // The empty list's button: only the commands the tree's viewsWelcome entries name.
      if (!WELCOME_COMMANDS.has(m.command)) throw new Error('That is not one of the list\'s commands.');
      return vscode.commands.executeCommand(m.command);
    }
    const node = this.rows.nodeOf(String(m.id || ''));
    if (!node) return;
    const select = () => { if (this.selectedId !== m.id) { this.selectedId = m.id; this.selectionEmitter.fire({ selection: [node] }); } };
    if (m.type === 'select') return select();
    if (m.type === 'toggle') { this.rows.fold(node, !!m.collapsed); this.agents.refresh(); return; }
    if (m.type === 'open') {
      select();
      const command = node.item?.command;
      if (!command || !OPEN.has(command.command)) return;
      return vscode.commands.executeCommand(command.command, ...(command.arguments || []));
    }
    if (m.type === 'run') {
      if (!MENU_COMMANDS.has(m.command)) throw new Error('That action is not one of this row\'s.');
      const { actions, menu } = menusFor(node.item?.contextValue, { config: key => vscode.workspace.getConfiguration().get(key), trusted: vscode.workspace.isTrusted !== false });
      const entry = [...actions, ...menu].find(a => a && a.id === m.command);
      if (!entry) throw new Error('That action is not one of this row\'s.');
      // Changes need a trusted workspace, whatever the page showed (AC-333).
      if (entry.disabled) throw new Error('Trust this workspace first.');
      return vscode.commands.executeCommand(m.command, node);
    }
  }
}

module.exports = { AgentsListView, AgentsListRows, menusFor, matches, evaluate, parses, line, WELCOME };
