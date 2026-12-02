// Patchset `overseer-first-surface` (STANDALONE-AC-10).
//
// The standalone shell paints Overseer's first surface (home's empty composer) in the workbench
// document itself, before the extension host starts, and hands off to the real home web view the
// moment it is ready. Nothing in the workbench or the extension is replaced: the page script below
// is plain DOM added on top of the workbench's own parts, and it leaves when the real home is up.
//
// Bounds, all checked in the main process before anything is painted:
// - only a fresh, empty first window (the same gate as early activation), so home will open in
//   its empty composer state; restored profiles keep the ordinary startup;
// - only in the three Overseer themes, drawn from the design tokens (extension/design/tokens.js)
//   and the canonical brand mark (docs/design/brand/), never hard-coded colours;
// - no focus is taken; text typed into the early composer is carried to the real one;
// - no workspace or project file is opened or written; nothing is stored.
'use strict';
const fs = require('fs');

const SURFACE_ID = 'overseer-first-surface';
const MARKS = Object.freeze({ shown: 'overseer/firstSurface', handoff: 'overseer/firstSurfaceHandoff', timeout: 'overseer/firstSurfaceTimeout' });
const THEMES = Object.freeze({ 'Overseer Dark': 'dark', 'Overseer Light': 'light', 'Overseer': 'overseer' });
const PLACEHOLDER = 'Tell Overseer what to do, or ask what is going on';

/** The Overseer palette this fresh profile starts in, or null when its theme is not decided by settings alone. */
function themeFor(settingsText, { highContrast = false } = {}) {
  let settings;
  try { settings = JSON.parse(settingsText); } catch { return null; }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  if (settings['window.autoDetectColorScheme'] === true) return null;
  if (highContrast && settings['window.autoDetectHighContrast'] !== false) return null;
  // The app's built-in default is Overseer Dark (standalone/bootstrap-extension configurationDefaults).
  if (!Object.hasOwn(settings, 'workbench.colorTheme')) return 'dark';
  return Object.hasOwn(THEMES, settings['workbench.colorTheme']) ? THEMES[settings['workbench.colorTheme']] : null;
}

/** Page configuration from the design tokens; the page script never sees anything else. */
function config(kind, tokens, mark, layout = {}) {
  const p = tokens.palettes[kind], s = tokens.scale;
  if (!p || !s) throw new Error('Unknown Overseer palette: ' + kind);
  const g = p.gradient;
  // Home's own backdrop (extension/media/tokens.css --ov-backdrop), from the same tokens.
  const backdrop = `radial-gradient(120% 80% at 0% 0%, ${g?.glow || 'transparent'}, transparent 60%), linear-gradient(165deg, ${g?.backdrop?.[0] || p.bg}, ${g?.backdrop?.[1] || p.bg})`;
  return {
    id: SURFACE_ID, kind, mark, marks: MARKS, placeholder: PLACEHOLDER, backdrop,
    color: { chrome: p.chrome, bg: p.bg, raised: p.raised, border: p.border, text: p.text, muted: p.muted, focus: p.focus, accentStrong: p.accentStrong, onAccent: p.onAccent },
    font: { sm: s.font.sm, lg: s.font.lg, xxl: s.font.xxl, xs: s.font.xs, semibold: s.weight.semibold },
    space: s.space, radius: s.radius, column: s.chat.column, gutter: s.chat.gutter, fade: s.motion.fast,
    // Workbench defaults until its parts exist (macOS custom title bar, status bar, side bar).
    top: layout.top ?? 35, bottom: layout.bottom ?? 22, side: layout.side ?? 300,
    // Home's column beside the inspection (extension/src/arrangement.js SPLIT) until the real split exists.
    homeShare: 0.34,
  };
}

