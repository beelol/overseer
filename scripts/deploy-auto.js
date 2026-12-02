'use strict';
// One finite check. Scheduling and native notification delivery use this same
// controller; importing it never installs a job or starts a deployment.
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto'), os = require('os');
const { acquire } = require('./deploy-lock');
const { fetchMain, verifyMain, githubRepository, CONTEXT } = require('./deploy-verify');
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const inside = (parent, child) => child.startsWith(parent + path.sep);
function configuration(config) {
  if (!config || ![config.home, config.stateDir, config.repo, config.deployScript].every(value => typeof value === 'string' && path.isAbsolute(value))) throw Error('invalid private updater configuration');
  const home = fs.realpathSync(config.home);
  if (!inside(path.resolve(config.home), path.resolve(config.stateDir))) throw Error('updater state must be private to its home');
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  const stateDir = fs.realpathSync(config.stateDir), repo = fs.realpathSync(config.repo), deployScript = fs.realpathSync(config.deployScript);
  if (!inside(home, stateDir) || !inside(stateDir, repo) || !inside(stateDir, deployScript)) throw Error('updater must use a private repository and installed controller');
  const args = config.targetArgs || [], seen = new Set();
  if (!Array.isArray(args)) throw Error('invalid deployment target arguments');
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (seen.has(flag)) throw Error('duplicate deployment target argument');
    seen.add(flag);
    if (!['--skip-notifier-registration', '--skip-menubar'].includes(flag)) throw Error('invalid deployment target argument');
  }
  if (config.deployTimeoutMs !== undefined && (!Number.isSafeInteger(config.deployTimeoutMs) || config.deployTimeoutMs < 100 || config.deployTimeoutMs > 600000)) throw Error('invalid deployment deadline');
  return { ...config, home, stateDir, repo, deployScript };
}
function readState(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw Error('invalid updater state size');
    const state = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (state.schema !== 1 || !Array.isArray(state.notices) || !state.notified || typeof state.notified !== 'object' || Array.isArray(state.notified) || !state.failed || typeof state.failed !== 'object' || Array.isArray(state.failed)) throw Error('invalid updater state schema');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { schema: 1, notices: [], notified: {}, failed: {} };
    throw Error('could not read updater state: ' + error.message);
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function save(file, state) {
  const temp = file + '.' + crypto.randomBytes(8).toString('hex');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(state, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(temp, file); } finally { try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}
function git(config, args) {
  return cp.execFileSync(config.git || 'git', args, { cwd: config.repo, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function environment(config) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OVERSEER_') && key !== 'OVERSEERD'));
  const directories = [config.gh, config.git].filter(value => value && path.isAbsolute(value)).map(value => path.dirname(value));
  Object.assign(env, { HOME: config.home, PATH: [...directories, process.env.PATH].join(path.delimiter) });
  if (fs.realpathSync(os.homedir()) !== config.home) {
    env.XDG_DATA_HOME = path.join(config.home, '.local/share');
    env.XDG_CONFIG_HOME = path.join(config.home, '.config');
    env.XDG_CACHE_HOME = path.join(config.home, '.cache');
  }
  return env;
}
function status(config) {
  const raw = cp.execFileSync(process.execPath, [config.deployScript, '--status', '--json', ...(config.targetArgs || [])], { env: environment(config), encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const result = JSON.parse(raw);
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('invalid production deployment status');
  return result;
}
function running(value, commit) {
  const actual = value.running?.build, installed = /build ([a-f0-9]{12,40})/.exec(value.installed || '')?.[1];
  return sha(commit) && value.deployed?.commit === commit && Number.isSafeInteger(value.running?.pid) && value.running.pid > 0 && typeof actual === 'string' && actual.length >= 12 && commit.startsWith(actual) && installed && commit.startsWith(installed);
}
function qualifiedReceipt(receipt, commit) {
  return receipt?.commit === commit && receipt?.context === CONTEXT && receipt?.state === 'success' && Number.isSafeInteger(receipt?.status_id) && receipt.status_id > 0;
}
function sourceEquivalent(config, previous, candidate) {
  if (!sha(previous)) return false;
  try {
    return git(config, ['diff', '--name-only', '--no-renames', previous, candidate, '--']).split('\n').filter(Boolean).every(file => ['README.md', 'AGENTS.md', 'CLAUDE.md'].includes(file) || file.startsWith('test/') || (file.startsWith('docs/') && !file.startsWith('docs/design/')));
  } catch { return false; }
}
function notice(state, kind, commit, detail) {
  const key = kind + ':' + commit;
  if (!state.notified[key]) { state.notified[key] = true; state.notices.push({ key, kind, commit, detail, created_at: new Date().toISOString() }); }
}
function execute(config, args) {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, [config.deployScript, ...args, ...(config.targetArgs || [])], { env: environment(config), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', reason;
    const kill = signal => { try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
    let hardStop;
    const stop = why => { if (reason) return; reason = why; kill('SIGTERM'); hardStop = setTimeout(() => kill('SIGKILL'), 1000); };
    const interrupted = () => stop('deployment_interrupted');
    process.once('SIGTERM', interrupted); process.once('SIGINT', interrupted);
    const timer = setTimeout(() => stop('deployment_timeout'), config.deployTimeoutMs || 600000);
    child.stdout.on('data', data => { stdout += data; if (stdout.length > 1024 * 1024) { stdout = stdout.slice(0, 1024 * 1024); stop('deployment_output_oversized'); } });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-65536); });
    const cleanup = () => { clearTimeout(timer); clearTimeout(hardStop); process.removeListener('SIGTERM', interrupted); process.removeListener('SIGINT', interrupted); };
    child.once('error', error => { cleanup(); reject(error); });
    const groupAlive = () => {
      if (!Number.isInteger(child.pid) || child.pid < 2) return false;
      try { process.kill(-child.pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; }
    };
    child.once('close', async code => {
      try {
        // Leader exit does not imply its descendants stopped. Keep escalation
        // armed until the entire owned group is gone, including ignored stdio.
        if (groupAlive()) {
          if (!reason) stop('deployment_descendants_running');
          const until = Date.now() + 2100;
          while (Date.now() < until) {
            try {
              if (!groupAlive()) break;
            } catch (error) {
              // A probe can race with process-group teardown. Require a
              // definitive answer before accepting cleanup.
              if (error.code !== 'EPERM') throw error;
            }
            await new Promise(done => setTimeout(done, 20));
          }
          if (groupAlive()) { kill('SIGKILL'); reason = 'deployment_cleanup_incomplete'; }
        }
        cleanup(); resolve({ code, stdout, stderr, reason });
      } catch (error) { cleanup(); reject(error); }
    });
  });
}
async function cycle(input) {
  const config = configuration(input), stateFile = path.join(config.stateDir, 'state.json');
  const release = acquire(path.join(config.stateDir, 'poll.lock'));
  if (!release) return { status: 'busy' };
  try {
    const state = readState(stateFile);
    const finish = (status, detail = {}) => {
      const result = { status, ...detail, checked_at: new Date().toISOString() };
      state.last_result = result; save(stateFile, state); return result;
    };
    const common = fs.realpathSync(path.resolve(config.repo, git(config, ['rev-parse', '--git-common-dir'])));
    if (common !== config.stateDir && !inside(config.stateDir, common)) throw Error('updater requires private Git storage');
    let repository;
    try { repository = githubRepository(config.repo, config.git); } catch {}
    if (repository !== config.githubRepo) throw Error('private updater repository identity changed');
    fetchMain(config.repo, config.git);
    const commit = git(config, ['rev-parse', '--verify', 'refs/remotes/origin/main']);
    if (!sha(commit)) throw Error('invalid private updater main commit');
    if (state.rollback_hold === commit && state.rollback_override !== commit) return finish('held', { commit });
    let verification;
    try { verification = verifyMain({ repo: config.repo, commit, githubRepo: config.githubRepo, git: config.git, gh: config.gh }); }
    catch (error) {
      if (error.code === 'main_changed') return finish('deferred', { commit, reason: error.code });
      // A commit nobody has verified yet is the normal waiting state, not a failed update: most pushes
      // to main never get a full-gate status, so noticing them told the owner every few minutes that
      // an update "needs attention" when nothing was wrong. Only a real verification problem notifies.
      if (error.code !== 'verification_missing') notice(state, 'failed', commit, error.code || 'verification_unavailable');
      return finish('unverified', { commit, reason: error.code || 'verification_unavailable' });
    }
    state.verification = verification;
    const before = status(config), reverted = before.deployed?.rollback_of;
    if (typeof reverted === 'string' && reverted.length >= 12 && commit.startsWith(reverted) && before.deployed.commit !== commit && state.rollback_override !== commit) {
      state.rollback_hold = commit; return finish('held', { commit });
    }
    if (running(before, commit)) {
      if (state.attempt?.commit === commit && qualifiedReceipt(before.deployed?.verification, commit)) {
        notice(state, 'updated', commit, { build: before.deployed.build, recovered: true }); state.attempt = null;
        return finish('deployed', { commit, recovered: true });
      }
      state.attempt = null;
      return finish('current', { commit, verified_deployment: qualifiedReceipt(before.deployed?.verification, commit) });
    }
    if (running(before, before.deployed?.commit) && sourceEquivalent(config, before.deployed.commit, commit)) {
      state.acknowledged_commit = commit;
      return finish('source_equivalent', { commit, deployed_commit: before.deployed.commit });
    }
    const pending = state.attempt;
    if (pending?.commit === commit && (!Number.isSafeInteger(pending.status_id) || pending.status_id >= verification.status_id)) {
      notice(state, 'uncertain', commit, 'previous_attempt_unsettled');
      return finish('uncertain', { commit, reason: 'previous_attempt_unsettled' });
    }
    const failed = state.failed[commit];
    if (failed && (!Number.isSafeInteger(failed.status_id) || failed.status_id >= verification.status_id)) return finish('failed', { commit, reason: 'attempt_already_failed' });
    const priorAttempt = state.attempt;
    state.attempt = { commit, status_id: verification.status_id, started_at: new Date().toISOString() }; save(stateFile, state);
    const result = await execute(config, ['--repo', config.repo, '--ref', commit, '--verified-main', commit, '--yes', '--no-wait', '--json']);
    if (result.code === 3 || result.code === 4) { state.attempt = priorAttempt || null; return finish('deferred', { commit, reason: result.code === 3 ? 'production_busy' : 'deployment_busy' }); }
    let errorCode;
    for (const line of result.stderr.split('\n')) { try { errorCode = JSON.parse(line).error?.code || errorCode; } catch {} }
    if (['main_changed', 'production_state_unavailable', 'production_busy', 'deployment_in_progress'].includes(errorCode)) { state.attempt = null; return finish('deferred', { commit, reason: errorCode }); }
    let after;
    if (result.code === 0) after = status(config);
    const receipt = after?.deployed?.verification;
    if (result.code !== 0 || !running(after || {}, commit) || !qualifiedReceipt(receipt, commit)) {
      const reason = result.reason || errorCode || 'deployment_failed';
      state.failed[commit] = { status_id: verification.status_id, reason }; state.attempt = null;
      notice(state, 'failed', commit, reason); return finish('failed', { commit, reason });
    }
    state.attempt = null; state.rollback_hold = null; state.rollback_override = null;
    notice(state, 'updated', commit, { build: after.deployed.build, previous_build: before.deployed?.build || null });
    return finish('deployed', { commit });
  } finally { release(); }
}
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== '--config' || args[2] !== '--once') { console.error('usage: deploy-auto.js --config FILE --once'); process.exitCode = 2; }
  else {
    Promise.resolve().then(() => cycle(JSON.parse(fs.readFileSync(args[1], 'utf8')))).then(result => console.log(JSON.stringify(result))).catch(error => { console.error(error.message); process.exitCode = 1; });
  }
}
module.exports = { cycle, configuration, readState, save, environment, execute };
