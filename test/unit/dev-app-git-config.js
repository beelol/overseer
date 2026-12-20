// Electron may drop empty strings from a child environment. Check what Git itself sees before
// and after the launcher, using only synthetic values, an empty directory and no Git config files.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appEnv } = require('../../scripts/dev-app-instance');

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-dev-git-'));
const instance = { id: 'dev-test', home: cwd, socket: 'test.sock', daemon: 'dev-daemon' };
const base = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_CEILING_DIRECTORIES: path.dirname(cwd) };
const inherited = entries => {
  const vars = { ...base, GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([k, v], i) => { vars['GIT_CONFIG_KEY_' + i] = k; vars['GIT_CONFIG_VALUE_' + i] = v; });
  return vars;
};
const dropEmpty = env => Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
const git = (env, args = ['-c', 'demo.option=flag', 'config', '--show-origin', '--show-scope', '--null', '--list']) =>
  cp.spawnSync('git', args, { cwd, env, encoding: 'utf8' });
try {
  const first = inherited([['demo.option', ''], ['demo.option', 'after']]);
  assert.equal(git(base, ['init', '--quiet']).status, 0);
  const status = ['status', '--porcelain'];
  assert.notEqual(git(dropEmpty(first), status).status, 0, 'missing the first numbered value reproduces the Git failure');
  assert.equal(git(dropEmpty(appEnv(instance, first)), status).status, 0, 'the launched Git client can read the repository');
  for (const env of [
    first,
    inherited([['demo.option', 'before'], ['demo.option', '']]),
    { ...inherited([['demo.option', 'before'], ['demo.option', ''], ["demo.a=b !'s.nick", "a=b ' ! $ \\ \n next ✓"], ['demo.option', 'after'], ['demo.option', '']]),
      GIT_CONFIG_PARAMETERS: "'demo.option=legacy' 'demo.option'='inherited'" },
  ]) {
    const before = git(env);
    assert.equal(before.status, 0, before.stderr);
    const launched = appEnv(instance, Object.freeze(env));
    assert.equal(launched.GIT_CONFIG_COUNT, env.GIT_CONFIG_VALUE_0 === '' ? '0' : '1');
    const after = git(dropEmpty(launched));
    assert.equal(after.status, 0, after.stderr);
    assert.equal(after.stdout, before.stdout, 'all settings keep their values, order, scope and priority');
    assert.deepEqual(git(launched).stdout, before.stdout, 'a launcher retaining empty values gets the same settings once');
  }
  const ordinary = inherited([['demo.option', 'normal']]);
  const pinned = appEnv(instance, { ...ordinary, OVERSEER_OTHER: 'unrelated', OVERSEERD: 'old' });
  assert.equal(pinned.OVERSEER_OTHER, undefined);
  assert.equal(pinned.OVERSEERD, instance.daemon);
  assert.equal(pinned.OVERSEER_DEV_APP_SOCKET, instance.socket);
  assert.equal(pinned.GIT_CONFIG_COUNT, '1');
  assert.equal(pinned.GIT_CONFIG_PARAMETERS, undefined, 'nonempty configuration is untouched');
  const incomplete = { ...first, GIT_CONFIG_COUNT: '3' };
  assert.equal(appEnv(instance, incomplete).GIT_CONFIG_COUNT, '3', 'a missing entry must not be silently ignored');
  assert.notEqual(git(appEnv(instance, incomplete)).status, 0);
  assert.equal(appEnv(instance, { ...first, GIT_CONFIG_COUNT: '2e0' }).GIT_CONFIG_COUNT, '2e0');
  console.log('PASS inherited Git settings survive a dev launch without reordering or dropping empty values');
} finally { fs.rmSync(cwd, { recursive: true, force: true }); }
