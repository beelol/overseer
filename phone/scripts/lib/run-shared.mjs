// What the two run scripts share: running commands, generating the native project, Metro.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const phoneRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const METRO_PORT = 8081;
export const BUNDLE_ID = 'com.beelol.overseer.phone';

export class RunError extends Error {}

const enabled = (value) => /^(1|true)$/i.test(value ?? '');

/** Headless/CI native proofs boot the target without changing the owner's Simulator windows. */
export function shouldOpenSimulatorWindow(env = process.env) {
  return !enabled(env.CI) && !enabled(env.EXPO_UNSTABLE_HEADLESS);
}

/** Build flags and an optional complete development-simulator instance pin. */
export function parseArgs(argv) {
  const options = { release: false, bundler: true, freshMetro: false, instancePin: null };
  const pin = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--release') options.release = true;
    else if (arg === '--no-bundler') options.bundler = false;
    else if (arg === '--fresh-metro') options.freshMetro = true;
    else if (['--instance', '--host', '--port', '--fingerprint'].includes(arg)) {
      const field = arg.slice(2);
      if (Object.hasOwn(pin, field)) throw new RunError(`${arg} may be given only once`);
      const value = argv[++index];
      if (value === undefined) throw new RunError(`${arg} needs a value`);
      pin[field] = value;
    } else throw new RunError(`unknown argument: ${arg}`);
  }
  // A release build carries its own JavaScript and never talks to Metro.
  if (options.release) options.bundler = false;
  if (options.release && options.freshMetro)
    throw new RunError('--fresh-metro is only for a development build');
  const fields = Object.keys(pin);
  if (fields.length) {
    if (fields.length !== 4)
      throw new RunError('a development pin needs --instance, --host, --port and --fingerprint');
    if (options.release)
      throw new RunError('a release build cannot carry a development instance pin');
    const port = Number(pin.port);
    if (!/^dev-[a-z0-9][a-z0-9-]{0,31}$/.test(pin.instance ?? ''))
      throw new RunError('--instance must name dev-NAME');
    if (!['127.0.0.1', '10.0.2.2'].includes(pin.host))
      throw new RunError('--host must be the simulator host address');
    if (!Number.isInteger(port) || port < 47900 || port > 65535)
      throw new RunError('--port must be a development gateway port');
    if (!/^[0-9a-fA-F]{16}$/.test(pin.fingerprint ?? ''))
      throw new RunError('--fingerprint must be 16 hexadecimal characters');
    options.instancePin = Object.freeze({
      instance: pin.instance,
      host: pin.host,
      port,
      fingerprint: pin.fingerprint.toLowerCase(),
    });
  }
  return options;
}

export function iosLaunchArguments(instancePin) {
  if (!instancePin) return [];
  return [
    '--overseer-instance',
    instancePin.instance,
    '--overseer-host',
    instancePin.host,
    '--overseer-port',
    String(instancePin.port),
    '--overseer-fingerprint',
    instancePin.fingerprint,
  ];
}

export function androidLaunchArguments(instancePin) {
  if (!instancePin) return [];
  return [
    '--es',
    'overseer.instance',
    instancePin.instance,
    '--es',
    'overseer.host',
    instancePin.host,
    '--ei',
    'overseer.port',
    String(instancePin.port),
    '--es',
    'overseer.fingerprint',
    instancePin.fingerprint,
  ];
}

/** Runs a command with its output shown. Throws when it fails. */
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: phoneRoot, stdio: 'inherit', ...options });
  if (result.error) throw new RunError(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0)
    throw new RunError(`${command} ${args.join(' ')} exited with ${result.status}`);
}

