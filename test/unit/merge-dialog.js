// G6 (standalone audit): the merge confirmation has the commit message in an editable field and
// Squash / Merge commit / Rebase; the shipped page runs in JSDOM, and Landing sends exactly what
// the owner confirmed to the daemon (Cancel sends nothing).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = path.join(__dirname, '../../extension/media');

function page(spec) {
  const dom = new JSDOM('<main id="merge-dialog" aria-busy="true"></main>', { runScripts: 'outside-only' });
  const w = dom.window, posts = [];
  w.acquireVsCodeApi = () => ({ postMessage: m => posts.push(m) });
  for (const name of ['ui.js', 'merge-dialog.js']) w.eval(fs.readFileSync(path.join(media, name), 'utf8'));
  assert.deepEqual({ ...posts.shift() }, { type: 'ready' });
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'spec', spec } }));
  return { w, d: w.document, posts, send: data => w.dispatchEvent(new w.MessageEvent('message', { data })) };
}

const spec = {
  mode: 'merge', title: 'Merge into main: “Add the health route”?', confirm: 'Merge into main', target: 'main', repoName: 'shop',
  intro: '2 files land on main in shop:', files: [{ status: 'A', path: 'src/health.js' }, { status: 'M', path: 'src/server.js' }], untracked: ['.env'],
  strategies: true, strategy: 'merge', message: 'feat(health): add a /health route\n\nIt answers before the session check.', source: 'summary', canAsk: true, agent: 'Claude Code',
  notes: ["Git's hooks run."],
};

{
  const { d, posts, send, w } = page(spec);
  assert.equal(d.querySelector('h1').textContent, spec.title);
  assert.deepEqual([...d.querySelectorAll('#merge-files li')].map(li => li.textContent), ['Asrc/health.js', 'Msrc/server.js'], 'exactly the files that land');
  assert.ok(d.getElementById('merge-untracked').textContent.includes('.env'), 'the untracked file apart');
  const tiles = [...d.querySelectorAll('.merge-tile')];
  assert.deepEqual(tiles.map(t => t.dataset.strategy), ['squash', 'merge', 'rebase']);
  assert.deepEqual(tiles.map(t => t.querySelector('.merge-tile-title').textContent), ['Squash', 'Merge commit', 'Rebase']);
  assert.equal(d.querySelector('.merge-tile.selected').dataset.strategy, 'merge', 'the remembered strategy is chosen');
  assert.ok(d.querySelector('#merge-strategy').textContent.includes('Remembered for shop'));
  const field = d.getElementById('merge-message');
  assert.equal(field.value, spec.message, 'the proposed message, editable');
  assert.ok(d.getElementById('merge-source').textContent.includes("Claude Code's own summary"));
  // An empty subject cannot be confirmed.
  field.value = '\n\nbody only'; field.dispatchEvent(new w.Event('input'));
  assert.equal(d.getElementById('merge-confirm').disabled, true);
  field.value = 'fix(health): answer before the session check\n\nLoad balancers poll it.'; field.dispatchEvent(new w.Event('input'));
  tiles[0].querySelector('input').checked = true; tiles[0].querySelector('input').dispatchEvent(new w.Event('change'));
  assert.equal(d.querySelector('.merge-tile.selected').dataset.strategy, 'squash');
  d.getElementById('merge-confirm').click();
  assert.deepEqual({ ...posts.at(-1) }, { type: 'confirm', message: 'fix(health): answer before the session check\n\nLoad balancers poll it.', strategy: 'squash' });
  // Ask the agent: one click, then its reply fills the field.
  d.getElementById('merge-ask').click();
  assert.deepEqual({ ...posts.at(-1) }, { type: 'ask' });
  assert.equal(d.getElementById('merge-ask').disabled, true);
  send({ type: 'asked', message: 'feat(health): add the health route\n\nWritten by the agent.', source: 'agent' });
  assert.equal(field.value, 'feat(health): add the health route\n\nWritten by the agent.');
  assert.equal(d.getElementById('merge-source').textContent, 'Written by Claude Code. Edit it as you like.');
  // Escape cancels.
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.deepEqual({ ...posts.at(-1) }, { type: 'cancel' });
  w.close();
}
{
  // Already committed work still gets the full review, including a genuinely empty body.
  const files = Array.from({ length: 201 }, (_, i) => ({ status: 'A', path: 'notes-' + i + '.md' }));
  const { d, posts, w } = page({ mode: 'pr', title: 'Open a pull request?', prTitle: 'Add notes', confirm: 'Open PR',
    files, commits: ['Add notes'], strategies: false, showMessage: false });
  assert.equal(d.querySelector('.merge-tile'), null);
  assert.equal(d.querySelector('.merge-message').hidden, true);
  assert.equal(d.querySelectorAll('#merge-files li').length, files.length);
  assert.equal(d.querySelector('#merge-files li:last-child').dataset.path, 'notes-200.md');
  assert.equal(d.getElementById('pr-title').value, 'Add notes');
  assert.equal(d.getElementById('pr-body').value, '');
  assert.ok(d.getElementById('pr-commits').textContent.includes('Add notes'));
  d.getElementById('merge-confirm').click();
  assert.deepEqual({ ...posts.at(-1) }, { type: 'confirm', message: '', strategy: undefined, title: 'Add notes', body: '' });
  w.close();
}
{
  const { d, posts, w } = page({ ...spec, mode: 'pr', prTitle: 'Health check', strategies: false });
  const title = d.getElementById('pr-title'), body = d.getElementById('pr-body');
  const edit = (input, value) => { input.value = value; input.dispatchEvent(new w.Event('input')); };
  edit(title, '   ');
  assert.equal(d.getElementById('merge-confirm').disabled, true);
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
  assert.equal(posts.length, 0);
  edit(title, 'Check readiness');
  edit(body, '## Evidence\n\nHealth check passed.');
  assert.equal(d.getElementById('merge-confirm').disabled, false);
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
  assert.deepEqual({ ...posts.at(-1) }, { type: 'confirm', message: spec.message, strategy: undefined, title: title.value, body: body.value });
  w.close();
}
for (const choice of ['publish', 'keep', 'use']) {
  const { d, posts, w, send } = page({ ...spec, mode: 'pr', prTitle: 'Check readiness', strategies: false });
  const commit = d.getElementById('merge-message'), body = d.getElementById('pr-body');
  const mine = 'Reviewed commit', suggestion = 'Suggested commit\n\nSynthetic canary';
  d.getElementById('merge-ask').click();
  commit.value = mine;
  commit.dispatchEvent(new w.Event('input'));
  body.value = 'Fixture checks passed';
  body.focus();
  body.setSelectionRange(0, 7);
  send({ type: 'asked', message: suggestion, source: 'agent' });
  assert.equal(commit.value, mine, 'a late reply cannot replace the reviewed commit');
  assert.equal(d.activeElement, body);
  assert.deepEqual([body.selectionStart, body.selectionEnd], [0, 7]);
  assert.equal(d.getElementById('pr-suggestion').value, suggestion);
  assert.equal(d.getElementById('pr-suggestion').readOnly, true);
  if (choice !== 'publish') {
    d.getElementById('pr-' + choice).click();
    assert.equal(d.getElementById('pr-suggestion'), null);
    assert.equal(d.getElementById('merge-ask').disabled, false);
  }
  d.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
  assert.equal(posts.at(-1).message, choice === 'use' ? suggestion : mine);
  assert.equal(posts.at(-1).body, 'Fixture checks passed');
  w.close();
}
console.log('PASS the merge dialog lists the files, offers Squash / Merge commit / Rebase and an editable message');

