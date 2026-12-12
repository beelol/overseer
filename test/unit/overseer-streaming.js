// Overseer's reply as it is written, as Home renders it (no VS Code, no daemon): the three dots until the
// first words, then the words growing in Overseer's reply bubble with the normal Markdown
// rendering, redrawn at most once a frame and about 20 times a second; the finished message takes
// its place in the same redraw (no duplicate, no gap); a failed turn's words are taken away.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const dom = new JSDOM('<body><main id="host"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  try {
    w.HTMLElement.prototype.scrollIntoView = function () {};
    for (const name of ['vendor/marked.umd.js', 'vendor/purify.min.js', 'ui.js', 'plain-words.js', 'markdown.js', 'home.js']) w.eval(media(name));
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post() {}, getState: () => ({ runs: [], attention: [] }) });
    const $ = sel => w.document.querySelector(sel), $$ = sel => [...w.document.querySelectorAll(sel)];
    const owner = { id: 'm-1', seq: 1, ts: Date.now(), source: 'owner', surface: 'vscode', text: 'What is everyone doing?' };
    const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [] };
    const words = () => $('.home-msg.streaming .home-text')?.textContent.trim();

    // The three dots while Overseer works and nothing is written yet.
    home.session({ ...base, run_status: 'running', messages: [owner] });
    assert.ok($('.home-typing'), 'the dots show while Overseer is thinking');
    assert.equal($$('.home-msg.streaming').length, 0);

    // Another run's words are not Overseer's reply.
    home.partial({ run_id: 'r-agent', block: 7, state: 'streaming', text: 'Not this' });
    assert.equal($$('.home-msg.streaming').length, 0, 'only Overseer\'s own run streams here');

    // The first words: a reply bubble, before the dots (which the stylesheet hides while it streams).
    home.partial({ run_id: 'r-ov', block: 7, state: 'streaming', text: 'Two agents' });
    assert.equal(words(), 'Two agents', 'the first words show at once');
    const bubble = $('.home-msg.streaming');
    assert.ok(bubble.classList.contains('from-overseer') && bubble.querySelector('.home-from').textContent.includes('Overseer'), 'in Overseer\'s message bubble');
    assert.ok(bubble.compareDocumentPosition($('.home-typing')) & w.Node.DOCUMENT_POSITION_FOLLOWING, 'the bubble comes before the dots');
    const css = fs.readFileSync(path.resolve(__dirname, '../../extension/media/dashboard.css'), 'utf8');
    assert.match(css, /\.home-list:has\(\.home-msg\.streaming\) \.home-typing[^{]*\{ display: none; \}/, 'the dots give way to the words');

    // Growing words, throttled: updates within 50 ms are drawn together, the latest words win.
    home.partial({ run_id: 'r-ov', block: 7, state: 'streaming', text: 'Two agents are' });
    home.partial({ run_id: 'r-ov', block: 7, state: 'streaming', text: 'Two agents are **working**' });
    assert.equal(words(), 'Two agents', 'not redrawn more than about 20 times a second');
    for (const end = Date.now() + 5000; words() === 'Two agents' && Date.now() < end;) await sleep(10);
    assert.equal(words(), 'Two agents are working', 'then the latest words');
    assert.equal($('.home-msg.streaming .home-text strong')?.textContent, 'working', 'with the normal Markdown rendering');
    assert.equal($('.home-msg.streaming'), bubble, 'the same bubble grows (no flicker)');

    // The end, then the finished message in the bubble's place: one reply, never two.
    home.partial({ run_id: 'r-ov', block: 7, state: 'final' });
    assert.equal($$('.home-msg.from-overseer').length, 1, 'shown until the finished message comes');
    const reply = { id: 'm-2', seq: 2, ts: Date.now(), source: 'overseer', text: 'Two agents are **working**: API tests and Frontend fixer.' };
    home.session({ ...base, run_status: 'running', messages: [owner, reply] });
    assert.equal($$('.home-msg.streaming').length, 0, 'the streaming bubble gave way');
    const shown = $$('.home-msg.from-overseer');
    assert.equal(shown.length, 1, 'no duplicate');
    assert.equal(shown[0].dataset.id, 'm-2');
    assert.ok(shown[0].querySelector('.home-text strong'), 'the finished message renders as before');
    assert.ok(!$('.home-typing') || $('.home-list').classList.contains('home-streamed'), 'the dots stay away while the turn ends');
    home.partial({ run_id: 'r-ov', block: 7, state: 'streaming', text: 'Two agents are working: API' });
    assert.equal($$('.home-msg.from-overseer').length, 1, 'a late update of a finished reply is ignored');

    // A failed turn: its words go, and nothing of them stays.
    const again = { id: 'm-3', seq: 3, ts: Date.now() + 1, source: 'owner', surface: 'vscode', text: 'And the frontend?' };
    home.session({ ...base, run_status: 'running', messages: [owner, reply, again] });
    home.partial({ run_id: 'r-ov', block: 8, state: 'streaming', text: 'Partial words that' });
    assert.equal(words(), 'Partial words that');
    home.partial({ run_id: 'r-ov', block: 8, state: 'cleared' });
    assert.equal($$('.home-msg.streaming').length, 0, 'cleared words are taken away');
    // And when the turn has ended without an end said (a lost connection), they go with it.
    home.partial({ run_id: 'r-ov', block: 9, state: 'streaming', text: 'More words that' });
    home.session({ ...base, run_status: 'failed', messages: [owner, reply, again] });
    assert.equal($$('.home-msg.streaming').length, 0, 'an ended turn keeps no streaming words');
    assert.equal($$('.home-msg.from-overseer').length, 1);
    console.log('PASS Home shows the dots, then the reply growing (throttled, Markdown), then the finished message in its place; failed words are cleared');
  } finally { w.close(); }
})().catch(e => { console.error(e); process.exit(1); });
