// Packaged-UI scenario for AC-107/AC-235 (fixtures only, no paid turns): the account beside
// Overseer is a real picker. Choosing Codex archives the old Claude conversation, persists the
// exact account ID, and the next message starts Overseer on that profile. Removing a saved named
// account falls back to the harness's Mac login instead of retaining a dead ID.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('overseer-account');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const systemHome = path.join(s.root, 'system-home');
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    fs.mkdirSync(path.join(systemHome, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(systemHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(systemHome, '.codex/auth.json'), '{}');
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'pro' }));
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'overseer');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.chat.harness': 'claude' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_TEST_SYSTEM_HOME: systemHome,
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js'),
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: mode,
      // Codex's turns answer and end (the app-server fixture's metadata-usage mode): this scenario is
      // about which account Overseer runs on, not about Codex's approvals.
      FIXTURE_MODE: 'metadata-usage',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_MODE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Refresh Account Status');
    // Make the stale-session case real: this conversation is already bound to Claude.
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'vscode', harness: 'claude', profile_id: 'system-claude' });
    for (let i = 0; i < 80 && !s.ctl('overseer.session').run_id; i++) await delay(250);
    const oldRun = s.ctl('overseer.session').run_id;

    await cdp.command('Overseer: Open Overseer View'); await delay(1800);
    const view = await s.editorView(`!!document.querySelector('#home-account')`);
    await view.waitFor(`document.querySelector('#home-account')?.checkVisibility()`, 20000);
    const before = await view.eval(`({ model: document.querySelector('#home-model').innerText.trim(), text: document.querySelector('#home-account').innerText.trim(), title: document.querySelector('#home-account').title, titled: !!document.querySelector('#home .home-title, #home .home-head .overseer-mark') })`);
    // This computer's Claude Code sign-in (owner@example.test) is named by its shortened email.
    const SYS = 'own…@example.test';
    check('the current exact account is visible beside Overseer', /Claude/.test(before.title) && before.title.includes(SYS), before);
    check('the header names Overseer\'s model, then its account, with no repeated "Overseer" title', before.model === 'Default model' && /^Claude /.test(before.text) && before.title.endsWith(`${SYS}, the default model. Click to change account.`) && !before.titled, before);

    await view.eval(`document.querySelector('#home-account').click()`); await delay(300);
    const groups = await view.eval(`[...document.querySelectorAll('.menu-group-toggle .menu-label')].map(e => e.textContent)`);
    check('the account picker is grouped by harness', groups.includes('Claude Code') && groups.includes('Codex'), groups);
    await view.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b => b.textContent.includes('Codex')).click()`);
    await delay(150);
    await view.eval(`[...document.querySelectorAll('.menu-group[aria-label="Codex"] .menu-item')].find(b => !b.disabled).click()`);
    const applied = value => value.account === 'system-codex' && value.harness === 'codex' && !value.session.run_id;
    // The daemon's shared store is the one authority for the choice (not this host's Settings).
    const afterPick = await until(() => {
      const manual = s.ctl('client.preferences.get').manual;
      return { account: manual?.account, harness: manual?.harness, session: s.ctl('overseer.session') };
    }, applied, 10000, 150);
    check('choosing Codex saves its exact account and starts fresh immediately', applied(afterPick) && !!oldRun, afterPick);

    // The next ordinary home send must create the hidden Overseer run on that selected profile.
    await view.eval(`window.overseerApi.postMessage({ type: 'overseerSend', text: 'Use the selected account.' })`);
    let run;
    for (let i = 0; i < 80; i++) {
      const session = s.ctl('overseer.session');
      if (session.run_id && session.run_id !== oldRun) { run = s.ctl('state', { include_hidden: true }).runs.find(r => r.id === session.run_id); if (run) break; }
      await delay(250);
    }
    check('the next Overseer run uses the chosen Codex account', run?.profile_id === 'system-codex' && run?.harness === 'codex-app', run);
    await s.screenshot('codex-selected');

    // A removed named default cannot remain saved. The next deterministic default is system-codex.
    const named = s.ctl('account.create', { provider: 'openai', name: 'Temporary personal' }).account;
    fs.mkdirSync(path.join(named.home, 'codex'), { recursive: true });
    fs.writeFileSync(path.join(named.home, 'codex/auth.json'), '{}');
    await cdp.command('Overseer: Refresh Account Status');
    // The palette returns before the asynchronous refresh reaches the view; open the picker once
    // the view's state carries the new account.
    await view.waitFor(`(window.__overseer.state().overseerAccounts||[]).some(a=>a.id===${JSON.stringify(named.id)}&&a.signedIn)`,15000);
    await view.eval(`document.querySelector('#home-account').click()`);
    await view.waitFor(`!!document.querySelector('.menu-group[aria-label="Codex"]')`,10000);
    await view.eval(`const group=[...document.querySelectorAll('.menu-group-toggle')].find(b=>b.textContent.includes('Codex'));if(group.getAttribute('aria-expanded')!=='true')group.click()`);
    const namedSelector='#overseer-account-'+named.id;
    await view.waitFor(`(()=>{const b=document.querySelector(${JSON.stringify(namedSelector)});return b&&!b.disabled&&b.checkVisibility()})()`,10000).catch(async e=>{s.note('menu diagnostics',await view.eval(`[...document.querySelectorAll('.menu button, .menu [role=menuitem], .menu [role=menuitemradio]')].map(b=>[b.id,b.textContent.trim().slice(0,60),b.disabled,b.checkVisibility(),b.getAttribute('aria-expanded')])`));throw e});
    const namedPoint=await s.webviewPoint(view,namedSelector);await cdp.click(namedPoint.x,namedPoint.y);
    const selected=await until(()=>s.ctl('client.preferences.get'),value=>value.manual?.account===named.id,10000,100);
    check('the named account is selected in the authoritative shared store before removal',selected.manual?.account===named.id,selected);
    s.ctl('account.remove', { id: named.id });
    await cdp.command('Overseer: Refresh Account Status');
    const fallback=await until(()=>s.ctl('client.preferences.get'),value=>value.manual?.account==='system-codex'&&value.manual?.harness==='codex',10000,100);
    check('removing the selected account clears the dead ID and selects the next harness default',fallback.manual?.account==='system-codex'&&fallback.manual?.harness==='codex',fallback);
    await view.eval(`window.overseerApi.postMessage({type:'overseerSend',text:'Use the fallback after removal.'})`);
    const fallbackRun=await until(()=>{const id=s.ctl('overseer.session').run_id;return id&&s.ctl('state',{include_hidden:true}).runs.find(r=>r.id===id)},value=>value?.profile_id==='system-codex'&&value?.harness==='codex-app',20000,150);
    check('the next turn after removal uses the actual same-harness fallback',fallbackRun?.profile_id==='system-codex'&&fallbackRun?.harness==='codex-app',fallbackRun);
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
