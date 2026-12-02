'use strict';
// Exercise the real test-all stage function at its child-process boundary.
// Controlled captured output avoids launching Cargo/UI or taking the machine lock.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const scriptPath = path.resolve(__dirname, '../../scripts/test-all');
const helperPath = path.resolve(__dirname, '../../scripts/test-output.js');

// Scheduler fixtures replace only the storage boundary; the real capture semantics remain.
function fakeEvidence(save = () => ({ saved: true, capture_complete: true })) {
  return { start(name) {
    const captured = require(helperPath).capture();
    return { ...captured, finish: result => save(name, { ...captured.result(), ...result }) };
  } };
}

test('clean-checkout dependencies are installed before their first consumers', () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const phone = script.indexOf("installed('phone', 'Unit and phone app dependencies (phone)')");
  const unit = script.indexOf("runAsync('Unit (test/unit)'");
  const vsce = script.indexOf("installed('extension/tooling/vsce'");
  const review = script.indexOf("installed('extension/branch-diff/tooling/review'");
  const build = script.indexOf("runAsync('Build the VSIX'");
  assert(phone >= 0 && phone < unit, 'phone/jsdom must be provisioned before extension unit tests');
  assert(vsce >= 0 && vsce < build, 'the pinned VSIX tool must be provisioned before packaging');
  assert(review >= 0 && review < build, 'the pinned review builder must be provisioned before packaging');
  // A fresh checkout has no target/test-fixtures: the pinned pnpm release is fetched before any Rust stage.
  const pnpm = script.indexOf("run('Pinned pnpm release (Rust and UI tests)', 'scripts/fetch-test-pnpm', [])");
  const rust = script.indexOf('async function rustChecks()');
  const checks = script.indexOf('const checksReady =');
  assert(pnpm >= 0 && pnpm < rust && pnpm < checks, 'the pinned pnpm release must be in place before the Rust tests');
});

function stage(t, result, opts = {}, prepare = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-all-output-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  prepare(root);
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('function run(');
  const end = script.indexOf('\n/**', start);
  assert(start >= 0 && end > start, 'actual stage function must be available');
  // Baseline has neither helper nor evidence writer. Its actual run() still
  // executes, so missing files/failure details are assertion failures, not setup.
  const output = fs.existsSync(helperPath) ? require(helperPath) : undefined;
  const evidence = output ? output.createEvidence(root, 'ta-synthetic') : undefined;
  const lines = [];
  const context = { root, env: {}, results: [], output, evidence,
    Date, Buffer, console: { log: (...args) => lines.push(args.join(' ')) },
    process: { stdout: { write: text => lines.push(text) } },
    cp: { spawnSync: () => result } };
  vm.runInNewContext(`${script.slice(start, end)}\nrun('Synthetic Rust', 'synthetic-only', [], options);`,
    { ...context, options: opts }, { timeout: 1000 });
  const base = path.join(root, '.test-all-logs', 'ta-synthetic');
  const dirs = fs.existsSync(base) ? fs.readdirSync(base).map(name => path.join(base, name)) : [];
  return { root, lines: lines.join('\n'), dirs, result: context.results[0] };
}

const successes = Array.from({ length: 20 }, (_, i) => `test credential_error_case_${i} ... ok`).join('\n');
const failing = `${successes}\ntest actual_delayed_origin_boundary ... FAILED\n\nfailures:\n\n---- actual_delayed_origin_boundary stdout ----\nthread 'actual_delayed_origin_boundary' panicked at tests/native.rs:90:5:\nassertion failed: no replacement-session proposal\n  left: 1\n right: 0\n\nfailures:\n    actual_delayed_origin_boundary\n\ntest result: FAILED. 20 passed; 1 failed; 0 ignored\n`;

test('failing test and panic context survive many successful error-named cases', t => {
  const run = stage(t, { status: 101, signal: null, stdout: failing, stderr: '' });
  assert.equal(run.result.ok, false);
  assert.match(run.lines, /test actual_delayed_origin_boundary \.\.\. FAILED/);
  assert.match(run.lines, /panicked at tests\/native\.rs:90:5/);
  assert.match(run.lines, /assertion failed: no replacement-session proposal/);
  assert.doesNotMatch(run.lines, /credential_error_case_\d+ \.\.\. ok/);
});

test('failed stage preserves separate complete raw streams in a recoverable directory', t => {
  const stdout = `${failing}after-summary witness\n`;
  const stderr = 'warning: synthetic compiler warning\n';
  const run = stage(t, { status: 101, signal: null, stdout, stderr });
  assert.equal(run.dirs.length, 1, 'exact stage evidence directory');
  const dir = run.dirs[0];
  assert.equal(fs.readFileSync(path.join(dir, 'stdout.log'), 'utf8'), stdout);
  assert.equal(fs.readFileSync(path.join(dir, 'stderr.log'), 'utf8'), stderr);
  assert(run.lines.includes(dir), 'failure prints actual recoverable log location');
  for (const file of ['stdout.log', 'stderr.log', 'result.json']) {
    assert.equal(fs.statSync(path.join(dir, file)).mode & 0o777, 0o600);
  }
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.dirname(dir)).mode & 0o777, 0o700);
});

test('spawn refusal is actionable even without stdout or stderr', t => {
  const error = Object.assign(new Error('synthetic executable unavailable'), { code: 'ENOENT' });
  const run = stage(t, { status: null, signal: null, error, stdout: '', stderr: '' });
  assert.equal(run.result.ok, false);
  assert.match(run.lines, /ENOENT/);
  assert.equal(run.dirs.length, 1);
  const receipt = JSON.parse(fs.readFileSync(path.join(run.dirs[0], 'result.json'), 'utf8'));
  assert(Number.isInteger(receipt.started_ms), 'stage receipt includes launch time');
  assert(receipt.finished_ms >= receipt.started_ms, 'stage receipt includes completion time');
  assert.equal(receipt.status, null);
  assert.equal(receipt.spawn_error, 'ENOENT');
  assert.equal('env' in receipt, false);
  assert.equal('args' in receipt, false);
});

