// "Follow Overseer's agents": while it is on, the Agent view shows the agent Overseer last acted
// on. It is not the Agent view's own Follow, which shows the file an agent edits.
const SETTING = 'chat.followOverseerAgents';
const FROM_OVERSEER = 'From Overseer: ';
// Overseer's own acts on one agent: a start (Auto's pick too), an answer to its open question, a
// continue on another account (the event is the successor's) and a retry.
const ACTS = new Set(['start', 'answer', 'continue', 'retry']);

class OverseerAgentFollow {
  /** `read()` and `write(on)` reach the one stored setting, shared by every window. */
  constructor({ read, write }) {
    this.read = read;
    this.write = write;
    this.startSeq = undefined;
    this.queued = new Map();
  }

  get on() { return this.read() === true; }

  set(on) { return this.write(on === true); }

  /** The daemon finished replaying its log: events up to `cursor` happened before this app started. */
  started(cursor) {
    if (this.startSeq === undefined) this.startSeq = Number(cursor) || 0;
  }

  /** Whether `event` happened after the app started, not in the replayed log. */
  isNew(event) {
    return this.startSeq !== undefined && Number(event?.seq) > this.startSeq;
  }

  /** The agent Overseer acted on with `event`, if it is newer than the app's start. */
  actedOn(event) {
    const runId = event?.run_id;
    if (!runId || !this.isNew(event)) return undefined;

    if (event.kind === 'overseer_action') return this.act(event.payload) ? runId : undefined;

    if (event.kind === 'queued' && event.source === 'overseer') {
      this.queued.set(runId, (this.queued.get(runId) || 0) + 1);
      return runId;
    }

    return this.sentTurn(event) ? runId : undefined;
  }

  /** Whether an action of Overseer's acts on its agent; a swarm's start acts on its director. */
  act(payload) {
    if (payload?.action === 'swarm') return payload.op === 'start';
    return ACTS.has(payload?.action);
  }

  /** A later turn Overseer sent; one already announced when it was queued is not announced again. */
  sentTurn(event) {
    const turn = event.kind === 'turn_started' && !event.payload?.copied ? event.payload?.turn : undefined;
    if (!turn || !(Number(turn.n) > 1) || !String(turn.prompt || '').startsWith(FROM_OVERSEER)) return false;

    const waiting = this.queued.get(event.run_id) || 0;
    if (!waiting) return true;

    this.queued.set(event.run_id, waiting - 1);
    return false;
  }
}

module.exports = { OverseerAgentFollow, SETTING };
