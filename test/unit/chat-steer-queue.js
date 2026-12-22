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

// The embedded Agent view restores its initial draft even if the history arrives late.
{
  const w = page([...CHAT, 'agent-chat.js'], '<main id="root"></main>');
  try {
    const run = { id: 'contacts', harness: 'claude', status: 'running' };
    let state = { agentChat: { runId: run.id, draft: 'Add sorting' } };
    const posted = [];
    const view = w.OverseerAgentChat.create(w.document.querySelector('#root'), { runId: run.id,
      vscode: { getState: () => state, setState: next => { state = next; }, postMessage: m => posted.push(m) } });
    view.receive({ type: 'run', run, active: true, interruptSupported: true, trusted: true, followUpSupported: true });
    const prompt = w.document.querySelector('#prompt');
    assert.equal(prompt.value, 'Add sorting');
    prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
    assert.equal(posted.filter(m => m.message?.type === 'steer').length, 1);
    view.receive({ type: 'history', root: run.id, events: [] });
    assert.equal(prompt.value, '', 'late history cannot resubmit a saved draft');
    prompt.value = 'Filter by status';
    prompt.dispatchEvent(new w.Event('input'));
    prompt.setSelectionRange(2, 5);
    view.receive({ type: 'history', root: run.id, events: [] });
    assert.equal(prompt.value, 'Filter by status');
    assert.deepEqual([prompt.selectionStart, prompt.selectionEnd], [2, 5]);
    prompt.value = '';
    prompt.dispatchEvent(new w.Event('input'));
    view.receive({ type: 'history', root: run.id, events: [] });
    assert.equal(prompt.value, '', 'reconnecting cannot put a cleared draft back');
    assert.equal(state.agentChat.draft, '');
    console.log('PASS an agent draft returns once at startup and survives late history and reconnects');
  } finally { w.close(); }
}

// A reply typed for a permission or question must not become a new instruction after reload.
for (const request of [
  { attention: { kind: 'permission', request_id: 'edit', tool: 'Write' } },
  { pending_requests: [{ family: 'questions', lifecycle: 'pending', key: 'format', revision: 1 }] },
]) {
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const posts = [];
    const run = { id: 'contacts', harness: 'opencode-serve', profile_id: 'local-ollama' };
    const options = { mode: 'panel', post: m => posts.push(m) };
    const show = (restored, current) => {
      const chat = new w.OverseerChat(w.document.querySelector('main'), { ...options, restored });
      chat.setRun({ run: { ...run, status: 'waiting_for_user', ...current }, trusted: true, followUpSupported: true });
      return chat;
    };
    const original = show(undefined, request);
    original.prompt.value = 'Use a different file';
    original.prompt.dispatchEvent(new w.Event('input'));
    const saved = JSON.parse(JSON.stringify(original.state()));
    const closed = show(saved, {});
    closed.prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
    assert.equal(posts.filter(m => m.type === 'followUp').length, 0);
    assert.equal(closed.prompt.value, original.prompt.value);
    assert.equal(closed.repurpose.textContent, 'Use as message');
    closed.repurpose.click();
    assert.equal(closed.sendBtn.disabled, false);
    assert.equal(show(saved, request).sendBtn.disabled, false, 'same request can still take its reply');
  } finally { w.close(); }
}
console.log('PASS drafts keep their permission or question across reload');