test('buffer termination records partial streams and signal instead of implying complete evidence', t => {
  const error = Object.assign(new Error('synthetic capture exceeded maxBuffer'), { code: 'ENOBUFS' });
  const run = stage(t, { status: null, signal: 'SIGTERM', error, stdout: 'partial stdout\n', stderr: 'partial stderr\n' });
  assert.equal(run.result.ok, false);
  assert.match(run.lines, /ENOBUFS/);
  assert.match(run.lines, /SIGTERM/);
  assert.equal(run.dirs.length, 1);
  const dir = run.dirs[0];
  assert.equal(fs.readFileSync(path.join(dir, 'stdout.log'), 'utf8'), 'partial stdout\n');
  assert.equal(fs.readFileSync(path.join(dir, 'stderr.log'), 'utf8'), 'partial stderr\n');
  const receipt = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  assert.equal(receipt.signal, 'SIGTERM');
  assert.equal(receipt.spawn_error, 'ENOBUFS');
  assert.equal(receipt.capture_complete, false);
});


test('raw evidence preserves binary bytes rather than UTF8 replacement characters', t => {
  const run = stage(t, { status: 1, signal: null, stdout: Buffer.from([255, 0, 65]), stderr: Buffer.from([254, 10]) });
  assert.equal(run.dirs.length, 1);
  assert.deepEqual(fs.readFileSync(path.join(run.dirs[0], 'stdout.log')), Buffer.from([255, 0, 65]));
  assert.deepEqual(fs.readFileSync(path.join(run.dirs[0], 'stderr.log')), Buffer.from([254, 10]));
});

test('unsafe evidence destination fails stage without writing outside its private directory', t => {
  const run = stage(t, { status: 0, signal: null, stdout: 'test result: ok\n', stderr: '' }, {}, root => {
    const other = path.join(root, 'outside');
    fs.mkdirSync(other);
    fs.symlinkSync(other, path.join(root, '.test-all-logs'));
  });
  assert.equal(run.result.ok, false, 'lost or unsafe evidence cannot silently pass');
  assert.match(run.lines, /raw evidence unavailable: EACCES/);
  assert.throws(() => require(helperPath).createEvidence(run.root, 'ta-required', { required: true }),
    { code: 'EACCES' }, 'release preflight refuses unsafe evidence before starting a stage');
  assert.deepEqual(fs.readdirSync(path.join(run.root, 'outside')), []);
});

test('parallel capture enforces one aggregate byte ceiling and keeps each stream separate', t => {
  const output = require(helperPath);
  const captured = output.capture(5);
  captured.add('stdout', Buffer.from([255, 0, 65, 66]));
  captured.add('stderr', Buffer.from([67, 68, 69]));
  captured.add('stdout', Buffer.from([70, 71]));
  const result = captured.result();
  assert.deepEqual(result.stdout, Buffer.from([255, 0, 65, 66]));
  assert.deepEqual(result.stderr, Buffer.from([67]));
  assert.equal(result.captureTruncated, true);
});

test('actual cancellation seals bytes already emitted by an async stage before child close', async t => {
  const { EventEmitter } = require('node:events');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-all-cancel-output-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const evidence = require(helperPath).createEvidence(root, 'ta-cancel', { required: true });
  const source = fs.readFileSync(scriptPath, 'utf8');
  const start = source.indexOf('function runAsync('), end = source.indexOf('async function parallel(', start);
  const signalsStart = source.indexOf("for (const signal of ['SIGINT','SIGTERM','SIGHUP'])");
  const signalsEnd = source.indexOf('// One full run at a time', signalsStart);
  assert(start >= 0 && end > start && signalsStart >= 0 && signalsEnd > signalsStart);
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
  const callbacks = new Map(), results = [], exits = [], stopped = [];
  const stageDir = path.join(root, '.test-all-logs/ta-cancel/001-rust-pending');
  const readResult = () => JSON.parse(fs.readFileSync(path.join(stageDir, 'result.json'), 'utf8'));
  const context = {
    root, path, env: { OVERSEER_TEST_RUN: 'ta-cancel' }, evidence, results,
    cancelling: false, before: {}, processes: {}, output: require(helperPath), Buffer,
    cp: { spawn: () => child }, Date, setTimeout, clearTimeout,
    console: { log() {}, error() {} },
    process: { on: (signal, callback) => callbacks.set(signal, callback), exit: code => exits.push(code) },
    require(name) {
      assert.equal(name, './test-cancellation');
      return { cancel({ signal }) {
        // Synchronous census/stop can block close callbacks. Output must be durable already.
        stopped.push(signal);
        assert.equal(readResult().signal, 'SIGINT');
        assert.equal(readResult().capture_complete, false);
        return { complete: true };
      } };
    },
  };
  const pending = vm.runInNewContext(source.slice(signalsStart, signalsEnd)
    + source.slice(start, end) + "\nrunAsync('Rust pending', 'fixture', []);", context);
  const stdout = Buffer.from([255, 0, 65]), stderr = Buffer.from('panic before child close\n');
  child.stdout.emit('data', stdout);
  child.stderr.emit('data', stderr);
  assert.equal(results.length, 0, 'child has not closed or produced a stage verdict');
  assert.deepEqual(fs.readFileSync(path.join(stageDir, 'stdout.log')), stdout, 'first bytes persist before close');
  assert.deepEqual(fs.readFileSync(path.join(stageDir, 'stderr.log')), stderr);
  assert.equal(fs.existsSync(path.join(stageDir, 'result.json')), false);
  callbacks.get('SIGINT')();
  assert.deepEqual(exits, [130]);
  assert.deepEqual(stopped, ['SIGINT']);
  const cancelled = readResult();
  assert.equal(cancelled.status, null);
  assert.equal(cancelled.stdout_bytes, stdout.length);
  assert.equal(cancelled.stderr_bytes, stderr.length);
  assert.equal(fs.statSync(stageDir).mode & 0o777, 0o700);
  for (const file of ['stdout.log', 'stderr.log', 'result.json']) {
    assert.equal(fs.statSync(path.join(stageDir, file)).mode & 0o777, 0o600);
  }
  // Even a later successful close cannot rewrite an interrupted receipt into qualification.
  child.stdout.emit('data', Buffer.from('late output'));
  child.emit('close', 0, null);
  assert.equal(await pending, false);
  assert.deepEqual(readResult(), cancelled);
  assert.deepEqual(fs.readFileSync(path.join(stageDir, 'stdout.log')), stdout);
  assert.equal(evidence.cancel('SIGTERM').length, 0, 'all interrupted stages are closed/unregistered');
});

