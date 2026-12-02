// Packaged-UI scenario for the Gate K follow-ups from the owner's marks (AC-109 to AC-113), fixture
// harnesses only: the composer's heading and mark (AC-111) in three themes; its choices sit under the
// field geometry is covered once by scenario-composer-responsive (AC-109); account names say the harness once on every
// surface (AC-110); searching agents opens from the Agents view (⌥⌘F, from the editor and from the side bar;
// no Search section since AC-264) and is cleared by Escape or by mouse (AC-112); the independent grid
// retains empty/filter-empty/completed states and is captured with nine working agents (AC-113).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('followups');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, argv) => { fs.writeFileSync(next, who); cp.execFileSync(cli, argv, { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } }); };
  login('desk:pro', ['login']); login('deskclaude:max', ['auth', 'login']);
  const loops = [];
  try {
    const repo = makeRepo(path.join(s.root, 'followups-repo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    const theme = async (name, view) => {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      settings['workbench.colorTheme'] = name;
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      view ||= dash;
      const label = name === 'Default High Contrast' ? 'Dark High Contrast' : name;
      await view.waitFor(`document.body.dataset.vscodeThemeName?.replace(/^Default /, '') === ${JSON.stringify(label)}`, 30000);
    };
    const state = () => s.ctl('state');
    const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user'];
    // Wait for observed native state, not an assumed renderer/daemon duration.
    const ready = async (read, predicate, label, ms = 15000) => {
      const end = Date.now() + ms; let value;
      do { value = await read(); if (predicate(value)) return value; await delay(50); } while (Date.now() < end);
      throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value)}`);
    };

    // AC-111: heading, mark and placeholder, in three themes.
    await cdp.command('Overseer: New Agent');
    const dash = await s.editorView(`document.body.dataset.mode === 'composer' && !document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`);
    const hero = await dash.eval(`({ title: document.querySelector('.view-composer .hero-title')?.textContent, mark: document.querySelector('.view-composer .hero-mark')?.getAttribute('aria-label'),
      logo: /overseer-logo\\.png/.test(getComputedStyle(document.querySelector('.view-composer .hero-mark')).backgroundImage), codicon: !!document.querySelector('.view-composer .hero-mark .codicon'), placeholder: document.getElementById('task').placeholder })`);
    check("the composer says \"What's next?\" beside the Overseer mark, with \"Send off a task\" in the field", hero.title === "What's next?" && hero.mark === 'Overseer' && hero.logo && !hero.codicon && hero.placeholder === 'Send off a task', hero);
    for (const t of ['Overseer Dark', 'Overseer Light', 'Default High Contrast']) {
      await theme(t, dash);
      await s.screenshot('composer-' + t.toLowerCase().replace(/ /g, '-'));
    }
    await theme('Overseer Dark', dash);

    // AC109/154 width geometry lives in scenario-composer-responsive: the complete
    // Dark/Light matrix runs once in test-all, rather than repeating eight identical captures here.
    await cdp.command('Overseer: Toggle Agent Grid');
    let grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===0&&!document.querySelector('#grid-clear-filters').parentElement.hidden`,15000);
    await s.screenshot('grid-empty');
    check('a fresh empty grid stays independently available with a New agent action',await grid.eval(`/No agents yet/.test(document.querySelector('#grid-clear-filters').parentElement.textContent)&&!document.querySelector('[data-action="new-agent-grid"]').hidden`));
    await grid.eval(`document.querySelector('[data-action="new-agent-grid"]').click()`);
    await dash.waitFor(`document.body.dataset.mode==='composer'`,15000);

    // Start the three real search fixtures before the independent account-name
    // journey. Their completion/initial tree refresh must not compete with the
    // later timed search; VS Code batches consecutive tree changes for200ms.
    const searchRuns = ['Alpha refactor', 'Beta docs', 'Gamma tests'].map(t => s.ctl('task.create', { repo, harness: 'generic', program: '/bin/echo', args: [`${t} done`], prompt: '', title: t }).run.id);

    // AC-110: account names say the harness once. Start a Codex agent on the machine's own login.
    const codex = state().profiles.find(p => p.harness === 'codex' && p.is_system);
    const run = s.ctl('task.create', { repo, harness: 'codex', profile_id: codex.id, title: 'Name check', prompt: 'say hi' });
    for (let i = 0; i < 40 && ACTIVE.includes(state().runs.find(r => r.id === run.run.id)?.status); i++) await delay(300);
    await s.selectAgent('Name check', { settle: 0 });
    const chat = await s.agentView(run.run.id,{view:'chat'});
    const labels = {};
    await chat.waitFor(`!!document.querySelector('#agent-account')?.innerText.trim()`, 15000).catch(() => {}); // the header fills in after the run's account arrives
    labels.chatHeader = await chat.eval(`document.querySelector('#agent-account')?.innerText || ''`);
    await cdp.command('Overseer: New Agent');
    await dash.waitFor(`document.body.dataset.mode === 'composer' && document.querySelector('[data-chip="target"]')?.checkVisibility()`, 15000);
    labels.agentChip = await dash.eval(`document.querySelector('[data-chip="target"]').innerText`);
    await dash.eval(`document.querySelector('[data-chip="target"]').click()`);
    await dash.waitFor(`!!document.querySelector('.menu .menu-item')`, 15000);
    labels.agentMenu = await dash.eval(`[...document.querySelectorAll('.menu .menu-item')].map(b => b.innerText.replace(/\\s+/g, ' ').trim())`);
    await cdp.key('Escape');
    labels.accounts = await (await s.accountsView(20000)).eval(`[...document.querySelectorAll('#accounts .atree-row')].map(r => r.innerText.replace(/\\s+/g, ' ').trim())`);
    const twice = t => ['codex', 'claude'].some(h => (String(t).toLowerCase().match(new RegExp(h, 'g')) || []).length > 1);
    const all = [labels.chatHeader, labels.agentChip, ...labels.agentMenu, ...labels.accounts];
    await s.screenshot('names');
    // This computer's own sign-in is named by its account: the shortened email
    // the daemon read, never a fixed phrase.
    const own = state().profiles.find(p => p.id === codex.id)?.account || {};
    labels.signIn = own.email || own.name || '';
    check('account names say the harness once (chat header, agent chip and menu, Accounts view); this computer\'s sign-in is named by its account (AC-235)',
      !all.some(twice) && !!labels.signIn && labels.chatHeader.includes(labels.signIn) && !all.some(t => /existing login|Your login|default login/.test(t)), labels);

    // AC-112: search you can see. Three agents to search among.
    await ready(() => state().runs.filter(r => searchRuns.includes(r.id) && r.status === 'completed').length, count => count === searchRuns.length, 'completed search fixture run IDs');
    const agentsList = () => cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || '')); return [...pane.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent).map(r => ({ label: r.querySelector('.label-name')?.textContent.trim(), description: r.querySelector('.label-description')?.textContent.trim() || '', icon: (r.querySelector('.custom-view-tree-node-item-icon')?.className.match(/codicon-([a-z-]+)/) || [])[1] || '' })); })()`);
    const agentLabels = async () => (await agentsList()).filter(r => r.label && !/^“/.test(r.label)).map(r => r.label);
    // Native completion matters too: timing a search while the final run changes state
    // can put its refresh behind VS Code's 200 ms tree batch. Creation alone is too early.
    await cdp.waitFor(`(() => { const rows = [...document.querySelectorAll('.part.sidebar .monaco-list-row')].filter(r => r.offsetParent); return ['Alpha refactor', 'Beta docs', 'Gamma tests'].every(title => rows.some(r => r.querySelector('.label-name')?.textContent.trim() === title && (r.getAttribute('aria-label') || '').startsWith(title + ', done'))); })()`, 15000, 'three completed native search rows');
    // AC-112 as AC-264 has it: no Search section; the Agents view's search button (⌥⌘F) opens VS Code's
    // input box at the top of the window, and the Agents title says how many the list shows.
    const box = () => cdp.evalWorkbench(`(() => { const w = document.querySelector('.quick-input-widget'); const i = w?.querySelector('input'); if (!w || w.style.display === 'none') return null;
      return { title: w.querySelector('.quick-input-title')?.textContent || '', value: i?.value, focused: i === document.activeElement, placeholder: i?.placeholder || '', prompt: w.querySelector('.quick-input-message')?.textContent || '', filterButton: !!w.querySelector('.codicon-filter, .codicon-filter-filled') }; })()`);
    const panes = await cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .pane-header')].filter(h => h.offsetParent).map(h => h.querySelector('.title')?.textContent.trim() || '')`);
    // From the editor: click into the composer, then ⌥⌘F opens the search box.
    { const at = await s.webviewPoint(dash, '#task'); await cdp.click(at.x, at.y); await dash.waitFor(`document.activeElement?.id === 'task' && document.hasFocus()`, 15000); }
    await cdp.key('f', { meta: true, alt: true });
    const openedFromEditor = await s.searchFocused().then(() => true, () => false);
    await cdp.evalWorkbench(`(${require('./search-timing').toString()})('beta')`);
    await cdp.call('Input.insertText', { text: 'beta' }, cdp.workbench);
    const t0 = Date.now(); let shown = [];
    for (let i = 0; i < 200; i++) { shown = await agentLabels(); if (shown.includes('Beta docs') && !shown.includes('Alpha refactor')) break; await delay(5); }
    const transportObservedMs = Date.now() - t0;
    const timing = await cdp.evalWorkbench(`(() => { const s=window.__overseerSearchTiming; s?.stop(); return s && {inputSeen:s.inputSeen,elapsedMs:s.elapsedMs,shown:s.shown}; })()`);
    const ms = timing?.inputSeen && Number.isFinite(timing.elapsedMs) ? timing.elapsedMs : Infinity;
    await ready(box, value => value?.value === 'beta' && /1 match/.test(value.prompt), 'beta search count');
    const typed = await box();
    await s.screenshot('search-box');
    const said = await s.agentsDescription();
    check('there is no Search section (the side bar is the agents and Accounts); ⌥⌘F from the editor opens the search box; typing filters the list within 200 ms and the Agents title says how many match',
      openedFromEditor && !panes.some(t => /^Search$/i.test(t)) && /^(Agents|Hierarchy)/i.test(panes[0] || '') && typed?.value === 'beta' && /Search agents/.test(typed.title) && typed.filterButton && /1 match/.test(typed.prompt) &&
      shown.includes('Beta docs') && !shown.includes('Alpha refactor') && ms < 200 && /“beta” · 1 match/.test(said), { openedFromEditor, panes, typed, said, ms, transportObservedMs, timing, shown });
    // Escape clears it.
    await cdp.key('Escape');
    await ready(async () => ({ box: await box(), labels: await agentLabels(), description: await s.agentsDescription() }), value => !value.box && value.labels.includes('Alpha refactor') && value.labels.includes('Beta docs') && !/match/.test(value.description), 'Escape restores native agent list');
    shown = await agentLabels();
    const clearedByKey = !(await box()) && shown.includes('Alpha refactor') && shown.includes('Beta docs') && !/match/.test(await s.agentsDescription());
    // From the side bar: ⌥⌘F, type, Enter keeps the filter; the title bar's Clear Search (the mouse) clears it.
    await cdp.command('Overseer: Focus on Agents View');
    await cdp.waitFor(`!!document.activeElement?.closest('.pane') && /^(Agents|Hierarchy)/.test(document.activeElement.closest('.pane').querySelector('.pane-header')?.textContent.trim() || '')`, 15000, 'Agents view keyboard focus');
    await cdp.key('f', { meta: true, alt: true });
    const openedFromSide = await s.searchFocused().then(() => true, () => false);
    await cdp.call('Input.insertText', { text: 'gamma' }, cdp.workbench);
    await ready(async () => ({ box: await box(), labels: await agentLabels() }), value => value.box?.value === 'gamma' && value.labels.includes('Gamma tests') && !value.labels.includes('Alpha refactor'), 'gamma search result');
    await cdp.key('Enter'); await ready(box, value => !value, 'search input closes after Enter');
    const narrowed = (await agentLabels()).includes('Gamma tests') && !(await agentLabels()).includes('Alpha refactor');
    const clearAt = await cdp.waitFor(`(() => { const a = document.querySelector('.pane-header .action-label[aria-label^="Clear Search"]'); if (!a) return null; const r = a.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 15000, 'native Clear Search action after the input box closes');
    if (clearAt) { await cdp.click(clearAt.x, clearAt.y); await ready(agentLabels, labels => labels.includes('Alpha refactor') && labels.includes('Beta docs'), 'Clear Search restores native agents'); }
    shown = await agentLabels();
    const clearedByMouse = !!clearAt && shown.includes('Alpha refactor');
    check('⌥⌘F also works from the side bar; Enter keeps the search; Escape in the box and the title bar\'s Clear Search each clear it and bring the list back', openedFromSide && narrowed && clearedByKey && clearedByMouse, { openedFromSide, narrowed, clearedByKey, clearedByMouse });

    // The status filters: the box's filter button, or Filter Agents… (a VS Code menu).
    const LABEL = { all: 'All', working: 'Working', needs: 'Needs you', done: 'Done', failed: 'Failed', archived: 'Archived' };
    const filterReady = {
      working: labels => labels.includes('Still working') && !labels.includes('Beta docs'),
      done: labels => labels.includes('Beta docs') && !labels.includes('Still working'),
      archived: labels => labels.includes('Alpha refactor') && !labels.includes('Beta docs'),
      all: labels => labels.includes('Beta docs') && labels.includes('Still working') && !labels.includes('Alpha refactor'),
    };
    const pickFilter = async value => {
      await cdp.command('Overseer: Filter Agents…'); await cdp.waitQuickTitle('Show agents'); await cdp.type(LABEL[value]);
      await cdp.waitFor(`(() => { const w = document.querySelector('.quick-input-widget'); return !!w && [...w.querySelectorAll('.monaco-list-row.focused')].some(r => (r.getAttribute('aria-label') || r.textContent).includes(${JSON.stringify(LABEL[value])})); })()`, 15000, `selected ${LABEL[value]} filter`);
      await cdp.key('Enter'); await ready(agentLabels, filterReady[value], `${LABEL[value]} native agent filter`);
    };
    s.ctl('task.archive', { task_id: state().tasks.find(t => t.title === 'Alpha refactor').id, archived: true });
    await ready(agentLabels, labels => !labels.includes('Alpha refactor'), 'archived agent removed from All');
    const running = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'sleep 60'], prompt: '', title: 'Still working' }); loops.push(running.run.id);
    await ready(() => state().runs.find(r => r.id === running.run.id)?.status, status => status === 'running', 'Still working actual run');
    await pickFilter('working'); const onlyWorking = await agentLabels(); const workingSaid = await s.agentsDescription();
    await s.screenshot('filter-working');
    await pickFilter('done'); const onlyDone = await agentLabels();
    await pickFilter('archived'); const onlyArchived = await agentLabels();
    await pickFilter('all'); const everything = await agentLabels();
    check('the status filters narrow the list (Working, Done, Archived) and All brings it back; the Agents title says the filter and how many are shown',
      onlyWorking.includes('Still working') && !onlyWorking.includes('Beta docs') && /Working · 1 agent/.test(workingSaid) && onlyDone.includes('Beta docs') && !onlyDone.includes('Still working') &&
      onlyArchived.includes('Alpha refactor') && !onlyArchived.includes('Beta docs') && everything.includes('Beta docs') && everything.includes('Still working') && !everything.includes('Alpha refactor'),
      { onlyWorking, workingSaid, onlyDone, onlyArchived, everything });
    await pickFilter('working'); await s.screenshot('filter-on');
    await pickFilter('all');
    await theme('Overseer Light'); await cdp.key('f', { meta: true, alt: true }); await s.searchFocused().catch(() => {}); await s.screenshot('search-box-light'); await cdp.key('Escape'); await theme('Overseer Dark');
    s.ctl('run.interrupt', { run_id: running.run.id });
    await ready(() => state().runs.find(r => r.id === running.run.id)?.status, status => status && !ACTIVE.includes(status), 'interrupted actual run');

    // AC113's owner revision retains recent/completed work and never redirects the grid.
    for(let i=0;i<40&&state().runs.some(r=>ACTIVE.includes(r.status));i++)await delay(300);
    await cdp.command('Overseer: Toggle Agent Grid');
    grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length>0`,15000);
    await grid.eval(`(()=>{const input=document.querySelector('.agent-grid-search');input.value='no-such-fixture';input.dispatchEvent(new Event('input'));})()`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===0&&!document.querySelector('#grid-clear-filters').hidden`,15000);
    await s.screenshot('grid-filter-empty');
    check('completed agents remain in the grid and a missing filter offers Clear filters without replacing home',await grid.eval(`/No agents match/.test(document.querySelector('#grid-clear-filters').parentElement.textContent)&&document.body.dataset.gridOnly==='1'`));
    await grid.eval(`document.querySelector('#grid-clear-filters').click()`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length>0`,15000);
    const one=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','i=0; while [ $i -lt 120 ]; do echo "working $i"; i=$((i+1)); sleep 0.5; done'],prompt:'',title:'Lone worker'});loops.push(one.run.id);
    await grid.eval(`(()=>{const input=document.querySelector('.agent-grid-search');input.value='Lone worker';input.dispatchEvent(new Event('input'));})()`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===1`,15000);
    s.ctl('run.interrupt',{run_id:one.run.id});
    await grid.waitFor(`!!document.querySelector('.agent-grid-tile[data-run="${one.run.id}"]')&&/Stopped/.test(document.querySelector('.agent-grid-tile').textContent)`,15000);
    s.ctl('task.archive',{task_id:one.run.task_id,archived:true});
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===0&&!document.querySelector('#grid-clear-filters').parentElement.hidden`,15000);
    check('stopping retains the agent and archiving the last match keeps an empty independent grid',await grid.eval(`document.body.dataset.gridOnly==='1'&&!document.querySelector('#grid-clear-filters').hidden`));
    await grid.eval(`document.querySelector('#grid-clear-filters').click()`);

    // Nine working agents: the grid, in both themes.
    for (let i = 1; i <= 9; i++) {
      const t = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', `i=0; while [ $i -lt 400 ]; do echo "step $i of task ${i}: checking module ${i}.$i"; i=$((i+1)); sleep 0.4; done`], prompt: '', title: ['Split payments', 'Refresh sessions', 'Migrate users', 'Fix flaky test', 'Upgrade deps', 'Docs pass', 'Cache warmup', 'Audit logs', 'Retry policy'][i - 1] });
      loops.push(t.run.id);
    }
    for (let i = 0; i < 40 && state().runs.filter(r => loops.includes(r.id) && r.status === 'running').length < 9; i++) await delay(300);
    await ready(() => state().runs.filter(r => loops.slice(-9).includes(r.id) && r.status === 'running').length, count => count === 9, 'nine actual working agents');
    await cdp.command('View: Show Overseer');
    const counts = [];
    for (const t of ['Overseer Dark', 'Overseer Light']) {
      await theme(t);
      await cdp.command('Overseer: Toggle Agent Grid');
      const nine = await s.editorView(`document.body.dataset.gridOnly==='1'`, 10000);
      await nine.waitFor(`document.body.dataset.vscodeThemeName === ${JSON.stringify(t)} && document.querySelectorAll('.agent-grid-tile').length === 9 && [...document.querySelectorAll('.agent-grid-tile')].every(tile => ${JSON.stringify(loops.slice(-9))}.includes(tile.dataset.run) && tile.querySelector('iframe')?.contentDocument?.body?.dataset.runId === tile.dataset.run && tile.querySelector('iframe')?.contentDocument?.body?.dataset.rendererState === 'ready' && tile.querySelector('iframe')?.contentDocument?.body?.dataset.vscodeThemeName === ${JSON.stringify(t)})`, 20000);
      counts.push(await s.editorView(`document.body.dataset.gridOnly==='1'`, 10000).then(v => v.eval(`document.querySelectorAll('.agent-grid-tile').length`)).catch(() => 0));
      await s.screenshot('grid-nine-' + t.split(' ')[1].toLowerCase());
      await cdp.command('Overseer: Toggle Agent Grid');
      await nine.waitFor(`document.querySelectorAll('.agent-grid-tile').length === 9`, 15000);
    }
    await theme('Overseer Dark');
    check('the grid is captured with nine working agents in both Overseer themes (nine tiles each time)', counts.length === 2 && counts.every(n => n === 9), { counts });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    for (const id of loops) { try { s.ctl('run.interrupt', { run_id: id }); } catch {} }
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
