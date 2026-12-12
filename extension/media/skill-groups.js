// Compare skills: a group is one skill and its versions. Agents always get the skill under its one
// name; Overseer serves the next version on each use and saves every set of uses.
// The daemon (daemon/src/mods/versions.rs) owns the versions and the results files.
// Pure functions, no DOM and no VS Code. (UMD: `require` in Node, `window.OverseerSkillGroups` in a webview.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerSkillGroups = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const TOOLS = [['claude', 'Claude Code'], ['codex-app', 'Codex'], ['opencode', 'OpenCode'], ['antigravity', 'Antigravity']];

  /** Where a listed skill comes from, in plain words. */
  function sourceWords(piece) {
    const s = piece.source || {};
    if (s.kind === 'mod') return `from ${s.mod_name || s.mod_id}`;
    if (s.scope === 'project') return 'from this repository';
    return `from ${s.tool || 'the tool'}`;
  }

  /** The skills to drag, by name. The source shows only when two listed skills share a name. */
  function skills(pieces) {
    const rows = (pieces || []).filter(p => p && p.name);
    const count = rows.reduce((n, p) => n.set(p.name, (n.get(p.name) || 0) + 1), new Map());
    return rows.map(p => ({
      name: p.name, key: `${p.name}\u0000${p.fingerprint || sourceWords(p)}`, versions: p.versions === true,
      label: count.get(p.name) > 1 ? `${p.name} · ${sourceWords(p)}` : p.name,
    })).sort((a, b) => a.label.localeCompare(b.label));
  }

  /** A version's row: its number in serving order, its words, and whether it is served next. */
  function rows(group) {
    return (group && group.versions || []).map(v => ({ id: v.id, number: v.index + 1, own: v.id === 'own',
      label: v.id === 'own' ? 'Its own .md' : v.label, next: v.index === group.index }));
  }

  /** "Version 2 of 3 is served next". */
  function next(group) {
    if (!group || !group.count) return '';
    if (group.count === 1) return 'No versions yet: agents get its own .md.';
    return `Version ${group.index + 1} of ${group.count} is served next.`;
  }

  /** A set's line: "set-01 · own → v2 → v3 · complete". */
  function setLine(set) {
    const order = (set.uses || []).map(u => u === 'own' ? 'own .md' : u).join(' → ');
    return `${set.name} · ${order || 'no uses yet'} · ${set.complete ? 'complete' : 'in progress'}`;
  }

  /** The daemon's own words when it wrote them for people; otherwise a plain sentence. */
  function plainError(e) {
    if (e && e.code === 'invalid_skill' && e.message) return e.message;
    if (e && e.code === 'DAEMON_DISCONNECTED') return 'Overseer is not connected. Reconnect, then try again.';
    return 'Overseer could not change the versions. Try again.';
  }

  return { TOOLS, sourceWords, skills, rows, next, setLine, plainError };
});
