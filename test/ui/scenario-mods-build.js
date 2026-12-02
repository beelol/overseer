// A recipe with a build (R7) on the Mods card: a fixture npm package installed by Overseer's own
// pinned pnpm, then the card's "Build" line in Overseer Dark and Overseer Light. Everything the
// build downloads is a loopback stand-in (the real pnpm 12.24.0 release read from disk by
// scripts/fetch-test-pnpm, this Mac's node, three fixture packages); no network, no model turn.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
const { served } = require('./mod-catalog');
const { modsScreenshot, setModsWidth, clearModsWidth } = require('./mods-window');

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const integrity = b => 'sha512-' + crypto.createHash('sha512').update(b).digest('base64');
function tgz(dir, top, files) {
  const stage = path.join(dir, 'stage-' + crypto.randomBytes(4).toString('hex'));
  for (const [name, text, mode] of files) {
    const file = path.join(stage, top, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text); if (mode) fs.chmodSync(file, mode);
  }
  const out = path.join(dir, 'out-' + crypto.randomBytes(4).toString('hex') + '.tgz');
  execFileSync('tar', ['--no-xattrs', '--no-mac-metadata', '-czf', out, '-C', stage, top], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return fs.readFileSync(out);
}
function serve(url, bytes) {
  const file = path.join(served(), url.replace(/^https:\/\//, ''));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

(async () => {
  const s = new Session('mods-build'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const work = path.join(s.root, 'fixture-build'); fs.mkdirSync(work, { recursive: true });
    const pnpm = fs.readFileSync(process.env.OVERSEER_TEST_PNPM_ARCHIVE || path.join(repoRoot, 'target/test-fixtures/pnpm-12.24.0-darwin-arm64.tar.gz'));
    if (sha256(pnpm) !== 'ea91160035f953190935084d392f0ae43f7a34eb27de5d447fa3485c57f97a64') throw Error('run scripts/fetch-test-pnpm first');
    serve('https://github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-arm64.tar.gz', pnpm);
    serve('https://registry.npmjs.org/-/npm/v1/security/advisories/bulk', '{}');
    const node = tgz(work, 'node-fixture', [['bin/node', fs.readFileSync(process.execPath), 0o755]]);
    const nodeUrl = 'https://nodejs.org/dist/v0.0.0-fixture/node-fixture-darwin-arm64.tar.gz';
    serve(nodeUrl, node);
    const depA = tgz(work, 'package', [['package.json', '{"name":"dep-a","version":"1.0.0"}'], ['index.js', 'DEP-A-OK\n']]);
    const depB = tgz(work, 'package', [['package.json', '{"name":"dep-b","version":"1.0.0","scripts":{"install":"node install.js"}}'], ['install.js', "require('fs').writeFileSync('built.txt', 'DEP-B-BUILT\\n');\n"]]);
    const app = tgz(work, 'package', [['package.json', '{"name":"fixture-app","version":"1.0.0","dependencies":{"dep-a":"1.0.0","dep-b":"1.0.0"}}'], ['index.js', 'export default 1;\n']]);
    serve('https://registry.npmjs.org/dep-a/-/dep-a-1.0.0.tgz', depA);
    serve('https://registry.npmjs.org/dep-b/-/dep-b-1.0.0.tgz', depB);
    serve('https://registry.npmjs.org/fixture-app/-/fixture-app-1.0.0.tgz', app);
    const lock = `lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n      fixture-app:\n        specifier: 1.0.0\n        version: 1.0.0\n\npackages:\n\n  dep-a@1.0.0:\n    resolution: {integrity: ${integrity(depA)}}\n\n  dep-b@1.0.0:\n    resolution: {integrity: ${integrity(depB)}}\n\n  fixture-app@1.0.0:\n    resolution: {integrity: ${integrity(app)}}\n\nsnapshots:\n\n  dep-a@1.0.0: {}\n\n  dep-b@1.0.0: {}\n\n  fixture-app@1.0.0:\n    dependencies:\n      dep-a: 1.0.0\n      dep-b: 1.0.0\n`;
    const recipe = path.join(work, 'recipe'); fs.mkdirSync(recipe);
    fs.writeFileSync(path.join(recipe, 'pnpm-lock.yaml'), lock);
    fs.writeFileSync(path.join(recipe, 'pnpm-audit.json'), JSON.stringify({ lock_sha256: sha256(lock), pnpm: '12.24.0', report: { advisories: {}, metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } } } }, null, 2));
    fs.writeFileSync(path.join(recipe, 'context.mjs'), "process.stdout.write(JSON.stringify({ text: 'fixture' }));\n");
    fs.writeFileSync(path.join(recipe, 'mod.toml'), `schema_version = 3
id = "fixture-build"
name = "Fixture build"
version = "1.0.0"
summary = "A fixture npm package installed by Overseer's own pnpm."

[sources.node]
url = "${nodeUrl}"
sha256 = "${sha256(node)}"
unpack = "tar.gz"

[build]
kind = "pnpm"
node = "node"
package = { name = "fixture-app", version = "1.0.0", integrity = "${integrity(app)}" }
lock = { source = "self", file = "pnpm-lock.yaml" }
audit = { source = "self", file = "pnpm-audit.json" }
scripts = ["dep-b"]

[[hooks.turn]]
action = "run"
interpreter = { source = "node", file = "bin/node" }
file = "context.mjs"
args = ["\${build}"]
output = "text"
timeout_ms = 10000
`);

    const repo = makeRepo(path.join(s.root, 'mods-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect(); await s.waitOnline(90000);
    const p = s.ctl('mods.preview', { source: recipe, operation: 'install' });
    const v = s.ctl('mods.install', { preview_id: p.id, fingerprint: p.fingerprint, confirm: true }).version;
    const listed = s.ctl('mods.list').installed.find(x => x.fingerprint === v.fingerprint);
    check('the recipe built with Overseer\'s pnpm and the list carries its build time', listed?.build?.pnpm === '12.24.0' && listed.build.duration_ms > 0 && listed.build.downloads === 3, listed?.build);

    await cdp.command('Overseer: Mods');
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    const key = JSON.stringify(v.fingerprint);
    await view.waitFor(`!!document.querySelector('[data-mod=' + ${JSON.stringify(key)} + ']')`, 20000);
    await view.eval(`(() => { const r = document.querySelector('[data-mod=' + ${JSON.stringify(key)} + ']'); const h = r.querySelector('.mod-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); })()`);
    const line = await until(() => view.eval(`(() => { const r = document.querySelector('[data-mod=' + ${JSON.stringify(key)} + ']'); const dt = [...r.querySelectorAll('dt, .mod-fact-label, th')].find(e => e.textContent.trim() === 'Build'); return dt ? dt.textContent + ': ' + dt.nextElementSibling.textContent : null; })()`), Boolean, 10000);
    check('the card shows the Build line', /Build/.test(line || '') && /Built in .* · 3 packages · Overseer's pnpm 12\.24\.0/.test(line || ''), line);
    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      await setModsWidth(cdp, 1440);
      await view.eval(`(() => { const r = document.querySelector('[data-mod=' + ${JSON.stringify(key)} + ']'); const dt = [...r.querySelectorAll('dt, .mod-fact-label, th')].find(e => e.textContent.trim() === 'Build'); (dt || r).scrollIntoView({ block: 'center' }); })()`);
      await new Promise(r => setTimeout(r, 800));
      await modsScreenshot(s, `mods-build-line-${theme.toLowerCase().replace(/ /g, '-')}`);
    }
    await clearModsWidth(cdp);
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
