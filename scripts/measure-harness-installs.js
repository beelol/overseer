// Measures pinned-tool install times on a release overseerd with a local stand-in registry:
// cold (fresh data folder: pnpm, advisories, downloads, install) and warm (pnpm and the verified
// tarballs kept, the tools' folders removed: the repair path). Fixture tarballs of the real
// packages' download sizes (incompressible), so unpacked sizes are smaller than the real ones.
const fs = require('fs'), path = require('path'), http = require('http'), zlib = require('zlib'), crypto = require('crypto'), cp = require('child_process'), os = require('os');
const [bin, pnpmArchive] = process.argv.slice(2);
const MB = 1024 * 1024;
const SIZES = { codex: 102 * MB, claude: 90 * MB, opencode: 37 * MB }; // approx. download sizes
const files = new Map([['/github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-arm64.tar.gz', fs.readFileSync(pnpmArchive)],
  ['/registry.npmjs.org/-/npm/v1/security/advisories/bulk', Buffer.from('{}')]]);
const tarEntries = entries => {
  const blocks = [];
  for (const [name, data, mode] of entries) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 100); h.write(mode.toString(8).padStart(7, '0') + '\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]), { level: 1 });
};
const pins = { schema: 2, tools: {} };
for (const [tool, version, reports, binary] of [['codex', '0.165.0-alpha.1.2', 'codex-cli 0.165.0-alpha.1.2', 'vendor/bin/codex'], ['claude', '2.1.311', '2.1.311 (Claude Code)', 'claude'], ['opencode', '1.15.13', '1.15.13', 'bin/opencode']]) {
  const name = `@fixture/${tool}-darwin-arm64`;
  const script = Buffer.from(`#!/bin/sh\nif [ "$1" = --version ]; then echo '${reports}'; exit 0; fi\nexit 0\n`);
  const bytes = tarEntries([['package/package.json', Buffer.from(JSON.stringify({ name, version, os: ['darwin'], cpu: ['arm64'] })), 0o644], [`package/${binary}`, script, 0o755], ['package/payload.bin', crypto.randomBytes(SIZES[tool]), 0o644]]);
  const url = `/registry.npmjs.org/${name}/-/${tool}-darwin-arm64-${version}.tgz`;
  files.set(url, bytes);
  pins.tools[tool] = { name: tool, version, reports, platforms: { 'darwin-arm64': { package: name, package_version: version, integrity: 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64'), binary, os: 'darwin', cpu: 'arm64' } } };
}
const server = http.createServer((req, res) => { req.resume(); const b = files.get(req.url.split('?')[0]); if (!b) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-length': b.length }); res.end(b); });
server.listen(0, '127.0.0.1', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-measure-'));
  const home = path.join(root, 'home'); fs.mkdirSync(home);
  const pinsFile = path.join(root, 'pins.json'); fs.writeFileSync(pinsFile, JSON.stringify(pins));
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, OVERSEER_HOME: home, OVERSEER_TEST_HARNESS_PINS: pinsFile,
    OVERSEER_TEST_URL_BASE: `http://127.0.0.1:${server.address().port}`, OVERSEER_TEST_GITHUB_BASE: path.join(root, 'github'),
    OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off', OVERSEER_GATEWAY_MDNS: 'off', OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off', OVERSEER_GEMINI_PATH: '/nonexistent' };
  const ctl = m => JSON.parse(cp.execFileSync(bin, ['ctl', m, '{}'], { env, encoding: 'utf8' }).split('\n')[0]).result;
  const run = async label => {
    const started = Date.now();
    const d = cp.spawn('nice', ['-n', '20', bin, 'serve'], { env, stdio: 'ignore' });
    for (;;) { try { const t = ctl('harness.pins').tools; if (t.every(x => x.state === 'installed' || x.state === 'failed')) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
    const total = Date.now() - started;
    const out = { label, total_ms: total, tools: {} };
    for (const tool of ['codex', 'claude', 'opencode']) {
      const r = JSON.parse(fs.readFileSync(path.join(home, 'harnesses', tool, pins.tools[tool].version, 'receipt.json'), 'utf8'));
      out.tools[tool] = { duration_ms: r.duration_ms, phases_ms: r.phases_ms };
    }
    try { cp.execFileSync(bin, ['ctl', 'daemon.shutdown', '{}'], { env }); } catch {}
    await new Promise(r => d.on('exit', r));
    console.log(JSON.stringify(out));
  };
  await run('cold');
  fs.rmSync(path.join(home, 'harnesses'), { recursive: true, force: true });
  await run('warm (pnpm and verified tarballs kept)');
  server.close(); fs.rmSync(root, { recursive: true, force: true });
});
