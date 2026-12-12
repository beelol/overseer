// The owner's report, as the pages render it (no VS Code, no daemon):
//   - home: Stop takes the place of Send while Overseer's own turn runs and nothing is typed; a
//     request Overseer could not answer offers Retry once, and a sign-in that ran out offers
//     "Sign in again"; an answer after a failure (or Continuity moving Overseer) is not a failure;
//   - an agent's chat: Send is Stop while the agent works with nothing typed;
//   - an agent's failed turn offers Retry, taken away when the turn is sent again;
//   - a turn sent again shows how long the retry took, not the time since the failed attempt began.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

function page(scripts, body) {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of scripts) w.eval(media(name));
  return w;
}

// ---------- Home.
{
  const w = page(['ui.js', 'plain-words.js', 'notice-model.js', 'notice-card.js', 'home.js'], '<main id="host"><div class="composer big" data-target="overseer"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div><div class="composer-foot"></div></main>');
  try {
    const posted = [];
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(m), getState: () => ({ runs: [], attention: [] }) });
    const $ = sel => w.document.querySelector(sel);
    const owner = { id: 'm-1', seq: 1, ts: Date.now() - 60000, source: 'owner', surface: 'vscode', text: 'What is everyone doing?' };
    const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [] };

    home.session({ ...base, run_status: 'running', messages: [owner] });
    assert.equal($('#home-stop').hidden, false, 'Stop shows while Overseer answers');
    assert.equal($('#start').hidden, true, 'in place of Send');
    $('#task').value = 'and then?'; $('#task').dispatchEvent(new w.Event('input'));
    assert.equal($('#home-stop').hidden, true, 'typed words get Send back');
    assert.equal($('#start').hidden, false);
    $('#task').value = ''; $('#task').dispatchEvent(new w.Event('input'));
    assert.equal($('#home-stop').hidden, false);
    $('#home-stop').click();
    assert.deepEqual(posted.pop(), { type: 'overseerStop' }, 'Stop asks the host to interrupt Overseer\'s turn');
    // A new agent is the target: Send stays (Stop is Overseer's).
    $('.composer.big').dataset.target = 'agent';
    home.session({ ...base, run_status: 'running', messages: [owner] });
    assert.equal($('#home-stop').hidden, true, 'no Stop while the box starts an agent');
    $('.composer.big').dataset.target = 'overseer';

    // Overseer could not answer: its sign-in expired.
    const reason = 'Failed to authenticate: OAuth session expired and could not be refreshed';
    const cannot = { id: 'm-2', seq: 2, ts: owner.ts + 1000, source: 'system', text: `Overseer cannot answer right now: its account's sign-in has expired (${reason}). Sign in again, then Retry.`, card: { kind: 'cannot_answer', reason, sign_in: true } };
    home.session({ ...base, run_status: 'failed', messages: [owner, cannot] });
    assert.equal($('#home-stop').hidden, true, 'no Stop once the turn ended');
    assert.equal($('#start').hidden, false);
    const retry = $('.home-msg[data-id="m-1"] .req-retry');
    assert.ok(retry && !retry.hidden, 'the failed request offers Retry');
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').dataset.stage, 'failed');
    const signIn = $('.home-card[data-kind="cannot_answer"] .sign-in-again');
    assert.ok(signIn, 'an expired sign-in says the next step: Sign in again');
    signIn.click();
    assert.deepEqual(posted.pop(), { type: 'overseerSignIn' });
    // A failure that is not the sign-in has no Sign in again.
    const other = { ...cannot, id: 'm-2b', text: 'Overseer cannot answer right now: its harness failed.', card: { kind: 'cannot_answer', reason: 'its harness failed' } };
    home.session({ ...base, run_status: 'failed', messages: [owner, other] });
    assert.equal($('.home-card[data-kind="cannot_answer"] .sign-in-again'), null, 'a generic failure is not a sign-in');
    home.session({ ...base, run_status: 'failed', messages: [owner, cannot] });
    $('.home-msg[data-id="m-1"] .req-retry').click();
    assert.deepEqual(posted.pop(), { type: 'overseerRetry', id: 'm-1' }, 'Retry asks for the same message, by its id');
    assert.equal($('.home-msg[data-id="m-1"] .req-retry').hidden, true, 'Retry is offered once');
    // Sent again: working, then answered (the earlier failure no longer decides the stage).
    home.session({ ...base, run_status: 'running', messages: [owner, cannot] });
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').hidden, true, 'no line under the request while Overseer works');
    assert.ok($('.home-typing'), 'the dots say it is working');
    const reply = { id: 'm-3', seq: 3, ts: owner.ts + 5000, source: 'overseer', text: 'Everyone is idle.' };
    home.session({ ...base, run_status: 'completed', messages: [owner, cannot, reply] });
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').hidden, true, 'answered after Retry: no line, and no failure');
    assert.equal($('.home-msg[data-id="m-1"] .req-retry').hidden, true);
    // Continuity moved Overseer to a local model: the conversation says so, with a card.
    const moved = { id: 'm-4', seq: 4, ts: owner.ts + 6000, source: 'system', text: 'Transitioning to qwen3-coder:30b (local, Ollama) because you\'ve disconnected. Overseer\'s conversation continues on this local model.', card: { kind: 'continuity', to: 'local', label: 'qwen3-coder:30b' } };
    home.session({ ...base, run_status: 'running', messages: [owner, cannot, reply, moved] });
    assert.ok($('.home-card[data-kind="continuity"]'), 'the move is said in the conversation');
    console.log('PASS home: Stop in place of Send, Retry once, Sign in again, and the stage after a retry');

    // Overseer's chat on a signed-out account: one Notice card in plain words
    // naming the account, whose Sign in opens that account's sign-in; the request offers Retry.
    const signedOut = { id: 'm-5', seq: 5, ts: owner.ts + 1000, source: 'system', text: "Overseer couldn't answer: your Claude account Max is signed out.",
      card: { kind: 'cannot_answer', reason: 'your Claude account Max is signed out', sign_in: true, profile_id: 'p-max',
        notice: { id: 'overseer:cannot_answer:r-ov:t-1', run_id: 'r-ov', kind: 'failed', title: "Overseer couldn't answer: your Claude account Max is signed out.", body: '',
          actions: [{ id: 'sign_in:p-max', label: 'Sign in', primary: true, message: { type: 'overseerSignIn', profileId: 'p-max' } }], resolved: false, started_by: 'overseer' } } };
    home.session({ ...base, run_status: 'failed', messages: [owner, signedOut] });
    const own = $('.home-own-notice[data-kind="cannot_answer"] .notice-card');
    assert.ok(own, 'the failure is a Notice card');
    assert.equal(own.querySelector('.notice-title').textContent, "Overseer couldn't answer: your Claude account Max is signed out.");
    assert.equal(own.querySelectorAll('button').length, 1, 'one action: Sign in');
    own.querySelector('[data-notice-action="sign_in:p-max"]').click();
    assert.deepEqual(posted.pop(), { type: 'overseerSignIn', profileId: 'p-max' }, "Sign in opens that account's sign-in");
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').dataset.stage, 'failed');
    // Overseer moved its chat: the Continuity switch card, with Overseer as the one who moved it.
    const switched = { id: 'm-6', seq: 6, ts: owner.ts + 2000, source: 'system', text: 'Overseer moved its chat to Work · Claude W: your Claude account Max is signed out. Your words were sent there.',
      card: { kind: 'continuity', to: 'anthropic', label: 'Claude Code', run_id: 'r-ov2', notice: { id: 'overseer:switch:r-ov:r-ov2', run_id: 'r-ov2', kind: 'switched', title: 'Overseer moved its chat to Work · Claude W',
        body: 'your Claude account Max is signed out', resolved: 'done', started_by: 'overseer', data: { subject: 'overseer', reason: 'signed_out', to: { group: 'Work', account: 'Claude W', harness: 'claude' }, from: { group: 'Personal', account: 'Max' } } } } };
    home.session({ ...base, run_status: 'running', messages: [owner, switched] });
    const sw = $('.home-own-notice[data-kind="continuity"] .switch-card');
    assert.ok(sw, 'the move is the Continuity switch card');
    assert.equal(sw.textContent, 'ContinuityOverseer moved its chat toWork · Claude W');
    assert.equal(sw.getAttribute('aria-label'), 'Continuity. Overseer moved its chat to Work · Claude W (was Personal · Max): your Claude account Max is signed out');
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').hidden, true, 'moved and answering there: not a failure');
    console.log("PASS home: Overseer's own notices (signed out with Sign in, and the switch card)");
  } finally { w.close(); }
}

