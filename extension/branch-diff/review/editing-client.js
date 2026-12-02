// Modified for Overseer from Branch Diff (Local) review/editing-client.js
// (https://github.com/beelol/branch-diff @ fbc6eb807fd41d8fd1a004977e1aa637a4f7c900, MIT).
// Changes: hunk and file Reject operations; a rejected hunk operation is discarded, never kept as a draft;
// Save ("Save your edits") shows only once the owner has typed (AC-263); the Diffs editor's own undo
// and redo, with hunk Accept and Reject as steps of the same history (AC-32, AC-42).
const LIMIT = 2 * 1024 * 1024;
const byteLength = text => new TextEncoder().encode(text).length;

// A minimal replacement preserves Monaco selections without resetting models.
export function replaceText(model, text) {
  const old = model.getValue();
  if (old === text) return;
  let start = 0, end = 0;
  while (start < old.length && start < text.length && old[start] === text[start]) start++;
  while (end < old.length - start && end < text.length - start && old[old.length - end - 1] === text[text.length - end - 1]) end++;
  const from = model.getPositionAt(start), to = model.getPositionAt(old.length - end);
  model.applyEdits([{ range: { startLineNumber: from.lineNumber, startColumn: from.column,
    endLineNumber: to.lineNumber, endColumn: to.column }, text: text.slice(start, text.length - end) }]);
}

// Typing within this long of the last keystroke joins the same undo step.
const GROUP_MS = 1000;
const STEPS = 200;

/**
 * Overseer (AC-32, AC-42): undo and redo in the Diffs editor, like an IDE's,
 * where a hunk's Accept and Reject are steps of the same history as typing.
 *
 * Monaco's own undo stack is never used: the text it keeps is replaced underneath it whenever the
 * file changes outside this editor (an agent's write, a save, another editor), so its inverse edits
 * would land at stale offsets. Each step here is instead a whole-text pair (`before`, `after`) or an
 * accept mark, and a text step applies only while the file's text is exactly its `after` (or
 * `before`, for redo). It goes out as an ordinary edit (or, for Reject, a write) through the
 * extension's checks of the real document and the file on disk, so a step can never write over a
 * change it did not see. Any outside change to the file drops its history, and says so if you then
 * press Undo.
 */
