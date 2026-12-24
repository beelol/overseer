// Starting agents (AC-47, AC-59): what the composer and the New Task form offer (repositories,
// harnesses, compatible accounts with their sign-in state, remembered defaults) and the one
// daemon request that creates a task.
const vscode = require('vscode');
const GroupWords = require('../media/account-groups-text.js');
const path = require('path');
const { titleLine } = require('./shared/task-title');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const features = require('./features');
const settingsWrites = require('./settings-writes');
const { execFile } = require('child_process');
const { ModelDiscovery } = require('./model-discovery');
const ToolInstall = require('./harness-alerts');
const WorkspaceChoice = require('../media/workspace-choice.js');

const INSTALL = { claude: 'https://docs.anthropic.com/en/docs/claude-code/setup', codex: 'https://developers.openai.com/codex/cli', opencode: 'https://opencode.ai/docs', antigravity: 'https://antigravity.google/docs/install' };

function gitRoot(dir) {
  return new Promise(resolve => execFile('git', ['rev-parse', '--show-toplevel'], { cwd: dir }, (err, out) => resolve(err ? undefined : out.trim())));
}

/** `~` and `~/…` are the home folder; anything else is returned as typed. */
function expandHome(p) { return p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p; }

function hints(caps) {
  const out = [];
  const yes = v => typeof v === 'string' && v.startsWith('supported');
  if (yes(caps.children)) out.push('native children');
  if (yes(caps.approvals)) out.push('approvals');
  if (yes(caps.follow_up)) out.push('follow-ups');
  if (yes(caps.interrupt)) out.push('interrupt');
  if (typeof caps.file_activity === 'string' && caps.file_activity.startsWith('unknown')) out.push('filesystem-only edits');
  return out;
}

class TaskLauncher {
  constructor(context, client, model, refreshAccounts) {
    this.context = context; this.client = client; this.model = model; this.refreshAccounts = refreshAccounts;
    this.modelDiscovery = new ModelDiscovery(client);
  }

  defaults() {
    const local = this.context.globalState.get('overseer.composerDefaults', {});
    const manual = this.model.clientPreferences?.agentManual;
    return manual === undefined ? local : { ...local, ...(manual || { account: '', harness: '', model: '' }) };
  }
  async saveDefaults(d) {
    const before = this.model.clientPreferences?.agentManual;
    if (d.routing !== 'auto' && d.account && d.harness && d.harness !== 'generic' &&
        (before?.account !== d.account || before?.harness !== d.harness || before?.model !== (d.model || ''))) {
      await this.model.clientPreferences?.chooseAgent({ account: d.account, harness: d.harness, model: d.model || '' });
    }
    return this.context.globalState.update('overseer.composerDefaults', { ...this.defaults(), ...d });
  }

  /**
   * The repositories the composer offers (AC-260): open folders, then recent ones (added in the
   * picker, or with agents), then Git repositories beside an open one ("nearby", for the picker's
   * search). Nearby ones are not inspected until chosen.
   */
  async repos() {
    const folders = vscode.workspace.workspaceFolders || [];
    const repos = new Map();
    const open = (await Promise.all(folders.map(f => gitRoot(f.uri.fsPath)))).filter(Boolean);
    for (const root of open) repos.set(root, 'open folder');
    for (const p of await this.knownRepos()) if (!repos.has(p)) repos.set(p, 'recent');
    for (const t of [...(this.model.state.tasks || [])].sort((a, b) => b.created_ms - a.created_ms)) if (!repos.has(t.repo_root)) repos.set(t.repo_root, 'recent');
    const info = await Promise.all([...repos].map(async ([p, source]) => { const inspected = await this.client.request('repo.inspect', { path: p }).catch(() => ({})); return { path: p, name: path.basename(p), source, branch: inspected.branch, own: inspected.overseer_own === true }; }));
    // Overseer's own conversation folder is never offered as a project (the owner's
    // report: "Start as an agent" started a Codex agent "in scratch"). With no project known the
    // composer asks for a repository instead of choosing one.
    const out = info.filter(r => !r.own && (r.branch !== undefined || r.source === 'open folder')).map(({ own, ...r }) => r);
    const seen = new Set(repos.keys());
    for (const parent of new Set(open.map(r => path.dirname(r)))) {
      let names = [];
      try { names = fs.readdirSync(parent, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name).sort(); } catch {}
      for (const name of names.slice(0, 200)) {
        const p = path.join(parent, name);
        if (seen.has(p) || !fs.existsSync(path.join(p, '.git'))) continue;
        seen.add(p); out.push({ path: p, name, source: 'nearby' });
        if (out.length >= 60) return out;
      }
    }
    return out;
  }

