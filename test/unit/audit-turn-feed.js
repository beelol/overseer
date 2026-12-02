// Retained action history must not erase the daemon's authoritative turn inventory.
const assert = require('assert');
const Module = require('module');
const { EventEmitter } = require('events');
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { RunFeed } = require('../../extension/src/run-feed');
Module._load = load;
(async () => {
  const client = new EventEmitter();
  const calls = [];
  let replaced = false;
  client.request = async (method, p) => {
    calls.push([method, p.run_id]);
    if (method === 'events.list') return { events: p.run_id === 'root' ? [{ seq: 50, run_id: 'root', kind: 'retention', payload: {} }] : [] };
    if (method === 'run.turns' && replaced) return [{ id: p.run_id + '-old', run_id: p.run_id, n: 1, prompt: 'Earlier work', started_ms: 10, ended_ms: 20, status: 'interrupted' }, { id: p.run_id + '-new', run_id: p.run_id, n: 2, prompt: 'Replacement work', started_ms: 30, ended_ms: null, status: 'running' }];
    if (method === 'run.turns') return [{ id: p.run_id + '-old', run_id: p.run_id, n: 1, prompt: 'Earlier work', started_ms: 10, ended_ms: 20, status: 'completed' }];
    throw new Error('unexpected request: ' + method);
  };
  const model = { descendants: () => [{ id: 'child' }], run: id => id === 'root' ? { harness: 'codex' } : { parent_run_id: 'root', title: 'Child inspector' } };
  const messages = [];
  const feed = new RunFeed(client, model, m => messages.push(m), { includeTurns: true });
  try {
    await feed.set(['root']);
    const history = messages.find(m => m.type === 'history');
    assert.deepStrictEqual(history.turns?.map(t => [t.run_id, t.n, t.actor]), [['root', 1, 'codex'], ['child', 1, 'child · Child inspector']],
      'Audit loads all parent and child turn headers even when their action events were pruned');
    assert.strictEqual(history.truncated, true);
    replaced = true;
    client.emit('event', { seq: 51, ts: 30, run_id: 'root', kind: 'turn_replaced', payload: {} });
    for (let n = 0; n < 30 && !messages.some(m => m.type === 'turns'); n++) await new Promise(r => setTimeout(r, 10));
    const update = messages.find(m => m.type === 'turns');
    assert.deepStrictEqual(update?.turns.filter(t => t.run_id === 'root').map(t => [t.n, t.status]), [[1, 'interrupted'], [2, 'running']],
      'replacing a waiting turn refreshes both authoritative headers without a synthetic turn_started');
    assert.strictEqual(update.through, 51, 'inventory declares which committed events it incorporates');
  } finally { feed.dispose(); }
  calls.length = 0;
  const standard = new RunFeed(client, model, () => {});
  try {
    await standard.set(['root']);
    assert(!calls.some(([method]) => method === 'run.turns'), 'ordinary chat feeds retain their existing request scope');
  } finally { standard.dispose(); }
  console.log('Audit retains authoritative root/child turns without expanding ordinary chat feeds');
})().catch(error => { console.error(error); process.exitCode = 1; });
