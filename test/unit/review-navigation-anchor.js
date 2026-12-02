// Real navigator jump must survive placeholder scroll clamping and later row growth.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
let top = 60, maximum = 0, scroll = 0, busy = true;
const row = { entry: { id: 'b' }, element: { get offsetTop() { return top; }, dataset: { loadState: 'loading' }, getAttribute: () => String(busy) }, header: { focus() {} } };
const context = vm.createContext({ rows: new Map([['b', row]]), closedFiles: new Set(),
  diffs: { get scrollTop() { return scroll; }, set scrollTop(v) { scroll = Math.min(maximum, Math.max(0, v)); } },
  document: { hasFocus: () => false, body: { dataset: {} } }, snapshot: {},
  restoreGoal: undefined, stopRestore() { context.restoreGoal = undefined; },
  fold() {}, ensure() {}, select(id) { context.selected = id; }, updateViewport() {}, persist() {},
});
vm.runInContext(source.slice(source.indexOf('function restoreAnchor(value)'), source.indexOf('function clearReadingAnchor(')), context);
vm.runInContext(source.slice(source.indexOf('function pursueRestore()'), source.indexOf('function stopRestore(')), context);
vm.runInContext(source.slice(source.indexOf('function jump(id'), source.indexOf('function changedEntries()')), context);
vm.runInContext('jump("b", true)', context);
assert.equal(scroll, 0, 'short placeholders clamp the initial scroll');
top = 482; maximum = 1500; row.element.dataset.loadState = 'rendered';
vm.runInContext('pursueRestore()', context);
assert.equal(scroll, 482, 'after rendering, the chosen file header is reached rather than the preceding file');
assert.equal(context.selected, 'b');
assert(context.restoreGoal, 'navigation stays anchored while Monaco is computing');
busy = false; vm.runInContext('pursueRestore()', context);
assert.equal(context.restoreGoal, undefined, 'completed navigation releases to model-line reading anchors');
assert.equal(context.document.body.dataset.restore, 'reached');
context.restoreGoal = undefined; scroll = 0;
vm.runInContext('jump("b")', context);
assert.equal(context.restoreGoal, undefined, 'automatic agent-line reveals retain their existing navigation path');
// Drawing the row can relayout Monaco, which re-enters pursueRestore and finishes the goal inside
// the outer call. The outer call must not then read the cleared goal: that throw ran inside the
// diff update and left the file without its Accept/Reject actions (scenario-hunks).
top = 482; maximum = 1500; scroll = 0; busy = true; row.element.dataset.loadState = 'loading';
vm.runInContext('jump("b", true)', context);
row.element.dataset.loadState = 'rendered'; busy = false;
const drawNow = context.drawNow; let nested = 0;
context.drawNow = r => { if (!nested++) vm.runInContext('pursueRestore()', context); drawNow(r); };
assert.doesNotThrow(() => vm.runInContext('pursueRestore()', context), 'a nested pursueRestore finishing the goal does not break the outer one');
assert.equal(nested, 2); assert.equal(context.restoreGoal, undefined);
context.drawNow = drawNow;
context.restoreGoal = undefined; scroll = 0;
console.log('Actual navigator jump survives clamping and row growth; automatic reveals unchanged PASS');
