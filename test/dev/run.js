#!/usr/bin/env node
// Gate T (AC-206, AC-207, AC-208, AC-209's TUI part, AC-211): dev daemons through scripts/dev,
// with a temporary HOME (a temporary "production") and a temporary dev root. The owner's own
// daemon, data, VS Code and logins are never involved.
//   Phase A: two instances side by side; everything scripts/dev does; the default data folder is
//            never created; clean --all leaves nothing.
//   Phase B: a standard daemon runs under the temporary HOME; dev daemons beside it, busy, then
//            cleaned; the standard daemon keeps its pid, socket, state, clients and data, and
//            nothing of it mentions them.
// Run: node test/dev/run.js   (scripts/test-all runs it)
const assert = require('assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const repo = path.resolve(__dirname, '../..');
require('../../scripts/git-fallback').ensureGit('dev daemons'); // AC-159
const DEV = path.join(repo, 'scripts/dev');
const realHome = os.homedir();
const tmp = fs.realpathSync(fs.mkdtempSync('/tmp/ovs-dvt-'));
require('../processes').markFolder(tmp); // scripts/test-all's check for leftovers
const results = [];
let current = null;

async function check(name, fn) {
  current = name;
  const t0 = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`ok   ${name} (${Math.round((Date.now() - t0) / 1000)}s)`); } catch (e) { results.push({ name, ok: false }); console.log(`FAIL ${name}\n     ${(e.stack || e.message).split('\n').slice(0, 6).join('\n     ')}`); }
}

/** The exact isolated environment scripts/dev and its children receive in this test. */
function devEnvironment(home, root, extra = {}) {
  const env = { ...process.env, HOME: home, OVERSEER_DEV_ROOT: root, CARGO_HOME: process.env.CARGO_HOME || path.join(realHome, '.cargo'), RUSTUP_HOME: process.env.RUSTUP_HOME || path.join(realHome, '.rustup') };
  for (const k of Object.keys(env)) if (k.startsWith('OVERSEER_') && k !== 'OVERSEER_DEV_ROOT') delete env[k];
  // Login folders come only from the test (AC-221), never from the shell running it.
  delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME;
  Object.assign(env, extra);
  env.OVERSEER_TEST_DEV_EMPTY_CATALOG = '1';
  env.OVERSEER_DEV_MENUBAR = 'off'; // no dev item in the owner's menu bar from a test (AC-262)
  return env;
}

/** Runs scripts/dev with the temporary HOME and dev root (cargo and rustup keep their real homes). */
function dev(home, root, args, { json = false, ok = true, extra = {} } = {}) {
  const env = devEnvironment(home, root, extra);
  const r = cp.spawnSync(process.execPath, [DEV, ...args, ...(json ? ['--json'] : [])], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  if (ok && r.status !== 0) throw new Error(`scripts/dev ${args.join(' ')} exited ${r.status}:\n${r.stdout}\n${r.stderr}`);
  return json && r.status === 0 ? JSON.parse(r.stdout) : r;
}

function call(socket, method, params = {}) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socket); let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => s.write(JSON.stringify({ id: 1, method, params }) + '\n'));
    s.on('data', d => { buf += d; const k = buf.indexOf('\n'); if (k < 0) return; s.destroy(); const m = JSON.parse(buf.slice(0, k)); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    s.on('error', reject);
  });
}

function makeRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...a) => cp.execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Dev Test'); git('config', 'user.email', 'dev-test@example.invalid'); git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-q', '-m', 'base');
  return dir;
}

