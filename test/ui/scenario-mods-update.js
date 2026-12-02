// AC-329: a GitHub mod whose ref names a newer commit shows "Update available" on its Mods card,
// previews the update as a diff and changes nothing until it is accepted; Overseer's own mods read
// their pinned GitHub source, never "Bundled". A local stand-in replaces GitHub (the catalog
// stand-ins of test/ui/mod-catalog.js, with Caveman following its main branch).
// Fixture harnesses only; no model and no login.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');
const { modsScreenshot, setModsWidth, clearModsWidth } = require('./mods-window');
const { catalogEnv } = require('./mod-catalog');
(async () => {
  const s = new Session('mods-update'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    // A copy of the stand-ins whose Caveman follows main, so a new commit there is an update.
    const stand = catalogEnv();
    const base = path.join(s.root, 'github'); fs.cpSync(stand.OVERSEER_TEST_GITHUB_BASE, base, { recursive: true });
    const entries = JSON.parse(fs.readFileSync(stand.OVERSEER_TEST_MOD_CATALOG, 'utf8'));
    entries.find(e => e.id === 'caveman').ref = 'main';
    const catalog = path.join(s.root, 'catalog.json'); fs.writeFileSync(catalog, JSON.stringify(entries));
    const repo = makeRepo(path.join(s.root, 'mods-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off', OVERSEER_TEST_GITHUB_BASE: base, OVERSEER_TEST_MOD_CATALOG: catalog });
    const cdp = await s.connect(); await s.waitOnline(90000);
    const p = s.ctl('mods.preview', { source: 'bundled:caveman', operation: 'install' });
    const installed = s.ctl('mods.install', { preview_id: p.id, fingerprint: p.fingerprint, confirm: true }).version;
    const rev = s.ctl('mods.list').revision;
    s.ctl('mods.bind', { expected_revision: rev, binding: { mod_id: 'caveman', version: installed.version, fingerprint: installed.fingerprint, scope: { kind: 'all_agents' }, enabled: true } });
    // The author pushes a newer commit to main.
    const dir = path.join(base, 'beelol/overseer-mod-caveman.git');
    fs.appendFileSync(path.join(dir, 'style.md'), '- FIXTURE-NEWER: one more rule.\n');
    cp.execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'feat: one more rule'], { cwd: dir });
    const newer = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    await cdp.command('Overseer: Mods');
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    const key = JSON.stringify(installed.fingerprint);
    // Opening Mods asks for updates; the card says so once the check is back.
    await view.waitFor(`[...document.querySelectorAll('[data-mod=${key}] .mod-tag')].some(t => t.textContent.trim() === 'Update available')`, 30000);
    check('the installed card has an Update available chip', true);
    check('the daemon lists the newer commit', s.ctl('mods.list').updates.some(u => u.mod_id === 'caveman' && u.commit === newer));
    const chips = await view.eval(`[...document.querySelectorAll('#mod-library .mod-tag')].map(t => t.textContent.trim())`);
    check('no card reads "Bundled"; catalog mods read GitHub', !chips.includes('Bundled') && chips.includes('GitHub'), chips);
    await view.eval(`(() => { const h = document.querySelector('[data-mod=${key}] .mod-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); })()`);
    await view.waitFor(`[...document.querySelectorAll('[data-mod=${key}] button')].some(b => b.textContent === 'Preview update')`, 10000);
    const text = await view.eval(`document.querySelector('[data-mod=${key}]').textContent`);
    check('Source and pin names the repository, its ref and the short commit', text.includes('github.com/beelol/overseer-mod-caveman @ main') && text.includes(installed.pin.commit.slice(0, 12)) && !text.includes('bundled:caveman'), text.slice(0, 600));
    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      for (const width of [1440, 640]) {
        await setModsWidth(cdp, width); await delay(1200);
        const size = await view.eval(`({ overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })`);
        check(`${theme} at ${width}: no horizontal overflow`, !size.overflow, size);
        await view.eval(`document.querySelector('[data-mod=${key}]').scrollIntoView()`);
        await modsScreenshot(s, `mods-update-${theme.toLowerCase().replace(/ /g, '-')}-${width}`);
      }
    }
    await clearModsWidth(cdp);
    await view.eval(`[...document.querySelectorAll('[data-mod=${key}] button')].find(b => b.textContent === 'Preview update').click()`);
    await view.waitFor(`!!document.getElementById('mod-update-diff')`, 20000);
    check('the preview shows the change as a diff', await view.eval(`document.getElementById('mod-update-diff').textContent.includes('FIXTURE-NEWER')`));
    check('the preview names the pinned repository, not bundled:caveman', await view.eval(`document.getElementById('mod-preview').textContent.includes('github.com/beelol/overseer-mod-caveman @ main')`));
    check('nothing changed before accepting', s.ctl('mods.list').installed.filter(v => v.id === 'caveman').length === 1);
    await view.eval(`document.getElementById('mod-preview').scrollIntoView()`); await modsScreenshot(s, 'mods-update-preview');
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
