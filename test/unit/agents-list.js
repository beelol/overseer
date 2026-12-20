// The Hierarchy drawn by Overseer (extension/src/agents-list.js): its rows come from the native
// tree's own rows (AgentsProvider), so Needs you and To review stay first with their plain counts,
// then the repositories with their agents; each agent row adds its state, the account it runs on
// and a one-line summary. Its buttons and menus are the native tree's, read from package.json.
// With ROWS_OUT=<file> it also writes the rows it built (the design review's fixture page reads them).
// Run: node test/unit/agents-list.js
const path = require('path');
const fs = require('fs');
const Module = require('module');
const strict = require('assert');
let checks = 0;
const assert = new Proxy(strict, { get: (a, k) => typeof a[k] === 'function' ? (...x) => { checks++; return a[k](...x); } : a[k] });
const root = path.resolve(__dirname, '../..');

class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state; } }
class MarkdownString { constructor(value) { this.value = value; } appendMarkdown(t) { this.value += t; } }
class EventEmitter { constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return { dispose() {} }; }; } fire(v) { for (const fn of this.listeners) fn(v); } }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
class ThemeColor { constructor(id) { this.id = id; } }
const executed = [];
const vscode = { TreeItem, MarkdownString, EventEmitter, ThemeIcon, ThemeColor, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: x => x, joinPath: (b, ...m) => ({ path: [b && b.path, ...m].join('/') }) },
  workspace: { isTrusted: true, getConfiguration: () => ({ get: (k, d) => d }) },
  commands: { executeCommand: async (...args) => { executed.push(args); } }, window: { showErrorMessage() {} } };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const views = require(path.join(root, 'extension/src/views.js'));
const List = require(path.join(root, 'extension/src/agents-list.js'));
Module._load = load;
const Rollup = require(path.join(root, 'extension/media/rollup.js'));

const now = Date.now(), min = 60000;
const task = (id, title, repo, extra = {}) => ({ id, title, repo_root: repo, workspace_id: 'w-' + id, created_ms: now - 90 * min, ...extra });
const run = (id, status, extra = {}) => ({ id, task_id: id, harness: 'claude', status, created_ms: now - 60 * min, workspace_id: 'w-' + id, title: id, profile_id: 'system-claude', ...extra });
const turn = (prompt) => [{ n: 1, prompt }];
const state = {
  tasks: [task('ask', 'Fix the login redirect', '/r/web-app'), task('mig', 'Write the users migration', '/r/api-server'),
    task('dark', 'Add a dark mode toggle', '/r/web-app'), task('docs', 'Update the README badges', '/r/web-app'), task('cookie', 'Refactor the session cookie', '/r/web-app'),
    task('rate', 'Rate-limit the login endpoint', '/r/api-server'), task('slow', 'Profile the slow queries', '/r/api-server'), task('deps', 'Bump the dependencies', '/r/api-server')],
  runs: [run('ask', 'waiting_for_user', { attention: { kind: 'permission', tool: 'Write', request_id: 'q1', input: { file_path: '/r/web-app/src/login.ts' } } }),
    run('mig', 'waiting_for_user', { profile_id: 'personal', attention: { kind: 'question', request_id: 'q2', question: 'Keep the old column?' } }),
    run('dark', 'running'), run('docs', 'completed', { ended_ms: now - 5 * min }), run('cookie', 'completed', { ended_ms: now - 50 * min }),
    run('rate', 'failed', { ended_ms: now - 12 * min, profile_id: 'personal', plain_reason: 'The tests failed: 2 of 14' }), run('slow', 'running', { profile_id: 'personal' }),
    run('deps', 'interrupted', { ended_ms: now - 3 * 60 * min }),
    run('child1', 'completed', { task_id: 'dark', parent_run_id: 'dark', title: 'Find the theme tokens', ended_ms: now - 2 * min })],
  workspaces: [], turns: { dark: turn('Add a dark mode toggle'), slow: turn('Profile the slow queries and fix the worst one'), cookie: turn('Refactor the session cookie') },
  profiles: [{ id: 'system-claude', name: 'sam…@work.example', harness: 'claude', is_system: true, account: { plan: 'Max', email: 'sam…@work.example', label: 'Claude Max · sam…@work.example' } },
    { id: 'personal', name: 'Personal', harness: 'claude', account: { plan: 'Pro', email: 'ana…@personal.example', label: 'Claude Pro · ana…@personal.example · Personal' } }],
  landings: { 'w-cookie': { state: 'merged', target: 'main', commit: '1a2b3c4d5e' } },
};
const reviewed = new Map([['cookie', now], ['deps', now]]);
const model = new views.Model({ request: async () => state });
model.state = model.all = state;
const attention = () => Rollup.attention(model.state);
const agents = new views.AgentsProvider(model, undefined, undefined, { attention, toReview: () => (Rollup.toReview || (() => []))(model.state, reviewed), reviewed: () => reviewed });
const activity = { dark: 'Editing theme.css' };
// The Personal account reports two usage windows; the computer's sign-in reports none.
model.accountUsage = new Map([['personal', { reported: true, windows: [{ label: '5 hours', used: 0.12 }, { label: 'week', used: 0.95 }] }]]);
const rows = new List.AgentsListRows({ agents, model, handlers: { attention, activity: id => activity[id], selectedId: () => 'agent:dark' } });

