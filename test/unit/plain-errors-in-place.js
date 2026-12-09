// A failure is said in plain words where the owner acted, and no VS Code notification is used: the
// reply box of the agent's chat, the Accounts view's own line, a Notice card in the agent's chat,
// the Agents list's row, the review's line, the window's own line. Every VS Code message API
// throws here, so a call to one fails its check. Run: node test/unit/plain-errors-in-place.js
'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

const refuse = api => () => { throw new Error(`${api} was called`); };
class TreeItem { constructor(label) { this.label = label; } }
const vscode = {
  TreeItem, ThemeIcon: class { constructor(id) { this.id = id; } }, ThemeColor: class {}, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }, MarkdownString: class { constructor(v) { this.value = v; } },
  Uri: { joinPath: (...p) => p.join('/'), file: p => ({ fsPath: p }) }, ViewColumn: { Beside: -2 },
  workspace: { isTrusted: true, getConfiguration: () => ({ get: () => undefined }), onDidChangeConfiguration: () => ({ dispose() {} }) },
  commands: { executeCommand: async () => undefined, registerCommand: () => ({ dispose() {} }) }, env: { appName: 'Overseer' },
  window: { showErrorMessage: refuse('showErrorMessage'), showWarningMessage: refuse('showWarningMessage'), showInformationMessage: refuse('showInformationMessage'),
    withProgress: refuse('withProgress'), showQuickPick: refuse('showQuickPick'), showInputBox: refuse('showInputBox') },
};
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { handleRunMessage } = require('../../extension/src/run-actions');
const { AccountsView } = require('../../extension/src/accounts-view');
const { Landing } = require('../../extension/src/landing');
const { Model, AgentsProvider } = require('../../extension/src/views');
const { StandaloneWindows } = require('../../extension/src/standalone-windows');
const { Continuity } = require('../../extension/src/continuity');
const { Review } = require('../../extension/src/review');
const { center } = require('../../extension/src/notice-center');
Module._load = load;

const BUSY = Object.assign(new Error('Unavailable'), { code: 'unavailable' });
const BUSY_WORDS = 'Overseer could not read or save its own data just now. Try again in a moment.';
const RAW = /database is locked|Unavailable$|TypeError|ENOENT|\bdaemon\b|r-[0-9a-f]{6,}|\/Users\//i;
const settle = () => new Promise(resolve => setImmediate(resolve));
const lines = [];
center.on('line', line => lines.push(line));
const runs = { 'r-1': { id: 'r-1', task_id: 't-1', workspace_id: 'w-1', title: 'Fix login', status: 'completed', harness: 'claude' } };
const model = { state: { runs: Object.values(runs), turns: {}, landings: {} }, run: id => runs[id], rootRun: r => r, task: () => ({ prompt: 'Fix the login form' }),
  workspace: id => (id === 'w-1' ? { id, kind: 'worktree' } : undefined), refresh: async () => {}, scheduleRefresh() {} };
center.model = model;

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('a permission mode that could not be changed is said under the reply box', async () => {
  const replies = [];
  const client = { connected: true, request: async method => { assert.equal(method, 'run.mode'); throw BUSY; } };
  assert.equal(await handleRunMessage({ client, model }, 'r-1', { type: 'runMode', mode: 'auto' }, m => replies.push(m)), true);
  assert.deepEqual(replies, [{ type: 'notice', message: BUSY_WORDS }, { type: 'runMode', runId: 'r-1', mode: '' }]);
  // A program error says only what did not happen.
  replies.length = 0;
  const broken = { connected: true, request: async () => { throw new TypeError("Cannot read properties of undefined (reading 'mode')"); } };
  await handleRunMessage({ client: broken, model }, 'r-1', { type: 'runMode', mode: 'auto' }, m => replies.push(m));
  assert.equal(replies[0].message, 'The permission mode was not changed. Try again.');
});

