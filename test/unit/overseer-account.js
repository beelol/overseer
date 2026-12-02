const assert = require('assert');
const { resolveOverseerAccount } = require('../../extension/src/overseer-account');

const accounts = [
  { id: 'claude-pro', harnesses: ['claude'], signedIn: true },
  { id: 'codex-other', harnesses: ['codex', 'codex-app'], signedIn: true },
  { id: 'system-codex', harnesses: ['codex', 'codex-app'], signedIn: true },
  { id: 'codex-signed-out', harnesses: ['codex'], signedIn: false },
];
assert.equal(resolveOverseerAccount(accounts, 'codex-other', 'codex').id, 'codex-other', 'saved exact account wins');
assert.equal(resolveOverseerAccount(accounts, 'removed', 'codex').id, 'system-codex', 'removed account falls back to harness default');
assert.equal(resolveOverseerAccount(accounts, 'claude-pro', 'codex').id, 'system-codex', 'changing harness clears an incompatible account');
assert.equal(resolveOverseerAccount(accounts.filter(a => a.id !== 'system-codex'), 'removed', 'codex').id, 'codex-other', 'next signed-in account wins without a system login');
assert.equal(resolveOverseerAccount(accounts, '', 'opencode'), undefined, 'no compatible account is explicit');
console.log('Overseer exact account default and removal fallback PASS');
