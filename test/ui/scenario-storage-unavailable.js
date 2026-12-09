// Overseer's database busy past its wait: the screen shows a plain state, never SQLite's words. In the
// standalone app, another connection holds the write lock of the isolated daemon's database while the
// owner stops an agent, so the daemon's write waits its 5 s and SQLite gives up. The agent's chat
// says it on a card in plain words ("Overseer could not read or save its own data just now. Try again
// in a moment."); for an agent whose chat is not on screen the window's own line says it, naming the
// agent. No VS Code toast, and never "database is locked": the raw text is only in the daemon's log.
// Kept in Overseer Dark and Overseer Light.
// STORAGE_UNAVAILABLE_BEFORE=1 records the same steps on a build without the fix (the before pictures).
const fs = require('fs'), path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { Session, makeRepo, latestVsix, until } = require('./harness');
(async () => {
  const s = new Session('storage-unavailable'), result = { checks: [], toasts: {} };
  const before = process.env.STORAGE_UNAVAILABLE_BEFORE === '1';
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const TOASTS = `[...document.querySelectorAll('.notifications-toasts .notification-toast')].filter(t => t.getClientRects().length).map(t => t.innerText.trim())`;
  const PLAIN = /Overseer could not read or save its own data just now\. Try again in a moment\./;
  let run, other, holder;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect(); await s.openOverseerView();
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;
    const themes = [['Overseer Dark', `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`],
      ['Overseer Light', `/\\bvs\\b/.test(document.querySelector('.monaco-workbench').className) && !/vs-dark|hc-/.test(document.querySelector('.monaco-workbench').className)`]];
    for (const [theme, drawn] of themes) {
      await s.colorTheme(cdp, theme, drawn);
      run = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'current', program: '/bin/sh', args: ['-c', 'echo working; sleep 600'], prompt: '', title: `Busy database ${theme}` }).run;
      check(`${theme}: the agent runs`, await until(() => status(run.id), v => v === 'running', 30000) === 'running', status(run.id));
      // A second agent, whose chat stays off screen; the first one's chat is opened.
      other = before ? undefined : s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'echo working; sleep 600'], prompt: '', title: `Off screen ${theme}` }).run;
      if (other) await until(() => status(other.id), v => v === 'running', 30000);
      if (!before) await s.selectRun(run.id);
      const chat = before ? undefined : await s.agentView(run.id, { view: 'chat' });
      await cdp.run('notifications.clearAll').catch(() => {});
      // Another connection holds the write lock past the daemon's 5 s wait.
      holder = new DatabaseSync(path.join(s.home, 'overseer.sqlite'));
      holder.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE;');
      await cdp.run('overseer.interrupt', [run.id]).catch(error => s.note('interrupt command', error.message));
      if (before) {
        const toasts = await until(() => cdp.evalWorkbench(TOASTS), list => list?.some(t => /^Overseer: /.test(t)), 30000);
        result.toasts[theme] = toasts;
        await s.screenshot(`before-${theme.toLowerCase().replace(/ /g, '-')}`);
        holder.exec('ROLLBACK'); holder.close(); holder = undefined;
        const shown = (toasts || []).find(t => /^Overseer: /.test(t)) || '';
        check(`${theme}: before the fix the toast shows SQLite's words`, /locked|busy/i.test(shown), shown);
      } else {
        const card = await until(() => chat.eval(`[...document.querySelectorAll('.notice-card[data-notice-kind="problem"]')].map(c => c.textContent).pop() || null`), Boolean, 30000);
        await cdp.run('overseer.interrupt', [other.id]).catch(error => s.note('interrupt command', error.message));
        const line = await s.windowLine(`/Off screen ${theme}/`, 30000);
        const toasts = await cdp.evalWorkbench(TOASTS);
        result.toasts[theme] = toasts;
        await s.screenshot(`after-${theme.toLowerCase().replace(/ /g, '-')}`);
        holder.exec('ROLLBACK'); holder.close(); holder = undefined;
        check(`${theme}: the agent's chat says it on a card, in plain words`, PLAIN.test(card || ''), card);
        check(`${theme}: for an agent whose chat is off screen the window's line says it, naming the agent`, PLAIN.test(line || '') && (line || '').includes(`“Off screen ${theme}”`), line);
        check(`${theme}: no VS Code toast`, (toasts || []).length === 0, toasts);
        check(`${theme}: no SQLite words and no bare "Unavailable" on screen`, !/database is locked|database is busy|sqlite|Unavailable$/im.test([card, line, ...(toasts || [])].join('\n')), { card, line, toasts });
      }
      // The agent is still there and stops once the database is free.
      s.ctl('run.interrupt', { run_id: run.id });
      check(`${theme}: the agent stops once the database is free`, await until(() => status(run.id), v => v && v !== 'running', 30000) !== 'running', status(run.id));
      if (other) { s.ctl('run.interrupt', { run_id: other.id }); await until(() => status(other.id), v => v && v !== 'running', 30000); }
      run = undefined; other = undefined;
    }
    if (!before) {
      const log = fs.readFileSync(path.join(s.home, 'overseerd.log'), 'utf8').split('\n').filter(l => l.includes('storage unavailable'));
      check('the raw text is kept in the daemon log', log.length > 0, log.slice(-2));
    }
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { holder?.exec('ROLLBACK'); holder?.close(); } catch {}
    try { if (run) s.ctl('run.interrupt', { run_id: run.id }); } catch {}
    try { if (other) s.ctl('run.interrupt', { run_id: other.id }); } catch {}
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit(); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
