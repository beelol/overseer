// Packaged-UI scenario for Gate S's surfaces (AC-185, AC-187, AC-191, AC-192, AC-193, AC-194, AC-199),
// fixture harnesses only (no paid tokens): what Overseer does to agents, on every VS Code surface
// and in the three Overseer themes. A held agent in the side bar, the grid and its chat; a watch
// on both agents (the subject watched, an idle agent the owner named watching) with a finding in
// both chats and in the conversation; a large diff shared as a patch file and a branch and commit,
// its card with a row per agent (delivery, state, time), then withdrawn; home with those cards.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { initialSettings, settingOverride, runSettings } = require('./settings-qualification');

(async () => {
  const s = new Session('oversight');
  const result = { checks: [], screenshots: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  const shot = async label => { await s.screenshot(label); result.screenshots.push(label); };
  try {
    const repo = makeRepo(path.join(s.root, 'oversight-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    initialSettings(s, result);
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const done = async id => { for (let i = 0; i < 80 && !['completed', 'failed', 'interrupted'].includes(run(id).status); i++) await delay(250); };
    const overseerIdle = async () => { for (let i = 0; i < 160; i++) { const x = s.ctl('overseer.session'); if (x.run_id && !['queued', 'starting', 'running'].includes(x.run_status)) return x; await delay(250); } throw new Error('Overseer stayed busy'); };

    // Overseer's conversation exists (the marks show once it does), and nothing checks in by itself.
    fs.writeFileSync(modeFile, 'overseer');
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    settingOverride(s, result, 'check_ins', 'off', 'Oversight intentionally isolates holds, watches, shares and conflicts from cadence turns.');
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'ctl', harness: 'claude' });
    await overseerIdle();
    fs.writeFileSync(modeFile, 'echo');

    // A held agent, working (so it has a tile in the grid).
    const sessions = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo refreshing sessions; sleep 900'], prompt: '', title: 'Sessions' }).run.id;
    s.ctl('agent.hold', { run_id: sessions, reason: 'wait for the review', by: 'owner' });
    // A same-lines conflict: its durable card is visible and actionable with no model turn.
    const conflictA = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'sleep 900'], prompt: '', title: 'API writer' });
    const conflictB = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'sleep 900'], prompt: '', title: 'UI writer' });
    fs.writeFileSync(path.join(conflictA.workspace.path, 'a.txt'), 'API changed this line\n');
    fs.writeFileSync(path.join(conflictB.workspace.path, 'a.txt'), 'UI changed this line\n');
    s.ctl('overseer.scan', { run_id: conflictA.run.id });
    const conflict = s.ctl('conflicts.list', { run_id: conflictA.run.id }).conflicts.find(c => c.kind === 'same_lines');
    check('same-lines conflict names its file and lines', !!conflict && conflict.paths.includes('a.txt') && (conflict.lines['a.txt'] || []).includes(1), conflict);
    // A watch: the subject is working; an idle agent the owner named watches it and files a concern.
    const build = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo building the docs; echo hmm, not sure about the tests; sleep 900'], prompt: '', title: 'Docs build' }).run.id;
    const reviewer = s.ctl('task.create', { repo, harness: 'claude', prompt: 'hello', title: 'Reviewer' }).run.id;
    await done(reviewer);
    runSettings(s, result, reviewer);
    const watch = s.ctl('watch.start', { subject: build, watcher: reviewer, brief: 'the tests stay in place', by: 'owner' });
    const token = s.ctl('overseer.token', { run_id: reviewer, role: 'agent' }).token;
    s.ctl('overseer.tool', { token, name: 'finding', arguments: { result: 'concern', text: 'it sounds unsure about the tests' } });
    // A large diff shared, then withdrawn: a patch file and a branch and commit; the card's rows.
    const big = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "yes 'a line of text for the patch' | head -c 102400 > big.txt"], prompt: '', title: 'Big change' }).run.id;
    const reader = s.ctl('task.create', { repo, harness: 'claude', prompt: 'hello', title: 'Reader' }).run.id;
    await done(big); await done(reader);
    await overseerIdle();
    for (const p of s.ctl('overseer.session').proposals) s.ctl('overseer.answer', { id: p.id, yes: false, surface: 'ctl', by: 'owner' });
    s.ctl('overseer.level', { level: 'steer' });
    s.ctl('overseer.send', { text: 'Share what Big change did with Reader', surface: 'ctl' });
    await overseerIdle();
    const shareProposal = s.ctl('overseer.propose', { actions: [{ action: 'share', to: reader, from: big, what: 'diff', why: 'named' }], source: 'ctl' }).proposal;
    let share;
    // The preceding natural-language Overseer turn may also choose to share. Bind every
    // assertion below to the explicit proposal this scenario created, never to a racing share.
    for (let i = 0; i < 60 && !(share = s.ctl('share.list', { run_id: reader }).shares.find(x => x.proposal === shareProposal)); i++) await delay(250);
    await done(reader);
    check('a large diff is shared as a patch file and as a branch and commit', !!share && !!share.file && /^overseer\/share\//.test(share.branch || '') && !!share.commit, share);
    // The share record is intentionally published before its receiver turn. Wait for the same
    // action's dispatch row as well instead of observing that documented intermediate state.
    let card;
    for (let i = 0; i < 60 && !((card = s.ctl('overseer.card', { id: shareProposal })).rows || []).length; i++) await delay(250);
    check('the share\'s card has a row for the agent with its delivery, state and times', card.rows.length === 1 && card.rows[0].run_id === reader && card.rows[0].delivery && card.rows[0].sent_ms, card.rows);
    s.ctl('share.withdraw', { id: share.id, by: 'owner' });
    await done(reader);
    s.ctl('overseer.level', { level: 'ask_first' });
    for (const p of s.ctl('overseer.session').proposals) s.ctl('overseer.answer', { id: p.id, yes: false, surface: 'ctl', by: 'owner' });

    const state = s.ctl('state');
    check('the daemon\'s one state says held, watched and watching', state.oversight[sessions]?.held && state.oversight[build]?.watched && (state.oversight[reviewer]?.watching || []).includes(build), { sessions: state.oversight[sessions], build: state.oversight[build], reviewer: state.oversight[reviewer] });

    // The theme through the user's settings (VS Code applies it at once; the picker's filter can
    // fall through to the Marketplace); the change is read back from the workbench.
    const setTheme = async theme => {
      const bg = `getComputedStyle(document.querySelector('.part.activitybar') || document.body).backgroundColor`;
      const before = await cdp.evalWorkbench(bg);
      s.settings({ 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
      const want = /Light/.test(theme) ? 'vs' : 'vs-dark';
      await cdp.waitFor(`(() => { const w = document.querySelector('.monaco-workbench'); return !!w && w.classList.contains(${JSON.stringify(want)}) && ${bg} !== ${JSON.stringify(before)}; })()`, 20000, 'theme ' + theme);
    };
    for (const theme of ['Overseer', 'Overseer Dark', 'Overseer Light']) {
      if (theme !== 'Overseer') await setTheme(theme);
      const t = theme.toLowerCase().replace(/\s+/g, '-');
      // The side bar: held, watched, watching.
      const themed = view => view.waitFor(`document.body.dataset.vscodeThemeName === ${JSON.stringify(theme)}`, 15000);
      const hasOversightRows = rows => {
        const desc = title => rows?.filter(r => r.label === title).pop()?.description || '';
        return /held/.test(desc('Sessions')) && /watched/.test(desc('Docs build')) && /watching/.test(desc('Reviewer'));
      };
      await s.openOverseerView();
      const rows = await until(() => s.agentRows(), hasOversightRows, 15000);
      check(`${theme}: the side bar marks the held, the watched and the watching agent, and lists no run of Overseer's own`, hasOversightRows(rows) && !rows.some(r => r.label === 'Talk to Overseer'), rows?.map(r => [r.label, r.description]));
      // The held agent's chat.
      await s.selectAgent('Sessions', { settle: 0 });
      let view = await s.agentView(sessions, { view: 'chat' });
      await themed(view);
      await view.waitFor(`[...document.querySelectorAll('#conv .sys.oversight')].some(e => /Held by Overseer/.test(e.textContent))`, 15000);
      await shot(`held-chat-${t}`);
      check(`${theme}: the held agent's chat says it is held and why`, await view.eval(`[...document.querySelectorAll('#conv .sys.oversight')].some(e => /wait for the review/.test(e.textContent))`));
      // The grid: the held and watched statuses are visible in the corresponding tile headers.
      await cdp.command('Overseer: Toggle Agent Grid');
      view = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`);
      await themed(view);
      const tileStatus = id => `(document.querySelector('[data-run="${id}"] .agent-grid-detail')?.textContent || '')`;
      await view.waitFor(`/Held/.test(${tileStatus(sessions)}) && /Watched/.test(${tileStatus(build)})`, 15000);
      const tiles = await view.eval(`[${tileStatus(sessions)}, ${tileStatus(build)}]`);
      await shot(`grid-${t}`);
      check(`${theme}: the grid's tiles show held and watched`, /Held/.test(tiles[0]) && /Watched/.test(tiles[1]), tiles);
      await cdp.command('Overseer: Toggle Agent Grid');
      await s.selectAgent('Docs build', { settle: 0 });
      view = await s.agentView(build, { view: 'chat' });
      await themed(view);
      await view.waitFor(`[...document.querySelectorAll('#conv .sys.oversight')].some(e => /Reviewer: concern/.test(e.textContent))`, 15000);
      await shot(`watched-chat-${t}`);
      await s.selectAgent('Reviewer', { settle: 0 });
      view = await s.agentView(reviewer, { view: 'chat' });
      await themed(view);
      await view.waitFor(`[...document.querySelectorAll('#conv .sys.oversight')].some(e => /Watched: the tests stay in place/.test(e.textContent))`, 15000);
      const watcherLines = await view.eval(`[...document.querySelectorAll('#conv .sys.oversight')].map(e => e.textContent.trim())`);
      await shot(`watcher-chat-${t}`);
      check(`${theme}: the watcher's chat shows the watch and its finding`, watcherLines.some(l => /concern/.test(l)), watcherLines);
      // The reader's chat: the share and its withdrawal.
      await s.selectAgent('Reader', { settle: 0 });
      view = await s.agentView(reader, { view: 'chat' });
      await themed(view);
      await view.waitFor(`[...document.querySelectorAll('#conv .sys.oversight')].some(e => /A share was withdrawn/.test(e.textContent))`, 15000);
      const readerLines = await view.eval(`[...document.querySelectorAll('#conv .sys.oversight')].map(e => e.textContent.trim())`);
      await shot(`share-chat-${t}`);
      check(`${theme}: the receiving agent's chat shows the share and its withdrawal`, readerLines.some(l => /Overseer shared from Big change/.test(l)) && readerLines.some(l => /withdrawn/.test(l)), readerLines);
      if (theme === 'Overseer') {
        // B2: Reader started while other agents worked in the repository, so Overseer briefed it.
        // The owner's bubble is what the owner typed; the briefing is a collapsed card of its own.
        const said = await view.eval(`({ bubbles: [...document.querySelectorAll('#conv .msg.user .text')].map(e => e.innerText.trim()), briefings: [...document.querySelectorAll('#conv details.briefing')].map(d => ({ open: d.open, line: d.querySelector('summary').innerText.trim(), text: d.querySelector('.briefing-text').textContent })) })`);
        const firstTurn = s.ctl('run.turns', { run_id: reader })[0] || {};
        check('the briefed agent\'s first turn is the owner\'s words alone, and the briefing is a collapsed card (B2)', firstTurn.prompt === 'hello' && said.bubbles[0] === 'hello' && !said.bubbles.some(b => /Briefing from Overseer/.test(b))
          && said.briefings.length >= 1 && said.briefings.every(b => !b.open && /^Overseer added a briefing$/.test(b.line) && !/^\[Briefing from Overseer/.test(b.text)), { prompt: firstTurn.prompt, firstBubble: String(said.bubbles[0] || '').slice(0, 120), briefings: said.briefings.map(b => ({ open: b.open, line: b.line, text: b.text.slice(0, 160) })) });
      }
      // Home: the watch, finding, share, withdrawal and actionable conflict card.
      await cdp.command('Overseer: New Agent');
      view = await s.editorView(`!!document.querySelector('#home-conv .done-card .card-row')`);
      await themed(view);
      const home = await view.eval(`({ kinds: [...document.querySelectorAll('#home-conv .card')].map(c => c.dataset.kind), rows: [...document.querySelectorAll('#home-conv .done-card .card-row')].map(r => r.innerText.replace(/\\s+/g, ' ')), conflict: document.querySelector('#home-conv .card-conflict')?.innerText || '', conflictButtons: [...document.querySelectorAll('#home-conv .card-conflict .conflict-actions button')].map(b => b.textContent.trim()) })`);
      await view.eval(`document.querySelector('#home-conv .card-conflict')?.scrollIntoView({ block: 'center' })`); await delay(300);
      await shot(`conflict-card-${t}`);
      await view.eval(`document.querySelector('#home-conv .done-card:last-of-type')?.scrollIntoView({ block: 'center' })`); await delay(300);
      await shot(`home-cards-${t}`);
      check(`${theme}: home shows the watch, the finding, the withdrawal and the share's card with its row`, ['watch', 'finding', 'withdrawn'].every(k => home.kinds.includes(k)) && home.rows.some(r => /Reader/.test(r) && /\d\d:\d\d/.test(r)), home);
      check(`${theme}: the conflict card names the collision and offers all four choices`, /API writer/.test(home.conflict) && /UI writer/.test(home.conflict) && /a\.txt:1/.test(home.conflict) && ['Assign', 'Sequence', 'Share', 'Dismiss'].every(label => home.conflictButtons.includes(label)), home);
      if (theme === 'Overseer') {
        const beforeMenu = await view.eval(`!!document.querySelector('.menu[aria-label="Assign"]')`);
        await view.eval(`document.querySelector('#home-conv .card-conflict .conflict-actions button')?.click()`); await delay(100);
        const choices = await view.eval(`[...document.querySelectorAll('.menu[aria-label="Assign"] .menu-label')].map(e => e.textContent.trim())`);
        check('a conflict choice opens only when clicked and names both agents', !beforeMenu && choices.some(x => /API writer/.test(x)) && choices.some(x => /UI writer/.test(x)), choices);
        await view.eval(`document.querySelector('.menu[aria-label="Assign"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      }
    }
    s.ctl('watch.end', { id: watch.id, by: 'owner' });
    for (const id of [sessions, build, conflictA.run.id, conflictB.run.id]) s.ctl('run.interrupt', { run_id: id });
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
