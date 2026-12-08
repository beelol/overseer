// A repository added to Overseer's projects (repo.add: the composer's repository chip or Overseer
// chat's add_repo) shows in the Hierarchy as a project folder before it has an agent, after the
// folders with agents, with one "No agents yet" row that starts an agent there; a search or a status
// filter leaves it out. Run: node test/unit/added-repos-hierarchy.js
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

(async () => {
  const now = Date.now(), min = 60000;
  const state = {
    tasks: [{ id: 'a', title: 'Site header', repo_root: '/r/site', workspace_id: 'w-a', created_ms: now - 90 * min }],
    runs: [{ id: 'a', task_id: 'a', harness: 'generic', status: 'running', created_ms: now - 60 * min, workspace_id: 'w-a', title: 'a' }],
    workspaces: [], profiles: [], turns: {},
  };
  // The daemon: `state`, and `repo.added` (most recent first). The site has agents; agent-engine none.
  let added = [{ path: '/r/agent-engine', name: 'agent-engine', added_ms: now }, { path: '/r/site', name: 'site', added_ms: now - min }];
  const asked = [];
  const model = new views.Model({ request: async method => { asked.push(method); return method === 'repo.added' ? { repos: added } : state; } });
  await model.refresh();
  assert.ok(asked.includes('repo.added'), 'the model reads the added repositories with the state');
  assert.deepStrictEqual(model.addedRepos.map(r => r.path), ['/r/agent-engine', '/r/site']);

  const agents = new views.AgentsProvider(model, undefined, undefined, { attention: () => [], toReview: () => [], reviewed: () => new Map() });
  const top = () => agents.rows().map(n => n.item.label);
  const folder = name => agents.rows().find(n => n.repo && n.item.label === name);

  assert.deepStrictEqual(top(), ['site', 'agent-engine'], 'projects with agents first, then added ones with none');
  const engine = folder('agent-engine');
  assert.strictEqual(engine.item.contextValue, 'repo', 'the same project folder look');
  assert.strictEqual(engine.item.iconPath.id, 'repo');
  assert.strictEqual(engine.item.id, 'repo:/r/agent-engine');
  const empty = agents.rows(engine);
  assert.deepStrictEqual(empty.map(n => n.item.label), ['No agents yet']);
  assert.deepStrictEqual(empty[0].item.command, { command: 'overseer.newAgent', title: 'New Agent', arguments: [{ repo: '/r/agent-engine' }] }, 'its row starts an agent there');
  assert.strictEqual(empty[0].parent, engine);
  assert.deepStrictEqual(agents.rows(folder('site')).map(n => n.item.label), ['Site header'], 'a folder with agents lists them, no empty row');

  // A search or a status filter: added-only folders match nothing, so they are left out.
  agents.filter = { query: 'header', taskIds: new Set(['a']) }; agents.refresh();
  assert.deepStrictEqual(top(), ['site']);
  agents.filter = undefined; agents.statusFilter = 'working'; agents.refresh();
  assert.deepStrictEqual(top(), ['site']);
  agents.statusFilter = 'all'; agents.refresh();

  // Another repository added (Overseer chat's add_repo, then the event's refresh): it appears, and
  // the list's signature changes so the view redraws.
  const before = agents.signature();
  added = [{ path: '/r/notes', name: 'notes', added_ms: now + 1 }, ...added];
  await model.refresh();
  assert.notStrictEqual(agents.signature(), before, 'an added repository redraws the list');
  assert.deepStrictEqual(top(), ['site', 'notes', 'agent-engine']);

  // The project is the repository and the agent is the worktree: a session opened from a linked
  // worktree is filed under its repository, beside Overseer's own agent there. Its worktree's
  // folder names no project, and the added repository is not listed a second time.
  const shop = '/r/shop-api', linked = shop + '/.claude/worktrees/quiet-harbor-1a2b3c';
  const filed = {
    tasks: [{ id: 'own', title: 'Add a health check', repo_root: shop, workspace_id: 'w-own', created_ms: now - 30 * min },
      { id: 'opened', title: 'Tidy the importer', repo_root: shop, workspace_id: 'w-opened', created_ms: now - 20 * min }],
    runs: [{ id: 'own', task_id: 'own', harness: 'generic', status: 'completed', created_ms: now - 30 * min, ended_ms: now - 25 * min, workspace_id: 'w-own', title: 'Add a health check' },
      { id: 'opened', task_id: 'opened', harness: 'claude', status: 'completed', created_ms: now - 20 * min, ended_ms: now - 20 * min, workspace_id: 'w-opened', title: 'Tidy the importer' }],
    workspaces: [{ id: 'w-own', path: '/data/worktrees/shop-api/add-a-health-check', repo_root: shop, kind: 'worktree' }, { id: 'w-opened', path: linked, repo_root: shop, kind: 'current' }],
    profiles: [], turns: {},
  };
  const shopModel = new views.Model({ request: async method => method === 'repo.added' ? { repos: [{ path: shop, name: 'shop-api', added_ms: now }] } : filed });
  await shopModel.refresh();
  const shopAgents = new views.AgentsProvider(shopModel, undefined, undefined, { attention: () => [], toReview: () => [], reviewed: () => new Map() });
  const projects = shopAgents.rows().filter(n => n.repo);
  assert.deepStrictEqual(projects.map(n => [n.item.label, n.item.id]), [['shop-api', 'repo:' + shop]], 'one project, named after the repository folder');
  assert.deepStrictEqual(shopAgents.rows(projects[0]).map(n => n.item.label), ['Tidy the importer', 'Add a health check'], 'both agents are under it');
  assert.strictEqual(shopAgents.nodeFor('opened').parent.repo, shop, 'the opened session is revealed under the repository');

  // A daemon that cannot answer repo.added keeps the last list and still shows the agents.
  const older = new views.Model({ request: async method => { if (method === 'repo.added') throw new Error('unknown method'); return state; } });
  await older.refresh();
  assert.strictEqual(older.error, undefined);
  assert.deepStrictEqual(older.addedRepos, []);
  console.log(`added repos in the hierarchy: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