// A page can close after sending, before knowing whether a turn was accepted.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    let saved, submitted;
    const posts = [];
    const open = (restored, run) => {
      const chat = new w.OverseerChat(w.document.querySelector('main'), {
        mode: 'panel', restored,
        post(m) {
          if (['permission', 'steer', 'followUp'].includes(m.type)) { submitted = saved; posts.push(m); }
        },
        onState: () => { saved = JSON.parse(JSON.stringify(chat.state())); },
      });
      chat.setRun({ run, trusted: true, followUpSupported: true });
      return chat;
    };
    const type = (chat, text) => {
      chat.prompt.value = text;
      chat.prompt.dispatchEvent(new w.Event('input'));
    };
    const run = { id: 'contacts', harness: 'opencode-serve', profile_id: 'local-ollama', status: 'completed' };
    const sent = open(undefined, run);
    type(sent, 'Sort contacts');
    sent.tools.state.images = [{ name: 'private.png', url: 'data:image/png;base64,PRIVATE_BYTES', mime: 'image/png' }];
    sent.send('steer');
    assert.equal(saved.recovery?.[0]?.text, 'Sort contacts', 'the cleared field must still have a recoverable text copy');
    assert.equal(submitted.draft, '');
    assert.equal(submitted.recovery[0].text, 'Sort contacts', 'the backup precedes dispatch');
    assert.doesNotMatch(JSON.stringify(submitted), /PRIVATE_BYTES|private.png/);
    const interrupted = submitted;
    type(sent, 'Next question');
    sent.prompt.setSelectionRange(1, 4, 'backward');
    sent.sendResult({ runId: run.id, sendId: posts[0].sendId, ok: true });
    assert(!saved.recovery, 'a known receipt removes the backup');
    assert.equal(sent.prompt.value, 'Next question');
    assert.equal(sent.prompt.selectionDirection, 'backward');
    assert.equal(open(interrupted, { ...run, id: 'other' }).restoreBtn.hidden, true);
    const reopened = open({ ...interrupted, draft: 'Newer draft' }, { ...run, profile_id: 'another' });
    assert.equal(reopened.prompt.value, 'Newer draft');
    assert(reopened.restoreBtn.disabled);
    type(reopened, '');
    assert.match(reopened.restoreBtn.textContent, /unconfirmed/i);
    reopened.restoreBtn.click();
    assert.equal(reopened.prompt.value, 'Sort contacts');
    assert.equal(reopened.tools.state.images.length, 0);
    assert(!reopened.draftGuard.hidden, 'changing accounts requires a separate decision');
    assert.equal(posts.length, 1, 'recovery cannot resend a message');
    const permission = open(undefined, { ...run, attention: { kind: 'permission', request_id: 'write' } });
    type(permission, 'Use another file');
    permission.send('steer');
    const closed = open(submitted, run);
    closed.restoreBtn.click();
    assert.equal(closed.repurpose.textContent, 'Use as message');
    assert.equal(posts.length, 2, 'a closed permission cannot become a follow-up');
    console.log('PASS uncertain agent delivery restores text only, on request, without replacing work or sending');
  } finally { w.close(); }
}

// A delayed file match belongs only to the query that requested it.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const posted = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posted.push(m), mode: 'panel' });
    chat.setRun({ run: { id: 'contacts', harness: 'claude', status: 'completed' }, workspace: { id: 'contacts' }, trusted: true, followUpSupported: true });
    const type = text => { chat.prompt.value = text; chat.prompt.dispatchEvent(new w.Event('input')); return posted.at(-1).seq; };
    const key = opts => {
      const event = new w.KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...opts });
      chat.prompt.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const pop = w.document.querySelector('.mention-pop');
    const first = type('Edit @le');
    chat.mentionFiles({ seq: first, files: ['leads.js'] });
    assert.equal(pop.hidden, false);
    assert.equal(key({ isComposing: true }), false, 'an IME confirmation cannot insert a file');
    assert.equal(chat.prompt.value, 'Edit @le');
    assert.equal(key({ shiftKey: true }), false, 'Shift+Enter inserts a line');
    const next = type('Edit @ledger');
    assert.equal(pop.hidden, true, 'a changed query hides the previous results');
    chat.mentionFiles({ seq: first, files: ['leads.js'] });
    assert.equal(pop.hidden, true);
    chat.mentionFiles({ seq: next, files: ['ledger.js'] });
    assert.equal(key({}), true);
    assert.equal(chat.prompt.value, 'Edit @ledger.js ');
    const pending = type('Check @le');
    chat.send('steer');
    chat.mentionFiles({ seq: pending, files: ['leads.js'] });
    assert.equal(pop.hidden, true, 'a query finishing after send cannot intercept the next Enter');
    assert.equal(chat.prompt.value, '');
    console.log('PASS file matches respect input composition and expire on later edits and sends');
  } finally { w.close(); }
}

