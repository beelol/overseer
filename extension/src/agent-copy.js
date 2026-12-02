// A file opened from an agent's Diffs, Follow or Chat is the agent's copy, in its worktree: that is
// where its edits are before they are merged. The copy is labelled so it is never taken for the
// owner's checkout: a badge on its tab and in the Explorer (with the agent named in the tooltip),
// and, while it is the active editor, a status bar item that names the agent and opens it.
const vscode = require('vscode');
const path = require('path');

const BADGE = '⎇';

/** The agent whose worktree holds `fsPath` (pure, for tests): { run, workspace } or undefined. */
function ownerOf(state, fsPath) {
  if (!state || !fsPath) return undefined;
  const runs = state.runs || [];
  let best;
  for (const ws of state.workspaces || []) {
    if (ws.kind !== 'worktree' || ws.removed_ms || !ws.path) continue;
    const root = ws.path.endsWith(path.sep) ? ws.path : ws.path + path.sep;
    if (!fsPath.startsWith(root) || (best && best.workspace.path.length >= ws.path.length)) continue;
    const run = runs.filter(r => r.workspace_id === ws.id && !r.parent_run_id).sort((a, b) => b.created_ms - a.created_ms)[0];
    if (run) best = { run, workspace: ws };
  }
  return best;
}

/** What the label says (pure, for tests). */
function describe(owner) {
  const title = owner.run.title || 'an agent';
  const branch = owner.workspace.branch ? ` (${owner.workspace.branch})` : '';
  return {
    badge: BADGE,
    status: `$(git-branch) Agent's copy: ${title.length > 40 ? title.slice(0, 39) + '…' : title}`,
    tooltip: `Agent's copy: this file is in ${title}'s worktree${branch}, not your checkout. Its changes reach your checkout when you merge.`,
  };
}

class AgentCopies {
  constructor(model) {
    this.model = model;
    this.changed = new vscode.EventEmitter();
    this.onDidChangeFileDecorations = this.changed.event;
    this.item = vscode.window.createStatusBarItem('overseer.agentCopy', vscode.StatusBarAlignment.Left, 40);
    this.item.name = "Agent's copy";
    this.key = '';
    this.disposables = [
      this.changed, this.item,
      vscode.window.registerFileDecorationProvider(this),
      vscode.window.onDidChangeActiveTextEditor(() => this.update()),
      model.onDidChange(() => this.refresh()),
    ];
    this.refresh();
  }

  provideFileDecoration(uri) {
    if (uri.scheme !== 'file') return undefined;
    const owner = ownerOf(this.model.state, uri.fsPath);
    if (!owner) return undefined;
    const words = describe(owner);
    return { badge: words.badge, tooltip: words.tooltip, propagate: false };
  }

  /** New or removed worktrees change which files are an agent's copy. */
  refresh() {
    const key = (this.model.state?.workspaces || []).filter(w => w.kind === 'worktree' && !w.removed_ms).map(w => w.path).sort().join('\n');
    if (key !== this.key) { this.key = key; this.changed.fire(undefined); }
    this.update();
  }

  update() {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const owner = uri?.scheme === 'file' ? ownerOf(this.model.state, uri.fsPath) : undefined;
    if (!owner) { this.item.hide(); return; }
    const words = describe(owner);
    this.item.text = words.status;
    this.item.tooltip = words.tooltip;
    this.item.command = { command: 'overseer.selectRun', title: 'Open the agent', arguments: [owner.run.id] };
    this.item.show();
  }

  dispose() { for (const d of this.disposables) d.dispose(); }
}

module.exports = { AgentCopies, ownerOf, describe, BADGE };
