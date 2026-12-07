// The one accounts tree: the Accounts side bar, an agent's account switcher
// and the usage-limit card's select all draw this, so they look and act the same and never drift.
// Rows come from the shared tree (AccountGroupsText.tree, or the side bar's own rows built from
// it): groups, then providers, then accounts, each indented under its parent with a chevron that
// expands and collapses it, its checkbox (a group's or an account's own switch, or, where a caller
// says so, whether a task may use it), its icon, its name and only the words a
// checkbox can't say ("signed out", "not installed", why it can't be picked).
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
   * Draws `rows` into `root` (replacing what was there). Options: label (the tree's name),
   * collapsed (a Set of row ids folded shut), onToggle(id, collapsed), onCheck(row, checked),
   * onPick(row), onAction(row, actionId, anchor), onMenu(row, anchor), onDrop(fromId, row),
   * idFor(row) (an element id for the row).
   */
  function render(root, rows, opts = {}) {
    const collapsed = opts.collapsed || new Set();
    const tree = el('div', 'atree'); tree.setAttribute('role', 'tree'); tree.setAttribute('aria-label', opts.label || 'Accounts');
    const items = [];
    const draw = (list, depth, parent) => {
      for (const r of list) {
        const kids = r.children || [];
        const open = kids.length > 0 && !collapsed.has(r.id);
        const row = el('div', `atree-row atree-${r.kind || 'row'}${r.dim ? ' dim' : ''}${r.pickable ? ' pickable' : ''}${r.selected ? ' selected' : ''}`);
        row.setAttribute('role', 'treeitem'); row.setAttribute('aria-level', String(depth + 1)); row.tabIndex = -1;
        row.dataset.row = r.id;
        if (opts.idFor) { const id = opts.idFor(r); if (id) row.id = id; }
        if (kids.length) row.setAttribute('aria-expanded', String(open));
        if (r.pickable !== undefined || r.selected !== undefined) row.setAttribute('aria-selected', String(!!r.selected));
        if (r.dim && r.kind === 'account' && !r.pickable && opts.onPick) row.setAttribute('aria-disabled', 'true');
        row.style.paddingLeft = `${depth * 8}px`;
        const twistie = el('span', 'atree-twistie');
        if (kids.length) {
          twistie.append(ui.icon(open ? 'chevron-down' : 'chevron-right', 'sm'));
          twistie.addEventListener('click', e => { e.stopPropagation(); toggle(r); });
        }
        row.append(twistie);
        if (r.check) {
          const box = el('span', 'atree-check' + (r.check.checked ? ' checked' : '') + (r.check.disabled ? ' disabled' : ''));
          box.setAttribute('role', 'checkbox'); box.setAttribute('aria-checked', String(!!r.check.checked));
          if (r.check.disabled) box.setAttribute('aria-disabled', 'true');
          box.setAttribute('aria-label', r.check.label || r.label);
          box.title = r.check.label || '';
          if (r.check.checked) box.append(ui.icon('check', 'xs'));
          box.addEventListener('click', e => { e.stopPropagation(); flip(r); });
          row.append(box);
        }
        const mark = ui.icon(r.icon || 'blank', 'sm');
        mark.classList?.add('atree-icon');
        // An account: its plan chip, then what a checkbox can't say, then its email in gray at the end.
        const line = [el('span', 'atree-label', r.label)];
        const tail = r.kind === 'account' ? ui.accountTail({ plan: r.plan, email: r.email }) : [];
        if (tail[0] && tail[0].classList.contains('plan-tag')) line.push(tail.shift());
        if (r.description) line.push(el('span', 'atree-desc', r.description));
        line.push(...tail);
        row.append(mark);
        const usage = r.kind === 'account' && r.usage ? ui.usageWords(r.usage) : '';
        if (usage) {
          // Its usage limits on a short second line under that one (ui.usageChips), so the numbers
          // never take the name's or the email's room.
          const main = el('span', 'atree-main'), first = el('span', 'atree-line');
          first.append(...line);
          main.append(first, ui.usageChips(r.usage));
          row.append(main);
          row.classList.add('has-usage');
          row.dataset.usage = usage;
        } else row.append(...line);
        if (r.selected) row.append(ui.icon('check', 'sm atree-picked'));
        const tools = el('span', 'atree-actions');
        for (const a of r.actions || []) {
          const b = el('button', 'atree-action'); b.type = 'button'; b.title = a.label; b.setAttribute('aria-label', `${a.label}: ${r.label}`); b.dataset.action = a.id;
          b.append(ui.icon(a.icon, 'sm'));
          b.addEventListener('click', e => { e.stopPropagation(); opts.onAction && opts.onAction(r, a.id, b); });
          tools.append(b);
        }
        if ((r.menu || []).length && opts.onMenu) {
          const more = el('button', 'atree-action atree-more'); more.type = 'button'; more.title = 'More actions'; more.setAttribute('aria-label', `More actions: ${r.label}`);
          more.append(ui.icon('ellipsis', 'sm'));
          more.addEventListener('click', e => { e.stopPropagation(); opts.onMenu(r, more); });
          tools.append(more);
        }
        if (tools.children.length) row.append(tools);
        row.title = r.title || (r.description ? `${r.label}: ${r.description}` : r.label);
        row.setAttribute('aria-label', [r.label, r.check ? (r.check.checked ? 'checked' : 'unchecked') : '', r.plan || '', r.description || '', usage, r.email || ''].filter(Boolean).join(', '));
        row.addEventListener('click', () => {
          focus(row);
          if (r.pickable && opts.onPick) opts.onPick(r);
          else if (r.command && opts.onAction) opts.onAction(r, r.command, row);
          else if (kids.length) toggle(r);
        });
        row.addEventListener('contextmenu', e => { if ((r.menu || []).length && opts.onMenu) { e.preventDefault(); opts.onMenu(r, row); } });
        if (r.drag) {
          row.draggable = true;
          row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/x-overseer-account', r.id); e.dataTransfer.effectAllowed = 'move'; });
        }
        if (r.drop) {
          row.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('text/x-overseer-account')) { e.preventDefault(); row.classList.add('drop-target'); } });
          row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
          row.addEventListener('drop', e => { e.preventDefault(); row.classList.remove('drop-target'); const from = e.dataTransfer.getData('text/x-overseer-account'); if (from && opts.onDrop) opts.onDrop(from, r); });
        }
        tree.append(row); items.push({ row, r, parent, kids, open });
        if (open) draw(kids, depth + 1, r);
      }
    };
    // A checkbox answers at once (its owner redraws from the daemon after).
    const flip = r => {
      if (!r.check || r.check.disabled || !opts.onCheck) return;
      r.check.checked = !r.check.checked;
      opts.onCheck(r, r.check.checked);
      render(root, rows, { ...opts, collapsed, focusId: r.id });
    };
    const toggle = r => {
      const shut = !collapsed.has(r.id);
      if (shut) collapsed.add(r.id); else collapsed.delete(r.id);
      opts.onToggle && opts.onToggle(r.id, shut);
      render(root, rows, { ...opts, collapsed, focusId: r.id });
    };
    const focus = row => { for (const i of items) i.row.tabIndex = -1; row.tabIndex = 0; row.focus({ preventScroll: false }); };
    draw(rows, 0, null);
    tree.addEventListener('keydown', e => {
      const at = items.findIndex(i => i.row === document.activeElement);
      const cur = items[at];
      if (e.key === 'ArrowDown' && items[at + 1]) { focus(items[at + 1].row); e.preventDefault(); }
      else if (e.key === 'ArrowUp' && at > 0) { focus(items[at - 1].row); e.preventDefault(); }
      else if (e.key === 'ArrowRight' && cur && cur.kids.length && !cur.open) { toggle(cur.r); e.preventDefault(); }
      else if (e.key === 'ArrowLeft' && cur) { if (cur.kids.length && cur.open) toggle(cur.r); else { const p = items.find(i => i.r === cur.parent); if (p) focus(p.row); } e.preventDefault(); }
      else if (e.key === ' ' && cur && cur.r.check) { flip(cur.r); e.preventDefault(); }
      else if (e.key === 'Enter' && cur) { cur.row.click(); e.preventDefault(); }
    });
    root.replaceChildren(tree);
    const first = items.find(i => opts.focusId ? i.r.id === opts.focusId : i.r.selected) || items.find(i => i.r.pickable) || items[0];
    if (first) first.row.tabIndex = 0;
    if (opts.focusId && first) first.row.focus();
    return tree;
  }

  let open;
  function close() { if (!open) return; open.el.remove(); open.anchor?.setAttribute('aria-expanded', 'false'); const back = open.returnFocus || open.anchor; open = undefined; back?.focus?.(); }
  document.addEventListener('mousedown', e => { if (open && !open.el.contains(e.target) && !open.anchor.contains(e.target)) close(); });
  window.addEventListener('blur', () => close());

  /**
   * The tree in a floating panel under `anchor` (the switcher, the limit card's select): the same
   * rows and options as `render`, with sections ({ head, rows, ...options }) one under another, and
   * an optional footer of plain choices ({ label, checked, onClick }). Escape or a click outside
   * closes it; a pick closes it too. `avoid`: an element it should not cover when it opens upward.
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
        render(host, s.rows, { ...s, onPick: s.onPick ? r => { close(); s.onPick(r); } : undefined });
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

  /**
   * An agent's account switcher, wherever its account line is (the Agent view's header, its chat):
   * the one tree twice, "Switch to" (its allowed set; off accounts dimmed with why; a pick moves
   * the task there) and "This agent may use" (a checkbox per group and account). `send` gets what
   * the owner did: { action: 'switch', profile } | { action: 'enable', kind, id, enabled } |
   * { action: 'groups', groups, accounts }.
   */
  function taskMenu(anchor, menu, send, { style = 'short', idPrefix = 'agent-menu' } = {}) {
    const W = window.AccountGroupsText;
    const s = W.switcherRows(menu, style);
    const safe = id => id.replace(/[^a-zA-Z0-9_-]/g, '-');
    const enable = (r, enabled) => send(r.kind === 'group' ? { action: 'enable', kind: 'group', id: r.data.group, enabled } : { action: 'enable', kind: 'account', id: r.data.account, enabled });
    return popup(anchor, [
      { head: 'Switch to', rows: s.switchTo, label: 'Switch to', idFor: r => `${idPrefix}-switch-${safe(r.data?.account || r.id)}`,
        onPick: r => send({ action: 'switch', profile: r.data.account }), onCheck: enable },
      // Its groups start folded: a group's checkbox takes the whole group; unfold for one account.
      { head: 'This agent may use', rows: s.mayUse, label: 'This agent may use', collapsed: new Set(s.mayUse.map(r => r.id)), idFor: r => `${idPrefix}-use-${safe(r.data?.account || r.data?.group || r.id)}`,
        onCheck: (r, on) => {
          if (r.kind === 'group') send({ action: 'groups', groups: on ? [...new Set([...s.allowedGroups, r.data.group])] : s.allowedGroups.filter(x => x !== r.data.group), accounts: s.narrowed || undefined });
          else send({ action: 'groups', groups: s.allowedGroups, accounts: on ? [...new Set([...s.inSetIds, r.data.account])] : s.inSetIds.filter(x => x !== r.data.account) });
        } },
    ], { label: 'Task account' });
  }

  window.OverseerAccountTree = { render, popup, close, taskMenu };
})();
