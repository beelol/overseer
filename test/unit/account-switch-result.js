// The owner's switch from an agent's account picker (extension/src/run-actions.js): the picker
// always hears how it ended. A switch that makes a successor run opens it, as the limit card's
// does; a refusal comes back in plain words from the daemon's typed reason, never its raw text,
// and never as a VSCodium notification.
const assert = require('node:assert/strict');
const Module = require('node:module');

const commands = [], toasts = [];
const vscode = {
  workspace: { isTrusted: true },
  window: { showErrorMessage: async m => { toasts.push(m); }, showWarningMessage: async m => { toasts.push(m); }, showInformationMessage: async m => { toasts.push(m); } },
  commands: { executeCommand: async (...a) => { commands.push(a); } },
};
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { handleRunMessage, switchAccount } = require('../../extension/src/run-actions');
Module._load = load;

const refusal = (code, message, data) => Object.assign(new Error(message), { code, data });

(async () => {
  const asked = [];
  let answer = () => ({ successor: 'r1', label: 'Work · Claude B' });
  const client = { request: async (method, params) => { asked.push([method, params]); return answer(); } };
  let refreshes = 0;
  const model = { run: () => ({ id: 'r1', task_id: 't1' }), scheduleRefresh: () => { refreshes++; } };
  const replies = [];
  const send = message => handleRunMessage({ client, model }, 'r1', message, m => replies.push(m));

  // Made in place: the same run; the picker is told, nothing else opens.
  assert.equal(await send({ type: 'switchAccount', profileId: 'w-b' }), true);
  assert.deepEqual(asked.pop(), ['run.limit_action', { run_id: 'r1', action: 'continue', by: 'owner', profile: 'w-b' }]);
  assert.deepEqual(replies.pop(), { type: 'accountSwitch', runId: 'r1', ok: true, refused: undefined });
  assert.equal(commands.length, 0);
  assert.equal(refreshes, 1);

  // Already there: the daemon answers `same`; still a result for the picker.
  answer = () => ({ same: 'r1', label: '' });
  await send({ type: 'switchAccount', profileId: 'w-b' });
  assert.deepEqual(replies.pop(), { type: 'accountSwitch', runId: 'r1', ok: true, refused: undefined });
  assert.equal(commands.length, 0);

  // A successor run: the chat follows it.
  answer = () => ({ successor: 'r2', label: 'Work · ChatGPT C' });
  await send({ type: 'switchAccount', profileId: 'w-c' });
  assert.deepEqual(replies.pop(), { type: 'accountSwitch', runId: 'r1', ok: true, refused: undefined });
  assert.deepEqual(commands.pop(), ['overseer.selectRun', 'r2']);

  // Refused: plain words from the typed reason; no throw, no notification, nothing opens.
  const cases = [
    [refusal('account_group_off', 'Not allowed to use this account: Work · Claude B is off', { group: 'Work', account: 'Claude B', reason: 'group_off' }), 'Work is off'],
    [refusal('account_off', 'Not allowed to use this account: Work · Claude B is off', { group: 'Work', account: 'Claude B', reason: 'account_off' }), 'Claude B is turned off'],
    [refusal('account_signed_out', 'the account Claude B is signed out', { profile_id: 'w-b', account: 'Claude B' }), 'Claude B is not signed in'],
    [refusal('agent_working', 'Fix the tests is still working; stop it first'), 'This agent is still working. Stop it first.'],
    [refusal('not_your_agent', 'only an agent of yours can be retried or continued from its chat'), 'This agent\'s account can\'t be changed here'],
    [new Error('database is locked'), 'Overseer could not switch this agent\'s account'],
  ];
  for (const [error, words] of cases) {
    answer = () => { throw error; };
    assert.equal(await send({ type: 'switchAccount', profileId: 'w-b' }), true);
    assert.deepEqual(replies.pop(), { type: 'accountSwitch', runId: 'r1', ok: false, refused: words });
    assert.deepEqual(await switchAccount(client, 'r1', 'w-b'), { ok: false, refused: words });
  }
  assert.equal(commands.length, 0);
  assert.equal(toasts.length, 0, 'no notification about an agent');

  // The per-agent set is gone: nothing sets a task's groups, and the limit card allows none.
  assert.equal(await send({ type: 'taskGroups', groups: ['work'] }), false);
  await assert.rejects(send({ type: 'limitAction', action: 'allow_group', group: 'work' }), /Unknown limit action/);
  answer = () => ({ successor: 'r3' });
  await send({ type: 'limitAction', action: 'continue', profile: 'w-b', harness: 'claude', allow: true });
  assert.deepEqual(asked.pop(), ['run.limit_action', { run_id: 'r1', action: 'continue', by: 'owner', profile: 'w-b', harness: 'claude' }]);
  assert.deepEqual(commands.pop(), ['overseer.selectRun', 'r3']);
  console.log('account switch: the picker hears the result, a successor is followed, a refusal is plain words PASS');
})().catch(error => { console.error(error); process.exit(1); });
