// Actual deploy CLI against private sockets/executables. No real build or owner state.
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync('/private/tmp') ? '/private/tmp' : os.tmpdir(), 'ovs-dp-')));
const deploy = path.resolve(__dirname, '../../scripts/deploy');
const servers = [];
const children = new Set();
function executable(file, source, interpreter = process.execPath) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!' + interpreter + '\n' + source, { mode: 0o700 });
}
async function scenario(name, active, options = [], artifact = false, lockBusy = false) {
  const dir = path.join(root, name), home = path.join(dir, 'home'), bin = path.join(dir, 'bin');
  fs.mkdirSync(home, { recursive: true });
  const socket = path.join(dir, 'production.sock'), marker = path.join(dir, 'build.log');
  const calls = [];
  const server = net.createServer(connection => {
    connection.on('error', () => {});
    let buffer = '';
    connection.on('data', data => {
      buffer += data;
      if (!buffer.includes('\n')) return;
      const request = JSON.parse(buffer.split('\n')[0]);
      calls.push(request.method);
      const answer = request.method === 'hello' ? { result: { protocol: 1, pid: 1, instance: null } } : active(calls.filter(method => method === 'run.active').length);
      connection.end(JSON.stringify({ id: request.id, ...answer }) + '\n');
    });
  });
  if (active) { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); }); servers.push(server); }
  const extensions = path.join(process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Overseer') : path.join(home, 'data/overseer'), 'bin');
  // Preserve the real deploy CLI and socket boundary; this path/version responder is inert.
  const shellQuote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
  executable(path.join(extensions, `overseerd-${process.platform}-${process.arch}`), `if [ "$1" = socket-path ]; then printf '%s\\n' ${shellQuote(socket)}; else printf '%s\\n' 'overseerd fixture'; fi`, '/bin/sh');
  executable(path.join(bin, 'git'), `require('fs').appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2))+'\\n'); process.exit(97);`);
  executable(path.join(bin, 'code'), `throw Error('installation must never run in this preflight test');`);
  if (artifact) executable(path.join(bin, 'unzip'), `
    const fs = require('fs'), path = require('path');
    const args = process.argv.slice(2), target = args[args.indexOf('-d') + 1];
    fs.appendFileSync(${JSON.stringify(marker)}, 'private artifact inspection\\n');
    const file = path.join(target, 'extension/bin/overseerd-' + process.platform + '-' + process.arch);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '#!' + process.execPath + '\\nconsole.log("overseerd 0.1.0 (protocol 1, build fixture)");', { mode: 0o700 });
  `);

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OVERSEER_') && key !== 'OVERSEERD'));
  Object.assign(env, { HOME: home, XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), PATH: bin + path.delimiter + process.env.PATH, OVERSEER_CODE: path.join(bin, 'code'), OVERSEER_DEPLOY_CACHE: path.join(dir, 'cache') });
  const lockDir = path.join(process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Overseer') : path.join(home, 'data/overseer'), 'deploys');
  let release;
  if (lockBusy) { fs.mkdirSync(lockDir, { recursive: true }); release = require('../../scripts/deploy-lock').acquire(path.join(lockDir, 'install.lock')); assert.ok(release); }
  const result = await new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, [deploy, '--repo', dir, '--no-fetch', '--yes', ...(artifact ? ['--vsix', path.join(dir, 'private.vsix')] : []), ...options], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let stdout = '', stderr = '';
    child.stdout.on('data', data => stdout += data);
    child.stderr.on('data', data => stderr += data);
    const timer = setTimeout(() => { child.kill(); reject(Error('private deploy preflight timed out: ' + JSON.stringify({ name, calls, preparation: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null, stdout, stderr })));  }, 8000);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); children.delete(child); resolve({ code, stdout, stderr }); });
  });
  if (release) release();
  if (active) { await new Promise(resolve => server.close(resolve)); servers.splice(servers.indexOf(server), 1); }
  return { ...result, built: fs.existsSync(marker), historyWritten: fs.existsSync(path.join(process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Overseer') : path.join(home, 'data/overseer'), 'deploys/history.json')), calls };
}
(async () => {
  let failures = 0;
  async function check(name, fn) { try { await fn(); console.log('ok', name); } catch (error) { failures++; console.error('FAIL', name, error.message); } }
  await check('active runs defer before touching the build', async () => {
    const result = await scenario('active', () => ({ result: [{ id: 'private-active' }] }), ['--no-wait']);
    assert.equal(result.code, 3, result.stderr); assert.equal(result.built, false); assert.match(result.stderr, /active.*nothing was changed/s);
  });
  await check('an active-run RPC error cannot mean idle', async () => {
    const result = await scenario('rpc-error', () => ({ error: { message: 'private fixture unavailable' } }), ['--no-wait']);
    assert.equal(result.built, false, result.stderr); assert.equal(result.code, 1); assert.match(result.stderr, /could not determine.*active runs/i);
  });
  await check('malformed active-run state cannot mean idle', async () => {
    const result = await scenario('malformed', () => ({ result: {} }), ['--no-wait']);
    assert.equal(result.built, false, result.stderr); assert.equal(result.code, 1); assert.match(result.stderr, /invalid active-run/i);
  });
  await check('idle production reaches the deliberately stopped build', async () => {
    const result = await scenario('idle', () => ({ result: [] }), ['--no-wait']);
    assert.equal(result.built, true); assert.equal(result.code, 1); assert.match(result.stderr, /git.*failed/s);
  });
  await check('a stopped production daemon can reach the build', async () => {
    const result = await scenario('stopped', null, ['--no-wait']);
    assert.equal(result.built, true); assert.equal(result.code, 1);
  });
  await check('wait mode waits for idle before the build', async () => {
    const result = await scenario('wait', count => ({ result: count === 1 ? [{ id: 'private-active' }] : [] }), ['--wait', '1', '--poll', '1']);
    assert.equal(result.built, true); assert.equal(result.calls.filter(method => method === 'run.active').length, 2); assert.match(result.stderr, /waiting for quiet/);
  });
  await check('a run starting during artifact preparation still defers installation', async () => {
    const result = await scenario('became-active', count => ({ result: count === 1 ? [] : [{ id: 'new-private-run' }] }), ['--no-wait'], true);
    assert.equal(result.code, 3, result.stderr); assert.equal(result.built, true);
    assert.equal(result.calls.filter(method => method === 'run.active').length, 2);
    assert.equal(result.historyWritten, false); assert.match(result.stderr, /active.*nothing was changed/s);
  });
  await check('manual and unattended deploys share the same exclusive lock', async () => {
    const result = await scenario('locked', () => ({ result: [] }), ['--no-wait'], false, true);
    assert.equal(result.code, 4, result.stderr); assert.equal(result.built, false); assert.deepEqual(result.calls, []);
  });
  process.exitCode = failures ? 1 : 0;
})().finally(async () => {
  for (const child of children) child.kill();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  fs.rmSync(root, { recursive: true, force: true });
}).catch(error => { console.error(error); process.exitCode = 1; });
