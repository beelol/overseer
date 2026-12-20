// Connects the vendored Branch Diff review to Overseer: the selected run's worktree,
// daemon-computed comparisons (latest run / task start / fork / branch) and Follow.
const vscode = require('vscode');
const path = require('path');
const fs = require('fs').promises;
const { execFile } = require('child_process');
const { ReviewManager } = require('../branch-diff/review/panel');
const { diffLines, splitLines } = require('./line-diff');
const { RunFeed, accountMenuFor } = require('./run-feed');
const { allowAccount } = require('./run-actions');
const { accountLabel } = require('./views');
const { fileIndex } = require('./file-index');
const { narrow } = require('./shared/file-match');
const Plain = require('../media/plain-words.js');

// Follow shows a file of up to this size in the review (larger ones say so); changes are marked up to 2 MB.
const FOLLOW_MAX_BYTES = 5 * 1024 * 1024;
// All files' filter lists at most this many files, the best first; it says how many more there are.
const FILTER_FILES = 300;
const MARK_MAX_CHARS = 2 * 1024 * 1024;
// Follow keeps each edit on screen at least this long before it moves to the next one (agents edit fast, and Follow showed one edit, then the bottom of the file).
const FOLLOW_DWELL_MS = 700;
// Follow follows only the followed agent (AC-29): a file written in its worktree
// moves Follow only while one of its turns is running (or this long after it ended, so the last
// write of a turn that ended a moment before the refresh still counts). Writes made while it is idle,
// such as the owner's own edits, are listed and marked but never move the view.
const TURN_BUSY = new Set(['starting', 'running', 'waiting_for_user']);
const TURN_GRACE_MS = 1500;

// vscode.git Status values used by the vendored comparison code, and their letters.
const { STATUS, statusLetter } = require('./shared/review-status');

