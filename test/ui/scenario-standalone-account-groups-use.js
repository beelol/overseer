// Account groups in use, in the standalone app (AC-313, AC-314, AC-316, AC-318, AC-321, AC-323,
// AC-324), with a SYNTHETIC account CLI standing in for Claude Code
// (fixtures/fake-harness/account-cli.js: its turns answer at once and fail unless signed in; no
// real login, harness or model is used). Creating the second group asks nothing;
// a task's label carries its group; an account turned off from the Accounts view moves the task's
// next turn to another account that is on, with a line in the chat, and with none left the
// message fails with the reason and a Send again; the agent's account picker is one list (the
// Accounts view's tree and switches) that redraws while open and switches the agent to an account
// of another group; with Work off the pickers dim its accounts with "Work is off" and New Task says
// no account can start; Overseer's own account off fails its message with a link to the setting;
// the "Use" chip keeps its choice across a restart. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { ACCOUNT_ROWS } = require('./harness');

(async () => {
  const s = new Session('standalone-account-groups-use'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, env = {}) => { fs.writeFileSync(next, who); cp.execFileSync(cli, ['auth', 'login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, ...env } }); };
  login('deskclaude:max');
  const env = { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'groups-use'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const home = () => s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    let h = await home();
    await h.waitFor('window.__overseer.state().loaded === true', 30000);

    // ---------- A second group asks nothing: a task may use every account that is on.
    await cdp.host.begin('overseer.addAccountGroup', []).catch(() => {});
    await cdp.input('Add group', 'Work');
    const work = (await until(() => s.ctl('account_group.list', {}).groups.find(g => g.name === 'Work'), g => !!g, 20000, 250)).id;
    const useChip = () => h.eval(`document.getElementById('composer-use')?.querySelector('.chip-label')?.textContent || null`);
    const useFirst = await until(useChip, t => !!t, 15000, 250).catch(() => null);
    const listed = s.ctl('account_group.list', {});
    check('the second group asks nothing, and no setting for new tasks is kept', await h.eval(`!document.getElementById('groups-question')`) && !('new_tasks' in listed) && !('new_tasks_asked' in listed), Object.keys(listed));
    check('the "Use" chip takes the new group in: every group was checked', useFirst === 'Any account', useFirst);
    // "Use" on Personal only from here, so the chip's own steps below check Work themselves.
    s.ctl('account_group.overseer_use.set', { groups: ['personal'], accounts: [] });
    await until(useChip, t => t === 'Personal', 15000, 250).catch(() => null);

    // Two Claude accounts in Work, each signed in in its own folder.
    const w1 = s.ctl('account.create', { provider: 'anthropic', name: 'Claude W1', group_id: work }).account;
    login('worka:team', { CLAUDE_CONFIG_DIR: path.join(w1.home, 'claude') });
    const w2 = s.ctl('account.create', { provider: 'anthropic', name: 'Claude W2', group_id: work }).account;
    login('workb:team', { CLAUDE_CONFIG_DIR: path.join(w2.home, 'claude') });
    const started = s.ctl('task.create', { repo, harness: 'claude', profile_id: w1.id, prompt: 'Reply OK', title: 'Draft the Q3 report', workspace_mode: 'current' });
    const taskId = started.task.id;
    await until(() => s.ctl('state').runs.find(r => r.id === started.run.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);

    // ---------- AC-318: the agents list labels the task with its group.
    // The Hierarchy is Overseer's own list: the row's words (its tree description, and the account it
    // shows on its second line), from its page.
    const rowDesc = async () => { const r = (await s.agentRows()).find(r => r.label === 'Draft the Q3 report'); if (!r) return null;
      const shown = await (await s.hierarchy()).eval(`[...document.querySelectorAll('.alist-row')].find(r => r.dataset.label === 'Draft the Q3 report')?.querySelector('.alist-account-label')?.textContent || ''`).catch(() => '');
      return shown || r.description; };
    const before = await until(rowDesc, d => d && /Work · /.test(d), 20000, 250).catch(() => null);
    check('the agents list labels the task "Work · …" before a switch', !!before, before);

    // This computer's own sign-in is off for the next steps, so Claude W2 is the only other
    // account that is on.
    s.ctl('account.set_enabled', { id: 'system-claude', enabled: false });

    // ---------- AC-324: one account turned off from the Accounts view says "off".
    // The Accounts side bar is the one accounts tree: the account's own checkbox turns it off.
    const av = await s.accountsView(20000);
    await av.waitFor(`${ACCOUNT_ROWS}.some(r => r.label === 'Claude W1')`, 15000, 'Claude W1 in the Accounts tree');
    await av.eval(`[...document.querySelectorAll('#accounts .atree-row')].find(r => r.querySelector('.atree-label').textContent.trim() === 'Claude W1').querySelector('.atree-check').click()`);
    await until(() => s.ctl('account.list', {}).accounts.find(a => a.id === w1.id), a => a.enabled === false, 15000, 250);
    // The daemon's truth, once the tree is drawn again (not only the checkbox's own answer).
    const offRow = await until(() => av.eval(ACCOUNT_ROWS).then(r => r.find(x => x.label === 'Claude W1')), r => r && r.checked === false && r.dim, 15000, 250).catch(() => null);
    check("an account turned off by its own checkbox: unchecked and dimmed in the tree, no \"off\" word", !!offRow && offRow.dim && offRow.description === '', offRow);

    // ---------- AC-314, AC-318: the next turn moves to Claude W2, the account that is on, with a line.
    s.ctl('run.follow_up', { run_id: started.run.id, prompt: 'Reply OK again' });
    // The same run on the other account: the task's chat is one thread.
    const successor = await until(() => s.ctl('state').runs.find(r => r.id === started.run.id), r => !!r && r.profile_id === w2.id, 30000, 250);
    check('the next turn runs on the other Work account, on the same run', successor.profile_id === w2.id && s.ctl('state').runs.filter(r => r.task_id === taskId).length === 1, successor);
    await until(() => s.ctl('state').runs.find(r => r.id === successor.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    await s.selectRun(successor.id);
    let view = await s.agentView(successor.id, { view: 'chat' });
    // The switch card: from which account to which and why are its tooltip.
    const line = await until(() => view.eval(`(() => { const e = document.querySelector('.sys.account-switch'); return e ? { title: e.title.split('\\n')[0], text: e.textContent } : null; })()`), t => !!t, 20000, 250).catch(() => null);
    check('the chat\'s Continuity card says to which account, and its tooltip from which and why', !!line && line.text === 'ContinuitySwitched this agent toWork · Claude W2' && /^Switched this agent to Work · Claude W2 \(was Work · Claude W1\): Claude W1 was turned off$/.test(line.title), line);
    const after = await until(rowDesc, d => d && /Work · /.test(d), 10000, 250).catch(() => null);
    const task = s.ctl('state').tasks.find(t => t.id === taskId);
    check('the label shows the new account, and where it started is kept', task.account?.label === 'Work · Claude W2' && task.started_on?.label === 'Work · Claude W1', { after, account: task.account, started: task.started_on });
    await s.screenshot('switch-line');

    // ---------- AC-314: with no other account on, the message fails with the reason and Send again.
    s.ctl('account.set_enabled', { id: w2.id, enabled: false });
    try { s.ctl('run.follow_up', { run_id: successor.id, prompt: 'Reply OK once more' }); } catch {}
    const refused = await until(() => view.eval(`(() => { const e = document.querySelector('.sys.account-off'); return e ? { text: e.textContent, resend: !!e.querySelector('.account-resend') } : null; })()`), x => !!x, 20000, 250).catch(() => null);
    check('the chat says "Not allowed to use this account: Work · Claude W2 is off" and offers Send again', !!refused && /Not allowed to use this account: Work · Claude W2 is off/.test(refused.text) && refused.resend, refused);
    await s.screenshot('account-off-line');

    // ---------- The agent's account picker: ONE list, the accounts this agent may use. Its boxes
    // are this agent's own, never the Accounts view's switches; nothing switches from a click.
    // The agent sits on Claude W2 (off) in Work; this computer's sign-in, in Personal, is on again.
    s.ctl('account.set_enabled', { id: 'system-claude', enabled: true });
    view = await s.agentView(successor.id);
    await view.eval(`document.getElementById('agent-groups').click()`);
    await view.waitFor(`!!document.querySelector('.atree-popup')`, 10000);
    const pickRow = id => `document.getElementById('agent-menu-allow-${id}')`;
    const rowState = id => view.eval(`(() => { const r = ${pickRow(id)}; const b = r && r.querySelector('.atree-check'); return r ? { disabled: b?.getAttribute('aria-disabled') === 'true', says: r.querySelector('.atree-desc')?.textContent || '', checked: b?.getAttribute('aria-checked') } : null; })()`);
    const pickerKept = () => view.eval(`document.querySelector('.atree-popup')?.dataset.kept === 'yes'`);
    const shape = await view.eval(`(() => { const p = document.querySelector('.atree-popup'); p.dataset.kept = 'yes'; return { heads: [...p.querySelectorAll('.menu-head')].map(h => h.textContent), trees: p.querySelectorAll('.atree').length, text: p.textContent, groups: [...p.querySelectorAll('.atree-group .atree-label')].map(x => x.textContent) }; })()`);
    check('the picker is one list: "Accounts this agent may use" with every group, and no "Switch to"', shape.heads.join('|') === 'Accounts this agent may use' && shape.trees === 1 && !/switch to/i.test(shape.text) && shape.groups.includes('Personal') && shape.groups.includes('Work'), shape);
    const desk = await until(() => rowState('system-claude'), r => !!r && r.checked === 'true', 20000, 300).catch(() => rowState('system-claude'));
    const [offRowW1, ownRow] = [await rowState(w1.id), await rowState(w2.id)];
    check('an account that is off is disabled and says "Turned off"; the agent\'s own says "This agent\'s account"', !!offRowW1 && offRowW1.disabled && offRowW1.says === 'Turned off' && offRowW1.checked === 'false' && !!ownRow && ownRow.disabled && ownRow.says.startsWith("This agent's account"), { offRowW1, ownRow });
    check('the only account it can use is ticked, and its box can\'t be unticked', !!desk && desk.checked === 'true' && desk.disabled && /An agent needs at least one account/.test(desk.says), desk);
    await delay(400);
    await s.screenshot('agent-account-picker-one-list');
    // A click on a disabled row changes nothing and leaves the picker open.
    await view.eval(`${pickRow(w1.id)}.click()`);
    await delay(600);
    check('a disabled row does nothing', !s.ctl('state').tasks.find(t => t.id === taskId)?.allowed_accounts && await view.eval(`!!document.querySelector('.atree-popup')`));
    // The open picker follows a change made elsewhere, in place: Claude W1 on.
    s.ctl('account.set_enabled', { id: w1.id, enabled: true });
    const onAgain = await until(() => rowState(w1.id), r => !!r && !r.disabled && r.checked === 'true', 20000, 300).catch(() => rowState(w1.id));
    check('the open picker redraws in place when an account is turned on elsewhere', !!onAgain && onAgain.checked === 'true' && await pickerKept(), onAgain);
    // Work's box unticks its accounts for this agent only: Claude W1 stays on for everyone else.
    await view.eval(`document.querySelector('.atree-popup .atree-row[data-row="group:${work}"] .atree-check').click()`);
    const allowed = await until(() => s.ctl('state').tasks.find(t => t.id === taskId)?.allowed_accounts, a => Array.isArray(a) && !a.includes(w1.id) && !a.includes(w2.id), 15000, 250).catch(() => null);
    const w1Global = s.ctl('account.list', {}).accounts.find(a => a.id === w1.id);
    check('unticking Work keeps its accounts on globally and leaves them out for this agent', !!allowed && allowed.includes('system-claude') && w1Global.enabled !== false, { allowed, w1: w1Global.enabled });
    const left = await until(() => rowState('system-claude'), r => !!r && r.disabled, 15000, 300).catch(() => rowState('system-claude'));
    const w1Row = await rowState(w1.id);
    check('the picker stays open: Claude W1 unticked, the one account left can\'t be unticked', await pickerKept() && !!w1Row && w1Row.checked === 'false' && !w1Row.disabled && !!left && left.checked === 'true' && left.disabled, { w1Row, left });
    await delay(400);
    await s.screenshot('agent-account-picker-one-left');
    // Its next turn goes on a ticked account: Overseer moves it there, though it started in Work.
    await view.eval(`window.OverseerAccountTree.close()`);
    try { s.ctl('run.follow_up', { run_id: successor.id, prompt: 'Reply OK on another account' }); } catch {}
    const switched = await until(() => s.ctl('state').runs.filter(r => r.task_id === taskId).find(r => r.profile_id === 'system-claude' && r.status !== 'handed_off'), r => !!r, 30000, 300).catch(() => null);
    check('its next turn moved the agent to the account left ticked for it', !!switched, s.ctl('state').runs.filter(r => r.task_id === taskId).map(r => [r.id, r.profile_id, r.status]));
    if (switched) {
      view = await s.agentView(switched.id);
      const label = await until(() => s.ctl('state').tasks.find(t => t.id === taskId)?.account?.label, l => /^Personal · /.test(l || ''), 15000, 300).catch(() => null);
      check('the agent is shown on that account', !!label, { label });
      await s.screenshot('agent-account-switched');
    }

    // Claude W1 off again, as the "Use" menu below expects.
    s.ctl('account.set_enabled', { id: w1.id, enabled: false });

    // ---------- AC-321: the "Use" chip, checked from its menu, keeps its choice across a restart.
    h = await home();
    await h.waitFor(`document.getElementById('composer-use') && !document.getElementById('composer-use').hidden`, 15000);
    await h.eval(`document.getElementById('composer-use').click()`);
    await h.waitFor(`!!document.getElementById('composer-use-${work}')`, 10000);
    await h.eval(`document.getElementById('composer-use-${work}').click()`);
    await until(() => s.ctl('account_group.overseer_use', {}).groups, g => g.includes(work), 15000, 250);
    // Owner: an account that is off is an unchecked box in the "Use" menu, with no
    // "Off" word beside it (Claude W1 and W2 are off here, in Work, which is checked).
    const useRow = id => h.eval(`(() => { const b = document.getElementById('composer-use-account-${id}'); return b ? { checked: b.getAttribute('aria-checked'), hint: b.querySelector('.menu-hint')?.textContent ?? null, label: b.querySelector('.menu-label')?.textContent, tip: b.title } : null; })()`);
    const reopenUse = async () => { await h.eval(`window.OverseerUI.closeMenu()`); await h.eval(`document.getElementById('composer-use').click()`); await h.waitFor(`!!document.getElementById('composer-use-${work}')`, 10000); };
    await reopenUse();
    const offUse = await until(async () => [await useRow(w1.id), await useRow(w2.id)], ([a, b]) => !!a && !!b && a.checked === 'false' && b.checked === 'false', 15000, 300).catch(async () => [await useRow(w1.id), await useRow(w2.id)]);
    check('the "Use" menu shows an account that is off as an unchecked box with no "Off" word', offUse.every(x => x && x.checked === 'false' && x.hint === null && !/\bOff\b/.test(x.label)), offUse);
    await delay(400);
    await s.screenshot('use-menu-off-unchecked-dark');
    await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await h.waitFor(`(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`, 20000);
    await cdp.renderedInput(); await reopenUse(); await delay(500);
    await s.screenshot('use-menu-off-unchecked-light');
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await h.eval(`window.OverseerUI.closeMenu()`);
    await s.quit(); await s.stopDaemonAndWait();
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    h = await home();
    const kept = await until(() => h.eval(`document.getElementById('composer-use')?.querySelector('.chip-label')?.textContent || null`), t => !!t, 30000, 250).catch(() => null);
    check('the "Use" chip keeps its choice across restarting the app and the daemon', kept === 'Any account', kept);

    // ---------- AC-313: with Work off, the pickers dim its accounts with "Work is off".
    s.ctl('account.set_enabled', { id: w2.id, enabled: true });
    s.ctl('account_group.set_enabled', { id: work, enabled: false });
    h = await home();
    await h.waitFor(`(window.__overseer.state().accountGroups || []).some(g => g.id === ${JSON.stringify(work)} && !g.enabled)`, 15000);
    // The account list follows the switches shortly after (it is read again on each change).
    const readPick = async () => {
      await h.eval(`window.OverseerUI.closeMenu(); document.getElementById('home-account').click()`);
      await h.waitFor(`!!document.querySelector('.menu[aria-label="Overseer account"]')`, 10000);
      await h.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'Claude Code'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
      return h.eval(`(() => { const b = document.getElementById('overseer-account-${w2.id}'); return b ? { disabled: b.disabled, hint: b.querySelector('.menu-hint')?.textContent || '' } : null; })()`);
    };
    const overseerPick = await until(readPick, x => x && x.hint === 'Work is off', 15000, 500).catch(() => readPick());
    check("Overseer's account menu dims a Work account with \"Work is off\"", overseerPick && overseerPick.disabled && overseerPick.hint === 'Work is off', overseerPick);
    const before313 = ((x => x.preferences || x)(s.ctl('client.preferences.get', {}))).manual?.account;
    await h.eval(`document.getElementById('overseer-account-${w2.id}')?.click()`);
    await delay(800);
    check('choosing a dimmed account does nothing', ((x => x.preferences || x)(s.ctl('client.preferences.get', {}))).manual?.account === before313);
    // The picture shows the menu open, with the Work account dimmed (clicking a dimmed row leaves it open).
    const openNow = await readPick();
    await delay(400); // the menu's fade-in
    check('the menu is open in the picture, with the Work account dimmed', !!openNow && openNow.disabled && await h.eval(`!!document.querySelector('.menu[aria-label="Overseer account"]')`), openNow);
    await s.screenshot('pickers-work-off');
    await h.eval(`window.OverseerUI.closeMenu()`);

    // ---------- AC-316: every Claude account in Work, Work off: New Task says so before launch.
    s.ctl('account.move', { id: 'system-claude', group_id: work });
    await cdp.command('Overseer: New Agent');
    await delay(800);
    const Q = sel => `document.querySelector('.view-composer:not([hidden]) ${sel}')`;
    const composer = await s.editorView(`document.body.dataset.mode === 'composer' && !!${Q('#task')}`);
    await composer.eval(`${Q('#task')}.value = 'Reply OK'; ${Q('#task')}.dispatchEvent(new Event('input', { bubbles: true }))`);
    const said = await until(() => composer.eval(`(() => { const n = document.querySelector('.view-composer:not([hidden]) .composer-note'); return n ? { text: n.textContent, fix: [...n.querySelectorAll('button, a')].map(b => b.textContent) } : null; })()`), x => x && /group that is off/.test(x.text), 20000, 250).catch(() => null);
    check('New Task says every Claude Code account is in a group that is off, with a way to the switches', !!said && /Every Claude Code account is in a group that is off \(Work\)/.test(said.text), said);
    await s.screenshot('new-task-nothing-usable');

    // ---------- AC-323: Overseer's own account off fails its message, with a link to the setting.
    h = await home();
    try { s.ctl('overseer.send', { text: 'Reply OK', surface: 'vscode' }); } catch {}
    const card = await until(() => h.eval(`(() => { const c = document.querySelector('.home-card.card-account_refused'); return c ? { text: c.textContent, setting: !!c.querySelector('[data-action="overseer-account"]') } : null; })()`), x => !!x, 20000, 250).catch(() => null);
    check("Overseer's message fails with \"Overseer's account (Work · …) is turned off\" and a link to its setting", !!card && /Overseer's account \(Work · .*\) is turned off/.test(card.text) && card.setting, card);
    // The card in view for the picture: Overseer's conversation brought to the front (after the
    // restart above, the conversation's editor can sit behind the Agent inspection), sending to
    // Overseer, scrolled to the card, in whichever window copy is the one drawn.
    await cdp.host.begin('overseer.openCenter', []).catch(() => {});
    await delay(800);
    const shown = `(() => { const c = document.querySelector('.home-card.card-account_refused'); if (!c || document.visibilityState !== 'visible') return false; c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return r.height > 0 && r.top < innerHeight && r.bottom > 0; })()`;
    let inView = false;
    for (let i = 0; i < 20 && !inView; i++) {
      for (const f of await cdp.webviews(`!!document.querySelector('.home-card.card-account_refused')`)) {
        if (await f.eval(`document.getElementById('target') && document.getElementById('target').dataset.target !== 'overseer'`).catch(() => false)) {
          await f.eval(`window.OverseerUI.closeMenu(); document.getElementById('target').click()`).catch(() => {});
          await delay(300);
          await f.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === 'Overseer')?.click()`).catch(() => {});
          await delay(400);
        }
        if (await f.eval(shown).catch(() => false)) { inView = true; break; }
      }
      if (!inView) await delay(500);
    }
    await delay(400);
    // Where the card is, for the log: each copy's window state and whether a hidden part holds it.
    const where = [];
    for (const f of await cdp.webviews(`!!document.querySelector('.home-card.card-account_refused')`)) where.push(await f.eval(`(() => { const c = document.querySelector('.home-card.card-account_refused'); const r = c.getBoundingClientRect(); return { visibility: document.visibilityState, mode: document.body.dataset.mode, conversation: document.body.dataset.conversation, gridOnly: document.body.dataset.gridOnly, hiddenBy: c.closest('[hidden]')?.className || null, display: getComputedStyle(c).display, rect: [Math.round(r.top), Math.round(r.height)], target: document.getElementById('target')?.dataset.target, inner: innerHeight }; })()`).catch(e => e.message));
    s.note('refused card copies', where);
    check('the refused card is in view in the picture', inView, where);
    await s.screenshot('overseer-account-off');

  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
