// Antigravity in the standalone app: this Mac's account shows as signed in or not as `agy models` says,
// the agent menu offers it with its own models, and Add account signs in a second one through Google's
// page and its code, with no terminal. An account Google refuses is said plainly. `agy` is a script that
// prints what agy 1.5.21 printed, recorded in fixtures/transcripts/antigravity; no Google account is
// used and no page is opened. Hidden fixture windows only.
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
  const recorded = path.join(repoRoot, 'fixtures/transcripts/antigravity'), agy = path.join(s.root, 'agy'), signedOut = path.join(s.root, 'signed-out');
  const LINK = 'https://accounts.google.com/o/oauth2/auth?client_id=stand-in&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback';
  fs.writeFileSync(signedOut, '');
  // What opens a page in the person's browser here only writes down the page.
  const browser = path.join(s.root, 'browser'), opened = path.join(s.root, 'opened');
  fs.writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${opened}"\n`, { mode: 0o755 });
  // The recorded path stands for the file it writes here. A streamed reply can hold it in pieces, so
  // each step's pieces are joined, filled in and sent as one.
  fs.writeFileSync(agy, `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), at = ${JSON.stringify(recorded)};
const read = f => fs.readFileSync(path.join(at, f), 'utf8');
if (process.argv[2] === '--version') { console.log('1.5.21'); process.exit(0); }
// An added account has a home folder of its own, and signs in with the code "good-code".
const added = /[/]profiles[/]/.test(process.env.HOME), own = path.join(process.env.HOME, 'signed-in');
if (process.argv[2] === 'acp') {
  console.log('Open this link in a browser to log in with Google:\\n\\n  ${LINK}\\n\\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\\n');
  process.stdin.once('data', d => { const ok = String(d).trim() === 'good-code'; if (ok) fs.writeFileSync(own, ''); process.exit(ok ? 0 : 1); });
  return;
}
if (process.argv[2] === 'models') {
  if (added ? !fs.existsSync(own) : fs.existsSync(${JSON.stringify(signedOut)})) { process.stderr.write(read('models-signed-out.stderr.txt')); process.exit(1); }
  process.stdout.write(read('models.stdout.txt')); process.exit(0);
}
// A refused command: the recorded write's lines up to its step, as agy's shell step, then the recorded
// end of a turn whose command agy refused (that turn's own step lines were not kept).
if (process.argv.some(a => a.includes('rev-parse'))) {
  const step = read('tool-write.jsonl').trim().split('\\n').slice(0, 5).map(l => JSON.parse(l));
  for (const { step_update: u } of step) if (u && u.tool_info) { u.tool_name = u.tool_info.name = 'run_command'; u.tool_info.parameters = { CommandLine: 'git rev-parse HEAD > head.txt' }; }
  for (const r of step) console.log(JSON.stringify(r).split('{{CWD}}').join(process.cwd()));
  process.stdout.write(read('command-refused.jsonl')); process.stderr.write(JSON.parse(read('command-refused.meta.json')).stderr);
  process.exit(0);
}
// An account Google does not let use Antigravity, as recorded.
if (added) {
  process.stderr.write(JSON.parse(read('account-refused.meta.json')).stderr); process.stdout.write(read('account-refused.jsonl')); process.exitCode = 1;
  return;
}
// Two commands in agy's sandbox, as recorded.
if (process.argv.some(a => a.includes('commit it'))) { process.stdout.write(read('sandbox-commit.jsonl')); process.exit(0); }
const file = path.join(process.cwd(), 'hello.txt');
fs.writeFileSync(file, 'hi\\n');
const rows = read('tool-write.jsonl').trim().split('\\n').map(l => JSON.parse(l)), first = {};
for (const { step_update: u } of rows) if (u && u.text_delta) {
  if (first[u.step_index]) { first[u.step_index].text_delta += u.text_delta; u.text_delta = ''; } else first[u.step_index] = u;
}
for (const r of rows) console.log(JSON.stringify(r).split('{{CWD}}').join(file));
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
    check('the account is signed in once agy lists its models', signedIn && !/Not signed in/.test(signedIn), signedIn);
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

    // ---------- Add account: a second one, signed in through Google's page and its code. No terminal.
    await menu();
    await dash.eval(`document.getElementById('composer-add-account-antigravity').click()`);
    await cdp.input('Label for the Google / Antigravity account', 'Antigravity Work');
    const press = async text => {
      const button = `[...document.querySelectorAll('.notifications-toasts .monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(text)})`;
      await cdp.waitFor(`!!${button}`, 15000);
      await cdp.evalWorkbench(`${button}.click()`);
    };
    await press('Sign In');
    const box = `(() => { const w = document.querySelector('.quick-input-widget'); return !!w && w.style.display !== 'none' && /Sign in Antigravity Work/.test(w.querySelector('.quick-input-title')?.textContent || ''); })()`;
    await cdp.waitFor(box, 15000);
    check('the Google sign-in page agy printed was opened, unchanged', (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : '').split('\n').includes(LINK), fs.existsSync(opened) && fs.readFileSync(opened, 'utf8'));
    await delay(500);
    await s.screenshot('paste-code');
    await cdp.input('Sign in Antigravity Work', 'good-code');
    const said = await cdp.waitFor(`[...document.querySelectorAll('.notification-list-item')].map(e => e.textContent).find(t => /Signed in to Antigravity Work/.test(t)) || null`, 15000).catch(() => null);
    check('the pasted code signs the new account in', !!said, said);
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
    const offered = await dash.eval(`${levels}.map(b => b.querySelector('.menu-label').textContent + (b.getAttribute('aria-checked') === 'true' ? ' *' : '')).slice(0, 4)`);
    check('the effort menu offers the four efforts, on medium', JSON.stringify(offered) === JSON.stringify(['low', 'medium *', 'high', 'xhigh']), offered);
    await crop(dash, '.menu', 'effort-menu');
    await dash.eval(`${levels}.find(b => b.querySelector('.menu-label').textContent === 'low').click()`);
    await dash.eval(`(() => { const task = ${composer}.querySelector('#task'); task.value = 'Say hello.'; task.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await delay(300);
    await s.screenshot('effort-chosen');
    await dash.eval(`${composer}.querySelector('#start').click()`);
    const started = await until(() => s.ctl('state').runs.find(r => r.harness === 'antigravity'), r => r?.status === 'completed', 20000, 300).catch(() => null);
    check('the agent starts on the low effort, by the name agy lists', started?.model === 'gemini-4-hydrogen-low', started && started.model);

    // ---------- An agent on it runs (recorded output) and shows its reply once.
    const run = s.ctl('task.create', { repo, harness: 'antigravity', profile_id: 'system-antigravity', model: 'gemini-4-hydrogen-low', prompt: 'Create hello.txt containing hi.', title: 'Create hello.txt' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === run)?.status, v => v === 'completed', 20000, 300);
    await s.selectAgent('Create hello.txt', { settle: 500 });
    const agent = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(run)} && !!document.querySelector('#view-mode')`);
    await agent.eval(`document.querySelector('[data-view="chat"]')?.click()`);
    const shown = await agent.waitFor(`(() => { const n = (document.body.innerText.match(/Created hello\\.txt/g) || []).length; return n ? { n, account: document.querySelector('#agent-account')?.textContent } : null; })()`, 15000).catch(() => null);
    check('the agent shows its reply once, on the Antigravity account', shown && shown.n === 1 && /Antigravity/.test(shown.account), shown);
    await s.screenshot('agent');

    // ---------- A command agy refuses by itself: the step and the turn say so.
    const no = s.ctl('task.create', { repo, harness: 'antigravity', profile_id: 'system-antigravity', model: 'gemini-4-hydrogen-low', prompt: 'Run git rev-parse HEAD and save it to head.txt.', title: 'Save the commit id' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === no)?.status, v => v === 'failed', 20000, 300);
    await s.selectAgent('Save the commit id', { settle: 500 });
    const chat = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(no)} && !!document.querySelector('#view-mode')`);
    await chat.eval(`document.querySelector('[data-view="chat"]')?.click()`);
    const refused = await chat.waitFor(`(() => { const end = [...document.querySelectorAll('.turn-foot .done')].map(e => e.textContent.trim()).filter(Boolean).pop(); return end ? { end, step: document.querySelector('.tool-result')?.textContent.trim() } : null; })()`, 15000).catch(() => null);
    check('a refused command reads refused, and the turn says Antigravity refused it', refused && refused.step === 'refused' && refused.end === 'Antigravity refused a command', refused);
    const inChat = await chat.eval(`document.body.innerText`);
    check("agy's own refusal text, with its bypass flag, is not in the chat", !/dangerously-skip-permissions|jetski/.test(inChat));
    const marks = (await s.agentRows()).filter(r => r.label === 'Save the commit id').map(r => r.aria || '');
    check('the agents list does not show it as completed', marks.length && marks.every(a => /failed/i.test(a) && !/completed/i.test(a)), marks);
    await s.screenshot('refused');

    // ---------- An account Google does not let use Antigravity: said plainly, with no page to verify it.
    const not = s.ctl('task.create', { repo, harness: 'antigravity', profile_id: second, prompt: 'Say hello.', title: 'Refused account' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === not)?.status, v => v === 'failed', 20000, 300);
    await s.selectAgent('Refused account', { settle: 500 });
    const turned = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(not)} && !!document.querySelector('#view-mode')`);
    await turned.eval(`document.querySelector('[data-view="chat"]')?.click()`);
    const words = await turned.waitFor(`/does not let this account use Antigravity/.test(document.body.innerText) && document.body.innerText`, 15000).catch(() => turned.eval(`document.body.innerText`));
    check('a refused account is said plainly, with no link or word about verifying it', /Google does not let this account use Antigravity\. Choose another account\./.test(words) && !/verify|\{\{LINK|eligib|exit code/i.test(words), words.slice(0, 1500));
    await s.screenshot('refused-account');

    // ---------- Auto: commands that ran in agy's sandbox.
    const yes = s.ctl('task.create', { repo, harness: 'antigravity', profile_id: 'system-antigravity', model: 'gemini-4-hydrogen-low', permission_mode: 'auto', prompt: 'Write the commit id to head.txt and commit it.', title: 'Commit the id' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === yes)?.status, v => v === 'completed', 20000, 300);
    await s.selectAgent('Commit the id', { settle: 500 });
    const ran = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(yes)} && !!document.querySelector('#view-mode')`);
    await ran.eval(`document.querySelector('[data-view="chat"]')?.click()`);
    const end = await ran.waitFor(`[...document.querySelectorAll('.turn-foot .done')].map(e => e.textContent.trim()).filter(Boolean).pop() || null`, 15000).catch(() => null);
    check('commands that ran in the sandbox end as Done', end === 'Done', end);
    await ran.eval(`document.querySelector('.steps-fold') && (document.querySelector('.steps-fold').open = true)`);
    await delay(300);
    await s.screenshot('sandbox');
  } catch (e) { result.error = String(e && e.stack || e); s.note('ERROR', result.error); await s.screenshot('error').catch(() => {}); }
  finally {
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
