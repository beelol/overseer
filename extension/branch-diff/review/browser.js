// Modified for Overseer from Branch Diff (Local) review/browser.js (MIT): adds the
// comparison/base control, Follow (off/following/paused), agent-edit reveal, restores
// the saved scroll anchor once the rows above it have rendered (after reload/restart), and
// per-hunk Accept (mark reviewed) / Reject (restore the base text through the native edit path),
// and (AC-99) a file navigator over the whole worktree. Overseer (AC-264) has two views: Follow shows
// the file the agent is in, live, read-only with its changes marked, and its list is All files (a
// file picked there shows in the same place); Diffs only shows the diffs, and its list is Changed.
import './browser.css';
import { checksView } from './checks-view';
import { StatisticsWorker } from './statistics-client';
import { EditingClient, replaceText } from './editing-client';
import { matching, treeOf, step } from './file-filter';
import { hunkKey, changeLines, acceptedBaseline, keysFromRanges, baselineFromRanges, leftInFile, leftText } from './hide-accepted';
import { RENAMED_ONLY, fileTitle, renamedOnly, noChangesText, reviewQuote } from './file-change';
// A harness by name in tooltips (AC-245), never its lowercase id.
const HARNESS_NAME = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'Local model', generic: 'Program' };

const vscode = acquireVsCodeApi();
window.OverseerUI?.agentDrops?.(m => vscode.postMessage(m));
let nativePresentation = {};
try { nativePresentation = JSON.parse(document.body.dataset.presentation || '{}'); } catch {}
const saved = vscode.getState() || nativePresentation;
const identity = { repository: document.body.dataset.repository, mode: document.body.dataset.mode, target: document.body.dataset.target, runId: document.body.dataset.runId };
// Save repository identity even if the first comparison has not finished yet.
vscode.setState({ ...saved, ...identity });
// R13: the owner pointing or typing here (not a shortcut) tells the extension, with when, so a focus
// Overseer asked for before it never takes the keyboard away from this page afterwards.
{
  let last = 0;
  const note = e => {
    if (!e.isTrusted || (e.type === 'keydown' && (e.metaKey || e.ctrlKey))) return;
    const at = Date.now(); if (at - last < 200) return; last = at;
    vscode.postMessage({ type: 'ownerInput', at });
  };
  document.addEventListener('pointerdown', note, true); document.addEventListener('keydown', note, true);
}
const diffs = document.getElementById('diffs');
const tree = document.getElementById('tree');
const total = document.getElementById('total');
const notice = document.getElementById('notice');
const layout = document.getElementById('layout');
const filter = document.getElementById('filter');
const rows = new Map();
const checks = checksView({
  node, post: message => vscode.postMessage(message), scan: () => pump(),
  jump: id => { if (rows.get(id)?.element.hidden) setHideAccepted(false); jump(id); },
});
// Overseer: Hide accepted. Off: every change since the task started, read
// only, no Accept or Reject anywhere. On: accepted hunks are taken into the baseline (hidden), a file
// with nothing left drops out, and Accept / Reject show. The host remembers it per workspace.
let hideAccepted = document.body.dataset.hideAccepted === '1', hideClickedAt = 0;
// Each changed file's hunk keys against the task's start, once read: { revision, keys, source }.
const fileKeys = new Map();
for (const [id, value] of Object.entries(saved.fileKeys || {})) if (value && value.revision !== undefined && Array.isArray(value.keys)) fileKeys.set(id, value);
const censusTried = new Set();
const closedFiles = new Set(saved.closedFiles || []);
const closedFolders = new Set(saved.closedFolders || []);
let monaco, monacoLoading, disposeMonaco;
const statistics = new StatisticsWorker(__BRANCH_DIFF_STATISTICS_SOURCE__);
const queued = new Set(), requests = new Map(), manual = new Set();
let requestId = 0, clicked, classifying = false, renderFrame, stopped = false;
let snapshot, settings = {}, selected = saved.selected, initialized = false, restoring = true;
let rendering = false, nextSnapshot, pendingJump, hierarchy = saved.hierarchy;
let frame, resizeFrame, persistTimer, progressTimer, pendingState;
// AC-264: 'follow' (the agent's file, All files) or 'diffs' (the diffs, Changed); the host decides.
let view = ['audit', 'follow', 'diffs', 'chat'].includes(document.body.dataset.view) ? document.body.dataset.view : 'diffs';
let agentChat;
// Standalone: whether this Agent's Chat can pop out (the app's windows answered) and whether it is out
// now, in its own window. While it is out this tab says so and renders no second copy of it.
let chatWindowAvailable = false, chatOut = false;
function ensureAgentChat() {
  if (chatOut) return { activate() {}, receive() {}, persist() {}, state() {} };
  return agentChat || (agentChat = window.OverseerAgentChat.create(document.getElementById('agent-chat-body'), { vscode, runId: identity.runId, restored: JSON.parse(document.body.dataset.agentChatState || '{}'),
    window: { out: false, shown: chatWindowAvailable, click: () => {
      agentChat.persist();
      vscode.postMessage({ type: 'agentChatWindow', runId: identity.runId, out: false });
    } } }));
}
function renderChatOut(out, returnedChat) {
  if (out === chatOut) return;
  chatOut = out;
  document.body.dataset.agentChatOut = out ? '1' : '';
  document.getElementById('agent-chat-out').hidden = !out;
  if (out && agentChat) {
    // The conversation now lives in its own window: this copy goes, with its channel.
    agentChat = undefined;
    document.getElementById('agent-chat-body').replaceChildren();
    vscode.postMessage({ type: 'agentChatRelease', runId: identity.runId });
  }
  // The popped-out window may have edited or sent the draft cached here before it left.
  if (!out && returnedChat && returnedChat.runId === identity.runId) {
    vscode.setState({ ...vscode.getState(), agentChat: returnedChat });
  }
  if (!out && view === 'chat') ensureAgentChat().activate();
}
document.getElementById('agent-chat-back')?.addEventListener('click', () => vscode.postMessage({ type: 'agentChatWindow', runId: identity.runId, out: true }));
const activity = new window.OverseerActivity.Timeline();
const activityEvents = new Map();
let activityRun = identity.runId;
let activityTurns = [], activityThrough = 0, auditScrollFrame = 0;
let auditPage = Number.isSafeInteger(saved.audit?.page) ? saved.audit.page : Infinity;
let auditPosition = { scrollTop: saved.audit?.scrollTop || 0, stick: saved.audit?.stick !== false }, auditRestoring = true, auditHistoryReady = false;
function persistAudit() {
  const host = document.getElementById('audit-view');
  if (view === 'audit' && host.clientHeight && !auditRestoring) {
    auditPosition = { scrollTop: host.scrollTop, stick: host.scrollHeight - host.clientHeight - host.scrollTop < 50 };
    vscode.setState({ ...(vscode.getState() || {}), audit: { ...auditPosition, page: Number.isFinite(auditPage) ? auditPage : null } });
  }
}
document.getElementById('audit-view').addEventListener('scroll', persistAudit);
function mergeActivity(items) {
  for (const item of items) if (window.OverseerActivity.accepts(item.event)) activityEvents.set(item.event.seq, item);
  const ordered = [...activityEvents.values()].sort((a, b) => a.event.seq - b.event.seq);
  for (const item of ordered.slice(0, Math.max(0, ordered.length - 100000))) activityEvents.delete(item.event.seq);
  activity.reset({ turns: activityTurns, through: activityThrough, retainTurns: true });
  for (const item of ordered.slice(-100000)) activity.add(item.event, item.label);
}
function renderActivity(restore = false) {
  const list = document.getElementById('audit-list');
  const host = document.getElementById('audit-view');
  const rows = activity.rows();
  const lastPage = Math.max(0, Math.ceil(rows.length / 100) - 1);
  const page = Math.min(auditPage, lastPage);
  document.getElementById('audit-earlier').disabled = page === 0;
  document.getElementById('audit-later').disabled = page === lastPage;
  document.getElementById('audit-range').textContent = rows.length ? `${page * 100 + 1}–${Math.min(rows.length, (page + 1) * 100)} of ${rows.length} actions` : '';
  document.getElementById('audit-empty').hidden = rows.length > 0;
  window.OverseerActivity.renderRows(list, rows.slice(page * 100, (page + 1) * 100), {
    statusText: value => window.OverseerUI?.statusText(value) || value.replace(/_/g, ' '),
    actorName: value => HARNESS_NAME[value] || value,
    errorText: value => window.OverseerPlain?.plain(value, 300) || 'This action could not finish.',
    copy: text => vscode.postMessage({ type: 'copyAudit', text }),
  });
  // Geometry reads after every event force layout between each of the grid's frame updates.
  // The scroll listener already knows whether the owner is following the bottom. Reconcile
  // once at paint time, after the burst of DOM writes, and never measure a hidden Audit.
  if (!auditScrollFrame) auditScrollFrame = requestAnimationFrame(() => {
    auditScrollFrame = 0;
    if (stopped || view !== 'audit' || !auditHistoryReady || !host.clientHeight) return;
    if (auditRestoring) { host.scrollTop = auditPosition.stick ? host.scrollHeight : auditPosition.scrollTop; auditRestoring = false; }
    else if (auditPosition.stick) host.scrollTop = host.scrollHeight;
  });
}
document.getElementById('audit-earlier').addEventListener('click', () => { auditPage = Math.max(0, Math.min(auditPage, Math.ceil(activity.rows().length / 100) - 1) - 1); renderActivity(); persistAudit(); });
document.getElementById('audit-later').addEventListener('click', () => { auditPage = Math.min(Math.ceil(activity.rows().length / 100) - 1, auditPage + 1); renderActivity(); persistAudit(); });
document.getElementById('audit-latest').addEventListener('click', () => { auditPage = Infinity; renderActivity(); persistAudit(); });
// Audit's "5m ago" stays true while it is open.
setInterval(() => { if (!stopped && view === 'audit' && auditHistoryReady) renderActivity(); }, 30000);
// Follow's file (AC-264): its path, who put it there ('agent' or 'user') and the newest message's number.
let viewChosenAt = 0;
// Until the host's first view arrives, the page shows its default; a click on that same view is
// still the owner's choice and must win over the host's later default (AC-72's Audit on select).
let hostViewSeen = false;
// AC-29: files written in the worktree while the followed agent was idle (the owner's own edits, for
// example): listed and marked, never followed.
let idleWrites = new Set();
let followPath = '', followSource = 'agent', followInferred = false, followSeq = 0, followEditor, followModel, followDecorations, followFlash;
const openDirs = new Set(saved.openDirs || []);
const dirCache = new Map(); // folder path -> { loading } | { entries } | { error }
let pendingBrowse;
// The filter over the file list. `found` is the host's newest answer for All files, `beforeFilter` is
// where the unfiltered list was, `cursor` is the row the arrow keys are on.
let found, askedFor, waitingNote, beforeFilter, cursor;
// The shown file's row is to be scrolled to once its folder has been listed.
let revealShown = false;
const closedFound = new Set();
const listTitle = document.getElementById('list-title');
const editing = new EditingClient({ vscode, saved, repository: identity.repository, snapshot: () => snapshot, settings: () => settings, notice: stickyMessage, changed: row => { if (!rows.has(row.entry.id)) release(row); else { if (row.largeWhileEditing && !row.editor?.getModifiedEditor().hasTextFocus()) { row.largeWhileEditing = false; row.renderedRevision = undefined; } ensure(row); updateViewport(); } } });
filter.value = saved.filter || '';
layout.value = saved.layout === 'split' ? 'split' : 'unified';
let navWidth = saved.navWidth || 260;
const setNavWidth = value => {
  navWidth = Math.max(160, Math.min(Math.max(160, innerWidth * 0.55), value));
  document.documentElement.style.setProperty('--nav-width', navWidth + 'px');
  document.getElementById('resize').setAttribute('aria-valuenow', Math.round(navWidth));
};
setNavWidth(navWidth);
const toggleNavigator = document.getElementById('toggle-navigator');
function collapseNavigator(value) {
  document.body.classList.toggle('nav-collapsed', value);
  toggleNavigator.setAttribute('aria-expanded', String(!value));
  // A real toggle: pressed (highlighted) while the file list shows.
  toggleNavigator.setAttribute('aria-pressed', String(!value));
  toggleNavigator.title = value ? 'Show the file list' : 'Hide the file list';
}
collapseNavigator(!!saved.navCollapsed);
toggleNavigator.addEventListener('click', () => { collapseNavigator(!document.body.classList.contains('nav-collapsed')); persist(); });
function persist() {
  clearTimeout(persistTimer);
  if (!snapshot) return;
  if (document.visibilityState === 'hidden') return;
  // Overseer (AC-264): Follow hides the diffs; the list's state is kept and the diffs' position left as it was.
  if (view === 'follow') {
    pendingState = { ...(pendingState || saved), ...identity, navWidth, navCollapsed: document.body.classList.contains('nav-collapsed'), filter: filter.value, openDirs: [...openDirs] };
    persistTimer = setTimeout(flushState, 100);
    return;
  }
  // Overseer: a hidden or zero-height view clamps scrollTop to 0; keep the last real position.
  if (!diffs.clientHeight) return;
  pendingState = { ...identity, layout: layout.value, closedFiles: [...closedFiles], closedFolders: [...closedFolders],
    navWidth, navCollapsed: document.body.classList.contains('nav-collapsed'), filter: filter.value,
    selected, scrollTop: diffs.scrollTop, anchor: restoreGoal ? { ...restoreGoal } : anchor(), hierarchy,
    openDirs: [...openDirs] };
  persistTimer = setTimeout(flushState, 100);
}
function flushState() {
  clearTimeout(persistTimer);
  if (pendingState) {
    vscode.setState({ ...pendingState, gridView: vscode.getState()?.gridView, drafts: editing.state(), agentChat: agentChat?.state() || vscode.getState()?.agentChat, audit: vscode.getState()?.audit, followPresentation: vscode.getState()?.followPresentation, fileKeys: Object.fromEntries([...fileKeys].slice(-500)) });
    if (document.body.dataset.nativePresentation === '1') {
      const state = Object.fromEntries(['repository', 'mode', 'target', 'runId', 'selected', 'scrollTop', 'anchor', 'filter', 'openDirs', 'navWidth', 'navCollapsed', 'hierarchy'].map(key => [key, pendingState[key]]));
      vscode.postMessage({ type: 'reviewPresentation', state });
    }
  }
}
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}
function message(text, scope = 'action') { notice.textContent = text || ''; notice.hidden = !text; notice.dataset.scope = scope; }
// Owner-action errors remain visible while file-comparison diagnostics stay in file views.
let stickyNotice;
function comparisonMessage(text) {
  const sticky = stickyNotice && Date.now() < stickyNotice.until;
  message(sticky ? stickyNotice.text : text, sticky ? 'action' : 'comparison');
}
function stickyMessage(text) { stickyNotice = text ? { text, until: Date.now() + 10000 } : undefined; message(text); }
function anchor() {
  // At the top of Diffs, keep the file header visible as the first diff renders.
  if (view === 'diffs' && diffs.scrollTop === 0) return;
  const viewport = diffs.getBoundingClientRect();
  let fallback;
  for (const element of diffs.children) {
    if (element.offsetTop + element.offsetHeight <= diffs.scrollTop) continue;
    if (element.offsetTop >= diffs.scrollTop + diffs.clientHeight) break;
    const row = rows.get(element.dataset.id);
    if (!row) continue;
    if (row.readingAnchor) { const range = row.readingDecoration && row.modified?.getDecorationRange(row.readingDecoration); return { ...row.readingAnchor, line: range?.startLineNumber || row.readingAnchor.line }; }
    const value = { id: row.entry.id, offset: diffs.scrollTop - row.element.offsetTop };
    fallback ||= value;
    const editor = view === 'diffs' && row.editor?.getModifiedEditor();
    const dom = editor?.getDomNode();
    if (dom) {
      const box = dom.getBoundingClientRect();
      const top = Math.max(viewport.top, row.header?.getBoundingClientRect().bottom || box.top);
      for (const element of dom.querySelectorAll('.view-line')) {
        const rect = element.getBoundingClientRect();
        if (element.closest('.view-zones') || rect.bottom <= top || rect.top >= viewport.bottom) continue;
        const y = (Math.max(rect.top, top) + Math.min(rect.bottom, viewport.bottom)) / 2;
        const target = editor.getTargetAtClientPoint(box.left + editor.getLayoutInfo().contentLeft + 8, y);
        const line = target?.type !== monaco.editor.MouseTargetType.CONTENT_VIEW_ZONE && target?.position?.lineNumber;
        if (!Number.isSafeInteger(line) || line <= 0) continue;
        Object.assign(value, { line, lineOffset: box.top - viewport.top + editor.getTopForLineNumber(line) - editor.getScrollTop() });
        return value;
      }
    }
  }
  return fallback;
}
// Overseer: rows start as short placeholders after a reload and later snapshots can release
// rendered rows, so the saved anchor is re-applied as diffs render and relayout until the user
// interacts with the review (or jumps/follows). Until then it is also the position we save.
let restoreGoal = saved.runId === identity.runId && saved.anchor && typeof saved.anchor.id === 'string' ? { ...saved.anchor, offset: Number(saved.anchor.offset) || 0 } : undefined;
document.body.dataset.restore = restoreGoal ? 'pending' : 'none';
function pursueRestore() {
  // Overseer: restoreAnchor draws the row, and Monaco can relayout inside that draw and come back
  // here, finishing (and clearing) the goal. Work on this call's goal, never on the shared one: a
  // throw here ran inside the diff update and left the file without its Accept/Reject actions.
  const goal = restoreGoal;
  if (!goal) return;
  const row = rows.get(goal.id);
  if (!row) return;
  const want = restoreAnchor(goal);
  if (Math.abs(diffs.scrollTop - want) < 2 && !snapshot?.cached && row.element.dataset.loadState === 'rendered') {
    document.body.dataset.restore = 'reached';
    // A navigator jump only bridges initial loading. Once Monaco has computed
    // the diff, normal model-line anchors own live edits and later restoration.
    if (goal.navigation && restoreGoal === goal && row.element.getAttribute('aria-busy') === 'false') restoreGoal = undefined;
  }
}
function stopRestore(reason) { for (const row of rows.values()) clearReadingAnchor(row); if (restoreGoal) { restoreGoal = undefined; document.body.dataset.restore = 'cancelled:' + reason; } }
for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) document.addEventListener(type, event => { if (view === 'diffs' && (diffs.contains(event.target) || document.getElementById('navigator').contains(event.target))) stopRestore(type); }, { passive: true, capture: true });
function restoreAnchor(value) {
  const row = value && rows.get(value.id);
  if (!row) return;
  let want = row.element.offsetTop + value.offset;
  diffs.scrollTop = want;
  const editor = row.editor?.getModifiedEditor(), dom = editor?.getDomNode();
  if (dom && Number.isSafeInteger(value.line) && value.line > 0 && Number.isFinite(value.lineOffset)) {
    const tracked = row.readingDecoration && row.modified?.getDecorationRange(row.readingDecoration);
    const line = Math.min(tracked?.startLineNumber || value.line, editor.getModel()?.getLineCount() || value.line);
    if (row.readingAnchor) row.readingAnchor.line = line;
    // The browser can clamp the provisional scroll after a row shrinks.
    // Measured rectangles are relative to that actual position.
    want = diffs.scrollTop + dom.getBoundingClientRect().top - diffs.getBoundingClientRect().top + editor.getTopForLineNumber(line) - editor.getScrollTop() - value.lineOffset;
    diffs.scrollTop = want;
  }
  drawNow(row);
  return want;
}
// Overseer: Monaco moves its lines on its next animation frame, but the scroll set above applies
// at once. Draw the lines in this same task, so no frame shows the reading line out of place.
// Only once Monaco has diffed the row: before that it is the whole file unfolded, and drawing
// every line of it in each resize held back the diff and so the hunk Accept/Reject controls.
function drawNow(row) {
  if (!row?.editor || !row.diffed) return;
  row.editor.getOriginalEditor().render(); row.editor.getModifiedEditor().render();
}
function clearReadingAnchor(row) {
  const tracked = row.readingDecoration && row.modified?.getDecorationRange(row.readingDecoration);
  if (restoreGoal?.id === row.entry.id && tracked) restoreGoal = { ...restoreGoal, line: tracked.startLineNumber };
  if (row.readingDecoration && row.modified && !row.modified.isDisposed()) row.modified.deltaDecorations([row.readingDecoration], []);
  row.readingDecoration = undefined; row.readingAnchor = undefined;
}
// Overseer: live refreshes re-select the file at the diff anchor. Never scroll the navigator
// under a user who is pointing at or scrolling it (items would move under the cursor).
let navigatorTouched = 0;
function navigatorBusy() { return Date.now() - navigatorTouched < 4000; }
function select(id) {
  if (!id || selected === id) return;
  selected = id;
  for (const button of tree.querySelectorAll('[data-id]')) {
    const active = button.dataset.id === id;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
    if (active && !navigatorBusy()) button.scrollIntoView({ block: 'nearest' });
  }
  persist();
}
function trackScroll() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => { updateViewport(); const current = anchor(); if (current) select(current.id); persist(); });
}
diffs.addEventListener('scroll', trackScroll, { passive: true });
function jump(id, keepHeader = false) {
  stopRestore('jump');
  const row = rows.get(id); if (!row) { pendingJump = id; return; }
  // The first scroll can be clamped while neighbouring diffs are short loading
  // placeholders. Keep an explicit navigator choice through their later layout;
  // real reader input cancels this through the existing restore cancellation.
  if (keepHeader) { restoreGoal = { id, offset: 0, navigation: true }; document.body.dataset.restore = 'pending:jump'; }
  clicked = id; closedFiles.delete(id); row.nearby = true; fold(row); ensure(row);
  diffs.scrollTop = row.element.offsetTop;
  // Overseer (AC-149): following an agent must not take keyboard focus from the chat; the header
  // takes focus only when the review already has it (the user is navigating in it).
  select(id); if (document.hasFocus()) row.header.focus({ preventScroll: true }); updateViewport(); persist();
}
function changedEntries() { return (snapshot?.entries || []).filter(e => !e.browsed); }
function changesOnly() { return view !== 'follow'; }
function countsText(id) {
  const data = id && rows.get(id)?.element.dataset;
  return data && data.additions !== undefined ? [data.additions, data.deletions] : undefined;
}
/** The file Code shows: one opened over it, else the one Follow is on. */
function codePath() { return fileOpen?.from === 'follow' ? fileOpen.path : followPath; }
/** A row's name with its matched letters marked. */
function markedName(className, name, ranges = []) {
  const label = node('span', className);
  let at = 0;
  for (const [start, end] of ranges) {
    label.append(name.slice(at, start), node('span', 'match', name.slice(start, end)));
    at = end;
  }
  label.append(name.slice(at));
  return label;
}
function fileButton(relPath, entry, ranges) {
  const changed = !!entry && !entry.browsed;
  const shown = view === 'follow' ? relPath === codePath() : !!entry && entry.id === selected;
  const button = node('button', 'file' + (shown ? ' active' : '') + (changed ? ' changed' : ''));
  if (entry) button.dataset.id = entry.id;
  button.dataset.path = relPath;
  button.title = relPath + (entry?.unsaved ? ' (unsaved)' : '') + (entry?.conflicted ? ' (conflicted)' : '') + (entry?.readOnly ? ' (staged: read-only)' : '');
  button.setAttribute('role', 'treeitem'); button.setAttribute('aria-selected', String(shown));
  const idle = idleWrites.has(relPath);
  button.setAttribute('aria-label', [relPath, changed && entry.status, entry?.unsaved && 'unsaved', entry?.conflicted && 'conflicted', idle && 'changed while the agent was idle'].filter(Boolean).join(', '));
  if (idle) { button.classList.add('idle-write'); button.title += ' (changed while the agent was idle, not followed)'; }
  // Codicon per file, plus markers: conflicted (warning) and unsaved (filled dot).
  const icon = node('span', 'codicon codicon-' + (entry?.conflicted ? 'warning' : 'file')); icon.setAttribute('aria-hidden', 'true');
  button.append(icon, markedName('file-name', relPath.split('/').pop(), ranges));
  if (entry?.unsaved) { const m = node('span', 'marker codicon codicon-circle-filled'); m.title = 'Unsaved edits'; m.setAttribute('aria-hidden', 'true'); button.append(m); }
  if (idle) { const m = node('span', 'marker idle-marker codicon codicon-person'); m.title = 'Changed while the agent was idle: not its edit, so Follow did not go there'; m.setAttribute('aria-hidden', 'true'); button.append(m); }
  if (changed) {
    const counts = node('span', 'counts'); const c = countsText(entry.id);
    if (c) counts.replaceChildren(node('span', 'additions', '+' + c[0]), node('span', 'deletions', '−' + c[1]));
    button.append(counts, node('span', 'status status-' + entry.status, entry.status));
  }
  if (entry?.conflicted) button.classList.add('conflicted');
  // ⌘-click opens the file beside, in the File window; a plain click keeps it in this view.
  button.addEventListener('click', event => (event.metaKey || event.ctrlKey ? openBeside(relPath) : openPath(relPath)));
  return button;
}
/**
 * Changed (Diffs only): a file jumps to its diff. All files is Follow's list (AC-264): every file of the worktree, each shown in the review's middle, in place of the agent's.
 */
