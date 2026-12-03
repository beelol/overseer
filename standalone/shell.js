const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const repo = path.resolve(__dirname, '..');
const base = require('./base.json');
const { brandIcon, ICON_CATALOG, BRAND_ICON } = require('../scripts/macos-app-icon');
const APP = 'Overseer Dev';
// The first-launch profile the app seeds (never rewritten once the user has one). VS Code's own AI
// chat is off and the secondary side bar starts hidden: in VSCodium 1.143 the bar otherwise opens
// empty at 300 px on first launch and squeezes Overseer's chat column (the standalone audit's B1).
const PROFILE_DEFAULTS = Object.freeze({
  'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'workbench.startupEditor': 'none',
  'workbench.editor.showTabs': 'none', 'breadcrumbs.enabled': false,
  'workbench.editor.editorActionsLocation': 'hidden', 'workbench.activityBar.location': 'hidden',
  'workbench.secondarySideBar.defaultVisibility': 'hidden', 'chat.disableAIFeatures': true,
  'security.workspace.trust.enabled': true,
  'window.restoreWindows': 'all', 'files.hotExit': 'onExitAndWindowClose',
  'workbench.colorTheme': 'Overseer Dark',
  'overseer.experimental.swarm': true, 'overseer.experimental.autoRouting': true,
  'window.openFoldersInNewWindow': 'off', 'window.openFilesInNewWindow': 'off',
});
const INSTANCE = 'dev-standalone-shell12';
const BUNDLE_ID = 'com.beelol.overseer.dev';
const APPLICATION = 'overseer-dev-app';
const URL_SCHEME = 'overseer-dev-app';
const DATA_FOLDER = '.overseer-dev-app';
const DEV_MARKER = 'overseer-dev-instance';
// Three distributions, each with its own identity so they never share an editor profile:
// - development: "Overseer Dev", the hot-reloading app run from the repo recipe (live worktree,
//   --extensionDevelopmentPath). Its bundle id, scheme and data folders are named for it, like the installed app's.
// - installed: "Overseer", an end-user build for this Mac from the packaged VSIX. No update feed, no signing.
// - release: "Overseer", the signed build that updates from an HTTPS feed (parked).
// USER_DATA is the Application Support folder an app opened from Finder or the Dock uses. It is pinned
// separately from APP because Code OSS derives it from the display name, and "Overseer" is the daemon's.
const DISTRIBUTIONS = Object.freeze(['development', 'installed', 'release']);
const IDENTITIES = Object.freeze({
  development: Object.freeze({ APP, BUNDLE_ID, APPLICATION, URL_SCHEME, DATA_FOLDER, USER_DATA: 'overseer-dev-app' }),
  installed: Object.freeze({ APP: 'Overseer', BUNDLE_ID: 'com.beelol.overseer.desktop', APPLICATION: 'overseer-app', URL_SCHEME: 'overseer-desktop', DATA_FOLDER: '.overseer-app', USER_DATA: 'overseer-app' }),
  release: Object.freeze({ APP: 'Overseer', BUNDLE_ID: 'com.beelol.overseer.standalone', APPLICATION: 'overseer-desktop', URL_SCHEME: 'overseer-desktop', DATA_FOLDER: '.overseer-desktop', USER_DATA: 'overseer-desktop' }),
});
// A hidden UI test host (scripts/test-ui-hosts.js, `scripts/standalone build --test-host`): an isolated
// development build the owner never sees or mistakes for Overseer Dev (README "How Overseer runs"). macOS
// shows it as "Overseer Test" under its own bundle id and URL scheme, and LSUIElement keeps it out of the
// Dock and ⌘-Tab. Inside it stays the development app (its product, data folders and release identity),
// so every scenario runs exactly the app it tests.
const TEST_HOST = Object.freeze({ name: 'Overseer Test', bundleIdentifier: 'com.beelol.overseer.standalone.test', urlScheme: 'overseer-standalone-test' });
const identityFor = distribution => {
  if (!DISTRIBUTIONS.includes(distribution)) throw new Error('Distribution must be development, installed or release.');
  return { ...IDENTITIES[distribution] };
};

const sha256 = file => {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(file, 'r'), buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
  try { for (let bytes; (bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, bytes)); }
  finally { fs.closeSync(fd); }
  return hash.digest('hex');
};
const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);