// ---------------------------------------------------------------- page side (workbench renderer)
// Serialised with toString(): self-contained, DOM methods only (the workbench enforces Trusted Types).
function surface(c) {
  if (window.__overseerFirstSurface) return false;
  const api = { state: 'pending' };
  window.__overseerFirstSurface = api;
  let root, task, frame = 0, observer, released = false, last = '';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const k = c.color, id = '#' + c.id;
  const css = `
${id}{position:fixed;left:0;right:0;top:${c.top}px;bottom:${c.bottom}px;z-index:40;display:grid;grid-template-columns:${c.side}px 0px minmax(0,1fr);overflow:hidden;contain:strict;background:${k.bg};color:${k.text};font-family:-apple-system,BlinkMacSystemFont,"Segoe WPC","Segoe UI",system-ui,sans-serif;font-size:13px;line-height:1.4;opacity:1;transition:opacity ${c.fade}ms ease-out;-webkit-user-select:none;user-select:none;cursor:default}
${id}[data-leaving]{opacity:0;pointer-events:none}
${id} .ofs-side{background:${k.chrome};min-width:0;overflow:hidden}
${id} .ofs-side-title{height:35px;line-height:35px;padding-left:${c.space[5]}px;font-size:${c.font.xs}px;color:${k.muted};text-transform:uppercase;white-space:nowrap}
${id} .ofs-center{min-width:0;background:${k.bg}}
${id} .ofs-home{position:relative;min-width:0;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:${c.space[10]}px ${c.gutter}px;border-left:1px solid ${k.border};background:${k.bg};background-image:${c.backdrop}}
${id} .ofs-hero{width:100%;max-width:${c.column}px;display:flex;flex-direction:column;align-items:stretch;gap:${c.space[3]}px}
${id} .ofs-mark{align-self:center;width:48px;height:48px}
${id} .ofs-head{position:absolute;top:${c.space[5]}px;left:${c.gutter}px;display:flex;align-items:center;gap:${c.space[2]}px;font-size:${c.font.lg}px;font-weight:${c.font.semibold};color:${k.text}}
${id} .ofs-head img{width:16px;height:16px}
${id} .ofs-title{margin:0 0 ${c.space[2]}px;text-align:center;font-size:${c.font.xxl}px;font-weight:${c.font.semibold};letter-spacing:-.01em;line-height:1.3;color:${k.text}}
${id} .ofs-hint{margin:-${c.space[2]}px 0 ${c.space[1]}px;text-align:center;color:${k.muted};font-size:${c.font.sm}px}
${id} .ofs-box{display:flex;flex-direction:column;gap:6px;padding:14px 12px 10px 16px;border-radius:${c.radius.card}px;border:1px solid ${k.border};background:${k.raised}}
${id} .ofs-box:focus-within{border-color:${k.focus}}
${id} textarea{display:block;width:100%;min-height:66px;margin:0;padding:2px 0;box-sizing:border-box;resize:none;border:none;outline:none;background:transparent;color:${k.text};font:inherit;font-size:${c.font.lg}px;line-height:1.5;-webkit-user-select:text;user-select:text;cursor:text}
${id} textarea::placeholder{color:${k.muted};opacity:1}
${id} .ofs-row{display:flex;justify-content:flex-end}
${id} .ofs-send{display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:${c.radius.pill}px;background:${k.accentStrong};opacity:.55}
@media (prefers-reduced-motion: reduce){${id}{transition:none}}`;

  function arrow() {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    svg.setAttribute('width', '16'); svg.setAttribute('height', '16'); svg.setAttribute('viewBox', '0 0 16 16');
    path.setAttribute('d', 'M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25'); path.setAttribute('fill', 'none'); path.setAttribute('stroke', k.onAccent);
    path.setAttribute('stroke-width', '1.5'); path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
    svg.append(path); return svg;
  }
  const rect = selector => { const e = document.querySelector(selector); if (!e) return null; const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? r : null; };
  // Follow the workbench's own parts so the hand-off lands where home actually opens.
  function place() {
    if (!root) return;
    const workbench = document.querySelector('.monaco-workbench');
    if (workbench && root.parentNode !== workbench) adopt(workbench);
    const editor = workbench && rect('.monaco-workbench .part.editor');
    let top = c.top, bottom = c.bottom, side = c.side, home;
    if (editor) {
      const title = rect('.monaco-workbench .part.titlebar'), status = rect('.monaco-workbench .part.statusbar'), bar = rect('.monaco-workbench .part.sidebar');
      top = title ? title.bottom : editor.top; bottom = status ? innerHeight - status.top : innerHeight - editor.bottom;
      // Until Overseer's side bar is shown, keep its column at the workbench's default side bar width.
      side = bar ? bar.right : Math.max(editor.left, c.side);
      const groups = [...document.querySelectorAll('.monaco-workbench .part.editor .editor-group-container')].map(e => e.getBoundingClientRect()).filter(r => r.width > 1 && r.height > 1);
      if (groups.length > 1) home = Math.max(...groups.map(r => r.left));
      else home = side + Math.max(1, editor.right - side) * (1 - c.homeShare);
    } else {
      home = side + Math.max(1, innerWidth - side) * (1 - c.homeShare);
    }
    const next = `${Math.round(top)}|${Math.round(bottom)}|${Math.round(side)}px ${Math.max(0, Math.round(home - side))}px minmax(0,1fr)`;
    if (next === last) return;
    last = next; const [t, b, columns] = next.split('|');
    root.style.top = t + 'px'; root.style.bottom = b + 'px'; root.style.gridTemplateColumns = columns;
  }
  // The workbench container stacks above the body; join it, below its menus, dialogs and notifications.
  function adopt(workbench) {
    const focused = document.activeElement === task, start = task.selectionStart, end = task.selectionEnd;
    workbench.append(root);
    if (focused) { task.focus({ preventScroll: true }); task.setSelectionRange(start, end); }
  }
  function tick() { frame = 0; if (released) return; place(); frame = requestAnimationFrame(tick); }
  function build() {
    if (root || released) return;
    root = el('div'); root.id = c.id; root.dataset.theme = c.kind;
    root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Overseer'); root.setAttribute('aria-busy', 'true');
    const style = el('style'); style.textContent = css;
    const side = el('div', 'ofs-side'); side.append(el('div', 'ofs-side-title', 'Overseer'));
    const home = el('div', 'ofs-home'), hero = el('div', 'ofs-hero');
    const mark = el('img', 'ofs-mark'); mark.alt = ''; mark.draggable = false; mark.src = c.mark;
    task = el('textarea'); task.rows = 3; task.placeholder = c.placeholder; task.setAttribute('aria-label', 'Message for Overseer');
    const box = el('div', 'ofs-box'), row = el('div', 'ofs-row'), send = el('span', 'ofs-send');
    send.setAttribute('aria-hidden', 'true'); send.append(arrow()); row.append(send); box.append(task, row);
    hero.append(mark, el('h1', 'ofs-title', "What's next?"), el('p', 'ofs-hint', 'Ask what your agents are doing, or say what to build: Overseer starts, steers and answers.'), box);
    // Home's header as it first appears: the mark and the name (account details arrive with the daemon).
    const head = el('div', 'ofs-head'), small = el('img'); small.alt = ''; small.draggable = false; small.src = c.mark; head.append(small, el('span', null, 'Overseer'));
    home.append(head, hero); root.append(style, side, el('div', 'ofs-center'), home);
    (document.querySelector('.monaco-workbench') || document.body).append(root);
    place();
    observer = new MutationObserver(() => { const workbench = document.querySelector('.monaco-workbench'); if (workbench && root && root.parentNode !== workbench) { adopt(workbench); place(); } });
    observer.observe(document.body, { childList: true });
    frame = requestAnimationFrame(tick);
    // Painted: the frame after the one that drew it.
    requestAnimationFrame(() => requestAnimationFrame(() => { if (released) return; try { performance.mark(c.marks.shown); } catch {} api.state = 'shown'; }));
  }
  api.take = () => {
    if (!task) return { draft: '', focused: false };
    task.readOnly = true;
    return { draft: task.value, focused: document.activeElement === task, start: task.selectionStart, end: task.selectionEnd };
  };
  api.release = reason => {
    if (released) return false;
    released = true; api.state = reason;
    try { performance.mark(reason === 'handoff' ? c.marks.handoff : c.marks.timeout); } catch {}
    if (frame) cancelAnimationFrame(frame); observer?.disconnect();
    if (!root) return true;
    if (document.activeElement === task) task.blur();
    const leaving = root; root.removeAttribute('aria-busy'); root.dataset.leaving = '';
    const done = () => { if (leaving.isConnected) leaving.remove(); root = null; api.state = 'removed'; };
    leaving.addEventListener('transitionend', done, { once: true }); setTimeout(done, c.fade + 120);
    return true;
  };
  if (document.body) build();
  else { const waiting = new MutationObserver(() => { if (document.body) { waiting.disconnect(); build(); } }); waiting.observe(document, { childList: true, subtree: true }); }
  return true;
}

