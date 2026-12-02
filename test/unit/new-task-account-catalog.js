const assert = require('assert'), Module = require('module');
const load = Module._load, posts = [];
let changed, disposed, listenerDisposed = false;
const panel = {
  webview: { cspSource: 'fixture', asWebviewUri: () => ({ toString: () => 'fixture.js' }), postMessage: m => posts.push(m), onDidReceiveMessage() {} },
  onDidDispose(fn) { disposed = fn; },
};
const vscode = { workspace: { isTrusted: true }, ViewColumn: { Active: 1 },
  Uri: { joinPath: () => ({}) }, window: { tabGroups: { all: [] }, createWebviewPanel: () => panel } };
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { NewTaskPanel } = require('../../extension/src/new-task'); Module._load = load;
(async () => {
  let accounts = [{ id: 'a', name: 'First', signedInKnown: false }];
  const model = { onDidChange(fn) { changed = fn; return { dispose() { listenerDisposed = true; } }; } };
  const launcher = { accounts: () => accounts, data() { throw Error('Metadata changes must not probe native catalogs'); } };
  const form = new NewTaskPanel({ extensionUri: {} }, {}, model, { launcher, selectRun() {} });
  form.windows = { openTools: () => [], async openTool(_id, _title, make) { make(1); } }; // the standalone app's windows
  await form.open();
  assert.equal(typeof changed, 'function', 'open full form subscribes to account metadata changes');
  changed();
  assert.deepEqual(posts, [{ type: 'accountCatalog', accounts, trusted: true }]);
  changed(); assert.equal(posts.length, 1, 'unchanged run activity does not resend account metadata');
  accounts = [...accounts, { id: 'b', name: 'Same name', signedInKnown: true, signedIn: false }];
  changed(); assert.deepEqual(posts.at(-1).accounts.map(a => a.id), ['a', 'b'], 'added accounts reach the open form');
  accounts = [{ ...accounts[1], name: 'Renamed', signedIn: true }];
  changed(); assert.equal(posts.at(-1).accounts.length, 1, 'removed account no longer appears');
  assert.equal(posts.at(-1).accounts[0].name, 'Renamed'); assert(posts.at(-1).accounts[0].signedIn);
  vscode.workspace.isTrusted = false; changed(); assert.equal(posts.at(-1).trusted, false);
  const count = posts.length; disposed(); changed();
  assert(listenerDisposed, 'closing full form disposes its model listener');
  assert.equal(posts.length, count, 'disposed form receives no metadata');
  console.log('Full form account catalog synchronization without native probes PASS');
})().catch(e => { console.error(e); process.exitCode = 1; });