  /**
   * Repositories added to Overseer's projects, most recent first: from the composer's picker or by
   * Overseer chat's add_repo. The daemon keeps the one list (`repo.added`).
   */
  async knownRepos() { return ((await this.client.request('repo.added', {}).catch(() => ({}))).repos || []).map(r => r.path).filter(p => typeof p === 'string'); }

  /**
   * A repository from a path typed in the composer's picker (AC-260): `~` is the home folder, a
   * folder inside a repository means that repository. Refusals are plain words for the picker.
   */
  async addRepo(input) {
    const typed = String(input || '').trim();
    if (!typed) throw new Error('Type the path of a folder.');
    const full = expandHome(typed);
    if (!path.isAbsolute(full)) throw new Error('Type the full path, starting with / or ~.');
    // The daemon checks the folder, finds its Git root and adds it to Overseer's projects, the
    // same call Overseer chat's add_repo makes; its refusals are plain words.
    const added = await this.client.request('repo.add', { path: full });
    return { path: added.path, name: added.name, source: 'chosen', branch: added.branch ?? undefined };
  }

  /** Folders that complete a typed path (the picker's Tab), Git repositories marked. */
  async pathHints(input) {
    const typed = String(input || '');
    const full = expandHome(typed);
    if (!path.isAbsolute(full)) return [];
    const dir = typed.endsWith('/') ? full : path.dirname(full);
    const prefix = typed.endsWith('/') ? '' : path.basename(full).toLowerCase();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    const shown = typed.endsWith('/') ? typed : typed.slice(0, typed.length - path.basename(full).length);
    return entries.filter(d => d.isDirectory() && d.name.toLowerCase().startsWith(prefix) && (prefix.startsWith('.') || !d.name.startsWith('.')))
      .map(d => d.name).sort((a, b) => a.localeCompare(b)).slice(0, 8)
      .map(name => ({ path: shown + name + '/', git: fs.existsSync(path.join(dir, name, '.git')) }));
  }

  accounts() {
    const groups = this.model.state?.account_groups || [];
    return (this.model.accounts || []).map(a => {
      const st = this.model.profileStatus.get(a.id);
      if (st?.manual_only) {
        const plan = GroupWords.billingLabel(st);
        const label = [a.name, plan].join(' · ');
        a = { ...a, manualOnly: true, account: { ...a.account, plan, email: null, short: label, label } };
      }
      // An account whose group is off can't be picked (AC-313): "Work is off".
      return { ...a, unusable: a.usable === false ? (a.unusable_reason || GroupWords.unusable(groups, a.id) || 'Off') : (GroupWords.unusable(groups, a.id) || undefined), signedIn: !!st?.logged_in, signedInKnown: typeof st?.logged_in === 'boolean', statusDeferred: st?.deferred === true, statusObservedMs: Number.isFinite(st?.observed_ms) ? st.observed_ms : null, installed: st?.installed === true, plan: a.account?.plan || st?.identity?.plan, label: a.account?.label || a.name, short: a.account?.short || a.name, fingerprint: (st?.identity?.account_fingerprint || st?.identity?.fingerprint || '').slice(0, 8), usage: a.manualOnly ? undefined : this.model.accountUsage?.get(a.id), modelCatalog: this.modelDiscovery.cache.get(a.id) };
    });
  }

  /**
   * An account added after the composer loaded has no model list yet (STANDALONE-AC-13): read each
   * such list once, in the background, and call `changed` when one arrives so open views show it.
   * A failed read is kept for its interval, so this never retries in a loop.
   */
  discoverNewCatalogs(changed) {
    for (const a of this.accounts()) {
      if (a.installed && !a.modelCatalog && !this.modelDiscovery.pending.has(a.id)) this.modelDiscovery.read(a).then(() => changed(), () => {});
    }
  }