const pgrep = text => cp.spawnSync('pgrep', ['-f', text], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number).filter(p => p !== process.pid);
const envOf = pid => cp.spawnSync('ps', ['-E', '-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout;
const delay = ms => new Promise(r => setTimeout(r, ms));

function listing(dir) {
  const out = [];
  const walk = rel => { for (const n of fs.readdirSync(path.join(dir, rel))) { const r = path.join(rel, n); if (/-(wal|shm|journal)$/.test(n)) continue; out.push(r); if (fs.statSync(path.join(dir, r)).isDirectory()) walk(r); } };
  walk('');
  return out.sort();
}
const mentions = (dir, text) => listing(dir).filter(r => { const f = path.join(dir, r); return fs.statSync(f).isFile() && fs.readFileSync(f).includes(Buffer.from(text)); });

async function snapshot(socket) {
  const hello = await call(socket, 'hello');
  const st = await call(socket, 'state', { include_hidden: true });
  return JSON.stringify({ pid: hello.pid, socket: hello.socket, data: hello.data_dir, instance: hello.instance, tasks: st.tasks, runs: st.runs, profiles: await call(socket, 'profile.list'), clients: await call(socket, 'daemon.clients') });
}

(async () => {
  // ---------------------------------------------------------------- phase A
  const homeA = path.join(tmp, 'ha'); fs.mkdirSync(homeA);
  const rootA = path.join(tmp, 'ra');
  const { COMMANDS, FLAGS, HELP } = require(DEV);
  const phoneRunner = await import('../../phone/scripts/lib/run-shared.mjs');
  let a, b;

  await check('AC-210: native runner accepts only a complete debug simulator pin', async () => {
    assert.deepStrictEqual(phoneRunner.parseArgs(['--no-bundler', '--instance', 'dev-a', '--host', '127.0.0.1', '--port', '47900', '--fingerprint', '0123456789abcdef']), {
      release: false,
      bundler: false,
      freshMetro: false,
      instancePin: { instance: 'dev-a', host: '127.0.0.1', port: 47900, fingerprint: '0123456789abcdef' },
    });
    assert.strictEqual(phoneRunner.parseArgs(['--fresh-metro']).freshMetro, true);
    for (const args of [
      ['--instance', 'dev-a'],
      ['--release', '--instance', 'dev-a', '--host', '127.0.0.1', '--port', '47900', '--fingerprint', '0123456789abcdef'],
      ['--instance', 'standard', '--host', '127.0.0.1', '--port', '47900', '--fingerprint', '0123456789abcdef'],
      ['--instance', 'dev-a', '--host', '127.0.0.1', '--port', '47810', '--fingerprint', '0123456789abcdef'],
      ['--instance', 'dev-a', '--host', '127.0.0.1', '--port', '47900', '--fingerprint', 'nope'],
      ['--instance', 'dev-a', '--instance', 'dev-b', '--host', '127.0.0.1', '--port', '47900', '--fingerprint', '0123456789abcdef'],
    ]) assert.throws(() => phoneRunner.parseArgs(args));
    assert.deepStrictEqual(phoneRunner.iosLaunchArguments({ instance: 'dev-a', host: '127.0.0.1', port: 47900, fingerprint: '0123456789abcdef' }), [
      '--overseer-instance', 'dev-a', '--overseer-host', '127.0.0.1', '--overseer-port', '47900', '--overseer-fingerprint', '0123456789abcdef',
    ]);
    assert.deepStrictEqual(phoneRunner.androidLaunchArguments({ instance: 'dev-a', host: '10.0.2.2', port: 47900, fingerprint: '0123456789abcdef' }), [
      '--es', 'overseer.instance', 'dev-a', '--es', 'overseer.host', '10.0.2.2', '--ei', 'overseer.port', '47900', '--es', 'overseer.fingerprint', '0123456789abcdef',
    ]);
    const metro = new EventEmitter();
    metro.exitCode = null;
    const signals = [];
    metro.kill = signal => { signals.push(signal); metro.exitCode = 0; metro.emit('exit', 0, signal); };
    await phoneRunner.stopMetro(metro);
    assert.deepStrictEqual(signals, ['SIGINT'], 'a Metro this runner owns is ended after launch work');

    // Shutdown may arrive while startMetro is still waiting for its child to answer. The
    // runner must relay that signal immediately rather than leave its Metro child behind.
    const metroDir = path.join(tmp, 'metro-startup-signal');
    const metroBin = path.join(metroDir, 'bin');
    const metroPid = path.join(metroDir, 'pid');
    const metroInterrupted = path.join(metroDir, 'interrupted');
    fs.mkdirSync(metroBin, { recursive: true });
    fs.writeFileSync(path.join(metroBin, 'npx'), `#!/usr/bin/env node
import fs from 'node:fs';
// Listen before announcing the pid: the runner may relay SIGINT the moment the pid exists.
process.on('SIGINT', () => { fs.writeFileSync(${JSON.stringify(metroInterrupted)}, 'yes'); });
fs.writeFileSync(${JSON.stringify(metroPid)}, String(process.pid));
setInterval(() => {}, 1000);
`, { mode: 0o755 });
    const metroRunner = path.join(metroDir, 'runner.mjs');
    fs.writeFileSync(metroRunner, `
globalThis.fetch = async () => ({ text: async () => 'not running' });
const { startMetro } = await import(${JSON.stringify(pathToFileURL(path.join(repo, 'phone/scripts/lib/run-shared.mjs')).href)});
try { await startMetro({ allowExisting: false, timeoutMs: Number(process.env.METRO_TIMEOUT_MS || 60000) }); } catch {}
`);
    const runner = cp.spawn(process.execPath, [metroRunner], {
      env: { ...process.env, PATH: `${metroBin}:${process.env.PATH}` }, stdio: 'ignore',
    });
    for (let k = 0; k < 100 && !fs.existsSync(metroPid); k++) await delay(20);
    assert.ok(fs.existsSync(metroPid), 'the fake Metro child started');
    runner.kill('SIGTERM');
    const metroChildPid = Number(fs.readFileSync(metroPid, 'utf8'));
    const childAlive = () => { try { process.kill(metroChildPid, 0); return true; } catch { return false; } };
    for (let k = 0; k < 200 && childAlive(); k++) await delay(20);
    const stoppedDuringStartup = !childAlive();
    if (!stoppedDuringStartup) { try { process.kill(metroChildPid, 'SIGKILL'); } catch {} }
    for (let k = 0; k < 100 && runner.exitCode === null; k++) await delay(20);
    assert.ok(fs.existsSync(metroInterrupted), 'SIGTERM during Metro startup first asked the child to stop');
    assert.ok(stoppedDuringStartup, 'an unresponsive Metro child was forced down before its runner could be killed');

    fs.rmSync(metroPid, { force: true });
    fs.rmSync(metroInterrupted, { force: true });
    const timeoutRunner = cp.spawn(process.execPath, [metroRunner], {
      env: { ...process.env, PATH: `${metroBin}:${process.env.PATH}`, METRO_TIMEOUT_MS: '100' }, stdio: 'ignore',
    });
    for (let k = 0; k < 100 && !fs.existsSync(metroPid); k++) await delay(20);
    assert.ok(fs.existsSync(metroPid), 'the timeout fake Metro child started');
    const timeoutChildPid = Number(fs.readFileSync(metroPid, 'utf8'));
    const timeoutChildAlive = () => { try { process.kill(timeoutChildPid, 0); return true; } catch { return false; } };
    for (let k = 0; k < 200 && timeoutRunner.exitCode === null; k++) await delay(20);
    const timeoutStopped = !timeoutChildAlive();
    if (!timeoutStopped) { try { process.kill(timeoutChildPid, 'SIGKILL'); } catch {} }
    if (timeoutRunner.exitCode === null) timeoutRunner.kill('SIGKILL');
    assert.notStrictEqual(timeoutRunner.exitCode, null, 'the timed-out runner returned after child cleanup');
    assert.ok(fs.existsSync(metroInterrupted), 'a Metro startup timeout first asked the child to stop');
    assert.ok(timeoutStopped, 'a timed-out unresponsive Metro child was forced down');
  });

  await check('AC-211: --help names every command and flag; unknown ones are refused', () => {
    const out = dev(homeA, rootA, ['--help']).stdout;
    assert.strictEqual(out.split('\n').length, HELP.split('\n').length, 'the same help text');
    assert.ok(out.includes(`Dev root: ${rootA}`), 'the help names the dev root in use');
    for (const c of Object.keys(COMMANDS)) assert.ok(new RegExp(`scripts/dev (${c}\\b|help \\| --help)`).test(out), `help names ${c}`);
    for (const f of Object.keys(FLAGS)) assert.ok(out.includes(f), `help names ${f}`);
    for (const topic of ['OVERSEER_DEV_ROOT', '--owner-logins', 'AGENTS.md', 'clean --name NAME (or --all)', 'Never touch the installed (production) daemon']) assert.ok(out.includes(topic), `help covers ${topic}`);
    assert.strictEqual(dev(homeA, rootA, ['up', '--name', 'a', '--bogus'], { ok: false }).status, 2);
    assert.strictEqual(dev(homeA, rootA, ['up', '--name', 'A'], { ok: false }).status, 1);
  });

  await check("AC-211: AGENTS.md's section says when, the command, cleanup and never production", () => {
    const text = fs.readFileSync(path.join(repo, 'AGENTS.md'), 'utf8');
    const heading = '## Running Overseer while you work on it';
    assert.ok(text.includes(heading), `AGENTS.md has "${heading}"`);
    const sec = text.slice(text.indexOf(heading), text.indexOf('\n## ', text.indexOf(heading) + 5));
    for (const s of ['scripts/dev up --name', 'scripts/dev clean --name', "Never touch the installed Overseer's data", 'Never run `scripts/deploy` unless the owner asked', 'scripts/dev --help']) assert.ok(sec.includes(s), `AGENTS.md section has ${s}`);
  });

  await check('AC-206: two instances start side by side from the checkout, each with its own everything', () => {
    a = dev(homeA, rootA, ['up', '--name', 'a'], { json: true });
    b = dev(homeA, rootA, ['up', '--name', 'b', '--no-build'], { json: true });
    for (const [x, name] of [[a, 'a'], [b, 'b']]) {
      assert.strictEqual(x.running, true); assert.strictEqual(x.instance, `dev-${name}`);
      assert.strictEqual(x.repo, fs.realpathSync(repo)); assert.ok(x.commit, 'commit recorded');
      assert.ok(fs.existsSync(path.join(rootA, name, 'bin/overseer-dev-instance')), 'binaries marked dev');
      assert.strictEqual(x.logins, 'fixture');
    }
    assert.notStrictEqual(a.socket, b.socket); assert.notStrictEqual(a.home, b.home);
    assert.notStrictEqual(a.port, b.port); assert.notStrictEqual(a.pid, b.pid);
    assert.ok(a.port >= 47900 && b.port >= 47900, 'never the standard gateway port 47810');
    const again = dev(homeA, rootA, ['up', '--name', 'a', '--no-build'], { json: true });
    assert.strictEqual(again.already_running, true); assert.strictEqual(again.pid, a.pid);
  });

  await check("AC-206: each instance's state holds only its own agent; list and status show both", async () => {
    for (const [x, name] of [[a, 'a'], [b, 'b']]) {
      const r = makeRepo(path.join(tmp, `repo-${name}`));
      dev(homeA, rootA, ['ctl', '--name', name, 'task.create', JSON.stringify({ repo: r, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo hi; sleep 20'], prompt: '', title: `agent of ${name}` })]);
    }
    const ta = JSON.parse(dev(homeA, rootA, ['ctl', '--name', 'a', 'state']).stdout).tasks.map(t => t.title);
    const tb = (await call(b.socket, 'state')).tasks.map(t => t.title);
    assert.deepStrictEqual(ta, ['agent of a']); assert.deepStrictEqual(tb, ['agent of b']);
    const list = dev(homeA, rootA, ['list'], { json: true });
    assert.deepStrictEqual(list.map(s => [s.instance, s.running]), [['dev-a', true], ['dev-b', true]]);
    assert.strictEqual(dev(homeA, rootA, ['status', '--name', 'b'], { json: true }).pid, b.pid);
    assert.ok(dev(homeA, rootA, ['status', '--name', 'a']).stdout.includes('Next:'));
    const env = dev(homeA, rootA, ['env', '--name', 'a']).stdout;
    assert.ok(env.includes(`export OVERSEER_SOCKET='${a.socket}'`) && env.includes("export OVERSEER_INSTANCE='dev-a'"));
  });

  await check("AC-207: a dev daemon's environment: fixture harnesses, no owner logins, no Ollama, its own gateway", () => {
    const e = envOf(a.pid);
    const catalog = path.join(rootA, 'a/test-catalog/catalog.json');
    assert.ok(e.includes('OVERSEER_TEST_FLAGSHIP_DEFAULTS=off'));
    assert.ok(e.includes('OVERSEER_TEST_GITHUB_BASE=' + path.dirname(catalog) + '/github'));
    assert.ok(e.includes('OVERSEER_TEST_MOD_CATALOG=' + catalog));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(catalog, 'utf8')), []);
    for (const s of ['OVERSEER_INSTANCE=dev-a', `OVERSEER_CLAUDE_PATH=${path.join(rootA, 'a/bin/claude-fixture.js')}`, 'OVERSEER_CODEX_PATH=/nonexistent/', `OVERSEER_SYSTEM_HOME=${path.join(rootA, 'a/system')}`, 'OVERSEER_OLLAMA_URL=http://127.0.0.1:9', `OVERSEER_GATEWAY_PORT=${a.port}`, 'OVERSEER_GATEWAY_MDNS=off', 'OVERSEER_NOTIFY_COMMAND=']) assert.ok(e.includes(s), `environment has ${s}`);
  });

  await check('AC-210: phone dry-runs pin each simulator to the exact dev gateway', () => {
    const ios = dev(homeA, rootA, ['phone', '--name', 'a', '--platform', 'ios', '--dry-run'], { json: true });
    const android = dev(homeA, rootA, ['phone', '--name', 'b', '--platform', 'android', '--dry-run'], { json: true });
    assert.deepStrictEqual(ios.pin, { instance: 'dev-a', host: '127.0.0.1', port: a.port, fingerprint: ios.pin.fingerprint });
    assert.deepStrictEqual(android.pin, { instance: 'dev-b', host: '10.0.2.2', port: b.port, fingerprint: android.pin.fingerprint });
    assert.match(ios.pin.fingerprint, /^[0-9a-f]{16}$/);
    assert.match(android.pin.fingerprint, /^[0-9a-f]{16}$/);
    assert.notStrictEqual(ios.pin.fingerprint, android.pin.fingerprint);
    assert.notStrictEqual(ios.pin.port, android.pin.port);
    assert.ok(ios.command.includes(path.join(repo, 'phone/scripts/run-ios.mjs')));
    assert.ok(android.command.includes(path.join(repo, 'phone/scripts/run-android.mjs')));
    assert.ok(ios.command.includes('--fresh-metro'));
    assert.ok(android.command.includes('--fresh-metro'));
    assert.ok(!JSON.stringify([ios, android]).includes('47810'));
    const missing = dev(homeA, rootA, ['phone', '--name', 'missing', '--platform', 'ios', '--dry-run'], { ok: false });
    assert.strictEqual(missing.status, 1);
    assert.ok(missing.stderr.includes('no dev daemon missing'), missing.stderr);
    const malformed = dev(homeA, rootA, ['phone', '--name', 'a', '--platform', 'windows', '--dry-run'], { ok: false });
    assert.strictEqual(malformed.status, 2);
    const omitted = dev(homeA, rootA, ['phone', '--name', 'a', '--dry-run'], { ok: false });
    assert.strictEqual(omitted.status, 2);
    assert.ok(omitted.stderr.includes('--platform is required'), omitted.stderr);
  });

  await check("AC-240: with an unfocused VS Code window, a fixture permission, finish and failure each write one entry to the instance's notifications.log with the agent's title and its click URL; a focused window writes none", async () => {
    const log = path.join(rootA, 'a/notifications.log');
    const entries = title => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter(l => l.split('\t')[1] === title);
    // A VS Code window as the extension speaks: hello, then whether it has the OS focus.
    const window = focused => new Promise((resolve, reject) => {
      const c = net.createConnection(a.socket); let buf = '', n = 0;
      c.setEncoding('utf8');
      c.on('connect', () => c.write(JSON.stringify({ id: 1, method: 'hello', params: { client: 'vscode' } }) + '\n' + JSON.stringify({ id: 2, method: 'ui.window', params: { focused } }) + '\n'));
      c.on('data', d => { buf += d; n = buf.split('\n').length - 1; if (n >= 2) resolve(c); });
      c.on('error', reject);
    });
    const r = makeRepo(path.join(tmp, 'repo-notices'));
    const mode = path.join(rootA, 'a/fixture-mode');
    const wait = async (id, re) => { for (let i = 0; i < 100; i++) { const run = (await call(a.socket, 'state')).runs.find(x => x.id === id); if (re.test(run?.status || '')) return run.status; await delay(200); } throw new Error(`${id} never reached ${re}`); };
    const focusedWindow = await window(true);
    fs.writeFileSync(mode, 'echo');
    const quiet = (await call(a.socket, 'task.create', { repo: r, harness: 'claude', prompt: 'hi', title: 'Finished while focused' })).run.id;
    await wait(quiet, /completed/); await delay(800);
    assert.deepStrictEqual(entries('Finished while focused'), [], 'a focused window writes none');
    focusedWindow.destroy();
    const background = await window(false);
    fs.writeFileSync(mode, 'permission');
    const asks = (await call(a.socket, 'task.create', { repo: r, harness: 'claude', prompt: 'write perm.txt', title: 'Write the changelog' })).run.id;
    await wait(asks, /waiting_for_user/);
    fs.writeFileSync(mode, 'echo');
    const done = (await call(a.socket, 'task.create', { repo: r, harness: 'claude', prompt: 'hi', title: 'Summarise the notes' })).run.id;
    await wait(done, /completed/);
    const failed = (await call(a.socket, 'task.create', { repo: r, harness: 'generic', program: '/bin/sh', args: ['-c', 'exit 2'], prompt: '', title: 'Broken build' })).run.id;
    await wait(failed, /failed/);
    for (let i = 0; i < 30 && !entries('Broken build').length; i++) await delay(200);
    await delay(800);
    for (const [title, id, what] of [['Write the changelog', asks, 'Needs your permission to use Write'], ['Summarise the notes', done, 'Finished, ready to review'], ['Broken build', failed, 'Stopped with an error']]) {
      const got = entries(title);
      assert.strictEqual(got.length, 1, `one entry for ${title}: ${JSON.stringify(got)}`);
      const [, , body, url] = got[0].split('\t');
      assert.ok(body.startsWith(what), `${title}: ${body}`);
      assert.strictEqual(url, `overseer-dev-app-a://beelol.overseer/open-agent?run=${id}`, "a dev daemon's links open its own pair's Overseer Dev (just dev)");
    }
    background.destroy();
    await call(a.socket, 'run.interrupt', { run_id: asks });
  });

  await check("AC-221: an owner-login instance passes exactly its chosen login folders to its harnesses, never the Mac's default; its bin/ holds the listener", async () => {
    // The owner's logins stand in as fixture folders. The instance runs only the pinned agent tools
    // (daemon/harness-pins.json), read from the standard Overseer's verified install (scripts/dev's
    // OVERSEER_HARNESS_FROM_STANDARD, daemon/src/harness_pins.rs installed): the temporary
    // "production" here holds Claude Code's install, laid out as the installer leaves it from the
    // pin and its checked-in lockfile, whose binary records its environment and runs the Claude
    // fixture. The copies on the Mac's PATH must never run.
    const logins = path.join(tmp, 'logins'), claudeDir = path.join(logins, 'claude'), codexDir = path.join(logins, 'codex');
    for (const d of [claudeDir, codexDir]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'fixture-account.json'), JSON.stringify({ email: 'owner-fixture@example.invalid', plan: 'max' }));
    // The Mac's default login under this HOME: a decoy that must never be used.
    fs.mkdirSync(path.join(homeA, '.claude'), { recursive: true }); fs.writeFileSync(path.join(homeA, '.claude/fixture-account.json'), JSON.stringify({ email: 'default-login@example.invalid', plan: 'pro' }));
    const record = path.join(tmp, 'harness-env'); fs.mkdirSync(record);
    const local = path.join(homeA, '.local/bin'); fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'claude'), `#!/bin/sh\nenv > ${JSON.stringify(path.join(record, 'path-claude'))}.$$\nexit 1\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(local, 'codex'), `#!/bin/sh\nenv > ${JSON.stringify(path.join(record, 'codex'))}.$$\nexit 1\n`, { mode: 0o755 });
    const standard = path.join(homeA, 'Library/Application Support/Overseer');
    const pins = JSON.parse(fs.readFileSync(path.join(repo, 'daemon/harness-pins.json'), 'utf8')).tools;
    const platform = `darwin-${process.arch === 'arm64' ? 'arm64' : 'x64'}`;
    const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    // A pinned tool's verified install as the installer leaves it: its binary at the package's path,
    // and the receipt (harness_pins.rs Receipt) with the pin's fields, the lockfile's SHA-256 and the
    // binary's identity in nanoseconds. Its binary says the pinned version, then records each launch.
    const layOut = (tool, launch) => {
      const pin = pins[tool], pinned = pin.platforms[platform];
      const dir = path.join(standard, 'harnesses', tool, pin.version);
      const binary = path.join(dir, 'package/node_modules', pinned.package, pinned.binary);
      fs.mkdirSync(path.dirname(binary), { recursive: true });
      if (tool === 'codex') {
        fs.writeFileSync(binary, '#!/bin/sh\ntouch "$HOME/../harness-env/codex.$$"\nexit 1\n', { mode: 0o755 });
      } else {
        fs.writeFileSync(binary, `#!/bin/sh\nif [ "$1" = --version ]; then echo '${pin.reports}'; exit 0; fi\nenv > ${JSON.stringify(path.join(record, tool))}.$$\n${launch}\n`, { mode: 0o755 });
      }
      const id = fs.statSync(binary, { bigint: true });
      fs.writeFileSync(path.join(dir, 'receipt.json'), `{"schema":2,"tool":${JSON.stringify(tool)},"version":${JSON.stringify(pin.version)},"package":${JSON.stringify(pinned.package)},` +
        `"package_version":${JSON.stringify(pinned.package_version)},"integrity":${JSON.stringify(pinned.integrity)},"lock_sha256":"${sha256(path.join(repo, `daemon/harness-pins/${tool}-${platform}.pnpm-lock.yaml`))}",` +
        `"binary":${JSON.stringify(pinned.binary)},"binary_sha256":"${sha256(binary)}","identity":[${id.size},${id.mtimeNs},${id.ctimeNs},${id.ino}],` +
        `"reported":${JSON.stringify(pin.reports)},"pnpm":"12.24.0","advisories":{},"installed_ms":${Date.now()},"duration_ms":0,"phases_ms":{}}\n`);
    };
    layOut('claude', `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(repo, 'fixtures/fake-harness/claude-fixture.js'))} "$@"`);
    // The two fixture pins cover only the fixed, never-run Codex recorder above.
    // No production package can be replaced with a script under its real digest.
    pins.codex.platforms[platform].bundle_blake3 = platform === 'darwin-arm64'
      ? '52c818d69f652d9b08a753a5b03537954a5b47717a2005d7fc22c74ca1bac79a'
      : '75015d4044b5852e9a7a63ea9400b2596b2087b17fa26f14e3ad00034ea2dfa1';
    const fixturePins = path.join(tmp, 'fixture-pins.json');
    fs.writeFileSync(fixturePins, JSON.stringify({ schema: 2, tools: pins }));
    layOut('codex');
    try {
    const standardBefore = listing(standard).map(f => [f, fs.statSync(path.join(standard, f)).isFile() ? sha256(path.join(standard, f)) : 'dir']);
    const extra = { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir, OVERSEER_TEST_RUN: '1', OVERSEER_TEST_HARNESS_PINS: fixturePins };
    const o = dev(homeA, rootA, ['up', '--name', 'o', '--owner-logins', '--no-build'], { json: true, extra });
    assert.strictEqual(o.logins, 'owner');
    assert.deepStrictEqual(o.login_dirs, { CLAUDE_CONFIG_DIR: fs.realpathSync(claudeDir), CODEX_HOME: fs.realpathSync(codexDir) });
    assert.ok(dev(homeA, rootA, ['status', '--name', 'o']).stdout.includes(`only from CLAUDE_CONFIG_DIR=${fs.realpathSync(claudeDir)}, CODEX_HOME=${fs.realpathSync(codexDir)}`), 'status names the folders');
    const e = envOf(o.pid);
    for (const s of ['OVERSEER_HARNESS_ENV_PASSTHROUGH=CLAUDE_CONFIG_DIR,CODEX_HOME', `CLAUDE_CONFIG_DIR=${fs.realpathSync(claudeDir)}`, `CODEX_HOME=${fs.realpathSync(codexDir)}`, 'OVERSEER_OPENCODE_PATH=/nonexistent/']) assert.ok(e.includes(s), `the daemon has ${s}`);
    for (const s of ['OVERSEER_CLAUDE_PATH=', 'OVERSEER_CODEX_PATH=', 'OVERSEER_SYSTEM_HOME=']) assert.ok(!e.includes(s), `no ${s}: the real harnesses, with the chosen logins`);
    // Its desktop logins are the chosen folders, for the harness and for what Overseer reads of the account.
    const profiles = await call(o.socket, 'profile.list');
    const system = h => (profiles.profiles || profiles).find(p => p.is_system && p.harness === h);
    assert.strictEqual((await call(o.socket, 'profile.login_command', { id: system('claude').id })).env.CLAUDE_CONFIG_DIR, fs.realpathSync(claudeDir));
    assert.strictEqual((await call(o.socket, 'profile.login_command', { id: system('codex').id })).env.CODEX_HOME, fs.realpathSync(codexDir));
    // A Claude agent: every launch of the harness got exactly the chosen folders.
    const r = makeRepo(path.join(tmp, 'repo-owner'));
    const run = (await call(o.socket, 'task.create', { repo: r, harness: 'claude', prompt: 'hi', title: 'Owner login agent' })).run.id;
    for (let k = 0; k < 100; k++) { const st = (await call(o.socket, 'state')).runs.find(x => x.id === run)?.status; if (/completed|failed|interrupted/.test(st || '')) break; await delay(200); }
    assert.strictEqual((await call(o.socket, 'state')).runs.find(x => x.id === run).status, 'completed');
    const launches = fs.readdirSync(record).filter(f => f.startsWith('claude.')).map(f => Object.fromEntries(fs.readFileSync(path.join(record, f), 'utf8').split('\n').filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])));
    assert.ok(launches.length >= 1, 'the harness ran');
    for (const env of launches) {
      assert.strictEqual(env.CLAUDE_CONFIG_DIR, fs.realpathSync(claudeDir), 'Claude gets the chosen folder');
      assert.strictEqual(env.CODEX_HOME, fs.realpathSync(codexDir));
      assert.strictEqual(env.HOME, homeA);
      assert.ok(!Object.keys(env).some(k => /^(ANTHROPIC_|OPENAI_)|_API_KEY$|^CLAUDE_CODE_OAUTH_TOKEN$/.test(k)), 'no other credential');
    }
    const ident = await call(o.socket, 'profile.status', { id: system('claude').id }).catch(err => ({ error: err.message }));
    assert.ok(!JSON.stringify(ident).includes('default-login@example.invalid'), `never the Mac's default login: ${JSON.stringify(ident)}`);
    // The listener: the checkout's Overseer Listener in the instance's bin/.
    if (process.platform === 'darwin') assert.ok(fs.existsSync(path.join(rootA, 'o/bin/Overseer Listener.app/Contents/MacOS')), "bin/ holds the checkout's Overseer Listener");

    // Only a Claude folder: Codex and OpenCode are off. No folder: nothing starts.
    const p = dev(homeA, rootA, ['up', '--name', 'p', '--owner-logins', '--no-build'], { json: true, extra: { CLAUDE_CONFIG_DIR: claudeDir } });
    const pe = envOf(p.pid);
    assert.ok(pe.includes('OVERSEER_HARNESS_ENV_PASSTHROUGH=CLAUDE_CONFIG_DIR ') || pe.endsWith('OVERSEER_HARNESS_ENV_PASSTHROUGH=CLAUDE_CONFIG_DIR'), 'only the Claude folder is passed');
    assert.ok(pe.includes('OVERSEER_CODEX_PATH=/nonexistent/dev-instance-without-a-chosen-login') && !pe.includes('CODEX_HOME='), 'Codex is off without its folder');
    const codexProfile = (await call(p.socket, 'profile.list')).find(x => x.is_system && x.harness === 'codex');
    if (codexProfile) {
      const err = await call(p.socket, 'profile.login_command', { id: codexProfile.id }).then(() => null, x => x.message);
      assert.ok(/not installed/i.test(err || ''), `Codex cannot fall back to the Mac's login: ${err}`);
    }
    // ~/.claude named: this Mac's own Claude sign-in, launched as production's built-in account is,
    // with no CLAUDE_CONFIG_DIR (Claude Code finds that sign-in only without one).
    const m = dev(homeA, rootA, ['up', '--name', 'm', '--owner-logins', '--no-build'], { json: true, extra: { CLAUDE_CONFIG_DIR: path.join(homeA, '.claude') } });
    const me = envOf(m.pid);
    assert.ok(!me.includes('CLAUDE_CONFIG_DIR=') && !me.includes('OVERSEER_CLAUDE_PATH='), `the daemon has no Claude folder and Claude is on: ${me}`);
    const seen = new Set(fs.readdirSync(record));
    const mr = makeRepo(path.join(tmp, 'repo-own-claude'));
    const mrun = (await call(m.socket, 'task.create', { repo: mr, harness: 'claude', prompt: 'hi', title: 'Own Claude sign-in agent' })).run.id;
    for (let k = 0; k < 100; k++) { const st = (await call(m.socket, 'state')).runs.find(x => x.id === mrun)?.status; if (/completed|failed|interrupted/.test(st || '')) break; await delay(200); }
    assert.strictEqual((await call(m.socket, 'state')).runs.find(x => x.id === mrun).status, 'completed');
    const own = fs.readdirSync(record).filter(f => f.startsWith('claude.') && !seen.has(f)).map(f => fs.readFileSync(path.join(record, f), 'utf8'));
    assert.ok(own.length >= 1, 'the pinned Claude ran');
    for (const env of own) assert.ok(!/^CLAUDE_CONFIG_DIR=/m.test(env), 'the built-in Claude launches with no CLAUDE_CONFIG_DIR');
    dev(homeA, rootA, ['clean', '--name', 'm']);
    const none = dev(homeA, rootA, ['up', '--name', 'q', '--owner-logins', '--no-build'], { ok: false });
    assert.strictEqual(none.status, 1); assert.ok(none.stderr.includes('--owner-logins uses only the login folders it is given'), none.stderr);
    assert.ok(!fs.readdirSync(record).some(f => f.startsWith('codex.')), 'Codex never ran');
    assert.ok(!fs.readdirSync(record).some(f => f.startsWith('path-claude.')), "the Mac's own Claude never ran");
    dev(homeA, rootA, ['clean', '--name', 'o']); dev(homeA, rootA, ['clean', '--name', 'p']); dev(homeA, rootA, ['clean', '--name', 'q'], { ok: false });
    // Read only: the dev daemons left the standard Overseer's install exactly as it was.
    assert.deepStrictEqual(listing(standard).map(f => [f, fs.statSync(path.join(standard, f)).isFile() ? sha256(path.join(standard, f)) : 'dir']), standardBefore, "the standard Overseer's install is unchanged");
    } finally {
      fs.rmSync(standard, { recursive: true, force: true }); // this check's fixture; phase A's end checks scripts/dev never made it
    }
  });

  await check("--notifier: real Mac notifications through Overseer Dev's notifier (a stand-in here), whose clicks open Overseer Dev; production's notifier is refused; a test run without a stand-in posts nothing visible", async () => {
    // A stand-in for Overseer Dev Notifier.app: records its arguments (title, body, --open URL, ...).
    const standIn = (name, id) => {
      const app = path.join(tmp, 'notifiers', name);
      fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
      fs.writeFileSync(path.join(app, 'Contents/Info.plist'), require('../../extension/notifier/build.js').infoPlist(id));
      const log = path.join(tmp, 'notifiers', `${name}.log`);
      fs.writeFileSync(path.join(app, 'Contents/MacOS/notifier'), `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(log)}\nexit 0\n`, { mode: 0o755 });
      return { app, log, args: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
    };
    const devN = standIn('Overseer Dev Notifier.app', 'dev'), prodN = standIn('Overseer Notifier.app', 'production');
    const n = dev(homeA, rootA, ['up', '--name', 'n', '--notifier', '--no-build'], { json: true, extra: { OVERSEER_TEST_RUN: '1', OVERSEER_DEV_NOTIFIER_APP: devN.app } });
    assert.deepStrictEqual(n.notifier, { app: fs.realpathSync(devN.app), stand_in: true });
    const e = envOf(n.pid);
    assert.ok(e.includes(`OVERSEER_NOTIFIER_APP=${fs.realpathSync(devN.app)}`) && !e.includes('OVERSEER_NOTIFY_COMMAND='), 'the daemon has the dev notifier and no notify command');
    assert.ok(dev(homeA, rootA, ['status', '--name', 'n']).stdout.includes('real Mac notifications, as Overseer Dev'), 'status says so');
    const via = (await call(n.socket, 'daemon.test_notice')).delivered_via;
    assert.strictEqual(via, 'overseer-notifier (ok)');
    const args = devN.args();
    assert.strictEqual(args[args.indexOf('--open') + 1], 'overseer-dev-app-n://beelol.overseer/open-center', 'the click opens its own pair\'s Overseer Dev');
    assert.ok(!fs.existsSync(path.join(rootA, 'n/notifications.log')), 'no notifications.log with a real notifier');
    // An agent's moment, with no app connected: its link still opens Overseer Dev.
    fs.writeFileSync(path.join(rootA, 'n/fixture-mode'), 'echo');
    const r = makeRepo(path.join(tmp, 'repo-notifier'));
    const run = (await call(n.socket, 'task.create', { repo: r, harness: 'claude', prompt: 'hi', title: 'Dev notifier agent' })).run.id;
    for (let k = 0; k < 100 && !devN.args().includes('Dev notifier agent'); k++) await delay(200);
    const all = devN.args(), at = all.lastIndexOf('Dev notifier agent');
    assert.ok(at >= 0, `the agent's notification was posted: ${all.join(' | ')}`);
    assert.strictEqual(all[all.indexOf('--open', at) + 1], `overseer-dev-app-n://beelol.overseer/open-agent?run=${run}`);
    // --notifier is kept by a restart; production's notifier is refused, with no osascript fallback.
    const again = dev(homeA, rootA, ['up', '--name', 'n', '--restart', '--no-build'], { json: true, extra: { OVERSEER_TEST_RUN: '1', OVERSEER_DEV_NOTIFIER_APP: prodN.app } });
    assert.strictEqual(again.notifier.app, fs.realpathSync(prodN.app));
    const refused = (await call(again.socket, 'daemon.test_notice')).delivered_via;
    assert.ok(refused.includes("not Overseer Dev's notifier") && refused.endsWith('not posted (a dev daemon never falls back to osascript)') && !refused.includes('fell back'), refused);
    assert.deepStrictEqual(prodN.args(), [], "production's notifier never ran");
    // A test run without a stand-in: --notifier writes the log, posts nothing visible.
    const quiet = dev(homeA, rootA, ['up', '--name', 'n2', '--notifier', '--no-build'], { json: true, extra: { OVERSEER_TEST_RUN: '1' } });
    assert.strictEqual(quiet.notifier, null);
    assert.ok(envOf(quiet.pid).includes('OVERSEER_NOTIFY_COMMAND='), 'the log, as without --notifier');
    assert.ok(!fs.existsSync(path.join(rootA, 'notifier')), 'no dev notifier was built or registered');
    // The stand-in hook is for tests only.
    const outside = dev(homeA, rootA, ['up', '--name', 'n3', '--notifier', '--no-build'], { ok: false, extra: { OVERSEER_DEV_NOTIFIER_APP: devN.app } });
    assert.strictEqual(outside.status, 1); assert.ok(outside.stderr.includes('for tests'), outside.stderr);
    for (const x of ['n', 'n2']) dev(homeA, rootA, ['clean', '--name', x]);
    dev(homeA, rootA, ['clean', '--name', 'n3'], { ok: false });
  });

  await check("an owner check that still asks for a dev VS Code is refused: VS Code is retired", async () => {
    const check = { name: 'owner-window', title: 'An owner window', gate: 'T', criteria: ['AC-221'], source: 'test/dev/run.js', ref: 'self',
      prepare: { vscode: true, owner_logins: true, scratch_repo: true, fixture_agents: [] }, steps: [{ id: '1', criteria: ['AC-221'], title: 'Look', do: 'Look.', record: 'Seen?' }] };
    const file = path.join(tmp, 'owner-window.json'); fs.writeFileSync(file, JSON.stringify(check));
    const r = dev(homeA, rootA, ['test', 'owner-window', '--file', file, '--start', '--no-build'], { ok: false, extra: { CLAUDE_CONFIG_DIR: path.join(tmp, 'logins/claude') } });
    assert.notStrictEqual(r.status, 0); assert.ok(r.stderr.includes('asks for a dev VS Code, which is retired'), r.stderr);
    dev(homeA, rootA, ['clean', '--name', 'check-owner-window'], { ok: false });
  });

  await check('an owner check that asks for the app (prepare.app) needs Overseer Dev built, and says so before anything starts', async () => {
    const check = { name: 'owner-app', title: 'An owner app', gate: 'T', criteria: ['AC-221'], source: 'test/dev/run.js', ref: 'self',
      prepare: { app: true, scratch_repo: true, fixture_agents: [] }, steps: [{ id: '1', criteria: ['AC-221'], title: 'Look', do: 'Look.', record: 'Seen?' }] };
    const file = path.join(tmp, 'owner-app.json'); fs.writeFileSync(file, JSON.stringify(check));
    const r = dev(homeA, rootA, ['test', 'owner-app', '--file', file, '--start', '--no-build'], { ok: false, extra: { OVERSEER_DEV_APP: path.join(tmp, 'missing/Overseer Dev.app') } });
    assert.notStrictEqual(r.status, 0); assert.ok(r.stderr.includes('is not built (just dev-rebuild builds it)'), r.stderr);
    assert.ok(!fs.existsSync(path.join(rootA, 'check-owner-app')), 'no dev daemon was started');
  });

  await check('an owner check that asks for the app opens Overseer Dev pinned to its dev daemon, leaves the daemon when the app quits, and --finish quits the app', async () => {
    // A stand-in app bundle: its executable records the pin it was given and stays open.
    const app = path.join(tmp, 'Fake Dev.app'), macos = path.join(app, 'Contents/MacOS'), seen = path.join(tmp, 'fake-app.log');
    fs.mkdirSync(macos, { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>fake-dev</string></dict></plist>');
    // Each check opens its own copy of the app ("Overseer Dev ! check-NAME"), whose launcher runs the binary beside it.
    fs.writeFileSync(path.join(macos, 'fake-dev'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
    fs.writeFileSync(path.join(macos, 'fake-dev.bin'), `#!/bin/sh\nprintf '%s %s %s\\n' "$OVERSEER_DEV_APP_INSTANCE" "$OVERSEER_DEV_APP_SOCKET" "$*" > ${JSON.stringify(seen)}\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
    const check = { name: 'owner-app2', title: 'An owner app', gate: 'T', criteria: ['AC-221'], source: 'test/dev/run.js', ref: 'self',
      prepare: { app: true, fixture_agents: [] }, steps: [{ id: '1', criteria: ['AC-221'], title: 'Look', do: 'Look.', record: 'Seen?' }] };
    const file = path.join(tmp, 'owner-app2.json'); fs.writeFileSync(file, JSON.stringify(check));
    const extra = { OVERSEER_DEV_APP: app, CLAUDE_CONFIG_DIR: path.join(tmp, 'logins/claude') };
    const r = dev(homeA, rootA, ['test', 'owner-app2', '--file', file, '--start', '--no-build'], { extra });
    assert.ok(r.stdout.includes('Overseer Dev: open, pinned to dev-check-owner-app2'), r.stdout);
    for (let k = 0; k < 50 && !fs.existsSync(seen); k++) await delay(100);
    const copy = path.join(rootA, 'check-owner-app2/app/Overseer Dev ! check-owner-app2.app'), home = path.join(rootA, 'check-owner-app2/app');
    assert.strictEqual(fs.readFileSync(seen, 'utf8').trim(), `dev-check-owner-app2 ${path.join(rootA, 'check-owner-app2/overseerd.sock')} --use-mock-keychain --extensionDevelopmentPath=${path.join(fs.realpathSync(repo), 'extension')} --user-data-dir=${home}/profile --shared-data-dir=${home}/shared-data --extensions-dir=${home}/extensions`, 'the app got the pin, the check\'s extension and its own profile');
    const pids = () => pgrep(path.join(copy, 'Contents/MacOS') + '/');
    assert.strictEqual(pids().length, 1, 'one app');
    dev(homeA, rootA, ['test', 'owner-app2', '--file', file, '--finish', '--evidence', path.join(tmp, 'owner-app2-evidence')], { extra });
    for (let k = 0; k < 50 && pids().length; k++) await delay(100);
    assert.deepStrictEqual(pids(), [], 'the app this check opened is quit');
    assert.ok(!fs.existsSync(path.join(rootA, 'check-owner-app2')), 'the check\'s dev daemon is cleaned up');
  });

  await check('AC-209: tui --dry-run resolves the instance; a stopped instance is refused', () => {
    const t = JSON.parse(dev(homeA, rootA, ['tui', '--name', 'a', '--dry-run']).stdout);
    assert.deepStrictEqual(t.command, [path.join(rootA, 'a/bin/overseer-tui'), '--daemon', path.join(rootA, 'a/bin/overseerd')]);
    assert.strictEqual(t.env.OVERSEER_SOCKET, a.socket);
    dev(homeA, rootA, ['down', '--name', 'b']);
    const r = dev(homeA, rootA, ['tui', '--name', 'b', '--dry-run'], { ok: false });
    assert.strictEqual(r.status, 1); assert.ok(r.stderr.includes('dev-b is not running'), r.stderr);
    assert.strictEqual(dev(homeA, rootA, ['status', '--name', 'b'], { json: true }).running, false);
    assert.ok(!fs.existsSync(b.socket), 'socket removed');
    assert.deepStrictEqual(pgrep(path.join(rootA, 'b') + '/'), [], "nothing runs from b's folder");
    const phone = dev(homeA, rootA, ['phone', '--name', 'b', '--platform', 'android', '--dry-run'], { ok: false });
    assert.strictEqual(phone.status, 1);
    assert.ok(phone.stderr.includes('dev-b is not running'), phone.stderr);
    assert.strictEqual(dev(homeA, rootA, ['status', '--name', 'a'], { json: true }).running, true, 'a is untouched');
  });

  await check('AC-210: a phone platform lock released while another command reads it is free, not stale', async () => {
    // A waiter whose link fails can find the lock already gone by the time it reads the owner.
    // Four commands taking the lock back to back hit that moment within a few dozen rounds.
    const lockRoot = path.join(tmp, 'lock-race');
    const worker = `const { withPhonePlatformLock } = require(${JSON.stringify(DEV)});
(async () => { for (let k = 0; k < 60; k++) await withPhonePlatformLock('ios', async () => {}); })()
  .then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });`;
    const runs = await Promise.all([0, 1, 2, 3].map(() => new Promise(resolve => {
      const c = cp.spawn(process.execPath, ['-e', worker], { env: { ...devEnvironment(homeA, rootA), OVERSEER_DEV_ROOT: lockRoot }, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = ''; c.stderr.on('data', d => { err += d; });
      c.on('exit', code => resolve({ code, err }));
    })));
    assert.deepStrictEqual(runs.filter(r => r.code !== 0).map(r => r.err.trim()), [], 'no command took a released lock for a stale one');
    assert.deepStrictEqual(fs.readdirSync(lockRoot), [], 'no lock or candidate file is left');
    fs.rmSync(lockRoot, { recursive: true, force: true });
  });

  let phoneCommand;
  const phoneLog = path.join(tmp, 'phone-runner.log');
  const phoneCurrent = path.join(tmp, 'phone-runner.current');
  const phoneStopGate = path.join(tmp, 'phone-runner.stop-gate');
  const phoneStopWaiting = path.join(tmp, 'phone-runner.stop-waiting');
  await check('AC-210: simulator ownership transfers, and a stale instance cannot stop the new owner', async () => {
    b = dev(homeA, rootA, ['up', '--name', 'b', '--no-build'], { json: true });
    const stubRepo = path.join(tmp, 'phone-stub');
    const runner = path.join(stubRepo, 'phone/scripts/run-ios.mjs');
    fs.mkdirSync(path.dirname(runner), { recursive: true });
    fs.writeFileSync(runner, `#!/usr/bin/env node
import fs from 'node:fs';
const log = ${JSON.stringify(phoneLog)};
const current = ${JSON.stringify(phoneCurrent)};
const gate = ${JSON.stringify(phoneStopGate)};
const waiting = ${JSON.stringify(phoneStopWaiting)};
if (process.argv.includes('--stop')) {
  if (fs.existsSync(gate) && !fs.existsSync(waiting)) {
    fs.writeFileSync(waiting, String(process.pid));
    while (fs.existsSync(gate)) await new Promise(resolve => setTimeout(resolve, 20));
  }
  try { process.kill(Number(fs.readFileSync(current, 'utf8')), 'SIGTERM'); } catch {}
  fs.appendFileSync(log, 'stop\\n');
  process.exit(0);
}
fs.appendFileSync(log, 'start ' + process.argv.slice(2).join(' ') + '\\n');
fs.writeFileSync(current, String(process.pid));
process.on('SIGTERM', () => {
  fs.appendFileSync(log, 'term\\n');
  try { if (fs.readFileSync(current, 'utf8') === String(process.pid)) fs.rmSync(current); } catch {}
  process.exit(0);
});
setInterval(() => {}, 1000);
`, { mode: 0o755 });
    const metaA = path.join(rootA, 'a/instance.json');
    const metaB = path.join(rootA, 'b/instance.json');
    const originalA = JSON.parse(fs.readFileSync(metaA, 'utf8'));
    const originalB = JSON.parse(fs.readFileSync(metaB, 'utf8'));
    fs.writeFileSync(metaA, JSON.stringify({ ...originalA, repo: stubRepo }, null, 2) + '\n');
    fs.writeFileSync(metaB, JSON.stringify({ ...originalB, repo: stubRepo }, null, 2) + '\n');

    // A dead lock must never be removed by pathname: another waiter could replace it
    // between the read and unlink and leave two owners in the critical section.
    const staleLock = path.join(rootA, '.phone-ios.lock');
    fs.writeFileSync(staleLock, JSON.stringify({ pid: 99999999, token: 'dead-owner' }) + '\n');
    const stale = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'a', '--platform', 'ios'], {
      env: devEnvironment(homeA, rootA), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let staleErr = '';
    stale.stderr.on('data', chunk => { staleErr += chunk; });
    for (let k = 0; k < 40 && stale.exitCode === null; k++) await delay(25);
    const staleRefused = stale.exitCode !== null;
    if (!staleRefused) {
      fs.writeFileSync(metaA, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaA, 'utf8')), repo: originalA.repo }, null, 2) + '\n');
      dev(homeA, rootA, ['down', '--name', 'a']);
      for (let k = 0; k < 100 && stale.exitCode === null; k++) await delay(20);
      a = dev(homeA, rootA, ['up', '--name', 'a', '--no-build'], { json: true });
      fs.writeFileSync(metaA, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaA, 'utf8')), repo: stubRepo }, null, 2) + '\n');
    }
    fs.rmSync(staleLock, { force: true });
    fs.writeFileSync(phoneLog, '');
    fs.rmSync(phoneCurrent, { force: true });
    fs.rmSync(phoneStopWaiting, { force: true });

    const first = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'a', '--platform', 'ios'], {
      env: devEnvironment(homeA, rootA),
      stdio: 'ignore',
    });
    let ownedA;
    for (let k = 0; k < 100; k++) {
      const meta = JSON.parse(fs.readFileSync(metaA, 'utf8'));
      if (meta.phone?.pid && fs.existsSync(phoneLog)) { ownedA = meta.phone; break; }
      await delay(50);
    }
    assert.ok(ownedA, 'dev A owns its running phone command');
    assert.ok(pgrep(runner).includes(ownedA.pid), 'dev A runner is live');

    phoneCommand = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'b', '--platform', 'ios'], {
      env: devEnvironment(homeA, rootA),
      stdio: 'ignore',
    });
    let ownedB;
    for (let k = 0; k < 100; k++) {
      const meta = JSON.parse(fs.readFileSync(metaB, 'utf8'));
      if (meta.phone?.pid) { ownedB = meta.phone; break; }
      await delay(50);
    }
    assert.ok(ownedB, 'dev B owns the transferred phone command');
    for (let k = 0; k < 100 && first.exitCode === null; k++) await delay(20);
    assert.notStrictEqual(first.exitCode, null, 'dev A phone command ended during transfer');
    assert.strictEqual(JSON.parse(fs.readFileSync(metaA, 'utf8')).phone, undefined, 'dev A ownership was cleared');
    assert.ok(pgrep(runner).includes(ownedB.pid), 'dev B runner is live');
    let lines = fs.readFileSync(phoneLog, 'utf8').trim().split('\n');
    assert.ok(lines[0].includes(`--fresh-metro --instance dev-a --host 127.0.0.1 --port ${a.port}`), lines[0]);
    assert.ok(lines[3].includes(`--fresh-metro --instance dev-b --host 127.0.0.1 --port ${b.port}`), lines[3]);
    assert.deepStrictEqual(lines.map(line => line.split(' ')[0]), ['start', 'term', 'stop', 'start']);

    // Put ownership back on A, then hold its global simulator stop halfway through while B
    // tries to take over. A safe down owns the platform lock, so B cannot launch until the
    // stale stop has finished and can never be killed by it.
    fs.writeFileSync(metaA, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaA, 'utf8')), repo: stubRepo }, null, 2) + '\n');
    const backToA = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'a', '--platform', 'ios'], { env: devEnvironment(homeA, rootA), stdio: 'ignore' });
    let ownedAgainA;
    for (let k = 0; k < 100; k++) {
      const meta = JSON.parse(fs.readFileSync(metaA, 'utf8'));
      if (meta.phone?.pid) { ownedAgainA = meta.phone; break; }
      await delay(50);
    }
    assert.ok(ownedAgainA && pgrep(runner).includes(ownedAgainA.pid), 'dev A owns the simulator again');
    for (let k = 0; k < 100 && phoneCommand.exitCode === null; k++) await delay(20);
    assert.notStrictEqual(phoneCommand.exitCode, null, 'the first dev B command ended during transfer back');

    fs.writeFileSync(phoneStopGate, 'hold');
    fs.rmSync(phoneStopWaiting, { force: true });
    const downA = cp.spawn(process.execPath, [DEV, 'down', '--name', 'a'], { env: devEnvironment(homeA, rootA), stdio: 'ignore' });
    for (let k = 0; k < 100 && !fs.existsSync(phoneStopWaiting); k++) await delay(20);
    assert.ok(fs.existsSync(phoneStopWaiting), 'down A reached the platform-wide simulator stop');
    phoneCommand = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'b', '--platform', 'ios'], { env: devEnvironment(homeA, rootA), stdio: 'ignore' });
    await delay(250);
    const startedBeforeStopFinished = Boolean(JSON.parse(fs.readFileSync(metaB, 'utf8')).phone?.pid);
    fs.rmSync(phoneStopGate, { force: true });
    for (let k = 0; k < 100 && downA.exitCode === null; k++) await delay(20);
    assert.notStrictEqual(downA.exitCode, null, 'down A completed');
    let finalB;
    for (let k = 0; k < 100; k++) {
      const meta = JSON.parse(fs.readFileSync(metaB, 'utf8'));
      if (meta.phone?.pid) { finalB = meta.phone; break; }
      await delay(50);
    }
    fs.writeFileSync(metaA, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaA, 'utf8')), repo: originalA.repo }, null, 2) + '\n');
    fs.writeFileSync(metaB, JSON.stringify({ ...JSON.parse(fs.readFileSync(metaB, 'utf8')), repo: originalB.repo }, null, 2) + '\n');
    assert.strictEqual(startedBeforeStopFinished, false, 'B waited for A shutdown to release simulator ownership');
    assert.ok(finalB && pgrep(runner).includes(finalB.pid), 'dev B remains live after concurrent down A');
    assert.ok(staleRefused && staleErr.includes('stale phone ios ownership lock'), `stale lock was not refused: ${staleErr}`);
  });

  await check('AC-210: a phone launch racing its own down cannot outlive the daemon', async () => {
    dev(homeA, rootA, ['down', '--name', 'b']);
    for (let k = 0; k < 100 && phoneCommand.exitCode === null; k++) await delay(20);
    assert.notStrictEqual(phoneCommand.exitCode, null, 'the previous phone command ended');
    b = dev(homeA, rootA, ['up', '--name', 'b', '--no-build'], { json: true });
    const metaB = path.join(rootA, 'b/instance.json');
    const originalB = JSON.parse(fs.readFileSync(metaB, 'utf8'));
    const stubRepo = path.join(tmp, 'phone-stub');
    const runner = path.join(stubRepo, 'phone/scripts/run-ios.mjs');
    fs.writeFileSync(metaB, JSON.stringify({ ...originalB, repo: stubRepo }, null, 2) + '\n');

    const lock = path.join(rootA, '.phone-ios.lock');
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'test-holds-platform' }) + '\n');
    const launch = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'b', '--platform', 'ios'], { env: devEnvironment(homeA, rootA), stdio: 'ignore' });
    await delay(200);
    const shutdown = cp.spawn(process.execPath, [DEV, 'down', '--name', 'b'], { env: devEnvironment(homeA, rootA), stdio: 'ignore' });
    await delay(300);
    fs.rmSync(lock, { force: true });
    for (let k = 0; k < 150 && shutdown.exitCode === null; k++) await delay(20);
    for (let k = 0; k < 150 && launch.exitCode === null; k++) await delay(20);
    const meta = JSON.parse(fs.readFileSync(metaB, 'utf8'));
    assert.notStrictEqual(shutdown.exitCode, null, 'down completed');
    assert.notStrictEqual(launch.exitCode, null, 'the racing launch either refused or was stopped');
    assert.strictEqual(meta.phone, undefined, 'no phone ownership remains after down');
    assert.deepStrictEqual(pgrep(runner), [], 'no simulator runner outlives its daemon');
    fs.writeFileSync(metaB, JSON.stringify({ ...meta, repo: originalB.repo }, null, 2) + '\n');
  });

  await check('AC-210: down removes Metro even while the runner is blocked in a simulator command', async () => {
    b = dev(homeA, rootA, ['up', '--name', 'b', '--no-build'], { json: true });
    const metaB = path.join(rootA, 'b/instance.json');
    const originalB = JSON.parse(fs.readFileSync(metaB, 'utf8'));
    const stubRepo = path.join(tmp, 'blocked-phone-stub');
    const runner = path.join(stubRepo, 'phone/scripts/run-ios.mjs');
    const metroPidFile = path.join(tmp, 'blocked-metro.pid');
    const ready = path.join(tmp, 'blocked-runner.ready');
    fs.mkdirSync(path.dirname(runner), { recursive: true });
    fs.writeFileSync(runner, `#!/usr/bin/env node
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
if (process.argv.includes('--stop')) process.exit(0);
const metro = spawn(process.execPath, ['-e', 'process.on("SIGINT",()=>{});process.on("SIGTERM",()=>{});setInterval(()=>{},1000)'], { stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(metroPidFile)}, String(metro.pid));
fs.writeFileSync(${JSON.stringify(ready)}, 'yes');
spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'ignore' });
`, { mode: 0o755 });
    fs.writeFileSync(metaB, JSON.stringify({ ...originalB, repo: stubRepo }, null, 2) + '\n');
    const command = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'b', '--platform', 'ios'], { env: devEnvironment(homeA, rootA), stdio: 'ignore' });
    for (let k = 0; k < 100 && !fs.existsSync(ready); k++) await delay(20);
    assert.ok(fs.existsSync(ready), 'the runner reached its blocked post-Metro command');
    const metroPid = Number(fs.readFileSync(metroPidFile, 'utf8'));
    const metroAlive = () => { try { process.kill(metroPid, 0); return true; } catch { return false; } };
    dev(homeA, rootA, ['down', '--name', 'b']);
    for (let k = 0; k < 100 && metroAlive(); k++) await delay(20);
    const stopped = !metroAlive();
    if (!stopped) { try { process.kill(metroPid, 'SIGKILL'); } catch {} }
    for (let k = 0; k < 100 && command.exitCode === null; k++) await delay(20);
    const meta = JSON.parse(fs.readFileSync(metaB, 'utf8'));
    fs.writeFileSync(metaB, JSON.stringify({ ...meta, repo: originalB.repo }, null, 2) + '\n');
    assert.ok(stopped, 'the owned Metro child was removed despite the blocked runner');
    assert.notStrictEqual(command.exitCode, null, 'the blocked scripts/dev phone command ended');
  });

  await check('AC-206, AC-210, AC-211: clean --all closes the phone and leaves no process, socket or folder', async () => {
    dev(homeA, rootA, ['clean', '--all']);
    for (let k = 0; k < 100 && phoneCommand.exitCode === null; k++) await delay(20);
    assert.notStrictEqual(phoneCommand.exitCode, null, 'the scripts/dev phone command ended');
    const phoneEvents = fs.readFileSync(phoneLog, 'utf8').trim().split('\n').map(line => line.split(' ')[0]);
    assert.ok(phoneEvents.includes('start') && phoneEvents.includes('term') && phoneEvents.includes('stop'), `phone lifecycle recorded: ${phoneEvents}`);
    assert.ok(!fs.existsSync(rootA), 'dev root removed');
    assert.deepStrictEqual(pgrep(rootA), []);
    for (const p of ['Library/Application Support/Overseer', 'Library/LaunchAgents', 'Library/Application Support/Code', '.vscode', '.overseer-dev']) assert.ok(!fs.existsSync(path.join(homeA, p)), `${p} not created under HOME`);
  });

  // ---------------------------------------------------------------- phase B
  const homeB = path.join(tmp, 'hb'); fs.mkdirSync(homeB);
  const rootB = path.join(tmp, 'rb');
  // Where cargo put it: CARGO_TARGET_DIR when set (as scripts/dev resolves it), else <repo>/target.
  const bin = path.join(process.env.CARGO_TARGET_DIR ? path.resolve(repo, process.env.CARGO_TARGET_DIR) : path.join(repo, 'target'), 'debug/overseerd');
  // Like every test's fixture daemon (daemon/tests/common, test/ui/harness.js), this one reaches
  // no network: every harness overridden (no pinned harness download), no flagship mods and an
  // empty stand-in catalog, so its own background downloads (and their scratch folders under
  // mods/fetch) never change the folder this check compares.
  const quietCatalog = path.join(tmp, 'std-catalog'); fs.mkdirSync(path.join(quietCatalog, 'github'), { recursive: true });
  fs.writeFileSync(path.join(quietCatalog, 'catalog.json'), '[]\n');
  const stdEnv = { ...process.env, HOME: homeB, OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_CODEX_PATH: '/nonexistent/x', OVERSEER_CLAUDE_PATH: '/nonexistent/x', OVERSEER_OPENCODE_PATH: '/nonexistent/x',
    OVERSEER_ANTIGRAVITY_PATH: '/nonexistent/x', OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off', OVERSEER_TEST_GITHUB_BASE: path.join(quietCatalog, 'github'), OVERSEER_TEST_MOD_CATALOG: path.join(quietCatalog, 'catalog.json'), OVERSEER_GATEWAY_MDNS: 'off' };
  for (const k of ['OVERSEER_HOME', 'OVERSEER_SOCKET', 'OVERSEER_INSTANCE']) delete stdEnv[k];
  let std, stdSocket, stdData, before, filesBefore;

  await check('a standard daemon runs under the temporary HOME (the "production" of this test)', async () => {
    stdSocket = cp.execFileSync(bin, ['socket-path'], { env: stdEnv, encoding: 'utf8' }).trim();
    std = cp.spawn(bin, ['serve'], { env: stdEnv, stdio: 'ignore' });
    for (let k = 0; k < 150; k++) { try { await call(stdSocket, 'hello'); break; } catch { await delay(100); } }
    const hello = await call(stdSocket, 'hello');
    stdData = hello.data_dir;
    assert.strictEqual(hello.instance, null);
    if (process.platform === 'darwin') assert.strictEqual(stdData, path.join(homeB, 'Library/Application Support/Overseer'));
    before = await snapshot(stdSocket); filesBefore = listing(stdData);
  });

  await check('AC-207, AC-208: dev daemons beside it, busy, then cleaned, leave the standard daemon as it was', async () => {
    const c = dev(homeB, rootB, ['up', '--name', 'c', '--no-build'], { json: true });
    const d = dev(homeB, rootB, ['up', '--name', 'd', '--no-build'], { json: true });
    for (const [x, name] of [[c, 'c'], [d, 'd']]) {
      assert.notStrictEqual(x.socket, stdSocket); assert.notStrictEqual(x.home, stdData);
      const r = makeRepo(path.join(tmp, `repo-${name}`));
      await call(x.socket, 'task.create', { repo: r, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo busy; sleep 20'], prompt: '', title: `busy ${name}` });
    }
    await delay(800);
    assert.strictEqual(await snapshot(stdSocket), before, 'while dev daemons run');
    dev(homeB, rootB, ['down', '--name', 'd']);
    dev(homeB, rootB, ['clean', '--all']);
    assert.strictEqual(await snapshot(stdSocket), before, 'after they are cleaned');
    const filesAfter = listing(stdData);
    assert.deepStrictEqual({ added: filesAfter.filter(f => !filesBefore.includes(f)), removed: filesBefore.filter(f => !filesAfter.includes(f)) }, { added: [], removed: [] }, "the standard data folder's files");
    for (const trace of [rootB, 'dev-c', 'dev-d']) assert.deepStrictEqual(mentions(stdData, trace), [], `nothing in the standard data folder mentions ${trace}`);
    assert.ok(!fs.existsSync(path.join(homeB, 'Library/LaunchAgents')), 'no launch agent');
    for (const p of ['Library/Application Support/Code', '.vscode']) assert.ok(!fs.existsSync(path.join(homeB, p)), `no ${p}`);
  });

  await check('AC-208: the daemon and TUI never read the dev root', () => {
    const grep = cp.spawnSync('grep', ['-rlE', 'OVERSEER_DEV_ROOT|\\.overseer-dev', path.join(repo, 'daemon/src'), path.join(repo, 'tui/src')], { encoding: 'utf8' });
    assert.strictEqual(grep.stdout.trim(), '', grep.stdout);
  });

  // ---------------------------------------------------------------- cleanup
  try { await call(stdSocket, 'daemon.shutdown'); } catch {}
  for (let k = 0; k < 50 && std && std.exitCode === null; k++) await delay(100);
  try { std?.kill('SIGKILL'); } catch {}
  for (const root of [rootA, rootB]) if (fs.existsSync(root)) dev(root === rootA ? homeA : homeB, root, ['clean', '--all'], { ok: false });
  const left = pgrep(tmp);
  for (const p of left) { try { process.kill(p, 'SIGKILL'); } catch {} }
  await check('AC-211: nothing is left running', () => assert.deepStrictEqual(left, []));
  fs.rmSync(tmp, { recursive: true, force: true });
  const passed = results.filter(r => r.ok).length;
  console.log(`${passed} of ${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
