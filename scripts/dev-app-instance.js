'use strict';
// One checkout's Overseer Dev (README "How Overseer runs"): its own copy of the built Overseer Dev app,
// marked "Overseer Dev ! NAME", with its own bundle id, URL scheme, profile and extension folder, all
// inside that checkout's dev daemon folder (<dev root>/NAME), so `scripts/dev clean --name NAME`
// removes all of it. Used by scripts/dev-app (`just dev`) and by scripts/dev's owner checks.
//
//   <dev root>/NAME/app/Overseer Dev ! NAME.app   an APFS clone of the built app, relabelled and re-signed
//   <dev root>/NAME/app/profile, extensions, shared-data   its editor profile (live uses Overseer Dev's
//                                                   own profile, the one the app opened from the Dock uses)
//
// The copy's launcher runs the checkout's own extension/ in Development mode (hot reload), so the
// app always shows that checkout's code however it is opened.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
const BASE_ID = 'com.beelol.overseer.dev', BASE_SCHEME = 'overseer-dev-app';
// Bumped whenever the copy is made differently, so existing copies are made again.
const COPY_VERSION = 2;
const label = name => `Overseer Dev ! ${name}`;
const bundleId = name => `${BASE_ID}.${name}`;
const scheme = name => `${BASE_SCHEME}-${name}`;
const run = (cmd, args, opts = {}) => cp.spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** The checkout's dev daemon name: `live` for the live worktree (its data stays), `main` for the main
 * checkout, else the worktree's folder name (its parent's when the folder is just "overseer"). */
function nameFor(repo, common) {
  repo = real(repo);
  if (common && repo === real(path.join(common, '.claude/worktrees/live'))) return 'live';
  if (common && repo === real(common)) return 'main';
  let base = path.basename(repo);
  if (base.toLowerCase() === 'overseer') base = path.basename(path.dirname(repo));
  let name = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'checkout';
  if (name === 'live' || name === 'main') name = `${name}-wt`; // never another checkout's data
  return name;
}

/** The app's main processes (anything running from its Contents/MacOS; helpers live in Frameworks). */
function appPids(app) {
  const out = run('pgrep', ['-f', path.join(app, 'Contents/MacOS') + '/']).stdout || '';
  return out.split('\n').map(Number).filter(p => p && p !== process.pid);
}

function executableName(app) {
  const r = run('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', path.join(app, 'Contents/Info.plist')]);
  return r.status === 0 ? r.stdout.trim() : path.basename(app, '.app');
}

