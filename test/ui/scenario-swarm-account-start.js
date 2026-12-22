// AC-289 and SWARM-22: rendered Swarm start with a reviewed account selection,
// plus VS Code close/reopen before launch, with live workers, and after results.
// This uses
// only the scripted S0 director and supervised fixture workers; provider
// binaries are local fixtures and no owner login or paid turn is available.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot, newAgentEnabled } = require('./harness');

(async () => {
  const s = new Session('swarm-account-start');
  // This computer's Claude Code sign-in (owner@personal.example) is named by its shortened email.
  const SYS = 'own…@personal.example';
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  const trace = path.join(s.root, 'director-trace.jsonl');
  const gate = path.join(s.root, 'director-gate');
  const fixture = path.join(repoRoot, 'fixtures/swarm/s0-start-v1');
  const director = excludedTarget => JSON.stringify({ program: '/usr/bin/python3',
    args: [path.join(fixture, 'director.py'), trace, gate, ...(excludedTarget ? [excludedTarget] : [])] });
  const fixtureHome = path.join(s.root, 'desktop-home');
  fs.mkdirSync(path.join(fixtureHome, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(fixtureHome, '.claude/fixture-account.json'),
    JSON.stringify({ email: 'owner@personal.example', plan: 'pro' }));
  const traceRows = () => fs.readFileSync(trace, 'utf8').trim().split('\n')
    .filter(Boolean).map(line => JSON.parse(line));
  try {
    const repo = makeRepo(path.join(s.root, 'swarm-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.experimental.swarm': true,
      'overseer.layout.mode': 'composer', 'overseer.home.sendTo': 'agent' });
    s.install(latestVsix());
    const env = {
      OVERSEER_SWARM_FIXTURE_API: '1', OVERSEER_SWARM_FIXTURE_DIRECTOR: director(),
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/fixture-codex',
      OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-opencode',
      OVERSEER_TEST_SYSTEM_HOME: fixtureHome, CLAUDE_FIXTURE_MODE: 'permission',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE',
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off',
    };
    s.launch(repo, env);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    const work = s.ctl('profile.create', { name: 'Work Claude', harness: 'claude' });
    s.ctl('profile.create', { name: 'Unsupported Gemini', harness: 'gemini' });
    s.ctl('profile.create', { name: 'Unsupported Antigravity', harness: 'antigravity' });
    s.ctl('profile.create', { name: 'Build-only OpenCode', harness: 'opencode' });
    const fixtureProfile = s.ctl('profile.create', { name: 'Fixture worker', harness: 'opencode' });
    s.ctl('settings.account.set', { id: work.id, allowed: false });
    await cdp.command('Overseer: Refresh Account Status');
    for (let n = 0; n < 60; n++) {
      const personal = s.ctl('profile.status', { id: 'system-claude' });
      if (personal.logged_in) break;
      await delay(250);
    }
    // Swarm freezes the routing identity, not only the display metadata.
    // This local auth-status refresh records that generation without a turn.
    s.ctl('auto.quota.refresh', { profile_id: 'system-claude', timeout_ms: 5000 });
    // The S0 worker target is a non-account fixture in daemon tests. Give it
    // an explicit row only in this isolated test database so the real rendered
    // picker can review it too; production profiles cannot be created this way.
    await s.quit(); s.stopDaemon(); await delay(500);
    cp.execFileSync('sqlite3', [path.join(s.home, 'overseer.sqlite'),
      `UPDATE profiles SET id='fixture-local',name='Fixture worker',harness='generic',home=NULL,is_system=1 WHERE id='${fixtureProfile.id}'`]);
    env.OVERSEER_SWARM_FIXTURE_DIRECTOR = director(work.id);
    s.launch(repo, env); cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'restarted status bar');
    check('closing and reopening VS Code before launch creates no Swarm',
      s.ctl('swarm.list').runs.length === 0, s.ctl('swarm.list').runs);

    // First prove the manual agent picker names and retains the exact account.
    // Just after a relaunch the status bar can read active while New Agent (enabled only in a
    // trusted workspace) is still disabled: a palette opened then does not list it.
    await newAgentEnabled(s);
    await cdp.command('Overseer: New Agent');
    const composer = await s.editorView(`document.body.dataset.mode === 'composer' && !!document.querySelector('[data-chip="target"]')`);
    await composer.waitFor(`!document.querySelector('[data-chip="repo"]')?.textContent.includes('Loading')`, 20000, 'composer account data');
    await composer.eval(`document.querySelector('[data-chip="target"]').click()`);
    await composer.waitFor(`[...document.querySelectorAll('.menu-group-toggle')].some(b => b.querySelector('.menu-label')?.textContent === 'Claude Code')`, 10000, 'Claude Code account group');
    await composer.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'Claude Code').click()`);
    const manualRows = await composer.eval(`[...document.querySelectorAll('.menu-group:not([hidden]) [role=menuitemradio]')].map(e => e.innerText.replace(/\\s+/g,' ').trim())`);
    await composer.eval(`[...document.querySelectorAll('.menu-group:not([hidden]) [role=menuitemradio]')].find(e => e.querySelector('.menu-label')?.textContent === ${JSON.stringify(SYS)}).click(); window.OverseerUI.closeMenu()`);
    const manualIdentity = await composer.eval(`({ label: document.querySelector('[data-chip="target"] .chip-label')?.textContent,
      title: document.querySelector('[data-chip="target"]')?.title,
      account: document.querySelector('#composer-account')?.textContent })`);
    check('manual agent picker keeps the exact personal account identity',
      manualRows.some(row => row.includes(SYS)) &&
      manualRows.some(row => row.includes('Work Claude')) && /@personal.example/.test(JSON.stringify(manualIdentity)),
      { manualRows, manualIdentity });
    await s.screenshot('manual-personal-account-dark');

    // Drive the real Start Swarm command: category, objective, review scope, multi-account
    // picker and the single read-back confirmation.
    await cdp.command('Overseer: Start Swarm…');
    await cdp.waitQuickTitle('Start swarm: category');
    await cdp.type('Rendered account audit'); await cdp.key('Enter');
    await cdp.waitQuickTitle('Start swarm: Rendered account audit');
    await cdp.type('Audit the fixture repository with the reviewed personal account'); await cdp.key('Enter');
    await cdp.waitQuickTitle('Optional backlog: Rendered account audit');
    await cdp.type('Inspect the authorization contract;Reproduce the endpoint behavior');
    await cdp.key('Enter');
    await cdp.waitQuickTitle('What may this swarm change?');
    await cdp.type('Review only'); await cdp.key('Enter');
    await cdp.waitQuickTitle('Accounts Rendered account audit may use (asked once)');
    const accountRows = await cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].map(r => r.getAttribute('aria-label') || r.innerText.replace(/\\s+/g,' ').trim())`);
    check('rendered Swarm picker offers personal and work accounts separately',
      accountRows.some(row => /personal\.example/.test(row)) && accountRows.some(row => /Work Claude/.test(row)), accountRows);
    check('review-only Swarm hides unsupported profiles',
      !accountRows.some(row => /Gemini|Antigravity|OpenCode/i.test(row)), accountRows);
    const picker = await cdp.evalWorkbench(`(() => {
      const { x, y, width, height } = document.querySelector('.quick-input-widget').getBoundingClientRect();
      return { x, y, width, height };
    })()`);
    await s.screenshot('review-only-accounts', picker);
    await cdp.key('a', { meta: true }); await cdp.type('personal.example'); await delay(300);
    const accountBox = await cdp.evalWorkbench(`(() => { const row = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(r => r.offsetParent && r.textContent.includes('personal.example')); if (!row) return null; const b=row.getBoundingClientRect(); return {x:b.left+12,y:b.top+b.height/2}; })()`);
    assert(accountBox, 'personal account row is not visible');
    await cdp.click(accountBox.x, accountBox.y);
    await delay(300);
    // The fixture worker is a system row too; accounts are always labelled, so it is found by its
    // label ("Fixture worker", provider "Account"): filter for it on its own.
    const input = await cdp.evalWorkbench(`(() => { const b=document.querySelector('.quick-input-widget input')?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    assert(input, 'Swarm account picker has no search input');
    await cdp.click(input.x, input.y);
    await cdp.key('a', { meta: true }); await cdp.type('Fixture worker'); await delay(300);
    const workerBox = await cdp.evalWorkbench(`(() => { const row = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(r => r.offsetParent && r.textContent.includes('Account')); if (!row) return null; const b=row.getBoundingClientRect(); return {x:b.left+12,y:b.top+b.height/2}; })()`);
    assert(workerBox, 'fixture worker row is not visible');
    await cdp.click(workerBox.x, workerBox.y);
    await cdp.waitFor(`document.querySelector('.quick-input-widget')?.innerText.includes('2 Selected')`, 5000, 'two selected Swarm targets');
    await s.screenshot('swarm-account-picker-dark');
    const ok = await cdp.evalWorkbench(`(() => { const b=[...document.querySelectorAll('.quick-input-widget button,.quick-input-widget .monaco-button')].find(e=>e.textContent.trim()==='OK')?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    assert(ok, 'Swarm account picker has no OK button');
    await cdp.click(ok.x, ok.y);
    await cdp.waitFor(`document.querySelector('.monaco-dialog-box')?.innerText.includes('Start swarm')`, 10000, 'Swarm read-back');
    const readback = await cdp.evalWorkbench(`document.querySelector('.monaco-dialog-box')?.innerText || ''`);
    check('audit confirmation states review-only source scope',
      /Source changes: review only/.test(readback), readback);
    check('confirmation includes the supplied backlog count',
      /Backlog: 2 supplied items/.test(readback), readback);
    check('confirmation read-back names only the selected personal account',
      /Claude Pro/.test(readback) && readback.includes(SYS) &&
        /Fixture worker/.test(readback) && !/fixture-local/.test(readback) &&
        !/system-claude/.test(readback) && !/Work Claude/.test(readback), readback);
    await s.screenshot('swarm-readback-dark');
    const start = await cdp.evalWorkbench(`(() => { const e=[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(e=>e.textContent.trim()==='Start swarm'); const b=e?.getBoundingClientRect(); return b&&{x:b.left+b.width/2,y:b.top+b.height/2}; })()`);
    assert(start, 'Swarm read-back has no Start swarm button');
    await cdp.click(start.x, start.y);

    let run;
    for (let n = 0; n < 120; n++) {
      run = s.ctl('swarm.list').runs.find(row => row.category === 'Rendered account audit');
      if (run?.director?.overseer_run_id && fs.existsSync(trace) && traceRows().filter(row => row.step === 'launched').length === 3) break;
      await delay(250);
    }
    assert(run, 'rendered command did not create the Swarm');
    const live = s.ctl('swarm.get', { id: run.id });
    check('the audit keeps source changes disabled after confirmation',
      live.source_change_permission === 'none', live.source_change_permission);
    check('the confirmed start retains the exact supplied backlog',
      JSON.stringify(live.start?.readback?.backlog) === JSON.stringify([
        'Inspect the authorization contract', 'Reproduce the endpoint behavior'
      ]), live.start?.readback?.backlog);
    assert(fs.existsSync(trace), 'confirmed Swarm did not launch its fixture director');
    const launched = traceRows().filter(row => row.step === 'launched');
    assert(/^[a-z0-9-]+$/.test(run.id) && /^[a-z0-9-]+$/.test(work.id), 'fixture ids are not safe to inspect');
    const db = path.join(s.home, 'overseer.sqlite');
    const rows = query => JSON.parse(cp.execFileSync('sqlite3', ['-json', db, query], { encoding: 'utf8' }) || '[]');
    const admissions = rows(`SELECT a.job_id,a.target_id,a.target_profile_id,a.target_harness,l.overseer_run_id,r.profile_id,r.harness
      FROM swarm_admissions a JOIN swarm_worker_launches l ON l.attempt_id=a.attempt_id
      LEFT JOIN runs r ON r.id=l.overseer_run_id WHERE a.run_id='${run.id}' ORDER BY a.job_id`);
    const authority = rows(`SELECT r.id,r.profile_id,r.harness,t.swarm_run_id FROM runs r
      JOIN swarm_account_tasks t ON t.task_id=r.task_id WHERE t.swarm_run_id='${run.id}' ORDER BY r.created_ms`);
    const bookings = rows(`SELECT work_unit_id,caller,profile_id,phase FROM shared_booking_intents WHERE caller='swarm'`);
    check('the Swarm freezes only the reviewed personal account and local fixture target',
      live.account_selection.reviewed_targets.length === 2 &&
      live.account_selection.reviewed_targets.includes('system-claude') &&
      live.account_selection.reviewed_targets.includes('fixture-local') &&
      !JSON.stringify(live).includes(work.id), live.account_selection);
    check('one director and three supervised fixture workers retain frozen task authority',
      !!live.director.overseer_run_id && launched.length === 3 && authority.length === 4 &&
        authority.every(row => row.swarm_run_id === run.id && row.harness === 'generic') &&
        authority.some(row => row.id === live.director.overseer_run_id) &&
        launched.every(receipt => authority.some(row => row.id === receipt.worker)),
      { director: live.director, active_worker_processes: live.active_worker_processes, launched, authority });
    check('every launched worker admission uses the reviewed fixture target',
      admissions.length === 3 && admissions.every(row => row.target_id === 'fixture-local' &&
        row.target_profile_id === null && row.target_harness === 'generic' && row.harness === 'generic' &&
        launched.some(receipt => receipt.worker === row.overseer_run_id)), admissions);
    check('the exact excluded work account is refused before booking or launch',
      traceRows().some(row => row.step === 'offered' && row.target === work.id &&
        row.status === 'blocked' && row.reason === 'not_allowed') &&
        admissions.every(row => row.target_id !== work.id) &&
        bookings.every(row => row.profile_id !== work.id), { work: work.id, trace: traceRows(), admissions, bookings });

    // VS Code owns only the view. Closing it while the director and workers are
    // live must not relaunch or lose any of the daemon-owned Swarm processes.
    const beforeReopen = {
      run: run.id,
      director: live.director.overseer_run_id,
      workers: admissions.map(row => row.overseer_run_id).sort(),
      attempts: admissions.map(row => row.job_id).sort(),
      traceLaunches: launched.length,
    };
    await s.quit(); await delay(1500);
    s.launch(repo, env); cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status after live Swarm reopen');
    const liveAfterReopen = s.ctl('swarm.get', { id: run.id });
    const authorityAfterReopen = rows(`SELECT r.id,r.profile_id,r.harness,t.swarm_run_id FROM runs r
      JOIN swarm_account_tasks t ON t.task_id=r.task_id WHERE t.swarm_run_id='${run.id}' ORDER BY r.created_ms`);
    const admissionsAfterReopen = rows(`SELECT a.job_id,l.overseer_run_id FROM swarm_admissions a
      JOIN swarm_worker_launches l ON l.attempt_id=a.attempt_id WHERE a.run_id='${run.id}' ORDER BY a.job_id`);
    const afterReopen = {
      run: liveAfterReopen.id,
      director: liveAfterReopen.director.overseer_run_id,
      workers: admissionsAfterReopen.map(row => row.overseer_run_id).sort(),
      attempts: admissionsAfterReopen.map(row => row.job_id).sort(),
      authority: authorityAfterReopen.length,
      traceLaunches: traceRows().filter(row => row.step === 'launched').length,
    };
    check('reopening VS Code mid-run keeps one director, three workers and three attempts',
      JSON.stringify(afterReopen.workers) === JSON.stringify(beforeReopen.workers) &&
      JSON.stringify(afterReopen.attempts) === JSON.stringify(beforeReopen.attempts) &&
      afterReopen.run === beforeReopen.run && afterReopen.director === beforeReopen.director &&
      afterReopen.authority === 4 && afterReopen.traceLaunches === beforeReopen.traceLaunches,
      { beforeReopen, afterReopen });
    await cdp.command('Overseer: Open Overseer View'); await delay(800);
    await s.screenshot('live-swarm-after-reopen');

    fs.writeFileSync(gate, 'open');
    for (let n = 0; n < 240; n++) {
      run = s.ctl('swarm.get', { id: run.id });
      if (run.status === 'completed') break;
      await delay(250);
    }
    check('the rendered fixture Swarm completes through its director and workers',
      run.status === 'completed' && traceRows().some(row => row.step === 'completed'),
      { status: run.status, trace: traceRows() });
    await cdp.command('Overseer: Open Overseer View'); await delay(800);
    await s.screenshot('completed-swarm-dark');
    s.settings({ ...JSON.parse(fs.readFileSync(path.join(s.profile, 'User/settings.json'), 'utf8')),
      'workbench.colorTheme': 'Overseer Light' });
    await s.quit(); s.launch(repo, env); cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status after completed Swarm reopen');
    await cdp.command('Overseer: Open Overseer View');
    const lightView = await s.editorView(`document.body.classList.contains('vscode-light')`);
    await lightView.waitFor(`document.body.classList.contains('vscode-light')`, 10000, 'light theme');
    const completedAfterReopen = s.ctl('swarm.get', { id: run.id });
    const finalAdmissions = rows(`SELECT a.job_id,l.overseer_run_id FROM swarm_admissions a
      JOIN swarm_worker_launches l ON l.attempt_id=a.attempt_id WHERE a.run_id='${run.id}' ORDER BY a.job_id`);
    check('reopening after result receipt keeps one completed Swarm and no duplicate attempt',
      completedAfterReopen.status === 'completed' && finalAdmissions.length === 3 &&
      traceRows().filter(row => row.step === 'accepted').length === 3 &&
      traceRows().filter(row => row.step === 'completed').length === 1,
      { status: completedAfterReopen.status, finalAdmissions, trace: traceRows() });
    await s.screenshot('completed-swarm-light');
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
