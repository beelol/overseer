// Compare skills (A/B): the sequence the owner builds, the rotating order, the words for a group,
// and the Mods host's requests. Test data only; no daemon, account or model.
const assert = require('assert');
const Module = require('module');
const { EventEmitter } = require('events');
const SG = require('../../extension/media/skill-groups');
const tests = []; const test = (name, fn) => tests.push([name, fn]);

const library = [
  { fingerprint: 'fp-terse', name: 'Terse', skillNames: ['be-terse'] },
  { fingerprint: 'fp-style', name: 'Clear prose', skillNames: [] },
  { fingerprint: 'fp-plain', name: 'Plain', skillNames: ['be-plain', 'cite'] },
];

test('only skill bundles and the run without a skill can be compared', () => {
  assert.deepStrictEqual(SG.candidates(library).map(c => c.key), ['fp-terse', 'fp-plain', SG.NONE]);
  assert.deepStrictEqual(SG.candidates([]).map(c => c.name), ['No skill']);
});

test('dropping builds the sequence: at the slot, once each, moving when dropped again', () => {
  let seq = SG.add([], 'fp-terse');
  seq = SG.add(seq, 'fp-plain');
  seq = SG.add(seq, SG.NONE, 0);
  assert.deepStrictEqual(seq, [SG.NONE, 'fp-terse', 'fp-plain']);
  assert.deepStrictEqual(SG.add(seq, 'fp-terse'), [SG.NONE, 'fp-plain', 'fp-terse'], 'dragging an item to the end moves it');
  assert.deepStrictEqual(SG.add(seq, 'fp-plain', 0), ['fp-plain', SG.NONE, 'fp-terse'], 'dropped above the first row');
  assert.deepStrictEqual(SG.add(seq, SG.NONE, 2), ['fp-terse', SG.NONE, 'fp-plain'], 'dropped between the second and third rows');
  assert.deepStrictEqual(SG.move(seq, 2, 0), ['fp-plain', SG.NONE, 'fp-terse']);
  assert.strictEqual(SG.move(seq, 0, -1), seq, 'moving past the top does nothing');
  assert.deepStrictEqual(SG.remove(seq, 1), [SG.NONE, 'fp-plain']);
  const full = Array.from({ length: SG.MAX_VARIANTS }, (_, i) => `fp-${i}`);
  assert.strictEqual(SG.add(full, 'one-more'), full, 'a full sequence takes no more');
});

test('each set starts one skill later, so every skill goes first once', () => {
  assert.deepStrictEqual(SG.order(3, 0), [0, 1, 2]);
  assert.deepStrictEqual(SG.order(3, 1), [1, 2, 0]);
  assert.deepStrictEqual(SG.plan(3, 3), ['A B C', 'B C A', 'C A B']);
  assert.deepStrictEqual(SG.plan(2, 3), ['A B', 'B A', 'A B']);
});

test('the folder name matches the daemon', () => {
  assert.strictEqual(SG.folderName('  Terse vs. Plain!! '), 'terse-vs-plain');
  assert.strictEqual(SG.folderName('../../etc'), 'etc');
  assert.strictEqual(SG.folderName('***'), '');
});

test('what is missing is said in plain words, one thing at a time', () => {
  const ok = { name: 'Terse vs plain', prompt: 'Summarise the README.', sequence: ['fp-terse', SG.NONE], sets: 2, repo: '/repo', profile: { id: 'p', harness: 'claude' } };
  assert.strictEqual(SG.problem(ok), null);
  assert.strictEqual(SG.problem({ ...ok, name: '!!' }), 'Give the group a name.');
  assert.strictEqual(SG.problem({ ...ok, sequence: ['fp-terse'] }), 'Drag at least two skills into the sequence.');
  assert.strictEqual(SG.problem({ ...ok, prompt: '  ' }), 'Write the task every skill runs.');
  assert.match(SG.problem({ ...ok, sets: 0 }), /between 1 and 20 sets/);
  assert.deepStrictEqual(SG.request({ ...ok, profile: { id: 'p', harness: 'codex' } }),
    { name: 'Terse vs plain', prompt: 'Summarise the README.', repo: '/repo', profile_id: 'p', harness: 'codex-app', model: undefined, variants: ['fp-terse', null], sets: 2 });
});

const group = {
  id: 'skg-1', name: 'Terse vs plain', state: 'running', sets: 2, created_ms: 1,
  variants: [{ key: 'A', name: 'Terse' }, { key: 'B', name: 'No skill' }],
  runs: [
    { set: 1, set_name: 'set-01', position: 1, variant: 'A', state: 'completed', metrics: { duration_ms: 4200 } },
    { set: 1, set_name: 'set-01', position: 2, variant: 'B', state: 'failed', metrics: {} },
    { set: 2, set_name: 'set-02', position: 1, variant: 'B', state: 'running', metrics: {} },
    { set: 2, set_name: 'set-02', position: 2, variant: 'A', state: 'pending', metrics: {} },
  ],
};

