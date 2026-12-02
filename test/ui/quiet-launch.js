// Launches a scenario's VS Code window on macOS without taking focus from whoever is using the Mac.
//
// `open -g` alone is not enough: VS Code's own CLI already launches through `open -n -g`, and the
// app still comes to the front, because Electron's BrowserWindow.show() (and a window created with
// show: true) calls [NSApp activateIgnoringOtherApps:YES]. So the app is started paused in its main
// process (--inspect-brk=0); before any of VS Code's code runs, the harness:
//   - makes show() and focus() show the window without activating the app (showInactive), and
//     app.focus() do nothing;
//   - sets a conditional breakpoint on VS Code's `new electron.BrowserWindow(options)` that turns
//     options.show off, then shows the new window inactive once Electron has created it.
// The window is fully rendered but transparent, click-through and hidden from Mission Control, so it
// neither covers the owner's apps nor catches their clicks, and it is never the active app. A strict
// hidden launch also has no Dock icon and is not in Cmd-Tab (an accessory app; LSUIElement in a
// --test-host build, "Overseer Test"). Keyboard and focus
// inside the page come from CDP (cdp.js enables focus emulation on every target).
//
// OVERSEER_UI_FOREGROUND=1 keeps the old foreground launch (for watching a run); other platforms
// always use it.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { installNativeWindowFocus } = require('./native-window-focus');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The .app bundle that contains the `code` CLI, or null when it is not a macOS bundle. */
function appBundle(code) {
  const i = code.indexOf('.app/');
  return i === -1 ? null : code.slice(0, i + 4);
}

function wanted(code) {
  return process.platform === 'darwin' && process.env.OVERSEER_UI_FOREGROUND !== '1' && !!appBundle(code) && fs.existsSync(appBundle(code));
}

/** Find constructor sites without executing installed code. Only these two packaged entrypoints
 * are supported: older VS Code puts the window in main.js; newer versions import mainImpl.js.
 * By-URL breakpoints can be registered while main.js is paused, before an import is parsed. */
function quietWindowBreakpoints(app, phase) {
  const found = [];
  const escaped = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const entry of ['main.js', 'mainImpl.js']) {
    const file = path.join(app, 'Contents', 'Resources', 'app', 'out', entry);
    let size;
    try { size = fs.statSync(file).size; } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (size > 16 * 1024 * 1024) throw new Error('background launch entrypoint is too large: ' + entry);
    phase?.('entrypoint-read-start', { entry });
    const source = fs.readFileSync(file, 'utf8');
    phase?.('entrypoint-read-complete', { entry, bytes: size });
    phase?.('entrypoint-regex-start', { entry });
    const m = /new ([\w$]+)\.BrowserWindow\(([\w$]+)\)/.exec(source);
    phase?.('entrypoint-regex-complete', { entry, matched: !!m });
    if (!m) continue;
    const before = source.slice(0, m.index), options = m[2];
    const urls = [file, 'file://' + file, require('url').pathToFileURL(file).href];
    found.push({
      urlRegex: '^(?:' + [...new Set(urls)].map(escaped).join('|') + ')$',
      lineNumber: before.split('\n').length - 1,
      columnNumber: m.index - before.lastIndexOf('\n') - 1,
      condition: `(${options} && typeof ${options} === 'object' && ${options}.show !== false && (${options}.show = false, globalThis.__overseerQuietShow++), false)`,
    });
  }
  if (!found.length) throw new Error('background launch window constructor not found in supported entrypoints');
  return found;
}

