// Test-only Chrome DevTools Protocol driver for a real VS Code window.
// Adapted from Branch Diff's test/webview-driver.js (MIT). Drives the workbench with
// real keyboard input, reads DOM state, captures screenshots and reaches webviews.
const fs = require('fs');
const path = require('path');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

class Cdp {
  constructor(socket, { nativeWindowFocus = false, focusWorkbenchWindow, workbenchTargetId } = {}) {
    this.nativeWindowFocus = nativeWindowFocus; this.focusWorkbenchWindow = nativeWindowFocus ? focusWorkbenchWindow : undefined;
    this.workbenchTargetId = nativeWindowFocus ? workbenchTargetId : undefined;
    this.socket = socket; this.next = 0; this.pending = new Map(); this.contexts = new Map(); this.targets = new Map(); this.errors = [];
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id); if (!pending) return;
        this.pending.delete(message.id); clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
      } else if (message.method === 'Runtime.executionContextCreated') {
        this.contexts.set(message.sessionId + ':' + message.params.context.id, { sessionId: message.sessionId, id: message.params.context.id, origin: message.params.context.origin });
      } else if (message.method === 'Target.detachedFromTarget') {
        this.forgetSession(message.params.sessionId);
      } else if (message.method === 'Runtime.executionContextsCleared') {
        for (const [key,context] of this.contexts) if (context.sessionId === message.sessionId) this.contexts.delete(key);
      } else if (message.method === 'Runtime.executionContextDestroyed') {
        this.contexts.delete(message.sessionId + ':' + message.params.executionContextId);
      } else if (message.method === 'Runtime.exceptionThrown') this.errors.push(message.params.exceptionDetails);
      else if (message.method === 'Input.dragIntercepted') this.dragData = message.params.data;
    });
  }

  forgetSession(sessionId) {
    for (const [target,session] of this.targets) if (session === sessionId) this.targets.delete(target);
    for (const [key,context] of this.contexts) if (context.sessionId === sessionId) this.contexts.delete(key);
  }

  /** Drags from one point to another with real HTML drag events (Input.setInterceptDrags). */
  async drag(from, to) {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    this.dragData = undefined;
    await this.call('Input.setInterceptDrags', { enabled: true }, this.workbench);
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, button: 'none' }, this.workbench);
    await this.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 }, this.workbench);
    for (let i = 1; i <= 6 && !this.dragData; i++) {
      await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6, button: 'left', buttons: 1 }, this.workbench);
      await delay(60);
    }
    const data = this.dragData;
    if (data) {
      // Hover like a real drag: Chromium sends `dragover` only once the target under the pointer stays the same.
      for (const type of ['dragEnter', 'dragOver', 'dragOver', 'dragOver', 'drop']) { await this.call('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data }, this.workbench); await delay(120); }
    }
    await this.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 }, this.workbench);
    await this.call('Input.setInterceptDrags', { enabled: false }, this.workbench);
    return data;
  }

  call(method, params = {}, sessionId, timeout = 20000) {
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, timeout);
      this.pending.set(id, { resolve, reject, timer }); this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  static async connect(profileDir, options) {
    const file = path.join(profileDir, 'DevToolsActivePort');
    for (let i = 0; i < 120 && !fs.existsSync(file); i++) await delay(250);
    let socket;
    for (let attempt = 0; ; attempt++) {
      try {
        const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
        socket = new WebSocket('ws://127.0.0.1:' + lines[0] + lines[1]);
        await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', () => reject(new Error('CDP socket error')), { once: true }); });
        break;
      } catch (error) {
        if (attempt > 40) throw error;
        await delay(500);
      }
    }
    const cdp = new Cdp(socket, options);
    await cdp.attachWorkbench();
    return cdp;
  }

  async attachWorkbench({ singleAttempt = false } = {}) {
    for (let attempt = 0; attempt < (singleAttempt ? 1 : 120); attempt++) {
      const { targetInfos } = await this.call('Target.getTargets');
      const pages = targetInfos.filter(t => t.type === 'page' && (this.workbenchTargetId ? t.targetId === this.workbenchTargetId : t.url.includes('workbench'))).reverse();
      for (const page of pages) {
        const { sessionId } = await this.call('Target.attachToTarget', { targetId: page.targetId, flatten: true });
        await this.call('Runtime.enable', {}, sessionId);
        // A launch can briefly expose both the discarded startup page and the actual workbench.
        // Probe each with a short bound instead of pinning the driver to the first stale target.
        const ready = await this.call('Runtime.evaluate', { expression: '!!document.querySelector(".monaco-workbench .part.activitybar, .monaco-workbench .part.editor")', returnByValue: true }, sessionId, 3000)
          .then(result => !!result.result?.value, () => false);
        if (!ready) { await this.call('Target.detachFromTarget', { sessionId }).catch(() => {}); continue; }
        this.workbench = sessionId;
        this.attachedWorkbenchTargetId = page.targetId;
        this.targets.set(page.targetId, sessionId);
        // Behave as focused even when the test window is not the frontmost app (CDP input does not
        // activate the window; without this, focus() in webviews is dropped immediately).
        if (!this.nativeWindowFocus) await this.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
        await this.call('Page.enable', {}, sessionId);
        return;
      }
      if (!singleAttempt) await delay(250);
    }
    const { targetInfos } = await this.call('Target.getTargets');
    const diagnostics = [];
    for (const page of targetInfos.filter(t => t.type === 'page')) {
      const { sessionId } = await this.call('Target.attachToTarget', { targetId: page.targetId, flatten: true });
      const probe = await this.call('Runtime.evaluate', { expression: '({url:location.href,title:document.title,readyState:document.readyState,errorPage:!!document.querySelector("#main-frame-error"),bodyChildren:document.body?.children.length})', returnByValue: true }, sessionId);
      diagnostics.push(probe.result?.value); await this.call('Target.detachFromTarget', { sessionId });
    }
    throw new Error('VS Code workbench page not found: ' + JSON.stringify(diagnostics));
  }

  async evalWorkbench(expression) {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, this.workbench);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }

  /** Native fixture discovery must finish before its exact native target is resolved. */
  async bindWorkbenchTarget(targetId) {
    if (!this.nativeWindowFocus || typeof targetId !== 'string' || !targetId) throw Error('Exact native target binding requires opt-in native fixture mode.');
    this.workbenchTargetId = targetId;
    if (this.attachedWorkbenchTargetId !== targetId) {
      const previous = this.workbench;
      // Discovery already completed. Resolve the observed exact target once, using the same
      // ready-DOM probe; do not start a second readiness loop or add a new wait budget.
      await this.attachWorkbench({ singleAttempt: true });
      if (previous && previous !== this.workbench) {
        await this.call('Target.detachFromTarget', { sessionId: previous });
        this.forgetSession(previous);
      }
    }
    if (this.attachedWorkbenchTargetId !== targetId) throw Error('The native workbench target did not match its requested identity.');
  }

  /** clip (optional): { x, y, width, height } in page pixels. */
  async screenshot(file, clip) {
    // A screenshot waits for the window's next frame, which a loaded machine draws later: up to 60 s (AC-149).
    const { data } = await this.call('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, this.workbench, 60000);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  /** Let native input reach DOM handlers and two actual painted frames.
   * A command may replace its workbench context (reload/close); its caller then
   * owns the new-context assertion. Other acknowledgement failures stay fatal. */
  async renderedInput() {
    // An input can close its own window (Return on an auxiliary Agent window): that window never
    // renders another frame and its evaluation never answers. Bound the wait; a page that is
    // still open answers in a frame or two.
    let timer;
    const rendered = this.evalWorkbench('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    try {
      await Promise.race([rendered, new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
    } catch (error) {
      if (!/Execution context was destroyed|Cannot find context with specified id|Cannot find default execution context|Session with given id not found|Inspected target navigated or closed/.test(error.message)) throw error;
    } finally { clearTimeout(timer); rendered.catch(() => {}); }
  }

  async key(key, { meta = false, shift = false, ctrl = false, alt = false } = {}) {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    const modifiers = (alt ? 1 : 0) | (ctrl ? 2 : 0) | (meta ? 4 : 0) | (shift ? 8 : 0);
    const codes = { Enter: [13, 'Enter', '\r'], Escape: [27, 'Escape'], Tab: [9, 'Tab'], ArrowDown: [40, 'ArrowDown'], ArrowUp: [38, 'ArrowUp'], Backspace: [8, 'Backspace'], PageDown: [34, 'PageDown'], End: [35, 'End'], Home: [36, 'Home'], F6: [117, 'F6'], F10: [121, 'F10'], ContextMenu: [93, 'ContextMenu'], '.': [190, 'Period', '.'], ArrowRight: [39, 'ArrowRight'], ArrowLeft: [37, 'ArrowLeft'], Delete: [46, 'Delete'] };
    for (const digit of '123456789') codes[digit] = [digit.charCodeAt(0), 'Digit' + digit, digit];
    const [keyCode, code, text] = codes[key] || [key.toUpperCase().charCodeAt(0), 'Key' + key.toUpperCase()];
    const base = { modifiers, windowsVirtualKeyCode: keyCode, key: codes[key] ? key : (shift ? key.toUpperCase() : key), code };
    // Chromium's Mac editing action is separate from the DOM key identity.
    // Native key codes are platform-specific; a Windows code is not a Mac code.
    const commands = process.platform === 'darwin' && code === 'KeyA' && meta && !ctrl && !alt && !shift ? { commands: ['selectAll'] } : {};
    await this.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...commands }, this.workbench);
    if (text && !meta && !ctrl) await this.call('Input.dispatchKeyEvent', { type: 'char', ...base, text }, this.workbench);
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.workbench);
    await this.renderedInput();
  }

  async type(text) {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    await this.call('Input.insertText', { text }, this.workbench);
    await this.renderedInput();
  }

  async click(x, y, { button = 'left' } = {}) {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.call('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 }, this.workbench);
    }
    await this.renderedInput();
  }

  async move(x, y) {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' }, this.workbench);
    await this.renderedInput();
  }

  async wheel(x, y, deltaY) {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    await this.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY }, this.workbench);
    await this.renderedInput();
  }

  async waitFor(expression, timeout = 20000, label = expression) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try { last = await this.evalWorkbench(expression); if (last) return last; } catch (e) { last = e.message; }
      await delay(25);
    }
    throw new Error(`Timed out waiting for ${label} (last: ${JSON.stringify(last)})`);
  }

  /** Moves keyboard focus out of a webview so workbench shortcuts reach VS Code. */
  async focusWorkbench() {
    if (this.focusWorkbenchWindow) await this.focusWorkbenchWindow();
    // Blurring a webview leaves focus on <body>, where the first key press misses VS Code's
    // keybindings; put it on a real workbench element instead (the Hierarchy is a webview view, so the
    // side bar's own element is its pane header).
    await this.evalWorkbench(`(() => { const a = document.activeElement; if (a && a.tagName === 'IFRAME') a.blur();
      if (document.activeElement && document.activeElement !== document.body) return true;
      for (const sel of ['.part.sidebar .monaco-list[tabindex]', '.part.sidebar .pane-header[tabindex]', '.part.editor .editor-group-container.active', '.part.activitybar .action-item.checked a', '.part.activitybar .action-item a', '.part.statusbar .statusbar-item a', '.part.statusbar .statusbar-item [tabindex]']) {
        const el = document.querySelector(sel); if (!el) continue; el.focus(); if (document.activeElement === el) return true; }
      return false; })()`).catch(() => {});
  }

  /**
   * Runs a command by its command-palette title.
   *
   * By default VS Code runs it from the fixture's extension host (the host probe, test/ui/host-api.js),
   * resolved from its title to its id: no command palette, keyboard or OS focus is involved, so
   * scenarios can run side by side on one desktop. `{ palette: true }` keeps the real command
   * palette, for a check of the palette itself; a scenario that uses it is marked EXCLUSIVE and
   * test-all runs it with the desktop to itself. A window without a host probe (a second window
   * of the same app, an owner session) uses the palette too, and so is exclusive as well.
   */
  async command(title, { palette = false } = {}) {
    if (!palette && this.host) return this.hostCommand(title);
    if (process.env.OVERSEER_TEST_UI_PARALLEL === '1') {
      throw new Error(`${palette ? 'The real command palette' : 'The command palette (this window has no host probe)'} is not safe beside other scenarios (${title}): mark the scenario EXCLUSIVE with its reason`);
    }
    return this.paletteCommand(title);
  }

  /** The command id for a palette title: contributed commands from every installed extension's
   * manifest, then the workbench's own titles below. An unknown or ambiguous title fails. */
  async commandId(title) {
    const norm = t => String(t).replace(/(?:…|[.]{3})$/, '').trim();
    this.host.commandTable ||= await this.host.commands();
    const table = this.host.commandTable, wanted = norm(title);
    const ids = [...new Set(table.contributed.filter(c => !c.hidden && norm(c.category ? `${c.category}: ${c.title}` : c.title) === wanted).map(c => c.id))];
    if (ids.length > 1) throw new Error(`Ambiguous command title ${JSON.stringify(title)}: ${ids.join(', ')}`);
    if (ids.length) return ids[0];
    const id = WORKBENCH_COMMANDS[wanted];
    if (!id) throw new Error(`Unknown command title ${JSON.stringify(title)}: not contributed by an installed extension and not in cdp.js WORKBENCH_COMMANDS`);
    if (!table.registered.includes(id)) {
      // Registered ids can grow while the window starts; read them once more before failing.
      table.registered = (await this.host.commands()).registered;
      if (!table.registered.includes(id)) throw new Error(`Command ${id} (${title}) is not registered in this VS Code`);
    }
    return id;
  }

  /** Runs `title` through the extension host and waits for its real completion, or for the
   * question it asks (a quick pick, an input, a dialog or a notification), whichever comes first. */
  async hostCommand(title) {
    return this.hostRun(await this.commandId(title), [], title);
  }

  /**
   * Runs command `id` with `args` through the extension host, as hostCommand does for a title. For
   * scenarios that once posted the command from a webview: a webview may run only its allowlisted
   * actions (extension/src/webview-commands.js), so Talk, Select Agent or Reload Window go this way.
   */
  async run(id, args = [], title = id) {
    if (!this.host) throw new Error(`This window has no host probe to run ${id}`);
    return this.hostRun(id, args, title);
  }

  async hostRun(id, explicitArgs, title) {
    // A command that asked a question earlier and has since failed is reported here, not lost.
    for (const [ticket, earlier] of this.hostPending || []) {
      const state = await this.host.call('result', { ticket }).catch(() => ({ state: 'done' }));
      if (state.state === 'failed') { this.hostPending.delete(ticket); throw new Error(`Command ${earlier} failed: ${state.error}`); }
      if (state.state === 'done') this.hostPending.delete(ticket);
    }
    // As the palette would: keyboard focus leaves a webview for the workbench before the command
    // runs, and returns there when it closes. DOM focus only; nothing native.
    await this.focusWorkbench();
    const asked = `(() => { const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
      return { quick: shown(document.querySelector('.quick-input-widget')), dialog: shown(document.querySelector('.monaco-dialog-box')),
        toasts: [...document.querySelectorAll('.notifications-toasts .notification-toast')].filter(shown).length }; })()`;
    const before = await this.evalWorkbench(asked);
    const origin = await this.evalWorkbench('performance.timeOrigin');
    const composerCompletion = id === 'overseer.newAgent' ? await require('./composer-command-ready')(this) : undefined;
    // Scenarios run "Overseer: Toggle Agent Grid" to show the grid (what it did in VS Code). In the
    // standalone app the main window's Agent grid button also closes a grid already in its slot, so the scenarios' command asks to open: it shows or focuses the grid, never closes it.
    const args = explicitArgs.length ? explicitArgs : id === 'overseer.toggleGrid' && process.env.OVERSEER_STANDALONE_TEST_BUILD ? [{ open: true }] : [];
    try {
      let ticket;
      for (let waited = false; ;) {
        try { ticket = await this.host.begin(id, args); break; }
        catch (error) {
          // The probe's socket is briefly absent while its extension host restarts (a reload just
          // before). Nothing was sent; wait for the channel once more.
          if (!['ENOENT', 'ECONNREFUSED'].includes(error.code) || waited) throw error;
          this.host.reset(); waited = true;
        }
      }
      // Reloading destroys the host that ran it; the caller asserts the new document.
      if (id === 'workbench.action.reloadWindow') return title;
      const end = Date.now() + 30000;
      for (;;) {
        let state;
        try { state = await this.host.call('result', { ticket }); }
        catch (error) {
          // The host that ran it is gone. That is the command's own doing only when it replaced
          // this window's document (as the palette accepted for Reload Window); the caller then
          // reconnects and asserts the new window. Otherwise the failure stands.
          if (!(['ENOENT', 'ECONNREFUSED'].includes(error.code) || /closed without a response/.test(error.message)) || !await this.documentReplaced(origin)) throw error;
          return title;
        }
        if (state.state === 'failed') throw new Error(`Command ${title} (${id}) failed: ${state.error}`);
        if (state.state === 'done') break;
        const now = await this.evalWorkbench(asked).catch(() => null);
        if (now && (now.quick && !before.quick || now.dialog && !before.dialog || now.toasts > before.toasts)) {
          (this.hostPending ||= new Map()).set(ticket, title);
          break;
        }
        if (Date.now() > end) throw new Error(`Command ${title} (${id}) neither finished nor asked anything in 30 s`);
        await delay(25);
      }
      await composerCompletion?.wait();
      return title;
    } finally {
      await composerCompletion?.stop();
    }
  }

  /** Whether this window's workbench document was replaced (reloaded or closed) since `origin`. */
  async documentReplaced(origin, ms = 15000) {
    for (const end = Date.now() + ms; Date.now() < end; await delay(100)) {
      try { if (await this.evalWorkbench('performance.timeOrigin') !== origin) return true; }
      catch (error) { if (/Execution context was destroyed|Cannot find context with specified id|Cannot find default execution context|Session with given id not found|Inspected target navigated or closed|CDP timeout/.test(error.message)) return true; throw error; }
    }
    return false;
  }

  /** Runs a command through the real command palette ({ palette: true }). */
  async paletteCommand(title) {
    // Passive diagnostics only: keep the original native key/pointer path and
    // fail on lost ownership. Record the actual transition instead of retrying it.
    await this.evalWorkbench(`(() => {
      const trace = window.__overseerCommandTrace ||= { rows: [], installed: false };
      trace.rows = [];
      const note = (event, e) => {
        const active = document.activeElement, quick = document.querySelector('.quick-input-widget input');
        trace.rows.push({ at: performance.now(), event, key: e?.key,
          active: active?.tagName, id: active?.id, role: active?.getAttribute('role'),
          related: e?.relatedTarget?.tagName, focused: document.hasFocus(),
          quickVisible: !!quick?.getClientRects().length, quickValue: quick?.value });
        if (trace.rows.length > 64) trace.rows.shift();
      };
      if (!trace.installed) {
        for (const event of ['focusin','focusout','keydown']) document.addEventListener(event, e => note(event,e), true);
        for (const event of ['focus','blur']) window.addEventListener(event, e => note('window-'+event,e));
        trace.installed = true;
      }
      note('command-start');
    })()`).catch(() => {});
    for (let attempt = 0; ; attempt++) {
      await this.focusWorkbench();
      await this.key('p', { meta: true, shift: true });
      try { await this.waitFor(`(() => { const input = document.querySelector('.quick-input-widget input');
        return !!input && input === document.activeElement && input.getClientRects().length > 0 && input.value.startsWith('>');
      })()`, 5000, 'focused command palette'); break; }
      catch (error) {
        if (attempt >= 1) throw error;
        // Keyboard focus can stay inside a webview's own frame; click a neutral workbench spot.
        const p = await this.evalWorkbench(`(() => { const b = document.querySelector('.part.statusbar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        await this.click(p.x, p.y); await delay(300);
      }
    }
    // A focused DOM input does not prove Electron routes native keyboard input
    // there. Hand off ownership with one real, freshly hit-tested input click.
    const inputPoint = await this.evalWorkbench(`(() => {
      const input = document.querySelector('.quick-input-widget input');
      if (!input || input !== document.activeElement || !input.value.startsWith('>')) return null;
      const b = input.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
      if (!(b.width > 0 && b.height > 0) || document.elementFromPoint(x, y) !== input) return null;
      return { x, y };
    })()`);
    if (!inputPoint) throw new Error(`Command palette input is not focused and hit-testable before entering ${title}: ${JSON.stringify({quick:await this.quickInputState(),trace:await this.evalWorkbench('window.__overseerCommandTrace?.rows').catch(() => [])})}`);
    await this.click(inputPoint.x, inputPoint.y);
    // Use native Select All so Monaco's input state owns the replacement too.
    // DOM setSelectionRange alone can be restored before Input.insertText arrives.
    const query = '>' + title;
    await this.key('a', process.platform === 'darwin' ? { meta: true } : { ctrl: true });
    const selected = await this.waitFor(`(() => {
      const input = document.activeElement;
      if (!input?.matches('.quick-input-widget input') || !input.getClientRects().length || !input.value.startsWith('>')) return false;
      return input.selectionStart === 0 && input.selectionEnd === input.value.length;
    })()`, 5000, `native command input selection ${title}`).catch(() => false);
    if (!selected) throw new Error(`Command palette lost focus or selection before entering ${title}: ${JSON.stringify({quick:await this.quickInputState(),trace:await this.evalWorkbench('window.__overseerCommandTrace?.rows').catch(() => [])})}`);
    // Observe native input before Monaco's filter listener runs. A matching command
    // can legitimately rank second; its old pre-filter row must still never execute.
    const observing = await this.evalWorkbench(`(() => {
      const w = document.querySelector('.quick-input-widget'), input = w?.querySelector('input');
      if (!w || input !== document.activeElement) return false;
      w.__overseerCommandFilter?.stop();
      const state = { query: ${JSON.stringify(query)}, sameQuery: input.value === ${JSON.stringify(query)}, inputSeen: false, generation: 0 };
      const observer = new MutationObserver(records => {
        if (state.inputSeen && records.some(record => {
          if (record.type === 'attributes' && !['aria-label', 'data-index'].includes(record.attributeName)) return false;
          const node = record.target.nodeType === 3 ? record.target.parentElement : record.target;
          return !!node?.closest?.('.monaco-list');
        })) state.generation++;
      });
      const onInput = event => {
        if (event.target !== input || input.value !== state.query) return;
        observer.takeRecords(); // Discard pending mutations from the previous query.
        state.inputSeen = true; state.generation = 0;
      };
      state.stop = () => { observer.disconnect(); w.removeEventListener('input', onInput, true); delete w.__overseerCommandFilter; };
      w.__overseerCommandFilter = state;
      w.addEventListener('input', onInput, true);
      observer.observe(w, { subtree: true, childList: true, characterData: true, attributes: true });
      return true;
    })()`);
    if (!observing) throw new Error('Command palette lost focus before observing filter ' + title);
    const composerCompletion = title === 'Overseer: New Agent' ? await require('./composer-command-ready')(this) : undefined;
    let executingReload = false;
    try {
      await this.type(query);
      try {
        await this.waitFor(`document.activeElement?.matches('.quick-input-widget input') &&
          document.activeElement.value === ${JSON.stringify(query)}`, 5000, `command query ${title}`);
      } catch (error) {
        throw new Error(`${error.message}; observed palette: ${JSON.stringify({quick:await this.quickInputState(),trace:await this.evalWorkbench('window.__overseerCommandTrace?.rows').catch(() => [])})}`);
      }
      const row = await this.waitFor(`(async () => {
        const w = document.querySelector('.quick-input-widget'), state = w?.__overseerCommandFilter;
        const input = w?.querySelector('input');
        const ownsQuery = () => w && w.style.display !== 'none' && input === document.activeElement && input.value === ${JSON.stringify(query)} && state?.inputSeen && (state.sameQuery || state.generation > 0);
        if (!ownsQuery()) return null;
        const labelOf = item => item.querySelector('.label-name')?.textContent.trim() || item.getAttribute('aria-label') || '';
        const target = () => [...w.querySelectorAll('.monaco-list-row')].find(item => {
          if (!item.querySelector('.quick-input-list-entry:not(.quick-input-list-separator-as-item)') || item.getAttribute('aria-disabled') === 'true' || labelOf(item).replace(/(?:…|[.]{3})$/, '') !== ${JSON.stringify(title.replace(/(?:…|[.]{3})$/, ''))}) return false;
          const b = item.getBoundingClientRect(); return b.width > 0 && b.height > 0;
        });
        const item = target(); if (!item) return null;
        const before = item.getBoundingClientRect(), generation = state.generation;
        // Confirm the exact filtered row survives actual render frames, without
        // assuming relevance ranking or sleeping/retyping until it happens to pass.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (!ownsQuery() || state.generation !== generation || target() !== item) return null;
        const b = item.getBoundingClientRect();
        if (b.left !== before.left || b.top !== before.top || b.width !== before.width || b.height !== before.height) return null;
        const x = b.left + b.width / 2, y = b.top + b.height / 2;
        if (!item.contains(document.elementFromPoint(x, y))) return null;
        return { x, y, label: labelOf(item) };
      })()`, 5000, `command result ${title}`);
      executingReload = title === 'Developer: Reload Window';
      await this.click(row.x, row.y);
      // Observe command acceptance instead of sleeping after every palette action.
      // A command may close the palette or replace it with its own quick pick.
      // Keep the original query's disappearance bounded; never click or type again.
      await this.waitFor(`(() => {
        const widget = document.querySelector('.quick-input-widget');
        return !widget || widget.style.display === 'none' ||
          widget.querySelector('input')?.value !== ${JSON.stringify(query)};
      })()`, 5000, `command accepted ${title}`);
      await composerCompletion?.wait();
      return row.label;
    } catch (error) {
      // The exact Reload command intentionally destroys its inspected target.
      // Only accept this acknowledgement after selecting and clicking its real
      // filtered row. The caller must reconnect and assert restored state.
      if (executingReload && error.message === 'Inspected target navigated or closed') return title;
      const observed = await this.quickInputState().catch(() => null);
      const filter = await this.evalWorkbench(`(() => { const s = document.querySelector('.quick-input-widget')?.__overseerCommandFilter; return s ? { inputSeen: s.inputSeen, sameQuery: s.sameQuery, generation: s.generation } : null; })()`).catch(() => null);
      throw new Error(`${error.message}; filtered command diagnostics: ${JSON.stringify({ observed, filter })}`);
    } finally {
      await composerCompletion?.stop();
      await this.evalWorkbench(`document.querySelector('.quick-input-widget')?.__overseerCommandFilter?.stop()`).catch(() => {});
    }
  }

  quickInputState() {
    return this.evalWorkbench(`(() => { const w = document.querySelector('.quick-input-widget'); if (!w || w.style.display === 'none') return null;
      return { title: w.querySelector('.quick-input-title')?.textContent || '', rows: [...w.querySelectorAll('.monaco-list-row')].map(r => r.getAttribute('aria-label') || r.textContent).slice(0, 20), value: w.querySelector('input')?.value }; })()`);
  }

  async waitQuickTitle(fragment, timeout = 20000) {
    return this.waitFor(`(() => { const w = document.querySelector('.quick-input-widget'); return !!w && w.style.display !== 'none' && (w.querySelector('.quick-input-title')?.textContent || '').includes(${JSON.stringify(fragment)}); })()`, timeout, 'quick input ' + fragment);
  }

  /** Picks a quick-pick item by typing a filter and pressing Enter. */
  async pick(titleFragment, filter) {
    await this.waitQuickTitle(titleFragment);
    const point = await this.evalWorkbench(`(() => {
      const w = document.querySelector('.quick-input-widget'), input = w?.querySelector('input');
      if (!w || w.style.display === 'none' || !input?.getClientRects().length ||
          !(w.querySelector('.quick-input-title')?.textContent || '').includes(${JSON.stringify(titleFragment)})) return null;
      const r = input.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      return r.width > 0 && r.height > 0 && document.elementFromPoint(x, y) === input ? {x, y, value:input.value} : null;
    })()`);
    if (!point) throw new Error('Quick pick input is not hit-testable: ' + titleFragment);
    // A DOM-focused input can still lack Electron's native keyboard ownership.
    // Hand off once through the real pointer, never replay the selected action.
    await this.click(point.x, point.y);
    const query = filter || point.value;
    if (filter) await this.key('a', process.platform === 'darwin' ? {meta: true} : {ctrl: true});
    const armed = await this.evalWorkbench(`(() => {
      const w = document.querySelector('.quick-input-widget'), input = w?.querySelector('input');
      if (!input || input !== document.activeElement || w.style.display === 'none') return false;
      const state = w.__overseerPickFilter = {inputSeen:false, sameQuery:input.value === ${JSON.stringify(query)}, generation:0};
      const onInput = () => { state.observer.takeRecords(); state.inputSeen = input.value === ${JSON.stringify(query)}; state.generation = 0; };
      state.observer = new MutationObserver(records => {
        if (state.inputSeen && records.some(record => record.target.closest?.('.monaco-list'))) state.generation++;
      });
      state.observer.observe(w, {subtree:true, childList:true, characterData:true, attributes:true});
      w.addEventListener('input', onInput, true);
      state.stop = () => { state.observer.disconnect(); w.removeEventListener('input', onInput, true); delete w.__overseerPickFilter; };
      return true;
    })()`);
    if (!armed) throw new Error('Quick pick lost focus before entering filter: ' + titleFragment);
    try {
      if (filter) await this.type(query);
      await this.waitFor(`(() => {
        const w = document.querySelector('.quick-input-widget'), input = w?.querySelector('input'), state = w?.__overseerPickFilter;
        const title = w?.querySelector('.quick-input-title')?.textContent || '';
        const row = w?.querySelector('.monaco-list-row.focused');
        return w?.style.display !== 'none' && title.includes(${JSON.stringify(titleFragment)}) && input === document.activeElement &&
          input?.value === ${JSON.stringify(query)} && state && (state.sameQuery || state.inputSeen && state.generation > 0) &&
          !!row?.querySelector('.quick-input-list-entry:not(.quick-input-list-separator-as-item)');
      })()`, 5000, 'filtered quick pick ' + titleFragment);
      await this.key('Enter');
      await delay(300);
    } catch (error) {
      throw new Error(error.message + '; quick pick: ' + JSON.stringify(await this.quickInputState().catch(() => null)));
    } finally {
      await this.evalWorkbench(`document.querySelector('.quick-input-widget')?.__overseerPickFilter?.stop()`).catch(() => {});
    }
  }

  async input(titleFragment, text) {
    await this.waitQuickTitle(titleFragment);
    if (text) {
      // A late webview focus can take the keyboard after the input box opened. Give it back to the
      // box (DOM focus keeps the box's own selection) before typing, rather than type elsewhere.
      await this.waitFor(`(() => {
        const w = document.querySelector('.quick-input-widget'), input = w?.querySelector('input');
        if (!w || w.style.display === 'none' || !input?.getClientRects().length) return false;
        if (document.activeElement !== input) input.focus();
        return document.activeElement === input;
      })()`, 5000, 'focused input box ' + titleFragment);
      await this.type(text);
    }
    await delay(150);
    await this.key('Enter');
    await delay(300);
  }

  /** Finds a webview execution context whose document satisfies `probe`. */
  async webview(probe, timeout = 30000) {
    const end = Date.now() + timeout;
    // One call into a frame being torn down (an Agent moved into its own window) can go unanswered
    // until call()'s 20-second timeout, which used up the whole budget before the new frame was
    // ever probed. Each call here gets at most 2 seconds, so a stuck frame costs one short wait.
    const step = () => Math.max(250, Math.min(2000, end - Date.now()));
    // Every window's webviews are targets of the one browser, and a webview has the same origin in
    // each window (Overseer's composer opens in every window). The other window's copy can sit in a
    // background tab that never renders: picking it returns a frame whose animation frames never
    // come. Frames of this connection's own window are tried first; other windows stay reachable.
    if (this.ownWindowFor !== this.workbench) {
      this.ownWindowFor = this.workbench;
      this.ownWindow = this.workbench ? (await this.call('Target.getTargetInfo', {}, this.workbench, step()).catch(() => null))?.targetInfo?.targetId : undefined;
    }
    while (Date.now() < end) {
      // A loaded browser can answer one listing late: that costs one step, not the whole budget.
      let targetInfos;
      try { ({ targetInfos } = await this.call('Target.getTargets', {}, undefined, step())); }
      catch (error) { if (!/^CDP timeout/.test(error.message) || Date.now() >= end) throw error; continue; }
      const liveTargets=new Set(targetInfos.map(target=>target.targetId));
      for (const [target,session] of this.targets) if (!liveTargets.has(target)) this.forgetSession(session);
      for (const target of targetInfos.filter(t => ['iframe', 'webview', 'page'].includes(t.type))) {
        if (this.targets.has(target.targetId)) continue;
        try {
          const { sessionId } = await this.call('Target.attachToTarget', { targetId: target.targetId, flatten: true }, undefined, step());
          // Kept once attached: a Runtime.enable slower than the step still reports its contexts later.
          this.targets.set(target.targetId,sessionId);
          await this.call('Runtime.enable', {}, sessionId, step()).catch(error => { if (!/^CDP timeout/.test(error.message)) { this.targets.delete(target.targetId); throw error; } });
          if (!this.nativeWindowFocus) await this.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId, step()).catch(() => {});
        } catch {}
      }
      const contexts = [...this.contexts.values()].reverse();
      if (this.ownWindow) {
        const parents = new Map(targetInfos.map(target => [target.targetId, target.parentId]));
        const sessionTargets = new Map([...this.targets].map(([target, session]) => [session, target]));
        const inOwnWindow = context => {
          if (context.sessionId === this.workbench) return true;
          for (let target = sessionTargets.get(context.sessionId), depth = 0; target && depth < 8; target = parents.get(target), depth++) if (target === this.ownWindow) return true;
          return false;
        };
        contexts.sort((a, b) => inOwnWindow(b) - inOwnWindow(a)); // stable: newest first within each group
        // A second window of the same app (Session.secondWindow) only ever reads its own views.
        if (this.ownWindowOnly) contexts.splice(0, contexts.length, ...contexts.filter(inOwnWindow));
      } else if (this.ownWindowOnly) contexts.length = 0;
      for (const context of contexts) {
        try {
          const result = await this.call('Runtime.evaluate', { expression: probe, contextId: context.id, returnByValue: true }, context.sessionId, step());
          if (result.result?.value) { const frame = new Frame(this, context); frame.probe = probe; return frame; }
        } catch {}
      }
      await delay(300);
    }
    throw new Error('Webview not found for probe ' + probe);
  }

  /** Every live webview document that satisfies `probe` (by default: Overseer's views and the review). */
  async webviews(probe = `!!(document.getElementById('diffs') || document.querySelector('.view-chat, .view-grid, .view-composer'))`) {
    await this.webview('true', 2000).catch(() => {}); // attaches to every webview target first
    const frames = [], seen = new Set();
    for (const context of this.contexts.values()) {
      try {
        // One frame per document: a document can be reachable through more than one context.
        const result = await this.call('Runtime.evaluate', { expression: `(${probe}) ? (window.__cdpDocId ||= Math.random().toString(36).slice(2)) : ''`, contextId: context.id, returnByValue: true }, context.sessionId);
        const id = result.result?.value;
        if (id && !seen.has(id)) { seen.add(id); frames.push(new Frame(this, context)); }
      } catch {}
    }
    return frames;
  }

  close() { this.socket.close(); }
}

// The workbench's own palette titles that scenarios use, by command id (contributed commands are
// read from the extension manifests instead). cdp.commandId checks each id is registered.
const WORKBENCH_COMMANDS = {
  'Chat: Open Chat': 'workbench.action.chat.open',
  'Developer: Open URL': 'workbench.action.url.openUrl',
  'Developer: Reload Webviews': 'workbench.action.webview.reloadWebviewAction',
  'Developer: Reload Window': 'workbench.action.reloadWindow',
  'New Window': 'workbench.action.newWindow',
  'File: Open Folder': 'workbench.action.files.openFolder',
  'File: Open Recent': 'workbench.action.openRecent',
  'Go to File': 'workbench.action.quickOpen',
  'Notifications: Clear All Notifications': 'notifications.clearAll',
  'Notifications: Show Notifications': 'notifications.showList',
  'Notifications: Toggle Do Not Disturb Mode': 'notifications.toggleDoNotDisturbMode',
  'Overseer: Focus on Agents View': 'overseer.agents.focus',
  'Preferences: Color Theme': 'workbench.action.selectTheme',
  'Terminal: Create New Terminal': 'workbench.action.terminal.new',
  'View: Close All Editors': 'workbench.action.closeAllEditors',
  'View: Close Editor': 'workbench.action.closeActiveEditor',
  'View: Close Primary Side Bar': 'workbench.action.closeSidebar',
  'View: Focus Active Editor Group': 'workbench.action.focusActiveEditorGroup',
  'View: Join All Editor Groups': 'workbench.action.joinAllGroups',
  'View: Show Explorer': 'workbench.view.explorer',
  'View: Show Overseer': 'workbench.view.extension.overseer',
  'View: Split Editor Right': 'workbench.action.splitEditorRight',
  'View: Toggle Primary Side Bar Visibility': 'workbench.action.toggleSidebarVisibility',
  'View: Toggle Secondary Side Bar Visibility': 'workbench.action.toggleAuxiliaryBar',
  'View: Toggle Terminal': 'workbench.action.terminal.toggleTerminal',
  'Workspaces: Manage Workspace Trust': 'workbench.trust.manage',
};

class Frame {
  constructor(cdp, context) { this.cdp = cdp; this.context = context; }
  async eval(expression) {
    let result;
    try { result = await this.cdp.call('Runtime.evaluate', { expression, contextId: this.context.id, returnByValue: true, awaitPromise: true }, this.context.sessionId); }
    catch (error) {
      // A recreated webview (see waitFor): evaluate once in the same view's new document.
      if (!this.probe || !/Session with given id not found|Cannot find context with specified id/.test(error.message)) throw error;
      const again = await this.cdp.webview(this.probe, 10000).catch(() => null);
      if (!again) throw error;
      this.context = again.context;
      result = await this.cdp.call('Runtime.evaluate', { expression, contextId: this.context.id, returnByValue: true, awaitPromise: true }, this.context.sessionId);
    }
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }
  async waitFor(expression, timeout = 20000) {
    const end = Date.now() + timeout; let last;
    while (Date.now() < end) {
      try { last = await this.eval(expression); if (last) return last; } catch (e) {
        last = e.message;
        // The standalone app recreates a view's webview when it moves it into its fixed slot (the
        // grid opening in the middle, the Agent view coming back): the frame found by the same
        // probe is that view's new document. Rebind once it exists; never a different view.
        if (this.probe && /Session with given id not found|Cannot find context with specified id/.test(last)) {
          const again = await this.cdp.webview(this.probe, Math.max(250, Math.min(5000, end - Date.now()))).catch(() => null);
          if (again) this.context = again.context;
        }
      }
      await delay(25);
    }
    throw new Error(`Timed out in webview waiting for ${expression} (last: ${JSON.stringify(last)})`);
  }
  async key(key, opts) { return this.cdp.call('Input.dispatchKeyEvent', {}, this.context.sessionId).catch(() => {}); }
}

module.exports = { Cdp, delay, WORKBENCH_COMMANDS };