test('a running group says where it is; a finished set says how it went', () => {
  assert.strictEqual(SG.progress(group), 'Set 2 of 2 · agent 1 of 2');
  const sets = SG.sets(group);
  assert.deepStrictEqual(sets.map(s => [s.name, s.state]), [['set-01', 'completed'], ['set-02', 'running']]);
  assert.deepStrictEqual(sets[1].runs.map(r => `${r.variant} ${r.name} ${r.words}`), ['B No skill Running', 'A Terse Waiting']);
  assert.strictEqual(SG.progress({ ...group, state: 'completed' }), 'Finished · 2 sets');
  assert.strictEqual(SG.groupWords('incomplete'), 'Stopped early');
  assert.strictEqual(SG.runWords('not_started'), 'Not started');
  assert.strictEqual(SG.duration(4200), '4.2 s');
  assert.strictEqual(SG.duration(null), 'unknown');
});

test('only the daemon\'s plain refusals reach the screen', () => {
  assert.strictEqual(SG.plainError({ code: 'invalid_skill_group', message: 'Each skill can be in the group once.' }), 'Each skill can be in the group once.');
  const raw = SG.plainError({ code: 'internal', message: 'database is locked' });
  assert.ok(!/database|locked/.test(raw), raw);
});

// The Mods host: what it asks the daemon for, and what it refuses to open.
const disposable = () => ({ dispose() {} });
const revealed = [];
const vscode = { workspace: { isTrusted: true, onDidGrantWorkspaceTrust: disposable, fs: { stat: async () => ({}) } }, ViewColumn: { Active: 1 },
  commands: { executeCommand: async (...args) => revealed.push(args) },
  Uri: { joinPath: (_, ...p) => ({ toString: () => p.join('/') }), file: p => ({ fsPath: p }), parse: s => s }, env: { openExternal: async () => true },
  window: { showWarningMessage: async () => undefined, showInformationMessage: () => {} } };
function host(reply) {
  const load = Module._load; Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
  let ModsPanel; try { ({ ModsPanel } = require('../../extension/src/mods')); } finally { Module._load = load; }
  const client = new EventEmitter(); client.connected = true; client.calls = [];
  client.request = async (method, params) => { client.calls.push({ method, params }); return reply(method, params); };
  const h = new ModsPanel({ context: { subscriptions: [], extensionUri: {} }, client, model: { all: { runs: [], workspaces: [], profiles: [{ id: 'p-claude', harness: 'claude', name: 'Work' }] } }, log() {} });
  return { h, client };
}
const lists = method => method === 'mods.list' ? { revision: 1, installed: [], bindings: [] } : method === 'mods.compare.list' ? { experiments: [] }
  : method === 'repo.added' ? { repos: [{ path: '/repo' }] } : method === 'mods.compare_skills.list' ? { groups: [{ ...group, folder: '/data/evals/skills/terse-vs-plain' }], folder: '/data/evals/skills' } : {};

test('starting a group sends the sequence in order, the run without a skill as null', async () => {
  const { h, client } = host(lists);
  await h.handle({ action: 'skillGroupCreate', name: 'Terse vs plain', prompt: 'Summarise the README.', repo: '/repo', profile_id: 'p-claude', variants: ['fp-plain', null, 'fp-terse'], sets: 3 });
  const made = client.calls.find(c => c.method === 'mods.compare_skills.create').params;
  assert.deepStrictEqual(made, { name: 'Terse vs plain', prompt: 'Summarise the README.', repo: '/repo', profile_id: 'p-claude', harness: 'claude', model: undefined, variants: ['fp-plain', null, 'fp-terse'], sets: 3 });
  assert.deepStrictEqual(h.skillGroups.map(g => g.id), ['skg-1'], 'the list is read again after starting');
});

test('a refused or unready group never reaches the daemon with raw words', async () => {
  const { h, client } = host((method, params) => { if (method === 'mods.compare_skills.create') throw Object.assign(new Error('UNIQUE constraint failed: skill_groups.id'), { code: 'internal' }); return lists(method, params); });
  await assert.rejects(h.handle({ action: 'skillGroupCreate', name: 'x', prompt: 'y', repo: '/repo', profile_id: 'p-claude', variants: ['fp'], sets: 1 }), /at least two skills/);
  assert.ok(!client.calls.some(c => c.method === 'mods.compare_skills.create'));
  await assert.rejects(h.handle({ action: 'skillGroupCreate', name: 'x', prompt: 'y', repo: '/repo', profile_id: 'p-claude', variants: ['fp', null], sets: 1 }),
    e => !/UNIQUE|constraint/.test(e.message) && /could not start the group/.test(e.message));
});

test('results open only from a folder the daemon listed', async () => {
  const { h } = host(lists);
  await h.refresh();
  await assert.rejects(h.handle({ action: 'openEvals', groupId: 'someone-else' }), /no longer listed/);
  revealed.length = 0;
  await h.handle({ action: 'openEvals', groupId: 'skg-1' });
  assert.deepStrictEqual(revealed, [['revealFileInOS', { fsPath: '/data/evals/skills/terse-vs-plain' }]]);
});

(async () => { let failed = 0; for (const [name, fn] of tests) { try { await fn(); console.log('PASS', name); } catch (e) { failed++; console.error('FAIL', name, e.message); } } console.log(`${tests.length - failed}/${tests.length} Compare skills checks passed`); process.exitCode = failed ? 1 : 0; })();
