// A window command waits for the selection still arranging its views (ownership: "detaching the
// real grid retains both named Agent windows"); the wait is outside the window queue, so a view
// change that itself waits on a window operation (Reset Layout) never deadlocks with it.
const assert = require('assert'), Module = require('module');
const vscode = { window: { tabGroups: { activeTabGroup: null } } };
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows } = require('../../extension/src/standalone-windows'); Module._load = load;
(async () => {
  const order = [];
  let finishSelection; const selection = new Promise(resolve => { finishSelection = () => { order.push('selection done'); resolve(); }; });
  const controller = Object.create(StandaloneWindows.prototype);
  Object.assign(controller, { operation: Promise.resolve(), log: () => {}, viewChanges: () => selection, detachAgent: async id => order.push('detach ' + id) });
  const detached = controller.invoke('detachAgent', ['b']);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepStrictEqual(order, [], 'Detach must not start while the selection is still arranging');
  // Meanwhile a window operation from inside a view change (Reset Layout) still runs: no deadlock.
  await controller.enqueue(async () => order.push('reset from a view change'));
  finishSelection(); await detached;
  assert.deepStrictEqual(order, ['reset from a view change', 'selection done', 'detach b']);
  // A failed selection does not block the window command.
  Object.assign(controller, { viewChanges: () => Promise.reject(new Error('selection failed')) });
  await controller.invoke('detachAgent', ['c']);
  assert.strictEqual(order.at(-1), 'detach c');
  // The other way round: a selection waits for a window operation still in flight (an Agent moving
  // to its own window), failed ones included, through settled().
  let release; const moving = new Promise(resolve => { release = resolve; });
  const marks = [];
  controller.enqueue(async () => { await moving; marks.push('detached'); throw new Error('refused'); }, { propagate: true }).catch(() => {});
  const arranged = controller.settled().then(() => marks.push('selection'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepStrictEqual(marks, [], 'the selection waits for the detach in flight');
  release(); await arranged;
  assert.deepStrictEqual(marks, ['detached', 'selection']);
  console.log('standalone window commands wait for view changes without deadlock, and selections wait for window operations: all passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
