// New-agent composer (AC-59): shown in the middle of the dashboard when no agent is selected.
// Type the task; agent/account/model share one picker, with separate project and workspace chips and
// remembered defaults; Enter starts it. Problems (untrusted workspace, signed-out account, harness
// not installed) appear inline with their fix. The full New Task form stays one click away.
(function () {
  const ui = window.OverseerUI, el = ui.el;
  const WS = window.OverseerWorkspaceChoice;
  // A file such as @overseer.js must never redirect a direct task to another account.
  const OVERSEER_ADDRESS = /^\s*@overseer(?:\s+|$)/i;
  /**
   * The repository picker's fuzzy match (AC-260): 0 when the letters of `q` are not all in `text`
   * in order, otherwise a score that ranks a prefix, then a contiguous run, then letters at word
   * starts, above scattered letters. Case does not matter; an empty query matches everything.
   */
  function fuzzy(q, text) {
    q = String(q || '').toLowerCase(); const t = String(text || '').toLowerCase();
    if (!q) return 1;
    let score = 1, from = 0, last = -2;
    for (const ch of q) {
      const at = t.indexOf(ch, from);
      if (at < 0) return 0;
      if (at === last + 1) score += 2;
      if (at === 0 || /[-_./\s]/.test(t[at - 1])) score += 3;
      last = at; from = at + 1;
    }
    if (t.startsWith(q)) score += 10; else if (t.includes(q)) score += 5;
    return score;
  }


  function create(host, { post, agents = () => [], draft = '', draftAccount, agentMentions = [], recovery, onDraft = () => {}, targetState, onTarget = () => {} }) {
    // AC-236: home talks to Overseer first. `remembered` is the owner's choice (overseer.home.sendTo);
    // New Agent sends one task straight to a new agent without changing it.
    let selectedBilling; // This window's explicit choice never comes from a saved draft.
    let data, form = {}, starting = false, requested = false, remembered = 'overseer', target = 'overseer', explicit = false;
    // A restored draft keeps its destination; legacy drafts use the first configured default.
    let targetInitialized = !!targetState && ['agent', 'overseer'].includes(targetState.target) && typeof targetState.explicit === 'boolean';
    if (targetInitialized) { target = targetState.target; explicit = targetState.explicit; }
    let savedTarget, restoredAgent;
    if (draft && (!targetInitialized || target === 'agent')) {
      if (targetInitialized && typeof targetState.repo === 'string') form.repo = targetState.repo;
      restoreAgent(targetInitialized && targetState.agent);
    }
    // AC-259: what was just sent, while the field says so ({ phase: 'sending' | 'started', text }).
    let sent = null, sentTimer = 0;
    // A one-line note from the host ("the grid has nothing to show…") stays until the owner types or sends.
    let info = '', infoError = false;
    const showInfo = () => { note.className = 'composer-note' + (infoError ? ' error' : ''); note.replaceChildren(ui.icon(infoError ? 'error' : 'info', 'sm'), el('span', null, info)); };
    const PLACEHOLDER = 'Send off a task';
    const TO_OVERSEER = 'Tell Overseer what to do, or ask what is going on';
    const wrap = el('div', 'composer-view');
    const hero = el('div', 'composer-hero');
    // Overseer's mark in full colour (AC-142) and a short question.
    const mark = ui.mark('xl hero-mark', 'Overseer');
    const h = el('h1', 'hero-title', "What's next?");
    // The one-line hint of what to ask (AC-236), while the conversation is empty.
    const hint = el('p', 'composer-hint', 'Ask what your agents are doing, or say what to build: Overseer starts, steers and answers.'); hint.id = 'composer-hint';
    const box = el('div', 'composer big');
    const task = el('textarea'); task.id = 'task'; ui.guardFocus(task, box); task.rows = 3; task.placeholder = 'Send off a task'; task.setAttribute('aria-label', 'Task for the new agent'); task.value = typeof draft === 'string' ? draft : '';
    // A layout command can finish before Electron returns keyboard ownership.
    // Passive open/target messages must never pull focus from a native picker.
    // Keep one event-driven request, cancelled by newer input or a hidden page.
    let pendingFocus;
    function finishFocus() {
      if (!pendingFocus) return;
      if (!host.isConnected || host.hidden || task.disabled) { pendingFocus = undefined; return; }
      if (!document.hasFocus()) return;
      // Text the owner selected in the chat keeps focus, so copying it works.
      const sel = document.getSelection();
      if (sel && !sel.isCollapsed && !task.contains(sel.anchorNode) && sel.anchorNode !== task.parentNode) { pendingFocus = undefined; return; }
      const allowed = [document.body, task, ...(pendingFocus.explicit ? [pendingFocus.previous] : [])];
      const active = document.activeElement;
      pendingFocus = undefined;
      if (allowed.includes(active)) task.focus();
    }
    function requestFocus(explicit = false) {
      // A repeated layout update must not downgrade a pending New Agent command.
      if (explicit || !pendingFocus?.explicit) pendingFocus = { explicit, previous: document.activeElement };
      requestAnimationFrame(finishFocus);
    }
    window.addEventListener('focus', () => { if (pendingFocus) requestAnimationFrame(finishFocus); });
    for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, () => { pendingFocus = undefined; }, true);
    const generic = el('div', 'generic-fields'); generic.hidden = true;
    const program = el('input'); program.id = 'program'; program.placeholder = '/absolute/path/to/program'; program.setAttribute('aria-label', 'Program to run');
    const args = el('input'); args.id = 'args'; args.placeholder = '["--flag", "value"]'; args.setAttribute('aria-label', 'Arguments as a JSON array');
    generic.append(program, args);
    // One agent/model picker, plus separate project and workspace choices under the field.
    const row = el('div', 'composer-row'); const chips = el('div', 'chips composer-choices'); chips.setAttribute('aria-label', 'Choices for the new agent');
    // AC-182: where Enter sends the text. New agent by default; Overseer by the chip or `@overseer`.
    const targetChip = chip('target', 'Send to'); targetChip.id = 'target';
    const repoChip = chip('repo', 'Repository'), agentChip = chip('agent', 'Agent'), modelChip = chip('model', 'Model'), modeChip = worktreeBox();
    const autoControl = el('section', 'cont-notice auto-control');
    const autoChip = chip('auto', 'Auto routing'); autoChip.classList.add('cont-head');
    const autoPopover = el('div', 'cont-popover'); autoPopover.id = 'auto-routing-settings';
    autoPopover.setAttribute('popover', 'auto'); autoPopover.setAttribute('role', 'dialog');
    autoPopover.setAttribute('aria-label', 'Auto routing settings');
    autoChip.setAttribute('aria-haspopup', 'dialog'); autoChip.setAttribute('aria-controls', autoPopover.id); autoChip.setAttribute('aria-expanded', 'false');
    autoControl.append(autoChip, autoPopover);
    // "Use ▾" (AC-321, AC-326): which groups and accounts Overseer may use for this message and
    // everything it starts from it. One chip in this row, styled like its neighbours, shown to
    // Overseer once there is more than Personal. Its label is short: "Any account", a group's
    // name, "2 groups", an account's name, "2 accounts", or "No account".
    const useChip = chip('use', 'Accounts Overseer may use'); useChip.id = 'composer-use'; useChip.hidden = true;
    // AC-328: the permission mode is Overseer's, the same on every harness: the select is in
    // Overseer's chat (and New Task), Auto until the owner changes it. Every task Overseer or the
    // owner starts from here runs in it, and moves keep it.
    const PERMISSIONS = [['auto', 'Auto', 'Works without asking', 'sparkle'], ['acceptEdits', 'Accept edits', 'Edits without asking, asks before commands', 'edit'], ['manual', 'Ask first', 'Asks before edits and commands', 'shield']];
    let taskMode = 'manual';
    const permChip = chip('permission', 'Permission mode'); permChip.id = 'composer-permission';
    function renderPermission() {
      permChip.hidden = false;
      const p = PERMISSIONS.find(x => x[0] === taskMode);
      setChip(permChip, p[3], p[1], `Permission mode: ${p[1]}. ${p[2]}. The same on every harness, and kept when a task moves.`);
    }
    permChip.addEventListener('click', () => {
      ui.menu(permChip, [{ head: 'Permission mode' }, ...PERMISSIONS.map(([mode, label, hint, icon]) => ({ id: `composer-permission-${mode}`, label, hint: mode === 'auto' ? `${hint} · default` : hint, icon, checked: taskMode === mode,
        run: () => { taskMode = mode; renderPermission(); post({ type: 'taskMode', mode }); } }))], { label: 'Permission mode' });
    });
    // "Follow Overseer's agents": on, the Agent view shows the agent Overseer last started or sent
    // a turn to. Not the Agent view's own Follow.
    const followOverseerAgents = ui.iconButton('eye', 'Follow Overseer\'s agents', { cls: 'sm follow-overseer-agents' }); followOverseerAgents.id = 'follow-overseer-agents';
    const setFollowOverseerAgents = on => followOverseerAgents.setAttribute('aria-pressed', String(on === true));
    setFollowOverseerAgents(false);
    followOverseerAgents.addEventListener('click', () => {
      const on = followOverseerAgents.getAttribute('aria-pressed') !== 'true';
      setFollowOverseerAgents(on);
      post({ type: 'followOverseerAgents', on });
    });
    let groupsState = [], accountsState = [], overseerHarness = 'claude', overseer;
    const toggleUse = ({ group, account }) => {
      const on = groupsState.filter(g => g.enabled);
      let groups = on.filter(g => g.overseer_use).map(g => g.id);
      let singles = on.flatMap(g => g.overseer_use ? [] : (g.overseer_use_accounts || []));
      if (group) groups = groups.includes(group) ? groups.filter(x => x !== group) : [...groups, group];
      if (account) singles = singles.includes(account) ? singles.filter(x => x !== account) : [...singles, account];
      const inChecked = id => groups.some(g => (groupsState.find(x => x.id === g)?.accounts || []).includes(id));
      post({ type: 'overseerUseGroups', groups, accounts: singles.filter(id => !inChecked(id)) });
    };
    const useItems = () => [{ head: 'Tasks Overseer starts may use' }, ...window.AccountGroupsText.useMenuRows(groupsState, accountsState)
      .map(r => ({ ...r, keep: true, run: () => toggleUse(r.account ? { account: r.account } : { group: r.group }) }))];
    let useMenu;
    useChip.addEventListener('click', () => { useMenu = ui.menu(useChip, useItems(), { label: 'Accounts Overseer may use' }); });
    // The open "Use" menu follows the daemon: a group or an account switched while it is open is
    // drawn again in place (focus stays where it is), not only the next time it opens.
    function refreshUseMenu() {
      if (!useMenu || !useMenu.isConnected) { useMenu = undefined; return; }
      const items = useItems().filter(it => it.id);
      const buttons = items.map(it => useMenu.querySelector(`#${CSS.escape(it.id)}`));
      if (buttons.some(b => !b) || useMenu.querySelectorAll('.menu-item').length !== items.length) {
        const focused = document.activeElement?.id;
        ui.closeMenu(); useMenu = ui.menu(useChip, useItems(), { label: 'Accounts Overseer may use' });
        if (focused) useMenu.querySelector(`#${CSS.escape(focused)}`)?.focus();
        return;
      }
      items.forEach((it, i) => {
        const b = buttons[i];
        if (b.getAttribute('aria-checked') !== String(!!it.checked)) { b.setAttribute('aria-checked', String(!!it.checked)); b.firstChild.replaceWith(ui.icon(it.checked ? 'check' : 'blank', 'sm menu-check')); }
        b.disabled = !!it.disabled; b.title = it.disabled && it.why ? it.why : '';
        const hint = b.querySelector('.menu-hint');
        if (it.hint && hint) hint.textContent = it.hint;
        else if (it.hint) b.append(ui.el('span', 'menu-hint', it.hint));
        else hint?.remove();
      });
    }
    function renderUse() {
      const G = window.AccountGroupsText;
      useChip.hidden = !toOverseer() || !G || !G.shown(groupsState);
      if (useChip.hidden) return;
      const label = G.useLabel(groupsState, accountsState);
      setChip(useChip, 'account', label, label === 'No account' ? 'Nothing Overseer may use is on: check a group or an account' : 'Overseer, and every agent, Swarm worker or switch it starts from your message, may use only these accounts');
      useChip.classList.toggle('danger', label === 'No account');
      // The accounts icon in the same gradient as Continuity's and Auto routing's marks beside it.
      useChip.querySelector('.codicon')?.classList.add('use-mark');
    }
    chips.append(targetChip, autoControl, useChip, permChip, repoChip, modeChip);
    targetChip.setAttribute('aria-label', 'Agent and model');
    const toolsBar = el('div', 'composer-tools');
    const tray = el('div', 'composer-tray'); tray.hidden = true;
    const more = ui.iconButton('ellipsis', 'More options', { cls: 'sm', action: 'composer-more' }); more.setAttribute('aria-haspopup', 'menu');
    const start = ui.iconButton('arrow-up', 'Start agent', { cls: 'primary send', shortcut: 'Enter' }); start.id = 'start';
    row.append(toolsBar, el('span', 'spacer'), followOverseerAgents, more, start);
    box.append(tray, task, generic, row);
    // Keep the account where typing started, even if another window changes the default.
    // A deliberate picker choice here applies immediately, including Enter before discovery.
    let pendingChoice;
    const chatRoute = () => pendingChoice || overseer?.overseerDestination;
    function rememberDraftAccount() {
      if (emptyDraft()) {
        draftAccount = undefined;
        if (restoredAgent !== undefined) { restoredAgent = undefined; persistTarget(); }
      }
      else if (toOverseer() && draftAccount === undefined) draftAccount = destination(true).account;
    }
    function updateOverseerSend() {
      rememberDraftAccount();
      const changed = draftAccount !== undefined && draftAccount !== destination(true).account;
      start.disabled = !!changed || (!task.value.trim() && !tools.state?.images?.length);
      return !changed;
    }
    const overseerCatalog = () => (overseer?.overseerAccounts || overseer?.accounts || [])
      .find(a => a.id === overseer?.overseerAccount?.id)?.modelCatalog;
    function overseerModels() {
      const account = overseer?.overseerAccount?.id;
      if (!toOverseer() || !account) return;
      const pick = choice => post({ type: 'overseerModel', account, ...choice });
      return window.OverseerPromptTools.modelItems(overseerCatalog(), overseer.overseerModel?.id || '',
        model => pick({ model }), () => pick({ other: true }));
    }
    const tools = window.OverseerPromptTools.create(task, toolsBar, tray, { post, noModel: true, harness: () => toOverseer() ? overseerHarness : form.routing === 'auto' ? 'auto' : form.harness,
      documentTarget: () => {
        const chat = toOverseer();
        const model = chat ? overseer?.overseerModel?.id : form.model;
        const harness = chat ? overseerHarness : form.harness;
        const route = chat ? 'Overseer' : form.routing === 'auto' ? 'Auto (may use cloud providers)' : 'New agent';
        return { key: JSON.stringify([destination(chat), route, harness, model]),
          label: [route, model || harness].filter(Boolean).join(' · ') };
      },
      // The agent menu already names its model. Overseer uses the conversation's own settings.
      agentPickers: () => !toOverseer() || !!overseer?.overseerAccount,
      modelPicker: toOverseer,
      pickModel: overseerModels,
      effort: () => toOverseer() ? overseer?.overseerEffort?.chosen || '' : undefined,
      setEffort: effort => {
        if (!toOverseer()) return false;
        post({ type: 'overseerEffort', effort });
        return true;
      },
      hideOptions: toOverseer,
      catalog: () => toOverseer() ? overseerCatalog() : data?.accounts.find(a => a.id === form.account)?.modelCatalog,
      model: () => toOverseer() ? overseer?.overseerModel?.id || '' : form.model || '', target: () => !toOverseer() && form.repo ? { repo: form.repo } : null, notice: t => { note.className = 'composer-note error'; note.replaceChildren(ui.icon('warning', 'sm'), el('span', null, t)); }, onChange: () => queueMicrotask(() => {
        // A tray refresh can follow a failed send. Only update the attachment-dependent button.
        if (toOverseer()) updateOverseerSend();
        updateRestore();
      }) });
    // G3: "/" offers the same menu as an agent's reply box, for the chosen harness: Claude Code's
    // commands (described by the harness in the chosen repository for the chosen account), or Codex's
    // and OpenCode's note. Overseer's own conversation and Auto have none.
    const slash = !window.OverseerSlash ? { setDescribed() {} } : window.OverseerSlash.create(task, { idPrefix: 'composer-', harness: () => window.OverseerSlash.composerHarness(target, form),
      runId: () => `${form.account}\n${form.repo}`, post: m => post({ ...m, scope: 'composer', profile_id: form.account, harness: form.harness, repo: form.repo }) });
    const note = el('div', 'composer-note'); note.setAttribute('role', 'status');
    const sending = new Map(), unsent = [];
    if (Array.isArray(recovery)) for (const d of recovery) {
      if (typeof d?.text !== 'string' || !d.text.trim() || !d.destination || (!d.toChat && !d.agent)) continue;
      unsent.push({ ...textOnly(d), target: d.toChat ? 'overseer' : 'agent', explicit: true,
        uncertain: true, images: [], mentions: new Set() });
    }
    let sendSequence = Date.now() * 1000, draftRevision = 0;
    const restore = el('button', 'link', 'Restore unsent draft');
    restore.id = 'restore-unsent'; restore.type = 'button'; restore.hidden = true;
    restore.addEventListener('click', () => {
      if (!unsent.length || !emptyDraft() || starting) return;
      putBack(unsent.shift());
      task.focus();
    });
    const accountError = el('div', 'composer-note error');
    accountError.setAttribute('role', 'status');
    function chooseAutomaticAccount(choice) {
      accountError.remove();
      post({ type: 'composerAutoAccount', ...choice });
    }
    const foot = el('div', 'composer-foot');
    const full = el('button', 'link', 'Full form'); full.type = 'button'; full.title = 'Open the full form with every option';
    // The account the new agent will run on, in full (AC-235): provider and plan, the shortened email, whose login.
    const runsOn = el('span', 'composer-account ellipsis'); runsOn.id = 'composer-account';
    foot.append(runsOn);
    hero.append(mark, h, hint, box, chips, note, restore, foot);
    wrap.append(hero);
    host.append(wrap);

    // Worktree, a checkbox: checked, the agent gets its own worktree; unchecked,
    // it works in the project's own folder. The repository's last choice comes back next time.
    function worktreeBox() {
      const box = el('label', 'chip ws-check'); box.dataset.chip = 'mode';
      const input = el('input'); input.type = 'checkbox'; input.id = 'composer-worktree';
      box.append(input, el('span', 'chip-label', WS.CHOICES.worktree.label));
      input.addEventListener('change', () => { form.mode = input.checked ? 'worktree' : 'current'; form.ref = ''; save(); });
      return box;
    }
    function chip(kind, label) {
      const b = el('button', 'chip'); b.type = 'button'; b.dataset.chip = kind; b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-label', label);
      return b;
    }
    function setChip(b, iconOrLogo, text, title) {
      b.replaceChildren(typeof iconOrLogo === 'string' ? ui.icon(iconOrLogo, 'sm') : iconOrLogo, el('span', 'chip-label', text), ui.icon('chevron-down', 'xs'));
      b.title = title || text; b.setAttribute('aria-label', `${b.getAttribute('aria-label').split(':')[0]}: ${text}`);
    }
    // Out of room on one row: the agent choice shows its harness mark alone (its full words stay in
    // its menu, tooltip and name) and the project its name with an ellipsis (its path in its picker).
    function fitChips() {
      const wraps = () => {
        const shown = [...chips.children].filter(c => !c.hidden && c.getBoundingClientRect().width);
        const top = Math.min(...shown.map(c => c.getBoundingClientRect().top));
        return shown.length > 1 && shown.some(c => c.getBoundingClientRect().top > top + 2);
      };
      chips.classList.remove('compact');
      if (wraps()) chips.classList.add('compact');
      // The compact target is an icon. A local model has no login to name below it.
      if (!toOverseer() && form.routing === 'manual' && form.harness === 'opencode-serve') {
        runsOn.hidden = !chips.classList.contains('compact');
        runsOn.textContent = 'Local · ' + modelChip.querySelector('.chip-label').textContent;
        runsOn.title = targetChip.title;
      }
    }
    let fitWidth = 0;
    if (window.ResizeObserver) new ResizeObserver(() => { const w = hero.getBoundingClientRect().width; if (w !== fitWidth) { fitWidth = w; fitChips(); } }).observe(hero);
    function positionAuto() {
      const rect = autoChip.getBoundingClientRect(), gap = 8, bounds = autoPopover.getBoundingClientRect();
      autoPopover.style.left = Math.max(gap, Math.min(rect.left, innerWidth - bounds.width - gap)) + 'px';
      const below = rect.bottom + gap;
      autoPopover.style.top = Math.max(gap, Math.min(below + bounds.height <= innerHeight - gap ? below : rect.top - bounds.height - gap, innerHeight - bounds.height - gap)) + 'px';
    }
    const autoAccounts = window.OverseerAutomaticAccounts.create({
      onChange: chooseAutomaticAccount,
      onAdd: () => post({ type: 'command', command: 'overseer.addProfile' }),
    });
    const stopAccountWatch = window.OverseerContinuity?.watch(() => {
      if (!wrap.isConnected) { stopAccountWatch?.(); return; }
      renderAuto();
    });
    let autoRenderKey;
    function renderAuto() {
      const enabled = data?.autoEnabled === true;
      const canonical = window.OverseerContinuity?.data()?.settings;
      autoAccounts.update({ accounts: data?.accounts, trusted: data?.trusted,
        excludedProfiles: canonical?.excludedProfiles ?? data?.continuity?.settings?.excludedProfiles ?? data?.autoExcludedProfiles });
      const key = JSON.stringify([enabled, data?.trusted]);
      if (key === autoRenderKey) return;
      autoRenderKey = key;
      const icon = el('span', 'auto-routing-mark'); icon.setAttribute('aria-hidden', 'true');
      setChip(autoChip, icon, 'Auto routing ' + (enabled ? 'on' : 'off'), 'Chooses the account, agent and model for new work');
      autoChip.querySelector('.codicon-chevron-down').classList.add('cont-chevron');
      const heading = el('div', 'cont-popover-head'), close = ui.iconButton('close', 'Close Auto routing settings');
      close.onclick = () => { autoPopover.hidePopover(); autoChip.focus(); };
      heading.append(el('strong', null, 'Auto routing settings'), close);
      const row = el('div', 'cont-actions');
      const toggle = el('button', 'btn sm', enabled ? 'Turn Auto routing off' : 'Turn Auto routing on'); toggle.type = 'button';
      toggle.disabled = !data || !data.trusted;
      toggle.onclick = () => { toggle.disabled = true; post({ type: 'composerAutoRouting', enabled: !enabled }); };
      row.append(toggle);
      const focused = autoAccounts.contains(document.activeElement) ? document.activeElement : null;
      autoPopover.replaceChildren(heading, el('div', 'cont-line', 'Choose an allowed account and model for each new task.'), row, el('strong', null, 'Allowed accounts'), el('p', 'auto-account-hint', 'Also applies to Continuity. New accounts start checked.'), autoAccounts);
      if (focused?.isConnected && !focused.disabled) focused.focus();
      if (autoPopover.matches(':popover-open')) positionAuto();
    }
    autoChip.addEventListener('click', () => { autoPopover.togglePopover(); if (autoPopover.matches(':popover-open')) positionAuto(); });
    autoPopover.addEventListener('toggle', () => autoChip.setAttribute('aria-expanded', String(autoPopover.matches(':popover-open'))));
    autoPopover.addEventListener('beforetoggle', event => autoChip.setAttribute('aria-expanded', String(event.newState === 'open')));
    // Let native popover dismissal handle Escape and clicks outside.
    const selectedRepo = () => data?.repos.find(r => r.path === form.repo);
    const account = () => data && data.accounts.find(a => a.id === form.account);
    const harness = () => data && data.harnesses.find(x => x.harness === form.harness);

    function toOverseer() { return target === 'overseer' || OVERSEER_ADDRESS.test(task.value); }
    function persistTarget() {
      if (!targetInitialized) return;
      const next = { target, explicit };
      if (target === 'agent') {
        next.repo = form.repo;
        next.agent = restoredAgent === undefined ? agentRoute() : restoredAgent;
      }
      const state = JSON.stringify(next);
      if (state !== savedTarget) { savedTarget = state; onTarget(next); }
    }
    function renderTarget() {
      persistTarget();
      const ov = toOverseer();
      setChip(targetChip, ov ? ui.mark('sm') : 'rocket', ov ? 'Overseer' : 'Start directly', ov ? 'Enter sends this to Overseer, which starts, steers or answers' : 'Enter starts a new agent with this task; @overseer sends it to Overseer instead');
      targetChip.dataset.target = ov ? 'overseer' : 'agent';
      // Keep the same labeled control in the same place in both modes.
      targetChip.querySelector('.chip-label').hidden = false;
      // To Overseer the box needs no choices: Overseer picks where and how an agent runs.
      for (const c of [repoChip, agentChip, modeChip]) c.hidden = ov;
      renderUse();
      modelChip.hidden = ov || form.routing === 'auto' || form.harness === 'generic';
      hint.hidden = false;
      start.title = ov ? (task.dataset.busyWords ? start.title : 'Send to Overseer (Enter)') : 'Start agent (Enter)';
      start.setAttribute('aria-label', ov ? 'Send to Overseer' : 'Start agent');
      task.setAttribute('aria-label', ov ? 'Message to Overseer' : 'Task for the new agent');
      if (!sent) task.placeholder = ov ? TO_OVERSEER : form.routing !== 'auto' && form.harness === 'generic' ? 'Optional first line for the program' : PLACEHOLDER;
      box.dataset.target = ov ? 'overseer' : 'agent';
    }
    /** Where Enter sends: Overseer, or straight to a new agent. `remember` makes it the owner's default. */
    function setTarget(t, { remember = false } = {}) {
      ++draftRevision;
      if (remember && t === 'overseer') restoredAgent = undefined;
      targetInitialized = true;
      target = t === 'agent' ? 'agent' : 'overseer';
      if (target === 'overseer') { task.value = task.value.replace(OVERSEER_ADDRESS, ''); grow(); }
      if (remember && target !== remembered) { remembered = target; post({ type: 'composerSendTo', target }); }
      render();
    }
    function menuTarget() { if (data) menuAgent(); }
    // `@` offers the agents by name in a list that never takes the keyboard: typing
    // narrows it, arrows move, Enter or Tab inserts, Escape closes; a named agent reaches Overseer
    // as its id.
    const mentions = el('div', 'agent-mentions'); mentions.hidden = true; mentions.setAttribute('role', 'listbox'); mentions.setAttribute('aria-label', 'Agents'); mentions.id = 'mentions';
    let mentionAt = -1, mentionIndex = 0;
    // The textarea shows names only. Keep each picked ID bound to exactly its span.
    let picked = agentMentions, previous = task.value, editAt;
    task.addEventListener('beforeinput', () => { editAt = task.selectionStart; });
    function trackMentions() {
      const next = task.value;
      if (picked.length && next !== previous) {
        // Edits before a mention shift it. An edit inside a name unbinds it.
        let start = 0, end = previous.length;
        const delta = next.length - previous.length;
        const limit = Math.min(end, next.length, editAt ?? end);
        while (start < limit && previous[start] === next[start]) start++;
        while (end > start && end + delta > start && previous[end - 1] === next[end + delta - 1]) end--;
        picked = picked.flatMap(ref => {
          if (ref.at + ref.title.length + 1 <= start) return [ref];
          return ref.at >= end ? [{ ...ref, at: ref.at + delta }] : [];
        });
      }
      previous = next;
      editAt = undefined;
    }
    function mentionPrefix() {
      const caret = task.selectionStart; const before = task.value.slice(0, caret);
      const at = before.lastIndexOf('@');
      if (at < 0 || at && !/\s/.test(before[at - 1]) || picked.some(ref => ref.at === at)) return;
      return { at, prefix: before.slice(at + 1) };
    }
    function highlightMention(index) {
      const old = mentions.children[mentionIndex], active = mentions.children[index];
      old?.classList.remove('active'); old?.setAttribute('aria-selected', 'false');
      active.classList.add('active'); active.setAttribute('aria-selected', 'true');
      mentionIndex = index;
      const bottom = active.offsetTop + active.offsetHeight;
      if (active.offsetTop < mentions.scrollTop) mentions.scrollTop = active.offsetTop;
      else if (bottom > mentions.scrollTop + mentions.clientHeight) mentions.scrollTop = bottom - mentions.clientHeight;
    }
    function renderMentions() {
      const m = mentionPrefix();
      if (!m) { mentions.hidden = true; mentionAt = -1; return; }
      const q = m.prefix.toLowerCase();
      const matches = agents().filter(a => a.title?.toLowerCase().startsWith(q));
      if ('overseer'.startsWith(q)) matches.unshift({ id: 'overseer', title: 'overseer', status: 'Overseer' });
      if (!matches.length) { mentions.hidden = true; mentionAt = -1; return; }
      const counts = new Map();
      for (const {title} of matches) counts.set(title, (counts.get(title) || 0) + 1);
      mentionAt = m.at;
      mentions.replaceChildren(...matches.map(agent => {
        const button = el('button', 'agent-mention');
        button.type = 'button';
        button.tabIndex = -1;
        button.setAttribute('role', 'option');
        button.setAttribute('aria-selected', 'false');
        button.dataset.title = agent.title;
        const hint = [agent.status && agent.harness ? ui.statusText(agent.status) : agent.status];
        if (agent.created && counts.get(agent.title) > 1) {
          hint.push(new Date(agent.created).toLocaleString());
        }
        button.append(agent.harness ? ui.harnessMark(agent.harness) : ui.mark('sm'),
          el('span', 'agent-mention-title', agent.title), el('span', 'agent-mention-hint', hint.join(' · ')));
        button.addEventListener('mousedown', e => { e.preventDefault(); insertMention(agent); });
        button.addEventListener('click', () => insertMention(agent));
        return button;
      }));
      const bounds = box.getBoundingClientRect();
      const above = bounds.top, below = window.innerHeight - bounds.bottom;
      mentions.classList.toggle('above', above > below);
      mentions.style.setProperty('--available', Math.max(40, Math.max(above, below) - 12) + 'px');
      mentions.hidden = false;
      mentions.scrollTop = 0;
      highlightMention(0);
    }
    function insertMention({ id, title }) {
      if (mentionAt < 0) return;
      const at = mentionAt;
      task.setRangeText(`@${title} `, at, task.selectionStart, 'end');
      task.focus();
      trackMentions();
      if (id !== 'overseer') picked.push({ at, id, title });
      mentions.hidden = true; mentionAt = -1; mentionIndex = 0; grow(); render();
    }
    /** Resolve selected mentions by identity. A typed name has to be a whole, unambiguous match. */
    function forOverseer(text) {
      const roster = agents().filter(a => a.title).sort((a, b) => b.title.length - a.title.length);
      let out = '', from = 0;
      for (const match of text.matchAll(/(?<!\S)@/g)) {
        const at = match.index;
        if (at < from) continue;
        const whole = title => text.startsWith(title, at + 1) && !/[\p{L}\p{N}_-]/u.test(text[at + title.length + 1] || '');
        const ref = picked.find(ref => ref.at === at && whole(ref.title));
        const title = ref?.title || roster.find(agent => whole(agent.title))?.title;
        if (!title) continue;
        const candidates = roster.filter(a => ref ? a.id === ref.id : a.title === title);
        if (candidates.length !== 1) {
          info = candidates.length ? `Choose which @${title} you mean from the @ list.` : `@${title} is unavailable. Choose another agent.`;
          infoError = true; showInfo();
          return;
        }
        const end = at + title.length + 1;
        out += text.slice(from, end);
        from = end;
        out += ` (${candidates[0].id})`;
      }
      return (out + text.slice(from)).trim().replace(OVERSEER_ADDRESS, '');
    }
    function render() {
      // Restore a temporary offline route before drawing the chips. Never change
      // the recipient during validation, while sending, or under a new draft.
      if (form.beforeOffline && form.routing === 'manual' && !starting && emptyDraft()) {
        window.OverseerContinuity?.restoreOnline({ data, form });
      }
      renderTarget();
      renderAuto();
      more.disabled = !data;
      // Before the host's choices arrive (accounts and model catalogues can take seconds), every
      // chip still says something: the target, "Loading…" for the repository, and no empty box.
      if (!data) { setChip(repoChip, 'repo', 'Loading…', 'Reading your repositories and accounts'); modeChip.hidden = true; return; }
      const repo = selectedRepo();
      setChip(repoChip, 'repo', repo ? repo.name : 'Choose repository', repo ? `${repo.path}${repo.branch ? `\nOn ${repo.branch}` : ''}` : 'Choose a Git repository');
      const hx = harness(), a = account();
      // The agent chip names the account it will run on (AC-235): the harness (which says the
      // provider), the plan and the shortened email, or whose login it is until the email is known.
      // The harness is said once (AC-110); the full label is in the tooltip.
      const agentLabel = form.routing === 'auto' ? `Auto routing${form.preferredHarness ? ' · prefer ' + (ui.HARNESS[form.preferredHarness] || form.preferredHarness) : ''}` : form.harness === 'generic' ? 'Program' : [ui.HARNESS[form.harness] || form.harness || 'Agent', ...(a ? [a.account && a.account.plan, (a.account && a.account.email) || a.name] : [])].filter(Boolean).join(' · ');
      runsOn.hidden = toOverseer() || form.routing === 'auto' || form.harness === 'generic' || !a;
      runsOn.textContent = a && !runsOn.hidden ? `Runs on ${a.label || a.name}` : '';
      runsOn.title = runsOn.textContent;
      setChip(agentChip, form.routing === 'auto' ? 'sparkle' : ui.harnessMark(form.harness), agentLabel, form.routing === 'auto' ? 'Selects an eligible account, agent, model and effort for each work unit' : [hx && `${ui.HARNESS[hx.harness]} ${hx.installed ? hx.version || '' : pinWords(hx)}`, a && `${a.label || a.name}: ${a.signedIn ? 'signed in' : 'not signed in'}`, a && ui.usageDetail(a.usage, hx && hx.harness)].filter(Boolean).join('\n'));
      modelChip.hidden = toOverseer() || form.routing === 'auto' || form.harness === 'generic';
      const modelLabel = window.OverseerPromptTools.modelEntry(a?.modelCatalog, form.model)?.label || form.model || 'Default model';
      setChip(modelChip, 'package', modelLabel, form.model ? `Model: ${form.model}` : 'The harness default model');
      const own = WS.normal(form.mode) === 'worktree', box = modeChip.querySelector('input');
      box.checked = own; modeChip.title = WS.tooltip(form.mode, form.ref);
      box.setAttribute('aria-description', modeChip.title);
      generic.hidden = toOverseer() || form.routing === 'auto' || form.harness !== 'generic';
      // Continuity (Gate L): a local agent's chips, and the offline line above the field.
      if (window.OverseerContinuity) window.OverseerContinuity.chips({ data, form: form.routing === 'auto' ? { ...form, harness: '' } : form, agentChip, modelChip, setChip });
      if (!toOverseer()) {
        const local = form.harness === 'opencode-serve';
        const label = form.routing === 'auto' ? agentLabel : form.harness === 'generic' ? 'Program' : `${local ? 'OpenCode' : ui.HARNESS[form.harness] || 'Agent'} · ${local ? modelChip.textContent.replace(/\s+$/, '') : modelLabel}`;
        setChip(targetChip, form.routing === 'auto' ? 'sparkle' : ui.harnessMark(form.harness), label, label + '\n' + agentChip.title + '\n' + modelChip.title);
      }
      fitChips();
      tools.refresh();
      task.placeholder = sent ? sentPlaceholder() : toOverseer() ? (task.dataset.busyWords ? task.placeholder : TO_OVERSEER) : form.routing !== 'auto' && form.harness === 'generic' ? 'Optional first line for the program' : PLACEHOLDER;
      validate();
    }
    // A pinned tool (harness-pins.json) installs and repairs itself in the background, and an agent
    // started before it is there waits for it ("Installing Codex…" in its own view). So the picker
    // offers it and names the version it runs. One that could not be installed (`unavailable`, from
    // harness-alerts.js) cannot be picked, and says why; Try again is on its Accounts row.
    const pinnedTool = hx => !!(hx && hx.pin && hx.pin.state !== 'unpinned');
    function pinWords(hx) {
      if (!hx) return '';
      if (hx.unavailable) return hx.unavailable.hint;
      if (pinnedTool(hx)) return hx.pin.version;
      return hx.installed ? '' : 'not installed';
    }
    function pinWhy(hx) {
      return `Not installed. Install ${ui.HARNESS[hx.harness] || hx.harness} to use it.`;
    }
    function problem() {
      if (!data) return { soft: true };
      if (restoredAgent !== undefined && !sameChoice(restoredAgent, agentRoute())) {
        return { text: 'Your draft is here. Choose an agent and model before sending it.' };
      }
      if (localDraft() && !harness()) return { text: 'OpenCode is unavailable. Your local draft is here.' };
      const continuity = form.routing !== 'auto' && window.OverseerContinuity && window.OverseerContinuity.problem({ data, form, save, task: task.value });
      if (form.repo && !selectedRepo()) {
        return { text: 'The selected repository is unavailable. Choose a repository to send this draft.' };
      }
      if (continuity) return continuity;
      if (!data.trusted) return { text: 'Trust this workspace to start agents.', fix: 'Trust', command: 'workbench.trust.manage' };
      if (!form.repo) return { text: 'Choose a repository.', field: 'repo' };
      if (form.routing === 'auto') {
        const supported = data.accounts.filter(a => !a.manualOnly && a.id !== 'local-ollama' && ((a.signedIn && (a.harnesses || []).some(h => ['codex', 'claude'].includes(h))) || (a.installed && (a.harnesses || []).includes('opencode'))));
        if (!supported.length) return { text: 'Connect Codex or Claude Code, or set up a project-local OpenCode route for Auto routing.', fix: 'Add account', command: 'overseer.addProfile' };
        if (supported.length > 8) return { text: 'Auto routing supports up to eight signed-in accounts.' };
        if (!task.value.trim()) return { soft: true };
        return {};
      }
      const hx = harness();
      if (!hx) return { text: 'Choose an agent.' };
      if (hx.unavailable) return { text: hx.unavailable.why };
      if (!hx.installed && !pinnedTool(hx)) return { text: `${ui.HARNESS[hx.harness] || hx.harness} is not installed.`, fix: 'How to install', url: hx.install_url };
      if (form.harness !== 'generic') {
        const a = account();
        // Every account this agent accepts is in a group that is off (AC-316): said before launch.
        const forHarness = data.accounts.filter(x => (x.harnesses || []).includes(form.harness));
        if (forHarness.length && forHarness.every(x => x.unusable)) {
          const groupOf = x => groupsState.find(g => g.id === x.group_id);
          const offGroups = [...new Set(forHarness.map(groupOf).filter(g => g && !g.enabled).map(g => g.name))];
          const name = ui.HARNESS[form.harness] || form.harness;
          const allInOff = forHarness.every(x => groupOf(x) && !groupOf(x).enabled);
          return { text: allInOff ? `Every ${name} account is in a group that is off (${offGroups.join(', ')}). Turn one on to start.` : `Every ${name} account is off${offGroups.length ? ` or in a group that is off (${offGroups.join(', ')})` : ''}. Turn one on to start.`, fix: 'Account groups', command: 'overseer.accounts.focus' };
        }
        if (a && a.unusable) return { text: `${a.name} can't be used: ${a.unusable}.`, fix: 'Account groups', command: 'overseer.accounts.focus' };
        if (!a && forHarness.some(x => x.manualOnly)) return { text: 'Select a Claude Code account to use separate billing.' };
        if (!a) return { text: 'Add an account for this agent.', fix: 'Add account', command: 'overseer.addProfile' };
        if (!a.signedIn) return { text: `${a.name} is not signed in.`, fix: 'Sign in', command: 'overseer.signIn', args: { profile: { id: a.id, name: a.name } } };
        if (a.manualOnly && selectedBilling !== a.id) return {
          text: `${a.name} uses separate billing.`, fix: 'Use this account',
          action: () => { selectedBilling = a.id; save(); task.focus(); },
        };
        const near = ui.nearLimit(a.usage);
        if (near && !form.limitAcknowledged) {
          const better = data.accounts.filter(x => x.id !== a.id && !x.manualOnly && x.signedIn && (x.harnesses || []).includes(form.harness)).sort((x, y) => (ui.nearLimit(x.usage, 0)?.used || 0) - (ui.nearLimit(y.usage, 0)?.used || 0)).find(x => !ui.nearLimit(x.usage));
          return { warn: true, text: `${a.name} is at ${Math.round(near.used * 100)}% of its ${near.label} limit${near.resets_at_ms ? ' (resets ' + new Date(near.resets_at_ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + ')' : ''}.`,
            fix: better ? `Use ${better.name}` : 'Start anyway', action: () => { if (better) form.account = better.id; else form.limitAcknowledged = true; save(); } };
        }
      } else if (!/^\//.test(program.value.trim())) return { text: 'Enter the absolute path of the program.', soft: true };
      if (form.harness !== 'generic' && !task.value.trim()) return { soft: true };
      return {};
    }
    function validate() {
      updateRestore();
      const needsRepo = !!data && !toOverseer() && !selectedRepo();
      repoChip.classList.toggle('danger', needsRepo);
      if (needsRepo) repoChip.setAttribute('aria-invalid', 'true'); else repoChip.removeAttribute('aria-invalid');
      if (toOverseer()) {
        if (!updateOverseerSend()) {
          note.className = 'composer-note warn';
          note.replaceChildren(el('span', null, 'The account changed. Your draft is still here.'));
          const account = chatRoute()?.account;
          if (account && overseer?.overseerAccount?.id === account) {
            const label = overseer.overseerAccount.label || 'this account';
            const use = el('button', 'link fix', 'Use ' + label);
            use.type = 'button'; use.dataset.action = 'confirm-chat-account';
            use.onclick = () => {
              if (account !== chatRoute()?.account) return;
              draftAccount = account; info = ''; grow(); validate(); task.focus();
            };
            note.append(use);
          }
          return false;
        }
        if (info) showInfo(); else { note.replaceChildren(); note.className = 'composer-note'; }
        return true;
      }
      const p = problem();
      if (sent && (!p.text || p.soft || p.warn)) { showSentNote(); start.disabled = true; start.title = 'Describe the next task'; return false; }
      note.replaceChildren(); note.className = 'composer-note' + (p.text && !p.soft && !p.warn ? ' error' : p.warn ? ' warn' : '');
      if (info && (!p.text || p.soft)) showInfo();
      if (p.text && p.field !== 'repo') {
        note.append(ui.icon(p.soft ? 'info' : 'warning', 'sm'), el('span', null, p.text));
        if (p.fix) { const b = el('button', 'link fix', p.fix); b.type = 'button'; b.addEventListener('click', () => { if (p.action) p.action(); else if (p.url) post({ type: 'openExternal', url: p.url }); else post({ type: 'command', command: p.command, args: p.args }); }); note.append(b); }
      }
      start.disabled = (!!p.text && !p.warn) || !!(p.soft) || starting;
      start.title = p.text || (p.soft ? 'Describe the task first' : 'Start agent (Enter)');
      return (!p.text || p.warn) && !p.soft;
    }

    // The repository chip's own picker (AC-260), inside the webview: recent repositories, a fuzzy
    // search over every known one (open, recent, and Git repositories beside an open one), and a
    // typed path (`/…` or `~/…`, Tab completes a folder). The system folder dialog is its last
    // option, never the only way. The keyboard stays in its search field throughout.
    let picker = null, hintTimer = 0;
    const isPath = q => /^(~$|~\/|\/)/.test(q);
    function openRepoPicker() {
      if (picker) { closeRepoPicker(); return; }
      if (!data) return;
      ui.closeMenu();
      const m = el('div', 'menu repo-picker'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-label', 'Repository');
      const input = el('input', 'repo-picker-input'); input.id = 'repo-query'; input.type = 'text'; input.spellcheck = false; input.autocomplete = 'off';
      input.placeholder = 'Search repositories, or type a path'; input.setAttribute('aria-label', 'Search repositories, or type a path (/ or ~)');
      input.setAttribute('role', 'combobox'); input.setAttribute('aria-expanded', 'true'); input.setAttribute('aria-controls', 'repo-options'); input.setAttribute('aria-autocomplete', 'list');
      const list = el('div', 'repo-picker-list'); list.id = 'repo-options'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Repositories');
      const status = el('div', 'repo-picker-status'); status.setAttribute('role', 'status');
      const foot = el('div', 'repo-picker-foot', '↑↓ choose · ⏎ use · ⇥ complete a path · esc close');
      m.append(input, status, list, foot);
      document.body.append(m);
      picker = { el: m, input, list, status, active: 0, items: [], hints: [], hintsFor: '', busy: '', error: '' };
      repoChip.setAttribute('aria-expanded', 'true');
      input.addEventListener('input', () => { picker.active = 0; picker.error = ''; requestHints(); renderPicker(); });
      input.addEventListener('keydown', pickerKey);
      renderPicker();
      input.focus();
    }
    function closeRepoPicker({ focus = 'chip' } = {}) {
      if (!picker) return;
      picker.el.remove(); picker = null; clearTimeout(hintTimer);
      repoChip.setAttribute('aria-expanded', 'false');
      if (focus === 'task') task.focus(); else if (focus === 'chip') repoChip.focus();
    }
    function pickerItems() {
      const q = picker.input.value.trim();
      const items = [];
      if (isPath(q)) {
        items.push({ kind: 'path', path: q, label: `Use ${q}`, icon: 'folder', hint: 'add' });
        if (picker.hintsFor === q) for (const h of picker.hints.filter(x => x.path !== q && x.path !== q + '/')) items.push({ kind: 'hint', path: h.path, label: h.path, icon: h.git ? 'repo' : 'folder', hint: h.git ? 'Git' : '', git: h.git });
      } else {
        // Nearby repositories come up only when searched for; with no search, open and recent ones.
        const pool = data.repos.filter(r => q || r.source !== 'nearby');
        const scored = pool.map((r, i) => ({ r, i, s: Math.max(fuzzy(q, r.name) * 2, fuzzy(q, r.path)) })).filter(x => x.s > 0);
        if (q) scored.sort((a, b) => b.s - a.s || a.i - b.i);
        for (const { r } of scored.slice(0, 30)) items.push({ kind: 'repo', path: r.path, label: r.name, detail: r.path, icon: 'repo', checked: r.path === form.repo,
          hint: r.source === 'open folder' ? 'open' : r.source === 'nearby' ? 'nearby' : 'recent' });
      }
      items.push({ kind: 'browse', label: 'Browse with the system dialog…', icon: 'folder-opened' });
      return items;
    }
    function renderPicker() {
      if (!picker) return;
      const q = picker.input.value.trim();
      const items = picker.items = pickerItems();
      picker.active = Math.max(0, Math.min(picker.active, items.length - 1));
      picker.list.replaceChildren(...items.map((it, i) => {
        const o = el('div', 'menu-item repo-option' + (i === picker.active ? ' active' : '')); o.id = `repo-option-${i}`;
        o.setAttribute('role', 'option'); o.setAttribute('aria-selected', String(i === picker.active));
        if (it.kind === 'hint') o.dataset.hint = it.path;
        o.dataset.kind = it.kind; if (it.path) o.title = it.path;
        o.append(ui.icon(it.checked ? 'check' : it.icon, 'sm menu-check'), el('span', 'menu-label', it.label));
        if (it.detail) o.append(el('span', 'repo-option-path', it.detail.replace(/\/[^/]+$/, '')));
        if (it.hint) o.append(el('span', 'menu-hint', it.hint));
        o.addEventListener('mousedown', e => { e.preventDefault(); picker.active = i; choose(it); });
        return o;
      }));
      picker.input.setAttribute('aria-activedescendant', `repo-option-${picker.active}`);
      picker.list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
      picker.status.className = 'repo-picker-status' + (picker.error ? ' repo-picker-error' : '');
      const onlyBrowse = items.length === 1;
      picker.status.replaceChildren(...(picker.error ? [ui.icon('warning', 'sm'), el('span', null, picker.error)]
        : picker.busy ? [el('span', 'mini-dot'), el('span', null, `Adding ${picker.busy}…`)]
        : onlyBrowse && q ? [ui.icon('info', 'sm'), el('span', null, 'No known repository matches. Type a path starting with / or ~.')] : []));
      picker.status.hidden = !picker.status.childNodes.length;
      placePicker();
    }
    function placePicker() {
      const m = picker.el, r = repoChip.getBoundingClientRect();
      const width = Math.min(Math.max(r.width, 380), innerWidth - 16);
      m.style.width = width + 'px';
      const h = m.getBoundingClientRect().height;
      m.style.left = Math.max(8, Math.min(r.left, innerWidth - width - 8)) + 'px';
      m.style.top = (r.bottom + 4 + h > innerHeight - 8 ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
    }
    function requestHints() {
      clearTimeout(hintTimer);
      const q = picker.input.value.trim();
      if (!isPath(q)) return;
      hintTimer = setTimeout(() => post({ type: 'composerPathHints', input: q }), 60);
    }
    function addPath(p) { picker.busy = p; picker.error = ''; renderPicker(); post({ type: 'composerAddRepo', path: p }); }
    function complete(to) { picker.input.value = to; picker.active = 0; picker.error = ''; requestHints(); renderPicker(); }
    function choose(it) {
      if (!it || picker.busy) return;
      if (it.kind === 'repo') { chooseRepo(it.path); closeRepoPicker({ focus: 'task' }); save(); return; }
      if (it.kind === 'path') { addPath(it.path); return; }
      if (it.kind === 'hint') { if (it.git) addPath(it.path); else complete(it.path); return; }
      if (it.kind === 'browse') { closeRepoPicker(); post({ type: 'composerBrowse' }); }
    }
    function pickerKey(e) {
      const n = picker.items.length;
      if (e.key === 'ArrowDown') { picker.active = (picker.active + 1) % n; renderPicker(); }
      else if (e.key === 'ArrowUp') { picker.active = (picker.active - 1 + n) % n; renderPicker(); }
      else if (e.key === 'Enter') choose(picker.items[picker.active]);
      else if (e.key === 'Escape') closeRepoPicker();
      else if (e.key === 'Tab' && !e.shiftKey && isPath(picker.input.value.trim())) {
        const act = picker.items[picker.active];
        const to = act && act.kind === 'hint' ? act : picker.items.find(x => x.kind === 'hint');
        if (to) complete(to.path);
      } else if (e.key === 'Tab') closeRepoPicker();
      else return;
      e.preventDefault(); e.stopPropagation();
    }
    document.addEventListener('mousedown', e => { if (picker && !picker.el.contains(e.target) && !repoChip.contains(e.target)) closeRepoPicker({ focus: 'none' }); });
    window.addEventListener('blur', () => closeRepoPicker({ focus: 'none' }));
    window.addEventListener('resize', () => picker && placePicker());
    function menuAgent(expanded) {
      // Auto routing is unfinished in this build: offered only when its setting is on (AC-204).
      const items = !(data.autoRouting && data.autoEnabled === true) ? [] : [{ head: 'Automatic selection' },
        { label: 'Auto routing · any eligible agent', icon: 'sparkle', checked: form.routing === 'auto' && !form.preferredHarness,
          run: () => { form.routing = 'auto'; form.preferredHarness = ''; save(); } },
        ...[['codex-app', 'Codex'], ['claude', 'Claude Code'], ['opencode', 'OpenCode']].map(([value, label]) =>
          ({ label: `Auto routing · prefer ${label}`, icon: 'sparkle', checked: form.routing === 'auto' && form.preferredHarness === value,
            run: () => { form.routing = 'auto'; form.preferredHarness = value; save(); } })), 'sep'];
      // A harness that is not installed cannot run: none of its choices can be picked (B9), in the
      // Accounts view's words ("not installed"), never "offline".
      const missing = hx => hx.unavailable ? { disabled: true, ...hx.unavailable } : hx.installed || pinnedTool(hx) ? null : { disabled: true, hint: 'not installed', why: pinWhy(hx) };
      // Each harness's group in this menu. A harness with none here (Gemini, set aside by the owner) is left out, as the Accounts view leaves it out, never filed under Codex.
      const GROUPS = { codex: 'Codex', 'codex-app': 'Codex', claude: 'Claude Code', opencode: 'OpenCode', 'opencode-serve': 'OpenCode', antigravity: 'Antigravity', generic: 'Program' };
      for (const hx of data.harnesses) {
        if (hx.harness === 'generic' || !GROUPS[hx.harness] || (hx.harness === 'codex-app' && !data.showAppServer)) continue;
        items.push({ head: `${ui.HARNESS[hx.harness] || hx.harness}${hx.installed || pinnedTool(hx) ? '' : ' · not installed'}` });
        const accts = data.accounts.filter(a => (a.harnesses || []).includes(hx.harness));
        for (const a of accts) items.push({ label: a.name, logo: ui.harnessMark(hx.harness), hint: a.signedIn ? [a.account && a.account.email ? a.short : a.plan, ui.usageText(a.usage)].filter(Boolean).join(' · ') : window.AccountGroupsText.NOT_SIGNED_IN, checked: form.routing !== 'auto' && form.harness === hx.harness && form.account === a.id,
          title: `${a.label || a.name}: ${a.signedIn ? 'signed in' : 'not signed in'}${a.kind === 'follows-app' ? ' · follows the desktop app' : ''}` + '\n' + ui.usageDetail(a.usage, hx.harness), run: () => { form.routing = 'manual'; form.harness = hx.harness; form.account = a.id; selectedBilling = a.manualOnly ? a.id : undefined; if (!a.modelCatalog?.models?.some(m => m.id === form.model)) form.model = ''; save(); }, ...missing(hx),
          // Dimmed with why, and not choosable, while its group is off (AC-313).
          ...(a.unusable ? { disabled: true, hint: a.unusable, why: a.unusable } : {}) });
        // Every agent's accounts end with "Add account…": its provider, then a label and a group,
        // Personal first (AC-309).
        // Antigravity's adds sign in this computer's one account (AGY keeps it in the Keychain).
        if (hx.harness !== 'codex-app') items.push({ id: `composer-add-account-${hx.harness}`, label: 'Add account…', icon: 'person-add',
          run: () => post({ type: 'command', command: 'overseer.addProfile', args: { providerId: ({ claude: 'anthropic', codex: 'openai', opencode: 'local', antigravity: 'antigravity' })[hx.harness] } }), ...missing(hx) });
      }
      if (window.OverseerContinuity) {
        // Discovery may replace the form while this menu is open. Apply just the chosen route.
        const choice = { ...form };
        window.OverseerContinuity.agentMenu(items, { data, form: choice, save: () => {
          const { routing, harness, account, model, chosenHere } = choice;
          Object.assign(form, { routing, harness, account, model, chosenHere });
          delete form.beforeOffline;
          explicit = true;
          const address = OVERSEER_ADDRESS.exec(task.value);
          if (address) { task.setRangeText('', 0, address[0].length, 'preserve'); grow(); }
          save();
        } });
      }
      const groups = new Map(); let group, hx;
      const groupFor = harness => GROUPS[harness];
      for (const it of items) {
        if (it === 'sep') continue;
        if (it.head) {
          hx = data.harnesses.find(h => it.head.replace(' · not installed', '') === (ui.HARNESS[h.harness] || h.harness));
          group = it.head === 'Automatic selection' ? 'Automatic selection' : it.head.startsWith('Local models') ? 'OpenCode' : hx ? groupFor(hx.harness) : 'OpenCode';
          if (!groups.has(group)) groups.set(group, []);
          groups.get(group).push(hx && group !== 'Program' ? { head: hx.harness === 'codex-app' ? 'Desktop accounts' : `Accounts${hx.installed || pinnedTool(hx) ? '' : ' · not installed'}` } : it); continue;
        }
        if (!group) continue;
        const original = it.run;
        const isAccount = hx && data.accounts.some(a => (a.harnesses || []).includes(hx.harness) && (a.name === it.label || a.label === it.label));
        const groupName = group;
        groups.get(group).push({ ...it, ...(toOverseer() && it.checked !== undefined ? { checked: false } : {}), run: () => {
          if (it.checked !== undefined) restoredAgent = undefined;
          setTarget('agent', { remember: true }); original?.(); render();
          if (isAccount) menuAgent(groupName);
        } });
      }
      for (const harness of data.harnesses) {
        if (harness.harness === 'generic' || harness.harness === 'opencode-serve' || (harness.harness === 'codex-app' && !data.showAppServer)) continue;
        const children = groups.get(groupFor(harness.harness)); if (!children) continue;
        const why = window.OverseerContinuity?.blocked(harness.harness, data);
        const blocked = missing(harness) || (why ? { disabled: true, why, hint: 'offline' } : {});
        const choose = model => {
          restoredAgent = undefined;
          const accounts = data.accounts.filter(a => !a.manualOnly && (a.harnesses || []).includes(harness.harness));
          if (form.harness !== harness.harness || !data.accounts.some(a => a.id === form.account && (a.harnesses || []).includes(harness.harness))) form.account = (accounts.find(a => a.signedIn) || accounts[0] || {}).id;
          form.routing = 'manual'; form.harness = harness.harness; form.model = model; setTarget('agent', { remember: true }); save();
        };
        const selectedAccount = data.accounts.find(a => a.id === form.account && (a.harnesses || []).includes(harness.harness))
          || data.accounts.find(a => !a.manualOnly && a.signedIn && (a.harnesses || []).includes(harness.harness))
          || data.accounts.find(a => !a.manualOnly && (a.harnesses || []).includes(harness.harness));
        const catalog = selectedAccount?.modelCatalog;
        const models = catalog?.models || [];
        const recommended = models.find(m => m.isDefault);
        const modelItems = [{ head: harness.harness === 'codex-app' ? 'Desktop models' : 'Models' }, { label: 'Default model', hint: recommended?.resolved || (recommended?.id ? recommended.label : undefined), icon: 'package', ...blocked, checked: !toOverseer() && form.routing !== 'auto' && form.harness === harness.harness && !form.model, run: () => choose('') },
          ...models.filter(m => m.id).map(model => ({ label: model.label || model.id, hint: [model.resolved || (model.label !== model.id ? model.id : ''), model.isDefault ? 'recommended' : '', catalog?.stale ? 'last reported' : ''].filter(Boolean).join(' · '), icon: 'package', ...blocked, checked: !toOverseer() && form.routing !== 'auto' && form.harness === harness.harness && !!form.model && window.OverseerPromptTools.modelEntry(catalog, form.model) === model, run: () => choose(model.id) })),
          ...(!models.length ? [{ head: 'Model list unavailable' }] : []),
          { label: 'Other model…', icon: 'edit', ...missing(harness), run: () => { const current = form.harness === harness.harness ? form.model : ''; choose(current); post({ type: 'composerModel', harness: harness.harness, current }); } }];
        const localIndex = children.findIndex(it => it.head && it.head.startsWith('Local models'));
        children.splice(localIndex < 0 ? children.length : localIndex, 0, ...modelItems);
      }
      const grouped = [{ label: 'Overseer', logo: ui.mark('sm'), checked: toOverseer(), hint: 'Starts, steers and answers', run: () => setTarget('overseer', { remember: true }) },
        ...[...groups].map(([label, children]) => {
          const harnessId = label === 'Claude Code' ? 'claude' : label === 'OpenCode' ? 'opencode' : label === 'Antigravity' ? 'antigravity' : label === 'Program' ? 'generic' : 'codex';
          // The pinned version each agent runs (harness-pins.json), or how its install stands.
          const runs = label === 'Automatic selection' || label === 'Program' ? '' : pinWords(data.harnesses.find(h => h.harness === harnessId));
          return { label, logo: label === 'Automatic selection' ? ui.icon('sparkle', 'sm') : ui.harnessMark(harnessId), ...(runs ? { hint: runs } : {}), children };
        })];
      ui.menu(targetChip, grouped, { label: 'Agent', expanded });
    }
    function menuMore() {
      // Owner: no Full form; opening a Claude Code or Codex session is a command only.
      // The Overseer conversation adds its level (Ask first / Steer / Auto) here.
      const items = [...(window.OverseerComposerMore ? window.OverseerComposerMore() : [])];
      if (['codex', 'codex-app'].includes(form.harness)) for (const p of ['on-request', 'untrusted', 'never']) items.push({ label: `Approvals: ${p}`, icon: 'shield', checked: (form.approval || 'on-request') === p, run: () => { form.approval = p; save(); } });
      ui.menu(more, items, { label: 'More options' });
    }
    targetChip.addEventListener('click', menuTarget);
    box.append(mentions);
    task.addEventListener('keydown', e => {
      if (mentions.hidden || e.isComposing) return;
      const n = mentions.children.length;
      if (e.key === 'ArrowDown') { highlightMention((mentionIndex + 1) % n); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { highlightMention((mentionIndex + n - 1) % n); e.preventDefault(); }
      else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { const b = mentions.children[mentionIndex]; if (b) { b.click(); e.preventDefault(); e.stopImmediatePropagation(); } }
      else if (e.key === 'Escape') { mentions.hidden = true; mentionAt = -1; e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    task.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== task) mentions.hidden = true; }, 150));
    repoChip.addEventListener('click', () => openRepoPicker());
    more.addEventListener('click', () => data && menuMore());
    full.addEventListener('click', () => post({ type: 'command', command: 'overseer.newTask' }));
    const grow = () => { task.style.height = 'auto'; task.style.height = Math.min(320, Math.max(66, task.scrollHeight)) + 'px'; trackMentions(); rememberDraftAccount(); persistDraft(); };
    task.addEventListener('input', () => {
      targetInitialized = true;
      accountError.remove();
      info = '';
      if (sent && sent.phase === 'started' && task.value) endSent();
      grow();
      if ((form.beforeOffline && emptyDraft()) || (targetChip.dataset.target === 'overseer') !== toOverseer()) render();
      renderMentions();
      validate();
    });
    program.addEventListener('input', validate);
    // To Overseer while it answers: Enter adds the words to that answer (steer), Ctrl+Enter (⌘Enter on
    // a Mac) keeps them for when it finishes (queue). A new agent starts either way.
    const how = e => (e && (e.ctrlKey || e.metaKey) ? 'queue' : 'steer');
    task.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(how(e)); } });
    start.addEventListener('click', e => go(how(e)));

    // Choices become the defaults only when an agent starts with them (the launcher saves them then).
    function save() { render(); }
    /** Another repository: its own last Local/Worktree choice, from its HEAD. */
    function chooseRepo(repo) { form.repo = repo; form.mode = WS.forRepo(data && data.defaults, repo); form.ref = ''; }
    function sameChoice(a, b) {
      return a === b || (!!a && !!b && a.account === b.account && a.harness === b.harness && a.model === b.model);
    }
    function agentRoute() {
      if (form.routing === 'auto') return { harness: 'auto', account: '', model: '' };
      return { harness: form.harness || '', account: form.account || '', model: form.model || '' };
    }
    // A refresh can change the default in another window. Hold the original
    // recipient exactly as on restart until the owner makes a new choice here.
    function guardAgentRefresh(before) {
      if (restoredAgent === undefined && before.account && !toOverseer() && !emptyDraft()
          && !sameChoice(before, agentRoute())) restoredAgent = before;
    }
    // A new agent's account and model become defaults only after launch. Until then the
    // draft owns its route. Old drafts without a verifiable route require a new choice.
    function restoreAgent(route) {
      restoredAgent = null;
      if (!route || !['harness', 'account', 'model'].every(k => typeof route[k] === 'string')) return;
      const { harness, account, model } = route;
      const local = window.OverseerContinuity;
      if (harness === local?.LOCAL && account === local?.LOCAL_ACCOUNT) {
        Object.assign(form, { routing: 'manual', harness, account, model, chosenHere: true });
        delete form.beforeOffline;
        restoredAgent = undefined;
      } else restoredAgent = { harness, account, model };
    }
    function localDraft() {
      const local = window.OverseerContinuity;
      return (form.chosenHere || (!toOverseer() && !emptyDraft())) && form.routing === 'manual' && form.harness === local?.LOCAL && form.account === local?.LOCAL_ACCOUNT;
    }
    function destination(toChat) {
      return toChat ? { account: chatRoute()?.account || overseer?.overseerAccount?.id } : { account: form.account, repo: form.repo, harness: form.harness };
    }
    function draftForSend() {
      const toChat = toOverseer();
      return { text: task.value, target, explicit, picked, images: tools.state?.images, document: tools.state?.document, mentions: tools.state?.mentions,
        revision: ++draftRevision, toChat, destination: destination(toChat), agent: toChat ? undefined : agentRoute() };
    }
    // Persist only the original text and the identities needed to restore it.
    // Images, document contents, expanded prompts and launch options stay out.
    function textOnly({ text, picked, toChat, destination, agent }) {
      const { account, harness, repo } = destination;
      return { text, toChat, destination: { account, harness, repo },
        agent: agent && { account: agent.account, harness: agent.harness, model: agent.model },
        picked: (Array.isArray(picked) ? picked : []).map(({ at, title, id }) => ({ at, title, id })) };
    }
    function persistDraft() {
      const copies = [...unsent, ...sending.values(), sent?.draft]
        .filter(d => d?.destination && d.text.trim()).map(textOnly);
      onDraft(task.value, picked, draftAccount, copies.length ? copies : undefined);
    }
    function sameDestination(draft) {
      if (!draft.destination) return true;
      const current = destination(draft.toChat);
      return draft.destination.account === current.account && draft.destination.repo === current.repo && draft.destination.harness === current.harness;
    }
    function emptyDraft() { return !task.value && !tools.state?.images?.length && !tools.state?.document && !tools.state?.mentions?.size; }
    function updateRestore() {
      restore.hidden = !unsent.length;
      restore.disabled = starting || !emptyDraft();
      if (unsent.length) restore.textContent = unsent[0].uncertain ? 'Review unconfirmed text'
        : sameDestination(unsent[0]) ? 'Restore unsent draft' : 'Restore draft from another destination';
      restore.title = restore.disabled ? 'Finish the current draft before restoring the previous one.' : 'Restore the unsent text and attachments.';
    }
    function putBack(draft) {
      draftAccount = draft.toChat ? draft.destination?.account ?? (draft.uncertain ? null : undefined) : undefined;
      if (draft.uncertain) {
        info = 'Only the text was recovered. Check the conversation before sending again.';
        infoError = false;
      }
      if (draft.agent) {
        if (draft.destination.repo && form.repo !== draft.destination.repo) chooseRepo(draft.destination.repo);
        restoreAgent(draft.agent);
        if (draft.beforeOffline) form.beforeOffline = draft.beforeOffline;
      }
      target = draft.target; explicit = draft.explicit; targetInitialized = true;
      task.value = previous = draft.text; picked = draft.picked || [];
      if (tools.state) Object.assign(tools.state, { images: draft.images, document: draft.document, mentions: draft.mentions });
      tools.refresh(); grow(); render(); validate();
    }
    function recover(draft) {
      if (!starting && emptyDraft() && draft.revision === draftRevision && sameDestination(draft)) putBack(draft);
      else { unsent.push(draft); updateRestore(); persistDraft(); }
    }
    function go(sendHow = 'steer') {
      if (tools.checkDocument?.() === false) return;
      mentions.hidden = true; mentionAt = -1;
      accountError.remove();
      info = '';
      if (toOverseer()) {
        if (!validate()) return;
        let text = forOverseer(task.value);
        if (text === undefined) return;
        if (!text && !tools.state?.images?.length) return;
        const sendId = ++sendSequence;
        sending.set(sendId, draftForSend());
        const reviewed = tools.state?.document && {
          account: overseer?.overseerAccount?.id || '', model: overseer?.overseerModel?.id || ''
        };
        const { prompt, options } = tools.take(text);
        if (reviewed) text = prompt;
        const expectedRoute = chatRoute();
        task.value = ''; target = remembered; explicit = false; grow(); render();
        post({ type: 'overseerSend', text, sendId, expectedRoute, ...(reviewed ? { reviewed } : {}), ...(options.images ? { images: options.images } : {}), how: sendHow });
        return;
      }
      if (!validate() || starting) return;
      starting = true; start.disabled = true;
      const draft = draftForSend();
      draft.beforeOffline = form.beforeOffline;
      const { prompt, options } = tools.take();
      // AC-259: the field clears the instant the task is sent, and says so until the agent starts
      // (the words come back if it cannot start).
      task.value = '';
      showSent('sending', draft.text);
      sent.draft = draft;
      sent.sendId = ++sendSequence;
      grow();
      if (data) data.defaults = { ...(data.defaults || {}), modeByRepo: WS.remember(data.defaults && data.defaults.modeByRepo, form.repo, form.mode) };
      post({ type: 'start', sendId: sent.sendId, form: { ...form, prompt, ...(selectedBilling && selectedBilling === form.account ? { manualBilling: true } : {}), options: { effort: options.effort, permission_mode: options.permission_mode || taskMode, images: options.images }, program: program.value.trim(), args: args.value.trim() || '[]' } });
    }
    const sentPlaceholder = () => (sent.phase === 'sending' ? 'Sent ✓ — starting the agent…' : 'Sent ✓ — the agent is starting');
    function showSent(phase, text) {
      clearTimeout(sentTimer);
      sent = { phase, text: text ?? sent?.text ?? '' };
      box.dataset.sent = phase;
      // Back to "Send off a task" a moment after the agent started.
      if (phase === 'started') sentTimer = setTimeout(endSent, 2500);
      render();
    }
    function endSent() {
      clearTimeout(sentTimer);
      if (!sent) return;
      sent = null; delete box.dataset.sent;
      render();
    }
    function showSentNote() {
      const words = sent.text.trim().split(/\s+/).join(' ');
      const short = words.length > 60 ? words.slice(0, 59) + '…' : words;
      note.className = 'composer-note sent';
      note.replaceChildren(sent.phase === 'sending' ? el('span', 'mini-dot') : ui.icon('check', 'sm'),
        el('span', null, sent.phase === 'sending' ? `Sent${short ? ` “${short}”` : ''} — starting the agent…` : `Sent${short ? ` “${short}”` : ''} — the agent is starting.`));
    }
    // Draw the chips at once, not only when the host's data arrives (the standalone audit's empty chip boxes).
    render();
    permChip.hidden = true; // Wait for a saved permission or the Ask first fallback.
    // The connection changed: what stops a new agent (the offline reason, or its end) is checked again.
    window.OverseerContinuity?.watch?.(() => { if (data) render(); });
    return {
      open(opts = {}) {
        if (!requested || opts.refresh) { requested = true; post({ type: 'composerData' }); }
        if (opts.repo) { chooseRepo(opts.repo); render(); }
        requestFocus();
      },
      focus() { requestFocus(true); },
      /** The saved permission mode changed (here, in another composer or on the phone). */
      setTaskMode(mode) { if (PERMISSIONS.some(p => p[0] === mode)) { taskMode = mode; renderPermission(); } },
      /** The stored "Follow Overseer's agents" state (changed here or in another window). */
      setFollowOverseerAgents,
      data(d) {
        // Discovery and reconnects republish the same saved default while a draft is being edited.
        const before = agentRoute();
        const keepLocal = localDraft();
        const chosenHere = form.chosenHere;
        const beforeOffline = form.routing === 'manual' && form.harness === window.OverseerContinuity?.LOCAL && form.beforeOffline;
        const sameDefault = data && sameChoice(data.sharedManual, d.sharedManual);
        const keepChoice = sameDefault
          && d.accounts.some(a => a.id === form.account && a.harnesses?.includes(form.harness));
        data = d;
        if (PERMISSIONS.some(p => p[0] === d.taskMode)) taskMode = d.taskMode;
        renderPermission();
        if (typeof d.followOverseerAgents === 'boolean') setFollowOverseerAgents(d.followOverseerAgents);
        window.OverseerContinuity?.accountContext({ accounts: d.accounts, trusted: d.trusted,
          continuity: d.continuity,
          onChange: chooseAutomaticAccount,
          onAdd: () => post({ type: 'command', command: 'overseer.addProfile' }) });
        const def = d.defaults || {};
        if (d.sendTo) { remembered = d.sendTo === 'agent' ? 'agent' : 'overseer'; if (!targetInitialized || (!explicit && emptyDraft())) target = remembered; targetInitialized = true; }
        form = { repo: form.repo || def.repo || d.repos[0]?.path, routing: d.autoRouting && d.autoEnabled === true ? (form.routing || def.routing || 'manual') : 'manual', preferredHarness: form.preferredHarness ?? def.preferredHarness ?? '', harness: form.harness || def.harness, account: form.account || def.account, model: form.model ?? def.model ?? '', mode: form.mode || WS.forRepo(def, form.repo || def.repo || d.repos[0]?.path), approval: form.approval || def.approval, ref: form.ref || '' };
        // A transient discovery failure must not redirect a draft to the next project.
        if (emptyDraft() && form.repo && !selectedRepo()) chooseRepo(d.repos[0]?.path);
        // A local agent's profile may not exist until it first starts. Never substitute a login.
        if (keepLocal || (beforeOffline && sameDefault)) {
          // A draft can hold a temporary destination without pinning it for the next task.
          form.chosenHere = chosenHere;
          if (beforeOffline) form.beforeOffline = beforeOffline;
          render(); grow();
          return;
        }
        // No remembered agent: prefer an installed harness with a signed-in account.
        if (!d.harnesses.some(h => h.harness === form.harness && (h.installed || pinnedTool(h)))) {
          const usable = d.harnesses.filter(h => (h.installed || pinnedTool(h)) && !h.unavailable && h.harness !== 'generic' && h.harness !== 'codex-app');
          form.harness = (usable.find(h => d.accounts.some(a => !a.manualOnly && a.signedIn && (a.harnesses || []).includes(h.harness))) || usable[0] || {}).harness;
        }
        const compatible = d.accounts.filter(a => (a.harnesses || []).includes(form.harness));
        if (!compatible.some(a => a.id === form.account)) {
          const eligible = compatible.filter(a => !a.manualOnly);
          form.account = (eligible.find(a => a.signedIn) || eligible[0])?.id;
        }
        if (!keepChoice && d.sharedManual !== undefined && form.routing !== 'auto' && form.harness !== 'generic') {
          Object.assign(form, d.sharedManual || { account: '', harness: '', model: '' });
        }
        if (d.branches) data.branches = d.branches;
        if (form.routing !== 'auto' && d.sharedManual === undefined && window.OverseerContinuity) window.OverseerContinuity.defaults({ data: d, form });
        guardAgentRefresh(before);
        render(); grow();
      },
      notice(m) {
        if (m.kind === 'overseerChoiceFailed') pendingChoice = undefined;
        if (m.kind === 'overseerDelivery') {
          const draft = sending.get(m.sendId);
          sending.delete(m.sendId);
          if (m.sendId && !draft) return;
          if (m.ok) {
            persistDraft();
            if (m.message && draft?.revision === draftRevision && emptyDraft() && sameDestination(draft)) {
              info = m.message; infoError = false; showInfo();
              setTimeout(() => {
                if (info === m.message && draft.revision === draftRevision && !infoError) { info = ''; validate(); }
              }, 3500);
            }
            return;
          }
          if (draft) recover(draft);
          info = m.message; infoError = true; showInfo();
          return;
        }
        // The field was cleared when the task was sent; anything typed since stays (AC-259).
        if ((m.kind === 'started' || m.kind === 'startFailed') && m.sendId && m.sendId !== sent?.sendId) return;
        if (m.kind === 'started') {
          starting = false;
          // The one-shot choice was consumed. A second draft still protects its own route.
          if (form.beforeOffline && form.beforeOffline === sent?.draft?.beforeOffline) delete form.chosenHere;
          if (!emptyDraft() || (sent?.draft && sent.draft.revision !== draftRevision)) { endSent(); validate(); persistDraft(); return; }
          delete form.chosenHere;
          program.value = ''; target = remembered; explicit = false; showSent('started');
          persistDraft();
          return;
        }
        if (m.kind === 'repo') { if (data) data.repos = [m.repo, ...data.repos.filter(r => r.path !== m.repo.path)]; chooseRepo(m.repo.path); if (picker) closeRepoPicker({ focus: 'task' }); save(); return; }
        if (m.kind === 'repoError') { if (picker) { picker.busy = ''; picker.error = m.message; renderPicker(); } return; }
        if (m.kind === 'pathHints') { if (picker && picker.input.value.trim() === m.input) { picker.hints = m.hints || []; picker.hintsFor = m.input; renderPicker(); } return; }
        if (m.kind === 'branches') { data.branches = m.branches; return; }
        if (m.kind === 'autoRouting') { data.autoEnabled = m.enabled; data.autoRouting = m.enabled; form.routing = m.enabled ? 'auto' : 'manual'; save(); return; }
        if (m.kind === 'model') { form.model = m.model; save(); return; }
        // The window's own line: something said about no agent, or a command that did not work.
        if (m.kind === 'line') { info = m.message; infoError = !!m.error; showInfo(); return; }
        // A start that failed puts the words back (unless something new was typed meanwhile).
        autoAccounts.rollback(m.id);
        window.OverseerContinuity?.rollbackAccounts(m.id);
        autoRenderKey = undefined; renderAuto();
        if (m.id) {
          accountError.replaceChildren(ui.icon('error', 'sm'), el('span', null, m.message));
          note.after(accountError);
          return;
        }
        if (m.kind === 'startFailed' && starting) {
          const draft = sent?.draft;
          starting = false;
          endSent();
          if (draft) recover(draft);
        }
        validate();
        info = m.message;
        infoError = m.kind !== 'info';
        showInfo();
      },
      choosingOverseer(m) {
        const prior = chatRoute();
        if (m.type === 'overseerAccount') {
          const model = m.model ?? (m.id === prior?.account ? prior.model : '');
          pendingChoice = { account: m.id, harness: m.harness, model };
          if (toOverseer() && !emptyDraft()) { draftAccount = m.id; grow(); validate(); }
        } else if (m.type === 'overseerModel' && m.account === prior?.account && typeof m.model === 'string') {
          pendingChoice = { ...prior, model: m.model };
        }
      },
      onState(s) {
        rememberDraftAccount();
        if (sameChoice(pendingChoice, s?.overseerDestination)) pendingChoice = undefined;
        overseer = s;
        overseerHarness = s?.overseerAccount?.harness || 'claude';
        if (!data || !s?.accounts) { tools.refresh(); if (toOverseer()) validate(); }
        if (s && Array.isArray(s.accountGroups) && JSON.stringify([s.accountGroups, s.accounts]) !== JSON.stringify([groupsState, accountsState])) { groupsState = s.accountGroups; accountsState = (s.accounts || []).map(a => ({ id: a.id, name: a.name, account: a.account, usable: a.usable, unusable: a.unusable, signedIn: a.signedIn, signedInKnown: a.signedInKnown, installed: a.installed })); renderUse(); refreshUseMenu(); }
        if (data && s.accounts) {
        data.accounts = s.accounts;
        if (!sameChoice(data.sharedManual, s.sharedManual)) {
          data.sharedManual = s.sharedManual;
          if (form.routing !== 'auto' && s.sharedManual !== undefined && !localDraft()) {
            const before = agentRoute();
            delete form.beforeOffline;
            form.account = s.sharedManual?.account || '';
            form.harness = s.sharedManual?.harness || '';
            form.model = s.sharedManual?.model || '';
            guardAgentRefresh(before);
          }
        }
        window.OverseerContinuity?.accountContext({ accounts: s.accounts });
        render();
      } },
      mentionFiles(m) { tools.files(m); },
      slashCommands(m) { slash.setDescribed(m); },
      /** Where Enter sends this time (New Agent: straight to a new agent), not remembered. */
      setTarget(t) { explicit = true; setTarget(t); requestFocus(); },
      /** Puts words back in the composer for Overseer (after an agent was started by mistake).
       *  `focus: false` when the request came too late: a later view has the keyboard (AC-79). */
      askOverseer(text, { focus = true } = {}) {
        ++draftRevision;
        if (text && (!emptyDraft() || starting)) {
          if (!toOverseer() || text !== task.value) recover({ text, target: 'overseer', explicit: true, images: [], mentions: new Set() });
          return;
        }
        if (!starting) endSent();
        targetInitialized = true; target = 'overseer';
        if (text) task.value = text;
        grow(); render();
        if (focus) task.focus();
      },
    };
  }
  window.OverseerComposer = { create, fuzzy };
})();
