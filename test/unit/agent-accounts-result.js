// A tick in an agent's account picker (extension/src/run-actions.js): it asks the daemon to let this
// agent use an account or a group, or not, and never touches the global switches or moves the
// agent. The picker always hears how it ended: a refusal comes back in plain words from the
// daemon's typed reason, never its raw text, and never as a VSCodium notification.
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
const { handleRunMessage, allowAccount } = require('../../extension/src/run-actions');
Module._load = load;

const refusal = (code, message, data) => Object.assign(new Error(message), { code, data });

(async () => {
  const asked = [];
  let answer = () => ({ accounts: ['w-c'] });
  const client = { request: async (method, params) => { asked.push([method, params]); return answer(); } };
  let refreshes = 0;
  const model = { run: () => ({ id: 'r1', task_id: 't1' }), refresh: async () => { refreshes++; }, scheduleRefresh: () => {} };
  const replies = [];
  const send = message => handleRunMessage({ client, model }, 'r1', message, m => replies.push(m));

  // An account, then a group: one request each, for this agent; the picker is told.
  assert.equal(await send({ type: 'agentAccounts', kind: 'account', id: 'w-b', allowed: false }), true);
  assert.deepEqual(asked.pop(), ['run.accounts.allow', { run_id: 'r1', kind: 'account', id: 'w-b', allowed: false }]);
  assert.deepEqual(replies.pop(), { type: 'accountAllowed', runId: 'r1', ok: true, refused: undefined });
  await send({ type: 'agentAccounts', kind: 'group', id: 'work', allowed: true });
  assert.deepEqual(asked.pop(), ['run.accounts.allow', { run_id: 'r1', kind: 'group', id: 'work', allowed: true }]);
  assert.equal(asked.length, 0, 'no global switch and no move');
  assert.equal(refreshes, 2);

  // Refused: plain words from the typed reason; no throw, no notification, nothing opens.
  const cases = [
    [refusal('agent_needs_an_account', 'An agent needs at least one account', { task_id: 't1' }), 'An agent needs at least one account'],
    [refusal('account_unavailable', 'This account was removed from Overseer. Choose another account.'), 'That account was removed from Overseer'],
    [new Error('database is locked'), 'Overseer could not change this agent\'s accounts'],
  ];
  for (const [error, words] of cases) {
    answer = () => { throw error; };
    assert.equal(await send({ type: 'agentAccounts', kind: 'account', id: 'w-c', allowed: false }), true);
    assert.deepEqual(replies.pop(), { type: 'accountAllowed', runId: 'r1', ok: false, refused: words });
    assert.deepEqual(await allowAccount(client, 'r1', { kind: 'account', id: 'w-c', allowed: false }), { ok: false, refused: words });
  }
  assert.equal(commands.length, 0);
  assert.equal(toasts.length, 0, 'no notification about an agent');

  // The old pick-one switch is gone; the limit card's continue stays.
  assert.equal(await send({ type: 'switchAccount', profileId: 'w-b' }), false);
  assert.equal(await send({ type: 'taskGroups', groups: ['work'] }), false);
  await assert.rejects(send({ type: 'limitAction', action: 'allow_group', group: 'work' }), /Unknown limit action/);
  answer = () => ({ successor: 'r3' });
  model.scheduleRefresh = () => {};
  await send({ type: 'limitAction', action: 'continue', profile: 'w-b', harness: 'claude', allow: true });
  assert.deepEqual(asked.pop(), ['run.limit_action', { run_id: 'r1', action: 'continue', by: 'owner', profile: 'w-b', harness: 'claude' }]);
  assert.deepEqual(commands.pop(), ['overseer.selectRun', 'r3']);
  console.log('agent accounts: a tick asks for this agent only, the picker hears the result, a refusal is plain words PASS');
})().catch(error => { console.error(error); process.exit(1); });
