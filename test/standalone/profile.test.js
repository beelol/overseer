const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const profile = require('../../standalone/profile');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-import-ac09-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceUser = path.join(root, 'source', 'User');
  const sourceExtensions = path.join(root, 'source', 'extensions');
  const targetProfile = path.join(root, 'native', 'profile');
  fs.mkdirSync(sourceUser, { recursive: true });
  fs.mkdirSync(sourceExtensions, { recursive: true });
  const settings = { 'editor.fontSize': 17, 'workbench.colorTheme': 'Overseer Dark', 'overseer.daemonSocket': '/never/import', 'editor.secretToken': 'fixture-only' };
  fs.writeFileSync(path.join(sourceUser, 'settings.json'), JSON.stringify(settings));
  fs.writeFileSync(path.join(sourceUser, 'keybindings.json'), '[{"key":"ctrl+k","command":"editor.action.commentLine"}]');
  const extension = name => {
    const dir = path.join(sourceExtensions, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ publisher: 'fixture', name, version: '1.0.0', license: 'MIT' }));
    fs.writeFileSync(path.join(dir, 'entry.js'), 'module.exports = 42;');
    return dir;
  };
  return { root, sourceUser, sourceExtensions, targetProfile, extension, settingValues: settings };
}

test('partial preview skips disappeared, unsafe and unsupported extensions while valid selection survives', t => {
  const f = fixture(t);
  f.extension('valid');
  const denied = f.extension('proprietary');
  fs.writeFileSync(path.join(denied, 'package.json'), '{"name":"proprietary","license":"UNLICENSED"}');
  const plan = profile.preview({ ...f, extensions: ['missing', '../escape', 'proprietary', 'valid'], settings: Object.keys(f.settingValues) });
  assert.deepEqual(plan.extensions.map(x => x.id), ['fixture.valid']);
  assert.deepEqual(plan.settings, { 'editor.fontSize': 17, 'workbench.colorTheme': 'Overseer Dark' });
  for (const item of ['missing', '../escape', 'proprietary', 'overseer.daemonSocket', 'editor.secretToken']) assert(plan.skipped.some(x => x.item === item));
  assert.equal(fs.existsSync(f.targetProfile), false);
  const result = profile.apply(plan, plan.confirmation);
  assert.deepEqual(result.extensions, ['fixture.valid']);
  assert(result.skipped.some(x => x.item === 'missing'));
});

test('cancel or tampered preview cannot create a destination or change source settings', t => {
  const f = fixture(t);
  const before = fs.readFileSync(path.join(f.sourceUser, 'settings.json'));
  const plan = profile.preview({ ...f, settings: ['editor.fontSize'] });
  assert.throws(() => profile.apply(plan, 'cancel'), /preview changed/);
  plan.settings['editor.fontSize'] = 200;
  assert.throws(() => profile.apply(plan, plan.confirmation), /preview changed/);
  assert.equal(fs.existsSync(f.targetProfile), false);
  assert.deepEqual(fs.readFileSync(path.join(f.sourceUser, 'settings.json')), before);
});

test('accepted import merges selected values and rebases internal links into an independent copy', t => {
  const f = fixture(t);
  const ext = f.extension('linked');
  fs.symlinkSync(path.join(ext, 'entry.js'), path.join(ext, 'absolute.js'));
  fs.symlinkSync('entry.js', path.join(ext, 'relative.js'));
  fs.mkdirSync(path.join(f.targetProfile, 'User'), { recursive: true });
  const targetSettings = path.join(f.targetProfile, 'User', 'settings.json');
  fs.writeFileSync(targetSettings, '{"files.autoSave":"off"}');
  const sourceBefore = fs.readFileSync(path.join(f.sourceUser, 'settings.json'));
  const plan = profile.preview({ ...f, settings: ['editor.fontSize'], keybindings: true, extensions: ['linked'] });
  profile.apply(plan, plan.confirmation);
  assert.deepEqual(JSON.parse(fs.readFileSync(targetSettings)), { 'files.autoSave': 'off', 'editor.fontSize': 17 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.targetProfile, 'User', 'keybindings.json')))[0].command, 'editor.action.commentLine');
  assert.deepEqual(fs.readFileSync(path.join(f.sourceUser, 'settings.json')), sourceBefore);
  fs.rmSync(path.dirname(f.sourceUser), { recursive: true });
  for (const name of ['entry.js', 'absolute.js', 'relative.js']) assert.equal(fs.readFileSync(path.join(f.root, 'native', 'extensions', 'linked', name), 'utf8'), 'module.exports = 42;');
  assert.equal(fs.readdirSync(f.targetProfile).some(x => x.startsWith('overseer-import-')), false);
});

