// Compare skills (A/B): the sequence the owner drags together, and the words for a running group.
// The daemon (daemon/src/mods/skill_compare.rs) owns the runs and the results files.
// Pure functions, no DOM and no VS Code. (UMD: `require` in Node, `window.OverseerSkillGroups` in a webview.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerSkillGroups = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const NONE = 'none';
  const MAX_VARIANTS = 8, MAX_SETS = 20;
  const letter = i => String.fromCharCode(65 + i);

  /** What can go into a group: each installed skill bundle, and the run without one. */
  function candidates(library) {
    const skills = (library || []).filter(v => (v.skillNames || []).length)
      .map(v => ({ key: v.fingerprint, name: v.name, skills: v.skillNames }));
    return [...skills, { key: NONE, name: 'No skill', skills: [] }];
  }

  /** The sequence with `key` added at `at` (the end by default); a skill already in it moves there. */
  function add(sequence, key, at = sequence.length) {
    const from = sequence.indexOf(key), without = sequence.filter(k => k !== key);
    if (from < 0 && sequence.length >= MAX_VARIANTS) return sequence;
    // `at` is a slot in the sequence as drawn: one before it shifts when the key leaves its place.
    const index = Math.max(0, Math.min(from > -1 && from < at ? at - 1 : at, without.length));
    return [...without.slice(0, index), key, ...without.slice(index)];
  }
  function move(sequence, from, to) {
    if (from < 0 || from >= sequence.length || to < 0 || to >= sequence.length || from === to) return sequence;
    const next = sequence.slice(); const [key] = next.splice(from, 1); next.splice(to, 0, key); return next;
  }
  function remove(sequence, index) { return sequence.filter((_, i) => i !== index); }

  /** Set `set` (0-based) starts one variant later than the set before it. */
  function order(n, set) { return Array.from({ length: n }, (_, i) => (set + i) % n); }
  /** Each set's order in letters: ["A B C", "B C A", ...]. */
  function plan(n, sets) { return Array.from({ length: sets }, (_, s) => order(n, s).map(letter).join(' ')); }

  /** The group's folder under evals/skills, as the daemon names it. */
  function folderName(name) {
    let out = '';
    for (const c of String(name || '').trim().toLowerCase()) {
      if (/[a-z0-9]/.test(c)) out += c; else if (out && !out.endsWith('-')) out += '-';
    }
    return out.replace(/-+$/, '').slice(0, 60).replace(/-+$/, '');
  }

  /** What is missing before a group can start, in plain words; null when it can. */
  function problem({ name, prompt, sequence, sets, repo, profile }) {
    if (!folderName(name)) return 'Give the group a name.';
    if ((sequence || []).length < 2) return 'Drag at least two skills into the sequence.';
    if (!repo) return 'Choose a repository.';
    if (!profile) return 'Choose an account.';
    if (!String(prompt || '').trim()) return 'Write the task every skill runs.';
    const n = Number(sets);
    if (!Number.isInteger(n) || n < 1 || n > MAX_SETS) return `Choose between 1 and ${MAX_SETS} sets.`;
    return null;
  }

  /** The daemon request for a ready form. */
  function request({ name, prompt, sequence, sets, repo, profile, model }) {
    return { name: String(name).trim(), prompt: String(prompt), repo, profile_id: profile.id,
      harness: profile.harness === 'codex' ? 'codex-app' : profile.harness, model: model ? String(model) : undefined,
      variants: sequence.map(k => k === NONE ? null : k), sets: Number(sets) };
  }

  const RUN_WORDS = { pending: 'Waiting', launching: 'Starting', running: 'Running', completed: 'Finished', failed: 'Ended without finishing',
    stopped: 'Stopped', not_started: 'Not started', cancelled: 'Cancelled' };
  const GROUP_WORDS = { pending: 'Waiting', planned: 'Starting', running: 'Running', completed: 'Finished', incomplete: 'Stopped early', cancelled: 'Cancelled' };
  const runWords = state => RUN_WORDS[state] || 'Unknown';
  const groupWords = state => GROUP_WORDS[state] || 'Unknown';

  /** A group's sets: each set's runs in the order they ran, with the variant's name. */
  function sets(group) {
    const names = Object.fromEntries((group.variants || []).map(v => [v.key, v.name]));
    const out = [];
    for (const run of group.runs || []) {
      let set = out.find(s => s.set === run.set);
      if (!set) { set = { set: run.set, name: run.set_name || `set-${String(run.set).padStart(2, '0')}`, runs: [] }; out.push(set); }
      set.runs.push({ ...run, name: names[run.variant] || run.variant, words: runWords(run.state) });
    }
    for (const set of out) {
      const states = set.runs.map(r => r.state);
      set.state = states.includes('cancelled') ? 'cancelled' : states.includes('not_started') ? 'incomplete'
        : states.every(s => ['completed', 'failed', 'stopped'].includes(s)) ? 'completed' : states.some(s => s !== 'pending') ? 'running' : 'pending';
    }
    return out;
  }

  /** "Set 2 of 3 · agent 1 of 3", or how it ended. */
  function progress(group) {
    const all = sets(group), total = group.sets || all.length;
    if (group.state === 'completed') return `Finished · ${total} set${total === 1 ? '' : 's'}`;
    if (group.state === 'cancelled') return 'Cancelled';
    if (group.state === 'incomplete') return 'Stopped early';
    const current = all.find(s => s.state === 'running') || all.find(s => s.state === 'pending');
    if (!current) return groupWords(group.state);
    const at = current.runs.findIndex(r => ['launching', 'running', 'pending'].includes(r.state));
    return `Set ${current.set} of ${total} · agent ${at + 1} of ${current.runs.length}`;
  }

  /** A duration in seconds or minutes; unknown stays unknown. */
  function duration(ms) {
    if (ms == null) return 'unknown';
    return ms < 60000 ? `${Math.max(0, Math.round(ms / 100) / 10)} s` : `${Math.round(ms / 6000) / 10} min`;
  }
  const known = value => value == null ? 'unknown' : String(value);

  /** The daemon's own words when it wrote them for people; otherwise a plain sentence. */
  function plainError(e) {
    if (e && e.code === 'invalid_skill_group' && e.message) return e.message;
    if (e && e.code === 'DAEMON_DISCONNECTED') return 'Overseer is not connected. Reconnect, then try again.';
    return 'Overseer could not start the group. Check the repository and account, then try again.';
  }

  return { NONE, MAX_VARIANTS, MAX_SETS, letter, candidates, add, move, remove, order, plan, folderName, problem, request, runWords, groupWords, sets, progress, duration, known, plainError };
});
