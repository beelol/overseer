const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function makeIcon(app, temp, master) {
  // ICNS accepts PNG payloads. Writing its small container directly is deterministic and avoids
  // iconutil changes across macOS/Xcode releases while preserving the canonical pixels.
  const chunks = [];
  for (const [type, size] of [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]]) {
    const png = path.join(temp, `${size}.png`);
    execFileSync('sips', ['-z', String(size), String(size), master, '--out', png], { stdio: ['ignore', 'pipe', 'inherit'] });
    const body = fs.readFileSync(png), head = Buffer.alloc(8);
    head.write(type, 0, 4, 'ascii'); head.writeUInt32BE(body.length + 8, 4);
    chunks.push(head, body);
  }
  const header = Buffer.alloc(8), bytes = chunks.reduce((n, chunk) => n + chunk.length, 8);
  header.write('icns', 0, 4, 'ascii'); header.writeUInt32BE(bytes, 4);
  fs.writeFileSync(path.join(app, 'Contents/Resources/AppIcon.icns'), Buffer.concat([header, ...chunks]));
}

// macOS 26 draws an .icns-only app inside a gray tile ("the gray border"). An asset catalog
// compiled from the Icon Composer source fills the system's own shape instead. actool's output
// differs byte for byte between runs, so the compiled catalog is checked in and copied, which keeps
// builds input-identical and needs no Xcode; `node scripts/macos-app-icon.js --compile` remakes it.
const ICON_SOURCE = 'docs/design/brand/overseer-app-icon.icon';
const ICON_CATALOG = 'docs/design/brand/exports/overseer-app-icon-macos.car';

function copyCatalog(app, repo) {
  fs.copyFileSync(path.join(repo, ICON_CATALOG), path.join(app, 'Contents/Resources/Assets.car'));
}

// The owner's app icon on the macOS grid (AC-142, AC-179), the one source of every Mac helper's icon.
const BRAND_ICON = 'docs/design/brand/exports/overseer-app-icon-macos-1024.png';

/** A Mac helper's icon (the notifier, Overseer Menu, Overseer Listener), made from the brand files at
 * build time: AppIcon.icns from BRAND_ICON for older macOS, and the Icon Composer catalog, which
 * macOS 26 draws in its own shape (its Info.plist names both AppIcon). */
function brandIcon(app, temp, repo) {
  makeIcon(app, temp, path.join(repo, BRAND_ICON));
  copyCatalog(app, repo);
}

/** The bytes a helper's icon is made from, for the build number that makes macOS drop a cached icon. */
function brandIconInputs(repo) {
  return [fs.readFileSync(path.join(repo, BRAND_ICON)), fs.readFileSync(path.join(repo, ICON_CATALOG))];
}

function compileCatalog(repo) {
  const out = fs.mkdtempSync(path.join(require('os').tmpdir(), 'overseer-icon-'));
  try {
    execFileSync('xcrun', ['actool', path.join(repo, ICON_SOURCE), '--compile', out, '--platform', 'macosx',
      '--minimum-deployment-target', '11.0', '--app-icon', path.basename(ICON_SOURCE, '.icon'),
      '--output-partial-info-plist', path.join(out, 'partial.plist')], { stdio: ['ignore', 'pipe', 'inherit'] });
    fs.copyFileSync(path.join(out, 'Assets.car'), path.join(repo, ICON_CATALOG));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}

if (require.main === module && process.argv.includes('--compile')) compileCatalog(path.resolve(__dirname, '..'));

module.exports = { makeIcon, copyCatalog, compileCatalog, brandIcon, brandIconInputs, ICON_SOURCE, ICON_CATALOG, BRAND_ICON };
