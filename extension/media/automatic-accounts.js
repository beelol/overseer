// Shared Auto/Continuity account defaults. Canonical settings come from the host;
// checkbox requests never grant permission before a confirmed settings update.
(function () {
  function statusText(account) {
    if (account.manualOnly) return 'Manual only · separate billing';
    const known = account.signedInKnown === true || (account.signedInKnown === undefined && typeof account.signedIn === 'boolean');
    const text = known ? (account.signedIn ? 'Signed in' : 'Sign in to use') : 'Sign-in status unavailable';
    if (account.statusDeferred === true && Number.isFinite(account.statusObservedMs) && account.statusObservedMs >= 0) {
      return `Last checked ${new Date(account.statusObservedMs).toLocaleString()}: ${text}`;
    }
    return text;
  }

  function create(initial) {
    const el = window.OverseerUI.el;
    const root = el('div', 'auto-accounts');
    root.setAttribute('role', 'group'); root.setAttribute('aria-label', 'Allowed accounts');
    const unavailable = el('p', 'auto-account-hint');
    const add = el('button', 'link', 'Add account…'); add.type = 'button';
    root.append(unavailable, add);
    let options = {}, exclusions = [], pendingFocus = null;
    const rows = new Map(), pending = new Map();
    const allowed = id => !exclusions.includes(id);
    const trusted = () => options.trusted === true;
    add.onclick = () => { if (trusted() && typeof options.onAdd === 'function') options.onAdd(); };

    function render() {
      const accounts = Array.isArray(options.accounts) ? options.accounts : [];
      const visible = accounts.filter(a => a && typeof a.id === 'string' && a.id && a.id !== 'local-ollama'
        && (a.harnesses || []).some(h => ['codex', 'claude', 'opencode'].includes(h)));
      const ids = new Set(visible.map(a => a.id));
      for (const [id, row] of rows) if (!ids.has(id)) { row.label.remove(); rows.delete(id); pending.delete(id); if (pendingFocus === id) pendingFocus = null; }
      let cursor = root.firstElementChild;
      const seen = new Set();
      for (const account of visible) {
        const id = account.id; if (seen.has(id)) continue; seen.add(id);
        let row = rows.get(id);
        if (!row) {
          const label = el('label', 'auto-account'), check = el('input'); check.type = 'checkbox';
          label.dataset.accountId = id;
          const copy = el('span', 'auto-account-copy'), name = el('span'), detail = el('span', 'detail');
          copy.append(name, detail); label.append(check, copy); row = { label, check, name, detail }; rows.set(id, row);
          check.onchange = () => {
            const requested = check.checked;
            check.checked = allowed(id);
            if (!trusted() || pending.has(id) || typeof options.onChange !== 'function') return;
            if (document.activeElement === check) pendingFocus = id;
            pending.set(id, requested); check.disabled = true;
            options.onChange({ id, allowed: requested });
          };
        }
        const label = account.label || account.name || id;
        row.name.textContent = label; row.check.setAttribute('aria-label', label);
        row.detail.textContent = statusText(account);
        row.check.checked = !account.manualOnly && allowed(id);
        row.check.disabled = !!account.manualOnly || !trusted() || pending.has(id) || typeof options.onChange !== 'function';
        if (row.label !== cursor) root.insertBefore(row.label, cursor);
        cursor = row.label.nextElementSibling;
      }
      unavailable.hidden = rows.size > 0;
      unavailable.textContent = Array.isArray(options.accounts) ? 'No accounts added.' : 'Accounts unavailable.';
      add.disabled = !trusted() || typeof options.onAdd !== 'function';
      if (pendingFocus && !pending.has(pendingFocus)) {
        const row = rows.get(pendingFocus);
        if (row && !row.check.disabled && (document.activeElement === document.body || document.activeElement === row.check)) row.check.focus();
        pendingFocus = null;
      }
    }
    root.update = next => {
      options = { ...options, ...next };
      if (Array.isArray(next.excludedProfiles)) {
        exclusions = [...next.excludedProfiles];
        for (const [id, requested] of pending) if (allowed(id) === requested) pending.delete(id);
      }
      render();
    };
    root.rollback = id => { if (id === undefined) pending.clear(); else pending.delete(id); render(); };
    root.update(initial);
    return root;
  }
  window.OverseerAutomaticAccounts = { create, statusText };
})();
