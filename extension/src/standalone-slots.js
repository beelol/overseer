// The standalone app's main window has fixed slots for its three pieces (the Agent view, the
// Agent grid, Overseer chat) and no tabs to close anything with. A plain VSCodium editor that lands
// in one of those slots traps the owner. A click on a file shows it in its agent's Agent view; the
// guard here moves anything else that lands in a main-window group out at once: a file to the File
// window (file-window.js), and anything else (unsaved untitled text, a VSCodium page, a preview, a
// terminal) there too, as it is, as a tab. It runs on every tab change, at startup and on Reset
// Overseer Layout.
const vscode = require('vscode');
const path = require('path');
const { isOurs } = require('./layout');

/** A tab that is one of the app's pieces: an Overseer view, the empty inspection region, or the merge confirmation open beside an agent. */
const isPiece = tab => isOurs(tab) || /overseer\.merge$/.test(tab?.input?.viewType || '');
/** The file a native editor or diff shows (the changed side of a diff). */
function fileOf(tab) {
  const input = tab?.input;
  const uri = input instanceof vscode.TabInputTextDiff ? input.modified : input instanceof vscode.TabInputText ? input.uri : undefined;
  return uri && uri.scheme === 'file' ? uri.fsPath : undefined;
}
const inside = (root, file) => { const rel = path.relative(root, file); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : undefined; };

class StandaloneSlots {
  /**
   * `files` is the File window; `queue` runs a step after the window operation under way;
   * `relayout` gives the slots back their widths.
   */
  constructor({ context, model, review, arrangement, log, selected, files, queue, relayout }) {
    Object.assign(this, { model, review, arrangement, log, selected, files, queue, relayout });
    this.routing = false;
    this.ready = false;
    this.stuck = new WeakSet();
    // Live, from the end of startup on: every tab change is checked, whatever opened the editor.
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(() => this.watch()));
  }
  /** A tab changed: a stray in a main-window group is moved out, after the window operation under way. */
  watch() {
    if (!this.ready || this.routing || this.sweeping) return;
    if (!this.movable().length) return;

    this.sweeping = true;
    this.queue(() => this.sweep())
      .catch(error => this.log(`slots: ${error.message}`))
      .finally(() => { this.sweeping = false; this.watch(); });
  }
  /**
   * Inside the window queue: the strays go, then the slots get their widths back (a page such as
   * Settings has a minimum width, and while it was in a slot it pushed the dividers).
   */
  async sweep() {
    const moved = await this.route(this.movable());
    if (moved) await this.relayout?.();
  }
  /** Strays not already found unable to move. */
  movable() { return this.strays().filter(tab => !this.stuck.has(tab)); }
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
   * Strays that arrived in a main-window slot leave it for the File window, as tabs, unsaved text
   * included. A tab that could not move stays.
   */
  async route(tabs) {
    this.routing = true;
    let moved = 0;
    try {
      for (const tab of tabs) {
        const out = await this.files.adopt(tab).catch(error => { this.log(`slots: ${tab.label}: ${error.message}`); return false; });
        if (out) moved++; else this.stuck.add(tab);
        this.log(`slots: ${tab.label} ${out ? 'moved out of the main window' : 'could not move'} (it was in a fixed slot)`);
      }
    } finally { this.routing = false; }
    return moved;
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
  /**
   * After a relaunch: unknown groups after the last piece's, holding no piece. The main window's
   * groups come first in the editor columns, so these are windows the workbench brought back (the
   * File window, a window of its own), not slots.
   */
  restoredGroups() {
    const groups = this.arrangement.mainGroups?.() || [];
    const last = Math.max(0, ...groups.filter(group => group.tabs.some(isPiece)).map(group => group.viewColumn));
    return groups.filter(group => group.viewColumn > last && group.tabs.length && !group.tabs.some(isPiece));
  }
  /** Every main-window tab that is not a piece. */
  strays() { return (this.arrangement.mainGroups?.() || vscode.window.tabGroups.all).flatMap(group => group.tabs.filter(tab => !isPiece(tab) && !this.heldByDiffs(tab))); }
  /**
   * Startup, restore and Reset Overseer Layout: no fixed slot keeps a stray editor. Returns the
   * stray tabs left (ones that could not move). From the first call on, every tab change is watched.
   */
  async clear(why) {
    this.stuck = new WeakSet();
    const strays = this.strays();
    const moved = strays.length ? await this.route(strays) : 0;
    if (moved) await this.queue(() => this.relayout?.()).catch(() => {});

    const left = this.strays();
    if (strays.length) this.log(`slots: ${why}: ${strays.length - left.length} stray editor(s) moved out${left.length ? `, ${left.length} could not move` : ''}`);
    this.ready = true;
    return left;
  }
}

module.exports = { StandaloneSlots, fileOf, isPiece };
