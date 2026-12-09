// Pinned agent tools (AC-346): on first start the daemon installs Overseer's pnpm
// and then Codex, Claude Code and OpenCode by itself. The app says so on each tool's Accounts row:
// "Installing…" while it installs, and "Could not be installed" with Try again when it could not
// be (one attempt, no retry loop). No VS Code notification appears at any point. An agent started
// before its tool is there waits ("Installing Claude Code…" in its view) and then runs. The agent
// picker names the versions, and a tool that could not be installed cannot be picked and says
// why; the daemon refuses a start on it. Everything comes from a local stand-in registry (fixture
// tarballs, the real pinned pnpm release from scripts/fetch-test-pnpm): nothing is downloaded.
// Overseer Dark and Overseer Light; hidden standalone test host only, no paid turn.
const fs = require('fs'), path = require('path'), http = require('http'), zlib = require('zlib'), crypto = require('crypto');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const THEMES = [['Overseer Dark', 'dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
  ['Overseer Light', 'light', `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')`]];
const CODEX = '0.174.0', CLAUDE = '2.1.332', OPENCODE = '1.19.6';
(async () => {
  const s = new Session('standalone-pinned-harnesses'), result = { checks: [], shots: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  const out = process.env.PINS_OUT; if (out) fs.mkdirSync(out, { recursive: true });
  const shot = async name => { const file = await s.screenshot(name); if (out) fs.copyFileSync(file, path.join(out, name + '.png')); result.shots.push(name); };
  let server;
  try {
    // The stand-in registry and GitHub release, with Claude Code's tarball held until released.
    const pnpmArchive = process.env.OVERSEER_TEST_PNPM_ARCHIVE || path.join(repoRoot, 'target/test-fixtures/pnpm-12.24.0-darwin-arm64.tar.gz');
    if (!fs.existsSync(pnpmArchive)) throw Error(`${pnpmArchive} is missing: run scripts/fetch-test-pnpm`);
    const files = new Map([['/github.com/pnpm/pnpm/releases/download/v12.24.0/pnpm-darwin-arm64.tar.gz', fs.readFileSync(pnpmArchive)],
      ['/registry.npmjs.org/-/npm/v1/security/advisories/bulk', Buffer.from('{}')]]);
    let holdClaude = true;
    server = http.createServer((req, res) => {
      const send = () => { const body = files.get(req.url.split('?')[0]); if (!body) { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-length': body.length }); res.end(body); };
      req.resume();
      // Held: its bytes trickle one a second, so the one download attempt never times out meanwhile.
      const held = files.get(req.url.split('?')[0]);
      if (req.url.includes('/claude-') && holdClaude && held) {
        res.writeHead(200, { 'content-length': held.length });
        let sent = 0, ticks = 0;
        const t = setInterval(() => {
          if (!holdClaude) { clearInterval(t); res.end(held.subarray(sent)); return; }
          if (++ticks % 10 === 0 && sent < held.length - 1) { res.write(held.subarray(sent, sent + 1)); sent++; }
        }, 100);
        return;
      }
      send();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const cpu = process.arch === 'arm64' ? 'arm64' : 'x64', platform = `darwin-${cpu}`;
    const tar = entries => { // a ustar archive of [name, Buffer, mode], gzipped
      const blocks = [];
      for (const [name, data, mode] of entries) {
        const h = Buffer.alloc(512);
        h.write(name, 0, 100); h.write(mode.toString(8).padStart(7, '0') + '\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
        h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
        let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
        blocks.push(h, data, Buffer.alloc((512 - data.length % 512) % 512));
      }
      return zlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
    };
    const fixture = path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js');
    const pins = { schema: 2, tools: {} }, served = {};
    for (const [tool, version, reports, binary] of [['codex', CODEX, `codex-cli ${CODEX}`, 'vendor/bin/codex'], ['claude', CLAUDE, `${CLAUDE} (Claude Code)`, 'claude'], ['opencode', OPENCODE, OPENCODE, 'bin/opencode']]) {
      const name = `@fixture/${tool}-${platform}`;
      const script = Buffer.from(`#!/bin/sh\nif [ "$1" = --version ]; then echo '${reports}'; exit 0; fi\nexec node '${fixture}' "$@"\n`);
      const bytes = tar([['package/package.json', Buffer.from(JSON.stringify({ name, version, os: ['darwin'], cpu: [cpu] })), 0o644], [`package/${binary}`, script, 0o755]]);
      const url = `/registry.npmjs.org/${name}/-/${tool}-${platform}-${version}.tgz`;
      served[tool] = { url, bytes };
      files.set(url, bytes);
      pins.tools[tool] = { name: { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' }[tool], version, reports, platforms: { [platform]: {
        package: name, package_version: version, integrity: 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64'), binary, os: 'darwin', cpu } } };
    }
    // OpenCode's tarball is served with other bytes than its pin names, until the scenario fixes it.
    files.set(served.opencode.url, Buffer.concat([served.opencode.bytes, Buffer.from('tampered')]));
    const pinsFile = path.join(s.root, 'harness-pins.json'); fs.writeFileSync(pinsFile, JSON.stringify(pins, null, 2));

    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': THEMES[0][0], 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': true });
    s.install(latestVsix());
    // No OVERSEER_<TOOL>_PATH for the pinned tools: the daemon runs only what it installed.
    s.launch(repo, { OVERSEER_CODEX_PATH: undefined, OVERSEER_CLAUDE_PATH: undefined, OVERSEER_OPENCODE_PATH: undefined, OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
      OVERSEER_TEST_HARNESS_PINS: pinsFile, OVERSEER_TEST_URL_BASE: base,
      OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    const tools = () => Object.fromEntries(s.ctl('harness.pins').tools.map(t => [t.tool, t]));
    const setTheme = async t => { await s.colorTheme(cdp, t[0], t[2]); await delay(1200); };
    const toasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notifications-toasts .notification-toast')].filter(t => t.getClientRects().length).map(t => t.innerText.replace(/\\s+/g, ' ').trim())`);
    const closeMenus = `(() => { if (document.querySelector('.menu-agent')) document.querySelector('[data-chip=target]').click(); document.querySelectorAll('[popover]:popover-open').forEach(e => e.hidePopover()); return true; })()`;
    await until(() => tools(), t => t.codex.state === 'installed' && t.claude.state === 'installing', 90000, 250);
    const composer = `!!document.querySelector('[data-chip=target]') && !!document.querySelector('#task')`;
    const home = await s.editorView(composer, 60000);
    // A tool's account row in the Accounts side bar: its words, its inline actions and its tooltip.
    const accounts = await s.accountsView(30000);
    const rowOf = id => `document.querySelector('#accounts .atree-row[data-row="profile:${id}"]')`;
    const row = id => accounts.eval(`(() => { const r = ${rowOf(id)}; return r ? { words: (r.querySelector('.atree-desc')?.textContent || '').trim(), actions: [...r.querySelectorAll('.atree-action:not(.atree-more)')].map(b => b.title), tip: r.title } : null; })()`);
    const noInstallToast = l => !!l && !l.some(x => /install/i.test(x));

    // 1. While the tools install: the row says "Installing…"; no notification.
    for (const t of THEMES) {
      await setTheme(t);
      await home.eval(closeMenus);
      const claude = await until(() => row('system-claude'), r => r && r.words === 'Installing…', 30000, 250);
      check(`${t[1]}: Claude Code's row says Installing… and offers nothing to try again`, claude.words === 'Installing…' && !claude.actions.includes('Try again'), claude);
      const shown = await toasts();
      check(`${t[1]}: no notification while the tools install`, noInstallToast(shown), shown);
      await shot(`pins-installing-${t[1]}`);
    }
    // 2. An agent started now waits for Claude Code ("Installing Claude Code…") and then runs.
    const created = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Say hello.', title: 'Say hello' });
    check('the agent waits for its tool instead of failing', created.installing === 'claude' && created.run.status === 'queued', { installing: created.installing, status: created.run.status });
    const runId = created.run.id;
    await s.selectRun(runId);
    for (const t of THEMES) {
      await setTheme(t);
      const v = await s.agentView(runId, { view: 'chat' });
      const line = await until(() => v.eval(`document.querySelector('.harness-install')?.textContent || ''`), x => /Installing Claude Code/.test(x), 20000, 250);
      check(`${t[1]}: the agent says it is installing Claude Code`, /Installing Claude Code…/.test(line), line);
      await shot(`pins-agent-waits-${t[1]}`);
    }
    holdClaude = false;
    const done = await until(() => s.ctl('state').runs.find(r => r.id === runId), r => r && !['queued', 'starting', 'running'].includes(r.status), 90000, 300);
    check('then the agent ran on the installed Claude Code', done.status === 'completed', done.status);
    // 3. OpenCode could not be installed: one attempt, a typed reason, and its row says so.
    const failed = await until(() => tools(), t => t.opencode.state === 'failed', 90000, 300);
    check('OpenCode failed once, for its checksum', failed.opencode.reason === 'checksum_mismatch', failed.opencode);
    const picker = async () => until(async () => { await home.eval(`(() => { if (!document.querySelector('.menu-agent')) document.querySelector('[data-chip=target]').click(); return true; })()`); await delay(300);
      return home.eval(`({ hints: Object.fromEntries([...document.querySelectorAll('.menu-agent .menu-group-toggle')].map(e => [e.querySelector('.menu-label')?.textContent, e.querySelector('.menu-hint')?.textContent || ''])),
        opencode: [...document.querySelectorAll('.menu-agent .menu-group[aria-label="OpenCode"] .menu-item')].map(i => ({ label: i.querySelector('.menu-label')?.textContent || '', disabled: !!i.disabled, why: i.title })),
        text: document.querySelector('.menu-agent')?.textContent || '' })`); },
      x => x && x.hints.Codex !== undefined, 15000, 250);
    const WHY = 'OpenCode could not be installed: its download was not the file Overseer expects.';
    for (const t of THEMES) {
      await setTheme(t);
      await home.eval(closeMenus);
      const opencode = await until(() => row('system-opencode'), r => r && r.words === 'Could not be installed', 30000, 250);
      check(`${t[1]}: OpenCode's row says Could not be installed, with Try again`, opencode.actions.includes('Try again'), opencode);
      check(`${t[1]}: the row's tooltip says why in plain words`, opencode.tip.includes(WHY) && !/integrity|lockfile|sha512|https?:/i.test(opencode.tip), opencode.tip);
      const shown = await toasts();
      check(`${t[1]}: no notification about the failed install`, noInstallToast(shown), shown);
      await shot(`pins-failed-${t[1]}`);
      const seen = await picker();
      // Its accounts and models say why and cannot be picked (the local models listed with it have their own words).
      const said = seen.opencode.filter(i => i.why.startsWith(WHY));
      check(`${t[1]}: the picker shows OpenCode as could not be installed, and its accounts and models cannot be picked`,
        seen.hints.OpenCode === 'could not be installed' && said.length >= 2 && said.every(i => i.disabled) && seen.opencode.some(i => i.label === 'Default model' && i.disabled && i.why.startsWith(WHY))
          && !/Retry|checksum|integrity/i.test(seen.text), seen);
      await shot(`pins-picker-failed-${t[1]}`);
      await home.eval(closeMenus);
    }
    let refusal = '';
    try { s.ctl('task.create', { repo, harness: 'opencode', profile_id: 'system-opencode', prompt: 'Say hello.', title: 'Say hello' }); }
    catch (error) { refusal = String(error.stderr || '') + String(error.stdout || '') + error.message; }
    check('the daemon refuses to start an agent on OpenCode, in plain words', /OpenCode could not be installed/.test(refusal) && !/integrity|sha512/.test(refusal), refusal.slice(0, 400));
    check('nothing installed again by itself', tools().opencode.state === 'failed', tools().opencode);
    // 4. The right tarball is back; the row's Try again installs it.
    files.set(served.opencode.url, served.opencode.bytes);
    const clicked = await accounts.eval(`(() => { const b = ${rowOf('system-opencode')}?.querySelector('.atree-action[data-action="overseer.retryToolInstall"]'); if (!b) return false; b.click(); return true; })()`);
    check('Try again is a button on the row', clicked === true, clicked);
    const settled = await until(() => tools(), t => Object.values(t).every(x => x.state === 'installed'), 60000, 300);
    check('Try again installed OpenCode', settled.opencode.state === 'installed', settled.opencode);
    for (const t of THEMES) {
      await setTheme(t);
      const opencode = await until(() => row('system-opencode'), r => r && !/install/i.test(r.words), 30000, 250);
      check(`${t[1]}: the row no longer speaks of the install`, !opencode.actions.includes('Try again'), opencode);
      const shown = await toasts();
      check(`${t[1]}: no install notification at the end either`, noInstallToast(shown), shown);
      await shot(`pins-installed-${t[1]}`);
    }
    // 5. The picker, open: only the versions, nothing about installs.
    for (const t of THEMES) {
      await setTheme(t);
      const seen = await picker();
      check(`${t[1]}: the picker names each version and nothing about installs`, seen.hints.Codex === CODEX && seen.hints['Claude Code'] === CLAUDE && seen.hints.OpenCode === OPENCODE && !/could not be installed|installing|Retry|checksum|integrity/i.test(seen.text), seen);
      await shot(`pins-picker-open-${t[1]}`);
      await home.eval(closeMenus);
    }
    const list = s.ctl('harness.list');
    for (const [h, version] of [['codex', `codex-cli ${CODEX}`], ['claude', `${CLAUDE} (Claude Code)`], ['opencode', OPENCODE]]) {
      const x = list.find(e => e.harness === h);
      check(`${h} runs the pinned binary in Overseer's folder`, x.installed && x.version === version && /\/harnesses\//.test(x.program || ''), { program: x.program, version: x.version });
    }
    check('Overseer installed its own pnpm', fs.existsSync(path.join(s.home, 'mods/pnpm/12.24.0/pnpm')));
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon(); if (server) server.close();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