test('streamed raw files retain all bytes while the ordered summary still obeys its aggregate cap', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-all-stream-output-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const evidence = require(helperPath).createEvidence(root, 'ta-stream', { required: true });
  const stage = evidence.start('Rust bounded', 123, 5);
  stage.add('stdout', Buffer.from([255, 0, 65, 66]));
  stage.add('stderr', Buffer.from([67, 68, 69]));
  stage.add('stdout', Buffer.from([70, 71]));
  assert.deepEqual(stage.result().stdout, Buffer.from([255, 0, 65, 66]));
  assert.deepEqual(stage.result().stderr, Buffer.from([67]));
  assert.equal(stage.result().captureTruncated, true);
  const result = stage.finish({ status: 0, finishedMs: 456 });
  assert.equal(result.saved, true);
  assert.equal(result.capture_complete, false, 'truncated in-memory verification still fails closed');
  assert.equal(result.stdout_bytes, 6);
  assert.equal(result.stderr_bytes, 3);
  assert.deepEqual(fs.readFileSync(path.join(result.path, 'stdout.log')), Buffer.from([255, 0, 65, 66, 70, 71]));
  assert.deepEqual(fs.readFileSync(path.join(result.path, 'stderr.log')), Buffer.from([67, 68, 69]));
  assert.deepEqual(stage.finish({ status: 1 }), result, 'terminal receipt is immutable');
});

test('stream startup refuses an existing stage symlink without writing through it', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-all-unsafe-stream-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const evidence = require(helperPath).createEvidence(root, 'ta-unsafe', { required: true });
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(root, '.test-all-logs/ta-unsafe/001-rust'));
  const stage = evidence.start('Rust', 123);
  stage.add('stdout', 'not written');
  const receipt = stage.finish({ status: 0, finishedMs: 456 });
  assert.equal(receipt.saved, false);
  assert.equal(receipt.capture_complete, false);
  assert.equal(receipt.evidence_error, 'EEXIST');
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('stream descriptors close on normal completion, spawn error and cancellation', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-all-stream-fds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const mode of ['normal', 'error', 'cancel']) {
    const evidence = require(helperPath).createEvidence(root, `ta-${mode}`, { required: true });
    const open = fs.openSync, descriptors = [];
    let stage;
    try {
      fs.openSync = (...args) => {
        const fd = open(...args);
        descriptors.push(fd);
        return fd;
      };
      stage = evidence.start('Child', 123);
    } finally { fs.openSync = open; }
    assert.equal(descriptors.length, 2);
    for (const fd of descriptors) assert(fs.fstatSync(fd).isFile());
    stage.add('stdout', 'retained');
    const receipt = mode === 'cancel' ? evidence.cancel('SIGINT')[0]
      : stage.finish({ status: mode === 'normal' ? 0 : null, finishedMs: 456,
        ...(mode === 'error' ? { error: Object.assign(new Error('spawn refused'), { code: 'ENOENT' }) } : {}) });
    assert.equal(receipt.capture_complete, mode === 'normal');
    if (mode === 'error') assert.equal(receipt.spawn_error, 'ENOENT');
    for (const fd of descriptors) assert.throws(() => fs.fstatSync(fd), { code: 'EBADF' });
    assert.equal(evidence.cancel('SIGTERM').length, 0);
  }
});

test('Node observed cross marker retains the failed test identity before assertion frames', t => {
  // Node's actual baseline RED reporter uses U+2716 (✖), distinct from U+2717 (✗).
  const stdout = "✔ successful_error_handling (1ms)\n✖ node_actual_boundary_failure (2ms)\n  AssertionError [ERR_ASSERTION]: synthetic boundary failed\n      at TestContext.<anonymous> (test.js:42:10)\n      at Test.run (node:internal/test_runner/test:1397:25)\n";
  const run = stage(t, { status: 1, signal: null, stdout, stderr: '' });
  assert.match(run.lines, /✖ node_actual_boundary_failure \(2ms\)/);
  assert.match(run.lines, /AssertionError \[ERR_ASSERTION\]: synthetic boundary failed/);
  assert.doesNotMatch(run.lines, /✔ successful_error_handling/);
});

