// The Hierarchy drawn by Overseer itself (the owner, 2026-11-22): the agents list in the side bar,
// from the rows the extension sends (src/agents-list.js builds them from the native tree's own
// rows, so Needs you, To review, the repositories and the Archived group keep their order, ids and
// folding). What the native tree could not show is drawn here, in the Rows layout the owner picked
// (2026-11-29): per agent its state as a dot at the front, its logo, title and time; a one-line
// summary; then the account it runs on, its label and plan chip as the Accounts list draws them
// (ui.accountTail), and its usage chips (ui.usageChips) where its harness reports them.
//
// A row: { id, kind: 'section'|'repo'|'agent'|'child'|'earlier'|'swarm'|'note', label, title?, aria?,
//   desc? (the native row's description), tone? ('needs'|'review'|'archived'), count?, tally?
//   ({ working, needs, review, failed }), status?, statusText?, harness?, account? ({ label, plan, usage? }),
//   summary?, time?, where?, marks?: [string], uri?, selected?, open?, expandable?, expanded?,
//   children?: [row], actions?: [{ id, icon, label, disabled? }], menu?: [{ id, label, disabled? } | 'sep'] }
(function () {
  const ui = window.OverseerUI;
  const el = ui.el;
  // The state's mark, as the native tree's badges drew it (AC-254's ✦ for done work to review), now
  // at the front and coloured; its words are the row's accessible name and tooltip too.
  const MARK = { working: '', queued: '', needs: '!', review: '✦', done: '✓', failed: '✕', 'failed-seen': '✕', stopped: '■', waiting: '', unknown: '?' };

  function dot(status, text) {
    const d = el('span', `alist-dot s-${status || 'unknown'}`);
    d.setAttribute('role', 'img'); d.setAttribute('aria-label', text || status || 'unknown'); d.title = text || '';
    if (status === 'working' || status === 'queued') d.append(el('span', 'alist-pulse'));
    else if (status === 'waiting') d.append(ui.icon('cloud', 'xs'));
    else d.textContent = MARK[status] ?? '?';
    return d;
  }

  /** The repository's counts as the state marks, each with its number ("● 2  ✦ 1  ✕ 1"). */
  function tally(t) {
    const box = el('span', 'alist-tally');
    for (const [key, status] of [['working', 'working'], ['needs', 'needs'], ['review', 'review'], ['failed', 'failed']]) {
      if (!t || !t[key]) continue;
      const part = el('span', `alist-tally-part s-${status}`);
      part.append(status === 'working' ? el('span', 'alist-tally-pulse') : el('span', 'alist-tally-mark', MARK[status]), el('span', 'alist-tally-n', String(t[key])));
      box.append(part);
    }
    return box;
  }

  /**
   * Draws `rows` into `root`. Options: focusId (the row the keyboard was on), focusAt (its place, for
   * when that row went away), empty
   * ({ text, button? }), onOpen(row), onToggle(row, collapsed), onAction(row, commandId, button),
   * onMenu(row, anchor), onSelect(row), onCommand(commandId) (the empty list's button).
   */
  function render(root, rows, opts = {}) {
    const list = el('div', 'alist');
    list.setAttribute('role', 'tree'); list.setAttribute('aria-label', 'Hierarchy');
    const items = [];
    const draw = (rows, depth, parent, host, group) => {
      for (const r of rows) {
        const top = depth === 0 ? r.label : group;
        const node = row(r, depth, opts, depth === 0 ? '' : group);
        host.append(node);
        items.push({ el: node, r, parent });
        if (r.expandable && r.expanded && (r.children || []).length) {
          const box = el('div', 'alist-group'); box.setAttribute('role', 'group');
          host.append(box);
          draw(r.children, depth + 1, r, box, top);
        }
      }
    };
    draw(rows, 0, null, list, '');
    if (!rows.length && opts.empty) {
      const box = el('div', 'alist-empty');
      box.append(el('p', '', opts.empty.text || ''));
      if (opts.empty.button) {
        const b = el('button', 'btn alist-empty-button', opts.empty.button.label); b.type = 'button';
        b.addEventListener('click', () => opts.onCommand?.(opts.empty.button.command));
        box.append(b);
      }
      list.append(box);
    }
    const focus = (item, scroll = true) => {
      for (const i of items) i.el.tabIndex = -1;
      item.el.tabIndex = 0; item.el.focus({ preventScroll: !scroll });
      if (scroll) item.el.scrollIntoView({ block: 'nearest' });
      opts.onSelect?.(item.r);
    };
    // Typing a row's first letters moves to it, as the tree's keyboard navigation did.
    let typed = '', typedAt = 0;
    // The keys go to the row the keyboard is on: the focused row, or, when the page's own body has the
    // keyboard (a redraw replaced the focused row), the row kept as its place (tabindex 0). The view's
    // page calls this for each key; a key on a row's button or the empty list's button is left alone.
    const key = e => {
      const a = document.activeElement;
      const loose = !a || a === document.body || a === document.documentElement || a === root || a === list || a.id === 'agents';
      let at = items.findIndex(i => i.el === a);
      if (at < 0 && loose) at = items.findIndex(i => i.el.tabIndex === 0);
      const cur = items[at];
      if (!cur) return;
      const page = Math.max(1, Math.floor((document.documentElement.clientHeight || 400) / 40));
      if (e.key === 'ArrowDown' && items[at + 1]) { focus(items[at + 1]); e.preventDefault(); }
      else if (e.key === 'ArrowUp' && at > 0) { focus(items[at - 1]); e.preventDefault(); }
      else if (e.key === 'PageDown') { focus(items[Math.min(items.length - 1, at + page)]); e.preventDefault(); }
      else if (e.key === 'PageUp') { focus(items[Math.max(0, at - page)]); e.preventDefault(); }
      else if (e.key === 'Home') { focus(items[0]); e.preventDefault(); }
      else if (e.key === 'End') { focus(items[items.length - 1]); e.preventDefault(); }
      else if (e.key === 'ArrowRight') {
        if (cur.r.expandable && !cur.r.expanded) opts.onToggle?.(cur.r, false);
        else if (cur.r.expandable && items[at + 1]?.parent === cur.r) focus(items[at + 1]);
        e.preventDefault();
      }
      else if (e.key === 'ArrowLeft') {
        if (cur.r.expandable && cur.r.expanded) opts.onToggle?.(cur.r, true);
        else { const p = items.find(i => i.r === cur.parent); if (p) focus(p); }
        e.preventDefault();
      }
      else if (e.key === 'Enter' || e.key === ' ') {
        if (cur.r.open) opts.onOpen?.(cur.r); else if (cur.r.expandable) opts.onToggle?.(cur.r, cur.r.expanded);
        e.preventDefault();
      }
      else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') { if ((cur.r.menu || []).length) opts.onMenu?.(cur.r, cur.el); e.preventDefault(); }
      else if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        typed = (Date.now() - typedAt > 800 ? '' : typed) + e.key.toLowerCase(); typedAt = Date.now();
        const order = [...items.slice(at + (typed.length === 1 ? 1 : 0)), ...items.slice(0, at + (typed.length === 1 ? 1 : 0))];
        const hit = order.find(i => String(i.r.label || '').toLowerCase().startsWith(typed));
        if (hit) focus(hit);
        e.preventDefault();
      }
    };
    root.replaceChildren(list);
    const target = (opts.focusId && items.find(i => i.r.id === opts.focusId)) || (opts.focusAt >= 0 && items[Math.min(opts.focusAt, items.length - 1)]) ||
      items.find(i => i.r.selected) || items[0];
    // The keyboard stays on the row it was on across a redraw (or the one now in its place, as when an
    // agent is archived with ⌘⌫); that is not the owner choosing a row.
    // A redraw never moves the keyboard itself (only the owner's keys do): the row it was on keeps its
    // place (tabindex 0), and the next key acts on it.
    if (target) target.el.tabIndex = 0;
    return { list, items, focus, key };
  }

  function row(r, depth, opts, group) {
    const kind = r.kind || 'note';
    const e = el('div', `alist-row alist-${kind}${r.tone ? ' tone-' + r.tone : ''}${r.selected ? ' selected' : ''}${r.status ? ' s-' + r.status : ''}`);
    e.setAttribute('role', 'treeitem'); e.setAttribute('aria-level', String(depth + 1)); e.tabIndex = -1;
    Object.assign(e.dataset, { row: r.id, kind, label: r.label || '', group: group || '', desc: r.desc || '' });
    e.style.setProperty('--depth', String(depth));
    if (r.expandable) e.setAttribute('aria-expanded', String(!!r.expanded));
    e.setAttribute('aria-selected', String(!!r.selected));
    e.setAttribute('aria-label', r.aria || [r.label, r.statusText, r.summary, r.account?.label].filter(Boolean).join(', '));
    e.title = r.title || '';
    const twistie = el('span', 'alist-twistie');
    if (r.expandable) {
      twistie.append(ui.icon(r.expanded ? 'chevron-down' : 'chevron-right', 'sm'));
      twistie.addEventListener('click', ev => { ev.stopPropagation(); opts.onToggle?.(r, !!r.expanded); });
    }
    const line = el('div', 'alist-line');
    if (kind === 'section' || kind === 'repo' || kind === 'swarm' || kind === 'note') {
      line.append(twistie);
      if (r.icon) line.append(ui.icon(r.icon, 'sm alist-icon'));
      line.append(el('span', 'alist-label', r.label));
      if (r.count !== undefined) line.append(el('span', 'alist-count', String(r.count)));
      else if (r.tally) line.append(tally(r.tally));
      else if (r.description) line.append(el('span', 'alist-desc', r.description));
      e.append(line);
    } else {
      const mark = r.harness ? ui.harnessMark(r.harness, 14) : ui.icon(r.icon || 'blank', 'sm');
      mark.classList?.add('alist-logo');
      line.append(twistie, dot(r.status, r.statusText), mark, el('span', 'alist-label', r.label), el('span', 'alist-time', r.time || ''));
      e.append(line);
      if (kind !== 'child') {
        // The second line: where (outside its repository) and what it is doing or did.
        const sub = el('div', 'alist-sub');
        // Show requests, reviews and goals in place. A normal row expands its
        // summary on selection. Hovering must not move other rows under the pointer.
        if (!r.where) sub.classList.add(r.marks?.length ? 'with-marks' : 'on-selection');
        if (r.where) sub.append(el('span', 'alist-where', r.where));
        // Nothing to say beyond its title: the state in words, so the line is never empty. A line that
        // quotes the agent or the owner is their content, as in the chat, not Overseer's words.
        const summary = el('span', 'alist-summary' + (r.summary ? '' : ' plain'), r.summary || r.statusText || '');
        if (r.quoted && r.summary) summary.dataset.content = 'quoted';
        // Keep the agent's words on the quoted element, separate from the app's tooltip.
        if (r.summary) summary.title = r.summary;
        sub.append(summary);
        for (const m of r.marks || []) sub.append(el('span', 'alist-chip', m));
        e.append(sub);
        // Then the account it runs on, as the Accounts list draws it: its label and plan chip on a line of
        // their own, so neither is ever cut, and its usage chips on the next (ui.usageChips), one for each
        // window its harness reports. In Needs you and To review the row says where it is instead.
        if (r.account && !r.where) {
          const account = el('div', 'alist-account');
          account.append(el('span', 'alist-account-label', r.account.label), ...ui.accountTail({ plan: r.account.plan }));
          account.title = [r.account.label, r.account.plan, r.account.usage && ui.usageWords(r.account.usage)].filter(Boolean).join(' · ');
          e.append(account);
          if (r.account.usage) {
            const usage = el('div', 'alist-usage');
            usage.append(ui.usageChips(r.account.usage));
            e.append(usage);
          }
        }
      }
    }
    // Its buttons on hover and focus, then its menu (the native tree's inline buttons and context menu).
    const tools = el('span', 'alist-actions');
    for (const a of r.actions || []) {
      const b = ui.iconButton(a.icon, a.label, { cls: 'alist-action' }); b.dataset.command = a.id;
      if (a.disabled) b.disabled = true;
      b.addEventListener('click', ev => { ev.stopPropagation(); opts.onAction?.(r, a.id, b); });
      tools.append(b);
    }
    if ((r.menu || []).length) {
      const more = ui.iconButton('ellipsis', `More actions: ${r.label}`, { cls: 'alist-action alist-more' });
      more.setAttribute('aria-haspopup', 'menu');
      more.addEventListener('click', ev => { ev.stopPropagation(); opts.onMenu?.(r, more, true); });
      tools.append(more);
    }
    if (tools.children.length) line.append(tools);
    e.addEventListener('click', () => {
      for (const x of e.closest('.alist')?.querySelectorAll('.alist-row[tabindex="0"]') || []) x.tabIndex = -1;
      e.tabIndex = 0; e.focus({ preventScroll: true });
      if (r.open) opts.onOpen?.(r);
      else { opts.onSelect?.(r); if (r.expandable) opts.onToggle?.(r, !!r.expanded); }
    });
    // Pointer focus arrives on mouse-down. Selecting then would collapse the
    // previous summary and move this row before mouse-up. The click above
    // selects it after release. Keyboard focus still selects immediately.
    let pointerFocus = false;
    e.addEventListener('mousedown', () => {
      pointerFocus = true;
      setTimeout(() => { pointerFocus = false; }, 0);
    });
    e.addEventListener('focus', () => { if (!pointerFocus) opts.onSelect?.(r); });
    e.addEventListener('contextmenu', ev => { if ((r.menu || []).length) { ev.preventDefault(); opts.onMenu?.(r, e, false, ev); } });
    // Dragged into the editor area, an agent opens there (AC-71), as the tree's rows did.
    if (r.uri) {
      e.draggable = true;
      e.addEventListener('dragstart', ev => {
        // The standalone editor reads ResourceURLs for a workbench resource.
        // The URI comes from the host's virtual chat file for this row.
        if (r.dragKey) ev.dataTransfer.setData('application/x-overseer-agent', r.dragKey);
        ev.dataTransfer.setData('ResourceURLs', JSON.stringify([r.uri]));
        ev.dataTransfer.setData('text/uri-list', r.uri);
        ev.dataTransfer.setData('text/plain', r.uri);
        ev.dataTransfer.effectAllowed = 'copyLink';
      });
    }
    return e;
  }

  window.OverseerAgentsList = { render };
})();
