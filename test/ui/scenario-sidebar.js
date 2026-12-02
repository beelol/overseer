// Packaged-UI scenario for AC-67 (one agents list: the native side bar), AC-68 (provider logos in
// the side bar) and AC-70 (quiet row actions), fixture harnesses only. The Gate J audit fixture set
// (a finished Claude run with changes, one waiting for permission, a nested one with a child and
// grandchild, a long generic run, a failed one) in two repositories: the Agents view shows Needs
// you first, then agents by repository with children nested and archived agents behind a filter;
// the editor-area view has no agent rail; the Agents view's visible text stays within the Gate J
// agents budget (238 characters). Rows carry provider logos (light, dark, high contrast) and status
// badges; hover actions and the context menu work by mouse, menu and keyboard; the Overseer icon's
// badge matches Needs you.
// EXCLUSIVE: archives by keyboard (⌘⌫ on the focused Agents row) and opens row context menus, which need keyboard focus; it failed beside other scenarios in 3 of 4 parallel runs and passes alone.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const BUDGET = 238;

(async () => {
  const s = new Session('sidebar');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode');
  let runs = {};
  try {
    const web = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    const api = makeRepo(path.join(s.root, 'api-server'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'window.titleBarStyle': 'custom' });
    s.install(latestVsix());
    s.launch(web, { OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 300) { if (re.test(state(id)?.status || '')) return; await delay(300); } };
    const claude = async (repo, mode, title, prompt, re) => { fs.writeFileSync(modeFile, mode); const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title, prompt }); await waitStatus(t.run.id, re); return t; };
    runs.showcase = await claude(web, 'showcase', 'Refresh sessions once', 'Expired sessions trigger a refresh in every tab. Make them refresh once.', /completed|failed/);
    runs.permission = await claude(web, 'showcase-permission', 'Add a changelog entry', 'Add a changelog entry for the session refresh change.', /waiting_for_user/);
    runs.nested = await claude(api, 'nested', 'Split the payment service', 'Split the payment service into modules.', /completed|failed/);
    runs.watch = s.ctl('task.create', { repo: api, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo watching the build; sleep 900'], prompt: '', title: 'Watch the build' });
    runs.failed = s.ctl('task.create', { repo: api, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo "error: relation missing" 1>&2; exit 1'], prompt: '', title: 'Migration dry-run' });
    await waitStatus(runs.failed.run.id, /failed/);
    await waitStatus(runs.watch.run.id, /running/);

    await cdp.command('View: Show Overseer');
    // Rows of the Agents view, in order.
    const agentRows = () => cdp.evalWorkbench(`(() => {
      const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      if (!pane) return null;
      return [...pane.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent).map(r => {
        const icon = r.querySelector('.custom-view-tree-node-item-icon');
        const bg = icon ? getComputedStyle(icon).backgroundImage : '';
        return { aria: r.getAttribute('aria-label'), level: Number(r.getAttribute('aria-level')), label: r.querySelector('.label-name')?.textContent.trim(), description: r.querySelector('.label-description')?.textContent.trim() || '',
          badge: (() => { for (const e of [r.querySelector('.monaco-icon-label'), r.querySelector('.label-name'), r.querySelector('.monaco-icon-label-container')]) { const c = e && getComputedStyle(e, '::after').content; if (c && c !== 'none' && c !== 'normal') return c.replace(/^"|"$/g, ''); } return ''; })(),
          logo: (bg.match(/logos\\/([a-z-]+)\\.svg/) || [])[1] || '', codicon: (icon?.className.match(/codicon-([a-z-]+)/) || [])[1] || '', expanded: r.getAttribute('aria-expanded') };
      });
    })()`);
    // The list once it has drawn every agent the checks below read, with its badge (30 s; the
    // checks then report what was there).
    const badged = (rs, label) => rs.filter(r => r.label === label).some(r => r.badge);
    let rows = await until(agentRows, rs => !!rs && rs.some(r => r.label === 'Needs you') && rs.some(r => r.label === 'grandchild task')
      && ['Refresh sessions once', 'Add a changelog entry', 'Migration dry-run', 'Watch the build'].every(l => badged(rs, l)), 30000, 200);
    s.note('agents view', rows);
    // Agent rows follow Needs you, so the last row with a label is the agent's own.
    const find = (label, from = rows) => from.filter(r => r.label === label).pop();
    const needsIdx = rows.findIndex(r => r.label === 'Needs you');
    const webIdx = rows.findIndex(r => r.label === 'web-app'), apiIdx = rows.findIndex(r => r.label === 'api-server');
    const needsItems = rows.slice(needsIdx + 1).filter(r => r.level === 2).slice(0, 1).map(r => r.label);
    // Needs you (what waits for an answer, AC-254) is the first row: the owner removed the counts row above it (AC-255).
    const countsRow = rows.find(r => /^\d+ (working|needs you|to review|reviewed|failed)( · |$)/.test(r.label || ''));
    check('the side bar shows Needs you first (no counts line), then agents by repository with native children nested',
      !countsRow && needsIdx === 0 && webIdx > 0 && apiIdx > 0 && needsItems.includes('Add a changelog entry') &&
      find('child task')?.level === 3 && find('grandchild task')?.level === 4 && find('Refresh sessions once')?.level === 2,
      { needsIdx, webIdx, apiIdx, needsItems, child: find('child task'), grandchild: find('grandchild task') });

    // The editor area has no agent rail.
    await cdp.command('Overseer: Open Overseer View');
    const dash = await cdp.webview(`document.body.dataset.ready === '1'`, 30000);
    const railless = await dash.eval(`!document.querySelector('.rail, .rail-list') && !!document.querySelector('.view-composer, .view-chat')`);
    check('the editor-area Overseer view has no agent rail of its own', railless);

    // Text budget: the Agents view's visible text (labels, descriptions, badges) for the same fixtures.
    // The account each agent runs on (AC-235, added after Gate J) is measured on its own too. The To
    // review group at the top (AC-254, the owner's request) lists agents the repositories
    // already show, so its rows are left out of the Gate J measure like the accounts.
    const accounts = [...new Set((s.ctl('state').profiles || []).flatMap(p => p.account ? [[p.account.plan, p.account.email].filter(Boolean).join(' · '), p.account.short, p.account.name] : []).concat(['Not signed in']))]
      .map(t => t.replace(/\s+/g, '')).filter(Boolean).sort((a, b) => b.length - a.length);
    const text = await cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      const drop = ${JSON.stringify(accounts)};
      let group = '';
      const inReview = r => { if (r.getAttribute('aria-level') === '1') group = r.querySelector('.label-name')?.textContent.trim(); return group === 'To review'; };
      return [...pane.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && !inReview(r) && !/^Agents: /.test(r.getAttribute('aria-label') || '')).map(r => drop.reduce((t, d) => t.split('·' + d).join('').split(d).join(''), r.innerText.replace(/\\s+/g, ''))).join('').length; })()`);
    check(`the Agents view's visible text stays within the Gate J agents budget (${BUDGET} characters)`, text <= BUDGET, { chars: text });

    // Logos and badges.
    check('rows carry provider logos (Claude Code) and codicons for programs; status shows as a row badge',
      find('Refresh sessions once')?.logo.startsWith('claudecode') && find('child task')?.logo.startsWith('claudecode') && find('Watch the build')?.codicon === 'terminal',
      { showcase: find('Refresh sessions once'), watch: find('Watch the build') });
    const nextGroupIdx = rows.findIndex((r, index) => index > needsIdx && r.level === 1);
    const needsRows = rows.slice(needsIdx + 1, nextGroupIdx < 0 ? rows.length : nextGroupIdx).filter(r => r.level === 2);
    check('Needs-you rows carry the provider mark too (Claude logo, program codicon) with the reason as text',
      needsRows.length >= 1 && needsRows.find(r => r.label === 'Add a changelog entry')?.logo.startsWith('claudecode') && find('Migration dry-run')?.codicon === 'terminal' && needsRows.every(r => r.description),
      needsRows.map(r => ({ label: r.label, logo: r.logo, codicon: r.codicon, description: r.description, badge: r.badge })));
    const badgeOf = label => find(label)?.badge;
    check('status badges: ✦ done and not reviewed yet (AC-254), ! needs you, ✕ failed, ● working', badgeOf('Refresh sessions once') === '✦' && badgeOf('Add a changelog entry') === '!' && badgeOf('Migration dry-run') === '✕' && badgeOf('Watch the build') === '●',
      ['Refresh sessions once', 'Add a changelog entry', 'Migration dry-run', 'Watch the build'].map(l => [l, badgeOf(l)]));
    const vsix = cp.execFileSync('unzip', ['-l', latestVsix()], { encoding: 'utf8' });
    const variants = ['claudecode', 'codex', 'opencode'].every(n => vsix.includes(`media/logos/${n}-light.svg`) && vsix.includes(`media/logos/${n}-dark.svg`)) && vsix.includes('NOTICE.md');
    check('the VSIX ships light and dark variants of each logo and the notices', variants);
    const theme = async name => { const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['workbench.colorTheme'] = name; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); };
    // Each theme once the list has redrawn its logo for it (15 s; the check reports what was there).
    const variant = t => /Light/.test(t) ? 'claudecode-light' : 'claudecode-dark';
    const shots = [];
    for (const t of ['Overseer Dark', 'Overseer Light', 'Default High Contrast']) {
      await theme(t); rows = await until(agentRows, rs => !!rs && find('Refresh sessions once', rs)?.logo === variant(t), 15000, 200);
      shots.push({ theme: t, logo: find('Refresh sessions once', rows)?.logo });
      await s.screenshot('sidebar-' + t.toLowerCase().replace(/ /g, '-'));
    }
    check('logos switch variant with the theme (light theme uses the light variant; dark and high contrast the dark one)',
      shots[0].logo === 'claudecode-dark' && shots[1].logo === 'claudecode-light' && shots[2].logo === 'claudecode-dark', shots);
    await theme('Overseer Dark');
    await until(agentRows, rs => !!rs && find('Refresh sessions once', rs)?.logo === 'claudecode-dark', 15000, 200);

    // The standalone app has no activity bar (STANDALONE-AC-03): its Needs-you count is the bell count in
    // the Overseer status bar item (read once both have drawn the same count, or after 15 s).
    const badgeNow = () => cdp.evalWorkbench(`(() => { const it = [...document.querySelectorAll('.statusbar-item')].find(e => /Overseer.*\\d+ active/.test(e.textContent) && e.querySelector('.codicon-bell-dot')); return it ? (it.textContent.match(/active\\s+(\\d+)/) || [])[1] : undefined; })()`);
    const pair = await until(async () => ({ attention: await badgeNow(), needs: (await agentRows())?.find(r => r.label === 'Needs you')?.description }), p => !!p.attention && p.attention === p.needs, 15000, 200);
    const attention = pair.attention, needsCount = pair.needs;
    check('the Overseer status bar\'s Needs-you count matches Needs you', attention && attention === needsCount, { badge: attention, needs: needsCount });

    // Hover actions: stop on a working agent, archive and pin on a finished one; all named.
    const hover = async label => {
      const pt = await cdp.waitFor(`(() => { const r = [...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === ${JSON.stringify(label)} && r.getAttribute('aria-level') === '2').pop(); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 80, y: b.top + b.height / 2 }; })()`, 10000, label);
      await cdp.move(pt.x, pt.y);
      // The row's actions once the hover has drawn them.
      return until(() => cdp.evalWorkbench(`(() => { const r = [...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === ${JSON.stringify(label)} && r.getAttribute('aria-level') === '2').pop();
        return [...r.querySelectorAll('.actions .action-label')].filter(a => a.offsetParent).map(a => ({ name: a.getAttribute('aria-label') || a.title, x: a.getBoundingClientRect().left + 8, y: a.getBoundingClientRect().top + 8 })); })()`), acts => acts?.length > 0, 10000, 100);
    };
    const onWatch = await hover('Watch the build');
    const onDone = await hover('Refresh sessions once');
    check('hover actions: Stop on a working agent; Archive and Pin to Grid on a finished one; each has a name',
      onWatch.some(a => a.name.startsWith('Stop')) && onDone.some(a => a.name.startsWith('Archive')) && onDone.some(a => a.name.startsWith('Pin to Grid')) && [...onWatch, ...onDone].every(a => a.name), { onWatch, onDone });
    await s.screenshot('hover-actions');
    // Pin by mouse.
    const pin = onDone.find(a => a.name.startsWith('Pin to Grid')); await cdp.click(pin.x, pin.y);
    const pinnedAfter = (await until(() => hover('Refresh sessions once'), acts => acts.some(a => a.name.startsWith('Unpin from Grid')), 20000)).some(a => a.name.startsWith('Unpin from Grid'));
    // Archive by keyboard: focus the row, Delete (⌘⌫ on macOS). The key goes to the row once
    // the Agents view has keyboard focus on it, not after a fixed time.
    // The agent's own row, in its repository (the last one: To review at the top lists it too, AC-254).
    const rowPt = await cdp.evalWorkbench(`(() => { const r = [...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === 'Split the payment service').pop(); const b = r.getBoundingClientRect(); return { x: b.left + 120, y: b.top + b.height / 2 }; })()`);
    await cdp.click(rowPt.x, rowPt.y);
    await until(() => cdp.evalWorkbench(`[...document.querySelectorAll('.monaco-list-row.selected')].some(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === 'Split the payment service')`), Boolean, 15000);
    // Agent selection can transfer focus into Audit. Give the native list focus so the
    // keyboard assertion exercises the Agents view's keybinding, independent of the palette.
    await cdp.evalWorkbench(`(() => {
      const row = [...document.querySelectorAll('.monaco-list-row.selected')].find(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === 'Split the payment service');
      row?.closest('.monaco-list')?.focus();
    })()`);
    const keyTarget = await until(() => cdp.evalWorkbench(`document.activeElement?.querySelector('.monaco-list-row.focused .label-name')?.textContent.trim() === 'Split the payment service'`), Boolean, 5000);
    if (!keyTarget) throw new Error('The selected Agents row did not receive keyboard focus');
    s.note('archive key goes to the focused Agents row', keyTarget);
    await cdp.key('Backspace', { meta: true });
    const archived = await until(() => s.ctl('state').tasks.find(t => t.id === runs.nested.task.id).archived_ms, Boolean, 20000);
    // The archive refresh rebuilds rows. Wait for it before clicking another row.
    await cdp.waitFor(`![...document.querySelectorAll('.monaco-list-row .label-name')].some(e => e.offsetParent && e.textContent.trim() === 'Split the payment service')`, 15000);
    // The context menu offers the rest.
    const ctx = await cdp.waitFor(`(() => {
      const label = [...document.querySelectorAll('.monaco-list-row .label-name')]
        .filter(e => e.checkVisibility() && e.textContent.trim() === 'Refresh sessions once').pop();
      if (!label) return null;
      const bounds = label.getBoundingClientRect();
      const x = bounds.left + Math.min(bounds.width / 2, 20);
      const y = bounds.top + bounds.height / 2;
      return label.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`, 15000, 'a hittable label for the pinned agent context menu');
    await cdp.click(ctx.x, ctx.y, { button: 'right' });
    const menu = await until(() => cdp.evalWorkbench(`[...document.querySelectorAll('.monaco-menu .action-item .action-label')].map(a => a.getAttribute('aria-label') || a.textContent.trim()).filter(Boolean)`), m => m.some(x => x.startsWith('Archive')), 15000);
    await cdp.key('Escape');
    check('pin by mouse, archive by keyboard (⌘⌫ in the Agents view), and the context menu offers Open to the Side, Open Review, Merge Back and the rest',
      pinnedAfter && !!archived && ['Open to the Side', 'Open Review', 'Merge Back…', 'Unpin from Grid', 'Archive'].every(x => menu.some(m => m.startsWith(x.replace('…', '')))), { pinnedAfter, archived: !!archived, menu });
    // The right-clicked row's Agent opens (and takes the keyboard) a moment later; let it land
    // before the command palette opens, or it takes the palette's focus mid-typing.
    await cdp.waitFor(`[...document.querySelectorAll('.part.editor .tab.active')].some(t => /^Agent: Refresh sessions once/.test(t.getAttribute('aria-label') || ''))`, 10000).catch(() => {});
    await delay(800);
    // Archived agents leave the list; with the Archived group's setting on they show at its bottom.
    rows = await agentRows();
    const hidden = !rows.some(r => r.label === 'Split the payment service');
    const showArchived = on => { const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['overseer.sideBar.showArchived'] = on; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); };
    showArchived(true);
    const withGroup = await until(agentRows, rs => !!rs && rs.some(r => r.label === 'Archived'), 15000, 200) || [];
    const at = withGroup.findIndex(r => r.label === 'Archived');
    const inArchive = withGroup.slice(at + 1).map(r => r.label);
    showArchived(false);
    await until(agentRows, rs => !!rs && rs.some(r => r.label === 'Watch the build') && !rs.some(r => r.label === 'Archived'), 15000, 200);
    check('archived agents leave the list and show in the Archived group at its bottom when its setting is on', hidden && at >= 0 && inArchive.includes('Split the payment service') && !inArchive.includes('Watch the build'), { hidden, inArchive });

    // Every row has a screen-reader label.
    rows = await agentRows();
    check('every row in the Agents view has a screen-reader label', rows.length > 5 && rows.every(r => r.aria && r.aria.length > 2), rows.map(r => r.aria));
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    for (const r of Object.values(runs)) { try { s.ctl('run.interrupt', { run_id: r.run.id }); } catch {} }
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
