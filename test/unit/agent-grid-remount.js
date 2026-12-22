// Replacing a frame for the same run must work even if the host missed the intervening page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

class Review {
  constructor() {
    this.manager = {
      sessions: new Map(), panelFor() {},
      releaseSession(id) { this.sessions.delete(id); },
    };
    this.viewAt = new Map();
  }
  async open(id, { panel }) {
    this.manager.sessions.set(id, panel);
    panel.webview.html = '<head><meta content="script-src \'nonce-fixture\'"><title>Agent</title></head><body></body>';
    await panel.receive({ key: panel.key, message: { type: 'ready' } });
  }
}
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'vscode') return {};
  if (name === './review') return { Review };
  return load.call(this, name, ...args);
};
const { AgentGridSurfaces } = require('../../extension/src/agent-grid-surfaces');
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = load;

(async () => {
  const w = new JSDOM('<body><main></main></body>', {
    runScripts: 'outside-only', url: 'https://fixture.test/index.html?id=grid',
  }).window;
  w.crossOriginIsolated = false;
  for (const file of ['ui.js', 'agent-grid-state.js', 'agent-grid.js']) {
    w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', file), 'utf8'));
  }
  const task = { id: 'crm' };
  const state = { runs: [{ id: 'one', task_id: task.id, created_ms: 2 }, { id: 'two', created_ms: 1 }] };
  let changed;
  const grid = new AgentGridSurfaces({ workspaceState: { get: (_, d) => d } }, {},
    {
      state, run: id => state.runs.find(r => r.id === id),
      task: id => id === task.id ? task : undefined,
      onDidChange(fn) { changed = fn; return { dispose() { changed = undefined; } }; },
    }, {}, () => {});
  const sent = [], subscriptions = [];
  const center = Object.assign(Object.create(CommandCenter.prototype), {
    gridOnly: true, handlers: { surfaces: grid },
    panel: { visible: true, webview: { postMessage: async m => sent.push(m) } },
  });
  const view = w.OverseerAgentGrid.create(w.document.querySelector('main'), {
    getState: () => state, loadQuery: () => ({ size: 1 }),
    post: message => subscriptions.push(message),
  });
  const html = () => sent.filter(m => m.type === 'agentSurfaceHTML');
  const sync = () => center.receive(subscriptions.at(-1));
  try {
    view.open();
    await sync();
    const first = html()[0], panel = grid.entries.get('one').panel;
    assert.equal(grid.resources().ready, 1);
    view.onState();
    await sync();
    assert.equal(html().length, 1, 'a refresh keeps the same frame and session');

    w.document.querySelector('#grid-next').click();
    assert.equal(subscriptions.at(-1).runIds[0], 'two');
    w.document.querySelector('#grid-previous').click();
    await sync(); // Only the final page reached the host.
    assert.equal(html().length, 2, 'a recreated iframe needs fresh HTML for the same run');
    assert(panel.disposed);
    const current = html()[1];
    assert.notEqual(current.key, first.key);
    assert.equal(grid.resources().sessions, 1);
    const tile = w.document.querySelector('[data-run="one"]');
    view.surface(first);
    assert(!tile.querySelector('iframe').hasAttribute('src'), 'old HTML cannot navigate the new frame');
    view.surface(current);
    assert(tile.querySelector('iframe').hasAttribute('src'));
    view.surface({ ...first, type: 'agentSurfaceError', message: 'Old failure' });
    assert(!tile.dataset.problem, 'stale errors cannot hide the new frame');
    const messages = [];
    grid.entries.get('one').panel.webview.onDidReceiveMessage(m => messages.push(m.type));
    for (const key of [first.key, current.key]) {
      await center.receive({ type: 'agentSurfaceAction', runId: 'one', key, message: { type: 'review' } });
    }
    assert.deepEqual(messages, ['review'], 'only the current host key can send actions');
    // Deliberately hold back the new selection. The model already knows the task is archived.
    changed?.();
    assert.equal(grid.resources().sessions, 1, 'an ordinary change leaves the session alone');
    task.archived_ms = 10;
    changed?.();
    assert.equal(grid.resources().sessions, 0, 'archive releases the session before the next grid message');
    assert.equal(sent.at(-1).value.entries, 0);
    await sync();
    assert.equal(grid.resources().sessions, 0, 'an old selection cannot reopen an archived task');
    delete task.archived_ms;
    changed?.();
    await sync();
    assert.equal(grid.resources().sessions, 1, 'restoring the task permits a new session');
    state.runs = [];
    view.onState();
    await sync();
    assert.equal(sent.at(-1).value.entries, 0);
    assert.equal(sent.at(-1).value.sessions, 0);
    console.log('Grid remount after a missed page, stale messages, and final release PASS');
  } finally { grid.dispose(); w.close(); }
  assert.equal(changed, undefined);
})().catch(error => { console.error(error); process.exitCode = 1; });
