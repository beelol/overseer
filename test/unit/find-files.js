// Find File (⌘T, AC-351): which worktrees it searches, how one file in many agents reads, and where it opens.
const assert = require('node:assert/strict');
const Module = require('node:module');
const { Bits, FileIndex } = require('../../extension/src/file-index');

// The editor's picker, as far as Find File uses it.
class Pick {
  constructor() { Object.assign(this, { items: [], activeItems: [], value: '', hidden: false, on: {} }); }
  onDidChangeValue(fn) { this.on.value = fn; }
  onDidAccept(fn) { this.on.accept = fn; }
  onDidHide(fn) { this.on.hide = fn; }
  onDidTriggerItemButton(fn) { this.on.button = fn; }
  show() {}
  dispose() {}
  hide() { if (!this.hidden) { this.hidden = true; this.on.hide(); } }
  type(text) { this.value = text; this.on.value(); }
  enter(row = 0) { this.activeItems = [this.items[row]]; this.on.accept(); }
}
const picks = [], asked = [], contexts = [];
let answer;
const vscode = {
  ThemeIcon: class { constructor(id) { this.id = id; } },
  window: {
    createQuickPick: () => { picks.push(new Pick()); return picks.at(-1); },
    showQuickPick: async (rows, options) => { asked.push({ rows, options }); return answer?.(rows); },
  },
  commands: { executeCommand: (...args) => contexts.push(args) },
};
const load = Module._load;
Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
const { FindFiles, agentWorktrees } = require('../../extension/src/find-files');
Module._load = load;

/** Agents as [title, { repo, path, ...run }]; each has its own task and workspace. */
function modelOf(agents, hidden = []) {
  const all = { tasks: [], runs: [], workspaces: [] };
  agents.forEach(([title, { repo = '/repos/shop', path = `/trees/${title}`, task = title, removed, archived, ...run }], i) => {
    if (!all.tasks.some(known => known.id === task)) all.tasks.push({ id: task, title: task, repo_root: repo, archived_ms: archived });
    all.workspaces.push({ id: `w${i}`, path, removed_ms: removed });
    all.runs.push({ id: title, task_id: task, workspace_id: `w${i}`, title, created_ms: i, status: 'completed', ...run });
  });
  const by = key => id => all[key].find(item => item.id === id);
  return { all, hidden: new Set(hidden), run: by('runs'), task: by('tasks'), workspace: by('workspaces') };
}
/** An index that already knows each worktree's files. */
function indexOf(files) {
  const index = new FileIndex({ idleMs: 1000 });
  index.read = async (worktree, entry) => {
    const pool = index.pool(worktree.repo);
    const bits = list => { const one = new Bits(); for (const file of list) one.add(pool.id(file)); return one; };
    Object.assign(entry, { files: bits(files[worktree.path] || []), ignored: bits([]), folders: [], opened: new Map(), cut: new Set(), at: Date.now() });
    return true;
  };
  return index;
}
const titles = worktrees => worktrees.map(worktree => worktree.agents.map(agent => agent.title));
const tests = [];
const test = (name, run) => tests.push([name, run]);

test('the viewed agent comes first, then the most recently active, and removed or archived ones are left out', () => {
  const model = modelOf([['old', { ended_ms: 10 }], ['viewed', {}], ['recent', { ended_ms: 50 }], ['working', { status: 'running' }],
    ['removed', { removed: 1 }], ['archived', { archived: 1 }], ['overseer', {}]], ['overseer']);

  assert.deepEqual(titles(agentWorktrees(model, 'viewed', 100)), [['viewed'], ['working'], ['recent'], ['old']]);
});

test('agents in one folder share a worktree, and a helper counts only when it has its own', () => {
  const model = modelOf([['parent', { path: '/trees/a' }], ['same folder', { path: '/trees/a' }],
    ['helper', { path: '/trees/a', task: 'parent', parent_run_id: 'parent' }], ['helper apart', { path: '/trees/b', task: 'parent', parent_run_id: 'parent' }]]);

  assert.deepEqual(titles(agentWorktrees(model, 'parent', 100)), [['parent', 'same folder'], ['helper apart']]);
});

