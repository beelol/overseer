const assert = require('assert');
const Module = require('module');
const load = Module._load;
const values = { 'chat.harness': 'codex', 'chat.account': 'system-codex' };
const vscode = { ConfigurationTarget: { Global: 1 }, workspace: { getConfiguration() { return { get: (key, fallback) => values[key] ?? fallback, update: async (key, value) => { values[key] = value; } }; } } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = load;

(async () => {
  const calls = [];
  const run = { id: 'old', harness: 'claude', profile_id: 'system-claude' };
  const center = Object.create(CommandCenter.prototype);
  center.client = { async request(method) { calls.push(method); if (method === 'overseer.session') return { run_id: 'old' }; return {}; } };
  center.model = { run: id => id === 'old' ? run : undefined, async refresh() { calls.push('refresh'); } };
  center.handlers = { launcher: { accounts: () => [{ id: 'system-codex', harnesses: ['codex'], signedIn: true }] }, log() {} };
  center.push = async () => calls.push('push'); center.pushOverseer = async () => calls.push('pushOverseer');
  await center.reconcileOverseerRoute();
  assert(calls.includes('overseer.fresh'), 'a Settings route change archives the incompatible old orchestration conversation');

  calls.length = 0; run.harness = 'codex'; run.profile_id = 'system-codex';
  await center.reconcileOverseerRoute();
  assert(!calls.includes('overseer.fresh'), 'an unchanged exact route keeps its conversation');
  console.log('Overseer Settings route changes take effect without retaining the old harness PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
