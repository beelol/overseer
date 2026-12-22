// Actions a chat can ask for, shared by run panels and the dashboard. Every control action requires
// a trusted workspace and only ever targets the given run.
const vscode = require('vscode');

const CONTROL = ['followUp', 'interrupt', 'retryTurn', 'permission', 'nativeAnswer', 'nativeOpenExternal', 'mergeBack', 'signIn', 'openPullRequest', 'cleanup', 'steer', 'queueEdit', 'cancelMerge', 'publishToGitHub', 'setGoal', 'goalAnswer', 'goalClear', 'limitAction', 'setupAction', 'rewind', 'fork'];
const drafts = require('./drafts');
const GroupWords = require('../media/account-groups-text.js');
const Plain = require('../media/plain-words.js');

// A chat message that is not one the chat's own cards send: said by its code's words (plain-words.js FAILURES).
const invalidRequest = message => Object.assign(new Error(message), { code: 'request_invalid' });

const firstLine = (text, max) => { const line = String(text || '').split('\n').find(l => l.trim()) || ''; return line.length > max ? line.slice(0, max - 1) + '…' : line; };

/**
 * G4: the confirmation before a rewind discards work, from the daemon's plan: what stops, which
 * files go back (each one named), what leaves the conversation and how it continues.
 */
function rewindWords(plan) {
  const said = firstLine(plan.prompt, 60);
  const title = said ? `Rewind to before “${said}”?` : 'Rewind the last step?';
  const lines = [];
  if (plan.active) lines.push('The agent is working: it stops first.');
  const files = plan.files || [];
  const how = f => (f.status === 'removed' ? 'removed' : f.status === 'restored' ? 'put back' : 'changed back');
  if (!plan.files_restored) lines.push(plan.files_reason || 'Its files are left as they are.');
  else if (!files.length) lines.push('No file changes: its files are already as they were then.');
  else {
    lines.push(files.length === 1 ? '1 file goes back to how it was before this message:' : `${files.length} files go back to how they were before this message:`);
    for (const f of files.slice(0, 12)) lines.push(`• ${f.path} (${how(f)})`);
    if (files.length > 12) lines.push(`…and ${files.length - 12} more`);
  }
  const dropped = plan.turns_dropped || 1;
  lines.push(dropped === 1 ? 'This message and what the agent did for it leave the conversation.' : `This message, the ${dropped - 1} after it and what the agent did for them leave the conversation.`);
  if (plan.conversation_text) lines.push(plan.conversation_text);
  lines.push('Your message comes back in the reply box to edit.');
  return { title, detail: lines.join('\n'), confirm: 'Rewind' };
}
// A message typed while an agent waits for its connection is kept until the wait is over (Gate L).
const ACTIVE = new Set(['queued', 'starting', 'running', 'waiting_for_connection', 'waiting_for_memory']);

/**
 * Steering a working agent (AC-60): a message into the running turn (steer, Enter), queued for
 * when the turn ends (queue, Ctrl+Enter), or "stop and send" (interrupt, then send once the run
 * has stopped). Every window sees the same queue.
 */
