// User controls for one category. Fetch the current generation/revision before every
// versioned transition; Stop is intentionally ID-only so a stale view cannot block it.
const { randomUUID } = require('crypto');

const QUOTA = { measured: 'measured', stale: 'reading stale', unknown: 'usage unknown',
  allowance_unknown: 'allowance unknown', exhausted: 'exhausted', fixture: 'fixture allowance' };
const LOCAL = 'local-ollama';
const HARNESS = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };

// The daemon still qualifies the chosen accounts and enforces account groups.
// Local models require a pinned tag and must never join a cloud account pool.
function swarmAccountChoices(profiles, readback) {
  const local = readback.director?.profile_id === LOCAL;
  return profiles.filter(profile => {
    if (local || profile.id === LOCAL) return local && profile.id === LOCAL;
    if (profile.harness === 'opencode') return readback.source_change_permission === 'isolated';
    if (profile.harness === 'generic') return readback.director?.kind === 'fixture_scripted';
    return profile.harness === 'codex' || profile.harness === 'claude';
  });
}

function capacityRefusal(reason) {
  return reason === 'local_worker_slot_unavailable' || reason === 'codex_review_worker_slot_unavailable' ||
    reason === 'codex_review_worker_account_unavailable';
}

/** Build the Swarm director route only from launcher defaults. Chat settings are deliberately absent. */
function directorFromLauncherDefaults(defaults) {
  if (defaults.account === LOCAL) {
    return { harness: 'opencode', profile_id: LOCAL, model: defaults.model };
  }
  // Auto saves only a harness preference. A prior manual account, model
  // and effort can belong to another provider and must stay out of this route.
  const automatic = defaults.routing === 'auto';
  const selectedHarness = automatic ? defaults.preferredHarness : defaults.harness;
  if (!selectedHarness) return undefined;
  const harness = selectedHarness === 'codex-app' ? 'codex' : selectedHarness;
  if (automatic) return { harness };
  return {
    harness,
    ...(defaults.account ? { profile_id: defaults.account } : {}),
    ...(defaults.model ? { model: defaults.model } : {}),
    ...(defaults.effort ? { effort: defaults.effort } : {}),
    ...(defaults.permission_mode ? { permission_mode: defaults.permission_mode } : {}),
  };
}

// Swarm has its own scope confirmation. It can use an installed local model
// without changing what the owner's other agents use.
function localSwarmChoices(inventory, maxActive, preferredModel) {
  // Reserve a slot for the director. The daemon rechecks free slots on confirmation.
  const maxWorkers = Math.min(4, maxActive - 1);
  const choices = [];
  for (const model of inventory.models || []) {
    if (!model.installed || !model.tools || model.fit?.status !== 'fits') continue;
    const size = (model.fit.bytes / 2 ** 30).toFixed(1);
    const memory = model.fit.measured ? 'measured' : 'estimated';
    const director = directorFromLauncherDefaults({ account: LOCAL, model: 'ollama/' + model.tag });
    const description = `${size} GiB ${memory}`;
    choices.push({ label: `${model.tag} · Auto`, description, director });
    for (let limit = 1; limit <= maxWorkers; limit++) {
      const count = limit === 1 ? '1 worker' : `Up to ${limit} workers`;
      choices.push({ label: `${model.tag} · ${count}`, description, director, localWorkerLimit: limit });
    }
  }
  if (preferredModel) {
    choices.sort((a, b) => Number(b.director.model === preferredModel) - Number(a.director.model === preferredModel));
  }
  return choices;
}

/** The daemon's S0 read-back as the few lines the owner confirms. */
function describeReadback(readback) {
  const pool = readback.account_pool || {};
  const accounts = (pool.accounts || []).map(a => `${a.label || a.target} (${QUOTA[a.quota] || a.quota})`).join(', ');
  const allocation = readback.allocation || {};
  const director = readback.director || {};
  const local = director.profile_id === LOCAL;
  const ceiling = readback.ceiling || {};
  const automatic = local && ceiling.automatic ? ' · Auto' : '';
  return [
    `Source changes: ${readback.source_change_permission === 'isolated'
      ? 'allowed in isolated worktrees' : 'review only'}`,
    ...((readback.backlog || []).length ? [`Backlog: ${readback.backlog.length} supplied item${readback.backlog.length === 1 ? '' : 's'}`] : []),
    ...(local ? [
      'Local only · the Swarm shares one Ollama model',
      'Workers use file tools. The director checks the combined changes.',
      'Overseer checks memory before launch. No cloud fallback.'
    ] : [
      `Accounts: ${accounts || 'none approved'}`,
      `Allocation: up to ${allocation.run_allocation_percent}% of each account's remaining allowance per window, ${allocation.finishing_reserve_percent}% of that kept for finishing`
    ]),
    `Ceiling: up to ${ceiling.workers} ${ceiling.workers === 1 ? 'worker' : 'workers'} (of ${ceiling.agents_max_active} agents)${automatic}`,
    `Deadline: ${Math.round((readback.deadline_ms || 0) / 60000)} min`,
    `Director: ${director.state === 'qualified'
      ? [HARNESS[director.harness] || director.harness, director.model, local ? undefined : director.effort, director.permission_mode].filter(Boolean).join(' · ')
      : `blocked (${director.reason})`}`,
  ].join('\n');
}

