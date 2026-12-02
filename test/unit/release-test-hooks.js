// scripts/release/test-hooks-check: a release artifact may not be a test build (AC-330).
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tool = path.join(__dirname, '../../scripts/release/test-hooks-check');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-release-hooks-'));
const run = (...args) => cp.spawnSync('python3', [tool, ...args], { encoding: 'utf8' });
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok   ${name}`); };
try {
  const release = path.join(dir, 'release/overseerd-darwin-arm64');
  const test = path.join(dir, 'test/overseerd-darwin-arm64');
  fs.mkdirSync(path.dirname(release)); fs.mkdirSync(path.dirname(test));
  fs.writeFileSync(release, Buffer.from('\x7fELF synthetic release daemon OVERSEER_HOME'));
  fs.writeFileSync(test, Buffer.from('\x7fELF synthetic daemon OVERSEER_TEST_SYSTEM_HOME'));
  check('a release daemon passes', () => {
    const r = run(release);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /test-hooks: 1 daemon binaries, 0 findings/);
  });
  check('a daemon that carries hook names fails', () => {
    const r = run(test);
    assert.strictEqual(r.status, 1);
    assert.match(r.stdout, /reads OVERSEER_TEST_\* hooks/);
  });
  check('a VSIX with the marker or a test daemon fails, opened as a zip; a folder is walked', () => {
    const stage = path.join(dir, 'stage/extension/bin');
    fs.mkdirSync(stage, { recursive: true });
    fs.copyFileSync(release, path.join(stage, 'overseerd-darwin-arm64'));
    const zip = name => { const out = path.join(dir, name); fs.rmSync(out, { force: true }); cp.execFileSync('zip', ['-qr', out, 'extension'], { cwd: path.join(dir, 'stage') }); return out; };
    const clean = zip('clean.vsix');
    assert.strictEqual(run(clean).status, 0);
    fs.writeFileSync(path.join(stage, 'test-hooks'), 'test build\n');
    const marked = zip('marked.vsix');
    const r = run(marked);
    assert.strictEqual(r.status, 1);
    assert.match(r.stdout, /extension\/bin\/test-hooks: the test-build marker/);
    assert.strictEqual(run(path.join(dir, 'stage')).status, 1, 'the marker in an unpacked folder');
    fs.rmSync(path.join(stage, 'test-hooks'));
    assert.strictEqual(run(path.join(dir, 'stage')).status, 0);
    fs.copyFileSync(test, path.join(stage, 'overseerd-darwin-arm64'));
    assert.strictEqual(run(zip('test.vsix')).status, 1);
  });
  check('a daemon given as a symbolic link is checked as the file it points to', () => {
    // An installed daemon is a link to the build it runs. Whatever the link or its target is called,
    // the file's own bytes are read: not counting it would pass a test build as "0 daemon binaries".
    const links = path.join(dir, 'links');
    fs.mkdirSync(links);
    fs.symlinkSync(test, path.join(links, 'overseerd-darwin-arm64'));
    fs.symlinkSync(path.join('..', 'release', 'overseerd-darwin-arm64'), path.join(links, 'current'));
    let r = run(path.join(links, 'overseerd-darwin-arm64'));
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /links\/overseerd-darwin-arm64: a daemon that reads OVERSEER_TEST_\* hooks/);
    assert.match(r.stdout, /test-hooks: 1 daemon binaries, 1 findings/);
    r = run(path.join(links, 'current'));
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /test-hooks: 1 daemon binaries, 0 findings/);
    fs.symlinkSync(path.join(dir, 'gone'), path.join(links, 'overseerd-gone'));
    r = run(path.join(links, 'overseerd-gone'));
    assert.strictEqual(r.status, 1, 'a link to nothing is a missing artifact');
    assert.match(r.stdout, /overseerd-gone: missing/);
  });
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`${passed} passed`);
