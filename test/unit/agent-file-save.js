// Exercise the standalone Agent file editor and its host with deliberately delayed acknowledgements.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), vm = require('node:vm');
const Module = require('node:module');
const source = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
const original = Module._load;
const vscode = { env: {}, Uri: { joinPath: path.join } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : original.call(this, name, ...args); };
const { ReviewManager } = require('../../extension/branch-diff/review/panel');
const { PresentationCache } = require('../../extension/branch-diff/review/presentation');

function editor() {
  const sent = [], elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { dataset: {} });
    return elements.get(id);
  };
  let change;
  const widget = {
    onDidChangeModelContent(fn) { change = fn; }, setModel(model) { this.model = model; },
    addCommand() {}, updateOptions() {}, setScrollTop() {}, layout() {}, revealLineInCenter() {}, setPosition() {},
  };
  const monaco = { KeyMod: {}, KeyCode: {}, Uri: { from() {} }, editor: {
    create: () => widget, createModel: text => ({ getValue: () => text, type(value) { text = value; change(); }, dispose() {} }),
  } };
  const context = vm.createContext({ document: { getElementById: element, body: element('body') },
    vscode: { postMessage: m => sent.push(m) }, monaco, markShown() {}, loadMonaco() {}, language() {}, followOptions() {},
    requestAnimationFrame() {}, view: 'diffs', stopped: false });
  const evalInEditor = script => vm.runInContext(script, context);
  evalInEditor(source.slice(source.indexOf('let fileEditor,'), source.indexOf('function openSurfaceFile(')));
  evalInEditor('function receive(value) {' + source.slice(source.indexOf("if (value.type === 'fileSaved')"), source.indexOf("if (value.type === 'overseerWindow' && typeof")) + '}');
  return { ...context, element, sent, widget, dirty: () => evalInEditor('fileDirty()') };
}

async function attach(root) {
  const posted = [], refreshes = [];
  const manager = Object.assign(Object.create(ReviewManager.prototype), {
    context: { extensionUri: '/fixture' }, panels: new Map(), shells: new Map(), presentations: new PresentationCache(),
    editing: { receive: () => false }, host: { refreshLanding: id => refreshes.push(id) }, message: () => ({ type: 'snapshot' }),
  });
  const session = { overseer: { runId: 'build', runTitle: 'Build CRM' }, repo: { rootUri: { fsPath: root, toString: () => root } },
    mode: 'workingTree', invalidate() {}, ready: async () => ({ files: [] }) };
  const panel = { onDidChangeViewState() {}, onDidDispose() {}, webview: {
    asWebviewUri: value => value, onDidReceiveMessage(callback) { panel.receive = callback; },
    async postMessage(value) { posted.push(value); return true; },
  } };
  await manager.attach(session, panel);
  return { posted, refreshes, async request(m) {
    posted.length = 0;
    await panel.receive(m);
    return posted[0];
  } };
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-save-'));
  try {
    const file = path.join(root, 'contacts.js');
    fs.writeFileSync(file, 'initial');
    const host = await attach(root), page = editor();
    const open = async seq => page.showSurfaceFile(await host.request({ type: 'fileOpen', seq, path: 'contacts.js' }));
    const type = value => page.widget.model.type(value);
    await open(1);
    type('save this version');
    page.saveFile();
    const first = await host.request(page.sent.shift());
    assert.equal(fs.readFileSync(file, 'utf8'), 'save this version');
    type('new typing while waiting');
    page.receive(first);
    assert(page.dirty(), 'the first save cannot mark newer typing saved');
    assert.equal(page.element('file-save').hidden, false);
    await open(2);
    assert.equal(page.widget.model.getValue(), 'new typing while waiting', 'reopening the same file keeps its edits');
    page.closeFile();
    assert(page.dirty(), 'Back warns about unsaved text');
    await page.showSurfaceFile({ seq: 3, path: 'other.js', text: 'other' });
    assert.equal(page.widget.model.getValue(), 'new typing while waiting', 'Back cannot authorize a different discard');
    page.saveFile();
    type('queued save');
    page.saveFile();
    type('later edit');
    assert.equal(page.sent.length, 1, 'only one save is in flight');
    page.receive(await host.request(page.sent.shift()));
    page.receive(await host.request(page.sent.shift()));
    assert.equal(fs.readFileSync(file, 'utf8'), 'queued save');
    assert(page.dirty(), 'additional typing after the second save remains unsaved');
    page.saveFile();
    page.receive(await host.request(page.sent.shift()));
    assert.equal(page.element('file-state').textContent, 'Saved');
    assert(!page.dirty());
    assert.deepEqual(host.refreshes, Array(4).fill('build'));

    type('my final edit');
    for (const revision of [1, 2]) {
      fs.writeFileSync(file, 'agent edit ' + revision);
      fs.utimesSync(file, revision, revision);
      page.saveFile();
      page.receive(first);
      assert(page.dirty(), 'stale save response ignored');
      const response = await host.request(page.sent.shift());
      assert(response.conflict, 'always check which version the owner is about to replace');
      page.receive(response);
      assert.equal(fs.readFileSync(file, 'utf8'), 'agent edit ' + revision);
      assert(page.dirty());
    }
    page.saveFile();
    page.receive(await host.request(page.sent.shift()));
    assert.equal(fs.readFileSync(file, 'utf8'), 'my final edit');
    assert(!page.dirty());
    console.log('PASS Agent view saves the submitted text and protects edits during saves and navigation');
  } finally { fs.rmSync(root, { force: true, recursive: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { Module._load = original; });
