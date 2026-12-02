// Content-free, bounded native Agent UI preferences. Grid presentations have their own store.
const identityFields = ['repository', 'mode', 'target', 'runId'];
const text = (value, max) => typeof value === 'string' && value.length <= max;
const finite = value => Number.isFinite(value) && Math.abs(value) <= 100000000;
function sanitize(state, identity) {
  if (!state || !identity || !identityFields.every(key => text(identity[key], 2048) && state[key] === identity[key]) || !identity.runId) return;
  const out = Object.fromEntries(identityFields.map(key => [key, identity[key]]));
  for (const key of ['selected', 'filter']) if (text(state[key], 512)) out[key] = state[key];
  if (finite(state.scrollTop) && state.scrollTop >= 0) out.scrollTop = state.scrollTop;
  if (finite(state.navWidth) && state.navWidth >= 160 && state.navWidth <= 2000) out.navWidth = state.navWidth;
  for (const key of ['navCollapsed', 'hierarchy']) if (typeof state[key] === 'boolean') out[key] = state[key];
  if (Array.isArray(state.openDirs)) out.openDirs = state.openDirs.filter(value => text(value, 512)).slice(0, 128);
  const a = state.anchor;
  if (a && text(a.id, 512) && finite(a.offset)) {
    out.anchor = { id: a.id, offset: a.offset };
    if (Number.isSafeInteger(a.line) && a.line > 0 && a.line <= 10000000 && finite(a.lineOffset)) Object.assign(out.anchor, { line: a.line, lineOffset: a.lineOffset });
  }
  return out;
}
class PresentationCache {
  constructor(limit = 100) { this.limit = limit; this.entries = new Map(); }
  key(identity) { return JSON.stringify(identityFields.map(key => identity[key])); }
  put(state, identity) {
    const value = sanitize(state, identity); if (!value) return false;
    const key = this.key(identity); this.entries.delete(key); this.entries.set(key, value);
    while (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value);
    return true;
  }
  get(identity) {
    const key = this.key(identity), value = this.entries.get(key); if (!value) return;
    this.entries.delete(key); this.entries.set(key, value); return JSON.parse(JSON.stringify(value));
  }
  dropRun(runId) { for (const [key, value] of this.entries) if (value.runId === runId) this.entries.delete(key); }
  clear() { this.entries.clear(); }
  get size() { return this.entries.size; }
}
module.exports = { PresentationCache };
