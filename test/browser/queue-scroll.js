// The shared Agent view/grid queue keeps three rows visible and uses Chromium's native
// snapping for wheel and keyboard input. No daemon, account or paid turn is needed.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function queueScroll(browser, root) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const media = file => path.join(root, 'extension/media', file);
    await page.setContent('<body><main id="agent-chat-view" class="chat"><div class="chat-bottom"><div class="chat-bottom-inner"><div id="queued" class="queued"></div><button id="after">Reply</button></div></div></main></body>');
    for (const file of ['tokens.css', 'base.css', 'chat.css']) await page.addStyleTag({ path: media(file) });
    for (const file of ['ui.js', 'plain-words.js', 'chat.js']) await page.addScriptTag({ path: media(file) });
    const render = count => page.evaluate(count => {
      const messages = Array.from({ length: count }, (_, i) => ({ id: i + 1, text: i === 1 ? 'A long queued direction '.repeat(100) : `Direction ${i + 1}` }));
      window.posts = [];
      window.OverseerChat.renderQueue(document.getElementById('queued'), { paused: true, messages }, message => window.posts.push(message));
    }, count);
    const geometry = () => page.evaluate(() => {
      const list = document.querySelector('.queued-items'), box = list.getBoundingClientRect();
      const rows = [...list.children];
      return {
        height: list.clientHeight, total: list.scrollHeight, top: list.scrollTop,
        sideways: list.scrollWidth > list.clientWidth,
        visible: rows.filter(row => { const r = row.getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; }).map(row => row.dataset.queueId),
        snapped: rows.some(row => Math.abs(row.getBoundingClientRect().top - box.top) < 1),
        focusVisible: list.contains(document.activeElement) && (() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom; })(),
      };
    });
    for (const width of [360, 720]) {
      await page.setViewportSize({ width, height: 600 });
      for (const tile of [false, true]) {
        await page.evaluate(tile => { document.body.dataset.embedded = String(tile); }, tile);
        for (const count of [1, 2, 3, 6]) {
          await render(count);
          const at = await geometry();
          assert.equal(at.visible.length, Math.min(count, 3), `${width}px, tile=${tile}, count=${count}: complete rows`);
          assert.equal(at.sideways, false, 'long text never pushes Remove outside the list');
          assert.equal(at.total > at.height, count > 3, 'short queues have no spare rows or overflow');
          assert.deepEqual(await page.locator('.queued-row').evaluateAll(rows => rows.map(row => row.dataset.queueId)), Array.from({ length: count }, (_, i) => String(i + 1)));
        }
        const list = page.getByRole('region', { name: 'Queued messages' });
        assert.equal(await page.locator('.queued-text').nth(1).getAttribute('title'), 'A long queued direction '.repeat(100), 'full long message remains in its tooltip');
        await page.getByRole('button', { name: 'Clear', exact: true }).focus();
        await page.keyboard.press('Tab');
        assert.equal(await list.evaluate(node => document.activeElement === node), true, 'Tab reaches the scroll region');
        for (let i = 1; i <= 6; i++) {
          await page.keyboard.press('Tab');
          await page.waitForFunction(id => document.activeElement?.dataset.queueId === String(id), i);
          assert.equal((await geometry()).focusVisible, true, `Remove ${i} scrolls into view when focused`);
        }
        await page.keyboard.press('Enter');
        assert.deepEqual(await page.evaluate(() => window.posts.pop()), { type: 'steer', how: 'cancel', id: 6 });
        const position = await geometry();
        await render(7);
        assert.equal((await geometry()).top, position.top, 'an incoming item keeps the reading position');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.queueId), '6', 'an incoming item keeps the focused action');
        await render(6);
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('#after').evaluate(node => document.activeElement === node), true, 'Tab leaves the list for the reply control');

        await list.evaluate(node => { node.scrollTop = 0; });
        await page.waitForFunction(() => document.querySelector('.queued-items').scrollTop === 0);
        const headerTop = await page.locator('.queued-head').evaluate(node => node.getBoundingClientRect().top);
        await list.hover();
        await page.mouse.wheel(0, 43);
        await page.waitForFunction(() => {
          const node = document.querySelector('.queued-items'), box = node.getBoundingClientRect();
          return node.scrollTop > 0 && [...node.children].some(row => Math.abs(row.getBoundingClientRect().top - box.top) < 1);
        });
        assert.equal((await geometry()).snapped, true, 'a trackpad-style pixel wheel delta settles on an item');
        assert.equal(await page.locator('.queued-head').evaluate(node => node.getBoundingClientRect().top), headerTop, 'queue actions stay fixed while items scroll');
        await page.mouse.wheel(0, 1000);
        await page.waitForFunction(() => { const node = document.querySelector('.queued-items'); return Math.abs(node.scrollTop + node.clientHeight - node.scrollHeight) < 1; });
        assert.deepEqual((await geometry()).visible, ['4', '5', '6'], 'the final three items are reachable');
        await list.getByRole('button', { name: 'Remove' }).last().focus();
        await render(5);
        assert.equal(await list.evaluate(node => node === document.activeElement), true, 'removing the focused message returns focus to the scroll region');
        assert.deepEqual((await geometry()).visible, ['3', '4', '5'], 'shrinking the list clamps to the last page');
        await page.getByRole('button', { name: 'Send queued', exact: true }).click();
        await page.getByRole('button', { name: 'Clear', exact: true }).click();
        assert.deepEqual(await page.evaluate(() => window.posts), [{ type: 'steer', how: 'resume' }, { type: 'steer', how: 'clear' }]);
      }
    }
    // In a short split, a queue and a long expanded plan used to push the reply box off screen.
    await page.setViewportSize({ width: 360, height: 480 });
    for (const file of ['logos.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js']) await page.addScriptTag({ path: media(file) });
    const layout = await page.evaluate(() => {
      const chat = document.querySelector('.chat'), inner = document.querySelector('.chat-bottom-inner');
      chat.insertAdjacentHTML('afterbegin', '<header class="chat-head"></header><div class="chat-scroll" id="messages"></div>');
      document.querySelector('#after').remove();
      inner.insertAdjacentHTML('beforeend', '<div class="plan-slot"></div><div class="composer-tray"><button>Default model</button><button>Effort</button></div><div class="composer inline"><textarea rows="1"></textarea><button>Send</button></div>');
      const conversation = new window.OverseerConversation(document.querySelector('#messages'), { post() {} });
      document.querySelector('.plan-slot').append(conversation.planEl);
      const plan = { items: Array.from({ length: 20 }, (_, i) => ({ text: 'Check total ' + i, status: 'pending' })), total: 20, proposal: 'Detailed proposal. '.repeat(100) };
      conversation.renderPlan(plan);
      const proposal = document.querySelector('.plan-proposal');
      proposal.open = true;
      const scroller = document.querySelector('.plan-slot');
      scroller.scrollTop = 64;
      proposal.querySelector('summary').focus({ preventScroll: true });
      conversation.renderPlan({ ...plan, done: 1 });
      return {
        bottom: document.querySelector('.composer').getBoundingClientRect().bottom,
        viewport: innerHeight, messages: document.querySelector('#messages').clientHeight,
        plan: document.querySelector('.plan-slot').clientHeight, scroll: document.querySelector('.plan-slot').scrollTop,
        focus: document.activeElement === document.querySelector('.plan-proposal > summary'),
      };
    });
    assert.ok(layout.bottom <= layout.viewport && layout.messages >= 48 && layout.plan >= 32, 'plan, messages and reply stay reachable ' + JSON.stringify(layout));
    assert.equal(layout.scroll, 64, 'progress keeps the reader’s checklist position');
    assert.equal(layout.focus, true, 'progress preserves keyboard focus on the proposal');
    await page.evaluate(() => {
      window.posts = [];
      const message = { id: 8, source: 'owner', text: 'Sort deals by amount' };
      window.OverseerChat.renderQueue(document.getElementById('queued'), { paused: true, messages: [message] }, m => window.posts.push(m));
    });
    assert.equal((await geometry()).sideways, false, 'both controls fit in a narrow tile');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.getByRole('textbox', { name: 'Queued message' });
    assert.equal(await editor.inputValue(), 'Sort deals by amount');
    await editor.fill('Sort deals by stage\nKeep filters');
    await page.getByRole('button', { name: 'Save changes' }).click();
    const edit = await page.evaluate(() => window.posts[0]);
    assert.equal(edit.type, 'queueEdit');
    assert.equal(edit.id, 8);
    assert.equal(edit.text, 'Sort deals by stage\nKeep filters');
    await page.evaluate(editId => window.OverseerUI.queueEditResult({ editId, ok: true }), edit.editId);
    await editor.waitFor({ state: 'detached' });
    await render(0);
    assert.equal(await page.locator('#queued').isHidden(), true, 'empty queue disappears');
    console.log('Queue scrolling PASS (1/2/3/6 items, long text, 360/720px, Agent view/grid, Tab/Enter, pixel wheel snapping, actions)');
  } finally { await context.close(); }
};

if (require.main === module) {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', { paths: [__dirname] }));
  (async () => {
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    try { await module.exports(browser, path.resolve(__dirname, '../..')); } finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
