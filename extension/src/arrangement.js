// Gate K arrangement of the editor area (AC-72, AC-73, AC-79, AC-80). With nothing to review the
// legacy non-workspace agent chat (or composer) can be alone in the middle. Once the agent has
// changes, the editable review opens on the left (about two thirds) and the chat moves to the
// right. Closing the review puts the chat back in the middle and keeps that choice until a review
// is opened again. Built from editor groups; no setting is written.
//
// When the owner has split the editor area themselves, Overseer opens beside their groups and never
// rebuilds the layout (AC-244). In the Overseer window (AC-264) Overseer's views take the whole
// editor area: the review in the middle and the Overseer view (home or the agent's chat) on the
// right. The review can be popped out into
// its own window, VS Code's floating editor windows, to follow the agent on another screen (AC-251).
const vscode = require('vscode');
const { InspectionEmpty } = require('./inspection-empty');
const { isOurs, besideOwner } = require('./layout');

const SPLIT = { orientation: 0, groups: [{ size: 0.66 }, { size: 0.34 }] };
const SINGLE = { orientation: 0, groups: [{}] };

class Arrangement {
  constructor({ context, center, review, grid, empty, model, client, outputs, log }) {
    Object.assign(this, { context, center, review, grid, empty, model, client, outputs, log });
    // 'auto': the review comes forward when the agent has changes. 'chat': the user closed it.
    this.preference = context.workspaceState.get('overseer.arrangement', 'auto');
    this.defaultWorkspace = true; // Shared VS Code/standalone default: Agent view left, orchestration right.
    this.current = undefined; // 'chat' | 'split' | 'grid'
    this.runId = undefined;
    this.changed = new Map(); // root run id -> changed file count
    this.editing = new Map(); // selected run id -> source run and tool of an announced edit
    this.openingFirstEdit = new Set();
    this.lastTool = new Map(); // run id -> the id of its latest tool call (a file edit names its file right after)
    this.quiet = 0; // > 0 while Overseer itself closes reviews
    this.popped = undefined; // { runId, group }: the review popped out into its own window (AC-251)
    this.takeover = false; // the dashboard takes the whole editor area (and gives it back on exit)
    client.on('event', event => this.onEvent(event).catch(error => log('arrangement: ' + error.message)));
    review.onClosed = runId => this.onReviewClosed(runId);
  }

  defaultActive() { return this.defaultWorkspace; }
  primaryTab(tab) { return this.center.isPrimaryTab ? this.center.isPrimaryTab(tab) : /overseer\.center$/.test(tab?.input?.viewType || ''); }

  setPreference(value) {
    this.preference = value;
    this.context.workspaceState.update('overseer.arrangement', value);
  }

  async changes(run) {
    try {
      const c = await this.client.request('workspace.changes', { workspace_id: run.workspace_id });
      this.changed.set(run.id, c.files || 0);
    } catch { this.changed.set(run.id, 0); }
    return this.changed.get(run.id);
  }

  /**
   * Shows the Agent in the Agent view. Resolves when it is on screen, with `loaded` for when its
   * files are read. An Agent that cannot be shown gets a plain page in its place.
   */
  async show(runId, options) {
    const run = this.model.run(runId);
    if (!run) return this.gone(runId);
    try { return await this.place(run, options); }
    catch (error) { return this.cannotShow(run, error); }
  }

  /** The Agent is no longer in Overseer: its slot says so. */
  async gone(runId) {
    this.log(`arrangement: ${runId} is not in Overseer any more`);
    return this.cannotShow({ id: runId, title: 'Agent', gone: true }, undefined, 'This agent is no longer in Overseer.');
  }

  /** The Agent's slot says in plain words that it could not be shown; the reason goes to the log. */
  async cannotShow(run, error, reason = 'This agent could not be shown. Click it again to try once more.') {
    if (error) this.log(`arrangement: ${run.id} could not be shown: ${error.stack || error.message}`);
    // Outside the Overseer layout there is no slot to say it in.
    if (!this.empty || !this.defaultActive() || this.detachedAgentView?.()) { if (error) throw error; return undefined; }

    const column = this.empty.panel?.viewColumn || this.review.manager.viewFor?.(this.runId)?.viewColumn || (await this.workspaceLayout()).inspection;
    await this.empty.open(column, run, reason);
    await this.closeReviews();
    this.current = 'split'; this.persist();
    return undefined;
  }

