// Home (AC-182, AC-227): with no agent selected, the one view for talking to Overseer sits above
// the composer. It is the daemon's one conversation (`overseer.session`): the owner's words, typed
// or spoken, Overseer's replies, the cards (an agent started, a report, a question and its answer, a
// claim, a finding, a check-in that found an agent done, a watch, a share withdrawn) and the
// proposals that wait for a yes. Turning Voice Mode on turns it into the voice view: the mark takes
// the top (voice.js) and the same cards stay below; turning it off returns to the chat. Needs you
// is a small badge with a count that pops out a short list (AC-227). Each request shows its stage,
// in plain words, until it is done, stuck or failed (AC-228); a card opens its agent or its work
// (AC-226).
(function () {
  const ui = window.OverseerUI, el = ui.el;
  const CARD_ICON = { started: 'rocket', report: 'note', ask: 'question', answer: 'comment', claim: 'symbol-folder', done: 'check', trouble: 'warning', while_away: 'history', finding: 'eye', watch: 'eye', watch_ended: 'eye-closed', withdrawn: 'discard', cannot_answer: 'warning', account_refused: 'circle-slash', account_moved: 'arrow-swap', continuity: 'plug', hold: 'debug-pause', release: 'debug-continue', conflict: 'warning', check_in: 'checklist', aside: 'comment-discussion', needs: 'bell' };
  const ACTIVE = new Set(['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory']);
  // Overseer's own turn is under way (Stop interrupts it).
  const WORKING = new Set(['queued', 'starting', 'running']);
  const STAGE_ICON = { queued: 'history', thinking: 'loading~spin', sending: 'send', waiting: 'question', starting: 'rocket', working: 'sync~spin', stuck: 'bell-dot', done: 'check', failed: 'error', aside: 'comment-discussion' };
  const STUCK_MS = 3 * 60 * 1000;

  // ---------- Plain words (AC-228, AC-245): never an internal token or a raw error (media/plain-words.js).
  const plain = (text, max) => window.OverseerPlain.plain(text, max);
  const clock = ms => ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
  // A proposal the daemon closed because its action already happened or no longer applies (B3):
  // said quietly, as done, never as a failure.
  const closed = c => !!c && c.state === 'stale' && /^(?:Already done by you|Not needed any more)\b/.test(c.result || '');
  const elapsed = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };

  function create(host, { post, getState = () => ({ runs: [], attention: [] }), layers }) {
    const wrap = el('section', 'home'); wrap.setAttribute('aria-label', 'Conversation with Overseer'); wrap.id = 'home';
    // The editor tab already names Overseer, so the head leads with what it runs on instead.
    const head = el('header', 'home-head');
    const route = el('div', 'home-route');
    const modelButton = el('button', 'home-model'); modelButton.type = 'button'; modelButton.id = 'home-model'; modelButton.hidden = true;
    modelButton.setAttribute('aria-haspopup', 'menu'); modelButton.setAttribute('aria-expanded', 'false');
    const modelCatalog = (state, id) => (state.overseerAccounts || []).find(a => a.id === id)?.modelCatalog;
    let openModels;
    function showModels() {
      const state = getState(), account = state.overseerAccount?.id;
      if (!account) return;
      const catalog = modelCatalog(state, account);
      const items = window.OverseerPromptTools.modelItems(catalog, state.overseerModel?.id || '',
        model => post({ type: 'overseerModel', account, model }),
        () => post({ type: 'overseerModel', account, other: true }));
      openModels = { account, checked: catalog?.checked, loaded: !!catalog };
      ui.menu(modelButton, items, { label: 'Overseer model' });
    }
    modelButton.addEventListener('click', showModels);
    const account = el('button', 'home-account ellipsis'); account.type = 'button'; account.id = 'home-account'; account.hidden = true;
    account.setAttribute('aria-haspopup', 'menu'); account.setAttribute('aria-expanded', 'false');
    account.addEventListener('click', () => {
      const state = getState(), selected = state.overseerSelectedAccount;
      const names = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode' };
      const items = ['codex', 'claude', 'opencode'].map(harness => {
        const choices = (state.overseerAccounts || []).filter(a => a.harness === harness || a.harnesses?.includes(harness));
        if (!choices.length) return undefined;
        return { label: names[harness], logo: ui.harnessMark(harness), children: choices.map(a => ({
          // Its label, then its plan chip and gray email, as every account list draws it.
          id: `overseer-account-${a.id}`, label: a.name, tail: a.signedIn ? { plan: a.plan, email: a.account?.email } : undefined, hint: a.signedIn ? undefined : 'Signed out',
          logo: ui.harnessMark(harness), checked: a.id === selected, disabled: !a.signedIn || !!a.unusable,
          // An account whose group is off is dimmed, with why (AC-313).
          ...(a.unusable ? { hint: a.unusable } : {}),
          why: a.unusable || (a.signedIn ? '' : 'Sign in from Accounts first'), run: () => post({ type: 'overseerAccount', id: a.id, harness }),
        })) };
      }).filter(Boolean);
      const local = state.overseerAccounts?.find(a => a.modelCatalog?.local);
      if (local) {
        const children = window.OverseerPromptTools.modelItems(local.modelCatalog,
          selected === local.id ? state.overseerModel?.id : undefined,
          model => post({ type: 'overseerAccount', id: local.id, harness: local.harness, model }));
        items.push({ label: local.name, icon: 'server', children, checked: selected === local.id,
          disabled: !!local.unusable, why: local.unusable });
      }
      ui.menu(account, items, { label: 'Overseer account', expanded: items.find(g => g.children.some(a => a.checked))?.label });
    });
    // The reasoning effort of Overseer's own turns, beside its model: the
    // efforts the model it is on now offers, from its account's own list, in the same "Reasoning
    // effort" menu every composer has (OverseerPromptTools). Kept per harness and model.
    const effort = el('button', 'home-effort'); effort.type = 'button'; effort.id = 'home-effort'; effort.hidden = true;
    effort.setAttribute('aria-haspopup', 'menu'); effort.setAttribute('aria-expanded', 'false');
    const effortLevels = () => {
      const state = getState(), e = state.overseerEffort, PT = window.OverseerPromptTools;
      if (!e || !PT) return [];
      const catalog = modelCatalog(state, e.accountId);
      return PT.effortsFor(e.harness, catalog, e.model);
    };
    effort.addEventListener('click', () => {
      const e = getState().overseerEffort, levels = effortLevels();
      if (!e || !levels.length) return;
      const current = levels.includes(e.chosen) ? e.chosen : '';
      ui.menu(effort, window.OverseerPromptTools.effortItems(levels, current, v => post({ type: 'overseerEffort', effort: v }), 'home-effort-'), { label: 'Reasoning effort', align: 'start' });
    });
    const level = el('button', 'chip quiet home-level'); level.type = 'button'; level.id = 'home-level';
    level.setAttribute('aria-haspopup', 'menu'); level.setAttribute('aria-expanded', 'false');
    const levelLabel = el('span', 'chip-label'); level.append(levelLabel, ui.icon('chevron-down', 'xs'));
    level.addEventListener('click', () => {
      const current = session && session.level || 'ask_first';
      const menu = ui.menu(level, [
        { head: 'How Overseer may act' },
        { id: 'home-level-ask-first', label: 'Ask first', hint: 'Every action waits for you', checked: current === 'ask_first', run: () => post({ type: 'overseerLevel', level: 'ask_first' }) },
        { id: 'home-level-steer', label: 'Steer', hint: 'Safe actions; risky ones wait', checked: current === 'steer', run: () => post({ type: 'overseerLevel', level: 'steer' }) },
        { id: 'home-level-auto', label: 'Auto', hint: 'Agents work without asking; merges and other confirmations still wait', checked: current === 'auto', run: () => post({ type: 'overseerLevel', level: 'auto' }) },
      ], { align: 'end', label: 'Overseer level' });
      menu.classList.add('menu-level');
    });
    // Owner: the level lives in the message box's "…" menu, not a footer row.
    window.OverseerComposerMore = () => {
      const current = session && session.level || 'ask_first';
      const tools = session && session.chat_tools === 'restricted' ? 'restricted' : 'full';
      const chatTools = (mode, id, label, hint) => ({ id, label, hint, wrap: true, checked: tools === mode, run: () => post({ type: 'overseerChatTools', mode }) });
      return [
        { id: 'home-phone-access', label: 'Phone Access…', icon: 'device-mobile', run: () => post({ type: 'command', command: 'overseer.phoneAccess' }) },
        { head: 'How Overseer may act' },
        { id: 'home-level-ask-first', label: 'Ask first', hint: 'Every action waits for you', wrap: true, checked: current === 'ask_first', run: () => post({ type: 'overseerLevel', level: 'ask_first' }) },
        { id: 'home-level-steer', label: 'Steer', hint: 'Safe actions; risky ones wait', wrap: true, checked: current === 'steer', run: () => post({ type: 'overseerLevel', level: 'steer' }) },
        { id: 'home-level-auto', label: 'Auto', hint: 'Agents work without asking; merges and other confirmations still wait', wrap: true, checked: current === 'auto', run: () => post({ type: 'overseerLevel', level: 'auto' }) },
        { head: "Overseer's chat" },
        chatTools('full', 'home-chat-tools-full', 'Unrestricted', 'Same access as the tool it runs on'),
        chatTools('restricted', 'home-chat-tools-restricted', 'Limited', "Reads and acts only through Overseer's own tools")];
    };
    // Start fresh is an icon in the header, not text under the message box.
    const fresh = ui.iconButton('add', 'Start a fresh conversation', { cls: 'sm' }); fresh.type = 'button'; fresh.id = 'home-fresh'; fresh.title = 'Archive this conversation and begin a new one (holds, guardrails, areas, conflicts and watches stay)';
    fresh.addEventListener('click', () => post({ type: 'overseerFresh' }));
    // Voice Mode on and off, with its shortcut (AC-217): the view itself turns into the voice view.
    const vToggle = el('button', 'home-voice-toggle'); vToggle.type = 'button'; vToggle.id = 'home-voice-toggle';
    vToggle.setAttribute('aria-pressed', 'false');
    vToggle.append(ui.icon('mic', 'sm'));
    const toggleLabel = on => { const l = on ? 'Turn Voice Mode off' : 'Turn Voice Mode on'; vToggle.setAttribute('aria-label', l); vToggle.title = l; };
    toggleLabel(false);
    vToggle.addEventListener('click', () => post({ type: 'voiceToggle' }));
    // Voice Mode's strip (AC-174): the state, the words as they are heard, mute.
    const vstrip = el('div', 'home-voice'); vstrip.id = 'home-voice'; vstrip.hidden = true;
    const vState = el('span', 'home-voice-state'); vState.setAttribute('role', 'status');
    const vHeard = el('span', 'home-voice-heard'); vHeard.setAttribute('aria-live', 'polite');
    const vMute = ui.iconButton('mic', 'Mute Voice Mode', { cls: 'sm', pressed: false }); vMute.id = 'home-voice-mute';
    vMute.addEventListener('click', () => post({ type: 'voiceMute' }));
    vstrip.append(vState, vHeard, vMute);
    // Needs you (AC-227): a badge with a count; a click pops out the short list.
    const needs = el('button', 'home-needs'); needs.type = 'button'; needs.id = 'home-needs'; needs.hidden = true;
    needs.setAttribute('aria-haspopup', 'menu'); needs.setAttribute('aria-expanded', 'false');
    const needsCount = el('span', 'home-needs-count');
    needs.append(ui.icon('bell-dot', 'sm'), needsCount);
    needs.addEventListener('click', () => openNeeds());
    // Beside the agent it started (AC-226): back to the view alone.
    const unaside = ui.iconButton('layout-sidebar-right-off', 'Back to the conversation alone', { cls: 'sm home-unaside' }); unaside.id = 'home-unaside';
    unaside.addEventListener('click', () => post({ type: 'aside', on: false }));
    // The agent followed beside the conversation (AC-257): one click back into its head.
    const backAgent = el('button', 'home-back-agent'); backAgent.type = 'button'; backAgent.id = 'home-back-agent'; backAgent.hidden = true;
    const backLabel = el('span', 'home-back-agent-label');
    backAgent.append(ui.icon('eye', 'sm'), el('span', 'home-back-agent-verb', 'Back'), backLabel, el('kbd', null, '⌥⌘U'));
    backAgent.addEventListener('click', () => post({ type: 'backToAgent', runId: backAgent.dataset.run }));
    const grid = ui.iconButton('layout', 'Agent grid', { cls: 'sm home-grid' }); grid.id = 'home-agent-grid';
    grid.addEventListener('click', () => post({ type: 'command', command: 'overseer.toggleGrid' }));
    // Mods opens in its own window (standalone) or beside the conversation; one icon, beside the grid.
    const mods = ui.iconButton('extensions', 'Mods', { cls: 'sm' }); mods.id = 'home-mods';
    mods.addEventListener('click', () => post({ type: 'command', command: 'overseer.mods' }));
    // No "Where am I" pin (AC-66): Overseer › Jump To and ⌥⌘M go to each piece.
    route.append(modelButton, account, effort);
    head.append(route, vToggle, vstrip, el('span', 'spacer'), fresh, grid, mods, needs, unaside);
    // The conversation's level and Start fresh sit at the bottom right, under the message box, in the composer's foot when it is there.
    // (No footer row any more: the level is in the message box's "…" menu.)
    // The voice view's stage: the mark, the words heard and said, and the strip's controls.
    const stage = el('section', 'home-stage'); stage.id = 'voice-stage'; stage.hidden = true; stage.setAttribute('aria-label', 'Voice Mode');
    const voiceStage = window.OverseerVoiceStage && layers ? window.OverseerVoiceStage.create(stage, { post, layers }) : null;
    // What the latest request is doing now, in plain words (AC-228).
    const progress = el('div', 'home-progress'); progress.id = 'home-progress'; progress.setAttribute('role', 'status'); progress.hidden = true;
    const goal = el('section', 'goal-bar home-goal'); goal.id = 'home-goal'; goal.hidden = true; goal.setAttribute('aria-label', 'Overseer goal');
    const list = el('div', 'home-list'); list.id = 'home-conv'; list.setAttribute('role', 'log'); list.setAttribute('aria-live', 'polite'); list.setAttribute('aria-label', 'Conversation with Overseer');
    wrap.append(head, backAgent, stage, goal, progress, list);
    host.prepend(wrap);
    const sendButton = host.querySelector('.composer-row #start');
    if (sendButton) sendButton.before(vToggle);
    // While Overseer answers and nothing is typed, Send is Stop (as in Claude Code and Codex): it
    // interrupts Overseer's own turn. Typed words still go to Send, which keeps them for after it.
    const stop = ui.iconButton('debug-stop', 'Stop Overseer', { cls: 'primary send home-stop', shortcut: '⌘.' }); stop.id = 'home-stop'; stop.hidden = true;
    stop.addEventListener('click', () => { stop.disabled = true; post({ type: 'overseerStop' }); setTimeout(() => { stop.disabled = false; }, 4000); });
    if (sendButton) sendButton.after(stop);
    const taskField = host.querySelector('#task'), composerBox = host.querySelector('.composer.big');
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    const BUSY_WORDS = { placeholder: `Overseer is answering · ⏎ adds this to its answer · ${mac ? '⌘⏎' : 'Ctrl+⏎'} after it finishes`,
      title: `Add to Overseer's answer now (Enter) · send after it finishes (${mac ? '⌃Enter or ⌘Enter' : 'Ctrl+Enter'})` };
    const working = () => !!session && WORKING.has(session.run_status);
    function renderStop() {
      if (!sendButton || !host.isConnected || !document.body) return;
      const toOverseer = !composerBox || composerBox.dataset.target !== 'agent';
      const on = working() && toOverseer && !taskField?.value.trim() && !composerBox?.querySelector('.attach-chip');
      stop.hidden = !on; sendButton.hidden = on;
      // While Overseer answers, the box says what Enter and Ctrl+Enter do with the words.
      if (taskField) {
        const answering = working() && toOverseer;
        if (answering) { taskField.placeholder = BUSY_WORDS.placeholder; sendButton.title = BUSY_WORDS.title; taskField.dataset.busyWords = '1'; }
        else if (taskField.dataset.busyWords) { delete taskField.dataset.busyWords; taskField.placeholder = 'Tell Overseer what to do, or ask what is going on'; sendButton.title = 'Send to Overseer (Enter)'; }
      }
      document.body.dataset.overseerWorking = working() ? '1' : '';
    }
    if (taskField) taskField.addEventListener('input', renderStop);
    const tray = composerBox?.querySelector('.composer-tray');
    if (tray) new MutationObserver(renderStop).observe(tray, { childList: true });
    if (composerBox) new MutationObserver(renderStop).observe(composerBox, { attributes: true, attributeFilter: ['data-target'] });
    document.addEventListener('keydown', e => { if (e.key === '.' && (e.metaKey || e.ctrlKey) && !stop.hidden && host.isConnected && !host.hidden) { e.preventDefault(); stop.click(); } });
    let session, voiceOn = false, activity = {};
    const shown = new Map(); // message id -> element
    const voiceReqs = new Map(); // V-id -> the voice request (spoken requests' states)
    const stages = new Map(); // owner message id -> the request's stage
    const proposed = new Set(); // owner message ids whose request had a proposal (until its card comes)
    const retried = new Set(); // owner message ids sent again with Retry (once)

    // ---------- The owner's words and Overseer's replies.
    function spokenOf(m) { return m.source === 'owner' && m.surface === 'voice' && /Request (V-\d+): ([\s\S]*)$/.exec(m.text || ''); }
    function row(m) {
      const src = m.source || 'system';
      // A finish report the daemon wrote (no model could) reads as Overseer's own message.
      if (m.card && m.card.kind !== 'finish_report') { const c = card(m); c.dataset.id = m.id; c.dataset.ts = m.ts; c.dataset.cardSig = JSON.stringify(m.card); return c; }
      const r = el('div', `home-msg from-${src}`); r.dataset.id = m.id; r.dataset.ts = m.ts;
      if (m.card) { r.dataset.cardSig = JSON.stringify(m.card); r.dataset.report = m.card.kind; }
      const who = el('div', 'home-from');
      // A spoken request (Voice Mode): the owner's words, not the notes the daemon adds for Overseer.
      const spoken = spokenOf(m);
      if (src === 'overseer') who.append(ui.mark('sm'), el('span', null, 'Overseer'));
      else if (spoken) { const mic = ui.icon('mic', 'xs'); who.append(mic, el('span', null, 'You, by voice')); r.classList.add('spoken'); r.dataset.request = spoken[1]; spokenCard(r, who, spoken[2].trim(), m.ts); }
      else if (src === 'owner') who.append(ui.icon('account', 'xs'), el('span', null, 'You'));
      else who.append(ui.icon('info', 'xs'), el('span', null, { agent: 'An agent', system: 'Overseer' }[src] || 'Note'));
      let words = spoken ? spoken[2].trim() : m.text || '';
      // An agent named with `@` reaches Overseer with its id; the owner reads the name alone (AC-245).
      if (src === 'owner') words = words.replace(/\s\((?:r|p|sh|w)-[0-9a-f]{6,}\)/g, '');
      // Overseer's own notes about a proposal that could not be made: the reason, in plain words.
      const failed = src === 'overseer' && /^\(The proposal could not be (?:made|read)[:,]?\s*([\s\S]*?)\)$/.exec(words);
      if (failed) words = `I couldn't do that${failed[1] ? ': ' + plain(failed[1]) : '.'}`;
      const text = el('div', 'home-text', words);
      // Overseer's replies are Markdown, as in an agent's chat (lists, code, a quoted diff).
      if (src === 'overseer' && !failed && window.OverseerMarkdown) { text.classList.add('md'); window.OverseerMarkdown.render(text, window.OverseerPlain.states(words), { post }); }
      r.append(who, text);
      if (src === 'owner') {
        const st = el('button', 'req-stage'); st.type = 'button'; st.hidden = true;
        st.addEventListener('click', () => { const s = stages.get(m.id); if (s && s.run) post({ type: 'openAgent', runId: s.run, work: s.stage === 'done' }); });
        r.append(st);
        // A request Overseer could not answer: send the same words again, once (never a second copy).
        const retry = el('button', 'link req-retry', 'Retry'); retry.type = 'button'; retry.hidden = true; retry.dataset.action = 'retry';
        retry.title = 'Send this message to Overseer again'; retry.setAttribute('aria-label', 'Retry: send this message to Overseer again');
        retry.addEventListener('click', () => { const quiet = !!(stages.get(m.id) || {}).quiet; retry.disabled = true; retry.hidden = true; retried.add(m.id); post({ type: 'overseerRetry', id: m.id, ...(quiet ? { stalled: true } : {}) }); });
        // Overseer isn't responding: Stop its turn here too (the same Stop as the message box's).
        const halt = el('button', 'link req-stop', 'Stop'); halt.type = 'button'; halt.hidden = true; halt.dataset.action = 'stop';
        halt.title = "Stop Overseer's turn"; halt.addEventListener('click', () => { halt.disabled = true; post({ type: 'overseerStop' }); });
        r.append(retry, halt);
      }
      return r;
    }

    // Show the original controls only while the daemon still holds this exact message.
    function queueActions(message, element, queued) {
      const previous = element.querySelector('.queue-edit-actions');
      if (!queued || !['desktop', 'vscode'].includes(message.surface)) { previous?.remove(); return; }
      if (previous) return;
      const actions = el('div', 'queue-edit-actions');
      const target = { type: 'overseerQueue', sessionId: session.id, id: message.id, original: message.text };
      // An embedded reference carries an internal identifier. Never expose it in a text editor.
      if (element.querySelector('.home-text')?.textContent === message.text) {
        const edit = el('button', 'link', 'Edit'); edit.type = 'button'; edit.dataset.queueAction = 'edit';
        edit.onclick = () => ui.editQueued(message.text, change => post({ ...target, action: 'edit', ...change }));
        actions.append(edit);
      }
      const remove = el('button', 'link', 'Remove'); remove.type = 'button'; remove.dataset.queueAction = 'remove';
      remove.onclick = () => post({ ...target, action: 'remove' });
      actions.append(remove);
      element.append(actions);
    }

    function card(m) {
      const c = m.card, kind = c.kind || 'card';
      // Overseer's own chat could not be served: the daemon says it as one Notice,
      // drawn by the one renderer (notice-card.js), the same card agents get. Its Sign in is the
      // Accounts view's own sign-in for the account it names (the host's overseerSignIn).
      if (c.notice && window.OverseerNoticeCard) return noticeCard(c, kind);
      const r = el('div', `home-card card card-${kind}`); r.dataset.kind = kind; r.setAttribute('role', 'group');
      const head = el('div', 'card-head');
      // "Started X (claude) in my-app": the harness by its name (AC-245).
      const said = kind === 'cannot_answer' ? plain(m.text, 220) : kind === 'started' ? String(m.text || '').replace(/\((claude|codex|codex-app|opencode|opencode-serve|generic)\)/, (x, h) => `(${window.OverseerPlain.harness(h)})`) : m.text || kind;
      head.append(ui.icon(CARD_ICON[kind] || 'info', 'sm'), el('span', 'card-text', said));
      r.append(head);
      const detail = [];
      if (kind === 'report') { if (c.needs) detail.push(`Needs: ${c.needs}`); if (c.blocked) detail.push(`Blocked by: ${c.blocked}`); if (c.changed && c.changed.length) detail.push(`Changed: ${c.changed.join(', ')}`); }
      if (kind === 'ask') detail.push(c.answer ? `Answer: ${c.answer}` : 'Waiting for an answer');
      if (kind === 'answer') detail.push(`Question: ${c.question}`);
      // Said once (B8): the card's line already carries what it did.
      if (kind === 'done') { if (c.done && !String(m.text || '').includes(String(c.done).trim())) detail.push(c.done); if (c.left_out) detail.push(`Left out: ${c.left_out}`); }
      if (kind === 'finding') { detail.push(`${c.result}${c.held ? ' · held at once' : ''}${c.snapshot ? ' · snapshot ' + String(c.snapshot).slice(0, 8) : ''}`); }
      if (kind === 'started') {
        // Which account the new agent runs on (AC-235).
        const run = (getState().runs || []).find(x => x.id === c.agent);
        const p = run && run.profile_id && (getState().profiles || []).find(x => x.id === run.profile_id);
        if (p) detail.push((p.account && p.account.short) || p.name);
        // The task, unless it is the title the card already names (B8).
        const task = c.prompt ? ui.firstLine(c.prompt, 160) : '';
        const named = (run && run.title) || '';
        if (task && task !== named && !String(m.text || '').includes(task)) detail.push(task);
      }
      if (kind === 'cannot_answer' && c.reason) detail.push(plain(c.reason));
      if (kind === 'conflict' && c.resolution && c.resolution.action) detail.push(`Resolved by ${String(c.resolution.action).replace(/_/g, ' ')}`);
      if (detail.length) r.append(el('div', 'card-detail', detail.join(' · ')));
      const agent = c.agent || c.run_id;
      if (agent) {
        // A card opens its agent (AC-226).
        r.classList.add('opens'); r.dataset.run = agent; r.tabIndex = 0; r.title = 'Open this agent';
        const open = () => post({ type: 'openAgent', runId: agent });
        r.addEventListener('click', e => { if (!e.target.closest('button')) open(); });
        r.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === r) { e.preventDefault(); open(); } });
      }
      if (kind === 'started' && c.agent) {
        // Meant for Overseer after all: stop the agent just started and ask instead.
        const b = el('button', 'link', 'Ask Overseer instead'); b.type = 'button'; b.dataset.action = 'ask-overseer-instead';
        b.addEventListener('click', () => { b.disabled = true; post({ type: 'overseerUndoStart', runId: c.agent, text: c.prompt || '' }); });
        // View, at the card's bottom right: opens the agent that was started (the whole card does too).
        const view = el('button', 'btn primary sm card-view', 'View'); view.type = 'button'; view.dataset.action = 'view-agent';
        view.title = 'Open this agent'; view.setAttribute('aria-label', 'View this agent');
        view.addEventListener('click', e => { e.stopPropagation(); post({ type: 'openAgent', runId: c.agent }); });
        const actions = el('div', 'card-actions'); actions.append(b, view);
        r.append(actions);
      }
      if (kind === 'trouble') noneUsable(r, c);
      if (kind === 'conflict') ui.conflictActions(r, c, post);
      // Overseer's account can't be used (AC-323): a link to its setting, and Retry once it can.
      if (kind === 'account_refused') {
        const b = el('button', 'btn sm account-setting', "Change Overseer's account"); b.type = 'button'; b.dataset.action = 'overseer-account';
        b.addEventListener('click', () => document.getElementById('home-account')?.click());
        const groups = el('button', 'link', 'Accounts'); groups.type = 'button';
        groups.addEventListener('click', () => post({ type: 'command', command: 'overseer.accounts.focus' }));
        r.append(b, groups);
      }
      // An agent's own question, relayed (AskUserQuestion, request_user_input): one button per
      // option as a shortcut; the owner can also answer in their own words below.
      if (kind === 'needs' && c.need === 'question') questionCard(r, m, c);
      // The account's sign-in ran out (the daemon's typed flag, never the harness's words): the next
      // step is to sign in again, not a generic failure.
      if (kind === 'cannot_answer' && c.sign_in) {
        r.classList.add('sign-in');
        const b = el('button', 'btn sm sign-in-again', 'Sign in again'); b.type = 'button'; b.dataset.action = 'sign-in-again';
        b.setAttribute('aria-label', "Sign in again with Overseer's account");
        b.title = "Overseer's account needs you to sign in again; then Retry sends your words.";
        b.addEventListener('click', () => post({ type: 'overseerSignIn' }));
        r.append(b);
      }
      return r;
    }

    /** An agent in trouble that no account can take: what the owner can do, and a button for each. */
    function noneUsable(r, c) {
      const none = window.AccountGroupsText && window.AccountGroupsText.noneUsable(c.none_usable);
      if (!none) return;
      r.classList.add('none-usable');
      r.append(el('div', 'card-detail none-usable-words', none.words));
      const actions = fixButtons(none);
      if (actions.children.length) r.append(actions);
    }
    function fixButtons(none) {
      const actions = el('div', 'card-actions none-usable-fixes'); actions.setAttribute('role', 'group'); actions.setAttribute('aria-label', 'What you can do');
      for (const fix of none.fixes) {
        const b = el('button', 'btn sm none-usable-fix', fix.label); b.type = 'button'; b.dataset.fix = `${fix.kind}:${fix.id}`;
        b.addEventListener('click', e => {
          e.stopPropagation(); b.disabled = true;
          post(fix.kind === 'sign_in' ? { type: 'overseerSignIn', profileId: fix.id } : { type: 'accountEnabled', kind: fix.kind, id: fix.id, enabled: true });
        });
        actions.append(b);
      }
      return actions;
    }

    function noticeCard(c, kind) {
      const n = c.notice;
      const notice = window.OverseerNoticeModel ? window.OverseerNoticeModel.make(n) : n;
      const drawn = window.OverseerNoticeCard.render(notice, { harness: n.data && n.data.to && n.data.to.harness,
        onAction: (x, a) => { if (a.message) post(a.message); } });
      const r = el('div', 'home-notice home-own-notice'); r.dataset.kind = kind; r.dataset.noticeId = n.id || '';
      r.append(drawn);
      return r;
    }

    function questionCard(r, m, c) {
      r.classList.add('question-card'); r.dataset.request = c.request || '';
      const head = r.querySelector('.card-text');
      const lines = String(m.text || '').split('\n');
      if (head && Array.isArray(c.questions) && c.questions.length) head.textContent = lines[0];
      // Open until a later card says it was answered (or it is settled elsewhere): the daemon
      // refuses an answer to a question that is no longer open, and the card says so.
      const settled = (getState().runs || []).some(x => x.id === c.agent && (x.pending_requests || []).some(p => p.key === c.request && p.lifecycle !== 'pending'));
      const open = c.state === 'asked' && !settled;
      if (c.state !== 'asked' && c.request) for (const b of list.querySelectorAll(`.question-card[data-request="${CSS.escape(c.request)}"] .question-option`)) b.disabled = true;
      for (const q of c.questions || []) {
        const opts = el('div', 'question-options'); opts.setAttribute('role', 'group'); opts.setAttribute('aria-label', q.question || 'Options');
        (q.options || []).forEach((o, i) => {
          const b = el('button', 'btn sm question-option'); b.type = 'button'; b.dataset.option = String(i + 1);
          b.append(el('span', 'question-option-label', `${i + 1}. ${o.label}`));
          if (o.description) b.append(el('span', 'muted small question-option-detail', o.description));
          b.title = o.description || o.label; b.disabled = !open || (c.questions || []).length !== 1;
          b.addEventListener('click', e => { e.stopPropagation(); for (const x of opts.querySelectorAll('button')) x.disabled = true; post({ type: 'answerQuestion', runId: c.agent, requestKey: c.request, text: o.label }); });
          opts.append(b);
        });
        r.append(opts);
      }
      if (open) r.append(el('div', 'muted small question-hint', 'Open this card to answer in the agent’s chat.'));
    }

    function desktopProposal(p) {
      const notice = window.OverseerNoticeModel?.desktopProposal(p);
      if (!notice) return undefined;

      const card = window.OverseerNoticeCard.render(notice, { onAction: (n, action) => {
        status.textContent = action.id === 'run' ? 'Opening…' : 'Cancelling…';
        post(action.message);
      } });
      card.classList.add('proposal', 'desktop-launch');
      card.dataset.id = p.id; card.dataset.ts = p.ts;
      const status = el('div', 'proposal-status notice-status'); status.setAttribute('role', 'status');
      status.textContent = p.state === 'answering' ? 'Opening…' : p.state === 'settling' ? 'Going out in a moment unless you cancel it' : p.result || '';
      card.append(status);
      if (notice.resolved) { card.classList.add('answered'); card.dataset.state = p.state; card.dataset.sig = proposalSignature(p); }
      return card;
    }

    function proposalSignature(p) {
      const states = [p.state, (p.rows || []).map(r => r.state)];
      if ((p.actions || []).some(a => a.action === 'open_app')) states.push(p.result, p.outcome, p.actions);
      return JSON.stringify(states);
    }

    // The local start is one row of the same proposal. Its approval still covers every row.
    function proposalItem(action, line, receipt = false) {
      const text = value => typeof value === 'string' && value.trim() ? value : '';
      const modelLabel = model => model.replace(/^ollama\//, '').replace(/^qwen(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)b$/i, 'Qwen $1 $2B');
      const reviewTask = (item, folder, model, prompt, swarm) => {
        const revisionFields = swarm ? [el('div', 'proposal-label', 'Source revision'),
          el('code', null, text(swarm.repositories[0]?.source_commit) || 'Revision unavailable'),
          el('div', null, 'Workers use file tools. The director checks the combined changes.')] : [];
        const review = el('details');
        const task = el('pre', null, text(prompt) || 'Task text unavailable');
        task.tabIndex = 0;
        review.append(el('summary', null, 'Review task and destination'),
          el('div', 'proposal-label', 'Project folder'), el('code', null, folder || 'Folder unavailable'),
          el('div', 'proposal-label', 'Model'), el('code', null, model || 'Model unavailable'),
          ...revisionFields, el('div', 'proposal-label', swarm ? 'Objective for the Swarm' : 'Task for the agent'), task);
        // A tall disclosure can open below the bottom edge of the chat.
        // Follow the owner's click once, without changing keyboard focus.
        review.addEventListener('toggle', () => {
          if (review.open) review.closest('.proposal')?.scrollIntoView({ block: 'nearest' });
        });
        item.append(review);
        return item;
      };
      if (action?.action === 'swarm' && action.op === 'start') {
        const view = action.start_readback;
        const model = text(view?.director?.model);
        const targets = view?.account_pool?.targets;
        if (view?.director?.profile_id !== 'local-ollama' || view.director.harness !== 'opencode'
            || view.director.state !== 'qualified' || !model.startsWith('ollama/') || view.worker_route?.model !== model
            || targets?.length !== 1 || targets[0] !== 'local-ollama' || view.repositories?.length !== 1
            || view.source_change_permission !== 'isolated') return el('li', null, line);
        const folder = text(view.repositories[0]?.repo_root);
        const item = el('li', 'proposal-start');
        item.append(el('div', null, `${receipt ? 'Local Swarm' : 'Start local Swarm'} “${text(view.category) || 'Untitled'}” in ${ui.basename(folder) || 'Folder unavailable'}`),
          el('div', 'proposal-route', `${modelLabel(model)} · ${text(view.summary) || 'Limits unavailable'}`),
          el('div', null, 'The Swarm shares one Ollama model. Automatic edits and checks in isolated worktrees. No cloud fallback.'));
        return reviewTask(item, folder, model, view.objective, view);
      }
      if (action?.action !== 'start' || action.harness !== 'opencode-serve' || action.profile_id !== 'local-ollama'
          || action.local_delivery?.outside || action.blocked_on || action.route?.how === 'auto') return el('li', null, line);
      const folder = text(action.repo);
      const model = text(action.model);
      const tag = modelLabel(model);
      const permissions = { manual: 'Ask first', acceptEdits: 'Accept edits', plan: 'Plan only', auto: 'Auto' };
      const mode = Object.hasOwn(permissions, action.permission_mode) ? permissions[action.permission_mode] : 'Permissions unavailable';
      // task.create defaults to a new worktree if the proposal omits workspace_mode.
      const workspace = action.workspace_mode ?? action.workspace ?? 'worktree';
      const location = workspace === 'worktree' ? 'Separate worktree'
        : ['current', 'local'].includes(workspace) ? 'Current checkout' : 'Workspace unavailable';
      const item = el('li', 'proposal-start');
      const title = text(action.title) || 'Untitled task';
      item.append(el('div', null, `${receipt ? 'Task' : 'Start'} “${title}” in ${ui.basename(folder) || 'Folder unavailable'} · ${location}`),
        el('div', 'proposal-route', `${tag || 'Model unavailable'} · On this Mac · ${mode}`));
      return reviewTask(item, folder, model, action.prompt);
    }

    function proposal(p) {
      const desktop = desktopProposal(p);
      if (desktop) return desktop;
      const card = el('div', 'proposal'); card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Overseer proposes'); card.dataset.id = p.id; card.dataset.ts = p.ts;
      const head = el('div', 'proposal-head'); head.append(ui.mark('sm'), el('span', null, 'Overseer will'));
      if (p.cause === 'voice') { const mic = ui.icon('mic', 'xs'); mic.removeAttribute('aria-hidden'); mic.setAttribute('role', 'img'); mic.setAttribute('aria-label', 'From a spoken request'); mic.title = 'From a spoken request'; head.append(mic); card.classList.add('spoken'); }
      const list = el('ul', 'proposal-list');
      const lines = p.lines || (p.actions || []).map(a => a.action + (a.title ? ' ' + a.title : '') + (a.blocked_on ? `. ${a.blocked_on}: answer the permission first?` : ''));
      lines.forEach((line, index) => list.append(proposalItem(p.actions?.[index], line)));
      const status = el('div', 'proposal-status'); status.setAttribute('role', 'status');
      const yes = el('button', 'btn primary sm', 'Yes'); yes.type = 'button'; yes.dataset.proposal = 'yes';
      const no = el('button', 'btn sm', 'No'); no.type = 'button'; no.dataset.proposal = 'no';
      const row = el('div', 'proposal-actions'); row.append(yes, no);
      card.append(head, list, row, status);
      const decide = ok => { yes.disabled = no.disabled = true; status.textContent = ok ? 'Working…' : 'Declining…'; post({ type: 'overseerAnswer', id: p.id, yes: ok }); };
      yes.addEventListener('click', () => decide(true));
      no.addEventListener('click', () => decide(false));
      if (p.state === 'settling') { status.textContent = 'Going out in a moment unless you cancel it'; row.hidden = true; }
      else if (p.state && p.state !== 'open') { status.textContent = plain(p.result || p.state); row.hidden = true; card.classList.add('answered'); }
      return card;
    }

    // An answered proposal (AC-185): what Overseer did, with one row per agent: why it was chosen,
    // the delivery, the state and when it got there; the whole text sent is the row's tooltip. A
    // row opens its agent (AC-226).
    const STATE = { yes: 'Done', done: 'Done', no: 'Declined', cancelled: 'Cancelled', stale: 'Not done', not_done: 'Not done', failed: 'Failed', refused: 'Refused' };
    // A card carried out is titled by its outcome (the daemon's): "Done" only when every row went through.
    const OUTCOME = { partly: 'Partly done', not_done: 'Not done' };
    // Why an agent was chosen and how the words reached it, in words (AC-245).
    const WHY = { named: 'you named it' };
    const DELIVERY = { add: 'added to its work', advisory: 'for its information', start: 'a new agent', stop: 'stop', allow: 'allowed', deny: 'denied', guardrail: 'a guardrail', auto: 'as it fits' };
    const ROW = { held: 'held', sent: 'sent', delivered: 'delivered', picked_up: 'picked up', answered: 'answered', failed: 'failed', cancelled: 'cancelled', not_sent: 'not sent' };
    // A dispatch stores the Swarm id, which cannot be opened as an agent.
    // Only a confirmed launch gets the live status and director shortcut.
    function startedSwarm(c) {
      const r = c.rows?.[0];
      return c.rows?.length === 1 && ['yes', 'done'].includes(c.state) && !OUTCOME[c.outcome]
        && r.action === 'swarm' && r.delivery === 'start' && r.state === 'sent' && r.run_id;
    }
    function swarmProgress(card, id) {
      card.dataset.swarm = id;
      const status = el('span', 'proposal-status');
      status.setAttribute('role', 'status');
      const director = el('button', 'swarm-director link', 'Open director');
      director.type = 'button';
      director.addEventListener('click', () => {
        if (director.dataset.run) post({ type: 'openAgent', runId: director.dataset.run });
      });
      const row = el('div', 'proposal-actions');
      row.append(status, director);
      const review = el('details', 'swarm-review proposal-start');
      const diff = el('pre');
      diff.tabIndex = 0;
      review.hidden = true;
      review.append(el('summary', null, 'Review checked changes'), el('code'), diff);
      review.addEventListener('toggle', () => {
        diff.textContent = '';
        if (!review.open || !review.dataset.commit) return;
        diff.textContent = 'Reading the checked revision…';
        post({ type: 'swarmReview', id, commit: review.dataset.commit });
      });
      const details = el('div', 'swarm-summary');
      details.hidden = true;
      card.append(row, details, review);
    }
    function swarmReview(message) {
      for (const card of list.querySelectorAll('.done-card[data-swarm]')) {
        const review = card.querySelector('.swarm-review');
        if (card.dataset.swarm === message.id && review.open && review.dataset.commit === message.commit) {
          review.querySelector('pre').textContent = message.diff || message.error;
        }
      }
    }
    function refreshSwarmReceipts() {
      const swarms = getState().swarms || [];
      for (const card of list.querySelectorAll('.done-card[data-swarm]')) {
        const current = swarms.find(s => s.id === card.dataset.swarm);
        const status = card.querySelector('.proposal-status');
        let label = current?.status ? 'Swarm ' + current.status : 'See Swarm in the sidebar';
        if (current?.status === 'completed') {
          const result = current.integrated === true ? 'Changes integrated and checked'
            : current.integrated === false ? 'No changes integrated' : 'Check the result';
          label = 'Swarm finished · ' + result;
        }
        if (status.textContent !== label) status.textContent = label;
        const details = card.querySelector('.swarm-summary');
        const summary = current?.summary || '';
        if (details.dataset.shown !== summary) {
          details.dataset.shown = summary;
          details.hidden = !summary;
          details.replaceChildren(...summary.split('\n').map(line => el('div', 'card-detail', line)));
        }
        const button = card.querySelector('.swarm-director');
        button.hidden = !current?.director;
        button.dataset.run = current?.director || '';
        const review = card.querySelector('.swarm-review');
        const commit = current?.status === 'completed' && current.integrated && current.reviewCommit || '';
        if (review.dataset.commit !== commit) {
          review.open = false;
          review.hidden = !commit;
          review.dataset.commit = commit;
          review.querySelector('code').textContent = commit ? 'Checked commit ' + commit : '';
          review.querySelector('pre').textContent = '';
        }
      }
    }
    function answered(c) {
      const desktop = desktopProposal(c);
      if (desktop) return desktop;
      const card = el('div', 'proposal answered done-card'); card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'What Overseer did'); card.dataset.id = c.id; card.dataset.state = c.state; card.dataset.ts = c.ts;
      const swarm = startedSwarm(c);
      const waiting = ['yes', 'done'].includes(c.state) && (c.rows || []).some(row => row.state === 'held');
      // Closed by the daemon because it was done another way (B3): quiet, not "Not done".
      if (closed(c)) card.classList.add('closed');
      const head = el('div', 'proposal-head'); head.append(ui.mark('sm'), el('span', null, swarm ? 'Swarm started' : waiting ? 'Waiting' : closed(c) ? (/^Already done/.test(c.result) ? 'Done already' : 'Not needed') : OUTCOME[c.outcome] || STATE[c.state] || plain(c.state)));
      const by = window.OverseerPlain.answeredBy(c.answered_by, c.surface);
      if (by) head.append(el('span', 'card-by', by));
      const list = el('ul', 'proposal-list');
      (c.lines || []).forEach((line, i) => list.append(proposalItem(c.actions?.[i], line, true)));
      card.append(head, list);
      if (swarm) swarmProgress(card, swarm);
      else if ((c.rows || []).length) {
        const rows = el('div', 'card-rows'); rows.setAttribute('role', 'list');
        for (const r of c.rows) {
          const row = el('div', 'card-row'); row.setAttribute('role', 'listitem'); row.dataset.state = r.state; row.dataset.run = r.run_id || '';
          const at = r.answered_ms || r.picked_ms || r.delivered_ms || r.sent_ms || r.held_ms;
          const times = [['held', r.held_ms], ['sent', r.sent_ms], ['delivered', r.delivered_ms], ['picked up', r.picked_ms], ['answered', r.answered_ms]].filter(x => x[1]).map(([k, v]) => `${k} ${clock(v)}`).join(' · ');
          const isSwarm = r.action === 'swarm';
          const who = el('button', 'card-row-agent link', isSwarm ? 'Swarm' : r.title || (r.action === 'start' ? 'New agent' : 'Agent')); who.type = 'button';
          who.disabled = isSwarm || !r.run_id; who.title = isSwarm ? 'See Swarm in the sidebar' : r.run_id ? 'Open this agent' : 'Not started';
          who.addEventListener('click', () => post({ type: 'openAgent', runId: r.run_id }));
          const meta = isSwarm ? plain(r.delivery) : [WHY[r.why] || r.why, DELIVERY[r.delivery] || r.delivery].filter(Boolean).join(' · ');
          row.append(who, el('span', 'card-row-meta', meta), el('span', `card-row-state state-${r.state}`, ROW[r.state] || plain(r.state)), el('span', 'card-row-time', clock(at)));
          row.title = `${(r.message || '').replace(/\s\((?:r|p|sh|w)-[0-9a-f]{6,}\)/g, '')}\n\nWhy: ${meta || '—'}\n${times}`;
          rows.append(row);
        }
        card.append(rows);
      }
      // The title already says the outcome: the line under the rows says why, once.
      const why = OUTCOME[c.outcome] ? String(c.result || '').replace(/^(?:Not|Partly) done: /, '') : c.result;
      if (why && !swarm) card.append(el('div', 'proposal-status', plain(why, 140)));
      card.dataset.sig = JSON.stringify([c.state, (c.rows || []).map(r => r.state)]);
      return card;
    }

    // A spoken request's card (AC-219): the words, the state (its stage line) and the time; the
    // request's id stays in a data attribute for the tests and in the daemon's logs. Its accessible
    // name reads "You, by voice, at 10:24: <the words>".
    function spokenCard(e, who, words, ts) {
      const at = ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      if (at) { const t = el('time', 'home-when', at); t.dateTime = new Date(ts).toISOString(); who.append(t); }
      const said = String(words).length > 120 ? String(words).slice(0, 119).trimEnd() + '…' : String(words);
      e.setAttribute('role', 'group');
      e.setAttribute('aria-label', `You, by voice${at ? ', at ' + at : ''}: ${said}`);
    }

    // A spoken request that never reached the conversation (a built-in phrase, a stop, a
    // permission answered, a message straight to the agent spoken to): a row of its own, by time.
    function voiceRow(r) {
      const e = el('div', 'home-msg from-owner spoken voice-only'); e.dataset.id = 'v:' + r.id; e.dataset.ts = r.ts; e.dataset.request = r.id;
      const who = el('div', 'home-from'); who.append(ui.icon('mic', 'xs'), el('span', null, 'You, by voice'));
      spokenCard(e, who, r.words || '', r.ts);
      const st = el('button', 'req-stage'); st.type = 'button'; st.hidden = true;
      st.addEventListener('click', () => { const s = stages.get('v:' + r.id); if (s && s.run) post({ type: 'openAgent', runId: s.run, work: s.stage === 'done' }); });
      e.append(who, el('div', 'home-text', r.words || ''), st);
      return e;
    }

    /** Keeps the list in time order: a row is placed before the first later one. */
    function place(e) {
      const ts = Number(e.dataset.ts || 0);
      const later = ts && [...list.children].find(x => Number(x.dataset.ts || 0) > ts);
      if (later) list.insertBefore(e, later); else list.append(e);
    }

    // ---------- Overseer's reply as it is written: the three dots until
    // the first words come, then the words in a reply bubble with the normal rendering, redrawn at
    // most once a frame and about 20 times a second, only the blocks that changed. The finished
    // message takes its place in the same redraw, so the reply is never shown twice or not at all;
    // words of a turn that failed are taken away.
    const partials = new Map(); // block -> { e, state, text, drawn, timer, frame, ended }
    const PARTIAL_MS = 50;
    let streamedTimer;
    function partialBubble(block) {
      const r = el('div', 'home-msg from-overseer streaming'); r.dataset.block = String(block); r.dataset.state = 'streaming';
      r.setAttribute('aria-busy', 'true');
      const who = el('div', 'home-from'); who.append(ui.mark('sm'), el('span', null, 'Overseer'));
      r.append(who, el('div', 'home-text md'));
      return r;
    }
    function cancelDraw(b) {
      clearTimeout(b.timer); b.timer = undefined;
      if (b.frame) cancelAnimationFrame(b.frame);
      b.frame = undefined;
    }
    function drawPartial(b) {
      cancelDraw(b); b.drawn = Date.now();
      if (!b.e.isConnected || b.shown === b.text) return;
      const near = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      const text = b.e.querySelector('.home-text');
      if (window.OverseerMarkdown) window.OverseerMarkdown.renderGrowing(text, window.OverseerPlain ? window.OverseerPlain.states(b.text) : b.text, { post });
      else text.textContent = b.text;
      b.shown = b.text;
      if (near) list.scrollTop = list.scrollHeight;
    }
    /** Draws the latest words in the next frame, never sooner than PARTIAL_MS after the last draw. */
    function drawSoon(b) {
      if (b.timer || b.frame) return;
      const inFrame = () => { b.timer = undefined; b.frame = requestAnimationFrame(() => { b.frame = undefined; drawPartial(b); }); };
      const wait = PARTIAL_MS - (Date.now() - b.drawn);
      if (wait > 0) b.timer = setTimeout(inFrame, wait); else inFrame();
    }
    function dropPartial(block) {
      const b = partials.get(block); if (!b) return;
      cancelDraw(b); clearTimeout(b.expire); if (b.e) b.e.remove(); b.ended = true; b.e = null;
      setTimeout(() => { if (partials.get(block) === b) partials.delete(block); }, 60000);
    }
    // The finished reply came: its bubble goes in the same redraw, and the dots stay away a moment
    // (the turn's end follows at once) so nothing blinks in between.
    function partialsGiveWay(added) {
      for (const m of added) {
        const open = [...partials.entries()].filter(([, b]) => b.e);
        const hit = open.find(([, b]) => b.state === 'final')
          || open.find(([, b]) => b.text && String(m.text || '').trim().startsWith(b.text.trim().slice(0, 40)));
        if (!hit) continue;
        dropPartial(hit[0]);
        list.classList.add('home-streamed'); clearTimeout(streamedTimer);
        streamedTimer = setTimeout(() => list.classList.remove('home-streamed'), 1500);
      }
    }
    function partial(p) {
      if (!p || !session || (session.run_id && p.run_id !== session.run_id)) return;
      let b = partials.get(p.block);
      if (p.state === 'streaming') {
        if (b && b.ended) return;
        if (!b) {
          b = { e: partialBubble(p.block), state: 'streaming', text: '', drawn: 0 };
          partials.set(p.block, b);
          const typing = list.querySelector('.home-typing');
          if (typing) list.insertBefore(b.e, typing); else list.append(b.e);
          list.classList.remove('home-streamed');
        }
        b.text = String(p.text || '');
        // The bubble comes with its first words; later words wait for their frame.
        if (!b.drawn) drawPartial(b); else drawSoon(b);
        return;
      }
      if (!b || !b.e) return;
      if (p.state === 'final') {
        // Shown whole until the finished message replaces it (never longer than a few seconds).
        b.state = 'final'; b.e.dataset.state = 'final'; b.e.removeAttribute('aria-busy');
        drawPartial(b);
        b.expire = setTimeout(() => dropPartial(p.block), 10000);
      } else dropPartial(p.block);
    }

    // ---------- Stages (AC-228): thinking, going out or waiting for a yes, starting the agent,
    // working (live activity and elapsed time), then done, stuck or failed.
    const runOf = id => (getState().runs || []).find(r => r.id === id);
    function agentStage(row, card) {
      const run = row.run_id && runOf(row.run_id);
      const title = (run && run.title) || row.title || 'the agent';
      if (row.state === 'failed' || row.state === 'not_sent') return { stage: 'failed', reported: true, text: row.action === 'start' ? `Could not start ${title}${row.message && /Not started: ([^\n]*)/.test(row.message) ? ': ' + plain(/Not started: ([^\n]*)/.exec(row.message)[1]) : ''}` : `Not sent to ${title}`, run: row.run_id };
      if (row.state === 'cancelled') return { stage: 'done', text: `Cancelled for ${title}`, run: row.run_id };
      if (!run) return row.action === 'start' ? { stage: 'starting', text: `Starting ${title}`, run: row.run_id } : { stage: 'done', text: `Sent to ${title}`, run: row.run_id };
      const act = activity[run.id];
      const since = row.action === 'start' ? run.created_ms : (row.delivered_ms || row.sent_ms || row.held_ms || card.answered_ms || run.created_ms);
      switch (run.status) {
        case 'queued': case 'starting': return { stage: 'starting', text: row.action === 'start' ? `Starting ${title}` : `${title} is starting`, run: run.id };
        case 'running': {
          if (row.action !== 'start' && row.state === 'held') return { stage: 'working', text: `${title} gets it when its turn ends`, run: run.id, since };
          const quiet = act && act.at ? Date.now() - act.at : Date.now() - since;
          if (quiet > STUCK_MS) return { stage: 'stuck', text: `${title} has shown no activity for ${elapsed(quiet)}`, run: run.id, since };
          return { stage: 'working', text: `${title} is working`, detail: act && act.text ? act.text : '', run: run.id, since };
        }
        // Blocked on the owner (AC-241): said as such, never "done"; the stage opens its chat to answer.
        case 'waiting_for_user': return { stage: 'stuck', text: run.attention && run.attention.kind === 'permission' ? `${title} is blocked on your permission${run.attention.tool ? ` to use ${window.OverseerPlain ? window.OverseerPlain.tool(run.attention.tool) : run.attention.tool}` : ''}: answer it?` : `${title} needs you`, run: run.id };
        case 'waiting_for_connection': return { stage: 'stuck', text: `${title} waits for a connection`, run: run.id };
        case 'waiting_for_memory': return { stage: 'stuck', text: `${title} waits for memory`, run: run.id };
        case 'completed': return { stage: 'done', text: row.action === 'start' ? `${title} finished` : row.state === 'answered' || row.state === 'picked_up' ? `${title} is done with it` : `${title} finished`, run: run.id };
        // The daemon's plain reason follows the agent's name ("reached its account's usage limit", AC-239).
        case 'failed': case 'disconnected': return { stage: 'failed', text: run.plain_reason ? `${title} ${run.plain_reason.charAt(0).toLowerCase()}${run.plain_reason.slice(1)}` : `${title} failed${run.exit_reason ? ': ' + plain(run.exit_reason, 90) : ''}`, run: run.id };
        case 'interrupted': return { stage: 'failed', text: `${title} was stopped`, run: run.id };
        default: return { stage: 'done', text: `${title}: ${ui.statusText(run.status)}`, run: run.id };
      }
    }
    const ORDER = ['failed', 'stuck', 'starting', 'working', 'done'];
    function cardStage(c) {
      if (!c) return null;
      if (startedSwarm(c)) return { stage: 'done', text: 'Swarm started' };
      if (c.state === 'no') return { stage: 'done', text: 'Declined: nothing was done' };
      if (c.state === 'cancelled') return { stage: 'done', text: 'Cancelled: nothing was sent' };
      if (closed(c)) return { stage: 'done', text: plain(c.result) };
      // What the card itself reports as not done is never said again under the owner's words.
      if (c.state === 'stale' || c.state === 'not_done') return { stage: 'failed', reported: true, text: plain(c.result) || 'Not done' };
      if (c.state === 'failed' || c.state === 'refused') return { stage: 'failed', reported: true, text: plain(c.result) || 'It did not work' };
      const rows = (c.rows || []).filter(r => r.action !== 'swarm');
      if (!rows.length) { const failed = /did not work/.test(plain(c.result)); return { stage: failed ? 'failed' : 'done', reported: failed, text: plain(c.result) || 'Done' }; }
      const each = rows.map(r => agentStage(r, c));
      each.sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage));
      const s = each[0];
      if (rows.length > 1 && s.stage === 'done') return { ...s, text: `Done: ${rows.length} agents` };
      return s;
    }
    // Thinking or answered is never a line under the owner's words: the dots and the reply say it.
    const THINKING = { stage: 'thinking', pinned: 'Overseer is thinking' };
    const VOICE_STAGE = { taken: ['thinking'], thinking: ['thinking'], settling: ['sending', 'Going out in a moment'], waiting: ['waiting', 'Waits for your yes'], waiting_turn: ['thinking', 'Waits for the requests before it'], sent: ['done', 'Sent'], partly_sent: ['failed', 'Partly sent: the card says what'], cancelled: ['done', 'Cancelled: nothing was sent'], corrected: ['done', 'Corrected by what you said next'], superseded: ['done', 'Replaced by your correction'], joined: ['done', 'Joined with what you said next'], not_sent: ['failed', 'Not sent'], answered: ['done'], done: ['done', 'Done'], not_for_overseer: ['aside', 'Not meant for Overseer: kept as context'] };
    function stageOf(owner, group, latest) {
      const spoken = spokenOf(owner);
      const vr = spoken ? voiceReqs.get(spoken[1]) : owner.voice;
      if (vr && ['not_for_overseer', 'cancelled', 'not_sent', 'corrected', 'superseded', 'joined'].includes(vr.state)) {
        const [stage, text] = VOICE_STAGE[vr.state];
        return { stage, text: vr.state === 'not_sent' && vr.done ? plain(vr.done) : text };
      }
      // Overseer's own run waits on the owner (a permission it asked), or has gone quiet: said
      // plainly (19 minutes of dots behind a Glob).
      const own = latest && ownStage();
      if (own) return own;
      const byProposal = vr && vr.proposal && ((session && session.cards) || []).find(c => c.id === vr.proposal);
      const c = byProposal || group.cards[group.cards.length - 1];
      if (c) return cardStage(c);
      const p = (vr && vr.proposal && ((session && session.proposals) || []).find(x => x.id === vr.proposal)) || group.proposals[group.proposals.length - 1];
      if (p?.state === 'answering') return { stage: 'sending', text: 'Opening…' };
      if (p) return p.state === 'settling' ? { stage: 'sending', text: 'Going out in a moment unless you cancel it' } : { stage: 'waiting', text: 'Waits for your yes' };
      // Answered a moment ago and being carried out: not a card yet.
      if (proposed.has(owner.id)) return { stage: 'sending', text: 'Going ahead' };
      const turn = session && ACTIVE.has(session.run_status);
      // The last word on the request decides: a failure followed by an answer (after Retry, or
      // after Continuity moved Overseer) is answered, and a turn under way again is no failure.
      const said = group.replies.filter(m => m.source === 'overseer' || (m.card && ['cannot_answer', 'continuity', 'account_refused', 'account_moved'].includes(m.card.kind)));
      const lastSaid = said[said.length - 1];
      const failedReply = lastSaid && lastSaid.card && lastSaid.card.kind === 'cannot_answer' ? lastSaid : null;
      if (failedReply && latest && session && WORKING.has(session.run_status)) return { stage: 'thinking', pinned: 'Overseer is trying again' };
      // A daemon Notice is already in plain words: its title is the stage, as written.
      const noticeTitle = failedReply && failedReply.card.notice && String(failedReply.card.notice.title || '').replace(/\.$/, '');
      if (noticeTitle) return { stage: 'failed', retry: true, text: noticeTitle.length > 140 ? noticeTitle.slice(0, 139) + '…' : noticeTitle };
      if (failedReply) return { stage: 'failed', retry: true, text: `Overseer couldn't answer${failedReply.card.reason ? ': ' + plain(failedReply.card.reason, 100) : ''}` };
      if (group.replies.some(m => m.card && m.card.kind === 'aside')) return { stage: 'aside', text: VOICE_STAGE.not_for_overseer[1] };
      if (latest && (turn || (vr && ['taken', 'thinking', 'waiting_turn'].includes(vr.state)))) return THINKING;
      if (vr && VOICE_STAGE[vr.state]) { const [stage, text] = VOICE_STAGE[vr.state]; return { stage, text: vr.done ? plain(vr.done) : text }; }
      if (group.replies.length) return { stage: 'done' };
      if (latest && Date.now() - owner.ts < 15000) return THINKING;
      return null;
    }
    function ownStage() {
      if (!session) return null;
      const w = session.waiting_on;
      if (w) return { stage: 'waiting', own: true, text: waitingText(w) };
      if (session.quiet && WORKING.has(session.run_status)) return { stage: 'failed', quiet: true, retry: true, text: "Overseer isn't responding" };
      return null;
    }
    function waitingText(w) {
      const what = [w.tool, w.target].filter(Boolean).join(' ');
      return w.kind === 'permission' ? `Waiting for your permission: ${what}` : `Waiting for your answer: ${what}`;
    }
    // The card for what Overseer's own run asks (the same choices an agent's card offers, answered
    // through the same path: run.request.answer, or run.permission on a boolean transport).
    const EFFECT_LABEL = { allow_once: 'Allow', allow_session: 'Allow for this session', policy_amendment: 'Allow for this session', deny: 'Deny', cancel: 'Cancel' };
    function renderOwnRequest() {
      const w = session && session.waiting_on;
      let card = list.querySelector('.home-own-request');
      const sig = w ? JSON.stringify([w.request_key || w.request_id, w.revision]) : '';
      if (!w) { if (card) card.remove(); return; }
      if (!card || card.dataset.sig !== sig) {
        const n = el('div', 'perm-card pending home-own-request'); n.setAttribute('role', 'group'); n.setAttribute('aria-label', 'Overseer asks your permission');
        n.dataset.sig = sig;
        const head = el('div', 'perm-head'); head.append(ui.icon('shield', 'sm'), el('span', null, w.kind === 'permission' ? `Overseer asks to use ${[w.tool, w.target].filter(Boolean).join(' ')}` : `Overseer asks: ${[w.tool, w.target].filter(Boolean).join(' ')}`));
        n.append(head);
        const row = el('div', 'perm-actions');
        const lock = () => { for (const b of row.querySelectorAll('button')) b.disabled = true; };
        if (w.typed) {
          for (const c of w.choices || []) {
            const label = EFFECT_LABEL[c.effect]; if (!label) continue;
            const b = el('button', c.effect === 'allow_once' ? 'btn primary sm' : 'btn sm', label); b.type = 'button'; b.dataset.permission = c.effect;
            b.title = c.label || label;
            b.addEventListener('click', () => { lock(); post({ type: 'overseerPermission', runId: w.run_id, requestKey: w.request_key, revision: w.revision, choiceKey: c.key }); });
            row.append(b);
          }
        } else if (window.OverseerConversation && window.OverseerConversation.permissionButtons) {
          row.append(...window.OverseerConversation.permissionButtons(w.always, msg => { lock(); post({ type: 'overseerPermission', runId: w.run_id, requestId: w.request_id, allow: !!msg.allow, always: !!msg.always }); }));
        }
        if (row.childElementCount) n.append(row);
        if (card) card.replaceWith(n); else list.append(n);
        card = n;
      }
      const typing = list.querySelector('.home-typing');
      if (typing) list.insertBefore(card, typing); else if (list.lastElementChild !== card) list.append(card);
    }
    function showStage(e, s) {
      const st = e && e.querySelector('.req-stage');
      if (!st) return;
      const retry = e.querySelector('.req-retry');
      if (retry) { const id = e.dataset.id; retry.hidden = !(s && s.retry) || retried.has(id); retry.disabled = retried.has(id); }
      const halt = e.querySelector('.req-stop');
      if (halt) { halt.hidden = !(s && s.quiet); if (halt.hidden) halt.disabled = false; }
      if (!s || !s.text) { st.hidden = true; st.replaceChildren(); delete st.dataset.sig; delete st.dataset.stage; return; }
      const text = s.stage === 'working' ? `${s.text} · ${elapsed(Date.now() - (s.since || Date.now()))}${s.detail ? ' · ' + s.detail : ''}` : s.text;
      const sig = s.stage + '|' + text;
      if (st.dataset.sig === sig) return;
      st.dataset.sig = sig; st.dataset.stage = s.stage; st.hidden = false;
      st.replaceChildren(ui.icon(STAGE_ICON[s.stage] || 'info', 'xs'), el('span', 'req-stage-text', text));
      st.disabled = !s.run;
      st.title = s.run ? (s.stage === 'done' ? 'Open its work' : 'Open the agent') : text;
      st.setAttribute('aria-label', text);
    }
    let stageTimer;
    function renderStages() {
      if (!session) return;
      const messages = session.messages || [];
      const owners = messages.filter(m => m.source === 'owner');
      const pending = new Set(session.pending_ids || []);
      // Spoken requests with no message in the conversation, placed by time.
      const inConversation = new Set(owners.map(m => (spokenOf(m) || [])[1]).filter(Boolean));
      const voiceOnly = liveVoice().filter(r => !inConversation.has(r.id)).map(r => ({ id: 'v:' + r.id, source: 'owner', surface: 'voice', ts: r.ts, voice: r }));
      // A spoken request this conversation no longer draws (Start fresh, or its message came) goes.
      const drawn = new Set(voiceOnly.map(o => o.id));
      for (const [id, e] of shown) if (id.startsWith('v:') && !drawn.has(id)) { e.remove(); shown.delete(id); stages.delete(id); }
      const all = [...owners, ...voiceOnly].sort((a, b) => a.ts - b.ts);
      const groups = new Map(all.map(o => [o.id, { replies: [], proposals: [], cards: [] }]));
      // A reply or proposal belongs to a turn that has received the owner's words.
      const activeOwners = all.filter(o => !pending.has(o.id));
      const ownerAt = ts => { let o; for (const x of activeOwners) { if (x.ts <= ts && !x.voice) o = x; } return o; };
      for (const m of messages) if (m.source !== 'owner') { const o = ownerAt(m.ts); if (o) groups.get(o.id).replies.push(m); }
      for (const p of session.proposals || []) { const o = ownerAt(p.ts); if (o) groups.get(o.id).proposals.push(p); }
      for (const c of session.cards || []) { const o = ownerAt(c.ts); if (o) groups.get(o.id).cards.push(c); }
      for (const [id, g] of groups) { if (g.proposals.length) proposed.add(id); if (g.cards.length) proposed.delete(id); }
      let any = false, last = null;
      all.forEach(o => {
        const s = pending.has(o.id) ? { stage: 'queued', text: 'Queued for Overseer' }
          : stageOf(o, groups.get(o.id), o === activeOwners.at(-1));
        stages.set(o.id, s);
        if (o.voice && !shown.has(o.id)) { const e = voiceRow(o.voice); shown.set(o.id, e); place(e); }
        showStage(shown.get(o.id), s && s.reported ? null : s);
        if (s && (s.stage === 'working' || s.stage === 'thinking' || s.stage === 'starting' || s.stage === 'sending')) any = true;
        if (s && s.stage !== 'queued') last = s;
      });
      // The view says what the latest request is doing (AC-228) while it is under way; once it is
      // answered or closed nothing stays pinned (B8). A failure stays a few minutes so it is seen.
      const LIVE = ['thinking', 'sending', 'waiting', 'starting', 'working', 'stuck'];
      const lastAt = (all[all.length - 1] || {}).ts || 0;
      if (last && (LIVE.includes(last.stage) || (last.stage === 'failed' && !last.reported && Date.now() - lastAt < 10 * 60000))) {
        const text = last.stage === 'working' ? `${last.text} · ${elapsed(Date.now() - (last.since || Date.now()))}${last.detail ? ' · ' + last.detail : ''}` : last.text || last.pinned;
        progress.hidden = !text; progress.dataset.stage = last.stage;
        progress.replaceChildren(ui.icon(STAGE_ICON[last.stage] || 'info', 'sm'), el('span', null, text));
      } else progress.hidden = true;
      // A typing bubble at the bottom of the conversation while Overseer is working.
      let typing = list.querySelector('.home-typing');
      const working = !!(last && ['thinking', 'sending', 'starting', 'working'].includes(last.stage));
      if (working) {
        if (!typing) { typing = el('div', 'home-typing'); typing.setAttribute('aria-label', 'Overseer is working'); typing.append(el('span'), el('span'), el('span')); }
        if (list.lastElementChild !== typing) list.append(typing);
      } else if (typing) typing.remove();
      renderOwnRequest();
      clearTimeout(stageTimer);
      if (any) stageTimer = setTimeout(renderStages, 1000);
      refreshVisibility();
    }

    // The spoken requests this conversation draws: those sent since it began (Start fresh leaves the
    // old ones with the archived conversation). An old request the daemon still lists is not drawn.
    function liveVoice() {
      const since = (session && session.started_ms) || 0;
      return [...voiceReqs.values()].filter(r => r.ts >= since);
    }

    // The layout follows what the list shows, never a separate reading of the daemon's data (an old voice request left the chat blank). With at least one row on screen the view
    // is the conversation, the composer at its foot (AC-227); with none, the chat shows Overseer's
    // face, "What's next?" and the composer. A conversation with nothing listed cannot happen.
    const rowShown = e => !e.hidden && !e.classList.contains('folded') && (typeof getComputedStyle !== 'function' || getComputedStyle(e).display !== 'none');
    function refreshVisibility() {
      if (!wrap.isConnected) return;
      const any = [...list.children].some(rowShown);
      if (list.hidden !== !any) list.hidden = !any;
      const flag = any ? '1' : '';
      if (wrap.dataset.empty !== (any ? '' : '1')) wrap.dataset.empty = any ? '' : '1';
      if (document.body.dataset.conversation !== flag) document.body.dataset.conversation = flag;
    }
    // Every change to the list (a message, a card folding, a reply streaming in, a row removed)
    // redraws the layout from the rows themselves.
    new MutationObserver(refreshVisibility).observe(list, { childList: true, attributes: true, subtree: true, attributeFilter: ['hidden', 'class'] });

    function renderAccount() {
      const state = getState(), a = state.overseerAccount;
      const model = (state.overseerModel && state.overseerModel.label) || 'Default model';
      // Clearing a removed shared choice must leave a way to choose another exact account.
      // Never infer a replacement account or start a run just to recover this control.
      const choices = (state.overseerAccounts || []).some(choice => ['codex', 'claude', 'opencode', 'opencode-serve'].some(harness => choice.harness === harness || choice.harnesses?.includes(harness)));
      account.hidden = !a && !choices;
      route.hidden = account.hidden;
      modelButton.hidden = !a;
      modelButton.replaceChildren(el('span', 'ellipsis', model), ui.icon('chevron-down', 'xs'));
      modelButton.title = `Model for Overseer's next turn: ${model}. Click to change model.`;
      modelButton.setAttribute('aria-label', modelButton.title);
      if (openModels && modelButton.getAttribute('aria-expanded') === 'true') {
        const catalog = modelCatalog(state, a?.id);
        if (openModels.account !== a?.id) ui.closeMenu();
        else if (openModels.loaded !== !!catalog || openModels.checked !== catalog?.checked) {
          // The menu may already be open when the account finishes reporting its models.
          ui.closeMenu();
          showModels();
        }
      }
      // Its group is a prefix on the account once there is more than Personal (AC-318).
      const groups = state.accountGroups || [], G = window.AccountGroupsText;
      const group = a && G && G.shown(groups) ? (groups.find(g => (g.accounts || []).includes(a.id)) || groups.find(g => g.id === 'personal'))?.name : '';
      account.replaceChildren(el('span', 'ellipsis', a ? `${group ? group + ' · ' : ''}${a.short}` : 'Choose account'), ui.icon('chevron-down', 'xs'));
      account.dataset.model = a ? model : '';
      account.title = a ? `Overseer runs on ${a.label}, ${state.overseerModel && state.overseerModel.id ? `model ${model}` : 'the default model'}. Click to change account.` : 'Choose the account Overseer will use.';
      account.setAttribute('aria-label', account.title);
      renderEffort();
    }
    function renderEffort() {
      const e = getState().overseerEffort, levels = effortLevels();
      effort.hidden = account.hidden || !getState().overseerAccount || !levels.length;
      const chosen = e && levels.includes(e.chosen) ? e.chosen : '';
      effort.dataset.effort = chosen;
      effort.replaceChildren(ui.icon('dashboard', 'xs'), el('span', 'ellipsis', chosen ? `${chosen} effort` : 'Effort'), ui.icon('chevron-down', 'xs'));
      effort.title = `Reasoning effort for Overseer's turns: ${chosen || 'the model\'s default'}. Click to change.`;
      effort.setAttribute('aria-label', effort.title);
    }

    // ---------- Needs you (AC-227): the badge, its short list, a click focuses the agent.
    function needsList() { return (getState().attention || []).filter(a => a.run_id); }
    function renderNeeds() {
      const items = needsList();
      needs.hidden = !items.length;
      needsCount.textContent = String(items.length);
      const label = `Needs you: ${items.length}`;
      needs.setAttribute('aria-label', label); needs.title = `${label}. Click for the list.`;
    }
    function openNeeds() {
      const runs = getState().runs || [];
      const items = needsList().map(a => {
        const run = runs.find(r => r.id === a.run_id);
        const title = a.overseer ? 'Overseer' : (run && run.title) || 'An agent';
        return { label: title, hint: a.label, icon: a.overseer ? 'comment-discussion' : a.label === 'Approve' ? 'shield' : a.label === 'Failed' ? 'error' : a.label === 'Review' ? 'diff' : 'bell', title: a.detail || a.label,
          id: 'needs-' + a.run_id, run: () => { if (a.overseer) { const p = list.querySelector('.proposal:not(.answered)'); if (p) p.scrollIntoView({ block: 'center' }); } else post({ type: 'openAgent', runId: a.run_id, from: 'needs' }); } };
      });
      if (!items.length) return;
      ui.menu(needs, [{ head: 'Needs you' }, ...items], { align: 'end', label: 'Needs you' });
    }

    function renderGoal() {
      const g = session && session.goal, words = window.OverseerGoalText;
      if (!g) { goal.hidden = true; goal.replaceChildren(); return; }
      const copy = el('div', 'goal-copy');
      copy.append(el('div', 'goal-title', `Overseer goal · ${words.state(g)}`), el('div', 'goal-condition', g.condition || ''));
      const detail = [g.set_by && `Set by ${g.set_by}`, words.when(g.set_ms), words.reason(g)].filter(Boolean).join(' · ');
      if (detail) copy.append(el('div', 'goal-reason', detail));
      goal.replaceChildren(ui.icon(words.icon(g), 'sm'), copy);
      goal.dataset.state = g.state || '';
      goal.title = words.summary(g);
      goal.hidden = false;
    }

    // One line per finished agent (B8): its "is done" card stays; its start card folds away, and
    // "Ask Overseer instead" goes once the agent is no longer just starting.
    function fold() {
      const runs = getState().runs || [];
      const finished = new Set([...list.querySelectorAll('.home-card[data-kind="done"][data-run]')].map(e => e.dataset.run));
      for (const c of list.querySelectorAll('.home-card[data-kind="started"][data-run]')) {
        const run = runs.find(r => r.id === c.dataset.run);
        c.classList.toggle('folded', finished.has(c.dataset.run));
        const undo = c.querySelector('[data-action="ask-overseer-instead"]');
        if (undo) undo.hidden = finished.has(c.dataset.run) || !run || !['queued', 'starting', 'running'].includes(run.status);
      }
    }

    // ---------- Notices bubbled up from agents (notice-center.js): the agent's
    // own card, saying which agent it is from, in time order among the conversation. Its answers come
    // with it (Allow once / Deny, a question's options) and answer the agent through the same path as
    // its own card; Open goes to the agent.
    let bubbled = [];
    // The daemon's trouble card for an agent whose limit notice bubbled here: that bubble carries its
    // words and fix buttons, so the limit is said once.
    function troubleOf(n) {
      if (n.resolved || !['limit', 'out_of_usage'].includes(n.kind)) return undefined;
      const m = ((session && session.messages) || []).filter(x => x.card && x.card.kind === 'trouble' && (x.card.agent || x.card.run_id) === n.run_id).pop();
      return m && window.AccountGroupsText && window.AccountGroupsText.noneUsable(m.card.none_usable);
    }
    function noticeRow(item) {
      const NC = window.OverseerNoticeCard, n = item.notice;
      const open = { id: 'open', label: `Open ${item.from}` };
      const answers = (n.actions || []).filter(a => !a.todo && a.message);
      const none = troubleOf(n);
      const said = none ? { ...n, title: `${item.from} reached its usage limit`, body: none.words } : n;
      const card = NC.render({ ...said, actions: answers }, { from: item.from, onAction: (notice, a) => post({ type: 'noticeAction', noticeId: notice.id, action: a.id }) });
      // Open the agent, beside its answers or alone once it is settled.
      let row = card.querySelector('.notice-actions');
      if (!row) { row = el('div', 'notice-actions'); card.append(row); }
      if (none) row.append(...fixButtons(none).children);
      const b = el('button', 'btn sm' + (answers.length || n.resolved || (none && none.fixes.length) ? '' : ' primary'), open.label); b.type = 'button'; b.dataset.noticeAction = 'open';
      b.addEventListener('click', () => post({ type: 'openAgent', runId: n.run_id, from: 'notice' }));
      row.append(b);
      const status = el('div', 'notice-status muted small'); status.setAttribute('role', 'status'); card.append(status);
      const r = el('div', 'home-notice'); r.dataset.ts = String(n.created_at || 0); r.dataset.noticeId = n.id; r.dataset.sig = JSON.stringify([n.resolved, n.title, n.body, item.from, answers.map(a => a.id), none || null]);
      if (none) { r.dataset.carries = n.run_id; r.classList.add('none-usable'); }
      r.append(card);
      return r;
    }
    function drawNotices() {
      if (!window.OverseerNoticeCard) return;
      const keep = new Set();
      for (const item of bubbled) {
        if (!item || !item.notice) continue;
        const id = 'n:' + item.notice.id; keep.add(id);
        const e = shown.get(id), n = noticeRow(item);
        if (e && e.dataset.sig === n.dataset.sig) continue;
        if (e) e.replaceWith(n); else place(n);
        shown.set(id, n);
      }
      for (const [id, e] of shown) if (id.startsWith('n:') && !keep.has(id)) { e.remove(); shown.delete(id); }
      const carried = new Set([...list.querySelectorAll('.home-notice[data-carries]')].map(e => e.dataset.carries));
      for (const c of list.querySelectorAll('.home-card[data-kind="trouble"][data-run]')) c.classList.toggle('carried', carried.has(c.dataset.run));
    }

    return {
      /** A bubbled notice's answer did not go through: its card says why and offers its answers again. */
      noticeStatus(id, text) {
        const e = shown.get('n:' + id); if (!e) return;
        e.querySelector('.notice-status').textContent = plain(text || '');
        for (const b of e.querySelectorAll('button')) b.disabled = false;
      },
      /** Notices bubbled into Overseer's chat: [{ notice, from }] (notice-center.js bubbled). */
      notices(items) {
        bubbled = Array.isArray(items) ? items : [];
        const end = bubbled.length && Math.abs(list.scrollHeight - list.scrollTop - list.clientHeight) < 40;
        drawNotices();
        if (end) list.scrollTop = list.scrollHeight;
      },
      /** The daemon's session: redrawn from its messages and open proposals (cheap: ids are stable). */
      session(s) {
        // Another conversation (Start fresh): the old one's streaming words go with it.
        if (!s || !session || s.id !== session.id) { for (const block of [...partials.keys()]) dropPartial(block); partials.clear(); }
        const previous = new Map((session?.id === s?.id && session?.messages || []).map(m => [m.id, m.text]));
        session = s;
        renderGoal();
        const messages = (s && s.messages) || [];
        // Before the owner's first word only the away line shows, not every agent's start (AC-253).
        // Once the owner has said something, it shows, with its answer, even when Overseer never ran:
        // a first message refused because Overseer's account is off said why nowhere (review, AC-323).
        const before = !!s && !s.run_id && !voiceOn && !messages.some(m => m.source === 'owner');
        const open = ((s && s.proposals) || []).filter(p => p.state === 'open' || p.state === 'settling' || (p.state === 'answering' && (p.actions || []).some(a => a.action === 'open_app')));
        levelLabel.textContent = s && s.level ? { ask_first: 'Ask first', steer: 'Steer', auto: 'Auto' }[s.level] || s.level : '';
        const keep = new Set();
        const added = []; // Overseer's replies new in this redraw
        let away = null;
        // The away line leads only while it is the news since the owner last spoke. A window that
        // draws the conversation afresh (a popped-out chat, Send back) draws older away lines too;
        // leading with one of those scrolled the latest messages out of view.
        const lastOwner = messages.reduce((at, m, i) => m.source === 'owner' ? i : at, -1);
        for (const [i, m] of messages.entries()) {
          keep.add(m.id);
          let e = shown.get(m.id);
          if (!e) { e = row(m); shown.set(m.id, e); place(e); if (m.card && m.card.kind === 'while_away' && i > lastOwner) away = e; if (m.source === 'overseer' && !m.card) added.push(m); }
          else if ((m.card && e.dataset.cardSig !== JSON.stringify(m.card)) || (m.source === 'owner' && previous.get(m.id) !== m.text)) {
            const updated = row(m); e.replaceWith(updated); shown.set(m.id, updated); e = updated;
          }
          if (m.source === 'owner') queueActions(m, e, s.pending_ids?.includes(m.id));
          if (m.card && m.card.kind === 'ask') e.dataset.answer = String(m.card.answer || '');
          e.hidden = before && !(m.card && (m.card.kind === 'while_away' || m.card.kind === 'finish_report' || m.card.need === 'question'));
        }
        for (const p of open) {
          const id = 'p:' + p.id; keep.add(id);
          const e = shown.get(id);
          if (!e || e.dataset.pstate !== p.state) { const n = proposal(p); n.dataset.pstate = p.state; if (e) e.replaceWith(n); else place(n); shown.set(id, n); }
        }
        // Answered: the open card becomes the card of what was done, in place.
        for (const c of (s && s.cards) || []) {
          const id = 'c:' + c.id; keep.add(id);
          const e = shown.get(id), was = shown.get('p:' + c.id);
          const sig = proposalSignature(c);
          if (e && e.dataset.sig === sig) continue;
          const n = answered(c);
          // Put the decision after the assistant's original approval request.
          if (c.answered_ms && n.querySelector('.proposal-start')) {
            n.dataset.ts = c.answered_ms;
            e?.remove();
            was?.remove();
            shown.delete('p:' + c.id);
            place(n);
          } else if (e) e.replaceWith(n); else if (was) { was.replaceWith(n); shown.delete('p:' + c.id); } else place(n);
          shown.set(id, n);
        }
        for (const [id, e] of shown) if (!keep.has(id) && !id.startsWith('v:') && !id.startsWith('n:')) { e.remove(); shown.delete(id); }
        refreshSwarmReceipts();
        drawNotices();
        partialsGiveWay(added);
        // Its turn is over: words that did not become a message are not kept (its error shows).
        if (!working()) for (const [block, b] of partials) if (b.e && b.state === 'streaming') dropPartial(block);
        for (const b of partials.values()) if (b.e) { const typing = list.querySelector('.home-typing'); if (typing) list.insertBefore(b.e, typing); else list.append(b.e); }
        fold();
        renderStages();
        renderStop();
        list.scrollTop = list.scrollHeight;
        // What happened while the owner was away leads (AC-253): in view once the layout settles.
        if (away) { const lead = away; requestAnimationFrame(() => lead.scrollIntoView({ block: 'end' })); setTimeout(() => lead.isConnected && lead.scrollIntoView({ block: 'end' }), 700); }
      },
      /** Overseer's reply while it is written: {run_id, block, state: streaming|final|cleared, text}. */
      partial,
      /** A message came back for a proposal card (an error, a state). */
      proposalStatus(id, text) {
        const e = shown.get('p:' + id);
        if (!e) return;
        e.querySelector('.proposal-status').textContent = plain(text);
        if (e.classList.contains('desktop-launch')) for (const button of e.querySelectorAll('[data-notice-action]')) button.disabled = false;
      },
      get current() { return session; },
      /** Voice Mode's summary: on, the strip's state, the words as they are heard. */
      voice(v) {
        const on = !!(v && v.on);
        if (on !== voiceOn) {
          voiceOn = on;
          document.body.dataset.voice = on ? 'on' : 'off';
          if (on && voiceStage) voiceStage.wake();
          // Before the first word the list held only the away line: redraw it whole or back again.
          if (session && !session.run_id) this.session(session); else refreshVisibility();
        }
        // Stopped by failures: the stage stays to say why, with Turn on.
        stage.hidden = !(on || (v && v.stopped));
        vToggle.setAttribute('aria-pressed', String(on));
        vToggle.classList.toggle('on', on);
        toggleLabel(on);
        vstrip.hidden = !on;
        if (!on) return;
        vstrip.dataset.state = v.state;
        vState.replaceChildren(ui.icon(v.state === 'muted' ? 'mute' : v.state === 'paused' ? 'debug-pause' : 'mic', 'xs'), el('span', null, v.label));
        vState.title = `Voice Mode: ${v.label}${v.reason ? ` (${v.reason})` : ''} · talking to ${v.target}`;
        vHeard.textContent = v.heard ? `“${v.heard}”` : '';
        vHeard.title = v.heard || '';
        vMute.setAttribute('aria-pressed', String(!!v.muted));
        const label = v.muted ? 'Unmute Voice Mode' : 'Mute Voice Mode';
        vMute.setAttribute('aria-label', label); vMute.title = label;
        vMute.replaceChildren(ui.icon(v.muted ? 'mute' : 'mic'));
      },
      /** The voice stage's own messages (the mark's levels and state, the words heard and said). */
      voiceView(m) {
        if (voiceStage) voiceStage.receive(m);
        if (m.type === 'requests') { for (const r of m.list || []) voiceReqs.set(r.id, r); renderStages(); }
        else if (m.type === 'live' && m.msg && m.msg.kind === 'request' && m.msg.request) { voiceReqs.set(m.msg.request.id, m.msg.request); renderStages(); }
        const open = [...voiceReqs.values()].sort((a, b) => b.ts - a.ts).find(r => ['settling', 'thinking', 'taken'].includes(r.state));
        if (voiceStage) voiceStage.setOpen(open);
      },
      /** The agent whose head is shown beside the conversation (AC-257), or none. */
      headAgent(agent) {
        backAgent.hidden = true; // Overseer's chat doesn't link back to an agent; agents have their own Back to Overseer.
        if (!agent || !agent.runId) return;
        backAgent.dataset.run = agent.runId;
        backLabel.textContent = agent.title || 'the agent';
        const label = `Back to ${agent.title || 'the agent'} (⌥⌘U)`;
        backAgent.title = label; backAgent.setAttribute('aria-label', label);
      },
      /** What each agent is doing right now (its last tool or words), for the working stage. */
      activity(map) { activity = map || {}; renderStages(); },
      /** The daemon's state changed (runs, Needs you). */
      state() { renderNeeds(); fold(); renderStages(); renderAccount(); refreshSwarmReceipts(); },
      swarmReview,
      plain,
    };
  }
  window.OverseerHome = { create, plain };
})();
