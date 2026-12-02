// EXCLUSIVE: its second window of the same standalone app has no host probe of its own, so its commands go through the real command palette.
// Packaged-UI scenario for AC-98 (the deferred gap): the persistent Continuity control is
// daemon-backed and holds across two separate VS Code windows and a reload, stays beside the
// Overseer/direct-agent selector in order across target modes with Overseer's mark, and — with
// Continuity turned off from the control — an offline fixture waits instead of transitioning.
//
// Everything outside VS Code and the daemon is SYNTHETIC: the network and the machine's memory are
// files, Ollama is fixtures/fake-harness/ollama-fixture.js (no model runs), Codex/Claude Code are
// fixtures/fake-harness/continuity-harness.js (they fail on command). No account, no tokens, no
// real network: offline is forced through OVERSEER_TEST_NET, never a Wi-Fi toggle (AC-205).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const net = require('net');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const writeWhole = (file, text) => { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); };
const ONLINE = { system: 'connected', baseline: { by_name: true, by_ip: true }, providers: { openai: true, anthropic: true } };
const OFFLINE = { system: 'none' };
const G = 2 ** 30;

(async () => {
  // One owned fixture daemon, two windows: two isolated profiles in VS Code; in the standalone app
  // (one private daemon per profile) a second window of the same profile, in the same theme.
  const a = new Session('continuity-persist'), b = a.secondWindow('continuity-persist-second');
  const bTheme = b.secondWindow ? 'Overseer Dark, second window of the same profile' : 'Overseer Light';
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); a.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const netFile = path.join(a.root, 'net.json'), memFile = path.join(a.root, 'memory.json'), control = path.join(a.root, 'harness.json');
  writeWhole(netFile, JSON.stringify(ONLINE));
  writeWhole(memFile, JSON.stringify({ total: 128 * G, available: 115 * G, pressure: 'normal' }));
  writeWhole(control, JSON.stringify({ codex: 'network', claude: 'network' }));
  const sys = path.join(a.root, 'system-home'); fs.mkdirSync(path.join(sys, '.codex'), { recursive: true });
  const port = await freePort();
  const ollama = cp.spawn(fx('ollama-fixture.js'), ['serve'], { env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_FIXTURE_MODELS: path.join(repoRoot, 'fixtures/continuity/ui-models.json') }, stdio: 'ignore' });

  const env = {
    OVERSEER_CODEX_PATH: fx('continuity-harness.js'), OVERSEER_CLAUDE_PATH: fx('continuity-harness.js'), OVERSEER_OPENCODE_PATH: fx('opencode-serve-fixture.js'),
    OVERSEER_OLLAMA_URL: `http://127.0.0.1:${port}`, OVERSEER_OLLAMA_CANDIDATES: fx('ollama-fixture.js'), OVERSEER_TEST_NET: netFile, OVERSEER_TEST_MEMORY: memFile, OVERSEER_TEST_SYSTEM_HOME: sys,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CONTINUITY_FIXTURE', CONTINUITY_FIXTURE: control, OVERSEER_TEST_CONTINUITY_TICK_MS: '400', OVERSEER_TEST_PROBE_MS: '400', OVERSEER_TEST_PROBE_IDLE_MS: '400',
    OVERSEER_TEST_RETRY_BASE_MS: '3000', OVERSEER_TEST_RETRY_CAP_MS: '12000', OVERSEER_TEST_STALL_MS: '60000',
  };

  const DIALOG = `[role="dialog"][aria-label="Continuity settings"]`;
  const settingsFile = s => path.join(s.profile, 'User/settings.json');
  const writeSetting = (s, k, v) => { const cur = JSON.parse(fs.readFileSync(settingsFile(s), 'utf8')); if (v === undefined) delete cur[k]; else cur[k] = v; fs.writeFileSync(settingsFile(s), JSON.stringify(cur, null, 2)); };

  // Connect a window and hand back its composer-home webview frame.
  const connect = async s => {
    const cdp = await s.connect(); s.cdp = cdp;
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Open Overseer View');
    return s.editorView(`!!document.querySelector('#task') && !!document.querySelector('.cont-notice[data-continuity="notice"]')`);
  };
  // The persistent control beside the selector: its title, the Loops mark, and that it sits right
  // after the Overseer/direct-agent selector (#target) in the choices row, which also carries the
  // Overseer mark in Overseer mode.
  const controlShape = view => view.eval(`(() => {
    const target = document.querySelector('.composer-choices #target');
    const notice = document.querySelector('.composer-choices .cont-notice[data-continuity="notice"]');
    if (!target || !notice) return { present: false };
    return {
      present: true,
      title: notice.querySelector('.cont-title')?.textContent || '',
      loopsMark: !!notice.querySelector('.cont-mark'),
      beside: target.nextElementSibling === notice,
      targetMode: target.dataset.target,
      overseerMark: !!target.querySelector('.overseer-mark'),
    };
  })()`);
  const switchState = (view, setting) => view.eval(`document.querySelector('.cont-switch[data-setting="${setting}"] .state')?.textContent || null`);
  const openPopover = async view => {
    await view.eval(`document.querySelectorAll('[popover]:popover-open').forEach(e => e.hidePopover())`);
    await view.eval(`document.querySelector('.cont-notice[data-continuity="notice"] .cont-head').click()`);
    await view.waitFor(`document.querySelector(${JSON.stringify(DIALOG)})?.matches(':popover-open')`, 8000);
  };
  const clickInPopover = (view, selector) => view.eval(`(() => { const d = document.querySelector(${JSON.stringify(DIALOG)}); const e = d && d.querySelector(${JSON.stringify(selector)}); if (!e) throw new Error('control not found: ' + ${JSON.stringify(selector)}); e.click(); })()`);
  const daemon = () => a.ctl('settings.get').settings;
  const waitDaemon = async (key, value, ms = 20000) => until(() => daemon()[key], v => JSON.stringify(v) === JSON.stringify(value), ms, 250);

  try {
    const repo = makeRepo(path.join(a.root, 'persist-repo'), { dirty: false });
    for (const [s, theme] of [[a, 'Overseer Dark'], [b, 'Overseer Light']]) {
      s.settings({ 'workbench.colorTheme': theme, 'overseer.layout.mode': 'composer', 'overseer.home.sendTo': 'overseer' });
      s.install(process.env.CONTINUITY_VSIX || latestVsix());
    }

    // ---- Window A (Overseer Dark): the control is present, daemon-backed defaults ----
    a.launch(repo, env);
    let viewA = await connect(a);
    const defaults = daemon();
    check('the daemon starts with Continuity on and downloads/install off', defaults.enabled === true && defaults.allowModelDownloads === false && defaults.allowOllamaInstall === false, { enabled: defaults.enabled, downloads: defaults.allowModelDownloads, install: defaults.allowOllamaInstall });
    // The target chip paints its Overseer mark once composer data lands, just after the notice.
    let shapeA = await until(() => controlShape(viewA), s => s.present && s.overseerMark, 15000, 200);
    check('the persistent control shows beside the Overseer selector, in order, with the Loops mark and the Overseer mark (Overseer Dark)', shapeA.present && shapeA.title === 'Continuity is on' && shapeA.loopsMark && shapeA.beside && shapeA.targetMode === 'overseer' && shapeA.overseerMark, shapeA);
    await a.screenshot('a-overseer-dark');

    // ---- The download/install switches update the daemon ----
    await openPopover(viewA);
    await clickInPopover(viewA, '[data-continuity="allow:allowModelDownloads"]');
    check('the Download-local-models switch updates the daemon setting', (await waitDaemon('allowModelDownloads', true)) === true, daemon().allowModelDownloads);
    await clickInPopover(viewA, '[data-continuity="allow:allowOllamaInstall"]');
    check('the Install-and-start-Ollama switch updates the daemon setting', (await waitDaemon('allowOllamaInstall', true)) === true, daemon().allowOllamaInstall);
    await a.screenshot('a-popover-dark');
    await viewA.eval(`document.querySelectorAll('[popover]:popover-open').forEach(e => e.hidePopover())`);

    // ---- Window B (Overseer Light) on the SAME daemon reflects the daemon-backed state ----
    b.launch(repo, env);
    let viewB = await connect(b);
    const shapeB = await until(() => controlShape(viewB), s => s.present && s.overseerMark, 15000, 200);
    check(`the control is present beside the selector in the second window with the Loops and Overseer marks (${bTheme})`, shapeB.present && shapeB.title === 'Continuity is on' && shapeB.loopsMark && shapeB.beside && shapeB.overseerMark, shapeB);
    const bDownloads = await until(() => switchState(viewB, 'allowModelDownloads'), v => v === 'allowed', 15000, 200);
    const bInstall = await until(() => switchState(viewB, 'allowOllamaInstall'), v => v === 'allowed', 15000, 200);
    check('the second window reflects the daemon-backed switch state set in the first (two windows, one daemon)', bDownloads === 'allowed' && bInstall === 'allowed', { bDownloads, bInstall });
    await b.screenshot('b-overseer-light');

    // ---- Toggle in B, then RELOAD A: A reflects it (daemon-backed across a reload and the other window) ----
    await openPopover(viewB);
    await clickInPopover(viewB, '[data-continuity="allow:allowModelDownloads"]');
    check('turning the switch off in the second window updates the daemon', (await waitDaemon('allowModelDownloads', false)) === false, daemon().allowModelDownloads);
    await a.reload(); // acknowledge the new workbench document before reconnecting its composer
    viewA = await connect(a);
    const aReload = await until(() => switchState(viewA, 'allowModelDownloads'), v => v === 'off', 15000, 200);
    check('after a reload the control reflects the setting changed in the other window (daemon-backed, not local)', aReload === 'off', { aReload });
    shapeA = await controlShape(viewA);
    check('the control remains beside the selector after the reload', shapeA.present && shapeA.beside && shapeA.loopsMark, shapeA);
    await a.screenshot('a-after-reload-dark');

    // ---- Mode switching preserves the selector order and the control stays beside it ----
    writeSetting(a, 'overseer.home.sendTo', 'agent');
    await a.reload(); // acknowledge the new workbench document before reconnecting its composer
    viewA = await connect(a);
    const agentMode = await until(() => controlShape(viewA), s => s.present && s.targetMode === 'agent', 15000, 200);
    check('switching to direct-agent mode keeps the selector first and the Continuity control beside it, in order', agentMode.present && agentMode.targetMode === 'agent' && agentMode.beside && agentMode.loopsMark && !agentMode.overseerMark, agentMode);
    await a.screenshot('a-agent-mode-dark');

    // ---- Continuity OFF from the control (disabled state): the control remains; an offline fixture waits ----
    await openPopover(viewB);
    await clickInPopover(viewB, '[data-continuity="toggle"]');
    check('turning Continuity off from the control updates the daemon', (await waitDaemon('enabled', false)) === false, daemon().enabled);
    const offShape = await until(() => controlShape(viewB), s => s.present && s.title === 'Continuity is off', 15000, 200);
    check('the control remains and reads "Continuity is off" in the disabled state', offShape.present && offShape.title === 'Continuity is off' && offShape.beside, offShape);
    await b.screenshot('b-continuity-off-light');

    writeWhole(netFile, JSON.stringify(OFFLINE));
    let conn; for (let i = 0; i < 40; i++) { await delay(400); conn = a.ctl('connection.status').status; if (conn.state === 'offline') break; }
    const t = a.ctl('task.create', { repo, harness: 'codex', title: 'Offline with Continuity off', prompt: 'write off.txt hello; say done' });
    let st; for (let i = 0; i < 60; i++) { await delay(400); st = a.ctl('state').runs.find(r => r.id === t.run.id)?.status; if (/waiting|handed|failed|completed/.test(st || '')) break; }
    await delay(3000);
    const later = a.ctl('state').runs.find(r => r.id === t.run.id);
    const handoffs = a.ctl('continuity.handoffs').handoffs.filter(h => h.predecessor === t.run.id);
    check('with Continuity off (from the control) an offline fixture waits instead of transitioning', st === 'waiting_for_connection' && later.status === 'waiting_for_connection' && handoffs.length === 0, { st, later: later.status, handoffs: handoffs.length, connection: conn && conn.state });
    a.ctl('run.interrupt', { run_id: t.run.id });

    // Back on, so nothing is left waiting.
    await openPopover(viewB);
    await clickInPopover(viewB, '[data-continuity="toggle"]');
    check('turning Continuity back on from the control updates the daemon', (await waitDaemon('enabled', true)) === true, daemon().enabled);
    writeWhole(netFile, JSON.stringify(ONLINE));
  } catch (error) {
    a.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await a.screenshot('error-a'); } catch {}
    try { await b.screenshot('error-b'); } catch {}
  } finally {
    a.writeLog(); b.writeLog();
    a.writeScenarioResult(result, [b]);
    if (!process.env.KEEP_OPEN) { await a.quit(); await b.quit(); a.stopDaemon(); }
    ollama.kill();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', a.root);
    process.exit(failed ? 1 : 0);
  }
})();