function gitShow(root, spec) {
  return new Promise((resolve, reject) => execFile('git', ['show', spec], { cwd: root, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' }, (err, out) => err ? reject(err) : resolve(out)));
}

const WORKTREE_NOT_READY = 'The agent\'s worktree is not ready yet. Try again in a moment.';
/** What an Agent view says when it could not open: our own sentence as it is, anything else in general words. */
const plainProblem = error => error?.plain || 'This agent\'s files could not be read. Click the agent again to try once more.';

// The comparisons the review's header offers in one click (AC-263), in the header's order.
const QUICK_COMPARISONS = ['task_start', 'latest_run', 'entire_worktree'];

class Review {
  constructor(context, client, model, log, { embedded = false } = {}) {
    this.embedded = embedded; this.context = context; this.client = client; this.model = model; this.log = log;
    // Comparison choice and Follow survive reloads and restarts (workspace state). Follow is
    // never auto-resumed: a run that was being followed comes back paused.
    this.comparisons = new Map(Object.entries(context.workspaceState.get('overseer.comparisons', {}))); // runId -> { mode, branch }
    // Which changes the review shows (AC-75): all (against the comparison), staged, unstaged or untracked.
    this.scopes = new Map(Object.entries(context.workspaceState.get('overseer.scopes', {})));
    this.follow = new Map(); // runId -> 'off' | 'following' | 'paused'
    this.followNotes = new Map();
    for (const [runId, state] of Object.entries(context.workspaceState.get('overseer.follow', {}))) {
      if (state === 'following' || state === 'paused') { this.follow.set(runId, 'paused'); this.followNotes.set(runId, 'Follow was on before VS Code reloaded. It stays paused until you resume it.'); }
    }
    // Reviewed marks live in the daemon (Gate N), so every surface shows the same marks.
    this.marks = new Map(); // runId -> Set of hunk keys
    this.marksLoading = new Map(); // runId -> Promise
    this.observed = new Map(); // abs path -> last observed text (bounded)
    this.userSaves = new Map(); // abs path -> ms of last user save
    this.lastReveal = new Map(); // runId -> last reveal message
    // AC-263: the comparisons the review's header offers in one click, as the daemon last listed them.
    this.accountLabels = new WeakMap();
    this.choices = new Map(); // runId -> { options: [{ mode, label, available, detail }], folderEdits }
    this.viewAt = new Map(); // runId -> when its review's switch was last used (ms)
    this.observing = new Map(); // file -> shared initial comparison read during live bursts
    this.lastFile = new Map(); // runId -> the file the agent was last in (edit or read), for Follow
    this.announcedFiles = new Map(); // displayed actor -> latest source actor/path announced before an edit
    this.followEditTools = new Map(); // bounded exact actor/tool IDs, only file names (never tool content)
    this.followSeq = 0; this.followLatest = new Map(); // runId -> the newest Follow message's number
    this.manager = new ReviewManager(context, {
      log: text => this.log(text),
      sessionKey: embedded ? target => target.runId : undefined,
      activity: (runId, post) => {
        const activity = require('../media/agent-activity');
        const feed = new RunFeed(client, model, message => {
          const field = message.type === 'history' ? 'events' : 'items';
          // Paths in the agent's worktree read as the owner reads them in Diffs: relative.
          const run = model.run(runId), ws = run && model.workspace((model.rootRun?.(run) || run).workspace_id);
          post({ ...message, ...(message.turns ? { turns: message.turns.map(turn => ({ ...turn, prompt: String(turn.prompt || '').slice(0, 300) })) } : {}), [field]: (message[field] || []).map(item => ({ ...item, event: activity.project(item.event, { root: ws?.path }) })) });
        }, { accepts: activity.accepts, includeTurns: true });
        return { refresh: async () => { await feed.set([]); await feed.set([runId]); }, dispose: () => feed.dispose() };
      },
      accountLabel: runId => this.accountFor(runId),
      // The task's groups-and-accounts dropdown beside its starting account (AC-326).
      accountMenu: runId => accountMenuFor(this.model, runId) || null,
      accountAction: (runId, m) => this.accountAction(runId, m),
      agentChat: runId => this.openAgentChat?.(runId),
      chat: (runId, post) => this.chatChannel?.(runId, post),
      chatState: runId => this.chatState?.(runId),
      rememberChat: (runId, state) => this.rememberChat?.(runId, state),
      helpers: holder => this.helpers(holder),
      statusLetter,
      openFileDiff: (entry, session) => this.openFileDiff(entry, session),
      openBeside: (runId, rel, line) => vscode.commands.executeCommand('overseer.files.openBeside', { runId, path: rel, line }),
      pickComparison: runId => this.pickComparison(runId),
      // AC-263: Since task start, Latest run and Entire worktree, one click each in the review's header.
      chooseComparison: (runId, mode) => this.chooseComparison(runId, mode),
      choices: runId => this.choices.get(runId),
      followState: runId => this.follow.get(runId) || 'off',
      followNote: runId => this.followNotes.get(runId),
      setFollow: (runId, state) => this.setFollow(runId, state),
      pauseFollow: (runId, reason) => this.pauseFollow(runId, reason),
      agentDrop: key => this.onAgentDrop?.(key),
      ownerInput: at => this.onOwnerInput?.(at),
      followReady: runId => { const last = this.lastReveal.get(runId); if (last && this.follow.get(runId) === 'following') this.manager.reveal(runId, last); },
      restore: state => this.restore(state),
      reviewedKeys: runId => this.reviewedKeys(runId),
      // Diffs' Hide accepted: off by default, remembered per workspace.
      hideAccepted: () => this.context.workspaceState.get('overseer.review.hideAccepted', false) === true,
      setHideAccepted: value => this.context.workspaceState.update('overseer.review.hideAccepted', !!value),
      reviewHunk: (session, message) => this.reviewHunk(session, message),
      // Switching an agent to Follow (AC-233) closes its review without closing the agent.
      closed: runId => { if (!this.switching) this.onClosed?.(runId); },
      // Follow or Diffs only (AC-233), switched in the review's own header; both are this review (AC-264).
      view: runId => this.head?.modeFor(runId) || 'diffs',
      // `at` is when the review's own switch was used: messages sent before the host heard of it carry an older one.
      fileClosed: runId => this.head?.fileClosed?.(runId),
      setView: (runId, view, at) => { if (at) this.viewAt.set(runId, at); return this.head?.setMode(runId, view); },
      viewAt: runId => this.viewAt.get(runId) || 0,
      // Follow in the review (AC-264): the agent's file, a file picked in All files, and back to the agent.
      followInit: runId => this.followInit(runId),
      // Follow off keeps the view where it is: a file picked then stays off too (AC-29).
      followPick: (runId, rel) => { this.followReset(runId); const off = this.followOffFor(runId); return this.showFollow(runId, { path: rel, source: 'user', paused: off, off }); },
      followAgain: runId => this.followAgain(runId),
      findFiles: (session, query, answer) => this.findFiles(session, query, answer),
      followOff: runId => this.followOff(runId),
      idleWrites: runId => [...(this.idleWrites?.get(runId)?.keys() || [])],
      followPoll: runId => this.followPoll(runId),
      setScope: (runId, scope) => this.setScope(runId, scope),
      // AC-243: the review's Merge / Open PR / Cancel merge buttons, the same as the chat's.
      land: runId => (runId ? this.model.landing?.summary(runId) : undefined),
      land_action: (runId, type) => this.landAction(runId, type),
      refreshLanding: runId => this.model.landing?.refresh(runId, { force: true }),
    });
    const accountUpdates = model.onDidChange?.(() => { this.refreshAccountLabels(); this.trackTurns(); });
    if (accountUpdates) context.subscriptions.push(accountUpdates);
    context.subscriptions.push(this.manager,
      ...(!embedded ? [vscode.window.registerWebviewPanelSerializer('overseer.review', this.manager)] : []),
      ...(!embedded ? [vscode.workspace.registerTextDocumentContentProvider('overseer-git', { provideTextDocumentContent: uri => this.provideGitContent(uri) })] : []),
      // The owner's own save is not the agent's next edit: Follow compares the agent's writes with it.
      vscode.workspace.onDidSaveTextDocument(doc => { this.userSaves.set(doc.uri.fsPath, Date.now()); if (this.observed.has(doc.uri.fsPath)) this.remember(doc.uri.fsPath, doc.getText()); }),
      vscode.workspace.onDidChangeTextDocument(e => { if (e.document.uri.scheme === 'file' && e.contentChanges.length) this.userSaves.set(e.document.uri.fsPath, Date.now()); }));
    client.on('event', event => this.onEvent(event).catch(error => this.log('follow: ' + error.message)));
  }

  accountFor(runId) {
    const run = this.model.run(runId);
    return accountLabel(run?.profile_id ? this.model.profile(run.profile_id) : undefined);
  }

  async accountAction(runId, m) {
    const run = this.model.run(runId); if (!run) return;
    if (m.action !== 'allow') return;
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change accounts.');
    // A tick in the agent's picker: the accounts this agent may use.
    const done = await allowAccount(this.client, runId, m);
    await this.model.refresh?.();
    return { runId, ok: done.ok, refused: done.refused };
  }

  refreshAccountLabels() {
    for (const session of this.manager.panels.keys()) {
      const label = this.accountFor(session.overseer?.runId) + JSON.stringify(accountMenuFor(this.model, session.overseer?.runId) || null);
      if (this.accountLabels.get(session) === label) continue;
      this.accountLabels.set(session, label);
      this.manager.postOverseer(session);
    }
  }


  helpers(holder) {
    const self = this;
    return {
      skipRepoStatus: true,
      async comparisonKey(repo, target) {
        return JSON.stringify([target, repo.state.HEAD?.commit, holder.session?.overseer?.workspaceId, holder.session?.overseer?.scope]);
      },
      async resolveContext(target, repo) {
        const git = await self.gitApi();
        const c = holder.session?.overseer?.comparison;
        if (!c || !c.base) throw new Error(c?.detail ? `Comparison unavailable: ${c.detail}` : 'No comparison base selected.');
        return { git, repo, base: c.label, mergeBase: c.base };
      },
      async getChangeEntries(git, repo, mode, base) {
        const workspaceId = holder.session?.overseer?.workspaceId;
        const scope = holder.session?.overseer?.scope || 'all';
        const root = repo.rootUri;
        const at = rel => vscode.Uri.joinPath(root, ...rel.split('/'));
        const status = await self.client.request('workspace.status', { workspace_id: workspaceId }).catch(() => undefined);
        const conflicted = new Set(status?.conflicted || []);
        if (scope !== 'all' && status) return self.scopeEntries(git, scope, status, at);
        const diff = await self.client.request('workspace.diff', { workspace_id: workspaceId, base, status: false });
        const entries = diff.changes.map(change => {
          const uri = at(change.path);
          const original = change.old_path ? at(change.old_path) : uri;
          return { uri, relPath: change.path, oldPath: change.status === 'R' ? change.old_path : undefined, status: STATUS[change.status] ?? 5, conflicted: conflicted.has(change.path),
            left: change.status === 'A' ? null : git.toGitUri(original, base),
            right: change.status === 'D' ? null : uri };
        });
        // A conflicted file stays in the list even when the comparison does not include it.
        for (const rel of conflicted) if (!entries.some(e => e.relPath === rel)) entries.push({ uri: at(rel), relPath: rel, status: STATUS.U, conflicted: true, left: git.toGitUri(at(rel), 'HEAD'), right: at(rel) });
        return entries;
      },
      async describeComparison(repo, base, mergeBase, mode) {
        return { base, mergeBase, headName: repo.state.HEAD?.name, headSha: repo.state.HEAD?.commit, mode };
      },
    };
  }

  async gitApi() {
    const ext = vscode.extensions.getExtension('vscode.git');
    if (!ext) throw new Error('The built-in Git extension is not available.');
    const api = (await ext.activate()).getAPI(1);
    if (api.state !== 'initialized') await new Promise(resolve => { const d = api.onDidChangeState(s => { if (s === 'initialized') { d.dispose(); resolve(); } }); setTimeout(resolve, 5000); });
    return api;
  }

  async waitForWorkspace(workspacePath, timeout = 15000, stop = () => false) {
    const exists = () => fs.stat(workspacePath).then(stat => stat.isDirectory(), () => false);
    for (const end = Date.now() + timeout; ;) {
      if (await exists()) return true;
      if (Date.now() >= end || stop()) return false;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  /**
   * The Git repository of an agent's workspace. For a worktree, its own repository (`parentRoot`)
   * is opened first: VS Code's Git then files an Overseer worktree (folder `agents-…`, see the
   * daemon's git::WORKTREE_DIR_PREFIX) under it and keeps it out of the Source Control list.
   *
   * Workspace Trust: the editor's Git asks the owner once per repository, about the folder that
   * holds its `.git` (the repository the agent was started in, never the worktree), and remembers
   * the answer; every worktree shares that `.git`, so none is asked about again. Overseer says
   * nothing of its own about it and grants nothing: the editor gives an
   * extension no way to (docs/rfcs/standalone-vscodium.md "Workspace Trust and agents' folders").
   */
  async repoFor(workspacePath, parentRoot) {
    const git = await this.gitApi();
    const uri = vscode.Uri.file(workspacePath);
    let repo = git.repositories.find(r => r.rootUri.fsPath === workspacePath);
    if (!repo && parentRoot && parentRoot !== workspacePath && !git.repositories.some(r => r.rootUri.fsPath === parentRoot)) {
      await Promise.resolve(git.openRepository(vscode.Uri.file(parentRoot))).catch(() => undefined);
    }
    // Worktrees outside the open folders are opened explicitly by path; never substitute another repo.
    if (!repo) repo = await git.openRepository(uri);
    if (!repo || repo.rootUri.fsPath !== workspacePath) {
      const real = await fs.realpath(workspacePath);
      if (!repo || repo.rootUri.fsPath !== real) throw new Error(`Could not open the Git repository at ${workspacePath}.`);
    }
    return repo;
  }

  // ------------------------------------------------------------ reviewed hunks (AC-42)

  /** The keys marked reviewed for a run, from the daemon. Loads them the first time they are asked for. */
  reviewedKeys(runId) {
    if (!runId) return [];
    this.loadMarks(runId);
    return [...(this.marks.get(runId) || [])];
  }

  loadMarks(runId) {
    if (this.marksLoading.has(runId)) return this.marksLoading.get(runId);
    const loading = (async () => {
      const got = await this.client.request('review.marks', { run_id: runId });
      this.marks.set(runId, new Set(got.keys));
      this.showMarks(runId);
    })().catch(error => { this.marksLoading.delete(runId); this.log('reviewed marks: ' + error.message); });
    this.marksLoading.set(runId, loading);
    return loading;
  }

  /** A merge button pressed in the review: the chat's commands, for the review's agent only. */
  async landAction(runId, type) {
    const command = { merge: 'overseer.mergeBack', openPullRequest: 'overseer.openPullRequest', cancelMerge: 'overseer.cancelMerge', publish: 'overseer.publishToGitHub', cleanup: 'overseer.cleanupWorkspace' }[type];
    if (runId && command) await vscode.commands.executeCommand(command, runId);
  }

  /** What the agent's work became changed (merged, stopped, cancelled): the review's buttons follow. */
  landingChanged(runId) {
    const run = runId && this.model.run(runId);
    const root = run && this.model.rootRun(run);
    for (const id of new Set([runId, root?.id])) { const found = id && this.manager.panelFor(id); if (found) this.manager.postOverseer(found.session); }
  }

  showMarks(runId) {
    const found = this.manager.panelFor(runId);
    if (found) this.manager.postOverseer(found.session);
  }

  /**
   * Accept = mark a hunk reviewed (no Git staging). Keys hash the hunk's base and working text,
   * so a hunk that changes again is simply no longer reviewed. The daemon checks the hunk against
   * the file first: if the agent changed it meanwhile, that is a conflict. An unsaved edit in
   * VS Code is newer than the file, so it is checked here.
   */
  async reviewHunk(session, msg) {
    const runId = session.overseer?.runId;
    if (!runId || !/^[a-f0-9]{16}$/.test(String(msg.key)) || typeof msg.path !== 'string') throw new Error('Invalid hunk.');
    await this.loadMarks(runId);
    const keys = this.marks.get(runId) || new Set();
    this.marks.set(runId, keys);
    if (!msg.reviewed) {
      await this.client.request('review.unaccept', { run_id: runId, key: msg.key });
      keys.delete(msg.key);
      return;
    }
    const uri = vscode.Uri.joinPath(session.repo.rootUri, ...msg.path.split('/'));
    if (path.relative(session.repo.rootUri.fsPath, uri.fsPath).startsWith('..')) throw new Error('File is outside this review.');
    const modified = Array.isArray(msg.modified) ? msg.modified : [];
    const start = Number(msg.modifiedStart) || 0, end = Number(msg.modifiedEnd) || 0;
    const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (open?.isDirty) {
      const lines = open.getText().split(/\r?\n/);
      const same = end ? lines.slice(start - 1, end).join('\n') === modified.join('\n') : (start === 0 || lines[start - 1] === msg.anchor);
      if (!same) throw new Error(`Not accepted: ${msg.path} changed while you were accepting this change (conflict). Review the current content.`);
      // The unsaved text is what was reviewed; the file on disk may differ until it is saved.
      await this.client.request('review.accept', { run_id: runId, path: msg.path, key: msg.key, modified_start: 0, modified_lines: [] });
    } else {
      await this.client.request('review.accept', { run_id: runId, path: msg.path, key: msg.key, modified_start: start, modified_lines: end ? modified : [], anchor: end ? undefined : msg.anchor });
    }
    keys.add(msg.key);
  }

  /** Staged (HEAD → index, read-only), unstaged (index → working tree) or untracked files. */
  scopeEntries(git, scope, st, at) {
    const conflicted = new Set(st.conflicted || []);
    if (scope === 'staged') return (st.staged || []).map(f => ({ uri: at(f.path), relPath: f.path, oldPath: f.status === 'R' ? f.old_path : undefined, status: STATUS[f.status] ?? 5, readOnly: true, conflicted: conflicted.has(f.path),
      left: f.status === 'A' ? null : git.toGitUri(at(f.old_path || f.path), 'HEAD'), right: f.status === 'D' ? null : git.toGitUri(at(f.path), '') }));
    if (scope === 'unstaged') return (st.unstaged || []).map(f => ({ uri: at(f.path), relPath: f.path, status: STATUS[f.status] ?? 5, conflicted: conflicted.has(f.path),
      left: git.toGitUri(at(f.path), ''), right: f.status === 'D' ? null : at(f.path) }));
    return (st.untracked || []).map(rel => ({ uri: at(rel), relPath: rel, status: STATUS.A, left: null, right: at(rel) }));
  }

  setScope(runId, scope) {
    if (!runId || !['all', 'staged', 'unstaged', 'untracked'].includes(scope)) return;
    this.scopes.set(runId, scope);
    this.context.workspaceState.update('overseer.scopes', Object.fromEntries([...this.scopes].slice(-200)));
    const found = this.manager.panelFor(runId);
    if (found) { found.session.overseer.scope = scope; found.session.invalidate(true); this.manager.postOverseer(found.session); }
  }

  persistFollow() {
    const saved = {};
    for (const [runId, state] of this.follow) if (state !== 'off') saved[runId] = state;
    this.context.workspaceState.update('overseer.follow', saved);
  }

  setComparison(runId, option) {
    this.comparisons.set(runId, { mode: option.mode, branch: option.branch });
    this.context.workspaceState.update('overseer.comparisons', Object.fromEntries([...this.comparisons].slice(-200)));
  }

  /** Why a run's review cannot open, or undefined when its workspace is usable. */
  unavailable(run, ws) {
    if (!ws) return `The workspace for "${run.title}" no longer exists in Overseer's records.`;
    if (!ws.removed_ms) return undefined;
    return `The worktree for "${run.title}" (${ws.path}) was removed on ${new Date(ws.removed_ms).toLocaleString()}.` +
      (ws.branch ? ` Its branch ${ws.branch} was kept, so the commits are still in the repository.` : '') + ' The run panel still has its history.';
  }

  async options(runId, branch) {
    return this.client.request('comparison.options', { run_id: runId, branch });
  }

  async currentComparison(runId) {
    let selected = this.comparisons.get(runId);
    const opts = await this.options(runId, selected?.branch);
    this.rememberChoices(runId, opts);
    if (selected) {
      const fresh = opts.options.find(o => o.mode === selected.mode && (o.branch || '') === (selected.branch || ''));
      if (fresh) return fresh;
    }
    return opts.options.find(o => o.default) || opts.options[0];
  }

  /**
   * Looks up what opening a run's review needs (its repository and comparison) ahead of open(), so
   * the arrangement can do it while it still asks whether the agent has changes (AC-73's 500 ms).
   */
  prepare(runId) {
    const run = this.model.run(runId);
    const ws = run && this.model.workspace(run.workspace_id);
    if (!run || this.unavailable(run, ws)) return Promise.resolve();
    const lookup = Promise.all([this.repoFor(ws.path, ws.kind === 'worktree' ? ws.repo_root : undefined), this.currentComparison(runId)]);
    this.prepared = { runId, path: ws.path, at: Date.now(), lookup };
    return lookup.then(() => {}, () => {});
  }

  /**
   * Opens the agent's review (AC-233, AC-264): in Follow (the file the agent is in, live, with All
   * files) or Diffs only (what changed, with Changed), as the agent was last switched.
   */
  async open(runId, options) {
    const view = await this.present(runId, options);
    return view.loaded;
  }

  /**
   * The Agent's view on screen at once: one already open comes forward, a new one shows the Agent's
   * title while its files are read. `loaded` settles when they are; it rejects when they could not
   * be, and the view then says why.
   */
  async present(runId, { preserveFocus = false, follow, viewColumn, panel, presentation } = {}) {
    const run = this.model.run(runId);
    if (!run) throw new Error('Unknown run.');
    const ws = this.model.workspace(run.workspace_id);
    const why = this.unavailable(run, ws);
    if (why) throw new Error(why);
    const column = viewColumn || this.reviewColumn?.();

    // A saved Agent view restored lazily after a reload is this agent's view: hydrate it before
    // deciding a new one is needed (shell() would otherwise restore it and still open another).
    // One that cannot be restored is closed, as shell() does.
    if (!panel && !this.manager.panelFor(runId)) await this.manager.restoreNativeTab().catch(() => this.manager.closeUnrestoredTabs());
    const shown = panel ? undefined : this.manager.panelFor(runId)?.panel;
    if (shown) shown.reveal(column, preserveFocus);
    const opening = panel || shown ? undefined : await this.manager.shell(runId, run.title, { viewColumn: column, preserveFocus });
    if (opening?.loading) return { panel: opening.panel, loaded: opening.loading };

    const loaded = this.load(run, ws, { opening, shown, preserveFocus, follow, column, panel, presentation });
    if (opening) {
      opening.loading = loaded;
      loaded.catch(() => { opening.loading = undefined; });
    }
    return { panel: panel || shown || opening.panel, loaded };
  }

  /** Reads the Agent's files and fills its view. Undefined when its opening view closed meanwhile. */
  async load(run, ws, { opening, shown, preserveFocus, follow, column, panel, presentation }) {
    const runId = run.id;
    const closed = () => !!opening && this.manager.shells.get(runId) !== opening;

    let target;
    try { target = await this.target(run, ws, opening); }
    catch (error) {
      if (!closed()) this.cannotLoad(run, opening, error);
      throw error;
    }
    if (!target || closed()) return undefined;
    // Its folder is back: the chat shown in its place gives the view to the files.
    if (opening?.chat) { opening.chat.dispose(); opening.chat = undefined; }

    if (follow !== undefined) { this.follow.set(runId, follow ? 'following' : 'off'); this.persistFollow(); }
    if (String(run.capabilities?.file_activity || '').startsWith('unknown')) this.followNotes.set(runId, 'Filesystem evidence only: this harness does not report its edits, so Follow cannot attribute or jump to them. The file list still refreshes live.');
    if (panel?.disposed) return;
    if (panel) {
      const session = this.manager.sessionFor(target);
      if (presentation?.runId === runId && typeof presentation.path === 'string') session.followShown = { runId, path: presentation.path, source: presentation.source === 'user' ? 'user' : 'agent', inferred: presentation.source !== 'user' && presentation.inferred !== false };
      return this.manager.attach(session, panel);
    }
    if (opening) return this.manager.attach(this.manager.sessionFor(target), opening.panel);
    return this.manager.open(target, { reveal: false, preserveFocus, viewColumn: column });
  }

  /** The opening view says why. An agent whose folder was deleted shows its own chat, read-only. */
  cannotLoad(run, opening, error) {
    if (!opening) return;
    if (!error.folderMissing || !this.chatInstead) { this.manager.shellPage(opening, plainProblem(error)); return; }
    if (!opening.chat) opening.chat = this.chatInstead(run.id, opening.panel);
  }

  /** What the Agent view shows: its repository and its comparison, read side by side. */
  async target(run, ws, opening) {
    const runId = run.id;
    const closed = () => !!opening && this.manager.shells.get(runId) !== opening;
    // An Auto root's worktree is created by the daemon's launch worker after auto.start returns,
    // so a direct start can select it a moment before its folder exists. Wait (bounded) for it
    // rather than failing the selection on a missing path.
    const launching = ['queued', 'starting'].includes(run.status);
    const working = launching || ['running', 'waiting_for_user'].includes(run.status);
    // An agent that already has its tool's session worked in its folder: a folder not there is gone, not late.
    const wait = working && !run.native_id ? 15000 : 0;
    if (!(await this.waitForWorkspace(ws.path, wait, closed))) {
      if (closed()) return undefined;
      const words = launching ? WORKTREE_NOT_READY : Plain.FOLDER_DELETED.line;
      throw Object.assign(new Error(words), { plain: words, folderMissing: !launching });
    }

    const ready = this.prepared?.runId === runId && this.prepared.path === ws.path && Date.now() - this.prepared.at < 60000 ? this.prepared.lookup.catch(() => null) : null;
    this.prepared = undefined;
    const lookup = async () => (ready && await ready) || Promise.all([this.repoFor(ws.path, ws.kind === 'worktree' ? ws.repo_root : undefined), this.currentComparison(runId)]);
    const found = await Promise.race([lookup(), ...(opening ? [opening.closed.then(() => undefined)] : [])]);
    if (!found) return undefined;

    const [repo, comparison] = found;
    return { repo, workspaceId: ws.id, runId, runTitle: run.title, harness: run.harness, workspaceKind: ws.kind, comparison, scope: this.scopes.get(runId) || 'all' };
  }

  /** Opens the run's review at the first changed hunk of `rel` (a file edit clicked in the conversation). */
  async revealEdit(runId, rel) {
    const mode = this.head?.modeFor(runId);
    const inFollow = mode === 'follow';
    // File links from optional Chat/Audit must make their code visible in this same Agent.
    if (this.head && !inFollow && mode !== 'diffs') await this.head.setMode(runId, 'diffs');
    await this.open(runId);
    const run = this.model.run(runId);
    const ws = this.model.workspace(run.workspace_id);
    const base = (await this.currentComparison(runId).catch(() => undefined))?.base;
    let line = 1;
    if (base && rel && !rel.startsWith('/') && !rel.startsWith('..')) {
      const diff = await new Promise(resolve => execFile('git', ['diff', '-U0', '--no-color', '--no-ext-diff', base, '--', rel], { cwd: ws.path, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? '' : out)));
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/m.exec(diff);
      if (hunk) line = Math.max(1, Number(hunk[1]) || 1);
      else if (!diff) {
        // Untracked files are not in `git diff`; they are new, so the hunk starts at line 1.
      }
    }
    const message = { path: rel, line, attribution: 'opened from the conversation', user: true };
    // Follow (AC-264): the file itself, at the change, in the review.
    if (inFollow) { await this.showFollow(runId, { path: rel, line, source: 'user', attribution: message.attribution }); return message; }
    // A freshly opened review may not have its file list yet; the webview keeps it pending.
    this.manager.reveal(runId, message);
    return message;
  }

  /** AC-263: what the header's one-click comparisons show, and whether this folder holds the owner's edits too. */
  rememberChoices(runId, opts) {
    const options = QUICK_COMPARISONS.map(mode => opts.options.find(o => o.mode === mode)).filter(Boolean)
      .map(o => ({ mode: o.mode, label: o.label, available: !!o.available, detail: o.detail || '' }));
    this.choices.set(runId, { options, folderEdits: !!opts.folder_edits });
  }

  /** One click in the review's header: Since task start, Latest run or Entire worktree (AC-263). */
  async chooseComparison(runId, mode) {
    if (!runId || !QUICK_COMPARISONS.includes(mode)) return;
    const opts = await this.options(runId);
    this.rememberChoices(runId, opts);
    const option = opts.options.find(o => o.mode === mode);
    if (!option) return;
    if (!option.available) { this.sayInReview(runId, `${option.label} is unavailable: ${Plain.plain(option.detail, 300)}`); return; }
    this.setComparison(runId, option);
    await this.open(runId, { preserveFocus: true });
  }

  /** A line in the agent's own review, where the owner chose. */
  sayInReview(runId, text) {
    const found = this.manager.panelFor(runId);
    if (found) found.panel.webview.postMessage({ type: 'notice', message: text });
    else require('./notice-center').center.say(text, { error: true });
  }

  async pickComparison(runId) {
    if (!runId) return;
    const opts = await this.options(runId, this.comparisons.get(runId)?.branch);
    const items = opts.options.map(o => ({ label: `$(git-compare) ${o.label}`, description: o.available ? (o.base || '').slice(0, 10) : 'unavailable', detail: o.detail || '', option: o }));
    items.push({ label: '$(git-branch) Other branch…', detail: 'Choose a branch for merge-base (PR-style) or direct tip comparison', other: true });
    const pick = await vscode.window.showQuickPick(items, { title: 'Compare the working tree with…', matchOnDetail: true });
    if (!pick) return;
    let option = pick.option;
    if (pick.other) {
      const branch = await vscode.window.showQuickPick(opts.branches, { title: 'Branch to compare with' });
      if (!branch) return;
      const kind = await vscode.window.showQuickPick([{ label: 'Merge-base (PR-style)', mode: 'branch_merge_base' }, { label: 'Branch tip (direct)', mode: 'branch_tip' }], { title: `Compare with ${branch}` });
      if (!kind) return;
      const withBranch = await this.options(runId, branch);
      option = withBranch.options.find(o => o.mode === kind.mode && o.branch === branch) || withBranch.options.find(o => o.mode === 'branch_merge_base');
    }
    if (!option) return;
    if (!option.available) { this.sayInReview(runId, `${option.label} is unavailable: ${Plain.plain(option.detail, 300)}`); return; }
    this.setComparison(runId, option);
    await this.open(runId);
  }

  async openFileDiff(entry, session) {
    // The standalone app: in the Agent view, never a native diff in a fixed slot.
    if (this.slots && session.overseer?.runId && await this.slots.show(entry.relPath, { runId: session.overseer.runId, from: 'diffs' }).catch(() => false)) return;
    const name = entry.relPath.split('/').pop();
    const empty = vscode.Uri.from({ scheme: 'overseer-git', path: '/' + name, query: JSON.stringify({ empty: true }) });
    await this.files.showDiff(entry.left || empty, entry.right || empty, `${name} (${session.overseer?.comparison?.label || 'review'})`);
  }

  provideGitContent(uri) {
    const q = JSON.parse(uri.query || '{}');
    if (q.empty) return '';
    return this.baseText(q.root, q.ref, q.path);
  }

  /** A file at a comparison, from the daemon (the same method a phone uses); Git directly when the daemon does not know the folder. */
  async baseText(root, ref, rel) {
    const ws = (this.model.state?.workspaces || []).find(w => w.path === root && !w.removed_ms);
    if (ws) {
      const file = await this.client.request('workspace.file', { workspace_id: ws.id, path: rel, base: ref }).catch(() => undefined);
      if (file) return file.before.kind === 'text' ? file.before.text : '';
    }
    return gitShow(root, `${ref}:${rel}`).then(b => b.toString('utf8'), () => '');
  }

  async restore(state) {
    // Serializers run during activation, possibly before the daemon connection is up.
    await this.client.waitConnected(20000);
    await this.model.refresh();
    let run = state.runId && this.model.run(state.runId);
    if (!run && !state.runId) {
      // Reviews saved before run ids were recorded: the newest top-level run in that worktree.
      const repoPath = vscode.Uri.parse(state.repository).fsPath;
      run = this.model.state.runs.filter(r => !r.parent_run_id && this.model.workspace(r.workspace_id)?.path === repoPath).sort((a, b) => b.created_ms - a.created_ms)[0];
    }
    if (!run) return undefined;
    const ws = this.model.workspace(run.workspace_id);
    const why = this.unavailable(run, ws);
    if (why) throw Object.assign(new Error(why), { runTitle: run.title });
    return { repo: await this.repoFor(ws.path, ws.kind === 'worktree' ? ws.repo_root : undefined), workspaceId: ws.id, runId: run.id, runTitle: run.title, harness: run.harness, workspaceKind: ws.kind, comparison: await this.currentComparison(run.id), scope: this.scopes.get(run.id) || 'all' };
  }

  // ---------------------------------------------------------------- Follow

  setFollow(runId, state) {
    if (!runId) return;
    this.follow.set(runId, state);
    this.persistFollow();
    if (/paused/.test(this.followNotes.get(runId) || '')) this.followNotes.delete(runId);
    if (state === 'following') {
      // After the caller's Follow state reaches the review (panel.js posts it right after this
      // returns): a reveal that arrived first found Follow still paused and was dropped, and Resume
      // stayed where it was.
      const last = this.lastReveal.get(runId);
      if (last) queueMicrotask(() => this.manager.reveal(runId, last));
    }
  }

  pauseFollow(runId, reason) {
    if (runId && this.follow.get(runId) === 'following') { this.follow.set(runId, 'paused'); this.persistFollow(); this.log(`follow paused for ${runId}: ${reason}`); }
  }

  async readText(abs) {
    try {
      const stat = await fs.stat(abs);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return undefined;
      const buf = await fs.readFile(abs);
      if (buf.includes(0)) return undefined;
      return buf.toString('utf8');
    } catch { return undefined; }
  }

  remember(abs, text) {
    this.observed.delete(abs); this.observed.set(abs, text);
    while (this.observed.size > 300) this.observed.delete(this.observed.keys().next().value);
  }

  /**
   * The lines (1-based, in `after`) an edit changed: from the first line that differs to the last,
   * or undefined when nothing did. A new file is its top. The old first-changed-line answered two
   * identical texts with the file's last line (an empty line after the final newline): in a burst of
   * edits a concurrent read had already seen this edit, so Follow went to the bottom of the file.
   */
  changedRange(before, after) {
    if (typeof after !== 'string' || before === after) return undefined;
    const b = after.split('\n');
    const last = Math.max(1, b.length > 1 && b[b.length - 1] === '' ? b.length - 1 : b.length);
    if (before === undefined) return { start: 1, end: Math.min(last, 40) };
    const a = before.split('\n');
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    let j = 0; while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
    const start = Math.min(i + 1, last);
    return { start, end: Math.max(start, Math.min(b.length - j, last)) };
  }

  /** First changed line (1-based) between two texts; 1 when there is none. */
  changedLine(before, after) { return this.changedRange(before, after)?.start || 1; }

  async onEvent(event) {
    if (this.embedded) { const run = this.model.run(event.run_id); const root = run && this.model.rootRun(run); if (!this.manager.panelFor(event.run_id) && !this.manager.panelFor(root?.id)) return; }
    // A mark made on another surface (a phone, another window) shows here at once.
    if (event.kind === 'review_mark' && event.run_id && this.marks.has(event.run_id)) {
      const keys = this.marks.get(event.run_id);
      if (event.payload.reviewed) keys.add(event.payload.key); else keys.delete(event.payload.key);
      this.showMarks(event.run_id);
      return;
    }
    if (event.kind === 'review_reject' && event.run_id) { this.manager.panelFor(event.run_id)?.session.invalidate(true); this.showMarks(event.run_id); return; }
    if (event.kind === 'tool' && event.run_id) {
      if (/^(write|edit|multiedit|notebookedit)$/i.test(String(event.payload?.name || '')) && typeof event.payload?.id === 'string') {
        let input; try { input = JSON.parse(event.payload.summary || '{}'); } catch {}
        const file = input?.file_path || input?.filePath || input?.path || input?.notebook_path;
        const tools = this.followEditTools ||= new Map();
        tools.set(JSON.stringify([event.run_id,event.payload.id]), {name:event.payload.name,file:typeof file === 'string' ? file : undefined});
        while (tools.size > 256) tools.delete(tools.keys().next().value); // older tools retain ordinary filesystem fallback
      }
      this.onRead(event); return;
    }
    const toolKey = event.kind === 'tool_result' && event.run_id && typeof event.payload?.id === 'string' ? JSON.stringify([event.run_id,event.payload.id]) : undefined;
    const editTool = toolKey && this.followEditTools?.get(toolKey);
    if (editTool && event.payload.status === 'started') {
      const input = event.payload.input, file = input?.file_path || input?.filePath || input?.path || input?.notebook_path;
      if (typeof file === 'string') editTool.file = file;
    }
    if (toolKey && ['completed','failed','cancelled','stopped'].includes(event.payload.status)) this.followEditTools?.delete(toolKey);
    if (event.kind === 'tool_result' && event.run_id && event.payload?.status === 'completed' && !event.payload.is_error && /^(read|view|notebookread)$/i.test(String(event.payload.name || ''))) {
      this.onRead({ ...event, payload: { name: event.payload.name, summary: JSON.stringify(event.payload.input || {}) } }); return;
    }
    if (event.kind === 'tool_result' && event.run_id && event.payload?.status === 'completed' && !event.payload.is_error && /^(write|edit|multiedit|notebookedit)$/i.test(String(event.payload.name || editTool?.name || ''))) {
      // The announcement can precede permission by seconds. The successful tool
      // result is the completion signal; show its actual file now instead of
      // waiting for the announcement's retry or the background filesystem poll.
      // showFollow still validates/reads the real worktree and followAgent retains
      // manual reading, paused restoration and Audit/Diffs choices.
      this.followCompletedEdit({...event,payload:{...event.payload,input:event.payload.input || {file_path:editTool?.file}}}); return;
    }
    if (event.kind !== 'file_activity' || !event.run_id) return;
    const run = this.model.run(event.run_id) || (await this.model.refresh(), this.model.run(event.run_id));
    if (!run) return;
    const root = this.model.rootRun(run);
    const ws = this.model.workspace(run.workspace_id);
    if (!ws) return;
    // In words, never the confidence tag itself (AC-245).
    const attribution = event.confidence === 'reported' ? 'agent-reported edit' : 'from what the agent asked to change';
    for (const rel of event.payload.paths || []) {
      if (rel.startsWith('/') || rel.startsWith('..')) continue; // outside the workspace
      for (const target of new Set([root.id, run.id])) (this.announcedFiles ||= new Map()).set(target, {runId:run.id,path:rel.split(path.sep).join('/')});
      const abs = path.join(ws.path, rel);
      const pending = this.activityPending ||= new Map();
      const key = JSON.stringify([run.id, abs]);
      const reads = pending.get(key) || new Set();
      const read = { completed: false };
      reads.add(read);
      pending.set(key, reads);
      try {
        // Tool-input events can precede the write; retry briefly for the new content.
        let before = this.observed.get(abs);
        if (before === undefined) {
          // Reuse the visible surface's selected base and share its initial read. Rediscovering
          // every comparison for every concurrent write creates a queue of redundant Git work.
          let initial = this.observing.get(abs);
          if (!initial) {
            initial = (async () => {
              const base = this.manager.panelFor(root.id)?.session.overseer?.comparison?.base
                || (await this.currentComparison(root.id).catch(() => undefined))?.base;
              return base ? this.baseText(ws.path, base, rel) : undefined;
            })();
            this.observing.set(abs, initial);
          }
          try {
            before = await initial;
            if (before !== undefined && !this.observed.has(abs)) this.remember(abs, before);
          } finally {
            if (this.observing.get(abs) === initial) this.observing.delete(abs);
          }
        }
        let text;
        for (const delay of [0, 250, 750, 1500]) {
          // A successful write can arrive during either a read or its retry
          // delay. Keep this read responsible for finding the changed lines.
          if (delay && !read.completed) await new Promise(resolve => {
            const timer = setTimeout(resolve, delay);
            read.wake = () => { clearTimeout(timer); resolve(); };
          });
          read.wake = undefined;
          read.completed = false;
          text = await this.readText(abs);
          if (text !== undefined && text !== before) break;
        }
        if (text === undefined) continue;
        // No difference: a read made for an earlier edit of this file, still retrying, already saw this
        // one and showed it. The lines it found stand (never the end of the file).
        // Compared with the newest text seen, not the one from before this read waited.
        let range = this.changedRange(this.observed.get(abs) ?? before, text), repeat = false;
        if (range) (this.observedRanges ||= new Map()).set(abs, range);
        else { range = this.observedRanges?.get(abs) || { start: 1, end: 1 }; repeat = true; }
        while (this.observedRanges?.size > 300) this.observedRanges.delete(this.observedRanges.keys().next().value);
        const line = range.start;
        this.remember(abs, text);
        // Already followed, and the agent is in another file since: a late read does not go back.
        const last = this.lastFile?.get(root.id);
        if (repeat && last && last.path !== rel) continue;
        const message = { path: rel, line, attribution: run.id === root.id ? attribution : `${attribution}, native child ${run.title}` };
        for (const target of [root.id, run.id]) {
          this.lastReveal.set(target, message);
          this.followNotes.set(target, `Following agent edits (${attribution})`);
          if (this.follow.get(target) === 'following' && !repeat) this.manager.reveal(target, message);
        }
        // Follow (AC-264): the review shows the file the agent is in.
        this.followAgent(root.id, { path: rel, line, end: range.end, attribution: message.attribution, repeat });
        if (run.id !== root.id) this.followAgent(run.id, { path: rel, line, end: range.end, attribution: message.attribution, repeat });
      } finally {
        reads.delete(read);
        if (!reads.size) pending.delete(key);
      }
    }
  }

  // ---------------------------------------------------------------- Follow, in the review (AC-264)

  followCompletedEdit(event) {
    const input = event.payload.input;
    const file = input?.file_path || input?.filePath || input?.path || input?.notebook_path;
    const run = this.model.run(event.run_id);
    const root = run && this.model.rootRun(run);
    const ws = run && this.model.workspace(run.workspace_id);
    if (typeof file !== 'string' || !root || !ws) return;
    const rel = path.isAbsolute(file) ? path.relative(ws.path, file) : file;
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return;
    const normalized = rel.split(path.sep).join('/');
    // Its file activity is still being read: that read shows the edit at its own lines.
    const reads = this.activityPending?.get(JSON.stringify([run.id, path.join(ws.path, rel)]));
    if (reads) {
      for (const read of reads) { read.completed = true; read.wake?.(); }
      return;
    }
    for (const target of new Set([root.id, run.id])) {
      const latest = this.announcedFiles?.get(target);
      if (latest && (latest.runId !== run.id || latest.path !== normalized)) continue;
      const previous = this.lastFile.get(target);
      // The edit's own lines came with its file activity; this only confirms it (or, for a harness
      // that reports no file activity, names the file at its top).
      this.followAgent(target, { path: normalized, line: previous?.path === normalized ? previous.line : 1, end: previous?.path === normalized ? previous.end : undefined,
        attribution: run.id === root.id ? 'the agent finished its edit' : `native child ${run.title} finished its edit`, repeat: true });
    }
  }

  /** A file the agent read (Claude's Read, OpenCode's read): Follow goes there too. */
  onRead(event) {
    const p = event.payload || {};
    if (!/^(read|view|notebookread)$/i.test(String(p.name || ''))) return;
    let input;
    try { input = JSON.parse(p.summary || ''); } catch { return; }
    const file = input?.file_path || input?.filePath || input?.path;
    const run = this.model.run(event.run_id);
    const root = run && this.model.rootRun(run);
    const ws = run && this.model.workspace(run.workspace_id);
    if (typeof file !== 'string' || !root || !ws) return;
    const rel = path.isAbsolute(file) ? path.relative(ws.path, file) : file;
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
    const line = Math.max(1, Number(input.offset) || 1);
    this.followAgent(root.id, { path: rel.split(path.sep).join('/'), line, attribution: 'the agent is reading it' });
    if (run.id !== root.id) this.followAgent(run.id, { path: rel.split(path.sep).join('/'), line, attribution: 'the agent is reading it' });
  }

  /**
   * The agent is in `target.path`: remembered, and shown when its review is in Follow. Edits that come
   * faster than they can be seen wait their turn (FOLLOW_DWELL_MS each, in order); edits to the file
   * already waiting last are one stop, at the union of their lines. `repeat` names a file whose edit
   * was already counted (a completed tool, a read that found nothing new): it only shows when nothing
   * of that file is on screen or waiting.
   */
  followAgent(runId, target) {
    const { repeat, ...rest } = target;
    delete rest.placeholder;
    if (!rest.disk && this.shownFromDisk(runId, rest.path)) return;
    const value = { ...rest, source: 'agent', at: Date.now() };
    this.lastFile.set(runId, value);
    // The agent reported (or, in its turn, wrote) this file: it is no longer an idle-time write.
    if (this.idleWrites?.get(runId)?.delete(value.path)) { const f = this.manager.panelFor(runId); if (f) this.manager.postOverseer(f.session); }
    const found = this.manager.panelFor(runId);
    if (found) this.manager.postOverseer(found.session);
    if (this.head?.modeFor(runId) !== 'follow') { this.followReset(runId); return; }
    const queues = this.followQueues ||= new Map();
    const q = queues.get(runId) || { items: [], nextAt: 0 };
    queues.set(runId, q);
    const tail = q.items[q.items.length - 1];
    if (tail?.path === value.path) {
      if (!repeat && tail.placeholder) Object.assign(tail, { line: value.line, end: value.end, placeholder: false });
      else if (!repeat) { tail.line = Math.min(tail.line || value.line, value.line || tail.line); tail.end = Math.max(tail.end || tail.line, value.end || value.line); tail.edits++; }
      tail.attribution = value.attribution; tail.at = value.at;
    } else if (!(repeat && (q.items.some(item => item.path === value.path) || (q.current?.path === value.path && q.nextAt > Date.now())))) q.items.push({ ...value, edits: 1, placeholder: !!repeat });
    this.followPump(runId);
    this.followTrail(runId);
  }

  /**
   * A reported edit that arrives after Follow already went to that very write from the disk, and
   * then on to another file: the harness's event came late (a loaded Mac), and queuing it would take
   * the owner back to a file the agent left (agent-head: a.txt again after b.txt). The write is the
   * same when the file's modification time is still the one the disk look followed. A new edit of
   * the file changes it, and is followed as usual.
   */
  shownFromDisk(runId, rel) {
    const mtime = this.diskShown?.get(runId)?.get(rel);
    if (mtime === undefined || this.lastFile.get(runId)?.path === rel) return false;
    const root = this.manager.panelFor(runId)?.session.repo.rootUri.fsPath;
    if (!root) return false;
    try { return require('fs').statSync(path.join(root, rel)).mtimeMs === mtime; } catch { return false; }
  }

  /** The next waiting edit goes on screen once the one shown has had its moment. */
  followPump(runId) {
    const q = this.followQueues?.get(runId);
    if (!q || q.timer || !q.items.length) return;
    const dwell = this.followDwellMs ?? FOLLOW_DWELL_MS;
    const wait = q.nextAt - Date.now();
    if (wait > 0) { q.timer = setTimeout(() => { q.timer = undefined; this.followPump(runId); }, wait); return; }
    if (this.head?.modeFor(runId) !== 'follow') { this.followReset(runId); return; }
    const item = q.items.shift();
    q.nextAt = Date.now() + dwell; q.current = item;
    // A user-picked file stays where they are reading until the agent moves to another file; a
    // restored pause stays until resumed.
    const shown = this.manager.panelFor(runId)?.session.followShown;
    const target = shown?.runId === runId && (shown.paused || (shown.source === 'user' && shown.path === item.path))
      ? { ...shown, refresh: true } : { ...item, queued: q.items.length, combined: item.edits - 1 };
    this.showFollow(runId, target).catch(error => this.log('follow: ' + error.message));
    this.followPump(runId);
  }

  /** What Follow's header says about the edits still waiting their turn. */
  followTrail(runId) {
    const q = this.followQueues?.get(runId);
    if (q) this.manager.postFollowTrail?.(runId, { queued: q.items.length });
  }

  /** The owner chose a file or Follow again: edits waiting from before that do not pull them away. */
  followReset(runId) {
    const q = this.followQueues?.get(runId);
    if (q) { clearTimeout(q.timer); this.followQueues.delete(runId); }
  }

  /** The review came up (or switched) in Follow: what it showed, else where the agent is. */
  async followInit(runId, { resume = false } = {}) {
    if (this.head?.modeFor(runId) !== 'follow') return;
    if (!(this.followSince ||= new Map()).has(runId)) this.followSince.set(runId, Date.now());
    const found = this.manager.panelFor(runId);
    if (!found) return;
    const shown = found.session.followShown;
    if (resume && shown?.runId === runId && shown.paused) return this.followAgain(runId);
    if (shown?.runId === runId) return this.showFollow(runId, { ...shown, refresh: true });
    return this.followAgain(runId);
  }

  /**
   * All files' filter: the files of the whole worktree that match, folders never opened included.
   * `answer` gets what is known at once, then the files read since.
   */
  async findFiles(session, query, answer) {
    const index = fileIndex();
    const root = session.repo.rootUri.fsPath;
    const workspace = this.model.workspace(session.overseer?.workspaceId);
    const worktree = { path: workspace?.path || root, repo: workspace?.repo_root || root };

    const reply = () => {
      const { files, total } = index.search([worktree], query, { limit: FILTER_FILES, only: narrow });
      const found = files.map(file => ({ path: file.path, ignored: file.ignored }));
      answer({ query, files: found, total, folders: index.foldersToOpen(worktree, query), cut: index.cutShort(worktree, query) });
    };
    if (index.has(worktree)) { await index.openNamed(worktree, query); reply(); }
    const readAgain = await index.refresh(worktree);
    if (readAgain) { await index.openNamed(worktree, query); reply(); }
  }

  /** "Follow the agent": back to the file the agent is in (or, before it has been in one, its first change). */
  async followAgain(runId) {
    this.followReset(runId);
    const found = this.manager.panelFor(runId);
    if (found?.session.followShown?.runId === runId) found.session.followShown = undefined;
    let target = this.lastFile.get(runId);
    if (!target) {
      // Finding the agent's first change can take a while on a loaded Mac: a file the owner picks
      // (or one Follow moves to) meanwhile is newer, and stays.
      const before = this.followLatest?.get(runId);
      const fallback = await this.head?.defaultTarget(runId).catch(() => undefined);
      if (this.followLatest?.get(runId) !== before) return;
      target = this.lastFile.get(runId) || { ...fallback, source: 'agent', inferred: true };
    }
    if (target.path) return this.showFollow(runId, { ...target, source: 'agent' });
    const evidenceOnly = String(this.model.run(runId)?.capabilities?.file_activity || '').startsWith('unknown');
    this.manager.postFollow(runId, { seq: ++this.followSeq, path: '', source: 'agent', inferred: true, evidenceOnly, problem: evidenceOnly ? 'This agent does not report its current file. You can still browse the file list.' : 'The agent has not opened a file yet. Follow shows its file as soon as it reads or edits one.' });
  }

  /** Follow off (its toggle in the code view, AC-29): the view stays on the file shown, marks and all. */
  async followOff(runId) {
    this.followReset(runId);
    const found = this.manager.panelFor(runId);
    const shown = found?.session.followShown;
    if (shown?.runId === runId && shown.path) return this.showFollow(runId, { ...shown, paused: true, off: true, refresh: true });
    this.manager.postFollow(runId, { seq: ++this.followSeq, path: '', source: 'agent', inferred: true, paused: true, off: true, problem: 'Follow is off. Pick a file in the list, or turn Follow on to go to the agent.' });
  }

  followOffFor(runId) { const shown = this.manager.panelFor(runId)?.session.followShown; return !!(shown?.runId === runId && shown.paused); }

  /** Whether one of the agent's turns (its own run or a native child's) is running now. */
  turnBusy(runId) {
    const run = this.model.run?.(runId);
    if (!run) return false;
    return [run, ...(this.model.descendants?.(runId) || [])].some(r => TURN_BUSY.has(r.status));
  }

  /** Records when the agent's turns start and end (AC-29): the spans its own writes fall in. */
  updateTurn(runId, now = Date.now()) {
    const turns = this.turns ||= new Map();
    let t = turns.get(runId);
    const busy = this.turnBusy(runId);
    if (!t) { t = { busy: false, spans: [] }; turns.set(runId, t); if (busy) t.spans.push([Math.min(now, this.followSince?.get(runId) ?? now), Infinity]); t.busy = busy; return t; }
    if (busy && !t.busy) t.spans.push([now, Infinity]);
    if (!busy && t.busy && t.spans.length) t.spans[t.spans.length - 1][1] = now;
    t.busy = busy;
    while (t.spans.length > 50) t.spans.shift();
    return t;
  }

  trackTurns() {
    for (const session of this.manager.panels?.keys?.() || []) if (session.overseer?.runId) this.updateTurn(session.overseer.runId);
  }

  /** A write at `mtime` was the followed agent's: made while one of its turns ran. */
  agentWrote(runId, mtime) {
    const t = this.updateTurn(runId);
    return t.spans.some(([start, end]) => mtime >= start - 250 && mtime <= end + TURN_GRACE_MS);
  }

  /**
   * Follow from the worktree itself (Follow stayed on README while the
   * agent edited other files). Harness events name only the edits made through its edit tools (Claude
   * Edit/Write, Codex fileChange); an edit made any other way (a shell command such as `sed -i` or
   * `cat > file`, a script, a patch applied through the shell, a harness that reports no files) never
   * moved Follow. The agent's changed files, untracked ones included, are checked on each refresh: the
   * one written last that no reported edit has named goes on screen, at its first changed line.
   * Only writes made while the followed agent's turn runs count (AC-29).
   */
  async followDisk(runId, found) {
    const entries = (found.session.display?.entries || []).filter(e => !e.browsed && e.status !== 6 && typeof e.relPath === 'string').slice(0, 400);
    const root = found.session.repo.rootUri.fsPath;
    const seen = (this.diskSeen ||= new Map()).get(runId);
    const now = new Map();
    await Promise.all(entries.map(async e => { const st = await fs.stat(path.join(root, e.relPath)).catch(() => undefined); if (st?.isFile()) now.set(e.relPath, st.mtimeMs); }));
    this.diskSeen.set(runId, now);
    // The first look is the baseline: what was already changed before Follow came up is not a new
    // edit; a file written since Follow came up is.
    const since = this.followSince?.get(runId) ?? Date.now();
    this.updateTurn(runId);
    let newest, idleChanged = false;
    const idle = (this.idleWrites ||= new Map()).get(runId) || new Map();
    for (const [rel, mtime] of now) {
      if (!((seen ? seen.get(rel) ?? -1 : since) < mtime)) continue;
      // AC-29: only a write made while the followed agent's turn runs is its edit; one made while it
      // is idle (the owner's own, for example) is marked in the list and never moves the view.
      if (!this.agentWrote(runId, mtime)) { if (idle.get(rel) !== mtime) { idle.set(rel, mtime); idleChanged = true; } continue; }
      if (idle.delete(rel)) idleChanged = true;
      if (!newest || mtime > newest.mtime) newest = { rel, mtime };
    }
    for (const rel of idle.keys()) if (!now.has(rel)) { idle.delete(rel); idleChanged = true; }
    while (idle.size > 300) idle.delete(idle.keys().next().value);
    this.idleWrites.set(runId, idle);
    if (idleChanged) this.manager.postOverseer(found.session);
    if (!newest) return;
    // A reported edit of the same file just now already put it on screen, at its own line.
    const last = this.lastFile.get(runId);
    if (last?.path === newest.rel && last.source === 'agent' && !last.disk && Date.now() - (last.at || 0) < 4000) return;
    const abs = path.join(root, newest.rel);
    const text = await this.readText(abs);
    if (text === undefined) return;
    let before = this.observed.get(abs);
    if (before === undefined) {
      const base = found.session.overseer?.comparison?.base;
      before = base ? await this.baseText(root, base, newest.rel).catch(() => undefined) : undefined;
    }
    this.remember(abs, text);
    const range = this.changedRange(before, text);
    if (!range) return;
    (this.observedRanges ||= new Map()).set(abs, range);
    const message = { path: newest.rel, line: range.start, attribution: 'the file it changed last, seen on disk' };
    this.lastReveal.set(runId, message);
    const shown = (this.diskShown ||= new Map()).get(runId) || new Map();
    shown.set(newest.rel, newest.mtime); this.diskShown.set(runId, shown);
    while (shown.size > 300) shown.delete(shown.keys().next().value);
    this.followAgent(runId, { ...message, end: range.end, disk: true });
  }

  /** The file shown changed on disk, or joined or left the agent's changes: shown again, where it was. */
  async followPoll(runId) {
    const found = this.manager.panelFor(runId);
    if (found && this.head?.modeFor(runId) === 'follow') await this.followDisk(runId, found).catch(error => this.log('follow: ' + error.message));
    const shown = found?.session.followShown;
    if (!shown || shown.runId !== runId || this.head?.modeFor(runId) !== 'follow') return;
    const seq = this.followLatest.get(runId);
    if (shown.seq !== seq) return; // a newer target is still loading
    const abs = path.join(found.session.repo.rootUri.fsPath, shown.path);
    const mtimeMs = await fs.stat(abs).then(st => st.mtimeMs, () => -1);
    if (this.followLatest.get(runId) !== seq || found.session.followShown !== shown) return;
    if (mtimeMs !== shown.mtimeMs || this.isChanged(found.session, shown.path) !== shown.changed) await this.showFollow(runId, { ...shown, refresh: true });
  }

  isChanged(session, rel) { return !!session.display?.entries.some(e => !e.browsed && e.relPath === rel); }

  /**
   * Shows a file of the agent's worktree in its review's Follow view: its current text, the agent's
   * changes marked (against the comparison base), at `line`. `source` is 'agent' (where the agent is)
   * or 'user' (picked in All files, or opened from the conversation).
   */
  async showFollow(runId, { path: rel, line, end, source = 'agent', attribution, inferred = false, refresh = false, paused = false, off = false, queued = 0, combined = 0 }) {
    const found = this.manager.panelFor(runId);
    if (!found || typeof rel !== 'string') return;
    const root = found.session.repo.rootUri.fsPath;
    rel = rel.split(path.sep).join('/');
    const abs = path.join(root, rel);
    const inside = path.relative(root, abs);
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return;
    const seq = ++this.followSeq;
    this.followLatest.set(runId, seq);
    // Picking the file already on screen takes control of scrolling now.
    // A same-file edit during the read below should refresh the user's view.
    const shown = found.session.followShown;
    if (source === 'user' && !refresh && shown?.runId === runId && shown.path === rel) {
      found.session.followShown = { ...shown, source, line, end, attribution, inferred, paused, off: paused && off };
    }
    let text, problem, mtimeMs = -1;
    try {
      const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(abs)]);
      const relative = path.relative(realRoot, realFile);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('This file points outside the agent’s worktree.');
      const st = await fs.stat(realFile);
      mtimeMs = st.mtimeMs;
      if (!st.isFile()) problem = `${rel} is a folder.`;
      else if (st.size > FOLLOW_MAX_BYTES) problem = `${rel} is too large to show here (${(st.size / 1048576).toFixed(1)} MB).`;
      else {
        const buf = await fs.readFile(realFile);
        if (buf.subarray(0, 8000).includes(0)) problem = `${rel} is a binary file.`;
        else text = buf.toString('utf8');
      }
    } catch (error) { if (error.code !== 'ENOENT') this.log?.('follow: ' + error.message); problem = error.code === 'ENOENT' ? `${rel} is no longer in the agent's worktree (it was removed).` : Plain.failure(error, `${rel} could not be read.`); }
    const changed = this.isChanged(found.session, rel);
    const base = found.session.overseer?.comparison?.base;
    let marks;
    if (text !== undefined && changed && base && text.length <= MARK_MAX_CHARS) {
      const before = await this.baseText(root, base, rel).catch(() => undefined);
      if (before !== undefined) marks = this.followMarks(before, text);
    }
    if (this.followLatest.get(runId) !== seq) return; // a newer one is on its way
    found.session.followShown = { runId, seq, path: rel, line, end, source, attribution, inferred, paused, off: paused && off, mtimeMs, changed };
    const evidenceOnly = String(this.model.run(runId)?.capabilities?.file_activity || '').startsWith('unknown');
    const idle = this.idleWrites?.get(runId)?.has(rel) || false;
    this.manager.postFollow(runId, { seq, path: rel, line, end, source, attribution, evidenceOnly, inferred, paused, off: paused && off, idle, text, problem, marks, reveal: !refresh, queued, combined });
  }

  /** The agent's changes to a file as line marks: added and changed ranges (1-based), and removals. */
  followMarks(before, after) {
    const old = splitLines(before);
    const added = [], changed = [], removed = [];
    for (const h of diffLines(old, after)) {
      const gone = old.slice(h.origStart, h.origStart + h.origLen);
      if (!h.modLen) { removed.push({ line: h.modStart, count: h.origLen }); continue; }
      const range = { start: h.modStart + 1, end: h.modStart + h.modLen };
      if (!h.origLen) { added.push(range); continue; }
      changed.push(h.origLen === h.modLen ? { ...range, was: gone.map(l => l.trim().slice(0, 90)) } : { ...range, replaced: h.origLen });
    }
    return { added, changed, removed };
  }
}

module.exports = { Review, statusLetter };
