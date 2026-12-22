// The merge / pull-request confirmation page (G6): the files that land, how they land (Squash,
// Merge commit or Rebase) and the commit message in an editable field. The host decides; this
// page only shows and posts the owner's answer.
(function () {
  const vscode = acquireVsCodeApi(), ui = window.OverseerUI, el = ui.el, root = document.getElementById('merge-dialog');
  const STRATEGIES = [
    { id: 'squash', label: 'Squash', icon: 'git-commit', text: target => `One commit on ${target} with this message. The agent's branch keeps its own commits.` },
    { id: 'merge', label: 'Merge commit', icon: 'git-merge', text: target => `The agent's commits, then a merge commit on ${target} with this message.` },
    { id: 'rebase', label: 'Rebase', icon: 'git-pull-request', text: target => `The agent's commits replayed on top of ${target}, with no merge commit. Uncommitted work is committed with this message.` },
  ];
  const SOURCES = { summary: agent => `Proposed from ${agent}'s own summary and the files, in this repository's style. Edit it as you like.`, files: () => 'Proposed from the files that land, in this repository\'s style. Edit it as you like.', agent: agent => `Written by ${agent}. Edit it as you like.` };
  let spec, strategy, field, confirm, askButton, askNote, sourceNote;

  let prTitle, prBody;

  function publicationFields() {
    const titleLabel = el('label', 'merge-label', 'Pull request title');
    titleLabel.htmlFor = 'pr-title';
    prTitle = el('input', 'publication-input');
    prTitle.id = 'pr-title';
    prTitle.value = spec.prTitle;
    prTitle.maxLength = 200;
    prTitle.addEventListener('input', valid);

    const bodyLabel = el('label', 'merge-label', 'Description and evidence');
    bodyLabel.htmlFor = 'pr-body';
    prBody = el('textarea', 'publication-input');
    prBody.id = 'pr-body';
    prBody.maxLength = 20000;
    prBody.rows = 6;
    prBody.placeholder = 'Describe the change and how you tested it. Include only evidence safe to share.';
    const hint = el('p', 'merge-hint', 'A blank description stays blank. Overseer never fills it with your prompt.');
    hint.id = 'pr-body-hint';
    prBody.setAttribute('aria-describedby', hint.id);
    const section = el('section', 'publication-fields');
    section.append(titleLabel, prTitle, bodyLabel, prBody, hint);
    root.append(section);
  }

  // A late agent reply must never replace the message about to go public.
  function reviewSuggestion(text) {
    askNote.textContent = 'Suggestion ready. Check for private details before using it.';
    const section = el('section');
    const preview = el('textarea', 'publication-input');
    preview.id = 'pr-suggestion';
    preview.setAttribute('aria-label', 'Suggested commit message');
    preview.readOnly = true;
    preview.rows = 4;
    preview.value = text;
    const actions = el('div', 'merge-tools');
    for (const [id, label] of [['keep', 'Keep my message'], ['use', 'Use suggestion']]) {
      const button = el('button', 'btn sm', label);
      button.id = 'pr-' + id;
      button.type = 'button';
      button.addEventListener('click', () => {
        if (id === 'use') {
          field.value = text;
          sourceNote.textContent = SOURCES.agent(spec.agent || 'the agent');
          field.setSelectionRange(0, 0);
          valid();
        }
        section.remove();
        askNote.textContent = '';
        askButton.disabled = false;
        field.focus();
      });
      actions.append(button);
    }
    section.append(preview, actions);
    askNote.parentElement.after(section);
  }

  function draw() {
    root.replaceChildren();
    root.removeAttribute('aria-busy');
    const head = el('header', 'merge-head');
    head.append(ui.mark('lg'), el('h1', null, spec.title));
    const intro = el('p', 'merge-intro', spec.intro || '');
    const files = el('ul', 'merge-files'); files.id = 'merge-files';
    const isPr = spec.mode === 'pr';
    const visible = isPr ? spec.files : spec.files?.slice(0, 200);
    for (const f of visible || []) {
      const li = el('li'); li.dataset.path = f.path;
      li.append(el('span', 'merge-status s-' + String(f.status || 'M').slice(0, 1).toLowerCase(), f.status || 'M'), el('span', 'merge-path', f.path));
      files.append(li);
    }
    if (!isPr && (spec.files || []).length > 200) files.append(el('li', 'merge-more', `… and ${spec.files.length - 200} more`));
    files.hidden = !files.childElementCount;
    root.append(head, intro);
    if (isPr) {
      root.append(el('p', 'publication-review', 'GitHub receives the full commit history, including authors, email addresses and deleted files. This preview lists final changes and commit subjects. Check the history and evidence for personal details, secrets and local links.'));
      publicationFields();
      root.append(el('h2', 'merge-label', `Changed files (${spec.files.length})`));
    }
    root.append(files);
    if (isPr && spec.commits?.length) {
      const history = el('details', 'publication-history');
      history.id = 'pr-commits';
      history.append(el('summary', 'merge-label', `Existing commits (${spec.commits.length})`));
      const list = el('ul', 'merge-files');
      for (const subject of spec.commits) list.append(el('li', 'merge-path', subject));
      history.append(list);
      root.append(history);
    }
    if ((spec.untracked || []).length) {
      const box = el('section', 'merge-untracked'); box.id = 'merge-untracked';
      box.append(el('h2', null, 'Not tracked by Git yet (committed to the agent\'s branch first, check none is a secret):'));
      const ul = el('ul', 'merge-files');
      for (const f of spec.untracked.slice(0, 50)) { const li = el('li'); li.append(el('span', 'merge-status s-u', '?'), el('span', 'merge-path', f)); ul.append(li); }
      box.append(ul); root.append(box);
    }
    if (spec.strategies) {
      const set = el('fieldset', 'merge-strategies'); set.id = 'merge-strategy';
      set.append(el('legend', null, `How it lands on ${spec.target}`));
      const tiles = el('div', 'merge-tiles'); tiles.setAttribute('role', 'radiogroup'); tiles.setAttribute('aria-label', `How it lands on ${spec.target}`);
      for (const s of STRATEGIES) {
        const tile = el('label', 'merge-tile'); tile.dataset.strategy = s.id;
        const input = el('input'); input.type = 'radio'; input.name = 'strategy'; input.value = s.id; input.checked = s.id === strategy;
        input.addEventListener('change', () => { strategy = s.id; mark(); });
        const body = el('span', 'merge-tile-body');
        body.append(el('span', 'merge-tile-title', s.label), el('span', 'merge-tile-text', s.text(spec.target)));
        tile.append(input, ui.icon(s.icon), body);
        tiles.append(tile);
      }
      set.append(tiles, el('p', 'merge-hint', `Remembered for ${spec.repoName || 'this repository'}.`));
      root.append(set);
    }
    const msg = el('section', 'merge-message'); msg.hidden = spec.showMessage === false;
    const label = el('label', 'merge-label', spec.messageLabel || 'Commit message'); label.htmlFor = 'merge-message';
    field = el('textarea'); field.id = 'merge-message'; field.rows = isPr ? 3 : 7; field.spellcheck = true; field.value = spec.message || '';
    field.setAttribute('aria-describedby', 'merge-source');
    sourceNote = el('p', 'merge-hint'); sourceNote.id = 'merge-source'; sourceNote.textContent = (SOURCES[spec.source] || SOURCES.files)(spec.agent || 'the agent');
    const tools = el('div', 'merge-tools');
    askNote = el('span', 'merge-hint'); askNote.id = 'merge-ask-note'; askNote.setAttribute('role', 'status');
    if (spec.canAsk) {
      askButton = el('button', 'btn sm', `Ask ${spec.agent || 'the agent'} to write it`); askButton.type = 'button'; askButton.id = 'merge-ask';
      askButton.title = `Sends ${spec.agent || 'the agent'} one short turn asking for the commit message. Nothing is committed until you confirm.`;
      askButton.addEventListener('click', () => { askButton.disabled = true; askNote.textContent = `Asking ${spec.agent || 'the agent'}…`; vscode.postMessage({ type: 'ask' }); });
      tools.append(askButton);
    }
    tools.append(askNote);
    msg.append(label, field, sourceNote, tools);
    root.append(msg);
    if ((spec.notes || []).length) { const notes = el('div', 'merge-notes'); for (const n of spec.notes) notes.append(el('p', 'merge-hint', n)); root.append(notes); }
    const bar = el('div', 'merge-actions');
    const cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button'; cancel.id = 'merge-cancel';
    cancel.addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));
    confirm = el('button', 'btn primary', spec.confirm || 'Merge'); confirm.type = 'button'; confirm.id = 'merge-confirm';
    confirm.title = (spec.confirm || 'Merge') + ' (⌘Enter)';
    confirm.addEventListener('click', go);
    bar.append(cancel, confirm);
    root.append(bar);
    field.addEventListener('input', valid);
    mark(); valid();
    // The subject first: setting a value leaves the caret (and the scroll) at the message's end.
    if (isPr) prTitle.focus(); else if (spec.showMessage === false) confirm.focus(); else { field.setSelectionRange(0, 0); field.focus(); field.scrollTop = 0; }
  }
  function mark() { for (const t of root.querySelectorAll('.merge-tile')) t.classList.toggle('selected', t.dataset.strategy === strategy); document.body.dataset.strategy = strategy || ''; }
  function valid() {
    const hasSubject = spec.showMessage === false || !!field.value.split('\n')[0].trim();
    const hasTitle = spec.mode !== 'pr' || !!prTitle.value.trim();
    confirm.disabled = !hasSubject || !hasTitle;
    return !confirm.disabled;
  }
  function go() {
    if (!valid()) return;
    const message = spec.showMessage === false ? (spec.message || '') : field.value;
    const publication = spec.mode === 'pr' ? { title: prTitle.value.trim(), body: prBody.value } : {};
    vscode.postMessage({ type: 'confirm', message, strategy: spec.strategies ? strategy : undefined, ...publication });
  }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); vscode.postMessage({ type: 'cancel' }); }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); }
  });
  window.addEventListener('message', e => {
    const m = e.data || {};
    if (m.type === 'spec') { spec = m.spec; strategy = spec.strategy || 'squash'; draw(); document.body.dataset.ready = 'true'; }
    else if (m.type === 'asked') {
      if (!askButton) return;
      if (m.error || !m.message) {
        askButton.disabled = false;
        askNote.textContent = m.error || 'No suggestion received. Your message is unchanged.';
        return;
      }
      if (spec.mode === 'pr') return reviewSuggestion(m.message);
      askButton.disabled = false;
      field.value = m.message; askNote.textContent = '';
      sourceNote.textContent = SOURCES.agent(spec.agent || 'the agent'); valid(); field.setSelectionRange(0, 0); field.focus(); field.scrollTop = 0;
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
