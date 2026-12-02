// Account groups in the standalone app (AC-308, AC-309, AC-310, AC-311, AC-317), with a SYNTHETIC
// account CLI (fixtures/fake-harness/account-cli.js; no real login is read or changed). The
// Accounts view (the short tree, the default): its "Accounts" header; groups at the top, each with
// its switch; under each group only the providers with accounts in it, then that group's accounts,
// and one "Add account" row. Adds an account from Work's Add account row and one from the command
// that asks for its group, adds, renames and deletes an empty group, moves an account by "Move to
// group" and by drag, turns Work off from the status bar, restarts the app and the daemon and sees
// Work still off, in Overseer Dark and Overseer Light, and at a narrowed side bar without
// horizontal overflow. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot, ACCOUNT_ROWS } = require('./harness');

(async () => {
  const s = new Session('standalone-account-groups'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const desktopLogin = (who, harness) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } }); };
  desktopLogin('desk1:pro', 'codex'); desktopLogin('deskclaude:max', 'claude');
  const env = { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'groups-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const work = s.ctl('account_group.add', { name: 'Work' }).group.id;
    s.ctl('account.create', { provider: 'openai', name: 'ChatGPT A', group_id: work });
    s.ctl('account.create', { provider: 'openai', name: 'ChatGPT B' });
    // The Accounts section is the one accounts tree, a webview view.
    let av;
    const showAccounts = async () => {
      av = await s.accountsView(30000);
      await av.waitFor(`${ACCOUNT_ROWS}.some(r => r.level === 1 && r.label === 'Personal')`, 30000, 'the Accounts tree with its groups');
    };
    const rows = () => av.eval(ACCOUNT_ROWS);
    const rowEl = (label, level) => `[...document.querySelectorAll('#accounts .atree-row')].find(r => (r.querySelector('.atree-label')?.textContent || '').trim() === ${JSON.stringify(label)}${level ? ` && r.getAttribute('aria-level') === '${level}'` : ''})`;
    const until = async (what, probe, ms = 20000) => { const end = Date.now() + ms; let last; while (Date.now() < end) { last = await probe(); if (last) return last; await delay(250); } throw Error(`${what}: ${JSON.stringify(last)}`); };
    await showAccounts();
    await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
    // Adding Work asked the one question, "Should your tasks use all available groups?" (its own
    // picture and checks are the layout scenario's). It is answered first, so it covers nothing here.
    const home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('groups-question')`, 60000);
    await home.eval(`document.getElementById('groups-question-ok').click()`);
    await home.waitFor(`!document.getElementById('groups-question')`, 10000, 'the question answered');
    // Give the Accounts view most of the side bar (it shares it with the agents list).
    const growAccounts = async () => {
      const sash = await cdp.evalWorkbench(`(() => {
        const pane = [...document.querySelectorAll('.part.sidebar .split-view-view')].find(v => /^Accounts/.test(v.querySelector('.pane-header')?.getAttribute('aria-label') || ''));
        if (!pane) return null; const top = pane.getBoundingClientRect().top;
        const s = [...document.querySelectorAll('.part.sidebar .monaco-sash.horizontal')].map(e => e.getBoundingClientRect()).filter(r => r.width > 0).sort((a, b) => Math.abs(a.top + a.height / 2 - top) - Math.abs(b.top + b.height / 2 - top))[0];
        return s ? { x: s.left + s.width / 2, y: s.top + s.height / 2, top } : null; })()`);
      s.note('accounts sash', sash);
      if (sash && sash.top > 200) { await cdp.drag({ x: sash.x, y: sash.y }, { x: sash.x, y: 140 }); await delay(600); }
    };
    await growAccounts();

    // The tree (AC-310): the "Accounts" header; groups at level 1, providers at 2, accounts at 3,
    // one Add account row per group, Add group last; a checkbox on every group and every account, and no "on"/"off" words beside them.
    const headers = await cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .pane-header h3.title')].filter(t => t.checkVisibility()).map(t => t.textContent.trim())`);
    check('the side bar has its "Accounts" header (only Hierarchy and Accounts have titles)', headers.join() === 'Hierarchy,Accounts', headers);
    const tree = await until('the grouped tree', async () => { const r = await rows(); return r.some(x => x.label === 'ChatGPT A') && r.some(x => x.label === 'Add group') ? r : null; });
    s.note('tree', tree);
    const groups = tree.filter(r => r.level === 1).map(r => r.label);
    check('groups are the top level, Personal first, Add group last', groups.join() === 'Personal,Work,Add group', groups);
    const under = name => { const i = tree.findIndex(r => r.level === 1 && r.label === name); const out = []; for (const r of tree.slice(i + 1)) { if (r.level === 1) break; out.push(r); } return out; };
    check('under Work only the provider it has accounts in, then one Add account row', under('Work').filter(r => r.level === 2).map(r => r.label).join() === 'ChatGPT,Add account', under('Work'));
    check('under Personal its providers with accounts, then Add account', under('Personal').filter(r => r.level === 2).map(r => r.label).slice(-1)[0] === 'Add account' && under('Personal').some(r => r.level === 2 && r.label === 'ChatGPT'), under('Personal'));
    check("Work's ChatGPT A sits under Work › ChatGPT, one level in", under('Work').some(r => r.level === 3 && r.label === 'ChatGPT A') && !under('Personal').some(r => r.label === 'ChatGPT A'), under('Work'));
    const indents = await av.eval(`[1, 2, 3].map(l => { const r = [...document.querySelectorAll('#accounts .atree-row[aria-level="' + l + '"]')][0]; return r ? Math.round(r.querySelector('.atree-twistie').getBoundingClientRect().left) : null; })`);
    check('each level is indented further, as the tree was before groups', indents[0] < indents[1] && indents[1] < indents[2], indents);
    check('each group row has its switch', tree.filter(r => r.level === 1 && r.label !== 'Add group').every(r => r.checked !== null), tree.filter(r => r.level === 1));
    check('each account row has its own switch', tree.filter(r => r.level === 3).every(r => r.checked !== null), tree.filter(r => r.level === 3));
    check('no "on"/"off" words beside a checkbox', !tree.some(r => /^(on|off)$/i.test(r.description)), tree.map(r => [r.label, r.description]));
    await s.screenshot('account-groups-dark');

    // An account's own checkbox: ChatGPT B off, and on again, from its row.
    await av.eval(`${rowEl('ChatGPT B', 3)}.querySelector('.atree-check').click()`);
    await until('ChatGPT B off in the store', () => s.ctl('account.list', {}).accounts.find(a => a.name === 'ChatGPT B')?.enabled === false);
    const offRow = await until('ChatGPT B unchecked and dimmed in the view', async () => (await rows()).find(r => r.label === 'ChatGPT B' && r.checked === false && r.dim));
    check("an account's own checkbox turns it off: unchecked and dimmed, no words beside it", !!offRow && offRow.description === '', offRow);
    await s.screenshot('account-groups-account-off-dark');
    await av.eval(`${rowEl('ChatGPT B', 3)}.querySelector('.atree-check').click()`);
    await until('ChatGPT B on again', () => s.ctl('account.list', {}).accounts.find(a => a.name === 'ChatGPT B')?.enabled !== false);
    // A group folds and unfolds by its chevron.
    await av.eval(`${rowEl('Work', 1)}.querySelector('.atree-twistie').click()`);
    const folded = await until('Work folded', async () => { const r = await rows(); return !r.some(x => x.label === 'ChatGPT A') ? r : null; });
    check('a group folds by its chevron', folded.find(x => x.label === 'Work')?.expanded === 'false', folded.filter(x => x.level === 1));
    await av.eval(`${rowEl('Work', 1)}.querySelector('.atree-twistie').click()`);
    await until('Work unfolded', async () => (await rows()).some(x => x.label === 'ChatGPT A'));

    // Add an account from Work's Add account row (AC-309): it asks for a label, and lands in Work.
    await av.eval(`(() => { let group = ''; for (const r of document.querySelectorAll('#accounts .atree-row')) { const l = r.querySelector('.atree-label').textContent.trim(); if (r.getAttribute('aria-level') === '1') group = l; else if (group === 'Work' && r.getAttribute('aria-level') === '2' && l === 'Add account') { r.click(); return true; } } return false; })()`);
    await cdp.pick('Add account: provider', 'OpenAI');
    await cdp.input('Label for the', 'ChatGPT C');
    await delay(1200);
    await cdp.key('Escape');
    const created = await until('ChatGPT C in the store', () => s.ctl('account.list', {}).accounts.find(a => a.name === 'ChatGPT C'));
    check("an account added from Work's Add account row is in Work", created && created.group_id === work, created);
    // From anywhere else it asks for its group, with Personal first (AC-309).
    await cdp.host.begin('overseer.addProfile', []).catch(() => {});
    await cdp.pick('Add account: provider', 'OpenAI');
    await cdp.input('Label for the', 'ChatGPT D');
    await cdp.pick('Add the account to which group?', 'Work');
    await delay(1200);
    await cdp.key('Escape');
    const asked = await until('ChatGPT D in the store', () => s.ctl('account.list', {}).accounts.find(a => a.name === 'ChatGPT D'));
    check('an account added from elsewhere goes into the group picked for it', asked && asked.group_id === work, asked);

    // Add a group and delete it while it is empty (AC-308, from the view).
    await cdp.host.begin('overseer.addAccountGroup', []).catch(() => {});
    await cdp.input('Add group', 'Client A');
    const clientA = await until('Client A in the store', () => s.ctl('account_group.list', {}).groups.find(g => g.name === 'Client A'));
    await until('Client A in the view', async () => (await rows()).some(r => r.level === 1 && r.label === 'Client A'));
    const emptyGroup = await until('Client A with its Add account row', async () => { const r = await rows(); const i = r.findIndex(x => x.level === 1 && x.label === 'Client A'); const out = []; for (const x of r.slice(i + 1)) { if (x.level === 1) break; out.push(x); } return out.length >= 1 ? out : null; });
    check('a group with no accounts has just its Add account row', emptyGroup.map(x => x.label).join() === 'Add account', emptyGroup);
    // Rename from its row (AC-308).
    await av.eval(`${rowEl('Client A', 1)}.querySelector('[data-action="overseer.renameAccountGroup"]').click()`);
    await cdp.input('Rename Client A', 'Client B');
    await until('Client A renamed in the store', () => s.ctl('account_group.list', {}).groups.some(g => g.id === clientA.id && g.name === 'Client B'));
    await until('Client B in the view', async () => (await rows()).some(r => r.level === 1 && r.label === 'Client B'));
    check('a group is renamed from its row', true);
    await av.eval(`${rowEl('Client B', 1)}.querySelector('[data-action="overseer.deleteAccountGroup"]').click()`);
    await until('Client A deleted', () => !s.ctl('account_group.list', {}).groups.some(g => g.id === clientA.id));
    check('an empty group is deleted from its row', true);
    check('a group with accounts offers no delete', await av.eval(`!${rowEl('Work', 1)}.querySelector('[data-action="overseer.deleteAccountGroup"]')`));

    // Move by "Move to group" (AC-310): ChatGPT B from Personal to Work, from its row's menu.
    await av.eval(`${rowEl('ChatGPT B', 3)}.querySelector('.atree-more').click()`);
    await av.waitFor(`!!document.getElementById('accounts-menu-overseer-moveAccountToGroup')`, 10000, 'Move to Group in the menu');
    const menuItems = await av.eval(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map(l => l.textContent)`);
    check("an account's menu keeps the native tree's actions", ['Sign In…', 'Rename Account…', 'Move to Group…', 'Turn Account Off', 'Remove Account…'].every(x => menuItems.includes(x)), menuItems);
    await av.eval(`document.getElementById('accounts-menu-overseer-moveAccountToGroup').click()`);
    await cdp.pick('Move ChatGPT B to group', 'Work');
    await until('ChatGPT B moved by the menu', () => s.ctl('account.list', {}).accounts.find(a => a.name === 'ChatGPT B')?.group_id === work);
    check('"Move to group" moves an account', true);

    // Move by drag: ChatGPT B back onto the Personal row.
    await until('ChatGPT B under Work in the view', async () => { const r = await rows(); const i = r.findIndex(x => x.level === 1 && x.label === 'Work'); return r.slice(i).some(x => x.label === 'ChatGPT B'); });
    await av.eval(`(() => { const from = ${rowEl('ChatGPT B', 3)}, to = ${rowEl('Personal', 1)}; const dt = new DataTransfer();
      from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })); to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
    await until('ChatGPT B dragged to Personal', () => s.ctl('account.list', {}).accounts.find(a => a.name === 'ChatGPT B')?.group_id === 'personal', 10000);
    check('dragging an account onto a group moves it', true);

    // The status bar switch (AC-317): one click turns Work off; the store, the view and the text follow.
    const bar = () => cdp.evalWorkbench(`[...document.querySelectorAll('.statusbar-item')].filter(e => e.offsetParent && /Personal|Work/.test(e.textContent)).map(e => e.textContent.trim())`);
    const before = await until('the group switches in the status bar', async () => { const b = await bar(); return b.length >= 2 ? b : null; });
    check('the status bar reads "Personal · Work"', before.join(' ').replace(/\s+/g, ' ').includes('Personal · Work'), before);
    const workItem = await cdp.evalWorkbench(`(() => { const e = [...document.querySelectorAll('.statusbar-item')].find(e => e.offsetParent && /·\\s*Work/.test(e.textContent)); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await cdp.click(workItem.x, workItem.y);
    await until('Work off in the store', () => s.ctl('account_group.list', {}).groups.find(g => g.id === work)?.enabled === false);
    const after = await until('the status bar says Work off', async () => { const b = await bar(); return b.some(t => /Work off/.test(t)) ? b : null; });
    check('one click in the status bar turns Work off, and the text follows', true, after);
    const offTree = await until('the view shows Work off', async () => { const r = await rows(); return r.some(x => x.level === 1 && x.label === 'Work' && x.checked === false) ? r : null; });
    check("Work's checkbox is unchecked, and its accounts dim and say Work is off", offTree.some(r => r.label === 'ChatGPT A' && r.dim && /Work is off/.test(r.description)), offTree.filter(r => r.level === 3));
    await s.screenshot('account-groups-work-off-dark');

    // Overseer Light: the same tree, from the theme's own tokens.
    await s.colorTheme(cdp, 'Overseer Light', `/overseer-light|vs\\b(?!-dark)/.test(document.querySelector('.monaco-workbench').className)`);
    await delay(800);
    const lightTree = await until('the tree in Overseer Light', async () => { const r = await rows(); return r.some(x => x.level === 1 && x.label === 'Work' && x.checked === false) ? r : null; });
    check('Overseer Light draws the same tree', lightTree.filter(r => r.level === 1).map(r => r.label).join() === 'Personal,Work,Add group', lightTree.filter(r => r.level === 1));
    check('Overseer Light keeps the Accounts header', (await cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .pane-header h3.title')].filter(t => t.checkVisibility()).map(t => t.textContent.trim())`)).join() === 'Hierarchy,Accounts');
    await s.screenshot('account-groups-light');
    await s.colorTheme(cdp, 'Overseer Dark', `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);

    // Narrowed: drag the side bar's edge in, then no horizontal overflow in the view.
    const edge = await cdp.evalWorkbench(`(() => { const side = document.querySelector('.part.sidebar').getBoundingClientRect(); const s = [...document.querySelectorAll('.monaco-sash.vertical')].map(e => e.getBoundingClientRect()).filter(r => r.height > 0).sort((a, b) => Math.abs(a.left - side.right) - Math.abs(b.left - side.right))[0]; return s ? { x: s.left + s.width / 2, y: s.top + s.height / 2, right: side.right } : null; })()`);
    if (edge) { await cdp.drag({ x: edge.x, y: edge.y }, { x: edge.x - Math.max(0, edge.right - 220), y: edge.y }); await delay(800); }
    const sideWidth = await cdp.evalWorkbench(`document.querySelector('.part.sidebar').offsetWidth`);
    const inView = await av.eval(`({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })`);
    const narrow = { width: sideWidth, ...inView };
    check('no horizontal overflow in the Accounts view at a narrowed side bar', narrow && narrow.width <= 260 && narrow.scroll <= narrow.client + 1, narrow);
    await s.screenshot('account-groups-narrow-dark');

    // Kept on disk (AC-311): restart the app and the daemon; Work is still off.
    await s.quit(); await s.stopDaemonAndWait();
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    check('after restarting the app and the daemon, Work is still off', s.ctl('account_group.list', {}).groups.find(g => g.id === work)?.enabled === false);
    await showAccounts();
    await growAccounts();
    await until('the view shows Work still off', async () => (await rows()).some(x => x.level === 1 && x.label === 'Work' && x.checked === false));
    // The picture is taken after the restart: the tree and the status bar as the new window draws them.
    await s.screenshot('account-groups-work-off-after-restart');
    check('the view shows Work still off after the restart', true);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