test('a chat message that is not a card\'s own answer has plain words, whatever its exact error', async () => {
  const P = require('../../extension/media/plain-words.js');
  const client = { connected: true, request: async () => ({}) };
  for (const message of [{ type: 'limitAction', action: 'sideways' }, { type: 'setupAction', action: 'sideways' }, { type: 'nativeAnswer', request_key: 7, revision: 1, answer: {} }]) {
    const error = await handleRunMessage({ client, model }, 'r-1', message, () => {}).then(() => undefined, e => e);
    assert.equal(error?.code, 'request_invalid', message.type);
    assert.equal(P.failure(error), 'That answer could not be sent. Open the request again and answer it there.');
  }
  const typed = { ...model, run: () => ({ ...runs['r-1'], attention: { typed_native: true } }) };
  const error = await handleRunMessage({ client, model: typed }, 'r-1', { type: 'permission', request_id: 'q', allow: true }, () => {}).then(() => undefined, e => e);
  assert.equal(P.failure(error), 'Answer this request on its own card.');
});

test('an account action that failed is a line in the Accounts view', async () => {
  const posted = []; let receive;
  const view = { webview: { cspSource: 'x', asWebviewUri: uri => uri, postMessage: m => posted.push(m), onDidReceiveMessage: fn => { receive = fn; } }, onDidDispose() {}, onDidChangeVisibility() {}, visible: true };
  const accounts = { onDidChangeTreeData() {}, rows: () => [], nodeOf: () => ({ account: { id: 'p-a' } }) };
  const client = { request: async () => { throw BUSY; } };
  const logged = [];
  const accountsView = new AccountsView({ context: { extensionUri: 'ext' }, client, model, accounts, after: async () => {}, log: text => logged.push(text) });
  accountsView.resolveWebviewView(view);
  receive({ type: 'check', id: 'profile:p-a', checked: false });
  await settle();
  assert.deepEqual(posted.filter(m => m.type === 'problem'), [{ type: 'problem', message: BUSY_WORDS }]);
  assert.deepEqual(logged, ['accounts view: Unavailable'], 'the exact error is in the log only');
  posted.length = 0;
  receive({ type: 'run', command: 'overseer.deleteEverything', id: 'profile:p-a' });
  await settle();
  assert.equal(posted[0].message, 'Unsupported accounts command.', 'our own sentence is kept');
});

test('a merge that cannot go ahead is a card in the agent\'s chat, and its result a line when that chat is off screen', async () => {
  const cards = [];
  const onEvent = e => cards.push(e.payload.notice);
  center.on('event', onEvent);
  let plan = { ok: true, state: 'idle', target: 'main', repo: '/repos/shop-api', files: ['a.js'], blockers: ['main has uncommitted changes in a.js', 'the agent is still running'] };
  const client = Object.assign(new EventEmitter(), { connected: true, request: async method => {
    if (method === 'workspace.merge_plan') return plan;
    if (method === 'workspace.merge_message') return { message: 'Fix login', source: 'files' };
    if (method === 'workspace.merge_prepare') return { state: 'ready' };
    if (method === 'workspace.merge_complete') return { target: 'main', commit: '0123456789abcdef' };
    throw new Error(`unexpected ${method}`);
  } });
  const landing = new Landing(client, model, { log() {}, pickAgent: async () => 'r-1', hasWorktree: () => true, chatShows: () => false, dialog: { ask: async () => ({ strategy: 'squash', message: 'Fix login' }) }, notice() {} });
  center.shows = () => true; lines.length = 0;
  assert.equal(await landing.merge('r-1'), undefined);
  const card = cards.at(-1);
  assert.equal(card.kind, 'problem'); assert.equal(card.run_id, 'r-1');
  assert.equal(card.title, 'Cannot merge into main yet');
  assert.equal(card.body, 'Main has uncommitted changes in a.js. The agent is still running.');
  assert.equal(lines.length, 0);
  // Nothing to merge, asked from the list: the window's line.
  plan = { ok: false, reason: 'overseer/fix-login has no changes that are not already on main', landing: null };
  await landing.merge('r-1');
  assert.deepEqual(lines.at(-1), { text: 'Nothing to merge in “Fix login”: Overseer/fix-login has no changes that are not already on main', error: false });
  // Merged while its chat is not on screen: the line, and Clean up stays in its chat.
  plan = { ok: true, state: 'idle', target: 'main', repo: '/repos/shop-api', files: ['a.js'], blockers: [] };
  const done = await landing.merge('r-1');
  assert.equal(done.target, 'main');
  assert.deepEqual(lines.at(-1), { text: 'Merged into main (0123456): “Fix login”. Its chat offers Clean up.', error: false });
  center.off('event', onEvent); center.shows = undefined;
});

