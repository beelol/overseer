// How often the lists are read and redrawn while agents work: what an agent streams asks for no
// `state` request, a burst of other events asks for one, only one request runs at a time with at
// most one waiting, a reload that read nothing new redraws nothing, and an agent's chat hears of
// a change only when its own message changed. Run: node test/unit/state-reload.js
const assert = require('assert');
const path = require('path');
const Module = require('module');
const { EventEmitter: NodeEmitter } = require('events');
const root = path.resolve(__dirname, '../..');

class EventEmitter { constructor() { this.listeners = []; this.event = l => { this.listeners.push(l); return { dispose: () => { this.listeners = this.listeners.filter(x => x !== l); } }; }; } fire(x) { for (const l of [...this.listeners]) l(x); } }
class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state; } }
const vscode = { EventEmitter, TreeItem, MarkdownString: class {}, ThemeIcon: class {}, ThemeColor: class {}, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: x => x, joinPath: (b, ...m) => ({ path: [b && b.path, ...m].join('/') }) }, workspace: { isTrusted: true, getConfiguration: () => ({ get: (k, d) => d }) } };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const { Model } = require(path.join(root, 'extension/src/views.js'));
const { OutputPanels } = require(path.join(root, 'extension/src/output-panel.js'));
Module._load = load;
const { changesState } = require(path.join(root, 'extension/src/state-events.js'));

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Rows' relative times move in 30-second steps: the clock stands still unless a check moves it.
let clock = 1800000000000;
Date.now = () => clock;
const run = (id, status) => ({ id, task_id: 't-' + id, harness: 'claude', status, title: 'Agent ' + id, workspace_id: 'w-' + id, created_ms: 1, capabilities: {} });
const snapshot = (statuses, cursor) => ({ cursor, tasks: Object.keys(statuses).map(id => ({ id: 't-' + id, title: 'Agent ' + id, repo_root: '/r/shop-api' })),
  runs: Object.entries(statuses).map(([id, status]) => run(id, status)), workspaces: Object.keys(statuses).map(id => ({ id: 'w-' + id, path: '/r/shop-api' })), profiles: [], turns: {}, oversight: {}, overseer: {}, landings: {} });

/** A daemon whose `state` answers when the test says so. */
function daemon(first) {
  const client = new NodeEmitter();
  Object.assign(client, { current: first, stateRequests: 0, inFlight: 0, mostInFlight: 0, waiting: [], held: false });
  client.request = async (method) => {
    if (method === 'repo.added') return { repos: [] };
    if (method !== 'state') return { events: [], files: [] };
    client.stateRequests++; client.inFlight++; client.mostInFlight = Math.max(client.mostInFlight, client.inFlight);
    if (client.held) await new Promise(resolve => client.waiting.push(resolve));
    client.inFlight--;
    return JSON.parse(JSON.stringify(client.current));
  };
  client.release = () => { for (const resolve of client.waiting.splice(0)) resolve(); };
  return client;
}