/** Builds the checkout's review bundle when it is missing or older than its sources (unless noBuild). */
function prepareExtension(repo, { noBuild = false, log = m => process.stderr.write(m + '\n') } = {}) {
  const root = path.join(repo, 'extension/branch-diff'), script = path.join(root, 'scripts/build-review.js');
  if (noBuild || !fs.existsSync(script)) return false;
  const newest = dir => fs.readdirSync(dir, { withFileTypes: true }).reduce((m, e) => Math.max(m, e.isDirectory() ? newest(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).mtimeMs), 0);
  const built = path.join(root, 'dist/review.js');
  if (fs.existsSync(built) && fs.statSync(built).mtimeMs >= newest(path.join(root, 'review'))) return false;
  const tools = path.join(root, 'tooling/review');
  if (!fs.existsSync(path.join(tools, 'node_modules'))) {
    log(`preparing ${repo}/extension: npm ci (the review bundle's locked tools)`);
    const r = run('nice', ['-n', '20', 'npm', 'ci', '--prefix', tools, '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: ['ignore', process.stderr, process.stderr] });
    if (r.status !== 0) throw new Error(`npm ci failed in ${tools}`);
  }
  log(`preparing ${repo}/extension: building the review bundle`);
  const r = run('nice', ['-n', '20', process.execPath, script], { cwd: path.join(repo, 'extension'), stdio: ['ignore', process.stderr, process.stderr] });
  if (r.status !== 0) throw new Error(`the review bundle did not build (node ${script})`);
  return true;
}

/**
 * The checkout's own copy of the app at `base`, made (or remade after the base app or the checkout
 * changed) unless it is running. Returns { app, exe, label, scheme, bundleId }.
 */
function instanceApp({ base, dir, name, repo, live = name === 'live', log = m => process.stderr.write(m + '\n') }) {
  const home = path.join(dir, 'app'), app = path.join(home, `${label(name)}.app`);
  const exeName = executableName(base);
  const profile = live ? [] : [`--user-data-dir=${path.join(home, 'profile')}`, `--shared-data-dir=${path.join(home, 'shared-data')}`, `--extensions-dir=${path.join(home, 'extensions')}`];
  const args = ['--use-mock-keychain', `--extensionDevelopmentPath=${path.join(repo, 'extension')}`, ...profile];
  const baseInfo = path.join(base, 'Contents/Info.plist');
  const stamp = JSON.stringify({ copy: COPY_VERSION, base, built: fs.statSync(baseInfo).mtimeMs, args });
  const stampFile = path.join(home, 'app.json');
  const current = fs.existsSync(app) && (() => { try { return JSON.parse(fs.readFileSync(stampFile, 'utf8')).stamp === stamp; } catch { return false; } })();
  const result = { app, exe: path.join(app, 'Contents/MacOS', exeName), label: label(name), scheme: scheme(name), bundleId: bundleId(name) };
  if (current) return result;
  if (fs.existsSync(app) && appPids(app).length) { log(`${label(name)} is open, so it keeps its current copy of the app until it quits`); return result; }
  fs.mkdirSync(home, { recursive: true });
  fs.rmSync(app, { recursive: true, force: true });
  // An APFS clone: instant and nearly free; a plain copy elsewhere.
  if (run('cp', ['-cR', base, app]).status !== 0 && run('ditto', [base, app]).status !== 0) throw new Error(`could not copy ${base}`);
  const info = path.join(app, 'Contents/Info.plist');
  const set = (key, type, value) => { const r = run('plutil', ['-replace', key, type, value, info]); if (r.status !== 0) throw new Error(`plutil ${key}: ${r.stderr}`); };
  // The Dock and ⌘-Tab name: the display name and the bundle's folder name. CFBundleName stays, since
  // Electron finds its helper apps ("<CFBundleName> Helper.app") by it.
  set('CFBundleDisplayName', '-string', label(name));
  set('CFBundleIdentifier', '-string', bundleId(name));
  set('CFBundleURLTypes', '-json', JSON.stringify([{ CFBundleURLName: bundleId(name), CFBundleURLSchemes: [scheme(name)] }]));
  const product = path.join(app, 'Contents/Resources/app/product.json');
  const packaged = fs.existsSync(product); // a real app; tests use a stand-in bundle
  if (packaged) {
    const p = JSON.parse(fs.readFileSync(product, 'utf8'));
    fs.writeFileSync(product, JSON.stringify({ ...p, urlProtocol: scheme(name) }, null, 2) + '\n');
  }
  // The launcher: this checkout's extension and this instance's profile, however the app is opened.
  const q = s => `'${s.replace(/'/g, `'\\''`)}'`;
  const bin = `"$(dirname "$0")/${exeName}.bin"`;
  fs.writeFileSync(result.exe, `#!/bin/sh\n[ -n "$ELECTRON_RUN_AS_NODE" ] && exec ${bin} "$@"\nexec ${bin} ${args.map(q).join(' ')} "$@"\n`, { mode: 0o755 });
  if (packaged) {
    const signed = run('codesign', ['--force', '--sign', '-', '--timestamp=none', app]);
    if (signed.status !== 0) throw new Error(`codesign failed for ${app}: ${signed.stderr}`);
    if (fs.existsSync(LSREGISTER)) run(LSREGISTER, ['-f', app]); // its scheme opens it (notifications, the menu bar)
  }
  if (!live) {
    const settings = path.join(home, 'profile/User/settings.json');
    if (!fs.existsSync(settings)) {
      fs.mkdirSync(path.dirname(settings), { recursive: true });
      let defaults = {};
      try { defaults = require('../standalone/shell').PROFILE_DEFAULTS; } catch {}
      fs.writeFileSync(settings, JSON.stringify(defaults, null, 2) + '\n');
    }
  }
  fs.writeFileSync(stampFile, JSON.stringify({ stamp, ...result }, null, 2) + '\n');
  return result;
}

/** Forgets an instance's app copies with LaunchServices (scripts/dev clean, before removing the folder). */
function unregister(dir) {
  const home = path.join(dir, 'app');
  if (!fs.existsSync(LSREGISTER) || !fs.existsSync(home)) return;
  for (const name of fs.readdirSync(home)) if (name.endsWith('.app')) run(LSREGISTER, ['-u', path.join(home, name)]);
}

module.exports = { nameFor, appPids, instanceApp, prepareExtension, unregister, label, scheme, bundleId };