function assertStandaloneRoot(input, home = os.homedir()) {
  if (!input || !path.isAbsolute(input)) throw new Error('The standalone root must be an absolute path.');
  const root = path.resolve(input);
  // Resolve existing ancestors as well: a standalone-prefixed symlink must never redirect writes
  // into an editor profile, the checkout or another owner's directory.
  let ancestor = root, tail = [];
  while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) { tail.unshift(path.basename(ancestor)); ancestor = path.dirname(ancestor); }
  const effective = path.join(fs.realpathSync(ancestor), ...tail);
  if (fs.existsSync(root) && fs.lstatSync(root).isSymbolicLink()) throw new Error('The standalone root must not be a symbolic link.');
  if (!path.basename(root).startsWith('standalone-')) throw new Error('The standalone root name must begin with standalone-.');
  const forbidden = [path.join(home, '.vscode'), path.join(home, '.vscode-oss'), path.join(home, '.overseer'),
    path.join(home, 'Library/Application Support/Code'), path.join(home, 'Library/Application Support/VSCodium'),
    path.join(home, 'Library/Application Support/Overseer'), path.join(home, DATA_FOLDER), repo];
  for (const identity of Object.values(IDENTITIES)) forbidden.push(path.join(home, identity.DATA_FOLDER), path.join(home, 'Library/Application Support', identity.USER_DATA),
    path.join(home, 'Library/Application Support', identity.APPLICATION), path.join(home, 'Library/Application Support', identity.APP));
  for (const item of forbidden.map(item => path.resolve(item))) {
    const canonical = fs.existsSync(item) ? fs.realpathSync(item) : item;
    if (inside(item, root) || inside(root, item) || inside(canonical, effective) || inside(effective, canonical)) throw new Error(`Refusing production or source path: ${root}`);
  }
  return root;
}

function assertIdentity(product, info, identity = identityFor('development')) {
  const sourceIds = [product.applicationName, product.dataFolderName, product.urlProtocol,
    product.darwinBundleIdentifier, info.CFBundleIdentifier, info.CFBundleExecutable].filter(Boolean);
  for (const id of Object.values(identity)) {
    if (sourceIds.includes(id)) throw new Error(`Standalone identity duplicates the base application: ${id}`);
  }
}

function run(cmd, args, options = {}) {
  return execFileSync(cmd, args, { stdio: options.quiet ? 'pipe' : 'inherit', ...options });
}

function withArchiveModes(action) {
  // ditto and Node's recursive copy apply the inherited umask. Assembly is
  // synchronous: preserve accepted archive bits, then restore the caller's mask
  // before any later profile/signing operation, including on failure.
  const previous = process.umask(0);
  try { return action(); }
  finally { process.umask(previous); }
}

function extractArchive(archive, destination) {
  return withArchiveModes(() => run('ditto', ['-x', '-k', archive, destination], { quiet: true }));
}

function plist(file, key, value) {
  run('plutil', ['-replace', key, typeof value === 'string' ? '-string' : '-json', typeof value === 'string' ? value : JSON.stringify(value), file], { quiet: true });
}

