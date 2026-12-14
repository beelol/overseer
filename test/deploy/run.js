#!/usr/bin/env node
// AC-214: scripts/deploy onto a temporary production (HOME temporary; VS Code itself is never run;
// the notifier is not registered with macOS). Two commits, A and B, of this
// repository are built by the deploy itself in its own clone:
//   1. deploy A: installed, the daemon started, build A running and recorded;
//   2. deploy B with a run active and --no-wait: stops, says so, changes nothing;
//   3. deploy B while a run is active: waits without restarting; once the run ends it installs B
//      and restarts the daemon once;
//   4. roll back to A: data (tasks, runs, profiles) and logins intact; --status shows it.
// The owner's own daemon, VS Code and data are never involved. Run: node test/deploy/run.js
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const cp = require('child_process');

const autoMode = process.env.OVERSEER_DEPLOY_AUTO_TEST === '1';
const repo = path.resolve(__dirname, '../..');
require('../../scripts/git-fallback').ensureGit('deploy'); // AC-159
const DEPLOY = path.join(repo, 'scripts/deploy');
const realHome = require('os').homedir();
const tmp = fs.realpathSync(fs.mkdtempSync('/tmp/ovs-dpl-'));
require('../processes').markFolder(tmp); // scripts/test-all's check for leftovers
const home = path.join(tmp, 'home');
const cache = path.join(repo, 'target/deploy-test-cache'); // kept between runs: later builds are incremental
const results = [];
const delay = ms => new Promise(r => setTimeout(r, ms));

async function check(name, fn) {
  const t0 = Date.now();
  try { await fn(); results.push(true); console.log(`ok   ${name} (${Math.round((Date.now() - t0) / 1000)}s)`); } catch (e) { results.push(false); console.log(`FAIL ${name}\n     ${(e.stack || e.message).split('\n').slice(0, 8).join('\n     ')}`); }
}

const env = (() => {
  const e = { ...process.env, HOME: home, OVERSEER_DEPLOY_CACHE: cache, CARGO_HOME: process.env.CARGO_HOME || path.join(realHome, '.cargo'), RUSTUP_HOME: process.env.RUSTUP_HOME || path.join(realHome, '.rustup'), npm_config_cache: process.env.npm_config_cache || path.join(realHome, '.npm') };
  // A and B are real release builds in the same disposable build checkout.
  // Reuse unchanged code generation when only the revision stamp changes.
  // whisper.cpp's CMake compiles through sccache when it is installed, and sccache refuses every
  // compile while CARGO_INCREMENTAL is set unless told to cache only the non-incremental parts.
  if (!autoMode && process.env.OVERSEER_TEST_DEPLOY_INCREMENTAL === '1') { e.CARGO_INCREMENTAL = '1'; e.SCCACHE_ALLOW_INCREMENTAL = '1'; }
  for (const k of Object.keys(e)) if (k.startsWith('OVERSEER_') && k !== 'OVERSEER_DEPLOY_CACHE' && k !== 'OVERSEER_CODE') delete e[k];
  if (!autoMode) e.OVERSEER_TEST_DEPLOY_BUILD_CACHE = '1';
  e.OVERSEER_CODE = '/nonexistent/vscode-is-retired'; // deploy never runs VS Code (retired); a stand-in path that cannot start it
  return e;
})();
// --skip-menubar: the menu-bar item is copied but never registered as a login item or started (AC-262).
const target = ['--skip-notifier-registration', '--skip-menubar'];
function deploy(args) { return cp.spawnSync(process.execPath, [DEPLOY, ...args, ...target], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000 }); }
function buildReceipts(stderr) {
  for (const record of require('../../scripts/deploy-build-cache').receiptLines(stderr)) console.log('deploy build receipt ' + JSON.stringify(record));
}
const ok = r => { buildReceipts(r.stderr); if (r.status !== 0) throw new Error(`scripts/deploy exited ${r.status} (${r.signal || 'no signal'}, ${r.error?.code || 'no spawn error'}):\n${r.stdout}\n${r.stderr.split('\n').slice(-25).join('\n')}`); return r; };

