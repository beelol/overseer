// Use the real popout page and host. Hold a page's last messages until another agent owns the window.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const actions = [], drafts = new Map(), commands = [], pages = [], notices = [];
const vscode = { Uri: { joinPath: (...parts) => parts.join('/') }, commands: { executeCommand: name => commands.push(name) } };
const original = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : original.call(this, name, ...args); };
const { AgentChatWindow } = require('../../extension/src/standalone-agent-chat');
const { StandaloneWindows } = require('../../extension/src/standalone-windows');
const { chatScripts } = require('../../extension/src/webview-html');
Module._load = original;

const host = Object.assign(Object.create(AgentChatWindow.prototype), {
  context: { extensionUri: '/fixture', workspaceState: { update: async () => {} }, storageUri: 'fixture' },
  model: { run: id => ({ id }) }, outputs: {
    chatState: id => drafts.get(id),
    rememberChat: (id, value) => drafts.set(id, value),
    bindEmbedded: id => ({ receive: m => actions.push([id, m.type, m.text]), dispose() {} }),
  },
});
const panel = { onDidDispose() {}, onDidChangeViewState() {}, webview: {
  asWebviewUri: uri => uri, onDidReceiveMessage(callback) { panel.receive = callback; },
  postMessage: async m => { notices.push(m); return true; },
} };
async function open(runId) {
  if (host.panel) host.show(runId); else host.attach(panel, runId);
  const dom = new JSDOM(panel.webview.html, { runScripts: 'outside-only' }), w = dom.window;
  pages.push(w);
  let state;
  const pending = [];
  w.acquireVsCodeApi = () => ({ getState: () => state, setState: s => { state = s; }, postMessage: m => pending.push(m) });
  w.requestAnimationFrame = () => 0;
  for (const file of [...chatScripts, 'agent-chat.js', 'agent-chat-window.js']) w.eval(fs.readFileSync(require.resolve('../../extension/media/' + file), 'utf8'));
  const flush = async () => { for (const m of pending.splice(0)) await panel.receive(m); };
  const ready = pending[0];
  await flush();
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'agentChatData', runId, pageId: host.pageId,
    message: { type: 'run', run: { id: runId, harness: 'codex', status: 'done', capabilities: {} }, trusted: true, followUpSupported: true } } }));
  await flush();
  const prompt = w.document.getElementById('prompt');
  return {
    flush, pending, prompt, ready,
    type(text) { prompt.value = text; prompt.dispatchEvent(new w.Event('input')); },
    hide() { w.dispatchEvent(new w.Event('pagehide')); },
    send() { prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' })); },
    back() { w.document.getElementById('ov-window').click(); },
  };
}

// Sending back a chat must update only its own tab, including when its draft was sent and cleared.
function returnToTab() {
  const id = 'contacts', other = [], values = [];
  const tab = list => ({ webview: { postMessage: async m => list.push(m) } });
  const panels = new Map([[{ overseer: { runId: id } }, tab(values)], [{ overseer: { runId: 'deals' } }, tab(other)]]);
  const windows = Object.assign(Object.create(StandaloneWindows.prototype), {
    context: host.context, center: {}, grid: {}, roles: new Set(['agentchat']), agentChat: host,
    review: { manager: { panels }, chatState: host.outputs.chatState },
  });
  const source = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
  const w = new JSDOM('<div id="agent-chat-out"></div>', { runScripts: 'outside-only' }).window;
  pages.push(w);
  let state = { agentChat: { runId: id, draft: 'Stale tab draft' }, unrelated: true };
  w.vscode = { getState: () => state, setState: s => { state = s; } };
  w.identity = { runId: id };
  w.eval("let chatOut = false, agentChat, view = 'diffs'; " + source.slice(source.indexOf('function renderChatOut('), source.indexOf("document.getElementById('agent-chat-back')")) + '; window.toggle = renderChatOut;');
  for (const draft of ['Edited in the window', '']) {
    windows.roles.add('agentchat');
    windows.broadcast();
    w.toggle(values.at(-1).chatOut);
    drafts.set(id, { runId: id, draft });
    windows.roles.clear();
    windows.broadcast();
    const m = values.at(-1);
    w.toggle(m.chatOut, m.returnedChat);
    assert.equal(state.agentChat.draft, draft);
    assert.equal(state.unrelated, true);
  }
  assert(!other.some(m => m.returnedChat));
}

(async () => {
  const first = await open('contacts');
  first.type('A saved draft'); await first.flush();
  assert.equal(drafts.get('contacts').draft, 'A saved draft');
  first.type('Late action'); first.send();
  first.type('Closing draft'); first.hide(); first.back();
  const late = [first.ready, ...first.pending];
  assert(late.some(m => m.message?.type === 'followUp'));
  let reject;
  host.channel.receive = () => new Promise((_resolve, fail) => { reject = fail; });
  const inFlight = panel.receive(late.find(m => m.message?.type === 'followUp'));
  const second = await open('deals');
  reject(new Error('Old page error'));
  await inFlight;
  assert.equal(notices.length, 0, 'the next agent never receives an earlier error');
  second.type('B saved draft'); await second.flush();
  await first.flush();
  assert.equal(drafts.get('deals').draft, 'B saved draft', 'an unloading page cannot replace another agent’s draft');
  assert.equal(actions.filter(([, type]) => type === 'followUp').length, 0, 'a delayed send cannot go to a different agent');
  assert.deepEqual(commands, [], 'an old page cannot close the new chat');
  second.send(); await second.flush();
  assert.deepEqual(actions.filter(([, type]) => type === 'followUp'), [['deals', 'followUp', 'B saved draft']]);
  const reopened = await open('contacts');
  assert.equal(reopened.prompt.value, 'A saved draft');
  for (const m of late) await panel.receive(m);
  assert.equal(drafts.get('contacts').draft, 'A saved draft', 'returning to an agent does not reactivate its previous page');
  assert.equal(actions.filter(([, type]) => type === 'followUp').length, 1);
  reopened.back(); await reopened.flush();
  assert.deepEqual(commands, ['overseer.windows.sendBack']);
  returnToTab();
  console.log('PASS popped-out chats keep delayed sends and drafts with their originating page');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pages.forEach(w => w.close()));
