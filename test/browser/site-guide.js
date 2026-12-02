// The website's home page (site/index.html): the Overseer mark as a guide (site/assets/guide.js).
// With motion welcome, one mark starts over the headline's mark, flies to the corner as the page
// scrolls, turns as the page moves and says each part's line beside it, in order; the lines stay in
// the page for a screen reader. With reduced motion nothing moves and every line shows in its part,
// from the start or from the moment the visitor turns reduced motion on.
// At 1440 px and 390 px the page never scrolls sideways, the lines fit the window, and the browser
// asks no other host for anything. Every page of the site works under its Content-Security-Policy:
// the browser refuses nothing the page needs, every stylesheet and picture loads, and the policy is
// in force (a script or style written into the page, and a picture that is not the site's own file,
// do not take effect). Every wait is on the page's real state.
//
//   node test/browser/site-guide.js      (alone; Playwright from test/browser)
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SIZES = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }];
const { POLICY } = require('../../site/build.js');
const near = (a, b, what) => assert(Math.abs(a - b) <= 1.5, `${what}: ${a} is not ${b}`);

// What the page shows now, read in the page.
const look = () => {
  const box = element => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const root = document.documentElement, guide = document.querySelector('.guide'), line = document.querySelector('.guide-line');
  return {
    guided: root.classList.contains('guided'), docked: root.classList.contains('docked'), shown: guide.checkVisibility(),
    sideways: root.scrollWidth - root.clientWidth, width: root.clientWidth, y: window.scrollY,
    mark: box(guide.querySelector('.guide-mark')), seat: box(guide.querySelector('.guide-seat')), slot: box(document.querySelector('.hero-mark')),
    turn: getComputedStyle(guide.querySelector('.mark-swooshes')).rotate,
    line: line.textContent, bubble: box(line), bubbleOpacity: getComputedStyle(line).opacity, fontSize: parseFloat(getComputedStyle(line).fontSize),
    clipped: line.scrollWidth > line.clientWidth + 1,
  };
};

async function open(browser, size, reducedMotion, home, site) {
  const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, reducedMotion });
  // What the page's policy refuses, from the browser's own event, kept in the page. refusals(count)
  // settles at the event that brings the list to count.
  await context.addInitScript(() => {
    window.refusedByPolicy = [];
    document.addEventListener('securitypolicyviolation', event => window.refusedByPolicy.push(`${event.effectiveDirective} ${event.blockedURI}`));
    window.refusals = count => new Promise(resolve => {
      const enough = () => window.refusedByPolicy.length >= count && resolve(window.refusedByPolicy);
      document.addEventListener('securitypolicyviolation', enough);
      enough();
    });
  });
  const page = await context.newPage();
  const elsewhere = [], errors = [];
  page.on('request', request => { if (!request.url().startsWith(site)) elsewhere.push(request.url()); });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(home);
  const to = async y => {
    await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), y);
    await page.waitForFunction(top => Math.abs(window.scrollY - Math.min(top, document.documentElement.scrollHeight - window.innerHeight)) < 1, y);
  };
  const parts = await page.evaluate(() => [...document.querySelectorAll('[data-guide]')].map(part => ({
    top: part.getBoundingClientRect().top + window.scrollY, says: part.querySelector('.says span').textContent.trim() })));
  return { context, page, to, parts, elsewhere, errors };
}

