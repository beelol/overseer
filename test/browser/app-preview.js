// Exercise the shared Agent chat against a real isolated server. Never open an actual browser tab.
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { handlePreview } = require('../../extension/src/app-preview');

function crm(colors, label) {
  const color = name => colors[name];
  return `<!doctype html><html><head><style>
    body {margin:0; color:${color('editor.foreground')}; background:${color('editor.background')}; font:14px system-ui}
    main {padding:24px} h1 {font-size:24px; margin:8px 0 16px}
    small {color:${color('textLink.foreground')}; font-weight:600;letter-spacing:1px}
    table {border-spacing:0; width:100%; text-align:left}
    td, th {padding:12px 4px; border-bottom:1px solid ${color('panel.border')}}
    th {font-size:12px; color:${color('descriptionForeground')}}
    span {color:${color('textLink.foreground')}; background:${color('badge.background')}; padding:3px 8px; border-radius:8px}
    </style></head><body><main><small>PIPELINE</small><h1>${label}</h1><table>
    <tr><th>Company</th><th>Stage</th><th>Next step</th></tr>
    <tr><td>Spruce</td><td><span>Review</span></td><td>Confirm scope</td></tr>
    <tr><td>Meadow</td><td><span>Demo</span></td><td>Walkthrough</td></tr>
    <tr><td>Finch</td><td><span>New</span></td><td>Follow up</td></tr>
    </table></main></body></html>`;
}