class Steering {
  // Since Gate S (AC-188) the queue lives in the daemon: a queued message survives this window and
  // is delivered by the daemon when the agent's turn ends; stop-then-send is the daemon's redirect.
  // This class only mirrors what the daemon holds, so the chat can show it.
  constructor(client, model) {
    this.client = client; this.model = model; this.pending = new Map(); this.reads = new Map();
    client.on('event', ev => { if (['queued', 'queue_changed', 'turn_started', 'redirect', 'steered'].includes(ev.kind) && ev.run_id) this.refresh(ev.run_id); });
  }
  queued(runId) {
    const stored = this.model.run(runId)?.queue;
    return stored ? this.mirror(stored) : this.pending.get(runId);
  }
  mirror(q) {
    const messages = (q.queued || q.messages || []).map(m => ({ ...m, text: m.text.replace(/^From Overseer: /, ''), how: m.redirect ? 'interrupt' : 'queue' }));
    return messages.length || q.paused ? { ...messages[0], messages, paused: !!q.paused } : undefined;
  }
  async refresh(runId) {
    // State already includes each loaded agent's queue and coalesces event bursts across agents.
    if (this.model.run(runId)?.queue) {
      this.pending.delete(runId);
      return;
    }
    const inFlight = this.reads.get(runId);
    if (inFlight) { inFlight.changed = true; return; }

    // A just-started agent can precede its first state snapshot.
    const read = {};
    this.reads.set(runId, read);
    try {
      do {
        read.changed = false;
        const result = await this.client.request('run.queued', { run_id: runId });
        if (this.model.run(runId)?.queue) return;
        if (read.changed) continue;
        const queue = this.mirror(result);
        if (queue) this.pending.set(runId, queue);
        else this.pending.delete(runId);
        this.model.emitter.fire();
      } while (read.changed);
    } catch {
      // A disconnect is not an empty queue. The next state update is authoritative.
    } finally { this.reads.delete(runId); }
  }
  async set(runId, text, options, how, id) {
    if (how === 'resume' || how === 'clear') {
      await this.client.request(how === 'resume' ? 'run.resume_queue' : 'run.clear_queue', { run_id: runId });
      await this.refresh(runId); this.model.scheduleRefresh(); return;
    }
    if (how === 'cancel') {
      if (!Number.isSafeInteger(id)) return;
      await this.client.request('run.unqueue', { run_id: runId, id });
      await this.refresh(runId); this.model.scheduleRefresh();
      return;
    }
    try {
      const method = how === 'interrupt' ? 'run.redirect' : how === 'steer' ? 'run.steer' : 'run.queue';
      const params = { run_id: runId, text, source: 'owner' };
      if (options && Object.values(options).some(v => v !== undefined)) params.options = options;
      await this.client.request(method, params);
    } finally { await this.refresh(runId); this.model.scheduleRefresh(); }
  }
}

/**
 * The owner's tick or untick of an account or a group for one agent, from its account picker:
 * `{ ok }`, or `{ ok: false, refused }` with why in plain words, for the picker to show.
 */
async function allowAccount(client, runId, { kind, id, allowed }) {
  const params = { run_id: runId, kind: kind === 'group' ? 'group' : 'account', id: String(id || ''), allowed: !!allowed };
  try {
    await client.request('run.accounts.allow', params);
    return { ok: true };
  } catch (error) {
    return { ok: false, refused: GroupWords.allowRefusal(error) };
  }
}

