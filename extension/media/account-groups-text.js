// What account groups say, on every Mac surface (AC-308 to AC-319): the status bar switches, the
// pickers' reason, the task label and the names a group may take. Plain functions, no VS Code, so
// the unit tests and the webviews use the same words.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AccountGroupsText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  /** A signed-out account, in the Accounts list's words, on every surface that lists accounts. */
  const NOT_SIGNED_IN = 'Not signed in';
  /** Whether an account uses an API key, billed per use: the daemon says so where its plan would be. */
  function usesApiKey(account) { return account?.account?.plan === 'API key'; }
  /** The account preselected when the owner has picked none: signed in first. Never one that uses
   *  an API key, which only the owner picks. */
  function firstChoice(accounts) {
    const choosable = (accounts || []).filter(a => !usesApiKey(a));
    return choosable.find(a => a.signedIn) || choosable[0];
  }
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
  /** The two answers to "New tasks can use" (AC-326), the default first. */
  function newTasksChoices() {
    return [
      { value: 'start_group', label: 'Only the group a task starts in', detail: 'A task started on a Work account stays on Work accounts. You can allow more for one task from its account menu.' },
      { value: 'all_on', label: 'Every group that is on', detail: 'A task may move to an account in any group that is on. Turning a group off still keeps everything out of it.' },
    ];
  }
  /** The question asked once when the second group is made (AC-326), in the owner's words: two
   *  choices, each with what it means; Yes is chosen first. */
  function newTasksQuestion() {
    return { text: 'Should your tasks use all available groups?', yes: 'Yes', no: 'No', detail: 'Yes: new tasks may use every group that is on. No: a task uses only the group it starts in.',
      options: [
        { value: 'all_on', label: 'Yes', hint: 'New tasks may use every group that is on.' },
        { value: 'start_group', label: 'No', hint: 'A task uses only the group it starts in.' },
      ] };
  }
  const PROVIDER_SHORT = { openai: 'ChatGPT', anthropic: 'Claude', local: 'OpenCode', google: 'Gemini' };
  const PROVIDERS = [{ id: 'openai', label: 'OpenAI / ChatGPT', available: true }, { id: 'anthropic', label: 'Anthropic / Claude', available: true }, { id: 'local', label: 'OpenCode (local models)', available: true }];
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
   * is off. `check` is 'switch' (a group's or account's own on/off) or 'allowed' (whether the task
   * may use it, with `allowed(row)` and `fixed(row)`); `pick(account)` says whether an account can
   * be picked and whether it is the one the button picks; `detail(account)` its status words.
   */
  function treeRows(rows, { check = 'switch', allowed, fixed, pick, detail } = {}) {
    const conv = r => {
      const kids = (r.children || []).map(conv);
      if (r.kind === 'group') {
        const g = r.group;
        const box = check === 'allowed' ? { checked: !!allowed(r), disabled: !g.enabled || !!(fixed && fixed(r)), label: `${g.name}: this agent may use it` } : { checked: !!g.enabled, label: `${g.name}: turn ${g.enabled ? 'off' : 'on'}` };
        return { id: r.id, kind: 'group', label: r.label, icon: 'folder-opened', dim: !g.enabled, check: box, children: kids, data: { group: g.id } };
      }
      if (r.kind === 'provider') return { id: r.id, kind: 'provider', label: r.label, icon: r.icon, description: r.description || '', children: kids };
      if (r.kind === 'account') {
        const a = r.account, p = pick ? pick(a, r) : {};
        const ownOff = a.enabled === false, groupOff = !r.group.enabled;
        const words = [ownOff ? '' : (detail ? detail(a) : a.detail || ''), !ownOff && groupOff ? `${r.group.name} is off` : ''].filter(Boolean).join(' · ');
        const usable = !ownOff && !groupOff && !p.blocked;
        const box = check === 'allowed' ? { checked: !!allowed(r), disabled: groupOff || !!(fixed && fixed(r)), label: `${a.name}: this agent may use it` } : { checked: !ownOff, label: `${a.name}: turn ${ownOff ? 'on' : 'off'}` };
        // Its plan chip and gray email, as the Accounts side bar draws them.
        return { id: r.id, kind: 'account', label: r.label, plan: a.account?.plan || '', email: a.account?.email || '', icon: usable ? 'account' : 'circle-slash', dim: !usable || !!p.dim,
          description: words, title: [r.label + (a.tip ? ` (${a.tip.replace(/^./, c => c.toLowerCase())})` : ''), ownOff ? 'Turned off: it can\'t be used now' : groupOff ? `${r.group.name} is off: it can't be used now` : words].filter(Boolean).join(' — '),
          check: box, pickable: !!p.pickable, selected: !!p.selected, data: { account: a.id, harness: a.harness } };
      }
      return null;
    };
    return rows.map(conv).filter(Boolean);
  }
  /**
   * The limit card's one button and its select, from the daemon's `choices`:
   * `next` is the account Continuity's own path picks in the task's allowed set; `rows` is that set
   * as the one accounts tree draws it, each account pickable only when it is on, signed in and not
   * the one that hit its limit; `why` is the line shown instead of the button when none is on.
   */
  function limitChoices(choices, style) {
    if (!choices) return undefined;
    const n = choices.next;
    // With an allowed account available: the task's allowed set only (AC-313). With none available: every
    // signed-in account, those outside the task's groups too; picking one allows it for the task.
    const wide = !n;
    const all = (choices.accounts || []).filter(a => wide || !a.outside);
    const grouped = wide ? (choices.groups || []).length > 1 : choices.grouped;
    const groups = (choices.groups || []).filter(g => wide ? all.some(a => a.group_id === g.id) : g.allowed !== false)
      .map(g => ({ ...g, accounts: all.filter(a => a.group_id === g.id).map(a => a.id) }));
    // An account that is off is never read (AC-324): only why it can't be used shows.
    const groupOff = a => (choices.groups || []).some(g => g.id === a.group_id && g.enabled === false);
    const accounts = all.map(a => ({ ...a, detail: a.why ? a.why : a.current ? 'reached its usage limit' : a.enabled === false || groupOff(a) ? '' : !a.installed ? 'not installed' : !a.signed_in ? NOT_SIGNED_IN : a.outside ? 'not allowed yet' : '' }));
    const shape = tree({ groups, accounts, style, adds: false, grouped: !!grouped });
    const rows = treeRows(shape, { check: 'switch', pick: (a, r) => ({ pickable: !r.off && !a.current && a.installed !== false && !!a.signed_in, selected: !!a.next, blocked: a.current || a.installed === false || !a.signed_in }) });
    const label = n ? `Continue on ${grouped && n.group ? `${n.group} · ${n.account}` : n.account}` : '';
    const free = accounts.filter(a => !a.current && a.enabled !== false && !groupOff(a) && a.installed !== false && a.signed_in);
    const current = (choices.accounts || []).find(a => a.current);
    // The groups the task may not use yet, for "Allow another group".
    const more = (choices.groups || []).filter(g => g.allowed === false).map(g => ({ id: g.id, name: g.name, enabled: g.enabled !== false }));
    return { rows, next: n, label, why: n ? '' : (choices.why || 'No other account this agent may use is on.'), free: free.length, current: current ? (current.words || current.name) : '', groups: more,
      outside: id => !!(choices.accounts || []).find(a => a.id === id && a.outside) };
  }
  /**
   * The one limit card's words when no allowed account is available: what it says,
   * when the limit resets, and its four choices, waiting for the reset first (the default).
   */
  function noneFreeWords({ account, resetClock, retryClock, free, groups, scheduled }) {
    return {
      title: 'No allowed account is available',
      text: `${account ? `${account} reached its usage limit` : 'This agent\'s account reached its usage limit'}, and no other account it may use is available.`,
      wait: { label: 'Wait for the reset', hint: scheduled ? (retryClock ? `Overseer retries at ${retryClock}` : 'Overseer retries when it resets') : resetClock ? `Retry at ${resetClock}` : 'Retry later from here', selected: !!scheduled },
      now: { label: 'Run it now on another account', hint: free ? `${free} signed-in account${free === 1 ? '' : 's'}; picking one allows it for this agent` : 'No other account is signed in', disabled: !free },
      group: { label: 'Allow another group', hint: groups.length ? groups.map(g => g.name).join(', ') : 'This agent may use every group', disabled: !groups.length },
      local: { label: 'Use a local model', hint: 'On this computer, with Ollama' },
    };
  }
  /**
   * An agent's account switcher (AC-315, AC-322, AC-326), from its account menu
   * (run-feed.js accountMenuFor): "Switch to", the task's allowed set only, off accounts dimmed with
   * why, picking one moves the task there; and "This agent may use", every group and account with a
   * checkbox for whether the task may use it (a group's checkbox takes the whole group; its starting
   * group can't be left out).
   */
  function switcherRows(menu, style) {
    const groups = (menu.groups || []).map(g => ({ ...g, accounts: (menu.accounts || []).filter(a => a.group_id === g.id).map(a => a.id) }));
    const allowedGroups = menu.taskGroups || groups.map(g => g.id);
    const narrowed = menu.taskAccounts;
    const inSet = a => (!a.group_id || allowedGroups.includes(a.group_id)) && (!narrowed || narrowed.includes(a.id));
    const accounts = (menu.accounts || []).map(a => ({ ...a, name: a.short || a.name, provider: a.provider || 'openai', detail: a.current ? 'runs on it now' : (a.usable || a.enabled === false || /is off$|^Off$/.test(a.why || '')) ? '' : (a.why || '') }));
    const grouped = groups.length > 1;
    const switchShape = tree({ groups: groups.filter(g => allowedGroups.includes(g.id)).map(g => ({ ...g, accounts: g.accounts.filter(id => inSet(accounts.find(a => a.id === id) || {})) })),
      accounts: accounts.filter(inSet), style, adds: false, grouped });
    const switchTo = treeRows(switchShape, { check: 'switch', pick: (a, r) => ({ pickable: !r.off && !a.current && a.usable !== false, selected: !!a.current, blocked: a.usable === false && !r.off }) });
    const allShape = tree({ groups, accounts, style, adds: false, grouped });
    const mayUse = treeRows(allShape, { check: 'allowed',
      allowed: r => r.kind === 'group' ? allowedGroups.includes(r.group.id) : inSet(r.account),
      fixed: r => r.kind === 'group' ? r.group.id === menu.startGroup : !!r.account.started });
    return { switchTo, mayUse, allowedGroups, narrowed, inSetIds: accounts.filter(inSet).map(a => a.id) };
  }
  return { NOT_SIGNED_IN, usesApiKey, firstChoice, tree, treeRows, switcherRows, accountDescription, limitChoices, noneFreeWords, PROVIDER_SHORT, newTasksQuestion, newTasksChoices, shown, prefixed, startedOn, useLabel, useMenuRows, moveConfirm, statusItem, statusLine, unusable, groupOf, taskLabel, nameProblem, notDeletable, nothingUsable };
});
