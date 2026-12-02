const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { removeStoppedSocket } = require('../standalone/support');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-shell12-socket-unit-'));
const socket = path.join(root, 'overseerd.sock');
(async () => {
  try {
    fs.writeFileSync(socket, 'stale');
    await assert.rejects(removeStoppedSocket({ socket, pid: 41, pids: () => [41], request: async () => { throw new Error('refused'); } }), /still runs/);
    assert.ok(fs.existsSync(socket));
    await assert.rejects(removeStoppedSocket({ socket, pid: 41, pids: () => [], request: async () => ({ pid: 99 }) }), /still accepts/);
    assert.ok(fs.existsSync(socket));
    assert.strictEqual(await removeStoppedSocket({ socket, pid: 41, pids: () => [], request: async () => { throw new Error('ECONNREFUSED'); } }), true);
    assert.ok(!fs.existsSync(socket));
    assert.strictEqual(await removeStoppedSocket({ socket, pid: 41, pids: () => [], request: async () => {} }), false);
    console.log('all passed');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error.stack || error.message); process.exit(1); });
