// The transports of `codex app-server` (codex-rs app-server-transport, rust-v0.165.0-alpha.1.2),
// for the synthetic fixtures: `stdio://` (one connection: JSON-RPC lines on stdin/stdout) or
// `--listen unix://PATH` (transport/unix_socket.rs: a WebSocket on a Unix socket; each accepted
// connection is its own client, one JSON-RPC message per text frame, client frames masked).
'use strict';
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const readline = require('readline');

function listenUrl(argv) {
  const at = argv.indexOf('--listen');
  return at > 0 ? argv[at + 1] : 'stdio://';
}

const frame = (opcode, payload) => {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len])
    : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255])
    : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b; })();
  return Buffer.concat([head, payload]);
};

/** connect(out) -> { onLine(text), close() }; out(object|string) sends one message. */
function serve(argv, connect, mark = () => {}) {
  const listen = listenUrl(argv);
  if (listen === 'stdio://') {
    const one = connect(o => process.stdout.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n'));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', line => one.onLine(line));
    rl.on('close', () => process.exit(0));
    return;
  }
  if (!listen.startsWith('unix://')) { console.error(`unsupported --listen URL ${listen}`); process.exit(2); }
  const socketPath = listen.slice('unix://'.length);
  try { fs.unlinkSync(socketPath); } catch {}
  const server = net.createServer(socket => {
    let buffer = Buffer.alloc(0), conn = null;
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!conn) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffer.slice(0, end).toString();
        buffer = buffer.slice(end + 4);
        const key = /sec-websocket-key:\s*(\S+)/i.exec(head)?.[1];
        if (!key) { socket.destroy(); return; }
        const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        conn = connect(o => { if (!socket.destroyed) socket.write(frame(1, Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)))); });
        mark('connection_opened');
      }
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15, masked = buffer[1] & 128;
        let len = buffer[1] & 127, at = 2;
        if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); at = 4; }
        else if (len === 127) { if (buffer.length < 10) return; len = Number(buffer.readBigUInt64BE(2)); at = 10; }
        if (masked) { if (buffer.length < at + 4) return; }
        const mask = masked ? buffer.slice(at, at + 4) : null;
        const start = masked ? at + 4 : at;
        if (buffer.length < start + len) return;
        const payload = Buffer.from(buffer.slice(start, start + len));
        buffer = buffer.slice(start + len);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        if (opcode === 1) conn.onLine(payload.toString());
        else if (opcode === 8) socket.end(frame(8, Buffer.alloc(0)));
        else if (opcode === 9) socket.write(frame(10, payload));
      }
    });
    let closed = false;
    const gone = () => { if (conn && !closed) { closed = true; conn.close(); mark('connection_closed'); } };
    socket.on('close', gone);
    socket.on('error', gone);
  });
  server.listen(socketPath, () => fs.chmodSync(socketPath, 0o600));
  const stop = () => { try { fs.unlinkSync(socketPath); } catch {} process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { serve, listenUrl };
