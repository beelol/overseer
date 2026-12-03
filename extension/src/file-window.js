// The File window: one window of its own that Overseer opens, names and owns, holding the files the
// owner opens beside (⌘-click, ⌘Enter, Open beside) and Overseer's own documents (its log, the
// harness capabilities, an Auto usage record, a mod's file). Its tabs are VSCodium's real text
// editor, so extensions, language servers and linting work there, and each tab names the agent
// whose worktree holds the file. The main window keeps its three pieces: the guard
// (standalone-slots.js) moves anything else that lands there into this window, or, when it is not
// a file (unsaved untitled text, a VSCodium page), into a plain window of its own.
//
// This is the one place Overseer opens a VSCodium editor (test/unit/file-window.js checks it).
const vscode = require('vscode');
const path = require('path');
const settingsWrites = require('./settings-writes');

const ROLE = 'tool:files';
const TITLE = 'Files';
const LABELS = 'workbench.editor.customLabels.patterns';
const OWNED_LABELS = 'overseer.fileWindow.labels';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The name VSCodium's custom labels give a file: the part before its first dot, then the rest. */
function hasExtension(name) {
  const bare = name.replace(/^\.+/, '');
  return bare.includes('.') && !bare.endsWith('.');
}

/**
 * The custom-label patterns that name every file by its agent: two per worktree (files with and
 * without an extension), and one exact pattern per open file whose name the templates cannot spell.
 * `worktrees` is [{ root, agent }]; `files` the absolute paths open in the File window.
 */
function agentLabels(worktrees, files = []) {
  const patterns = {};
  for (const { root, agent } of worktrees) {
    patterns[`${root}/**/*.*`] = `\${filename}.\${extname} · ${agent}`;
    patterns[`${root}/**`] = `\${filename} · ${agent}`;
  }

  for (const file of files) {
    const owner = worktrees.find(({ root }) => file.startsWith(root + '/'));
    const name = path.basename(file);
    if (owner && !hasExtension(name)) patterns[file] = `${name} · ${owner.agent}`;
  }
  return patterns;
}

/** Settings `current` with Overseer's own patterns replaced by `wanted`; the owner's patterns stay. */
function mergeLabels(current, owned, wanted) {
  const merged = { ...(current || {}) };
  for (const key of owned) delete merged[key];
  return { ...merged, ...wanted };
}

/** How a tab moves out of the main window: 'file' to the File window, 'plain' to a window of its own. */
function moveKind(tab) {
  const input = tab?.input;
  if (input instanceof vscode.TabInputTextDiff) return 'file';
  if (!(input instanceof vscode.TabInputText)) return 'plain';
  return input.uri.scheme === 'untitled' ? 'plain' : 'file';
}

