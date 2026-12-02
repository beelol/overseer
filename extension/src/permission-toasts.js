// The "requested permission" toast (AC-240) for news only. A window that connects (or reconnects
// after a restart) first receives the daemon's replay of past events: a permission in that replay
// is toasted only if it is still waiting once the replay ends, never one already answered.
class PermissionToasts {
  /**
   * live(): the event stream is past the replay (daemon-client `live`).
   * pending(runId, requestId): the request still waits for an answer (the run's `attention`).
   * refresh(): reloads the state `pending` reads. show(event): the toast.
   */
  constructor({ live, pending, refresh = async () => {}, show }) {
    this.live = live; this.pending = pending; this.refresh = refresh; this.show = show;
    this.held = new Map(); // run:request -> replayed permission event
  }

  static key(event) { return `${event.run_id || ''}:${event.payload?.request_id ?? event.seq}`; }

  onEvent(event) {
    if (event?.kind === 'permission_answered') { this.held.delete(PermissionToasts.key(event)); return; }
    if (event?.kind !== 'permission' || event.payload?.auto_allowed) return; // the daemon allowed its own tool: nothing waits
    if (this.live()) this.show(event);
    else this.held.set(PermissionToasts.key(event), event);
  }

  /** The replay ended: what it held is shown only if that request is still waiting. */
  async onReplayed() {
    const held = [...this.held.values()];
    this.held.clear();
    if (!held.length) return;
    await this.refresh();
    for (const event of held) if (this.pending(event.run_id, event.payload?.request_id)) this.show(event);
  }
}

module.exports = { PermissionToasts };
