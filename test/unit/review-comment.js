// Quote exactly the selected change. Only Send can deliver a review to the agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const { reviewQuote } = require('../../extension/branch-diff/review/file-change');

const line = { originalStartLineNumber: 2, modifiedStartLineNumber: 3 };
const entry = { path: 'contacts.js' };
const change = reviewQuote(entry, line, ['  old()', '  remove()'], ['  newValue()']);
assert.equal(change, 'Review contacts.js\n@@ -2,2 +3,1 @@\n-  old()\n-  remove()\n+  newValue()');
assert.equal(reviewQuote(entry, line, [], ['add']), 'Review contacts.js\n@@ -2,0 +3,1 @@\n+add');
assert.equal(reviewQuote(entry, line, ['drop'], []), 'Review contacts.js\n@@ -2,1 +3,0 @@\n-drop');
assert.match(reviewQuote({ ...entry, oldPath: 'leads.js' }, line, ['a'], ['b']), /^Review leads.js → contacts.js/);
const long = reviewQuote(entry, line, ['x'.repeat(10000)], ['y'.repeat(10000)]);
assert.ok(long.length < 5000);
assert.match(long, /omitted/);

// The composer can be opened for the first time from Diffs, before the run arrives.
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
try {
  const w = dom.window;
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
  const { chatScripts } = require('../../extension/src/webview-html');
  Module._load = load;
  for (const name of [...chatScripts, 'agent-chat.js']) {
    w.eval(fs.readFileSync(require.resolve('../../extension/media/' + name), 'utf8'));
  }
  const posts = [];
  const run = { id: 'sample', harness: 'claude', status: 'completed' };
  let state = { agentChat: { runId: run.id, draft: 'Check totals' } };
  const vscode = { getState: () => state, setState: next => { state = next; }, postMessage: m => posts.push(m.message) };
  const view = w.OverseerAgentChat.create(w.document.querySelector('main'), { runId: run.id, vscode });
  const ready = { type: 'run', run, trusted: true, followUpSupported: true };
  view.comment(run.id, change);
  view.receive(ready);
  view.receive(ready);
  view.receive({ type: 'history', root: run.id, events: [] });
  const prompt = w.document.getElementById('prompt');
  const expected = 'Check totals\n\n' + change + '\n\n';
  assert.equal(prompt.value, expected);
  assert.equal(state.agentChat.draft, expected);
  view.comment('another', change);
  view.receive({ ...ready, trusted: false });
  view.comment(run.id, change);
  view.receive({ ...ready, run: { ...run, attention: { kind: 'permission', request_id: 'pending' } } });
  view.comment(run.id, change);
  assert.equal(prompt.value, expected);
  assert(!posts.some(m => ['followUp', 'steer', 'permission'].includes(m?.type)));
  view.receive(ready);
  prompt.value += 'Keep both cases.';
  prompt.dispatchEvent(new w.Event('input'));
  w.document.getElementById('send').click();
  assert.equal(posts.find(m => m?.type === 'followUp')?.text, expected + 'Keep both cases.');

  const question = { family: 'questions', lifecycle: 'pending', key: 'choice', revision: 1 };
  view.receive({ ...ready, active: true, run: { ...run, status: 'waiting_for_user', pending_requests: [question] } });
  view.comment(run.id, change);
  assert.equal(prompt.value, '', 'a review must not fill in an answer to a pending question');
  prompt.value = 'Use the first option';
  prompt.dispatchEvent(new w.Event('input'));
  view.receive(ready);
  view.comment(run.id, change);
  assert.equal(prompt.value, 'Use the first option', 'a held answer keeps its original purpose');
  assert.equal(posts.filter(m => ['steer', 'followUp'].includes(m?.type)).length, 1);
} finally {
  dom.window.close();
}
console.log('PASS Diffs quotes one change without replacing a draft or sending automatically');
