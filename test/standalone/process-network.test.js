// Lifetime process-tree network record: classification rules, and on macOS a live check that a
// grandchild living for milliseconds is recorded while an untracked process is not.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const processNetwork = require('./process-network');

const APP = '/private/tmp/standalone-x/Overseer.app';
const proc = (upid, pid, ppid, file, argv = [file]) => ({ event: 'process', via: 'child', pid, ppid, upid, path: file, argv, ms: 1 });
const socket = (source, upid, pid, provider, remote, extra = {}) => ({ event: 'socket', source, upid, pid, eupid: 0, epid: 0, processName: 'p', provider, local: '192.168.1.5:5000', remote, state: '', ifname: 'en0', rxBytes: 10, txBytes: 10, ms: 2, ...extra });

test('every off-host destination must map to an allowed host; DNS, loopback and local-only sockets are separated', () => {
  const events = [
    proc(1, 10, 9, '/usr/local/bin/node'),
    proc(2, 11, 1, APP + '/Contents/MacOS/Overseer'),
    proc(3, 12, 11, APP + '/Contents/Frameworks/Overseer Helper.app/Contents/MacOS/Overseer Helper', ['h', '--type=utility', '--utility-sub-type=network.mojom.NetworkService']),
    proc(4, 13, 11, APP + '/Contents/Frameworks/Overseer Helper (Plugin).app/Contents/MacOS/Overseer Helper (Plugin)', ['h', '/tmp/f/extensions/x/server.js', '--node-ipc']),
    proc(5, 14, 10, '/tmp/b/overseerd-darwin-arm64', ['overseerd', 'serve']),
    socket(1, 3, 12, 'TCP', '151.101.1.242:443'),
    socket(2, 4, 13, 'TCP', '203.0.113.9:443'),
    socket(3, 3, 12, 'UDP', '192.168.1.1:53'),
    socket(4, 5, 14, 'TCP', '127.0.0.1:4000'),
    socket(5, 5, 14, 'UDP', '0.0.0.0:0', { txBytes: 40 }),
    socket(6, 2, 11, 'TCP', '0.0.0.0:0', { txBytes: 0 }),
  ];
  for (const e of events) if (e.event === 'process') e.ms = 1;
  events.push({ event: 'exit', pid: 13, upid: 4, ms: 3 }, { event: 'stopped', sourcesSeen: 50, trackedProcesses: 5, lineageErrors: 0, ms: 4 });
  const r = processNetwork.analyze(events, { driverUpid: 1, app: APP, ipHosts: new Map([['151.101.1.242', new Set(['open-vsx.org'])]]), allowedHosts: ['open-vsx.org'], resolvers: new Set(['192.168.1.1']) });
  assert.deepEqual(r.roles, ['daemon', 'extension-process', 'main', 'network-service', 'test-driver']);
  assert.equal(r.destinations.find(d => d.remote === '151.101.1.242:443').allowed, true);
  assert.deepEqual(r.unexpected.map(d => [d.role, d.remote]), [['extension-process', '203.0.113.9:443']]);
  assert.deepEqual(r.unconnectedUdp.map(d => d.role), ['daemon']);
  assert.equal(r.dnsResolverQueries[0].remote, 'configured system DNS resolver:53');
  assert.equal(r.loopbackFlows, 1);
  assert.equal(r.localOnlySockets, 1);
  assert(!JSON.stringify(r).includes('192.168.1.'), 'local and resolver addresses are never exported');
  const clean = processNetwork.sanitize([...events, proc(6, 15, 10, '/usr/bin/open', ['open', '--env', 'USER=someone'])], { resolvers: new Set(['192.168.1.1']), home: '/tmp/b' });
  assert(!JSON.stringify(clean).includes('someone'), 'environment values are not exported');
  assert(!JSON.stringify(clean).includes('192.168.1.') && !JSON.stringify(clean).includes('/tmp/b/'), 'exported raw events drop local, resolver and home paths');
  assert(clean.some(e => e.remote === '203.0.113.9:443'), 'remote destinations stay in the raw export');
  const [, exited] = processNetwork.verdicts(r, ['main']);
  assert.equal(exited[1], false, 'a tracked process that never exited fails the record');
});

test('live: a millisecond grandchild is recorded with its sockets; an untracked process is not', { skip: process.platform !== 'darwin' }, async () => {
  const root = fs.mkdtempSync('/private/tmp/ovs-ui-');
  fs.writeFileSync(path.join(root, '.ovs-test-run'), JSON.stringify({ run: null, pid: process.pid }));
  const probe = path.join(root, 'probe.js');
  // Forks a grandchild that opens a loopback listener, connects and exits at once.
  fs.writeFileSync(probe, `const cp=require('child_process'),net=require('net');
if(process.argv[2]==='leaf'){const s=net.createServer(c=>c.end()).listen(0,'127.0.0.1',()=>{const c=net.connect(s.address().port,'127.0.0.1',()=>{c.end();s.close();setImmediate(()=>process.exit(0));});});}
else cp.fork(__filename,['leaf']).on('exit',()=>process.exit(0));`);
  let recorder;
  try {
    recorder = await processNetwork.start(root);
    const outsider = cp.spawn(process.execPath, [probe, 'leaf'], { stdio: 'ignore' });
    const child = cp.spawn(process.execPath, [probe], { stdio: 'ignore' });
    await recorder.track(child.pid);
    await Promise.all([new Promise(r => child.once('exit', r)), new Promise(r => outsider.once('exit', r))]);
    await new Promise(r => setTimeout(r, 400));
    const r = await processNetwork.record(recorder, { driverUpid: -1, app: '/nonexistent', allowedHosts: [], netlog: null });
    const leaf = r.processes.find(p => p.ppid === child.pid);
    assert(leaf, 'grandchild recorded through fork events');
    assert.notEqual(leaf.exitMs, null);
    assert(r.loopbackFlows >= 1, 'the grandchild loopback connection is recorded');
    assert(!r.processes.some(p => p.pid === outsider.pid), 'untracked process is not recorded');
    assert.deepEqual(r.unexpected, []);
  } finally {
    await recorder?.stop().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});
