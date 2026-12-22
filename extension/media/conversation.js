// Conversation renderer for Overseer chats (AC-43, AC-55): normalized daemon events become a
// calm chat. Your prompts are bubbles; agent replies are Markdown; tool calls are one-line rows
// ("Read README.md ✓", "Ran npm test ✓") and consecutive ones fold into a single line; file edits
// open the review at the hunk; permission requests are readable cards with Allow / Deny; native
// children nest under the tool call that started them; each turn ends with a quiet footer.
// Used by the Overseer dashboard, run panels and grid tiles. No innerHTML except sanitized Markdown.
(function () {
  const ui = window.OverseerUI;
  const el = ui.el;
  // The words and tables, with no DOM (conversation-text.js, loaded before this file).
  const { LIMIT, ERROR_TITLES, SPAWN_TOOLS, QUIET, FROM_PHONE, CARD_ICON, parseInput, lines, host, resetClock } = window.OverseerConversationText;
  /** "Continue on Work"; this computer's own sign-in reads by its account, as the daemon names it, and another harness says which ("Continue on sam…@work.example (Codex)"). */
  function continueLabel(o, runHarness) {
    const name = String(o.label || '').replace(/^Continue on /, '') || 'another account';
    const shown = / \(existing login\)$/.test(name) ? "this computer's sign-in" : name;
    const family = h => (h === 'codex-app' ? 'codex' : h === 'opencode-serve' ? 'opencode' : h);
    const other = o.harness && runHarness && family(o.harness) !== family(runHarness) ? ` (${ui.HARNESS[o.harness] || ui.HARNESS[family(o.harness)] || 'another harness'})` : '';
    return `Continue on ${shown}${other}`;
  }
  /** A limit card recorded before the select (its per-account offers): the same choices. */
  function choicesFromOffers(offers, runHarness) {
    const provider = h => (/^codex/.test(h || '') ? 'openai' : /^claude/.test(h || '') ? 'anthropic' : 'local');
    const list = (offers || []).filter(o => o.action === 'continue' && o.profile);
    const accounts = list.map(o => ({ id: o.profile, name: continueLabel(o, runHarness).replace(/^Continue on /, ''), provider: provider(o.harness), harness: o.harness, group_id: 'personal',
      enabled: true, installed: true, signed_in: !o.unusable, why: o.unusable || '' }));
    const first = list.find(o => !o.unusable);
    if (first) accounts.find(a => a.id === first.profile).next = true;
    return { grouped: false, groups: [{ id: 'personal', name: 'Personal', enabled: true }], accounts,
      next: first ? { profile: first.profile, harness: first.harness, account: continueLabel(first, runHarness).replace(/^Continue on /, '') } : null };
  }
  // What Overseer and the daemon do to an agent, as one quiet line each in its chat (AC-199).
  function oversightLine(kind, p, source) {
    const who = p && p.title ? p.title : 'an agent';
    switch (kind) {
      case 'hold': return ['debug-pause', `Held by Overseer${p && p.reason ? ': ' + p.reason : ''}`];
      case 'release': return ['debug-continue', `Released${p && p.why ? ': ' + p.why : ''}`];
      case 'guardrail': return ['shield', `Guardrail${p && p.words ? ': ' + ui.firstLine(p.words, 120) : ''}${p && p.enforcement ? ' (' + p.enforcement + ')' : ''}`];
      case 'guardrail_crossed': return ['warning', `Wrote across a guardrail: ${((p && p.paths) || []).join(', ')}`];
      case 'redirect': return source === 'overseer' ? ['arrow-swap', 'Redirected by Overseer'] : undefined;
      case 'check_in': return ['checklist', `Check-in: ${p && p.result ? p.result.replace('_', ' ') : ''}${p && p.reason ? ' — ' + p.reason : ''}${p && p.left_out ? ' · left out: ' + p.left_out : ''}`];
      case 'report': return ['note', `Reported to Overseer: ${ui.firstLine((p && p.doing) || '', 120)}`];
      case 'ask': return ['question', `Asked Overseer: ${ui.firstLine((p && p.question) || '', 120)}`];
      case 'claim': return ['symbol-folder', `Claimed ${((p && p.paths) || []).join(', ')}`];
      case 'share': return ['export', `Overseer shared ${(p && p.source) || 'a piece'}`];
      case 'share_withdrawn': return ['discard', 'A share was withdrawn'];
      case 'finding': return ['eye', `${(p && p.watcher_title) || 'A watcher'}: ${(p && p.result) || ''}${p && p.text ? ' — ' + ui.firstLine(p.text, 140) : ''}`];
      case 'watch_started': return ['eye', `Watched${p && p.mode === 'check' ? ' and checked' : ''}: ${ui.firstLine((p && p.brief) || '', 120)}`];
      case 'watch_ended': return ['eye-closed', `The watch ended: ${(p && p.reason) || ''}`];
      case 'handoff': return ['arrow-right', 'Handed off'];
      // AC-243: what a merge did, once, in words; its steps ("ready") are not news.
      case 'merge_back':
        if (p && p.state === 'merged') return ['git-merge', `Merged into ${p.target || 'main'}${p.commit ? ` (${String(p.commit).slice(0, 7)})` : ''}`];
        if (p && p.state === 'conflicts') return ['warning', `Merge stopped: conflicts in ${((p && p.files) || []).join(', ')}`];
        if (p && p.state === 'cancelled') return ['discard', 'Merge cancelled: the worktree is as it was before it'];
        return undefined;
      case 'pull_request': return ['git-pull-request', `Pull request${p && p.number ? ' #' + p.number : ''} opened`];
      case 'guardrail_removed': return ['shield', 'A guardrail was removed'];
      case 'answer': return ['comment', `Overseer answered: ${ui.firstLine((p && p.answer) || '', 140)}`];
      case 'cadence': return p && p.cadence ? ['clock', `Check-ins: ${p.cadence}`] : undefined;
      case 'role_moved': return ['arrow-right', `Took over ${p && p.role ? 'the ' + String(p.role).replace(/_/g, ' ') + ' role' : 'the role'} from the agent before it`];
      case 'swarm_advisory': return p && p.text ? ['comment', `Swarm note from Overseer: ${ui.firstLine(p.text, 140)}`] : undefined;
      case 'claim_refused': {
        const what = (p && p.resource) || 'a file';
        return ['warning', p && p.holder && p.holder.kind === 'agent' && p.claimant && p.claimant.kind !== 'agent' ? `Kept ${what}: a Swarm job asked for it while this agent holds it` : `Could not take ${what}: another agent holds it`];
      }
      case 'daemon_error': return ['error', 'Overseer hit an error while following this agent; its raw output keeps everything'];
      default: return undefined;
    }
  }

  /** Icon, verb and target for a tool call, from its name and input. */
  function describe(name, input, summary) {
    const i = parseInput(input !== undefined && input !== null ? input : summary);
    const file = i.file_path || i.notebook_path || i.path;
    const n = String(name || 'tool');
    // OpenCode's permission title already names the target. The first string in
    // the structured request can be the call id. Keep it in Request only.
    if (typeof i.permission === 'string' && Array.isArray(i.patterns) && n.includes(': ')) {
      return { icon: 'shield', verb: n, target: '', full: n };
    }
    switch (n) {
      case 'Read': return { icon: 'file', verb: 'Read', target: ui.basename(file), full: file };
      case 'Write': return { icon: 'new-file', verb: 'Created', pending: 'Create', target: ui.basename(file), full: file, added: lines(i.content) };
      case 'Edit': case 'MultiEdit': case 'NotebookEdit': {
        const edits = Array.isArray(i.edits) ? i.edits : [i];
        return { icon: 'edit', verb: 'Edited', pending: 'Edit', target: ui.basename(file), full: file, added: edits.reduce((a, e) => a + lines(e.new_string || e.new_source), 0), removed: edits.reduce((a, e) => a + lines(e.old_string), 0) };
      }
      case 'Grep': return { icon: 'search', verb: 'Searched', target: i.pattern ? `“${i.pattern}”` : '', full: i.pattern };
      case 'Glob': return { icon: 'search', verb: 'Found files', target: i.pattern || '', full: i.pattern };
      case 'LS': return { icon: 'folder', verb: 'Listed', target: ui.basename(i.path), full: i.path };
      case 'Bash': case 'shell': case 'command': case 'commandExecution': {
        const cmd = i.command || String(summary || '').replace(/\s*\[[^\]]*\]\s*$/, '');
        return { icon: 'terminal', verb: 'Ran', pending: 'Run', target: ui.firstLine(cmd, 80), full: i.description ? `${i.description}\n${cmd}` : cmd, code: true };
      }
      case 'apply_patch': case 'fileChange': return { icon: 'edit', verb: 'Edited', target: String(summary || '').replace(/\s*\[[^\]]*\]\s*$/, '').split(', ').map(ui.basename).join(', '), full: summary };
      case 'WebFetch': return { icon: 'globe', verb: 'Fetched', target: host(i.url), full: i.url };
      case 'WebSearch': case 'web_search': case 'webSearch': return { icon: 'globe', verb: 'Searched the web', target: i.query ? `“${i.query}”` : '', full: i.query };
      case 'TodoWrite': case 'todowrite': return { icon: 'checklist', verb: 'Updated the plan', target: Array.isArray(i.todos) ? `${i.todos.length} items` : '' };
      // Plan mode: the plan itself shows on its card, to approve; the row names it by its title.
      case 'ExitPlanMode': return { icon: 'checklist', verb: 'Proposed a plan', pending: 'Approve the plan', target: ui.firstLine(String(i.plan || '').replace(/^#+\s*/, ''), 80), full: i.plan };
      case 'Agent': case 'Task': case 'task': return { icon: 'hubot', verb: 'Delegated', target: i.description || ui.firstLine(i.prompt, 80), full: i.prompt };
      // Antigravity's own tools, by their typed input (agy acp 1.5.21: fixtures/transcripts/antigravity-acp).
      case 'read_file': return { icon: 'file', verb: 'Read', target: ui.basename(i.Path), full: i.Path };
      case 'write_file':
        // A plan agy writes for the owner to review (plan mode) is the plan, as Claude Code's is.
        if (i.ArtifactMetadata && i.ArtifactMetadata.UserFacing) return { icon: 'checklist', verb: 'Proposed a plan', target: ui.firstLine(String(i.Content || '').replace(/^#+\s*/, ''), 80), full: i.Content };
        return { icon: 'new-file', verb: 'Created', pending: 'Create', target: ui.basename(i.Path), full: i.Path, added: lines(i.Content) };
      case 'edit_file': return { icon: 'edit', verb: 'Edited', pending: 'Edit', target: ui.basename(i.Path), full: i.Path, added: lines(i.Replacement), removed: lines(i.Target) };
      case 'run_command': return { icon: 'terminal', verb: 'Ran', pending: 'Run', target: ui.firstLine(i.CommandLine, 80), full: i.toolSummary ? `${i.toolSummary}\n${i.CommandLine}` : i.CommandLine, code: true };
      case 'invoke_subagent': return { icon: 'hubot', verb: 'Delegated', target: i.Role || ui.firstLine(i.Prompt, 80), full: i.Prompt };
      case 'update_steps': return { icon: 'checklist', verb: 'Updated the plan', target: Array.isArray(i.steps) ? `${i.steps.length} items` : '' };
      default:
        if (/^collab:spawn_agent|^spawn_agent/.test(n)) return { icon: 'hubot', verb: 'Delegated', target: ui.firstLine(summary, 80), full: summary };
        if (/^collab:/.test(n)) return { icon: 'watch', verb: n.replace('collab:', '').replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()), target: '' };
        // A tool's internal name (mcp__server__tool) in words (AC-245).
        if (/mcp/i.test(n)) return { icon: 'plug', verb: 'Used', target: window.OverseerPlain ? window.OverseerPlain.tool(n) : n, full: summary };
        return { icon: 'tools', verb: n, target: ui.firstLine(Object.values(i).find(v => typeof v === 'string') || '', 60), full: summary };
    }
  }

  class Conversation {
    /** opts: { post(msg), compact?: bool (grid tiles: fewer details) } */
    constructor(root, opts) {
      this.root = root; this.opts = opts || {};
      this.seen = new Set(); this.turns = []; this.tools = new Map(); this.perms = new Map(); this.children = new Map(); this.conflictCards = new Map();
      this.childInfo = new Map(); this.childUsage = new Map(); this.rootId = undefined; this.attention = undefined; this.active = false;
      this.banner = el('div', 'conv-banner'); this.banner.hidden = true; this.banner.setAttribute('role', 'status');
      this.list = el('div', 'conv-turns');
      this.working = el('div', 'working'); this.working.hidden = true; this.working.setAttribute('aria-live', 'polite');
      this.working.append(el('span', 'working-dot'), el('span', 'working-label', 'Working…'));
      // Plan view: the agent's own plan as a live checklist. A host may move it (the chat puts it
      // just above the composer, where the owner looks).
      this.planEl = el('section', 'plan-panel'); this.planEl.hidden = true; this.planEl.setAttribute('aria-label', "The agent's plan");
      root.replaceChildren(this.banner, this.planEl, this.list, this.working);
    }

    /** A fold the owner may open or close; once they do, their choice wins over the code's. */
    planFoldOf(key, cls) {
      this.planFolds = this.planFolds || {};
      if (!this.planFolds[key]) {
        const fold = el('details', cls);
        // Only the owner's own click on its summary counts (a toggle also fires when code opens it).
        fold.addEventListener('click', e => { if (e.target.closest('summary')?.parentElement === fold) fold.dataset.owner = '1'; });
        this.planFolds[key] = fold;
      }
      return this.planFolds[key];
    }

    /** The agent's plan (a `plan` event: the whole plan each time, from the harness's typed plan
     *  channel), drawn in place: its checklist, and the plan it proposed in plan mode as Markdown. */
    renderPlan(p) {
      const items = Array.isArray(p.items) ? p.items : [];
      const proposal = typeof p.proposal === 'string' && p.proposal.trim() ? p.proposal : '';
      this.plan = p;
      if (!items.length && !proposal) { this.planEl.hidden = true; return; }
      const done = Number(p.done) || 0, total = Number(p.total) || 0;
      const finished = items.length > 0 && total > 0 && done >= total;
      const fold = this.planFoldOf('plan', 'plan-fold');
      // Open while steps are left; folded to one line when they are all done, or when there is only
      // a proposal (its approval card shows it while it waits).
      if (!fold.dataset.owner) fold.open = items.length > 0 && !finished;
      // Each update replaces the list. Keep keyboard focus on the same disclosure,
      // without moving the reader or taking focus from the reply box.
      const active = this.planEl.ownerDocument.activeElement;
      const focused = active && this.planEl.contains(active) && active.matches('.plan-head, .plan-proposal-head');
      const onProposal = focused && active.classList.contains('plan-proposal-head');
      const head = el('summary', 'plan-head');
      if (items.length) {
        const bar = el('span', 'plan-bar'); const fill = el('span', 'plan-fill'); fill.style.width = `${total ? Math.round(done * 100 / total) : 0}%`; bar.append(fill);
        bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Steps done'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(total)); bar.setAttribute('aria-valuenow', String(done));
        head.append(ui.icon(finished ? 'pass-filled' : 'checklist', 'sm plan-icon'), el('span', 'plan-title', finished ? 'Plan done' : 'Plan'), el('span', 'plan-count', `${done} of ${total}`), bar);
        if (p.current && !finished) head.append(el('span', 'plan-now', p.current));
      } else {
        head.append(ui.icon('checklist', 'sm plan-icon'), el('span', 'plan-title', 'Proposed plan'), el('span', 'plan-now', ui.firstLine(proposal.replace(/^#+\s*/, ''), 120)));
      }
      const parts = [head];
      if (items.length) {
        const list = el('ol', 'plan-items');
        for (const it of items) {
          const st = ['completed', 'in_progress', 'cancelled'].includes(it.status) ? it.status : 'pending';
          const li = el('li', `plan-item ${st}`);
          const mark = st === 'completed' ? ui.icon('pass-filled', 'sm plan-mark') : st === 'cancelled' ? ui.icon('circle-slash', 'sm plan-mark') : el('span', 'plan-mark plan-dot');
          li.append(mark, el('span', 'plan-text', st === 'in_progress' && it.active ? it.active : it.text));
          li.setAttribute('aria-label', `${it.text}: ${st === 'in_progress' ? 'in progress' : st}`);
          list.append(li);
        }
        parts.push(list);
      }
      if (p.explanation) parts.push(el('div', 'plan-explanation', p.explanation));
      if (proposal) {
        const md = el('div', 'text md plan-proposal-text');
        if (window.OverseerMarkdown) window.OverseerMarkdown.render(md, proposal, this.opts); else md.textContent = proposal;
        if (items.length) {
          // Under the checklist, the plan it proposed stays one line until the owner opens it.
          const more = this.planFoldOf('proposal', 'plan-proposal');
          const summary = el('summary', 'plan-proposal-head'); summary.append(ui.icon('chevron-right', 'sm plan-chevron'), el('span', null, 'The plan it proposed'));
          more.replaceChildren(summary, md);
          parts.push(more);
        } else parts.push(md);
      }
      fold.replaceChildren(...parts);
      this.planEl.replaceChildren(fold);
      this.planEl.hidden = false;
      if (focused) ((onProposal && fold.open && fold.querySelector('.plan-proposal-head')) || head).focus({ preventScroll: true });
      this.planEl.dataset.done = String(done); this.planEl.dataset.total = String(total); this.planEl.dataset.proposal = proposal ? '1' : '';
    }

    setRun(msg) {
      if (this.rootId && this.rootId !== msg.run.id) { this.nativeRequests?.dispose(); this.nativeRequests = undefined; }
      this.rootId = msg.run.id;
      // Who started the task, for its Notices (notice-model.js startedBy).
      this.startedBy = msg.startedBy || (window.OverseerNoticeModel ? window.OverseerNoticeModel.startedBy({ task: { prompt: msg.prompt } }) : 'user');
      if (!this.nativeRequests && window.OverseerNativeRequests) {
        // Below the conversation, by the composer: where the agent stopped to ask, not above
        // its whole history where the owner never scrolls (the question went unseen).
        const host = el('div', 'native-requests'); this.working.after(host);
        this.nativeRequests = new window.OverseerNativeRequests(host, m => this.opts.post(m), this.rootId);
      }
      // The agent's worktree, so a request's path reads from the repository's root.
      if (this.nativeRequests) this.nativeRequests.root = msg.workspace?.path || '';
      this.nativeRequests?.snapshot(msg.run.pending_requests, msg.trusted !== false);
      this.status = msg.run.status; this.harness = msg.run.harness;
      // The accounts this agent's task may name (run-feed.js accountMenuFor), for a route pick's words.
      this.accounts = (msg.accountMenu && msg.accountMenu.accounts) || []; this.groupsShown = !!(msg.accountMenu && msg.accountMenu.group);
      this.active = ['queued', 'starting', 'running'].includes(msg.run.status);
      this.attention = msg.run.attention && msg.run.attention.kind === 'permission' ? msg.run.attention.request_id : undefined;
      for (const c of msg.children || []) this.childInfo.set(c.id, c);
      if (window.OverseerContinuity) window.OverseerContinuity.run(this, msg);
      for (const [id, card] of this.perms) this.renderPermission(id, card);
      for (const [id, block] of this.children) this.renderChildHeader(id, block);
      this.updateWorking();
    }

    nativeStatus(message) { this.nativeRequests?.status(message); }

    /** Takes away the failed turn's Retry (a new turn started, or it was sent again). */
    dropRetry() { for (const b of this.root.querySelectorAll('.turn-retry')) b.remove(); }

    dispose() { this.nativeRequests?.dispose(); }

    /**
     * An error card (B5): one per failure in a turn. A limit says when it resets, and offers, in
     * place, a retry when it resets (or now, when the reset is not known), each other signed-in
     * account to continue on, and the harness's exact words. Its buttons go once the agent moves
     * on (a new turn, or a continuation elsewhere).
     */
    renderError(card) {
      if (this.readOnly) card.closed = true;
      const e = card.el;
      const words = window.AccountGroupsText;
      const style = document.body && document.body.dataset.accountsTree === 'full' ? 'full' : 'short';
      const choices = card.limit && card.offers && !card.closed && words ? words.limitChoices(card.choices || choicesFromOffers(card.offers, this.harness), style) : undefined;
      // Overseer has no account to send it on to: one card, with when the limit resets and its
      // choices, the wait for the reset first, never a second "waiting" card beside it.
      if (choices && !choices.next && card.choices) return this.renderNoneFree(card, choices);
      // A limit reads as the account's limit, however the harness classed it (its words say "usage limit").
      const title = card.limit ? ERROR_TITLES.quota : [...card.classes].map(c => ERROR_TITLES[c]).find(Boolean) || 'Error';
      e.className = 'error-block' + (card.limit ? ' limit-card' : '');
      e.setAttribute('role', 'alert'); e.title = title;
      e.setAttribute('data-class', card.limit ? (card.classes.has('quota') ? 'quota' : 'rate_limit') : [...card.classes][0] || 'error');
      const head = el('div', 'error-head'); head.append(ui.icon(card.limit ? 'watch' : 'error', 'sm'), el('strong', null, title));
      // The harness's words in plain words (AC-245): no raw [rate_limit], HTTP code or OS error.
      const parts = [head, el('div', 'text', card.plain)];
      if (card.limit && (card.resetsAt || card.resetsText)) {
        const when = card.resetsAt ? `Resets at ${resetClock(card.resetsAt)}` + (card.resetsAt > Date.now() ? ` (in ${ui.duration(card.resetsAt - Date.now()).replace(/ \d+s$/, '')})` : '') : `Resets ${card.resetsText}`;
        const r = el('div', 'limit-reset', when); r.dataset.resetsAt = card.resetsAt || ''; parts.push(r);
      }
      const row = el('div', 'limit-actions');
      const button = (label, cls, onClick, aria) => { const b = el('button', 'btn sm ' + cls, label); b.type = 'button'; if (aria) b.setAttribute('aria-label', aria); b.disabled = !!card.pending; b.addEventListener('click', onClick); row.append(b); return b; };
      const act = (action, extra = {}) => { card.pending = true; this.renderError(card); this.opts.post({ type: 'limitAction', runId: card.run, action, ...extra }); setTimeout(() => { if (card.pending) { card.pending = false; this.renderError(card); } }, 5000); };
      if (card.limit && card.offers && !card.closed) {
        if (card.scheduled) {
          row.append(el('span', 'limit-scheduled', `Retries at ${resetClock(card.scheduled)}`));
          button('Cancel retry', 'limit-cancel', () => act('cancel_retry'), 'Cancel the retry when the limit resets');
        } else if (card.resetsAt && card.resetsAt > Date.now()) button('Retry when it resets', 'primary limit-retry', () => act('retry_at', { at_ms: card.resetsAt }), `Retry at ${resetClock(card.resetsAt)}, when the limit resets`);
        else button('Retry now', 'primary limit-retry', () => act('retry_now'), 'Retry now on the same account');
        // One button: "Continue on <next>", the account Continuity's own path picks; its chevron
        // opens every account as a select drawn like the Accounts tree, those that can't be used
        // dimmed with why. None on: the line says so.
        if (choices && choices.next) {
          const split = el('span', 'split-btn limit-continue-split'); split.setAttribute('role', 'group'); split.setAttribute('aria-label', choices.label);
          const main = button(choices.label, 'limit-continue', () => act('continue', { profile: choices.next.profile, harness: choices.next.harness }));
          // The one accounts tree (account-tree.js), as the Accounts side bar draws it.
          const more = button('', 'limit-continue-more', () => window.OverseerAccountTree.popup(more, [{ rows: choices.rows, label: 'Accounts to continue on',
            idFor: r => (r.kind === 'account' ? `limit-pick-${r.data.account}` : undefined),
            onPick: r => act('continue', { profile: r.data.account, harness: r.data.harness }),
            onCheck: (r, enabled) => this.opts.post(r.kind === 'group' ? { type: 'accountEnabled', runId: card.run, kind: 'group', id: r.data.group, enabled } : { type: 'accountEnabled', runId: card.run, kind: 'account', id: r.data.account, enabled }) }],
            { label: 'Accounts to continue on', returnFocus: more, avoid: e }), 'Continue on another account');
          more.append(ui.icon('chevron-down', 'xs')); more.setAttribute('aria-haspopup', 'tree'); more.setAttribute('aria-expanded', 'false');
          split.append(main, more); row.append(split);
        } else if (choices) row.append(el('span', 'limit-none', choices.why));
      }
      if (card.classes.has('auth') && !card.limit) {
        const b = el('button', 'btn sm sign-in-again', 'Sign in again'); b.type = 'button';
        b.setAttribute('aria-label', 'Sign in again with this agent\'s account');
        b.addEventListener('click', () => this.opts.post({ type: 'signIn' }));
        row.append(b);
      }
      // The harness's exact words, in place and only when asked (they may hold codes and classes).
      const exact = el('pre', 'limit-exact'); exact.hidden = !card.exactOpen; exact.textContent = card.messages.join('\n');
      if (card.limit || card.messages.some(m => m !== card.plain)) {
        const show = el('button', 'link limit-show-exact', card.exactOpen ? 'Hide the exact error' : 'Show the exact error'); show.type = 'button';
        show.setAttribute('aria-expanded', String(!!card.exactOpen));
        show.addEventListener('click', () => { card.exactOpen = !card.exactOpen; this.renderError(card); });
        row.append(show);
      }
      const fixes = this.noneUsableBlock(card);
      if (fixes) parts.push(fixes);
      if (row.children.length) parts.push(row);
      if (card.exactOpen) parts.push(exact);
      e.replaceChildren(...parts);
      this.errorNotice(card);
    }

    /**
     * No account can take the agent: what the owner can do, in the daemon's words, with a button
     * for each (turn a group or an account on, sign in). Nothing when some account can.
     */
    noneUsableBlock(card) {
      const none = !card.closed && window.AccountGroupsText && window.AccountGroupsText.noneUsable(card.noneUsable);
      if (!none) return undefined;
      const block = el('div', 'none-usable'); block.setAttribute('role', 'group'); block.setAttribute('aria-label', 'What you can do');
      block.append(el('div', 'none-usable-words', none.words));
      const row = el('div', 'limit-actions none-usable-fixes');
      for (const fix of none.fixes) {
        const b = el('button', 'btn sm none-usable-fix', fix.label); b.type = 'button'; b.dataset.fix = `${fix.kind}:${fix.id}`;
        b.addEventListener('click', () => {
          b.disabled = true;
          this.opts.post(fix.kind === 'sign_in' ? { type: 'signIn', profileId: fix.id } : { type: 'accountEnabled', runId: card.run, kind: fix.kind, id: fix.id, enabled: true });
        });
        row.append(b);
      }
      if (row.children.length) block.append(row);
      return block;
    }

    /**
     * The one usage-limit card when Overseer has no account to send the agent on to: it says so
     * once, what would help (the daemon's none-usable words and a button each), when the limit
     * resets, and offers, in this order, waiting for the reset (the default: Overseer retries
     * then), running it now on another account when one can take it (the one accounts tree as a
     * select), or a local model. The harness's exact words stay one click away.
     */
    renderNoneFree(card, choices) {
      const e = card.el, W = window.AccountGroupsText;
      // Its choices replace the failed turn's own Retry: one place to decide.
      this.dropRetry();
      e.className = 'error-block limit-card limit-none-free';
      e.setAttribute('role', 'alert'); e.setAttribute('data-class', 'quota');
      const resetsAt = card.resetsAt;
      const retryAt = card.scheduled || (card.parked && card.parked.retryAt) || undefined;
      // The daemon's one check decides: when it says no account is usable, none is offered.
      const fixes = this.noneUsableBlock(card);
      const free = fixes ? 0 : choices.free;
      const said = W.noneFreeWords({ account: choices.current, resetClock: resetsAt ? resetClock(resetsAt) : card.resetsText || '', retryClock: retryAt ? resetClock(retryAt) : '',
        free, scheduled: !!(card.parked || card.scheduled), helped: !!fixes });
      e.title = said.title;
      const head = el('div', 'error-head'); head.append(ui.icon('watch', 'sm'), el('strong', null, said.title));
      const parts = [head, el('div', 'text', said.text)];
      if (fixes) parts.push(fixes);
      if (resetsAt || card.resetsText) {
        const when = resetsAt ? `Resets at ${resetClock(resetsAt)}` + (resetsAt > Date.now() ? ` (in ${ui.duration(resetsAt - Date.now()).replace(/ \d+s$/, '')})` : '') : `Resets ${card.resetsText}`;
        const r = el('div', 'limit-reset', when); r.dataset.resetsAt = resetsAt || ''; parts.push(r);
      }
      const act = (action, extra = {}) => { card.pending = true; this.renderError(card); this.opts.post({ type: 'limitAction', runId: card.run, action, ...extra }); setTimeout(() => { if (card.pending) { card.pending = false; this.renderError(card); } }, 5000); };
      const list = el('div', 'limit-choices'); list.setAttribute('role', 'group'); list.setAttribute('aria-label', 'What to do');
      const choice = (key, icon, c, onClick, opts = {}) => {
        const b = el('button', 'limit-choice' + (c.selected ? ' selected' : '')); b.type = 'button'; b.dataset.choice = key;
        b.disabled = !!card.pending || !!c.disabled;
        if (c.selected) b.setAttribute('aria-pressed', 'true');
        const copy = el('span', 'limit-choice-copy'); copy.append(el('span', 'limit-choice-label', c.label), el('span', 'limit-choice-hint', c.hint));
        b.append(ui.icon(c.selected ? 'pass-filled' : icon, 'sm'), copy);
        if (opts.more) { b.append(ui.icon('chevron-down', 'xs')); b.setAttribute('aria-haspopup', opts.more); b.setAttribute('aria-expanded', 'false'); }
        b.addEventListener('click', () => onClick(b));
        list.append(b); return b;
      };
      // Waiting is the default: a retry at the reset is already set (the daemon's, or Continuity's wait).
      choice('wait', 'clock', said.wait, () => { if (!said.wait.selected && resetsAt && resetsAt > Date.now()) act('retry_at', { at_ms: resetsAt }); });
      if (said.now) choice('now', 'account', said.now, b => window.OverseerAccountTree.popup(b, [{ rows: choices.rows, label: 'Accounts to run it on',
        idFor: r => (r.kind === 'account' ? `limit-pick-${r.data.account}` : undefined),
        onPick: r => act('continue', { profile: r.data.account, harness: r.data.harness }),
        onCheck: (r, enabled) => this.opts.post(r.kind === 'group' ? { type: 'accountEnabled', runId: card.run, kind: 'group', id: r.data.group, enabled } : { type: 'accountEnabled', runId: card.run, kind: 'account', id: r.data.account, enabled }) }],
        { label: 'Accounts to run it on', returnFocus: b, avoid: e }), { more: 'tree' });
      choice('local', 'server', said.local, () => { card.pending = true; this.renderError(card); this.opts.post({ type: 'continuity', action: 'handoff', to: 'local' }); setTimeout(() => { if (card.pending) { card.pending = false; this.renderError(card); } }, 5000); });
      parts.push(list);
      const row = el('div', 'limit-actions');
      const show = el('button', 'link limit-show-exact', card.exactOpen ? 'Hide the exact error' : 'Show the exact error'); show.type = 'button';
      show.setAttribute('aria-expanded', String(!!card.exactOpen));
      show.addEventListener('click', () => { card.exactOpen = !card.exactOpen; this.renderError(card); });
      if (card.messages.length) row.append(show);
      if (row.children.length) parts.push(row);
      if (card.exactOpen) { const exact = el('pre', 'limit-exact'); exact.textContent = card.messages.join('\n'); parts.push(exact); }
      e.replaceChildren(...parts);
      this.errorNotice(card);
    }

    /**
     * Labels a drawn card as a Notice (notice-card.js): the same "Notice" label on
     * every card an agent shows the owner. `fields` is the Notice (notice-model.js make). Pages that
     * load neither file (older tests) draw the card as before.
     */
    asNotice(target, fields) {
      const M = window.OverseerNoticeModel, NC = window.OverseerNoticeCard;
      if (!M || !NC || !target) return undefined;
      const notice = fields && fields.kind ? M.make({ started_by: this.startedBy, ...fields, run_id: fields.run_id || this.rootId }) : undefined;
      if (notice) NC.label(target, notice);
      return notice;
    }

    /** An error card is a Notice: a usage limit, or a failure. */
    errorNotice(card) {
      if (!card.noticeId) card.noticeId = `${card.limit ? 'limit' : 'error'}:${card.run}:${++Conversation.noticeSerial}`;
      // Overseer has no account to send it on to (the one none-free card): out of usage, not a passing limit.
      const kind = card.limit ? (card.el.classList.contains('limit-none-free') ? 'out_of_usage' : 'limit') : 'failed';
      this.asNotice(card.el, { id: card.noticeId, run_id: card.run, kind, title: card.limit ? 'Usage limit' : 'Error', resolved: card.closed ? 'closed' : false });
    }

    /**
     * A usage limit Continuity waits on (a Codex turn it parked, or any turn it holds for the
     * reset): drawn as the turn's one limit card, with the daemon's choices and reset, never as a
     * second "Waiting for account allowance" card. `wait` null: it ended.
     */
    quotaWait(wait) {
      const open = [this.limitCard, this.lastLimit].find(c => c && !c.closed && c.el.isConnected);
      if (!wait) {
        if (open && open.parked) { open.parked = undefined; if (!['waiting_for_connection'].includes(this.status)) open.closed = true; this.renderError(open); }
        return;
      }
      let card = open;
      if (!card) {
        const t = this.turn();
        card = t.errorCard && t.errorCard.limit ? t.errorCard : undefined;
        if (!card) { card = { el: el('div', 'error-block'), classes: new Set(['quota']), messages: [], plain: window.OverseerPlain ? window.OverseerPlain.plain('usage limit', 600) : 'It hit its usage limit.', limit: true, run: this.rootId }; t.errorCard = card; t.body.append(card.el); }
      }
      const limit = wait.limit || {};
      card.limit = true; card.offers = card.offers || []; if (limit.choices) card.choices = limit.choices;
      if (Number.isFinite(limit.resets_at_ms)) card.resetsAt = limit.resets_at_ms;
      if (limit.resets_text && !card.resetsText) card.resetsText = String(limit.resets_text);
      card.parked = { retryAt: Number.isFinite(limit.retry_at_ms) ? limit.retry_at_ms : undefined };
      this.limitCard = card;
      // Redrawn only when it would read differently: an open select stays open.
      const key = JSON.stringify([card.choices, card.resetsAt, card.resetsText, card.parked]);
      if (card.waitKey === key && card.el.childElementCount) return;
      card.waitKey = key;
      this.renderError(card);
    }

    /** An agent whose folder was deleted: its history only, with nothing that sends it a turn. */
    get readOnly() { return !!this.opts.readOnly?.(); }

    /** G4: whether your messages offer Rewind to here and Fork from here (the chat says, per agent). */
    set turnActions(on) { this.root.classList.toggle('no-turn-actions', !on); }

    /** Rewind to here / Fork from here, under one of your own messages (not a copied one). */
    turnActionsFor(t) {
      const row = el('div', 'msg-actions'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Actions for this message');
      const button = (action, icon, label, title) => {
        const b = el('button', 'msg-action'); b.type = 'button'; b.dataset.action = action; b.dataset.turnId = t.id;
        b.append(ui.icon(icon, 'xs'), el('span', null, label)); b.title = title;
        b.addEventListener('click', () => this.opts.post({ type: action, turnId: t.id }));
        return b;
      };
      row.append(button('rewind', 'discard', 'Rewind to here', 'Stop the agent, put its files back as they were before this message and continue from just before it; the message comes back to edit'),
        button('fork', 'repo-forked', 'Fork from here', 'A new agent in a new worktree, starting from just before this message; this one stays as it is'));
      return row;
    }

    /** G4: a rewind drops this message and everything after it, and says what it put back. */
    rewound(ev, p) {
      for (const t of this.turns.filter(t => t.n >= p.n && !t.implicit)) t.box.remove();
      this.turns = this.turns.filter(t => t.n < p.n || t.implicit);
      this.active = false; this.updateWorking();
      const files = p.files || [];
      const what = !p.files_restored ? 'your files were left as they are' : files.length ? `${files.length} file${files.length === 1 ? '' : 's'} put back` : 'no file had changed';
      const line = el('div', 'sys rewound'); line.dataset.n = String(p.n);
      line.append(ui.icon('discard', 'xs'), el('span', null, `Rewound to before your message · ${what}`));
      line.title = [p.conversation_text, p.files_reason, ...files.map(f => `${f.path} (${f.status === 'removed' ? 'removed' : f.status === 'restored' ? 'put back' : 'changed back'})`)].filter(Boolean).join('\n');
      this.container(ev).append(line);
    }

    /** G5: where the earlier conversation came from, and how the next message continues it. */
    sessionOpened(ev, p) {
      const name = p.harness === 'codex' ? 'Codex' : 'Claude Code';
      const shown = p.shown_turns || 0;
      const line = el('div', 'sys session-opened');
      line.append(ui.icon('history', 'xs'), el('span', null, `Opened from ${name} · ${shown ? `${p.earlier ? 'the last ' : ''}${shown} earlier turn${shown === 1 ? '' : 's'} above` : 'no earlier turns'}${p.earlier ? ' · earlier history is in the session file' : ''}`));
      line.title = [p.how, p.file].filter(Boolean).join('\n');
      this.container(ev).append(line);
    }

    truncated(text) { this.banner.hidden = false; this.banner.replaceChildren(ui.icon('history', 'sm'), el('span', null, text)); }

    turn() {
      if (!this.turns.length) this.newTurn({ n: 0, prompt: '' }, true);
      return this.turns[this.turns.length - 1];
    }

    newTurn(t, implicit, ev) {
      const box = el('section', 'turn'); box.dataset.turn = t.n;
      const earlier = !!(ev && ev.payload && ev.payload.imported);
      if (earlier) box.classList.add('earlier');
      box.setAttribute('aria-label', implicit ? 'Before the first turn' : earlier ? 'An earlier turn, from the session file' : `Turn ${t.n}`);
      const body = el('div', 'turn-body');
      const foot = el('div', 'turn-foot'); foot.hidden = true;
      const done = el('span', 'done'); const dur = el('span', 'dur'); const usage = el('span', 'usage');
      foot.append(done, dur, usage);
      if (t.prompt && window.OverseerPlain.turnPrompt(t.prompt).trim()) {
        // Talk to Overseer (AC-107): the agents' state sent with a message is summarized, not shown;
        // a message Overseer sent to an agent says so.
        // Overseer's notes ahead of a turn (a briefing, guardrails) are not the owner's words: the
        // turn's briefing card says them (B2). A turn that is only such a note has no bubble.
        let prompt = window.OverseerPlain.turnPrompt(t.prompt), shared = 0, fromOverseer = false;
        const state = /^<overseer-state>[\s\S]*?<\/overseer-state>\s*/.exec(prompt);
        if (state) { prompt = prompt.slice(state[0].length); shared = (state[0].match(/"id":/g) || []).length; }
        if (prompt.startsWith('From Overseer: ')) { prompt = prompt.slice('From Overseer: '.length); fromOverseer = true; }
        const p = el('div', 'msg user' + (fromOverseer ? ' from-overseer' : '')); p.setAttribute('aria-label', fromOverseer ? 'Overseer' : 'You');
        if (fromOverseer) { const who = el('div', 'msg-from'); who.append(ui.mark('sm'), el('span', null, 'From Overseer')); p.append(who); }
        const text = el('div', 'text', prompt);
        p.append(text);
        if (state) p.append(el('div', 'msg-context', `Shared the state of ${shared} agent${shared === 1 ? '' : 's'}`));
        box.append(p);
        // An earlier run's turn in this thread (a move to or from a local model, run-feed.js) has
        // no Rewind or Fork: those act on this run's own turns.
        if (!implicit && t.id && !this.opts.compact && !fromOverseer && !this.readOnly && !(ev && ev.payload && (ev.payload.copied || ev.payload.earlier_run))) box.append(this.turnActionsFor(t));
      }
      box.append(body, foot);
      this.list.append(box);
      const turn = { n: t.n, box, body, foot, usage, done, dur, started: ev && (ev.ts_ms || ev.ts), implicit: !!implicit };
      this.turns.push(turn);
      return turn;
    }

    /** Container for an event: the current turn for the root run, or the child's own block. */
    container(ev) {
      if (!ev.run_id || ev.run_id === this.rootId) return this.turn().body;
      return this.childBlock(ev.run_id).body;
    }

    /** The group of consecutive tool calls at the end of a container (created when needed). */
    steps(host) {
      const last = host.lastElementChild;
      if (last && last.classList.contains('steps')) return last._steps;
      const box = el('div', 'steps');
      const fold = el('details', 'steps-fold'); const sum = el('summary', 'steps-head'); const list = el('div', 'steps-list');
      fold.append(sum, list);
      const edits = el('div', 'steps-edits');
      box.append(list, edits);
      const g = { box, fold, sum, list, edits, count: 0, verbs: new Map(), failed: 0, exited: 0 };
      box._steps = g;
      host.append(box);
      return g;
    }

    /** Folds a group into one summary line once it has more than one call. */
    regroup(g) {
      if (g.count > 1 && g.list.parentElement !== g.fold) { g.box.insertBefore(g.fold, g.edits); g.fold.append(g.list); }
      if (g.count > 1) {
        const parts = [...g.verbs].map(([v, n]) => (n > 1 ? `${v} ${n}×` : v));
        g.sum.replaceChildren(ui.icon('tools', 'sm'), el('span', 'steps-label', `${g.count} steps`), el('span', 'steps-verbs', parts.join(' · ')));
        if (g.failed) g.sum.append(el('span', 'steps-failed', `${g.failed} failed`));
        if (g.exited) g.sum.append(el('span', 'steps-exited', `${g.exited} exited non-zero`));
        g.sum.title = parts.join(', ');
      }
    }

    childBlock(runId, hint) {
      let block = this.children.get(runId);
      if (block) return block;
      const info = hint || this.childInfo.get(runId) || { id: runId, title: 'Sub-agent' };
      if (hint) this.childInfo.set(runId, { ...this.childInfo.get(runId), ...hint });
      const details = el('details', 'child'); details.open = !this.opts.compact; details.dataset.run = runId;
      const summary = el('summary', 'child-head');
      const body = el('div', 'child-body');
      details.append(summary, body);
      block = { el: details, summary, body };
      this.children.set(runId, block);
      this.renderChildHeader(runId, block);
      const parent = info.parent || info.parent_run_id;
      const scope = parent && parent !== this.rootId ? parent : this.rootId;
      const evidence = String(info.evidence || info.relation_source || '');
      let hostCard;
      for (const [key, card] of this.tools) {
        if (!key.startsWith(scope + '\u0000')) continue;
        if (card.id && (card.id === info.native_id || evidence.includes(card.id))) hostCard = card;
      }
      if (!hostCard) {
        for (const card of [...this.tools.values()].reverse()) {
          if (card.run === scope && SPAWN_TOOLS.test(card.name) && !card.kids.children.length) { hostCard = card; break; }
        }
      }
      if (hostCard) { hostCard.kids.append(details); block.nested = hostCard.id || true; }
      else if (scope !== this.rootId && this.children.has(scope)) this.children.get(scope).body.append(details);
      else this.turn().body.append(details);
      return block;
    }

    renderChildHeader(runId, block) {
      const info = this.childInfo.get(runId) || {};
      const st = info.status || 'unknown';
      const title = el('span', 'child-title', info.title || 'Sub-agent');
      const usage = this.childUsage.get(runId);
      block.summary.replaceChildren(ui.icon('type-hierarchy-sub', 'sm child-mark'), title,
        ...(usage ? [el('span', 'child-usage', usage.label)] : []), ui.status(st));
      // Its title, state and usage; how it was linked to its parent is the daemon's business (AC-245).
      block.summary.title = [info.title, ui.statusText(st), usage?.detail].filter(Boolean).join('\n');
    }

    toolCard(ev, id, name) {
      const key = (ev.run_id || this.rootId) + '\u0000' + (id || 'seq' + ev.seq);
      let card = this.tools.get(key);
      if (card) return card;
      const details = el('details', 'tool'); details.dataset.tool = id || '';
      const summary = el('summary', 'tool-head');
      const iconEl = el('span', 'tool-icon'); const verbEl = el('span', 'tool-verb'); const sumEl = el('span', 'tool-summary'); const statusEl = el('span', 'tool-result');
      summary.append(iconEl, verbEl, sumEl, statusEl);
      const input = el('div', 'tool-section'); const output = el('div', 'tool-section');
      const kids = el('div', 'tool-children');
      details.append(summary, input, output);
      card = { el: details, id, name: name || '', run: ev.run_id || this.rootId, iconEl, verbEl, sumEl, statusEl, input, output, kids, data: {} };
      details.addEventListener('toggle', () => { if (details.open) this.fillTool(card); });
      const hostEl = this.container(ev);
      if (SPAWN_TOOLS.test(card.name)) { hostEl.append(details, kids); }
      else {
        const g = this.steps(hostEl);
        g.list.append(details, kids); g.count++; card.group = g;
        this.regroup(g);
      }
      this.tools.set(key, card);
      if (id) {
        for (const [runId, block] of this.children) {
          const info = this.childInfo.get(runId) || {};
          const sameParent = !info.parent || info.parent === card.run || (card.run === this.rootId && info.parent === this.rootId);
          if (!block.nested && sameParent && (info.native_id === id || String(info.evidence || '').split(' inside ')[0].split(/[\s()]+/).includes(id))) { kids.append(block.el); block.nested = id; }
        }
      }
      this.label(card);
      return card;
    }

    label(card) {
      const d = describe(card.name, card.data.input, card.summary);
      card.desc = d;
      card.el.dataset.name = card.name;
      const done = card.status && !/running|started|inProgress|in_progress/.test(card.status);
      card.iconEl.replaceChildren(ui.icon(d.icon, 'sm'));
      card.verbEl.textContent = !done && d.pending && card.status !== undefined ? d.pending : d.verb;
      card.sumEl.textContent = d.target || '';
      card.sumEl.classList.toggle('mono', !!d.code);
      card.el.title = [d.full, card.name !== d.verb && !/^mcp__/.test(card.name) ? `(${card.name})` : ''].filter(Boolean).join(' ');
      if (card.group) {
        const g = card.group; g.verbs = new Map();
        for (const c of this.tools.values()) if (c.group === g) g.verbs.set(c.desc?.verb || c.name, (g.verbs.get(c.desc?.verb || c.name) || 0) + 1);
        this.regroup(g);
      }
      this.renderResult(card);
    }

    renderResult(card) {
      const st = card.data.status || card.status;
      // A command that ran reports its exit code; a non-zero one is the command's answer, which
      // Overseer can't judge, so it reads "exit N" in a quiet colour. Red is only for what the
      // harness reports as not run: an error result, or a failed/declined step with no exit code.
      const code = Number.isInteger(card.data.exit_code) ? card.data.exit_code : null;
      const failed = !!card.data.is_error || (code === null && /failed|error|declined/.test(st || ''));
      const exited = !failed && code !== null && code !== 0;
      const running = !st || /running|started|inProgress|in_progress/.test(st);
      const r = card.statusEl; r.className = 'tool-result'; r.replaceChildren();
      // A declined step never ran: the harness or the user refused it.
      if (failed && st === 'declined') { r.classList.add('bad'); r.append(ui.icon('circle-slash', 'xs'), el('span', null, 'refused')); }
      else if (failed) { r.classList.add('bad'); r.append(ui.icon('error', 'xs'), el('span', null, 'failed')); }
      else if (exited) { r.classList.add('exited'); r.append(el('span', null, `exit ${code}`)); }
      else if (running && !this.finishedTurn(card)) { r.classList.add('run'); r.append(el('span', 'mini-dot')); }
      else if (card.desc && (card.desc.added || card.desc.removed)) { r.append(el('span', 'add', `+${card.desc.added || 0}`), el('span', 'del', `−${card.desc.removed || 0}`)); }
      else r.append(ui.icon('check', 'xs ok'));
      if (card.group && failed !== !!card.failedCounted) { card.group.failed += failed ? 1 : -1; card.failedCounted = failed; this.regroup(card.group); }
      if (card.group && exited !== !!card.exitedCounted) { card.group.exited += exited ? 1 : -1; card.exitedCounted = exited; this.regroup(card.group); }
    }

    finishedTurn(card) { return !this.active && card.run === this.rootId; }

    fillTool(card) {
      const d = card.data;
      card.input.replaceChildren(); card.output.replaceChildren();
      const input = d.input !== undefined && d.input !== null ? d.input : card.summary;
      if (input) {
        const parsed = parseInput(input);
        const text = parsed.command || parsed.content || parsed.new_string || (typeof input === 'string' ? input : JSON.stringify(input, null, 2));
        card.input.append(el('div', 'label', parsed.command ? 'Command' : parsed.content ? 'Content' : parsed.new_string ? 'New text' : 'Input'), el('pre', 'code', String(text).slice(0, 20000)));
      }
      if (d.output) card.output.append(el('div', 'label', d.is_error ? 'Error' : 'Result'), el('pre', 'code' + (d.is_error ? ' error' : ''), String(d.output).slice(0, 20000)));
      else card.output.append(el('div', 'muted small', d.status && d.status !== 'started' ? 'No output reported.' : 'Waiting for the result…'));
    }

    updateWorking(label) {
      if (label) this.working.querySelector('.working-label').textContent = label;
      this.working.hidden = !this.active;
      if (this.active) this.list.after(this.working);
    }

    autoDecision(p, ev) {
      // A route pick is a Notice (notice-model.js `routed`), drawn by the one
      // renderer: "Sent the browser check to gpt-6-luna (low) on Personal", with route picking's
      // reason. What it rests on (allowance, expected use, the routes left out) stays below it.
      const M = window.OverseerNoticeModel, NC = window.OverseerNoticeCard;
      const decision = p.decision || {};
      const route = p.selected_route || (p.selection_input?.routes || []).find(r => r.id === decision.selected);
      const account = id => { const a = (this.accounts || []).find(x => x.id === id); return a ? { group: this.groupsShown ? a.group : '', account: a.short || a.name } : undefined; };
      const notice = M && NC ? M.fromEvent(ev, { startedBy: this.startedBy, account }) : undefined;
      let card;
      if (notice) card = NC.render(notice);
      else {
        card = el('div');
        const head = el('div', 'auto-decision-head');
        head.append(ui.icon(route ? 'sparkle' : 'warning', 'sm'), el('strong', null, route ? `${route.model || 'a model'} · ${route.effort || 'default effort'}` : 'No route'));
        card.append(head);
      }
      card.classList.add('auto-decision');
      const details = [];
      if (route) {
        const harness = { 'codex-app': 'Codex', claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity' }[route.harness] || route.harness;
        details.push(`${harness || 'Agent'}${route.provider ? ` · ${route.provider}` : ''}`);
        const quota = { observed_non_exhausted: 'reported available', not_applicable: 'not applicable for this local route', exhausted: 'exhausted', unknown: 'unknown' }[route.quota] || 'unknown';
        details.push(`Allowance: ${quota}`);
        const fit = { fits: 'bounded estimate fits', unaffordable: 'estimated draw exceeds allowance', unknown: 'uncalibrated' }[route.fit] || 'uncalibrated';
        details.push(`Expected use: ${fit}`);
      }
      if (details.length) card.append(el('div', 'auto-decision-detail', details.join(' · ')));
      const excluded = Array.isArray(decision.exclusions) ? decision.exclusions : [];
      if (excluded.length) {
        const why = {
          pinned_elsewhere: 'a different route was pinned', account_not_allowed: 'account not allowed',
          route_unavailable: 'service unavailable', unresolved_quota_pool_identity: 'shared account allowance could not be verified',
          quota_exhausted: 'account allowance exhausted', pool_in_flight_unknown_draw: 'account already has an active Auto unit',
          estimated_draw_exceeds_allowance: 'expected use exceeds available allowance',
          insufficient_capability: 'below the required capability', missing_tool: 'required tool unavailable',
          context_unavailable: 'required context unavailable', approvals_unsupported: 'required approvals unsupported',
          sandbox_incompatible: 'requested permissions unsupported'
        };
        const alternatives = el('details', 'auto-decision-alternatives');
        alternatives.append(el('summary', null, `${excluded.length} alternative${excluded.length === 1 ? '' : 's'} excluded`));
        const list = el('ul');
        for (const item of excluded.slice(0, 8)) {
          const candidate = (p.selection_input?.routes || []).find(r => r.id === item.route_id);
          const label = candidate?.model ? `${candidate.model}${candidate.effort ? ` · ${candidate.effort}` : ''}` : 'Another route';
          list.append(el('li', null, `${label}: ${why[item.reason] || 'not eligible for this work unit'}`));
        }
        if (excluded.length > 8) list.append(el('li', null, `${excluded.length - 8} more alternatives`));
        alternatives.append(list);
        card.append(alternatives);
      }
      this.container(ev).append(card);
    }

    add(ev) {
      if (this.seen.has(ev.seq)) return;
      this.seen.add(ev.seq);
      const p = ev.payload || {};
      const child = ev.run_id && ev.run_id !== this.rootId;
      // Continuity (Gate L) draws its own events: transitions, waiting, the way back.
      if (window.OverseerContinuity && window.OverseerContinuity.event(this, ev)) return;
      switch (ev.kind) {
        case 'auto_decision': this.autoDecision(p, ev); break;
        case 'plan': if (!child) this.renderPlan(p); break;
        // A Notice the extension made (notice-center.js `add`): one card per id, redrawn in place.
        case 'notice': this.notice(ev, p); break;
        case 'turn_started': if (!child) { this.dropRetry(); if (this.limitCard && !this.limitCard.closed) { this.limitCard.closed = true; this.renderError(this.limitCard); } this.stopping = false; this.newTurn(p.turn || { n: this.turns.length + 1, prompt: '' }, false, ev); this.active = true; this.updateWorking('Working…'); } break;
        case 'interrupt_requested': if (!child) this.stopping = true; break;
        // Retry on a failed turn: the same turn again, said once under it.
        // Its time is the retry's own: measured from here, not from the failed attempt's start.
        case 'turn_retry': if (!child) { this.dropRetry(); const t = this.turn(); t.ended = false; t.started = ev.ts_ms || ev.ts; t.dur.textContent = ''; t.done.replaceChildren(ui.icon('sync', 'xs'), el('span', null, 'Sent again')); t.done.className = 'done retried'; this.active = true; this.updateWorking('Working…'); } break;
        // G4: Rewind and Fork.
        case 'rewind': if (!child) this.rewound(ev, p); break;
        case 'forked': if (!child) { const s = el('div', 'sys forked'); s.append(ui.icon('repo-forked', 'xs'), el('span', null, `Forked from ${p.from_title || 'another agent'} · new worktree`)); s.title = p.conversation_text || ''; this.container(ev).append(s); } break;
        // G5: a session started in plain Claude Code or Codex, opened here.
        case 'session_opened': if (!child) this.sessionOpened(ev, p); break;
        case 'fork': if (!child) { const s = el('div', 'sys fork'); s.append(ui.icon('repo-forked', 'xs'), el('span', null, `Forked into ${p.title || 'a new agent'}`)); this.container(ev).append(s); } break;
        case 'output': {
          const role = p.role || 'assistant';
          if (role === 'system') break; // session notes stay in the event log
          if (role === 'reasoning' || role === 'plan') {
            const d = el('details', 'thinking'); const s = el('summary');
            s.append(ui.icon(role === 'plan' ? 'checklist' : 'lightbulb', 'sm'), el('span', null, role === 'plan' ? 'Plan' : 'Thinking'));
            const t = el('div', 'text md'); window.OverseerMarkdown.render(t, p.text || '', this.opts);
            d.append(s, t); this.container(ev).append(d);
          } else {
            const m = el('div', 'msg ' + (role === 'assistant' ? 'agent' : role));
            m.setAttribute('aria-label', role === 'assistant' ? (child ? 'Sub-agent' : 'Agent') : role);
            const text = el('div', 'text md');
            if (role === 'assistant') window.OverseerMarkdown.render(text, p.text || '', this.opts);
            else text.textContent = p.text || '';
            m.append(text);
            this.container(ev).append(m);
            if (!child) this.updateWorking('Working…');
          }
          break;
        }
        case 'tool': {
          const card = this.toolCard(ev, p.id, p.name);
          if (p.name) card.name = p.name;
          card.summary = p.summary || '';
          const st = /\[(completed|failed|declined|inProgress|in_progress|running|error)[^\]]*\]\s*$/.exec(p.summary || '');
          card.status = st ? st[1] : card.status || 'running';
          this.label(card);
          if (card.el.open) this.fillTool(card);
          if (!child && card.desc) this.updateWorking(`${card.desc.pending || card.desc.verb} ${card.desc.target || ''}`.trim() + '…');
          break;
        }
        case 'tool_result': {
          const card = this.toolCard(ev, p.id, undefined);
          for (const k of ['input', 'output', 'status', 'is_error', 'exit_code']) if (p[k] !== undefined && p[k] !== null) card.data[k] = p[k];
          card.status = p.is_error ? 'failed' : p.status || 'completed';
          this.label(card);
          if (card.el.open) this.fillTool(card);
          break;
        }
        case 'file_activity': {
          const hostEl = this.container(ev);
          const last = hostEl.lastElementChild;
          const target = last && last.classList.contains('steps') ? last._steps.edits : hostEl;
          const row = el('div', 'edit');
          row.append(ui.icon('diff', 'sm edit-icon'));
          for (const path of p.paths || []) {
            const b = el('button', 'link edit-path', ui.basename(path)); b.type = 'button';
            b.title = `${path}\nOpen at the edited hunk in the review`;
            b.addEventListener('click', () => this.opts.post({ type: 'openEdit', runId: ev.run_id || this.rootId, path }));
            row.append(b);
          }
          target.append(row);
          break;
        }
        case 'pending_request': case 'pending_request_changed': this.nativeRequests?.update(p); break;
        case 'permission': {
          if (p.typed_native) break;
          // Allowed for this session earlier (AC-241): answered by the daemon, shown as answered.
          const session = p.auto_allowed === 'allowed for this session';
          if (p.auto_allowed && !session) break; // Overseer's own tools: the daemon answered already (Gate S)
          const card = { el: el('div', 'perm-card'), tool: p.tool, input: p.input, run: ev.run_id || this.rootId, always: p.always, answer: session ? 'session' : undefined };
          this.perms.set(p.request_id, card);
          this.container(ev).append(card.el);
          this.renderPermission(p.request_id, card);
          break;
        }
        case 'permission_answered': {
          const card = this.perms.get(p.request_id);
          if (card) { card.answer = p.allow ? (p.always ? 'session' : 'allowed') : 'denied'; this.renderPermission(p.request_id, card); }
          break;
        }
        case 'error': {
          // Quiet endings (AC-78): a stop is not an error, and an error with nothing to say shows nothing.
          if (!child && (this.stopping || !String(p.message || '').trim())) break;
          const t = child ? undefined : this.turn();
          if (t) t.hadError = true;
          // One card for one failure (B5): a harness reports a limit several ways in a turn (its
          // meter, its error, its result). The same failure again joins the turn's card: its exact
          // words are kept for "Show the exact error", and a reset time it gives is added.
          const limit = LIMIT.has(p.class);
          const plainWords = text => (window.OverseerPlain ? window.OverseerPlain.plain(text, 600) : text);
          const same = t && t.errorCard && (limit && t.errorCard.limit || t.errorCard.messages.includes(String(p.message)) || t.errorCard.plain === plainWords(p.message || ''));
          const card = same ? t.errorCard : { el: el('div', 'error-block'), classes: new Set(), messages: [], plain: plainWords(p.message || ''), limit, run: ev.run_id || this.rootId };
          card.classes.add(p.class || 'error');
          if (limit) card.limit = true;
          if (!card.messages.includes(String(p.message))) card.messages.push(String(p.message));
          if (Number.isFinite(p.resets_at_ms) && !card.resetsAt) card.resetsAt = p.resets_at_ms;
          if (p.resets_text && !card.resetsText) card.resetsText = String(p.resets_text);
          if (!same) {
            if (t) t.errorCard = card;
            this.container(ev).append(card.el);
          }
          if (limit) this.lastLimit = card;
          this.renderError(card);
          break;
        }
        // The daemon's reading of the failure (AC-239): for a limit, what can be done in place (B5).
        case 'trouble': {
          if (child) break;
          // A sign-in's trouble adds only what the owner can do when no account can take the agent.
          if (p.kind !== 'limit') {
            const failed = this.turn().errorCard;
            if (failed && p.kind === 'signed_out') { failed.noneUsable = p.none_usable || undefined; this.renderError(failed); }
            break;
          }
          const t = this.turn();
          if (!t.errorCard) { t.errorCard = { el: el('div', 'error-block'), classes: new Set(['quota']), messages: [], plain: window.OverseerPlain ? window.OverseerPlain.plain('usage limit', 600) : 'It hit its usage limit.', limit: true, run: this.rootId }; this.container(ev).append(t.errorCard.el); }
          const card = t.errorCard;
          card.limit = true; card.offers = Array.isArray(p.offers) ? p.offers : []; card.choices = p.choices || undefined;
          card.noneUsable = p.none_usable || undefined;
          if (Number.isFinite(p.resets_at_ms)) card.resetsAt = p.resets_at_ms;
          if (p.resets_text) card.resetsText = String(p.resets_text);
          this.limitCard = card;
          this.renderError(card);
          break;
        }
        // Every account switch is a line (AC-318): from which account to which, and why.
        case 'account_switch': {
          if (child) break;
          // A limit the task moved past by itself (Continuity on): no card, the
          // line says where it went. One the owner answered on the card keeps its card.
          if (p.reason !== 'owner' && this.lastLimit && !this.lastLimit.pending && this.lastLimit.el.isConnected) { this.lastLimit.closed = true; this.lastLimit.el.remove(); this.lastLimit = undefined; }
          // One card for every switch, in Continuity's colors: a Notice (kind
          // `switched`) drawn by the one renderer exactly as before; it never bubbles (notice-model.js).
          const s = window.OverseerNoticeCard.render(window.OverseerNoticeModel.fromEvent(ev, { startedBy: this.startedBy }), { harness: this.harness });
          // Between turns when the last one is over: earlier reply, Done, the
          // line, then the next turn. A turn sent again keeps the line inside it, above its reply.
          const last = this.turns[this.turns.length - 1];
          if (last && last.ended && !last.implicit) { s.classList.add('between-turns'); this.list.append(s); } else this.container(ev).append(s);
          break;
        }
        // The agent's tool compacted its conversation: one Notice card with what
        // the tool reported (notice-model.js `compacted`); it never bubbles. A sub-agent's is its own.
        case 'context': {
          if (child || p.compacted !== true) break;
          const M = window.OverseerNoticeModel, NC = window.OverseerNoticeCard;
          const n = M && NC && M.fromEvent(ev, { startedBy: this.startedBy });
          if (n) this.container(ev).append(NC.render(n));
          break;
        }
        // A message the account could not take (AC-314): the reason, and the words, to send again;
        // they are never sent by themselves.
        case 'account_group_off': {
          if (child) break;
          const s = el('div', 'sys account-off'); s.setAttribute('role', 'status');
          s.append(ui.icon('circle-slash', 'xs'), el('span', null, p.notice || 'Not allowed to use this account'));
          // Why it did not go on by itself: no other account can take it (AC-314).
          if (p.why) s.append(el('div', 'account-why', p.why));
          for (const text of (p.messages || [])) {
            const again = el('button', 'link account-resend', 'Send again'); again.type = 'button'; again.title = text;
            again.addEventListener('click', () => { again.disabled = true; this.opts.post({ type: 'followUp', text }); });
            const row = el('div', 'account-unsent'); row.append(el('span', 'ellipsis', window.OverseerPlain ? window.OverseerPlain.turnPrompt(text) : text), ...(this.readOnly ? [] : [again]));
            s.append(row);
          }
          this.container(ev).append(s);
          break;
        }
        // A watcher that could not start on its account (AC-312): it says why; nothing started.
        case 'watch_refused': {
          if (child) break;
          const s = el('div', 'sys account-off watch-refused'); s.setAttribute('role', 'status');
          s.append(ui.icon('circle-slash', 'xs'), el('span', null, `The watcher did not start: ${p.message || 'its account is off'}`));
          this.container(ev).append(s);
          break;
        }
        case 'limit_retry': {
          const card = this.limitCard;
          if (child || !card) break;
          card.scheduled = p.state === 'scheduled' ? p.at_ms : undefined;
          if (p.state === 'sent' || p.state === 'dropped') card.closed = true;
          card.pending = false;
          this.renderError(card);
          break;
        }
        case 'child': {
          const c = p.child || {};
          this.childBlock(c.id, { id: c.id, title: c.title, status: c.status, native_id: c.native_id, parent: c.parent_run_id, evidence: p.evidence || c.relation_source, confidence: c.relation_confidence });
          break;
        }
        case 'child_reparented': {
          const block = this.children.get(p.child_run_id);
          if (!block) break;
          const info = this.childInfo.get(p.child_run_id) || {};
          info.parent = p.parent_run_id; this.childInfo.set(p.child_run_id, info);
          const parent = p.parent_run_id === this.rootId ? null : this.childBlock(p.parent_run_id);
          if (parent && !parent.el.contains(block.el) && !block.el.contains(parent.el)) { parent.body.append(block.el); block.nested = 'reparented'; }
          break;
        }
        case 'turn_done': {
          if (child) break;
          const t = this.turn(); t.foot.hidden = false; t.ended = true;
          // A turn the user stopped reads "Stopped"; a failed one shows its reason once.
          const stopped = !p.ok && this.stopping;
          // A harness that cannot ask refused something by itself: the turn says so, never just "Done".
          const refused = typeof p.refused === 'string' ? p.refused : '';
          const label = refused || (p.ok ? 'Done' : stopped ? 'Stopped' : 'Failed');
          const said = t => (window.OverseerPlain ? window.OverseerPlain.plain(t, 400) : t);
          const reason = !refused && !p.ok && !stopped && !t.hadError && p.summary ? said(String(p.summary).split('\n')[0]).slice(0, 160) : '';
          t.done.replaceChildren(ui.icon(refused ? 'circle-slash' : p.ok ? 'check' : stopped ? 'circle-slash' : 'error', 'xs'), el('span', null, reason ? `${label}: ${reason}` : label));
          t.done.className = 'done ' + (refused ? 'refused' : p.ok ? 'ok' : stopped ? 'stopped' : 'fail');
          if (p.summary && !p.ok) t.done.title = said(p.summary);
          // A failed turn offers Retry: the same turn sent once more (never a second copy of the
          // message). Only the latest turn has it; a new turn or the retry itself takes it away.
          this.dropRetry();
          // Not a refused one: sent again, it is refused again.
          if (!refused && !p.ok && !stopped && !this.readOnly && !(this.limitCard && !this.limitCard.closed)) {
            const retry = el('button', 'link turn-retry', 'Retry'); retry.type = 'button'; retry.dataset.action = 'retry-turn';
            retry.title = 'Send this turn again'; retry.setAttribute('aria-label', 'Retry: send this turn again');
            retry.addEventListener('click', () => { retry.disabled = true; this.opts.post({ type: 'retryTurn' }); });
            t.foot.append(retry);
          }
          this.stopping = false;
          const end = ev.ts_ms || ev.ts;
          if (t.started && end && end > t.started) t.dur.textContent = ui.duration(end - t.started);
          this.active = false; this.updateWorking();
          for (const c of this.tools.values()) if (c.run === this.rootId) this.renderResult(c);
          break;
        }
        // Overseer itself (Gate S): a proposal is a card from the daemon; nothing happens without a yes.
        case 'proposal': this.proposal(ev, p); break;
        case 'proposal_answered': { const card = this.proposals.get(p.id); if (card) this.settleProposal(card, p.result || p.state); break; }
        case 'queued': { if (p.detail && p.detail.briefing) break; // its briefing card says it (B2); never "Queued by you"
          const q = el('div', 'sys'); const why = p.detail && p.detail.steer_fallback;
          // A message sent with Enter that the agent cannot take mid-turn says so (run.steer).
          q.append(ui.icon('history', 'xs'), el('span', null, why ? `Will be sent after this turn (${why}): ${ui.firstLine(p.text || '', 80)}` : `Queued by ${p.detail && p.detail.by ? 'Overseer' : ev.source === 'overseer' ? 'Overseer' : 'you'}: ${ui.firstLine(p.text || '', 80)}`));
          if (why) q.dataset.steerFallback = why;
          this.container(ev).append(q); break; }
        // A message steered into the running turn: the owner's words, at once, in the turn it joined.
        case 'steered': {
          const fromOverseer = ev.source === 'overseer';
          const b = el('div', 'msg user steered' + (fromOverseer ? ' from-overseer' : '')); b.setAttribute('aria-label', fromOverseer ? 'Overseer' : 'You');
          if (fromOverseer) { const who = el('div', 'msg-from'); who.append(ui.mark('sm'), el('span', null, 'From Overseer')); b.append(who); }
          b.append(el('div', 'text', p.text || ''), el('div', 'msg-context', 'Sent while it worked: it takes this without stopping'));
          if (p.id) b.dataset.steer = p.id;
          this.container(ev).append(b); break;
        }
        // A briefing (AC-190): one line that opens to the full text.
        case 'briefing': { const d = el('details', 'sys briefing'); const s = el('summary'); s.append(ui.icon('info', 'xs'), el('span', null, p.line || 'Overseer added a briefing')); d.append(s, el('div', 'briefing-text', window.OverseerPlain.note(p.text || ''))); this.container(ev).append(d); break; }
        // The daemon's conversation cards, in Overseer's own chat (AC-199): what agents and watchers said.
        case 'overseer_message': {
          const m = p.message || {};
          if (!m.card && ['owner', 'overseer'].includes(m.source)) break;
          const k = m.card || {};
          const c = el('div', `card card-${m.card ? m.card.kind : m.source}`);
          c.dataset.kind = m.card ? m.card.kind : m.source;
          c.setAttribute('role', 'group');
          const h = el('div', 'card-head');
          h.append(ui.icon(CARD_ICON[k.kind] || 'info', 'sm'), el('span', 'card-text', m.text || ''));
          c.append(h);
          const detail = k.kind === 'ask' ? (k.answer ? 'Answer: ' + k.answer : 'Waiting for an answer')
            : k.kind === 'done' && k.left_out ? 'Left out: ' + k.left_out
              : k.kind === 'finding' ? `${k.result}${k.held ? ' · held at once' : ''}`
                : k.kind === 'report' && (k.needs || k.blocked) ? [k.needs && 'Needs: ' + k.needs, k.blocked && 'Blocked by: ' + k.blocked].filter(Boolean).join(' · ')
                  : k.kind === 'conflict' && k.resolution && k.resolution.action ? `Resolved by ${String(k.resolution.action).replace(/_/g, ' ')}`
                    : k.kind === 'needs' && k.need === 'dependency' ? [k.cause, k.action].filter(Boolean).join(' ') : '';
          if (detail) c.append(el('div', 'card-detail', detail));
          if (k.kind === 'conflict') ui.conflictActions(c, k, this.opts.post);
          if (k.kind === 'needs' && k.need === 'dependency' && k.state === 'asked' && k.goal_target === 'agent') {
            const row = el('div', 'proposal-actions');
            const retry = el('button', 'btn sm', 'Retry'); retry.type = 'button';
            retry.addEventListener('click', () => this.opts.post({ type: 'goalNeedAnswer', runId: k.goal_run_id, revision: k.goal_revision, partId: k.part_id }));
            row.append(retry); c.append(row);
          }
          // An agent's own question, relayed: one button per option; free text goes in the composer.
          if (k.kind === 'needs' && k.need === 'question' && k.state === 'asked' && !this.readOnly && (k.questions || []).length === 1) {
            h.querySelector('.card-text').textContent = String(m.text || '').split('\n')[0];
            const row = el('div', 'question-options'); row.setAttribute('role', 'group');
            (k.questions[0].options || []).forEach((o, i) => {
              const b = el('button', 'btn sm question-option', `${i + 1}. ${o.label}`); b.type = 'button'; b.dataset.option = String(i + 1); b.title = o.description || o.label;
              b.addEventListener('click', () => { for (const x of row.querySelectorAll('button')) x.disabled = true; this.opts.post({ type: 'answerQuestion', runId: k.agent, requestKey: k.request, text: o.label }); });
              row.append(b);
            });
            c.append(row, el('div', 'muted small question-hint', 'Or answer in your own words.'));
          }
          // A card the daemon updates in place (a conflict, the away line) replaces its old self.
          const old = (k.kind === 'conflict' && this.conflictCards.get(k.id)) || (m.id && this.conflictCards.get('m:' + m.id));
          if (old) old.replaceWith(c); else this.container(ev).append(c);
          if (k.kind === 'conflict') this.conflictCards.set(k.id, c);
          if (m.id) this.conflictCards.set('m:' + m.id, c);
          break;
        }
        case 'retention': this.truncated('Older history was trimmed. Raw output keeps everything.'); break;
        case 'remote_command': {
          const who = String(ev.source || '').replace(/^phone:/, '').trim() || 'a phone';
          const what = FROM_PHONE[p.method];
          this.container(ev).append(el('div', 'sys', what ? `${what} from ${who}` : `From ${who}`));
          break;
        }
        case 'worktree_files': if (!child) this.worktreeFiles(ev, p); break;
        // The worktree started from the local checkout, not the remote's latest default branch: why, once.
        case 'worktree_base': if (!child && p.summary) { const line = el('div', 'sys worktree-base'); line.append(ui.icon('git-branch', 'xs'), el('span', null, p.summary)); this.container(ev).append(line); } break;
        case 'worktree_setup': if (!child) this.worktreeSetup(ev, p); break;
        case 'harness_install': if (!child) this.harnessInstall(ev, p); break;
        // Lines the parser does not understand stay in the event log and raw output, not the chat.
        case 'raw_unparsed': break;
        default: break;
      }
      if (ev.kind === 'handoff' && !child && this.limitCard && !this.limitCard.closed) { this.limitCard.closed = true; this.renderError(this.limitCard); }
      if (ev.kind === 'status') this.status_(ev, p, child);
      if (ev.kind === 'usage') this.usage_(ev, p, child);
      const line = oversightLine(ev.kind, p, ev.source);
      if (line) { const s = el('div', `sys oversight oversight-${ev.kind}`); s.append(ui.icon(line[0], 'xs'), el('span', null, line[1])); this.container(ev).append(s); }
      // An event kind with no rule is never shown as its internal name (test/unit/chat-internal-events.js
      // gives every kind the daemon emits a rule); it stays in the event log.
      else if (!QUIET.has(ev.kind) && !Conversation.KNOWN.has(ev.kind) && !Conversation.CONTINUITY.has(ev.kind) && typeof console !== 'undefined') console.warn(`chat: no rule for event kind ${ev.kind}`);
    }

    /** A Notice event's card (notice-card.js), replacing the card of the same id. */
    notice(ev, p) {
      const NC = window.OverseerNoticeCard, n = p.notice;
      if (!NC || !n || !n.id) return;
      this.noticeCards = this.noticeCards || new Map();
      const from = n.run_id && n.run_id !== this.rootId ? p.from || '' : '';
      const card = NC.render(n, { from, onAction: (notice, action) => this.opts.post({ type: 'noticeAction', runId: notice.run_id, noticeId: notice.id, action: action.id }) });
      const old = this.noticeCards.get(n.id);
      if (old && old.isConnected) old.replaceWith(card); else this.container(ev).append(card);
      this.noticeCards.set(n.id, card);
    }

    /** The files `.worktreeinclude` brought into the agent's worktree (Claude Code's and Codex's file). */
    worktreeFiles(ev, p) {
      const line = el('div', 'sys worktree-files');
      line.append(ui.icon('files', 'xs'), el('span', null, p.summary || `Copied ${p.copied || 0} files from .worktreeinclude`));
      const shown = [...(p.paths || []), ...(p.refused || []).map(r => `${r.path}: not copied, ${r.why}`)];
      if (shown.length) line.title = shown.join('\n');
      this.container(ev).append(line);
    }

    /**
     * The repository's setup command, run in the new worktree before the first turn: one line that
     * goes from running to done, or a card when it failed, with Continue without it, Run again, Stop.
     */
    // The agent's pinned tool is being installed before its first turn (AC-346): one line that
    // says so and then that it is done; the turn follows.
    harnessInstall(ev, p) {
      if (!p.text) return;
      if (!this.installLine) {
        this.installLine = el('div', 'sys worktree-setup harness-install');
        this.installLine.setAttribute('role', 'status');
        this.container(ev).append(this.installLine);
      }
      const icon = p.phase === 'waiting' ? ui.el('span', 'mini-dot') : ui.icon(p.phase === 'installed' ? 'check' : 'info', 'xs');
      const head = el('div', 'setup-head'); head.append(icon, el('span', null, p.text));
      this.installLine.className = `sys worktree-setup harness-install ${p.phase === 'installed' ? 'completed' : p.phase === 'waiting' ? 'running' : ''}`;
      this.installLine.replaceChildren(head);
    }
    worktreeSetup(ev, p) {
      const phase = p.phase;
      if (phase === 'running' || !this.setupLine) {
        this.setupLine = el('div', 'sys worktree-setup');
        this.setupLine.setAttribute('role', 'status');
        this.container(ev).append(this.setupLine);
      }
      const line = this.setupLine;
      const cmd = p.command ? `: ${ui.firstLine ? ui.firstLine(p.command, 80) : p.command}` : '';
      const secs = Number.isFinite(p.elapsed_ms) ? ` (${Math.max(1, Math.round(p.elapsed_ms / 1000))} s)` : '';
      const text = phase === 'running' ? `Setting up the worktree${cmd}…`
        : phase === 'completed' ? `Set up the worktree${cmd}${secs}`
          : phase === 'continued' ? 'Continued without the worktree setup'
            : phase === 'retrying' ? 'Running the worktree setup again'
              : phase === 'stopped' ? 'Stopped during the worktree setup'
                : `${p.message || 'The worktree setup failed'}${cmd}`;
      const icon = phase === 'running' ? ui.el('span', 'mini-dot') : ui.icon(phase === 'completed' ? 'check' : phase === 'failed' || phase === 'timed_out' ? 'error' : 'info', 'xs');
      line.className = `sys worktree-setup ${phase}`;
      const head = el('div', 'setup-head'); head.append(icon, el('span', null, text));
      line.replaceChildren(head);
      if (p.command) line.title = p.command;
      if (phase === 'failed' || phase === 'timed_out') {
        line.classList.add('error-block');
        if (p.output) { const d = el('details', 'setup-output'); d.append(el('summary', null, 'Output'), el('pre', null, p.output)); line.append(d); }
        const row = el('div', 'setup-actions');
        const buttons = [['continue', 'Continue without it', 'btn primary sm'], ['retry', 'Run it again', 'btn sm'], ['stop', 'Stop the agent', 'btn sm']].map(([action, label, cls]) => {
          const b = el('button', cls, label); b.type = 'button'; b.dataset.setup = action;
          b.addEventListener('click', () => { for (const x of buttons) x.disabled = true; this.opts.post({ type: 'setupAction', runId: ev.run_id || this.rootId, action }); });
          return b;
        });
        row.append(...buttons);
        line.append(row);
      }
      if (phase !== 'running' && phase !== 'failed' && phase !== 'timed_out') this.setupLine = undefined;
      if (phase === 'continued' || phase === 'stopped') for (const b of this.container(ev).querySelectorAll('[data-setup]')) b.disabled = true;
    }

    proposal(ev, p) {
      if (!this.proposals) this.proposals = new Map();
      const card = el('div', 'proposal'); card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Overseer proposes'); card.dataset.id = p.id;
      const head = el('div', 'proposal-head'); head.append(ui.mark('sm'), el('span', null, 'Overseer will'));
      if (p.cause === 'voice') { const mic = ui.icon('mic', 'xs'); mic.removeAttribute('aria-hidden'); mic.setAttribute('role', 'img'); mic.setAttribute('aria-label', 'From a spoken request'); mic.title = 'From a spoken request'; head.append(mic); card.classList.add('spoken'); }
      const list = el('ul', 'proposal-list');
      for (const line of p.lines || []) list.append(el('li', null, line));
      if (p.note) list.append(el('li', 'muted', p.note));
      const status = el('div', 'proposal-status'); status.setAttribute('role', 'status');
      const yes = el('button', 'btn primary sm', 'Yes'); yes.type = 'button'; yes.dataset.proposal = 'yes';
      const no = el('button', 'btn sm', 'No'); no.type = 'button'; no.dataset.proposal = 'no';
      const row = el('div', 'proposal-actions'); row.append(yes, no);
      card.append(head, list, row, status);
      const entry = { el: card, row, status, yes, no };
      this.proposals.set(p.id, entry);
      const decide = ok => { yes.disabled = no.disabled = true; status.textContent = ok ? 'Working…' : 'Declining…'; this.opts.post({ type: 'overseerAnswer', id: p.id, yes: ok }); };
      yes.addEventListener('click', () => decide(true));
      no.addEventListener('click', () => decide(false));
      if (p.state && p.state !== 'open') this.settleProposal(entry, p.result || p.state);
      this.container(ev).append(card);
    }

    settleProposal(card, text) { card.status.textContent = text; card.row.hidden = true; card.el.classList.add('answered'); }

    status_(ev, p, child) {
      if (child) {
        const info = this.childInfo.get(ev.run_id) || {}; info.status = p.status; this.childInfo.set(ev.run_id, info);
        const block = this.children.get(ev.run_id); if (block) this.renderChildHeader(ev.run_id, block);
        return;
      }
      if (['interrupted', 'failed', 'disconnected', 'unknown', 'completed'].includes(p.status)) { this.active = false; this.updateWorking(); }
      if (['running', 'starting'].includes(p.status)) { this.active = true; this.updateWorking(); }
      if (p.status === 'waiting_for_user') { this.active = false; this.updateWorking(); }
      if (['interrupted', 'failed', 'disconnected', 'unknown'].includes(p.status)) {
        const t = this.turns.length ? this.turn() : undefined;
        // The turn's footer already says how it ended; one line is enough.
        if (t && t.ended && ['interrupted', 'failed'].includes(p.status)) return;
        if (t && p.status === 'interrupted') { t.foot.hidden = false; t.ended = true; t.done.replaceChildren(ui.icon('circle-slash', 'xs'), el('span', null, 'Stopped')); t.done.className = 'done stopped'; this.stopping = false; return; }
        // A run that ended with no turn footer to say it: a Notice card (failed, stopped).
        const M = window.OverseerNoticeModel, NC = window.OverseerNoticeCard;
        const reason = p.reason ? (window.OverseerPlain ? window.OverseerPlain.plain(p.reason, 400) : p.reason) : '';
        const n = M && NC && M.fromEvent(ev, { startedBy: this.startedBy, title: 'This agent' });
        if (n) {
          const card = NC.render({ ...n, title: ui.statusText(p.status), body: reason.split('\n')[0].slice(0, 300) });
          card.classList.add('status-line', `status-${p.status}`);
          if (reason) card.title = reason;
          this.container(ev).append(card);
          return;
        }
        const line = el('div', `sys status-line status-${p.status}`);
        line.append(ui.icon(p.status === 'interrupted' ? 'circle-slash' : 'error', 'xs'), el('span', null, ui.statusText(p.status)));
        if (reason) line.title = reason;
        this.container(ev).append(line);
      }
    }

    // Codex's total is for the entire thread. Its last update counts a single
    // model call. Sum the calls in this turn, ignoring repeated snapshots.
    codexUsage(p) {
      const turn = this.turn();
      const usage = turn.codexUsage ||= { inputTokens: 0, outputTokens: 0 };
      const snapshot = p.turnId + ':' + p.total.totalTokens;
      if (usage.snapshot !== snapshot) {
        usage.snapshot = snapshot;
        for (const field of ['inputTokens', 'outputTokens', 'cachedInputTokens']) {
          const value = p.last[field];
          if (Number.isSafeInteger(value) && value >= 0) usage[field] = (usage[field] || 0) + value;
        }
      }
      return usage;
    }

    usage_(ev, p, child) {
      const codex = !child && p.turnId && Number.isSafeInteger(p.total?.totalTokens) &&
        Number.isSafeInteger(p.last?.inputTokens) && Number.isSafeInteger(p.last?.outputTokens) &&
        p.last.inputTokens >= 0 && p.last.outputTokens >= 0;
      const u = codex ? this.codexUsage(p) : p.usage || p.total || p.tokens || p;
      const pick = (...keys) => keys.map(k => u && u[k]).find(v => typeof v === 'number');
      const input = pick('input_tokens', 'inputTokens', 'input'), output = pick('output_tokens', 'outputTokens', 'output');
      if (child) {
        const counts = [input, output];
        if (counts.every(v => v === undefined) || counts.some(v => v !== undefined && (!Number.isSafeInteger(v) || v < 0))) return;
        const total = (input || 0) + (output || 0);
        if (!Number.isSafeInteger(total)) return;
        const label = input !== undefined && output !== undefined
          ? `${ui.compact(total)} reported tokens`
          : `${ui.compact(total)} reported ${input !== undefined ? 'input' : 'output'} tokens`;
        const detail = [input !== undefined && `${input.toLocaleString()} input`, output !== undefined && `${output.toLocaleString()} output`,
          'activity, not subscription allowance'].filter(Boolean).join(' · ');
        this.childUsage.set(ev.run_id, { label, detail });
        this.renderChildHeader(ev.run_id, this.childBlock(ev.run_id));
        return;
      }
      const t = this.turn();
      const cached = pick('cache_read_input_tokens', 'cached_input_tokens', 'cachedInputTokens');
      const cost = typeof p.total_cost_usd === 'number' ? p.total_cost_usd : typeof p.cost === 'number' ? p.cost : undefined;
      if (input === undefined && output === undefined && cost === undefined) { if (p.rate_limits) t.limits = p.rate_limits; return; }
      const parts = [];
      if (input !== undefined || output !== undefined) parts.push(`${ui.compact((input || 0) + (output || 0))} tokens`);
      if (codex && cached) parts.push(`${ui.compact(cached)} cached`);
      if (cost) parts.push(`$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`);
      t.usage.textContent = parts.join(' · ');
      t.usage.title = [input !== undefined && `${input.toLocaleString()} in`, output !== undefined && `${output.toLocaleString()} out`, cached !== undefined && `${cached.toLocaleString()} cached`, cost !== undefined && `$${cost.toFixed(4)}`].filter(Boolean).join(' · ');
      t.foot.hidden = false;
    }

    renderPermission(id, card) {
      const pending = !card.answer && this.attention === id;
      // An unchanged status tick must keep keyboard focus and the open request details.
      if (pending && card.pending && card.startedBy === this.startedBy) return;
      card.pending = pending;
      card.startedBy = this.startedBy;
      card.el.className = 'perm-card' + (pending ? ' pending' : ' ' + (card.answer === 'session' ? 'allowed' : card.answer || 'asked'));
      const d = describe(card.tool, card.input);
      const what = `${d.pending || d.verb} ${d.target || ''}`.trim();
      const head = el('div', 'perm-head');
      head.append(ui.icon(pending ? 'shield' : card.answer === 'allowed' || card.answer === 'session' ? 'check' : card.answer === 'denied' ? 'circle-slash' : 'shield', 'sm'),
        el('span', null, pending ? `Allow ${what}?` : card.answer === 'allowed' ? `Allowed · ${what}` : card.answer === 'session' ? `Allowed for this session · ${what}` : card.answer === 'denied' ? `Denied · ${what}` : `Asked · ${what}`));
      head.title = d.full || card.tool;
      const kids = [head];
      if (pending) {
        const parsed = parseInput(card.input);
        const preview = parsed.command || parsed.content || parsed.new_string;
        if (preview) kids.push(el('pre', 'code perm-preview', String(preview).split('\n').slice(0, 8).join('\n')));
        const row = el('div', 'perm-actions'); row.append(...Conversation.permissionButtons(card.always, m => this.opts.post({ type: 'permission', request_id: id, ...m }))); kids.push(row);
      }
      const det = el('details', 'perm-input'); const s = el('summary', null, 'Request'); s.title = 'The exact request the agent sent';
      det.append(s, el('pre', 'code', JSON.stringify(card.input, null, 2).slice(0, 4000)));
      if (!this.opts.compact) kids.push(det);
      card.el.replaceChildren(...kids);
      const M = window.OverseerNoticeModel;
      const n = M && M.fromEvent({ kind: 'permission', run_id: card.run, payload: { request_id: id, tool: card.tool } }, { startedBy: this.startedBy, title: 'This agent' });
      if (n) this.asNotice(card.el, { ...n, resolved: pending ? false : card.answer || 'asked' });
    }
  }
  Conversation.noticeSerial = 0;
  Conversation.KNOWN = new Set(['plan', 'notice', 'pending_request', 'pending_request_changed', 'auto_decision', 'turn_started', 'output', 'tool', 'tool_result', 'file_activity', 'permission', 'permission_answered', 'error', 'child', 'child_reparented', 'turn_done', 'retention', 'raw_unparsed', 'proposal', 'proposal_answered', 'queued', 'steered', 'queue_changed', 'briefing', 'overseer_message', 'redirect', 'hold', 'release', 'guardrail', 'guardrail_crossed', 'check_in', 'report', 'ask', 'claim', 'share', 'share_withdrawn', 'finding', 'watch_started', 'watch_ended', 'handoff', 'remote_command', 'merge_back', 'pull_request', 'limit_retry', 'worktree_files', 'worktree_base', 'worktree_setup', 'harness_install', 'rewind', 'forked', 'fork', 'session_opened', 'turn_retry', 'account_switch', 'account_group_off', 'watch_refused', 'guardrail_removed', 'answer', 'cadence', 'role_moved', 'swarm_advisory', 'claim_refused', 'daemon_error']);
  // Drawn by Continuity (continuity.js): waits, transitions, local models, the way back.
  Conversation.CONTINUITY = new Set(['attention', 'connection', 'continuity_decision', 'continuity_settings', 'handoff', 'local_download', 'local_load', 'local_model', 'local_queue', 'memory_valve', 'ollama_install', 'ollama_server', 'retry', 'stall']);
  Conversation.describe = describe;
  /**
   * A waiting permission's answers (AC-241): Allow once, Allow for this session when the harness
   * offers its rule (`always`: {label}), and Deny. A note goes with Deny from the reply box.
   * `send({ allow, always? })` answers it.
   */
  Conversation.permissionButtons = (always, send, { short } = {}) => {
    const b = (label, cls, kind, msg, tip) => { const x = el('button', cls, label); x.type = 'button'; x.dataset.permission = kind; if (tip) { x.title = tip; } x.addEventListener('click', () => send(msg)); return x; };
    const out = [b(short ? 'Allow' : 'Allow once', 'btn primary sm', 'allow', { allow: true }, 'Allow this one request')];
    if (always && always.label) out.push(b(short ? 'For session' : 'Allow for this session', 'btn sm', 'always', { allow: true, always: true }, `Allow and don't ask again: ${always.label}`));
    out.push(b('Deny', 'btn sm', 'deny', { allow: false }, 'Deny it. To tell the agent why or what to do instead, type it in the reply box and send'));
    return out;
  };

  window.OverseerConversation = Conversation;
})();
