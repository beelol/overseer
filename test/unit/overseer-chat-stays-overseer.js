// Overseer chat is always Overseer's: no message, saved state or start turns it into an agent's chat.
// Run: node test/unit/overseer-chat-stays-overseer.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

/** The Overseer chat page (media/dashboard.js) with its parts stubbed. */
function page(saved = {}) {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only' });
  const w = dom.window, posts = [];
  let state = { ...saved }, openFromGrid, composerOptions;
  w.requestAnimationFrame = fn => fn();
  w.acquireVsCodeApi = () => ({ getState: () => state, setState: next => { state = { ...next }; }, postMessage: message => posts.push(message) });
  w.OverseerUI = { el: (tag, cls, text) => { const e = w.document.createElement(tag); e.className = cls; if (text) e.textContent = text; return e; }, icon: () => w.document.createElement('span') };
  w.OverseerChat = class {
    constructor(host) { const actions = w.document.createElement('div'); actions.className = 'chat-actions'; host.append(actions); this.prompt = w.document.createElement('textarea'); host.append(this.prompt); }
    reset() {} state() { return {}; }
  };
  w.OverseerComposer = { create: (_host, options) => { composerOptions = options; return { open() {}, focus() {}, onState() {}, startWith() {}, notice() {} }; } };
  w.OverseerHome = { create: () => ({ current: {}, state() {} }) };
  w.OverseerAgentGrid = { create: (_host, options) => { openFromGrid = options.open; return { open() {}, close() {}, onState() {}, tracked: () => false }; } };
  w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media/dashboard.js'), 'utf8'));
  return { w, posts, saved: () => state, openFromGrid: id => openFromGrid(id), composerOptions: () => composerOptions,
    send: data => w.dispatchEvent(new w.MessageEvent('message', { data })), close: () => w.close() };
}

function savedAgentChatIsNotRestored() {
  const p = page({ selected: 'agent-a', mode: 'chat', primaryChatRunId: 'agent-a' });
  try {
    assert.strictEqual(p.w.__overseer.mode(), 'composer', 'an agent chat saved by an older session opens as Overseer chat');
    assert(!p.posts.some(m => m.type === 'select'), 'nothing asks the host to bring that agent back');
    assert.strictEqual(JSON.stringify(p.posts.find(m => m.type === 'ready').primaryState), JSON.stringify({ mode: 'composer', primaryChatRunId: null }));
    assert.strictEqual(p.saved().primaryChatRunId, undefined, 'the saved agent chat is dropped');
  } finally { p.close(); }
}

function noMessageTurnsItIntoAnAgentChat() {
  const p = page();
  try {
    p.send({ type: 'selected', runId: 'agent-a', primaryChat: true });
    p.send({ type: 'mode', mode: 'chat' });
    p.send({ type: 'state', selected: 'agent-b', state: { runs: [], attention: [] } });
    assert.strictEqual(p.w.__overseer.mode(), 'composer');
    assert.strictEqual(p.w.document.querySelector('.view-chat').hidden, true, 'no agent chat shows inside Overseer chat');
    assert.strictEqual(p.w.document.querySelector('.view-composer').hidden, false);
  } finally { p.close(); }
}

function pickingAnAgentAsksTheHost() {
  const p = page();
  try {
    p.posts.length = 0;
    p.openFromGrid('agent-a');
    assert.strictEqual(JSON.stringify(p.posts), JSON.stringify([{ type: 'select', runId: 'agent-a' }]), 'the host shows the agent in its own Agent view');
    assert.strictEqual(p.w.__overseer.mode(), 'composer');
    assert.strictEqual(p.composerOptions().onStarted, undefined, 'a started agent has no way to take over Overseer chat');
  } finally { p.close(); }
}

/** The host side: the page's messages and its saved state (command-center.js, primary-editor.js). */
async function hostNeverBindsAnAgent() {
  const load = Module._load;
  Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
  const { CommandCenter } = require('../../extension/src/command-center');
  const { PrimaryEditor } = require('../../extension/src/primary-editor');
  Module._load = load;

  const posts = [], picked = [], shownChats = [];
  const center = Object.assign(Object.create(CommandCenter.prototype), {
    context: { workspaceState: { update() {}, get: () => 'agent-a' }, subscriptions: [] }, mode: 'composer', identityReady: false,
    handlers: { select: async id => picked.push(id) }, panel: { webview: { postMessage: m => posts.push(m) } },
    showChat: async id => shownChats.push(id), attach() {},
  });
  const primary = center.primaryEditor = new PrimaryEditor(center);

  assert.strictEqual(typeof center.select, 'undefined', 'the host has no way to show an agent\'s chat in Overseer chat');
  await center.receive({ type: 'select', runId: 'agent-a', restore: true, primaryChat: true });
  assert.deepStrictEqual(picked, ['agent-a'], 'a pick from the page goes to the Agent view');
  assert.deepStrictEqual(shownChats, []);

  primary.requireOwned = () => {};
  await primary.resolveCustomEditor({ uri: 'fixture' }, center.panel);
  assert.strictEqual(center.primaryChatIntent, false, 'a saved agent chat is not read back');
  assert.strictEqual(center.mode, 'composer');

  primary.acceptReady({ primaryState: { mode: 'chat', primaryChatRunId: 'agent-a' } });
  assert.strictEqual(center.primaryChatIntent, false);
  assert.strictEqual(center.mode, 'composer');
  assert(!posts.some(m => m.type === 'selected'), 'the page is never told to show an agent');
}

(async () => {
  savedAgentChatIsNotRestored();
  noMessageTurnsItIntoAnAgentChat();
  pickingAnAgentAsksTheHost();
  await hostNeverBindsAnAgent();
  console.log('Overseer chat stays Overseer\'s: saved agent chats, host messages and started agents never replace it PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
