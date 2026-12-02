// The window that hosts Mods. In VS Code, Mods is an editor of the main window; in the standalone
// app it opens in a window of its own (a Code OSS auxiliary window, commit 3e5725977). Its modal
// confirmations, its width and its screenshots belong to whichever window hosts it.
const fs = require('fs'), path = require('path');
const { delay } = require('./harness');

const attached = new WeakMap();
const evalIn = async (cdp, session, expression) => {
  try { const r = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session); return r.exceptionDetails ? null : r.result?.value; }
  catch { return null; }
};
/** Every page of the app: the main workbench first, then its other windows. */
async function pages(cdp) {
  const known = attached.get(cdp) || new Map(); attached.set(cdp, known);
  const out = [{ session: cdp.workbench, main: true }];
  const { targetInfos } = await cdp.call('Target.getTargets');
  for (const t of targetInfos.filter(t => t.type === 'page' && t.targetId !== cdp.attachedWorkbenchTargetId && !/^devtools|vscode-webview/.test(t.url))) {
    if (!known.has(t.targetId)) {
      try { const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true }); known.set(t.targetId, sessionId); } catch { continue; }
    }
    out.push({ session: known.get(t.targetId), main: false });
  }
  return out;
}
// The Mods editor's own webview frame: the group whose active tab is Mods, or, in a window of its
// own (no tabs shown), that window's one visible webview.
const frameExpr = main => `(() => {
  const vis = r => r.width > 0 && r.height > 0;
  const frames = [...document.querySelectorAll('iframe.webview')].map(f => f.getBoundingClientRect()).filter(vis);
  const g = [...document.querySelectorAll('.editor-group-container')].find(g => /^Mods\\b/.test(g.querySelector('.tab.active')?.getAttribute('aria-label') || ''));
  const c = g?.querySelector('.editor-container')?.getBoundingClientRect();
  const f = c ? frames.find(r => Math.abs(r.left - c.left) < 3 && Math.abs(r.width - c.width) < 3) : ${main ? 'null' : '(frames.length === 1 ? frames[0] : null)'};
  return f ? { window: innerWidth, frame: f.width } : null;
})()`;
/** The page session hosting the Mods webview. */
async function modsHost(cdp, timeout = 15000) {
  for (const end = Date.now() + timeout; Date.now() < end; await delay(200)) {
    for (const p of await pages(cdp)) if (await evalIn(cdp, p.session, frameExpr(p.main))) return p;
  }
  throw Error('No window hosts the Mods editor');
}
/** Clicks the named button of a modal confirmation in whichever window shows it. */
async function dialog(cdp, label, timeout = 20000) {
  const find = `(() => { const d = [...document.querySelectorAll('.monaco-dialog-box')].find(d => d.getClientRects().length); const b = d && [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
  for (const end = Date.now() + timeout; Date.now() < end; await delay(100)) {
    for (const p of await pages(cdp)) {
      const at = await evalIn(cdp, p.session, find); if (!at) continue;
      if (p.main) { await cdp.click(at.x, at.y); return; }
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp.call('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 }, p.session);
      for (let i = 0; i < 20 && await evalIn(cdp, p.session, find); i++) await delay(100);
      // A window that is not frontmost may drop synthetic mouse input: press the same button.
      await evalIn(cdp, p.session, `(() => { const d = [...document.querySelectorAll('.monaco-dialog-box')].find(d => d.getClientRects().length); [...(d ? d.querySelectorAll('.monaco-button') : [])].find(b => b.textContent.trim() === ${JSON.stringify(label)})?.click(); })()`);
      return;
    }
  }
  throw Error(`Timed out waiting for ${label} confirmation`);
}
/** Emulates a window width on the window hosting Mods; returns { window, frame } once it applies. */
async function setModsWidth(cdp, width, timeout = 15000) {
  const host = await modsHost(cdp);
  await cdp.call('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 0, mobile: false }, host.session);
  for (const end = Date.now() + timeout; Date.now() < end; await delay(200)) {
    const d = await evalIn(cdp, host.session, frameExpr(host.main));
    if (d?.window === width && d.frame > 0 && d.frame <= width) return d;
  }
  throw Error('Mods window did not reach requested width ' + width);
}
async function clearModsWidth(cdp) { const host = await modsHost(cdp).catch(() => null); if (host) await cdp.call('Emulation.clearDeviceMetricsOverride', {}, host.session); }
/** A screenshot of the window hosting Mods, numbered with the session's other screenshots. */
async function modsScreenshot(s, label) {
  const host = await modsHost(s.cdp).catch(() => null);
  if (!host || host.main) return s.screenshot(label);
  const file = path.join(s.evidence, `${String(++s.shot).padStart(2, '0')}-${label}.png`);
  const { data } = await s.cdp.call('Page.captureScreenshot', { format: 'png' }, host.session, 60000);
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(data, 'base64'));
  s.note('screenshot ' + file);
  return file;
}
module.exports = { modsHost, dialog, setModsWidth, clearModsWidth, modsScreenshot };
