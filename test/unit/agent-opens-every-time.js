// An agent opens every time it is asked for (extension.js, review.js, review/panel.js, arrangement.js):
// 1. The newest pick wins: an older one still waiting its turn is skipped, never queued ahead.
// 2. The Agent view is on screen at once with the agent's title; its files are read after, side by side.
// 3. An agent that cannot be shown says so in plain words: no error text, no empty slot, no silent return.
// 4. A view closed meanwhile opens again; a pick made while another is opening ends that one's reads.
// 5. An agent Overseer starts changes nothing on screen; what the owner asks Overseer to show keeps the keyboard.
// Run: node test/unit/agent-opens-every-time.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const created = [];
function webviewPanel(type, title, show) {
  const listeners = [];
  const panel = {
    type, title, viewColumn: show.viewColumn, disposed: false, reveals: [],
    webview: { html: '', options: {}, cspSource: 'fixture:', asWebviewUri: uri => uri },
    reveal(column, preserveFocus) { panel.reveals.push([column, preserveFocus]); },
    onDidDispose(listener) { listeners.push(listener); return { dispose() { listeners.splice(listeners.indexOf(listener), 1); } }; },
    dispose() { if (panel.disposed) return; panel.disposed = true; for (const listener of [...listeners]) listener(); },
  };
  created.push(panel);
  return panel;
}
const vscode = {
  ViewColumn: { One: 1, Two: 2 },
  Uri: { joinPath: (...parts) => parts.join('/') },
  window: { createWebviewPanel: webviewPanel, tabGroups: { all: [] } },
  workspace: { getConfiguration: () => ({ get: (_name, fallback) => fallback }) },
  commands: { executeCommand: async () => {} },
};
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { Review } = require('../../extension/src/review');
const { ReviewManager } = require('../../extension/branch-diff/review/panel');
const { Arrangement } = require('../../extension/src/arrangement');
const { LookActions } = require('../../extension/src/look-actions');
Module._load = load;

const source = fs.readFileSync(require.resolve('../../extension/src/extension.js'), 'utf8');
const between = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert(start >= 0 && end > start, from); return source.slice(start, end); };
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => { let open; const promise = new Promise(resolve => { open = resolve; }); return { promise, open }; };
// How often each folder was looked for: a wait for a folder looks again every 100 ms (review.js waitForWorkspace).
const looks = new Map();
const stat = fs.promises.stat;
fs.promises.stat = (target, ...rest) => { looks.set(String(target), (looks.get(String(target)) || 0) + 1); return stat.call(fs.promises, target, ...rest); };

// ---------------------------------------------------------------- 1. the newest pick wins

/** The real queueViewChange, selectRun and selectRunNow, over stubs that record what was shown. */
function selection({ show, known = id => ({ id, status: 'running' }) } = {}) {
  const calls = [];
  const arrangement = {
    current: 'split',
    show: async (id, options) => { calls.push(['show', id]); return show ? show(id, options) : { loaded: Promise.resolve() }; },
    gone: async id => { calls.push(['gone', id]); },
  };
  const head = { remember() {}, select: async () => {}, focus: async id => { calls.push(['focus', id]); } };
  const code = between('  let viewRequests = 0;', '  // AC-257: Overseer');
  const api = new Function('model', 'head', 'arrangement', 'context', 'markReviewed', 'say', 'revealInTree', 'center', 'agentTitle', 'standaloneWindows',
    `let selectedRun, selectionOperation = Promise.resolve(); const ACTIVE = new Set(['running']);${code}
     return { selectRun, queueViewChange, selected: () => selectedRun };`)(
    { run: known, refresh: async () => {}, emitter: { fire() {} } }, head, arrangement, { workspaceState: { update() {} } }, () => {}, () => {}, () => {},
    { headAgent() {} }, run => run.id, { settled: async () => {} });
  return { ...api, calls };
}