function pageScript(c) { return `(${surface.toString()})(${JSON.stringify(c)})`; }

// ---------------------------------------------------------------- main side (Electron main process)
const HOME_PROBE = `(()=>{const b=document.body;return!!b&&b.dataset.ready==='1'&&b.dataset.gridOnly===''&&!!document.querySelector('.view-composer')&&!!document.getElementById('task');})()`;
const webviewOrigin = url => { try { const u = new URL(url); return u.protocol === 'vscode-webview:' && /^[a-z0-9-]+$/i.test(u.host) ? u.protocol + '//' + u.host : null; } catch { return null; } };
const workbenchProbe = origin => `(()=>{const v=e=>{const r=e?.getBoundingClientRect();return!!r&&r.width>1&&r.height>1&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';};
 const bar=document.querySelector('.monaco-workbench .part.sidebar'),title=bar?.querySelector('.composite.title .title-label')?.textContent.trim().toLowerCase()||'';
 const frame=[...document.querySelectorAll('iframe.webview')].find(f=>f.src.startsWith(${JSON.stringify(origin + '/')}));
 return{frame:v(frame),sidebar:!v(bar)||title==='overseer'};})()`;
const insertDraft = taken => `(()=>{const t=document.getElementById('task');if(!t||t.disabled)return false;if(!t.value){t.value=${JSON.stringify(taken.draft)};t.dispatchEvent(new Event('input',{bubbles:true}));}
 ${taken.focused ? `t.focus();try{t.setSelectionRange(${Number(taken.start) || 0},${Number(taken.end) || 0});}catch{}` : ''}return true;})()`;