  async data() {
    const harnesses = (await this.client.request('harness.list')).map(h => ({ harness: h.harness, installed: h.installed, version: h.version, ...ToolInstall.shown(h), hints: hints(h.capabilities || {}), install_url: INSTALL[h.harness] }));
    await this.refreshAccounts();
    // Discovery populates the catalog cache. A profile can be renamed or
    // removed while it runs, so take the picker snapshot after the last await.
    await Promise.all(this.accounts().map(a => this.modelDiscovery.read(a)));
    // A task sends this mode as an explicit override. Never grant commands on a failed read.
    const reply = await this.client.request('permission.task_mode', {}).catch(() => undefined);
    const taskMode = ['auto', 'acceptEdits', 'manual'].includes(reply?.mode) ? reply.mode : 'manual';
    return { repos: await this.repos(), harnesses, trusted: vscode.workspace.isTrusted, defaults: this.defaults(), sharedManual: this.model.clientPreferences?.agentManual, taskMode,
      showAppServer: vscode.workspace.getConfiguration('overseer').get('showCodexAppServer', false),
      autoRouting: features.enabled(vscode, 'autoRouting'),
      autoEnabled: (await this.client.request('auto.mode.get')).enabled === true,
      autoExcludedProfiles: (await this.client.request('settings.get')).settings.excludedProfiles || [],
      accounts: this.accounts(),
      continuity: this.continuity ? this.continuity() : undefined };
  }

  async setAutoRouting(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Auto routing requires on or off.');
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change automatic routing.');
    const old = await this.client.request('auto.mode.get');
    await this.client.request('auto.mode.set', { enabled });
    try {
      await settingsWrites.serial(() => vscode.workspace.getConfiguration('overseer').update('experimental.autoRouting', enabled, vscode.ConfigurationTarget.Global));
    } catch (error) {
      await this.client.request('auto.mode.set', { enabled: old.enabled === true });
      throw error;
    }
  }

  async setAutoAccount(id, allowed) {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change automatic accounts.');
    if (id === 'local-ollama') throw new Error('Choose local models in Continuity’s local fallback settings.');
    if (typeof allowed !== 'boolean' || !this.accounts().some(a => a.id === id)) throw new Error('Unknown automatic account choice.');
    const apply = async () => {
      if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change automatic accounts.');
      if (allowed && this.model.profileStatus.get(id)?.manual_only) throw new Error('This account requires manual selection.');
      const { settings: state } = await this.client.request('settings.account.set', { id, allowed });
      if (!state || !Array.isArray(state.excludedProfiles)) throw new Error('The daemon did not return confirmed account settings.');
      // An acknowledgement may trail a newer writer event from another window.
      // Refresh the sole settings publisher; never broadcast this RPC snapshot.
      await this.refreshAccountSettings?.();
      return state;
    };
    this.autoAccountChange = (this.autoAccountChange || Promise.resolve()).catch(() => {}).then(apply);
    return this.autoAccountChange;
  }