// Runs in VS Code's main process while it is paused on its first line.
const PATCH = `(() => {
  const { app, BrowserWindow } = require('electron');
  const nativeFocus = typeof process === 'object' && process.env.OVERSEER_UI_REQUIRE_HIDDEN === '1' && process.env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS === '1'
    ? (${installNativeWindowFocus.toString()})({ BrowserWindow, log: (what, details) => globalThis.__overseerActivations?.push({ what, ...details }) }) : undefined;
  if (nativeFocus) globalThis.__overseerNativeFocus = nativeFocus;
  for (const proto of [BrowserWindow.prototype, Object.getPrototypeOf(BrowserWindow.prototype)]) {
    proto.show = function () { this.showInactive(); };
    proto.focus = function () { if (!this.isVisible()) this.showInactive(); nativeFocus?.focus(this); };
  }
  app.focus = () => {};
  // Invisible to the owner (README "How Overseer runs"): a test host built with --test-host is already
  // an LSUIElement app (no Dock icon, not in Cmd-Tab); any other build becomes one here, before its
  // first window, so a hand-built host is hidden too.
  if (typeof process === 'object' && process.env.OVERSEER_UI_REQUIRE_HIDDEN === '1') {
    const accessory = () => { try { app.setActivationPolicy?.('accessory'); } catch {} };
    accessory(); app.whenReady().then(accessory);
  }
  // What made the app active, if anything did: read back by activations().
  const t0 = Date.now(), seen = globalThis.__overseerActivations = [];
  const log = (what, extra) => seen.push({ ms: Date.now() - t0, what, ...extra });
  app.on('did-become-active', () => log('app became active'));
  app.on('browser-window-focus', () => log('window focused'));
  app.on('web-contents-created', (_e, wc) => {
    const proto = Object.getPrototypeOf(wc);
    if (proto.__overseerWrapped) return;
    proto.__overseerWrapped = true;
    const focus = proto.focus;
    proto.focus = function () { log('webContents.focus()', { stack: new Error().stack.split(String.fromCharCode(10)).slice(2, 6).map(l => l.trim()) }); return focus.apply(this, arguments); };
    // A floating editor window (VS Code's "Move Editor into New Window", AC-251) is a window.open()
    // that Electron creates itself, shown at once: it is created hidden and shown inactive instead.
    const setHandler = proto.setWindowOpenHandler;
    if (setHandler) proto.setWindowOpenHandler = function (handler) {
      return setHandler.call(this, details => {
        const r = handler(details);
        const o = r && r.action === 'allow' && r.overrideBrowserWindowOptions;
        if (o && o.show !== false) { o.show = false; globalThis.__overseerQuietShow++; log('floating window opened hidden'); }
        return r;
      });
    };
  });
  globalThis.__overseerQuietShow = 0;
  app.on('browser-window-created', (_event, win) => {
    nativeFocus?.created(win);
    log('window created', { show: globalThis.__overseerQuietShow > 0 });
    // An inactive window still sits on top of the owner's apps, where a click meant for them would
    // activate VS Code. Invisible and click-through, it covers nothing; CDP input and screenshots go
    // to the page itself, so the scenarios do not notice.
    // Launch switches do not change Electron's per-window preference. An invisible test
    // must still render at foreground speed for its live latency checks to be meaningful.
    if (typeof process === 'object' && process.env.OVERSEER_TEST_CAPTURE_RENDERER_ERRORS === '1') win.webContents.on?.('console-message', (event, level, message) => {
      const details = event.details || event;
      const severity = details.level ?? level, text = details.message ?? message;
      if (severity === 3 || severity === 'error') log('renderer error', { message: String(text).slice(0, 800) });
    });
    win.webContents.on?.('did-fail-load', (_event, code, description, url, mainFrame) => log('page load failed', { code, description, scheme: String(url).split(':')[0], mainFrame }));
    win.webContents.on?.('preload-error', (_event, file, error) => log('preload failed', { message: error?.message }));
    win.webContents.setBackgroundThrottling(false);
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    // Not in Mission Control or the Window menu either: nothing of it shows on any Space.
    try { win.setHiddenInMissionControl?.(true); win.setExcludedFromShownWindowsMenu?.(true); } catch {}
    win.once('show', () => log('window shown'));
    if (globalThis.__overseerQuietShow > 0) {
      globalThis.__overseerQuietShow--;
      setImmediate(() => { if (!win.isDestroyed() && !win.isVisible()) win.showInactive(); });
    }
  });
  return 'patched';
})()`;

// Runs in the paused main process (see keepAwake); the assertion is taken once the app is ready.
const KEEP_AWAKE = `(() => {
  const { app, powerSaveBlocker } = require('electron');
  app.whenReady().then(() => {
    const id = powerSaveBlocker.start('prevent-app-suspension');
    globalThis.__overseerActivations?.push({ what: 'kept out of App Nap', active: powerSaveBlocker.isStarted(id) });
  });
  return 'awake';
})()`;

/**
 * Starts VS Code in the background. Returns { ready, quit, detachAfterFirstWindow, close }: `ready` resolves once the main process
 * is patched and running. Marked strict fixtures reject/stop if hidden startup is unverified;
 * legacy development launchers retain their existing diagnostic fallback,
 * `quit` quits the app as its Quit menu item does, `close` drops the inspector connection.
 */
