// AC-264: the one Overseer layout. The standalone app is always the Overseer window: the agents
// list on the left, the agent's review wide in the middle and one Overseer panel on the right (home,
// Voice Mode, or the picked agent's chat, with back). Workspace (⌥⌘⇧O, the status bar's button)
// shows that layout in place; there is no other layout to go back to.
//
// (VS Code reopened the owner's folder on a workspace file of Overseer's own to get this look, and
// back again. VS Code is retired, so that is gone: docs/rfcs/shared-code-migration.md.)
const vscode = require('vscode');
const { isOurs } = require('./layout');


class OverseerWindow {
  /**
   * handlers: focusedAgent() the agent to show first; select(runId, opts) shows an agent (review in
   * the middle, its chat on the right); backToOverseer() turns the right panel to Overseer.
   */
  constructor({ context, center, arrangement, log, handlers }) {
    Object.assign(this, { context, center, arrangement, log, handlers });
  }

  /** This window is the Overseer window: the standalone app always is. */
  get active() { return true; }

  /** Workspace: the Overseer layout, in place. */
  async toggle() { return this.home(); }

  /** Restored native/tab state wins over initial arrangement. */
  async startup({ unless } = {}) {
    await vscode.commands.executeCommand('setContext', 'overseer.inWorkspace', true);
    // The owner's own editor groups live in this same window (there is no separate folder window to
    // keep them): Overseer's views go beside them (AC-244), never taking the whole window.
    this.arrangement.takeover = false;
    await vscode.commands.executeCommand('workbench.view.extension.overseer').then(undefined, () => {});
    this.center.setDashboard?.(true);
    const groups = this.arrangement.mainGroups?.() || vscode.window.tabGroups.all;
    const primary = groups.find(group => group.tabs.some(tab => this.center.isPrimaryTab ? this.center.isPrimaryTab(tab) : /overseer\.center$/.test(tab.input?.viewType || '')));
    const restored = groups.some(group => group.tabs.some(tab => isOurs(tab) && (!this.center.primaryEditor?.registered || !/overseer\.center$/.test(tab.input?.viewType || '') || this.center.isPrimaryTab(tab))));
    // A valid split or detached layout keeps its restored views.
    if (restored && (groups.length > 1 || !primary || this.arrangement.detachedCenter?.())) {
      this.log('overseer window: retained restored views and owner split sizes');
      // Standalone: a restored empty Agent view does not come back (AC-66); an Agent's does.
      if (this.arrangement.slotGeometry) await this.arrangement.dropAgentView().catch(error => this.log('overseer window: ' + error.message));
      return;
    }
    // A lone active chat is already in its final slot. Reopening and moving
    // its native editor can dismiss a palette opened during the reload.
    if (groups.length === 1 && primary?.tabs.length === 1 && primary.tabs[0].isActive &&
        this.center.primaryEditor?.registered && !this.handlers.focusedAgent()) return;
    if (primary && !this.center.panel) await this.center.showRestoredTab();
    await this.showDefault({ explicit: false, unless });
  }

  /** `unless`: when it says the owner moved on meanwhile, the composer's keyboard focus is not taken (R13). */
  async showDefault({ reset = false, explicit = true, unless } = {}) {
    // Revealing/gathering regions is not a conversation or composer-target choice.
    // Explicit Home/New Agent actions own those changes; valid saved state wins here.
    if (explicit) this.arrangement.setPreference('auto');
    const columns = await this.arrangement.workspaceLayout({ reset, preserveFocus: true });
    const id = this.handlers.focusedAgent();
    // The selection is arranged without taking the keyboard: the focus below comes last and only
    // when the owner has not moved on (R13); the head's own focus would close an open quick input.
    if (id && (reset || !this.arrangement.review.manager.panelFor(id))) await (this.handlers.selectNow || this.handlers.select)(id, { focusHead: false });
    else if (!id) await this.arrangement.showEmptyInspection(columns);
    this.center.setMode('composer', { explicit });
    this.center.setDashboard?.(true);
    if (unless) {
      if (await Promise.resolve(unless()).catch(() => false)) { this.log?.('Open Overseer View: the owner moved on; their focus is kept'); return; }
      this.log?.('Open Overseer View: focus to Overseer');
    }
    await this.center.focus('composer', { automatic: !explicit });
  }

  /** The focused agent's review in the middle and Overseer's conversation on the right. */
  async home() {
    const id = this.handlers.focusedAgent();
    if (id) { await this.handlers.select(id, { force: true }); await this.handlers.backToOverseer(); }
    else await this.showDefault();
  }

}

module.exports = { OverseerWindow };
