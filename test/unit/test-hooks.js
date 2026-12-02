// OVERSEER_TEST_* hooks are test-build only (open-source audit, AC-330): the extension reads them
// only from a VSIX packaged with --test-hooks, and the packager builds the daemon with its
// test-hooks feature only then. The daemon side is daemon/tests/test_hooks.rs.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = path.join(__dirname, '..', '..');
const { testHook, enabled, MARKER } = require('../../extension/src/test-hooks');

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok   ${name}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-test-hooks-'));
try {
  const marker = path.join(dir, 'test-hooks');
  const env = { OVERSEER_TEST_GITHUB_TOKEN: 'synthetic-token' };
  check('a release VSIX (no bin/test-hooks) ignores a hook that is set', () => {
    assert.strictEqual(enabled(marker), false);
    assert.strictEqual(testHook('OVERSEER_TEST_GITHUB_TOKEN', env, marker), undefined);
  });
  check('a test VSIX reads it', () => {
    fs.writeFileSync(marker, 'test build\n');
    assert.strictEqual(enabled(marker), true);
    assert.strictEqual(testHook('OVERSEER_TEST_GITHUB_TOKEN', env, marker), 'synthetic-token');
  });
  check('only OVERSEER_TEST_* names are hooks', () => {
    assert.throws(() => testHook('GITHUB_TOKEN', env, marker), /not a test hook/);
  });
  check('the marker is the packaged bin/test-hooks', () => {
    assert.strictEqual(MARKER, path.join(root, 'extension', 'bin', 'test-hooks'));
  });
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

check('the shipped extension reads no OVERSEER_TEST_* variable except through test-hooks.js', () => {
  const offenders = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(c|m)?js$/.test(e.name) && p !== path.join(root, 'extension/src/test-hooks.js')) {
      const text = fs.readFileSync(p, 'utf8');
      if (/process\.env(\.|\[\s*['"`])OVERSEER_TEST_|env\.OVERSEER_TEST_/.test(text)) offenders.push(path.relative(root, p));
    } } };
  for (const d of ['extension/src', 'extension/media']) walk(path.join(root, d));
  assert.deepStrictEqual(offenders, []);
  // The standalone app's private daemon gets its empty login home from the product variable.
  const standalone = fs.readFileSync(path.join(root, 'extension/src/standalone.js'), 'utf8');
  assert.doesNotMatch(standalone, /OVERSEER_TEST_/);
});
check('the packager turns the hooks on only with --test-hooks', () => {
  const text = fs.readFileSync(path.join(root, 'extension/scripts/package.js'), 'utf8');
  assert.match(text, /const testHooks = args\.includes\('--test-hooks'\);/);
  assert.match(text, /\.\.\.\(testHooks \? \['--features', 'test-hooks'\] : \[\]\)/);
  assert.match(text, /if \(testHooks\) fs\.writeFileSync\(marker,[^\n]*else fs\.rmSync\(marker/);
  // Production deploys package without it; the test run with it.
  assert.match(fs.readFileSync(path.join(root, 'scripts/deploy'), 'utf8'), /step\(process\.execPath, \['extension\/scripts\/package\.js'\]\);/);
  assert.match(fs.readFileSync(path.join(root, 'scripts/test-all'), 'utf8'), /\['extension\/scripts\/package\.js', '--test-hooks'\]/);
  const manifest = fs.readFileSync(path.join(root, 'daemon/Cargo.toml'), 'utf8');
  assert.match(manifest, /\n\[features\]\n(#[^\n]*\n)*test-hooks = \[\]\n/);
  assert.doesNotMatch(manifest, /\ndefault = \[[^\]]*test-hooks/);
});
console.log(`${passed} passed`);
