// Overseer's chat keeps its history when it pops out (it once came up empty). Standalone app only, with a REPLAYED Claude
// account (fixtures/fake-harness/recorded-account.js): Overseer's chat has several earlier exchanges,
// then its Pop out button moves it into its own window. That window shows the same messages as
// before, scrolled to the latest, and Send back brings the chat home with them all again.
// OVERSEER_LAYOUT_THEME is "Overseer Dark" (default) or "Overseer Light". Hidden fixture windows only;
// no paid turn, login or network.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`standalone-popout-history-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp;
  // What the chat shows: the rows drawn in its conversation, and whether it is scrolled to the latest.
  const shownExpr = `(() => {
    const list = document.getElementById('home-conv');
    if (!list) return null;
    const vis = e => !e.hidden && e.getClientRects().length > 0;
    return { ids: [...list.querySelectorAll(':scope > [data-id]')].filter(vis).map(e => e.dataset.id),
      atEnd: Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) < 4, overflows: list.scrollHeight > list.clientHeight + 4,
      listShown: !list.hidden && list.getClientRects().length > 0 };
  })()`;
  const covers = (got, want) => !!got && got.listShown && want.every(id => got.ids.includes(id));
  // A screenshot of a popped-out window (its own page), for the owner to see.
  const pageSessions = new Map();
  const auxPages = async () => {
    const { targetInfos } = await cdp.call('Target.getTargets');
    const out = [];
    for (const t of targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url))) {
      if (!pageSessions.has(t.targetId)) {
        const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true });
        await cdp.call('Runtime.enable', {}, sessionId); pageSessions.set(t.targetId, sessionId);
      }
      const session = pageSessions.get(t.targetId);
      const editor = (await cdp.call('Runtime.evaluate', { expression: `!!document.querySelector('.part.editor')`, returnByValue: true }, session).catch(() => null))?.result?.value;
      if (editor) out.push(session);
    }
    return out;
  };
  const shotAux = async (session, name) => {
    try { const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, session); const file = path.join(s.evidence, name + '.png'); fs.writeFileSync(file, Buffer.from(data, 'base64')); s.note('screenshot ' + path.relative(repoRoot, file)); return file; }
    catch (error) { s.note('could not capture ' + name, error.message); }
  };
  // The chat's own window button, once it reads `label` (Pop out in main, Send back when out).
  const windowButton = (frame, label, ms = 30000) => frame.waitFor(`(() => { const b = document.getElementById('ov-window'); return !!b && !b.hidden && b.getClientRects().length > 0 && b.getAttribute('aria-label') === ${JSON.stringify(label)}; })()`, ms).then(() => true, () => false);
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': theme, 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    const fixture = path.join(repoRoot, 'fixtures/fake-harness/recorded-account.js');
    const env = { OVERSEER_CLAUDE_PATH: fixture, OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
      OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    fs.mkdirSync(env.OVERSEER_TEST_SYSTEM_HOME, { recursive: true });
    s.launch(repo, env); cdp = await s.connect();
    if (!s.quiet) throw Error('Native pop-out checks need the hidden isolated launcher');
    const light = /Light/.test(theme);
    const themed = `${light ? '!' : ''}/vs-dark/.test(document.querySelector('.monaco-workbench').className)`;
    if (!await cdp.evalWorkbench(themed)) await s.colorTheme(cdp, theme, themed);
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const roles = async () => (((await nativeLists(s, [owner]))[owner]) || []).map(w => w.role);

    // Overseer's chat on one replayed Claude account; the Mac's own logins (nothing recorded) are off.
    s.ctl('auto.mode.set', { enabled: false });
    s.ctl('settings.set', { values: { enabled: false } });
    const made = s.ctl('account.create', { provider: 'anthropic', name: 'Personal Claude', group_id: 'personal' }).account;
    const dir = path.join(made.home, 'claude');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'recorded-account.json'), JSON.stringify({ recording: 'personal-claude' }));
    for (const id of ['system-claude', 'system-codex']) s.ctl('account.set_enabled', { id, enabled: false });
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    s.ctl('account_group.new_tasks.set', { value: 'start_group' });
    s.ctl('client.preferences.set', { manual: { account: made.id, harness: 'claude', model: '' } });
    const session = () => s.ctl('overseer.session');
    const settled = () => until(session, x => x.run_id && !['queued', 'starting', 'running', 'waiting_for_connection'].includes(x.run_status), 60000, 300);

    // The owner's conversation as it grows in real use: an agent finished while the owner was away, so
    // a visit put the "while you were away" line in the conversation; several exchanges followed it.
    const t = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\\n" > a.txt'], title: 'Portrait Alpha', prompt: '' });
    await until(() => s.ctl('state').runs.find(r => r.id === t.run.id)?.status === 'completed', Boolean, 20000, 100);
    const visit = s.ctl('overseer.visit', { surface: 'vscode' });
    check('a visit put the while-away line in the conversation', visit.message?.card?.kind === 'while_away', visit.message?.card?.kind);
    const asks = ['What is everyone doing?', 'Which agent changed the notes?', 'Anything waiting on me?', 'Summarise the last hour.', 'What should I look at first?', 'Reply OK'];
    for (const text of asks) {
      s.ctl('overseer.send', { text, surface: 'vscode', harness: 'claude' });
      await settled();
    }
    const history = session().messages.map(m => m.id);
    const said = session().messages.filter(m => m.source === 'owner').length;
    check('the conversation has several earlier messages', said === asks.length && history.length >= 2 * asks.length, { owner: said, messages: history.length });
    const inMain = await until(() => home.eval(shownExpr), got => covers(got, history), 20000, 150);
    check('the chat in the main window shows the whole conversation, scrolled to the latest', covers(inMain, history) && inMain.atEnd && inMain.overflows, { want: history.length, got: inMain?.ids.length, atEnd: inMain?.atEnd, overflows: inMain?.overflows });
    await s.screenshot(`main-before-pop-out-${short}`);

    // Pop out: the chat's own button.
    check('the chat has its Pop out button', await windowButton(home, 'Pop out'));
    await home.eval(`document.getElementById('ov-window').click()`);
    const out = await until(roles, r => !!r && r.includes('overseer'), 30000, 150);
    check('the chat moved into its own window', !!out && out.includes('overseer'), out);
    const popped = await s.editorView(`document.body.dataset.gridOnly === '' && document.getElementById('ov-window')?.getAttribute('aria-label') === 'Send back'`, 30000);
    // The window draws what the daemon holds; wait for its conversation (or give up and report it).
    const inPopped = await until(() => popped.eval(shownExpr), got => covers(got, history) && got.atEnd, 15000, 150);
    check('the popped-out chat shows the same messages as before', covers(inPopped, history), { want: history, got: inPopped?.ids });
    const aux = await until(auxPages, w => w.length === 1, 15000, 200);
    if (aux?.length === 1) {
      await popped.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
      await shotAux(aux[0], `popped-out-chat-${short}`);
    }
    // Read again once the window has been drawn and pictured: nothing scrolled it away since.
    const poppedLater = await popped.eval(shownExpr);
    check('the popped-out chat is scrolled to the latest message', !!inPopped && inPopped.atEnd && poppedLater?.atEnd, { atEnd: inPopped?.atEnd, later: poppedLater?.atEnd, overflows: inPopped?.overflows });

    // Send back: the chat returns home with its whole history again.
    await popped.eval(`document.getElementById('ov-window').click()`);
    const back = await until(roles, r => !!r && !r.includes('overseer'), 30000, 150);
    check('Send back returned the chat to the main window', !!back && !back.includes('overseer'), back);
    const homeAgain = await s.editorView(`document.body.dataset.gridOnly === '' && document.getElementById('ov-window')?.getAttribute('aria-label') === 'Pop out'`, 30000);
    const inMainAgain = await until(() => homeAgain.eval(shownExpr), got => covers(got, history) && got.atEnd, 15000, 150);
    await homeAgain.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await s.screenshot(`main-after-send-back-${short}`);
    const mainLater = await homeAgain.eval(shownExpr);
    check('after Send back the chat shows the same messages, scrolled to the latest', covers(inMainAgain, history) && inMainAgain.atEnd && mainLater?.atEnd, { want: history, got: inMainAgain?.ids, atEnd: inMainAgain?.atEnd, later: mainLater?.atEnd });
    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { for (const r of s.ctl('run.active', {}, { wait: false })) s.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {}
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