test('one file in several agents is one row that names the first and counts the others', async () => {
  const model = modelOf([['Fix sign-in', { ended_ms: 5 }], ['Add search', { ended_ms: 9 }], ['Blog', { repo: '/repos/blog' }]]);
  const files = { '/trees/Fix sign-in': ['src/user.ts'], '/trees/Add search': ['src/user.ts', 'src/user-search.ts'], '/trees/Blog': ['src/user.ts'] };
  const opened = [];
  const find = new FindFiles({ model, viewed: () => 'Fix sign-in', inView: () => undefined, open: file => opened.push(file), index: indexOf(files) });
  await find.find();
  const pick = picks.at(-1);
  pick.type('user');

  assert.deepEqual(pick.items.map(row => [row.label, row.description, row.detail]), [
    ['user.ts', 'src', 'shop · Fix sign-in (open now) and 1 other agent'],
    ['user.ts', 'src', 'blog · Blog'],
    ['user-search.ts', 'src', 'shop · Add search'],
  ]);
  pick.enter(0);
  assert.deepEqual(opened, [{ runId: 'Fix sign-in', path: 'src/user.ts', view: 'follow' }]);
});

test('another agent of a shared file can be chosen, and leaving that list goes back to the same search', async () => {
  const model = modelOf([['one', {}], ['two', {}]]);
  const opened = [];
  const find = new FindFiles({ model, viewed: () => 'one', inView: () => undefined, open: file => opened.push(file), index: indexOf({ '/trees/one': ['a.ts'], '/trees/two': ['a.ts'] }) });
  await find.find();
  picks.at(-1).type('a.ts');
  picks.at(-1).activeItems = [picks.at(-1).items[0]];

  answer = () => undefined;
  find.chooseForActive();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(asked.at(-1).rows.map(row => row.label), ['one', 'two']);
  assert.equal(picks.at(-1).value, 'a.ts', 'the search is back with its text');

  answer = rows => rows[1];
  picks.at(-1).activeItems = [picks.at(-1).items[0]];
  find.chooseForActive();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(opened, [{ runId: 'two', path: 'a.ts', view: 'follow' }]);
});

test('in an agent\'s Code or Diffs only its own files are searched, and they open in that view', async () => {
  const model = modelOf([['one', {}], ['two', {}]]);
  const opened = [];
  const find = new FindFiles({ model, viewed: () => 'one', inView: () => ({ runId: 'two', view: 'diffs' }), open: file => opened.push(file), index: indexOf({ '/trees/one': ['a.ts'], '/trees/two': ['b.ts'] }) });
  await find.find();
  const pick = picks.at(-1);
  pick.type('.ts');

  assert.equal(pick.title, 'Find a file in two');
  assert.deepEqual(pick.items.map(row => [row.label, row.detail]), [['b.ts', undefined]]);
  pick.enter(0);
  assert.deepEqual(opened, [{ runId: 'two', path: 'b.ts', view: 'diffs' }]);
});

test('no match is said plainly, and that row opens nothing', async () => {
  const opened = [];
  const find = new FindFiles({ model: modelOf([['one', {}]]), viewed: () => 'one', inView: () => undefined, open: file => opened.push(file), index: indexOf({}) });
  await find.find();
  picks.at(-1).type('zebra');

  assert.deepEqual(picks.at(-1).items.map(row => row.label), ['No file matches “zebra”']);
  picks.at(-1).enter(0);
  assert.deepEqual(opened, []);
});

(async () => {
  let failed = 0;
  for (const [name, run] of tests) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error.stack); }
  }
  console.log(`${tests.length - failed}/${tests.length} Find File checks passed`);
  process.exitCode = failed ? 1 : 0;
})();
