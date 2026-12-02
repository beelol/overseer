// Streams runs to a webview: each subscribed run's retained history (paged, merged by sequence,
// including its native descendants), then live events batched every 40 ms so bursts of thousands
// of events become a few messages. Shared by run panels, the dashboard chat and grid tiles.
const vscode = require('vscode');
const { ACTIVE, accountLabel, accountShort, accountTip } = require('./views');
const GroupWords = require('../media/account-groups-text.js');
const { runChildren } = require('./shared/run-children');
const OneThread = require('./shared/one-thread');
const { center: noticeCenter } = require('./notice-center');

const PROVIDER_SHORT = { openai: 'ChatGPT', anthropic: 'Claude', local: 'OpenCode' };

/**
 * The task's account line and menu (AC-318, AC-322, AC-326): the account it started on and the one
 * it runs on now, its group as a prefix once there is more than Personal; its allowed groups and
 * accounts (every account, across harnesses: Overseer may move it across them inside the set), and
 * whether Overseer may switch it.
 */
function accountMenuFor(model, runId) {
  const run = model.run?.(runId);
  const task = run && model.task?.(run.task_id);
  const profile = run?.profile_id && model.profile?.(run.profile_id);
  if (!task || !profile) return undefined;
  const groups = model.state?.account_groups || [];
  const shown = GroupWords.shown(groups);
  const started = task.started_on;
  // Every account by its own label; its provider is its logo.
  const nameOf = a => a.name;
  return { group: shown ? ownGroup(model, profile.id) || task.account?.group : undefined, startedOn: shown ? GroupWords.startedOn(task) : '',
    // Which account, in full (AC-235): plan, shortened email and whose login, with its group once
    // there is more than Personal.
    startedLabel: (() => { const p = (started && model.profile?.(started.profile_id)) || profile; const words = accountLabel(p) || started?.account || ''; return shown && (started?.group || task.account?.group) ? `${started?.group || task.account?.group} · ${words}` : words; })(),
    // The group of the account this run is on, never the task's newer one beside an older account
    // (live run read "Work · … · ChatGPT A").
    nowLabel: (() => { const words = accountLabel(profile); const group = ownGroup(model, profile.id) || task.account?.group; return shown && group ? `${group} · ${words}` : words; })(),
    // This computer's own sign-in says so in the header's tooltip.
    nowTip: accountTip(profile),
    // The permission mode it runs in, Overseer's, the same on every harness (AC-328).
    mode: run.permission_mode?.label || '',
    startGroup: started?.group_id, active: ['queued', 'starting', 'running'].includes(run.status), taskGroups: task.account_switch?.groups || null, taskAccounts: task.account_switch?.accounts || null,
    groups: groups.map(g => ({ id: g.id, name: g.name, enabled: g.enabled })),
    accounts: (model.accounts || []).filter(a => a.id !== 'local-ollama-codex').map(a => { const why = accountBlock(model, a); return { id: a.id, name: nameOf(a), short: a.name, account: a.account, tip: accountTip(a), group_id: a.group_id, group: a.group, provider: a.provider, enabled: a.enabled !== false, usable: !why, why, current: a.id === profile.id, started: a.id === started?.profile_id, harnesses: a.harnesses || [] }; }) };
}

/** The group the account is in, from the accounts the daemon lists. */
function ownGroup(model, profileId) {
  return (model.accounts || []).find(a => a.id === profileId)?.group;
}

/**
 * Why an account can't be switched to now, in the Accounts view's words, or '': its group or its
 * own switch is off, its harness is not installed, or it is signed out (review:
 * "Switch to" offered OpenCode's default login, which was not installed). An account whose status
 * has not been read yet is not refused for it.
 */
function accountBlock(model, a) {
  if (a.usable === false) return a.unusable_reason || 'off';
  const st = model.profileStatus?.get?.(a.id);
  if (st && st.installed === false) return 'not installed';
  if (st && st.installed && st.logged_in === false && a.id !== 'local-ollama') return GroupWords.NOT_SIGNED_IN;
  return '';
}

