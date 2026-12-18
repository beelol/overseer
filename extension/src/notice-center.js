// The window's Notices: one list of everything agents tell the owner, the same
// shape everywhere (media/notice-model.js). It reads the daemon's events into Notices, holds the ones
// this window makes itself (`add`: `problem`, an owner's action on an agent that did not happen), sends those to the agent's chat as `notice` events
// (run-feed.js streams them with the daemon's), and keeps the bubbled list Overseer's own chat shows
// (media/home.js): every notice of a task Overseer started, and those of a task the owner started
// once the owner asked Overseer about that agent (`bubbles`).
// A bubbled question or permission is answered from Overseer's chat through `answer`, the same path
// as the agent's own card.
'use strict';
const { EventEmitter } = require('events');
const Model = require('../media/notice-model.js');
const Plain = require('../media/plain-words.js');

class NoticeCenter extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.list = new Model.NoticeList();
    this.local = new Set(); // ids of the notices this window made (they have no daemon event)
    this.answers = new Map(); // notice id -> submitted action, until the daemon settles it
    this.noticeSequences = new Map(); // notice id -> latest offer or resolution
    this.sequences = new Map(); // run id -> last applied event, including reconnect replay
    this.turns = new Map(); // run id -> turns it started, as seen
    this.model = undefined; this.session = undefined; this.timer = undefined;
    this.answerer = undefined; // (runId, message) => the agent card's handler (run-actions.js)
    this.problems = 0; this.line = undefined; // the window's last line, until a surface shows it
    this.shows = undefined; // (runId) => whether that agent's chat is on screen
  }

  /** Reads the daemon's events (and their replay on connecting) into the list. */
  attach({ client, model }) {
    this.model = model;
    client.on('event', event => this.onEvent(event));
    return this;
  }

  run(runId) { return this.model?.run?.(runId); }
  /** Who started the run's task (notice-model.js startedBy). */
  startedBy(runId) {
    const run = this.run(runId);
    return Model.startedBy({ run, task: run && this.model?.task?.(run.task_id), oversight: this.model?.state?.oversight });
  }
  /** Overseer's own runs (its chat, its watchers) and sub-agents tell nothing of their own. */
  quiet(runId) {
    const run = this.run(runId);
    if (!run || run.parent_run_id) return true;
    const st = this.model?.state || {};
    return run.id === st.overseer?.run_id || ['overseer', 'watcher'].includes(st.oversight?.[run.id]?.role);
  }

  onEvent(event) {
    if (!event || event.kind === 'notice' || !event.run_id || this.quiet(event.run_id)) return;
    const settled = Model.resolution(event);
    const currentResolution = settled && (!Number.isSafeInteger(event.seq) || event.seq > (this.noticeSequences.get(settled.id) ?? -1));
    if (currentResolution) {
      if (Number.isSafeInteger(event.seq)) this.noticeSequences.set(settled.id, event.seq);
      if (this.list.resolve(settled.id, settled.resolved)) {
        this.answers.delete(settled.id);
        this.changed();
      }
    }
    if (Number.isSafeInteger(event.seq)) {
      if (event.seq <= (this.sequences.get(event.run_id) ?? -1)) return;
      this.sequences.set(event.run_id, event.seq);
    }
    // A new turn ends the last one's limit (one limit Notice per turn).
    if (event.kind === 'turn_started') {
      const turn = this.turns.get(event.run_id) || 0;
      if (this.list.resolve(`limit:${event.run_id}:${turn}`, 'closed')) this.changed();
      this.turns.set(event.run_id, turn + 1);
    }
    const turn = this.turns.get(event.run_id) || 0, limitId = `limit:${event.run_id}:${turn}`;
    const limit = this.list.get(limitId);
    // Continuity moved past the limit by itself (another account, harness or a local model): it
    // ends there and never reaches Overseer's chat.
    const moved = (event.kind === 'account_switch' && event.payload?.reason !== 'owner') || (event.kind === 'handoff' && event.payload?.predecessor === event.run_id);
    if (moved && limit && !limit.resolved && limit.kind === 'limit') { this.list.resolve(limitId, 'moved'); this.changed(); }
    // The run stopped or waits at its limit: no other account can take it. The limit says it,
    // once, as the agent's stuck notice (its failure is the same news).
    const STUCK = ['failed', 'disconnected', 'interrupted', 'waiting_for_user', 'waiting_for_connection'];
    if (event.kind === 'status' && limit && !limit.resolved && STUCK.includes(event.payload?.status)) {
      if (limit.kind !== 'out_of_usage') {
        const who = this.run(event.run_id)?.title || 'The agent';
        this.list.add({ ...limit, kind: 'out_of_usage', title: `${who} reached its usage limit, and no other account can take it right now` });
        this.changed();
      }
      if (['failed', 'disconnected'].includes(event.payload?.status)) return;
    }
    const notice = Model.fromEvent(event, { startedBy: this.startedBy(event.run_id), title: this.run(event.run_id)?.title, turn });
    // A later reading of the same limit (the daemon's trouble event can come after the run failed)
    // never turns "out of usage" back into a passing limit.
    if (notice && notice.kind === 'limit' && this.list.get(notice.id)?.kind === 'out_of_usage') return;
    if (notice) {
      if (Number.isSafeInteger(event.seq)) this.noticeSequences.set(notice.id, event.seq);
      this.list.add(notice);
      this.changed();
    }
  }

  /** A Notice as the chat's event: its seq changes when the notice does, so the card is redrawn. */
  static event(notice) {
    return { seq: `notice:${notice.id}:${notice.resolved || 'open'}`, kind: 'notice', run_id: notice.run_id, ts_ms: notice.created_at, source: 'overseer', payload: { notice } };
  }

  /** A notice this window made: into the list, and to the agent's chat. */
  add(fields) {
    const notice = this.list.add(Model.make({ started_by: this.startedBy(fields.run_id), ...fields }));
    this.local.add(notice.id);
    this.emit('event', NoticeCenter.event(notice));
    this.changed();
    return notice;
  }
  resolve(id, how) {
    const notice = this.list.resolve(id, how);
    if (!notice) return undefined;
    if (this.local.has(id)) this.emit('event', NoticeCenter.event(notice));
    this.changed();
    return notice;
  }

  /**
   * Something the owner asked of an agent did not happen: a card in that agent's chat. `title` says
   * what did not happen; the card's line says why, in plain words, when the error has any.
   */
  problem(runId, title, error) {
    const run = this.run(runId), why = Plain.why(error, 600);
    const said = title ? (why ? `${title}: ${why}` : `${title}. Try again.`) : Plain.failure(error);
    if (!run) return this.say(said, { error: true });
    // Its chat is not on screen: the window's line says it too, naming the agent.
    if (this.shows && !this.shows(runId)) this.say(`“${run.title}”: ${said}`, { error: true });
    return this.add({ id: `problem:${runId}:${++this.problems}`, run_id: runId, kind: 'problem', title: String(title || Model.LABELS.problem), body: why, resolved: 'done' });
  }

  /** A line about no agent: the window's own line (home's composer shows it; command-center.js). */
  say(text, { error = false } = {}) {
    const line = { text: String(text || ''), error: !!error };
    if (!line.text) return undefined;
    this.line = line;
    this.emit('line', line);
    return line;
  }
  /** The line a surface that just opened has yet to show, once. */
  takeLine() { const line = this.line; this.line = undefined; return line; }

  /** The notices this window made for these runs, as chat events (a chat opened after them). */
  localEvents(runIds) {
    return this.list.all().filter(n => this.local.has(n.id) && runIds.has(n.run_id)).map(NoticeCenter.event);
  }

  /** Overseer's session (overseer.session): what the owner asked it, for the bubbling policy. */
  setSession(session) { this.session = session; this.changed(); }

  /** The notices Overseer's chat shows, each with the agent it is from. */
  bubbled() {
    const agents = (this.model?.state?.runs || []).filter(r => !r.parent_run_id).map(r => ({ id: r.id, title: r.title }));
    const asked = Model.askedAbout(this.session?.messages, agents);
    return this.list.all()
      // An agent's question reaches Overseer's chat as the daemon's own relay (same rule, worded answers).
      .filter(n => !this.quiet(n.run_id) && !n.data.relayed && Model.bubbles(n, { askedAt: asked.get(n.run_id) }))
      .map(n => ({ notice: n, from: this.run(n.run_id)?.title || 'an agent' }));
  }

  /**
   * Answers a notice from Overseer's chat: the action's message is the one the
   * agent's own card sends, handed to the same handler (`answerer`: run-actions.js handleRunMessage,
   * set by the window). The daemon's answer event then settles the notice everywhere, the agent's
   * card and the bubbled one alike.
   */
  async answer(noticeId, actionId) {
    const notice = this.list.get(noticeId);
    if (!notice) throw new Error('That notice is gone.');
    if (notice.resolved) throw new Error(`Already answered (${String(notice.resolved).replace(/_/g, ' ')}).`);
    const action = (notice.actions || []).find(a => a.id === actionId && !a.todo);
    if (!action || !action.message) throw new Error('That answer is given in the agent\'s chat.');
    if (!this.answerer) throw new Error('Overseer is not connected to its agents yet.');
    const content = JSON.stringify([notice.title, notice.body, notice.actions], (key, value) => key === 'revision' ? undefined : value);
    const previous = this.answers.get(noticeId);
    if (previous && previous.content === content) {
      if (previous.actionId !== actionId) throw new Error('An answer is already being delivered.');
      await previous.delivery;
      return notice;
    }
    const submitted = { actionId, content };
    this.answers.set(noticeId, submitted);
    submitted.delivery = Promise.resolve().then(() => this.answerer(notice.run_id, action.message));
    try {
      const result = await submitted.delivery;
      if (['not_sent', 'not_written'].includes(result?.delivery) && this.answers.get(noticeId) === submitted) this.answers.delete(noticeId);
    } catch (error) {
      if (error.delivery !== 'uncertain' && this.answers.get(noticeId) === submitted) this.answers.delete(noticeId);
      throw error;
    }
    return notice;
  }

  changed() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.emit('bubbled', this.bubbled()); }, 60);
    this.timer.unref?.();
  }
}

/** The window's one list. */
const center = new NoticeCenter();
module.exports = { NoticeCenter, center };
