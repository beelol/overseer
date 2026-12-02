const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
const vscode = { workspace: { isTrusted: true }, window: {}, commands: {} };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { Continuity } = require('../../extension/src/continuity');
Module._load = originalLoad;

(async () => {
  const calls = [];
  const controller = Object.create(Continuity.prototype);
  controller.client = { request: async (method, params) => { calls.push([method, params]); return {}; } };
  controller.model = { scheduleRefresh() {} };
  controller.refresh = async () => {};
  await controller.act({ action: 'local_model', tag: 'qwen3-coder:30b', allowed: false });
  assert.deepEqual(calls, [['settings.local_model.set', { tag: 'qwen3-coder:30b', allowed: false }]]);
  console.log('Continuity local-model checkbox uses the atomic daemon method');
})().catch(error => { console.error(error); process.exitCode = 1; });
