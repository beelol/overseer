'use strict';
// Node 24.20 on macOS ARM64 can crash in V8 GC during vm/jsdom tests.
// Node 24.22 contains the upstream backport: nodejs/node#65753, fixing #62393.
// Keep the owner runtime unchanged. Pin and verify this test-only runtime.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cp = require('node:child_process'), crypto = require('node:crypto');
const VERSION = '24.22.0';
const ARCHIVE = `node-v${VERSION}-darwin-arm64.tar.gz`;
const ARCHIVE_SHA = '6a9724d9b50a5f22b4816cded441b5a8d9ddae546191a5e5b7efa5a5e2ee26d5';
const BINARY_SHA = 'b468fb9c67427c9d3aec07ee1105e63020923a631a9a2a00beb71a7ba3768bfd';
function needsRuntime(platform, arch, version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw Error('Unrecognized Node version: ' + version);
  return platform === 'darwin' && arch === 'arm64' && (Number(match[1]) < 24 || Number(match[1]) === 24 && Number(match[2]) < 22);
}
function verify(file, expected) {
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== expected) throw Error('Test runtime checksum mismatch: ' + file);
  return file;
}
function prepare(cache) {
  const directory = path.join(cache, `node-v${VERSION}-darwin-arm64`);
  const binary = path.join(directory, 'bin', 'node');
  if (fs.existsSync(binary)) return verify(binary, BINARY_SHA);
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(cache, '.node-download-'));
  const run = (command, args) => {
    const r = cp.spawnSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.error || r.status !== 0 || r.signal) throw Error('Could not prepare pinned test runtime: ' + (r.error?.message || r.signal || r.status));
  };
  try {
    const archive = path.join(staging, ARCHIVE);
    run('curl', ['--fail', '--location', '--silent', '--show-error', '--connect-timeout', '15', '--max-time', '90',
      `https://nodejs.org/dist/v${VERSION}/${ARCHIVE}`, '--output', archive]);
    verify(archive, ARCHIVE_SHA);
    run('tar', ['-xzf', archive, '-C', staging]);
    verify(path.join(staging, `node-v${VERSION}-darwin-arm64`, 'bin', 'node'), BINARY_SHA);
    try { fs.renameSync(path.join(staging, `node-v${VERSION}-darwin-arm64`), directory); }
    catch (error) { if (!fs.existsSync(binary)) throw error; }
    return verify(binary, BINARY_SHA);
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
function runIfNeeded(script, args, startedMs, options = {}) {
  const platform = options.platform ?? process.platform, arch = options.arch ?? process.arch;
  const version = options.version ?? process.version, environment = options.env ?? process.env;
  if (!needsRuntime(platform, arch, version)) {
    // An explicit invocation with the repaired Node skips execve. Its children
    // must still inherit that runtime rather than an older `node` on PATH.
    const directory = path.dirname(options.execPath ?? process.execPath);
    environment.PATH = [directory, ...(environment.PATH || '').split(path.delimiter).filter(entry => entry !== directory)].join(path.delimiter);
    return null;
  }
  const cache = environment.OVERSEER_TEST_TOOL_CACHE || path.join(os.tmpdir(), 'overseer-release-tools');
  const binary = (options.prepare || prepare)(cache);
  const env = { ...environment, PATH: path.dirname(binary) + path.delimiter + (environment.PATH || ''),
    OVERSEER_TEST_RUNTIME_STARTED_MS: String(startedMs) };
  // Replace before acquiring locks or starting children: retain the runner PID so
  // cancellation and the external resource observer still identify this command.
  const execve = options.execve || process.execve;
  if (typeof execve !== 'function') throw Error('Pinned test runtime requires process.execve');
  execve(binary, [binary, script, ...args], env);
  throw Error('Pinned test runtime replacement unexpectedly returned');
}
module.exports = { needsRuntime, verify, prepare, runIfNeeded, VERSION };
