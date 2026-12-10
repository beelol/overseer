// The agent's account picker (AC-315) offers to switch only to accounts that can run now: an
// account whose harness is not installed, one signed out, and one that is off (or whose group is)
// are listed with why and can't be picked (review: OpenCode's default login, not installed, was
// offered). An account whose status is not read yet is not refused for it. The menu carries no
// per-agent set: every account that is on may be picked.
const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
const vscode = { workspace: { isTrusted: true, getConfiguration: () => ({ get: () => undefined }) }, EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }, TreeItem: class {}, ThemeIcon: class {}, Uri: { joinPath: (...p) => p.join('/') } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { accountMenuFor } = require('../../extension/src/run-feed');
Module._load = originalLoad;

const accounts = [
  { id: 'system-claude', name: 'sam…@work.example', provider: 'anthropic', kind: 'follows-app', group_id: 'personal', group: 'Personal' },
  { id: 'system-opencode', name: 'Not signed in', provider: 'local', kind: 'follows-app', group_id: 'personal', group: 'Personal' },
  { id: 'p-out', name: 'Claude B', provider: 'anthropic', kind: 'fixed', group_id: 'personal', group: 'Personal' },
  { id: 'p-off', name: 'Claude C', provider: 'anthropic', kind: 'fixed', group_id: 'personal', group: 'Personal', usable: false, unusable_reason: 'Off' },
  { id: 'p-unread', name: 'Claude D', provider: 'anthropic', kind: 'fixed', group_id: 'personal', group: 'Personal' },
  { id: 'p-a', name: 'Claude A', provider: 'anthropic', kind: 'fixed', group_id: 'personal', group: 'Personal' },
];
const status = new Map([
  ['system-claude', { installed: true, logged_in: true }],
  ['system-opencode', { installed: false, logged_in: false }],
  ['p-out', { installed: true, logged_in: false }],
  ['p-off', { installed: true, logged_in: true }],
  ['p-a', { installed: true, logged_in: true }],
]);
const model = {
  run: () => ({ id: 'r1', task_id: 't1', profile_id: 'p-a', status: 'completed' }),
  task: () => ({ id: 't1', started_on: { profile_id: 'p-a' } }),
  profile: id => ({ id, name: id, harness: 'claude', is_system: false }),
  state: { account_groups: [{ id: 'personal', name: 'Personal', enabled: true, accounts: accounts.map(a => a.id) }] },
  accounts, profileStatus: status,
};
const menu = accountMenuFor(model, 'r1');
const by = Object.fromEntries(menu.accounts.map(a => [a.id, [a.usable, a.why]]));
assert.deepStrictEqual(by['system-opencode'], [false, 'not installed'], 'a harness that is not installed is never offered');
assert.deepStrictEqual(by['p-out'], [false, 'Not signed in'], 'signed out, in the Accounts list\'s words');
assert.equal(by['p-out'][1], require('../../extension/media/account-groups-text.js').NOT_SIGNED_IN, 'the one shared word, not a copy');
assert.deepStrictEqual(by['p-off'], [false, 'Off']);
assert.deepStrictEqual(by['system-claude'], [true, '']);
assert.deepStrictEqual(by['p-unread'], [true, ''], 'not read yet: not refused for it');
model.accountUsage = new Map([['p-a', { reported: true, windows: [{ label: 'week', used: 0.4 }] }]]);
const used = Object.fromEntries(accountMenuFor(model, 'r1').accounts.map(a => [a.id, [a.signedIn, a.usage]]));
assert.deepStrictEqual(used['p-a'], [true, { reported: true, windows: [{ label: 'week', used: 0.4 }] }], 'the picker gets the usage the side bar draws');
assert.deepStrictEqual(used['p-out'], [false, null]);
for (const gone of ['taskGroups', 'taskAccounts', 'startGroup']) assert.ok(!(gone in menu), `${gone}: no per-agent set`);
assert.ok(menu.accounts.every(a => !('started' in a)));
console.log('task account menu: not installed, signed out and off accounts are never offered to switch to PASS');
