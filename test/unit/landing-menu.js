// The chat checks for a changed remote on each menu open, even with a recent
// cached plan. A slow response still has to reach the chat.
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? { workspace: { isTrusted: true } } : load.call(this, name, ...args); };
const { Landing } = require('../../extension/src/landing');
const { handleRunMessage } = require('../../extension/src/run-actions');
Module._load = load;

(async () => {
  const reads = [];
  const client = {
    connected: true,
    request(method) {
      assert.equal(method, 'workspace.merge_plan');
      return new Promise(resolve => reads.push(resolve));
    },
  };
  const run = { id: 'agent', workspace_id: 'work', status: 'completed' };
  const model = { run: () => run, rootRun: r => r, workspace: id => ({ id, kind: 'worktree' }) };
  const landing = model.landing = new Landing(client, model, {});
  const menu = () => handleRunMessage({ client, model }, run.id, { type: 'refreshLanding' });
  const summary = () => landing.summary(run.id);
  const plan = remote => ({ ok: true, files: ['notes.txt'], remote });

  assert.equal(summary().remote, undefined);
  const openings = Array.from({ length: 20 }, menu);
  assert.equal(reads.length, 1, 'the first read survives repeated menu opens');
  reads[0](plan(null));
  await Promise.all(openings);
  assert.equal(summary().remote, null, 'the Publish option becomes available');

  const afterChange = menu();
  assert.equal(reads.length, 2, 'opening a settled menu rechecks the remote');
  reads[1](plan({ name: 'origin', github: false }));
  await afterChange;
  assert.equal(summary().remote, 'origin');
  assert.equal(summary().github, false);

  const pending = menu();
  const explicit = landing.refresh(run.id, { force: true });
  const recheck = menu();
  assert.equal(reads.length, 4, 'a save or explicit refresh supersedes an older menu read');
  reads[3](plan({ name: 'origin', github: true }));
  await explicit;
  reads[2](plan(null));
  await Promise.all([pending, recheck]);
  assert.equal(summary().github, true, 'late menu data cannot hide Open PR again');
  console.log('PASS menu opens share pending reads and respect explicit refreshes');
})().catch(error => { console.error(error); process.exitCode = 1; });
