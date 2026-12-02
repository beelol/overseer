#!/usr/bin/env node
// scripts/deploy run by one of production's own agents, as its last step (the owner's loop: an agent
// in Overseer finishes a change, then installs it). A temporary production-like home (HOME and the
// data folder in /private/tmp), the real daemon (OVERSEERD, a debug build) installed there the way
// deploy installs it, and the SYNTHETIC Claude Code fixture (fixtures/fake-harness/claude-fixture.js,
// `history` mode) whose `bash` step runs the deploy with the environment Overseer gave it:
//   (b) another run active: the agent's deploy is still held back (--no-wait: stops, changes nothing);
//   (a) only the agent's own run active: its deploy does not wait for it, stages the build and ends;
//   (c) the production daemon installs it right after that run's turn ends (the daemon is replaced,
//       current/ points at the staged version), and the run's conversation carries on on the new
//       build (its next turn resumes the same Claude session, remembering the first).
// No VS Code, no app, nothing registered with macOS, no paid turn, nothing of the owner's.
// Run: OVERSEERD=<target>/debug/overseerd node test/deploy/self-restart.js
// (DEPLOY_SCRIPT=<another checkout>/scripts/deploy runs another deploy against the same fixture.)
'use strict';
const assert = require('assert'), fs = require('fs'), net = require('net'), path = require('path'), cp = require('child_process');

const repoRoot = path.resolve(__dirname, '../..');
const OVERSEERD = process.env.OVERSEERD && path.resolve(process.env.OVERSEERD);
if (!OVERSEERD || !fs.existsSync(OVERSEERD)) { console.error('set OVERSEERD to a built overseerd (cargo build -p overseerd)'); process.exit(2); }
const DEPLOY = path.resolve(process.env.DEPLOY_SCRIPT || path.join(repoRoot, 'scripts/deploy'));
const FIXTURE = path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js');
const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync('/private/tmp') ? '/private/tmp' : require('os').tmpdir(), 'ovs-dsr-')));
require('../processes').markFolder(root);
const home = path.join(root, 'home'), sessions = path.join(root, 'sessions'), serveLog = path.join(root, 'serve.log');
const data = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Overseer') : path.join(home, '.local/share/overseer');
const bin = path.join(data, 'bin'), daemonName = `overseerd-${process.platform}-${process.arch}`;
const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory'];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('OVERSEER_') && k !== 'OVERSEERD' && !k.startsWith('CLAUDE_')));
Object.assign(env, { HOME: home });
fs.mkdirSync(home, { recursive: true });

