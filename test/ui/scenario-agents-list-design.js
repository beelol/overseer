// The Hierarchy drawn by Overseer in the Rows layout the owner picked (2026-11-29), where VS Code's tree
// stood: the hidden isolated standalone app with fixture agents only (the Claude Code fixture, no paid
// turn), across two repositories: two need you, three finished and wait for review (one failed), two
// are at work, one finished and was reviewed, one was stopped. Each agent row shows its state, its
// title and time, a one-line summary, and the account it runs on as the Accounts list draws it (its
// label and plan chip, and its usage chips where the harness reports them). Checks, then pictures of
// the side bar (its end too, when the list is taller) and of the whole window, in Overseer Dark and
// Overseer Light; then the Archived group with its setting on. GALLERY_OUT copies each picture there.
const fs = require('fs'), path = require('path');
const { Session, latestVsix, delay, until } = require('./harness');
const Fixture = require('./agents-list-fixture');

const THEMES = [['Overseer Dark', 'dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
  ['Overseer Light', 'light', `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')`]];

(async () => {
  const s = new Session('agents-list-design'), result = { checks: [], shots: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const out = process.env.GALLERY_OUT; if (out) fs.mkdirSync(out, { recursive: true });
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp, theme = THEMES[0];
  try {
    const fixture = Fixture.prepare(s), repos = fixture.repos;
    s.settings({ 'workbench.colorTheme': THEMES[0][0], 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'overseer.agent.openIn': 'audit', 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.enableHostProbe();
    s.launch(repos['web-app'], fixture.env);
    cdp = await s.connect();
    if (!s.quiet) throw Error('this scenario needs the hidden isolated launcher');
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    // ---------- The fixture: a named account beside this computer's sign-in, then the agents.
    const { ids, states, labels, ok } = await Fixture.start(s, cdp, fixture);
    check('the fixture: every agent reached its state, and both accounts are named', ok, { states, labels });

    // ---------- The Hierarchy, Overseer's own list, in the side bar. Accounts folds to its header, so
    // the list has the side bar's whole height and a picture shows as much of it as fits.
    await s.openOverseerView();
    const list = await s.hierarchy();
    const accountsHeader = await cdp.evalWorkbench(`(() => { const h = [...document.querySelectorAll('.part.sidebar .pane-header')].find(h => /^Accounts/.test(h.getAttribute('aria-label') || h.textContent.trim()));
      if (!h || h.getAttribute('aria-expanded') === 'false') return null; const t = h.querySelector('.title') || h; const r = t.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 30), y: r.top + r.height / 2 }; })()`);
    if (accountsHeader) await cdp.click(accountsHeader.x, accountsHeader.y);
    await delay(500);
    // An agent selected, as the owner has one open: its row is drawn selected.
    await s.hostProbe.begin('overseer.selectRun', [ids.dark]);
    await s.agentView(ids.dark).catch(error => s.note('agent view', error.message));
    await list.waitFor(`!!document.querySelector('.alist-row.selected') && !!document.querySelector('.usage-chips .usage-tag')`, 30000).catch(error => s.note('usage chips', error.message));
    const rowsOf = () => list.eval(`[...document.querySelectorAll('.alist-row')].map(r => ({ id: r.dataset.row, kind: r.dataset.kind, level: Number(r.getAttribute('aria-level')), group: r.dataset.group,
      label: r.querySelector('.alist-label')?.textContent, count: r.querySelector('.alist-count')?.textContent, status: (r.querySelector('.alist-dot')?.className.match(/s-([a-z-]+)/) || [])[1],
      summaryVisible: !!r.querySelector('.alist-summary')?.getClientRects().length, summary: r.querySelector('.alist-summary')?.textContent || '', account: r.querySelector('.alist-account-label')?.textContent || '', plan: r.querySelector('.alist-account .plan-tag')?.textContent || '',
      usage: [...r.querySelectorAll(':scope > .alist-usage .usage-tag')].map(c => c.textContent), time: r.querySelector('.alist-time')?.textContent || '',
      selected: r.classList.contains('selected'), aria: r.getAttribute('aria-label'),
      // Nothing cut: the title, the account's label, its plan chip and its usage chips each show in full.
      cut: [...r.querySelectorAll(':scope > .alist-line > .alist-label, :scope > .alist-account .alist-account-label, :scope > .alist-account .plan-tag, :scope > .alist-usage .usage-tag')].some(e => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth + 1) }))`);
    const sideBar = async () => { const b = await cdp.evalWorkbench(`(() => { const r = document.querySelector('.part.sidebar')?.getBoundingClientRect(); return r && { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height }; })()`); return b; };
    const shot = async (name, clip) => {
      const file = await s.screenshot(name, clip ? await sideBar() : undefined);
      if (out) fs.copyFileSync(file, path.join(out, name + '.png'));
      result.shots.push({ name, theme: theme[0], file: path.basename(file) });
    };
    const setTheme = async t => { theme = t; await s.colorTheme(cdp, t[0], t[2]); await delay(1500); };

    const v = await rowsOf();
    const top = v.filter(r => r.level === 1);
    check('the hierarchy as it is: Needs you (2), To review (3), then the two repositories',
      top[0]?.label === 'Needs you' && top[0].count === '2' && top[1]?.label === 'To review' && top[1].count === '3' && top.slice(2).map(r => r.label).sort().join() === 'api-server,web-app', top);
    const agent = title => v.find(r => r.kind === 'agent' && r.label === title && r.level === 2 && !['Needs you', 'To review'].includes(r.group));
    const dark = agent('Add a dark mode toggle'), mig = agent('Write the users migration'), docs = agent('Update the README badges'), cookie = agent('Refactor the session cookie'), slow = agent('Profile the slow queries');
    check('agents keep their state and summary, with the selected summary visible',
      dark?.status === 'working' && dark.summaryVisible && /working on/.test(dark.summary) && dark.selected && mig?.status === 'failed' && /Migration failed/.test(mig.summary) && docs?.status === 'review' && cookie?.status === 'done',
      { dark, mig, docs, cookie });
    check('each agent shows the account it runs on as the Accounts list draws it: its label and its plan chip',
      /@work\.example/.test(dark?.account || '') && dark?.plan === 'Max' && slow?.account === 'Personal' && slow?.plan === 'Pro', { dark, slow });
    check('its usage as chips under it, only the windows its harness reports: 5 hours and week on this computer\'s sign-in, week only on Personal',
      dark?.usage.join() === '5 hours 12%,week 40%' && slow?.usage.join() === 'week 39%', { dark: dark?.usage, slow: slow?.usage });
    check('Needs you lists what each agent asks; To review lists the failed one first',
      v.filter(r => r.group === 'Needs you' && r.level === 2).every(r => r.status === 'needs' && r.summary) && v.find(r => r.group === 'To review' && r.level === 2)?.label === 'Write the users migration', v.filter(r => r.level === 2 && ['Needs you', 'To review'].includes(r.group)));
    check('every row shows in full: no title, account label, plan or usage chip is cut', v.every(r => !r.cut), v.filter(r => r.cut));
    for (const t of THEMES) {
      await setTheme(t);
      await shot(`rows-${t[1]}`, true);
      // A list taller than the side bar: its end too.
      if (await list.eval(`(() => { const e = document.scrollingElement; if (e.scrollHeight <= e.clientHeight + 4) return false; e.scrollTop = e.scrollHeight; return true; })()`)) {
        await delay(300); await shot(`rows-${t[1]}-end`, true); await list.eval(`document.scrollingElement.scrollTop = 0`);
      }
      await shot(`rows-window-${t[1]}`, false);
    }
    await setTheme(THEMES[0]);
    result.rows = v;

    // ---------- It acts as the tree's rows did: a click opens the agent, a chevron folds a group.
    const pt = await s.agentRowPoint('Update the README badges', { group: 'web-app' });
    await cdp.click(pt.x, pt.y);
    const opened = await s.agentView(ids.docs).then(f => f.eval('document.body.dataset.runId')).catch(error => error.message);
    const reviewedNow = await until(() => (s.ctl('state').reviewed || {})[ids.docs], Boolean, 15000, 250);
    check('a click on an agent opens it (its Agent view) and clears its to-review mark', opened === ids.docs && !!reviewedNow, { opened, reviewedNow });
    // Opening the review moves both the selection and the rows below To review.
    // Wait for the list to reflect that change before aiming at the chevron.
    await list.waitFor(`(() => {
      const copies = [...document.querySelectorAll('.alist-row')].filter(r => r.dataset.label === 'Update the README badges');
      return copies.length === 1 && copies[0].classList.contains('selected') && copies[0].dataset.group === 'web-app';
    })()`, 15000, 'the reviewed agent is selected in its repository');
    const folded = async want => (await s.agentRows()).find(r => r.level === 1 && r.label === 'api-server')?.expanded === want;
    await s.clickAgentRow('api-server', { twisty: true, settle: 300 });
    const shut = await until(() => folded('false'), Boolean, 5000, 100);
    await s.clickAgentRow('api-server', { twisty: true, settle: 300 });
    const open = await until(() => folded('true'), Boolean, 5000, 100);
    check('a repository folds and unfolds from its chevron', shut && open, { shut, open });

    // ---------- The Archived group, with its setting on: at the bottom, its agent with Restore.
    const settingsFile = path.join(s.profile, 'User/settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), 'overseer.sideBar.showArchived': true }, null, 2));
    const withGroup = await until(() => s.agentRows(), rs => rs.some(r => r.level === 1 && r.label === 'Archived'), 15000, 200);
    const restore = await s.agentRowPoint('Read the account limits', { group: 'Archived', part: 'button:Restore' }).then(() => true, () => false);
    check('with its setting on, the Archived group is at the bottom with its agent and Restore',
      withGroup.filter(r => r.level === 1).pop()?.label === 'Archived' && withGroup.some(r => r.group === 'Archived' && r.label === 'Read the account limits') && restore, withGroup.filter(r => r.level === 1 || r.group === 'Archived'));
    await cdp.move(10, 10); await delay(300);
    for (const t of THEMES) { await setTheme(t); await list.eval(`document.scrollingElement.scrollTop = document.scrollingElement.scrollHeight`); await delay(300); await shot(`archived-group-${t[1]}`, true); }
    await setTheme(THEMES[0]);
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    try { await s.quit(); } catch {}
  }
  const failed = result.checks.filter(c => !c.ok);
  if (result.error || failed.length) { console.log('SCENARIO FAILED', result.error || '', failed.map(c => c.name).join('; ')); process.exit(1); }
  console.log(`SCENARIO PASSED ${result.checks.length} checks, ${result.shots.length} screenshots`, s.root);
  process.exit(0);
})();
