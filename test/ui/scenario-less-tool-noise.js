// AC-298 packaged UI. The RTK stand-in, served at RTK's release path, runs inside the qualified sandbox; harnesses and provider are fixtures.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { dialog: confirmDialog, setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');

(async () => {
  const s = new Session('less-tool-noise'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    const nativeLog = path.join(s.root, 'native.jsonl');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' });
    s.install(process.env.MODS_VSIX || latestVsix());
    const env = {
      OVERSEER_OPENCODE_PATH: path.join(repoRoot, 'fixtures/fake-harness/opencode-mod-fixture.mjs'),
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', MOD_NATIVE_LOG: nativeLog,
      // cargo test's own shape (120 "... ok" lines), which the RTK stand-in served at RTK's release path compresses.
      MOD_NATIVE_REALISTIC: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'MOD_NATIVE_LOG,MOD_NATIVE_REALISTIC', OVERSEER_CONTINUITY_PROBES: 'off',
      // Like the daemon's own tests: no flagship Overtune binding, so Less tool noise is the only mod these turns use.
      OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off'
    };
    s.launch(repo, env);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 90000, 'extension activation');
    await cdp.command('Overseer: Mods');
    let view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    const ready = () => view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && document.getElementById('mods').dataset.revision !== ''`, 20000);
    const runState = id => s.ctl('state').runs.find(run => run.id === id);
    const click = async label => view.eval(`(() => { const b=[...document.querySelectorAll('#mods button')].find(b=>b.textContent===${JSON.stringify(label)}); if(!b||b.disabled) throw new Error('Missing enabled control: '+${JSON.stringify(label)}); b.click(); })()`);
    // The confirmation shows in the window hosting Mods (its own window in the standalone app).
    const dialog = label => confirmDialog(cdp, label);
    // Owner (fa1a933d9, "Mods toggles only"): each row has one switch, on or off for all agents;
    // it replaces the scope form's Enable for scope and the Disable/Enable binding buttons.
    const noiseFingerprint = () => s.ctl('mods.list').installed.find(v => v.id === 'less-tool-noise')?.fingerprint;
    const rowSwitch = async want => { const fp = noiseFingerprint(); await view.waitFor(`!!document.querySelector('[data-mod=${JSON.stringify(fp)}] .mod-line > .mod-switch')`, 20000);
      await view.eval(`(() => { const b=document.querySelector('[data-mod=${JSON.stringify(fp)}] .mod-line > .mod-switch'); if(!b||b.disabled||b.getAttribute('aria-checked')===${JSON.stringify(String(want))}) throw new Error('Missing Less tool noise switch to turn ${want ? 'on' : 'off'}'); b.click(); })()`); };

    await ready(); // The shell precedes its catalog; only a loaded revision exposes previews.
    // One list row, off and not installed; since 9b54d4f0b its preview sits in the expanded row, not the collapsed list.
    const collapsed = await view.eval(`(() => { const rows=[...document.querySelectorAll('.mod-row')].filter(r=>r.querySelector('.mod-name')?.textContent==='Less tool noise'); return { rows: rows.length, key: rows[0]?.dataset.mod, on: rows[0]?.querySelector('.mod-line > .mod-switch')?.getAttribute('aria-checked'), tags: [...(rows[0]?.querySelectorAll('.mod-tag')||[])].map(t=>t.textContent), preview: [...(rows[0]?.querySelectorAll('button')||[])].some(b=>b.textContent==='Preview Less tool noise'&&b.getClientRects().length) }; })()`);
    await view.eval(`(() => { const h=document.querySelector('[data-mod="available-less-tool-noise"] .mod-head'); if(h.getAttribute('aria-expanded')!=='true') h.click(); })()`);
    const previews = await view.eval(`[...document.querySelectorAll('#mods button')].filter(b=>b.textContent==='Preview Less tool noise').length`);
    check('Less tool noise starts off with one shared preview control', collapsed.rows===1 && collapsed.key==='available-less-tool-noise' && collapsed.on==='false' && collapsed.tags.includes('Not installed') && !collapsed.preview && previews===1, { collapsed, previews });
    await click('Preview Less tool noise'); await view.waitFor(`document.getElementById('mod-preview')?.textContent.includes('Less tool noise · install · version 2')`);
    check('preview names sandboxed execution and the exact pinned RTK release member', await view.eval(`document.getElementById('mod-preview').textContent.includes('sandboxed with no network') && document.getElementById('mod-preview').textContent.includes('rtk-aarch64-apple-darwin.tar.gz') && document.getElementById('mod-preview').textContent.includes('using rtk.')`), await view.eval(`document.getElementById('mod-preview')?.textContent.replace(/\\s+/g, ' ').slice(0, 1500)`));
    await click('Install after confirmation…'); await dialog('Install');
    await until(() => noiseFingerprint(), Boolean, 30000);
    await view.waitFor(`document.querySelector('[data-mod=${JSON.stringify(noiseFingerprint())}] .mod-line > .mod-switch')?.getAttribute('aria-checked')==='false'`, 30000);
    await rowSwitch(true);
    await until(() => s.ctl('mods.list').bindings.some(b => b.mod_id === 'less-tool-noise' && b.enabled), Boolean, 10000);

    const on = s.ctl('task.create', { repo, harness: 'opencode', profile_id: 'system-opencode', workspace_mode: 'worktree', title: 'Noise on', prompt: 'Run cargo test' }).run.id;
    const onDone = await until(() => { const r=runState(on); return r&&['completed','failed'].includes(r.status)&&r; }, Boolean, 30000);
    const onRows = fs.readFileSync(nativeLog, 'utf8').trim().split('\n').map(JSON.parse);
    const transformed = onRows.find(r => r.after)?.after || '';
    const onWhy = s.ctl('mods.why', { run_id: on });
    check('enabled OpenCode turn receives compressed output once with required evidence', onDone.status === 'completed' && transformed.includes('[Compressed tool result') && transformed.includes('running 120 tests') && transformed.includes('test result: ok. 120 passed; 0 failed;') && !transformed.includes(' ... ok') && onRows.filter(r => r.execution === 1).length === 1 && onWhy.last_turn.delivery === 'native_result_transform', { status: onDone.status, transformed: transformed.slice(0, 600), executions: onRows.map(r => r.execution), delivery: onWhy.last_turn?.delivery });
    await click('Refresh'); await ready();
    // Applied turns open from the Mods menu (9b54d4f0b).
    const applied = async () => { if (!await view.eval(`!!document.getElementById('mod-inspect-run')`)) await click('Applied to a turn'); };
    await applied();
    await view.eval(`(() => { const n=document.getElementById('mod-inspect-run'); n.value=${JSON.stringify(on)}; n.dispatchEvent(new Event('change')); })()`);
    await view.waitFor(`document.body.textContent.includes('Tool-result transformation accepted') && document.body.textContent.includes('Estimated payload reduction') && document.body.textContent.includes('Harness-reported tokens') && document.body.textContent.includes('Retrieval marker overhead')`, 20000, 'OpenCode applied measurement rendered');
    // The fixture reports cache usage and cost (step_finish), so both show as reported, not Unknown.
    const appliedWords = ['tool results before the model', 'OpenCode can also apply', 'Estimated payload reduction', '1 input · 0 output · 0 reasoning', 'Harness-reported cache tokens', 'Harness-reported cost', 'Retrieval marker overhead', 'bytes'];
    const appliedMissing = await view.eval(`${JSON.stringify(appliedWords)}.filter(w => !document.body.textContent.includes(w))`);
    check('rendered applied state names pre-model delivery and scoped measurements', appliedMissing.length === 0, { missing: appliedMissing });

    await rowSwitch(false); await until(() => s.ctl('mods.list').bindings.some(b => b.mod_id === 'less-tool-noise' && !b.enabled), Boolean, 10000);
    const off = s.ctl('task.create', { repo, harness: 'opencode', profile_id: 'system-opencode', workspace_mode: 'worktree', title: 'Noise off', prompt: 'Run cargo test' }).run.id;
    const offDone = await until(() => { const r=runState(off); return r&&['completed','failed'].includes(r.status)&&r; }, Boolean, 30000);
    const allRows = fs.readFileSync(nativeLog, 'utf8').trim().split('\n').map(JSON.parse), rawAfter = [...allRows].reverse().find(r => r.after)?.after || '';
    check('off leaves the next tool result unchanged', offDone.status === 'completed' && rawAfter.includes('test suite::case_0 ... ok\ntest suite::case_1 ... ok') && !rawAfter.includes('[Compressed tool result'));

    await click('Refresh'); await ready(); await rowSwitch(true);
    await until(() => s.ctl('mods.list').bindings.some(b => b.mod_id === 'less-tool-noise' && b.enabled), Boolean, 10000);
    const unsupported = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', workspace_mode: 'worktree', title: 'Claude unsupported', prompt: 'Fixture turn' }).run.id;
    await until(() => { const r=runState(unsupported); return r&&['completed','failed'].includes(r.status); }, Boolean, 30000);
    const decision = s.ctl('mods.why', { run_id: unsupported }).desired.decisions.find(d => d.mod_id === 'less-tool-noise');
    await click('Refresh'); await ready(); await applied();
    await view.waitFor(`[...document.querySelectorAll('#mod-inspect-run option')].some(o => o.value===${JSON.stringify(unsupported)})`, 20000, 'Claude run in Mods selector');
    await view.eval(`(() => { const n=document.getElementById('mod-inspect-run'); n.value=${JSON.stringify(unsupported)}; n.dispatchEvent(new Event('change')); })()`);
    await view.waitFor(`document.body.textContent.includes('less-tool-noise: Unavailable') && document.body.textContent.includes('This Claude Code version has not been qualified for PostToolUse result replacement')`, 20000, 'Claude unsupported decision rendered');
    const renderedUnsupported = await view.eval(`({ ok: document.body.textContent.includes('less-tool-noise: Unavailable') && document.body.textContent.includes('This Claude Code version has not been qualified for PostToolUse result replacement'), text: document.body.textContent })`);
    const unsupportedOk = decision?.status === 'unsupported_program' && /^installed_runtime_qualified:/.test(s.ctl('mods.why', { run_id: unsupported }).support.native_result_transform.claude) && renderedUnsupported.ok;
    // Claude Code is qualified only at its pinned versions; the fixture's version is not one of them.
    check('a Claude Code version not qualified stays visibly unavailable instead of claiming compression', unsupportedOk, unsupportedOk ? undefined : { status: decision?.status, support: s.ctl('mods.why', { run_id: unsupported }).support, rendered: renderedUnsupported.ok });

    const beforeRestart = s.ctl('hello');
    process.kill(beforeRestart.pid, 'SIGKILL');
    const sawDisconnect = await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /disconnected/.test(e.textContent))`, 5000).catch(() => false);
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 30000, 'daemon restarted');
    const afterRestart = s.ctl('hello');
    await click('Refresh'); await ready();
    check('real daemon restart retains the installed version and enabled scope', sawDisconnect && beforeRestart.pid !== afterRestart.pid && s.ctl('mods.list').installed.some(v => v.id === 'less-tool-noise') && s.ctl('mods.list').bindings.some(b => b.mod_id === 'less-tool-noise' && b.enabled), { oldPid: beforeRestart.pid, newPid: afterRestart.pid });

    if (s.standalone) {
      // The isolated standalone app restarted its own daemon after the kill above, and by design that
      // daemon has every harness disabled (it can never reach the owner's accounts): the OpenCode
      // fixture cannot run there, and nothing may claim a transformed result.
      const logRows = () => fs.readFileSync(nativeLog, 'utf8').trim().split('\n').length, rowsBefore = logRows();
      let refused;
      try {
        const id = s.ctl('task.create', { repo, harness: 'opencode', profile_id: 'system-opencode', workspace_mode: 'worktree', title: 'Noise on the app-restarted daemon', prompt: 'Run cargo test' }).run.id;
        refused = await until(() => { const r=runState(id); return r&&['completed','failed'].includes(r.status)&&r; }, Boolean, 30000);
      } catch (error) { refused = { status: 'refused', exit_reason: error.message }; }
      check('standalone: the app-restarted daemon cannot run the OpenCode fixture and claims no result', refused?.status !== 'completed' && logRows() === rowsBefore, { status: refused?.status, reason: refused?.exit_reason });
      // Reopen the app on the scenario's fixture daemon: one more, clean daemon restart.
      await s.quit(); await s.stopDaemonAndWait();
      s.launch(repo, env); cdp = await s.connect(); await s.waitOnline();
      await cdp.command('Overseer: Mods');
      view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
      if (!view) throw new Error('Mods webview did not reopen');
      await ready();
      s.note('standalone: reopened on the fixture daemon after the app-restarted daemon');
    }
    const afterRestartRun = s.ctl('task.create', { repo, harness: 'opencode', profile_id: 'system-opencode', workspace_mode: 'worktree', title: 'Noise after restart', prompt: 'Run cargo test' }).run.id;
    const afterRestartDone = await until(() => { const r=runState(afterRestartRun); return r&&['completed','failed'].includes(r.status)&&r; }, Boolean, 30000);
    const afterRestartRows = fs.readFileSync(nativeLog, 'utf8').trim().split('\n').map(JSON.parse);
    const afterRestartOutput = [...afterRestartRows].reverse().find(r => r.after)?.after || '';
    check('the first qualified result after restart is still transformed', afterRestartDone.status === 'completed' && afterRestartOutput.includes('[Compressed tool result'));

    // AC-305: Mods opens in the center column beside the right primary conversation, so the
    // measured frame is the Mods editor group's own webview, not the first visible one.
    // In the standalone app Mods has a window of its own: the width applies to the window hosting it.
    for (const width of [1440, 640]) {
      const dimensions = await setModsWidth(cdp, width);
      await view.waitFor(`Math.abs(innerWidth-${dimensions.frame})<3`,15000);
      const audit = await view.eval(auditExpression());
      check(`rendered at ${width}px without overflow or unnamed controls`, Math.abs(audit.width-dimensions.frame)<3 && !audit.overflow?.length && !audit.unnamed?.length, {requested:width,dimensions,...audit});
      await view.eval(`window.scrollTo(0,0)`); await modsScreenshot(s, `less-tool-noise-${width}`);
    }
    await clearModsWidth(cdp);
  } catch (e) { result.error=e.message; s.note('ERROR '+e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result,null,2)); await s.quit(); s.stopDaemon(); const failed=result.error||result.checks.some(c=>!c.ok); console.log(failed?'SCENARIO FAILED':'SCENARIO PASSED',s.root); process.exit(failed?1:0); }
})();
