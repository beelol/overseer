// A grid tile whose Agent view could not open (its folder is missing, say) says so in plain words
// and is no longer busy; it keeps saying it when the roster is drawn again, until its view opens.
// Run: node test/unit/agent-grid-plain-problem.js
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const dom = new JSDOM('<body data-grid-only="1"></body>', { runScripts: 'outside-only', url: 'https://fixture.test/index.html?id=grid' }), w = dom.window;
w.crossOriginIsolated = false;
let saved = {};
w.acquireVsCodeApi = () => ({ getState: () => saved, setState: value => { saved = { ...value }; }, postMessage() {} });
w.OverseerChat = class { constructor() { this.prompt = w.document.createElement('textarea'); } state() { return {}; } };
w.OverseerComposer = { create: () => ({ open() {}, onState() {} }) };
w.OverseerHome = { create: () => ({ current: {}, state() {} }) };
for (const file of ['ui.js', 'agent-grid-state.js', 'agent-grid.js', 'dashboard.js']) w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', file), 'utf8'));
const send = data => w.dispatchEvent(new w.MessageEvent('message', { data }));
const roster = { loaded: true, tasks: [], attention: [], runs: [{ id: 'r1', title: 'Checkout totals', status: 'completed', harness: 'claude', created_ms: 1 }] };
const MISSING = 'This agent\'s folder is missing, so its files cannot be shown. Its chat is still here.';
try {
  send({ type: 'state', state: roster });
  const tile = w.document.querySelector('[data-run="r1"]');
  const detail = () => [...tile.querySelectorAll('*')].find(node => node.title === node.textContent && /folder|Agent unavailable|Claude Code/.test(node.textContent));
  assert.equal(tile.getAttribute('aria-busy'), 'true', 'busy while its view opens');

  send({ type: 'agentSurfaceError', runId: 'r1', key: 'k1', message: MISSING, plain: true, retry: false });
  assert.equal(tile.getAttribute('aria-busy'), 'false', 'a tile that says why is not busy');
  assert.equal(tile.dataset.problem, 'plain');
  assert.equal(detail().textContent, MISSING, 'the plain words alone, with no "Agent unavailable"');
  const button = words => [...tile.querySelectorAll('button')].find(b => b.textContent === words);
  assert.ok(button('Retry').hidden, 'Retry cannot bring a missing folder back, so it is not offered');
  assert.ok(!button('Open chat').hidden, 'its chat is, as in its own view');

  // The roster is drawn again: the tile still says it.
  send({ type: 'state', state: { ...roster, runs: [{ ...roster.runs[0], status: 'failed' }] } });
  assert.equal(detail().textContent, MISSING);

  // Anything that is not our own sentence stays under "Agent unavailable".
  send({ type: 'agentSurfaceError', runId: 'r1', key: 'k2', message: 'Agent view did not finish loading. Retry to reopen it.' });
  assert.equal(tile.dataset.problem, 'error');
  assert.match(detail().textContent, /^Agent unavailable: Agent view did not finish loading/);
  assert.ok(!button('Retry').hidden && button('Open chat').hidden, 'a view that may load next time offers Retry');

  // Its view opens: the tile reads as any other again.
  send({ type: 'agentSurfaceHTML', runId: 'r1', key: 'k3', html: '<p></p>' });
  send({ type: 'state', state: roster });
  assert.equal(tile.dataset.problem, undefined);
  assert.match(detail().textContent, /Claude Code/);
  console.log('A grid tile says a missing folder in plain words and is not busy PASS');
} finally { w.close(); }
