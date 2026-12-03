// STANDALONE-AC-12: build a tiny fixture app/VSIX and prove every safety refusal without launching it.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const shell = require('../../standalone/shell');

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-shell12-unit-'));
const work = path.join(top, 'work'); fs.mkdirSync(work);
const archiveRoot = path.join(work, 'archive'); fs.mkdirSync(archiveRoot);
const source = path.join(archiveRoot, 'VSCodium.app');
const appResources = path.join(source, 'Contents/Resources/app');
const appMac = path.join(source, 'Contents/MacOS');
fs.mkdirSync(path.join(appResources, 'extensions'), { recursive: true }); fs.mkdirSync(appMac, { recursive: true });
fs.writeFileSync(path.join(appResources, 'package.json'), JSON.stringify({ name: 'VSCodium', main: './out/main.js', type: 'module' }));
fs.mkdirSync(path.join(appResources, 'out')); fs.writeFileSync(path.join(appResources, 'out/main.js'), '// upstream fixture\n');
// The pinned workbench document's policy, as the overseer-first-surface patchset reviews it.
const workbenchHtml = path.join(appResources, 'out/vs/code/electron-browser/workbench/workbench.html');
const workbenchPolicy = `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; require-trusted-types-for 'script';"/></head><body aria-label="">\n</body></html>`;
fs.mkdirSync(path.dirname(workbenchHtml), { recursive: true }); fs.writeFileSync(workbenchHtml, workbenchPolicy);
// The pinned workbench bundle's auxiliary editor window creation, as the file-window-tabs patchset edits it.
const workbenchBundle = path.join(appResources, 'out/vs/workbench/workbench.desktop.main.js');
const workbenchSource = 'class P{enforcePartOptions(e){return this.enforcedPartOptions.push(e),0}}async function create(){h.updateOptions({compact:n}),i.add(this.editorPartsView.registerPart(h)),h.create(p);}\n';
fs.mkdirSync(path.dirname(workbenchBundle), { recursive: true }); fs.writeFileSync(workbenchBundle, workbenchSource);
fs.writeFileSync(path.join(appResources, 'product.json'), JSON.stringify({ commit: shell.base.codeOssCommit, applicationName: 'codium', dataFolderName: '.vscode-oss', urlProtocol: 'vscodium', darwinBundleIdentifier: 'com.vscodium', enableTelemetry: true, telemetryEndpoint: 'https://telemetry.example.invalid', voiceWsUrl: 'wss://voice.example.invalid' }));
const upstreamProductPath = path.join(appResources, 'product.json');
const upstreamProduct = JSON.parse(fs.readFileSync(upstreamProductPath));
upstreamProduct.checksums = { 'vs/workbench/workbench.desktop.main.js': 'upstream-checksum' };
for (const key of ['checksumFailMoreInfoUrl', 'documentationUrl', 'introductoryVideosUrl', 'releaseNotesUrl',
  'requestFeatureUrl', 'tipsAndTricksUrl', 'twitterUrl', 'downloadUrl']) upstreamProduct[key] = 'https://upstream.example.invalid';