// The runtime alias stays available for inspection without hiding the chosen model.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post() {}, mode: 'panel' });
    const model = 'ollama/overseer/small:32k-fixture';
    const run = { id: 'notes', profile_id: 'local-ollama', harness: 'opencode-serve', status: 'completed', model };
    const modelCatalog = { local: true, models: [{ id: 'ollama/small', label: 'Small', aliases: [model] }] };
    chat.setRun({ run, modelCatalog, trusted: true, followUpSupported: true });
    const item = [...chat.metaEl.children].find(e => e.textContent === 'Small');
    assert(item?.title.includes(model), 'show the model name with the runtime alias in its tooltip');
    chat.setRun({ run: { ...run, model: 'unlisted' }, modelCatalog, trusted: true, followUpSupported: true });
    assert(chat.metaEl.textContent.includes('unlisted'));
  } finally { w.close(); }
}

// A live account change cannot send an unsent local draft to the new account.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const posts = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posts.push(m), mode: 'panel' });
    const open = (id, profile) => chat.setRun({ trusted: true, followUpSupported: true,
      run: { id, profile_id: profile, harness: profile === 'local-ollama' ? 'opencode-serve' : 'claude', status: 'completed' } });
    open('notes', 'local-ollama');
    chat.prompt.value = 'Keep these test notes local';
    chat.prompt.dispatchEvent(new w.Event('input'));
    open('other', 'fixture');
    open('notes', 'fixture');
    const count = posts.length;
    chat.send('steer');
    assert.equal(posts.length, count);
    assert.equal(chat.prompt.value, 'Keep these test notes local');
    assert.match(chat.sendBtn.title, /account changed/i);
    chat.repurpose.click();
    assert.equal(posts.length, count, 'reassigning a draft never sends it');
    chat.send('steer');
    assert.equal(posts.at(-1).options.expected_route.account, 'fixture');
    console.log('PASS changing agent accounts preserves local draft and requires a separate decision');
  } finally { w.close(); }
}

