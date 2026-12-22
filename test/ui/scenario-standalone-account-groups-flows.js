// Account groups, the remaining flows in the standalone app (AC-309, AC-313, AC-315, AC-316,
// AC-318, AC-320, AC-323), with a SYNTHETIC account CLI standing in for Claude Code and Codex
// (fixtures/fake-harness/account-cli.js: turns answer at once, fail unless signed in, and end on a
// usage limit when the prompt says "use up the limit"; no real login, harness or model is used).
// New Task's "Add account…" asks for a label and a group (Personal first) and adds the account
// there; every Codex account in Work with Work off makes New Task say so, and its link opens the
// Accounts view; New Task's picker dims Work's accounts with "Work is off" and choosing one does
// nothing; the agent's account picker is one list of every group and account, those that are off
// or not signed in disabled with why on the row, and switching from it moves the next turn there,
// with the header label before and after and the switch line; the usage-limit card lists every
// account and dims those that are off with why; Overseer's own account off with Continuity on answers on another account and says
// which; a phone (the reference phone, over the real gateway) turns Work off and the Mac's status
// bar and Accounts view follow. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot, ACCOUNT_ROWS } = require('./harness');
const { Phone, freePort } = require('./ref-phone');

(async () => {
  const s = new Session('standalone-account-groups-flows'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, harness, env = {}) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, ...env } }); };
  login('deskclaude:max', 'claude'); login('deskcodex:plus', 'codex');
  const netFile = path.join(s.root, 'net.json');
  fs.writeFileSync(netFile, JSON.stringify({ system: 'connected', baseline: { by_name: true, by_ip: true }, providers: { openai: true, anthropic: true } }));
  const env = { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1',
    // Continuity's probes read this file (no real request): both providers answer, so a task that
    // may switch can go on at its usage limit by Continuity's own path.
    OVERSEER_TEST_NET: netFile, OVERSEER_CONTINUITY_PROBES: 'on', OVERSEER_TEST_CONTINUITY_TICK_MS: '400', OVERSEER_TEST_PROBE_MS: '400', OVERSEER_TEST_PROBE_IDLE_MS: '400' };
  let cdp, phone;
  try {
    const repo = makeRepo(path.join(s.root, 'groups-flows'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const home = () => s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    let h = await home();
    await h.waitFor('window.__overseer.state().loaded === true', 30000);

    const work = s.ctl('account_group.add', { name: 'Work' }).group.id;
    const claude = (name, who, group = work) => { const a = s.ctl('account.create', { provider: 'anthropic', name, group_id: group }).account; login(who, 'claude', { CLAUDE_CONFIG_DIR: path.join(a.home, 'claude') }); return a; };
    const w1 = claude('Claude W1', 'worka:team'), w2 = claude('Claude W2', 'workb:team'), w3 = claude('Claude W3', 'workc:team');
    s.ctl('account.set_enabled', { id: w3.id, enabled: false });
    const accounts = () => s.ctl('account.list', {}).accounts;

    // ---------- AC-309: New Task's "Add account…": a label, then the group, Personal first.
    await cdp.command('Overseer: New Agent');
    await delay(800);
    const comp = await s.editorView(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')`);
    await comp.waitFor(`!document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`, 20000);
    const openGroup = async name => {
      await comp.eval(`window.OverseerUI.closeMenu(); document.querySelector('[data-chip="target"]').click()`);
      await comp.waitFor(`[...document.querySelectorAll('.menu-group-toggle')].some(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(name)})`, 10000);
      await comp.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(name)}); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    };
    // An account item under a harness's heading, by its label.
    const item = (group, label) => `[...document.querySelectorAll('.menu .menu-item')].find(b => b.closest('.menu-group')?.getAttribute('aria-label') === ${JSON.stringify(group)} && (b.querySelector('.menu-label')?.textContent || '').trim() === ${JSON.stringify(label)})`;
    await openGroup('Claude Code');
    await comp.waitFor(`!!document.getElementById('composer-add-account-claude')`, 10000);
    await delay(500); // the menu's fade-in, so the picture is not taken mid-fade
    await s.screenshot('new-task-add-account');
    await comp.eval(`document.getElementById('composer-add-account-claude').click()`);
    // Finishing without a label is refused: Enter on an empty box says a label is required and
    // the box stays, and no account is made.
    const countBefore = accounts().length;
    await cdp.input('Label for the', '');
    const emptyRefused = await cdp.evalWorkbench(`(() => { const w = document.querySelector('.quick-input-widget'); return w && w.style.display !== 'none' ? { title: w.querySelector('.quick-input-title')?.textContent || '', message: w.querySelector('.quick-input-message')?.textContent || '' } : null; })()`);
    check('Add account can\'t finish without a label: "A label is required", the box stays, no account is made', !!emptyRefused && /Label for the/.test(emptyRefused.title) && /A label is required/.test(emptyRefused.message) && accounts().length === countBefore, emptyRefused);
    await cdp.input('Label for the', 'Claude N');
    await cdp.waitQuickTitle('Add the account to which group?');
    const firstGroup = await cdp.evalWorkbench(`(() => { const rows = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index)); return (rows[0]?.querySelector('.label-name')?.textContent || '').trim(); })()`);
    await cdp.pick('Add the account to which group?', 'Work');
    const added = await until(() => accounts().find(a => a.name === 'Claude N'), a => !!a, 15000, 250).catch(() => null);
    check('New Task\'s "Add account…" asks for a label, then the group with Personal first, and adds the account there', !!added && added.group_id === work && firstGroup === 'Personal', { added: added && { name: added.name, group: added.group_id }, firstGroup });
    await cdp.key('Escape').catch(() => {});

    // ---------- AC-316: every Codex account in Work, Work off: New Task says so, and its link opens the Accounts view.
    s.ctl('account.move', { id: 'system-codex', group_id: work });
    const chatgpt = s.ctl('account.create', { provider: 'openai', name: 'ChatGPT W', group_id: work }).account;
    login('workcodex:plus', 'codex', { CODEX_HOME: path.join(chatgpt.home, 'codex') });
    await s.ctl('account.list', {});
    // Codex on this computer's sign-in (named by its email, "des…@example.invalid"), picked while Work is on.
    const pickCodex = async () => {
      await openGroup('Codex');
      const label = await comp.waitFor(`(() => { const b = [...document.querySelectorAll('.menu .menu-item')].find(b => b.closest('.menu-group')?.getAttribute('aria-label') === 'Codex' && /…@/.test(b.querySelector('.menu-label')?.textContent || '') && !b.disabled); return b ? b.querySelector('.menu-label').textContent.trim() : null; })()`, 15000, 'the Codex default login in New Task');
      await comp.eval(`${item('Codex', label)}?.click()`);
      await comp.eval(`window.OverseerUI.closeMenu()`);
    };
    await pickCodex();
    await comp.eval(`(() => { const t = document.querySelector('.view-composer:not([hidden]) #task'); t.value = 'Reply OK'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    s.ctl('account_group.set_enabled', { id: work, enabled: false });
    const note = await until(() => comp.eval(`(() => { const n = document.querySelector('.view-composer:not([hidden]) .composer-note'); return n ? { text: n.textContent, fix: [...n.querySelectorAll('button, a')].map(b => b.textContent.trim()) } : null; })()`), x => x && /group that is off/.test(x.text), 20000, 250).catch(() => null);
    check('New Task says every Codex account is in a group that is off (Work), with an "Account groups" link', !!note && /Every Codex account is in a group that is off \(Work\)\. Turn one on to start\./.test(note.text) && note.fix.includes('Account groups'), note);
    await s.screenshot('new-task-codex-all-off');
    // The Accounts section collapsed first, so the picture after the click shows what it did.
    await cdp.evalWorkbench(`(() => { const h = [...document.querySelectorAll('.part.sidebar .pane-header')].find(x => /^Accounts/.test(x.getAttribute('aria-label') || '')); if (h && h.getAttribute('aria-expanded') === 'true') h.click(); })()`);
    await until(() => cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .pane-header')].find(x => /^Accounts/.test(x.getAttribute('aria-label') || ''))?.getAttribute('aria-expanded')`), v => v === 'false', 5000, 200).catch(() => null);
    await comp.eval(`[...document.querySelectorAll('.view-composer:not([hidden]) .composer-note button, .view-composer:not([hidden]) .composer-note a')].find(b => b.textContent.trim() === 'Account groups').click()`);
    const opened = await until(() => cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.part.sidebar .pane')].find(p => /^Accounts/.test(p.querySelector('.pane-header')?.getAttribute('aria-label') || '')); if (!pane) return null; const body = pane.querySelector('.pane-body')?.getBoundingClientRect(); return { expanded: pane.querySelector('.pane-header')?.getAttribute('aria-expanded') === 'true', focused: pane.contains(document.activeElement), height: Math.round(body?.height || 0) }; })()`), x => x && x.expanded && x.focused && x.height > 40, 15000, 250).catch(() => null);
    check('the link opens the Accounts view with the focus in it', !!opened, opened);
    await s.screenshot('accounts-view-from-new-task');

    // ---------- AC-313: New Task's picker dims Work's accounts with "Work is off"; choosing one does nothing.
    const readW1 = async () => { await openGroup('Claude Code'); return comp.eval(`(() => { const b = ${item('Claude Code', 'Claude W1')}; return b ? { disabled: b.disabled, hint: (b.querySelector('.menu-hint')?.textContent || '').trim() } : null; })()`); };
    const dim = await until(readW1, x => x && x.hint === 'Work is off', 20000, 500).catch(() => readW1());
    check('New Task\'s picker dims a Work account with "Work is off"', !!dim && dim.disabled && dim.hint === 'Work is off', dim);
    const chipBefore = await comp.eval(`document.querySelector('[data-chip="target"]').title`);
    await comp.eval(`${item('Claude Code', 'Claude W1')}?.click()`);
    await delay(700);
    const chipAfter = await comp.eval(`document.querySelector('[data-chip="target"]').title`);
    check('choosing a dimmed account in New Task does nothing', chipAfter === chipBefore && !/Claude W1/.test(chipAfter), { chipBefore, chipAfter });
    await s.screenshot('new-task-work-off');
    await comp.eval(`window.OverseerUI.closeMenu()`);
    s.ctl('account_group.set_enabled', { id: work, enabled: true });

    // ---------- AC-318: the agent's picker is the accounts this agent may use; unticking its own
    // account moves it at its next turn.
    const started = s.ctl('task.create', { repo, harness: 'claude', profile_id: w1.id, prompt: 'Reply OK', title: 'Sort the inbox', workspace_mode: 'current' });
    const taskId = started.task.id;
    const settled = id => until(() => s.ctl('state').runs.find(r => r.id === id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    await settled(started.run.id);
    await s.selectRun(started.run.id);
    let view = await s.agentView(started.run.id);
    const headerLabel = v => v.eval(`(document.getElementById('agent-account')?.textContent || '').trim()`);
    const labelBefore = await until(() => headerLabel(view), t => /Work · .*Claude W1/.test(t), 20000, 250).catch(() => headerLabel(view));
    check('the agent header says "Work · …Claude W1" before the switch, at the end of the tabs row', /Work · .*Claude W1/.test(labelBefore) && await view.eval(`!!document.querySelector('#view-row #agent-account-slot #agent-account-line #agent-account')`), labelBefore);
    await view.eval(`document.getElementById('agent-groups').click()`);
    await view.waitFor(`!!document.querySelector('.atree-popup')`, 10000);
    // One list of every group and account: the ones this agent may use are ticked; those that
    // can't be used are disabled and say why on the row.
    const menuShape = await view.eval(`(() => { const p = document.querySelector('.atree-popup'); return { heads: [...p.querySelectorAll('.menu-head')].map(h => h.textContent), trees: p.querySelectorAll('.atree').length, text: p.textContent }; })()`);
    check('the picker is one list: "Accounts this agent may use" and no "Switch to"', menuShape.heads.join('|') === 'Accounts this agent may use' && menuShape.trees === 1 && !/switch to/i.test(menuShape.text), menuShape);
    const offeredNow = () => view.eval(`[...document.querySelectorAll('.atree-popup .atree .atree-row[aria-level="3"]')].map(r => ({ id: (r.id || '').replace('agent-menu-allow-', ''), label: r.querySelector('.atree-label').textContent, disabled: r.querySelector('.atree-check')?.getAttribute('aria-disabled') === 'true', dim: r.classList.contains('dim'), why: r.querySelector('.atree-desc')?.textContent || '', checked: r.querySelector('.atree-check')?.getAttribute('aria-checked') }))`);
    const offered = await offeredNow();
    const groupsShown = await view.eval(`[...document.querySelectorAll('.atree-popup .atree .atree-row[aria-level="1"]')].map(r => r.querySelector('.atree-label').textContent)`);
    const ticked = offered.filter(o => o.checked === 'true' && !o.disabled).map(o => o.id);
    const offeredRow = id => offered.find(o => o.id === id);
    const usableOn = accounts().filter(a => a.enabled !== false && a.usable !== false).map(a => a.id);
    check('the picker lists every group and account: Work\'s and Personal\'s accounts that are on and signed in are ticked',
      groupsShown.slice().sort().join() === 'Personal,Work' && ticked.includes(w1.id) && ticked.includes(w2.id) && ticked.includes('system-claude') && ticked.every(id => usableOn.includes(id)), { groupsShown, offered, usableOn });
    const [own, off3, unsigned] = [offeredRow(w1.id), offeredRow(w3.id), offeredRow(added?.id)];
    check('a row that can\'t be used is disabled and says why: "Turned off", "Not signed in"; the agent\'s own says "This agent\'s account"',
      !!own && !!off3 && !!unsigned && off3.disabled && off3.dim && off3.checked === 'false' && off3.why === 'Turned off'
        && unsigned.disabled && /Not signed in/.test(unsigned.why) && !own.disabled && own.why.startsWith("This agent's account"), { off3, unsigned, own });
    await s.screenshot('task-menu-may-use');
    // Unticking its own account and Personal leaves Claude W2 and ChatGPT W; nothing is switched now.
    await view.eval(`document.getElementById('agent-menu-allow-${w1.id}').click()`);
    await view.eval(`document.getElementById('agent-menu-allow-personal').querySelector('.atree-check').click()`);
    const allowedNow = await until(() => s.ctl('state').tasks.find(t => t.id === taskId)?.allowed_accounts, a => Array.isArray(a) && !a.includes(w1.id) && !a.includes('system-claude'), 15000, 250).catch(() => null);
    const ownAfter = await until(async () => (await offeredNow()).find(o => o.id === w1.id), o => !!o && /moves at its next turn/.test(o.why), 15000, 250).catch(() => null);
    check('unticking its own account says it moves at its next turn; the global switches stay on, and it has not moved yet',
      !!allowedNow && !!ownAfter && accounts().find(a => a.id === w1.id).enabled !== false && s.ctl('state').runs.find(r => r.id === started.run.id).profile_id === w1.id, { allowedNow, ownAfter });
    await s.screenshot('task-menu-unticked');
    await view.eval(`window.OverseerAccountTree.close()`);
    s.ctl('run.follow_up', { run_id: started.run.id, prompt: 'Reply OK again' });
    // A move inside one agent keeps the task's run: the view stays on it.
    const successor = await until(() => s.ctl('state').runs.find(r => r.id === started.run.id), r => r && r.profile_id === w2.id, 30000, 250).catch(() => null);
    check('its next turn moved the task to Claude W2, on the same run (one thread)', !!successor && s.ctl('state').runs.filter(r => r.task_id === taskId).length === 1, successor && { profile: successor.profile_id });
    if (!successor) throw Error('no switch');
    await settled(successor.id);
    // Ticked again: the limit card below picks among them.
    s.ctl('run.accounts.allow', { run_id: successor.id, kind: 'account', id: w1.id, allowed: true });
    s.ctl('run.accounts.allow', { run_id: successor.id, kind: 'group', id: 'personal', allowed: true });
    // The header names the account it runs on now; its tooltip says where it started.
    const headerTip = v => v.eval(`document.getElementById('agent-account')?.title || ''`);
    const tipAfter = await until(() => headerTip(view), t => /Started on Work · .*Claude W1/.test(t), 20000, 250).catch(() => headerTip(view));
    const labelAfter = await headerLabel(view);
    check('after the switch the header says it runs on "Work · …Claude W2", and its tooltip says it started on Claude W1', /Work · .*Claude W2/.test(labelAfter) && /Runs on Work · .*Claude W2 now/.test(tipAfter) && /Started on Work · .*Claude W1/.test(tipAfter), { labelAfter, tipAfter });
    let chat = await s.agentView(successor.id, { view: 'chat' });
    // The switch card: from which account to which and why are its tooltip.
    const line = await until(() => chat.eval(`(document.querySelector('.sys.account-switch')?.title.split('\\n')[0] || null)`), t => !!t, 20000, 250).catch(() => null);
    check('the chat\'s Continuity card says the account changed, from which to which and why ("you moved it")', !!line && /^Switched this agent to Work · Claude W2 \(was Work · Claude W1\): you moved it$/.test(line.trim()), line);
    await s.screenshot('task-switched');

    // ---------- AC-313: with Continuity off, Overseer shows the limit card and
    // waits; the usage-limit card is two controls: "Retry when it resets" and one split button, "Continue
    // on <next account>", the account Continuity's own path picks among those that are on. Its
    // chevron opens every account drawn like the Accounts tree: groups, providers, accounts; those
    // that are off (Personal's and Client's here) dimmed with why and not pickable.
    const client = s.ctl('account_group.add', { name: 'Client' }).group.id;
    claude('Claude C', 'clienta:team', client);
    s.ctl('account_group.set_enabled', { id: client, enabled: false });
    s.ctl('account_group.set_enabled', { id: 'personal', enabled: false });
    s.ctl('settings.set', { values: { enabled: false } });
    check('Continuity is off for the limit card', s.ctl('settings.get', {}).settings.enabled === false);
    s.ctl('run.follow_up', { run_id: successor.id, prompt: 'use up the limit' });
    await settled(successor.id);
    const cardShape = `(() => { const c = [...document.querySelectorAll('.limit-card')].pop(); if (!c || !c.querySelector('.limit-actions')) return null;
      return { controls: [...c.querySelector('.limit-actions').children].filter(x => !x.classList.contains('limit-show-exact')).map(x => x.classList.contains('split-btn') ? 'split:' + x.querySelector('.limit-continue').textContent : x.textContent.trim()),
        continues: c.querySelectorAll('.limit-continue').length, none: c.querySelector('.limit-none')?.textContent || null }; })()`;
    const card = await until(() => chat.eval(cardShape), x => x && x.controls.length > 1, 30000, 300).catch(() => null);
    check('the usage-limit card has two controls: Retry, and one "Continue on Work · Claude W1" split button (no per-account buttons)',
      !!card && card.controls.length === 2 && /^Retry/.test(card.controls[0]) && card.controls[1] === 'split:Continue on Work · Claude W1' && card.continues === 1, card);
    // The one accounts tree: a checkbox on every group and account, no on/off words.
    const treeRows = `[...document.querySelectorAll('.atree-popup .atree-row')].map(r => ({ level: Number(r.getAttribute('aria-level')), kind: r.className.match(/atree-(group|provider|account)/)?.[1], label: r.querySelector('.atree-label').textContent, why: r.querySelector('.atree-desc')?.textContent || '', pick: r.classList.contains('pickable'), dim: r.classList.contains('dim'), next: r.getAttribute('aria-selected') === 'true', checked: r.querySelector('.atree-check') ? r.querySelector('.atree-check').getAttribute('aria-checked') === 'true' : null, id: r.id }))`;
    const openSelect = async () => { if (!await chat.eval(`!!document.querySelector('.atree-popup')`)) await chat.eval(`[...document.querySelectorAll('.limit-card')].pop().querySelector('.limit-continue-more').click()`); const got = await until(() => chat.eval(treeRows), r => r.length > 0, 10000, 200).catch(() => []); await delay(500); /* the select's fade-in, before any picture */ return got; };
    const rows = await openSelect();
    const acct = name => rows.find(r => r.kind === 'account' && r.label === name);
    const under = (group, test) => { const at = rows.findIndex(g => g.kind === 'group' && g.label === group); const end = rows.findIndex((g, i) => i > at && g.kind === 'group'); const inside = rows.slice(at + 1, end < 0 ? rows.length : end).filter(r => r.kind === 'account'); return at >= 0 && inside.length > 0 && inside.every(test); };
    check("its select is every account as the Accounts tree draws it: Client, Personal and Work, then providers, then accounts; off ones dimmed with why",
      rows.filter(r => r.kind === 'group').map(r => r.label).sort().join() === 'Client,Personal,Work' && rows.every(r => (r.kind === 'group') === (r.level === 1)) && rows.some(r => r.kind === 'provider' && r.label === 'Claude' && r.level === 2)
        && rows.find(r => r.label === 'Client')?.checked === false && under('Client', r => /Client is off$/.test(r.why) && !r.pick) && acct('Claude W3')?.checked === false && acct('Claude W3')?.why === '' && acct('Claude W3')?.dim && !acct('Claude W3')?.pick
        && rows.filter(r => r.kind === 'group' || r.kind === 'account').every(r => r.checked !== null) && rows.find(r => r.label === 'Personal')?.checked === false
        && under('Personal', r => /Personal is off$/.test(r.why) && !r.pick)
        && acct('Claude W1')?.pick && acct('Claude W1')?.next && acct('Claude W2')?.why === 'reached its usage limit' && acct('ChatGPT W')?.pick, rows);
    // The select never covers the card's own words (its title, text and reset time).
    const covers = `(() => { const p = document.querySelector('.atree-popup')?.getBoundingClientRect(); const c = [...document.querySelectorAll('.limit-card')].pop(); if (!p || !c) return 'missing'; return [...c.querySelectorAll('.error-head, .text, .limit-reset')].filter(x => { const r = x.getBoundingClientRect(); return r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top; }).map(x => x.className); })()`;
    const covered = await chat.eval(covers);
    check("the select doesn't cover the card's own words", Array.isArray(covered) && covered.length === 0, covered);
    await s.screenshot('limit-card-select-open');
    const runsBefore = s.ctl('state').runs.length;
    await chat.eval(`document.querySelector('.atree-popup .atree-row[data-row="profile:${w3.id}"]')?.click()`);
    await delay(800);
    check('choosing a dimmed account does nothing', s.ctl('state').runs.length === runsBefore);
    // The same card and select in Overseer Light.
    // Drawn means the workbench is no longer dark and the chat itself has repainted light (a
    // 'vs' class alone also matched while the dark theme was still drawn).
    const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
    await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await chat.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
    await cdp.waitFor(bright.replace('document.body', "document.querySelector('.part.sidebar')"), 20000, 'the side bar drawn in Overseer Light');
    await cdp.renderedInput();
    await delay(600);
    await chat.eval(`window.OverseerAccountTree.close()`);
    s.note('theme drawn', { workbench: await cdp.evalWorkbench(`document.querySelector('.monaco-workbench').className + ' | ' + document.title + ' | ' + getComputedStyle(document.querySelector('.monaco-workbench .part.sidebar') || document.body).backgroundColor`), chat: await chat.eval(`document.body.className + ' | ' + getComputedStyle(document.body).backgroundColor`) });
    await s.screenshot('limit-card-light');
    await openSelect();
    const coveredLight = await chat.eval(covers);
    check("in Overseer Light too, the select doesn't cover the card's own words", Array.isArray(coveredLight) && coveredLight.length === 0, coveredLight);
    await s.screenshot('limit-card-select-open-light');
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await chat.waitFor(`!${bright}`, 20000, 'the chat drawn in Overseer Dark');
    await cdp.waitFor(`!${bright.replace('document.body', "document.querySelector('.part.sidebar')")}`, 20000, 'the side bar drawn in Overseer Dark');
    await cdp.renderedInput();
    await delay(600);
    await chat.eval(`window.OverseerAccountTree.close()`);
    await s.screenshot('limit-card-dark');
    // Picking one from the select moves the task there (here ChatGPT W, not the button's Claude W1).
    await openSelect();
    await chat.eval(`document.getElementById('limit-pick-${chatgpt.id}').click()`);
    // Another agent's account, in the same thread: the task's run takes it.
    const picked = await until(() => s.ctl('state').runs.find(r => r.task_id === taskId && r.profile_id === chatgpt.id), r => !!r, 30000, 300).catch(() => null);
    check('picking an account in the select moves the task there (ChatGPT W), on the same run', !!picked && picked.id === successor.id, picked && { id: picked.id, profile: picked.profile_id, harness: picked.harness });
    // Personal and Client stay off for the next three steps: a task may use every account that
    // is on, so each step leaves on only the accounts its move can go to.
    // Its turn ends before the next task writes in the same checkout.
    // (The same run: its turn on ChatGPT W is sent again just after the switch, so wait for it to end there.)
    if (picked) await until(() => s.ctl('state').runs.find(r => r.id === picked.id), r => !!r && r.profile_id === chatgpt.id && !['queued', 'starting', 'running', 'failed'].includes(r.status), 60000, 300).catch(() => null);

    // ---------- Continuity on: Overseer sends an owner-started task's next turn
    // to another account of the same agent that is on when its account reached its usage limit
    // (Claude W1 -> Claude W4, never a ChatGPT account); no card, and the chat says where it went
    // and why. Claude W2's limit above holds until its reset, 3 hours away, so Claude W4 is added.
    const w4 = claude('Claude W4', 'workd:team');
    s.ctl('settings.set', { values: { enabled: true } });
    const free = s.ctl('task.create', { repo, harness: 'claude', profile_id: w1.id, prompt: 'Reply OK', title: 'Tidy the changelog', workspace_mode: 'current' });
    await settled(free.run.id);
    s.ctl('run.follow_up', { run_id: free.run.id, prompt: 'use up the limit' });
    const went = await until(() => s.ctl('state').runs.find(r => r.id === free.run.id), r => !!r && r.profile_id !== w1.id, 60000, 300).catch(() => null);
    const wentTo = went && accounts().find(a => a.id === went.profile_id);
    check('with Continuity on, Overseer sends the owner\'s Claude task at its usage limit to another Work Claude account, Claude W4 (same agent, same run), never to ChatGPT', !!went && went.profile_id === w4.id && !!wentTo && wentTo.group_id === work && went.harness === 'claude' && s.ctl('state').runs.filter(r => r.task_id === free.task.id).length === 1, went && { harness: went.harness, account: wentTo && wentTo.name });
    if (went) {
      await cdp.host.begin('overseer.selectRun', [went.id]).catch(() => {});
      const freeChat = await s.agentView(went.id, { view: 'chat', ms: 45000 });
      const said = await until(() => freeChat.eval(`(document.querySelector('.sys.account-switch')?.title.split('\\n')[0] || null)`), t => !!t, 20000, 250).catch(() => null);
      const cards = await freeChat.eval(`document.querySelectorAll('.limit-card').length`);
      check('no limit card, and the Continuity card says where it went: "Switched this agent to Work · Claude W4 (was Work · Claude W1): its account reached its usage limit"',
        cards === 0 && !!said && /^Switched this agent to Work · Claude W4 \(was Work · Claude W1\): its account reached its usage limit/.test(said.trim()), { said, cards });
      await s.screenshot('limit-continuity-moved');
      await settled(went.id).catch(() => null);
    }

    // ---------- The owner's report A task's chat is open; its
    // account is turned off; the owner's reply from that chat goes on the other account. The same
    // view stays on the task (no reload, no "Open it"), shows the earlier conversation, one switch
    // line, then the reply; the labels name the new account; one model call for the message.
    const keep = s.ctl('task.create', { repo, harness: 'claude', profile_id: w1.id, prompt: 'Reply OK', title: 'Plan the launch', workspace_mode: 'current' });
    await settled(keep.run.id);
    // Claude W2 off: Claude W4 is the only other Claude account that is on.
    s.ctl('account.set_enabled', { id: w2.id, enabled: false });
    await cdp.host.begin('overseer.selectRun', [keep.run.id]).catch(() => {});
    const keepView = await s.agentView(keep.run.id, { view: 'chat', ms: 45000 });
    await keepView.waitFor(`/hello from worka@/.test(document.body.textContent)`, 20000);
    await keepView.eval(`window.__sameView = 'kept'`);
    const startsBefore = s.ctl('state').turns[keep.run.id]?.length || 0;
    // The owner starts typing on W1. Moving the run must not also send
    // the existing draft to W4 without a fresh choice.
    await keepView.eval(`(() => {
      const p = document.getElementById('prompt');
      p.focus();
      p.value = 'Now the budget';
      p.dispatchEvent(new Event('input', { bubbles: true }));
      p.setSelectionRange(8, 14);
    })()`);
    s.ctl('account.set_enabled', { id: w1.id, enabled: false });
    // The attempted follow-up triggers Continuity. The old destination is
    // refused before the model starts, and the draft is returned for review.
    await keepView.eval(`document.getElementById('send').click()`);
    const reuse = '.composer-note.warn:not([hidden]) button';
    await keepView.waitFor(`document.querySelector('${reuse}')?.textContent.includes('Claude W4')`, 20000);
    const kept = await keepView.eval(`(() => {
      const p = document.getElementById('prompt');
      document.getElementById('send').click();
      return document.getElementById('send').disabled && p.value === 'Now the budget'
        && p.selectionStart === 8 && p.selectionEnd === 14;
    })()`);
    check('the selected text is intact and no turn went to the new account', kept &&
      s.ctl('state').turns[keep.run.id].length === startsBefore);
    await s.screenshot('unsent-account-switch');
    await keepView.eval(`document.querySelector('${reuse}').click()`);
    check('choosing the new account does not itself send the draft',
      await keepView.eval(`document.getElementById('prompt').value === 'Now the budget' && !document.getElementById('send').disabled`)
      && s.ctl('state').turns[keep.run.id].length === startsBefore);
    await keepView.eval(`document.getElementById('send').click()`);
    const answered = await until(() => keepView.eval(`/hello from workd@/.test(document.body.textContent)`), x => x, 45000, 300).catch(() => false);
    const thread = await keepView.eval(`(() => { const all = [...document.querySelectorAll('.msg, .sys, .turn-foot:not([hidden])')]; const at = n => all.findIndex(e => n.test(e.textContent)); return { same: window.__sameView === 'kept', earlier: at(/hello from worka@/), done: all.findIndex(e => e.classList.contains('turn-foot') && /^Done/.test(e.textContent)), line: at(/^ContinuitySwitched this agent to/), reply: at(/hello from workd@/), mine: at(/^Now the budget/), text: document.querySelector('.sys.account-switch:last-of-type')?.title.split('\\n')[0] || [...document.querySelectorAll('.sys.account-switch')].pop()?.textContent || '', opens: document.querySelectorAll('[data-continuity="open"]').length, brief: /You are continuing a task/.test(document.body.textContent) }; })()`);
    check('the open chat stays on the task (the same view, no reload): earlier reply, its Done, then the switch line, then the reply, with no "Open it" and no handoff brief',
      answered && thread.same && thread.earlier >= 0 && thread.done > thread.earlier && thread.line > thread.done && thread.reply > thread.line && thread.opens === 0 && !thread.brief, thread);
    check('the Continuity card reads "Switched this agent to Work · Claude W4 (was Work · Claude W1): Claude W1 was turned off"', /^Switched this agent to Work · Claude W4 \(was Work · Claude W1\): Claude W1 was turned off$/.test((thread.text || '').trim()), thread.text);
    const keptRuns = s.ctl('state').runs.filter(r => r.task_id === keep.task.id);
    const turnsAfter = s.ctl('state').turns[keep.run.id] || [];
    check('one model call for the message: the same run, one new turn (the message itself), no handoff turn', keptRuns.length === 1 && keptRuns[0].profile_id === w4.id && turnsAfter.length === startsBefore + 1 && turnsAfter[turnsAfter.length - 1].prompt === 'Now the budget', { runs: keptRuns.length, turns: turnsAfter.map(t => t.prompt) });
    const keepHeader = await until(() => headerLabel(keepView), t => /Claude W4/.test(t), 15000, 250).catch(() => headerLabel(keepView));
    const keepMeta = await keepView.eval(`(document.querySelector('.meta-account')?.textContent || '').trim()`);
    check('every label names the account it runs on now: the header and the chat\'s account say "Work · …Claude W4"', /Work · .*Claude W4/.test(keepHeader) && /Work · .*Claude W4/.test(keepMeta), { keepHeader, keepMeta });
    await s.screenshot('thread-stays-after-account-off');
    await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await keepView.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
    await cdp.renderedInput(); await delay(600);
    await s.screenshot('thread-stays-after-account-off-light');
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await keepView.waitFor(`!${bright}`, 20000, 'the chat drawn in Overseer Dark');
    s.ctl('account.set_enabled', { id: w1.id, enabled: true });

    // ---------- AC-314, AC-328: a Claude task that asks first loses its account and the only other
    // account that is on is Codex (ChatGPT W): it goes on there by itself, still asking first
    // (Codex's app server).
    const asks = s.ctl('task.create', { repo, harness: 'claude', profile_id: w1.id, prompt: 'Reply OK', title: 'Check the invoices', workspace_mode: 'current', permission_mode: 'manual' });
    await settled(asks.run.id);
    for (const id of [w4.id, 'system-codex']) s.ctl('account.set_enabled', { id, enabled: false });
    s.ctl('account.set_enabled', { id: w1.id, enabled: false });
    try { s.ctl('run.follow_up', { run_id: asks.run.id, prompt: 'Reply OK again' }); } catch {}
    // Another agent, the same thread: the task's run takes the Codex account.
    const movedOn = await until(() => s.ctl('state').runs.find(r => r.task_id === asks.task.id && r.profile_id === chatgpt.id), r => !!r, 30000, 300).catch(() => null);
    check('a Claude task that asks first, losing its account, goes on on the Codex account by itself, still asking first, in the same thread', !!movedOn && movedOn.id === asks.run.id && s.ctl('state').runs.filter(r => r.task_id === asks.task.id).length === 1 && movedOn.harness === 'codex-app' && movedOn.permission_mode?.mode === 'manual', movedOn && { id: movedOn.id, harness: movedOn.harness, mode: movedOn.permission_mode });
    // The moved turn runs on Codex's app server, asking first (approval on-request, read-only), and
    // the chat on screen says where it went and why.
    const ran = movedOn ? await until(() => s.ctl('state').runs.find(r => r.id === movedOn.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300).catch(() => null) : null;
    check('the moved turn actually runs there and finishes', !!ran && ran.status === 'completed', ran && { status: ran.status, reason: ran.exit_reason });
    if (movedOn) {
      await s.selectRun(movedOn.id);
      const movedChat = await s.agentView(movedOn.id, { view: 'chat' });
      const onScreen = await until(() => movedChat.eval(`(() => ({ line: document.querySelector('.sys.account-switch')?.title.split('\\n')[0] || null, said: [...document.querySelectorAll('.msg, .md, .assistant, .message')].map(e => e.textContent).join(' ') }))()`), x => !!x.line && /codex app fixture reply/.test(x.said), 30000, 300).catch(() => null);
      check('on screen: the Continuity card says it moved to Work · ChatGPT W because Claude W1 was turned off, and Codex answered asking first',
        !!onScreen && /^Switched this agent to Work · ChatGPT W \(was Work · Claude W1\): Claude W1 was turned off$/.test(onScreen.line.trim()) && /approval on-request/.test(onScreen.said), onScreen);
      await s.screenshot('moved-ask-first-on-codex');
      // The switch to another agent in Overseer Light too (the same thread).
      await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await movedChat.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
      await cdp.renderedInput(); await delay(600);
      await s.screenshot('moved-ask-first-on-codex-light');
      await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await movedChat.waitFor(`!${bright}`, 20000, 'the chat drawn in Overseer Dark');
    }

    // ---------- AC-323: Overseer's account off with Continuity on: the reply moves, and says which account answered.
    s.ctl('account.set_enabled', { id: w2.id, enabled: true });
    s.ctl('account_group.set_enabled', { id: 'personal', enabled: true });
    s.ctl('client.preferences.set', { manual: { account: w2.id, harness: 'claude', model: '' } });
    h = await home();
    s.ctl('overseer.send', { text: 'Reply OK', surface: 'vscode', harness: 'claude' });
    const first = await until(() => s.ctl('overseer.session', {}).run_id, r => !!r, 30000, 300);
    await until(() => s.ctl('state', { include_hidden: true }).runs.find(r => r.id === first), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    s.ctl('account_group.set_enabled', { id: work, enabled: false });
    const sent = s.ctl('overseer.send', { text: 'And now?', surface: 'vscode' });
    const moved = await until(() => h.eval(`(() => { const c = document.querySelector('.home-card.card-account_moved'); return c ? c.textContent : null; })()`), t => !!t, 30000, 300).catch(() => null);
    check("Overseer's reply moves to an account that is on, and the conversation says which answered", !!sent.moved_to && /^Personal · /.test(sent.moved_to) && !!moved && moved.includes(`Overseer answers on ${sent.moved_to}`) && /Overseer's account \(Work · Claude W2\) is turned off/.test(moved), { sent: sent.moved_to, moved });
    await s.screenshot('overseer-reply-moved');
    s.ctl('account_group.set_enabled', { id: work, enabled: true });

    // ---------- AC-320: the phone turns Work off; the Mac's status bar and Accounts view follow.
    const port = await freePort();
    s.ctl('gateway.enable', { port });
    const code = s.ctl('gateway.pair_start').code;
    phone = new Phone({ name: 'Test Phone', platform: 'ios', instance: s.baseEnv().OVERSEER_INSTANCE || undefined });
    const pairing = phone.pair(code); pairing.catch(() => {});
    const waiting = await until(() => s.ctl('gateway.status').pairing?.waiting?.[0], w => !!w, 20000, 200);
    s.ctl('gateway.pair_confirm', { request: waiting.request, accept: true });
    await pairing;
    phone.keepAlive(8000);
    await cdp.key('Escape').catch(() => {});
    const bar = () => cdp.evalWorkbench(`[...document.querySelectorAll('.statusbar-item')].filter(e => e.offsetParent && /Personal|Work/.test(e.textContent)).map(e => e.textContent.trim()).join(' ')`);
    await until(bar, t => /Work/.test(t) && !/Work off/.test(t), 15000, 250);
    const off = await phone.ask('account_group.set_enabled', { id: work, enabled: false }, 'phone-work-off');
    const barAfter = await until(bar, t => /Work off/.test(t), 15000, 250).catch(() => bar());
    await cdp.host.begin('overseer.accounts.focus', []).catch(() => {});
    const accountsFrame = await cdp.webview(`document.body.dataset.view === 'accounts' && !!document.querySelector('#accounts .atree')`, 15000).catch(() => null);
    const row = accountsFrame ? await until(() => accountsFrame.eval(ACCOUNT_ROWS).then(r => r.find(x => x.level === 1 && x.label === 'Work')), x => !!x && x.checked === false, 15000, 250).catch(() => null) : null;
    check("the phone's switch shows on the Mac at once: the status bar says Work off and the Accounts view's Work row is off", !off.error && /Work off/.test(barAfter) && !!row, { reply: off.error || 'ok', bar: barAfter, row });
    await s.screenshot('mac-after-phone-switch');
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    try { phone?.close(); } catch {}
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
