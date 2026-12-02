// A move to a local model and back reads like an account switch: one agent in
// the side bar's Hierarchy (no "Earlier:" rows for its runs) and one chat with the whole history in
// order, the Continuity card "Switched this agent to …" between the runs, and no "This agent
// continues the work of another", "Continued from …" or "What the agent was told at the handoff".
// The Audit's feed still lists each run. The daemon still starts a successor run for each move.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? { EventEmitter: class { constructor() { this.event = () => {}; } fire() {} } } : load.call(this, name, ...args); };
const { RunFeed } = require('../../extension/src/run-feed');
const { AgentsProvider } = require('../../extension/src/views');
Module._load = load;
const OneThread = require('../../extension/src/shared/one-thread');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const ENVELOPE = 'You are continuing a task another agent started; the connection was lost.\nTask: write net.txt';
const runs = {
  a: { id: 'a', task_id: 't', harness: 'codex', profile_id: 'p-b', status: 'handed_off', title: 'Connection lost' },
  l: { id: 'l', task_id: 't', harness: 'opencode-serve', profile_id: 'local-ollama', status: 'handed_off', title: 'Connection lost', relation_source: 'handoff from a (offline)' },
  b: { id: 'b', task_id: 't', harness: 'codex', profile_id: 'p-b', status: 'completed', title: 'Connection lost', relation_source: 'handoff from l (back_online)' },
  // A move between two cloud agents (a provider that can't be reached) is still a handoff.
  c1: { id: 'c1', task_id: 'u', harness: 'codex', profile_id: 'p-b', status: 'handed_off', title: 'Other' },
  c2: { id: 'c2', task_id: 'u', harness: 'claude', profile_id: 'system-claude', status: 'completed', title: 'Other', relation_source: 'handoff from c1 (provider_unreachable:openai)' },
};
const runOf = id => runs[id];
const card = (seq, run, from, to, reason, why) => ({ seq, run_id: run, kind: 'account_switch', payload: { from, to, reason, why, same_run: false } });
const events = [
  { seq: 1, run_id: 'a', kind: 'turn_started', payload: { turn: { id: 'ta', n: 1, prompt: 'write net.txt done by the local model; say done' } } },
  { seq: 2, run_id: 'a', kind: 'error', payload: { class: 'network', message: 'stream disconnected' } },
  // An older daemon's lines, before the one thread: the chat leaves them out too.
  { seq: 3, run_id: 'a', kind: 'output', payload: { role: 'system', continuity: true, text: "Transitioning to **qwen3-coder:30b** (local, Ollama) because you've disconnected. This is the same task and files." } },
  { seq: 4, run_id: 'l', kind: 'turn_started', payload: { turn: { id: 'tl', n: 1, prompt: ENVELOPE } } },
  { seq: 5, run_id: 'a', kind: 'handoff', payload: { predecessor: 'a', successor: 'l', reason: 'offline', one_thread: true } },
  { seq: 6, run_id: 'a', kind: 'status', payload: { status: 'handed_off', successor: 'l' } },
  { seq: 7, run_id: 'l', kind: 'handoff', payload: { predecessor: 'a', successor: 'l', reason: 'offline', one_thread: true } },
  { seq: 8, run_id: 'l', kind: 'output', payload: { role: 'system', continuity: true, text: 'Continued from "Connection lost" after the connection was lost at 13:02.' } },
  card(9, 'l', { group: 'Work', account: 'ChatGPT B', harness: 'codex' }, { group: 'Personal', account: 'Local models', harness: 'opencode-serve' }, 'offline', 'the connection was lost'),
  { seq: 10, run_id: 'l', kind: 'output', payload: { role: 'assistant', text: 'done locally' } },
  { seq: 11, run_id: 'l', kind: 'turn_done', payload: { ok: true } },
  { seq: 12, run_id: 'b', kind: 'turn_started', payload: { turn: { id: 'tb', n: 1, prompt: 'You are continuing a task another agent started; a cloud account is available again, so Overseer moved the work back from the local model.\n' } } },
  { seq: 13, run_id: 'l', kind: 'handoff', payload: { predecessor: 'l', successor: 'b', reason: 'back_online', one_thread: true } },
  { seq: 14, run_id: 'l', kind: 'status', payload: { status: 'handed_off', successor: 'b' } },
  { seq: 15, run_id: 'b', kind: 'handoff', payload: { predecessor: 'l', successor: 'b', reason: 'back_online', one_thread: true } },
  card(16, 'b', { group: 'Personal', account: 'Local models', harness: 'opencode-serve' }, { group: 'Work', account: 'ChatGPT B', harness: 'codex', label: 'Codex' }, 'back', 'a cloud account was available again'),
  { seq: 17, run_id: 'b', kind: 'output', payload: { role: 'assistant', text: 'done on Codex' } },
  { seq: 18, run_id: 'b', kind: 'turn_done', payload: { ok: true } },
];

