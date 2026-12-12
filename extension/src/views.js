// Side bar views: the agents list (Gate K) and account profiles; plus the shared state model.
const vscode = require('vscode');
const path = require('path');
const features = require('./features');
const Landing = require('../media/landing-text.js');
const Rollup = require('../media/rollup.js');
const Plain = require('../media/plain-words.js');
const Goal = require('../media/goal-text.js');
const GroupWords = require('../media/account-groups-text.js');
const ToolInstall = require('./harness-alerts');
const OneThread = require('./shared/one-thread');

const STATUS_ICON = {
  queued: ['clock', 'charts.yellow'], starting: ['loading~spin', 'charts.blue'], running: ['sync~spin', 'charts.blue'],
  planned: ['clock', 'charts.yellow'], ready: ['clock', 'charts.yellow'], reserved: ['clock', 'charts.blue'],
  launching: ['loading~spin', 'charts.blue'], submitted: ['inbox', 'charts.orange'], blocked: ['warning', 'charts.orange'],
  accepted: ['pass', 'charts.green'], rejected: ['error', 'charts.red'],
  cancel_requested: ['debug-stop', 'charts.orange'], cancelled: ['debug-stop', 'charts.orange'],
  superseded: ['history', 'descriptionForeground'],
  waiting_for_user: ['bell-dot', 'charts.orange'], completed: ['pass', 'charts.green'], failed: ['error', 'charts.red'],
  interrupted: ['debug-stop', 'charts.orange'], disconnected: ['debug-disconnect', 'charts.red'], unknown: ['question', 'charts.purple'],
};
const ACTIVE = new Set(['queued', 'starting', 'running', 'waiting_for_user']);
/** VS Code's tree change window (200 ms) and a margin, so a paced change always lands after it. */
const TREE_CHANGE_WINDOW_MS = 210;
const STATUS_LABEL = { waiting_for_user: 'waiting for you' };
// Continuity's states (Gate L): waiting for a connection or for memory (still the agent's work), and handed off.
const CONTINUITY = require('../media/continuity-text.js').STATES;
for (const [s, x] of Object.entries(CONTINUITY)) { STATUS_ICON[s] = [x.icon, x.active ? 'charts.orange' : 'descriptionForeground']; if (x.active) ACTIVE.add(s); }

// Native children keep their actual instance through parent IDs, even while a
// parent's terminal snapshot arrives before the child's final status.
function swarmMemberships(runs) {
  const byId = new Map(runs.map(run => [run.id, run])), membership = new Map();
  for (const run of runs) {
    const seen = new Set();
    for (let parent = run; parent && !seen.has(parent.id); parent = byId.get(parent.parent_run_id)) {
      seen.add(parent.id);
      if (parent.swarm_membership) { membership.set(run.id, parent.swarm_membership); break; }
    }
  }
  return membership;
}

function statusIcon(status) {
  const [icon, color] = STATUS_ICON[status] || STATUS_ICON.unknown;
  return new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
}

/**
 * Every account is named by its own label, this computer's sign-in too: the
 * daemon labels it with its account's email when it is first read, and the owner can rename it.
 * "This computer's sign-in" is its tooltip (`accountTip`). Never "codex (existing login)" or
 * "Your login".
 */
const NOT_SIGNED_IN = GroupWords.NOT_SIGNED_IN;
const COMPUTER_SIGN_IN = "This computer's sign-in";
const isSystem = a => !!a && (a.is_system || a.kind === 'follows-app' || / \(existing login\)$/.test(a.name || '') || /^system-/.test(a.id || ''));
function accountName(a) { return a ? a.account?.name || a.name || '' : ''; }
function accountTip(a) { return isSystem(a) ? COMPUTER_SIGN_IN : ''; }
/**
 * The account an agent runs on, as every surface names it (AC-235): the daemon's label (provider
 * and plan, the email shortened, whose login it is), or its short form where room is tight.
 */
function accountLabel(p) { return p ? p.account?.label || accountName(p) : ''; }
function accountShort(p) { return p ? p.account?.short || accountName(p) : ''; }
/** Beside the provider's logo (a side bar row): the plan and the shortened email, "Max · sam…@work.example". */
function accountBrief(p) { return p ? [p.account?.plan, p.account?.email || accountName(p)].filter(Boolean).join(' · ') : ''; }

class Model {
  constructor(client) {
    this.client = client;
    this.state = { tasks: [], runs: [], workspaces: [], profiles: [], turns: {} };
    this.all = this.state;
    this.loaded = false; // Initial empty arrays are not a daemon snapshot.
    // Tasks Overseer runs for itself (the Talk to Overseer chat, AC-107): kept out of every list.
    this.hidden = new Set();
    this.emitter = new vscode.EventEmitter();
    this.onDidChange = this.emitter.event;
    // A change told from outside a load (a sign-in, a mark) makes the next load tell again.
    this.onDidChange(() => { if (!this.announcing) this.announced = undefined; });
    this.profileStatus = new Map();
    // Accounts whose sign-in is open now (the Accounts view says "Signing in…").
    this.signingIn = new Set();
    this.swarms = [];
    this.swarmFetchMs = 0;
    // Repositories added to Overseer's projects (repo.add: the composer's repository chip or
    // Overseer chat's add_repo), shown as project folders before they have an agent.
    this.addedRepos = [];
  }
  /** One `state` request at a time: calls made while it runs share the one after it. */
  refresh(forceSwarm = false) {
    if (!this.loading) return this.startLoad(forceSwarm);

    this.queuedSwarm ||= forceSwarm;
    this.queued ||= this.loading.then(() => this.startLoad(this.queuedSwarm));
    return this.queued;
  }
  startLoad(forceSwarm) {
    this.queued = undefined;
    this.queuedSwarm = false;

    const load = this.load(forceSwarm);
    this.loading = load;

    const finished = () => { if (this.loading === load) this.loading = undefined; };
    load.then(finished, finished);
    return load;
  }
  async load(forceSwarm) {
    const before = [this.loaded, this.error];
    let received;
    try {
      const [all, added] = await Promise.all([this.client.request('state', { include_hidden: true }),
        this.client.request('repo.added', {}).then(r => r, () => undefined)]);
      received = JSON.stringify({ ...all, cursor: undefined });
      this.all = all; for (const p of this.all.profiles || []) p.name = accountName(p);
      if (added) this.addedRepos = (Array.isArray(added.repos) ? added.repos : []).filter(r => typeof r?.path === 'string' && r.path);
      this.state = this.visible(this.all); this.loaded = true; this.error = undefined;
      const memberSignature = JSON.stringify((this.all.runs || []).filter(run => run.swarm_membership)
        .map(run => [run.id, run.status, run.swarm_membership.run_id]));
      const membersChanged = memberSignature !== this.swarmMemberSignature;
      this.swarmMemberSignature = memberSignature;
      if (!features.enabled(vscode, 'swarm')) {
        // Swarm is unfinished in this build and hidden until its setting is on.
        this.swarms = [];
        this.swarmError = undefined;
        clearTimeout(this.swarmTimer); this.swarmTimer = undefined;
      } else if (forceSwarm || Date.now() - this.swarmFetchMs >= 1000) {
        clearTimeout(this.swarmTimer); this.swarmTimer = undefined;
        try {
          const previous = new Map(this.swarms.map(run => [run.id, run]));
          let page, listError;
          try { page = await this.client.request('swarm.list', { limit: 20 }); }
          catch (error) { page = { runs: [] }; listError = Plain.failure(error, 'The swarms could not be listed.'); }
          const instances = new Map((page.runs || []).map(run => [run.id, run]));
          // Resolve active memberships and the one explicitly inspected instance
          // outside recent summaries. Stalled work can have no active processes.
          // swarm.get returns instance metadata, not its potentially large job backlog.
          const membership = swarmMemberships(this.all.runs || []);
          const needed = new Set((this.all.runs || []).filter(run => ACTIVE.has(run.status))
            .map(run => membership.get(run.id)?.run_id).filter(id => typeof id === 'string' && !instances.has(id)));
          if (this.selectedSwarmId && !instances.has(this.selectedSwarmId) && [...membership.values()].some(m => m.run_id === this.selectedSwarmId)) needed.add(this.selectedSwarmId);
          await Promise.all([...needed].map(async id => {
            try {
              const run = await this.client.request('swarm.get', { id });
              if (!run || run.id !== id) throw new Error('Swarm details did not match the requested instance.');
              instances.set(id, run);
            } catch (error) {
              // Keep a real last-known name when available; otherwise show the actual ID.
              // Never claim an invented current status or hide its still-active actors.
              instances.set(id, { ...previous.get(id), id, unavailable: true, lookupError: Plain.failure(error, 'Its details could not be read.') });
            }
          }));
          // A newer explicit selection can finish while this older refresh is
          // awaiting metadata. Keep its real observed folder until its next poll.
          const selected = this.selectedSwarmId;
          if (selected && !instances.has(selected) && [...membership.values()].some(m => m.run_id === selected)) {
            const observed = this.swarms.find(run => run.id === selected);
            if (observed) instances.set(selected, observed);
          }
          this.swarms = [...instances.values()];
          this.swarmError = listError || this.swarms.find(run => run.unavailable)?.lookupError;
        } catch (error) {
          this.swarmError = Plain.failure(error, 'The swarms could not be listed.');
        }
        this.swarmFetchMs = Date.now();
      } else if (membersChanged && !this.swarmTimer) {
        // Do not lose the last transition in a burst when all processes stop
        // inside the metadata throttle. One trailing refresh keeps the1Hz cap.
        this.swarmTimer = setTimeout(() => { this.swarmTimer = undefined; return this.refresh(true); },
          Math.max(1, 1000 - (Date.now() - this.swarmFetchMs)));
        this.swarmTimer.unref?.();
      }
    }
    catch (error) { this.client.log?.('agents list: ' + error.message); this.error = Plain.failure(error, 'Overseer could not load its agents. Reload the list to try again.'); }
    this.announce(before, received);
  }
  /** Tells the listeners, unless this load read exactly what they were last told. */
  announce(before, received) {
    // Relative times on rows move in 30-second steps.
    const step = Math.floor(Date.now() / 30000);
    const shown = received === undefined ? undefined
      : JSON.stringify([step, received, this.addedRepos, this.swarms, this.swarmError]);
    const same = shown !== undefined && shown === this.announced
      && before[0] === this.loaded && before[1] === this.error;
    if (same) return;

    this.announcing = true;
    try { this.emitter.fire(); } finally { this.announcing = false; }
    this.announced = shown;
  }
  // Coalesces bursts without starving: a steady stream of events still refreshes every 120 ms.
  scheduleRefresh() { if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.refresh(); }, 120); }
  hide(taskId) { if (taskId && !this.hidden.has(taskId)) { this.hidden.add(taskId); this.state = this.visible(this.all); this.emitter.fire(); } }
  visible(all) {
    // Overseer's own run is known from the daemon's state too (its role), so it stays out of the
    // lists even before the docked chat has loaded the session (and after a handoff, AC-197).
    for (const r of all.runs || []) if ((all.oversight || {})[r.id]?.role === 'overseer') this.hidden.add(r.task_id);
    const swarmTasks = new Set((all.runs || []).filter(r => r.swarm_membership && !r.parent_run_id)
      .map(r => r.task_id));
    if (!this.hidden.size && !swarmTasks.size) return all;
    const excluded = new Set([...this.hidden, ...swarmTasks]);
    const runs = (all.runs || []).filter(r => !excluded.has(r.task_id));
    const used = new Set(runs.map(r => r.workspace_id));
    return { ...all, tasks: (all.tasks || []).filter(t => !excluded.has(t.id)), runs, workspaces: (all.workspaces || []).filter(w => used.has(w.id) || !(all.runs || []).some(r => r.workspace_id === w.id)) };
  }
  // Activity includes Swarm members grouped elsewhere in the tree, but not the
  // private Overseer chat. Ordinary-list filtering must not hide running agents.
  activeRuns() { return (this.all.runs || []).filter(r => !this.hidden.has(r.task_id) && ACTIVE.has(r.status)); }
  // Lookups see every run, hidden ones included (the Overseer chat shows its own run).
  run(id) { return this.all.runs.find(r => r.id === id); }
  task(id) { return this.all.tasks.find(t => t.id === id); }
  workspace(id) { return this.all.workspaces.find(w => w.id === id); }
  profile(id) { return this.state.profiles.find(p => p.id === id); }
  children(runId) { return this.all.runs.filter(r => r.parent_run_id === runId); }
  rootRun(run) { let r = run; const seen = new Set(); while (r?.parent_run_id && !seen.has(r.id)) { seen.add(r.id); r = this.run(r.parent_run_id); } return r; }
  descendants(runId) {
    const out = [], queue = [runId], seen = new Set();
    while (queue.length) { const id = queue.shift(); if (seen.has(id)) continue; seen.add(id); for (const c of this.children(id)) { out.push(c); queue.push(c.id); } }
    return out;
  }
}

