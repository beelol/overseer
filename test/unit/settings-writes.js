// Two windows of one profile share settings.json, and a simultaneous save leaves the losing
// window's copy unsaved, after which every settings write from it fails. Overseer's writes take
// turns through a lock in the profile's global storage: two windows (two module instances on the
// same storage) never write at once, a crashed window's stale lock is taken over, and a window
// with no storage still writes.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const fresh = () => { delete require.cache[require.resolve('../../extension/src/settings-writes')]; return require('../../extension/src/settings-writes'); };
const delay = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-settings-writes-'));
  const context = { globalStorageUri: { fsPath: path.join(dir, 'globalStorage') } };
  const one = fresh(), two = fresh();
  assert.notStrictEqual(one, two);
  one.init(context); two.init(context);
  let writing = 0, most = 0; const order = [];
  const write = (who) => async () => { writing++; most = Math.max(most, writing); order.push(who + ' start'); await delay(30); order.push(who + ' end'); writing--; return who; };
  const results = await Promise.all([one.serial(write('a')), two.serial(write('b')), one.serial(write('c'))]);
  assert.deepEqual(results, ['a', 'b', 'c']);
  assert.equal(most, 1, 'never two writers at once: ' + order.join(', '));
  assert(!fs.existsSync(path.join(dir, 'globalStorage', 'settings-write.lock')), 'the lock is released');
  // A failing write releases the lock too.
  await assert.rejects(one.serial(async () => { throw Error('refused'); }), /refused/);
  assert(!fs.existsSync(path.join(dir, 'globalStorage', 'settings-write.lock')));
  // A lock left by a crashed window is taken over once stale.
  const lock = path.join(dir, 'globalStorage', 'settings-write.lock');
  fs.mkdirSync(lock); const old = new Date(Date.now() - 60000); fs.utimesSync(lock, old, old);
  const started = Date.now();
  assert.equal(await two.serial(async () => 'after stale'), 'after stale');
  assert(Date.now() - started < 2000, 'a stale lock does not hold a write back');
  // No storage (an old host): the write still happens.
  const bare = fresh(); bare.init({});
  assert.equal(await bare.serial(async () => 'direct'), 'direct');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('settings-writes: ok');
})().catch(error => { console.error(error); process.exit(1); });
