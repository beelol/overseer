// No account can take an agent in trouble (the daemon's `none_usable`): the agent's own card and
// Overseer chat's card say what the owner can do, with a button for each (turn a group or an
// account on, sign in). No error text, and nothing once an account can take it.
// Run: node test/unit/none-usable-card.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
function page(scripts, body) {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of scripts) w.eval(media(name));
  return w;
}
const plain = value => JSON.parse(JSON.stringify(value));

const WORDS = 'No other account can take this agent right now. You can turn on the group Client, or turn on the account Claude C, or sign in to Claude B.';
const NONE = { words: WORDS, fixes: [
  { fix: 'turn_on_group', group_id: 'g-client', name: 'Client' },
  { fix: 'turn_on_account', profile_id: 'p-c', name: 'Claude C' },
  { fix: 'sign_in', profile_id: 'p-b', name: 'Claude B' },
  { fix: 'something_new', profile_id: 'p-x', name: 'Unknown' }] };
const LABELS = ['Turn on Client', 'Turn on Claude C', 'Sign in to Claude B'];
const RAW = 'API Error: Request rejected (429) · rate limited';

// ---------- The words and buttons, from the daemon's typed fixes.
{
  const w = page(['account-groups-text.js'], '');
  try {
    const T = w.AccountGroupsText;
    assert.equal(T.noneUsable(null), undefined);
    assert.equal(T.noneUsable(undefined), undefined);
    assert.deepEqual(plain(T.noneUsable(NONE)), { words: WORDS, fixes: [
      { kind: 'group', id: 'g-client', label: 'Turn on Client' },
      { kind: 'account', id: 'p-c', label: 'Turn on Claude C' },
      { kind: 'sign_in', id: 'p-b', label: 'Sign in to Claude B' }] }, 'a fix this build does not know gets no button');
    assert.equal(T.switchRefusal({ code: 'agent_tool_not_installed', data: { account: 'Claude B' } }), "Claude B's tool is not installed on this Mac");
  } finally { w.close(); }
}

// ---------- The agent's own chat.
{
  const w = page(['ui.js', 'logos.js', 'plain-words.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js'], '<main id="host"></main>');
  try {
    const posted = [];
    const host = w.document.getElementById('host');
    const conv = new w.OverseerConversation(host, { post: m => posted.push(plain(m)) });
    conv.setRun({ run: { id: 'agent-1', status: 'failed', harness: 'claude', pending_requests: [] }, children: [] });
    let seq = 0;
    const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'agent-1', kind, ts: Date.now(), payload });
    const fixes = () => [...host.querySelectorAll('.none-usable-fix')].map(b => b.textContent);
    const retry = { action: 'retry', label: 'Retry later on the same account' };

    add('turn_started', { turn: { n: 1, prompt: 'write the API' } });
    add('error', { class: 'rate_limit', message: RAW, semantic_authority: true });
    add('turn_done', { ok: false, summary: RAW });
    add('trouble', { kind: 'limit', reason: "reached its account's usage limit", offers: [retry], none_usable: NONE });
    assert.equal(host.querySelectorAll('.error-block').length, 1, 'one card');
    assert.equal(host.querySelector('.none-usable-words').textContent, WORDS);
    assert.deepEqual(fixes(), LABELS);
    assert.doesNotMatch(host.textContent, /429|API Error/, 'no error text');

    const click = label => [...host.querySelectorAll('.none-usable-fix')].find(b => b.textContent === label).click();
    click('Turn on Client');
    assert.deepEqual(posted.pop(), { type: 'accountEnabled', runId: 'agent-1', kind: 'group', id: 'g-client', enabled: true });
    click('Turn on Claude C');
    assert.deepEqual(posted.pop(), { type: 'accountEnabled', runId: 'agent-1', kind: 'account', id: 'p-c', enabled: true });
    click('Sign in to Claude B');
    assert.deepEqual(posted.pop(), { type: 'signIn', profileId: 'p-b' });

    // The group is on now: the card is made again with an account to continue on, and the words go.
    add('trouble', { kind: 'limit', reason: "reached its account's usage limit", none_usable: null, refreshed: true, offers: [
      { action: 'continue', profile: 'p-e', harness: 'claude', name: 'Claude E', group: 'Client', own_group: false, label: 'Continue on Claude E (in Client)' }, retry] });
    assert.equal(host.querySelector('.none-usable'), null, 'nothing once an account can take it');
    assert.deepEqual(fixes(), []);
  } finally { w.close(); }
}

