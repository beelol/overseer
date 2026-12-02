// A dev instance's own vault (`scripts/dev up --vault`, which `just dev` uses) holds OpenCode's
// login like Claude's and Codex's: its config, data and auth folders live under the instance, a
// second instance gets other folders, and nothing points at production's or the Mac's own OpenCode.
// --owner-logins and the default fixture mode keep OpenCode off. No daemon is started.
// Run: node test/unit/dev-opencode-vault.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { daemonEnv, loginsFor } = require('../../scripts/dev');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-dev-opencode-')));
const instance = name => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  return { id: `dev-${name}`, dir, home: path.join(dir, 'data'), socket: path.join(dir, 's.sock'), bin: path.join(dir, 'bin'), system: path.join(dir, 'system') };
};
const saved = { ...process.env };
try {
  // Inherited values must not leak into the instance.
  process.env.OVERSEER_OPENCODE_HOME = '/somewhere/else';
  const a = instance('a'), b = instance('b');
  const metaA = { ...loginsFor({ '--vault': true }, a, undefined), port: 47901 };
  const metaB = { ...loginsFor({ '--vault': true }, b, undefined), port: 47902 };
  const envA = daemonEnv(a, metaA), envB = daemonEnv(b, metaB);
  assert.strictEqual(envA.OVERSEER_OPENCODE_HOME, path.join(a.dir, 'logins', 'opencode'), 'vault gives OpenCode its own folder');
  assert.ok(fs.statSync(envA.OVERSEER_OPENCODE_HOME).isDirectory(), 'the folder exists');
  assert.strictEqual(fs.statSync(envA.OVERSEER_OPENCODE_HOME).mode & 0o777, 0o700, 'and is private');
  assert.strictEqual(envA.OVERSEER_OPENCODE_PATH, undefined, 'OpenCode is on in the vault');
  assert.notStrictEqual(envA.OVERSEER_OPENCODE_HOME, envB.OVERSEER_OPENCODE_HOME, 'two instances never share OpenCode');
  assert.ok(!envA.OVERSEER_OPENCODE_HOME.startsWith(os.homedir() + '/.') && !/Application Support\/Overseer/.test(envA.OVERSEER_OPENCODE_HOME));
  assert.ok(!/OPENCODE/.test(envA.OVERSEER_HARNESS_ENV_PASSTHROUGH || ''), 'the folder is the daemon\'s, not passed to harnesses as is');
  for (const env of [envA, envB]) for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) assert.ok(env[k].startsWith(tmp), `${k} stays in the instance`);
  // A restart keeps the vault, OpenCode's folder included.
  const again = daemonEnv(a, { ...loginsFor({}, a, metaA), port: 47901 });
  assert.strictEqual(again.OVERSEER_OPENCODE_HOME, envA.OVERSEER_OPENCODE_HOME);

  // --owner-logins has no OpenCode folder to give: OpenCode stays off rather than share production's.
  const c = instance('c'), claude = path.join(tmp, 'claude-login');
  fs.mkdirSync(claude);
  process.env.CLAUDE_CONFIG_DIR = claude;
  const owner = daemonEnv(c, { ...loginsFor({ '--owner-logins': true }, c, undefined), port: 47903 });
  assert.strictEqual(owner.OVERSEER_OPENCODE_HOME, undefined);
  assert.match(owner.OVERSEER_OPENCODE_PATH, /^\/nonexistent\//);
  // Fixture mode (the default): OpenCode off.
  const fixture = daemonEnv(c, { ...loginsFor({}, c, undefined), port: 47903 });
  assert.strictEqual(fixture.OVERSEER_OPENCODE_HOME, undefined);
  assert.match(fixture.OVERSEER_OPENCODE_PATH, /^\/nonexistent\//);
  console.log('dev-opencode-vault: all checks passed');
} finally {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
}
