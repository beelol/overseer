// The rule: Enter steers, Ctrl+Enter queues, as the pages
// render it (no VS Code, no daemon):
//   - an agent's chat while it works: Enter steers (into the running turn), Ctrl+Enter and ⌘Enter
//     queue (for when the turn ends), ⌥Enter stops and sends; idle, Enter is a follow-up;
//   - the Send button and reply box name all three, and say so when the agent cannot take a
//     message mid-turn;
//   - a steered message shows in the conversation at once; one the agent could not take shows in
//     the queue with why;
//   - the host sends steer to run.steer, queue to run.queue, stop-and-send to run.redirect;
//   - Overseer's own box: Enter adds to its answer while it answers, Ctrl+Enter waits.
const assert = require('assert'), fs = require('fs'), path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

function page(scripts, body) {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of scripts) w.eval(media(name));
  return w;
}
const CHAT = ['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'chat.js'];

// ---------- The keys and the words.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const Chat = w.OverseerChat;
    const key = mods => Chat.sendHow({ altKey: false, ctrlKey: false, metaKey: false, ...mods });
    assert.equal(key({}), 'steer', 'Enter steers');
    assert.equal(key({ ctrlKey: true }), 'queue', 'Ctrl+Enter queues');
    assert.equal(key({ metaKey: true }), 'queue', '⌘Enter queues (Mac)');
    assert.equal(key({ altKey: true }), 'interrupt', '⌥Enter stops and sends');
    assert.equal(key({ altKey: true, ctrlKey: true }), 'interrupt');

    const native = Chat.busyWords(true, true), queued = Chat.busyWords(false, true), pc = Chat.busyWords(true, false);
    assert.equal(native.label, 'Steer message');
    assert.match(native.title, /Steer it now, without stopping it \(Enter\)/);
    assert.match(native.title, /after this turn \(⌃Enter or ⌘Enter\)/);
    assert.match(native.title, /stop and send now \(⌥Enter\)/);
    assert.match(native.placeholder, /⏎.*⌘⏎.*⌥⏎/);
    assert.match(pc.title, /after this turn \(Ctrl\+Enter\)/, 'Ctrl+Enter is named off a Mac');
    assert.equal(queued.label, 'Queue message');
    assert.match(queued.title, /this agent can't take messages mid-turn/);
    assert.match(queued.title, /⌥Enter/);
    assert.match(queued.placeholder, /can't take messages mid-turn/);

    assert.equal(Chat.steers({ run: { harness: 'claude', capabilities: { steer: 'supported (a stream-json user message, folded into the running turn)' } } }), true);
    assert.equal(Chat.steers({ run: { harness: 'claude', capabilities: { steer: 'unsupported (this Claude Code version is not checked for messages mid-turn): queued for after the turn' } } }), false);
    assert.equal(Chat.steers({ run: { harness: 'codex', capabilities: { steer: "unsupported (this agent can't take messages mid-turn): queued for after the turn" } } }), false);
    assert.equal(Chat.steers({ run: { harness: 'codex-app', capabilities: {} } }), true, 'a run from before the capability: Codex app-server steers');
    assert.equal(Chat.steers({ run: { harness: 'opencode', capabilities: {} } }), false);
    console.log('PASS keys: Enter steers, Ctrl+Enter and ⌘Enter queue, ⌥Enter stops and sends; the words name all three');
  } finally { w.close(); }
}

// ---------- An agent's chat while it works, and idle.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const posted = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posted.push(m), mode: 'panel' });
    const send = w.document.getElementById('send');
    const run = { id: 'r-1', title: 'busy agent', status: 'running', harness: 'claude', capabilities: { steer: 'supported (a stream-json user message, folded into the running turn)' } };
    const busy = { run, active: true, interruptSupported: true, trusted: true, followUpSupported: true, prompt: 'work' };
    chat.setRun(busy);
    assert.match(chat.prompt.placeholder, /Steer it now/, 'the reply box says what Enter does');
    const type = (text, mods = {}) => {
      chat.prompt.value = text; chat.prompt.dispatchEvent(new w.Event('input'));
      chat.prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...mods }));
      return posted.filter(m => m.type !== 'runMode').pop();
    };
    chat.prompt.value = 'x'; chat.prompt.dispatchEvent(new w.Event('input'));
    assert.equal(send.getAttribute('aria-label'), 'Steer message');
    assert.match(send.title, /Steer it now/);
    assert.match(send.title, /⌥Enter/);
    let m = type('use the new name');
    assert.equal(m.type, 'steer'); assert.equal(m.how, 'steer'); assert.equal(m.text, 'use the new name');
    assert.equal(chat.prompt.value, '', 'the box clears');
    assert.equal(type('after this', { ctrlKey: true }).how, 'queue', 'Ctrl+Enter queues');
    assert.equal(type('after this too', { metaKey: true }).how, 'queue', '⌘Enter queues');
    assert.equal(type('stop and do this', { altKey: true }).how, 'interrupt', '⌥Enter stops and sends');
    const before = posted.length;
    chat.prompt.value = 'two lines'; chat.prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(posted.length, before, 'Shift+Enter is a new line');
    // The button: a plain click steers, with Ctrl queues, with ⌥ stops and sends.
    const click = mods => { chat.prompt.value = 'clicked'; chat.prompt.dispatchEvent(new w.Event('input')); send.dispatchEvent(new w.MouseEvent('click', { bubbles: true, ...mods })); return posted.pop(); };
    assert.equal(click({}).how, 'steer');
    assert.equal(click({ ctrlKey: true }).how, 'queue');
    assert.equal(click({ altKey: true }).how, 'interrupt');

    // An agent that cannot take messages mid-turn: Enter still sends (the daemon queues it), and
    // the words say it waits for the turn's end.
    chat.setRun({ ...busy, run: { ...run, harness: 'codex', capabilities: { steer: "unsupported (this agent can't take messages mid-turn): queued for after the turn" } } });
    chat.prompt.value = 'x'; chat.prompt.dispatchEvent(new w.Event('input'));
    assert.equal(send.getAttribute('aria-label'), 'Queue message');
    assert.match(send.title, /can't take messages mid-turn/);
    chat.prompt.value = ''; chat.prompt.dispatchEvent(new w.Event('input'));
    assert.match(chat.prompt.placeholder, /can't take messages mid-turn/);

    // The queue shows a steer that had to wait, and why.
    chat.setRun({ ...busy, queued: { messages: [{ id: 7, text: 'after this', why: "this agent can't take messages mid-turn" }, { id: 8, text: 'plain queued' }] } });
    const rows = [...w.document.querySelectorAll('#queued .queued-row')];
    assert.equal(rows.length, 2);
    assert.match(rows[0].textContent, /Queued · will be sent after this turn/);
    assert.equal(rows[0].querySelector('.muted').title, "Will be sent after this turn: this agent can't take messages mid-turn");
    assert.match(rows[1].textContent, /^Queued2\. plain queued/);

    // A changing queue preserves the same focused message even if its row number changes.
    const messages = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, text: 'Direction ' + (i + 1) }));
    const queue = () => w.document.querySelector('#queued .queued-items');
    chat.setRun({ ...busy, queued: { paused: true, messages } });
    queue().scrollTop = 64;
    queue().querySelector('button[data-queue-id="5"]').focus();
    chat.setRun({ ...busy, queued: { paused: true, messages: messages.slice(1) } });
    assert.equal(queue().scrollTop, 64);
    assert.equal(w.document.activeElement.dataset.queueId, '5');
    w.document.activeElement.click();
    assert.deepEqual(posted.pop(), { type: 'steer', how: 'cancel', id: 5 });
    const remaining = messages.filter(message => message.id !== 5);
    chat.setRun({ ...busy, queued: { paused: true, messages: remaining } });
    assert.equal(w.document.activeElement, queue(), 'removing the focused row does not focus a different Remove button');
    chat.setRun({ ...busy, run: { ...run, id: 'r-2' }, queued: { paused: true, messages: remaining } });
    assert.equal(queue().scrollTop, 0, 'a new agent opens its own queue at the top');

    // Idle: Enter is a normal follow-up.
    chat.setRun({ ...busy, run: { ...run, status: 'completed' }, active: false });
    m = type('and now this');
    assert.equal(m.type, 'followUp'); assert.equal(m.text, 'and now this');
    console.log('PASS agent chat: steer, queue, stop and send while it works; a follow-up when idle; the queue says why');
  } finally { w.close(); }
}