async function withMotion(browser, size, home, site) {
  const { context, page, to, parts, elsewhere, errors } = await open(browser, size, 'no-preference', home, site);
  try {
    // At the top: the guide's mark sits exactly over the headline's mark, and the greeting is beside it.
    await page.waitForFunction(() => document.querySelector('.guide.ready'));
    let now = await page.evaluate(look);
    assert(now.guided && now.shown && !now.docked, `${size.name}: the guide starts at the headline`);
    for (const side of ['left', 'top', 'width']) near(now.mark[side], now.slot[side], `${size.name}: the mark's ${side} at the top`);
    assert.equal(now.sideways, 0, `${size.name}: no sideways scroll at the top`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'smooth', `${size.name}: links within the page glide`);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.hello .bubble')).opacity === '1');
    const start = now, range = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--guide-range')));

    // Half way through the flight the mark is between the headline and the corner, smaller, and has turned.
    await to(range / 2);
    await page.waitForFunction(top => document.querySelector('.guide-mark').getBoundingClientRect().top > top + 1, start.mark.top);
    now = await page.evaluate(look);
    assert(!now.docked && now.mark.top > start.mark.top && now.mark.bottom < now.seat.bottom - 1, `${size.name}: the mark is in flight at ${now.mark.top}`);
    assert(now.mark.width < start.mark.width && now.mark.width > now.seat.width, `${size.name}: the mark shrinks as it flies (${now.mark.width})`);
    assert.notEqual(now.turn, start.turn, `${size.name}: the swooshes turn as the page scrolls`);

    // Past the landing: the mark is in its seat in the corner, and each part's line is said as the part
    // reaches the middle of the window, in the page's order.
    const turns = [];
    for (const [i, part] of parts.entries()) {
      await to(Math.max(range + 20, part.top - size.height / 2 + 20));
      await page.waitForFunction(says => document.documentElement.classList.contains('docked') && document.querySelector('.guide-line').textContent === says, part.says);
      await page.waitForFunction(() => {
        const line = document.querySelector('.guide-line'), words = [...line.querySelectorAll('.w')];
        const mark = document.querySelector('.guide-mark').getBoundingClientRect(), seat = document.querySelector('.guide-seat').getBoundingClientRect();
        return words.every(word => getComputedStyle(word).opacity === '1') && getComputedStyle(line).opacity === '1' && Math.abs(mark.width - seat.width) < 1.5;
      });
      now = await page.evaluate(look);
      for (const side of ['left', 'bottom', 'width']) near(now.mark[side], now.seat[side], `${size.name}: the mark's ${side} in its seat, part ${i + 1}`);
      assert(now.bubble.left >= now.seat.right && now.bubble.right <= now.width && now.bubble.top >= 0, `${size.name}: line ${i + 1} is beside the mark and inside the window`);
      assert(now.fontSize >= 14 && !now.clipped, `${size.name}: line ${i + 1} is readable (${now.fontSize}px)`);
      assert.equal(now.sideways, 0, `${size.name}: no sideways scroll at part ${i + 1}`);
      turns.push(now.turn);
    }
    assert.equal(new Set(turns).size, turns.length, `${size.name}: the swooshes are at a new angle at every part`);

    // The lines are still in the page for a screen reader, and the moving copy is hidden from it.
    const reader = await page.evaluate(() => ({
      lines: [...document.querySelectorAll('.says')].filter(says => says.checkVisibility({ visibilityProperty: true })).length,
      hidden: document.querySelector('.guide').getAttribute('aria-hidden') }));
    assert.deepEqual(reader, { lines: parts.length, hidden: 'true' }, `${size.name}: every line stays in the page`);

    // Back at the top the mark is over the headline's mark again. A jump from there to a place between
    // two parts (a link, the End key) lands on the line of the part above it, not on a stale one.
    const home = () => page.waitForFunction(() => !document.documentElement.classList.contains('docked') &&
      Math.abs(document.querySelector('.guide-mark').getBoundingClientRect().top - document.querySelector('.hero-mark').getBoundingClientRect().top) < 1.5);
    await to(0);
    await home();
    await to(parts[2].top - size.height / 2 - 30);
    await page.waitForFunction(says => document.documentElement.classList.contains('docked') && document.querySelector('.guide-line').textContent === says, parts[1].says);
    await to(0);
    await home();

    // Turning reduced motion on while the page is open stops the guide at once and puts the lines back
    // in their parts; turning it off brings the guide back.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => !document.documentElement.classList.contains('guided') && !document.querySelector('.guide').checkVisibility() &&
      document.querySelector('.says').getBoundingClientRect().width > 40);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.waitForFunction(() => document.documentElement.classList.contains('guided') && document.querySelector('.guide.ready') &&
      document.querySelector('.says').getBoundingClientRect().width < 2);
    assert.deepEqual(elsewhere, [], `${size.name}: nothing is asked of another host`);
    assert.deepEqual(errors, [], `${size.name}: no script error`);
    assert.deepEqual(await page.evaluate(() => window.refusedByPolicy), [], `${size.name}: the policy refuses nothing the guide does`);
    return parts.length;
  } finally { await context.close(); }
}

async function withReducedMotion(browser, size, home, site) {
  const { context, page, to, parts, elsewhere, errors } = await open(browser, size, 'reduce', home, site);
  try {
    await page.waitForFunction(() => document.readyState === 'complete');
    for (const y of [0, parts[2].top - 100, parts[parts.length - 1].top]) {
      await to(y);
      const now = await page.evaluate(() => {
        const root = document.documentElement, mark = document.querySelector('.hero-mark');
        return { guided: root.classList.contains('guided'), docked: root.classList.contains('docked'), guide: document.querySelector('.guide').checkVisibility(),
          moving: document.getAnimations().length, glide: getComputedStyle(root).scrollBehavior, sideways: root.scrollWidth - root.clientWidth,
          mark: getComputedStyle(mark).opacity, greeting: document.querySelector('.hello .bubble').checkVisibility({ opacityProperty: true }) };
      });
      assert.deepEqual(now, { guided: false, docked: false, guide: false, moving: 0, glide: 'auto', sideways: 0, mark: '1', greeting: true }, `${size.name}, reduced motion at ${Math.round(y)}`);
    }
    const lines = await page.evaluate(() => [...document.querySelectorAll('.says')].map(says => {
      const r = says.getBoundingClientRect(), text = says.querySelector('span');
      return { text: text.textContent.trim(), shown: says.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && r.width > 40 && r.height >= 14,
        inside: r.left >= 0 && r.right <= document.documentElement.clientWidth, fontSize: parseFloat(getComputedStyle(text).fontSize), clipped: text.scrollWidth > text.clientWidth + 1 };
    }));
    assert.deepEqual(lines.map(line => line.text), parts.map(part => part.says), `${size.name}, reduced motion: one line in each part`);
    for (const [i, line] of lines.entries()) assert(line.shown && line.inside && line.fontSize >= 14 && !line.clipped, `${size.name}, reduced motion: line ${i + 1} shows in its part: ${JSON.stringify(line)}`);
    assert.deepEqual(elsewhere, [], `${size.name}, reduced motion: nothing is asked of another host`);
    assert.deepEqual(errors, [], `${size.name}, reduced motion: no script error`);
    assert.deepEqual(await page.evaluate(() => window.refusedByPolicy), [], `${size.name}, reduced motion: the policy refuses nothing`);
    return lines.length;
  } finally { await context.close(); }
}

