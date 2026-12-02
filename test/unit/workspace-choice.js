// Local or Worktree for each new agent, as in the Claude and Codex apps: the words every start
// path uses, the repository's last choice remembered (a worktree by default), the setup command
// sent with a worktree start only, the setup step in Audit, and the agent's copy labelled.
const assert = require('assert');
const Module = require('module');
const path = require('path');
const WS = require('../../extension/media/workspace-choice.js');

// The words and the memory.
assert.deepEqual(WS.ORDER.map(m => WS.CHOICES[m].label), ['Worktree', 'Local'], 'Worktree first: the default');
assert.equal(WS.forRepo({}, '/r/a'), 'worktree', 'no choice yet: a worktree, as both apps');
assert.equal(WS.forRepo(undefined, '/r/a'), 'worktree');
assert.equal(WS.forRepo({ mode: 'current' }, '/r/a'), 'worktree', 'another repository\'s last choice does not carry over');
assert.equal(WS.normal('local'), 'current');
assert.equal(WS.normal('anything'), 'worktree');
let map = WS.remember(undefined, '/r/a', 'current');
map = WS.remember(map, '/r/b', 'worktree');
assert.equal(WS.forRepo({ modeByRepo: map }, '/r/a'), 'current', 'each repository keeps its own choice');
assert.equal(WS.forRepo({ modeByRepo: map }, '/r/b'), 'worktree');
assert.deepEqual(Object.keys(map), ['/r/b', '/r/a'], 'most recent first');
for (let i = 0; i < 80; i++) map = WS.remember(map, `/r/${i}`, 'current');
assert.equal(Object.keys(map).length, 50, 'bounded');
assert.match(WS.tooltip('worktree', 'main'), /from main/);
assert.match(WS.tooltip('current'), /your checkout/);

// The launcher: a worktree start sends the folder's setup command; a Local one does not.
const settings = { '/r/app': { setup: 'npm ci', setupTimeoutSeconds: 90 } };
const vscode = {
  Uri: { file: p => ({ fsPath: p, scheme: 'file' }) },
  workspace: { isTrusted: true, textDocuments: [], workspaceFolders: [],
    getConfiguration: (section, uri) => ({ get: (key, fallback) => (section === 'overseer.worktree' && uri && settings[uri.fsPath] && key in settings[uri.fsPath] ? settings[uri.fsPath][key] : fallback) }) },
  window: {}, StatusBarAlignment: { Left: 1 }, EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} },
};
const original = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : original.call(this, request, ...rest); };
const { TaskLauncher } = require('../../extension/src/task-launcher');
const { ownerOf, describe } = require('../../extension/src/agent-copy');
Module._load = original;

