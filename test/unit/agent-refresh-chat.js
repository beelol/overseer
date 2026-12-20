// The Agent view's Refresh reloads the whole view, its Chat included: the chat channel is asked for
// the agent's run and history again, as when the Chat first opened. Before the Chat exists, Refresh
// does not create one. Run: node test/unit/agent-refresh-chat.js
const assert = require('assert'), Module = require('module');
const original = Module._load, vscode = { env: { clipboard: { writeText: async () => {} } }, Uri: { joinPath: (...parts) => parts.join('/') } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : original.call(this, name, ...args); };
const { ReviewManager } = require('../../extension/branch-diff/review/panel');
const { PresentationCache } = require('../../extension/branch-diff/review/presentation');
(async () => {
  const asked = [], channels = [], activity = [];
  const manager = Object.create(ReviewManager.prototype);
  Object.assign(manager, { context: { extensionUri: '/fixture' }, panels: new Map(), shells: new Map(), presentations: new PresentationCache(), editing: { receive: () => false },
    host: { chat: (runId, post) => { const channel = { runId, receive: async message => { asked.push([runId, message.type]); if (message.type === 'ready') post({ type: 'history', root: runId, events: [] }); }, dispose() {} }; channels.push(channel); return channel; } } });
  manager.startActivity = (session, force) => activity.push([session.overseer.runId, force]);
  const session = { overseer: { runId: 'r1', runTitle: 'Site header' }, repo: { rootUri: { toString: () => '/fixture/r1' } }, mode: 'workingTree', invalidate() {}, ready: async () => ({ files: [] }) };
  const posted = [];
  const panel = { title: 'Agent', onDidChangeViewState: () => ({ dispose() {} }), onDidDispose() {},
    webview: { asWebviewUri: value => value, onDidReceiveMessage: callback => { panel.receive = callback; return { dispose() {} }; }, postMessage: async value => { posted.push(value); return true; } } };
  manager.message = (s, snapshot) => ({ type: 'snapshot', snapshot });
  await manager.attach(session, panel);

  const refreshed = [];
  manager.host.refreshLanding = id => refreshed.push(id);
  manager.editing.receive = (_session, request, send) => {
    if (!['save', 'edit', 'saveFailed'].includes(request.type)) return false;
    send({ type: request.type === 'saveFailed' ? 'saveFailed' : 'editAccepted', saved: request.type === 'save' });
    return true;
  };
  await panel.receive({ type: 'edit' });
  await panel.receive({ type: 'saveFailed' });
  assert.deepEqual(refreshed, [], 'typing and failed saves cannot change what lands');
  await panel.receive({ type: 'save' });
  assert.deepEqual(refreshed, ['r1'], 'a saved Diffs edit updates the merge plan for its agent');

  // Refresh before the Chat exists: the view refreshes, and no chat channel is made for it.
  await panel.receive({ type: 'refresh' });
  assert.deepEqual(refreshed, ['r1', 'r1'], 'Refresh also rechecks what will land');
  assert.deepEqual(activity, [['r1', true]], 'Refresh reloads the Audit feed');
  assert.equal(channels.length, 0, 'no chat channel before the Chat opens');

  // The Chat opens: it asks for its run and history once.
  await panel.receive({ type: 'agentChatAction', runId: 'r1', message: { type: 'ready' } });
  assert.deepEqual(asked, [['r1', 'ready']]);
  const histories = () => posted.filter(m => m.type === 'agentChatData' && m.message.type === 'history').length;
  assert.equal(histories(), 1, 'the Chat got its history when it opened');

  // Refresh again: the same channel is asked again, so the Chat gets its history again.
  await panel.receive({ type: 'refresh' });
  assert.deepEqual(asked, [['r1', 'ready'], ['r1', 'ready']], 'Refresh asks the Chat channel again');
  assert.equal(channels.length, 1, 'the same channel, not a second one');
  assert.equal(histories(), 2, 'Refresh brings the Chat its history again');
  assert.deepEqual(activity, [['r1', true], ['r1', true]]);

  // A Chat moved into its own window releases this channel: Refresh then leaves the chat alone.
  await panel.receive({ type: 'agentChatRelease', runId: 'r1' });
  await panel.receive({ type: 'refresh' });
  assert.equal(asked.length, 2, 'a released Chat is not asked');
  console.log('The Agent view\'s Refresh reloads its Chat PASS');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { Module._load = original; });
