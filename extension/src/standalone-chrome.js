// Standalone only The left side bar is always Overseer's
// agents list, and the main window keeps its three fixed slots (left to right: Agent view, Agent
// grid, Overseer chat). Code OSS's own views and editor-group mechanics are not reachable: their commands
// (and so their keybindings and palette entries) are taken over here, in this extension host, by
// handlers that show Overseer instead or do nothing. Overseer's own window operations still use the
// real commands through run(), which lifts the takeover for that one call.
const vscode = require('vscode');

const OVERSEER_SIDEBAR = 'workbench.view.extension.overseer';
// Every built-in side bar or panel view: showing one shows Overseer's agents list instead.
const VIEWS = ['workbench.view.explorer', 'workbench.view.search', 'workbench.view.scm', 'workbench.view.debug',
  'workbench.view.extension.test', 'workbench.view.remote', 'workbench.files.action.focusFilesExplorer', 'workbench.explorer.fileView.focus',
  'workbench.view.search.focus', 'workbench.action.findInFiles', 'workbench.action.replaceInFiles', 'workbench.scm.focus', 'workbench.view.scm.focus',
  'outline.focus', 'timeline.focus', 'workbench.action.openView', 'workbench.action.quickOpenView',
  'workbench.action.toggleSidebarVisibility', 'workbench.action.closeSidebar', 'workbench.action.toggleActivityBarVisibility', 'workbench.action.focusSideBar'];
// The panel (Problems, Output, Debug Console) and the secondary side bar: never opened. If something
// else opened them (an extension showing its output), these keys close them again.
const PANELS = ['workbench.action.togglePanel', 'workbench.action.focusPanel', 'workbench.action.toggleMaximizedPanel', 'workbench.actions.view.problems',
  'workbench.action.output.toggleOutput', 'workbench.debug.action.toggleRepl', 'workbench.panel.markers.view.focus',
  'workbench.action.toggleAuxiliaryBar', 'workbench.action.focusAuxiliaryBar', 'workbench.action.closeAuxiliaryBar'];
// The terminal: a tab of the File window (terminal.integrated.defaultLocation is the editor area).
const TERMINAL = ['workbench.action.terminal.toggleTerminal', 'workbench.action.terminal.focus', 'terminal.focus'];
const NEW_TERMINAL = ['workbench.action.terminal.new', 'workbench.action.terminal.newInActiveWorkspace', 'workbench.action.createTerminalEditor',
  'workbench.action.createTerminalEditorSide', 'workbench.action.createTerminalEditorSameGroup'];
// VSCodium's pages: each opens as a tab of the File window.
const PAGES = ['workbench.action.openSettings', 'workbench.action.openSettings2', 'workbench.action.openGlobalSettings', 'workbench.action.openSettingsJson',
  'workbench.action.openApplicationSettingsJson', 'workbench.action.openRawDefaultSettings', 'workbench.action.openWorkspaceSettings', 'workbench.action.openWorkspaceSettingsFile',
  'workbench.action.openFolderSettings', 'workbench.action.openAccessibilitySettings', 'workbench.action.openGlobalKeybindings', 'workbench.action.openGlobalKeybindingsFile',
  'workbench.action.openDefaultKeybindingsFile', 'workbench.action.openWalkthrough', 'welcome.showAllWalkthroughs', 'workbench.action.showRuntimeExtensions',
  'workbench.action.files.newUntitledFile', 'workbench.action.files.newFile'];
// The Process Explorer: VSCodium opens it in an always-on-top window of its own; here, by its address, a File window tab.
const PROCESS_EXPLORER = 'process-explorer:default';
// Folders and VSCodium's own windows: Overseer opens no folder, workspace or empty window of VSCodium's.
const FOLDERS = ['workbench.action.newWindow', 'workbench.action.files.openFolder', 'workbench.action.files.openFolderViaWorkspace',
  'workbench.action.openWorkspace', 'workbench.action.openRecent', 'workbench.action.quickOpenRecent', 'workbench.action.duplicateWorkspaceInNewWindow',
  'workbench.action.addRootFolder', 'workbench.action.files.openFolderInNewWindow', 'workbench.action.files.openFileFolderInNewWindow', 'workbench.action.openWorkspaceInNewWindow',
  'workbench.action.closeFolder', 'workbench.action.reloadWindowWithExtensionsDisabled'];
