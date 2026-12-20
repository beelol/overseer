// Archiving an agent takes its row out of the Hierarchy at once; the Archived group (setting
// overseer.sideBar.showArchived, off by default) lists archived agents at the bottom, each with
// Restore (the owner, 2026-11-29). Run: node test/unit/archived-group.js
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

  assert.deepStrictEqual(top(), ['To review', 'site']);
  assert.deepStrictEqual(site(), ['Site header', 'Site footer', 'Site pricing']);

  // Archived from its row: gone at once, from its repository and from To review.
  set({ ...state, tasks: state.tasks.map(t => t.id === 'b' ? { ...t, archived_ms: now } : t) });
  agents.refresh();
  assert.deepStrictEqual(site(), ['Site header', 'Site pricing'], 'the archived agent leaves the list at once');
  assert.deepStrictEqual(review(), ['Site header', 'Site pricing']);
  assert.strictEqual(group(), undefined, 'the Archived group is off by default');
  assert.ok(!top().includes('Archived'));

  // The setting on: the Archived group at the bottom, its agents with Restore (their own menu).
  agents.archivedGroup = true; agents.refresh();
  assert.deepStrictEqual(top(), ['To review', 'site', 'Archived'], 'the group is the last one');
  assert.deepStrictEqual(group(), [['Site footer', 'agent-done-archived']], 'each archived agent has the archived menu: Restore');
  assert.strictEqual(agents.rows().find(n => n.section === 'archived').item.description, '1');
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

  console.log(`archived group: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
