// Display-only allowance updates. No model prompts or account configuration changes.
const INTERVAL_MS = 5 * 60 * 1000;
function fromSnapshot(snapshot) {
  if (!snapshot || !Number.isFinite(snapshot.observed_ms) || !Array.isArray(snapshot.windows)) return;
  const windows = snapshot.windows.filter(w => Number.isFinite(w.used_percent) && w.used_percent >= 0 && w.used_percent <= 100)
    .map(w => ({ label: w.duration_mins === 300 ? '5 hours' : w.duration_mins === 10080 ? 'week' :
      w.duration_mins ? `${w.duration_mins} min` : w.window,
      used: w.used_percent / 100, resets_at_ms: w.reset_ms, bucket: w.bucket_id, model: w.model }));
  if (!windows.length) return; // A metadata response without limits is not a new usage reading.
  return { reported: true, source: 'Codex account query', observed_ms: snapshot.observed_ms,
    plan: snapshot.windows.find(w => w.plan_type)?.plan_type, windows,
    limited: snapshot.ordinary_usage_allowed === false || windows.some(w => w.used >= 1) };
}
class AccountUsage {
  constructor(client, model, now = Date.now) {
    this.client = client; this.model = model; this.now = now;
    this.attempts = new Map(); this.pending = new Map();
  }
  retain(id, reading) {
    const values = this.model.accountUsage ||= new Map();
    const previous = values.get(id);
    if (!reading?.reported || (previous?.reported && (previous.observed_ms || 0) > (reading.observed_ms || 0))) return;
    values.set(id, reading);
  }
  refresh(profile, options = {}) {
    if (this.pending.has(profile.id)) return this.pending.get(profile.id);
    const task = this.read(profile, options).finally(() => this.pending.delete(profile.id));
    this.pending.set(profile.id, task);
    return task;
  }
  async read(profile, { active = false } = {}) {
    try { this.retain(profile.id, await this.client.request('account.usage', { id: profile.id })); } catch { /* retain last reported value */ }
    if (profile.harness !== 'codex' || active) return;
    const now = this.now(), last = this.attempts.get(profile.id);
    if (last !== undefined && now >= last && now - last < INTERVAL_MS) return;
    this.attempts.set(profile.id, now); // Failures are throttled too; never retry in a loop.
    try {
      const result = await this.client.request('auto.quota.refresh', { profile_id: profile.id, timeout_ms: 4000 });
      this.retain(profile.id, fromSnapshot(result.snapshot));
    } catch { /* offline, unsupported daemon, or active profile: keep its original timestamp */ }
  }
}
module.exports = { AccountUsage, fromSnapshot, INTERVAL_MS };
