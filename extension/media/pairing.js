// The Phone Access window (AC-116, AC-117, AC-119, AC-307): whether phones can connect, phones
// asking for their Tailscale address to be allowed, Pair a Phone (the pairing code as a QR code
// and as text, the time it still works, what to do on the phone) and the paired phones with their
// details, scope, Rename and Revoke. The extension sends the state; this page draws it. The QR
// code's modules come from the extension (made on this Mac) as SVG path data. Theme tokens only.
(function () {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';
  const main = document.querySelector('main');
  let state = { phase: 'loading' };
  let access = null, mac = '';
  let clock;
  let editing = null; // { id, input } while a phone is being renamed: the list is not redrawn under it

  const pad = n => String(n).padStart(2, '0');
  const left = () => Math.max(0, Math.ceil(((state.expiresAt || 0) - Date.now()) / 1000));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const icon = (name, cls = '') => { const i = el('span', `codicon codicon-${name} ${cls}`.trim()); i.setAttribute('aria-hidden', 'true'); return i; };

  // ---------------------------------------------------------------- pairing
  function drawCode() {
    const qr = $('qr');
    qr.replaceChildren();
    if (state.qr) {
      const svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('viewBox', `0 0 ${state.qr.side} ${state.qr.side}`);
      svg.setAttribute('shape-rendering', 'crispEdges');
      svg.setAttribute('aria-hidden', 'true');
      svg.dataset.side = String(state.qr.side); svg.dataset.quiet = String(state.qr.quiet);
      const paper = document.createElementNS(SVG, 'rect');
      paper.setAttribute('class', 'qr-paper'); paper.setAttribute('width', String(state.qr.side)); paper.setAttribute('height', String(state.qr.side));
      const ink = document.createElementNS(SVG, 'path');
      ink.setAttribute('class', 'qr-ink'); ink.setAttribute('d', state.qr.d);
      svg.append(paper, ink);
      qr.append(svg);
    }
    const code = $('code');
    code.replaceChildren();
    // Groups of four for the eye; the text itself is the code, character for character.
    for (const group of state.groups || []) { const s = el('span', 'group', group); code.append(s); }
  }

  function tick() {
    const s = left();
    $('left').textContent = state.phase === 'open' ? `Works once, for ${Math.floor(s / 60)}:${pad(s % 60)} more.` : '';
    if (state.phase !== 'open' || s <= 0) { clearInterval(clock); clock = undefined; }
  }

  function render() {
    const phase = state.phase;
    main.dataset.phase = phase;
    if (state.mac) mac = state.mac;
    $('mac').textContent = mac ? `With ${mac}` : '';
    const open = phase === 'open';
    const idle = phase === 'idle';
    $('idle').hidden = !idle;
    $('open').hidden = !open;
    $('typed').hidden = !open;
    $('over').hidden = open || idle || phase === 'loading';
    if (open) drawCode();
    else { $('qr').replaceChildren(); $('code').replaceChildren(); }
    $('over-text').textContent = state.text || '';
    // While the owner decides there is nothing to choose here; after that a new code is one click.
    $('new').hidden = phase === 'waiting';
    $('new').textContent = phase === 'paired' ? 'Pair Another Phone' : 'New code';
    $('new').className = phase === 'paired' ? 'btn' : 'btn primary';
    $('done').hidden = phase !== 'paired';
    $('done').className = phase === 'paired' ? 'btn primary' : 'btn';
    $('copy-label').textContent = 'Copy';
    $('pair').disabled = false;
    clearInterval(clock); clock = undefined;
    if (open) { clock = setInterval(tick, 500); }
    tick();
    renderPairButton();
    document.body.dataset.ready = '1';
  }

  // Off: the button says it turns phone access on first. Waiting for Tailscale: no code can be made.
  function renderPairButton() {
    const s = access?.state;
    $('pair').textContent = s === 'off' ? 'Turn On and Pair' : 'Pair a Phone';
    $('pair').disabled = s === 'waiting' || s === 'unavailable' || s === 'loading';
    $('idle-text').textContent = s === 'waiting' ? 'A code can be made once Tailscale is connected on this Mac.'
      : s === 'off' ? 'Phone access is off. Pairing turns it on, then shows a code to scan or type on the phone.'
        : 'Show a code to scan or type on the phone. Each code works once.';
  }

  // ---------------------------------------------------------------- access and address requests
  function renderAccess() {
    const a = access;
    const box = $('access');
    box.dataset.state = a.state;
    $('access-title').textContent = `Phone access: ${a.title}`;
    $('access-detail').textContent = a.detail;
    $('access-detail').hidden = !a.detail;
    const toggle = $('access-toggle');
    toggle.hidden = !a.toggle;
    toggle.disabled = false;
    toggle.textContent = a.toggle === 'on' ? 'Turn On' : 'Turn Off';
    toggle.className = a.toggle === 'on' ? 'btn primary' : 'btn';

    const requests = $('requests');
    requests.replaceChildren();
    requests.hidden = !a.requests.length;
    for (const r of a.requests) {
      const row = el('div', 'request card');
      row.dataset.request = r.request;
      const text = el('div', 'request-text');
      text.append(el('p', 'request-title', `${r.address} is asking to connect over Tailscale`), el('p', 'request-detail', 'Check that this matches your phone’s Tailscale IP. The phone still has to be paired.'));
      const allow = el('button', 'btn primary', 'Allow this address');
      allow.type = 'button';
      allow.dataset.action = 'allow';
      allow.setAttribute('aria-label', `Allow ${r.address}`);
      allow.addEventListener('click', () => { allow.disabled = true; vscode.postMessage({ type: 'allow', request: r.request }); });
      row.append(icon('shield'), text, allow);
      requests.append(row);
    }
    renderPairButton();
    renderDevices();
  }

  // ---------------------------------------------------------------- the Devices list
  function scopeControl(d) {
    const group = el('div', 'scope');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', `Scope of ${d.name}`);
    for (const [value, label] of [['full', 'Full control'], ['watch', 'Watch only']]) {
      const b = el('button', 'scope-option', label);
      b.type = 'button';
      b.dataset.scope = value;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(d.scope === value));
      b.addEventListener('click', () => {
        if (d.scope === value) return;
        for (const o of group.children) o.setAttribute('aria-checked', String(o === b));
        vscode.postMessage({ type: 'scope', id: d.id, scope: value });
      });
      group.append(b);
    }
    return group;
  }

  function startRename(card, d) {
    if (editing) return;
    const name = card.querySelector('.device-name');
    const input = el('input', 'rename-input');
    input.type = 'text'; input.value = d.name; input.maxLength = 60;
    input.setAttribute('aria-label', `New name for ${d.name}`);
    const hint = el('p', 'rename-hint', 'Enter to save, Escape to cancel.');
    name.replaceWith(input);
    card.querySelector('.device-sub').after(hint);
    card.dataset.renaming = '1';
    editing = { id: d.id, input };
    const finish = save => {
      if (!editing || editing.input !== input) return;
      const value = input.value.trim();
      if (save && (!value || value.length > 60)) { input.setAttribute('aria-invalid', 'true'); hint.textContent = value ? 'At most 60 characters.' : 'A phone needs a name.'; input.focus(); return; }
      editing = null;
      if (save && value !== d.name) vscode.postMessage({ type: 'rename', id: d.id, name: value });
      renderDevices();
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
    input.addEventListener('blur', () => setTimeout(() => finish(true), 0));
    input.focus(); input.select();
  }

  function deviceCard(d) {
    const card = el('li', 'device card');
    card.dataset.deviceId = d.id;
    card.dataset.connected = d.connected ? '1' : '0';
    card.setAttribute('aria-label', d.aria);
    const head = el('div', 'device-head');
    const ic = el('span', 'device-icon');
    ic.append(icon('device-mobile'));
    const who = el('div', 'device-who');
    const sub = el('p', 'device-sub');
    const dot = el('span', 'presence-dot'); dot.setAttribute('aria-hidden', 'true');
    sub.append(dot, el('span', 'presence', d.presence), el('span', 'sep', ' · '), el('span', 'platform', d.platform));
    who.append(el('p', 'device-name', d.name), sub);
    head.append(ic, who, scopeControl(d));
    const details = el('dl', 'details');
    for (const [k, v] of d.details) {
      const row = el('div', 'detail');
      row.dataset.detail = k;
      row.append(el('dt', '', k), el('dd', k === 'Key' ? 'mono' : '', v));
      details.append(row);
    }
    const actions = el('div', 'device-actions');
    const rename = el('button', 'btn sm', '');
    rename.type = 'button'; rename.dataset.action = 'rename';
    rename.append(icon('edit', 'sm'), el('span', '', 'Rename…'));
    rename.setAttribute('aria-label', `Rename ${d.name}…`);
    rename.addEventListener('click', () => startRename(card, d));
    const revoke = el('button', 'btn sm danger', '');
    revoke.type = 'button'; revoke.dataset.action = 'revoke';
    revoke.append(icon('circle-slash', 'sm'), el('span', '', 'Revoke…'));
    revoke.setAttribute('aria-label', `Revoke ${d.name}…`);
    revoke.addEventListener('click', () => vscode.postMessage({ type: 'revoke', id: d.id }));
    actions.append(rename, revoke);
    card.append(head, details, actions);
    return card;
  }

  function renderDevices() {
    if (!access) return;
    // A rename in progress keeps its field; the newest list is drawn when it ends.
    if (editing) { if (access.devices.some(d => d.id === editing.id)) return; editing = null; }
    const list = $('device-list');
    const n = access.devices.length;
    $('devices-count').textContent = n ? String(n) : '';
    $('devices-empty').hidden = n > 0 || access.state === 'unavailable' || access.state === 'loading';
    list.replaceChildren(...access.devices.map(deviceCard));
    document.body.dataset.devices = String(n);
  }

  // ---------------------------------------------------------------- wiring
  $('copy').addEventListener('click', () => vscode.postMessage({ type: 'copy' }));
  $('new').addEventListener('click', () => { $('new').disabled = true; vscode.postMessage({ type: 'new' }); });
  $('pair').addEventListener('click', () => { $('pair').disabled = true; vscode.postMessage({ type: 'new' }); });
  $('done').addEventListener('click', () => vscode.postMessage({ type: 'done' }));
  $('access-toggle').addEventListener('click', () => { $('access-toggle').disabled = true; vscode.postMessage({ type: 'access', on: access?.toggle === 'on' }); });
  // Clicking the code selects all of it, ready to copy.
  $('code').addEventListener('click', () => { const r = document.createRange(); r.selectNodeContents($('code')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); });

  window.addEventListener('message', event => {
    const m = event.data;
    if (m?.type === 'state') { state = m.state || { phase: 'loading' }; $('new').disabled = false; render(); }
    else if (m?.type === 'access') { access = m.access; if (m.mac) { mac = m.mac; $('mac').textContent = `With ${mac}`; } renderAccess(); }
    else if (m?.type === 'copied') { $('copy-label').textContent = 'Copied'; setTimeout(() => { $('copy-label').textContent = 'Copy'; }, 1500); }
  });
  vscode.postMessage({ type: 'ready' });
})();