// Every page under its policy: the page has it, both stylesheets apply, every picture loads (the ones
// further down too), and the browser refuses nothing and reports no error. Then the policy is shown to
// be in force: a script and a style written into the page and a picture that is not one of the site's
// files (a one-pixel data: picture, so nothing is asked of any host) are tried, and none takes effect.
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==';
async function underPolicy(browser, size, name, site) {
  const { context, page, elsewhere, errors } = await open(browser, size, 'no-preference', site + name, site);
  try {
    // decode() settles when a picture has loaded, and fails the test when one cannot.
    await page.evaluate(() => Promise.all([...document.images].map(picture => { picture.loading = 'eager'; return picture.decode(); })));
    const now = await page.evaluate(() => ({
      policy: [...document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')].map(meta => meta.content),
      // A token from assets/tokens.css, and site.css taking the browser's own margin off the page.
      sheets: document.styleSheets.length, token: getComputedStyle(document.documentElement).getPropertyValue('--ov-bg').trim() !== '', margin: getComputedStyle(document.body).marginTop,
      pictures: document.images.length, refused: window.refusedByPolicy, cookies: document.cookie, forms: document.forms.length, frames: window.frames.length,
    }));
    assert.deepEqual(now.policy, [POLICY], `${name}, ${size.name}: the page carries the policy`);
    assert.deepEqual({ sheets: now.sheets, token: now.token, margin: now.margin }, { sheets: 2, token: true, margin: '0px' }, `${name}, ${size.name}: both stylesheets apply`);
    assert(now.pictures > 0, `${name}, ${size.name}: the page's pictures load`);
    assert.deepEqual({ refused: now.refused, errors, elsewhere, cookies: now.cookies, forms: now.forms, frames: now.frames }, { refused: [], errors: [], elsewhere: [], cookies: '', forms: 0, frames: 0 },
      `${name}, ${size.name}: nothing refused, no error, no other host, no cookie, form or frame`);

    const tried = await page.evaluate(async pixel => {
      const script = document.createElement('script');
      script.textContent = 'window.writtenIn = true';
      document.head.append(script);
      document.body.insertAdjacentHTML('beforeend', '<p id="written-in" style="display: none">written in</p>');
      const picture = new Image();
      picture.src = pixel;
      const took = { script: window.writtenIn === true, style: getComputedStyle(document.getElementById('written-in')).display === 'none', picture: await picture.decode().then(() => true, () => false) };
      // Each one the policy refused comes with the browser's own event: wait for the three only when all three were refused.
      const refused = took.script || took.style || took.picture ? window.refusedByPolicy : await window.refusals(3);
      return { took, refused: [...refused].sort() };
    }, PIXEL);
    assert.deepEqual(tried, { took: { script: false, style: false, picture: false }, refused: ['img-src data', 'script-src-elem inline', 'style-src-attr inline'] }, `${name}, ${size.name}: the policy is in force`);
    assert.deepEqual(elsewhere, [], `${name}, ${size.name}: still nothing asked of another host`);
  } finally { await context.close(); }
}

module.exports = async function siteGuide(browser, root) {
  const home = pathToFileURL(path.join(root, 'site/index.html')).href, site = pathToFileURL(path.join(root, 'site')).href + '/';
  const pages = ['index.html', 'install.html', 'licence.html'];
  let said = 0, shown = 0;
  for (const size of SIZES) {
    said += await withMotion(browser, size, home, site);
    shown += await withReducedMotion(browser, size, home, site);
    for (const name of pages) await underPolicy(browser, size, name, site);
  }
  console.log(`Website guide PASS (${SIZES.map(size => `${size.width} px`).join(' and ')}: ${said} lines said beside the moving mark, ${shown} lines shown with reduced motion, no sideways scroll, no outside request, ${pages.length} pages work under their policy and it is in force)`);
};

if (require.main === module) {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', { paths: [__dirname] }));
  (async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    try { await module.exports(browser, process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..')); } finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
