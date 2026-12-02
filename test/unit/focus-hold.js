// AC-79: an explicit Toggle Agent Grid keeps the grid focused through a late focus echo from the
// Overseer primary's webview, and never fights the owner (extension/src/focus-hold.js).
// Run: node test/unit/focus-hold.js
const assert = require('assert');
const path = require('path');
const { holdFocus, SETTLE_MS, GRACE_MS, MAX_REVEALS } = require(path.resolve(__dirname, '../../extension/src/focus-hold.js'));

let failures = 0, passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { failures++; console.log('FAIL', name, '-', e.message); } };

// A window with the grid and Overseer's primary: `active` names the active editor.
function fixture({ active = 'grid' } = {}) {
  const w = { active, reveals: 0, cancelled: false, listeners: new Set(), timers: [], disposed: 0 };
  w.fire = () => [...w.listeners].forEach(check => check());
  w.steal = (to = 'primary') => { w.active = to; w.fire(); };
  w.hold = holdFocus({
    isActive: () => w.active === 'grid',
    stolenBack: () => w.active === 'primary',
    reveal: () => { w.reveals++; w.active = 'grid'; },
    cancelled: () => w.cancelled,
    subscribe: check => { w.listeners.add(check); return { dispose: () => { w.listeners.delete(check); w.disposed++; } }; },
    setTimer: (fn, ms) => { const t = { fn, ms }; w.timers.push(t); return t; },
    clearTimer: t => { t.cleared = true; },
  });
  w.after = ms => w.timers.filter(t => t.ms === ms && !t.cleared && !t.ran).forEach(t => { t.ran = true; t.fn(); });
  w.expire = () => { w.after(GRACE_MS); w.after(SETTLE_MS); };
  return w;
}

test('a late focus echo from the primary is given back to the requested grid', () => {
  const w = fixture();
  w.steal('primary');
  assert.equal(w.active, 'grid');
  assert.equal(w.reveals, 1);
});

test('events before the grid\'s own reveal lands are not a steal, and do not use up the one reveal', () => {
  const w = fixture({ active: 'primary' });
  w.fire(); w.fire();
  assert.equal(w.reveals, 0);
  assert.equal(w.active, 'primary');
  w.steal('grid');
  w.steal('primary');
  assert.equal(w.reveals, 1);
  assert.equal(w.active, 'grid');
});

test('a grid that never took focus from the primary is revealed once the grace period passes', () => {
  const w = fixture({ active: 'primary' });
  w.fire();
  assert.equal(w.reveals, 0);
  w.after(GRACE_MS);
  assert.equal(w.reveals, 1);
  assert.equal(w.active, 'grid');
});

test('after the grace period, focus the owner moved to another tab is still kept', () => {
  const w = fixture({ active: 'primary' });
  w.steal('owner file');
  w.after(GRACE_MS);
  assert.equal(w.reveals, 0);
  assert.equal(w.active, 'owner file');
});

test('a focus change that keeps the grid active does nothing', () => {
  const w = fixture();
  w.fire(); w.fire();
  assert.equal(w.reveals, 0);
});

test('the owner clicking an Agent tab or one of their own files is never undone', () => {
  for (const to of ['Agent: Focus agent', 'owner file']) {
    const w = fixture();
    w.steal(to);
    assert.equal(w.active, to);
    assert.equal(w.reveals, 0);
  }
});

test('owner input, a newer view request or the grid closing ends the hold', () => {
  const w = fixture();
  w.cancelled = true;
  w.steal('primary');
  assert.equal(w.active, 'primary');
  assert.equal(w.reveals, 0);
  assert(w.hold.done);
  assert.equal(w.listeners.size, 0, 'its listeners are disposed');
});

test('the hold ends after its settle period', () => {
  const w = fixture();
  assert(GRACE_MS < SETTLE_MS);
  assert.deepEqual(w.timers.map(t => t.ms), [GRACE_MS, SETTLE_MS]);
  w.expire();
  assert(w.hold.done);
  w.steal('primary');
  assert.equal(w.active, 'primary');
  assert.equal(w.reveals, 0);
});

test('a bounded number of reveals: it cannot loop against a view that keeps taking focus', () => {
  const w = fixture();
  for (let i = 0; i < MAX_REVEALS + 3; i++) w.steal('primary');
  assert.equal(w.reveals, MAX_REVEALS);
  assert(w.hold.done);
  assert.equal(w.active, 'primary');
});

test('stopping the hold clears its timer and listeners once', () => {
  const w = fixture();
  w.hold.stop(); w.hold.stop();
  assert(w.timers.every(t => t.cleared));
  assert.equal(w.disposed, 1);
});

test('Toggle Agent Grid holds the grid focus against the primary\'s late focus report only', () => {
  const src = require('fs').readFileSync(path.resolve(__dirname, '../../extension/src/extension.js'), 'utf8');
  const toggle = src.slice(src.indexOf("registerCommand('overseer.toggleGrid'"), src.indexOf("registerCommand('overseer.searchAgents'"));
  assert(/holdFocus\(\{/.test(toggle), 'toggleGrid holds the focus it asked for');
  assert(/stolenBack: \(\) => !!center\.isPrimaryTab\(/.test(toggle), 'only focus going back to the primary is undone');
  assert(/ownerMovedAt >= started/.test(toggle) && /viewRequests !== request/.test(toggle), 'owner input and newer view requests end the hold');
  assert(/function queueViewChange\(operation\) \{\n\s+viewRequests\+\+;/.test(src), 'every queued view request counts at request time');
});

test('New Agent is a view request that ends the grid hold and holds the composer focus (AC-81)', () => {
  const src = require('fs').readFileSync(path.resolve(__dirname, '../../extension/src/extension.js'), 'utf8');
  const start = src.indexOf("registerCommand('overseer.newAgent'");
  const cmd = src.slice(start, src.indexOf('registerCommand(', start + 10));
  assert(/return queueViewChange\(/.test(cmd), 'New Agent counts as a view request, ending an earlier view\'s hold');
  assert(/holdFocus\(\{/.test(cmd) && /reveal: \(\) => \{[^}]*center\.focus\('composer'\)/.test(cmd), 'the composer takes the keyboard back once');
  assert(/stolenBack: \(\) => \/overseer\\\.\(grid\|inspection\)\$\//.test(cmd), 'only a late report from the grid or the New agent placeholder is undone');
  assert(/ownerMovedAt >= started/.test(cmd) && /viewRequests !== request/.test(cmd), 'owner input and newer view requests end the hold');
});

console.log(`\n${passed} passed, ${failures} failed`);
if (failures) process.exit(1);
