// Standalone only The left side bar is always Overseer's
// agents list, and the main window keeps its three fixed slots (left to right: Agent view, Agent
// grid, Overseer chat). Code OSS's own views and editor-group mechanics are not reachable: their commands
// (and so their keybindings and palette entries) are taken over here, in this extension host, by
// handlers that show Overseer instead or do nothing. Overseer's own window operations still use the
// real commands through run(), which lifts the takeover for that one call.
const vscode = require('vscode');

const OVERSEER_SIDEBAR = 'workbench.view.extension.overseer';
// Every built-in side bar or panel view: showing one shows Overseer's agents list instead.
const VIEWS = ['workbench.view.explorer', 'workbench.view.search', 'workbench.view.scm', 'workbench.view.debug', 'workbench.view.extensions',
  'workbench.view.extension.test', 'workbench.view.remote', 'workbench.files.action.focusFilesExplorer', 'workbench.explorer.fileView.focus',
  'workbench.view.search.focus', 'workbench.action.findInFiles', 'workbench.action.replaceInFiles', 'workbench.scm.focus', 'workbench.view.scm.focus',
  'workbench.extensions.action.showInstalledExtensions', 'workbench.extensions.search', 'outline.focus', 'timeline.focus', 'workbench.action.openView', 'workbench.action.quickOpenView',
  'workbench.action.toggleSidebarVisibility', 'workbench.action.closeSidebar', 'workbench.action.toggleActivityBarVisibility', 'workbench.action.focusSideBar'];
// The panel (Problems, Output, Debug Console, Terminal as a panel) and the secondary side bar.
const PANELS = ['workbench.action.togglePanel', 'workbench.action.focusPanel', 'workbench.action.toggleMaximizedPanel', 'workbench.actions.view.problems',
  'workbench.action.output.toggleOutput', 'workbench.debug.action.toggleRepl', 'workbench.action.terminal.toggleTerminal', 'workbench.action.terminal.focus',
  'terminal.focus', 'workbench.panel.markers.view.focus', 'workbench.action.toggleAuxiliaryBar', 'workbench.action.focusAuxiliaryBar', 'workbench.action.closeAuxiliaryBar'];
// Anything that splits, moves, joins, maximizes or re-docks editor groups: the three slots stay fixed.
const LAYOUT = ['workbench.action.splitEditor', 'workbench.action.splitEditorRight', 'workbench.action.splitEditorLeft', 'workbench.action.splitEditorUp', 'workbench.action.splitEditorDown',
  'workbench.action.splitEditorOrthogonal', 'workbench.action.splitEditorInGroup', 'workbench.action.splitEditorToNextGroup', 'workbench.action.splitEditorToPreviousGroup',
  'workbench.action.splitEditorToRightGroup', 'workbench.action.splitEditorToLeftGroup', 'workbench.action.splitEditorToAboveGroup', 'workbench.action.splitEditorToBelowGroup',
  'workbench.action.splitEditorToFirstGroup', 'workbench.action.splitEditorToLastGroup',
  'workbench.action.moveEditorToNewWindow', 'workbench.action.copyEditorToNewWindow', 'workbench.action.moveEditorGroupToNewWindow', 'workbench.action.copyEditorGroupToNewWindow',
  'workbench.action.newEmptyEditorWindow', 'workbench.action.restoreEditorsToMainWindow',
  'workbench.action.joinAllGroups', 'workbench.action.joinTwoGroups', 'workbench.action.closeGroup', 'workbench.action.closeActiveEditorGroup', 'workbench.action.closeAllGroups',
  'workbench.action.closeAllEditors', 'workbench.action.closeEditorsInGroup', 'workbench.action.closeEditorsAndGroup', 'workbench.action.closeOtherEditors',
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
    for (const id of PANELS) this.take(id, () => undefined);
    for (const id of LAYOUT) this.take(id, () => undefined);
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

module.exports = { StandaloneChrome, VIEWS, PANELS, LAYOUT };
