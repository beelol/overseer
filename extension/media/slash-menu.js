// "/" menu for an agent's reply box (G3 of the standalone audit). It lists what the harness itself
// reports: for Claude Code, the commands and skills its `system/init` names for this session (the
// daemon keeps the latest list with the run as a `harness_commands` event), described by Claude
// Code's own `initialize` answer read in the agent's worktree. Commands whose UX needs Claude Code's
// own terminal (`terminal_slash_commands`) are not offered. Picking one inserts `/name ` and the
// message is sent to the harness unchanged. Codex and OpenCode report no commands that run through
// Overseer's headless turns, so the menu says so instead of offering any.
(function (global) {
  const NOTES = {
    codex: "Codex runs its / commands only in its own terminal. This message goes to Codex as written.",
    'codex-app': "Codex runs its / commands only in its own terminal. This message goes to Codex as written.",
    opencode: "OpenCode's / commands do not run through Overseer yet. This message goes to OpenCode as written.",
    'opencode-serve': "OpenCode's / commands do not run through Overseer yet. This message goes to OpenCode as written.",
  };
  const KINDS = { skill: 'Skill', builtin: 'Built-in', mcp: 'MCP', command: 'Command' };

  /**
   * The menu's contents. reported: the latest harness_commands payload; described: the harness's
   * {name, description, hint, builtin} rows (or undefined while unread).
   * Returns { items: [{name, description, hint, kind}], note?, loading? }.
   */
  function catalog(harness, reported, described) {
    if (harness !== 'claude') return { items: [], note: NOTES[harness] || '' };
    const about = new Map((described || []).map(c => [c.name, c]));
    const hidden = new Set(reported?.terminal || []);
    const skills = new Set(reported?.skills || []);
    // The session's own list decides what is offered; the descriptions only add words to it.
    const names = reported ? (reported.slash_commands || []) : (described || []).map(c => c.name);
    const items = names.filter(n => !hidden.has(n)).map(name => {
      const d = about.get(name) || {};
      const kind = skills.has(name) || d.skill ? 'skill' : /^mcp__/.test(name) ? 'mcp' : d.builtin ? 'builtin' : 'command';
      return { name, description: d.description || '', hint: d.hint || '', kind };
    });
    if (!reported && !described) return { items, loading: true };
    return { items, note: items.length ? '' : 'Claude Code reported no commands for this agent.' };
  }

  /** "/query" being typed at the very start of the message (Claude Code reads a command only there). */
  function slashQuery(value, caret) {
    const before = String(value).slice(0, caret);
    const m = /^\/([\w.:-]*)$/u.exec(before);
    return m ? { query: m[1], start: 0, end: caret } : null;
  }

  /** Names starting with the query first, then names containing it, then descriptions mentioning it. */
  function filter(items, query) {
    const q = String(query || '').toLowerCase();
    if (!q) return items.slice();
    const rank = it => { const n = it.name.toLowerCase(); return n.startsWith(q) ? 0 : n.split(/[:_-]/).some(p => p.startsWith(q)) ? 1 : n.includes(q) ? 2 : (it.description || '').toLowerCase().includes(q) ? 3 : 9; };
    return items.map((it, i) => [rank(it), i, it]).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  }

  /** The text after a pick: "/name " in place of what was typed, the rest of the message kept. */
  function insert(value, at, name) {
    const rest = String(value).slice(at.end).replace(/^\s+/, '');
    return { value: `/${name} ${rest}`, caret: name.length + 2 };
  }

  /**
   * The harness whose "/" menu a new agent's first message gets in the New Agent composer: the
   * agent's chosen harness once an account and a folder are chosen, as an agent's reply box gets
   * its run's. Overseer's own conversation and Auto routing (no harness chosen yet) get none.
   */
  function composerHarness(target, form) {
    return (target === 'agent' && form.routing !== 'auto' && form.account && form.repo && form.harness) || undefined;
  }

  /**
   * textarea: the reply box. ctx: { harness(), runId(), post(msg) }.
   * Returns { setReported(payload), setDescribed(msg), reset(), open: () => bool }.
   */
  function create(textarea, ctx) {
    const ui = global.OverseerUI, el = ui.el;
    const pop = el('div', 'slash-pop'); pop.hidden = true; pop.id = (ctx.idPrefix || '') + 'slash-menu';
    pop.setAttribute('role', 'listbox'); pop.setAttribute('aria-label', 'Commands');
    global.document.body.append(pop);
    let reported, described, asked, at = null, shown = [], active = 0, seq = 0, dismissed = false, lastQuery;

    const place = () => {
      const r = textarea.getBoundingClientRect();
      pop.style.left = Math.max(8, r.left) + 'px'; pop.style.width = Math.max(240, Math.min(520, r.width)) + 'px';
      const h = pop.getBoundingClientRect().height || 240;
      pop.style.top = (r.top - h - 6 > 8 ? r.top - h - 6 : r.bottom + 6) + 'px';
    };
    function close() { at = null; shown = []; active = 0; lastQuery = undefined; pop.hidden = true; pop.replaceChildren(); textarea.removeAttribute('aria-activedescendant'); textarea.setAttribute('aria-expanded', 'false'); }
    function render() {
      at = slashQuery(textarea.value, textarea.selectionStart);
      if (!at || dismissed || !ctx.harness() || ctx.harness() === 'generic') return close();
      const harness = ctx.harness();
      // Asked once per agent (or, in the New Agent composer, per account and repository).
      if (harness === 'claude' && asked !== ctx.runId()) { asked = ctx.runId(); described = undefined; ctx.post({ type: 'slashCommands', seq: ++seq }); }
      const all = catalog(harness, reported, described);
      shown = filter(all.items, at.query);
      // A new search starts at its best match; arrows move within the same search.
      if (at.query !== lastQuery) { active = 0; lastQuery = at.query; }
      active = Math.min(active, Math.max(0, shown.length - 1));
      const rows = shown.map((it, i) => {
        const row = el('div', 'slash-item'); row.id = `${pop.id}-${i}`; row.dataset.name = it.name;
        row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === active));
        const head = el('div', 'slash-line');
        head.append(el('span', 'slash-name', '/' + it.name), it.hint ? el('span', 'slash-hint', it.hint) : '', el('span', 'slash-kind', KINDS[it.kind] || ''));
        row.append(head);
        if (it.description) row.append(el('div', 'slash-desc', it.description));
        row.title = [`/${it.name}${it.hint ? ' ' + it.hint : ''}`, it.description].filter(Boolean).join('\n');
        row.addEventListener('mousedown', e => { e.preventDefault(); choose(i); });
        return row;
      });
      const note = all.loading ? 'Reading Claude Code\'s commands…' : !shown.length && all.items.length ? `No command matches /${at.query}. It is sent as written.` : all.note;
      const foot = note ? [Object.assign(el('div', 'slash-note', note), { id: pop.id + '-note' })] : [];
      if (!rows.length && !foot.length) return close();
      pop.replaceChildren(...rows, ...foot);
      pop.hidden = false; textarea.setAttribute('aria-expanded', 'true');
      if (rows.length) textarea.setAttribute('aria-activedescendant', rows[active].id); else textarea.removeAttribute('aria-activedescendant');
      place();
      rows[active]?.scrollIntoView?.({ block: 'nearest' });
    }
    function choose(i) {
      const it = shown[i]; if (!it || !at) return;
      const next = insert(textarea.value, at, it.name);
      textarea.value = next.value; textarea.setSelectionRange(next.caret, next.caret);
      close(); // The space after the name ends the search: typing on is the command's arguments.
      textarea.dispatchEvent(new Event('input'));
      textarea.focus();
    }
    textarea.setAttribute('aria-autocomplete', 'list'); textarea.setAttribute('aria-controls', pop.id);
    textarea.addEventListener('input', () => { if (!textarea.value.startsWith('/')) dismissed = false; if (!dismissed) render(); else close(); });
    textarea.addEventListener('click', () => { if (!pop.hidden || !dismissed) render(); });
    textarea.addEventListener('keydown', e => {
      if (pop.hidden || e.isComposing) return;
      const stop = () => { e.preventDefault(); e.stopImmediatePropagation(); };
      if (e.key === 'Escape') { dismissed = true; close(); stop(); return; }
      if (!shown.length) return; // Only a note: Enter sends the text as written.
      if (e.key === 'ArrowDown') { active = (active + 1) % shown.length; render(); stop(); }
      else if (e.key === 'ArrowUp') { active = (active - 1 + shown.length) % shown.length; render(); stop(); }
      else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { choose(active); stop(); }
    }, true);
    textarea.addEventListener('blur', () => setTimeout(() => { if (global.document.activeElement !== textarea) close(); }, 150));
    return {
      setReported(payload) { reported = payload; if (!pop.hidden) render(); },
      setDescribed(m) { if (m.seq !== seq) return; described = m.commands || []; if (!pop.hidden) render(); },
      reset() { reported = undefined; described = undefined; asked = undefined; dismissed = false; active = 0; close(); },
      open: () => !pop.hidden,
      element: pop,
    };
  }

  global.OverseerSlash = { catalog, slashQuery, filter, insert, composerHarness, create, NOTES };
})(typeof window === 'object' ? window : globalThis);