function runMessage(model, runId, steering) {
  const run = model.run(runId);
  if (!run) return undefined;
  const profile = run.profile_id && model.profile(run.profile_id);
  const task = model.task(run.task_id);
  const accountMenu = accountMenuFor(model, runId);
  return { run, accountMenu, profile: profile ? accountLabel(profile) : undefined, profileTip: profile ? accountTip(profile) : '', account: profile ? { label: accountLabel(profile), short: accountShort(profile), default: !!profile.account?.default, tip: accountTip(profile) } : undefined, provider: profile?.provider, workspace: model.workspace(run.workspace_id), turns: model.state.turns?.[runId] || [], prompt: task?.prompt, taskId: task?.id, archived: !!task?.archived_ms,
    repo: task?.repo_root, trusted: vscode.workspace.isTrusted, active: ACTIVE.has(run.status), queued: steering?.queued(runId),
    followUpSupported: !String(run.capabilities?.follow_up || '').startsWith('unsupported'),
    interruptSupported: !String(run.capabilities?.interrupt || '').startsWith('unsupported'),
    children: runChildren(model.descendants(runId)),
    // AC-243: what its work became and what it can do with it (Merge, Open PR, Cancel merge, Clean up).
    land: run.parent_run_id ? undefined : model.landing?.summary(runId),
    // G9: the account's model list, the same catalogue the New Agent composer shows.
    modelCatalog: model.modelCatalog?.(run.profile_id || `system-${run.harness === 'codex-app' ? 'codex' : run.harness}`),
    // The head's Mods line (your own harness settings included); undefined while it is read.
    mods: model.appliedMods?.get(runId),
    // G4: a rewound or forked-from message to put back in the reply box (each id once), and
    // whether this agent's messages offer Rewind and Fork (not a sub-agent's, not Overseer's own).
    draft: require('./drafts').get(runId),
    rewindable: !run.parent_run_id && run.id !== model.state?.overseer?.run_id && (model.state?.oversight || {})[run.id]?.role !== 'overseer' };
}

class RunFeed {
  /** post(msg) sends to the webview; label(runId) names the source of an event. */
  /** `thread`: a chat, which shows the earlier runs of the root's thread as its own (a move to or
   * from a local model, shared/one-thread.js); the Audit's feed leaves it off and lists each run. */
  constructor(client, model, post, { accepts = () => true, includeTurns = false, thread = false } = {}) {
    this.client = client; this.model = model; this.post = post;
    this.accepts = accepts; this.includeTurns = includeTurns; this.thread = thread;
    this.roots = new Map(); // root run id -> Set(run ids including descendants)
    this.earlier = new Map(); // root run id -> Set(the earlier runs of its thread)
    this.queue = []; this.flush = undefined;
    this.lastSeq = 0; this.turnVersions = new Map(); this.turnTimers = new Map();
    this.listener = event => {
      if (typeof event.seq === 'number') this.lastSeq = Math.max(this.lastSeq, event.seq);
      if (!this.accepts(event)) return;
      for (const [root, ids] of this.roots) {
        if (!ids.has(event.run_id)) continue;
        if (event.kind === 'child' && event.payload?.child?.id) ids.add(event.payload.child.id);
        if (this.includeTurns && ['turn_started', 'turn_done', 'turn_replaced', 'status', 'child', 'handoff'].includes(event.kind)) this.queueTurns(root);
        const shown = this.inThread(root, event);
        if (!shown) continue;
        this.queue.push({ root, event: shown, label: this.label(event.run_id) });
        if (!this.flush) this.flush = setTimeout(() => { this.flush = undefined; const items = this.queue; this.queue = []; this.post({ type: 'events', items }); }, 40);
      }
    };
    client.on('event', this.listener);
    // The Notices this window makes (notice-center.js `add`) reach the chat as events of their own.
    noticeCenter.on('event', this.listener);
  }

  label(runId) { const run = this.model.run(runId); return !run ? runId : run.parent_run_id ? `child · ${run.title}` : run.harness; }

  /** Subscribes to exactly these root runs (history is sent for newly added ones). */
  async set(rootIds, { history = true, limit } = {}) {
    const want = new Set(rootIds.filter(Boolean));
    for (const id of [...this.roots.keys()]) if (!want.has(id)) { this.roots.delete(id); this.earlier.delete(id); clearTimeout(this.turnTimers.get(id)); this.turnTimers.delete(id); this.turnVersions.delete(id); }
    const added = [...want].filter(id => !this.roots.has(id));
    for (const id of added) {
      const earlier = this.thread ? OneThread.earlierRuns(r => this.model.run(r), id).map(r => r.id) : [];
      this.earlier.set(id, new Set(earlier));
      this.roots.set(id, new Set([...earlier, id, ...this.model.descendants(id).map(d => d.id)]));
    }
    if (history) await Promise.all(added.map(id => this.sendHistory(id, limit)));
  }

