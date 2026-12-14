// Packaged-UI scenario for B5 of the standalone audit (fixtures only, no paid turn): a usage limit
// in the agent's own chat is ONE card that says when the limit resets and acts in place.
//   An agent hits its account's limit (the Claude fixture's `ratelimit-reset` mode: "You've hit
//   your limit · resets <clock>", as Claude Code words it). Its chat shows one card (not "Rate
//   limited" plus an identical "Error") with the reset time and Retry when it resets, Continue on
//   Work and Show the exact error. The exact error opens in place with the harness's words; Retry
//   when it resets is scheduled in the daemon and can be cancelled; Continue on Work goes on in the
//   same worktree on the second account, and Overseer's open proposal for the same thing closes as
//   already done. Screenshots of the card, the exact error and the scheduled retry.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const RAW = /\[rate_limit\]|\brate_limit\b|\b429\b|API Error/;
const CHAT = '#agent-chat-view #conv';

(async () => {
  const s = new Session('rate-limit-card');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    s.launch(repo, {
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE',
    });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => (await until(() => run(id), r => re.test(r?.status || ''), ms, 250))?.status;
    const proposalFor = agent => (s.ctl('overseer.session').proposals || []).find(p => (p.actions || []).some(a => a.agent === agent && ['continue', 'retry'].includes(a.action)));

    // A second signed-in account, and Overseer's first turn, so a limit comes back to it (AC-239).
    const work = s.ctl('profile.create', { name: 'Work', harness: 'claude' }).id;
    // Continuity off: Overseer does not move the agent to Work by itself at the limit, so the card offers it.
    s.ctl('settings.set', { values: { enabled: false } });
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'ctl', harness: 'claude' });
    await until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 60000, 300);

    // ---------- The agent hits its usage limit.
    fs.writeFileSync(modeFile, 'ratelimit-reset');
    const limited = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Fix the flaky login test', prompt: 'Fix the flaky login test' }).run.id;
    const status = await waitStatus(limited, /failed|completed/);
    check('the agent hit its usage limit and failed', status === 'failed', { status });
    const proposal = await until(() => proposalFor(limited), p => p && p.state === 'open', 60000, 300);
    check("Overseer offers to continue it on Work (its proposal is open)", !!proposal && proposal.actions.some(a => a.action === 'continue' && a.profile === work), proposal && proposal.actions);

    // ---------- Its chat: one card with the reset and the actions in place.
    fs.writeFileSync(modeFile, 'echo');
    await cdp.command('Overseer: Switch Agent…'); await cdp.waitQuickTitle('Switch to agent'); await cdp.type('Fix the flaky login test'); await delay(400); await cdp.key('Enter'); await delay(1500);
    const chat = await s.agentView(limited, { view: 'chat', ms: 30000 });
    await chat.waitFor(`!!document.querySelector('${CHAT} .error-block')`, 20000);
    await chat.waitFor(`[...document.querySelectorAll('${CHAT} .error-block button')].some(b => /Continue on/.test(b.textContent))`, 20000).catch(() => {});
    await delay(500);
    const read = () => chat.eval(`(() => { const cards = [...document.querySelectorAll('${CHAT} .error-block')]; return {
      cards: cards.map(c => ({ head: c.querySelector('.error-head')?.textContent.trim(), text: c.querySelector('.text')?.textContent.trim(), reset: c.querySelector('.limit-reset')?.textContent.trim() || '',
        buttons: [...c.querySelectorAll('button')].map(b => b.textContent.trim() || b.getAttribute('aria-label') || ''), scheduled: c.querySelector('.limit-scheduled')?.textContent.trim() || '', exact: c.querySelector('.limit-exact')?.textContent || null })),
      text: document.getElementById('agent-chat-view').innerText,
      attrs: [...document.getElementById('agent-chat-view').querySelectorAll('[title], [aria-label]')].map(e => (e.getAttribute('title') || '') + ' ' + (e.getAttribute('aria-label') || '')).join('\\n') }; })()`);
    const click = label => chat.eval(`(() => { const b = [...document.querySelectorAll('${CHAT} .error-block button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
    let shown = await read();
    const card = shown.cards[0] || {};
    await s.screenshot('limit-card');
    check('the chat shows ONE card for the limit, not "Rate limited" and "Error"', shown.cards.length === 1, shown.cards.map(c => c.head));
    // The fixture picks the reset when the agent starts; if the clock passes a whole hour before the
    // card is read, the same reset is a minute short of two hours away.
    check('the card says when the limit resets (the next whole hour, two to three hours away)', /^Resets at .*\d.*\(in (2h \d+m|1h 5\dm)\)$/.test(card.reset || ''), card.reset);
    check('the card offers Retry when it resets, Continue on Work (its chevron lists the other accounts) and Show the exact error', JSON.stringify(card.buttons) === JSON.stringify(['Retry when it resets', 'Continue on Work', 'Continue on another account', 'Show the exact error']), card.buttons);
    check("the harness's exact words stay folded until asked (no raw class or code in the chat)", !RAW.test(shown.text) && !RAW.test(shown.attrs) && card.exact === null, { raw: (shown.text.match(RAW) || shown.attrs.match(RAW) || [])[0] });

    // ---------- Show the exact error: in place, the harness's own words.
    await click('Show the exact error'); await delay(400);
    shown = await read();
    const words = (s.ctl('run.raw_output', { run_id: limited, max_bytes: 1024 * 1024 }).lines || []).map(l => String(l.d || '')).join('\n').match(/You've hit your limit · resets \d{1,2}(?:am|pm)/);
    await s.screenshot('limit-card-exact-error');
    check("Show the exact error opens the harness's words in place", !!words && shown.cards[0]?.exact === words[0] && shown.cards[0].buttons.includes('Hide the exact error'), { exact: shown.cards[0]?.exact, harness: words && words[0] });

    // ---------- Retry when it resets: scheduled in the daemon, said on the card, and cancelled.
    await click('Retry when it resets');
    await chat.waitFor(`!!document.querySelector('${CHAT} .limit-scheduled')`, 15000).catch(() => {});
    shown = await read();
    const events = () => s.ctl('events.list', { run_id: limited, after: 0, limit: 2000 }).events || [];
    const scheduled = events().find(e => e.kind === 'limit_retry' && e.payload.state === 'scheduled');
    await s.screenshot('limit-card-retry-scheduled');
    check('Retry when it resets is scheduled for the reset and shown with a Cancel', !!scheduled && /^Retries at /.test(shown.cards[0]?.scheduled) && shown.cards[0].buttons.includes('Cancel retry'), { scheduled: scheduled && scheduled.payload, card: shown.cards[0] });
    await click('Cancel retry');
    await chat.waitFor(`!document.querySelector('${CHAT} .limit-scheduled')`, 15000).catch(() => {});
    shown = await read();
    check('Cancel retry drops it, and the card offers the retry again', events().some(e => e.kind === 'limit_retry' && e.payload.state === 'cancelled') && shown.cards[0]?.buttons.includes('Retry when it resets'), shown.cards[0]?.buttons);
    check("a retry is not what Overseer's proposal offers, so it stays open", proposalFor(limited)?.state === 'open', proposalFor(limited)?.state);

    // ---------- Continue on Work: the same task and worktree; Overseer's proposal closes.
    const seen = Math.max(0, ...events().map(e => e.seq));
    await click('Continue on Work');
    const next = await until(() => s.ctl('state').runs.find(r => r.profile_id === work && r.task_id === run(limited).task_id), Boolean, 30000, 250);
    // The same run was 'failed' (limited) before the click: read the status it ends with after it.
    const ended = () => events().find(e => e.seq > seen && e.kind === 'status' && /^(completed|failed)$/.test(e.payload?.status || ''));
    const nextStatus = next ? (await until(ended, Boolean, 30000, 250))?.payload.status ?? null : null;
    const before = run(limited);
    // A switch keeps the agent's thread: the same run goes on, on Work (run-actions.js).
    check('Continue on Work goes on on the second account, in the same agent and worktree', !!next && next.id === limited && next.workspace_id === before.workspace_id && nextStatus === 'completed',
      { same_run: next?.id === limited, next: next && { profile: next.profile_id, status: nextStatus, same_worktree: next.workspace_id === before.workspace_id } });
    // Answered proposals leave the open list: the daemon's proposal_answered event says how it closed.
    const answered = () => { const o = s.ctl('overseer.session'); return (s.ctl('events.list', { run_id: o.run_id, after: 0, limit: 5000 }).events || []).find(e => e.kind === 'proposal_answered' && e.payload.id === proposal.id); };
    const closed = (await until(answered, Boolean, 15000, 250))?.payload;
    check("Overseer's proposal for the same thing closes as already done", closed?.state === 'stale' && /^Already done by you: Fix the flaky login test was continued/.test(closed.result || '') && !proposalFor(limited), closed);
    await delay(800);
    await s.screenshot('continued-on-work');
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
