// Packaged-UI scenario: create an OpenCode (mock model) task from the real VS Code UI,
// watch output, Follow agent edits across/within files, pause by scrolling, resume,
// turn Follow off, edit the worktree from the review, send a follow-up, interrupt.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, snapshotTree, startMock, openCodeConfig, latestVsix, delay, until, git } = require('./harness');
// The standalone fixture daemon disables OpenCode unless a scenario names it; this one runs a mock OpenCode profile.
const openCodeForStandalone = s => { if (!s.standalone) return {}; try { return { OVERSEER_OPENCODE_PATH: require('child_process').execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim() }; } catch { return {}; } };

(async () => {
  const s = new Session(process.env.SCENARIO_NAME || 'main');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const nativeGate=path.join(s.root,'native-follow-release');
  const mock = startMock(s.root, { MOCK_STEP_DELAY_MS: '2500', MOCK_CHILD_FOLLOW_GATE:nativeGate });
  try {
    const repo = makeRepo(path.join(s.root, 'repo'));
    const before = snapshotTree(repo);
    s.settings();
    s.install(latestVsix());
    s.launch(repo, openCodeForStandalone(s));
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'Overseer status bar');
    await s.screenshot('activated');

    // Account profile for OpenCode through the UI; its config points at the local mock.
    await cdp.command('Overseer: Add Account');
    await cdp.pick('Add account', 'Local models');
    await cdp.input('Label for the', 'OpenCode mock');
    const profile = await until(() => s.ctl('profile.list').find(p => p.name === 'OpenCode mock'), Boolean, 20000, 200);
    await cdp.key('Escape');
    check('profile created from UI', profile, profile && { id: profile.id, harness: profile.harness });
    fs.mkdirSync(path.join(profile.home, 'config/opencode'), { recursive: true });
    fs.writeFileSync(path.join(profile.home, 'config/opencode/opencode.json'), openCodeConfig(await mock.port()));

    // New task through the command palette and quick picks.
    await cdp.command('Overseer: Start an Agent with Quick Picks');
    await cdp.pick('New agent: repository');
    await cdp.pick('New agent: harness', 'OpenCode');
    await cdp.pick('New agent: account for', 'OpenCode mock');
    // A local-models account has nothing to sign in to: the steps go straight on.
    await cdp.pick('New agent: Local or Worktree');
    await cdp.pick('Start the worktree from');
    await cdp.input('Model (optional)', 'mock/mock-coder');
    await cdp.input('What should the agent do?', 'sequence 8');
    await s.screenshot('task-launched');

    await cdp.webview('!!document.getElementById("diffs") && !!document.getElementById("follow")', 60000);
    const state1 = s.ctl('state');
    const run = state1.runs.find(r => !r.parent_run_id && r.harness === 'opencode');
    // A new agent opens in its Chat; Follow moves the review in its Diffs.
    const review = await s.agentView(run.id, { view: 'diffs' });
    const ws = state1.workspaces.find(w => w.id === run.workspace_id);
    check('run created in isolated worktree', ws.kind === 'worktree' && ws.path !== repo, { run: run.id, workspace: ws.path, branch: ws.branch });
    check('follow on for launched run', await review.waitFor(`(document.getElementById('follow').dataset.state !== 'off')`, 15000));

    // Follow across and within files: record reveal targets as the agent edits.
    const reveals = [];
    const end = Date.now() + 120000; // four reveals end it; the agent's own steps can take long on a busy machine
    while (Date.now() < end && reveals.length < 4) {
      const text = await review.eval(`document.getElementById('follow-state').textContent`);
      if (text.startsWith('Following:') && reveals[reveals.length - 1] !== text) { reveals.push(text); s.note('follow', text); if (reveals.length === 2) await s.screenshot('following'); }
      await delay(250);
    }
    const files = new Set(reveals.map(r => r.match(/Following: (\S+?):/)?.[1]));
    check('follow navigated across files', files.has('a.txt') && files.has('b.txt'), reveals);
    const aLines = reveals.filter(r => r.includes('a.txt:')).map(r => Number(r.match(/:(\d+)/)[1]));
    check('follow revealed distant lines', reveals.length >= 3 && new Set(reveals.map(r => r.match(/:(\d+)/)?.[1])).size >= 3, { aLines });
    const previousView = await review.eval('document.body.dataset.view');
    const output = await s.agentView(run.id, { view: 'chat' });
    const readOutput = () => output.eval(`document.getElementById('conv')?.innerText || ''`);
    const outText = await until(readOutput, text => /edit/.test(text) && /a\.txt|b\.txt/.test(text), 15000, 100);
    check('output panel streams events', /edit/.test(outText) && /a\.txt|b\.txt/.test(outText), outText.slice(0, 400));

    await s.agentView(run.id, { view: previousView });

    // Manual scroll pauses Follow; position is then left alone until Resume.
    const point = await s.webviewPoint(review, '#diffs');
    await cdp.wheel(point.x, point.y + 100, 400);
    // Each step reads the review once it shows the step's result (15 s; the check reports what was there); the agent's next edit may take longer on a busy machine.
    const lastFileActivity = () => s.ctl('events.list', { run_id: run.id, limit: 100 }).events
      .filter(event => event.kind === 'file_activity').reduce((last, event) => Math.max(last, event.seq), 0);
    const waitForEditAfter = async (seq, label) => {
      const next = await until(lastFileActivity, value => value > seq, 120000, 100);
      if (!(next > seq)) throw Error(`No fixture edit arrived while Follow was ${label}`);
    };
    const isPaused = f => f.resume && /paused/i.test(f.state), isFollowing = f => !f.resume && /Following/.test(f.state);
    const followNow = () => review.eval(`({ state: document.getElementById('follow-state').textContent, resume: (document.getElementById('follow').dataset.state === 'paused') })`);
    await until(followNow, isPaused, 15000, 100);
    const paused = await review.eval(`({ state: document.getElementById('follow-state').textContent, resume: (document.getElementById('follow').dataset.state === 'paused'), top: document.getElementById('diffs').scrollTop })`);
    check('scroll pauses follow with visible Resume', paused.resume && /paused/i.test(paused.state), paused);
    const pausedSeq = lastFileActivity();
    await s.screenshot('paused');
    await waitForEditAfter(pausedSeq, 'paused');
    const stillPaused = await review.eval(`({ state: document.getElementById('follow-state').textContent, top: document.getElementById('diffs').scrollTop })`);
    check('paused follow does not move the view', Math.abs(stillPaused.top - paused.top) < 2 && /paused/i.test(stillPaused.state), stillPaused);
    const resume = await s.webviewPoint(review, '#follow');
    await cdp.click(resume.x, resume.y);
    const resumed = await until(followNow, isFollowing, 15000, 100);
    check('resume restarts follow', !resumed.resume && /Following/.test(resumed.state), resumed);

    // Selecting another file in the navigator also pauses Follow.
    await review.eval(`[...document.querySelectorAll('#tree .file')].find(b => b.textContent.includes('b.txt')).id = 'nav-b'`);
    const navB = await s.webviewPoint(review, '#nav-b');
    await cdp.click(navB.x, navB.y);
    const pausedBySelect = await until(followNow, isPaused, 15000, 100);
    check('selecting another file pauses follow', pausedBySelect.resume && /paused/i.test(pausedBySelect.state), pausedBySelect);
    await review.eval(`(() => {
      const button = document.getElementById('follow');
      const trace = [];
      const record = (kind, state) => { if (trace.length < 30) trace.push({ kind, state }); };
      const click = event => record(button.contains(event.target) ? 'Follow click' : 'Other click', button.dataset.state);
      const message = event => {
        if (event.data?.overseer?.follow) record(event.data.type, event.data.overseer.follow);
      };
      document.addEventListener('click', click, true);
      window.addEventListener('message', message);
      window.__readFollowResumeTrace = () => {
        document.removeEventListener('click', click, true);
        window.removeEventListener('message', message);
        return { state: button.dataset.state, trace };
      };
    })()`);
    const resume2 = await s.webviewPoint(review, '#follow', { hit: 5000 });
    await cdp.click(resume2.x, resume2.y);
    const secondResume = await until(followNow, isFollowing, 15000, 100);
    const resumeTrace = await review.eval('window.__readFollowResumeTrace()');
    check('resume after file selection restarts Follow', isFollowing(secondResume), { ...secondResume, ...resumeTrace });
    if (!isFollowing(secondResume)) throw Error('Follow did not resume after selecting another file');
    const baseTitle = await review.eval(`document.getElementById('base').title`);
    check('base icon identifies snapshot and provenance', /Latest run/.test(baseTitle) && /Base: [0-9a-f]{40}/.test(baseTitle) && /snapshot s-/.test(baseTitle), baseTitle);

    // Follow off preserves position during further edits.
    await review.eval(`window.__followToggleTrace=[]; document.getElementById('follow').addEventListener('click',()=>window.__followToggleTrace.push({kind:'click',state:document.getElementById('follow').dataset.state}),true); window.addEventListener('message',e=>{const o=e.data?.overseer;if(o&&window.__followToggleTrace.length<30)window.__followToggleTrace.push({kind:e.data.type,state:o.follow});});`);
    const box = await s.webviewPoint(review, '#follow');
    await cdp.click(box.x, box.y);
    await until(() => review.eval(`document.getElementById('follow').dataset.state`), st => st === 'off', 15000, 100);
    const offTop = await review.eval(`document.getElementById('diffs').scrollTop`);
    // Reading position means the same actual code glyph at the same viewport position.
    // Raw scrollTop may legitimately change when new diff geometry appears above that glyph.
    const offGlyph=await review.waitFor(`(() => { const area=document.getElementById('diffs').getBoundingClientRect();for(const f of document.querySelectorAll('.diff-file'))for(const l of f.querySelectorAll('.editor.modified .view-line')){const text=l.textContent.replace(/\u00a0/g,' '),r=l.getBoundingClientRect();if(/^L[0-9]+: original$/.test(text)&&r.top>=area.top+12&&r.bottom<=area.bottom-12)return{file:f.querySelector('.file-path').textContent,text,y:r.top-area.top};}return false;})()`,10000);

    await waitForEditAfter(lastFileActivity(), 'off');
    const offAfter = await review.eval(`({ top: document.getElementById('diffs').scrollTop, state: document.getElementById('follow').dataset.state, checked: (document.getElementById('follow').dataset.state !== 'off'), trace:window.__followToggleTrace })`);
    const heldGlyph=await review.eval(`(() => { const area=document.getElementById('diffs').getBoundingClientRect(),anchor=${JSON.stringify(offGlyph)};for(const f of document.querySelectorAll('.diff-file'))if(f.querySelector('.file-path').textContent===anchor.file)for(const l of f.querySelectorAll('.editor.modified .view-line'))if(l.textContent.replace(/\u00a0/g,' ')===anchor.text)return{file:anchor.file,text:anchor.text,y:l.getBoundingClientRect().top-area.top};return null;})()`);
    check('follow off preserves the actual visible code glyph',!offAfter.checked&&!!heldGlyph&&Math.abs(heldGlyph.y-offGlyph.y)<2,{offTop,...offAfter,beforeGlyph:offGlyph,afterGlyph:heldGlyph});

    // Wait for the run to finish its 8 edits.
    await until(() => s.ctl('state').runs.find(x => x.id === run.id).status, st => !['queued', 'starting', 'running'].includes(st), 120000, 500);
    const done = s.ctl('state').runs.find(x => x.id === run.id);
    check('run completed', done.status === 'completed', { status: done.status, reason: done.exit_reason });
    await s.screenshot('completed');

    // Edit the worktree from the review (a.txt working side) and save.
    const editFile = await s.webviewPoint(review, '#tree .file[data-path="a.txt"]');
    await cdp.click(editFile.x, editFile.y);
    await review.waitFor(`[...document.querySelectorAll('.diff-file')].some(e => e.querySelector('.file-path')?.textContent === 'a.txt' && e.dataset.loadState === 'rendered')`, 20000);
    const lineSel = `[...[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'a.txt').querySelectorAll('.editor.modified .view-lines .view-line')].find(l => /agent.edit/.test(l.textContent))`;
    const linePoint = await review.eval(`(() => { const l = ${lineSel}; l.scrollIntoView({ block: 'center' }); const r = l.getBoundingClientRect(); return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 }; })()`);
    // Convert inner coordinates to page coordinates using the #diffs anchor.
    const diffsPoint = await s.webviewPoint(review, '#diffs');
    const diffsInner = await review.eval(`(() => { const r = document.getElementById('diffs').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + Math.min(r.height / 2, 12) }; })()`);
    const abs = { x: diffsPoint.x - diffsInner.x + linePoint.x, y: diffsPoint.y - diffsInner.y + linePoint.y };
    await cdp.click(abs.x, abs.y);
    await cdp.type('USER EDIT FROM REVIEW ');
    await review.waitFor(`(() => {
      const row = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path')?.textContent === 'a.txt');
      const save = row?.querySelector('.save-file');
      return row?.dataset.editState === 'ready' && save && !save.disabled && !save.hidden && save.getClientRects().length > 0;
    })()`, 15000);
    await s.screenshot('edited-in-review');
    await review.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'a.txt').querySelector('.save-file').id = 'save-a'`);
    const savePoint = await s.webviewPoint(review, '#save-a');
    await cdp.click(savePoint.x, savePoint.y);
    await until(() => fs.readFileSync(path.join(ws.path, 'a.txt'), 'utf8').includes('USER EDIT FROM REVIEW'), Boolean, 20000);
    const worktreeA = fs.readFileSync(path.join(ws.path, 'a.txt'), 'utf8');
    check('review edit saved to the selected worktree', worktreeA.includes('USER EDIT FROM REVIEW'), worktreeA.split('\n').find(l => l.includes('USER EDIT')));
    check('source checkout untouched', JSON.stringify(snapshotTree(repo)) === JSON.stringify(before), { status: snapshotTree(repo).status });

    // Follow-up and interrupt from this exact native Agent's optional Chat tab.
    // The "Created OpenCode mock" toast can still sit over the composer's Send button (the slower
    // standalone host); a click there closes nothing and sends nothing. Clear it the owner's way first.
    await cdp.command('Notifications: Clear All Notifications');
    await cdp.waitFor(`![...document.querySelectorAll('.notification-toast')].some(t => t.checkVisibility())`, 5000, 'notification toasts cleared');
    const followupChat = await s.agentView(run.id, { view: 'chat' });
    const prompt = await s.webviewPoint(followupChat, '#prompt');
    await cdp.click(prompt.x, prompt.y);
    await cdp.type('slow please');
    await followupChat.waitFor(`document.getElementById('prompt').value==='slow please' && !document.getElementById('send').disabled`, 10000);
    const send = await s.webviewPoint(followupChat, '#send');
    await cdp.waitFor(`!document.elementFromPoint(${send.x}, ${send.y})?.closest('.notifications-toasts, .notification-toast, .notifications-center')`, 5000, 'Send not covered by a notification');
    await cdp.click(send.x, send.y);
    await until(() => s.ctl('state').runs.find(x => x.id === run.id).status, st => st === 'running', 30000, 300);
    await followupChat.waitFor(`!document.getElementById('interrupt').disabled`, 10000);
    await s.screenshot('follow-up-running');
    const stop = await s.webviewPoint(followupChat, '#interrupt');
    await cdp.click(stop.x, stop.y);
    await until(() => s.ctl('state').runs.find(x => x.id === run.id).status, st => st === 'interrupted', 30000, 300);
    const interrupted = s.ctl('state').runs.find(x => x.id === run.id);
    check('interrupt from UI', interrupted.status === 'interrupted', { status: interrupted.status, reason: interrupted.exit_reason });
    const turns = s.ctl('run.turns', { run_id: run.id });
    check('follow-up created a new turn with its own snapshot', turns.length === 2 && turns[0].snapshot_id !== turns[1].snapshot_id, turns.map(t => ({ n: t.n, status: t.status, snapshot: t.snapshot_id })));
    await delay(1000);
    await s.screenshot('interrupted');
    result.run = run.id; result.workspace = ws.path;

    // Native child selected in the tree: controls are disabled with an explanation.
    const deleg = s.ctl('task.create', { repo, harness: 'opencode', profile_id: profile.id, model: 'mock/mock-coder', prompt: 'please delegate twice', title: 'delegation' });
    // The real OpenCode CLI delegates twice against the mock server: on a loaded machine that takes
    // longer than a fixed 20 s, so wait for the daemon to have both children and the parent done.
    const delegated = await until(() => { const st = s.ctl('state'); return st.runs.filter(r => r.task_id === deleg.task.id).length >= 3; }, Boolean, 120000, 500);
    s.note('delegation finished with its children', delegated);
    // Show the Overseer side bar (clicking its icon while it is already shown would close it).
    await s.openOverseerView();
    // The parent can arrive before its children and stay collapsed. Expand the
    // delegation subtree through the sidebar before looking for the grandchild.
    for (const title of ['delegation', 'child that delegates']) {
      const twistie = await cdp.waitFor(`(() => {
        const row = [...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim().startsWith(${JSON.stringify(title)})).pop();
        if (!row || !row.hasAttribute('aria-expanded')) return null;
        if (row.getAttribute('aria-expanded') === 'true') return { expanded: true };
        const box = row.querySelector('.monaco-tl-twistie')?.getBoundingClientRect();
        return box?.width ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : null;
      })()`, 15000, title + ' expansion');
      if (!twistie.expanded) await cdp.click(twistie.x, twistie.y);
    }
    const childRow = await cdp.waitFor(`(() => { const r = [...document.querySelectorAll('.monaco-list-row')].find(r => r.offsetParent && /grandchild hi/.test(r.textContent)); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 80, y: b.top + b.height / 2, text: r.textContent, level: Number(r.getAttribute('aria-level')) }; })()`, 60000, 'grandchild row');
    // Gate K side bar: repository (1) → task (2) → native child (3) → grandchild (4).
    check('three-level native tree visible in the UI', childRow.level >= 4, { text: childRow.text, level: childRow.level });
    await cdp.click(childRow.x, childRow.y);
    const nestedRuns=s.ctl('state').runs.filter(r=>r.task_id===deleg.task.id);
    const child=nestedRuns.find(r=>r.parent_run_id===deleg.run.id);
    const grandchild=child&&nestedRuns.find(r=>r.parent_run_id===child.id);
    if(!grandchild)throw Error('delegation did not retain the actual grandchild identity');
    // An agent opens in its Chat, a native grandchild too; its Audit is a tab of the same view.
    const opened=await (await s.agentView(grandchild.id)).eval(`({run:document.body.dataset.runId,view:document.body.dataset.view})`);
    const childAudit=await s.agentView(grandchild.id,{view:'audit'});
    const audit=await childAudit.eval(`({run:document.body.dataset.runId,view:document.body.dataset.view})`);
    check('selecting the actual native grandchild opens its own Agent view in Chat, with its own Audit beside it',opened.run===grandchild.id&&opened.view==='chat'&&audit.run===grandchild.id&&audit.view==='audit',{opened,audit});
    const childOut=await s.agentView(grandchild.id,{view:'chat'});
    await childOut.waitFor(`document.body.dataset.workspace === ${JSON.stringify(deleg.workspace.path)}`,10000);
    const ctl = await childOut.eval(`({ stopHidden: document.getElementById('interrupt').hidden, send: document.getElementById('send').disabled, why: document.getElementById('prompt').placeholder, sendWhy: document.getElementById('send').title, worktree: document.body.dataset.workspace || '' })`);
    check('child controls disabled with explanation (stop hidden, reply disabled: steered through the parent; same worktree as the parent)', ctl.stopHidden && ctl.send && /parent/.test(ctl.why) && /parent/.test(ctl.sendWhy) && ctl.worktree.includes(deleg.workspace.path), ctl);
    await s.screenshot('native-child-selected');
    await childOut.eval(`document.querySelector('#view-mode [data-view="follow"]').click()`);
    await childOut.waitFor(`document.body.dataset.view==='follow'`,10000);
    fs.writeFileSync(nativeGate,'release');
    await childOut.waitFor(`document.body.dataset.followPath==='a.txt'&&!!document.querySelector('#follow-view .view-line')`,20000);
    check('native grandchild Follow tracks its own subsequent read',await childOut.eval(`document.body.dataset.runId===${JSON.stringify(grandchild.id)}&&document.body.dataset.followPath==='a.txt'&&document.body.dataset.followSource==='agent'`));
    fs.writeFileSync(nativeGate+'.edit','release');
    await childOut.waitFor(`document.body.dataset.followPath==='b.txt'&&[...document.querySelectorAll('#follow-view .view-line')].some(line=>line.textContent.replaceAll(String.fromCharCode(160),' ').includes('L270: native grandchild edit'))`,20000);
    check('native grandchild Follow tracks its own subsequent edit',fs.readFileSync(path.join(deleg.workspace.path,'b.txt'),'utf8').includes('L270: native grandchild edit'));
    await until(()=>s.ctl('state').runs.find(r=>r.id===deleg.run.id)?.status,st=>st==='completed',30000,250);
    check('native delegation completes after observed grandchild file activity',s.ctl('state').runs.find(r=>r.id===deleg.run.id)?.status==='completed');
    await s.screenshot('native-grandchild-follow');


    // Daemon crash while the UI is open: UI shows disconnected, restarts the daemon and reconnects.
    const hello = s.ctl('hello');
    const tasksBefore = s.ctl('state').tasks.map(t => t.id).sort();
    process.kill(hello.pid, 'SIGKILL');
    const sawDisconnect = await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /disconnected/.test(e.textContent))`, 5000).catch(() => false);
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 20000, 'reconnected');
    const hello2 = s.ctl('hello');
    const tasksAfter = s.ctl('state').tasks.map(t => t.id).sort();
    check('UI survives daemon crash: disconnected state, daemon restarted, same tasks', sawDisconnect && hello2.pid !== hello.pid && JSON.stringify(tasksBefore) === JSON.stringify(tasksAfter), { sawDisconnect, oldPid: hello.pid, newPid: hello2.pid, tasks: tasksAfter.length });
    await s.screenshot('reconnected');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message));
    result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); mock.child.kill(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
