// Packaged-UI scenario for AC-56 (Overseer themes) and AC-65 (tools by name, not by logo), fixture runs only.
// In Overseer Dark, Overseer Light and High Contrast: screenshots of the dashboard with a chat and
// a diff, a terminal with ANSI colors, the agent grid, the new-agent composer and the Accounts view;
// plain tool icons appear on agent rows (side-bar tree icons), the composer's agent chip and menu, grid
// tiles and the Accounts view (native SVG icons); switching themes restyles open Overseer views
// live; the VSIX ships the notices and only GitHub's logo.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const THEMES = ['Overseer Dark', 'Overseer Light', 'Default High Contrast'];
const TERMINAL_INPUT = '.terminal-wrapper .xterm-helper-textarea, .terminal-instance .xterm-helper-textarea';
const termSessions = new Map();
let termCdp;
/** The CDP session of the window (not the main one) that shows a terminal; else undefined. */
async function terminalPage() {
  const { targetInfos } = await termCdp.call('Target.getTargets');
  for (const t of targetInfos.filter(t => t.type === 'page' && t.targetId !== termCdp.attachedWorkbenchTargetId && !/^devtools|vscode-webview/.test(t.url))) {
    if (!termSessions.has(t.targetId)) {
      const { sessionId } = await termCdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true }).catch(() => ({}));
      if (!sessionId) continue;
      termSessions.set(t.targetId, sessionId);
    }
    const sessionId = termSessions.get(t.targetId);
    const r = await termCdp.call('Runtime.evaluate', { expression: `(() => { return !!document.querySelector(${JSON.stringify(TERMINAL_INPUT)}); })()`, returnByValue: true }, sessionId).catch(() => null);
    if (!r) termSessions.delete(t.targetId); // detached (the window reloaded): attach again next time
    if (r?.result?.value) return sessionId;
  }
}

