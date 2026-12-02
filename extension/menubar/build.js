// Builds bin/Overseer Menu.app (AC-262, macOS only): Overseer's item in the menu bar. A universal
// Swift binary, Info.plist, the status icon made from the owner's single-colour silhouette
// (docs/design/brand/overseer-icon-flat.png, drawn as a template image, AC-179), Overseer's app icon
// made from docs/design/brand/ (AC-179), and an ad-hoc signature. Requires the Xcode command-line
// tools (swiftc, lipo, codesign) and the system sips. OVERSEER_MENUBAR_ARCH=host builds this Mac's
// architecture only (scripts/dev, where speed matters more than a universal binary).
const fs = require('fs');
const os = require('os');
const { brandIcon, brandIconInputs } = require('../../scripts/macos-app-icon');
const path = require('path');
const { execFileSync } = require('child_process');

const here = __dirname;
const repo = path.resolve(here, '..', '..');
const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] });

/** The bundle around a built menu binary: Info.plist (its build number follows the code, the
 * generated sources it was compiled with and the icons, so macOS never shows a stale one, as the
 * notifier), the menu-bar mark, the brand app icon and an ad-hoc signature. */
function assemble(app, binary, sources = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-menubar-'));
  try {
    fs.rmSync(app, { recursive: true, force: true });
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
    fs.copyFileSync(binary, path.join(app, 'Contents/MacOS/overseer-menu'));
    fs.chmodSync(path.join(app, 'Contents/MacOS/overseer-menu'), 0o755);
    const flat = path.join(repo, 'docs/design/brand/overseer-icon-flat.png');
    const hash = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(here, 'main.swift')));
    for (const source of sources) hash.update(fs.readFileSync(source));
    hash.update(fs.readFileSync(flat));
    for (const input of brandIconInputs(repo)) hash.update(input);
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), fs.readFileSync(path.join(here, 'Info.plist'), 'utf8').replace('<key>CFBundleVersion</key><string>1</string>', `<key>CFBundleVersion</key><string>1.${hash.digest().readUInt32BE(0)}</string>`));
    // The menu-bar mark: 18 pt, at 1x and 2x, from the owner's flat silhouette (never redrawn).
    run('sips', ['-z', '18', '18', flat, '--out', path.join(app, 'Contents/Resources/StatusIcon.png')]);
    run('sips', ['-z', '36', '36', flat, '--out', path.join(app, 'Contents/Resources/StatusIcon@2x.png')]);
    brandIcon(app, tmp, repo);
    run('codesign', ['--force', '--sign', '-', '--timestamp=none', app]);
    return app;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { assemble };

if (require.main === module) {
  if (process.platform !== 'darwin') { console.log('menubar: skipped (not macOS)'); process.exit(0); }
  // --out DIR builds into DIR instead of the extension's bin/ (scripts/deploy: production's own home).
  const out = process.argv.indexOf('--out');
  const app = path.join(out >= 0 ? path.resolve(process.argv[out + 1]) : path.join(here, '..', 'bin'), 'Overseer Menu.app');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-menubar-'));
  try {
    // The same workaround as the notifier: some Command Line Tools ship two SwiftBridging modulemaps.
    const flags = [];
    const inc = '/Library/Developer/CommandLineTools/usr/include/swift';
    if (fs.existsSync(path.join(inc, 'module.modulemap')) && fs.existsSync(path.join(inc, 'bridging.modulemap'))) {
      fs.writeFileSync(path.join(tmp, 'empty.modulemap'), '');
      fs.writeFileSync(path.join(tmp, 'overlay.yaml'), JSON.stringify({ version: 0, 'case-sensitive': 'false', roots: [{ type: 'directory', name: inc, contents: [{ type: 'file', name: 'module.modulemap', 'external-contents': path.join(tmp, 'empty.modulemap') }] }] }));
      flags.push('-vfsoverlay', path.join(tmp, 'overlay.yaml'), '-Xcc', '-ivfsoverlay', '-Xcc', path.join(tmp, 'overlay.yaml'));
    }
    const archs = process.env.OVERSEER_MENUBAR_ARCH === 'host' ? [process.arch === 'arm64' ? 'arm64' : 'x86_64'] : ['arm64', 'x86_64'];
    // The design tokens' colours the menu draws (AC-254's review mark), from extension/design/tokens.js:
    // Overseer Dark's in a dark menu, Overseer Light's in a light one. Never written by hand in main.swift.
    const { palettes } = require('../design/tokens.js');
    const rgb = hex => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4));
    const color = (name, key) => { const [dr, dg, db] = rgb(palettes.dark[key]), [lr, lg, lb] = rgb(palettes.light[key]);
      return `let ${name} = NSColor(name: nil) { a in a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(srgbRed: ${dr}, green: ${dg}, blue: ${db}, alpha: 1) : NSColor(srgbRed: ${lr}, green: ${lg}, blue: ${lb}, alpha: 1) }`; };
    const tokens = path.join(tmp, 'tokens.swift');
    fs.writeFileSync(tokens, `// Generated by extension/menubar/build.js from extension/design/tokens.js.\nimport AppKit\n${color('tokenGreen', 'green')}\n`);
    for (const arch of archs) run('swiftc', ['-O', '-swift-version', '5', '-target', `${arch}-apple-macos13`, ...flags, path.join(here, 'main.swift'), tokens, '-o', path.join(tmp, `menu-${arch}`)]);
    run('lipo', ['-create', ...archs.map(a => path.join(tmp, `menu-${a}`)), '-output', path.join(tmp, 'overseer-menu')]);
    console.log('menubar:', assemble(app, path.join(tmp, 'overseer-menu'), [tokens]));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
