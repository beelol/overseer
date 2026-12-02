// The owner's report, as home renders it (no VS Code, no daemon): Overseer's own run
// asked to use Glob outside its scratch folder and the chat said "Overseer is still thinking" with
// the typing dots for 19 minutes, with no card to answer.
//   - a permission Overseer's run waits on is a card with the agents' choices (Allow, Allow for
//     this session when offered, Deny), answered through the same path;
//   - the stage says "Waiting for your permission: <tool> <target>" and the dots stop;
//   - a run that has gone quiet says "Overseer isn't responding", offers Stop and Retry, no dots.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

const dom = new JSDOM('<body><main id="host"><div class="composer big" data-target="overseer"><textarea id="task"></textarea><div class="composer-row"><button id="start"></button></div></div></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.scrollIntoView = function () {};
for (const name of ['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'home.js']) w.eval(media(name));
try {
  const posted = [];
  const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(m), getState: () => ({ runs: [], attention: [] }) });
  const $ = sel => w.document.querySelector(sel);
  const owner = { id: 'm-1', seq: 1, ts: Date.now() - 60000, source: 'owner', surface: 'vscode', text: 'Which projects have a package.json?' };
  const base = { id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [], messages: [owner] };
  const stage = () => $('.home-msg[data-id="m-1"] .req-stage');

  // Working: thinking, with the dots.
  home.session({ ...base, run_status: 'running', waiting_on: null, quiet: null });
  assert.equal(stage().dataset.stage, 'thinking');
  assert.ok($('.home-typing'), 'the dots while Overseer works');

  // Its run asks to use Glob outside its folder (a typed native request).
  const waiting_on = { kind: 'permission', typed: true, run_id: 'r-ov', request_key: 'req-1', revision: 1, family: 'tool', tool: 'Glob', target: '*/package.json',
    choices: [{ key: 'choice-0', effect: 'allow_once', label: 'Allow once' }, { key: 'choice-1', effect: 'policy_amendment', label: 'Apply the offered native tool policy' }, { key: 'choice-2', effect: 'deny', label: 'Decline' }] };
  home.session({ ...base, run_status: 'waiting_for_user', waiting_on, quiet: null });
  assert.equal(stage().textContent, 'Waiting for your permission: Glob */package.json', 'says what it waits on');
  assert.equal(stage().dataset.stage, 'waiting');
  assert.notEqual(stage().textContent, 'Overseer is still thinking');
  assert.equal($('.home-typing'), null, 'the dots stop');
  assert.match($('#home-progress').textContent, /Waiting for your permission: Glob \*\/package\.json/);
  const card = $('.home-own-request');
  assert.ok(card, 'a permission card in the conversation');
  assert.match(card.textContent, /Overseer asks to use Glob \*\/package\.json/);
  const buttons = [...card.querySelectorAll('.perm-actions button')].map(b => b.textContent);
  assert.deepEqual(buttons, ['Allow', 'Allow for this session', 'Deny'], 'the agents\' choices');
  card.querySelector('[data-permission="deny"]').click();
  assert.deepEqual(posted.pop(), { type: 'overseerPermission', runId: 'r-ov', requestKey: 'req-1', revision: 1, choiceKey: 'choice-2' }, 'answered through run.request.answer');
  assert.ok([...card.querySelectorAll('button')].every(b => b.disabled), 'one answer');
  // Answered: the card goes and Overseer works again.
  home.session({ ...base, run_status: 'running', waiting_on: null, quiet: null });
  assert.equal($('.home-own-request'), null, 'the card goes once answered');
  assert.equal(stage().dataset.stage, 'thinking');

  // The boolean transport: the agents' Allow once / Allow for this session / Deny buttons.
  home.session({ ...base, run_status: 'waiting_for_user', quiet: null, waiting_on: { kind: 'permission', typed: false, run_id: 'r-ov', request_id: 'perm-9', tool: 'Bash', target: 'ls ~/projects', always: { label: 'ls' } } });
  assert.equal(stage().textContent, 'Waiting for your permission: Bash ls ~/projects');
  $('.home-own-request [data-permission="allow"]').click();
  assert.deepEqual(posted.pop(), { type: 'overseerPermission', runId: 'r-ov', requestId: 'perm-9', allow: true, always: false });

  // Nothing for three minutes, nothing waiting, no tool running: not responding.
  home.session({ ...base, run_status: 'running', waiting_on: null, quiet: { since_ms: Date.now() - 200000, quiet_ms: 200000 } });
  assert.equal(stage().textContent, "Overseer isn't responding");
  assert.equal($('.home-typing'), null, 'no dots when it is not responding');
  assert.equal($('.home-own-request'), null);
  const retry = $('.home-msg[data-id="m-1"] .req-retry'), stop = $('.home-msg[data-id="m-1"] .req-stop');
  assert.ok(retry && !retry.hidden, 'Retry offered');
  assert.ok(stop && !stop.hidden, 'Stop offered');
  assert.equal($('#home-stop').hidden, false, 'the message box\'s Stop too');
  stop.click();
  assert.deepEqual(posted.pop(), { type: 'overseerStop' });
  retry.click();
  assert.deepEqual(posted.pop(), { type: 'overseerRetry', id: 'm-1', stalled: true }, 'Retry stops the stalled turn first, then sends again');
  console.log('PASS home: Overseer\'s own permission card, "Waiting for your permission", and "isn\'t responding" with Stop and Retry');
} finally { w.close(); }
