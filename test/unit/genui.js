// Views from checked JSON: every view is checked against extension/media/genui.schema.json by the
// validator ajv compiles from it (which must match the schema: no drift), then the rules a schema
// cannot state; a failure is said in plain words at its path. Drawing builds elements and text nodes
// only: whatever a view's text says (markup, script, a link) is shown as text, and every colour is a
// class drawn from design tokens.
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.join(__dirname, '../..');
const G = require('../../extension/media/genui.js');

// The committed validator is exactly what the schema compiles to.
const drift = cp.spawnSync(process.execPath, [path.join(root, 'extension/scripts/genui-schema.js'), '--check'], { encoding: 'utf8' });
assert.equal(drift.status, 0, drift.stdout + drift.stderr);

assert.equal(G.validate(G.SAMPLE).ok, true, JSON.stringify(G.validate(G.SAMPLE).errors));
assert.equal(G.validate(JSON.stringify(G.SAMPLE)).ok, true, 'JSON text is parsed first');
const bad = (spec, where, message) => {
  const r = G.validate(spec);
  assert.equal(r.ok, false, `${where} should fail`);
  assert.ok(r.errors.some(e => e.path === where && e.message === message), `${where} ${message}: ${JSON.stringify(r.errors)}`);
};
const one = block => ({ overseer_ui: 1, blocks: [block] });
bad('{nope', '', `Not valid JSON: ${(() => { try { JSON.parse('{nope'); } catch (e) { return e.message; } })()}`);
bad('"' + 'x'.repeat(G.MAX_BYTES) + '"', '', 'The JSON is larger than 64 KB.');
bad({ overseer_ui: 2, blocks: [{ type: 'text', text: 'x' }] }, '.overseer_ui', 'Must be 1.');
bad({ overseer_ui: 1, blocks: [] }, '.blocks', 'Needs at least 1.');
bad({ overseer_ui: 1, blocks: Array.from({ length: 13 }, () => ({ type: 'text', text: 'x' })) }, '.blocks', 'At most 12.');
// Nothing but data: no field for markup, scripts, styles or links, and no block that holds them.
bad({ overseer_ui: 1, blocks: [{ type: 'text', text: 'x' }], script: 'alert(1)' }, '.script', 'Unknown field "script".');
bad(one({ type: 'html', html: '<b>x</b>' }), '.blocks[0].type', 'One of text, table, checklist, progress, chart, diagram.');
bad(one({ type: 'text', text: 'x', style: 'color:red' }), '.blocks[0].style', 'Unknown field "style".');
bad(one({ type: 'text', text: 'x', href: 'https://example.invalid' }), '.blocks[0].href', 'Unknown field "href".');
bad(one({ type: 'diagram', nodes: [{ id: 'a', label: 'A', color: '#ff0000' }] }), '.blocks[0].nodes[0].color', 'Unknown field "color".');
bad(one({ type: 'progress', items: [{ label: 'x', value: 1, tone: '#ff0000' }] }), '.blocks[0].items[0].tone', 'One of neutral, running, done, waiting, failed.');
bad(one({ type: 'text', text: '   ' }), '.blocks[0].text', 'Must not be empty.');
bad(one({ type: 'text', text: 'x'.repeat(2001) }), '.blocks[0].text', 'Longer than 2000 characters.');
bad(one({ type: 'text' }), '.blocks[0]', 'Missing "text".');
bad(one({ type: 'table', columns: ['a', 'b'], rows: [['x']] }), '.blocks[0].rows[0]', 'Has 1 cell; the table has 2 columns.');
bad(one({ type: 'table', columns: ['a'], rows: [[{ nested: 1 }]] }), '.blocks[0].rows[0][0]', 'A cell is text, a number, true/false or null.');
bad(one({ type: 'checklist', items: [{ text: 'x', done: 'yes' }] }), '.blocks[0].items[0].done', 'Must be true or false.');
bad(one({ type: 'progress', items: [{ label: 'x', value: 120 }] }), '.blocks[0].items[0].value', 'Must be between 0 and 100.');
bad(one({ type: 'progress', items: [{ label: 'x', value: -1 }] }), '.blocks[0].items[0].value', 'At least 0.');
bad(one({ type: 'progress', items: [{ label: 'x', value: 1, max: 0 }] }), '.blocks[0].items[0].max', 'More than 0.');
bad(one({ type: 'chart', kind: 'pie', series: [{ name: 's', points: [[1, 2]] }] }), '.blocks[0].kind', 'One of bar, line.');
bad(one({ type: 'chart', kind: 'bar', series: [{ name: 's', points: [[1, 'two']] }] }), '.blocks[0].series[0].points[0][1]', 'Must be a number.');
bad(one({ type: 'chart', kind: 'bar', series: [{ name: 's', points: [[{}, 2]] }] }), '.blocks[0].series[0].points[0][0]', 'A point is [x, y]: x text or a number, y a number.');
bad(one({ type: 'chart', kind: 'bar', series: [{ name: 's', points: [[1, 2, 3]] }] }), '.blocks[0].series[0].points[0]', 'At most 2.');
bad(one({ type: 'diagram', nodes: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }), '.blocks[0].nodes[1].id', '"a" is used twice.');
bad(one({ type: 'diagram', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'z' }] }), '.blocks[0].edges[0].to', 'No node "z".');
bad(one({ type: 'diagram', nodes: [{ id: 'bad id!', label: 'A' }] }), '.blocks[0].nodes[0].id', 'Letters, digits, - and _ only, up to 40.');

