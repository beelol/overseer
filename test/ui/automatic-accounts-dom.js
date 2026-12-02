// Lightweight DOM contract for the shared account widget. No browser, daemon or model turns.
// Uses the existing phone test dependency; run after that package's pinned dependencies exist.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require(process.env.JSDOM_MODULE || '../../phone/node_modules/jsdom');
const root = process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..');
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  window.eval(fs.readFileSync(path.join(root, 'extension/media/ui.js'), 'utf8'));
  const source = path.join(root, 'extension/media/automatic-accounts.js');
  if (fs.existsSync(source)) window.eval(fs.readFileSync(source, 'utf8'));
  assert.equal(typeof window.OverseerAutomaticAccounts?.create, 'function', 'shared account checklist must exist');
  const changes = [], adds = [];
  const accounts = [
    { id: 'a', name: 'Same name', harnesses: ['codex'], signedIn: true, signedInKnown: true },
    { id: 'b', name: 'Same name', harnesses: ['claude'], signedIn: false, signedInKnown: true },
    { id: 'c', name: 'OpenCode account', harnesses: ['opencode'], signedIn: false, signedInKnown: false },
    { id: 'cached', name: 'Cached account', harnesses: ['opencode'], signedIn: true, signedInKnown: true, statusDeferred: true, statusObservedMs: 1791600000000 },
    { id: 'local-ollama', name: 'Internal local', harnesses: ['opencode'] },
    { id: 'program', name: 'Program', harnesses: ['generic'] },
  ];
  const widget = window.OverseerAutomaticAccounts.create({ accounts, excludedProfiles: ['a'], trusted: true, onChange: c => changes.push(c), onAdd: () => adds.push(true) });
  window.document.querySelector('main').append(widget);
  assert.equal(widget.getAttribute('role'), 'group');
  assert.equal(widget.getAttribute('aria-label'), 'Allowed accounts');
  const checks = () => [...widget.querySelectorAll('input[type=checkbox]')];
  assert.equal(checks().length, 4, 'real OpenCode accounts included; internal local and program omitted');
  assert.deepEqual(checks().map(c => c.checked), [false, true, true, true], 'new accounts checked independently of sign-in');
  assert.match(checks()[2].closest('label').textContent, /status unavailable/i);
  assert.doesNotMatch(checks()[2].closest('label').textContent, /sign in to use/i);
  assert.match(checks()[3].closest('label').textContent, /last checked/i);
  const b = checks()[1]; b.focus(); widget.scrollTop = 120; b.click();
  assert.deepEqual(JSON.parse(JSON.stringify(changes)), [{ id: 'b', allowed: false }], 'duplicate names use stable IDs');
  assert.equal(b.checked, true, 'permission stays confirmed while saving');
  assert.equal(b.disabled, true, 'one pending mutation per account');
  b.dispatchEvent(new window.Event('change')); assert.equal(changes.length, 1, 'pending row does not post twice');
  widget.rollback('b');
  assert.equal(b.checked, true); assert.equal(b.disabled, false, 'failed save restores confirmed state');
  b.click(); widget.update({ excludedProfiles: ['b'] });
  assert.equal(checks()[1], b, 'confirmed updates retain row identity');
  assert.equal(window.document.activeElement, b, 'confirmed updates retain focus');
  assert.equal(widget.scrollTop, 120, 'confirmed updates retain scroll');
  assert.deepEqual(checks().map(c => c.checked), [true, false, true, true]);
  assert.equal(b.disabled, false);
  widget.update({ accounts: [...accounts, { id: 'new', name: '<img src=x onerror=bad()>', harnesses: ['codex'] }] });
  assert.equal(checks().at(-1).checked, true, 'later additions checked');
  assert.equal(widget.querySelector('img'), null, 'identity is rendered as text');
  widget.update({ trusted: false });
  assert(checks().every(c => c.disabled));
  const before = changes.length; checks()[0].checked = false; checks()[0].dispatchEvent(new window.Event('change'));
  assert.equal(changes.length, before, 'revoked trust refuses effects');
  assert.equal(checks()[0].checked, true, 'untrusted change cannot invent visual authority');
  widget.querySelector('button').click(); assert.equal(adds.length, 0);
  widget.update({ trusted: true }); widget.querySelector('button').click(); assert.equal(adds.length, 1);
  widget.update({ accounts: undefined });
  assert.equal(checks().length, 0); assert.match(widget.textContent, /accounts unavailable/i);
  widget.update({ accounts }); assert.equal(checks()[1].checked, false, 'missing metadata does not reset exclusions');
  widget.update({ accounts: accounts.filter(a => a.id !== 'a') });
  assert.equal(checks().length, 3, 'removed accounts disappear without changing unrelated authority');
  console.log('Shared account widget DOM contract PASS');
} finally { dom.window.close(); }
