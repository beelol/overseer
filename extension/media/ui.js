// Shared helpers for Overseer webviews: DOM builders, codicons, status icons, the popup menu,
// short paths, relative times and compact numbers. No dependencies; everything uses textContent.
(function () {
  const ui = {};
  ui.home = window.__overseerHome || '';

  // A drop inside a webview can bypass the workbench's resource handler.
  // Only handle the Hierarchy's format. Leave files and plain text alone.
  ui.agentDrops = post => {
    const type = 'application/x-overseer-agent';
    function accept(e) {
      if (!e.isTrusted || !e.dataTransfer?.types.includes(type)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      if (e.type === 'drop') post({ type: 'agentDrop', key: e.dataTransfer.getData(type) });
    }
    document.addEventListener('dragover', accept, true);
    document.addEventListener('drop', accept, true);
  };

  ui.el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };
  /**
   * R13: tells the extension when the owner points or types in this view (trusted events only, not
   * shortcuts), with when, so a focus Overseer asked for earlier never lands after the owner moved on.
   */
  ui.ownerInput = post => {
    let last = 0;
    const note = e => {
      if (!e.isTrusted || (e.type === 'keydown' && (e.metaKey || e.ctrlKey))) return;
      const at = Date.now(); if (at - last < 200) return; last = at;
      post({ type: 'ownerInput', at });
    };
    document.addEventListener('pointerdown', note, true); document.addEventListener('keydown', note, true);
  };
  ui.icon = (name, cls = '') => { const i = ui.el('span', `codicon codicon-${name} ${cls}`.trim()); i.setAttribute('aria-hidden', 'true'); return i; };
  /** Overseer's own mark in full colour (AC-142; the image is media/overseer-logo.png, set in base.css). Sizes: sm, lg, xl. */
  ui.mark = (cls = '', label) => { const m = ui.el('span', `overseer-mark ${cls}`.trim()); if (label) { m.setAttribute('role', 'img'); m.setAttribute('aria-label', label); } else m.setAttribute('aria-hidden', 'true'); return m; };

  /** Icon-only button: always has an accessible name and a tooltip. */
  ui.iconButton = (icon, label, { cls = '', action, pressed, shortcut } = {}) => {
    const b = ui.el('button', `icon-btn ${cls}`.trim());
    b.type = 'button'; b.setAttribute('aria-label', label); b.title = shortcut ? `${label} (${shortcut})` : label;
    if (action) b.dataset.action = action;
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(!!pressed));
    b.append(ui.icon(icon));
    return b;
  };

  // A deliberate edit stays separate from the active chat draft, even while the queue refreshes.
  let queueEdit, editSequence = 0;
  ui.editQueued = (original, submit) => {
    if (queueEdit) return;
    const editId = ++editSequence;
    const dialog = ui.el('dialog', 'queue-editor');
    const title = ui.el('strong', null, 'Edit queued message');
    dialog.setAttribute('aria-label', title.textContent);
    const field = ui.el('textarea');
    field.rows = 5; field.value = original; field.setAttribute('aria-label', 'Queued message');
    const status = ui.el('div', 'composer-note', 'The original can still send until you save.');
    status.setAttribute('role', 'status');
    const actions = ui.el('div', 'queue-edit-actions');
    const cancel = ui.el('button', 'btn', 'Cancel');
    const save = ui.el('button', 'btn primary', 'Save changes');
    actions.append(cancel, save);
    dialog.append(title, field, status, actions);
    cancel.type = save.type = 'button';
    cancel.onclick = () => dialog.close();
    save.disabled = true;
    field.oninput = () => { save.disabled = !field.value.trim() || field.value.trim() === original; };
    save.onclick = () => {
      save.disabled = true; field.readOnly = true;
      status.textContent = 'Saving…';
      submit({ editId, original, text: field.value.trim() });
    };
    queueEdit = { editId, dialog, status, field };
    dialog.onclose = () => { queueEdit = undefined; dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal(); field.focus();
  };
  ui.queueEditResult = ({ editId, ok, message }) => {
    if (!queueEdit || queueEdit.editId !== editId) return;
    if (ok) { queueEdit.dialog.close(); return; }
    queueEdit.status.classList.add('error');
    queueEdit.status.textContent = message;
    queueEdit.field.readOnly = false;
    queueEdit.field.focus();
  };

  const STATUS_TEXT = { queued: 'Queued', starting: 'Starting', running: 'Running', waiting_for_user: 'Needs you', completed: 'Done', failed: 'Failed', interrupted: 'Stopped', disconnected: 'Disconnected', unknown: 'Unknown' };
  ui.statusText = s => STATUS_TEXT[s] || String(s || 'unknown').replace(/_/g, ' ');
  /** Status icon: a pulsing dot while active, then check / bell / error / stop. */
  ui.status = (status, attention) => {
    const s = ui.el('span', `status st-${status || 'unknown'}`);
    s.setAttribute('role', 'img'); s.setAttribute('aria-label', ui.statusText(status)); s.title = ui.statusText(status);
    if (['running', 'starting', 'queued'].includes(status)) s.append(ui.el('span', 'dot'));
    else s.append(ui.icon({ waiting_for_user: attention === 'permission' ? 'shield' : 'bell-dot', completed: 'check', failed: 'error', disconnected: 'debug-disconnect', interrupted: 'circle-slash' }[status] || 'question', 'sm'));
    return s;
  };

  /** The icon of an agent by the tool it runs on. Tools show no company logo (NOTICE.md): their names say which is which. */
  ui.harnessMark = harness => ui.icon(harness === 'generic' ? 'terminal' : 'hubot', 'sm');
  /**
   * An account's plan and email after its label, the same wherever an account is listed: the plan as an outlined chip, one colour for every plan, then
   * the email in gray at the end, with no separator between them. `email` may say "Not signed in".
   */
  ui.accountTail = ({ plan, email } = {}) => {
    const out = [];
    if (plan) out.push(ui.el('span', 'plan-tag', plan));
    if (email) out.push(ui.el('span', 'account-email', email));
    return out;
  };
  ui.HARNESS = { pi: 'Pi · Local', claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', generic: 'Program' };

  /** ~/…/last/two for paths; the full path belongs in a tooltip. */
  ui.shortPath = (p, keep = 2) => {
    if (!p) return '';
    let s = String(p);
    if (ui.home && s.startsWith(ui.home + '/')) s = '~' + s.slice(ui.home.length);
    const parts = s.split('/').filter(Boolean);
    if (parts.length <= keep + 1) return s;
    return (s.startsWith('~') ? '~/…/' : '…/') + parts.slice(-keep).join('/');
  };
  ui.basename = p => String(p || '').split('/').filter(Boolean).pop() || String(p || '');
  ui.firstLine = (t, max = 120) => { const l = String(t || '').split('\n').find(x => x.trim()) || ''; return l.length > max ? l.slice(0, max - 1).trimEnd() + '…' : l; };
  ui.compact = n => (typeof n !== 'number' ? '' : n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(n));
  ui.ago = ms => {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 45) return 'now'; if (s < 3600) return Math.round(s / 60) + 'm'; if (s < 86400) return Math.round(s / 3600) + 'h';
    if (s < 86400 * 7) return Math.round(s / 86400) + 'd';
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  ui.duration = ms => { if (!ms && ms !== 0) return ''; const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };

  /** The windows of a usage reading still in effect: what the harness reported, less those whose reset has passed. */
  ui.usageNow = u => (u && u.reported ? (u.windows || []) : []).filter(w => Number.isFinite(w.used) && w.used >= 0 && w.used <= 1 && (!w.resets_at_ms || w.resets_at_ms > Date.now()));
  /** Recorded usage consumed; suppress windows whose reset has already passed. */
  ui.usageText = u => {
    if (!u || !u.reported || !u.windows?.length) return '';
    const current = ui.usageNow(u);
    const at = u.observed_ms ? new Date(u.observed_ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    const reported = at ? ` · as of ${at}` : '';
    return (current.length ? current.map(w => `${w.label} ${Math.round(w.used * 100)}% used`).join(' · ') : 'Usage outdated') + reported;
  };
  /** An account's usage for its tooltip; `harness` names who did not report it (Antigravity has no typed usage). */
  ui.usageDetail = (u, harness) => {
    if (!u || !u.reported) return `Usage: not reported by ${(ui.HARNESS && ui.HARNESS[harness]) || 'this harness'}`;
    const at = ms => (ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '');
    return ['Usage (' + (u.source || 'reported') + ')', ...u.windows.map(w => `${w.label}: ${Math.round(w.used * 100)}% used${w.resets_at_ms ? ', resets ' + at(w.resets_at_ms) : ''}`), u.observed_ms ? `As of ${at(u.observed_ms)}` : ''].filter(Boolean).join('\n');
  };
  /** The share of a window at which an account is near its limit: the composer warns, and its usage chip takes the waiting colour. */
  ui.NEAR_LIMIT = 0.9;
  ui.nearLimit = (u, at = ui.NEAR_LIMIT) => (u && u.reported ? (u.windows || []).filter(w => w.used >= at).sort((a, b) => b.used - a.used)[0] : undefined);

  /**
   * An account's usage limits on their own short line (owner's choice: chips under its name): one
   * outlined chip per window its harness reports, by the window's name and the share used, a window
   * near its limit in the waiting colour. Only what the harness reported: a reading with none says
   * "Usage not reported", and one whose windows have all reset says "Usage outdated".
   */
  ui.usageChips = u => {
    const line = ui.el('span', 'usage-chips');
    const now = ui.usageNow(u);
    for (const w of now) {
      const share = Math.round(w.used * 100);
      const chip = ui.el('span', 'usage-tag', `${w.label} ${share}%`);
      chip.title = `${w.label}: ${share}% used`;
      if (w.used >= ui.NEAR_LIMIT) chip.dataset.near = '';
      line.append(chip);
    }
    if (!now.length) line.append(ui.el('span', 'usage-note', ui.usageWords(u)));
    return line;
  };
  /** The same usage in words, for a screen reader. */
  ui.usageWords = u => {
    const now = ui.usageNow(u);
    if (now.length) return now.map(w => `${w.label} ${Math.round(w.used * 100)}% used`).join(', ');
    return u && u.reported && (u.windows || []).length ? 'Usage outdated' : 'Usage not reported';
  };

  /** Popup menu anchored to an element. items: {label, icon?, logo?, hint?, wrap? (hint on its own line, whole), checked?, danger?, disabled?, run()} | 'sep' | {head}. */
  let openMenu;
  ui.closeMenu = () => { if (openMenu) { openMenu.el.remove(); openMenu.anchor?.setAttribute('aria-expanded', 'false'); const a = openMenu.returnFocus || openMenu.anchor; openMenu = undefined; a?.focus?.(); } };
  // returnFocus: where keyboard focus goes after the menu closes (default: its button).
  ui.menu = (anchor, items, { align = 'start', label = 'Menu', returnFocus, expanded } = {}) => {
    const wasSame = openMenu && openMenu.anchor === anchor;
    ui.closeMenu();
    if (wasSame) return;
    const m = ui.el('div', 'menu' + (label === 'Agent' ? ' menu-agent' : '')); m.setAttribute('role', 'menu'); m.setAttribute('aria-label', label);
    const buttons = [], groups = [];
    function appendItems(items, parent) {
      for (const it of items) {
        if (it === 'sep') { parent.append(ui.el('div', 'menu-sep')); continue; }
        if (it.head) { parent.append(ui.el('div', 'menu-head', it.head)); continue; }
        const b = ui.el('button', 'menu-item' + (it.danger ? ' danger' : '') + (it.indent ? ' menu-indent' : '') + (it.wrap ? ' menu-wrap' : ''));
        b.type = 'button'; b.setAttribute('role', it.checked === undefined ? 'menuitem' : it.keep ? 'menuitemcheckbox' : 'menuitemradio');
        if (it.checked !== undefined) b.setAttribute('aria-checked', String(!!it.checked));
        if (it.id) b.id = it.id;
        if (it.title) b.title = it.title;
        if (it.disabled) { b.disabled = true; if (it.why) b.title = it.why; }
        b.append(it.logo || ui.icon(it.checked ? 'check' : it.icon || 'blank', 'sm menu-check'));
        const copy = label === 'Agent' ? ui.el('span', 'menu-copy') : b;
        copy.append(ui.el('span', 'menu-label', it.label));
        if (it.tail) copy.append(...ui.accountTail(it.tail));
        if (copy !== b && it.hint) copy.append(ui.el('span', 'menu-hint', it.hint));
        if (copy !== b) b.append(copy);
        if (it.logo && it.checked) b.append(ui.icon('check', 'sm menu-check'));
        if (copy === b && it.hint) b.append(ui.el('span', 'menu-hint', it.hint));
        parent.append(b); buttons.push(b);
        if (it.children) {
          b.classList.add('menu-group-toggle'); b.setAttribute('aria-expanded', 'false');
          b.append(ui.icon('chevron-down', 'xs'));
          const content = ui.el('div', 'menu-group'); content.hidden = true; content.setAttribute('role', 'group'); content.setAttribute('aria-label', it.label);
          parent.append(content); appendItems(it.children, content);
          const group = { b, content, toggle(open) {
            for (const other of groups) if (other !== group) { other.content.hidden = true; other.b.setAttribute('aria-expanded', 'false'); }
            content.hidden = !open; b.setAttribute('aria-expanded', String(open)); if (m.isConnected) position();
          } }; groups.push(group);
          b.addEventListener('click', e => { e.stopPropagation(); group.toggle(content.hidden); });
          b.addEventListener('keydown', e => { if (e.key === 'ArrowRight') { group.toggle(true); content.querySelector('button:not(:disabled)')?.focus(); e.preventDefault(); e.stopPropagation(); } });
          content.addEventListener('keydown', e => { if (e.key === 'ArrowLeft') { group.toggle(false); b.focus(); e.preventDefault(); e.stopPropagation(); } });
          if (expanded === it.label) group.toggle(true);
        } else if (it.keep) {
          // A checkbox list (the "Use" dropdown): a click ticks it and the menu stays open.
          b.addEventListener('click', e => { e.stopPropagation(); const on = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(on)); b.firstChild.replaceWith(ui.icon(on ? 'check' : 'blank', 'sm menu-check')); it.run && it.run(); });
        } else b.addEventListener('click', e => { e.stopPropagation(); ui.closeMenu(); it.run && it.run(); });
      }
    }
    appendItems(items, m);
    document.body.append(m);
    function position() {
      const r = anchor.getBoundingClientRect(), mr = m.getBoundingClientRect();
      let left = align === 'end' ? r.right - mr.width : r.left;
      left = Math.max(8, Math.min(left, innerWidth - mr.width - 8));
      let top = r.bottom + 4;
      if (top + mr.height > innerHeight - 8) top = Math.max(8, r.top - mr.height - 4);
      m.style.left = left + 'px'; m.style.top = top + 'px';
    } position();
    anchor.setAttribute('aria-expanded', 'true');
    openMenu = { el: m, anchor, returnFocus };
    const enabledButtons = () => buttons.filter(b => !b.disabled && !b.closest('[hidden]'));
    const enabled = enabledButtons();
    (enabled.find(b => b.getAttribute('aria-checked') === 'true') || enabled[0])?.focus();
    m.addEventListener('keydown', e => {
      const enabled = enabledButtons(), i = enabled.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { enabled[(i + 1) % enabled.length]?.focus(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { enabled[(i - 1 + enabled.length) % enabled.length]?.focus(); e.preventDefault(); }
      else if (e.key === 'Escape') { ui.closeMenu(); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === 'Tab') { ui.closeMenu(); }
    });
    return m;
  };
  document.addEventListener('mousedown', e => { if (openMenu && !openMenu.el.contains(e.target) && !openMenu.anchor.contains(e.target)) ui.closeMenu(); });
  window.addEventListener('blur', () => ui.closeMenu());

  /** AC-192 conflict-card controls. Directional choices stay behind a click so the card remains
   * compact; all surfaces send the same daemon action and the daemon owns the outcome. */
  ui.conflictActions = (card, conflict, post) => {
    if (!conflict || conflict.state !== 'open') return undefined;
    const row = ui.el('div', 'proposal-actions conflict-actions');
    const status = ui.el('span', 'proposal-status'); status.setAttribute('role', 'status');
    const all = [];
    const act = (how, keeper) => {
      for (const b of all) b.disabled = true;
      status.textContent = how === 'dismiss' ? 'Dismissing…' : 'Working…';
      post({ type: 'conflictAction', id: conflict.id, how, ...(keeper ? { keeper } : {}) });
    };
    const parties = [
      { id: conflict.run_a, name: conflict.title_a || 'First agent' },
      conflict.run_b && { id: conflict.run_b, name: conflict.title_b || 'Second agent' },
    ].filter(Boolean);
    const choose = (label, how, wording) => {
      const b = ui.el('button', 'btn sm', label); b.type = 'button'; b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false');
      b.addEventListener('click', () => ui.menu(b, parties.map(p => ({ label: wording(p.name), run: () => act(how, p.id) })), { label }));
      all.push(b); row.append(b);
    };
    choose('Assign', 'assign', name => `Give the files to ${name}`);
    choose('Sequence', 'sequence', name => `${name} goes first`);
    choose('Share', 'share', name => `Share ${name}'s diff with the other agent`);
    const dismiss = ui.el('button', 'btn sm', 'Dismiss'); dismiss.type = 'button'; dismiss.addEventListener('click', () => act('dismiss'));
    all.push(dismiss); row.append(dismiss, status);
    card.append(row);
    return row;
  };

  /** Copies text through the host (webviews cannot always write the clipboard). */
  // Reading the conversation wins over every programmatic focus: after the owner clicks outside a
  // message box (to read or select text), nothing moves focus back into it until they click it or type.
  ui.guardFocus = (field, box = field) => {
    const native = field.focus.bind(field);
    let reading = false;
    document.addEventListener('pointerdown', e => { reading = !box.contains(e.target) && !e.target.closest?.('button, input, textarea, select, a, [role="menuitem"]'); }, true);
    document.addEventListener('keydown', e => {
      if (['Shift', 'Meta', 'Control', 'Alt'].includes(e.key) || ((e.metaKey || e.ctrlKey) && /^[ca]$/i.test(e.key)) || /^Arrow|^Page|^Home$|^End$/.test(e.key)) return;
      reading = false;
    }, true);
    field.focus = (...args) => {
      if (reading) return;
      const sel = document.getSelection();
      if (sel && !sel.isCollapsed && !box.contains(sel.anchorNode)) return;
      native(...args);
    };
  };
  ui.copy = (post, text) => post({ type: 'copy', text: String(text) });

  window.OverseerUI = ui;
})();
