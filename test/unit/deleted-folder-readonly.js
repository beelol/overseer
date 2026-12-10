// An agent whose folder was deleted: its chat shows its history read-only, with one line and
// Remove agent in place of the reply box; nothing in it sends a turn, and the host refuses one.
// Remove agent is the agents list's own Archive. Run: node test/unit/deleted-folder-readonly.js
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const { EventEmitter } = require('events');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const Plain = require('../../extension/media/plain-words.js');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');
const WORDS = Plain.FOLDER_DELETED;

// ---------- The chat, as its page renders it.
{
  const dom = new JSDOM('<body data-run-id="r-1" data-folder-deleted="1"><main id="app"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  const posted = [];
  w.acquireVsCodeApi = () => ({ getState: () => undefined, setState() {}, postMessage: m => posted.push(m) });
  try {
    for (const name of ['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'chat.js', 'run-panel.js']) w.eval(media(name));
    const $ = sel => w.document.querySelector(sel);
    const send = data => w.dispatchEvent(new w.MessageEvent('message', { data }));
    const run = { id: 'r-1', title: 'Price rounding', status: 'failed', harness: 'claude', capabilities: {} };
    send({ type: 'run', run, active: false, interruptSupported: true, trusted: true, followUpSupported: true, rewindable: true, taskId: 't-1', archived: false });
    const ev = (seq, kind, payload) => ({ seq, run_id: 'r-1', kind, payload, ts_ms: Date.now() });
    send({ type: 'history', events: [ev(1, 'turn_started', { turn: { id: 'u-1', n: 1, prompt: 'Round every price' } }), ev(2, 'output', { text: 'Rounded.' }), ev(3, 'turn_done', { ok: false, summary: 'it failed' })].map(event => ({ event })) });

    assert.match($('#conv').textContent, /Round every price/, 'its history is shown');
    assert.equal($('#prompt'), null, 'no reply box');
    assert.equal($('#send'), null);
    assert.equal($('.turn-retry'), null, 'no Retry on its failed turn');
    assert.equal($('.msg-actions'), null, 'no Rewind or Fork');
    assert.equal($('#interrupt'), null, 'no Stop');
    assert.equal($('#more'), null, 'no menu of actions');
    const bar = $('#folder-deleted');
    assert.equal(bar.firstChild.textContent, WORDS.line, 'one line says why');
    assert.equal($('#remove-agent').textContent, WORDS.remove);
    assert.equal(w.document.body.textContent.split(WORDS.line).length, 2, 'the words are said once');
    assert.ok(!/folder is missing/.test(w.document.body.textContent), 'the old top line is gone');
    $('#remove-agent').click();
    assert.deepEqual(posted.pop(), { type: 'removeAgent' });

    send({ type: 'run', run, active: false, interruptSupported: true, trusted: true, followUpSupported: true, taskId: 't-1', archived: true });
    assert.ok($('#remove-agent').hidden, 'an agent already archived is not offered Remove (it would restore it)');
    console.log('PASS a deleted folder\'s chat: history read-only, one line and Remove agent');
  } finally { w.close(); }
}

// ---------- The host: nothing but reading and Remove agent reaches the agent.
(async () => {
  const commands = [];
  const vscode = { workspace: { isTrusted: true }, Uri: { joinPath: (...parts) => parts.join('/') }, commands: { executeCommand: async (...args) => { commands.push(args); } } };
  const original = Module._load;
  Module._load = function (name, ...args) { return name === 'vscode' ? vscode : original.call(this, name, ...args); };
  const { OutputPanels } = require('../../extension/src/output-panel');
  Module._load = original;
  const client = new EventEmitter(), calls = [];
  client.request = async (method, params) => { calls.push([method, params]); return method === 'events.list' ? { events: [] } : { files: [] }; };
  let archived = 0;
  const model = { state: {}, run: id => ({ id, task_id: 't-1', harness: 'claude', status: 'failed', title: 'Price rounding', workspace_id: 'ws' }), task: id => ({ id, prompt: 'Round', archived_ms: archived }),
    workspace: () => ({ id: 'ws' }), descendants: () => [], scheduleRefresh() {}, refresh: async () => {}, onDidChange: () => ({ dispose() {} }) };
  const outputs = new OutputPanels({ extensionUri: 'ext', workspaceState: { get: (_, f) => f, update: async () => {} } }, client, model);
  const panel = { webview: { postMessage() {}, onDidReceiveMessage: () => ({ dispose() {} }), asWebviewUri: u => u, cspSource: 'x' }, onDidDispose: () => ({ dispose() {} }), onDidChangeVisibility: 1 };
  await outputs.attach('r-1', panel, { folderDeleted: true });
  assert.match(panel.webview.html, /data-folder-deleted="1"/);

  for (const message of [{ type: 'followUp', text: 'and the dollars' }, { type: 'steer', text: 'now' }, { type: 'retryTurn' }, { type: 'limitAction', action: 'retry_now' },
    { type: 'answerQuestion', text: '1' }, { type: 'continuity', action: 'handoff' }, { type: 'rewind' }, { type: 'fork' }, { type: 'interrupt' }]) await outputs.receive('r-1', message);
  assert.deepEqual(calls.filter(([method]) => /^run\.|^continuity|^overseer/.test(method)), [], 'no turn, retry or move is sent');

  await outputs.receive('r-1', { type: 'removeAgent' });
  assert.deepEqual(commands, [['overseer.archiveAgent', 'r-1']], 'Remove agent is the agents list\'s own Archive');
  archived = 1; commands.length = 0;
  await outputs.receive('r-1', { type: 'removeAgent' });
  assert.deepEqual(commands, [], 'never Restore for one already archived');
  console.log('PASS a deleted folder\'s chat: the host refuses every turn and removes the agent as the agents list does');
})().catch(error => { console.error(error); process.exitCode = 1; });