function openPath(relPath) {
  if (beforeFilter) beforeFilter.picked = relPath;
  // With a file open from Diffs, another file in the list replaces it there.
  if (fileOpen) { openSurfaceFile(relPath, fileOpen.from); return; }
  if (view === 'follow') { markFollowed(relPath); vscode.postMessage({ type: 'showFile', path: relPath }); return; }
  const entry = snapshot?.entries.find(e => e.path === relPath);
  if (entry) { jump(entry.id, true); return; }
  pendingBrowse = relPath;
  vscode.postMessage({ type: 'browse', path: relPath });
}
function requestDirectory(path, listing) {
  if (listing.pending) { listing.refresh = true; return; }
  listing.pending = true;
  vscode.postMessage({ type: 'listDir', path });
}
function listDir(dirPath) {
  if (!dirCache.has(dirPath)) {
    const listing = { loading: true };
    dirCache.set(dirPath, listing);
    requestDirectory(dirPath, listing);
  }
  return dirCache.get(dirPath);
}
function receiveDirectory(value) {
  const previous = dirCache.get(value.path);
  const listing = value.error ? { error: value.error } : { entries: value.entries || [], limit: previous?.limit };
  dirCache.set(value.path, listing);
  if (previous?.refresh) requestDirectory(value.path, listing);
  const changed = !previous || previous.loading || previous.error !== listing.error ||
    JSON.stringify(previous.entries) !== JSON.stringify(listing.entries);
  if (changed && !changesOnly()) renderTree();
}
function renderTree() {
  const only = changesOnly();
  // AC-264: the list follows the view: Changed in Diffs only, All files in Follow.
  listTitle.textContent = only ? 'Changed' : 'All files';
  listTitle.title = only ? 'The files the agent changed; each jumps to its diff.' : 'Every file in the agent\'s worktree; each shows here, in place of the agent\'s file.';
  document.body.dataset.nav = only ? 'changes' : 'all';
  const fragment = document.createDocumentFragment();
  if (only && filtering()) populateFilteredChanges(fragment);
  else if (only) populateChanges(fragment);
  else if (filtering()) populateFilteredAll(fragment);
  else populateAll('', fragment);
  const navigator = document.getElementById('navigator');
  const scrollTop = navigator.scrollTop;
  tree.replaceChildren(fragment); navigator.scrollTop = scrollTop;
  markCursor(); scrollToShown();
}
function shownRow() { return tree.querySelector('.file.active'); }
function scrollToShown() {
  const row = revealShown && shownRow();
  if (!row) return;
  revealShown = false;
  row.scrollIntoView({ block: 'nearest' });
}
function populateChanges(fragment) {
  const root = { dirs: new Map(), files: [] };
  for (const entry of changedEntries()) {
    if (fileDone(entry)) continue;
    const parts = entry.path.split('/'); parts.pop(); let dir = root;
    for (const part of parts) { if (!dir.dirs.has(part)) dir.dirs.set(part, { dirs: new Map(), files: [] }); dir = dir.dirs.get(part); }
    dir.files.push(entry);
  }
  const populate = (dir, parent, prefix) => {
    for (const [name, child] of dir.dirs) {
      const key = prefix + name + '/';
      const group = node('details', 'folder'); group.open = !closedFolders.has(key);
      const summary = node('summary', '', name); summary.title = key; group.append(summary);
      const children = node('div', 'folder-children'); children.setAttribute('role', 'group'); group.append(children);
      group.addEventListener('toggle', () => { if (group.open) closedFolders.delete(key); else closedFolders.add(key); persist(); });
      populate(child, children, key); parent.append(group);
    }
    for (const entry of dir.files) parent.append(fileButton(entry.path, entry));
  };
  populate(root, fragment, '');
}
// All files: the worktree one folder at a time (listed when opened); changed files keep their
// status and counts, and folders holding changes are marked.
function populateAll(dirPath, parent) {
  const listing = listDir(dirPath);
  if (listing.loading) { parent.append(node('div', 'tree-note', 'Loading…')); return; }
  if (listing.error) { parent.append(node('div', 'tree-note', listing.error)); return; }
  const byPath = entriesByPath();
  const changedDirs = new Set();
  for (const e of changedEntries()) { const parts = e.path.split('/'); for (let i = 1; i < parts.length; i++) changedDirs.add(parts.slice(0, i).join('/')); }
  const limit = listing.limit || 500;
  let shown = 0;
  for (const item of listing.entries) {
    const rel = dirPath ? dirPath + '/' + item.name : item.name;
    if (shown++ >= limit) {
      const more = node('button', 'tree-more', `Show more (${listing.entries.length - limit} left)`);
      more.addEventListener('click', () => { listing.limit = limit + 500; renderTree(); });
      parent.append(more); break;
    }
    if (!item.dir) { parent.append(fileButton(rel, byPath.get(rel))); continue; }
    const group = node('details', 'folder'); group.open = openDirs.has(rel);
    const summary = node('summary', changedDirs.has(rel) ? 'has-changes' : '', item.name); summary.title = rel + '/';
    group.append(summary);
    const children = node('div', 'folder-children'); children.setAttribute('role', 'group'); group.append(children);
    group.addEventListener('toggle', () => {
      if (group.open) { openDirs.add(rel); if (!children.childElementCount) populateAll(rel, children); }
      else openDirs.delete(rel);
      persist();
    });
    if (group.open) populateAll(rel, children);
    parent.append(group);
  }
  if (!listing.entries.length && !dirPath) parent.append(node('div', 'tree-note', 'The worktree is empty.'));
}
// ---- The filter: files by name or part of their path, in the folders that hold them and no others.
// Changed is filtered here; All files is searched by the host, which knows folders never opened here.
function filtering() { return !!filter.value.trim(); }
function entriesByPath() { return new Map((snapshot?.entries || []).map(entry => [entry.path, entry])); }
function filteredChanges() { return matching(changedEntries().filter(entry => !fileDone(entry)), filter.value); }
function populateFilteredChanges(fragment) {
  const entries = filteredChanges();
  const paths = entries.map(entry => entry.path);

  appendFound(fragment, treeOf(paths, filter.value));
  if (!entries.length) fragment.append(node('div', 'tree-note', `No changed file matches “${filter.value.trim()}”.`));
}
function populateFilteredAll(fragment) {
  askHost();
  if (!found) { fragment.append(node('div', 'tree-note', 'Searching…')); return; }

  const paths = found.files.map(file => file.path);
  const ignored = found.files.filter(file => file.ignored).map(file => file.path);

  appendFound(fragment, treeOf(paths, found.query), new Set(ignored));
  if (!found.files.length) fragment.append(node('div', 'tree-note', `No file matches “${found.query.trim()}”.`));
  appendFoundNotes(fragment);
}
function appendFound(parent, folder, ignored = new Set(), entries = entriesByPath()) {
  for (const child of folder.folders) {
    const group = node('details', 'folder'); group.open = !closedFound.has(child.path);
    const summary = node('summary', ''); summary.title = child.path + '/';
    summary.append(markedName('folder-name', child.name, child.ranges));
    const children = node('div', 'folder-children'); children.setAttribute('role', 'group');
    group.addEventListener('toggle', () => { if (group.open) closedFound.delete(child.path); else closedFound.add(child.path); });
    appendFound(children, child, ignored, entries);
    group.append(summary, children); parent.append(group);
  }
  for (const file of folder.files) {
    const button = fileButton(file.path, entries.get(file.path), file.ranges);
    if (ignored.has(file.path)) { button.classList.add('ignored'); button.title += ' (ignored by Git)'; }
    parent.append(button);
  }
}
/** What the list leaves out: files past its limit, and large ignored folders to look inside. */
function appendFoundNotes(fragment) {
  if (found.total > found.files.length) fragment.append(node('div', 'tree-note', `The best ${found.files.length} of ${found.total.toLocaleString()} files. Type more to narrow it down.`));
  if (found.cut) fragment.append(node('div', 'tree-note', 'This folder has more files than were read. Type more of the path.'));

  for (const name of found.folders.slice(0, 3)) {
    const look = node('button', 'tree-more', `Look inside ${name}/`);
    look.title = `${name}/ is a large folder Git ignores`;
    look.addEventListener('click', () => { setFilter(name + '/'); filter.focus(); });
    fragment.append(look);
  }
}
/** Asks for the typed text once. The rows on screen stay until the answer, unless it takes a while. */
function askHost({ again = false } = {}) {
  if (askedFor === filter.value && !again) return;
  if (askedFor !== filter.value) {
    clearTimeout(waitingNote);
    waitingNote = setTimeout(() => { found = undefined; renderTree(); }, 400);
  }
  askedFor = filter.value;
  vscode.postMessage({ type: 'findFiles', query: filter.value });
}
function receiveFound(value) {
  if (value.query !== filter.value || !filtering()) return;
  clearTimeout(waitingNote);
  const { type, ...answer } = value;
  if (JSON.stringify(answer) === JSON.stringify(found)) return;

  if (found?.query !== answer.query) { closedFound.clear(); cursor = undefined; }
  found = answer;
  cursor ||= answer.files[0]?.path;
  if (!changesOnly()) renderTree();
}
function setFilter(text) { filter.value = text; filterChanged(); }
function filterChanged() {
  if (!filtering()) leaveFilter();
  else {
    beforeFilter ||= { scrollTop: document.getElementById('navigator').scrollTop };
    if (changesOnly()) filterChanges(); else askHost();
  }
  persist();
}
function filterChanges() {
  closedFound.clear();
  cursor = filteredChanges()[0]?.path;
  renderTree();
}
/** The unfiltered list as it was. A file picked from the filter also has its folders open. */
function leaveFilter() {
  const before = beforeFilter;
  clearTimeout(waitingNote);
  found = askedFor = beforeFilter = cursor = undefined;
  if (before?.picked && view === 'follow') openFoldersOf(before.picked);

  renderTree();
  if (before) document.getElementById('navigator').scrollTop = before.scrollTop;
  revealShown = !!before?.picked;
  scrollToShown();
}
/** The rows the arrow keys go through: every file on screen, not those in closed folders. */
function visibleFiles() { return [...tree.querySelectorAll('.file')].filter(button => button.offsetParent); }
function markCursor(reveal = false) {
  let row;
  for (const button of tree.querySelectorAll('.file')) {
    const on = document.activeElement === filter && button.dataset.path === cursor;
    button.classList.toggle('cursor', on);
    if (on) { button.id = 'tree-cursor'; row = button; } else button.removeAttribute('id');
  }
  if (row) filter.setAttribute('aria-activedescendant', 'tree-cursor'); else filter.removeAttribute('aria-activedescendant');
  if (reveal) row?.scrollIntoView({ block: 'nearest' });
}
function moveCursor(by) {
  const paths = visibleFiles().map(button => button.dataset.path);
  cursor = step(paths, cursor || shownRow()?.dataset.path, by);
  markCursor(true);
}
filter.addEventListener('input', filterChanged);
filter.addEventListener('focus', () => markCursor());
filter.addEventListener('blur', () => markCursor());
filter.addEventListener('keydown', event => {
  if (event.isComposing) return;
  const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (by) { event.preventDefault(); moveCursor(by); return; }
  if (event.key === 'Enter') {
    const row = visibleFiles().find(button => button.id === 'tree-cursor');
    if (row) { event.preventDefault(); (event.metaKey || event.ctrlKey ? openBeside : openPath)(row.dataset.path); }
    return;
  }
  if (event.key !== 'Escape' || !filter.value) return;
  event.preventDefault(); event.stopPropagation();
  setFilter('');
});
for (const type of ['wheel', 'pointermove', 'pointerdown', 'keydown']) document.getElementById('navigator').addEventListener(type, () => { navigatorTouched = Date.now(); }, { passive: true });
function fold(row) {
  const closed = closedFiles.has(row.entry.id);
  if (row.element.classList.contains('collapsed') === closed) { if (!closed) ensure(row); return; }
  const position = row.element.classList.contains('collapsed') !== closed ? anchor() : undefined;
  if (position?.id === row.entry.id && closed) position.offset = 0;
  row.element.classList.toggle('collapsed', closed);
  row.toggle.setAttribute('aria-expanded', String(!closed));
  if (closed) release(row); else ensure(row);
  restoreAnchor(position);
}
function makeRow(entry) {
  const element = node('article', 'diff-file'); element.dataset.id = entry.id;
  const header = node('header', 'file-header'); header.tabIndex = -1;
  const toggle = node('button', 'fold'); toggle.setAttribute('aria-label', 'Collapse or expand ' + entry.path); toggle.title = 'Collapse or expand'; toggle.setAttribute('aria-expanded', 'true');
  const title = node('a', 'file-path', fileTitle(entry)); title.setAttribute('role', 'link');
  const status = node('span', 'status'); const unsaved = node('span', 'unsaved');
  const stats = node('span', 'stats', '…');
  const open = node('button', 'open-native', '↗'); open.title = 'Open in native diff (undo, redo, Git gutters)'; open.setAttribute('aria-label', 'Open ' + entry.path + ' in native diff');
  if (document.body.dataset.standaloneOwner) { open.title = 'Open the file here, in the Agent view (Back returns to Diffs)'; open.setAttribute('aria-label', 'Open ' + entry.path); }
  // Overseer (AC-263): the agent's changes are Accepted or Rejected, per change and per file; saving
  // what the owner typed is a separate "Save your edits", shown only once they have typed.
  // A narrow card shows them as icons only: a solid check in the accept
  // colour and an X in the reject colour, drawn as strokes so they read at a glance; the words stay
  // in the tooltip and label.
  const fileButton = (cls, d) => {
    const b = node('button', cls), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', 'file-glyph');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.append(path);
    b.append(svg, node('span', 'file-word')); b.hidden = true; return b;
  };
  const reviewFile = node('button', 'file-review', 'Review');
  reviewFile.hidden = true;
  reviewFile.title = 'Show Accept, Reject and Comment for each change. Hide accepted changes.';
  reviewFile.addEventListener('click', () => {
    setHideAccepted(true);
    if (!acceptFile.hidden && !row.element.hidden) acceptFile.focus({ preventScroll: true });
    else document.getElementById('hide-accepted')?.focus();
  });
  const acceptFile = fileButton('file-accept', 'M3 8.5l3.2 3.2L13 4.8'), rejectFile = fileButton('file-reject', 'M4 4l8 8M12 4l-8 8');
  const save = node('button', 'save-file', 'Save your edits'); save.disabled = true; save.hidden = true;
  save.title = "Save your edits (Cmd+S): writes what you typed to this file. It does not accept or reject the agent's changes.";
  // An unchanged file opened from the navigator can be closed again (AC-99).
  const close = node('button', 'close-file'); close.title = 'Close this file (it has no changes)'; close.setAttribute('aria-label', 'Close ' + entry.path);
  const closeIcon = node('span', 'codicon codicon-close'); closeIcon.setAttribute('aria-hidden', 'true'); close.append(closeIcon);
  close.addEventListener('click', () => vscode.postMessage({ type: 'unbrowse', path: row.entry.path }));
  const editStatus = node('span', 'edit-status'); editStatus.setAttribute('role', 'status');
  const host = node('div', 'diff-body'); host.style.height = '220px';
  header.append(toggle, status, title, unsaved, editStatus, stats, save, reviewFile, acceptFile, rejectFile, open, close); element.append(header, host);
  const progress = node('span', 'file-loading'); progress.setAttribute('role', 'status'); progress.hidden = true; header.insertBefore(progress, stats);
  const row = { entry, element, header, toggle, title, status, unsaved, stats, host, progress, open, save, close, editStatus, reviewFile, acceptFile, rejectFile, nearby: false };
  loading(row, true);
  save.addEventListener('click', () => editing.save(row));
  acceptFile.addEventListener('click', () => acceptWholeFile(row));
  rejectFile.addEventListener('click', () => rejectWholeFile(row));
  title.addEventListener('click', event => {
    event.preventDefault();
    if (event.metaKey || event.ctrlKey) { openBeside(row.entry.path); return; }
    if (!row.entry.pending && !snapshot.cached) vscode.postMessage({ type: 'openFile', id: row.entry.id, version: snapshot.version, seq: ++fileSeq });
  });
  toggle.addEventListener('click', () => { if (closedFiles.has(entry.id)) closedFiles.delete(entry.id); else closedFiles.add(entry.id); fold(row); persist(); });
  open.addEventListener('click', () => { if (!row.entry.pending && !snapshot.cached) vscode.postMessage({ type: 'open', id: entry.id, version: snapshot.version, seq: ++fileSeq }); });
  return row;
}
function loading(row, value) {
  row.element.setAttribute('aria-busy', String(value));
  row.progress.hidden = !value || !row.renderedRevision;
  row.progress.textContent = value ? 'Updating…' : '';
  if (value && !row.editor && !row.renderedRevision && !row.host.querySelector('.loading')) {
    const status = node('div', 'loading'); status.setAttribute('role', 'status');
    const spinner = node('span', 'spinner'); spinner.setAttribute('aria-hidden', 'true');
    status.append(spinner, node('span', '', 'Loading diff…')); row.host.replaceChildren(status);
  }
}
function release(row) {
  queued.delete(row);
  if (!row.editor || !editing.release(row)) return;
  clearReadingAnchor(row);
  row.viewState = row.editor.saveViewState();
  row.hunks = []; row.hunkDecorations = undefined;
  row.listeners.forEach(l => l.dispose());
  row.editor.dispose(); row.original.dispose(); row.modified.dispose();
  row.editor = undefined; row.body = undefined; row.renderedRevision = undefined; row.save.disabled = true;
  row.reviewFile.hidden = row.acceptFile.hidden = row.rejectFile.hidden = true;
  loading(row, true);
}
function relevant(row) { return !stopped && view === 'diffs' && rows.get(row.entry.id) === row && row.nearby && !closedFiles.has(row.entry.id) && !row.element.hidden; }
function reviewKey(value) { return JSON.stringify([value.repository, value.mode, value.target, value.description?.headName,
  value.description?.base, value.description?.mergeBase]); }
