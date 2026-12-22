// Structured desktop launch Notices in the standalone app, with synthetic proposals and results.
// EXCLUSIVE: Uses native keyboard events to activate Run and Cancel in the webview.
const assert = require('node:assert/strict');
const path = require('node:path');
const { Session, makeRepo, latestVsix } = require('./harness');

(async () => {
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) throw new Error('This scenario requires the standalone test app.');
  const s = new Session('standalone-desktop-launch');
  const result = { checks: [] };
  const pass = name => result.checks.push({ name, ok: true });
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') });
    const cdp = await s.connect();
    const view = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await view.waitFor('window.__overseer.state().loaded === true', 30000);
    // Exercise the real Home and Notice renderers without opening an application or spending a turn.
    await view.eval(`(() => {
      const host = document.createElement('main');
      document.body.replaceChildren(host);
      window.desktopMessages = [];
      window.desktopHome = OverseerHome.create(host, { post: m => desktopMessages.push(m), getState: () => ({ runs: [], attention: [] }) });
      window.desktopProposal = { id: 'example-launch', ts: 2, state: 'open', actions: [{ action: 'open_app', desktop: {
        application: { kind: 'path', value: '/Applications/Editors/6000.3/Unity.app' }, path: '/Users/example/Projects/Example Game', open_mode: 'unity_project'
      } }] };
      window.desktopShow = (state, result, outcome) => {
        const p = { ...desktopProposal, state, result, outcome };
        desktopHome.session({ id: 'example-session', run_id: 'example-overseer', messages: [{ id: 'owner', source: 'owner', ts: 1, text: 'Open the example game in this editor' }],
          proposals: ['open', 'answering'].includes(state) ? [p] : [], cards: ['open', 'answering'].includes(state) ? [] : [p] });
      };
      desktopShow('open');
    })()`);
    const key = async (selector, key, code, virtual) => {
      const at = await s.webviewPoint(view, '.desktop-launch .notice-line');
      await cdp.click(at.x, at.y);
      await view.eval(`document.querySelector(${JSON.stringify(selector)}).focus()`);
      await view.waitFor(`document.activeElement.matches(${JSON.stringify(selector)}) && document.hasFocus()`, 5000);
      // Chromium activates native buttons on Enter's character event or Space's release.
      const event = { key, code, windowsVirtualKeyCode: virtual };
      await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event }, cdp.workbench);
      await cdp.call('Input.dispatchKeyEvent', { type: 'char', ...event, text: key === 'Enter' ? '\r' : ' ' }, cdp.workbench);
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...event }, cdp.workbench);
    };
    for (const theme of ['Overseer Dark', 'Overseer Light']) {
      await s.colorTheme(cdp, theme, theme.endsWith('Light') ? `document.querySelector('.monaco-workbench').classList.contains('vs')` : `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await view.eval(`desktopShow('open')`);
      const target = await view.eval(`document.querySelector('.desktop-launch .notice-line').textContent`);
      assert.equal(target, 'Application: /Applications/Editors/6000.3/Unity.app\nProject: /Users/example/Projects/Example Game\nOpen as a Unity project');
      pass(`launch details are shown in ${theme}`);
      await s.screenshot(`desktop-launch-${theme.endsWith('Light') ? 'light' : 'dark'}`);
    }
    await key('[data-notice-action="run"]', 'Enter', 'Enter', 13);
    await view.waitFor(`desktopMessages.some(m => m.type === 'overseerAnswer' && m.id === 'example-launch' && m.yes === true)`);
    pass('Enter activates Run and sends approval');
    assert.equal(await view.eval(`document.querySelector('.desktop-launch [role="status"]').textContent`), 'Opening…');
    assert(await view.eval(`[...document.querySelectorAll('.desktop-launch button')].every(b => b.disabled)`));
    pass('a submitted launch shows Opening and disables the action buttons');
    await view.eval(`desktopShow('answering')`);
    assert.equal(await view.eval(`document.querySelector('.desktop-launch [role="status"]').textContent`), 'Opening…');
    pass('an answering launch still shows Opening');
    await view.eval(`desktopShow('yes', 'LaunchServices accepted opening the editor. Application readiness, project loading and licensing have not been verified')`);
    assert.equal(await view.eval(`document.querySelectorAll('.desktop-launch button').length`), 0);
    pass('an accepted launch removes the action buttons');
    await s.screenshot('desktop-launch-result');
    await view.eval(`desktopShow('open')`);
    await key('[data-notice-action="cancel"]', ' ', 'Space', 32);
    await view.waitFor(`desktopMessages.some(m => m.type === 'overseerAnswer' && m.yes === false)`);
    pass('Space activates Cancel and sends a decline');
    await view.eval(`desktopShow('yes', 'No supported desktop host is connected. Open Overseer on this Mac.', 'not_done')`);
    assert.equal(await view.eval(`document.querySelector('.desktop-launch .notice-title').textContent`), 'Desktop launch not completed');
    pass('an unsuccessful launch shows the incomplete-launch notice');
    await s.screenshot('desktop-launch-failure');
    console.log('SCENARIO PASSED');
  } catch (error) {
    result.error = 'Standalone desktop launch scenario did not complete.';
    s.log.push(error.stack || String(error));
    throw error;
  } finally {
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    s.writeScenarioResult(result);
    s.writeLog();
  }
})().catch(() => { console.error('SCENARIO FAILED: Standalone desktop launch.'); process.exitCode = 1; });
