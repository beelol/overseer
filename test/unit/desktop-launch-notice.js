// Structured desktop proposals use shared Notice controls and the existing answer RPC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const model = require('../../extension/media/notice-model');
const proposal = { id: 'launch-1', ts: 2, state: 'open', actions: [{ action: 'open_app', desktop: {
  application: { kind: 'path', value: '/Applications/Editors/6000.3/Unity.app' },
  path: '/Users/example/Projects/Example Game', open_mode: 'unity_project',
} }] };
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.scrollIntoView = function () {};
for (const file of ['ui.js', 'plain-words.js', 'notice-model.js', 'notice-card.js', 'home.js']) {
  w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', file), 'utf8'));
}
try {
  assert.equal(model.desktopProposal({ actions: [{ action: 'message', text: 'open -a Unity' }] }), undefined);
  const mixed = model.desktopProposal({ ...proposal, actions: [...proposal.actions, { action: 'stop' }], lines: ['Open Unity', 'Stop Example agent'] });
  assert(mixed.body.includes('Stop Example agent'), 'all actions approved together remain visible');
  for (const application of [{ kind: 'name', value: 'Preview' }, { kind: 'bundle_id', value: 'com.apple.Preview' }]) {
    const n = model.desktopProposal({ ...proposal, actions: [{ action: 'open_app', desktop: { application } }] });
    assert.equal(n.body, `Application: ${application.value}`);
  }
  const sent = [];
  const home = w.OverseerHome.create(w.document.querySelector('main'), { post: m => sent.push(JSON.parse(JSON.stringify(m))), getState: () => ({ runs: [], attention: [] }) });
  const show = (proposals, cards = []) => home.session({ id: 's', run_id: 'overseer', messages: [{ id: 'm', source: 'owner', ts: 1, text: 'Open the example game' }], proposals, cards });
  const card = () => w.document.querySelector('.desktop-launch');
  show([proposal]);
  assert.equal(card().querySelector('.notice-line code').textContent, 'Application: /Applications/Editors/6000.3/Unity.app\nProject: /Users/example/Projects/Example Game\nOpen as a Unity project');
  assert(card().classList.contains('notice-permission'));
  const run = card().querySelector('[data-notice-action="run"]');
  run.focus(); assert.equal(w.document.activeElement, run);
  assert.equal(run.type, 'button'); assert.equal(run.tabIndex, 0);
  run.click(); run.click();
  assert.deepEqual(sent, [{ type: 'overseerAnswer', id: 'launch-1', yes: true }]);
  assert.equal(card().querySelector('[role="status"]').textContent, 'Opening…');
  home.proposalStatus('launch-1', 'The desktop host disconnected.');
  assert(!run.disabled);
  assert.equal(card().querySelector('[role="status"]').textContent, 'The desktop host disconnected.');
  card().querySelector('[data-notice-action="cancel"]').click();
  assert.deepEqual(sent[1], { type: 'overseerAnswer', id: 'launch-1', yes: false });
  show([], [{ ...proposal, state: 'no', result: 'Declined' }]);
  assert.equal(card().querySelectorAll('button').length, 0);
  assert.equal(card().dataset.noticeResolved, 'done');
  show([{ ...proposal, state: 'answering' }]);
  assert.equal(card().querySelector('[role="status"]').textContent, 'Opening…');
  assert.equal(card().querySelectorAll('button').length, 0);
  assert.equal(card().dataset.noticeResolved, '');
  const result = 'LaunchServices accepted opening the editor. Application readiness, project loading and licensing have not been verified';
  show([], [{ ...proposal, state: 'yes', outcome: 'done', result }]);
  assert.equal(card().querySelector('[role="status"]').textContent, result);
  assert.equal(card().querySelector('.notice-title').textContent, 'Desktop launch result');
  show([], [{ ...proposal, state: 'yes', outcome: 'not_done', result: 'No supported desktop host is connected. Open Overseer on this Mac.' }]);
  assert.equal(card().querySelector('.notice-title').textContent, 'Desktop launch not completed');
  assert.equal(card().querySelector('[role="status"]').textContent, 'No supported desktop host is connected. Open Overseer on this Mac.');
  assert(card().querySelector('.notice-line').textContent.includes(proposal.actions[0].desktop.path));
  show([{ ...proposal, state: 'settling' }]);
  assert.equal(card().querySelectorAll('button').length, 0);
  show([{ ...proposal, actions: [{ action: 'open_app', desktop: { application: { kind: 'name', value: '<img src=x onerror=alert(1)>' } } }] }]);
  assert.equal(card().querySelectorAll('img').length, 0);
  console.log('desktop launch Notice: PASS');
} finally {
  setTimeout(() => dom.window.close(), 800);
}