(async () => {
  // ---- The rule: which runs are one thread.
  assert.deepEqual(OneThread.earlierRuns(runOf, 'b').map(r => r.id), ['a', 'l'], 'cloud → local → cloud is one thread');
  assert.deepEqual(OneThread.earlierRuns(runOf, 'l').map(r => r.id), ['a']);
  assert.deepEqual(OneThread.earlierRuns(runOf, 'c2'), [], 'a move between two cloud agents is not');
  assert.equal(OneThread.isLocal({ harness: 'codex', profile_id: 'local-ollama-codex' }), true, 'Codex on a local model is local');

  // ---- The chat's feed: the earlier runs speak as the run that has the work now.
  const client = new EventEmitter();
  const asked = [];
  client.request = async (method, p) => {
    asked.push([method, p.run_id]);
    if (method === 'events.list') return { events: events.filter(e => e.run_id === p.run_id) };
    throw new Error('unexpected ' + method);
  };
  const model = { run: runOf, descendants: () => [] };
  const posted = [];
  const feed = new RunFeed(client, model, m => posted.push(m), { thread: true });
  await feed.set(['b']);
  const history = posted.find(m => m.type === 'history').events.map(x => x.event);
  assert.deepEqual(asked.map(a => a[1]).sort(), ['a', 'b', 'l'], 'the history of every run of the thread');
  assert.ok(history.every(e => e.run_id === 'b'), 'all as the root run');
  assert.deepEqual(history.map(e => e.seq), [1, 2, 4, 9, 10, 11, 12, 16, 17, 18], 'in order, without the handoffs, "handed off" and the moved lines');
  assert.equal(history.find(e => e.seq === 4).payload.turn.prompt, '', 'no handoff prompt');
  assert.equal(history.find(e => e.seq === 1).payload.earlier_run, true, 'an earlier run\'s turn offers no Rewind or Fork');
  assert.equal(history.find(e => e.seq === 1).payload.turn.prompt, 'write net.txt done by the local model; say done', 'the owner\'s own message stays');
  // Live events of an earlier run come in as the root's too.
  client.emit('event', { seq: 19, run_id: 'l', kind: 'handoff', payload: { predecessor: 'l', successor: 'b' } });
  client.emit('event', { seq: 20, run_id: 'b', kind: 'output', payload: { role: 'assistant', text: 'more' } });
  await new Promise(r => setTimeout(r, 80));
  assert.deepEqual(posted.filter(m => m.type === 'events').flatMap(m => m.items.map(i => i.event.seq)), [20]);
  feed.dispose();
  // The Audit's feed lists each run as it is.
  const audit = []; const own = new RunFeed(client, model, m => audit.push(m));
  await own.set(['b']);
  assert.ok(audit.find(m => m.type === 'history').events.every(x => x.event.run_id === 'b'), 'only the run itself');
  own.dispose();

  // ---- The chat drawn: one thread with two Continuity cards and nothing about a handoff.
  const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
  const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
  try {
    const { window } = dom;
    for (const name of ['ui.js', 'logos.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) window.eval(media(name));
    const host = window.document.getElementById('host');
    const conv = new window.OverseerConversation(host, { post: () => {} });
    conv.setRun({ run: { id: 'b', status: 'completed', harness: 'codex', pending_requests: [] }, children: [] });
    for (const e of history) conv.add(e);
    const said = host.textContent;
    assert.doesNotMatch(said, /continues the work of another|Continued from|What the agent was told|Transitioning to|Open the first agent|Switched this agent back/);
    const cards = [...host.querySelectorAll('.switch-card .switch-line')].map(n => `${n.firstChild.textContent} ${n.querySelector('.switch-account').textContent}`);
    assert.deepEqual(cards, ['Switched this agent to Personal · Local models', 'Switched this agent to Work · ChatGPT B'], 'the account-switch card, each time');
    assert.equal(host.querySelectorAll('.switch-card button').length, 0, 'no buttons');
    const order = ['write net.txt done by the local model', 'Switched this agent toPersonal · Local models', 'done locally', 'Switched this agent toWork · ChatGPT B', 'done on Codex'].map(t => said.indexOf(t));
    assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `in order: ${order}`);
    assert.equal(host.querySelectorAll('.msg.user').length, 1, 'only the owner\'s message, no handoff prompt bubble');
  } finally { dom.window.close(); }

  // ---- The side bar's Hierarchy: one agent, no "Earlier:" rows for its own thread.
  const handoffs = [{ predecessor: 'a', successor: 'l', reason: 'offline' }, { predecessor: 'l', successor: 'b', reason: 'back_online' }, { predecessor: 'c1', successor: 'c2', reason: 'provider_unreachable:openai' }];
  const continuity = { data: { handoffs }, predecessors: run => { const out = []; for (let id = run.id; ;) { const h = handoffs.filter(x => x.successor === id).pop(); if (!h) break; out.push({ run: runOf(h.predecessor), reason: h.reason }); id = h.predecessor; } return out; } };
  const tree = { model, continuity };
  assert.deepEqual(AgentsProvider.prototype.earlierAgents.call(tree, runs.b), [], 'no Earlier rows after a move to a local model and back');
  assert.deepEqual(AgentsProvider.prototype.earlierAgents.call(tree, runs.l), [], 'none while on the local model');
  assert.deepEqual(AgentsProvider.prototype.earlierAgents.call(tree, runs.c2).map(p => p.run.id), ['c1'], 'a move between two cloud agents still folds the first under it');
  console.log('local move, one thread: the chat and the Hierarchy show one agent PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
