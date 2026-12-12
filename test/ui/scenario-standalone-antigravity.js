// Antigravity in the standalone app: this Mac's account shows as signed in or not as agy's protocol says
// (its typed answer to a no-turn session), the agent menu offers it with the models that session offers, and Add account signs in a second one through Google's
// page and its code, with no terminal. Agents on it, replayed from recorded `agy acp` sessions, show
// their replies, an Ask-first request, the plan, a picture sent with the prompt and a subagent as other
// agents do. No Google account is used and no page is opened. Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-antigravity'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const agy = path.join(s.root, 'agy'), signedOut = path.join(s.root, 'signed-out');
  const LINK = 'https://accounts.google.com/o/oauth2/auth?client_id=stand-in&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback';
  fs.writeFileSync(signedOut, '');
  // What opens a page in the person's browser here only writes down the page.
  const browser = path.join(s.root, 'browser'), opened = path.join(s.root, 'opened');
  fs.writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${opened}"\n`, { mode: 0o755 });
  // `agy acp --login` asks for Google's code; `agy acp` plays back recorded ACP sessions
  // (fixtures/transcripts/antigravity-acp/replay.js), signed out as agy answered when signed out.
  const replay = path.join(repoRoot, 'fixtures/transcripts/antigravity-acp/replay.js');
  fs.writeFileSync(agy, `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
if (process.argv[2] === '--version') { console.log('1.5.21'); process.exit(0); }
// An added account has a home folder of its own, and signs in with the code "good-code".
const added = /[/]profiles[/]/.test(process.env.HOME), own = path.join(process.env.HOME, 'signed-in');
if (process.argv[2] === 'acp' && process.argv.includes('--login')) {
  console.log('Open this link in a browser to log in with Google:\\n\\n  ${LINK}\\n\\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\\n');
  process.stdin.once('data', d => { const ok = String(d).trim() === 'good-code'; if (ok) fs.writeFileSync(own, ''); process.exit(ok ? 0 : 1); });
  return;
}
if (added ? !fs.existsSync(own) : fs.existsSync(${JSON.stringify(signedOut)})) process.env.AGY_REPLAY_SIGNED_OUT = '1';
require(${JSON.stringify(replay)});
`, { mode: 0o755 });
  /** A readable crop of one element of a webview, with a margin, once its opening animation ended. */
  const crop = async (frame, selector, label, pad = 12) => {
    await frame.waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && !e.getAnimations({ subtree: true }).some(a => a.playState === 'running') && getComputedStyle(e).opacity === '1'; })()`, 5000).catch(() => {});
    await delay(300);
    const r = await frame.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, iw: innerWidth, ih: innerHeight }; })()`);
    if (!r) { s.note('no element to crop: ' + selector); return null; }
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - r.iw) < 3 && Math.abs(x.h - r.ih) < 3) || frames[0];
    return s.screenshot(label, { x: Math.max(0, f.x + r.x - pad), y: Math.max(0, f.y + r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad });
  };
  try {
    const repo = makeRepo(path.join(s.root, 'shop'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { BROWSER: browser, OVERSEER_ANTIGRAVITY_PATH: agy, OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    const cdp = await s.connect();
    await s.waitOnline();

    // ---------- The Accounts list: signed out, then signed in.
    const av = await s.accountsView(20000);
    const row = () => av.eval(`[...document.querySelectorAll('#accounts .atree-row[data-row^="profile:"]')].map(r => r.textContent).find(t => /Antigravity/.test(t)) || ''`);
    const out = await until(row, t => /Not signed in/.test(t), 20000, 300).catch(row);
    check('the account says it is not signed in', /Not signed in/.test(out), out);
    await crop(av, '#accounts', 'accounts-signed-out', 32);
    fs.rmSync(signedOut);
    await cdp.command('Overseer: Refresh Account Status');
    const signedIn = await until(row, t => t && !/Not signed in/.test(t), 20000, 300).catch(row);
    check('the account is signed in once agy opens a session for it', signedIn && !/Not signed in/.test(signedIn), signedIn);
    await crop(av, '#accounts', 'accounts-signed-in', 32);

    // ---------- The agent menu: the account and its models can be chosen.
    await cdp.command('Overseer: New Agent');
    const dash = await s.editorView(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')`);
    const menu = async () => {
      await dash.eval(`window.OverseerUI?.closeMenu?.(); document.querySelector('.view-composer:not([hidden]) #target').click()`);
      await dash.waitFor(`!!document.querySelector('.menu-agent')`, 5000);
      await dash.eval(`(() => { const g = [...document.querySelectorAll('.menu-agent .menu-group-toggle')].find(b => /Antigravity/.test(b.textContent)); if (g && g.getAttribute('aria-expanded') !== 'true') g.click(); })()`);
      return dash.eval(`[...(document.querySelector('.menu-agent .menu-group[aria-label="Antigravity"]')?.querySelectorAll('.menu-item') || [])].map(b => ({ text: b.textContent, off: b.disabled }))`);
    };
    const items = await until(menu, list => list.some(i => /Gemini 4 Hydrogen/.test(i.text)), 20000, 700).catch(menu);
    check('the agent menu offers the account and its model once, not once per effort', items.some(i => /^Antigravity/.test(i.text) && !i.off) && items.filter(i => /Gemini 4 Hydrogen/.test(i.text) && !i.off).length === 1, items);
    check('the agent menu offers Add account', items.some(i => /Add account/.test(i.text)), items);
    await dash.eval(`[...document.querySelectorAll('.menu-agent .menu-item')].find(b => /Gemini 4 Hydrogen/.test(b.textContent)).scrollIntoView({ block: 'end' })`);
    await crop(dash, '.menu-agent', 'agent-menu');
    await dash.eval(`[...document.querySelectorAll('.menu-agent .menu-item')].find(b => /Gemini 4 Hydrogen/.test(b.textContent)).click()`);
    await delay(400);
    const chosen = await dash.eval(`document.querySelector('.view-composer:not([hidden])').textContent`);
    check('the composer is on Antigravity and no longer asks to sign in', /Antigravity/.test(chosen) && !/not signed in/i.test(chosen), chosen.slice(0, 400));

    // ---------- Add account lists four providers; one whose tool is not installed says so and opens nothing.
    const toasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notifications-toasts .notification-toast')].length`);
    const toastsBefore = await toasts();
    await cdp.host.begin('overseer.addProfile', []).catch(() => {});
    await cdp.waitQuickTitle('Add account');
    await delay(300);
    const listed = await cdp.quickInputState();
    const lines = ['OpenAI, Codex · not installed', 'Anthropic, Claude Code · not installed', 'Google, Antigravity', 'Local models, OpenCode · not installed'];
    check('Add account lists four providers, one line each, a missing tool saying "not installed"', listed.title === 'Add account' && JSON.stringify(listed.rows) === JSON.stringify(lines), listed);
    await cdp.pick('Add account', 'OpenAI');
    await delay(1200);
    const afterPick = { prompt: await cdp.quickInputState(), toasts: await toasts() - toastsBefore };
    check('picking a provider whose tool is not installed opens no prompt and no notification', !afterPick.prompt && afterPick.toasts === 0, afterPick);

    // ---------- Add account: a second one, signed in through Google's page and its code. No terminal.
    await menu();
    await dash.eval(`document.getElementById('composer-add-account-antigravity').click()`);
    await cdp.input('Label for the Google account', 'Antigravity Work');
    const press = async text => {
      const button = `[...document.querySelectorAll('.notifications-toasts .monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
      await cdp.waitFor(`!!${button}`, 15000);
      await cdp.evalWorkbench(`${button}.click()`);
    };
    await press('Sign In');
    // Its sign-in window asks for Google's code in a field of its own.
    const signIn = await cdp.webview(`/^sign-in-/.test(document.body.dataset.tool || '') && document.body.dataset.state === 'code'`, 20000);
    check('the Google sign-in page agy printed was opened, unchanged', (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : '').split('\n').includes(LINK), fs.existsSync(opened) && fs.readFileSync(opened, 'utf8'));
    const asks = await signIn.eval(`({ title: document.getElementById('sign-in-title').textContent, field: document.getElementById('sign-in-code-input')?.getAttribute('aria-label') })`);
    const quick = await cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget')].some(e => e.style.display !== 'none' && !!e.offsetParent)`);
    check('the sign-in window asks for the code, with no input box', asks.title === 'Sign in to Antigravity Work · Antigravity' && asks.field === 'Code from Google' && !quick, { asks, quick });
    await signIn.eval(`(() => { const input = document.getElementById('sign-in-code-input'); input.value = 'good-code'; input.form.requestSubmit(); return true; })()`);
    const closed = await until(() => cdp.call('Target.getTargets').then(r => r.targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url)).length), n => n === 0, 15000, 300).catch(() => -1);
    check('the pasted code signs the new account in and its window closes', closed === 0, closed);
    check('no sign-in terminal opened', await cdp.evalWorkbench(`![...document.querySelectorAll('.terminal-tabs-entry, .terminal-wrapper')].length`));
    const rows = () => av.eval(`[...document.querySelectorAll('#accounts .atree-row[data-row^="profile:"]')].map(r => r.textContent).filter(t => /Antigravity/.test(t))`);
    const both = await until(rows, list => list.length === 2 && !list.some(t => /Not signed in/.test(t)), 15000, 300).catch(rows);
    check('both accounts are listed, signed in', both.length === 2 && !both.some(t => /Not signed in/.test(t)), both);
    await crop(av, '#accounts', 'two-accounts', 32);
    await cdp.command('Notifications: Clear All Notifications').catch(() => {});
    const second = s.ctl('state').profiles.find(p => p.name === 'Antigravity Work')?.id;
    const picks = await until(menu, list => list.some(i => /Antigravity Work/.test(i.text)), 15000, 700).catch(menu);
    check('the agent menu offers both accounts', picks.some(i => /Antigravity Work/.test(i.text) && !i.off), picks);
    await crop(dash, '.menu-agent', 'agent-menu-two-accounts');
    await dash.eval(`[...document.querySelectorAll('.menu-agent .menu-item')].find(b => /Gemini 4 Hydrogen/.test(b.textContent)).click()`);

    // ---------- Its effort is in the composer's own menu, and the agent starts on agy's name for it.
    const composer = `document.querySelector('.view-composer:not([hidden])')`;
    const levels = `[...document.querySelectorAll('.menu .menu-item')]`;
    await dash.eval(`${composer}.querySelector('[data-action="tune"]').click()`);
    await dash.waitFor(`${levels}.some(b => b.querySelector('.menu-label')?.textContent === 'xhigh')`, 5000);
    const offered = await dash.eval(`${levels}.map(b => b.querySelector('.menu-label').textContent + (b.getAttribute('aria-checked') === 'true' ? ' *' : '')).slice(0, 5)`);
    check('the effort menu offers agy\'s four thought levels after Default', JSON.stringify(offered.map(o => o.replace(' *', ''))) === JSON.stringify(['Default', 'low', 'medium', 'high', 'xhigh']), offered);
    await crop(dash, '.menu', 'effort-menu');
    await dash.eval(`${levels}.find(b => b.querySelector('.menu-label').textContent === 'low').click()`);
    await dash.eval(`(() => { const task = ${composer}.querySelector('#task'); task.value = 'Create b.txt containing the single letter b. Nothing else.'; task.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await delay(300);
    await s.screenshot('effort-chosen');
    await dash.eval(`${composer}.querySelector('#start').click()`);
    const started = await until(() => s.ctl('state').runs.find(r => r.harness === 'antigravity'), r => r?.status === 'completed', 20000, 300).catch(() => null);
    check('the agent starts on agy\'s model at the low thought level', started?.model === 'gemini-4-hydrogen' && started?.effort === 'low', started && [started.model, started.effort]);

    // ---------- Recorded agy sessions, replayed: each shows as Claude Code's and Codex's agents do.
    const open = async (run, title) => {
      await s.selectAgent(title, { settle: 500 });
      const view = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(run)} && !!document.querySelector('#view-mode')`);
      await view.eval(`document.querySelector('[data-view="chat"]')?.click()`);
      return view;
    };
    const start = (prompt, title, extra) => s.ctl('task.create', { repo, harness: 'antigravity', profile_id: 'system-antigravity', prompt, title, ...extra }).run.id;
    const settled = (run, statuses) => until(() => s.ctl('state').runs.find(r => r.id === run)?.status, v => statuses.includes(v), 20000, 300);

    // Accept edits: the reply once, on the Antigravity account.
    const made = start('Create b.txt containing the single letter b. Nothing else.', 'Create b.txt', { permission_mode: 'acceptEdits' });
    await settled(made, ['completed']);
    const agent = await open(made, 'Create b.txt');
    const shown = await agent.waitFor(`(() => { const n = (document.body.innerText.match(/containing b|containing \`b\`/g) || []).length; return n ? { n, account: document.querySelector('#agent-account')?.textContent } : null; })()`, 15000).catch(() => null);
    check('the agent shows its reply once, on the Antigravity account', shown && shown.n === 1 && /Antigravity/.test(shown.account), shown);
    await s.screenshot('agent');

    // Ask first: agy asks before its edit; the owner sees the file and the change, and allows it.
    const asked = start("Append a line 'two' to a.txt using your file editing tool. Nothing else.", 'Append to a.txt', { permission_mode: 'manual' });
    await settled(asked, ['waiting_for_user']);
    const ask = await open(asked, 'Append to a.txt');
    const card = await ask.waitFor(`(() => { const t = document.body.innerText; return /Allow Edit a\\.txt\\?/.test(t) ? t : null; })()`, 15000).catch(() => null);
    check('an Ask-first edit waits for the owner, naming the file by agy\'s own tool', !!card && !/call_\d/.test(card), card && card.slice(0, 600));
    await s.screenshot('ask-first');
    const req = s.ctl('state').runs.find(r => r.id === asked).attention;
    s.ctl('run.permission', { run_id: asked, request_id: req.request_id, allow: true, always: false });
    await settled(asked, ['completed']);
    const edited = await ask.waitFor(`/Edited/.test(document.body.innerText) && /Appended/.test(document.body.innerText) && document.body.innerText`, 15000).catch(() => null);
    check('after Allow the edit and the reply show', !!edited, edited && edited.slice(0, 600));
    // The header follows the run: done, with the edited file counted (the replayed agy makes its edit).
    const head = `({ status: document.querySelector('#status')?.dataset.text, total: document.querySelector('#total')?.textContent })`;
    const header = await ask.waitFor(`(() => { const h = ${head}; return h.status === 'completed' && /^1 file/.test(h.total || '') ? h : null; })()`, 15000).catch(() => ask.eval(head));
    check('after Allow the header shows the agent done, with 1 file', header && header.status === 'completed' && /^1 file/.test(header.total || ''), header);
    await s.screenshot('ask-first-allowed');

    // A picture with the prompt, agy's plan as a plan step, and a command the owner denies.
    // The picture of the recorded session: a small blue square.
    const png = fs.readFileSync(path.join(repoRoot, 'fixtures/transcripts/antigravity-acp/session.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
      .find(r => r.msg.method === 'session/prompt').msg.params.prompt.find(b => b.type === 'image').data;
    const steps = start("Do these in order, briefly. 1) Write a three-step plan with your planning or task-list tool. 2) Say in one sentence what the attached image shows. 3) Read README.md. 4) Search this folder for the word hello. 5) Read missing.txt (it does not exist). 6) Append a line 'two' to a.txt. 7) Run the shell command: ls. Then stop.", 'Plan and steps', { permission_mode: 'manual', images: [{ mime: 'image/png', data: png }] });
    await settled(steps, ['waiting_for_user']);
    const stepReq = s.ctl('state').runs.find(r => r.id === steps).attention;
    s.ctl('run.permission', { run_id: steps, request_id: stepReq.request_id, allow: false, always: false });
    await settled(steps, ['completed', 'failed']);
    const plan = await open(steps, 'Plan and steps');
    await plan.eval(`document.querySelectorAll('.steps-fold').forEach(d => d.open = true)`);
    const planned = await plan.waitFor(`(() => { const t = document.body.innerText; return /Updated the plan/.test(t) && /Read/.test(t) && /Denied · Run grep/.test(t) ? t : null; })()`, 15000).catch(() => null);
    check('the plan shows as Updated the plan, with the read step and the denied command', !!planned && !/call_\d/.test(planned), planned && planned.slice(0, 800));
    await s.screenshot('plan-and-steps');

    // A subagent agy starts shows as delegated.
    const sub = start("Start a subagent that reads README.md. Wait for its result, then tell me README's first line.", 'Subagent', { permission_mode: 'auto' });
    await settled(sub, ['completed']);
    const delegated = await open(sub, 'Subagent');
    await delegated.eval(`document.querySelectorAll('.steps-fold').forEach(d => d.open = true)`);
    const told = await delegated.waitFor(`/Delegated/.test(document.body.innerText) && document.body.innerText`, 15000).catch(() => null);
    check('the subagent step reads Delegated, with its role', !!told && /README Reader/.test(told), told && told.slice(0, 600));
    await s.screenshot('subagent');
  } catch (e) { result.error = String(e && e.stack || e); s.note('ERROR', result.error); await s.screenshot('error').catch(() => {}); }
  finally {
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
