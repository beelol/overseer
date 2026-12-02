// A route pick (the daemon's `auto_decision`) is one Notice card in that agent's chat, drawn by the one
// renderer: "Sent the browser check to gpt-6-luna (low) on Personal" with route
// picking's reason, what it rests on (allowance, expected use) and the routes left out below it.
// Run: node test/unit/notice-route-card.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' }); const w = dom.window;
try {
  for (const f of ['ui.js', 'logos.js', 'notice-model.js', 'notice-card.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) w.eval(media(f));
  const conv = new w.OverseerConversation(w.document.getElementById('host'), { post: () => {} });
  conv.setRun({ run: { id: 'r-1', status: 'running', harness: 'codex-app', pending_requests: [] }, children: [],
    accountMenu: { group: 'Personal', accounts: [{ id: 'p-personal', name: 'ChatGPT A', short: 'ChatGPT A', group: 'Personal' }] } });
  let seq = 0; const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'r-1', kind, ts: 1, payload });
  const luna = { id: 'p-personal/gpt-6-luna/low', profile_id: 'p-personal', provider: 'openai', model: 'gpt-6-luna', effort: 'low', harness: 'codex-app', quota: 'unknown', fit: 'unknown' };
  const sol = { id: 'p-personal/gpt-6.1-sol/medium', profile_id: 'p-personal', model: 'gpt-6.1-sol', effort: 'medium' };
  add('turn_started', { turn: { n: 1, prompt: 'check the login page' } });
  add('auto_decision', { decision: { work_unit_id: 'browser-1', selected: luna.id, reason: 'cold_start_consumption_unknown', basis: 'lowest_rate_in_tier',
    exclusions: [{ route_id: sol.id, reason: 'insufficient_capability' }] }, selected_route: luna,
    requirements: { min_tier: 'light', task_class: 'browser_check' }, selection_input: { work: { min_tier: 'light', task_class: 'browser_check' }, routes: [luna, sol] } });
  const cards = [...w.document.querySelectorAll('.auto-decision')];
  assert.equal(cards.length, 1, 'one card per pick');
  const card = cards[0];
  assert(card.classList.contains('notice-card') && card.classList.contains('notice-routed'), 'a Notice card, of its own kind');
  assert.equal(card.dataset.noticeKind, 'routed'); assert.equal(card.dataset.noticeResolved, 'done');
  assert.equal(card.querySelector('.notice-title').textContent, 'Sent the browser check to gpt-6-luna (low) on Personal · ChatGPT A');
  assert.equal(card.querySelector('.notice-line').textContent, 'a bounded check, the cheapest fit; how much it will use is not known yet');
  assert.equal(card.querySelector('.auto-decision-detail').textContent, 'Codex · openai · Allowance: unknown · Expected use: uncalibrated');
  assert.match(card.querySelector('details').textContent, /1 alternative excluded.*gpt-6\.1-sol · medium: below the required capability/);
  assert.equal(card.querySelectorAll('button').length, 0, 'nothing to answer');
  assert(!/Notice|Auto chose/.test(card.textContent), 'no "Notice" word, and route picking is not called Auto');
  console.log("a route pick: one Notice card in the agent's chat: PASS");
} finally {
  dom.window.close();
}