test('external extension links refuse copying and preserve source, foreign data and existing destination', t => {
  const f = fixture(t);
  const ext = f.extension('escape');
  const foreign = path.join(f.root, 'foreign');
  fs.writeFileSync(foreign, 'must survive');
  fs.symlinkSync(foreign, path.join(ext, 'outside.js'));
  const plan = profile.preview({ ...f, extensions: ['escape'] });
  assert.throws(() => profile.apply(plan, plan.confirmation), /symlink escapes/);
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'must survive');
  assert.equal(fs.readFileSync(path.join(ext, 'entry.js'), 'utf8'), 'module.exports = 42;');
  assert.equal(fs.existsSync(path.join(f.root, 'native', 'extensions', 'escape')), false);
  assert.equal(fs.existsSync(f.targetProfile), false, 'a refused import creates no profile, staging or extensions folder');
  assert.equal(fs.existsSync(path.join(f.root, 'native', 'extensions')), false);
});

const tree = root => fs.existsSync(root) ? fs.readdirSync(root, { recursive: true }).sort().map(relative => {
  const file = path.join(root, relative), stat = fs.lstatSync(file);
  return [relative, stat.isSymbolicLink() ? 'link:' + fs.readlinkSync(file) : stat.isFile() ? fs.readFileSync(file, 'hex') : 'dir', stat.mode];
}) : null;

