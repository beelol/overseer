// AC-335: signing is isolated from contributor builds. The TestFlight workflow runs only from
// main in a protected environment, takes every Apple identifier from variables or secrets and
// removes its signing material; the UI workflow uploads only this run's scanned files; the local
// release script refuses to run without its identifiers and leaves no key behind. The script runs
// against stand-ins for npm, npx, xcodebuild and xcrun with a synthetic key and identifiers.
// Run: node test/unit/release-signing.js
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.resolve(__dirname, '../..');
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}\n${error.stack}`); }
}
const testflight = fs.readFileSync(path.join(root, '.github/workflows/ios-testflight.yml'), 'utf8');
const nightly = fs.readFileSync(path.join(root, '.github/workflows/ui-nightly.yml'), 'utf8');
const script = fs.readFileSync(path.join(root, 'scripts/testflight-release.sh'), 'utf8');

check('the TestFlight job runs only from main, in the protected environment, read-only', () => {
  assert.match(testflight, /\n {4}if: github\.ref == 'refs\/heads\/main'\n {4}environment: testflight\n/);
  assert.match(testflight, /\npermissions:\n {2}contents: read\n/);
  assert.match(testflight, /\non:\n {2}workflow_dispatch:\n\n/, 'manual dispatch only');
});
check('no Apple identifier is written in the workflow or the script', () => {
  for (const [name, text] of [['workflow', testflight], ['script', script]]) {
    assert.doesNotMatch(text, /(TEAM_ID|teamID|ASC_KEY_ID|AuthKey_)[^$\n{(]{0,6}\b[A-Z0-9]{10}\b/, name);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, name);
  }
  assert.match(testflight, /TEAM_ID: \$\{\{ vars\.APPLE_TEAM_ID \}\}/);
});
check('nothing is staged in the home folder, and signing material is removed always', () => {
  assert.doesNotMatch(testflight, /\$HOME\/\.appstoreconnect|~\/\.appstoreconnect/);
  assert.doesNotMatch(script, /cp[^\n]*\$HOME|\$HOME\/\.appstoreconnect/);
  assert.match(testflight, /- name: Remove signing material\n {8}if: always\(\)\n[\s\S]*security delete-keychain[\s\S]*Provisioning Profiles[\s\S]*private_keys/);
});
const workflows = Object.fromEntries(fs.readdirSync(path.join(root, '.github/workflows')).filter(f => /\.ya?ml$/.test(f))
  .map(f => [f, fs.readFileSync(path.join(root, '.github/workflows', f), 'utf8')]));
check('no workflow runs with the repository\'s secrets on an outsider\'s pull request or hands them on', () => {
  for (const [name, text] of Object.entries(workflows)) {
    assert.doesNotMatch(text, /^\s*(pull_request_target|workflow_run)\s*:/m, name);
    assert.doesNotMatch(text, /secrets:\s*inherit/, name);
  }
});
check('the signing secrets are read only by the TestFlight job, inside its environment', () => {
  const signing = new Set([...testflight.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m => m[1]));
  assert.ok(signing.size >= 7, [...signing].join(' '));
  for (const [name, text] of Object.entries(workflows)) {
    if (name === 'ios-testflight.yml') continue;
    for (const m of text.matchAll(/secrets\.([A-Z0-9_]+)/g)) assert.ok(!signing.has(m[1]), `${name} reads ${m[1]}`);
  }
  const jobs = testflight.slice(testflight.indexOf('\njobs:\n')).match(/^ {2}[a-z0-9_-]+:$/gm);
  assert.deepStrictEqual(jobs, ['  testflight:'], 'one job, so every secret it reads is behind its environment');
});
check('the UI workflow uploads only this run\'s files', () => {
  assert.doesNotMatch(nightly, /path: docs\/verification/);
  assert.match(nightly, /git ls-files --others --modified --exclude-standard -- docs\/verification\/evidence\/ui/);
  assert.match(nightly, /if: always\(\) && steps\.collect\.outcome == 'success'\n\s+uses: actions\/upload-artifact/);
});

// The local script against stand-ins.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'overseer-testflight-test-')));
const home = path.join(tmp, 'home'), bin = path.join(tmp, 'bin'), repo = path.join(tmp, 'repo'), log = path.join(tmp, 'calls.log');
for (const d of [home, bin, path.join(repo, 'scripts'), path.join(repo, 'phone/scripts')]) fs.mkdirSync(d, { recursive: true });
fs.copyFileSync(path.join(root, 'scripts/testflight-release.sh'), path.join(repo, 'scripts/testflight-release.sh'));
fs.writeFileSync(path.join(repo, 'phone/app.config.ts'), "const IDENTIFIER = 'org.example.overseer.phone';\n");
fs.writeFileSync(path.join(repo, 'phone/scripts/gen-assets.mjs'), '');
const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n${body}\n`, { mode: 0o755 });
stub('npm', 'exit 0');
stub('npx', `mkdir -p ios/Overseer && cat > ios/Overseer/Info.plist <<P
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleVersion</key><string>$OVERSEER_BUILD_NUMBER</string></dict></plist>
P`);
stub('xcodebuild', `for a in "$@"; do case "$prev" in -archivePath) mkdir -p "$a";; -exportPath) mkdir -p "$a"; touch "$a/Overseer.ipa";; -exportOptionsPlist) grep -q org.example.overseer.phone "$a" || exit 7;; esac; prev="$a"; done`);
stub('xcrun', `[ -f "$API_PRIVATE_KEYS_DIR/AuthKey_K3J9H2G7F5.p8" ] || { echo "no key in API_PRIVATE_KEYS_DIR" >&2; exit 8; }`);
const p8 = path.join(tmp, 'synthetic.p8');
fs.writeFileSync(p8, '-----BEGIN PRIVATE KEY-----\nsynthetic\n-----END PRIVATE KEY-----\n');
const run = (env, args = []) => cp.spawnSync('bash', [path.join(repo, 'scripts/testflight-release.sh'), ...args], {
  encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin:${path.dirname(process.execPath)}`, HOME: home, TMPDIR: tmp, ...env } });
const ids = { ASC_KEY_ID: 'K3J9H2G7F5', ASC_ISSUER_ID: '1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9', TEAM_ID: 'Q7W2E9R4T1', P8_PATH: p8, BUILD_NUMBER: '7' };

check('the script refuses to run without its identifiers', () => {
  const r = run({});
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /set ASC_KEY_ID ASC_ISSUER_ID TEAM_ID P8_PATH/);
  assert.ok(!fs.existsSync(log), 'nothing ran');
});
check('an upload reads the key from its own folder and leaves nothing behind', () => {
  const r = run(ids);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, /xcrun altool --upload-app/);
  assert.match(calls, /DEVELOPMENT_TEAM=Q7W2E9R4T1/);
  assert.deepStrictEqual(fs.readdirSync(home), [], 'nothing in the home folder');
  const work = /work dir: +(\S+)/.exec(r.stdout)[1];
  assert.ok(!fs.existsSync(work), 'the work folder is removed');
  assert.ok(fs.existsSync(p8), 'the original key is untouched');
});
check('identifiers can come from an untracked env file', () => {
  const envFile = path.join(tmp, 'testflight.env');
  fs.writeFileSync(envFile, Object.entries(ids).map(([k, v]) => `${k}='${v}'`).join('\n') + '\n', { mode: 0o600 });
  const r = run({ TESTFLIGHT_ENV: envFile }, ['--no-upload']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const work = /work dir: +(\S+)/.exec(r.stdout)[1];
  assert.ok(!fs.existsSync(path.join(work, 'private_keys')), 'the key copy is removed even when the .ipa is kept');
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
