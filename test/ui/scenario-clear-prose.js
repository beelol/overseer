// AC-297 packaged UI. All turns use the synthetic Claude fixture; no paid or owner login calls.
// Rendered evidence is pending until this scenario actually runs against this branch's VSIX.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { dialog: confirmDialog, setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');
// The mods this scenario installs or turns on; the built-in harness settings are always listed too.
const MINE = ['clear-prose', 'caveman', 'less-tool-noise'];
(async () => {
  const s = new Session('clear-prose'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const mode = path.join(s.root, 'fixture-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'mods-repo'), { dirty: false }); fs.writeFileSync(mode, 'slow');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, FIXTURE_SLOW_MS: '60000', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_SLOW_MS' });
    const cdp = await s.connect(); await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 90000, 'extension activation');
    await cdp.command('Overseer: Mods');
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    const ready = () => view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false'`, 10000);
    const click = async label => { await view.eval(`(() => { const b = [...document.querySelectorAll('#mods button')].find(b => b.textContent === ${JSON.stringify(label)}); if (!b || b.disabled) throw new Error('Missing enabled control: ' + ${JSON.stringify(label)}); b.click(); })()`); };
    // The confirmation shows in the window hosting Mods (its own window in the standalone app).
    const dialog = label => confirmDialog(cdp, label);
    const mine = () => s.ctl('mods.list').installed.filter(v => MINE.includes(v.id));
    const expand = key => view.eval(`(() => { const h = document.querySelector('[data-mod=' + JSON.stringify(${JSON.stringify(key)}) + '] .mod-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    const rowSwitch = fp => `document.querySelector('[data-mod=${JSON.stringify(fp)}] .mod-line > .mod-switch')`;
    // One list (9b54d4f0b): the built-in harness settings are always rows of it, so 'No mods installed' never
    // shows. Each bundled mod is a collapsed row, off and not installed; its Preview is in the expanded row.
    await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && !!document.querySelector('[data-mod="available-clear-prose"]') && !!document.querySelector('[data-mod="available-less-tool-noise"]')`);
    const offRows = await view.eval(`['available-clear-prose', 'available-less-tool-noise'].map(k => { const r = document.querySelector('[data-mod=' + JSON.stringify(k) + ']'); return { k, on: r.querySelector('.mod-line > .mod-switch').getAttribute('aria-checked'), tags: [...r.querySelectorAll('.mod-tag')].map(t => t.textContent) }; })`);
    await expand('available-clear-prose'); await expand('available-less-tool-noise');
    const previews = await view.eval(`['Preview Clear prose', 'Preview Less tool noise'].map(l => [...document.querySelectorAll('#mods button')].filter(b => b.textContent === l).length)`);
    check('Clear prose and Less tool noise are off by default with shared preview controls', !mine().length && offRows.every(r => r.on === 'false' && r.tags.includes('Not installed')) && previews.every(n => n === 1), { offRows, previews });
    await click('Preview Clear prose'); await view.waitFor(`!!document.getElementById('mod-preview')`);
    check('Clear prose preview shows exact pinned text without installing', await view.eval(`(() => { const p = document.getElementById('mod-preview'); return p.textContent.includes('style.md') && p.textContent.includes('FIXTURE-CLEAR-PROSE'); })()`) && mine().length === 0);
    await click('Install after confirmation…'); await dialog('Install');
    await until(() => mine().some(x => x.id === 'clear-prose'), Boolean, 20000);
    const v = mine().find(x => x.id === 'clear-prose');
    await view.waitFor(`${rowSwitch(v.fingerprint)}?.getAttribute('aria-checked') === 'false'`, 20000); await expand(v.fingerprint);
    // Clear prose is version 2 since Mods v2 (20e080f75).
    check('confirmed pinned Clear prose installation keeps bindings empty', v?.id === 'clear-prose' && !s.ctl('mods.list').bindings.some(b => b.mod_id === 'clear-prose') && await view.waitFor(`(() => { const r = document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}]'); return r?.textContent.includes('Version and fingerprint') && r.textContent.includes('Version 2') && r.textContent.includes(${JSON.stringify(v.fingerprint)}); })()`, 10000).then(() => true, () => false));
    const cavemanPreview = s.ctl('mods.preview', { source: 'bundled:caveman', operation: 'install' });
    const caveman = s.ctl('mods.install', { preview_id: cavemanPreview.id, confirm: true }).version;
    let library = s.ctl('mods.list');
    const cavemanBinding = s.ctl('mods.bind', { expected_revision: library.revision, binding: { mod_id: caveman.id, version: caveman.version, fingerprint: caveman.fingerprint, scope: { kind: 'all_agents' }, enabled: true, required: false, locked: false, filters: { harnesses: [], accounts: [], models: [] } } }).binding;
    await click('Refresh'); await ready();
    // Caveman on for all agents: its row's switch is on.
    await view.waitFor(`${rowSwitch(caveman.fingerprint)}?.getAttribute('aria-checked') === 'true'`);
    // Owner (fa1a933d9, "Mods toggles only"): the switches are the scope; Clear prose's row switch turns it
    // on for all agents, the same scope as Caveman, and the daemon refuses the competing style.
    await view.eval(`(() => { const b = ${rowSwitch(v.fingerprint)}; if (!b || b.disabled) throw Error('missing Clear prose switch'); b.click(); })()`);
    await view.waitFor(`/conflict/i.test(document.querySelector('#mods .mod-error')?.textContent || '')`);
    check('rendered control refuses the competing Caveman style without changing Clear prose', !s.ctl('mods.list').bindings.some(b => b.mod_id === 'clear-prose') && await view.eval(`/conflict/i.test(document.body.textContent) && ${rowSwitch(v.fingerprint)}.getAttribute('aria-checked') === 'false'`));
    library = s.ctl('mods.list'); s.ctl('mods.unbind', { binding_id: cavemanBinding.id, expected_revision: library.revision });
    library = s.ctl('mods.list'); s.ctl('mods.remove', { mod_id: caveman.id, fingerprint: caveman.fingerprint, confirm: true, expected_revision: library.revision });
    const currentRevision = s.ctl('mods.list').revision;
    await click('Refresh');
    await view.waitFor(`document.getElementById('mods').dataset.revision === ${JSON.stringify(String(currentRevision))} && document.getElementById('mods').getAttribute('aria-busy') === 'false' && ${rowSwitch(v.fingerprint)}?.disabled === false`,
      10000, 'enabled Clear prose switch at current revision');
    await view.eval(`${rowSwitch(v.fingerprint)}.click()`);
    const enabled = await until(() => s.ctl('mods.list').bindings.some(b => b.mod_id === 'clear-prose' && b.scope.kind === 'all_agents' && b.enabled), Boolean, 10000);
    if (!enabled) throw new Error('Clear prose binding was not enabled through the rendered current revision');
    const run = s.ctl('task.create', { repo, harness: 'claude', title: 'Mods fixture agent', prompt: 'Synthetic long fixture turn' }).run.id;
    await until(() => s.ctl('mods.why', { run_id: run }).last_turn?.outcome === 'transport_accepted', Boolean, 10000);
    await click('Refresh'); await ready();
    // Applied turns and recent changes open from the Mods menu (9b54d4f0b).
    await click('Applied to a turn'); await click('Recent changes');
    await view.eval(`(() => { const n = document.getElementById('mod-inspect-run'); n.value = ${JSON.stringify(run)}; n.dispatchEvent(new Event('change')); })()`);
    await view.waitFor(`document.body.textContent.includes('Native system prompt accepted')`);
    const before = s.ctl('mods.why', { run_id: run }).last_turn;
    check('Applied view records the exact Clear prose version and text', before?.plan?.versions?.[0]?.fingerprint === v.fingerprint && before?.text?.includes('# Clear prose') && before?.text?.includes('FIXTURE-CLEAR-PROSE'));
    await view.eval(`${rowSwitch(v.fingerprint)}.click()`); await view.waitFor(`document.body.textContent.includes('Pending next turn')`);
    const after = s.ctl('mods.why', { run_id: run });
    check('mid-turn disable leaves immutable applied text and shows pending desired change', after.pending && after.last_turn.digest === before.digest && after.last_turn.applied_fingerprints.includes(v.fingerprint) && after.desired.versions.length === 0);
    const child = s.ctl('task.create', { repo, harness: 'claude', title: 'Observed native child', prompt: 'Synthetic child fixture' }).run.id;
    await until(() => s.ctl('mods.why', { run_id: child }).last_turn?.outcome === 'transport_accepted', Boolean, 10000);
    cp.execFileSync('sqlite3', [path.join(s.home, 'overseer.sqlite'), `UPDATE runs SET parent_run_id='${run}',relation_source='native' WHERE id='${child}'; DELETE FROM run_roles WHERE run_id='${child}';`]);
    await click('Refresh'); await ready();
    await view.eval(`(() => { const n = document.getElementById('mod-inspect-run'); n.value = ${JSON.stringify(child)}; n.dispatchEvent(new Event('change')); })()`);
    await view.waitFor(`document.body.textContent.includes('Inherited parent turn')`);
    check('rendered native child inherits the immutable accepted parent turn without direct injection', s.ctl('mods.why', { run_id: child }).inheritance?.applied_fingerprints?.includes(v.fingerprint) && await view.eval(`document.body.textContent.includes('Inherited parent turn')`));
    // A separate Overseer scope, without a paid turn. Owner (fa1a933d9): Where it applies is two
    // switches, Agents and Overseer, in the expanded row.
    await expand(v.fingerprint);
    await view.eval(`(() => { const b = document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-binding[data-scope="overseer"] .mod-switch'); if (!b || b.disabled || b.getAttribute('aria-checked') !== 'false') throw Error('missing Overseer switch'); b.click(); })()`);
    await until(() => s.ctl('mods.list').bindings.some(b => b.mod_id === 'clear-prose' && b.scope.kind === 'overseer' && b.enabled), Boolean, 10000);
    check('Overseer has its own Clear prose binding while the all-agents binding remains disabled', s.ctl('mods.list').bindings.some(b => b.mod_id === 'clear-prose' && b.scope.kind === 'overseer' && b.enabled) && s.ctl('mods.list').bindings.some(b => b.mod_id === 'clear-prose' && b.scope.kind === 'all_agents' && !b.enabled));
    await cdp.command('Overseer: Reconnect to Daemon'); await view.waitFor(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-tags')?.textContent.includes('On: Overseer')`);
    check('restart/reconnect retains bindings and honestly labels child and unsupported coverage', s.ctl('mods.list').bindings.filter(b => b.mod_id === 'clear-prose').length === 2 && await view.eval(`document.body.textContent.includes('Recent mod changes') && document.body.textContent.includes('Native children inherit only the immutable parent-turn context') && document.body.textContent.includes('Dynamic local model delivery is unqualified')`));
    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light', 'Overseer']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      for (const width of [1440, 640]) {
        // The width of the window hosting Mods (its own window in the standalone app); the view follows its frame.
        const dimensions = await setModsWidth(cdp, width);
        await view.waitFor(`Math.abs(innerWidth - ${dimensions.frame}) < 3`, 15000);
        const audit = await view.eval(auditExpression());
        const names = await view.eval(`([...document.querySelectorAll('input,select')].filter(e => e.offsetParent !== null && !e.closest('label') && !e.getAttribute('aria-label'))).length`);
        const size = await view.eval(`({ width: innerWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })`);
        check(`${theme} at ${width}: named controls and no horizontal overflow`, !size.overflow && !audit.overflow?.length && !audit.unnamed?.length && names === 0, { size, audit, unnamedFields: names });
        await view.eval(`window.scrollTo(0,0)`); await modsScreenshot(s, `clear-prose-${theme.toLowerCase().replace(/ /g, '-')}-${width}`);
      }
    }
    await clearModsWidth(cdp);
    s.ctl('run.interrupt', { run_id: run });
    // Owner (fa1a933d9, "Mods toggles only"): no Remove controls. Turning Clear prose off everywhere
    // is how it stops: its bindings end, the pinned version stays and the historical snapshot is kept.
    check('Mods has no Remove control', !(await view.eval(`[...document.querySelectorAll('#mods button')].some(b => /Remove/.test(b.textContent))`)));
    await expand(v.fingerprint);
    await view.eval(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-binding[data-scope="overseer"] .mod-switch').click()`);
    await until(() => s.ctl('mods.list').bindings.filter(b => b.mod_id === 'clear-prose').every(b => !b.enabled), Boolean, 10000);
    await view.waitFor(`[...document.querySelectorAll('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-switch')].every(b => b.getAttribute('aria-checked') === 'false')`, 10000);
    check('turned off everywhere, Clear prose reaches no scope while its pinned version and the historical snapshot remain', s.ctl('mods.list').bindings.filter(b => b.mod_id === 'clear-prose').every(b => !b.enabled) && mine().some(x => x.fingerprint === v.fingerprint) && s.ctl('mods.why', { run_id: run }).last_turn.digest === before.digest);
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
