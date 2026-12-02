// The agent head's Mods line: what reaches each agent next turn, your own harness settings
// (the built-in mods) included. Read from the daemon's mods.why; cached per run and dropped when
// mods change or a turn starts, so the head always says whether your CLAUDE.md reaches the agent.
const T = require('./mods-text');
class AppliedMods {
  /** changed() re-renders the hosts (the model's change event). */
  constructor(client, changed) {
    Object.assign(this, { client, changed }); this.cache = new Map(); this.pending = new Set(); this.generation = 0;
    this.onEvent = ev => {
      if (ev.kind === 'mods_changed') { this.generation++; if (this.cache.size) { this.cache.clear(); this.changed(); } }
      else if (['mods_applied', 'turn_started'].includes(ev.kind) && ev.run_id && this.cache.delete(ev.run_id)) this.changed();
    };
    this.onConnected = () => { this.generation++; this.cache.clear(); };
    client.on('event', this.onEvent); client.on('connected', this.onConnected);
  }
  /** The run's summary, or undefined while it is being read. */
  get(runId) {
    if (!runId) return undefined;
    if (this.cache.has(runId)) return this.cache.get(runId) || undefined;
    this.read(runId);
    return undefined;
  }
  async read(runId) {
    if (this.pending.has(runId) || !this.client.connected) return;
    this.pending.add(runId); const generation = this.generation;
    let summary = null;
    try { summary = T.headSummary(await this.client.request('mods.why', { run_id: runId })) || null; } catch { summary = null; }
    finally { this.pending.delete(runId); }
    if (generation !== this.generation) return this.read(runId);
    const before = JSON.stringify(this.cache.get(runId));
    this.cache.set(runId, summary);
    if (JSON.stringify(summary) !== before) this.changed();
  }
  dispose() { this.client.off('event', this.onEvent); this.client.off('connected', this.onConnected); }
}
module.exports = { AppliedMods };
