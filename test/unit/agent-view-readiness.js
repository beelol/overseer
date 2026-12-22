// A grid tile exposes its static markup while its module and chat scripts are still loading.
const assert = require('node:assert/strict'), fs = require('node:fs'), Module = require('node:module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const vscode = { Uri: { joinPath: (...parts) => parts.join('/') } };
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { ReviewManager } = require('../../extension/branch-diff/review/panel');
const { SurfacePanel } = require('../../extension/src/agent-surface-panel');
const { chatScripts } = require('../../extension/src/webview-html');
Module._load = load;

(async () => {
  const runId = 'queue-demo', sent = [], actions = [];
  const panel = new SurfacePanel({ visible: true, webview: { asWebviewUri: x => x, postMessage: async m => sent.push(m) } }, runId);
  const manager = Object.assign(Object.create(ReviewManager.prototype), {
    context: { extensionUri: '/fixture' }, host: { view: () => 'audit', sessionKey: id => id }, panels: new Map(), shells: new Map(),
  });
  await manager.attach({ overseer: { runId }, repo: { rootUri: { toString: () => '/fixture' } }, mode: 'workingTree', ready: async () => ({}) }, panel);
  const w = new JSDOM(sent.find(m => m.type === 'agentSurfaceHTML').html, { runScripts: 'outside-only' }).window;
  try {
    const { document } = w;
    const tabs = [...document.querySelectorAll('#view-mode button.seg')];
    assert.equal(tabs.length, 4);
    assert.equal(document.body.dataset.embedded, 'true');
    assert.notEqual(document.body.dataset.rendererState, 'ready');
    assert(tabs.every(t => t.disabled), 'the static toolbar must not offer clicks before the handlers exist');
    const chat = document.querySelector('#view-mode [data-view="chat"]');
    chat.click();
    assert.equal(document.body.dataset.view, 'audit');
    let state = {};
    w.acquireVsCodeApi = () => ({ getState: () => state, setState: value => { state = value; }, postMessage: m => actions.push(m) });
    w.requestAnimationFrame = () => 0;
    w.ResizeObserver = class { observe() {} disconnect() {} };
    // Stub only the editing and statistics modules, which are unrelated to the chat tab.
    w.checksView = require('../../extension/branch-diff/review/checks-view').checksView;
    w.StatisticsWorker = class {}; w.__BRANCH_DIFF_STATISTICS_SOURCE__ = '';
    w.EditingClient = class { state() { return {}; } };
    for (const script of [...chatScripts,'agent-chat.js','agent-activity.js']) w.eval(fs.readFileSync(require.resolve('../../extension/media/' + script), 'utf8'));
    const browser = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
    w.eval(browser.replace(/^import .*$/gm, ''));
    assert.equal(document.body.dataset.rendererState, 'ready');
    assert(tabs.every(t => !t.disabled));
    chat.click();
    assert.equal(document.body.dataset.view, 'chat');
    assert.equal(actions.filter(m => m.type === 'agentChatAction' && m.runId === runId && m.message.type === 'ready').length, 1);
    const message = { type: 'run', run: { id: runId, harness: 'claude', status: 'interrupted' }, trusted: true, followUpSupported: true,
      queued: { paused: true, messages: [{ id: 1, text: 'typed' }, { id: 2, text: 'spoken' }] } };
    w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'agentChatData', runId, message } }));
    assert.equal(document.querySelector('#queued')?.dataset.paused, 'true');
    assert.equal(document.querySelectorAll('#queued .queued-row').length, 2);
    assert.match(document.querySelector('#queued').textContent, /typed.*spoken/);
    document.querySelector('#queued [data-queue-action="resume"]').click();
    assert.equal(actions.filter(m => m.type === 'agentChatAction' && m.runId === runId
      && m.message.type === 'steer' && m.message.how === 'resume').length, 1);
    console.log('PASS grid tabs wait for handlers and one Chat activation opens the paused queue');
  } finally { w.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