class FileWindow {
  constructor({ context, windows, model, log }) {
    Object.assign(this, { context, windows, model, log });
    this.group = undefined;
    this.plainGroups = new Set();
    this.labelsWritten = Promise.resolve();
    model?.emitter?.event?.(() => this.updateLabels());
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabGroups(() => this.forgetClosed()));
  }

  /** Whether `group` is the File window's or a plain window the guard made (never a main slot). */
  holds(group) {
    return !!group && (group === this.group || this.plainGroups.has(group)) && vscode.window.tabGroups.all.includes(group);
  }

  /**
   * Shows a file, or any text document, in the File window: a new tab there, or its tab brought
   * forward. `target` is a Uri, an absolute path or a TextDocument; `line` is 1-based.
   */
  show(target, { line, preserveFocus = false, end = false } = {}) {
    return this.windows.enqueue(() => this.showNow(target, { line, preserveFocus, end }), { propagate: true });
  }

  async showNow(target, { line, preserveFocus, end }) {
    const uri = typeof target === 'string' ? vscode.Uri.file(target) : target.uri || target;
    if (uri.scheme === 'file') await this.labelFor(uri.fsPath);

    const group = await this.ensureWindow();
    const editor = await vscode.window.showTextDocument(target.uri ? target : uri, { viewColumn: group.viewColumn, preview: false, preserveFocus });
    this.reveal(editor, { line, end });

    await this.name();
    return editor;
  }

  /** A diff (a file's changes), in the File window. */
  showDiff(left, right, title) {
    return this.windows.enqueue(() => this.diffNow(left, right, title, { preserveFocus: false }), { propagate: true });
  }

  async diffNow(left, right, title, { preserveFocus }) {
    const group = await this.ensureWindow();
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { viewColumn: group.viewColumn, preview: false, preserveFocus });
    await this.name();
  }

  /** ⌘N: new untitled text in a plain window of its own, never over a piece. */
  newUntitled() {
    return this.windows.enqueue(async () => {
      const group = await this.newWindow();
      this.plainGroups.add(group);

      const document = await vscode.workspace.openTextDocument({ content: '' });
      await vscode.window.showTextDocument(document, { viewColumn: group.viewColumn, preview: false });
    }, { propagate: true });
  }

  /** Test builds only: what another extension does when it names a main-window slot outright. */
  async testOpenInSlot(file, column) {
    await vscode.window.showTextDocument(vscode.Uri.file(file), { viewColumn: Number(column) || 1, preview: false, preserveFocus: true });
  }

  /** An editor at `line`, or at its end. */
  reveal(editor, { line, end }) {
    const at = end ? editor.document.lineCount : Number(line) - 1;
    if (!(at >= 0)) return;
    const range = new vscode.Range(at, 0, at, 0);
    if (!end) editor.selection = new vscode.Selection(range.start, range.start);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  /**
   * The File window's group: the open one, else a new empty window of this workspace. The main
   * window's slots are not touched. The native coordinator names the window "Files" and keeps its
   * screen and size.
   */
  async ensureWindow() {
    if (this.holds(this.group)) return this.group;

    const group = await this.newWindow();
    this.group = group;
    this.plainGroups.delete(group);
    return group;
  }

  /** A new empty window: its editor group. */
  async newWindow() {
    const before = new Set(vscode.window.tabGroups.all);
    await this.windows.real('workbench.action.newEmptyEditorWindow');

    for (let i = 0; i < 60; i++) {
      const made = vscode.window.tabGroups.all.find(group => !before.has(group));
      if (made) return made;
      await sleep(50);
    }
    throw new Error('The File window could not open. Nothing in the main window changed.');
  }

  /** Names the File window and keeps its place, once its first file has given it a title to find. */
  async name() {
    const label = this.group?.activeTab?.label;
    if (!label || this.named === this.group) return;

    // The window's title follows its file a moment later; without a coordinator (no app) there is nothing to name.
    let bound = {};
    for (let i = 0; i < 20 && !bound.detached && !bound.error; i++) {
      if (i) await sleep(150);
      bound = await this.windows.request('bind', { role: ROLE, title: label }).catch(error => ({ error }));
    }
    if (bound.detached) await this.windows.request('title', { role: ROLE, title: TITLE }).catch(() => false);
    this.log?.(`file window: ${bound.detached ? `named ${TITLE}` : `not named (${bound.error?.message || 'no window titled ' + label})`}`);
    this.named = this.group;
  }

  /** Whether a native window title is a plain window's: they have no page identity, only a title. */
  ownsTitle(title) {
    const labels = [...this.plainGroups].filter(group => this.holds(group)).map(group => group.activeTab?.label).filter(Boolean);
    return labels.some(label => title.replace(/^● /, '').startsWith(label));
  }

  /** The File window or a plain window was closed: it is forgotten. */
  forgetClosed() {
    const open = vscode.window.tabGroups.all;
    for (const group of this.plainGroups) if (!open.includes(group)) this.plainGroups.delete(group);
    if (!this.group || open.includes(this.group)) return;

    this.group = undefined;
    this.named = undefined;
    this.windows.request('forget', { role: ROLE }).catch(() => {});
  }

  /**
   * Moves a tab out of the main window: a file into the File window, anything else (unsaved
   * untitled text, a VSCodium page) into a plain window of its own, contents and all. True when the
   * tab left the main window.
   */
  async adopt(tab) {
    if (moveKind(tab) === 'file') return this.adoptFile(tab);
    return this.adoptPlain(tab);
  }

  /** The same document opens in the File window first, so closing the main tab loses nothing. */
  async adoptFile(tab) {
    const input = tab.input;
    if (input instanceof vscode.TabInputTextDiff) await this.diffNow(input.original, input.modified, tab.label, { preserveFocus: true });
    else await this.showNow(input.uri, { preserveFocus: true });

    const uri = (input.modified || input.uri).toString();
    const kept = this.group.tabs.some(other => (other.input?.modified || other.input?.uri)?.toString() === uri);
    if (!kept) return false;
    return vscode.window.tabGroups.close(tab, true).then(() => true, () => false);
  }

  /** VSCodium's own move to a new window keeps unsaved text, its undo and any page's state. */
  async adoptPlain(tab) {
    const group = tab.group;
    const index = group.tabs.indexOf(tab);
    if (index < 0) return false;

    await this.windows.focusGroup(group);
    await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
    const before = new Set(vscode.window.tabGroups.all);
    await this.windows.real('workbench.action.moveEditorToNewWindow');

    for (let i = 0; i < 60; i++) {
      const made = vscode.window.tabGroups.all.find(other => !before.has(other) && other.tabs.length);
      if (made) { this.plainGroups.add(made); return true; }
      await sleep(50);
    }
    return false;
  }

  /**
   * After a relaunch the workbench brings back the windows that held editors, unnamed: the first
   * one holding only files is the File window again, the others are windows of their own.
   */
  async adoptRestored(groups) {
    const files = groups.find(group => group.tabs.every(tab => moveKind(tab) === 'file'));
    for (const group of groups) if (group !== files) this.plainGroups.add(group);
    if (!files) return;

    this.group = files;
    this.named = undefined;
    await this.name();
    this.log?.(`file window: back after the relaunch with ${files.tabs.length} file(s)`);
  }

  /** Every agent's worktree, by agent title: the roots of its files' labels. */
  worktrees() {
    const runs = (this.model?.state?.runs || []).filter(run => !run.parent_run_id);
    const named = runs.map(run => ({ root: this.model.workspace?.(run.workspace_id)?.path, agent: run.title || 'Agent', removed: this.model.workspace?.(run.workspace_id)?.removed_ms }));
    return named.filter(tree => tree.root && !tree.removed);
  }

  /** Each tab names its agent: the custom labels follow the agents' worktrees. */
  labelFor(file) {
    (this.labelled ||= new Set()).add(file);
    return this.updateLabels();
  }

  updateLabels() {
    // Nothing is written for an owner who has never used the File window.
    if (!this.labelled?.size && !this.context.globalState.get(OWNED_LABELS, []).length) return this.labelsWritten;
    this.labelsWritten = this.labelsWritten.then(() => this.writeLabels()).catch(error => this.log?.(`file window: labels: ${error.message}`));
    return this.labelsWritten;
  }

  async writeLabels() {
    const wanted = agentLabels(this.worktrees(), [...(this.labelled || [])]);
    const owned = this.context.globalState.get(OWNED_LABELS, []);
    if (JSON.stringify(owned) === JSON.stringify(Object.keys(wanted)) && this.wrote === JSON.stringify(wanted)) return;

    const settings = vscode.workspace.getConfiguration();
    const current = settings.inspect(LABELS)?.globalValue;
    const merged = mergeLabels(current, owned, wanted);
    await settingsWrites.serial(() => settings.update(LABELS, merged, vscode.ConfigurationTarget.Global));

    await this.context.globalState.update(OWNED_LABELS, Object.keys(wanted));
    this.wrote = JSON.stringify(wanted);
  }
}

module.exports = { FileWindow, agentLabels, mergeLabels, moveKind, hasExtension, ROLE, TITLE };