// Landing sends what the owner confirmed; Cancel sends nothing.
const load = Module._load;
const shown = [];
Module._load = function (name, ...args) { return name === 'vscode' ? { workspace: { isTrusted: true }, window: { showInformationMessage: (...a) => { shown.push(a); return Promise.resolve(); } }, commands: { executeCommand() {} } } : load.call(this, name, ...args); };
const { Landing } = require('../../extension/src/landing');
Module._load = load;
(async () => {
  const calls = [];
  const plan = { ok: true, state: 'idle', target: 'main', repo: '/r/shop', files: [{ status: 'A', path: 'src/health.js' }], untracked: [], blockers: [], strategy: 'rebase', can_ask: true, remote: null };
  const client = Object.assign(new EventEmitter(), { connected: true, request: async (method, params) => {
    calls.push([method, params]);
    if (method === 'workspace.merge_plan') return plan;
    if (method === 'workspace.merge_message') return { message: 'feat: add the health route', source: 'summary', can_ask: true, strategy: 'rebase' };
    if (method === 'workspace.merge_prepare') return { state: 'ready' };
    if (method === 'workspace.merge_complete') return { merged: true, target: 'main', commit: 'abcdef1234' };
    throw Error('unexpected ' + method);
  } });
  const run = { id: 'r-1', workspace_id: 'w-1', status: 'completed', harness: 'claude', title: 'Add the health route', task_id: 't-1' };
  const model = { state: { turns: {}, landings: {} }, run: id => id === run.id ? run : undefined, rootRun: r => r, workspace: () => ({ id: 'w-1', kind: 'worktree' }), refresh: async () => {} };
  let asked, answer;
  const dialog = { ask: async s => { asked = s; return answer; } };
  const landing = new Landing(client, model, { pickAgent: async () => 'r-1', hasWorktree: () => true, log() {}, notice() {}, dialog });
  answer = undefined;
  await landing.merge('r-1');
  assert.equal(asked.strategy, 'rebase', 'the dialog opens on the remembered strategy');
  assert.equal(asked.message, 'feat: add the health route');
  assert.equal(asked.canAsk, true);
  assert.deepEqual(asked.files, plan.files);
  assert.ok(!calls.some(c => /prepare|complete/.test(c[0])), 'Cancel changes nothing');
  answer = { strategy: 'squash', message: 'fix: edited by the owner' };
  await landing.merge('r-1');
  const prepare = calls.find(c => c[0] === 'workspace.merge_prepare'), complete = calls.find(c => c[0] === 'workspace.merge_complete');
  assert.deepEqual(prepare[1], { workspace_id: 'w-1', handoff: true, strategy: 'squash', message: 'fix: edited by the owner' });
  assert.deepEqual(complete[1], { workspace_id: 'w-1', strategy: 'squash', message: 'fix: edited by the owner' });
  console.log('PASS Landing merges with the strategy and message the owner confirmed, and Cancel sends nothing');
})().catch(error => { console.error(error); process.exitCode = 1; });

