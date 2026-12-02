// G4 (standalone audit): Rewind and Fork in an agent's chat. Each of your messages offers Rewind to
// here and Fork from here (not a copied one, not on a grid tile); the … menu offers Rewind last step
// and Fork. Rewind asks first, naming every file that goes back, then hands your message back to
// the reply box; the chat drops the rewound part and says what was put back. Fork opens the new agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const asked = [];
let answer = 'Rewind';
const commands = [];
const vscode = {
  workspace: { isTrusted: true },
  window: { showWarningMessage: async (title, options, ...buttons) => { asked.push({ title, options, buttons }); return answer; } },
  commands: { executeCommand: async (...a) => { commands.push(a); } },
};
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { handleRunMessage, rewindWords } = require('../../extension/src/run-actions');
const drafts = require('../../extension/src/drafts');
const { runMessage } = require('../../extension/src/run-feed');
Module._load = load;

const plan = {
  run_id: 'agent', turn_id: 'u-2', n: 2, prompt: 'write a.txt two\nwrite new.txt new', active: true, files_restored: true,
  files: [{ status: 'changed', path: 'a.txt' }, { status: 'removed', path: 'new.txt' }, { status: 'restored', path: 'b.txt' }],
  turns_dropped: 2, conversation: 'native', conversation_text: 'Claude Code resumes its own session from just before this message (a copy; the original session is kept).',
};