test('parallel UI workers honor their cap and retain every scenario verdict', async () => {
  const { EventEmitter } = require('node:events');
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('function runAsync(');
  const end = script.indexOf('\n(async () =>', start);
  assert(start >= 0 && end > start);
  const results = [];
  const launches = [];
  let active = 0;
  let peak = 0;
  let activeSlots = 0;
  const cp = {
    spawn(_cmd, [file], options) {
      assert.equal(options.env.OVERSEER_TEST_UI_RUN_EVIDENCE, '1');
      launches.push(file);
      if (file.endsWith('-composer.js')) assert.equal(options.env.OVERSEER_TEST_COMPOSER_RESPONSIVE, '1');
      assert(!file.endsWith('-composer-responsive.js'), 'combined layout check uses the existing workbench');
      if (/-(arrangement|grid-live|review)\.js$/.test(file)) {
        assert.equal(active, 0, 'heavy scenario has the UI lane to itself');
        assert.equal(options.env.TOKIO_WORKER_THREADS, undefined);
      } else {
        assert.equal(options.env.TOKIO_WORKER_THREADS, '2');
      }
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      const slots = /-(auto-root|agent-grid|grid-navigation|grid-workspace)\.js$/.test(file) ? 2 : 1;
      active++;
      activeSlots += slots;
      peak = Math.max(peak, activeSlots);
      assert(activeSlots <= 4, 'weighted workbenches stay within the cap');
      if (slots === 2) assert(active <= 3, 'multi-surface cases reserve capacity rather than opening four heavy scenarios');
      setImmediate(() => {
        const failed = file.endsWith('-b.js');
        child.stdout.emit('data', Buffer.from(failed ? 'fixture failed' : 'SCENARIO PASSED'));
        active--;
        activeSlots -= slots;
        child.emit('close', failed ? 1 : 0, null);
      });
      return child;
    },
  };
  let releaseExclusive;
  let isolatedCalls = 0;
  const exclusiveReady = new Promise(resolve => { releaseExclusive = resolve; });
  const run = vm.runInNewContext(`${script.slice(start, end)}\nparallel(['a', 'auto-root', 'agent-grid', 'grid-navigation', 'b', 'grid-live', 'c', 'arrangement', 'd', 'e', 'review', 'composer', 'composer-responsive'], exclusiveReady, isolatedRust);`, {
    cp, root: '.', optionsHelper: require('../../scripts/test-options'), options: { fixtureWorkers: '2' }, overlap: true, env: { OVERSEER_TEST_OVERLAP_DAEMON_WORKERS: '2' }, jobs: 4, process: { argv: ['--overlap'] }, results, setTimeout, clearTimeout, exclusiveReady,
    async isolatedRust() {
      assert.equal(active, 0);
      assert.equal(launches.length, 9);
      isolatedCalls++;
    },
    output: { ...require(helperPath), recentUiDurations: () => new Map([['e', 2000], ['b', 1000]]) },
    evidence: fakeEvidence(), console: { log() {} },
  });
  for (let tick = 0; tick < 5 && results.length < 9; tick++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  try {
    assert.equal(results.length, 9, 'ordinary scenarios finish while exclusive checks are gated');
    assert.equal(launches.length, 9, 'exclusive scenarios wait for the other checks');
  } finally {
    releaseExclusive();
    await run;
  }
  assert.equal(isolatedCalls, 1);
  assert.equal(peak, 4);
  assert.deepEqual(launches.slice(0, 2), ['test/ui/scenario-e.js', 'test/ui/scenario-b.js']);
  assert.equal(active, 0);
  assert.deepEqual(results.slice(-3).map(r => r.name), ['UI grid-live', 'UI arrangement', 'UI review']);
  assert.deepEqual(results.map(({ name, ok }) => [name, ok]).sort(), [
    ['UI a', true], ['UI agent-grid', true], ['UI arrangement', true], ['UI auto-root', true], ['UI b', false], ['UI c', true], ['UI composer', true], ['UI d', true], ['UI e', true], ['UI grid-live', true], ['UI grid-navigation', true], ['UI review', true],
  ]);
});

test('scoped Grid, account, Composer and Home runs keep migrated Chromium coverage', () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('const browserScenarios');
  const end = script.indexOf('async function sourceChecks', start);
  assert(start >= 0 && end > start);
  const ready = (only, noUi = false) => vm.runInNewContext(
    script.slice(start, end) + 'browserReady', {
      only, flag: name => noUi && name === '--no-ui', installed: () => true,
    });
  assert.equal(ready([]), true);
  assert.equal(ready(['agent-grid']), true);
  assert.equal(ready(['automatic-accounts']), true);
  assert.equal(ready(['composer-responsive']), true);
  assert.equal(ready(['composer-friction']), true);
  assert.equal(ready(['composer-friction'], true), false);
  assert.equal(ready(['home-input']), true);
  assert.equal(ready(['review']), false);
  assert.equal(ready(['agent-grid'], true), false);
});