async function newestPickWins() {
  const quick = selection();
  await Promise.all([quick.selectRun('first'), quick.selectRun('second')]);
  assert.deepStrictEqual(quick.calls.filter(c => c[0] === 'show'), [['show', 'second']], 'the first of two quick picks is skipped');
  assert.strictEqual(quick.selected(), 'second');

  // The first is already being laid out when the second comes: it finishes, and the second ends on screen.
  const layout = gate(), laying = gate();
  const slow = selection({ show: async id => { if (id === 'first') { laying.open(); await layout.promise; } return { loaded: Promise.resolve() }; } });
  const first = slow.selectRun('first');
  await laying.promise;
  const second = slow.selectRun('second'), third = slow.selectRun('third');
  layout.open();
  await Promise.all([first, second, third]);
  assert.deepStrictEqual(slow.calls.filter(c => c[0] === 'show').map(c => c[1]), ['first', 'third']);
  assert.strictEqual(slow.selected(), 'third');

  // What Overseer shows on its own never ends the owner's pick; the owner's pick ends it.
  const mixed = selection();
  await Promise.all([mixed.selectRun('automatic', { automatic: true }), mixed.selectRun('owner')]);
  assert.deepStrictEqual(mixed.calls.filter(c => c[0] === 'show'), [['show', 'owner']]);
  await mixed.selectRun('later', { automatic: true });
  assert.strictEqual(mixed.selected(), 'later', 'with no newer pick, it is shown');
}

async function queueWaitsForTheViewNotItsFiles() {
  const files = gate();
  const s = selection({ show: async () => ({ loaded: files.promise }) });
  let loaded = false, next = false;
  const picked = s.selectRun('agent').then(() => { loaded = true; });
  const after = s.queueViewChange(async () => { next = true; });
  await after;
  assert.strictEqual(next, true, 'the next view change runs as soon as the Agent view is on screen');
  assert.strictEqual(loaded, false, 'while its files are still being read');
  files.open();
  await picked;
  assert.strictEqual(loaded, true, 'the pick itself resolves once the view has loaded');
}

async function agentNoLongerThereIsSaid() {
  const s = selection({ known: () => undefined });
  await s.selectRun('removed');
  assert.deepStrictEqual(s.calls, [['gone', 'removed']], 'no silent return: the Agent view says the agent is gone');
}

// ---------------------------------------------------------------- 2-4. the view first, its files after

/** The real Review.present/open/load/target over the real ReviewManager's opening views. */
function review({ worktree, status = 'completed' } = {}) {
  created.length = 0;
  const closed = [], attached = [], lookups = [];
  const manager = Object.assign(Object.create(ReviewManager.prototype), {
    context: { extensionUri: '/fixture' }, host: { closed: id => closed.push(id) }, panels: new Map(), shells: new Map(), sessions: new Map(),
    sessionFor: target => ({ overseer: { runId: target.runId }, target }),
  });
  manager.attach = async (session, panel) => {
    const opening = manager.shells.get(session.overseer.runId);
    if (opening?.panel === panel) { opening.subscription.dispose(); manager.shells.delete(session.overseer.runId); }
    manager.panels.set(session, panel); attached.push(session.overseer.runId);
    panel.onDidDispose(() => manager.panels.delete(session));
    return panel;
  };
  const repo = gate(), comparison = gate(), read = gate();
  const looked = what => { lookups.push(what); if (lookups.length === 2) read.open(); };
  const value = Object.assign(Object.create(Review.prototype), {
    manager, follow: new Map(), followNotes: new Map(), scopes: new Map(), persistFollow() {},
    model: { run: id => ({ id, title: 'Checkout totals', status, workspace_id: 'w', harness: 'generic' }), workspace: () => ({ id: 'w', path: worktree, kind: 'worktree', repo_root: '/fixture/shop-api' }) },
    repoFor: () => { looked('repository'); return repo.promise; },
    currentComparison: () => { looked('comparison'); return comparison.promise; },
  });
  return { review: value, manager, closed, attached, lookups, repo, comparison, read: read.promise };
}

