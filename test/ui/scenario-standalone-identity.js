// The standalone app's identity is built in. A brand-new data folder with no profile settings (the only setting written is
// the fixture's in-window dialogs, which every hidden test window needs) opens as Overseer: Overseer
// Dark, no activity bar, no side bar or section titles, no tab strip, the agents list on the left and
// Overseer chat alone at the full width, since there is no Agent yet (AC-66; scenario-own-layout.js
// covers the slots with an Agent). Opening the app from Finder or the Dock uses such a folder. Hidden
// fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
(async () => {
  const s = new Session('standalone-identity'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    // No s.settings(): the profile starts empty.
    fs.rmSync(path.join(s.profile, 'User', 'settings.json'), { force: true });
    s.install(latestVsix());
    const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
    s.launch(repo, env);
    const written = JSON.parse(fs.readFileSync(path.join(s.profile, 'User', 'settings.json'), 'utf8'));
    check('the profile has no settings but the fixture\'s in-window dialogs', Object.keys(written).join() === 'window.dialogStyle', written);
    const cdp = await s.connect();
    await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    const readLook = () => cdp.evalWorkbench(`(() => {
      const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
      const count = q => [...document.querySelectorAll(q)].filter(vis).length;
      return { theme: document.querySelector('.monaco-workbench').className, activity: count('.part.activitybar'), sideTitle: count('.part.sidebar > .composite.title'),
        sectionTitles: [...document.querySelectorAll('.part.sidebar .pane-header h3.title, .part.sidebar .pane-header .twisty')].filter(vis).map(t => (t.closest('.pane-header').querySelector('h3.title')?.textContent || '').trim()).filter((t, i, all) => all.indexOf(t) === i), tabs: count('.part.editor .tabs-and-actions-container, .part.editor .editor-group-container > .title, .part.editor .tab'),
        breadcrumbs: count('.part.editor .breadcrumbs-control'), commandCenter: count('.part.titlebar .command-center'),
        side: [...document.querySelectorAll('.part.sidebar .composite')].filter(vis).map(e => e.id),
        groups: [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(e => Math.round(e.getBoundingClientRect().width)) };
    })()`);
    // The editors by slot from the host probe (no tab strip in the standalone app).
    const slots = async () => (await s.editorSlots()).map(slot => slot.map(l => l.replace(/^\*/, '')));
    // AC-66: with no Agent there is no Agent view, so the app has settled once Overseer chat is the one
    // slot and the one visible editor group. Waited on, not timed: a busy Mac only takes longer.
    const alone = ({ l, slots }) => l && l.groups.length === 1 && slots.length === 1 && slots[0].includes('Overseer') && l.side.length === 1 && /\bnoauxiliarybar\b/.test(l.theme);
    const startup = await until(async () => ({ l: await readLook(), slots: await slots() }), alone, 30000, 250);
    const look = startup.l;
    await s.screenshot('first-launch');
    check('Overseer Dark is the theme', /overseer-dark/i.test(look.theme) && /vs-dark/.test(look.theme), look.theme);
    // The owner wants the agents list's own "Hierarchy" header (with its buttons) and the "Accounts"
    // section's header visible (only Hierarchy and Accounts have titles); any other
    // section, the side bar's own title or a second copy of either fails.
    check('no activity bar, no side bar title, no section title but "Hierarchy" and "Accounts", no tab strip, breadcrumbs or command centre', !look.activity && !look.sideTitle && look.sectionTitles.length === 2 && /^hierarchy$/i.test(look.sectionTitles[0]) && /^accounts$/i.test(look.sectionTitles[1]) && !look.tabs && !look.breadcrumbs && !look.commandCenter, look);
    check('no secondary side bar (Code OSS Chat) and no panel', /\bnoauxiliarybar\b/.test(look.theme) && /\bnopanel\b/.test(look.theme), look.theme);
    check('the left side bar is the Overseer agents list', /overseer/.test(look.side[0] || ''), look.side);
    check('with no Agent, Overseer chat alone at the full width (AC-66)', alone(startup), { groups: look.groups, slots: startup.slots });
    // The side bar's chrome: the "Hierarchy" header is inset like the tree rows (not flush with the
    // window edge, its buttons not against the divider), and nothing at the side bar's bottom shows a
    // colour other than the side bar's (the hidden title once left a workbench-grey strip there).
    const chrome = await until(() => cdp.evalWorkbench(`(() => {
      const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
      const side = document.querySelector('.part.sidebar'), sb = side.getBoundingClientRect(), slot = side.parentElement.getBoundingClientRect();
      const bg = getComputedStyle(side).backgroundColor;
      const title = [...side.querySelectorAll('.pane-header h3.title')].find(vis), header = title?.closest('.pane-header');
      const actions = header ? [...header.querySelectorAll('.action-label')].filter(vis).map(a => a.getBoundingClientRect().right) : [];
      const stray = [];
      for (const dy of [2, 12, 24, 34]) for (const fx of [0.1, 0.5, 0.9]) {
        const x = sb.left + sb.width * fx, y = slot.bottom - dy;
        const painted = document.elementsFromPoint(x, y).find(e => { const c = getComputedStyle(e).backgroundColor; return c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; });
        const colour = painted && getComputedStyle(painted).backgroundColor;
        if (colour !== bg) stray.push({ x: Math.round(x), y: Math.round(y), colour, el: painted && (painted.tagName + '.' + String(painted.className)).slice(0, 120) });
      }
      return { bg, sideLeft: sb.left, titleInset: title ? title.getBoundingClientRect().left - sb.left : null, actionsInset: actions.length ? sb.right - Math.max(...actions) : null, sideBottom: sb.bottom, slotBottom: slot.bottom, stray };
    })()`).then(async c => {
      // The Hierarchy is Overseer's own list (a webview view): its top rows' chevrons, from its page.
      const twisty = await s.hierarchy(5000).then(f => f.eval(`(() => { const t = document.querySelector('.alist-row[aria-level="1"] .alist-twistie'); if (!t) return null; return t.getBoundingClientRect().left + parseFloat(getComputedStyle(t).paddingLeft); })()`)).catch(() => null);
      const at = twisty === null ? null : await s.hierarchyOrigin().catch(() => null);
      return c && { ...c, indent: at ? at.x + twisty - c.sideLeft : null };
    }), c => c && c.indent !== null && c.titleInset !== null, 30000, 250);
    check('the "Hierarchy" header is inset at least as far as the tree rows, on both sides', chrome.titleInset >= chrome.indent && chrome.actionsInset >= chrome.indent, chrome);
    check('nothing at the side bar\'s bottom shows a colour other than the side bar\'s', Math.abs(chrome.sideBottom - chrome.slotBottom) < 1 && !chrome.stray.length, chrome);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
