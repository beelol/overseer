// Packaged-UI scenario for phone access on the Mac (Gate N): AC-116 (the switch),
// AC-117 (Pair a Phone: the code and the owner's confirmation), AC-119 (the Devices list, scope,
// rename, revoke: in the standalone app it is the lower half of the Phone Access window) and the Mac's side of AC-129 (the switch for notifications to every phone, and no
// notification about the agent the window is showing). What the daemon sent or held back is read
// from its own record (its "push" events); payloads go to a folder of the scenario
// (OVERSEER_TEST_PUSH_DIR), never to Apple or to a phone.
//
// The real packaged extension and a real daemon, in an isolated profile and OVERSEER_HOME. The
// daemon advertises nothing on the network (OVERSEER_GATEWAY_MDNS=off) and listens on a port of
// its own, so the owner's daemon and the default port are never touched. The phone is the
// reference phone in test/ui/ref-phone.js: it does the real pairing handshake
// (Noise_IKpsk1_25519_ChaChaPoly_SHA256 over a WebSocket) and holds a real session.
//
// The QR code is checked three ways: the modules drawn in the panel (read from the SVG in the
// page) are read back by test/ui/qr-decode.js, which shares no code with the encoder; the
// screenshot of each theme is read by the Mac's own reader (Vision, test/ui/qr-vision.swift); and
// both must give the code shown as text, character for character.
//
// The Copy button is not pressed: it would replace what the owner has on the clipboard.
// Accounts come from the SYNTHETIC account CLI (fixtures/fake-harness/account-cli.js) with an
// empty desktop home, so no real login is read or shown.
// This scenario turns phone access on and off itself and checks it starts off: the suite-wide
// OVERSEER_TEST_PHONE_ACCESS=on (which turns it on before every other scenario) does not apply here.
// EXCLUSIVE: asserts Turn On Phone Access from the real command palette ({ palette: true }) and types a new name into the Phone Access window, which loses its focus when another window takes it.
if (process.env.OVERSEER_TEST_PHONE_ACCESS === 'on') {
  console.log('note: this scenario switches phone access itself; the suite-wide setting on does not apply');
  delete process.env.OVERSEER_TEST_PHONE_ACCESS;
}
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot, newAgentEnabled } = require('./harness');
const { auditExpression } = require('./audit');
const { Phone, parseCode, fingerprint, refused, freePort } = require('./ref-phone');
const { decode } = require('./qr-decode');
const { qrFromPath } = require('../../extension/src/phone-text');

const THEMES = ['Overseer Dark', 'Overseer Light', 'Dark Modern'];
const PAIRING_WINDOW_MS = 22000;
const CONFIRM_WAIT_MS = 12000;
const SOURCES = ['extension/media/pairing.css', 'extension/media/pairing.js', 'extension/src/phone-access.js', 'extension/src/phone-text.js'];

/** The same rule as scenario-theme.js: theme tokens, never a colour of our own. */
function lint() {
  const hits = [];
  for (const f of SOURCES) {
    fs.readFileSync(path.join(repoRoot, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      for (const m of line.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|\b(?:white|black)\b(?=\s*[;}])/g)) hits.push(`${f}:${i + 1}: ${m[0]}`);
    });
  }
  const css = fs.readFileSync(path.join(repoRoot, 'extension/media/pairing.css'), 'utf8');
  const vars = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map(m => m[1]);
  const tokens = fs.readFileSync(path.join(repoRoot, 'extension/media/tokens.css'), 'utf8');
  const foreign = [...new Set(vars)].filter(v => !tokens.includes(v + ':') && !/^--qr-/.test(v));
  return { files: SOURCES.length, hits, foreign };
}