// Only the view data from a recorded Codex reply is needed to test this schema.
const written = fs.readFileSync(path.join(root, 'fixtures/transcripts/session-refresh-view.json'), 'utf8');
const checked = G.validate(written);
assert.equal(checked.ok, true, JSON.stringify(checked.errors));

// Drawing: elements and text nodes only, whatever the text says; colours are classes.
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const dom = new JSDOM('<main></main>');
global.document = dom.window.document;
const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script> https://example.invalid';
const spec = { overseer_ui: 1, title: hostile, blocks: [
  { type: 'text', text: hostile },
  { type: 'table', columns: [hostile], rows: [[hostile]] },
  { type: 'checklist', items: [{ text: hostile, done: true }] },
  { type: 'progress', items: [{ label: hostile, value: 3, max: 4, tone: 'done' }] },
  { type: 'chart', kind: 'line', series: [{ name: hostile, points: [['a', 1], ['b', 2]] }] },
  { type: 'diagram', nodes: [{ id: 'a', label: 'x<b>y</b>' }, { id: 'b', label: 'B', tone: 'failed' }], edges: [{ from: 'a', to: 'b', label: '<i>e</i>' }] },
] };
assert.equal(G.validate(spec).ok, true, JSON.stringify(G.validate(spec).errors));
const drawn = G.render(spec);
document.querySelector('main').append(drawn);
assert.equal(drawn.querySelectorAll('img, script, iframe, a, b, i, style, link, object, embed, foreignObject').length, 0, 'no element from the text');
for (const e of drawn.querySelectorAll('*')) {
  for (const a of e.getAttributeNames()) {
    assert.ok(!/^on/i.test(a) && !['href', 'xlink:href', 'src'].includes(a), `attribute ${a} on ${e.tagName}`);
    // The only style is a size the drawing computes (a bar's width, a diagram's width), never text.
    if (a === 'style') assert.match(e.getAttribute(a), /^(max-)?width: \d+(\.\d+)?(px|%);$/, `style on ${e.tagName}`);
    assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(e.getAttribute(a)), `a colour in ${a} on ${e.tagName}: ${e.getAttribute(a)}`);
  }
}
assert.ok(drawn.textContent.includes('<script>alert(2)</script>'), 'the text is shown as text');
// The style sheet: every colour is a design token.
const css = fs.readFileSync(path.join(root, 'extension/media/genui.css'), 'utf8');
assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/gi) || [], [], 'genui.css uses tokens (var(--ov-…)) only');
console.log('genui: schema, drift, recorded view and drawing checks passed');
