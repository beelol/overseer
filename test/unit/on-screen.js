// Keys act only on what you can see (AC-242): extension/src/on-screen.js. ⌥⌘Y and ⌥⌘⌫ answer only
// the agent on screen and otherwise ask; palette commands with no agent given use the one on screen
// or ask, never an empty id.
// Run: node test/unit/on-screen.js
const assert = require('assert');
const path = require('path');
const { agentsOnScreen, permissionTarget, commandTarget } = require(path.resolve(__dirname, '../../extension/src/on-screen.js'));

let failures = 0, passed = 0;
const pending = [];
const test = (name, fn) => {
  const ok = () => { passed++; console.log('ok  ', name); }, fail = e => { failures++; console.log('FAIL', name, '-', e.message); };
  try { const r = fn(); if (r && typeof r.then === 'function') pending.push(r.then(ok, fail)); else ok(); } catch (e) { fail(e); }
};

const runs = [
  { id: 'a', created_ms: 1, status: 'waiting_for_user', attention: { kind: 'permission', request_id: 1, tool: 'Write' } },
  { id: 'b', created_ms: 2, status: 'waiting_for_user', attention: { kind: 'permission', request_id: 2, tool: 'Bash' } },
  { id: 'c', created_ms: 3, status: 'completed' },
  { id: 'c1', parent_run_id: 'c', created_ms: 4, status: 'waiting_for_user', attention: { kind: 'permission', request_id: 3, tool: 'Edit' } },
];
const byId = new Map(runs.map(r => [r.id, r]));
const model = { run: id => byId.get(id), rootRun: r => (r.parent_run_id ? byId.get(r.parent_run_id) : r) };
const rootOf = r => model.rootRun(r).id;

test('the Overseer view\'s chat, a chat taken out and a review count as on screen; hidden ones and the grid do not', () => {
  const outputs = { panels: new Map([['b', { panel: { visible: true } }], ['c', { panel: { visible: false } }]]) };
  const review = { manager: { panels: new Map([['c1', { visible: true }]]) } };
  assert.deepStrictEqual(agentsOnScreen({ model, center: { panel: { visible: true }, mode: 'chat', chatRun: 'a' }, outputs, review }).sort(), ['a', 'b', 'c']);
  assert.deepStrictEqual(agentsOnScreen({ model, center: { panel: { visible: true }, mode: 'grid', chatRun: 'a' } }), []);
  assert.deepStrictEqual(agentsOnScreen({ model, center: { panel: { visible: false }, mode: 'chat', chatRun: 'a' } }), []);
});

test('native Agent session keys resolve the visible actor, not the session object', () => {
  const review={manager:{panels:new Map([
    [{overseer:{runId:'c1'},repo:{rootUri:'same-worktree'}},{visible:true}],
    [{overseer:{runId:'b'},repo:{rootUri:'same-worktree'}},{visible:false}],
    [{overseer:{runId:'missing'}},{visible:true}],
  ])}};
  const shown=agentsOnScreen({model,review});
  assert.deepStrictEqual(shown,['c']);
  assert.strictEqual(commandTarget(undefined,{runs,onScreen:shown,fits:r=>r.status==='completed'}).id,'c');
  assert.strictEqual(permissionTarget(runs,shown,rootOf).run.id,'c1');
  review.manager.panels.set({overseer:{runId:'b'},repo:{rootUri:'same-worktree'}},{visible:true});
  assert.deepStrictEqual(agentsOnScreen({model,review}).sort(),['b','c']);
  assert.deepStrictEqual(commandTarget(undefined,{runs,onScreen:agentsOnScreen({model,review})}).choose.map(r=>r.id).sort(),['b','c']);
});

test('⌥⌘Y with agent A on screen answers A, never B', () => {
  assert.strictEqual(permissionTarget(runs, ['a'], rootOf).run.id, 'a');
});

test('a child\'s request is answered when its parent\'s chat is on screen', () => {
  assert.strictEqual(permissionTarget(runs, ['c'], rootOf).run.id, 'c1');
});

test('with no waiting agent on screen, it asks which request (all of them), answering none', () => {
  const t = permissionTarget(runs, [], rootOf);
  assert.ok(!t.run); assert.deepStrictEqual(t.choose.map(r => r.id), ['a', 'b', 'c1']);
  const other = permissionTarget(runs, ['zzz'], rootOf);
  assert.ok(!other.run); assert.strictEqual(other.choose.length, 3);
});

test('with two waiting agents on screen, it asks between those two', () => {
  const t = permissionTarget(runs, ['a', 'b'], rootOf);
  assert.ok(!t.run); assert.deepStrictEqual(t.choose.map(r => r.id), ['a', 'b']);
});

test('nothing waiting: none', () => {
  assert.deepStrictEqual(permissionTarget([runs[2]], ['c'], rootOf), { none: true });
});

test('a palette command given an agent (a side bar row, a run id) uses it', () => {
  assert.deepStrictEqual(commandTarget('b', { runs, onScreen: ['a'] }), { id: 'b' });
  assert.deepStrictEqual(commandTarget({ run: { id: 'c' } }, { runs, onScreen: [] }), { id: 'c' });
});

test('with nothing given it uses the one agent on screen that fits', () => {
  assert.deepStrictEqual(commandTarget(undefined, { runs, onScreen: ['a'] }), { id: 'a' });
  const active = r => r.status !== 'completed';
  assert.deepStrictEqual(commandTarget(undefined, { runs, onScreen: ['a', 'c'], fits: active }), { id: 'a' });
});

test('with nothing given and nothing on screen it offers a choice of top-level agents that fit, the selected one first', () => {
  const t = commandTarget(undefined, { runs, onScreen: [], selected: 'a' });
  assert.deepStrictEqual(t.choose.map(r => r.id), ['a', 'c', 'b']);
  const stop = commandTarget(undefined, { runs, onScreen: [], fits: r => r.status === 'running' });
  assert.deepStrictEqual(stop, { choose: [] });
});

