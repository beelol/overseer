// Find File (⌘T). In an Agent view's Code or Diffs it searches that agent's worktree; anywhere else it
// searches the worktrees of every agent in the list. Opening a file is the caller's one function
// (`open`), so where files open can change without this search knowing.
const vscode = require('vscode');
const path = require('path');
const { fileIndex } = require('./file-index');

const SHOWN = 100;
// An agent that is neither open nor working rarely changes files: its list is kept a little longer.
const QUIET_FRESH_MS = 60 * 1000;
const WORKING = new Set(['queued', 'starting', 'running', 'waiting_for_user']);
const plural = (count, word) => `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;

// ---------------------------------------------------------------- which worktrees there are

const lastActive = (run, now) => (WORKING.has(run.status) ? now : Math.max(run.created_ms || 0, run.ended_ms || 0));

/** The agents' runs that may have files: archived agents and Overseer's own run are not in the list. */
function listedRuns(model) {
  const listed = (model.all?.runs || []).filter(run => {
    const task = model.task(run.task_id);
    return task && !task.archived_ms && !model.hidden?.has(run.task_id);
  });

  // An agent's own run stands for it before its helpers', and its newest run before an earlier one.
  return listed.sort((a, b) => (!!a.parent_run_id - !!b.parent_run_id) || (b.created_ms - a.created_ms));
}

/**
 * The worktrees to search, the viewed agent's first, then the most recently active:
 * [{ path, repo, agents: [{ runId, title, repoName, viewed, at }] }]. Agents that share a folder share
 * one entry, a helper in its parent's folder counts as the parent, and removed worktrees are left out.
 */
function agentWorktrees(model, viewedRun, now = Date.now()) {
  const byPath = new Map();
  const seen = new Set();

  for (const run of listedRuns(model)) {
    const workspace = model.workspace(run.workspace_id);
    const key = `${run.task_id}\0${workspace?.path}`;
    if (!workspace || workspace.removed_ms || seen.has(key)) continue;
    seen.add(key);

    const task = model.task(run.task_id);
    const repo = task.repo_root || workspace.repo_root || workspace.path;
    const title = (run.parent_run_id ? run.title : task.title || run.title) || 'an agent';
    const agent = { runId: run.id, title, repoName: path.basename(repo), viewed: run.id === viewedRun, working: WORKING.has(run.status), at: lastActive(run, now) };
    if (!byPath.has(workspace.path)) byPath.set(workspace.path, { path: workspace.path, repo, agents: [] });
    byPath.get(workspace.path).agents.push(agent);
  }

  const worktrees = [...byPath.values()];
  for (const worktree of worktrees) worktree.agents.sort(viewedThenRecent);
  return worktrees.sort((a, b) => viewedThenRecent(a.agents[0], b.agents[0]));
}

const viewedThenRecent = (a, b) => (b.viewed - a.viewed) || (b.at - a.at);

/** The agents that have a found file, the one to open first. */
function agentsWith(file) {
  return file.worktrees.flatMap(worktree => worktree.agents).sort(viewedThenRecent);
}

// ---------------------------------------------------------------- what the list says

/** "shop · Fix sign-in (open now) and 3 other agents" */
function whose(agents) {
  const [first, ...others] = agents;
  const name = `${first.repoName} · ${first.title}${first.viewed ? ' (open now)' : ''}`;
  return others.length ? `${name} and ${plural(others.length, 'other agent')}` : name;
}

function fileRow(file, { everywhere }) {
  const folder = path.posix.dirname(file.path);
  const agents = agentsWith(file);
  const choose = { iconPath: new vscode.ThemeIcon('list-selection'), tooltip: 'Choose which agent (⌘⏎)' };
  const beside = { iconPath: new vscode.ThemeIcon('split-horizontal'), tooltip: 'Open beside, in the File window', beside: true };

  return {
    label: path.posix.basename(file.path), iconPath: new vscode.ThemeIcon('file'), alwaysShow: true,
    description: [folder === '.' ? '' : folder, file.ignored && 'ignored by Git'].filter(Boolean).join(' · '),
    detail: everywhere ? whose(agents) : undefined,
    buttons: everywhere && agents.length > 1 ? [beside, choose] : [beside],
    file, agents,
  };
}

const folderRow = name => ({ label: `Look inside ${name}/`, iconPath: new vscode.ThemeIcon('folder'), description: 'a large folder Git ignores', alwaysShow: true, lookInside: `${name}/` });
const noteRow = label => ({ label, iconPath: new vscode.ThemeIcon('info'), alwaysShow: true });

/** Every row for the typed text, from what has been read so far. */
function rowsFor(index, worktrees, text, { everywhere, reading }) {
  if (!text.trim()) return { rows: [], total: 0 };

  const { files, total } = index.search(worktrees, text, { limit: SHOWN, loose: true });
  const rows = files.map(file => fileRow(file, { everywhere }));

  const folders = new Set(worktrees.flatMap(worktree => index.foldersToOpen(worktree, text)));
  rows.push(...[...folders].slice(0, 3).map(folderRow));
  if (worktrees.some(worktree => index.cutShort(worktree, text))) rows.push(noteRow('This folder has more files than were read. Type more of the path.'));
  if (!rows.length && !reading) rows.push(noteRow(`No file matches “${text.trim()}”`));
  return { rows, total };
}

// ---------------------------------------------------------------- the search itself

class FindFiles {
  /**
   * viewed() is the selected agent's run. inView() is { runId, view } when the owner is in an Agent
   * view's Code or Diffs, else undefined. open({ runId, path, view }) shows a file in its Agent view.
   */
  /** `open` shows a file in its agent's Agent view; `beside` in the File window. */
  constructor({ model, viewed, inView, open, beside, index = fileIndex() }) {
    Object.assign(this, { model, viewed, inView, open, beside, index });
  }

  /** ⌘T: the agent's own files in its Code or Diffs, every agent's anywhere else. */
  async find() {
    const here = this.inView();
    return here ? this.findIn(here.runId, here.view) : this.findEverywhere();
  }

  /** One agent's worktree. `view` is the Agent view's tab the file opens in. */
  async findIn(runId, view = 'follow') {
    const run = this.model.run(runId);
    const workspace = run && this.model.workspace(run.workspace_id);
    if (!workspace || workspace.removed_ms) return this.findEverywhere();

    const title = this.model.task(run.task_id)?.title || run.title || 'this agent';
    const worktree = { path: workspace.path, repo: this.model.task(run.task_id)?.repo_root || workspace.path, agents: [{ runId, title, viewed: true, at: 0 }] };
    return this.show([worktree], { title: `Find a file in ${title}`, view });
  }

  async findEverywhere() {
    const worktrees = agentWorktrees(this.model, this.viewed());
    return this.show(worktrees, { title: 'Find a file in every agent', everywhere: true, view: 'follow' });
  }

  show(worktrees, { title, everywhere = false, view, text = '' }) {
    this.pick?.hide();
    const pick = vscode.window.createQuickPick();
    this.pick = pick;
    // The index has ranked the rows; the box must not sort them by name again.
    pick.sortByLabel = false;
    pick.matchOnDescription = true;
    pick.title = title;
    pick.placeholder = 'Type a file name, or part of its path such as api/user';
    pick.value = text;
    pick.busy = true;

    const update = () => this.update(pick, worktrees, { title, everywhere });
    const typed = () => { update(); this.openNamed(pick, worktrees, update); };
    const back = () => this.show(worktrees, { title, everywhere, view, text: pick.value });
    const chooseAgent = row => (row?.agents?.length > 1 ? this.chooseAgent(row, back) : this.accept(pick, view, typed));
    this.chooseForActive = () => chooseAgent(pick.activeItems[0]);

    pick.onDidChangeValue(typed);
    pick.onDidTriggerItemButton(event => (event.button.beside ? this.openBeside(pick, event.item) : chooseAgent(event.item)));
    pick.onDidAccept(() => this.accept(pick, view, typed));
    pick.onDidHide(() => this.closed(pick));

    vscode.commands.executeCommand('setContext', 'overseer.findingFile', everywhere);
    pick.show();
    update();
    return this.read(pick, worktrees, update);
  }

  update(pick, worktrees, { title, everywhere }) {
    if (this.pick !== pick) return;
    const { rows, total } = rowsFor(this.index, worktrees, pick.value, { everywhere, reading: pick.busy });

    // A worktree read while the list is open adds rows; the one the owner moved to stays the active one.
    const active = pick.activeItems[0]?.file;
    const moved = active && pick.activeItems[0] !== pick.items[0] && this.lastText === pick.value;
    this.lastText = pick.value;
    pick.keepScrollPosition = moved;
    pick.items = rows;
    const same = moved && rows.find(row => row.file?.path === active.path && row.file.repo === active.repo);
    if (same) pick.activeItems = [same];
    pick.title = total > SHOWN ? `${title} · the best ${SHOWN} of ${plural(total, 'file')}` : title;
  }

  /** Reads the worktrees, the first ones first, showing what is found as it comes. */
  async read(pick, worktrees, update) {
    let queued;
    const updateSoon = () => { queued ||= setTimeout(() => { queued = undefined; update(); }, 60); };

    await Promise.all(worktrees.map(async worktree => {
      const quiet = !worktree.agents.some(agent => agent.viewed || agent.working);
      if (await this.index.refresh(worktree, quiet ? QUIET_FRESH_MS : undefined)) updateSoon();
    }));
    clearTimeout(queued);
    if (this.pick !== pick) return;
    pick.busy = false;
    update();
    await this.openNamed(pick, worktrees, update);
  }

  /** Reads the large ignored folders the typed text names, until the text changes. */
  async openNamed(pick, worktrees, update) {
    const text = pick.value;
    if (!text.includes('/')) return;

    for (const worktree of worktrees) {
      if (this.pick !== pick || pick.value !== text) return;
      if (await this.index.openNamed(worktree, text)) update();
    }
  }

  accept(pick, view, typed) {
    const row = pick.activeItems[0];
    if (row?.lookInside) { pick.value = row.lookInside; typed(); return; }
    if (!row?.file) return;

    pick.hide();
    this.open({ runId: row.agents[0].runId, path: row.file.path, view });
  }

  /** The row's Open beside button: the file of the agent it would open in, in the File window. */
  openBeside(pick, row) {
    pick.hide();
    return this.beside?.({ runId: row.agents[0].runId, path: row.file.path });
  }

  /** ⌘⏎ or the row's button: which of the agents that have the file to open it in. */
  async chooseAgent(row, back) {
    const rows = row.agents.map(agent => ({ label: agent.title, description: agent.viewed ? `${agent.repoName} · open now` : agent.repoName, iconPath: new vscode.ThemeIcon('hubot'), agent }));
    const chosen = await vscode.window.showQuickPick(rows, { title: `${row.file.path}: which agent?`, placeHolder: `${plural(rows.length, 'agent')} have this file`, matchOnDescription: true });

    if (chosen) return this.open({ runId: chosen.agent.runId, path: row.file.path, view: 'follow' });
    return back();
  }

  closed(pick) {
    if (this.pick === pick) {
      this.pick = undefined;
      this.chooseForActive = undefined;
      vscode.commands.executeCommand('setContext', 'overseer.findingFile', false);
    }
    pick.dispose();
  }
}

module.exports = { FindFiles, agentWorktrees, agentsWith, fileRow, rowsFor, whose };
