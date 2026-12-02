// Packaged-UI gallery for the Gate M design review (AC-108), fixture runs only: every Gate M view in
// the three Overseer themes (Overseer Dark, Overseer Light and Overseer). Native Audit, optional Chat and Diffs,
// the review in Follow (All files with a folder open, a file picked there shown in the middle,
// AC-264), the grid tracking an agent, the
// composer, Talk to Overseer, Jump to. Screenshots only; the checks
// are that each view was reached in each theme.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot, git, until } = require('./harness');

const THEMES = ['Overseer Dark', 'Overseer Light', 'Overseer'];
const slug = t => t.toLowerCase().replace(/\s+/g, '-');

(async () => {
  const s = new Session('gallery');
  const result = { checks: [], reached: {} };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode');
  const cli = fx('account-cli.js');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true }); fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  try {
    const web = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    fs.mkdirSync(path.join(web, 'src/auth'), { recursive: true });
    fs.writeFileSync(path.join(web, 'src/auth/session.ts'), 'export function currentSession() {\n  return readCookie("session");\n}\n');
    git(web, 'add', '.'); git(web, 'commit', '-q', '-m', 'auth');
    const api = makeRepo(path.join(s.root, 'api-server'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': THEMES[0] });
    s.install(latestVsix());
    s.launch(web, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME,CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 300) { if (re.test(state(id)?.status || '')) return; await delay(300); } };
    const claude = async (repo, mode, title, prompt, re) => { fs.writeFileSync(modeFile, mode); const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title, prompt }); await waitStatus(t.run.id, re); return t; };
    const showcase = await claude(web, 'showcase', 'Refresh sessions once', 'Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.', /completed|failed/);
    await claude(web, 'showcase-permission', 'Add a changelog entry', 'Add a changelog entry for the session refresh change.', /waiting_for_user/);
    await claude(api, 'nested', 'Split the payment service', 'Split the payment service into modules; delegate the refactor to a sub-agent.', /completed|failed/);
    const watch=s.ctl('task.create', { repo: api, harness: 'generic', program: '/bin/sh', args: ['-c', 'for i in $(seq 1 600); do echo "build step $i"; sleep 2; done'], prompt: '', title: 'Watch the build' });
    fs.writeFileSync(modeFile, 'overseer');
    const setTheme = theme => { const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); };
    const reached = (view, theme, ok) => { (result.reached[view] ||= {})[theme] = !!ok; };

    // Talk to Overseer: one question, answered by the fixture (home keeps it for every theme, AC-227).
    await cdp.command('Overseer: Talk to Overseer');
    const talk = await s.editorView(`!!document.getElementById('home-conv')`, 20000);
    await talk.eval(`(() => { window.overseerApi.postMessage({ type: 'overseerSend', text: 'What is everyone doing?' }); return true; })()`);
    await talk.waitFor(`/Here is what everyone is doing/.test(document.getElementById('home-conv').textContent)`, 40000);

    for (const theme of THEMES) {
      setTheme(theme);
      const themeReady = `document.body.dataset.vscodeThemeName === ${JSON.stringify(theme)}`;
      const t = slug(theme);
      // Independent Agent tabs, then Follow with All files and a picked file.
      await s.selectAgent('Refresh sessions once', { settle: 0 });
      let review=await s.agentView(showcase.run.id,{view:'audit'});
      await review.waitFor(themeReady);
      await s.screenshot(`agent-audit-${t}`);reached('Agent Audit',theme,await review.eval(`document.body.dataset.runId===${JSON.stringify(showcase.run.id)}&&document.body.dataset.view==='audit'`));
      review=await s.agentView(showcase.run.id,{view:'chat'});
      await review.waitFor(`!!document.querySelector('#agent-chat-view .msg.agent')`,15000);
      await s.screenshot(`agent-chat-${t}`);reached('Agent optional Chat',theme,await review.eval(`document.body.dataset.view==='chat'`));
      review=await s.agentView(showcase.run.id,{view:'diffs'});
      await review.waitFor(`document.querySelectorAll('.diff-file .editor.modified .view-line').length>0`,15000);
      await s.screenshot(`agent-diffs-${t}`);reached('Agent Diffs',theme,true);
      review=await s.agentView(showcase.run.id,{view:'follow'});
      await review.waitFor(`[...document.querySelectorAll('#tree details.folder > summary')].some(s=>s.textContent==='src')`,15000);
      for (const name of ['src', 'auth']) {
        const folder = `[...document.querySelectorAll('#tree details.folder > summary')].find(s => s.textContent === ${JSON.stringify(name)})`;
        await review.waitFor(`!!(${folder})?.getClientRects().length`, 15000);
        await review.eval(`(() => { const summary = ${folder}; if (!summary.parentElement.open) summary.click(); })()`);
      }
      await review.waitFor(`!!document.querySelector('#tree .file[data-path="src/auth/session.ts"]')`,15000);
      await review.eval(`document.querySelector('#tree .file[data-path="src/auth/session.ts"]').click()`);
      await review.waitFor(`document.body.dataset.followPath==='src/auth/session.ts'&&document.body.dataset.followState==='shown'&&/currentSession/.test(document.getElementById('follow-editor').textContent)`,15000);
      await s.screenshot(`review-follow-all-files-${t}`);reached('review in Follow, all files',theme,true);
      await cdp.command('Overseer: Toggle Agent Grid');
      const grid=await s.editorView(`(${themeReady})&&document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
      const tile=`.agent-grid-tile[data-run="${watch.run.id}"]`;
      await grid.waitFor(`!!document.querySelector(${JSON.stringify(tile)}+' iframe')?.contentDocument?.querySelector('#audit-list li')`,20000);
      await s.screenshot(`grid-tracking-${t}`);
      reached('grid tracking',theme,await grid.eval(`document.querySelectorAll('.agent-grid-tile').length<=9&&document.querySelector(${JSON.stringify(tile)}+' iframe').contentDocument.body.dataset.runId===${JSON.stringify(watch.run.id)}`));
      await cdp.command('Overseer: Toggle Agent Grid');
      // The composer.
      await cdp.command('Overseer: New Agent');
      const composer=await s.editorView(`(${themeReady}) && document.body.dataset.mode === 'composer' && document.body.dataset.ready === '1'`);
      await composer.waitFor(`document.hasFocus() && document.activeElement === document.getElementById('task')`,15000);
      await s.screenshot(`composer-${t}`); reached('composer', theme, true);
      // Talk to Overseer.
      await cdp.command('Overseer: Talk to Overseer');
      await s.editorView(`(${themeReady}) && document.body.dataset.mode === 'composer' &&
        /Here is what everyone is doing/.test(document.getElementById('home-conv')?.innerText)`);
      await s.screenshot(`talk-${t}`); reached('talk to Overseer', theme, true);
      // Jump to (AC-66: no pin; ⌥⌘M and the Overseer app menu).
      await s.selectAgent('Refresh sessions once', { settle: 0 });
      const selected = await s.agentView(showcase.run.id);
      await selected.waitFor(themeReady);
      await cdp.focusWorkbench(); await cdp.key('m', { meta: true, alt: true });
      await cdp.waitQuickTitle('Jump To');
      await s.screenshot(`jump-to-${t}`); reached('jump to', theme, true);
      await cdp.key('Escape');
      await cdp.waitFor(`!document.querySelector('.quick-input-widget')?.getClientRects().length`, 5000, 'Jump to closed');
    }
    for (const [view, themes] of Object.entries(result.reached)) check(`${view}: reached in ${THEMES.join(', ')}`, THEMES.every(t => themes[t]), themes);
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    if (!process.env.KEEP_OPEN) {
      try {
        try {
          await s.quit();
          if (s.home && !result.error) {
            for (const run of s.ctl('run.active', {}, { wait: false })) {
              s.ctl('run.interrupt', { run_id: run.id }, { wait: false });
            }
            const active = await until(() => s.ctl('run.active', {}, { wait: false }), runs => runs.length === 0, 10000);
            if (active.length) throw new Error('Gallery fixture runs did not stop');
          }
        } finally {
          await s.stopDaemonAndWait();
        }
      } catch (error) {
        s.note('CLEANUP ERROR ' + error.message);
        result.error ||= error.message;
      }
    }
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