test('an import interrupted at any step leaves the target profile byte-identical', t => {
  const f = fixture(t);
  f.extension('first');
  const second = f.extension('second');
  fs.symlinkSync('entry.js', path.join(second, 'relative.js'));
  const user = path.join(f.targetProfile, 'User');
  fs.mkdirSync(user, { recursive: true });
  fs.writeFileSync(path.join(user, 'settings.json'), '{\n  // owner comment\n  "files.autoSave": "off",\n}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(user, 'keybindings.json'), '[]');
  const plan = profile.preview({ ...f, settings: ['editor.fontSize'], keybindings: true, extensions: ['first', 'second'] });
  const extensions = path.join(f.root, 'native', 'extensions');
  const before = [tree(f.targetProfile), tree(extensions)];
  for (const step of ['staging', 'staged-extension', 'commit', 'committed-extension', 'committed-file']) {
    let hits = 0;
    assert.throws(() => profile.apply(plan, plan.confirmation, { faults: name => { if (name === step && ++hits === (step === 'committed-file' ? 2 : 1)) throw Error('fixture interruption at ' + step); } }), /fixture interruption/);
    assert.deepEqual([tree(f.targetProfile), tree(extensions)], before, 'interruption at ' + step + ' changed bytes');
  }
  const unreadable = path.join(second, 'locked.js');
  fs.writeFileSync(unreadable, 'secret');
  fs.chmodSync(unreadable, 0);
  assert.throws(() => profile.apply(plan, plan.confirmation), /EACCES/);
  assert.deepEqual([tree(f.targetProfile), tree(extensions)], before, 'a copy failure changed bytes');
  fs.rmSync(unreadable);
  const result = profile.apply(plan, plan.confirmation);
  assert.deepEqual(result.extensions, ['fixture.first', 'fixture.second']);
  assert.equal(fs.statSync(path.join(user, 'settings.json')).mode & 0o777, 0o600, 'the merged file keeps its permissions');
  assert.equal(fs.readlinkSync(path.join(extensions, 'second', 'relative.js')), 'entry.js');
});

test('an editor that already ran gets the copied extension in its registry, all or nothing', t => {
  const f = fixture(t);
  f.extension('registered');
  const extensions = path.join(f.root, 'native', 'extensions');
  fs.mkdirSync(extensions, { recursive: true });
  const registry = path.join(extensions, 'extensions.json');
  const existing = [{ identifier: { id: 'other.kept' }, version: '2.0.0', relativeLocation: 'other.kept-2.0.0' }];
  fs.writeFileSync(registry, JSON.stringify(existing));
  const plan = profile.preview({ ...f, extensions: ['registered'] });
  const before = tree(extensions);
  assert.throws(() => profile.apply(plan, plan.confirmation, { faults: step => { if (step === 'committed-file') throw Error('fixture interruption'); } }), /fixture interruption/);
  assert.deepEqual(tree(extensions), before, 'an interrupted registration leaves folder and registry unchanged');
  assert.deepEqual(profile.apply(plan, plan.confirmation).extensions, ['fixture.registered']);
  const written = JSON.parse(fs.readFileSync(registry, 'utf8'));
  assert.deepEqual(written[0], existing[0]);
  assert.equal(written[1].identifier.id, 'fixture.registered');
  assert.equal(written[1].relativeLocation, 'registered');
  assert.equal(written[1].location.path, path.join(extensions, 'registered'));
  fs.rmSync(path.join(extensions, 'registered'), { recursive: true });
  const again = profile.apply(plan, plan.confirmation);
  assert.deepEqual(again.extensions, [], 'an extension already in the registry is not imported twice');
  assert(again.skipped.some(item => item.item === 'registered'));
});

test('profile removal refuses while the isolated daemon data lives in the profile', t => {
  const f = fixture(t);
  const app = path.join(f.root, 'Overseer Dev.app');
  fs.mkdirSync(app);
  const home = require('../../extension/src/standalone').standalonePaths(path.join(f.targetProfile, 'User/globalStorage/beelol.overseer')).home;
  fs.mkdirSync(path.join(home, 'worktrees', 'run-1'), { recursive: true });
  fs.writeFileSync(path.join(home, 'overseer.sqlite'), 'history');
  fs.writeFileSync(path.join(home, 'worktrees', 'run-1', 'dirty.txt'), 'unsaved work');
  assert.throws(() => profile.removalPreview({ app, profile: f.targetProfile }, f.root, { removeProfile: true }), /overseer\.sqlite, worktrees/);
  const appOnly = profile.removalPreview({ app, profile: f.targetProfile }, f.root);
  assert.deepEqual(appOnly.profiles, []);
  fs.rmSync(path.join(home, 'overseer.sqlite'));
  fs.mkdirSync(path.join(home, 'worktrees', 'repo-1', 'run-1'), { recursive: true });
  fs.renameSync(path.join(home, 'worktrees', 'run-1'), path.join(f.root, 'kept-run-1'));
  fs.writeFileSync(path.join(home, 'worktrees', 'repo-1', 'run-1', 'nested.txt'), 'nested work');
  assert.throws(() => profile.removalPreview({ app, profile: f.targetProfile }, f.root, { removeProfile: true }), /worktrees/);
  fs.renameSync(path.join(home, 'worktrees', 'repo-1', 'run-1'), path.join(f.root, 'kept-nested'));
  const plan = profile.removalPreview({ app, profile: f.targetProfile }, f.root, { removeProfile: true });
  fs.writeFileSync(path.join(home, 'overseer.sqlite'), 'history written after the preview');
  assert.throws(() => profile.remove(plan, plan.confirmation, { isRunning: () => false }), /still holds Overseer data/);
  assert.equal(fs.readFileSync(path.join(home, 'overseer.sqlite'), 'utf8'), 'history written after the preview');
  assert(fs.existsSync(app));
  fs.rmSync(path.join(home, 'overseer.sqlite'));
  assert.equal(profile.remove(plan, plan.confirmation, { isRunning: () => false }).status, 'removed');
  assert(!fs.existsSync(app) && !fs.existsSync(f.targetProfile));
  assert.equal(fs.readFileSync(path.join(f.root, 'kept-run-1', 'dirty.txt'), 'utf8'), 'unsaved work');
});

test('extension changed after preview is refused before writing the destination', t => {
  const f = fixture(t);
  const ext = f.extension('changed');
  const plan = profile.preview({ ...f, settings: ['editor.fontSize'], extensions: ['changed'] });
  fs.appendFileSync(path.join(ext, 'package.json'), ' ');
  assert.throws(() => profile.apply(plan, plan.confirmation), /changed after its preview/);
  assert.equal(fs.existsSync(f.targetProfile), false);
});

test('removal cancel and active-app refusal preserve data; accepted app removal preserves profile and daemon data', t => {
  const f = fixture(t);
  const app = path.join(f.root, 'Overseer Dev.app');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'marker'), 'app');
  fs.mkdirSync(f.targetProfile, { recursive: true });
  const data = path.join(f.root, 'daemon.sqlite');
  fs.writeFileSync(data, 'durable fixture');
  const plan = profile.removalPreview({ app, profile: f.targetProfile }, f.root);
  assert.throws(() => profile.remove(plan, 'cancel', { isRunning: () => false }), /exact removal preview/);
  assert.throws(() => profile.remove(plan, plan.confirmation, { isRunning: () => true }), /Close this standalone/);
  assert.equal(fs.readFileSync(path.join(app, 'marker'), 'utf8'), 'app');
  profile.remove(plan, plan.confirmation, { isRunning: () => false });
  assert.equal(fs.existsSync(app), false);
  assert.equal(fs.existsSync(f.targetProfile), true);
  assert.equal(fs.readFileSync(data, 'utf8'), 'durable fixture');
});