function valid(job) {
  // A newer snapshot may be waiting for the current DOM batch to yield.
  if (nextSnapshot && (reviewKey(nextSnapshot) !== job.review ||
      !nextSnapshot.entries.some(e => e.id === job.row.entry.id && !e.pending && e.revision === job.revision))) return false;
  return !snapshot.cached && !job.row.entry.pending && relevant(job.row) && job.revision === job.row.entry.revision && job.generation === job.row.generation && job.review === reviewKey(snapshot); }
function priority(row) {
  if (row.entry.id === clicked) return -1e9;
  const start = row.element.offsetTop, end = start + row.element.offsetHeight;
  const top = diffs.scrollTop, bottom = top + diffs.clientHeight;
  if (start <= bottom && end >= top) return Math.max(0, start - top);
  return 1e6 + Math.min(Math.abs(start - bottom), Math.abs(end - top));
}
function ensure(row) {
  if (editing.held(row) || !initialized || !snapshot || snapshot.cached || row.entry.pending || !row.entry.revision || !relevant(row)) return;
  if (row.renderedRevision === row.entry.revision || [...requests.values()].some(job => job.row === row && !job.census && job.revision === row.entry.revision && job.review === reviewKey(snapshot))) return;
  loading(row, true); queued.add(row);
}
function finish(job) {
  requests.delete(job.id);
  if (job.row.entry.id === clicked) clicked = undefined;
  if (relevant(job.row)) ensure(job.row);
  pump();
}
function pump() {
  if (stopped || !snapshot) return;
  for (const row of queued) if (!relevant(row) || row.entry.pending || row.renderedRevision === row.entry.revision) queued.delete(row);
  for (const job of requests.values()) if (job.body && !valid(job) && job.state !== 'classifying') requests.delete(job.id);
  const candidates = [...queued].sort((a, b) => priority(a) - priority(b));
  for (const row of candidates) {
    if (requests.size >= 4) break;
    queued.delete(row);
    if ([...requests.values()].some(job => job.row === row && !job.census)) continue;
    const job = { id: ++requestId, row, revision: row.entry.revision, review: reviewKey(snapshot), generation: row.generation, state: 'reading' };
    requests.set(job.id, job); row.element.dataset.loadState = 'reading';
    vscode.postMessage({ type: 'body', id: row.entry.id, version: snapshot.version, revision: row.entry.revision, request: job.id });
  }
  if (!classifying) {
    const job = [...requests.values()].filter(job => job.state === 'ready' && valid(job)).sort((a, b) => priority(a.row) - priority(b.row))[0];
    if (job) prepare(job);
  }
  if ((hideAccepted || (checks.open && view === 'diffs')) && !classifying && !queued.size && !requests.size) census();
}
async function prepare(job) {
  classifying = true; job.state = 'classifying';
  try {
    const row = job.row, body = job.body;
    if (body.problem) rememberKeys(row.entry.id, body.revision, [], 'problem');
    const stats = body.problem ? undefined : row.classification?.revision === body.revision ? row.classification :
      await statistics.compute(body.original, body.modified, row.entry.browsed ? undefined : row.entry.path);
    if (!valid(job)) return;
    if (stats) row.classification = { ...stats, revision: body.revision };
    checks.update(snapshot, rows);
    if (stats?.ranges) rememberKeys(row.entry.id, body.revision, keysFromRanges(row.entry.path, body.original, body.modified, stats.ranges), 'worker');
    // Yield between visible editor creations. Never build a screen of editors in one task.
    await new Promise(resolve => { renderFrame = requestAnimationFrame(resolve); });
    if (!valid(job)) return;
    const guarded = stats && (stats.reason || stats.additions + stats.deletions > (settings.largeDiffThreshold || 500));
    row.largeWhileEditing = !!guarded && !!row.editor?.getModifiedEditor().hasTextFocus();
    if (guarded && !manual.has(row.entry.id) && !editing.pending(row) && !row.editor?.getModifiedEditor().hasTextFocus()) showCard(row, body, stats);
    else {
      if (!body.problem) await loadMonaco();
      if (valid(job)) applyBody(body);
    }
  } catch (error) {
    if (valid(job)) { console.error(error); showProblem(job.row, job.revision, 'This diff could not be drawn. Open in Native Diff to inspect it.'); }
  } finally { classifying = false; finish(job); }
}
function showCounts(row, stats) {
  row.stats.title = stats?.reason || "";
  if (row.entry.browsed) {
    row.stats.textContent = ''; delete row.element.dataset.additions; delete row.element.dataset.deletions;
  } else if (!stats || stats.reason) {
    row.stats.textContent = '—'; delete row.element.dataset.additions; delete row.element.dataset.deletions;
  } else {
    row.stats.replaceChildren(node('span', 'additions', '+' + stats.additions), node('span', 'deletions', '−' + stats.deletions));
    row.element.dataset.additions = stats.additions; row.element.dataset.deletions = stats.deletions;
  }
  // The navigator shows the same counts beside the file (AC-99).
  const counts = tree.querySelector(`[data-id="${row.entry.id}"] .counts`);
  const c = countsText(row.entry.id);
  if (counts) counts.replaceChildren(...(c ? [node('span', 'additions', '+' + c[0]), node('span', 'deletions', '−' + c[1])] : []));
}
function showCard(row, body, stats) {
  if (editing.held(row)) return;
  const position = anchor(); release(row);
  const card = node('div', 'large-diff');
  card.append(node('p', '', stats.reason || `${stats.additions + stats.deletions} changed lines. Load this diff to review it.`));
  const load = node('button', 'load-diff', 'Load Diff');
  load.addEventListener('click', () => {
    manual.add(row.entry.id); row.renderedRevision = undefined; clicked = row.entry.id;
    ensure(row); pump();
  });
  card.append(load); row.host.replaceChildren(card); row.host.style.height = '130px';
  row.renderedRevision = body.revision; row.element.dataset.loadState = 'deferred';
  showCounts(row, stats); loading(row, false); restoreAnchor(position); trackScroll();
}
function updateViewport() {
  if (view !== 'diffs') return; // Follow hides the diffs: nothing is near, nothing loads
  pursueRestore();
  const top = diffs.scrollTop - 750, bottom = diffs.scrollTop + diffs.clientHeight + 750;
  for (const row of rows.values()) {
    const start = row.element.offsetTop;
    row.nearby = start + row.element.offsetHeight >= top && start <= bottom;
    if (row.nearby) ensure(row); else release(row);
  }
  pump();
}
function language(file) {
  const extension = '.' + file.split('.').pop().toLowerCase();
  const base = file.split('/').pop();
  return monaco.languages.getLanguages().find(l => l.filenames?.includes(base) || l.extensions?.includes(extension))?.id || 'plaintext';
}
function options(row) {
  const readonly = !row || !editing.enabled(row);
  // A browsed (unchanged) file is plain editable text: the whole file, one column (AC-99).
  const plain = !!row?.entry.browsed;
  return { readOnly: readonly, domReadOnly: readonly, originalEditable: false, renderSideBySide: layout.value === 'split' && !plain,
    useInlineViewWhenSpaceIsLimited: false, renderSideBySideInlineBreakpoint: 0,
    renderOverviewRuler: false, renderMarginRevertIcon: false, renderGutterMenu: false,
    diffAlgorithm: 'advanced', ignoreTrimWhitespace: false, maxComputationTime: 5000,
    hideUnchangedRegions: { enabled: !plain, contextLineCount: 3, minimumLineCount: 8, revealLineCount: 20 },
    minimap: { enabled: false }, scrollBeyondLastLine: false, lineNumbersMinChars: 3,
    automaticLayout: false, links: false, hover: { enabled: false }, contextmenu: false,
    fontFamily: settings.fontFamily, fontSize: settings.fontSize || 14, fontLigatures: settings.fontLigatures || false,
    wordWrap: settings.wordWrap || 'off', scrollbar: { alwaysConsumeMouseWheel: false },
  };
}
function resize(row) {
  if (!row.editor) return;
  const savedAnchor = row.readingAnchor || anchor();
  const height = Math.max(70, Math.min(6000, Math.max(row.editor.getOriginalEditor().getContentHeight(), row.editor.getModifiedEditor().getContentHeight())));
  if (Math.abs(parseFloat(row.host.style.height) - height) > 1) { row.host.style.height = height + 'px'; trackScroll(); }
  row.editor.layout({ width: row.host.clientWidth, height });
  restoreAnchor(savedAnchor);
  pursueRestore();
  drawNow(row);
}
function showProblem(row, revision, problem) {
  if (editing.held(row)) return;
  const position = anchor(); release(row);
  row.original?.dispose(); row.modified?.dispose(); row.original = undefined; row.modified = undefined;
  row.host.style.height = '80px'; row.host.replaceChildren(node('p', 'file-problem', problem));
  showCounts(row); row.renderedRevision = revision; row.element.dataset.loadState = 'unsupported';
  loading(row, false); restoreAnchor(position); trackScroll();
}
// A file renamed without edits: one plain line, not the whole file.
function showRenamedOnly(row, body) {
  if (editing.held(row)) return;
  const position = anchor();
  release(row);
  row.original?.dispose(); row.modified?.dispose(); row.original = undefined; row.modified = undefined;

  row.host.style.height = '64px';
  row.host.replaceChildren(node('p', 'file-note', RENAMED_ONLY));
  showCounts(row, row.classification);

  row.renderedRevision = body.revision;
  row.element.dataset.revision = body.revision; row.element.dataset.loadState = 'rendered'; row.element.dataset.hunks = '0';
  loading(row, false); restoreAnchor(position); trackScroll();
}
// A text file not in UTF-8 shows in the encoding it was read in, read only, with a small note.
function showEncoding(row, body) {
  let note = row.header.querySelector('.file-encoding');
  if (!body.encoding) { note?.remove(); return; }
  if (!note) { note = node('span', 'file-encoding'); row.header.insertBefore(note, row.stats); }
  note.textContent = body.encoding;
  note.title = `Not UTF-8: shown as ${body.encoding}, read only here. Open it in the native view to edit it.`;
}
function applyBody(body) {
  const row = rows.get(body.id);
  if (!row || body.revision !== row.entry.revision || editing.held(row)) return;
  loading(row, false);
  if (!row.nearby || closedFiles.has(row.entry.id)) return;
  if (body.problem) {
    showProblem(row, body.revision, body.problem); return;
  }
  if (renamedOnly(row.entry, body)) {
    showRenamedOnly(row, body); return;
  }
  row.progress.hidden = false; row.progress.textContent = row.editor ? 'Updating…' : 'Loading diff…';
  row.element.setAttribute('aria-busy', 'true');
  const display = displayBaseline(row, body);
  const unchanged = row.editor && row.baseText === body.original && row.original.getValue() === display && row.modified.getValue() === body.modified;
  if (!unchanged && view === 'diffs') { const position = anchor(); if (position?.id === row.entry.id && position.line) {
    row.readingAnchor = position;
    row.readingDecoration = row.modified.deltaDecorations(row.readingDecoration ? [row.readingDecoration] : [], [{ range: { startLineNumber: position.line, startColumn: 1, endLineNumber: position.line, endColumn: 1 }, options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } }])[0];
  } }
  row.body = body; row.baseText = body.original; row.baselineAdjusted = display !== body.original;
  showCounts(row, row.classification);
  showEncoding(row, body);
  if (!row.editor) {
    row.host.replaceChildren();
    const lang = language(row.entry.path);
    const modelUri = side => monaco.Uri.from({ scheme: 'branchdiff-review', path: `/${row.entry.id}/${row.entry.path}`, query: side });
    row.original = monaco.editor.createModel(display, lang, modelUri('base'));
    row.modified = monaco.editor.createModel(body.modified, lang, modelUri('working'));
    row.modified.setEOL(body.modified.includes('\r\n') ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    row.original.updateOptions({ tabSize: Number(settings.tabSize) || 4 }); row.modified.updateOptions({ tabSize: Number(settings.tabSize) || 4 });
    row.diffed = false; row.baselinePending = false; row.editor = monaco.editor.createDiffEditor(row.host, options(row));
    row.editor.setModel({ original: row.original, modified: row.modified });
    row.listeners = [row.editor.getOriginalEditor().onDidContentSizeChange(() => resize(row)),
      row.editor.getModifiedEditor().onDidContentSizeChange(() => resize(row)),
      row.editor.onDidUpdateDiff(() => {
        row.diffed = true; row.baselinePending = false;
        if (row.renderedRevision === row.entry.revision) loading(row, false);
        resize(row); renderHunks(row); clearReadingAnchor(row);
      }),
      row.editor.getModifiedEditor().onDidLayoutChange(() => placeHunks(row))];
    editing.attach(row, monaco);
  } else {
    row.viewState = row.editor.saveViewState();
    replaceText(row.original, display);
    if (!editing.apply(row, body)) return;
  }
  if (row.viewState) row.editor.restoreViewState(row.viewState);
  editing.update(row);
  row.renderedRevision = body.revision; row.element.dataset.revision = body.revision; row.element.dataset.loadState = 'rendered';
  resize(row);
  if (unchanged) loading(row, false);
  if (row.pendingLine && followState === 'following') { const line = row.pendingLine; row.pendingLine = undefined; requestAnimationFrame(() => revealLine(row, line)); }
}
// ------------------------------------------------------------------ Overseer hunk actions
// Accept marks a hunk reviewed (keyed by its content, so a changed hunk is unreviewed again);
// Reject replaces the hunk with the comparison base through the same native edit path as
// typing in the review (a VS Code WorkspaceEdit; ⌘Z and ⇧⌘Z in the Diffs editor, AC-42) and saves.
let reviewedHunks = new Set();
function hunkTexts(row, change) {
  const { orig, mod } = changeLines(row.original.getLinesContent(), row.modified.getLinesContent(), change);
  return { orig, mod, key: hunkKey(row.entry.path, orig, mod) };
}
// ------------------------------------------------------------------ Hide accepted
function rememberKeys(id, revision, keys, source) {
  const known = fileKeys.get(id);
  if (known?.revision === revision && known.source === 'editor' && source !== 'editor') return;
  if (known?.revision === revision && JSON.stringify(known.keys) === JSON.stringify(keys)) { if (source === 'editor') known.source = 'editor'; return; }
  fileKeys.delete(id); fileKeys.set(id, { revision, keys, source });
  while (fileKeys.size > 2000) fileKeys.delete(fileKeys.keys().next().value);
  persist();
}
/** The text the diff editor compares against: the task's start, with the accepted hunks in it while Hide accepted is on. */
function displayBaseline(row, body) {
  const c = row.classification;
  if (!hideAccepted || !c?.ranges || c.revision !== body.revision) return body.original;
  const keys = keysFromRanges(row.entry.path, body.original, body.modified, c.ranges);
  if (!keys.some(key => reviewedHunks.has(key))) return body.original;
  return baselineFromRanges(body.original, body.modified, c.ranges, index => reviewedHunks.has(keys[index]));
}
function setBaseline(row, text, adjusted) {
  row.baselineAdjusted = adjusted;
  if (row.original.getValue() === text) return false;
  // Until the diff updates, its line changes describe the old baseline: nothing reads them meanwhile.
  replaceText(row.original, text); row.baselinePending = true;
  const editor = row.editor;
  setTimeout(() => { if (row.baselinePending && row.editor === editor) { row.baselinePending = false; renderHunks(row); } }, 2000);
  return true;
}
/** Back to the task's start (the diff then updates, and the accepted hunks are taken in again if Hide accepted is on). */
function resetBaseline(row) {
  if (!row.editor || !row.baselineAdjusted || row.baseText === undefined) return;
  if (!setBaseline(row, row.baseText, false)) renderHunks(row);
}
/** How many of a file's hunks since the task started are accepted (hidden ones too). */
function acceptedCount(row) {
  const known = fileKeys.get(row.entry.id);
  if (known?.revision === row.entry.revision) return known.keys.filter(key => reviewedHunks.has(key)).length;
  return (row.hunks || []).filter(h => reviewedHunks.has(h.key)).length;
}
function fileLeft(entry) { return entry.browsed ? undefined : leftInFile(fileKeys.get(entry.id), entry.revision, reviewedHunks); }
/** A file with every hunk accepted, while Hide accepted is on: it drops out of the list and the diffs. */
function fileDone(entry) {
  if (!hideAccepted || entry.browsed) return false;
  const known = fileKeys.get(entry.id);
  return !!known?.keys.length && fileLeft(entry) === 0;
}
function renderTotal() {
  if (!snapshot) return;
  checks.update(snapshot, rows);
  const changed = snapshot.entries.filter(e => !e.browsed);
  const checking = snapshot.checking ? '…' : '';
  if (hideAccepted) {
    let left = 0, pending = false;
    for (const entry of changed) { const n = fileLeft(entry); if (n === undefined) pending = true; else left += n; }
    total.textContent = leftText(left, pending) + checking;
    total.title = pending ? 'Changes not yet accepted (some files are still being read)' : 'Changes not yet accepted';
    total.dataset.left = String(left); total.dataset.pending = String(pending);
  } else {
    total.textContent = `${changed.length} ${changed.length === 1 ? 'file' : 'files'}${checking}`;
    total.title = snapshot.checking ? 'Still looking for changed files' : 'Changed files in this comparison';
    delete total.dataset.left; delete total.dataset.pending;
  }
  total.dataset.count = changed.length;
  const left = document.getElementById('hide-accepted-left');
  if (left) { left.hidden = !hideAccepted; left.textContent = hideAccepted ? total.textContent : ''; left.title = total.title; }
}
function renderHideToggle() {
  const button = document.getElementById('hide-accepted');
  document.body.dataset.hideAccepted = hideAccepted ? '1' : '';
  if (!button) return;
  button.setAttribute('aria-pressed', String(hideAccepted));
  button.title = hideAccepted ? 'Hide accepted is on: only the changes not yet accepted show, with Accept and Reject. Click to show every change since the task started.'
    : 'Hide accepted: show only the changes not yet accepted, with Accept and Reject. Accepting a change hides it. Nothing is staged or committed.';
}
/** Files with nothing left drop out (and come back when Hide accepted is off). */
let doneSignature = '';
function renderAcceptedFiles() {
  if (!snapshot) return;
  let changedVisible = false, shown = 0; const doneList = [];
  for (const row of rows.values()) {
    const done = fileDone(row.entry);
    if (row.element.hidden !== done) {
      row.element.hidden = done;
      if (done) release(row);
    }
    if (done) doneList.push(row.entry.id); else shown++;
    if (!done && !row.entry.browsed) changedVisible = true;
  }
  let note = diffs.querySelector('.all-accepted');
  const allDone = hideAccepted && !changedVisible && snapshot.entries.some(e => !e.browsed) && !shown;
  if (allDone && !note) { note = node('p', 'all-accepted', 'Every change is accepted. Turn off Hide accepted to see them all again.'); note.setAttribute('role', 'status'); diffs.append(note); }
  else if (!allDone && note) note.remove();
  const signature = doneList.join(',');
  if (signature !== doneSignature) { doneSignature = signature; renderTree(); updateViewport(); }
  renderTotal();
}
// Hide accepted and the open Checks panel share a single background reader.
function census() {
  if (!snapshot || snapshot.cached) return;
  const entry = changedEntries().find(e => {
    if (e.pending || !e.revision || !rows.has(e.id) || censusTried.has(e.id + '@' + e.revision)) return false;
    if (hideAccepted && fileLeft(e) === undefined) return true;
    return checks.open && e.status !== 'D' && rows.get(e.id).classification?.revision !== e.revision;
  });
  if (!entry) return;
  censusTried.add(entry.id + '@' + entry.revision);
  const job = { id: ++requestId, row: rows.get(entry.id), revision: entry.revision, review: reviewKey(snapshot), census: true, state: 'census' };
  requests.set(job.id, job);
  vscode.postMessage({ type: 'body', id: entry.id, version: snapshot.version, revision: entry.revision, request: job.id });
}
async function censusBody(job, body) {
  requests.delete(job.id);
  if (body.problem) { rememberKeys(job.row.entry.id, job.revision, [], 'problem'); renderAcceptedFiles(); pump(); return; }
  if (classifying) { censusTried.delete(job.row.entry.id + '@' + job.revision); pump(); return; }
  classifying = true;
  try {
    const stats = await statistics.compute(body.original, body.modified, job.row.entry.path);
    if (stopped) return;
    if (stats?.ranges) {
      rememberKeys(job.row.entry.id, job.revision, keysFromRanges(job.row.entry.path, body.original, body.modified, stats.ranges), 'worker');
      if (job.row.entry.revision === job.revision && !job.row.renderedRevision) { job.row.classification = { ...stats, revision: job.revision }; showCounts(job.row, job.row.classification); }
    }
  } finally { classifying = false; }
  renderAcceptedFiles(); pump();
}
function setHideAccepted(value, tell = true) {
  value = !!value;
  if (tell) { hideClickedAt = Date.now(); vscode.postMessage({ type: 'hideAccepted', value }); }
  if (value === hideAccepted) { renderHideToggle(); return; }
  const position = anchor();
  hideAccepted = value; renderHideToggle();
  for (const row of rows.values()) if (row.editor) { if (!value && row.baselineAdjusted) resetBaseline(row); else renderHunks(row); }
  renderAcceptedFiles(); restoreAnchor(position); updateViewport();
}
document.getElementById('hide-accepted')?.addEventListener('click', () => setHideAccepted(!hideAccepted));
renderHideToggle();
function renderHunks(row) {
  const editor = row.editor?.getModifiedEditor();
  if (!editor || row.baselinePending) return;
  const changes = row.editor.getLineChanges() || [];
  const o = row.original.getLinesContent(), m = row.modified.getLinesContent();
  const keyed = changes.map(change => { const { orig, mod } = changeLines(o, m, change); return hunkKey(row.entry.path, orig, mod); });
  // Against the task's start, these are the file's hunks (the editor's own diff wins over the worker's).
  if (!row.baselineAdjusted && row.renderedRevision === row.entry.revision) rememberKeys(row.entry.id, row.entry.revision, keyed, 'editor');
  if (hideAccepted && keyed.some(key => reviewedHunks.has(key))) {
    // Take the accepted hunks into the baseline; the diff updates and this runs again without them.
    const text = acceptedBaseline(o, m, changes, (change, index) => reviewedHunks.has(keyed[index])).join(row.original.getEOL());
    if (setBaseline(row, text, true)) { renderAcceptedFiles(); return; }
  }
  if (!hideAccepted && row.baselineAdjusted) { if (setBaseline(row, row.baseText, false)) return; }
  for (const h of row.hunks || []) if (h.widget) editor.removeOverlayWidget(h.widget);
  row.hunks = [];
  if (!hideAccepted) {
    // The plain view: every change since the task started, read only, no strips and no buttons.
    editor.changeViewZones(zones => { for (const id of row.hunkZones || []) zones.removeZone(id); row.hunkZones = []; });
    row.hunks = changes.map((change, index) => ({ change, key: keyed[index] }));
    row.hunkDecorations?.set([]);
    row.element.dataset.hunks = String(changes.length);
    row.element.dataset.reviewed = String(acceptedCount(row));
    fileActions(row, editing.enabled(row));
    renderAcceptedFiles();
    return;
  }
  // Overseer (AC-76): a thin strip above each hunk holds its actions, so they never cover code.
  const tops = [];
  editor.changeViewZones(zones => {
    for (const id of row.hunkZones || []) zones.removeZone(id);
    row.hunkZones = changes.map((change, index) => zones.addZone({ afterLineNumber: change.modifiedEndLineNumber ? change.modifiedStartLineNumber - 1 : change.modifiedStartLineNumber,
      heightInPx: 22, domNode: node('div', 'hunk-strip'), onDomNodeTop: top => { tops[index] = top; const h = row.hunks?.[index]; if (h) { h.zoneTop = top; h.dom.style.top = top + 'px'; } } }));
  });
  const reviewedRanges = [];
  const canEdit = editing.enabled(row);
  changes.forEach((change, index) => {
    const { orig, mod, key } = hunkTexts(row, change);
    const reviewed = reviewedHunks.has(key);
    const dom = node('div', 'hunk-actions' + (reviewed ? ' reviewed' : ''));
    dom.dataset.key = key; dom.dataset.hunk = String(index + 1);
    const where = change.modifiedEndLineNumber ? `lines ${change.modifiedStartLineNumber}–${change.modifiedEndLineNumber}` : `deletion after line ${change.modifiedStartLineNumber}`;
    dom.setAttribute('role', 'group'); dom.setAttribute('aria-label', `Hunk ${index + 1} of ${row.entry.path}, ${where}`);
    const glyph = name => { const g = node('span', 'codicon codicon-' + name); g.setAttribute('aria-hidden', 'true'); return g; };
    // Overseer (AC-263): the agent's change is Accepted or Rejected, never Keep or Undo. An accepted
    // change reads Accepted (pressed); clicking it again takes the accept back.
    const accept = node('button', 'hunk-accept'); accept.append(glyph('check'), node('span', 'hunk-word', reviewed ? 'Accepted' : 'Accept'));
    accept.setAttribute('aria-pressed', String(reviewed));
    accept.title = reviewed ? "Accepted. Click to take the accept back (the change stays in the file either way)" : "Accept: the agent's change stays and is marked accepted (nothing is committed or staged)";
    accept.setAttribute('aria-label', reviewed ? `Hunk ${index + 1} accepted; click to take the accept back` : `Accept hunk ${index + 1}`);
    // AC-42: a step of the Diffs editor's undo history (⌘Z takes it back, ⇧⌘Z does it again).
    accept.addEventListener('click', () => editing.accept(row, [{ type: 'hunkReview', reviewed: !reviewed, key, path: row.entry.path, version: snapshot?.version,
      modifiedStart: change.modifiedStartLineNumber, modifiedEnd: change.modifiedEndLineNumber, modified: mod, anchor: row.modified.getLineContent(Math.max(1, Math.min(change.modifiedStartLineNumber || 1, row.modified.getLineCount()))) }]));
    const reject = node('button', 'hunk-reject'); reject.append(glyph('discard'), node('span', 'hunk-word', 'Reject'));
    reject.disabled = !canEdit;
    reject.title = canEdit ? "Reject: take the agent's change out and put back what was there before (⌘Z brings it back)" : 'Reject is unavailable: this file cannot be edited in the review (see Open in Native Diff)';
    reject.setAttribute('aria-label', `Reject hunk ${index + 1}`);
    reject.addEventListener('click', () => rejectHunk(row, change, key));
    dom.append(accept, reject);
    if (identity.runId && snapshot?.overseer?.harness !== 'generic') {
      const comment = node('button', 'hunk-comment');
      comment.append(glyph('comment'), node('span', 'hunk-word', 'Comment'));
      comment.title = 'Quote this change in a draft for the agent. Review it in Chat before sending.';
      comment.setAttribute('aria-label', `Comment on ${where} of ${row.entry.path} in Chat`);
      const runId = identity.runId;
      comment.addEventListener('click', () => commentOnHunk(runId, row, change, key));
      dom.append(comment);
    }
    const widget = { getId: () => `overseer.hunk.${row.entry.id}.${index}`, getDomNode: () => dom, getPosition: () => null };
    editor.addOverlayWidget(widget);
    row.hunks.push({ widget, dom, change, key, zoneTop: tops[index] });
    if (reviewed && change.modifiedEndLineNumber) reviewedRanges.push({ range: { startLineNumber: change.modifiedStartLineNumber, startColumn: 1, endLineNumber: change.modifiedEndLineNumber, endColumn: 1 }, options: { isWholeLine: true, className: 'hunk-reviewed-line' } });
  });
  if (!row.hunkDecorations) row.hunkDecorations = editor.createDecorationsCollection();
  row.hunkDecorations.set(reviewedRanges);
  row.element.dataset.hunks = String(changes.length);
  row.element.dataset.reviewed = String(acceptedCount(row));
  fileActions(row, canEdit);
  placeHunks(row);
  renderAcceptedFiles();
}
function commentOnHunk(runId, row, change, key) {
  if (chatOut) return message('Send Chat back from its separate window before commenting.');
  const current = row.editor && hunkTexts(row, change);
  if (identity.runId !== runId || current?.key !== key) {
    return message('This change has moved. Review the updated diff before commenting.');
  }
  const quote = reviewQuote(row.entry, change, current.orig, current.mod);
  document.getElementById('agent-chat').click();
  if (view === 'chat') ensureAgentChat().comment(runId, quote);
}
// Overseer (AC-263): Accept file and Reject file act on every change of the file at once.
function fileActions(row, canEdit) {
  const hunks = row.hunks || [], all = hunks.length > 0 && hunks.every(h => reviewedHunks.has(h.key));
  const { acceptFile, rejectFile } = row, name = row.entry.path;
  row.reviewFile.hidden = !hunks.length || hideAccepted;
  row.reviewFile.setAttribute('aria-label', 'Review changes to ' + name);
  acceptFile.hidden = rejectFile.hidden = !hunks.length || !hideAccepted;
  acceptFile.querySelector('.file-word').textContent = all ? 'Accepted' : 'Accept file';
  acceptFile.setAttribute('aria-pressed', String(all));
  acceptFile.title = all ? `All of the agent's changes to ${name} are accepted. Click to take the accepts back (the changes stay either way)` : `Accept file: every change the agent made to ${name} stays and is marked accepted (nothing is committed or staged)`;
  acceptFile.setAttribute('aria-label', all ? `${name} accepted; click to take the accepts back` : `Accept every change to ${name}`);
  // A new or deleted file has nothing to put back line by line; Reject file needs an editable file with lines on both sides.
  const whole = canEdit && !['A', 'D', '?'].includes(String(row.entry.status || '').charAt(0));
  rejectFile.querySelector('.file-word').textContent = 'Reject file';
  rejectFile.disabled = !whole;
  rejectFile.title = whole ? `Reject file: take out every change the agent made to ${name} and put back what was there before` : 'Reject file is unavailable here: a new or deleted file, or one the review cannot edit (use Open in Native Diff)';
  rejectFile.setAttribute('aria-label', `Reject every change to ${name}`);
}
function acceptWholeFile(row) {
  const hunks = row.hunks || []; if (!hunks.length) return;
  const all = hunks.every(h => reviewedHunks.has(h.key)), messages = [];
  for (const h of hunks) {
    if (reviewedHunks.has(h.key) !== all) continue;
    const { mod } = hunkTexts(row, h.change);
    messages.push({ type: 'hunkReview', reviewed: !all, key: h.key, path: row.entry.path, version: snapshot?.version,
      modifiedStart: h.change.modifiedStartLineNumber, modifiedEnd: h.change.modifiedEndLineNumber, modified: mod,
      anchor: row.modified.getLineContent(Math.max(1, Math.min(h.change.modifiedStartLineNumber || 1, row.modified.getLineCount()))) });
  }
  editing.accept(row, messages);
}
function rejectWholeFile(row) {
  if (row.rejectFile.disabled || !row.hunks?.length) return;
  if (!editing.enabled(row) || editing.held(row)) { message('This file cannot be rejected in the review right now. Use Open in Native Diff.'); return; }
  editing.reject(row, row.original.getValue(), row.hunks[0].key);
  stickyMessage(`Rejected: the agent's changes to ${row.entry.path} were taken out.`);
}
function placeHunks(row) {
  const editor = row.editor?.getModifiedEditor();
  if (!editor) return;
  const compact = editor.getLayoutInfo().width < 265;
  for (const h of row.hunks || []) {
    if (!h.dom) continue;
    h.dom.classList.toggle('compact', compact);
    if (h.zoneTop !== undefined) { h.dom.style.top = h.zoneTop + 'px'; continue; }
    const line = Math.max(1, Math.min(row.modified.getLineCount(), h.change.modifiedEndLineNumber ? h.change.modifiedStartLineNumber : h.change.modifiedStartLineNumber + 1));
    h.dom.style.top = Math.max(0, editor.getTopForLineNumber(line) - editor.getScrollTop()) + 'px';
  }
}
function rejectHunk(row, change, key) {
  if (!editing.enabled(row) || editing.held(row)) { message('This hunk cannot be rejected in the review right now. Use Open in Native Diff.'); return; }
  const o = row.original.getLinesContent(), m = row.modified.getLinesContent();
  // Deletion hunks re-insert the base lines after modifiedStart; others replace the modified lines.
  const a = change.modifiedEndLineNumber ? change.modifiedStartLineNumber - 1 : change.modifiedStartLineNumber;
  const b = change.modifiedEndLineNumber ? change.modifiedEndLineNumber : change.modifiedStartLineNumber;
  const seg = change.originalEndLineNumber ? o.slice(change.originalStartLineNumber - 1, change.originalEndLineNumber) : [];
  const next = [...m.slice(0, a), ...seg, ...m.slice(b)].join(row.modified.getEOL());
  editing.reject(row, next, key);
  stickyMessage(`Rejected: the agent's change at ${change.modifiedEndLineNumber ? `lines ${change.modifiedStartLineNumber}–${change.modifiedEndLineNumber}` : `line ${change.modifiedStartLineNumber}`} of ${row.entry.path} was taken out.`);
}
// Theme variables arrive as hex or rgb()/rgba(); Monaco themes take hex. Without this an rgba value
// was dropped and Monaco's own olive inserted-text color showed through (Overseer, AC-101).
function hexColor(value) {
  if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) return value;
  const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+%?))?\s*\)$/i.exec(value);
  if (!m) return undefined;
  const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  const hex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return '#' + hex(+m[1]) + hex(+m[2]) + hex(+m[3]) + (alpha < 1 ? hex(alpha * 255) : '');
}
function theme() {
  if (!monaco) return;
  const high = document.body.classList.contains('vscode-high-contrast') || document.body.classList.contains('vscode-high-contrast-light');
  const light = document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');
  const css = getComputedStyle(document.body); const colors = {};
  for (const key of ['editor.background', 'editor.foreground', 'editorLineNumber.foreground', 'editor.selectionBackground',
    'diffEditor.insertedTextBackground', 'diffEditor.removedTextBackground', 'diffEditor.insertedLineBackground', 'diffEditor.removedLineBackground']) {
    const value = hexColor(css.getPropertyValue('--vscode-' + key.replaceAll('.', '-')).trim());
    if (value) colors[key] = value;
  }
  monaco.editor.defineTheme('branch-diff', { base: high ? (light ? 'hc-light' : 'hc-black') : (light ? 'vs' : 'vs-dark'), inherit: true, rules: [], colors });
  monaco.editor.setTheme('branch-diff');
}
function updateSettings(value) {
  const thresholdChanged = settings.largeDiffThreshold !== value?.largeDiffThreshold || settings.enableEditing !== value?.enableEditing;
  settings = value || {}; theme();
  if (thresholdChanged) for (const row of rows.values()) { if (row.classification && !manual.has(row.entry.id)) row.renderedRevision = undefined; }

  for (const row of rows.values()) if (row.editor) { row.editor.updateOptions(options(row)); editing.update(row); resize(row); }
  followEditor?.updateOptions(followOptions());
}
// Keep shell assets independent: even delayed Monaco startup cannot block the file list.
async function loadMonaco() {
  if (!monacoLoading) monacoLoading = (async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (stopped) return;
    document.body.dataset.monacoState = 'loading';
    const css = node('link'); css.rel = 'stylesheet'; css.href = document.body.dataset.monacoCss;
    const styled = new Promise((resolve, reject) => { css.onload = resolve; css.onerror = () => reject(new Error('Local editor stylesheet failed to load')); });
    document.head.append(css);
    const module = await import(document.body.dataset.monaco);
    await styled;
    if (stopped) return;
    monaco = module.monaco; disposeMonaco = module.initialize(message); theme();
    document.body.dataset.monacoState = 'ready';
    document.body.dataset.monacoReady = String(performance.now());
  })();
  return monacoLoading;
}
function applySnapshot(next) {
  if (next.version < Math.max(snapshot?.version || 0, nextSnapshot?.version || 0)) return;
  // Coalesce snapshots while yielding to paint. Never interleave two DOM reconciliations.
  nextSnapshot = next;
  if (!rendering) reconcile().catch(error => { console.error(error); message('The file list could not be drawn. Refresh to try again.'); });
}
async function reconcile() {
  rendering = true;
  try {
    while (nextSnapshot && !stopped) {
      const next = nextSnapshot; nextSnapshot = undefined;
      const previousAnchor = anchor();
      if (snapshot && reviewKey(snapshot) !== reviewKey(next)) {
        manual.clear(); queued.clear();
        for (const row of rows.values()) { release(row); row.renderedRevision = undefined; row.classification = undefined; }
      }
      const oldStructure = snapshot?.entries.map(e => [e.id, e.path, e.status, e.unsaved, e.conflicted, !!e.browsed]);
      snapshot = next;
      Object.assign(identity, { repository: next.repository, mode: next.mode, target: next.target, runId: next.overseer?.runId || identity.runId });
      updateSettings(next.settings);
      comparisonMessage(next.error || next.warning || '');
      const description = next.description;
      if (!next.overseer) document.getElementById('comparison').textContent = description ? `${description.headName || 'HEAD'} → ${description.base}` : 'Branch Diff';
      if (!next.overseer) document.getElementById('comparison').title = description ? `Merge-base ${description.mergeBase} → ${next.mode === 'workingTree' ? 'working tree + unsaved edits' : description.headSha}` : '';
      const changedCount = next.entries.filter(e => !e.browsed).length;
      renderTotal();
      document.body.dataset.checking = String(!!next.checking);
      document.body.dataset.cached = String(!!next.cached);
      document.getElementById('loading-stage').textContent = next.cached ? 'Checking for changes…' : next.checking ? 'Checking files…' : '';
      const ids = new Set(next.entries.map(e => e.id));
      for (const [id, row] of rows) if (!ids.has(id)) { release(row); row.element.remove(); rows.delete(id); }
      diffs.querySelector('.empty')?.remove();
      // Metadata-only validation updates reuse the existing navigator DOM.
      if (JSON.stringify(oldStructure) !== JSON.stringify(next.entries.map(e => [e.id, e.path, e.status, e.unsaved, e.conflicted, !!e.browsed]))) {
        // Files may have come or gone: list the folders shown again (the answers re-render the tree).
        if (oldStructure) for (const [dirPath, listing] of dirCache) requestDirectory(dirPath, listing);
        renderTree();
      }
      let previous = null, batchStart = performance.now();
      for (let index = 0; index < next.entries.length; index++) {
        const entry = next.entries[index];
        let row = rows.get(entry.id);
        if (!row) { row = makeRow(entry); rows.set(entry.id, row); }
        const wasBrowsed = !!row.entry.browsed;
        row.entry = entry;
        row.element.classList.toggle('browsed', !!entry.browsed); row.close.hidden = !entry.browsed;
        if (row.editor && wasBrowsed !== !!entry.browsed) row.editor.updateOptions(options(row));
        if (row.editor) editing.update(row);
        if (row.title.textContent !== fileTitle(entry)) row.title.textContent = fileTitle(entry);
        if (row.status.textContent !== entry.status) { row.status.textContent = entry.status; row.status.className = 'status status-' + entry.status; }
        const unsaved = entry.unsaved ? 'Unsaved' : '';
        if (row.unsaved.textContent !== unsaved) row.unsaved.textContent = unsaved;
        const disabled = !!entry.pending || !!next.cached;
        if (row.open.disabled !== disabled) row.open.disabled = disabled;
        row.title.setAttribute('aria-disabled', String(disabled));
        row.title.title = disabled ? `Checking ${entry.path}…` : `Open ${entry.path}`;
        if (disabled) row.title.removeAttribute('href'); else row.title.setAttribute('href', '#');
        if (row.element.parentElement !== diffs || row.element.previousElementSibling !== previous) diffs.insertBefore(row.element, previous ? previous.nextSibling : diffs.firstChild);
        previous = row.element;
        fold(row);
        if (index < next.entries.length - 1 && performance.now() - batchStart >= 8) {
          document.body.dataset.hierarchyReady ||= String(performance.now());
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (stopped) return;
          batchStart = performance.now();
        }
      }
      if (!changedCount && !next.entries.length) diffs.append(node('p', 'empty', next.error ? 'Comparison unavailable: ' + next.error : next.checking ? 'Checking files…' : noChangesText(!!identity.runId)));
      if (restoring) {
        diffs.scrollTop = saved.scrollTop || 0; restoreAnchor(saved.anchor); pursueRestore(); restoring = false;
      } else { restoreAnchor(previousAnchor); pursueRestore(); }
      if (pendingJump && rows.has(pendingJump)) { const id = pendingJump; pendingJump = undefined; jump(id); }
      if (pendingBrowse) { const opened = next.entries.find(e => e.path === pendingBrowse && !e.pending); if (opened) { pendingBrowse = undefined; jump(opened.id); } }
      if (pendingReveal) applyReveal(pendingReveal);
      document.body.dataset.version = next.version;
      document.body.dataset.hierarchyReady ||= String(performance.now());
      if (!next.cached && !next.checking && !next.error) {
        const cached = { description: next.description, entries: next.entries.filter(e => !e.browsed).map(e => ({ id: e.id, path: e.path, status: e.status, unsaved: e.unsaved })) };
        hierarchy = cached.entries.length <= 10000 && JSON.stringify(cached).length <= 2 * 1024 * 1024 ? cached : undefined;
      }
      renderAcceptedFiles();
      updateViewport(); trackScroll();
    }
  } finally { rendering = false; }
}

