import { app, BrowserWindow, screen, Menu, nativeTheme } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import geometry from './geometry.cjs';
import early from './early-activation.cjs';

// Private same-user bridge: bounded window operations only, never daemon, shell or file access.
// The descriptor is inherited by extension hosts; no webview receives the token or socket.
const profileArg = process.argv.find(x => x.startsWith('--user-data-dir='));
const profileIndex = process.argv.indexOf('--user-data-dir');
const profile = profileArg?.slice('--user-data-dir='.length) || (profileIndex >= 0 ? process.argv[profileIndex + 1] : app.getPath('userData'));
// Code OSS names the Application Support folder after the display name. Each distribution pins its own
// (shell.js identityFor), so Overseer Dev and an "Overseer" app never open the daemon's own "Overseer" folder.
if (!profileArg && profileIndex < 0) try {
  const pinned = JSON.parse(fs.readFileSync(new URL('../product.json', import.meta.url), 'utf8')).overseerUserDataName;
  if (typeof pinned === 'string' && pinned && path.basename(pinned) === pinned) process.argv.push('--user-data-dir=' + path.join(app.getPath('appData'), pinned));
} catch {}
// Decide before upstream startup creates any profile state. Never inherit a stale activation flag.
let startupIdentity;
try { const p=JSON.parse(fs.readFileSync(new URL('../product.json',import.meta.url),'utf8')),r=JSON.parse(fs.readFileSync(new URL('./release.json',import.meta.url),'utf8')); startupIdentity={applicationName:p.applicationName,bundleIdentifier:r.bundleIdentifier}; } catch {}
const earlyActivationGate=early.createGate({profile,explicitProfile:!!profileArg||profileIndex>=0,identity:startupIdentity,argv:process.argv.slice(1),windows:()=>windows(),isWorkbench:win=>isWorkbenchMain(win)});
delete process.env[early.FLAG];if(earlyActivationGate.eligible)process.env[early.FLAG]='1';
// Patchset overseer-first-surface: Overseer's first surface in the fresh first workbench, before the
// extension host, handed off to the real home (first-surface.cjs). Absent support files skip it.
let firstSurface;
try { const load = createRequire(import.meta.url); firstSurface = { module: load('./first-surface.cjs'), tokens: load('./first-surface-tokens.cjs') }; } catch {}
// Patchset file-window-tabs: only the window bound as the File window shows tabs (file-window-tabs.cjs).
let fileTabs;
try { fileTabs = createRequire(import.meta.url)('./file-window-tabs.cjs'); } catch {}
app.on('browser-window-created',(_event,win)=>{earlyActivationGate.windowCreated(win.id);if(!earlyActivationGate.eligible)delete process.env[early.FLAG];
  if (firstSurface) try {
    let highContrast = false; try { highContrast = nativeTheme.shouldUseHighContrastColors === true; } catch {}
    firstSurface.module.attach(win, { eligible: () => earlyActivationGate.eligible, isWorkbench: isWorkbenchMain, settingsFile: path.join(profile, 'User', 'settings.json'),
      markFile: fileURLToPath(new URL('./first-surface-mark.png', import.meta.url)), tokens: firstSurface.tokens, highContrast, trace });
  } catch {}
});
// Fixture-only, bounded breadcrumbs survive an unresponsive inspector. No window content,
// account state or bridge descriptor is recorded; ordinary launches create no diagnostic file.
const traceFile = process.env.OVERSEER_UI_REQUIRE_HIDDEN === '1' ? path.join(profile, 'overseer-native-startup.jsonl') : undefined;
let traceCount = 0;
function trace(event) {
  if (!traceFile || traceCount++ >= 120) return;
  try { fs.mkdirSync(profile, { recursive: true }); fs.appendFileSync(traceFile, JSON.stringify({ at: Date.now(), event }) + '\n', { mode: 0o600 }); } catch {}
}
trace('coordinator imported');
trace(earlyActivationGate.eligible?'fresh startup activation eligible':'fresh startup activation deferred');
if (traceFile) {
  let ticks = 0;
  const heartbeat = setInterval(() => { trace('main event loop tick'); if (++ticks === 30) clearInterval(heartbeat); }, 1000);
  heartbeat.unref();
}
// New upstream releases share application storage outside --user-data-dir unless explicitly
// redirected. Every standalone profile owns this storage too, including hidden fixtures. Ignore
// inherited shared-data-dir routing before upstream startup; never open Code OSS's shared home.
for (let i = process.argv.length - 1; i >= 0; i--) {
  if (process.argv[i].startsWith('--shared-data-dir=')) process.argv.splice(i, 1);
  else if (process.argv[i] === '--shared-data-dir') process.argv.splice(i, 2);
}
process.argv.push('--shared-data-dir=' + path.join(path.resolve(profile), 'shared-data'));
const key = crypto.createHash('sha256').update(path.resolve(profile)).digest('hex').slice(0, 16);
const directory = path.join(os.tmpdir(), `overseer-windows-${process.getuid?.() ?? 'user'}-${key}`);
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
fs.chmodSync(directory, 0o700);
const socket = path.join(directory, 'native.sock');
const descriptor = path.join(directory, 'bridge.json');
process.env.OVERSEER_NATIVE_BRIDGE = descriptor;
process.env.OVERSEER_NATIVE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const token = crypto.randomBytes(32).toString('hex');
const urlScheme = JSON.parse(fs.readFileSync(new URL('../product.json', import.meta.url), 'utf8')).urlProtocol;
const stateFile = path.join(profile, 'overseer-window-bounds.json');
let saved = {}, pending, quitting = false;
try { saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
// Initial workbench startup may focus main before the extension can hydrate saved auxiliaries.
const launchFocus = saved.focus && { ...saved.focus }, restoredOwners = new Set();
const roles = new Map(), owners = new Map(), restorations = new Map(), workspaceMains = new Map(), auxiliaryMains = new WeakMap();
const workspaceMinimums = new WeakMap();
const roleKey = (owner, role) => `${owner}:${role}`;
const ownerWindow = (owner, role) => { const id = owners.get(roleKey(owner, role)); return typeof id === 'number' ? BrowserWindow.fromId(id) : undefined; };
const windows = () => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
const primary = () => screen.getPrimaryDisplay();
function isWorkbenchMain(win) {
  try {
    const url = new URL(win.webContents.getURL());
    return url.protocol === 'vscode-file:' && url.hostname === 'vscode-app' && url.pathname.endsWith('/out/vs/code/electron-browser/workbench/workbench.html');
  } catch { return false; }
}
// Shown to the owner when a view's page has not been re-stamped with this window's identity yet.
const RELOAD = 'Reload the window to finish restoring Overseer’s views.';
function fitWorkspaceMinimum(win) {
  if (!isWorkbenchMain(win) || roles.get(win.id) !== 'main' || !win.overseerOwner ||
      typeof win.getMinimumSize !== 'function' || typeof win.setMinimumSize !== 'function' ||
      typeof win.webContents.getZoomFactor !== 'function') return;
  const zoom = win.webContents.getZoomFactor();
  if (!Number.isFinite(zoom) || zoom <= 0) return;
  const current = win.getMinimumSize();
  let state = workspaceMinimums.get(win);
  if (!state) { state = { baseline: current[0], applied: current[0] }; workspaceMinimums.set(win, state); }
  // Preserve a newer upstream constraint rather than replacing it with our own floor.
  if (current[0] !== state.applied) state.baseline = current[0];
  const width = Math.max(state.baseline, geometry.workspaceMinimumWidth(zoom));
  state.applied = width; // Native resize notifications may be synchronous.
  if (current[0] !== width) win.setMinimumSize(width, current[1]);
}
function releaseWorkspaceMinimum(win) {
  const state = workspaceMinimums.get(win); workspaceMinimums.delete(win);
  if (!state || win.isDestroyed()) return;
  const current = win.getMinimumSize();
  if (current[0] === state.applied) win.setMinimumSize(state.baseline, current[1]);
}
function actualMainFor(win) {
  if (isWorkbenchMain(win)) return win;
  try {
    const opener = win.webContents.opener?.top || win.webContents.opener;
    if (!opener || !Number.isInteger(opener.processId) || !Number.isInteger(opener.routingId)) return certifiedMainFor(win);
    const matches = windows().filter(isWorkbenchMain).filter(candidate => {
      const frame = candidate.webContents.mainFrame;
      return frame?.processId === opener.processId && frame?.routingId === opener.routingId;
    });
    return matches.length === 1 ? matches[0] : matches.length === 0 ? certifiedMainFor(win) : undefined;
  } catch { return certifiedMainFor(win); }
}
function certifiedMainFor(win) {
  const proof = auxiliaryMains.get(win);
  return proof && (!win.overseerOwner || win.overseerOwner === proof.owner) && knownWorkspaceMain(proof.owner) === proof.main ? proof.main : undefined;
}
function knownWorkspaceMain(owner) {
  const id = workspaceMains.get(owner);
  if (!Number.isInteger(id)) return undefined;
  const win = BrowserWindow.fromId(id);
  return win && !win.isDestroyed() && win.overseerOwner === owner && isWorkbenchMain(win) ? win : undefined;
}
function workspaceMain(owner) {
  const win = knownWorkspaceMain(owner);
  if (!win) throw new Error('Open this workspace’s Overseer home before arranging its windows. Existing views stay in place.');
  return win;
}
function scopedWindows(owner) {
  const main = workspaceMain(owner);
  return windows().filter(win => win.id === main.id || (!isWorkbenchMain(win) && (!win.overseerOwner || win.overseerOwner === owner) && actualMainFor(win)?.id === main.id));
}
function scopeAuthority(owner, win) {
  const main = workspaceMain(owner), scope = scopedWindows(owner);
  if (!scope.includes(win) || win.overseerOwner !== owner) throw new Error('That window belongs to another Overseer window. Arrange it from that window.');
  const documents = scope.map(candidate => ({ candidate, epoch: candidate.overseerDocumentEpoch || 0, owner: candidate.overseerOwner, role: roles.get(candidate.id) }));
  return { scope, assertCurrent() {
    const current = knownWorkspaceMain(owner) === main ? scopedWindows(owner) : [];
    if (current.length !== scope.length || documents.some(({candidate, epoch, owner: beforeOwner, role}) =>
      candidate.isDestroyed() || !current.includes(candidate) || (candidate.overseerDocumentEpoch || 0) !== epoch || candidate.overseerOwner !== beforeOwner || roles.get(candidate.id) !== role)) {
      throw new Error('That workspace document changed during its window operation. Existing views and buffers stay open.');
    }
  } };
}
function dropMainAssociation(win) {
  auxiliaryMains.delete(win);
  win.overseerDocumentEpoch = (win.overseerDocumentEpoch || 0) + 1;
  remember(win);
  if (roles.get(win.id) === 'main') win.overseerPreviousOwner = win.overseerOwner;
  for (const [owner, id] of workspaceMains) if (id === win.id) workspaceMains.delete(owner);
  const key = roleKey(win.overseerOwner, roles.get(win.id));
  if (owners.get(key) === win.id) owners.delete(key);
  roles.delete(win.id); delete win.overseerOwner; delete win.overseerTitle;
  releaseWorkspaceMinimum(win);
}
async function registerWorkspaceMain(owner, view) {
  const main = actualMainFor(view);
  if (!main) throw new Error(RELOAD);
  const mainEpoch = main.overseerDocumentEpoch || 0, viewEpoch = view.overseerDocumentEpoch || 0;
  const frames = main.webContents.mainFrame?.framesInSubtree || [];
  const markers = await Promise.all(frames.filter(frame => /vscode-webview/.test(frame.url || '')).map(async frame => {
    try { return await Promise.race([frame.executeJavaScript('document.body?.dataset.standaloneOwner || null'), new Promise(resolve => setTimeout(() => resolve(null), 1000))]); }
    catch { return null; }
  }));
  if (main.isDestroyed() || view.isDestroyed() || !isWorkbenchMain(main) || actualMainFor(view)?.id !== main.id ||
      (main.overseerDocumentEpoch || 0) !== mainEpoch || (view.overseerDocumentEpoch || 0) !== viewEpoch) {
    throw new Error('The window changed while Overseer was arranging it. Try again.');
  }
  if (view.id === main.id && !markers.includes(owner)) throw new Error(RELOAD);
  // A marker of an owner with no live workspace here (no main window registered for it, no window
  // of it) is this window's own earlier session: a view restored before its page was re-stamped.
  // It is stale and ignored. Only another live workspace's views in this main window refuse.
  const others = [...new Set(markers.filter(marker => marker && marker !== owner))];
  const live = others.filter(other => knownWorkspaceMain(other) || windows().some(win => win.overseerOwner === other));
  if (live.length) throw new Error('These views belong to another Overseer window. Arrange them from that window.');
  if (others.length) trace(`ignored ${others.length} stale window marker(s) in the main window`);
  const previous = knownWorkspaceMain(owner);
  if (previous && previous.id !== main.id) throw new Error('This workspace is open in more than one main window. Close one of them, then try again.');
  if (main.overseerOwner && main.overseerOwner !== owner && view.id !== main.id && !markers.includes(owner)) throw new Error('These views belong to another Overseer window. Arrange them from that window.');
  const changed = workspaceMains.get(owner) !== main.id || main.overseerOwner !== owner;
  for (const [other, id] of workspaceMains) if (id === main.id && other !== owner) workspaceMains.delete(other);
  // A real main document with the new owner proves a workspace transition, not a foreign aux.
  for (const [key, id] of owners) if (id === main.id) owners.delete(key);
  workspaceMains.set(owner, main.id); main.overseerOwner = owner; roles.set(main.id, 'main');
  fitWorkspaceMinimum(main);
  if (changed) {
    const record = saved[roleKey(owner, 'main')];
    if (record && main.overseerPreviousOwner !== owner) {
      main.setBounds(geometry.restore(record, screen.getAllDisplays(), primary()), false);
      if (record.maximized) main.maximize();
      if (record.fullScreen) main.setFullScreen(true);
    }
    main.overseerPreviousOwner = owner;
    main.overseerRestored = true; remember(main);
  }
  if (view.id !== main.id) auxiliaryMains.set(view, { main, owner });
  if (main.isFocused()) rememberFocus(main);
  return main;
}
// 'agentview' is the Agent view (Audit, Follow, Diffs and Chat) that follows the selected Agent: its
// window is the one presenting the Agent it shows now (runId), and its saved display and size belong
// to the role, not that Agent.
function validRole(m) {
  if (!/^(overseer|grid|agentview|agentchat|agent:[a-zA-Z0-9_-]+|tool:[a-z-]+)$/.test(m.role)) throw new Error('Unknown Overseer surface.');
  if (m.role === 'agentview' && !/^[a-zA-Z0-9_-]+$/.test(m.runId || '')) throw new Error('The Agent view window needs the Agent it shows.');
}
async function presentedWindow(role, owner, runId) {
  // Public editor APIs expose columns, not native window IDs. Read only the shared surface's
  // existing identity attributes in its frame: no arbitrary script/input, DOM mutation, chat text,
  // filesystem, shell or daemon authority crosses this bridge. This also works during inactive
  // restart restoration, without stealing OS focus just to discover the owning native frame.
  // A tool window (Mods and the like) is identified by its page's own tool name.
  // 'agentchat' is the selected Agent's own Chat, popped out of its Agent view (one per workspace).
  const predicate = role.startsWith('tool:') ? `document.body?.dataset.tool === ${JSON.stringify(role.slice(5))}` : role === 'grid' ? "document.body?.dataset.gridOnly === '1'" : role === 'overseer' ? "document.body?.dataset.gridOnly === ''" :
    role === 'agentchat' ? "document.body?.dataset.agentChatWindow === '1'" :
    `document.body?.dataset.nativePresentation === '1' && document.body?.dataset.runId === ${JSON.stringify(role === 'agentview' ? runId : role.slice(6))}`;
  const candidates = await Promise.all(windows().filter(win => isWorkbenchMain(win) || !win.overseerOwner || win.overseerOwner === owner).map(async win => {
    const epoch = win.overseerDocumentEpoch || 0;
    const frames = win.webContents.mainFrame?.framesInSubtree || [];
    const found = await Promise.all(frames.filter(frame => /vscode-webview/.test(frame.url || '')).map(async frame => {
      try { return await Promise.race([frame.executeJavaScript(`Boolean(document.body?.dataset.standaloneOwner === ${JSON.stringify(owner)} && (${predicate}))`), new Promise(resolve => setTimeout(() => resolve(false), 1000))]); }
      catch { return false; }
    }));
    return !win.isDestroyed() && (win.overseerDocumentEpoch || 0) === epoch && found.some(Boolean) ? win : undefined;
  }));
  const matches = candidates.filter(Boolean), focused = BrowserWindow.getFocusedWindow();
  const mains = matches.map(actualMainFor);
  if (mains.some(main => !main)) throw new Error(RELOAD);
  if (new Set(mains.map(main => main.id)).size > 1) throw new Error('This workspace is open in more than one main window. Close one of them, then try again.');
  if (matches.includes(focused)) return focused;
  if (matches.length > 1) throw new Error('That view is open in more than one workspace. Focus its intended window before arranging it.');
  return matches[0];
}
function persist() {
  fs.mkdirSync(profile, { recursive: true });
  const temp = stateFile + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, stateFile);
}
function rememberFocus(win) {
  if (quitting || restorations.size || !win.overseerRestored || !roles.has(win.id) || !win.overseerOwner) return;
  saved.focus = { role: roles.get(win.id), owner: win.overseerOwner }; persist();
}
function remember(win) {
  const role = roles.get(win.id); if (!role || win.isDestroyed() || quitting) return;
  if (!win.overseerRestored || !win.overseerOwner) return;
  const bounds = win.getNormalBounds(), d = screen.getDisplayMatching(bounds);
  const key = roleKey(win.overseerOwner, role);
  const next = { bounds, display: String(d.id), frame: d.workArea, scale: d.scaleFactor, maximized: win.isMaximized(), fullScreen: win.isFullScreen() };
  if (JSON.stringify(saved[key]) === JSON.stringify(next)) return;
  saved[key] = next;
  persist();
}
function bind(win, role, owner, title, size) {
  const key = roleKey(owner, role), old = owners.get(key);
  if (old && old !== win.id && windows().some(w => w.id === old)) throw new Error('That view already has a native window.');
  const first = old !== win.id;
  roles.set(win.id, role); owners.set(key, win.id);
  try { fileTabs?.mark(win, role); } catch {}
  if (owner) win.overseerOwner = owner;
  win.overseerTitle = String(title || (role.startsWith('tool:') ? role.slice(5) : role === 'grid' ? 'Agent grid' : role === 'overseer' ? 'Overseer conversation' : role === 'agentview' ? 'Agent view' : role === 'agentchat' ? 'Agent chat' : 'Agent workspace')).slice(0, 300);
  win.setTitle(`Overseer — ${win.overseerTitle}`);
  const record = saved[key];
  if (record) {
    // The display it was on is no longer connected (and the saved place is on none): the extension
    // sends the piece back to its main-window slot instead of moving it to another screen.
    const displays = screen.getAllDisplays();
    if (first) win.overseerDisplayMissing = geometry.valid(record.bounds) && !geometry.savedDisplay(record, displays) && !geometry.reachable(record.bounds, displays);
    win.setBounds(geometry.restore(record, displays, primary()), false);
    if (record.maximized) win.maximize();
    if (record.fullScreen) win.setFullScreen(true);
  } else if (first && role.startsWith('tool:') && geometry.firstSize(size)) {
    // A tool window that names its first size (the sign-in window) opens at it, over its main window.
    const main = knownWorkspaceMain(owner);
    const around = main ? main.getBounds() : primary().workArea;
    win.setBounds(geometry.centered(geometry.firstSize(size), around, screen.getDisplayMatching(around).workArea), false);
  }
  win.overseerRestored = true; remember(win); if (win.isFocused()) rememberFocus(win);
}
async function move(win, owner, focus = true) {
  if (!win) throw new Error('That window is no longer open.');
  const authority = owner ? scopeAuthority(owner, win) : undefined;
  if (win.isFullScreen()) await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { win.removeListener('leave-full-screen', done); reject(new Error('The window is still leaving full screen. It stays open; try Move to Main Screen again.')); }, 3000);
    const done = () => { clearTimeout(timer); resolve(); };
    win.once('leave-full-screen', done); win.setFullScreen(false);
  });
  authority?.assertCurrent();
  if (win.isMaximized()) win.unmaximize();
  win.setBounds(geometry.clamp(win.getNormalBounds(), primary().workArea));
  remember(win); if(focus){win.show();win.focus();}
}
async function focusOwned(win, owner) {
  if (!win || win.isDestroyed()) throw new Error('That workspace window is no longer open.');
  const authority = scopeAuthority(owner, win), scope = authority.scope;
  win.show(); win.focus();
  // The next Code OSS command selects its active editor PART from real document focus.
  // Native focus/renderer IPC are separate: acknowledge the existing window's focus event,
  // never edit a document, spoof hasFocus, infer a panel location or focus the main part instead.
  const acknowledged = await win.webContents.executeJavaScript(`(() => {
    if (document.hasFocus()) return true;
    return new Promise(resolve => {
      let done = false;
      const finish = value => { if (done) return; done = true; clearTimeout(timer); window.removeEventListener('focus', check); document.removeEventListener('focusin', check, true); resolve(value); };
      const check = () => { if (document.hasFocus()) finish(true); };
      window.addEventListener('focus', check); document.addEventListener('focusin', check, true);
      const timer = setTimeout(() => finish(false), 500); check();
    });
  })()`);
  authority.assertCurrent();
  if (acknowledged !== true) throw new Error('That workspace window did not receive focus. Its views and buffers stay open.');
  // Target focus can be acknowledged before an old part delivers its blur IPC.
  // Observe that real transition before the exclusive snapshot. Never force blur
  // or transfer while another document still retains focus after this budget.
  await Promise.all(scope.filter(candidate => candidate.id !== win.id).map(candidate =>
    candidate.webContents.executeJavaScript(`(() => {
      if (!document.hasFocus()) return;
      return new Promise(resolve => {
        let done = false;
        const finish = () => { if (done) return; done = true; clearTimeout(timer); window.removeEventListener('blur', check); document.removeEventListener('focusout', check, true); resolve(); };
        const check = () => { if (!document.hasFocus()) finish(); };
        window.addEventListener('blur', check); document.addEventListener('focusout', check, true);
        const timer = setTimeout(finish, 500); check();
      });
    })()`)));
  authority.assertCurrent();
  // The host selects the first focused document. Target focus alone is insufficient if
  // another owned part still reports focus: refuse before a command can merge main splits.
  const focused = await Promise.all(scope.map(async candidate => ({
    id: candidate.id, focused: await candidate.webContents.executeJavaScript('document.hasFocus()'),
  })));
  authority.assertCurrent();
  const focusedDocuments = focused.filter(candidate => candidate.focused === true);
  if (focusedDocuments.length !== 1 || focusedDocuments[0].id !== win.id) throw new Error('That workspace window does not have exclusive document focus. Its views and buffers stay open.');
  return true;
}
function repair() {
  for (const win of windows()) if ((roles.has(win.id) || isWorkbenchMain(win)) && !geometry.reachable(win.getBounds(), screen.getAllDisplays())) move(win, undefined, false).catch(error => console.error('Overseer window recovery:', error.message));
}
// Overseer's own window chrome. Every workbench document of this app, main and popped-out, shows its pieces full-bleed:
// no editor tab strip, editor actions or breadcrumbs, no activity bar, no side bar title, and no
// section titles but the agents list's "Hierarchy" and the "Accounts" section's (only Hierarchy and Accounts have titles; a section's own buttons stay, shown on hover), and no piece can be dragged into another slot. The
// dividers between the main window's slots can be dragged to resize them; moving, splitting and closing stay
// locked. Presentation only: nothing in the workbench is replaced or reconfigured.
// The side bar still sizes its content as if its hidden 35 px title were there, so the part itself
// fills its slot (no workbench-grey strip under the last section). The "Hierarchy" header, without
// its twisty, is inset 11 px on both sides: where a top-level tree row's twisty starts.
// The last section (Accounts) reaches the status bar. The sections are laid out
// 35 px short (the hidden title), so the sections' area and the last section's box are drawn 35 px
// taller, into the space under them. A web view section follows its box (and is clipped to the
// sections' area). A tree section sizes its list as its body less the height of its (hidden) message
// line, so that line's margin lends the list the 35 px, plus the 22 px its section header leaves
// when that header floats over the list instead of sitting above it.
const ACCOUNTS_FILL_CSS = `
.monaco-workbench .part.sidebar .monaco-pane-view > .monaco-split-view2 > .monaco-scrollable-element { height: calc(100% + 35px) !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .split-view-view:last-child:not(:first-child) > .pane { height: calc(100% + 35px) !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .split-view-view:last-child:not(:first-child) > .pane > .pane-body .tree-explorer-viewlet-tree-view > .message.hide { margin-top: -57px !important; }
`;
// The main window's status bar: Overseer's own items, messages, progress and the bell. The File window keeps its editor's items.
const STATUS_BAR_CSS = `:root:not([data-overseer-tabs]) .monaco-workbench .part.statusbar .statusbar-item:not([id^="beelol.overseer"]):not([id="status.message"]):not([id="status.progress"]):not([id="status.notifications"]) { display: none !important; }
`;
// Editor tab rows stay hidden in every window except the File window, whose document root the
// file-window-tabs patchset marks with data-overseer-tabs.
const CHROME_CSS = `
.monaco-workbench .part.activitybar, .monaco-workbench .activitybar { display: none !important; }
.monaco-workbench .part.titlebar .command-center, .monaco-workbench .part.titlebar .layout-controls-container { display: none !important; }
.monaco-workbench .part.sidebar > .composite.title { display: none !important; }
.monaco-workbench .part.sidebar { height: 100% !important; }
${ACCOUNTS_FILL_CSS}.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header { position: absolute !important; top: 0; right: 0; left: auto !important; width: auto !important; z-index: 20; background: transparent !important; border: 0 !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header > .twisty,
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header > .codicon:not(.action-label),
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header > .icon,
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header > h3.title,
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header > .description { display: none !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .split-view-view:first-child .pane > .pane-header { position: relative !important; left: 0 !important; width: 100% !important; box-sizing: border-box !important; padding: 0 11px !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .split-view-view:first-child .pane > .pane-header > h3.title { display: block !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .split-view-view:first-child .pane > .pane-header .actions { display: flex !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header[aria-label^="Accounts"] { position: relative !important; left: 0 !important; width: 100% !important; box-sizing: border-box !important; padding: 0 11px !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header[aria-label^="Accounts"] > h3.title { display: block !important; }
.monaco-workbench .part.sidebar .monaco-pane-view .pane > .pane-header[aria-label^="Accounts"] .actions { display: flex !important; }
:root:not([data-overseer-tabs]) .monaco-workbench .part.editor .editor-group-container > .title,
:root:not([data-overseer-tabs]) .monaco-workbench .part.editor .tabs-and-actions-container,
.monaco-workbench .part.editor .breadcrumbs-below-tabs,
.monaco-workbench .part.editor .editor-group-watermark { display: none !important; }
.monaco-workbench .part.editor .drop-overlay, .monaco-workbench .part.editor .editor-group-overlay-indicator { display: none !important; }
${STATUS_BAR_CSS}`;
function overseerChrome(win) {
  const wc = win.webContents;
  const apply = () => {
    try { const href = wc.getURL(), url = new URL(href); if (href !== 'about:blank' && (url.protocol !== 'vscode-file:' || url.hostname !== 'vscode-app')) return; } catch { return; }
    wc.insertCSS(CHROME_CSS, { cssOrigin: 'author' }).catch(() => {});
  };
  wc?.on?.('dom-ready', apply);
}
// The Hierarchy's row-button guard (extension/src/row-guard.js): where the
// pointer last was in each window, and per workspace the place it was when the Hierarchy's rows moved.
// A row button's click does nothing until the pointer has moved from there. Positions only, of the
// pointer over Overseer's own windows; nothing is recorded or kept.
const pointers = new Map(), rowHolds = new Map();
function watchPointer(win) {
  const id = win.id;
  win.webContents?.on?.('input-event', (_event, input) => {
    const type = input?.type;
    if (type === 'mouseLeave') { pointers.delete(id); for (const [owner, hold] of rowHolds) if (hold.id === id) rowHolds.delete(owner); return; }
    if (type !== 'mouseMove' && type !== 'mouseDown' && type !== 'mouseUp') return;
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return;
    const at = { x: input.x, y: input.y };
    pointers.set(id, at);
    for (const [owner, hold] of rowHolds) if (hold.id === id && geometry.pointerMoved(hold, at)) rowHolds.delete(owner);
  });
  win.on('closed', () => { pointers.delete(id); for (const [owner, hold] of rowHolds) if (hold.id === id) rowHolds.delete(owner); });
}
app.on('browser-window-created', (_, win) => {
  trace('window created');
  try { overseerChrome(win); } catch {}
  try { watchPointer(win); } catch {}
  // Creation order is not workspace authority. Only an actual matching surface and its
  // real workbench/opener establish ownership; a concurrent new main must never consume intent.
  win.webContents?.on?.('did-start-navigation', (details, _url, inPlace, mainFrame) => {
    if ((details.isMainFrame ?? mainFrame) && !(details.isSameDocument ?? inPlace)) dropMainAssociation(win);
  });
  win.webContents?.on?.('render-process-gone', () => dropMainAssociation(win));
  win.on('page-title-updated', event => { if (win.overseerTitle) { event.preventDefault(); win.setTitle(`Overseer — ${win.overseerTitle}`); } });
  let timer;
  for (const event of ['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(event, () => {
    clearTimeout(timer); timer = setTimeout(() => remember(win), 200);
  });
  win.on('resize', () => fitWorkspaceMinimum(win));
  win.on('focus', () => rememberFocus(win));
  win.on('close', () => { clearTimeout(timer); remember(win); });
  win.on('closed', () => { for (const candidate of windows()) if (auxiliaryMains.get(candidate)?.main === win) auxiliaryMains.delete(candidate); dropMainAssociation(win); const key = roleKey(win.overseerOwner, roles.get(win.id)); if (owners.get(key) === win.id) owners.delete(key); roles.delete(win.id); });
  win.once('ready-to-show', () => { trace('window ready-to-show'); win.overseerRestored = true; repair(); trace('window recovery complete'); });
});
async function dispatch(m) {
  if (m.token !== token) throw new Error('Native window bridge authentication failed.');
  if(m.method==='startup.claim'){const activate=earlyActivationGate.claim();delete process.env[early.FLAG];trace(activate?'fresh startup activation granted':'fresh startup activation refused');return{activate};}
  const owner = String(m.owner || '');
  if (!owner || owner.length > 100) throw new Error('Missing window owner.');
  const focused = BrowserWindow.getFocusedWindow();
  switch (m.method) {
    case 'prepare': {
      workspaceMain(owner);
      validRole(m);
      const current = owners.get(roleKey(owner, m.role));
      if (current) { const win = BrowserWindow.fromId(current); if (win && win.overseerOwner === owner && scopedWindows(owner).includes(win)) { win.show(); win.focus(); return { existing: true, id: current }; } }
      pending = { role: m.role, owner, title: String(m.title || '').slice(0, 300), at: Date.now() }; return { existing: false };
    }
    case 'beginRestore': {
      const target = restoredOwners.has(owner) ? saved.focus : launchFocus;
      restoredOwners.add(owner); restorations.set(owner, target && { ...target }); return true;
    }
    case 'endRestore': {
      const target = restorations.get(owner); restorations.delete(owner);
      const win = target?.owner === owner ? target.role === 'main' ? knownWorkspaceMain(owner) : ownerWindow(owner, target.role) : undefined;
      if (win && win.overseerOwner === owner && scopedWindows(owner).includes(win)) { win.show(); win.focus(); } return true;
    }
    case 'cancel': if (pending?.owner === owner) pending = undefined; return true;
    // After restore: an auxiliary window of this workspace that holds no piece and no editor at all
    // (an empty restored part) is closed, so the app never comes back with an extra empty window.
    // A window with any editor in it is left alone: its buffers are never discarded here.
    case 'closeStray': {
      const main = workspaceMain(owner);
      const candidates = scopedWindows(owner).filter(win => win.id !== main.id && !roles.has(win.id) && !(pending?.owner === owner));
      let closed = 0;
      for (const win of candidates) {
        const editors = await Promise.race([win.webContents.executeJavaScript(`document.querySelectorAll('.part.editor .editor-instance, .part.editor .tab').length`).catch(() => -1), new Promise(resolve => setTimeout(() => resolve(-1), 1000))]);
        if (editors === 0 && !win.isDestroyed()) { win.close(); closed++; }
      }
      return closed;
    }
    case 'register': {
      validRole(m);
      const view = await presentedWindow(m.role, owner, m.runId);
      if (!view) return { registered: false };
      const main = await registerWorkspaceMain(owner, view); return { registered: true, main: main.id };
    }
    case 'bind': {
      validRole(m);
      let win = await presentedWindow(m.role, owner, m.runId);
      // A tool window whose page carries no identity (a static page without scripts): the one new
      // window of this workspace, not yet any piece's, whose native title names that tool.
      if (!win && m.role.startsWith('tool:') && knownWorkspaceMain(owner)) {
        const want = String(m.title || '').slice(0, 300), main = knownWorkspaceMain(owner);
        const found = want ? scopedWindows(owner).filter(w => w.id !== main.id && !roles.has(w.id) && String(w.getTitle()).startsWith(want)) : [];
        if (found.length === 1) { bind(found[0], m.role, owner, m.title, m.size); return { detached: true, present: true, id: found[0].id }; }
      }
      if (!win) return { detached: false, present: false };
      const main = await registerWorkspaceMain(owner, win);
      if (win.id === main.id) return { detached: false, present: true, id: win.id };
      if (roles.has(win.id) && roles.get(win.id) !== m.role) return { detached: false };
      if (roles.has(win.id) && win.overseerOwner && win.overseerOwner !== owner) throw new Error('That window belongs to another Overseer window. Arrange it from that window.');
      bind(win, m.role, owner, m.title, m.size); return { detached: true, present: true, id: win.id, ...(win.overseerDisplayMissing ? { displayMissing: true } : {}) };
    }
    case 'quickInput': {
      // R13: a quick input open in this workspace's focused window, which a late focus would close.
      // As for 'current': with no window of the app focused (behind another app, or hidden), this
      // workspace's one window is the one a late focus would reach, so its quick input counts too.
      const scoped = scopedWindows(owner), win = scoped.includes(focused) ? focused : !focused && scoped.length === 1 ? scoped[0] : undefined;
      if (!win) return false;
      try { return await Promise.race([win.webContents.executeJavaScript(`[...document.querySelectorAll('.quick-input-widget')].some(e => e.style.display !== 'none' && !!e.offsetParent)`), new Promise(resolve => setTimeout(() => resolve(false), 500))]) === true; } catch { return false; }
    }
    case 'list': return scopedWindows(owner).map(w => ({ id: w.id, role: roles.get(w.id), title: String(w.getTitle()).slice(0, 300), focused: w.isFocused(), bounds: w.getBounds() }));
    case 'current': {
      // A command can arrive while no window of the app has focus: the app is behind another
      // app, a phone or the menu-bar item sent it, or the window is hidden. With this workspace's
      // one window there is nothing to tell apart, so that window is the one the command means.
      // Focus in another workspace's window still answers nothing.
      const scoped = scopedWindows(owner);
      if (scoped.includes(focused)) return roles.get(focused.id);
      return !focused && scoped.length === 1 ? roles.get(scoped[0].id) : undefined;
    }
    case 'title': {
      // The following Agent view window now shows another Agent: its title names it; bounds stay as they are.
      const win = ownerWindow(owner, m.role);
      if (!win || win.overseerOwner !== owner || !scopedWindows(owner).includes(win)) return false;
      win.overseerTitle = String(m.title || '').slice(0, 300) || win.overseerTitle; win.setTitle(`Overseer — ${win.overseerTitle}`); return true;
    }
    case 'move': { const win = m.role === 'main' ? workspaceMain(owner) : ownerWindow(owner, m.role); if (!win || !scopedWindows(owner).includes(win) || win.overseerOwner !== owner) throw new Error('Unknown workspace window.'); await move(win, owner); return true; }
    case 'focus': { const win = m.role === 'main' ? workspaceMain(owner) : ownerWindow(owner, m.role); if (!win || win.overseerOwner !== owner) throw new Error('That workspace window is no longer open.'); return focusOwned(win, owner); }
    case 'cycle': { const list = scopedWindows(owner).filter(win => win.overseerOwner === owner && roles.has(win.id)); const at = list.findIndex(w => w.isFocused()); const win = list[(at + 1) % list.length]; win?.show(); win?.focus(); return true; }
    case 'forget': {
      workspaceMain(owner); const key = roleKey(owner, m.role), win = ownerWindow(owner, m.role); if (win && win.overseerOwner !== owner) return false; if (win) return false; owners.delete(key);
      // The conversation, grid and Agent view windows keep their display and size after a return, so the
      // next pop-out goes back to the same monitor. One Agent's own window is forgotten with it.
      if (/^agent:/.test(m.role)) { delete saved[key]; persist(); } return true;
    }
    // The Hierarchy's rows moved: its row buttons wait until the pointer moves from where it is now in
    // the workspace's main window. A pointer outside that window is over no row.
    case 'rowsMoved': {
      const win = knownWorkspaceMain(owner), at = win && pointers.get(win.id);
      if (at) rowHolds.set(owner, { id: win.id, x: at.x, y: at.y }); else rowHolds.delete(owner);
      return !!at;
    }
    case 'rowsHeld': return rowHolds.has(owner);
    case 'displays': return screen.getAllDisplays().map(d => ({ id: String(d.id), workArea: d.workArea, scaleFactor: d.scaleFactor, primary: d.id === primary().id }));
    default: throw new Error('Unsupported native window operation.');
  }
}
const server = net.createServer(connection => {
  let buffer = '', handled = false; connection.setEncoding('utf8'); connection.setTimeout(5000, () => connection.destroy());
  connection.on('data', async chunk => {
    trace('native request data');
    if (handled) return;
    buffer += chunk;
    if (buffer.length > 8192) { connection.destroy(); return; }
    const at = buffer.indexOf('\n'); if (at < 0) return;
    handled = true;
    try { const result = await dispatch(JSON.parse(buffer.slice(0, at))); connection.end(JSON.stringify({ result }) + '\n'); trace('native request answered'); }
    catch (error) { connection.end(JSON.stringify({ error: error.message }) + '\n'); }
  });
});
// Never unlink an active instance's socket. A stale socket is removed only after a failed connect.
function listen() {
  server.once('error', error => { if (error.code !== 'EADDRINUSE') console.error('Overseer native windows:', error.message); });
  server.listen(socket, () => { fs.chmodSync(socket, 0o600); fs.writeFileSync(descriptor, JSON.stringify({ socket, token }), { mode: 0o600 }); trace('native bridge listening'); });
}
if (fs.existsSync(socket)) {
  const probe = net.createConnection(socket); probe.on('connect', () => probe.end());
  probe.on('error', error => { if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') { fs.rmSync(socket, { force: true }); listen(); } });
} else listen();
// The app menu keeps Overseer's own items, standard editing and window items, and what the File
// window uses. Code OSS's items carry no ids, so they are matched by label; any other is hidden.
const MENU_KEEP = {
  app: [/^About /, 'Preferences', 'Services', /^Hide /, 'Hide Others', 'Show All', /^Quit /],
  Preferences: ['Settings', 'Extensions', 'Keyboard Shortcuts', 'Themes'],
  Themes: ['Color Theme'],
  File: ['New Text File', 'Open...', 'Save', 'Save As...', 'Save All', 'Auto Save', 'Revert File', 'Close Editor', 'Close Window'],
  Edit: ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Find', 'Replace', 'Toggle Line Comment', 'Toggle Block Comment'],
  Selection: true,
  View: ['Command Palette...', 'Appearance', 'Extensions', 'Terminal', 'Word Wrap'],
  Appearance: ['Full Screen', 'Zoom In', 'Zoom Out', 'Reset Zoom'],
  Go: ['Back', 'Forward', 'Last Edit Location', 'Go to Symbol in Editor...', 'Go to Definition', 'Go to Declaration', 'Go to Type Definition',
    'Go to Implementations', 'Go to References', 'Go to Line/Column...', 'Go to Bracket', 'Next Problem', 'Previous Problem', 'Next Change', 'Previous Change'],
  Window: ['Minimize', 'Zoom', 'Bring All to Front'],
  Help: ['Show All Commands', 'Documentation', 'Search Feature Requests', 'Toggle Developer Tools', 'Open Process Explorer'],
};
const menuLabel = item => String(item.label || '').replace(/&/g, '');
const shownItems = items => items.filter(item => item.visible && item.type !== 'separator');
function tidySeparators(items) {
  let last;
  for (const item of items) {
    if (!item.visible) continue;
    if (item.type === 'separator' && (!last || last.type === 'separator')) { item.visible = false; continue; }
    last = item;
  }
  if (last?.type === 'separator') last.visible = false;
}
function pruneMenuItems(items, keep) {
  if (keep === true) return;
  for (const item of items) {
    if (item.type === 'separator') continue;
    const label = menuLabel(item);
    const kept = Boolean(item.role) || keep.some(entry => typeof entry === 'string' ? entry === label : entry.test(label));
    if (!kept) { item.visible = false; continue; }
    if (!item.submenu || item.role) continue;
    pruneMenuItems(item.submenu.items, MENU_KEEP[label] || []);
    if (!shownItems(item.submenu.items).length) item.visible = false;
  }
  tidySeparators(items);
}
/** One pass per menu Code OSS builds; true when this call changed it. */
function pruneAppMenu(menu, platform = process.platform) {
  if (menu.overseerPruned) return false;
  menu.overseerPruned = true;
  menu.items.forEach((item, index) => {
    const keep = MENU_KEEP[platform === 'darwin' && index === 0 ? 'app' : menuLabel(item)];
    if (!keep || !item.submenu) { item.visible = false; return; }
    pruneMenuItems(item.submenu.items, keep);
  });
  return true;
}
app.whenReady().then(() => {
  trace('app ready');
  for (const event of ['display-removed', 'display-metrics-changed', 'display-added']) screen.on(event, repair);
  // Append to Code OSS's menu, retaining the editor's own menu roles and keyboard commands.
  const windowItems = menu => {
    const windowMenu = menu.items.find(item => item.role === 'windowmenu' || item.label?.replace(/&/g, '') === 'Window')?.submenu;
    if (!windowMenu || windowMenu.items.some(item => item.id === 'overseer-window-reset')) return false;
    trace('window menu found');
    const invoke = action => {
      // Workbench URI routing reaches the same extension command; no webview bridge is introduced.
      const executable = process.execPath;
      import('node:child_process').then(({ spawn }) => { const child = spawn(executable, [`--user-data-dir=${profile}`, '--open-url', `${urlScheme}://beelol.overseer/standalone?action=${action}`], { detached: true, stdio: 'ignore' }); child.unref(); });
    };
    windowMenu.append(new MenuItemCompat({ type: 'separator' }));
    windowMenu.append(new MenuItemCompat({ id: 'overseer-window-detach', label: 'Detach Overseer View to New Window', click: () => invoke('detach') }));
    windowMenu.append(new MenuItemCompat({ label: 'Pop Out Agent View', click: () => invoke('popOutAgentView') }));
    windowMenu.append(new MenuItemCompat({ label: 'Pop Out Agent Grid', click: () => invoke('detachGrid') }));
    windowMenu.append(new MenuItemCompat({ label: 'Pop Out Overseer Chat', click: () => invoke('detachOverseer') }));
    windowMenu.append(new MenuItemCompat({ label: 'Rejoin Overseer View', click: () => invoke('rejoin') }));
    windowMenu.append(new MenuItemCompat({ label: 'Move Overseer View to Main Screen', click: () => invoke('move') }));
    windowMenu.append(new MenuItemCompat({ label: 'Cycle Overseer Windows', click: () => invoke('cycle') }));
    windowMenu.append(new MenuItemCompat({ label: 'Close Agent View', click: () => runCommand('overseer.closeAgentView') }));
    windowMenu.append(new MenuItemCompat({ id: 'overseer-window-reset', label: 'Reset Windows to Main Screen', click: () => invoke('reset') }));
    trace('menu augmentation complete');
    return true;
  };
  // AC-66: Overseer › Jump To › each piece of Overseer, in place of
  // the "Where am I" pin. The keys are the workbench's own; the items run its commands in the window
  // the owner is in (an Agent's own window runs them in its workspace's main workbench).
  const runCommand = (id, ...args) => {
    const focused = BrowserWindow.getFocusedWindow();
    const target = focused && !focused.isDestroyed() ? actualMainFor(focused) : windows().find(isWorkbenchMain);
    if (!target || target.isDestroyed()) return;
    target.webContents.send('vscode:runAction', { id, from: 'menu', args });
  };
  const JUMP = [
    ['hierarchy', 'Hierarchy'], ['chat', 'Overseer Chat', 'Alt+Command+O'], ['agentView', 'Agent View'], ['agentChat', 'Agent Chat'], ['grid', 'Agent Grid'],
  ];
  const jumpMenu = menu => {
    const appMenu = menu.items.find(item => item.role === 'appmenu')?.submenu || (process.platform === 'darwin' ? menu.items[0]?.submenu : undefined);
    if (!appMenu || appMenu.items.some(item => item.id === 'overseer-jump')) return false;
    const submenu = Menu.buildFromTemplate([
      ...JUMP.map(([piece, label, accelerator]) => ({ id: `overseer-jump-${piece}`, label, ...(accelerator ? { accelerator } : {}), click: () => runCommand('overseer.jumpTo', piece) })),
      { type: 'separator' },
      { id: 'overseer-jump-pick', label: 'Jump To…', accelerator: 'Alt+Command+M', click: () => runCommand('overseer.jumpTo') },
    ]);
    // After About (and its separator): the first thing in the Overseer menu that is Overseer's own.
    const at = appMenu.items.findIndex(item => item.type === 'separator');
    appMenu.insert(at < 0 ? appMenu.items.length : at + 1, new MenuItemCompat({ id: 'overseer-jump', label: 'Jump To', submenu }));
    appMenu.insert(at < 0 ? appMenu.items.length : at + 2, new MenuItemCompat({ type: 'separator' }));
    trace('jump menu added');
    return true;
  };
  const own = menu => [pruneAppMenu(menu), jumpMenu(menu), windowItems(menu)].some(Boolean);
  // Code OSS builds a new menu on every change: each one is made Overseer's before it is shown.
  const setMenu = Menu.setApplicationMenu;
  Menu.setApplicationMenu = menu => {
    try { if (menu) own(menu); } catch (error) { console.error('Overseer menu:', error.message); }
    return setMenu.call(Menu, menu);
  };
  // A changed menu reaches the native menu only when it is set again.
  const augment = () => { const menu = Menu.getApplicationMenu(); if (menu && own(menu)) setMenu.call(Menu, menu); };
  // A menu installed before this point, or by another path, is caught here.
  const timer = setInterval(augment, 2500); timer.unref(); augment();
});
// Electron MenuItem is kept out of all renderer/extension code.
import { MenuItem as MenuItemCompat } from 'electron';
app.on('before-quit', () => { for (const win of windows()) remember(win); quitting = true; });
app.on('will-quit', () => { if (server.listening) { server.close(); fs.rmSync(socket, { force: true }); fs.rmSync(descriptor, { force: true }); } });
