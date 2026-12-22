// The review can request one test run. Only the host picks the directory and arguments.
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { stripVTControlCharacters } = require('node:util');

async function manifest(root, name) {
  const file = path.join(root, name);
  const stat = await fs.lstat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 512 * 1024) return;
  return fs.readFile(file, 'utf8');
}

async function testPlan(root) {
  const npm = await manifest(root, 'package.json');
  if (npm) {
    const script = JSON.parse(npm).scripts?.test;
    if (typeof script === 'string' && script.trim()) {
      return { command: 'npm', args: ['--offline', '--ignore-scripts', 'test'], script, manifest: npm };
    }
  }
  const cargo = await manifest(root, 'Cargo.toml');
  if (cargo) return { command: 'cargo', args: ['test', '--offline', '--locked', '--jobs', '2'], manifest: cargo };
}

// The app opens terminal tasks over the review, even with reveal disabled.
function runTests(root, plan, signal) {
  const allowed = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'CARGO_HOME', 'RUSTUP_HOME'];
  const env = { CI: '1', NO_COLOR: '1', npm_config_update_notifier: 'false' };
  for (const key of allowed) if (process.env[key]) env[key] = process.env[key];

  return new Promise((resolve, reject) => {
    const child = spawn(plan.command, plan.args, { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '', stopped, force;
    const collect = text => { tail = (tail + text).slice(-8192); };
    child.stdout.setEncoding('utf8').on('data', collect);
    child.stderr.setEncoding('utf8').on('data', collect);
    const kill = how => {
      if (!child.pid) return;
      try { process.kill(-child.pid, how); } catch { child.kill(how); }
    };
    const stop = () => {
      if (stopped) return;
      stopped = signal.aborted ? 'Tests stopped.' : 'Tests stopped after 10 minutes.';
      kill('SIGTERM');
      force = setTimeout(() => kill('SIGKILL'), 2000);
    };
    const timeout = setTimeout(stop, 600000);
    signal.addEventListener('abort', stop, { once: true });
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timeout);
      clearTimeout(force);
      signal.removeEventListener('abort', stop);
      resolve({ code, stopped, output: stripVTControlCharacters(tail).trim() });
    });
  });
}

class ProjectTests {
  constructor(api, session, run = runTests) {
    this.run = run;
    this.api = api;
    this.session = session;
  }

  current(version, runId) {
    const { display, overseer } = this.session;
    if (this.closed || this.session.disposed || !this.api.workspace.isTrusted || !runId || overseer?.runId !== runId) return false;
    if (overseer.scope && overseer.scope !== 'all') return false;
    if (!display || display.version !== version || display.error || display.checking || display.warning) return false;
    return display.entries.every(entry => !entry.pending && !entry.unsaved);
  }

  // A hidden Agent can lose its webview while its approved test keeps running.
  restore(send) {
    if (this.closed || this.session.disposed || !this.api.workspace.isTrusted) return;
    if (this.latest && this.latest.runId === this.session.overseer?.runId) send(this.latest);
  }

  async request(version, send) {
    if (this.closed || this.busy) return;
    this.busy = true;
    const runId = this.session.overseer?.runId;
    const update = (state, text, exitCode, output) => {
      if (this.closed) return;
      this.latest = { type: 'projectTests', runId, version, state, text, exitCode, output };
      if (this.session.overseer?.runId === runId) send(this.latest);
    };
    try {
      if (!this.current(version, runId)) return update('blocked', 'Use a trusted workspace. Show all changes, save edits and refresh Diffs before testing.');
      const root = this.session.repo.rootUri.fsPath;
      const plan = await testPlan(root);
      if (!plan) return update('blocked', 'No npm test script or Cargo project was found in this folder.');
      if (!this.current(version, runId)) return update('blocked', 'Refresh Diffs and review the current changes.');
      const command = [plan.command, ...plan.args].join(' ');
      const script = plan.script ? '\nThe test script runs ' + JSON.stringify(plan.script) : '';
      const detail = command + script + '\nIn ' + root +
        '\n\nProject code runs as you and can access files, credentials and the network. Only run code you trust.';
      update('asking', 'Waiting for your approval.');
      const answer = await this.api.window.showWarningMessage('Run project tests once?', { modal: true, detail }, 'Run once');
      if (answer !== 'Run once' || this.closed) return update('cancelled', 'Tests were not started.');

      this.session.invalidate(true);
      await this.session.ready();
      const latest = await testPlan(root);
      if (!this.current(version, runId) || this.session.repo.rootUri.fsPath !== root || latest?.command !== plan.command || latest.manifest !== plan.manifest) {
        return update('blocked', 'The files or test command changed. Review them before running tests.');
      }

      this.controller = new AbortController();
      update('running', 'Running ' + command);
      const { code, stopped, output } = await this.run(root, plan, this.controller.signal);
      if (this.closed) return;
      this.session.invalidate(true);
      await this.session.ready();
      if (!this.current(version, runId)) return update('stale', 'Files changed. Run tests again for the current changes.');
      if (stopped || !Number.isInteger(code)) return update('cancelled', stopped || 'The tests ended without an exit code.');
      update(code === 0 ? 'passed' : 'failed', command + ' · exit ' + code, code, output);
    } catch {
      update('blocked', 'The tests could not run. Check the project files and test tools.');
    } finally {
      this.busy = false;
      this.controller = undefined;
    }
  }

  stop() {
    this.controller?.abort();
  }

  dispose() {
    this.closed = true;
    this.stop();
  }
}
module.exports = { ProjectTests };