test('the Agents list says a plain state when Overseer is not reachable', async () => {
  const client = Object.assign(new EventEmitter(), { connected: false, log() {}, request: async () => { throw Object.assign(new Error('Not connected to overseerd.'), { code: 'DAEMON_DISCONNECTED' }); } });
  const list = new Model(client);
  await list.refresh();
  assert.equal(list.error, 'Overseer is reconnecting to its agents. Try again in a moment.');
  client.request = async () => { throw new TypeError('all.runs is not iterable'); };
  await list.refresh();
  assert.equal(list.error, 'Overseer could not load its agents. Reload the list to try again.');
  const agents = new AgentsProvider(list, undefined, 'ext');
  const rows = agents.rows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].item.label, list.error, 'the row is the state itself, with no "Daemon unavailable:" before it');
  assert.ok(!RAW.test(rows[0].item.label));
});

test('a window that could not be arranged is the window\'s line', async () => {
  const logged = [];
  const windows = Object.assign(Object.create(StandaloneWindows.prototype), { operation: Promise.resolve(), busy: 0, log: text => logged.push(text) });
  lines.length = 0;
  await windows.enqueue(async () => { throw new Error('Webview is disposed'); });
  assert.deepEqual(lines.at(-1), { text: 'That window could not be arranged. Try again.', error: true });
  assert.match(logged[0], /Webview is disposed/, 'the exact error is in the log');
  await windows.enqueue(async () => { throw new Error('The focused window has not confirmed its Agent identity. Your editors stay open.'); });
  assert.equal(lines.at(-1).text, 'The focused window has not confirmed its Agent identity. Your editors stay open.');
  await windows.enqueue(async () => { throw Object.assign(new Error("ENOENT: no such file or directory, open '/Users/mira/x'"), { code: 'ENOENT', errno: -2, syscall: 'open' }); });
  assert.equal(lines.at(-1).text, 'That window could not be arranged. Try again.');
  await assert.rejects(windows.enqueue(async () => { throw new Error('inner'); }, { propagate: true }), /inner/, 'an internal step still fails closed');
});

test('a setting Overseer refused is the window\'s line, with its reason', async () => {
  const continuity = Object.assign(Object.create(Continuity.prototype), { say() {}, mirror: async () => {} });
  lines.length = 0;
  await continuity.refused(Object.assign(new Error('ramCeilingPercent must be between 10 and 50 percent; 80 was refused'), { code: 'failed' }));
  assert.deepEqual(lines.at(-1), { text: 'ramCeilingPercent must be between 10 and 50 percent; 80 was refused', error: true });
  await continuity.refused(BUSY);
  assert.equal(lines.at(-1).text, BUSY_WORDS);
});

test('a comparison that is not available is said in the agent\'s own review', async () => {
  const posted = [];
  const review = Object.assign(Object.create(Review.prototype), {
    manager: { panelFor: id => (id === 'r-1' ? { panel: { webview: { postMessage: m => posted.push(m) } } } : undefined) },
    options: async () => ({ options: [{ mode: 'latest_run', label: 'Latest run', available: false, detail: 'the agent has not finished a turn yet' }], branches: [] }),
    rememberChoices() {}, setComparison() { throw new Error('an unavailable comparison was chosen'); },
  });
  await review.chooseComparison('r-1', 'latest_run');
  assert.deepEqual(posted, [{ type: 'notice', message: 'Latest run is unavailable: The agent has not finished a turn yet' }]);
  // Its review is not open: the window's line.
  lines.length = 0;
  review.sayInReview('r-2', 'Latest run is unavailable: The agent has not finished a turn yet');
  assert.equal(lines.at(-1).error, true);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok  ', name); } catch (error) { failed++; console.error('FAIL', name, '\n', error.stack); }
  }
  for (const line of lines) if (RAW.test(line.text)) { failed++; console.error('FAIL a raw text reached the window\'s line:', line.text); }
  clearTimeout(center.timer);
  console.log(failed ? `${failed} failed` : `plain errors in place: ${tests.length} checks PASS`);
  process.exit(failed ? 1 : 0);
})();
