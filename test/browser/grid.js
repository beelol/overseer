const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Filter controls and their subscription payload are webview behavior. Native
// Agent opening, real host subscriptions, reconnect and reload stay packaged.
module.exports = async function gridFilters(browser, root) {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 } });
  try {
    const page = await context.newPage();
    await page.setContent('<body class="vscode-dark"><main></main></body>');
    for (const file of ['tokens.css', 'base.css', 'dashboard.css']) {
      await page.addStyleTag({ path: path.join(root, 'extension/media', file) });
    }
    for (const file of ['ui.js', 'agent-grid-state.js', 'agent-grid.js']) {
      await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'extension/media', file), 'utf8') });
    }
    await page.evaluate(() => {
      const runs = Array.from({ length: 12 }, (_, i) => ({
        id: `agent-${i}`, title: `Task ${String(i).padStart(2, '0')} Agent${i >= 9 ? ' Release' : ''}`,
        harness: i === 9 ? 'claude' : 'generic',
        status: i === 10 ? 'running' : 'completed',
        created_ms: i,
      }));
      window.gridSubscriptions = [];
      const grid = window.OverseerAgentGrid.create(document.querySelector('main'), {
        getState: () => ({ runs }),
        post: message => { if (message.type === 'agentSurfaces') window.gridSubscriptions.push(message.runIds); },
        open() {},
      });
      grid.open();
    });
    const search = page.getByRole('searchbox', { name: 'Filter agents' });
    const frames = page.locator('iframe.agent-surface');
    const pager = page.locator('#grid-page');
    const clear = page.getByRole('button', { name: 'Clear filters' });
    const current = () => page.evaluate(() => window.gridSubscriptions.at(-1));
    const waitForCount = count => page.waitForFunction(size => document.querySelectorAll('iframe.agent-surface').length === size, count);

    await page.getByRole('combobox', { name: 'Sort agents' }).selectOption('name');
    await page.getByRole('button', { name: 'Next' }).click();
    assert.match(await pager.textContent(), /Page 2 of 2/);
    await search.fill('Task 11');
    await waitForCount(1);
    assert.match(await pager.textContent(), /Page 1 of 1 · 1 agents/);
    assert.deepEqual(await current(), ['agent-11']);

    await search.fill('no such agent');
    await clear.waitFor({ state: 'visible' });
    assert.equal(await frames.count(), 0);
    assert.deepEqual(await current(), []);
    await clear.click();
    await waitForCount(9);
    assert.deepEqual(await current(), Array.from({ length: 9 }, (_, i) => `agent-${i}`));

    await page.getByRole('combobox', { name: 'Agent status' }).selectOption('completed');
    // Task 09 matches the words without the harness, and Task 10 without the status.
    await search.fill('Program Release');
    await waitForCount(1);
    assert.deepEqual(await current(), ['agent-11']);
    await search.fill('');
    await page.getByRole('combobox', { name: 'Agent status' }).selectOption('all');
    await waitForCount(9);
    for (const width of [750, 560, 400]) {
      await page.setViewportSize({ width, height: 800 });
      const headers = await page.locator('.agent-grid-tile-head').evaluateAll(nodes => nodes.map(head => {
        const name = head.querySelector('strong'), detail = head.querySelector('.agent-grid-detail');
        const outer = head.getBoundingClientRect();
        return { title: name.textContent, readable: name.scrollWidth <= name.clientWidth + 1,
          detailFits: detail.getBoundingClientRect().right <= outer.right,
          controlsFit: [...head.querySelectorAll('button')].every(button => {
            const box = button.getBoundingClientRect(); return box.left >= outer.left && box.right <= outer.right;
          }) };
      }));
      assert(headers.length === 9 && headers.every(h => h.readable && h.detailFits && h.controlsFit),
        JSON.stringify({ width, headers }));
      const columns = width === 400 ? 1 : width === 560 ? 2 : 3;
      assert.equal(await page.locator('.agent-grid-board').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), columns);
      const open = page.locator('.agent-grid-expand');
      await open.nth(0).focus(); await page.keyboard.press('ArrowDown');
      assert(await open.nth(columns).evaluate(node => document.activeElement === node), 'keyboard follows the actual rendered row');
    }
    await page.setViewportSize({width: 900, height: 800});
    const count = page.getByRole('slider', {name: 'Visible agent tile count'});
    assert.equal(await count.inputValue(), '9');
    await count.focus();
    await page.keyboard.press('Home');await waitForCount(1);
    assert.equal(await page.locator('.agent-grid-count output').textContent(), '1');
    await page.keyboard.press('ArrowRight');await waitForCount(2);
    await page.keyboard.press('End');await waitForCount(9);
    const bounds = await count.boundingBox();
    await page.mouse.move(bounds.x + bounds.width - 7, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, {steps: 8});
    await page.mouse.up();
    await waitForCount(5);
    assert.equal(await count.inputValue(), '5');
    assert.equal((await current()).length, 5);
    for (const width of [900, 560, 400, 320]) {
      await page.setViewportSize({width, height:800});
      assert(await count.isVisible());
      assert(await page.locator('.agent-grid-head').evaluate(node => node.scrollWidth <= node.clientWidth));
    }
    await count.focus();
    await page.keyboard.press('End');
    await waitForCount(9);
    await page.getByRole('button', { name: 'Next' }).click();
    await waitForCount(3);
    await count.scrollIntoViewIfNeeded();
    const narrow = await count.boundingBox();
    const middle = narrow.y + narrow.height / 2;
    await page.mouse.move(narrow.x + narrow.width - 7, middle);
    await page.mouse.down();
    await page.mouse.move(narrow.x + narrow.width * 0.375, middle, { steps: 12 });
    await page.mouse.up();
    assert.equal(await count.inputValue(), '4');
    assert.match(await pager.textContent(), /Page 3 of 3/);
    assert.deepEqual(await current(), ['agent-8', 'agent-9', 'agent-10', 'agent-11']);
    console.log('Grid count: native dragging, Home/End/arrows, subscriptions and responsive header PASS');
    console.log('4 Agent Grid filter behaviors PASS');
    console.log('3 shipped-CSS Grid header widths PASS');
  } finally {
    await context.close();
  }
};
