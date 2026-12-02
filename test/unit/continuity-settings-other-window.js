// Two windows of one profile share settings.json. While the other window mirrors the daemon's
// values into it key by key, an event for one key must not send this window's not-yet-rewritten
// other keys back to the daemon (their older value would win). A real user edit still goes out.
const assert = require('assert'), { EventEmitter } = require('events'), Module = require('module');
const file = { enabled: false, excludedProfiles: ['old'] };
let listener;
const vscode = {
  window: { createStatusBarItem: () => ({ hide() {}, show() {} }) }, StatusBarAlignment: { Left: 0 }, ConfigurationTarget: { Global: 1 },
  workspace: {
    getConfiguration: () => ({ inspect: key => ({ globalValue: file[key] }), update: async (key, value) => { file[key] = value; } }),
    onDidChangeConfiguration: fn => { listener = fn; return {}; },
  },
  commands: { registerCommand: () => ({}), executeCommand: () => {} },
};
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { Continuity } = require('../../extension/src/continuity'); Module._load = load;
const event = (...keys) => ({ affectsConfiguration: section => section === 'overseer.continuity' || keys.some(k => section === 'overseer.continuity.' + k) });
(async () => {
  const client = new EventEmitter(); client.connected = true;
  const sent = [];
  const daemon = { enabled: true, excludedProfiles: ['new'] };
  client.request = async (method, params) => {
    if (method === 'settings.set') { sent.push(params.values); Object.assign(daemon, params.values); return {}; }
    if (method === 'continuity.ui') return { settings: { ...daemon }, connection: { state: 'online' }, local: { models: [] }, waiting: [] };
    throw Error(method);
  };
  const c = new Continuity({ subscriptions: [] }, client, { onDidChange() {}, emitter: { fire() {} } }, { say() {}, views: () => ({}) });
  c.draw = () => {}; c.push = () => {}; c.mirror = async () => {};
  c.data = { settings: { ...daemon } };
  // The other window has written `enabled` so far; excludedProfiles in the file is still the old value.
  file.enabled = true;
  listener(event('enabled'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [], 'a key the event did not change is never sent back');
  assert.deepEqual(daemon.excludedProfiles, ['new']);
  // The user really edits excludedProfiles in this window: that goes to the daemon.
  file.excludedProfiles = ['mine'];
  listener(event('excludedProfiles'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [{ excludedProfiles: ['mine'] }]);
  console.log('Continuity sends only the keys a settings event changed (two windows, one profile) PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
// A late mirror from the other window: the daemon moved from ['a','b'] to ['b'] (an edit in this
// window's popover); the other window's mirror of ['a','b'] lands afterwards. It is an echo, not an edit.
(async () => {
  const file = { excludedProfiles: ['a', 'b'] }; let fn; const sent = []; let writes = 0;
  const vs = { window: { createStatusBarItem: () => ({ hide() {}, show() {} }) }, StatusBarAlignment: { Left: 0 }, ConfigurationTarget: { Global: 1 },
    workspace: { getConfiguration: () => ({ inspect: key => ({ globalValue: file[key] }), update: async (key, value) => { writes++; file[key] = value; } }), onDidChangeConfiguration: f => { fn = f; return {}; } },
    commands: { registerCommand: () => ({}), executeCommand: () => {} } };
  const load2 = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vs : load2.call(this, name, ...args); };
  delete require.cache[require.resolve('../../extension/src/continuity')];
  const { Continuity: C } = require('../../extension/src/continuity'); Module._load = load2;
  const client = new EventEmitter(); client.connected = true;
  client.request = async (method, params) => { if (method === 'settings.set') { sent.push(params.values); return {}; } return { settings: { excludedProfiles: ['b'] }, connection: {}, local: { models: [] }, waiting: [] }; };
  const c = new C({ subscriptions: [] }, client, { onDidChange() {}, emitter: { fire() {} } }, { say() {}, views: () => ({}) });
  c.draw = () => {}; c.push = () => {}; c.soon = () => {};
  c.data = { settings: { excludedProfiles: ['b', 'a'] } }; c.remember(c.data.settings);
  client.emit('event', { kind: 'continuity_settings', payload: { settings: { excludedProfiles: ['b'] } } });
  file.excludedProfiles = ['a', 'b']; // the other window's late mirror
  fn({ affectsConfiguration: section => section.startsWith('overseer.continuity') && !/\.(enabled|[a-z]+Model)$/.test(section) });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(sent, [], 'a value the daemon just replaced is not sent back');
  assert.deepEqual(file.excludedProfiles, ['b'], 'the daemon value is shown again');
  file.excludedProfiles = ['c']; // a real edit, never held by the daemon
  fn({ affectsConfiguration: section => section === 'overseer.continuity' || section === 'overseer.continuity.excludedProfiles' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(sent, [{ excludedProfiles: ['c'] }]);
  console.log('Continuity does not send back a value another window mirrored late PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
