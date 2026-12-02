// Overseer's catalog mods live in their own GitHub repositories (AC-329), and none of their content
// is in Overseer's. Scenario daemons fetch synthetic stand-ins instead (fixtures/mods/catalog-manifests.json
// and fixtures/mods/catalog/<id>, one repository per mod tagged v1.0.0 under
// beelol/overseer-mod-<id>), with a catalog naming their commits and fingerprints, exactly as the
// daemon's own tests do (daemon/tests/common). Built once per process; removed when it exits.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

let built, servedDir;
function catalogEnv() {
  if (built) return built;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-ui-catalog-'));
  process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
  const base = path.join(root, 'github');
  const source = path.join(__dirname, '../../fixtures/mods/catalog');
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commitAll = (dir, message) => { run(dir, 'init', '-q', '-b', 'main'); run(dir, 'add', '-A'); run(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message); return run(dir, 'rev-parse', 'HEAD'); };
  // Upstream repositories recipes read from, at stand-in commits the recipes are pointed at.
  const manifests = JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures/mods/catalog-manifests.json'), 'utf8'));
  const upstream = [['t3dotgg/tstack', 'fixtures/mods/upstream/tstack']].map(([name, from]) => {
    const dir = path.join(base, `${name}.git`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.cpSync(path.join(__dirname, '../..', from), dir, { recursive: true });
    return [name, commitAll(dir, 'feat: upstream stand-in')];
  });
  const binary = process.env.OVERSEERD || path.join(__dirname, '../../target/debug/overseerd');
  // Release files recipes download, served on loopback: the fixture filter built from
  // fixtures/mods/rtk-standin.c at RTK's release path, and a stand-in file at Node's (no scenario builds it).
  const served = path.join(root, 'served'); servedDir = served;
  const filter = path.join(root, 'rtk-standin');
  execFileSync('cc', ['-O2', '-o', filter, path.join(__dirname, '../../fixtures/mods/rtk-standin.c')]);
  const nodeStandIn = path.join(root, 'node-standin');
  fs.writeFileSync(nodeStandIn, '#!/bin/sh\n# test stand-in for node\n');
  const releases = [['github.com/rtk-ai/rtk/releases/download/v0.51.0/rtk-aarch64-apple-darwin.tar.gz', 'rtk', filter],
    ['nodejs.org/dist/v24.22.2/node-v24.22.2-darwin-arm64.tar.gz', 'node-v24.22.2-darwin-arm64/bin/node', nodeStandIn]].map(([url, member, from]) => {
    const stage = path.join(root, 'stage', member);
    fs.mkdirSync(path.dirname(stage), { recursive: true });
    fs.copyFileSync(from, stage);
    fs.chmodSync(stage, 0o755);
    const file = path.join(served, url);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    execFileSync('tar', ['czf', file, '-C', path.join(root, 'stage'), member]);
    return [`https://${url}`, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
  });
  const portFile = path.join(root, 'port');
  const server = require('child_process').spawn(process.execPath, [path.join(__dirname, 'static-files.js'), served, portFile], { stdio: 'ignore' });
  // Unreferenced: the catalog's server must not keep the scenario (or unit) process alive after it ends.
  server.unref();
  process.on('exit', () => { try { server.kill(); } catch {} });
  const waitUntil = Date.now() + 10000;
  while (!fs.existsSync(portFile) && Date.now() < waitUntil) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  const urlBase = `http://127.0.0.1:${fs.readFileSync(portFile, 'utf8')}`;
  const entries = Object.keys(manifests).sort().map(id => {
    const dir = path.join(base, 'beelol', `overseer-mod-${id}.git`);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(path.join(source, id))) fs.cpSync(path.join(source, id), dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'mod.toml'), manifests[id]);
    const text = fs.readFileSync(path.join(dir, 'mod.toml'), 'utf8');
    const pinned = upstream.find(([name]) => text.includes(`github = "${name}"`));
    if (pinned) fs.writeFileSync(path.join(dir, 'mod.toml'), text.split('\n').map(l => l.startsWith('commit = "') ? `commit = "${pinned[1]}"` : l).join('\n'));
    const release = releases.find(([url]) => text.includes(`url = "${url}"`));
    if (release) { const current = fs.readFileSync(path.join(dir, "mod.toml"), "utf8"); fs.writeFileSync(path.join(dir, "mod.toml"), current.split("\n").map(l => l.startsWith("sha256 = \"") ? `sha256 = "${release[1]}"` : l).join("\n")); }
    commitAll(dir, 'feat: fixture stand-in');
    run(dir, 'tag', 'v1.0.0');
    const manifestText = fs.readFileSync(path.join(dir, 'mod.toml'), 'utf8');
    if (/^schema_version = 3/m.test(manifestText)) {
      // A recipe: its lock and fingerprint as the daemon computes them, from these stand-ins.
      const plain = path.join(root, 'plain', id);
      fs.mkdirSync(plain, { recursive: true });
      if (fs.existsSync(path.join(source, id))) fs.cpSync(path.join(source, id), plain, { recursive: true });
      fs.writeFileSync(path.join(plain, 'mod.toml'), manifestText);
      const lock = JSON.parse(execFileSync(binary, ['mod-lock', plain], { encoding: 'utf8', env: { ...process.env, OVERSEER_TEST_GITHUB_BASE: base, OVERSEER_TEST_URL_BASE: urlBase } }));
      return { id, repo: `github.com/beelol/overseer-mod-${id}`, ref: 'v1.0.0', commit: run(dir, 'rev-parse', 'HEAD'),
        fingerprint: lock.fingerprint, files: lock.files };
    }
    const hash = crypto.createHash('sha256');
    const files = run(dir, 'ls-files', '-z').split('\0').filter(Boolean).sort().map(p => {
      const bytes = fs.readFileSync(path.join(dir, p));
      const len = n => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
      hash.update(len(Buffer.byteLength(p))); hash.update(p); hash.update(len(bytes.length)); hash.update(bytes);
      return { path: p, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
    });
    return { id, repo: `github.com/beelol/overseer-mod-${id}`, ref: 'v1.0.0', commit: run(dir, 'rev-parse', 'HEAD'),
      fingerprint: hash.digest("hex"), files };
  });
  const catalog = path.join(root, 'catalog.json');
  fs.writeFileSync(catalog, JSON.stringify(entries));
  built = { OVERSEER_TEST_GITHUB_BASE: base, OVERSEER_TEST_MOD_CATALOG: catalog, OVERSEER_TEST_URL_BASE: urlBase };
  return built;
}
/** The folder the stand-in release server serves (after catalogEnv), for scenarios that add files. */
function served() { catalogEnv(); return servedDir; }
module.exports = { catalogEnv, served };
