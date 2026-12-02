// Show Daemon Log in the standalone app finds the log channel's file (extension/src/standalone-only.js).
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const { channelLogFile } = require('../../extension/src/standalone-only');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-standalone-only-'));
try {
  assert.strictEqual(channelLogFile(undefined), null);
  assert.strictEqual(channelLogFile(path.join(root, 'missing')), null);
  const dir = path.join(root, 'exthost/beelol.overseer');
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'nested/other.log'), 'x');
  assert.strictEqual(channelLogFile(dir), path.join(dir, 'nested/other.log'), 'falls back to the newest log');
  fs.writeFileSync(path.join(dir, 'Overseer.log'), 'line\n');
  assert.strictEqual(channelLogFile(dir), path.join(dir, 'Overseer.log'), 'the channel\'s own file first');

  console.log('standalone-only: 1 of 1 passed');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
