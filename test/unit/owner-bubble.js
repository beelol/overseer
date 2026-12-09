// The owner's message in Overseer's chat, as home renders it (no app, no daemon): nothing under it
// says Overseer is thinking or has answered, and nothing offers to start an agent from it. That
// Overseer is working shows where its reply will appear (the dots, then the words). What the owner
// can act on stays, only while it applies: Retry on a failure, Stop when Overseer is not responding.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

const BODY = '<main id="host"><div class="composer big" data-target="overseer"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div></main>';
const REMOVED = /thinking|Answered|Start as an agent/i;

function open() {
  const dom = new JSDOM(`<body>${BODY}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of ['ui.js', 'plain-words.js', 'notice-model.js', 'notice-card.js', 'home.js']) w.eval(media(name));
  const posted = [];
  const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(m), getState: () => ({ runs: [], attention: [] }) });
  const $ = sel => w.document.querySelector(sel);
  /** The classes of what shows in the owner's message, top to bottom. */
  const under = id => [...$(`.home-msg[data-id="${id}"]`).children].filter(c => !c.hidden).map(c => c.className);
  return { w, home, posted, $, under };
}

const owner = { id: 'm-1', seq: 1, ts: Date.now() - 60000, source: 'owner', surface: 'app', text: 'Which files does the build folder hold?' };
const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [] };
const reply = { id: 'm-2', seq: 2, ts: owner.ts + 5000, source: 'overseer', text: 'It holds two files.' };

// ---------- In progress: no line under the message, and the dots where the reply will appear.
{
  const { w, home, $, under } = open();
  try {
    home.session({ ...base, run_status: 'running', messages: [owner] });
    assert.deepEqual(under('m-1'), ['home-from', 'home-text'], 'only who said it and the words');
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').textContent, '', 'no stage text, shown or not');
    assert.doesNotMatch($('.home-msg[data-id="m-1"]').textContent, REMOVED);
    const dots = $('.home-typing');
    assert.ok(dots, 'the dots say Overseer is working');
    assert.equal($('#home-conv').lastElementChild, dots, 'where the reply will appear');
    assert.equal(dots.textContent, '', 'no words in them');

    // Just sent, before the turn is under way: the same.
    const { home: fresh, $: $f, under: underFresh, w: wf } = open();
    fresh.session({ ...base, run_status: 'completed', messages: [{ ...owner, ts: Date.now() }] });
    assert.deepEqual(underFresh('m-1'), ['home-from', 'home-text']);
    assert.ok($f('.home-typing'));
    wf.close();

    // The first words: the reply's own bubble, which the stylesheet shows in place of the dots.
    home.partial({ run_id: 'r-ov', block: 1, state: 'streaming', text: 'It holds' });
    const bubble = $('.home-msg.from-overseer.streaming');
    assert.ok(bubble && bubble.getAttribute('aria-busy') === 'true', 'the reply as it is written');
    const css = media('dashboard.css');
    assert.match(css, /\.home-list:has\(\.home-msg\.streaming\) \.home-typing[^{]*\{ display: none; \}/, 'the dots give way to the words');
    assert.deepEqual(under('m-1'), ['home-from', 'home-text']);

    // Answered: no dots, no streaming bubble, and still nothing under the message.
    home.partial({ run_id: 'r-ov', block: 1, state: 'final' });
    home.session({ ...base, run_status: 'completed', messages: [owner, reply] });
    assert.equal($('.home-typing'), null, 'the dots are gone once it answered');
    assert.equal($('.home-msg.streaming'), null);
    assert.deepEqual(under('m-1'), ['home-from', 'home-text'], 'an answered message has no line under it');
    assert.doesNotMatch($('#home-conv').textContent, REMOVED);
    assert.equal($('#home-progress').hidden, true, 'and nothing stays pinned');
    console.log('PASS owner bubble: nothing under a message in progress or answered, and the dots until the first words');
  } finally { w.close(); }
}

// ---------- Nothing in the chat starts an agent from the owner's words.
{
  const { w, home, $ } = open();
  try {
    home.session({ ...base, run_status: 'completed', messages: [owner, reply] });
    assert.equal($('[data-action="start-as-agent"]'), null);
    assert.equal($('.home-msg.from-owner button:not([hidden])'), null, 'no link under an answered message');
    assert.doesNotMatch(w.document.body.textContent, /Start as an agent/);
    for (const file of ['home.js', 'composer.js', 'dashboard.js']) {
      assert.doesNotMatch(media(file), /Start as an agent|start-as-agent|startWith/, `${file} holds no such link or handler`);
    }
    console.log('PASS owner bubble: no "Start as an agent" anywhere in the chat');
  } finally { w.close(); }
}

// ---------- What the owner can act on stays, only while it applies.
{
  const { w, home, posted, $, under } = open();
  try {
    const cannot = { id: 'm-3', seq: 2, ts: owner.ts + 1000, source: 'system', text: "Overseer couldn't answer: its account is signed out.", card: { kind: 'cannot_answer', reason: 'its account is signed out' } };
    home.session({ ...base, run_status: 'failed', messages: [owner, cannot] });
    const retry = $('.home-msg[data-id="m-1"] .req-retry');
    assert.equal(retry.hidden, false, 'a failed request offers Retry');
    assert.match($('.home-msg[data-id="m-1"] .req-stage').textContent, /^Overseer couldn't answer: its account is signed out$/i, 'and says why');
    assert.equal($('.home-msg[data-id="m-1"] .req-stop').hidden, true, 'no Stop: nothing is running');
    retry.click();
    assert.deepEqual(posted.pop(), { type: 'overseerRetry', id: 'm-1' });

    // Sent again and under way: the failure's line and Retry go.
    home.session({ ...base, run_status: 'running', messages: [owner, cannot] });
    assert.deepEqual(under('m-1'), ['home-from', 'home-text']);
    assert.ok($('.home-typing'));

    // The same failure again: its line comes back.
    const again = { ...cannot, id: 'm-4', seq: 3, ts: owner.ts + 3000 };
    home.session({ ...base, run_status: 'failed', messages: [owner, cannot, again] });
    assert.equal($('.home-msg[data-id="m-1"] .req-stage').hidden, false, 'a second failure is said again');

    // Not responding: Stop and Retry, and no dots.
    const quiet = open();
    quiet.home.session({ ...base, run_status: 'running', messages: [owner], quiet: { since_ms: Date.now() - 200000, quiet_ms: 200000 } });
    assert.equal(quiet.$('.home-msg[data-id="m-1"] .req-stage').textContent, "Overseer isn't responding");
    assert.equal(quiet.$('.home-msg[data-id="m-1"] .req-stop').hidden, false, 'Stop while it is not responding');
    assert.equal(quiet.$('.home-msg[data-id="m-1"] .req-retry').hidden, false);
    assert.equal(quiet.$('.home-typing'), null);
    quiet.home.session({ ...base, run_status: 'running', messages: [owner], quiet: null });
    assert.equal(quiet.$('.home-msg[data-id="m-1"] .req-stop').hidden, true, 'Stop goes once it responds');
    assert.deepEqual(quiet.under('m-1'), ['home-from', 'home-text']);
    quiet.w.close();
    console.log('PASS owner bubble: Retry on a failure and Stop when not responding, only while they apply');
  } finally { w.close(); }
}

// ---------- Spoken requests: a line only when it says more than thinking or answered.
{
  const { w, home, $ } = open();
  try {
    const t = Date.now() - 60000;
    const spoken = (n, state, extra = {}) => ({ id: `V-00${n}`, ts: t + n * 1000, words: `spoken request ${n}`, state, ...extra });
    const line = n => { const st = $(`.home-msg[data-request="V-00${n}"] .req-stage`); return st.hidden ? '' : st.textContent; };
    home.session({ ...base, started_ms: t - 1000, run_status: 'completed', messages: [] });
    home.voiceView({ type: 'requests', list: [spoken(1, 'thinking'), spoken(2, 'taken'), spoken(3, 'answered'), spoken(4, 'waiting_turn'), spoken(5, 'settling'), spoken(6, 'waiting'),
      spoken(7, 'cancelled'), spoken(8, 'answered', { done: 'Stopped the build agent' }), spoken(9, 'sent')] });
    assert.deepEqual([1, 2, 3].map(line), ['', '', ''], 'thinking and answered say nothing under the words');
    assert.equal(line(4), 'Waits for the requests before it');
    assert.equal(line(5), 'Going out in a moment');
    assert.equal(line(6), 'Waits for your yes');
    assert.equal(line(7), 'Cancelled: nothing was sent');
    assert.equal(line(8), 'Stopped the build agent', 'what was done for it is said');
    assert.equal(line(9), 'Sent');
    assert.doesNotMatch($('#home-conv').textContent, REMOVED);
    console.log('PASS owner bubble: a spoken request keeps only the lines that say more than thinking or answered');
  } finally { w.close(); }
}
