// The worker scans changed lines. The host alone chooses, confirms and starts project tests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inspectChanges } = require('../../extension/branch-diff/review/change-checks');
const { ProjectTests } = require('../../extension/branch-diff/review/project-tests');

const lines = 'old  \n<<<<<<< HEAD\nnew \n=======\n>>>>>>> main\n';
assert.deepEqual(inspectChanges('notes.txt', lines, [[2, 3, 2, 6]]), [
  { line: 2, message: 'Conflict marker' }, { line: 3, message: 'Trailing whitespace' },
  { line: 5, message: 'Conflict marker' },
]);
assert.deepEqual(inspectChanges('notes.md', 'a  \nb\n', [[1, 2, 1, 2]]), []);
assert.deepEqual(inspectChanges('contacts.json', '{"active":true}', []), []);
assert.deepEqual(inspectChanges('contacts.json', '{"active":}', []), [{ message: 'Invalid JSON' }]);
assert.deepEqual(inspectChanges('contacts.json', '', []), [{ message: 'Invalid JSON' }]);
assert.deepEqual(inspectChanges('contacts.txt', 'ok\n', [[1, 3, 1, 1]]), []);

const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const { checksView } = require('../../extension/branch-diff/review/checks-view');
const dom = new JSDOM('<div id="file-toolbar"><span id="hide-accepted-left"></span></div>');
try {
  const { document } = dom.window;
  function node(tag, className, text = '') {
    const element = document.createElement(tag);
    element.className = className || '';
    element.textContent = text;
    return element;
  }
  const posts = [];
  let selected;
  const view = checksView({ node, post: m => posts.push(m), scan() {}, jump: id => { selected = id; } });
  const file = { id: 'active', revision: 'a', path: 'contacts.json' };
  const snapshot = { version: 8, overseer: { runId: 'sample' }, entries: [file] };
  const stats = { revision: 'a', issues: [{ message: 'Invalid JSON' }] };
  const rows = new Map([[file.id, { classification: stats }]]);
  view.update(snapshot, rows);
  document.getElementById('review-checks').click();
  assert.equal(document.querySelector('.check-issue').textContent, 'contacts.json — Invalid JSON');
  document.querySelector('.check-issue').click();
  assert.equal(selected, file.id);
  assert.equal(posts.length, 0);
  document.getElementById('run-project-tests').click();
  assert.deepEqual(posts, [{ type: 'projectTests', runId: 'sample', version: 8 }]);
  view.result({ state: 'passed', text: 'exit 0', version: 8 });
  assert.match(document.querySelector('.test-result').textContent, /Tests passed/);
  file.revision = 'b';
  snapshot.version++;
  view.update(snapshot, rows);
  assert.equal(document.querySelector('.check-issue'), null, 'stale automatic findings disappear too');
  assert.match(document.querySelector('.test-result').textContent, /Files changed/);
  assert.match(document.querySelector('#checks-panel strong').textContent, /0 of 1/);
  view.result({ state: 'passed', text: 'exit 0', version: 8 });
  assert(!document.querySelector('.test-result').textContent.includes('passed'));
} finally {
  dom.window.close();
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-checks-'));
  try {
    const events = [], calls = [], approvals = [];
    let confirm;
    let result = () => ({ code: 0 });
    const api = {
      workspace: { isTrusted: true },
      window: { async showWarningMessage(title, options, yes) {
        approvals.push(options.detail);
        return (await confirm?.()) ? yes : undefined;
      } },
    };
    const session = {
      repo: { rootUri: { fsPath: root } }, overseer: { runId: 'sample' },
      display: { version: 1, entries: [{ revision: 'a' }] },
      invalidate() {}, async ready() { return this.display; },
    };
    const tests = new ProjectTests(api, session, async (root, plan, signal) => {
      calls.push({ root, ...plan });
      return result(signal);
    });
    const run = () => tests.request(1, event => events.push(event));
    const manifest = command => fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: command } }));
    manifest('node check.js');
    api.workspace.isTrusted = false;
    await run();
    assert.equal(approvals.length, 0);
    api.workspace.isTrusted = true;
    await run();
    assert.ok(approvals[0].includes('node check.js') && approvals[0].includes('npm'));
    assert.equal(calls.length, 0, 'no approval means no task');
    confirm = () => { manifest('node changed.js'); return true; };
    await run();
    assert.equal(calls.length, 0, 'the script changed while asking');
    confirm = () => { session.display.version++; return true; };
    await run();
    assert.equal(calls.length, 0, 'the files changed while asking');
    session.display.version = 1;
    confirm = () => true;
    await run();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, 'npm');
    assert.deepEqual(calls[0].args, ['--offline', '--ignore-scripts', 'test']);
    assert.equal(calls[0].root, root);
    assert.equal(events.at(-1).version, 1);
    assert.equal(events.at(-1).exitCode, 0);
    const replayed = [];
    const restore = () => tests.restore(event => replayed.push(event));
    restore();
    assert.deepEqual(replayed, [events.at(-1)], 'a recreated view sees the last result');
    session.overseer.runId = 'other';
    restore();
    assert.equal(replayed.length, 1, 'another agent never receives these results');
    session.overseer.runId = 'sample';
    confirm = () => { session.overseer.runId = 'other'; return true; };
    await run();
    assert.equal(calls.length, 1, 'an approval never follows a different agent');
    session.overseer.runId = 'sample';

    confirm = () => { api.workspace.isTrusted = false; return true; };
    await run();
    assert.equal(calls.length, 1, 'lost trust while waiting');
    api.workspace.isTrusted = true;
    session.display.entries[0].unsaved = true;
    await run();
    assert.equal(calls.length, 1, 'do not claim a disk test covers unsaved changes');
    session.display.entries[0].unsaved = false;
    fs.writeFileSync(path.join(root, 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'Cargo.toml'), '[workspace]');
    confirm = () => true;
    result = () => { session.display.version++; return { code: 0 }; };
    await Promise.all([run(), run()]);
    assert.equal(calls.length, 2, 'overlapping requests start only one task');
    assert.equal(calls[1].command, 'cargo');
    assert.deepEqual(calls[1].args, ['test', '--offline', '--locked', '--jobs', '2']);
    assert.equal(events.at(-1).state, 'stale', 'the edited files no longer match a successful exit');
    session.display.version = 1;
    result = signal => {
      restore();
      assert.equal(replayed.at(-1).state, 'running', 'a recreated view can still stop the test');
      tests.stop();
      assert.ok(signal.aborted);
      return { stopped: 'Stopped.' };
    };
    await run();
    assert.equal(events.at(-1).state, 'cancelled');
    tests.dispose();
    await run();
    assert.equal(calls.length, 3);
    console.log('PASS revision-bound checks, trusted one-shot approval, stale files and changed scripts');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
