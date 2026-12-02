// The Mac helpers use the owner's mark (AC-179): the notifier, Overseer Menu and Overseer Listener each
// get their app icon from docs/design/brand/ at build time, through scripts/macos-app-icon.js's
// brandIcon: AppIcon.icns made from overseer-app-icon-macos-1024.png (every size macOS asks for) and
// the Icon Composer catalog (Assets.car), which macOS 26 draws in its own shape; each Info.plist names
// both. Menu and Listener are assembled here around a stand-in program (their real code is compiled by
// their build scripts), so the bundle, icon and signature are the build script's own.
// Run: node test/unit/helper-icons.js (macOS, with sips and codesign; skipped otherwise)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

if (process.platform !== 'darwin') { console.log('skip: the helpers are macOS only'); process.exit(0); }
const root = path.join(__dirname, '..', '..');
const icon = require('../../scripts/macos-app-icon');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-helper-icons-'));
let failures = 0, passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('ok  ', name); } catch (e) { failures++; console.log('FAIL', name, '-', e.message); } };

/** The images an .icns holds: [type, png bytes] for each entry. */
function icnsEntries(file) {
  const bytes = fs.readFileSync(file), out = [];
  assert.strictEqual(bytes.toString('ascii', 0, 4), 'icns');
  for (let at = 8; at < bytes.length;) {
    const type = bytes.toString('ascii', at, at + 4), size = bytes.readUInt32BE(at + 4);
    out.push([type, bytes.subarray(at + 8, at + size)]);
    at += size;
  }
  return out;
}
const pngSize = png => [png.readUInt32BE(16), png.readUInt32BE(20)];
const plistValue = (plist, key) => (new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist) || [])[1];

/** A bundle's icon is the brand's: seven sizes from the macOS 1024 px icon, the catalog byte for byte, both named. */
function brandIconIn(app) {
  const res = path.join(app, 'Contents/Resources');
  const entries = icnsEntries(path.join(res, 'AppIcon.icns'));
  assert.deepStrictEqual(entries.map(([type, png]) => [type, pngSize(png)[0]]),
    [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]]);
  // The 1024 px entry is the brand file's pixels (sips re-encodes, so compare the decoded image's size and a sample).
  const largest = path.join(tmp, `largest-${path.basename(app)}.png`);
  fs.writeFileSync(largest, entries[6][1]);
  const sample = file => execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', file], { encoding: 'utf8' }).split('\n').slice(1).map(l => l.trim()).join(' ');
  assert.strictEqual(sample(largest), sample(path.join(root, icon.BRAND_ICON)));
  assert.ok(fs.readFileSync(path.join(res, 'Assets.car')).equals(fs.readFileSync(path.join(root, icon.ICON_CATALOG))), 'the Icon Composer catalog, as compiled from the brand source');
  const plist = fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8');
  assert.strictEqual(plistValue(plist, 'CFBundleIconFile'), 'AppIcon');
  assert.strictEqual(plistValue(plist, 'CFBundleIconName'), 'AppIcon');
  assert.match(plistValue(plist, 'CFBundleVersion'), /^1\.\d+$/, 'the build number follows the icon, so macOS drops a cached one');
  execFileSync('codesign', ['--verify', '--strict', app]);
}

try {
  const stand = path.join(tmp, 'stand-in');
  fs.copyFileSync('/usr/bin/true', stand);

  test('brandIcon makes every macOS size from the brand file and copies the Icon Composer catalog', () => {
    const app = path.join(tmp, 'Probe.app');
    fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), '<plist><dict><key>CFBundleIconFile</key><string>AppIcon</string><key>CFBundleIconName</key><string>AppIcon</string><key>CFBundleVersion</key><string>1.1</string></dict></plist>');
    icon.brandIcon(app, fs.mkdtempSync(path.join(tmp, 'work-')), root);
    execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', app]);
    brandIconIn(app);
  });
  test('Overseer Menu, as its build script assembles it, has the brand icon and the flat mark for the menu bar', () => {
    const app = require('../../extension/menubar/build.js').assemble(path.join(tmp, 'Overseer Menu.app'), stand);
    brandIconIn(app);
    const res = path.join(app, 'Contents/Resources');
    assert.deepStrictEqual(['StatusIcon.png', 'StatusIcon@2x.png'].map(f => pngSize(fs.readFileSync(path.join(res, f)))), [[18, 18], [36, 36]]);
  });
  test('Overseer Listener, as its build script assembles it, has the brand icon and keeps its microphone words', () => {
    const app = require('../../extension/listener/build.js').assemble(path.join(tmp, 'Overseer Listener.app'), stand);
    brandIconIn(app);
    assert.ok(plistValue(fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8'), 'NSMicrophoneUsageDescription'));
  });
  test("the notifier's Info.plist names the brand icon in both variants, and its build number follows the icon", () => {
    const { infoPlist, buildNumber } = require('../../extension/notifier/build.js');
    for (const variant of ['production', 'dev']) {
      const plist = infoPlist(variant);
      assert.strictEqual(plistValue(plist, 'CFBundleIconFile'), 'AppIcon');
      assert.strictEqual(plistValue(plist, 'CFBundleIconName'), 'AppIcon');
      assert.strictEqual(plistValue(plist, 'CFBundleVersion'), buildNumber());
    }
  });
  test('no helper keeps a copy of an icon beside its build script', () => {
    for (const helper of ['notifier', 'menubar', 'listener']) {
      const copies = fs.readdirSync(path.join(root, 'extension', helper)).filter(f => /\.(png|icns|car|svg)$/i.test(f));
      assert.deepStrictEqual(copies, [], helper);
    }
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