module.exports = async function preview(browser, root, { theme = 'light', capture, prepare } = {}) {
  if (process.platform !== 'darwin') return;
  const context = await browser.newContext({ offline: true, viewport: { width: 720, height: 715 }, deviceScaleFactor: 1.5 });
  const requests = [], dialogs = [], errors = [], attempts = [];
  let label = 'Active deals';
  const colors = require(path.join(root, 'extension/themes/overseer-' + theme + '-color-theme.json')).colors;
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'text/html');
    if (req.url === '/script') return res.end('<main></main><script>document.title="unsafe"</script>');
    const extras = `<script>navigator.clipboard.writeText('unsafe'); document.title='unsafe';</script>
      <meta http-equiv="refresh" content="0; url=https://example.invalid/">
      <iframe src="https://example.invalid"></iframe>
      <img src="https://example.invalid/image" onerror="document.title='unsafe'">
      <a href="https://example.invalid"></a><style>.x{background:url(https://example.invalid)}</style>`;
    res.end(crm(colors, label).replace('</body>', extras + '</body>'));
  });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (/^https?:/.test(request.url())) attempts.push(request.url()); });
    const model = {
      run: id => ({ id, workspace_id: id, task_id: id }), task: () => ({}),
      workspace: () => ({ path: process.cwd() }),
    };
    const vscode = { workspace: { isTrusted: true }, window: { showWarningMessage: async (...args) => { dialogs.push(args); } } };
    await page.exposeFunction('inspectPage', async message => {
      let result;
      await handlePreview(vscode, model, 'pipeline', message, response => { result = response; });
      return result;
    });
    const media = name => path.join(root, 'extension/media', name);
    await page.setContent('<body class="vscode-' + theme + '"><main id="app"></main></body>');
    if (prepare) await prepare(page, theme);
    for (const file of ['tokens.css', 'base.css', 'chat.css', 'run-panel.css']) await page.addStyleTag({ path: media(file) });
    for (const file of ['ui', 'logos', 'vendor/purify.min', 'plain-words', 'markdown', 'pending-requests', 'conversation-text',
      'conversation', 'prompt-tools', 'slash-menu', 'context-meter', 'app-preview', 'chat', 'agent-chat']) {
      await page.addScriptTag({ path: media(file + '.js') });
    }
    await page.evaluate(() => {
      window.sent = [];
      const host = {
        getState: () => ({}), setState: () => {},
        postMessage: async ({ message }) => {
          if (message?.type === 'appPreview' && window.pausePreview) window.delayed = message;
          else if (message?.type === 'appPreview') window.agent.receive(await inspectPage(message));
          else if (message) sent.push(message.type);
        },
      };
      window.agent = window.OverseerAgentChat.create(document.querySelector('#app'), { vscode: host, runId: 'pipeline' });
      window.snapshot = {
        type: 'run', run: { id: 'pipeline', title: 'CRM workspace', harness: 'claude', status: 'completed' },
        workspace: { id: 'pipeline', kind: 'local' }, trusted: true, followUpSupported: true,
      };
      agent.receive(snapshot);
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const prompt = page.locator('#prompt');
    const draft = 'Check the stage filter too.';
    await prompt.fill(draft);
    await button('Preview app').click();
    await page.getByLabel('Server port').fill(String(server.address().port));
    await page.getByLabel('Page path').fill('/pipeline');
    assert.deepEqual(requests, []);
    await page.getByLabel('Page path').press('Enter');
    const image = page.locator('.app-preview-page img');
    await image.waitFor({ state: 'visible', timeout: 10000 });
    await image.evaluate(image => image.decode());
    assert.match(await image.getAttribute('alt'), /Active deals/);
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    assert(await focused(button('Refresh')), 'keyboard focus stays in the loaded preview');
    const source = decodeURIComponent(await image.getAttribute('src'));
    assert.doesNotMatch(source, /unsafe|example\.invalid|<script|<iframe|href=|onerror/);
    assert.notEqual(await page.title(), 'unsafe');
    assert.deepEqual(dialogs, []);
    assert.deepEqual(requests, ['/pipeline']);
    label = 'Deals by stage';
    await button('Refresh').click();
    await page.waitForFunction(() => document.querySelector('.app-preview-page img').alt.includes('Deals by stage'));
    await image.evaluate(image => image.decode());
    assert.equal(await prompt.inputValue(), draft);
    if (capture) await capture(page, 'preview-' + theme);
    await button('Open in browser').click();
    await page.getByText('Kept the app inside Overseer.').waitFor();
    assert.equal(dialogs.length, 1);
    await button('Write feedback').click();
    assert.equal(await prompt.inputValue(), draft + '\n\nPreview feedback: ');
    await page.keyboard.type('Make the stage column sortable.');
    if (capture) await capture(page, 'feedback-' + theme);
    assert(!await page.evaluate(() => sent.includes('followUp') || sent.includes('steer')));
    await page.evaluate(() => agent.receive({ ...snapshot, run: { ...snapshot.run, attention: { kind: 'permission', request_id: 'approve' } } }));
    assert(await button('Write feedback').isDisabled());
    await page.evaluate(() => agent.receive(snapshot));
    await button('Change page').click();
    await page.getByLabel('Page path').fill('/script');
    await button('Preview').click();
    await page.getByText(/No static content/).waitFor();
    assert(await button('Open in browser').isVisible());
    assert.equal(await image.isVisible(), false);
    await page.setViewportSize({ width: 360, height: 600 });
    assert(await page.locator('.app-preview').evaluate(panel => panel.scrollWidth <= panel.clientWidth));
    await page.waitForFunction(() => {
      const field = document.querySelector('#prompt');
      return field.scrollHeight <= field.clientHeight + 1;
    }, null, { timeout: 2000 });
    if (capture) await capture(page, 'script-' + theme);
    await page.keyboard.press('Escape');
    assert(await focused(button('Preview app')), 'Escape closes the loaded preview');
    await button('Preview app').click();
    await page.evaluate(() => { window.pausePreview = true; });
    await button('Preview').click();
    await prompt.focus();
    await page.evaluate(() => agent.receive({
      type: 'appPreviewResult', requestId: delayed.requestId, runId: 'pipeline', ticket: 'page', html: '<h1>Deals</h1>',
    }));
    assert(await focused(prompt), 'a delayed page cannot interrupt typing');
    await button('Refresh').click();
    await page.evaluate(() => {
      agent.receive({ ...snapshot, workspace: { id: 'another', kind: 'local' } });
    });
    await button('Preview app').click();
    await page.evaluate(() => agent.receive({
      type: 'appPreviewResult', requestId: delayed.requestId, runId: 'pipeline', ticket: 'stale', html: '<h1>Wrong app</h1>',
    }));
    assert.equal(await image.isVisible(), false);
    assert.equal(await button('Open in browser').isVisible(), false);
    assert.equal(await page.getByLabel('Server port').inputValue(), '');
    await button('Close preview').click();
    assert.equal(await prompt.inputValue(), draft + '\n\nPreview feedback: Make the stage column sortable.');
    assert.deepEqual(requests, ['/pipeline', '/pipeline', '/script']);
    await page.evaluate(() => agent.receive({ ...snapshot, trusted: false }));
    assert.equal(await button('Preview app').isVisible(), false);
    assert.deepEqual(attempts, []);
    assert.deepEqual(errors, []);
    console.log('Agent preview PASS (real server, refresh, script isolation, browser consent and draft protection)');
  } finally {
    await context.close();
    await new Promise(resolve => server.close(resolve));
  }
};
