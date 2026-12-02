// Packaged-UI scenario for AC-307 in the standalone app: a phone on Tailscale is refused until the
// owner allows its address, from Overseer chat's "…" menu → Phone Access (the request also shows in
// the Phone Access window). Then it still pairs.
//
// The real packaged extension and a real daemon in an isolated profile and OVERSEER_HOME, on a port
// of its own with nothing advertised (OVERSEER_GATEWAY_MDNS=off). Every connection reaches the
// gateway over loopback TCP; OVERSEER_TEST_GATEWAY_PEER makes the daemon see it as the Tailscale
// address 100.64.0.2, so the refusal, the request and the allow list are the real ones. The phone is
// the reference phone (test/ui/ref-phone.js): the real pairing handshake over a WebSocket.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');
const { Phone, parseCode, freePort } = require('./ref-phone');

const PHONE_IP = '100.64.0.2';

(async () => {
  const s = new Session('phone-tailnet-approval');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const phones = [];
  try {
    const port = await freePort();
    const repo = makeRepo(path.join(s.root, 'tailnet-demo'), { dirty: false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_GATEWAY_MDNS: 'off', OVERSEER_GATEWAY_PORT: String(port), OVERSEER_TEST_GATEWAY_PEER: PHONE_IP,
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    const status = () => s.ctl('gateway.status');
    const instance = s.baseEnv().OVERSEER_INSTANCE || undefined;
    const phone = name => { const p = new Phone({ name, platform: 'ios', instance }); phones.push(p); return p; };
    const dialogExpr = `(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; return { message: d.querySelector('.dialog-message-text')?.innerText || '', buttons: [...d.querySelectorAll('.monaco-button')].map(b => b.textContent.trim()) }; })()`;
    const inPair = fn => s.inToolWindow(/Phone Access/, fn, 2000);
    const dialogWhere = async () => { const main = await cdp.evalWorkbench(dialogExpr); if (main) return { main: true, d: main }; const tool = await inPair(c => c.evalWorkbench(dialogExpr)).catch(() => null); return tool ? { main: false, d: tool } : null; };
    const press = async button => {
      const at = await until(() => dialogWhere(), Boolean, 20000, 200);
      if (!at) throw Error('Timed out waiting for button ' + button);
      const run = fn => at.main ? fn(cdp) : inPair(fn);
      await run(async c => {
        const b = await c.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); const b = d && [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(button)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'button ' + button);
        await c.click(b.x, b.y);
      });
      await delay(400);
    };
    /** Overseer chat's "…" menu → Phone Access…: the real menu item, then the Phone Access quick pick. */
    const phoneAccessMenu = async () => {
      const chat = await s.editorView(`typeof window.OverseerComposerMore === 'function'`, 60000);
      const more = `(document.querySelector('.view-composer:not([hidden]) [data-action="composer-more"]') || document.querySelector('[data-action="composer-more"]'))`;
      // The menu opens once the composer has its data; click until it does.
      const opened = await until(async () => { if (!await chat.eval(`!!document.getElementById('home-phone-access')`)) await chat.eval(`(${more})?.click()`); await delay(300); return chat.eval(`!!document.getElementById('home-phone-access')`); }, Boolean, 20000, 500);
      if (!opened) throw Error('the … menu did not open');
      const label = await chat.eval(`document.getElementById('home-phone-access').textContent.trim()`);
      await chat.eval(`document.getElementById('home-phone-access').click()`);
      await cdp.waitQuickTitle('Phone access');
      return { label, rows: (await cdp.quickInputState()).rows };
    };
    const choose = async re => {
      const rows = (await cdp.quickInputState()).rows;
      const at = rows.findIndex(r => re.test(r));
      if (at < 0) throw Error('no quick pick row ' + re + ' in ' + JSON.stringify(rows));
      for (let i = 0; i < at; i++) { await cdp.key('ArrowDown'); await delay(80); }
      await cdp.key('Enter'); await delay(500);
    };

    // 1. Phone access on (the local-network listener). A Tailscale address is refused and shown once.
    s.ctl('gateway.enable', {});
    const st0 = status();
    check('1. phone access is on and nothing is allowed beyond the local network', st0.enabled === true && st0.port === port && st0.settings.allow.length === 0, { enabled: st0.enabled, allow: st0.settings.allow });
    const early = phone('Early Phone');
    const refusedAnswer = await early.pair(parseCode(s.ctl('gateway.pair_start').code), { wait: 5000 }).then(() => 'paired', e => e.message);
    const requests = await until(() => status().address_requests, r => r.length === 1, 10000, 200);
    check('1. the phone at 100.64.0.2 is refused before the owner allows it, and the Mac records one request', refusedAnswer !== 'paired' && requests?.[0]?.address === PHONE_IP, { refusedAnswer, requests });

    // 1b. The Phone Access window (Show Devices) shows the same request, with its own Allow button.
    await cdp.command('Overseer: Show Devices');
    const win = await cdp.webview(`!!document.querySelector('[data-audit-view="pairing"]') && document.body.dataset.ready === '1'`, 30000);
    const requestRows = () => win.eval(`[...document.querySelectorAll('#requests .request')].filter(r => r.checkVisibility()).map(r => ({ text: r.querySelector('.request-title').textContent, allow: r.querySelector('[data-action="allow"]')?.getAttribute('aria-label') }))`);
    const shown = await until(requestRows, r => r.length === 1, 10000, 200);
    const phase = await win.eval(`document.querySelector('main').dataset.phase`);
    check('1. the Phone Access window shows the request with Allow 100.64.0.2, and shows no pairing code of its own', shown?.[0]?.text === `${PHONE_IP} is asking to connect over Tailscale` && shown[0].allow === `Allow ${PHONE_IP}` && phase === 'idle', { shown, phase });
    await s.inToolWindow(/Phone Access/, () => s.screenshot('phone-access-window-request'), 3000);

    // 2. … → Phone Access lists "Allow 100.64.0.2"; choosing it adds exactly that /32.
    const menu = await phoneAccessMenu();
    await s.screenshot('phone-access-allow');
    check('2. Overseer chat\'s … menu has Phone Access…, and it offers Allow 100.64.0.2 and Pair a Phone', menu.label === 'Phone Access…' && menu.rows.some(r => r.includes(`Allow ${PHONE_IP}`)) && menu.rows.some(r => /Pair a Phone/.test(r)), menu);
    await choose(new RegExp(`Allow ${PHONE_IP.replace(/\./g, '\\.')}`));
    const allowed = await until(() => status().settings.allow, a => a.length === 1, 10000, 200);
    const cleared = await until(requestRows, r => r.length === 0, 10000, 200);
    check('2. Allow adds exactly 100.64.0.2/32 and clears the request, in the daemon and in the open Phone Access window', JSON.stringify(allowed) === JSON.stringify([`${PHONE_IP}/32`]) && status().address_requests.length === 0 && cleared?.length === 0, { allowed, cleared });

    // 3. Pairing is still required: … → Phone Access → Pair a Phone, confirm on the Mac.
    const again = await phoneAccessMenu();
    check('3. the address is no longer offered', !again.rows.some(r => r.includes(`Allow ${PHONE_IP}`)), again.rows);
    await choose(/Pair a Phone/);
    const frame = await cdp.webview(`!!document.querySelector('[data-audit-view="pairing"]') && document.body.dataset.ready === '1'`, 30000);
    await frame.waitFor(`document.querySelector('main').dataset.phase === 'open'`, 20000);
    const code = await frame.eval(`document.getElementById('code').textContent`);
    await s.screenshot('pair-a-phone');
    const iphone = phone('Tailnet Phone');
    const asking = iphone.pair(code);
    asking.catch(() => {});
    const question = await until(() => dialogWhere(), Boolean, 20000, 200);
    check('3. the Mac asks before pairing the allowed phone', /Pair "Tailnet Phone"\?/.test(question?.d.message || ''), question?.d);
    await press('Pair');
    const hello = await Promise.race([asking, delay(10000).then(() => ({ error: 'no answer' }))]).catch(e => ({ error: e.message }));
    check('3. after Pair the phone has its device and full control', !!hello.device && hello.scope === 'full', hello);

    // 4. The approval and the pairing survive a daemon restart: the phone reconnects with its key.
    s.ctl('daemon.shutdown');
    await iphone.endsWithin(5000);
    let restarted = false;
    for (let t = 0; t < 30000 && !restarted; t += 500) { await delay(500); try { restarted = s.ctl('events.list', { limit: 5000 }).events.filter(e => e.kind === 'daemon_started').length >= 2 && status().enabled === true; } catch { /* starting */ } }
    const back = await iphone.session({ wait: 10000 }).catch(e => ({ error: e.message }));
    const st1 = status();
    check('4. after a restart the allow list is kept and the paired phone reconnects', restarted && JSON.stringify(st1.settings.allow) === JSON.stringify([`${PHONE_IP}/32`]) && back.device === hello.device && back.scope === 'full', { allow: st1.settings.allow, back });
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
