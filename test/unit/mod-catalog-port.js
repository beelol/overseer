// The catalog parent waits for the port file to exist. Pause its writer immediately after
// creation, as can happen under load. No network listener or daemon is needed for this test.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-catalog-port-'));
const portFile = path.join(dir, 'port');
const server = { listen(_port, _host, ready) { ready(); }, address: () => ({ port: 41235 }) };
const writer = {
  writeFileSync(file, contents) {
    fs.writeFileSync(file, '');
    assert(!fs.existsSync(portFile), 'the port file is visible before its contents are ready');
    fs.writeFileSync(file, contents);
  },
  renameSync: fs.renameSync,
};
try {
  vm.runInNewContext(fs.readFileSync(require.resolve('../ui/static-files.js'), 'utf8'), {
    require: id => ({ http: { createServer: () => server }, fs: writer, path })[id],
    process: { argv: ['node', 'static-files.js', dir, portFile] }, setInterval() {},
  });
  assert.equal(fs.readFileSync(portFile, 'utf8'), String(server.address().port));
  console.log('PASS the catalog fixture publishes only its complete port');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
