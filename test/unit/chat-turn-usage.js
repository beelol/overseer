// Codex reports a thread's cumulative total and the last model call on each update.
// A turn's footer must only include its own model calls, even after a long earlier turn.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const file of ['ui', 'logos', 'plain-words', 'markdown', 'account-groups-text', 'account-tree',
    'notice-model', 'notice-card', 'conversation-text', 'continuity-text', 'continuity', 'conversation']) {
    window.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/media', file + '.js'), 'utf8'));
  }
  const root = window.document.querySelector('main');
  const view = new window.OverseerConversation(root, { post() {} });
  view.setRun({ run: { id: 'agent', status: 'running', harness: 'codex-app', pending_requests: [] }, children: [] });
  let seq = 0;
  const add = (kind, payload) => view.add({ seq: ++seq, run_id: 'agent', kind, ts: Date.now(), payload });
  const tokens = (inputTokens, outputTokens, cachedInputTokens) => ({
    inputTokens, outputTokens, cachedInputTokens, totalTokens: inputTokens + outputTokens,
  });
  const first = tokens(80, 20, 10);
  add('turn_started', { turn: { n: 1, prompt: 'Build the board' } });
  add('usage', { turnId: 'one', last: first, total: first });
  add('turn_done', { ok: true });
  add('turn_started', { turn: { n: 2, prompt: 'Add a stage filter' } });
  add('usage', { turnId: 'two', last: tokens(40, 5, 30), total: tokens(120, 25, 40) });
  const step = { turnId: 'two', last: tokens(60, 7, 50), total: tokens(180, 32, 90) };
  add('usage', step);
  add('usage', step);
  add('usage', { rate_limits: {} });
  const footers = root.querySelectorAll('.turn-foot .usage');
  assert.match(footers[0].textContent, /^100 tokens/);
  assert.match(footers[1].textContent, /^112 tokens/, 'the second turn excludes the first and repeated snapshots');
  assert.match(footers[1].title, /100 in.*12 out.*80 cached/);
  add('turn_started', { turn: { n: 3, prompt: 'Continue elsewhere' } });
  add('usage', { usage: { input_tokens: 20, output_tokens: 5 } });
  assert.equal(root.querySelectorAll('.turn-foot .usage')[2].textContent, '25 tokens');
  console.log('PASS chat usage separates turns, includes cached counts once and preserves other providers');
} finally { dom.window.close(); }
