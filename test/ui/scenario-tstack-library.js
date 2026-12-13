// AC303 packaged library qualification. Private fixture daemon only; no model or owner account.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay } = require('./harness');
const { auditExpression } = require('./audit');
const { dialog: confirmDialog, setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');
(async () => {
  const s = new Session('tstack-library'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    // Like the daemon's own tests: no flagship Overtune, so tstack is the library's only installed mod.
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 90000);
    await cdp.command('Overseer: Mods');
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods panel missing');
    const ready = () => view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false'`, 20000);
    const click = async (label, scope = '#mods') => view.eval(`(() => { const b = [...document.querySelector(${JSON.stringify(scope)}).querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(label)}); if (!b || b.disabled) throw new Error('Missing control: ' + ${JSON.stringify(label)}); b.click(); })()`);
    const expand = key => view.eval(`(() => { const h = document.querySelector('[data-mod=' + JSON.stringify(${JSON.stringify(key)}) + '] .mod-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    await ready();
    // One list (9b54d4f0b): tstack is a row named by its .mod-name; its skills and preview are in the expanded row.
    await view.waitFor(`!!document.querySelector('[data-mod="available-tstack"]')`,15000);
    await expand('available-tstack');
    const before=s.ctl('mods.list'),bundled=before.available_bundled.find(v=>v.id==='tstack');
    const bundledManifest=JSON.stringify(bundled.manifest);
    const catalogText=await view.eval(`document.querySelector('[data-mod="available-tstack"]').textContent`);
    check('available tstack shows reviewed routes and all nine skill names before installation',!catalogText.includes('qualification pending')&&catalogText.includes('scope-controlled native discovery')&&['Codex','Claude Code','OpenCode'].every(n=>catalogText.includes(n))&&bundled.skills.length===9&&bundled.skills.every(n=>catalogText.includes(n))&&!before.installed.some(v=>v.id==='tstack'));
    await modsScreenshot(s, 'available-tstack');
    await click('Preview tstack');
    await view.waitFor(`document.getElementById('mod-preview')?.textContent.includes('tstack · install')`);
    const preview = await view.eval(`document.getElementById('mod-preview').textContent`);
    check('preview retains upstream pin and helper/support files without installing', preview.includes(bundled.manifest.sources.tstack.commit.slice(0, 12)) && preview.includes('skills/babysit-pr/scripts/pr-wait') && preview.includes('skills/full-send/agents/openai.yaml') && !s.ctl('mods.list').installed.some(v => v.id === 'tstack'));
    await click('Install after confirmation…');
    // The confirmation shows in the window hosting Mods (its own window in the standalone app).
    await confirmDialog(cdp, 'Install'); await ready();
    await until(() => s.ctl('mods.list').installed.some(v => v.id === 'tstack'), Boolean, 20000);
    const installed = s.ctl('mods.list'), v = installed.installed.find(v => v.id === 'tstack');
    if (!v) throw new Error('Confirmed installation not retained');
    await view.waitFor(`!!document.querySelector('#mod-library [data-mod=${JSON.stringify(v.fingerprint)}]')`);
    check('catalog presentation preserves the exact bundled fingerprint and immutable manifest',v.fingerprint===bundled.fingerprint&&JSON.stringify(v.manifest)===bundledManifest);
    const row = `#mod-library .mod-row[data-mod="${v.fingerprint}"]`;
    // The installed row is off: its switch unchecked and its state tag Off (the list no longer prints
    // 'Installed; no enabled bindings'); its version and fingerprint are in the expanded row.
    await expand(v.fingerprint);
    await view.waitFor(`document.querySelector(${JSON.stringify(row)})?.textContent.includes('Version and fingerprint')`, 20000);
    check('installed card shows exact version/fingerprint and remains off', await view.eval(`(() => { const r = document.querySelector(${JSON.stringify(row)}); return r.textContent.includes(${JSON.stringify(v.fingerprint)}) && r.textContent.includes(${JSON.stringify('Version ' + v.version)}) && r.querySelector('.mod-line > .mod-switch').getAttribute('aria-checked') === 'false' && r.querySelector('.mod-tag.mod-off')?.textContent === 'Off'; })()`) && !installed.bindings.some(b => b.fingerprint === v.fingerprint));
    await view.eval(`(() => { const row=document.querySelector(${JSON.stringify(row)}); [...row.querySelectorAll('details')].find(d => d.querySelector('summary').textContent === 'On-demand skills').open=true; })()`);
    const text = await view.eval(`document.querySelector(${JSON.stringify(row)}).textContent`);
    check('all nine skill names and qualified native routes render', v.skills.length === 9 && v.skills.every(n => text.includes(n)) && ['Codex', 'Claude Code', 'OpenCode'].every(name => text.includes(name)));
    check('unsupported routes, permissions and unavailable review limits stay explicit', ['CLI exec are unsupported', 'normal permissions', 'agent started with Auto in Codex or OpenCode', 'Missing reviewers stay unavailable', 'cannot erase session history'].every(value => text.includes(value)) && !text.includes('qualification pending'));
    // Owner (fa1a933d9, "Mods toggles only"): the scope form and its Enable/Disable buttons are gone;
    // Where it applies is the Agents and Overseer switches, and the row's switch is the Agents one.
    const agents = `${row} .mod-binding[data-scope="all_agents"]`;
    await view.eval(`(() => { const b = document.querySelector(${JSON.stringify(agents + ' .mod-switch')}); if (!b || b.disabled || b.getAttribute('aria-checked') !== 'false') throw Error('missing Agents switch'); b.click(); })()`);
    await view.waitFor(`document.querySelector(${JSON.stringify(agents)})?.dataset.enabled === 'true' && document.querySelector(${JSON.stringify(row + ' .mod-line > .mod-switch')}).getAttribute('aria-checked') === 'true'`);
    check('visible scope action persists exact pinned enabled binding', s.ctl('mods.list').bindings.some(b => b.fingerprint === v.fingerprint && b.enabled && b.scope.kind === 'all_agents'));
    await view.eval(`document.querySelector(${JSON.stringify(agents + ' .mod-switch')}).click()`);
    await view.waitFor(`document.querySelector(${JSON.stringify(agents)})?.dataset.enabled === 'false' && document.querySelector(${JSON.stringify(row + ' .mod-line > .mod-switch')}).getAttribute('aria-checked') === 'false'`);
    check('visible disable persists without removing the pinned library version', s.ctl('mods.list').bindings.filter(b => b.fingerprint === v.fingerprint).every(b => !b.enabled) && s.ctl('mods.list').installed.some(p => p.fingerprint === v.fingerprint));
    // AC-305: Mods opens in the center column beside the right primary conversation, so the
    // measured frame is the Mods editor group's own webview, not the first visible one.
    // In the standalone app Mods has a window of its own: the width applies to the window hosting it.
    for (const width of [1440, 640]) {
      const dimensions = await setModsWidth(cdp, width);
      await view.waitFor(`Math.abs(innerWidth-${dimensions.frame})<3`,15000);
      await view.eval(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'start'})`); await delay(300);
      const audit = await view.eval(auditExpression()), overflow = await view.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
      check(`library at ${width}: names and controls fit`, !overflow && !audit.overflow?.length && !audit.unnamed?.length, { requested:width,dimensions,overflow,audit });
      await modsScreenshot(s, `tstack-library-${width}`);
    }
    await clearModsWidth(cdp);
  } catch (error) { result.error = error.stack; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
