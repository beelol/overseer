// Compare skills: the skills to drag, a group's versions and the words shown for them.
const assert = require('assert');
const SG = require('../../extension/media/skill-groups');

const mod = (name, id, versions = true) => ({ name, fingerprint: `${id}-${name}`, versions, served_by: 'overseer', source: { kind: 'mod', mod_id: id, mod_name: id === 'writing' ? 'Writing aids' : id } });
const own = (name, scope = 'user') => ({ name, fingerprint: `own-${name}`, versions: scope === 'user', served_by: 'tool', source: { kind: 'folder', scope, tool: 'Claude Code' } });

// Skills show by their name only; the source appears only when two share a name.
const listed = SG.skills([mod('summarize', 'writing'), mod('outline', 'writing'), own('summarize'), own('lint-fix', 'project')]);
assert.deepStrictEqual(listed.map(s => s.label), ['lint-fix', 'outline', 'summarize · from Claude Code', 'summarize · from Writing aids']);
assert.deepStrictEqual(listed.map(s => s.versions), [false, true, true, true], 'a project skill cannot have versions');
assert.strictEqual(new Set(listed.map(s => s.key)).size, 4, 'same-named skills stay apart');
assert.deepStrictEqual(SG.skills([]), []);
assert.deepStrictEqual(SG.skills([mod('a-skill', 'x'), { fingerprint: 'nameless' }]).map(s => s.name), ['a-skill']);

// A group: its own .md first, then the added versions in serving order.
const group = { skill: 'summarize', count: 3, index: 1, versions: [{ id: 'own', label: 'Its own .md', index: 0 }, { id: 'v2', label: 'shorter', index: 1 }, { id: 'v3', label: 'v3', index: 2 }],
  sets: [{ name: 'set-01', uses: ['own', 'v2', 'v3'], complete: true }, { name: 'set-02', uses: ['own'], complete: false }] };
assert.deepStrictEqual(SG.rows(group).map(r => [r.number, r.label, r.next]), [[1, 'Its own .md', false], [2, 'shorter', true], [3, 'v3', false]]);
assert.strictEqual(SG.next(group), 'Version 2 of 3 is served next.');
assert.strictEqual(SG.next({ count: 1, index: 0, versions: [] }), 'No versions yet: agents get its own .md.');
assert.strictEqual(SG.setLine(group.sets[0]), 'set-01 · own .md → v2 → v3 · complete');
assert.strictEqual(SG.setLine(group.sets[1]), 'set-02 · own .md · in progress');
assert.strictEqual(SG.setLine({ name: 'set-03', uses: [], complete: false }), 'set-03 · no uses yet · in progress');

// Errors are plain words; the daemon's own sentence when it wrote one for people.
assert.strictEqual(SG.plainError({ code: 'invalid_skill', message: 'A version is a nonempty .md of at most 256 KB' }), 'A version is a nonempty .md of at most 256 KB');
assert.strictEqual(SG.plainError({ code: 'DAEMON_DISCONNECTED' }), 'Overseer is not connected. Reconnect, then try again.');
assert.strictEqual(SG.plainError(new Error('database is locked')), 'Overseer could not change the versions. Try again.');
assert.deepStrictEqual(SG.TOOLS.map(t => t[0]), ['claude', 'codex-app', 'opencode', 'antigravity']);
console.log('skill-groups ok');
