// scripts/vscodium-archive.js: the pinned VSCodium archive is found, never downloaded: an explicit path
// wins, then $OVERSEER_VSCODIUM_ARCHIVE, the deploy cache, the default deploy cache and the closeout inputs.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { find } = require('../../scripts/vscodium-archive');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-vscodium-'));
try {
  const home = path.join(root, 'home'), pin = { url: 'https://example.invalid/VSCodium-pin.zip', sha256: 'f'.repeat(64) };
  const put = file => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'zip'); return file; };
  let r = find({ home, pin, env: {} });
  assert.strictEqual(r.archive, null); assert.strictEqual(r.searched.length, 2); assert.strictEqual(r.sha256, pin.sha256);
  const inputs = put(path.join(home, '.cache/overseer-closeout/inputs/VSCodium-pin.zip'));
  assert.strictEqual(find({ home, pin, env: {} }).archive, inputs);
  const cache = put(path.join(root, 'cache/vscodium/VSCodium-pin.zip'));
  assert.strictEqual(find({ home, pin, env: {}, deployCache: path.join(root, 'cache') }).archive, cache, 'the deploy cache first');
  const named = put(path.join(root, 'named.zip'));
  assert.strictEqual(find({ home, pin, env: { OVERSEER_VSCODIUM_ARCHIVE: named }, deployCache: path.join(root, 'cache') }).archive, named);
  r = find({ home, pin, env: {}, explicit: path.join(root, 'missing.zip') });
  assert.strictEqual(r.archive, null, 'an explicit path is the only one looked at'); assert.deepStrictEqual(r.searched, [path.join(root, 'missing.zip')]);
  console.log('vscodium-archive: 1 of 1 passed');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