(async () => {
  const saved = new Map(), calls = [];
  const context = { globalState: { get: (k, d) => saved.has(k) ? saved.get(k) : d, update: async (k, v) => { saved.set(k, v); } } };
  const client = { request: async (method, params) => { calls.push([method, params]); return { run: { id: `r-${calls.length}` } }; } };
  const launcher = new TaskLauncher(context, client, { state: { tasks: [] }, refresh: async () => {} }, async () => {});
  const base = { harness: 'codex', account: 'p-1', prompt: 'fix it' };
  await launcher.start({ ...base, repo: '/r/app', mode: 'worktree' });
  assert.equal(calls[0][1].workspace_mode, 'worktree');
  assert.equal(calls[0][1].worktree_setup, 'npm ci');
  assert.equal(calls[0][1].worktree_setup_timeout_ms, 90000);
  await launcher.start({ ...base, repo: '/r/app', mode: 'current' });
  assert.equal(calls[1][1].workspace_mode, 'current');
  assert(!('worktree_setup' in calls[1][1]), 'a Local agent runs no setup');
  await launcher.start({ ...base, repo: '/r/other', mode: 'worktree' });
  assert.equal(calls[2][1].worktree_setup, '', 'no setting: empty, so the daemon forgets an old one');
  assert(!('worktree_setup_timeout_ms' in calls[2][1]));
  const defaults = launcher.defaults();
  assert.equal(WS.forRepo(defaults, '/r/app'), 'current', 'the repository\'s last choice is remembered');
  assert.equal(WS.forRepo(defaults, '/r/other'), 'worktree');
  assert.equal(WS.forRepo(defaults, '/r/new'), 'worktree');

  // Audit: the setup is one step that goes from running to its outcome, its output the result.
  const { Timeline } = require('../../extension/media/agent-activity');
  const t = new Timeline();
  const ev = (seq, kind, payload) => ({ seq, kind, payload, run_id: 'r-a', ts: seq });
  t.add(ev(1, 'worktree_files', { copied: 1, paths: ['.env'], refused: [{ path: 'link', why: 'it is a link out of the repository' }], summary: 'Copied .env from .worktreeinclude' }));
  t.add(ev(2, 'worktree_setup', { phase: 'running', command: 'npm ci' }));
  assert.deepEqual(t.rows().map(r => [r.title, r.detail, r.state]), [['Worktree files', 'Copied .env from .worktreeinclude', ''], ['Worktree setup', 'npm ci', 'running']]);
  assert.match(t.rows()[0].result, /\.env\nlink: not copied/);
  t.add(ev(3, 'worktree_setup', { phase: 'failed', command: 'npm ci', message: 'The setup failed (exit 1)', output: 'npm ERR! missing', exit_code: 1 }));
  assert.equal(t.rows().length, 2, 'the outcome updates the same step');
  assert.deepEqual([t.rows()[1].state, t.rows()[1].detail, t.rows()[1].result], ['failed', 'The setup failed (exit 1): npm ci', 'npm ERR! missing']);
  t.add(ev(4, 'worktree_setup', { phase: 'retrying', by: 'owner' }));
  t.add(ev(5, 'worktree_setup', { phase: 'running', command: 'npm ci' }));
  t.add(ev(6, 'worktree_setup', { phase: 'completed', command: 'npm ci', elapsed_ms: 1200, output: 'added 3 packages' }));
  assert.deepEqual(t.rows().map(r => [r.detail, r.state]).slice(2), [['Running the setup again', ''], ['npm ci', 'completed']]);

  // The agent's copy: a file inside its worktree, never one in the checkout or a removed worktree.
  const state = { workspaces: [{ id: 'w-1', kind: 'worktree', path: '/wt/agents-fix', branch: 'agents/fix' }, { id: 'w-2', kind: 'current', path: '/r/app' }, { id: 'w-3', kind: 'worktree', path: '/wt/old', removed_ms: 1 }],
    runs: [{ id: 'r-1', workspace_id: 'w-1', title: 'Fix the login', created_ms: 1 }, { id: 'r-2', workspace_id: 'w-2', title: 'Local one', created_ms: 2 }, { id: 'r-3', workspace_id: 'w-3', title: 'Old', created_ms: 3 }] };
  const owner = ownerOf(state, path.join('/wt/agents-fix', 'src', 'login.js'));
  assert.equal(owner.run.id, 'r-1');
  assert.equal(ownerOf(state, '/r/app/src/login.js'), undefined, 'the checkout is not an agent\'s copy');
  assert.equal(ownerOf(state, '/wt/old/x.js'), undefined);
  assert.equal(ownerOf(state, '/wt/agents-fixed/x.js'), undefined, 'a sibling folder with the same prefix is not inside');
  const words = describe(owner);
  assert.equal(words.status, "$(git-branch) Agent's copy: Fix the login");
  assert.match(words.tooltip, /Fix the login's worktree \(agents\/fix\), not your checkout/);
  assert.equal([...words.badge].length, 1);
  console.log('Local or Worktree per agent, remembered per repository; setup sent with worktrees; setup step in Audit; agent copy labelled PASS');
})().catch(e => { console.error(e); process.exitCode = 1; });
