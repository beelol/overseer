// B1 (standalone audit): the first launch with the SHIPPED profile, not the harness defaults (which
// hide VS Code's secondary side bar and turn its AI chat off for every other scenario). At 1440×900
// with an agent at a permission prompt: no empty "Chat" secondary side bar takes the window, and
// the agent's chat in its Agent view keeps a readable agent title, permission bar and merge bar. Then the
// shared part: with the secondary side bar opened on purpose (a narrow column, as plain VS Code
// users can have), the same controls stay readable instead of collapsing to letters.
// Runs in VS Code and, with OVERSEER_STANDALONE_TEST_BUILD, in the standalone app, whose own
// generated profile/User/settings.json is used. Fixture Claude only; no paid turns.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, git, repoRoot } = require('./harness');
const shell = require('../../standalone/shell');

(async () => {
  const s = new Session('first-launch-width'), result = { checks: [], measured: {} };
  // OVERSEER_UI_RECORD_ALL=1 records every check without stopping at the first failure (to capture
  // "before" evidence on an older build); the scenario still fails.
  const recordAll = process.env.OVERSEER_UI_RECORD_ALL === '1';
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok && !recordAll) throw Error(name); };
  try {
    const repo = makeRepo(path.join(s.root, 'my-app'), { dirty: false });
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src/server.js'), "const http = require('http');\nhttp.createServer((req, res) => res.end('ok')).listen(3000);\n");
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'add server');
    // The shipped first-launch profile: the standalone build's own generated file, or (VS Code) the
    // same defaults the build writes. Only test-window safety is added on top.
    const build = process.env.OVERSEER_STANDALONE_TEST_BUILD;
    const shipped = build ? JSON.parse(fs.readFileSync(path.join(shell.manifest(build).profile, 'User/settings.json'), 'utf8')) : { ...shell.PROFILE_DEFAULTS };
    result.shippedProfile = { source: build ? 'standalone build profile' : 'standalone/shell.js PROFILE_DEFAULTS', secondarySideBar: shipped['workbench.secondarySideBar.defaultVisibility'] ?? null, aiFeaturesOff: shipped['chat.disableAIFeatures'] ?? null };
    fs.mkdirSync(path.join(s.profile, 'User'), { recursive: true });
    fs.writeFileSync(path.join(s.profile, 'User/settings.json'), JSON.stringify({ ...shipped, 'window.dialogStyle': 'custom', 'git.autofetch': false,
      'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'telemetry.telemetryLevel': 'off' }, null, 2));
    const modeFile = path.join(s.root, 'claude-mode'); fs.writeFileSync(modeFile, 'showcase-permission');
    const system = path.join(s.root, 'synthetic-system-home'); fs.mkdirSync(path.join(system, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(system, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@fixture.example', plan: 'max' }));
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/fixture-disabled',
      OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-disabled', OVERSEER_TEST_SYSTEM_HOME: system, CLAUDE_FIXTURE_MODE_FILE: modeFile,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off' });
    const cdp = await s.connect(); await s.waitOnline(120000);
    // The audit's window: 1440×900 content.
    if (s.quiet?.main) await s.quiet.main(`(() => { const w = require('electron').BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.getURL().includes('workbench')); const b = w.getContentBounds(); w.setContentBounds({ x: b.x, y: b.y, width: 1440, height: 900 }); return w.getContentBounds(); })()`);
    await cdp.waitFor(`Math.abs(innerWidth - 1440) <= 2 && Math.abs(innerHeight - 900) <= 2`, 15000, '1440×900 window');
    const aux = () => cdp.evalWorkbench(`(() => { const e = document.querySelector('.part.auxiliarybar'); if (!e) return { visible: false, width: 0 }; const r = e.getBoundingClientRect(), c = getComputedStyle(e);
      return { visible: r.width > 1 && r.height > 1 && c.display !== 'none' && c.visibility !== 'hidden' && !e.classList.contains('hidden'), width: Math.round(r.width) }; })()`);
    check('the shipped profile turns VS Code\'s Chat secondary side bar and AI chat off', shipped['workbench.secondarySideBar.defaultVisibility'] === 'hidden' && shipped['chat.disableAIFeatures'] === true, result.shippedProfile);
    result.measured.firstLaunchAux = await aux();
    check('first launch shows no secondary side bar', !result.measured.firstLaunchAux.visible, result.measured.firstLaunchAux);

    // An agent at a permission prompt, started from Overseer chat's composer.
    if (!(await cdp.webview(`document.body.dataset.ready === '1' && !!document.querySelector('.view-chat')`, 3000).catch(() => null))) await cdp.command('Overseer: Open Overseer View');
    let primary = await s.editorView();
    const title = 'Add a /health route to src/server.js that returns 200 ok';
    await primary.eval(`window.overseerApi.postMessage({ type: 'start', form: { repo: ${JSON.stringify(repo)}, harness: 'claude', account: 'system-claude', prompt: ${JSON.stringify(title)}, mode: 'worktree' } })`);
    const runId = await until(() => s.ctl('state').runs.find(r => r.title === title || s.ctl('state').tasks.some(t => t.id === r.task_id && t.title === title))?.id, Boolean, 30000, 200);
    const waiting = await until(() => s.ctl('state').runs.find(r => r.id === runId), r => r?.status === 'waiting_for_user' && r.attention, 30000, 200);
    check('the fixture agent waits for a permission', !!waiting?.attention, waiting && { status: waiting.status });
    // The agent started from the composer opens in the Agent view: its chat is measured there.
    primary = await s.agentView(runId, { view: 'chat' });
    await primary.waitFor(`!document.querySelector('#agent-chat-view #perm').hidden`, 30000);
    const column = () => cdp.evalWorkbench(`(() => { const f = [...document.querySelectorAll('iframe.webview')].map(f => f.getBoundingClientRect()).filter(r => r.width > 1 && r.height > 1); return f.map(r => Math.round(r.width)); })()`);
    // What the owner reads: the title's width and lines, and every bar's label in full.
    const readable = () => primary.eval(`(() => {
      const box = e => e ? e.getBoundingClientRect() : null, whole = b => b.scrollWidth <= b.clientWidth + 1;
      const title = document.querySelector('#agent-chat-view #title'), tr = box(title), lh = parseFloat(getComputedStyle(title).lineHeight) || 20;
      const bar = sel => { const e = document.querySelector('#agent-chat-view ' + sel); if (!e || e.hidden) return null; const r = box(e), text = e.querySelector('.needs-text, .land-text');
        return { width: Math.round(r.width), text: text ? Math.round(box(text).width) : null, words: text ? text.textContent : null, textWhole: text ? (text.classList.contains('land-text') ? whole(text) : true) : true, buttons: [...e.querySelectorAll('button')].map(b => { const br = box(b); return { label: b.textContent.trim(), whole: whole(b) && [...b.querySelectorAll('span')].every(whole), inside: br.left >= r.left - 1 && br.right <= r.right + 1, width: Math.round(br.width) }; }) }; };
      return { viewport: innerWidth, title: { width: Math.round(tr.width), lines: Math.round(tr.height / lh), text: title.textContent }, perm: bar('#perm'), land: bar('.land-bar') };
    })()`);
    const ok = (m, which) => {
      const b = m[which];
      return !!b && (b.text === null || b.text >= 80) && b.textWhole && b.buttons.length > 0 && b.buttons.every(x => x.whole && x.inside && x.width >= 24);
    };
    const titleOk = m => m.title.width >= 100 && m.title.lines <= 2;
    result.measured.wide = { columns: await column(), ...(await readable()) };
    // The audit measured 286 px with the empty 300 px Chat bar; without it the column gets its share back.
    check('at 1440×900 the agent\'s chat is wider than the audit\'s squeezed 286 px', result.measured.wide.viewport >= 350, result.measured.wide);
    check('the agent title stays readable', titleOk(result.measured.wide), result.measured.wide.title);
    check('the permission bar keeps its question and whole button labels', ok(result.measured.wide, 'perm'), result.measured.wide.perm);
    // The side bar agrees with the chat: the agent at a permission is "needs you", not "working".
    // Its Needs you section follows the daemon's state within one refresh (the state request after 120 ms,
    // then the tree's 200 ms window), so it is read with a bound, not the instant the chat shows.
    // (The counts line above it was removed by the owner, AC-255.)
    const needsYou = rows => { const all = rows || [], i = all.findIndex(r => r.level === 1 && r.label === 'Needs you'); if (i < 0) return null; const out = []; for (const r of all.slice(i + 1)) { if (r.level === 1) break; if (r.level === 2) out.push({ label: r.label, why: r.description }); } return out; };
    const t0 = Date.now();
    const rows = await until(() => s.agentRows(), r => needsYou(r)?.length === 1 && needsYou(r)[0].why === 'Approve', 5000, 100).catch(() => null) || await s.agentRows();
    result.measured.sideBarNeedsYou = { items: needsYou(rows), ms: Date.now() - t0 };
    check('the side bar lists the agent at a permission under Needs you (Approve)', needsYou(rows)?.length === 1 && needsYou(rows)[0].why === 'Approve', result.measured.sideBarNeedsYou);
    // The chat's "Latest" jump never covers the permission bar's buttons: it sits above the bar.
    await primary.eval(`(() => { const s = document.querySelector('#agent-chat-view #scroll'); s.scrollTop = 0; s.dispatchEvent(new Event('scroll')); })()`);
    await primary.waitFor(`!document.querySelector('#agent-chat-view #jump').hidden`, 5000).catch(() => {});
    result.measured.jump = await primary.eval(`(() => { const j = document.querySelector('#agent-chat-view #jump'), p = document.querySelector('#agent-chat-view #perm'); const a = j.getBoundingClientRect(), b = p.getBoundingClientRect();
      const over = x => !(x.right <= a.left || x.left >= a.right || x.bottom <= a.top || x.top >= a.bottom);
      return { shown: !j.hidden && a.height > 0, jumpBottom: Math.round(a.bottom), permTop: Math.round(b.top), coversButtons: [...p.querySelectorAll('button')].filter(x => over(x.getBoundingClientRect())).map(x => x.textContent.trim()) }; })()`);
    check('the "Latest" jump sits above the permission bar and covers none of its buttons', result.measured.jump.shown && result.measured.jump.jumpBottom <= result.measured.jump.permTop && !result.measured.jump.coversButtons.length, result.measured.jump);
    await s.screenshot('first-launch-permission');
    await primary.eval(`document.querySelector('#agent-chat-view #jump').click()`);

    // Shared robustness: a narrow column, as in the audit. The standalone app has no secondary side
    // bar to open (STANDALONE-AC-03), so a narrower window squeezes Overseer chat's fixed slot instead.
    const resizeWebview = require('./resize-webview');
    await resizeWebview(cdp, primary, 300);
    result.measured.narrow = { aux: await aux(), ...(await readable()) };
    check('a narrow window squeezes the agent\'s chat as in the audit (no secondary side bar)', !result.measured.narrow.aux.visible && result.measured.narrow.viewport <= 320, { aux: result.measured.narrow.aux, viewport: result.measured.narrow.viewport });
    check('narrow: the agent title wraps to readable lines, never single letters', titleOk(result.measured.narrow), result.measured.narrow.title);
    check('narrow: the permission bar keeps its question and whole button labels', ok(result.measured.narrow, 'perm'), result.measured.narrow.perm);
    await s.screenshot('narrow-permission');

    // Allow; when the agent finishes, the merge bar keeps "Merge into main" and "Publish…" whole.
    await primary.eval(`document.querySelector('#agent-chat-view #perm button[data-permission="allow"]').click()`);
    const done = await until(() => s.ctl('state').runs.find(r => r.id === runId)?.status, st => ['completed', 'failed'].includes(st), 60000, 300);
    check('the agent finishes after Allow', done === 'completed', done);
    await primary.waitFor(`!document.querySelector('#agent-chat-view .land-bar').hidden && !!document.querySelector('#agent-chat-view #merge-now')`, 30000);
    result.measured.narrowLand = await readable();
    check('narrow: the merge bar keeps its file count and whole button labels', ok(result.measured.narrowLand, 'land'), result.measured.narrowLand.land);
    await s.screenshot('narrow-merge-bar');
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);
    await primary.waitFor(`innerWidth >= 350`, 10000).catch(() => {});
    result.measured.wideLand = await readable();
    check('wide: the merge bar keeps its file count and whole button labels', ok(result.measured.wideLand, 'land'), result.measured.wideLand.land);
    await s.screenshot('wide-merge-bar');
    result.ok = result.checks.every(c => c.ok);
    if (!result.ok) { result.failure = result.checks.filter(c => !c.ok).map(c => c.name).join('; '); process.exitCode = 1; }
  } catch (error) {
    result.failure = error.message; s.note('FAIL ' + error.stack);
    try { await s.screenshot('failure'); } catch {}
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    try { await s.quit(); } catch {}
    try { s.stopDaemon(); } catch {}
    s.writeLog?.();
  }
  console.log(result.ok ? `first-launch-width: ${result.checks.length} checks PASS` : `first-launch-width FAIL: ${result.failure}`);
  // test-all reads this line (scripts/test-all okText), as every other scenario prints it.
  console.log(result.ok ? 'SCENARIO PASSED' : 'SCENARIO FAILED', s.root);
})();
