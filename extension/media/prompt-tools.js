// Prompt tools for both composers (AC-60): image attachments (paperclip, paste, drop), @-mentions
// of worktree files (popup fed by the daemon's file search) and per-turn options (model, reasoning
// effort, permission mode) offered only where the harness supports them.
(function () {
  const ui = window.OverseerUI, el = ui.el;
  // The models are each account's own list (the catalogue, G9), never a list kept here. Efforts
  // are the chosen model's when its list reports them (Codex's model/list does, per model);
  // otherwise the levels the pinned Claude Code documents for its aliases
  // (code.claude.com/docs/en/model-config). Codex shows none until its list is read.
  const OPTIONS = {
    claude: { model: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      modes: [['manual', 'Ask first', 'shield'], ['acceptEdits', 'Accept edits', 'edit'], ['plan', 'Plan only', 'checklist'], ['auto', 'Auto', 'rocket']] },
    codex: { model: true, efforts: [],
      modes: [['workspace-write', 'Can edit', 'edit'], ['read-only', 'Read only', 'eye']] },
    opencode: { model: true, efforts: [], modes: [] },
    'opencode-serve': { model: true, efforts: [], modes: [] },
    gemini: { model: true, efforts: [], modes: [] },
    // Models and efforts come from the account's list: agy's model and thought-level options.
    antigravity: { model: true, efforts: [],
      modes: [['acceptEdits', 'Accept edits', 'edit'], ['plan', 'Plan only', 'checklist'], ['auto', 'Auto', 'rocket']] },
  };
  // An agent's own permission mode, from its chat: set at once on
  // the running agent and every later turn, not only on the next message.
  const LIVE_MODES = [['manual', 'Ask first', 'shield'], ['acceptEdits', 'Accept edits', 'edit'], ['auto', 'Auto', 'rocket']];
  const LIVE_HARNESSES = ['claude', 'codex', 'codex-app'];
  // An agent on Codex's app server (codex-app) is a Codex agent: Codex's options.
  const family = harness => harness === 'codex-app' ? 'codex' : harness;
  const MAX_IMAGES = 4, MAX_BYTES = 5 * 1024 * 1024;

  /** The list's entry for a model id. */
  function modelEntry(catalog, id) {
    return (catalog?.models || []).find(m => m.id === id || (catalog.local && m.aliases?.includes(id)));
  }

  /**
   * The efforts a model offers, as its list reports them (`catalog`: the account's own list, G9):
   * the chosen model's (the list's default model when none is chosen), else the levels the
   * harness takes whatever the model (OPTIONS). One rule for every composer and Overseer's own.
   */
  function effortsFor(harness, catalog, modelId) {
    const models = catalog?.models || [];
    const chosen = modelEntry(catalog, modelId) || (!modelId ? models.find(m => m.isDefault) : undefined);
    return Array.isArray(chosen?.efforts) && chosen.efforts.length ? chosen.efforts : (OPTIONS[family(harness)] || { efforts: [] }).efforts;
  }
  /** The "Reasoning effort" part of a menu: Default, then each level; `choose('')` is Default. */
  function effortItems(levels, current, choose, idPrefix = '') {
    const id = v => idPrefix ? { id: idPrefix + (v || 'default') } : {};
    return [{ head: 'Reasoning effort' }, { ...id(''), label: 'Default', icon: 'dashboard', checked: !current, run: () => choose('') },
      ...levels.map(e => ({ ...id(e), label: e, icon: 'dashboard', checked: current === e, run: () => choose(e) }))];
  }

  /** Shared account catalogue for the agent and Overseer model menus. */
  function modelItems(catalog, current, choose, other) {
    const models = catalog?.models || [];
    const recommended = models.find(m => m.isDefault);
    if (catalog?.local) {
      if (!models.length) return [{ label: 'No local models available', icon: 'info', disabled: true }];
      const selected = modelEntry(catalog, current);
      return models.map(m => ({
        label: m.label, hint: m.resolved, icon: 'server', checked: selected === m,
        disabled: m.disabled, why: m.why, run: () => choose(m.id),
      }));
    }
    const items = [{ head: 'Model' }, {
      label: recommended?.label && !recommended.id ? recommended.label : 'Default model',
      hint: recommended?.resolved || '', icon: 'sparkle', checked: !current, run: () => choose(''),
    }];
    for (const m of models.filter(m => m.id)) {
      const hint = [m.resolved || (m.label && m.label !== m.id ? m.id : ''), m.isDefault ? 'recommended' : '', catalog.stale ? 'last reported' : ''].filter(Boolean).join(' · ');
      items.push({ label: m.label || m.id, hint, icon: 'sparkle', checked: current === m.id, run: () => choose(m.id) });
    }
    if (current && !modelEntry(catalog, current)) items.push({ label: current, icon: 'sparkle', checked: true, run: () => choose(current) });
    if (!models.length) items.push({ label: catalog ? 'Model list unavailable' : 'Reading the model list…', icon: 'info', disabled: true, why: 'The account has not reported its models' });
    if (other) items.push({ label: 'Other model…', icon: 'edit', run: other });
    return items;
  }

  /**
   * textarea: the prompt field; bar: element that receives the tool buttons; tray: element for
   * attachment and option chips. ctx: { post, harness(), target() -> {workspace_id}|{repo}, onChange() }
   */
  function create(textarea, bar, tray, ctx) {
    const state = { images: [], mentions: new Set(), model: undefined, effort: undefined, mode: '', live: '' };
    const liveOn = () => !!ctx.liveMode && LIVE_HARNESSES.includes(ctx.harness());
    const documents = window.OverseerDocuments?.create(state, ctx, renderTray, textarea);
    const canImage = () => ['claude', 'codex'].includes(family(ctx.harness()));
    const attach = ui.iconButton('attach', 'Attach a file', { cls: 'sm', action: 'attach', shortcut: 'or paste' });
    const tune = ui.iconButton('settings', 'Model, effort and permissions', { cls: 'sm', action: 'tune' }); tune.setAttribute('aria-haspopup', 'menu');
    const file = el('input'); file.type = 'file'; file.multiple = true; file.hidden = true;
    bar.append(attach, tune, file);
    const pop = el('div', 'mention-pop'); pop.hidden = true; pop.setAttribute('role', 'listbox'); pop.setAttribute('aria-label', 'Files');
    document.body.append(pop);
    let mention = null, results = [], active = 0, seq = 0;

    const opts = () => OPTIONS[family(ctx.harness())] || { model: false, efforts: [], modes: [] };
    function picker(action, icon, title, items) {
      const button = el('button', 'chip quiet opt-chip agent-picker');
      button.type = 'button';
      button.dataset.action = action;
      button.setAttribute('aria-haspopup', 'menu');
      const label = el('span', 'chip-label');
      button.append(ui.icon(icon, 'sm'), label, ui.icon('chevron-down', 'xs'));
      button.addEventListener('click', () => ui.menu(button, items(), { label: title, align: 'start', returnFocus: textarea }));
      tray.append(button);
      return text => {
        button.hidden = !text;
        if (!text) return;
        if (label.textContent !== text) label.textContent = text;
        button.title = title + ' · ' + text;
        button.setAttribute('aria-label', button.title);
      };
    }
    const setModelLabel = ctx.agentPickers && picker('agent-model', 'package', 'Choose model', chatModels);
    const setEffortLabel = ctx.agentPickers && picker('agent-effort', 'dashboard', 'Reasoning effort', () => effortMenu(efforts()));
    function renderTray() {
      // Leave the picker anchors and their keyboard focus in place during background refreshes.
      for (const item of [...tray.children]) if (!item.matches('.agent-picker, .document-chip')) item.remove();
      documents?.chip(tray);
      for (const [i, img] of state.images.entries()) {
        const c = el('span', 'chip attach-chip'); const thumb = el('img'); thumb.src = img.url; thumb.alt = img.name || 'image'; c.append(thumb, el('span', 'chip-label', img.name || 'image'));
        const x = ui.iconButton('close', `Remove ${img.name || 'image'}`, { cls: 'sm' }); x.addEventListener('click', () => { state.images.splice(i, 1); renderTray(); });
        c.append(x); c.title = `${img.name || 'image'} · ${Math.round(img.bytes / 1024)} KB`; tray.append(c);
      }
      const o = opts();
      const effort = separateEffort();
      const direct = ctx.agentPickers?.() && o.model;
      if (setModelLabel) setModelLabel(direct && ctx.modelPicker?.() !== false && (activeModel() ? modelLabel(activeModel()) : 'Default model'));
      if (setEffortLabel) setEffortLabel(direct && efforts().length && (effort ? effort + ' effort' : 'Effort'));
      tune.hidden = !!ctx.hideOptions?.();
      const set = [!direct && state.model && modelLabel(state.model), !direct && effort && `${effort} effort`, !tune.hidden && state.mode && (o.modes.find(m => m[0] === state.mode) || [])[1]].filter(Boolean);
      const live = liveOn() && state.live && state.live !== 'manual' ? (LIVE_MODES.find(m => m[0] === state.live) || [])[1] : '';
      if (live) {
        const c = el('button', 'chip quiet opt-chip live-mode-chip'); c.type = 'button'; c.id = (ctx.idPrefix || '') + 'live-mode';
        c.dataset.mode = state.live; c.append(ui.icon(state.live === 'auto' ? 'rocket' : 'edit', 'sm'), el('span', 'chip-label', live));
        c.title = `${live}: this agent's permission mode, now and for every later turn (click to change)`; c.addEventListener('click', menu); tray.append(c);
      }
      if (set.length) {
        const c = el('button', 'chip quiet opt-chip'); c.type = 'button'; c.append(ui.icon('settings', 'sm'), el('span', 'chip-label', set.join(' · ')));
        c.title = 'Options for this message (click to change)'; c.addEventListener('click', menu); tray.append(c);
      }
      tray.hidden = ![...tray.children].some(item => !item.hidden);
      tune.setAttribute('aria-pressed', String(!!set.length));
      tune.disabled = !(o.model && !ctx.noModel) && !efforts().length && !o.modes.length && !liveOn();
      attach.hidden = !canImage() && !documents;
      const label = canImage() ? 'Attach images or a document' : 'Attach a document';
      attach.setAttribute('aria-label', label);
      attach.title = label + ' · TXT, Markdown, CSV, TSV, JSON, PDF or DOCX';
      file.accept = [documents && window.OverseerDocuments.accept, canImage() && 'image/png,image/jpeg,image/gif,image/webp'].filter(Boolean).join(',');
      ctx.onChange && ctx.onChange();
    }
    // The model list is the account's own catalogue (G9), the one the New Agent composer shows:
    // the harness's names and versions ("Default (recommended)", "Opus"), then "Other model…".
    const catalog = () => (ctx.catalog && ctx.catalog()) || undefined;
    /** The chosen model's efforts as its list reports them (the default model's when none is chosen). */
    // The New Agent composer picks its model in the agent menu (ctx.model); a chat picks it here.
    const activeModel = () => ctx.model?.() ?? state.model ?? ctx.runModel?.() ?? '';
    const efforts = () => effortsFor(ctx.harness(), catalog(), activeModel());
    const activeEffort = () => ctx.effort?.() ?? state.effort ?? ctx.runEffort?.() ?? '';
    const separateEffort = () => efforts().includes(activeEffort()) ? activeEffort() : '';
    const modelLabel = id => modelEntry(catalog(), id)?.label || id;

    function chooseModel(id) {
      state.model = id;
      if (activeEffort() && !separateEffort()) state.effort = '';
      renderTray();
    }
    function setEffort(value) {
      if (ctx.setEffort?.(value) !== true) state.effort = value;
      renderTray();
    }
    const effortMenu = levels => effortItems(levels, separateEffort(), setEffort);
    // Codex keeps model and effort across turns, so its reported defaults need explicit values.
    function selectedOptions() {
      const levels = separateEffort();
      if (!ctx.runModel) return { model: state.model || undefined, effort: levels || undefined };
      const codex = family(ctx.harness()) === 'codex';
      const models = catalog()?.models || [];
      const selected = activeModel() ? modelEntry(catalog(), activeModel()) : models.find(m => m.isDefault);
      const model = codex && state.model === '' ? selected?.id || '' : state.model;
      const effort = state.effort === '' ? (codex && selected?.defaultEffort || '') : (levels && state.effort || undefined);
      return { model, effort };
    }
    function needsNextTurn() {
      const { model, effort } = selectedOptions();
      return (model !== undefined && model !== (ctx.runModel?.() || '')) ||
        (effort !== undefined && effort !== (ctx.runEffort?.() || '')) || !!state.mode || !!state.images.length;
    }
    function chatModels() {
      const custom = ctx.pickModel?.();
      if (custom) return custom;
      const current = activeModel();
      return modelItems(catalog(), current, chooseModel, () => ctx.post({ type: 'chatModel', harness: ctx.harness(), current }));
    }
    function menu() {
      const o = opts(); const items = [];
      if (o.model && !ctx.noModel) items.push(...chatModels());
      const levels = efforts();
      if (levels.length) { if (items.length) items.push('sep'); items.push(...effortMenu(levels)); }
      if (liveOn()) {
        // The agent's mode, at once: Ask first, Accept edits, Auto. Claude's Plan only and Codex's
        // sandbox stay per message.
        if (items.length) items.push('sep');
        const current = state.live || 'manual';
        items.push({ head: 'Permissions' }, ...LIVE_MODES.map(([v, label, icon]) => ({ id: (ctx.idPrefix || '') + 'live-mode-' + v, label, icon, checked: current === v && state.mode !== 'plan',
          hint: v === 'auto' ? 'Works without asking, from now on' : v === 'acceptEdits' ? 'Edits without asking' : 'Every action waits for you',
          run: () => { state.live = v; if (LIVE_MODES.some(l => l[0] === state.mode) || state.mode === 'plan') state.mode = ''; ctx.post({ type: 'runMode', mode: v }); renderTray(); } })));
        const extra = o.modes.filter(([v]) => !LIVE_MODES.some(l => l[0] === v));
        if (extra.length) items.push({ head: ctx.harness() === 'claude' ? 'This message only' : 'Sandbox, this message' }, ...extra.map(([v, label, icon]) => ({ label, icon, checked: state.mode === v, run: () => { state.mode = state.mode === v ? '' : v; renderTray(); } })));
      } else if (o.modes.length) { if (items.length) items.push('sep'); items.push({ head: 'Permissions' }, { label: 'Default', icon: 'shield', checked: !state.mode, run: () => { state.mode = ''; renderTray(); } },
        ...o.modes.map(([v, label, icon]) => ({ label, icon, checked: state.mode === v, run: () => { state.mode = v; renderTray(); } }))); }
      // After a choice the user goes on typing (and Enter sends), so focus returns to the prompt.
      ui.menu(tune, items, { label: 'Options', align: 'start', returnFocus: textarea });
    }
    tune.addEventListener('click', menu);
    attach.addEventListener('click', () => file.click());
    file.addEventListener('change', () => { addFiles([...file.files]); file.value = ''; });
    function addFiles(files) {
      const images = state.images;
      for (const f of files) {
        if (!f.type.startsWith('image/') && documents) { documents.add(f); continue; }
        if (!canImage()) { ctx.notice?.('This agent accepts text documents only.'); continue; }
        if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) { ctx.notice && ctx.notice('Attach PNG, JPEG, GIF or WebP images.'); continue; }
        if (f.size > MAX_BYTES) { ctx.notice && ctx.notice(`${f.name || 'Image'} is larger than 5 MB.`); continue; }
        if (state.images.length >= MAX_IMAGES) { ctx.notice && ctx.notice('Attach at most 4 images per message.'); break; }
        const reader = new FileReader();
        reader.onload = () => {
          if (images.length >= MAX_IMAGES) return;
          images.push({ name: f.name || 'pasted image', mime: f.type, url: reader.result, bytes: f.size });
          if (images === state.images) renderTray();
        };
        reader.readAsDataURL(f);
      }
    }
    textarea.addEventListener('paste', e => { const imgs = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/')); if (imgs.length) { e.preventDefault(); addFiles(imgs); } });
    textarea.addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) e.preventDefault(); });
    textarea.addEventListener('drop', e => {
      const files = [...(e.dataTransfer?.files || [])];
      if (files.length) { e.preventDefault(); addFiles(files); }
    });

    // @-mentions: "@" followed by characters opens a file list for this worktree or repository.
    function currentMention() {
      const pos = textarea.selectionStart, before = textarea.value.slice(0, pos);
      const m = /(^|\s)@([\w./-]*)$/.exec(before);
      return m ? { start: pos - m[2].length - 1, end: pos, query: m[2] } : null;
    }
    function place() {
      const r = textarea.getBoundingClientRect();
      pop.style.left = Math.max(8, r.left) + 'px'; pop.style.width = Math.min(420, r.width) + 'px';
      const h = pop.getBoundingClientRect().height || 200;
      pop.style.top = (r.top - h - 6 > 8 ? r.top - h - 6 : r.bottom + 6) + 'px';
    }
    function renderPop() {
      pop.replaceChildren();
      if (!results.length) { pop.hidden = true; return; }
      results.forEach((f, i) => {
        const row = el('div', 'mention-item'); row.setAttribute('role', 'option'); row.setAttribute('aria-selected', String(i === active));
        row.append(ui.icon('file', 'sm'), el('span', 'mention-name', ui.basename(f)), el('span', 'mention-dir', f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''));
        row.title = f; row.addEventListener('mousedown', e => { e.preventDefault(); choose(f); });
        pop.append(row);
      });
      pop.hidden = false; place();
    }
    function dismissFiles() {
      mention = null; results = []; ++seq;
      if (!pop.hidden) renderPop();
    }
    function sameMention() {
      const at = currentMention();
      return !!mention && at?.start === mention.start && at?.query === mention.query;
    }
    function choose(f) {
      if (!sameMention()) { dismissFiles(); return; }
      const v = textarea.value;
      textarea.value = v.slice(0, mention.start) + '@' + f + ' ' + v.slice(mention.end);
      const caret = mention.start + f.length + 2; textarea.setSelectionRange(caret, caret);
      state.mentions.add(f);
      textarea.dispatchEvent(new Event('input'));
    }
    textarea.addEventListener('input', () => {
      dismissFiles();
      const query = currentMention();
      if (!query) return;
      const target = ctx.target(); if (!target) return;
      mention = query;
      ctx.post({ type: 'mentionFiles', query: mention.query, ...target, seq });
    });
    textarea.addEventListener('keydown', e => {
      if (pop.hidden || e.isComposing) return;
      if (!sameMention()) { dismissFiles(); return; }
      if (e.key === 'ArrowDown') { active = (active + 1) % results.length; renderPop(); e.preventDefault(); e.stopImmediatePropagation(); }
      else if (e.key === 'ArrowUp') { active = (active - 1 + results.length) % results.length; renderPop(); e.preventDefault(); e.stopImmediatePropagation(); }
      else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { choose(results[active]); e.preventDefault(); e.stopImmediatePropagation(); }
      else if (e.key === 'Escape') { dismissFiles(); e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    textarea.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== textarea) dismissFiles(); }, 150));

    renderTray();
    return {
      files(m) { if (m.seq !== seq || !sameMention()) return; results = m.files.slice(0, 12); active = 0; renderPop(); },
      /** Prompt text plus the options for daemon requests; clears attachments. */
      checkDocument() { return documents?.check() ?? true; },
      take(resolvedText) {
        dismissFiles();
        const text = textarea.value;
        const mentioned = [...state.mentions].filter(f => text.includes('@' + f));
        const prompt = resolvedText ?? (mentioned.length ? `${text.trim()}\n\nFiles mentioned (paths relative to the repository root): ${mentioned.map(f => '`' + f + '`').join(', ')}` : text);
        const combined = documents ? documents.append(prompt) : prompt;
        const options = { ...selectedOptions(), permission_mode: state.mode || undefined,
          images: state.images.length ? state.images.map(i => ({ mime: i.mime, data: String(i.url).split(',')[1], name: i.name })) : undefined };
        state.images = []; state.mentions = new Set(); renderTray();
        return { prompt: combined, options };
      },
      reset() {
        documents?.reset();
        dismissFiles();
        state.images = []; state.mentions = new Set(); state.model = undefined; state.effort = undefined; state.mode = ''; state.live = ''; renderTray();
      },
      /** The agent's own permission mode, as the daemon has it. */
      setLive(mode) { state.live = String(mode || ''); renderTray(); },
      /**
       * Shift+Tab (as Claude Code): the next permission mode, Ask first → Accept edits → Plan only
       * (Claude Code, this message) → Auto → Ask first. Changed at once on the agent as the menu
       * changes it. True when it took the key (only in an agent's reply box).
       */
      cycleMode() {
        if (!liveOn()) return false;
        const order = ['manual', 'acceptEdits', ...(opts().modes.some(([v]) => v === 'plan') ? ['plan'] : []), 'auto'];
        const now = state.mode === 'plan' ? 'plan' : state.live || 'manual';
        const next = order[(order.indexOf(now) + 1) % order.length];
        if (next === 'plan') state.mode = 'plan';
        else { if (state.mode === 'plan') state.mode = ''; state.live = next; ctx.post({ type: 'runMode', mode: next }); }
        renderTray();
        return true;
      },
      /** A model typed under "Other model…" (G9); empty is the default. */
      setModel(model) { chooseModel(String(model || '')); },
      setEffort, needsNextTurn,
      refresh: renderTray,
      state,
    };
  }
  window.OverseerPromptTools = { create, OPTIONS, modelEntry, modelItems, effortsFor, effortItems };
})();
