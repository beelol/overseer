// Notices: everything an agent needs to tell
// the owner is one Notice, shown as a card in that agent's chat (notice-card.js). A Notice is
//   { id, run_id, kind, title, body, actions, created_at, resolved, started_by, data }
// - kind: permission | question | stopped | finished | failed | out_of_usage | limit | switched | routed | compacted | problem
//   (`limit`: a usage limit as it happens, which Continuity may move past; `out_of_usage`: it did not,
//   no other account can take the agent, so the agent is stuck; `routed`: route picking sent a
//   task or subtask to a model and account, or found none; `compacted`: the agent's own tool compacted
//   its conversation, said with only what the tool reported; `problem`: something the owner asked
//   of this agent did not happen, said in plain words by this window)
// - actions: [{ id, label, primary?, tip?, message?, todo? }]: `message` is what the agent's own card
//   sends to answer it (run-actions.js handleRunMessage), so an answer from Overseer's chat takes the
//   same path; an action with `todo` is planned, not drawn yet.
// - resolved: false while it waits, else how it ended ("allowed", "denied", "answered", ...).
// - started_by: who started the agent's task, "overseer" or "user" (startedBy below).
// - data: what a kind's card draws beyond its words (a switch's accounts); never shown as such.
//   `relayed`: Overseer's chat says it through the daemon's own relay (an agent's question, which
//   takes worded answers there, overseer/questions.rs), by the same rule; it bubbles as that relay.
// "Notice" is the concept's name in the code only: the cards look like the chat's own cards.
// The daemon's events become Notices here (fromEvent), so the agent's chat, Overseer's chat (the
// bubbling policy, `bubbles`) and the side bar's Needs you read one shape. Mac banners (the daemon's
// notices.rs) and the phone keep their own producers for now; `macKind` names the banner a Notice
// matches, the adapter to move them onto this list later.
// Pure functions, no DOM and no VS Code. (UMD: `require` in Node, `window.OverseerNoticeModel` in a webview.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(() => require('./plain-words.js'));
  else root.OverseerNoticeModel = factory(() => root.OverseerPlain);
})(typeof self !== 'undefined' ? self : this, function (plainWords) {
  const KINDS = ['permission', 'question', 'stopped', 'finished', 'failed', 'out_of_usage', 'limit', 'switched', 'routed', 'compacted', 'problem'];
  /** The words under the card's "Notice" label. */
  const LABELS = { permission: 'Permission', question: 'Question', stopped: 'Stopped', finished: 'Finished', failed: 'Failed', out_of_usage: 'Out of usage', limit: 'Usage limit', switched: 'Account switched', routed: 'Route picked', compacted: 'Conversation compacted', problem: 'That did not work' };
  /** The kinds that wait for the owner (Needs you). */
  const WAITS = new Set(['permission', 'question']);
  const FROM_OVERSEER = 'From Overseer: ';
  // Error classes that are a usage limit (conversation-text.js LIMIT).
  const LIMIT = new Set(['rate_limit', 'quota']);

  const str = v => (v === undefined || v === null ? '' : String(v));
  /** A token count as the chat says it: 940, 30k, 1.2M. */
  const tokens = n => n >= 1e6 ? `${+(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  const count = n => Number.isSafeInteger(n) && n >= 0;

  /** A Notice with every field, or a thrown error for one the model does not know. */
  function make(fields) {
    const n = fields || {};
    if (!KINDS.includes(n.kind)) throw new Error(`unknown notice kind ${JSON.stringify(n.kind)}`);
    if (!str(n.id)) throw new Error('a notice needs an id');
    return {
      id: str(n.id),
      run_id: str(n.run_id),
      kind: n.kind,
      title: str(n.title) || LABELS[n.kind],
      body: str(n.body),
      actions: Array.isArray(n.actions) ? n.actions.filter(a => a && a.id && a.label).map(a => ({ id: str(a.id), label: str(a.label), ...(a.primary ? { primary: true } : {}), ...(a.tip ? { tip: str(a.tip) } : {}),
        ...(a.message && typeof a.message === 'object' ? { message: JSON.parse(JSON.stringify(a.message)) } : {}), ...(a.todo ? { todo: str(a.todo) } : {}) })) : [],
      created_at: Number.isFinite(n.created_at) ? n.created_at : Date.now(),
      resolved: n.resolved ? str(n.resolved) : false,
      started_by: n.started_by === 'overseer' ? 'overseer' : 'user',
      data: n.data && typeof n.data === 'object' ? { ...n.data } : {},
    };
  }

  /**
   * Who started the agent's task: Overseer when its prompt carries Overseer's mark (the daemon writes
   * "From Overseer: " before the words of a task Overseer starts) or the run is one of Overseer's
   * watchers; otherwise the owner.
   */
  function startedBy({ task, run, oversight } = {}) {
    if (str(task && task.prompt).startsWith(FROM_OVERSEER)) return 'overseer';
    const role = oversight && run && oversight[run.id] && oversight[run.id].role;
    if (role === 'watcher') return 'overseer';
    return 'user';
  }

  const requestOf = p => str(p.request_id !== undefined && p.request_id !== null ? p.request_id : p.key);

  /** A tool by its plain name (plain-words.js), where that is loaded. */
  function toolName(name) {
    const plain = plainWords();
    return plain ? plain.tool(name) : str(name);
  }

  /** What a yes-or-no request is for, after "asks to" or "Wants to": "use Write", "run a command". */
  function permissionFor(family, tool, plan) {
    if (family === 'command') return 'run a command';
    if (family === 'file') return 'change files';
    if (plan) return 'start its plan';
    return `use ${toolName(tool) || 'a tool'}`;
  }

  /** A typed request after the agent's name, per family: "asks to use Write"; `past`: "asked to use Write". */
  function requestAsks(p, past = false) {
    const capability = p.capability || {};
    const forServer = capability.server ? ` for ${capability.server}` : '';
    const site = str(p.external_step && p.external_step.site);
    const asks = past ? 'asked' : 'asks';
    switch (p.family) {
      case 'tool': case 'command': case 'file':
        return `${asks} to ${permissionFor(p.family, capability.name, !!p.preview && p.preview.kind === 'plan')}`;
      case 'permissions': return `${asks} for more access`;
      case 'questions': return past ? 'had a question' : 'has a question';
      case 'form': return `${asks} for details${forServer}`;
      case 'external_form': return `${asks} for a form${forServer} that Overseer cannot show`;
      case 'verification': return `${asks} you to confirm it is you${forServer}`;
      case 'url': return `${asks} you to open ${site || 'a web page'}${forServer}`;
      default: return `${asks} something Overseer cannot answer yet`;
    }
  }

  const DECIDED = { allow_once: 'allowed this once', allow_session: 'allowed this for the session', policy_amendment: 'allowed this and set the rule it offered', deny: 'denied this', cancel: 'cancelled this', submit: 'answered this' };
  const OPEN = ['pending', 'claimed', 'uncertain', 'unsupported'];

  /** Who answered, and where: ["You", " from the phone"]. */
  function answerer(actor) {
    const origin = actor && actor.origin;
    if (origin === 'device') return ['You', ' from the phone'];
    if (origin === 'confirmed_voice') return ['You', ' by voice'];
    if (origin === 'confirmed_overseer') return ['Overseer', ', after your yes'];
    return ['You', ''];
  }

  /** What was decided, after who decided it: "allowed this once", "approved the plan". */
  function decisionWords(p, decided) {
    const plan = !!p.preview && p.preview.kind === 'plan';
    if (plan && decided === 'allow_once') return 'approved the plan';
    if (plan && decided === 'deny') return 'chose to keep planning';

    // The offered rule in the choice's own words, unless those are the daemon's general ones.
    const label = decided === 'policy_amendment' ? str(p.decided.label) : '';
    if (label && !/native/i.test(label)) return `chose "${label}"`;

    return DECIDED[decided] || 'answered this';
  }

  /** A request that waits for nobody any more, in one line: what was decided and by whom. '' while it is open. */
  function settledWords(p) {
    if (!p || OPEN.includes(p.lifecycle)) return '';
    const decided = p.decided && p.decided.effect;
    if (decided || p.lifecycle === 'answered_awaiting_native') {
      const [who, where] = answerer(p.actor);
      return `${who} ${decisionWords(p, decided)}${where}`;
    }
    if (p.lifecycle === 'cancelled') return 'The agent cancelled this request';
    if (p.lifecycle === 'process_ended') return 'The agent stopped before this was answered';
    if (p.lifecycle === 'process_unknown') return 'The agent may have stopped before this was answered';
    return 'The agent no longer needs this';
  }
  const time = ev => (Number.isFinite(ev.ts_ms) ? ev.ts_ms : Number.isFinite(ev.ts) ? ev.ts : Date.now());

  /**
   * The Notice a daemon event is, or undefined. `ctx.startedBy` is the task's starter; `ctx.title`
   * names the agent in the words. A local `notice` event (one the extension made)
   * carries its Notice as it is.
   */
  function fromEvent(ev, ctx = {}) {
    if (!ev || !ev.kind) return undefined;
    const p = ev.payload || {};
    const base = { run_id: ev.run_id, created_at: time(ev), started_by: ctx.startedBy };
    const who = str(ctx.title) || 'The agent';
    switch (ev.kind) {
      case 'notice': return p.notice ? make({ ...p.notice }) : undefined;
      case 'permission': {
        // The daemon allowed its own tool, or the typed request carries it: nothing new waits.
        if (p.auto_allowed || p.typed_native) return undefined;
        const question = p.kind === 'question';
        // The agent's own card's answers (conversation.js permissionButtons), with the same messages.
        const answer = extra => ({ type: 'permission', request_id: requestOf(p), ...extra });
        const actions = question ? [] : [{ id: 'allow', label: 'Allow once', primary: true, message: answer({ allow: true }) },
          ...(p.always && p.always.label ? [{ id: 'always', label: 'Allow for this session', tip: `Allow and don't ask again: ${p.always.label}`, message: answer({ allow: true, always: true }) }] : []),
          { id: 'deny', label: 'Deny', message: answer({ allow: false }) }];
        return make({ ...base, id: `permission:${ev.run_id}:${requestOf(p)}`, kind: question ? 'question' : 'permission',
          title: question ? `${who} has a question` : `${who} asks to use ${p.tool || 'a tool'}`, actions, data: { request: requestOf(p) } });
      }
      // A typed native request (AC-337), first or a newer revision: its choices are its actions.
      case 'pending_request': case 'pending_request_changed': {
        if (p.lifecycle !== 'pending') return undefined;
        const yesNo = p.bool_compatible === true;
        const q = nativeQuestion(p);
        return make({ ...base, id: `request:${ev.run_id}:${str(p.key)}`, kind: yesNo ? 'permission' : 'question',
          title: yesNo ? `${who} asks to ${permissionFor(p.family, (p.capability && p.capability.name) || p.tool, !!p.preview && p.preview.kind === 'plan')}` : q ? `${who} asks: ${q.field.label}` : `${who} has a question`,
          actions: nativeActions(p, q), data: { request: str(p.key), ...(p.input && p.input.kind === 'questions' ? { relayed: true } : {}) } });
      }
      case 'status': {
        const s = p.status;
        if (s === 'completed') return make({ ...base, id: `status:${ev.run_id}:${ev.seq}`, kind: 'finished', title: `${who} finished` });
        if (s === 'failed' || s === 'disconnected') return make({ ...base, id: `status:${ev.run_id}:${ev.seq}`, kind: 'failed', title: `${who} stopped with an error`, body: str(p.reason).split('\n')[0].slice(0, 300) });
        if (s === 'interrupted') return make({ ...base, id: `status:${ev.run_id}:${ev.seq}`, kind: 'stopped', title: `${who} was stopped` });
        return undefined;
      }
      // A harness says a limit several ways in a turn (its error, the daemon's reading of it): one
      // Notice per turn (`ctx.turn`, the count of turns the run started).
      case 'error':
        if (!LIMIT.has(p.class)) return undefined;
        return make({ ...base, id: `limit:${ev.run_id}:${ctx.turn || 0}`, kind: 'limit', title: `${who} hit its usage limit`, body: p.resets_text ? `Resets ${p.resets_text}` : '' });
      case 'trouble':
        if (p.kind !== 'limit') return undefined;
        return make({ ...base, id: `limit:${ev.run_id}:${ctx.turn || 0}`, kind: 'limit', title: `${who} hit its usage limit`, body: p.resets_text ? `Resets ${p.resets_text}` : '' });
      // The agent's tool compacted its conversation (each tool's own
      // compaction, shown when it happens): what it reported, nothing more. It waits for nobody.
      case 'context':
        if (p.compacted !== true) return undefined;
        return make({ ...base, id: `compacted:${ev.run_id}:${ev.seq}`, kind: 'compacted', title: compactedTitle(p), resolved: 'done',
          data: { harness: str(p.harness), ...(['auto', 'manual'].includes(p.trigger) ? { trigger: p.trigger } : {}),
            ...(count(p.pre_tokens) ? { pre_tokens: p.pre_tokens } : {}), ...(count(p.post_tokens) ? { post_tokens: p.post_tokens } : {}) } });
      // Route picking sent a task or subtask to a model and account, or found none.
      case 'auto_decision': return routed(ev, ctx);
      // Continuity moved the agent to another account, harness or local model (the switch card).
      case 'account_switch': {
        const to = p.to || {}, from = p.from || {};
        return make({ ...base, id: `switch:${ev.run_id}:${ev.seq}`, kind: 'switched', title: `Switched this agent to ${accountName(to) || 'another account'}`,
          body: p.off ? `${p.off} was turned off` : str(p.why) || 'the account changed', resolved: 'done',
          data: { to: { group: str(to.group), account: str(to.account), harness: str(to.harness) }, from: { group: str(from.group), account: str(from.account) }, reason: str(p.reason), started_on: str(p.started_on) } });
      }
      default: return undefined;
    }
  }

  /**
   * "Conversation compacted (auto) · 180k → 30k tokens": the trigger and the tokens before and
   * after, each only when the tool reported it (Codex reports neither; OpenCode only the trigger).
   */
  function compactedTitle(p) {
    const how = ['auto', 'manual'].includes(p.trigger) ? ` (${p.trigger})` : '';
    const size = count(p.pre_tokens) && count(p.post_tokens) ? ` · ${tokens(p.pre_tokens)} → ${tokens(p.post_tokens)} tokens`
      : count(p.pre_tokens) ? ` · from ${tokens(p.pre_tokens)} tokens` : '';
    return `${LABELS.compacted}${how}${size}`;
  }

  /** A native request that is one question with options (pending-requests.js draws it the same way). */
  function nativeQuestion(p) {
    const fields = (p.input && p.input.kind === 'questions' && p.input.fields) || [];
    const submit = (p.choices || []).find(c => c.effect === 'submit');
    return fields.length === 1 && submit && (fields[0].options || []).length ? { field: fields[0], submit } : undefined;
  }
  /**
   * A native request's answers, as the messages its own card sends (pending-requests.js answer): one
   * per option of a one-question request, else one per choice that needs no fields. A form needs its
   * own card: none.
   */
  function nativeActions(p, q) {
    const native = answer => ({ type: 'nativeAnswer', request_key: str(p.key), revision: p.revision, answer });
    if (q) return q.field.options.map((o, i) => ({ id: `option:${o.key}`, label: `${i + 1}. ${o.label}`, ...(o.description ? { tip: o.description } : {}),
      message: native({ kind: 'choice', choice_key: q.submit.key, fields: { [q.field.key]: { options: [o.key] } } }) }));
    if ((p.choices || []).some(c => c.effect === 'submit')) return [];
    return (p.choices || []).map(c => ({ id: `choice:${c.key}`, label: str(c.label), message: native({ kind: 'choice', choice_key: c.key }) }));
  }

  /** How a settled notice ended, as words for its card ("Allowed"). */
  const ENDED = { allowed: 'Allowed', denied: 'Denied',
    answered: 'Answered', moved: 'Continuity moved it to another account', closed: 'Closed', native_resolved: 'Answered in the agent', cancelled: 'Cancelled by the agent' };
  function endedWords(notice) {
    const r = notice && notice.resolved;
    if (!r || r === 'done') return '';
    const words = ENDED[r] || String(r).replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  /** "Work · ChatGPT B": an account as the switch card names it. */
  function accountName(x) { return [x && x.group, x && x.account].filter(Boolean).join(' · '); }

  /**
   * Route picking's reasons in the owner's words: the one table, protocol/route-reasons.json, which
   * the daemon reads for Overseer's own chat (overseer/session.rs) and test/unit/notice-model.js
   * keeps this copy equal to.
   */
  const ROUTE_WORDS = {
    "reasons": {
      "eligible_task_suitable_default": "the recommended default for this kind of work, with allowance left",
      "cold_start_allowance_unknown": "the recommended default for this kind of work; how much allowance is left is not known yet",
      "cold_start_consumption_unknown": "the recommended default for this kind of work; how much it will use is not known yet",
      "comparable_complete_draw_lower": "it uses the least of your allowance for work like this",
      "no_eligible_route": "no signed-in account fits",
      "estimated_draw_exceeds_allowance": "the work would use more than the allowance left",
      "admission_conflict": "its account is busy",
      "endpoint_recovery_in_progress": "its account is busy"
    },
    "fallback": "the best fit it found",
    "basis": {
      "lowest_rate_in_tier": "the cheapest fit"
    },
    "caveats": {
      "cold_start_allowance_unknown": "how much allowance is left is not known yet",
      "cold_start_consumption_unknown": "how much it will use is not known yet"
    },
    "tiers": {
      "light": "a bounded check",
      "general": "everyday work",
      "frontier": "demanding work"
    },
    "work": {
      "browser_check": "the browser check",
      "routine_edit": "the edit",
      "difficult_diagnosis": "the diagnosis",
      "general": "the subtask"
    }
  };

  /** Why route picking chose (or found nothing): what decided between routes, else its reason. */
  function routeWhy(decision, tier) {
    const basis = ROUTE_WORDS.basis[decision.basis];
    if (basis && decision.selected) {
      const kind = ROUTE_WORDS.tiers[tier], caveat = ROUTE_WORDS.caveats[decision.reason];
      return `${kind ? `${kind}, ` : ''}${basis}${caveat ? `; ${caveat}` : ''}`;
    }
    return ROUTE_WORDS.reasons[decision.reason] || ROUTE_WORDS.fallback;
  }

  /**
   * A route pick (the daemon's `auto_decision`): "Sent the browser check to gpt-6-luna (low) on
   * Personal" for a unit sent to another agent (its trace carries the unit's `requirements`: Auto's
   * dispatch, a Swarm job), "Started this agent on …" for the agent itself, with the reason route
   * picking recorded. `account(profileId)` names the account ({ group, account }) where it is known.
   */
  function routed(ev, ctx = {}) {
    const p = ev.payload || {}, decision = p.decision || {}, input = p.selection_input || {}, work = input.work || {};
    const route = (p.selected_route && typeof p.selected_route === 'object' ? p.selected_route : undefined)
      || (Array.isArray(input.routes) ? input.routes.find(r => r && r.id === decision.selected) : undefined);
    const sent = !!(p.requirements && typeof p.requirements === 'object');
    const what = ROUTE_WORDS.work[work.task_class || (p.requirements || {}).task_class] || ROUTE_WORDS.work.general;
    const on = route && typeof ctx.account === 'function' ? accountName(ctx.account(route.profile_id)) : '';
    const pick = route ? `${str(route.model) || 'a model'} (${str(route.effort) || 'default effort'})${on ? ` on ${on}` : ''}` : '';
    const title = route ? (sent ? `Sent ${what} to ${pick}` : `Started this agent on ${pick}`) : (sent ? `Did not send ${what}` : 'Did not start this agent');
    return make({ run_id: ev.run_id, created_at: time(ev), started_by: ctx.startedBy, id: `routed:${ev.run_id}:${str(ev.seq)}`, kind: 'routed',
      title, body: routeWhy(decision, work.min_tier || (p.requirements || {}).min_tier), resolved: 'done',
      data: { route: route ? { model: str(route.model), effort: str(route.effort), harness: str(route.harness), profile_id: str(route.profile_id) } : null,
        reason: str(decision.reason), basis: str(decision.basis), sent } });
  }

  /** The Notice id an event settles, and how: { id, resolved } or undefined. */
  function resolution(ev) {
    if (!ev) return undefined;
    const p = ev.payload || {};
    if (ev.kind === 'permission_answered') return { id: `permission:${ev.run_id}:${requestOf(p)}`, resolved: p.allow ? 'allowed' : 'denied' };
    if (ev.kind === 'pending_request_changed' && p.lifecycle && p.lifecycle !== 'pending') return { id: `request:${ev.run_id}:${str(p.key)}`, resolved: str(p.lifecycle) };
    return undefined;
  }

  /**
   * Which kinds Overseer's own chat hears about: what waits for the owner or ends
   * the agent's work bubbles; what Continuity handled by itself (a switch, a usage limit it moved
   * past) and the tool's own compaction do not. The one table: protocol/notice-bubbles.json, which the daemon reads
   * (overseer/bubbling.rs) and test/unit/notice-model.js keeps this copy equal to.
   */
  const BUBBLES = {
    permission: true,
    question: true,
    failed: true,
    stopped: true,
    finished: true,
    out_of_usage: true,
    limit: false,
    switched: false,
    // Route picking's picks are the agent's own news: they stay in its chat.
    routed: false,
    compacted: false,
    // An owner's own action that failed is said where they acted.
    problem: false,
  };

  /**
   * Whether a notice also shows in Overseer's own chat: its kind's rule (BUBBLES), and then whose
   * task it is: always for a task Overseer started; for a task the owner started,
   * only once the owner asked Overseer about that agent (`askedAt`: when they first did, or
   * undefined) and only what came after.
   */
  function bubbles(notice, { askedAt } = {}) {
    if (!notice || BUBBLES[notice.kind] !== true) return false;
    if (notice.started_by === 'overseer') return true;
    return Number.isFinite(askedAt) && notice.created_at >= askedAt;
  }

  /**
   * When the owner first asked Overseer about each agent: an owner message in Overseer's session that
   * names the agent's title (whole words, case aside) or its run id. `agents`: [{ id, title }].
   */
  function askedAbout(messages, agents) {
    const out = new Map();
    const owner = (messages || []).filter(m => m && m.source === 'owner' && m.text);
    for (const a of agents || []) {
      const title = str(a.title).trim();
      const named = title.length >= 3 ? new RegExp(`(^|[^\\w])${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\w])`, 'i') : null;
      const m = owner.find(x => (named && named.test(x.text)) || (a.id && x.text.includes(a.id)));
      if (m) out.set(a.id, Number.isFinite(m.ts) ? m.ts : 0);
    }
    return out;
  }

  /** The Mac banner a Notice matches (the daemon's notices.rs kinds): the adapter for AC-240. */
  function macKind(notice) {
    return { permission: 'permission', question: 'question', failed: 'failure', finished: 'finished' }[notice && notice.kind];
  }

  /** The Notice a run waiting on the owner is (its `attention`), for Needs you. */
  function fromAttention(run, ctx = {}) {
    if (!run || run.status !== 'waiting_for_user') return undefined;
    const a = run.attention || {};
    const asks = a.kind === 'permission';
    // A typed request's `tool` is the daemon's "Native <family> request"; its tool's own name is `native_tool`.
    const typed = a.typed_native ? /^Native (\w+) request$/.exec(str(a.tool)) : null;
    const wants = typed ? `Wants to ${permissionFor(typed[1], a.native_tool)}` : `Wants to use ${a.tool || 'a tool'}`;
    return make({ id: `attention:${run.id}:${str(a.request_id)}`, run_id: run.id, kind: asks ? 'permission' : 'question', started_by: ctx.startedBy,
      title: asks ? wants : 'Waiting for your reply', created_at: run.created_ms });
  }

  /** A structured desktop proposal uses the same Notice and answer path as other requests. */
  function desktopProposal(proposal) {
    const actions = proposal.actions || [];
    if (!actions.some(a => a.action === 'open_app')) return undefined;

    const targets = [];
    for (const [index, action] of actions.entries()) {
      if (action.action !== 'open_app') {
        targets.push(str((proposal.lines || [])[index]) || str(action.action));
        continue;
      }
      const desktop = action.desktop || {};
      targets.push(`Application: ${str(desktop.application && desktop.application.value)}`);
      if (desktop.path) targets.push(`${desktop.open_mode === 'unity_project' ? 'Project' : 'Document'}: ${str(desktop.path)}`);
      if (desktop.open_mode === 'unity_project') targets.push('Open as a Unity project');
    }

    const pending = ['open', 'settling', 'answering'].includes(proposal.state);
    const succeeded = ['yes', 'done'].includes(proposal.state) && !['partly', 'not_done'].includes(proposal.outcome);
    const title = pending ? 'Open on this Mac' : succeeded ? 'Desktop launch result' : 'Desktop launch not completed';
    return make({ id: `desktop:${proposal.id}`, kind: pending ? 'permission' : succeeded ? 'finished' : 'failed',
      title, body: targets.join('\n'), created_at: proposal.ts, started_by: 'overseer', resolved: pending ? false : 'done',
      data: { code: true, desktop: true },
      actions: proposal.state === 'open' ? [
        { id: 'run', label: 'Run', primary: true, tip: 'Confirm all actions shown in this proposal', message: { type: 'overseerAnswer', id: proposal.id, yes: true } },
        { id: 'cancel', label: 'Cancel', message: { type: 'overseerAnswer', id: proposal.id, yes: false } },
      ] : [] });
  }

  /** A waiting Notice as the side bar's Needs you row (media/rollup.js). */
  function needsYouItem(notice) {
    return { run_id: notice.run_id, rank: 0, label: notice.kind === 'permission' ? 'Approve' : 'Reply', detail: notice.title, notice };
  }

  /** The notices of a session: newest last, one per id, settled in place. */
  class NoticeList {
    constructor(limit = 300) { this.limit = limit; this.byId = new Map(); }
    add(notice) {
      const old = this.byId.get(notice.id);
      // A notice that arrives again (a replay) keeps its first time and how it ended.
      const merged = old ? { ...notice, created_at: old.created_at, resolved: old.resolved || notice.resolved, data: { ...old.data, ...notice.data } } : notice;
      this.byId.set(notice.id, merged);
      while (this.byId.size > this.limit) this.byId.delete(this.byId.keys().next().value);
      return merged;
    }
    resolve(id, how) {
      const n = this.byId.get(id);
      if (!n || n.resolved) return undefined;
      const done = { ...n, resolved: str(how) || 'done' };
      this.byId.set(id, done);
      return done;
    }
    get(id) { return this.byId.get(id); }
    all() { return [...this.byId.values()].sort((a, b) => a.created_at - b.created_at); }
    forRun(runId) { return this.all().filter(n => n.run_id === runId); }
    waiting() { return this.all().filter(n => !n.resolved && WAITS.has(n.kind)); }
  }

  return { KINDS, LABELS, WAITS, BUBBLES, ROUTE_WORDS, FROM_OVERSEER, make, routed, accountName, endedWords, permissionFor, requestAsks, settledWords, startedBy, fromEvent, resolution, bubbles, askedAbout, macKind, fromAttention, desktopProposal, needsYouItem, NoticeList };
});
