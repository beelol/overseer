// Packaged-UI scenario for AC-235: you can always see which account an agent uses. Two Claude
// fixture agents (SYNTHETIC accounts, no real login is read): one on this computer's own sign-in
// (samuel@work.example, Max), one on a named account "Personal" (ana.silva@personal.example, Pro).
// The side bar's rows, each agent's header, the grid's tiles and the composer's agent choice name
// the provider, the plan and the email with its local part shortened; this computer's sign-in is
// named by that email; no surface says "Your login". Screenshots of each.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

// This computer's sign-in is named by its own account: its shortened email.
const EMAIL = 'sam…@work.example';
const MAC = `Claude Max · ${EMAIL}`;
const OWN = 'Claude Pro · ana…@personal.example';

(async () => {
  const s = new Session('account-shown');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  // This computer's Claude sign-in, as the fixture reports it for its folder.
  const sys = path.join(s.root, 'desktop-home');
  fs.mkdirSync(path.join(sys, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(sys, '.claude/fixture-account.json'), JSON.stringify({ email: 'samuel@work.example', plan: 'max' }));
  try {
    const repo = makeRepo(path.join(s.root, 'shop'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.agent.openIn': 'audit' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys, CLAUDE_FIXTURE_MODE: 'permission', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    // A named account with its own login.
    const personal = s.ctl('account.create', { provider: 'anthropic', name: 'Personal' }).account;
    fs.writeFileSync(path.join(personal.home, 'claude', 'fixture-account.json'), JSON.stringify({ email: 'ana.silva@personal.example', plan: 'pro' }));
    const mac = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'write perm.txt', title: 'Tidy the login page' }).run.id;
    const own = s.ctl('task.create', { repo, harness: 'claude', profile_id: personal.id, prompt: 'write perm.txt', title: 'Write the release notes' }).run.id;
    for (let i = 0; i < 60 && s.ctl('state').runs.filter(r => [mac, own].includes(r.id) && r.status === 'waiting_for_user').length < 2; i++) await delay(300);

    // VS Code reads each account's login (as it does when it starts and on Refresh).
    await cdp.command('Overseer: Refresh Account Status');
    let labels = {};
    for (let i = 0; i < 40; i++) {
      const st = s.ctl('state');
      labels = Object.fromEntries(st.profiles.map(p => [p.id, p.account && p.account.label]));
      if (/@work\.example/.test(labels['system-claude'] || '') && /@personal\.example/.test(labels[personal.id] || '')) break;
      await delay(250);
    }
    check('the daemon names both accounts: provider and plan, shortened email, and a named account\'s name',
      labels['system-claude'] === MAC && labels[personal.id] === `${OWN} · Personal`, labels);
    const full = JSON.stringify(s.ctl('state'));
    check('the full email address never leaves the daemon', !full.includes('samuel@work.example') && !full.includes('ana.silva@personal.example'));

    // The side bar: each agent's row names its account.
    await s.openOverseerView();
    let rows = [];
    for (let i = 0; i < 30; i++) {
      rows = await s.agentRows();
      const find = t => rows.filter(r => r.label === t && r.level >= 2).pop();
      if ((find('Tidy the login page')?.description || '').includes('Max · sam…@work.example') && (find('Write the release notes')?.description || '').includes('Pro · ana…@personal.example')) break;
      await delay(300);
    }
    const row = t => rows.filter(r => r.label === t).pop() || {};
    check('the side bar: the computer sign-in\'s agent row shows its plan and email domain', row('Tidy the login page').description.includes('Max · sam…@work.example') && (row('Tidy the login page').aria || '').includes(EMAIL), row('Tidy the login page'));
    check('the side bar: the named account\'s agent row shows its plan and email domain', row('Write the release notes').description.includes('Pro · ana…@personal.example') && /Personal/.test(row('Write the release notes').aria || ''), row('Write the release notes'));
    // A wider side bar, as an owner drags it, so the whole account shows in the screenshot (a
    // narrow one cuts it; the row's hover and accessible name always hold it all).
    const edge = await cdp.evalWorkbench(`(() => { const r = document.querySelector('.part.sidebar').getBoundingClientRect(); return { x: r.right, y: r.top + r.height / 2 }; })()`);
    await cdp.drag({ x: edge.x + 1, y: edge.y }, { x: edge.x + 240, y: edge.y }); await delay(800);
    await s.screenshot('side-bar');

    // Each agent's header.
    const header = async (title, shot) => {
      const id=title==='Tidy the login page'?mac:own;
      await s.selectAgent(title, { settle: 300 });
      const agent=await cdp.webview(`document.body.dataset.runId===${JSON.stringify(id)}&&!!document.querySelector('#view-mode')`);
      await agent.waitFor(`!!document.querySelector('#agent-account')?.textContent.includes('@')`,10000);
      const modes=[];
      for(const mode of ['audit','follow','diffs','chat']){
        await agent.eval(`document.querySelector('[data-view="${mode}"]').click()`);
        await agent.waitFor(`document.body.dataset.view===${JSON.stringify(mode)}`,10000);
        modes.push(await agent.eval(`(()=>{const row=document.querySelector('#agent-account'),r=row.getBoundingClientRect();return{mode:document.body.dataset.view,text:row.textContent,title:row.title,visible:!row.hidden,top:r.top,height:r.height,width:r.width,scroll:row.scrollWidth,client:row.clientWidth}})()`));
      }
      // Since the account line sits at the end of the tabs row (PR #628) beside the mode (AC-328), a
      // narrow window shortens it with an ellipsis; its tooltip then holds the whole account (and,
      // for this computer's own sign-in, a second line saying so).
      check('the shared Agent account stays visible and in place across Audit, Code, Diffs and Chat',modes.every(m=>m.visible&&m.text===modes[0].text&&(m.title===m.text||m.title.startsWith(m.text+'\n'))&&m.top===modes[0].top&&m.height===modes[0].height&&(m.scroll<=m.client||m.title.startsWith(m.text))),modes);
      await agent.eval(`document.querySelector('[data-view="audit"]').click()`);
      const text=modes[0].text,details=modes[0].title;await s.screenshot(shot);return{text,details};
    };
    const h1 = await header('Tidy the login page', 'header-default-login');
    check('the header of an agent on this computer\'s sign-in: provider, plan and email domain', h1.text === MAC, h1);
    const h2 = await header('Write the release notes', 'header-named-account');
    check('the header of an agent on a named account: provider, plan, email domain and its name', h2.text === `${OWN} · Personal`, h2);

    // The grid: every tile names its account.
    await cdp.command('Overseer: Toggle Agent Grid');
    const dash = await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
    await dash.waitFor(`document.querySelectorAll('.agent-grid-tile').length===2`,20000);
    const tiles=await dash.waitFor(`(()=>{const tiles=[...document.querySelectorAll('.agent-grid-tile')].map(tile=>({title:tile.querySelector('.agent-grid-tile-head strong')?.textContent,account:tile.querySelector('iframe')?.contentDocument?.querySelector('#agent-account')?.textContent||''}));return tiles.length===2&&tiles.every(tile=>tile.account.includes('@'))&&tiles;})()`,20000);
    check('the grid: each actual shared Agent surface names its account',tiles.some(t=>t.title==='Tidy the login page'&&t.account===MAC)&&tiles.some(t=>t.title==='Write the release notes'&&t.account===OWN+' · Personal'),tiles);
    await s.screenshot('grid');
    // Open New Agent through the same native command as the keyboard binding.
    // A retained composer can still answer DOM probes while Grid covers it.
    // (Run by the host: a webview may ask only for its named actions since AC-333's allowlist.)
    await cdp.command('Overseer: New Agent');
    // No tab strip in the standalone app (STANDALONE-AC-03): Overseer chat is the focused editor.
    await s.waitFocusedEditor('Overseer');
    const comp = await s.editorView(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')`);
    await comp.waitFor(`!document.querySelector('[data-chip="repo"]').textContent.includes('Loading') && /@/.test(document.getElementById('composer-account').textContent)`, 20000);
    const chip = () => comp.eval(`(() => { const c = document.querySelector('[data-chip="target"]'); const r = document.getElementById('composer-account'); return { text: c.querySelector('.chip-label')?.textContent.trim() || '', title: c.title, runsOn: r && !r.hidden ? r.textContent : '', whole: r ? r.clientWidth > 0 && r.scrollWidth <= r.clientWidth : false }; })()`);
    // label: the menu item's text; account: the whole account the composer then names.
    const pick = async (label, account) => {
      await comp.eval(`document.querySelector('[data-chip="target"]').click()`);
      await comp.waitFor(`[...document.querySelectorAll('.menu-group-toggle')].some(b => b.querySelector('.menu-label')?.textContent === 'Claude Code')`, 10000);
      await comp.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'Claude Code').click()`);
      const items = await comp.eval(`[...document.querySelectorAll('.menu .menu-item')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())`);
      // The item under Claude Code's heading (Codex and OpenCode have this computer's sign-in too).
      await comp.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => { let h = b.previousElementSibling; while (h && !h.classList.contains('menu-head')) h = h.previousElementSibling; return b.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)} && b.closest('.menu-group')?.getAttribute('aria-label') === 'Claude Code'; }).click()`);
      await comp.eval(`window.OverseerUI.closeMenu()`);
      await comp.waitFor(`document.querySelector('[data-chip="target"]').title.includes(${JSON.stringify(account)})
        && document.getElementById('composer-account')?.textContent === ${JSON.stringify('Runs on ' + account)}`, 15000);
      return items;
    };
    const menu = await pick(EMAIL, MAC);
    const c1 = await chip();
    check('the composer on this computer\'s sign-in: the account detail shows the plan and email domain', c1.text.startsWith('Claude Code · ') && c1.title.includes(MAC) && c1.runsOn === `Runs on ${MAC}` && c1.whole, c1);
    check('the composer\'s account menu names each account with its plan and email', menu.some(m => m.includes(MAC)) && menu.some(m => m.includes('Personal') && m.includes(OWN)), menu);
    await s.screenshot('composer-default-login');
    await pick('Personal', `${OWN} · Personal`);
    const c2 = await chip();
    check('the composer on a named account: the account detail shows the plan and email domain', c2.text.startsWith('Claude Code · ') && c2.title.includes(`${OWN} · Personal`) && c2.runsOn === `Runs on ${OWN} · Personal` && c2.whole, c2);
    await s.screenshot('composer-named-account');

    // The Accounts view says the same.
    const accounts = await (await s.accountsView(20000)).eval(`[...document.querySelectorAll('#accounts .atree-row')].map(r => r.innerText.replace(/\\s+/g, ' ').trim())`);
    check('the Accounts view: this computer\'s sign-in and the named account with plan and email', accounts.some(a => a.includes(EMAIL) && /Max/.test(a)) && accounts.some(a => /Personal/.test(a) && /\bPro ana…@personal\.example/.test(a)), accounts); // label, plan chip, email: no dot between

    // Nothing says "Your login", in the workbench or in any Overseer view.
    const texts = [await cdp.evalWorkbench(`document.body.innerText`), ...(await Promise.all([comp].map(f => f.eval(`document.body.innerText`))))];
    check('no surface says "Your login"', !texts.some(t => /Your login|existing login/.test(t)), texts.map(t => (t.match(/.{0,40}(Your login|existing login).{0,40}/) || [''])[0]));
    for (const id of [mac, own]) { try { s.ctl('run.interrupt', { run_id: id }); } catch {} }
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
