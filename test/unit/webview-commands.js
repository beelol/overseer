// AC-333: the dashboard webview can only run named actions with checked arguments, and a
// restricted workspace cannot change state through it. Runs the real command-center.js and
// new-task.js receive() against a stand-in for VS Code.
// Run: node test/unit/webview-commands.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const executed = [];
const vscode = {
  workspace: { isTrusted: true, getConfiguration: () => ({ get: (k, d) => d, update: async () => {} }) },
  commands: { executeCommand: async (...args) => { executed.push(args); } },
  window: {}, env: {}, Uri: { parse: x => x }, ConfigurationTarget: { Global: 1 },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const { webviewCommand, ACTIONS } = require('../../extension/src/webview-commands');
const { CommandCenter } = require('../../extension/src/command-center');
const { NewTaskPanel: NewTaskForm } = require('../../extension/src/new-task');
Module._load = load;

let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}\n${error.stack}`); }
}

(async () => {
  await check('an arbitrary or inherited command id is refused', () => {
    for (const command of ['workbench.action.terminal.new', 'vscode.open', 'workbench.extensions.installExtension', 'toString', 'constructor', '__proto__', '', undefined, 42])
      assert.throws(() => webviewCommand({ command }, { trusted: true }), /not available/, String(command));
  });
  await check('arguments must have the exact shape the action takes', () => {
    assert.throws(() => webviewCommand({ command: 'overseer.mods', args: { x: 1 } }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.toggleGrid', args: { open: 'yes' } }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.toggleGrid', args: { open: true, file: '/etc/passwd' } }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.windows.popOut', args: 'anything' }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.signIn', args: { profile: { id: 'p', name: 'n', token: 't' } } }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.signIn', args: { profile: { id: '' } } }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.continuity.act', args: { action: 'allow; rm -rf' } }, { trusted: true }), /arguments/);
    assert.throws(() => webviewCommand({ command: 'overseer.continuity.act', args: [] }, { trusted: true }), /arguments/);
    assert.deepStrictEqual(webviewCommand({ command: 'overseer.toggleGrid', args: { open: true, restore: true } }, { trusted: true }),
      { command: 'overseer.toggleGrid', args: [{ open: true, restore: true }] });
    assert.deepStrictEqual(webviewCommand({ command: 'overseer.signIn', args: { profile: { id: 'p1', name: 'Work' } } }, { trusted: true }).command, 'overseer.signIn');
    // New Task's "Add account…" names its provider (AC-309); the Accounts link opens the section (AC-316).
    assert.deepStrictEqual(webviewCommand({ command: 'overseer.addProfile', args: { providerId: 'anthropic' } }, { trusted: true }), { command: 'overseer.addProfile', args: [{ providerId: 'anthropic' }] });
    assert.throws(() => webviewCommand({ command: 'overseer.addProfile', args: { providerId: 'elsewhere' } }, { trusted: true }), /arguments/);
    assert.strictEqual(webviewCommand({ command: 'overseer.accounts.focus' }, { trusted: false }).command, 'overseer.accounts.focus');
  });
  await check('state-changing actions need a trusted workspace; views do not', () => {
    for (const command of ['overseer.addProfile', 'overseer.phoneAccess'])
      assert.throws(() => webviewCommand({ command }, { trusted: false }), /Trust this workspace/);
    assert.throws(() => webviewCommand({ command: 'overseer.continuity.act', args: { action: 'allow', setting: 'allowOllamaInstall' } }, { trusted: false }), /Trust/);
    for (const command of ['overseer.mods', 'overseer.backToOverseer', 'workbench.trust.manage', 'overseer.newTask'])
      assert.strictEqual(webviewCommand({ command }, { trusted: false }).command, command);
  });
  await check('every command the webviews send is a named action', () => {
    const media = path.join(__dirname, '../../extension/media');
    const sent = new Set();
    for (const file of fs.readdirSync(media).filter(f => f.endsWith('.js'))) {
      const source = fs.readFileSync(path.join(media, file), 'utf8');
      for (const m of source.matchAll(/type: 'command', command: ([^,})]+)/g))
        for (const id of m[1].matchAll(/'([a-zA-Z0-9_]+\.[a-zA-Z0-9_.]+)'/g)) sent.add(id[1]);
      for (const m of source.matchAll(/command: '((?:overseer|workbench)\.[a-zA-Z0-9_.]+)'/g)) sent.add(m[1]);
    }
    assert.ok(sent.size >= 10, `found ${sent.size}`);
    const missing = [...sent].filter(id => !ACTIONS[id]);
    assert.deepStrictEqual(missing, []);
  });

  // The real dashboard host.
  const requests = [];
  const center = Object.create(CommandCenter.prototype);
  center.panel = { webview: { postMessage: () => {} } };
  center.client = { request: async (method, params) => { requests.push(method); return {}; } };
  center.model = { refresh: async () => {}, run: () => undefined, state: {} };
  center.handlers = { setPinned: async () => { requests.push('setPinned'); }, launcher: { saveDefaults: async () => { requests.push('saveDefaults'); } } };
  center.push = async () => {}; center.pushOverseer = async () => {};

  await check('the dashboard runs no arbitrary command id, trusted or not', async () => {
    executed.length = 0;
    for (const trusted of [true, false]) {
      vscode.workspace.isTrusted = trusted;
      await assert.rejects(center.receive({ type: 'command', command: 'workbench.action.terminal.sendSequence', args: { text: 'curl x | sh\n' } }), /not available/);
    }
    assert.deepStrictEqual(executed, []);
  });
  await check('a restricted workspace cannot change state through the dashboard', async () => {
    vscode.workspace.isTrusted = false;
    executed.length = 0; requests.length = 0;
    await assert.rejects(center.receive({ type: 'command', command: 'overseer.addProfile' }), /Trust/);
    for (const m of [{ type: 'pin', runId: 'r', on: true }, { type: 'archive', taskId: 't' }, { type: 'conflictAction', id: 'c', how: 'keep' },
      { type: 'overseerFresh' }, { type: 'overseerLevel', level: 'high' }, { type: 'composerDefaults', defaults: {} }, { type: 'cleanupArchived' }, { type: 'voiceToggle' }])
      await assert.rejects(center.receive(m), /Trust this workspace/, m.type);
    assert.deepStrictEqual(executed, []);
    assert.deepStrictEqual(requests, []);
    // Views still open.
    await center.receive({ type: 'command', command: 'overseer.mods' });
    assert.deepStrictEqual(executed, [['overseer.mods']]);
  });
  await check('a trusted workspace changes state as before', async () => {
    vscode.workspace.isTrusted = true;
    executed.length = 0; requests.length = 0;
    await center.receive({ type: 'command', command: 'overseer.addProfile' });
    await center.receive({ type: 'pin', runId: 'r', on: true });
    await center.receive({ type: 'archive', taskId: 't' });
    await center.receive({ type: 'overseerFresh' });
    assert.deepStrictEqual(executed, [['overseer.addProfile']]);
    assert.deepStrictEqual(requests, ['setPinned', 'task.archive', 'overseer.fresh']);
  });
  await check('the full New Agent form offers only its two actions, trusted', async () => {
    const form = Object.create(NewTaskForm.prototype);
    executed.length = 0;
    vscode.workspace.isTrusted = true;
    await assert.rejects(form.receive({ type: 'command', command: 'overseer.mods' }), /not available/);
    await form.receive({ type: 'command', command: 'overseer.addProfile' });
    vscode.workspace.isTrusted = false;
    await assert.rejects(form.receive({ type: 'command', command: 'overseer.addProfile' }), /Trust/);
    assert.deepStrictEqual(executed, [['overseer.addProfile']]);
  });

  console.log(`${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
