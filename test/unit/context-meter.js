// G3 (standalone audit): the agent chat's context meter shows how full the context window is from
// the harness's own numbers, warns from Claude Code's own warning point, says when it compacts, and
// is hidden when nothing was reported.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main><span id="m"></span></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'context-meter.js']) window.eval(media(name));
  const M = window.OverseerContextMeter;
  const claude = used => ({ harness: 'claude', model: 'claude-opus-5-5', used, window: 200000, fraction: used / 200000, compact_at: 167000, warn_at: 147000 });
  let r = M.reading(claude(124000));
  assert.equal(r.percent, 62); assert.equal(r.tone, 'ok'); assert.equal(r.label, '62%');
  assert.match(r.tip, /^Context: 62% used, 124k of 200k tokens \(claude-opus-5-5\)\./);
  assert.match(r.tip, /Claude Code compacts on its own at about 167k tokens \(84%\): 43k to go\. \/compact does it now\./);
  assert.equal(M.reading(claude(146999)).tone, 'ok');
  assert.equal(M.reading(claude(147000)).tone, 'warn', "Claude Code's own warning point");
  r = M.reading(claude(170000)); assert.equal(r.tone, 'full'); assert.match(r.tip, /compacts the conversation on its next model call/);
  assert.equal(M.reading(claude(260000)).percent, 100, 'never above the whole window');
  // Codex reports its window but not its compaction point.
  r = M.reading({ harness: 'codex-app', used: 136000, window: 272000 });
  assert.equal(r.percent, 50); assert.equal(r.tone, 'ok'); assert.match(r.tip, /Codex did not report when it compacts\./);
  assert.equal(M.reading({ harness: 'codex-app', used: 220000, window: 272000 }).tone, 'warn');
  assert.equal(M.reading({ harness: 'codex-app', used: 250000, window: 272000 }).tone, 'full');
  assert.match(M.reading({ harness: 'claude', compacted: true, pre_tokens: 165000 }).tip, /compacted the conversation from 165k tokens/);
  assert.match(M.reading({ harness: 'claude', compacted: true, trigger: 'auto', pre_tokens: 180412, post_tokens: 30218 }).tip, /compacted the conversation from 180k to 30k tokens\./);
  r = M.reading({ harness: 'opencode-serve', used: 12953, window: 16384, compact_at: 12288 });
  assert.equal(r.percent, 79);
  assert.match(r.tip, /OpenCode automatically summarizes near 12,288 tokens \(75%\)/);
  assert.doesNotMatch(r.tip, /\/compact/);
  // Unknown: hidden, never guessed.
  for (const p of [undefined, null, {}, { used: 5 }, { used: 5, window: 0 }, { used: -1, window: 10 }, { used: 1.5, window: 10 }]) assert.equal(M.reading(p), null, JSON.stringify(p));
  const node = window.document.getElementById('m');
  M.render(node, claude(150000));
  assert.equal(node.hidden, false); assert.equal(node.dataset.tone, 'warn');
  assert.equal(node.querySelector('.context-label').textContent, '75% context');
  assert.equal(node.querySelector('.context-fill').style.width, '75%');
  assert.equal(node.getAttribute('aria-valuenow'), '75');
  M.render(node, { harness: 'opencode-serve', compacted: true });
  assert.equal(node.getAttribute('role'), 'status');
  assert.equal(node.hasAttribute('aria-valuenow'), false);
  M.render(node, { harness: 'opencode-serve', used: 7943, window: 16384, compact_at: 12288 });
  assert.equal(node.getAttribute('role'), 'meter');
  assert.equal(node.getAttribute('aria-valuenow'), '48');
  M.render(node, undefined); assert.equal(node.hidden, true);
  console.log('PASS the context meter reads the harness\'s numbers, warns at its own points and hides when unknown');
} finally { dom.window.close(); }
