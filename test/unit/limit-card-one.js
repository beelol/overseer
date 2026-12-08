// One usage-limit card: a Codex turn that Continuity parks on its usage limit
// showed two cards, "Usage limit reached" and "Waiting for account allowance" with four plain
// buttons. The limit is now the turn's one card, with the daemon's choices and reset: with no
// allowed account available it says so and offers the wait for the reset (chosen), another account
// (outside the task's groups too), another group or a local model; with one available, its one
// "Continue on <next>". Never a second waiting card. An expired wait keeps its own card.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
// Codex 0.174.0's (and 0.165.0-alpha.1.2's) own words for a Pro plan's usage limit (fixtures/recorded-accounts/README.md).
const CODEX = 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:05 PM.';
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'logos.js', 'plain-words.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) window.eval(media(name));
  const posted = [];
  const host = window.document.getElementById('host');
  const conv = new window.OverseerConversation(host, { post: m => posted.push(JSON.parse(JSON.stringify(m))) });
  conv.setRun({ run: { id: 'codex-1', status: 'running', harness: 'codex', pending_requests: [] }, children: [] });
  let seq = 0;
  const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'codex-1', kind, ts: Date.now(), payload });
  const resets = Date.now() + 2 * 3600000;
  const accounts = [
    { id: 'w-a', name: 'ChatGPT A', words: 'ChatGPT A', provider: 'openai', harness: 'codex', group_id: 'work', enabled: true, installed: true, signed_in: false, current: true },
    { id: 'w-b', name: 'ChatGPT B', words: 'ChatGPT B', provider: 'openai', harness: 'codex', group_id: 'work', enabled: false, installed: true, signed_in: false },
    { id: 'p-p', name: 'ChatGPT P', words: 'ChatGPT P', provider: 'openai', harness: 'codex', group_id: 'personal', enabled: true, installed: true, signed_in: true, outside: true },
    { id: 'p-c', name: 'Claude P', words: 'Claude P', provider: 'anthropic', harness: 'claude', group_id: 'personal', enabled: true, installed: true, signed_in: true, outside: true }];
  const groups = [{ id: 'personal', name: 'Personal', enabled: true, allowed: false }, { id: 'work', name: 'Work', enabled: true, allowed: true }];
  const noneFree = { next: null, grouped: true, groups, accounts, why: 'No other account this task may use (in Work) is on.' };

  // Codex's turn ends on its limit; Continuity parks it (the daemon's status event, then its record).
  add('turn_started', { turn: { n: 1, prompt: 'write the API' } });
  add('error', { class: 'quota', message: CODEX, semantic_authority: true, resets_at_ms: resets });
  add('status', { status: 'waiting_for_connection', kind: 'quota', provider: 'openai', reason: `OpenAI reached its usage limit: ${CODEX}` });
  conv.setRun({ run: { id: 'codex-1', status: 'waiting_for_connection', harness: 'codex', pending_requests: [] }, children: [] });
  window.OverseerContinuity.set({ settings: { enabled: true, retryForHours: 36 }, waiting: [{ run_id: 'codex-1', kind: 'quota', provider: 'openai', reason: 'OpenAI reached its usage limit', since_ms: Date.now(), next_ms: Date.now() + 60000, offers: [],
    limit: { choices: noneFree, resets_at_ms: resets, resets_text: null, retry_at_ms: resets } }] });
  assert.equal(host.querySelectorAll('.cont-card').length, 0, 'no "Waiting for account allowance" card beside it');
  assert.doesNotMatch(host.textContent, /Waiting for account allowance|Allowed accounts|Local models/);
  const cards = [...host.querySelectorAll('.error-block')];
  assert.equal(cards.length, 1, 'one card');
  const card = cards[0];
  assert.equal(card.querySelector('.error-head').textContent, 'No allowed account is available');
  assert.match(card.querySelector('.text').textContent, /^ChatGPT A reached its usage limit, and no other account it may use is available\.$/);
  assert.match(card.querySelector('.limit-reset').textContent, /^Resets at .* \(in [12]h \d+m\)$/);
  const options = [...card.querySelectorAll('.limit-choice')];
  assert.deepEqual(options.map(b => b.querySelector('.limit-choice-label').textContent), ['Wait for the reset', 'Run it now on another account', 'Allow another group', 'Use a local model']);
  assert.equal(options[0].getAttribute('aria-pressed'), 'true', 'waiting for the reset is the default');
  assert.match(options[0].querySelector('.limit-choice-hint').textContent, /^Overseer retries at /);
  assert.match(options[1].querySelector('.limit-choice-hint').textContent, /^2 signed-in accounts; picking one allows it for this agent$/);
  assert.equal(options[2].querySelector('.limit-choice-hint').textContent, 'Personal');
  // The select is the one accounts tree, with the accounts outside the task's groups (Personal).
  options[1].click();
  const labels = [...window.document.querySelectorAll('.atree-popup .atree-label')].map(x => x.textContent);
  assert(labels.includes('ChatGPT P') && labels.includes('Claude P') && labels.includes('Personal') && labels.includes('Work'), labels.join(', '));
  window.document.getElementById('limit-pick-p-c').click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'codex-1', action: 'continue', profile: 'p-c', harness: 'claude', allow: true }, 'another agent\'s account, allowed as it is picked');
  // The same record again (a countdown refresh) changes nothing: an open select would stay open.
  const drawn = host.querySelector('.limit-card');
  delete conv.limitCard.pending; conv.renderError(conv.limitCard);
  window.OverseerContinuity.set(window.OverseerContinuity.data());
  assert.equal(host.querySelector('.limit-card'), drawn);

  // An available account in the allowed set (Continuity off): the one card's "Continue on <next>", still
  // never a waiting card beside it.
  const free = { ...noneFree, next: { profile: 'w-b', harness: 'codex', group: 'Work', account: 'ChatGPT B' }, accounts: accounts.map(a => a.id === 'w-b' ? { ...a, enabled: true, signed_in: true, next: true } : a) };
  window.OverseerContinuity.set({ settings: { enabled: false, retryForHours: 36 }, waiting: [{ run_id: 'codex-1', kind: 'quota', provider: 'openai', reason: 'x', since_ms: Date.now(), next_ms: Date.now() + 60000,
    offers: [{ to: 'openai', label: 'Codex', account: 'ChatGPT B' }], limit: { choices: free, resets_at_ms: resets, retry_at_ms: resets } }] });
  assert.equal(host.querySelectorAll('.cont-card').length, 0);
  assert.equal(host.querySelectorAll('.error-block').length, 1);
  const cont = host.querySelector('.limit-continue');
  assert.equal(cont.textContent, 'Continue on Work · ChatGPT B');
  cont.click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'codex-1', action: 'continue', profile: 'w-b', harness: 'codex' }, 'inside the allowed set: nothing to allow');

  // The wait ends (the turn went again at the reset): the card's choices go.
  add('turn_started', { turn: { n: 1, prompt: 'write the API' } });
  window.OverseerContinuity.set({ settings: { enabled: true }, waiting: [] });
  conv.setRun({ run: { id: 'codex-1', status: 'running', harness: 'codex', pending_requests: [] }, children: [] });
  assert.equal(host.querySelectorAll('.limit-choice, .limit-continue').length, 0, 'settled once the agent moves on');
  // A chat that never reads Continuity's inventory (an agent's own view) draws the same one card
  // from the wait's own events, which carry the card's choices and reset.
  const host2 = window.document.createElement('main'); window.document.body.append(host2);
  const conv2 = new window.OverseerConversation(host2, { post: () => {} });
  conv2.setRun({ run: { id: 'codex-2', status: 'running', harness: 'codex', pending_requests: [] }, children: [] });
  window.OverseerContinuity.set(null);
  const add2 = (kind, payload) => conv2.add({ seq: ++seq, run_id: 'codex-2', kind, ts: Date.now(), payload });
  add2('turn_started', { turn: { n: 1, prompt: 'write the API' } });
  add2('error', { class: 'quota', message: CODEX, semantic_authority: true, resets_at_ms: resets });
  add2('status', { status: 'waiting_for_connection', kind: 'quota', provider: 'openai', reason: 'x', limit: { choices: noneFree, resets_at_ms: resets, retry_at_ms: resets } });
  add2('retry', { attempt: 1, sending: false, next_in_ms: 60000, kind: 'quota', provider: 'openai', reason: 'x', offers: [], limit: { choices: noneFree, resets_at_ms: resets, retry_at_ms: resets } });
  assert.equal(host2.querySelectorAll('.cont-card').length, 0, 'no waiting card from the events either');
  assert.equal(host2.querySelector('.limit-card .error-head')?.textContent, 'No allowed account is available');
  assert.equal(host2.querySelectorAll('.limit-choice').length, 4);
  console.log('limit card one: a parked Codex limit is one card, none available or one available, never a waiting card beside it PASS');
} finally {
  dom.window.close();
}
