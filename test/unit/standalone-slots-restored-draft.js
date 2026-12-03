// A reload never raises "Do you want to save the changes you made to a.txt?" (scenario-review). After a reload the workbench restores a review's unsaved Diffs draft from its hot-exit
// backup as a tab that reads clean until its document is resolved. The guard used to close such a
// tab, and the review resolved the same document meanwhile, so the close found it dirty and asked.
// The guard never closes a slot's tab itself now: it hands every stray to the File window, which
// shows the same document first and only then closes the slot's tab (test/unit/file-window.js).
// No app, daemon or model is launched. Run: node test/unit/standalone-slots-restored-draft.js
const assert = require('assert'), Module = require('module');
class TabInputText { constructor(uri) { this.uri = uri; } }
class TabInputTextDiff { constructor(original, modified) { this.original = original; this.modified = modified; } }
const closed = [];
const vscode = { TabInputText, TabInputTextDiff,
  window: { tabGroups: { all: [], onDidChangeTabs: () => ({ dispose() {} }), close: async tab => { closed.push(tab.label); return true; } } } };
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneSlots } = require('../../extension/src/standalone-slots'); Module._load = load;
const file = p => ({ scheme: 'file', fsPath: p });
(async () => {
  const adopted = [];
  const slots = Object.create(StandaloneSlots.prototype);
  Object.assign(slots, { routing: false, stuck: new WeakSet(), log: () => {}, files: { adopt: async tab => { adopted.push(tab.label); return true; } } });
  const tabs = [
    { label: 'a.txt', isDirty: false, input: new TabInputText(file('/w/a.txt')) },
    { label: 'c.txt', isDirty: false, input: new TabInputTextDiff(file('/git/c.txt'), file('/w/c.txt')) },
    { label: 'shown dirty', isDirty: true, input: new TabInputText(file('/w/d.txt')) },
  ];
  assert.strictEqual(await slots.route(tabs), 3);
  assert.deepStrictEqual(adopted, ['a.txt', 'c.txt', 'shown dirty'], 'every stray, a restored draft and a dirty tab included, goes to the File window with its text');
  assert.deepStrictEqual(closed, [], 'the guard itself never closes a tab (so never asks to save one)');
  assert.strictEqual(slots.routing, false);
  // AC-305: the Diffs editor's own unsaved buffer (its background tab) is part of the Agent view, not
  // a stray, so Reset keeps it quietly instead of asking the owner to save or revert.
  const held = { toString: () => 'file:///w/held.txt', scheme: 'file', fsPath: '/w/held.txt' };
  const heldTab = { label: 'held.txt', isDirty: true, input: new TabInputText(held) }, otherTab = { label: 'other.txt', isDirty: true, input: new TabInputText({ ...file('/w/o.txt'), toString: () => 'file:///w/o.txt' }) };
  Object.assign(slots, { review: { manager: { editing: { documents: new Map([['file:///w/held.txt', {}]]) } } }, arrangement: { mainGroups: () => [{ tabs: [heldTab, otherTab] }] } });
  assert.deepStrictEqual(slots.strays().map(t => t.label), ['other.txt'], 'a Diffs-held unsaved buffer is not a stray; another unsaved file still is');
  console.log('restored unsaved drafts are never closed by the guard (no save prompt on reload); a Diffs-held buffer is not a stray: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
