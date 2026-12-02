// Compare Mods rendering, drill-down and native baseline use private synthetic fixtures.
// No owner account, model, network, or paid turn is used.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');

const sqlText = value => `'${String(value).replace(/'/g, "''")}'`;
(async () => {
  const s = new Session('mods-compare'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'compare-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: path.join(repoRoot, 'fixtures/fake-harness/opencode-skills-fixture.mjs'), MOD_SKILL_CAPTURE:path.join(s.root,'skill-capture.jsonl'), MOD_NATIVE_LOG:path.join(s.root,'native-log.jsonl'), OVERSEER_HARNESS_ENV_PASSTHROUGH:'MOD_SKILL_CAPTURE,MOD_NATIVE_LOG',
      // Like the daemon's own tests: no flagship Overtune, so each arm holds exactly its compared mods.
      OVERSEER_TEST_FLAGSHIP_DEFAULTS:'off' });
    const cdp = await s.connect(); await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 90000, 'extension activation');
    const db = path.join(s.home, 'overseer.sqlite');
    const pinned = {};
    for (const name of ['trail-code', 'less-tool-noise']) {
      const preview = s.ctl('mods.preview', { source: `bundled:${name}`, operation: 'install' }); pinned[name] = preview.version.fingerprint;
      cp.execFileSync('sqlite3', [db, `INSERT INTO mod_versions(fingerprint,mod_id,content,install_generation) SELECT ${sqlText(preview.version.fingerprint)},${sqlText(name)},content,${sqlText('fixture-ui-' + name)} FROM mod_previews WHERE id=${sqlText(preview.id)};`]);
    }
    const skillPreview=s.ctl('mods.preview',{source:'bundled:tstack',operation:'install'});
    const nativeSkills=s.ctl('mods.install',{preview_id:skillPreview.id,fingerprint:skillPreview.fingerprint,confirm:true}).version;
    const commit = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const runs = [];
    for (const label of ['baseline', 'trail', 'rtk', 'trail_rtk']) {
      const made = s.ctl('task.create', { repo, harness: 'generic', program: '/usr/bin/true', args: [], title: `Compare fixture ${label}`, prompt: '' });
      runs.push(made.run.id); await until(() => { const run=s.ctl('state').runs.find(run=>run.id===made.run.id); return run&&!['queued','starting','running'].includes(run.status); }, Boolean, 10000);
    }
    const metrics = (n, unknown = false) => ({ input_tokens: unknown ? null : 100 - n, cached_input_tokens: null, output_tokens: unknown ? null : 30 - n,
      reasoning_tokens: null, cost_usd: unknown ? null : n * 0.01, tool_calls: n, raw_bytes: 1000, transformed_bytes: n > 1 ? 400 : 1000, mod_overhead_bytes: n % 2 ? 120 : 0,
      duration_ms: 500 + n, changed_files: n, tests_passed: unknown ? null : true, task_completed: !unknown });
    const arm = (experiment, label, n, state = 'completed', reason = null) => ({ id: `${experiment}:${label}`, label,
      fingerprints: label === 'baseline' ? [] : label === 'trail' ? [pinned['trail-code']] : label === 'rtk' ? [pinned['less-tool-noise']] : [pinned['trail-code'], pinned['less-tool-noise']],
      state, run_id: runs[n], workspace_id: null, invalid_reason: reason, launch_token: null, metrics: metrics(n, state !== 'completed') });
    const route = { repo, commit, prompt: 'private fixture prompt', harness: 'opencode', harness_version: 'fixture 1', profile_id: 'private-profile', model: null, effort: null, permission_mode: 'workspace-write', context_limit: 64000, program: null, args: [] };
    const selected = { trail: pinned['trail-code'], rtk: pinned['less-tool-noise'], style: null };
    const finished = { id: 'cmp-ui-complete', created_ms: Date.now() - 1000, state: 'completed', route, selected, config_fingerprint: 'a'.repeat(64),
      arms: ['baseline','trail','rtk','trail_rtk'].map((label, n) => arm('cmp-ui-complete', label, n)), seen_events: [] };
    const partial = { id: 'cmp-ui-partial', created_ms: Date.now(), state: 'incomplete', route, selected, config_fingerprint: 'b'.repeat(64), arms: [
      arm('cmp-ui-partial', 'baseline', 0), arm('cmp-ui-partial', 'trail', 1, 'running'), arm('cmp-ui-partial', 'rtk', 2, 'incomplete', 'usage limit reached; arm retained without replacement'), arm('cmp-ui-partial', 'trail_rtk', 3, 'pending')], seen_events: [] };
    for (const experiment of [finished, partial]) cp.execFileSync('sqlite3', [db, `INSERT INTO mod_experiments(id,content) VALUES(${sqlText(experiment.id)},${sqlText(JSON.stringify(experiment))});`]);
    await cdp.command('Overseer: Mods'); const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    // Since 9b54d4f0b comparisons open from the Mods menu (Compare Mods), not below the list.
    await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && [...document.querySelectorAll('#mod-menu button')].some(b => b.textContent === 'Compare Mods')`, 20000, 'Mods menu');
    await view.eval(`[...document.querySelectorAll('#mod-menu button')].find(b => b.textContent === 'Compare Mods').click()`);
    await view.waitFor(`document.body.textContent.includes('Comparison · completed') && document.body.textContent.includes('Comparison · incomplete')`, 20000, 'comparison cards');
    check('setup, final report, cost, progress, unknown values and retained error render together', await view.eval(`(() => { const t=document.body.textContent; return t.includes('Start four-arm comparison') && t.includes('Local report · 4 completed arms') && t.includes('cost_usd:') && t.includes('trail · running') && t.includes('usage limit reached; arm retained without replacement') && t.includes('unknown'); })()`));
    check('private prompt and account identifiers stay out of the webview', !await view.eval(`document.body.textContent.includes('private fixture prompt') || document.body.textContent.includes('private-profile')`));
    await view.eval(`([...document.querySelectorAll('h2')].find(h=>h.textContent==='Compare Mods'))?.scrollIntoView({block:'start'})`); await delay(200); await modsScreenshot(s, 'mods-compare-setup');
    await view.eval(`(() => { const card=[...document.querySelectorAll('[data-experiment]')].find(e=>e.dataset.experiment==='cmp-ui-complete'); [...card.querySelectorAll('button')].find(b=>b.textContent==='Inspect evidence').click(); })()`);
    await view.waitFor(`document.getElementById('mod-inspect-run')?.value === ${JSON.stringify(runs[0])}`, 20000, 'raw evidence drill-down');
    check('each retained arm drills into its normal run evidence', await view.eval(`document.body.textContent.includes('Applied to a turn') && document.getElementById('mod-inspect-run').value === ${JSON.stringify(runs[0])}`));
    await view.eval(`(() => { const f=document.getElementById('mod-compare-form'); const field=name=>[...f.querySelectorAll('label')].find(n=>n.querySelector('span')?.textContent===name).querySelector('input,select,textarea'); field('Repository').value=${JSON.stringify(repo)}; field('Account and harness').value='system-opencode'; field('Model').value='fixture/model'; field('Frozen task').value='Private skill baseline'; field('Optional skills held constant').value=${JSON.stringify(nativeSkills.fingerprint)}; [...f.querySelectorAll('button')].find(n=>n.textContent==='Start four-arm comparison').click(); })()`);
    const created=await until(()=>s.ctl('mods.compare.list').experiments.find(e=>e.selected?.skills===nativeSkills.fingerprint),Boolean,20000);
    const nativeRun=await until(()=>s.ctl('mods.compare.get',{experiment_id:created.id}).arms[0].run_id,Boolean,10000);
    const completed=await until(()=>s.ctl('state').runs.some(r=>r.id===nativeRun && r.status==='completed'),Boolean,20000);
    const applied=s.ctl('mods.why',{run_id:nativeRun}).last_turn;
    check('visible skill selection creates a pinned comparison and native baseline', completed && created.arms.every(a=>a.fingerprints.includes(nativeSkills.fingerprint)) && applied?.delivery==='native_skills', {completed,delivery:applied?.delivery,route:created.route,run:s.ctl('state').runs.find(r=>r.id===nativeRun)?.status});
    await view.waitFor(`document.body.textContent.includes('Skills held constant') && document.body.textContent.includes(${JSON.stringify(nativeSkills.fingerprint)})`,20000);
    check('saved comparison displays its retained skill fingerprint',await view.eval(`!![...document.querySelectorAll('[data-experiment]')].find(n=>n.dataset.experiment===${JSON.stringify(created.id)} && n.textContent.includes(${JSON.stringify(nativeSkills.fingerprint)}))`));
    s.ctl('mods.compare.cancel',{experiment_id:created.id});
    const cancelled=await until(()=>s.ctl('mods.compare.get',{experiment_id:created.id}).state==='cancelled',Boolean,10000);
    check('cancellation stays terminal while the panel refreshes',cancelled && s.ctl('mods.compare.advance',{experiment_id:created.id}).state==='cancelled');
    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light', 'Overseer']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      for (const width of [1440, 640]) {
        // The width of the window hosting Mods (its own window in the standalone app).
        await setModsWidth(cdp, width); await delay(800);
        const audit = await view.eval(auditExpression()), overflow = await view.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
        check(`${theme} at ${width}: comparison has no overflow or unnamed control`, !overflow && !audit.overflow?.length && !audit.unnamed?.length, { overflow, audit });
        await view.eval(`document.querySelector('[data-experiment]')?.scrollIntoView({block:'start'})`); await delay(200);
        await modsScreenshot(s, `mods-compare-${theme.toLowerCase().replace(/ /g, '-')}-${width}`);
      }
    }
    await clearModsWidth(cdp);
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
