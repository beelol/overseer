// "Follow Overseer's agents": while it is on, the Agent view shows the agent Overseer last started
// or sent a turn to. It is not the Agent view's own Follow, which shows the file an agent edits.
const SETTING = 'chat.followOverseerAgents';
const FROM_OVERSEER = 'From Overseer: ';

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

  /** The agent Overseer started or sent a turn to with `event`, if it is newer than the app's start. */
  actedOn(event) {
    const runId = event?.run_id;
    if (!runId || this.startSeq === undefined || !(Number(event.seq) > this.startSeq)) return undefined;

    if (event.kind === 'overseer_action') return event.payload?.action === 'start' ? runId : undefined;

    if (event.kind === 'queued' && event.source === 'overseer') {
      this.queued.set(runId, (this.queued.get(runId) || 0) + 1);
      return runId;
    }

    return this.sentTurn(event) ? runId : undefined;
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
