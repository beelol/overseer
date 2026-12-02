// The account groups layout in the standalone app (AC-310, AC-318, AC-321, AC-326), with SYNTHETIC
// accounts (fixtures/fake-harness/account-cli.js; no real login is read or changed). Before a second
// group: the tree and the task label read as they did before groups, and no "Use" chip. Creating the
// second group asks once, "Should your tasks use all available groups?". Then: the side bar's
// "Accounts" header; the tree, short (only providers with accounts in a group, one "Add account"
// row per group) and full (every provider under every group); an account turned off; the task
// label's group prefix; Overseer's "Use" chip closed in each label state and open; the Agent view's
// account line with the task's groups-and-accounts dropdown open. One theme per run:
// OVERSEER_LAYOUT_THEME is "Overseer Dark" (default) or "Overseer Light". OVERSEER_LAYOUT_SHOTS, when
// set, also gets each screenshot under a plain name. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { ACCOUNT_ROWS } = require('./harness');

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`account-groups-layout-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const shots = process.env.OVERSEER_LAYOUT_SHOTS;
  const keep = (file, name) => { if (shots && file) { fs.mkdirSync(shots, { recursive: true }); fs.copyFileSync(file, path.join(shots, `${name}-${short}.png`)); } };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, harness, env = {}) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, ...env } }); };
  login('desk1:pro', 'codex'); login('deskclaude:max', 'claude');
  const env = { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'groups-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const drawn = short === 'light' ? `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')` : `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`;
    await s.colorTheme(cdp, theme, drawn);

    const side = () => cdp.evalWorkbench(`(() => { const r = document.querySelector('.part.sidebar').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
    const frameClip = async (frame, selector, pad = 8, extra) => {
      const inner = await frame.eval(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.getBoundingClientRect().width > 0); if (!els.length) return null; const rs = els.map(e => e.getBoundingClientRect()); return { l: Math.min(...rs.map(r => r.left)), t: Math.min(...rs.map(r => r.top)), r: Math.max(...rs.map(r => r.right)), b: Math.max(...rs.map(r => r.bottom)), w: innerWidth, h: innerHeight }; })()`);
      if (!inner) return undefined;
      const frames = await cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
      const origin = frame.context.origin || '';
      const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - inner.w) < 3 && Math.abs(x.h - inner.h) < 3) || frames[0];
      const e = extra || { r: 0, b: 0 };
      return { x: Math.max(0, Math.round(f.x + inner.l - pad)), y: Math.max(0, Math.round(f.y + inner.t - pad)), width: Math.round(inner.r - inner.l + pad * 2 + e.r), height: Math.round(inner.b - inner.t + pad * 2 + e.b) };
    };
    const showAccounts = async () => {
      await cdp.host.begin('overseer.accounts.focus', []).catch(() => {});
      await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
    };
    // The agents list is a native tree; the Accounts section is the one accounts tree (a webview
    // view). Both, in side bar order.
    let accountsFrame;
    const rows = async () => {
      const agents = await cdp.evalWorkbench(`(() => {
        const list = [...document.querySelectorAll('.part.sidebar .monaco-list-row')].filter(r => r.offsetParent);
        return list.map(r => ({ level: Number(r.getAttribute('aria-level')), label: (r.querySelector('.label-name')?.textContent || '').trim(), description: (r.querySelector('.label-description')?.textContent || '').trim(), pane: (r.closest('.pane')?.querySelector('.pane-header')?.getAttribute('aria-label') || '') }));
      })()`);
      try { accountsFrame = accountsFrame || await cdp.webview(`document.body.dataset.view === 'accounts' && !!document.querySelector('#accounts .atree')`, 5000); } catch { return agents; }
      const accounts = await accountsFrame.eval(ACCOUNT_ROWS).catch(() => { accountsFrame = undefined; return []; });
      return [...agents, ...accounts.map(r => ({ ...r, pane: 'Accounts' }))];
    };
    const headers = () => cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .pane-header h3.title')].filter(t => t.checkVisibility()).map(t => t.textContent.trim())`);

    // ---------- 1. Only Personal: the tree and the task label read as before groups.
    const first = s.ctl('task.create', { repo, harness: 'claude', prompt: 'Reply OK', title: 'Fix the login page', workspace_mode: 'current' });
    await until(() => s.ctl('state').runs.find(r => r.id === first.run.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    await showAccounts();
    const oneTree = await until(rows, r => r.some(x => x.label === 'Add group'), 30000, 300);
    s.note('tree, one group', oneTree);
    check('with only Personal no group row is drawn', !oneTree.some(r => r.label === 'Personal'), oneTree);
    const h1 = await headers();
    check('the side bar has "Hierarchy" and "Accounts" headers only', h1.join() === 'Hierarchy,Accounts', h1);
    const taskRow1 = oneTree.filter(r => r.label === 'Fix the login page').pop();
    check('with only Personal the task label has no group word', taskRow1 && !/Personal/.test(taskRow1.description), taskRow1);
    keep(await s.screenshot('sidebar-one-group', await side()), '01-sidebar-one-group');
    let home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    check('with only Personal there is no "Use" chip', await home.eval(`!document.getElementById('composer-use') || document.getElementById('composer-use').hidden`));
    keep(await s.screenshot('chips-one-group', await frameClip(home, '.composer-choices', 10)), '02-chips-one-group');

    // ---------- 2. The second group asks once.
    await cdp.host.begin('overseer.addAccountGroup', []).catch(() => {});
    await cdp.input('Add group', 'Work');
    // Asked in Overseer's chat: two choices with what each means, Yes chosen, and OK.
    home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    const asked = await home.waitFor(`(() => { const q = document.getElementById('groups-question'); return q ? { title: q.querySelector('.groups-question-title').textContent, options: [...q.querySelectorAll('.groups-question-option')].map(o => ({ label: o.querySelector('.groups-question-label').textContent, hint: o.querySelector('.groups-question-hint').textContent, checked: o.querySelector('input').checked })), ok: q.querySelector('#groups-question-ok')?.textContent } : null; })()`, 20000, 'the question');
    check('creating the second group asks "Should your tasks use all available groups?" with Yes (chosen) and No, each explained, and OK', asked.title === 'Should your tasks use all available groups?' && asked.options.map(o => o.label).join() === 'Yes,No' && asked.options[0].checked && asked.options.every(o => o.hint) && asked.ok === 'OK', asked);
    keep(await s.screenshot('question', await frameClip(home, '.groups-question', 16)), '03-question-second-group');
    await home.eval(`document.getElementById('groups-question-ok').click()`);
    await until(() => s.ctl('account_group.list', {}), l => l.new_tasks_asked === true, 15000, 200);
    check('the answer is kept: new tasks may use every group that is on', s.ctl('account_group.list', {}).new_tasks === 'all_on');
    check('the question is asked once', await home.eval(`!document.getElementById('groups-question')`));
    const work = s.ctl('account_group.list', {}).groups.find(g => g.name === 'Work').id;
    // Yes's effect on the "Use" chip: every group that is on is checked, so it reads "Any account".
    const useAfterYes = await until(() => home.eval(`(() => { const c = document.getElementById('composer-use'); return c && !c.hidden ? c.querySelector('.chip-label').textContent : null; })()`), t => t === 'Any account', 20000, 250).catch(() => null);
    const usedGroups = s.ctl('account_group.overseer_use', {}).groups;
    check('Yes checks every group that is on in "Use", which reads "Any account"', useAfterYes === 'Any account' && usedGroups.includes('personal') && usedGroups.includes(work), { useAfterYes, usedGroups });

    // Accounts in Work (one signed in), one more in Personal turned off.
    const a = s.ctl('account.create', { provider: 'openai', name: 'ChatGPT A', group_id: work }).account;
    login('worka:team', 'codex', { CODEX_HOME: path.join(a.home, 'codex') });
    const cw = s.ctl('account.create', { provider: 'anthropic', name: 'Claude Work', group_id: work }).account;
    login('workclaude:team', 'claude', { CLAUDE_CONFIG_DIR: path.join(cw.home, 'claude') });
    const b = s.ctl('account.create', { provider: 'openai', name: 'ChatGPT B' }).account;
    login('personalb:plus', 'codex', { CODEX_HOME: path.join(b.home, 'codex') });
    s.ctl('account.set_enabled', { id: b.id, enabled: false });
    const second = s.ctl('task.create', { repo, harness: 'claude', profile_id: cw.id, prompt: 'Reply OK', title: 'Draft the Q3 report', workspace_mode: 'current' });
    await until(() => s.ctl('state').runs.find(r => r.id === second.run.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    s.ctl('account_group.overseer_use.set', { groups: ['personal', work] });

    // ---------- 3. The tree, short and full; the task labels with their group.
    await showAccounts();
    // Give the Accounts section most of the side bar, so the whole tree is drawn.
    const sash = await cdp.evalWorkbench(`(() => {
      const pane = [...document.querySelectorAll('.part.sidebar .split-view-view')].find(v => /^Accounts/.test(v.querySelector('.pane-header')?.getAttribute('aria-label') || ''));
      if (!pane) return null; const top = pane.getBoundingClientRect().top;
      const s = [...document.querySelectorAll('.part.sidebar .monaco-sash.horizontal')].map(e => e.getBoundingClientRect()).filter(r => r.width > 0).sort((a, b) => Math.abs(a.top + a.height / 2 - top) - Math.abs(b.top + b.height / 2 - top))[0];
      return s ? { x: s.left + s.width / 2, y: s.top + s.height / 2, top } : null; })()`);
    if (sash && sash.top > 260) { await cdp.drag({ x: sash.x, y: sash.y }, { x: sash.x, y: 240 }); await delay(600); }
    const tree = await until(rows, r => r.some(x => x.label === 'Work') && r.some(x => x.label === 'Claude Work') && r.some(x => x.label === 'Add account'), 30000, 300);
    s.note('tree, short', tree);
    const under = (t, name) => { const i = t.findIndex(r => r.level === 1 && r.label === name); const out = []; for (const r of t.slice(i + 1)) { if (r.level === 1) break; out.push(r); } return out; };
    check('short tree: Work lists only the providers with accounts in it, and one Add account row', under(tree, 'Work').filter(r => r.level === 2).map(r => r.label).join() === 'ChatGPT,Claude,Add account', under(tree, 'Work'));
    check('an account turned off: its own checkbox unchecked, dimmed, no "off" word', tree.some(r => r.label === 'ChatGPT B' && r.checked === false && r.dim && r.description === ''), tree.find(r => r.label === 'ChatGPT B'));
    check('every group and account row has its checkbox, and no "on"/"off" words', tree.filter(r => r.pane === 'Accounts' && (r.level === 1 ? r.label !== 'Add group' : r.level === 3)).every(r => r.checked !== null) && !tree.some(r => r.pane === 'Accounts' && /^(on|off)$/.test(r.description)), tree.filter(r => r.pane === 'Accounts'));
    const taskRow2 = tree.filter(r => r.label === 'Draft the Q3 report').pop();
    check('the task label carries its group as a prefix', taskRow2 && /\bWork · /.test(taskRow2.description), taskRow2);
    keep(await s.screenshot('sidebar-short-tree', await side()), '04-sidebar-tree-short');
    // The full tree, through the setting the switch between the two styles reads.
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false, 'overseer.accountsTree': 'full' });
    const full = await until(rows, r => under(r, 'Work').filter(x => x.level === 2).length >= 3 && !r.some(x => x.label === 'Add account'), 30000, 300).catch(() => null);
    s.note('tree, full', full);
    check('full tree: every provider is listed under Work, each with its add button', !!full, full && under(full, 'Work'));
    keep(await s.screenshot('sidebar-full-tree', await side()), '05-sidebar-tree-full');
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false, 'overseer.accountsTree': 'short' });

    // ---------- 4. Overseer's "Use" chip: every label state, then open.
    home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    const states = [
      ['any', { groups: ['personal', work], accounts: [] }, 'Any account'],
      ['one-group', { groups: [work], accounts: [] }, 'Work'],
      ['one-account', { groups: [], accounts: [a.id] }, 'ChatGPT A'],
      ['two-accounts', { groups: [], accounts: [a.id, cw.id] }, '2 accounts'],
      ['none', { groups: [], accounts: [] }, 'No account'],
    ];
    // A third group, made the same way: the question is not asked again.
    await cdp.host.begin('overseer.addAccountGroup', []).catch(() => {});
    await cdp.input('Add group', 'Client A');
    const client = (await until(() => s.ctl('account_group.list', {}).groups.find(g => g.name === 'Client A'), g => !!g, 15000, 200)).id;
    await delay(2500);
    check('the third group asks nothing: the question is asked once', await home.eval(`!document.getElementById('groups-question')`) && s.ctl('account_group.list', {}).new_tasks === 'all_on');
    // With Yes, a new group is checked in "Use" too (AC-321's rule), so it still reads "Any account".
    check('with Yes, the third group is checked in "Use" too', s.ctl('account_group.overseer_use', {}).groups.includes(client), s.ctl('account_group.overseer_use', {}).groups);
    states.splice(2, 0, ['two-groups', { groups: [work, client], accounts: [] }, '2 groups']);
    states[0][1].groups.push(client);
    for (const [name, pick, label] of states) {
      s.ctl('account_group.overseer_use.set', pick);
      const shown = await until(() => home.eval(`(() => { const c = document.getElementById('composer-use'); return c && !c.hidden ? c.querySelector('.chip-label').textContent : null; })()`), t => t === label, 20000, 250).catch(() => null);
      check(`the "Use" chip reads "${label}"`, shown === label, shown);
      keep(await s.screenshot(`use-${name}`, await frameClip(home, '.composer-choices', 10)), `06-use-chip-${name}`);
    }
    s.ctl('account_group.overseer_use.set', { groups: ['personal', work], accounts: [] });
    s.ctl('account_group.set_enabled', { id: client, enabled: false });
    await until(() => home.eval(`document.getElementById('composer-use')?.querySelector('.chip-label')?.textContent`), t => t === 'Any account', 20000, 250).catch(() => null);
    const chipLook = await home.eval(`(() => { const u = document.getElementById('composer-use'), t = document.getElementById('target'); const cu = getComputedStyle(u), ct = getComputedStyle(t); return { height: [u.offsetHeight, t.offsetHeight], radius: [cu.borderRadius, ct.borderRadius], background: [cu.backgroundImage, ct.backgroundImage], border: [cu.borderColor, ct.borderColor], icon: !!u.querySelector('.codicon-account') }; })()`);
    check('the "Use" chip looks like its neighbours, with the accounts icon', chipLook.height[0] === chipLook.height[1] && chipLook.radius[0] === chipLook.radius[1] && chipLook.background[0] === chipLook.background[1] && chipLook.icon, chipLook);
    await home.eval(`document.getElementById('composer-use').click()`);
    await home.waitFor(`!!document.querySelector('.menu[aria-label="Accounts Overseer may use"]')`, 10000);
    const menuItems = await home.eval(`[...document.querySelectorAll('.menu[aria-label="Accounts Overseer may use"] .menu-item')].map(b => ({ label: b.querySelector('.menu-label').textContent, checked: b.getAttribute('aria-checked'), disabled: b.disabled, hint: b.querySelector('.menu-hint')?.textContent || '' }))`);
    await delay(500); // the menu's fade-in
    check('open, it has a checkbox per group; a group that is off is unchecked, can\'t be checked, and says off', menuItems.some(i => i.label === 'Client A' && i.checked === 'false' && i.disabled && i.hint === 'off') && menuItems.some(i => i.label === 'Work' && i.checked === 'true'), menuItems);
    keep(await s.screenshot('use-open', await frameClip(home, '.composer-choices, .menu[aria-label="Accounts Overseer may use"]', 10)), '07-use-chip-open');
    await home.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.querySelector('.menu') && document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);

    // ---------- 5. The Agent view's account line: where the task started, with the icon that opens
    // the task's groups and accounts.
    await s.selectRun(second.run.id);
    const view = await s.agentView(second.run.id);
    const line = await until(() => view.eval(`(() => { const acct = document.getElementById('agent-account'), icon = document.getElementById('agent-groups'); return acct ? { account: acct.textContent, title: acct.title, icon: !!icon && !icon.hidden } : null; })()`), h => h && /Work · Claude Work/.test(h.account) && h.icon, 20000, 250).catch(() => null);
    check('the Agent view\'s account line shows where the task started, with its groups icon', !!line, line);
    // In the tabs row (the header of PR #628), right-aligned: after the tabs, ending at the row's end.
    const placed = await view.eval(`(() => { const row = document.getElementById('view-row'), slot = document.getElementById('agent-account-slot'), lineEl = document.getElementById('agent-account-line'), tabs = document.getElementById('view-mode'); if (!row || !slot || !lineEl || !tabs) return null;
      const r = row.getBoundingClientRect(), l = lineEl.getBoundingClientRect(), t = tabs.getBoundingClientRect(), pad = parseFloat(getComputedStyle(row).paddingRight) || 0;
      return { inRow: row.contains(slot) && slot.contains(lineEl), sameRow: Math.abs((l.top + l.bottom) / 2 - (r.top + r.bottom) / 2) <= 2, afterTabs: l.left >= t.right, right: Math.round(r.right - pad - l.right) }; })()`);
    check('the account line sits at the end of the tabs row, right-aligned', !!placed && placed.inRow && placed.sameRow && placed.afterTabs && Math.abs(placed.right) <= 2, placed);
    keep(await s.screenshot('agent-account-line', await frameClip(view, '#agent-head', 0)), '08-agent-account-line');
    await view.eval(`document.getElementById('agent-groups').click()`);
    await view.waitFor(`!!document.querySelector('.atree-popup')`, 10000); await delay(300);
    const taskMenu = await view.eval(`[...document.querySelectorAll('.atree-popup .menu-head, .atree-popup .atree-row, .atree-popup .menu-item')].map(b => b.classList.contains('menu-head') ? '# ' + b.textContent : b.classList.contains('atree-row') ? '  '.repeat(Number(b.getAttribute('aria-level'))) + (b.querySelector('.atree-check') ? (b.querySelector('.atree-check').getAttribute('aria-checked') === 'true' ? '[x] ' : '[ ] ') : '') + b.querySelector('.atree-label').textContent : b.querySelector('.menu-label').textContent)`);
    check('the task\'s switcher is the one accounts tree: "Switch to" and "This agent may use" (a checkbox per group and account), and no "Overseer may switch accounts"', taskMenu.includes('# Switch to') && taskMenu.includes('# This agent may use') && taskMenu.some(t => /^\s+\[[x ]\] Work$/.test(t)) && !taskMenu.some(t => /may switch accounts/i.test(t)), taskMenu);
    keep(await s.screenshot('agent-account-menu', await frameClip(view, '#agent-head, .atree-popup', 0)), '09-agent-account-menu');
    await view.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
