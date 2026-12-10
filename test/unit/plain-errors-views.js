// The views' own lines for a failure: the window's line under home's composer (it stays through a
// redraw until the owner types), the Accounts view's line under its tree (a new action clears it),
// and a grid tile's plain words. Run: node test/unit/plain-errors-views.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const BUSY = 'Overseer could not read or save its own data just now. Try again in a moment.';
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('the window\'s line shows under home\'s composer and stays through a redraw', () => {
  const dom = new JSDOM('<body><section id="host"></section></body>', { runScripts: 'outside-only' }), w = dom.window;
  try {
    w.requestAnimationFrame = () => 0; w.setTimeout = () => 0;
    for (const name of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js']) w.eval(media(name));
    w.OverseerPromptTools = { create: () => ({ refresh() {}, take() { return { prompt: '' }; } }) };
    w.eval(media('composer.js'));
    const composer = w.OverseerComposer.create(w.document.querySelector('#host'), { post() {} });
    const note = () => w.document.querySelector('.composer-note');
    composer.notice({ scope: 'composer', kind: 'line', message: BUSY, error: true });
    assert.equal(note().textContent, BUSY);
    assert.ok(note().classList.contains('error'), 'a failure reads as one');
    assert.ok(note().querySelector('.codicon-error'));
    composer.onState({ accounts: [] });
    assert.equal(note().textContent, BUSY, 'a state push does not wipe it');
    composer.notice({ scope: 'composer', kind: 'line', message: 'Signed out of ChatGPT Work.', error: false });
    assert.equal(note().textContent, 'Signed out of ChatGPT Work.');
    assert.ok(!note().classList.contains('error'), 'good news is not drawn as a failure');
    const task = w.document.querySelector('#task');
    task.value = 'x'; task.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.notEqual(note().textContent, 'Signed out of ChatGPT Work.', 'typing clears it');
  } finally { w.close(); }
});

test('the Accounts view says a failed action under its tree', () => {
  const dom = new JSDOM('<main id="accounts"></main><p id="accounts-problem" role="status" hidden></p>', { runScripts: 'outside-only' }), w = dom.window;
  try {
    const posted = [];
    w.acquireVsCodeApi = () => ({ postMessage: m => posted.push(m), getState: () => ({}), setState() {} });
    for (const name of ['ui.js', 'logos.js', 'account-groups-text.js', 'account-tree.js', 'accounts-view.js']) w.eval(media(name));
    const line = w.document.getElementById('accounts-problem');
    const send = data => w.dispatchEvent(new w.MessageEvent('message', { data }));
    assert.equal(line.hidden, true);
    send({ type: 'problem', message: BUSY });
    assert.equal(line.hidden, false); assert.equal(line.textContent, BUSY);
    send({ type: 'rows', rows: [] });
    assert.equal(line.textContent, BUSY, 'the tree drawn again keeps it');
    send({ type: 'problem', message: '' });
    assert.equal(line.hidden, true);
  } finally { w.close(); }
});

test('the host gives a grid tile plain words only', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../extension/src/agent-grid-surfaces.js'), 'utf8');
  assert.match(source, /post\('agentSurfaceError', \{ message: Plain\.failure\(error, 'This agent could not be shown\. Retry to open it again\.'\), plain: true, \.\.\.\(error\.folderMissing \? \{ folderDeleted: true \} : \{\}\) \}\)/, 'a deleted folder offers Remove agent, not Retry');
  assert.ok(!/agentSurfaceError[^\n]*error\.message/.test(source), 'never the error\'s own text');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ', name); } catch (error) { failed++; console.error('FAIL', name, '\n', error.stack); }
}
console.log(failed ? `${failed} failed` : `plain errors in views: ${tests.length} checks PASS`);
process.exit(failed ? 1 : 0);
