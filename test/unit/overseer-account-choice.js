// AC-107: picking Overseer's account writes the daemon's shared store only. A copy in this host's
// Settings would fire a change event that chooses the same account again, after another client's
// later choice. Only a daemon without the shared store keeps the choice in Settings.
const assert = require('assert');
const Module = require('module');
const load = Module._load;
const values = { 'chat.harness': 'claude', 'chat.account': 'system-claude', 'chat.model': 'haiku' };
const updates = [];
const vscode = { ConfigurationTarget: { Global: 1 }, workspace: { getConfiguration() { return { get: (key, fallback) => values[key] ?? fallback, update: async (key, value) => { updates.push(key); values[key] = value; } }; } } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = load;

(async () => {
  const accounts = [{ id: 'system-claude', harness: 'claude', signedIn: true }, { id: 'p-third', harnesses: ['codex'], signedIn: true }];
  const center = Object.create(CommandCenter.prototype);
  center.handlers = { launcher: { accounts: () => accounts }, log() {} };
  const chosen = [];
  const prefs = { supported: true, manual: { account: 'system-claude', harness: 'claude', model: '' }, async choose(manual) { chosen.push(manual); this.manual = manual; } };
  center.model = { clientPreferences: prefs };

  const old = await center.chooseOverseerAccount(accounts[1], 'codex');
  assert.equal(old.id, 'system-claude', 'the previous account is returned');
  assert.deepEqual(chosen, [{ account: 'p-third', harness: 'codex', model: '' }], 'the exact choice goes to the shared store');
  assert.deepEqual(updates, [], 'no Settings write, so no change event chooses it again later');
  assert.equal(values['chat.account'], 'system-claude');

  // A daemon without the shared store: Settings is where the choice lives.
  prefs.supported = false; prefs.manual = undefined;
  await center.chooseOverseerAccount(accounts[1], 'codex');
  assert.deepEqual(updates, ['chat.account', 'chat.harness', 'chat.model'], 'without the shared store the choice is kept in Settings');
  assert.equal(values['chat.account'], 'p-third');
  console.log('Overseer account choice writes only the shared store when the daemon has one PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