function build({ root: input, archive, vsix, expectedSha256, sign = true, connection = 'isolated', distribution = 'development', pin = base,
  version = '0.1.0', dataMin = 27, dataMax = 27, updateFeed, updatePublicKey, devExtension, testHost = false }) {
  const { APP, BUNDLE_ID, APPLICATION, URL_SCHEME, DATA_FOLDER, USER_DATA } = identityFor(distribution);
  const base = pin;
  expectedSha256 = expectedSha256 || base.sha256;
  const root = assertStandaloneRoot(input);
  const sourcePolicy = require('../extension/scripts/package-provenance'), recipeSource = sourcePolicy.capture(repo);
  if(distribution==='release'&&recipeSource.dirty)throw Error('Release assembly requires frozen clean source inputs.');
  const recipeInputSha256=crypto.createHash('sha256').update(JSON.stringify(recipeSource.inputs)).digest('hex');
  if (devExtension && (distribution !== 'development' || !path.isAbsolute(devExtension) || !fs.existsSync(path.join(devExtension, 'package.json')))) throw new Error('--dev-extension is only for development builds and must be an absolute extension folder.');
  if (!['isolated', 'shared'].includes(connection)) throw new Error('Connection must be isolated or shared.');
  if (testHost && (connection !== 'isolated' || distribution !== 'development' || devExtension)) throw new Error('--test-host is only for isolated development builds without a --dev-extension.');
  const macId = testHost ? TEST_HOST.bundleIdentifier : BUNDLE_ID;
  if (distribution === 'release' && (connection !== 'shared' || !updateFeed || !updatePublicKey)) throw new Error('A release needs shared connection mode, an HTTPS update feed and an Ed25519 public key.');
  // The installed app is for daily use on this Mac: it never offers updates. Isolated is only for qualifying it.
  if (distribution === 'installed' && (updateFeed || updatePublicKey)) throw new Error('An installed build has no update feed; build a release for signed updates.');
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(version) || !Number.isSafeInteger(dataMin) || !Number.isSafeInteger(dataMax) || dataMin > dataMax) throw new Error('Invalid release version or data-compatibility range.');
  if (!archive || !path.isAbsolute(archive) || !fs.statSync(archive).isFile()) throw new Error('A readable absolute VSCodium archive path is required.');
  const digest = sha256(archive);
  if (digest !== expectedSha256) throw new Error(`VSCodium archive digest mismatch: expected ${expectedSha256}, got ${digest}.`);
  if (!vsix || !path.isAbsolute(vsix) || !fs.statSync(vsix).isFile()) throw new Error('A readable absolute Overseer VSIX path is required.');
  fs.mkdirSync(root, { recursive: true });
  const priorFile = path.join(root, 'build.json');
  if (fs.existsSync(priorFile)) {
    const prior = JSON.parse(fs.readFileSync(priorFile, 'utf8'));
    if ((prior.connection || 'isolated') !== connection || (prior.distribution || 'development') !== distribution) throw new Error('Use a separate standalone root when changing connection mode or distribution identity.');
  }
  const temp = fs.mkdtempSync(path.join(root, 'standalone-shell12-build-'));
  const finalApp = path.join(root, `${APP}.app`);
  const app = path.join(temp, `${APP}.app`);
  try {
    extractArchive(archive, temp);
    const source = fs.readdirSync(temp).map(name => path.join(temp, name)).find(p => p.endsWith('.app'));
    if (!source) throw new Error('The VSCodium archive contains no .app bundle.');
    const productFile = path.join(source, 'Contents/Resources/app/product.json');
    const infoFile = path.join(source, 'Contents/Info.plist');
    const product = JSON.parse(fs.readFileSync(productFile, 'utf8'));
    if (base.codeOssCommit && product.commit !== base.codeOssCommit) throw new Error('The upstream Code OSS commit does not match the accepted pin.');
    const upstreamFiles = require('./release').inventory(source);
    const info = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', infoFile], { quiet: true, encoding: 'utf8' }));
    assertIdentity(product, info, identityFor(distribution));
    fs.rmSync(path.join(source, 'Contents/_CodeSignature'), { recursive: true, force: true });
    fs.renameSync(source, app);
    const oldExecutable = path.join(app, 'Contents/MacOS', info.CFBundleExecutable);
    const executable = path.join(app, 'Contents/MacOS', APP);
    fs.renameSync(oldExecutable, executable);
    // Overseer Dev runs the given source folder however it is opened (Dock, Finder, open), so it
    // always hot-reloads: the bundle's executable is a launcher for the real binary beside it.
    // Never the keychain: the editor base opens "<app> Safe Storage" at startup, and every rebuild's
    // new ad-hoc signature makes macOS ask again with no one there to answer. Overseer keeps no
    // secrets in it, so the app runs with Chromium's mock keychain. The release build (signed with a
    // stable identity) keeps the real keychain.
    const launchArgs = [...(distribution === 'release' ? [] : ['--use-mock-keychain']),
      ...(devExtension ? [`--extensionDevelopmentPath=${JSON.stringify(devExtension)}`] : [])];
    if (launchArgs.length) {
      fs.renameSync(executable, executable + '.bin');
      // The app's CLI (bin/overseer: --install-extension, --list-extensions) runs this executable as
      // Node (ELECTRON_RUN_AS_NODE), which rejects Chromium flags ("bad option: --use-mock-keychain").
      fs.writeFileSync(executable, `#!/bin/sh\n[ -n "$ELECTRON_RUN_AS_NODE" ] && exec "$(dirname "$0")/${APP}.bin" "$@"\nexec "$(dirname "$0")/${APP}.bin" ${launchArgs.join(' ')} "$@"\n`, { mode: 0o755 });
    }
    // Electron derives helper bundle names from the main executable. Rename all four helpers with
    // it; leaving VSCodium's names makes the branded executable abort before its first window.
    const frameworks = path.join(app, 'Contents/Frameworks');
    for (const suffix of ['', ' (Renderer)', ' (GPU)', ' (Plugin)']) {
      const oldName = `VSCodium Helper${suffix}`;
      const oldHelper = path.join(frameworks, oldName + '.app');
      if (!fs.existsSync(oldHelper)) continue; // the tiny unit fixture has no Electron helpers
      const newName = `${APP} Helper${suffix}`;
      const oldBin = path.join(oldHelper, 'Contents/MacOS', oldName);
      const newBin = path.join(oldHelper, 'Contents/MacOS', newName);
      fs.renameSync(oldBin, newBin);
      const helperInfo = path.join(oldHelper, 'Contents/Info.plist');
      plist(helperInfo, 'CFBundleName', newName);
      plist(helperInfo, 'CFBundleIdentifier', `${macId}.helper${suffix.toLowerCase().replace(/[^a-z]+/g, '') ? '.' + suffix.toLowerCase().replace(/[^a-z]+/g, '') : ''}`);
      fs.renameSync(oldHelper, path.join(frameworks, newName + '.app'));
    }
    const oldCli = path.join(app, 'Contents/Resources/app/bin/codium');
    if (fs.existsSync(oldCli)) {
      const cli = path.join(path.dirname(oldCli), 'overseer');
      fs.writeFileSync(cli, fs.readFileSync(oldCli, 'utf8').replace('$CONTENTS/MacOS/VSCodium', `$CONTENTS/MacOS/${APP}`));
      fs.chmodSync(cli, 0o755); fs.rmSync(oldCli);
    }
    Object.assign(product, {
      nameShort: APP, nameLong: APP, applicationName: APPLICATION, dataFolderName: DATA_FOLDER, overseerUserDataName: USER_DATA,
      urlProtocol: URL_SCHEME, darwinBundleIdentifier: BUNDLE_ID,
      sharedDataFolderName: DATA_FOLDER + '-shared', serverDataFolderName: DATA_FOLDER + '-server',
      commit: product.commit || `vscodium-${base.release}`,
    });
    // Keep Open VSX, including its Eclipse control feed. Upstream also
    // allows Marketplace badges in extension readmes, which can fetch from
    // Microsoft even with Open VSX configured as the gallery.
    const marketplace = /marketplace\.visualstudio\.com|vsassets\.io/i;
    if (Array.isArray(product.extensionAllowedBadgeProviders)) {
      product.extensionAllowedBadgeProviders = product.extensionAllowedBadgeProviders.filter(host => !marketplace.test(host));
    }
    if (marketplace.test(JSON.stringify(product))) throw new Error('The standalone product must not configure Microsoft Marketplace endpoints.');
    delete product.updateUrl; delete product.aiConfig; delete product.surveyUrl;
    delete product.voiceWsUrl;
    delete product.telemetryAiKey; delete product.telemetryEndpoint; delete product.appCenter;
    for (const name of Object.keys(product)) if (/telemetry|experiment|survey|configurationSync|defaultChatAgent|copilot/i.test(name)) delete product[name];
    product.enableTelemetry = false;
    // Overseer's own links (its notifications, the menu bar, the phone: <scheme>://beelol.overseer/...)
    // open with no "Allow 'Overseer' extension to open this URI?" prompt. Code OSS skips that prompt
    // only for the extension ids listed here; every other extension's links still ask.
    product.trustedExtensionProtocolHandlers = ['beelol.overseer'];
    // This pin's default-account service unconditionally reads this metadata at startup. Keep
    // the structural contract inert: no extension, provider, endpoint, login or AI service.
    product.defaultChatAgent = { extensionId: '', chatExtensionId: '', provider: { default: { id: '', name: '' }, enterprise: { id: '', name: '' } }, providerScopes: [], completionsAdvancedSetting: '' };
    product.sourceUrl = 'https://github.com/beelol/overseer';
    product.reportIssueUrl = 'https://github.com/beelol/overseer/issues';
    product.documentationUrl = product.sourceUrl + '#readme';
    product.requestFeatureUrl = product.reportIssueUrl;
    // Hide upstream promotions until Overseer has its own destinations. Keep
    // editor shortcut references and the pinned remote server download intact.
    for (const key of ['checksumFailMoreInfoUrl', 'introductoryVideosUrl', 'releaseNotesUrl',
      'tipsAndTricksUrl', 'twitterUrl', 'downloadUrl']) delete product[key];
    // Patchset file-window-tabs: the one anchored workbench edit that lets only the File window show
    // tabs (native/file-window-tabs.cjs). VSCodium checks its own files' integrity, so the edited
    // file's checksum is updated with it; a pin without exactly one anchor is refused.
    const fileTabs = require('./native/file-window-tabs.cjs');
    const workbenchFile = path.join(app, 'Contents/Resources/app', fileTabs.FILE);
    const workbench = fileTabs.patch(fs.readFileSync(workbenchFile, 'utf8'));
    fs.writeFileSync(workbenchFile, workbench);
    if (product.checksums?.[fileTabs.CHECKSUM_KEY]) product.checksums[fileTabs.CHECKSUM_KEY] = fileTabs.checksum(workbench);
    fs.writeFileSync(path.join(app, 'Contents/Resources/app/product.json'), JSON.stringify(product, null, 2) + '\n');
    const appInfo = path.join(app, 'Contents/Info.plist');
    // CFBundleName stays APP: Electron finds its helper apps ("<CFBundleName> Helper.app") by it.
    plist(appInfo, 'CFBundleName', APP);
    plist(appInfo, 'CFBundleDisplayName', testHost ? TEST_HOST.name : APP);
    plist(appInfo, 'CFBundleIdentifier', macId);
    if (testHost) plist(appInfo, 'LSUIElement', true);
    plist(appInfo, 'CFBundleExecutable', APP);
    plist(appInfo, 'CFBundleIconFile', 'AppIcon');
    plist(appInfo, 'CFBundleIconName', 'AppIcon');
    if (info.CFBundleDocumentTypes?.some(type => type.CFBundleTypeName === 'VSCodium document')) {
      plist(appInfo, 'CFBundleDocumentTypes', info.CFBundleDocumentTypes.map(type =>
        type.CFBundleTypeName === 'VSCodium document'
          ? { ...type, CFBundleTypeName: 'Overseer document' }
          : type));
    }
    plist(appInfo, 'CFBundleURLTypes', [{ CFBundleURLName: macId, CFBundleURLSchemes: [testHost ? TEST_HOST.urlScheme : URL_SCHEME] }]);
    // The app's icon, made as every Mac helper's is (AC-179): AppIcon.icns from the brand's macOS icon
    // and the Icon Composer catalog that macOS 26 draws in its own shape.
    brandIcon(app, temp, repo);
    fs.rmSync(path.join(app, 'Contents/Resources/VSCodium.icns'), { force: true });
    // AC-327: the only audio Overseer ships is the Overseer pack's tones, inside
    // the daemon. The base app's own sound files (editor accessibility signals, voice samples) are
    // removed; test/unit/packaged-audio.js lists any audio file left in a built app and fails on it.
    const AUDIO = /\.(mp3|wav|m4a|aac|ogg|oga|opus|caf|aiff?|flac|wma|mid|midi)$/i;
    const stripAudio = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory() && !e.isSymbolicLink()) stripAudio(p); else if (e.isFile() && AUDIO.test(e.name)) fs.rmSync(p); } };
    stripAudio(path.join(app, 'Contents'));

    const unpacked = path.join(temp, 'vsix');
    fs.mkdirSync(unpacked);
    extractArchive(vsix, unpacked);
    const extension = path.join(unpacked, 'extension');
    if (!fs.existsSync(path.join(extension, 'package.json'))) throw new Error('The VSIX has no extension/package.json.');
    const builtIn = path.join(app, 'Contents/Resources/app/extensions/overseer');
    fs.rmSync(builtIn, { recursive: true, force: true });
    withArchiveModes(() => fs.cpSync(extension, builtIn, { recursive: true }));
    fs.writeFileSync(path.join(builtIn, 'standalone.json'), JSON.stringify({ mode: connection }) + '\n');
    const daemon = fs.readdirSync(path.join(builtIn, 'bin')).find(name => name.startsWith('overseerd-'));
    if (!daemon) throw new Error('The bundled extension has no overseerd binary.');
    if (connection === 'isolated') fs.writeFileSync(path.join(builtIn, 'bin', DEV_MARKER), INSTANCE + '\n');
    else {
      // A developer-marked binary must never become a production binary by removing its marker.
      if (fs.existsSync(path.join(builtIn, 'bin', DEV_MARKER))) throw new Error('A shared-daemon app needs an unmarked production VSIX. Build it from qualified source; do not relabel a dev binary.');
    }
    fs.chmodSync(path.join(builtIn, 'bin', daemon), 0o755);

    const appRoot = path.join(app, 'Contents/Resources/app');
    const startupFiles=require('./install-bootstrap').install(appRoot,repo);
    const packageFile = path.join(appRoot, 'package.json');
    const upstreamPackage = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    if (upstreamPackage.main !== './out/main.js' || upstreamPackage.type !== 'module') throw new Error('The pinned upstream bootstrap changed. Review the native-window seam before packaging.');
    fs.cpSync(path.join(__dirname, 'native'), path.join(appRoot, 'overseer-native'), { recursive: true });
    // Patchset overseer-first-surface: refuse upstream drift before packaging, then carry the design
    // tokens and the canonical brand mark it paints with (never hard-coded copies).
    require('./native/first-surface.cjs').assertUpstream(fs.readFileSync(path.join(appRoot, 'out/vs/code/electron-browser/workbench/workbench.html'), 'utf8'));
    fs.copyFileSync(path.join(repo, 'extension/design/tokens.js'), path.join(appRoot, 'overseer-native/first-surface-tokens.cjs'));
    fs.copyFileSync(path.join(repo, 'docs/design/brand/exports/overseer-logo-128.png'), path.join(appRoot, 'overseer-native/first-surface-mark.png'));
    upstreamPackage.main = './overseer-native/bootstrap.mjs';
    upstreamPackage.name = APPLICATION;
    upstreamPackage.author = { name: 'Overseer' };
    fs.writeFileSync(packageFile, JSON.stringify(upstreamPackage, null, 2) + '\n');
    const overseerCommit = recipeSource.head;
    const provenance = { version, overseerCommit, sourceDirty:recipeSource.dirty, recipeInputSha256, codeOssCommit: product.commit, dataMin, dataMax, bundleIdentifier: BUNDLE_ID, platform: base.platform };
    fs.writeFileSync(path.join(appRoot, 'overseer-native/release.json'), JSON.stringify(provenance, null, 2) + '\n');
    fs.writeFileSync(path.join(appRoot, 'overseer-native/connection.json'), JSON.stringify({ mode: connection }) + '\n');
    fs.copyFileSync(path.join(__dirname, 'update.cjs'), path.join(appRoot, 'overseer-native/update.cjs'));
    fs.copyFileSync(path.join(__dirname, 'atomic-update.cjs'), path.join(appRoot, 'overseer-native/atomic-update.cjs'));
    fs.copyFileSync(path.join(repo, 'scripts/deploy-lease.js'), path.join(appRoot, 'overseer-native/deploy-lease.cjs'));
    if (updateFeed) {
      const address = new URL(updateFeed);
      if (address.protocol !== 'https:' || address.username || address.password) throw new Error('The update feed must be HTTPS without embedded credentials.');
      const key = crypto.createPublicKey(fs.readFileSync(updatePublicKey));
      if (key.asymmetricKeyType !== 'ed25519') throw new Error('The update public key must use Ed25519.');
      fs.writeFileSync(path.join(appRoot, 'overseer-native/update-key.pem'), key.export({ type: 'spki', format: 'pem' }));
      fs.writeFileSync(path.join(appRoot, 'overseer-native/update.json'), JSON.stringify({ feed: updateFeed, ...provenance }) + '\n');
    }

    const profile = path.join(root, 'profile');
    for (const file of [profile, path.join(root, 'extensions')]) if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('Standalone profile/extension directories cannot be symbolic links.');
    fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
    const defaults = PROFILE_DEFAULTS;
    const settingsFile = path.join(profile, 'User/settings.json');
    // Existing profiles belong to their user, including Workspace Trust and manual chrome choices.
    // Do not parse/rewrite JSONC or replace those choices during an application rebuild.
    if (!fs.existsSync(settingsFile)) fs.writeFileSync(settingsFile, JSON.stringify(defaults, null, 2) + '\n');
    const inventory = fs.readdirSync(path.join(appRoot, 'extensions')).sort().flatMap(name => {
      const file = path.join(appRoot, 'extensions', name, 'package.json');
      if (!fs.existsSync(file)) return [];
      const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
      return [{ directory: name, id: [entry.publisher, entry.name].filter(Boolean).join('.'), version: entry.version,
        license: entry.license || 'See bundled extension notices', source: entry.repository?.url || entry.repository || null, manifestSha256: sha256(file) }];
    });
    fs.writeFileSync(path.join(appRoot, 'overseer-native', 'extensions.json'), JSON.stringify({ gallery: product.extensionsGallery || null, extensions: inventory }, null, 2) + '\n');
    fs.writeFileSync(path.join(appRoot, 'overseer-native', 'compatibility.html'), require('./compatibility').page(inventory));
    // Every file the recipe adds outside the exact payload, with the recipe file it copies or how it
    // is generated. STANDALONE-AC-01 reconciliation fails on any added file missing from this list.
    const listFiles = (dir, rel = '') => fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)
      .flatMap(entry => entry.isDirectory() ? listFiles(path.join(dir, entry.name), rel + entry.name + '/') : [rel + entry.name]);
    const appFile = file => 'Contents/Resources/app/' + file;
    const downstreamFiles = [
      { path: 'Contents/Resources/Assets.car', source: ICON_CATALOG },
      { path: 'Contents/Resources/AppIcon.icns', generated: `canonical icon from ${BRAND_ICON}` },
      ...(launchArgs.length ? [{ path: `Contents/MacOS/${APP}`, generated: 'launcher for the renamed executable beside it: the mock keychain except in release, the development extension path, nothing for the CLI' }] : []),
      ...Object.entries(require('./install-bootstrap').SOURCES).map(([file, source]) => ({ path: appFile(file), source })),
      ...listFiles(path.join(__dirname, 'native')).map(file => ({ path: appFile('overseer-native/' + file), source: 'standalone/native/' + file })),
      { path: appFile('overseer-native/first-surface-tokens.cjs'), source: 'extension/design/tokens.js' },
      { path: appFile('overseer-native/first-surface-mark.png'), source: 'docs/design/brand/exports/overseer-logo-128.png' },
      { path: appFile('overseer-native/update.cjs'), source: 'standalone/update.cjs' },
      { path: appFile('overseer-native/atomic-update.cjs'), source: 'standalone/atomic-update.cjs' },
      { path: appFile('overseer-native/deploy-lease.cjs'), source: 'scripts/deploy-lease.js' },
      ...['release.json', 'connection.json', 'extensions.json', 'compatibility.html', ...(updateFeed ? ['update-key.pem', 'update.json'] : [])]
        .map(file => ({ path: appFile('overseer-native/' + file), generated: 'build provenance, connection mode and bundled-extension inventory' })),
    ].sort((a, b) => a.path < b.path ? -1 : 1);
    // Capture normalized content before code signing; signatures/notarization are the documented
    // excluded metadata. This list allows two clean input-identical builds to be compared exactly.
    const downstreamPatchsets = [{name:'first-paint-bootstrap',files:['overseer-native/early-activation.cjs',...startupFiles]}, { name: 'native-window-coordinator', files: ['package.json', 'overseer-native/bootstrap.mjs', 'overseer-native/coordinator.mjs', 'overseer-native/geometry.cjs'] },
      { name: 'overseer-first-surface', files: ['overseer-native/first-surface.cjs', 'overseer-native/first-surface-tokens.cjs', 'overseer-native/first-surface-mark.png'] },
      { name: fileTabs.PATCHSET, files: ['overseer-native/file-window-tabs.cjs', fileTabs.FILE] }];
    const normalizedBundle = require('./release').inventory(app);
    const after = new Map(normalizedBundle.map(file => [file.path, file]));
    const changedUpstreamFiles = upstreamFiles.filter(file => JSON.stringify(file) !== JSON.stringify(after.get(file.path))).map(file => file.path);
    for (const file of changedUpstreamFiles) {
      // AC-327: the base app's sound files are removed (only the Overseer tones ship, in the daemon).
      if (!after.has(file) && AUDIO.test(file)) continue;
      if (file === appFile(fileTabs.FILE) && downstreamPatchsets.some(patch => patch.name === fileTabs.PATCHSET && patch.files.includes(fileTabs.FILE))) continue;
      if (!/^Contents\/(?:Info\.plist$|MacOS\/|Frameworks\/VSCodium Helper|Resources\/(?:AppIcon|VSCodium)\.icns$|Resources\/app\/(?:package\.json$|product\.json$|bin\/codium$|extensions\/overseer\/))/.test(file)) throw new Error(`Unreported upstream source change: ${file}`);
    }
    sourcePolicy.assertUnchanged(repo,recipeSource);
    if (sign) run('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app], { quiet: true });
    // macOS keeps the icon it first drew for an app (in Finder's and the Dock's icon caches) until the
    // app's folder changes date, and the folder extracted from the VSCodium archive keeps the archive's
    // date through every build and install: an Overseer.app first registered with an older icon kept
    // that icon's gray square after later builds brought the catalog. Each build dates
    // the app's folder when it is made; install's ditto copy keeps that date.
    const builtAt = new Date();
    fs.utimesSync(app, builtAt, builtAt);
    const manifest = { criterion: 'STANDALONE-AC-12', instance: connection === 'isolated' ? INSTANCE : 'production', connection, app: finalApp, profile,
      distribution, ...(testHost ? { testHost: { ...TEST_HOST } } : {}), appName: APP, userDataName: USER_DATA, version, dataMin, dataMax, bundleIdentifier: BUNDLE_ID, applicationName: APPLICATION, urlScheme: URL_SCHEME,
      base: { ...base, archiveSha256: digest, codeOssCommit: product.commit }, vsixSha256: sha256(vsix),
      // Compatibility field: this is the recipe revision, not proof of the supplied VSIX source.
      overseerCommit, recipeCommit:recipeSource.head, sourceDirty:recipeSource.dirty, recipeInputSha256, recipeInputs:recipeSource.inputs,
      payloadProvenance:{status:'unqualified',vsixSha256:sha256(vsix),reason:'An explicit VSIX is an immutable input, not a full-source qualification. Consume the canonical shared release receipt before release.'},
      overlays: ['product metadata and canonical brand', 'base sound files removed (AC-327)', 'built-in exact-input Overseer extension', 'isolated editor profile', 'native-window coordinator', 'Overseer first surface', 'File window tabs'],
      executableSha256: sha256(executable), bundledExtensions: inventory,
      nativeExchange:{runtime:'/usr/bin/osascript',runtimeSha256:sha256('/usr/bin/osascript'),recoveryModuleSha256:sha256(path.join(__dirname,'atomic-update.cjs'))},
      changedUpstreamFiles, downstreamFiles,
      downstreamPatchsets };
    require('./release').enforcePatchBudget(manifest);
    fs.writeFileSync(path.join(root, 'normalized-bundle.json'), JSON.stringify({ source: provenance, signingMetadataExcluded: true, files: normalizedBundle }, null, 2) + '\n');
    sourcePolicy.assertUnchanged(repo,recipeSource);
    // A build failure leaves the prior app intact. Never replace a running shell; daemon state and
    // owner account folders are never part of this application transaction.
    const previous = path.join(root, 'previous.app');
    const hadPrevious = fs.existsSync(finalApp);
    if (hadPrevious) {
      const processes = run('ps', ['-axo', 'command='], { quiet: true, encoding: 'utf8' });
      if (processes.split('\n').some(line => line.includes(finalApp + '/Contents/'))) throw new Error('Close this standalone app before replacing its build. The previous app stays intact.');
      fs.rmSync(previous, { recursive: true, force: true });
      fs.renameSync(finalApp, previous);
    }
    try { fs.renameSync(app, finalApp); }
    catch (error) { if (hadPrevious) fs.renameSync(previous, finalApp); throw error; }
    const manifestTemp = path.join(root, 'build.json.tmp');
    fs.writeFileSync(manifestTemp, JSON.stringify(manifest, null, 2) + '\n');
    fs.renameSync(manifestTemp, path.join(root, 'build.json'));
    return manifest;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

// The installed app for daily use: an `installed` build (shared production daemon, packaged VSIX, no
// update feed) assembled in its own standalone root, then copied to ~/Applications/Overseer.app. An app
// already there is replaced only when it is an installed Overseer build and is not running.
function install({ archive, vsix, root, to, pin = base, sign = true, home = os.homedir() }) {
  const identity = identityFor('installed'), name = `${identity.APP}.app`;
  root = root || path.join(home, 'Library/Caches/standalone-overseer-installed');
  to = path.resolve(to || path.join(home, 'Applications', name));
  if (path.basename(to) !== name) throw new Error(`The installed app must be named ${name}.`);
  if (inside(repo, to)) throw new Error('The installed app cannot live inside the checkout.');
  if (fs.existsSync(to)) {
    if (fs.lstatSync(to).isSymbolicLink()) throw new Error(`${to} is a symbolic link; move it away first.`);
    const info = path.join(to, 'Contents/Info.plist');
    const current = fs.existsSync(info) ? JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', info], { quiet: true, encoding: 'utf8' })).CFBundleIdentifier : undefined;
    if (current !== identity.BUNDLE_ID) throw new Error(`${to} is not an installed Overseer build (${current || 'no bundle id'}); move it away first.`);
  }
  const running = () => run('ps', ['-axo', 'command='], { quiet: true, encoding: 'utf8' }).split('\n').some(line => line.includes(to + '/Contents/'));
  if (running()) throw new Error(`Quit ${identity.APP} before installing over it. The installed app stays as it is.`);
  const built = build({ root, archive, vsix, pin, sign, connection: 'shared', distribution: 'installed' });
  const parent = path.dirname(to);
  fs.mkdirSync(parent, { recursive: true });
  const staged = path.join(parent, `.${name}.installing-${process.pid}`), old = path.join(parent, `.${name}.replaced-${process.pid}`);
  for (const leftover of [staged, old]) fs.rmSync(leftover, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  try {
    run('ditto', [built.app, staged], { quiet: true });
    if (running()) throw new Error(`Quit ${identity.APP} before installing over it. The installed app stays as it is.`);
    const had = fs.existsSync(to);
    if (had) fs.renameSync(to, old);
    try { fs.renameSync(staged, to); }
    catch (error) { if (had) fs.renameSync(old, to); throw error; }
  } finally {
    // The new app is already in place; clearing the old copy is housekeeping. macOS can still be
    // writing into it (ENOTEMPTY), so retry, and never fail an install that succeeded over it.
    for (const leftover of [staged, old]) {
      try { fs.rmSync(leftover, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
      catch (error) { console.error(`Could not remove ${leftover} (${error.code || error.message}); the next install clears it.`); }
    }
  }
  return { ...built, installedApp: to };
}

function manifest(input) {
  const root = assertStandaloneRoot(input);
  const file = path.join(root, 'build.json');
  if (!fs.existsSync(file)) throw new Error(`No standalone build at ${root}.`);
  const built = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateBuild(root, built);
  return built;
}

function validateBuild(root, built) {
  let identity;
  try { identity = identityFor(built.distribution || 'development'); } catch { throw new Error('The standalone build manifest has a duplicate or unexpected application identity.'); }
  const { BUNDLE_ID, APPLICATION, URL_SCHEME } = identity;
  const connection = built.connection || 'isolated';
  if (!['isolated', 'shared'].includes(connection) || built.instance !== (connection === 'shared' ? 'production' : INSTANCE) || built.bundleIdentifier !== BUNDLE_ID ||
      built.applicationName !== APPLICATION || built.urlScheme !== URL_SCHEME) {
    throw new Error('The standalone build manifest has a duplicate or unexpected application identity.');
  }
  if (!inside(root, path.resolve(built.app)) || !inside(root, path.resolve(built.profile))) {
    throw new Error('The standalone build points outside its isolated root.');
  }
  const marker = path.join(built.app, 'Contents/Resources/app/extensions/overseer/bin', DEV_MARKER);
  if (connection === 'isolated' && (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8').trim() !== INSTANCE)) {
    throw new Error(`The bundled daemon is not marked ${INSTANCE}.`);
  }
  if (connection === 'shared' && fs.existsSync(marker)) throw new Error('The shared-daemon app contains a development binary.');
  return built;
}

function launch({ root: input, files = [], background = false }) {
  const built = manifest(input);
  const executable = path.join(built.app, 'Contents/MacOS', built.appName || path.basename(built.app, '.app'));
  const extensionDir = path.join(path.dirname(built.profile), 'extensions');
  fs.mkdirSync(extensionDir, { recursive: true });
  const args = [`--user-data-dir=${built.profile}`, `--extensions-dir=${extensionDir}`, '--skip-welcome', ...files];
  const child = spawn(executable, args, { detached: true, stdio: 'ignore' });
  child.unref();
  // The same executable owns the foreground window and the private profile. Never call `open` on
  // the bundle: LaunchServices would start an unqualified instance without these isolation flags.
  if (!background) child.once('error', error => console.error(`standalone launch: ${error.message}`));
  return child.pid;
}

module.exports = { APP, DISTRIBUTIONS, INSTANCE, TEST_HOST, PROFILE_DEFAULTS, BUNDLE_ID, APPLICATION, URL_SCHEME, DATA_FOLDER, DEV_MARKER,
  base, identityFor, sha256, assertStandaloneRoot, assertIdentity, build, install, manifest, validateBuild, launch };
