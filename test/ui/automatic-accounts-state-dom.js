// Account-policy composition only: real scripts in DOM; no native popover/layout qualification.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require(process.env.JSDOM_MODULE || '../../phone/node_modules/jsdom');
const root = process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..');
const errors = [], virtualConsole = new VirtualConsole();
virtualConsole.on('jsdomError', error => errors.push(error.message));
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
try {
  const w = dom.window;
  // Native top-layer behavior is deliberately not exercised by this logic fixture.
  const matches = w.Element.prototype.matches;
  w.Element.prototype.matches = function (selector) { return selector === ':popover-open' ? false : matches.call(this, selector); };
  w.HTMLElement.prototype.hidePopover = function () {};
  w.OverseerPromptTools = { modelEntry: (catalog, id) => (catalog?.models || []).find(m => m.id === id), create: () => ({ refresh() {}, take: () => ({ prompt: '', options: {} }) }) };
  const messages = []; w.overseerApi = { postMessage: m => messages.push(m) };
  for (const name of ['ui.js', 'automatic-accounts.js', 'workspace-choice.js', 'continuity-text.js', 'continuity.js', 'composer.js'])
    w.eval(fs.readFileSync(path.join(root, 'extension/media', name), 'utf8'));
  const accounts = [
    { id: 'a', name: 'Same label', harnesses: ['codex'], signedIn: true, signedInKnown: true },
    { id: 'b', name: 'Same label', harnesses: ['claude'], signedIn: false, signedInKnown: true },
    { id: 'c', name: 'Unknown status', harnesses: ['opencode'], signedIn: false, signedInKnown: false },
    { id: 'local-ollama', name: 'Local runtime', harnesses: ['opencode'] },
  ];
  const fixture = { trusted: true, autoRouting: true, autoEnabled: false, autoExcludedProfiles: [], accounts,
    repos: [{ name: 'Fixture', path: '/fixture' }], harnesses: [{ harness: 'codex', installed: true }],
    defaults: { harness: 'codex', account: 'a' }, sendTo: 'agent',
    continuity: { settings: { enabled: true, excludedProfiles: ['a'] }, connection: { state: 'online' }, local: { models: [] } } };
  const composer = w.OverseerComposer.create(w.document.querySelector('main'), { post: m => messages.push(m), onStarted() {} });
  composer.data(fixture);
  const checks = id => [...w.document.querySelectorAll('#' + id + ' .auto-accounts input[type=checkbox]')];
  const values = id => checks(id).map(c => ({ checked: c.checked, disabled: c.disabled }));
  assert.equal(checks('auto-routing-settings')[0].checked, false, 'canonical exclusions override stale composer exclusions');
  assert.equal(checks('auto-routing-settings').length, 3, 'internal local profile omitted; real OpenCode included');
  assert.deepEqual(values('continuity-settings'), values('auto-routing-settings'), 'both controls share canonical defaults');
  const b = checks('continuity-settings')[1]; b.click();
  assert.deepEqual(JSON.parse(JSON.stringify(messages.filter(m => m.type === 'composerAutoAccount'))), [{ type: 'composerAutoAccount', id: 'b', allowed: false }]);
  assert(b.checked && b.disabled, 'request does not grant unconfirmed visual authority');
  composer.notice({ kind: 'error', message: 'Save refused' });
  assert(b.checked && !b.disabled, 'error restores confirmed state in both controls');
  b.focus(); const list = b.closest('.auto-accounts'); list.scrollTop = 120;
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'continuity', data: { ...fixture.continuity, settings: { ...fixture.continuity.settings, excludedProfiles: ['b'] } } } }));
  assert.deepEqual(values('continuity-settings'), values('auto-routing-settings'), 'event reaches both controls');
  assert.equal(checks('continuity-settings')[1], b, 'event retains account row identity');
  assert.equal(w.document.activeElement, b); assert.equal(list.scrollTop, 120);
  assert(checks('auto-routing-settings')[0].checked && !checks('auto-routing-settings')[1].checked);
  composer.data(fixture);
  assert(!checks('auto-routing-settings')[1].checked, 'old metadata refresh cannot replace newer confirmed settings');
  w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'accountDefaults', settings: { ...fixture.continuity.settings, excludedProfiles: ['a', 'b'] } } }));
  assert(checks('auto-routing-settings')[0].checked && !checks('continuity-settings')[1].checked, 'obsolete acknowledgement cannot replace the sole settings publisher');
  w.dispatchEvent(new w.MessageEvent('message', {data:{type:'continuity',data:{...fixture.continuity,settings:{...fixture.continuity.settings,excludedProfiles:['a','b']}}}}));
  assert(!checks('auto-routing-settings')[0].checked && !checks('continuity-settings')[1].checked,'fresh canonical settings update both controls');
  composer.data({ ...fixture, trusted: false });
  assert([...checks('auto-routing-settings'), ...checks('continuity-settings')].every(c => c.disabled), 'revoked trust reaches both controls');
  assert.equal(messages.filter(m => m.type === 'composerAutoRouting').length, 0, 'default changes do not toggle Auto');
  assert.deepEqual(errors, [], 'no swallowed DOM event failures');
  console.log('Shared account policy composition DOM PASS (native popover/layout not qualified)');
} finally { dom.window.close(); }
