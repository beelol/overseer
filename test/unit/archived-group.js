// Archiving an agent takes its row out of the Hierarchy at once; the Archived group (setting
// overseer.sideBar.showArchived, off by default) lists archived agents at the bottom, each with
// Restore; and a change in the rows' order is announced, so the row buttons wait for the pointer to
// move. Run: node test/unit/archived-group.js
const path = require('path');
const Module = require('module');
const strict = require('assert');
let checks = 0;
const assert = new Proxy(strict, { get: (a, k) => typeof a[k] === 'function' ? (...x) => { checks++; return a[k](...x); } : a[k] });
const root = path.resolve(__dirname, '../..');

class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state; } }
class MarkdownString { constructor(value) { this.value = value; } appendMarkdown(t) { this.value += t; } }
class EventEmitter { constructor() { this.listeners = []; this.event = l => { this.listeners.push(l); return { dispose() {} }; }; } fire(x) { for (const l of this.listeners) l(x); } }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
class ThemeColor { constructor(id) { this.id = id; } }
const vscode = { TreeItem, MarkdownString, EventEmitter, ThemeIcon, ThemeColor, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: x => x, joinPath: (b, ...m) => ({ path: [b && b.path, ...m].join('/') }) }, workspace: { getConfiguration: () => ({ get: (k, d) => d }) } };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const views = require(path.join(root, 'extension/src/views.js'));
Module._load = load;
const Rollup = require(path.join(root, 'extension/media/rollup.js'));
const { RowGuard } = require(path.join(root, 'extension/src/row-guard.js'));
const geometry = require(path.join(root, 'standalone/native/geometry.cjs'));