// Closing several editors at once: only in the File window, whose tabs they mean; never a piece.
const CLOSE_IN_FILES = ['workbench.action.closeOtherEditors', 'workbench.action.closeEditorsInGroup', 'workbench.action.closeEditorsToTheLeft',
  'workbench.action.closeEditorsToTheRight', 'workbench.action.closeUnmodifiedEditors', 'workbench.action.closeActivePinnedEditor',
  'workbench.action.revertAndCloseActiveEditor', 'workbench.action.closeEditorInAllGroups', 'workbench.action.closeEditorsInOtherGroups'];
// Editor history: only in the File window. In the main window it brought back the empty anchor or a closed view.
// ⇧⌘T there opens the file last closed in the File window again.
const REOPEN = 'workbench.action.reopenClosedEditor';
const HISTORY = ['workbench.action.navigateBack', 'workbench.action.navigateForward', 'workbench.action.navigateLast', 'workbench.action.navigateToLastEditLocation',
  'workbench.action.navigateBackInNavigationLocations', 'workbench.action.navigateForwardInNavigationLocations', 'workbench.action.navigatePreviousInNavigationLocations',
  'workbench.action.navigateBackInEditLocations', 'workbench.action.navigateForwardInEditLocations', 'workbench.action.navigatePreviousInEditLocations',
  'workbench.action.reopenClosedEditor', 'workbench.action.openPreviousRecentlyUsedEditor', 'workbench.action.openNextRecentlyUsedEditor',
  'workbench.action.quickOpenPreviousRecentlyUsedEditor', 'workbench.action.quickOpenLeastRecentlyUsedEditor'];
// The Extensions view: Overseer's Extensions list instead, each extension's page a tab of the File window.
const EXTENSIONS = ['workbench.view.extensions', 'workbench.extensions.action.showInstalledExtensions', 'workbench.extensions.search'];
const FOLDERS_REASON = 'Overseer opens no folders or extra windows: start an agent on a repository, or open a file with ⌘O.';
// File › Open… is Overseer's own file picker: what it picks opens in the File window.
const OPEN_FILE = ['workbench.action.files.openFile', 'workbench.action.files.openFileFolder'];
// More ways into the panel and the side bar's other views (the Problems count in the status bar, each view's own focus command).
const PANEL_VIEWS = ['workbench.actions.view.toggleProblems', 'workbench.action.problems.focus', 'workbench.action.tasks.toggleProblems',
  'workbench.panel.output.focus', 'workbench.panel.repl.view.focus', 'workbench.panel.testResults.view.focus'];
const SIDE_VIEWS = ['workbench.scm.repositories.focus', 'workbench.scm.history.focus', 'workbench.view.testing.focus'];
// Debugging, tasks, snippets, profiles, the playground, Code OSS's browser and the remote menu are not part of Overseer: nothing opens.
const ABSENT = ['workbench.action.debug.start', 'workbench.action.debug.run', 'workbench.action.debug.selectandstart', 'workbench.action.debug.configure',
  'debug.addConfiguration', 'debug.installAdditionalDebuggers',
  'workbench.action.tasks.runTask', 'workbench.action.tasks.build', 'workbench.action.tasks.test', 'workbench.action.tasks.reRunTask', 'workbench.action.tasks.showTasks',
  'workbench.action.tasks.restartTask', 'workbench.action.tasks.terminate', 'workbench.action.tasks.showLog', 'workbench.action.tasks.configureTaskRunner',
  'workbench.action.tasks.configureDefaultBuildTask', 'workbench.action.tasks.configureDefaultTestTask', 'workbench.action.tasks.openUserTasks',
  'workbench.action.tasks.openWorkspaceFileTasks', 'workbench.action.tasks.manageAutomaticRunning',
  'workbench.action.openSnippets', 'workbench.action.showInteractivePlayground',
  'workbench.profiles.actions.manageProfiles', 'workbench.profiles.actions.switchProfile', 'workbench.profiles.actions.createProfile',
  'workbench.profiles.actions.createTemporaryProfile', 'workbench.profiles.actions.createFromCurrentProfile', 'workbench.profiles.actions.newWindowWithProfile',
  'workbench.profiles.actions.exportProfile', 'workbench.profiles.actions.deleteProfile',
  'workbench.action.browser.open', 'workbench.action.browser.openOrList', 'workbench.action.browser.openFile', 'workbench.action.browser.newTab', 'workbench.action.browser.quickOpen',
  'workbench.action.remote.showMenu'];
