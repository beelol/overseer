// Plain words (AC-228, AC-245): the daemon's and the harnesses' raw texts as the owner reads them,
// on every surface: home's cards, the side bar, toasts, dialogs and tooltips. Never an internal id,
// a snake_case state, a tool's internal name, a lowercase harness id, or raw git, HTTP or OS error
// text. Pure functions, no DOM and no VS Code. (UMD: `require` in Node, `window.OverseerPlain` in a
// webview.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerPlain = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const HARNESS = { claude: 'Claude Code', codex: 'Codex', 'codex-app': 'Codex', opencode: 'OpenCode', 'opencode-serve': 'Local model', antigravity: 'Antigravity', generic: 'Program' };
  const TOKENS = { NOT_FOR_OVERSEER: 'not meant for Overseer', already_answered: 'already answered', waiting_for_user: 'waiting for you', waiting_for_connection: 'waiting for a connection', waiting_for_memory: 'waiting for memory', not_sent: 'not sent', not_for_overseer: 'not meant for Overseer', partly_sent: 'partly sent', picked_up: 'picked up', merge_back: 'merge', pull_request: 'pull request', ask_first: 'Ask first', every_turn: 'every turn', handed_off: 'handed off', cancel_requested: 'stopping' };
  const ACTION_WORD = { cadence: 'Changing the check-ins', message: 'Sending the message', start: 'Starting the agent', stop: 'Stopping the agent', permission: 'Answering the permission', merge_back: 'The merge', pull_request: 'The pull request', archive: 'Archiving', redirect: 'Redirecting', hold: 'Holding', focus: 'Showing the agent', open_review: 'Opening the review', open_file: 'Opening the file', open_worktree: 'Opening the worktree', show_work: 'Showing the work' };

  /** A harness by name: "Claude Code", never "claude". */
  const harness = id => HARNESS[id] || (id ? String(id)[0].toUpperCase() + String(id).slice(1) : '');

  /** A tool's name as the owner reads it: "propose (Overseer)" for `mcp__overseer__propose`. */
  function tool(name) {
    const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(String(name || ''));
    if (!m) return String(name || '');
    const server = m[1] === 'overseer' ? 'Overseer' : m[1].replace(/[_-]+/g, ' ');
    return `${m[2].replace(/_/g, ' ')} (${server})`;
  }

  /** Raw text in plain words, at most `max` characters. */
  function plain(text, max = 160) {
    let t = String(text == null ? '' : text).trim();
    if (!t) return '';
    if (/^NOT_FOR_OVERSEER\W*$/.test(t)) return 'Not meant for Overseer: kept as context.';
    // The daemon's one word for its own data being busy or unwritable (server.rs STORAGE_UNAVAILABLE).
    if (/^Unavailable\.?$/.test(t)) return FAILURES.unavailable;
    t = t.replace(/^Done:\s*/, '');
    // A usage limit, however the harness says it.
    if (/\[rate_limit\]|\brate[ _-]?limit(?:ed)?\b|\b429\b|usage limit|hit your limit|quota exceeded/i.test(t)) return 'It hit its usage limit. It can go on later, or on another account.';
    t = t.replace(/\bturn reported failure;?\s*(?:last error)?:?\s*/gi, '');
    t = t.replace(/\bAPI Error:?\s*/g, '');
    t = t.replace(/\s*error sending request for url \([^)]*\)/gi, ' could not reach it');
    t = t.replace(/\b([a-z_]+) failed: /g, (m, a) => `${ACTION_WORD[a] || 'That'} did not work: `);
    t = t.replace(/\b(?:Error|error|anyhow|panicked at|fatal)[:!]\s*/g, '');
    t = t.replace(/\s*(?:Caused by|caused by|Stack backtrace|stack backtrace)[\s\S]*$/, '');
    t = t.replace(/\s+at \S+:\d+(?::\d+)?/g, '');
    t = t.replace(/\{[^{}]*"[^"]*"\s*:[^{}]*\}/g, '');
    t = t.replace(/\bConnection Failed:?\s*(?:Connect(?: error)?:?\s*)?/gi, "");
    t = t.replace(/\s*\((?:os error \d+|errno \d+)\)/gi, '').replace(/\bConnection refused\b/g, 'could not connect').replace(/\bECONNREFUSED\b/g, 'could not connect').replace(/\bENOENT\b/g, 'not found');
    t = t.replace(/\bhttps?:\/\/(?:127\.0\.0\.1|localhost)[^\s)]*/g, '').replace(/\bHTTP [1-5]\d\d\b/g, '').replace(/\s*\((?:[1-5]\d\d)\)/g, '');
    t = t.replace(/\s*\((?:r|p|sh|w)-[0-9a-f]{6,}\)/g, '').replace(/\b(?:r|p|sh|w)-[0-9a-f]{8,}\b/g, 'it');
    t = requests(t);
    t = t.replace(/\bmcp__[A-Za-z0-9_]+/g, m => tool(m));
    t = t.replace(/\bthe (claude|codex|opencode|codex-app) harness\b/g, (m, h) => harness(h));
    t = t.replace(/(?<![\w./@~:-])(claude|codex|opencode)(-app|-serve)?(?![\w./@-])/g, (m, h, x) => harness(h + (x || '')));
    t = t.replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, m => TOKENS[m] || m.toLowerCase().replace(/_/g, ' '));
    t = t.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, m => TOKENS[m] || m.replace(/_/g, ' '));
    t = t.replace(/^[:;,.\s]+/, '').replace(/\s+([,.;:])/g, '$1').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim();
    if (!t) return '';
    // A sentence starts with a capital; a name (ramCeilingPercent, qwen3-coder) keeps its own.
    if (!/^[a-z]+[A-Z0-9:-]/.test(t)) t = t[0].toUpperCase() + t.slice(1);
    return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
  }

  // An agent whose folder was deleted: its chat and its grid tile say this, with this button.
  const FOLDER_DELETED = Object.freeze({ line: 'Its folder was deleted', remove: 'Remove agent' });
  // A failure's typed code in the owner's words: the daemon's (server.rs ProtoError) and the client's own.
  const FAILURES = {
    agent_folder_deleted: FOLDER_DELETED.line,
    unavailable: 'Overseer could not read or save its own data just now. Try again in a moment.',
    DAEMON_DISCONNECTED: 'Overseer is reconnecting to its agents. Try again in a moment.',
    unknown_run: 'That agent is no longer in Overseer.',
    request_invalid: 'That answer could not be sent. Open the request again and answer it there.',
  };
  // Codes that only say a request was malformed: nothing the owner can act on.
  const INTERNAL = new Set(['internal', 'invalid_params', 'invalid_request', 'unknown_method', 'parse_error', 'request_too_large']);
  const STORAGE = /database is locked|database or disk is full|\bSQLITE_[A-Z]+\b|\bsqlite\b/i;

  /**
   * Why something failed, in words the owner can act on, or '' when the error has none: our own
   * sentence (`error.plain`), a typed code's words, else the sentence the error carries. A program
   * error (TypeError, an errno, a failed command) has no words for the owner.
   */
  function why(error, max = 300) {
    if (error == null) return '';
    if (typeof error === 'string') return STORAGE.test(error) ? FAILURES.unavailable : plain(error, max);
    if (error.plain) return String(error.plain);
    const code = error.code;
    if (typeof code === 'string' && FAILURES[code]) return FAILURES[code];
    if (typeof code === 'string' && (INTERNAL.has(code) || /^E[A-Z0-9]{2,}$|^ERR_/.test(code))) return '';
    if (typeof error.errno === 'number' || error.syscall || error.cmd !== undefined) return '';
    if (error.gitErrorCode !== undefined || error.stderr !== undefined || error.exitCode !== undefined) return '';
    if (error.name && error.name !== 'Error') return '';
    const text = String(error.message || '');
    if (STORAGE.test(text)) return FAILURES.unavailable;
    return plain(text, max);
  }

  /** What the owner reads when something failed: why, else `fallback` (what did not happen). */
  const failure = (error, fallback = 'That did not work. Try again.') => why(error) || fallback;

  /**
   * A voice request's id ("V-0001") stays in the daemon's records and logs, never in what the owner
   * reads (AC-219): "(voice, request V-0001)" goes, "request V-0001" and a bare "V-0001" read "the
   * request" ("The request" at a sentence's start).
   */
  function requests(text) {
    return String(text || '')
      .replace(/^\((?:voice,\s*)?request V-\d{3,}[^)]*\)\s*/, '')
      .replace(/\s*\((?:voice,\s*)?request V-\d{3,}[^)]*\)/g, '')
      .replace(/\b([Tt]he|[Yy]our)\s+(?:voice\s+)?request\s+V-\d{3,}\b/g, '$1 request')
      .replace(/\b([Rr])equest\s+V-\d{3,}\b/g, (m, r) => r === 'R' ? 'The request' : 'the request')
      .replace(/\bV-\d{3,}\b/g, (m, at, all) => at === 0 || /[.!?]\s*$/.test(all.slice(0, at)) ? 'The request' : 'the request');
  }

  // What a proposal's tool result tells Overseer's model to do (daemon OPERATOR_NOTES): never the
  // owner's to read, even when a reply repeats it (B2).
  const OPERATOR = /(?:;\s*|\s+)?(?:Read back to the owner; it needs their yes\.|Proposed to the owner; nothing happens until they say yes\.|Tell the owner, and ask whether to answer the permission\.)/g;
  const forOwner = text => { const t = String(text == null ? '' : text); const out = t.replace(OPERATOR, ''); return out === t ? t : out.trim(); };

  /** An agent's state words in Overseer's own replies (it reads the daemon's roster): "waiting for you", not waiting_for_user. */
  const states = text => requests(forOwner(text)).replace(/\s*\((?:proposal\s+)?(?:r|p|sh|w)-[0-9a-f]{6,}\)/g, '').replace(/\b(waiting_for_user|waiting_for_connection|waiting_for_memory|handed_off|cancel_requested|not_for_overseer)\b/g, m => TOKENS[m]);

  /** Who answered, and where when it was not in the app itself: "You", "You, from the phone". */
  function answeredBy(by, surface) {
    const who = { owner: 'You', overseer: 'Overseer', agent: 'An agent', ctl: 'You' }[by] || '';
    const where = { vscode: '', voice: 'by voice', phone: 'from the phone', tui: 'in the terminal', ctl: '', settle: '', mcp: '' }[surface];
    return [who, where === undefined ? '' : where].filter(Boolean).join(', ');
  }

  // Overseer's own words ahead of a turn (a briefing, guardrails): its note to the agent, shown as
  // "Overseer briefed this agent", never as the owner's message (B2). Older turns kept them in the
  // prompt; the daemon now keeps them apart.
  const PREFACE = /^\[(?:Briefing|Guardrails) from Overseer: [\s\S]*?\](?:\n\n|\s*$)/;
  /** The leading Overseer notes of a turn's prompt, and the rest: { notes: [...], rest }. */
  function preface(prompt) {
    let rest = String(prompt ?? ''); const notes = [];
    for (let m; (m = PREFACE.exec(rest));) { notes.push(m[0].trim()); rest = rest.slice(m[0].length); }
    return { notes, rest };
  }
  /** A note from Overseer to an agent in plain words, without its "[Briefing from Overseer: …]" wrapper. */
  const note = text => String(text ?? '').trim().replace(/^\[(?:Briefing|Guardrails) from Overseer:\s*/, '').replace(/\]$/, '');

  /** A queued message as the queue shows it: Overseer's briefing is said as its note, never as the owner's words (B2). */
  function queued(m) {
    const text = String(m?.text ?? '');
    if (m?.source === 'briefing' || PREFACE.test(text)) { const said = `Overseer's briefing: ${preface(text).notes.map(note).join(' ') || note(text)}`; return { text: said, title: said }; }
    return { text: text.replace(/^From Overseer: /, ''), title: text };
  }

  /** Omit the transport Git ref from a generated share while retaining its content. */
  function turnPrompt(prompt) {
    const text = preface(prompt).rest;
    if (!text.startsWith('From Overseer: Shared by Overseer ')) return text;
    return text.replace(/, and as commit ([0-9a-f]{7,40}) on branch overseer\/share\/sh-[0-9a-f]+ \(git show \1\)(?=:\n)/, '');
  }

  return { turnPrompt, preface, note, queued, forOwner, plain, why, failure, FAILURES, FOLDER_DELETED, states, requests, harness, tool, answeredBy, HARNESS, TOKENS };
});
