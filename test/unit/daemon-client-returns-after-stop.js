// A daemon stopped by a deploy (daemon_stopping, then a new daemon on the same socket) is
// reconnected to without the window starting one itself; the app never stays "Not connected".
'use strict';
const assert = require('assert'), net = require('net'), fs = require('fs'), os = require('os'), path = require('path');
const { DaemonClient } = require('../../extension/src/daemon-client');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-return-')), sock = path.join(dir, 's.sock');
function serve(onClient) {
  const conns = [];
  const server = net.createServer(c => {
    conns.push(c);
    c.setEncoding('utf8'); let buf = '';
    c.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      c.write(JSON.stringify({ id: m.id, result: m.method === 'hello' ? { pid: 1 } : {} }) + '\n'); onClient(c, m); } });
  });
  server.conns = conns;
  return new Promise(r => server.listen(sock, () => r(server)));
}
(async () => {
  let first = await serve((c, m) => { if (m.method === 'events.subscribe') c.write(JSON.stringify({ method: 'event', params: { kind: 'daemon_stopping', seq: 1, payload: {} } }) + '\n'); });
  const client = new DaemonClient('/nonexistent/overseerd', () => {}, { pin: undefined });
  client.socketPath = () => sock; client.spawnDaemon = () => { throw new Error('must not start a daemon'); };
  await client.connect();
  await new Promise(r => setTimeout(r, 200));
  // The deploy stops the old daemon...
  assert.strictEqual(client.stopped, true, 'the deploy announced daemon_stopping');
  await new Promise(r => { first.close(r); for (const c of first.conns) c.destroy(); });
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(client.connected, false);
  // ...and starts the new one on the same socket.
  fs.rmSync(sock, { force: true });
  const second = await serve(() => {});
  await new Promise(r => client.once('connected', r));
  assert.strictEqual(client.connected, true);
  assert.strictEqual(client.stopped, false);
  client.dispose?.(); second.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log('ok   reconnects to the new daemon after a deploy stop, starting none');
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