// Anything that splits, moves, joins, maximizes or re-docks editor groups: the three slots stay fixed.
const LAYOUT = ['workbench.action.splitEditor', 'workbench.action.splitEditorRight', 'workbench.action.splitEditorLeft', 'workbench.action.splitEditorUp', 'workbench.action.splitEditorDown',
  'workbench.action.splitEditorOrthogonal', 'workbench.action.splitEditorInGroup', 'workbench.action.splitEditorToNextGroup', 'workbench.action.splitEditorToPreviousGroup',
  'workbench.action.splitEditorToRightGroup', 'workbench.action.splitEditorToLeftGroup', 'workbench.action.splitEditorToAboveGroup', 'workbench.action.splitEditorToBelowGroup',
  'workbench.action.splitEditorToFirstGroup', 'workbench.action.splitEditorToLastGroup',
  'workbench.action.moveEditorToNewWindow', 'workbench.action.copyEditorToNewWindow', 'workbench.action.moveEditorGroupToNewWindow', 'workbench.action.copyEditorGroupToNewWindow',
  'workbench.action.newEmptyEditorWindow', 'workbench.action.restoreEditorsToMainWindow',
  'workbench.action.joinAllGroups', 'workbench.action.joinTwoGroups', 'workbench.action.closeGroup', 'workbench.action.closeActiveEditorGroup', 'workbench.action.closeAllGroups',
  'workbench.action.closeAllEditors', 'workbench.action.closeEditorsAndGroup',
  'workbench.action.moveEditorToNextGroup', 'workbench.action.moveEditorToPreviousGroup', 'workbench.action.moveEditorToLeftGroup', 'workbench.action.moveEditorToRightGroup',
  'workbench.action.moveEditorToAboveGroup', 'workbench.action.moveEditorToBelowGroup', 'workbench.action.moveEditorToFirstGroup', 'workbench.action.moveEditorToLastGroup',
  'workbench.action.moveActiveEditorGroupLeft', 'workbench.action.moveActiveEditorGroupRight', 'workbench.action.moveActiveEditorGroupUp', 'workbench.action.moveActiveEditorGroupDown',
  'workbench.action.toggleMaximizeEditorGroup', 'workbench.action.maximizeEditorHideSidebar', 'workbench.action.minimizeOtherEditors', 'workbench.action.minimizeOtherEditorsHideSidebar',
  'workbench.action.evenEditorWidths', 'workbench.action.toggleEditorWidths', 'workbench.action.toggleEditorGroupLayout', 'workbench.action.toggleEditorGroupLock',
  'workbench.action.editorLayoutSingle', 'workbench.action.editorLayoutTwoColumns', 'workbench.action.editorLayoutThreeColumns', 'workbench.action.editorLayoutTwoRows',
  'workbench.action.editorLayoutThreeRows', 'workbench.action.editorLayoutTwoByTwoGrid', 'workbench.action.editorLayoutTwoRowsRight', 'workbench.action.editorLayoutTwoColumnsBottom',
  'workbench.action.toggleZenMode', 'workbench.action.toggleCenteredLayout', 'moveActiveEditor',
  'workbench.action.newGroupLeft', 'workbench.action.newGroupRight', 'workbench.action.newGroupAbove', 'workbench.action.newGroupBelow'];
const PIECE = /overseer\.(center|grid|review|agentChat)$/;

