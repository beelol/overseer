// New Task form (AC-47): repository, harness and account are chosen from rounded tiles with
// icons, status and capability hints; each tile group is an ARIA radiogroup (arrow keys move,
// Space/Enter choose, Tab moves between groups). Only compatible accounts are offered for
// the chosen harness (docs/rfcs/account-governance.md). Theme tokens only.
(function () {
  const vscode = acquireVsCodeApi();
  window.overseerApi = vscode; // shared with continuity.js
  const C = window.OverseerContinuity; // Gate L: local models, and what cannot be reached
  const saved = vscode.getState() || {};
  let data = { repos: [], harnesses: [], accounts: [], branches: {}, trusted: true };
  const form = { piMode: saved.piMode === 'plan' ? 'plan' : 'manual', repo: saved.repo, routing: saved.routing || 'manual', preferredHarness: saved.preferredHarness || '', harness: saved.harness, account: saved.account, mode: saved.mode || 'worktree', ref: saved.ref || '', model: saved.model || '', effort: saved.effort || '', custom: saved.custom || false, approval: saved.approval || 'on-request', prompt: saved.prompt || '', program: saved.program || '', args: saved.args || '[]' };
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const persist = () => vscode.setState({ ...form });
  const ui = window.OverseerUI;
  const WS = window.OverseerWorkspaceChoice;
  /** Another repository: its own last Local/Worktree choice, from its HEAD. */
  const chooseRepo = repo => { form.repo = repo; form.mode = WS.forRepo(data.defaults, repo); form.ref = ''; };
  const ICON = { repo: 'repo', folder: 'folder-opened', worktree: 'git-branch', current: 'repo', 'on-request': 'shield', untrusted: 'shield', never: 'circle-slash' };

  /** Renders a radiogroup of tiles. items: { value, title, sub, hints[], status, icon, disabled, why } */
  function tiles(container, label, items, value, onPick) {
    container.replaceChildren();
    container.setAttribute('role', 'radiogroup'); container.setAttribute('aria-label', label);
    const enabled = items.filter(i => !i.disabled);
    const current = items.find(i => i.value === value && !i.disabled) || null;
    items.forEach(item => {
      const t = el('div', 'tile' + (item.disabled ? ' disabled' : '') + (current === item ? ' selected' : ''));
      t.setAttribute('role', 'radio'); t.setAttribute('aria-checked', String(current === item)); t.dataset.value = item.value;
      if (item.disabled) t.setAttribute('aria-disabled', 'true');
      t.tabIndex = item.disabled ? -1 : (current ? (current === item ? 0 : -1) : (enabled[0] === item ? 0 : -1));
      const icon = el('span', 'tile-icon'); icon.setAttribute('aria-hidden', 'true');
      icon.append(item.logo || ui.icon(item.icon || 'circle-small', 'sm'));
      const body = el('div', 'tile-body');
      const head = el('div', 'tile-title');
      head.append(el('span', null, item.title));
      if (item.status) { const st = el('span', 'dot ' + item.status.cls); st.title = item.status.text; st.setAttribute('aria-hidden', 'true'); head.append(st); }
      body.append(head);
      if (item.sub) { const sub = el('div', 'tile-sub', item.sub); if (item.subTitle) sub.title = item.subTitle; body.append(sub); }
      if (item.disabled && item.why) body.append(el('div', 'tile-why', item.why));
      if (item.tip) t.title = item.tip;
      t.append(icon, body);
      t.setAttribute('aria-label', [item.title, item.status?.text, item.sub, ...(item.hints || []), item.disabled ? 'unavailable: ' + (item.why || '') : ''].filter(Boolean).join(', '));
      if (!item.disabled) t.addEventListener('click', () => onPick(item.value));
      container.append(t);
    });
    container.onkeydown = e => {
      const list = [...container.querySelectorAll('.tile:not(.disabled)')];
      const i = list.indexOf(document.activeElement);
      if (i < 0) return;
      let next;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = list[(i + 1) % list.length];
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = list[(i - 1 + list.length) % list.length];
      else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onPick(list[i].dataset.value); container.querySelector(`[data-value="${CSS.escape(list[i].dataset.value)}"]`)?.focus(); return; }
      if (next) { e.preventDefault(); for (const x of list) x.tabIndex = -1; next.tabIndex = 0; next.focus(); onPick(next.dataset.value, true); container.querySelector(`[data-value="${CSS.escape(next.dataset.value)}"]`)?.focus(); }
    };
  }

  function render() {
    // Re-rendering replaces tiles; keep keyboard focus on the same tile (or field).
    const active = document.activeElement;
    const keep = active?.closest?.('[role=radiogroup]') ? { group: active.closest('[role=radiogroup]').id, value: active.dataset.value } : undefined;
    renderAll();
    if (keep) document.getElementById(keep.group)?.querySelector(`[data-value="${CSS.escape(keep.value || '')}"]`)?.focus();
  }
  function renderAll() {
    const repoItems = data.repos.map(r => ({ value: r.path, title: r.name, sub: r.branch || 'detached', subTitle: r.path, tip: `${r.path}${r.branch ? ' · ' + r.branch : ''}`, icon: ICON.repo, hints: [r.branch ? 'on ' + r.branch : 'detached', r.source] }));
    repoItems.push({ value: '__browse__', title: 'Choose…', sub: 'Any Git repository', icon: ICON.folder });
    tiles($('repos'), 'Repository', repoItems, form.repo, (v, moving) => { if (v === '__browse__') { if (!moving) vscode.postMessage({ type: 'browse' }); return; } chooseRepo(v); persist(); vscode.postMessage({ type: 'branches', repo: v }); render(); });
    // Auto routing is unfinished in this build: offered only when its setting is on (AC-204).
    const autoTile = data.autoRouting && data.autoEnabled === true ? [{ value: '__auto__', title: 'Auto routing', icon: 'sparkle', sub: 'Picks the agent, model and effort per work unit', tip: 'Uses available signed-in accounts and local usage evidence' }] : [];
    tiles($('harnesses'), 'Agent', [...autoTile, ...data.harnesses.map(h => ({ value: h.harness, title: h.label, logo: ui.harnessMark(h.harness), sub: h.installed ? String(h.version || 'installed').split(' ')[0] : h.unavailable ? h.unavailable.hint : 'not installed', tip: [h.label, h.version, ...(h.hints || [])].filter(Boolean).join(' · '),
      status: !h.installed ? { cls: 'off', text: h.unavailable ? h.unavailable.hint : 'not installed' } : blocked(h.harness) ? { cls: 'warn', text: 'offline' } : { cls: 'ok', text: 'ready' }, hints: h.hints, disabled: !h.installed || !!blocked(h.harness), why: h.installed ? blocked(h.harness) || '' : h.unavailable ? h.unavailable.why : 'Not installed' }))], form.routing === 'auto' ? '__auto__' : form.harness,
      v => {
        if (v !== form.harness || form.routing === 'auto') resetModel();
        form.routing = v === '__auto__' ? 'auto' : 'manual';
        if (v !== '__auto__') form.harness = v;
        if (local()) chooseAccount(pi() ? undefined : C.LOCAL_ACCOUNT);
        else if (!compatible().some(a => a.id === form.account && available(a))) chooseAccount(compatible().find(available)?.id);
        persist(); render();
      });
    const accounts = compatible();
    $('account-section').hidden = form.routing === 'auto' || !form.harness || form.harness === 'generic' || local();
    renderLocal();
    $('pi-options').hidden = !pi();
    $('pi-mode').value = form.piMode;
    $('generic-section').hidden = form.routing === 'auto' || form.harness !== 'generic';
    $('approval-section').hidden = form.routing === 'auto' || !['codex', 'codex-app'].includes(form.harness);
    $('auto-preference').hidden = form.routing !== 'auto';
    $('preferred-harness').value = form.preferredHarness;
    const account = accounts.find(a => a.id === form.account);
    renderModels(account);
    tiles($('accounts'), 'Account', accounts.map(a => ({ value: a.id, title: a.name, logo: ui.icon('account', 'sm'), sub: (a.account && a.account.email ? a.short : [a.plan, a.kind === 'follows-app' ? 'desktop login' : ''].filter(Boolean).join(' · ')) || (a.signedIn ? 'signed in' : ''),
      tip: `${a.label || a.name}: ${a.signedIn ? 'signed in' : 'not signed in'}${a.fingerprint ? ' · id ' + a.fingerprint : ''}${a.kind === 'follows-app' ? '\nFollows the desktop app login and changes when the app switches accounts' : '\nFixed account with its own credential folder'}`,
      status: a.unusable ? { cls: 'off', text: a.unusable } : a.signedIn ? { cls: 'ok', text: 'signed in' } : { cls: 'warn', text: 'not signed in' }, hints: [a.plan, a.fingerprint && 'id ' + a.fingerprint].filter(Boolean),
      disabled: !available(a), why: a.unusable || (a.signedIn ? '' : 'Sign in first') })), form.account, v => {
        chooseAccount(v); persist(); render();
      });
    $('no-accounts').hidden = form.routing === 'auto' || !form.harness || form.harness === 'generic' || local() || accounts.length > 0;
    tiles($('modes'), 'Workspace', [
      { value: 'worktree', title: WS.CHOICES.worktree.label, icon: WS.CHOICES.worktree.icon, sub: 'Default', tip: WS.CHOICES.worktree.detail },
      { value: 'current', title: WS.CHOICES.current.label, icon: WS.CHOICES.current.icon, sub: 'Your checkout', tip: 'Works in your checkout. Existing staged, unstaged, untracked and unsaved work is recorded and preserved' },
    ], form.mode, v => { form.mode = v; persist(); render(); });
    $('ref-row').hidden = form.mode !== 'worktree';
    const refs = $('ref'); const branches = data.branches[form.repo] || { branches: [], head: '' };
    refs.replaceChildren(el('option', null, `HEAD (${branches.head || 'current'})`));
    refs.options[0].value = '';
    for (const b of branches.branches) { const o = el('option', null, b); o.value = b; refs.append(o); }
    refs.value = branches.branches.includes(form.ref) ? form.ref : '';
    tiles($('approvals'), 'Codex approval policy', [
      { value: 'on-request', title: 'On request', icon: ICON['on-request'], sub: 'Recommended', tip: 'The model asks when it needs to leave the sandbox' },
      { value: 'untrusted', title: 'Untrusted', icon: ICON.untrusted, sub: 'Ask more often', tip: 'Ask before anything that is not a known read-only command' },
      { value: 'never', title: 'Never ask', icon: ICON.never, sub: 'Sandbox only', tip: 'Sandbox limits apply; no approval requests' },
    ], form.approval, v => { form.approval = v; persist(); render(); });
    const autoAccounts = data.accounts.filter(a => a.id !== 'local-ollama' && ((a.signedIn && (a.harnesses || []).some(h => ['codex', 'claude'].includes(h))) || (a.installed && (a.harnesses || []).includes('opencode'))));
    const customMissing = !$('model-wrap').hidden && form.custom && !form.model.trim();
    const ready = !customMissing && !!form.repo && (form.routing === 'auto' ? !!form.prompt.trim() && autoAccounts.length > 0 && autoAccounts.length <= 8 : !!form.harness && (form.harness === 'generic' ? !!form.program : local() ? !localProblem() && !!form.prompt.trim() : available(account) && !!form.prompt.trim()) && !blocked(form.harness)) && data.trusted;
    $('start').disabled = !ready;
    $('start-why').textContent = !data.trusted ? 'Trust this workspace to start agents' : !form.repo ? 'Choose a repository' : form.routing === 'auto' ? (!autoAccounts.length ? 'Connect Codex or Claude Code, or set up a project-local OpenCode route' : autoAccounts.length > 8 ? 'Auto routing supports up to eight accounts' : !form.prompt.trim() ? 'Describe the task' : '') : !form.harness ? 'Choose an agent' : blocked(form.harness) ? blocked(form.harness) : local() && localProblem() ? localProblem() : form.harness !== 'generic' && !local() && !available(account) ? 'Choose an available signed-in account' : customMissing ? 'Enter a model ID or select Default' : form.harness === 'generic' ? (form.program ? '' : 'Enter the program path') : !form.prompt.trim() ? 'Describe the task' : '';
    document.body.dataset.ready = '1';
  }
  function compatible() { return data.accounts.filter(a => (a.harnesses || []).includes(form.harness)); }

  const available = account => !!account?.signedIn && !account.unusable;
  function resetModel() { form.model = ''; form.effort = ''; form.custom = false; }
  function chooseAccount(id) {
    if (form.account !== id) resetModel();
    form.account = id;
  }

  function renderModels(account) {
    const show = form.routing !== 'auto' && !local() && form.harness !== 'generic' && available(account);
    $('model-wrap').hidden = !show;
    if (!show) return;

    const catalog = account.modelCatalog;
    const models = (catalog?.models || []).filter(m => m.id);
    const recommended = catalog?.models?.find(m => m.isDefault);
    const label = recommended?.label || recommended?.resolved || recommended?.id;
    const picker = $('model');
    picker.replaceChildren(new Option(label ? 'Default · ' + label : 'Default', ''));
    for (const model of models) picker.add(new Option(model.label || model.id, model.id));
    picker.add(new Option('Other model…', '__custom__'));
    if (form.model && !models.some(m => m.id === form.model)) form.custom = true;
    picker.value = form.custom ? '__custom__' : form.model;
    $('custom-wrap').hidden = !form.custom;
    if ($('custom-model').value !== form.model) $('custom-model').value = form.model;

    const levels = window.OverseerPromptTools.effortsFor(form.harness, catalog, form.model);
    if (form.effort && !levels.includes(form.effort)) { form.effort = ''; persist(); }
    $('effort-wrap').hidden = !levels.length;
    $('effort').replaceChildren(new Option('Default', ''), ...levels.map(level => new Option(level, level)));
    $('effort').value = form.effort;
  }

  // ---- Continuity (Gate L) ----
  const pi = () => form.routing !== 'auto' && form.harness === 'pi';
  const local = () => !!C && form.routing !== 'auto' && (form.harness === C.LOCAL || pi());
  const piModels = choices => choices.models.filter(m => m.installed && m.tools);
  const blocked = harness => (C ? C.blocked(harness, data) : undefined);
  /** Why a local agent cannot start now, or ''. */
  function localProblem() {
    const c = C.choices(data);
    if (pi() && !data.harnesses.some(h => h.harness === 'pi' && h.installed)) return 'Pi is unavailable. Choose another agent.';
    if (!c.running) return c.ollama;
    if (pi() && !piModels(c).some(m => form.model === 'ollama/' + m.tag)) {
      return piModels(c).length ? 'Choose an installed Ollama model' : 'Pi needs an installed Ollama model with tool support';
    }
    const chosen = form.model && c.models.find(m => `ollama/${m.tag}` === form.model);
    if (form.model && !chosen) return `${form.model.replace(/^ollama\//, '')} is not installed in Ollama`;
    if (chosen && !chosen.badge.usable) return chosen.badge.detail;
    if (!form.model && !c.pick) return `No local model can run now${c.why_no_pick ? ` (${c.why_no_pick})` : ''}`;
    return '';
  }
  /** Local models as tiles, each with its fit badge; what cannot run says why. */
  function renderLocal() {
    const section = $('local-section');
    if (!section) return;
    section.hidden = !local();
    if (!local()) return;
    const c = C.choices(data);
    const items = [{ value: '', title: 'Best fit', icon: 'sparkle', sub: c.pick ? `${c.pick.label} · ${c.pick.runtimeLabel} · ${Math.round(c.pick.context / 1024)}k` : 'none fits now', tip: c.pick ? 'The best verified model that fits the memory free now' : c.why_no_pick, disabled: !c.pick, why: c.pick ? '' : (c.why_no_pick || 'No model fits'),
      status: c.pick ? { cls: 'ok', text: 'fits' } : { cls: 'off', text: 'none fits' } },
      ...(pi() ? piModels(c) : c.models).map(m => ({ value: `ollama/${m.tag}`, title: m.tag, icon: 'server', sub: [m.badge.badge, m.badge.mark].filter(Boolean).join(' · '), tip: m.badge.detail, disabled: !m.badge.usable, why: m.badge.usable ? '' : m.badge.detail,
        status: m.badge.usable ? { cls: m.badge.tone === 'ok' ? 'ok' : 'warn', text: m.badge.badge } : { cls: 'off', text: m.badge.badge }, hints: [m.badge.badge, m.badge.mark].filter(Boolean) }))];
    tiles($('local-models'), 'Local model', pi() ? items.slice(1) : items, form.model || '', v => { form.model = v; persist(); render(); });
    const why = $('local-why'); why.hidden = c.running; why.textContent = c.running ? '' : `${c.ollama}.`;
  }
  if (C) C.watch(() => { if (data.continuity !== undefined || C.data()) render(); });

  $('model').addEventListener('change', () => {
    form.custom = $('model').value === '__custom__';
    form.model = form.custom ? '' : $('model').value;
    persist(); render();
    if (form.custom) $('custom-model').focus();
  });
  $('pi-mode').addEventListener('change', () => { form.piMode = $('pi-mode').value; persist(); });
  $('effort').addEventListener('change', () => { form.effort = $('effort').value; persist(); });
  for (const [id, key] of [['custom-model', 'model'], ['prompt', 'prompt'], ['program', 'program'], ['args', 'args']]) {
    $(id).value = form[key];
    $(id).addEventListener('input', () => { form[key] = $(id).value; persist(); render(); });
  }
  $('ref').addEventListener('change', () => { form.ref = $('ref').value; persist(); });
  $('preferred-harness').addEventListener('change', () => { form.preferredHarness = $('preferred-harness').value; persist(); });
  $('close-form').addEventListener('click', () => vscode.postMessage({ type: 'close' }));
  $('start').addEventListener('click', () => {
    if ($('start').disabled) return;
    const { effort, custom, ...task } = form;
    vscode.postMessage({ type: 'start', form: { ...task, model: task.model.trim(), options: pi() ? { permission_mode: form.piMode } : { effort: effort || undefined } } });
  });
  $('prompt').addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); $('start').click(); } });
  window.addEventListener('message', e => {
    const m = e.data;
    if (m.type === 'data') { data = { ...data, ...m.data };
      C?.accountContext({ accounts: data.accounts, trusted: data.trusted, continuity: data.continuity,
        onChange: choice => vscode.postMessage({ type: 'composerAutoAccount', ...choice }),
        onAdd: () => vscode.postMessage({ type: 'command', command: 'overseer.addProfile' }) }); if (!(data.autoRouting && data.autoEnabled === true) && form.routing === 'auto') { form.routing = 'manual'; persist(); } if (!form.repo && data.repos[0]) { chooseRepo(data.repos[0].path); vscode.postMessage({ type: 'branches', repo: form.repo }); } else if (!saved.mode) form.mode = WS.forRepo(data.defaults, form.repo); render(); }
    else if (m.type === 'accountCatalog') {
      data.accounts = m.accounts; data.trusted = m.trusted;
      if (form.account && !local() && !compatible().some(a => a.id === form.account)) {
        chooseAccount(undefined); persist();
      }
      C?.accountContext({ accounts: data.accounts, trusted: data.trusted });
      render();
    }
    else if (m.type === 'branches') { data.branches[m.repo] = m.info; render(); }
    else if (m.type === 'repoAdded') { if (!data.repos.some(r => r.path === m.repo.path)) data.repos.push(m.repo); chooseRepo(m.repo.path); persist(); vscode.postMessage({ type: 'branches', repo: form.repo }); render(); }
    else if (m.type === 'error') { C?.rollbackAccounts(m.accountId); $('error').textContent = m.message; $('error').hidden = false; }
    else if (m.type === 'started') { form.prompt = ''; $('prompt').value = ''; persist(); }
  });
  vscode.postMessage({ type: 'ready' });
})();