  async sendHistory(root, limit) {
    const ids = this.roots.get(root); if (!ids) return;
    let capped = false;
    const fetchAll = async id => {
      const out = [];
      for (let after = 0, page = 0; page < 20; page++) {
        const list = await this.client.request('events.list', { run_id: id, after, limit: 5000 });
        out.push(...list.events);
        if (list.events.length < 5000) break;
        if (page === 19) capped = true;
        after = list.events[list.events.length - 1].seq;
      }
      return out;
    };
    const version = this.turnVersions.get(root) || 0;
    const histories = await Promise.all([...ids].map(fetchAll));
    let events = histories.flat().sort((a, b) => a.seq - b.seq);
    // This window's Notices for these runs, in time order among the daemon's events.
    for (const n of noticeCenter.localEvents(ids)) {
      const at = events.findIndex(e => (e.ts_ms || e.ts || 0) > n.ts_ms);
      if (at < 0) events.push(n); else events.splice(at, 0, n);
    }
    // Read turns after the events: this snapshot incorporates at least this sequence boundary.
    const through = events.reduce((max, e) => typeof e.seq === 'number' ? Math.max(max, e.seq) : max, this.lastSeq);
    const turns = this.includeTurns ? await this.readTurns(ids) : undefined;
    if (this.roots.get(root) !== ids) return;
    let truncated = capped || events.some(e => e.kind === 'retention');
    events = events.filter(this.accepts).map(e => this.inThread(root, e)).filter(Boolean);
    if (limit && events.length > limit) truncated = true;
    if (limit && events.length > limit) events = events.slice(-limit);
    this.post({ type: 'history', root, events: events.map(e => ({ event: e, label: this.label(e.run_id) })), truncated, ...(turns && version === (this.turnVersions.get(root) || 0) ? { turns, through } : {}) });
  }

  /**
   * An event as the root's chat shows it. An earlier run of its thread speaks as the root (one
   * chat, like an account switch); what only said that the work moved is left out: the handoff
   * between the runs, the earlier run's "handed off" status, the lines "Transitioning to …" and
   * "Continued from …", and the prompt Overseer built for the next run's first turn (its reply
   * shows under the Continuity card). `undefined` when the chat leaves the event out.
   */
  inThread(root, event) {
    const earlier = this.earlier.get(root);
    if (!earlier || !earlier.size) return event;
    const thread = id => id === root || earlier.has(id);
    if (!thread(event.run_id)) return event;
    const p = event.payload || {};
    if (event.kind === 'handoff' && thread(p.predecessor) && thread(p.successor)) return undefined;
    if (event.kind === 'status' && p.status === 'handed_off' && earlier.has(event.run_id)) return undefined;
    if (event.kind === 'output' && p.role === 'system' && p.continuity && /^(Transitioning to |Moving to |Continued from |Switched this agent )/.test(p.text || '')) return undefined;
    let shown = event;
    if (event.kind === 'turn_started' && p.turn && OneThread.HANDOFF_PROMPT.test(p.turn.prompt || '') && earlier.has(OneThread.predecessorId(this.model.run(event.run_id)))) {
      shown = { ...shown, payload: { ...p, turn: { ...p.turn, prompt: '' }, handoff_prompt: true } };
    }
    // An earlier run's turn is the thread's, but Rewind and Fork act on the root's own turns only.
    if (earlier.has(event.run_id)) shown = { ...shown, run_id: root, earlier_run: event.run_id, payload: event.kind === 'turn_started' ? { ...shown.payload, earlier_run: true } : shown.payload };
    return shown;
  }

  async readTurns(ids) {
    return (await Promise.all([...ids].map(async id =>
      (await this.client.request('run.turns', { run_id: id })).map(turn => ({ ...turn, actor: this.label(id) }))))).flat();
  }

  queueTurns(root) {
    this.turnVersions.set(root, (this.turnVersions.get(root) || 0) + 1);
    if (this.turnTimers.has(root)) return;
    this.turnTimers.set(root, setTimeout(() => {
      this.turnTimers.delete(root);
      this.sendTurns(root).catch(() => { if (this.roots.has(root)) this.post({ type: 'turnsError', root }); });
    }, 40));
  }

  async sendTurns(root) {
    const ids = this.roots.get(root); if (!ids) return;
    const version = this.turnVersions.get(root) || 0, through = this.lastSeq;
    const turns = await this.readTurns(ids);
    if (this.roots.get(root) === ids && version === (this.turnVersions.get(root) || 0))
      this.post({ type: 'turns', root, turns, through });
  }

  refreshDescendants() { for (const [root, ids] of this.roots) for (const d of this.model.descendants(root)) ids.add(d.id); }
  dispose() { clearTimeout(this.flush); for (const timer of this.turnTimers.values()) clearTimeout(timer); this.roots.clear(); this.client.off('event', this.listener); noticeCenter.off('event', this.listener); }
}

module.exports = { RunFeed, runMessage, accountMenuFor };
