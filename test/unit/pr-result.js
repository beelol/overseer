// GitHub reuses an existing PR without editing its title or description.
// Recover that reviewed text only on request. Never copy the task or commit.
const assert = require('node:assert/strict');
const Module = require('node:module');
const load = Module._load;
const copied = [], opened = [];
let answer, modal;
const vscode = {
  workspace: { isTrusted: true }, ProgressLocation: {}, Uri: { parse: url => url },
  window: {
    withProgress: (_, run) => run(),
    showInformationMessage: async (title, options, ...actions) => {
      modal = { title, detail: options.detail, actions };
      return answer;
    },
  },
  env: {
    clipboard: { writeText: text => copied.push(text) },
    openExternal: url => opened.push(url),
  },
};
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { PullRequests } = require('../../extension/src/pull-request');
Module._load = load;

(async () => {
  const url = 'https://github.com/example/demo/pull/7';
  const run = { id: 'run', workspace_id: 'work', title: 'PRIVATE', harness: 'generic' };
  const plan = { ok: true, review: 'review', changes: [], files: [], commits: ['PRIVATE'], title: 'Proposed' };
  let reused = false;
  const client = { request: async method => method === 'workspace.pr_plan' ? plan : { url, number: 7, reused } };
  const flow = new PullRequests(client, { run: () => run, rootRun: r => r }, () => {});
  flow.dialog = { ask: async () => ({ title: 'Totals', body: 'The test passed.', message: 'PRIVATE' }) };
  await flow.open(run.id);
  assert.deepEqual(modal.actions, ['Open on GitHub']);
  reused = true;
  await flow.open(run.id);
  assert.match(modal.detail, /kept the existing title and description/);
  assert(modal.actions.includes('Copy Draft'));
  assert.deepEqual(copied, []);
  answer = 'Copy Draft';
  await flow.open(run.id);
  assert.deepEqual(copied, ['Totals\n\nThe test passed.']);
  assert.deepEqual(opened, []);
  answer = 'Open on GitHub';
  await flow.open(run.id);
  assert.deepEqual(opened, [url]);
  console.log('PASS an existing pull request keeps its original text and offers the reviewed draft on request');
})().catch(error => { console.error(error); process.exitCode = 1; });
