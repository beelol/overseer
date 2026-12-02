// B8 and B3 (standalone audit, shots 19 and 44): Overseer's home is the conversation, not a wall of
// system cards. A finished agent is one line; a card never repeats its text; the start's "Ask
// Overseer instead" goes once the agent is past starting; a proposal the daemon closed because its
// action already happened reads as done, quietly, and nothing stays pinned at the top once the
// request it describes has ended. Runs the shipped home webview (dashboard.html's scripts).
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function homeQuiet(browser, root) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage({ viewport: { width: 1440, height: 900 } });
    const media = name => path.join(root, 'extension/media', name);
    await page.setContent('<body class="vscode-dark"></body>');
    for (const file of ['tokens.css', 'base.css', 'chat.css', 'continuity.css', 'dashboard.css', 'voice.css']) await page.addStyleTag({ path: media(file) });
    await page.evaluate(() => { let state; window.acquireVsCodeApi = () => ({ getState: () => state, setState: value => { state = value; }, postMessage(m) { (window.__posted || []).push(m); } }); });
    for (const file of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js', 'vendor/marked.umd.js',
      'vendor/purify.min.js', 'vendor/highlight.min.js', 'markdown.js', 'plain-words.js',
      'goal-text.js', 'landing-text.js', 'continuity-text.js', 'continuity.js', 'pending-requests.js',
      'conversation-text.js', 'conversation.js', 'prompt-tools.js', 'slash-menu.js', 'context-meter.js', 'chat.js', 'composer.js', 'voice-mark.js', 'voice.js',
      'notice-model.js', 'notice-card.js', 'rollup.js', 'home.js', 'agent-grid-state.js', 'agent-grid.js', 'dashboard.js']) await page.addScriptTag({ path: media(file) });
    const facts = await page.evaluate(() => {
      const emit = data => window.dispatchEvent(new MessageEvent('message', { data }));
      const t = Date.now() - 20 * 60000;
      emit({ type: 'composerData', data: { trusted: true, sendTo: 'overseer', repos: [{ path: '/fixture', name: 'my-app' }] } });
      emit({ type: 'state', state: { loaded: true, runs: [
        { id: 'r-aaaaaaaaaaaa', title: 'Add a /health route', status: 'completed', harness: 'claude', created_ms: t + 1 },
        { id: 'r-bbbbbbbbbbbb', title: 'Fix the flaky login test', status: 'running', harness: 'claude', created_ms: t + 10 },
      ], attention: [], profiles: [] } });
      emit({ type: 'overseer', session: { run_id: 'r-overseer0000', run_status: 'completed', level: 'ask_first',
        messages: [
          { id: 'm1', ts: t, source: 'owner', text: 'Add a /health route' },
          { id: 'm2', ts: t + 1, source: 'card', text: 'Started Add a /health route (claude) in my-app', card: { kind: 'started', agent: 'r-aaaaaaaaaaaa', prompt: 'Add a /health route' } },
          { id: 'm3', ts: t + 5, source: 'card', text: 'Add a /health route is done: finished with 1 file changed', card: { kind: 'done', agent: 'r-aaaaaaaaaaaa', done: 'finished with 1 file changed' } },
          { id: 'm4', ts: t + 6, source: 'overseer', text: 'Check-in: Add a /health route: It added what was asked.; Read back to the owner; it needs their yes. (proposal p-f22baf8a7a78)' },
          { id: 'm5', ts: t + 9, source: 'owner', text: 'Fix the flaky login test' },
          { id: 'm6', ts: t + 10, source: 'card', text: 'Started Fix the flaky login test (claude) in my-app', card: { kind: 'started', agent: 'r-bbbbbbbbbbbb', prompt: 'Fix the flaky login test' } },
          // Its run is not in the state yet (the card can arrive first): the task still is not said twice.
          { id: 'm7', ts: t + 12, source: 'card', text: 'Started Write the API docs (claude) in my-app', card: { kind: 'started', agent: 'r-cccccccccccc', prompt: 'Write the API docs' } },
        ],
        proposals: [],
        cards: [
          { id: 'p-111111111111', ts: t + 7, state: 'stale', answered_by: 'the daemon', result: 'Already done by you: Add a /health route was merged into main.', lines: ['Merge Add a /health route back into its target branch'], rows: [] },
          { id: 'p-222222222222', ts: t + 11, state: 'stale', answered_by: 'the daemon', result: "Not needed any more: Fix the flaky login test's request was already answered.", lines: ['Allow Fix the flaky login test to change CHANGELOG.md'], rows: [] },
        ] } });
      const visible = e => !!e && e.checkVisibility();
      const cards = [...document.querySelectorAll('#home-conv .home-card')].filter(visible);
      const progress = document.getElementById('home-progress');
      const closed = [...document.querySelectorAll('#home-conv .proposal.answered')];
      const stages = [...document.querySelectorAll('#home-conv .req-stage')].filter(visible).map(e => ({ stage: e.dataset.stage, text: e.innerText.trim() }));
      return {
        cards: cards.map(c => ({ kind: c.dataset.kind, text: c.innerText.replace(/\s+/g, ' ').trim() })),
        undo: [...document.querySelectorAll('[data-action="ask-overseer-instead"]')].filter(visible).length,
        // Each start card's View: the accent button at the card's bottom right.
        views: cards.filter(c => c.dataset.kind === 'started').map(c => {
          const v = c.querySelector('button[data-action="view-agent"]'); if (!visible(v)) return { run: c.dataset.run, missing: true };
          const cr = c.getBoundingClientRect(), vr = v.getBoundingClientRect(), last = [...c.children].filter(visible).pop();
          const other = [...c.querySelectorAll('.card-head, .card-detail')].map(e => e.getBoundingClientRect());
          let opened = null; const post = window.__posted = []; v.click(); opened = post.find(m => m.type === 'openAgent') || null;
          return { run: c.dataset.run, text: v.textContent, primary: v.classList.contains('primary'), bg: getComputedStyle(v).backgroundImage + ' ' + getComputedStyle(v).backgroundColor,
            right: Math.round(cr.right - vr.right), bottom: Math.round(cr.bottom - vr.bottom), below: other.every(o => vr.top >= o.bottom - 1), inLast: !!last && last.contains(v), opened: opened && opened.runId };
        }),
        progress: visible(progress) ? progress.innerText.trim() : '',
        closed: closed.map(c => ({ head: c.querySelector('.proposal-head').innerText.trim(), quiet: c.classList.contains('closed'), visible: visible(c) })),
        stages,
        reply: [...document.querySelectorAll('#home-conv .home-msg.from-overseer .home-text')].map(e => e.innerText.trim()),
      };
    });
    const health = facts.cards.filter(c => /Add a \/health route/.test(c.text));
    assert.equal(health.length, 1, `a finished agent is one line: ${JSON.stringify(facts.cards)}`);
    assert.equal(health[0].kind, 'done', JSON.stringify(health));
    assert.equal(health[0].text.split('finished with 1 file changed').length - 1, 1, `the done card says it once: ${health[0].text}`);
    const early = facts.cards.find(c => /Write the API docs/.test(c.text));
    assert(early && early.text.split('Write the API docs').length - 1 === 1, `a start whose run is not in the state yet does not repeat its task: ${JSON.stringify(early)}`);
    const working = facts.cards.find(c => c.kind === 'started' && /Fix the flaky/.test(c.text));
    assert(working && /Fix the flaky login test \(Claude Code\) in my-app/.test(working.text), `the start names its harness in words: ${JSON.stringify(working)}`);
    assert.equal(working.text.split('Fix the flaky login test').length - 1, 1, `the start's task is not said twice: ${working.text}`);
    assert.equal(facts.undo, 1, 'only the agent still working offers "Ask Overseer instead"');
    assert.equal(facts.views.length, 2, `both visible start cards are measured: ${JSON.stringify(facts.views)}`);
    for (const v of facts.views) {
      assert(!v.missing && v.text === 'View' && v.primary, `each start card has a View button in the accent: ${JSON.stringify(v)}`);
      assert(v.right >= 0 && v.right <= 16 && v.bottom >= 0 && v.bottom <= 16 && v.below && v.inLast, `View sits at the card's bottom right, below its title and description: ${JSON.stringify(v)}`);
      assert.equal(v.opened, v.run, `View opens that agent's view: ${JSON.stringify(v)}`);
    }
    assert.equal(facts.progress, '', `nothing stays pinned once requests have ended: ${facts.progress}`);
    assert.deepEqual(facts.closed.map(c => [c.head, c.quiet]), [['Done already', true], ['Not needed', true]], JSON.stringify(facts.closed));
    assert(facts.stages.every(s => s.stage !== 'failed'), `a closed proposal is not a failure: ${JSON.stringify(facts.stages)}`);
    assert(facts.reply.every(r => !/Read back to the owner|needs their yes/.test(r)), `no operator note in Overseer's reply: ${JSON.stringify(facts.reply)}`);
    console.log('Home quiet: one line per finished agent, no repeats, closed proposals quiet, nothing pinned PASS');
  } finally {
    await context.close();
  }
};

if (require.main === module) {
  (async () => {
    const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', { paths: [__dirname] }));
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    try { await module.exports(browser, process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..')); }
    finally { await browser.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