(async () => {
  const now = Date.now(), min = 60000;
  const task = (id, title) => ({ id, title, repo_root: '/r/site', workspace_id: 'w-' + id, created_ms: now - 90 * min });
  const run = (id, ended) => ({ id, task_id: id, harness: 'generic', status: 'completed', created_ms: now - 60 * min, ended_ms: now - ended * min, workspace_id: 'w-' + id, title: id });
  let state = { tasks: [task('a', 'Site header'), task('b', 'Site footer'), task('c', 'Site pricing')], runs: [run('a', 1), run('b', 2), run('c', 3)], workspaces: [], profiles: [], turns: {} };
  const reviewed = new Map();
  const model = new views.Model({ request: async () => state });
  const set = st => { state = st; model.state = model.all = st; };
  set(state);
  const agents = new views.AgentsProvider(model, undefined, undefined, { attention: () => [], toReview: () => Rollup.toReview(model.state, reviewed), reviewed: () => reviewed });
  const label = n => n.item.label;
  const top = () => agents.rows().map(label);
  const site = () => agents.rows(agents.rows().find(n => n.repo)).map(label);
  const review = () => agents.rows(agents.rows().find(n => n.section === 'review')).map(label);
  const group = () => { const g = agents.rows().find(n => n.section === 'archived'); return g ? agents.rows(g).map(n => [label(n), n.item.contextValue]) : undefined; };
  let moved = 0;
  agents.onDidMoveRows(() => moved++);
  const drawn = async node => { await agents.getChildren(node); };

  assert.deepStrictEqual(top(), ['To review', 'site']);
  assert.deepStrictEqual(site(), ['Site header', 'Site footer', 'Site pricing']);
  await drawn(); await drawn(agents.rows().find(n => n.repo));
  assert.strictEqual(moved, 0, 'the first drawing moves nothing');

  // Archived from its row: gone at once, from its repository and from To review.
  set({ ...state, tasks: state.tasks.map(t => t.id === 'b' ? { ...t, archived_ms: now } : t) });
  agents.refresh();
  assert.deepStrictEqual(site(), ['Site header', 'Site pricing'], 'the archived agent leaves the list at once');
  assert.deepStrictEqual(review(), ['Site header', 'Site pricing']);
  assert.strictEqual(group(), undefined, 'the Archived group is off by default');
  assert.ok(!top().includes('Archived'));
  await drawn(agents.rows().find(n => n.repo));
  assert.strictEqual(moved, 1, 'a row gone from a level is announced, so the row buttons wait for the pointer');
  await drawn(agents.rows().find(n => n.repo));
  assert.strictEqual(moved, 1, 'the same rows again move nothing');

  // A description changing (another minute ago) moves nothing.
  set({ ...state, runs: state.runs.map(r => r.id === 'a' ? { ...r, ended_ms: now - 0.5 * min } : r) });
  agents.refresh();
  await drawn(agents.rows().find(n => n.repo));
  assert.strictEqual(moved, 1, 'words changing in place are not rows moving');

  // The setting on: the Archived group at the bottom, its agents with Restore (their own menu).
  agents.archivedGroup = true; agents.refresh();
  assert.deepStrictEqual(top(), ['To review', 'site', 'Archived'], 'the group is the last one');
  assert.deepStrictEqual(group(), [['Site footer', 'agent-done-archived']], 'each archived agent has the archived menu: Restore');
  assert.strictEqual(agents.rows().find(n => n.section === 'archived').item.description, '1');
  await drawn();
  assert.strictEqual(moved, 2, 'a group appearing at the root is rows moving too');
  // A search applies to it as to the list above.
  agents.filter = { query: 'header', taskIds: new Set(['a']) }; agents.refresh();
  assert.strictEqual(group(), undefined, 'a search that leaves no archived agent leaves no group');
  agents.filter = { query: 'footer', taskIds: new Set(['b']) }; agents.refresh();
  assert.deepStrictEqual(group(), [['Site footer', 'agent-done-archived']]);
  agents.filter = undefined; agents.refresh();
  // The archived agent's node is found in the group (a reveal can select it there).
  assert.strictEqual(agents.nodeFor('b')?.parent?.section, 'archived');
  // Restore: back in its repository, and the group goes with nothing in it.
  set({ ...state, tasks: state.tasks.map(t => t.id === 'b' ? { ...t, archived_ms: undefined } : t) });
  agents.refresh();
  assert.deepStrictEqual(site(), ['Site header', 'Site footer', 'Site pricing'], 'Restore puts the agent back in its place');
  assert.strictEqual(group(), undefined);

  // The row buttons' guard: no rows moved, a click acts; rows moved and the pointer still, it does not;
  // the pointer moved, it acts again. No native window bridge: nothing is held.
  let held = true; const asked = [];
  const guard = new RowGuard(async method => { asked.push(method); if (method === 'rowsHeld') return held; return true; });
  assert.strictEqual(await guard.allows(), true, 'no rows moved: the click acts');
  assert.deepStrictEqual(asked, [], 'nothing is asked of the main process then');
  guard.rowsMoved();
  assert.strictEqual(await guard.allows(), false, 'rows moved, the pointer has not: nothing is done');
  assert.strictEqual(await guard.allows(), false, 'and again, until it moves');
  held = false;
  assert.strictEqual(await guard.allows(), true, 'the pointer moved: the click acts');
  asked.length = 0;
  assert.strictEqual(await guard.allows(), true);
  assert.deepStrictEqual(asked, [], 'once it moved, nothing more is asked until rows move again');
  const bridgeless = new RowGuard(async () => { throw new Error('This build has no native window coordinator.'); });
  bridgeless.rowsMoved();
  assert.strictEqual(await bridgeless.allows(), true, 'with no native window coordinator nothing is held');

  // Moved means beyond a few pixels (a hand resting on the mouse during a double click stays within them).
  assert.strictEqual(geometry.pointerMoved({ x: 100, y: 200 }, { x: 100, y: 200 }), false);
  assert.strictEqual(geometry.pointerMoved({ x: 100, y: 200 }, { x: 102, y: 203 }), false);
  assert.strictEqual(geometry.pointerMoved({ x: 100, y: 200 }, { x: 104, y: 204 }), true);
  assert.strictEqual(geometry.pointerMoved({ x: 100, y: 200 }, { x: 100, y: 230 }), true);
  assert.strictEqual(geometry.pointerMoved(undefined, { x: 1, y: 1 }), true, 'no position to compare: moved');
  console.log(`archived group and row guard: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