// A permission arriving mid-edit must not silently reinterpret Enter as a denial.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const posts = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posts.push(m), mode: 'panel' });
    const run = { id: 'contacts', harness: 'claude', status: 'running' };
    const busy = { run, active: true, trusted: true, interruptSupported: true, followUpSupported: true };
    const ask = id => chat.setRun({ ...busy, run: { ...run, status: 'waiting_for_user',
      attention: { kind: 'permission', request_id: id, tool: 'Write' } } });
    const edit = text => { chat.prompt.value = text; chat.prompt.dispatchEvent(new w.Event('input')); };
    const enter = () => chat.prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    chat.setRun(busy);
    chat.prompt.focus();
    edit('Also filter contacts');
    chat.prompt.setSelectionRange(3, 6);
    ask('permission-one');
    assert.match(chat.draftHint.textContent, /Your draft stays here/);
    const before = posts.length;
    enter();
    assert.equal(posts.length, before, 'an unrelated draft must not deny permission');
    assert.equal(chat.prompt.value, 'Also filter contacts');
    assert.equal(w.document.activeElement, chat.prompt);
    assert.deepEqual([chat.prompt.selectionStart, chat.prompt.selectionEnd], [3, 6]);
    assert.match(chat.sendBtn.title, /permission/i);
    const allow = chat.permBar.querySelector('button');
    allow.focus();
    ask('permission-one');
    assert.equal(w.document.activeElement, allow, 'a refresh keeps focus on the same permission button');
    chat.prompt.focus();
    chat.setRun({ ...busy, run: { ...run, id: 'other' } });
    ask('permission-one');
    chat.sendBtn.click();
    assert.equal(posts.filter(m => m.type === 'permission').length, 0, 'switching back preserves draft intent');
    chat.setRun(busy);
    enter();
    assert.equal(posts.at(-1).text, 'Also filter contacts');
    assert.equal(posts.at(-1).type, 'steer');
    ask('permission-two');
    edit('Write the report elsewhere');
    ask('permission-three');
    enter();
    assert.equal(chat.prompt.value, 'Write the report elsewhere', 'a note is bound to its original permission');
    edit('');
    edit('Use the new directory');
    enter();
    assert.equal(posts.at(-1).request_id, 'permission-three');
    assert.equal(posts.at(-1).message, 'Use the new directory');
    console.log('PASS permissions do not capture drafts or Enter, even across agents or request changes');
  } finally { w.close(); }
}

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
    const attachment = { mime: 'image/png', name: 'board.png', url: 'data:image/png;base64,YQ==', bytes: 1 };
    chat.tools.state.images.push(attachment);
    chat.tools.refresh();
    assert.equal(send.dataset.mode, 'send', 'attaching an image must never leave Stop under the pointer');
    send.click();
    const imageMessage = posted.pop();
    assert.equal(imageMessage.type, 'steer');
    assert.equal(imageMessage.options.images[0].name, attachment.name);
    assert.equal(imageMessage.text, '[Attached image]');
    assert.equal(send.dataset.mode, 'stop');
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

    chat.tools.setModel('haiku');
    chat.tools.setEffort('low');
    chat.prompt.value = 'keep working';
    chat.prompt.dispatchEvent(new w.Event('input'));
    assert.equal(send.getAttribute('aria-label'), 'Queue message', 'a new model needs a new turn');
    assert.match(send.title, /with these settings after this turn/);

    // An agent that cannot take messages mid-turn: Enter still sends (the daemon queues it), and
    // the words say it waits for the turn's end.
    chat.setRun({ ...busy, run: { ...run, harness: 'codex', capabilities: { steer: "unsupported (this agent can't take messages mid-turn): queued for after the turn" } } });
    assert.equal(chat.prompt.value, 'keep working');
    assert.equal(chat.tools.state.model, undefined, 'a different harness must not inherit the first model');
    assert.equal(chat.tools.state.effort, undefined);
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

    // A growing queue must not interrupt an in-progress edit.
    chat.prompt.focus();
    chat.prompt.value = 'keep typing';
    chat.prompt.dispatchEvent(new w.Event('input'));
    chat.prompt.setSelectionRange(2, 5);
    const backlog = [];
    for (let id = 1; id <= 40; id++) {
      backlog.push({ id, text: 'Direction ' + id });
      chat.setRun({ ...busy, queued: { messages: backlog.slice() } });
      assert.equal(w.document.activeElement, chat.prompt);
      assert.equal(chat.prompt.value, 'keep typing');
      assert.deepEqual([chat.prompt.selectionStart, chat.prompt.selectionEnd], [2, 5]);
    }
    assert.equal(w.document.querySelectorAll('#queued .queued-row').length, backlog.length);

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

    // Switching back to a busy chat keeps the original edit and selection.
    chat.setRun({ ...busy, queued: { paused: true, messages: remaining } });
    assert.equal(chat.prompt.value, 'keep typing');
    assert.deepEqual([chat.prompt.selectionStart, chat.prompt.selectionEnd], [2, 5]);
    assert.match(send.title, /paused queue/);
    assert.equal(send.getAttribute('aria-label'), 'Queue message');
    chat.setRun({ ...busy, run: { ...run, status: 'interrupted' }, active: false, queued: { paused: true, messages: remaining } });
    assert.match(send.title, /paused queue/, 'an idle agent with a paused backlog also queues');
    chat.setRun({ ...busy, run: { ...run, status: 'waiting_for_connection' } });
    assert.equal(send.getAttribute('aria-label'), 'Queue message', 'offline agents cannot be steered live');
    assert.match(send.title, /when it continues/);
    chat.setRun({ ...busy, run: { ...run, status: 'waiting_for_user', pending_requests: [{ family: 'questions', lifecycle: 'pending' }] } });
    assert.equal(send.getAttribute('aria-label'), 'Answer question');
    assert.match(chat.prompt.placeholder, /Answer its question/);

    // Idle: Enter is a normal follow-up.
    chat.setRun({ ...busy, run: { ...run, status: 'completed' }, active: false });
    m = type('and now this');
    assert.equal(m.type, 'followUp'); assert.equal(m.text, 'and now this');
    console.log('PASS agent chat: steer, queue, stop and send while it works; a follow-up when idle; the queue says why');
  } finally { w.close(); }
}