async function viewFirstFilesAfter(worktree) {
  const r = review({ worktree });
  const view = await r.review.present('totals', { viewColumn: 1, preserveFocus: true });
  assert.strictEqual(created.length, 1, 'the Agent view is created before its files are read');
  assert.strictEqual(view.panel.title, 'Agent: Checkout totals');
  assert.match(view.panel.webview.html, /<h1>Checkout totals<\/h1><p>Opening…<\/p>/);
  assert.strictEqual(r.manager.viewFor('totals'), view.panel);
  await r.read;
  assert.deepStrictEqual(r.lookups, ['repository', 'comparison'], 'the repository and the comparison are read side by side');
  assert.deepStrictEqual(r.attached, []);

  // Asked for again while it opens: the same view and the same reads.
  const again = await r.review.present('totals', { viewColumn: 1 });
  assert.strictEqual(again.panel, view.panel);
  assert.strictEqual(created.length, 1);
  assert.strictEqual(r.lookups.length, 2);

  r.repo.open({ rootUri: { fsPath: worktree } }); r.comparison.open({ base: 'abc' });
  assert.strictEqual(await view.loaded, view.panel, 'the same view is filled in once its files are read');
  assert.deepStrictEqual(r.attached, ['totals']);
  assert.strictEqual(r.manager.shells.size, 0);

  // Its view closed: asking again opens a new one.
  view.panel.dispose();
  assert.strictEqual(r.manager.viewFor('totals'), undefined);
  const reopened = await r.review.present('totals', { viewColumn: 1 });
  assert.notStrictEqual(reopened.panel, view.panel);
  assert.strictEqual(reopened.panel.disposed, false);
  assert.match(reopened.panel.webview.html, /Opening…/);
  r.manager.closeShells();
}

