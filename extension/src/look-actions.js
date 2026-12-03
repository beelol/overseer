// Overseer chat's look actions move the owner around the app: select an agent, open its review,
// a file or its worktree, show its work. The daemon keeps them in its event log, and a client that
// connects replays that log from the start, so every relaunch used to carry out old look actions
// again (a file search popping up, agents selected by themselves). They act only on events newer
// than the app's start: the daemon's own sequence number marks it, as the cursor it reports when
// its first replay ends.
const LOOK_ACTIONS = new Set(['focus', 'open_review', 'open_file', 'open_worktree', 'show_work']);

class LookActions {
  constructor() {
    this.startSeq = undefined;
  }

  /** The daemon finished replaying its log: events up to `cursor` happened before this app started. */
  started(cursor) {
    if (this.startSeq !== undefined) return;
    this.startSeq = Number(cursor) || 0;
  }

  /** Whether `event` is a look action to carry out now: one newer than the app's start. */
  wanted(event) {
    if (event?.kind !== 'overseer_action') return false;
    if (!LOOK_ACTIONS.has(event.payload?.action)) return false;
    return this.startSeq !== undefined && Number(event.seq) > this.startSeq;
  }
}

module.exports = { LookActions, LOOK_ACTIONS };