// A queued edit has its own editor and is never submitted as a new prompt.
{
  const w = page(CHAT, '<main id="root"></main>');
  try {
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.dispatchEvent(new w.Event('close')); };
    const posts = [];
    const target = w.document.getElementById('root');
    const queue = { paused: true, messages: [
      { id: 6, source: 'owner', text: 'First line\nSecond line' },
      { id: 9, source: 'overseer', text: 'Automated reminder' },
    ] };
    w.OverseerChat.renderQueue(target, queue, message => posts.push(message));
    const edits = target.querySelectorAll('[data-queue-action="edit"]');
    assert.equal(edits.length, 1, 'only owner messages can be edited');
    edits[0].click();
    const box = w.document.querySelector('dialog textarea');
    const save = w.document.querySelector('dialog button.primary');
    assert.equal(box.value, queue.messages[0].text);
    box.value = 'Keep both lines\nand this one';
    box.dispatchEvent(new w.Event('input'));
    save.click();
    const edit = posts.at(-1);
    assert.equal(edit.id, 6);
    assert.equal(edit.type, 'queueEdit');
    assert.equal(edit.original, queue.messages[0].text);
    assert.equal(edit.text, box.value);
    w.OverseerUI.queueEditResult({ editId: edit.editId, ok: false, message: 'This message left the queue.' });
    assert.ok(box.isConnected);
    assert.equal(box.value, edit.text);
    assert.match(w.document.querySelector('dialog').textContent, /left the queue/);
    w.OverseerUI.queueEditResult({ editId: edit.editId, ok: true });
    assert.ok(!box.isConnected);
    console.log('PASS a stale edit keeps the text for recovery and never submits a second message');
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
  await handleRunMessage(env, 'a', { type: 'steer', text: 'later', how: 'queue', options: { model: 'haiku', effort: 'low' } }, () => {});
  await handleRunMessage(env, 'a', { type: 'steer', text: 'instead', how: 'interrupt', options: { model: '', effort: '' } }, () => {});
  const sent = calls.filter(c => c.method !== 'run.queued').map(c => [c.method, c.params.text]);
  assert.deepStrictEqual(sent, [['run.steer', 'now'], ['run.queue', 'later'], ['run.redirect', 'instead']]);
  assert.deepStrictEqual(calls.find(c => c.method === 'run.steer').params.options, { effort: 'high' });
  assert.deepStrictEqual(calls.find(c => c.method === 'run.queue').params.options, { model: 'haiku', effort: 'low' });
  assert.deepStrictEqual(calls.find(c => c.method === 'run.redirect').params.options, { model: '', effort: '' });
  const before = calls.filter(c => c.method === 'run.queued').length;
  client.emit('event', { kind: 'steered', run_id: 'a' });
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c.method === 'run.queued').length, before + 1, 'a steer refreshes the queue view');
  // The state event handler already coalesces changes into one read for all visible agents.
  const events = new EventEmitter();
  const { changesState } = require('../../extension/src/state-events');
  const ids = ['editing', 'waiting', 'working'];
  let redundant = 0, redraws = 0;
  events.request = async () => { redundant++; return { queued: [] }; };
  const active = new Steering(events, { run: id => ids.includes(id) && { queue: { paused: false, messages: [] } }, emitter: { fire: () => redraws++ } });
  for (let i = 0; i < 120; i++) {
    const event = { kind: ['queued', 'queue_changed', 'steered', 'turn_started', 'redirect'][i % 5], run_id: ids[i % ids.length] };
    assert.ok(changesState(event), 'the regular state refresh covers this event');
    events.emit('event', event);
  }
  await new Promise(r => setImmediate(r));
  assert.equal(redundant, 0, 'no individual queue reads for agents already in state');
  assert.equal(redraws, 0, 'no extra redraws during a burst from other agents');
  assert.equal(active.queued('editing'), undefined);
  const w = page(CHAT, '<main id="root"></main>');
  try {
    const posted = [], results = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posted.push(m), mode: 'dashboard' });
    const open = (id, active = false) => chat.setRun({ run: { id, title: id, harness: 'claude', status: active ? 'running' : 'completed' }, active, interruptSupported: true, trusted: true, followUpSupported: true });
    const enter = text => { chat.prompt.value = text; chat.prompt.dispatchEvent(new w.Event('input')); };
    const send = () => { chat.send('steer'); return posted.pop(); };
    const reply = m => { results.push(m); chat.sendResult(m); };
    const reject = async m => {
      client.request = async method => { if (method === 'run.queued') return { queued: [] }; throw new Error('held'); };
      await assert.rejects(handleRunMessage(env, 'a', m, reply), /held/);
    };
    open('a');
    enter('Review @contacts.js');
    chat.tools.state.mentions.add('contacts.js');
    const image = { name: 'example.png', mime: 'image/png', url: 'data:image/png;base64,YQ==', bytes: 1 };
    chat.tools.state.images.push(image);
    let completeRead;
    w.FileReader = class {
      readAsDataURL() { completeRead = () => { this.result = image.url; this.onload(); }; }
    };
    const paste = new w.Event('paste', { cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { files: [new w.File(['a'], 'delayed.png', { type: image.mime })] } });
    chat.prompt.dispatchEvent(paste);
    chat.tools.setModel('example-model');
    open('b');
    completeRead();
    chat.chatModel({ runId: 'a', model: 'late-model' });
    assert.equal(chat.tools.state.images.length, 0, 'another agent cannot receive this image');
    assert.equal(chat.tools.state.mentions.size, 0);
    assert.ok(!chat.tools.state.model, 'another agent cannot inherit this model');
    open('a');
    assert.equal(chat.tools.state.model, 'example-model');
    chat.prompt.setSelectionRange(2, 8, 'backward');
    const first = send();
    assert.equal(first.options.images[0].name, image.name);
    assert.equal(first.options.images[1].name, 'delayed.png');
    await reject(first);
    const selection = () => [chat.prompt.selectionStart, chat.prompt.selectionEnd, chat.prompt.selectionDirection];
    assert.deepEqual(selection(), [2, 8, 'backward'], 'a refused send keeps the original selection');
    assert.equal(chat.prompt.value, 'Review @contacts.js');
    assert.equal(chat.tools.state.images[0].name, image.name);
    assert.ok(chat.tools.state.mentions.has('contacts.js'));
    const retry = send();
    assert.equal(retry.text, first.text, 'a retry has exactly one mention expansion');
    open('b');
    enter('other draft');
    await reject(retry);
    assert.equal(chat.prompt.value, 'other draft', 'reply stays with its agent');
    assert.equal(chat.tools.state.images.length, 0);
    open('a', true);
    assert.equal(chat.prompt.value, 'Review @contacts.js');
    assert.deepEqual(selection(), [2, 8, 'backward'], 'returning to a refused draft restores its selection');
    assert.equal(chat.tools.state.images[0].name, image.name);
    const steer = send();
    enter('keep this newer draft');
    await reject(steer);
    assert.equal(chat.prompt.value, 'keep this newer draft');
    assert.equal(chat.tools.state.images.length, 0, 'do not attach a failed image to new text');
    assert.equal(results.length, 3);
    const old = send();
    enter('already sent');
    const accepted = send();
    client.request = async method => method === 'run.queued' ? { queued: [] } : { delivery: 'queued' };
    await handleRunMessage(env, 'a', accepted, reply);
    await reject(old);
    assert.equal(chat.prompt.value, '', 'an old failure cannot resurrect a draft after a newer send');
    const restore = w.document.querySelector('#restore-chat-draft');
    assert.ok(restore && !restore.hidden, 'a failed send displaced by later edits stays recoverable');
    open('b');
    assert.ok(restore.hidden, 'unrelated agents never receive the restore action');
    open('a');
    restore.click();
    assert.equal(chat.prompt.value, 'Review @contacts.js');
    assert.equal(chat.tools.state.images.length, 2);
    assert.ok(chat.tools.state.mentions.has('contacts.js'));
    const restored = send();
    client.request = async () => ({ delivery: 'queued' });
    await handleRunMessage(env, 'a', restored, reply);
    restore.click();
    assert.equal(chat.prompt.value, 'keep this newer draft', 'out of order failures remain available');
    await handleRunMessage(env, 'a', send(), reply);

    const permission = { kind: 'permission', request_id: 'request-1', tool: 'Write' };
    chat.setRun({ run: { id: 'a', harness: 'claude', status: 'waiting_for_user', attention: permission },
      active: true, trusted: true, interruptSupported: true, followUpSupported: true });
    enter('Please use the existing component.');
    const denial = send();
    assert.equal(denial.type, 'permission');
    await reject(denial);
    assert.equal(chat.prompt.value, 'Please use the existing component.', 'a refused permission answer keeps the note');

    open('a');
    enter('Keep this edit');
    chat.prompt.focus(); chat.prompt.setSelectionRange(3, 7);
    const rewound = { run: { id: 'a', harness: 'claude', status: 'completed' }, trusted: true,
      followUpSupported: true, draft: { id: 'rewind-1', text: 'Change the button' } };
    chat.setRun(rewound);
    assert.equal(chat.prompt.value, 'Keep this edit', 'a late rewind leaves current edits alone');
    assert.deepEqual([chat.prompt.selectionStart, chat.prompt.selectionEnd], [3, 7]);
    assert.ok(!restore.hidden && restore.disabled);
    enter(''); restore.click();
    assert.equal(chat.prompt.value, 'Change the button');
    chat.setRun(rewound);
    assert.ok(restore.hidden, 'the same rewind does not repeat');
    enter('Older contacts');
    chat.tools.state.images.push(image);
    const earlier = send();
    enter('Latest contacts');
    const later = send();
    open('b');
    enter('Keep the billing draft');
    await reject(later);
    await reject(earlier);
    assert.equal(chat.prompt.value, 'Keep the billing draft');
    assert.equal(chat.tools.state.images.length, 0);
    assert.ok(restore.hidden);
    open('a');
    assert.equal(chat.prompt.value, 'Latest contacts');
    assert.equal(chat.tools.state.images.length, 0);
    assert.ok(!restore.hidden && restore.disabled);
    enter(''); restore.click();
    assert.equal(chat.prompt.value, 'Older contacts');
    assert.equal(chat.tools.state.images[0].name, image.name);
    assert.ok(restore.hidden);
    open('b');
    assert.equal(chat.prompt.value, 'Keep the billing draft');
    assert.equal(chat.tools.state.images.length, 0);
    assert.ok(!JSON.stringify(chat.state()).includes('data:image'), 'attachment bytes remain local to their draft');
    console.log('PASS competing drafts, permission denials and delayed rewind preserve the active edit');
    console.log('PASS failed sends recover text, images and mentions without overwriting a later draft or switching agents');
  } finally { w.close(); }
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
    const attached = w.document.createElement('span');
    attached.className = 'attach-chip';
    task.before(attached);
    task.dispatchEvent(new w.Event('input'));
    assert.equal(start.hidden, false, 'an image-only message still has a Send button');
    assert.equal(w.document.querySelector('#home-stop').hidden, true);
    attached.remove();
    task.dispatchEvent(new w.Event('input'));
    assert.equal(start.hidden, true);
    assert.match(task.placeholder, /Overseer is answering · ⏎ adds this to its answer/, 'while Overseer answers, the box says what Enter does');
    assert.match(start.title, /Add to Overseer's answer now \(Enter\)/);
    assert.match(start.title, /after it finishes/);
    home.session({ ...base, run_status: 'completed' });
    assert.equal(task.placeholder, 'Tell Overseer what to do, or ask what is going on', 'and stops saying it once the answer is done');
    const queued = { id: 'later', ts: Date.now(), surface: 'vscode', source: 'owner', text: 'After this' };
    const waiting = { ...base, run_status: 'running', messages: [queued] };
    home.session({ ...waiting, pending_ids: ['later'] });
    const stage = w.document.querySelector('.from-owner .req-stage');
    assert.equal(stage.dataset.stage, 'queued');
    assert.match(stage.textContent, /Queued/);
    assert.equal(w.document.querySelector('.home-typing'), null, 'waiting for delivery is not yet an answer');
    assert.ok(w.document.querySelector('.from-owner [data-queue-action="edit"]'));
    assert.ok(w.document.querySelector('.from-owner [data-queue-action="remove"]'));
    const edited = { ...waiting, messages: [{ ...queued, text: 'Instead do this' }] };
    home.session({ ...edited, pending_ids: ['later'] });
    assert.equal(w.document.querySelector('.from-owner .home-text').textContent, 'Instead do this');
    home.session({ ...edited, pending_ids: [] });
    assert.equal(w.document.querySelector('.from-owner .req-stage').hidden, true, 'the queue label follows the authoritative session');
    assert.equal(w.document.querySelector('.from-owner [data-queue-action="edit"]'), null, 'controls disappear when the turn starts');
    console.log('PASS Overseer queue progress tracks the actual message, including after reconnect');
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
