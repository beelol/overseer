// Read-only action evidence shared by the agent page and its regression tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OverseerActivity = api;
})(typeof window === 'object' ? window : globalThis, () => {
  const { tool: toolLabel, turnPrompt } = typeof module === 'object' && module.exports ? require('./plain-words.js') : window.OverseerPlain;
  const compact = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const referenceLabels = { r: 'agent reference', p: 'proposal reference', sh: 'share reference', w: 'worktree reference' };
  const displayReferences = value => value.replace(/\b(r|p|sh|w)-[0-9a-f]{8,}\b/g, (_, kind) => referenceLabels[kind]);
  const visible = new Set(['turn_started', 'turn_done', 'status', 'tool', 'tool_result', 'file_activity',
    'permission', 'permission_answered', 'pending_request', 'pending_request_changed', 'error',
    'child', 'turn_replaced', 'hold', 'release', 'handoff', 'check_in', 'report', 'merge_back', 'pull_request', 'interrupt_requested',
    'worktree_files', 'worktree_setup', 'harness_install']);
  // Audit needs bounded evidence, not another in-memory copy of complete tool/file bodies.
  function project(event, { root } = {}) {
    const p = event.payload || {}, input = p.input || {}, payload = {};
    for (const key of ['id', 'name', 'status', 'message', 'reason', 'summary', 'kind', 'action', 'path', 'file_path', 'error', 'text', 'class', 'by', 'phase', 'command', 'state', 'target', 'commit'])
      if (p[key] != null) payload[key] = compact(p[key]);
    for (const key of ['is_error', 'ok', 'semantic_authority']) if (typeof p[key] === 'boolean') payload[key] = p[key];
    payload.input = {};
    for (const key of ['file_path', 'path', 'command', 'cmd', 'offset', 'pattern', 'url', 'query', 'description']) if (input[key] != null) payload.input[key] = compact(input[key]);
    // An Edit's replaced and new text, bounded (Audit shows the change as a diff); a Write's body is
    // never copied, only how many lines it has.
    for (const key of ['old_string', 'new_string']) if (typeof input[key] === 'string') payload.input[key] = input[key].slice(0, 2000);
    // Inside the worktree, a path is shown relative to it (as Diffs lists it).
    const within = value => typeof value === 'string' && root && value.startsWith(root.replace(/\/$/, '') + '/') ? value.slice(root.replace(/\/$/, '').length + 1) : value;
    for (const key of ['file_path', 'path']) if (payload.input[key] != null) payload.input[key] = within(payload.input[key]);
    if (typeof p.summary === 'string' && root && p.summary.includes(root)) payload.summary = compact(p.summary.split(root.replace(/\/$/, '') + '/').join(''));
    if (typeof input.content === 'string') payload.input.content_lines = input.content ? input.content.replace(/\n$/, '').split('\n').length : 0;
    if (p.paths) payload.paths = p.paths.slice(0, 32).map(compact);
    if (typeof p.refused === 'string') payload.refused = compact(p.refused); // what a harness refused in the turn
    if (Array.isArray(p.refused)) payload.refused = p.refused.slice(0, 32).map(r => ({ path: compact(r && r.path), why: compact(r && r.why) }));
    for (const key of ['exit_code', 'elapsed_ms', 'copied']) if (Number.isFinite(p[key])) payload[key] = p[key];
    if (p.turn) payload.turn = { n: p.turn.n, prompt: compact(turnPrompt(p.turn.prompt)) };
    if (p.output != null) {
      const output = typeof p.output === 'string' ? p.output : JSON.stringify(p.output);
      payload.output = output.slice(0, 8192); payload.output_truncated = output.length > 8192;
    }
    return { seq: event.seq, ts: event.ts, run_id: event.run_id, kind: event.kind, payload };
  }
  /** A merge's row in words: its state, and where it landed. */
  function mergeWords(p) {
    const target = p.target || 'its branch';
    if (p.state === 'merged') return { title: 'Merged', detail: `Merged into ${target}${p.commit ? ` (${String(p.commit).slice(0, 7)})` : ''}`, state: 'completed' };
    if (p.state === 'conflicts') return { title: 'Merge', detail: `Conflicts with ${target}`, state: 'failed' };
    if (p.state === 'cancelled') return { title: 'Merge', detail: 'Merge cancelled', state: 'interrupted' };
    return { title: 'Merge', detail: `Ready to merge into ${target}`, state: '' };
  }
  class Timeline {
    constructor({ maxEntries = 100000, turns = [], through = 0 } = {}) { this.maxEntries = Math.min(100000, Math.max(1, maxEntries)); this.reset({ turns, through }); }
    reset({ turns = [], through = 0, retainTurns = false } = {}) {
      this.entries = new Map(); this.tools = new Map(); this.turns = new Map(); this.stopping = new Map(); // run -> its "Stopped by you" row
      this.setups = new Map(); // run -> its worktree setup row while it runs
      this.errors = new Map(); // run -> its turn's error row (R11: one failure is one row)
      this.merges = new Map(); // run -> its merge's row until it is merged or cancelled (R11)
      if (!retainTurns || !this.recordedTurns) this.recordedTurns = new Map();
      for (const turn of turns) {
        const turnKey = `${turn.run_id}:${turn.n}`;
        if ((this.recordedTurns.get(turnKey)?.through ?? -Infinity) > through) continue;
        this.recordedTurns.set(turnKey, { turnKey, runId: turn.run_id, n: turn.n,
          kind: 'turn', title: turn.n > 0 ? `Turn ${turn.n}` : 'Earlier turn, from the session file', at: turn.started_ms, through,
          seq: -1, actor: turn.actor || '', detail: compact(turnPrompt(turn.prompt)), state: turn.status });
      }
      for (const [key, turn] of this.recordedTurns) {
        const previous = this.recordedTurns.get(this.turns.get(turn.runId));
        if (!previous || previous.n < turn.n) this.turns.set(turn.runId, key);
      }
    }
    add(event, actor = '') {
      if (!event || !visible.has(event.kind)) return;
      const p = event.payload || {}, run = event.run_id || '';
      if (event.kind === 'status' && ['completed', 'failed', 'interrupted', 'unknown'].includes(p.status)) {
        const turn = this.recordedTurns.get(this.turns.get(run));
        if (turn && event.seq > turn.through && event.ts >= turn.at) { turn.state = p.status; turn.through = event.seq; }
      }
      if (event.kind === 'turn_done' && this.turns.has(run)) {
        const turn = this.recordedTurns.get(this.turns.get(run));
        if (turn && event.seq > turn.through && event.ts >= turn.at) { turn.state = p.ok === false ? 'failed' : 'completed'; turn.through = event.seq; turn.detail = compact(p.refused || p.summary) || turn.detail; }
        return;
      }
      // A worktree setup is one step: running, then completed or failed (its output as the result).
      if (event.kind === 'worktree_setup' && p.phase !== 'running' && this.entries.has(this.setups.get(run))) {
        const row = this.entries.get(this.setups.get(run));
        if (['completed', 'failed', 'timed_out', 'stopped'].includes(p.phase)) {
          row.state = p.phase === 'completed' ? 'completed' : p.phase === 'stopped' ? 'interrupted' : 'failed';
          if (p.phase !== 'completed' && p.message) row.detail = compact(`${p.message}${row.detail ? ': ' + row.detail : ''}`);
          if (typeof p.output === 'string' && p.output) { row.result = p.output.slice(-8192); row.resultTruncated = p.output.length > 8192; }
          this.setups.delete(run);
          return;
        }
      }
      const tool = p.id && `${run}:${p.id}`;
      if (event.kind === 'tool_result' && tool && this.tools.has(tool)) {
        const row = this.entries.get(this.tools.get(tool));
        if (row) {
          if (p.input && typeof p.input === 'object' && Object.keys(p.input).length) row.input = { ...(row.input || {}), ...p.input };
          if (Number.isFinite(p.exit_code)) row.exit = p.exit_code;
          if (p.status === 'started') return;
          // A command that ran has an exit code: "(exit N)" says the rest, so it is not a failure.
          row.state = p.is_error || (p.status === 'failed' && !Number.isFinite(p.exit_code)) ? 'failed' : Number.isFinite(p.exit_code) ? 'completed' : p.status || 'completed';
          const result = typeof p.output === 'string' ? p.output : p.output == null ? '' : JSON.stringify(p.output);
          const display = row.overseerTool ? displayReferences(result) : result;
          row.result = display.slice(0, 8192);
          row.resultTruncated = p.output_truncated || display.length > 8192;
          return;
        }
      }
      // A Stop (B10) is one neutral row ("Stopped by you" for the owner's own). The harness reports
      // the interrupted turn as an error of no particular class: the same Stop, not a failure.
      if (event.kind === 'turn_started') { this.stopping.delete(run); this.errors.delete(run); }
      if (event.kind === 'error' && this.stopping.has(run) && !p.semantic_authority && (p.class == null || p.class === 'other')) return;
      // One failure is one row (R11), as in the chat: a harness reports a limit several ways in a
      // turn (its meter, its error, its result); the same failure again adds nothing.
      if (event.kind === 'error') {
        const was = this.errors.get(run), limit = ['rate_limit', 'quota'].includes(p.class), message = compact(p.message || p.error);
        if (was && this.entries.has(was.key) && (limit && was.limit || was.message === message)) return;
        this.errors.set(run, { key: `${run}:${event.seq}`, limit, message });
      }
      // A merge is one row (R11): ready, then merged, conflicted or cancelled, updated in place.
      if (event.kind === 'merge_back') {
        const open = this.entries.get(this.merges.get(run));
        const said = mergeWords({ ...p, target: p.target || open?.mergeTarget });
        if (open) {
          Object.assign(open, said); if (p.target) open.mergeTarget = p.target;
          if (['merged', 'cancelled'].includes(p.state)) this.merges.delete(run);
          return;
        }
      }
      const key = `${run}:${event.seq}`;
      if (this.entries.has(key)) return;
      const input = p.input || {};
      const row = { seq: event.seq, at: event.ts, actor, state: '',
        title: event.kind.replace(/_/g, ' '), detail: '' };
      if (event.kind === 'turn_started') {
        row.kind = 'turn'; row.turnKey = `${run}:${p.turn?.n}`; row.title = p.turn?.n > 0 ? `Turn ${p.turn.n}` : p.turn?.n <= 0 ? 'Earlier turn, from the session file' : 'Turn ?';
        const previous = this.recordedTurns.get(row.turnKey);
        row.runId = run; row.n = p.turn?.n; row.through = Math.max(event.seq, previous?.through ?? 0);
        row.detail = compact(p.turn?.prompt); row.state = previous && previous.through >= event.seq ? previous.state : 'running';
        const current = this.recordedTurns.get(this.turns.get(run));
        if (!current || row.n >= current.n) this.turns.set(run, row.turnKey);
        this.recordedTurns.set(row.turnKey, row);
      } else if (event.kind === 'tool') {
        const name = compact(p.name || 'Tool');
        row.title = toolLabel(name); row.tool = name;
        let given = input; if (!Object.keys(given).length && typeof p.summary === 'string' && /^\s*\{/.test(p.summary)) { try { given = JSON.parse(p.summary); } catch { given = {}; } }
        row.input = project({ payload: { input: given } }).payload.input;
        row.overseerTool = name.startsWith('mcp__overseer__');
        row.detail = compact(input.file_path || input.path || input.command || input.cmd || p.summary);
        if (row.overseerTool) row.detail = displayReferences(row.detail);
        row.state = 'running';
        if (tool) this.tools.set(tool, key);
      } else if (event.kind === 'interrupt_requested') {
        // The daemon marks the owner's own Stop (`by: owner`); any other was asked for by Overseer.
        row.title = 'stopped'; row.state = 'interrupted';
        row.detail = p.by === 'owner' ? 'Stopped by you' : p.reason ? `Stopped by Overseer (${compact(p.reason).replace(/_/g, ' ')})` : 'Stop requested';
        this.stopping.set(run, key);
      } else if (event.kind === 'worktree_setup') {
        row.title = 'Worktree setup';
        row.detail = compact(p.phase === 'continued' ? 'Continued without the setup' : p.phase === 'retrying' ? 'Running the setup again' : p.phase === 'stopped' ? 'Stopped during the setup' : p.command || p.message);
        row.state = p.phase === 'running' ? 'running' : p.phase === 'completed' ? 'completed' : p.phase === 'failed' || p.phase === 'timed_out' ? 'failed' : '';
        if (p.phase === 'running') this.setups.set(run, key);
        if ((p.phase === 'failed' || p.phase === 'timed_out') && p.message) row.detail = compact(`${p.message}${p.command ? ': ' + p.command : ''}`);
        if (typeof p.output === 'string' && p.output) { row.result = p.output.slice(-8192); row.resultTruncated = p.output.length > 8192; }
      } else if (event.kind === 'harness_install') {
        row.title = p.text || 'Installing';
        row.state = p.phase === 'waiting' ? 'running' : p.phase === 'installed' ? 'completed' : '';
      } else if (event.kind === 'worktree_files') {
        row.title = 'Worktree files';
        row.detail = compact(p.summary || `Copied ${p.copied || 0} files from .worktreeinclude`);
        const listed = [...(p.paths || []), ...(p.refused || []).map(r => `${r.path}: not copied (${r.why})`)];
        if (listed.length) { row.result = listed.join('\n').slice(0, 8192); }
      } else if (event.kind === 'merge_back') {
        Object.assign(row, mergeWords(p)); row.mergeTarget = p.target;
        if (!['merged', 'cancelled'].includes(p.state)) this.merges.set(run, key);
      } else if (event.kind === 'file_activity') {
        row.title = compact(p.action || 'Changed'); row.detail = compact(p.path || p.file_path || p.paths?.join(', '));
      } else {
        row.detail = compact(p.status || p.message || p.error || p.text || p.reason || p.summary || p.kind);
        row.state = p.is_error || event.kind === 'error' ? 'failed' : compact(p.status);
      }
      this.entries.set(key, row);
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        this.entries.delete(oldest);
        for (const [id, value] of this.tools) if (value === oldest) this.tools.delete(id);
      }
    }
    rows() {
      const rows = [...this.entries.values()];
      const present = new Set(rows.filter(row => row.kind === 'turn').map(row => row.turnKey));
      for (const [key, turn] of this.recordedTurns) if (!present.has(key)) rows.push(turn);
      return rows.sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
    }
  }
  // Keep only the visible page. Live tool results patch their row instead of rebuilding
  // every preceding action (and closing the result the owner is inspecting).
  const renderedLists = new WeakMap();
  const lineCount = text => typeof text === 'string' && text ? text.replace(/\n$/, '').split('\n').length : 0;
  const shortPath = value => { const v = String(value || ''); if (v.length <= 60) return v; const parts = v.split('/'); let out = parts.pop(); while (parts.length && (parts[parts.length - 1] + '/' + out).length < 56) out = parts.pop() + '/' + out; return '…/' + out; };
  const shortText = (value, max = 72) => { const v = compact(value); return v.length > max ? v.slice(0, max - 1) + '…' : v; };
  /** The action in one plain line: "Edited src/app.ts (+12 −3)", "Ran npm test (exit 0)", "Read README.md". */
  function summarize(row, label) {
    const name = String(row.tool || ''), input = row.input || {}, file = input.file_path || input.path || input.notebook_path;
    const failed = row.state === 'failed', running = row.state === 'running';
    const ended = running ? ' (running)' : failed ? ' (failed)' : '';
    if (/^(edit|multiedit|notebookedit|str_replace_based_edit_tool)$/i.test(name) && file) {
      const plus = lineCount(input.new_string), minus = lineCount(input.old_string);
      return `Edited ${shortPath(file)}${plus || minus ? ` (+${plus} −${minus})` : ''}${failed ? ' (failed)' : ''}`;
    }
    if (/^write$/i.test(name) && file) { const n = Number.isFinite(input.content_lines) ? input.content_lines : input.content != null ? lineCount(input.content) : undefined;
      return `Wrote ${shortPath(file)}${n !== undefined ? ` (${n} line${n === 1 ? '' : 's'})` : ''}${failed ? ' (failed)' : ''}`; }
    if (/^apply_patch$/i.test(name)) return `Edited ${shortText(String(row.detail || '').replace(/\s*\[[^\]]*\]$/, ''), 64)}${failed ? ' (failed)' : ''}`;
    if (/^(read|view|notebookread)$/i.test(name) && file) return `Read ${shortPath(file)}${failed ? ' (failed)' : ''}`;
    if (/^(bash|shell|exec_command|command|local_shell)$/i.test(name)) {
      const command = input.command || input.cmd || String(row.detail || '').replace(/\s*\[[^\]]*\]$/, '');
      const exit = Number.isFinite(row.exit) ? row.exit : Number((String(row.detail || '').match(/exit (-?\d+)\]$/) || [])[1]);
      return `Ran ${shortText(Array.isArray(command) ? command.join(' ') : command, 60)}${running ? ' (running)' : Number.isFinite(exit) ? ` (exit ${exit})` : failed ? ' (failed)' : ''}`;
    }
    if (/^(grep|glob|search)$/i.test(name)) return `Searched for ${shortText(input.pattern || label, 56)}${ended}`;
    if (/^webfetch$/i.test(name)) return `Fetched ${shortText(input.url || label, 60)}${ended}`;
    if (/^websearch$/i.test(name)) return `Searched the web for ${shortText(input.query || label, 50)}${ended}`;
    if (/^(task|agent)$/i.test(name)) return `Started a sub-agent: ${shortText(input.description || label, 56)}`;
    if (row.kind === 'turn') return `${row.title || 'Turn'}${label ? ': ' + shortText(label, 70) : ''}`;
    if (row.title === 'status' && label) return label[0].toUpperCase() + label.slice(1);
    if (row.title === 'Changed' && label) return `Changed ${shortText(label, 64)}`;
    const title = String(row.title || '');
    const head = title ? title[0].toUpperCase() + title.slice(1) : 'Action';
    return label ? `${head}: ${shortText(label, 70)}` : head;
  }
  /** "just now", "42s ago", "5m ago", "3h ago", then the date. */
  function ago(at, now = Date.now()) {
    if (!Number.isFinite(at) || at <= 0) return '';
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 10) return 'just now'; if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`;
    return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  const exact = at => Number.isFinite(at) && at > 0 ? new Date(at).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  /** The change itself: removed lines, then added ones (an Edit's old and new text, a Write's content). */
  function diffLines(input) {
    const lines = [];
    if (typeof input.old_string === 'string' && input.old_string) for (const l of input.old_string.replace(/\n$/, '').split('\n')) lines.push(['del', '− ' + l]);
    const added = typeof input.new_string === 'string' ? input.new_string : '';
    if (added) for (const l of added.replace(/\n$/, '').split('\n')) lines.push(['add', '+ ' + l]);
    return lines.slice(0, 400);
  }
  function renderRows(list, rows, { statusText = value => String(value).replace(/_/g, ' '), actorName = value => value, errorText = value => value, copy, now = Date.now() } = {}) {
    let cache = renderedLists.get(list);
    if (!cache) { cache = new Map(); renderedLists.set(list, cache); list.replaceChildren(); }
    const keyOf = row => row.kind === 'turn' ? `turn:${row.turnKey}` : `event:${row.seq}`;
    const wanted = new Set(rows.map(keyOf));
    for (const [key, entry] of cache) if (!wanted.has(key)) { entry.node.remove(); cache.delete(key); }
    const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    const attr = (node, name, value) => { if (value) { if (node.getAttribute(name) !== value) node.setAttribute(name, value); } else if (node.hasAttribute(name)) node.removeAttribute(name); };
    const doc = list.ownerDocument;
    const make = (tag, cls) => { const n = doc.createElement(tag); if (cls) n.className = cls; return n; };
    const section = (entry, name, heading) => {
      if (!entry[name]) { const box = make('div', 'audit-section'); const h = make('div', 'audit-section-title'); const pre = make('pre', 'audit-' + name); box.append(h, pre); entry[name] = { box, h, pre }; }
      text(entry[name].h, heading); return entry[name];
    };
    let cursor = list.firstElementChild;
    for (const row of rows) {
      const key = keyOf(row); let entry = cache.get(key);
      if (!entry) {
        const node = make('li', 'audit-row'), head = make('button', 'audit-head'), chevron = make('span', 'codicon codicon-chevron-right audit-chevron'), time = make('time', 'audit-time'),
          summary = make('span', 'audit-summary'), state = make('small', 'audit-state'), body = make('div', 'audit-body');
        head.type = 'button'; head.setAttribute('aria-expanded', 'false'); chevron.setAttribute('aria-hidden', 'true');
        head.append(chevron, time, summary, state); body.hidden = true; node.append(head, body);
        entry = { node, head, time, summary, state, body }; cache.set(key, entry);
        head.addEventListener('click', () => { const open = body.hidden; body.hidden = !open; node.dataset.open = open ? '1' : ''; head.setAttribute('aria-expanded', String(open)); });
      }
      const kind = row.kind || 'action', state = row.state || '';
      if (entry.node.dataset.kind !== kind) entry.node.dataset.kind = kind;
      if (entry.node.dataset.state !== state) entry.node.dataset.state = state;
      const full = row.title === 'status' ? statusText(row.detail) : row.detail || '';
      const structured = /^[{[]/.test(full.trim());
      let label = row.title === 'error' ? errorText(full) : full;
      if (structured) { try { const value = JSON.parse(full); label = value.file_path || value.path || value.command || value.cmd || 'Tool input'; if (typeof label !== 'string') label = 'Tool input'; } catch { label = 'Tool input (excerpt)'; } }
      // The row: when, then what, in one line.
      text(entry.time, ago(row.at, now)); attr(entry.time, 'title', exact(row.at)); attr(entry.time, 'datetime', Number.isFinite(row.at) && row.at > 0 ? new Date(row.at).toISOString() : '');
      text(entry.summary, summarize(row, label));
      attr(entry.summary, 'title', row.title === 'error' ? label : '');
      text(entry.state, [actorName(row.actor), state && statusText(state)].filter(Boolean).join(' · '));
      // Expanded: the exact command or input, the change as a diff, and the output.
      const parts = [];
      const input = row.input || {};
      const command = input.command || input.cmd;
      if (command) { const s = section(entry, 'command', 'Command'); text(s.pre, Array.isArray(command) ? command.join(' ') : String(command)); parts.push(s.box); }
      const diff = diffLines(input);
      if (diff.length) {
        const s = section(entry, 'diff', `Change${input.file_path || input.path ? ' to ' + (input.file_path || input.path) : ''}`);
        const sig = JSON.stringify(diff);
        if (s.pre.dataset.sig !== sig) { s.pre.dataset.sig = sig; s.pre.replaceChildren(...diff.map(([cls, l]) => { const span = make('span', 'audit-' + cls); span.textContent = l + '\n'; return span; })); }
        parts.push(s.box);
      }
      if (full && (structured || !command || full !== command)) {
        const s = section(entry, 'detail', row.title === 'error' ? 'Error details' : structured ? 'Input details' : 'Full details');
        let shown = full; if (structured) { try { shown = JSON.stringify(JSON.parse(full), null, 2); } catch {} }
        text(s.pre, shown); parts.push(s.box);
      }
      if (row.result) { const s = section(entry, 'output', row.resultTruncated ? 'Output (excerpt)' : 'Output'); text(s.pre, row.result); parts.push(s.box); }
      if (copy && full) {
        if (!entry.copy) {
          entry.copy = make('button', 'icon audit-copy'); entry.copy.type = 'button';
          entry.copy.setAttribute('aria-label', 'Copy shown action details'); entry.copy.title = 'Copy shown action details';
          const icon = make('span', 'codicon codicon-copy'); icon.setAttribute('aria-hidden', 'true'); entry.copy.append(icon);
          entry.copy.addEventListener('click', () => entry.copyValue?.(entry.full));
        }
        entry.full = full; entry.copyValue = copy; parts.push(entry.copy);
      } else { entry.full = undefined; entry.copyValue = undefined; }
      const children = [...entry.body.children];
      if (children.length !== parts.length || children.some((c, i) => c !== parts[i])) entry.body.replaceChildren(...parts);
      if (entry.node.dataset.empty !== String(!parts.length)) entry.node.dataset.empty = String(!parts.length);
      if (entry.node !== cursor) list.insertBefore(entry.node, cursor);
      cursor = entry.node.nextElementSibling;
    }
  }
  return { Timeline, project, renderRows, summarize, ago, accepts: event => visible.has(event?.kind) };
});
