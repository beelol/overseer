// The card of what Overseer did, as home renders it (no app, no daemon): it is titled by its
// outcome, "Done" only when every row went through, and what it reports as not done is not said
// again under the owner's message or pinned above the chat. An agent that fails later, after its
// card was done, still has its line.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

const BODY = '<main id="host"><div class="composer big" data-target="overseer"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div></main>';

function open(runs = []) {
  const dom = new JSDOM(`<body>${BODY}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of ['ui.js', 'plain-words.js', 'notice-model.js', 'notice-card.js', 'home.js']) w.eval(media(name));
  const home = w.OverseerHome.create(w.document.getElementById('host'), { post: () => {}, getState: () => ({ runs, attention: [] }) });
  const $ = sel => w.document.querySelector(sel);
  const head = id => $(`.done-card[data-id="${id}"] .proposal-head`).textContent;
  const stage = () => $('.home-msg[data-id="m-1"] .req-stage');
  return { w, home, $, head, stage };
}

const owner = { id: 'm-1', seq: 1, ts: Date.now() - 60000, source: 'owner', surface: 'app', text: 'Fix the failing build in shop-api.' };
const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', run_status: 'completed', proposals: [], messages: [owner] };
const GONE = "the project shop-api's folder is no longer at /work/old/shop-api";
const failedRow = { action: 'start', state: 'failed', title: 'Fix the build', message: `Fix the failing build.\n\nNot started: ${GONE}\nFix: check the repository path, or say which repository` };
const card = extra => ({ id: 'p-1', ts: owner.ts + 1000, answered_ms: owner.ts + 2000, state: 'yes', answered_by: 'owner', surface: 'app', lines: ['Start Fix the build in shop-api'], rows: [], ...extra });

// ---------- Not done: the title says so, the reason is plain, and nothing repeats it.
{
  const { w, home, $, head, stage } = open();
  try {
    home.session({ ...base, cards: [card({ outcome: 'not_done', result: `Not done: start failed: ${GONE}.`, rows: [failedRow] })] });
    assert.match(head('p-1'), /^Not done/, 'the card is titled by its outcome');
    assert.doesNotMatch(head('p-1'), /^Done/);
    const why = $('.done-card[data-id="p-1"] .proposal-status').textContent;
    assert.equal(why, `Starting the agent did not work: ${GONE}.`, 'why, once, with no repeated title');
    assert.doesNotMatch($('#home-conv').textContent, /repository not found|start failed/i, 'no raw error text');
    assert.equal(stage().hidden, true, 'no failure line under the owner\'s message');
    assert.doesNotMatch($('.home-msg[data-id="m-1"]').textContent, /Could not start/);
    assert.equal($('#home-progress').hidden, true, 'and none pinned above the chat');
    console.log('PASS card outcome: a card whose start failed is "Not done", said once, on the card');
  } finally { w.close(); }
}

// ---------- Partly done, and done.
{
  const { w, home, head } = open();
  try {
    const sent = { action: 'message', state: 'delivered', title: 'Phone', run_id: 'r-phone' };
    home.session({ ...base, cards: [card({ outcome: 'partly', result: `Partly done: start failed: ${GONE}; sent "add tests" to Phone.`, rows: [failedRow, sent] })] });
    assert.match(head('p-1'), /^Partly done/);

    home.session({ ...base, cards: [card({ outcome: 'done', result: 'Done: sent "add tests" to Phone.', rows: [sent] })] });
    assert.match(head('p-1'), /^Done/, 'done when every row went through');
    console.log('PASS card outcome: "Partly done" with a failed row among others, "Done" with none');
  } finally { w.close(); }
}

// ---------- A card the daemon refused or could not carry out at all: on the card only.
{
  const { w, home, head, stage, $ } = open();
  try {
    home.session({ ...base, cards: [card({ state: 'stale', outcome: null, result: 'Not done: Phone is now completed, not running as when this was proposed. Ask again.' })] });
    assert.match(head('p-1'), /^Not done/);
    assert.equal(stage().hidden, true);
    assert.equal($('#home-progress').hidden, true);
    console.log('PASS card outcome: a card that was not carried out says so itself, with no second line');
  } finally { w.close(); }
}

// ---------- An agent that started and failed later is news the card does not hold: its line stays.
{
  const runs = [{ id: 'r-build', title: 'Fix the build', status: 'failed', plain_reason: "Reached its account's usage limit", created_ms: owner.ts + 2000 }];
  const { w, home, head, stage } = open(runs);
  try {
    const started = { action: 'start', state: 'sent', title: 'Fix the build', run_id: 'r-build' };
    home.session({ ...base, cards: [card({ outcome: 'done', result: 'Done: started Fix the build.', rows: [started] })] });
    assert.match(head('p-1'), /^Done/, 'the start itself went through');
    assert.equal(stage().hidden, false);
    assert.match(stage().textContent, /Fix the build reached its account's usage limit/);
    console.log('PASS card outcome: an agent that fails after it started keeps its line under the message');
  } finally { w.close(); }
}
