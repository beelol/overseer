// Packaged-UI scenario (fixtures only, no paid turn): each harness's own settings are built-in mods
// (mods RFC). The Mods list shows "Claude Code settings", "Codex settings" and
// "OpenCode settings" with the exact files of the account's folder and their
// on/off per scope (on for all agents, off for Overseer's session). Turning the Claude one off
// launches the next agent with `--setting-sources project,local`; reset restores the default.
// The agent's head names the built-in like any other mod and opens the Applied view, which says
// whether your settings reach the agent. Nothing under the account folder is written.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');
const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user'];

function tree(root) {
  const out = [];
  const walk = dir => { for (const name of fs.readdirSync(dir).sort()) { const p = path.join(dir, name), st = fs.lstatSync(p); out.push([path.relative(root, p), st.isFile() ? fs.readFileSync(p, 'utf8') : '', st.mtimeMs]); if (st.isDirectory()) walk(p); } };
  walk(root); return JSON.stringify(out);
}

(async () => {
  const s = new Session('builtin-mods'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    // The desktop-linked account's folders, with the owner's own files (fixtures).
    const systemHome = path.join(s.root, 'system-home');
    for (const [dir, file] of [['.claude', 'CLAUDE.md'], ['.claude', 'settings.json'], ['.codex', 'AGENTS.md'], ['.codex', 'config.toml']]) {
      fs.mkdirSync(path.join(systemHome, dir), { recursive: true }); fs.writeFileSync(path.join(systemHome, dir, file), `The owner's own ${file}\n`);
    }
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'max' }));
    const before = tree(systemHome);
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'echo');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_TEST_SYSTEM_HOME: systemHome, OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: mode, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE',
      // Like the daemon's own tests: no flagship Overtune, so the built-in is the only mod an agent's head names.
      OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off' });
    const cdp = await s.connect(); await s.waitOnline(90000);
    const runOf = id => s.ctl('state', { include_hidden: true }).runs.find(r => r.id === id);
    const settled = id => until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 30000, 200);
    const launched = id => { const dir = path.join(s.home, 'runs', id); const gens = fs.readdirSync(dir).filter(n => fs.existsSync(path.join(dir, n, 'launch.json'))).sort(); return JSON.parse(fs.readFileSync(path.join(dir, gens.at(-1), 'launch.json'), 'utf8')).args; };
    const sources = args => args.flatMap((a, i) => a === '--setting-sources' ? [args[i + 1]] : []);
    const claudeBuiltin = () => s.ctl('mods.list').builtin.find(v => v.id === 'claude-settings');

    await cdp.command('Overseer: Mods');
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    const ready = () => view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false'`, 10000);
    await view.waitFor(`document.querySelectorAll('#mod-builtins .mod-builtin').length === 3`, 20000);
    // Tags by role: Mods v2 (20e080f75) adds a source tag (Built-in) between the type and where it applies.
    const collapsed = await view.eval(`[...document.querySelectorAll('#mod-builtins .mod-builtin')].map(r => ({ open: r.dataset.open, tags: [...r.querySelectorAll('.mod-tag')].map(t => t.textContent), kind: r.querySelector('.mod-tag.mod-kind')?.textContent, applies: r.querySelector('.mod-tag.mod-applies')?.textContent, state: r.querySelector('.mod-tag.mod-on, .mod-tag.mod-off')?.textContent, switches: r.querySelectorAll('.mod-line > .mod-switch').length, on: r.querySelector('.mod-line > .mod-switch').getAttribute('aria-checked') }))`);
    check('each built-in is one collapsed list row: type Harness settings, its harness, on, with one switch', collapsed.every(r => r.open === '0' && r.kind === 'Harness settings' && /^On: All agents/.test(r.state) && r.switches === 1 && r.on === 'true') && collapsed[0].applies === 'Claude Code', collapsed);
    await modsScreenshot(s, 'builtin-mods-collapsed');
    await view.eval(`document.querySelectorAll('#mod-builtins .mod-head').forEach(h => h.click())`);
    await view.waitFor(`[...document.querySelectorAll('#mod-builtins .mod-builtin')].every(r => r.dataset.open === '1')`, 5000);
    const listed = await view.eval(`(() => { const rows = [...document.querySelectorAll('#mod-builtins .mod-builtin')]; return rows.map(r => ({ id: r.dataset.builtin, name: r.querySelector('.mod-name').textContent, text: r.textContent,
      scopes: [...r.querySelectorAll('.mod-binding')].map(n => [n.dataset.scope, n.dataset.enabled]), remove: [...r.querySelectorAll('button')].some(b => /Remove pinned/.test(b.textContent)) })); })()`);
    check('the Mods list shows the three built-ins by name', JSON.stringify(listed.map(r => r.name)) === JSON.stringify(['Claude Code settings', 'Codex settings', 'OpenCode settings']), listed.map(r => r.name));
    check("each card lists the exact files of the desktop-linked account's folder", listed[0].text.includes(path.join(systemHome, '.claude/CLAUDE.md')) && listed[0].text.includes(path.join(systemHome, '.claude/settings.json'))
      && listed[1].text.includes(path.join(systemHome, '.codex/AGENTS.md')) && listed[0].text.includes('Desktop-linked'), listed.map(r => r.text.slice(0, 400)));
    check('on for all agents and off for Overseer by default, at every built-in', listed.every(r => JSON.stringify(r.scopes) === JSON.stringify([['all_agents', 'true'], ['overseer', 'false']])), listed.map(r => r.scopes));
    check('built-ins cannot be removed, and the card says what off does per transport', listed.every(r => !r.remove) && listed[0].text.includes('--setting-sources project,local')
      && listed[1].text.includes('CODEX_HOME with login and sessions only') && listed[2].text.includes('Not applied on OpenCode'), listed.map(r => r.remove));
    check('the card promises read in place, never copied or written', listed.every(r => r.text.includes('never copies, changes or writes them')));
    await view.eval(`document.getElementById('mod-builtins').scrollIntoView()`); await modsScreenshot(s, 'builtin-mods-list');

    // Default on: a text-free Claude agent keeps your settings.
    const first = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Settings on', prompt: 'Inspect only' }).run.id;
    await settled(first);
    check('with "Claude Code settings" on, the agent launches with your user settings', sources(launched(first)).length === 0, launched(first));

    // Turn it off for all agents with the row's one switch.
    await view.eval(`(() => { const b = document.querySelector('#mod-builtins [data-mod="claude-settings"] .mod-line > .mod-switch'); if (!b || b.disabled || b.getAttribute('aria-checked') !== 'true') throw Error('missing switch'); b.click(); })()`);
    await until(() => claudeBuiltin().bindings.find(b => b.scope.kind === 'all_agents'), b => b && !b.enabled, 10000);
    // Owner (fa1a933d9, "Mods toggles only"): the scope rows no longer say 'changed from default';
    // the row shows off on its switch, its state tag and its Agents switch.
    await view.waitFor(`(() => { const r = document.querySelector('#mod-builtins [data-mod="claude-settings"]'); return r.querySelector('.mod-line > .mod-switch').getAttribute('aria-checked') === 'false' && r.querySelector('.mod-tag.mod-off')?.textContent === 'Off' && r.querySelector('.mod-binding[data-scope="all_agents"]')?.dataset.enabled === 'false'; })()`, 10000);
    const second = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Settings off', prompt: 'Inspect only' }).run.id;
    await settled(second);
    check('turned off for all agents, the next agent launches with project and local settings only', JSON.stringify(sources(launched(second))) === JSON.stringify(['project,local']), launched(second));
    await modsScreenshot(s, 'builtin-mods-claude-off');
    // Owner (fa1a933d9, "Mods toggles only"): no Reset to default control; the same switch turns it back on.
    check('Mods offers no Reset or Remove control on a built-in', !(await view.eval(`[...document.querySelectorAll('#mod-builtins button')].some(b => /Reset|Remove/.test(b.textContent))`)));
    await view.eval(`(() => { const b = document.querySelector('#mod-builtins [data-mod="claude-settings"] .mod-line > .mod-switch'); if (!b || b.disabled || b.getAttribute('aria-checked') !== 'false') throw Error('missing switch'); b.click(); })()`);
    await until(() => claudeBuiltin().bindings.find(b => b.scope.kind === 'all_agents'), b => b && b.enabled, 10000);
    await view.waitFor(`document.querySelector('#mod-builtins [data-mod="claude-settings"] .mod-line > .mod-switch')?.getAttribute('aria-checked') === 'true'`, 10000);
    await ready();
    check('the switch turns it back on for all agents', claudeBuiltin().bindings.some(b => b.scope.kind === 'all_agents' && b.enabled));
    // The daemon's reset (mods.unbind of the stored row) still restores the default row; no UI calls it now.
    const stored = claudeBuiltin().bindings.find(b => b.scope.kind === 'all_agents' && b.actor !== 'default');
    if (stored) s.ctl('mods.unbind', { binding_id: stored.id, expected_revision: s.ctl('mods.list').revision });
    await until(() => claudeBuiltin().bindings.filter(b => b.actor === 'default').length, n => n === 2, 10000);
    check('reset restores the default row', claudeBuiltin().bindings.filter(b => b.actor === 'default').length === 2);

    // The agent's head names the built-in like any other mod, and opens the Applied view.
    await cdp.command('Overseer: Switch Agent…'); await cdp.waitQuickTitle('Switch to agent'); await cdp.type('Settings on'); await delay(400); await cdp.key('Enter'); await delay(1500);
    const chat = await s.agentView(first, { view: 'chat', ms: 30000 });
    await chat.waitFor(`document.getElementById('agent-chat-meta-mods')?.textContent === 'Claude Code settings'`, 20000);
    const head = await chat.eval(`(() => { const m = document.getElementById('agent-chat-meta-mods'); return { text: m.textContent, title: m.title, inHead: m.parentElement.id === 'meta' }; })()`);
    check("the agent's head lists \"Claude Code settings\" with its state", head.inHead && /Claude Code settings: on/.test(head.title), head);
    await s.screenshot('agent-head-builtin-on');
    const off = s.ctl('mods.bind', { expected_revision: s.ctl('mods.list').revision, binding: { id: null, mod_id: 'claude-settings', version: '1', fingerprint: claudeBuiltin().fingerprint, scope: { kind: 'agent', run_id: first }, enabled: false } });
    await chat.waitFor(`document.getElementById('agent-chat-meta-mods')?.textContent === 'Claude Code settings off'`, 20000).catch(() => {});
    const headOff = await chat.eval(`document.getElementById('agent-chat-meta-mods')?.textContent`);
    check('turned off for this agent, the head says so (from its next turn)', headOff === 'Claude Code settings off' && !!off.binding, headOff);
    await s.screenshot('agent-head-builtin-off');
    await chat.eval(`document.getElementById('agent-chat-meta-mods').click()`);
    await view.waitFor(`document.body.textContent.includes('Harness settings') && document.body.textContent.includes('Claude Code settings · Off') && document.getElementById('mod-inspect-run')?.value === ${JSON.stringify(first)}`, 20000);
    check('the head opens the Applied view for this agent, saying the harness settings are off and why', await view.eval(`document.body.textContent.includes('Off: Claude Code loads project and local settings only')`));
    await view.eval(`[...document.querySelectorAll('#mods h2')].find(h => h.textContent === 'Applied to a turn')?.scrollIntoView()`); await modsScreenshot(s, 'applied-view-builtin');

    // Readable in both themes at a wide and a narrow width.
    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      for (const width of [1440, 640]) {
        // The width of the window hosting Mods (its own window in the standalone app).
        await setModsWidth(cdp, width); await delay(1200);
        const audit = await view.eval(auditExpression());
        const size = await view.eval(`({ width: innerWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })`);
        check(`${theme} at ${width}: built-in cards have named controls and no horizontal overflow`, !size.overflow && !audit.overflow?.length && !audit.unnamed?.length, { size, audit });
        await view.eval(`document.getElementById('mod-builtins').scrollIntoView()`); await modsScreenshot(s, `builtin-mods-${theme.toLowerCase().replace(/ /g, '-')}-${width}`);
      }
    }
    await clearModsWidth(cdp);
    check('nothing under the account folder was written', tree(systemHome) === before);
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
