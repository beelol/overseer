const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? {} : originalLoad.call(this, name, ...args); };
const { TaskLauncher } = require('../../extension/src/task-launcher');
Module._load = originalLoad;
const profiles = ['signed-in', 'signed-out', 'busy-unknown', 'not-observed'].map(id => ({ id, name: id, harnesses: ['codex'] }));
const statuses = new Map([
  ['signed-in', { logged_in: true, observed_ms: 100 }],
  ['signed-out', { logged_in: false, observed_ms: 200 }],
  ['busy-unknown', { logged_in: null, observed_ms: null, deferred: true }],
]);
const launcher = new TaskLauncher({}, { request() { throw Error('account metadata must not probe a harness'); } }, { accounts: profiles, profileStatus: statuses }, () => {});
const accounts = new Map(launcher.accounts().map(account => [account.id, account]));
assert.equal(accounts.get('signed-in').signedIn, true);
assert.equal(accounts.get('signed-in').signedInKnown, true);
assert.equal(accounts.get('signed-in').statusObservedMs, 100);
assert.equal(accounts.get('signed-out').signedInKnown, true);
assert.equal(accounts.get('signed-out').signedIn, false);
assert.equal(accounts.get('busy-unknown').signedInKnown, false, 'unknown must not be reported as a known sign-out');
assert.equal(accounts.get('busy-unknown').statusDeferred, true, 'retain the busy read marker');
assert.equal(accounts.get('busy-unknown').statusObservedMs, null, 'no invented observation time');
assert.equal(accounts.get('not-observed').signedInKnown, false);
assert.equal(accounts.get('not-observed').statusObservedMs, null);
assert.equal(accounts.get('not-observed').statusDeferred, false);
console.log('Account metadata preserves known, unknown and deferred observations');
