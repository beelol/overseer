// AC-280: a dependency Needs card resumes only its frozen agent-goal part through the daemon.
const assert = require('assert');
const Module = require('module');
const original = Module._load;
Module._load = function (name, ...rest) {
  if (name === 'vscode') return { workspace: { getConfiguration: () => ({ get: (_k, d) => d }) } };
  return original.call(this, name, ...rest);
};
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = original;

(async () => {
  const calls = [], posts = [];
  const client = { connected: true, on() {}, request: async (method, params) => { calls.push({ method, params }); return {}; } };
  let refreshed = 0;
  const model = { onDidChange() {}, refresh: async () => { refreshed++; } };
  const center = new CommandCenter({ subscriptions: [] }, model, { client, model, launcher: {} });
  center.panel = { webview: { postMessage: message => posts.push(message) } };
  center.pushOverseer = async () => { posts.push({ type: 'overseer-refreshed' }); };

  await center.receive({ type: 'goalNeedAnswer', runId: 'agent-a', revision: 7, partId: 'sdk' });
  assert.deepEqual(calls, [{ method: 'goal.need.answer', params: {
    run_id: 'agent-a', revision: 7, part_id: 'sdk', answer: 'resume',
  } }]);
  assert.equal(refreshed, 1);
  assert(posts.some(message => message.type === 'overseer-refreshed'));
  await assert.rejects(center.receive({ type: 'goalNeedAnswer', runId: 'agent-a', revision: 0, partId: 'sdk' }), /no longer valid/i);
  assert.equal(calls.length, 1, 'invalid or stale card fields never reach the daemon');
  console.log('dependency Needs card resumes the exact frozen part PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