test('Rust and source checks overlap only after dependencies are ready', async () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('const rustSummary');
  const end = script.indexOf('// Deploy onto', start);
  assert(start >= 0 && end > start);
  const installedDirs = [];
  const calls = [];
  const progress = [];
  let rustDocDone = false, unitFinished = false;
  let active = 0;
  let peak = 0;
  await vm.runInNewContext(`(async () => { ${script.slice(start, end)} await checksReady; })();`, {
    run() {},
    fs: { mkdtempSync: () => '/fixture-nextest' }, path: require('path'), require: require('module').createRequire(scriptPath),
    root: '.', env: {}, process: { execPath: process.execPath, once() {} },
    overlap: false, options: { fixtureWorkers: '2', rustFixtureWorkers: '1' }, optionsHelper: require('../../scripts/test-options'),
    console: { log: line => progress.push(line) },
    jobs: 4,
    rustJobs: 8,
    flag: () => false,
    only: [],
    installed(dir) { installedDirs.push(dir); return true; },
    async runAsync(name, cmd, args, opts) {
      assert.deepEqual(installedDirs, ['phone', 'phone/model', 'phone/core', 'test/browser']);
      const unit = name === 'Unit (test/unit)';
      if (unit) assert.equal(active, 0, 'short CLI watchdogs start before competing workloads');
      else assert(unitFinished, 'all unit checks finish before Rust/source/dev work starts');
      calls.push([name, cmd, Array.from(args)]);
      if (name.startsWith('Phone app')) assert.equal(opts.env.OVERSEER_TEST_BOUND_JEST, '1');
      if (args[0] === 'nextest') {
        assert.equal(opts.env.OVERSEER_TEST_WORKSPACE_BINARIES, '1');
        assert.equal(opts.env.TOKIO_WORKER_THREADS, name==='Rust (isolated timing checks)' ? undefined : '1');
        if (!name.includes('isolated')) {
        opts.onStderr(Buffer.from('    Starting 2530 tests across 50 binaries\n  SLOW [> 60.000s] (───────) slow fixture\n  PASS [ 0.1s] ( 249/2530) a\n  FA'));
        opts.onStderr(Buffer.from("IL [ 0.2s] ( 250/2530) b\n  stderr ───\n    thread 'b' panicked at fixture.rs:2:1:\n    fixture assertion\n  left: \"open\"\n right: \"resolved\"\n  PASS [ 0.1s] ( 251/2530) c\n"));
      }
      }
      if (name.startsWith('Rust doctests')) assert.equal(opts.env, undefined);
      if (name.startsWith('Dev daemons')) assert(rustDocDone, 'dev may only start after Rust releases the Cargo cache');
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      if (unit) unitFinished = true;
      if (name.startsWith('Rust doctests')) rustDocDone = true;
      return true;
    },
  });
  assert.equal(peak, 6, 'five remaining bounded source checks overlap the Rust lane');
  assert.equal(calls.filter(([name]) => name === 'Unit (test/unit)').length, 1, 'unit coverage is neither skipped nor repeated');
  assert.deepEqual(progress, ['  Rust Nextest: Starting 2530 tests across 50 binaries',
    '  Rust Nextest: SLOW [> 60.000s] (───────) slow fixture', '  Rust Nextest: FAIL b', '  Rust Nextest: 250/2530 cases reported',
    "  Rust Nextest: thread 'b' panicked at fixture.rs:2:1:", '  Rust Nextest: fixture assertion',
    '  Rust Nextest: left: "open"', '  Rust Nextest: right: "resolved"']);
  assert.equal(active, 0);
  assert.equal(calls.length, 14);
  assert(calls.findIndex(([name]) => name.startsWith('Phone app')) < calls.findIndex(([name]) => name.startsWith('Dev daemons')));
  assert.deepEqual(calls.filter(([, cmd]) => cmd === 'cargo').map(([, , args]) => args), [
    ['nextest', 'run', '--binaries-metadata', '/fixture-nextest/binaries.json', '--test-threads', '8', '--retries', '0', '--no-fail-fast', '--failure-output', 'immediate', '--status-level', 'pass', '--show-progress', 'counter', '--profile', 'release-exclusive', '--ignore-default-filter', '-E', 'not default()'],
    ['nextest', 'run', '--binaries-metadata', '/fixture-nextest/binaries.json', '--test-threads', '8', '--retries', '0', '--no-fail-fast', '--failure-output', 'immediate', '--status-level', 'pass', '--show-progress', 'counter', '--profile', 'release-exclusive', '-E', 'not (' + require('../../scripts/test-rust-stdio').filter + ')'],
    ['nextest', 'run', '--binaries-metadata', '/fixture-nextest/binaries.json', '--test-threads', '1', '--retries', '0', '--no-fail-fast', '--failure-output', 'immediate', '--status-level', 'pass', '--show-progress', 'counter', '--profile', 'release-exclusive', '-E', require('../../scripts/test-rust-stdio').filter, '--no-capture'],
    ['test', '--workspace', '--doc', '--', '--test-threads=4'],
  ]);
});

for (const stubborn of [false, true]) test(`a timed-out UI stage gets SIGTERM${stubborn ? ', then SIGKILL,' : ''} and what it marked is reaped`, async () => {
  const { EventEmitter } = require('node:events');
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('function runAsync(');
  const end = script.indexOf('async function parallel(', start);
  const child = Object.assign(new EventEmitter(), {
    pid: 123, stdout: new EventEmitter(), stderr: new EventEmitter(),
  });
  const results = [];
  const signals = [];
  const reaped = [];
  let capturedError;
  // The grace before SIGKILL is shortened so the stubborn case finishes at once.
  const timers = { setTimeout: (fn, ms) => setTimeout(fn, ms === 30_000 ? 1 : ms), clearTimeout };
  await vm.runInNewContext(`${script.slice(start, end)}\nrunAsync('UI stuck', 'node', [], {timeout: 1});`, {
    cp: { spawn(_cmd, _args, options) { assert.equal(options.detached, true); return child; } },
    root: '.', env: {}, results, Buffer, ...timers, output: require(helperPath),
    processes: { reapMarkedBy(pid) { reaped.push(pid); return [{ pid: 9 }]; } },
    evidence: fakeEvidence((_name, result) => {
      capturedError = result.error;
      return { saved: true, capture_complete: true };
    }),
    console: { log() {} },
    process: {
      kill(pid, signal) {
        signals.push([pid, signal]);
        if (!stubborn || signal === 'SIGKILL') child.emit('close', null, signal);
      },
    },
  });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(signals, stubborn ? [[-123, 'SIGTERM'], [-123, 'SIGKILL']] : [[-123, 'SIGTERM']]);
  assert.deepEqual(reaped, [123], 'the killed scenario\'s marked folders are reaped by its pid');
  assert.equal(capturedError.code, 'ETIMEDOUT');
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
});

