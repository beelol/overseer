// AC-32, AC-42: undo and redo in the Diffs editor, with hunk Accept and
// Reject as steps of the same history, and the history dropped (never replayed at stale offsets) once
// the file changes outside the editor. Drives the shipped EditingClient with a stand-in Monaco model.
const assert = require('assert/strict'), path = require('path'), { pathToFileURL } = require('url');

const element = () => ({ dataset: {}, hidden: false, children: [], textContent: '', title: '', disabled: false,
  setAttribute() {}, append(...c) { this.children.push(...c); }, replaceChildren() { this.children = []; }, get childElementCount() { return this.children.length; },
  addEventListener() {}, after() {}, contains: () => false });
const listeners = {};
global.document = { body: { dataset: { view: 'diffs' } }, activeElement: null, createElement: element, getElementById: id => (id === 'diffs' ? { contains: () => true } : element()),
  addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); } };
global.crypto ||= require('crypto').webcrypto;

/** A one-line-coordinate stand-in for a Monaco text model: offsets map to columns of line 1. */
function model(text) {
  let value = text, change;
  return {
    getValue: () => value,
    getPositionAt: offset => ({ lineNumber: 1, column: offset + 1 }),
    applyEdits(edits) {
      for (const e of edits) {
        const from = e.range.startColumn - 1, to = e.range.endColumn - 1;
        value = value.slice(0, from) + e.text + value.slice(to);
        change?.({ changes: [{ rangeOffset: from, rangeLength: to - from, text: e.text }] });
      }
    },
    onDidChangeContent: fn => { change = fn; return { dispose() {} }; },
  };
}

(async () => {
  const { EditingClient } = await import(pathToFileURL(path.join(__dirname, '../../extension/branch-diff/review/editing-client.js')).href);
  const posted = [], notices = [];
  const api = { saved: { drafts: [] }, repository: 'file:///repo', notice: m => notices.push(m), settings: () => ({}), changed() {},
    snapshot: () => ({ mode: 'workingTree', version: 1 }), vscode: { postMessage: m => posted.push(m), getState: () => ({}), setState() {} } };
  const client = new EditingClient(api);
  let focused = true;
  const editor = { hasTextFocus: () => focused, addAction: () => ({ dispose() {} }), onDidFocusEditorText: () => ({ dispose() {} }), onDidBlurEditorText: () => ({ dispose() {} }), updateOptions() {} };
  const row = { entry: { id: 'a'.repeat(64), path: 'a.txt' }, element: element(), modified: model('L1\nAGENT\nL3\n'), body: { editable: true, revision: 1 },
    editor: { getModifiedEditor: () => editor, updateOptions() {} }, save: element(), editStatus: element(), listeners: [] };
  const monaco = { KeyMod: { CtrlCmd: 1, Shift: 2 }, KeyCode: { KeyZ: 4, KeyY: 8 } };
  client.attach(row, monaco);
  const type = (at, text) => row.modified.applyEdits([{ range: { startColumn: at + 1, endColumn: at + 1 }, text }]);
  const ack = () => { const e = row.edit; client.receive({ type: 'editAccepted', id: row.entry.id, stream: e.stream, sequence: e.sequence, documentVersion: 1, saved: posted.at(-1).type === 'save' }); };
  const key = (k, shift = false) => { for (const fn of listeners.keydown) fn({ metaKey: true, key: k, shiftKey: shift, preventDefault() {}, stopImmediatePropagation() {} }); };

  // Typing, then ⌘Z and ⇧⌘Z: each goes out as an ordinary edit of the real document.
  type(2, ' DRAFT'); ack();
  assert.equal(row.modified.getValue(), 'L1 DRAFT\nAGENT\nL3\n');
  key('z');
  assert.equal(row.modified.getValue(), 'L1\nAGENT\nL3\n', '⌘Z takes the typing out');
  assert.equal(posted.at(-1).type, 'edit', 'the undo is an edit of the real document, through its checks');
  ack();
  key('z', true);
  assert.equal(row.modified.getValue(), 'L1 DRAFT\nAGENT\nL3\n', '⇧⌘Z puts it back');
  ack(); key('z'); ack();

  // Reject is a step: it writes the base text; ⌘Z writes the agent's change back; ⇧⌘Z rejects it again.
  client.reject(row, 'L1\nL3\n', 'hunk-1');
  assert.equal(posted.at(-1).type, 'save', 'Reject writes the file');
  ack();
  focused = false; document.activeElement = document.body; // the button that was clicked has gone
  key('z');
  assert.equal(row.modified.getValue(), 'L1\nAGENT\nL3\n', "undoing a reject brings the agent's change back");
  assert.equal(posted.at(-1).type, 'save', 'and writes it to disk');
  ack();
  key('y');
  assert.equal(row.modified.getValue(), 'L1\nL3\n', 'redo rejects it again');
  ack(); key('z'); ack();

  // Accept is a step: ⌘Z takes the accept back, ⇧⌘Z accepts again.
  client.accept(row, [{ type: 'hunkReview', reviewed: true, key: 'hunk-1', path: 'a.txt' }]);
  assert.deepEqual([posted.at(-1).type, posted.at(-1).reviewed], ['hunkReview', true]);
  key('z');
  assert.deepEqual([posted.at(-1).type, posted.at(-1).reviewed], ['hunkReview', false], 'undoing an accept un-marks the hunk');
  key('z', true);
  assert.deepEqual([posted.at(-1).type, posted.at(-1).reviewed], ['hunkReview', true], 'redo marks it again');

  // An outside write (the agent's) replaces the text: the history is dropped, never replayed.
  client.apply(row, { modified: 'L1\nAGENT WROTE AGAIN\nL3\n' });
  const before = posted.length;
  key('z');
  assert.equal(row.modified.getValue(), 'L1\nAGENT WROTE AGAIN\nL3\n', 'nothing is undone over a change the history did not see');
  assert.equal(posted.length, before, 'and nothing is sent');
  assert.match(notices.at(-1), /Nothing to undo|changed since/);
  console.log('Diffs editor undo/redo with Accept and Reject steps, tied to the document PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
