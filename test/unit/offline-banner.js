// The line above the composer while offline: two words, with the details left to the status bar.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require('../../phone/node_modules/jsdom');
const media = path.join(__dirname, '../../extension/media');
const dom = new JSDOM('<div class="composer-hero"><div class="composer big"></div></div>', { runScripts: 'outside-only' });
try {
  const w = dom.window;
  for (const name of ['ui.js', 'logos.js', 'automatic-accounts.js', 'notice-model.js', 'notice-card.js', 'continuity-text.js', 'continuity.js']) w.eval(fs.readFileSync(path.join(media, name), 'utf8'));
  const settings = { enabled: true }, waiting = [];
  const banner = () => w.document.querySelector('[data-continuity="banner"]');
  const show = connection => w.OverseerContinuity.set({ connection, settings, waiting, local: { pick: { tag: 'qwen3-coder:30b', installed: true } } });
  show({ state: 'offline', reason: 'no working connection (no route to the internet)', providers: {} });
  assert.equal(banner().hidden, false);
  assert.equal(banner().textContent, 'Offline mode');
  assert.equal(banner().querySelector('[title]'), null, 'no longer text on hover either');
  show({ state: 'degraded', reason: 'OpenAI unreachable', providers: {} });
  assert.match(banner().textContent, /OpenAI unreachable\. The internet works\./, 'one unreachable provider is not offline mode');
  show({ state: 'online', providers: {} });
  assert.equal(banner().hidden, true);
  console.log('PASS the composer says only "Offline mode" while offline');
} finally { dom.window.close(); }
process.exit(0);
