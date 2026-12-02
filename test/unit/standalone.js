// STANDALONE-AC-12: identity and daemon state never escape the standalone profile.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { APP_NAME, INSTANCE, isStandaloneApp, standaloneEnv, standalonePaths } = require('../../extension/src/standalone');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-shell12-env-'));
try {
  assert.strictEqual(isStandaloneApp(APP_NAME), true);
  assert.strictEqual(isStandaloneApp('Visual Studio Code'), false);
  const env = standaloneEnv(root, { PATH: '/usr/bin', CODEX_HOME: '/owner/codex', CLAUDE_CONFIG_DIR: '/owner/claude', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CODEX_HOME' });
  const p = standalonePaths(root);
  assert.strictEqual(env.OVERSEER_INSTANCE, INSTANCE);
  assert.strictEqual(env.OVERSEER_HOME, p.home);
  assert.strictEqual(env.OVERSEER_SOCKET, p.socket);
  assert.strictEqual(env.OVERSEER_SYSTEM_HOME, p.systemHome);
  assert.strictEqual(env.OVERSEER_CODEX_PATH, p.disabledHarness);
  assert.strictEqual(env.OVERSEER_CLAUDE_PATH, p.disabledHarness);
  assert.strictEqual(env.OVERSEER_OPENCODE_PATH, p.disabledHarness);
  assert.strictEqual(env.CODEX_HOME, undefined);
  assert.strictEqual(env.CLAUDE_CONFIG_DIR, undefined);
  assert.strictEqual(env.OVERSEER_HARNESS_ENV_PASSTHROUGH, undefined);
  assert.strictEqual(env.PATH, '/usr/bin');
  for (const dir of [p.root, p.home, p.systemHome, p.socketDir]) assert.ok(fs.statSync(dir).isDirectory());
  assert.strictEqual(fs.statSync(p.socketDir).mode & 0o777, 0o700);
  console.log('all passed');
} finally {
  const p = standalonePaths(root); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(p.socketDir, { recursive: true, force: true });
}
