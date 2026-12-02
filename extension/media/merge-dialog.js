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

  function draw() {
    root.replaceChildren();
    root.removeAttribute('aria-busy');
    const head = el('header', 'merge-head');
    head.append(ui.mark('lg'), el('h1', null, spec.title));
    const intro = el('p', 'merge-intro', spec.intro || '');
    const files = el('ul', 'merge-files'); files.id = 'merge-files';
    for (const f of (spec.files || []).slice(0, 200)) {
      const li = el('li'); li.dataset.path = f.path;
      li.append(el('span', 'merge-status s-' + String(f.status || 'M').slice(0, 1).toLowerCase(), f.status || 'M'), el('span', 'merge-path', f.path));
      files.append(li);
    }
    if ((spec.files || []).length > 200) files.append(el('li', 'merge-more', `… and ${spec.files.length - 200} more`));
    files.hidden = !files.childElementCount;
    root.append(head, intro, files);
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
    field = el('textarea'); field.id = 'merge-message'; field.rows = 7; field.spellcheck = true; field.value = spec.message || '';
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
    if (spec.showMessage === false) confirm.focus(); else { field.setSelectionRange(0, 0); field.focus(); field.scrollTop = 0; }
  }
  function mark() { for (const t of root.querySelectorAll('.merge-tile')) t.classList.toggle('selected', t.dataset.strategy === strategy); document.body.dataset.strategy = strategy || ''; }
  function valid() { const ok = spec.showMessage === false || !!field.value.split('\n')[0].trim(); confirm.disabled = !ok; return ok; }
  function go() { if (valid()) vscode.postMessage({ type: 'confirm', message: spec.showMessage === false ? (spec.message || '') : field.value, strategy: spec.strategies ? strategy : undefined }); }
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); vscode.postMessage({ type: 'cancel' }); }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); }
  });
  window.addEventListener('message', e => {
    const m = e.data || {};
    if (m.type === 'spec') { spec = m.spec; strategy = spec.strategy || 'squash'; draw(); document.body.dataset.ready = 'true'; }
    else if (m.type === 'asked') {
      if (askButton) askButton.disabled = false;
      if (m.error) { askNote.textContent = m.error; return; }
      field.value = m.message; askNote.textContent = '';
      sourceNote.textContent = SOURCES.agent(spec.agent || 'the agent'); valid(); field.setSelectionRange(0, 0); field.focus(); field.scrollTop = 0;
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
