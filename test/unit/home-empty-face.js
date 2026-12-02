// Overseer's chat layout follows what its list shows. body[data-conversation="1"] (the
// conversation, the composer at its foot, no face) exactly when the list has at least one visible
// row; otherwise Overseer's face and "What's next?" show. Checked against many daemon states, named
// and random mixes: old and current spoken requests, finish reports, cards, proposals, while-away
// lines, relayed questions, start cards hidden before the first word, folded start cards, a reply
// streaming in, Overseer's run with no messages, Voice Mode on and off. The packaged check is
// test/ui/scenario-overseer-face.js.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = path.resolve(__dirname, '../../extension/media');
// The real style sheets, so a row the CSS hides (a folded card) counts as hidden.
const css = ['base.css', 'dashboard.css'].map(f => fs.readFileSync(path.join(media, f), 'utf8')).join('\n');
const dom = new JSDOM(`<head><style>${css}</style></head><body><main id="host"><div class="composer big"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div></main></body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
const tick = () => new Promise(r => setTimeout(r, 0));

(async () => {
  try {
    w.HTMLElement.prototype.scrollIntoView = function () {};
    for (const name of ['ui.js', 'plain-words.js', 'home.js']) w.eval(fs.readFileSync(path.join(media, name), 'utf8'));
    let state = { runs: [{ id: 'r-a1b2c3', title: 'Hotel', status: 'completed' }], attention: [] };
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post() {}, getState: () => state });
    const body = w.document.body, list = w.document.getElementById('home-conv'), mic = w.document.getElementById('home-voice-toggle');
    const shown = e => { for (let x = e; x && x !== body; x = x.parentElement) { if (x.hidden || w.getComputedStyle(x).display === 'none') return false; } return true; };
    const rows = () => [...list.children].filter(shown);
    let checked = 0;
    // The invariant, whatever the daemon sent.
    const invariant = async label => {
      await tick();
      const n = rows().length, conversation = body.dataset.conversation === '1';
      assert.ok(!(conversation && n === 0), `${label}: data-conversation="1" with no visible row in the list`);
      assert.ok(!(!conversation && n > 0), `${label}: ${n} visible row(s) but not the conversation layout`);
      assert.ok(mic.isConnected && mic.nextElementSibling === w.document.getElementById('start'), `${label}: the microphone sits beside Send`);
      checked++;
      return { conversation, n };
    };

    const now = Date.now(), began = now - 60000;
    const base = { id: 'os-1', started_ms: began, run_id: null, level: 'ask_first', messages: [], proposals: [], cards: [] };
    const M = {
      owner: { id: 'm-owner', ts: began + 1000, source: 'owner', text: 'What is everyone doing?' },
      reply: { id: 'm-reply', ts: began + 2000, source: 'overseer', text: 'Nothing is running.' },
      report: { id: 'm-report', ts: began + 3000, source: 'overseer', text: 'Hotel finished. Nothing needed.', card: { kind: 'finish_report' } },
      away: { id: 'm-away', ts: began + 500, source: 'system', text: 'While you were away: 1 finished.', card: { kind: 'while_away' } },
      question: { id: 'm-question', ts: began + 4000, source: 'agent', text: 'Hotel asks: which one?', card: { kind: 'needs', need: 'question', agent: 'r-a1b2c3', request: 'q1', state: 'asked', questions: [] } },
      started: { id: 'm-started', ts: began + 5000, source: 'system', text: 'Started Hotel (claude) in repo', card: { kind: 'started', agent: 'r-a1b2c3' } },
      done: { id: 'm-done', ts: began + 6000, source: 'system', text: 'Hotel is done', card: { kind: 'done', agent: 'r-a1b2c3' } },
    };
    const proposal = { id: 'p1', ts: began + 7000, state: 'open', actions: [{ action: 'stop', title: 'Hotel' }], lines: ['Stop Hotel'] };
    const card = { id: 'p2', ts: began + 8000, state: 'yes', actions: [], lines: ['Stopped Hotel'], rows: [] };
    const oldVoice = { id: 'V-0001', state: 'not_sent', ts: began - 28 * 86400000, words: 'an old request' };
    const newVoice = { id: 'V-0002', state: 'thinking', ts: now, words: 'what is everyone doing' };

    // ---------- Named states.
    home.session(base);
    let r = await invariant('an empty conversation');
    assert.equal(r.conversation, false, 'an empty conversation shows the face');

    home.voiceView({ type: 'requests', list: [oldVoice] });
    r = await invariant('an old unsent spoken request (production, 2026-11-23)');
    assert.equal(r.conversation, false, 'an old spoken request from before this conversation is not drawn and keeps the face');

    home.session({ ...base, messages: [M.started] });
    r = await invariant('a start card before the first word (hidden)');
    assert.equal(r.conversation, false, 'a hidden start card keeps the face');

    // The first message refused because Overseer's account is off (AC-323): Overseer never ran, and
    // the owner's message and why it was refused show (review).
    const refused = { id: 'm-refused', ts: began + 1500, source: 'system', text: "Overseer's account (Work · Claude W2) is turned off", card: { kind: 'account_refused', message_id: 'm-owner', setting: 'overseer.chat.account' } };
    home.session({ ...base, messages: [M.away, M.owner, refused] });
    r = await invariant('a first message refused before Overseer ever ran');
    assert.ok(shown(list.querySelector('.home-card.card-account_refused')), 'the refused card shows, with why');
    assert.ok([...list.children].some(e => shown(e) && /What is everyone doing\?/.test(e.textContent)), "and the owner's own message");
    home.session({ ...base, messages: [M.away, M.started] });
    r = await invariant('the start card is still hidden before any word of the owner');
    assert.equal(r.n, 1, 'only the away line');

    home.session({ ...base, run_id: 'r-overseer' });
    r = await invariant("Overseer's run with no messages");
    assert.equal(r.conversation, false, "Overseer's run alone, with nothing to read, keeps the face");

    home.session({ ...base, messages: [M.report] });
    r = await invariant('a finish report before the first word');
    assert.equal(r.conversation, true, 'a finish report on screen is the conversation');

    home.session({ ...base, run_id: 'r-overseer', messages: [M.started, M.done] }); home.state();
    r = await invariant('a folded start card and its done card');
    assert.equal(r.conversation, true);
    assert.ok(list.querySelector('.home-card.folded'), 'the start card folded away');

    home.session({ ...base, id: 'os-2', started_ms: began });
    home.voiceView({ type: 'requests', list: [newVoice] });
    r = await invariant('a request spoken in this conversation');
    assert.equal(r.conversation, true, 'a spoken request drawn in this conversation is the conversation');
    home.session({ ...base, id: 'os-3', started_ms: now + 1000 });
    r = await invariant('Start fresh after a spoken request');
    assert.equal(r.conversation, false, 'Start fresh leaves the spoken requests with the archived conversation');

    home.session({ ...base, id: 'os-4', started_ms: now + 1000, run_id: 'r-overseer' });
    home.partial({ run_id: 'r-overseer', block: 1, state: 'streaming', text: 'Looking' });
    r = await invariant("Overseer's reply streaming in");
    assert.equal(r.conversation, true);
    home.partial({ run_id: 'r-overseer', block: 1, state: 'cleared' });
    home.session({ ...base, id: 'os-5', started_ms: now + 1000, run_id: 'r-overseer' });
    r = await invariant('the streamed words taken away');
    assert.equal(r.conversation, false, 'with the streamed words gone and nothing else, the face is back');

    home.voice({ on: true, state: 'listening', label: 'Listening', target: 'Overseer' });
    r = await invariant('Voice Mode on with nothing listed');
    assert.equal(body.dataset.voice, 'on');
    home.voice({ on: false });
    await invariant('Voice Mode off again');

    // ---------- Random mixes of what the daemon may send.
    let seed = 20261123;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const pick = list => list.filter(() => rand() < 0.4);
    for (let i = 0; i < 300; i++) {
      const fresh = rand() < 0.3;
      const s = { ...base, id: `os-r${i % 7}`, started_ms: fresh ? now + 1000 : began, run_id: rand() < 0.5 ? 'r-overseer' : null,
        messages: pick(Object.values(M)).sort((a, b) => a.ts - b.ts), proposals: rand() < 0.2 ? [{ ...proposal, state: rand() < 0.5 ? 'open' : 'no' }] : [], cards: rand() < 0.2 ? [card] : [] };
      home.session(s);
      if (rand() < 0.4) home.voiceView({ type: 'requests', list: pick([oldVoice, newVoice]) });
      if (rand() < 0.2) home.voice({ on: rand() < 0.5, state: 'listening', label: 'Listening', target: 'Overseer' });
      if (rand() < 0.2 && s.run_id) home.partial({ run_id: s.run_id, block: 100 + i, state: rand() < 0.5 ? 'streaming' : 'cleared', text: 'words' });
      if (rand() < 0.3) home.state();
      await invariant(`random state ${i}: ${JSON.stringify({ run: !!s.run_id, fresh, m: s.messages.map(m => m.id), p: s.proposals.length, c: s.cards.length })}`);
    }
    console.log(`PASS the conversation layout follows the visible rows in ${checked} states (named and random)`);
  } finally { w.close(); }
})().catch(error => { console.error(error); process.exit(1); });
