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
    console.log('4 Agent Grid filter behaviors PASS');
    console.log('3 shipped-CSS Grid header widths PASS');
  } finally {
    await context.close();
  }
};