// ---------- The agent's limit card with no account to go on to: said once, and no row that cannot work.
{
  const w = page(['ui.js', 'logos.js', 'plain-words.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js'], '<main id="host"></main>');
  try {
    const host = w.document.getElementById('host');
    const conv = new w.OverseerConversation(host, { post: () => {} });
    conv.setRun({ run: { id: 'agent-1', status: 'failed', harness: 'claude', pending_requests: [] }, children: [] });
    let seq = 0;
    const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'agent-1', kind, ts: Date.now(), payload });
    const account = (id, name, more) => ({ id, name, words: name, provider: 'anthropic', harness: 'claude', group_id: 'work', enabled: true, installed: true, signed_in: false, ...more });
    const choices = { next: null, grouped: false, groups: [{ id: 'work', name: 'Work', enabled: true }],
      accounts: [account('p-a', 'Claude A', { current: true }), account('p-c', 'Claude C', { enabled: false }), account('p-b', 'Claude B')] };
    const lines = () => [...host.querySelectorAll('.limit-card > .text, .limit-card .none-usable-words')].map(x => x.textContent);
    const rows = () => [...host.querySelectorAll('.limit-choice-label')].map(x => x.textContent);

    add('turn_started', { turn: { n: 1, prompt: 'write the API' } });
    add('error', { class: 'rate_limit', message: RAW, semantic_authority: true });
    add('turn_done', { ok: false, summary: RAW });
    add('trouble', { kind: 'limit', reason: "reached its account's usage limit", offers: [], choices, none_usable: NONE });
    assert.equal(host.querySelector('.limit-card .error-head').textContent, 'Usage limit reached');
    assert.deepEqual(lines(), ['Claude A reached its usage limit.', WORDS], 'the limit, then once that no account can take it and what would help');
    assert.deepEqual(rows(), ['Wait for the reset', 'Use a local model'], 'no "Run it now on another account" while none can take it');
    assert.doesNotMatch(host.textContent, /allowed|may use|No other account is signed in/);

    // Claude B signed in: the words go, and the row to run it there is back.
    const usable = { ...choices, accounts: [choices.accounts[0], choices.accounts[1], account('p-b', 'Claude B', { signed_in: true })] };
    add('trouble', { kind: 'limit', reason: "reached its account's usage limit", offers: [], choices: usable, none_usable: null, refreshed: true });
    assert.deepEqual(lines(), ['Claude A reached its usage limit.']);
    assert.deepEqual(rows(), ['Wait for the reset', 'Run it now on another account', 'Use a local model']);
    assert.equal(host.querySelector('[data-choice="now"] .limit-choice-hint').textContent, '1 signed-in account');
  } finally { w.close(); }
}

// ---------- Overseer chat.
(async () => {
  const w = page(['ui.js', 'plain-words.js', 'account-groups-text.js', 'notice-model.js', 'notice-card.js', 'home.js'], '<main id="host"><div class="composer big" data-target="overseer"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div><div class="composer-foot"></div></main>');
  try {
    const posted = [];
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(plain(m)), getState: () => ({ runs: [], attention: [] }) });
    const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [], run_status: 'completed' };
    const trouble = none => ({ id: 'm-1', seq: 1, ts: Date.now() - 1000, source: 'system', text: "Checkout totals reached its account's usage limit.",
      card: { kind: 'trouble', trouble: 'limit', agent: 'agent-1', offers: [], ...(none ? { none_usable: none } : {}) } });
    const card = () => w.document.querySelector('.home-card[data-kind="trouble"]');

    home.session({ ...base, messages: [trouble(NONE)] });
    assert.equal(card().querySelector('.none-usable-words').textContent, WORDS);
    assert.deepEqual([...card().querySelectorAll('.none-usable-fix')].map(b => b.textContent), LABELS);
    const click = label => [...card().querySelectorAll('.none-usable-fix')].find(b => b.textContent === label).click();
    click('Turn on Client');
    assert.deepEqual(posted, [{ type: 'accountEnabled', kind: 'group', id: 'g-client', enabled: true }], 'the button turns the group on and does not open the agent');
    posted.length = 0;
    click('Turn on Claude C');
    assert.deepEqual(posted.pop(), { type: 'accountEnabled', kind: 'account', id: 'p-c', enabled: true });
    click('Sign in to Claude B');
    assert.deepEqual(posted.pop(), { type: 'overseerSignIn', profileId: 'p-b' });

    // The agent's limit notice bubbled here too: said once, in that bubble, with the same buttons and Open.
    const limit = w.OverseerNoticeModel.make({ id: 'limit:agent-1:0', run_id: 'agent-1', kind: 'out_of_usage', title: 'Checkout totals reached its usage limit, and no other account can take it right now' });
    home.notices([{ notice: limit, from: 'Checkout totals' }]);
    const bubble = () => w.document.querySelector('.home-notice[data-notice-id="limit:agent-1:0"]');
    assert.ok(card().classList.contains('carried'), 'the separate card gives way to the bubble');
    assert.equal(bubble().textContent.split('No other account can take').length, 2, 'that no account can take it is said once');
    assert.deepEqual([...bubble().querySelectorAll('button')].map(b => b.textContent), [...LABELS, 'Open Checkout totals']);
    posted.length = 0;
    [...bubble().querySelectorAll('.none-usable-fix')].find(b => b.textContent === 'Turn on Client').click();
    assert.deepEqual(posted, [{ type: 'accountEnabled', kind: 'group', id: 'g-client', enabled: true }]);
    home.notices([]);
    assert.ok(!card().classList.contains('carried'), 'with no bubble, the card says it');

    // Nothing to press: the words alone.
    home.session({ ...base, messages: [trouble({ words: 'No other account can take this agent right now. You can turn on or sign in to another account in Accounts, or add one.', fixes: [] })] });
    assert.match(card().querySelector('.none-usable-words').textContent, /in Accounts, or add one\.$/);
    assert.equal(card().querySelector('.none-usable-fixes'), null);

    // An account can take it: the card as it was.
    home.session({ ...base, messages: [trouble(null)] });
    assert.equal(card().querySelector('.none-usable-words'), null);
    // The page's observers have run before it closes.
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally { w.close(); }
  console.log("No usable account: the agent's card and Overseer chat say what the owner can do, once, with its buttons PASS");
})().catch(error => { console.error(error); process.exit(1); });