  async place(run, { follow, force } = {}) {
    // Standalone: a popped-out Agent Chat shows the selected Agent's chat (whatever its files).
    this.followChat?.(run.id);
    // Standalone windows retain this exact actor independently of global tree selection.
    if (this.detachedRun?.(run.id)) {
      const panel = this.review.manager.panelFor(run.id)?.panel;
      // The following Agent view window already shows it: selected, without pulling focus across screens.
      const following = this.agentViewShows?.(run.id);
      if (following) this.runId = run.id;
      if (panel) { panel.reveal(panel.viewColumn, !!following); return; }
    }
    this.runId = run.id;
    const ws = this.model.workspace(run.workspace_id);
    const reviewable = ws && !ws.removed_ms;
    // Standalone Agent view window: the selected Agent's Agent view shows there; main keeps the
    // conversation. An Agent without files leaves that window on the Agent it shows.
    if (this.detachedAgentView?.()) {
      if (reviewable) await this.followAgentView(run.id, { follow });
      this.current = 'split'; this.persist(); return;
    }
    if (!reviewable) {
      const columns = await this.workspaceLayout();
      if (this.empty) await this.empty.open(columns.inspection, run, this.review.unavailable?.(run, ws) || 'Files are not available for this Agent.');
      await this.closeReviews(); // Never leave the previous Agent presented as this selection.
      this.current = 'split'; this.persist(); return;
    }
    // The review is in its own window: that window follows the agent now shown (AC-251).
    if (this.popped) { await this.chatOnly(); if (reviewable) await this.popTo(run.id, { follow }); return; }
    const split = this.defaultActive() || force || (this.preference === 'auto' && await this.changes(run) > 0);
    if (split) return this.split(run.id, { follow });
    await this.chatOnly();
    return undefined;
  }

  /** The main window's editor groups (a review popped out into its own window is not one of them). */
  mainGroups() {
    return vscode.window.tabGroups.all.filter(g => !(this.popped && g === this.popped.group) && !this.detachedGroup?.(g));
  }

  /** AC-244: the owner split the editor area; Overseer places its views beside their groups. */
  beside() {
    const groups = this.mainGroups();
    // The initial inspector may still contain the owner's code before an Agent is picked.
    // Its reserved two-column layout is already ours; do not append a third chat group.
    // The standalone app's three fixed slots (Agent view | Agent grid | Overseer chat) are ours too.
    const gridSlot = this.slotGeometry && groups.length === 3 && groups.some(group => group.tabs.length && group.tabs.every(tab => /overseer\.grid$/.test(tab.input?.viewType || '')));
    const defaultPair = this.defaultActive() && (groups.length === 2 || gridSlot) && groups.some(group => group.tabs.some(tab => this.primaryTab(tab)));
    return !this.takeover && !defaultPair && besideOwner(groups);
  }

  /** The column for a new Overseer view beside the owner's groups: a new group on the right. */
  besideColumn() {
    const cols = this.mainGroups().map(g => g.viewColumn);
    return Math.max(0, ...cols) + 1;
  }

