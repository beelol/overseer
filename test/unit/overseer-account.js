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

const withKey = { id: 'claude-key', harnesses: ['claude'], signedIn: true, account: { plan: 'API key' } };
const keyOnMac = { ...withKey, id: 'system-claude' };
assert.equal(resolveOverseerAccount([withKey, ...accounts], '', 'claude').id, 'claude-pro', 'an account with an API key is skipped');
assert.equal(resolveOverseerAccount([keyOnMac, ...accounts], '', 'claude').id, 'claude-pro', 'and so is the Mac login when it uses one');
assert.equal(resolveOverseerAccount([withKey], '', 'claude'), undefined, 'nothing is chosen when only that is left');
assert.equal(resolveOverseerAccount([withKey, ...accounts], 'claude-key', 'claude').id, 'claude-key', 'the owner can pick it');
console.log('Overseer exact account default and removal fallback PASS');
