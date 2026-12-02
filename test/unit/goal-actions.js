// AC-224: the VS Code client sets, answers and clears the daemon-owned goal.
const assert = require('assert');
const Module = require('module');
const original = Module._load;
const inputs = ['Tests pass', 'One test still fails'];
const vscode = {
  workspace: { isTrusted: true },
  window: {
    showInputBox: async () => inputs.shift(),
    showQuickPick: async choices => choices.find(c => c.kind === 'owner'),
  },
};
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : original.call(this, name, ...rest); };
const { handleRunMessage } = require('../../extension/src/run-actions');
Module._load = original;

(async () => {
  const calls = [];
  let goal;
  const run = { id: 'agent', harness: 'codex-app', get goal() { return goal; } };
  const model = { run: () => run, refresh: async () => {}, scheduleRefresh() {}, rootRun: r => r };
  const client = { request: async (method, params) => { calls.push({ method, params }); return {}; } };
  const env = { client, model };
  await handleRunMessage(env, 'agent', { type: 'setGoal' }, () => {});
  assert.deepEqual(calls.pop(), { method: 'goal.set', params: { run_id: 'agent', condition: 'Tests pass', check: { kind: 'owner' } } });
  goal = { revision: 4, condition: 'Tests pass', state: 'waiting_on_you', owner_check: { turn_id: 'private-turn' } };
  await handleRunMessage(env, 'agent', { type: 'goalAnswer', answer: 'not_yet' }, () => {});
  assert.deepEqual(calls.pop(), { method: 'goal.answer', params: { run_id: 'agent', revision: 4, turn_id: 'private-turn', answer: 'not_yet', reason: 'One test still fails' } });
  await handleRunMessage(env, 'agent', { type: 'goalClear' }, () => {});
  assert.deepEqual(calls.pop(), { method: 'goal.clear', params: { run_id: 'agent', revision: 4 } });
  vscode.workspace.isTrusted = false;
  await assert.rejects(handleRunMessage(env, 'agent', { type: 'goalClear' }, () => {}), /trusted/i);
  console.log('goal controls use the daemon contract and workspace trust');
})().catch(error => { console.error(error); process.exitCode = 1; });