test('packaged UI always runs on a test build of the checkout, never the deploy test release VSIX', async () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('  const packageVsix =');
  const end = script.indexOf('  const skipped =', start);
  assert(start >= 0 && end > start);
  assert.doesNotMatch(script.slice(start, end), /OVERSEER_TEST_EXPORT|cleanRevision/, 'no deploy artifact is handed to the UI');
  assert.doesNotMatch(fs.readFileSync(path.resolve(__dirname, '../deploy/run.js'), 'utf8'), /OVERSEER_TEST_EXPORT/, 'the deploy test exports nothing');
  for (const jobs of [1, 4]) {
    const env = {};
    const checks = [];
    let releaseDeploy, deployStarted = false;
    const artifacts = [];
    await vm.runInNewContext(`(async () => { ${script.slice(start, end)} })()`, {
      fs: { ...fs, copyFileSync() {} }, path, require, setTimeout, root: '.', env, jobs, overlap: false, chosen: ['fixture'], process, results: [], evidence() {},
      hosts: { STAGE: 'Build the isolated standalone app (UI host)', plan: () => ({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ui-host-stub-')), build: '/b', command: ['node', ['--vsix', 'v']] }), scenarioEnv: build => ({ OVERSEER_STANDALONE_TEST_BUILD: build }) },
      uiHost: { env: {} },
      releaseReporter: { artifact: async file => { artifacts.push(file); } },
      rustPreparation: undefined, uiReady: Promise.resolve(), checksReady: Promise.resolve(), markedExclusive: [],
      async deploy(...args) {
        assert.deepEqual(args, [], 'the deploy test is asked for nothing but its own checks');
        deployStarted = true;
        checks.push('deploy started');
        if (jobs > 1) await new Promise(resolve => { releaseDeploy = resolve; });
        checks.push('deployment finished');
      },
      installed: () => true,
      async runAsync(name, cmd, args) {
        checks.push(name);
        if (name === 'Build the VSIX') {
          assert.deepEqual([cmd, ...args], ['node', 'extension/scripts/package.js', '--test-hooks'], 'the UI VSIX is a test build');
          if (jobs > 1) assert(deployStarted, 'the test build is packaged beside the deploy test');
        }
        return true;
      },
      async parallel() {
        checks.push('packaged UI');
        assert.equal(env.OVERSEER_TEST_UI_VSIX, undefined, 'the scenarios read the host copy of the test build');
        releaseDeploy?.();
      },
      console: { log() {} },
    });
    assert.deepEqual(checks, jobs === 1
      ? ['deploy started', 'deployment finished', 'Build the VSIX', 'Build the isolated standalone app (UI host)', 'packaged UI']
      : ['deploy started', 'Build the VSIX', 'Build the isolated standalone app (UI host)', 'packaged UI', 'deployment finished']);
    assert.deepEqual(artifacts, [path.join('.', 'extension', `overseer-${JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../extension/package.json'))).version}.vsix`)],
      'the release receipt records the test build the UI consumed');
  }
});

test('UI scheduling reads valid timings past empty runs and legacy timestamps', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'test-all-timings-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, '.test-all-logs');
  const stamp = 1793807000000;
  for (let i = 1; i <= 4; i++) fs.mkdirSync(path.join(base, `ta-${i}-${(stamp + i).toString(36)}`), { recursive: true });
  const receipt = (name, elapsed, status = 0, capture = true) => {
    const dir = path.join(base, name, '001-ui-grid');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
      stage: 'UI grid', status, capture_complete: capture, started_ms: stamp, finished_ms: stamp + elapsed,
    }));
  };
  receipt('ta-5-1793806999', 900);
  receipt(`ta-6-${stamp.toString(36)}`, 600);
  assert.deepEqual([...require(helperPath).recentUiDurations(root, 'current')], [['grid', 600]]);
  receipt(`ta-7-${(stamp + 7).toString(36)}`, 750, 1);
  receipt(`ta-8-${(stamp + 8).toString(36)}`, 9000, null, false);
  assert.deepEqual([...require(helperPath).recentUiDurations(root, 'current')], [['grid', 750]]);
});

test('required packaged transcript verdict precedes its native companion and cannot be hidden by native success', async () => {
  const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
  const launches=[],results=[];
  const runAsync=async name=>{launches.push(name);const ok=name!=='Browser Agent transcripts';results.push({name,ok});return ok;};
  const context={root:'.',env:{OVERSEER_TEST_UI_VSIX:'/private/actual.vsix'},jobs:1,overlap:false,options:{serial:false,fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),output:{},results,runAsync,console:{log(){},error(message){throw Error(message)}},
    require:name=>{assert.equal(name,'./test-browser-artifact');return{runTranscript:async input=>{assert.equal(input.env.OVERSEER_TEST_UI_VSIX,'/private/actual.vsix');assert.deepEqual(Array.from(input.names),['chat']);return input.run('Browser Agent transcripts');}};}};
  await vm.runInNewContext(source.slice(start,end)+"\nparallel(['chat'],Promise.resolve());",context);
  assert.deepEqual(launches,['Browser Agent transcripts','UI chat']);
  assert.equal(results.filter(row=>!row.ok).length,1,'native success cannot erase required browser failure');
});

test('Nextest leak failures are surfaced immediately across stderr chunk boundaries', () => {
  const script=fs.readFileSync(scriptPath,'utf8'),start=script.indexOf('function nextestProgress()'),end=script.indexOf('const rustMetadata',start),seen=[];
  const progress=vm.runInNewContext(script.slice(start,end)+'\nnextestProgress();',{console:{log:line=>seen.push(line)}});
  progress(Buffer.from('   LEAK-FA'));progress(Buffer.from('IL [ 32.259s] ( 189/2542) overseerd::swarm_native selected_codex_director_is_blocked_before_launch_without_worker_metadata\n'));
  progress(Buffer.from('   LEAK [ 0.1s] ( 190/2542) explicit_leak_status\n'));
  assert.deepEqual(seen,['  Rust Nextest: LEAK-FAIL overseerd::swarm_native selected_codex_director_is_blocked_before_launch_without_worker_metadata','  Rust Nextest: LEAK explicit_leak_status']);
});
test('bounded diagnostics retain the actual leak identity instead of a passing tail', () => {
  const {failureLines}=require(helperPath),identity='   LEAK-FAIL [ 32.259s] ( 189/2542) overseerd::swarm_native selected_codex_director_is_blocked_before_launch_without_worker_metadata';
  const rows=failureLines(identity+'\n'+'test unrelated ... ok\n'.repeat(30));
  assert(rows.some(row=>row.includes('LEAK-FAIL')&&row.includes('selected_codex_director')));
});

