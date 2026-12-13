// Slice1B packaged UI. All turns use the synthetic Claude fixture; no paid or owner login calls.
// Rendered evidence is pending until this scenario actually runs against this branch's VSIX.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { dialog: confirmDialog, setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');
// The mods this scenario installs and turns on; Overtune (a flagship, on by default) is not one of them.
const MINE = ['caveman', 'trail-code', 'less-tool-noise'];
(async () => {
  const s = new Session('mods'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const mode = path.join(s.root, 'fixture-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'mods-repo'), { dirty: false }); fs.writeFileSync(mode, 'slow');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, FIXTURE_SLOW_MS: '60000', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_SLOW_MS',
      // Like the daemon's own tests: no flagship Overtune binding, so the fixture turn's plan holds Caveman alone.
      OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off' });
    const cdp = await s.connect(); await s.waitOnline(90000);
    await cdp.command('Overseer: Open Overseer View');
    const primary = await s.editorView("document.body.dataset.gridOnly === '' && !!document.querySelector('#task')");
    await primary.eval("const task=document.getElementById('task');task.value='Keep the independent Mods draft';task.dispatchEvent(new Event('input',{bubbles:true}));");
    await cdp.command('Overseer: Mods');
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    const regions = await cdp.evalWorkbench(`(() => { const frames=[...document.querySelectorAll('iframe.webview')].map(f=>{const r=f.getBoundingClientRect();return{origin:(()=>{try{return new URL(f.src).origin}catch{return null}})(),src:f.src,x:r.x,width:r.width,height:r.height};});return{primary:frames.find(f=>f.src.startsWith(${JSON.stringify(primary.context.origin)}+'/')),mods:frames.find(f=>f.src.startsWith(${JSON.stringify(view.context.origin)}+'/'))};})()`);
    // The standalone app opens Mods in a window of its own; VS Code opens it in the inspection column.
    if (process.env.OVERSEER_STANDALONE_TEST_BUILD) check('standalone: Mods opens in its own window, never beside the primary in the main window', regions.primary?.width>0 && regions.primary?.height>0 && !regions.mods, regions);
    else check('Mods opens in inspection beside the visible independent primary', regions.primary?.width>0 && regions.primary?.height>0 && regions.mods?.width>0 && regions.mods?.height>0 && regions.mods.x<regions.primary.x, regions);
    check('opening Mods preserves the independent primary draft', await primary.eval("document.getElementById('task').value === 'Keep the independent Mods draft'"));

    const ready = () => view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false'`, 10000);
    const click = async label => { await view.eval(`(() => { const b = [...document.querySelectorAll('#mods button')].find(b => b.textContent === ${JSON.stringify(label)}); if (!b || b.disabled) throw new Error('Missing enabled control: ' + ${JSON.stringify(label)}); b.click(); })()`); };
    // The confirmation shows in the window hosting Mods (its own window in the standalone app).
    const dialog = label => confirmDialog(cdp, label);
    const mine = () => s.ctl('mods.list').installed.filter(v => MINE.includes(v.id));
    const expand = key => view.eval(`(() => { const r = document.querySelector('[data-mod=' + JSON.stringify(${JSON.stringify(key)}) + ']'); const h = r.querySelector('.mod-head'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    const rowKey = name => view.eval(`[...document.querySelectorAll('#mod-library .mod-row')].find(r => r.querySelector('.mod-name')?.textContent === ${JSON.stringify(name)})?.dataset.mod`);
    await view.waitFor(`!!document.querySelector('[data-mod="available-caveman"]')`);
    // One plain list: a row per mod with a chevron, name, one line, adornments and one switch; no Preview in the list.
    // Mods v2 (20e080f75) adds a source tag (Built-in, Bundled · vN, GitHub, Folder) beside type, where it applies and state.
    const list = await view.eval(`[...document.querySelectorAll('#mod-list .mod-row')].map(r => ({ key: r.dataset.mod, name: r.querySelector('.mod-name').textContent, tags: [...r.querySelectorAll('.mod-tag')].map(t => t.textContent), kind: r.querySelector('.mod-tag.mod-kind')?.textContent, applies: r.querySelector('.mod-tag.mod-applies')?.textContent, state: r.querySelector('.mod-tag.mod-on, .mod-tag.mod-off')?.textContent, switches: r.querySelectorAll('.mod-line > .mod-switch').length, on: r.querySelector('.mod-line > .mod-switch').getAttribute('aria-checked'), chevron: !!r.querySelector('.mod-chevron'), open: r.dataset.open }))`);
    check('the Mods page is one list, built-ins included, each row with a chevron, type, where it applies and one switch', list.length >= 6 && list.every(r => r.chevron && r.kind && r.applies && r.state && r.switches === 1 && r.open === '0') && ['Claude Code settings', 'Codex settings', 'OpenCode settings', 'Caveman', 'Trail Code', 'Less tool noise'].every(n => list.some(r => r.name === n)), list);
    check('no Preview button in the collapsed list', !(await view.eval(`[...document.querySelectorAll('#mods button')].some(b => /^Preview/.test(b.textContent) && b.getClientRects().length)`)));
    check('Caveman, Trail Code and Less tool noise are off by default, not installed', !mine().length && ['Caveman', 'Trail Code', 'Less tool noise'].every(n => { const r = list.find(r => r.name === n); return r && r.on === 'false' && r.tags.includes('Not installed'); }), list);
    await view.eval(`window.scrollTo(0,0)`); await modsScreenshot(s, 'mods-list-collapsed');
    await expand('available-trail-code'); await modsScreenshot(s, 'mods-list-row-expanded');
    await click('Preview Trail Code'); await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && document.getElementById('mod-preview')?.textContent.includes('Trail Code · install · version 2.0.0')`);
    const trailPreview = await view.eval(`(() => { const p = document.getElementById('mod-preview'); return { exactVersion: p.textContent.includes('version 2.0.0'), exactPackage: p.textContent.includes("Builds @nanonets/graft 0.21.1 with Overseer's own pnpm 12.24.0"), privateSnapshot: p.textContent.includes("a private read-only copy of the turn's revision"), confirm: [...p.querySelectorAll('button')].some(b => b.textContent === 'Install after confirmation…') }; })()`);
    const trailInstalled = mine().length;
    check('Trail preview exposes its exact pin, private scope and explicit confirmation without installing', Object.values(trailPreview).every(Boolean) && trailInstalled === 0, { trailPreview, trailInstalled });
    await expand('available-caveman'); await click('Preview Caveman'); await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && document.getElementById('mod-preview')?.textContent.includes('Caveman · install · version 3')`);
    check('Caveman preview shows exact pinned text without installing', await view.eval(`(() => { const p = document.getElementById('mod-preview'); return p.textContent.includes('style.md') && p.textContent.includes('FIXTURE-CAVEMAN'); })()`) && mine().length === 0);
    await click('Install after confirmation…'); await dialog('Install'); await view.waitFor(`[...document.querySelectorAll('#mod-library .mod-row')].some(r => r.dataset.fingerprint && r.querySelector('.mod-name')?.textContent === 'Caveman')`);
    const v = mine().find(v => v.id === 'caveman'); await expand(v.fingerprint); check('confirmed pinned Caveman installation keeps bindings empty', v?.id === 'caveman' && !s.ctl('mods.list').bindings.some(b => b.mod_id === 'caveman') && await view.eval(`(() => { const r = [...document.querySelectorAll('.mod-row')].find(r => r.dataset.fingerprint === ${JSON.stringify(v?.fingerprint || '')} && r.textContent.includes('Version and fingerprint')); return r?.textContent.includes('Version 3') && r?.textContent.includes(${JSON.stringify(v?.fingerprint || '')}); })()`));
    // The row's one switch turns it on for all agents.
    await view.eval(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-line > .mod-switch').click()`);
    await until(() => s.ctl('mods.list').bindings.some(b => b.scope.kind === 'all_agents' && b.enabled), Boolean, 10000);
    check('the row switch enables Caveman for all agents and shows it on', await view.waitFor(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-line > .mod-switch')?.getAttribute('aria-checked') === 'true'`, 10000).then(() => true, () => false));
    const run = s.ctl('task.create', { repo, harness: 'claude', title: 'Mods fixture agent', prompt: 'Synthetic long fixture turn' }).run.id;
    await until(() => s.ctl('mods.why', { run_id: run }).last_turn?.outcome === 'transport_accepted', Boolean, 10000);
    await click('Refresh'); await ready();
    await click('Applied to a turn'); await click('Recent changes');
    await view.eval(`(() => { const n = document.getElementById('mod-inspect-run'); n.value = ${JSON.stringify(run)}; n.dispatchEvent(new Event('change')); })()`);
    await view.waitFor(`document.body.textContent.includes('Native system prompt accepted')`);
    const before = s.ctl('mods.why', { run_id: run }).last_turn;
    check('Applied view records the exact Caveman version, plan fingerprint and text', before?.plan?.versions?.[0]?.fingerprint === v.fingerprint && before?.plan_fingerprint?.length === 64 && before?.text?.includes('# Caveman') && before?.text?.includes('FIXTURE-CAVEMAN') && await view.eval(`document.body.textContent.includes(${JSON.stringify(before?.plan_fingerprint || '')})`));
    await view.eval(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-line > .mod-switch').click()`); await view.waitFor(`document.body.textContent.includes('Pending next turn')`);
    const after = s.ctl('mods.why', { run_id: run });
    check('mid-turn disable leaves immutable applied text and shows pending desired change', after.pending && after.last_turn.digest === before.digest && after.last_turn.applied_fingerprints.includes(v.fingerprint) && after.desired.versions.length === 0);
    const child = s.ctl('task.create', { repo, harness: 'claude', title: 'Observed native child', prompt: 'Synthetic child fixture' }).run.id;
    await until(() => s.ctl('mods.why', { run_id: child }).last_turn?.outcome === 'transport_accepted', Boolean, 10000);
    cp.execFileSync('sqlite3', [path.join(s.home, 'overseer.sqlite'), `UPDATE runs SET parent_run_id='${run}',relation_source='native' WHERE id='${child}'; DELETE FROM run_roles WHERE run_id='${child}';`]);
    await click('Refresh'); await ready();
    await view.eval(`(() => { const n = document.getElementById('mod-inspect-run'); n.value = ${JSON.stringify(child)}; n.dispatchEvent(new Event('change')); })()`);
    await ready();
    await view.waitFor(`document.body.textContent.includes('Inherited parent turn')`);
    const inherited = s.ctl('mods.why', { run_id: child }).inheritance;
    check('rendered native child inherits the immutable accepted parent plan without direct injection', inherited?.applied_fingerprints?.includes(v.fingerprint) && inherited?.plan_fingerprint === before.plan_fingerprint && await view.eval(`document.body.textContent.includes('Inherited parent turn') && document.body.textContent.includes(${JSON.stringify(before.plan_fingerprint)})`));
    // A separate Overseer scope, without a paid turn. Owner (fa1a933d9): Where it applies is two
    // switches, Agents and Overseer, in the expanded row; one repository or one agent is in a collapsed form below.
    await expand(v.fingerprint);
    await view.eval(`(() => { const b = document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-binding[data-scope="overseer"] .mod-switch'); if (!b || b.disabled || b.getAttribute('aria-checked') !== 'false') throw Error('missing Overseer switch'); b.click(); })()`);
    await until(() => s.ctl('mods.list').bindings.some(b => b.scope.kind === 'overseer' && b.enabled), Boolean, 10000);
    check('Overseer has its own Caveman binding while the all-agents binding remains disabled', s.ctl('mods.list').bindings.some(b => b.mod_id === 'caveman' && b.scope.kind === 'overseer' && b.enabled) && s.ctl('mods.list').bindings.some(b => b.mod_id === 'caveman' && b.scope.kind === 'all_agents' && !b.enabled));
    await cdp.command('Overseer: Reconnect to Daemon'); await view.waitFor(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-tags')?.textContent.includes('On: Overseer')`);
    check('restart/reconnect retains bindings and honestly labels child and unsupported coverage', s.ctl('mods.list').bindings.filter(b => b.mod_id === 'caveman').length === 2 && await view.eval(`document.body.textContent.includes('Recent mod changes') && document.body.textContent.includes('Native children inherit only the immutable parent-turn context') && document.body.textContent.includes('Dynamic local model delivery is unqualified')`));
    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light', 'Overseer']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      for (const width of [1440, 640]) {
        // The width of the window hosting Mods (its own window in the standalone app).
        await setModsWidth(cdp, width); await delay(1200);
        const audit = await view.eval(auditExpression());
        const names = await view.eval(`([...document.querySelectorAll('input,select')].filter(e => e.offsetParent !== null && !e.closest('label') && !e.getAttribute('aria-label'))).length`);
        const size = await view.eval(`({ width: innerWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })`);
        check(`${theme} at ${width}: named controls and no horizontal overflow`, !size.overflow && !audit.overflow?.length && !audit.unnamed?.length && names === 0, { size, audit, unnamedFields: names });
        await view.eval(`window.scrollTo(0,0)`); await modsScreenshot(s, `mods-${theme.toLowerCase().replace(/ /g, '-')}-${width}`);
      }
    }
    await clearModsWidth(cdp);
    await expand('available-trail-code'); await click('Preview Trail Code'); await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && document.getElementById('mod-preview')?.textContent.includes('Trail Code · install · version 2.0.0')`);
    await modsScreenshot(s, 'mods-trail-preview');
    s.ctl('run.interrupt', { run_id: run });
    // Owner (fa1a933d9, "Mods toggles only"): no Remove controls. Turning Caveman off everywhere
    // is how it stops: its bindings end, the pinned version stays and the historical snapshot is kept.
    check('Mods has no Remove control', !(await view.eval(`[...document.querySelectorAll('#mods button')].some(b => /Remove/.test(b.textContent))`)));
    await expand(v.fingerprint);
    await view.eval(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-binding[data-scope="overseer"] .mod-switch').click()`);
    await until(() => s.ctl('mods.list').bindings.filter(b => b.mod_id === 'caveman').every(b => !b.enabled), Boolean, 10000);
    await view.waitFor(`document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-tags')?.textContent.includes('Off') && [...document.querySelectorAll('[data-mod=${JSON.stringify(v.fingerprint)}] .mod-switch')].every(b => b.getAttribute('aria-checked') === 'false')`, 10000);
    check('turned off everywhere, Caveman reaches no scope while its pinned version and the historical snapshot remain', s.ctl('mods.list').bindings.filter(b => b.mod_id === 'caveman').every(b => !b.enabled) && mine().some(x => x.fingerprint === v.fingerprint) && s.ctl('mods.why', { run_id: run }).last_turn.digest === before.digest);
    // Mods story: one repository or one agent, from the form under the two switches.
    await expand(v.fingerprint);
    const narrow = `document.querySelector('[data-mod=${JSON.stringify(v.fingerprint)}] details.mod-narrow')`;
    const offered = await view.eval(`(() => { const d = ${narrow}; if (!d) return null; d.open = true; const f = d.querySelector('form'); const [scope, , agent] = f.querySelectorAll('select'); scope.value = 'agent'; scope.dispatchEvent(new Event('change')); agent.value = ${JSON.stringify(run)}; return { summary: d.querySelector('summary').textContent, scopes: [...scope.options].map(o => o.textContent), agent: agent.value }; })()`);
    await view.eval(`[...${narrow}.querySelectorAll('button')].find(b => b.textContent === 'Turn on for scope').click()`);
    await until(() => s.ctl('mods.list').bindings.some(b => b.mod_id === 'caveman' && b.scope.kind === 'agent' && b.scope.run_id === run && b.enabled), Boolean, 10000).catch(() => null);
    const bound = s.ctl('mods.list').bindings.filter(b => b.mod_id === 'caveman' && b.enabled).map(b => b.scope);
    check('"One repository or one agent" opens the form, and turning it on applies Caveman to that one agent only', offered?.summary === 'One repository or one agent' && JSON.stringify(offered.scopes) === JSON.stringify(['One repository', 'One agent']) && bound.length === 1 && bound[0].kind === 'agent' && bound[0].run_id === run, { offered, bound });
    await expand(v.fingerprint); await view.eval(`(() => { const d = ${narrow}; if (d) { d.open = true; d.scrollIntoView({ block: 'center' }); } })()`); await delay(400);
    await modsScreenshot(s, 'mods-one-agent');
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