// The production daemon as deploy installs it: a version folder's overseerd-<platform>-<arch>. Here it
// is the debug daemon with the fixture harness (deploy starts it with no OVERSEER_* of its own, so the
// fixture settings live in this stand-in; every other harness points nowhere).
function standIn(file, label) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const vars = { OVERSEER_CLAUDE_PATH: FIXTURE, CLAUDE_FIXTURE_MODE: 'history', CLAUDE_FIXTURE_SESSIONS_DIR: sessions,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_SESSIONS_DIR',
    OVERSEER_CODEX_PATH: '/nonexistent/harness-disabled-in-tests', OVERSEER_OPENCODE_PATH: '/nonexistent/harness-disabled-in-tests', OVERSEER_GEMINI_PATH: '/nonexistent/harness-disabled-in-tests',
    OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off', OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off' };
  const q = v => `'${String(v).replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(file, ['#!/bin/sh', ...Object.entries(vars).map(([k, v]) => `export ${k}=${q(v)}`),
    `if [ "$1" = serve ]; then echo "{\\"pid\\":$$,\\"version\\":\\"${label}\\"}" >> ${q(serveLog)}; fi`,
    `exec ${q(OVERSEERD)} "$@"`, ''].join('\n'), { mode: 0o755 });
}
const socket = () => cp.execFileSync(path.join(bin, daemonName), ['socket-path'], { env, encoding: 'utf8' }).trim();
function call(method, params = {}, ms = 30000) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socket()); let b = '';
    const timer = setTimeout(() => { s.destroy(); reject(new Error(`${method}: no answer`)); }, ms);
    s.on('connect', () => s.write(JSON.stringify({ id: 1, method, params }) + '\n'));
    s.on('data', d => { b += d; const k = b.indexOf('\n'); if (k < 0) return; clearTimeout(timer); s.destroy(); const m = JSON.parse(b.slice(0, k)); m.error ? reject(Object.assign(new Error(m.error.message), { code: m.error.code })) : resolve(m.result); });
    s.on('error', e => { clearTimeout(timer); reject(e); });
  });
}
const delay = ms => new Promise(r => setTimeout(r, ms));
/** Waits (bounded) for real state: `probe` returns a value once it holds. */
async function until(what, probe, secs = 60) {
  const end = Date.now() + secs * 1000;
  for (;;) { let v; try { v = await probe(); } catch {} if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await delay(100); }
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const run = async id => (await call('state')).runs.find(r => r.id === id);
const settled = id => until(`run ${id} to settle`, async () => { const r = await run(id); return r && !ACTIVE.includes(r.status) && r; });
const bashSteps = () => fs.existsSync(path.join(sessions, 'bash.jsonl')) ? fs.readFileSync(path.join(sessions, 'bash.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : [];
const trace = () => fs.readFileSync(path.join(sessions, 'trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const history = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'deploys/history.json'), 'utf8')); } catch { return []; } };
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(true); console.log('ok  ', name); }
  catch (e) { results.push(false); console.log('FAIL', name, '\n    ', (e.stack || String(e)).split('\n').slice(0, 6).join('\n     ')); }
}

(async () => {
  const started = [];
  try {
    // Production v1 in its home: versions/v1, current/ and the stable link, started as deploy starts it.
    standIn(path.join(bin, 'versions/v1', daemonName), 'v1');
    fs.symlinkSync('versions/v1', path.join(bin, 'current'));
    fs.symlinkSync(path.join('current', daemonName), path.join(bin, daemonName));
    cp.spawn(path.join(bin, daemonName), ['serve'], { cwd: home, env, detached: true, stdio: 'ignore' }).unref();
    const first = await until('production v1 to answer', () => call('hello', {}, 1000));
    started.push(first.pid);
    await call('agent.cadence', { cadence: 'off', by: 'owner' });
    // The build an agent installs: a VSIX whose bundled daemon is v2 (deploy --vsix stages its copy).
    const stage = path.join(root, 'vsix');
    standIn(path.join(stage, 'extension/bin', daemonName), 'v2');
    fs.writeFileSync(path.join(stage, 'extension/package.json'), JSON.stringify({ publisher: 'beelol', name: 'overseer', version: '0.1.0' }));
    const vsix = path.join(root, 'overseer-0.1.0.vsix');
    cp.execFileSync('zip', ['-qr', vsix, 'extension'], { cwd: stage });
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    for (const args of [['init', '-q', '-b', 'main'], ['config', 'user.name', 'Fixture'], ['config', 'user.email', 'fixture@localhost'], ['config', 'commit.gpgsign', 'false'], ['commit', '-q', '--allow-empty', '-m', 'start']]) cp.execFileSync('git', args, { cwd: repo });
    const deployLine = `bash ${process.execPath} ${DEPLOY} --vsix ${vsix} --yes --no-wait --json --skip-notifier-registration --skip-menubar --no-app`;
    const agent = async (title, prompt) => (await call('task.create', { repo, harness: 'claude', workspace_mode: 'worktree', title, prompt })).run.id;

    // (b) Another run is active: the agent's own deploy is still held back by it.
    const other = (await call('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'sleep 120'], prompt: '', title: 'other work' })).run.id;
    await until('the other run to start', async () => (await run(other))?.status === 'running');
    const blocked = await agent('blocked deploy', `ship it while another agent works\n${deployLine}`);
    await settled(blocked);
    const held = bashSteps().at(-1);
    console.log('     (b) deploy output:', JSON.stringify(held.output.trim()));
    await check('(b) another active run still holds the agent\'s deploy back: it stops and changes nothing', async () => {
      assert.strictEqual(held.status, 3, held.output);
      assert.match(held.output, /1 run is active on the installed Overseer; nothing was changed/, 'only the other run is counted');
      assert.strictEqual((await call('hello')).pid, first.pid, 'production was not restarted');
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), 'versions/v1');
      assert.deepStrictEqual(history(), []);
    });
    await call('run.interrupt', { run_id: other });
    await settled(other);

    // (a) Only the agent's own run is active: its deploy stages the build and ends at once.
    const asker = await agent('self deploy', `ship the change\n${deployLine}`);
    const turnDone = await until('the agent\'s turn to end', async () => (await call('events.list', { run_id: asker, limit: 5000 })).events.find(e => e.kind === 'turn_done'));
    const step = bashSteps().at(-1);
    console.log('     (a) deploy output:', JSON.stringify(step.output.trim()));
    let scheduled = null; try { scheduled = JSON.parse(step.output.slice(step.output.indexOf('{'))); } catch {}
    await check('(a) the agent\'s own run does not block its deploy: staged, handed to production, exit 0', async () => {
      assert.strictEqual(step.status, 0, step.output);
      assert.strictEqual(scheduled.scheduled, true); assert.strictEqual(scheduled.run_id, asker);
      assert.ok(fs.existsSync(path.join(bin, 'versions', scheduled.home_version, daemonName)), 'the build is staged in the home');
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), 'versions/v1', 'nothing switched during the turn');
    });

    // (c) Production installs it right after the turn ends; the conversation carries on.
    const next = await until('production to be replaced', async () => { const h = await call('hello', {}, 1000); return h.pid !== first.pid && h; }, 120);
    started.push(next.pid);
    const recorded = await until('the install to be recorded', () => history().find(e => e.after_turn), 60);
    const settledRun = await run(asker);
    const status = (await call('events.list', { run_id: asker, limit: 5000 })).events.find(e => e.kind === 'status' && !ACTIVE.includes(e.payload.status));
    await check('(c) the daemon restarts onto the staged build only after the asking run\'s turn ended', async () => {
      assert.ok(!alive(first.pid), 'the old daemon is gone');
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), path.join('versions', scheduled.home_version));
      assert.strictEqual(JSON.parse(fs.readFileSync(serveLog, 'utf8').trim().split('\n').at(-1)).version, 'v2', 'the new daemon is the staged build');
      assert.strictEqual(recorded.home_version, scheduled.home_version);
      assert.ok(status && status.ts >= turnDone.ts, 'the run settled after its turn');
      assert.ok(Date.parse(recorded.time) >= status.ts, `installed (${recorded.time}) after the run settled (${new Date(status.ts).toISOString()})`);
      assert.strictEqual(settledRun.status, 'completed', 'the asking run ended normally, not cut off');
    });
    const before = trace().filter(t => t.prompt.startsWith('ship the change'));
    await call('run.follow_up', { run_id: asker, prompt: 'what do you remember?' });
    await until('the follow-up turn to end', async () => { const turns = await call('run.turns', { run_id: asker }); const t = turns.at(-1); return t.prompt === 'what do you remember?' && t.ended_ms && t; });
    await settled(asker);
    const resumed = trace().at(-1);
    await check('(c) the run\'s conversation is intact on the new build: its next turn resumes the same session', async () => {
      assert.strictEqual(before.length, 1);
      assert.strictEqual(resumed.resumed, before[0].session, 'the same Claude session is resumed');
      assert.ok(resumed.remembered.some(t => t.startsWith('ship the change')), JSON.stringify(resumed.remembered));
      assert.strictEqual((await call('hello')).pid, next.pid, 'answered by the new daemon');
      const turns = await call('run.turns', { run_id: asker });
      assert.strictEqual(turns.length, 2); assert.ok(turns.every(t => t.status === 'completed'), JSON.stringify(turns.map(t => t.status)));
    });
  } catch (e) {
    results.push(false); console.log('FAIL', (e.stack || String(e)).split('\n').slice(0, 6).join('\n     '));
  } finally {
    try { await call('daemon.shutdown', {}, 5000); } catch {}
    const pids = fs.existsSync(serveLog) ? fs.readFileSync(serveLog, 'utf8').trim().split('\n').map(l => JSON.parse(l).pid) : [];
    for (const pid of new Set([...started, ...pids])) { for (let k = 0; k < 50 && alive(pid); k++) await delay(100); if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} } }
    const log = path.join(data, 'deploys/after-turn.log');
    if (fs.existsSync(log)) console.log('     after-turn.log:\n       ' + fs.readFileSync(log, 'utf8').trim().split('\n').join('\n       '));
    if (!process.env.KEEP) fs.rmSync(root, { recursive: true, force: true });
  }
  const passed = results.filter(Boolean).length;
  console.log(`${passed} of ${results.length} passed`);
  process.exit(passed === results.length && results.length === 4 ? 0 : 1);
})();