test('actual async runner fails rejected B01 proof even when marker/exit and native fallback pass',async()=>{
 const {EventEmitter}=require('node:events'),source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('function runAsync('),end=source.indexOf('\n(async () =>',start);
 const notices=require('../../scripts/test-agent-notices-proof'),results=[],launched=[],retained=[];
 const fakeCp={spawn(_cmd,args){launched.push(args[0]);const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();setImmediate(()=>{child.stdout.emit('data',Buffer.from(args[0]==='browser-fixture'?notices.MARKER:'SCENARIO PASSED'));child.emit('close',0,null);});return child;}};
 const context={root:'.',only:[],jobs:4,overlap:false,options:{jobs:4,serial:false,fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),env:{},results,cp:fakeCp,output:{...require(helperPath),recentUiDurations:()=>new Map()},setTimeout,clearTimeout,Buffer,process:{execPath:process.execPath},console:{log(){},error(message){throw Error(message)}},evidence:fakeEvidence((_name,result)=>{retained.push(result);return{saved:true,capture_complete:true};}),require:name=>{
  assert.equal(name,'./test-browser-artifact');return{runAgentNotices:input=>input.run(notices.STAGE,'node',['browser-fixture'],{okText:/Shipped Agent notice contracts/,verifyResult(){throw Error('missing fresh B01 receipt');}})};
 }};
 await vm.runInNewContext(source.slice(start,end)+"\nparallel(['agent-notices','agent-grid'],Promise.resolve());",context);
 assert(launched.includes('test/ui/scenario-agent-notices.js'),'failed proof retains the old native fallback');
 assert(launched.includes('test/ui/scenario-agent-grid.js'),'retained embedding journey still runs');
 assert.equal(results.filter(r=>!r.ok).length,1,'native fallback success cannot erase the required browser evidence failure');
 assert.match(String(retained[0].stderr),/missing fresh B01 receipt/);
});

test('actual native queue replaces only the proved default notice window and retains explicit/serial paths',async()=>{
 const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
 for(const mode of ['default','explicit','serial']){
  const launched=[];let proofCalls=0;
  const context={root:'.',only:mode==='explicit'?['agent-notices']:[],jobs:mode==='serial'?1:4,overlap:false,options:{jobs:mode==='serial'?1:4,serial:mode==='serial',fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),env:{},results:[],output:{recentUiDurations:()=>new Map()},console:{log(){},error(message){throw Error(message)}},runAsync:async name=>{launched.push(name);return true;},require:name=>{assert.equal(name,'./test-browser-artifact');return{runAgentNotices:async()=>{proofCalls++;return true;}};}};
  await vm.runInNewContext(source.slice(start,end)+"\nparallel(['agent-notices','agent-grid'],Promise.resolve());",context);
  assert(launched.includes('UI agent-grid'),'the retained native embedding journey always runs');
  assert.equal(launched.includes('UI agent-notices'),mode!=='default');assert.equal(proofCalls,mode==='default'?1:0);
 }
});

test('actual native queue replaces width only with consumed B02 proof and retains native companions',async()=>{
 const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
 const names=['review-width','hunks','review','review-files'];
 for(const proved of [true,false]) {
  const launched=[];
  const context={root:'.',only:[],jobs:4,overlap:false,options:{jobs:4,serial:false,fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),env:{},results:[],output:{recentUiDurations:()=>new Map()},console:{log(){},error(message){throw Error(message)}},runAsync:async name=>{launched.push(name);return true;},require:name=>{assert.equal(name,'./test-browser-artifact');return{runReviewWidth:async()=>proved};}};
  await vm.runInNewContext(source.slice(start,end)+'\nparallel('+JSON.stringify(names)+',Promise.resolve());',context);
  assert.equal(launched.includes('UI review-width'),!proved);
  for(const name of names.slice(1))assert(launched.includes('UI '+name),'real native companion remains mandatory: '+name);
 }
});

test('weighted UI queue still starts four light scenarios and holds the fifth', async () => {
  const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
  const launched=[],pending=new Map();
  const run=vm.runInNewContext(source.slice(start,end)+"\nparallel(['a','b','c','d','e']);",{
    jobs:4,root:'.',env:{},only:['a','b','c','d','e'],options:{fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),overlap:false,
    output:{recentUiDurations:()=>new Map()},console:{log(){}},results:[],
    runAsync:async name=>{launched.push(name);return new Promise(resolve=>pending.set(name,resolve));},
  });
  assert.deepEqual(launched,['UI a','UI b','UI c','UI d']);
  pending.get('UI b')(true);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(launched,['UI a','UI b','UI c','UI d','UI e']);
  for(const release of pending.values())release(true);await run;
});

test('weighted UI queue obeys a one-slot machine cap for multi-surface cases', async () => {
  const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
  let active=0,peak=0;const launched=[];
  await vm.runInNewContext(source.slice(start,end)+"\nparallel(['agent-grid','auto-root','a']);",{
    jobs:1,root:'.',env:{},only:['agent-grid','auto-root','a'],options:{fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),overlap:false,
    output:{recentUiDurations:()=>new Map()},console:{log(){}},results:[],
    runAsync:async name=>{launched.push(name);active++;peak=Math.max(peak,active);await new Promise(resolve=>setImmediate(resolve));active--;return true;},
  });
  assert.equal(peak,1);assert.equal(active,0);assert.deepEqual(launched,['UI agent-grid','UI auto-root','UI a']);
});

