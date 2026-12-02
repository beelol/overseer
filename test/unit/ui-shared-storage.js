// Exercise the real install/launch methods without starting Code or a daemon.
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const cp = require('child_process');
const { Session } = require('../ui/harness');
const quiet = require('../ui/quiet-launch');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-storage-unit-'));
const calls = [], original = { execFileSync: cp.execFileSync, spawn: cp.spawn, wanted: quiet.wanted };
const session = Object.create(Session.prototype);
let probes = 0;
Object.assign(session, { root, profile: path.join(root, 'profile'), extensions: path.join(root, 'extensions'), evidence: root, customDialogs() {}, note() {}, baseEnv: () => ({}), enableHostProbe() { probes++; } });
try {
  cp.execFileSync = (bin, args) => {
    calls.push(args);
    assert(args.includes('--install-extension'), 'the registry receipt avoids a second CLI launch');
    const version = '0.1.0', relativeLocation = `beelol.overseer-${version}`;
    const installed = path.join(session.extensions, relativeLocation);
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({ publisher: 'beelol', name: 'overseer', version }));
    fs.writeFileSync(path.join(session.extensions, 'extensions.json'), JSON.stringify([{ identifier: { id: 'beelol.overseer' }, version, relativeLocation }]));
    return 'fixture';
  };
  cp.spawn = (bin, args) => { calls.push(args); return { kill() {} }; };
  quiet.wanted = () => false;
  session.install('/fixture/overseer.vsix');
  const hiddenSetting = process.env.OVERSEER_UI_REQUIRE_HIDDEN;
  try {
    process.env.OVERSEER_UI_REQUIRE_HIDDEN = '1';
    assert.throws(() => session.launch('/fixture/repository'), /requires a hidden VS Code launch/);
    assert.equal(calls.length, 1, 'strict refusal starts no process');
    // The fallback launch here is a stub that only records its arguments.
    delete process.env.OVERSEER_UI_REQUIRE_HIDDEN;
    session.launch('/fixture/repository');
  } finally {
    if (hiddenSetting === undefined) delete process.env.OVERSEER_UI_REQUIRE_HIDDEN;
    else process.env.OVERSEER_UI_REQUIRE_HIDDEN = hiddenSetting;
  }
  assert.equal(calls.length, 2);
  assert.match(fs.readFileSync(path.join(root, 'install.log'), 'utf8'), /beelol\.overseer@0\.1\.0/);
  for (const args of calls) {
    assert.equal(args[args.indexOf('--user-data-dir') + 1], session.profile);
    assert(args.includes('--shared-data-dir'), 'every CLI invocation must isolate shared storage as well as the profile');
    assert.equal(args[args.indexOf('--shared-data-dir') + 1], path.join(session.profile, 'shared-data'));
    assert.equal(args[args.indexOf('--extensions-dir') + 1], session.extensions);
  }
  const seed = path.join(root, 'seed');
  fs.renameSync(session.extensions, seed);
  const manifest = path.join('beelol.overseer-0.1.0', 'package.json');
  const vsix = '/fixture/overseer.vsix';
  const previous = { OVERSEER_TEST_UI_EXTENSION_SEED: process.env.OVERSEER_TEST_UI_EXTENSION_SEED,
    OVERSEER_TEST_UI_VSIX: process.env.OVERSEER_TEST_UI_VSIX };
  try {
    process.env.OVERSEER_TEST_UI_EXTENSION_SEED = seed;
    process.env.OVERSEER_TEST_UI_VSIX = vsix;
    session.home = path.join(root, 'overseer-home');
    session.install(vsix);
    assert.equal(calls.length, 2, 'exact seed avoids repeating the CLI install');
    assert.equal(probes, 1, 'a fixture session (with its own daemon home) gets the host probe cdp.command runs commands through');
    assert.equal(JSON.parse(fs.readFileSync(path.join(session.extensions, 'extensions.json')))[0].location.fsPath, path.dirname(path.join(session.extensions, manifest)));
    assert.match(fs.readFileSync(path.join(root, 'install.log'), 'utf8'), /Copied exact VS Code installation/);
    fs.writeFileSync(path.join(session.extensions, manifest), 'changed');
    assert.equal(JSON.parse(fs.readFileSync(path.join(seed, manifest), 'utf8')).version, '0.1.0');
    fs.rmSync(session.extensions, { recursive: true });
    session.install('/fixture/different.vsix');
    assert.equal(calls.length, 3, 'a different artifact installs through Code');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.throws(() => session.verifySharedStorage(), /ENOENT/, 'accepting the flag alone is not path proof');
  const database = path.join(session.profile, 'shared-data/sharedStorage/state.vscdb');
  fs.mkdirSync(path.dirname(database), { recursive: true });
  fs.writeFileSync(database, 'fixture database');
  session.verifySharedStorage();
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'shared-storage.json'))).database, fs.realpathSync(database));
  fs.unlinkSync(database);
  const outside = path.join(root, 'outside.vscdb'); fs.writeFileSync(outside, 'outside');
  fs.symlinkSync(outside, database);
  assert.throws(() => session.verifySharedStorage(), /outside its private profile/, 'an escaped database cannot pass isolation');
  console.log('Actual UI install/launch isolation and private database read-back guard PASS');
} finally {
  Object.assign(cp, { execFileSync: original.execFileSync, spawn: original.spawn });
  quiet.wanted = original.wanted;
  fs.rmSync(root, { recursive: true, force: true });
}
