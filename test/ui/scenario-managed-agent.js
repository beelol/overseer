// Managed-agent navigation must never replace the primary Overseer conversation.
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot, until } = require('./harness');

(async () => {
  const s = new Session('managed-agent');
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  try {
    const repo = makeRepo(path.join(s.root, 'managed-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    const modeFile = path.join(s.root, 'claude-mode');
    fs.writeFileSync(modeFile, 'permission');
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex',
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE',
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'connected');
    await cdp.command('Overseer: Talk to Overseer');
    let home = await s.editorView(`!!document.querySelector('#home-conv')`);
    await home.waitFor(`window.__overseer.mode() === 'composer'`, 15000);
    const made = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree',
      program: '/bin/sh', args: ['-c', "printf 'audit fixture\\n'"], prompt: 'Inspect the fixture.\n\n' + Array.from({length:120}, (_,i)=>`Long reading note ${i+1}: Keep this information with the task.`).join('\n\n'), title: 'Managed audit' });
    // Seed normalized history in this session's private DB so the packaged
    // Agent view exercises the same tool evidence without Audio Mode.
    const toolEvents = [
      ['tool', { id: 'audit-tool', name: 'mcp__overseer__propose', summary: JSON.stringify({
        actions: [{ agent: 'r-759344a3b2f5', text: 'Please add a changelog.' }],
      }) }],
      ['tool_result', { id: 'audit-tool', output: { proposal: 'p-123456789abc' } }],
    ];
    cp.execFileSync('python3', ['-c', `import sqlite3,sys,json,time
with sqlite3.connect(sys.argv[1]) as db:
 for kind,payload in json.loads(sys.argv[3]):
  db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(?,NULL,?,?,'fixture','exact',?)",
   (int(time.time()*1000),sys.argv[2],kind,json.dumps(payload)))
`, path.join(s.home, 'overseer.sqlite'), made.run.id, JSON.stringify(toolEvents)]);
    await s.selectAgent('Managed audit', { settle: 1500 });
    const mode = await home.eval(`window.__overseer.mode()`);
    check('sidebar agent selection preserves primary Overseer chat', mode === 'composer', { mode, runId: made.run.id });
    // On window reload the static Audit tab is present before the Chat button accepts clicks.
    const probe = `document.body.dataset.runId === ${JSON.stringify(made.run.id)} && document.body.dataset.rendererState === 'ready' && !!document.getElementById('audit-view')`;
    let review = await cdp.webview(probe, 30000);
    await review.waitFor(`document.body.dataset.view === 'chat'`, 20000);
    check('Agent opens Chat, first and selected, of four view tabs in the order Chat, Code, Diffs, Audit', await review.eval(`document.querySelector('#view-mode [data-view="chat"]').getAttribute('aria-pressed') === 'true' && [...document.querySelectorAll('#view-mode .seg')].map(e=>e.dataset.view).join(',') === 'chat,follow,diffs,audit' && [...document.querySelectorAll('#view-mode .seg')].map(e=>e.textContent.trim()).join(',') === 'Chat,Code,Diffs,Audit'`));
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await review.waitFor(`document.body.dataset.view === 'audit' && document.querySelectorAll('#audit-list li[data-kind="turn"]').length === 1`, 20000);
    // No tab strip in the standalone app (STANDALONE-AC-03): the native editor's title, from the host probe.
    check('native Agent view editor is named Agent', (await s.hostProbe.tabs()).some(t => t.label.includes('Agent: Managed audit')), await s.hostProbe.tabs());
    const proposalRow = `[...document.querySelectorAll('#audit-list li')].find(row => /^Propose \\(Overseer\\)/.test(row.querySelector('.audit-summary')?.textContent || ''))`; // one-line Audit rows: "Propose (Overseer): …"
    await review.waitFor(`(${proposalRow})?.textContent.includes('proposal reference')`, 15000, 'friendly Overseer action');
    check('Audit retains the action text and leaves internal tool names and references out of details',
      await review.eval(`(() => { const row = ${proposalRow};
        return row.textContent.includes('Please add a changelog.') &&
          row.textContent.includes('agent reference') && !/mcp__|r-759344a3b2f5|p-123456789abc/.test(row.outerHTML);
      })()`));
    const tabPositions = await review.eval(`JSON.stringify([...document.querySelectorAll('#view-mode .seg')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))`);
    for (let n = 0; n < 100 && s.ctl('state').runs.find(r => r.id === made.run.id).status !== 'completed'; n++) await delay(50);
    s.ctl('run.follow_up', { run_id: made.run.id, prompt: 'Inspect again' });
    await review.waitFor(`document.querySelectorAll('#audit-list li[data-kind="turn"]').length === 2`, 20000);
    await review.waitFor(`document.querySelectorAll('#audit-list li[data-kind="turn"][data-state="completed"]').length === 2`, 20000);
    // One-line Audit rows ("Turn 1: …"); the Agent view keeps its Chat's message box in the page, so
    // "not a chat" is that no message box shows while on Audit.
    const turns = await review.eval(`({ turns: [...document.querySelectorAll('#audit-list li[data-kind="turn"] .audit-summary')].map(e => e.textContent.split(':')[0]), prompt: [...document.querySelectorAll('#prompt')].some(p => p.checkVisibility()) })`);
    check('audit retains both completed turns rather than displaying a chat', turns.turns.join(',') === 'Turn 1,Turn 2' && !turns.prompt, turns);
    for (const target of ['follow', 'diffs', 'audit']) {
      await review.eval(`document.querySelector('#view-mode [data-view="${target}"]').click()`);
      await review.waitFor(`document.body.dataset.view === '${target}'`, 5000);
      check(`${target} keeps primary conversation and stable tabs`, await home.eval(`window.__overseer.mode()`) === 'composer' && await review.eval(`JSON.stringify([...document.querySelectorAll('#view-mode .seg')].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))`) === tabPositions);
      if (target === 'follow') check('file-list toggle lives below the tab toolbar', await review.eval(`document.getElementById('toggle-navigator').parentElement.id === 'file-toolbar' && document.getElementById('file-toolbar').getBoundingClientRect().top >= document.getElementById('toolbar').getBoundingClientRect().bottom - 1`));
    }
    for (const theme of ['Overseer Dark', 'Overseer Light', 'Overseer']) {
      s.settings({ 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
      await delay(700); await s.screenshot(`audit-${theme.toLowerCase().replace(/ /g, '-')}`);
    }
    await review.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
    await review.waitFor(`document.body.dataset.view === 'chat' && !!document.querySelector('#agent-chat-view #prompt')`, 10000);
    const inside = await review.eval(`({ chat: !!document.querySelector('#agent-chat-view.chat, #agent-chat-view .chat'), duplicateIds: [...document.querySelectorAll('[id]')].map(e => e.id).filter((id, i, all) => all.indexOf(id) !== i) })`);
    check('Chat stays inside the Agent surface and leaves Overseer alone', await home.eval(`window.__overseer.mode()`) === 'composer' && inside.chat && !inside.duplicateIds.length, inside);
    await review.eval(`(() => {const p=document.querySelector('#agent-chat-view #prompt');p.value='Keep my agent draft';p.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await review.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
    check('Chat draft survives Audit and back', await review.eval(`document.querySelector('#agent-chat-view #prompt').value === 'Keep my agent draft'`));
    await s.screenshot('agent-chat-tab');
    await review.waitFor(`document.querySelector('#agent-chat-view #conv')?.textContent.includes('Long reading note 120')`, 10000);
    await cdp.command('Developer: Reload Webviews'); await delay(700);
    home = await cdp.webview(`!!document.querySelector('#home-conv')`, 15000);
    review = await cdp.webview(probe, 15000);
    await review.waitFor(`document.body.dataset.view === 'chat' && document.querySelector('#agent-chat-view #conv')?.textContent.includes('Long reading note 120')`, 15000);
    check('recreated Agent Chat receives retained transcript again', await review.eval(`document.querySelector('#agent-chat-view #prompt').value === 'Keep my agent draft'`));
    await review.waitFor(`(() => {const e=document.querySelector('#agent-chat-view #scroll');return e && e.scrollHeight > e.clientHeight + 300;})()`, 10000);
    await review.eval(`(() => {const e=document.querySelector('#agent-chat-view #scroll');e.scrollTop=160;e.dispatchEvent(new Event('scroll'));})()`);
    await delay(150);
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await cdp.command('Overseer: Refresh');
    await delay(400);
    await cdp.command('Developer: Reload Window'); await delay(5000);
    cdp = await s.connect();
    home = await cdp.webview(`!!document.querySelector('#home-conv')`, 20000);
    review = await cdp.webview(probe, 20000);
    await review.waitFor(`document.body.dataset.view === 'audit'`, 15000);
    await review.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
    await review.waitFor(`document.querySelector('#agent-chat-view #prompt')?.value === 'Keep my agent draft' && document.querySelector('#agent-chat-view #conv')?.textContent.includes('Long reading note 120')`, 15000);
    check('hidden Chat preserves its reading position and draft through model updates and window reload', await review.eval(`Math.abs(document.querySelector('#agent-chat-view #scroll').scrollTop - 160) < 2`) && await home.eval(`window.__overseer.mode()`) === 'composer', await review.eval(`({scroll:document.querySelector('#agent-chat-view #scroll').scrollTop,draft:document.querySelector('#agent-chat-view #prompt').value})`));
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    const pending = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Write the fixture', title: 'Approval audit' });
    for (let n = 0; n < 100 && s.ctl('state').runs.find(r => r.id === pending.run.id)?.status !== 'waiting_for_user'; n++) await delay(100);
    if (s.ctl('state').runs.find(r => r.id === pending.run.id)?.status !== 'waiting_for_user') throw new Error('approval fixture did not reach waiting state');
    await s.selectAgent('Approval audit', { settle: 500 });
    let nativeReview = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(pending.run.id)} && !!document.getElementById('audit-view')`, 15000);
    // A selected agent opens on Chat; its Audit is one tab away.
    await nativeReview.waitFor(`document.body.dataset.view === 'chat'`, 15000);
    await nativeReview.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await nativeReview.waitFor(`document.body.dataset.view === 'audit' && [...document.querySelectorAll('#audit-list li')].some(e => /Write/.test(e.textContent))`, 15000);
    check('switching agents shows current native turn and real file action without old turns', await nativeReview.eval(`document.querySelectorAll('#audit-list li[data-kind="turn"][data-state="running"]').length === 1 && !document.getElementById('audit-list').textContent.includes('Inspect again') && document.getElementById('audit-list').textContent.includes('perm.txt')`));
    check('another agent has its own Audit and no inherited chat draft', await nativeReview.eval(`document.body.dataset.runId === ${JSON.stringify(pending.run.id)} && (document.querySelector('#agent-chat-view #prompt')?.value || '') === ''`));
    // Palette dispatch focuses the workbench after the optional chat's webview took focus.
    await cdp.command('Overseer: Go to Next Agent That Needs You');
    const approval = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(pending.run.id)} && !!document.querySelector('#agent-chat-view.chat, #agent-chat-view .chat')`, 15000);
    await approval.waitFor(`!document.getElementById('perm').hidden`, 10000);
    check('Next needs you exposes approval in the bound Agent Chat tab', await home.eval(`window.__overseer.mode()`) === 'composer' && await approval.eval(`!!document.querySelector('#perm [data-permission="allow"]')`));
    await approval.eval(`document.querySelector('#perm [data-permission="allow"]').click()`);
    for (let n = 0; n < 100 && s.ctl('state').runs.find(r => r.id === pending.run.id)?.status === 'waiting_for_user'; n++) await delay(100);
    check('approval remains actionable', s.ctl('state').runs.find(r => r.id === pending.run.id)?.status !== 'waiting_for_user');
    await approval.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    // Return to Audit after answering in the same bound Agent surface.
    await s.selectAgent('Approval audit', { settle: 500 });
    nativeReview = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(pending.run.id)} && !!document.getElementById('audit-view')`, 15000);
    await nativeReview.waitFor(`document.body.dataset.view === 'chat'`, 15000);
    await nativeReview.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await nativeReview.waitFor(`!!document.querySelector('#audit-list .audit-body pre') && [...document.querySelectorAll('#audit-list .audit-body pre')].some(e => /File created successfully/.test(e.textContent)) && document.querySelectorAll('#audit-list li[data-kind="turn"][data-state="completed"]').length === 1`, 20000);
    check('native live result settles the turn and remains inspectable in Audit', await nativeReview.eval(`!document.getElementById('audit-list').textContent.includes('wrote perm.txt') && [...document.querySelectorAll('#audit-list .audit-body pre')].some(e => /File created successfully/.test(e.textContent))`));
    // Count once the turn's final status row is in (it can follow the completed turn by a moment),
    // so the refresh is compared with the settled history rather than a partial one.
    await nativeReview.waitFor(`[...document.querySelectorAll('#audit-list li[data-kind="action"]')].some(li => /^Done\\b/.test(li.querySelector('.audit-summary')?.textContent.trim() || ''))`, 15000); // one-line rows: a status row reads "Done"
    const nativeRows = await nativeReview.eval(`document.querySelectorAll('#audit-list li').length`);
    await nativeReview.eval(`document.getElementById('refresh').click()`);
    await delay(1200);
    const rowsText = () => nativeReview.eval(`[...document.querySelectorAll('#audit-list li')].map(li => (li.dataset.kind || '') + ':' + li.textContent.replace(/\\s+/g, ' ').trim().slice(0, 60))`);
    check('historical refresh retains the result without duplicated action rows', await nativeReview.eval(`document.querySelectorAll('#audit-list li').length === ${nativeRows} && [...document.querySelectorAll('#audit-list .audit-body pre')].some(e => /File created successfully/.test(e.textContent))`), { before: nativeRows, after: await rowsText() });
    await s.selectAgent('Managed audit', { settle: 500 });
    review = await cdp.webview(probe, 15000);
    await review.waitFor(`document.body.dataset.view === 'chat'`, 15000);
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await review.waitFor(`document.body.dataset.view === 'audit' && document.querySelectorAll('#audit-list li[data-kind="turn"]').length === 2`, 15000);
    check('returning to the first agent restores only its own two turns', await review.eval(`!document.getElementById('audit-list').textContent.includes('perm.txt')`) && await home.eval(`window.__overseer.mode()`) === 'composer');
    await review.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
    await review.waitFor(`document.querySelector('#agent-chat-view #prompt')?.value === 'Keep my agent draft'`, 10000);
    check('switching agents and returning retains the original agent draft only', await review.eval(`document.body.dataset.runId === ${JSON.stringify(made.run.id)}`));
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await home.eval(`window.overseerApi.postMessage({type:'start',form:${JSON.stringify({ repo, harness: 'generic', mode: 'worktree', program: '/bin/echo', args: '["direct fixture"]', prompt: 'Direct task', title: 'Direct task' })}})`);
    const launched = await until(() => s.ctl('state').runs.find(run => run.title === 'Direct task' || s.ctl('state').tasks.some(task => task.id === run.task_id && task.title === 'Direct task')), Boolean, 20000, 200);
    const directRun = launched?.id;
    const directView = directRun && await s.agentView(directRun).catch(() => null);
    check('an agent started from the composer opens in its Agent view; Overseer chat stays Overseer\'s', !!directView && launched.harness === 'generic' && await home.eval(`window.__overseer.mode()`) === 'composer', { runId: directRun });
    await s.selectAgent('Managed audit', { settle: 500 });
    review = await cdp.webview(probe, 15000);
    await review.waitFor(`document.body.dataset.view === 'chat'`, 10000);
    check('picking another agent leaves Overseer chat as it is', await home.eval(`window.__overseer.mode()`) === 'composer');
    await s.screenshot('managed-agent-selected');
  } catch (error) {
    result.error = error.message;
    s.note('ERROR ' + (error.stack || error.message));
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit(); s.stopDaemon();
    const failed = result.error || !result.checks.length || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
