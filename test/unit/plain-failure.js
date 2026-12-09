// A failure is said in words the owner can act on, never as a raw error (plain-words.js `why`,
// `failure`): a typed code's words, our own sentence, the sentence the error carries, else what did
// not happen. Run: node test/unit/plain-failure.js
'use strict';
const assert = require('assert');
const P = require('../../extension/media/plain-words.js');

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const daemon = (code, message, data) => Object.assign(new Error(message), { code, data });
const RAW = /database is locked|SQLITE|sqlite|\bENOENT\b|\bEACCES\b|os error|\/Users\/|\/private\/|\bat \S+:\d+|TypeError|undefined|fatal:|r-[0-9a-f]{6,}|\bdaemon\b|\bharness\b|\bnative\b/i;

test('a storage failure reads as a plain state, never SQLite\'s words', () => {
  const typed = P.failure(daemon('unavailable', 'Unavailable'));
  assert.equal(typed, P.FAILURES.unavailable);
  assert.notEqual(typed, 'Unavailable', 'the bare word is not a state the owner can act on');
  for (const text of ['database is locked', 'Error: SQLITE_BUSY: database is locked', 'database or disk is full'])
    assert.equal(P.failure(daemon('failed', text)), P.FAILURES.unavailable, text);
  assert.equal(P.failure('database is locked'), P.FAILURES.unavailable, 'a bare string too');
  assert.equal(P.plain('Unavailable'), P.FAILURES.unavailable, 'the bare word, wherever it is cleaned');
  assert.equal(P.plain('Unavailable in this region'), 'Unavailable in this region', 'only the bare word');
});

test('a lost connection and a removed agent have their own words', () => {
  assert.equal(P.failure(daemon('DAEMON_DISCONNECTED', 'Daemon connection lost.')), P.FAILURES.DAEMON_DISCONNECTED);
  assert.equal(P.failure(daemon('DAEMON_DISCONNECTED', 'Not connected to overseerd.')), P.FAILURES.DAEMON_DISCONNECTED);
  assert.equal(P.failure(daemon('unknown_run', 'unknown run r-198adab9b2b0')), 'That agent is no longer in Overseer.');
  assert.equal(P.failure(daemon('request_invalid', 'invalid answer')), P.FAILURES.request_invalid);
});

test('a malformed request and a program error say only what did not happen', () => {
  const fallback = 'The agent was not stopped. Try again.';
  const raw = [
    daemon('invalid_params', 'params must be an object'), daemon('internal', 'task join error'), daemon('unknown_method', 'unknown method run.stpo'),
    new TypeError("Cannot read properties of undefined (reading 'id')"), new RangeError('Maximum call stack size exceeded'),
    Object.assign(new Error("ENOENT: no such file or directory, open '/Users/mira/shop-api/.git/HEAD'"), { code: 'ENOENT', errno: -2, syscall: 'open' }),
    Object.assign(new Error('Command failed: git rev-parse HEAD\nfatal: not a git repository'), { cmd: 'git rev-parse HEAD', killed: false }),
    Object.assign(new Error('Failed to execute git'), { gitErrorCode: 'NotAGitRepository', stderr: 'fatal: not a git repository' }),
    Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }), Object.assign(new Error('bad arg'), { code: 'ERR_INVALID_ARG_TYPE' }),
    undefined, null, {},
  ];
  for (const error of raw) {
    assert.equal(P.why(error), '', `no words for ${error && error.message}`);
    assert.equal(P.failure(error, fallback), fallback);
  }
  assert.equal(P.failure(new TypeError('x')), 'That did not work. Try again.', 'the default says it plainly');
});

test('a sentence written for the owner is kept; our own sentence is kept exactly', () => {
  assert.equal(P.failure(daemon('failed', 'Sign in to ChatGPT Work first.')), 'Sign in to ChatGPT Work first.');
  assert.equal(P.failure(daemon('gh_missing', 'Install the GitHub CLI to open pull requests.')), 'Install the GitHub CLI to open pull requests.');
  assert.equal(P.failure(new Error('This goal is no longer waiting for your answer.')), 'This goal is no longer waiting for your answer.');
  const own = Object.assign(new Error('folder missing r-198adab9b2b0'), { plain: 'This agent\'s folder is missing, so its files cannot be shown. Its chat is still here.' });
  assert.equal(P.failure(own), own.plain);
  assert.equal(P.failure('the worktree has uncommitted changes'), 'The worktree has uncommitted changes');
});

test('whatever the error, nothing raw reaches the words', () => {
  const errors = [
    daemon('unavailable', 'Unavailable'), daemon('failed', 'database is locked'), daemon('unknown_run', 'unknown run r-198adab9b2b0'),
    daemon('failed', 'start failed: the codex harness is not installed on this Mac\nCaused by:\n  0: spawn at daemon/src/shim.rs:120:9'),
    Object.assign(new Error("EACCES: permission denied, open '/private/var/x'"), { code: 'EACCES', errno: -13, syscall: 'open' }),
    new TypeError('undefined is not a function'), daemon('DAEMON_DISCONNECTED', 'Not connected to overseerd.'),
  ];
  for (const error of errors) assert.ok(!RAW.test(P.failure(error)), `${error.message} -> ${P.failure(error)}`);
});

let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ', name); } catch (error) { failed++; console.error('FAIL', name, '\n', error.stack); }
}
console.log(failed ? `${failed} failed` : `plain failures: ${tests.length} checks PASS`);
process.exit(failed ? 1 : 0);
