// Client for the overseerd local protocol (newline-delimited JSON over a Unix socket).
// Keeps one connection, reconnects (starting the daemon if needed) and resumes the
// event stream from the last seen cursor so reconnects neither drop nor duplicate events.
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { EventEmitter } = require('events');

// Production never points at a dev version (AC-212). Everything dev is marked: a dev daemon runs
// with OVERSEER_INSTANCE=dev-<name> and reports it in `hello`, and dev binaries carry this file.
const DEV_MARKER = 'overseer-dev-instance';
// Variables that point a daemon at another instance: production ignores them (a terminal where a
// dev daemon was set up, or a launcher, can leak them into VS Code's environment).
const LEAKY = ['OVERSEER_HOME', 'OVERSEER_SOCKET', 'OVERSEER_INSTANCE'];

/** The dev daemon a binary is marked with (the file next to it), or null. */
function devMarker(binary) {
  try { return fs.readFileSync(path.join(path.dirname(binary), DEV_MARKER), 'utf8').trim() || 'dev'; } catch { return null; }
}

/** The environment production runs daemon commands with: the leaky variables removed. */
function productionEnv(env = process.env) {
  const out = { ...env };
  for (const key of LEAKY) delete out[key];
  return out;
}

// Match the broker's UTF-8 limit, including the ellipsis when truncating.
function desktopResult(status, message) {
  const bytes = Buffer.from(String(message));
  if (bytes.length <= 8192) return { status, message: bytes.toString() };
  let end = 8189;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return { status, message: bytes.toString('utf8', 0, end) + '…' };
}

class DaemonClient extends EventEmitter {
  /** opts.production: the shared standalone app (its connection says so); opts.env: the base environment;
   *  opts.pin: { socket, instance } from a dev profile's settings (never honoured in production, AC-209). */
  constructor(binary, log, opts = {}) {
    super();
    // Nine visible Agent views can each own Audit and optional Chat feeds, plus window services.
    this.setMaxListeners(64);
    this.binary = binary;
    this.log = log;
    this.desktopOpen = opts.desktopOpen;
    this.production = !!opts.production;
    this.env = this.production ? productionEnv(opts.env || process.env) : (opts.env || process.env);
    this.refusal = null;
    this.pin = !this.production && opts.pin && opts.pin.socket ? { socket: opts.pin.socket, instance: opts.pin.instance || '' } : null;
    this.nextId = 1;
    this.pending = new Map();
    this.cursor = 0;
    this.connected = false;
    this.disposed = false;
    this.buffer = '';
    this.seen = new Set();
    this.live = false;
  }

  /** Production never starts or asks a daemon binary marked dev. */
  checkBinary() {
    if (!this.production) return;
    const marker = devMarker(this.binary);
    if (marker) throw new Error(`Refusing ${this.binary}: it is a dev build (${marker}). The installed Overseer only runs its own daemon; clear overseer.daemonPath, and use scripts/dev code for dev daemons.`);
  }

  /** Said when a pinned dev daemon is not running: it is never started or replaced from here. */
  notRunning() {
    const name = (this.pin.instance || '').replace(/^dev-/, '') || '<name>';
    return `Dev daemon ${this.pin.instance || '(unnamed)'} is not running (socket ${this.pin.socket}). Start it with scripts/dev up --name ${name}.`;
  }

  socketPath() {
    if (this.pin) return this.pin.socket;
    if (!this._socket) {
      this.checkBinary();
      this._socket = execFileSync(this.binary, ['socket-path'], { encoding: 'utf8', env: this.env }).trim();
    }
    return this._socket;
  }

  async start() {
    this.stopped = false;
    for (let attempt = 0; attempt < 50 && !this.disposed; attempt++) {
      try { await this.connect(); return; } catch (error) {
        if (this.refusal) throw error;
        if (this.pin) {
          if (attempt >= 9) { this.say(this.notRunning()); throw new Error(this.notRunning()); }
        } else if (attempt === 0) this.spawnDaemon();
        await new Promise(r => setTimeout(r, 200));
      }
    }
    throw new Error('Could not connect to overseerd.');
  }

  /** A pinned instance that is down is said once per outage ('unreachable'). */
  say(message) {
    if (this.unreachableSaid) return;
    this.unreachableSaid = true;
    this.emit('unreachable', message);
  }

