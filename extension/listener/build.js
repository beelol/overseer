// Builds bin/Overseer Listener.app (Voice Mode, AC-163, macOS only): the Rust listener
// (`cargo build --release -p overseer-listener`) inside a bundle with its own identifier, the
// microphone's usage description and Overseer's app icon made from docs/design/brand/ (AC-179), signed
// ad hoc. The daemon starts it with its responsibility disclaimed, so macOS asks for the microphone
// in Overseer's name.
const fs = require('fs');
const os = require('os');
const { brandIcon, brandIconInputs } = require('../../scripts/macos-app-icon');
const path = require('path');
const { execFileSync } = require('child_process');

const here = __dirname;
const repo = path.resolve(here, '..', '..');

/** The bundle around a built listener binary: Info.plist (its build number follows the code and the
 * icon, so macOS never shows a stale icon), the brand icon, and an ad-hoc signature. */
function assemble(app, binary) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-listener-'));
  try {
    fs.rmSync(app, { recursive: true, force: true });
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
    fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
    fs.copyFileSync(binary, path.join(app, 'Contents/MacOS/overseer-listener'));
    fs.chmodSync(path.join(app, 'Contents/MacOS/overseer-listener'), 0o755);
    const hash = require('crypto').createHash('sha256').update(fs.readFileSync(binary));
    for (const input of brandIconInputs(repo)) hash.update(input);
    fs.writeFileSync(path.join(app, 'Contents/Info.plist'), fs.readFileSync(path.join(here, 'Info.plist'), 'utf8')
      .replace('<key>CFBundleVersion</key><string>1</string>', `<key>CFBundleVersion</key><string>1.${hash.digest().readUInt32BE(0)}</string>`));
    brandIcon(app, tmp, repo);
    execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', app], { stdio: ['ignore', 'pipe', 'inherit'] });
    return app;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { assemble };

if (require.main === module) {
  if (process.platform !== 'darwin') { console.log('listener: skipped (not macOS)'); process.exit(0); }
  // --out DIR builds into DIR instead of the extension's bin/ (scripts/deploy: production's own home).
  const out = process.argv.indexOf('--out');
  const app = path.join(out >= 0 ? path.resolve(process.argv[out + 1]) : path.join(here, '..', 'bin'), 'Overseer Listener.app');
  // No personal paths in the binary (AC-330): Rust and whisper.cpp's C paths are remapped.
  const { releaseRustEnv } = require('../../scripts/release/rustflags');
  execFileSync('cargo', ['build', '--release', '-p', 'overseer-listener'], { cwd: repo, stdio: 'inherit', env: { ...process.env, ...releaseRustEnv() } });
  const target = process.env.CARGO_TARGET_DIR || path.join(repo, 'target');
  console.log('listener:', assemble(app, path.join(target, 'release/overseer-listener')));
}
