// Views from checked JSON: an agent or Overseer describes a small piece of native UI as JSON in an
// ```overseer-ui block and Overseer draws it. Data, never code: no HTML, no scripts, no styles, no
// links. The contract is extension/media/genui.schema.json (JSON Schema), checked by the validator
// ajv compiles from it (media/vendor/genui-validate.js, extension/scripts/genui-schema.js); the few
// rules a schema cannot state (a row's cells against the columns, a bar's value against its max, a
// diagram's ids) are checked here. Every colour is a design token (genui.css); the drawing is DOM and
// SVG built element by element with text nodes, never markup.
// UMD: `require` in Node (the tests), `window.OverseerGenUI` in a webview.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./vendor/genui-validate.js'));
  else root.OverseerGenUI = factory(root.OverseerGenUIValidate);
})(typeof self !== 'undefined' ? self : this, function (schemaCheck) {
  const VERSION = 1;
  const MAX_BYTES = 64 * 1024;
  const BLOCKS = ['text', 'table', 'checklist', 'progress', 'chart', 'diagram'];

  // An instance path (`/blocks/0/edges/1/to`) as the owner reads it (`.blocks[0].edges[1].to`).
  const pathOf = pointer => pointer.split('/').slice(1).map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'))
    .map(p => (/^\d+$/.test(p) ? `[${p}]` : `.${p}`)).join('');
  const TYPES = { string: 'Must be text.', number: 'Must be a number.', boolean: 'Must be true or false.', array: 'Must be a list.', object: 'Must be an object.', null: 'Must be null.' };

  /** One schema error in plain words, at its path; null for the inner errors of a rule already said. */
  function words(e) {
    const at = pathOf(e.instancePath), p = e.params || {};
    switch (e.keyword) {
      case 'additionalProperties': return { path: `${at}.${p.additionalProperty}`, message: `Unknown field "${p.additionalProperty}".` };
      case 'required': return { path: at, message: `Missing "${p.missingProperty}".` };
      case 'type': return { path: at, message: TYPES[p.type] || 'Not the right kind of value.' };
      case 'const': return { path: at, message: `Must be ${JSON.stringify(p.allowedValue)}.` };
      case 'enum': return { path: at, message: `One of ${p.allowedValues.join(', ')}.` };
      case 'discriminator': return { path: `${at}.type`, message: `One of ${BLOCKS.join(', ')}.` };
      case 'minLength': return { path: at, message: 'Must not be empty.' };
      case 'maxLength': return { path: at, message: `Longer than ${p.limit} characters.` };
      case 'pattern': return { path: at, message: p.pattern === '\\S' ? 'Must not be empty.' : 'Letters, digits, - and _ only, up to 40.' };
      case 'minItems': return { path: at, message: `Needs at least ${p.limit}.` };
      case 'maxItems': return { path: at, message: `At most ${p.limit}.` };
      case 'additionalItems': return { path: at, message: 'A point is [x, y]: x text or a number, y a number.' };
      case 'minimum': return { path: at, message: `At least ${p.limit}.` };
      case 'exclusiveMinimum': return { path: at, message: `More than ${p.limit}.` };
      case 'anyOf': return { path: at, message: /\.rows\[\d+\]\[\d+\]$/.test(at) ? 'A cell is text, a number, true/false or null.' : 'A point is [x, y]: x text or a number, y a number.' };
      default: return { path: at, message: 'Not allowed here.' };
    }
  }

  /** The rules a schema cannot state, on a view that passed the schema. */
  function semantic(spec, err) {
    spec.blocks.forEach((b, i) => {
      const at = `.blocks[${i}]`;
      if (b.type === 'table') b.rows.forEach((r, j) => { if (r.length !== b.columns.length) err(`${at}.rows[${j}]`, `Has ${r.length} cell${r.length === 1 ? '' : 's'}; the table has ${b.columns.length} column${b.columns.length === 1 ? '' : 's'}.`); });
      if (b.type === 'progress') b.items.forEach((it, j) => { const max = it.max === undefined ? 100 : it.max; if (it.value > max) err(`${at}.items[${j}].value`, `Must be between 0 and ${max}.`); });
      if (b.type === 'diagram') {
        const ids = new Set();
        b.nodes.forEach((n, j) => { if (ids.has(n.id)) err(`${at}.nodes[${j}].id`, `"${n.id}" is used twice.`); ids.add(n.id); });
        (b.edges || []).forEach((e, j) => { for (const end of ['from', 'to']) if (!ids.has(e[end])) err(`${at}.edges[${j}].${end}`, `No node "${e[end]}".`); });
      }
    });
  }

  /** The JSON (text or a parsed value) checked against the schema: { ok, spec, errors: [{ path, message }] }. */
  function validate(input) {
    let spec = input;
    if (typeof input === 'string') {
      if (input.length > MAX_BYTES) return { ok: false, errors: [{ path: '', message: `The JSON is larger than ${MAX_BYTES / 1024} KB.` }] };
      try { spec = JSON.parse(input); } catch (e) { return { ok: false, errors: [{ path: '', message: `Not valid JSON: ${e.message}` }] }; }
    }
    if (typeof schemaCheck !== 'function') return { ok: false, errors: [{ path: '', message: 'The view checker is not loaded.' }] };
    const errors = [], seen = new Set();
    const err = (path, message) => { const key = path + '\0' + message; if (!seen.has(key) && errors.length < 50) { seen.add(key); errors.push({ path, message }); } };
    if (!schemaCheck(spec)) {
      const raw = schemaCheck.errors || [];
      // A block whose `type` is not one of the six fails both the type list and the discriminator:
      // said once. An alternative's own errors (a cell, a point) are said by its anyOf.
      const typed = new Set(raw.filter(e => e.keyword === 'enum' && /\/type$/.test(e.instancePath)).map(e => e.instancePath.replace(/\/type$/, '')));
      for (const e of raw) {
        if (/\/anyOf\/\d+\//.test(e.schemaPath)) continue;
        if (e.keyword === 'discriminator' && typed.has(e.instancePath)) continue;
        if (e.keyword === 'oneOf' || e.keyword === 'if') continue;
        const w = words(e); err(w.path, w.message);
      }
      return { ok: false, errors: errors.length ? errors : [{ path: '', message: 'Does not match the view schema.' }] };
    }
    semantic(spec, err);
    return errors.length ? { ok: false, errors } : { ok: true, spec, errors };
  }

  // ---- Drawing (webview only) ----
  const SVG = 'http://www.w3.org/2000/svg';
  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = String(text); return e; }
  function s(tag, attrs, text) { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v)); if (text !== undefined) e.textContent = String(text); return e; }
  const fmt = n => (Math.abs(n) >= 1000 ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(Math.round(n * 100) / 100));

  /** A validated spec as an element (call `validate` first). */
  function render(spec) {
    const box = h('div', 'genui'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', spec.title || 'Generated view');
    if (spec.title) box.append(h('div', 'genui-title', spec.title));
    for (const b of spec.blocks) {
      const part = h('section', `genui-block genui-${b.type}`);
      if (b.title) part.append(h('div', 'genui-block-title', b.title));
      part.append(({ text, table, checklist, progress, chart, diagram })[b.type](b));
      box.append(part);
    }
    return box;
  }
  function text(b) { return h('p', 'genui-text', b.text); }
  function table(b) {
    const wrap = h('div', 'genui-table-wrap'), t = h('table', 'genui-table'), head = h('tr');
    for (const c of b.columns) head.append(h('th', null, c));
    const thead = h('thead'); thead.append(head); const tbody = h('tbody');
    for (const r of b.rows) { const tr = h('tr'); for (const c of r) { const td = h('td', typeof c === 'number' ? 'num' : null, c === null ? '—' : typeof c === 'boolean' ? (c ? 'Yes' : 'No') : c); tr.append(td); } tbody.append(tr); }
    t.append(thead, tbody); wrap.append(t); return wrap;
  }
  function checklist(b) {
    const ul = h('ul', 'genui-checklist');
    const done = b.items.filter(i => i.done).length;
    for (const it of b.items) { const li = h('li', it.done ? 'done' : 'open'); li.append(h('span', 'genui-check'), h('span', 'genui-check-text', it.text)); li.setAttribute('aria-label', `${it.text}: ${it.done ? 'done' : 'not done'}`); ul.append(li); }
    const wrap = h('div'); wrap.append(h('div', 'genui-count', `${done} of ${b.items.length} done`), ul); return wrap;
  }
  function progress(b) {
    const wrap = h('div', 'genui-progress');
    for (const it of b.items) {
      const max = it.max === undefined ? 100 : it.max, pct = Math.round(it.value * 100 / max);
      const row = h('div', 'genui-bar-row'), bar = h('div', 'genui-bar'), fill = h('div', `genui-fill tone-${it.tone || 'running'}`);
      fill.style.width = `${pct}%`; bar.append(fill);
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(max)); bar.setAttribute('aria-valuenow', String(it.value)); bar.setAttribute('aria-label', it.label);
      row.append(h('span', 'genui-bar-label', it.label), bar, h('span', 'genui-bar-value', it.max === undefined ? `${pct}%` : `${fmt(it.value)} / ${fmt(max)}`));
      wrap.append(row);
    }
    return wrap;
  }
  function chart(b) {
    const W = 560, H = 220, L = 44, R = 12, T = 12, B = 34;
    const xs = []; for (const se of b.series) for (const [x] of se.points) if (!xs.includes(x)) xs.push(x);
    const ys = b.series.flatMap(se => se.points.map(p => p[1]));
    let lo = Math.min(0, ...ys), hi = Math.max(0, ...ys); if (hi === lo) hi = lo + 1;
    const step = niceStep((hi - lo) / 4); hi = Math.ceil(hi / step) * step; lo = Math.floor(lo / step) * step;
    const sy = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
    const band = (W - L - R) / Math.max(1, xs.length), sx = x => L + band * (xs.indexOf(x) + 0.5);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'genui-chart-svg', role: 'img', 'aria-label': `${b.kind === 'bar' ? 'Bar' : 'Line'} chart${b.title ? ': ' + b.title : ''}` });
    for (let v = lo; v <= hi + step / 2; v += step) { svg.append(s('line', { x1: L, x2: W - R, y1: sy(v), y2: sy(v), class: v === 0 ? 'genui-axis' : 'genui-grid' })); svg.append(s('text', { x: L - 6, y: sy(v) + 4, class: 'genui-tick', 'text-anchor': 'end' }, fmt(v))); }
    const every = Math.ceil(xs.length / 10);
    xs.forEach((x, i) => { if (i % every === 0) svg.append(s('text', { x: sx(x), y: H - B + 16, class: 'genui-tick', 'text-anchor': 'middle' }, String(x).slice(0, 14))); });
    b.series.forEach((se, k) => {
      if (b.kind === 'bar') {
        const w = Math.max(2, (band * 0.7) / b.series.length);
        for (const [x, y] of se.points) { const x0 = sx(x) - (band * 0.7) / 2 + k * w; const r = s('rect', { x: x0, y: Math.min(sy(y), sy(0)), width: w - 1, height: Math.max(1, Math.abs(sy(y) - sy(0))), rx: 2, class: `genui-series s${k}` }); r.append(s('title', {}, `${se.name} · ${x}: ${fmt(y)}`)); svg.append(r); }
      } else {
        const pts = se.points.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ');
        svg.append(s('polyline', { points: pts, class: `genui-line s${k}`, fill: 'none' }));
        for (const [x, y] of se.points) { const c = s('circle', { cx: sx(x), cy: sy(y), r: 3, class: `genui-dot s${k}` }); c.append(s('title', {}, `${se.name} · ${x}: ${fmt(y)}`)); svg.append(c); }
      }
    });
    const wrap = h('div', 'genui-chart'); wrap.append(svg);
    const legend = h('div', 'genui-legend');
    b.series.forEach((se, k) => { const i = h('span', 'genui-legend-item'); i.append(h('span', `genui-swatch s${k}`), document.createTextNode(se.name)); legend.append(i); });
    if (b.y || b.x) legend.append(h('span', 'genui-axes', [b.y, b.x].filter(Boolean).join(' by ')));
    wrap.append(legend);
    return wrap;
  }
  function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw || 1))); const n = raw / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; }
  /** Boxes in layers by longest path from the sources (cycles broken at the edge that closes them), arrows between. */
  function diagram(b) {
    const edges = (b.edges || []).filter(e => e.from !== e.to);
    // Back edges (found by a depth-first walk in the order the nodes are listed) close cycles: they
    // are drawn but do not push a node down a layer.
    const out = new Map(b.nodes.map(n => [n.id, []])); for (const e of edges) out.get(e.from).push(e);
    const state = new Map(), forward = new Set();
    const walk = id => { state.set(id, 1); for (const e of out.get(id)) { const st = state.get(e.to); if (st === undefined) { forward.add(e); walk(e.to); } else if (st === 2) forward.add(e); } state.set(id, 2); };
    for (const n of b.nodes) if (!state.has(n.id)) walk(n.id);
    const layer = new Map(b.nodes.map(n => [n.id, 0]));
    for (let pass = 0; pass < b.nodes.length; pass++) {
      let moved = false;
      for (const e of forward) if (layer.get(e.to) < layer.get(e.from) + 1) { layer.set(e.to, layer.get(e.from) + 1); moved = true; }
      if (!moved) break;
    }
    const layers = []; for (const n of b.nodes) (layers[layer.get(n.id)] ||= []).push(n);
    const right = b.direction === 'right';
    const NW = 150, NH = 40, GAP_A = right ? 70 : 56, GAP_B = 24;
    const across = Math.max(...layers.map(l => (l || []).length));
    const pos = new Map();
    layers.forEach((l, i) => (l || []).forEach((n, j) => {
      const offset = (across - l.length) * (NW + GAP_B) / 2;
      const a = i * ((right ? NW : NH) + GAP_A), c = offset + j * ((right ? NH : NW) + GAP_B);
      pos.set(n.id, right ? { x: a, y: c } : { x: c, y: a });
    }));
    const W = Math.max(...[...pos.values()].map(p => p.x)) + NW + 2, H = Math.max(...[...pos.values()].map(p => p.y)) + NH + 2;
    const svg = s('svg', { viewBox: `-1 -1 ${W + 2} ${H + 2}`, class: 'genui-diagram-svg', role: 'img', 'aria-label': `Diagram: ${b.nodes.map(n => n.label).join(', ')}` });
    svg.style.maxWidth = `${W + 2}px`; // CSSOM, which the webviews' style-src allows (no inline style attribute)
    const defs = s('defs'); const m = s('marker', { id: 'genui-arrow-' + Math.random().toString(36).slice(2, 8), viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    m.append(s('path', { d: 'M0,0 L10,5 L0,10 z', class: 'genui-arrowhead' })); defs.append(m); svg.append(defs);
    for (const e of edges) {
      const a = pos.get(e.from), z = pos.get(e.to);
      const [x1, y1, x2, y2] = right ? [a.x + NW, a.y + NH / 2, z.x, z.y + NH / 2] : [a.x + NW / 2, a.y + NH, z.x + NW / 2, z.y];
      const back = right ? x2 <= x1 : y2 <= y1;
      const d = back ? (right ? `M${x1},${y1} C${x1 + 40},${y1 - 60} ${x2 - 40},${y2 - 60} ${x2},${y2}` : `M${x1},${y1} C${x1 + 70},${y1 + 40} ${x2 + 70},${y2 - 40} ${x2},${y2}`)
        : right ? `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`;
      svg.append(s('path', { d, class: 'genui-edge', fill: 'none', 'marker-end': `url(#${m.id})` }));
      if (e.label) svg.append(s('text', { x: (x1 + x2) / 2 + (right ? 0 : 6), y: (y1 + y2) / 2 - (right ? 6 : 0), class: 'genui-edge-label', 'text-anchor': right ? 'middle' : 'start' }, e.label));
    }
    for (const n of b.nodes) {
      const p = pos.get(n.id), g = s('g', { class: `genui-node tone-${n.tone || 'neutral'}` });
      g.append(s('rect', { x: p.x, y: p.y, width: NW, height: NH, rx: 8 }));
      g.append(s('text', { x: p.x + NW / 2, y: p.y + NH / 2 + 4, 'text-anchor': 'middle' }, n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label));
      if (n.label.length > 22) g.append(s('title', {}, n.label));
      svg.append(g);
    }
    const wrap = h('div', 'genui-diagram'); wrap.append(svg); return wrap;
  }

  /** A sample with every block, for the editor and the tests. */
  const SAMPLE = {
    overseer_ui: 1,
    title: 'Session refresh: where it stands',
    blocks: [
      { type: 'diagram', title: 'How a refresh flows now', direction: 'right', nodes: [
        { id: 'tabs', label: 'Three tabs expire' }, { id: 'coord', label: 'Refresh coordinator', tone: 'running' },
        { id: 'api', label: 'Token endpoint' }, { id: 'done', label: 'Every tab signed in', tone: 'done' }],
        edges: [{ from: 'tabs', to: 'coord', label: 'ask' }, { from: 'coord', to: 'api', label: 'once' }, { from: 'api', to: 'done' }] },
      { type: 'table', title: 'Before and after', columns: ['Case', 'Before', 'After'], rows: [['3 tabs expire together', '3 calls', '1 call'], ['Refresh fails', 'stuck spinner', 'one error'], ['Offline', 'retries forever', 'waits, then once']] },
      { type: 'chart', title: 'Refresh calls per hour', kind: 'bar', x: 'hour', y: 'calls', series: [{ name: 'Before', points: [['9:00', 42], ['10:00', 51], ['11:00', 47], ['12:00', 60]] }, { name: 'After', points: [['9:00', 14], ['10:00', 17], ['11:00', 15], ['12:00', 20]] }] },
      { type: 'progress', title: 'Work', items: [{ label: 'Tests', value: 18, max: 20, tone: 'done' }, { label: 'Docs', value: 40, tone: 'waiting' }] },
      { type: 'checklist', title: 'Left to do', items: [{ text: 'Coordinator', done: true }, { text: 'Route every tab', done: true }, { text: 'Offline retry', done: false }] },
    ],
  };

  return { VERSION, MAX_BYTES, validate, render, SAMPLE, LANG: 'overseer-ui' };
});
