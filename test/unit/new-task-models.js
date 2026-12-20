// The real full New Agent form, from its HTML through the launcher to task.create.
const assert = require('assert');
const fs = require('fs'), path = require('path'), Module = require('module');
const { JSDOM, VirtualConsole } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const vscode = {
  workspace: { isTrusted: true, textDocuments: [], getConfiguration: () => ({ get: (_, fallback) => fallback }) },
  Uri: { joinPath: path.join },
};
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { NewTaskPanel } = require('../../extension/src/new-task');
const { TaskLauncher } = require('../../extension/src/task-launcher');
Module._load = load;

(async () => {
  const account = (id, harness, models) => ({ id, name: id, harnesses: [harness], signedIn: true, modelCatalog: { models } });
  const light = { id: 'light', label: 'Small model', isDefault: true, efforts: ['low', 'medium'] };
  const full = { id: 'full', label: 'Large model', efforts: ['high'] };
  const one = account('one', 'codex-app', [light, full]);
  const two = account('two', 'codex-app', [full]);
  const third = account('three', 'claude', [{ id: 'haiku', label: 'Haiku', isDefault: true }]);
  let accounts = [one, two, third], changed, saved, created;
  const model = { onDidChange(fn) { changed = fn; return { dispose() {} }; }, async refresh() {} };
  const harnesses = ['codex-app', 'claude', 'generic'].map(harness => ({ harness, installed: true }));
  const launcher = {
    accounts: () => accounts, model, async data() { return { repos: [{ name: 'CRM', path: 'crm' }], accounts, harnesses, trusted: true }; },
    start: TaskLauncher.prototype.start, defaults: () => ({}), async saveDefaults() {},
    client: { async request(method, params) { assert.equal(method, 'task.create'); created = params; return { run: { id: 'run' } }; } },
  };
  const host = new NewTaskPanel({ extensionUri: 'extension' }, {}, model, { launcher, selectRun() {} });
  const panel = { onDidDispose() {}, dispose() {}, webview: { cspSource: 'fixture', asWebviewUri: url => url, onDidReceiveMessage() {},
    postMessage(value) { w.dispatchEvent(new w.MessageEvent('message', { data: value })); } } };
  host.attach(panel);
  const errors = [], messages = [], virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', err => errors.push(err.message));
  const dom = new JSDOM(panel.webview.html, { runScripts: 'outside-only', virtualConsole });
  const w = dom.window;
  try {
    w.acquireVsCodeApi = () => ({ getState: () => ({ prompt: 'Build a contact list' }), setState: value => { saved = value; }, postMessage: m => messages.push(m) });
    for (const script of w.document.querySelectorAll('script[src]')) w.eval(fs.readFileSync(path.join(__dirname, '../..', script.src), 'utf8'));
    await host.receive({ type: 'ready' });
    const field = id => w.document.getElementById(id);
    const pick = (id, value) => field(id).querySelector('[data-value="' + value + '"]').click();
    const choose = (id, value) => { field(id).value = value; field(id).dispatchEvent(new w.Event('change')); };
    const choices = id => [...field(id).options].map(option => option.value);
    const submit = () => { field('start').click(); return messages.at(-1); };

    pick('harnesses', 'codex-app');
    pick('modes', 'current');
    assert.ok(field('ref-row').hidden);
    assert.ok(!field('model').closest('[hidden]'), 'Local still offers a model');
    assert.ok(choices('model').includes('light') && choices('model').includes('full'));
    assert.deepEqual(choices('effort'), ['', 'low', 'medium']);
    choose('effort', 'low');
    choose('model', 'full');
    assert.deepEqual(choices('effort'), ['', 'high']);
    assert.equal(field('effort').value, '', 'unsupported effort cleared');
    pick('modes', 'worktree');
    assert.equal(field('model').value, 'full', 'workspace changes preserve the model');
    assert.ok(!field('ref-row').hidden);
    pick('modes', 'current');
    pick('accounts', 'two');
    assert.ok(!choices('model').includes('light'));
    choose('model', 'full');
    choose('effort', 'high');
    pick('harnesses', 'claude');
    assert.equal(field('effort').value, '', 'a compatible effort does not leak to a different provider');
    assert.equal(field('model').value, '', 'switching providers discards the old model');
    choose('model', '__custom__');
    field('custom-model').value = 'example-light';
    field('custom-model').dispatchEvent(new w.Event('input'));
    choose('effort', 'low');
    const stale = submit();
    assert.equal(stale.form.model, 'example-light');
    assert.equal(stale.form.options.effort, 'low');
    accounts = [one, two]; changed();
    assert.ok(field('start').disabled, 'a removed account cannot start');
    await assert.rejects(host.receive(stale), /account/i);
    assert.equal(created, undefined);
    assert.equal(field('prompt').value, 'Build a contact list');

    pick('harnesses', 'generic');
    assert.ok(field('model-wrap').hidden);
    pick('harnesses', 'codex-app');
    pick('accounts', 'one');
    choose('model', 'light');
    choose('effort', 'low');
    assert.equal(saved.effort, 'low');
    accounts = [{ ...one, unusable: 'Off' }, two]; changed();
    assert.ok(field('start').disabled, 'an account that was turned off cannot start');
    accounts = [one, two]; changed();
    await host.receive(submit());
    assert.equal(created.model, 'light');
    assert.equal(created.effort, 'low');
    assert.equal(created.profile_id, 'one');
    assert.equal(created.workspace_mode, 'current');
    assert.deepEqual(errors, []);
    console.log('PASS New Agent model, effort, custom choices, account refresh and launch');
  } finally { w.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
