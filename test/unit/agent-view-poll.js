// The Agent view's poll (worktree edits no event names) runs only while an Agent view on screen
// shows Follow or Diffs: no timer with no view, with the view hidden, or in Chat, and none after
// the view closes. Run: node test/unit/agent-view-poll.js
const assert = require('assert');
const Module = require('module');

// Every interval the manager starts, and whether it is still alive.
const intervals = new Set();
const realSet = global.setInterval, realClear = global.clearInterval;
global.setInterval = (fn, ms) => { const timer = { fn, ms, unref() {} }; intervals.add(timer); return timer; };
global.clearInterval = timer => { intervals.delete(timer); };

const listening = () => ({ dispose() {} });
const vscode = { workspace: { onDidChangeConfiguration: listening, onDidChangeTextDocument: listening, onDidSaveTextDocument: listening, onDidCloseTextDocument: listening, getConfiguration: () => ({ get: (k, d) => d }) } };
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { ReviewManager } = require('../../extension/branch-diff/review/panel');
Module._load = load;

const views = new Map(), polls = [];
const host = { sessionKey: () => 'key', view: runId => views.get(runId) || 'diffs', followPoll: async runId => { polls.push(runId); }, followState: () => 'off', followNote: () => undefined, reviewedKeys: () => [] };
const manager = new ReviewManager({ extensionUri: { path: '/ext' }, subscriptions: [] }, host);

function agentView(runId) {
  const session = { overseer: { runId }, repo: { rootUri: { fsPath: '/r/shop-api' } }, running: undefined, invalidated: 0, invalidate() { this.invalidated++; } };
  const panel = { visible: true, posted: [], webview: { postMessage(m) { panel.posted.push(m); return Promise.resolve(true); } } };
  manager.sessions.set(runId, session);
  manager.panels.set(session, panel);
  manager.syncPoll();
  return { session, panel };
}
const alive = () => intervals.size;
const tick = () => { for (const timer of [...intervals]) timer.fn(); };

assert.equal(alive(), 0, 'no Agent view: no timer');

const a = agentView('r-a');
assert.equal(alive(), 1, 'an Agent view on screen in Diffs is polled');
assert.equal([...intervals][0].ms, 1250, 'within the two-second refresh budget');
tick();
assert.equal(a.session.invalidated, 1, 'its comparison is read again');
assert.deepEqual(polls, [], 'Diffs does not read the followed file');
assert.equal(a.panel.posted.length, 0, 'nor list folders again');

// Follow also lists its folders and reads the file it shows.
views.set('r-a', 'follow'); manager.postOverseer(a.session);
a.panel.posted.length = 0;
tick();
assert.deepEqual(a.panel.posted, [{ type: 'refreshDirectories' }]);
assert.deepEqual(polls, ['r-a']);
assert.equal(alive(), 1, 'one timer, however often the view changes');

// Hidden: the timer goes, and comes back with the view.
a.panel.visible = false; manager.syncPoll();
assert.equal(alive(), 0, 'no timer while the Agent view is hidden');
a.panel.visible = true; manager.syncPoll();
assert.equal(alive(), 1);

// A view that was hidden without the manager hearing of it stops at its next tick.
a.panel.visible = false;
const before = a.session.invalidated;
tick();
assert.equal(a.session.invalidated, before, 'a hidden view is not read');
assert.equal(alive(), 0, 'and the timer ends there');
a.panel.visible = true; manager.syncPoll();

// Chat has nothing to poll.
views.set('r-a', 'chat'); manager.postOverseer(a.session);
assert.equal(alive(), 0, 'no timer while the Agent view shows Chat');
views.set('r-a', 'diffs'); manager.postOverseer(a.session);
assert.equal(alive(), 1);

// Two views share the one timer; it ends with the last of them.
const b = agentView('r-b');
assert.equal(alive(), 1);
manager.panels.delete(a.session); manager.syncPoll();
assert.equal(alive(), 1);
manager.panels.delete(b.session); manager.syncPoll();
assert.equal(alive(), 0, 'no timer once the last Agent view closed');

agentView('r-c');
assert.equal(alive(), 1);
manager.panels.clear(); manager.sessions.clear();
manager.dispose();
assert.equal(alive(), 0, 'none after the manager is disposed');

global.setInterval = realSet; global.clearInterval = realClear;
console.log('PASS the Agent view polls only while it is on screen in Follow or Diffs: 0 timers with no view, hidden, in Chat or closed');
