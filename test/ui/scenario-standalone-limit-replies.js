// Usage-limit switching with each pinned harness's EXACT usage-limit reply, in the packaged
// standalone app (AC-313, AC-314). SYNTHETIC Codex and Claude Code replay recorded accounts
// (fixtures/fake-harness/recorded-account.js): their turns are recordings, and their usage-limit
// answer (fixtures/recorded-accounts/*/limit.jsonl) is the shape Codex 0.174.0 (as 0.165.0-alpha.1.2)
// `exec --json` and Claude Code 2.1.311 stream-json print, read from their source (the README there
// cites each line). No real login, harness or model is used: zero paid turns.
// For each agent, three accounts: Work A and Work B in Work, Personal P in Personal. A's turn ends
// on its usage limit, and:
//   (a) Continuity on, any account allowed: the next turn goes on another account of the same
//       agent, on the same run, and the chat says where it went; no limit card;
//   (b) the task limited to Work: it goes on Work B, never Personal P (available);
//   (c) limited to Work with Work B off: nothing allowed is available, so the limit card shows, with the
//       harness's reset, and the task waits on A;
//   (d) Continuity off: the limit card, and the task waits on A.
// Only A answers with its limit (its `mode` file), so every start the harness logs after the
// follow-up is A's when nothing else may run (Continuity's own retries on A included).
// Every wait is on explicit state (the daemon's runs, the harness's own start log, the chat's DOM).
// Pictures of each live state in Overseer Dark and Overseer Light. Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('standalone-limit-replies'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const replay = path.join(repoRoot, 'fixtures/fake-harness/recorded-account.js');
  const sys = path.join(s.root, 'desktop-home'), startLog = path.join(s.root, 'starts.jsonl'), netFile = path.join(s.root, 'net.json');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(netFile, JSON.stringify({ system: 'connected', baseline: { by_name: true, by_ip: true }, providers: { openai: true, anthropic: true } }));
  const env = { OVERSEER_CODEX_PATH: replay, OVERSEER_CLAUDE_PATH: replay, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
    OVERSEER_TEST_SYSTEM_HOME: sys, RECORDED_START_LOG: startLog, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'RECORDED_START_LOG', OVERSEER_UI_REQUIRE_HIDDEN: '1',
    // Continuity's probes read this file (no real request): both providers answer.
    OVERSEER_TEST_NET: netFile, OVERSEER_CONTINUITY_PROBES: 'on', OVERSEER_TEST_CONTINUITY_TICK_MS: '400', OVERSEER_TEST_PROBE_MS: '400', OVERSEER_TEST_PROBE_IDLE_MS: '400' };
  const starts = () => (fs.existsSync(startLog) ? fs.readFileSync(startLog, 'utf8') : '').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const runOf = id => s.ctl('state').runs.find(r => r.id === id);
  const taskRuns = task => s.ctl('state').runs.filter(r => r.task_id === task);
  const busy = r => !r || ['queued', 'starting', 'running'].includes(r.status);
  const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'limit-replies'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const h = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await h.waitFor('window.__overseer.state().loaded === true', 30000);
    const work = s.ctl('account_group.add', { name: 'Work' }).group.id;
    s.ctl('account_group.new_tasks.set', { value: 'all_on' });
    for (const id of ['system-claude', 'system-codex']) s.ctl('account.set_enabled', { id, enabled: false });

    for (const agent of ['claude', 'codex']) {
      const [provider, folder, word] = agent === 'claude' ? ['anthropic', 'claude', 'Claude'] : ['openai', 'codex', 'ChatGPT'];
      const recording = { work: agent === 'claude' ? 'work-claude' : 'work-chatgpt', personal: agent === 'claude' ? 'personal-claude' : 'personal-chatgpt' };
      const make = (name, group, rec) => {
        const a = s.ctl('account.create', { provider, name, group_id: group }).account;
        const home = path.join(a.home, folder); fs.mkdirSync(home, { recursive: true });
        fs.writeFileSync(path.join(home, 'recorded-account.json'), JSON.stringify({ recording: rec }));
        return { ...a, folder: home };
      };
      const A = make(`${word} A`, work, recording.work), B = make(`${word} B`, work, recording.work), P = make(`${word} P`, 'personal', recording.personal);
      const mode = (a, m) => fs.writeFileSync(path.join(a.folder, 'mode'), m);
      const name = id => [A, B, P].find(a => a.id === id)?.name || id;
      // A task on A whose first turn completed; then A answers with its exact usage-limit reply.
      const started = async title => {
        for (const a of [A, B, P]) { mode(a, 'ok'); s.ctl('account.set_enabled', { id: a.id, enabled: true }); }
        const t = s.ctl('task.create', { repo, harness: agent, profile_id: A.id, prompt: 'say OK', title, workspace_mode: 'current' });
        const first = await until(() => runOf(t.run.id), r => !busy(r), 60000, 200);
        if (first.status !== 'completed') throw Error(`${title}: the first turn ${first.status} (${first.exit_reason})`);
        mode(A, 'limit');
        return { run: t.run.id, task: t.task.id };
      };
      const chatOf = async run => { await s.selectRun(run); return s.agentView(run, { view: 'chat', ms: 45000 }); };
      // A retry: the card's own (Claude Code's failed turn), or the wait card's (Codex's parked turn).
      const card = `(() => { const c = [...document.querySelectorAll('.limit-card')].pop(); return c ? { text: c.querySelector('.text')?.textContent || '', reset: c.querySelector('.limit-reset')?.textContent || '', retry: !!c.querySelector('.limit-retry') || [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Retry now') } : null; })()`;
      // Each state pictured in Overseer Dark, then Light, while it is live (before any run is stopped).
      // The pointer off the side bar (selecting a row leaves it there, and its tooltip can cover
      // the reply), then no hover card on screen, before each picture.
      // A hover card over the chat (the side bar's own "Needs you" label may stay beside its row).
      const noHover = `(() => { const ed = document.querySelector('.part.editor').getBoundingClientRect(); return [...document.querySelectorAll('.workbench-hover-container, .monaco-hover, .context-view')].every(e => { const r = e.getBoundingClientRect(); return !r.width || !r.height || getComputedStyle(e).visibility === 'hidden' || r.right <= ed.left || r.left >= ed.right || r.bottom <= ed.top || r.top >= ed.bottom; }); })()`;
      const pointerAway = async () => {
        const at = await cdp.evalWorkbench(`(() => { const e = document.querySelector('.part.editor') || document.body; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height * 0.75) }; })()`);
        await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' }, cdp.workbench);
        await cdp.waitFor(noHover, 10000, 'no hover card on screen');
      };
      const pictures = async (label, chat) => {
        await pointerAway();
        await s.screenshot(`${label}-dark`);
        await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
        await chat.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
        await cdp.waitFor(bright.replace('document.body', "document.querySelector('.part.sidebar')"), 20000, 'the side bar drawn in Overseer Light');
        await cdp.renderedInput();
        await pointerAway();
        await s.screenshot(`${label}-light`);
        await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
        await chat.waitFor(`!${bright}`, 20000, 'the chat drawn in Overseer Dark');
        await cdp.waitFor(`!${bright.replace('document.body', "document.querySelector('.part.sidebar')")}`, 20000, 'the side bar drawn in Overseer Dark');
        await cdp.renderedInput();
      };
      // The switch card: "Continuity", "Switched this agent to <logo> <account>";
      // from which account and why are its tooltip.
      const switchLine = `(() => { const c = document.querySelector('.sys.account-switch.switch-card'); return c && c.querySelector('.switch-title')?.textContent === 'Continuity' ? (c.title || '').split('\\n')[0] : null; })()`;

      // ---------- (a) Continuity on, any account allowed.
      s.ctl('settings.set', { values: { enabled: true } });
      let t = await started(`${word} any account`);
      let before = starts().length;
      s.ctl('run.follow_up', { run_id: t.run, prompt: 'Reply OK again' });
      let went = await until(() => runOf(t.run), r => r && r.profile_id !== A.id && r.status === 'completed', 60000, 200).catch(() => null);
      let after = starts().slice(before);
      check(`${agent} (a): at A's exact usage-limit reply, the next turn goes on another ${word} account, on the same run`,
        !!went && [B.id, P.id].includes(went.profile_id) && taskRuns(t.task).length === 1 && after.every(x => x.harness === (agent === 'claude' ? 'claude' : 'codex')), went && { to: name(went.profile_id), starts: after });
      let chat = await chatOf(t.run);
      let line = await until(() => chat.eval(switchLine), x => !!x, 20000, 200).catch(() => null);
      let cards = await chat.eval(`document.querySelectorAll('.limit-card').length`);
      check(`${agent} (a): the chat says where it went and why, and shows no limit card`,
        !!line && /^Switched this agent to (Work|Personal) · .* \(was Work · .* A\): its account reached its usage limit$/.test(line) && cards === 0, { line, cards });
      await pictures(`${agent}-a-moved`, chat);

      // ---------- (b) limited to Work: Work B, never Personal P.
      t = await started(`${word} work only`);
      s.ctl('task.account_groups.set', { task_id: t.task, groups: [work], accounts: null });
      before = starts().length;
      s.ctl('run.follow_up', { run_id: t.run, prompt: 'Reply OK again' });
      went = await until(() => runOf(t.run), r => r && r.profile_id !== A.id && r.status === 'completed', 60000, 200).catch(() => null);
      after = starts().slice(before);
      check(`${agent} (b): limited to Work, it goes on Work B, never Personal P though P is available`,
        !!went && went.profile_id === B.id && !after.some(x => x.account === recording.personal) && taskRuns(t.task).length === 1, went && { to: name(went.profile_id), starts: after });
      chat = await chatOf(t.run);
      line = await until(() => chat.eval(switchLine), x => !!x, 20000, 200).catch(() => null);
      check(`${agent} (b): the chat line names Work B`, !!line && line.startsWith(`Switched this agent to Work · ${B.name} (was Work · ${A.name})`), line);
      await pictures(`${agent}-b-work-only`, chat);

      // ---------- (c) limited to Work, Work B off: the limit card, and it waits on A.
      t = await started(`${word} nothing available`);
      // Its own accounts only (the other agent's Work accounts, made for the Claude Code half, are
      // left out too): with B off, nothing it may use is available.
      s.ctl('task.account_groups.set', { task_id: t.task, groups: [work], accounts: [A.id, B.id] });
      s.ctl('account.set_enabled', { id: B.id, enabled: false });
      before = starts().length;
      s.ctl('run.follow_up', { run_id: t.run, prompt: 'Reply OK again' });
      let waited = await until(() => runOf(t.run), r => r && ['waiting_for_connection', 'failed'].includes(r.status), 60000, 200).catch(() => null);
      after = starts().slice(before);
      chat = await chatOf(t.run);
      let c = await until(() => chat.eval(card), x => !!x && !!x.reset, 20000, 200).catch(() => null);
      check(`${agent} (c): nothing allowed is available: the limit card shows with the reset, and the task waits on A`,
        !!waited && waited.profile_id === A.id && after.length >= 1 && after.every(x => x.mode === 'limit') && !!c && /Resets/.test(c.reset) && taskRuns(t.task).length === 1, { status: waited && waited.status, card: c, starts: after });
      // ONE card: it says no allowed account is available, when the limit resets, and
      // its four choices, waiting for the reset chosen; never a "Waiting for account allowance" card.
      const one = `(() => { const cards = [...document.querySelectorAll('.error-block, .cont-card')].filter(e => e.offsetParent !== null);
        const c = document.querySelector('.limit-card.limit-none-free');
        return { cards: cards.length, waitCards: document.querySelectorAll('.cont-card').length, title: c?.querySelector('.error-head')?.textContent || null,
          choices: c ? [...c.querySelectorAll('.limit-choice')].map(b => ({ label: b.querySelector('.limit-choice-label').textContent, hint: b.querySelector('.limit-choice-hint').textContent, chosen: b.getAttribute('aria-pressed') === 'true', disabled: b.disabled })) : [],
          plain: [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null).map(b => b.textContent.trim()).filter(t => /^(Allowed accounts|Local models|Retry now|Stop)$/.test(t)) }; })()`;
      const shape = await until(() => chat.eval(one), x => x.title && x.choices.length === 4, 20000, 200).catch(() => chat.eval(one));
      check(`${agent} (c): one card, "No allowed account is available", wait (chosen), run now, allow a group, local model; no waiting card or its four plain buttons`,
        shape.cards === 1 && shape.waitCards === 0 && shape.title === 'No allowed account is available' && shape.plain.length === 0
          && shape.choices.map(x => x.label).join('|') === 'Wait for the reset|Run it now on another account|Allow another group|Use a local model' && shape.choices[0].chosen
          && /^Overseer retries at /.test(shape.choices[0].hint) && !shape.choices[1].disabled && !shape.choices[2].disabled, shape);
      await pictures(`${agent}-c-card`, chat);
      // Its select: the one accounts tree, Personal's account (outside the task's groups) offered too.
      await chat.eval(`document.querySelector('.limit-none-free .limit-choice[data-choice="now"]').click()`);
      const offered = await until(() => chat.eval(`[...document.querySelectorAll('.atree-popup .atree-row')].map(r => ({ label: r.querySelector('.atree-label').textContent, why: r.querySelector('.atree-desc')?.textContent || '', pick: r.classList.contains('pickable') }))`), x => x.length > 0, 10000, 200).catch(() => []);
      check(`${agent} (c): "Run it now" opens the accounts tree with ${P.name} (Personal, outside the task's groups) pickable`, offered.some(r => r.label === P.name && r.pick && /not allowed yet/.test(r.why)), offered);
      await pictures(`${agent}-c-select`, chat);
      await chat.eval(`window.OverseerAccountTree.close()`);
      for (const r of taskRuns(t.task)) { try { s.ctl('run.interrupt', { run_id: r.id }); } catch {} }
      await until(() => runOf(t.run), r => r && !['waiting_for_connection', 'queued', 'starting', 'running'].includes(r.status), 30000, 200);

      // ---------- (d) Continuity off: the limit card, and it waits on A.
      s.ctl('settings.set', { values: { enabled: false } });
      t = await started(`${word} continuity off`);
      before = starts().length;
      s.ctl('run.follow_up', { run_id: t.run, prompt: 'Reply OK again' });
      waited = await until(() => runOf(t.run), r => r && ['waiting_for_connection', 'failed'].includes(r.status), 60000, 200).catch(() => null);
      after = starts().slice(before);
      chat = await chatOf(t.run);
      c = await until(() => chat.eval(card), x => !!x && !!x.reset, 20000, 200).catch(() => null);
      check(`${agent} (d): Continuity off: the limit card shows, and the task waits on A though B and P are available`,
        !!waited && waited.profile_id === A.id && after.length >= 1 && after.every(x => x.mode === 'limit') && !!c && c.retry && taskRuns(t.task).length === 1, { status: waited && waited.status, card: c, starts: after });
      await pictures(`${agent}-d-card`, chat);
      for (const r of taskRuns(t.task)) { try { s.ctl('run.interrupt', { run_id: r.id }); } catch {} }
      await until(() => runOf(t.run), r => r && !['waiting_for_connection', 'queued', 'starting', 'running'].includes(r.status), 30000, 200);
    }

  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok) || !result.checks.length;
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
