// AC-49, current native Agent + independent persistent Overseer (generic fixtures, no paid turns).
// Preserve comparison, paused Follow, selected file and physical reading positions, the actor's
// optional Chat draft/scroll, two side run panels, sidebar selection/expansion and a live run across
// reload and quit/relaunch. A removed worktree must explain itself while its run-panel history stays.
// Diffs is left active before reload; inspecting its restored optional Follow leaves Follow active
// before restart, so both persisted native work views are exercised without resetting their state.
// EXCLUSIVE: quits and relaunches the app and reopens the Overseer side bar by clicking its activity icon; beside other scenarios the side bar did not return within 20 s, alone it passes.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('restore');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let r2;
  try {
    const repoA = makeRepo(path.join(s.root, 'repoA'), { dirty: false });
    const repoB = makeRepo(path.join(s.root, 'repoB'), { dirty: false });
    const env = { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' };
    s.settings({ 'window.menuStyle': 'custom', 'overseer.sideBar.openOnStartup': true, 'overseer.agent.openIn': 'audit' });
    s.install(latestVsix());
    s.launch(repoA, env);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const sh = script => ({ harness: 'generic', program: '/bin/sh', args: ['-c', script], prompt: '' });
    const t1 = s.ctl('task.create', { repo: repoA, title: 'R1 long review', ...sh(`i=0; while [ $i -lt 200 ]; do echo "log line $i"; i=$((i+1)); done
awk 'NR%10==0{print "L" NR ": edited by R1"; next}{print}' a.txt > a.tmp && mv a.tmp a.txt
awk 'NR%15==0{print "L" NR ": edited by R1"; next}{print}' b.txt > b.tmp && mv b.tmp b.txt
echo done`) });
    const t3 = s.ctl('task.create', { repo: repoA, title: 'R3 removed later', ...sh('echo changed > c.txt; echo done') });
    const t2 = s.ctl('task.create', { repo: repoB, title: 'R2 other repo', ...sh('i=0; while [ $i -lt 150 ]; do echo tick $i >> progress.txt; echo tick $i; sleep 2; i=$((i+1)); done') });
    r2 = t2.run.id;
    const runState = id => s.ctl('state').runs.find(r => r.id === id);
    for (const t of [t1, t3]) for (let i = 0; i < 60 && runState(t.run.id).status !== 'completed'; i++) await delay(500);
    if ([t1, t3].some(t => runState(t.run.id).status !== 'completed')) throw Error('completed restore fixtures did not settle successfully');
    s.note('runs', { r1: t1.run.id, r2: t2.run.id, r3: t3.run.id, ws1: t1.workspace.path, ws2: t2.workspace.path, ws3: t3.workspace.path });

    // No tab strip in the standalone app (STANDALONE-AC-03): editors come from, and are brought forward
    // through, the host probe.
    const tabs = async () => (await s.hostProbe.tabs()).map(t => t.label);
    const clickTab = async pattern => {
      if (!await until(() => s.hostProbe.reveal(pattern.source), Boolean, 15000, 300)) throw Error('Timed out waiting for tab ' + pattern);
      await delay(1200);
    };
    const reviewFrame = runId => s.agentView(runId);
    const sideChat = runId => cdp.webview(`document.body.dataset.runId === ${JSON.stringify(runId)} && !document.getElementById('view-mode') && !!document.getElementById('conv')`, 30000);
    const tab = async (frame, view) => {
      const point = await s.webviewPoint(frame, `#view-mode [data-view="${view}"]`);
      await cdp.click(point.x, point.y);
      await frame.waitFor(`document.body.dataset.view === ${JSON.stringify(view)}`, 10000);
    };
    const diffPosition = frame => frame.eval(`(() => {
      const box = document.getElementById('diffs').getBoundingClientRect();
      const line = [...document.querySelectorAll('#diffs .editor.modified .view-line')].find(e => {
        const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= box.top && r.bottom <= box.bottom && e.textContent.trim();
      });
      const r = line?.getBoundingClientRect();
      return { top: Math.round(document.getElementById('diffs').scrollTop), file: document.querySelector('#tree .file.active')?.dataset.path,
        glyph: line ? { path: line.closest('.diff-file')?.querySelector('.file-path')?.textContent, text: line.textContent, y: Math.round(r.top - box.top) } : null };
    })()`);
    const followPosition = frame => frame.eval(String.raw`(() => {
      const box = document.getElementById('follow-editor').getBoundingClientRect();
      const lines = [...document.querySelectorAll('#follow-editor .view-line')].filter(e => {
        const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= box.top && r.bottom <= box.bottom;
      });
      const line = lines.find(e => /^L[0-9]+:/.test(e.textContent.replaceAll(String.fromCharCode(160), ' ')));
      const r = line?.getBoundingClientRect();
      return { path: document.body.dataset.followPath, state: document.body.dataset.followState,
        paused: /paused/i.test(document.getElementById('follow-why').textContent), resume: !document.getElementById('follow-again').hidden,
        glyph: line ? { text: line.textContent, y: Math.round(r.top - box.top), number: Number(line.textContent.replaceAll(String.fromCharCode(160), ' ').match(/^L([0-9]+):/)[1]) } : null };
    })()`);
    const sameGlyph = (before, after) => !!before && !!after && before.text === after.text && before.path === after.path && Math.abs(before.y - after.y) <= 5;
    const rowOf = label => cdp.evalWorkbench(`(() => { const r = [...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === ${JSON.stringify(label)}).pop(); return r ? { selected: r.classList.contains('selected'), expanded: r.getAttribute('aria-expanded') } : null; })()`);
    // A run panel beside the rest, as Show Output opens it (the removed worktree's inspector has that
    // button). Open to the Side opens the Agent chat window instead (scenario-open-to-side-way-back).
    const openRunPanel = async runId => { await s.hostProbe.command('overseer.showOutput', [runId]); await delay(2000); };

    await cdp.command('Overseer: Open Overseer View');
    const primary = await s.editorView(`window.__overseer?.mode() === 'composer'`);
    await primary.eval(`const p = document.getElementById('task'); p.value = 'Keep independent restore draft'; p.dispatchEvent(new Event('input', { bubbles: true }));`);
    await s.selectAgent('R1 long review', { settle: 2500, runId:t1.run.id });
    let review1 = await reviewFrame(t1.run.id);
    // Selecting a managed agent opens its Agent view on Chat,
    // whatever overseer.agent.openIn says; the independent primary keeps its composer.
    const opened = { view: await review1.eval(`document.body.dataset.view`), primary: await primary.eval(`window.__overseer.mode()`) };
    check('managed R1 opens its Agent view on Chat beside the independent primary', opened.view === 'chat' && opened.primary === 'composer', opened);
    await tab(review1, 'diffs');
    for (let attempt = 0; attempt < 3; attempt++) {
      const base = await s.webviewPoint(review1, '#base');
      await cdp.click(base.x, base.y);
      await cdp.waitQuickTitle('Compare the working tree with');
      await cdp.focusWorkbench();
      await cdp.evalWorkbench(`document.querySelector('.quick-input-widget input').focus()`);
      await cdp.type('task start');
      await delay(500); await cdp.key('Enter');
      if (await review1.waitFor(`document.getElementById('compare').dataset.label === 'Since task start'`, 8000).catch(() => false)) break;
      await cdp.key('Escape');
    }
    await review1.waitFor(`document.getElementById('compare').dataset.label === 'Since task start' && document.querySelectorAll('.diff-file').length === 2`, 20000);
    await review1.waitFor(`(() => {
      const follow = document.getElementById('follow');
      return document.body.dataset.view === 'diffs' && follow?.getClientRects().length > 0 && !follow.disabled;
    })()`, 10000);
    await review1.eval(`(() => {
      const follow = document.getElementById('follow');
      if (follow.dataset.state !== 'following') follow.click();
    })()`);
    await review1.waitFor(`document.getElementById('follow').dataset.state === 'following'`, 10000);
    await review1.waitFor(`document.getElementById('diffs').scrollHeight > document.getElementById('diffs').clientHeight + 1500`, 20000);
    const selectedFile = await s.webviewPoint(review1, '#tree .file[data-path="b.txt"]'); await cdp.click(selectedFile.x, selectedFile.y);
    await review1.eval(`const d = document.getElementById('diffs'); d.scrollTop += 500; d.dispatchEvent(new Event('scroll'));`);
    await delay(1500);
    const before = { diff: await diffPosition(review1), comparison: await review1.eval(`document.getElementById('compare').dataset.label`) };
    check('nonzero Diffs position includes the selected file and an actual visible code line', before.diff.top > 0 && before.diff.file === 'b.txt' && before.diff.glyph?.path === 'b.txt', before.diff);

    await tab(review1, 'follow');
    await review1.waitFor(`document.body.dataset.followState === 'shown' && !!document.querySelector('#tree .file[data-path="b.txt"]')`, 15000);
    const pick = await s.webviewPoint(review1, '#tree .file[data-path="b.txt"]'); await cdp.click(pick.x, pick.y);
    await review1.waitFor(`document.body.dataset.followPath === 'b.txt' && document.body.dataset.followState === 'shown'`, 15000);
    const thumb = await s.webviewPoint(review1, '#follow-editor .scrollbar.vertical .slider');
    await cdp.drag(thumb, { x: thumb.x, y: thumb.y + 200 }); await delay(600);
    before.follow = await followPosition(review1);
    check('nonzero Follow file position has an actual visible code line', before.follow.path === 'b.txt' && before.follow.glyph?.number > 10 && before.follow.glyph.number <= 300, before.follow);

    await tab(review1, 'chat');
    await review1.waitFor(`document.querySelector('#agent-chat-view #scroll').scrollHeight > document.querySelector('#agent-chat-view #scroll').clientHeight + 600`, 20000);
    await review1.waitFor(`!document.querySelector('#agent-chat-view #prompt').disabled`, 10000);
    const prompt = await s.webviewPoint(review1, '#agent-chat-view #prompt'); await cdp.click(prompt.x, prompt.y); await cdp.type('unsent follow-up draft');
    await review1.eval(`const sc = document.querySelector('#agent-chat-view #scroll'); sc.scrollTop = 400; sc.dispatchEvent(new Event('scroll'));`);
    await delay(800);
    before.chatY = await review1.eval(`document.querySelector('#agent-chat-view #scroll').scrollTop`);
    check('the actor own optional Chat has a nonzero reading position', before.chatY > 0, before.chatY);
    // R2 and R3: their run panels opened beside.
    await openRunPanel(t2.run.id);
    await openRunPanel(t3.run.id);
    // The side bar: collapse repoB.
    await s.clickAgentRow('repoB', { twisty: true });
    before.repoB = await rowOf('repoB');
    check('repository expansion state is demonstrably collapsed before reload', before.repoB?.expanded === 'false', before.repoB);
    check('R2 is demonstrably running before reload', runState(t2.run.id).status === 'running', runState(t2.run.id).status);
    await s.selectAgent('R1 long review', { settle: 2000, runId:t1.run.id });
    review1 = await reviewFrame(t1.run.id); await tab(review1, 'diffs');
    await delay(800);
    const retainedDiff = await diffPosition(review1);
    check('view changes and side panels preserve the prepared Diffs reading position', Math.abs(retainedDiff.top - before.diff.top) <= 80 && sameGlyph(before.diff.glyph, retainedDiff.glyph), { before: before.diff, after: retainedDiff });
    before.tabs = await tabs();
    let expectedMode = 'diffs';
    s.note('before', before);
    await s.screenshot('before-reload');

    const verify = async (label, cdpNow) => {
      cdp = cdpNow; s.cdp = cdpNow;
      await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status after ' + label);
      const expectedTabs = [/^Agent: R1 long review/, /^R2 other repo/, /^R3 removed later/];
      const allPanels = labels => expectedTabs.every(re => labels.some(t => re.test(t)));
      const hasOverseer = labels => labels.some(t => /^Overseer\b/.test(t));
      const now = await until(tabs, labels => allPanels(labels) && hasOverseer(labels), 15000, 100);
      check(`${label}: the native Agent and the two side run panels reopened`, allPanels(now), now);
      await s.openOverseerView();
      const { r1, rb } = await until(async () => ({ r1: await rowOf('R1 long review'), rb: await rowOf('repoB') }),
        rows => rows.r1?.selected && rows.rb?.expanded === 'false', 10000, 100);
      check(`${label}: the selected agent and the collapsed repository restored in the side bar`, r1?.selected && rb?.expanded === 'false', { r1, repoB: rb });
      await clickTab(/^Agent: R1 long review/);
      const rv = await reviewFrame(t1.run.id);
      check(`${label}: the exact actor and last native work view restored`, await rv.eval(`document.body.dataset.runId === ${JSON.stringify(t1.run.id)} && document.body.dataset.view === ${JSON.stringify(expectedMode)}`));
      // Check the restored mode before using any view controls. Follow was left
      // active by the preceding verification only for the quit/relaunch case.
      if (expectedMode === 'follow') {
        await rv.waitFor(`document.body.dataset.followPath === 'b.txt' && document.body.dataset.followState === 'shown'`, 15000);
        const restored = await followPosition(rv);
        check(`${label}: native Follow returns paused with its actual saved file and visible line`, restored.paused && restored.resume && restored.path === before.follow.path && sameGlyph(before.follow.glyph, restored.glyph), restored);
      }
      await tab(rv, 'diffs');
      await rv.waitFor(`document.getElementById('compare').dataset.label === 'Since task start'`, 20000);
      // The comparison label and selected file can appear before Monaco paints
      // the restored anchor. Observe the saved reading position without scrolling.
      const restoredPosition = position => position?.file === before.diff.file &&
        Math.abs(position.top - before.diff.top) <= 80 && sameGlyph(before.diff.glyph, position.glyph);
      const position = await until(() => diffPosition(rv), restoredPosition, 10000);
      const state = await rv.eval(`({ comparison: document.getElementById('compare').dataset.label, follow: document.getElementById('follow').dataset.state })`);
      check(`${label}: review comparison restored`, state.comparison === before.comparison, state.comparison);
      check(`${label}: selected file and Diffs scroll/physical reading line restored`, restoredPosition(position), { before: before.diff, after: position });
      check(`${label}: Follow restored paused, not auto-resumed`, state.follow === 'paused', state.follow);
      await tab(rv, 'chat');
      await rv.waitFor(`document.querySelector('#agent-chat-view #scroll').scrollHeight > document.querySelector('#agent-chat-view #scroll').clientHeight + 600`, 20000); await delay(1200);
      const o = await rv.eval(`({ y: document.querySelector('#agent-chat-view #scroll').scrollTop, draft: document.querySelector('#agent-chat-view #prompt').value })`);
      check(`${label}: actor own Chat scroll position and unsent draft restored`, Math.abs(o.y - before.chatY) <= 60 && o.draft === 'unsent follow-up draft', { before: before.chatY, after: o });
      await clickTab(/^Overseer\b/);
      const currentPrimary = await s.editorView(`window.__overseer?.mode() === 'composer'`);
      check(`${label}: primary conversation draft remains independent`, await currentPrimary.eval(`document.getElementById('task').value === 'Keep independent restore draft'`));
      // First reload restored Diffs. Its saved optional Follow file must also
      // survive; leave it visible for the subsequent genuine process restart.
      if (expectedMode !== 'follow') {
        await tab(rv, 'follow');
        await rv.waitFor(`document.body.dataset.followPath === 'b.txt' && document.body.dataset.followState === 'shown'`, 15000); await delay(600);
        const restored = await followPosition(rv);
        check(`${label}: optional Follow file and physical reading line restored`, restored.path === before.follow.path && sameGlyph(before.follow.glyph, restored.glyph), { before: before.follow, after: restored });
        expectedMode = 'follow';
      }
      await clickTab(/^R2 other repo/);
      const side2 = await sideChat(t2.run.id).then(f => f.waitFor(`document.getElementById('conv').checkVisibility() && document.querySelectorAll('#conv .msg').length > 0`, 15000).then(() => true), () => false);
      check(`${label}: a side run panel in another repository restored with visible history`, side2);
      check(`${label}: active run kept running`, runState(t2.run.id).status === 'running', runState(t2.run.id).status);
      const restoredTabs = await tabs();
      check(`${label}: one Overseer view (no second copy)`, restoredTabs.filter(t => /^Overseer\b/.test(t)).length === 1, restoredTabs);
      await s.screenshot(label);
    };

    // 1) Window reload.
    await verify('after-reload', await s.reload());

    // 2) Remove R3's worktree, then restart VS Code (Cmd+Q and relaunch with the same profile).
    s.ctl('workspace.cleanup', { workspace_id: t3.workspace.id, discard_dirty: true });
    check('R3 worktree removed before restart', !fs.existsSync(t3.workspace.path), t3.workspace.path);
    await s.quit();
    s.launch(repoA, env);
    await verify('after-restart', await s.connect());
    // R3's chat still shows its history; its review is explained instead of failing.
    await clickTab(/^R3 removed later/);
    const side3 = await sideChat(t3.run.id).then(f => f.eval(`document.getElementById('conv').checkVisibility() && [...document.querySelectorAll('#conv .msg')].some(e => /done/.test(e.textContent))`), () => false);
    // A removed worktree has a real branded unavailable inspector, not a fake diff renderer.
    await s.selectAgent('R3 removed later', { settle: 0, runId:t3.run.id });
    const unavailable=await cdp.webview(`document.body.dataset.overseerInspectionUnavailable==='1'&&document.body.dataset.runId===${JSON.stringify(t3.run.id)}`,15000);
    await unavailable.waitFor(`document.body.textContent.includes('was removed')&&!!document.querySelector('[data-command="overseer.showOutput"]')`,10000);
    const text=await unavailable.eval('document.body.textContent');
    await s.screenshot('removed-explained');
    check('removed worktree is explained instead of failing (its chat keeps its history)', side3 && /was removed/.test(text || '') && (text || '').includes(t3.workspace.path) && /branch overseer\//.test(text || ''), { side3, text });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { if (r2) s.ctl('run.interrupt', { run_id: r2 }); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
