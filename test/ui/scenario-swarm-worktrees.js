// SWARM-18 packaged VS Code evidence. Two fixture writers receive different
// worktrees while staged, unstaged, untracked and unsaved owner work stays in
// the source checkout. No provider account or model turn is used.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, snapshotTree, latestVsix, git, delay } = require('./harness');

function benefitEstimate(ids) {
  const phase = elapsed_ms => ({ elapsed_ms, usage_milli: { points: 1 } });
  const workers = ids.map(id => ({ id, elapsed_ms: 100, usage_milli: { points: 10 } }));
  const costs = context => ({ planning: phase(10), context: phase(context),
    integration: phase(10), review: phase(10), retries: phase(0), workers });
  return { independent: true, max_workers: 2,
    allocation_milli: { points: 100000 }, finishing_reserve_milli: { points: 20000 },
    serial: costs(10), parallel: costs(20) };
}

(async () => {
  const s = new Session('swarm-worktrees');
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  try {
    const repo = makeRepo(path.join(s.root, 'owner-checkout'), { dirty: true });
    const before = snapshotTree(repo);
    s.settings({ 'window.menuStyle': 'custom', 'overseer.experimental.swarm': true });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_SWARM_FIXTURE_API: '1',
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude',
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`,
      60000, 'status bar');

    // In the standalone app the owner's own file opens in the File window (⌘P finds files in agents'
    // worktrees): opened there, and typed into in that window's page, which stays hidden.
    await s.hostProbe.command('vscode.open', [{ $file: path.join(repo, 'a.txt') }]);
    // No tab strip in the standalone app (STANDALONE-AC-03): the open editors come from the host probe.
    const ownerFile = async () => (await s.hostProbe.tabs()).find(t => /a\.txt/.test(t.label));
    for (let i = 0; i < 50 && !(await ownerFile())?.active; i++) await delay(200);
    if (!(await ownerFile())?.active) throw Error('Timed out waiting for active owner file');
    const pages = new Map();
    const inFiles = async expression => {
      const { targetInfos } = await cdp.call('Target.getTargets');
      for (const t of targetInfos.filter(t => t.type === 'page' && t.targetId !== cdp.attachedWorkbenchTargetId && !/^devtools|vscode-webview/.test(t.url))) {
        if (!pages.has(t.targetId)) { const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true }).catch(() => ({})); if (!sessionId) continue; pages.set(t.targetId, sessionId); }
        const session = pages.get(t.targetId);
        const r = await cdp.call('Runtime.evaluate', { expression: `(() => { if (![...document.querySelectorAll('.editor-instance .view-lines')].length) return null; return ${expression}; })()`, returnByValue: true }, session).catch(() => null);
        if (r?.result?.value != null) return { session, value: r.result.value };
      }
      return { value: null };
    };
    let files;
    for (let i = 0; i < 50 && !(files = await inFiles(`(() => { const t = document.querySelector('.editor-instance .monaco-editor textarea'); t?.focus(); return document.activeElement === t; })()`)).value; i++) await delay(200);
    if (!files.value) throw Error('The owner file has no focused editor in the File window');
    // Typed through the editor's own commands: a hidden window gets no keyboard input.
    await s.hostProbe.command('cursorBottom');
    await s.hostProbe.command('type', [{ text: ' OWNER UNSAVED SWARM DRAFT' }]); await delay(400);
    const shownDraft = async () => (await inFiles(`/OWNER.*UNSAVED.*SWARM.*DRAFT/.test([...document.querySelectorAll('.editor-instance .view-lines .view-line')].map(v => v.textContent).join(' '))`)).value === true;
    const editorBefore = { dirty: !!(await ownerFile())?.dirty, text: await shownDraft() };
    check('the owner has an unsaved editor buffer before Swarm starts',
      editorBefore.dirty && editorBefore.text, editorBefore);

    const made = s.ctl('swarm.create', { category: 'Isolated writers',
      objective: 'Edit two independent copies', allowed_targets: ['fixture-local'] });
    const jobs = ['first', 'second'];
    s.ctl('swarm.plan', { id: made.id, generation: 1, revision: 0, jobs: jobs.map(id => ({
      id, title: `${id} writer`, acceptance: `${id} copy retained`, deps: [] })) });
    const benefit = s.ctl('swarm.benefit.commit', { run_id: made.id, generation: 1,
      revision: 1, estimate: benefitEstimate(jobs) });
    check('the fixture admits the two independent writers in parallel',
      benefit.decision === 'parallel', benefit);

    const at = Date.now();
    const snapshot = { version: 1, observed_ms: at - 1000, expires_ms: at + 60000,
      targets: [{ id: 'fixture-local', account_id: 'fixture', pool_ids: ['fixture-pool'],
        capabilities: ['code'], health: 'up', auth: 'ok' }],
      pools: [{ id: 'fixture-pool', windows: [{ id: 'run', unit: 'points',
        remaining_milli: 100000, protected_milli: 0, reserved_milli: 0,
        confidence: 'exact', expires_ms: at + 60000 }] }] };
    const workerRuns = [];
    for (const id of jobs) {
      const admitted = s.ctl('swarm.admit', { run_id: made.id, generation: 1, revision: 1,
        job_id: id, target_id: 'fixture-local', request_id: `swarm-worktree-${id}`,
        now_ms: at, snapshot, required_capabilities: ['code'],
        estimate_milli: { points: 100 }, purpose: 'worker' });
      if (admitted.status !== 'admitted') throw new Error(`admission failed: ${JSON.stringify(admitted)}`);
      const content = `${id} writer copy\n`;
      const launched = s.ctl('swarm.worker.launch', { run_id: made.id, job_id: id,
        attempt_id: admitted.attempt_id, token: admitted.token, repo,
        program: '/bin/sh', args: ['-c', `printf '${content}' > a.txt; sleep 120`],
        prompt: `Write ${id}`, title: `${id} fixture writer` });
      if (launched.status !== 'launched') throw new Error(`launch failed: ${JSON.stringify(launched)}`);
      workerRuns.push({ id: launched.overseer_run_id, content });
    }

    let workspaces;
    for (let n = 0; n < 80; n++) {
      const state = s.ctl('state');
      workspaces = workerRuns.map(worker => {
        const run = state.runs.find(row => row.id === worker.id);
        return state.workspaces.find(row => row.id === run?.workspace_id);
      });
      if (workspaces.every(Boolean) && workspaces.every(ws => fs.readFileSync(path.join(ws.path, 'a.txt'), 'utf8') !== before.files['a.txt'])) break;
      await delay(100);
    }
    const paths = workspaces.map(ws => ws.path);
    check('both Swarm writers use distinct worktrees',
      workspaces.every(ws => ws.kind === 'worktree') && new Set(paths).size === 2,
      workspaces.map(ws => ({ kind: ws.kind, path: ws.path })));
    check('each conflicting writer keeps only its own copy', workerRuns.every((worker, index) =>
      fs.readFileSync(path.join(paths[index], 'a.txt'), 'utf8') === worker.content),
      paths.map(p => fs.readFileSync(path.join(p, 'a.txt'), 'utf8')));
    check('staged, unstaged, untracked and committed owner files are untouched',
      JSON.stringify(snapshotTree(repo)) === JSON.stringify(before), snapshotTree(repo));

    const editorAfter = { dirty: !!(await ownerFile())?.dirty, text: await shownDraft() };
    check('the unsaved editor buffer remains visible and unchanged while both writers run',
      editorAfter.dirty && editorAfter.text, editorAfter);
    check('Swarm did not publish or merge into the owner branch',
      before.head === snapshotTree(repo).head && git(repo, 'remote') === '',
      { head: snapshotTree(repo).head, remotes: git(repo, 'remote') });
    await cdp.command('Overseer: Refresh');
    await s.openOverseerView();
    // The row first renders from the state read before both workers started; wait for the rollup
    // to show them (it never does if the sidebar loses a running writer), then report what it shows.
    const rowExpr = `(() => {
      const row = [...document.querySelectorAll('.monaco-list-row')].find(r => r.offsetParent &&
        r.querySelector('.label-name')?.textContent.trim() === 'Isolated writers');
      if (!row) return null;
      return { label: row.querySelector('.label-name')?.textContent.trim(),
        description: row.querySelector('.label-description')?.textContent.trim() || '' };
    })()`;
    await cdp.waitFor(`/2 working/.test(${rowExpr}?.description || '')`, 10000, 'isolated writers row with both working').catch(() => {});
    const swarmRow = await cdp.waitFor(rowExpr, 10000, 'isolated writers row');
    check('the Agents sidebar shows both isolated writers while the owner draft remains open',
      /2 working/.test(swarmRow.description), swarmRow);
    await s.screenshot('two-isolated-writers-owner-draft');

    s.ctl('swarm.stop', { run_id: made.id, generation: 1, revision: 1 });
    check('stopping the Swarm still leaves all owner work intact',
      JSON.stringify(snapshotTree(repo)) === JSON.stringify(before), snapshotTree(repo));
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
