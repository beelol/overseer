const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createNativeProofCleanup,
  installSignalCleanup,
  isolatedEnvironment,
  stopOwnedProcessGroups,
} = require('../ui/phone-dev-instance-lifecycle');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

if (process.argv[2] === '--probe') {
  const stateFile = process.argv[3];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-native-cleanup-probe-'));
  const children = [0, 1, 2].map(() => cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']));
  const daemon = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
  const ownedMarker = `${stateFile}.owned-runner`;
  const owned = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ownedMarker], {
    detached: true,
    stdio: 'ignore',
  });
  const marker = `${stateFile}.cleaned`;
  const cleanup = createNativeProofCleanup({
    cleanDev: async () => { daemon.kill('SIGTERM'); fs.writeFileSync(marker, 'dev\n'); },
    children: () => children,
    ownedGroups: () => [{ pid: owned.pid, processGroup: owned.pid, runner: ownedMarker }],
    note: message => fs.appendFileSync(marker, `${message}\n`),
    simulator: () => 'disposable-udid',
    deleteSimulator: async udid => fs.appendFileSync(marker, `simulator ${udid}\n`),
    generatedPaths: [path.join(root, 'generated')],
    writeLog: async () => fs.appendFileSync(marker, 'log\n'),
    temp: root,
  });
  fs.mkdirSync(path.join(root, 'generated'));
  installSignalCleanup(cleanup);
  fs.writeFileSync(stateFile, JSON.stringify({ root, pids: [...children, daemon, owned].map(child => child.pid) }));
  setInterval(() => {}, 1000);
} else {
  (async () => {
    const home = '/tmp/isolated-system-home';
    const env = isolatedEnvironment({
      HOME: '/Users/owner',
      CODEX_HOME: '/Users/owner/.codex',
      CLAUDE_CONFIG_DIR: '/Users/owner/.claude',
      XDG_CONFIG_HOME: '/Users/owner/.config',
      OPENAI_API_KEY: 'secret',
      ANTHROPIC_API_KEY: 'secret',
      GOOGLE_APPLICATION_CREDENTIALS: '/Users/owner/google.json',
      SSH_AUTH_SOCK: '/private/tmp/owner-agent.sock',
      PROJECT_API_KEY: 'secret',
      THING_TOKEN: 'secret',
      SERVICE_SECRET: 'secret',
      AWS_SHARED_CREDENTIALS_FILE: '/Users/owner/.aws/credentials',
      AZURE_CONFIG_DIR: '/Users/owner/.azure',
      OVERSEER_HOME: '/Users/owner/.overseer',
      OVERSEERD: '/owner/bin/overseerd',
      PATH: '/usr/bin',
    }, home, { FIXTURE: 'yes' });
    assert.deepStrictEqual(env, {
      PATH: '/usr/bin',
      HOME: home,
      TMPDIR: path.join(home, 'tmp'),
      TMP: path.join(home, 'tmp'),
      TEMP: path.join(home, 'tmp'),
      OVERSEER_TEST_SYSTEM_HOME: home,
      FIXTURE: 'yes',
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-native-cleanup-test-'));
    const stateFile = path.join(dir, 'state.json');
    const probe = cp.spawn(process.execPath, [__filename, '--probe', stateFile], { stdio: 'inherit' });
    for (let i = 0; i < 100 && !fs.existsSync(stateFile); i++) await delay(25);
    assert.ok(fs.existsSync(stateFile), 'the interruption probe started');
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    probe.kill('SIGTERM');
    const result = await new Promise((resolve, reject) => {
      probe.once('error', reject);
      probe.once('exit', (status, signal) => resolve({ status, signal }));
    });
    assert.deepStrictEqual(result, { status: 143, signal: null });
    for (let i = 0; i < 100 && state.pids.some(alive); i++) await delay(25);
    assert.deepStrictEqual(state.pids.filter(alive), [], 'every registered child and dev daemon stopped');
    assert.ok(!fs.existsSync(state.root), 'the owned temporary root was removed');
    assert.match(fs.readFileSync(`${stateFile}.cleaned`, 'utf8'), /^dev\nowned phone process group stopped\nsimulator disposable-udid\nlog\n$/);

    const wrongMarker = `${stateFile}.wrong-runner`;
    const wrong = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', wrongMarker], {
      detached: true,
      stdio: 'ignore',
    });
    await assert.rejects(
      stopOwnedProcessGroups([{ pid: wrong.pid, processGroup: wrong.pid, runner: '/not/the/runner' }]),
      /does not match its recorded runner/,
    );
    assert.ok(alive(wrong.pid), 'a mismatched process group was not killed');
    process.kill(-wrong.pid, 'SIGKILL');
    for (let i = 0; i < 100 && alive(wrong.pid); i++) await delay(25);
    assert.ok(!alive(wrong.pid), 'the mismatched-process safety fixture was cleaned up');

    const { shouldOpenSimulatorWindow } = await import('../../phone/scripts/lib/run-shared.mjs');
    assert.strictEqual(shouldOpenSimulatorWindow({}), true);
    assert.strictEqual(shouldOpenSimulatorWindow({ CI: '1' }), false);
    assert.strictEqual(shouldOpenSimulatorWindow({ CI: 'true' }), false);
    assert.strictEqual(shouldOpenSimulatorWindow({ EXPO_UNSTABLE_HEADLESS: '1' }), false);
    assert.strictEqual(shouldOpenSimulatorWindow({ EXPO_UNSTABLE_HEADLESS: 'true' }), false);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log('phone dev-instance lifecycle tests passed');
  })().catch(error => {
    console.error(error.stack || error.message);
    process.exit(1);
  });
}