/** Handles one chat message for runId. reply(msg) answers the webview. Returns true if handled. */
async function handleRunMessage({ client, model, steering }, runId, message, reply) {
  if (!message || typeof message !== 'object') return false;
  const sendResult = ok => {
    if (Number.isSafeInteger(message.sendId)) reply({ type: 'sendResult', runId, sendId: message.sendId, ok });
  };
  const nativeStatus = delivery => reply({ type: 'nativeAnswerStatus', run_id: runId, request_key: message.request_key, revision: message.revision, delivery });
  if (!vscode.workspace.isTrusted && CONTROL.includes(message.type)) {
    if (message.type === 'nativeAnswer') nativeStatus('not_sent');
    if (message.type === 'queueEdit') reply({ type: 'queueEditResult', editId: message.editId, ok: false, message: 'Trust this workspace to edit queued messages.' });
    sendResult(false);
    throw new Error('Controlling agents requires a trusted workspace.');
  }
  switch (message.type) {
    case 'appPreview':
      await require('./app-preview').handlePreview(vscode, model, runId, message, reply);
      return true;
    case 'rewind': {
      const turnId = message.turnId ? String(message.turnId) : undefined;
      const plan = await client.request('run.rewind_plan', { run_id: runId, ...(turnId ? { turn_id: turnId } : {}) });
      const words = rewindWords(plan);
      const picked = await vscode.window.showWarningMessage(words.title, { modal: true, detail: words.detail }, words.confirm);
      if (picked !== words.confirm) return true;
      const done = await client.request('run.rewind', { run_id: runId, turn_id: plan.turn_id });
      drafts.put(runId, done.prompt || '');
      await model.refresh?.();
      model.scheduleRefresh?.();
      return true;
    }
    case 'fork': {
      const turnId = message.turnId ? String(message.turnId) : undefined;
      const made = await client.request('run.fork', { run_id: runId, ...(turnId ? { turn_id: turnId } : {}) });
      if (made.prompt) drafts.put(made.run.id, made.prompt);
      await model.refresh?.();
      await vscode.commands.executeCommand('overseer.selectRun', made.run.id);
      return true;
    }
    case 'queueEdit': {
      const { editId, id, original, text } = message;
      try {
        await client.request('run.queue_edit', { run_id: runId, id, original, text });
        reply({ type: 'queueEditResult', editId, ok: true });
        model.scheduleRefresh();
      } catch (error) {
        reply({ type: 'queueEditResult', editId, ok: false, message: Plain.failure(error) });
      }
      return true;
    }
    case 'followUp':
    case 'steer': {
      const text = String(message.text || '');
      try {
        if (message.type === 'steer') {
          await steering.set(runId, text, message.options, String(message.how || 'queue'), message.id);
        } else if (text.trim()) {
          await client.request('run.follow_up', { ...(message.options || {}), run_id: runId, prompt: text.trim() });
          model.scheduleRefresh();
        }
      } catch (error) {
        sendResult(false);
        throw error;
      }
      if (text.trim()) drafts.drop(runId);
      sendResult(true);
      return true;
    }
    case 'extractDocument': {
      const local = vscode.workspace.isTrusted && !vscode.env.remoteName;
      const result = await require('./document-text').extractDocument(message, local);
      reply({ type: 'documentText', ...result });
      return true;
    }
    case 'mentionFiles': {
      const run = model.run(runId);
      const params = message.workspace_id ? { workspace_id: String(message.workspace_id) } : message.repo ? { repo: String(message.repo) } : run ? { workspace_id: run.workspace_id } : undefined;
      if (!params) return true;
      const res = await client.request('repo.files', { ...params, query: String(message.query || ''), limit: 30 }).catch(() => ({ files: [] }));
      reply({ type: 'mentionFiles', files: res.files || [], seq: message.seq, scope: message.scope });
      return true;
    }
    // G3: what each of the harness's commands does, read from the harness in this agent's worktree.
    case 'slashCommands': {
      const run = model.run(runId), ws = run && model.workspace(run.workspace_id);
      const found = run && model.harnessCommands ? await model.harnessCommands({ profileId: run.profile_id || `system-${run.harness}`, harness: run.harness, cwd: ws?.path }).catch(() => undefined) : undefined;
      reply({ type: 'slashCommands', runId, seq: message.seq, commands: found?.commands || [], unavailable: !found || !!found.unavailable });
      return true;
    }
    case 'interrupt': await client.request('run.interrupt', { run_id: runId }); return true;
    // The agent's account picker: the accounts this agent may use. The picker hears a refusal.
    case 'agentAccounts': {
      if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change accounts.');
      const result = await allowAccount(client, runId, message);
      reply({ type: 'accountAllowed', runId, ok: result.ok, refused: result.refused });
      await model.refresh?.();
      model.scheduleRefresh?.();
      return true;
    }
    // A group's or an account's own checkbox in the limit card's select: the same switch as the
    // Accounts side bar's.
    case 'accountEnabled': {
      if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace to change accounts.');
      if (message.kind === 'group') await client.request('account_group.set_enabled', { id: String(message.id || ''), enabled: !!message.enabled });
      else await client.request('account.set_enabled', { id: String(message.id || ''), enabled: !!message.enabled });
      await model.refresh?.(); return true;
    }
    // Retry on a failed turn: the daemon sends the same turn once more (AC: owner's report).
    case 'retryTurn': await client.request('run.retry_turn', { run_id: runId }); model.scheduleRefresh(); return true;
    // B5: the limit card in the agent's own chat. A retry now, a retry when the limit resets (or
    // its cancel), or continuing on another account, through the daemon's shared paths.
    case 'setupAction': {
      // A worktree setup that failed (or did not finish in time): the owner's answer.
      const action = String(message.action || '');
      if (!['continue', 'retry', 'stop'].includes(action)) throw invalidRequest('Unknown setup action.');
      await client.request('run.setup.resolve', { run_id: runId, action });
      model.scheduleRefresh();
      return true;
    }
    case 'limitAction': {
      const action = String(message.action || '');
      if (!['retry_now', 'retry_at', 'cancel_retry', 'continue'].includes(action)) throw invalidRequest('Unknown limit action.');
      const params = { run_id: runId, action, by: 'owner' };
      if (action === 'retry_at') params.at_ms = Number(message.at_ms);
      if (action === 'continue') { params.profile = String(message.profile || ''); if (message.harness) params.harness = String(message.harness); }
      const result = await client.request('run.limit_action', params);
      model.scheduleRefresh();
      // A switch keeps the task's thread (the same run); only a move to a successor opens it.
      const moved = result?.successor;
      if (moved && moved !== runId) await vscode.commands.executeCommand('overseer.selectRun', moved);
      return true;
    }
    // The agent's own permission mode from its chat, at once (Auto
    // chosen mid conversation kept asking). Without a mode, what the daemon has.
    case 'runMode': {
      const mode = message.mode === undefined ? undefined : String(message.mode || '');
      if (mode && !vscode.workspace.isTrusted) throw new Error('Controlling agents requires a trusted workspace.');
      const run = model.run(runId);
      if (!run || !['claude', 'codex', 'codex-app'].includes(run.harness)) return true;
      const result = await client.request('run.mode', mode ? { run_id: runId, mode } : { run_id: runId }).catch(error => ({ error }));
      // Said under the reply box, where the owner chose the mode.
      if (result?.error && mode) reply({ type: 'notice', message: Plain.failure(result.error, 'The permission mode was not changed. Try again.') });
      reply({ type: 'runMode', runId, mode: result?.mode || '' });
      if (mode) model.scheduleRefresh();
      return true;
    }
    // G9: "Other model…" in the agent chat's model list, as in the composer.
    case 'chatModel': {
      const chosen = await vscode.window.showInputBox({ title: 'Model', prompt: 'Any model name this harness accepts. Leave empty for the default.', value: String(message.current || '') });
      if (chosen !== undefined) reply({ type: 'chatModel', runId, model: chosen.trim() });
      return true;
    }
    case 'setGoal': {
      const current = model.run(runId)?.goal;
      const condition = await vscode.window.showInputBox({ title: current ? 'Replace goal' : 'Set goal', prompt: 'The condition this agent keeps working toward.', value: current?.condition || '', validateInput: v => v.trim() ? undefined : 'Type the goal condition.' });
      if (condition === undefined) return true;
      const run = model.run(runId);
      const choices = [{ label: 'Overseer reads the work', description: 'Overseer checks the result after each turn.', kind: 'read' }, { label: 'I decide when it holds', description: 'The agent waits for your Holds or Not yet answer.', kind: 'owner' }];
      if (['codex', 'codex-app'].includes(run?.harness)) choices.push({ label: 'Run a check command', description: 'The harness runs an exact command after each turn.', kind: 'command' });
      const picked = await vscode.window.showQuickPick(choices, { title: 'How should Overseer check this goal?', placeHolder: 'Choose a check' });
      if (!picked) return true;
      let check = { kind: picked.kind };
      if (picked.kind === 'command') {
        const command = await vscode.window.showInputBox({ title: 'Goal check command', prompt: 'An exact command the agent may run with its normal permissions.' });
        if (!command?.trim()) return true;
        check = { kind: 'command', command: command.trim(), execution: 'harness' };
      }
      await client.request('goal.set', { run_id: runId, ...(current ? { revision: current.revision } : {}), condition: condition.trim(), check });
      await model.refresh();
      return true;
    }
    case 'goalClear': {
      const goal = model.run(runId)?.goal;
      if (goal) { await client.request('goal.clear', { run_id: runId, revision: goal.revision }); await model.refresh(); }
      return true;
    }
    case 'goalAnswer': {
      const goal = model.run(runId)?.goal;
      if (!goal?.owner_check?.turn_id) throw new Error('This goal is no longer waiting for your answer.');
      let reason = 'The owner confirmed that the goal holds.';
      if (message.answer === 'not_yet') {
        const note = await vscode.window.showInputBox({ title: 'Not yet', prompt: 'Tell the agent what remains.' });
        if (note === undefined) return true;
        reason = note.trim() || 'The owner says the goal does not hold yet.';
      }
      await client.request('goal.answer', { run_id: runId, revision: goal.revision, turn_id: goal.owner_check.turn_id, answer: message.answer === 'holds' ? 'holds' : 'not_yet', reason });
      await model.refresh();
      return true;
    }
    case 'continuity': return require('./continuity').handleMessage(steering?.continuity, runId, message);
    case 'nativeAnswer': {
      let sent = false;
      try {
      const invalid = () => { throw invalidRequest('Invalid native choice or authority fields.'); };
      if (Object.keys(message).some(k => !['type', 'request_key', 'revision', 'answer', 'runId', 'scope'].includes(k)) ||
          message.runId !== undefined && message.runId !== runId || message.scope !== undefined && !['chat', 'grid', 'tile'].includes(message.scope) ||
          typeof message.request_key !== 'string' || !Number.isSafeInteger(message.revision) || message.revision < 1) invalid();
      const run = model.run(runId);
      const request = run?.pending_requests?.find(p => p.key === message.request_key && p.run_id === runId);
      if (!request || request.revision !== message.revision || request.lifecycle !== 'pending') throw new Error('This request changed or was already answered. Refresh its card.');
      if (client.connected === false) throw new Error('The connection changed. Refresh the request before answering.');
      const answer = message.answer;
      if (!answer || typeof answer !== 'object' || Array.isArray(answer) || answer.kind !== 'choice' ||
          Object.keys(answer).some(k => !['kind', 'choice_key', 'fields'].includes(k))) invalid();
      const choice = request.choices?.find(c => c.key === answer.choice_key);
      if (!choice) invalid();
      if (choice.effect === 'submit') {
        if (!answer.fields || typeof answer.fields !== 'object' || Array.isArray(answer.fields)) invalid();
      } else if ('fields' in answer) invalid();
      if (Buffer.byteLength(JSON.stringify(answer), 'utf8') > 64 * 1024) invalid();
      // Panel/display ownership is authoritative here; process_run_id and native ids stay daemon-owned.
      sent = true;
      const result = await client.request('run.request.answer', { run_id: runId, request_key: request.key, revision: request.revision, answer });
      nativeStatus(['written', 'not_written', 'uncertain'].includes(result?.delivery) ? result.delivery : 'uncertain');
      model.scheduleRefresh();
      return { handled: true, delivery: result?.delivery || 'uncertain' };
      } catch (error) {
        nativeStatus(sent ? 'uncertain' : 'not_sent');
        if (sent) throw Object.assign(new Error('It is uncertain whether the answer reached the agent. Refresh the request before answering again.'), { delivery: 'uncertain' });
        throw error;
      }
    }
    case 'nativeOpenExternal': {
      const invalid = () => { throw invalidRequest('Invalid native external-step authority fields.'); };
      if (Object.keys(message).some(k => !['type', 'request_key', 'revision', 'runId', 'scope'].includes(k)) ||
          message.runId !== undefined && message.runId !== runId || message.scope !== undefined && !['chat', 'grid', 'tile'].includes(message.scope) ||
          typeof message.request_key !== 'string' || !Number.isSafeInteger(message.revision) || message.revision < 1) invalid();
      const request = model.run(runId)?.pending_requests?.find(p => p.key === message.request_key && p.run_id === runId);
      if (!request || request.revision !== message.revision || request.lifecycle !== 'pending' || request.family !== 'url' || request.external_step?.kind !== 'url')
        throw new Error('This request changed or was already answered. Refresh its card.');
      if (client.connected === false) throw new Error('Overseer is reconnecting. Open the link again in a moment.');
      const result = await client.request('run.request.external', { run_id: runId, request_key: request.key, revision: request.revision });
      if (result?.request_key !== request.key || result?.revision !== request.revision || typeof result?.url !== 'string') invalid();
      let url;
      try { url = new URL(result.url); } catch { invalid(); }
      if (!['http:', 'https:'].includes(url.protocol)) invalid();
      await vscode.env.openExternal(vscode.Uri.parse(result.url));
      return true;
    }
    case 'nativeRefresh': {
      if (Object.keys(message).some(k => !['type', 'request_key', 'revision', 'runId', 'scope'].includes(k)) ||
          message.runId !== undefined && message.runId !== runId || message.scope !== undefined && !['chat', 'grid', 'tile'].includes(message.scope) ||
          typeof message.request_key !== 'string' || !Number.isSafeInteger(message.revision) || message.revision < 1 || !model.run(runId))
        throw invalidRequest('Invalid native refresh authority fields.');
      try {
        if (client.connected === false) throw new Error('Reconnect before refreshing the native request.');
        const result = await client.request('run.requests', { run_id: runId });
        const request = result.requests?.find(p => p.key === message.request_key && p.run_id === runId) || null;
        reply({ type: 'nativeRequestRefresh', run_id: runId, request_key: message.request_key, revision: message.revision, request });
        model.scheduleRefresh();
      } catch {
        reply({ type: 'nativeRefreshFailed', run_id: runId, request_key: message.request_key, revision: message.revision });
        throw new Error('The request could not be refreshed. Try again in a moment.');
      }
      return true;
    }
    case 'permission':
      try {
        if (model.run(runId)?.attention?.typed_native) throw Object.assign(new Error('a typed native request takes its own card\'s answer'), { plain: 'Answer this request on its own card.' });
        // Allow once, Allow for this session (the harness's rule) or Deny with a note (AC-241).
        await client.request('run.permission', { run_id: runId, request_id: String(message.request_id), allow: !!message.allow || !!message.always,
          ...(message.always ? { always: true } : {}), ...(!message.allow && message.message ? { message: String(message.message).slice(0, 4000) } : {}) });
      } catch (error) {
        sendResult(false);
        throw error;
      }
      sendResult(true);
      model.scheduleRefresh();
      return true;
    case 'raw': reply({ type: 'raw', raw: await client.request('run.raw_output', { run_id: runId, max_bytes: 512 * 1024 }) }); return true;
    case 'signIn': {
      const run = model.rootRun(model.run(runId) || {}) || model.run(runId);
      // An account the card names (no account can take the agent), else the agent's own.
      const named = typeof message.profileId === 'string' && message.profileId ? model.profile(message.profileId) : undefined;
      const profile = named || (run?.profile_id && model.profile(run.profile_id));
      if (!profile) throw new Error('This agent has no account to sign in.');
      await vscode.commands.executeCommand('overseer.signIn', { profile });
      return true;
    }
    case 'openPullRequest': await vscode.commands.executeCommand('overseer.openPullRequest', runId); return true;
    case 'mergeBack': await vscode.commands.executeCommand('overseer.mergeBack', runId); return true;
    case 'cancelMerge': await vscode.commands.executeCommand('overseer.cancelMerge', runId); return true;
    case 'publishToGitHub': await vscode.commands.executeCommand('overseer.publishToGitHub', runId); return true;
    // The chat's … menu opened: check the remote and what can merge now (the owner may have added a remote).
    case 'refreshLanding': await model.landing?.refresh(runId, { maxAge: 0 }); return true;
    case 'openReview': await vscode.commands.executeCommand('overseer.openReview', runId); return true;
    case 'openMods': await vscode.commands.executeCommand('overseer.mods'); return true;
    case 'openAppliedMods': await vscode.commands.executeCommand('overseer.appliedMods', runId); return true;
    case 'openEdit': await vscode.commands.executeCommand('overseer.openEdit', String(message.runId || runId), String(message.path || '')); return true;
    case 'cleanup': await vscode.commands.executeCommand('overseer.cleanupWorkspace', runId); return true;
    case 'openPanel': await vscode.commands.executeCommand('overseer.showOutput', runId); return true;
    case 'archive': await client.request('task.archive', { task_id: String(message.taskId), archived: message.archived !== false }); await model.refresh(); return true;
    case 'removeAgent': await removeAgent(model, runId); return true;
    case 'copy': await vscode.env.clipboard.writeText(String(message.text || '')); return true;
    case 'genuiEdit': await vscode.commands.executeCommand('overseer.genuiEditor', String(message.json || '')); return true;
    case 'openExternal': {
      const url = String(message.url || '');
      if (/^https?:\/\//i.test(url)) await vscode.env.openExternal(vscode.Uri.parse(url));
      return true;
    }
    default: return false;
  }
}

/** Changes since the task started (files, +/−), throttled per workspace. */
function changesFetcher(client) {
  const last = new Map();
  return async (workspaceId, { force } = {}) => {
    const now = Date.now(), prev = last.get(workspaceId);
    if (!force && prev && now - prev.at < 1500) return prev.value;
    try { const value = await client.request('workspace.changes', { workspace_id: workspaceId }); last.set(workspaceId, { at: now, value }); return value; }
    catch { return prev?.value; }
  };
}

/** Remove agent (its folder was deleted): the agents list's own Archive, never Restore for one already archived. */
async function removeAgent(model, runId) {
  const run = model.run(runId);
  const task = run && model.task((model.rootRun?.(run) || run).task_id);
  if (task && !task.archived_ms) await vscode.commands.executeCommand('overseer.archiveAgent', runId);
}

module.exports = { handleRunMessage, allowAccount, changesFetcher, Steering, rewindWords, removeAgent };
