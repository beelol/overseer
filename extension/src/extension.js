// Overseer VS Code extension: presentation, navigation and editor buffers.
// All durable state (tasks, runs, workspaces, events) lives in overseerd.
const vscode = require('vscode');
const path = require('path');
const { execFile } = require('child_process');
const { DaemonClient, resolveBinary } = require('./daemon-client');
const { Model, AgentsProvider, AccountsProvider, ACTIVE, accountName, COMPUTER_SIGN_IN } = require('./views');
const AccountGroups = require('./account-groups');
const { AccountsView } = require('./accounts-view');
const { AgentSearch, FILTER_LABELS } = require('./agent-search');
const { RowGuard } = require('./row-guard');
const { OverseerAgentFollow, SETTING: FOLLOW_OVERSEER_AGENTS } = require('./overseer-agent-follow');
const { OutputPanels } = require('./output-panel');
const { Review } = require('./review');
const { CommandCenter } = require('./command-center');
const { Arrangement } = require('./arrangement');
const { holdFocus } = require('./focus-hold');
const { AgentHead } = require('./agent-head');
const { NewTaskPanel } = require('./new-task');
const { PullRequests } = require('./pull-request');
const AntigravitySignIn = require('./antigravity-sign-in');
const { Landing } = require('./landing');
const { MergeDialog } = require('./merge-dialog');
const { TaskLauncher, worktreeSetup } = require('./task-launcher');
const { Steering } = require('./run-actions');
const { PhoneAccess } = require('./phone-access');
const { OverseerWindow } = require('./overseer-window');
const { OverseerChat } = require('./overseer-chat');
const { SwarmControls, directorFromLauncherDefaults } = require('./swarm-controls');
const { Continuity } = require('./continuity');
const { ModsPanel } = require('./mods');
const { VoicePackPanel } = require('./voice-pack');
const { AutoUsage } = require('./auto-usage');
const { AccountUsage } = require('./account-usage');
const features = require('./features');
const { Voice } = require('./voice');
const { handleRunMessage } = require('./run-actions');
const { CommandDiscovery } = require('./model-discovery');
const { INSTANCE: STANDALONE_INSTANCE, isStandaloneApp, standaloneEnv, standaloneConnection, standaloneDevPin, devAppWindowTitle } = require('./standalone');
const { agentsOnScreen, permissionTarget, answerNativeShortcut, commandTarget } = require('./on-screen');
const { Notices, uriAction } = require('./notices');
const Rollup = require('../media/rollup.js');
const Plain = require('../media/plain-words.js');
const WorkspaceChoice = require('../media/workspace-choice.js');
const { AgentCopies } = require('./agent-copy');
const { CapabilitiesPage } = require('./capabilities-page');
const { openHarnessSession } = require('./harness-sessions');

let client;
let centerRef;
// How often an account's own status is read while its sign-in is open.
const SIGN_IN_POLL_MS = 3000;

function gitRoot(dir) {
  return new Promise(resolve => execFile('git', ['rev-parse', '--show-toplevel'], { cwd: dir }, (err, out) => resolve(err ? undefined : out.trim())));
}

