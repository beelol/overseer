// Real full-form HTML/host/browser state composition; no native popover or layout checks.
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const { JSDOM, VirtualConsole } = require(process.env.JSDOM_MODULE || '../../phone/node_modules/jsdom');
const root = process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..');
let dom, changed;
const posts = [], errors = [], messages = [];
const panel = { webview: { cspSource: 'fixture', asWebviewUri: () => ({ toString: () => 'fixture.js' }),
  onDidReceiveMessage() {}, postMessage(m) { posts.push(m); if (dom) dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: m })); } }, onDidDispose() {} };
const vscode = { workspace: { isTrusted: true }, ViewColumn: { Active: 1 }, Uri: { joinPath: () => ({}) }, window: { createWebviewPanel: () => panel } };
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { NewTaskPanel } = require('../../extension/src/new-task');
const { TaskLauncher } = require('../../extension/src/task-launcher'); Module._load = load;
(async () => {
 try {
  let accounts = [{ id: 'a', name: 'Selected account', harnesses: ['codex'], signedIn: true, signedInKnown: true },
    { id: 'b', name: 'Other account', harnesses: ['claude'], signedIn: true, signedInKnown: true }];
  let settings = { enabled: true, excludedProfiles: ['a'] };
  const fixture = { trusted: true, accounts, repos: [{ name: 'Fixture', path: '/fixture' }],
    harnesses: [{ harness: 'codex', installed: true }, { harness: 'claude', installed: true }],
    continuity: { settings, connection: { state: 'online' }, local: { models: [] } } };
  let catalogReads = 0;
  const launcher = { accounts: () => accounts, async data() { assert.equal(++catalogReads, 1, 'only initial ready reads native catalog'); return fixture; },
    setAutoAccount:TaskLauncher.prototype.setAutoAccount,
    client:{async request(method,{id,allowed}){ assert.equal(method,'settings.account.set'); assert.equal(id,'b'); assert.equal(allowed,false); settings={...settings,excludedProfiles:['a','b']}; return {settings}; }},
    async refreshAccountSettings(){ panel.webview.postMessage({type:'continuity',data:{...fixture.continuity,settings}}); } };
  const model = { onDidChange(fn) { changed = fn; return { dispose() {} }; } };
  const host = new NewTaskPanel({ extensionUri: {} }, {}, model, { launcher, selectRun() { throw Error('No agent may start'); }, column: () => 1 });
  // The standalone app's windows (extension.js always sets them): the full form opens as a window of its own.
  host.windows = { openTools: () => [], async openTool(_id, _title, make) { make(1); } };
  await host.open();
  const vc = new VirtualConsole(); vc.on('jsdomError', e => errors.push(e.message));
  dom = new JSDOM(panel.webview.html, { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window, matches = w.Element.prototype.matches;
  w.Element.prototype.matches = function (s) { return s === ':popover-open' ? false : matches.call(this, s); };
  w.HTMLElement.prototype.hidePopover = function () {};
  w.acquireVsCodeApi = () => ({ getState: () => ({ repo: '/fixture', harness: 'codex', account: 'a', prompt: 'Keep this task' }), setState() {}, postMessage: m => messages.push(m) });
  for (const file of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js', 'continuity-text.js', 'continuity.js', 'prompt-tools.js', 'new-task.js'])
    w.eval(fs.readFileSync(path.join(root, 'extension/media', file), 'utf8'));
  await host.receive({ type: 'ready' });
  const checks = () => [...w.document.querySelectorAll('#continuity-settings .auto-accounts input[type=checkbox]')];
  assert.equal(checks().length, 2, 'full form contains shared Continuity account checklist');
  assert.deepEqual(checks().map(c => c.checked), [false, true]);
  assert.equal(w.document.querySelector('#accounts [aria-checked=true]').dataset.value, 'a', 'manual choice remains explicit despite exclusion from defaults');
  checks()[1].click();
  const request = messages.find(m => m.type === 'composerAutoAccount'); assert(request, 'full-form checkbox reaches host channel');
  assert(checks()[1].checked && checks()[1].disabled);
  await host.receive(request);
  assert.deepEqual(checks().map(c => c.checked), [false, false], 'actual launcher refresh publishes canonical Continuity settings to the browser');
  assert(!checks()[1].disabled);
  accounts = [...accounts, { id: 'c', name: 'New account', harnesses: ['opencode'], signedInKnown: false }]; changed();
  assert.equal(checks().length, 3); assert(checks()[2].checked, 'added account is allowed by default');
  assert.match(checks()[2].closest('label').textContent, /status unavailable/i);
  assert.equal(w.document.querySelector('#accounts [aria-checked=true]').dataset.value, 'a');
  assert.equal(w.document.querySelector('#prompt').value, 'Keep this task');
  accounts = accounts.filter(a => a.id !== 'b'); changed(); assert.equal(checks().length, 2, 'removed account disappears');
  vscode.workspace.isTrusted = false; changed(); assert(checks().every(c => c.disabled));
  assert.equal(catalogReads, 1, 'account changes use cached metadata');
  assert.deepEqual(errors, [], 'no swallowed full-form DOM event failures');
  console.log('Full form shared account host/browser DOM composition PASS (native layout not qualified)');
 } finally { dom?.window.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
