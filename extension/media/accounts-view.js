// The Accounts side bar's page: the one accounts tree (account-tree.js), drawn from the rows the
// extension sends; checkboxes, actions, menus and drops go back as messages. Which groups and
// providers are folded is kept per window.
(function () {
  const vscode = acquireVsCodeApi();
  const ui = window.OverseerUI;
  const root = document.getElementById('accounts');
  const saved = (() => { try { return vscode.getState() || {}; } catch { return {}; } })();
  const collapsed = new Set(saved.collapsed || []);
  let rows = [];
  const problem = document.getElementById('accounts-problem');
  const say = text => { if (!problem) return; problem.textContent = text || ''; problem.hidden = !text; };
  // A new action clears what the last one could not do.
  const post = m => { if (m.type !== 'ready') say(''); vscode.postMessage(m); };
  const draw = focusId => {
    window.OverseerAccountTree.render(root, rows, {
      label: 'Accounts', collapsed, focusId,
      idFor: r => 'accounts-' + r.id.replace(/[^a-zA-Z0-9_-]/g, '-'),
      onToggle: () => { try { vscode.setState({ ...(vscode.getState() || {}), collapsed: [...collapsed] }); } catch { /* not kept */ } },
      onCheck: (r, checked) => post({ type: 'check', id: r.id, checked }),
      onAction: (r, command) => post({ type: 'run', command, id: r.id }),
      onMenu: (r, anchor) => ui.menu(anchor, r.menu.map(m => (m === 'sep' ? 'sep' : { id: 'accounts-menu-' + m.id.replace(/\./g, '-'), label: m.label, run: () => post({ type: 'run', command: m.id, id: r.id }) })), { label: `${r.label} actions` }),
      onDrop: (from, r) => post({ type: 'drop', from, id: r.id }),
    });
  };
  window.addEventListener('message', e => {
    if (e.data?.type === 'problem') { say(String(e.data.message || '')); return; }
    if (e.data?.type !== 'rows') return;
    const focused = document.activeElement?.dataset?.row;
    rows = e.data.rows || [];
    draw(focused && root.contains(document.activeElement) ? focused : undefined);
  });
  post({ type: 'ready' });
})();
