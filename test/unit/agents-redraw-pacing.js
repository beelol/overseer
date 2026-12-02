// The Agents list paces its changes to VS Code's 200 ms tree window, so a search typed just after
// an agent changed still shows at once (VS Code holds a tree change sent within 200 ms of another).
const assert = require('assert');
const path = require('path');
const Module = require('module');

// A fake clock: Date.now and setTimeout move only when the test says so.
let now = 1000000;
const timers = [];
const realNow = Date.now;
Date.now = () => now;
global.setTimeout = (fn, ms) => { const t = { at: now + Math.max(0, ms), fn }; timers.push(t); return t; };
global.clearTimeout = t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
const advance = ms => {
  const end = now + ms;
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    if (!timers.length || timers[0].at > end) break;
    const t = timers.shift(); now = t.at; t.fn();
  }
  now = end;
};

class EventEmitter {
  constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return { dispose() {} }; }; }
  fire(value) { for (const fn of this.listeners) fn(value); }
}
const vscode = { EventEmitter, TreeItem: class {}, ThemeIcon: class {}, ThemeColor: class {},
  workspace: { getConfiguration: () => ({ get: (key, fallback) => fallback }) },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, Uri: { from: v => v, joinPath: (...p) => ({ p }) },
  MarkdownString: class {} };
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { AgentsProvider } = require(path.resolve(__dirname, '../../extension/src/views.js'));
Module._load = originalLoad;

const model = { onDidChange() {}, state: {}, all: {}, swarms: [] };
const make = () => {
  const list = new AgentsProvider(model, undefined, undefined, {});
  const sent = [];
  list.onDidChangeTreeData(() => sent.push(['list', now]));
  const view = {};
  Object.defineProperty(view, 'message', { set: text => sent.push(['message', now, text]) });
  return { list, sent, view };
};
const WINDOW = 200;

// Changes are never sent within VS Code's window of each other; later ones join the next one.
{
  const { list, sent } = make();
  const t0 = now;
  list.redraw();
  assert.deepEqual(sent, [['list', t0]], 'the first change goes at once');
  advance(50); list.redraw(); advance(50); list.redraw(); list.refresh();
  assert.equal(sent.length, 1, 'changes inside the window wait');
  advance(200);
  assert.equal(sent.length, 2, 'the waiting changes go as one');
  assert.ok(sent[1][1] - sent[0][1] > WINDOW, 'after the window, so VS Code shows it at once');
  advance(1000); assert.equal(sent.length, 2, 'nothing more without a change');
}

// A search after an agent's change shows when the window ends, within 200 ms of typing.
{
  const { list, sent } = make();
  advance(1000);
  list.redraw(); const agentChange = now;
  advance(120); const typed = now; list.refresh();
  advance(300);
  assert.equal(sent.length, 2);
  assert.ok(sent[1][1] - agentChange > WINDOW && sent[1][1] - typed < WINDOW, `search shown ${sent[1][1] - typed} ms after typing`);
}

// While the search box is open only the search redraws; agents' changes wait for it or the close.
{
  const { list, sent } = make();
  advance(1000);
  list.holdBackground(true);
  list.redraw(); advance(500);
  assert.equal(sent.length, 0, 'an agent change waits while the search box is open');
  const typed = now; list.refresh();
  assert.deepEqual(sent, [['list', typed]], 'the search goes at once (and carries the waiting change)');
  advance(50); list.redraw(); list.holdBackground(false);
  assert.equal(sent.length, 1);
  advance(WINDOW + 10);
  assert.equal(sent.length, 2, 'the agent change goes once the box closes and the window ends');
}

// The line under the title is sent only when it changes, and never in the list's window.
{
  const { list, sent, view } = make();
  advance(1000);
  list.setMessage(view, undefined); list.setMessage(view, '');
  assert.equal(sent.length, 0, 'an unchanged (empty) message sends nothing');
  list.redraw(); list.setMessage(view, 'Offline. 1 agent waiting.');
  assert.equal(sent.length, 1);
  advance(WINDOW + 10);
  assert.equal(sent[1][0], 'message'); assert.equal(sent[1][2], 'Offline. 1 agent waiting.');
  assert.ok(sent[1][1] - sent[0][1] > WINDOW);
  list.setMessage(view, 'Offline. 1 agent waiting.'); advance(1000);
  assert.equal(sent.length, 2, 'the same message again sends nothing');
}

// A reveal waits for the list's pending redraw: until it is sent, VS Code has the rows from before.
(async () => {
  {
    const { list, sent } = make();
    advance(1000);
    let drawn = false;
    await list.drawn(); // nothing pending
    list.redraw(); assert.equal(sent.length, 1);
    list.redraw(); list.drawn().then(() => { drawn = true; });
    await Promise.resolve(); assert.equal(drawn, false, 'a redraw still waiting for its window holds the reveal');
    advance(WINDOW + 10); await Promise.resolve();
    assert.equal(sent.length, 2); assert.equal(drawn, true, 'the reveal goes once the redraw is sent');
    // Behind the open search box an agent's change is held; the reveal does not wait for it.
    list.holdBackground(true); list.redraw(); advance(500);
    let held = false; list.drawn().then(() => { held = true; }); await Promise.resolve();
    assert.equal(held, true, 'a held change does not hold the reveal');
    list.holdBackground(false); advance(WINDOW + 10);
  }
  // The view's own loads are counted and announced after VS Code has the rows; internal lookups are not.
  {
    const { list } = make();
    const loads = [];
    list.onDidLoad(node => loads.push(node));
    const node = { earlier: true };
    assert.deepEqual(list.getChildren(node), []);
    assert.equal(list.loads, 0, 'announced only after the reply');
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    assert.equal(list.loads, 1); assert.deepEqual(loads, [node]);
    list.rows(node); await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
    assert.equal(list.loads, 1, 'a lookup inside the extension is not the view loading rows');
  }
  Date.now = realNow;
  console.log('Agents list paces its changes to VS Code\'s tree window; search is not held behind agents\' changes; reveals wait for the redraw PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