  async browse(title = 'Repository for the agent') {
    const uri = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title });
    return uri?.[0] ? this.addRepo(uri[0].fsPath) : undefined;
  }

  /** Only an open Git workspace supplies an implicit destination. In Home, ask the owner. */
  async swarmRepo() {
    const folders = vscode.workspace.workspaceFolders || [];
    const open = [...new Set((await Promise.all(folders.map(f => gitRoot(f.uri.fsPath)))).filter(Boolean))];
    if (open.length === 1) return open[0];
    const roots = open.length ? open : await this.knownRepos();
    const browse = () => this.browse('Repository for the swarm');
    if (!roots.length) return (await browse())?.path;
    const items = roots.map(root => ({ label: path.basename(root), description: root, root }));
    if (!open.length) items.push({ label: '$(folder-opened) Choose a Git repository…', browse: true });
    const selected = await vscode.window.showQuickPick(items, { title: 'Start swarm: repository', matchOnDescription: true });
    if (!selected) return undefined;
    if (selected.browse) return (await browse())?.path;
    if (!open.length && await gitRoot(selected.root) !== selected.root) {
      throw new Error('That folder is no longer a Git repository. Choose its current location.');
    }
    return selected.root;
  }

  async branches(repo) {
    const info = await this.client.request('repo.inspect', { path: String(repo) });
    return { repo, list: info.branches || [], head: info.branch };
  }

  /** Creates the task; returns the new run id. Throws a message suitable for inline display. */
  async start(f) {
    if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to start agents.');
    const repo = String(f.repo || ''); const harness = String(f.harness || '');
    if (!repo) throw new Error('Choose a repository.');
    let program, args = [];
    if (f.routing === 'auto' && !features.enabled(vscode, 'autoRouting')) throw new Error(features.offMessage('autoRouting'));
    if (f.routing === 'auto') {
      if (!String(f.prompt || '').trim()) throw new Error('Describe the task.');
      if (f.options?.images?.length) throw new Error('Auto starts cannot include images yet. Choose a manual agent for this task.');
    } else if (harness === 'generic') {
      program = String(f.program || '');
      if (!path.isAbsolute(program)) throw new Error('Use an absolute path for the program.');
      try { args = JSON.parse(f.args || '[]'); } catch { throw new Error('Arguments must be a JSON array of strings.'); }
      if (!Array.isArray(args) || !args.every(a => typeof a === 'string')) throw new Error('Arguments must be a JSON array of strings.');
    } else if (!f.account) throw new Error('Choose an account.');
    const unsaved = vscode.workspace.textDocuments.filter(d => d.isDirty && d.uri.scheme === 'file' && !path.relative(repo, d.uri.fsPath).startsWith('..'));
    if (f.mode === 'current' && unsaved.length) {
      const choice = await vscode.window.showWarningMessage(`${unsaved.length} unsaved editor(s) in this checkout.`, { modal: true, detail: 'They stay as labeled unsaved drafts; the agent only sees files on disk.' }, 'Continue');
      if (choice !== 'Continue') return undefined;
    }
    const prompt = String(f.prompt || '');
    if (f.routing === 'auto') return this.startAuto(f, repo, prompt);
    const created = await this.client.request('task.create', { repo, harness, profile_id: harness === 'generic' ? undefined : f.account, workspace_mode: f.mode === 'current' ? 'current' : 'worktree',
      ...(f.mode === 'current' ? {} : worktreeSetup(repo)),
      ...(harness === 'claude' ? { manual_billing: f.manualBilling === true && this.model.profileStatus.get(f.account)?.manual_only === true } : {}),
      target_ref: f.mode !== 'current' && f.ref ? f.ref : undefined, model: f.model || undefined, prompt, title: titleFor(prompt, program), program, args,
      // Codex's app server takes Overseer's mode as its policy (AC-328) unless approvals were picked by hand.
      approval_policy: ['codex', 'codex-app'].includes(harness) && f.approval ? f.approval : undefined, unsaved: unsaved.map(d => path.relative(repo, d.uri.fsPath)),
      effort: f.options?.effort, permission_mode: harness === 'generic' ? undefined : f.options?.permission_mode, images: f.options?.images })
      // A tool that could not be installed: the typed refusal in plain words.
      .catch(error => { throw ToolInstall.refusal(error) ? new Error(ToolInstall.refusal(error)) : error; });
    if (created.launch_error) throw new Error(`Could not start ${harness}: ${created.launch_error}`);
    // A temporary offline task must not replace the shared or per-window agent default.
    const temporaryLocal = f.beforeOffline && harness === 'opencode-serve' && f.account === 'local-ollama';
    const agent = temporaryLocal ? {} : { routing: 'manual', harness, account: f.account, model: f.model || '', effort: f.options?.effort || '' };
    await this.saveDefaults({ repo, ...agent, permission_mode: f.options?.permission_mode || '',
      mode: WorkspaceChoice.normal(f.mode), modeByRepo: WorkspaceChoice.remember(this.defaults().modeByRepo, repo, f.mode), ...(f.approval ? { approval: f.approval } : {}) });
    await this.model.refresh();
    return created.run.id;
  }

  async startAuto(f, repo, prompt) {
    const mode = await this.client.request('auto.mode.get');
    if (mode.enabled !== true) throw new Error('Turn Auto routing on before starting an automatic agent.');
    // Continuity's isolated Ollama profile needs its own verified Auto route
    // adapter and memory admission; project-configured OpenCode already has one.
    const excluded = (await this.client.request('settings.get')).settings.excludedProfiles || [];
    const accounts = this.accounts().filter(a => !a.manualOnly && !excluded.includes(a.id) && a.id !== 'local-ollama' && ((a.signedIn &&
      (a.harnesses || []).some(h => ['codex', 'claude'].includes(h))) ||
      (a.installed && (a.harnesses || []).includes('opencode'))));
    if (accounts.length > 8) throw new Error('Auto routing currently supports up to eight signed-in accounts.');
    const preferred = String(f.preferredHarness || '');
    if (preferred && !['codex-app', 'claude', 'opencode'].includes(preferred)) throw new Error('Unsupported Auto harness preference.');
    const request = { repo, prompt, title: titleFor(prompt),
      workspace_mode: f.mode === 'current' ? 'current' : 'worktree',
      ...(f.mode !== 'current' && f.ref ? { target_ref: f.ref } : {}),
      allowed_profiles: accounts.map(a => a.id),
      ...(preferred ? { preferred_harness: preferred } : {}),
      approval_policy: 'on-request' };
    const hash = crypto.createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const previous = this.context.globalState.get('overseer.autoPendingStart');
    const workUnitId = previous?.hash === hash ? previous.workUnitId : `ui-${crypto.randomUUID()}`;
    await this.context.globalState.update('overseer.autoPendingStart', { hash, workUnitId });
    const created = await this.client.request('auto.start', { ...request, work_unit_id: workUnitId });
    if (!created.run?.id) throw new Error(autoPauseMessage(created, accounts));
    await this.context.globalState.update('overseer.autoPendingStart', undefined);
    await this.saveDefaults({ repo, routing: 'auto', preferredHarness: preferred,
      mode: WorkspaceChoice.normal(f.mode), modeByRepo: WorkspaceChoice.remember(this.defaults().modeByRepo, repo, f.mode) });
    await this.model.refresh();
    return created.run.id;
  }
}

