// The view editor: JSON on the left, the drawn view on the right, problems by path below.
(function () {
  const ui = window.OverseerUI, G = window.OverseerGenUI, el = ui.el;
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('genui-editor');
  const head = el('header', 'genui-ed-head');
  head.append(ui.icon('symbol-structure', 'sm'), el('h1', null, 'View editor'), el('span', 'genui-ed-sub', 'JSON checked against the view schema, drawn natively: no HTML, no scripts.'));
  const sample = el('button', 'btn sm', 'Sample'); sample.type = 'button'; sample.id = 'genui-sample';
  const copy = el('button', 'btn sm', 'Copy JSON'); copy.type = 'button'; copy.id = 'genui-copy';
  const tools = el('div', 'genui-ed-tools'); tools.append(sample, copy); head.append(tools);
  const src = el('textarea', 'genui-ed-src'); src.id = 'genui-json'; src.spellcheck = false; src.setAttribute('aria-label', 'View JSON');
  const status = el('div', 'genui-ed-status'); status.id = 'genui-status'; status.setAttribute('role', 'status');
  const problems = el('ul', 'genui-ed-problems'); problems.id = 'genui-problems';
  const left = el('section', 'genui-ed-left'); left.append(src, status, problems);
  const preview = el('section', 'genui-ed-preview'); preview.id = 'genui-preview'; preview.setAttribute('aria-label', 'Preview');
  const body = el('div', 'genui-ed-body'); body.append(left, preview);
  root.append(head, body);
  let last;
  const draw = () => {
    const r = G.validate(src.value);
    problems.replaceChildren(...r.errors.map(e => { const li = el('li'); li.append(el('code', null, e.path || '(top)'), el('span', null, ' ' + e.message)); return li; }));
    status.className = 'genui-ed-status ' + (r.ok ? 'ok' : 'bad');
    status.replaceChildren(ui.icon(r.ok ? 'pass-filled' : 'error', 'sm'), el('span', null, r.ok ? 'Valid: drawn on the right' : `${r.errors.length} problem${r.errors.length === 1 ? '' : 's'}: the last valid view stays on the right`));
    if (r.ok) { last = r.spec; preview.replaceChildren(G.render(r.spec)); }
    else if (!last) preview.replaceChildren(el('p', 'genui-ed-empty', 'Nothing to draw yet.'));
    preview.dataset.valid = String(r.ok);
  };
  let timer; src.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(draw, 150); });
  src.addEventListener('keydown', e => { if (e.key === 'Tab') { e.preventDefault(); const at = src.selectionStart; src.setRangeText('  ', at, src.selectionEnd, 'end'); src.dispatchEvent(new Event('input')); } });
  const load = text => { src.value = text; last = undefined; draw(); };
  sample.addEventListener('click', () => load(JSON.stringify(G.SAMPLE, null, 2)));
  copy.addEventListener('click', () => vscode.postMessage({ type: 'copy', text: src.value }));
  window.addEventListener('message', e => { if (e.data?.type === 'load') { let t = String(e.data.text || ''); try { t = JSON.stringify(JSON.parse(t), null, 2); } catch {} load(t); } });
  load(JSON.stringify(G.SAMPLE, null, 2));
  vscode.postMessage({ type: 'ready' });
})();
