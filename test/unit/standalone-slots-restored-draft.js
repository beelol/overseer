// A reload never raises "Do you want to save the changes you made to a.txt?" (scenario-review). After a reload the workbench restores a review's unsaved Diffs draft from its hot-exit
// backup as a tab that reads clean until its document is resolved. The slots moved it out of a fixed
// slot by closing it, and the review resolved the same document meanwhile, so the close found it
// dirty and asked. A tab is closed only when its document, resolved first, is clean.
// No app, daemon or model is launched. Run: node test/unit/standalone-slots-restored-draft.js
const assert = require('assert'), Module = require('module');
class TabInputText { constructor(uri) { this.uri = uri; } }
class TabInputTextDiff { constructor(original, modified) { this.original = original; this.modified = modified; } }
const docs = new Map(), closed = [], opened = [];
const vscode = { TabInputText, TabInputTextDiff,
  window: { tabGroups: { all: [], onDidChangeTabs: () => ({ dispose() {} }), close: async tab => { closed.push(tab.label); return true; } } },
  workspace: { openTextDocument: async uri => { opened.push(uri.fsPath); if (!docs.has(uri.fsPath)) throw new Error('cannot open'); return docs.get(uri.fsPath); } } };
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneSlots } = require('../../extension/src/standalone-slots'); Module._load = load;
const file = p => ({ scheme: 'file', fsPath: p });
(async () => {
  const slots = Object.create(StandaloneSlots.prototype);
  Object.assign(slots, { routing: false, log: () => {}, agentFor: () => undefined, show: async () => true });
  // A restored draft: the tab reads clean, its document (from the backup) is dirty.
  docs.set('/w/a.txt', { isDirty: true });
  // A clean file, a diff of a clean file, and a file that can no longer be opened.
  docs.set('/w/b.txt', { isDirty: false });
  docs.set('/w/c.txt', { isDirty: false });
  const tabs = [
    { label: 'a.txt', isDirty: false, input: new TabInputText(file('/w/a.txt')) },
    { label: 'b.txt', isDirty: false, input: new TabInputText(file('/w/b.txt')) },
    { label: 'c.txt', isDirty: false, input: new TabInputTextDiff(file('/git/c.txt'), file('/w/c.txt')) },
    { label: 'gone.txt', isDirty: false, input: new TabInputText(file('/w/gone.txt')) },
    { label: 'shown dirty', isDirty: true, input: new TabInputText(file('/w/d.txt')) },
  ];
  await slots.route(tabs);
  assert.deepStrictEqual(closed, ['b.txt', 'c.txt', 'gone.txt'], 'only clean editors close; the restored draft and a dirty tab stay');
  assert.ok(opened.includes('/w/a.txt') && opened.includes('/w/c.txt'), 'each tab\'s document (a diff\'s changed side) is resolved before the close');
  assert.ok(!opened.includes('/w/d.txt'), 'a tab already marked dirty is kept without resolving it');
  assert.strictEqual(slots.routing, false);
  // AC-305: the Diffs editor's own unsaved buffer (its background tab) is part of the Agent view, not
  // a stray, so Reset keeps it quietly instead of asking the owner to save or revert.
  const held = { toString: () => 'file:///w/held.txt', scheme: 'file', fsPath: '/w/held.txt' };
  const heldTab = { label: 'held.txt', isDirty: true, input: new TabInputText(held) }, otherTab = { label: 'other.txt', isDirty: true, input: new TabInputText({ ...file('/w/o.txt'), toString: () => 'file:///w/o.txt' }) };
  Object.assign(slots, { review: { manager: { editing: { documents: new Map([['file:///w/held.txt', {}]]) } } }, arrangement: { mainGroups: () => [{ tabs: [heldTab, otherTab] }] } });
  assert.deepStrictEqual(slots.strays().map(t => t.label), ['other.txt'], 'a Diffs-held unsaved buffer is not a stray; another unsaved file still is');
  console.log('restored unsaved drafts are never closed (no save prompt on reload); a Diffs-held buffer is not a stray: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
