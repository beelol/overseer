const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
const commands = [];
const vscode = { workspace: { isTrusted: true }, commands: { async executeCommand(...args) { commands.push(args); } } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { NewTaskPanel } = require('../../extension/src/new-task');
Module._load = originalLoad;
(async () => {
  const calls = [], posts = [];
  const confirmed = { enabled: false, excludedProfiles: ['b'] };
  let refused = false;
  const launcher = {
    async setAutoAccount(id, allowed) { calls.push({ id, allowed }); if (refused) throw Error('Account save refused'); return confirmed; },
    async data() { throw Error('Account confirmation must not trigger a catalog refresh'); },
    async start() { throw Error('Account defaults must not start an agent'); },
  };
  const panel = new NewTaskPanel({}, { request() { throw Error('No extra daemon request'); } }, {}, {
    launcher, column: () => null, selectRun() { throw Error('No agent selection'); },
  });
  panel.panel = { webview: { postMessage: message => posts.push(message) } };
  await panel.receive({ type: 'composerAutoAccount', id: 'b', allowed: false });
  assert.deepEqual(calls, [{ id: 'b', allowed: false }], 'full form forwards stable ID and Boolean to the trusted launcher');
  assert.deepEqual(posts, [], 'only the Continuity controller publishes settings, never a possibly older RPC acknowledgement');
  refused = true;
  await assert.rejects(panel.receive({ type: 'composerAutoAccount', id: 'a', allowed: true }), /Account save refused/);
  assert.equal(posts.length, 0, 'failed save emits no false confirmation');
  let confirmSave;
  launcher.setAutoAccount = () => new Promise(resolve => { confirmSave = resolve; });
  const saving = panel.receive({ type: 'composerAutoAccount', id: 'a', allowed: false });
  panel.panel = undefined;
  confirmSave(confirmed);
  await saving;
  assert.equal(posts.length, 0, 'full form closed during a save receives no confirmation');
  await panel.receive({ type: 'command', command: 'overseer.addProfile' });
  await panel.receive({ type: 'command', command: 'overseer.continuity.act', args: { action: 'toggle' } });
  assert.deepEqual(commands, [['overseer.addProfile'], ['overseer.continuity.act', { action: 'toggle' }]], 'full form routes only its supported account/Continuity controls');
  await assert.rejects(panel.receive({ type: 'command', command: 'workbench.action.quit' }), /not available/);
  vscode.workspace.isTrusted = false;
  await assert.rejects(panel.receive({ type: 'command', command: 'overseer.addProfile' }), /Trust/);
  assert.equal(commands.length, 2, 'unknown or untrusted command has no effect');
  console.log('Full form account defaults and bounded trusted controls PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
