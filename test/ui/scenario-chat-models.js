// Packaged-UI scenario for G9 of the standalone audit (fixtures only, no paid turn): the agent
// chat's model list is the account's own catalogue, the one the New Agent composer shows.
//   The Mac's default Claude login reports its models to the fixture's discovery (its own
//   {value, displayName, resolvedModel} rows). An agent's chat lists them by name with their
//   versions ("Default (recommended)", "Haiku", "Sonnet") and "Other model…", never the raw aliases
//   "sonnet / opus / haiku". A pick from the list and a name typed under "Other model…" each reach
//   the harness (the echo fixture reports its --model). Screenshot of the open model list.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user'];
const VIEW = '#agent-chat-view';

(async () => {
  const s = new Session('chat-models');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const systemHome = path.join(s.root, 'system-home');
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    fs.mkdirSync(path.join(systemHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'max' }));
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-models.json'), JSON.stringify([
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-fixture-default-1' },
      { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-1' },
      { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-fixture-sonnet-1' }]));
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'echo');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_TEST_SYSTEM_HOME: systemHome,
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Refresh Account Status');
    const runOf = id => s.ctl('state').runs.find(r => r.id === id);
    const turnsOf = id => s.ctl('run.turns', { run_id: id }) || [];
    // Each new process replaces the raw output. Match the fixture's exact prompt
    // so a missing or previous echo cannot satisfy the default-model assertion.
    const argvFor = (id, text) => {
      for (const rec of s.ctl('run.raw_output', { run_id: id, max_bytes: 1024 * 1024 }).lines || []) for (const line of String(rec.d || '').split('\n')) {
        let m; try { m = JSON.parse(line); } catch { continue; }
        for (const c of (m.type === 'assistant' && m.message?.content) || []) {
          if (c.type !== 'text' || !c.text.startsWith('ECHO ')) continue;
          const echo = JSON.parse(c.text.slice(5));
          if (echo.text === text) return echo.argv;
        }
      }
    };
    const arg = (argv, key) => { const at = (argv || []).indexOf(key); return at < 0 ? null : argv[at + 1]; };
    const modelArg = argv => arg(argv, '--model');
    const id = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Write the API docs', prompt: 'Write the API docs' }).run.id;
    await until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 30000, 200);

    await cdp.command('Overseer: Switch Agent…'); await cdp.waitQuickTitle('Switch to agent'); await cdp.type('Write the API docs'); await delay(400); await cdp.key('Enter'); await delay(1500);
    const chat = await s.agentView(id, { view: 'chat', ms: 30000 });
    const picker = name => VIEW + ' [data-action="agent-' + name + '"]';
    await chat.waitFor(`document.querySelector('${picker("model")}')?.offsetWidth && document.querySelector('${picker("effort")}')?.offsetWidth`, 20000);
    const openMenu = (name = 'model') => chat.eval(`(() => { window.OverseerUI.closeMenu(); document.querySelector('${picker(name)}').click(); return true; })()`);
    const models = () => chat.eval(`(() => { let head = ''; return [...document.querySelectorAll('.menu .menu-head, .menu .menu-item')].flatMap(e => {
      if (e.classList.contains('menu-head')) { head = e.textContent; return []; }
      return head === 'Model' ? [{ label: e.querySelector('.menu-label')?.textContent || '', hint: e.querySelector('.menu-hint')?.textContent || '', checked: e.getAttribute('aria-checked') === 'true' }] : []; }); })()`);
    // The catalogue is read per account in the background: open the list until it has arrived.
    let listed = [];
    for (let i = 0; i < 40 && !listed.some(m => m.label === 'Sonnet'); i++) { await openMenu(); await delay(250); listed = await models(); if (!listed.some(m => m.label === 'Sonnet')) await delay(500); }
    await s.screenshot('chat-model-picker');
    check("the chat's model list is the account's catalogue: names and versions, Default first, Other model… last",
      JSON.stringify(listed.map(m => [m.label, m.hint])) === JSON.stringify([['Default (recommended)', 'claude-fixture-default-1'], ['Haiku', 'claude-fixture-haiku-1'], ['Sonnet', 'claude-fixture-sonnet-1'], ['Other model…', '']]), listed);
    check('no raw alias ("sonnet", "opus", "haiku") is offered', !listed.some(m => /^(sonnet|opus|haiku)$/.test(m.label)), listed.map(m => m.label));
    // The menu fits its labels: "Default (recommended)" is never cut to "Default (recomme…"; a long version gives way.
    const fit = await chat.eval(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map(e => ({ label: e.textContent, cut: e.scrollWidth > e.clientWidth + 1 }))`);
    check('every label in the model menu is shown whole', fit.length > 0 && fit.every(f => !f.cut), fit);

    const send = async text => {
      const n = turnsOf(id).length;
      await chat.eval(`(() => { const p = document.querySelector('${VIEW} #prompt'); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('${VIEW} #send').click(); })()`);
      await until(() => turnsOf(id), t => t.length > n, 20000, 200);
      await until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 30000, 200);
      const argv = await until(() => argvFor(id, text), Array.isArray, 15000, 200);
      if (!Array.isArray(argv)) throw Error('Missing fixture echo for the selected model and prompt');
      return argv;
    };
    // A pick from the list reaches the harness as its id.
    await chat.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === 'Sonnet').click()`);
    await delay(300);
    await openMenu('effort');
    await chat.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === 'low').click()`);
    const chip = await chat.eval(`document.querySelector('${VIEW} .composer-tray').textContent`);
    await s.screenshot('chat-model-and-effort');
    const picked = await send('Add the error codes');
    check('model and effort controls send both choices to the agent', /Sonnet/.test(chip) && /low effort/.test(chip) && modelArg(picked) === 'sonnet' && arg(picked, '--effort') === 'low', { chip, model: modelArg(picked), effort: arg(picked, '--effort') });
    // Other model…: any name, typed, reaches the harness as typed.
    await openMenu(); await delay(300);
    await chat.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === 'Other model…').click()`);
    await cdp.waitQuickTitle('Model');
    await cdp.key('a', { meta: true }); await cdp.type('claude-fixture-custom-2'); await delay(200); await cdp.key('Enter'); await delay(600);
    const typed = await send('Add the examples');
    check('Other model… takes a typed name and the turn runs with it', modelArg(typed) === 'claude-fixture-custom-2', { model: modelArg(typed) });
    await openMenu();
    await chat.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === 'Default (recommended)').click()`);
    await openMenu('effort');
    await chat.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === 'Default').click()`);
    const defaults = await send('Review the final examples');
    check('choosing both defaults clears earlier overrides', !modelArg(defaults) && !arg(defaults, '--effort'), { model: modelArg(defaults), effort: arg(defaults, '--effort') });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { s.ctl('daemon.stop_all'); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
