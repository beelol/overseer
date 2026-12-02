// Completed turns remain in Audit after the daemon's bounded event retention.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay } = require('./harness');
(async () => {
  const s = new Session('audit-retention'), result = { checks: [] };
  const check = (name, ok) => { result.checks.push({ name, ok: !!ok }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`); };
  try {
    const repo = makeRepo(path.join(s.root, 'retained-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix()); s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'connected');
    await cdp.command('Overseer: Talk to Overseer');
    const home = await s.editorView(`!!document.querySelector('#home-conv')`);
    await home.waitFor(`window.__overseer.mode() === 'composer'`, 15000);
    const made = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/echo', args: ['retention fixture'], prompt: 'Earlier inspection', title: 'Retained turns' });
    const completed = async () => {
      for (let i = 0; i < 100; i++) { if (s.ctl('state').runs.find(r => r.id === made.run.id)?.status === 'completed') return; await delay(50); }
      throw new Error('fixture did not complete');
    };
    await completed(); s.ctl('run.follow_up', { run_id: made.run.id, prompt: 'Second inspection' }); await completed();
    // Manipulate this isolated fixture DB only: retain durable turns and model the real prune marker.
    cp.execFileSync('python3', ['-c', `import sqlite3,sys,json,time
with sqlite3.connect(sys.argv[1]) as db:
 db.execute('DELETE FROM events WHERE run_id=?',(sys.argv[2],))
 db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(?,NULL,?,'retention','daemon','exact',?)",(int(time.time()*1000),sys.argv[2],json.dumps({'events_truncated_through_seq':1})))`, path.join(s.home, 'overseer.sqlite'), made.run.id]);
    await s.selectAgent('Retained turns', { settle: 500 });
    const probe = `document.body.dataset.runId === ${JSON.stringify(made.run.id)} && !!document.getElementById('audit-view')`;
    let review = await cdp.webview(probe, 15000);
    await review.waitFor(`document.querySelectorAll('#audit-list li[data-kind="turn"][data-state="completed"]').length === 2`, 15000);
    check('both durable turn headers survive before the work page first opens', await review.eval(`[...document.querySelectorAll('#audit-list li[data-kind="turn"] .audit-summary')].map(e=>e.textContent.split(':')[0]).join(',') /* one-line Audit rows: "Turn 1: …" */ === 'Turn 1,Turn 2'`));
    check('unavailable action details are disclosed rather than invented', await review.eval(`!document.getElementById('audit-retention').hidden && document.querySelectorAll('#audit-list li[data-kind="action"]').length === 0`));
    await review.eval(`document.getElementById('refresh').click()`); await delay(500);
    check('history refresh keeps exactly two headers', await review.eval(`document.querySelectorAll('#audit-list li[data-kind="turn"]').length === 2`));
    s.ctl('run.follow_up', { run_id: made.run.id, prompt: 'Current inspection' });
    await review.waitFor(`document.querySelectorAll('#audit-list li[data-kind="turn"][data-state="completed"]').length === 3`, 15000);
    check('new live turn joins the two older durable turns without duplication', await review.eval(`document.querySelectorAll('#audit-list li[data-kind="turn"]').length === 3`) && await home.eval(`window.__overseer.mode()`) === 'composer');
    await s.screenshot('retained-turns');
  } catch (error) { result.error = error.message; s.note('ERROR ' + (error.stack || error.message)); }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit(); s.stopDaemon();
    const failed = result.error || !result.checks.length || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
