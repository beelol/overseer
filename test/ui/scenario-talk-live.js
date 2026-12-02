// LIVE paid scenario for AC-107 (one tiny Claude Haiku turn on the existing login): Talk to Overseer
// on the real Claude Code harness. One agent is working; the owner asks "What is everyone doing?";
// Overseer's answer names that agent. One attempt, no retries.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay } = require('./harness');
const { overseerRun, judgeAnswer, judgeRun } = require('./talk-live-checks');

(async () => {
  const s = new Session('talk-live');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let worker;
  try {
    const repo = makeRepo(path.join(s.root, 'talk-live-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer', 'overseer.chat.harness': 'claude', 'overseer.chat.model': 'haiku' });
    s.install(latestVsix());
    s.launch(repo, {});
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const status = s.ctl('profile.status', { id: 'system-claude' });
    s.note('claude login', { signedIn: status.signed_in ?? status.status, plan: status.plan });
    worker = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo "migrating the billing tables"; sleep 600'], prompt: '', title: 'Billing migration' });
    await delay(2000);

    await cdp.command('Overseer: Talk to Overseer'); await delay(1500);
    // Talk to Overseer is home (AC-227): the composer talks to Overseer.
    const chat = await s.editorView(`!!document.getElementById('home-conv') && document.querySelector('#target')?.dataset.target === 'overseer'`, 20000);
    if (!(await chat.eval(`document.activeElement?.id === 'task' && document.hasFocus()`))) { const p = await s.webviewPoint(chat, '#task'); await cdp.click(p.x, p.y); }
    const question = 'What is everyone doing? One short sentence per agent.';
    await cdp.type(question); await cdp.key('Enter');
    await chat.waitFor(`/What is everyone doing/.test(document.getElementById('home-conv').textContent)`, 40000);
    // The turn is over when the daemon's conversation holds Overseer's reply or says it cannot answer.
    const settled = session => { const m = session.messages || [], i = m.findIndex(x => x.source === 'owner' && String(x.text || '').includes(question));
      return i >= 0 && m.slice(i + 1).some(x => (x.source === 'overseer' && !x.card) || x.card?.kind === 'cannot_answer'); };
    let session; for (let i = 0; i < 480 && !settled(session = s.ctl('overseer.session')); i++) await delay(250);
    await chat.waitFor(`!!document.querySelector('#home-conv .home-msg.from-overseer, #home-conv .card-cannot_answer')`, 20000).catch(() => {});
    const replies = await chat.eval(`[...document.querySelectorAll('#home-conv .home-msg.from-overseer .home-text')].map(e => e.innerText)`);
    const text = await chat.eval(`document.getElementById('home-conv').innerText`);
    // Overseer's own run is hidden from the agents list (AC-181): find it through its session.
    // Its status can lag the turn's footer by a moment.
    let run; for (let i = 0; i < 40; i++) { run = overseerRun((method, params) => s.ctl(method, params)); if (run?.status === 'completed') break; await delay(250); }
    await s.screenshot('live-answer');
    const finished = judgeRun(run, 'claude');
    check('the live Claude turn finished (haiku, existing login)', settled(session) && finished.ok, { ...finished, id: run?.id, status: run?.status, model: run?.model, profile: run?.profile_id });
    const answer = judgeAnswer({ messages: s.ctl('overseer.session').messages, replies, question, agent: 'Billing migration' });
    check('Overseer\'s answer names the working agent from the shared state', answer.ok, { ...answer, view: text.slice(0, 800) });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    if (worker) try { s.ctl('run.interrupt', { run_id: worker.run.id }); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
