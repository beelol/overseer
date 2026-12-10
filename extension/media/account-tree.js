// The one accounts tree: the Accounts side bar, an agent's account switcher
// and the usage-limit card's select all draw this, so they look and act the same and never drift.
// Rows come from the shared tree (AccountGroupsText.tree, or the side bar's own rows built from
// it): groups, then providers, then accounts, each indented under its parent with a chevron that
// expands and collapses it, its checkbox (a group's or an account's own switch), its icon, its
// name and only the words a checkbox can't say ("signed out", "not installed", why it can't be
// picked).
//
// A row: { id, kind, label, description?, title?, icon?, logo? (provider id), dim?,
//   plan?, email? (an account's plan chip and gray email, ui.accountTail),
//   usage? (an account's usage reading, drawn under its name by ui.usageChips),
//   check?: { checked, disabled?, label? }, children?: [row], pickable?, selected?,
//   actions?: [{ id, icon, label }] (inline buttons), menu?: [{ id, label } | 'sep'],
//   drag?, drop?, data? }
(function () {
  const ui = window.OverseerUI;
  const el = ui.el;

  /**
   * Draws `rows` into `root`. Drawing again into the same root updates it in place: a row keeps
   * its element by id, so hover, focus and scroll stay, and only a row that changed is refilled.
   * Options: label (the tree's name), collapsed (a Set of row ids folded shut),
   * onToggle(id, collapsed), onCheck(row, checked), onPick(row), onAction(row, actionId, anchor),
   * onMenu(row, anchor), onDrop(fromId, row), idFor(row) (an element id for the row).
   */
  function render(root, rows, opts = {}) {
    const state = mounted(root);
    state.rows = rows;
    state.opts = opts;
    state.collapsed = opts.collapsed || state.collapsed;
    state.tree.setAttribute('aria-label', opts.label || 'Accounts');

    const active = document.activeElement;
    const focusedRow = state.tree.contains(active) ? active.closest('.atree-row') : null;
    const focusedId = focusedRow ? focusedRow.dataset.row : undefined;

    const items = [];
    walk(state, rows, 0, null, items);
    place(state, items);
    state.items = items;

    const wanted = opts.focusId || focusedId;
    const first = items.find(i => (wanted ? i.r.id === wanted : i.r.selected)) || items.find(i => i.r.pickable) || items[0];
    for (const i of items) i.row.tabIndex = -1;
    if (first) first.row.tabIndex = 0;

    const lostFocus = focusedId && !state.tree.contains(document.activeElement);
    if ((opts.focusId || lostFocus) && first) first.row.focus();
    return state.tree;
  }

  function mounted(root) {
    const kept = root.__atree;
    if (kept && kept.tree.parentNode === root) return kept;

    const tree = el('div', 'atree');
    tree.setAttribute('role', 'tree');
    const state = { root, tree, byId: new Map(), items: [], collapsed: new Set(), rows: [], opts: {} };
    tree.addEventListener('keydown', e => onKey(state, e));
    root.replaceChildren(tree);
    root.__atree = state;
    return state;
  }

  function walk(state, list, depth, parent, items) {
    for (const r of list) {
      const kids = r.children || [];
      const open = kids.length > 0 && !state.collapsed.has(r.id);
      const taken = items.some(i => i.r.id === r.id);
      const item = (!taken && state.byId.get(r.id)) || newItem(state, r.id, !taken);
      Object.assign(item, { r, kids, parent, open, depth });

      const look = JSON.stringify([depth, open, kids.length, !!state.opts.onPick, !!state.opts.onMenu, { ...r, children: undefined }]);
      if (item.look !== look) { fill(state, item); item.look = look; }

      items.push(item);
      if (open) walk(state, kids, depth + 1, r, items);
    }
  }

  // Puts the rows in order, moving only those out of place.
  function place(state, items) {
    const keep = new Set(items.map(i => i.row));
    for (const node of [...state.tree.children]) if (!keep.has(node)) node.remove();
    for (const [id, item] of state.byId) if (!keep.has(item.row)) state.byId.delete(id);

    let at = state.tree.firstChild;
    for (const item of items) {
      if (item.row === at) { at = at.nextSibling; continue; }
      state.tree.insertBefore(item.row, at);
    }
  }

  function newItem(state, id, keyed) {
    const row = el('div', 'atree-row');
    const item = { row };
    row.setAttribute('role', 'treeitem');
    row.tabIndex = -1;
    row.dataset.row = id;
    const accountDrag = e => [...e.dataTransfer.types].includes('text/x-overseer-account');

    row.addEventListener('click', () => {
      const o = state.opts, r = item.r;
      focusRow(state, row);
      if (r.pickable && o.onPick) o.onPick(r);
      else if (r.command && o.onAction) o.onAction(r, r.command, row);
      else if (item.kids.length) toggle(state, r);
    });
    row.addEventListener('contextmenu', e => {
      if (!(item.r.menu || []).length || !state.opts.onMenu) return;
      e.preventDefault();
      state.opts.onMenu(item.r, row);
    });
    row.addEventListener('dragstart', e => {
      if (!item.r.drag) return;
      e.dataTransfer.setData('text/x-overseer-account', item.r.id);
      e.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragover', e => {
      if (!item.r.drop || !accountDrag(e)) return;
      e.preventDefault();
      row.classList.add('drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', e => {
      if (!item.r.drop) return;
      e.preventDefault();
      row.classList.remove('drop-target');
      const from = e.dataTransfer.getData('text/x-overseer-account');
      if (from && state.opts.onDrop) state.opts.onDrop(from, item.r);
    });

    if (keyed) state.byId.set(id, item);
    return item;
  }

  const setAttr = (node, name, value) => { if (value === undefined) node.removeAttribute(name); else node.setAttribute(name, value); };

  // Writes a row's look into its element; the element and its own listeners stay.
  function fill(state, item) {
    const { row, r, kids, open, depth } = item, opts = state.opts;
    row.className = `atree-row atree-${r.kind || 'row'}${r.dim ? ' dim' : ''}${r.pickable ? ' pickable' : ''}${r.selected ? ' selected' : ''}`;
    row.setAttribute('aria-level', String(depth + 1));
    const id = opts.idFor ? opts.idFor(r) : undefined;
    if (id) row.id = id; else row.removeAttribute('id');
    setAttr(row, 'aria-expanded', kids.length ? String(open) : undefined);
    setAttr(row, 'aria-selected', r.pickable !== undefined || r.selected !== undefined ? String(!!r.selected) : undefined);
    setAttr(row, 'aria-disabled', r.kind === 'account' && !r.pickable && opts.onPick ? 'true' : undefined);
    row.style.paddingLeft = `${depth * 8}px`;
    row.draggable = !!r.drag;

    const parts = [];
    const twistie = el('span', 'atree-twistie');
    if (kids.length) {
      twistie.append(ui.icon(open ? 'chevron-down' : 'chevron-right', 'sm'));
      twistie.addEventListener('click', e => { e.stopPropagation(); toggle(state, item.r); });
    }
    parts.push(twistie);
    if (r.check) {
      const box = el('span', 'atree-check' + (r.check.checked ? ' checked' : '') + (r.check.disabled ? ' disabled' : ''));
      box.setAttribute('role', 'checkbox'); box.setAttribute('aria-checked', String(!!r.check.checked));
      if (r.check.disabled) box.setAttribute('aria-disabled', 'true');
      box.setAttribute('aria-label', r.check.label || r.label);
      box.title = r.check.label || '';
      if (r.check.checked) box.append(ui.icon('check', 'xs'));
      box.addEventListener('click', e => { e.stopPropagation(); flip(state, item.r); });
      parts.push(box);
    }
    const mark = ui.icon(r.icon || 'blank', 'sm');
    mark.classList?.add('atree-icon');
    // An account: its plan chip, then what a checkbox can't say, then its email in gray at the end.
    const line = [el('span', 'atree-label', r.label)];
    const tail = r.kind === 'account' ? ui.accountTail({ plan: r.plan, email: r.email }) : [];
    if (tail[0] && tail[0].classList.contains('plan-tag')) line.push(tail.shift());
    if (r.description) line.push(el('span', 'atree-desc', r.description));
    line.push(...tail);
    parts.push(mark);
    const usage = r.kind === 'account' && r.usage ? ui.usageWords(r.usage) : '';
    if (usage) {
      // Its usage limits on a short second line under that one (ui.usageChips), so the numbers
      // never take the name's or the email's room.
      const main = el('span', 'atree-main'), firstLine = el('span', 'atree-line');
      firstLine.append(...line);
      main.append(firstLine, ui.usageChips(r.usage));
      parts.push(main);
      row.classList.add('has-usage');
      row.dataset.usage = usage;
    } else {
      parts.push(...line);
      delete row.dataset.usage;
    }
    if (r.selected) parts.push(ui.icon('check', 'sm atree-picked'));
    const tools = el('span', 'atree-actions');
    for (const a of r.actions || []) {
      const b = el('button', 'atree-action'); b.type = 'button'; b.title = a.label; b.setAttribute('aria-label', `${a.label}: ${r.label}`); b.dataset.action = a.id;
      b.append(ui.icon(a.icon, 'sm'));
      b.addEventListener('click', e => { e.stopPropagation(); state.opts.onAction && state.opts.onAction(item.r, a.id, b); });
      tools.append(b);
    }
    if ((r.menu || []).length && opts.onMenu) {
      const more = el('button', 'atree-action atree-more'); more.type = 'button'; more.title = 'More actions'; more.setAttribute('aria-label', `More actions: ${r.label}`);
      more.append(ui.icon('ellipsis', 'sm'));
      more.addEventListener('click', e => { e.stopPropagation(); state.opts.onMenu(item.r, more); });
      tools.append(more);
    }
    if (tools.children.length) parts.push(tools);
    row.replaceChildren(...parts);
    if (!fitted.has(row)) {
      fitted.add(row);
      for (const on of ['pointerenter', 'focusin']) row.addEventListener(on, () => fitWords(row));
      for (const off of ['pointerleave', 'focusout']) row.addEventListener(off, () => unfitWords(row));
    }
    if (row.matches(':hover, :focus-within')) fitWords(row);
    row.title = r.title || (r.description ? `${r.label}: ${r.description}` : r.label);
    row.setAttribute('aria-label', [r.label, r.check ? (r.check.checked ? 'checked' : 'unchecked') : '', r.plan || '', r.description || '', usage, r.email || ''].filter(Boolean).join(', '));
  }

  // Pointing at a row draws its buttons: words they would cut go on a line under the name.
  const fitted = new WeakSet();
  function fitWords(row) {
    const label = row.querySelector(':scope > .atree-label'), desc = row.querySelector(':scope > .atree-desc');
    unfitWords(row);
    if (!label || !desc || !row.querySelector(':scope > .atree-actions')) return;
    const cut = e => e.scrollWidth > e.clientWidth;
    if (!cut(label) && !cut(desc)) return;
    row.classList.add('atree-wrapped');
    desc.style.marginLeft = `${label.offsetLeft - (parseFloat(row.style.paddingLeft) || 0)}px`;
  }
  function unfitWords(row) {
    if (!row.classList.contains('atree-wrapped')) return;
    row.classList.remove('atree-wrapped');
    const desc = row.querySelector(':scope > .atree-desc');
    if (desc) desc.style.removeProperty('margin-left');
  }

  const redraw = (state, focusId) => render(state.root, state.rows, { ...state.opts, collapsed: state.collapsed, focusId });

  // A checkbox answers at once (its owner redraws from the daemon after).
  function flip(state, r) {
    if (!r.check || r.check.disabled || !state.opts.onCheck) return;
    r.check.checked = !r.check.checked;
    state.opts.onCheck(r, r.check.checked);
    redraw(state, r.id);
  }

  function toggle(state, r) {
    const shut = !state.collapsed.has(r.id);
    if (shut) state.collapsed.add(r.id); else state.collapsed.delete(r.id);
    state.opts.onToggle && state.opts.onToggle(r.id, shut);
    redraw(state, r.id);
  }

  function focusRow(state, row) {
    for (const i of state.items) i.row.tabIndex = -1;
    row.tabIndex = 0;
    row.focus({ preventScroll: false });
  }

  function onKey(state, e) {
    const items = state.items;
    const at = items.findIndex(i => i.row === document.activeElement);
    const cur = items[at];
    if (e.key === 'ArrowDown' && items[at + 1]) { focusRow(state, items[at + 1].row); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && at > 0) { focusRow(state, items[at - 1].row); e.preventDefault(); }
    else if (e.key === 'ArrowRight' && cur && cur.kids.length && !cur.open) { toggle(state, cur.r); e.preventDefault(); }
    else if (e.key === 'ArrowLeft' && cur) { if (cur.kids.length && cur.open) toggle(state, cur.r); else { const p = items.find(i => i.r === cur.parent); if (p) focusRow(state, p.row); } e.preventDefault(); }
    else if (e.key === ' ' && cur && cur.r.check) { flip(state, cur.r); e.preventDefault(); }
    else if (e.key === 'Enter' && cur) { cur.row.click(); e.preventDefault(); }
  }

  let open;
  // An agent's open account picker: its menu, the switch it waits for and the refusal it shows.
  let picker;
  function close() {
    if (!open) return;
    open.el.remove();
    open.anchor?.setAttribute('aria-expanded', 'false');
    if (picker && picker.box === open.el) picker = undefined;
    const back = open.returnFocus || open.anchor;
    open = undefined;
    back?.focus?.();
  }
  document.addEventListener('mousedown', e => { if (open && !open.el.contains(e.target) && !open.anchor.contains(e.target)) close(); });
  window.addEventListener('blur', () => close());

  /**
   * The tree in a floating panel under `anchor` (the switcher, the limit card's select): the same
   * rows and options as `render`, with sections ({ head, rows, ...options }) one under another, and
   * an optional footer of plain choices ({ label, checked, onClick }). Escape or a click outside
   * closes it; a pick closes it too, unless its section says `keepOpen`. `avoid`: an element it
   * should not cover when it opens upward.
   */
  function popup(anchor, sections, { label = 'Accounts', footer = [], returnFocus, avoid } = {}) {
    const wasSame = open && open.anchor === anchor;
    close(); ui.closeMenu && ui.closeMenu();
    if (wasSame) return undefined;
    const box = el('div', 'menu atree-popup'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', label);
    const draw = () => {
      box.replaceChildren();
      for (const s of sections) {
        if (s.head) box.append(el('div', 'menu-head', s.head));
        const host = el('div', 'atree-host'); box.append(host);
        const pick = s.keepOpen ? s.onPick : r => { close(); s.onPick(r); };
        render(host, s.rows, { ...s, onPick: s.onPick ? pick : undefined });
      }
      for (const f of footer) {
        if (f === 'sep') { box.append(el('div', 'menu-sep')); continue; }
        const b = el('button', 'menu-item'); b.type = 'button'; if (f.id) b.id = f.id; b.setAttribute('role', 'menuitemcheckbox'); b.setAttribute('aria-checked', String(!!f.checked));
        b.append(ui.icon(f.checked ? 'check' : 'blank', 'sm menu-check'), el('span', 'menu-label', f.label));
        if (f.hint) b.append(el('span', 'menu-hint', f.hint));
        b.addEventListener('click', e => { e.stopPropagation(); close(); f.onClick && f.onClick(); });
        box.append(b);
      }
    };
    draw();
    document.body.append(box);
    const r = anchor.getBoundingClientRect(), mr = box.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, innerWidth - mr.width - 8));
    let top = r.bottom + 4;
    if (top + mr.height > innerHeight - 8) {
      // Opening upward, it never covers `avoid` (the limit card's own words) when there is room
      // above it; otherwise it sits just above the anchor.
      const a = avoid && avoid.getBoundingClientRect();
      top = a && a.top - mr.height - 4 >= 8 ? a.top - mr.height - 4 : Math.max(8, r.top - mr.height - 4);
    }
    box.style.left = left + 'px'; box.style.top = top + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    open = { el: box, anchor, returnFocus };
    box.addEventListener('keydown', e => { if (e.key === 'Escape') { close(); e.preventDefault(); e.stopPropagation(); } });
    (box.querySelector('.atree-row[tabindex="0"]') || box.querySelector('button'))?.focus();
    return box;
  }

  function drawPicker() {
    const p = picker;
    if (!p) return;
    p.note.textContent = p.refused;
    p.note.hidden = !p.refused;
    setAttr(p.box, 'aria-busy', p.pending ? 'true' : undefined);
    const rows = window.AccountGroupsText.switcherRows(p.menu, p.style, { pending: p.pending });
    render(p.host, rows, p.options);
  }

  const samePicker = (owner, run) => !!picker && picker.owner === owner && picker.run === run;

  /**
   * An agent's account picker, wherever its account line is (the Agent view's header, its chat):
   * one list, the Accounts tree. A checkbox is the group's or the account's own switch; a click on
   * an account moves the agent there; a row that can't be picked says why. `send` gets what the
   * owner did: { action: 'switch', profile } | { action: 'enable', kind, id, enabled }. It stays
   * open until the switch is made: `taskMenuUpdate` redraws it from a newer menu and
   * `taskMenuResult` closes it or shows why the switch was refused. `owner` and `run` say whose
   * picker it is (the surface that opened it, and its agent).
   */
  function taskMenu(anchor, menu, send, { style = 'short', idPrefix = 'agent-menu', owner, run } = {}) {
    const W = window.AccountGroupsText;
    const safe = id => id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const options = {
      label: 'Switch to',
      idFor: r => `${idPrefix}-switch-${safe(r.data?.account || r.id)}`,
      onPick: r => {
        const p = picker;
        if (!p || p.pending) return;
        p.pending = r.data.account;
        p.refused = '';
        drawPicker();
        send({ action: 'switch', profile: r.data.account });
      },
      onCheck: (r, enabled) => {
        const p = picker;
        if (!p) return;
        const kind = r.kind === 'group' ? 'group' : 'account';
        const id = kind === 'group' ? r.data.group : r.data.account;
        p.menu = W.switched(p.menu, kind, id, enabled);
        p.refused = '';
        drawPicker();
        send({ action: 'enable', kind, id, enabled });
      },
    };

    const rows = W.switcherRows(menu, style, {});
    const box = popup(anchor, [{ head: 'Switch to', rows, keepOpen: true, ...options }], { label: 'Task account' });
    if (!box) return undefined;

    const host = box.querySelector('.atree-host');
    const note = el('div', 'atree-note');
    note.setAttribute('role', 'alert');
    note.hidden = true;
    host.before(note);
    picker = { box, host, note, menu, style, options, owner, run, pending: '', refused: '' };
    return box;
  }

  /**
   * A newer menu for the owner's open picker (a switch flipped, a sign-in, the agent's account
   * changed): it redraws in place. It closes when its owner shows another agent now, or when the
   * agent is on the account asked for. `anchor`: its button, when the owner drew a new one.
   */
  function taskMenuUpdate(menu, { owner, run, anchor } = {}) {
    const p = picker;
    if (!p || p.owner !== owner) return;
    if (!menu || p.run !== run) { close(); return; }

    if (anchor && open && open.anchor !== anchor) {
      open.anchor = anchor;
      anchor.setAttribute('aria-expanded', 'true');
    }
    p.menu = menu;
    const moved = p.pending && (menu.accounts || []).some(a => a.id === p.pending && a.current);
    if (moved) { close(); return; }
    drawPicker();
  }

  /** How the asked switch ended: `{ ok: true }` closes the picker; `{ refused }` shows why. */
  function taskMenuResult(result) {
    const p = picker;
    if (!p || !p.pending) return;
    if (result && result.runId && p.run && result.runId !== p.run) return;
    if (result && result.ok) { close(); return; }
    p.pending = '';
    p.refused = (result && result.refused) || window.AccountGroupsText.switchRefusal();
    drawPicker();
  }

  window.OverseerAccountTree = { render, popup, close, taskMenu, taskMenuUpdate, taskMenuResult, taskMenuOpen: samePicker };
})();