function call(socket, method, params = {}) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socket); let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => s.write(JSON.stringify({ id: 1, method, params }) + '\n'));
    s.on('data', d => { buf += d; const k = buf.indexOf('\n'); if (k < 0) return; s.destroy(); const m = JSON.parse(buf.slice(0, k)); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    s.on('error', reject);
  });
}
const git = (cwd, ...a) => cp.execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// Production runs from its own home (scripts/deploy), not from the VS Code extension's bin/.
const daemonBin = () => path.join(home, 'Library/Application Support/Overseer/bin', `overseerd-${process.platform}-${process.arch}`);
const installedBuild = () => (cp.execFileSync(daemonBin(), ['version'], { encoding: 'utf8' }).match(/build ([^)\s]+)/) || [])[1];
const history = () => JSON.parse(fs.readFileSync(path.join(home, 'Library/Application Support/Overseer/deploys/history.json'), 'utf8'));

(async () => {
  fs.mkdirSync(home, { recursive: true });
  if (autoMode) { const fixtureCache = path.join(home, 'Library/Caches/overseer-deploy'); fs.mkdirSync(path.dirname(fixtureCache), { recursive: true }); fs.mkdirSync(cache, { recursive: true }); fs.symlinkSync(cache, fixtureCache); }
  // Two commits: A (this repository's HEAD) and B (A plus one change), in a source repository of their own.
  const src = path.join(tmp, 'src');
  fs.mkdirSync(src);
  git(src, 'init', '-q', '-b', 'main');
  const sourceRevision = git(repo, 'rev-parse', 'HEAD');
  // A is the exact release tree and B is its fixture child. Neither install
  // nor rollback needs the unrelated history preceding A.
  git(src, 'fetch', '-q', '--depth=1', '--no-tags', repo, sourceRevision);
  git(src, 'checkout', '-q', '-b', 'main-a', 'FETCH_HEAD');
  git(src, 'config', 'user.name', 'Deploy Test'); git(src, 'config', 'user.email', 'deploy-test@example.invalid'); git(src, 'config', 'commit.gpgsign', 'false');
  const revisionA = git(src, 'rev-parse', 'HEAD');
  assert.equal(revisionA, sourceRevision, 'deploy fixture must start from the exact source revision');
  const A = git(src, 'rev-parse', '--short=12', revisionA);
  fs.appendFileSync(path.join(src, autoMode ? 'extension/package.json' : 'README.md'), autoMode ? '\n' : '\n<!-- deploy test: commit B -->\n');
  // The synthetic B is stable for the same A and mode, so its build stamp
  // can be reused when preparing another run of this exact revision.
  const fixtureDate = git(src, 'show', '-s', '--format=%cI', 'HEAD');
  cp.execFileSync('git', ['commit', '-q', '-am', 'deploy test: commit B'], {
    cwd: src,
    env: { ...process.env, GIT_AUTHOR_DATE: fixtureDate, GIT_COMMITTER_DATE: fixtureDate },
  });
  const B = git(src, 'rev-parse', '--short=12', 'HEAD');
  let autoConfig, setVerification, autoStateFile, actionToken, autoCycle, startNative, nativeOptions;
  if (autoMode) {
    const stateDir = path.join(home, 'Library/Application Support/Overseer/deploys/auto'), privateRepo = path.join(stateDir, 'repository'), runner = path.join(stateDir, 'runner', 'a'.repeat(64));
    fs.mkdirSync(runner, { recursive: true });
    for (const name of fs.readdirSync(path.join(repo, 'scripts')).filter(name => name === 'deploy' || name.startsWith('deploy-'))) fs.copyFileSync(path.join(repo, 'scripts', name), path.join(runner, name));
    const remote = path.join(tmp, 'remote.git');
    git(src, 'init', '-q', '--bare', '-b', 'main', remote);
    // This disposable remote must accept the boundary of the shallow fixture.
    git(remote, 'config', 'receive.shallowUpdate', 'true');
    git(src, 'push', '-q', remote, 'HEAD:main');
    git(src, 'clone', '-q', remote, privateRepo); git(privateRepo, 'remote', 'set-url', 'origin', 'https://github.com/fixture/overseer.git'); git(privateRepo, 'config', `url.${remote}.insteadOf`, 'https://github.com/fixture/overseer.git');
    const statusFile = path.join(stateDir, 'verification.json'), gh = path.join(stateDir, 'gh');
    fs.writeFileSync(gh, '#!' + process.execPath + '\nprocess.stdout.write(require("fs").readFileSync(' + JSON.stringify(statusFile) + '));', { mode: 0o700 });
    const commit = git(src, 'rev-parse', 'HEAD'); setVerification = state => fs.writeFileSync(statusFile, JSON.stringify({ sha: commit, statuses: [{ id: 1, state, context: 'overseer/local-verification' }] })); setVerification('success');
    autoConfig = { schema: 1, home, stateDir, repo: privateRepo, deployScript: path.join(runner, 'deploy'), githubRepo: 'fixture/overseer', node: process.execPath, git: cp.execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), gh, targetArgs: target, environment: env };
    // Environment is captured by the installed job; direct API calls below use
    // the same explicit fixture build/cache/runtime environment too.
    fs.writeFileSync(path.join(stateDir, 'config.json'), JSON.stringify(autoConfig));
    autoCycle = () => new Promise((resolve, reject) => cp.execFile(process.execPath, [path.join(repo, 'scripts/deploy-auto.js'), '--config', path.join(stateDir, 'config.json'), '--once'], { env, maxBuffer: 1024 * 1024, timeout: 600000 }, (error, out, err) => { if (error) reject(Error(err || error.message)); else { try { resolve(JSON.parse(out)); } catch (e) { reject(e); } } }));
    autoStateFile = path.join(stateDir, 'state.json');
    if (process.platform === 'darwin') {
      const label = 'dev.overseer.autodeploy.test-' + crypto.randomBytes(8).toString('hex'), nativeTarget = `gui/${process.getuid()}/${label}`;
      const executable = (name, body) => { const file = path.join(stateDir, name); fs.writeFileSync(file, '#!' + process.execPath + '\n' + body, { mode: 0o700 }); return file; };
      const launchctl = executable('fixture-launchctl', `const fs=require('fs'),cp=require('child_process');let args=process.argv.slice(2).map(a=>a.replaceAll('dev.overseer.autodeploy',${JSON.stringify(label)}));if(args[0]==='bootstrap'){const file=${JSON.stringify(path.join(tmp,'scheduled.plist'))};fs.writeFileSync(file,fs.readFileSync(process.argv.at(-1),'utf8').replaceAll('dev.overseer.autodeploy',${JSON.stringify(label)}));args[args.length-1]=file;}const r=cp.spawnSync('/bin/launchctl',args,{stdio:'inherit',timeout:10000});process.exit(r.status??1);`);
      const realCargo = cp.execFileSync('which', ['cargo'], { encoding: 'utf8' }).trim();
      // Never register/post an owner-visible native notice in this test, and never run VS Code.
      const cargo = executable('cargo', `const r=require('child_process').spawnSync(${JSON.stringify(realCargo)},process.argv.slice(2),{stdio:'inherit',env:{...process.env,CARGO_PROFILE_RELEASE_OPT_LEVEL:'0',CARGO_PROFILE_RELEASE_LTO:'false',CARGO_PROFILE_RELEASE_CODEGEN_UNITS:'256'}});process.exit(r.status??1);`);
      const logFile = path.join(stateDir, 'checks.jsonl');
      const checks = () => { try { return fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse); } catch { return []; } };
      const waitCheck = async count => { const until = Date.now() + 180000; while (Date.now() < until) { const list = checks(); const printed = cp.spawnSync('/bin/launchctl', ['print', nativeTarget], { encoding: 'utf8', timeout: 10000 }); if (list.length > count && printed.status === 0 && !/\bpid\s*=\s*[1-9]\d*/.test(printed.stdout || '')) return list.at(-1); await delay(500); } throw Error('private scheduled check timed out'); };
      startNative = async () => {
        setVerification('failure');
        nativeOptions = { home, repo: privateRepo, launchctl, tools: { node: process.execPath, git: autoConfig.git, gh, cargo } };
        const job = require('../../scripts/deploy-auto-job').install(nativeOptions);
        autoConfig = JSON.parse(fs.readFileSync(job.config)); autoConfig.targetArgs = target; fs.writeFileSync(job.config, JSON.stringify(autoConfig));
        assert.strictEqual((await waitCheck(0)).status, 'unverified'); setVerification('success');
        autoCycle = async () => { const count = checks().length; await new Promise((resolve, reject) => cp.execFile('/bin/launchctl', ['kickstart', nativeTarget], { timeout: 30000 }, error => error ? reject(error) : resolve())); return waitCheck(count); };
      };
      process.once('exit', () => { cp.spawnSync('/bin/launchctl', ['bootout', nativeTarget], { stdio: 'ignore', timeout: 10000 }); });
    }

  }
  // Logins the deploy must never touch.
  const logins = [path.join(home, '.codex/auth.json'), path.join(home, '.claude/.credentials.json')];
  for (const f of logins) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ token: crypto.randomBytes(16).toString('hex') })); }
  const loginHashes = logins.map(sha);
  let socket, pidA;

  await check('deploy A: builds it in its own clone, installs it, starts the daemon, records it', async () => {
    const r = JSON.parse(ok(deploy(['--yes', '--json', '--repo', src, '--ref', A, '--no-fetch'])).stdout);
    assert.strictEqual(r.build, A); assert.strictEqual(r.restarted, false);
    if (autoMode) {
      // Exercise the supported manual VSIX entry path, whose artifact has a
      // known build but no source Git commit. The next automatic update must
      // still offer an action that restores this exact previous artifact.
      const kept = path.join(home, 'Library/Application Support/Overseer', history()[0].vsix);
      ok(deploy(['--yes', '--json', '--vsix', kept])); assert.strictEqual(history().at(-1).commit, null);
    }
    socket = cp.execFileSync(daemonBin(), ['socket-path'], { env, encoding: 'utf8' }).trim();
    const hello = await call(socket, 'hello');
    assert.strictEqual(hello.build, A); assert.strictEqual(hello.instance, null);
    pidA = hello.pid;
    assert.strictEqual(installedBuild(), A);
    assert.deepStrictEqual(history().map(h => h.build), autoMode ? [A, A] : [A]);
    const kept = path.join(home, 'Library/Application Support/Overseer', history()[0].vsix);
    assert.ok(fs.existsSync(kept), 'the VSIX is kept');
    if (process.platform === 'darwin') {
      // Production's home: the build's daemon and helpers in a version folder, behind current/.
      const own = path.join(home, 'Library/Application Support/Overseer/bin');
      assert.strictEqual(fs.readlinkSync(path.join(own, 'current')), path.join('versions', history()[0].home_version));
      for (const helper of ['overseer-tui', 'Overseer Notifier.app', 'Overseer Listener.app', 'Overseer Menu.app']) assert.ok(fs.existsSync(path.join(own, helper)), helper);
      // VS Code is retired: nothing is installed into its extensions folder.
      const vscodeExtensions = path.join(home, '.vscode/extensions');
      assert.ok(!fs.existsSync(vscodeExtensions) || !fs.readdirSync(vscodeExtensions).some(n => n.startsWith('beelol.overseer-')), 'nothing was installed into VS Code');
      // AC-262: the menu-bar item beside the data, pointing at the installed daemon; nothing started.
      const menu = path.join(home, 'Library/Application Support/Overseer/menubar');
      assert.ok(fs.existsSync(path.join(menu, 'Overseer Menu.app/Contents/MacOS/overseer-menu')), 'the menu-bar item is copied');
      const cfg = JSON.parse(fs.readFileSync(path.join(menu, 'menubar.json'), 'utf8'));
      assert.strictEqual(cfg.daemon, daemonBin()); assert.strictEqual(cfg.socket, socket);
      assert.strictEqual(cp.spawnSync('pgrep', ['-f', path.join(menu, 'Overseer Menu.app')]).status, 1, 'the test started no menu-bar item');
    }
  });

  const work = path.join(tmp, 'work');
  fs.mkdirSync(work); git(work, 'init', '-q', '-b', 'main'); git(work, 'config', 'user.name', 'T'); git(work, 'config', 'user.email', 't@example.invalid'); git(work, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(work, 'a.txt'), 'a\n'); git(work, 'add', '.'); git(work, 'commit', '-q', '-m', 'base');
  let runId;

  await check('with a run active and --no-wait it stops, says how many, and changes nothing', async () => {
    runId = (await call(socket, 'task.create', { repo: work, harness: 'generic', program: '/bin/sh', args: ['-c', 'sleep 1200'], prompt: '', title: 'long run' })).run.id;
    for (let k = 0; k < 50 && !(await call(socket, 'run.active')).length; k++) await delay(100);
    if (autoMode) {
      if (startNative) await startNative();
      const result = await autoCycle();
      assert.strictEqual(result.status, 'deferred'); assert.strictEqual(result.reason, 'production_busy');
      assert.strictEqual((await call(socket, 'hello')).pid, pidA); assert.strictEqual(installedBuild(), A); assert.strictEqual(history().length, autoMode ? 2 : 1);
      return;
    }
    const r = deploy(['--yes', '--repo', src, '--ref', B, '--no-fetch', '--no-wait']);
    assert.strictEqual(r.status, 3, r.stderr.slice(-800));
    assert.ok(/1 run is active on the installed Overseer; nothing was changed/.test(r.stderr), r.stderr.slice(-400));
    assert.strictEqual((await call(socket, 'hello')).pid, pidA, 'not restarted');
    assert.strictEqual(installedBuild(), A, 'not installed');
    assert.strictEqual(history().length, 1, 'not recorded');
  });

  await check('while a run is active it waits without restarting; when the run ends it installs B and restarts once', async () => {
    if (autoMode) {
      await call(socket, 'run.interrupt', { run_id: runId });
      for (let k = 0; k < 100 && (await call(socket, 'run.active', { for_deploy: true })).length; k++) await delay(50);
      // A red verification refuses B, once, without restarting or building.
      setVerification('failure'); assert.strictEqual((await autoCycle()).status, 'unverified'); assert.strictEqual((await autoCycle()).status, 'unverified');
      assert.strictEqual((await call(socket, 'hello')).pid, pidA); assert.strictEqual(history().length, autoMode ? 2 : 1);
      setVerification('success'); const updated = await autoCycle(); assert.strictEqual(updated.status, 'deployed', JSON.stringify(updated)); assert.strictEqual((await autoCycle()).status, 'current');
      assert.strictEqual((await call(socket, 'hello')).build, B); assert.strictEqual(installedBuild(), B); assert.strictEqual(history().length, autoMode ? 3 : 2);
      if (nativeOptions) {
        const state = JSON.parse(fs.readFileSync(autoStateFile)); assert.deepStrictEqual(state.notices.map(n => n.kind).sort(), ['failed', 'updated']);
        const notice = state.notices.find(n => n.kind === 'updated'); actionToken = notice.action; assert.match(actionToken, /^[a-f0-9]{64}$/); assert.ok(notice.delivery, 'actual scheduled entry attempted the notification boundary');
        return;
      }
      const notices = []; const actions = require('../../scripts/deploy-auto-action');
      await actions.deliver(autoConfig, async (config, notice, token) => { notices.push(notice.kind); if (token) actionToken = token; return { code: 0 }; });
      await actions.deliver(autoConfig, async () => { throw Error('duplicate delivery'); });
      assert.deepStrictEqual(notices.sort(), ['failed', 'updated']); assert.match(actionToken, /^[a-f0-9]{64}$/);
      return;
    }
    const child = cp.spawn(process.execPath, [DEPLOY, '--yes', '--json', '--repo', src, '--ref', B, '--no-fetch', '--wait', '20', '--poll', '1', ...target], { env });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    const exited = new Promise(r => child.on('close', r));
    const pids = new Set();
    const watch = setInterval(() => call(socket, 'hello').then(h => pids.add(h.pid), () => {}), 150);
    for (let k = 0; k < 20 * 60 * 10 && !/waiting for quiet/.test(err); k++) { if (child.exitCode !== null) break; await delay(100); }
    assert.ok(/1 run is active; waiting for quiet/.test(err), err.slice(-600));
    await delay(3000);
    assert.strictEqual((await call(socket, 'hello')).pid, pidA, 'no restart while the run is active');
    assert.strictEqual(installedBuild(), A, 'nothing installed while waiting');
    await call(socket, 'run.interrupt', { run_id: runId });
    const code = await exited;
    buildReceipts(err);
    clearInterval(watch);
    assert.strictEqual(code, 0, err.slice(-800));
    const r = JSON.parse(out);
    assert.strictEqual(r.build, B); assert.strictEqual(r.restarted, true); assert.strictEqual(r.previous_pid, pidA);
    const hello = await call(socket, 'hello');
    assert.strictEqual(hello.build, B);
    pids.add(hello.pid);
    assert.deepStrictEqual([...pids].sort(), [pidA, hello.pid].sort(), 'exactly one restart');
    assert.strictEqual(installedBuild(), B);
    assert.deepStrictEqual(history().map(h => h.build), [A, B]);
  });

  await check('--rollback brings A back; data and logins intact; --status shows it', async () => {
    const snap = async () => { const st = await call(socket, 'state', { include_hidden: true }); return JSON.stringify({ tasks: st.tasks.map(t => [t.id, t.title]), runs: st.runs.map(r => [r.id, r.status, r.exit_reason]), profiles: await call(socket, 'profile.list') }); };
    const data = path.join(home, 'Library/Application Support/Overseer');
    const files = d => fs.readdirSync(d).filter(n => !/-(wal|shm|journal)$/.test(n)).sort();
    const before = await snap(), filesBefore = files(data);
    let r;
    if (autoMode) {
      const result = await require('../../extension/src/update-action').invoke(actionToken, { home }); assert.strictEqual(result.status, 'rolled_back');
      r = history().at(-1); assert.strictEqual(r.commit, null, 'actual manual VSIX target restored'); r.restarted = true;
      const held = await autoCycle(); assert.strictEqual(held.status, 'held');
      assert.strictEqual(JSON.parse(fs.readFileSync(autoStateFile)).rollback_hold, git(src, 'rev-parse', 'HEAD'));
    } else r = JSON.parse(ok(deploy(['--yes', '--json', '--rollback'])).stdout);
    assert.strictEqual(r.build, A); assert.strictEqual(r.rollback_of, B); assert.strictEqual(r.restarted, true);
    assert.strictEqual((await call(socket, 'hello')).build, A);
    assert.strictEqual(installedBuild(), A);
    assert.strictEqual(await snap(), before, 'tasks, runs and profiles unchanged');
    for (const f of filesBefore) assert.ok(fs.existsSync(path.join(data, f)), `${f} kept`);
    assert.deepStrictEqual(logins.map(sha), loginHashes, 'login files byte-identical');
    const st = JSON.parse(ok(deploy(['--status', '--json'])).stdout);
    assert.strictEqual(st.deployed.build, A); assert.strictEqual(st.deployed.rollback_of, B); assert.strictEqual(st.running.build, A); assert.strictEqual(st.deploys, autoMode ? 4 : 3);
  });

  await check('it refuses to run unattended without --yes', () => {
    const kept = path.join(home, 'Library/Application Support/Overseer', history()[0].vsix);
    const r = cp.spawnSync(process.execPath, [DEPLOY, '--vsix', kept, ...target], { env, encoding: 'utf8', input: '' });
    assert.strictEqual(history().length, autoMode ? 4 : 3, 'nothing recorded');
    assert.strictEqual(r.status, 2); assert.ok(/Run it yourself, or pass --yes when the owner asked/.test(r.stderr), r.stderr);
  });

  if (nativeOptions) await check('auto off removes the exact private scheduled job', () => {
    const job = require('../../scripts/deploy-auto-job'); assert.strictEqual(job.remove(nativeOptions).enabled, false); assert.strictEqual(job.status(nativeOptions).enabled, false);
    const printed = cp.spawnSync(nativeOptions.launchctl, ['print', autoConfig.target], { encoding: 'utf8', timeout: 10000 }); assert.notStrictEqual(printed.status, 0, 'private job removed');
  });

  if (autoMode && results.some(ok => !ok)) {
    const diagnostic = { source: git(repo, 'rev-parse', 'HEAD'), temporaryRoot: tmp };
    for (const [key, relative] of Object.entries({ state: 'state.json', checks: 'checks.jsonl', lastError: 'last-error.json' })) {
      try { diagnostic[key] = fs.readFileSync(path.join(home, 'Library/Application Support/Overseer/deploys/auto', relative), 'utf8'); } catch {}
    }
    fs.writeFileSync('/private/tmp/overseer-auto-production-failure.json', JSON.stringify(diagnostic, null, 2));
  }
  // Cleanup: the temporary production daemon and anything else from this test.
  try { await call(socket, 'daemon.stop_all'); } catch {}
  const remaining = () => {
    const result = cp.spawnSync('pgrep', ['-f', tmp], { encoding: 'utf8' });
    if (result.status === 1) return [];
    if (result.status !== 0) throw new Error('Could not verify deployment fixture cleanup: ' + (result.error || result.stderr));
    return result.stdout.trim().split('\n').filter(Boolean).map(Number);
  };
  const deadline = Date.now() + 1500;
  let left = remaining();
  while (left.length && Date.now() < deadline) {
    await delay(50);
    left = remaining();
  }
  for (const p of left) { try { process.kill(p, 'SIGKILL'); } catch {} }
  await check('nothing is left running', () => assert.deepStrictEqual(left, []));
  fs.rmSync(tmp, { recursive: true, force: true });
  const passed = results.filter(Boolean).length;
  console.log(`${passed} of ${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})();