(async () => {
  const dragRows = new List.AgentsListRows({ agents, model, handlers: { attention, uri: id => 'overseer-chat:/' + id } });
  const dragged = (await dragRows.build())[0].children[0];
  assert.strictEqual(dragRows.droppedRun(dragged.dragKey), dragRows.nodeOf(dragged.id).run.id);
  assert.strictEqual(dragRows.droppedRun(dragged.uri), undefined);
  assert.strictEqual(rows.droppedRun(dragged.dragKey), undefined);
  dragRows.nodes.clear();
  assert.strictEqual(dragRows.droppedRun(dragged.dragKey), undefined);
  const built = await rows.build();
  if (process.env.ROWS_OUT) fs.writeFileSync(process.env.ROWS_OUT, JSON.stringify(built, null, 1));
  const byId = id => { const walk = list => { for (const r of list) { if (r.id === id) return r; const c = r.children && walk(r.children); if (c) return c; } }; return walk(built); };
  // The order the native tree has: Needs you, To review, then the repositories (most recent first).
  const top = built.map(r => r.id);
  assert.strictEqual(top[0], 'section:needs', 'Needs you first, as the owner keeps it');
  if (Rollup.toReview) assert.strictEqual(top[1], 'section:review', 'then To review (PR #756), reused, not drawn again');
  assert.deepStrictEqual(top.filter(id => id.startsWith('repo:')).sort(), ['repo:/r/api-server', 'repo:/r/web-app']);
  const needs = byId('section:needs');
  assert.deepStrictEqual([needs.kind, needs.tone, needs.count, needs.label, needs.icon], ['section', 'needs', 2, 'Needs you', 'bell-dot'], 'Needs you: its icon, name and plain count');
  assert.ok(needs.expandable && needs.expanded && needs.children.length === 2);
  for (const r of needs.children) {
    assert.strictEqual(r.kind, 'agent'); assert.strictEqual(r.status, 'needs'); assert.ok(r.open, 'a click opens the agent');
    assert.ok(r.where === 'web-app' || r.where === 'api-server', 'a row outside its repository names it');
    assert.ok(r.summary, 'what it asks, in one line');
  }
  if (Rollup.toReview) {
    const review = byId('section:review');
    assert.deepStrictEqual([review.tone, review.count], ['review', 2]);
    assert.deepStrictEqual(review.children.map(r => [r.label, r.status]), [['Rate-limit the login endpoint', 'failed'], ['Update the README badges', 'review']], 'failed first, then the newest');
  }
  // An agent's row: its state, the account it runs on and a summary.
  const dark = byId('agent:dark');
  assert.deepStrictEqual([dark.kind, dark.status, dark.statusText, dark.harness, dark.time], ['agent', 'working', 'Working', 'claude', '']);
  assert.strictEqual(dark.summary, 'Editing theme.css', 'a working agent says what it is doing now (the grid\'s words)');
  assert.deepStrictEqual(dark.account, { label: 'sam…@work.example', plan: 'Max' }, 'its account as the Accounts list draws it: its label and plan chip, no usage it does not report');
  assert.strictEqual(dark.selected, true, 'the selected row');
  assert.deepStrictEqual(dark.children.map(c => [c.kind, c.label, c.status]), [['child', 'Find the theme tokens', 'done']], 'its native child under it');
  const slow = byId('agent:slow#leaf');
  assert.strictEqual(slow.summary, 'Profile the slow queries and fix the worst one', 'with nothing reported yet, what it was asked (when that says more than its title)');
  assert.deepStrictEqual(slow.account, { label: 'Personal', plan: 'Pro', usage: { reported: true, windows: [{ label: '5 hours', used: 0.12 }, { label: 'week', used: 0.95 }] } }, 'and the windows its harness reports, as chips');
  assert.ok(!byId('section:needs').children.some(r => r.account), 'in Needs you a row names where it is, not its account');
  assert.strictEqual(byId('agent:cookie#leaf').summary, 'Merged into main (1a2b3c4)', 'what its work became');
  assert.strictEqual(byId('agent:cookie#leaf').status, 'done', 'reviewed');
  assert.strictEqual(byId('agent:rate#leaf').summary, 'The tests failed: 2 of 14', 'why it failed');
  assert.strictEqual(byId('agent:docs#leaf').status, 'review');
  assert.strictEqual(byId('agent:docs#leaf').summary, '', 'nothing to say beyond its title: no summary, never the title twice');
  // The line quotes the agent or the owner (their content, as in the chat), or says it in Overseer's words.
  assert.deepStrictEqual([dark.quoted, slow.quoted], [true, true], 'what it is doing and what it was asked are their words');
  assert.deepStrictEqual([byId('agent:cookie#leaf').quoted, byId('agent:rate#leaf').quoted, byId('agent:docs#leaf').quoted], [undefined, undefined, undefined], 'what its work became and why it failed are Overseer\'s words; no line quotes nobody');
  for (const r of needs.children) assert.strictEqual(r.quoted, true, 'what it asks is the agent\'s words');
  assert.strictEqual(byId('agent:deps#leaf').status, 'stopped');
  assert.match(byId('agent:deps#leaf').time, /^\d+h$/);
  // The repository's counts.
  assert.deepStrictEqual(byId('repo:/r/web-app').tally, { working: 1, needs: 1, review: 1, failed: 0 });
  assert.deepStrictEqual(byId('repo:/r/api-server').tally, { working: 1, needs: 1, review: 0, failed: 1 });

  // Buttons and menu: the native tree's, for each row's context value.
  assert.deepStrictEqual(dark.actions.map(a => a.id), ['overseer.interrupt', 'overseer.pinAgent'], 'a working agent: Stop and Pin, inline');
  assert.ok(dark.menu.some(m => m.id === 'overseer.openAgentToSide') && dark.menu.some(m => m.id === 'overseer.mergeBack') && dark.menu.includes('sep'));
  const docs = byId('agent:docs#leaf');
  assert.deepStrictEqual(docs.actions.map(a => a.id), ['overseer.archiveAgent', 'overseer.pinAgent'], 'a finished agent: Archive and Pin');
  assert.ok(docs.menu.some(m => m.id === 'overseer.cleanupWorkspace'));
  assert.ok(needs.children[0].menu.some(m => m.id === 'overseer.openReview') && !needs.children[0].actions, 'a Needs you row: its menu, no inline buttons (as the native row)');
  assert.ok(!needs.menu && !needs.actions, 'a group header has neither');
  assert.strictEqual(List.matches('view == overseer.agents && config.overseer.experimental.swarm && viewItem =~ /^swarm-run-/', 'swarm-run-running'), false, 'Swarm actions only with its setting on');
  assert.strictEqual(List.matches('view == overseer.agents && config.overseer.experimental.swarm && viewItem =~ /^swarm-run-/', 'swarm-run-running', k => k === 'overseer.experimental.swarm'), true);
  assert.strictEqual(List.matches('view == overseer.agents && someOtherContext', 'agent-active'), false, 'an unknown clause never matches');
  const untrusted = List.menusFor('agent-active', { trusted: false });
  assert.ok(untrusted.actions.find(a => a.id === 'overseer.interrupt').disabled && !untrusted.actions.find(a => a.id === 'overseer.pinAgent').disabled, 'actions that need trust are off without it');
  assert.strictEqual(List.line('## Done: sessions refresh once\n\nmore'), 'Done: sessions refresh once', 'a summary is one plain line');

  // The when clauses the list reads from package.json.
  assert.strictEqual(List.evaluate("(isWorkspaceTrusted || overseer.workspaceTrusted) && !overseer.agentsNarrowed", { 'overseer.workspaceTrusted': true }), true);
  assert.strictEqual(List.evaluate("overseer.agentsNarrowed && overseer.agentsFiltered && overseer.agentsFilter == 'all'", { 'overseer.agentsNarrowed': true, 'overseer.agentsFiltered': true, 'overseer.agentsFilter': 'all' }), true);
  assert.strictEqual(List.evaluate("overseer.agentsNarrowed && !overseer.agentsFiltered && overseer.agentsFilter == 'failed'", { 'overseer.agentsNarrowed': true, 'overseer.agentsFilter': 'all' }), false);
  assert.strictEqual(List.evaluate('view == overseer.agents && viewItem =~ /^agent-done(?!-archived)/', { view: 'overseer.agents', viewItem: 'agent-done-archived' }), false);
  assert.strictEqual(List.evaluate('a && (b', {}), false, 'a clause it cannot read is false');
  assert.strictEqual(List.evaluate('viewItem == swarm-run-paused', { viewItem: 'swarm-run-paused' }), true, 'an unquoted value with hyphens, as VS Code reads it');
  // Every clause package.json gives the view (its rows' menus and its empty list) is one the list reads.
  const manifest = require(path.join(root, 'extension/package.json'));
  const clauses = [...manifest.contributes.menus['view/item/context'].filter(e => /view == overseer\.agents/.test(e.when || '')).map(e => e.when),
    ...manifest.contributes.viewsWelcome.filter(e => e.view === 'overseer.agents').map(e => e.when)];
  assert.deepStrictEqual(clauses.filter(w => !List.parses(w)), [], 'every when clause of the view parses');
  assert.ok(List.menusFor('swarm-run-paused', { config: k => k === 'overseer.experimental.swarm' }).menu.some(m => m.id === 'overseer.resumeSwarm'), 'a paused Swarm\'s menu resumes it');

  // A row whose item is always built folded (a Swarm's Capacity, read only while open): the list keeps
  // the owner's fold under its id, as the native tree did, and Collapse All folds it again.
  {
    const folded = (label, id) => Object.assign(new TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed), { id });
    const capacity = { item: folded('Capacity', 'swarm-capacity:sw-1'), swarmCapacity: {} };
    const detail = { item: Object.assign(new TreeItem('Current constraint: none'), { id: 'swarm-capacity-detail:sw-1' }) };
    const persisted = [];
    const fake = { rows: async n => (n ? (n === capacity ? [detail] : []) : [capacity]), setCollapsed: (n, c) => persisted.push([n.item.id, c]), visibleTasks: () => [], refresh() {}, onDidChangeTreeData() {} };
    const own = new List.AgentsListRows({ agents: fake, model });
    let [cap] = await own.build();
    assert.deepStrictEqual([cap.expanded, cap.children], [false, undefined], 'folded at first, its details not read');
    own.fold(capacity, false);
    [cap] = await own.build();
    assert.deepStrictEqual([cap.expanded, cap.children.map(c => c.label)], [true, ['Current constraint: none']], 'unfolded, it stays open when the rows are built again');
    assert.deepStrictEqual(persisted, [['swarm-capacity:sw-1', false]], 'and views.js is told, for the folds it keeps');
    const shut = new List.AgentsListView({ context: { extensionUri: {} }, agents: fake, model, client: { on() {} } });
    shut.rows = own;
    shut.collapseAll();
    [cap] = await own.build();
    assert.strictEqual(cap.expanded, false, 'Collapse All folds it again');
  }

  // Messages from the page: a row and one of its own commands, never anything else (AC-333).
  const view = new List.AgentsListView({ context: { extensionUri: {} }, agents, model, client: { on() {} }, handlers: { selected: () => 'dark' } });
  view.rows = rows;
  await rows.build();
  // The empty list says what the tree's viewsWelcome entries said: no agents at all, "No agents yet."
  // with New Agent; a search that finds nothing, its own words and the way back.
  assert.deepStrictEqual(view.empty(), { text: 'No agents yet.', button: { label: 'New Agent', command: 'overseer.newAgent' } });
  agents.filter = { query: 'zzzz', taskIds: new Set() };
  assert.deepStrictEqual(view.empty(), { text: 'No agent matches this search.', button: { label: 'Show All Agents', command: 'overseer.showAllAgents' } });
  agents.statusFilter = 'failed';
  assert.strictEqual(view.empty().text, 'No failed agent matches this search.');
  agents.filter = undefined;
  assert.strictEqual(view.empty().text, 'No agent has failed.', 'a filter alone never says "matches"');
  agents.statusFilter = 'all';
  await view.receive({ type: 'command', command: 'overseer.newAgent' });
  assert.deepStrictEqual(executed.pop(), ['overseer.newAgent'], 'the empty list\'s button runs its command');
  await assert.rejects(view.receive({ type: 'command', command: 'workbench.action.openSettings' }), /not one of the list/, 'and only the ones the empty list names');
  // Selection: a row focused or clicked is the list's selection, as the tree's was (a key press runs on it).
  await view.receive({ type: 'select', id: 'agent:docs#leaf' });
  assert.strictEqual(view.selection[0]?.task?.id, 'docs');
  await view.receive({ type: 'open', id: 'agent:docs#leaf' });
  assert.deepStrictEqual(executed.pop(), ['overseer.selectRun', 'docs'], 'a click opens the agent as the native row did');
  await view.receive({ type: 'run', id: 'agent:docs#leaf', command: 'overseer.archiveAgent' });
  const [command, node] = executed.pop();
  assert.strictEqual(command, 'overseer.archiveAgent'); assert.strictEqual(node.task.id, 'docs', 'with the native row\'s node');
  await assert.rejects(view.receive({ type: 'run', id: 'agent:docs#leaf', command: 'overseer.interrupt' }), /not one of this row/, 'an action that row does not have is refused');
  await assert.rejects(view.receive({ type: 'run', id: 'agent:docs#leaf', command: 'workbench.action.openSettings' }), /not one of this row/);
  vscode.workspace.isTrusted = false;
  await assert.rejects(view.receive({ type: 'run', id: 'agent:dark', command: 'overseer.interrupt' }), /Trust this workspace/, 'a change that needs trust is refused here too, whatever the page showed');
  await view.receive({ type: 'run', id: 'agent:dark', command: 'overseer.pinAgent' });
  assert.strictEqual(executed.pop()[0], 'overseer.pinAgent', 'one that does not need trust still runs');
  vscode.workspace.isTrusted = true;
  await view.receive({ type: 'toggle', id: 'repo:/r/web-app', collapsed: true });
  assert.ok(agents.collapsed.has('repo:/r/web-app'), 'folding is the native tree\'s own memory');
  const folded = (await rows.build()).find(r => r.id === 'repo:/r/web-app');
  assert.strictEqual(folded.expanded, false); assert.ok(folded.children.length, 'children come along, so unfolding is instant');
  // Collapse All folds every group but Needs you and To review (#798).
  await view.receive({ type: 'toggle', id: 'repo:/r/web-app', collapsed: false });
  assert.ok(!agents.collapsed.has('repo:/r/web-app') && (await rows.build()).find(r => r.id === 'repo:/r/web-app').expanded, 'unfolding it is remembered the same way');
  view.collapseAll();
  assert.ok(agents.collapsed.has('repo:/r/web-app') && agents.collapsed.has('repo:/r/api-server') && !agents.collapsed.has('section:needs') && !agents.collapsed.has('section:review'));
  console.log(`agents list: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
