// Hidden multi-window fixtures need ONE focused document, not a permanently focused primary.
// Uses Electron's documented debugger transport; no OS activation or document/identity patching.
// Self-contained so quiet-launch can install this exact function before upstream code runs.
function installNativeWindowFocus({ BrowserWindow, log }) {
  let pending = Promise.resolve(), requested, latest = { available: false };
  const readyWindows = new WeakSet();
  const alive = () => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed());
  async function ready(win) {
    if (readyWindows.has(win)) return;
    await new Promise((resolve, reject) => {
      const clear = () => { win.webContents.removeListener('dom-ready', done); win.removeListener('closed', closed); };
      const done = () => { clear(); resolve(); };
      const closed = () => { clear(); reject(Error('Native focus target closed before its document was ready.')); };
      win.webContents.once('dom-ready', done); win.once('closed', closed);
    });
  }
  async function target(win) {
    if (!alive().includes(win)) throw Error('Native focus target is not an owned fixture window.');
    await ready(win);
    const debug = win.webContents.debugger;
    if (!debug.isAttached()) debug.attach('1.3');
    const [identity, tree] = await Promise.all([debug.sendCommand('Target.getTargetInfo'), debug.sendCommand('Page.getFrameTree')]);
    const targetId = identity?.targetInfo?.targetId, frameId = tree?.frameTree?.frame?.id;
    if (typeof targetId !== 'string' || typeof frameId !== 'string') throw Error('Native fixture target/frame identity unavailable.');
    return { windowId: win.id, targetId, frameId };
  }
  const controller = {
    target,
    get settled() { return pending; },
    get latest() { return latest; },
    focus(win) {
      requested = win.id;
      pending = pending.then(async () => {
        latest = { available: false, requested: win.id };
        if (!alive().includes(win)) throw Error('Native focus target is not an owned fixture window.');
        await ready(win);
        const windows = alive().filter(candidate => readyWindows.has(candidate));
        // Prepare all debugger agents before changing focus; a late agent restore must not
        // erase the intended document's emulation while its authority is being checked.
        const identities = await Promise.all(windows.map(target));
        // Clear every old authority before enabling the intended native document.
        for (const candidate of windows) {
          const debug = candidate.webContents.debugger;
          await debug.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
        }
        // Removing emulation is not a blur operation. Move Chromium's real page focus too;
        // this is WebContents.focus, never BrowserWindow/app activation or OS window focus.
        win.webContents.focus();
        await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
        // Page focus and a focused DOM frame are separate. Perform the normal workbench
        // focus action BEFORE requiring document.hasFocus; otherwise an emptied source
        // group can make that very action unreachable. Preserve an existing text input.
        const element = await win.webContents.executeJavaScript(`(() => {
          const active = document.activeElement;
          // Already-focused editors/inputs keep their exact caret and selection; no refocus.
          if (document.hasFocus()) return { active: true, unchanged: true, tag: active?.tagName };
          const selectors = ['.editor-group-container.active[tabindex]', '.part.sidebar .monaco-list[tabindex]',
            '.part.activitybar .action-item.checked a', '.part.activitybar .action-item a'];
          const candidates = [active, ...selectors.flatMap(selector => [...document.querySelectorAll(selector)].slice(0, 8))];
          const seen = new Set(), attempts = [];
          for (const node of candidates) {
            if (!node || seen.has(node) || node === document.body || node === document.documentElement || typeof node.focus !== 'function') continue;
            seen.add(node);
            const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
            if (!node.isConnected || node.disabled || !rect.width || !rect.height || style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) continue;
            node.focus({ preventScroll: true });
            const focused = document.hasFocus(); attempts.push({ tag: node.tagName, tabindex: node.tabIndex, selected: document.activeElement === node, focused });
            if (focused) {
              // If an existing input needed another control to establish its document frame,
              // restore that actual input, without changing text, selection or scroll values.
              const restore = active && active !== document.body && active !== document.documentElement && active !== node && active.isConnected && typeof active.focus === 'function';
              if (restore) active.focus({ preventScroll: true });
              return { tag: node.tagName, active: true, restored: !!restore && document.activeElement === active, attempts };
            }
          }
          return { active: false, attempts };
        })()`);
        const documents = await Promise.all(windows.map(async (candidate, index) => ({ id: candidate.id, targetId: identities[index].targetId, frameId: identities[index].frameId, focused: await candidate.webContents.executeJavaScript('document.hasFocus()') })));
        latest = { available: false, requested: win.id, element, documents };
        const focused = documents.filter(doc => doc.focused);
        if (focused.length !== 1 || focused[0].id !== win.id) {
          // On macOS WebContents focus is per-window first-responder state. Keep the
          // native/frame and BOTH real active-element observations so a duplicate authority
          // can be diagnosed without guessing a DOM focus/OS activation workaround.
          latest.nativeDocuments = await Promise.all(windows.map(async candidate => {
            const frame = candidate.webContents.focusedFrame;
            const observation = { id: candidate.id,
              webContentsFocused: typeof candidate.webContents.isFocused === 'function' ? candidate.webContents.isFocused() : null,
              focusedFrame: frame ? { routingId: frame.routingId, processId: frame.processId } : null };
            try { observation.active = await candidate.webContents.executeJavaScript(`(() => {
              const node = document.activeElement;
              return node ? { tag: String(node.tagName || '').slice(0, 40), id: String(node.id || '').slice(0, 80),
                tabindex: Number.isFinite(node.tabIndex) ? node.tabIndex : null, frame: node.tagName === 'IFRAME' } : null;
            })()`); } catch (error) { observation.error = error.message; }
            return observation;
          }));
          // Capture only bounded structural focus metadata after strict failure. Never read
          // input values, page text, account state or arbitrary attributes, and do not focus
          // additional candidates here: the next decision must use the observed DOM evidence.
          try { latest.candidates = await win.webContents.executeJavaScript(`(() => {
            const describe = node => {
              if (!node) return null;
              const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
              return { tag: String(node.tagName || '').slice(0, 40), id: String(node.id || '').slice(0, 80),
                tabindex: Number.isFinite(node.tabIndex) ? node.tabIndex : null, hasTabindex: node.hasAttribute('tabindex'),
                focusMethod: typeof node.focus === 'function', contentEditable: !!node.isContentEditable,
                connected: !!node.isConnected, disabled: !!node.disabled, width: rect.width, height: rect.height,
                visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && !['hidden', 'collapse'].includes(style.visibility) };
            };
            const selectors = ['.editor-group-container.active[tabindex]', '.editor-group-container.active',
              '.part.sidebar .monaco-list[tabindex]', '.part.editor .editor-group-container.active',
              '.part.activitybar .action-item.checked a', '.part.activitybar .action-item a'];
            return { schema: 1, active: describe(document.activeElement), selectors: selectors.map(selector => {
              const nodes = [...document.querySelectorAll(selector)]; return { selector, count: nodes.length, nodes: nodes.slice(0, 8).map(describe) };
            }) };
          })()`); } catch (error) { latest.candidateError = error.message; }
          throw Error('Native fixture document focus did not match its requested window.');
        }
        latest.available = true; log('native document focus', latest);
        return latest;
      }).catch(error => { latest = { ...latest, available: false, error: error.message }; log('native document focus failed', latest); return latest; });
      return pending;
    },
    created(win) {
      if (requested === undefined) requested = win.id;
      win.webContents.once('dom-ready', () => {
        readyWindows.add(win);
        const target = alive().find(candidate => candidate.id === requested);
        if (target) controller.focus(target);
      });
    },
  };
  return controller;
}
module.exports = { installNativeWindowFocus };