function autoPauseMessage(created, selected) {
  const reasons = (created.decision?.exclusions || []).map(x => x.reason);
  if (selected.length === 0) return 'Auto routing waiting: no accounts selected.';
  if (reasons.length && reasons.every(x => x === 'quota_exhausted')) return 'Auto routing paused: available account allowance is exhausted. Choose a manual agent or wait for a reset.';
  if (reasons.length && reasons.every(x => x === 'pool_in_flight_unknown_draw')) return 'Auto routing paused: an agent is already using the available account. Try again when it finishes.';
  if (created.discovery_failures?.length && !reasons.length) return 'Auto routing paused: account or model availability could not be checked. Refresh and try again, or choose a manual agent.';
  return 'Auto routing paused: no eligible route. Refresh account usage or choose a manual agent.';
}

/**
 * The repository's setup command for a new worktree (`overseer.worktree.setup`, which can differ
 * per folder), sent with every worktree start: empty clears what the daemon kept for the
 * repository, so a start from Overseer or a phone follows this setting too.
 */
function worktreeSetup(repo) {
  const config = vscode.workspace.getConfiguration('overseer.worktree', vscode.Uri?.file ? vscode.Uri.file(repo) : undefined);
  const command = String(config.get('setup', '') || '').trim();
  const seconds = Number(config.get('setupTimeoutSeconds', 600));
  return { worktree_setup: command, ...(command && Number.isFinite(seconds) ? { worktree_setup_timeout_ms: Math.round(Math.min(7200, Math.max(1, seconds)) * 1000) } : {}) };
}

/** A short title from the first line of the prompt (the full prompt stays on the task). */
// The title is the task's first line (shared/task-title.js); a task with no words is named after its program.
function titleFor(prompt, program) {
  return titleLine(prompt) || path.basename(program || 'task');
}

module.exports = { TaskLauncher, gitRoot, hints, titleFor, worktreeSetup };
