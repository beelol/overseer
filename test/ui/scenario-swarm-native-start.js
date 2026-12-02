// SWARM-01, SWARM-27, SWARM-39 and SWARM-63: the packaged Start Swarm
// command launches the selected native harness as director. Provider turns are
// replaced by an installed-harness fixture, but the fixture-only Swarm RPC is
// off and every director action crosses the private MCP tool boundary.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const cp = require('child_process');
const { Session, makeRepo, snapshotTree, latestVsix, delay, until, repoRoot } = require('./harness');

// This computer's Claude Code sign-in (owner@personal.example) is named by its shortened email.
const SYS = 'own…@personal.example';

(async () => {
  const s = new Session('swarm-native-start');
  const statusName = 'Overseer' + (process.env.OVERSEER_STANDALONE_TEST_BUILD ? ' ' + require('../../standalone/shell').INSTANCE : '');
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  const trace = path.join(s.root, 'native-swarm-trace.jsonl');
  const gate = path.join(s.root, 'native-swarm-gate');
  const script = path.join(s.root, 'native-director.json');
  const workers = path.join(s.root, 'native-workers.json');
  const draws = path.join(s.root, 'native-draws.json');
  const fixtureHome = path.join(s.root, 'desktop-home');
  fs.mkdirSync(path.join(fixtureHome, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(fixtureHome, '.claude/fixture-account.json'),
    JSON.stringify({ email: 'owner@personal.example', plan: 'pro' }));
  const benefit = jobs => {
    const cost = { elapsed_ms: 10, usage_milli: { points: 1 } };
    const workers = jobs.map(id => ({ id, elapsed_ms: 100, usage_milli: { points: 10 } }));
    return { independent: true, max_workers: jobs.length,
      allocation_milli: { points: 100000 }, finishing_reserve_milli: { points: 20000 },
      serial: { planning: cost, context: cost, integration: cost, review: cost, retries: cost, workers },
      parallel: { planning: cost, context: { elapsed_ms: 20, usage_milli: { points: 1 } },
        integration: cost, review: cost, retries: cost, workers } };
  };
  const traceRows = () => fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').trim().split('\n')
    .filter(Boolean).map(line => JSON.parse(line)) : [];
  try {
    const repo = makeRepo(path.join(s.root, 'swarm-repo'), { dirty: true });
    const before = snapshotTree(repo);
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.experimental.swarm': true,
      'overseer.layout.mode': 'composer', 'overseer.home.sendTo': 'overseer',
      'overseer.sideBar.openOnStartup': true });
    s.install(latestVsix());
    const env = {
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH || ''}`,
      OVERSEER_SWARM_FIXTURE_API: '0',
      OVERSEER_SHARED_BOOKING_FIXTURE_API: '1',
      OVERSEER_SWARM_FIXTURE_DRAW: draws,
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/fixture-codex',
      OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-opencode',
      OVERSEER_TEST_SYSTEM_HOME: fixtureHome,
      CLAUDE_FIXTURE_MODE: 'swarm', CLAUDE_FIXTURE_VERSION: '2.1.246',
      CLAUDE_FIXTURE_SWARM_SCRIPT: script, CLAUDE_FIXTURE_SWARM_WORKERS: workers,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_VERSION,CLAUDE_FIXTURE_SWARM_SCRIPT,CLAUDE_FIXTURE_SWARM_WORKERS',
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off',
    };
    s.launch(repo, env);
    let cdp = await s.connect();
    await s.waitOnline(60000);
    const excluded = s.ctl('profile.create', { name: 'Work Claude', harness: 'claude' });
    const worker = s.ctl('profile.create', { name: 'Workers Claude', harness: 'claude' });
    s.ctl('settings.account.set', { id: excluded.id, allowed: false });
    await cdp.command('Overseer: Refresh Account Status');
    for (let n = 0; n < 60; n++) {
      if (s.ctl('profile.status', { id: 'system-claude' }).logged_in) break;
      await delay(250);
    }
    await s.quit(); s.stopDaemon(); await delay(500);
    const db = path.join(s.home, 'overseer.sqlite');
    const now = Date.now();
    const fingerprint = require('crypto').createHash('sha256').update('native-worker-account').digest('hex');
    const window = (name, minutes) => ({ pool_id: worker.id, bucket_id: name, window: name,
      model: null, model_family: null, plan_type: 'fixture', used_percent: 0,
      reset_ms: now + minutes * 60000, duration_mins: minutes, observed_ms: now, expires_ms: now + 600000 });
    const snapshot = JSON.stringify({ ordinary_usage_allowed: true, observed_ms: now, expires_ms: now + 600000,
      windows: [window('five_hour', 300), window('weekly', 10080)] });
    const sql = `INSERT INTO auto_account_identity(profile_id,fingerprint,generation,observed_ms) VALUES('${worker.id}','${fingerprint}',1,${now});
      INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(${now},NULL,NULL,'quota_observed','fixture','exact','{}');
      INSERT INTO auto_quota_observations(event_seq,pool_id,source,observed_ms,snapshot) VALUES(last_insert_rowid(),'${worker.id}','fixture/structured',${now},'${snapshot.replaceAll("'", "''")}');`;
    cp.execFileSync('sqlite3', [db, sql]);
    const quotaSeq = Number(cp.execFileSync('sqlite3', [db,
      `SELECT event_seq FROM auto_quota_observations WHERE pool_id='${worker.id}' ORDER BY event_seq DESC LIMIT 1`], { encoding: 'utf8' }).trim());
    fs.writeFileSync(draws, JSON.stringify({ [worker.id]: { account_generation: 1,
      quota_event_seq: quotaSeq, upper_draw_milli: [3000, 3000] } }));
    fs.writeFileSync(script, JSON.stringify({
      trace, gate,
      jobs: [{ id: 'inspect', title: 'Inspect repository', acceptance: 'evidence', deps: [] },
        { id: 'verify', title: 'Verify finding', acceptance: 'evidence', deps: [] }],
      estimate: benefit(['inspect', 'verify']),
      offers: [{ job: 'inspect', target: excluded.id }],
      dispatch: [{ job: 'inspect', requirements: { preferred_harness: 'claude' } },
        { job: 'verify', requirements: { preferred_harness: 'claude' } }],
      complete: { summary: 'Native product-path Swarm complete', verification: 'Two supervised results accepted' },
    }));
    fs.writeFileSync(workers, JSON.stringify({ trace, gate, jobs: {
      inspect: { evidence: [{ id: 'inspect-proof', kind: 'finding', content: 'repository inspected' }] },
      verify: { evidence: [{ id: 'verify-proof', kind: 'finding', content: 'finding verified' }] },
    } }));
    s.launch(repo, env); cdp = await s.connect();
    await s.waitOnline(60000);
    await cdp.command('Overseer: Refresh Account Status');
    for (let n = 0; n < 60; n++) {
      if (s.ctl('profile.status', { id: 'system-claude' }).logged_in) break;
      await delay(250);
    }
    s.ctl('agents.limit.set', { max_active: 4 });
    s.ctl('swarm.policy.set', { scope: 'application', allowed_targets: ['system-claude', worker.id] });

    // Remember Claude and its personal account through the same composer control
    // the owner uses. Start Swarm must inherit this selected harness.
    await cdp.command('Overseer: New Agent');
    const composer = await s.editorView(`document.body.dataset.mode === 'composer' && !!document.querySelector('[data-chip="target"]')`);
    await composer.waitFor(`!document.querySelector('[data-chip="repo"]')?.textContent.includes('Loading')`, 20000, 'composer data');
    await composer.eval(`document.querySelector('[data-chip="target"]').click()`);
    await composer.waitFor(`[...document.querySelectorAll('.menu-group-toggle')].some(b => b.querySelector('.menu-label')?.textContent === 'Claude Code')`, 10000, 'Claude account group');
    await composer.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'Claude Code').click()`);
    await composer.eval(`[...document.querySelectorAll('.menu-group:not([hidden]) [role=menuitemradio]')].find(e => e.querySelector('.menu-label')?.textContent === ${JSON.stringify(SYS)}).click(); window.OverseerUI.closeMenu()`);

    const startToScope = async () => {
      const command = await cdp.command('Overseer: Start Swarm…');
      try {
        await cdp.waitQuickTitle('Start swarm: category');
      } catch (error) {
        const quickInput = await cdp.quickInputState().catch(() => null);
        const notifications = await cdp.evalWorkbench(
          `[...document.querySelectorAll('.notification-toast .notification-list-item-message')].map(e => e.textContent.trim())`,
        ).catch(() => []);
        s.note('Swarm command did not open the category input', { command, quickInput, notifications });
        throw error;
      }
      await cdp.type('Native selected harness'); await cdp.key('Enter');
      await cdp.waitQuickTitle('Start swarm: Native selected harness');
      await cdp.type('Inspect and verify the repository through the selected harness'); await cdp.key('Enter');
      await cdp.waitQuickTitle('Optional backlog: Native selected harness');
      await cdp.key('Enter');
      await cdp.waitQuickTitle('What may this swarm change?');
    };
    await startToScope();
    await s.screenshot('native-source-scope');
    await cdp.key('Escape');
    check('cancelling the source-scope choice creates no Swarm',
      !s.ctl('swarm.list').runs.some(row => row.category === 'Native selected harness'));
    await startToScope();
    await cdp.type('Build in isolated worktrees'); await cdp.key('Enter');
    await cdp.waitQuickTitle('Accounts Native selected harness may use (asked once)');
    const pick = async (search, match, extra = '') => {
      const input = await cdp.evalWorkbench(`(() => { const b=document.querySelector('.quick-input-widget input')?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
      assert(input, 'Swarm account picker has no search input');
      await cdp.click(input.x, input.y);
      await cdp.key('a', { meta: true }); await cdp.type(search); await delay(250);
      const box = await cdp.evalWorkbench(`(() => { const row = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(r => r.offsetParent && r.textContent.includes(${JSON.stringify(match)}) && r.textContent.includes(${JSON.stringify(extra)})); if (!row) return null; const b=row.getBoundingClientRect(); return {x:b.left+12,y:b.top+b.height/2}; })()`);
      assert(box, `Swarm account row is not visible: ${match}`);
      await cdp.click(box.x, box.y); await delay(250);
    };
    await pick('personal.example', SYS, 'Claude');
    await pick('Workers Claude', 'Workers Claude');
    await cdp.waitFor(`document.querySelector('.quick-input-widget')?.innerText.includes('2 Selected')`, 5000, 'two selected native targets');
    const ok = await cdp.evalWorkbench(`(() => { const b=[...document.querySelectorAll('.quick-input-widget button,.quick-input-widget .monaco-button')].find(e=>e.textContent.trim()==='OK')?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    assert(ok, 'native Swarm account picker has no OK button');
    await cdp.click(ok.x, ok.y);
    await cdp.waitFor(`document.querySelector('.monaco-dialog-box')?.innerText.includes('Start swarm')`, 15000, 'native read-back');
    const readback = await cdp.evalWorkbench(`document.querySelector('.monaco-dialog-box')?.innerText || ''`);
    check('Start Swarm inherits the selected Claude harness and personal account',
      /Director: Claude Code/.test(readback) && readback.includes(SYS) && /Workers Claude/.test(readback), readback);
    check('confirmation shows the explicit isolated source-change grant',
      /Source changes: allowed in isolated worktrees/.test(readback), readback);
    await s.screenshot('native-selected-harness-readback');
    const start = await cdp.evalWorkbench(`(() => { const e=[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(e=>e.textContent.trim()==='Start swarm'); const b=e?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    assert(start, 'native read-back has no Start swarm button');
    await cdp.click(start.x, start.y);

    let run;
    for (let n = 0; n < 240; n++) {
      run = s.ctl('swarm.list').runs.find(row => row.category === 'Native selected harness');
      if (run && traceRows().filter(row => row.step === 'launched').length === 2) break;
      await delay(250);
    }
    assert(run, 'the command did not create a Swarm');
    const live = s.ctl('swarm.get', { id: run.id });
    check('the confirmed Swarm retains its isolated source-change grant',
      live.source_change_permission === 'isolated', live.source_change_permission);
    const rows = query => JSON.parse(cp.execFileSync('sqlite3', ['-json', db, query], { encoding: 'utf8' }) || '[]');
    const authority = rows(`SELECT r.id,r.profile_id,r.harness,t.swarm_run_id FROM runs r
      JOIN swarm_account_tasks t ON t.task_id=r.task_id WHERE t.swarm_run_id='${run.id}' ORDER BY r.created_ms`);
    const started = traceRows().find(row => row.step === 'started' && row.role === 'director');
    check('the packaged command uses the native private-tool director path',
      started?.delegation_denied === true && started?.token_in_prompt === false &&
        Array.isArray(started?.tools) && started.tools.includes('swarm_plan') && started.tools.includes('swarm_dispatch'),
      { director: live.director, started });
    check('one Claude director and two supervised workers hold Swarm authority',
      authority.length === 3 && authority.filter(row => row.harness === 'claude' && row.profile_id === 'system-claude').length === 1 &&
        authority.filter(row => row.harness === 'claude' && row.profile_id === worker.id).length === 2,
      authority);
    check('the native director cannot bypass Auto by naming an account',
      traceRows().some(row => row.step === 'offered' && row.target === excluded.id && /unknown argument \(target\)/.test(row.error || '')),
      traceRows());
    const activityText = `[...document.querySelectorAll('.statusbar-item')].find(e => e.textContent.includes(${JSON.stringify(statusName+' ')}))?.textContent || ''`;
    await cdp.waitFor(`(${activityText}).includes(${JSON.stringify(statusName+' 3 active')})`, 15000, 'three active Swarm agents in the status bar');
    check('the status bar counts the native director and both workers',
      (await cdp.evalWorkbench(activityText)).includes(statusName+' 3 active'));
    await s.screenshot('native-swarm-running');
    await cdp.command('Overseer: Stop Agents and Daemon…');
    const stopReadback = await cdp.waitFor(`document.querySelector('.monaco-dialog-box')?.textContent || null`,
      15000, 'Stop-all confirmation');
    check('Stop-all confirmation includes grouped Swarm agents',
      /Stop 3 running agents/.test(stopReadback) && !/No agents are running/.test(stopReadback), stopReadback);
    await cdp.key('Escape');
    await cdp.waitFor(`!document.querySelector('.monaco-dialog-box')`, 5000, 'cancel Stop-all');
    s.ctl('swarm.policy.set', { scope: 'category', category: run.category,
      policy: { max_workers: 1 }, allowed_targets: [excluded.id] });
    const afterPreset = s.ctl('swarm.get', { id: run.id });
    check('preset edits leave the active Swarm policy and reviewed pool unchanged',
      JSON.stringify(afterPreset.policy) === JSON.stringify(live.policy) &&
        JSON.stringify(afterPreset.allowed_targets) === JSON.stringify(live.allowed_targets),
      { before: live.policy, after: afterPreset.policy, accounts: afterPreset.allowed_targets });
    const openAccounts = async () => {
      await cdp.command('Overseer: Change Swarm Accounts…');
      await cdp.waitQuickTitle('Choose a Swarm');
      await cdp.type(run.category); await cdp.key('Enter');
      await cdp.waitQuickTitle(`Accounts for ${run.category}`);
    };
    const saveAccounts = async () => {
      const button = await cdp.evalWorkbench(`(() => { const b=[...document.querySelectorAll('.quick-input-widget button,.quick-input-widget .monaco-button')].find(e=>e.textContent.trim()==='OK')?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
      assert(button, 'active account picker has no OK button');
      await cdp.click(button.x, button.y);
      await cdp.waitFor(`!document.querySelector('.quick-input-widget')?.offsetParent`, 5000, 'saved Swarm accounts');
    };
    await openAccounts();
    const accountRows = await cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].filter(e=>e.offsetParent).map(e=>e.textContent)`);
    check('active account picker exposes only the originally reviewed accounts',
      accountRows.length === 2 && accountRows.some(row => row.includes('Workers Claude')) &&
        !accountRows.some(row => row.includes('Work Claude')), accountRows);
    await cdp.key('Escape');
    check('cancelling active account selection makes no change',
      s.ctl('swarm.get', { id: run.id }).control_revision === live.control_revision, {});
    await openAccounts();
    await pick('Workers Claude', 'Workers Claude');
    await s.screenshot('native-swarm-account-selection');
    await saveAccounts();
    const reduced = s.ctl('swarm.get', { id: run.id });
    check('the normal account control removes future access while retaining running workers',
      JSON.stringify(reduced.allowed_targets) === JSON.stringify(['system-claude']) &&
        reduced.active_worker_processes === 2 && reduced.control_revision > live.control_revision,
      { accounts: reduced.allowed_targets, active: reduced.active_worker_processes });
    await openAccounts();
    await pick('Workers Claude', 'Workers Claude');
    await saveAccounts();
    const restored = s.ctl('swarm.get', { id: run.id });
    check('the owner can restore an originally reviewed account',
      restored.allowed_targets.includes(worker.id) && restored.control_revision > reduced.control_revision,
      { accounts: restored.allowed_targets });
    // Leave the worker account unchecked while its existing workers report
    // and finish, so restoration cannot mask accidental result revocation.
    await openAccounts();
    await pick('Workers Claude', 'Workers Claude');
    await saveAccounts();
    fs.writeFileSync(gate, 'open');
    for (let n = 0; n < 360; n++) {
      run = s.ctl('swarm.get', { id: run.id });
      if (run.status === 'completed') break;
      await delay(250);
    }
    check('the native director accepts both worker results and completes while their account stays unchecked',
      run.status === 'completed' && traceRows().filter(row => row.step === 'accepted').length === 2 &&
        traceRows().filter(row => row.step === 'completed').length === 1 &&
        !run.allowed_targets.includes(worker.id),
      { status: run.status, trace: traceRows() });
    check('the ordinary Swarm leaves the owner repository and editor session alone',
      JSON.stringify(snapshotTree(repo)) === JSON.stringify(before), snapshotTree(repo));
    await cdp.command('Overseer: Open Overseer View'); await delay(800);
    await cdp.waitFor(`(${activityText}).includes(${JSON.stringify(statusName+' 0 active')})`, 15000, 'no active agents after the Swarm finishes');
    check('the status bar clears completed Swarm agents',
      (await cdp.evalWorkbench(activityText)).includes(statusName+' 0 active'));
    await s.screenshot('native-swarm-completed');
    // Reuse the completed real Swarm actors: no extra workers or provider turns for selection.
    await cdp.command('Overseer: Refresh');
    const actorState = s.ctl('state');
    const member = actorState.runs.find(actor => actor.swarm_membership?.run_id === run.id && actor.swarm_membership.role === 'worker');
    assert(member, 'completed native worker is absent from authoritative state');
    const memberJob = s.ctl('swarm.jobs', { id: run.id, limit: 50 }).jobs.find(job => job.worker_runs.some(link => link.overseer_run_id === member.id));
    assert(memberJob, 'selected worker has no authoritative job');
    await cdp.command('Overseer: New Agent');
    const independent = await s.editorView("document.body.dataset.gridOnly === '' && !!document.getElementById('task')");
    await independent.waitFor("document.querySelector('[data-chip=target]')?.dataset.target==='agent'", 15000);
    await independent.eval("const task=document.getElementById('task');task.value='Keep the Swarm worker selection draft';task.dispatchEvent(new Event('input',{bubbles:true}));");
    const rowsBeforeSelection = await s.agentRows();
    if (!rowsBeforeSelection.some(row => row.label === run.category && row.expanded === 'true')) await s.clickAgentRow(run.category, {twisty:true});
    if (!(await s.agentRows()).some(row => row.label === memberJob.title && row.expanded === 'true')) await s.clickAgentRow(memberJob.title,{twisty:true});
    await s.selectAgent(member.title,{settle:0});
    const selectedAudit = await s.agentView(member.id,{view:'audit'});
    const selectedRows = await until(()=>s.agentRows(), rows=>rows.some(row=>row.label===member.title&&row.selected),20000);
    check('selecting the real supervised worker keeps exact Audit and sidebar identity',
      await selectedAudit.eval(`document.body.dataset.runId===${JSON.stringify(member.id)} && document.body.dataset.view==='audit'`) &&
      selectedRows.some(row=>row.label===member.title&&row.selected&&row.level===3), {run:member.id,job:memberJob.id,rows:selectedRows.slice(0,10)});
    const roleBounds = await cdp.evalWorkbench(`(() => {
      const frames=[...document.querySelectorAll('iframe.webview')].map(frame=>{const r=frame.getBoundingClientRect();return{src:frame.src,x:r.x,width:r.width,height:r.height};});
      return{primary:frames.find(frame=>frame.src.startsWith(${JSON.stringify(independent.context.origin)}+'/')),actor:frames.find(frame=>frame.src.startsWith(${JSON.stringify(selectedAudit.context.origin)}+'/'))};
    })()`);
    check('worker inspection preserves the visible independent primary draft',
      roleBounds.actor?.width>0 && roleBounds.primary?.width>0 && roleBounds.actor.x<roleBounds.primary.x &&
      await independent.eval("document.getElementById('task').value==='Keep the Swarm worker selection draft'"),roleBounds);
    await s.screenshot('exact-worker-selection');
    const helloBeforeRestart = s.ctl('hello');
    const membersBeforeRestart = actorState.runs.filter(actor=>actor.swarm_membership?.run_id===run.id).map(actor=>actor.id).sort();
    await s.quit();s.launch(repo,env);cdp=await s.connect();await s.waitOnline(60000);
    const restoredAudit = await s.agentView(member.id,{view:'audit'});
    await restoredAudit.waitFor(`document.getElementById('comparison')?.textContent===${JSON.stringify(member.title)} && !!document.getElementById('agent-account')?.textContent.trim()`, 20000);
    const restoredRows = await until(()=>s.agentRows(),rows=>rows.some(row=>row.label===member.title&&row.selected),30000);
    check('process restart restores the exact supervised worker selection on the same daemon',
      s.ctl('hello').pid===helloBeforeRestart.pid &&
      await restoredAudit.eval(`document.body.dataset.runId===${JSON.stringify(member.id)}`) &&
      restoredRows.some(row=>row.label===member.title&&row.selected&&row.level===3),{run:member.id,rows:restoredRows.slice(0,10)});
    const restoredPrimary = await s.editorView("document.body.dataset.gridOnly === '' && !!document.getElementById('task')");
    s.note('restored primary controls before readiness', await restoredPrimary.eval("({target:document.querySelector('[data-chip=target]')?.dataset.target, label:document.querySelector('[data-chip=target] .chip-label')?.textContent, repo:document.querySelector('[data-chip=repo] .chip-label')?.textContent, draft:document.getElementById('task')?.value})"));
    await restoredPrimary.waitFor("document.querySelector('[data-chip=target]')?.dataset.target==='agent' && document.querySelector('[data-chip=target] .chip-label')?.textContent.includes('Claude Code') && document.querySelector('[data-chip=repo] .chip-label')?.textContent.includes('swarm-repo')", 20000);
    check('restored Swarm selection retains primary draft and starts no new members',
      await restoredPrimary.eval("document.getElementById('task').value==='Keep the Swarm worker selection draft' && document.querySelector('[data-chip=target]').dataset.target==='agent'") &&
      JSON.stringify(s.ctl('state').runs.filter(actor=>actor.swarm_membership?.run_id===run.id).map(actor=>actor.id).sort())===JSON.stringify(membersBeforeRestart));
    await s.screenshot('restored-worker-selection');

  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