// ---------- An agent's chat.
{
  const w = page(['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'chat.js'], '<main id="root"></main>');
  try {
    const posted = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posted.push(m), mode: 'panel' });
    const send = w.document.getElementById('send');
    const run = { id: 'r-1', title: 'busy agent', status: 'running', harness: 'claude', capabilities: {} };
    chat.setRun({ run, active: true, interruptSupported: true, trusted: true, followUpSupported: true, prompt: 'busy: 90' });
    assert.equal(send.dataset.mode, 'stop', 'Send is Stop while the agent works with nothing typed');
    assert.equal(send.getAttribute('aria-label'), 'Stop');
    assert.equal(send.disabled, false);
    send.click();
    assert.deepEqual(posted.pop(), { type: 'interrupt' }, 'it stops the agent');
    // Esc in the reply box stops it too, as in Claude Code, whatever is typed; the draft stays.
    const esc = () => { const e = new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); chat.prompt.dispatchEvent(e); return e.defaultPrevented; };
    assert.equal(esc(), true, 'Esc is taken');
    assert.deepEqual(posted.pop(), { type: 'interrupt' }, 'Esc stops the agent');
    chat.prompt.value = 'then do this'; chat.prompt.dispatchEvent(new w.Event('input'));
    esc();
    assert.deepEqual(posted.pop(), { type: 'interrupt' }, 'Esc stops it with words typed');
    assert.equal(chat.prompt.value, 'then do this', 'and keeps the draft');
    assert.equal(send.dataset.mode, 'send', 'typed words go to Send (steered into the turn)');
    assert.equal(send.getAttribute('aria-label'), 'Steer message');
    chat.prompt.value = ''; chat.prompt.dispatchEvent(new w.Event('input'));
    chat.setRun({ run: { ...run, status: 'completed' }, active: false, interruptSupported: true, trusted: true, followUpSupported: true, prompt: 'busy: 90' });
    assert.equal(send.dataset.mode, 'send', 'Send again once it is done');
    assert.equal(send.disabled, false);
    // A harness that cannot be interrupted never shows Stop.
    chat.setRun({ run, active: true, interruptSupported: false, trusted: true, followUpSupported: true, prompt: 'busy: 90' });
    assert.equal(send.dataset.mode, 'send');
    posted.length = 0;
    assert.equal(esc(), false, 'nor does Esc stop it');
    assert.ok(!posted.some(m => m.type === 'interrupt'), JSON.stringify(posted));

    // A failed turn offers Retry; sending it again takes it away.
    const conv = new w.OverseerConversation(w.document.createElement('div'), { post: m => posted.push(m) });
    const ev = (seq, kind, payload) => ({ seq, run_id: 'r-1', kind, payload, ts_ms: Date.now() });
    conv.setRun({ run: { id: 'r-1', harness: 'claude', status: 'failed' }, trusted: true });
    for (const e of [ev(1, 'turn_started', { turn: { n: 1, prompt: 'fail' } }), ev(2, 'turn_done', { ok: false, summary: 'it failed' })]) conv.add(e);
    const retry = conv.root.querySelector('.turn-retry');
    assert.ok(retry, 'a failed turn offers Retry');
    retry.click();
    assert.deepEqual(posted.pop(), { type: 'retryTurn' });
    conv.add(ev(3, 'turn_retry', { turn: 't-1', by: 'owner' }));
    assert.equal(conv.root.querySelector('.turn-retry'), null, 'sent again: no Retry');
    assert.match(conv.root.querySelector('.turn-foot .done').textContent, /Sent again/);
    conv.add(ev(4, 'turn_done', { ok: true }));
    assert.equal(conv.root.querySelector('.turn-retry'), null, 'done after the retry: no Retry');
    assert.match(conv.root.querySelector('.turn-foot .done').textContent, /Done/);
    console.log('PASS agent chat: Send is Stop while it works; a failed turn offers Retry once');

    // Retried 19 minutes after it failed, done a second later: the turn took one second.
    const later = new w.OverseerConversation(w.document.createElement('div'), { post: () => {} });
    const start = 1765238400000, minute = 60000;
    const at = (seq, kind, payload, ts_ms) => ({ seq, run_id: 'r-2', kind, payload, ts_ms });
    later.setRun({ run: { id: 'r-2', harness: 'claude', status: 'failed' }, trusted: true });
    later.add(at(1, 'turn_started', { turn: { n: 1, prompt: 'fail' } }, start));
    later.add(at(2, 'turn_done', { ok: false, summary: 'it failed' }, start + 2000));
    assert.equal(later.root.querySelector('.turn-foot .dur').textContent, '2s', 'the failed attempt took two seconds');
    later.add(at(3, 'turn_retry', { turn: 't-1', by: 'owner' }, start + 19 * minute + 15000));
    assert.equal(later.root.querySelector('.turn-foot .dur').textContent, '', 'sent again: no time yet');
    later.add(at(4, 'turn_done', { ok: true }, start + 19 * minute + 16000));
    assert.match(later.root.querySelector('.turn-foot .done').textContent, /Done/);
    assert.equal(later.root.querySelector('.turn-foot .dur').textContent, '1s', "the retry's own second, not 19m 16s");
    console.log('PASS retried turn: its time is measured from the retry, not from the failed attempt');
  } finally { w.close(); }
}
