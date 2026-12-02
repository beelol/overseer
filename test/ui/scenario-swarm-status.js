// Isolated packaged-UI check for a 100-job Swarm backlog. This is not a live harness
// qualification: no workers are launched, and the fixture-only plan API stays on the test daemon.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

function benefitEstimate(ids, parallelContext = 20) {
  const workers = ids.map(id => ({ id, elapsed_ms: 100, usage_milli: { points: 10 } }));
  const phase = elapsed_ms => ({ elapsed_ms, usage_milli: { points: 1 } });
  const costs = context => ({ planning: phase(10), context: phase(context),
    integration: phase(10), review: phase(10), retries: phase(0), workers });
  return { independent: true, max_workers: 8,
    allocation_milli: { points: 100000 }, finishing_reserve_milli: { points: 20000 },
    serial: costs(10), parallel: costs(parallelContext) };
}

(async () => {
  const s = new Session('swarm-status');
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  try {
    const repo = makeRepo(path.join(s.root, 'backend'), { dirty: false });
    s.settings({ 'window.menuStyle': 'custom', 'overseer.experimental.swarm': true });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_SWARM_FIXTURE_API: '1', OVERSEER_CODEX_PATH: '/nonexistent/codex',
      OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await s.waitOnline(60000);
    const made = s.ctl('swarm.create', { category: 'Backend audit', objective: 'Audit Atlas routes',
      allowed_targets: ['fixture-local'] });
    const jobs = Array.from({ length: 100 }, (_, n) => ({ id: `j${String(n).padStart(3, '0')}`,
      title: `Check route ${n}`, acceptance: `Record route ${n} evidence`, deps: [] }));
    s.ctl('swarm.plan', { id: made.id, generation: 1, revision: 0, jobs });
    s.ctl('agents.limit.set', { max_active: 4 });
    const planning = s.ctl('swarm.benefit.commit', { run_id: made.id, generation: 1,
      revision: 1, estimate: benefitEstimate(jobs.slice(0, 4).map(job => job.id)) });
    check('the recorded beneficial batch is scaled below the eight-worker ceiling',
      planning.decision === 'parallel' && planning.max_parallel_workers === 3, planning);
    const at = Date.now();
    const availability = s.ctl('swarm.availability.observe', { run_id: made.id,
      now_ms: at, purpose: 'worker', required_capabilities: ['code'],
      estimate_milli: { points: 100 }, snapshot: {
        version: 1, observed_ms: at, expires_ms: at + 60000,
        targets: [], pools: [] } });
    check('a reviewed target missing from the snapshot records a blocked eligibility reason',
      availability.state === 'blocked' && availability.reason === 'allowed_target_missing', availability);
    await cdp.command('Overseer: Refresh');
    await s.openOverseerView();
    await cdp.command('Overseer: Open Overseer View');
    const primary = await s.editorView("document.body.dataset.gridOnly === '' && !!document.querySelector('#task')");
    await primary.eval("const task=document.getElementById('task');task.value='Keep the independent Swarm draft';task.dispatchEvent(new Event('input',{bubbles:true}));");
    const tabs = async () => (await s.hostProbe.tabs()).map(t => t.label).sort(); // no tab strip in the standalone app: the host probe
    const beforeFolderTabs = await tabs();
    const rows = await cdp.waitFor(`(() => {
      const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      const rows = [...(pane?.querySelectorAll('.monaco-list-row') || [])].filter(r => r.offsetParent);
      if (!rows.some(r => r.querySelector('.label-name')?.textContent.trim() === 'Backend audit')) return null;
      return rows.map(r => ({ label: r.querySelector('.label-name')?.textContent.trim(), description: r.querySelector('.label-description')?.textContent.trim() || '', level: Number(r.getAttribute('aria-level')) }));
    })()`, 20000, 'Swarm category row');
    check('Agents sidebar shows the named instance as a root folder with its 100-job summary',
      !rows.some(r => r.label === 'Swarms') &&
      rows.filter(r => r.label === 'Backend audit').length === 1 &&
      rows.some(r => r.label === 'Backend audit' && r.level === 1 && /0 working/.test(r.description) && /100 ready/.test(r.description)), rows);
    await s.screenshot('swarm-compact');
    if (!rows.some(r => r.label === 'Director')) await s.clickAgentRow('Backend audit', { twisty: true });
    const expanded = await s.agentRows();
    check('expanding the category shows its director and first job without opening transcripts',
      expanded.some(r => r.label === 'Director') && expanded.some(r => r.label === 'Check route 0'),
      expanded.slice(0, 8));
    check('expanding a Swarm folder opens no worker tabs and preserves primary draft',
      JSON.stringify(await tabs()) === JSON.stringify(beforeFolderTabs) &&
      await primary.eval("document.getElementById('task').value === 'Keep the independent Swarm draft'"));
    await s.screenshot('swarm-expanded');
    await s.clickAgentRow('Capacity', { twisty: true });
    const capacity = await s.agentRows();
    check('capacity details explain the recorded blocked eligibility',
      capacity.some(r => /Last eligibility: blocked/i.test(r.label) &&
        /allowed target missing/i.test(r.description)) &&
      capacity.some(r => /Current constraint: eligibility/i.test(r.label) &&
        /allowed target missing/i.test(r.description)), capacity.slice(0, 12));
    check('capacity details show the scaled-down planning decision',
      capacity.some(r => /Planning: parallel/i.test(r.label) &&
        /3 of 8 worker ceiling.*beneficial/i.test(r.description)), capacity.slice(0, 12));
    await s.screenshot('swarm-blocked-capacity');
    const serial = s.ctl('swarm.benefit.commit', { run_id: made.id, generation: 1,
      revision: 1, estimate: benefitEstimate(jobs.slice(0, 4).map(job => job.id), 1000) });
    check('expensive coordination records a serial decision',
      serial.decision === 'serial' && serial.reason === 'no_time_benefit', serial);
    await cdp.command('Overseer: Refresh');
    const serialRows = await s.agentRows();
    check('capacity details explain the serial decision',
      serialRows.some(r => /Planning: serial/i.test(r.label) &&
        /no time benefit/i.test(r.description)), serialRows.slice(0, 12));
    await s.screenshot('swarm-serial-capacity');

    const chooseControl = async (title, category = 'Backend audit') => {
      const pt = await cdp.waitFor(`(() => {
        const row = [...document.querySelectorAll('.monaco-list-row')].find(r => r.offsetParent &&
          r.querySelector('.label-name')?.textContent.trim() === ${JSON.stringify(category)});
        if (!row) return null;
        const b = row.getBoundingClientRect(); return { x: b.left + 130, y: b.top + b.height / 2 };
      })()`, 10000, 'Swarm row');
      await cdp.click(pt.x, pt.y, { button: 'right' });
      await delay(400);
      s.note('Swarm context menu', await cdp.evalWorkbench(`[...document.querySelectorAll('.monaco-menu .action-item .action-label')]
        .map(a => a.getAttribute('aria-label') || a.textContent.trim()).filter(Boolean)`));
      const action = await cdp.waitFor(`(() => {
        const label = [...document.querySelectorAll('.monaco-menu .action-item .action-label')]
          .find(a => (a.getAttribute('aria-label') || a.textContent.trim()) === ${JSON.stringify(title)});
        if (!label) return null;
        const b = label.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      })()`, 10000, title);
      await cdp.click(action.x, action.y);
    };
    const waitStatus = async (status, id = made.id) => {
      for (let n = 0; n < 40; n++) {
        if (s.ctl('swarm.get', { id }).status === status) return true;
        await delay(100);
      }
      return false;
    };
    const priorDeadlineMs = s.ctl('swarm.get', { id: made.id }).policy.effective.deadline_ms;
    await chooseControl('Extend Swarm Deadline…');
    await cdp.waitFor(`document.querySelector('.quick-input-widget')?.textContent.includes('30 minutes')`,
      10000, 'deadline extension choices');
    await cdp.key('Enter');
    let extended;
    for (let n = 0; n < 40; n++) {
      extended = s.ctl('swarm.get', { id: made.id });
      if (extended.policy.effective.deadline_ms === priorDeadlineMs + 30 * 60 * 1000) break;
      await delay(100);
    }
    check('deadline extension from the Swarm row records 30 more minutes',
      extended.policy.effective.deadline_ms === priorDeadlineMs + 30 * 60 * 1000 &&
      extended.policy.sources.deadline_ms === 'run_extension',
      { before_ms: priorDeadlineMs, after_ms: extended.policy.effective.deadline_ms });
    let controlStarted = Date.now();
    await chooseControl('Pause Swarm');
    const paused = await waitStatus('paused');
    const pauseMs = Date.now() - controlStarted;
    check('Pause from the Swarm row changes durable daemon state within 2 seconds',
      paused && pauseMs < 2000, { pause_ms: pauseMs });
    await chooseControl('Resume Swarm');
    check('Resume from the Swarm row restores durable daemon state', await waitStatus('running'));
    await chooseControl('Turn Swarm Off');
    const off = await until(() => s.ctl('swarm.get', { id: made.id }),
      run => ['draining', 'stopped'].includes(run.status) && run.job_counts.by_status.ready === undefined, 4000);
    check('Swarm off cancels the queued backlog', ['draining', 'stopped'].includes(off.status) &&
      off.job_counts.by_status.ready === undefined, { status: off.status, counts: off.job_counts });

    const toStop = s.ctl('swarm.create', { category: 'Stop audit', objective: 'Audit one route',
      allowed_targets: ['fixture-local'] });
    s.ctl('swarm.plan', { id: toStop.id, generation: 1, revision: 0,
      jobs: [{ id: 'one', title: 'Check one route', acceptance: 'Evidence', deps: [] }] });
    await cdp.command('Overseer: Refresh');
    await chooseControl('Stop Swarm…', 'Stop audit');
    await cdp.waitFor(`document.body.innerText.includes('Stop Stop audit swarm?')`, 10000, 'Stop confirmation');
    check('Stop waits for the owner confirmation', s.ctl('swarm.get', { id: toStop.id }).status !== 'stopped');
    controlStarted = Date.now();
    await cdp.key('Enter');
    const stopped = await waitStatus('stopped', toStop.id);
    const stopMs = Date.now() - controlStarted;
    check('confirmed Stop cancels queued work within 2 seconds', stopped && stopMs < 2000,
      { stop_ms: stopMs });

    // Two real persisted IDs with the same name must stay separate, never merge by label.
    const duplicate = s.ctl('swarm.create', { category: 'Backend audit', objective: 'Independent same-name audit', allowed_targets: ['fixture-local'] });
    s.ctl('swarm.plan', { id: duplicate.id, generation: 1, revision: 0,
      jobs: [{ id: 'independent', title: 'Independent duplicate-name job', acceptance: 'Keep instance identity', deps: [] }] });
    await cdp.command('Overseer: Refresh');
    const instanceRows = () => cdp.evalWorkbench(`(() => {
      const pane=[...document.querySelectorAll('.pane')].find(p=>/^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim()||''));
      return [...(pane?.querySelectorAll('.monaco-list-row')||[])].filter(r=>r.offsetParent && r.querySelector('.label-name')?.textContent.trim()==='Backend audit').map(r=>({id:r.getAttribute('aria-label'),level:Number(r.getAttribute('aria-level')),expanded:r.getAttribute('aria-expanded')}));
    })()`);
    const sameNames = await until(instanceRows, rows => rows.length === 2, 10000);
    check('duplicate-name persisted instances retain two exact stable root IDs',
      duplicate.id !== made.id && sameNames.length === 2 && sameNames.every(r=>r.level===1) &&
      sameNames.some(r=>r.id?.includes('Swarm instance '+made.id+',')) && sameNames.some(r=>r.id?.includes('Swarm instance '+duplicate.id+',')), sameNames);
    const point = await cdp.waitFor(`(() => {
      const r=[...document.querySelectorAll('.monaco-list-row')].find(r=>r.offsetParent && r.getAttribute('aria-label')?.includes(${JSON.stringify('Swarm instance ')}+${JSON.stringify(duplicate.id)}+','));
      const b=r?.querySelector('.monaco-tl-twistie')?.getBoundingClientRect();return b&&{x:b.left+b.width/2,y:b.top+b.height/2};
    })()`,10000,'exact duplicate instance folder');
    await cdp.click(point.x,point.y);
    const duplicateRows = await until(()=>s.agentRows(), rows=>rows.some(r=>r.label==='Independent duplicate-name job'),10000);
    check('expanding the exact duplicate instance exposes only its authoritative job',
      duplicateRows.filter(r=>r.label==='Independent duplicate-name job').length===1 &&
      s.ctl('swarm.jobs',{id:duplicate.id,limit:50}).jobs.every(j=>j.id==='independent'), duplicateRows.slice(0,10));
    const expandedIds = await instanceRows();
    await cdp.command('Overseer: Refresh');
    const refreshedIds = await until(instanceRows, rows=>rows.length===2 && rows.some(r=>r.id?.includes(duplicate.id)&&r.expanded==='true'),10000);
    check('status refresh preserves duplicate identity and expansion without changing primary',
      JSON.stringify(refreshedIds)===JSON.stringify(expandedIds) &&
      JSON.stringify(await tabs())===JSON.stringify(beforeFolderTabs) &&
      await primary.eval("document.getElementById('task').value === 'Keep the independent Swarm draft'"), refreshedIds);
    await s.screenshot('same-name-instances');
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