upstreamProduct.keyboardShortcutsUrlMac = 'https://upstream.example.invalid/shortcuts';
upstreamProduct.serverDownloadUrlTemplate = 'https://upstream.example.invalid/server-${os}-${arch}';
fs.writeFileSync(upstreamProductPath, JSON.stringify(upstreamProduct));
fs.writeFileSync(path.join(appMac, 'VSCodium'), '#!/bin/sh\n'); fs.chmodSync(path.join(appMac, 'VSCodium'), 0o755);
fs.writeFileSync(path.join(source, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.vscodium</string><key>CFBundleExecutable</key><string>VSCodium</string><key>CFBundleName</key><string>VSCodium</string><key>CFBundleDisplayName</key><string>VSCodium</string><key>CFBundleIconFile</key><string>Code.icns</string><key>CFBundleURLTypes</key><array/><key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeName</key><string>VSCodium document</string><key>CFBundleTypeExtensions</key><array><string>txt</string></array><key>CFBundleTypeRole</key><string>Editor</string></dict></array></dict></plist>`);
fs.writeFileSync(path.join(source, 'Contents/Resources/VSCodium.icns'), 'upstream fixture icon');
// The archive's app folder carries the archive's own date (VSCodium's release), as the real one does.
const archiveDate = new Date('2026-10-26T10:19:00Z');
fs.utimesSync(source, archiveDate, archiveDate);
const archive = path.join(top, 'vscodium.zip');
cp.execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', archiveRoot, archive]);

const vsixTree = path.join(work, 'vsix/extension/bin'); fs.mkdirSync(vsixTree, { recursive: true });
fs.writeFileSync(path.join(work, 'vsix/extension/package.json'), JSON.stringify({ name: 'overseer' }));
fs.writeFileSync(path.join(work, 'vsix/extension/readme.md'), 'fixture archive permissions\n');
fs.chmodSync(path.join(work, 'vsix/extension/readme.md'), 0o664);
fs.writeFileSync(path.join(vsixTree, 'overseerd-darwin-arm64'), '#!/bin/sh\n');
const vsix = path.join(top, 'overseer.vsix');
cp.execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', path.join(work, 'vsix'), vsix]);

const out = path.join(top, 'standalone-fixture');
try {
  assert.throws(() => shell.assertStandaloneRoot(path.join(top, 'ordinary')), /begin with standalone-/);
  assert.throws(() => shell.assertStandaloneRoot(path.join(os.homedir(), '.vscode/standalone-bad')), /production or source path/);
  assert.strictEqual(shell.assertStandaloneRoot(path.join(os.homedir(), 'standalone-safe')), path.join(os.homedir(), 'standalone-safe'));
  for (const product of [{applicationName:shell.APPLICATION},{darwinBundleIdentifier:shell.BUNDLE_ID},{dataFolderName:shell.DATA_FOLDER},{urlProtocol:shell.URL_SCHEME}]) assert.throws(() => shell.assertIdentity(product, {}), /duplicates/);
  assert.throws(() => shell.assertIdentity({}, {CFBundleIdentifier:shell.BUNDLE_ID}), /duplicates/);
  for (const location of ['.vscode-oss','.overseer','Library/Application Support/Code','Library/Application Support/VSCodium','Library/Application Support/Overseer',shell.DATA_FOLDER,'.overseer-desktop']) assert.throws(() => shell.assertStandaloneRoot(path.join(os.homedir(),location,'standalone-bad')), /production or source path/);
  assert.throws(() => shell.build({ root: out, archive, vsix, expectedSha256: '0'.repeat(64), sign: false }), /digest mismatch/);
  const priorMask = process.umask();
  const buildStarted = Date.now();
  const built = shell.build({ root: out, archive, vsix, expectedSha256: shell.sha256(archive), sign: false });
  // AC-179: macOS keeps an app's first icon until its folder changes date, so each build dates the
  // app's folder itself instead of keeping the VSCodium archive's date (the owner's gray square).
  assert.ok(fs.statSync(built.app).mtimeMs >= buildStarted - 2000, `the app's folder is dated by its build, not the archive (${fs.statSync(built.app).mtime.toISOString()})`);
  assert.strictEqual(process.umask(), priorMask, 'assembly restores its caller umask');
  // B1: the first-launch profile keeps VS Code's empty Chat secondary side bar out of Overseer's column.
  const seeded = JSON.parse(fs.readFileSync(path.join(built.profile, 'User/settings.json'), 'utf8'));
  assert.strictEqual(seeded['workbench.secondarySideBar.defaultVisibility'], 'hidden', 'the shipped profile hides the secondary side bar');
  assert.strictEqual(seeded['chat.disableAIFeatures'], true, "the shipped profile turns VS Code's own AI chat off");
  assert.deepStrictEqual(seeded, { ...shell.PROFILE_DEFAULTS }, 'the profile is seeded from the exported defaults');
  assert.strictEqual(fs.statSync(path.join(built.app, 'Contents/Resources/app/extensions/overseer/readme.md')).mode & 0o777, 0o664, 'assembly preserves actual ZIP member permissions');
  const brokenArchive = path.join(top, 'broken.zip'); fs.writeFileSync(brokenArchive, 'not a ZIP');
  assert.throws(() => shell.build({ root: out + '-broken', archive: brokenArchive, vsix, expectedSha256: shell.sha256(brokenArchive), sign: false }), /Command failed/);
  assert.strictEqual(process.umask(), priorMask, 'failed extraction also restores its caller umask');
  assert.strictEqual(shell.manifest(out).instance, shell.INSTANCE);
  for (const change of [{app:path.join(top,'outside.app')},{profile:path.join(top,'outside-profile')}]) assert.throws(() => shell.validateBuild(out,{...built,...change}), /outside its isolated root/);
  for (const change of [{bundleIdentifier:'com.microsoft.VSCode'},{applicationName:'code'},{instance:'production'}]) assert.throws(() => shell.validateBuild(out,{...built,...change}), /duplicate or unexpected application identity/);
  // The app's icon is the brand's, made as every Mac helper's is (scripts/macos-app-icon.js brandIcon).
  const icns = fs.readFileSync(path.join(built.app, 'Contents/Resources/AppIcon.icns'));
  assert.ok(icns.toString('ascii', 0, 4) === 'icns' && icns.includes('ic10'), 'AppIcon.icns holds the 1024 px brand icon');
  // macOS 26 shows the asset catalog's icon in the system's own shape, with no gray tile around it.
  assert.ok(fs.readFileSync(path.join(built.app, 'Contents/Resources/Assets.car')).equals(fs.readFileSync(path.join(__dirname, '../../docs/design/brand/exports/overseer-app-icon-macos.car'))), 'the app carries the compiled Icon Composer catalog');
  assert.ok(fs.existsSync(path.join(built.app, 'Contents/Resources/app/extensions/overseer/package.json')));
  const info = JSON.parse(cp.execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(built.app, 'Contents/Info.plist')], { encoding: 'utf8' }));
  assert.strictEqual(info.CFBundleIdentifier, shell.BUNDLE_ID);
  assert.strictEqual(info.CFBundleExecutable, shell.APP);
  // The development launcher adds the mock keychain for the app, never for its CLI (Electron as Node).
  const launcher = path.join(built.app, 'Contents/MacOS', shell.APP);
  fs.writeFileSync(launcher + '.bin', '#!/bin/sh\necho "$@"\n');
  const launched = env => cp.execFileSync(launcher, ['--install-extension', 'x.vsix'], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).trim();
  assert.strictEqual(launched({}), '--use-mock-keychain --install-extension x.vsix', 'the app gets the mock keychain');
  assert.strictEqual(launched({ ELECTRON_RUN_AS_NODE: '1' }), '--install-extension x.vsix', 'the CLI gets no Chromium flag');
  assert.strictEqual(info.CFBundleIconFile, 'AppIcon');
  assert.strictEqual(info.CFBundleIconName, 'AppIcon');
  assert.deepStrictEqual(info.CFBundleDocumentTypes, [{
    CFBundleTypeName: 'Overseer document',
    CFBundleTypeExtensions: ['txt'],
    CFBundleTypeRole: 'Editor',
  }]);
  assert.ok(!fs.existsSync(path.join(built.app, 'Contents/Resources/VSCodium.icns')));
  const product = JSON.parse(fs.readFileSync(path.join(built.app, 'Contents/Resources/app/product.json')));
  assert.strictEqual(product.enableTelemetry, false);
  // Overseer's own links open with no "Allow … to open this URI?" prompt; only its extension id is trusted.
  assert.deepStrictEqual(product.trustedExtensionProtocolHandlers, ['beelol.overseer']);
  assert.strictEqual(product.documentationUrl, 'https://github.com/beelol/overseer#readme');
  assert.strictEqual(product.requestFeatureUrl, 'https://github.com/beelol/overseer/issues');
  for (const key of ['checksumFailMoreInfoUrl', 'introductoryVideosUrl', 'releaseNotesUrl',
    'tipsAndTricksUrl', 'twitterUrl', 'downloadUrl']) assert.ok(!Object.hasOwn(product, key), key);
  assert.strictEqual(product.keyboardShortcutsUrlMac, upstreamProduct.keyboardShortcutsUrlMac);
  assert.strictEqual(product.serverDownloadUrlTemplate, upstreamProduct.serverDownloadUrlTemplate);
  assert.ok(!Object.hasOwn(product, 'telemetryEndpoint'));
  assert.ok(!Object.hasOwn(product, 'voiceWsUrl'));
  assert.notStrictEqual(product.sharedDataFolderName, '.vscode-oss-shared');
  // The pinned renderer expects this shape even with all built-in AI disabled. No service/login
  // may survive merely to satisfy that upstream structural requirement.
  assert.strictEqual(product.defaultChatAgent.chatExtensionId, '');
  assert.strictEqual(product.defaultChatAgent.extensionId, '');
  assert.strictEqual(product.defaultChatAgent.provider.default.id, '');
  assert.strictEqual(product.defaultChatAgent.provider.enterprise.id, '');
  assert.deepStrictEqual(product.defaultChatAgent.providerScopes, []);
  assert.ok(!/https?:|copilot|github/i.test(JSON.stringify(product.defaultChatAgent)));
  // AC05: a checksum-accepted archive with an incompatible bootstrap seam
  // must fail before publishing an app or profile. Exercise the actual builder.
  const upstreamPackageFile = path.join(appResources, 'package.json');
  const originalPackageBytes = fs.readFileSync(upstreamPackageFile);
  const conflictArchive = path.join(top, 'upstream-entry-conflict.zip');
  fs.writeFileSync(upstreamPackageFile, JSON.stringify({ ...JSON.parse(originalPackageBytes), main: './out/changed-main.js' }));
  cp.execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', archiveRoot, conflictArchive]);
  fs.writeFileSync(upstreamPackageFile, originalPackageBytes);
  const conflictRoot = out + '-entry-conflict';
  assert.throws(() => shell.build({ root: conflictRoot, archive: conflictArchive, vsix,
    expectedSha256: shell.sha256(conflictArchive), sign: false }), /upstream bootstrap changed/);
  assert.deepStrictEqual(fs.readdirSync(conflictRoot), [], 'drift refusal leaves no published app, profile or staging copy');
  // AC05: the first-surface patchset refuses a pinned workbench whose policy no longer allows it.
  assert.deepStrictEqual(built.downstreamPatchsets.map(p => p.name), ['first-paint-bootstrap', 'native-window-coordinator', 'overseer-first-surface', 'file-window-tabs']);
  // AC05: file-window-tabs makes its one anchored workbench edit, updates VSCodium's checksum for it
  // and reports it; a pin without exactly one anchor is refused.
  const fileTabs = require('../../standalone/native/file-window-tabs.cjs');
  const patchedBundle = fs.readFileSync(path.join(built.app, 'Contents/Resources/app', fileTabs.FILE), 'utf8');
  assert.ok(patchedBundle.includes('h.create(p);((part,store,element)=>') && patchedBundle.includes('data-overseer-tabs') && patchedBundle.includes('})(h,i,p);'), 'the auxiliary editor window watches the File window attribute');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(built.app, 'Contents/Resources/app/product.json'))).checksums[fileTabs.CHECKSUM_KEY], fileTabs.checksum(patchedBundle), 'the edited file keeps a valid integrity checksum');
  assert.ok(built.changedUpstreamFiles.includes('Contents/Resources/app/' + fileTabs.FILE), 'the edit is a reported upstream change');
  assert.throws(() => fileTabs.patch('h.create(p);'), /0 auxiliary editor window anchors|editor part options/, 'a pin without the anchor is refused');
  assert.throws(() => fileTabs.patch(workbenchSource + workbenchSource), /2 auxiliary editor window anchors/, 'a repeated anchor is refused');
  assert.throws(() => fileTabs.patch(patchedBundle), /already carries/, 'the edit is never applied twice');
  for (const file of ['first-surface.cjs', 'first-surface-tokens.cjs', 'first-surface-mark.png']) assert.ok(fs.existsSync(path.join(built.app, 'Contents/Resources/app/overseer-native', file)), file);
  const policyArchive = path.join(top, 'upstream-policy-drift.zip');
  fs.writeFileSync(workbenchHtml, workbenchPolicy.replace(" 'unsafe-inline'", ''));
  cp.execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', archiveRoot, policyArchive]);
  fs.writeFileSync(workbenchHtml, workbenchPolicy);
  const policyRoot = out + '-policy-drift';
  assert.throws(() => shell.build({ root: policyRoot, archive: policyArchive, vsix, expectedSha256: shell.sha256(policyArchive), sign: false }), /overseer-first-surface: .*inline styles/);
  assert.deepStrictEqual(fs.readdirSync(policyRoot), [], 'policy drift refusal leaves no published app, profile or staging copy');
  // Three distributions with their own identities: the hot-reloading "Overseer Dev", and the installed
  // and release apps, both "Overseer".
  assert.deepStrictEqual(shell.DISTRIBUTIONS, ['development', 'installed', 'release']);
  const ids = Object.fromEntries(shell.DISTRIBUTIONS.map(d => [d, shell.identityFor(d)]));
  assert.deepStrictEqual(ids.development, { APP: 'Overseer Dev', BUNDLE_ID: 'com.beelol.overseer.dev', APPLICATION: 'overseer-dev-app',
    URL_SCHEME: 'overseer-dev-app', DATA_FOLDER: '.overseer-dev-app', USER_DATA: 'overseer-dev-app' });
  assert.deepStrictEqual(ids.installed, { APP: 'Overseer', BUNDLE_ID: 'com.beelol.overseer.desktop', APPLICATION: 'overseer-app',
    URL_SCHEME: 'overseer-desktop', DATA_FOLDER: '.overseer-app', USER_DATA: 'overseer-app' });
  assert.deepStrictEqual(ids.release, { APP: 'Overseer', BUNDLE_ID: 'com.beelol.overseer.standalone', APPLICATION: 'overseer-desktop',
    URL_SCHEME: 'overseer-desktop', DATA_FOLDER: '.overseer-desktop', USER_DATA: 'overseer-desktop' });
  for (const field of ['BUNDLE_ID', 'APPLICATION', 'DATA_FOLDER', 'USER_DATA']) assert.strictEqual(new Set(Object.values(ids).map(i => i[field])).size, 3, `${field} is distinct per distribution`);
  for (const id of Object.values(ids)) assert.notStrictEqual(id.USER_DATA, 'Overseer', "no app opens the daemon's Application Support folder");
  assert.throws(() => shell.identityFor('beta'), /development, installed or release/);
  assert.throws(() => shell.build({ root: out + '-beta', archive, vsix, expectedSha256: shell.sha256(archive), sign: false, distribution: 'beta' }), /development, installed or release/);
  assert.strictEqual(path.basename(built.app), 'Overseer Dev.app');
  assert.strictEqual(info.CFBundleName, 'Overseer Dev');
  assert.strictEqual(product.nameLong, 'Overseer Dev');
  assert.strictEqual(product.overseerUserDataName, 'overseer-dev-app', 'the dev app has its own Application Support folder');
  assert.strictEqual(product.dataFolderName, '.overseer-dev-app');
  assert.throws(() => shell.build({ root: out, archive, vsix, expectedSha256: shell.sha256(archive), sign: false, connection: 'shared', distribution: 'installed' }), /separate standalone root/);
  assert.throws(() => shell.build({ root: out + '-installed-feed', archive, vsix, expectedSha256: shell.sha256(archive), sign: false, connection: 'shared', distribution: 'installed',
    updateFeed: 'https://example.invalid/feed.json', updatePublicKey: path.join(top, 'missing.pem') }), /no update feed/);
  // A hidden UI test host (scripts/test-ui-hosts.js): "Overseer Test", its own bundle id and scheme,
  // never in the Dock or ⌘-Tab (LSUIElement); inside, the same isolated development app.
  const testHost = shell.build({ root: out + '-test-host', archive, vsix, expectedSha256: shell.sha256(archive), sign: false, testHost: true });
  const testInfo = JSON.parse(cp.execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(testHost.app, 'Contents/Info.plist')], { encoding: 'utf8' }));
  assert.strictEqual(testInfo.CFBundleDisplayName, 'Overseer Test'); assert.strictEqual(testInfo.CFBundleName, 'Overseer Dev', 'Electron finds its helpers by it');
  assert.strictEqual(testInfo.CFBundleIdentifier, 'com.beelol.overseer.standalone.test'); assert.strictEqual(testInfo.LSUIElement, true);
  assert.deepStrictEqual(testInfo.CFBundleURLTypes.map(t => t.CFBundleURLSchemes), [['overseer-standalone-test']], 'never opens the owner\'s Overseer Dev links');
  assert.deepStrictEqual(testHost.testHost, shell.TEST_HOST); assert.strictEqual(testHost.connection, 'isolated'); assert.strictEqual(shell.manifest(out + '-test-host').instance, shell.INSTANCE);
  assert.strictEqual(info.LSUIElement, undefined, 'an ordinary build keeps its Dock icon');
  assert.throws(() => shell.build({ root: out + '-test-shared', archive, vsix, expectedSha256: shell.sha256(archive), sign: false, connection: 'shared', distribution: 'installed', testHost: true }), /only for isolated development/);
  const installed = shell.build({ root: out + '-installed', archive, vsix, expectedSha256: shell.sha256(archive), sign: false, connection: 'shared', distribution: 'installed' });
  assert.strictEqual(path.basename(installed.app), 'Overseer.app');
  assert.strictEqual(installed.distribution, 'installed'); assert.strictEqual(installed.connection, 'shared'); assert.strictEqual(installed.instance, 'production');
  assert.strictEqual(installed.bundleIdentifier, 'com.beelol.overseer.desktop'); assert.strictEqual(installed.userDataName, 'overseer-app');
  const installedInfo = JSON.parse(cp.execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(installed.app, 'Contents/Info.plist')], { encoding: 'utf8' }));
  assert.strictEqual(installedInfo.CFBundleIdentifier, 'com.beelol.overseer.desktop'); assert.strictEqual(installedInfo.CFBundleName, 'Overseer'); assert.strictEqual(installedInfo.CFBundleExecutable, 'Overseer');
  const installedProduct = JSON.parse(fs.readFileSync(path.join(installed.app, 'Contents/Resources/app/product.json')));
  assert.strictEqual(installedProduct.nameLong, 'Overseer'); assert.strictEqual(installedProduct.applicationName, 'overseer-app');
  assert.strictEqual(installedProduct.overseerUserDataName, 'overseer-app'); assert.ok(!Object.hasOwn(installedProduct, 'updateUrl'));
  const installedNative = path.join(installed.app, 'Contents/Resources/app/overseer-native');
  for (const file of ['update.json', 'update-key.pem']) assert.ok(!fs.existsSync(path.join(installedNative, file)), `the installed app offers no updates (${file})`);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(installedNative, 'connection.json'))), { mode: 'shared' });
  assert.ok(!fs.existsSync(path.join(installed.app, 'Contents/Resources/app/extensions/overseer/bin', shell.DEV_MARKER)), 'the installed app runs the unmarked production daemon');
  assert.strictEqual(shell.manifest(out + '-installed').distribution, 'installed');
  // install copies the installed build to its Applications folder, and replaces only an installed Overseer.
  const applications = path.join(top, 'Applications'), target = path.join(applications, 'Overseer.app');
  assert.throws(() => shell.install({ archive, vsix, root: out + '-install', to: path.join(applications, 'Other.app'), pin: { ...shell.base, sha256: shell.sha256(archive) }, sign: false }), /must be named Overseer.app/);
  const installStarted = Date.now();
  const first = shell.install({ archive, vsix, root: out + '-install', to: target, pin: { ...shell.base, sha256: shell.sha256(archive) }, sign: false });
  assert.strictEqual(first.installedApp, target);
  assert.ok(fs.statSync(target).mtimeMs >= installStarted - 2000, `the installed app's folder carries its build's date, so macOS draws its current icon (${fs.statSync(target).mtime.toISOString()})`);
  assert.strictEqual(JSON.parse(cp.execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' })).CFBundleIdentifier, 'com.beelol.overseer.desktop');
  shell.install({ archive, vsix, root: out + '-install', to: target, pin: { ...shell.base, sha256: shell.sha256(archive) }, sign: false });
  assert.deepStrictEqual(fs.readdirSync(applications), ['Overseer.app'], 'reinstalling leaves no staged or replaced copy');
  const foreign = path.join(top, 'foreign', 'Overseer.app'); fs.mkdirSync(path.join(foreign, 'Contents'), { recursive: true });
  cp.execFileSync('plutil', ['-create', 'xml1', path.join(foreign, 'Contents/Info.plist')]); cp.execFileSync('plutil', ['-insert', 'CFBundleIdentifier', '-string', 'com.example.other', path.join(foreign, 'Contents/Info.plist')]);
  assert.throws(() => shell.install({ archive, vsix, root: out + '-install', to: foreign, pin: { ...shell.base, sha256: shell.sha256(archive) }, sign: false }), /not an installed Overseer build/);
  const marker = path.join(built.app, 'Contents/Resources/app/extensions/overseer/bin', shell.DEV_MARKER);
  fs.unlinkSync(marker);
  assert.throws(() => shell.manifest(out), /not marked/);
  console.log('all passed');
} finally { fs.rmSync(top, { recursive: true, force: true }); }