  spawnDaemon() {
    if (this.pin) throw new Error(this.notRunning());
    if (!fs.existsSync(this.binary)) throw new Error(`overseerd not found at ${this.binary}`);
    this.checkBinary();
    this.log(`starting daemon ${this.binary}`);
    // Detached: the daemon must outlive this window.
    const child = spawn(this.binary, ['serve'], { detached: true, stdio: 'ignore', env: this.env });
    child.unref();
  }

  connect() {
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath());
      let opened = false, ready = false;
      socket.setEncoding('utf8');
      socket.on('connect', () => {
        opened = true; this.socket = socket; this.buffer = '';
        // Until the replay of missed events ends, events are history, not news.
        this.live = false;
        // Identify as a VS Code window: the daemon notifies when the last one closes while agents run.
        // Its answer says which daemon this is: production refuses a dev daemon (AC-212).
        this.request('hello', { client: 'vscode', ...(this.desktopOpen ? { desktop_open: 1 } : {}) }).then(hello => {
          const refusal = this.refuse(hello || {});
          if (refusal) {
            this.refusal = refusal; this.log(refusal);
            this.emit('refused', refusal);
            socket.destroy(); reject(new Error(refusal)); return;
          }
          ready = true; this.connected = true; this.unreachableSaid = false; this.stopped = false;
          this.log('connected to daemon');
          this.emit('connected');
          this.request('events.subscribe', { after: this.cursor }).catch(e => this.log('subscribe failed: ' + e.message));
          // Voice Mode's live channel (state, levels, words in progress): never stored by the daemon.
          this.request('voice.subscribe', {}).catch(e => this.log('voice subscribe failed: ' + e.message));
          // Overseer's reply as it is written: live, never stored.
          this.request('overseer.stream.subscribe', {}).catch(e => this.log('overseer stream subscribe failed: ' + e.message));
          resolve();
        }, e => { this.log('hello failed: ' + e.message); reject(e); });
      });
      socket.on('data', chunk => this.onData(chunk));
      socket.on('error', error => { if (!opened) reject(error); });
      socket.on('close', () => {
        if (!opened) return;
        if (this.refusal || !ready) {
          // Refused, or closed before it said who it is: the caller's retry decides what next.
          this.socket = undefined; this.connected = false;
          for (const { reject: fail } of this.pending.values()) fail(Object.assign(new Error('Daemon connection lost.'), { code: 'DAEMON_DISCONNECTED' }));
          this.pending.clear();
          return;
        }
        this.connected = false; this.socket = undefined;
        for (const { reject: fail } of this.pending.values()) fail(Object.assign(new Error('Daemon connection lost.'), { code: 'DAEMON_DISCONNECTED' }));
        this.pending.clear();
        this.emit('disconnected');
        // A deliberate "Stop Agents and Daemon" (from any window) must not respawn the daemon.
        // A pinned dev window keeps waiting for its instance (it never starts one).
        // It still reconnects when a daemon comes back (a deploy stops it the same way and starts
        // the new one); it only never starts one itself.
        if (this.stopped && !this.pin) { this.emit('stopped'); this.awaitReturn(); return; }
        if (!this.disposed && !this.restarting) this.reconnectLater();
      });
    }).finally(() => { this.connecting = undefined; });
    return this.connecting;
  }

  /** Why this daemon must not be used, or null. */
  refuse(hello) {
    if (this.pin && hello.instance !== this.pin.instance) return `Pinned to dev daemon ${this.pin.instance}, but the daemon at ${this.pin.socket} is ${hello.instance ? 'dev daemon ' + hello.instance : 'not a dev daemon'}; refusing it.`;
    if (this.production && hello.instance) return `The installed Overseer refuses to use dev daemon ${hello.instance} (socket ${this.socketPath()}). Dev daemons are for dev VS Code profiles (scripts/dev code); production uses only the standard daemon.`;
    return null;
  }

  async reconnect() {
    if (this.disposed || this.restarting) return;
    this.restarting = true;
    clearTimeout(this.retry);
    try {
      const socket = this.connected && this.socket;
      if (socket) {
        await new Promise(resolve => {
          socket.once('close', resolve);
          socket.destroy();
        });
      }
      if (!this.disposed) await this.start();
    } finally {
      this.restarting = false;
      if (!this.connected) this.reconnectLater();
    }
  }

  /** After a stop: connect again once some daemon answers, never starting one. */
  awaitReturn() {
    clearTimeout(this.retry);
    this.retry = setTimeout(async () => {
      if (this.disposed || this.connected || !this.stopped) return;
      try { await this.connect(); } catch { this.awaitReturn(); }
    }, 2000);
  }

  reconnectLater() {
    if (this.refusal || this.disposed || this.restarting || this.connected) return;
    clearTimeout(this.retry);
    this.retry = setTimeout(async () => {
      if (this.disposed || this.restarting || this.connected) return;
      try { await this.connect(); } catch {
        if (this.refusal || this.disposed || this.restarting || this.connected) return;
        try { this.spawnDaemon(); } catch (e) { this.log(e.message); if (this.pin) this.say(e.message); }
        this.reconnectLater();
      }
    }, 1000);
  }

  onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index); this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { this.log('bad line from daemon'); continue; }
      if (msg.method === 'event') {
        const event = msg.params;
        if (event.seq <= this.cursor) continue; // replay overlap: never apply twice
        this.cursor = event.seq;
        if (event.kind === 'daemon_stopping') this.stopped = true;
        this.emit('event', event);
      } else if (msg.method === 'desktop_open' && this.desktopOpen) {
        const socket = this.socket;
        Promise.resolve().then(() => {
          if (socket !== this.socket || !this.connected || this.refusal) throw new Error('Desktop host is not connected to the requested daemon; no launch was attempted.');
          if (!Number.isSafeInteger(msg.params.expires_ms) || Date.now() >= msg.params.expires_ms) throw new Error('Desktop launch request expired before delivery; no launch was attempted.');
          return this.desktopOpen(msg.params.request, msg.params.expires_ms);
        }).then(
          result => desktopResult('accepted', result),
          error => desktopResult('failed', error.message || error)
        ).then(result => {
          if (socket !== this.socket) return;
          return this.request('desktop.open.result', { request_id: msg.params.id, result });
        }).catch(error => this.log('desktop open result: ' + error.message));
      } else if (msg.method === 'resync') {
        this.log('event stream lagged; resubscribing from cursor ' + this.cursor);
        this.request('events.subscribe', { after: this.cursor }).catch(() => {});
      } else if (msg.method === 'replayed') {
        this.live = true;
        this.emit('replayed', msg.params);
      } else if (msg.method === 'voice') {
        this.emit('voice', msg.params);
      } else if (msg.method === 'overseer_partial') {
        this.emit('overseer_partial', msg.params);
      } else if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(Object.assign(new Error(msg.error.message || msg.error.code), { code: msg.error.code, data: msg.error.data })); else resolve(msg.result);
      }
    }
  }

  waitConnected(timeout = 15000) {
    if (this.connected) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.off('connected', done); reject(new Error('Timed out connecting to overseerd.')); }, timeout);
      const done = () => { clearTimeout(timer); resolve(); };
      this.once('connected', done);
    });
  }

  request(method, params = {}) {
    if (!this.socket) return Promise.reject(Object.assign(new Error('Not connected to overseerd.'), { code: 'DAEMON_DISCONNECTED' }));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  dispose() {
    this.disposed = true; clearTimeout(this.retry);
    this.socket?.destroy();
  }
}

/** Production's own home (scripts/deploy): the daemon beside the data, outside any extension or app. */
function productionHomeDaemon(home = os.homedir(), platform = process.platform, arch = process.arch, env = process.env) {
  const data = platform === 'darwin' ? path.join(home, 'Library/Application Support/Overseer') : path.join(env.XDG_DATA_HOME || path.join(home, '.local/share'), 'overseer');
  return path.join(data, 'bin', `overseerd-${platform}-${arch}`);
}

/** The daemon to start: a configured one; for production, the one in production's home once deployed
 *  there (VS Code and the shared Overseer app then never flip between their bundled copies); else the bundled one. */
function resolveBinary(context, configured, { production = false, home = os.homedir() } = {}) {
  if (configured) return configured;
  if (production) { const own = productionHomeDaemon(home); if (fs.existsSync(own)) return own; }
  const bundled = path.join(context.extensionPath, 'bin', `overseerd-${process.platform}-${process.arch}`);
  if (fs.existsSync(bundled)) return bundled;
  return path.join(context.extensionPath, 'bin', 'overseerd');
}

module.exports = { DaemonClient, resolveBinary, productionHomeDaemon, devMarker, productionEnv, DEV_MARKER, LEAKY };
