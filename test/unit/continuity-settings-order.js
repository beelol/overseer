const assert = require('assert');
const { EventEmitter } = require('events');
const Module = require('module');
const originalLoad = Module._load;

let configured;
const configurationListeners = [];
const vscode = {
  window: { createStatusBarItem: () => ({ hide() {}, show() {} }) },
  StatusBarAlignment: { Left: 0 },
  ConfigurationTarget: { Global: 1 },
  workspace: {
    getConfiguration: () => ({
      inspect: key => configured === undefined ? {} : { globalValue: key === 'excludedProfiles' ? configured : undefined },
      update: async (key, value) => {
        if (key === 'excludedProfiles') configured = value;
      },
    }),
    onDidChangeConfiguration: listener => {
      configurationListeners.push(listener);
      return {};
    },
  },
  commands: { registerCommand: () => ({}), executeCommand: () => {} },
};
Module._load = function (name, ...args) {
  return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args);
};
const { Continuity } = require('../../extension/src/continuity');
Module._load = originalLoad;

const snapshot = excludedProfiles => ({
  settings: { enabled: true, excludedProfiles },
  connection: { state: 'online', acts_offline: false },
  local: { models: [], pick: null },
  waiting: [],
});

(async () => {
  const client = new EventEmitter();
  client.connected = true;
  const settingsWrites = [];
  client.request = async (method, params) => {
    if (method === 'settings.set') {
      settingsWrites.push(params.values);
      return { settings: snapshot(params.values.excludedProfiles).settings };
    }
    if (method === 'continuity.ui') return snapshot(['second']);
    throw new Error(method);
  };
  const controller = new Continuity(
    { subscriptions: [] },
    client,
    { onDidChange() {}, emitter: { fire() {} } },
    { say() {}, views: () => ({}) },
  );
  controller.draw = () => {};
  controller.push = () => {};
  controller.data = snapshot(['first', 'second']);

  // Window mirroring writes the old daemon value. Hold its configuration
  // callback until after a newer atomic account edit arrives from elsewhere.
  await controller.mirror();
  assert.deepEqual(configured, ['first', 'second']);
  // VS Code may emit more than one broad configuration callback for a
  // mirrored batch. The first must not retire suppression for later ones.
  configurationListeners[0]({ affectsConfiguration: key => key === 'overseer.continuity' });
  await new Promise(resolve => setImmediate(resolve));
  client.emit('event', {
    kind: 'continuity_settings',
    payload: { settings: snapshot(['second']).settings },
  });
  clearTimeout(controller.timer);
  configurationListeners[0]({ affectsConfiguration: key => key === 'overseer.continuity' });
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(settingsWrites, [],
    'a delayed callback from mirroring old settings must not overwrite a newer atomic account choice');
  assert.deepEqual(controller.data.settings.excludedProfiles, ['second']);
  console.log('Continuity ignores stale callbacks from its own settings mirror');
})().catch(error => { console.error(error); process.exitCode = 1; });
