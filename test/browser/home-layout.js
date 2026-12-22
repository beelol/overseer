const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function homeLayout(browser, root) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({ viewport: { width: 1280, height: 800 } });
    const media = name => path.join(root, 'extension/media', name);
    await page.setContent('<body class="vscode-dark"></body>');
    for (const file of ['tokens.css', 'base.css', 'chat.css', 'continuity.css', 'dashboard.css', 'voice.css']) {
      await page.addStyleTag({ path: media(file) });
    }
    await page.evaluate(() => {
      let state;
      window.acquireVsCodeApi = () => ({ getState: () => state, setState: value => { state = value; }, postMessage() {} });
    });
    for (const file of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js', 'vendor/marked.umd.js',
      'vendor/purify.min.js', 'vendor/highlight.min.js', 'markdown.js', 'plain-words.js',
      'goal-text.js', 'landing-text.js', 'continuity-text.js', 'continuity.js', 'pending-requests.js',
      'conversation-text.js', 'conversation.js', 'prompt-tools.js', 'slash-menu.js', 'context-meter.js', 'chat.js', 'composer.js', 'voice-mark.js', 'voice.js',
      'notice-model.js', 'notice-card.js', 'rollup.js', 'home.js', 'agent-grid-state.js', 'agent-grid.js', 'dashboard.js']) {
      await page.addScriptTag({ path: media(file) });
    }
    await page.evaluate(() => {
      const emit = data => window.dispatchEvent(new MessageEvent('message', { data }));
      emit({ type: 'composerData', data: {
        trusted: true, sendTo: 'overseer', repos: [{ path: '/fixture', name: 'fixture' }],
        continuity: { settings: { enabled: true }, connection: { state: 'online' } },
      } });
      const messages = Array.from({ length: 20 }, (_, i) => ({
        id: String(i), ts: Date.now() - 30000 + i, source: i % 2 ? 'overseer' : 'owner',
        text: i % 2 ? 'The agent is checking session refresh and updating the test suite.' : 'What is everyone doing?',
      }));
      emit({ type: 'overseer', session: { run_id: 'fixture', run_status: 'completed', messages } });
    });
    assert.equal(await page.locator('#home-conv .home-msg').count(), 20);
    for (const [width, height] of [[1280, 800], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      const layout = await page.evaluate(() => {
        const box = selector => document.querySelector(selector)?.getBoundingClientRect();
        const task = box('#task');
        const notice = box('[data-continuity="notice"]');
        const conversation = document.getElementById('home-conv');
        const chips = [...document.querySelectorAll('.composer-choices .chip')].filter(chip => chip.checkVisibility());
        return {
          inputFits: task.height > 0 && task.top >= 0 && task.bottom <= innerHeight,
          chipsFit: chips.length > 0 && chips.every(chip => chip.getBoundingClientRect().bottom <= innerHeight),
          conversationFits: conversation.scrollHeight > conversation.clientHeight + 4 &&
            conversation.getBoundingClientRect().bottom <= box('.composer.big').top + 2,
          noticeHeight: notice?.height,
        };
      });
      assert(layout.inputFits && layout.chipsFit && layout.conversationFits, JSON.stringify({ width, height, layout }));
      assert(layout.noticeHeight > 0 && layout.noticeHeight <= 44, JSON.stringify({ width, height, layout }));
    }
    await page.locator('#home-conv').evaluate(conversation => { conversation.scrollTop = 0; });
    assert(await page.locator('#task').evaluate(task => task.getBoundingClientRect().bottom <= innerHeight));
    console.log('Home layout at both sizes with 20 messages and Continuity notice PASS');
    await page.setViewportSize({ width: 590, height: 525 });
    await page.evaluate(() => {
      const runs = Array.from({ length: 15 }, (_, i) => ({
        id: 'review-' + i, title: 'Review ' + (i + 1), status: 'completed', created_ms: 20 - i, harness: 'claude',
      }));
      const state = { loaded: true, runs, accounts: [], harnesses: [], attention: [], tasks: [], workspaces: [] };
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'state', state } }));
    });
    await page.locator('#task').fill('Ask @review');
    for (let i = 0; i < 13; i++) await page.keyboard.press('ArrowDown');
    const option = page.locator('.agent-mention.active');
    assert.equal(await option.getAttribute('data-title'), 'Review 14');
    assert(await option.evaluate(button => {
      const row = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(row.left + 12, row.top + row.height / 2));
    }), 'the highlighted option is visible and reachable above the conversation composer');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#task').inputValue(), 'Ask @Review 14 ');
    console.log('Home mention picker scrolls to an agent beyond the twelfth entry PASS');
  } finally {
    await context.close();
  }
};