(async () => {
  const s = new Session('look');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(next, 'desk:pro'); cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  const modeFile = path.join(s.root, 'claude-mode');
  let busy;
  try {
    // Licenses shipped in the VSIX (AC-65).
    const listing = cp.execFileSync('unzip', ['-l', latestVsix()], { encoding: 'utf8' });
    const shipped = ['extension/NOTICE.md', 'extension/media/logos.js'].map(f => [f, listing.includes(f)]);
    const notice = fs.readFileSync(path.join(repoRoot, 'extension/NOTICE.md'), 'utf8');
    check('the VSIX ships the notices, GitHub\'s logo and no other company\'s', shipped.every(([, ok]) => ok) && !/media\/logos\//.test(listing) && /GitHub logo .* GitHub's own logo kit/.test(notice), shipped);

    const repo = makeRepo(path.join(s.root, 'look-repo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    // One terminal profile per theme that prints the ANSI sample itself, then stays a shell: a hidden
    // window gets no keyboard input to type it with.
    const ansiProfile = slug => ({ path: '/bin/sh', args: ['-c', "printf '\\033[31mred \\033[32mgreen \\033[33myellow \\033[34mblue \\033[35mmagenta \\033[36mcyan \\033[0mdefault\\n'; touch \"$0\"; exec /bin/sh", path.join(s.root, `terminal-colors-${slug}`)] });
    const slugOf = theme => theme.replace(/^Default /, '').replace(/\W+/g, '-').toLowerCase();
    s.settings({ 'workbench.colorTheme': THEMES[0], 'terminal.integrated.profiles.osx': Object.fromEntries(THEMES.map(t => [`ansi-${slugOf(t)}`, ansiProfile(slugOf(t))])) });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, CLAUDE_FIXTURE_MODE_FILE: modeFile,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME,CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect(); termCdp = cdp;
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    fs.writeFileSync(modeFile, 'showcase');
    const show = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Refresh sessions once', prompt: 'Make expired sessions refresh once.' });
    const codex = s.ctl('task.create', { repo, harness: 'codex', profile_id: 'system-codex', title: 'Codex check', prompt: 'say hi' });
    busy = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'while true; do echo working; sleep 1; done'], prompt: '', title: 'Busy loop' });
    for (let i = 0; i < 40 && ['queued', 'starting', 'running'].includes(s.ctl('state').runs.find(r => r.id === show.run.id).status); i++) await delay(300);
    for (let i = 0; i < 40 && ['queued', 'starting', 'running'].includes(s.ctl('state').runs.find(r => r.id === codex.run.id).status); i++) await delay(300);
    s.ctl('account.create', { provider: 'openai', name: 'ChatGPT Work' });
    await cdp.command('Overseer: Refresh Account Status'); await delay(1500);

    // Gate K: agents are picked in the side bar; the editor view shows the chat, composer or grid.
    await s.selectRun(show.run.id, { settle: 2500 });
    const agent = await s.agentView(show.run.id,{view:'chat'});
    await agent.waitFor(`!!document.querySelector('#agent-chat-view .msg.agent')`,20000);
    await s.openOverseerView();
    const dash=await s.editorView();
    const setTheme = async t => { const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['workbench.colorTheme'] = t; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); await delay(2000); };
    const rowLogos = () => cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      return [...pane.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.getAttribute('aria-level') === '2').map(r => (r.querySelector('.custom-view-tree-node-item-icon')?.className.match(/codicon-(hubot|terminal)/) || [])[1] || '').filter(Boolean); })()`);

    // Tools show plain icons in the required current locations. Native Agent account identity is tested separately.
    const logos = { rows: await rowLogos() };
    await cdp.command('Overseer: New Agent'); await delay(1500);
    await dash.waitFor(`!!document.querySelector('[data-chip="target"]') && !!document.querySelector('[data-chip="repo"]') && !document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`,20000);
    await dash.eval(`document.querySelector('[data-chip="target"]').click()`); await delay(400);
    logos.agentMenu = await dash.eval(`[...document.querySelectorAll('.menu .menu-item .codicon-hubot, .menu .menu-item svg.logo')].map(e => e.getAttribute('class'))`);
    await dash.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b=>b.querySelector('.menu-label')?.textContent==='Codex').click()`);
    await dash.eval(`[...document.querySelectorAll('.menu-group[aria-label="Codex"] button.menu-item')].find(b=>b.querySelector('.codicon-hubot')).click()`);
    await cdp.key('Escape');
    logos.composerChip=await dash.eval(`document.querySelector('[data-chip="target"] .codicon')?.getAttribute('class')`);
    await cdp.command('Overseer: Toggle Agent Grid'); await delay(2000);
    const grid = await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===3`,20000);
    logos.gridTiles = await grid.eval(`[...document.querySelectorAll('.agent-grid-tile-head svg.logo, .agent-grid-tile-head .agent-grid-harness .codicon')].map(e => e.getAttribute('class'))`);
    await s.selectRun(show.run.id, { settle: 500 });
    // The Accounts view is the one accounts tree (account-tree.js, a webview): each provider's row draws an account icon.
    await s.openOverseerView();
    logos.accounts = await (await s.accountsView(20000)).eval(`[...document.querySelectorAll('#accounts .atree-row .atree-icon')].filter(e => e.getBoundingClientRect().width).map(e => e.getAttribute('class'))`);
    s.note('logos', logos);
    const every = [...logos.agentMenu, ...logos.gridTiles, ...logos.accounts, logos.composerChip || ''].join(' ');
    check('tools show plain icons, and no company logo, on agent rows, composer, harness choices, grid tiles and Accounts',
      logos.rows.includes('hubot') && logos.rows.includes('terminal') && /codicon-hubot/.test(logos.composerChip || '') && logos.agentMenu.length > 1 && logos.gridTiles.some(c=>/codicon-hubot/.test(c)) && logos.gridTiles.some(c=>/codicon-terminal/.test(c)) && logos.accounts.some(c=>/codicon-account/.test(c)) && !/\blogo\b/.test(every), logos);

    // Live theme switch: open views restyle without a reload.
    const bg = async () => (await s.editorView()).eval(`getComputedStyle(document.body).backgroundColor`);
    const darkBg = await bg();
    await setTheme('Overseer Light');
    const lightBg = await bg();
    check('switching themes restyles open Overseer views live', darkBg !== lightBg && /rgb/.test(lightBg), { darkBg, lightBg });

    // Screenshots per theme: dashboard (chat + diff), grid, terminal, accounts.
    for (const theme of THEMES) {
      await setTheme(theme);
      const slug = slugOf(theme);
      await s.selectRun(show.run.id, { settle: 2000 });
      const review=await s.agentView(show.run.id,{view:'diffs'});
      await review.waitFor(`!!document.querySelector('.editor.modified .view-line')`,20000);
      await s.openOverseerView();
      await s.screenshot(`dashboard-diff-${slug}`);
      await cdp.command('Overseer: Toggle Agent Grid');
      await grid.waitFor(`document.querySelectorAll('.agent-grid-harness .codicon-hubot').length===2`,20000);
      const marks=await grid.eval(`[...document.querySelectorAll('.agent-grid-harness .codicon-hubot')].map(e=>({color:getComputedStyle(e).color,width:e.getBoundingClientRect().width}))`);
      check(`tool icons show in ${theme}`,marks.length===2&&marks.every(m=>m.width>0&&m.color!=='rgba(0, 0, 0, 0)'),marks);
      await s.screenshot(`grid-${slug}`);
      await cdp.command('Overseer: New Agent');
      await dash.eval(`document.querySelector('[data-chip="target"]').click()`);
      await s.screenshot(`composer-agent-menu-${slug}`);
      await cdp.key('Escape');
      // The standalone app opens a terminal as a tab of the File window, its own window.
      await s.hostProbe.command('workbench.action.terminal.newWithProfile', [{ profileName: `ansi-${slug}` }]);
      const term = await until(() => terminalPage(), Boolean, 30000, 250);
      if (!term) throw Error('No terminal in the File window: ' + JSON.stringify(await s.hostProbe.tabs().catch(e => e.message)).slice(0, 1000));
      const printed = path.join(s.root, `terminal-colors-${slug}`);
      if (!await until(() => fs.existsSync(printed), Boolean, 15000)) {
        const shown = await cdp.call('Runtime.evaluate', { expression: `[...document.querySelectorAll('.xterm-rows')].map(r => r.innerText).join('\\n---\\n')`, returnByValue: true }, term).catch(e => ({ result: { value: e.message } }));
        const tabs = await s.hostProbe.tabs().catch(e => e.message);
        throw Error('ANSI sample did not run in the integrated terminal: ' + JSON.stringify({ shown: shown?.result?.value || '', tabs }).slice(0, 2000));
      }
      await delay(300);
      const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, term);
      fs.writeFileSync(path.join(s.evidence, `terminal-${slug}.png`), Buffer.from(data, 'base64'));
      await cdp.command('View: Toggle Terminal'); await delay(800);
    }
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { if (busy) s.ctl('run.interrupt', { run_id: busy.run.id }); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
