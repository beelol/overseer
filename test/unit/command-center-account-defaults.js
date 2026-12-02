const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? {} : originalLoad.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = originalLoad;
(async () => {
  const calls = [], posts = [];
  const settings = { enabled: true, excludedProfiles: ['profile-b'] };
  const center = Object.create(CommandCenter.prototype);
  center.panel = { webview: { postMessage: message => posts.push(message) } };
  center.handlers = { launcher: {
    async setAutoAccount(id, allowed) { calls.push({ id, allowed }); return settings; },
    async data() { throw Error('Account confirmation must not refresh native account/model catalogs'); },
  } };
  await center.receive({ type: 'composerAutoAccount', id: 'profile-b', allowed: false });
  assert.deepEqual(calls, [{ id: 'profile-b', allowed: false }]);
  assert.deepEqual(posts, [], 'only the Continuity controller publishes settings, never a possibly older RPC acknowledgement');
  center.handlers.launcher.setAutoAccount = async () => { throw Error('Save refused'); };
  await assert.rejects(center.receive({ type: 'composerAutoAccount', id: 'profile-a', allowed: true }), /Save refused/);
  assert.equal(posts.length, 0, 'failed save does not publish invented settings');
  let complete;
  center.handlers.launcher.setAutoAccount = () => new Promise(resolve => { complete = resolve; });
  const saving = center.receive({ type: 'composerAutoAccount', id: 'profile-a', allowed: false });
  center.panel = undefined;
  complete(settings); await saving;
  assert.equal(posts.length, 0, 'closing home during a save does not post to a disposed panel');
  console.log('Home account defaults confirmed response without catalog refresh PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