test('native admission reduces new work under load and restores four slots without replay or interruption', async () => {
  const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
  let load=50,active=0,peak=0;const launched=[],pending=new Map(),timers=new Set();
  const run=vm.runInNewContext(source.slice(start,end)+"\nparallel(['a','b','c','d','e']);",{
    jobs:4,root:'.',env:{},only:['a','b','c','d','e'],options:{fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),overlap:false,
    process:{platform:'darwin'},require:name=>{assert.equal(name,'os');return{availableParallelism:()=>18,loadavg:()=>[load]};},
    output:{recentUiDurations:()=>new Map()},console:{log(){}},results:[],
    setTimeout(fn,ms){let id=setTimeout(()=>{timers.delete(id);fn();},ms);timers.add(id);return id;},clearTimeout(id){timers.delete(id);clearTimeout(id);},
    runAsync:async name=>{launched.push(name);active++;peak=Math.max(peak,active);await new Promise(resolve=>pending.set(name,resolve));active--;return true;},
  });
  assert.deepEqual(launched,['UI a','UI b']);
  load=30;await new Promise(resolve=>setTimeout(resolve,275));assert.equal(launched.length,2,'hysteresis avoids starting extra work near the pressure threshold');
  load=20;await new Promise(resolve=>setTimeout(resolve,275));assert.equal(launched.length,4,'quiet capacity returns before the existing cases finish');assert.equal(active,4,'no active case was interrupted');
  load=50;pending.get('UI a')(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(launched.length,4);
  pending.get('UI b')(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(launched.length,4);
  pending.get('UI c')(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(launched.length,5);assert.equal(active,2);
  for(const release of pending.values())release(true);await run;
  assert.equal(peak,4);assert.equal(active,0);assert.equal(new Set(launched).size,5,'every case ran once');assert.equal(timers.size,0,'admission polls are cleaned up');
});

test('missing native capacity evidence fails closed after joining active work', async () => {
  const source=fs.readFileSync(scriptPath,'utf8'),start=source.indexOf('async function parallel('),end=source.indexOf('\n(async () =>',start);
  let load=50,done=false;const launched=[],pending=[];
  const run=vm.runInNewContext(source.slice(start,end)+"\nparallel(['a','b','c']);",{
    jobs:4,root:'.',env:{},only:['a','b','c'],options:{fixtureWorkers:'2'},optionsHelper:require('../../scripts/test-options'),overlap:false,
    process:{platform:'darwin'},require:()=>({availableParallelism:()=>18,loadavg:()=>[load]}),setTimeout,clearTimeout,
    output:{recentUiDurations:()=>new Map()},console:{log(){}},results:[],
    runAsync:async name=>{launched.push(name);await new Promise(resolve=>pending.push(resolve));return true;},
  });
  const terminal=run.then(()=>assert.fail('missing capacity must fail'),error=>{done=true;assert.match(error.message,/capacity observation is unavailable/);});
  assert.equal(launched.length,2);load=NaN;await new Promise(resolve=>setTimeout(resolve,275));assert(!done,'active work still owns its completion');
  for(const release of pending)release();await terminal;assert.equal(launched.length,2,'no new case starts without a capacity observation');
});

test('a failed stage reruns once alone: passing alone is FLAKY, failing again stays failed, Rust reruns only its failed tests', () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const start = script.indexOf('const flaky = [];'), end = script.indexOf('let cleanupPath');
  assert(start >= 0 && end > start);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-rerun-test-'));
  try {
    const results = [
      { name: 'ok one', ok: true },
      { name: 'UI flake', ok: false, again: { cmd: process.execPath, args: ['-e', 'console.log(process.env.OVERSEER_TEST_UI_PARALLEL ? "beside others" : "SCENARIO PASSED")'], opts: { okText: /SCENARIO PASSED/, env: { OVERSEER_TEST_UI_PARALLEL: '1' } }, out: '' } },
      { name: 'UI real', ok: false, again: { cmd: process.execPath, args: ['-e', 'process.exit(1)'], opts: {}, out: '' } },
      { name: 'Rust (x)', ok: false, again: { cmd: 'cargo', args: ['nextest', '--version', '-E', 'not default()'], opts: {}, out: '   FAIL [   1.2s] (3/10) overseerd::bin/overseerd mod::a_test\n' } },
    ];
    const context = { fs, path, cp: require('node:child_process'), root, env: { OVERSEER_TEST_RUN: 'r', PATH: process.env.PATH, HOME: process.env.HOME }, results, cancelling: false,
      optionsHelper: require('../../scripts/test-options'), output: require(helperPath), console: { log() {} }, process: { stdout: { write() {} } } };
    vm.runInNewContext(script.slice(start, end) + ';this.flakyOut = flaky;', context);
    assert.deepEqual(Array.from(context.flakyOut), ['UI flake', 'Rust (x)']);
    assert.equal(results[2].flaky, undefined);
    const logs = fs.readdirSync(path.join(root, '.test-all-logs/r/reruns')).sort();
    assert.equal(logs.length, 3);
    assert.match(fs.readFileSync(path.join(root, '.test-all-logs/r/reruns', logs[2]), 'utf8').split('\n')[0], /-E \(not default\(\)\) & \(\(binary_id\(=overseerd::bin\/overseerd\) & test\(=mod::a_test\)\)\)/);
    // More than the limit at once is a real break: nothing is rerun.
    const many = Array.from({ length: 13 }, (_, i) => ({ name: 'UI ' + i, ok: false, again: { cmd: process.execPath, args: ['-e', ''], opts: {}, out: '' } }));
    const quiet = { ...context, results: many, env: { ...context.env, OVERSEER_TEST_RUN: 'r2' } };
    vm.runInNewContext(script.slice(start, end) + ';this.flakyOut = flaky;', quiet);
    assert.deepEqual(Array.from(quiet.flakyOut), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
