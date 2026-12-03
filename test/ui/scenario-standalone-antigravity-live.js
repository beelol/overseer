// LIVE paid scenario (two tiny turns, gemini-4-hydrogen at thought level low) for Antigravity in the standalone app (AC-375).
// The real `agy acp` runs on this Mac's own Antigravity sign-in, behind a pass-through that writes
// every message both ways to a recording; the recording is cleaned into
// fixtures/transcripts/antigravity-acp/live.jsonl by clean.py. Turn 1 (Ask first): agy asks before
// its edit, which the owner allows, and before a command, which the owner denies. Turn 2 (a
// follow-up with the agent's channel to Overseer): a plan, a call to Overseer's own `report` tool,
// and a one-line answer that needs the first turn. Pictures in Overseer Dark and Overseer Light.
// Needs OVERSEER_AGY_LIVE_BIN (agy) and OVERSEER_AGY_LIVE_HOME (the home folder of its sign-in).
// It never signs in or out. Hidden windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
(async () => {
  const s = new Session('standalone-antigravity-live'), result = { checks: [] };
  const bin = process.env.OVERSEER_AGY_LIVE_BIN, home = process.env.OVERSEER_AGY_LIVE_HOME;
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD || !bin || !home) {
    result.skipped = 'needs the standalone app, OVERSEER_AGY_LIVE_BIN and OVERSEER_AGY_LIVE_HOME'; s.note('SKIP ' + result.skipped);
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const agy = path.join(s.root, 'agy'), recording = path.join(s.evidence, 'live-raw.jsonl');
  // The pass-through: the real agy on its own home, each line both ways written down as it passes.
  fs.writeFileSync(agy, `#!/usr/bin/env node
const fs = require('fs'), { spawn } = require('child_process'), readline = require('readline');
const args = process.argv.slice(2);
if (args.includes('--login')) { console.error('this recording never signs in'); process.exit(2); }
const env = { ...process.env, HOME: ${JSON.stringify(home)}, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
const child = spawn(${JSON.stringify(bin)}, args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
const T0 = Date.now(), note = (dir, line) => { let msg; try { msg = JSON.parse(line); } catch { msg = line; dir = 'raw'; }
  fs.appendFileSync(${JSON.stringify(recording)}, JSON.stringify({ t: (Date.now() - T0) / 1000, dir, msg }) + '\\n'); };
if (args[0] === 'acp') note('note', JSON.stringify('process ' + process.pid));
readline.createInterface({ input: process.stdin }).on('line', l => { if (args[0] === 'acp') note('out', l); child.stdin.write(l + '\\n'); }).on('close', () => child.stdin.end());
readline.createInterface({ input: child.stdout }).on('line', l => { if (args[0] === 'acp') note('in', l); process.stdout.write(l + '\\n'); });
child.on('exit', code => process.exit(code ?? 1));
`, { mode: 0o755 });
  const shots = [];
  const shot = async (label) => { shots.push(label); return s.screenshot(label); }; // numbered by the harness
  try {
    const repo = makeRepo(path.join(s.root, 'shop'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_ANTIGRAVITY_PATH: agy, OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    const cdp = await s.connect();
    await s.waitOnline();

    // ---------- The account: signed in, with the plan agy's session names.
    const av = await s.accountsView(20000);
    const row = () => av.eval(`[...document.querySelectorAll('#accounts .atree-row[data-row^="profile:"]')].map(r => r.textContent).find(t => /Antigravity/.test(t)) || ''`);
    const signedIn = await until(row, t => /Antigravity/.test(t) && !/Not signed in/.test(t), 60000, 500).catch(row);
    check('this Mac\'s Antigravity account shows as signed in', /Antigravity/.test(signedIn) && !/Not signed in/.test(signedIn), signedIn);
    const catalog = s.ctl('antigravity.catalog', { profile_id: 'system-antigravity' });
    check('agy\'s own session lists gemini-4-hydrogen and thought level low', JSON.stringify(catalog).includes('gemini-4-hydrogen') && JSON.stringify(catalog).includes('"low"'), catalog);
    await shot('account-dark');

    const open = async (run, title) => {
      await s.selectAgent(title, { settle: 500 });
      const view = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(run)} && !!document.querySelector('#view-mode')`);
      await view.eval(`document.querySelector('[data-view="chat"]')?.click()`);
      return view;
    };
    const runOf = id => s.ctl('state').runs.find(r => r.id === id);
    const settled = (run, statuses, ms = 240000) => until(() => runOf(run)?.status, v => statuses.includes(v), ms, 500);
    const answer = (run, allow) => { const req = runOf(run).attention; s.ctl('run.permission', { run_id: run, request_id: req.request_id, allow, always: false }); return req; };

    // ---------- Turn 1, Ask first: an edit the owner allows, a command the owner denies.
    const title = 'Antigravity live';
    const created = s.ctl('task.create', { repo, harness: 'antigravity', profile_id: 'system-antigravity', title, permission_mode: 'manual', model: 'gemini-4-hydrogen', effort: 'low',
      prompt: "Create a.txt containing the single word one, using your file editing tool. Then run the shell command: ls. Then stop." });
    const run = created.run.id;
    result.run = { model: runOf(run).model, effort: runOf(run).effort };
    await settled(run, ['waiting_for_user', 'completed', 'failed']);
    const chat = await open(run, title);
    if (runOf(run).status === 'waiting_for_user') {
      await chat.waitFor(`/Allow/.test(document.body.innerText)`, 15000).catch(() => {});
      await shot('ask-edit-dark');
      const first = answer(run, true);
      result.firstAsk = first.tool || first.title || null;
      await settled(run, ['waiting_for_user', 'completed', 'failed']);
    }
    if (runOf(run).status === 'waiting_for_user') {
      await chat.waitFor(`/Allow/.test(document.body.innerText)`, 15000).catch(() => {});
      await shot('ask-command-dark');
      answer(run, false);
      await settled(run, ['completed', 'failed']);
    }
    const first = runOf(run);
    check('turn 1 ran on gemini-4-hydrogen at low and finished', first.status === 'completed' && /hydrogen/.test(JSON.stringify(result.run)), { status: first.status, ...result.run });
    const ws = s.ctl('state').workspaces.find(w => w.id === first.workspace_id);
    result.worktree = ws && ws.path;
    const file = path.join((ws && ws.path) || repo, 'a.txt'), made = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
    check('the allowed edit made a.txt', made === 'one', made);
    await chat.eval(`document.querySelectorAll('.steps-fold').forEach(d => d.open = true)`);
    await shot('turn-1-dark');

    // ---------- Turn 2, with the agent's channel: a plan, Overseer's report tool, an answer from turn 1.
    s.ctl('agent.channel', { run_id: run, briefing: false, channel: true });
    s.ctl('run.follow_up', { run_id: run, prompt: "Write a two-step plan with your planning tool. Then call the overseer server's report tool once with the text: a.txt created. Then say in one line which file you created in this conversation." });
    await until(() => runOf(run).status, v => v !== 'completed', 20000, 300).catch(() => {});
    await settled(run, ['completed', 'failed', 'waiting_for_user']);
    if (runOf(run).status === 'waiting_for_user') { result.unexpectedAsk = runOf(run).attention; await shot('unexpected-ask-dark'); answer(run, false); await settled(run, ['completed', 'failed']); }
    await chat.eval(`document.querySelectorAll('.steps-fold').forEach(d => d.open = true)`);
    const second = await chat.waitFor(`(() => { const t = document.body.innerText; return /a\\.txt/.test(t.slice(-2000)) ? t : null; })()`, 30000).catch(() => chat.eval('document.body.innerText'));
    check('turn 2 answers from turn 1 on the same conversation', runOf(run).status === 'completed' && /a\.txt/.test(second.slice(-2000)), second.slice(-1200));
    const raw = fs.existsSync(recording) ? fs.readFileSync(recording, 'utf8') : '';
    check('agy called Overseer\'s report tool without asking the owner', /mcp_overseer_report/.test(raw) && !result.unexpectedAsk, { called: /mcp_overseer_report/.test(raw) });
    check('the follow-up resumed the same agy session', /"session\/(resume|load)"/.test(raw), null);
    await shot('turn-2-dark');
    await chat.eval(`document.querySelector('[data-view="audit"]')?.click()`);
    await chat.waitFor(`/Permission|Allowed|Denied/i.test(document.body.innerText)`, 10000).catch(() => {});
    await shot('audit-dark');

    // ---------- The same in Overseer Light.
    await s.colorTheme(cdp, 'Overseer Light', `!/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);
    await shot('audit-light');
    await chat.eval(`document.querySelector('[data-view="chat"]')?.click()`);
    await shot('chat-light');
    const av2 = await s.accountsView(20000);
    await av2.eval('0');
    await shot('account-light');
    result.shots = shots;
  } catch (e) { result.error = String(e && e.stack || e); s.note('ERROR', result.error); await s.screenshot('error').catch(() => {}); }
  finally {
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