  /** Establish the default once; ordinary selections never reset the owner's split sizes.
   * Existing text/dirty tabs stay in their groups; no close/save/reopen operation occurs here.
   */
  async workspaceLayout({ reset = false, preserveFocus = true } = {}) {
    if (this.detachedCenter?.()) return { inspection: vscode.ViewColumn.One, conversation: this.center.panel?.viewColumn };
    // The Agent view is in its own window: main is the conversation, with the grid (if open) left of it.
    if (this.detachedAgentView?.()) {
      await this.center.open({ column: this.center.panel?.viewColumn || vscode.ViewColumn.One, preserveFocus });
      return { inspection: vscode.ViewColumn.Beside, conversation: this.center.panel?.viewColumn };
    }
    await this.center.hydratePrimary?.();
    const groups = this.mainGroups();
    const preserveOwnerLayout = reset && groups.length >= 2 && groups.some(group => group.tabs.some(tab => !isOurs(tab)));
    const resetGeometry = reset && !preserveOwnerLayout;
    if (resetGeometry || groups.length < 2) {
      // Standalone: the fixed slots' own sizes, so a reset never merges the grid's slot into the chat's.
      await vscode.commands.executeCommand('vscode.setEditorLayout', (groups.length >= 2 && await this.slotGeometry?.()) || SPLIT);
    }
    const current = this.mainGroups();
    const previous = current.find(group => group.tabs.some(tab => this.primaryTab(tab)));
    // Existing multi-group code layouts keep their tabs/groups. Add Overseer beside
    // them; splitBeside creates its inspector when an Agent is actually selected.
    const ownerLayout = !reset && groups.length >= 2 && this.beside();
    const privatePrevious = previous?.tabs.every(isOurs) ? previous : undefined;
    let conversation = resetGeometry || groups.length < 2 ? vscode.ViewColumn.Two : ownerLayout ? (privatePrevious?.viewColumn || this.besideColumn()) : previous?.viewColumn > 1 ? previous.viewColumn : vscode.ViewColumn.Two;
    // Standalone: Overseer chat's slot is the rightmost; with the grid open that is the third column.
    if (this.slotGeometry && !ownerLayout && previous && previous.viewColumn === Math.max(...current.map(group => group.viewColumn))) conversation = previous.viewColumn;
    let readinessPolls = 100;
    const ready = async predicate => {
      while (!predicate() && readinessPolls-- > 0) await new Promise(resolve => setTimeout(resolve, 10));
      return predicate();
    };
    let appendedInspection = false;
    if (preserveOwnerLayout) {
      // Reuse an owned adjacent pair. Otherwise create the inspection first so
      // VS Code does not clamp a skipped column onto an unrelated editor group.
      const inspection = privatePrevious && current.find(group => group.viewColumn === privatePrevious.viewColumn - 1 &&
        group.tabs.length && group.tabs.every(isOurs) && !group.tabs.some(tab => this.primaryTab(tab)));
      if (inspection) conversation = privatePrevious.viewColumn;
      else {
        const column = this.besideColumn();
        await this.empty.open(column);
        const anchored = () => this.mainGroups().some(group => group.viewColumn === this.empty.panel?.viewColumn &&
          group.viewColumn === this.besideColumn() - 1 && group.tabs.some(tab => InspectionEmpty.isTab(tab)));
        if (!await ready(anchored)) throw new Error('The preserved-layout inspection anchor was not acknowledged.');
        conversation = this.empty.panel.viewColumn + 1;
        appendedInspection = true;
      }
    }
    const originalPrimary = this.center.panel;
    // Moving the only editor out of its group removes that group and renumbers the
    // destination. Anchor the intended inspection with its real component first.
    if (originalPrimary && previous?.viewColumn === conversation - 1 && previous.tabs.length &&
        previous.tabs.every(tab => this.primaryTab(tab)) && this.defaultActive() && this.empty) {
      await this.empty.open(conversation - 1);
      const anchored = () => this.center.panel === originalPrimary && this.empty.panel?.viewColumn === conversation - 1 &&
        this.mainGroups().some(group => group.viewColumn === conversation - 1 && group.tabs.some(tab => InspectionEmpty.isTab(tab)));
      if (!await ready(anchored)) throw new Error('The native inspection anchor was not acknowledged.');
    }
    await this.center.open({ column: conversation, preserveFocus });
    // A restored panel's reveal is asynchronous. Do not create the inspection or
    // focus using its old column while the exact native primary is still moving.
    const primary = this.center.panel;
    const arrived = () => {
      const native = this.mainGroups().filter(group => group.tabs.some(tab => this.primaryTab(tab)));
      // Moving a sole primary tab out of an earlier group can remove that group.
      // The appended inspector and primary then renumber together; follow their
      // actual acknowledged identities instead of the requested old column.
      const target = appendedInspection ? this.empty.panel?.viewColumn + 1 : conversation;
      const inspectionReady = !appendedInspection || this.mainGroups().some(group => group.viewColumn === target - 1 && group.tabs.some(tab => InspectionEmpty.isTab(tab)));
      return inspectionReady && (!originalPrimary || primary === originalPrimary) && this.center.panel === primary && primary?.viewColumn === target && native.length === 1 && native[0].viewColumn === target;
    };
    if (!await ready(arrived)) throw new Error('The primary native workspace column was not acknowledged.');
    if (appendedInspection) conversation = primary.viewColumn;
    // Standalone: the grid goes back to its own middle slot (a slot made left of the chat moves the chat right).
    if (reset && !this.detachedGrid?.() && this.grid?.panel) this.grid.panel.reveal(this.gridSlot ? await this.gridSlot() : conversation - 1, true);
    if (this.agentViewColumn) conversation = this.mainGroups().find(group => group.tabs.some(tab => this.primaryTab(tab)))?.viewColumn || conversation;
    // The Agent view's slot: left of the grid and the chat, never the grid's.
    const inspection = this.agentViewColumn ? await this.agentViewColumn(conversation) : conversation - 1;
    if (reset && this.runId && !this.detachedRun?.(this.runId)) this.review.manager.panelFor(this.runId)?.panel.reveal(inspection, true);
    this.chatShare = resetGeometry || groups.length < 2 ? SPLIT.groups[1].size : this.chatShare;
    return { inspection, conversation };
  }

  async showEmptyInspection(columns) {
    if (!this.empty || !this.defaultActive()) return;
    // Standalone (AC-66): no Agent view while it has no Agent to
    // show. Overseer chat takes the width the Agent view would have had.
    if (this.slotGeometry) { await this.dropAgentView(); return; }
    const column = this.empty.panel?.viewColumn || (this.beside() ? columns.conversation : columns.inspection);
    await this.empty.open(column);
    if (column === columns.conversation) await this.center.open({ column: column + 1, preserveFocus: true });
  }

  /** Whether the main window's Agent view shows an Agent (its review, or the page of an Agent without files). */
  agentShown() {
    if (!this.runId) return false;
    return !!this.review.manager.viewFor(this.runId) || this.empty?.actor?.id === this.runId;
  }

  /**
   * Standalone: the Agent view's slot leaves the main window. The empty inspection (and the empty
   * New agent view) close, and an editor group left empty in main goes too, so Overseer chat and the
   * grid share all the width. An Agent's own view is never closed here.
   */
  async dropAgentView() {
    if (!this.empty) return;
    if (this.empty.web && this.empty.actor && this.empty.actor.id === this.runId) return;
    this.quiet++;
    try {
      await this.empty.dispose();
      if (this.closeEmptyGroups) await this.closeEmptyGroups();
    } finally { this.quiet--; }
  }

