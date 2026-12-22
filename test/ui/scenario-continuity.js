// Packaged-UI scenario for Continuity (Gate L: AC-83, AC-91 to AC-95, AC-98 in the extension).
// Everything outside VS Code and the daemon is SYNTHETIC and deterministic: the network and the
// machine's memory are files, Ollama is fixtures/fake-harness/ollama-fixture.js with four models
// (no model runs), Codex and Claude Code are fixtures/fake-harness/continuity-harness.js (they fail
// on command), OpenCode is fixtures/fake-harness/opencode-serve-fixture.js. No account, no tokens.
//
// What is shown: the first-use notice once per machine (its Allow flips the daemon's setting); the
// connection in the status bar and the side bar in each state; local models under Local in the
// Agent menu with fit badges that match the daemon's own dry run; offline, the online agents are
// blocked with the reason and one click moves to a local model; a local agent started from the
// composer completes the write check; the transition to local announced in both chats with the
// predecessor folded under its successor; a waiting agent's quiet card with Use a local model now,
// Retry now and Stop, exhausted connection and quota recovery's persistent Agent cannot continue
// cards with concrete Needs-you actions; back online, the switch back to Codex; in both Overseer
// themes; the grid with a waiting tile.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const net = require('net');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');

const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const writeWhole = (file, text) => { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); };
const ONLINE = { system: 'connected', baseline: { by_name: true, by_ip: true }, providers: { openai: true, anthropic: true } };
const OFFLINE = { system: 'none' };
const G = 2 ** 30;

