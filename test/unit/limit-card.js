// B5: a usage limit is ONE card in the agent's own chat (not "Rate limited" plus an identical
// "Error"), says when the limit resets, and acts in place: Retry when it resets (scheduled and
// cancelable), one "Continue on <next account>" whose chevron opens the task's allowed set drawn
// like the Accounts tree, and Show the exact error (the harness's own words,
// only when asked). The buttons go once the agent moves on; a move by itself leaves no card.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const RAW = 'API Error: Request rejected (429) · rate limited';
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'logos.js', 'plain-words.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js']) window.eval(media(name));
  const posted = [];
  const host = window.document.getElementById('host');
  const conv = new window.OverseerConversation(host, { post: m => posted.push(JSON.parse(JSON.stringify(m))) });
  conv.setRun({ run: { id: 'agent-1', status: 'failed', harness: 'claude', pending_requests: [] }, children: [] });
  let seq = 0;
  const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'agent-1', kind, ts: Date.now(), payload });
  const cards = () => [...host.querySelectorAll('.error-block')];
  const buttons = () => [...host.querySelectorAll('.error-block button')].map(b => b.textContent || `[${b.getAttribute('aria-label')}]`);
  const MORE = '[Continue on another account this agent may use]';
  const click = label => { const b = [...host.querySelectorAll('.error-block button')].find(x => x.textContent === label); assert(b, `a "${label}" button in ${JSON.stringify(buttons())}`); b.click(); };

  // A limit with no reset time: the harness's error, then its result with the same words.
  add('turn_started', { turn: { n: 1, prompt: 'write the API' } });
  add('error', { class: 'rate_limit', message: RAW, semantic_authority: true });
  add('error', { class: 'other', message: RAW, semantic_authority: false });
  add('turn_done', { ok: false, summary: RAW });
  assert.equal(cards().length, 1, 'one card for one limit, not "Rate limited" and "Error"');
  assert.match(cards()[0].textContent, /usage limit/);
  assert.equal(cards()[0].querySelector('.error-head').textContent, 'Usage limit reached', 'one title for the limit');
  assert.doesNotMatch(host.textContent, /429|API Error|rate_limit/, 'the exact error stays folded');
  add('trouble', { kind: 'limit', reason: "reached its account's usage limit", offers: [
    { action: 'continue', profile: 'work', harness: 'claude', label: 'Continue on Work' },
    { action: 'retry', label: 'Retry later on the same account' }] });
  assert.deepEqual(buttons(), ['Retry now', 'Continue on Work', MORE, 'Show the exact error'], 'no reset known: a retry now');
  click('Show the exact error');
  assert.equal(host.querySelector('.limit-exact').textContent, RAW, "the harness's exact words, once");
  assert.equal(host.querySelector('.limit-show-exact').getAttribute('aria-expanded'), 'true');
  click('Continue on Work');
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'continue', profile: 'work', harness: 'claude' });
  // The Mac's own login and another harness read as the Accounts view says them (AC-235, AC-245).
  add('trouble', { kind: 'limit', reason: 'x', offers: [
    { action: 'continue', profile: 'system-claude', harness: 'claude', label: 'Continue on claude (existing login)' },
    { action: 'continue', profile: 'system-codex', harness: 'codex', label: 'Continue on codex (existing login)' }] });
  assert.deepEqual(buttons().filter(b => b.startsWith('Continue') || b === MORE), ["Continue on this computer's sign-in", MORE], 'one button, never one per account');
  assert.doesNotMatch(host.textContent, /default login/, 'no hard-coded "Mac\'s default login"');

  // The next turn: the limit says when it resets (as its meter or words gave it).
  const resets = Date.now() + 2 * 3600000 + 5 * 60000;
  add('turn_started', { turn: { n: 2, prompt: 'write the API' } });
  assert(!buttons().includes('Continue on Work'), 'the first card is settled once the agent moves on');
  const words = "You've hit your limit · resets 5pm";
  add('error', { class: 'quota', message: 'Claude reported that this account reached its usage limit', semantic_authority: true, resets_at_ms: resets });
  add('error', { class: 'rate_limit', message: words, semantic_authority: true, resets_at_ms: resets, resets_text: '5pm' });
  add('error', { class: 'other', message: words, semantic_authority: false });
  add('turn_done', { ok: false, summary: words });
  const second = cards()[1];
  assert.equal(cards().length, 2, 'one card for this turn too');
  assert.equal(second.querySelector('.error-head').textContent, 'Usage limit reached');
  assert.match(second.querySelector('.limit-reset').textContent, /^Resets at .+ \(in 2h \d+m\)$/);
  add('trouble', { kind: 'limit', reason: "reached its account's usage limit; it resets 5pm", resets_at_ms: resets, offers: [
    { action: 'continue', profile: 'work', harness: 'claude', label: 'Continue on Work' }] });
  const secondButtons = [...second.querySelectorAll('button')].map(b => b.textContent);
  assert.deepEqual(secondButtons.map(b => b || MORE), ['Retry when it resets', 'Continue on Work', MORE, 'Show the exact error']);
  [...second.querySelectorAll('button')].find(b => b.textContent === 'Retry when it resets').click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'retry_at', at_ms: resets });
  add('limit_retry', { state: 'scheduled', at_ms: resets });
  assert.match(second.querySelector('.limit-scheduled').textContent, /^Retries at /);
  [...second.querySelectorAll('button')].find(b => b.textContent === 'Cancel retry').click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'cancel_retry' });
  add('limit_retry', { state: 'cancelled' });
  assert.deepEqual([...second.querySelectorAll('button')].map(b => b.textContent || MORE), ['Retry when it resets', 'Continue on Work', MORE, 'Show the exact error']);
  [...second.querySelectorAll('button')].find(b => b.textContent === 'Show the exact error').click();
  assert.equal(second.querySelector('.limit-exact').textContent, `Claude reported that this account reached its usage limit\n${words}`, 'each of its words once');
  // Sent at the reset: the card's actions are done.
  add('limit_retry', { state: 'scheduled', at_ms: resets });
  add('limit_retry', { state: 'sent' });
  assert.deepEqual([...second.querySelectorAll('button')].map(b => b.textContent), ['Hide the exact error']);

  // The daemon's choices: the next account by Continuity's own path, and the
  // task's allowed set as the Accounts tree draws it: groups, then providers, then accounts.
  const choices = { grouped: true, next: { profile: 'w-codex', harness: 'codex-app', group: 'Work', account: 'ChatGPT Work' },
    groups: [{ id: 'work', name: 'Work', enabled: true }, { id: 'personal', name: 'Personal', enabled: true }],
    accounts: [
      { id: 'w-claude', name: 'Claude Work', provider: 'anthropic', harness: 'claude', group_id: 'work', enabled: true, installed: true, signed_in: false, current: true },
      { id: 'w-codex', name: 'ChatGPT Work', provider: 'openai', harness: 'codex', group_id: 'work', enabled: true, installed: true, signed_in: true, next: true },
      { id: 'w-codex-2', name: 'ChatGPT Spare', provider: 'openai', harness: 'codex', group_id: 'work', enabled: false, installed: true, signed_in: false },
      { id: 'p-claude', name: 'Claude Home', provider: 'anthropic', harness: 'claude', group_id: 'personal', enabled: true, installed: true, signed_in: true },
      { id: 'p-out', name: 'ChatGPT Old', provider: 'openai', harness: 'codex', group_id: 'personal', enabled: true, installed: true, signed_in: false }] };
  add('turn_started', { turn: { n: 3, prompt: 'write the API' } });
  add('error', { class: 'quota', message: 'Claude reported that this account reached its usage limit', semantic_authority: true, resets_at_ms: resets });
  add('turn_done', { ok: false, summary: 'limit' });
  add('trouble', { kind: 'limit', reason: 'x', resets_at_ms: resets, offers: [{ action: 'continue', profile: 'p-claude', harness: 'claude', label: 'Continue on Claude Home' }], choices });
  const third = cards()[2];
  const thirdButtons = () => [...third.querySelectorAll('button')].map(b => b.textContent || `[${b.getAttribute('aria-label')}]`);
  assert.deepEqual(thirdButtons(), ['Retry when it resets', 'Continue on Work · ChatGPT Work', MORE, 'Show the exact error'], 'two controls: the retry and one split button');
  assert.equal(third.querySelectorAll('.split-btn').length, 1);
  third.querySelector('.limit-continue').click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'continue', profile: 'w-codex', harness: 'codex-app' }, 'the main part continues on the next account');
  delete conv.limitCard.pending; conv.renderError(conv.limitCard);
  third.querySelector('.limit-continue-more').click();
  const select = window.document.querySelector('.atree-popup');
  assert(select, 'the chevron opens the select');
  const rows = [...select.querySelectorAll('.atree-row')].map(r => `${'  '.repeat(Number(r.getAttribute('aria-level')) - 1)}${r.querySelector('.atree-check') ? (r.querySelector('.atree-check').getAttribute('aria-checked') === 'true' ? '[x] ' : '[ ] ') : ''}${r.querySelector('.atree-label').textContent}${r.querySelector('.atree-desc') ? ' | ' + r.querySelector('.atree-desc').textContent : ''}${r.classList.contains('pickable') ? ' [pick]' : ''}${r.getAttribute('aria-selected') === 'true' ? ' *' : ''}${r.classList.contains('dim') ? ' (dim)' : ''}`);
  assert.deepEqual(rows, [
    '[x] Work',
    '  ChatGPT',
    '    [x] ChatGPT Work [pick] *',
    '    [ ] ChatGPT Spare (dim)',
    '  Claude',
    '    [x] Claude Work | reached its usage limit (dim)',
    '[x] Personal',
    '  ChatGPT',
    '    [x] ChatGPT Old | Not signed in (dim)',
    '  Claude',
    '    [x] Claude Home [pick]',
  ], "the task's allowed set as the one accounts tree draws it: a checkbox on every group and account, no on/off words; off and signed-out accounts dimmed");
  // A group folds and unfolds.
  select.querySelector('.atree-row[aria-level="1"] .atree-twistie').click();
  assert.equal(window.document.querySelectorAll('.atree-popup .atree-row').length, 6, 'Work folded: its five rows are hidden');
  window.document.querySelector('.atree-popup .atree-row[aria-level="1"] .atree-twistie').click();
  assert.equal(window.document.querySelectorAll('.atree-popup .atree-row').length, 11, 'and unfolded again');
  // An account's own checkbox is its switch, as in the Accounts side bar.
  window.document.querySelector('.atree-popup .atree-row[data-row="profile:w-codex-2"] .atree-check').click();
  assert.deepEqual(posted.pop(), { type: 'accountEnabled', runId: 'agent-1', kind: 'account', id: 'w-codex-2', enabled: true });
  window.document.getElementById('limit-pick-w-codex-2').click();
  assert(window.document.querySelector('.atree-popup'), 'a dimmed account is not picked (the select stays open)');
  window.document.getElementById('limit-pick-p-claude').click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'continue', profile: 'p-claude', harness: 'claude' }, 'picking one moves there');
  assert(!window.document.querySelector('.atree-popup'), 'the select closes on a pick');
  // The full tree setting lists every provider under each group, as the Accounts view does.
  window.document.body.dataset.accountsTree = 'full';
  delete conv.limitCard.pending; conv.renderError(conv.limitCard);
  third.querySelector('.limit-continue-more').click();
  assert.deepEqual([...window.document.querySelectorAll('.atree-popup .atree-provider .atree-label')].map(x => x.textContent), ['ChatGPT', 'Claude', 'OpenCode', 'ChatGPT', 'Claude', 'OpenCode']);
  window.OverseerAccountTree.close();
  delete window.document.body.dataset.accountsTree;

  // Nothing in the set is available: ONE card that says so and when the limit
  // resets, with four choices, waiting for the reset first and chosen (Overseer retries then).
  const resetAt = Date.now() + 3 * 3600000;
  add('turn_started', { turn: { n: 4, prompt: 'write the API' } });
  add('error', { class: 'quota', message: 'Claude reported that this account reached its usage limit', semantic_authority: true, resets_at_ms: resetAt });
  add('turn_done', { ok: false, summary: 'limit' });
  const outside = { id: 'p-codex', name: 'ChatGPT P', words: 'ChatGPT P', provider: 'openai', harness: 'codex', group_id: 'personal', enabled: true, installed: true, signed_in: true, outside: true };
  add('trouble', { kind: 'limit', reason: 'x', offers: [], resets_at_ms: resetAt, choices: { grouped: true, next: null,
    groups: [{ id: 'work', name: 'Work', enabled: true, allowed: true }, { id: 'personal', name: 'Personal', enabled: true, allowed: false }],
    accounts: [{ ...choices.accounts[0], words: 'Claude Work' }, choices.accounts[2], outside], why: 'No other account this task may use (in Work) is on.' } });
  add('limit_retry', { state: 'scheduled', at_ms: resetAt, default: true });
  const fourth = cards()[3];
  assert.equal(fourth.querySelector('.error-head').textContent, 'No allowed account is available', 'it says no allowed account is available');
  assert.match(fourth.querySelector('.text').textContent, /^Claude Work reached its usage limit/);
  assert.match(fourth.querySelector('.limit-reset').textContent, /^Resets at /, 'and when the limit resets');
  const options = [...fourth.querySelectorAll('.limit-choice')];
  assert.deepEqual(options.map(b => b.querySelector('.limit-choice-label').textContent), ['Wait for the reset', 'Run it now on another account', 'Allow another group', 'Use a local model']);
  assert.equal(options[0].getAttribute('aria-pressed'), 'true', 'waiting is the default');
  assert.match(options[0].textContent, /Overseer retries at /);
  assert(!fourth.querySelector('.limit-none') && !fourth.querySelector('.limit-retry'), 'no second set of buttons');
  assert.equal(host.querySelectorAll('.turn-retry').length, 0, "the failed turn's own Retry gives way to the card's choices");
  // Run it now: the one accounts tree, accounts outside the task's groups too; picking one allows it.
  options[1].click();
  assert(window.document.querySelector('.atree-popup'), 'the select opens');
  window.document.getElementById('limit-pick-p-codex').click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'continue', profile: 'p-codex', harness: 'codex', allow: true }, 'an account outside the set is allowed as it is picked');
  delete conv.limitCard.pending; conv.renderError(conv.limitCard);
  // Allow another group: the groups this task may not use yet.
  [...cards()[3].querySelectorAll('.limit-choice')][2].click();
  const groupItem = window.document.getElementById('limit-group-personal');
  assert(groupItem, 'Personal is offered');
  groupItem.click();
  assert.deepEqual(posted.pop(), { type: 'limitAction', runId: 'agent-1', action: 'allow_group', group: 'personal' });
  delete conv.limitCard.pending; conv.renderError(conv.limitCard);
  [...cards()[3].querySelectorAll('.limit-choice')][3].click();
  assert.deepEqual(posted.pop(), { type: 'continuity', action: 'handoff', to: 'local' }, 'a local model');

  // Continuity on: the task moved by itself, so no card stays; the line says where it went.
  add('turn_started', { turn: { n: 5, prompt: 'write the API' } });
  add('error', { class: 'quota', message: 'Claude reported that this account reached its usage limit', semantic_authority: true });
  const before = cards().length;
  add('account_switch', { from: { group: 'Work', account: 'Claude Work' }, to: { group: 'Work', account: 'ChatGPT Work' }, reason: 'limit', why: 'its account reached its usage limit' });
  assert.equal(cards().length, before - 1, 'no card for a limit the task moved past by itself');
  // Every switch is one card in Continuity's colors: "Continuity", then
  // "Switched this agent to <logo> <account>"; from which account and why are its tooltip.
  const sw = [...host.querySelectorAll('.account-switch')].pop();
  assert(sw.classList.contains('switch-card') && sw.querySelector('.cont-mark'), 'the Continuity mark');
  assert.equal(sw.querySelector('.switch-title').textContent, 'Continuity');
  assert.equal(sw.querySelector('.switch-line').textContent, 'Switched this agent toWork · ChatGPT Work');
  assert(sw.querySelector('.switch-account svg, .switch-account img, .switch-account .codicon'), "the account's logo");
  assert.equal(sw.title, 'Switched this agent to Work · ChatGPT Work (was Work · Claude Work): its account reached its usage limit');
  console.log('limit card: one card, its reset, retry when it resets, one Continue button with the allowed set as a tree, the exact error PASS');
} finally {
  dom.window.close();
}