class SwarmControls {
  constructor(client, refresh, confirmStop) {
    this.client = client;
    this.refresh = refresh;
    this.confirmStop = confirmStop;
  }
  async change(method, runId) {
    try {
      const run = await this.client.request('swarm.get', { id: runId });
      return await this.client.request(method, { run_id: runId,
        generation: run.generation, revision: run.revision });
    } finally {
      await this.refresh();
    }
  }
  pause(runId) { return this.change('swarm.pause', runId); }
  resume(runId) { return this.change('swarm.resume', runId); }
  off(runId) { return this.change('swarm.off', runId); }
  async editAccounts(runId, pickAccounts) {
    try {
      const run = await this.client.request('swarm.get', { id: runId });
      const profiles = await this.client.request('profile.list');
      const reviewed = run.account_selection?.reviewed_targets;
      if (!Array.isArray(reviewed)) throw new Error('This Swarm has no saved account selection.');
      const eligible = swarmAccountChoices(profiles, run.start?.readback || run);
      const targets = await pickAccounts(run, reviewed
        .map(id => eligible.find(profile => profile.id === id))
        .filter(Boolean)
        .map(profile => ({ ...profile, picked: (run.allowed_targets || []).includes(profile.id) })));
      if (!targets) return { status: 'cancelled' };
      return await this.client.request('swarm.targets.set', { run_id: runId,
        request_id: randomUUID(), expected_control_revision: run.control_revision,
        allowed_targets: targets, owner_confirmed: true });
    } catch (error) {
      if (/stale control revision/.test(error.message)) {
        throw new Error('This Swarm changed while you were choosing accounts. Open the account picker again.');
      }
      throw error;
    } finally {
      await this.refresh();
    }
  }
  async extendDeadline(runId, additionalMs) {
    if (!Number.isSafeInteger(additionalMs) || additionalMs <= 0) throw new Error('Invalid extension duration.');
    try {
      const run = await this.client.request('swarm.get', { id: runId });
      const expected = run.created_ms + run.policy.effective.deadline_ms;
      if (!Number.isSafeInteger(expected)) throw new Error('This Swarm has no valid deadline.');
      return await this.client.request('swarm.deadline.extend', { run_id: runId,
        request_id: randomUUID(), expected_deadline_at_ms: expected, additional_ms: additionalMs });
    } finally {
      await this.refresh();
    }
  }
  /**
   * The normal start (S0): category, objective and repositories, one read-back,
   * one yes. `ui.pickAccounts(readback)` is asked only when no account is
   * approved yet; `ui.confirm(readback, text)` is the owner's single yes.
   * Returns the started run, or `{ status }` when nothing was committed.
   */
  async start({ category, objective, backlog = [], repositories, director, localWorkerLimit, source_change_permission = 'none' }, ui) {
    if (!['none', 'isolated'].includes(source_change_permission)) throw new Error('Choose review only or isolated source changes.');
    const base = { category, objective, backlog, repositories, source_change_permission, ...(director ? { director } : {}) };
    if (director?.profile_id === LOCAL) {
      if (source_change_permission !== 'isolated') {
        throw new Error('Local Swarm requires isolated worktrees. Review-only mode is unavailable with OpenCode.');
      }
      base.allowed_targets = [LOCAL];
      if (localWorkerLimit !== undefined) base.policy = { max_workers: localWorkerLimit };
    }
    let params = base;
    let back = await this.client.request('swarm.start', params);
    if (back.readback.account_pool.needs_account_selection && director?.profile_id !== LOCAL) {
      const targets = await ui.pickAccounts(back.readback);
      if (!targets || !targets.length) return { status: 'cancelled' };
      params = { ...base, allowed_targets: targets };
      back = await this.client.request('swarm.start', params);
    }
    const requestId = randomUUID();
    for (let shown = 0; shown < 2; shown++) {
      if (back.readback.director.state !== 'qualified') {
        const reason = back.readback.director.reason;
        return { status: 'blocked', readback: back.readback,
          reason: capacityRefusal(reason) ? back.readback.summary : reason };
      }
      if (!await ui.confirm(back.readback, describeReadback(back.readback))) return { status: 'cancelled' };
      const result = await this.client.request('swarm.start', { ...params, request_id: requestId,
        confirm_readback_sha256: back.readback_sha256 });
      if (result.status !== 'readback_changed') {
        await this.refresh();
        if (result.status === 'blocked' && capacityRefusal(result.reason)) {
          return { ...result, reason: result.readback.summary };
        }
        if (result.status === 'started' && result.director && result.director.status !== 'launched') {
          return { ...result, status: 'blocked', reason: result.director.reason || result.director.status };
        }
        return result;
      }
      back = result; // What changed is shown again before anything starts.
    }
    return { status: 'readback_changed' };
  }
  async stop(runId) {
    const run = await this.client.request('swarm.get', { id: runId });
    if (!await this.confirmStop(run)) return undefined;
    const result = await this.client.request('swarm.stop', { run_id: runId });
    await this.refresh();
    return result;
  }
}

module.exports = { SwarmControls, describeReadback, directorFromLauncherDefaults, localSwarmChoices, swarmAccountChoices };
