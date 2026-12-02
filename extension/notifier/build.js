// Builds bin/Overseer Notifier.app (AC-52, macOS only): a universal Swift binary, Info.plist,
// Overseer's app icon made from docs/design/brand/ (AC-179: an .icns from the icon on the macOS grid
// and the Icon Composer catalog, scripts/macos-app-icon.js), and an ad-hoc signature. Requires the Xcode command-line tools (swiftc, lipo, codesign) and the system sips.
//
//   node extension/notifier/build.js [--out DIR] [--variant production|dev] [--if-changed]
//
// --variant dev builds "Overseer Dev Notifier.app" for Overseer Dev's dev daemon (scripts/dev up
// --notifier): its own bundle id and name, so macOS keeps its notification switch and history apart
// from production's, and a click opens only Overseer Dev (overseer-dev-app:). Production's
// notifier opens only the installed Overseer app (overseer-desktop:). --if-changed keeps an
// existing bundle whose Info.plist (which carries the build digest) is already the one it would write.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const here = __dirname;
/** Each notifier: its bundle, its name in Notifications and the one URL scheme a click may open. */
const VARIANTS = {
  production: { app: 'Overseer Notifier.app', id: 'com.beelol.overseer.notifier', name: 'Overseer', scheme: 'overseer-desktop' },
  dev: { app: 'Overseer Dev Notifier.app', id: 'com.beelol.overseer.notifier.dev', name: 'Overseer Dev', scheme: 'overseer-dev-app' },
};

/** The build number follows the icon and the code: macOS keeps showing a helper's old icon (in
 * notifications too) while its bundle version stays the same (AC-179). */
function buildNumber() {
  const hash = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(here, 'main.swift')));
  for (const input of require('../../scripts/macos-app-icon').brandIconInputs(path.join(here, '..', '..'))) hash.update(input);
  return `1.${hash.digest().readUInt32BE(0)}`;
}

/** The variant's Info.plist: Info.plist with its identity, build number and allowed click scheme. */
function infoPlist(variant, build = buildNumber()) {
  const v = VARIANTS[variant];
  if (!v) throw new Error(`unknown notifier variant ${variant} (production or dev)`);
  return fs.readFileSync(path.join(here, 'Info.plist'), 'utf8')
    .replace('<key>CFBundleIdentifier</key><string>com.beelol.overseer.notifier</string>', `<key>CFBundleIdentifier</key><string>${v.id}</string>`)
    .replace('<key>CFBundleName</key><string>Overseer</string>', `<key>CFBundleName</key><string>${v.name}</string>`)
    .replace('<key>CFBundleDisplayName</key><string>Overseer</string>', `<key>CFBundleDisplayName</key><string>${v.name}</string>`)
    .replace('<key>CFBundleVersion</key><string>1</string>', `<key>CFBundleVersion</key><string>${build}</string>`)
    .replace('</dict>', `  <key>OverseerURLSchemes</key><array><string>${v.scheme}</string></array>\n</dict>`);
}

function build({ out, variant = 'production', ifChanged = false }) {
  const v = VARIANTS[variant];
  if (!v) throw new Error(`unknown notifier variant ${variant} (production or dev)`);
  const app = path.join(out, v.app);
  const plist = infoPlist(variant);
  if (ifChanged && fs.existsSync(path.join(app, 'Contents/MacOS/notifier'))) {
    try { if (fs.readFileSync(path.join(app, 'Contents/Info.plist'), 'utf8') === plist) return { app, built: false }; } catch {}
  }
  const { brandIcon } = require('../../scripts/macos-app-icon');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-notifier-'));
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    // Some Command Line Tools releases ship two modulemaps that both define SwiftBridging, which
    // breaks every swiftc build; hide the duplicate from this build with a VFS overlay.
    const flags = [];
    const inc = '/Library/Developer/CommandLineTools/usr/include/swift';
    if (fs.existsSync(path.join(inc, 'module.modulemap')) && fs.existsSync(path.join(inc, 'bridging.modulemap'))) {
      fs.writeFileSync(path.join(tmp, 'empty.modulemap'), '');
      fs.writeFileSync(path.join(tmp, 'overlay.yaml'), JSON.stringify({ version: 0, 'case-sensitive': 'false', roots: [{ type: 'directory', name: inc, contents: [{ type: 'file', name: 'module.modulemap', 'external-contents': path.join(tmp, 'empty.modulemap') }] }] }));
      flags.push('-vfsoverlay', path.join(tmp, 'overlay.yaml'), '-Xcc', '-ivfsoverlay', '-Xcc', path.join(tmp, 'overlay.yaml'));
    }
    for (const arch of ['arm64', 'x86_64']) run('swiftc', ['-O', '-target', `${arch}-apple-macos12`, ...flags, path.join(here, 'main.swift'), '-o', path.join(tmp, `notifier-${arch}`)]);
    fs.rmSync(app, { recursive: true, force: true });
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
    run('lipo', ['-create', path.join(tmp, 'notifier-arm64'), path.join(tmp, 'notifier-x86_64'), '-output', path.join(app, 'Contents/MacOS/notifier')]);
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), plist);
    // Icon: every size macOS asks for, from docs/design/brand/exports/overseer-app-icon-macos-1024.png;
    // and, since macOS 26 draws an .icns-only helper inside a gray tile (in Finder and on its
    // banners), the Icon Composer catalog (CFBundleIconName), which fills the system's shape.
    brandIcon(app, tmp, path.join(here, '..', '..'));
    run('codesign', ['--force', '--sign', '-', '--timestamp=none', app]);
    return { app, built: true };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { VARIANTS, infoPlist, buildNumber, build };

if (require.main === module) {
  if (process.platform !== 'darwin') { console.log('notifier: skipped (not macOS)'); process.exit(0); }
  const arg = flag => { const k = process.argv.indexOf(flag); return k >= 0 ? process.argv[k + 1] : undefined; };
  // --out DIR builds into DIR instead of the extension's bin/ (scripts/deploy: production's own home).
  const out = arg('--out') ? path.resolve(arg('--out')) : path.join(here, '..', 'bin');
  const { app, built } = build({ out, variant: arg('--variant') || 'production', ifChanged: process.argv.includes('--if-changed') });
  console.log('notifier:', app + (built ? '' : ' (unchanged)'));
}