const focusFrame = origin => `(()=>{const f=[...document.querySelectorAll('iframe.webview')].find(f=>f.src.startsWith(${JSON.stringify(origin + '/')}));if(!f)return false;f.focus();return true;})()`;

/**
 * Show the first surface in this workbench window if it qualifies. Returns a controller (tests) or null.
 * Options: eligible() (early-activation gate, read at navigation), isWorkbench(win), settingsFile, markFile,
 * tokens, highContrast, trace(event), timeoutMs, intervalMs, sidebarGraceMs, timers.
 */
function attach(win, options) {
  const { eligible, isWorkbench, settingsFile, markFile, tokens, highContrast = false, trace = () => {},
    timeoutMs = 20000, intervalMs = 32, sidebarGraceMs = 1500, timers = { setInterval, clearInterval, setTimeout, clearTimeout }, now = Date.now } = options;
  if (!eligible()) return null;
  let kind, mark;
  // A brand-new data folder has no settings file yet: the app's built-in defaults decide.
  let text = '{}'; try { text = fs.readFileSync(settingsFile, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') return null; }
  try { kind = themeFor(text, { highContrast }); } catch { return null; }
  if (!kind) { trace('first surface skipped: theme'); return null; }
  try { mark = 'data:image/png;base64,' + fs.readFileSync(markFile).toString('base64'); } catch { trace('first surface skipped: mark'); return null; }
  const script = pageScript(config(kind, tokens, mark));
  const wc = win.webContents;
  let phase = 'waiting', poll, timeout, busy = false, homeSince;
  const controller = { get phase() { return phase; }, kind };
  const main = () => wc.mainFrame;
  const finish = reason => {
    if (phase === 'done') return;
    phase = 'done'; if (poll) timers.clearInterval(poll); if (timeout) timers.clearTimeout(timeout);
    wc.removeListener?.('did-navigate', navigated); trace('first surface ' + reason);
  };
  const release = async reason => { try { await main().executeJavaScript(`window.__overseerFirstSurface?.release?.(${JSON.stringify(reason)})`); } catch {} };
  async function home() {
    for (const frame of main().framesInSubtree || []) {
      if (frame === main()) continue;
      const origin = webviewOrigin(frame.url);
      if (!origin) continue;
      try { if (await frame.executeJavaScript(HOME_PROBE) === true) return { frame, origin }; } catch {}
    }
    return null;
  }
  async function tick() {
    if (busy || phase !== 'shown' || win.isDestroyed()) return;
    busy = true;
    try {
      const found = await home();
      if (!found || phase !== 'shown') return;
      const workbench = await main().executeJavaScript(workbenchProbe(found.origin));
      if (!workbench?.frame) return;
      homeSince ??= now();
      if (!workbench.sidebar && now() - homeSince < sidebarGraceMs) return;
      phase = 'handoff';
      const taken = await main().executeJavaScript('window.__overseerFirstSurface?.take?.()||null').catch(() => null);
      if (taken && (taken.draft || taken.focused)) {
        if (taken.focused) await main().executeJavaScript(focusFrame(found.origin)).catch(() => false);
        controller.carried = await found.frame.executeJavaScript(insertDraft(taken)).catch(() => false);
      }
      await release('handoff');
      finish('handed off');
    } catch {} finally { busy = false; }
  }
  function navigated() {
    if (phase !== 'waiting') { finish('left: the workbench navigated again'); return; }
    if (win.isDestroyed() || !isWorkbench(win)) return;
    if (!eligible()) { finish('skipped: not the fresh first workbench'); return; }
    phase = 'injecting';
    main().executeJavaScript(script).then(() => {
      if (phase !== 'injecting') return;
      phase = 'shown'; trace('first surface shown');
      poll = timers.setInterval(tick, intervalMs);
      timeout = timers.setTimeout(() => { if (phase === 'shown') { release('timeout'); finish('timed out'); } }, timeoutMs);
    }, () => finish('failed'));
  }
  wc.on('did-navigate', navigated);
  win.once?.('closed', () => finish('closed'));
  controller.tick = tick;
  return controller;
}

/** Build-time drift check: the pinned workbench document must still allow this patchset's page. */
function assertUpstream(workbenchHtml) {
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]*)"/.exec(workbenchHtml)?.[1]?.replace(/\s+/g, ' ');
  const directive = name => new RegExp(`(?:^|;)\\s*${name}\\s([^;]*)`).exec(csp || '')?.[1]?.trim().split(' ') || [];
  if (!csp) throw new Error('overseer-first-surface: the pinned workbench.html has no Content-Security-Policy to review. Review the first-surface patchset before packaging.');
  if (!directive('style-src').includes("'unsafe-inline'")) throw new Error("overseer-first-surface: the pinned workbench no longer allows inline styles (style-src 'unsafe-inline'). Review the first-surface patchset before packaging.");
  if (!directive('img-src').includes('data:')) throw new Error('overseer-first-surface: the pinned workbench no longer allows data: images (img-src). Review the first-surface patchset before packaging.');
  if (!/<body[^>]*>\s*<\/body>/.test(workbenchHtml)) throw new Error('overseer-first-surface: the pinned workbench body is no longer empty. Review the first-surface patchset before packaging.');
  return true;
}

module.exports = { SURFACE_ID, MARKS, THEMES, PLACEHOLDER, themeFor, config, surface, pageScript, attach, assertUpstream, webviewOrigin };