class StandaloneChrome {
  constructor(context, log = () => {}) {
    this.context = context; this.log = log; this.handlers = new Map(); this.registrations = new Map(); this.lifted = 0;
    const sidebar = () => vscode.commands.executeCommand(OVERSEER_SIDEBAR).then(undefined, () => {});
    for (const id of VIEWS) this.take(id, sidebar);
    for (const id of PANELS) this.take(id, () => this.closeParts());
    for (const id of LAYOUT) this.take(id, () => undefined);
    // The File window (set by the extension once it exists): pages, the terminal, closing its tabs.
    for (const id of PAGES) this.take(id, (...args) => this.files ? this.files.openPage(id, args) : this.run(id, ...args));
    this.take('workbench.action.openProcessExplorer', () => this.files ? this.files.openResource(PROCESS_EXPLORER) : this.run('workbench.action.openProcessExplorer'));
    for (const id of TERMINAL) this.take(id, () => this.terminal());
    for (const id of NEW_TERMINAL) this.take(id, () => this.terminal({ fresh: true }));
    for (const id of EXTENSIONS) this.take(id, () => vscode.commands.executeCommand('overseer.extensions'));
    for (const id of FOLDERS) this.take(id, () => { vscode.window.setStatusBarMessage(FOLDERS_REASON, 6000); });
    for (const id of OPEN_FILE) this.take(id, () => vscode.commands.executeCommand('overseer.files.open'));
    for (const id of PANEL_VIEWS) this.take(id, () => this.closeParts());
    for (const id of SIDE_VIEWS) this.take(id, sidebar);
    for (const id of ABSENT) this.take(id, () => undefined);
    for (const id of [...CLOSE_IN_FILES, ...HISTORY]) this.take(id, (...args) => {
      if (this.files?.holds(vscode.window.tabGroups.activeTabGroup)) return this.run(id, ...args);
      return id === REOPEN ? this.files?.reopenClosed() : undefined;
    });
    // ⌘T is Find File. Code OSS's own search for symbols would open what it finds in a plain editor.
    this.take('workbench.action.showAllSymbols', () => vscode.commands.executeCommand('overseer.findFile'));
    // ⌘W closes an ordinary editor (an Agent's file), never one of the three pieces or its slot.
    this.take('workbench.action.closeActiveEditor', () => {
      const tab = vscode.window.tabGroups.activeTabGroup?.activeTab;
      if (tab && !PIECE.test(tab.input?.viewType || '')) return vscode.window.tabGroups.close(tab).then(undefined, () => {});
      return undefined;
    });
    context.subscriptions.push(this);
    // A brand-new data folder can open Code OSS's own Chat in the secondary side bar (on the right)
    // before the app's built-in defaults are read: close it and the panel once, at startup.
    setTimeout(() => { for (const id of ['workbench.action.closeAuxiliaryBar', 'workbench.action.closePanel']) this.run(id).then(undefined, () => {}); }, 0);
  }
  /** The bottom panel and the secondary side bar, if anything opened them: closed. */
  closeParts() {
    return Promise.all(['workbench.action.closePanel', 'workbench.action.closeAuxiliaryBar'].map(id => this.run(id).then(undefined, () => {})));
  }
  /** ⌃`: the newest terminal, brought forward where it is; else a new one, a tab of the File window. */
  terminal({ fresh = false } = {}) {
    const open = !fresh && (vscode.window.activeTerminal || vscode.window.terminals.at(-1));
    if (open) { open.show(false); return undefined; }
    return this.files ? this.files.openPage('workbench.action.createTerminalEditor') : this.run('workbench.action.createTerminalEditor');
  }
  take(id, handler) {
    this.handlers.set(id, handler);
    this.registrations.set(id, vscode.commands.registerCommand(id, (...args) => handler(...args)));
  }
  /** Overseer's own window operations: the real command, with the takeover lifted for that call. */
  async run(id, ...args) {
    const registration = this.registrations.get(id);
    if (!registration) return vscode.commands.executeCommand(id, ...args);
    registration.dispose(); this.registrations.delete(id);
    try { return await vscode.commands.executeCommand(id, ...args); }
    finally { const handler = this.handlers.get(id); if (!this.disposed) this.registrations.set(id, vscode.commands.registerCommand(id, (...a) => handler(...a))); }
  }
  /** The left side bar is always the agents list: anything that shows another view gets Overseer back. */
  keepAgents(agentsView, allowHidden = () => false) {
    let timer;
    this.context.subscriptions.push(agentsView.onDidChangeVisibility(() => {
      clearTimeout(timer);
      if (agentsView.visible) return;
      timer = setTimeout(() => { if (!agentsView.visible && vscode.window.state.focused && !allowHidden()) vscode.commands.executeCommand(OVERSEER_SIDEBAR).then(undefined, () => {}); }, 120);
    }), { dispose: () => clearTimeout(timer) });
  }
  dispose() { this.disposed = true; for (const registration of this.registrations.values()) registration.dispose(); this.registrations.clear(); }
}

module.exports = { StandaloneChrome, VIEWS, PANELS, LAYOUT, PAGES, TERMINAL, NEW_TERMINAL, FOLDERS, EXTENSIONS, CLOSE_IN_FILES, HISTORY, OPEN_FILE, PANEL_VIEWS, SIDE_VIEWS, ABSENT };