function launchQuiet({ code, args, env, root, note, verifyHome = false, phase, parentOwnsRoot = false, keepAwake = false }) {
  phase?.('launch-preparation-start');
  const app = appBundle(code);
  // Refuse an unknown layout before starting a window that could take the owner's focus.
  const breakpoints = quietWindowBreakpoints(app, phase);
  const strictHidden = env?.OVERSEER_UI_REQUIRE_HIDDEN === '1';
  const ownedProcesses = strictHidden ? require('../processes') : null;
  if (verifyHome && (!strictHidden || !path.isAbsolute(env.HOME) || env.HOME === process.env.HOME)) {
    throw new Error('Private HOME verification requires a strict hidden launch with a distinct absolute HOME.');
  }
  if (strictHidden && (fs.realpathSync(root) !== root || !path.basename(fs.realpathSync(root)).startsWith('ovs-ui-') || path.dirname(fs.realpathSync(root)) !== fs.realpathSync('/tmp') || ownedProcesses.folderMark(root)?.pid !== (parentOwnsRoot ? process.ppid : process.pid))) throw new Error("Strict hidden launch requires this test process's own marked temporary folder.");
  const stamp = Date.now();
  const out = path.join(root, `code-${stamp}.log`), err = path.join(root, `code-err-${stamp}.log`);
  fs.writeFileSync(out, ''); fs.writeFileSync(err, '');
  // The environment VS Code's own CLI hands the app (cli.js: `open -n -g -a <app> --env ...`).
  const appEnv = { ...env, VSCODE_CLI: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', VSCODE_CWD: process.cwd() };
  if (appEnv.NODE_OPTIONS !== undefined) { appEnv.VSCODE_NODE_OPTIONS = appEnv.NODE_OPTIONS; delete appEnv.NODE_OPTIONS; }
  delete appEnv.ELECTRON_RUN_AS_NODE;
  const envArgs = Object.entries(appEnv).filter(([k, v]) => k !== '_' && v !== undefined).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
  phase?.('app-open-request');
  const r = cp.spawnSync('open', ['-n', '-g', '-a', app, '--stdout', out, '--stderr', err, ...envArgs, '--args', '--inspect-brk=0', ...args], { env: {}, encoding: 'utf8' });
  phase?.('app-open-return', { status: r.status });
  if (r.status !== 0) throw new Error(`open -g failed: ${(r.stderr || '').trim()}`);

  let socket, call, intentionalClose = false, setupConfirmed = false;
  const ready = (async () => {
    phase?.('inspector-rendezvous-start');
    let url;
    for (let i = 0; i < 300 && !url; i++) {
      url = (fs.readFileSync(err, 'utf8').match(/Debugger listening on (ws:\/\/\S+)/) || [])[1];
      if (!url) await delay(50);
    }
    if (!url) { if (strictHidden) throw new Error('No main-process inspector; hidden launch could not be verified.'); note('background launch: no main-process inspector; the window may come to the front'); return; }
    phase?.('inspector-url-observed');
    socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', () => reject(new Error('inspector socket error')), { once: true }); });
    phase?.('inspector-socket-open');
    let next = 0; const pending = new Map();
    let onPaused, initialPause = false; const paused = new Promise(resolve => { onPaused = resolve; });
    socket.addEventListener('message', event => {
      const m = JSON.parse(event.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method === 'Debugger.paused') {
        if (!initialPause) { initialPause = true; phase?.('debugger-initial-pause'); onPaused(m.params); }
        else note('background launch: unexpected main-process pause ' + JSON.stringify({ reason: m.params?.reason, hitBreakpoints: m.params?.hitBreakpoints || [] }));
      }
    });
    socket.addEventListener('close', event => { if (!intentionalClose) note('background launch: main inspector disconnected (code ' + event.code + ')'); for (const settle of pending.values()) settle({ error: { message: 'main inspector connection closed' } }); pending.clear(); });
    call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++next; const timer = setTimeout(() => { pending.delete(id); reject(new Error('inspector timeout: ' + method)); }, 20000);
      pending.set(id, m => { clearTimeout(timer); m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result); });
      socket.send(JSON.stringify({ id, method, params }));
    });
    try {
      await call('Runtime.enable'); await call('Debugger.enable'); await call('Runtime.runIfWaitingForDebugger');
      // On the first line of VS Code's main.js, before any of it has run.
      let pauseTimer;
      try {
        const deadline = new Promise(resolve => { pauseTimer = setTimeout(() => resolve(false), 30000); });
        if (!(await Promise.race([paused, deadline]))) throw new Error('main process never paused');
      } finally {
        clearTimeout(pauseTimer);
      }
      if (verifyHome) {
        const home = await call('Runtime.evaluate', { expression: 'process.env.HOME', returnByValue: true });
        if (home.result?.value !== env.HOME) throw new Error('Editor did not inherit the private HOME before startup.');
      }
      const patched = await call('Runtime.evaluate', { expression: PATCH, includeCommandLineAPI: true, returnByValue: true });
      if (patched.exceptionDetails) throw new Error(patched.exceptionDetails.exception?.description || patched.exceptionDetails.text);
      if (patched.result?.value !== 'patched') throw new Error('Hidden launch patch did not confirm installation.');
      for (const breakpoint of breakpoints) await call('Debugger.setBreakpointByUrl', breakpoint);
      if (keepAwake) {
        // An invisible, inactive app is eligible for App Nap, which throttles its timers and
        // frames: a scenario's window beside other scenarios' windows would stop rendering. A
        // power assertion held by this app only (released when it quits) keeps it out of App Nap.
        const awake = await call('Runtime.evaluate', { expression: KEEP_AWAKE, includeCommandLineAPI: true, returnByValue: true });
        if (awake.exceptionDetails || awake.result?.value !== 'awake') throw new Error('Could not keep the background window out of App Nap.');
      }
      setupConfirmed = true;
      phase?.('quiet-patch-installed');
    } catch (error) {
      if (strictHidden) throw error;
      note('background launch: ' + error.message);
    } finally {
      // A strict fixture never resumes an unpatched app that could become a visible test window.
      if (!strictHidden || setupConfirmed) {
        phase?.('main-resume-request');
        await call('Debugger.resume').catch(error => { if (strictHidden) throw error; });
        phase?.('main-resume-return');
      }
    }
  })().catch(error => {
    note('background launch: ' + error.message);
    if (strictHidden) { intentionalClose = true; ownedProcesses.reap([root], { graceMs: 0 }); try { socket?.close(); } catch {} throw error; }
  });
  // The breakpoint lives as long as this connection, so it stays open until the window quits.
  return {
    ready,
    /** Everything that made the app active or focused a window since launch (empty when all went well). */
    activations: async () => {
      await ready;
      const r = call && await call('Runtime.evaluate', { expression: `JSON.stringify(globalThis.__overseerActivations || [])`, includeCommandLineAPI: true, returnByValue: true }).catch(() => null);
      try { return JSON.parse(r?.result?.value || '[]'); } catch { return []; }
    },
    // Cmd+Q is a menu shortcut of the active app, so it does nothing here: quit the way the menu does.
    // The inspector is then dropped: a process started with --inspect-brk waits for its debugger to
    // disconnect before it exits.
    quit: async () => {
      intentionalClose = true;
      await ready;
      if (call) await call('Runtime.evaluate', { expression: `require('electron').app.quit()`, includeCommandLineAPI: true }).catch(() => {});
      try { socket?.close(); } catch {}
    },
    // For a launcher that exits (scripts/dev): waits until the first window exists, then lets go.
    // The patched show/focus stay; only windows opened after that may come to the front.
    detachAfterFirstWindow: async (ms = 90000) => {
      await ready;
      for (const end = Date.now() + ms; call && Date.now() < end; await delay(250)) {
        const r = await call('Runtime.evaluate', { expression: `require('electron').BrowserWindow.getAllWindows().some(w => w.isVisible())`, includeCommandLineAPI: true, returnByValue: true }).catch(() => null);
        if (r?.result?.value) break;
      }
      intentionalClose = true; try { socket?.close(); } catch {}
    },
    /** Evaluates an expression in VS Code's main process (for example, a window's focus events, AC-240). */
    main: async expression => {
      await ready;
      const r = call && await call('Runtime.evaluate', { expression, includeCommandLineAPI: true, returnByValue: true, awaitPromise: true }).catch(error => { note('background launch: main inspection failed: ' + error.message); return null; });
      return r?.result?.value;
    },
    close: () => { intentionalClose = true; try { socket?.close(); } catch {} },
  };
}

module.exports = { launchQuiet, wanted, quietWindowBreakpoints, quietMainPatch: PATCH };