// Exercise the registered extension event handler, not a second formatter. A VS Code
// notification can remain in its history after another surface answers the request.
const fs = require('fs');
const extensionSource = fs.readFileSync(path.resolve(__dirname, '../../extension/src/extension.js'), 'utf8');
const handlerStart = extensionSource.indexOf('  const STREAM_ONLY = ');
const handlerEnd = extensionSource.indexOf('  const requireTrust = ', handlerStart);
assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, 'actual extension event-handler bounds');
const { PermissionToasts } = require(path.resolve(__dirname, '../../extension/src/permission-toasts.js'));
function notifications({ shown = [], active = false, live = true } = {}) {
  const notices = [], navigation = [], refreshes = [];
  let handler, replayed;
  const run = { id: 'child', parent_run_id: 'parent', status: 'waiting_for_user' };
  const root = { id: 'parent', title: 'Named agent', status: 'waiting_for_user' };
  const client = { live, on(kind, callback) { assert.ok(['event', 'replayed'].includes(kind), kind); if (kind === 'event') handler = callback; else replayed = callback; } };
  const currentModel = { run: id => id === run.id ? run : undefined, rootRun: () => root, scheduleRefresh: () => refreshes.push(true), refresh: async () => {} };
  const vscode = { window: { showWarningMessage(message, action) {
    const notice = { message, action };
    notices.push(notice);
    return { then(callback) { notice.choose = callback; } };
  } } };
  new Function('client', 'model', 'accountsSoon', 'vscode', 'onScreen', 'agentTitle', 'center', 'selectRun', 'outputs', 'PermissionToasts', 'say',
    extensionSource.slice(handlerStart, handlerEnd))(client, currentModel, () => {}, vscode, () => shown, r => r.title,
    { active, open: () => navigation.push(['center']) }, id => navigation.push(['select', id]),
    { show: (id, options) => navigation.push(['output', id, options]) }, PermissionToasts, () => {});
  return { event: handler, replayed: async () => { client.live = true; replayed?.(); await new Promise(resolve => setImmediate(resolve)); }, notices, navigation, refreshes, run, root };
}

// B4: a restart replays past events; an answered permission among them is not news.
test('after a restart only a replayed permission still waiting is toasted', async () => {
  const n = notifications({ live: false });
  n.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Write', request_id: 'old' } });
  n.event({ kind: 'permission_answered', run_id: 'child', payload: { request_id: 'old', allow: true } });
  n.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Bash', request_id: 'finished-unanswered' } });
  n.run.attention = undefined;
  assert.strictEqual(n.notices.length, 0, 'nothing is toasted during the replay');
  await n.replayed();
  assert.deepStrictEqual(n.notices.map(x => x.message), [], 'answered or no longer waiting: no toast after the restart');
  const w = notifications({ live: false });
  w.run.attention = { kind: 'permission', request_id: 'waits', tool: 'Edit' };
  w.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Edit', request_id: 'waits' } });
  await w.replayed();
  assert.deepStrictEqual(w.notices.map(x => x.message), ['“Named agent” requested permission to use Edit.'], 'a request still waiting is toasted once the replay ends');
});

test('permission and question notifications describe historical events after resolution', () => {
  const n = notifications();
  n.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Write' } });
  n.event({ kind: 'permission', run_id: 'child', payload: { kind: 'question' } });
  n.run.status = n.root.status = 'completed';
  n.event({ kind: 'permission_answered', run_id: 'child', payload: { allow: true } });
  n.event({ kind: 'status', run_id: 'child', payload: { status: 'completed' } });
  assert.deepStrictEqual(n.notices.map(x => x.message), [
    '“Named agent” requested permission to use Write.', '“Named agent” asked a question.'
  ]);
  assert.ok(n.notices.every(x => x.action === 'Show'));
  assert.strictEqual(n.refreshes.length, 4, 'resolution still refreshes current model state');
});

test('automatic permissions and an onscreen parent remain quiet; another agent does not suppress the toast', () => {
  const n = notifications();
  n.event({ kind: 'permission', run_id: 'child', payload: { auto_allowed: true, tool: 'Read' } });
  assert.strictEqual(n.notices.length, 0);
  const visible = notifications({ shown: ['parent'] });
  visible.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Write' } });
  assert.strictEqual(visible.notices.length, 0);
  const other = notifications({ shown: ['other'] });
  other.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Write' } });
  assert.strictEqual(other.notices.length, 1);
});

test('Show keeps center parent navigation after completion; dismissing does nothing', () => {
  const n = notifications({ active: true });
  n.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Write' } });
  n.run.status = n.root.status = 'completed';
  n.notices[0].choose(undefined);
  assert.deepStrictEqual(n.navigation, []);
  n.notices[0].choose('Show');
  assert.deepStrictEqual(n.navigation, [['center'], ['select', 'parent']]);
});

test('Show outside center retains exact actor output navigation and unknown-agent fallback', () => {
  const n = notifications();
  n.event({ kind: 'permission', run_id: 'child', payload: { tool: 'Write' } });
  n.notices[0].choose('Show');
  assert.deepStrictEqual(n.navigation, [['output', 'child', { preserveFocus: false }]]);
  n.event({ kind: 'permission', run_id: 'missing', payload: {} });
  assert.strictEqual(n.notices[1].message, 'An agent requested permission to use a tool.');
  n.notices[1].choose('Show');
  assert.deepStrictEqual(n.navigation[1], ['output', 'missing', { preserveFocus: false }]);
});

Promise.all(pending).then(() => {
  console.log(`${passed} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
});
