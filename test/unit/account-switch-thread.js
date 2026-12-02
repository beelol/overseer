// Owner A switch inside one agent keeps the task's run, so its chat is
// one thread: the earlier conversation, one line naming what was turned off, then the new reply,
// with no "Open it" and no handoff brief. Labels follow the run's account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'logos.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) window.eval(media(name));
  const host = window.document.getElementById('host');
  const conv = new window.OverseerConversation(host, { post: () => {} });
  conv.setRun({ run: { id: 'r-1', status: 'completed', harness: 'codex', pending_requests: [] }, children: [] });
  let seq = 0;
  const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'r-1', kind, ts: Date.now(), payload });
  add('turn_started', { turn: { n: 1, prompt: 'Reply with exactly the word OK.' } });
  add('output', { role: 'assistant', text: 'OK one' });
  add('turn_done', { ok: true });
  // The daemon's switch in place: one line on the same run, then the owner's message is its next turn.
  add('account_switch', { from: { group: 'Personal', account: 'ChatGPT A' }, to: { group: 'Work', account: 'ChatGPT B' }, reason: 'account_group_off', why: "its account can't be used now", off: 'ChatGPT A', same_run: true });
  add('turn_started', { turn: { n: 2, prompt: 'And again' } });
  add('output', { role: 'assistant', text: 'OK two' });
  add('turn_done', { ok: true });
  const text = [...host.querySelectorAll('.msg, .sys')].map(e => e.textContent);
  const at = re => text.findIndex(t => re.test(t));
  // The switch card: "Continuity", then "Switched this agent to <logo> <account>";
  // from which account and why are its tooltip.
  const card = [...host.querySelectorAll('.account-switch')].pop();
  assert.equal(card.textContent, 'ContinuitySwitched this agent toWork · ChatGPT B');
  assert.equal(card.title, 'Switched this agent to Work · ChatGPT B (was Personal · ChatGPT A): ChatGPT A was turned off');
  assert(at(/OK one/) >= 0 && at(/OK one/) < at(/^Continuity/) && at(/^Continuity/) < at(/OK two/), JSON.stringify(text));
  // Earlier reply, its Done, then the line, then the next turn.
  const line = host.querySelector('.account-switch');
  const firstTurn = host.querySelectorAll('section.turn')[0], secondTurn = host.querySelectorAll('section.turn')[1];
  assert.equal(line.previousElementSibling, firstTurn, 'the line comes after the earlier turn and its footer');
  assert.equal(line.nextElementSibling, secondTurn, 'and before the next turn');
  assert.equal(host.querySelectorAll('[data-continuity="open"]').length, 0, 'no "Open it"');
  assert.doesNotMatch(host.textContent, /You are continuing a task|continues in another agent/);
  // A group that was turned off is named instead of the account.
  add('account_switch', { from: { group: 'Work', account: 'ChatGPT B' }, to: { group: 'Client', account: 'ChatGPT C' }, reason: 'account_group_off', off: 'Work', same_run: true });
  assert.equal([...host.querySelectorAll('.account-switch')].pop().title, 'Switched this agent to Client · ChatGPT C (was Work · ChatGPT B): Work was turned off');
  // Another agent's account: the same card on the same thread, with that agent's logo.
  add('account_switch', { from: { group: 'Client', account: 'ChatGPT C', harness: 'codex' }, to: { group: 'Client', account: 'Claude D', harness: 'claude' }, reason: 'owner', why: 'you moved it', same_run: true });
  const other = [...host.querySelectorAll('.account-switch')].pop();
  assert.equal(other.textContent, 'ContinuitySwitched this agent toClient · Claude D');
  assert.equal(host.querySelectorAll('[data-continuity="open"]').length, 0, 'still no "Open it"');
  // From a local model to a cloud account: the same card, the same words,
  // never "back", with no buttons.
  add('account_switch', { from: { group: 'Personal', account: 'Local models', harness: 'opencode-serve' }, to: { group: 'Work', account: 'ChatGPT B', harness: 'codex', label: 'Codex' }, reason: 'back', why: 'a cloud account was available again' });
  const back = [...host.querySelectorAll('.account-switch')].pop();
  assert.equal(back.textContent, 'ContinuitySwitched this agent toWork · ChatGPT B');
  assert.equal(back.dataset.back, undefined);
  assert.equal(back.querySelectorAll('button').length, 0, 'it only reports');
  assert.ok(back.querySelector('.cont-mark') && back.classList.contains('switch-card'), 'the Continuity mark, the switch card');
  assert.doesNotMatch(host.textContent, /Switched this agent back/);
  assert.doesNotMatch(host.textContent, /Back online|Switch back|Stay here/);
  console.log('account switch thread: one thread, the switch line, the reply in place PASS');
} finally {
  dom.window.close();
}