// ---------- The conversation: a steered message at once; a steer that waits says so.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const conv = new w.OverseerConversation(w.document.createElement('div'), { post: () => {} });
    const ev = (seq, kind, payload, source = 'owner') => ({ seq, run_id: 'r-1', kind, source, payload, ts_ms: Date.now() });
    conv.setRun({ run: { id: 'r-1', harness: 'claude', status: 'running' }, trusted: true });
    conv.add(ev(1, 'turn_started', { turn: { n: 1, prompt: 'original work' } }));
    conv.add(ev(2, 'steered', { text: 'use the new name', id: 'u-1', harness: 'claude', native: true }));
    const bubble = conv.root.querySelector('.msg.user.steered');
    assert.ok(bubble, 'the steered words show in the conversation');
    assert.equal(bubble.querySelector('.text').textContent, 'use the new name');
    assert.match(bubble.textContent, /without stopping/);
    assert.equal(conv.root.querySelectorAll('section.turn').length, 1, 'in the turn it joined, not a new one');
    conv.add(ev(3, 'queued', { text: 'after this', detail: { steer_fallback: "this agent can't take messages mid-turn" } }));
    const line = conv.root.querySelector('[data-steer-fallback]');
    assert.ok(line);
    assert.equal(line.textContent, "Will be sent after this turn (this agent can't take messages mid-turn): after this");
    console.log('PASS conversation: a steered message shows at once; a waiting one says why');
  } finally { w.close(); }
}

