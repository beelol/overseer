// The standalone app's main window has fixed slots for its three pieces (the Agent view, the
// Agent grid, Overseer chat) and no tabs to close anything with. An ordinary text editor or diff
// that lands in one of those slots traps the owner. Every file the app opens goes into the
// Agent's own Agent view instead; one that still arrives as a native editor is moved there, and
// on startup, restore and Reset Overseer Layout no slot is left holding a stray editor.
const vscode = require('vscode');
const path = require('path');
const { isOurs } = require('./layout');

/** A tab that is one of the app's pieces: an Overseer view, or the empty inspection region. */
const isPiece = tab => isOurs(tab);
/** The file a native editor or diff shows (the changed side of a diff). */
function fileOf(tab) {
  const input = tab?.input;
  const uri = input instanceof vscode.TabInputTextDiff ? input.modified : input instanceof vscode.TabInputText ? input.uri : undefined;
  return uri && uri.scheme === 'file' ? uri.fsPath : undefined;
}
const inside = (root, file) => { const rel = path.relative(root, file); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : undefined; };

class StandaloneSlots {
  constructor({ context, model, review, arrangement, log, selected }) {
    Object.assign(this, { model, review, arrangement, log, selected });
    this.routing = false;
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(event => {
      if (this.routing) return;
      // Live, an Agent's file moves into its surface. Anything else opened on purpose (a setting, a
      // mod's file) stays until the next startup or Reset, which clear every slot.
      const opened = event.opened.filter(tab => !isPiece(tab) && this.inMain(tab) && fileOf(tab) && this.agentFor(fileOf(tab)));
      if (opened.length) this.route(opened).catch(error => this.log(`slots: ${error.message}`));
    }));
  }
  inMain(tab) { return (this.arrangement.mainGroups?.() || vscode.window.tabGroups.all).includes(tab.group); }
  /** The Agent whose worktree holds `file`: the selected Agent first. */
  agentFor(file) {
    const runs = (this.model.state?.runs || []).filter(r => !r.parent_run_id);
    const first = this.selected?.();
    runs.sort((a, b) => (b.id === first) - (a.id === first));
    for (const run of runs) {
      const ws = this.model.workspace?.(run.workspace_id);
      const rel = ws && !ws.removed_ms && ws.path ? inside(ws.path, file) : undefined;
      if (rel) return { runId: run.id, rel };
    }
    return undefined;
  }
  /** The agent whose Agent view shows a run's files: its root, unless the run has a worktree of its own. */
  ownerOf(runId) {
    const run = this.model.run(runId);
    const root = this.model.rootRun?.(run) || run;
    return !root || root.workspace_id !== run.workspace_id ? runId : root.id;
  }
  /**
   * Show a file in the Agent view. `file` is absolute, or relative to `runId`'s worktree.
   * True when the surface took it.
   */
  async show(file, { runId, line, from } = {}) {
    let target;
    if (runId && !path.isAbsolute(file)) target = { runId, rel: file };
    else target = this.agentFor(file);
    if (!target) return false;
    const id = this.ownerOf(target.runId);
    await this.review.open(id);
    return this.review.manager.showSurfaceFile(id, target.rel, { line, from });
  }
  /**
   * Whether a tab holds unsaved edits. An editor the workbench restored after a reload (hot exit)
   * is not resolved yet, so its tab reads clean while its backup holds a draft (a review's unsaved
   * Diffs edit): closing it then raised "Do you want to save the changes you made to a.txt?" over
   * the window as the review resolved that document. Its document is resolved first (from its
   * backup), so the answer is the real one.
   */
  async unsaved(tab) {
    if (tab.isDirty) return true;
    const input = tab.input;
    const uri = input instanceof vscode.TabInputTextDiff ? input.modified : input instanceof vscode.TabInputText ? input.uri : undefined;
    if (!uri) return false;
    const doc = await Promise.resolve(vscode.workspace.openTextDocument(uri)).catch(() => undefined);
    return !!doc?.isDirty || tab.isDirty;
  }
  /** Native editors that arrived in a fixed slot: an Agent's file goes to its surface; the tab closes. */
  async route(tabs) {
    this.routing = true;
    try {
      let shown = false;
      for (const tab of tabs) {
        const file = fileOf(tab);
        // Unsaved edits are never discarded here (nor asked about); Reset says so instead.
        if (await this.unsaved(tab)) continue;
        const target = file && this.agentFor(file);
        await vscode.window.tabGroups.close(tab, true).then(undefined, () => {});
        if (target && !shown) shown = await this.show(file).catch(() => false);
        this.log(`slots: ${tab.label} ${target ? 'moved into the Agent view' : 'closed'} (it was in a fixed slot)`);
      }
    } finally { this.routing = false; }
  }
  /**
   * An unsaved file the Agent view's Diffs editor is editing. Its tab is the workbench's background
   * buffer for that edit (AC-99), part of the Agent view rather than a stray: Reset keeps it quietly
   * instead of asking the owner to save or revert (AC-305).
   */
  heldByDiffs(tab) {
    const input = tab?.input;
    if (!(input instanceof vscode.TabInputText)) return false;
    return !!this.review?.manager?.editing?.documents?.has(input.uri.toString());
  }
  /** Every main-window tab that is not a piece. */
  strays() { return (this.arrangement.mainGroups?.() || vscode.window.tabGroups.all).flatMap(group => group.tabs.filter(tab => !isPiece(tab) && !this.heldByDiffs(tab))); }
  /**
   * Startup, restore and Reset Overseer Layout: no fixed slot keeps a stray editor. The active one,
   * when it is an Agent's file, is shown in the surface. Returns the stray tabs left (unsaved ones).
   */
  async clear(why) {
    const strays = this.strays();
    if (!strays.length) return [];
    const active = strays.find(tab => tab.isActive && tab.group.isActive) || strays.find(tab => tab.isActive) || strays[0];
    await this.route([active, ...strays.filter(tab => tab !== active)]);
    const left = this.strays();
    this.log(`slots: ${why}: ${strays.length - left.length} stray editor(s) cleared${left.length ? `, ${left.length} with unsaved edits kept` : ''}`);
    return left;
  }
}

module.exports = { StandaloneSlots, fileOf, isPiece };
