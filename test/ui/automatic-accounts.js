// Isolated rendered account-policy contract. No daemon or paid model calls.
// Run after the unified-suite lock releases: node test/ui/automatic-accounts.js.
const fs = require('fs'), path = require('path'), assert = require('assert');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', { paths: [path.join(__dirname, '../browser')] }));
const root = process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..');
(async () => {
  const transcriptsOnly = process.argv.includes('--transcripts-only');
  const noticesOnly = process.argv.includes('--agent-notices-only');
  const widthOnly = process.argv.includes('--review-width-only');
  if (widthOnly && (noticesOnly || transcriptsOnly)) throw Error('Select only one packaged browser cohort');
  if (transcriptsOnly && noticesOnly) throw Error('Select only one packaged browser cohort');
  if (noticesOnly && !process.env.OVERSEER_BROWSER_EXTENSION_ROOT) throw Error('--agent-notices-only requires exact packaged assets');
  if (transcriptsOnly && !process.env.OVERSEER_BROWSER_EXTENSION_ROOT) throw Error('--transcripts-only requires OVERSEER_BROWSER_EXTENSION_ROOT for the exact packaged Agent');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  try {
    if (widthOnly) { await require('../browser/review-width')(browser, root); return; }
    if (noticesOnly) { await require('../browser/agent-notices')(browser, root); return; }
    if (transcriptsOnly) {
      await require('../browser/transcript-rendering')(browser, root);
      return;
    }
    const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
    await page.setContent('<main class="view-composer"></main>');
    for (const file of ['tokens.css', 'base.css', 'dashboard.css', 'continuity.css']) {
      await page.addStyleTag({ content: fs.readFileSync(path.join(root, 'extension/media', file), 'utf8') });
    }
    await require('./composer-assets-browser')(page,root);
    await page.addScriptTag({ content: fs.readFileSync(path.join(root, 'extension/media/ui.js'), 'utf8') });
    await page.evaluate(() => {
      window.messages = [];
      window.OverseerPromptTools = { modelEntry: (catalog, id) => (catalog?.models || []).find(m => m.id === id), create: () => ({ refresh() {}, take() { return { prompt: '', options: {} }; } }) };
    });
    // The real chat page loads these before the composer too (extension/src/webview-html.js, CHAT_JS).
    for (const file of ['account-groups-text.js', 'automatic-accounts.js', 'continuity-text.js', 'continuity.js', 'workspace-choice.js', 'composer.js']) {
      const source = path.join(root, 'extension/media', file);
      // Absence is asserted through the rendered behavior, not a loader exception.
      if (fs.existsSync(source)) await page.addScriptTag({ content: fs.readFileSync(source, 'utf8') });
    }
    await page.evaluate(() => {
      const accounts = Array.from({ length: 18 }, (_, i) => ({ id: `profile-${i}`, name: i < 2 ? 'Same account name' : `Account ${i}`, signedIn: i !== 2, signedInKnown: true, statusDeferred: false, statusObservedMs: 1791600000000, harnesses: [i === 17 ? 'opencode' : 'codex'], modelCatalog: { models: [] } }));
      accounts[3].signedIn = false; accounts[3].signedInKnown = false; accounts[3].statusObservedMs = null;
      accounts[4].statusDeferred = true;
      accounts.push({ id: 'local-ollama', name: 'Local models', signedIn: false, harnesses: ['opencode'], modelCatalog: { models: [] } });
      window.fixture = { trusted: true, autoRouting: true, autoEnabled: false, autoExcludedProfiles: [], repos: [{ name: 'composer-repo', path: '/fixture' }], harnesses: [{ harness: 'codex', installed: true }], accounts, defaults: { harness: 'codex', account: 'profile-0' }, sendTo: 'agent', continuity: { settings: { enabled: true, excludedProfiles: ['profile-0'] }, connection: { state: 'online' }, local: { models: [] } } };
      window.composer = OverseerComposer.create(document.querySelector('main'), { post: m => messages.push(m), onStarted() {} });
      composer.data(fixture);
    });
  assert(await page.locator('.cont-mark,.auto-routing-mark').evaluateAll(es=>es.length===2&&es.every(e=>getComputedStyle(e).maskImage.includes('data:image/svg+xml;base64'))),'both policy marks resolve to shipped fixture assets');
    const auto = page.getByRole('dialog', { name: 'Auto routing settings' });
    const continuity = page.getByRole('dialog', { name: 'Continuity settings' });
    const openAuto = () => page.locator('[data-chip=auto]').click();
    const openContinuity = () => page.getByRole('button', { name: /Continuity is on|Continuity is off/ }).click();
    const states = dialog => dialog.getByRole('checkbox').evaluateAll(inputs => inputs.map(input => ({ checked: input.checked, disabled: input.disabled })));
    await openAuto();
    const initial = await states(auto);
    assert.equal(initial.length, 18, 'Auto lists added accounts without the internal Ollama model profile');
    assert.equal(initial[0].checked, false, 'canonical exclusions override an older composer snapshot');
    assert.equal(initial[1].checked, true, 'duplicate labels do not share permission');
    assert(initial.slice(1).every(a => a.checked), 'new accounts start checked, including signed-out accounts');
    assert.equal(await auto.getByRole('checkbox', { name: 'Account 17', exact: true }).count(), 1, 'real added OpenCode accounts remain selectable');
    const unknownStatus = await auto.getByRole('checkbox', { name: 'Account 3', exact: true }).evaluate(e => e.closest('label').textContent);
    assert.match(unknownStatus, /status unavailable/i, 'unknown native status is shown as unavailable');
    assert.doesNotMatch(unknownStatus, /sign in to use/i, 'unknown is not presented as confirmed signed out');
    const deferredStatus = await auto.getByRole('checkbox', { name: 'Account 4', exact: true }).evaluate(e => e.closest('label').textContent);
    assert.match(deferredStatus, /last checked/i, 'deferred cached observations are labelled as last checked');
    const list = auto.getByRole('group', { name: 'Allowed accounts' });
    assert(await list.evaluate(e => e.scrollHeight > e.clientHeight), 'account checklist scrolls');
    await auto.getByRole('button', { name: 'Close Auto routing settings' }).click();
    await openContinuity();
    assert.deepEqual(await states(continuity), initial, 'both popovers render the same policy');
    await continuity.getByRole('checkbox').nth(1).click();
    assert.equal((await states(continuity))[1].checked, true, 'permission stays confirmed while saving');
    assert.equal((await states(continuity))[1].disabled, true, 'pending choice cannot be posted twice');
    assert.deepEqual(await page.evaluate(() => messages.filter(m => m.type === 'composerAutoAccount')), [{ type: 'composerAutoAccount', id: 'profile-1', allowed: false }], 'checkbox emits the exact stable ID without changing either mode');
    // A rejected save restores daemon-confirmed state, rather than showing false success.
    await page.evaluate(() => composer.notice({ kind: 'error', message: 'Account save refused.' }));
    assert.equal((await states(continuity))[1].checked, true, 'failed save rolls back to confirmed state');
    assert.equal((await states(continuity))[1].disabled, false, 'failed save permits a later explicit choice');
    const focused = continuity.getByRole('checkbox').nth(1);
    await focused.focus();
    await continuity.getByRole('group', { name: 'Allowed accounts' }).evaluate(e => { e.scrollTop = 120; });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { type: 'continuity', data: { ...fixture.continuity, settings: { ...fixture.continuity.settings, excludedProfiles: ['profile-1'] } } } })));
    assert(await continuity.isVisible(), 'confirmed settings retain the open popover');
    assert(await continuity.getByRole('checkbox').nth(1).evaluate(e => e === document.activeElement), 'confirmed settings retain checkbox focus');
    assert(await continuity.getByRole('group', { name: 'Allowed accounts' }).evaluate(e => e.scrollTop > 0), 'confirmed settings retain scroll position');
    const confirmed = await states(continuity);
    assert.equal(confirmed[0].checked, true); assert.equal(confirmed[1].checked, false);
    await continuity.getByRole('button', { name: 'Close Continuity settings' }).click();
    await openAuto();
    assert.deepEqual(await states(auto), confirmed, 'canonical event reaches Auto without opening a new composer');
    await page.evaluate(() => {
      messages.length = 0;
      composer.data({ ...fixture, trusted: false, continuity: { ...fixture.continuity, settings: { ...fixture.continuity.settings, excludedProfiles: ['profile-1'] } } });
    });
    assert((await states(auto)).every(a => a.disabled), 'untrusted Auto checklist cannot change policy');
    await auto.getByRole('button', { name: 'Close Auto routing settings' }).click();
    await openContinuity();
    assert((await states(continuity)).every(a => a.disabled), 'untrusted Continuity checklist cannot change policy');
    assert.equal(await page.evaluate(() => messages.filter(m => m.type === 'composerAutoAccount').length), 0, 'refresh does not emit policy changes');
    await continuity.getByRole('button', { name: 'Close Continuity settings' }).click();
    await page.evaluate(() => composer.data(fixture));
    const composerChoices = page.locator('.composer-choices');
    await page.setViewportSize({ width: 400, height: 950 });
    const viewportOverhead = await composerChoices.evaluate(e => innerWidth - e.getBoundingClientRect().width);
    for (const theme of ['vscode-dark', 'vscode-light']) {
      await page.evaluate(themeClass => { document.body.className = themeClass; }, theme);
      // Same viewport and control budgets as the packaged composer-responsive scenario.
      for (const width of [282, 360, 480, 640, 900]) {
        await page.setViewportSize({ width, height: 1000 });
        // The chips fit themselves to the new width on the next frame (a ResizeObserver).
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        const layout = await composerChoices.evaluate(row => {
          const bounds = row.getBoundingClientRect();
          const field = document.querySelector('.composer.big').getBoundingClientRect();
          const controls = [...row.querySelectorAll('button.chip,button.cont-head,label.chip')]
            .filter(button => button.getBoundingClientRect().width)
            .map(button => {
              const rect = button.getBoundingClientRect();
              const label = button.querySelector('.chip-label');
              const labelWidth = label?.getBoundingClientRect().width || 0;
              return {
                name: button.getAttribute('aria-label') || button.dataset.chip,
                chip: button.dataset.chip,
                title: button.title,
                labelShown: !!label && label.getBoundingClientRect().width > 0,
                icon: [...button.children].some(c => c !== label && c.getBoundingClientRect().width > 0),
                text: label?.textContent,
                labelWidth,
                labelScrollWidth: label?.scrollWidth,
                top: rect.top,
                bottom: rect.bottom,
                fits: rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1 &&
                  rect.top >= field.bottom && rect.height <= 70,
                // The project's name may end in an ellipsis (its path is in its tooltip and picker).
                // Worktree and the permission mode ("Auto", "Ask first") are short words, shown whole.
                readable: !label || !label.clientWidth || (button.dataset.chip === 'repo' ? labelWidth >= 40 :
                  label.scrollWidth <= label.clientWidth + 1 && (!label.textContent || button.dataset.chip === 'mode' || button.dataset.chip === 'permission' || labelWidth >= 48)),
              };
            }).sort((a, b) => a.top - b.top);
          let rows = 0, bottom = -Infinity;
          for (const control of controls) {
            if (control.top >= bottom) rows++;
            bottom = Math.max(bottom, control.bottom);
          }
          return {
            width: innerWidth,
            rows,
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
            controls,
            compact: row.classList.contains('compact'),
          };
        });
        const label = `${theme} ${width}px composer choices`;
        assert.equal(layout.width, width, label);
        // Six choices: Agent, Continuity, Auto routing, Permission mode (AC-328), Repository, Worktree.
        assert.equal(layout.controls.length, 6, label);
        assert(layout.controls.some(c => c.chip === 'permission' && /^Permission mode: /.test(c.name)), `${label}: the permission mode is a choice of its own`);
        // AC-109: at most two chip rows below the field; with the sixth choice one row needs 900px.
        assert(!layout.overflow && (width < 360 || layout.rows <= (width < 900 ? 2 : 1)), `${label}: two rows at most from 360px, one at 900px: ${JSON.stringify(layout)}`);
        const agentChoice = layout.controls.find(c => c.chip === 'target'), worktree = layout.controls.find(c => c.chip === 'mode');
        // Out of room: the agent choice is its harness mark alone, its words in its tooltip.
        assert.equal(agentChoice.labelShown, !layout.compact, `${label}: agent words shown only when there is room`);
        assert(/Codex/.test(agentChoice.title) && /Codex/.test(agentChoice.name), `${label}: the agent's words stay in its tooltip and name`);
        // The project chip keeps its icon; only words drop when out of room.
        assert(layout.controls.find(c => c.chip === 'repo')?.icon, `${label}: the project chip keeps its icon`);
        assert(worktree && worktree.text === 'Worktree' && /Checked: the agent gets its own worktree/.test(worktree.title), `${label}: Worktree checkbox says what it means`);
        assert(layout.controls.every(control => control.fits && control.readable), `${label}: ${JSON.stringify(layout)}`);
      }
      for (const target of [360, 480, 640, 900]) {
        await page.setViewportSize({ width: Math.round(target + viewportOverhead), height: 950 });
        for (const [dialog, open, name] of [
          [auto, openAuto, 'Auto routing'],
          [continuity, openContinuity, 'Continuity'],
        ]) {
          await open();
          const layout = await dialog.evaluate(box => {
            const bounds = box.getBoundingClientRect();
            return {
              composer: document.querySelector('.composer-choices').getBoundingClientRect().width,
              cap: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ov-chat-column')),
              fits: bounds.left >= -1 && bounds.right <= innerWidth + 1 &&
                bounds.top >= -1 && bounds.bottom <= innerHeight + 1 && box.scrollWidth <= box.clientWidth + 1,
            };
          });
          const label = `${theme} ${target}px ${name}`;
          assert(Math.abs(layout.composer - Math.min(target, layout.cap)) <= 2, `${label}: composer width follows its cap`);
          assert(layout.fits, `${label}: popover fits the viewport without clipping`);
          await dialog.getByRole('button', { name: `Close ${name} settings` }).click();
        }
      }
    }
    // Worktree is a checkbox: unchecked, the agent works in the project's own
    // folder; the start says so, and the repository's choice is remembered.
    await page.setViewportSize({ width: 900, height: 950 });
    const box = page.getByRole('checkbox', { name: 'Worktree' });
    assert.equal(await box.isChecked(), true, 'Worktree is checked by default');
    await box.uncheck();
    assert.match(await page.locator('[data-chip=mode]').getAttribute('title'), /Unchecked: the agent works in the project's own folder/);
    await page.locator('#task').fill('Fix the login test');
    await page.evaluate(() => { messages.length = 0; });
    await page.locator('#start').click();
    const started = await page.evaluate(() => messages.find(m => m.type === 'start'));
    assert.equal(started && started.form.mode, 'current', `an unchecked Worktree starts in the project's folder: ${JSON.stringify(started && started.form)}`);
    await page.evaluate(() => composer.data(fixture));
    await require('../browser/repository-picker')(page);

    // These picker assertions exercise the shipped webview without a VS Code host.
    await page.evaluate(() => composer.data({
      ...fixture,
      harnesses: [...fixture.harnesses, { harness: 'opencode', installed: false }, { harness: 'generic', installed: true }],
      accounts: fixture.accounts.filter(account => !account.harnesses.includes('opencode')),
    }));
    await page.locator('[data-chip="target"]').click();
    const picker = page.getByRole('menu', { name: 'Agent' });
    await picker.waitFor();
    assert.equal(await picker.getByText('Run a program', { exact: true }).count(), 0, 'compact picker excludes one-shot programs');
    // A harness that is neither installed nor pinned says so beside its name (composer.js pinWords).
    await picker.getByRole('menuitem', { name: /^OpenCode/ }).click();
    const openCode = picker.getByRole('group', { name: 'OpenCode' });
    assert(await openCode.getByText('Accounts · not installed', { exact: true }).isVisible(), 'missing harness is explained');
    await picker.getByRole('menuitem', { name: 'Codex', exact: true }).click();
    await picker.getByRole('menuitemradio', { name: /Account 2(?:\s|$)/ }).click();
    const note = page.locator('.composer-note');
    assert.match(await note.innerText(), /not signed in/);
    assert(await note.getByRole('button', { name: 'Sign in', exact: true }).isVisible());
    assert(await page.locator('#start').isDisabled(), 'signed-out account cannot start');

    await require('../browser/home-layout')(browser, root);
    await require('../browser/home-quiet')(browser, root);
    await require('../browser/grid')(browser, root);
    await require('../browser/queue-scroll')(browser, root);
    await require('../browser/app-preview')(browser, root);
    await require('../browser/site-guide')(browser, root);
    await require('./composer-footer-browser')(browser, root);
    await require('./continuity-actions-browser')(browser, root);
    console.log('Shared automatic accounts rendered contract and 16 popover layouts PASS; 10 composer widths PASS');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
