// Overseer chat's look actions (focus, open_review, open_file, open_worktree, show_work) act only on
// events newer than the app's start. On every launch the client replays the daemon's event log, so
// old look actions came back: a file search popped up and agents were selected by themselves. The
// daemon's sequence number decides, as the cursor it reports when its replay ends.
// No app or daemon is launched: a socket plays the daemon. Run: node test/unit/look-actions.js
'use strict';
const assert = require('assert'), net = require('net'), fs = require('fs'), os = require('os'), path = require('path');
const { DaemonClient } = require('../../extension/src/daemon-client');
const { LookActions } = require('../../extension/src/look-actions');

const look = (seq, action) => ({ seq, ts: 1000 + seq, kind: 'overseer_action', run_id: 'r1', payload: { action, path: '/w/a.ts' } });
const line = message => JSON.stringify(message) + '\n';

// ---------- The rule on its own.
{
  const gate = new LookActions();
  assert.strictEqual(gate.wanted(look(5, 'focus')), false, 'nothing acts before the replay has ended');
  gate.started(7);
  assert.strictEqual(gate.wanted(look(7, 'open_file')), false, 'the last replayed event is history');
  assert.strictEqual(gate.wanted(look(8, 'open_file')), true, 'an event after the start acts');
  assert.strictEqual(gate.wanted({ ...look(9, 'start') }), false, 'only look actions');
  assert.strictEqual(gate.wanted({ seq: 10, kind: 'output', payload: { action: 'focus' } }), false, 'only overseer_action events');
  gate.started(20);
  assert.strictEqual(gate.wanted(look(9, 'show_work')), true, 'a later replay (a reconnect) does not move the start');
}

// ---------- Through the real client: a launch replays old look actions, then a live one comes.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-look-')), sock = path.join(dir, 's.sock');
const server = net.createServer(connection => {
  connection.setEncoding('utf8');
  let buffer = '';
  connection.on('data', chunk => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
      connection.write(line({ id: message.id, result: message.method === 'hello' ? { pid: 1 } : {} }));
      if (message.method !== 'events.subscribe') continue;
      // The log as it was before this launch, then the end of the replay, then a new action.
      for (const event of [look(1, 'open_worktree'), look(2, 'focus'), look(3, 'show_work')]) connection.write(line({ method: 'event', params: event }));
      connection.write(line({ method: 'replayed', params: { cursor: 3 } }));
      setTimeout(() => connection.write(line({ method: 'event', params: look(4, 'open_file') })), 50);
    }
  });
});

(async () => {
  await new Promise(resolve => server.listen(sock, resolve));
  const client = new DaemonClient('/nonexistent/overseerd', () => {}, { pin: undefined });
  client.socketPath = () => sock;
  client.spawnDaemon = () => { throw new Error('must not start a daemon'); };

  // Wired as extension.js wires it.
  const gate = new LookActions(), acted = [];
  client.on('replayed', replayed => gate.started(replayed?.cursor));
  client.on('event', event => { if (gate.wanted(event)) acted.push(event.payload.action); });

  await client.connect();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepStrictEqual(acted, ['open_file'], 'replayed look actions are not carried out again; the new one is');

  client.disposed = true;
  client.socket?.destroy();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('look actions act only on events newer than the app\'s start: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
