// AC274: bounded native offers and private local drafts. No stored webview state or replay.
(function () {
  const ui = window.OverseerUI, el = ui.el, OMIT = Symbol('omitted');
  const waiting = { pending: 'Needs your answer', claimed: 'Answer being checked', uncertain: 'Delivery uncertain; refresh before another answer', unsupported: 'This request cannot be answered in Overseer yet' };
  const model = () => window.OverseerNoticeModel;

  /** A request that waits for nobody any more, in one line; '' while it is open. */
  function settledWords(p) {
    if (waiting[p.lifecycle]) return '';
    return model() ? model().settledWords(p) : 'This request is closed';
  }

  /** Why an open request offers less than usual, in plain words; '' with nothing to add. */
  function reasonWords(p, harness) {
    const code = p.reason_code || '';
    if (code === 'unsupported_native_kind') return `Update Overseer, or answer this step in ${harness} itself. Overseer did not send an answer.`;
    if (code === 'definitely_unsent') return 'Your answer was not sent. Choose again.';
    if (code.startsWith('external_') && !p.external_step) return 'This needs an external approval that Overseer cannot give. You can only turn it down here.';
    if (code.startsWith('projection_')) return 'Overseer cannot show all of this request, so it only offers to turn it down.';
    return '';
  }

  /** The tool and server a request names beyond its heading (the heading says them where it can). */
  function namedBeyond(p, heading) {
    const capability = p.family === 'unsupported' ? {} : p.capability || {};
    const plain = window.OverseerPlain;
    const tool = capability.name && capability.name !== p.family ? (plain ? plain.tool(capability.name) : capability.name) : '';
    return [tool, capability.server].filter(word => word && !heading.includes(word));
  }
  class NativeRequests {
    constructor(host, post, runId) { this.host = host; this.post = post; this.runId = runId; this.items = new Map(); this.current = new Map(); this.fieldSerial = 0; this.trusted = true; }
    clearDraft(card) {
      for (const input of card.el.querySelectorAll('input, textarea, select')) { input.value = ''; input.checked = false; }
      card.read = undefined;
    }
    snapshot(requests, trusted = true) {
      this.trusted = trusted;
      this.current = new Map((requests || []).filter(p => p.run_id === this.runId).map(p => [p.key, p.revision]));
      for (const request of requests || []) this.update(request, true);
      for (const [key, card] of this.items) if (!this.current.has(key) && card.request.lifecycle === 'pending') this.update({ ...card.request, lifecycle: 'missing' });
      this.prune();
    }
    update(request, authoritative = false) {
      if (!request || request.run_id !== this.runId || typeof request.key !== 'string') return;
      if (!authoritative && request.lifecycle === 'pending' && this.current?.get(request.key) !== request.revision) request = { ...request, lifecycle: 'missing' };
      let card = this.items.get(request.key);
      if (card && (request.revision < card.request.revision || request.revision === card.request.revision && card.request.lifecycle !== 'pending' && request.lifecycle === 'pending' && !(authoritative && card.request.lifecycle === 'missing'))) return;
      const signature = JSON.stringify([request, this.trusted]);
      if (card?.signature === signature) return; // Cached state never unlocks an answer or resets a draft.
      if (!card) {
        card = { el: el('section', 'native-request'), request, signature, locked: false };
        card.el.dataset.nativeRequest = request.key; card.el.setAttribute('aria-label', 'Request from the agent');
        this.items.set(request.key, card); this.host.append(card.el);
      } else this.clearDraft(card);
      const advanced = request.revision !== card.request.revision;
      card.request = request; card.signature = signature;
      if (request.lifecycle !== 'pending') card.delivery = undefined;
      if (advanced) { card.locked = false; card.delivery = undefined; card.refreshing = false; }
      this.render(card); this.prune();
    }
    prune() {
      const history = [...this.items].filter(([key]) => !this.current?.has(key));
      for (const [key, card] of history.slice(0, Math.max(0, history.length - 64))) {
        this.clearDraft(card); card.el.remove(); this.items.delete(key);
      }
    }
    status(message) {
      if (message.run_id !== this.runId) return;
      const card = this.items.get(message.request_key);
      if (!card || message.revision !== card.request.revision) return;
      if (message.type === 'nativeAnswerStatus') {
        if (!card.locked) return;
        this.clearDraft(card); card.delivery = message.delivery; this.render(card);
      } else if (message.type === 'nativeRefreshFailed') {
        if (!card.refreshing) return; card.refreshing = false; this.render(card);
      } else if (message.type === 'nativeRequestRefresh') {
        if (!card.refreshing) return; card.refreshing = false;
        const request = message.request;
        if (request && (request.key !== message.request_key || request.run_id !== this.runId || request.revision < card.request.revision)) return;
        if (request?.lifecycle === 'pending' && request.revision === card.request.revision && !['pending', 'missing'].includes(card.request.lifecycle)) return;
        this.clearDraft(card);
        if (request) {
          this.current.set(request.key, request.revision);
          card.locked = request.lifecycle !== 'pending'; card.delivery = undefined;
          // Explicit daemon response is authoritative even for a still-pending same revision.
          card.signature = undefined; this.update(request, true);
        } else { this.current.delete(message.request_key); card.delivery = undefined; this.update({ ...card.request, lifecycle: 'missing' }, true); }
      }
    }
    scope(container, scope) {
      if (!scope) return;
      const list = el('ul', 'native-scope');
      for (const e of scope.entries || []) list.append(el('li', null, `${e.access}: ${e.target} (${e.kind})`));
      for (const p of scope.legacy_read || []) list.append(el('li', null, `read: ${p}`));
      for (const p of scope.legacy_write || []) list.append(el('li', null, `write: ${p}`));
      if (scope.network_enabled !== undefined) list.append(el('li', null, `Network: ${scope.network_enabled ? 'enabled' : 'disabled'}`));
      if (scope.glob_scan_max_depth !== undefined) list.append(el('li', null, `Glob scan depth: ${scope.glob_scan_max_depth}`));
      container.append(list);
    }
    /** What a choice also does (how long it lasts, the rule or setting it adds), in words for the
     *  button's tooltip and its accessible description; never visible text under the buttons. */
    scopeWords(scope) {
      if (!scope) return '';
      const lines = [];
      if (scope.lifetime) lines.push(scope.lifetime === 'once' ? 'Only this request' : scope.lifetime === 'turn' ? 'For this turn' : `Lifetime: ${scope.lifetime}`);
      if (scope.argv) lines.push(`Command: ${scope.argv.join(' ')}`);
      if (scope.host) lines.push(`Host: ${scope.host}`);
      if (scope.action) lines.push(`Action: ${scope.action}`);
      const perms = scope.permissions || {};
      for (const e of perms.entries || []) lines.push(`${e.access}: ${e.target} (${e.kind})`);
      for (const x of perms.legacy_read || []) lines.push(`read: ${x}`);
      for (const x of perms.legacy_write || []) lines.push(`write: ${x}`);
      if (perms.network_enabled !== undefined) lines.push(`Network: ${perms.network_enabled ? 'enabled' : 'disabled'}`);
      for (const u of Array.isArray(scope.updates) ? scope.updates : []) {
        const rules = (u.rules || []).map(r => r.pattern ? `${r.capability}(${r.pattern})` : r.capability).join(', ');
        lines.push([u.operation, rules, u.behavior, u.mode, u.destination ? `kept in ${u.destination}` : ''].filter(Boolean).join(' '));
      }
      return lines.join('\n');
    }
    /** Draws the request, then labels it as a Notice (notice-card.js): a permission or a question. */
    render(card) {
      this.draw(card);
      const M = window.OverseerNoticeModel, NC = window.OverseerNoticeCard;
      if (!M || !NC) return;
      const p = card.request;
      const notice = M.fromEvent({ kind: 'pending_request', run_id: this.runId, payload: { ...p, lifecycle: 'pending' } });
      if (notice) NC.label(card.el, { ...notice, resolved: p.lifecycle === 'pending' ? false : p.lifecycle });
    }
    draw(card) {
      const p = card.request, pending = p.lifecycle === 'pending' && this.trusted && !card.locked;
      const harness = ui.HARNESS?.[p.agent?.harness] || p.agent?.harness || 'Agent';
      const asks = model() ? model().requestAsks(p) : 'asks';
      const head = el('h3', null, `${harness} ${asks}`);
      const outcome = { not_sent: 'Answer was not sent. Refresh to try again.', not_written: 'Answer was not written. Refresh before another answer.', uncertain: 'Delivery uncertain; refresh before another answer', written: 'Answer sent; waiting for the agent' };
      const unsent = card.locked && ['not_sent', 'not_written', 'uncertain'].includes(card.delivery);
      const settled = unsent ? '' : settledWords(p);
      const status = el('div', 'native-status', outcome[card.delivery] || settled || waiting[p.lifecycle]); status.setAttribute('role', 'status');
      const body = [head, status];
      // A question's tool name ("AskUserQuestion") says nothing its heading does not.
      // A plan to approve says so in words; any other tool request names its tool.
      if (p.preview?.kind === 'plan') body.push(el('div', null, 'Its plan, to approve before it starts'));
      else if (p.input?.kind !== 'questions' && namedBeyond(p, head.textContent).length) body.push(el('div', null, namedBeyond(p, head.textContent).join(' · ')));
      // A path inside the agent's own worktree reads from the repository's root, as Claude Code
      // shows it; its whole path is the tooltip. Anything outside the worktree shows in full.
      const shownTarget = p.target && this.root && p.target.startsWith(this.root.replace(/\/+$/, '') + '/') ? p.target.slice(this.root.replace(/\/+$/, '').length + 1) : p.target;
      if (p.target) { const pre = el('pre', 'code native-target', shownTarget); if (shownTarget !== p.target) pre.title = p.target; body.push(pre); }
      // What it asks to run, or the plan it asks to start (Claude Code's plan mode), to read before
      // answering. Display only; the daemon says when it is not the exact text.
      if (p.preview && typeof p.preview.text === 'string') {
        const preview = el('div', 'native-preview'); preview.dataset.previewKind = p.preview.kind || '';
        if (p.preview.description) preview.append(el('div', 'muted small', p.preview.description));
        if (p.preview.kind === 'plan' && window.OverseerMarkdown) { const plan = el('div', 'text md native-plan'); window.OverseerMarkdown.render(plan, p.preview.text, {}); preview.append(plan); }
        else preview.append(el('pre', 'code native-target', p.preview.text));
        if (p.preview.exact === false) preview.append(el('div', 'muted small', 'Shown shortened or with some characters left out.'));
        body.push(preview);
      }
      if (reasonWords(p, harness)) body.push(el('div', 'native-reason', reasonWords(p, harness)));
      if (p.external_step?.kind === 'url') {
        body.push(el('div', 'native-reason', `Approval stays with ${p.external_step.site}. Overseer can open the required step but cannot approve it.`));
        const open = el('button', 'btn sm', p.external_step.label || 'Open required step'); open.type = 'button';
        open.dataset.nativeExternal = p.key; open.disabled = !pending;
        open.addEventListener('click', () => {
          if (this.items.get(p.key) !== card || card.request !== p || !pending || card.locked) return;
          this.post({ type: 'nativeOpenExternal', request_key: p.key, revision: p.revision });
        });
        body.push(open);
      }
      if (p.default_to_no) body.push(el('div', 'muted small', 'No answer is selected by default. Choose explicitly.'));
      if (!this.trusted) body.push(el('div', 'native-reason', 'A trusted workspace is required to answer.'));
      const scopes = el('div'); this.scope(scopes, p.requested_scope); body.push(scopes);
      // An agent's own question with one choice to make (AskUserQuestion, request_user_input):
      // the question, one button per option and a free-text answer, each sent at once.
      const single = p.input?.kind === 'questions' && p.input.fields?.length === 1 && !p.input.fields[0].multiple && (p.choices || []).some(c => c.effect === 'submit') && !unsent;
      // Answered or no longer needed: one line saying what was decided and by whom, with nothing to press.
      card.el.classList.toggle('native-settled', !!settled && !single);
      if (settled && !single) {
        const about = shownTarget || (p.preview?.kind === 'command' ? p.preview.text.replace(/\s+/g, ' ').trim() : '');
        const what = `${harness} ${model() ? model().requestAsks(p, true) : 'asked'}${about ? `: ${about}` : ''}`;
        const line = el('div', 'native-settled-line'); line.setAttribute('role', 'status'); line.title = `${settled}. ${what}`;
        line.append(el('span', 'native-settled-decision', settled), el('span', 'muted ellipsis native-settled-what', what));
        card.el.replaceChildren(line); card.el.onkeydown = null;
        return;
      }
      if (single) {
        const f = p.input.fields[0], submit = p.choices.find(c => c.effect === 'submit');
        head.textContent = `${harness} asks`; card.el.classList.add('native-question');
        // Settled: the question and its outcome only; the options belong to an open question.
        // Answered and settled: the conversation's own tool line says so; the card steps aside.
        card.el.hidden = ['native_resolved', 'cancelled', 'process_ended'].includes(p.lifecycle);
        if (p.lifecycle !== 'pending') { body.push(el('div', 'native-question-text', f.label)); card.el.replaceChildren(...body.filter(x => !x.classList?.contains('native-reason'))); return; }
        if (f.header) body.push(el('div', 'muted small native-question-header', f.header));
        body.push(el('div', 'native-question-text', f.label));
        const options = el('div', 'native-question-options'); options.setAttribute('role', 'group'); options.setAttribute('aria-label', f.label || 'Options');
        (f.options || []).forEach((o, i) => {
          const b = el('button', 'btn sm native-question-option'); b.type = 'button'; b.dataset.nativeOption = o.key; b.disabled = !pending;
          b.append(el('span', null, `${i + 1}. ${o.label}`)); if (o.description) b.append(el('span', 'muted small', o.description));
          b.addEventListener('click', () => { card.read = () => ({ [f.key]: { options: [o.key] } }); this.answer(card, p, submit); });
          options.append(b);
        });
        body.push(options);
        if (f.allow_other && pending) {
          const row = el('form', 'native-question-other'); const other = el('input'); other.type = f.secret_input ? 'password' : 'text'; other.autocomplete = 'off';
          other.placeholder = 'Or answer in your own words'; other.setAttribute('aria-label', 'Your answer'); other.dataset.nativeOther = f.key;
          const send = el('button', 'btn sm', 'Send answer'); send.type = 'submit';
          row.addEventListener('submit', e => { e.preventDefault(); const text = other.value.trim(); if (!text) return; card.read = () => ({ [f.key]: { other: text } }); this.answer(card, p, submit); });
          row.append(other, send); body.push(row);
        }
        card.el.replaceChildren(...body);
        return;
      }
      const input = el('div', 'native-fields'); const readers = new Map();
      if (pending && p.input) for (const f of p.input.fields) readers.set(f.key, this.field(input, f, p.input.kind, [f.key], 0));
      card.read = () => { const result = {}; for (const [key, read] of readers) { const value = read(); if (value !== OMIT) result[key] = value; } return result; };
      body.push(input);
      const actions = el('div', 'perm-actions');
      for (const choice of p.choices || []) {
        const row = el('div'); const button = el('button', 'btn sm', choice.label); button.type = 'button'; button.dataset.nativeChoice = choice.key;
        const words = this.scopeWords(choice.scope);
        if (words) { button.title = words; button.setAttribute('aria-description', words); }
        button.disabled = !pending; button.addEventListener('click', () => this.answer(card, p, choice)); row.append(button); actions.append(row);
      }
      body.push(actions);
      if (card.locked && ['not_sent', 'not_written', 'uncertain'].includes(card.delivery)) {
        const refresh = el('button', 'btn sm', 'Refresh request'); refresh.type = 'button'; refresh.dataset.nativeRefresh = p.key;
        refresh.disabled = !!card.refreshing;
        refresh.addEventListener('click', () => { if (this.items.get(p.key) !== card || card.request !== p || card.refreshing) return; card.refreshing = true; refresh.disabled = true; this.post({ type: 'nativeRefresh', request_key: p.key, revision: p.revision }); });
        body.push(refresh);
      }
      card.el.replaceChildren(...body);
      // Enter/digits never promote a default-to-no card to an affirmative choice. Explicit clicks remain available.
      card.el.onkeydown = event => { if (p.default_to_no && (event.key === 'Enter' || /^[0-9]$/.test(event.key) && event.target === card.el)) event.preventDefault(); };
    }
    field(container, f, kind, path, depth) {
      if (depth > 16) throw new Error('Unsupported form depth');
      const group = el('div', 'native-field'); const label = el('label', null, f.label); group.append(label);
      if (f.description) group.append(el('div', 'muted small', f.description));
      const stamp = input => { input.dataset.nativeField = f.key; input.dataset.nativePath = JSON.stringify(path); input.setAttribute('aria-label', f.label); label.append(input); return input; };
      let read;
      if (kind === 'questions') {
        const options = []; const owner = `native-${this.runId}-${++this.fieldSerial}`;
        for (const option of f.options || []) {
          const line = el('label', null, option.label); const checkbox = el('input'); checkbox.type = f.multiple ? 'checkbox' : 'radio'; checkbox.name = owner; checkbox.dataset.nativeOption = option.key; line.prepend(checkbox);
          if (option.description) line.append(el('span', 'muted small', option.description)); group.append(line); options.push([option, checkbox]);
        }
        let other;
        if (f.allow_other) { other = stamp(el('input')); other.type = f.secret_input ? 'password' : 'text'; other.dataset.nativeOther = f.key; other.autocomplete = 'off'; other.addEventListener('input', () => { if (other.value) for (const [, x] of options) x.checked = false; }); }
        for (const [, x] of options) x.addEventListener('change', () => { if (x.checked && other) other.value = ''; });
        read = () => { if (other?.value) return { other: other.value }; const selected = options.filter(([, x]) => x.checked).map(([option]) => option.key); if (!selected.length && f.required) throw new Error('Complete each required question.'); return { options: selected }; };
      } else if (f.type === 'object') {
        const reads = (f.fields || []).map(child => [child, this.field(group, child, kind, [...path, child.key], depth + 1)]);
        read = () => {
          if (!f.required && !reads.some(([, fn]) => fn.entered())) return OMIT;
          const result = {}; for (const [child, fn] of reads) { const value = fn(); if (value !== OMIT) result[child.key] = value; }
          return Object.keys(result).length || f.required ? result : OMIT;
        };
        read.entered = () => reads.some(([, fn]) => fn.entered());
      } else if (f.type === 'array') {
        const entries = []; const rows = el('div'); group.append(rows); const add = el('button', 'btn sm', 'Add item'); add.type = 'button'; add.dataset.nativeAdd = f.key;
        add.addEventListener('click', () => { if (entries.length >= Math.min(f.maxItems ?? 64, 64) || !f.items) return; const row = el('div'); rows.append(row); entries.push(this.field(row, f.items, kind, [...path, String(entries.length)], depth + 1)); add.disabled = entries.length >= Math.min(f.maxItems ?? 64, 64); }); group.append(add);
        read = () => { if (!f.required && !entries.length) return OMIT; if (entries.length < (f.minItems || 0)) throw new Error('Add the required number of items.'); return entries.map(fn => { const value = fn(); if (value === OMIT) throw new Error('Complete each item.'); return value; }); };
        read.entered = () => entries.length > 0;
      } else if (f.options || ['boolean', 'null'].includes(f.type)) {
        const select = stamp(el('select')); select.append(el('option', null, 'Choose…')); select.firstChild.value = '';
        const values = f.options ? f.options.map(o => [o.key, o.label]) : (f.type === 'boolean' ? [['true', 'Yes'], ['false', 'No']] : [['null', 'Null']]);
        for (const [key, text] of values) { const option = el('option', null, text); option.value = key; select.append(option); }
        read = () => { if (!select.value) { if (f.required) throw new Error('Complete each required field.'); return OMIT; } return f.options ? select.value : f.type === 'boolean' ? select.value === 'true' : null; };
        read.entered = () => !!select.value;
      } else {
        const input = stamp(el('input')); input.type = f.secret_input ? 'password' : ['integer', 'number'].includes(f.type) ? 'number' : 'text'; input.autocomplete = 'off';
        if (f.minimum !== undefined) input.min = f.minimum; if (f.maximum !== undefined) input.max = f.maximum;
        if (f.type === 'integer') input.step = '1';
        read = () => {
          if (!input.value) { if (f.required) throw new Error('Complete each required field.'); return OMIT; }
          if (['integer', 'number'].includes(f.type)) { const value = Number(input.value); if (!Number.isFinite(value) || f.type === 'integer' && !Number.isSafeInteger(value) || f.minimum !== undefined && value < f.minimum || f.maximum !== undefined && value > f.maximum) throw new Error('Check the numeric field.'); return value; }
          const length = Array.from(input.value).length;
          if (f.minLength !== undefined && length < f.minLength || f.maxLength !== undefined && length > f.maxLength) throw new Error('Check the field length.'); return input.value;
        };
        read.entered = () => input.value !== '';
      }
      if (!read.entered) read.entered = () => true;
      container.append(group); return read;
    }
    answer(card, captured, choice) {
      if (this.items.get(captured.key) !== card || card.request !== captured || captured.lifecycle !== 'pending' || card.locked || !this.trusted) return;
      let answer = { kind: 'choice', choice_key: choice.key };
      try { if (choice.effect === 'submit') answer.fields = card.read(); }
      catch (error) { card.el.querySelector('.native-status').textContent = error.message; return; }
      card.locked = true; this.clearDraft(card);
      for (const control of card.el.querySelectorAll('input, select, button')) control.disabled = true;
      card.el.querySelector('.native-status').textContent = 'Sending your answer…';
      this.post({ type: 'nativeAnswer', request_key: captured.key, revision: captured.revision, answer });
    }
    focus(key) { this.items.get(key)?.el.scrollIntoView?.({ block: 'nearest' }); this.items.get(key)?.el.querySelector('button:not(:disabled)')?.focus(); }
    dispose() { for (const card of this.items.values()) this.clearDraft(card); this.items.clear(); this.current.clear(); this.host.replaceChildren(); }
  }
  window.OverseerNativeRequests = NativeRequests;
})();
