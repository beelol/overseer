// The real, packaged composer in a hidden fixture window. No login or model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Session, makeRepo, latestVsix } = require('./harness');

(async () => {
  assert.ok(process.env.OVERSEER_STANDALONE_TEST_BUILD, 'Requires a hidden standalone test host');
  const s = new Session('document-review', { privateRuntime: true });
  const result = { checks: [] };
  try {
    const repo = makeRepo(path.join(s.root, 'pipeline'));
    const home = path.join(s.root, 'system-home');
    fs.mkdirSync(home, { recursive: true });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.layout.mode': 'composer',
      'overseer.home.sendTo': 'overseer', 'overseer.sideBar.openOnStartup': true });
    s.install(latestVsix());
    s.launch(repo, {
      OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_SYSTEM_HOME: home,
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude',
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off'
    });
    const cdp = await s.connect();
    await s.waitOnline(60000);
    await s.openOverseerView();
    await cdp.command('Overseer: New Agent');
    const composer = await s.editorView("document.body.dataset.mode==='composer' && !!document.getElementById('task')");
    // Ignore the initial shell. A review is intentionally invalidated if the
    // destination changes while the account and repository lists arrive.
    await composer.waitFor("document.querySelector('[data-chip=target]')?.dataset.target === 'agent' && document.querySelector('[data-chip=repo] .chip-label')?.textContent && !document.querySelector('[data-chip=repo]').textContent.includes('Loading')", 20000, 'agent destination loaded');
    const review = "document.querySelector('.composer.big [data-action=review-document]:enabled')";
    await composer.eval(`(() => {
      const input = document.getElementById('task');
      input.focus();
      input.value = 'Check the total for won deals.';
      input.dispatchEvent(new Event('input'));
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['Deal,Stage,Value\\nBicycle,Won,65\\nSailboat,New,50\\nTrain,Won,110'], 'pipeline.csv'));
      input.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
    })()`);
    await composer.waitFor(`!!${review}`, 10000, 'document ready for review');
    assert.equal(await composer.eval("document.activeElement === document.getElementById('task')"), true);
    result.checks.push({ name: 'Reading a document leaves typing alone', ok: true });
    await composer.eval(`${review}.click()`);
    await composer.waitFor("document.querySelector('dialog[open] textarea')?.value.includes('Train,Won,110')", 5000, 'review contents');
    await s.screenshot('review-selected-text');
    await composer.eval(`(() => {
      const text = document.querySelector('dialog textarea');
      text.value = text.value.replace('Sailboat,New,50\\n', '');
      text.dispatchEvent(new Event('input'));
      document.querySelector('[data-action=approve-document]').click();
    })()`);
    await composer.waitFor(`${review}?.textContent.includes('Reviewed')`, 5000, 'reviewed text');
    await composer.eval(`${review}.click()`);
    assert.equal(await composer.eval("document.querySelector('dialog textarea').value.includes('Sailboat')"), false);
    await s.screenshot('review-edited-text');
    await composer.eval("document.querySelector('[data-action=close-document]').click()");
    await composer.waitFor("!document.querySelector('dialog.document-review')", 5000);
    await composer.eval("document.querySelector('.composer.big [data-action=remove-document]').click()");
    assert.equal(await composer.eval("document.getElementById('task').value"), 'Check the total for won deals.');
    assert.equal(await composer.eval("JSON.stringify(window.overseerApi.getState() || {}).includes('Train,Won,110')"), false);
    assert.equal(s.ctl('state').runs.length, 0);
    result.checks.push({ name: 'Review, redact and remove without saving or sending the document', ok: true });
  } catch (error) {
    result.error = error.message;
    s.note(error.stack);
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { await s.quit(); } finally { s.stopDaemon(); }
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log(result.error ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(result.error ? 1 : 0);
  }
})();