async function cannotOpenIsSaidInPlainWords(worktree) {
  // Still being set up: the worktree of an agent that has not launched is late, not gone.
  const late = review({ worktree: path.join(worktree, 'not-there'), status: 'starting' });
  late.review.waitForWorkspace = async () => false;
  const view = await late.review.present('totals', { viewColumn: 1 });
  await assert.rejects(view.loaded, /worktree is not ready yet/);
  assert.match(view.panel.webview.html, /<h1>Checkout totals<\/h1><p>The agent&#39;s worktree is not ready yet\. Try again in a moment\.<\/p>/);
  assert.strictEqual(view.panel.disposed, false, 'the view stays, with its title: never an empty slot');

  // A click on it again tries once more, in the same view.
  const retry = await late.review.present('totals', { viewColumn: 1 });
  assert.strictEqual(retry.panel, view.panel);
  assert.match(view.panel.webview.html, /Opening…/);
  await assert.rejects(retry.loaded, /worktree is not ready yet/);
  late.manager.closeShells();

  const raw = new Error('fatal: not a git repository: /private/fixture/.git/worktrees/x');
  const broken = review({ worktree });
  broken.review.repoFor = () => Promise.reject(raw);
  broken.review.currentComparison = async () => ({ base: 'abc' });
  const shown = await broken.review.present('totals', { viewColumn: 1 });
  assert.strictEqual(await shown.loaded.catch(error => error), raw, 'the caller still gets the real error, for the log');
  assert.match(shown.panel.webview.html, /This agent&#39;s files could not be read\. Click the agent again to try once more\./);
  assert(!/fatal|\.git|private/.test(shown.panel.webview.html), 'the error text itself is never on screen');
  broken.manager.closeShells();
}

/** An agent whose folder was deleted opens its own chat, under plain words: never "not ready yet". */
async function folderGoneShowsTheAgentsChat(worktree) {
  const gone = path.join(worktree, 'deleted');
  for (const [status, native] of [['completed', undefined], ['running', 'session-1'], ['waiting_for_user', 'session-1']]) {
    const r = review({ worktree: gone, status });
    r.review.model.run = id => ({ id, title: 'Checkout totals', status, workspace_id: 'w', harness: 'generic', native_id: native });
    const chats = [];
    r.review.chatInstead = (runId, panel, words) => { const chat = { runId, panel, words, disposed: false, dispose() { chat.disposed = true; } }; chats.push(chat); return chat; };
    looks.delete(gone);
    const view = await r.review.present('totals', { viewColumn: 1 });
    const error = await view.loaded.catch(value => value);
    assert.strictEqual(looks.get(gone), 1, `${status}: said at once, with no wait for a folder that is gone`);
    assert.strictEqual(error.plain, 'This agent\'s folder is missing, so its files cannot be shown. Its chat is still here.');
    assert.doesNotMatch(error.plain, /not ready|Try again/);
    assert.strictEqual(chats.length, 1, 'its own chat takes the Agent view');
    assert.deepStrictEqual([chats[0].runId, chats[0].panel, chats[0].words], ['totals', view.panel, error.plain]);
    assert.strictEqual(r.manager.viewFor('totals'), view.panel, 'the view on screen is this agent\'s');
    assert.strictEqual(view.panel.disposed, false);

    // Clicked again while the folder is still gone: the same chat stays as it is.
    const again = await r.review.present('totals', { viewColumn: 1 });
    await again.loaded.catch(() => {});
    assert.strictEqual(again.panel, view.panel);
    assert.strictEqual(chats.length, 1);
    assert.doesNotMatch(view.panel.webview.html, /could not be read/);

    // The folder is back: the chat gives the view to the agent's files.
    fs.mkdirSync(gone);
    try {
      const back = await r.review.present('totals', { viewColumn: 1 });
      r.repo.open({ rootUri: { fsPath: gone } }); r.comparison.open({ base: 'abc' });
      assert.strictEqual(await back.loaded, view.panel);
      assert.strictEqual(chats[0].disposed, true);
      assert.deepStrictEqual(r.attached, ['totals']);
    } finally { fs.rmdirSync(gone); }
  }

  // With no chat to put there (a view outside the app's layout), the words themselves.
  const bare = review({ worktree: gone });
  const view = await bare.review.present('totals', { viewColumn: 1 });
  await assert.rejects(view.loaded, /folder is missing/);
  assert.match(view.panel.webview.html, /<h1>Checkout totals<\/h1><p>This agent&#39;s folder is missing, so its files cannot be shown\. Its chat is still here\.<\/p>/);
  bare.manager.closeShells();
}

async function newerPickEndsAnOpeningView(worktree) {
  // The worktree of a working agent is not there yet: Overseer waits for it (up to 15 s).
  const notYet = path.join(worktree, 'not-yet');
  const r = review({ worktree: notYet, status: 'running' });
  looks.delete(notYet);
  const view = await r.review.present('totals', { viewColumn: 1 });
  await tick();
  r.manager.closeShells('another-agent');
  assert.strictEqual(await view.loaded, undefined, 'its reads end without a result');
  assert(looks.get(notYet) < 10, 'at once, not after the wait for its worktree (150 looks)');
  assert.strictEqual(view.panel.disposed, true);
  assert.deepStrictEqual(r.closed, [], 'closing it for a newer pick is not the owner closing the Agent view');
  assert.deepStrictEqual(r.attached, []);

  // The owner closing an opening view is told to the arrangement, like any Agent view.
  const own = review({ worktree: path.join(worktree, 'not-yet'), status: 'running' });
  const opening = await own.review.present('totals', { viewColumn: 1 });
  opening.panel.dispose();
  assert.deepStrictEqual(own.closed, ['totals']);
  assert.strictEqual(await opening.loaded, undefined);
}

async function arrangementNeverLeavesTheSlotEmpty() {
  const opened = [], closedShells = [];
  const raw = new Error('The native inspection anchor was not acknowledged.');
  const arrangement = Object.assign(Object.create(Arrangement.prototype), {
    model: { run: id => id === 'gone' ? undefined : { id, title: 'Stock sync', status: 'running', workspace_id: 'w' }, workspace: () => ({ id: 'w', path: '/fixture/w' }) },
    review: { manager: { panels: new Map(), shells: new Map(), closeShells: keep => closedShells.push(keep), viewFor: () => undefined } },
    empty: { panel: undefined, open: async (column, actor, reason) => opened.push({ column, actor, reason }), dispose() {} },
    defaultWorkspace: true, quiet: 0, log() {}, persist() {},
    workspaceLayout: async () => ({ inspection: 1, conversation: 2 }),
    split: async () => { throw raw; },
  });
  assert.strictEqual(await arrangement.show('stock'), undefined);
  assert.strictEqual(opened.length, 1, 'the Agent view\'s slot holds a page that says it');
  assert.strictEqual(opened[0].actor.title, 'Stock sync');
  assert.strictEqual(opened[0].reason, 'This agent could not be shown. Click it again to try once more.');
  assert(!opened[0].reason.includes(raw.message));

  await arrangement.show('gone');
  assert.strictEqual(opened[1].reason, 'This agent is no longer in Overseer.');
  assert.strictEqual(opened[1].actor.gone, true);

  await arrangement.closeReviews('kept');
  assert.strictEqual(closedShells.at(-1), 'kept', 'views still opening for other agents close with the rest');
}

// ---------------------------------------------------------------- 5. started by Overseer, or shown on request

async function overseerStartLeavesTheViewAlone() {
  assert(!/startedByRequest|showStartedAgent/.test(source), 'no path opens an agent because Overseer started it');
  const manifest = fs.readFileSync(require.resolve('../../extension/package.json'), 'utf8');
  assert(!manifest.includes('showStartedAgent'), 'and no setting for it');

  const calls = [];
  const wiring = between('  // Look actions act only on events newer than the app\'s start', '  // "Follow Overseer\'s agents" on:');
  const look = between('  async function lookAction(event) {', '  /**\n   * Shows a file of an agent\'s worktree');
  const client = { handlers: [], replayed: [], on(kind, handler) { (kind === 'event' ? client.handlers : client.replayed).push(handler); } };
  new Function('client', 'require', 'selectRun', 'head', 'arrangement', 'showWork', 'ownerIsHere', 'say', 'center', `let selectedRun = 'shown';${look}${wiring}`)(
    client, name => { assert.strictEqual(name, './look-actions'); return { LookActions }; },
    async (id, options) => calls.push(['selectRun', id, options]), { focus: async id => calls.push(['head.focus', id]) },
    { openReview: async id => calls.push(['openReview', id]) }, async (id, options) => calls.push(['showWork', id, options]), () => true, () => {},
    { focus: target => calls.push(['center.focus', target]) });
  const send = async event => { for (const handler of client.handlers) handler(event); await tick(); };
  for (const handler of client.replayed) handler({ cursor: 4 });

  await send({ seq: 5, kind: 'overseer_action', run_id: 'new-agent', payload: { action: 'start', proposal: 'p1' } });
  assert.deepStrictEqual(calls, [], 'the agent Overseer started is not shown and takes no focus');

  await send({ seq: 6, kind: 'overseer_action', run_id: 'draft', payload: { action: 'focus' } });
  await send({ seq: 7, kind: 'overseer_action', run_id: 'draft', payload: { action: 'open_review' } });
  await send({ seq: 8, kind: 'overseer_action', run_id: 'draft', payload: { action: 'show_work' } });
  assert.deepStrictEqual(calls, [
    ['selectRun', 'draft', { automatic: true }],
    ['openReview', 'draft'],
    ['head.focus', 'draft'],
    ['showWork', 'draft', { automatic: true }],
  ], 'what the owner asked Overseer to show is shown and focused, as before');
}

(async () => {
  const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-opens-'));
  try {
    await newestPickWins();
    await queueWaitsForTheViewNotItsFiles();
    await agentNoLongerThereIsSaid();
    await viewFirstFilesAfter(worktree);
    await cannotOpenIsSaidInPlainWords(worktree);
    await folderGoneShowsTheAgentsChat(worktree);
    await newerPickEndsAnOpeningView(worktree);
    await arrangementNeverLeavesTheSlotEmpty();
    await overseerStartLeavesTheViewAlone();
    console.log('An agent opens every time: newest pick wins, view first, plain words when it cannot, Overseer starts change nothing PASS');
  } finally { fs.rmSync(worktree, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
