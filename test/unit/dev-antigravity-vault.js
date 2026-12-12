// A dev instance's vault gives the built-in Antigravity account its own home, like Claude's, Codex's
// and OpenCode's logins: agy (and its keychain) live under the instance, a second instance gets
// another folder, and nothing points at the Mac's own agy sign-in. --owner-logins and the default
// fixture mode keep Antigravity off. No daemon is started.
// Run: node test/unit/dev-antigravity-vault.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { daemonEnv, loginsFor } = require('../../scripts/dev');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-dev-agy-')));
const instance = name => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  return { id: `dev-${name}`, dir, home: path.join(dir, 'data'), socket: path.join(dir, 's.sock'), bin: path.join(dir, 'bin'), system: path.join(dir, 'system') };
};
const saved = { ...process.env };
try {
  process.env.OVERSEER_ANTIGRAVITY_HOME = '/somewhere/else';
  const a = instance('a'), b = instance('b');
  const metaA = { ...loginsFor({ '--vault': true }, a, undefined), port: 47901 };
  const envA = daemonEnv(a, metaA), envB = daemonEnv(b, { ...loginsFor({ '--vault': true }, b, undefined), port: 47902 });
  assert.strictEqual(envA.OVERSEER_ANTIGRAVITY_HOME, path.join(a.dir, 'logins', 'antigravity'), 'vault gives Antigravity its own home');
  assert.strictEqual(fs.statSync(envA.OVERSEER_ANTIGRAVITY_HOME).mode & 0o777, 0o700, 'a private folder');
  assert.strictEqual(envA.OVERSEER_ANTIGRAVITY_PATH, undefined, 'Antigravity is on in the vault');
  assert.notStrictEqual(envA.OVERSEER_ANTIGRAVITY_HOME, envB.OVERSEER_ANTIGRAVITY_HOME, 'two instances never share it');
  assert.ok(!envA.OVERSEER_ANTIGRAVITY_HOME.startsWith(os.homedir() + '/.'));
  assert.strictEqual(daemonEnv(a, { ...loginsFor({}, a, metaA), port: 47901 }).OVERSEER_ANTIGRAVITY_HOME, envA.OVERSEER_ANTIGRAVITY_HOME, 'a restart keeps it');

  const c = instance('c'), claude = path.join(tmp, 'claude-login');
  fs.mkdirSync(claude);
  process.env.CLAUDE_CONFIG_DIR = claude;
  const owner = daemonEnv(c, { ...loginsFor({ '--owner-logins': true }, c, undefined), port: 47903 });
  assert.strictEqual(owner.OVERSEER_ANTIGRAVITY_HOME, undefined);
  assert.match(owner.OVERSEER_ANTIGRAVITY_PATH, /^\/nonexistent\//, '--owner-logins never uses the Mac\'s agy');
  const fixture = daemonEnv(c, { ...loginsFor({}, c, undefined), port: 47903 });
  assert.match(fixture.OVERSEER_ANTIGRAVITY_PATH, /^\/nonexistent\//);
  console.log('dev-antigravity-vault: all checks passed');
} finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
}