(async () => {
  // The words of the confirmation.
  const words = rewindWords(plan);
  assert.equal(words.title, 'Rewind to before “write a.txt two”?');
  assert.equal(words.confirm, 'Rewind');
  for (const line of ['The agent is working: it stops first.', '3 files go back to how they were before this message:', '• a.txt (changed back)', '• new.txt (removed)', '• b.txt (put back)',
    'This message, the 1 after it and what the agent did for them leave the conversation.', plan.conversation_text, 'Your message comes back in the reply box to edit.'])
    assert.ok(words.detail.split('\n').includes(line), `${line}\nin\n${words.detail}`);
  const local = rewindWords({ ...plan, active: false, files: [], files_restored: false, files_reason: 'This agent works in your own checkout, so Overseer leaves its files as they are.', turns_dropped: 1 });
  assert.match(local.detail, /^This agent works in your own checkout/);
  assert.match(local.detail, /This message and what the agent did for it leave the conversation\./);
  const many = rewindWords({ ...plan, files: Array.from({ length: 15 }, (_, i) => ({ status: 'changed', path: `f${i}.txt` })) });
  assert.match(many.detail, /…and 3 more/);
  assert.equal(rewindWords({ ...plan, prompt: '' }).title, 'Rewind the last step?');

  // The host: plan, confirmation, rewind, the message handed back.
  const calls = [];
  let refreshed = 0;
  const client = { request: async (method, params) => { calls.push({ method, params }); if (method === 'run.rewind_plan') return plan; if (method === 'run.rewind') return { prompt: plan.prompt }; if (method === 'run.fork') return { run: { id: 'fork-1' }, prompt: plan.prompt }; return {}; } };
  const model = { run: () => ({ id: 'agent' }), refresh: async () => { refreshed++; }, scheduleRefresh() {} };
  const env = { client, model };
  await handleRunMessage(env, 'agent', { type: 'rewind', turnId: 'u-2' }, () => {});
  assert.deepEqual(calls.map(c => c.method), ['run.rewind_plan', 'run.rewind']);
  assert.deepEqual(calls[0].params, { run_id: 'agent', turn_id: 'u-2' });
  assert.deepEqual(calls[1].params, { run_id: 'agent', turn_id: 'u-2' }, 'the turn the owner confirmed, never another');
  assert.equal(asked[0].options.modal, true, 'a modal confirmation before work is discarded');
  assert.deepEqual(asked[0].buttons, ['Rewind']);
  assert.equal(drafts.get('agent').text, plan.prompt, 'the message is handed back');
  assert.ok(refreshed >= 1);
  // Cancel discards nothing.
  calls.length = 0; answer = undefined;
  await handleRunMessage(env, 'agent', { type: 'rewind' }, () => {});
  assert.deepEqual(calls.map(c => c.method), ['run.rewind_plan'], 'cancelled: no rewind');
  assert.deepEqual(calls[0].params, { run_id: 'agent' }, 'Rewind last step names no message');
  // Sending a message is the end of a handed-back draft.
  await handleRunMessage(env, 'agent', { type: 'followUp', text: 'edited' }, () => {});
  assert.equal(drafts.get('agent'), undefined);
  // Fork: the new agent opens with the message to edit.
  calls.length = 0;
  await handleRunMessage(env, 'agent', { type: 'fork', turnId: 'u-2' }, () => {});
  assert.deepEqual(calls, [{ method: 'run.fork', params: { run_id: 'agent', turn_id: 'u-2' } }]);
  assert.deepEqual(commands.pop(), ['overseer.selectRun', 'fork-1']);
  assert.equal(drafts.get('fork-1').text, plan.prompt);
  // An untrusted workspace controls nothing.
  vscode.workspace.isTrusted = false;
  await assert.rejects(handleRunMessage(env, 'agent', { type: 'rewind' }, () => {}), /trusted/i);
  await assert.rejects(handleRunMessage(env, 'agent', { type: 'fork' }, () => {}), /trusted/i);
  vscode.workspace.isTrusted = true;
  // The chat is told which agents offer it: not a sub-agent, not Overseer's own conversation.
  const state = { overseer: { run_id: 'overseer-run' }, oversight: {} };
  const fake = id => ({ state, run: () => ({ id, task_id: 't', workspace_id: 'w', capabilities: {}, parent_run_id: id === 'child' ? 'agent' : null }), profile: () => undefined, task: () => ({ id: 't' }), workspace: () => ({}), descendants: () => [], landing: undefined });
  assert.equal(runMessage(fake('agent'), 'agent').rewindable, true);
  assert.equal(runMessage(fake('child'), 'child').rewindable, false);
  assert.equal(runMessage(fake('overseer-run'), 'overseer-run').rewindable, false);
  console.log('PASS Rewind confirms with every file named, hands the message back, Cancel discards nothing; Fork opens the new agent');

  // The chat itself.
  const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
  const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.acquireVsCodeApi = () => ({ postMessage() {}, getState() {}, setState() {} });
  for (const name of ['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js']) window.eval(media(name));
  const posted = [];
  const host = window.document.getElementById('host');
  const conv = new window.OverseerConversation(host, { post: m => posted.push(JSON.parse(JSON.stringify(m))) });
  conv.setRun({ run: { id: 'agent', status: 'completed', harness: 'claude', pending_requests: [] }, children: [] });
  let seq = 0;
  const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'agent', kind, ts: Date.now(), payload });
  add('turn_started', { turn: { id: 'u-0', n: 1, prompt: 'from the source agent' }, copied: true });
  add('turn_done', { ok: true });
  add('turn_started', { turn: { id: 'u-1', n: 2, prompt: 'write a.txt one' } });
  add('output', { role: 'assistant', text: 'Done.' });
  add('turn_done', { ok: true });
  add('turn_started', { turn: { id: 'u-2', n: 3, prompt: 'write a.txt two' } });
  add('turn_done', { ok: true });
  const actions = () => [...host.querySelectorAll('.msg-actions [data-action]')].map(b => `${b.dataset.action}:${b.dataset.turnId}:${b.textContent}`);
  assert.deepEqual(actions(), ['rewind:u-1:Rewind to here', 'fork:u-1:Fork from here', 'rewind:u-2:Rewind to here', 'fork:u-2:Fork from here'], 'each own message; a copied one has none');
  host.querySelector('.msg-actions [data-action="rewind"][data-turn-id="u-2"]').click();
  host.querySelector('.msg-actions [data-action="fork"][data-turn-id="u-1"]').click();
  assert.deepEqual(posted, [{ type: 'rewind', turnId: 'u-2' }, { type: 'fork', turnId: 'u-1' }]);
  conv.turnActions = false;
  assert.ok(host.classList.contains('no-turn-actions'), "an agent that does not offer them hides them");
  conv.turnActions = true;
  add('rewind', { turn_id: 'u-2', n: 3, files: plan.files, files_restored: true, turns_dropped: 1, conversation: 'native', conversation_text: plan.conversation_text });
  const texts = [...host.querySelectorAll('.msg.user .text')].map(e => e.textContent);
  assert.deepEqual(texts, ['from the source agent', 'write a.txt one'], 'the rewound message and its work leave the chat');
  const line = host.querySelector('.sys.rewound');
  assert.equal(line.textContent, 'Rewound to before your message · 3 files put back');
  assert.match(line.title, /new\.txt \(removed\)/);
  add('rewind', { turn_id: 'u-1', n: 2, files: [], files_restored: false, files_reason: 'This agent works in your own checkout.', turns_dropped: 1, conversation: 'fresh', conversation_text: '' });
  assert.equal([...host.querySelectorAll('.sys.rewound')].pop().textContent, 'Rewound to before your message · your files were left as they are');
  add('fork', { run_id: 'fork-1', title: 'Agent (fork)', n: 2 });
  assert.match(host.textContent, /Forked into Agent \(fork\)/);
  add('forked', { from_run_id: 'source', from_title: 'Agent', n: 2, conversation: 'native', conversation_text: 'x' });
  assert.match(host.textContent, /Forked from Agent · new worktree/);
  assert.doesNotMatch(host.textContent, /^rewind$|^forked$/m, 'no raw event names');
  // A grid tile's compact chat offers none.
  const tile = window.document.createElement('div');
  const compact = new window.OverseerConversation(tile, { post() {}, compact: true });
  compact.setRun({ run: { id: 'agent', status: 'completed', harness: 'claude', pending_requests: [] }, children: [] });
  compact.add({ seq: 1, run_id: 'agent', kind: 'turn_started', ts: 1, payload: { turn: { id: 'u-1', n: 1, prompt: 'hi' } } });
  assert.equal(tile.querySelectorAll('.msg-actions').length, 0);
  console.log('PASS each of your messages offers Rewind to here and Fork from here; a rewind drops that part of the chat and says what it put back');
  dom.window.close();
})().catch(error => { console.error(error); process.exitCode = 1; });