(async () => {
  const s = new Session('phone-access');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const phones = [];
  let vision;
  try {
    const l = lint();
    check('the pairing panel and phone access sources use theme tokens only (no colours of their own)', l.hits.length === 0 && l.foreign.length === 0, l);

    // The Mac's own QR reader, built for this run (skipped, and said so, where there is no Swift).
    const tool = path.join(s.root, 'qr-vision');
    const built = cp.spawnSync('swiftc', ['-O', path.join(__dirname, 'qr-vision.swift'), '-o', tool], { encoding: 'utf8' });
    if (built.status === 0) vision = file => { const r = cp.spawnSync(tool, [file], { encoding: 'utf8' }); try { return JSON.parse(r.stdout).codes || []; } catch { return []; } };
    else s.note('no Swift compiler: screenshots are not read by the Mac\'s QR reader', (built.stderr || '').slice(0, 200));

    const port = await freePort();
    const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
    const sys = path.join(s.root, 'desktop-home');
    const pushed = path.join(s.root, 'pushed');
    fs.mkdirSync(sys, { recursive: true });
    fs.mkdirSync(pushed, { recursive: true });
    const repo = makeRepo(path.join(s.root, 'phone-demo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': THEMES[0], 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'window.titleBarStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_GATEWAY_MDNS: 'off', OVERSEER_GATEWAY_PORT: String(port), OVERSEER_TEST_PAIRING_WINDOW_MS: String(PAIRING_WINDOW_MS), OVERSEER_TEST_CONFIRM_WAIT_MS: String(CONFIRM_WAIT_MS),
      OVERSEER_TEST_PUSH_DIR: pushed, OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    // ---------------------------------------------------------------- helpers
    const status = () => s.ctl('gateway.status');
    const devices = () => s.ctl('gateway.devices').devices.filter(d => !d.revoked_ms);
    const events = kind => s.ctl('events.list', { limit: 5000 }).events.filter(e => e.kind === kind);
    const bar = () => cdp.evalWorkbench(`(() => { const e = [...document.querySelectorAll('.statusbar-item')].find(e => /^Phone access (?:on|off)/i.test(e.getAttribute('aria-label') || e.querySelector('a')?.getAttribute('aria-label') || '')); if (!e) return null; const a = e.querySelector('a') || e; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
      const other = [...document.querySelectorAll('.statusbar-item')].find(o => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(o.textContent));
      return { text: e.textContent.trim(), aria: e.getAttribute('aria-label') || a.getAttribute('aria-label'), icon: (e.querySelector('.codicon')?.className.match(/codicon-([a-z-]+)/) || [])[1], x: r.left + r.width / 2, y: r.top + r.height / 2,
        background: cs.backgroundColor, color: getComputedStyle(a).color, otherColor: other ? getComputedStyle(other.querySelector('a') || other).color : null, otherBackground: other ? getComputedStyle(other).backgroundColor : null,
        afterOverseer: other ? r.left > other.getBoundingClientRect().left : null, classes: e.className }; })()`);
    // Status bar items that arrive late (the branch, Chat, the standalone app's Windows) move the
    // phone item: click where it is once two readings agree, never where it was at a screenshot.
    const clickBar = async () => { let a = await bar(); for (let i = 0; i < 25; i++) { await delay(200); const b = await bar(); if (a && b && a.x === b.x && a.y === b.y) break; a = b; } await cdp.click(a.x, a.y); };
    const barSays = async (re, ms = 15000) => { for (let t = 0; t < ms; t += 200) { const b = await bar(); if (b && re.test(b.text)) return b; await delay(200); } return bar(); };
    const quietMessage = (re, ms = 10000) => cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].map(e => e.textContent.trim()).find(t => ${re}.test(t)) || null`, ms).catch(() => null);
    const toasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast')].map(t => t.innerText)`);
    // The standalone app shows Pair a Phone in a tool window of its own, and its confirmations can be in
    // that window or the main one: each helper looks in the main window, then in the Pair a Phone window.
    const inPair = fn => s.inToolWindow(/Phone Access/, fn, 2000);
    const dialogExpr = re => `(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d${re ? ' || !' + re + '.test(d.innerText)' : ''}) return null; return { text: d.innerText, message: d.querySelector('.dialog-message-text')?.innerText || '', detail: d.querySelector('.dialog-message-detail')?.innerText || '', buttons: [...d.querySelectorAll('.monaco-button')].map(b => b.textContent.trim()) }; })()`;
    const dialogWhere = async re => { const main = await cdp.evalWorkbench(dialogExpr(re)); if (main) return { main: true, d: main }; const tool = await inPair(c => c.evalWorkbench(dialogExpr(re))).catch(() => null); return tool ? { main: false, d: tool } : null; };
    const dialogState = async () => (await dialogWhere())?.d || null;
    const waitDialog = async (re, ms = 20000) => { const got = await until(() => dialogWhere(re), Boolean, ms, 200); if (!got) throw Error('Timed out waiting for dialog ' + re); return got.d; };
    const press = async button => {
      const at = await until(() => dialogWhere(), Boolean, 20000, 200);
      if (!at) throw Error('Timed out waiting for button ' + button);
      const run = fn => at.main ? fn(cdp) : inPair(fn);
      await run(async c => {
        const b = await c.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; const b = [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(button)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'button ' + button);
        await c.click(b.x, b.y);
        await c.waitFor(`!document.querySelector('.monaco-dialog-box')`, 10000, 'dialog closed');
      });
      await delay(400);
    };
    const panel = () => cdp.webview(`!!document.querySelector('[data-audit-view="pairing"]') && document.body.dataset.ready === '1'`, 30000);
    const panelState = frame => frame.eval(`(() => { const $ = id => document.getElementById(id); const svg = document.querySelector('#qr svg'); const vis = e => !!e && e.checkVisibility();
      const cs = sel => { const e = document.querySelector(sel); return e ? getComputedStyle(e).fill : null; };
      return { phase: document.querySelector('main').dataset.phase, title: document.querySelector('h1').textContent, mac: $('mac').textContent, code: $('code').textContent, groups: [...document.querySelectorAll('#code .group')].map(g => g.textContent),
        left: $('left').textContent, steps: [...document.querySelectorAll('.steps li')].map(li => li.textContent), d: svg?.querySelector('path')?.getAttribute('d') || '', side: Number(svg?.dataset.side || 0), quiet: Number(svg?.dataset.quiet || 0),
        qr: (() => { const q = $('qr').getBoundingClientRect(); return { w: Math.round(q.width), h: Math.round(q.height), shown: vis($('qr')) && !!svg }; })(), paper: cs('.qr-paper'), ink: cs('.qr-ink'),
        copy: vis($('copy')) ? { text: $('copy').textContent.trim(), name: $('copy').getAttribute('aria-label') || $('copy').textContent.trim() } : null,
        over: vis($('over')) ? $('over-text').textContent : '', newCode: vis($('new')) ? $('new').textContent.trim() : '', done: vis($('done')) ? $('done').textContent.trim() : '', selectable: getComputedStyle($('code')).userSelect }; })()`);
    const panelPhase = async (frame, phase, ms = 20000) => { await frame.waitFor(`document.querySelector('main').dataset.phase === ${JSON.stringify(phase)}`, ms); return panelState(frame); };
    const clickIn = async (frame, selector) => { await inPair(async c => { const p = await s.webviewPoint(frame, selector); await c.click(p.x, p.y); }); await delay(300); };
    const luminance = rgb => { const m = String(rgb).match(/[\d.]+/g)?.map(Number) || [0, 0, 0]; const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
    const setTheme = async (theme, frame) => {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (settings['workbench.colorTheme'] !== theme) {
        const workbenchClass = () => cdp.evalWorkbench("document.querySelector('.monaco-workbench')?.className");
        const previous = await workbenchClass();
        settings['workbench.colorTheme'] = theme;
        fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
        await cdp.waitFor(`(() => { const value = document.querySelector('.monaco-workbench')?.className; return !!value && value !== ${JSON.stringify(previous)}; })()`, 15000, theme);
      }
      if (frame) await frame.waitFor(`document.body.dataset.vscodeThemeName?.replace(/^Default /, '') === ${JSON.stringify(theme.replace(/^Default /, ''))}`, 15000);
    };
    const slug = t => t.replace(/\s+/g, '-').toLowerCase();
    // The Phone Access window's lower half: the paired phones (AC-119), read from the page.
    const listState = f => f.eval(`(() => { const $ = id => document.getElementById(id); const vis = e => !!e && e.checkVisibility();
      const order = [...document.querySelectorAll('main > section')].filter(vis).map(e => e.id);
      return { order, access: { state: $('access').dataset.state, title: $('access-title').textContent, detail: $('access-detail').textContent, toggle: vis($('access-toggle')) ? $('access-toggle').textContent : null },
        heading: $('devices-h').textContent, count: $('devices-count').textContent, empty: vis($('devices-empty')) ? $('devices-empty').textContent.trim() : null, pair: vis($('pair')) ? $('pair').textContent.trim() : null,
        rows: [...document.querySelectorAll('#device-list .device')].map(c => ({ id: c.dataset.deviceId, name: (c.querySelector('.device-name') || c.querySelector('.rename-input'))?.textContent.trim() || c.querySelector('.rename-input')?.value,
          presence: c.querySelector('.presence').textContent, platform: c.querySelector('.platform').textContent, connected: c.dataset.connected === '1', aria: c.getAttribute('aria-label'),
          scope: c.querySelector('.scope-option[aria-checked="true"]')?.textContent.trim(), scopes: [...c.querySelectorAll('.scope-option')].map(b => b.textContent.trim()),
          details: Object.fromEntries([...c.querySelectorAll('.detail')].map(d => [d.dataset.detail, d.querySelector('dd').textContent])),
          actions: [...c.querySelectorAll('[data-action]')].map(b => b.getAttribute('aria-label')) })) }; })()`);
    const waitList = async (test, ms = 15000) => { let l; for (let t = 0; t < ms; t += 250) { l = await listState(frame).catch(() => null); if (l && test(l)) return l; await delay(250); } return l; };
    const card = id => `#device-list .device[data-device-id="${id}"]`;
    /** Clicks an element of the Phone Access window, scrolled into view first (the list is below Pair a Phone). */
    const tap = async selector => { await frame.eval(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`); await delay(150); await clickIn(frame, selector); };
    /** Show Devices: the Phone Access window, with no code. */
    const showDevices = async () => { await cdp.command('Overseer: Show Devices'); frame = await panel(); return frame; };
    // A private-runtime daemon (the standalone app's, or VS Code's private reference) is a dev
    // instance: the phone names it, as the phone app does from its pairing.
    const instance = s.baseEnv().OVERSEER_INSTANCE || undefined;
    const phone = (name, platform) => { const p = new Phone({ name, platform, instance }); phones.push(p); return p; };
    // Fixture agents (a shell that waits, then ends) and the daemon's record of what it told the phones.
    const agent = (title, seconds) => s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', `sleep ${seconds}; echo done`], prompt: '', title, workspace_mode: 'worktree' }).run.id;
    const told = async (run, name, ms = 40000) => { for (let t = 0; t < ms; t += 300) { const e = events('push').find(e => e.run_id === run && e.payload.name === name); if (e) return e.payload; await delay(300); } return null; };
    const payloads = () => fs.readdirSync(pushed).map(f => JSON.parse(fs.readFileSync(path.join(pushed, f), 'utf8')));
    /** What the extension wrote to its log (the Overseer output channel). */
    const logText = () => { const out = []; const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else if (/Overseer\.log$/.test(e.name)) out.push(fs.readFileSync(f, 'utf8')); } }; try { walk(path.join(s.profile, 'logs')); } catch {} return out.join('\n'); };
    const logged = async (text, ms = 15000) => { for (let t = 0; t < ms; t += 300) { if (logText().includes(text)) return true; await delay(300); } return false; };
    const readCode = state => { const rows = qrFromPath(state.d, state.side, state.quiet).rows; return decode(rows); };

    // ---------------------------------------------------------------- 1. off, and nothing listens
    const off = await barSays(/Phone access off/);
    const st0 = status();
    check('1. the status bar says "Phone access off", with a phone icon and an accessible name', !!off && off.text === 'Phone access off' && off.icon === 'device-mobile' && /Phone access off/.test(off.aria || ''), off);
    check('1. off is quiet: the item has no colour of its own (same colours as the Overseer item beside it)', !!off && off.color === off.otherColor && off.background === off.otherBackground && off.afterOverseer === true && !/(warning|error|prominent)-kind/.test(off.classes), off);
    check('1. phone access is off in the daemon and nothing listens on its port', st0.enabled === false && st0.port === null && await refused(port), { enabled: st0.enabled, port: st0.port, configured: st0.settings.port, refused: await refused(port) });
    await s.screenshot('status-bar-off');

    // The status bar item opens the actions that make sense now.
    await clickBar();
    await cdp.waitQuickTitle('Phone access: off');
    const menuOff = (await cdp.quickInputState()).rows;
    await s.screenshot('status-bar-menu-off');
    await cdp.key('Escape'); await delay(400);
    check('1. clicking it offers Turn On, Pair a Phone, Show Devices and the notifications switch (not Turn Off)', menuOff.some(r => /Turn On Phone Access/.test(r)) && menuOff.some(r => /Pair a Phone/.test(r)) && menuOff.some(r => /Show Devices/.test(r)) && menuOff.some(r => /Turn Off Notifications to Phones/.test(r)) && !menuOff.some(r => /Turn Off Phone Access/.test(r)), menuOff);

    // ---------------------------------------------------------------- 2. turn it on
    await cdp.command('Overseer: Turn On Phone Access', { palette: true });
    const on = await barSays(/Phone access on/);
    const st1 = status();
    check('2. Turn On Phone Access from the command palette: the status bar says "Phone access on"', !!on && on.text === 'Phone access on' && /Phone access on, no phone connected/.test(on.aria || ''), on);
    check('2. the daemon says phone access is on, and its port listens', st1.enabled === true && st1.port === port && !(await refused(port)), { enabled: st1.enabled, port: st1.port });
    check('2. on has no colour of its own either', on.color === on.otherColor && on.background === on.otherBackground, on);
    await s.screenshot('status-bar-on');
    await clickBar();
    await cdp.waitQuickTitle('Phone access: on');
    const menuOn = (await cdp.quickInputState()).rows;
    await cdp.key('Escape'); await delay(400);
    check('2. now the menu offers Turn Off, and no longer Turn On', menuOn.some(r => /Turn Off Phone Access/.test(r)) && !menuOn.some(r => /Turn On Phone Access/.test(r)) && menuOn.some(r => /Pair a Phone/.test(r)), menuOn);

    // ---------------------------------------------------------------- 3. Pair a Phone: the code
    await cdp.command('Overseer: Pair a Phone');
    let frame = await panel();
    const first = await panelPhase(frame, 'open');
    const opened = Date.now();
    const parsed = parseCode(first.code);
    check('3. Pair a Phone shows the code as text: it starts with OVSR1-, names this Mac\'s key and port', first.code.startsWith('OVSR1-') && parsed.port === port && fingerprint(parsed.gatewayPublic) === st1.fingerprint && parsed.addresses.includes('127.0.0.1'), { code: first.code, port: parsed.port, addresses: parsed.addresses, key: fingerprint(parsed.gatewayPublic) });
    check('3. the text is the code, character for character, in groups for the eye, and can be selected', first.groups.join('') === first.code && first.groups[0] === 'OVSR1-' && first.groups.slice(1, -1).every(g => g.length === 4) && first.selectable === 'all', { groups: first.groups.length, selectable: first.selectable });
    let read; try { read = readCode(first); } catch (error) { read = { error: error.message }; }
    check('3. the QR code drawn in the panel reads back as exactly the code shown as text', read.text === first.code, { version: read.version, level: read.level, mask: read.mask, modules: first.side - 2 * first.quiet, quiet: first.quiet, error: read.error });
    check('3. the panel shows the Mac\'s name, three numbered steps, the time left and a Copy button', first.mac === `With ${st1.name}` && first.steps.length === 3 && /^Works once, for 0:(?:1[7-9]|2[0-2]) more\.$/.test(first.left) && first.copy?.text === 'Copy' && first.qr.shown && first.qr.w >= 200 && first.qr.w === first.qr.h, { mac: first.mac, steps: first.steps, left: first.left, copy: first.copy, qr: first.qr });
    const later = await until(() => panelState(frame), state => state?.left.startsWith('Works once, for ') && state.left < first.left, 5000);
    check('3. the time left counts down', later.left !== first.left && later.left < first.left, { first: first.left, later: later.left });
    const pairingNow = status().pairing;
    check('3. the daemon has pairing open, for this code only', pairingNow?.open === true && pairingNow.waiting.length === 0, pairingNow);

    fs.writeFileSync(path.join(s.evidence, 'qr.json'), JSON.stringify({ note: `A pairing code of the scenario's own daemon; it worked once, for ${PAIRING_WINDOW_MS / 1000} seconds.`, code: first.code, read, modules: qrFromPath(first.d, first.side, first.quiet).rows.map(r => r.map(v => (v ? '#' : '.')).join('')) }, null, 2));
    const themed = {};
    for (const theme of THEMES) {
      await setTheme(theme, frame);
      const st = await panelState(frame);
      // The standalone app shows Pair a Phone in a tool window of its own: the screenshot is of that window.
      const file = await s.inToolWindow(/Phone Access/, () => s.screenshot(`pair-a-phone-${slug(theme)}`), 3000);
      const audit = await frame.eval(auditExpression({ root: '[data-audit-view="pairing"]' }));
      const seen = vision ? vision(file) : null;
      themed[theme] = { paper: st.paper, ink: st.ink, contrast: Number(((Math.max(luminance(st.paper), luminance(st.ink)) + 0.05) / (Math.min(luminance(st.paper), luminance(st.ink)) + 0.05)).toFixed(2)), darkOnLight: luminance(st.ink) < luminance(st.paper), audit: { chars: audit.chars, overflow: audit.overflow, unnamed: audit.unnamed, longRuns: audit.longRuns }, camera: seen };
    }
    result.themes = themed;
    check('3. in Overseer Dark, Overseer Light and a stock theme the code is dark on light, from the theme\'s own colours', Object.values(themed).every(t => t.darkOnLight && t.contrast >= 7), Object.fromEntries(Object.entries(themed).map(([k, v]) => [k, { paper: v.paper, ink: v.ink, contrast: v.contrast }])));
    check('3. in each theme: nothing overflows, no long unbroken text, every icon-only control is named', Object.values(themed).every(t => t.audit.overflow.length === 0 && t.audit.unnamed.length === 0 && t.audit.longRuns.length === 0), Object.fromEntries(Object.entries(themed).map(([k, v]) => [k, v.audit])));
    if (vision) check('3. the Mac\'s own QR reader reads the screenshot of each theme as exactly the code', Object.values(themed).every(t => t.camera.length === 1 && t.camera[0] === first.code), Object.fromEntries(Object.entries(themed).map(([k, v]) => [k, v.camera.map(c => c === first.code)])));
    else result.skipped = ['the Mac\'s QR reader (no Swift compiler)'];
    await setTheme(THEMES[0], frame);

    // Keep a real expiration, with a shorter window that leaves time for the QR captures.
    const expired = await panelPhase(frame, 'over', PAIRING_WINDOW_MS + 5000);
    const took = Date.now() - opened;
    check('3. when its time is over the panel says the code has expired and offers "New code"', expired.over === 'This code has expired.' && expired.newCode === 'New code' && !expired.qr.shown && expired.code === '' && took >= PAIRING_WINDOW_MS - 1500, { over: expired.over, newCode: expired.newCode, afterMs: took });
    await s.screenshot('pair-a-phone-expired');
    const late = phone('Late Phone', 'ios');
    const lateAnswer = await late.pair(first.code, { wait: 6000 }).then(() => 'paired', e => e.message);
    check('3. an expired code pairs nothing', lateAnswer !== 'paired' && devices().length === 0 && !(await dialogState()), { lateAnswer });

    // ---------------------------------------------------------------- 4 and 5. a phone asks; the owner pairs it
    await clickIn(frame, '#new');
    const second = await panelPhase(frame, 'open');
    check('4. New code shows another code, and its QR code reads back as that code', second.code !== first.code && second.code.startsWith('OVSR1-') && readCode(second).text === second.code, { changed: second.code !== first.code });
    const iphone = phone("Alex's iPhone", 'ios');
    const asking = iphone.pair(second.code);
    asking.catch(() => {});
    const question = await waitDialog('/Pair "Alex\'s iPhone"\\?/');
    const key = fingerprint(iphone.keys.public).replace(/(.{4})(?=.)/g, '$1 ');
    check('4. the Mac asks: Pair "Alex\'s iPhone"? with the platform, the address and the phone\'s key', /^Pair "Alex's iPhone"\?$/.test(question.message.trim()) && question.detail.includes('iPhone · 127.0.0.1') && question.detail.includes(`Key ${key}`), question);
    check('4. the choices are Pair and Don\'t Pair', JSON.stringify([...question.buttons].sort()) === JSON.stringify(["Don't Pair", 'Pair']), question.buttons);
    const waiting = await panelPhase(frame, 'waiting');
    check('4. the panel says the phone is asking, and no longer shows the used code', /"Alex's iPhone" is asking to pair/.test(waiting.over) && !waiting.qr.shown && waiting.code === '', waiting.over);
    check('4. nothing is paired before the owner answers', devices().length === 0 && status().pairing?.waiting?.[0]?.name === "Alex's iPhone", status().pairing);
    await s.screenshot('pair-confirmation');
    await press('Pair');
    const hello = await Promise.race([asking, delay(10000).then(() => ({ error: 'no answer' }))]).catch(e => ({ error: e.message }));
    iphone.keepAlive(8000);
    check('5. after Pair the phone\'s handshake completes: it has its device id and full control', !!hello.device && hello.scope === 'full' && hello.gateway === st1.name && hello.fingerprint === st1.fingerprint, hello);
    const pairedPanel = await panelPhase(frame, 'paired');
    check('5. the panel says it is paired, with Done and Pair Another Phone', pairedPanel.over === 'Paired with "Alex\'s iPhone".' && pairedPanel.done === 'Done' && pairedPanel.newCode === 'Pair Another Phone', pairedPanel);
    const one = await barSays(/^1 phone$/);
    check('5. the status bar says "1 phone"', one?.text === '1 phone' && /Phone access on, 1 phone connected/.test(one.aria || ''), one);
    // AC-119 in the standalone app: the paired phones are the lower half of this same window.
    let list = await waitList(l => l.rows.some(r => r.name === "Alex's iPhone"));
    check('5. the Phone Access window lists paired phones under Pair a Phone, and says phone access is on, on the local network', JSON.stringify(list?.order) === JSON.stringify(['access', 'pairing', 'devices']) && list.heading === 'Paired phones' && list.count === '1' && list.access.title === 'Phone access: On' && list.access.detail === `On the local network, port ${port}. 1 phone connected.` && list.access.toggle === 'Turn Off', list && { order: list.order, access: list.access, heading: list.heading, count: list.count });
    const row = list?.rows.find(r => r.name === "Alex's iPhone");
    check('5. the phone is listed as connected, an iPhone, with Full control', !!row && row.id === hello.device && row.connected && row.presence === 'connected' && row.platform === 'iPhone' && row.scope === 'Full control' && /Alex's iPhone, iPhone, connected, Full control/.test(row.aria || ''), row);
    // Its details: what AC-119 lists (platform, paired time, last seen, address) and its key.
    const details = row?.details || {};
    check('5. the row shows when the phone was paired, when it was last seen, its address, its key and its app', /^Overseer /.test(details.App || '') && !details.Phone && !details.Scope && !!details.Paired && details['Last seen'] === 'connected now' && details.Address === '127.0.0.1' && details.Key === key, details);
    check('5. the row offers its scope (Full control, Watch only), Rename… and Revoke…, each named', JSON.stringify(row?.scopes) === JSON.stringify(['Full control', 'Watch only']) && JSON.stringify(row?.actions) === JSON.stringify(["Rename Alex's iPhone…", "Revoke Alex's iPhone…"]), { scopes: row?.scopes, actions: row?.actions });
    const fit = await frame.eval(auditExpression({ root: '[data-audit-view="pairing"]' }));
    check('5. the whole window fits: nothing overflows, no long unbroken text, every control is named', fit.overflow.length === 0 && fit.unnamed.length === 0 && fit.longRuns.length === 0, { overflow: fit.overflow, unnamed: fit.unnamed, longRuns: fit.longRuns });
    // Show Devices while the window is open brings it forward: the same window, no new code.
    const opensBefore = events('pairing_opened').length;
    await cdp.command('Overseer: Show Devices'); await delay(800);
    const same = await panelState(frame).catch(error => ({ error: error.message }));
    check('5. Show Devices brings this same window forward and makes no new code', same.phase === 'paired' && events('pairing_opened').length === opensBefore, { phase: same.phase, error: same.error });
    await s.inToolWindow(/Phone Access/, async () => { await frame.eval(`document.getElementById('devices').scrollIntoView({ block: 'end' })`); await delay(200); await s.screenshot('devices-connected'); }, 3000);
    await frame.eval('scrollTo(0, 0)');

    // ---------------------------------------------------------------- 6. a phone the owner does not pair
    await clickIn(frame, '#new');
    const third = await panelPhase(frame, 'open');
    const stranger = phone('Unknown Pixel', 'android');
    const refusedPairing = stranger.pair(third.code).then(() => 'paired', e => e.message);
    const q2 = await waitDialog('/Pair "Unknown Pixel"\\?/');
    await s.screenshot('pair-confirmation-second-phone');
    await press("Don't Pair");
    const answer2 = await refusedPairing;
    const declined = await panelPhase(frame, 'over');
    check('6. Don\'t Pair: the second phone gets no answer, and nothing is added', answer2 !== 'paired' && q2.detail.includes('Android phone · 127.0.0.1') && devices().length === 1 && !(await listState(frame)).rows.some(r => r.name === 'Unknown Pixel'), { answer2, devices: devices().map(d => d.name) });
    check('6. the panel says the phone was not paired and offers a new code', declined.over === '"Unknown Pixel" was not paired.' && declined.newCode === 'New code', declined.over);
    await s.screenshot('pair-declined');

    // One answer wins: the owner answers somewhere else (another window, the terminal) while this question is open.
    await clickIn(frame, '#new');
    const fourth = await panelPhase(frame, 'open');
    const tablet = phone('Spare Phone', 'android');
    const elsewhere = tablet.pair(fourth.code);
    elsewhere.catch(() => {});
    await waitDialog('/Pair "Spare Phone"\\?/');
    const request = status().pairing.waiting[0].request;
    s.ctl('gateway.pair_confirm', { request, accept: true });
    const hello3 = await Promise.race([elsewhere, delay(10000).then(() => ({ error: 'no answer' }))]).catch(e => ({ error: e.message }));
    tablet.keepAlive(8000);
    await barSays(/^2 phones$/);
    await press('Pair');
    const quiet1 = await quietMessage('/no longer waiting to pair/');
    const errors1 = (await toasts()).filter(t => /Overseer:|no phone is waiting/i.test(t));
    check('6. answered elsewhere first: this window\'s answer is taken quietly (no error), and the phone is paired once', !!hello3.device && !!quiet1 && errors1.length === 0 && devices().filter(d => d.name === 'Spare Phone').length === 1 && devices().length === 2, { quiet1, errors1, devices: devices().map(d => d.name) });
    const two = await barSays(/^2 phones$/);
    check('6. the status bar says "2 phones"', two?.text === '2 phones', two);

    // A phone nobody answers: it stops waiting (12 seconds in this scenario; a minute for the owner).
    const panelNow = await panelPhase(frame, 'paired');
    // Done goes back to the start of the window (no code); the list below holds both phones.
    await clickIn(frame, '#done');
    const idle = await panelPhase(frame, 'idle');
    list = await waitList(l => l.rows.length === 2);
    check('6. Done leaves the window open with no code and Pair a Phone; both phones are listed, connected first', idle.newCode === '' && !idle.qr.shown && (await listState(frame)).pair === 'Pair a Phone' && list.count === '2' && list.rows.every(r => r.connected) && status().pairing === null, { rows: list.rows.map(r => [r.name, r.presence, r.scope]), pairing: status().pairing });
    // What the owner judges the look by: the window with two phones, in each Overseer theme.
    const DEVICE_THEMES = ['Overseer Dark', 'Overseer Light', 'Overseer'];
    const lookAudit = {};
    for (const theme of DEVICE_THEMES) {
      await setTheme(theme, frame);
      await s.inToolWindow(/Phone Access/, () => s.screenshot(`phone-access-two-phones-${slug(theme)}`), 3000);
      const a = await frame.eval(auditExpression({ root: '[data-audit-view="pairing"]' }));
      lookAudit[theme] = { overflow: a.overflow, unnamed: a.unnamed, longRuns: a.longRuns };
    }
    await setTheme(THEMES[0], frame);
    check('6. with two phones, in Overseer Dark, Overseer Light and Overseer: nothing overflows and every control is named', Object.values(lookAudit).every(a => !a.overflow.length && !a.unnamed.length && !a.longRuns.length), lookAudit);
    await tap('#pair');
    const fifth = await panelPhase(frame, 'open');
    const slow = phone('Slow Phone', 'ios');
    const gaveUp = slow.pair(fifth.code).then(() => 'paired', e => e.message);
    await waitDialog('/Pair "Slow Phone"\\?/');
    const quiet2 = await quietMessage('/"Slow Phone" stopped waiting to pair/', CONFIRM_WAIT_MS + 8000);
    const timedOut = await panelPhase(frame, 'over');
    const answer5 = await gaveUp;
    await s.screenshot('pair-timed-out');
    await press('Pair');
    const quiet3 = await quietMessage('/"Slow Phone" is no longer waiting to pair/');
    const errors2 = (await toasts()).filter(t => /Overseer:|no phone is waiting/i.test(t));
    check('6. a question nobody answers: the phone stops waiting, the owner is told quietly, and a late Pair pairs nothing', answer5 !== 'paired' && !!quiet2 && !!quiet3 && errors2.length === 0 && /"Slow Phone" was not paired\./.test(timedOut.over) && devices().length === 2 && !!panelNow, { answer5, quiet2, quiet3, over: timedOut.over, errors2 });

    // Closing the panel takes the code back.
    await clickIn(frame, '#new');
    await panelPhase(frame, 'open');
    const before = events('pairing_closed').length;
    // The standalone app's Phone Access is a window of its own: the system close button is the way out.
    const closedWindow = s.quiet ? await s.quiet.main(`(() => { const all = require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()); const w = all.find(w => /^Phone Access/.test(w.getTitle()) || /^Phone Access/.test(w.webContents.getTitle())); if (!w) return all.map(w => [w.getTitle(), w.webContents.getTitle()]); w.close(); return true; })()`).catch(error => error.message) : null;
    s.note('closing the Phone Access window', { closedWindow });
    if (closedWindow !== true) await cdp.command('View: Close Editor');
    const cancelled = await until(() => events('pairing_closed').slice(before),
      changes => changes.some(e => e.payload.reason === 'cancelled on the Mac') && status().pairing === null, 10000);
    check('closing the panel cancels pairing in the daemon', status().pairing === null && cancelled.some(e => e.payload.reason === 'cancelled on the Mac'), { pairing: status().pairing, cancelled: cancelled.map(e => e.payload.reason) });

    // ---------------------------------------------------------------- 7. watch only, rename, revoke
    await showDevices();
    const reopened = await panelPhase(frame, 'idle');
    list = await waitList(l => l.rows.length === 2);
    check('7. Show Devices opens the Phone Access window again, with no code, and both phones listed', reopened.code === '' && !reopened.qr.shown && status().pairing === null && list.rows.length === 2, { phase: reopened.phase, rows: list?.rows.map(r => r.name) });
    await tap(`${card(hello.device)} .scope-option[data-scope="watch"]`);
    list = await waitList(l => l.rows.some(r => r.id === hello.device && r.scope === 'Watch only'));
    const watch = list.rows.find(r => r.id === hello.device);
    const refusal = await iphone.ask('run.interrupt', { run_id: 'none' }, 'scenario-watch-only-1');
    const readable = await iphone.ask('state', {});
    check('7. Watch only: the row says Watch only, the daemon agrees, and the phone may watch but not control', watch?.scope === 'Watch only' && devices().find(d => d.name === "Alex's iPhone")?.scope === 'watch' && refusal.error?.code === 'watch_only' && !!readable.result,
      { row: watch?.scope, refusal: refusal.error, canRead: !!readable.result });
    check('7. a watch-only phone still offers Full control', JSON.stringify(watch?.scopes) === JSON.stringify(['Full control', 'Watch only']), watch?.scopes);
    await s.inToolWindow(/Phone Access/, async () => { await frame.eval(`document.querySelector(${JSON.stringify(card(hello.device))}).scrollIntoView({ block: 'center' })`); await delay(200); await s.screenshot('devices-watch-only'); }, 3000);

    await tap(`${card(hello.device)} [data-action="rename"]`);
    await frame.waitFor(`document.activeElement?.classList.contains('rename-input')`, 10000);
    await inPair(async c => { await c.key('a', { meta: true }); await c.type('Work iPhone'); await c.key('Enter'); });
    list = await waitList(l => l.rows.some(r => r.name === 'Work iPhone'));
    check('7. Rename…: the name is edited in place; the list and the daemon show the new name', list.rows.some(r => r.name === 'Work iPhone' && r.id === hello.device) && !list.rows.some(r => r.name === "Alex's iPhone") && devices().some(d => d.name === 'Work iPhone' && d.id === hello.device), list.rows.map(r => r.name));

    // ---------------------------------------------------------------- notifications (the Mac's side of AC-129)
    // The phone turns its own notifications on (its side of the switches).
    const own = await iphone.ask('device.notifications', { enabled: true });
    // The agent this window shows is not announced to a phone: the owner is looking at it. Only a
    // focused window is looking at anything, and whether a hidden test window starts focused for its
    // extension host is a race with the harness's focus emulation (see Session.focusWindow): make it
    // focused, and wait until the extension tells the daemon so, before selecting the agent.
    const focusedWindow = await s.focusWindow().then(st => st.vscode_focused, error => error.message);
    check('the window is focused for its extension host (the extension told the daemon so)', focusedWindow === true, { focusedWindow });
    const watched = agent('Watched agent', 10);
    await s.selectRun(watched, { settle: 1200 });
    const looking = await logged(`looking at ${watched}`);
    const other = agent('Agent in the background', 1);
    const [aboutWatched, aboutOther] = [await told(watched, 'Work iPhone'), await told(other, 'Work iPhone')];
    await s.screenshot('looking-at-an-agent');
    check('the window tells the daemon which agent it shows, and no phone is notified about that agent', own.result?.enabled === true && looking && aboutWatched?.outcome === 'not_sent' && /looking at this agent on the Mac/.test(aboutWatched.why) && !payloads().some(p => p.payload.overseer.run_id === watched),
      { looking, aboutWatched });
    check('an agent the window does not show is announced to the phone', aboutOther?.outcome === 'sent' && payloads().some(p => p.payload.overseer.run_id === other && p.payload.overseer.kind === 'finished'), aboutOther);
    // Another agent is shown: the daemon is told, and the first one is no longer held back.
    await s.selectRun(other, { settle: 1200 });
    const moved = await logged(`looking at ${other}`);
    check('showing another agent tells the daemon so', moved, { moved });

    // What a phone does shows in the agent's chat with the phone's name; the daemon's record of
    // its notifications does not.
    const stopped = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo started; sleep 60'], prompt: '', title: 'Agent stopped from a phone', workspace_mode: 'worktree' }).run.id;
    await s.selectRun(stopped, { settle: 1200 });
    const stop = await tablet.ask('run.interrupt', { run_id: stopped }, 'scenario-stop-from-phone-1');
    for (let t = 0; t < 15000 && !/interrupted|failed|completed/.test(s.ctl('state').runs.find(r => r.id === stopped)?.status || ''); t += 300) await delay(300);
    const chat = await s.agentView(stopped, { view: 'chat' }).then(async frame => {
      await frame.waitFor(`[...document.querySelectorAll('#conv .sys')].some(e => /from Spare Phone/.test(e.textContent))`, 20000);
      // The worktree's base line ("This repository has no remote, ...") is not the phone's words.
      return frame.eval(`({ sys: [...document.querySelectorAll('#conv .sys:not(.worktree-base)')].map(e => e.textContent.trim()) })`);
    }).catch(error => ({ error: error.message }));
    const commands = events('remote_command').filter(e => e.run_id === stopped).map(e => ({ source: e.source, method: e.payload.method }));
    await s.screenshot('stopped-from-a-phone');
    check('a command from a phone shows in the agent\'s chat with the phone\'s name, and the daemon records the phone as its source', !stop.error && (chat.sys || []).includes('Stopped from Spare Phone') && commands.some(c => c.source === 'phone:Spare Phone' && c.method === 'run.interrupt') && !(chat.sys || []).some(t => /push|remote/i.test(t)), { stop: stop.error || 'ok', chat, commands });

    // The Mac's switch for notifications to every phone.
    await cdp.command('Overseer: Turn Off Notifications to Phones');
    const quietOff = await quietMessage('/Notifications to phones are off/');
    const notifyOff = status().settings.notifications;
    const silent = agent('Agent while notifications are off', 1);
    const aboutSilent = await told(silent, 'Work iPhone');
    await clickBar();
    await cdp.waitQuickTitle('Phone access: on');
    const menuNotify = (await cdp.quickInputState()).rows;
    await s.screenshot('notifications-off-menu');
    await cdp.key('Escape'); await delay(400);
    await cdp.command('Overseer: Turn On Notifications to Phones');
    await quietMessage('/Notifications to phones are on/');
    check('notifications to every phone are switched on the Mac: off in the daemon, offered as Turn On, then on again', notifyOff === false && !!quietOff && menuNotify.some(r => /Turn On Notifications to Phones/.test(r)) && !menuNotify.some(r => /Turn Off Notifications to Phones/.test(r)) && status().settings.notifications === true, { notifyOff, menuNotify, after: status().settings.notifications });
    check('with the Mac\'s switch off nothing is sent: the daemon\'s record says why, and no payload was written', aboutSilent?.outcome === 'not_sent' && /off on the Mac/.test(aboutSilent.why) && !payloads().some(p => p.payload.overseer.run_id === silent), aboutSilent);
    const loud = agent('Agent after notifications are on again', 1);
    const aboutLoud = await told(loud, 'Work iPhone');
    check('on again, the phone is told again', aboutLoud?.outcome === 'sent' && payloads().some(p => p.payload.overseer.run_id === loud), aboutLoud);
    result.pushes = events('push').map(e => ({ run: e.run_id, ...e.payload }));

    // Turning phone access off with phones connected asks first; paired phones come back by themselves.
    await cdp.command('Overseer: Turn Off Phone Access');
    const sure = await waitDialog('/Turn off phone access\\?/');
    await s.screenshot('turn-off-asks');
    await press('Turn Off');
    const ended = [await iphone.endsWithin(3000), await tablet.endsWithin(3000)];
    const offAgain = await barSays(/Phone access off/);
    check('turning phone access off with phones connected asks first and names them; they are told, then disconnected', /2 phones will be disconnected: /.test(sure.detail) && /Work iPhone/.test(sure.detail) && /Spare Phone/.test(sure.detail) && ended.every(Boolean) && iphone.notices().includes('off') && tablet.notices().includes('off') && offAgain?.text === 'Phone access off' && await refused(port),
      { detail: sure.detail, ended, notices: [iphone.notices(), tablet.notices()], bar: offAgain?.text });
    await cdp.command('Overseer: Turn On Phone Access');
    await barSays(/Phone access on/);
    const again = await iphone.session().catch(e => ({ error: e.message }));
    iphone.keepAlive(8000);
    const back = await barSays(/^1 phone$/);
    check('on again: the paired phone connects by itself, with no pairing and no question', again.device === hello.device && again.scope === 'watch' && back?.text === '1 phone' && !(await dialogState()), { again, bar: back?.text });

    // The daemon restarts (the extension starts it again): phone access is still on, the phones
    // are still paired, and a phone connects again by itself. The status bar and the list rebuild.
    s.ctl('daemon.shutdown');
    const dropped = await iphone.endsWithin(5000);
    let restarted = false;
    for (let t = 0; t < 30000 && !restarted; t += 500) { await delay(500); try { restarted = events('daemon_started').length >= 2 && status().enabled === true; } catch { /* starting */ } }
    const afterRestart = await barSays(/^Phone access on$/, 20000);
    list = await waitList(l => l.rows.length === 2 && l.rows.every(r => /^last seen/.test(r.presence)), 20000);
    const resting = (list?.rows || []).map(r => [r.name, `${r.presence} · ${r.scope}`]);
    const helloAgain = await iphone.session().catch(e => ({ error: e.message }));
    iphone.keepAlive(8000);
    const afterReconnect = await barSays(/^1 phone$/);
    check('after the daemon restarts: phone access is on again at the same port, the list shows both phones as last seen, and a phone connects by itself', dropped && restarted && status().port === port && afterRestart?.text === 'Phone access on' && resting.length === 2 && resting.every(r => /^last seen just now · /.test(r[1])) && helloAgain.device === hello.device && afterReconnect?.text === '1 phone',
      { dropped, restarted, bar: [afterRestart?.text, afterReconnect?.text], resting, helloAgain });
    await s.screenshot('after-daemon-restart');
    // The window reloads (the extension starts again): the same picture, from the daemon.
    const beforeReload = await cdp.evalWorkbench('performance.timeOrigin');
    await cdp.command('Developer: Reload Window');
    await cdp.waitFor(`performance.timeOrigin > ${beforeReload}`, 60000, 'reloaded workbench document');
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar after reload');
    const afterReload = await barSays(/^1 phone$/, 20000);
    await showDevices();
    list = await waitList(l => l.rows.some(r => r.name === 'Work iPhone' && r.connected), 20000);
    const described = r => `${r.presence} · ${r.scope}`;
    check('after the window reloads: the status bar and the Devices list say the same again', afterReload?.text === '1 phone' && list.rows.some(r => r.name === 'Work iPhone' && described(r) === 'connected · Watch only') && list.rows.some(r => r.name === 'Spare Phone' && /^last seen .* · Full control$/.test(described(r))) && !(await dialogState()),
      { bar: afterReload?.text, rows: list?.rows.map(r => [r.name, described(r)]) });
    await s.screenshot('after-window-reload');

    // Revoke asks, names the device, ends its session, and the phone leaves the list.
    // The device actions are enabled only in a trusted workspace, which a reloaded window settles
    // after its status bar reads active: wait for that, as other relaunching scenarios do.
    await newAgentEnabled(s);
    await showDevices();
    await waitList(l => l.rows.some(r => r.name === 'Work iPhone' && r.connected));
    await tap(`${card(hello.device)} [data-action="revoke"]`);
    const revoke = await waitDialog('/Revoke "Work iPhone"\\?/');
    await s.screenshot('revoke-asks');
    await press('Revoke');
    const gone = await iphone.endsWithin(3000);
    const noticed = iphone.notices().includes('revoked');
    list = await waitList(l => !l.rows.some(r => r.name === 'Work iPhone'));
    // Its key never serves again. The daemon may leave the handshake unanswered, or answer it only
    // to say "revoked" and close: either way the session ends and nothing can be requested.
    const answered = await iphone.session({ wait: 4000 }).then(() => true, () => false);
    const serves = answered ? await iphone.serves(3000) : false;
    const endedAgain = await iphone.endsWithin(4000);
    check('7. Revoke… asks and names the device; its session ends, it leaves the list, and its key gets no session again', /^Revoke "Work iPhone"\?$/.test(revoke.message.trim()) && revoke.buttons.includes('Revoke') && gone && noticed && !list.rows.some(r => r.name === 'Work iPhone') && !serves && endedAgain && devices().length === 1,
      { revoke: revoke.detail, gone, noticed, afterRevoke: { handshake: answered ? 'answered' : 'no answer', serves, ended: endedAgain, notices: iphone.notices() }, rows: list.rows.map(r => r.name) });
    // The other phone, from the command palette.
    await cdp.command('Overseer: Revoke Device');
    await cdp.pick('Revoke device', 'Spare Phone');
    await waitDialog('/Revoke "Spare Phone"\\?/');
    await press('Revoke');
    list = await waitList(l => l.rows.length === 0 && !!l.empty);
    const none = await barSays(/^Phone access on$/);
    check('7. with every phone revoked the list is empty: one sentence, under Pair a Phone', /^No phone is paired\. Pair one to watch and answer your agents from it\./.test(list?.empty || '') && list.pair === 'Pair a Phone' && list.count === '' && devices().length === 0, { empty: list?.empty, pair: list?.pair });
    check('7. the status bar says phone access is on and no phone is connected', none?.text === 'Phone access on' && /no phone connected/.test(none.aria || ''), none);
    await s.screenshot('devices-empty');

    // The view and the status bar rebuild from the daemon: a change made outside VS Code shows without a refresh.
    const viaCtl = s.ctl('gateway.pair_start');
    const outside = phone('Paired Outside', 'android');
    const outsidePairing = outside.pair(viaCtl.code);
    outsidePairing.catch(() => {});
    await waitDialog('/Pair "Paired Outside"\\?/');
    s.ctl('gateway.pair_confirm', { request: status().pairing.waiting[0].request, accept: true });
    await outsidePairing.catch(() => {});
    outside.keepAlive(8000);
    await press("Don't Pair");
    list = await waitList(l => l.rows.some(r => r.name === 'Paired Outside'));
    const outsideBar = await barSays(/^1 phone$/);
    s.ctl('gateway.device_revoke', { id: devices()[0].id });
    const outsideSeen = list?.rows.some(r => r.name === 'Paired Outside');
    list = await waitList(l => l.rows.length === 0);
    check('a phone paired and revoked outside the app appears in, and leaves, the list and the status bar without a refresh', outsideSeen && outsideBar?.text === '1 phone' && list.rows.length === 0 && (await barSays(/^Phone access on$/))?.text === 'Phone access on', { bar: outsideBar?.text });

    // ---------------------------------------------------------------- 8. turn it off
    await cdp.command('Overseer: Turn Off Phone Access');
    const last = await barSays(/Phone access off/);
    const st9 = status();
    check('8. Turn Off Phone Access (no phone connected: no question): the status bar says off and the port refuses', last?.text === 'Phone access off' && !(await dialogState()) && st9.enabled === false && st9.port === null && await refused(port), { bar: last?.text, enabled: st9.enabled });
    await s.screenshot('status-bar-off-again');
    const states = events('gateway_state').map(e => e.payload.state);
    // On and off by the owner, on again by the owner, on again when the daemon restarted, off by the owner.
    check('every change was the daemon\'s: on, off, on, on (the daemon restarted), off', JSON.stringify(states) === JSON.stringify(['on', 'off', 'on', 'on', 'off']), states);
    const shown = [...(await toasts()), ...result.checks.flatMap(c => [c.detail?.text, c.detail?.over]).filter(Boolean)];
    check('nothing on screen says "gateway"', !shown.some(t => /gateway/i.test(t)) && !/gateway/i.test(JSON.stringify([menuOff, menuOn, menuNotify, first.steps, question, sure, revoke])), shown.filter(t => /gateway/i.test(t)));
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    for (const p of phones) p.close();
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    console.log(`${result.checks.filter(c => c.ok).length} of ${result.checks.length} checks passed`);
    process.exit(failed ? 1 : 0);
  }
})();
