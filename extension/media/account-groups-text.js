// What account groups say, on every Mac surface (AC-308 to AC-319): the status bar switches, the
// pickers' reason, the task label and the names a group may take. Plain functions, no VS Code, so
// the unit tests and the webviews use the same words.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AccountGroupsText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  /** A signed-out account, in the Accounts list's words, on every surface that lists accounts. */
  const NOT_SIGNED_IN = 'Not signed in';
  /** Only show the login type. A previous subscription's details do not describe API billing. */
  function billingLabel(status) {
    if (!status?.manual_only) return '';
    if (status.method === 'api-key') return 'API key';
    if (status.method === 'console') return 'Claude Console';
    return 'External billing';
  }
  /** The account an agent runs on now, on its row in the agent's account picker. */
  const THIS_AGENTS_ACCOUNT = 'This agent\'s account';
  /** One status bar item per group: together they read "Personal · Work off" (AC-317). */
  function statusItem(group, first) {
    const state = group.enabled ? 'on' : 'off';
    return {
      text: `${first ? '$(organization) ' : '· '}${group.name}${group.enabled ? '' : ' off'}`,
      tooltip: `${group.name} is ${state}. Click to turn it ${group.enabled ? 'off' : 'on'}.`,
      label: `${group.name} accounts, ${state}. Activate to turn ${group.enabled ? 'off' : 'on'}.`,
    };
  }
  /** The whole line, for a surface that shows it as one: "Personal · Work off". */
  function statusLine(groups) {
    return (groups || []).map(g => `${g.name}${g.enabled ? '' : ' off'}`).join(' · ');
  }
  /** Why a picker's account can't be chosen (AC-313), or nothing. */
  function unusable(groups, accountId) {
    const g = groupOf(groups, accountId);
    return g && !g.enabled ? `${g.name} is off` : '';
  }
  function groupOf(groups, accountId) {
    groups = groups || [];
    return groups.find(g => (g.accounts || []).includes(accountId)) || groups.find(g => g.id === 'personal');
  }
  /** "<Group> · <Account>" for a task (AC-318): the account it runs on now. */
  function taskLabel(task) {
    return task?.account?.label || task?.started_on?.label || '';
  }
  function nameProblem(value, groups, except) {
    const name = String(value || '').trim();
    if (!name) return 'A group needs a name';
    if (name.length > 40) return 'At most 40 characters';
    if ((groups || []).some(g => g.id !== except && g.name.toLowerCase() === name.toLowerCase())) return `There is already a group called ${name}`;
    return undefined;
  }
  function notDeletable(group) {
    if (group.id === 'personal') return `${group.name} is where new accounts go; it can't be deleted.`;
    const n = (group.accounts || []).length;
    return `${group.name} still has ${n} account${n === 1 ? '' : 's'}; move ${n === 1 ? 'it' : 'them'} to another group first.`;
  }
  /** New Task with nothing usable for a harness (AC-316). */
  function nothingUsable(harnessName, offGroups) {
    const names = [...new Set(offGroups)].join(' and ');
    return `Every ${harnessName} account is in ${names}, which ${offGroups.length > 1 ? 'are' : 'is'} off. Turn ${offGroups.length > 1 ? 'one' : 'it'} on in Accounts to start.`;
  }
  /** The group word shows only once there is more than Personal. */
  function shown(groups) { return (groups || []).length > 1; }
  /** "Work · ChatGPT A" when groups are shown, else the account alone. */
  function prefixed(groups, group, text) { return shown(groups) && group ? `${group} · ${text}` : text; }
  /** "Started on Work · ChatGPT A", for a tooltip and the switch line (AC-318). */
  function startedOn(task) {
    const s = task && task.started_on;
    return s && s.label ? `Started on ${s.label}` : '';
  }
  /**
   * The "Use" dropdown's label (AC-326), short, never several names: "Any account"
   * when everything usable is checked; the group's name for one group; "N groups" for several; the
   * account's label for one single account; "N accounts" for several; "No account" when nothing
   * usable is checked. `accounts` names the single accounts ({ id, name }).
   */
  function useLabel(groups, accounts) {
    const on = (groups || []).filter(g => g.enabled);
    const checked = on.filter(g => g.overseer_use);
    const singles = on.flatMap(g => g.overseer_use ? [] : (g.overseer_use_accounts || []));
    if (!checked.length && !singles.length) return 'No account';
    if (checked.length === on.length && !singles.length) return 'Any account';
    if (!singles.length) return checked.length === 1 ? checked[0].name : `${checked.length} groups`;
    if (!checked.length) return singles.length === 1 ? (((accounts || []).find(a => a.id === singles[0]) || {}).name || '1 account') : `${singles.length} accounts`;
    return `${checked.length} group${checked.length === 1 ? '' : 's'} + ${singles.length} account${singles.length === 1 ? '' : 's'}`;
  }
  /** The rows of the "Use" menu (AC-321, AC-326), without their actions. An account that is off is
   *  an unchecked box with no word beside it; only another reason is said. Off is
   *  read from the group's own listing (`accounts_off`), the same snapshot as its checks, so the menu
   *  never ticks an account the daemon already turned off while the account list is still being read. */
  function useMenuRows(groups, accounts) {
    const rows = [];
    for (const g of groups || []) {
      rows.push({ id: `composer-use-${g.id}`, group: g.id, label: g.name, checked: !!(g.enabled && g.overseer_use), disabled: !g.enabled, hint: g.enabled ? undefined : 'off', why: g.enabled ? undefined : `${g.name} is off` });
      if (!g.enabled) continue;
      for (const id of g.accounts || []) {
        const a = (accounts || []).find(x => x.id === id); if (!a) continue;
        const whole = !!g.overseer_use, single = (g.overseer_use_accounts || []).includes(id);
        const ownOff = (g.accounts_off || []).includes(id) || (a.usable === false && (!a.unusable || /^off$/i.test(a.unusable)));
        const otherReason = !ownOff && a.usable === false ? a.unusable : undefined;
        // The same row as the Accounts list: label, plan chip, then the email, or that it is signed out.
        // Only once its sign-in has been read: before that, nothing is said about it.
        const hint = otherReason || (a.signedInKnown && a.installed === false ? 'not installed' : undefined);
        const email = a.account?.email || (!hint && a.signedInKnown && !a.signedIn ? NOT_SIGNED_IN : '');
        rows.push({ id: `composer-use-account-${id}`, account: id, tail: { plan: a.account?.plan || '', email }, label: a.name, indent: true, checked: !ownOff && (whole || single), disabled: whole || ownOff || a.usable === false, hint, why: ownOff ? `${a.name} is turned off` : undefined });
      }
    }
    return rows;
  }
  /** Moving out of a group that is off makes the account usable again: the confirm's words (AC-324). */
  function moveConfirm(from, to, name) {
    if (!from || from.enabled || !to || !to.enabled) return undefined;
    return { text: `${name} is in ${from.name}, which is off. Moving it to ${to.name} lets Overseer and your agents use it again.`, yes: `Move to ${to.name}` };
  }
  const PROVIDER_SHORT = { openai: 'ChatGPT', anthropic: 'Claude', local: 'OpenCode', antigravity: 'Antigravity' };
  const PROVIDERS = [{ id: 'openai', label: 'OpenAI', available: true }, { id: 'anthropic', label: 'Anthropic', available: true }, { id: 'local', label: 'Local models', available: true }];
  /** The Add account list: one line per provider, its tool in gray ("Codex", or "Codex · not installed"). */
  function addAccountRows(providers, toolName) {
    return (providers || []).map(provider => {
      const tool = toolName((provider.harnesses || [])[0]);
      const description = provider.available ? tool : `${tool} · not installed`;
      return { label: provider.label, description, provider };
    });
  }
  /**
   * The Accounts section's tree (AC-310) as plain rows, for the Accounts view and for every select
   * drawn like it (the limit card's), so the two can't drift: groups at the top,
   * each with its providers, each provider with that group's accounts. While Personal is the only
   * group its row is not drawn. 'short' lists only the providers that have
   * accounts in the group (and one "Add account" row when `adds`); 'full' lists every available
   * provider. An account's `off` says why it can't be used: its own switch ("off") or its group's
   * ("Work is off"). Accounts carry `group_id`, or are found in the groups' listings.
   */
  function tree({ groups, accounts, providers, style, adds, grouped } = {}) {
    groups = groups && groups.length ? groups : [{ id: 'personal', name: 'Personal', enabled: true, accounts: [] }];
    accounts = accounts || []; providers = providers || PROVIDERS;
    // A select of some groups only still draws them once the owner has more than Personal.
    const many = grouped === undefined ? groups.length > 1 : !!grouped;
    const inGroup = (a, g) => (a.group_id || (groupOf(groups, a.id) || {}).id) === g.id;
    const accountRow = (a, g) => ({ kind: 'account', id: 'profile:' + a.id, account: a, group: g, label: a.name,
      off: a.enabled === false ? 'off' : !g.enabled ? `${g.name} is off` : '' });
    const providerRows = g => {
      const rows = providers.filter(pr => pr.available || accounts.some(a => a.provider === pr.id)).map(pr => {
        const mine = accounts.filter(a => a.provider === pr.id && inGroup(a, g));
        if (style !== 'full' && !mine.length) return undefined;
        return { kind: 'provider', id: many ? `provider:${g.id}:${pr.id}` : 'provider:' + pr.id, provider: pr, group: g, label: PROVIDER_SHORT[pr.id] || pr.label,
          icon: pr.available ? 'account' : 'circle-slash',
          description: pr.available ? (mine.length || !many ? '' : 'no accounts') : 'unavailable', expanded: mine.length > 0, children: mine.map(a => accountRow(a, g)) };
      }).filter(Boolean);
      if (adds && style !== 'full') rows.push({ kind: 'add-account', id: `account-add:${g.id}`, group: g, label: 'Add account', icon: 'person-add', children: [] });
      return rows;
    };
    const addGroup = { kind: 'add-group', id: 'group-add', label: 'Add group', icon: 'add', children: [] };
    if (!many) return [...providerRows(groups[0]), ...(adds ? [addGroup] : [])];
    return [...groups.map(g => ({ kind: 'group', id: 'group:' + g.id, group: g, label: g.name, icon: g.enabled ? 'folder-opened' : 'circle-slash', dim: !g.enabled,
      description: g.enabled ? 'on' : 'off', expanded: true, children: providerRows(g) })), ...(adds ? [addGroup] : [])];
  }
  /** An account row's dim words in that tree: its status, and why it can't be used when it can't. */
  function accountDescription(detail, row) {
    if (row.off === 'off') return 'off';
    if (row.off) return detail ? `${detail} · ${row.off}` : row.off;
    return detail || '';
  }
  /**
   * The shared tree's rows as the one accounts tree draws them (media/account-tree.js), for a
   * select (the limit card, an agent's switcher): each group and account with its checkbox, its
   * icon, and only the words a checkbox can't say: "signed
   * out", "not installed", "reached its usage limit", and "Work is off" on an account whose group
   * is off. A checkbox is the group's or the account's own on/off; `pick(account)` says whether an
   * account can be picked and whether it is the one the button picks; `detail(account)` its status
   * words; `offWord` is said on an account that is turned off (nothing by default), after
   * `ownWord(account)` when it has one (the agent's own account).
   */
  /** The usage an account row shows, in the Accounts side bar and an agent's picker alike: what its
   *  harness reported while it is signed in and on, else that none was; nothing while off or signed out. */
  function rowUsage({ signedIn, off, usage }) {
    if (!signedIn || off) return undefined;
    return usage && usage.reported ? usage : { reported: false };
  }
  function treeRows(rows, { pick, detail, offWord = '', ownWord } = {}) {
    const conv = r => {
      const kids = (r.children || []).map(conv);
      if (r.kind === 'group') {
        const g = r.group;
        const box = { checked: !!g.enabled, label: `${g.name}: turn ${g.enabled ? 'off' : 'on'}` };
        return { id: r.id, kind: 'group', label: r.label, icon: 'folder-opened', dim: !g.enabled, check: box, children: kids, data: { group: g.id } };
      }
      if (r.kind === 'provider') return { id: r.id, kind: 'provider', label: r.label, icon: r.icon, description: r.description || '', children: kids };
      if (r.kind === 'account') {
        const a = r.account, p = pick ? pick(a, r) : {};
        const ownOff = a.enabled === false, groupOff = !r.group.enabled;
        const offWords = [ownWord && offWord ? ownWord(a) : '', offWord].filter(Boolean).join(' · ');
        const words = [ownOff ? offWords : (detail ? detail(a) : a.detail || ''), !ownOff && groupOff ? `${r.group.name} is off` : ''].filter(Boolean).join(' · ');
        const usable = !ownOff && !groupOff && !p.blocked;
        const box = { checked: !ownOff, label: `${a.name}: turn ${ownOff ? 'on' : 'off'}` };
        // A list that carries usage draws it under the name, as the Accounts side bar does.
        const usage = 'usage' in a ? rowUsage({ signedIn: a.signedIn, off: ownOff || groupOff, usage: a.usage }) : undefined;
        // Its plan chip and gray email, as the Accounts side bar draws them.
        return { id: r.id, kind: 'account', label: r.label, plan: a.account?.plan || '', email: a.account?.email || '', ...(usage ? { usage } : {}), icon: usable ? 'account' : 'circle-slash', dim: !usable || !!p.dim,
          description: words, title: [r.label + (a.tip ? ` (${a.tip.replace(/^./, c => c.toLowerCase())})` : ''), ownOff ? 'Turned off: it can\'t be used now' : groupOff ? `${r.group.name} is off: it can't be used now` : words].filter(Boolean).join(' — '),
          check: box, pickable: !!p.pickable, selected: !!p.selected, data: { account: a.id, harness: a.harness } };
      }
      return null;
    };
    return rows.map(conv).filter(Boolean);
  }
  /**
   * The limit card's one button and its select, from the daemon's `choices`:
   * `next` is the account Continuity's own path picks; `rows` is every account as the one accounts
   * tree draws it, each account pickable only when it is on, signed in and not the one that hit
   * its limit; `why` is the line shown instead of the button when none is on.
   */
  function limitChoices(choices, style) {
    if (!choices) return undefined;
    const n = choices.next;
    const all = choices.accounts || [];
    const grouped = choices.grouped;
    const groups = (choices.groups || []).map(g => ({ ...g, accounts: all.filter(a => a.group_id === g.id).map(a => a.id) }));
    // An account that is off is never read (AC-324): only why it can't be used shows.
    const groupOff = a => (choices.groups || []).some(g => g.id === a.group_id && g.enabled === false);
    const accounts = all.map(a => ({ ...a, detail: a.why ? a.why : a.current ? 'reached its usage limit' : a.enabled === false || groupOff(a) ? '' : !a.installed ? 'not installed' : !a.signed_in ? NOT_SIGNED_IN : '' }));
    const shape = tree({ groups, accounts, style, adds: false, grouped: !!grouped });
    const rows = treeRows(shape, { pick: (a, r) => ({ pickable: !r.off && !a.current && a.installed !== false && !!a.signed_in, selected: !!a.next, blocked: a.current || a.installed === false || !a.signed_in }) });
    const label = n ? `Continue on ${grouped && n.group ? `${n.group} · ${n.account}` : n.account}` : '';
    const free = accounts.filter(a => !a.current && a.enabled !== false && !groupOff(a) && a.installed !== false && a.signed_in);
    const current = all.find(a => a.current);
    return { rows, next: n, label, why: n ? '' : (choices.why || 'No other account can take this agent right now.'), free: free.length, current: current ? (current.words || current.name) : '' };
  }
  /**
   * The one limit card's words when Overseer has no account to send the agent on to by itself:
   * what it says, and its choices, waiting for the reset first (the default). `helped`: the
   * daemon's none-usable words follow, so the line stops at the limit.
   */
  function noneFreeWords({ account, resetClock, retryClock, free, scheduled, helped }) {
    const who = account || 'This agent\'s account';
    const alone = !free && !helped;
    return {
      title: 'Usage limit reached',
      text: `${who} reached its usage limit${alone ? ', and no other account can take this agent right now' : ''}.`,
      wait: { label: 'Wait for the reset', hint: scheduled ? (retryClock ? `Overseer retries at ${retryClock}` : 'Overseer retries when it resets') : resetClock ? `Retry at ${resetClock}` : 'Retry later from here', selected: !!scheduled },
      // Offered only when an account can take the agent now.
      now: free ? { label: 'Run it now on another account', hint: `${free} signed-in account${free === 1 ? '' : 's'}` } : undefined,
      local: { label: 'Use a local model', hint: 'On this computer, with Ollama' },
    };
  }
  /**
   * No account can take an agent (the daemon's `none_usable`): its words, and one button for each
   * thing the owner can do about it (turn a group or an account on, sign in).
   */
  function noneUsable(none) {
    if (!none || typeof none !== 'object') return undefined;
    const known = { turn_on_group: 'group', turn_on_account: 'account', sign_in: 'sign_in' };
    const fixes = (Array.isArray(none.fixes) ? none.fixes : [])
      .filter(f => f && known[f.fix] && f.name && (f.group_id || f.profile_id))
      .map(f => ({ kind: known[f.fix], id: String(f.group_id || f.profile_id), label: f.fix === 'sign_in' ? `Sign in to ${f.name}` : `Turn on ${f.name}` }));
    return { words: String(none.words || 'No other account can take this agent right now.'), fixes };
  }
  /** The agent's account picker's heading, and the hint on the one account it can't lose. */
  const PICKER_HEAD = 'Accounts this agent may use';
  const LAST_ACCOUNT = 'An agent needs at least one account';
  /**
   * An agent's account picker, from its account menu (run-feed.js accountMenuFor): every group and
   * account, each checkbox this agent's own (`menu.allowed`, every account while it is null), never
   * the global switches. An account that can't be used anyway says why and its box is disabled;
   * so is the last ticked one it can use. A row's click flips its box.
   */
  function switcherRows(menu, style) {
    const listed = menu.accounts || [];
    const groups = (menu.groups || []).map(g => ({ ...g, accounts: listed.filter(a => a.group_id === g.id).map(a => a.id) }));
    const offReason = why => /is off$|^off$/i.test(why || '');
    const ticked = id => !Array.isArray(menu.allowed) || menu.allowed.includes(id);
    const groupOn = a => !(menu.groups || []).some(g => g.id === a.group_id && g.enabled === false);
    const usable = a => a.enabled !== false && groupOn(a) && !a.why;
    const live = listed.filter(a => usable(a) && ticked(a.id));
    const last = live.length === 1 ? live[0].id : '';
    const accounts = listed.map(a => {
      const other = offReason(a.why) ? '' : (a.why || '');
      const leaving = a.current && !ticked(a.id) ? 'moves at its next turn' : '';
      const detail = [a.current ? THIS_AGENTS_ACCOUNT : '', other, leaving].filter(Boolean).join(' · ');
      return { ...a, name: a.short || a.name, provider: a.provider || 'openai', other, detail };
    });
    const shape = tree({ groups, accounts, style, adds: false, grouped: groups.length > 1 });
    const rows = treeRows(shape, { offWord: 'Turned off', ownWord: a => (a.current ? THIS_AGENTS_ACCOUNT : ''), pick: a => ({ blocked: !!a.other }) });
    const byId = new Map(listed.map(a => [a.id, a]));
    const own = r => {
      if (r.kind === 'account') {
        const a = byId.get(r.data.account), can = !!a && usable(a), on = can && ticked(a.id);
        r.check = { checked: on, disabled: !can || a.id === last, label: a && a.id === last ? LAST_ACCOUNT : `${r.label}: ${on ? 'stop this agent using it' : 'let this agent use it'}` };
        if (a && a.id === last) r.description = [r.description, LAST_ACCOUNT].filter(Boolean).join(' · ');
      } else if (r.kind === 'group') {
        const mine = listed.filter(a => a.group_id === r.data.group && usable(a));
        const on = mine.length > 0 && mine.every(a => ticked(a.id));
        const all = on && live.every(a => a.group_id === r.data.group);
        r.check = { checked: on, disabled: !mine.length || all, label: all ? LAST_ACCOUNT : `${r.label}: ${on ? 'stop this agent using its accounts' : 'let this agent use its accounts'}` };
      }
      (r.children || []).forEach(own);
      return r;
    };
    return rows.map(own);
  }
  /** The menu after the owner ticked or unticked an account or a group, before the daemon answers. */
  function allowedAfter(menu, kind, id, allowed) {
    const all = (menu.accounts || []).map(a => a.id);
    const picked = kind === 'group' ? (menu.accounts || []).filter(a => a.group_id === id).map(a => a.id) : [id];
    const now = Array.isArray(menu.allowed) ? menu.allowed : all;
    return { ...menu, allowed: allowed ? [...new Set([...now, ...picked])] : now.filter(a => !picked.includes(a)) };
  }
  /** Why the daemon refused a tick, in plain words from its typed refusal, never its own text. */
  function allowRefusal(error) {
    switch (error && error.code) {
      case 'agent_needs_an_account': return LAST_ACCOUNT;
      case 'account_unavailable': return 'That account was removed from Overseer';
      default: return 'Overseer could not change this agent\'s accounts';
    }
  }
  return { NOT_SIGNED_IN, billingLabel, addAccountRows, tree, treeRows, rowUsage, switcherRows, allowedAfter, allowRefusal, PICKER_HEAD, LAST_ACCOUNT, accountDescription, limitChoices, noneFreeWords, noneUsable, PROVIDER_SHORT, shown, prefixed, startedOn, useLabel, useMenuRows, moveConfirm, statusItem, statusLine, unusable, groupOf, taskLabel, nameProblem, notDeletable, nothingUsable };
});
