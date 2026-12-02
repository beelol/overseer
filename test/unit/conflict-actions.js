// AC-192: every conflict card uses the daemon's one action method and refreshes the shared
// Overseer conversation, including when the card is shown before an agent is selected.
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
  const client = { connected: true, on() {}, request: async (method, params) => { calls.push({ method, params }); return { state: 'resolved' }; } };
  const model = { onDidChange() {}, refresh: async () => {} };
  const center = new CommandCenter({ subscriptions: [] }, model, { client, model, launcher: {} });
  center.panel = { webview: { postMessage: m => posts.push(m) } };
  center.pushOverseer = async () => { posts.push({ type: 'refreshed' }); };
  await center.receive({ type: 'conflictAction', id: 'c-1', how: 'sequence', keeper: 'r-a' });
  assert.deepEqual(calls, [{ method: 'conflict.resolve', params: { id: 'c-1', how: 'sequence', keeper: 'r-a', by: 'owner' } }]);
  assert(posts.some(p => p.type === 'refreshed'), 'the updated card is fetched after the action');
  console.log('conflict cards route actions through the daemon and refresh PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