  /**
   * Standalone New Agent (AC-66): an empty Agent view in the Agent view's slot, left of the grid and
   * Overseer chat. The composer starts the agent; its own Agent view then takes this place.
   */
  async newAgentView() {
    if (!this.empty?.openNew) return false;
    const conversation = this.center.panel?.viewColumn || this.besideColumn();
    if (!this.center.panel && !this.detachedCenter?.()) await this.center.open({ column: conversation, preserveFocus: true });
    if (this.detachedAgentView?.()) return false;
    await this.closeReviews();
    this.runId = undefined;
    await this.reviewSlotGone();
    const column = this.agentViewColumn ? await this.agentViewColumn(this.center.panel?.viewColumn || conversation) : conversation - 1;
    await this.empty.openNew(column);
    // The new slot starts at an even split: give the slots their remembered widths.
    await this.fitSlots?.();
    this.current = 'split'; this.persist();
    return true;
  }

  /** Waits (1 s at most) for a closed review's tab and slot to go, so its old column is never reused for another view. */
  async reviewSlotGone() {
    const shown = () => this.mainGroups().some(group => group.tabs.some(tab => /overseer\.review$/.test(tab.input?.viewType || '')));
    for (let i = 0; i < 40 && shown(); i++) await new Promise(resolve => setTimeout(resolve, 25));
    await this.closeEmptyGroups?.();
  }

  /** Standalone: closes the main window's Agent view; Overseer chat takes its width. */
  async closeAgentView() {
    const panel = this.runId && !this.detachedRun?.(this.runId) ? this.review.manager.viewFor(this.runId) : undefined;
    if (panel) { panel.dispose(); return; } // onReviewClosed gives the width back (chatOnly).
    this.runId = undefined;
    await this.dropAgentView();
  }

  /** The chat (or composer) alone in the middle. */
  async chatOnly() {
    if (this.defaultActive()) {
      // Standalone with no Agent in the Agent view: Overseer chat alone (beside the grid, if it is
      // open). The layout is not rebuilt first, so the chat never flickers through a split.
      if (this.slotGeometry && !this.detachedAgentView?.() && !this.agentShown()) {
        if (!this.detachedCenter?.()) { await this.center.hydratePrimary?.(); if (!this.center.panel) await this.center.open({ column: this.besideColumn(), preserveFocus: false }); }
        await this.dropAgentView();
        this.current = 'split'; this.persist(); return;
      }
      const columns = await this.workspaceLayout({ preserveFocus: false });
      if (!this.detachedAgentView?.() && (!this.runId || !this.review.manager.viewFor(this.runId))) await this.showEmptyInspection(columns);
      this.current = 'split'; this.persist(); return;
    }
    if (this.detachedCenter?.()) {
      await this.center.open({ column: this.center.panel?.viewColumn || vscode.ViewColumn.One });
      return;
    }
    await this.closeReviews(this.popped?.runId);
    if (this.popped || this.beside()) {
      // Beside the owner's groups (or with the review in its own window): no layout is rebuilt.
      const column = this.center.panel?.viewColumn || this.besideColumn();
      await this.center.open({ column });
      this.current = 'chat';
      this.persist();
      return;
    }
    if (this.current !== 'chat' && this.current !== 'grid') await vscode.commands.executeCommand('vscode.setEditorLayout', SINGLE);
    await this.center.open({ column: vscode.ViewColumn.One });
    this.current = 'chat';
    this.persist();
  }