// ---------- The host: each way to send reaches its daemon method.
(async () => {
  const original = Module._load;
  const vscode = { workspace: { isTrusted: true } };
  Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : original.call(this, name, ...rest); };
  const { Steering, handleRunMessage } = require('../../extension/src/run-actions');
  Module._load = original;
  const client = new EventEmitter(); const calls = [];
  client.request = async (method, params) => { calls.push({ method, params }); return method === 'run.queued' ? { paused: false, queued: [] } : { delivery: 'steered' }; };
  const model = { run: () => undefined, emitter: { fire() {} }, scheduleRefresh() {} };
  const env = { client, model, steering: new Steering(client, model) };
  await handleRunMessage(env, 'a', { type: 'steer', text: 'now', how: 'steer', options: { effort: 'high' } }, () => {});
  await handleRunMessage(env, 'a', { type: 'steer', text: 'later', how: 'queue' }, () => {});
  await handleRunMessage(env, 'a', { type: 'steer', text: 'instead', how: 'interrupt' }, () => {});
  const sent = calls.filter(c => c.method !== 'run.queued').map(c => [c.method, c.params.text]);
  assert.deepStrictEqual(sent, [['run.steer', 'now'], ['run.queue', 'later'], ['run.redirect', 'instead']]);
  assert.deepStrictEqual(calls.find(c => c.method === 'run.steer').params.options, { effort: 'high' });
  const before = calls.filter(c => c.method === 'run.queued').length;
  client.emit('event', { kind: 'steered', run_id: 'a' });
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c.method === 'run.queued').length, before + 1, 'a steer refreshes the queue view');
  console.log('PASS host: steer to run.steer, queue to run.queue, stop and send to run.redirect');
})().catch(e => { console.error(e); process.exitCode = 1; });

// ---------- Overseer's own box.
{
  const w = page(['ui.js', 'plain-words.js', 'home.js'], '<main id="host"><div class="composer big" data-target="overseer"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div><div class="composer-foot"></div></main>');
  try {
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post: () => {}, getState: () => ({ runs: [], attention: [] }) });
    const task = w.document.getElementById('task'), start = w.document.getElementById('start');
    const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [], messages: [] };
    home.session({ ...base, run_status: 'running' });
    assert.match(task.placeholder, /Overseer is answering · ⏎ adds this to its answer/, 'while Overseer answers, the box says what Enter does');
    assert.match(start.title, /Add to Overseer's answer now \(Enter\)/);
    assert.match(start.title, /after it finishes/);
    home.session({ ...base, run_status: 'completed' });
    assert.equal(task.placeholder, 'Tell Overseer what to do, or ask what is going on', 'and stops saying it once the answer is done');
    console.log('PASS Overseer\'s box: the words while it answers');
  } finally {
    // Let the pending visibility observer read the document before JSDOM tears it down.
    setImmediate(() => w.close());
  }
}
{
  // The composer posts how: Enter steers, Ctrl+Enter / ⌘Enter queue.
  const src = media('composer.js');
  assert.match(src, /const how = e => \(e && \(e\.ctrlKey \|\| e\.metaKey\) \? 'queue' : 'steer'\);/);
  assert.match(src, /post\(\{ type: 'overseerSend', text, .*how: sendHow \}\)/);
  const host = fs.readFileSync(path.resolve(__dirname, '../../extension/src/command-center.js'), 'utf8');
  assert.match(host, /m\.how === 'queue' \? \{\} : \{ steer: true \}/, 'the host asks the daemon to steer unless Ctrl+Enter');
  const own = fs.readFileSync(path.resolve(__dirname, '../../extension/src/overseer-chat.js'), 'utf8');
  assert.match(own, /\(message\.how \|\| 'steer'\) === 'steer'/, "Overseer's chat window steers on Enter too");
  console.log('PASS Overseer\'s composer: Enter steers, Ctrl+Enter queues');
}
