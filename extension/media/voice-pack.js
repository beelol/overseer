// Voice pack (AC-327): one choice, never a list of switches. All text from a pack is set as text
// nodes; a pack supplies no HTML or scripts, and no folder path reaches this page.
(function () {
  const vscode = acquireVsCodeApi(), ui = window.OverseerUI, el = ui.el, root = document.getElementById('voice-pack');
  let state, busy = false;
  const post = message => { busy = true; root.setAttribute('aria-busy', 'true'); root.querySelectorAll('button[data-mutates]').forEach(b => { b.disabled = true; }); vscode.postMessage(message); };
  const safe = s => String(s).replace(/[^a-zA-Z0-9_-]/g, '-');
  function button(label, message, { primary = false, cls = '' } = {}) {
    const b = el('button', `btn${primary ? ' primary' : ''}${cls ? ' ' + cls : ''}`, label); b.type = 'button'; b.dataset.mutates = 'true';
    b.disabled = busy || !state.connected; b.addEventListener('click', () => post(message)); return b;
  }
  const tag = (text, cls = '') => el('span', `vp-tag${cls ? ' ' + cls : ''}`, text);

  /** One choice: a radio, the pack's own name and words, its tags, and what can be done with it. */
  function choice({ id, name, tags, description, selected, disabled, extra }) {
    const row = el('div', 'vp-choice'); row.dataset.pack = id; row.dataset.selected = String(selected);
    const radio = el('button', 'vp-radio'); radio.type = 'button'; radio.id = 'vp-radio-' + safe(id);
    radio.setAttribute('role', 'radio'); radio.setAttribute('aria-checked', String(selected)); radio.setAttribute('aria-label', name);
    radio.dataset.mutates = 'true'; radio.disabled = busy || !state.connected || (disabled && !selected);
    radio.addEventListener('click', () => { if (!selected) post({ action: 'select', id }); });
    const head = el('div', 'vp-head'); head.append(el('span', 'vp-name', name), ...tags);
    const text = el('div', 'vp-text'); text.append(head); if (description) text.append(el('p', 'vp-description', description));
    if (extra) extra(text);
    row.append(radio, text); return row;
  }
  function lines(p) {
    const box = el('details', 'vp-lines'); box.open = !!p.selected;
    box.append(el('summary', null, 'Preview its twelve lines'));
    const list = el('ul', 'vp-line-list');
    for (const l of p.lines || []) {
      // A pack may cover only some alerts; the rest play the Overseer tone, and say so.
      const own = l.covered !== false, li = el('li', `vp-line${own ? '' : ' vp-tone'}`); li.dataset.key = l.key; li.dataset.covered = String(own);
      const play = button('Play', { action: 'preview', id: p.id, key: l.key }, { cls: 'sm vp-play' });
      play.id = safe(`vp-play-${p.id}-${l.key}`); play.setAttribute('aria-label', own ? `Play "${l.line}" in ${p.label}` : `Play the Overseer tone for "${l.line}"`); play.disabled = play.disabled || !p.available;
      const words = el('span', 'vp-line-words'); words.append(el('span', 'vp-line-text', l.line)); if (!own) words.append(el('span', 'vp-line-source', 'Overseer tone'));
      li.append(play, words); list.append(li);
    }
    box.append(list, el('p', 'vp-note', 'Plays on this Mac. Previewing never turns Audio Mode on or changes the choice.'));
    return box;
  }
  function draw() {
    root.replaceChildren(); root.setAttribute('aria-busy', String(busy));
    root.append(el('h1', null, 'Voice pack'));
    root.append(el('p', 'vp-lead', 'The one voice Audio Mode speaks with. Choose a built-in pack or a pack folder on this Mac; only one is used at a time.'));
    if (state.error) { const e = el('p', 'vp-error', state.error); e.setAttribute('role', 'alert'); root.append(e); }
    const data = state.data; if (!data) { root.append(el('p', 'vp-note', state.connected ? 'Reading the voice packs…' : 'Not connected.')); return; }
    root.append(el('p', 'vp-audio', data.audioOn ? 'Audio Mode is on.' : 'Audio Mode is off. Choosing a pack does not turn it on.'));
    const group = el('div', 'vp-group'); group.id = 'vp-choices'; group.setAttribute('role', 'radiogroup'); group.setAttribute('aria-label', 'Voice pack');
    // Every row comes from the daemon, the built-in pack included: no pack is named in this page.
    const packs = data.packs || [];
    for (const p of packs.filter(p => p.builtin)) {
      // The default built-in is the first row; the other built-in shows the Mac voice it speaks in.
      const tags = p === packs[0] ? [tag('Default'), tag('Built in')] : [tag('Built in'), ...(p.voice ? [tag(p.voice, 'vp-voice')] : [])];
      // A built-in pack with lines of its own (one that speaks) previews them and chooses its Mac voice.
      const extra = (p.lines || []).length ? text => {
        text.append(lines(p));
        if (p.speaks) { const actions = el('div', 'vp-actions'); actions.append(button('Choose the Mac voice…', { action: 'macVoice', id: p.id }, { cls: 'sm ghost' })); text.append(actions); }
      } : undefined;
      group.append(choice({ id: p.id, name: p.label || p.name, tags, description: p.description, selected: !!p.selected, disabled: !p.available, extra }));
    }
    if (data.selected === 'folder') group.append(choice({ id: 'folder', name: 'A folder chosen earlier', tags: [tag('Local folder')], description: 'Chosen before voice packs had their own section. Add its folder here to keep using it.', selected: true }));
    for (const p of packs.filter(p => !p.builtin)) {
      const own = (p.lines || []).filter(l => l.covered !== false).length, partial = own > 0 && own < (p.lines || []).length;
      const tags = [...(p.voice ? [tag(p.voice, 'vp-voice')] : []), tag('Local folder'), ...(partial ? [tag(`${own} of ${p.lines.length} alerts`, 'vp-covers')] : []), ...(p.version ? [tag('v' + p.version)] : [])];
      group.append(choice({ id: p.id, name: p.label || p.name || p.id, tags, description: p.description, selected: !!p.selected, disabled: !p.available, extra: text => {
        // The folder is read as it is now. Only a folder that is gone or no longer a valid pack says so.
        if (!p.available) {
          const why = el('p', 'vp-note vp-unreadable', `Overseer can't read this pack's folder: ${p.reason || 'it cannot be read'}. ${p.selected ? 'Nothing plays until it can, or until you choose another voice.' : 'It can be chosen once its folder reads again.'}`);
          why.setAttribute('role', 'status'); text.append(why);
        } else text.append(lines(p));
        const actions = el('div', 'vp-actions');
        actions.append(button('Remove…', { action: 'remove', id: p.id }, { cls: 'sm ghost' }));
        text.append(actions);
      } }));
    }
    root.append(group);
    const add = el('div', 'vp-actions vp-add'); add.append(button('Add a pack folder…', { action: 'add' }, { primary: true })); root.append(add);
    root.append(el('p', 'vp-note', 'A pack folder holds an audio-pack.json with some or all of the twelve lines and describes itself: its name, its voice and what it is for. An alert it leaves out plays the Overseer tone. Overseer reads it where it is and never copies, caches or uploads its audio.'));
  }
  window.addEventListener('message', e => { if (e.data?.type !== 'voicePack') return; busy = false; state = e.data; draw(); });
  vscode.postMessage({ action: 'ready' });
})();