export class EditingClient {
  constructor(api) {
    this.api = api; this.rows = new Map(); this.drafts = new Map();
    this.history = new Map(); // file id -> { undo: [step], redo: [step] }
    for (const draft of api.saved.drafts || []) if (draft.repository === api.repository && /^[a-f0-9]{64}$/.test(draft.id) &&
      typeof draft.draft === 'string' && byteLength(draft.draft) <= LIMIT) this.drafts.set(draft.id, draft);
    this.bar = document.createElement('div'); this.bar.className = 'edit-recovery'; this.bar.setAttribute('role', 'status');
    document.getElementById('notice').after(this.bar); this.renderRecovery();
    document.addEventListener('keydown', e => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 's') { const row = this.focused(); if (!row) return; e.preventDefault(); e.stopImmediatePropagation(); this.save(row); return; }
      if (key !== 'z' && key !== 'y') return;
      const row = this.historyRow(); if (!row) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (key === 'y' || e.shiftKey) this.redo(row); else this.undo(row);
    }, true);
    document.addEventListener('beforeinput', e => {
      if (!['historyUndo', 'historyRedo'].includes(e.inputType)) return;
      const row = this.focused(); if (!row) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.inputType === 'historyRedo') this.redo(row); else this.undo(row);
    }, true);
  }

  focused() { return [...this.rows.values()].find(row => row.editor?.getModifiedEditor().hasTextFocus()); }
  /** The file ⌘Z acts on: the one being typed in, the one whose hunk button has focus, or, with
   *  nothing else focused in the Diffs tab (a button that was clicked has gone), the file acted on last. */
  historyRow() {
    const focused = this.focused(); if (focused) return focused;
    const active = document.activeElement;
    const inside = active && [...this.rows.values()].find(row => row.element?.contains(active));
    if (inside) return inside;
    if (document.body.dataset.view !== 'diffs' || document.body.dataset.fileOpen === '1') return undefined;
    if (active && active !== document.body && (active.matches?.('input, textarea, select, [contenteditable="true"]') || !document.getElementById('diffs')?.contains(active))) return undefined;
    return this.lastRow && this.rows.get(this.lastRow.entry.id) === this.lastRow ? this.lastRow : undefined;
  }
  steps(id) { let h = this.history.get(id); if (!h) { h = { undo: [], redo: [] }; this.history.set(id, h); } return h; }
  /** A new step: redo is gone, as in any editor. */
  record(row, step) {
    const h = this.steps(row.entry.id); h.redo = []; h.undo.push({ ...step, at: Date.now() });
    while (h.undo.length > STEPS) h.undo.shift();
    this.lastRow = row; this.mark(row);
  }
  /** The file changed outside this editor's history: its steps no longer describe it. */
  forget(id) { if (this.history.delete(id)) { const row = this.rows.get(id); if (row) this.mark(row); } }
  mark(row) {
    const h = this.history.get(row.entry.id);
    row.element.dataset.undo = String(h?.undo.length || 0); row.element.dataset.redo = String(h?.redo.length || 0);
  }
  undo(row) { this.step(row, 'undo'); }
  redo(row) { this.step(row, 'redo'); }
  step(row, direction) {
    const h = this.history.get(row.entry.id), from = direction === 'undo' ? h?.undo : h?.redo, to = direction === 'undo' ? h?.redo : h?.undo;
    const step = from?.at(-1);
    this.lastRow = row;
    if (!step) { this.api.notice(direction === 'undo' ? `Nothing to undo in ${row.entry.path}.` : `Nothing to redo in ${row.entry.path}.`); return; }
    if (!this.applyStep(row, step, direction)) return;
    from.pop(); to.push(step); this.mark(row);
    document.body.dataset.historyStep = `${direction}:${step.kind}:${Date.now()}`;
  }
  /** Puts one step back (undo) or again (redo). False, with a notice, when it cannot be done safely. */
  applyStep(row, step, direction) {
    if (step.kind === 'accept') {
      for (const message of step.messages) this.api.vscode.postMessage({ ...message, reviewed: direction === 'undo' ? !message.reviewed : message.reviewed });
      this.api.notice(`${direction === 'undo' ? 'Undone' : 'Redone'}: ${step.messages.some(m => m.reviewed) ? 'accept' : 'taking the accept back'} in ${row.entry.path}.`);
      return true;
    }
    const expected = direction === 'undo' ? step.after : step.before, next = direction === 'undo' ? step.before : step.after;
    if (row.modified.getValue() !== expected) {
      this.forget(row.entry.id);
      this.api.notice(`Cannot ${direction} in ${row.entry.path}: the file changed since (for example, the agent wrote it). Nothing was changed.`);
      return false;
    }
    if (!this.enabled(row) || row.edit?.saving || (step.kind === 'reject' && this.pending(row))) {
      this.api.notice(`Cannot ${direction} in ${row.entry.path} right now${row.edit?.saving || this.pending(row) ? ': a save is still going. Try again in a moment.' : '.'}`);
      return false;
    }
    if (step.kind === 'reject') {
      // A reject wrote the file; undoing (or redoing) it writes it again, checked against the disk.
      this.operation(row, next, step.key, direction);
      this.api.notice(direction === 'undo' ? `Undone: the agent's change in ${row.entry.path} is back.` : `Redone: the agent's change in ${row.entry.path} was taken out again.`);
      return true;
    }
    row.historyStep = true;
    try { replaceText(row.modified, next); } finally { row.historyStep = false; }
    return true;
  }
  /** Hunk Accept (or taking it back), recorded as one step: `messages` are the hunkReview messages. */
  accept(row, messages) {
    if (!messages.length) return;
    for (const message of messages) this.api.vscode.postMessage(message);
    this.record(row, { kind: 'accept', messages });
  }
  held(row) { return !!row.edit && (row.edit.sequence > row.edit.ack || !!row.edit.failed); }
  pending(row) { return !!row.edit && row.edit.sequence > row.edit.ack && !row.edit.failed; }
  /** Overseer: whether this file has edits of yours not saved yet (typed, unsaved in VS Code, or a failed save of
   *  them). A Reject in progress is the agent's change going out, not your typing (AC-263). */
  edited(row) { return !!row.edit?.typed || (!!row.edit?.saveError && !row.edit?.operation) || (!!row.entry?.unsaved && !row.edit?.operation); }
  state() { return [...this.drafts.values()]; }
  persist() { this.api.vscode.setState({ ...(this.api.vscode.getState() || {}), drafts: this.state() }); }
  enabled(row) {
    const draft = this.drafts.get(row.entry.id);
    return this.api.settings().enableEditing !== false && !!row.body?.editable && !row.edit?.failed &&
      (!draft || row.edit?.stream === draft.stream) && !this.api.snapshot()?.cached && this.api.snapshot()?.mode === 'workingTree';
  }

  update(row) {
    const enabled = this.enabled(row);
    if (row.editor && row.editable !== enabled) { row.editor.updateOptions({ readOnly: !enabled, domReadOnly: !enabled, originalEditable: false }); row.editable = enabled; }
    row.save.disabled = !this.enabled(row) || !!row.edit?.saving;
    // Overseer: read-only sides (a staged file's index) hide Save instead of showing it disabled,
    // and (AC-232, AC-263) "Save your edits" shows only once you have typed, so it never reads as
    // accepting the agent's change.
    row.save.hidden = this.api.snapshot()?.mode !== 'workingTree' || (!!row.body && !row.body.editable) || !this.edited(row);
    row.element.dataset.editable = String(enabled);
    row.editStatus.textContent = row.edit?.failed ? 'Draft needs attention' : row.edit?.saveError ? (row.edit.operation ? 'Reject failed' : 'Save failed') : row.edit?.saving ? (row.edit.operation ? 'Rejecting…' : 'Saving…') : this.pending(row) ? 'Syncing…' : '';
    row.editStatus.title = row.edit?.failed || row.edit?.saveError || '';
    row.element.dataset.editState = row.edit?.failed ? 'conflict' : this.pending(row) ? 'pending' : 'ready';
  }

  attach(row, monaco) {
    this.rows.set(row.entry.id, row);
    row.editText = row.modified.getValue();
    const editor = row.editor.getModifiedEditor();
    // Monaco's local undo would diverge from the authoritative document: ⌘Z and ⇧⌘Z / ⌘Y run this
    // history instead (see the class comment).
    row.listeners.push(editor.addAction({ id: 'overseer-review-undo', label: 'Undo', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ], run: () => this.undo(row) }),
      editor.addAction({ id: 'overseer-review-redo', label: 'Redo', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ, monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY], run: () => this.redo(row) }),
      editor.onDidFocusEditorText(() => { this.lastRow = row; }),
      editor.onDidBlurEditorText(() => { this.api.changed(row); }),
      row.modified.onDidChangeContent(event => this.changed(row, event)));
    this.update(row); this.mark(row);
  }

  stream(row) {
    if (!row.edit) row.edit = { stream: crypto.randomUUID(), sequence: 0, ack: 0, before: row.editText,
      version: this.api.snapshot().version, revision: row.body.revision, repository: this.api.repository };
    return row.edit;
  }

  changed(row, event) {
    if (row.applying) return;
    if (event.isUndoing || event.isRedoing) {
      // Monaco's own stack ran (from its menu, say): put its change back and run this history.
      row.applying = true; replaceText(row.modified, row.editText); row.applying = false;
      if (event.isRedoing) this.redo(row); else this.undo(row); return;
    }
    const text = row.modified.getValue();
    if (!this.enabled(row) || byteLength(text) > LIMIT || text.includes('\0')) {
      row.applying = true; replaceText(row.modified, row.editText); row.applying = false;
      this.api.notice('This edit is unavailable or exceeds the 2 MiB preview limit. Use Open in Native Diff.'); return;
    }
    const edit = this.stream(row);
    edit.sequence++; if (!row.rejecting) edit.typed = true;
    if (!row.rejecting && !row.historyStep) {
      // Typing: one step per burst (GROUP_MS), joined only while nothing else came between.
      const h = this.steps(row.entry.id), top = h.undo.at(-1);
      if (top?.kind === 'text' && top.after === row.editText && Date.now() - top.at < GROUP_MS) { top.after = text; top.at = Date.now(); h.redo = []; this.lastRow = row; this.mark(row); }
      else this.record(row, { kind: 'text', before: row.editText, after: text });
    }
    const payload = { type: 'edit', repository: edit.repository, id: row.entry.id, stream: edit.stream,
      version: edit.version, revision: edit.revision, sequence: edit.sequence, documentVersion: edit.documentVersion,
      changes: event.changes.map(c => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text })) };
    if (edit.sequence === 1) payload.before = edit.before;
    row.editText = text;
    this.drafts.set(row.entry.id, { repository: edit.repository, id: row.entry.id, path: row.entry.path, stream: edit.stream,
      before: edit.before, draft: text, sequence: edit.sequence });
    this.persist(); this.update(row);
    this.api.vscode.postMessage(payload);
  }

  /** Overseer (AC-263): Reject puts `text` (the file without the agent's change) in place and writes it.
   *  It is not the owner's typing, so it never shows "Save your edits". */
  reject(row, text, key) {
    const before = row.modified.getValue();
    this.operation(row, text, key);
    // AC-42: a step of the Diffs editor's history; ⌘Z brings the change back.
    if (before !== text) this.record(row, { kind: 'reject', before, after: text, key });
  }

  /** Puts `text` in place and writes it, as the agent's change going out or coming back (not typing). */
  operation(row, text, key, undoing) {
    const edit = this.stream(row); edit.hunk = key; edit.operation = true; edit.undoing = undoing;
    row.rejecting = true;
    try { replaceText(row.modified, text); } finally { row.rejecting = false; }
    this.save(row);
  }

  save(row) {
    if (!this.enabled(row) || row.edit?.saving) return;
    const edit = this.stream(row); edit.sequence++; edit.saving = true; edit.saveError = undefined;
    this.api.vscode.postMessage({ type: 'save', repository: edit.repository, id: row.entry.id, stream: edit.stream,
      version: edit.version, revision: edit.revision, sequence: edit.sequence, before: edit.before, documentVersion: edit.documentVersion });
    this.update(row);
  }

  apply(row, body) {
    if (this.held(row) || (body.documentVersion && body.documentVersion < (row.edit?.documentVersion || 0))) return false;
    row.applying = true;
    if (row.modified.getValue() !== body.modified) {
      // Changed outside this editor: its undo history no longer describes the file.
      this.end(row); replaceText(row.modified, body.modified); this.forget(row.entry.id);
    }
    row.editText = row.modified.getValue(); row.applying = false;
    return true;
  }

  end(row) {
    if (row.edit && !this.pending(row)) {
      this.api.vscode.postMessage({ type: 'endEdit', repository: this.api.repository, id: row.entry.id, stream: row.edit.stream, sequence: row.edit.sequence + 1 });
      row.edit = undefined;
    }
  }

  release(row) {
    if (this.pending(row)) return false;
    this.end(row); this.rows.delete(row.entry.id); this.renderRecovery();
    return true;
  }

  receive(value) {
    if (value.type === 'editRecovery') {
      for (const done of value.handedOff || []) if (this.drafts.get(done.id)?.stream === done.stream) this.drafts.delete(done.id);
      for (const draft of value.drafts) if (!(value.handedOff || []).some(done => done.id === draft.id && done.stream === draft.stream) && !this.drafts.has(draft.id)) this.drafts.set(draft.id, { ...draft, repository: this.api.repository });
      for (const row of this.rows.values()) this.update(row);
      this.persist(); this.renderRecovery(); return true;
    }
    if (!['editAccepted', 'editRejected', 'editRecovered', 'saveFailed'].includes(value.type)) return false;
    const row = this.rows.get(value.id), edit = row?.edit;
    if (value.type === 'editRecovered') {
      this.drafts.delete(value.id); this.forget(value.id); if (row) { row.edit = undefined; row.renderedRevision = undefined; this.api.changed(row); }
    } else if (edit?.stream === value.stream) {
      if (value.type === 'editAccepted' || value.type === 'saveFailed') {
        edit.ack = Math.max(edit.ack, value.sequence); edit.documentVersion = value.documentVersion;
        if (value.saved || value.type === 'saveFailed') edit.saving = false;
        if (value.saved) { edit.typed = false; edit.operation = false; }
        if (value.type === 'saveFailed') { edit.saveError = value.message; this.api.notice(value.message); }
        if (edit.ack === edit.sequence) { this.drafts.delete(value.id); row.renderedRevision = undefined; this.api.changed(row); }
      } else if (edit.hunk) {
        // A rejected hunk never becomes a draft: the file changed underneath (for example the
        // agent edited it), so nothing was written. Drop the local change and show the file again.
        this.api.vscode.postMessage({ type: 'endEdit', repository: this.api.repository, id: value.id, stream: edit.stream, sequence: edit.sequence + 1 });
        const undoing = edit.undoing;
        row.edit = undefined; this.drafts.delete(value.id); row.renderedRevision = undefined; this.forget(value.id);
        this.api.notice(undoing ? `${undoing === 'undo' ? 'Undo' : 'Redo'} was not applied: this file changed meanwhile (conflict). Nothing was overwritten; review the current content.`
          : 'Reject was not applied: this file changed while the change was being rejected (conflict). Nothing was overwritten; review the current content.');
        document.body.dataset.hunkConflict = String(Date.now());
        this.api.changed(row);
      } else {
        edit.failed = value.message; edit.saving = false; this.forget(value.id);
        this.api.notice(value.message); this.renderRecovery();
      }
      this.update(row);
      if (value.type === 'editRejected') this.api.changed(row);
    }
    this.persist(); this.renderRecovery(); return true;
  }

  renderRecovery() {
    this.bar.replaceChildren();
    for (const draft of this.drafts.values()) {
      if (this.pending(this.rows.get(draft.id) || {})) continue;
      const button = document.createElement('button'); button.textContent = 'Recover draft: ' + (draft.path || 'changed file');
      button.addEventListener('click', () => this.api.vscode.postMessage({ type: 'recover', repository: this.api.repository,
        id: draft.id, stream: draft.stream, sequence: draft.sequence || 1, draft: draft.draft }));
      this.bar.append(button);
    }
    this.bar.hidden = !this.bar.childElementCount;
  }
}