// ---- Overseer: comparison label, Follow state and reveal of agent edits.
// One icon (AC-74): following, paused by your navigation (click resumes), or manual.
const followButton = document.getElementById('follow');
const followStatus = document.getElementById('follow-state');
let followState = 'off', followNote = '', pendingReveal;
function renderFollow() {
  const on = followState === 'following', paused = followState === 'paused';
  followButton.setAttribute('aria-pressed', String(on));
  followButton.dataset.state = followState;
  const name = on ? 'Following the agent' : paused ? 'Resume Follow' : 'Follow the agent';
  followButton.setAttribute('aria-label', name);
  followButton.title = on ? `Following the agent's edits${followNote ? ' — ' + followNote : ''}\nClick to stay where you are` : paused ? 'Follow paused by your navigation\nClick to resume' : "Manual: your file and scroll stay put\nClick to follow the agent's edits";
  followButton.firstElementChild.className = 'codicon codicon-' + (on ? 'eye' : paused ? 'debug-pause' : 'eye-closed');
}
function renderAgentAccount(label, menu) {
  const row = document.getElementById('agent-account');
  if (!row) return;
  // The account the task runs on now, its group as a prefix once there is more than Personal
  // (after a switch the header still named the old account). Where it started is in
  // the tooltip after a switch.
  const text = menu && menu.nowLabel ? menu.nowLabel : menu && menu.startedLabel ? menu.startedLabel : typeof label === 'string' ? label : '';
  const tip = (menu && menu.startedLabel && menu.nowLabel && menu.nowLabel !== menu.startedLabel ? `Runs on ${menu.nowLabel} now\nStarted on ${menu.startedLabel}` : text) + (menu && menu.nowTip && text ? `\n${menu.nowTip}` : '');
  if (row.textContent !== text) row.textContent = text;
  if (row.title !== tip) row.title = tip;
  if (row.hidden !== !text) row.hidden = !text;
  const line = document.getElementById('agent-account-line');
  if (line && line.hidden !== !text) line.hidden = !text;
  const groups = document.getElementById('agent-groups');
  if (groups) { groups.hidden = !menu; agentMenu = menu || null; }
  // The permission mode it runs in (AC-328), before the account.
  const modeEl = document.getElementById('agent-mode');
  const modeText = menu && menu.mode ? menu.mode : '';
  if (modeEl) { if (modeEl.textContent !== modeText) modeEl.textContent = modeText; modeEl.hidden = !modeText; modeEl.title = modeText ? `Permission mode: ${modeText}, the same on every harness` : ''; }
}
let agentMenu = null;
// The agent's account picker: the accounts this agent may use, in the accounts tree
// (account-tree.js). The daemon keeps the ticks; this only asks.
function closeAgentMenu() { window.OverseerAccountTree?.close(); }
function openAgentMenu() {
  const m = agentMenu; if (!m || !window.OverseerAccountTree) return;
  const button = document.getElementById('agent-groups');
  const style = document.body.dataset.accountsTree === 'full' ? 'full' : 'short';
  window.OverseerAccountTree.taskMenu(button, m, a => vscode.postMessage({ type: 'accountMenu', ...a }), { style, idPrefix: 'agent-menu', owner: 'agent-view', run: activityRun });
}
document.getElementById('agent-groups')?.addEventListener('click', e => { e.stopPropagation(); openAgentMenu(); });
function applyOverseer(o) {
  if (o?.runId && o.runId !== activityRun) {
    // A view picked before the first run arrived (a tile that just opened) is still the owner's choice;
    // only switching from one run to another forgets it.
    if (activityRun) { viewChosenAt = 0; hostViewSeen = false; }
    activityRun = o.runId; identity.runId = o.runId; document.body.dataset.runId = o.runId;
    activityEvents.clear(); activityTurns = []; activityThrough = 0; activity.reset(); auditPage = Infinity; document.getElementById('audit-retention').hidden = true; renderActivity();
  }
  if (!o) return;
  renderAgentAccount(o.account, o.accountMenu);
  // Its open picker follows what changed: a tick, a sign-in, the account it runs on.
  window.OverseerAccountTree?.taskMenuUpdate(o.accountMenu, { owner: 'agent-view', run: activityRun });
  if (Array.isArray(o.idleWrites)) {
    const next = new Set(o.idleWrites.filter(p => typeof p === 'string'));
    const changed = next.size !== idleWrites.size || [...next].some(p => !idleWrites.has(p));
    idleWrites = next; document.body.dataset.idleWrites = [...next].join('\n');
    if (changed) renderTree();
  }
  if (Array.isArray(o.reviewed)) {
    const next = new Set(o.reviewed);
    const changed = next.size !== reviewedHunks.size || [...next].some(k => !reviewedHunks.has(k));
    const removed = [...reviewedHunks].some(k => !next.has(k));
    reviewedHunks = next;
    if (changed) { for (const row of rows.values()) if (row.editor) { if (removed && row.baselineAdjusted) resetBaseline(row); else renderHunks(row); } renderAcceptedFiles(); }
  }
  // The workspace's Hide accepted, unless the owner just clicked it here (an older message must not undo it).
  if (typeof o.hideAccepted === 'boolean' && (o.hideAccepted === hideAccepted || Date.now() - hideClickedAt > 3000)) setHideAccepted(o.hideAccepted, false);
  const c = o.comparison || {};
  renderCompare(o, c);
  document.getElementById('base').title = [c.label, c.base ? 'Base: ' + c.base : 'Base unavailable', c.detail, c.provenance ? 'Provenance: ' + c.provenance : ''].filter(Boolean).join('\n') + '\nClick to choose another comparison.';
  document.getElementById('comparison').textContent = o.runTitle || 'Run';
  const scope = document.getElementById('scope');
  if (scope && o.scope && scope.value !== o.scope) scope.value = o.scope;
  document.body.dataset.scope = o.scope || 'all';
  document.getElementById('comparison').title = [o.runTitle, HARNESS_NAME[o.harness] || o.harness, o.workspacePath].filter(Boolean).join('\n');
  // The full path is in the tooltip and data-workspace; the note shows ~/…/last/two.
  const note = document.getElementById('workspace-note');
  const home = document.body.dataset.home || '';
  let short = o.workspacePath || '';
  if (home && short.startsWith(home + '/')) short = '~' + short.slice(home.length);
  const parts = short.split('/').filter(Boolean);
  if (parts.length > 3) short = (short.startsWith('~') ? '~/…/' : '…/') + parts.slice(-2).join('/');
  // Kept for assistive tech and tests; the visible header stays short (the path is in tooltips).
  note.textContent = o.workspacePath || '';
  note.hidden = true;
  document.getElementById('base').title += `\n${o.workspaceKind === 'current' ? 'Checkout' : 'Worktree'}: ${short}`;
  document.body.dataset.workspace = o.workspacePath || '';
  renderLand(o.land);
  // A switch made here wins over a message the host sent before it heard of it (older viewAt).
  if (o.view && o.view !== view && (Number(o.viewAt) || 0) >= viewChosenAt && !fileDirty()) setView(o.view);
  if (o.view) hostViewSeen = true;
  // Still following: the file and line the last reveal named stay (an update of the review, such as
  // its comparison choices, does not turn them back into the general note).
  const keep = followState === 'following' && o.follow === 'following' && followStatus.textContent.startsWith('Following: ');
  const nextFollow = o.follow || 'off';
  if (view === 'diffs' && followState === 'following' && nextFollow === 'off') {
    // Keep the visible code line through the next diff reflow. A raw scroll offset
    // drifts when Monaco expands or collapses unchanged regions above it.
    restoreGoal = anchor();
  } else if (followState !== 'following' && nextFollow === 'following') {
    stopRestore('follow');
  }
  followState = nextFollow;
  if (!keep) {
    followNote = o.followNote || '';
    followStatus.textContent = followState === 'paused' ? (/paused/.test(o.followNote || '') ? o.followNote : 'Follow paused by your navigation') : followState === 'following' ? (o.followNote || 'Following agent edits') : '';
  }
  renderFollow();
}
// Overseer (AC-263): the header names the comparison shown, and Since task start, Latest run and
// Entire worktree are one click each; More… lists the rest (earlier turns, the fork, a branch).
// In the owner's own checkout it says that the changes also hold any edits made in that folder.
const compareBar = document.getElementById('compare');
function renderCompare(o, c) {
  if (!compareBar) return;
  const choices = o.choices?.options || [];
  const note = (o.choices ? o.choices.folderEdits : o.workspaceKind === 'current') ? 'includes any edits made in this folder' : '';
  let quick = false;
  for (const b of compareBar.querySelectorAll('button.cmp')) {
    const choice = choices.find(x => x.mode === b.dataset.mode);
    const on = b.dataset.mode === c.mode;
    quick ||= on;
    const word = choice?.label || b.querySelector('.cmp-word').textContent;
    b.querySelector('.cmp-word').textContent = word;
    b.disabled = !!choice && !choice.available;
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on && note ? `${word} (${note})` : word);
    b.title = [on ? `Showing ${word}` : choice && !choice.available ? `${word} is unavailable` : `Show ${word}`, choice?.detail, on && note ? `This folder is your own checkout: the changes ${note}, not only the agent's.` : ''].filter(Boolean).join('\n');
  }
  const more = document.getElementById('base');
  document.getElementById('base-label').textContent = quick ? 'More…' : (c.label || 'Comparison');
  more.setAttribute('aria-pressed', String(!quick && !!c.label));
  more.setAttribute('aria-label', quick ? 'More comparisons' : `${c.label || 'Comparison'}${note ? ` (${note})` : ''}: choose another comparison`);
  document.getElementById('compare-note').textContent = note ? `(${note})` : '';
  compareBar.dataset.mode = c.mode || '';
  compareBar.dataset.label = c.label || '';
  compareBar.hidden = false;
}
compareBar?.addEventListener('click', event => {
  const b = event.target.closest('button.cmp');
  if (!b || b.disabled || b.getAttribute('aria-pressed') === 'true') return;
  vscode.postMessage({ type: 'chooseComparison', mode: b.dataset.mode });
});
// Overseer (AC-243): the chat's Merge buttons in the review's toolbar, for this agent.
const landBox = document.getElementById('land');
// Publish to GitHub (no remote) is in the chat only; the review keeps its toolbar short (AC-54, AC-76).
for (const [id, action] of [['land-merge', 'merge'], ['land-pr', 'openPullRequest'], ['land-cancel', 'cancelMerge'], ['land-cleanup', 'cleanup']]) {
  document.getElementById(id)?.addEventListener('click', () => vscode.postMessage({ type: 'land', action }));
}
function renderLand(l) {
  if (!landBox) return;
  // Narrow reviews show the buttons' icons only; their names stay in the tooltip and accessible name.
  const show = (id, on, text) => { const b = document.getElementById(id); b.hidden = !on; const w = b.querySelector('.land-word'); if (text) w.textContent = text; b.title = w.textContent; b.setAttribute('aria-label', w.textContent); };
  const state = !l || !l.worktree || l.active ? '' : l.conflicts ? 'conflicts' : l.merged ? 'merged' : l.canMerge ? 'ready' : l.text ? 'landed' : '';
  landBox.hidden = !state; landBox.dataset.state = state;
  if (!state) return;
  const words = document.getElementById('land-text');
  words.title = state === 'conflicts' ? `Merge stopped: conflicts in ${l.conflicts.join(', ')}` : l.text || '';
  words.textContent = state === 'conflicts' ? (l.conflicts.length ? `Merge stopped: conflicts in ${l.conflicts.join(', ')}` : 'Merge stopped: conflicts') : state === 'ready' ? (l.landing && l.landing.state === 'pr' ? l.text : '') : l.text;
  show('land-merge', state === 'conflicts' || state === 'ready', state === 'conflicts' ? 'Finish merge' : `Merge into ${l.target || 'main'}`);
  // Open PR only when the agent's workstream has files to land, as in the chat.
  show('land-pr', state === 'ready' && !!l.github && l.files > 0);
  show('land-cancel', state === 'conflicts');
  show('land-cleanup', state === 'merged' && !l.removed);
}
function userNavigated(reason) {
  if (followState !== 'following') return;
  followState = 'paused'; followStatus.textContent = 'Follow paused by your navigation'; renderFollow();
  vscode.postMessage({ type: 'followPause', reason });
}
// AC-233, AC-264: Follow or Diffs only, both this review. The switch changes the view at once and
// tells the host, which remembers it for the agent.
for (const seg of document.querySelectorAll('#view-mode .seg')) seg.addEventListener('click', () => {
  if (seg.dataset.view === view && hostViewSeen) {
    // The open Chat tab activated again (Enter, Space or a click) puts the keyboard in its composer.
    if (view === 'chat') agentChat?.focusComposer?.();
    return;
  }
  viewChosenAt = Math.max(Date.now(), viewChosenAt + 1);
  setView(seg.dataset.view);
  if (document.body.dataset.embedded === 'true') {
    // Grid can remove this frame before its queued host message is delivered.
    vscode.setState({ ...vscode.getState(), gridView: { mode: view, at: viewChosenAt } });
  }
  vscode.postMessage({ type: 'setView', view, at: viewChosenAt });
});
followButton.addEventListener('click', () => {
  if (followState === 'paused') vscode.postMessage({ type: 'followResume' });
  else vscode.postMessage({ type: 'follow', enabled: followState !== 'following' });
});
document.getElementById('base').addEventListener('click', () => vscode.postMessage({ type: 'pickComparison' }));
document.getElementById('scope').addEventListener('change', event => vscode.postMessage({ type: 'scope', scope: event.target.value }));
diffs.addEventListener('wheel', () => userNavigated('scroll'), { passive: true });
diffs.addEventListener('touchstart', () => userNavigated('scroll'), { passive: true });
diffs.addEventListener('mousedown', event => { if (!event.target.closest('button')) userNavigated('pointer'); });
// Clicking into a diff to pick a line never moves the page: Monaco focuses its hidden text box (at
// line 1 until the click places the cursor), and a plain focus() would scroll the list to the file's
// top before the click lands. Every focus inside the list keeps the scroll where it is.
{
  const nativeFocus = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (options) {
    return nativeFocus.call(this, diffs.contains(this) ? { ...(options || {}), preventScroll: true } : options);
  };
}
diffs.addEventListener('keydown', event => { if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) userNavigated('keyboard'); });
tree.addEventListener('click', () => { if (view === 'diffs') userNavigated('file selection'); }, true);
filter.addEventListener('input', () => userNavigated('filter'));
function revealLine(row, line) {
  if (!row.editor || !line) return false;
  const editor = row.editor.getModifiedEditor();
  const top = row.element.offsetTop + row.header.offsetHeight + editor.getTopForLineNumber(line);
  diffs.scrollTop = Math.max(0, top - diffs.clientHeight / 3);
  row.revealDecorations = editor.deltaDecorations(row.revealDecorations || [], [{ range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 }, options: { isWholeLine: true, className: 'follow-line' } }]);
  setTimeout(() => { if (row.editor) row.revealDecorations = row.editor.getModifiedEditor().deltaDecorations(row.revealDecorations || [], []); }, 2500);
  return true;
}
function applyReveal(value) {
  // Overseer: `user` reveals (a file edit clicked in the conversation) work without Follow and pause it.
  if (view !== 'diffs' || (followState !== 'following' && !value.user)) return;
  const id = value.id || snapshot?.entries.find(e => e.path === value.path)?.id;
  if (!id || !rows.has(id)) { pendingReveal = value; return; }
  pendingReveal = undefined;
  const row = rows.get(id);
  if (value.user) { userNavigated('conversation'); jump(id); document.body.dataset.revealed = value.path + ':' + (value.line || ''); if (!revealLine(row, value.line)) row.pendingLine = value.line; return; }
  jump(id);
  followStatus.textContent = 'Following: ' + value.path + (value.line ? ':' + value.line : '') + (value.attribution ? ' (' + value.attribution + ')' : '');
  followNote = followStatus.textContent; renderFollow();
  if (!revealLine(row, value.line)) row.pendingLine = value.line;
}
// ---- Overseer (AC-264): Follow, in the review. The middle shows the file the agent is in right now,
// live and read-only, its changes marked (added and changed lines with a bar, a changed line saying
// what it was, a marker where lines were removed), scrolled to the line the agent is at. A file
// picked in All files shows in the same place; Follow goes back to the agent when the agent moves to
// another file, or at once with "Follow the agent".
const followView = document.getElementById('follow-view');
const followEditorHost = document.getElementById('follow-editor');
const followProblem = document.getElementById('follow-problem');
const followAgainButton = document.getElementById('follow-again');
const followNotes = document.head.appendChild(document.createElement('style'));
followAgainButton.addEventListener('click', () => vscode.postMessage({ type: 'followAgain' }));
// Following's on/off switch in the Code view (AC-29): off keeps the file and the
// list where they are; the agent's changes stay marked either way. On goes to the agent again.
const followToggle = document.getElementById('follow-toggle');
function renderFollowToggle() {
  const on = !followPaused;
  followToggle.setAttribute('aria-checked', String(on));
  followToggle.dataset.on = on ? '1' : '';
  // The code view's eye is the switch itself: open while following, closed while not.
  followToggle.firstElementChild.className = 'codicon codicon-' + (on ? 'eye' : 'eye-closed');
  followToggle.setAttribute('aria-label', on ? 'Following the agent' : 'Follow the agent');
  followToggle.title = on ? 'Following the agent: the view goes where the agent is. Click to keep it where it is' : 'Not following: the view stays where it is. Click to follow the agent again';
  document.body.dataset.followOn = on ? '1' : '0';
}
followToggle.addEventListener('click', () => {
  if (followPaused) { followPaused = false; vscode.postMessage({ type: 'followAgain' }); }
  else { followPaused = true; vscode.postMessage({ type: 'followOff' }); }
  renderFollowToggle();
});
function renderViewSwitch() {
  document.body.dataset.view = view;
  if (view === 'chat') ensureAgentChat().activate();
  if (view === 'audit' && auditHistoryReady) renderActivity();
  for (const seg of document.querySelectorAll('#view-mode .seg')) {
    const on = seg.dataset.view === view;
    seg.classList.toggle('on', on); seg.setAttribute('aria-pressed', String(on));
  }
}
function setView(next) {
  if (!['audit', 'follow', 'diffs', 'chat'].includes(next)) return;
  if (fileOpen && next !== view) {
    closeFile('view:' + next);
    if (fileOpen) return;
  }
  if (view === 'diffs' && next !== view) { const position = anchor(); if (position) restoreGoal = position; persist(); flushState(); }
  if (view === 'chat' && next !== view) agentChat?.persist();
  if (view === 'audit' && next !== view) persistAudit();
  if (view === 'follow' && next !== view) persistFollowPresentation();
  const was = view; view = next; renderViewSwitch();
  if (was === view) return;
  renderTree();
  if (view === 'diffs') requestAnimationFrame(() => { for (const row of rows.values()) resize(row); updateViewport(); trackScroll(); });
  else followEditor?.layout();
}
// ---------------------------------------------------------------- A file opened from Diffs, in the Agent view: one file at a time, replacing what was open, edited and saved here,
// with Back / Close returning to the view it was opened from.
let fileEditor, fileModel, fileOpen, fileSeq = 0, saveSeq = 0, fileCloseArmed = false;
const fileView = document.getElementById('file-view'), fileEditorHost = document.getElementById('file-editor');
const fileState = (text, kind = '') => { const el = document.getElementById('file-state'); el.textContent = text; el.dataset.kind = kind; };
const fileDirty = () => !!fileOpen && !!fileModel && (!!fileOpen.saving || fileModel.getValue() !== fileOpen.saved);
function renderFileSave() {
  const save = document.getElementById('file-save');
  save.hidden = !fileOpen?.editable || !fileDirty();
  document.body.dataset.fileDirty = fileDirty() ? '1' : '';
}
function closeFile(action = 'close') {
  if (!fileOpen) return;
  if (fileDirty() && fileCloseArmed !== action) {
    fileCloseArmed = action;
    fileState('Unsaved edits. Save them or repeat this action to discard them.', 'error');
    return;
  }
  fileOpen = undefined; fileCloseArmed = false; document.body.dataset.fileOpen = ''; document.body.dataset.filePath = '';
  vscode.postMessage({ type: 'fileClosed' });
  fileModel?.dispose(); fileModel = undefined; fileEditor?.setModel(null);
  markShown();
  if (view === 'diffs') requestAnimationFrame(() => { for (const row of rows.values()) resize(row); updateViewport(); });
  else followEditor?.layout();
}
async function showSurfaceFile(value) {
  if (!Number.isSafeInteger(value.seq) || value.seq < fileSeq) return;
  if (fileDirty()) {
    if (fileOpen.path === value.path) {
      fileCloseArmed = false;
      revealFileLine(value.line);
      return;
    }
    const action = 'open:' + value.path;
    if (fileCloseArmed !== action) {
      fileCloseArmed = action;
      fileState('Unsaved edits. Save them or select the other file again to discard them.', 'error');
      return;
    }
  }
  fileCloseArmed = false;
  fileEditor?.setModel(null);
  fileModel?.dispose();
  fileModel = undefined;
  const from = ['audit', 'follow', 'diffs'].includes(value.from) ? value.from : view;
  fileOpen = { path: String(value.path || ''), saved: typeof value.text === 'string' ? value.text : '', mtimeMs: value.mtimeMs, editable: value.editable === true, from };
  document.getElementById('file-path').textContent = fileOpen.path; document.getElementById('file-path').title = fileOpen.path;
  document.getElementById('file-back-label').textContent = `Back to ${from === 'follow' ? 'Code' : from === 'audit' ? 'Audit' : 'Diffs'}`;
  document.body.dataset.fileOpen = '1'; document.body.dataset.filePath = fileOpen.path; document.body.dataset.fileFrom = from;
  const problem = document.getElementById('file-problem');
  problem.textContent = value.problem || ''; problem.hidden = !value.problem; fileEditorHost.hidden = !!value.problem;
  fileState(value.problem ? '' : fileOpen.editable ? '' : 'Read only');
  revealShown = from === 'follow';
  markShown();
  if (value.problem || typeof value.text !== 'string') { renderFileSave(); return; }
  const opening = fileOpen;
  await loadMonaco();
  if (stopped || fileOpen !== opening) return;
  if (!fileEditor) {
    fileEditor = monaco.editor.create(fileEditorHost, { ...followOptions(), readOnly: false, domReadOnly: false, contextmenu: true, links: true, renderLineHighlight: 'line', folding: true });
    fileEditor.onDidChangeModelContent(() => { fileCloseArmed = false; fileState(fileDirty() ? 'Edited' : ''); renderFileSave(); });
    fileEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveFile());
  }
  fileModel = monaco.editor.createModel(value.text, language(fileOpen.path), monaco.Uri.from({ scheme: 'overseer-file', path: '/' + fileOpen.path + '#' + value.seq }));
  fileEditor.setModel(fileModel); fileEditor.updateOptions({ readOnly: !fileOpen.editable, domReadOnly: !fileOpen.editable });
  fileEditor.setScrollTop(0); fileEditor.layout();
  revealFileLine(value.line);
  renderFileSave();
}
function revealFileLine(line) {
  if (!Number.isSafeInteger(line) || line < 1) return;
  fileEditor.revealLineInCenter(line);
  fileEditor.setPosition({ lineNumber: line, column: 1 });
}
function saveFile(text = fileModel?.getValue()) {
  if (!fileOpen?.editable || typeof text !== 'string') return;
  // Serialize explicit saves and retain exactly what was in the editor at each click.
  if (fileOpen.saving) { fileOpen.nextSave = text; return; }
  fileOpen.saving = { id: ++saveSeq, text };
  fileCloseArmed = false;
  fileState('Saving…');
  vscode.postMessage({ type: 'fileSave', saveId: saveSeq, path: fileOpen.path, text, mtimeMs: fileOpen.mtimeMs });
}
function openSurfaceFile(relPath, from = view) { vscode.postMessage({ type: 'fileOpen', path: relPath, from, seq: ++fileSeq }); }
/** The File window: VSCodium's own editor beside the main window, with the owner's extensions. */
function openBeside(relPath, line) { if (relPath) vscode.postMessage({ type: 'openBeside', path: relPath, line }); }
document.getElementById('file-beside')?.addEventListener('click', () => openBeside(fileOpen?.path, fileEditor?.getPosition()?.lineNumber));
document.getElementById('follow-beside')?.addEventListener('click', () => openBeside(codePath()));
document.getElementById('file-back').addEventListener('click', () => closeFile());
document.getElementById('file-close').addEventListener('click', () => closeFile());
document.getElementById('file-save').addEventListener('click', () => saveFile());
document.addEventListener('keydown', event => { if (event.key === 'Escape' && fileOpen && !fileEditor?.hasTextFocus()) closeFile(); });
renderViewSwitch();
/** Marks the file Code shows in the list, opening the folders above it (All files lists one folder at a time). */
function markFollowed(relPath) {
  followPath = relPath || '';
  markShown();
}
function markShown() {
  if (view !== 'follow') return;
  // The filter keeps the unfiltered list's folders as they were.
  if (!filtering() && openFoldersOf(codePath())) { renderTree(); persist(); }
  for (const button of tree.querySelectorAll('.file')) {
    const on = button.dataset.path === codePath();
    button.classList.toggle('active', on); button.setAttribute('aria-selected', String(on));
    if (on && !navigatorBusy()) button.scrollIntoView({ block: 'nearest' });
  }
  scrollToShown();
}
/** Opens the folders above a file. True when one was closed. */
function openFoldersOf(relPath) {
  const parts = relPath.split('/'); parts.pop();
  const folders = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  const closed = folders.filter(folder => !openDirs.has(folder));

  for (const folder of closed) openDirs.add(folder);
  return closed.length > 0;
}
function showFollowProblem(text) {
  followProblem.textContent = text; followProblem.hidden = !text;
  followEditorHost.hidden = !!text;
  document.body.dataset.followState = text ? 'problem' : 'shown';
}
function followOptions() {
  return { readOnly: true, domReadOnly: true, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
    lineNumbersMinChars: 4, lineDecorationsWidth: 12, glyphMargin: false, folding: false, links: false, hover: { enabled: false }, contextmenu: false,
    renderLineHighlight: 'none', renderValidationDecorations: 'off', occurrencesHighlight: 'off', selectionHighlight: false, matchBrackets: 'never',
    fontFamily: settings.fontFamily, fontSize: settings.fontSize || 14, fontLigatures: settings.fontLigatures || false,
    wordWrap: settings.wordWrap || 'off', scrollbar: { alwaysConsumeMouseWheel: true }, tabSize: Number(settings.tabSize) || 4 };
}
function followMarks(marks) {
  const out = [];
  if (!marks || !followModel) return out;
  const lines = followModel.getLineCount();
  const at = line => { const l = Math.max(1, Math.min(lines, line)); const c = followModel.getLineMaxColumn(l); return { startLineNumber: l, startColumn: c, endLineNumber: l, endColumn: c }; };
  // A note after a line: a generated class whose ::after holds the words (Monaco's afterContentClassName).
  const note = (line, content, className) => {
    const l = Math.max(1, Math.min(lines, line)), id = `${className}-${notes.length}`;
    notes.push(`.${id}::after { content: ${JSON.stringify(content)}; }`);
    out.push({ range: { startLineNumber: l, startColumn: 1, endLineNumber: l, endColumn: followModel.getLineMaxColumn(l) }, options: { afterContentClassName: `${className} ${id}`, showIfCollapsed: true } });
  };
  const notes = [];
  for (const r of marks.added || []) out.push({ range: { startLineNumber: r.start, startColumn: 1, endLineNumber: Math.min(lines, r.end), endColumn: 1 }, options: { isWholeLine: true, className: 'follow-added', linesDecorationsClassName: 'follow-bar-added' } });
  for (const r of marks.changed || []) {
    out.push({ range: { startLineNumber: r.start, startColumn: 1, endLineNumber: Math.min(lines, r.end), endColumn: 1 }, options: { isWholeLine: true, className: 'follow-changed', linesDecorationsClassName: 'follow-bar-changed' } });
    if (r.was) r.was.forEach((text, i) => { if (r.start + i <= lines) note(r.start + i, `was: ${text || '(empty line)'}`, 'follow-was'); });
    else if (r.replaced) note(r.start, `replaced ${r.replaced} line${r.replaced === 1 ? '' : 's'}`, 'follow-was');
  }
  for (const r of marks.removed || []) {
    const line = r.line > 0 ? r.line : 1;
    out.push({ range: at(line), options: { linesDecorationsClassName: 'follow-bar-removed' } });
    note(line, `− ${r.count} line${r.count === 1 ? '' : 's'} removed ${r.line > 0 ? 'below' : 'above'}`, 'follow-removed');
  }
  followNotes.textContent = notes.join('\n');
  return out;
}
let followRestored = false, followPaused = false, followFlashLines, followTrail = { line: 0, end: 0, combined: 0, queued: 0 };
/** Follow's light trail: the line it is on, edits combined into this view, and edits still waiting. */
function renderFollowTrail() {
  const t = followTrail, el = document.getElementById('follow-trail');
  const parts = [];
  if (t.line) parts.push(t.end > t.line ? `lines ${t.line}–${t.end}` : `line ${t.line}`);
  if (followSource === 'agent' && t.combined) parts.push(`${t.combined + 1} edits combined`);
  if (followSource === 'agent' && t.queued) parts.push(`${t.queued} more waiting`);
  el.textContent = parts.join(' · ');
  el.hidden = !parts.length;
  document.body.dataset.followTrail = el.textContent;
}
function persistFollowPresentation() {
  if (!followEditor || !followPath || view !== 'follow') return;
  vscode.setState({ ...(vscode.getState() || {}), followPresentation: { runId: identity.runId, path: followPath, source: followSource, inferred: followInferred, paused: followPaused, viewState: followEditor.saveViewState() } });
}
async function applyFollowFile(value) {
  if (!Number.isSafeInteger(value.seq) || value.seq < followSeq) return;
  followSeq = value.seq;
  followSource = value.source === 'user' ? 'user' : 'agent';
  followInferred = value.inferred === true;
  followPaused = value.paused === true;
  const followOff = followPaused && value.off === true;
  const path = String(value.path || '');
  document.getElementById('follow-path').textContent = path || 'No file yet';
  document.getElementById('follow-path').title = path;
  const limitation = value.evidenceOnly === true ? 'This agent does not report its current file.' : '';
  const idleNote = value.idle === true ? ' Changed while the agent was idle.' : '';
  const why = followOff ? `Follow is off: the view stays here, and changes stay marked.${idleNote}${limitation ? ' ' + limitation : ''}` : followPaused ? `Follow is paused after reloading. Resume when you are ready.${limitation ? ' ' + limitation : ''}` : followSource === 'user' ? `You picked this file.${idleNote} Follow goes back to the agent when it moves to another file.${limitation ? ' ' + limitation : ''}` : limitation || (value.inferred === true ? 'The agent has not reported its current file yet.' : `The agent is here${value.attribution ? ' · ' + value.attribution : ''}`);
  document.getElementById('follow-why').textContent = why;
  // Off, the toggle is the way back; a pause restored after a reload and a picked file keep this button.
  followAgainButton.hidden = followOff || (!followPaused && followSource !== 'user');
  renderFollowToggle();
  followView.dataset.source = followSource;
  document.body.dataset.followPath = path; document.body.dataset.followSource = followSource;
  markFollowed(path);
  if (value.problem || typeof value.text !== 'string') { showFollowProblem(value.problem || 'This file cannot be shown.'); return; }
  await loadMonaco();
  if (stopped || value.seq !== followSeq) return;
  showFollowProblem('');
  if (!followEditor) {
    followEditor = monaco.editor.create(followEditorHost, followOptions());
    followDecorations = followEditor.createDecorationsCollection();
    followEditor.onDidScrollChange(persistFollowPresentation);
  }
  const uri = monaco.Uri.from({ scheme: 'overseer-follow', path: '/' + path });
  const same = followModel && followModel.uri.toString() === uri.toString();
  if (same) {
    const state = value.reveal ? undefined : followEditor.saveViewState();
    replaceText(followModel, value.text);
    if (state) followEditor.restoreViewState(state);
  } else {
    const old = followModel;
    followModel = monaco.editor.createModel(value.text, language(path), uri);
    followEditor.setModel(followModel);
    old?.dispose();
  }
  followDecorations.set(followMarks(value.marks));
  const count = followModel.getLineCount();
  const line = Math.max(1, Math.min(count, Number(value.line) || 1));
  const end = Math.max(line, Math.min(count, Number(value.end) || line));
  // The agent's edit: its lines in the middle of the view, lit for a
  // moment. A change taller than most of the view shows its start near the top, never its end.
  const agentReveal = !!value.reveal && !!value.line && followSource === 'agent' && !followPaused;
  // The host may have just been shown or resized: centre in its size now, not the last one measured.
  followEditor.layout();
  if (value.reveal || !same) {
    if (!value.line) followEditor.setScrollTop(0);
    else {
      const room = followEditor.getLayoutInfo().height, tall = (end - line + 1) * followEditor.getOption(monaco.editor.EditorOption.lineHeight);
      if (room && tall <= room * 0.6) followEditor.revealRangeInCenter({ startLineNumber: line, startColumn: 1, endLineNumber: end, endColumn: 1 }, monaco.editor.ScrollType.Immediate);
      else followEditor.revealLineNearTop(line, monaco.editor.ScrollType.Immediate);
    }
    clearTimeout(followFlash); followFlashLines?.clear();
    if (agentReveal) {
      followFlashLines = followEditor.createDecorationsCollection([{ range: { startLineNumber: line, startColumn: 1, endLineNumber: end, endColumn: 1 }, options: { isWholeLine: true, className: 'follow-line follow-flash' } }]);
      followFlash = setTimeout(() => followFlashLines?.clear(), 1400);
    }
  }
  // A view restored after a reload keeps its place; an agent edit arriving first is shown instead.
  if (!followRestored && saved.followPresentation?.runId === identity.runId && saved.followPresentation.path === path) {
    if (saved.followPresentation.viewState && !agentReveal) followEditor.restoreViewState(saved.followPresentation.viewState);
    followRestored = true;
  }
  followTrail = { line: value.line ? line : 0, end: value.line ? end : 0, combined: Number(value.combined) || 0, queued: Number(value.queued) || 0 };
  renderFollowTrail();
  document.body.dataset.followRange = `${line}-${end}`;
  if (agentReveal) requestAnimationFrame(() => {
    if (!followEditor || value.seq !== followSeq) return;
    const visible = followEditor.getVisibleRanges();
    const log = window.__followTrail ||= [];
    log.push({ path, line, end, count, first: visible[0]?.startLineNumber || 0, last: visible[visible.length - 1]?.endLineNumber || 0, combined: followTrail.combined, queued: followTrail.queued, trail: document.body.dataset.followTrail || '', at: Date.now() });
    if (log.length > 200) log.shift();
  });
  persistFollowPresentation();
  document.body.dataset.followShown = `${path}:${line}:${followModel.getLineCount()}`;
  document.body.dataset.followMarks = JSON.stringify({ added: (value.marks?.added || []).length, changed: (value.marks?.changed || []).length, removed: (value.marks?.removed || []).length });
}
window.addEventListener('message', event => {
  const value = event.data;
  if (value.type === 'fileShow') { showSurfaceFile(value).catch(error => { console.error(error); fileState('This file could not be shown.', 'error'); }); return; }
  // Back to Follow from Manual edit (⌥⌘E): the file view closes, unsaved edits asked about as on Back.
  if (value.type === 'fileHide') { closeFile(); return; }
  if (value.type === 'fileSaved') {
    if (!fileOpen?.saving || value.path !== fileOpen.path || fileOpen.saving.id !== value.saveId) return;
    const { saving, nextSave } = fileOpen;
    fileOpen.saving = fileOpen.nextSave = undefined;
    if (value.ok) {
      fileOpen.saved = saving.text;
      fileOpen.mtimeMs = value.mtimeMs;
      fileState(fileDirty() ? 'Edited' : 'Saved');
      if (nextSave !== undefined && nextSave !== saving.text) saveFile(nextSave);
    } else {
      // A second explicit save may replace only the disk version the owner was warned about.
      if (value.conflict) fileOpen.mtimeMs = value.mtimeMs;
      fileState(value.error || 'Not saved.', 'error');
    }
    renderFileSave(); return;
  }
  if (value.type === 'projectTests') { checks.result(value); return; }
  if (value.type === 'overseerWindow' && typeof value.owner === 'string' && /^[a-f0-9]{24}$/.test(value.owner) && document.body.dataset.standaloneOwner !== undefined) document.body.dataset.standaloneOwner = value.owner;
  if (value.type === 'overseerWindow' && windowToggle) {
    const out = !!value.out; windowToggle.hidden = false; windowToggle.dataset.out = out ? '1' : '';
    windowToggle.title = out ? 'Send the Agent view back to the main window' : 'Pop the Agent view out into its own window';
    windowToggle.setAttribute('aria-label', out ? 'Send back' : 'Pop out');
    windowToggle.firstElementChild.className = 'codicon codicon-' + (out ? 'screen-normal' : 'link-external');
    if (!chatWindowAvailable) { chatWindowAvailable = true; agentChat?.showWindowButton(true); }
    renderChatOut(!!value.chatOut, value.returnedChat);
    return;
  }
  if (value.type === 'agentChatData') {
    if (value.runId === identity.runId && !chatOut) ensureAgentChat().receive(value.message);
    return;
  }
  if (value.type === 'activity' && value.runId === activityRun) {
    const msg = value.message;
    if (msg.type === 'history' && msg.root === activityRun) {
      auditHistoryReady = true;
      if (Array.isArray(msg.turns)) { activityTurns = msg.turns; activityThrough = msg.through || 0; }
      document.getElementById('audit-retention').hidden = !msg.truncated;
      mergeActivity(msg.events || []);
    } else if (msg.type === 'turns' && msg.root === activityRun) {
      activityTurns = msg.turns || []; activityThrough = msg.through || 0; mergeActivity([]);
    } else if (msg.type === 'turnsError' && msg.root === activityRun) {
      document.getElementById('audit-retention').textContent = 'Turn status could not be refreshed. Refresh to try again.';
      document.getElementById('audit-retention').hidden = false;
    } else if (msg.type === 'events') {
      mergeActivity((msg.items || []).filter(item => item.root === activityRun));
    }
    renderActivity(msg.type === 'history'); return;
  }
  if (value.type === 'activityError' && value.runId === activityRun) {
    document.getElementById('audit-empty').textContent = 'Activity could not be loaded. Refresh to try again.'; return;
  }
  if (!value || typeof value !== 'object') return;
  if (editing.receive(value)) return;
  if (value.type === 'snapshot') { applyOverseer(value.overseer); applySnapshot(value); }
  else if (value.type === 'overseer') applyOverseer(value.overseer);
  else if (value.type === 'accountAllowed') window.OverseerAccountTree?.taskMenuResult(value);
  else if (value.type === 'reveal') applyReveal(value);
  else if (value.type === 'followTrail') { followTrail.queued = Number(value.queued) || 0; renderFollowTrail(); }
  else if (value.type === 'followFile') applyFollowFile(value).catch(error => { console.error(error); showFollowProblem('This file could not be shown.'); });
  else if (value.type === 'body' && snapshot) {
    const job = requests.get(value.request);
    if (!job) return;
    if (job.census) { censusBody(job, value).catch(() => {}); return; }
    if (!valid(job) || value.revision !== job.revision) { finish(job); return; }
    job.body = value; job.state = 'ready'; pump();
  }
  else if (value.type === 'retry') {
    const job = requests.get(value.request);
    if (job?.census) { requests.delete(job.id); censusTried.delete(job.row.entry.id + '@' + job.revision); return; }
    if (job) { requests.delete(job.id); setTimeout(() => { ensure(job.row); pump(); }, 150); }
  }
  else if (value.type === 'progress') {
    clearTimeout(progressTimer);
    const stage = document.getElementById('loading-stage');
    if (!value.stage) stage.textContent = snapshot?.cached ? 'Checking for changes…' : snapshot?.checking ? 'Checking files…' : '';
    // A refresh of a comparison already on screen runs quietly, like a background refetch: the diffs
    // update when they change, with no "Updating comparison…" text flickering in the toolbar.
    else if (snapshot && value.stage !== 'Updating comparison…') progressTimer = setTimeout(() => { stage.textContent = snapshot?.cached ? 'Checking for changes…' : value.stage; }, 200);
    const empty = diffs.querySelector('.empty');
    if (!snapshot && empty) empty.textContent = value.stage || 'Finding changed files…';
    if (snapshot && value.id) { const row = rows.get(value.id); if (row) { row.generation = (row.generation || 0) + 1; loading(row, true); } }
    if (!value.stage) for (const row of rows.values()) if (row.renderedRevision === row.entry.revision) loading(row, false);
  }
  else if (value.type === 'settings') { updateSettings(value.settings); updateViewport(); }
  else if (value.type === 'dir') receiveDirectory(value);
  else if (value.type === 'filesFound') receiveFound(value);
  else if (value.type === 'refreshDirectories' && view === 'follow') {
    // A user-created file can change the directory without changing the agent's comparison.
    for (const [dirPath, listing] of dirCache) requestDirectory(dirPath, listing);
    if (filtering()) askHost({ again: true });
  }
  else if (value.type === 'hunkReviewed') {
    if (value.reviewed) reviewedHunks.add(value.key); else reviewedHunks.delete(value.key);
    for (const row of rows.values()) if (row.editor && (!value.reviewed && row.baselineAdjusted)) resetBaseline(row); else if (row.hunks?.some(h => h.key === value.key)) renderHunks(row);
    renderAcceptedFiles();
  }
  else if (value.type === 'notice') stickyMessage(value.message);
});
layout.addEventListener('change', () => { updateSettings(settings); persist(); });
document.getElementById('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
// Standalone: this Agent view's one Pop out button, or Send back in its own window.
const windowToggle = document.getElementById('ov-window');
windowToggle?.addEventListener('click', () => vscode.postMessage({ type: 'overseerWindow', out: windowToggle.dataset.out === '1' }));
const themeObserver = new MutationObserver(theme);
themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });
const sizeObserver = new ResizeObserver(() => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => { for (const row of rows.values()) resize(row); updateViewport(); });
});
sizeObserver.observe(diffs);
const handle = document.getElementById('resize');
handle.addEventListener('pointerdown', event => {
  handle.setPointerCapture(event.pointerId);
  const move = e => setNavWidth(e.clientX);
  const stop = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', stop); persist(); };
  handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', stop);
});
handle.addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setNavWidth(navWidth + (event.key === 'ArrowLeft' ? -20 : 20)); persist(); }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushState(); });
window.addEventListener('pagehide', () => {
  if (stopped) return;
  persistFollowPresentation(); persistAudit(); agentChat?.persist(); flushState(); stopped = true; statistics.dispose(); queued.clear(); requests.clear();
  sizeObserver.disconnect(); themeObserver.disconnect();
  for (const row of rows.values()) release(row);
  followEditor?.dispose(); followModel?.dispose();
  disposeMonaco?.();
  clearTimeout(persistTimer); clearTimeout(progressTimer); cancelAnimationFrame(frame); cancelAnimationFrame(resizeFrame); cancelAnimationFrame(renderFrame);
});
// The static toolbar can paint before its module and the chat scripts have loaded.
for (const seg of document.querySelectorAll('#view-mode .seg')) seg.disabled = false;
initialized = true; document.body.dataset.rendererState = 'ready';
document.body.dataset.shellReady = String(performance.now());
const cached = saved.hierarchy;
if (saved.repository === identity.repository && saved.mode === identity.mode && (saved.target || '') === identity.target &&
    cached && Array.isArray(cached.entries) && cached.entries.length <= 10000 && JSON.stringify(cached).length <= 2 * 1024 * 1024 &&
    new Set(cached.entries.map(e => e?.id)).size === cached.entries.length &&
    cached.entries.every(e => e && /^[a-f0-9]{64}$/.test(e.id) && typeof e.path === 'string' && e.path.length <= 8192 && typeof e.status === 'string')) {
  applySnapshot({ ...identity, ...cached, version: 0, cached: true, checking: true,
    entries: cached.entries.map(e => ({ id: e.id, path: e.path, status: e.status, unsaved: !!e.unsaved, pending: true })) });
}
vscode.postMessage({ type: 'ready', drafts: editing.state() });
