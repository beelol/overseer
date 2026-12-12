// Overseer's reply while it is written, as Home draws it: the words that come within one frame are
// drawn once, nothing is drawn while no frame is (a page that is not shown), and a draw parses only
// the blocks that changed, with the same result as rendering the whole text.
// Run: node test/unit/streaming-reply-render.js
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const REPLY = [
  '# Where the three agents are',
  '',
  'Two agents are **working** and one _waits for you_. The details, from `overseer status`:',
  '',
  '- API tests: running the suite',
  '- Frontend fixer: editing `src/cart/CartSummary.tsx`',
  '  - then the snapshot tests',
  '',
  '1. First the routes',
  '',
  '2. Then the handlers',
  '',
  '```js',
  'export function total(items) {',
  '  return items.reduce((sum, item) => sum + item.price, 0);',
  '}',
  '```',
  '',
  '| Agent | State |',
  '| --- | --- |',
  '| API tests | working |',
  '',
  '> The checkout agent asked a question.',
  '',
  'Its log is at /Users/mira/projects/shop-api/worktrees/checkout-flow/logs/2026-12-09-checkout-agent.log now.',
  '',
  'Setext heading',
  '--------------',
  '',
  '- [ ] read the [guide][g] and the [site](https://shop.example/docs)',
  '',
  '[g]: https://shop.example/guide',
  '',
  'That is all for now.',
].join('\n');

function page(body) {
  const dom = new JSDOM(body, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of ['vendor/marked.umd.js', 'vendor/purify.min.js', 'vendor/highlight.min.js', 'ui.js', 'plain-words.js', 'markdown.js']) w.eval(media(name));
  return w;
}

(async () => {
  // ---------- Home: the words of one frame are drawn once; no frame, no draw.
  {
    const w = page('<body><main id="host"></main></body>');
    const frames = [];
    w.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
    w.cancelAnimationFrame = id => { frames[id - 1] = undefined; };
    const frame = () => { for (const fn of frames.splice(0)) if (fn) fn(); };
    w.eval(media('home.js'));
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post() {}, getState: () => ({ runs: [], attention: [] }) });
    const words = () => w.document.querySelector('.home-msg.streaming .home-text')?.textContent.trim();

    // Every Markdown render of the streaming bubble, by either entry.
    let renders = 0;
    const md = w.OverseerMarkdown;
    for (const name of ['render', 'renderGrowing']) {
      const real = md[name];
      if (real) md[name] = (target, ...rest) => { if (target.closest('.home-msg.streaming')) renders++; return real(target, ...rest); };
    }

    home.session({ id: 'os-1', run_id: 'r-ov', level: 'ask_first', proposals: [], cards: [], run_status: 'running',
      messages: [{ id: 'm-1', seq: 1, ts: Date.now(), source: 'owner', surface: 'vscode', text: 'What is everyone doing?' }] });
    const say = text => home.partial({ run_id: 'r-ov', block: 3, state: 'streaming', text });

    say('Two');
    assert.equal(words(), 'Two', 'the bubble comes with its first words');
    assert.equal(renders, 1);

    // Well past the 50 ms between draws: only the frame decides now.
    await sleep(120);
    const chunks = ['Two agents', 'Two agents are', 'Two agents are working', 'Two agents are working on', 'Two agents are working on the', 'Two agents are working on the API',
      'Two agents are working on the API and', 'Two agents are working on the API and the', 'Two agents are working on the API and the cart', 'Two agents are working on the API and the cart page.'];
    for (const text of chunks) say(text);
    assert.equal(renders, 1, `${chunks.length} chunks before the frame draw nothing yet`);
    frame();
    assert.equal(renders, 2, `${chunks.length} chunks within one frame are one render`);
    assert.equal(words(), chunks.at(-1), 'of the latest words');
    frame(); await sleep(120); frame();
    assert.equal(renders, 2, 'and nothing is drawn again for the same words');

    // A page that is not shown gets no frames: the words wait, and no timer keeps drawing.
    for (let n = 0; n < 5; n++) { say(`${chunks.at(-1)} Step ${n}.`); await sleep(60); }
    assert.equal(renders, 2, 'no frame, no draw');
    frame();
    assert.equal(renders, 3, 'the frame that comes draws once');
    assert.equal(words(), `${chunks.at(-1)} Step 4.`);

    // The end is drawn at once, as before.
    say(`${chunks.at(-1)} Done.`);
    home.partial({ run_id: 'r-ov', block: 3, state: 'final' });
    assert.equal(words(), `${chunks.at(-1)} Done.`);
    assert.equal(frames.filter(Boolean).length, 0, 'no frame is left waiting');
    console.log(`PASS ${chunks.length} chunks within one frame are 1 render; 5 chunks with no frame are 0 renders until the frame`);
  }
  // ---------- The growing render draws what the whole render draws, at every length of the text.
  {
    const w = page('<body><div id="grown"></div><div id="whole"></div></body>');
    const grown = w.document.getElementById('grown'), whole = w.document.getElementById('whole');
    const md = w.OverseerMarkdown;
    for (const text of [REPLY, 'Raw <b>bold\n\nstill bold</b> here\n\nand a <span>span</span>.\n\nLast words.']) {
      grown.replaceChildren();
      md.render(grown, '');
      for (let length = 1; length <= text.length; length++) {
        md.renderGrowing(grown, text.slice(0, length));
        md.render(whole, text.slice(0, length));
        assert.equal(grown.innerHTML, whole.innerHTML, `the same page after ${length} characters: ${JSON.stringify(text.slice(Math.max(0, length - 30), length))}`);
      }
    }
    console.log(`PASS the growing render equals the whole render at each of ${REPLY.length} lengths of a reply`);

    // Settled blocks keep their elements and are not parsed again.
    const parsed = [];
    const parser = w.marked.parser;
    w.marked.parser = function (tokens, ...rest) { parsed.push(tokens.length); return parser.call(this, tokens, ...rest); };
    const cut = REPLY.indexOf('That is all');
    grown.replaceChildren(); md.render(grown, '');
    md.renderGrowing(grown, REPLY.slice(0, cut + 4));
    const heading = grown.querySelector('h1'), code = grown.querySelector('.codeblock'), table = grown.querySelector('.md-table');
    const blocks = parsed.reduce((a, b) => a + b, 0);
    assert.ok(heading && code && table);
    assert.ok(blocks >= 10, `the first draw parses every block (${blocks})`);

    parsed.length = 0;
    for (let length = cut + 5; length <= REPLY.length; length++) md.renderGrowing(grown, REPLY.slice(0, length));
    const draws = REPLY.length - cut - 4;
    assert.equal(parsed.length, draws, 'one parse a draw');
    assert.ok(parsed.every(n => n === 1), `each later draw parses the one block that grew, not all ${blocks}: ${[...new Set(parsed)]}`);
    assert.equal(grown.querySelector('h1'), heading, 'the heading is the same element');
    assert.equal(grown.querySelector('.codeblock'), code, 'the code block is the same element (its highlighting is not redone)');
    assert.equal(grown.querySelector('.md-table'), table);
    md.render(whole, REPLY);
    assert.equal(grown.innerHTML, whole.innerHTML);
    console.log(`PASS ${draws} draws of a growing reply parse 1 block each instead of ${blocks}, and settled blocks keep their elements`);
    w.close();
  }

  // Home's own timers are still running in its page: the checks are done.
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
