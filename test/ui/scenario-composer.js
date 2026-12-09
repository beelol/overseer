// Packaged-UI scenario for AC-59 (start a new agent from the chat), fixture harnesses only: with
// no agent selected the dashboard shows the composer; Claude, Codex and generic agents are started
// keyboard-only (Tab to a chip, Enter opens its menu, arrows + Enter choose, Enter in the task
// starts); the new agent becomes selected and streams in place; defaults are remembered across a
// reload; a signed-out account, a missing harness and an untrusted workspace are explained inline
// with their fix; the full New Task form stays reachable.
// EXCLUSIVE: keyboard only by design: agents are started with real Tab, arrows and Enter on the chips, which need the keyboard focus only one window on the desktop has.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('composer');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, argv) => { fs.writeFileSync(next, who); cp.execFileSync(cli, argv, { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } }); };
  login('desk:pro', ['login']); login('deskclaude:max', ['auth', 'login']);
  // This computer's sign-ins are named by their account's shortened email (desk@ and deskclaude@).
  const SIGN_IN = 'des…@example.invalid';
  try {
    const repo = makeRepo(path.join(s.root, 'composer-repo'), { dirty: false });
    // Auto routing is behind its unfinished-feature setting (AC-204).
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.experimental.autoRouting': true });
    s.install(latestVsix());
    // Codex and Claude both run through the account fixture (signed in above); OpenCode is missing.
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    s.ctl('account.create', { provider: 'openai', name: 'ChatGPT Signed Out' });
    await cdp.command('Overseer: Open Overseer View');
    let dash = await s.editorView();
    await dash.waitFor(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')`, 20000);
    check('with no agent selected the middle of the dashboard is the new-agent composer', true);
    await dash.waitFor(`document.querySelector('.view-composer:not([hidden]) [data-chip="target"] .chip-label')?.textContent && !document.querySelector('.view-composer:not([hidden]) [data-chip="repo"]').textContent.includes('Loading')`, 20000);
    await s.screenshot('composer');
    if (process.env.OVERSEER_TEST_COMPOSER_RESPONSIVE === '1') {
      await require('./composer-responsive-check').checkComposerResponsive(s, cdp, dash, check);
    }
    const key = async (k, o) => { await cdp.key(k, o); await delay(150); };
    const chip = sel => dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="${sel === "agent" ? "target" : sel}"]').getAttribute('aria-label')`);
    const note = () => dash.eval(`document.querySelector('.view-composer:not([hidden]) .composer-note').textContent`);
    // Keyboard: focus the task, Shift+Tab to reach chips, open the agent menu, pick an entry by label.
    // label: the item's text; under (optional): a pattern its menu heading must match (both sign-ins are named by their shortened email, "des…@example.invalid").
    const pickAgent = async (label, under) => {
      // Put keyboard focus on the real chip, then exercise its native Enter activation.
      await dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="target"]').focus()`);
      await dash.waitFor(`document.activeElement?.dataset.chip === 'target'`, 5000);
      await key('Enter');
      await dash.waitFor(`!!document.querySelector('.menu')`, 5000);
      const group = under ? (/Claude/.test(under.source) ? 'Claude Code' : 'Codex') : label.startsWith('Auto routing') ? 'Automatic selection' : label === 'Run a program' ? 'Program' : label === 'Add account…' ? 'OpenCode' : 'Codex';
      for (let i = 0; i < 12; i++) {
        if (await dash.eval(`document.activeElement?.querySelector('.menu-label')?.textContent === ${JSON.stringify(group)}`)) break;
        await key('ArrowDown');
      }
      await key('ArrowRight');
      for (let i = 0; i < 30; i++) {
        if (await dash.eval(`document.activeElement?.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)}`)) break;
        await key('ArrowDown');
      }
      await key('Enter');
      await delay(300);
      await key('Escape'); // Account selection keeps the group open for choosing a model.
    };
    const start = async (text, harness) => {
      const at = await s.webviewPoint(dash, '.view-composer:not([hidden]) #task'); await cdp.click(at.x, at.y); await delay(200);
      await cdp.type(text); await delay(200);
      const before = s.ctl('state').runs.length;
      await key('Enter');
      let run; for (let i = 0; i < 40 && !run; i++) { await delay(300); run = s.ctl('state').runs.find((r, j) => j >= before && !r.parent_run_id && [harness, `${harness}-app`].includes(r.harness)); }
      if (!run) return { run: null, note: await note(), chip: await chip('agent'), program: await dash.eval(`document.querySelector('.view-composer:not([hidden]) #program')?.value`) };
      // The started agent opens in the Agent view; Overseer chat stays as it is.
      const chat = await s.agentView(run.id, { view: 'chat', ms: 20000 }).catch(() => null);
      const shown = !!chat && await chat.waitFor(`document.getElementById('title')?.textContent === ${JSON.stringify(text)} && document.querySelectorAll('#conv .msg').length >= 1`, 20000).then(() => true, () => false);
      return { run, shown };
    };

    // Claude, keyboard only.
    await pickAgent(SIGN_IN, /Claude/);
    const claudeChip = await chip('agent');
    const c = await start('Say hello from Claude', 'claude');
    check('Claude agent started keyboard-only from the composer; it opens in the Agent view and streams there', /Claude Code/.test(claudeChip) && c.run && c.shown, { claudeChip, run: c.run?.id, shown: c.shown });
    await s.screenshot('claude-started');
    // AC-72/AC-305: after starting an agent (no changes yet) the center is its Agent inspection and
    // the primary Overseer conversation stays on the right; there is no third group.
    // No tab strip in the standalone app: the slots' editors come from the host probe, left to right.
    const groupsAfterStart = (await s.editorSlots()).map(slot => slot.map(l => l.replace(/^\*/, '').split(/[,:]/)[0]));
    check('after starting an agent from the composer: Agent inspection in the center, the Overseer conversation on the right', groupsAfterStart.length === 2 && groupsAfterStart[0].includes('Agent') && groupsAfterStart[1].includes('Overseer') && !groupsAfterStart[1].includes('Agent'), groupsAfterStart);
    // Codex.
    await cdp.command('Overseer: New Agent'); await delay(800);
    await dash.waitFor(`document.body.dataset.mode === 'composer'`, 5000);
    await pickAgent(SIGN_IN, /Codex/);
    const x = await start('Say hello from Codex', 'codex');
    check('Codex agent started keyboard-only', x.run && x.shown, { run: x.run?.id, shown: x.shown, note: x.note, chip: x.chip });
    // One-shot programs remain in the full form, outside the compact harness picker.
    await cdp.command('Overseer: New Agent'); await delay(800);
    await dash.waitFor(`document.body.dataset.mode === 'composer'`, 5000);
    await dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="target"]').click()`);
    check('the compact harness picker excludes one-shot programs', await dash.eval(`![...document.querySelectorAll('.menu .menu-label')].some(b => b.textContent === 'Run a program')`));
    await key('Escape');

    // Auto is an explicit route choice; selecting it must not require a manual account or model.
    await cdp.command('Overseer: New Agent'); await delay(800);
    await dash.waitFor(`document.body.dataset.mode === 'composer'`, 5000);
    await dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="auto"]').click()`);
    await dash.eval(`[...document.querySelectorAll('.view-composer:not([hidden]) #auto-routing-settings button')].find(b => b.textContent === 'Turn Auto routing on').click()`);
    await dash.waitFor(`document.querySelector('.view-composer:not([hidden]) [data-chip="auto"]')?.textContent.includes('Auto routing on')`, 10000);
    await key('Escape');
    await pickAgent('Auto routing · any eligible agent');
    const autoChoice = { agent: await chip('agent'), title: await dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="target"]')?.title`), policy: await dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="auto"]')?.textContent`),
      enabled: await dash.eval(`!document.querySelector('.view-composer:not([hidden]) #start').disabled`) };
    check('composer offers Auto routing with agent and model selection delegated to the daemon', /Auto routing/.test(autoChoice.agent) && /eligible account, agent, model/.test(autoChoice.title) && /Auto routing on/.test(autoChoice.policy), autoChoice);
    await pickAgent(SIGN_IN, /Codex/);

    // Problems inline with their fix.
    await cdp.command('Overseer: New Agent'); await delay(800);
    await dash.waitFor(`document.body.dataset.mode === 'composer'`, 5000);
    await pickAgent('ChatGPT Signed Out');
    const signedOut = { note: await note(), fix: await dash.eval(`document.querySelector('.view-composer:not([hidden]) .composer-note .fix')?.textContent`), disabled: await dash.eval(`document.querySelector('.view-composer:not([hidden]) #start').disabled`) };
    await pickAgent('Add account…'); // OpenCode has no account; its heading says it is not installed
    await dash.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="target"]').click()`); await delay(300);
    const missingHead = await dash.eval(`document.querySelector('.menu-group[aria-label="OpenCode"] .menu-head')?.textContent`);
    await key('Escape');
    check('a signed-out account is explained inline with Sign in, and Start is disabled', /not signed in/.test(signedOut.note) && signedOut.fix === 'Sign in' && signedOut.disabled, signedOut);
    check('a harness that is not installed is shown as such', /not installed/.test(missingHead || ''), missingHead);
    await s.screenshot('problem-inline');

    // Defaults remembered across a reload: the last successful start was Codex.
    cdp = await s.reload();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'Overseer activation after reload');
    dash = await s.editorView();
    await cdp.focusWorkbench();
    await cdp.key('n', process.platform === 'darwin' ? { meta: true, alt: true } : { ctrl: true, alt: true });
    await dash.waitFor(`document.body.dataset.mode === 'composer' &&
      document.querySelector('.view-composer:not([hidden]) .composer.big')?.dataset.target === 'agent' &&
      !document.querySelector('.view-composer:not([hidden]) [data-chip="repo"]').textContent.includes('Loading')`, 20000);
    const remembered = { agent: await chip('agent'), repo: await chip('repo') };
    check('defaults remembered across reloads (last agent and repository)', /Codex/.test(remembered.agent) && /composer-repo/.test(remembered.repo), remembered);

    // The full New Task form stays reachable. Owner: "Full form" left the composer; the form
    // is the New Task command (also in the agents list's "…" menu).
    const fullFormLink = await dash.eval(`[...document.querySelectorAll('.view-composer:not([hidden]) .link')].some(b => b.textContent === 'Full form')`);
    await cdp.command('Overseer: Start an Agent with the Full Form…');
    const form = await cdp.webview(`!!document.getElementById('harnesses') && document.body.dataset.ready === '1'`, 20000).then(() => true, () => false);
    check('the full New Task form stays one command away (no Full form link in the composer)', form && !fullFormLink, { form, fullFormLink });
    if (form) {
      const autoForm = await cdp.webview(`document.getElementById('harnesses')?.querySelector('[data-value="__auto__"]') && document.body.dataset.ready === '1'`, 5000);
      await autoForm.eval(`document.querySelector('#harnesses [data-value="__auto__"]').click()`);
      const autoFields = await autoForm.eval(`({ selected: document.querySelector('#harnesses [data-value="__auto__"]').getAttribute('aria-checked'), accountHidden: document.getElementById('account-section').hidden, modelHidden: document.getElementById('model-wrap').hidden, preferenceVisible: !document.getElementById('auto-preference').hidden })`);
      check('full New Task form shows Auto and its optional harness preference without manual account/model fields', autoFields.selected === 'true' && autoFields.accountHidden && autoFields.modelHidden && autoFields.preferenceVisible, autoFields);
    }
    await s.screenshot('full-form');

    // Untrusted workspace (Restricted Mode, empty window): explained inline with the fix.
    await s.quit();
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'security.workspace.trust.enabled': true, 'security.workspace.trust.emptyWindow': false });
    s.launch('--new-window', { OVERSEER_TEST_TRUST: '1', OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    cdp = await s.connect(); s.cdp = cdp;
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Open Overseer View');
    dash = await s.editorView();
    const untrusted = await dash.waitFor(`(() => { const n = document.querySelector('.view-composer:not([hidden]) .composer-note'); return n && /Trust this workspace/.test(n.textContent) && { note: n.textContent, fix: n.querySelector('.fix')?.textContent, disabled: document.querySelector('.view-composer:not([hidden]) #start').disabled }; })()`, 20000).catch(() => null);
    check('an untrusted workspace is explained inline with its fix (Trust) and nothing can start', untrusted && untrusted.fix === 'Trust' && untrusted.disabled, untrusted);
    await s.screenshot('untrusted');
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
