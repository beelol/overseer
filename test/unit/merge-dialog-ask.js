// "Ask <agent> to write it" in the merge dialog: it waits for the agent's turn on the model's own
// changes (no reload on a timer), and closing the dialog ends the wait: no reload, no request and
// no timer after it. Run: node test/unit/merge-dialog-ask.js
const assert = require('node:assert/strict');
const Module = require('node:module');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const timers = () => process.getActiveResourcesInfo().filter(name => name === 'Timeout').length;

let handler, disposed;
const posted = [];
const panel = () => ({ webview: { html: '', asWebviewUri: u => u, cspSource: 'x', postMessage: m => { posted.push(m); }, onDidReceiveMessage: fn => { handler = fn; } },
  onDidDispose: fn => { disposed = fn; }, dispose() { disposed?.(); } });
const vscode = { ViewColumn: { Beside: -2 }, Uri: { joinPath: (...parts) => parts.join('/') }, window: { createWebviewPanel: panel }, commands: { executeCommand: async () => undefined } };
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { MergeDialog } = require('../../extension/src/merge-dialog');
Module._load = load;

/** A model whose agent is in its turn until the test ends it. */
function fixture() {
  const run = { id: 'r-1', status: 'running' };
  const listeners = new Set(), requests = [];
  const model = { reloads: 0, refresh: async () => { model.reloads++; }, run: id => (id === run.id ? run : undefined),
    onDidChange: fn => { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; } };
  const client = { request: async (method, params) => {
    requests.push(method);
    if (method === 'workspace.merge_message_ask') return { run_id: 'r-1', after_seq: 41 };
    if (method === 'workspace.merge_message') return { source: 'agent', message: 'fix(cart): total the items once' };
    throw new Error('unexpected ' + method);
  } };
  const finishTurn = () => { run.status = 'completed'; for (const fn of [...listeners]) fn(); };
  return { model, client, requests, listeners, finishTurn };
}
const spec = { mode: 'merge', strategies: true, canAsk: true, workspaceId: 'w-1', runId: 'r-1' };

(async () => {
  // Closed while the agent writes: everything the ask started ends there.
  {
    const { model, client, requests, listeners } = fixture();
    const dialog = new MergeDialog({ context: { extensionUri: 'ext' }, client, model });
    const idle = timers();
    const answer = dialog.ask(spec);
    await sleep(20);
    handler({ type: 'ask' });
    await sleep(700);
    assert.equal(model.reloads, 1, 'one reload when the turn was asked for');
    assert.equal(listeners.size, 1, 'then it waits for the model to change');

    disposed();
    assert.equal(await answer, undefined, 'closing the tab cancels');
    await sleep(20);
    const reloads = model.reloads;
    assert.equal(listeners.size, 0, 'closing the dialog ends the wait for the agent');
    assert.equal(timers(), idle, 'and leaves no timer of the ask running');

    await sleep(1600);
    assert.equal(model.reloads, reloads, 'no reload after the dialog closed');
    assert.deepEqual(requests, ['workspace.merge_message_ask'], 'and no further request');
    assert.equal(posted.filter(m => m.type === 'asked').length, 0);
    console.log('PASS closing the merge dialog stops its commit-message wait: 0 reloads, 0 requests, 0 timers after it');
  }

  // Closed in the first half second: the same.
  {
    const { model, client, requests } = fixture();
    const dialog = new MergeDialog({ context: { extensionUri: 'ext' }, client, model });
    const idle = timers();
    const answer = dialog.ask(spec);
    await sleep(20);
    handler({ type: 'ask' });
    await sleep(50);
    disposed();
    await answer;
    await sleep(20);
    assert.equal(timers(), idle);
    await sleep(900);
    assert.equal(model.reloads, 0, 'not even the first reload');
    assert.deepEqual(requests, ['workspace.merge_message_ask']);
    console.log('PASS a dialog closed at once reloads nothing');
  }

  // Left open: the agent's message arrives when its turn ends, with one reload however long it takes.
  {
    const { model, client, requests, finishTurn, listeners } = fixture();
    const dialog = new MergeDialog({ context: { extensionUri: 'ext' }, client, model });
    posted.length = 0;
    const answer = dialog.ask(spec);
    await sleep(20);
    handler({ type: 'ask' });
    await sleep(2100);
    assert.equal(model.reloads, 1, 'no reload on a timer while the agent writes');
    finishTurn();
    await sleep(20);
    assert.deepEqual(posted.filter(m => m.type === 'asked'), [{ type: 'asked', message: 'fix(cart): total the items once', source: 'agent' }]);
    assert.deepEqual(requests, ['workspace.merge_message_ask', 'workspace.merge_message']);
    assert.equal(listeners.size, 0);
    handler({ type: 'cancel' });
    assert.equal(await answer, undefined);
    console.log('PASS the agent\'s commit message arrives when its turn ends, after 1 reload in 2 seconds of waiting');
  }
})().catch(error => { console.error(error); process.exit(1); });
