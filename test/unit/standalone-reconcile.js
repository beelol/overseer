// STANDALONE-AC-01: two fixture assemblies reconcile against the pinned tree and the exact payload,
// and an unreported upstream change or added file fails the reconciliation.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');
const shell = require('../../standalone/shell');
const { reconcile } = require('../../standalone/reconcile');

const top = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-reconcile-unit-'));
const source = path.join(top, 'archive/VSCodium.app'), app = path.join(source, 'Contents/Resources/app');
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); if (mode) fs.chmodSync(file, mode); };
write(path.join(app, 'package.json'), JSON.stringify({ name: 'VSCodium', main: './out/main.js', type: 'module' }));
write(path.join(app, 'out/main.js'), '// upstream fixture\n');
write(path.join(app, 'out/vs/code/electron-browser/workbench/workbench.html'), `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; require-trusted-types-for 'script';"/></head><body aria-label=""></body></html>`);
write(path.join(app, 'out/vs/workbench/workbench.desktop.main.js'), 'class P{enforcePartOptions(e){return this.enforcedPartOptions.push(e),0}}async function create(){h.updateOptions({compact:n}),i.add(this.editorPartsView.registerPart(h)),h.create(p);}\n');
write(path.join(app, 'product.json'), JSON.stringify({ checksums: { 'vs/workbench/workbench.desktop.main.js': 'upstream' }, commit: shell.base.codeOssCommit, applicationName: 'codium', dataFolderName: '.vscode-oss', urlProtocol: 'vscodium', darwinBundleIdentifier: 'com.vscodium', telemetryEndpoint: 'https://upstream.example.invalid' }));
write(path.join(app, 'LICENSE.txt'), 'upstream license\n');
write(path.join(source, 'Contents/MacOS/VSCodium'), '#!/bin/sh\n', 0o755);
write(path.join(source, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.vscodium</string><key>CFBundleExecutable</key><string>VSCodium</string><key>CFBundleName</key><string>VSCodium</string></dict></plist>`);
write(path.join(source, 'Contents/Resources/VSCodium.icns'), 'upstream fixture icon');
const archive = path.join(top, 'vscodium.zip');
cp.execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', path.join(top, 'archive'), archive]);
write(path.join(top, 'vsix/extension/package.json'), JSON.stringify({ name: 'overseer' }));
write(path.join(top, 'vsix/extension/LICENSE.txt'), 'MIT License\n');
write(path.join(top, 'vsix/extension/bin/overseerd-darwin-arm64'), '#!/bin/sh\n', 0o755);
const vsix = path.join(top, 'overseer.vsix');
cp.execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', path.join(top, 'vsix'), vsix]);

const roots = [0, 1].map(i => path.join(top, `standalone-build-${i}`));
// Inject the same change into both assemblies, as a recipe change would, so only reconciliation can see it.
function inject(relative, text) {
  for (const root of roots) {
    const built = shell.manifest(root), file = path.join(built.app, relative);
    write(file, text);
    const normalizedFile = path.join(root, 'normalized-bundle.json'), normalized = JSON.parse(fs.readFileSync(normalizedFile));
    normalized.files = normalized.files.filter(f => f.path !== relative).concat({ path: relative, mode: fs.statSync(file).mode & 0o777, sha256: crypto.createHash('sha256').update(text).digest('hex') }).sort((a, b) => a.path < b.path ? -1 : 1);
    fs.writeFileSync(normalizedFile, JSON.stringify(normalized, null, 2) + '\n');
  }
}
(async () => {
  try {
    const pin = { ...shell.base, sha256: shell.sha256(archive) };
    const built = roots.map(root => shell.build({ root, archive, vsix, pin, sign: false }));
    // A development checkout may carry uncommitted recipe edits; those are the only tolerated findings here.
    const tolerated = built[0].sourceDirty ? /recipe source was dirty|at the recipe commit/ : /^$/;
    const real = report => report.findings.filter(f => !tolerated.test(f));
    const clean = await reconcile({ builds: roots, archive, vsix, output: path.join(top, 'report-clean') });
    assert.deepStrictEqual(real(clean), [], 'two clean fixture assemblies reconcile completely');
    assert.ok(clean.reproducible.normalizedEqual && clean.reproducible.executablesEqual);
    assert.ok(clean.accounting.balanced, 'every assembled file is upstream, payload or a declared addition');
    assert.strictEqual(clean.upstreamTree.legalNotices.unchanged, 1, 'the upstream license is unchanged');
    assert.match(clean.payload.payloadSha256, /^[a-f0-9]{64}$/, 'the canonical payload digest is reported');
    assert.deepStrictEqual(clean.payload.declaredAdditions, ['extension/bin/overseer-dev-instance', 'extension/standalone.json']);
    assert.ok(clean.downstream.added.some(a => a.path.endsWith('overseer-native/coordinator.mjs') && a.source === 'standalone/native/coordinator.mjs'));
    const changes = clean.upstreamTree.changes.map(c => `${c.change} ${c.path}`).sort();
    assert.deepStrictEqual(changes, ['modified Contents/Info.plist', 'modified Contents/Resources/app/package.json', 'modified Contents/Resources/app/product.json', 'modified Contents/Resources/app/out/vs/workbench/workbench.desktop.main.js',
      'removed Contents/Resources/VSCodium.icns', 'renamed Contents/MacOS/VSCodium'].sort());
    assert.match(fs.readFileSync(path.join(top, 'report-clean/upstream-changes.diff'), 'utf8'), /-.*telemetryEndpoint/, 'the readable diff shows the removed telemetry endpoint');

    inject('Contents/Resources/app/overseer-native/unlisted.cjs', '// unlisted\n');
    inject('Contents/Resources/app/out/main.js', '// patched workbench\n');
    inject('Contents/Resources/app/LICENSE.txt', 'changed license\n');
    const tampered = await reconcile({ builds: roots, archive, vsix, output: path.join(top, 'report-tampered') });
    assert.strictEqual(tampered.complete, false);
    for (const expected of [/added file not reported by the builder: .*overseer-native\/unlisted\.cjs/, /unreported upstream change: modified .*out\/main\.js/,
      /upstream legal notice changed: .*LICENSE\.txt/, /builder report omits changed upstream file .*out\/main\.js/])
      assert.ok(tampered.findings.some(f => expected.test(f)), `${expected} is a finding`);

    fs.appendFileSync(path.join(shell.manifest(roots[1]).app, 'Contents/Resources/app/out/main.js'), '// only one build\n');
    const drifted = await reconcile({ builds: roots, archive, vsix, output: path.join(top, 'report-drift') });
    assert.ok(drifted.findings.some(f => /signed bundles differ outside signing metadata: .*out\/main\.js/.test(f)), 'a byte difference between the two builds is a finding');
    console.log('standalone reconciliation: two builds, pinned tree and payload reconcile; unreported changes fail: PASS');
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
