// AC-79: Talk's composer focus can never land after a later view (the Agent grid) took the keyboard.
// The renderer only focuses before `focusBy`; the host waits past `focusBy` before the next queued view.
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
let CommandCenter; try { ({ CommandCenter } = require('../../extension/src/command-center')); } finally { Module._load = load; }
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
(async () => {
  // Host: the deadline goes with the request, and an unanswered request is waited for past it.
  const sent = [], logs = [];
  const center = Object.assign(Object.create(CommandCenter.prototype), { handlers: { log: m => logs.push(m) }, panel: { webview: { postMessage: m => { sent.push(m); return Promise.resolve(true); } } } });
  let before = Date.now(), answered = center.askOverseer('', 60, 40);
  await new Promise(r => setTimeout(r, 5)); center.askOverseerSeen(); await answered;
  assert(sent[0].focusBy >= before + 60 && sent[0].focusBy <= Date.now() + 60, 'the request carries when its focus expires');
  before = Date.now(); await center.askOverseer('', 60, 40);
  const waited = Date.now() - before;
  assert(Date.now() > sent[1].focusBy, 'an unanswered request is released only after its focus expired');
  assert(waited >= 95, 'the wait covers the deadline and its grace: ' + waited);
  assert(logs.some(m => /slow/.test(m)), 'a slow composer is logged');

  // Dashboard: a request past its deadline turns to the composer without taking the keyboard.
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only' }), w = dom.window, calls = [];
  w.requestAnimationFrame = fn => fn();
  w.acquireVsCodeApi = () => ({ getState: () => ({}), setState() {}, postMessage() {} });
  w.OverseerUI = { el: (tag, cls, text) => { const e = w.document.createElement(tag); e.className = cls; if (text) e.textContent = text; return e; }, icon: () => w.document.createElement('span') };
  w.OverseerChat = class { constructor(host) { const actions = w.document.createElement('div'); actions.className = 'chat-actions'; host.append(actions); this.prompt = w.document.createElement('textarea'); host.append(this.prompt); } reset() {} state() { return {}; } };
  w.OverseerComposer = { create: () => ({ open() {}, focus() {}, onState() {}, askOverseer: (text, options) => calls.push(options) }) };
  w.OverseerHome = { create: () => ({ current: {}, state() {} }) };
  w.OverseerAgentGrid = w.OverseerGrid = { create: () => ({ open() {}, close() {}, onState() {}, tracked: () => false }) };
  try {
    w.eval(media('dashboard.js'));
    const send = data => w.dispatchEvent(new w.MessageEvent('message', { data }));
    send({ type: 'askOverseer', text: '', focusBy: Date.now() + 10000 });
    send({ type: 'askOverseer', text: '', focusBy: Date.now() - 1 });
    send({ type: 'askOverseer', text: '' });
    assert.deepEqual(calls, [{ focus: true }, { focus: false }, { focus: true }], 'only an expired request leaves the keyboard alone');
    assert.equal(w.__overseer.mode(), 'composer');
  } finally { w.close(); }

  // Composer: focus:false sets the target and text but leaves the keyboard where it is.
  const cdom = new JSDOM('<body><section id="host"></section><input id="other"></body>', { runScripts: 'outside-only' }), cw = cdom.window;
  cw.requestAnimationFrame = () => {}; cw.document.hasFocus = () => true;
  try {
    for (const name of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js']) cw.eval(media(name));
    cw.OverseerPromptTools = { create: () => ({ refresh() {}, take() { return { prompt: '' }; } }) };
    cw.eval(media('composer.js'));
    const api = cw.OverseerComposer.create(cw.document.querySelector('#host'), { post() {} }), task = cw.document.querySelector('#task'), other = cw.document.querySelector('#other');
    other.focus(); api.askOverseer('late words', { focus: false });
    assert.equal(cw.document.activeElement, other, 'a late Talk keeps the later view\'s keyboard');
    assert.equal(task.value, 'late words');
    api.askOverseer('');
    assert.equal(cw.document.activeElement, task, 'an on-time Talk takes the keyboard');
  } finally { cw.close(); }
  console.log('Talk\'s late composer focus never steals a later view (AC-79) PASS');
})().catch(error => { console.error(error); process.exit(1); });