  /** The review on the left, the chat on the right. */
  async split(runId, { follow, restoreShare } = {}) {
    if (this.detachedAgentView?.()) { await this.followAgentView(runId, { follow }); this.runId = runId; this.current = 'split'; this.persist(); return; }
    const typingPanel = this.center.panel?.active ? this.center.panel : undefined;
    if (this.defaultActive() && !this.popped) {
      if (!this.detachedCenter?.() && this.beside()) {
        if (this.empty?.panel) {
          const view = await this.review.present(runId, { viewColumn: this.empty.panel.viewColumn, preserveFocus: true, follow });
          this.empty.dispose(); await this.closeReviews(runId);
          this.current = 'split'; this.runId = runId; this.persist(); return this.loading(runId, view);
        }
        await this.splitBeside(runId, { follow }); return;
      }
      const columns = await this.workspaceLayout();
      const view = await this.review.present(runId, { viewColumn: this.detachedRun?.(runId) ? this.review.manager.panelFor(runId)?.panel.viewColumn : columns.inspection, preserveFocus: true, follow });
      this.empty?.dispose();
      await this.closeReviews(runId);
      this.current = 'split'; this.runId = runId; this.persist();
      if (typingPanel && this.center.panel === typingPanel && typingPanel.active) this.center.focus?.('chat', { restoreOnly: true });
      return this.loading(runId, view);
    }
    if (this.detachedCenter?.()) {
      await this.review.open(runId, { viewColumn: this.review.manager.panelFor(runId)?.panel.viewColumn || vscode.ViewColumn.One, follow });
      await this.closeReviews(runId);
      this.current = 'split'; this.runId = runId; this.persist(); return;
    }
    if (this.popped) { await this.chatOnly(); await this.popTo(runId, { follow }); return; }
    if (this.beside()) { await this.splitBeside(runId, { follow }); return; }
    // Review first (in the chat's group when chat is alone), then move the exact
    // primary panel right. Native tab pinning is verified through the public Tab API.
    await this.review.open(runId, { viewColumn: vscode.ViewColumn.One, preserveFocus: true, follow });
    // Keep the old tab until its replacement is open: closing a group's last tab first makes
    // VS Code remove the group and recreate an equal-width split on the next agent switch.
    await this.closeReviews(runId);
    await this.moveChatRight();
    // In the Overseer window (AC-264) the review keeps the wide column even when its group was rebuilt.
    if (this.current !== 'split') {
      const share = restoreShare || SPLIT.groups[1].size;
      await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: [{ size: 1 - share }, { size: share }] });
      this.chatShare = share;
    }
    // Leaving the grid restores the exact split the owner had before it. A fresh split may still
    // widen a narrow chat to its minimum usable width.
    if (!restoreShare) await this.fitChat();
    this.current = 'split';
    this.persist();
    // Final sizing can blur a reply after its owned move. The renderer still
    // checks native keyboard ownership and any newer owner selection.
    if (typingPanel && this.center.panel === typingPanel && typingPanel.active) this.center.focus?.('chat', { restoreOnly: true });
  }

  /** The view is on screen; its files are still being read. A failure is said in the view, and logged here. */
  loading(runId, view) {
    const loaded = view.loaded.catch(error => { this.log(`arrangement: ${runId} did not load: ${error.stack || error.message}`); });
    return { loaded };
  }

  /** AC-244: the review and the chat side by side, right of the owner's groups; their groups stay. */
  async splitBeside(runId, { follow } = {}) {
    const originalPrimary = this.center.panel;
    // dispose() returns before native empty-group removal/column renumbering. Capture only
    // groups made entirely of reviews this operation actually closes, never owner/kept tabs.
    const closingPanels = [...(this.review.manager?.panels || [])].filter(([session]) => {
      const id = session.overseer?.runId;
      return id !== runId && !this.detachedRun?.(id) && id !== this.popped?.runId;
    }).map(([, panel]) => panel);
    const closeEmpty = vscode.workspace.getConfiguration('workbench.editor').get('closeEmptyGroups', true);
    const closingTabs = this.mainGroups().flatMap(group => group.tabs).filter(tab =>
      tab.input?.viewType?.endsWith('overseer.review') && closingPanels.some(panel => panel.viewColumn === tab.group.viewColumn && panel.title === tab.label));
    const closingGroups = closeEmpty ? this.mainGroups().filter(group => group.tabs.length && group.tabs.every(tab => closingTabs.includes(tab))) : [];
    let readinessPolls = 100;
    const ready = async predicate => {
      while (!predicate() && readinessPolls-- > 0) await new Promise(resolve => setTimeout(resolve, 10));
      return predicate();
    };
    await this.closeReviews(runId);
    const closureAcknowledged = () => {
      if (this.center.panel !== originalPrimary) return false;
      const groups = this.mainGroups(), tabs = groups.flatMap(group => group.tabs).filter(tab => this.primaryTab(tab));
      return closingTabs.every(tab => !groups.some(group => group.tabs.includes(tab))) && closingGroups.every(group => !groups.includes(group)) && (!originalPrimary || (tabs.length === 1 && tabs[0].group.viewColumn === originalPrimary.viewColumn));
    };
    if (!await ready(closureAcknowledged)) { this.log('arrangement: native review closure/primary column not acknowledged'); return; }
    const chatGroup = () => this.mainGroups().find(g => g.tabs.some(t => this.primaryTab(t)));
    const privateChatGroup = () => {
      const group = chatGroup();
      return group && group.tabs.every(isOurs) ? group : undefined;
    };
    // reveal() requests a move. The tab groups update asynchronously, so wait for the
    // chat to leave the owner's group before choosing where to open the review.
    if (!privateChatGroup()) {
      await this.center.open({ column: this.besideColumn(), preserveFocus: true });
      if (!await ready(() => !!privateChatGroup())) { this.log('arrangement: private primary group not acknowledged'); return; }
    }
    const column = privateChatGroup()?.viewColumn || this.besideColumn();
    const reviewPanel = await this.review.open(runId, { viewColumn: column, preserveFocus: true, follow });
    // Move only the exact primary to the review's right. An active-editor command
    // can otherwise race this review's native activation and move the review.
    const reviewTab = () => {
      const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input?.viewType?.endsWith('overseer.review') && t.label === reviewPanel?.title && t.group.viewColumn === reviewPanel?.viewColumn);
      return tabs.length === 1 ? tabs[0] : undefined;
    };
    await ready(() => !!reviewTab());
    if (this.center.panel && privateChatGroup()?.viewColumn === column && reviewTab()?.group.viewColumn === column) {
      const panel = this.center.panel, destination = column + 1;
      const arrived = () => {
        const tabs = this.mainGroups().flatMap(g => g.tabs).filter(t => this.primaryTab(t));
        return this.center.panel === panel && panel.viewColumn === destination && tabs.length === 1 && tabs[0].group.viewColumn === destination;
      };
      if (this.center.reveal) await this.center.reveal(destination, true); else panel.reveal(destination, true);
      await ready(() => this.center.panel !== panel || arrived());
      if (!arrived()) this.log('arrangement: the exact primary did not arrive beside the review');
    }
    this.current = 'split';
    this.persist();
  }

  /** The chat keeps at least 360 px beside the review (AC-77): widen its column on small windows. */
  async fitChat() {
    if (this.beside() || this.popped) return;
    const size = await this.center.measure?.();
    if (!size || !size.w) return;
    // About a third, but never under 360 px (up to half the editor area on small windows).
    const current = this.chatShare || SPLIT.groups[1].size;
    const editorWidth = size.w / current;
    const share = Math.max(SPLIT.groups[1].size, Math.min(0.5, 372 / editorWidth));
    if (Math.abs(share - current) < 0.02) return;
    await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: [{ size: 1 - share }, { size: share }] });
    this.chatShare = share;
  }

  /** Moves the exact primary panel to the second column, preserving native focus. */
  async moveChatRight() {
    const panel = this.center.panel;
    if (!panel) { await this.center.open({ column: vscode.ViewColumn.Two, preserveFocus: true }); return; }
    // Bind this operation to the actual tab and panel, not any later primary/replacement.
    const tab = vscode.window.tabGroups.all.flatMap(g => g.tabs).find(t => this.primaryTab(t));
    const chatHadFocus = this.center.panel === panel && panel.active && !!tab && vscode.window.tabGroups.activeTabGroup.activeTab === tab;
    if (!tab) { this.log('arrangement: the primary chat tab is not available to move'); return; }
    if (tab.group.viewColumn === vscode.ViewColumn.Two) return;
    if (this.center.panel !== panel) return;
    // The public API targets this exact panel. An active-editor command races a
    // newly opened review and can move the wrong editor after the focus check.
    // preserveFocus also leaves a native picker or unrelated editor in control.
    const destinationTab = () => {
      const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => this.primaryTab(t) && t.input?.viewType === tab.input?.viewType);
      return panel.viewColumn === vscode.ViewColumn.Two && tabs.length === 1 && tabs[0].group.viewColumn === vscode.ViewColumn.Two ? tabs[0] : undefined;
    };
    if (this.center.reveal) await this.center.reveal(vscode.ViewColumn.Two, true); else panel.reveal(vscode.ViewColumn.Two, true);
    // Reuse the existing bounded native handoff budget, observing the actual
    // destination rather than repeating a move or requesting keyboard focus.
    for (let i = 0; i < 50 && this.center.panel === panel && !destinationTab(); i++) await new Promise(r => setTimeout(r, 10));
    // VS Code replaces the Tab object when moving it. Rebind only the single
    // current primary in its actual destination, while retaining exact ownership
    // of the original panel. A different editor, duplicate or replacement wins.
    const movedTab = destinationTab();
    if (this.center.panel !== panel || !panel.active || panel.viewColumn !== vscode.ViewColumn.Two ||
      !movedTab || movedTab.group.viewColumn !== vscode.ViewColumn.Two || vscode.window.tabGroups.activeTabGroup.activeTab !== movedTab) return;
    // Never reveal the already active moved panel again. A native picker can own
    // keyboard focus while this editor tab remains active; the renderer decides
    // whether the incidental reply restoration still owns its document/input.
    if (chatHadFocus) this.center.focus?.('chat', { restoreOnly: true });
  }

  /** The grid takes the editor area; leaving it returns to the arrangement before (AC-79). */
  async enterGrid() {
    if (this.defaultActive()) {
      // The grid opens as the independent inspection pane, without replacing the conversation.
      // Standalone: the grid's own middle slot, or its own window when it is popped out.
      if (this.placeGrid) { await this.placeGrid(); this.center.setMode('composer'); return; }
      const columns = await this.workspaceLayout();
      await this.grid.open({ column: this.grid.panel?.viewColumn || columns.inspection });
      this.grid.setMode('grid');
      this.center.setMode('composer');
      return;
    }
    if (this.current === 'grid') return;
    this.beforeGrid = this.current;
    await this.closeReviews();
    await vscode.commands.executeCommand('vscode.setEditorLayout', SINGLE);
    await this.center.open({ column: vscode.ViewColumn.One });
    this.current = 'grid';
  }

  /** AC-105: clicking a tile tracks its agent: the review opens beside the grid, following it. */
  async track(runId) {
    if (this.current !== 'grid' && this.current !== 'grid-track') return;
    const run = this.model.run(runId);
    if (!run) return;
    const first = this.current === 'grid';
    this.tracked = run.id;
    await this.closeReviews(run.id);
    await this.review.open(run.id, { viewColumn: vscode.ViewColumn.Two, preserveFocus: true, follow: true });
    if (first) await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: 0, groups: [{ size: 0.6 }, { size: 0.4 }] });
    this.current = 'grid-track';
    this.center.panel?.webview.postMessage({ type: 'tracked', runId: run.id });
  }

  /** Back to the grid alone (Escape or the grid's control); the grid's layout is untouched. */
  async untrack() {
    if (this.current !== 'grid-track') return;
    this.tracked = undefined;
    this.current = 'grid';
    await this.closeReviews();
    await vscode.commands.executeCommand('vscode.setEditorLayout', SINGLE);
    if (this.center.reveal) await this.center.reveal(vscode.ViewColumn.One, false); else this.center.panel?.reveal(vscode.ViewColumn.One, false);
    this.center.panel?.webview.postMessage({ type: 'tracked', runId: null });
  }

  async leaveGrid() {
    if (this.current === 'grid-track') { this.tracked = undefined; await this.closeReviews(); this.current = 'grid'; }
    if (this.current !== 'grid') return;
    this.current = 'chat';
    if (this.beforeGrid === 'split' && this.runId) await this.split(this.runId, { restoreShare: this.chatShare || SPLIT.groups[1].size });
    else await this.chatOnly();
  }

  async closeReviews(keepRunId) {
    await this.review.manager.restoreNativeTab?.().catch(error => this.log('arrangement: ' + error.message));
    this.quiet++;
    try {
      this.review.manager.closeShells?.(keepRunId);
      for (const [session, panel] of [...this.review.manager.panels]) {
        if (session.overseer?.runId === keepRunId) continue;
        if (this.detachedRun?.(session.overseer?.runId)) continue;
        // The review in its own window stays there; only another review replaces it (popTo).
        if (this.popped && session.overseer?.runId === this.popped.runId) continue;
        panel.dispose();
      }
    } finally { this.quiet--; }
  }

  onReviewClosed(runId) {
    // AC-251: the popped-out review's window was closed (or its tab): the review comes back to the
    // main window beside the chat.
    if (!this.quiet && this.popped && runId === this.popped.runId) {
      this.popped = undefined;
      this.log(`arrangement: the review of ${runId} left its own window; back beside the chat`);
      this.current = 'chat';
      setTimeout(() => { if (this.runId === runId) this.split(runId).catch(error => this.log('arrangement: ' + error.message)); }, 0);
      return;
    }
    // Standalone: the owner closed the Agent view window; its Agent returns to its slot.
    if (!this.quiet && this.agentViewClosed?.(runId)) return;
    // Closing the tracked review is the same as going back to the grid alone.
    if (!this.quiet && this.current === 'grid-track' && runId === this.tracked) {
      this.tracked = undefined; this.current = 'grid';
      this.center.panel?.webview.postMessage({ type: 'tracked', runId: null });
      return;
    }
    if (this.quiet || runId !== this.runId || this.current !== 'split') return;
    // A disposed panel precedes native tab/group removal. Rebuilding from those stale
    // columns can put the primary and its empty inspection into the same surviving group.
    if (this.defaultActive()) {
      const primary = this.center.panel, groups = this.mainGroups();
      const live = [...this.review.manager.panels.values(), ...[...this.review.manager.shells.values()].map(entry => entry.panel)];
      const closingTabs = groups.flatMap(group => group.tabs).filter(tab => tab.input?.viewType?.endsWith('overseer.review') &&
        !live.some(panel => panel.title === tab.label && panel.viewColumn === tab.group.viewColumn));
      const closeEmpty = vscode.workspace.getConfiguration('workbench.editor').get('closeEmptyGroups', true);
      // VS Code can remove the Tab before invoking this panel-disposal callback,
      // leaving its now-empty inspection group pending removal for another native event.
      // Only that immediately-left owned role qualifies; never await arbitrary empty groups.
      const closingGroups = closeEmpty ? groups.filter(group =>
        (group.tabs.length && group.tabs.every(tab => closingTabs.includes(tab))) ||
        (!group.tabs.length && group.viewColumn === primary?.viewColumn - 1 && !live.some(panel => panel.viewColumn === group.viewColumn))) : [];
      this.runId = undefined; // Keep the independent primary's exact actor, draft and mode.
      this.setPreference('chat'); this.current = 'split-closing';
      setTimeout(() => (async () => {
        const stillClosing = () => this.current === 'split-closing' && !this.runId && this.center.panel === primary;
        const acknowledged = () => {
          const current = this.mainGroups(), tabs = current.flatMap(group => group.tabs).filter(tab => this.primaryTab(tab));
          return closingTabs.every(tab => !current.some(group => group.tabs.includes(tab))) && closingGroups.every(group => !current.includes(group)) &&
            (!primary || (tabs.length === 1 && tabs[0].group.viewColumn === primary.viewColumn));
        };
        for (let n = 0; n < 100 && stillClosing() && !acknowledged(); n++) await new Promise(resolve => setTimeout(resolve, 10));
        if (!stillClosing()) return;
        if (!acknowledged()) { this.log('arrangement: closed inspection native columns not acknowledged'); return; }
        await this.chatOnly();
      })().catch(error => this.log('arrangement: ' + error.message)), 0);
      return;
    }
    this.setPreference('chat'); this.current = 'split-closing';
    setTimeout(() => this.chatOnly().catch(error => this.log('arrangement: ' + error.message)), 0);
  }

  /** Opening a review by hand brings the review back for every agent. */
  async openReview(runId, opts = {}) {
    this.setPreference('auto');
    const run = this.model.run(runId);
    if (run) {
      this.runId = run.id;
      await this.split(this.runId, opts);
    }
  }

  async onEvent(event) {
    if (!this.runId || this.current !== 'chat' || this.preference !== 'auto' || this.popped || this.openingFirstEdit.has(this.runId)) return;
    if (!['tool', 'file_activity', 'tool_result', 'turn_done'].includes(event.kind)) return;
    const run = this.model.run(event.run_id);
    const selected = this.model.run(this.runId);
    if (!run || !selected || run.workspace_id !== selected.workspace_id) return;
    if (event.kind === 'tool') { this.lastTool.set(event.run_id, event.payload?.id); return; }
    // The agent's first edit brings the review forward (AC-73), within 500 ms of the write. A
    // harness names the file when it starts the edit (Claude, before its permission request): the
    // review's lookups are done then, and the tool's successful end is the edit, with no second
    // question to the daemon (counting changes takes it a few hundred milliseconds on a loaded Mac).
    if (event.kind === 'tool_result') {
      const edit = this.editing.get(selected.id);
      if (!edit || edit.runId !== event.run_id || event.payload?.id !== edit.toolId) return;
      this.editing.delete(selected.id);
      if (event.payload?.status === 'completed' && !event.payload?.is_error) await this.openFirstEdit(selected.id);
      return;
    }
    // Bind the announcement before starting asynchronous lookups. A quick
    // tool completion can arrive while those lookups are still in flight.
    const toolId = this.lastTool.get(event.run_id);
    if (event.kind === 'file_activity' && toolId) this.editing.set(selected.id, { runId: event.run_id, toolId });
    const [changed] = await Promise.all([this.changes(selected), this.review.prepare?.(selected.id)]);
    if (changed > 0) await this.openFirstEdit(selected.id);
  }

  async openFirstEdit(runId) {
    if (this.current !== 'chat' || this.runId !== runId || this.preference !== 'auto' || this.popped || this.openingFirstEdit.has(runId)) return;
    this.openingFirstEdit.add(runId);
    this.editing.delete(runId);
    try { await this.split(runId, { follow: true }); }
    finally { this.openingFirstEdit.delete(runId); }
  }

  persist() {
    this.context.workspaceState.update('overseer.arrangementState', { current: this.current, runId: this.runId });
  }

  // ---- AC-251: the review (Follow) in its own window ----

  /**
   * Moves the agent's review into its own window with VS Code's "Move Editor into New Window"
   * (auxiliary windows, VS Code 1.85+). The review stays live there; the main window keeps
   * Overseer and the chat. Returns false when VS Code could not move it.
   */
  async popOut(runId, { follow } = {}) {
    const run = this.model.run(runId);
    if (!run) return false;
    if (this.popped?.runId === run.id) return true;
    if (this.popped) { await this.popTo(run.id, { follow }); return true; }
    let entry = this.review.manager.panelFor(run.id);
    if (!entry) { await this.review.open(run.id, { viewColumn: undefined, preserveFocus: true, follow }); entry = this.review.manager.panelFor(run.id); }
    const panel = entry?.panel;
    if (!panel) return false;
    // "Move Editor into New Window" moves the active editor: bring the review forward, focused.
    panel.reveal(panel.viewColumn, false);
    for (let i = 0; i < 60 && !(panel.active && vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType?.endsWith('overseer.review')); i++) await new Promise(r => setTimeout(r, 25));
    const reviewGroup = () => vscode.window.tabGroups.all.find(g => g.tabs.some(t => t.input?.viewType?.endsWith('overseer.review')));
    const before = reviewGroup();
    try { await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow'); } catch (error) { this.log('pop out: ' + error.message); return false; }
    // The review's tab is then in a group of the new window.
    let group;
    for (let i = 0; i < 80 && !group; i++) {
      const g = reviewGroup();
      if (g && g !== before) group = g; else await new Promise(r => setTimeout(r, 50));
    }
    if (!group) return false;
    this.popped = { runId: run.id, group };
    this.runId = run.id;
    this.log(`arrangement: review of ${run.id} popped out (its window's group is column ${group.viewColumn}; main window: ${this.mainGroups().map(g => g.viewColumn).join(',')})`);
    if (this.current === 'split') this.current = 'chat';
    this.persist();
    return true;
  }

  /** The popped-out window shows another agent's review in place of the one it had. */
  async popTo(runId, { follow } = {}) {
    if (!this.popped || this.popped.runId === runId) return;
    const old = this.popped.runId;
    const group = vscode.window.tabGroups.all.includes(this.popped.group) ? this.popped.group : undefined;
    if (!group) { this.popped = undefined; return; }
    await this.review.open(runId, { viewColumn: group.viewColumn, preserveFocus: true, follow });
    this.popped = { runId, group };
    this.quiet++;
    try { for (const [session, panel] of [...this.review.manager.panels]) if (session.overseer?.runId === old) panel.dispose(); } finally { this.quiet--; }
    this.log(`arrangement: the review window now follows ${runId}`);
  }

  /** Brings the popped-out review back into the main window beside the chat (its window closes). */
  async popIn() {
    if (!this.popped) return false;
    const runId = this.popped.runId;
    this.quiet++;
    try { for (const [session, panel] of [...this.review.manager.panels]) if (session.overseer?.runId === runId) panel.dispose(); } finally { this.quiet--; }
    this.popped = undefined;
    this.current = 'chat';
    await this.split(runId);
    return true;
  }
}

module.exports = { Arrangement };
