// No VS Code toast, modal or progress notification for a failure or an agent's news: a failure is
// said in plain words where the owner acted (a Notice card in the agent's chat, a line on the view,
// the window's own line: notice-center.js). This reads the app's sources and fails when a call is
// added outside the short lists below. What is listed is a question the owner must answer (a
// confirmation before something is lost, an offer with its button) that has no surface of the
// app's own yet. Run: node test/unit/no-vscode-toasts.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const FOLDERS = ['extension/src', 'extension/media', 'extension/branch-diff'];
// Not the app's sources: vendored code, installed packages and build output.
const SKIPPED = new Set(['vendor', 'node_modules', 'dist']);
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
  ? (SKIPPED.has(e.name) ? [] : walk(path.join(dir, e.name))) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);

/** { "<file> <api>[ modal]": count } for every call in the app's sources. */
function calls() {
  const found = {};
  for (const folder of FOLDERS) for (const file of walk(path.join(root, folder))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\b(showErrorMessage|showWarningMessage|showInformationMessage|withProgress)\s*\(/g)) {
      const statement = text.slice(m.index, m.index + 700).split(/;\n|\n\s*\n/)[0];
      const key = `${path.relative(root, file)} ${m[1]}${/\{\s*modal:\s*true/.test(statement) ? ' modal' : ''}`;
      found[key] = (found[key] || 0) + 1;
    }
  }
  return found;
}

// An error toast: none. A failed tool install is said on its Accounts row (AC-346).
const ERRORS = {};

// A warning: only a modal confirmation before something is lost or changed for good, and the one
// question of the palette's New agent steps ("… is not signed in": Sign In, Launch anyway).
const WARNINGS = {
  // Only after Run tests, to approve the specific project command once.
  'extension/branch-diff/review/project-tests.js showWarningMessage modal': 1,
  'extension/src/account-groups.js showWarningMessage modal': 1,
  'extension/src/accounts-view.js showWarningMessage modal': 1,
  // A separate owner decision before project scripts can run in the owner's signed-in browser.
  'extension/src/app-preview.js showWarningMessage modal': 1,
  'extension/src/auto-usage.js showWarningMessage modal': 1,
  // Only after the owner chooses another account, before queued words or images can move.
  'extension/src/command-center.js showWarningMessage modal': 1,
  'extension/src/continuity.js showWarningMessage modal': 1,
  'extension/src/extension.js showWarningMessage': 1,
  'extension/src/extension.js showWarningMessage modal': 8,
  'extension/src/mods.js showWarningMessage modal': 1,
  'extension/src/phone-access.js showWarningMessage modal': 2,
  'extension/src/pull-request.js showWarningMessage modal': 3,
  'extension/src/run-actions.js showWarningMessage modal': 1,
  'extension/src/standalone-extensions.js showWarningMessage modal': 1,
  'extension/src/task-launcher.js showWarningMessage modal': 1,
  'extension/src/voice-pack.js showWarningMessage modal': 1,
};

// Questions and offers with a button, and two progress notifications, still to move to the app's
// own surfaces: none may be added.
const REST = {
  'extension/src/continuity.js showInformationMessage': 1,
  'extension/src/continuity.js showInformationMessage modal': 2,
  'extension/src/extension.js showInformationMessage': 2,
  'extension/src/extension.js showInformationMessage modal': 1,
  'extension/src/phone-access.js showInformationMessage': 1,
  'extension/src/phone-access.js showInformationMessage modal': 3,
  'extension/src/pull-request.js showInformationMessage modal': 2,
  'extension/src/pull-request.js withProgress': 1,
  'extension/src/standalone-update.js showInformationMessage': 2,
  'extension/src/voice.js showInformationMessage': 2,
  'extension/src/voice.js showInformationMessage modal': 1,
  'extension/src/voice.js withProgress': 1,
};

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const found = calls();
const of = api => Object.fromEntries(Object.entries(found).filter(([key]) => key.split(' ')[1] === api));
const over = (have, allowed) => Object.entries(have).filter(([key, n]) => n > (allowed[key] || 0)).map(([key, n]) => `${key}: ${n} (listed ${allowed[key] || 0})`);

test('no error toast outside the list', () => {
  assert.deepEqual(over(of('showErrorMessage'), ERRORS), [], 'say a failure with Plain.failure where the owner acted (notice-center.js problem or say)');
});

test('no warning outside the listed confirmations', () => {
  assert.deepEqual(over(of('showWarningMessage'), WARNINGS), [], 'a warning toast is not a surface: use the agent\'s Notice card or the view\'s own line');
});

test('no new information toast, modal or progress notification', () => {
  assert.deepEqual(over({ ...of('showInformationMessage'), ...of('withProgress') }, REST), [], 'use notice-center.js say, or the view\'s own line');
});

test('the lists name only calls that exist (a removed call leaves its list)', () => {
  const listed = { ...ERRORS, ...WARNINGS, ...REST };
  const stale = Object.entries(listed).filter(([key, n]) => (found[key] || 0) < n).map(([key, n]) => `${key}: listed ${n}, found ${found[key] || 0}`);
  assert.deepEqual(stale, []);
});

test('the scan sees the three folders', () => {
  for (const folder of FOLDERS) assert.ok(walk(path.join(root, folder)).length > 5, folder);
  assert.ok(Object.keys(found).some(key => key.startsWith('extension/src/extension.js ')));
});

test('a raw error message is not posted to a view or shown in a notification', () => {
  const RAW = /(postMessage|post|reply|say|notice|problem|fileState|message|showProblem)\(\s*(\{[^{}\n]*\b(message|text|error|problem):\s*)?(error|err|e|failure)\.message\b/;
  const LOGS = /\b(log|say|console\.\w+)\??\.?\(/;
  const hits = [];
  for (const folder of FOLDERS) for (const file of walk(path.join(root, folder))) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      for (const part of line.split(/;\s/)) if (RAW.test(part) && !(LOGS.test(part) && !/postMessage|reply\(|\.post\(/.test(part))) hits.push(`${path.relative(root, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], 'pass the error through Plain.failure');
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ', name); } catch (error) { failed++; console.error('FAIL', name, '\n', error.message); }
}
console.log(failed ? `${failed} failed` : `no VS Code toasts: ${tests.length} checks PASS`);
process.exit(failed ? 1 : 0);