// The host: an Open PR with nothing uncommitted confirms with no message (it once waited forever),
// a merge never confirms an empty message, and closing the tab answers "cancel".
let hostDone = false;
process.on('exit', () => { if (!hostDone) { console.error('FAIL the dialog host never answered'); process.exitCode = 1; } });
(async () => {
  const load = Module._load;
  let handler, disposed;
  const columns = [];
  const panel = (type, title, where) => (columns.push(where.viewColumn), { webview: { html: '', asWebviewUri: u => u, cspSource: 'x', postMessage() {}, onDidReceiveMessage: fn => { handler = fn; } }, onDidDispose: fn => { disposed = fn; }, dispose() { disposed?.(); } });
  // The editor layout: two groups before the page; the page adds a third while open and, when it
  // closes, VS Code gives its width to a neighbour (the chat column shrank to 220 px).
  let layout = { orientation: 0, groups: [{ size: 0.7 }, { size: 0.3 }] }; const before = JSON.stringify(layout); const restored = [];
  const commands = { executeCommand: async (id, arg) => { if (id === 'vscode.getEditorLayout') return JSON.parse(JSON.stringify(layout)); if (id === 'vscode.setEditorLayout') { restored.push(arg); layout = arg; } } };
  const fake = { window: { createWebviewPanel: (...a) => { layout = { orientation: 0, groups: [{ size: 0.3 }, { size: 0.2 }, { size: 0.5 }] }; const p = panel(...a); const dispose = p.dispose; p.dispose = () => { layout = { orientation: 0, groups: [{ size: 0.85 }, { size: 0.15 }] }; dispose(); }; const d = p.onDidDispose; p.onDidDispose = fn => d(() => { layout = { orientation: 0, groups: [{ size: 0.85 }, { size: 0.15 }] }; fn(); }); return p; } }, commands, ViewColumn: { Active: -1, Beside: -2 }, Uri: { joinPath: (...a) => a.join('/') } };
  const tick = () => new Promise(r => setTimeout(r, 5));
  Module._load = function (name, ...args) { return name === 'vscode' ? fake : load.call(this, name, ...args); };
  delete require.cache[require.resolve('../../extension/src/webview-html')];
  const { MergeDialog } = require('../../extension/src/merge-dialog');
  Module._load = load;
  const dialog = new MergeDialog({ context: { extensionUri: 'ext' }, client: {}, model: {} });
  let answer = dialog.ask({ mode: 'pr', showMessage: false, message: '' });
  await tick();
  handler({ type: 'confirm', message: '', title: 'Add notes', body: '' });
  assert.deepEqual(await answer, { message: '', strategy: undefined, title: 'Add notes', body: '' });
  answer = dialog.ask({ mode: 'merge', strategies: true });
  await tick();
  let settled = false; answer.then(() => { settled = true; });
  handler({ type: 'confirm', message: '   ', strategy: 'squash' });
  await new Promise(r => setImmediate(r));
  assert.equal(settled, false, 'an empty message is not a confirmation');
  handler({ type: 'confirm', message: 'fix: x\r\n\r\nbody', strategy: 'rebase' });
  assert.deepEqual(await answer, { message: 'fix: x\n\nbody', strategy: 'rebase' });
  answer = dialog.ask({ mode: 'merge', strategies: true });
  await tick();
  disposed();
  assert.equal(await answer, undefined, 'closing the tab cancels');
  assert.equal(JSON.stringify(layout), before, 'the chat column gets its width back when the page closes');
  assert.ok(restored.length >= 1, 'the layout before the page was set again');
  // The page opens beside the agent's view, never in its place, so that view never reloads.
  assert.ok(columns.length && columns.every(c => c === -2), `beside, not in the active column: ${columns}`);
  hostDone = true;
  console.log('PASS the page opens beside the agent; the dialog host answers Open PR with nothing to commit, refuses an empty merge message and cancels on close');
})().catch(error => { console.error(error); process.exitCode = 1; });