const HARNESS_NAME = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'Local model', antigravity: 'Antigravity', generic: 'Program' };
/** A state word the daemon may add later, never as snake_case (AC-245). */
const plainStatus = s => String(s || '').replace(/_/g, ' ');
const STATUS_TEXT = { queued: 'queued', starting: 'starting', running: 'working', waiting_for_user: 'needs you', completed: 'done', failed: 'failed', interrupted: 'stopped', disconnected: 'disconnected', unknown: 'unknown' };
// Status as a row badge (the row icon is the provider's logo, AC-68).
const STATUS_BADGE = {
  queued: ['○', 'charts.yellow'], starting: ['○', 'charts.blue'], running: ['●', 'charts.blue'], waiting_for_user: ['!', 'charts.orange'],
  completed: ['✓', 'charts.green'], failed: ['✕', 'charts.red'], interrupted: ['■', 'descriptionForeground'], disconnected: ['✕', 'charts.red'], unknown: ['?', 'charts.purple'],
};

for (const [s, x] of Object.entries(CONTINUITY)) { STATUS_TEXT[s] = x.text.toLowerCase(); STATUS_BADGE[s] = [x.active ? '☁' : '→', x.active ? 'charts.orange' : 'descriptionForeground']; }

function ago(ms) {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function nativeAmount(milli, unit) {
  const amount = (milli || 0) / 1000;
  const label = unit === 'percent_milli' ? `percentage point${amount === 1 ? '' : 's'}` : unit;
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(amount)} ${label}`;
}

function unconfirmedExitLabel(count) { return `${count} exit${count === 1 ? '' : 's'} unconfirmed`; }
/** A row's identity in the tree: its id, else its label. */
function rowKey(node) { const item = node?.item; return String(item?.id || (typeof item?.label === 'string' ? item.label : item?.label?.label) || ''); }

/** The side bar's agents list (AC-67 to AC-71): Needs you and To review, then agents by repository. */
class AgentsProvider {
  constructor(model, memento, extensionUri, handlers = {}) {
    this.model = model; this.memento = memento; this.extensionUri = extensionUri; this.handlers = handlers;
    // Expansion is remembered per workspace (item ids are stable), so reloads keep the tree shape.
    this.collapsed = new Set(memento?.get('overseer.collapsed', []) || []);
    this.expandedSwarms = new Set(memento?.get('overseer.expandedSwarms', []) || []);
    this.filter = undefined; // { query, taskIds: Set }
    // The Archived group at the bottom of the list (setting overseer.sideBar.showArchived, off by
    // default): the one way to see archived agents, each with Restore.
    this.archivedGroup = false;
    this.statusFilter = 'all'; // 'all' | 'working' | 'needs' | 'done' | 'failed' (the search field's filters)
    this.swarmStatusFilter = 'all';
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.emitter.event;
    // Changes go to VS Code paced (sendPaced below).
    this.pace = { sent: -Infinity, due: false, urgent: false, holding: false, timer: undefined, view: undefined, message: undefined, messageDue: false, waiting: [] };
    // The view's own loads of rows (getChildren), counted and announced: a reveal that VS Code
    // could not place yet tries again once the view has loaded more of the tree.
    this.loads = 0;
    this.loadEmitter = new vscode.EventEmitter();
    this.onDidLoad = this.loadEmitter.event;
    // The order of each level's rows as VS Code last drew it (see noteShape): a change means rows
    // moved or went away under the pointer.
    this.shapes = new Map();
    this.movedEmitter = new vscode.EventEmitter();
    this.onDidMoveRows = this.movedEmitter.event;
    // Redraw only when something the list shows changed: a redraw between a click's mouse-down and
    // mouse-up loses the click, and busy agents change the model many times a second.
    const changed = () => { const sig = this.signature(); this.expiryRedraw(); if (sig === this.shownSignature) return; this.shownSignature = sig; this.redraw(); this.decorationEmitter?.fire(undefined); };
    model.onDidChange(changed);
    // A Swarm allowance reading is drawn "(expired)" once its time passes, with no event to say so:
    // look again just after the next reading on screen expires.
    this.expiryRedraw = () => {
      const now = Date.now(), next = Math.min(...(this.model.swarms || []).map(s => s.availability?.expires_ms).filter(t => Number.isSafeInteger(t) && t > now));
      if (!Number.isFinite(next) || this.expiryAt === next) return;
      clearTimeout(this.expiryTimer); this.expiryAt = next;
      this.expiryTimer = setTimeout(() => { this.expiryAt = undefined; changed(); }, Math.min(next - now + 50, 2 ** 31 - 1));
      this.expiryTimer.unref?.();
    };
    // Status badges and colors for agent rows (resourceUri overseer-agent:/<run id>).
    this.decorationEmitter = new vscode.EventEmitter();
    this.decorations = {
      onDidChangeFileDecorations: this.decorationEmitter.event,
      provideFileDecoration: uri => {
        if (uri.scheme !== 'overseer-agent') return undefined;
        const run = this.model.run(uri.path.replace(/^\//, ''));
        if (!run) return undefined;
        // AC-254: an agent at its end that is not reviewed yet has its own mark (✦ for done work,
        // a coloured ✕ for a failure); once reviewed it is the plain ✓ or an uncoloured ✕.
        const fresh = this.unreviewed(run);
        if (fresh && Rollup.DONE.has(run.status)) return { badge: '✦', color: new vscode.ThemeColor('charts.green'), tooltip: 'Done, to review', propagate: false };
        const [badge, color] = STATUS_BADGE[run.status] || STATUS_BADGE.unknown;
        const colored = run.status === 'waiting_for_user' || (fresh && Rollup.FAILED.has(run.status));
        const ended = !run.parent_run_id && (Rollup.DONE.has(run.status) || Rollup.FAILED.has(run.status));
        return { badge, color: colored ? new vscode.ThemeColor(color) : undefined, tooltip: `${STATUS_TEXT[run.status] || plainStatus(run.status)}${ended ? (fresh ? ', to review' : ', reviewed') : ''}`, propagate: false };
      },
    };
  }
  /** Whether an agent at its end still waits to be reviewed (AC-254). */
  unreviewed(run) { return Rollup.unreviewed(run, this.handlers.reviewed?.() || {}); }
  /** The rollup by state (AC-255), from the same counts as the grid's header. */
  rollup() { return Rollup.counts(this.model.state, this.handlers.reviewed?.() || {}); }
  /** What the list shows (relative times in 30-second steps). */
  signature() {
    const st = this.model.state || {};
    return JSON.stringify([Math.floor(Date.now() / 30000), st.oversight || {}, st.overseer || {}, st.landings || {}, (st.tasks || []).map(t => [t.id, t.title, t.repo_root, t.archived_ms ? 1 : 0]),
      (st.runs || []).map(r => [r.id, r.status, r.parent_run_id, r.attention?.kind, r.harness, r.model, r.profile_id, r.workspace_id, r.title, r.exit_reason, r.ended_ms ? 1 : 0, r.goal]),
      (st.profiles || []).map(p => [p.id, p.name, p.account?.label]), (st.workspaces || []).map(w => [w.id, w.branch, w.kind]),
      (this.handlers.attention?.() || []).map(a => [a.run_id, a.label, a.detail]), this.handlers.pinned?.() || [], (st.runs || []).filter(r => this.unreviewed(r)).map(r => r.id),
      (st.runs || []).filter(r => this.model.landing?.hasWork?.(r.id)).map(r => r.id),
      this.swarmHierarchy().members.map(r => [r.id, r.status, r.parent_run_id, r.title, r.harness]),
      this.model.swarms.map(s => [s.id, s.category, s.objective, s.unavailable, s.lookupError, s.status, s.revision, s.active_worker_processes,
        s.job_counts, s.unconfirmed_exit_count, s.benefit?.decision, s.benefit?.reason,
        s.availability?.observed_ms, s.availability?.state, s.availability?.reason, s.capacity,
        // An allowance reading that expired since the last draw reads "(expired)" on the next one.
        s.availability?.expires_ms, !Number.isSafeInteger(s.availability?.expires_ms) || s.availability.expires_ms <= Date.now(),
        s.director?.overseer_run_id, s.director?.owner_status, s.director?.process_status]),
      (this.continuity?.data?.handoffs || []).length, (this.model.addedRepos || []).map(r => r.path)]);
  }
  getTreeItem(node) { return node.item; }
  getParent(node) { return node.parent; }
  /** A redraw the user asked for: a search, a filter, a pin. */
  refresh() { if (this.indexed) this.indexed.visible.clear(); this.redraw(true); }
  // VS Code sends a tree view's change at once only when the view had no change in the last
  // 200 ms; a later one waits until 200 ms pass without a change, and every change restarts that
  // wait (extHostTreeViews debounces onDidChangeTreeData and the view's message together). A
  // redraw sent just after another one therefore shows 200 ms late, and a search typed just after
  // an agent finished waited past 200 ms. So the list paces its own changes: at most one per
  // window, each sent when VS Code shows it at once, later ones joined into the next. While the
  // search box is open, redraws from agents' own changes wait for the search's.
  /** Redraws the list: `urgent` for what the user did, otherwise for what agents did. */
  redraw(urgent = false) { this.pace.due = true; if (urgent) this.pace.urgent = true; this.sendPaced(); }
  /** While the search box is open (`on`), only searches and filters redraw the list. */
  holdBackground(on) { this.pace.holding = !!on; this.sendPaced(); }
  /** The line under the Agents title (Continuity's connection): sent only when it changes, paced. */
  setMessage(view, text) {
    if (!view) return;
    this.pace.view = view;
    if ((text || undefined) === this.pace.message) return;
    this.pace.message = text || undefined; this.pace.messageDue = true; this.sendPaced();
  }
  /** Resolves once the list's pending redraw, if any, has gone to VS Code (or is held behind the
   * search box). Until then VS Code still has the rows from before, without what changed since. */
  drawn() {
    const p = this.pace;
    if (!p.due || (p.holding && !p.urgent)) return Promise.resolve();
    return new Promise(resolve => p.waiting.push(resolve));
  }
  sendPaced() {
    const p = this.pace;
    if (p.timer) return; // one change is already waiting for its window
    const redraw = p.due && (p.urgent || !p.holding), message = p.messageDue && !p.holding && p.view;
    if (!redraw) for (const resolve of p.waiting.splice(0)) resolve();
    if (!redraw && !message) return;
    const wait = p.sent + TREE_CHANGE_WINDOW_MS - Date.now();
    if (wait > 0) { p.timer = setTimeout(() => { p.timer = undefined; this.sendPaced(); }, wait); return; }
    p.sent = Date.now();
    // One change per window: the list first, the message in the next window.
    if (redraw) { p.due = p.urgent = false; this.emitter.fire(); for (const resolve of p.waiting.splice(0)) resolve(); }
    else { p.messageDue = false; p.view.message = p.message; }
    this.sendPaced();
  }
  setSwarmStatusFilter(status) { this.swarmStatusFilter = status; this.refresh(); }
  setCollapsed(node, collapsed) {
    const id = node?.item?.id; if (!id) return;
    if (id.startsWith('swarm:')) {
      if (collapsed) this.expandedSwarms.delete(id); else this.expandedSwarms.add(id);
      this.memento?.update('overseer.expandedSwarms', [...this.expandedSwarms].slice(-500));
      return;
    }
    if (collapsed) this.collapsed.add(id); else this.collapsed.delete(id);
    this.memento?.update('overseer.collapsed', [...this.collapsed].slice(-500));
  }
  /** The tree keeps a row's first collapsible state under its id, so a row first shown without
   * children could stay collapsed once they arrive. A childless row gets its own id instead. */
  rowId(id, expandable) { return expandable ? id : id + '#leaf'; }
  expansion(id, expandable = true) {
    if (!expandable) return vscode.TreeItemCollapsibleState.None;
    return this.collapsed.has(id) ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded;
  }
  /** A tool shows no company logo (NOTICE.md): its name says which it is. */
  icon(harness) { return new vscode.ThemeIcon(harness === 'generic' ? 'terminal' : 'hubot'); }
  /** One pass over the state per snapshot: each task's newest top-level run, each run's children. */
  index() {
    const st = this.model.state;
    if (this.indexed?.state === st) return this.indexed;
    const roots = new Map(), kids = new Map();
    for (const r of st.runs) {
      if (r.parent_run_id) { if (!kids.has(r.parent_run_id)) kids.set(r.parent_run_id, []); kids.get(r.parent_run_id).push(r); continue; }
      const cur = roots.get(r.task_id);
      if (!cur || r.created_ms > cur.created_ms) roots.set(r.task_id, r);
    }
    this.indexed = { state: st, roots, kids, visible: new Map() };
    return this.indexed;
  }
  /** The newest top-level run of a task: the agent a row stands for. */
  rootOf(task) { return this.index().roots.get(task.id); }
  // Swarm roots are deliberately absent from the ordinary list, but their real
  // descendants still belong under their worker/director in the instance folder.
  swarmHierarchy() {
    const state = this.model.all || this.model.state;
    if (this.swarmIndexed?.state === state) return this.swarmIndexed;
    const runs = state.runs || [], kids = new Map(), membership = swarmMemberships(runs);
    for (const run of runs) if (run.parent_run_id) {
      if (!kids.has(run.parent_run_id)) kids.set(run.parent_run_id, []);
      kids.get(run.parent_run_id).push(run);
    }
    return this.swarmIndexed = { state, kids, membership, members: runs.filter(run => membership.has(run.id)) };
  }
  kidsOf(runId) { const swarm = this.swarmHierarchy(); return (swarm.membership.has(runId) ? swarm.kids.get(runId) : this.index().kids.get(runId)) || []; }
  visibleTasks() {
    const ix = this.index();
    const key = `${this.statusFilter}|${this.filter ? this.filter.query + ':' + this.filter.taskIds.size : ''}`;
    if (ix.visible.has(key)) return ix.visible.get(key);
    const list = this.model.state.tasks.filter(t => ix.roots.has(t.id))
      // An archived agent leaves the list at once; the Archived group (archivedTasks) shows it when on.
      .filter(t => (!this.filter || this.filter.taskIds.has(t.id)) && !t.archived_ms && this.statusMatches(t))
      .map(t => ({ t, at: this.lastActivity(t) })).sort((a, b) => b.at - a.at).map(x => x.t);
    ix.visible.set(key, list);
    return list;
  }
  /** The Archived group's agents (archivedGroup on): the search and filter apply, the latest archived first. */
  archivedTasks() {
    if (!this.archivedGroup) return [];
    const ix = this.index();
    return this.model.state.tasks.filter(t => ix.roots.has(t.id) && t.archived_ms && (!this.filter || this.filter.taskIds.has(t.id)) && this.statusMatches(t))
      .sort((a, b) => b.archived_ms - a.archived_ms);
  }
  /** The search field's status filter, on the task's root run. */
  statusMatches(task) {
    if (this.statusFilter === 'all') return true;
    const r = this.rootOf(task); if (!r) return false;
    if (this.statusFilter === 'needs') return (this.handlers.attention?.() || []).some(a => a.run_id === r.id);
    if (this.statusFilter === 'working') return ACTIVE.has(r.status) && r.status !== 'waiting_for_user';
    if (this.statusFilter === 'done') return r.status === 'completed' || r.status === 'interrupted';
    if (this.statusFilter === 'review') return this.unreviewed(r);
    if (this.statusFilter === 'failed') return r.status === 'failed' || r.status === 'disconnected';
    return true;
  }
  lastActivity(task) {
    const r = this.rootOf(task);
    return Math.max(task.created_ms || 0, r?.ended_ms || 0, r?.created_ms || 0, ACTIVE.has(r?.status) ? Date.now() : 0);
  }
  /** The tree node for a run, with its parents, for TreeView.reveal. */
  nodeFor(runId) {
    const chain = [];
    for (let r = this.model.run(runId), seen = new Set(); r && !seen.has(r.id); r = r.parent_run_id && this.model.run(r.parent_run_id)) { seen.add(r.id); chain.unshift(r); }
    const task = chain.length && this.model.task(chain[0].task_id);
    // A Swarm worker can be opened from its job, but its task is deliberately
    // absent from the ordinary Agents tree. Never construct a node for a row
    // that the tree cannot actually reveal.
    if (!task) return undefined;
    const archived = task.archived_ms ? this.archivedTasks() : [];
    if (!(task.archived_ms ? archived : this.visibleTasks()).some(visible => visible.id === task.id)) return undefined;
    let node = this.agentNode(task, task.archived_ms ? this.archivedSection(archived) : this.repoNode(task.repo_root));
    for (const run of chain.slice(1)) node = this.childNode(run, node);
    return node;
  }
  /** Resolve the actual visible Swarm path only when an actor is explicitly selected/restored.
   * Ordinary rows stay synchronous. Jobs remain lazy, and stale requests cannot select a new actor.
   */
  async resolveNodeFor(runId, isCurrent = () => true) {
    if (!isCurrent()) return undefined;
    const ordinary = this.nodeFor(runId);
    if (ordinary) { this.model.selectedSwarmId = undefined; return ordinary; }
    if (this.model.error || this.filter) return undefined;
    const lineage = () => {
      const runs = [], seen = new Set();
      for (let run = this.model.run(runId); run; run = this.model.run(run.parent_run_id)) {
        if (seen.has(run.id)) return undefined;
        seen.add(run.id); runs.unshift(run);
        if (run.swarm_membership) return { runs, membership: run.swarm_membership };
      }
    };
    const original = lineage();
    if (!original) { this.model.selectedSwarmId = undefined; return undefined; }
    const { membership } = original;
    const signature = path => path && JSON.stringify([path.membership.run_id,
      path.membership.role, path.membership.job_id, path.runs.map(run => run.id)]);
    const expected = signature(original), expectedFilter = this.swarmStatusFilter;
    this.model.selectedSwarmId = membership.run_id;
    let folder = this.rows().find(node => node.swarm?.id === membership.run_id);
    if (!folder) {
      // Cold restoration has no previous summary cache. The normal model path
      // reads only this actual selected membership, never the whole job history.
      if (typeof this.model.refresh !== 'function') return undefined;
      await this.model.refresh(true);
      if (!isCurrent() || this.model.error || this.filter ||
          this.swarmStatusFilter !== expectedFilter || signature(lineage()) !== expected) return undefined;
      folder = this.rows().find(node => node.swarm?.id === membership.run_id);
    }
    const unavailable = !!folder?.swarm.unavailable;
    const valid = () => isCurrent() && !this.model.error && !this.filter &&
      this.swarmStatusFilter === expectedFilter && signature(lineage()) === expected &&
      this.model.swarms.some(run => run.id === membership.run_id && !!run.unavailable === unavailable);
    if (!folder || !valid()) return undefined;
    let rows = await this.rows(folder);
    if (!valid()) return undefined;
    const rootId = original.runs[0].id;
    let node = rows.find(row => row.swarmMemberRunId === rootId);
    if (!node && membership.role === 'worker' && !folder.swarm.unavailable) {
      const cursors = new Set();
      while (valid()) {
        const job = rows.find(row => row.job?.id === membership.job_id);
        if (job) {
          const workers = await this.rows(job);
          if (!valid()) return undefined;
          node = workers.find(row => row.swarmMemberRunId === rootId);
          break;
        }
        const next = rows.find(row => row.swarmPage);
        const cursor = next?.swarmPage.cursor;
        if (!cursor || cursors.has(cursor)) return undefined;
        cursors.add(cursor);
        rows = await this.rows(next);
        if (!valid()) return undefined;
      }
    }
    if (!node || !valid()) return undefined;
    for (const child of original.runs.slice(1)) {
      const children = await this.rows(node);
      if (!valid()) return undefined;
      node = children.find(row => row.run?.id === child.id);
      if (!node) return undefined;
    }
    return valid() ? node : undefined;
  }
  /** The view's own request for rows: answered, then counted and announced once VS Code has them. */
  getChildren(node) {
    const rows = this.rows(node);
    Promise.resolve(rows).then(list => { this.noteShape(node, list); setImmediate(() => { this.loads++; this.loadEmitter.fire(node); }); }, () => {});
    return rows;
  }
  /**
   * Rows that moved or went away: a level's rows, in order, differ from what
   * VS Code was last given for it. Its row buttons then wait for the pointer to move (extension.js
   * rowButton), so a second click where a row used to be never acts on the row that moved there.
   * A label or a description changing moves nothing.
   */
  noteShape(node, list) {
    const key = node ? rowKey(node) : '';
    const shape = (Array.isArray(list) ? list : []).map(rowKey).join('\n');
    const before = this.shapes.get(key);
    this.shapes.set(key, shape);
    if (before !== undefined && before !== shape) this.movedEmitter.fire(node);
  }
  rows(node) {
    const m = this.model;
    if (!node) {
      if (m.error) return [{ item: Object.assign(new vscode.TreeItem(m.error), { iconPath: new vscode.ThemeIcon('warning') }) }];
      const out = [];
      const plain = !this.filter && this.statusFilter === 'all';
      const needs = plain ? (this.handlers.attention?.() || []) : [];
      if (needs.length) out.push(this.needsSection(needs));
      // Beside Needs you, the agents at their end still to review (AC-254).
      const review = plain ? (this.handlers.toReview?.() || []) : [];
      if (review.length) out.push(this.reviewSection(review));
      // Each actual instance is its own folder; a generic wrapper hides its identity.
      if (m.swarms.length && !this.filter) out.push(...m.swarms.map(run => this.swarmNode(run)));
      const repos = [...new Set(this.visibleTasks().map(t => t.repo_root))];
      for (const repo of repos) out.push(this.repoNode(repo));
      // Then the repositories added to Overseer's projects that have no agent shown yet, each with
      // a "No agents yet" row; a search or a status filter leaves them out (they match nothing).
      if (plain) for (const repo of this.addedOnlyRepos(repos)) out.push(this.repoNode(repo, true));
      // At the bottom, when the setting is on: the archived agents, each with Restore.
      const archived = this.archivedTasks();
      if (archived.length) out.push(this.archivedSection(archived));
      return out;
    }
    if (node.section === 'needs') return node.list.map(a => this.needsRow(a, node)).filter(Boolean);
    if (node.section === 'review') return node.list.map(run => this.reviewRow(run, node)).filter(Boolean);
    if (node.section === 'archived') return node.list.filter(t => this.rootOf(t)).map(t => this.agentNode(t, node));
    if (node.swarm) return node.swarm.unavailable ? this.swarmUnavailableRows(node.swarm, node) : this.swarmPage(node.swarm, undefined, node, true);
    if (node.swarmPage) return this.swarmPage(node.swarmPage.run, node.swarmPage.cursor, node, false);
    if (node.swarmCapacity) return this.swarmCapacityRows(node.swarmCapacity, node);
    if (node.job) return (node.job.worker_runs || []).map(worker => this.swarmWorkerNode(worker, node));
    if (node.repo) {
      const agents = this.visibleTasks().filter(t => t.repo_root === node.repo).map(t => this.agentNode(t, node));
      return agents.length || !node.added ? agents : [this.noAgentsRow(node)];
    }
    if (node.earlier) return [];
    if (node.run) return [...this.kidsOf(node.run.id).map(run => this.childNode(run, node)), ...this.earlier(node)];
    return [];
  }
  swarmNode(run, parent) {
    const counts = run.job_counts?.by_status || {};
    const working = run.active_worker_processes || 0;
    // Queued: admitted jobs with no worker process running yet. A job stays reserved for its whole
    // attempt, so the daemon's queued_jobs leaves out jobs already counted as working.
    const queued = run.queued_jobs || 0;
    const name = run.category || run.objective || run.id;
    const item = new vscode.TreeItem(name, this.expandedSwarms.has('swarm:' + run.id)
      ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
    item.id = 'swarm:' + run.id;
    item.iconPath = new vscode.ThemeIcon('folder');
    item.description = `${working} working · ${queued} queued · ${counts.ready || 0} ready · ${counts.blocked || 0} blocked` +
      (run.unconfirmed_exit_count ? ` · ${unconfirmedExitLabel(run.unconfirmed_exit_count)}` : '');
    item.tooltip = `${name}\n${run.objective}\nInstance ${run.id}\n${plainStatus(run.status)} · ${run.job_counts?.total || 0} jobs\n${item.description}\nProvider usage ${run.capacity?.provider_usage_state || 'unknown'}`;
    item.accessibilityInformation = { label: `${name}, Swarm instance ${run.id}, ${run.status}, ${item.description}` };
    item.contextValue = 'swarm-run-' + run.status;
    if (run.unavailable) {
      item.description = 'Details unavailable';
      item.tooltip = `${name}\nInstance ${run.id}\n${run.category ? 'Last-known instance name; current details unavailable.' : 'Current instance details unavailable.'}\n${run.lookupError}`;
      item.accessibilityInformation = { label: `${name}, Swarm instance ${run.id}, details unavailable` };
      item.contextValue = 'swarm-run-unavailable';
    }
    return { item, swarm: run, parent };
  }
  swarmUnavailableRows(instance, parent) {
    return (this.model.all?.runs || []).filter(run => run.swarm_membership?.run_id === instance.id).map(run => {
      const role = run.swarm_membership.role;
      const node = this.childNode(run, parent);
      node.item.id = role === 'director' ? 'swarm-director:' + instance.id : 'swarm-worker:' + run.id;
      node.item.collapsibleState = this.expansion(node.item.id, this.kidsOf(run.id).length > 0);
      node.item.contextValue = role === 'director' ? 'swarm-director' : 'swarm-worker';
      const status = STATUS_TEXT[run.status] || plainStatus(run.status);
      node.item.tooltip = new vscode.MarkdownString(`**${run.title}**\n\n${status} · Swarm ${role}\n\nInstance details unavailable; this actor is present in the current daemon state.`);
      node.item.accessibilityInformation = { label: `${run.title}, ${status}, Swarm ${role}` };
      node.swarmMemberRunId = run.id;
      return node;
    });
  }
  async swarmPage(run, cursor, parent, includeDirector) {
    const page = await this.model.client.request('swarm.jobs', { id: run.id, cursor, limit: 50,
      ...(this.swarmStatusFilter === 'all' ? {} : { status: this.swarmStatusFilter }) });
    const rows = [];
    if (includeDirector) {
      const directorRunId = run.director?.overseer_run_id;
      const directorRun = directorRunId && this.model.run(directorRunId);
      const item = new vscode.TreeItem('Director', this.expansion('swarm-director:' + run.id, !!directorRun && this.kidsOf(directorRunId).length > 0));
      item.id = 'swarm-director:' + run.id;
      item.iconPath = new vscode.ThemeIcon('account');
      item.description = plainStatus(run.director?.process_status || run.director?.owner_status || 'not started');
      item.contextValue = 'swarm-director';
      if (directorRunId) {
        item.command = { command: 'overseer.selectRun', title: 'Open director', arguments: [directorRunId] };
        item.tooltip = 'Open the Swarm director. Use Follow to watch its work live.';
      } else item.tooltip = 'The Swarm director has not started yet.';
      rows.push({ item, run: directorRun, swarmMemberRunId: directorRunId, parent });
      const capacity = new vscode.TreeItem('Capacity', vscode.TreeItemCollapsibleState.Collapsed);
      capacity.id = 'swarm-capacity:' + run.id;
      capacity.iconPath = new vscode.ThemeIcon('pulse');
      const selected = run.capacity?.selected_targets?.length || 0;
      capacity.description = `${selected}${run.capacity?.selected_targets_truncated ? '+' : ''} selected · usage ${run.capacity?.provider_usage_state || 'unknown'}`;
      capacity.tooltip = 'Selected targets, durable measured and estimated usage, and the current admission constraint. Live provider allowance appears only when observed.';
      capacity.accessibilityInformation = { label: `Swarm capacity, ${capacity.description}` };
      rows.push({ item: capacity, swarmCapacity: run, parent });
      if (run.unconfirmed_exit_count) {
        const exits = new vscode.TreeItem(unconfirmedExitLabel(run.unconfirmed_exit_count));
        exits.id = 'swarm-unconfirmed:' + run.id;
        exits.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('charts.orange'));
        exits.description = 'Stop requested · reservations held';
        exits.tooltip = 'These swarm processes have not confirmed exit. Their reservations remain held.';
        rows.push({ item: exits, parent });
      }
    }
    for (const job of page.jobs || []) {
      const workerRuns = job.worker_runs || [];
      const active = workerRuns.find(worker => !worker.ended_ms &&
        ['queued', 'starting', 'running', 'waiting_for_user'].includes(worker.status));
      const item = new vscode.TreeItem(job.title, workerRuns.length
        ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.id = `swarm-job:${run.id}:${job.id}`;
      item.iconPath = statusIcon(active?.status || job.status);
      item.description = plainStatus(active?.status === 'running' ? 'working' : active?.status || job.status);
      item.tooltip = `${job.acceptance}\n${item.description} · ${job.attempt_count} attempts`;
      item.accessibilityInformation = { label: `${job.title}, ${item.description}, ${job.attempt_count} attempts` };
      item.contextValue = 'swarm-job';
      rows.push({ item, job, parent });
    }
    if (page.next_cursor) {
      const item = new vscode.TreeItem('More jobs…', vscode.TreeItemCollapsibleState.Collapsed);
      item.id = `swarm-page:${run.id}:${page.next_cursor}`;
      item.iconPath = new vscode.ThemeIcon('list-unordered');
      rows.push({ item, swarmPage: { run, cursor: page.next_cursor }, parent });
    }
    return rows;
  }
  swarmCapacityRows(run, parent) {
    const rows = [];
    for (const target of run.capacity?.selected_targets || []) {
      const item = new vscode.TreeItem(`Target: ${target.id}`);
      item.iconPath = this.icon(target.harness);
      const account = target.profile_id ? accountShort(this.model.profile(target.profile_id)) || 'account unknown' : 'account unknown';
      const harness = HARNESS_NAME[target.harness] || target.harness || 'Harness unknown';
      item.description = `${harness} · ${account} · ${target.attempts} attempt${target.attempts === 1 ? '' : 's'}`;
      item.tooltip = [target.id, harness, account, target.model, target.effort].filter(Boolean).join(' · ');
      rows.push({ item, parent });
    }
    if (run.capacity?.selected_targets_truncated) {
      const item = new vscode.TreeItem('More selected targets');
      item.description = 'readout capped at 32';
      rows.push({ item, parent });
    }
    for (const window of run.capacity?.windows || []) {
      const item = new vscode.TreeItem(`Allocation: ${window.pool_id} / ${window.window_id}`);
      item.iconPath = new vscode.ThemeIcon('graph');
      item.description = `${nativeAmount(window.allocation_milli, window.unit)} · finishing reserve ${nativeAmount(window.finishing_reserve_milli, window.unit)}`;
      item.tooltip = `${item.description}\nAvailable after reserve and durable usage: ${nativeAmount(window.available_after_reserve_milli, window.unit)}.`;
      rows.push({ item, parent });
      if (Number.isSafeInteger(window.measured_usage_milli) && window.measured_usage_milli > 0) {
        const measured = new vscode.TreeItem(`Measured usage: ${window.pool_id} / ${window.window_id}`);
        measured.iconPath = new vscode.ThemeIcon('check');
        measured.description = nativeAmount(window.measured_usage_milli, window.unit);
        measured.tooltip = 'Settled usage measured from the provider allowance window change for this Swarm booking.';
        rows.push({ item: measured, parent });
      }
      if (Number.isSafeInteger(window.outstanding_estimate_milli) && window.outstanding_estimate_milli > 0) {
        const estimated = new vscode.TreeItem(`Estimated usage: ${window.pool_id} / ${window.window_id}`);
        estimated.iconPath = new vscode.ThemeIcon('clock');
        estimated.description = nativeAmount(window.outstanding_estimate_milli, window.unit);
        estimated.tooltip = 'Unsettled durable reservation. This is an estimate, not measured provider usage.';
        rows.push({ item: estimated, parent });
      }
    }
    if (run.capacity?.windows_truncated) {
      const item = new vscode.TreeItem('More allocation windows');
      item.description = 'readout capped at 32';
      rows.push({ item, parent });
    }
    if (run.benefit?.decision) {
      const item = new vscode.TreeItem(`Planning: ${run.benefit.decision}`);
      item.iconPath = new vscode.ThemeIcon('lightbulb');
      const reason = (run.benefit.reason || 'reason unknown').replaceAll('_', ' ');
      const planned = run.benefit.max_parallel_workers;
      const ceiling = run.policy?.effective?.max_workers;
      item.description = Number.isSafeInteger(planned) && Number.isSafeInteger(ceiling) &&
        planned < ceiling ? `${planned} of ${ceiling} worker ceiling · ${reason}` : reason;
      item.tooltip = `Latest recorded planning decision. Current admission limit may differ. ${item.description}`;
      rows.push({ item, parent });
    }
    if (run.availability?.state) {
      const observation = run.availability;
      const expired = !Number.isSafeInteger(observation.expires_ms) || observation.expires_ms <= Date.now();
      const item = new vscode.TreeItem(`Last eligibility: ${expired ? 'expired' : observation.state}`);
      item.iconPath = new vscode.ThemeIcon(expired ? 'question' :
        observation.state === 'blocked' ? 'warning' : 'check');
      item.description = (observation.reason ||
        (expired ? 'refresh needed' : 'eligible when observed')).replaceAll('_', ' ');
      item.tooltip = `Recorded ${new Date(observation.observed_ms).toLocaleString()}. ` +
        (expired ? 'This observation has expired; refresh eligibility before admitting work.' :
          'This was the last eligibility observation; admission revalidates it.');
      rows.push({ item, parent });
    }
    for (const window of run.availability?.allowance_windows || []) {
      const expired = !Number.isSafeInteger(run.availability.expires_ms) ||
        run.availability.expires_ms <= Date.now();
      const item = new vscode.TreeItem(`${window.pool_id} · ${window.window_id}${expired ? ' (expired)' : ''}`);
      item.iconPath = new vscode.ThemeIcon(expired || window.remaining_milli == null ? 'question' : 'graph');
      const amount = Number.isSafeInteger(window.remaining_milli) ?
        nativeAmount(window.remaining_milli, window.unit) : 'unknown';
      const confidence = window.confidence || 'unknown';
      const change = Number.isSafeInteger(window.change_milli) ?
        window.change_milli < 0 ? `down ${nativeAmount(-window.change_milli, window.unit)}` :
          window.change_milli > 0 ? `up ${nativeAmount(window.change_milli, window.unit)}` : 'unchanged' : null;
      const labeledAmount = confidence === 'unknown' ? 'unknown allowance' :
        confidence === 'estimated' && amount !== 'unknown' ? `estimated ${amount}` : amount;
      item.description = [labeledAmount, change].filter(Boolean).join(' · ');
      const usable = Number.isSafeInteger(window.observed_usable_milli) ?
        nativeAmount(window.observed_usable_milli, window.unit) : 'unknown';
      item.tooltip = `${window.pool_id} / ${window.window_id} · ${confidence} observation\n` +
        `Remaining ${amount}; unreserved and unprotected ${usable}. ` +
        `Recorded ${new Date(run.availability.observed_ms).toLocaleString()}. ` +
        (expired ? 'Expired; refresh before admitting work.' :
          'Last observation, not live usage; admission revalidates it.');
      item.accessibilityInformation = { label: `Last observed allowance for ${window.pool_id}, ${window.window_id}: ${item.description}${expired ? ', expired' : ''}` };
      rows.push({ item, parent });
    }
    if (run.availability?.allowance_windows_truncated) {
      const item = new vscode.TreeItem('More allowance windows');
      item.description = `showing 100 of ${run.availability.allowance_window_count}`;
      rows.push({ item, parent });
    }
    const constraint = run.capacity?.current_constraint;
    if (constraint?.kind) {
      const label = String(constraint.kind).replaceAll('_', ' ');
      const item = new vscode.TreeItem(`Current constraint: ${label}`);
      item.iconPath = new vscode.ThemeIcon(constraint.kind === 'capacity_available' ? 'check' : 'warning');
      const workerSlots = `${constraint.worker_slots_used || 0} of ${constraint.worker_slots_limit || 0} worker slots used`;
      item.description =
        constraint.kind === 'eligibility' ? String(constraint.reason || 'blocked').replaceAll('_', ' ') :
        constraint.kind === 'review_backlog' ? `${constraint.pending_review || 0} done, awaiting review` :
        constraint.kind === 'global_agent_limit' ? `${constraint.agent_slots_used || 0} of ${constraint.agent_slots_limit || 0} agent slots used` :
        constraint.kind === 'growth_wave' ? `${constraint.wave_admitted || 0} of ${constraint.growth_per_wave || 0} started this wave` :
        workerSlots;
      item.tooltip = 'The guard that would hold the next worker, in the order admission applies them: eligibility, review backlog, the worker ceiling, the app-wide agent limit, the growth wave, then account allowance.';
      rows.push({ item, parent });
    }
    const last = run.capacity?.last_admission;
    if (last) {
      const held = last.status === 'blocked';
      const item = new vscode.TreeItem(held ? 'Last admission held' : 'Last admission: admitted');
      item.iconPath = new vscode.ThemeIcon(held ? 'warning' : 'check');
      item.description = held ? String(last.reason || 'reason unknown').replaceAll('_', ' ') : `${last.job_id} → ${last.target_id}`;
      item.tooltip = `Job ${last.job_id} · target ${last.target_id}\n${item.description}\nRecorded ${new Date(last.observed_ms).toLocaleString()}. Current eligibility may have changed.`;
      rows.push({ item, parent });
    } else {
      const item = new vscode.TreeItem('No admission recorded');
      item.iconPath = new vscode.ThemeIcon('question');
      item.description = 'current limit unknown';
      rows.push({ item, parent });
    }
    const usage = new vscode.TreeItem(`Provider usage ${run.capacity?.provider_usage_state || 'unknown'}`);
    usage.iconPath = new vscode.ThemeIcon(run.capacity?.provider_usage_state === 'unknown' ? 'question' : 'pulse');
    usage.description = run.capacity?.provider_usage_state === 'unknown' ?
      'no durable usage recorded' : 'durable booking usage; see measured and estimated rows';
    rows.push({ item: usage, parent });
    return rows;
  }
  swarmWorkerNode(worker, parent) {
    const run = this.model.run(worker.overseer_run_id);
    const item = new vscode.TreeItem(run?.title || 'Worker', this.expansion('swarm-worker:' + worker.overseer_run_id, !!run && this.kidsOf(run.id).length > 0));
    item.id = `swarm-worker:${worker.overseer_run_id}`;
    item.iconPath = this.icon(worker.harness);
    item.description = plainStatus(worker.status === 'running' ? 'working' : worker.status);
    const profile = worker.profile_id ? this.model.profile(worker.profile_id) : undefined;
    item.tooltip = [HARNESS_NAME[worker.harness] || worker.harness, accountLabel(profile), worker.model, worker.status].filter(Boolean).join(' · ');
    item.accessibilityInformation = { label: `${item.label}, Worker, ${item.tooltip}` };
    item.contextValue = 'swarm-worker';
    item.command = { command: 'overseer.selectRun', title: 'Open worker', arguments: [worker.overseer_run_id] };
    return { item, worker, run, swarmMemberRunId: worker.overseer_run_id, parent };
  }
  needsSection(list) {
    const item = new vscode.TreeItem('Needs you', this.expansion('section:needs'));
    item.id = 'section:needs';
    item.iconPath = new vscode.ThemeIcon('bell-dot', new vscode.ThemeColor('charts.orange'));
    item.description = String(list.length);
    item.accessibilityInformation = { label: `Needs you, ${list.length}` };
    item.contextValue = 'section-needs';
    return { item, section: 'needs', list };
  }
  needsRow(a, parent) {
    if (a.overseer) {
      // Overseer needs the owner (AC-199): proposals that wait, conflicts that need a decision.
      const item = new vscode.TreeItem('Overseer');
      item.id = 'needs:overseer';
      item.iconPath = new vscode.ThemeIcon('comment-discussion', new vscode.ThemeColor('charts.orange'));
      item.description = a.label; item.tooltip = a.detail;
      item.accessibilityInformation = { label: `Overseer, ${a.label}: ${a.detail}` };
      item.contextValue = 'needs-overseer';
      item.command = { command: 'overseer.talk', title: 'Open', arguments: [] };
      return { item, parent, needs: a };
    }
    const run = this.model.run(a.run_id); const task = run && this.model.task(run.task_id);
    if (!run) return undefined;
    // One row may stand for several agents (Continuity's waiting agents): it brings its own title.
    const item = new vscode.TreeItem(a.title || task?.title || run.title);
    item.id = 'needs:' + run.id;
    // The provider's mark (AC-68), the reason as text, and the same status badge as the agent's row.
    item.iconPath = this.icon(run.harness);
    item.resourceUri = vscode.Uri.from({ scheme: 'overseer-agent', path: '/' + run.id });
    item.description = a.label;
    item.tooltip = `${task?.title || run.title}\n${a.detail}`;
    item.accessibilityInformation = { label: `${task?.title || run.title}, ${a.label}: ${a.detail}` };
    item.contextValue = 'needs';
    item.command = { command: 'overseer.selectRun', title: 'Open', arguments: [run.id] };
    return { item, run, parent, needs: a };
  }
  /** To review (AC-254): drawn as Needs you is, beside it at the top. */
  reviewSection(list) {
    const item = new vscode.TreeItem('To review', this.expansion('section:review'));
    item.id = 'section:review';
    item.iconPath = new vscode.ThemeIcon('sparkle', new vscode.ThemeColor('charts.green'));
    item.description = String(list.length);
    item.accessibilityInformation = { label: `To review, ${list.length}` };
    item.contextValue = 'section-review';
    return { item, section: 'review', list };
  }
  /** An agent at its end not reviewed yet: its unreviewed mark (the badge), its state and how long ago it ended. */
  reviewRow(run, parent) {
    const task = this.model.task(run.task_id);
    if (!task) return undefined;
    const state = STATUS_TEXT[run.status] || plainStatus(run.status);
    const State = state.charAt(0).toUpperCase() + state.slice(1);
    const when = ago(run.ended_ms || run.created_ms);
    const item = new vscode.TreeItem(task.title || run.title);
    item.id = 'review:' + run.id;
    item.iconPath = this.icon(run.harness);
    item.resourceUri = vscode.Uri.from({ scheme: 'overseer-agent', path: '/' + run.id });
    item.description = [State, when].filter(Boolean).join(' · ');
    item.tooltip = `${task.title || run.title}\n${State}, to review · ${path.basename(task.repo_root || '')}`;
    // Named by its group first, as a screen reader moves through it ("To review: Site header, done, ended 5m ago").
    item.accessibilityInformation = { label: `To review: ${task.title || run.title}, ${state}${when ? `, ended ${when === 'now' ? 'just now' : `${when} ago`}` : ''}` };
    item.contextValue = 'review';
    // Opening an agent at its end opens its review, which clears its mark (extension.js selectRunNow).
    item.command = { command: 'overseer.selectRun', title: 'Open', arguments: [run.id] };
    return { item, run, parent, review: true };
  }
  /** Archived (setting overseer.sideBar.showArchived): the archived agents, below every repository. */
  archivedSection(list) {
    const item = new vscode.TreeItem('Archived', this.expansion('section:archived'));
    item.id = 'section:archived';
    item.iconPath = new vscode.ThemeIcon('archive');
    item.description = String(list.length);
    item.accessibilityInformation = { label: `Archived, ${list.length}` };
    item.contextValue = 'section-archived';
    return { item, section: 'archived', list };
  }
  /** Added repositories (most recent first) with no agent in the list: not among `shown`. */
  addedOnlyRepos(shown) {
    const seen = new Set(shown);
    return (this.model.addedRepos || []).map(r => r.path).filter(p => !seen.has(p) && seen.add(p));
  }
  /** The one row of an added repository with no agents yet: clicking it starts one there. */
  noAgentsRow(parent) {
    const item = new vscode.TreeItem('No agents yet', vscode.TreeItemCollapsibleState.None);
    item.id = 'empty:' + parent.repo;
    item.iconPath = new vscode.ThemeIcon('add');
    item.description = 'start one here';
    item.tooltip = `Start an agent in ${path.basename(parent.repo)}`;
    item.accessibilityInformation = { label: `No agents yet in ${path.basename(parent.repo)}. Start one here.` };
    item.contextValue = 'repo-empty';
    item.command = { command: 'overseer.newAgent', title: 'New Agent', arguments: [{ repo: parent.repo }] };
    return { item, parent, emptyRepo: parent.repo };
  }
  repoNode(repo, added = false) {
    const tasks = this.visibleTasks().filter(t => t.repo_root === repo);
    const active = tasks.filter(t => ACTIVE.has(this.rootOf(t)?.status)).length;
    // AC-256: the badge counts finished work not reviewed yet too, so a repository that just
    // finished several agents never looks untouched; it reaches nothing once all are reviewed.
    const fresh = tasks.map(t => this.rootOf(t)).filter(r => r && !ACTIVE.has(r.status) && this.unreviewed(r));
    const toReview = fresh.filter(r => Rollup.DONE.has(r.status)).length, failed = fresh.length - toReview;
    const item = new vscode.TreeItem(path.basename(repo), this.expansion('repo:' + repo));
    item.id = 'repo:' + repo;
    item.iconPath = new vscode.ThemeIcon('repo');
    item.description = [active && String(active), toReview && `${toReview} to review`, failed && `${failed} failed`].filter(Boolean).join(' · ');
    item.tooltip = [repo, active && `${active} working`, toReview && `${toReview} done, to review`, failed && `${failed} failed, to review`].filter(Boolean).join('\n');
    item.accessibilityInformation = { label: `${path.basename(repo)}, ${tasks.length} agent${tasks.length === 1 ? '' : 's'}${active ? `, ${active} active` : ''}${toReview ? `, ${toReview} to review` : ''}${failed ? `, ${failed} failed` : ''}` };
    item.contextValue = 'repo';
    return added ? { item, repo, added } : { item, repo };
  }
  agentNode(task, parent) {
    const run = this.rootOf(task);
    const m = this.model;
    const kids = this.kidsOf(run.id).length + this.earlierAgents(run).length;
    const item = new vscode.TreeItem(task.title, this.expansion('agent:' + task.id, kids > 0));
    item.id = this.rowId('agent:' + task.id, kids > 0);
    item.iconPath = this.icon(run.harness);
    item.resourceUri = vscode.Uri.from({ scheme: 'overseer-agent', path: '/' + run.id });
    // Working agents show their badge (●); finished ones say how long ago. Oversight (AC-199):
    // held, watched, watching and in conflict, from the daemon's state.
    const o = (m.state.overseer && m.state.overseer.run_id ? (m.state.oversight || {})[run.id] : undefined) || {};
    const voiced = this.handlers.voiceTargeted?.().has(run.id);
    const marks = [voiced && '🎙 voice', o.held && '⏸ held', o.watched && '◉ watched', o.watching && o.watching.length && '◉ watching', o.conflicts && `⚠ ${o.conflicts} conflict${o.conflicts === 1 ? '' : 's'}`].filter(Boolean);
    const fresh = !ACTIVE.has(run.status) && this.unreviewed(run);
    // The ✦ badge marks it (its colour, tooltip and accessible name say "to review"); the row's words stay short.
    // AC-243: what its work became, first: "Merged into main (1a2b3c4)".
    const landed = ACTIVE.has(run.status) ? '' : Landing.text((m.state.landings || {})[run.workspace_id]);
    const profile = run.profile_id ? m.profile(run.profile_id) : undefined;
    // The account it runs on, always (AC-235): the plan and the shortened email beside the provider's logo.
    const goal = run.goal;
    // The group is a prefix on the account it shows (AC-318), once there is more than Personal.
    const groups = m.state.account_groups || [];
    const brief = accountBrief(profile);
    item.description = [goal && `Goal: ${Goal.state(goal)}`, landed, ACTIVE.has(run.status) ? '' : ago(run.ended_ms || run.created_ms), brief && GroupWords.prefixed(groups, task.account?.group, brief), ...marks].filter(Boolean).join(' · ');
    const ws = m.workspace(run.workspace_id);
    const status = (STATUS_TEXT[run.status] || run.status) + (landed ? ` · ${landed}` : '');
    item.tooltip = new vscode.MarkdownString([`**${task.title}**`, `${status}${(run.plain_reason || run.exit_reason) && !ACTIVE.has(run.status) ? ` — ${run.plain_reason || Plain.plain(run.exit_reason, 200)}` : ''}`,
      goal && `**Goal · ${Goal.state(goal)}**\n\n${goal.condition}${Goal.reason(goal) ? `\n\n${Goal.reason(goal)}` : ''}`,
      [HARNESS_NAME[run.harness] || run.harness, GroupWords.prefixed(groups, task.account?.group, accountLabel(profile) || ''), run.model].filter(Boolean).join(' · '), GroupWords.shown(groups) && GroupWords.startedOn(task), ws ? `${ws.kind === 'current' ? 'current checkout' : ws.branch} · ${path.basename(task.repo_root)}` : ''].filter(Boolean).join('\n\n'));
    item.accessibilityInformation = { label: `${task.title}, ${status}${fresh ? ', to review' : ''}${goal ? `, Goal: ${Goal.state(goal)}` : ''}, ${HARNESS_NAME[run.harness] || run.harness}${profile ? ', ' + accountLabel(profile) : ''}${marks.length ? ', ' + marks.map(x => x.replace(/^\S+ /, '')).join(', ') : ''}` };
    if (marks.length) item.tooltip.appendMarkdown(`\n\n${[voiced && 'A spoken request is for this agent', o.held && `Held: ${o.hold_reason || ''}`, o.watched && 'Watched by another agent', o.watching && o.watching.length && 'Watching another agent', o.conflicts && `${o.conflicts} open conflict${o.conflicts === 1 ? '' : 's'}`, o.area && o.area.length && `Area: ${o.area.join(', ')}`].filter(Boolean).join('\n\n')}`);
    const pinned = (this.handlers.pinned?.() || []).includes(run.id);
    // `-work`: its workstream has changes to propose (the plan its chat already read), the only time
    // its menu offers Open Pull Request.
    const work = !ACTIVE.has(run.status) && !!this.model.landing?.hasWork?.(run.id);
    item.contextValue = `agent-${ACTIVE.has(run.status) ? 'active' : 'done'}${task.archived_ms ? '-archived' : ''}${work ? '-work' : ''}${pinned ? '-pinned' : ''}`;
    item.command = { command: 'overseer.selectRun', title: 'Open', arguments: [run.id] };
    return { item, run, task, parent };
  }
  /** The handed-off agents folded under one, newest first: not the runs of its own thread (a move
   * to or from a local model shows as one agent, like an account switch). */
  earlierAgents(run) {
    const thread = new Set(OneThread.earlierRuns(id => this.model.run(id), run.id).map(r => r.id));
    return (this.continuity?.predecessors(run) || []).filter(p => !thread.has(p.run.id));
  }
  /** The agents whose work this one took over (Gate L), folded under it, newest first. */
  earlier(node) {
    if (!node.task || !this.continuity) return [];
    return this.earlierAgents(node.run).map(({ run, reason }) => {
      const why = { offline: 'the connection was lost', back_online: 'Overseer switched it back to a cloud account', user: 'moved by you' }[reason] || String(reason).replace(/^provider_unreachable:(.*)$/, (m, p) => `${{ openai: 'OpenAI', anthropic: 'Claude' }[p] || p} could not be reached`);
      const name = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'Local model', antigravity: 'Antigravity' }[run.harness] || run.harness;
      const item = new vscode.TreeItem(`Earlier: ${name}`);
      item.id = 'earlier:' + run.id;
      item.iconPath = this.icon(run.harness);
      item.description = `handed off · ${why}`;
      item.tooltip = new vscode.MarkdownString(`**${run.title}**\n\nHanded off: ${why}.\n\n${[name, run.model].filter(Boolean).join(' · ')}`);
      item.accessibilityInformation = { label: `Earlier agent, ${name}, handed off, ${why}` };
      item.contextValue = 'agent-earlier';
      item.command = { command: 'overseer.selectRun', title: 'Open', arguments: [run.id] };
      return { item, run, parent: node, earlier: true };
    });
  }
  childNode(run, parent) {
    const kids = this.kidsOf(run.id).length;
    const item = new vscode.TreeItem(run.title, this.expansion('run:' + run.id, kids > 0));
    item.id = this.rowId('run:' + run.id, kids > 0);
    item.iconPath = this.icon(run.harness);
    item.resourceUri = vscode.Uri.from({ scheme: 'overseer-agent', path: '/' + run.id });
    item.description = ACTIVE.has(run.status) ? '' : ago(run.ended_ms || run.created_ms);
    const status = STATUS_TEXT[run.status] || run.status;
    item.tooltip = new vscode.MarkdownString(`**${run.title}**\n\n${status} · native child${run.relation_confidence?.startsWith('exact') ? '' : ' (inferred)'}`);
    item.accessibilityInformation = { label: `${run.title}, ${status}, native child` };
    item.contextValue = 'agent-child';
    item.command = { command: 'overseer.selectRun', title: 'Open', arguments: [run.id] };
    return { item, run, parent };
  }
}

const SHORT = { openai: 'ChatGPT', anthropic: 'Claude', local: 'OpenCode' };
/** An account whose sign-in is open, on its row in the Accounts view. */
const SIGNING_IN = 'Signing in…';

class AccountsProvider {
  constructor(model, extensionUri) {
    this.model = model; this.extensionUri = extensionUri;
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.emitter.event;
    this.shown = undefined;
    model.onDidChange(() => this.refresh());
    vscode.workspace.onDidChangeConfiguration?.(e => { if (e.affectsConfiguration('overseer.accountsTree')) { this.shown = undefined; this.refresh(); } });
  }
  /**
   * Redraws the tree only when a row would look or act differently. A whole-tree refresh makes
   * VS Code forget every row's handle until it fetches the rows again, so a context-menu action
   * picked in that moment (Remove Account…, Sign Out) reaches its command with no account. The
   * model changes on every agent event; the accounts rarely do.
   */
  refresh() {
    const shown = this.signature();
    if (shown !== undefined && shown === this.shown) return false;
    this.shown = shown;
    this.emitter.fire();
    return true;
  }
  signature() {
    const row = node => {
      const { label, description, tooltip, contextValue, iconPath, accessibilityInformation, collapsibleState, id, checkboxState } = node.item;
      return { id, label, description, tooltip: tooltip?.value ?? tooltip, contextValue, iconPath, accessibilityInformation, collapsibleState, checkbox: checkboxState?.state,
        plan: node.plan, email: node.email, usage: node.usage,
        profile: node.profile && { id: node.profile.id, name: node.profile.name, harness: node.profile.harness, is_system: node.profile.is_system } };
    };
    try { return JSON.stringify(this.getChildren().map(node => [row(node), this.getChildren(node).map(child => [row(child), this.getChildren(child).map(row)])])); } catch { return undefined; }
  }
  getTreeItem(node) { return node.item; }
  /** The account groups (AC-308): Personal first, from the daemon's state. */
  groups() {
    const groups = this.model.state.account_groups || this.model.all?.account_groups;
    return groups?.length ? groups : [{ id: 'personal', name: 'Personal', enabled: true, accounts: [], deletable: false }];
  }
  /** The group an account is in: the one listing it, else Personal. */
  groupOf(id) { const groups = this.groups(); return groups.find(g => (g.accounts || []).includes(id)) || groups.find(g => g.id === 'personal') || groups[0]; }
  /**
   * How the tree lists providers under a group (AC-310; the owner chooses by seeing both):
   * 'short' lists only the providers that have accounts in the group, plus one "Add account" row;
   * 'full' lists every provider under every group, each with its own add button.
   */
  treeStyle() { return vscode.workspace.getConfiguration('overseer').get('accountsTree') === 'full' ? 'full' : 'short'; }
  /**
   * Groups at the top (AC-310), each with its switch (the row's checkbox), rename and delete; under
   * each group its providers, then that group's accounts under their provider, as the tree was
   * before groups. While Personal is the only group the group row is not drawn: the tree reads as
   * it did before groups, with Add group at the end (hide the group word).
   */
  getChildren(node) {
    const accounts = this.model.accounts || this.model.state.profiles.map(p => ({ id: p.id, name: p.name, provider: { codex: 'openai', claude: 'anthropic', opencode: 'local', antigravity: 'antigravity' }[p.harness], kind: p.is_system ? 'follows-app' : 'fixed', harnesses: [p.harness] }));
    const providers = this.model.providers;
    const style = this.treeStyle();
    const groups = this.groups();
    // Which rows, in which order, under which group: the shared tree, which every select drawn
    // like this one uses too (the limit card's), so they can't drift.
    const rows = node ? node.rows : GroupWords.tree({ groups, accounts, providers, style, adds: true });
    if (!rows) return [];
    return rows.map(row => {
      if (row.kind === 'add-group') {
        const add = new vscode.TreeItem(row.label);
        add.id = row.id;
        add.iconPath = new vscode.ThemeIcon(row.icon);
        add.command = { command: 'overseer.addAccountGroup', title: 'Add Group' };
        add.contextValue = 'group-add';
        add.accessibilityInformation = { label: 'Add group' };
        return { item: add, addGroup: true };
      }
      if (row.kind === 'add-account') {
        const g = row.group;
        const add = new vscode.TreeItem(row.label);
        add.id = row.id;
        add.iconPath = new vscode.ThemeIcon(row.icon);
        add.command = { command: 'overseer.addProfile', title: 'Add Account', arguments: [{ inGroup: g }] };
        add.tooltip = groups.length > 1 ? `Add an account to ${g.name}` : 'Add an account';
        add.contextValue = 'account-add';
        add.accessibilityInformation = { label: groups.length > 1 ? `Add account to ${g.name}` : 'Add account' };
        return { item: add, addAccount: true, inGroup: g };
      }
      if (row.kind === 'group') {
        const g = row.group;
        const item = new vscode.TreeItem(row.label, vscode.TreeItemCollapsibleState.Expanded);
        item.id = row.id;
        item.iconPath = new vscode.ThemeIcon(row.icon, row.dim ? new vscode.ThemeColor('disabledForeground') : undefined);
        // Its checkbox says on or off; no words repeat it.
        item.description = '';
        const boxes = vscode.TreeItemCheckboxState || { Checked: 1, Unchecked: 0 };
        item.checkboxState = { state: g.enabled ? boxes.Checked : boxes.Unchecked, tooltip: g.enabled ? `Turn ${g.name} off` : `Turn ${g.name} on`, accessibilityInformation: { label: `${g.name} ${g.enabled ? 'on' : 'off'}` } };
        const n = (g.accounts || []).length;
        item.tooltip = new vscode.MarkdownString(`**${g.name}** — ${g.enabled ? 'on' : 'off: none of its accounts can be used'}\n\n${n} account${n === 1 ? '' : 's'}`);
        item.accessibilityInformation = { label: `${g.name} group, ${g.enabled ? 'on' : 'off'}, ${n} account${n === 1 ? '' : 's'}` };
        item.contextValue = `group${g.id === 'personal' ? '-personal' : ''}${g.deletable ? '-empty' : ''}`;
        return { item, group: g, rows: row.children };
      }
      if (row.kind === 'provider') {
        // Added accounts stay discoverable when their harness is missing (their status explains it).
        const pr = row.provider, g = row.group;
        const item = new vscode.TreeItem(row.label, row.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
        item.id = row.id;
        item.iconPath = new vscode.ThemeIcon(row.icon);
        item.description = row.description;
        item.tooltip = pr.available ? `${pr.label}${groups.length > 1 ? ' in ' + g.name : ''}` : Plain.plain(pr.why, 200);
        // The short tree adds accounts from its one "Add account" row; the full tree from each provider.
        item.contextValue = pr.available && pr.id !== 'local' && style === 'full' ? 'provider' : 'provider-unavailable';
        return { item, provider: pr, inGroup: g, rows: row.children };
      }
      return this.accountRow(row, node);
    });
  }
  /**
   * The same tree as plain rows for the one accounts tree (media/account-tree.js), which draws the
   * Accounts side bar as it draws an agent's switcher and the limit card's select: each row's checkbox (a group's or an account's own switch), its inline actions
   * and its menu, the same as the native tree's context menu. `nodes` keeps each row's node, for
   * the commands its actions run.
   */
  rows(node) {
    if (!node) this.nodes = new Map();
    const words = it => typeof it.tooltip === 'string' ? it.tooltip : String(it.tooltip?.value || '').replace(/\*\*|`/g, '');
    return this.getChildren(node).map(n => {
      const it = n.item;
      const kind = n.group ? 'group' : n.account ? 'account' : n.provider ? 'provider' : n.addGroup ? 'add-group' : n.addAccount ? 'add-account' : 'row';
      const themed = it.iconPath && typeof it.iconPath.id === 'string';
      const row = { id: it.id, kind, label: String(it.label), description: it.description || '', title: words(it),
        ...(themed ? { icon: it.iconPath.id } : {}),
        dim: !!(themed && it.iconPath.color && it.iconPath.color.id === 'disabledForeground') };
      this.nodes.set(row.id, n);
      const c = it.contextValue || '';
      if (n.group) row.check = { checked: !!n.group.enabled, label: `${n.group.name}: turn ${n.group.enabled ? 'off' : 'on'}` };
      if (n.account) row.check = { checked: n.account.enabled !== false, label: `${n.account.name}: turn ${n.account.enabled !== false ? 'off' : 'on'}` };
      if (n.account) { row.plan = n.plan || ''; row.email = n.email || ''; if (n.usage) row.usage = n.usage; }
      if (it.command) row.command = it.command.command;
      const actions = [], menu = [];
      if (n.account) {
        if (n.retryInstall) actions.push({ id: 'overseer.retryToolInstall', icon: 'refresh', label: ToolInstall.TRY_AGAIN });
        if (/^profile-.*-signedout-on$/.test(c)) actions.push({ id: 'overseer.signIn', icon: 'sign-in', label: 'Sign In' });
        if (/^profile-/.test(c)) menu.push({ id: 'overseer.signIn', label: 'Sign In…' });
        if (/^profile-/.test(c)) menu.push({ id: 'overseer.renameProfile', label: 'Rename Account…' });
        if (/^profile-isolated-signedin-/.test(c)) menu.push({ id: 'overseer.signOut', label: 'Sign Out' });
        if (/^profile-/.test(c)) menu.push({ id: 'overseer.moveAccountToGroup', label: 'Move to Group…' });
        if (/-on$/.test(c)) menu.push({ id: 'overseer.turnAccountOff', label: 'Turn Account Off' });
        if (/-off$/.test(c)) menu.push({ id: 'overseer.turnAccountOn', label: 'Turn Account On' });
        menu.push('sep', { id: 'overseer.removeAccount', label: 'Remove Account…' });
        row.drag = true; row.drop = true;
      } else if (n.group) {
        actions.push({ id: 'overseer.renameAccountGroup', icon: 'edit', label: 'Rename Group' });
        if (c === 'group-empty') actions.push({ id: 'overseer.deleteAccountGroup', icon: 'trash', label: 'Delete Group' });
        menu.push({ id: 'overseer.addProfile', label: 'Add Account…' }, { id: 'overseer.renameAccountGroup', label: 'Rename Group…' });
        if (c === 'group-empty') menu.push('sep', { id: 'overseer.deleteAccountGroup', label: 'Delete Group' });
        row.drop = true;
      } else if (n.provider) {
        if (c === 'provider') actions.push({ id: 'overseer.addProfile', icon: 'person-add', label: 'Add Account' });
        row.drop = !!n.inGroup;
      }
      if (actions.length) row.actions = actions;
      if (menu.length) row.menu = menu;
      if (n.group || n.provider) row.children = this.rows(n);
      return row;
    });
  }
  /** The command argument for a row: the node the native tree gave its commands. */
  nodeOf(id) { return this.nodes?.get(id); }

  /** One account under its provider: its status, and why it can't be used when it can't. */
  accountRow(row, node) {
    const a = row.account, inGroup = row.group, accounts = this.model.accounts || [];
    {
      const p = this.model.profile(a.id) || { id: a.id, name: a.name, harness: node?.provider?.id || a.provider, is_system: a.kind === 'follows-app' };
      const st = this.model.profileStatus.get(a.id);
      const item = new vscode.TreeItem(a.name);
      item.id = 'profile:' + a.id;
      // Its own switch (AC-324): an account turned off shows "off"; one waiting for its group to
      // be picked says so.
      const own = a.enabled === false, waits = a.needs_group;
      const onOff = own ? '-off' : '-on';
      let detail = 'status not checked';
      // Its tool is being installed, or could not be (Try again on the row).
      const install = ToolInstall.row(st, Plain.harness(st?.install?.tool || p.harness));
      if (st) {
        if (!st.installed) detail = install ? install.text : 'not installed'; // the Agent menu's words for it too (B9)
        // The plan and the email say which account it is (AC-235): they are the row's own chip and
        // gray email, so the words here are only what they can't say.
        else detail = ''; // signed out or not yet read: its email's place says Not signed in
      }
      // Its sign-in is open: the row says so until its own status says it is signed in.
      const signingIn = !!this.model.signingIn?.has(a.id) && !st?.logged_in;
      if (signingIn) detail = SIGNING_IN;
      // Local models run through Ollama on this machine: there is no account to sign in to (AC-95).
      if (a.id === 'local-ollama') {
        item.description = 'no account needed';
        item.iconPath = new vscode.ThemeIcon('server');
        item.accessibilityInformation = { label: `${a.name}, no account needed` };
        item.tooltip = 'Local models through Ollama on this machine. No account, no network, no cost.';
        item.contextValue = 'profile-local' + onOff;
        if (row.off) { item.description = own ? '' : GroupWords.accountDescription(item.description, row); item.iconPath = new vscode.ThemeIcon('server', new vscode.ThemeColor('disabledForeground')); }
        return { item, profile: p, account: a, inGroup };
      }
      // Its usage limits as its harness reported them (AC-62) go under its name as chips (account-tree.js).
      const usage = this.model.accountUsage?.get(a.id);
      item.description = detail;
      item.iconPath = st?.logged_in ? new vscode.ThemeIcon('account') : new vscode.ThemeIcon('circle-slash');
      item.accessibilityInformation = { label: `${a.name}, ${st?.logged_in ? 'signed in' : 'not signed in'}${detail && st?.logged_in ? ', ' + detail : ''}${a.kind === 'follows-app' ? `, ${COMPUTER_SIGN_IN.toLowerCase()}` : ''}` };
      item.tooltip = new vscode.MarkdownString(`**${a.name}** — ${node.provider.label}${(p.account || a.account)?.email ? `\n\n${(p.account || a.account).label}` : ''}\n\n${a.kind === 'follows-app' ? `${COMPUTER_SIGN_IN}: it follows ${a.follows}. It changes when that app switches accounts; Overseer never signs it out.` : `Fixed account with its own credential folder: \`${p.home || ''}\`. The desktop app switching accounts does not change it.`}\n\nUsable by: ${(a.harnesses || []).map(h => HARNESS_NAME[h] || h).join(', ')}${a.last_used_ms ? `\n\nLast used ${new Date(a.last_used_ms).toLocaleString()}` : ''}\n\n${usage?.reported ? `Usage (${usage.source}): ${(usage.windows || []).map(w => `${w.label} ${Math.round(w.used * 100)}%${w.resets_at_ms ? `, resets ${new Date(w.resets_at_ms).toLocaleString()}` : ''}`).join('; ')}` : 'Usage: not reported by this harness yet'}`);
      // The sign-in state picks the menu: Sign In for a signed-out account, Sign Out only for a signed-in one.
      item.contextValue = `${a.kind === 'follows-app' ? 'profile-system' : 'profile-isolated'}-${st?.logged_in ? 'signedin' : 'signedout'}${onOff}`;
      if (install) item.tooltip.appendMarkdown(`\n\n${install.tip}`);
      // An account that is off, or whose group is off, can't be used (AC-313, AC-324): it says so,
      // and its logo dims. Off means no background reads either, so its status is not shown.
      // Off, or in a group that is off (AC-313, AC-324): its own checkbox, or its group's, says so,
      // and it dims; the tooltip says why. An account that is off is never read, so no status shows.
      if (row.off) { item.description = own ? '' : GroupWords.accountDescription(st ? item.description : '', row); item.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('disabledForeground')); item.accessibilityInformation = { label: `${a.name}, ${row.off === 'off' ? 'turned off' : row.off}` }; item.tooltip.appendMarkdown(`\n\n${row.off === 'off' ? 'Turned off' : row.off}: it can't be used now.`); }
      if (waits) { item.description = `${item.description} · pick its group`; item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')); item.tooltip.appendMarkdown(`\n\n${waits}`); }
      else if ((a.duplicates || []).length) item.tooltip.appendMarkdown('\n\nThe same account is also listed as ' + a.duplicates.map(id => accounts.find(x => x.id === id)?.name || id).join(', ') + '.');
      // A signed-in account that is on shows its usage, or that its harness reported none; one that is off is never read.
      const rowUsage = GroupWords.rowUsage({ signedIn: !!st?.logged_in, off: !!row.off, usage });
      const shown = rowUsage ? { usage: rowUsage } : {};
      // Off is never read: only a sign-in already seen is shown, never "Not signed in".
      const tail = signingIn ? { plan: '', email: '' } : row.off && !st?.logged_in ? this.storedPlanAndEmail(p, a) : this.planAndEmail(p, a, st);
      return { item, profile: p, account: a, inGroup, ...tail, ...shown, ...(install?.retry && !row.off ? { retryInstall: true } : {}) };
    }
  }

  /** The plan and email Overseer keeps for the account, with no sign-in state. */
  storedPlanAndEmail(p, a) {
    const shown = p.account || a.account || {};
    return { plan: shown.plan || '', email: shown.email || '' };
  }

  /** An account row's plan chip and gray email: the plan and email the daemon
   *  read, else the identity's plan and short fingerprint, else "Not signed in" in the email's place. */
  planAndEmail(p, a, st) {
    const shown = p.account || a.account || {};
    if (!st?.logged_in) return { plan: '', email: st?.installed === false ? '' : NOT_SIGNED_IN };
    // The identity's own plan word stands in until the daemon has named the plan, as the daemon names it ("pro_lite" is "Pro Lite").
    const words = String(st.identity?.plan || '').split(/[_\-\s]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
    return { plan: shown.plan || words, email: shown.email || (st.identity?.account_fingerprint || st.identity?.fingerprint || '').slice(0, 8) };
  }
}

module.exports = { Model, AgentsProvider, AccountsProvider, ACTIVE, statusIcon, ago, accountName, accountTip, accountLabel, accountShort, accountBrief, NOT_SIGNED_IN, COMPUTER_SIGN_IN };