(async () => {
  const s = new Session('continuity');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const netFile = path.join(s.root, 'net.json'), memFile = path.join(s.root, 'memory.json'), control = path.join(s.root, 'harness.json'), harnessLog = path.join(s.root, 'harness.log');
  writeWhole(netFile, JSON.stringify(ONLINE));
  writeWhole(memFile, JSON.stringify({ total: 128 * G, available: 115 * G, pressure: 'normal' }));
  writeWhole(control, JSON.stringify({ codex: 'ok', claude: 'ok' }));
  const sys = path.join(s.root, 'system-home'); fs.mkdirSync(path.join(sys, '.codex'), { recursive: true });
  // The synthetic Ollama, on its own port, with four models.
  const port = await freePort();
  const ollama = cp.spawn(fx('ollama-fixture.js'), ['serve'], { env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_FIXTURE_MODELS: path.join(repoRoot, 'fixtures/continuity/ui-models.json'), OLLAMA_FIXTURE_LOAD_MS: '200' }, stdio: 'ignore' });
  const behave = (codex, claude) => writeWhole(control, JSON.stringify({ codex, claude }));
  const network = v => writeWhole(netFile, JSON.stringify(v));
  const settingsFile = path.join(s.profile, 'User/settings.json');
  // A theme is in place once the workbench carries its classes (15 s; a loaded machine applies it later).
  const setTheme = async theme => { const was = await s.cdp.evalWorkbench(`document.querySelector('.monaco-workbench')?.className || ''`); const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); await until(() => s.cdp.evalWorkbench(`document.querySelector('.monaco-workbench')?.className || ''`), c => c !== was, 15000, 100); };
  try {
    const repo = makeRepo(path.join(s.root, 'continuity-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent' });
    s.install(process.env.CONTINUITY_VSIX || latestVsix());
    const env = {
      OVERSEER_CODEX_PATH: fx('continuity-harness.js'), OVERSEER_CLAUDE_PATH: fx('continuity-harness.js'), OVERSEER_OPENCODE_PATH: fx('opencode-serve-fixture.js'),
      OVERSEER_OLLAMA_URL: `http://127.0.0.1:${port}`, OVERSEER_OLLAMA_CANDIDATES: fx('ollama-fixture.js'),
      OVERSEER_TEST_NET: netFile, OVERSEER_TEST_MEMORY: memFile, OVERSEER_TEST_SYSTEM_HOME: sys,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CONTINUITY_FIXTURE,CONTINUITY_LOG', CONTINUITY_FIXTURE: control, CONTINUITY_LOG: harnessLog,
      OVERSEER_TEST_CONTINUITY_TICK_MS: '400', OVERSEER_TEST_PROBE_MS: '400', OVERSEER_TEST_PROBE_IDLE_MS: '400', OVERSEER_TEST_WATCH_MS: '100',
      OVERSEER_TEST_RETRY_BASE_MS: '4000', OVERSEER_TEST_RETRY_CAP_MS: '16000', OVERSEER_TEST_STALL_MS: '60000',
      // The provider probes read OVERSEER_TEST_NET (no real request). The standalone fixture daemon
      // turns probes off by default; without them, coming back online is never confirmed.
      OVERSEER_CONTINUITY_PROBES: 'on',
    };
    s.launch(repo, env);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const agentProbe = id => `document.body.dataset.embedded !== 'true' && document.body.dataset.runId === ${JSON.stringify(id)} && !!document.getElementById('view-mode')`;
    const agentChat = async id => { const frame=await cdp.webview(agentProbe(id),20000); if(await frame.eval(`document.body.dataset.view !== 'chat'`)){const point=await s.webviewPoint(frame,'#view-mode [data-view="chat"]');await cdp.click(point.x,point.y);}await frame.waitFor(`document.body.dataset.view==='chat' && !!document.querySelector('#agent-chat-view #conv')`,10000);return frame; };
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 250) { const st = state(id)?.status; if (re.test(st || '')) return st; await delay(250); } return state(id)?.status; };
    const statusItems = () => cdp.evalWorkbench(`[...document.querySelectorAll('.statusbar-item')].filter(e => e.offsetParent).map(e => ({ text: e.textContent.trim(), aria: e.querySelector('[aria-label]')?.getAttribute('aria-label') || e.getAttribute('aria-label') || '' }))`);
    const auditLocalWidths = async (theme, frame) => {
      const audits = [];
      const originalWidth = await cdp.evalWorkbench('innerWidth');
      for (const wanted of [360, 480, 640, 900]) {
        await require('./resize-webview')(cdp, frame, wanted, 900, 15000);
        if (!await frame.eval(`document.querySelector('#continuity-settings')?.matches(':popover-open')`)) {
          const at = await s.webviewPoint(frame, '[data-continuity="notice"] button.cont-head');
          await cdp.click(at.x, at.y);
        }
        await frame.waitFor(`(() => {
          const popover = document.querySelector('#continuity-settings:popover-open');
          if (!popover?.querySelector('.cont-local-model')?.checkVisibility()) return false;
          const bounds = popover.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= innerWidth + 1;
        })()`, 15000, 'Continuity popover settles within the resized viewport');
        const audit = await frame.eval(`(() => { const pop = document.querySelector('#continuity-settings'), list = pop.querySelector('.cont-local-models'), rows = [...list.querySelectorAll('.cont-local-model')], r = pop.getBoundingClientRect(); return { width: innerWidth, pop: { left:r.left,right:r.right,top:r.top,bottom:r.bottom }, docOverflow: document.documentElement.scrollWidth > innerWidth + 1, listScrollable: list.scrollHeight > list.clientHeight, rows: rows.map(row => { const name=row.querySelector('.name'), detail=row.querySelector('.detail'); return { name:name.textContent, detail:detail.textContent, full:name.scrollWidth <= name.clientWidth + 1 && detail.scrollWidth <= detail.clientWidth + 1 }; }) }; })()`);
        audits.push({ theme, wanted, ...audit });
        await s.screenshot(`local-fallback-${theme === 'Overseer Dark' ? 'dark' : 'light'}-${wanted}`);
      }
      await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);
      await cdp.waitFor(`innerWidth === ${originalWidth}`, 15000, 'restored Continuity workbench width');
      result.localFallbackAudits = [...(result.localFallbackAudits || []), ...audits];
      check(`local fallback has full names and status with no clipping at 360/480/640/900 in ${theme}`, audits.every(a => Math.abs(a.width - a.wanted) <= 3 && !a.docOverflow && a.pop.left >= 0 && a.pop.right <= a.width + 1 && a.rows.length >= 4 && a.rows.every(row => row.full && /GiB|No longer reported/.test(row.detail) && /OpenCode|No longer reported/.test(row.detail))), audits);
      check(`local fallback model list scrolls inside its popover in ${theme}`, audits.every(a => a.listScrollable), audits.map(a => [a.wanted, a.listScrollable]));
    };
    const connectionItem = async () => (await statusItems()).find(i => /^Connection:/.test(i.aria));
    // The Hierarchy is Overseer's own list: its message line, from its page.
    const sideMessage = async () => { const f = await s.hierarchy(5000).catch(() => null); return f ? f.eval(`document.querySelector('.alist-message')?.textContent.trim() || ''`).catch(() => null) : null; };
    const waitConn = async (re, ms = 20000) => { for (let t = 0; t < ms; t += 300) { const c = await connectionItem(); if (c && re.test(c.aria)) return c; await delay(300); } return connectionItem(); };
    const newAgent = async () => {
      await cdp.command('Overseer: New Agent');
      const d = await s.editorView(`document.body.dataset.mode === 'composer'`);
      await d.waitFor(`!document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`, 20000);
      return d;
    };

    // ---- Online: the status bar has the connection, the side bar says nothing ----
    const online = await waitConn(/Online/);
    check('the status bar shows the connection: online, quietly', !!online && /Connection: Online/.test(online.aria) && !/Online/.test(online.text), online);
    await cdp.command('Overseer: Open Overseer View');
    let dash = await s.editorView();
    await dash.waitFor(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task') && !document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`, 20000);
    await s.openOverseerView();
    check('the side bar says nothing about the connection while online', (await sideMessage()) === '' || (await sideMessage()) === null, await sideMessage());

    // ---- The first-use notice (AC-98): once, with Allow ----
    const notice = await dash.waitFor(`(() => { const n = document.querySelector('[data-continuity="notice"]'); return n && n.offsetParent ? { title: n.querySelector('.cont-title')?.textContent, switches: [...n.querySelectorAll('.cont-switch')].map(r => r.dataset.setting + ':' + r.querySelector('.state').textContent) } : null; })()`, 15000);
    check('the first time, one notice above the composer says what Continuity does and shows local fallback on, downloads and install off', notice && notice.title === 'Continuity is on' && notice.switches.join(',') === 'localFallbackEnabled:allowed,allowModelDownloads:off,allowOllamaInstall:off', notice);
    // Compact where it sits (AC-54): one persistent control; settings open in a dismissible popover.
    const compact = await dash.eval(`(() => { const n = document.querySelector('[data-continuity="notice"]'); const d = n && n.querySelector('.cont-popover'); return d ? { open: d.matches(':popover-open'), text: n.innerText.replace(/\\s+/g, ' ').trim() } : null; })()`);
    check('until opened it is one line, Continuity is on, within the composer\'s text budget', compact && !compact.open && compact.text.length <= 30, compact);
    { const at = await s.webviewPoint(dash, '[data-continuity="notice"] button.cont-head'); await cdp.click(at.x, at.y); }
    await dash.waitFor(`!!document.querySelector('#continuity-settings:popover-open')`, 10000);
    const unfolded = await dash.eval(`(() => { const n = document.querySelector('[data-continuity="notice"]'); const d = n.querySelector('.cont-popover'); const b = n.querySelector('[data-continuity="allow:allowModelDownloads"]'); return { open: d.matches(':popover-open'), allowVisible: !!(b && b.offsetParent), line: n.querySelector('.cont-line')?.textContent.slice(0, 40) }; })()`);
    check('opened, it says what may happen and its Allow is one click', unfolded && unfolded.open && unfolded.allowVisible && /^If the connection drops/.test(unfolded.line || ''), unfolded);
    // AC-305 puts the composer in the right primary column; at or under 480 px the pill drops
    // its words and keeps the mark (dashboard.css), so the label is whichever one is rendered.
    const layout = await dash.eval(`(() => { const n = document.querySelector('[data-continuity="notice"]'); const head = n.querySelector('.cont-head').getBoundingClientRect(), shown = [n.querySelector('.cont-title'), n.querySelector('.cont-mark')].find(e => e && e.getBoundingClientRect().width > 0), title = shown.getBoundingClientRect(), chevron = n.querySelector('.cont-chevron').getBoundingClientRect(); return { label: shown.className, width: innerWidth, centered: Math.abs(head.y + head.height / 2 - title.y - title.height / 2) < 1, adjacent: chevron.x - title.right <= 12 && chevron.x >= title.right, toggles: n.querySelectorAll('[role="switch"]').length }; })()`);
    check('notice actions are centered, the chevron follows its label, and all three settings have switches', layout.centered && layout.adjacent && layout.toggles === 3, layout);
    { const at = await s.webviewPoint(dash, '[aria-label="Close Continuity settings"]'); await cdp.click(at.x, at.y); }
    await dash.waitFor(`!document.querySelector('.cont-popover').matches(':popover-open')`, 5000, 'settings closed');
    { const at = await s.webviewPoint(dash, '[data-continuity="notice"] button.cont-head'); await cdp.click(at.x, at.y); }
    await cdp.key('Escape');
    await dash.waitFor(`document.querySelector('.cont-head[aria-expanded="false"]')`, 5000, 'Escape closes settings');
    { const at = await s.webviewPoint(dash, '[data-continuity="notice"] button.cont-head'); await cdp.click(at.x, at.y); }
    await s.screenshot('notice-dark');
    const localRows = await dash.eval(`[...document.querySelectorAll('#continuity-settings .cont-local-model')].map(row => ({ name: row.querySelector('.name').textContent, detail: row.querySelector('.detail').textContent, checked: row.querySelector('input').checked }))`);
    check('Continuity shows a checked, scrollable local-model list with actual names, size, fit, verification and runtime', localRows.length >= 4 && localRows.every(row => row.checked && /GiB/.test(row.detail) && /OpenCode/.test(row.detail)) && localRows.some(row => row.name === 'qwen3-coder:30b' && /installed.*fits at 64k.*passed/.test(row.detail)), localRows);
    await auditLocalWidths('Overseer Dark', dash);
    const changedTag = 'qwen2.5-coder:14b';
    await dash.eval(`document.querySelector('input[data-local-model=${JSON.stringify(changedTag)}]').click()`);
    const unchecked = await until(() => s.ctl('settings.get').settings.allowedLocalModels, models => Array.isArray(models) && !models.includes(changedTag), 15000, 100);
    await dash.waitFor(`document.querySelector('input[data-local-model=${JSON.stringify(changedTag)}]')?.checked === false`, 10000);
    await dash.eval(`document.querySelector('input[data-local-model=${JSON.stringify(changedTag)}]').click()`);
    const rechecked = await until(() => s.ctl('settings.get').settings.allowedLocalModels, models => Array.isArray(models) && models.includes(changedTag), 15000, 100);
    check('a local-model checkbox atomically changes the durable automatic allowlist and can be restored', Array.isArray(unchecked) && !unchecked.includes(changedTag) && Array.isArray(rechecked) && rechecked.includes(changedTag), { unchecked, rechecked });
    // This owner turned prefetch off (it is on by default), so the offer is made.
    s.ctl('settings.set', { values: { prefetch: false } });
    { const at = await s.webviewPoint(dash, '[data-continuity="allow:allowModelDownloads"]'); await cdp.click(at.x, at.y); await delay(1200); }
    // Downloads first allowed: the one-time offer to keep the best-fitting model ready, declined.
    const offerToast = await cdp.waitFor(`[...document.querySelectorAll('.notification-toast, .notification-list-item')].map(t => t.innerText).find(t => /Keep qwen3-coder:30b ready for offline/.test(t)) || null`, 15000).catch(() => null);
    const notNow = await cdp.evalWorkbench(`(() => { const b = [...document.querySelectorAll('.notification-toast .monaco-button, .notification-list-item .monaco-button')].find(b => b.textContent.trim() === 'Not now'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    if (notNow) { await cdp.click(notNow.x, notNow.y); await until(() => s.ctl('continuity.prefetch_offer').show, shown => shown === false, 15000, 200); }
    const afterOffer = { prefetch: s.ctl('settings.get').settings.prefetch, again: s.ctl('continuity.prefetch_offer').show };
    check('when downloads are first allowed, Overseer offers once to keep the best-fitting model ready, naming it and its size; Not now leaves prefetch off', /Keep qwen3-coder:30b ready for offline\? \(already installed\)/.test(offerToast || '') && !!notNow && afterOffer.prefetch === false && afterOffer.again === false, { offerToast, afterOffer });
    const allowed = s.ctl('settings.get').settings.allowModelDownloads;
    const switched = await until(() => dash.eval(`document.querySelector('[data-continuity="notice"] .cont-switch[data-setting="allowModelDownloads"] .state')?.textContent`), t => t === 'allowed', 15000, 100);
    check('Allow downloads flips the setting in the daemon, and the notice shows it', allowed === true && switched === 'allowed', { allowed, switched });
    { const at = await s.webviewPoint(dash, '[aria-label="Close Continuity settings"]'); await cdp.click(at.x, at.y); }
    check('Continuity remains available with no dismissal button', await dash.eval(`!!document.querySelector('[data-continuity="notice"]') && !document.querySelector('[data-continuity="dismiss_notice"]')`));
    s.ctl('settings.set', { values: { allowModelDownloads: false } });

    // ---- Local models in the Agent menu (AC-94), badges as the daemon's dry run says ----
    /** Opens the Agent menu, lists it, and picks the entry `label` under the heading `head` (or closes it). */
    // This computer's Codex sign-in is named by its account: its shortened
    // email, or "Not signed in" when the harness reports none, as the daemon names it.
    const codexSignIn = () => { const p = (s.ctl('state').profiles || []).find(x => x.id === 'system-codex'); return p?.account?.email || p?.account?.name || 'Not signed in'; };
    const pickMenu = async (head, label) => {
      const at = await s.webviewPoint(dash, '[data-chip="target"]'); await cdp.click(at.x, at.y); await delay(400);
      await dash.waitFor(`!!document.querySelector('.menu')`, 5000);
      await dash.eval(`(() => { const group = ${JSON.stringify(head && /Codex/.test(head) ? 'Codex' : 'OpenCode')}; [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === group)?.click(); })()`);
      const items = await dash.eval(`[...document.querySelectorAll('.menu .menu-item, .menu .menu-head')].map(e => ({ head: e.classList.contains('menu-head') ? e.textContent : undefined, label: e.querySelector('.menu-label')?.textContent, hint: e.querySelector('.menu-hint')?.textContent, disabled: e.disabled, title: e.title }))`).catch(() => null);
      if (head) { await dash.eval(`(() => { let under = ''; for (const e of document.querySelectorAll('.menu .menu-item, .menu .menu-head')) { if (e.classList.contains('menu-head')) { under = e.textContent; continue; } if ((under.startsWith(${JSON.stringify(head)}) || e.closest('.menu-group')?.getAttribute('aria-label') === ${JSON.stringify(head)}) && e.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)}) { e.click(); return true; } } return false; })()`); await delay(400); }
      // Selecting an account keeps its group open for a model; each helper invocation starts closed.
      await cdp.key('Escape'); await delay(200);
      return items;
    };
    const menu = await pickMenu();
    const local = menu && menu.filter(i => i.label && /qwen|Best fit/.test(i.label));
    const dry = s.ctl('local.models');
    const fits = tag => dry.models.find(m => m.tag === tag);
    check('the Agent menu lists local models under Local with a fit badge each', menu && menu.some(i => /^Local models · Ollama/.test(i.head || '')) && local.some(i => i.label === 'qwen3-coder:30b' && i.hint === 'fits at 64k') && local.some(i => i.label === 'qwen3.5:122b' && i.disabled && /too big/.test(i.hint)) && local.some(i => i.label === 'qwen2.5-coder:14b' && /fits at 32k · failed its check/.test(i.hint)), local);
    check("the badges match the daemon's dry run", fits('qwen3-coder:30b').fit.context === 65536 && fits('qwen3.5:122b').fit.status === 'too_big' && fits('qwen2.5-coder:14b').verified === 'failed' && local.find(i => i.label === 'Best fit · qwen3-coder:30b'), { dry: dry.pick });
    { const at = await s.webviewPoint(dash, '[data-chip="target"]'); await cdp.click(at.x, at.y); await delay(400); await dash.waitFor(`!!document.querySelector('.menu')`, 5000); await dash.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'OpenCode')?.click()`); }
    await s.screenshot('agent-menu-local-dark');
    await cdp.key('Escape'); await delay(200);

    // ---- Offline (AC-83, AC-95): every view says so, none says online ----
    await pickMenu('Codex', codexSignIn());
    network(OFFLINE);
    const off = await waitConn(/Offline/);
    const side = await until(sideMessage, t => /offline/.test(t || ''), 30000, 300);
    const banner = await dash.waitFor(`(() => { const b = document.querySelector('[data-continuity="banner"]'); return b && !b.hidden ? b.textContent : null; })()`, 10000);
    const note = await dash.waitFor(`(() => { const n = document.querySelector('.view-composer .composer-note'); return n && /Offline/.test(n.textContent) ? { text: n.textContent, fix: n.querySelector('.fix')?.textContent, disabled: document.getElementById('start').disabled } : null; })()`, 10000);
    check('offline: the status bar says Offline with the reason', off && /Connection: Offline/.test(off.aria) && /Offline/.test(off.text), off);
    check('offline: the side bar says so under Agents', /^Overseer is offline: no network \(system\)\./.test(side || ''), side);
    check('offline: the composer says so and blocks an online agent with the reason and a one-click move to a local model', /^\s*Offline mode\s*$/.test(banner || '') && note && /Offline: no network \(system\)\. Codex cannot be reached\./.test(note.text) && note.fix === 'Use a local model (qwen3-coder:30b)' && note.disabled, { banner, note });
    check('no view says online while offline', ![off.text, off.aria.replace('Connection: Offline', ''), side, banner, note.text].some(t => /\bonline\b/i.test(t || '')), { texts: [off.text, side, banner, note.text] });
    await s.screenshot('offline-composer-dark');
    { const at = await s.webviewPoint(dash, '.view-composer .composer-note .fix'); await cdp.click(at.x, at.y); } 
    const chips = await dash.eval(`({ agent: document.querySelector('[data-chip="target"]').getAttribute('aria-label'), model: document.querySelector('[data-chip="target"]').getAttribute('aria-label') })`);
    check('one click moves the composer to the best local model', /Best fit · qwen3-coder:30b/.test(chips.agent) && /Best fit · qwen3-coder:30b/.test(chips.model), chips);

    // ---- A local agent started from the composer, offline (AC-94) ----
    const before = s.ctl('state').runs.length;
    { const at = await s.webviewPoint(dash, '#task'); await cdp.click(at.x, at.y); await delay(200); await cdp.type('write local.txt hello from the composer; say done'); await delay(200); await cdp.key('Enter'); }
    const localRun = await until(() => s.ctl('state').runs.find((r, j) => j >= before && !r.parent_run_id && r.harness === 'opencode-serve'), Boolean, 60000, 300);
    // Auto is the default task mode (AC-328): the composer's task runs in Auto, so
    // the local agent writes without asking. Ask first through OpenCode's server is AC-138's daemon test.
    let asked = false;
    if (localRun) for (const end = Date.now() + 120000; Date.now() < end;) { const r = state(localRun.id); if (/completed|failed/.test(r?.status || '')) break; if (r?.status === 'waiting_for_user' && r.attention?.request_id) { asked = true; s.ctl('run.permission', { run_id: localRun.id, request_id: r.attention.request_id, allow: true }); } await delay(300); }
    const localDone = localRun && await waitStatus(localRun.id, /completed|failed/);
    const ws = localRun && s.ctl('state').workspaces.find(w => w.id === localRun.workspace_id);
    const wrote = ws && fs.existsSync(path.join(ws.path, 'local.txt')) ? fs.readFileSync(path.join(ws.path, 'local.txt'), 'utf8') : null;
    const primary = dash; // Overseer chat stays Overseer's; the started agent's chat is in its Agent view.
    const localChat = localRun && await agentChat(localRun.id);
    const modelNote = localChat && await localChat.waitFor(`[...document.querySelectorAll('#conv .cont-note')].map(n => n.textContent).find(t => /^Local model/.test(t)) || null`, 20000).catch(() => null);
    const localMode = localRun && s.ctl('permission.run_mode', { run_id: localRun.id });
    check('a local agent started from the composer runs in Auto, the default mode, and completes the write check without asking, with the network fixture off', localDone === 'completed' && !asked && localMode?.mode === 'auto' && wrote === 'hello from the composer\n' && state(localRun.id).profile_id === 'local-ollama' && state(localRun.id).model === 'ollama/qwen3-coder:30b-64k', { status: localDone, asked, mode: localMode, wrote, model: localRun && state(localRun.id).model });
    check('its chat names the local model, its context and its size', /Local model qwen3-coder:30b at a 64k context · 24.3 GiB\./.test(modelNote || ''), modelNote);
    await s.screenshot('local-run-dark');
    await primary.waitFor(`document.body.dataset.mode==='composer' && !!document.getElementById('task')`,10000);
    await primary.eval(`const field=document.getElementById('task');field.value='Keep direct local draft';field.dispatchEvent(new Event('input',{bubbles:true}));`);

    // ---- Transition to local (AC-91): both chats, the side bar folds the predecessor ----
    behave('network', 'ok');
    const moved = s.ctl('task.create', { repo, harness: 'codex', title: 'Rename the helpers', prompt: 'write moved.txt done by the local model; say done' });
    const successor = await until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === moved.run.id)?.successor, Boolean, 120000, 300);
    await waitStatus(successor, /completed|failed/);
    // A move to a local model is one agent, like an account switch: the task's
    // one row is the local run, with no "Earlier:" row folded under it.
    // Its own rows, outside the To review group at the top (which lists it too while it is not reviewed, AC-254).
    const titled = await until(async () => (await s.agentRows()).filter(r => r.label === 'Rename the helpers' && r.group !== 'To review'), rs => rs.length === 1 && /Local model|OpenCode/.test(rs[0].aria || ''), 60000);
    s.note('rows titled "Rename the helpers" before the click', titled);
    await s.selectAgent('Rename the helpers');
    // The predecessor tab shares this title. Select the successor frame by its switch card.
    dash = await agentChat(successor);
    await dash.waitFor(`!!document.querySelector('#conv .switch-card[data-reason="overseer"], #conv .switch-card[data-reason="offline"]')`,15000);
    check('a local successor leaves Overseer chat and the draft in it intact',await primary.eval(`window.__overseer.mode()==='composer' && document.getElementById('task').value==='Keep direct local draft'`));
    const opened = await dash.waitFor(`({ notes: [...document.querySelectorAll('#conv .cont-note')].map(n => n.textContent), cards: [...document.querySelectorAll('#conv .switch-card .switch-line')].map(n => n.textContent.trim()), text: document.getElementById('conv')?.textContent || '' })`, 15000);
    const rows2 = await s.agentRows();
    check('the successor is the task\'s agent; its chat is one thread with the switch card only', state(moved.run.id)?.status === 'handed_off' && opened.cards.some(t => /^Switched this agent to\s*.*Local models/.test(t)) && !/continues the work of another|Continued from|Transitioning to|What the agent was told/.test(opened.text), opened);
    check('the side bar shows the task as one agent: no "Earlier:" row', !rows2.some(r => /^Earlier:/.test(r.label || '')), rows2);
    const sideOffline = await sideMessage();
    check('offline with agents: the side bar line stays', /^Overseer is offline: no network \(system\)\./.test(sideOffline || ''), sideOffline);
    await s.screenshot('transition-successor-dark');
    // The first agent's part of the thread, at its top (the picture keeps its numbered name).
    await dash.eval(`document.querySelector('#conv .turn')?.scrollIntoView({ block: 'start' })`);
    await s.screenshot('transition-predecessor-dark');

    // ---- Waiting (AC-92): Continuity off, the quiet card and one Needs-you item ----
    s.ctl('settings.set', { values: { enabled: false } });
    const waiting = s.ctl('task.create', { repo, harness: 'codex', title: 'Update the docs', prompt: 'write docs.txt later; say done' });
    await waitStatus(waiting.run.id, /waiting_for_connection/);
    await s.selectAgent('Update the docs');
    dash = await agentChat(waiting.run.id);
    const card = await dash.waitFor(`(() => { const c = document.querySelector('#conv [data-continuity-card="waiting"]'); return c && c.querySelectorAll('button').length >= 3 ? { title: c.querySelector('.cont-title')?.textContent, line: c.querySelector('.cont-line')?.textContent, foot: c.querySelector('.cont-foot')?.textContent, actions: [...c.querySelectorAll('button')].map(b => b.textContent), status: document.getElementById('status')?.getAttribute('aria-label'), footer: [...document.querySelectorAll('#conv .turn-foot')].filter(f => !f.hidden).map(f => f.textContent) } : null; })()`, 15000);
    const needs = (await s.agentRows()).find(r => /agent waiting for a connection/.test(r.label || ''));
    const bar = await connectionItem();
    // The connection error is one quiet line, not a red alert (AC-95).
    const errors = await dash.eval(`({ red: document.querySelectorAll('#conv .error-block').length, quiet: document.querySelectorAll('#conv [data-continuity="network"]').length })`);
    check('a waiting agent shows one quiet card: what is kept, the next check, Use a local model now, Retry now and Stop; its status is waiting, not failed', card && card.title === 'Waiting for a connection' && /Your message is kept\./.test(card.line) && /Next check (in \d+ s|now) · waiting \d+ s · gives up after 36 hours/.test(card.foot) && card.actions.join('|') === 'Use a local model now|Retry now|Stop' && card.status === 'Waiting for a connection' && card.footer.length === 0 && errors.red === 0 && errors.quiet === 1, { ...card, errors });
    check('one Needs-you item counts the waiting agents, and the status bar counts them too', !!needs && needs.label === '1 agent waiting for a connection' && /1 waiting/.test(bar.text), { needs, bar });
    await s.screenshot('waiting-dark');
    // The grid shows the waiting agent as a tile, not as a failure.
    await s.hostProbe.command('overseer.toggleGrid', [{ open: true }]);
    const grid = await s.editorView(`document.body.dataset.gridOnly==='1' && !!document.querySelector('.agent-grid-board')`);
    const tileSelector = `[data-run="${waiting.run.id}"] iframe.agent-surface`;
    await grid.waitFor(`!!document.querySelector(${JSON.stringify(tileSelector)})?.contentDocument?.querySelector('#view-mode')`,20000);
    await grid.eval(`document.querySelector(${JSON.stringify(tileSelector)}).contentDocument.querySelector('[data-view="chat"]').click()`);
    const tile = await grid.waitFor(`(()=>{const frame=document.querySelector(${JSON.stringify(tileSelector)}),d=frame?.contentDocument,c=d?.querySelector('[data-continuity-card="waiting"]');return c?{run:d.body.dataset.runId,view:d.body.dataset.view,status:d.getElementById('status')?.getAttribute('aria-label'),card:c.querySelector('.cont-title')?.textContent,errors:d.querySelectorAll('#conv .error-block').length}:null;})()`,20000);
    check('the shared grid Agent shows the bound waiting card without marking it failed',tile?.run===waiting.run.id&&tile.view==='chat'&&tile.status==='Waiting for a connection'&&tile.card==='Waiting for a connection'&&tile.errors===0,tile);
    await s.screenshot('grid-waiting-dark');
    // The next width audit needs the same two editor groups as the first one.
    // A second toggle can reopen a grid that closed while the layout was changing.
    await s.hostProbe.command('overseer.toggleGrid', [{ close: true }]);
    await cdp.waitFor(`![...document.querySelectorAll('.tab')].some(t => /Agent grid/.test(t.getAttribute('aria-label') || ''))`,
      15000, 'grid closed after checking the waiting tile');
    await s.selectAgent('Update the docs');
    dash = await agentChat(waiting.run.id);
    await dash.waitFor(`!!document.querySelector('#conv [data-continuity-card="waiting"]')`,15000);
    // Once automatic recovery really expires, the same preserved turn becomes an actionable
    // blocked need. It stays in the chat and Needs You, and Retry returns it to quiet recovery.
    s.ctl('continuity.test_age', { run_id: waiting.run.id, by_ms: 36 * 3600000 + 10000 });
    await waitStatus(waiting.run.id, /^failed$/);
    const blocked = await dash.waitFor(`(() => { const c = document.querySelector('#conv [data-continuity-card="waiting"]'); return c?.querySelector('.cont-title')?.textContent === 'Agent cannot continue' ? { title: c.querySelector('.cont-title')?.textContent, line: c.querySelector('.cont-line')?.textContent, foot: c.querySelector('.cont-foot')?.textContent, actions: [...c.querySelectorAll('button')].map(b => b.textContent) } : null; })()`, 15000);
    const blockedRows = await until(() => s.agentRows(), rows => rows.some(r => r.label === 'Agent cannot continue'), 15000, 150);
    const blockedNeed = blockedRows.find(r => r.label === 'Agent cannot continue');
    const blockedBar = await connectionItem();
    check('after recovery is exhausted, the agent stays visible with its cause, preserved message, Retry action and one Needs-you item', blocked && /No connection for 36 hours\. Your message is kept\./.test(blocked.line) && /recovery stopped after 36 hours/.test(blocked.foot) && blocked.actions.includes('Retry now') && !!blockedNeed && /1 need you/.test(blockedBar.text), { blocked, blockedNeed, blockedBar, blockedRows });
    await s.screenshot('blocked-dark');
    { const at = await s.webviewPoint(dash, '[data-continuity="retry_now"]'); await cdp.click(at.x, at.y); }
    await waitStatus(waiting.run.id, /waiting_for_connection/);
    dash = await agentChat(waiting.run.id);
    // The expired card already offers Use a local model now. Wait for the card Retry returned to
    // (the quiet waiting card, rebuilt with the agent's reason and moved down by the new notes),
    // and aim at the button only where a click reaches it: a point measured on the expired card
    // lands on the new card's text and moves nothing.
    await dash.waitFor(`(() => { const c = document.querySelector('#conv [data-continuity-card="waiting"]'); return c?.querySelector('.cont-title')?.textContent === 'Waiting for a connection' && [...c.querySelectorAll('button')].some(b => b.textContent === 'Use a local model now'); })()`,15000);
    { const at = await s.webviewPoint(dash, '[data-continuity="handoff:local"]', { hit: 5000 }); await cdp.click(at.x, at.y); }
    // A pressed button disables itself until its request is answered. If it is not pressed and no
    // handoff was made, a host refresh rebuilt the card between the aim and the click: aim again.
    const landed = () => dash.eval(`!!document.querySelector('#conv [data-continuity="handoff:local"]')?.disabled`).catch(() => false);
    const madeHandoff = () => s.ctl('continuity.handoffs').handoffs.some(h => h.predecessor === waiting.run.id);
    if (!(await until(async () => madeHandoff() || await landed(), Boolean, 3000, 150))) {
      s.note('Use a local model now: the click did not reach the button; aiming again', await dash.eval(`document.querySelector('#conv [data-continuity-card="waiting"]')?.textContent`).catch(e => e.message));
      const at = await s.webviewPoint(dash, '[data-continuity="handoff:local"]', { hit: 5000 }); await cdp.click(at.x, at.y);
    }
    const taken = await until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === waiting.run.id), Boolean, 60000, 300);
    const takenDone = taken && await waitStatus(taken.successor, /completed|failed/);
    if(!taken?.successor)throw Error('Manual local handoff did not admit a successor');
    dash = await agentChat(taken.successor);
    const shownNext = await dash.waitFor(`document.getElementById('title')?.textContent === 'Update the docs' && !!document.querySelector('#conv .switch-card[data-reason="owner"]') && !/Continued from|continues the work of another/.test(document.getElementById('conv')?.textContent || '')`, 20000).then(() => true, () => false);
    check('Use a local model now makes the handoff and shows the agent that took over', taken && taken.reason === 'user' && takenDone === 'completed' && shownNext, { taken, takenDone, shownNext });
    s.ctl('settings.set', { values: { enabled: true } });

    // ---- Back online (AC-93): 20 seconds steady, then Overseer switches the agent back, no question ----
    behave('ok', 'ok');
    network(ONLINE);
    await waitConn(/Online/);
    // The way back counts on the daemon's simulated clock (a fixture network): once it is seen
    // holding, 20 seconds are moved on at once.
    await until(() => s.ctl('continuity.test_clock', { advance_ms: 0 }).held[successor] !== undefined, Boolean, 30000, 200);
    s.ctl('continuity.test_clock', { advance_ms: 20000 });
    const backRun = await until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === successor)?.successor, Boolean, 60000, 300);
    const backDone = backRun && await waitStatus(backRun, /completed|failed/);
    // The predecessor and successor share a title. Select the exact run ID through the
    // extension host (a webview may no longer run overseer.selectRun: its command allowlist, c1b1b81a8).
    await cdp.command('Overseer: Talk to Overseer');
    await s.hostProbe.command('overseer.selectRun', [backRun]);
    dash = await agentChat(backRun);
    const back = await dash.waitFor(`(() => { const c = document.querySelector('#conv .switch-card[data-reason="back"]'); return c ? { line: c.querySelector('.switch-line')?.textContent.trim(), buttons: c.querySelectorAll('button').length } : null; })()`, 20000);
    check('back online, after 20 seconds steady Overseer switches the agent to Codex and says so with the account-switch card, with no buttons', back && /^Switched this agent to/.test(back.line) && !/back/.test(back.line) && back.buttons === 0, back);
    check('the side bar and the status bar say nothing about being offline any more', !(/offline/i.test((await sideMessage()) || '')) && /Connection: Online/.test((await connectionItem()).aria), { side: await sideMessage() });
    await s.screenshot('back-online-dark');
    const first = state(moved.run.id), resumed = backRun && state(backRun);
    const starts = fs.readFileSync(harnessLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(x => x.who === 'codex');
    const resume = starts[starts.length - 1];
    check('the switch back continues in Codex with the same task and files, in its own session', backDone === 'completed' && resumed.harness === 'codex-app' && resumed.workspace_id === first.workspace_id && resumed.native_id === first.native_id && resume.method === 'thread/resume' && resume.session === first.native_id, { backDone, session: first.native_id, method: resume?.method, resumed: resume?.session?.slice(0, 3) });
    await s.screenshot('switched-back-dark');
    // New Agent returns to the existing composer. Its unsent text must stay local.
    dash = await newAgent();
    const held = await dash.eval(`({
      text: document.getElementById('task').value,
      agent: document.querySelector('[data-chip="target"]').getAttribute('aria-label')
    })`);
    check('reconnecting keeps the second draft on the local agent', held.text === 'Keep direct local draft' && /OpenCode/.test(held.agent));
    await dash.eval(`(() => {
      const field = document.getElementById('task');
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    // Only the empty composer may return to the previous online default.
    const defaultAgent = await until(() => dash.eval(`(() => {
      const target = document.querySelector('[data-chip="target"]');
      return target?.checkVisibility() ? target.getAttribute('aria-label') : null;
    })()`), label => /Codex/.test(label || ''), 15000);
    check('back online, a new agent defaults to the online agent again, not the local one', /Codex/.test(defaultAgent || ''), defaultAgent);

    // ---- Persistent quota exhaustion (AC-280): it is not mislabeled as a connection problem ----
    s.ctl('settings.set', { values: { enabled: true, excludedProfiles: ['system-claude'], localFallbackEnabled: false } });
    behave('quota', 'ok');
    const quota = s.ctl('task.create', { repo, harness: 'codex', title: 'Wait for allowance', prompt: 'say quota recovery' });
    await waitStatus(quota.run.id, /waiting_for_connection/);
    await s.selectAgent('Wait for allowance');
    dash = await agentChat(quota.run.id);
    // A usage limit Continuity waits on is the turn's one limit card (d8ccfe389):
    // the reset and the choices that can work, waiting first and chosen, never a second waiting card beside it.
    const quotaWaiting = await dash.waitFor(`(() => { const c = document.querySelector('#conv .limit-none-free'); const choices = c ? [...c.querySelectorAll('.limit-choice')] : []; return choices.length >= 2 ? { title: c.querySelector('.error-head strong')?.textContent, choices: choices.map(b => b.querySelector('.limit-choice-label')?.textContent), disabled: choices.filter(b => b.disabled).length, selected: choices.filter(b => b.classList.contains('selected')).map(b => b.dataset.choice), waitCards: document.querySelectorAll('#conv [data-continuity-card="waiting"]').length } : null; })()`, 15000);
    const quotaRows = await until(() => s.agentRows(), rows => rows.some(r => /waiting for account allowance/.test(r.label || '')), 15000, 150);
    check('a quota wait is the one limit card, waiting for the reset first, with the other routes, and Needs you names account allowance', quotaWaiting && quotaWaiting.title === 'Usage limit reached' && /^Wait for the reset\|(Run it now on another account\|)?Use a local model$/.test(quotaWaiting.choices.join('|')) && quotaWaiting.disabled === 0 && quotaWaiting.selected.join() === 'wait' && quotaWaiting.waitCards === 0 && quotaRows.some(r => r.label === '1 agent waiting for account allowance'), { quotaWaiting, quotaRows });
    s.ctl('continuity.test_age', { run_id: quota.run.id, by_ms: 36 * 3600000 + 10000 });
    await waitStatus(quota.run.id, /^failed$/);
    const quotaBlocked = await dash.waitFor(`(() => { const c = document.querySelector('#conv [data-continuity-card="waiting"]'); return c?.querySelector('.cont-title')?.textContent === 'Agent cannot continue' ? { line: c.querySelector('.cont-line')?.textContent, actions: [...c.querySelectorAll('button')].map(b => b.textContent) } : null; })()`, 15000);
    const quotaBlockedRows = await until(() => s.agentRows(), rows => rows.some(r => r.label === 'Agent cannot continue' && /allow another account|enable a local model/.test(r.description || '')), 15000, 150);
    const quotaBlockedNeed = quotaBlockedRows.find(r => r.label === 'Agent cannot continue');
    check('exhausted quota names the cause and concrete account/local/retry actions in chat and Needs You', quotaBlocked && quotaBlocked.line === 'No allowed account or local model could continue for 36 hours. Your message is kept.' && quotaBlocked.actions.join('|') === 'Allowed accounts|Local models|Retry now|Stop' && !!quotaBlockedNeed, { quotaBlocked, quotaBlockedNeed });
    // This criterion-specific proof has a stable name rather than shifting every numbered Gate L
    // screenshot (and the durable evidence links) that follows it.
    const quotaShot = path.join(s.evidence, 'blocked-quota-dark.png');
    await s.cdp.screenshot(quotaShot);
    s.note('screenshot ' + path.relative(repoRoot, quotaShot));
    await s.checkWords('blocked-quota-dark');
    { const at = await s.webviewPoint(dash, '[data-continuity="stop"]'); await cdp.click(at.x, at.y); }
    await waitStatus(quota.run.id, /^interrupted$/);
    behave('ok', 'ok');
    s.ctl('settings.set', { values: { excludedProfiles: [], localFallbackEnabled: true } });

    // ---- The light theme: the same states ----
    await setTheme('Overseer Light');
    dash = await newAgent();
    { const at = await s.webviewPoint(dash, '[data-continuity="notice"] button.cont-head'); await cdp.click(at.x, at.y); }
    await dash.waitFor(`!!document.querySelector('#continuity-settings:popover-open')`, 10000);
    await auditLocalWidths('Overseer Light', dash);
    { const at = await s.webviewPoint(dash, '[aria-label="Close Continuity settings"]'); await cdp.click(at.x, at.y); }
    await dash.waitFor(`!document.querySelector('#continuity-settings:popover-open')`, 10000);
    await pickMenu('Codex', codexSignIn());
    network(OFFLINE);
    await waitConn(/Offline/);
    await dash.waitFor(`(() => { const n = document.querySelector('.view-composer .composer-note'); return n && /Offline/.test(n.textContent); })()`, 10000);
    await s.screenshot('offline-composer-light');
    { const at = await s.webviewPoint(dash, '[data-chip="target"]'); await cdp.click(at.x, at.y); await delay(400); await dash.waitFor(`!!document.querySelector('.menu')`, 5000); await dash.eval(`[...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'OpenCode')?.click()`); }
    await s.screenshot('agent-menu-local-light');
    await cdp.key('Escape'); await delay(200);
    s.ctl('settings.set', { values: { enabled: false } });
    behave('network', 'ok');
    const waiting2 = s.ctl('task.create', { repo, harness: 'codex', title: 'Tidy the tests', prompt: 'write tidy.txt later; say done' });
    await waitStatus(waiting2.run.id, /waiting_for_connection/);
    await s.selectAgent('Tidy the tests');
    dash = await agentChat(waiting2.run.id);
    await dash.waitFor(`!!document.querySelector('#conv [data-continuity-card="waiting"]')`,15000);
    await s.screenshot('waiting-light');
    await s.selectAgent('Rename the helpers');
    dash = await agentChat(backRun);
    await s.screenshot('transition-light');
    // A stock theme, and the text budget: the side bar with its offline line, the chat with a waiting card.
    await setTheme('Default Dark Modern');
    await s.selectAgent('Tidy the tests');
    dash = await agentChat(waiting2.run.id);
    await dash.waitFor(`!!document.querySelector('#conv [data-continuity-card="waiting"]')`,15000);
    await s.screenshot('waiting-default-dark');
    const chatAudit = await dash.eval(auditExpression({ root: '#agent-chat-view' }));
    const sideAudit = await cdp.evalWorkbench(auditExpression({ root: '.sidebar', exclude: ['.pane:has(.pane-header[aria-label*="Accounts"])', '.pane:has(.pane-header[aria-label*="Search"])'], nativeHover: true }));
    const sideLine = (await sideMessage()) || '';
    const waitingRow = ((await s.agentRows()).find(r => /waiting for a connection/.test(r.label || '')) || {}).label || '';
    result.textBudget = { chat: { chars: chatAudit.chars, longRuns: chatAudit.longRuns, overflow: chatAudit.overflow.length, unnamed: chatAudit.unnamed.length }, agents: { chars: sideAudit.chars, overflow: sideAudit.overflow.length, offlineLine: sideLine.length, waitingRow: waitingRow.length, rows: (await s.agentRows()).length } };
    check('offline, no view overflows sideways, no unbroken run over 80 characters outside code, every icon-only control has a name', chatAudit.overflow.length === 0 && chatAudit.longRuns.length === 0 && chatAudit.unnamed.length === 0 && sideAudit.overflow.length === 0, result.textBudget);
    check('the text budget: the chat with a waiting card stays under Gate J\'s chat budget (1050 characters); what Continuity adds to the side bar is one line under 80 characters and one row under 40', chatAudit.chars <= 1050 && sideLine.length > 0 && sideLine.length <= 80 && waitingRow.length > 0 && waitingRow.length <= 40, result.textBudget);
    s.ctl('settings.set', { values: { enabled: true } });
    s.ctl('run.interrupt', { run_id: waiting2.run.id });
    network(ONLINE); behave('ok', 'ok');

    // ---- The persistent settings are still available after a reload ----
    cdp = await s.reload();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'Overseer activation after reload');
    await s.editorView();
    await cdp.focusWorkbench();
    await cdp.key('n', process.platform === 'darwin' ? { meta: true, alt: true } : { ctrl: true, alt: true });
    dash = await s.editorView(`document.body.dataset.mode === 'composer' &&
      document.querySelector('.view-composer:not([hidden]) .composer.big')?.dataset.target === 'agent'`);
    const again = await until(() => dash.eval(`!!document.querySelector('[data-continuity="notice"]')`), Boolean, 15000);
    check('after a reload Continuity remains available', again === true, { again });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    // Keep the stable evidence paths linked by the existing AC records. The four
    // responsive checklist captures above intentionally add new numbered shots,
    // so copy the corresponding current captures back to their historical names.
    for (const [legacy, current] of [
      ['02-agent-menu-local-dark.png', '06-agent-menu-local-dark.png'],
      ['03-offline-composer-dark.png', '07-offline-composer-dark.png'],
      ['04-local-run-dark.png', '08-local-run-dark.png'],
      ['05-transition-successor-dark.png', '09-transition-successor-dark.png'],
      ['06-transition-predecessor-dark.png', '10-transition-predecessor-dark.png'],
      ['07-waiting-dark.png', '11-waiting-dark.png'],
      ['08-grid-waiting-dark.png', '12-grid-waiting-dark.png'],
      ['09-back-online-dark.png', '14-back-online-dark.png'],
      ['10-switched-back-dark.png', '15-switched-back-dark.png'],
      ['11-offline-composer-light.png', '20-offline-composer-light.png'],
      ['12-agent-menu-local-light.png', '21-agent-menu-local-light.png'],
      ['13-waiting-light.png', '22-waiting-light.png'],
      ['14-transition-light.png', '23-transition-light.png'],
      ['15-waiting-default-dark.png', '24-waiting-default-dark.png'],
    ]) {
      const source = path.join(s.evidence, current);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(s.evidence, legacy));
    }
    // AC-294 links the light theme's 360 px local fallback at its first number; keep it there.
    const light360 = fs.readdirSync(s.evidence).find(f => /^\d+-local-fallback-light-360\.png$/.test(f) && f !== '15-local-fallback-light-360.png');
    if (light360) fs.copyFileSync(path.join(s.evidence, light360), path.join(s.evidence, '15-local-fallback-light-360.png'));
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    ollama.kill();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