(async () => {
  // What an agent streams is in no list: it asks for no reload.
  const streamed = [{ kind: 'output', payload: { role: 'assistant', text: 'Reading the routes' } }, { kind: 'tool', payload: { name: 'Read' } }, { kind: 'tool_result', payload: {} },
    { kind: 'context', payload: { used: 1200, window: 200000 } }, { kind: 'file_activity', payload: { paths: ['src/routes.js'] } }, { kind: 'raw_unparsed', payload: {} },
    { kind: 'permission', payload: { kind: 'permission', request_id: 'q-1', tool: 'Bash', auto_allowed: 'allowed for this session' } }];
  for (const event of streamed) assert.equal(changesState(event), false, `${event.kind} asks for no state reload`);
  const structural = ['status', 'turn_started', 'turn_done', 'task_created', 'task_archived', 'child', 'profile', 'account_groups', 'queue_changed', 'permission_answered', 'a_kind_added_later'];
  for (const kind of structural) assert.equal(changesState({ kind, payload: {} }), true, `${kind} reloads the state`);
  assert.equal(changesState({ kind: 'permission', payload: { kind: 'permission', request_id: 'q-2', tool: 'Bash' } }), true, 'a permission that waits for the owner reloads the state');
  console.log('PASS output, tools, context and file activity ask for no state reload; the rest do');

  // Three agents streaming for a while, with a few status changes among their events.
  {
    const client = daemon(snapshot({ a: 'running', b: 'running', c: 'running' }, 1));
    const model = new Model(client);
    let redraws = 0; model.onDidChange(() => redraws++);
    await model.refresh();
    assert.equal(client.stateRequests, 1); assert.equal(redraws, 1);
    client.on('event', event => { if (changesState(event)) model.scheduleRefresh(); });

    for (let n = 0; n < 300; n++) client.emit('event', { run_id: 'abc'[n % 3], ...streamed[n % streamed.length] });
    await sleep(200);
    assert.equal(client.stateRequests, 1, '300 streamed events ask for no state request');
    assert.equal(redraws, 1, 'and redraw nothing');

    for (let n = 0; n < 40; n++) client.emit('event', { run_id: 'a', kind: 'status', payload: { status: 'running' } });
    await sleep(200);
    assert.equal(client.stateRequests, 2, '40 status events in a burst ask for the state once');
    assert.equal(redraws, 1, 'a reload that read nothing new redraws nothing');

    client.current = snapshot({ a: 'completed', b: 'running', c: 'running' }, 9);
    client.emit('event', { run_id: 'a', kind: 'status', payload: { status: 'completed' } });
    await sleep(200);
    assert.equal(client.stateRequests, 3);
    assert.equal(redraws, 2, 'a changed agent redraws once');
    assert.equal(model.run('a').status, 'completed');

    clock += 30000;
    await model.refresh();
    assert.equal(redraws, 3, 'relative times still move on in their 30-second steps');
    console.log('PASS 300 streamed events: 0 state requests; 40 status events: 1 request; nothing new: no redraw');
  }

  // One request at a time, at most one waiting; every caller gets a state read after it asked.
  {
    const client = daemon(snapshot({ a: 'running' }, 1));
    const model = new Model(client);
    await model.refresh();
    client.held = true; client.stateRequests = 0;
    const first = model.refresh();
    await sleep(5);
    client.current = snapshot({ a: 'waiting_for_user' }, 2);
    const callers = [model.refresh(), model.refresh(), model.refresh(true), model.refresh()];
    for (let n = 0; n < 20; n++) model.scheduleRefresh();
    await sleep(200);
    assert.equal(client.stateRequests, 1, 'while one request runs, none other starts');
    client.release(); await first;
    await sleep(5);
    assert.equal(client.stateRequests, 2, 'everything asked meanwhile shares one request');
    client.release(); await Promise.all(callers);
    assert.equal(model.run('a').status, 'waiting_for_user', 'the callers see a state read after they asked');
    await sleep(200);
    assert.equal(client.stateRequests, 2, 'and nothing is left over');
    assert.equal(client.mostInFlight, 1, 'never two state requests at once');
    console.log('PASS one state request in flight, at most one waiting, for 4 calls and 20 scheduled refreshes');
  }

  // A change told from outside a load (a sign-in, a lost connection) is never swallowed.
  {
    const client = daemon(snapshot({ a: 'running' }, 1));
    const model = new Model(client);
    let redraws = 0; model.onDidChange(() => redraws++);
    await model.refresh(); await model.refresh();
    assert.equal(redraws, 1);
    model.error = 'daemon connection lost; reconnecting'; model.emitter.fire();
    assert.equal(redraws, 2);
    await model.refresh();
    assert.equal(redraws, 3, 'the reload after a lost connection redraws, with the same lists');
    assert.equal(model.error, undefined);
    const failing = client.request; client.request = async method => { if (method === 'state') throw new Error('Not connected'); return failing(method); };
    await model.refresh();
    assert.equal(redraws, 4, 'a failed reload is told');
    client.request = failing;
    await model.refresh();
    assert.equal(redraws, 5, 'and so is the one that works again');
    console.log('PASS a reload after a change made elsewhere, or after a failure, always redraws');
  }

  // An agent's chat hears of a model change only when its own message changed.
  {
    const client = daemon(snapshot({ a: 'running', b: 'running' }, 1));
    const model = new Model(client);
    await model.refresh();
    const outputs = new OutputPanels({ workspaceState: { get: (_, fallback) => fallback, update: async () => {} } }, client, model);
    const chats = { a: [], b: [] };
    const channels = { a: outputs.bindEmbedded('a', m => chats.a.push(m)), b: outputs.bindEmbedded('b', m => chats.b.push(m)) };
    await channels.a.receive({ type: 'ready' }); await channels.b.receive({ type: 'ready' });
    const runs = id => chats[id].filter(m => m.type === 'run').length;
    assert.equal(runs('a'), 1); assert.equal(runs('b'), 1);

    model.emitter.fire(); model.emitter.fire(); model.emitter.fire();
    assert.equal(runs('a'), 1, 'a change elsewhere sends this agent nothing');
    assert.equal(runs('b'), 1);

    client.current = snapshot({ a: 'running', b: 'completed' }, 7);
    await model.refresh();
    assert.equal(runs('a'), 1, "another agent's change sends this agent nothing");
    assert.equal(runs('b'), 2, 'the changed agent hears of it once');
    assert.equal(chats.b.filter(m => m.type === 'run').at(-1).run.status, 'completed');

    await channels.a.receive({ type: 'ready' });
    assert.equal(runs('a'), 2, 'a page that loads again is sent its agent, changed or not');
    channels.a.dispose(); channels.b.dispose();
    console.log('PASS of two open chats, only the changed agent is sent a run message');
  }
})().catch(error => { console.error(error); process.exit(1); });
