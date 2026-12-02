// EXCLUSIVE: its second window of the same standalone app has no host probe of its own, so its commands go through the real command palette.
// Packaged shared-account controls: two isolated windows, one owned fixture daemon.
// No paid harness turns; no owner credentials or daemon. Defaults portion of AC289.
const fs = require('fs'), path = require('path'), assert = require('assert');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');
const resizeWebview = require('./resize-webview');
(async () => {
  // VS Code: two isolated profiles on one fixture daemon. Standalone (one private daemon per
  // profile): a second window of the same profile.
  const a = new Session('automatic-accounts'), b = a.secondWindow('automatic-accounts-second');
  const result = { checks: [] };
  const check = (name, detail) => { result.checks.push({ name, ok: true, detail }); a.note('PASS ' + name, detail); };
  const env = { OVERSEER_CODEX_PATH: '/nonexistent/fixture-codex', OVERSEER_CLAUDE_PATH: '/nonexistent/fixture-claude', OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-opencode', OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off' };
  let views, ids;
  const dialog = kind => `[role="dialog"][aria-label="${kind === 'auto' ? 'Auto routing' : 'Continuity'} settings"]`;
  const open = async (view, kind) => {
    await view.eval(`document.querySelectorAll('[popover]:popover-open').forEach(e => e.hidePopover())`);
    const selector = JSON.stringify(kind === 'auto'
      ? '[data-chip="auto"]'
      : 'button.cont-head[aria-controls="continuity-settings"]');
    await view.waitFor(`!!document.querySelector(${selector})`);
    await view.eval(`document.querySelector(${selector}).click()`);
    try {
      await view.waitFor(`document.querySelector(${JSON.stringify(dialog(kind))})?.matches(':popover-open')`);
    } catch (error) {
      a.note('account popover after timeout', await view.eval(`({
        continuityHeads: [...document.querySelectorAll('.cont-notice .cont-head')].map(e => ({
          tag: e.tagName, text: e.textContent, expanded: e.getAttribute('aria-expanded'),
        })),
        dialogs: [...document.querySelectorAll('[role=dialog]')].map(e => [e.getAttribute('aria-label'), e.matches(':popover-open')]),
      })`));
      throw error;
    }
  };
  const selected = (view, kind, id) => view.eval(`document.querySelector(${JSON.stringify(dialog(kind) + ' [data-account-id="' + id + '"] input')})?.checked`);
  const setAccount = async (view, kind, id, allowed) => {
    await open(view, kind);
    await view.eval(`(() => { const e = document.querySelector(${JSON.stringify(dialog(kind) + ' [data-account-id="' + id + '"] input')}); if (!e || e.disabled) throw Error('Account control unavailable'); if (e.checked !== ${allowed}) e.click(); })()`);
  };
  const waitPolicy = async expected => {
    const sorted = [...expected].sort();
    let saved, states;
    for (let attempt = 0; attempt < 80; attempt++) {
      saved = a.ctl('settings.get').settings.excludedProfiles.slice().sort(); states = undefined;
      if (JSON.stringify(saved) === JSON.stringify(sorted)) {
        states = await Promise.all(views.map(v => v.eval(`['Auto routing settings','Continuity settings'].map(name => [${ids.map(JSON.stringify).join(',')}].map(id => document.querySelector('[role="dialog"][aria-label="'+name+'"] [data-account-id="'+id+'"] input')?.checked))`)));
        const want = ids.map(id => !expected.includes(id));
        if (states.every(w => w.every(row => JSON.stringify(row) === JSON.stringify(want)))) return states;
      }
      await delay(250);
    }
    const notes = await Promise.all(views.map(v => v.eval(`[...document.querySelectorAll('.composer-note')].map(n => n.textContent).filter(Boolean)`).catch(e => e.message)));
    throw Error('Daemon and both windows did not converge on account defaults: ' + JSON.stringify({ expected: sorted, saved, states, notes }));
  };
  const connect = async (session, { restoring = false } = {}) => {
    const cdp = await session.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000);
    const composer = `!!document.querySelector('#task') && !!document.querySelector('[data-chip="auto"]')`;
    if (restoring) {
      // The original profile restores its Overseer editor. Leave it in place
      // so a palette action cannot race the restored webview's focus.
      return session.editorView(composer);
    }
    await cdp.command('Overseer: Open Overseer View');
    return session.editorView(composer);
  };
  try {
    const repo = makeRepo(path.join(a.root, 'accounts-repo'));
    // Metadata-only executable: installed harness discovery works, every execution
    // request refuses. This cannot use credentials or start a paid model turn.
    const codex = path.join(a.root, 'fixture-codex');
    fs.writeFileSync(codex, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 0.0.0-fixture"; exit 0; fi\necho "Fixture refuses model execution" >&2\nexit 1\n', {mode:0o755});
    env.OVERSEER_CODEX_PATH = codex;
    const vsix = process.env.OVERSEER_ACCOUNTS_VSIX || latestVsix();
    for (const session of [a,b]) { session.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.layout.mode': 'composer' }); session.install(vsix); }
    a.launch(repo, env); const first = await connect(a);
    const x = a.ctl('profile.create', { name: 'Same account name', harness: 'codex' }).id;
    const y = a.ctl('profile.create', { name: 'Same account name', harness: 'codex' }).id;
    ids = [x,y]; assert.notEqual(x,y);
    b.launch(repo, env); views = [first, await connect(b)];
    await open(first,'auto');
    await first.waitFor(`document.querySelectorAll(${JSON.stringify(dialog('auto')+' [data-account-id]')}).length >= 2`);
    await open(first,'continuity');
    assert.equal(await selected(first,'continuity',x), true, 'Continuity exposes the same new-account default');
    check('duplicate labels have distinct stable IDs and new accounts start allowed', ids);
    for (const view of views) { await open(view,'auto'); await open(view,'continuity'); }
    await waitPolicy([]);
    await views[0].eval(`const task = document.querySelector('#task'); task.value = 'Keep this manual task'; task.dispatchEvent(new Event('input',{bubbles:true}));`);
    await Promise.all([setAccount(views[0],'auto',x,false), setAccount(views[1],'continuity',y,false)]);
    check('simultaneous different-account edits converge in both windows and both popovers', await waitPolicy(ids));
    assert.equal(await views[0].eval(`document.querySelector('#task').value`), 'Keep this manual task');
    check('account events retain the draft task', true);
    await setAccount(views[0],'continuity',x,true); await waitPolicy([y]);
    check('reallowing one ID preserves the other exclusion', a.ctl('settings.get').settings.excludedProfiles);
    a.ctl('profile.rename', { id:x, name:'Renamed account' });
    for (const view of views) await view.waitFor(`document.querySelector(${JSON.stringify(dialog('continuity')+' [data-account-id="'+x+'"] input')})?.getAttribute('aria-label')?.includes('Renamed account')`);
    check('renamed metadata reaches the second window without changing authority', await waitPolicy([y]));
    await views[0].eval(`document.querySelectorAll('[popover]:popover-open').forEach(e=>e.hidePopover()); document.querySelector('[data-chip=target]').click(); [...document.querySelectorAll('.menu-group-toggle')].find(e=>e.querySelector('.menu-label')?.textContent==='Codex').click();`);
    const renamed = `[...document.querySelectorAll('.menu-group:not([hidden]) [role=menuitemradio]')].find(e=>e.querySelector('.menu-label')?.textContent==='Renamed account')`;
    await views[0].waitFor(`!!(${renamed})`);
    await views[0].eval(`(${renamed}).click(); window.OverseerUI.closeMenu();`);
    const assertManual = async () => {
      await views[0].eval(`document.querySelectorAll('[popover]:popover-open').forEach(e=>e.hidePopover()); document.querySelector('[data-chip=target]').click(); [...document.querySelectorAll('.menu-group-toggle')].find(e=>e.querySelector('.menu-label')?.textContent==='Codex').click();`);
      assert.equal(await views[0].eval(`[...document.querySelectorAll('.menu-group:not([hidden]) [role=menuitemradio]')].find(e=>e.querySelector('.menu-label')?.textContent==='Renamed account')?.getAttribute('aria-checked')`),'true','explicit manual account stays selected');
      await views[0].eval(`window.OverseerUI.closeMenu()`);
    };
    await assertManual();
    await setAccount(views[1],'continuity',x,false); await waitPolicy([x,y]); await assertManual();
    await setAccount(views[1],'auto',x,true); await waitPolicy([y]); await assertManual();
    check('automatic account permissions preserve the explicit manual account',x);
    // Return to the Overseer home for the independent-mode checks below.
    await views[0].eval(`document.querySelector('[data-chip=target]').click(); [...document.querySelectorAll('.menu [role=menuitemradio]')].find(e=>e.querySelector('.menu-label')?.textContent==='Overseer').click();`);
    const z = a.ctl('profile.create',{name:'Added account',harness:'opencode'}).id;
    await views[0].waitFor(`document.querySelector(${JSON.stringify(dialog('auto')+' [data-account-id="'+z+'"] input')})?.checked === true`);
    check('a later added account defaults to checked while exclusions persist', a.ctl('settings.get').settings.excludedProfiles);
    a.ctl('account.remove',{id:z});
    await views[1].waitFor(`!document.querySelector(${JSON.stringify(dialog('continuity')+' [data-account-id="'+z+'"]')})`);
    check('removed account disappears from the shared choices', true);
    // Auto decides the initial route; Continuity independently handles recovery.
    for (const autoOn of [false,true]) for (const continuityOn of [false,true]) {
      for (const [kind,on] of [['auto',autoOn],['continuity',continuityOn]]) {
        const current = kind === 'auto' ? a.ctl('auto.mode.get').enabled : a.ctl('settings.get').settings.enabled;
        if (current !== on) {
          await open(views[0],kind);
          await views[0].waitFor(`[...document.querySelector(${JSON.stringify(dialog(kind))}).querySelectorAll('button')].some(b => b.textContent === ${JSON.stringify('Turn '+(kind === 'auto' ? 'Auto routing' : 'Continuity')+' '+(on ? 'on' : 'off'))})`);
          await views[0].eval(`(() => { const button = [...document.querySelector(${JSON.stringify(dialog(kind))}).querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify('Turn '+(kind === 'auto' ? 'Auto routing' : 'Continuity')+' '+(on ? 'on' : 'off'))}); if (!button) throw Error('Mode toggle unavailable'); button.click(); })()`);
          for(let attempt=0;attempt<80;attempt++) {
            const actual = kind === 'auto' ? a.ctl('auto.mode.get').enabled : a.ctl('settings.get').settings.enabled;
            if(actual === on) break;
            await delay(250);
          }
        }
      }
      assert.equal(a.ctl('auto.mode.get').enabled,autoOn);
      assert.equal(a.ctl('settings.get').settings.enabled,continuityOn);
      await waitPolicy([y]);
      check('independent modes Auto='+autoOn+' Continuity='+continuityOn, true);
    }
    // Return Auto to off so the fixture never implies background task admission.
    await open(views[0],'auto');
    await views[0].eval(`const off = [...document.querySelector(${JSON.stringify(dialog('auto'))}).querySelectorAll('button')].find(b => b.textContent === 'Turn Auto routing off'); off?.click();`);
    await delay(500);
    await a.screenshot('shared-policy-dark');
    for (const session of [a,b]) { await session.quit(); session.launch(repo,env); }
    // A standalone second window is opened anew after the app restarts: nothing of it is restored.
    views = [await connect(a, { restoring: true }), await connect(b, { restoring: !b.secondWindow })];
    for (const view of views) { await open(view,'auto'); await open(view,'continuity'); }
    check('window reload retains exclusions in both checklists', await waitPolicy([y]));
    await a.quit(); await b.quit(); a.stopDaemon(); await delay(800);
    a.launch(repo,env); views = [await connect(a, { restoring: true })];
    await open(views[0],'auto'); await open(views[0],'continuity');
    check('owned daemon restart retains confirmed exclusions', await waitPolicy([y]));
    await a.screenshot('restart-policy-dark');
    // Rejected account choices show an error and never invent saved defaults.
    const prior = a.ctl('settings.get').settings;
    await views[0].eval(`window.overseerApi.postMessage({type:'composerAutoAccount',id:'removed-fixture-account',allowed:false})`);
    const rejectedNotice = `[...document.querySelectorAll('.composer-note.error')].some(note => note.textContent.includes('Unknown automatic account choice'))`;
    await views[0].waitFor(rejectedNotice);
    await views[0].eval(`(() => {
      const refreshed = ({data}) => {
        if (data?.type !== 'composerData') return;
        window.removeEventListener('message', refreshed);
        window.__accountNoticeRefreshReceived = true;
      };
      window.addEventListener('message', refreshed);
      window.overseerApi.postMessage({type:'composerData'});
    })()`);
    await views[0].waitFor(`window.__accountNoticeRefreshReceived === true`);
    check('account rejection remains visible after host refresh', await views[0].eval(rejectedNotice));
    assert.deepEqual(a.ctl('settings.get').settings,prior);
    check('host refuses an unavailable account without false visual or stored success',await waitPolicy([y]));
    // Retain the narrow host-integration check in both themes. The complete
    // four-width matrix runs against the production webview in automatic-accounts.js.
    await a.cdp.command('View: Close Primary Side Bar');
    const layouts=[];
    for(const themeName of ['Overseer Dark','Overseer Light']) {
      a.settings({...JSON.parse(fs.readFileSync(path.join(a.profile,'User/settings.json'),'utf8')),'workbench.colorTheme':themeName});
      await views[0].waitFor(`document.body.classList.contains(${JSON.stringify(themeName.endsWith('Light')?'vscode-light':'vscode-dark')})`);
      // AC-305: the composer is the right primary group beside center inspection, so the editor
      // part is not the composer's width; size the workbench until the composer frame itself is
      // the wanted width (the same real-viewport resize the other width scenarios use).
      await resizeWebview(a.cdp,views[0],400,950);await delay(400);
      const overhead=await views[0].eval(`innerWidth-document.querySelector('.composer-choices').getBoundingClientRect().width`);
      for(const target of [360]) {
        await resizeWebview(a.cdp,views[0],Math.round(target+overhead),950);await delay(400);
        for(const kind of ['auto','continuity']) {
          await open(views[0],kind);
          const layout=await views[0].eval(`(() => { const box=document.querySelector(${JSON.stringify(dialog(kind))}); const r=box.getBoundingClientRect(); const list=box.querySelector('[role=group]'); return {composer:document.querySelector('.composer-choices').getBoundingClientRect().width,viewport:innerWidth,left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:innerHeight,scrolls:list.scrollHeight>list.clientHeight,overflow:box.scrollWidth>box.clientWidth+1,cap:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ov-chat-column'))}; })()`);
          assert(Math.abs(layout.composer-Math.min(target,layout.cap))<=2,'measure requested composer width up to the production cap');
          assert(layout.left>=-1&&layout.right<=layout.viewport+1&&layout.top>=-1&&layout.bottom<=layout.height+1&&!layout.overflow,'popover remains within its viewport without horizontal clipping');
          layouts.push({theme:themeName,target,kind,...layout});
          await a.screenshot('accounts-'+kind+'-'+themeName.split(' ')[1].toLowerCase()+'-'+target);
        }
      }
    }
    check('both account popovers fit the narrow VS Code viewport in both themes',layouts);

  } catch(error) {
    result.error = error.stack || error.message; a.note('ERROR',result.error);
    try { await a.screenshot('error'); } catch {}
  } finally {
    await b.quit(); await a.quit(); a.stopDaemon();
    a.writeLog(); b.writeLog(); a.writeScenarioResult(result, [b]);
    console.log(result.error ? 'SCENARIO FAILED' : 'SCENARIO PASSED', a.root);
    process.exit(result.error ? 1 : 0);
  }
})();
