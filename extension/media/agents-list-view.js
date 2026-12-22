// The Hierarchy's page: the list (agents-list.js) drawn from the rows the extension sends; a click
// opens a row's agent, a chevron folds a group (at once here, remembered by the extension), and a
// row's buttons and menu run the native tree's commands, all as messages naming the row.
//
// The row buttons' guard (the owner, 2026-11-29): when the rows move or go away under the pointer
// (an agent archived or stopped, another starting), a row's buttons do nothing until the pointer has
// moved more than 4 px, so the second click of a double click never acts on the agent that moved
// there. Moving, then clicking, acts as ever.
(function () {
  const vscode = acquireVsCodeApi();
  const ui = window.OverseerUI;
  const root = document.getElementById('agents');
  const post = m => vscode.postMessage(m);
  ui.ownerInput?.(post);
  let rows = [], message = '', empty, shown;
  const SLOP = 4;
  const pointer = { at: undefined, held: undefined };
  document.addEventListener('pointermove', e => {
    pointer.at = { x: e.clientX, y: e.clientY };
    if (pointer.held && Math.hypot(e.clientX - pointer.held.x, e.clientY - pointer.held.y) > SLOP) pointer.held = undefined;
  }, true);
  // A pointer that leaves the list has moved; one over no row holds nothing.
  document.documentElement.addEventListener('pointerleave', () => { pointer.at = undefined; pointer.held = undefined; });
  const held = () => { if (!pointer.held) return false; document.body.dataset.heldClicks = String(Number(document.body.dataset.heldClicks || 0) + 1); return true; };
  const shape = list => { const ids = []; const walk = rs => { for (const r of rs) { ids.push(r.id); if (r.expanded && r.children) walk(r.children); } }; walk(list); return (message ? 'message|' : '') + ids.join('\n'); };
  const find = (list, id) => { for (const r of list) { if (r.id === id) return r; const c = r.children && find(r.children, id); if (c) return c; } return undefined; };
  // Status badges and selected summaries can change row heights while
  // the list IDs stay in the same order. Compare the actual hit target.
  const rowAtPointer = () => pointer.at &&
    document.elementFromPoint(pointer.at.x, pointer.at.y)?.closest('.alist-row')?.dataset.row;
  let drawn;
  // Each key goes to the list (agents-list.js: the row the keyboard is on); a menu's own keys stop at the menu.
  document.addEventListener('keydown', e => drawn?.key(e));
  // The row the owner chose (a click, the keyboard) shows as selected at once, as the tree's did; the
  // extension's next rows say the same.
  const mark = id => {
    const walk = rs => { for (const r of rs) { r.selected = r.id === id; if (r.children) walk(r.children); } };
    walk(rows);
    for (const e of root.querySelectorAll('.alist-row')) { const on = e.dataset.row === id; e.classList.toggle('selected', on); e.setAttribute('aria-selected', String(on)); }
  };
  const draw = () => {
    const previousRow = rowAtPointer();
    // The keyboard's place stays where it was: its row, or the row now in its place when that one went
    // away. A redraw never moves the keyboard itself, so it never takes it from the editor.
    const placed = drawn?.items.find(i => i.el === document.activeElement) || drawn?.items.find(i => i.el.tabIndex === 0);
    const active = placed?.el;
    const focusId = active && find(rows, active.dataset.row) ? active.dataset.row : undefined;
    const focusAt = active && drawn ? drawn.items.indexOf(placed) : -1;
    const host = ui.el('div', 'alist-host');
    if (message) host.append(ui.el('div', 'alist-message', message));
    const body = ui.el('div');
    host.append(body);
    root.replaceChildren(host);
    drawn = window.OverseerAgentsList.render(body, rows, {
      focusId, focusAt, empty,
      onOpen: r => { mark(r.id); post({ type: 'open', id: r.id }); },
      onSelect: r => { mark(r.id); post({ type: 'select', id: r.id }); },
      onCommand: command => post({ type: 'command', command }),
      onToggle: (r, collapse) => {
        r.expanded = !collapse;
        post({ type: 'toggle', id: r.id, collapsed: collapse });
        draw();
      },
      onAction: (r, command) => { if (!held()) post({ type: 'run', id: r.id, command }); },
      onMenu: (r, anchor, button) => {
        if (button && held()) return;
        ui.menu(anchor, r.menu.map(m => m === 'sep' ? 'sep' : { id: 'alist-menu-' + m.id.replace(/\./g, '-'), label: m.label, disabled: m.disabled, why: m.why, run: () => post({ type: 'run', id: r.id, command: m.id }) }), { label: `${r.label} actions`, returnFocus: anchor.closest('.alist-row') || anchor });
      },
    });
    // The rows moved (or one went away) under the pointer: its buttons wait for it to move.
    const now = shape(rows);
    if (shown !== undefined && pointer.at && (now !== shown || previousRow !== rowAtPointer())) pointer.held = { ...pointer.at };
    shown = now;
  };
  window.addEventListener('message', e => {
    const m = e.data;
    if (m?.type === 'rows') {
      rows = m.rows || []; message = m.message || ''; empty = m.empty;
      draw();
    } else if (m?.type === 'focus-row') {
      // Focus the Hierarchy: the keyboard on the row kept as its place, from inside the page.
      const had = root.contains(document.activeElement) ? document.activeElement.closest?.('.alist-row') : null;
      (had || root.querySelector('.alist-row[tabindex="0"]') || root.querySelector('.alist-row'))?.focus({ preventScroll: true });
    } else if (m?.type === 'reveal') {
      const item = drawn?.items.find(i => i.r.id === m.id);
      if (!item) return;
      item.el.scrollIntoView({ block: 'nearest' });
      if (m.focus) drawn.focus(item);
    }
  });
  // Whether this page has the keyboard: the list's keybindings (⌘⌫ archives, Escape clears the search)
  // read it as they read the native tree's focusedView, which a webview view never sets.
  // The view focused (its title clicked, a keyboard command): keys on the page reach the row it had (the
  // key handler above), as the tree's did. The page itself moves the keyboard only on the owner's keys and
  // on Focus the Hierarchy (focus-row), never on a focus event, so it never takes it from the workbench.
  window.addEventListener('blur', () => post({ type: 'focus', focused: false }));
  window.addEventListener('focus', () => post({ type: 'focus', focused: true }));
  post({ type: 'ready' });
  if (document.hasFocus()) post({ type: 'focus', focused: true });
})();
