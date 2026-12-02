// You hear about it outside the app (AC-240): where a click on an agent's notification goes, from
// the notifier's own routing (extension/notifier/main.swift, built here with swiftc and run with
// --simulate-click, which opens nothing). The Overseer app running: that agent in the app. The app
// closed: the TUI on that agent in Terminal, through a .command file (Terminal's own file type); a
// stand-in TUI runs that file here, so no terminal opens. No TUI found: the app's URL, which starts it.
// Overseer Dev's notifier (--variant dev) opens only Overseer Dev, production's only the installed app.
// Run: node test/unit/notifier-click.js (macOS with the Xcode command-line tools; skipped otherwise)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

if (process.platform !== 'darwin') { console.log('skip: the notifier is macOS only'); process.exit(0); }
try { execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }); } catch { console.log('skip: no swiftc'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-notifier-click-'));
let failures = 0, passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { failures++; console.log('FAIL', name, '-', e.message); } };
try {
  // The same overlay as extension/notifier/build.js for Command Line Tools with two SwiftBridging maps.
  const flags = [];
  const inc = '/Library/Developer/CommandLineTools/usr/include/swift';
  if (fs.existsSync(path.join(inc, 'module.modulemap')) && fs.existsSync(path.join(inc, 'bridging.modulemap'))) {
    fs.writeFileSync(path.join(tmp, 'empty.modulemap'), '');
    fs.writeFileSync(path.join(tmp, 'overlay.yaml'), JSON.stringify({ version: 0, 'case-sensitive': 'false', roots: [{ type: 'directory', name: inc, contents: [{ type: 'file', name: 'module.modulemap', 'external-contents': path.join(tmp, 'empty.modulemap') }] }] }));
    flags.push('-vfsoverlay', path.join(tmp, 'overlay.yaml'), '-Xcc', '-ivfsoverlay', '-Xcc', path.join(tmp, 'overlay.yaml'));
  }
  const bin = path.join(tmp, 'notifier');
  execFileSync('swiftc', ['-Onone', ...flags, path.resolve(__dirname, '../../extension/notifier/main.swift'), '-o', bin], { stdio: ['ignore', 'ignore', 'inherit'] });
  const files = path.join(tmp, 'T'); fs.mkdirSync(files);
  const click = args => execFileSync(bin, ['--simulate-click', ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: files + '/' } }).trim();
  const url = 'overseer-desktop://beelol.overseer/open-agent?run=r-abc';
  // A stand-in TUI in a folder with a space (the daemon quotes the command for the shell).
  const tuiDir = path.join(tmp, 'bin dir'); fs.mkdirSync(tuiDir);
  const tui = path.join(tuiDir, 'overseer-tui'), argsLog = path.join(tmp, 'tui-args');
  fs.writeFileSync(tui, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsLog}'\n`); fs.chmodSync(tui, 0o755);
  const command = `'${tui}' --focus 'r-abc' --home '/tmp/some home'`;

  test('the app running: the click opens that agent in the app', () => {
    assert.strictEqual(click(['--open', url, '--tui', command, '--app', 'running']), `open ${url}`);
    assert.deepStrictEqual(fs.readdirSync(files), [], 'no Terminal file');
  });
  test('the app closed: the click opens the TUI on that agent in Terminal (a .command file that runs it and removes itself)', () => {
    const out = click(['--open', url, '--tui', command, '--app', 'closed']);
    const m = /^terminal (.+\.command)$/.exec(out);
    assert.ok(m, out);
    const file = m[1];
    assert.ok(fs.statSync(file).mode & 0o100, 'executable');
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.startsWith('#!/bin/sh\n') && text.trimEnd().endsWith(`exec ${command}`), text);
    // What Terminal does with it: run it.
    execFileSync('/bin/sh', [file]);
    assert.deepStrictEqual(fs.readFileSync(argsLog, 'utf8').trim().split('\n'), ['--focus', 'r-abc', '--home', '/tmp/some home']);
    assert.ok(!fs.existsSync(file), 'the file removes itself');
  });
  test('the app closed and no TUI found: the click opens the app (its URL starts it)', () => {
    assert.strictEqual(click(['--open', url, '--app', 'closed']), `open ${url}`);
  });
  test('Roll back action opens its strict capability URL even with the app closed; no TUI', () => {
    const rollback = 'overseer-desktop://beelol.overseer/rollback-update?action=' + 'a'.repeat(64);
    assert.strictEqual(click(['--open', url, '--rollback', rollback, '--action', 'rollback', '--tui', command, '--app', 'closed']), `open ${rollback}`);
    assert.deepStrictEqual(fs.readdirSync(files), []);
    for (const bad of ['https://example.com', rollback + '&cmd=echo', rollback + '&action=' + 'a'.repeat(64), rollback.replace('beelol.overseer', 'other.extension')]) {
      assert.strictEqual(click(['--open', url, '--rollback', bad, '--action', 'rollback', '--tui', command, '--app', 'closed']), 'nothing');
    }
    assert.strictEqual(click(['--open', url, '--action', 'dismiss', '--app', 'running']), 'nothing');
  });
  test('the standalone Overseer app\'s URLs open too: agent and rollback (overseer-desktop, overseer-dev-app)', () => {
    for (const scheme of ['overseer-desktop', 'overseer-dev-app']) {
      const app = `${scheme}://beelol.overseer/open-agent?run=r-abc`;
      assert.strictEqual(click(['--open', app, '--tui', command, '--app', 'running']), `open ${app}`);
      const rollback = `${scheme}://beelol.overseer/rollback-update?action=` + 'b'.repeat(64);
      assert.strictEqual(click(['--open', app, '--rollback', rollback, '--action', 'rollback', '--app', 'closed']), `open ${rollback}`);
    }
    assert.deepStrictEqual(fs.readdirSync(files), []);
  });
  test('only the Overseer app\'s URLs are opened (VS Code\'s are not: the daemon no longer names them)', () => {
    assert.strictEqual(click(['--open', 'vscode://beelol.overseer/open-agent?run=r-abc', '--app', 'running']), 'nothing');
    assert.strictEqual(click(['--open', 'https://example.com', '--app', 'running']), 'nothing');
    assert.strictEqual(click(['--open', 'overseer-other://beelol.overseer/open-center', '--app', 'running']), 'nothing');
  });

  // Overseer Dev's notifier beside production's (scripts/dev up --notifier): each bundle, built with
  // build.js's own Info.plist, opens only its own app's scheme, so a dev notification never opens
  // production and production's never opens Overseer Dev.
  const { VARIANTS, infoPlist } = require('../../extension/notifier/build.js');
  const bundle = variant => {
    const app = path.join(tmp, 'bundles', VARIANTS[variant].app);
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    fs.copyFileSync(bin, path.join(app, 'Contents/MacOS/notifier')); fs.chmodSync(path.join(app, 'Contents/MacOS/notifier'), 0o755);
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), infoPlist(variant));
    return args => execFileSync(path.join(app, 'Contents/MacOS/notifier'), ['--simulate-click', ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: files + '/' } }).trim();
  };
  const devClick = bundle('dev'), prodClick = bundle('production');
  const devUrl = 'overseer-dev-app://beelol.overseer/open-agent?run=r-dev';
  const devRollback = 'overseer-dev-app://beelol.overseer/rollback-update?action=' + 'c'.repeat(64);
  const prodRollback = 'overseer-desktop://beelol.overseer/rollback-update?action=' + 'c'.repeat(64);
  test('the dev notifier is its own app: bundle id, name "Overseer Dev", its own .app; production keeps its identity', () => {
    const dev = infoPlist('dev'), prod = infoPlist('production');
    assert.ok(dev.includes('<key>CFBundleIdentifier</key><string>com.beelol.overseer.notifier.dev</string>'), dev);
    assert.ok(dev.includes('<key>CFBundleName</key><string>Overseer Dev</string>') && dev.includes('<key>CFBundleDisplayName</key><string>Overseer Dev</string>'), dev);
    assert.ok(dev.includes('<key>OverseerURLSchemes</key><array><string>overseer-dev-app</string></array>'), dev);
    assert.strictEqual(VARIANTS.dev.app, 'Overseer Dev Notifier.app');
    assert.ok(prod.includes('<key>CFBundleIdentifier</key><string>com.beelol.overseer.notifier</string>') && prod.includes('<key>CFBundleName</key><string>Overseer</string>'), prod);
    assert.ok(prod.includes('<key>OverseerURLSchemes</key><array><string>overseer-desktop</string></array>'), prod);
    assert.strictEqual(VARIANTS.production.app, 'Overseer Notifier.app');
    assert.ok(/<key>CFBundleVersion<\/key><string>1\.\d+<\/string>/.test(dev), 'the build number follows the code');
    // AC-179: the Icon Composer catalog names the icon, so macOS 26 draws no gray tile around it.
    for (const plist of [dev, prod]) assert.ok(plist.includes('<key>CFBundleIconName</key><string>AppIcon</string>'), plist);
    assert.ok(fs.readFileSync(path.join(__dirname, '../../extension/notifier/build.js'), 'utf8').includes('brandIcon(app'), 'the build makes its icon from the brand files, catalog included');
  });
  test("a dev notification's click opens only Overseer Dev, in Overseer Dev's app, never production's", () => {
    const out = devClick(['--open', devUrl, '--app', 'running', '--show-app']);
    assert.ok(out === `open ${devUrl} in com.beelol.overseer.dev` || out.startsWith(`open ${devUrl} in the scheme's handler (com.beelol.overseer.dev `), out);
    assert.strictEqual(devClick(['--open', devUrl, '--rollback', devRollback, '--action', 'rollback', '--app', 'closed']), `open ${devRollback}`);
    for (const prodLink of [url, 'overseer-desktop://beelol.overseer/talk']) assert.strictEqual(devClick(['--open', prodLink, '--app', 'running']), 'nothing', prodLink);
    assert.strictEqual(devClick(['--open', url, '--rollback', prodRollback, '--action', 'rollback', '--app', 'closed']), 'nothing');
  });
  test("each checkout's pair (just dev): a click on overseer-dev-app-NAME opens only that checkout's own app copy", () => {
    const pair = 'overseer-dev-app-account-groups://beelol.overseer/open-agent?run=r-ag';
    const out = devClick(['--open', pair, '--app', 'running', '--show-app']);
    assert.ok(out === `open ${pair} in com.beelol.overseer.dev.account-groups` || out === `open ${pair} in the scheme's handler (com.beelol.overseer.dev.account-groups not installed)`, out);
    for (const bad of ['overseer-dev-app-://beelol.overseer/talk', 'overseer-dev-app-Bad_Name://beelol.overseer/talk']) assert.strictEqual(devClick(['--open', bad, '--app', 'running']), 'nothing', bad);
    assert.strictEqual(prodClick(['--open', pair, '--app', 'running']), 'nothing', 'production never opens a dev pair');
  });
  test("production's notification never opens Overseer Dev; its own links open the installed Overseer", () => {
    const out = prodClick(['--open', url, '--app', 'running', '--show-app']);
    assert.ok(/^open overseer-desktop:\/\/beelol\.overseer\/open-agent\?run=r-abc in (com\.beelol\.overseer\.(desktop|standalone)|the scheme's handler)/.test(out), out);
    assert.ok(!out.includes('standalone.dev'), out);
    assert.strictEqual(prodClick(['--open', devUrl, '--app', 'running']), 'nothing');
    assert.strictEqual(prodClick(['--open', url, '--rollback', devRollback, '--action', 'rollback', '--app', 'closed']), 'nothing');
  });
  test('the dev app closed: a dev click opens the TUI on that agent, with the dev home', () => {
    const out = devClick(['--open', devUrl, '--tui', command, '--app', 'closed']);
    const m = /^terminal (.+\.command)$/.exec(out);
    assert.ok(m, out);
    fs.rmSync(m[1]);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
