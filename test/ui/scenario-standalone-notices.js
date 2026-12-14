// Notices, in the standalone app with the
// Claude fixture (no paid turns). No card says "Notice": they read like the chat's own cards, in the
// Continuity switch card's style.
// 1. An agent the owner started in a worktree: when its Agent view opens the worktree, its chat shows
//    no trust card and no toast speaks of trust (scenario-agent-folder-trust.js
//    runs the same with Workspace Trust on). Its permission keeps Allow / Deny, and beside a
//    Continuity switch card (the same event the daemon sends, given to the chat) the two share one
//    style. Nothing of this agent reaches Overseer's chat (the owner started it).
// 2. An agent Overseer started (its prompt carries the "From Overseer: " mark the daemon writes)
//    asks for permission: the same card bubbles into Overseer's chat with Allow once / Deny,
//    as the one place it is said (the daemon adds no relay of its own); Allow once there answers the
//    agent, and both cards settle.
// 3. An agent Overseer started runs out of usage and no other account can take it: it bubbles too.
// 4. Route picks: each pick the daemon records (its auto_decision event, given to
//    the owner's agent's chat) is one Notice card there, "Sent the browser check to … (low) on …"
//    with route picking's reason, "Started this agent on …" for the agent itself and "Did not send …"
//    when nothing fits; none reaches Overseer's chat. Cropped in Overseer Dark and Overseer Light.
// Dark-theme crops of each card are kept in the evidence folder.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-notices'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  /** A readable crop of one element of a webview (its card, with a margin). */
  const crop = async (frame, selector, label, pad = 12) => {
    const inner = await frame.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, iw: innerWidth, ih: innerHeight }; })()`);
    if (!inner) { s.note('no element to crop: ' + selector); return null; }
    await frame.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const again = await frame.eval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, iw: innerWidth, ih: innerHeight }; })()`);
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - again.iw) < 3 && Math.abs(x.h - again.ih) < 3) || frames[0];
    return s.screenshot(label, { x: Math.max(0, f.x + again.x - pad), y: Math.max(0, f.y + again.y - pad), width: again.w + 2 * pad, height: again.h + 2 * pad });
  };
  /** One crop around two elements of a webview (a card beside another). */
  const cropBoth = async (frame, a, b, label, pad = 12) => {
    await frame.eval(`document.querySelector(${JSON.stringify(b)})?.scrollIntoView({ block: 'center' })`);
    await frame.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const r = await frame.eval(`(() => { const x = document.querySelector(${JSON.stringify(a)}).getBoundingClientRect(), y = document.querySelector(${JSON.stringify(b)}).getBoundingClientRect(); const l = Math.min(x.left, y.left), t = Math.min(x.top, y.top); return { x: l, y: t, w: Math.max(x.right, y.right) - l, h: Math.max(x.bottom, y.bottom) - t, iw: innerWidth, ih: innerHeight }; })()`);
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - r.iw) < 3 && Math.abs(x.h - r.ih) < 3) || frames[0];
    return s.screenshot(label, { x: Math.max(0, f.x + r.x - pad), y: Math.max(0, f.y + r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad });
  };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'overseer');
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    s.launch(repo, env); const cdp = await s.connect();
    const dark = await cdp.evalWorkbench(`document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    if (!dark) await s.colorTheme(cdp, 'Overseer Dark', `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const state = () => s.ctl('state');
    const status = id => state().runs.find(r => r.id === id)?.status;

    // Overseer's own first turn (the fixture), so its chat is a conversation.
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'ctl', harness: 'claude' });
    await until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 60000, 300);

    // ---------- 1. The owner's agent, in a worktree: no trust card; its permission and the switch card's style.
    fs.writeFileSync(modeFile, 'permission');
    const mine = s.ctl('task.create', { repo, harness: 'claude', workspace_mode: 'worktree', prompt: 'Fix the login form', title: 'Fix login' }).run.id;
    await until(() => status(mine), st => st === 'waiting_for_user', 60000, 250);
    await s.selectRun(mine);
    const chat = await s.agentView(mine, { view: 'chat' });
    // The Agent view is ready (selectRun and agentView wait for it) only once its review has opened the worktree's repository.
    const trust = await chat.eval(`({ cards: [...document.querySelectorAll('.notice-card.notice-trust, [data-notice-kind="trust"]')].map(c => c.textContent), editorNamed: /VSCodium|VS Code/.test(document.body.innerText) })`);
    check("the agent's chat shows no trust card and names no editor underneath", trust.cards.length === 0 && !trust.editorNamed, trust);
    const toasts = await cdp.evalWorkbench(`[...document.querySelectorAll('.notifications-toasts .notification-toast, .notification-list-item-message')].map(n => n.textContent).filter(t => /trust/i.test(t))`);
    check('no toast speaks of trust', toasts.length === 0, toasts);
    await chat.waitFor(`!!document.querySelector('.perm-card.pending.notice-card')`, 20000).catch(() => {});
    const perm = await chat.eval(`(() => { const c = document.querySelector('.perm-card.pending.notice-card'); return c && { text: c.textContent, buttons: [...c.querySelectorAll('.perm-actions button')].map(b => b.textContent) }; })()`);
    check('its permission is a Notice card that keeps Allow / Deny', perm && perm.buttons.includes('Allow once') && perm.buttons.includes('Deny') && !/Notice/.test(perm.text), perm);
    // The Continuity switch card beside it: the daemon's account_switch event, given to this chat.
    await chat.eval(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'agentChatData', runId: ${JSON.stringify(mine)}, message: { type: 'events', items: [{ root: ${JSON.stringify(mine)}, event: { seq: 900000001, run_id: ${JSON.stringify(mine)}, kind: 'account_switch', ts_ms: Date.now(), payload: { from: { group: 'Personal', account: 'Claude A' }, to: { group: 'Work', account: 'Claude B', harness: 'claude' }, reason: 'limit', why: 'its account reached its usage limit' } } }] } } }))`);
    await chat.waitFor(`!!document.querySelector('.switch-card')`, 10000).catch(() => {});
    const pair = await chat.eval(`(() => { const p = document.querySelector('.perm-card.pending'), w = document.querySelector('.switch-card'); if (!p || !w) return null; const st = e => { const c = getComputedStyle(e); return [c.borderTopWidth, c.borderRadius, c.paddingTop, c.paddingLeft, c.backgroundColor, c.borderTopColor].join(' '); }; return { perm: st(p), sw: st(w), switchText: w.textContent }; })()`);
    check('the permission card has the Continuity card\'s box (border, radius, padding, background)', pair && pair.perm === pair.sw && pair.switchText === 'ContinuitySwitched this agent toWork · Claude B', pair);
    if (pair) await cropBoth(chat, '.perm-card.pending', '.switch-card', 'permission-and-continuity-cards');

    // ---------- 2. An agent Overseer started asks for permission: it bubbles, with its answers.
    const ours = s.ctl('task.create', { repo, harness: 'claude', prompt: 'From Overseer: Add tests for the parser', title: 'Add tests' }).run.id;
    await until(() => status(ours), st => st === 'waiting_for_user', 60000, 250);
    const bubbles = () => home.eval(`[...document.querySelectorAll('.home-notice .notice-card')].map(c => ({ id: c.dataset.noticeId, kind: c.dataset.noticeKind, resolved: c.dataset.noticeResolved, text: c.textContent, from: c.querySelector('.notice-from')?.textContent, title: c.querySelector('.notice-title')?.textContent, buttons: [...c.querySelectorAll('button')].map(b => b.textContent), visible: c.getClientRects().length > 0 }))`);
    const asked = await until(bubbles, l => l && l.some(n => n.kind === 'permission' && n.from === 'From Add tests'), 30000, 250);
    const card = (asked || []).find(n => n.kind === 'permission' && n.from === 'From Add tests');
    check("its permission bubbles into Overseer's chat as the same card, from its agent, with Allow once / Deny and Open", card && card.visible && card.title === 'Add tests asks to use Write' && ['Allow once', 'Deny', 'Open Add tests'].every(b => card.buttons.includes(b)) && !/Notice/.test(card.text), asked);
    check("the owner's own agent's notices stay in its chat (it was not asked about)", !(asked || []).some(n => n.from === 'From Fix login'), asked);
    const said = s.ctl('overseer.session');
    const relay = (said.messages || []).filter(m => m.card && m.card.kind === 'needs' && [ours, mine].includes(m.card.agent));
    check("the daemon puts up no line or proposal of its own for a waiting permission: the card is the one place", relay.length === 0 && !(said.proposals || []).some(p => p.state === 'open' && (p.actions || []).some(a => a.action === 'permission')), { relay, proposals: said.proposals });
    if (card) await crop(home, `.home-notice[data-notice-id="${card.id}"]`, 'bubbled-permission-in-overseer-chat');
    await home.eval(`document.querySelector('.home-notice[data-notice-id="${card && card.id}"] [data-notice-action="allow"]')?.click()`);
    const answered = await until(() => status(ours), st => st && st !== 'waiting_for_user', 30000, 250);
    check("Allow once in Overseer's chat answers the agent", answered && answered !== 'waiting_for_user', { status: answered });
    const settled = await until(bubbles, l => l && l.some(n => n.id === (card && card.id) && n.resolved === 'allowed'), 20000, 250);
    const after = (settled || []).find(n => n.id === (card && card.id));
    check('the bubbled card settles: only Open stays', after && after.buttons.join() === 'Open Add tests', settled);
    await s.selectRun(ours);
    const theirs = await s.agentView(ours, { view: 'chat' });
    const own = await until(() => theirs.eval(`(() => { const c = document.querySelector('.perm-card'); return c && { resolved: c.dataset.noticeResolved, pending: c.classList.contains('pending') }; })()`), x => x && x.resolved === 'allowed', 20000, 250);
    check("the agent's own card settles too", own && own.resolved === 'allowed' && !own.pending, own);

    // ---------- 3. An agent Overseer started runs out of usage, no other account can take it: it bubbles.
    fs.writeFileSync(modeFile, 'quota');
    const stuck = s.ctl('task.create', { repo, harness: 'claude', prompt: 'From Overseer: Update the parser docs', title: 'Parser docs' }).run.id;
    await until(() => status(stuck), st => /failed|completed|waiting/.test(st || ''), 60000, 250);
    fs.writeFileSync(modeFile, 'echo');
    const out = await until(bubbles, l => l && l.some(n => n.kind === 'out_of_usage' && n.from === 'From Parser docs'), 20000, 250);
    const usage = (out || []).find(n => n.kind === 'out_of_usage' && n.from === 'From Parser docs');
    check('running out of usage with no account available bubbles, once, with Open', usage && usage.title === 'Parser docs reached its usage limit' && usage.text.includes('No other account can take this agent right now') && usage.buttons.includes('Open Parser docs') && !(out || []).some(n => n.from === 'From Parser docs' && n.kind === 'failed'), out);
    if (usage) await crop(home, `.home-notice[data-notice-id="${usage.id}"]`, 'bubbled-out-of-usage-in-overseer-chat');
    // ---------- 4. Route picks: one Notice card each in the agent's chat, never in Overseer's.
    await s.selectRun(mine);
    const picks = await s.agentView(mine, { view: 'chat' });
    const profile = state().runs.find(r => r.id === mine).profile_id;
    const route = (model, effort) => ({ id: `${profile}/${model}/${effort}`, profile_id: profile, provider: 'anthropic', harness: 'claude', model, effort, quota: 'unknown', fit: 'unknown' });
    const haiku = route('haiku', 'low'), sonnet = route('sonnet', 'medium'), opus = route('opus', 'high');
    const pickEvents = [
      { seq: 900000101, kind: 'auto_decision', payload: { decision: { work_unit_id: 'browser-check-1', selected: haiku.id, reason: 'cold_start_consumption_unknown', basis: 'lowest_rate_in_tier', exclusions: [{ route_id: opus.id, reason: 'quota_exhausted' }] },
        selected_route: haiku, requirements: { min_tier: 'light', task_class: 'browser_check' }, selection_input: { work: { min_tier: 'light', task_class: 'browser_check' }, routes: [haiku, sonnet, opus] } } },
      { seq: 900000102, kind: 'auto_decision', payload: { decision: { work_unit_id: 'root', selected: sonnet.id, reason: 'eligible_task_suitable_default', exclusions: [] },
        selected_route: sonnet, selection_input: { work: { min_tier: 'general' }, routes: [sonnet] } } },
      { seq: 900000103, kind: 'auto_decision', payload: { decision: { work_unit_id: 'diagnosis-1', selected: null, reason: 'no_eligible_route', exclusions: [{ route_id: opus.id, reason: 'quota_exhausted' }] },
        requirements: { min_tier: 'frontier', task_class: 'difficult_diagnosis' }, selection_input: { work: { min_tier: 'frontier', task_class: 'difficult_diagnosis' }, routes: [opus] } } },
    ].map(e => ({ root: mine, event: { ...e, run_id: mine, ts_ms: Date.now() } }));
    await picks.eval(`window.dispatchEvent(new MessageEvent('message', { data: { type: 'agentChatData', runId: ${JSON.stringify(mine)}, message: { type: 'events', items: ${JSON.stringify(pickEvents)} } } }))`);
    await picks.waitFor(`document.querySelectorAll('.notice-card.notice-routed').length >= 3`, 10000).catch(() => {});
    const drawnPicks = await picks.eval(`[...document.querySelectorAll('.notice-card.notice-routed')].map(c => ({ id: c.dataset.noticeId, title: c.querySelector('.notice-title')?.textContent, line: c.querySelector('.notice-line')?.textContent, detail: c.querySelector('.auto-decision-detail')?.textContent || '', buttons: c.querySelectorAll('button').length, text: c.textContent }))`);
    const byId = id => drawnPicks.find(c => c.id === `routed:${mine}:${id}`) || {};
    const sentCard = byId(900000101), rootCard = byId(900000102), noneCard = byId(900000103);
    check("a subtask's pick: Sent the browser check to haiku (low) on its account, a bounded check, the cheapest fit", /^Sent the browser check to haiku \(low\)( on .+)?$/.test(sentCard.title || '') && sentCard.line === 'a bounded check, the cheapest fit; how much it will use is not known yet' && /Allowance: unknown/.test(sentCard.detail) && sentCard.buttons === 0, sentCard);
    check("the agent's own task: Started this agent on sonnet (medium), with route picking's reason", /^Started this agent on sonnet \(medium\)/.test(rootCard.title || '') && rootCard.line === 'the recommended default for this kind of work, with allowance left', rootCard);
    check('nothing fits: Did not send the diagnosis, and why', noneCard.title === 'Did not send the diagnosis' && noneCard.line === 'no signed-in account fits', noneCard);
    check('no route-pick card says "Notice" or calls route picking Auto', drawnPicks.length === 3 && !drawnPicks.some(c => /Notice|Auto chose/.test(c.text)), drawnPicks);
    const homePicks = await home.eval(`[...document.querySelectorAll('.home-notice .notice-card')].filter(c => c.dataset.noticeKind === 'routed').length`);
    check("no pick reaches Overseer's chat", homePicks === 0, homePicks);
    for (const [seq, name] of [[900000101, 'route-pick-sent'], [900000102, 'route-pick-task'], [900000103, 'route-pick-none']]) await crop(picks, `.notice-card[data-notice-id="routed:${mine}:${seq}"]`, `${name}-dark`);
    await cropBoth(picks, `.notice-card[data-notice-id="routed:${mine}:900000101"]`, `.notice-card[data-notice-id="routed:${mine}:900000103"]`, 'route-picks-dark');
    await s.colorTheme(cdp, 'Overseer Light', `/overseer-light|vs\\b(?!-dark)/.test(document.querySelector('.monaco-workbench').className)`);
    await picks.waitFor(`!document.body.classList.contains('vscode-dark')`, 10000).catch(() => {});
    for (const [seq, name] of [[900000101, 'route-pick-sent'], [900000102, 'route-pick-task'], [900000103, 'route-pick-none']]) await crop(picks, `.notice-card[data-notice-id="routed:${mine}:${seq}"]`, `${name}-light`);
    await cropBoth(picks, `.notice-card[data-notice-id="routed:${mine}:900000101"]`, `.notice-card[data-notice-id="routed:${mine}:900000103"]`, 'route-picks-light');
    await s.colorTheme(cdp, 'Overseer Dark', `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`).catch(() => {});

    await s.screenshot('window');
    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { for (const r of s.ctl('run.active', {}, { wait: false })) s.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {}
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