// AC-100: the Overseer side bar is the one tree. Overseer offers once to take Explorer's place in the
// primary side bar when VS Code opens (Explorer stays one click away in the activity bar); the answer
// is the overseer.sideBar.openOnStartup setting.
async function offerSideBar(context) {
  const config = vscode.workspace.getConfiguration('overseer');
  const choice = config.get('sideBar.openOnStartup', null);
  if (choice === true) { await vscode.commands.executeCommand('workbench.view.extension.overseer'); return; }
  if (choice === false || context.globalState.get('overseer.sideBarOffered')) return;
  await context.globalState.update('overseer.sideBarOffered', true);
  const pick = await vscode.window.showInformationMessage('Show Overseer in the side bar instead of Explorer when VS Code opens? Explorer stays one click away in the activity bar.', 'Use Overseer', 'Keep Explorer');
  if (pick === 'Use Overseer') {
    await config.update('sideBar.openOnStartup', true, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.view.extension.overseer');
  } else if (pick === 'Keep Explorer') await config.update('sideBar.openOnStartup', false, vscode.ConfigurationTarget.Global);
}

// Opening Overseer is also an explicit choice of its one agents list. Reveal that list every time;
// on the first intentional open, remember it for future windows. A prior "Keep Explorer" choice is
// respected, while the command still reveals Overseer for this window.
async function openOverseerSideBar({ remember = false } = {}) {
  const config = vscode.workspace.getConfiguration('overseer');
  const setting = config.inspect('sideBar.openOnStartup');
  const explicitlyChosen = setting && [setting.globalValue, setting.workspaceValue, setting.workspaceFolderValue].some(value => value !== undefined && value !== null);
  if (remember && !explicitlyChosen) {
    await config.update('sideBar.openOnStartup', true, vscode.ConfigurationTarget.Global);
  }
  await vscode.commands.executeCommand('workbench.view.extension.overseer').then(undefined, () => {});
}

async function activate(context) {
  // Overseer's settings writes take turns with the profile's other windows (one settings.json).
  require('./settings-writes').init(context);
  // First, before anything that waits: the trusted commands' enablement (see workspace-trust.js).
  require('./workspace-trust').trackWorkspaceTrust(vscode, context);
  const log =vscode.window.createOutputChannel('Overseer', { log: true });
  context.subscriptions.push(log);
  require('./dev-reload').start(vscode, context, log);
  const say = msg => log.info(msg);
  const settings = vscode.workspace.getConfiguration('overseer');
  // Overseer is the standalone app only (AGENTS.md "Standalone only"): inside VS Code nothing starts.
  if (!isStandaloneApp(vscode.env.appName)) { say(`Overseer runs only in the Overseer app; nothing starts in ${vscode.env.appName}.`); return undefined; }
  // `just dev`: Overseer Dev running the live source, paired to its own dev daemon (never production).
  const appPin = standaloneDevPin({ standalone: true, development: context.extensionMode === vscode.ExtensionMode.Development });
  // Each checkout's pair is marked "! NAME" in its window title (and status bar, below), never mistaken for production.
  if (appPin && vscode.workspace.getConfiguration('window').get('title') !== devAppWindowTitle(appPin.instance)) {
    Promise.resolve(vscode.workspace.getConfiguration('window').update('title', devAppWindowTitle(appPin.instance), vscode.ConfigurationTarget.Global)).catch(() => {});
  }
  const sharedStandalone = !appPin && standaloneConnection(context.extensionPath).mode === 'shared';
  // Production (the shared app's connection) only ever uses the standard daemon (AC-212).
  const production = sharedStandalone;
  // Production starts the daemon from production's own home when it is deployed there (scripts/deploy).
  const binary = appPin?.daemon || resolveBinary(context, settings.get('daemonPath'), { production });
  // A dev profile (scripts/dev code) pins this window to one dev daemon (AC-209); production ignores it.
  const pinSocket = settings.get('daemonSocket'), pinInstance = settings.get('devInstance');
  const pin = appPin ? { socket: appPin.socket, instance: appPin.instance } : !production && pinSocket ? { socket: pinSocket, instance: pinInstance } : null;
  if (production && (pinSocket || pinInstance)) say('ignoring overseer.daemonSocket and overseer.devInstance: this is the installed extension');
  const daemonEnv = !sharedStandalone && !appPin ? standaloneEnv(context.globalStorageUri.fsPath) : undefined;
  say(`${appPin ? `Overseer Dev (just dev)` : `standalone ${STANDALONE_INSTANCE}`}; daemon ${binary}${pin ? `; pinned to ${pin.instance} at ${pin.socket}` : ''}`);
  client = new DaemonClient(binary, say, { production, pin, env: daemonEnv });
  const devLabel = !sharedStandalone && !appPin ? ` ${STANDALONE_INSTANCE}` : appPin ? ` ! ${appPin.instance.replace(/^dev-/, '')}` : pin ? ` ${pin.instance || 'dev'}` : '';
  const model = new Model(client);
  const clientPreferences = new (require('./client-preferences').ClientPreferences)(client, model);
  model.clientPreferences = clientPreferences;
  // The agent head's Mods line, your own harness settings included (mods RFC).
  model.appliedMods = new (require('./applied-mods').AppliedMods)(client, () => model.emitter.fire());
  context.subscriptions.push(model.appliedMods);
  const autoUsage = new AutoUsage(client, context);
  const voicePack = new VoicePackPanel({ context, client, log: say });
  const mods = new ModsPanel({ context, client, model, log: say, openColumn: async () => (await arrangement.workspaceLayout()).inspection });
  const swarmControls = new SwarmControls(client, () => model.refresh(true), run =>
    vscode.window.showWarningMessage(`Stop ${run.category} swarm?`, { modal: true,
      detail: 'Queued jobs will be cancelled and active workers asked to stop. Unconfirmed exits remain visible.' }, 'Stop Swarm')
      .then(choice => choice === 'Stop Swarm'));
  // The side bar's agents list (Gate K): Needs you and To review (AC-254), then agents by repository.
  let voiceTargeted = () => new Set(); // set once Voice Mode is up (below)
  const agents = new AgentsProvider(model, context.workspaceState, context.extensionUri, { attention: () => attention(), toReview: () => toReview(), pinned: () => pinned(), voiceTargeted: () => voiceTargeted(), reviewed: () => reviewed });
  // The Archived group (setting overseer.sideBar.showArchived): off by default;
  // on, the archived agents show at the bottom of the Hierarchy, each with Restore.
  const archivedGroup = () => { agents.archivedGroup = vscode.workspace.getConfiguration('overseer.sideBar').get('showArchived') === true; };
  archivedGroup();
  const accounts = new AccountsProvider(model, context.extensionUri);
  // Collapse All is Overseer's own (overseer.collapseAgents): it keeps Needs you and To review open.
  const agentsView = vscode.window.createTreeView('overseer.agents', { treeDataProvider: agents, showCollapseAll: false, dragAndDropController: agentDrag() });
  // Searching agents (AC-112, AC-264): the Agents view's search button opens VS Code's input box;
  // typing filters the list through the daemon's search. There is no Search section in the side bar.
  const searchView = new AgentSearch({ onQuery: q => runAgentSearch(q), onFilterMenu: () => filterMenu(), onShown: shown => agents.holdBackground(shown) });
  /** The status filters (All, Working, Needs you, To review, Done, Failed, Archived). */
  async function filterMenu() {
    const now = agents.statusFilter;
    const items = [['all', 'All', 'list-flat'], ['working', 'Working', 'sync'], ['needs', 'Needs you', 'bell'], ['review', 'To review', 'sparkle'], ['done', 'Done', 'check'], ['failed', 'Failed', 'error']]
      .map(([value, label, icon]) => ({ value, label: `$(${icon}) ${label}`, description: value === now ? '✓' : '' }));
    const picked = await vscode.window.showQuickPick(items, { title: 'Show agents', placeHolder: 'Filter the Agents list' });
    if (!picked) return;
    setStatusFilter(picked.value); searchView.setFilter(picked.value);
  }
  /** The search field's filters: All, Working, Needs you, To review, Done, Failed. Archived agents
   * have their own group instead (setting overseer.sideBar.showArchived). */
  function setStatusFilter(kind) {
    agents.statusFilter = ['working', 'needs', 'review', 'done', 'failed'].includes(kind) ? kind : 'all';
    setAgentFilter(agents.filter);
  }
  // The Accounts side bar is the one accounts tree: the same component an
  // agent's switcher and the usage-limit card draw. Every group and account has its checkbox.
  // After a change: the accounts read again (their switches), so every row shows the daemon's truth.
  const accountsPane = new AccountsView({ context, client, model, accounts, log: say, after: () => refreshAccounts() });
  const accountsView = vscode.window.registerWebviewViewProvider('overseer.accounts', accountsPane, { webviewOptions: { retainContextWhenHidden: true } });
  context.subscriptions.push(vscode.window.registerFileDecorationProvider(agents.decorations));
  // An agent's files opened from its Diffs, Follow or Chat are its copy, in its worktree: labelled so.
  context.subscriptions.push(new AgentCopies(model));
  const outputs = new OutputPanels(context, client, model);
  const review = new Review(context, client, model, say);
  // Opening an agent's review clears its "to review" mark (AC-254), however it was opened.
  const openReview = review.open.bind(review);
  // Only the agent itself: a child's view is not its parent's review, so the parent keeps its mark.
  review.open = async (runId, opts) => { const r = await openReview(runId, opts); const run = model.run(runId); if (run && !run.parent_run_id && !ACTIVE.has(run.status)) markReviewed(run.id); return r; };
  let selectedRun, treeRevealRevision = 0, treeRevealWait;
  // Layout and webview selection are asynchronous. Keep them in order so a later owner command
  // (especially New Agent) can wait for an earlier automatic handoff selection to finish instead
  // of being overwritten when that older selection finally opens its review and chat.
  let selectionOperation = Promise.resolve();
  const launcher = new TaskLauncher(context, client, model, () => refreshAccounts());
  // G9: an agent's chat lists its account's models from the composer's catalogue.
  model.modelCatalog = profileId => launcher.modelDiscovery.cache.get(profileId);
  // G3: the descriptions of the commands an agent's harness offers in its worktree ("/" menu).
  const commandDiscovery = new CommandDiscovery(client);
  model.harnessCommands = query => commandDiscovery.read(query);
  client.on('event', ev => { if (ev.kind === 'harness_commands') { const run = model.run(ev.run_id); if (run) commandDiscovery.noteReported(run.profile_id || `system-${run.harness}`, ev.payload); } });
  const steering = new Steering(client, model);
  outputs.steering = steering;
  // Continuity (Gate L): the connection, its settings, and the agents that wait for it.
  const continuity = new Continuity(context, client, model, { say, views: () => { try { return { center: centerRef, outputs, agents, agentsView, newTaskPanel }; } catch { return { center: centerRef, outputs, agents, agentsView }; } } });
  launcher.continuity = () => continuity.snapshot(); launcher.refreshAccountSettings = () => continuity.refresh(); steering.continuity = continuity; agents.continuity = continuity;
  // Reviewed marks (AC-254): when each agent's review was last opened (or it was merged), for the
  // owner across windows. An agent at its end with no mark since it ended is "to review".
  const reviewed = new Map(Object.entries(context.globalState.get('overseer.reviewed', {})));
  const markReviewed = runId => {
    if (!runId) return;
    const run = model.run(runId);
    if (run && reviewed.get(runId) >= (run.ended_ms || run.created_ms || 0) && !ACTIVE.has(run.status)) return;
    const at = Date.now();
    reviewed.set(runId, at);
    context.globalState.update('overseer.reviewed', Object.fromEntries([...reviewed].slice(-2000)));
    // The daemon keeps them too, so the Mac's menu-bar item counts "to review" the same (AC-262).
    if (client.connected) client.request('review.seen', { marks: { [runId]: at } }).catch(() => {});
    model.emitter.fire();
  };
  client.on('connected', () => { if (reviewed.size) client.request('review.seen', { marks: Object.fromEntries([...reviewed].slice(-2000)) }).catch(() => {}); });
  // The daemon's marks (T-26): a review opened in the terminal or on another surface, or a merge,
  // clears the mark here too. The later time wins, as in the daemon. Returns whether any moved.
  const takeMarks = marks => {
    let moved = false;
    for (const [id, ms] of Object.entries(marks || {})) if (typeof ms === 'number' && ms > (reviewed.get(id) || 0)) { reviewed.set(id, ms); moved = true; }
    if (moved) context.globalState.update('overseer.reviewed', Object.fromEntries([...reviewed].slice(-2000)));
    return moved;
  };
  // `state` carries them on every refresh; a `review_seen` event carries the ones that just moved.
  model.onDidChange(() => { if (takeMarks(model.all?.reviewed)) model.emitter.fire(); });
  client.on('event', event => { if (event.kind === 'review_seen' && takeMarks(event.payload?.marks)) model.emitter.fire(); });
  const archivedTasks = () => (model.state.tasks || []).filter(t => t.archived_ms).map(t => t.id);
  // Needs you (AC-61, AC-246): what waits for the owner's answer, counted as the TUI and the phone
  // count it (media/rollup.js); failed and finished agents carry the "to review" mark instead (AC-254).
  function attention() { return Rollup.attention(model.state, continuity.attention()); }
  /** The rollup by state (AC-255): the side bar and the grid show these same counts. */
  const rollup = () => Rollup.counts(model.state, reviewed);
  /** Agents at their end not reviewed yet, failed first, then the newest: the side bar's To review
   * group, beside Needs you (AC-254); ⌥⌘J visits them after Needs you. */
  const toReview = () => Rollup.toReview(model.state, reviewed);
  // Pins are the daemon's (client.preferences): every window, the TUI and the phone see the same.
  const pinned = () => (model.state.client_preferences?.pins || []).filter(id => model.run(id));
  const setPinned = async (runId, on) => {
    await clientPreferences.set({ pin: { run_id: runId, on } });
    agents.refresh(); await Promise.all([center.push(), agentGrid.push()]);
  };
  const search = async q => { try { return (await client.request('search', { query: q, limit: 200 })).task_ids || []; } catch { return []; } };
  // AC-305: VS Code lets a window shrink to 400 px, but the side bar beside two editor groups at
  // their minimum width needs about 660. Below 680 px Overseer hides its side bar, and above 720 px
  // brings back only a side bar it hid itself. No setting is written; reopening it by hand wins.
  const narrowWindow = { on: false, hid: false };
  // Standalone: no Code OSS views or editor-group mechanics; the left side bar is always the agents list.
  const standaloneChrome = new (require('./standalone-chrome').StandaloneChrome)(context, say);
  if (standaloneChrome) standaloneChrome.keepAgents(agentsView, () => narrowWindow.hid);
  const windowWidth = async width => {
    if (!Number.isFinite(width) || width <= 0) return;
    if (width < 680 && !narrowWindow.on) {
      narrowWindow.on = true;
      if (agentsView.visible) { narrowWindow.hid = true; await standaloneChrome.run('workbench.action.closeSidebar').then(undefined, () => {}); }
    } else if (width > 720 && narrowWindow.on) {
      narrowWindow.on = false;
      if (narrowWindow.hid) { narrowWindow.hid = false; await vscode.commands.executeCommand('workbench.view.extension.overseer').then(undefined, () => {}); }
    }
  };
  // R13: when the owner last moved on (pointed or typed in one of Overseer's views, or in an
  // editor), so a focus a command asked for earlier, still queued behind other view changes,
  // never takes the keyboard back from what the owner went to since.
  let ownerMovedAt = 0;
  const ownerMoved = at => { const now = Date.now(); const when = Number.isFinite(at) ? Math.min(at, now) : now; if (when > ownerMovedAt) ownerMovedAt = when; };
  context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(e => { if (e.kind === vscode.TextEditorSelectionChangeKind.Keyboard || e.kind === vscode.TextEditorSelectionChangeKind.Mouse) ownerMoved(); }));
  // The eye in Overseer chat: one stored setting, the same in every window.
  const overseerConfig = () => vscode.workspace.getConfiguration('overseer');
  const overseerAgentFollow = new OverseerAgentFollow({
    read: () => overseerConfig().get(FOLLOW_OVERSEER_AGENTS, false),
    write: on => overseerConfig().update(FOLLOW_OVERSEER_AGENTS, on, vscode.ConfigurationTarget.Global) });
  const center = new CommandCenter(context, model, { ownerInput: at => ownerMoved(at), log: say, windowWidth, select: (runId, opts) => selectRun(runId, opts), selected: () => selectedRun, client, model, launcher, attention, rollup, pinned, setPinned, archived: archivedTasks, search, steering,
    // A card, a request's stage or a Needs-you item opens its agent, or its finished work (AC-226).
    openAgent: (runId, opts) => openAgent(runId, opts),
    // The grid takes the editor area and gives it back as it was (AC-79).
    onMode: async (mode, was) => { if (mode === 'grid') await arrangement.enterGrid(); else if (was === 'grid') await arrangement.leaveGrid(); },
    // No empty grid (AC-113): when its last tile goes, the grid gives way to the home composer.
    track: runId => arrangement.track(runId), untrack: () => arrangement.untrack(),
    gridEmpty: () => goHome(`The grid is empty: no agent is working or pinned.${rollupNote()} Start one here.`),
    // AC-257: from Overseer's conversation back to the agent it left.
    backToAgent: runId => backToAgent(runId),
    overseerAgentFollow: { on: () => overseerAgentFollow.on, set: on => overseerAgentFollow.set(on) } });
  const gridSurfaces = new (require('./agent-grid-surfaces').AgentGridSurfaces)(context, client, model, outputs, say);
  context.subscriptions.push(gridSurfaces);
  const agentGrid = new CommandCenter(context, model, { ...center.handlers, gridOnly: true, surfaces: gridSurfaces, onMode: undefined, gridEmpty: undefined,
    openComposer: async () => { await arrangement.chatOnly(); center.setMode('composer'); center.composerTarget('agent'); } });
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('overseer.grid', agentGrid));
  centerRef = center;
  const emptyInspection = new (require('./inspection-empty').InspectionEmpty)(context);
  context.subscriptions.push(emptyInspection, vscode.window.registerWebviewPanelSerializer('overseer.inspection', emptyInspection));
  const arrangement = new Arrangement({ context, center, review, grid: agentGrid, empty: emptyInspection, model, client, outputs, log: say });
  // The agent's head (AC-233, AC-264): its review in the middle, Follow or Diffs only. Switching
  // between them while only the chat is shown brings the review in first.
  const head = new AgentHead({ context, client, model, review, log: say, handlers: { ensureShown: runId => arrangement.openReview(runId) } });
  review.head = head;
  // Optional conversation is a tab of this agent's Agent view, never Overseer's chat.
  review.chatChannel = (runId, post) => outputs.bindEmbedded(runId, post);
  // An agent whose folder is gone: its own chat in the Agent view, under the words that say so.
  review.chatInstead = (runId, panel, banner) => {
    let entry, closed = false;
    outputs.attach(runId, panel, { banner }).then(value => { entry = value; if (closed) entry.dispose(); }, error => say('agent chat: ' + error.message));
    return { dispose() { closed = true; entry?.dispose(); } };
  };
  review.onOwnerInput = outputs.onOwnerInput = at => ownerMoved(at);
  review.chatState = runId => outputs.chatState(runId);
  review.rememberChat = (runId, state) => outputs.rememberChat(runId, state);
  const showAgentChat = async runId => {
    const found = review.manager.panelFor(runId);
    if (!found) return;
    await head.setMode(runId, 'chat');
    found.panel.reveal(found.panel.viewColumn, false);
  };
  review.openAgentChat = runId => showAgentChat(runId);
  outputs.column = () => vscode.ViewColumn.Beside;
  center.primaryEditor.register();
  // An ordinary Overseer webview saved by an older build is closed as soon as it is restored:
  // with no serializer at all it would stay as an empty tab. The primary editor opens as on a
  // fresh install.
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('overseer.center', { deserializeWebviewPanel: async panel => panel.dispose() }));
  // The agent the Overseer window shows first (AC-264): the selected one, else the most recent working one, else the most recent.
  const focusedAgent = () => {
    if (selectedRun && model.run(selectedRun)) return selectedRun; // Preserve an explicitly selected Swarm/child actor.
    const archived = new Set(archivedTasks());
    // Overseer's own run is no agent of the list (AC-182).
    const overseer = r => r.id === model.state.overseer?.run_id || (model.state.oversight || {})[r.id]?.role === 'overseer';
    const roots = (model.state.runs || []).filter(r => !r.parent_run_id && !archived.has(r.task_id) && !overseer(r)).sort((a, b) => (ACTIVE.has(b.status) - ACTIVE.has(a.status)) || b.created_ms - a.created_ms);
    return roots[0]?.id;
  };
  // AC-264: the one Overseer layout, this window reopened as the Overseer window (Workspace, ⌥⌘⇧O).
  const overseerWindow = new OverseerWindow({ context, center, arrangement, log: say,
    handlers: { focusedAgent, selectNow: (id, opts) => selectRunNow(id, opts), select: (id, opts) => { selectedRun = id; return selectRun(id, opts); }, backToOverseer: () => backToOverseer() } });
  const standaloneWindows = new (require('./standalone-windows').StandaloneWindows)({ context, center, grid: agentGrid, review, model, arrangement, log: say, viewChanges: () => selectionOperation, chrome: standaloneChrome, outputs });
  // The File window: files opened beside and Overseer's own documents, in VSCodium's real editor.
  const fileWindow = new (require('./file-window').FileWindow)({ context, windows: standaloneWindows, model, log: say });
  standaloneWindows.files = fileWindow; standaloneChrome.files = fileWindow;
  // An extension showing its output channel opens VSCodium's bottom panel over the pieces: the panel
  // closes, and the channel opens as a tab of the File window instead (it keeps following the output).
  context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(editors => {
    const output = editors.find(editor => editor.document.uri.scheme === 'output' && editor.viewColumn === undefined);
    if (!output) return;
    standaloneChrome.closeParts();
    fileWindow.show(output.document, { preserveFocus: true, end: true }).catch(error => say('file window: output: ' + error.message));
  }));
  const capabilitiesPage = new CapabilitiesPage(context, page => fileWindow.show(page));
  if (require('./test-hooks').testHook('OVERSEER_TEST_EDITOR_ROUTES') === '1') context.subscriptions.push(vscode.commands.registerCommand('overseer.test.openInSlot', (file, column) => fileWindow.testOpenInSlot(file, column)));
  // No fixed slot of the standalone app ever holds a plain editor: a click shows a file in the
  // Agent view, and anything else that lands in a slot moves to the File window or a window of its own.
  const standaloneSlots = new (require('./standalone-slots').StandaloneSlots)({ context, model, review, arrangement, log: say, selected: () => arrangement.runId || selectedRun,
    files: fileWindow, queue: step => standaloneWindows.enqueue(step, { propagate: true }), relayout: () => standaloneWindows.fixedLayout() });
  review.slots = standaloneSlots; head.slots = standaloneSlots;
  review.files = fileWindow; head.files = fileWindow; autoUsage.files = fileWindow; mods.files = fileWindow;
  // Standalone: Mods and the other tool panels open in windows of their own, never a slot.
  if (standaloneWindows) { mods.windows = standaloneWindows; voicePack.windows = standaloneWindows; }
  // In the Overseer window Overseer's views take the whole editor area (the owner's layout is their folder window's).
  let needsQueue = Promise.resolve();
  let atOverseer = false; // the last ⌥⌘J went to Overseer's open proposal: the next one moves on
  const nextNeedsYou = async () => {
    // Needs you first; then the agents at their end still to review (AC-254), failed first.
    const list = [...attention(), ...toReview().map(r => ({ run_id: r.id, rank: 5 }))];
    if (!list.length) { vscode.window.setStatusBarMessage('$(check) Nothing needs you', 2500); return; }
    // The most urgent item that is not already open (approvals first, then failures, then reviews).
    const next = list.find(a => (a.overseer ? !atOverseer : a.run_id !== selectedRun)) || list[0];
    atOverseer = !!next.overseer;
    // Overseer's open proposal (AC-242): its conversation, where the proposal waits for a yes.
    if (next.overseer) { await vscode.commands.executeCommand('overseer.talk'); return; }
    await selectRun(next.run_id);
    if (next.rank < 5) await showAgentChat((model.rootRun(model.run(next.run_id)) || model.run(next.run_id)).id);
  };
  // AC-66: "Jump to", in place of "Where am I". Each piece of
  // Overseer, wherever it is (its slot in the main window or its own window), with its icon and its
  // shortcut. The same list is the Overseer app menu's Jump To (standalone/native/coordinator.mjs);
  // ⌥⌘M shows it as a quick pick. No editor groups, no full form.
  const JUMP = [
    { piece: 'hierarchy', icon: 'type-hierarchy', label: 'Hierarchy' },
    { piece: 'chat', icon: 'overseer-mark', label: 'Overseer Chat', key: '⌥⌘O' },
    { piece: 'agentView', icon: 'list-tree', label: 'Agent View' },
    { piece: 'agentChat', icon: 'comment-discussion', label: 'Agent Chat' },
    { piece: 'grid', icon: 'layout', label: 'Agent Grid' },
  ];
  /** The Agent the Agent view shows (or would show): the selected one, as its root agent. */
  const jumpAgent = () => {
    // After a relaunch nothing is selected yet: the Agent view restored in its slot is the one.
    const shown = () => [...(review.manager.panels?.keys?.() || [])].map(session => session.overseer?.runId).find(Boolean);
    const id = standaloneWindows?.roles.has('agentview') ? standaloneWindows.agentViewRun : arrangement.runId || selectedRun || shown();
    const run = id && model.run(id);
    return run ? (model.rootRun?.(run) || run).id : undefined;
  };
  const jumpTo = async piece => {
    if (!JUMP.some(j => j.piece === piece)) return pickJump();
    if (piece === 'hierarchy') {
      await vscode.commands.executeCommand('workbench.view.extension.overseer').then(undefined, () => {});
      return vscode.commands.executeCommand('overseer.agents.focus').then(undefined, () => {});
    }
    if (piece === 'chat') return vscode.commands.executeCommand('overseer.talk');
    // The grid already in its slot only comes forward; otherwise it opens there (or its own window comes forward).
    if (piece === 'grid' && agentGrid.panel && standaloneWindows?.gridInMain()) { agentGrid.setMode('grid'); return agentGrid.panel.reveal(agentGrid.panel.viewColumn, false); }
    if (piece === 'grid') return queueViewChange(async () => { const panel = await arrangement.placeGrid({ preserveFocus: false }); agentGrid.setMode('grid'); if (panel && !standaloneWindows?.roles.has('grid')) panel.reveal(panel.viewColumn, false); });
    const id = jumpAgent();
    // No Agent to show: the Agent view is an empty New agent view; the composer starts one.
    if (!id) return vscode.commands.executeCommand('overseer.newAgent');
    if (piece === 'agentChat') {
      if (standaloneWindows?.chatShows(id)) return standaloneWindows.request('focus', { role: 'agentchat' }).catch(() => showAgentChat(id));
      if (!review.manager.panelFor(id)) await selectRun(id);
      return showAgentChat(id);
    }
    if (standaloneWindows?.agentViewShows(id)) return standaloneWindows.request('focus', { role: 'agentview' }).catch(error => say('Jump to: ' + error.message));
    if (!review.manager.panelFor(id)) await selectRun(id);
    const found = review.manager.panelFor(id);
    if (found) found.panel.reveal(found.panel.viewColumn, false);
  };
  const pickJump = async () => {
    const agent = jumpAgent() && model.run(jumpAgent());
    // Plain words: the label, the agent it shows, and the shortcut.
    const items = JUMP.map(j => ({ label: `$(${j.icon}) ${j.label}`, piece: j.piece,
      description: [(j.piece === 'agentView' || j.piece === 'agentChat') && agent ? agent.title || 'Agent' : '', j.key].filter(Boolean).join(' · ') }));
    const pick = await vscode.window.showQuickPick(items, { title: 'Jump To', placeHolder: 'Jump to an Overseer window', matchOnDescription: true });
    if (pick) await jumpTo(pick.piece);
  };
  // AC-107, AC-227: Talk to Overseer is home, the one view for talking to Overseer (typed or, with
  // Voice Mode on, spoken). Nothing docks below any more; this keeps Overseer's own run hidden and
  // relays what is typed in its chat, and carries out the actions the daemon asks the UI for.
  const overseerChat = new OverseerChat({ context, client, model, outputs, setPinned, log: say });
  // G6: the merge and pull-request confirmation, with the commit message and how it lands.
  const mergeDialog = new MergeDialog({ context, client, model, log: say });
  context.subscriptions.push(mergeDialog);
  const pullRequests = new PullRequests(client, model, say);
  pullRequests.dialog = mergeDialog;
  // AC-232, AC-243: the Merge button, its one confirmation, Cancel merge, and the local merge for a
  // repository with no GitHub remote. Chats read it through the model (run-feed.js), the review through its host.
  const landing = new Landing(client, model, { pickAgent: (...a) => pickAgent(...a), hasWorktree: r => hasWorktree(r), log: say, dialog: mergeDialog,
    notice: (runId, text) => { outputs.notice?.(runId, text); center.notice?.(runId, text); }, onMerged: runId => markReviewed(runId),
    // The agent's chat in view already says it and offers Clean up: no toast over its reply box.
    chatShows: runId => !!center.panel?.visible && center.mode === 'chat' && center.chatRun === runId });
  model.landing = landing; pullRequests.landing = landing;
  landing.onDidChange(runId => { model.emitter.fire(); review.landingChanged?.(runId); });
  const newTaskPanel = new NewTaskPanel(context, client, model, { selectRun: (...a) => selectRun(...a), launcher });
  // The full form is a window of its own (the standalone app's windows), from its first open.
  newTaskPanel.windows = standaloneWindows;
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('overseer.newTask', newTaskPanel));
  // Voice Mode (Gate R): the voice view, its status bar item and toasts; the daemon listens.
  const voice = new Voice(context, client, { selectRun: (...a) => selectRun(...a), view: () => center.panel, showHome: () => goHome(), place: (...a) => loopPlace(...a) });
  // The voice mark on targeted agents (side bar and grid) and home's voice strip follow it.
  voiceTargeted = () => voice.targeted;
  center.voiceSource = voice;
  agentGrid.voiceSource = voice;
  voice.onChange(what => { if (what === 'targets') agents.refresh(); center.pushVoice(); agentGrid.pushVoice(); });
  // Agents started by voice take the composer's remembered choices and this window's workspace
  // trust (AC-168): sent to the daemon on connect and whenever the composer remembers new ones.
  const sendStartDefaults = () => {
    const d = launcher.defaults();
    client.request('voice.set', { start_defaults: { harness: d.harness || '', profile_id: d.harness === 'generic' ? '' : d.account || '', model: d.model || '', workspace_mode: d.mode === 'current' ? 'current' : 'worktree', trusted: vscode.workspace.isTrusted } }).catch(() => {});
  };
  client.on('connected', sendStartDefaults);
  const rememberDefaults = launcher.saveDefaults.bind(launcher);
  launcher.saveDefaults = async d => { const r = await rememberDefaults(d); sendStartDefaults(); return r; };
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(sendStartDefaults));
  // An agent dragged from the side bar into the editor opens its chat there (AC-71): a read-only
  // virtual file per agent (overseer-chat:/<run id>/<title>.overseer-chat) shown by a custom editor.
  context.subscriptions.push(
    vscode.workspace.registerFileSystemProvider('overseer-chat', chatFileSystem(), { isReadonly: true, isCaseSensitive: true }),
    vscode.window.registerCustomEditorProvider('overseer.chatEditor', outputs.chatEditorProvider(), { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false }));
  context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('overseer.output', outputs),
    agentsView.onDidExpandElement(e => agents.setCollapsed(e.element, false)),
    agentsView.onDidCollapseElement(e => agents.setCollapsed(e.element, true)));
  // AC-264: one button for the Overseer layout, beside Overseer's own item.
  const workspaceButton = vscode.window.createStatusBarItem('overseer.workspace', vscode.StatusBarAlignment.Left, 49);
  workspaceButton.name = 'Overseer Workspace';
  const updateWorkspaceButton = () => {
    // The standalone app is always the Overseer window, with no other layout to go back to:
    // its button is Workspace and, like ⌥⌘⇧O, shows the Overseer layout in place.
    workspaceButton.text = '$(layout) Workspace';
    workspaceButton.tooltip = 'Show the Overseer layout: your agents on the left, the review in the middle, Overseer on the right (⌥⌘⇧O)';
    workspaceButton.command = 'overseer.openWorkspace';
    workspaceButton.show();
  };
  updateWorkspaceButton();
  context.subscriptions.push(workspaceButton);
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'overseer.refresh';
  context.subscriptions.push(agentsView, accountsView, status, { dispose: () => client.dispose() });

  const updateStatus = () => {
    const active = model.activeRuns().length;
    const needs = client.connected ? attention().length : 0;
    status.text = client.connected ? `$(overseer-mark) Overseer${devLabel} ${active} active${needs ? `  $(bell-dot) ${needs}` : ''}` : client.stopped ? '$(circle-slash) Overseer stopped' : '$(debug-disconnect) Overseer disconnected';
    status.tooltip = client.connected ? `${active} agent${active === 1 ? '' : 's'} running${needs ? ` · ${needs} need${needs === 1 ? 's' : ''} you` : ''}\nAgents keep running when this window closes.\nClick to open the Overseer view.` : client.stopped ? 'Agents and daemon were stopped. Click to start the daemon again.' : 'Reconnecting to overseerd…';
    status.command = client.stopped && !client.connected ? 'overseer.startDaemon' : 'overseer.openCenter';
    if (pin && !client.connected && !client.refusal) { status.text = `$(debug-disconnect) Overseer${devLabel} not running`; status.tooltip = client.notRunning(); }
    if (client.refusal) { status.text = '$(error) Overseer refused a dev daemon'; status.tooltip = client.refusal; status.command = 'overseer.showLog'; }
    status.show();
    vscode.commands.executeCommand('setContext', 'overseer.connected', client.connected);
  };
  model.onDidChange(updateStatus);
  // The Needs-you count on the Overseer activity icon (AC-70).
  model.onDidChange(() => { const n = client.connected ? attention().length : 0; agentsView.badge = n ? { value: n, tooltip: `${n} need${n === 1 ? 's' : ''} you` } : undefined; });
  // The Agents view's own header says what is left to review (AC-254); a review open on screen as
  // its agent finishes counts as reviewed.
  model.onDidChange(() => {
    for (const [session, panel] of review.manager?.panels || []) {
      const run = session.overseer?.runId && model.run(session.overseer.runId);
      if (run && panel.visible && Rollup.unreviewed(run, reviewed)) markReviewed(run.id);
    }
    agentsView.description = agentsDescription();
  });
  model.onDidChange(() => { autoArchive().catch(() => {}); });
  client.on('connected', () => { model.refresh(); updateStatus(); });
  client.on('disconnected', () => { model.error = 'daemon connection lost; reconnecting'; model.emitter.fire(); updateStatus(); });
  client.on('unreachable', message => { model.error = message; model.emitter.fire(); updateStatus(); vscode.window.showWarningMessage(`Overseer: ${message}`); });
  client.on('refused', message => { model.error = message; model.emitter.fire(); updateStatus(); });
  client.on('stopped', () => { model.error = 'agents and daemon stopped (Overseer: Start Daemon to restart)'; model.emitter.fire(); updateStatus(); });
  // Accounts created, removed or signed out elsewhere (overseerd ctl, another window) show up here too.
  const accountUsage = new AccountUsage(client, model);
  let accountsTimer;
  const usageTimer = setInterval(() => {
    if (client.connected && vscode.window.state.focused) accountsSoon();
  }, 5 * 60 * 1000);
  context.subscriptions.push({ dispose() { clearInterval(usageTimer); clearTimeout(accountsTimer); } });
  const accountsSoon = () => { clearTimeout(accountsTimer); accountsTimer = setTimeout(() => refreshAccounts().catch(() => {}), 400); };
  let accountsSeen = Date.now();
  context.subscriptions.push(vscode.window.onDidChangeWindowState(w => { if (w.focused && Date.now() - accountsSeen > 30000) { accountsSeen = Date.now(); accountsSoon(); } }));
  // The window's Notices (notice-center.js): the daemon's events read into one list
  // that the agents' chats and Overseer's chat show as Notice cards.
  require('./notice-center').center.attach({ client, model });
  // Output and tool events do not change the daemon's state summary; streaming skips the refresh.
  const STREAM_ONLY = new Set(['output', 'tool', 'tool_result']);
  // A permission or question is the agent's Notice card (and Needs you); away from Overseer the
  // daemon posts the Mac banner (AC-240). No VSCodium pop-up about an agent.
  client.on('event', event => {
    if (!STREAM_ONLY.has(event.kind)) model.scheduleRefresh();
    // A switch, a move or a setting changes what each account says (AC-313, AC-324).
    if (event.kind === 'profile' || event.kind === 'usage' || event.kind === 'account_groups' || (event.kind === 'harness_install' && !event.run_id)) accountsSoon();
  });

  const requireTrust = () => {
    if (!vscode.workspace.isTrusted) throw new Error('Overseer only launches or controls agents in a trusted workspace.');
  };
  const guard = fn => async (...args) => {
    try { return await fn(...args); } catch (error) { vscode.window.showErrorMessage(`Overseer: ${Plain.plain(error.message, 300)}`); say('error: ' + (error.stack || error.message)); }
  };
  // A row button (Archive, Stop, Pin and the rest) clicked after the Hierarchy's rows moved or went
  // away, with the pointer not moved since, does nothing: the second click of
  // a double click where an archived or stopped agent's row was would act on the agent that moved
  // there. Moving, then clicking, acts as ever. The main process watches the pointer (row-guard.js).
  const rowGuard = new RowGuard((method, args) => standaloneWindows.request(method, args));
  context.subscriptions.push(agents.onDidMoveRows(() => rowGuard.rowsMoved()));
  const rowButton = fn => async (arg, ...rest) => {
    if (arg?.item instanceof vscode.TreeItem && !(await rowGuard.allows())) { say('hierarchy: a row button was clicked after the rows moved, before the pointer did; nothing was done'); return undefined; }
    return fn(arg, ...rest);
  };
  const runArg = arg => (typeof arg === 'string' ? arg : arg?.run?.id || arg?.swarmMemberRunId ||
    arg?.worker?.overseer_run_id) || selectedRun;
  // Unfinished features stay hidden until their setting is on (AC-204); a command run anyway says so.
  const whenOn = (feature, fn) => async (...args) => {
    if (!features.enabled(vscode, feature)) { vscode.window.showInformationMessage(features.offMessage(feature)); return undefined; }
    return fn(...args);
  };
  async function swarmId(arg, statuses) {
    if (arg?.swarm?.id) return arg.swarm.id;
    if (typeof arg === 'string') return arg;
    await model.refresh(true);
    const choices = model.swarms.filter(run => statuses.includes(run.status))
      .map(run => ({ id: run.id, label: run.category, description: run.status }));
    if (!choices.length) { vscode.window.showInformationMessage('No Swarm run is available for this action.'); return undefined; }
    return (await vscode.window.showQuickPick(choices, { title: 'Choose a Swarm' }))?.id;
  }

  const gridHasAgents = () => (model.state.runs || []).some(r => !r.parent_run_id && (ACTIVE.has(r.status) || r.queue?.paused && r.queue?.messages?.length)) || pinned().length > 0;
  /** The rollup (AC-255) for a one-line note where the grid would be: " Of the rest: 6 to review · 3 reviewed." */
  const rollupNote = () => { const t = Rollup.text({ ...rollup(), working: 0, needs: 0 }); return t ? ` Of the rest: ${t}.` : ''; };
  /** The home view: the composer alone in the middle, with an optional one-line note. In the Overseer
   *  window home is the right panel: the review stays in the middle (AC-264). */
  async function goHome(note) {
    if (center.panel && arrangement.current === 'split') await center.open({ column: center.panel.viewColumn });
    else await arrangement.chatOnly();
    center.setMode('composer');
    if (note) center.panel?.webview.postMessage({ type: 'notice', scope: 'composer', kind: 'info', message: note });
  }

  /** Opens an agent from a card, a request's stage or Needs you (AC-226, AC-227): its chat, with
   *  its review beside it when it has changes; `work` asks for the finished work (the review). */
  async function openAgent(runId, { work, from } = {}) {
    const run = model.run(runId) || (await model.refresh(), model.run(runId));
    if (!run) return;
    // From Overseer's conversation (AC-257): the agent's head opens beside it and the conversation
    // keeps its tab; the agent's chat is one click away (the side bar, ⌥⌘U after it). A Needs-you
    // item is there to be answered, which takes the agent's chat, as before.
    const fromConversation = center.mode === 'composer' && from !== 'needs';
    if (work && !ACTIVE.has(run.status)) { await showWork(run.id); return; }
    if (fromConversation) {
      try {
        await selectRun(run.id);
        // The conversation's way back to the agent beside it.
        center.headAgent({ runId: run.id, title: agentTitle(run) });
      }
      catch (error) { say('open agent: ' + (error.stack || error.message)); throw error; }
      return;
    }
    await selectRun(run.id);
    if (from === 'needs') await showAgentChat(run.id);
  }

  /** The finished work: the review when the agent changed files, else its chat. */
  async function showWork(runId, { automatic = false } = {}) {
    const run = model.run(runId);
    if (!run) return;
    let files = 0;
    try { files = (await client.request('workspace.changes', { workspace_id: run.workspace_id })).files || 0; } catch { /* removed worktree */ }
    if (files) { selectedRun = runId; head.select(runId).catch(() => {}); await arrangement.openReview(runId); await head.focus(runId); }
    else await selectRun(runId, { automatic });
  }

  // Overseer moves the owner around VS Code (AC-226): Look actions the daemon carried out and asks
  // the UI to show. Only the window the owner is in acts (the last one focused).
  context.subscriptions.push(vscode.window.onDidChangeWindowState(w => { if (w.focused) context.globalState.update('overseer.lastWindow', vscode.env.sessionId); }));
  if (vscode.window.state.focused) context.globalState.update('overseer.lastWindow', vscode.env.sessionId);
  const ownerIsHere = () => vscode.window.state.focused || [undefined, vscode.env.sessionId].includes(context.globalState.get('overseer.lastWindow'));
  async function lookAction(event) {
    const p = event.payload || {}, runId = event.run_id;
    if (!runId || !ownerIsHere()) return;
    say(`overseer: ${p.action} ${runId}`);
    // The owner asked Overseer to show it. A newer click of the owner's still wins.
    if (p.action === 'focus') { await selectRun(runId, { automatic: true }); return; }
    if (p.action === 'open_review') { selectedRun = runId; await arrangement.openReview(runId); await head.focus(runId); return; }
    if (p.action === 'show_work') { await showWork(runId, { automatic: true }); return; }
    if (p.action === 'open_file' && p.path) {
      if (await standaloneSlots.show(p.path, { from: 'diffs' }).catch(() => false)) return;
      // A path outside every agent's worktree: the File window.
      await fileWindow.show(p.path);
      return;
    }
    if (p.action === 'open_worktree' && p.path) {
      // The agent's worktree, in place (no new window): Find File over it, opening in its Agent view.
      await findFiles.findIn(runId);
    }
  }
  /**
   * Shows a file of an agent's worktree in that agent's Agent view, in Code unless `view` says Diffs.
   * Find File opens every file through here.
   */
  async function openAgentFile({ runId, path: rel, view = 'follow' }) {
    const panel = review.manager.panelFor(runId)?.panel;
    const there = panel?.visible && head.modeFor(runId) === view;
    if (!there) await selectRun(runId, { workView: view });

    const shown = await standaloneSlots.show(rel, { runId, from: view });
    if (!shown) throw new Error(`${rel} could not be shown: open its agent first.`);
  }
  /** An agent's file, `{ runId, path }` (relative to its worktree), or an absolute `{ path }`. */
  function besidePath({ runId, path: file }) {
    if (!file) throw new Error('No file to open beside.');
    if (require('path').isAbsolute(file)) return file;

    const run = model.run(runId);
    const root = run && model.workspace?.(run.workspace_id)?.path;
    if (!root) throw new Error(`${file} could not be opened beside: its agent has no worktree.`);
    return require('path').join(root, file);
  }
  /** The agent whose Code or Diffs the owner is in, if any. */
  function codeInView() {
    const [session] = [...review.manager.panels].find(([, panel]) => panel.active) || [];
    const runId = session?.overseer?.runId;
    const view = runId && head.modeFor(runId);
    return ['follow', 'diffs'].includes(view) ? { runId, view } : undefined;
  }
  const findFiles = new (require('./find-files').FindFiles)({ model, viewed: () => arrangement.runId || selectedRun, inView: codeInView, open: file => guard(openAgentFile)(file),
    beside: file => vscode.commands.executeCommand('overseer.files.openBeside', file) });

  // An agent whose work moves to a successor (another account, a local model) is still that
  // agent: the one shown when it moves stays shown as the run that has it now, eye on or off.
  client.on('event', event => {
    const p = event?.payload || {};
    if (event?.kind !== 'handoff' || !p.successor || event.run_id !== p.predecessor || selectedRun !== p.predecessor) return;
    // A local move is one thread whenever it is read; any other successor only as it happens.
    if (p.one_thread !== true && !overseerAgentFollow.isNew(event)) return;
    (async () => {
      for (let i = 0; i < 20 && !model.run(p.successor); i++) { await model.refresh(); if (!model.run(p.successor)) await new Promise(r => setTimeout(r, 150)); }
      // Decided in its turn of the queue: an Agent the owner picked meanwhile stays.
      await queueViewChange(() => model.run(p.successor) && selectedRun === p.predecessor ? selectRunNow(p.successor, { reveal: false, focusHead: false }) : undefined);
    })().catch(e => say('successor: ' + e.message));
  });
  // Look actions act only on events newer than the app's start, never on the replayed log.
  const lookActions = new (require('./look-actions').LookActions)();
  client.on('replayed', replayed => lookActions.started(replayed?.cursor));
  client.on('event', event => {
    if (event?.kind !== 'overseer_action') return;
    if (lookActions.wanted(event)) lookAction(event).catch(e => say('overseer look: ' + e.message));
  });
  // "Follow Overseer's agents" on: the Agent view shows the agent Overseer last started or sent a
  // turn to. The keyboard stays where it is.
  async function showOverseerAgent(runId) {
    for (let i = 0; i < 20 && !model.run(runId); i++) { await model.refresh(); if (!model.run(runId)) await new Promise(r => setTimeout(r, 150)); }
    if (model.run(runId)) await selectRun(runId, { automatic: true, focusHead: false });
  }
  client.on('replayed', replayed => overseerAgentFollow.started(replayed?.cursor));
  client.on('event', event => {
    const runId = overseerAgentFollow.actedOn(event);
    if (runId && overseerAgentFollow.on && ownerIsHere()) showOverseerAgent(runId).catch(e => say('follow Overseer\'s agents: ' + e.message));
  });
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (e.affectsConfiguration(`overseer.${FOLLOW_OVERSEER_AGENTS}`)) center.followOverseerAgents(overseerAgentFollow.on);
  }));
  // A repository added to Overseer's projects, by any caller (repo_added) or by Overseer chat (its
  // add_repo action): the composer's repository list offers it now. The Hierarchy's folder comes
  // with the model's refresh on every event.
  client.on('event', event => {
    if (event?.kind === 'repo_added' || (event?.kind === 'overseer_action' && event.payload?.action === 'add_repo')) center.pushComposerData().catch(e => say('repo added: ' + e.message));
  });

  let viewRequests = 0; // Each requested view change; a newer one ends an earlier one's focus hold (AC-79).
  /** Keep asynchronous view changes in the order the owner requested them. */
  function queueViewChange(operation) {
    viewRequests++;
    // A standalone window operation in flight (an Agent still moving to its own window) finishes
    // first: a selection arranged beside it took that Agent's group for the inspection pane.
    const next = selectionOperation.catch(() => undefined).then(() => { try { return standaloneWindows?.settled(); } catch { return undefined; } }).then(operation);
    selectionOperation = next;
    return next;
  }

  let agentRequests = 0; // Each Agent the owner asked to see: only the newest is shown.
  /**
   * Shows an Agent in the Agent view; Overseer chat stays as it is. The newest request wins: an
   * older one still waiting its turn is skipped. The queue waits until the view is on screen; the
   * promise returned waits until it has loaded.
   */
  function selectRun(runId, options = {}) {
    const request = options.automatic ? agentRequests : ++agentRequests;
    let view;
    const shown = queueViewChange(async () => {
      if (request === agentRequests) view = await selectRunNow(runId, options);
    });
    return shown.then(() => view?.loaded);
  }

  async function selectRunNow(runId, { follow, reveal = true, force = true, workView = 'chat', focusHead = true } = {}) {
    const picked = model.run(runId) || (await model.refresh(), model.run(runId));
    if (!picked) { await arrangement.gone(runId); return undefined; }
    selectedRun = runId;
    head.remember(runId, workView);
    // Opening an agent at its end opens its review when it has changes (Gate K): it is reviewed (AC-254).
    // Opening one of its child agents is not: the parent stays in To review until it is opened itself.
    if (!picked.parent_run_id && !ACTIVE.has(picked.status)) markReviewed(picked.id);
    context.workspaceState.update('overseer.selectedRun', runId);
    // The head knows the selected agent's worktree (AC-233).
    head.select(runId).catch(error => say('head: ' + error.message));
    const view = await arrangement.show(runId, { follow, force });
    say(`selected ${runId} (${arrangement.current})`);
    center.headAgent({ runId: picked.id, title: agentTitle(picked) });
    if (focusHead) await head.focus(runId);
    if (reveal) revealInTree(runId);
    model.emitter.fire();
    return view;
  }

  // AC-257: Overseer's conversation and the agent's head are one action apart. Going to the
  // conversation leaves the agent's review as it is (open beside, in Follow or Diffs only);
  // going back focuses the head again.
  let leftAgent; // The agent the owner left for the conversation.
  async function backToOverseer() {
    const run = (head.runId && model.run(head.runId)) || (selectedRun && model.run(selectedRun));
    if (run) leftAgent = run.id;
    // Its own slot, whatever the Agent view shows: closed, it opens again beside it.
    if (!center.panel && arrangement.defaultWorkspace) await arrangement.chatOnly();
    else await center.open({ column: center.panel?.viewColumn || vscode.ViewColumn.One });
    if (center.aside) center.setAside(false);
    center.setMode('composer');
    await center.focus('composer');
    if (run) center.headAgent({ runId: run.id, title: agentTitle(run) });
    say(`back to Overseer's conversation${run ? ` (from ${run.id})` : ''}`);
  }
  async function backToAgent(runId) {
    const id = runId || leftAgent || head.runId || selectedRun;
    const run = id && model.run(id);
    if (!run) { vscode.window.showInformationMessage('No agent to go back to: open one from the side bar or the conversation.'); return; }
    leftAgent = undefined;
    // Its head is still open: straight back there. Closed meanwhile: opened again where it was left.
    if (!(await head.focus(run.id))) await selectRun(run.id);
    say(`back to the agent ${run.id}`);
  }
  // AC-252: the zero-friction loop. Follow an agent (its review in Follow, beside the conversation),
  // and the spoken forms' places: "open Overseer", "follow <agent>", "manual edit", "back to follow".
  async function chooseAgent(title) {
    await model.refresh();
    const roots = (model.state.runs || []).filter(r => !r.parent_run_id).sort((a, b) => (ACTIVE.has(b.status) - ACTIVE.has(a.status)) || b.created_ms - a.created_ms);
    return vscode.window.showQuickPick(roots.map(r => { const t = model.task(r.task_id); const p = r.profile_id && model.profile(r.profile_id);
      return { label: `$(${{ waiting_for_user: 'bell-dot', running: 'sync', starting: 'sync', queued: 'clock', completed: 'check', failed: 'error', interrupted: 'circle-slash' }[r.status] || 'circle'}) ${t?.title || r.title}`,
        description: [path.basename(t?.repo_root || ''), p?.name].filter(Boolean).join(' · '), detail: undefined, run: r }; }), { title, matchOnDescription: true, placeHolder: 'Search agents' });
  }
  async function followAgent(runId) {
    const run = runId && (model.run(runId) || (await model.refresh(), model.run(runId)));
    if (!run) { vscode.window.showInformationMessage('No agent to follow: open one first (⌥⌘A).'); return; }
    head.remember(run.id, 'follow');
    await selectRun(run.id, { workView: 'follow' });
    await head.follow(run.id);
    say(`following ${run.id}`);
  }
  async function loopPlace(place, m = {}) {
    if (!ownerIsHere()) return;
    if (place === 'overseer') {
      await backToOverseer(); return;
    }
    const current = head.runId || selectedRun;
    if (place === 'follow') return m.run ? followAgent(m.run) : head.follow(current);
    if (place === 'manual_edit') return head.manualEdit(m.run || current);
  }

  /** One key for both ways (⌥⌘U): in the conversation, back to the agent; anywhere else, to the conversation. */
  async function switchAgentOverseer() {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const inConversation = !!tab?.input?.viewType?.endsWith('overseer.center') && center.mode === 'composer';
    if (inConversation) await backToAgent(); else await backToOverseer();
  }

  /** Marks the agent in the side bar without taking focus. VS Code places a reveal only on rows the
   * view has loaded: otherwise it does nothing (it logs, and the promise still resolves). At startup
   * the view can still hold the rows it loaded before the first state (the standalone app shows it
   * that early), and resolving a Swarm row can read its folder cold. So the reveal waits for the
   * list's pending redraw, checks that the row did get selected, and if not, tries again when the
   * view next loads rows. */
  function revealInTree(runId) {
    const revision = ++treeRevealRevision;
    const current = () => revision === treeRevealRevision && selectedRun === runId && agentsView.visible;
    treeRevealWait?.dispose(); treeRevealWait = undefined;
    const failed = error => say(`agents: showing ${runId} in the Agents view failed: ${error.message}`);
    let tries = 0;
    const attempt = async () => {
      if (!current()) return;
      const loads = agents.loads;
      const node = await agents.resolveNodeFor(runId, current);
      // The list's redraw (the first state, or a Swarm folder that resolving had to read) goes first.
      if (node && current()) await agents.drawn();
      if (!node || !current()) return;
      await agentsView.reveal(node, { select: true, focus: false, expand: false });
      if (!current() || agentsView.selection.some(shown => shown.item?.id === node.item.id)) return;
      if (++tries >= 5) { say(`agents: ${runId} is not shown in the Agents view after ${tries} tries`); return; }
      if (agents.loads !== loads) return attempt(); // the view loaded rows meanwhile
      say(`agents: ${runId} is not in the Agents view's rows yet; trying again when it loads more`);
      treeRevealWait = agents.onDidLoad(() => {
        treeRevealWait.dispose(); treeRevealWait = undefined;
        attempt().catch(failed);
      });
    };
    attempt().catch(failed);
  }

  /** Dragging an agent row into the editor area opens its chat there (AC-71). */
  function agentDrag() {
    return {
      dragMimeTypes: ['text/uri-list', 'application/vnd.code.tree.overseer.agents'],
      dropMimeTypes: [],
      handleDrag(source, data) {
        const runs = source.map(n => n.run?.id).filter(Boolean);
        if (!runs.length) return;
        data.set('text/uri-list', new vscode.DataTransferItem(runs.map(id => chatUri(id).toString()).join('\r\n')));
      },
    };
  }

  /** The task an agent row (or run id) stands for. */
  function agentTask(arg) {
    // From a key press in the side bar there is no argument: use the focused row.
    const node = arg || agentsView.selection?.[0];
    if (node?.task) return node.task;
    const run = model.run(typeof node === 'string' ? node : node?.run?.id || runArg(node));
    return run && model.task((model.rootRun(run) || run).task_id);
  }

  /** Filters the side bar's agents list (AC-69). */
  function setAgentFilter(filter) {
    agents.filter = filter;
    // The rows first (the list paces its changes to VS Code's 200 ms window), then the count.
    agents.refresh();
    // The match count sits beside the view title (not the debounced tree message).
    // Matches in the list shown (and in the Archived group when its setting is on).
    // How many agents the list shows, said in the search field while a search or a filter is on.
    const narrowed = filter || agents.statusFilter !== 'all';
    const shown = narrowed ? agents.visibleTasks().length : 0;
    // The count is said beside the Agents title (the side bar has no search field) and in the search box.
    searchView.setCount(narrowed ? `${shown} ${filter ? `match${shown === 1 ? '' : 'es'}` : `agent${shown === 1 ? '' : 's'}`}` : '');
    agentsView.description = agentsDescription();
    vscode.commands.executeCommand('setContext', 'overseer.agentsFiltered', !!filter);
    // An empty list says why: a search (overseer.agentsFiltered), a filter
    // (which one), or both, each with its way back; "No agents yet" only with neither on.
    vscode.commands.executeCommand('setContext', 'overseer.agentsFilter', agents.statusFilter);
    vscode.commands.executeCommand('setContext', 'overseer.agentsNarrowed', !!narrowed);
    // Keep the selected agent in view (and selected) when the list changes shape.
    if (selectedRun && (!filter || filter.taskIds.has(model.run(selectedRun)?.task_id))) setTimeout(() => revealInTree(selectedRun), 150);
  }

  /** Search agents by title, prompt, message text, file, repository, account or status (daemon search). */
  let searchSeq = 0;
  /** Filters the Agents list: titles at once plus the daemon's matches (messages, files, repository, account, status). */
  async function runAgentSearch(q) {
    const mine = ++searchSeq;
    if (!q) { setAgentFilter(undefined); return; }
    const lower = q.toLowerCase();
    const local = (model.state.tasks || []).filter(t => (t.title || '').toLowerCase().includes(lower)).map(t => t.id);
    const ids = await search(q);
    if (mine === searchSeq) setAgentFilter({ query: q, taskIds: new Set([...local, ...ids]) });
  }
  /** Search Agents (⌥⌘F, the Agents view's search button, command palette): VS Code's input box. */
  async function searchAgents() { searchView.open(); }
  /** Beside the Agents title: what a search or filter shows ("“beta” · 1 match"), else what is left to review. */
  function agentsDescription() {
    if (searchView.count) return [agents.filter?.query && `“${agents.filter.query}”`, agents.statusFilter !== 'all' ? FILTER_LABELS[agents.statusFilter] : '', searchView.count].filter(Boolean).join(' · ');
    return client.connected ? Rollup.reviewText(rollup()) : '';
  }

  /** Read-only, empty files: the custom editor shows the chat instead of their content. */
  function chatFileSystem() {
    const emitter = new vscode.EventEmitter();
    const deny = () => { throw vscode.FileSystemError.NoPermissions('Overseer chats are read-only'); };
    return {
      onDidChangeFile: emitter.event,
      watch: () => new vscode.Disposable(() => {}),
      stat: uri => ({ type: uri.path.endsWith('.overseer-chat') ? vscode.FileType.File : vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0, permissions: vscode.FilePermission.Readonly }),
      readDirectory: () => [], readFile: () => new Uint8Array(), createDirectory: deny, writeFile: deny, delete: deny, rename: deny,
    };
  }

  /** A virtual document for an agent's chat: dropping an agent in the editor opens it (AC-71). */
  function chatUri(runId) {
    const run = model.run(runId);
    const title = (run?.title || 'agent').replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60);
    return vscode.Uri.from({ scheme: 'overseer-chat', path: `/${runId}/${title}.overseer-chat` });
  }

  async function newTask() {
    requireTrust();
    await model.refresh();
    // Repository
    const folders = vscode.workspace.workspaceFolders || [];
    const roots = [...new Set((await Promise.all(folders.map(f => gitRoot(f.uri.fsPath)))).filter(Boolean))];
    const repoPick = await vscode.window.showQuickPick([...roots.map(r => ({ label: path.basename(r), description: r, root: r })), { label: '$(folder) Choose repository…', browse: true }], { title: 'New agent: repository' });
    if (!repoPick) return;
    let repo = repoPick.root;
    if (repoPick.browse) {
      const uri = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: 'Repository for the agent' });
      if (!uri) return;
      repo = await gitRoot(uri[0].fsPath);
      if (!repo) throw new Error('That folder is not in a Git repository.');
    }
    // Harness
    const harnesses = await client.request('harness.list');
    // Harnesses by name (AC-245), never their ids.
    const NAME = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', generic: 'Program' };
    const hPick = await vscode.window.showQuickPick(harnesses.map(h => ({ label: NAME[h.harness] || Plain.harness(h.harness), description: h.installed ? (h.version || 'installed') : 'not installed', detail: `Sub-agents: ${String(h.capabilities.children || 'unknown').replace(/_/g, ' ')}`, h })), { title: 'New agent: harness' });
    if (!hPick) return;
    const harness = hPick.h.harness;
    if (!hPick.h.installed) throw new Error(`${hPick.label} is not installed.`);
    // Account profile
    let profileId, program, args = [];
    if (harness === 'generic') {
      program = await vscode.window.showInputBox({ title: 'Executable path', prompt: 'Absolute path of the program to run (no shell).', validateInput: v => path.isAbsolute(v) ? undefined : 'Use an absolute path' });
      if (!program) return;
      const argText = await vscode.window.showInputBox({ title: 'Arguments (JSON array of strings)', value: '[]', validateInput: v => { try { const a = JSON.parse(v); return Array.isArray(a) && a.every(x => typeof x === 'string') ? undefined : 'Must be a JSON array of strings'; } catch { return 'Must be a JSON array of strings'; } } });
      if (argText === undefined) return;
      args = JSON.parse(argText);
    } else {
      // Only accounts whose provider this harness accepts (docs/rfcs/account-governance.md).
      await refreshAccounts();
      const compatible = (model.accounts || []).filter(a => (a.harnesses || []).includes(harness));
      const statuses = compatible.map(a => model.profileStatus.get(a.id));
      const pPick = await vscode.window.showQuickPick(compatible.map((a, i) => ({ label: a.name, description: `${statuses[i]?.logged_in ? 'signed in' : 'not signed in'}${a.account?.email ? ' · ' + a.account.short : statuses[i]?.identity?.plan ? ' · ' + statuses[i].identity.plan : ''} · ${a.kind === 'follows-app' ? 'follows the desktop app (can change)' : 'fixed account'}`, detail: statuses[i]?.detail, p: model.profile(a.id) || { id: a.id, name: a.name }, ok: statuses[i]?.logged_in })),
        { title: `New agent: account for ${hPick.label} (only compatible accounts; account login only, no API keys)` });
      if (!pPick) return;
      if (!pPick.ok) {
        const choice = await vscode.window.showWarningMessage(`${pPick.p.name} is not signed in.`, 'Sign In', 'Launch anyway');
        if (choice === 'Sign In') { await signIn(pPick.p.id); return; }
        if (choice !== 'Launch anyway') return;
      }
      profileId = pPick.p.id;
    }
    // Workspace mode
    // Local or Worktree, as in the composer: the repository's last choice first.
    const lastMode = WorkspaceChoice.forRepo(launcher.defaults(), repo);
    const mode = await vscode.window.showQuickPick([...WorkspaceChoice.ORDER].sort((a, b) => (b === lastMode) - (a === lastMode)).map(m => (
      { label: `$(${WorkspaceChoice.CHOICES[m].icon}) ${WorkspaceChoice.CHOICES[m].label}`, description: [m === 'worktree' ? 'default' : '', m === lastMode ? 'last used here' : ''].filter(Boolean).join(' · '), detail: WorkspaceChoice.CHOICES[m].detail + '.', mode: m })), { title: 'New agent: Local or Worktree' });
    if (!mode) return;
    let targetRef;
    if (mode.mode === 'worktree') {
      const info = await client.request('repo.inspect', { path: repo });
      const refPick = await vscode.window.showQuickPick([{ label: `HEAD (${info.branch || 'detached'})`, ref: '' }, ...info.branches.map(b => ({ label: b, ref: b }))], { title: 'Start the worktree from…' });
      if (!refPick) return;
      targetRef = refPick.ref || undefined;
    }
    const unsaved = vscode.workspace.textDocuments.filter(d => d.isDirty && d.uri.scheme === 'file' && !path.relative(repo, d.uri.fsPath).startsWith('..'));
    if (mode.mode === 'current' && unsaved.length) {
      const choice = await vscode.window.showWarningMessage(`${unsaved.length} unsaved editor(s) in this checkout. They stay as labeled unsaved drafts; the agent only sees files on disk.`, { modal: true }, 'Continue');
      if (choice !== 'Continue') return;
    }
    const model_ = harness === 'generic' ? '' : await vscode.window.showInputBox({ title: 'Model (optional)', prompt: 'Leave empty for the harness default.' });
    if (model_ === undefined) return;
    let approvalPolicy;
    if (harness === 'codex' || harness === 'codex-app') {
      const pick = await vscode.window.showQuickPick([
        { label: 'on-request', detail: 'The model asks when it needs to leave the sandbox (recommended).' },
        { label: 'untrusted', detail: 'Ask before running anything that is not a known read-only command.' },
        { label: 'never', detail: 'Never ask; sandbox limits apply.' },
      ], { title: 'Codex approval policy (requests appear in the run panel; never auto-approved)' });
      if (!pick) return;
      approvalPolicy = pick.label;
    }
    const prompt = await vscode.window.showInputBox({ title: 'What should the agent do?', prompt: harness === 'generic' ? 'Optional first line sent to stdin' : 'What should the agent do?', ignoreFocusOut: true });
    if (prompt === undefined || (!prompt && harness !== 'generic')) return;
    const title = (prompt || path.basename(program || 'task')).slice(0, 60);
    const created = await client.request('task.create', { repo, harness, profile_id: profileId, workspace_mode: mode.mode, target_ref: targetRef, model: model_ || undefined,
      prompt, title, program, args, approval_policy: approvalPolicy, unsaved: unsaved.map(d => path.relative(repo, d.uri.fsPath)),
      ...(mode.mode === 'current' ? {} : worktreeSetup(repo)) });
    if (created.launch_error) vscode.window.showErrorMessage(`Overseer could not launch ${harness}: ${created.launch_error}`);
    else await launcher.saveDefaults({ modeByRepo: WorkspaceChoice.remember(launcher.defaults().modeByRepo, repo, mode.mode) });
    await model.refresh();
    await selectRun(created.run.id, { follow: vscode.workspace.getConfiguration('overseer').get('followNewRuns', true) });
  }

  async function signIn(profileId) {
    requireTrust();
    const profile = model.profile(profileId);
    let device = false;
    if (profile?.harness === 'codex') {
      const how = await vscode.window.showQuickPick([
        { label: '$(globe) Sign in with ChatGPT in the browser', detail: 'Opens the ChatGPT sign-in page on this Mac.', device: false },
        { label: '$(device-mobile) Sign in with a device code', detail: 'Shows a code to enter on another browser or device (needs device-code sign-in enabled in ChatGPT security settings).', device: true },
      ], { title: `Sign in ${profile.name}` });
      if (!how) return;
      device = how.device;
    }
    const cmd = await client.request('profile.login_command', { id: profileId, device });
    // OpenCode runs local models only: it has no sign-in.
    if (cmd.sign_in === false) { vscode.window.showInformationMessage(cmd.why || 'This agent needs no sign-in.'); return; }
    // Signed in already, a new sign-in would replace this account's.
    if (profile?.harness === 'antigravity') {
      const now = await client.request('profile.status', { id: profileId });
      if (now.logged_in === true && !now.deferred) {
        await refreshAccounts();
        const choice = await vscode.window.showInformationMessage(`${cmd.profile.name} is already signed in.`, 'Switch Account');
        if (choice !== 'Switch Account') return;
      }
      await signInAntigravity(cmd);
      return;
    }
    const terminal = vscode.window.createTerminal({ name: `Sign in: ${cmd.profile.name}`, shellPath: cmd.program, shellArgs: cmd.args, env: cmd.env });
    terminal.show();
    // Its row says "Signing in…" at once, and shows the account as soon as its own status does.
    model.signingIn.add(profileId);
    accounts.refresh();
    let reading = false;
    const watch = setInterval(async () => {
      if (reading) return;
      reading = true;
      const signedIn = await refreshAccountStatus(profileId);
      reading = false;
      if (signedIn) stopWatching();
    }, SIGN_IN_POLL_MS);
    const stopWatching = () => { clearInterval(watch); model.signingIn.delete(profileId); accounts.refresh(); };
    const done = vscode.window.onDidCloseTerminal(async t => {
      if (t !== terminal) return;
      done.dispose();
      launcher.modelDiscovery.cache.delete(profileId); // the models are the signed-in account's
      await refreshAccountStatus(profileId);
      stopWatching();
      await refreshAccounts();
    });
    context.subscriptions.push(done, { dispose: () => clearInterval(watch) });
  }

  async function signInAntigravity(cmd) {
    const name = cmd.profile.name;
    const askCode = async ended => {
      const gone = new vscode.CancellationTokenSource(); // agy stopped waiting: so does the box
      ended.then(() => gone.cancel());
      return vscode.window.showInputBox({ title: `Sign in ${name}`, prompt: 'Sign in on the Google page that opened, then paste the code it shows.',
        placeHolder: 'Code from Google', password: true, ignoreFocusOut: true }, gone.token);
    };

    const outcome = await AntigravitySignIn.signIn(cmd, { askCode });
    if (outcome === 'cancelled') return;

    launcher.modelDiscovery.cache.delete(cmd.profile.id); // the models are the signed-in account's
    await refreshAccounts();
    if (outcome === 'signed-in') vscode.window.showInformationMessage(`Signed in to ${name}.`);
    else vscode.window.showWarningMessage(`${name} was not signed in. Sign in again for a new code.`);
  }

  /**
   * Merge (never automatic, AC-243): one confirmation that lists the files that land (the untracked
   * ones apart), then the merge; conflicts stop in the worktree, where the agent combines them and
   * the chat offers Finish merge or Cancel merge. See landing.js.
   */
  async function mergeBack(arg) {
    requireTrust();
    return landing.merge(arg);
  }

  /** Interrupts every active agent and stops the daemon, after confirmation. Nothing respawns it. */
  async function stopAll() {
    await model.refresh();
    const active = model.activeRuns().filter(r => !r.parent_run_id);
    const detail = active.length
      ? `These agents will be interrupted:\n${active.map(r => `• ${r.harness}: ${r.title} (${r.status.replace(/_/g, ' ')})`).join('\n')}\n\nWorktrees and history are kept. Other VS Code windows will not restart the daemon.`
      : 'No agents are running. The daemon stops; worktrees and history are kept.';
    const ok = await vscode.window.showWarningMessage(active.length ? `Stop ${active.length} running agent${active.length === 1 ? '' : 's'} and the Overseer daemon?` : 'Stop the Overseer daemon?', { modal: true, detail }, 'Stop Agents and Daemon');
    if (ok !== 'Stop Agents and Daemon') return;
    client.stopped = true;
    let result;
    try { result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Stopping Overseer agents…' }, () => client.request('daemon.stop_all')); }
    catch (error) { client.stopped = false; throw error; }
    say('stop_all: ' + JSON.stringify(result));
    const left = result.remaining?.length ? ` ${result.remaining.length} could not be stopped; check Activity Monitor.` : '';
    vscode.window.showInformationMessage(`Overseer stopped ${result.stopped.length} agent${result.stopped.length === 1 ? '' : 's'} and its daemon.${left}`);
  }

  /** On reopening the window: say which agents kept running while it was closed (once per notice). */
  async function announceBackgroundAgents() {
    const { notice } = await client.request('daemon.last_notice');
    const seen = context.globalState.get('overseer.noticeSeen', 0);
    if (!notice || notice.seq <= seen) return;
    await context.globalState.update('overseer.noticeSeen', notice.seq);
    const active = model.activeRuns().filter(r => !r.parent_run_id);
    const names = (notice.payload?.runs || []).map(r => `${r.harness}: ${r.title}`).join('; ');
    const choice = await vscode.window.showInformationMessage(`Overseer agents kept running while this window was closed: ${names}. ${active.length} still active.`, 'Show Agents', ...(active.length ? ['Stop Agents and Daemon'] : []));
    if (choice === 'Show Agents') await vscode.commands.executeCommand('overseer.agents.focus');
    else if (choice) await stopAll();
  }

  /** Archives finished tasks older than overseer.history.autoArchiveDays (AC-63); never deletes anything. */
  let lastAutoArchive = 0;
  async function autoArchive() {
    const days = vscode.workspace.getConfiguration('overseer').get('history.autoArchiveDays', 14);
    if (!days || Date.now() - lastAutoArchive < 3600000 || !client.connected) return;
    lastAutoArchive = Date.now();
    const cutoff = Date.now() - days * 86400000;
    for (const t of model.state.tasks || []) {
      if (t.archived_ms) continue;
      const runs = (model.state.runs || []).filter(r => r.task_id === t.id);
      if (!runs.length || runs.some(r => ACTIVE.has(r.status))) continue;
      const last = Math.max(...runs.map(r => r.ended_ms || r.created_ms));
      if (last < cutoff) await client.request('task.archive', { task_id: t.id, archived: true }).catch(error => say('auto-archive: ' + error.message));
    }
  }

  /** Removes the worktrees of archived tasks; branches are kept; uncommitted work needs its own confirmation. */
  async function cleanupArchived() {
    requireTrust();
    await model.refresh();
    const archived = new Set(archivedTasks());
    const plans = [];
    for (const t of (model.state.tasks || []).filter(t => archived.has(t.id))) {
      const ws = model.workspace(t.workspace_id);
      if (!ws || ws.kind !== 'worktree' || ws.removed_ms) continue;
      const plan = await client.request('workspace.cleanup_plan', { workspace_id: ws.id }).catch(e => { say('cleanup plan: ' + e.message); return undefined; });
      if (!plan || !plan.removable) continue;
      const d = plan.dirty || {};
      const dirty = [...(d.staged || []), ...(d.unstaged || []), ...(d.untracked || []), ...(d.conflicted || [])].length;
      plans.push({ task: t, ws, dirty });
    }
    if (!plans.length) { vscode.window.showInformationMessage('No archived worktrees to clean up.', { modal: true }); return; }
    const clean = plans.filter(p => !p.dirty), dirty = plans.filter(p => p.dirty);
    const detail = `Branches are kept, so committed work stays in Git.\n\n${clean.length ? `Clean (${clean.length}):\n${clean.slice(0, 15).map(p => '• ' + p.task.title).join('\n')}` : ''}${dirty.length ? `\n\nWith uncommitted work (${dirty.length}), kept unless you choose to discard it:\n${dirty.slice(0, 15).map(p => `• ${p.task.title} (${p.dirty} file${p.dirty === 1 ? '' : 's'})`).join('\n')}` : ''}`;
    const actions = [...(clean.length ? [`Remove ${clean.length} Clean`] : []), ...(dirty.length ? ['Remove All, Discarding Uncommitted Work'] : [])];
    const choice = await vscode.window.showWarningMessage(`Clean up worktrees of ${plans.length} archived agent${plans.length === 1 ? '' : 's'}?`, { modal: true, detail }, ...actions);
    if (!choice) return;
    let targets = clean;
    if (choice.startsWith('Remove All')) {
      const sure = await vscode.window.showWarningMessage(`Discard uncommitted work in ${dirty.length} worktree${dirty.length === 1 ? '' : 's'}?`, { modal: true, detail: 'This cannot be undone. Branches and committed work are kept.' }, 'Discard and Remove');
      if (sure !== 'Discard and Remove') return;
      targets = plans;
    }
    let removed = 0;
    for (const p of targets) { try { await client.request('workspace.cleanup', { workspace_id: p.ws.id, discard_dirty: p.dirty > 0 }); removed++; } catch (error) { say('cleanup: ' + error.message); } }
    await model.refresh();
    vscode.window.setStatusBarMessage(`$(trash) Removed ${removed} worktree${removed === 1 ? '' : 's'}; branches kept`, 4000);
  }

  /** A notification's click (AC-52, AC-240) or the Mac's menu-bar item (AC-262): the Overseer view
   * (filtered to what waits for the owner, or to one repository), an agent, the workspace layout, or
   * Talk to Overseer. */
  async function openUri(uri) {
    if (uri.path === '/standalone') {
      const action = new URLSearchParams(uri.query).get('action');
      if (['detach', 'rejoin', 'move', 'reset', 'cycle', 'popOutAgentView', 'detachGrid', 'detachOverseer'].includes(action)) return vscode.commands.executeCommand(`overseer.windows.${action}`);
      return undefined;
    }
    const action = uriAction(uri);
    if (!action) return undefined;
    if (action.kind === 'rollback') {
      try {
        const result = await require('./update-action').invoke(action.token);
        if (result.status === 'rolled_back') return vscode.commands.executeCommand('workbench.action.reloadWindow');
        vscode.window.showInformationMessage(result.status === 'deferred' ? 'Overseer is busy. Try Roll back again when agents are idle.' : 'This update was already rolled back.');
      } catch (error) { vscode.window.showWarningMessage('Could not roll back Overseer: ' + error.message); }
      return undefined;
    }
    if (action.kind === 'workspace') return vscode.commands.executeCommand('overseer.openWorkspace');
    if (action.kind === 'talk') return vscode.commands.executeCommand('overseer.talk');
    if (action.kind === 'center') {
      if (action.filter) { setStatusFilter(action.filter); searchView.setFilter(action.filter); }
      if (action.repo) setAgentFilter(action.repo);
      await vscode.commands.executeCommand('overseer.openCenter');
      if (action.filter || action.repo) await vscode.commands.executeCommand('overseer.agents.focus').then(undefined, () => {});
      return undefined;
    }
    const runId = action.run;
    await model.refresh();
    if (!model.run(runId)) { vscode.window.showInformationMessage('That agent is no longer in Overseer.'); return undefined; }
    await selectRun(runId);
    return runId;
  }

  /** The agents whose chat or review is on screen in this window (AC-242). */
  const onScreen = () => agentsOnScreen({ model, center, outputs, review });
  const agentTitle = run => { const root = model.rootRun(run) || run; return model.task(root.task_id)?.title || root.title || 'an agent'; };
  const repoName = run => path.basename(model.task((model.rootRun(run) || run).task_id)?.repo_root || '');

  /**
   * ⌥⌘Y / ⌥⌘⌫ (AC-242): answer the request of the agent on screen. With none on screen (or two),
   * show which agent asks for which tool first, and answer only the one picked.
   */
  async function answerPermission(allow) {
    requireTrust();
    if (await answerNativeShortcut({ runs: model.state.runs, onScreen: onScreen(), rootOf: r => (model.rootRun(r) || r).id,
      title: agentTitle, pick: (items, options) => vscode.window.showQuickPick(items, options),
      open: async (run, request) => { const root = (model.rootRun(run) || run).id; await selectRun(root); await showAgentChat(root); review.manager.postChat(root, { type: 'focusNative', requestKey: request.key }); },
      send: async (run, request, choice) => { await handleRunMessage({ client, model }, run.id,
        { type: 'nativeAnswer', request_key: request.key, revision: request.revision, answer: { kind: 'choice', choice_key: choice.key } }, () => {}); }
    }, allow)) return;
    const verb = allow ? 'Allow' : 'Deny';
    const target = permissionTarget(model.state.runs, onScreen(), r => (model.rootRun(r) || r).id);
    if (target.none) { vscode.window.setStatusBarMessage('$(check) No permission request is waiting', 2500); return; }
    let run = target.run;
    if (!run) {
      const pick = await vscode.window.showQuickPick(target.choose.map(r => ({ label: `$(bell-dot) ${agentTitle(r)}`, description: `wants to use ${r.attention.tool || 'a tool'}`, detail: repoName(r) || undefined, run: r })),
        { title: `${verb} which request?`, placeHolder: `${target.choose.length === 1 ? 'This request is' : 'These requests are'} not on screen: pick the one to ${verb.toLowerCase()}`, matchOnDescription: true });
      if (!pick) return;
      run = pick.run;
    }
    await client.request('run.permission', { run_id: run.id, request_id: String(run.attention.request_id), allow });
    vscode.window.setStatusBarMessage(`$(${allow ? 'check' : 'circle-slash'}) ${allow ? 'Allowed' : 'Denied'} ${agentTitle(run)}: ${run.attention.tool || 'its request'}`, 4000);
    model.scheduleRefresh();
  }

  /**
   * The agent a palette command acts on (AC-242): the one it was given (a side bar row, a run id),
   * else the one on screen, else the owner picks; never an empty id. `fits` limits the choice.
   */
  async function pickAgent(arg, { title, fits = () => true, none }) {
    const target = commandTarget(arg, { runs: model.state.runs, onScreen: onScreen(), fits, selected: selectedRun && (model.rootRun(model.run(selectedRun) || {}) || {}).id });
    if (target.id) return target.id;
    if (!target.choose.length) { vscode.window.showInformationMessage(none); return undefined; }
    const pick = await vscode.window.showQuickPick(target.choose.map(r => ({ label: `$(${{ waiting_for_user: 'bell-dot', running: 'sync', starting: 'sync', queued: 'clock', completed: 'check', failed: 'error', interrupted: 'circle-slash' }[r.status] || 'circle'}) ${agentTitle(r)}`,
      description: [repoName(r), r.status.replace(/_/g, ' ')].filter(Boolean).join(' · '), id: r.id })), { title, placeHolder: 'No agent is on screen: pick one', matchOnDescription: true });
    return pick?.id;
  }
  const hasWorktree = r => { const ws = model.workspace(r.workspace_id); return !!ws && ws.kind === 'worktree' && !ws.removed_ms; };
  const takesFollowUps = r => !String(r.capabilities?.follow_up || '').startsWith('unsupported');

  /**
   * The account a row action names. From the command palette, or when VS Code was redrawing the
   * Accounts view as the action was picked, no row arrives: ask which account rather than do nothing.
   */
  async function accountArg(arg, title, fits) {
    if (arg?.profile) return arg.profile;
    const choices = model.state.profiles.filter(fits);
    if (!choices.length) { vscode.window.showInformationMessage('No account fits this action.'); return undefined; }
    return (await vscode.window.showQuickPick(choices.map(p => ({ label: accountName(p), p })), { title }))?.p;
  }

  // What removing an account does: this computer's own sign-in is never touched.
  function removeAccountDetail(p) {
    const forgotten = 'Overseer forgets everything it stored about this account. Runs keep their history.';
    if (p.is_system) return `${forgotten} The sign-in in its own app on this computer stays as it is. You can add it back with Add Account.`;
    return `Its own credential folder is deleted. ${forgotten} No other account, and no desktop-app login, is affected.`;
  }

  async function addComputerSignIn(provider, arg) {
    const group = await AccountGroups.groupForNewAccount(model, arg);
    if (!group) return;
    await client.request('account.create', { provider: provider.id, this_computer: true, group_id: group });
    await refreshAccounts();
  }

  /** One account's own sign-in status, shown on its row as soon as it is read. Whether it is signed in. */
  async function refreshAccountStatus(profileId) {
    try {
      const before = model.profileStatus.get(profileId), now = await client.request('profile.status', { id: profileId });
      // Models read while the account was signed out (none) are read again once it is signed in.
      if (now.logged_in === true && before && before.logged_in !== true) launcher.modelDiscovery.cache.delete(profileId);
      model.profileStatus.set(profileId, now);
      accounts.refresh();
      return now.logged_in === true;
    } catch (e) { say(e.message); return false; }
  }

  async function refreshAccounts() {
    await model.refresh();
    try { const list = await client.request('account.list'); model.accounts = list.accounts.map(a => ({ ...a, name: accountName(a) })); model.providers = list.providers; } catch (e) { say('account.list: ' + e.message); }
    // The list shows at once; each account's row follows its own status, not the slowest one's.
    accounts.refresh();
    await Promise.all(model.state.profiles.map(async p => {
      await refreshAccountStatus(p.id);
      await accountUsage.refresh(p, { active: model.state.runs.some(r => r.profile_id === p.id && ACTIVE.has(r.status)) });
      accounts.refresh();
    }));
    model.emitter.fire();
    launcher.discoverNewCatalogs(() => model.emitter.fire()); // an added account's model names reach open views
  }

  AccountGroups.activate({ context, client, model, accounts, refreshAccounts, guard });

  context.subscriptions.push(
    vscode.commands.registerCommand('overseer.newTask', guard(async () => { requireTrust(); await model.refresh(); await newTaskPanel.open(); })),
    vscode.commands.registerCommand('overseer.newTaskQuick', guard(newTask)),
    // G5: continue a session started in plain Claude Code or Codex.
    vscode.commands.registerCommand('overseer.openHarnessSession', guard(async () => {
      requireTrust();
      await openHarnessSession({ client, model, folders: (vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath),
        pick: (items, options) => vscode.window.showQuickPick(items, options),
        chooseFolder: async () => (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: 'Folder whose Claude Code and Codex sessions to list' }))?.[0]?.fsPath,
        info: text => vscode.window.showInformationMessage(text),
        selectRun: runId => selectRun(runId) });
    })),
    vscode.commands.registerCommand('overseer.refresh', guard(async () => { await model.refresh(true); })),
    vscode.commands.registerCommand('overseer.filterSwarmJobs', guard(whenOn('swarm', rowButton(async () => {
      const choices = [['all', 'All jobs'], ['ready', 'Ready'], ['running', 'Running'],
        ['submitted', 'Awaiting review'], ['blocked', 'Blocked'], ['accepted', 'Accepted'], ['failed', 'Failed']]
        .map(([value, label]) => ({ value, label, description: agents.swarmStatusFilter === value ? '✓' : '' }));
      const picked = await vscode.window.showQuickPick(choices, { title: 'Show Swarm jobs' });
      if (picked) agents.setSwarmStatusFilter(picked.value);
    })))),
    vscode.commands.registerCommand('overseer.startSwarm', guard(whenOn('swarm', async () => {
      requireTrust();
      const folders = vscode.workspace.workspaceFolders || [];
      const roots = [...new Set((await Promise.all(folders.map(f => gitRoot(f.uri.fsPath)))).filter(Boolean))];
      if (!roots.length) throw new Error('Open a Git repository to start a swarm.');
      const repo = roots.length === 1 ? roots[0] : (await vscode.window.showQuickPick(
        roots.map(r => ({ label: path.basename(r), description: r, root: r })), { title: 'Start swarm: repository' }))?.root;
      if (!repo) return;
      const category = await vscode.window.showInputBox({ title: 'Start swarm: category', placeHolder: 'Backend security' });
      if (!category) return;
      const objective = await vscode.window.showInputBox({ title: `Start swarm: ${category}`, placeHolder: 'What should this swarm achieve?' });
      if (!objective) return;
      const backlogText = await vscode.window.showInputBox({ title: `Optional backlog: ${category}`,
        placeHolder: 'Separate existing work items with semicolons, or leave blank' });
      if (backlogText === undefined) return;
      const backlog = backlogText.split(';').map(item => item.trim()).filter(Boolean);
      const scope = await vscode.window.showQuickPick([
        { label: 'Review only', description: 'Inspect and test without changing application source', value: 'none' },
        { label: 'Build in isolated worktrees', description: 'Allow source changes for review', value: 'isolated' }
      ], { title: 'What may this swarm change?', placeHolder: 'Choose the scope for this run' });
      if (!scope) return;
      const defaults = launcher.defaults();
      const director = directorFromLauncherDefaults(defaults);
      const result = await swarmControls.start({ category, objective, backlog, repositories: [repo], director,
        source_change_permission: scope.value }, {
        pickAccounts: async () => {
          const profiles = await client.request('profile.list');
          const picked = await vscode.window.showQuickPick(profiles.map(p => ({ label: accountName(p), description: p.account?.short || p.harness, id: p.id })),
            { title: `Accounts ${category} may use (asked once)`, canPickMany: true });
          return picked?.map(p => p.id);
        },
        confirm: async (readback, text) => (await vscode.window.showInformationMessage(readback.summary,
          { modal: true, detail: text }, 'Start swarm')) === 'Start swarm'
      });
      if (result.status === 'started') vscode.window.showInformationMessage(`${category} swarm started: ${result.run.start?.summary || ''}`);
      else if (result.status === 'blocked') vscode.window.showWarningMessage(`The ${category} swarm cannot start: ${result.reason}.`);
      else if (result.status === 'needs_account_selection') vscode.window.showWarningMessage('Choose at least one account for this category.');
      else if (result.status === 'readback_changed') vscode.window.showWarningMessage('The accounts or limits changed twice while confirming; nothing was started.');
    }))),
    vscode.commands.registerCommand('overseer.pauseSwarm', guard(whenOn('swarm', async arg => {
      requireTrust(); const id = await swarmId(arg, ['planning', 'running']);
      if (id) await swarmControls.pause(id);
    }))),
    vscode.commands.registerCommand('overseer.resumeSwarm', guard(whenOn('swarm', async arg => {
      requireTrust(); const id = await swarmId(arg, ['paused']);
      if (id) await swarmControls.resume(id);
    }))),
    vscode.commands.registerCommand('overseer.stopSwarm', guard(whenOn('swarm', async arg => {
      requireTrust(); const id = await swarmId(arg, ['planning', 'running', 'paused', 'stalled', 'draining', 'stopping']);
      if (id) await swarmControls.stop(id);
    }))),
    vscode.commands.registerCommand('overseer.turnSwarmOff', guard(whenOn('swarm', async arg => {
      requireTrust(); const id = await swarmId(arg, ['planning', 'running', 'paused', 'stalled']);
      if (id) await swarmControls.off(id);
    }))),
    vscode.commands.registerCommand('overseer.editSwarmAccounts', guard(whenOn('swarm', async arg => {
      requireTrust(); const id = await swarmId(arg, ['planning', 'running', 'paused', 'waiting']);
      if (!id) return;
      const result = await swarmControls.editAccounts(id, async (run, profiles) => {
        const picked = await vscode.window.showQuickPick(profiles.map(p => ({
          label: accountName(p), description: p.account?.short || p.harness,
          id: p.id, picked: p.picked
        })), { title: `Accounts for ${run.category}`, canPickMany: true,
          placeHolder: 'Choose accounts for new workers. Running agents keep their current account.' });
        return picked?.map(p => p.id);
      });
      if (result.status !== 'cancelled') {
        vscode.window.showInformationMessage(result.allowed_targets.length
          ? 'Swarm accounts updated for new workers. Running agents keep their current account.'
          : 'No accounts selected: new workers are blocked. Running agents keep their current account.');
      }
    }))),
    vscode.commands.registerCommand('overseer.extendSwarmDeadline', guard(whenOn('swarm', async arg => {
      requireTrust(); const id = await swarmId(arg, ['planning', 'running', 'paused', 'stalled', 'draining']);
      if (!id) return;
      const choice = await vscode.window.showQuickPick([
        { label: '30 minutes', additionalMs: 30 * 60 * 1000 },
        { label: '1 hour', additionalMs: 60 * 60 * 1000 },
        { label: '2 hours', additionalMs: 2 * 60 * 60 * 1000 }
      ], { title: 'Extend Swarm deadline', placeHolder: 'Choose how much time to add' });
      if (!choice) return;
      const result = await swarmControls.extendDeadline(id, choice.additionalMs);
      vscode.window.showInformationMessage(`Swarm deadline extended until ${new Date(result.deadline_at_ms).toLocaleString()}. Account allocation is unchanged.`);
    }))),
    vscode.commands.registerCommand('overseer.selectRun', guard(runId => selectRun(runId))),
    vscode.commands.registerCommand('overseer.followSwarmMember', guard(rowButton(arg => followAgent(runArg(arg))))),
    // The agent's head (AC-233) and the way between it and Overseer's conversation (AC-257).
    vscode.commands.registerCommand('overseer.head.toggleMode', guard(async () => head.toggleMode(await standaloneWindows?.commandAgent() || head.runId || selectedRun))),
    vscode.commands.registerCommand('overseer.head.follow', guard(async () => head.setMode(await standaloneWindows?.commandAgent() || head.runId || selectedRun, 'follow'))),
    vscode.commands.registerCommand('overseer.head.diffsOnly', guard(async () => head.setMode(await standaloneWindows?.commandAgent() || head.runId || selectedRun, 'diffs'))),
    vscode.commands.registerCommand('overseer.head.manualEdit', guard(async () => head.manualEdit(await standaloneWindows?.commandAgent() || head.runId || selectedRun))),
    vscode.commands.registerCommand('overseer.head.toggleManualEdit', guard(async () => head.toggleManualEdit(await standaloneWindows?.commandAgent() || head.runId || selectedRun))),
    vscode.commands.registerCommand('overseer.backToOverseer', guard(() => backToOverseer())),
    vscode.commands.registerCommand('overseer.backToAgent', guard(() => backToAgent())),
    vscode.commands.registerCommand('overseer.switchAgentOverseer', guard(() => switchAgentOverseer())),
    vscode.commands.registerCommand('overseer.openReview', guard(async arg => { const id = runArg(arg); if (!id) return; selectedRun = id; await arrangement.openReview(id); await head.focus(id); })),
    vscode.commands.registerCommand('overseer.openEdit', guard(async (runId, rel) => {
      const run = model.run(runId) || (await model.refresh(), model.run(runId));
      if (!run) return;
      return review.revealEdit(model.rootRun(run).id, rel);
    })),
    vscode.commands.registerCommand('overseer.showOutput', guard(arg => outputs.show(runArg(arg), { preserveFocus: false }))),
    // An agent's chat beside the rest: the app's own Agent chat window, with its Send back, as the
    // Agent view's Chat tab pops out. It was a page over Overseer chat's slot, with no tab to get
    // Overseer chat back (the Hierarchy's click-path audit). In the window operations'
    // queue, like the pop-out itself, so a grid opened right after waits for the window to settle.
    vscode.commands.registerCommand('overseer.openAgentToSide', guard(arg => standaloneWindows.invoke('popOutAgentChat', [runArg(arg)]))),
    vscode.commands.registerCommand('overseer.followUp', guard(async arg => {
      requireTrust();
      const runId = await pickAgent(arg, { title: 'Send a follow-up to which agent?', fits: takesFollowUps, none: 'No agent takes a follow-up.' });
      if (!runId) return;
      const text = await vscode.window.showInputBox({ title: `Follow-up for ${agentTitle(model.run(runId) || {})} only`, ignoreFocusOut: true });
      if (!text) return;
      await client.request('run.follow_up', { run_id: runId, prompt: text });
      await model.refresh();
    })),
    vscode.commands.registerCommand('overseer.interrupt', guard(rowButton(async arg => { requireTrust(); const id = await pickAgent(arg, { title: 'Stop which agent?', fits: r => ACTIVE.has(r.status), none: 'No agent is running.' }); if (id) await client.request('run.interrupt', { run_id: id }); }))),
    vscode.commands.registerCommand('overseer.selectComparison', guard(arg => review.pickComparison(runArg(arg)))),
    vscode.commands.registerCommand('overseer.cleanupWorkspace', guard(async arg => {
      requireTrust();
      const run = model.run(await pickAgent(arg, { title: 'Clean up which agent\'s worktree?', fits: r => hasWorktree(r) && !ACTIVE.has(r.status), none: 'No finished agent has a worktree to clean up.' }));
      if (!run) return;
      const plan = await client.request('workspace.cleanup_plan', { workspace_id: run.workspace_id });
      if (!plan.removable) { vscode.window.showInformationMessage(`Not removing: ${plan.reason}.`); return; }
      const d = plan.dirty || {};
      const files = [...(d.staged || []).map(f => 'staged ' + f.path), ...(d.unstaged || []).map(f => 'unstaged ' + f.path), ...(d.untracked || []).map(f => 'untracked ' + f), ...(d.conflicted || []).map(f => 'conflicted ' + f)];
      const detail = `${plan.workspace.path}\nBranch ${plan.workspace.branch} is kept.\n${files.length ? 'Uncommitted work that will be LOST:\n' + files.slice(0, 30).join('\n') : 'No uncommitted work.'}`;
      const confirm = await vscode.window.showWarningMessage('Remove this worktree?', { modal: true, detail }, files.length ? 'Discard and Remove' : 'Remove');
      if (!confirm) return;
      await client.request('workspace.cleanup', { workspace_id: run.workspace_id, discard_dirty: files.length > 0 });
      await model.refresh();
    })),
    vscode.commands.registerCommand('overseer.addProfile', guard(async arg => {
      await refreshAccounts();
      // New Task's "Add account…" names its agent's provider (AC-309).
      let provider = arg?.provider || (arg?.providerId && (model.providers || []).find(p => p.id === arg.providerId));
      if (!provider) {
        const pick = await vscode.window.showQuickPick((model.providers || []).map(p => ({ label: p.label, description: p.available ? (p.harnesses || []).join(', ') : 'unavailable', detail: p.available ? `Sign-in: ${p.sign_in}` : p.why, p })), { title: 'Add account: provider (account login only; no API keys)' });
        if (!pick) return;
        provider = pick.p;
      }
      if (!provider.available || provider.id === 'devin') { vscode.window.showInformationMessage(`${provider.label} is not available: ${provider.why || 'no account login'}`); return; }
      // A sign-in on this computer that was removed can be added back, beside a new account.
      if (provider.computer_sign_in_removed) {
        const which = await vscode.window.showQuickPick([
          { label: COMPUTER_SIGN_IN, detail: 'The sign-in its app already has on this computer. Nothing new to sign in to.', own: true },
          { label: 'Another account', detail: 'A new sign-in, kept in its own folder.' },
        ], { title: `Add account: ${provider.label}` });
        if (!which) return;
        if (which.own) { await addComputerSignIn(provider, arg); return; }
      }
      // A short label, its name everywhere (AC-309): the add can't finish without one.
      const name = await vscode.window.showInputBox({ title: `Label for the ${provider.label} account`, prompt: 'A short label, shown everywhere: for example ChatGPT Work', validateInput: v => !v.trim() ? 'A label is required' : v.trim().length > 24 ? 'At most 24 characters' : undefined });
      if (!name) return;
      // Into the group it was added from, else the one the owner picks, Personal first (AC-309).
      const group = await AccountGroups.groupForNewAccount(model, arg);
      if (!group) return;
      const created = await client.request('account.create', { provider: provider.id, name, group_id: group });
      await refreshAccounts();
      if (provider.id === 'local') { vscode.window.showInformationMessage(`Created ${name}. OpenCode uses local providers; configure them in its folder: ${created.account.home}`); return; }
      const choice = await vscode.window.showInformationMessage(`Created ${created.account.name}. Sign in now?`, 'Sign In');
      if (choice) await signIn(created.account.id);
    })),
    vscode.commands.registerCommand('overseer.removeAccount', guard(async arg => {
      const p = await accountArg(arg, 'Remove which account?', () => true); if (!p) return;
      const ok = await vscode.window.showWarningMessage(`Remove the account ${accountName(p)}?`, { modal: true, detail: removeAccountDetail(p) }, 'Remove Account');
      if (ok !== 'Remove Account') return;
      await client.request('account.remove', { id: p.id });
      await refreshAccounts();
    })),
    vscode.commands.registerCommand('overseer.signIn', guard(async arg => signIn(arg?.profile?.id || (await vscode.window.showQuickPick(model.state.profiles.map(p => ({ label: p.name, id: p.id }))))?.id))),
    vscode.commands.registerCommand('overseer.signOut', guard(async arg => {
      const p = await accountArg(arg, 'Sign out which account?', p => !p.is_system && model.profileStatus.get(p.id)?.logged_in); if (!p) return;
      const ok = await vscode.window.showWarningMessage(`Sign out ${p.name}? Only this account is affected.`, { modal: true }, 'Sign Out');
      if (!ok) return;
      await client.request('profile.logout', { id: p.id });
      await refreshAccounts();
    })),
    vscode.commands.registerCommand('overseer.renameProfile', guard(async arg => {
      // Every account keeps a label, this computer's sign-in too.
      const p = await accountArg(arg, 'Rename which account?', () => true); if (!p) return;
      const name = await vscode.window.showInputBox({ title: 'Label for this account', prompt: 'A short label, shown everywhere: for example ChatGPT Work', value: p.name, validateInput: v => !v.trim() ? 'A label is required' : v.trim().length > 24 ? 'At most 24 characters' : undefined });
      if (!name || !name.trim()) return;
      await client.request('profile.rename', { id: p.id, name: name.trim() });
      await model.refresh();
    })),
    vscode.commands.registerCommand('overseer.refreshAccounts', guard(refreshAccounts)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('overseer.sideBar.showArchived')) { archivedGroup(); agents.refresh(); }
      if (e.affectsConfiguration('overseer.experimental')) model.refresh(true);
      if (e.affectsConfiguration('overseer.chat.harness') || e.affectsConfiguration('overseer.chat.account') || e.affectsConfiguration('overseer.chat.model')) center.scheduleOverseerRouteChange();
    }),
    vscode.commands.registerCommand('overseer.autoUsage', guard(() => autoUsage.show())),
    vscode.commands.registerCommand('overseer.showCapabilities', guard(async () => capabilitiesPage.show(await client.request('harness.list')))),
    vscode.commands.registerCommand('overseer.stopAll', guard(stopAll)),
    vscode.commands.registerCommand('overseer.audioMode', guard(async () => {
      // Audio Mode is one switch. Its voice is the one Voice pack choice (AC-327): the Overseer pack,
      // System voice (with the Mac voice it speaks in), or a local pack folder.
      const audio = await client.request('audio.get');
      const voiceName = audio.track === 'system' ? 'System voice' : 'Overseer';
      const choice = await vscode.window.showQuickPick([
        { label: audio.enabled ? 'Turn Audio Mode off' : 'Turn Audio Mode on', action: 'toggle' },
        { label: 'Choose voice pack…', action: 'source' },
        { label: 'Choose system voice…', action: 'voice' },
        { label: 'Preview cue…', action: 'preview' },
      ], { title: 'Overseer Audio Mode', placeHolder: `${voiceName} · ${audio.enabled ? 'On' : 'Off'}` });
      if (!choice) return;
      if (choice.action === 'source') {
        await voicePack.open();
      } else if (choice.action === 'toggle') {
        const result = await client.request('audio.set', { enabled: !audio.enabled });
        vscode.window.showInformationMessage(`Overseer Audio Mode ${result.enabled ? 'on' : 'off'}.`);
      } else if (choice.action === 'voice') {
        const voices = await client.request('audio.voices');
        const chosen = await vscode.window.showQuickPick([
          { label: 'System default', voice: '' },
          ...voices.map(item => ({ label: item.name, description: item.locale, voice: item.name })),
        ], { title: 'Choose system voice', matchOnDescription: true });
        if (chosen) await client.request('audio.set', { track: 'system', voice: chosen.voice });
      } else {
        // The Overseer tones; a pack's own lines (System voice's included) are previewed in Voice Pack.
        const cue = await vscode.window.showQuickPick(audio.manifest.map(item => ({ label: item.label, description: `${item.duration.toFixed(2)}s`, detail: item.meaning, key: item.key })), { title: 'Preview Overseer cue' });
        if (cue) await client.request('audio.preview', { key: cue.key });
      }
    })),
    vscode.commands.registerCommand('overseer.testNotification', guard(async () => {
      const { delivered_via: via } = await client.request('daemon.test_notice');
      const native = /^overseer-notifier \(ok\)/.test(via);
      vscode.window.showInformationMessage(native ? 'Sent a test notification from Overseer. If no banner appeared, allow Overseer in System Settings → Notifications.'
        : `Sent a test notification, but not as Overseer: ${via}. Allow Overseer in System Settings → Notifications to get Overseer-branded banners.`);
      return via;
    })),
    // Notification clicks open vscode://beelol.overseer/open-center (AC-52), or an agent's own
    // open-agent?run=<id> (AC-240): that agent's chat.
    vscode.window.registerUriHandler({ handleUri: uri => openUri(uri) }),
    vscode.commands.registerCommand('overseer.openCenter', guard(async () => {
      // R13: its composer focus comes last, behind queued selections; it is not taken when the
      // owner has moved on since the command started (a click or typing in another view, an
      // editor) or, in the standalone app, while a quick input is open (it would close it).
      const started = Date.now();
      const movedOn = async () => ownerMovedAt >= started || !!(await standaloneWindows?.quickInputOpen());
      return queueViewChange(async () => {
        await openOverseerSideBar({ remember: true });
        await model.refresh();
        if (!center.panel) await center.showRestoredTab();
        await overseerWindow.showDefault({ unless: movedOn });
      });
    })),
    // AC-264: the Overseer layout in one step; again (or Close Workspace) the owner's own layout.
    vscode.commands.registerCommand('overseer.openWorkspace', guard(async () => { await openOverseerSideBar({ remember: true }); await model.refresh(); await overseerWindow.toggle(); })),
    vscode.commands.registerCommand('overseer.resetLayout', guard(() => queueViewChange(async () => {
      await openOverseerSideBar(); await model.refresh();
      // Use the existing authenticated owned-window gather and dirty-buffer refusals first.
      // A failed gather must not proceed to rearrange main or clear presentation intent.
      // A stray editor in a fixed slot goes first: the layout below is
      // then the app's own, never "the owner's editors" kept beside it.
      if (standaloneSlots) { const left = await standaloneSlots.clear('reset'); if (left.length) vscode.window.showWarningMessage(`${left.map(t => t.label).join(', ')} ${left.length === 1 ? 'has' : 'have'} unsaved edits, so ${left.length === 1 ? 'it stays' : 'they stay'} open. Save or revert, then reset again.`); }
      if (standaloneWindows) await standaloneWindows.enqueue(() => standaloneWindows.reset(), { propagate: true });
      else if (arrangement.popped && !(await arrangement.popIn())) throw new Error('The Agent review could not return safely. Its window stays open.');
      await overseerWindow.showDefault({ reset: true });
    }))),
    // AC-251: the review (Follow) in its own window, to put on another screen.
    vscode.commands.registerCommand('overseer.popOutReview', guard(async arg => {
      await model.refresh();
      // The standalone app: the Agent's whole Agent view in its own remembered native window,
      // following the selected Agent (the same button; VS Code keeps its floating review below).
      if (standaloneWindows) return standaloneWindows.invoke('popOutAgentView', [(typeof arg === 'string' && arg) || arg?.run?.id || arrangement.runId || focusedAgent()]);
      const id = (typeof arg === 'string' && arg) || arg?.run?.id || focusedAgent();
      if (!id) { vscode.window.showInformationMessage('No agent to follow yet: start one first.'); return; }
      selectedRun = (model.rootRun(model.run(id)) || model.run(id)).id;
      if (await arrangement.popOut(selectedRun, { follow: ACTIVE.has(model.run(selectedRun)?.status) || undefined })) return;
      // VS Code could not float the review: said once, with the version (AC-251).
      const told = context.globalState.get('overseer.popOutUnavailable');
      if (told === vscode.version) return;
      await context.globalState.update('overseer.popOutUnavailable', vscode.version);
      vscode.window.showInformationMessage(`VS Code ${vscode.version} could not move the review into its own window. Drag the review's tab out of the window, or use View: Move Editor into New Window.`);
    })),
    vscode.commands.registerCommand('overseer.returnReview', guard(() => standaloneWindows.invoke('returnAgent'))),
    // New Agent starts one directly (AC-236): home's box takes the task for a new agent this time.
    // Standalone (AC-66): an empty Agent view opens in the Agent view's slot; the composer starts the agent there.
    // From the Hierarchy's "No agents yet" row: { repo } is the added repository to start in.
    vscode.commands.registerCommand('overseer.newAgent', guard(async arg => {
      requireTrust();
      const repo = typeof arg?.repo === 'string' && arg.repo ? arg.repo : undefined;
      const started = Date.now();
      await openOverseerSideBar({ remember: true });
      // A view request of its own: it ends the focus hold of a view opened just before (the Agent
      // grid's would hand the keyboard back to the grid), then keeps the composer's (AC-79).
      return queueViewChange(async () => {
        const request = viewRequests;
        if (!(arrangement.slotGeometry && await arrangement.newAgentView())) await arrangement.chatOnly();
        center.setMode('composer'); center.composerTarget('agent'); if (repo) center.composerRepo(repo); await center.focus('composer');
        const panel = center.panel;
        if (panel) holdFocus({
          isActive: () => !!center.isPrimaryTab(vscode.window.tabGroups.activeTabGroup?.activeTab),
          // A late focus report from the grid or the New agent placeholder beside the composer.
          stolenBack: () => /overseer\.(grid|inspection)$/.test(vscode.window.tabGroups.activeTabGroup?.activeTab?.input?.viewType || ''),
          reveal: () => { say('New Agent: focus returned to the composer'); center.focus('composer'); },
          cancelled: () => center.panel !== panel || viewRequests !== request || ownerMovedAt >= started,
          subscribe: check => { const subs = [vscode.window.tabGroups.onDidChangeTabGroups(check), vscode.window.tabGroups.onDidChangeTabs(check), panel.onDidChangeViewState(check)]; return { dispose: () => subs.forEach(sub => sub.dispose()) }; },
        });
      });
    })),
    vscode.commands.registerCommand('overseer.jumpTo', guard(piece => jumpTo(typeof piece === 'string' ? piece : undefined))),
    // One command per Jump To target, in the command palette ("Overseer: Jump to Overseer Chat").
    ...JUMP.map(j => vscode.commands.registerCommand(`overseer.jumpTo.${j.piece}`, guard(() => jumpTo(j.piece)))),
    // Standalone: the Agent view closes; Overseer chat takes its width (AC-66).
    vscode.commands.registerCommand('overseer.closeAgentView', guard(() => queueViewChange(() => arrangement.closeAgentView()))),
    // Talk to Overseer (AC-227): home, with the composer's target Overseer.
    // ⌥⌘O from anywhere (AC-252). In the Overseer layout its conversation is already on the right:
    // focused there, the agent's review left as it is.
    vscode.commands.registerCommand('overseer.talk', guard(async () => {
      return queueViewChange(async () => {
        await backToOverseer();
        // The renderer's composer focus completes inside this queued change, so a later queued
        // view (Agent grid) keeps the focus the owner asked for last (AC-79).
        center.setMode('composer'); await center.askOverseer('');
      });
    })),
    vscode.commands.registerCommand('overseer.voice.toggle', guard(() => voice.toggle())),
    vscode.commands.registerCommand('overseer.voice.open', guard(() => voice.open())),
    vscode.commands.registerCommand('overseer.voice.mute', guard(() => voice.mute())),
    vscode.commands.registerCommand('overseer.voice.talkTo', guard(() => voice.talkTo())),
    vscode.commands.registerCommand('overseer.voice.cancel', guard(() => voice.cancel())),
    vscode.commands.registerCommand('overseer.voice.yes', guard(() => voice.answer(true))),
    vscode.commands.registerCommand('overseer.voice.no', guard(() => voice.answer(false))),
    vscode.commands.registerCommand('overseer.voice.simulate', guard(() => voice.simulate())),
    vscode.commands.registerCommand('overseer.resetGridLayout', guard(() => (agentGrid.panel || center.panel)?.webview.postMessage({ type: 'gridReset' }))),
    vscode.commands.registerCommand('overseer.toggleGrid', guard(async options => {
      const started = Date.now();
      return queueViewChange(async () => {
        const request = viewRequests;
        // The standalone app: the grid's own window when it is popped out (focused there; nothing in
        // the main window moves), otherwise its middle slot, between the Agent view and Overseer chat.
        if (standaloneWindows?.roles.has('grid')) { if (!options?.close) await arrangement.placeGrid(); return; }
        // In the main window the Agent grid button opens and closes it (its header's × closes it too).
        // A restored view asking for the grid never reopens one the owner closed.
        if (!options?.open && (options?.close || standaloneWindows.gridInMain())) { const was = vscode.window.tabGroups.activeTabGroup; await standaloneWindows.closeGrid(); await standaloneWindows.focusAfterGrid(was); return; }
        if (options?.close) return;
        if (options?.restore && standaloneWindows.gridClosed()) return;
        const panel = await arrangement.placeGrid();
        agentGrid.setMode('grid');
        // The owner asked for the grid: the primary's late webview focus report cannot take it back (AC-79).
        if (panel) holdFocus({
          isActive: () => panel.active,
          stolenBack: () => !!center.isPrimaryTab(vscode.window.tabGroups.activeTabGroup?.activeTab),
          reveal: () => { say('Agent grid: focus returned to the grid the owner opened'); panel.reveal(panel.viewColumn, false); },
          cancelled: () => agentGrid.panel !== panel || viewRequests !== request || ownerMovedAt >= started,
          subscribe: check => { const subs = [vscode.window.tabGroups.onDidChangeTabGroups(check), vscode.window.tabGroups.onDidChangeTabs(check), panel.onDidChangeViewState(check)]; return { dispose: () => subs.forEach(sub => sub.dispose()) }; },
        });
      });
    })),
    vscode.commands.registerCommand('overseer.searchAgents', guard(searchAgents)),
    vscode.commands.registerCommand('overseer.filterAgents', guard(filterMenu)),
    // Collapse All folds the repositories and their agents, never what waits for the owner: Needs you
    // and To review open again at once (the Hierarchy's click-path audit). Their own
    // chevrons still fold them.
    vscode.commands.registerCommand('overseer.collapseAgents', guard(async () => {
      await vscode.commands.executeCommand('workbench.actions.treeView.overseer.agents.collapseAll');
      for (const node of agents.rows().filter(n => n.section)) await Promise.resolve(agentsView.reveal(node, { expand: true, select: false, focus: false })).catch(error => say('collapse all: ' + error.message));
    })),
    vscode.commands.registerCommand('overseer.clearAgentSearch', guard(async () => { searchSeq++; setAgentFilter(undefined); searchView.clear(); })),
    // The way back from a search or filter that leaves nothing: the whole list.
    vscode.commands.registerCommand('overseer.showAllAgents', guard(async () => { searchSeq++; agents.filter = undefined; searchView.clear(); searchView.setFilter('all'); setStatusFilter('all'); })),
    // Delete on an archived row (the Archived group) restores it, as it did in the Gate J rail. An
    // archived agent's row leaves the list at once; the row buttons' guard (rowButton) keeps a second
    // click from archiving the agent that moves up under the pointer.
    vscode.commands.registerCommand('overseer.archiveAgent', guard(rowButton(async arg => {
      const task = agentTask(arg); if (!task) return;
      const archiving = !task.archived_ms;
      await client.request('task.archive', { task_id: task.id, archived: archiving }); await model.refresh();
      if (!archiving) return;
      // The agent archived is in no list now: its Agent view closes too, so nothing is left showing an
      // agent the Hierarchy has no row for (the Hierarchy's click-path audit).
      if (selectedRun && model.run(selectedRun)?.task_id === task.id) selectedRun = undefined;
      const shown = arrangement.runId && model.run(arrangement.runId);
      if (shown && shown.task_id === task.id) await queueViewChange(() => arrangement.closeAgentView());
    }))),
    vscode.commands.registerCommand('overseer.restoreAgent', guard(rowButton(async arg => { const task = agentTask(arg); if (task) { await client.request('task.archive', { task_id: task.id, archived: false }); await model.refresh(); } }))),
    vscode.commands.registerCommand('overseer.pinAgent', guard(rowButton(async arg => { const id = runArg(arg); if (id) { await setPinned(id, true); } }))),
    vscode.commands.registerCommand('overseer.unpinAgent', guard(rowButton(async arg => { const id = runArg(arg); if (id) { await setPinned(id, false); } }))),
    vscode.commands.registerCommand('overseer.switchAgent', guard(async () => {
      const pick = await chooseAgent('Switch to agent');
      if (pick) await selectRun(pick.run.id);
    })),
    // The File window (⌘-click, ⌘Enter, Open beside), and ⌘N and ⌘O kept out of the main window's pieces.
    vscode.commands.registerCommand('overseer.files.openBeside', guard(target => fileWindow.show(besidePath(target || {}), { line: target?.line }))),
    vscode.commands.registerCommand('overseer.files.newUntitled', guard(() => fileWindow.newUntitled())),
    vscode.commands.registerCommand('overseer.files.open', guard(async () => {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Open beside' });
      for (const uri of picked || []) await fileWindow.show(uri);
    })),
    vscode.commands.registerCommand('overseer.findFile', guard(() => findFiles.find())),
    vscode.commands.registerCommand('overseer.findFileEverywhere', guard(() => findFiles.findEverywhere())),
    vscode.commands.registerCommand('overseer.findFile.chooseAgent', guard(() => findFiles.chooseForActive?.())),
    vscode.commands.registerCommand('overseer.chooseAgentToFollow', guard(async () => {
      const pick = await chooseAgent('Follow which agent?');
      if (pick) await followAgent(pick.run.id);
    })),
    // Presses queue up (AC-149): each one picks after the previous one has opened its agent, so two
    // quick presses never land on the same agent.
    vscode.commands.registerCommand('overseer.nextNeedsYou', guard(() => (needsQueue = needsQueue.then(nextNeedsYou, nextNeedsYou)))),
    vscode.commands.registerCommand('overseer.allowPermission', guard(async () => answerPermission(true))),
    vscode.commands.registerCommand('overseer.denyPermission', guard(async () => answerPermission(false))),
    vscode.commands.registerCommand('overseer.cleanupArchived', guard(cleanupArchived)),
    vscode.commands.registerCommand('overseer.stopSelected', guard(async () => { requireTrust(); const id = await pickAgent(undefined, { title: 'Stop which agent?', fits: r => ACTIVE.has(r.status), none: 'No agent is running.' }); if (id) await client.request('run.interrupt', { run_id: id }); })),
    vscode.commands.registerCommand('overseer.mergeBack', guard(mergeBack)),
    // Internal (the chat's and the review's buttons): cancel a merge stopped on conflicts; publish a repository with no remote.
    vscode.commands.registerCommand('overseer.cancelMerge', guard(async arg => { requireTrust(); const id = runArg(arg); if (id) await landing.cancel(id); })),
    vscode.commands.registerCommand('overseer.publishToGitHub', guard(async arg => { requireTrust(); const id = runArg(arg); if (id) await landing.publish(id); })),
    vscode.commands.registerCommand('overseer.openPullRequest', guard(async arg => { const id = await pickAgent(arg, { title: 'Open a pull request for which agent?', fits: hasWorktree, none: 'No agent has a worktree to open a pull request from.' }); if (id) await pullRequests.open(id); })),
    vscode.commands.registerCommand('overseer.startDaemon', guard(async () => { client.disposed = false; await client.start(); await model.refresh(); updateStatus(); })),
    vscode.commands.registerCommand('overseer.mods', guard(() => mods.open())),
    vscode.commands.registerCommand('overseer.voicePack', guard(() => voicePack.open())),
    // Overseer's own links to its settings. Standalone: a window of its own, never a slot.
    vscode.commands.registerCommand('overseer.openSettings', guard(query => standaloneWindows.openSettingsWindow(query))),
    vscode.commands.registerCommand('overseer.appliedMods', guard(async arg => { const id = await pickAgent(arg, { title: 'Inspect Mods for which agent?', none: 'No agent exists yet. The library is available.' }); await mods.open({ runId: id }); })),
    // The standalone app has no Output panel: the same log's file opens in a window of its own.
    vscode.commands.registerCommand('overseer.showLog', guard(async () => {
      const file = require('./standalone-only').channelLogFile(context.logUri?.fsPath);
      if (!file) { vscode.window.showWarningMessage('Overseer has not written its log yet. Try again in a moment.'); return; }
      await fileWindow.show(vscode.Uri.file(file), { end: true });
    })),
    vscode.commands.registerCommand('overseer.restartDaemonConnection', guard(() => client.reconnect())),
    vscode.workspace.onDidGrantWorkspaceTrust(() => model.emitter.fire()),
  );

  // Mac notifications outside VS Code (AC-240): this window's focus and the chosen kinds.
  new Notices(context, client, { say });
  // A tool that could not be installed says so on its Accounts row; Try again there asks once more.
  context.subscriptions.push(vscode.commands.registerCommand('overseer.retryToolInstall', async node => {
    const harness = node?.profile?.harness;
    if (!harness) return;
    try { await require('./harness-alerts').retry(client, harness); } catch (error) { say('harness.install: ' + error.message); }
    accountsSoon();
  }));

  // Phone access (Gate N): its own status bar item, the Devices view and pairing.
  const phoneAccess = new PhoneAccess(context, client, { say, guard, requireTrust, standalone: sharedStandalone, looking: { model, center, outputs, review, selected: () => selectedRun } });
  phoneAccess.windows = standaloneWindows;

  updateStatus();
  try {
    // The standalone shell's first usable frame is Overseer even while its private daemon is
    // starting or recovering. The composer already defers daemon-backed choices until connected.
    const standaloneStartup = overseerWindow.startup().catch(error => say('overseer window: ' + (error.stack || error.message)));
    await client.start();
    await model.refresh();
    await standaloneStartup; await standaloneWindows.enqueue(() => standaloneWindows.restore());
    await fileWindow.adoptRestored(standaloneSlots.restoredGroups()).catch(error => say('file window: ' + error.message));
    await standaloneSlots.clear('startup').catch(error => say('slots: ' + error.message));
    refreshAccounts().catch(() => {});
    announceBackgroundAgents().catch(error => say('background notice check: ' + error.message));
    // The first launch offers the Overseer layout, then (another time) the side bar.
    // Both hosts now start in the same default layout; an explicit Keep Explorer setting wins.
    const remembered = context.workspaceState.get('overseer.selectedRun');
    // Reopen where the user left off (AC-80) when VS Code did not restore the Overseer editor itself.
    if (remembered && model.run(remembered) && context.workspaceState.get('overseer.editorOpen', false)) {
      setTimeout(() => { if (require('./layout').shouldReopenAgent({ centerActive: center.active, workspaceActive: overseerWindow.active, groups: vscode.window.tabGroups.all })) selectRun(remembered, { automatic: true }).catch(error => say('reopen: ' + error.message)); }, 2500);
    }
    if (remembered && model.run(remembered)) {
      selectedRun = remembered;
      // Show the remembered run as selected in the Agents view without stealing focus.
      const reveal = () => revealInTree(remembered);
      if (agentsView.visible) reveal();
      else { const once = agentsView.onDidChangeVisibility(e => { if (e.visible) { once.dispose(); reveal(); } }); context.subscriptions.push(once); }
    }
  } catch (error) {
    say('daemon start failed: ' + error.message);
    // A pinned dev window says it once ('unreachable') and keeps waiting for its instance.
    if (pin && !client.refusal) { updateStatus(); client.reconnectLater(); } else vscode.window.showErrorMessage(`Overseer could not start its daemon: ${Plain.plain(error.message, 300)}`);
  }
  if (process.env.OVERSEER_UPDATE_READY_FILE) {
    const file = path.resolve(process.env.OVERSEER_UPDATE_READY_FILE);
    const native = process.env.OVERSEER_NATIVE_ROOT || path.resolve(context.extensionPath, '../../overseer-native');
    const root = path.resolve(native, '../../../../..');
    if (path.dirname(file) === root && path.basename(file) === 'standalone-update-ready.json') {
      const fs = require('fs');
      const provenance = JSON.parse(fs.readFileSync(path.join(native, 'release.json'), 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ready: !model.error, overseerCommit: provenance.overseerCommit }) + '\n', { mode: 0o600 });
    }
  }
  return { client, model, review, outputs, selectRun, agents, agentsView, center, overseerWindow, standaloneWindows, arrangement, attention, phoneAccess, voice, openUri, selectedRun: () => selectedRun }; // exported for UI tests
}

function deactivate() { if (centerRef) centerRef.shuttingDown = true; client?.dispose(); }

module.exports = { activate, deactivate };