/** Runs a command and returns what it printed. Throws when it fails. */
export function read(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: phoneRoot, encoding: 'utf8', ...options });
  if (result.error) throw new RunError(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0) {
    throw new RunError(
      `${command} ${args.join(' ')} exited with ${result.status}: ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/** Like `read`, for commands that may fail without it mattering. */
export function attempt(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: phoneRoot, encoding: 'utf8', ...options });
  return {
    ok: !result.error && result.status === 0,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

/**
 * Runs a build whose output is too long to read: everything goes to `logFile`, and only the
 * lines that say what failed are shown when it fails.
 */
export function runLogged(command, args, logFile, options = {}) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, 'w');
  let result;
  try {
    result = spawnSync(command, args, { cwd: phoneRoot, stdio: ['ignore', log, log], ...options });
  } finally {
    fs.closeSync(log);
  }
  const shown = path.relative(phoneRoot, logFile);
  if (result.error) throw new RunError(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0) {
    const failures = fs
      .readFileSync(logFile, 'utf8')
      .split('\n')
      .filter((line) => /(^|\s)(error:|FAILED|FAILURE:|\* What went wrong)/.test(line))
      .slice(0, 30);
    console.error(failures.join('\n'));
    throw new RunError(`${command} exited with ${result.status}. The whole output is in ${shown}`);
  }
  console.log(`Build output: ${shown}`);
}

/** Runs `work`, then says how long it took. */
export async function timed(label, work) {
  const started = Date.now();
  const result = await work();
  console.log(`${label}: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return result;
}

/**
 * The native project is generated, not kept (continuous native generation). It is generated
 * when it is missing; after a change to app.config.ts or to a native dependency, generate it
 * again with `npm run prebuild`.
 */
export function ensureNativeProject(platform) {
  if (fs.existsSync(path.join(phoneRoot, platform))) return;
  console.log(`${platform}/ is missing: generating it with expo prebuild`);
  run('npx', ['expo', 'prebuild', '--platform', platform], {
    // CocoaPods reads paths as UTF-8 and fails under a locale without an encoding.
    env: {
      ...process.env,
      EXPO_NO_TELEMETRY: '1',
      CI: '1',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
    },
  });
}

export async function isMetroRunning() {
  try {
    const response = await fetch(`http://127.0.0.1:${METRO_PORT}/status`, {
      signal: AbortSignal.timeout(1000),
    });
    return (await response.text()).includes('packager-status:running');
  } catch {
    return false;
  }
}

const metroSignalState = new WeakMap();

/** Relays runner shutdown to an owned Metro from the instant it is spawned. */
function watchMetroSignals(metro) {
  if (metro === null) return null;
  const present = metroSignalState.get(metro);
  if (present) return present;
  const state = { requested: false, stopping: null };
  const stop = () => {
    state.requested = true;
    if (metro.exitCode === null && state.stopping === null) state.stopping = stopMetro(metro);
  };
  const ended = () => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    metroSignalState.delete(metro);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  metro.once('exit', ended);
  metroSignalState.set(metro, state);
  return state;
}

/**
 * Starts Metro unless it is running already, and resolves once it answers.
 * Returns the child process, or null when Metro was there before.
 */
export async function startMetro({ allowExisting = true, timeoutMs = 60_000 } = {}) {
  if (await isMetroRunning()) {
    if (!allowExisting)
      throw new RunError(
        `Metro is already running on port ${METRO_PORT}; refusing to use JavaScript from another checkout`,
      );
    console.log(`Metro is already running on port ${METRO_PORT}`);
    return null;
  }
  console.log(`Starting Metro on port ${METRO_PORT}`);
  const metro = spawn('npx', ['expo', 'start', '--port', String(METRO_PORT)], {
    cwd: phoneRoot,
    stdio: 'inherit',
    env: { ...process.env, EXPO_NO_TELEMETRY: '1' },
  });
  const signals = watchMetroSignals(metro);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signals.requested) {
      await signals.stopping;
      throw new RunError('Metro startup was interrupted');
    }
    if (metro.exitCode !== null) throw new RunError(`Metro exited with ${metro.exitCode}`);
    if (await isMetroRunning()) return metro;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await stopMetro(metro);
  throw new RunError('Metro did not answer within a minute');
}

/** Stays in the foreground with Metro until it ends or the script is interrupted. */
export function followMetro(metro) {
  if (metro === null) return Promise.resolve();
  console.log('Metro runs in the foreground. Stop it with Ctrl-C.');
  watchMetroSignals(metro);
  return new Promise((resolve) => {
    if (metro.exitCode !== null) resolve();
    else metro.once('exit', resolve);
  });
}

/** Ends only a Metro process this runner started, including after a later launch step fails. */
export async function stopMetro(metro) {
  if (metro === null || metro.exitCode !== null) return;
  const waitForExit = (ms) =>
    new Promise((resolve) => {
      const ended = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        metro.off('exit', ended);
        resolve();
      }, ms);
      metro.once('exit', ended);
    });
  // scripts/dev gives the runner five seconds before forcing it down. Finish our own
  // child fallback comfortably inside that window so Metro cannot be orphaned.
  let exited = waitForExit(2000);
  metro.kill('SIGINT');
  await exited;
  if (metro.exitCode === null) {
    exited = waitForExit(500);
    metro.kill('SIGKILL');
    await exited;
  }
}

/** Runs a script's main function and turns a failure into a message and an exit code. */
export function main(work) {
  work().catch((error) => {
    console.error(error instanceof RunError ? `error: ${error.message}` : error);
    process.exit(1);
  });
}
