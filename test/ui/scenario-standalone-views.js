// Views from checked JSON, in the standalone app: a reply's ```overseer-ui block is checked against
// the view schema and drawn as native UI in the agent's chat and in the Overseer chat; a block that
// fails the check stays code with its first problem in words; Edit opens the view editor, which
// redraws as the JSON changes and lists every problem by path while keeping the last valid view.
//
// The agent and Overseer are the REAL installed Claude Code CLI on PATH against
// the repo's synthetic Messages API (fixtures/fake-anthropic/server.js: scripted replies, no account,
// no paid turn). The agent's reply carries the view a real model wrote when given the schema: the
// view data in fixtures/transcripts/session-refresh-view.json.
// Pictures in Overseer Dark and Light. Hidden isolated test host only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

const G = require('../../extension/media/genui.js');

function recordedReply() {
  const view = fs.readFileSync(path.join(repoRoot, 'fixtures/transcripts/session-refresh-view.json'), 'utf8');
  return ['```overseer-ui', view, '```'].join('\n');
}
async function fakeApi(s, name, script) {
  const api = cp.spawn(process.execPath, [path.join(repoRoot, 'fixtures/fake-anthropic/server.js'), '0'], { env: { ...process.env, FAKE_ANTHROPIC_SCRIPT: JSON.stringify(script),
    FAKE_ANTHROPIC_LOG: path.join(s.root, `${name}-api.jsonl`) }, stdio: ['ignore', 'pipe', 'ignore'] });
  const port = await new Promise((resolve, reject) => { api.stdout.once('data', d => resolve(String(d).trim().replace('listening ', ''))); api.once('exit', () => reject(new Error(`the ${name} API stopped`))); });
  return { api, url: `http://127.0.0.1:${port}` };
}

(async () => {
  const s = new Session('standalone-views'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const claude = fs.realpathSync(cp.execFileSync('sh', ['-c', 'command -v claude']).toString().trim());
  const apis = [];
  let cdp;
  try {
    const reply = recordedReply();
    const invalid = JSON.stringify({ overseer_ui: 1, blocks: [{ type: 'diagram', nodes: [{ id: 'coordinator', label: 'Coordinator' }], edges: [{ from: 'coordinator', to: 'tabs' }] }] });
    const agent = await fakeApi(s, 'agent', [{ text: `${reply}\n\nAnd a view that does not pass the check, so you can see what happens:\n\n\`\`\`overseer-ui\n${invalid}\n\`\`\`` }]);
    const overseer = await fakeApi(s, 'overseer', [{ text: `Here is where it stands, every kind of block:\n\n\`\`\`overseer-ui\n${JSON.stringify(G.SAMPLE, null, 2)}\n\`\`\`` }]);
    apis.push(agent.api, overseer.api);
    const repo = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    // The agent (in the repository) and Overseer (in its own folder) each talk to their own API;
    // the account's sign-in reads as the fixture's. Every other call is the real CLI.
    const wrapper = path.join(s.root, 'claude');
    fs.writeFileSync(wrapper, `#!/bin/sh\n[ "$1" = "auth" ] && exec "${process.execPath}" "${path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js')}" "$@"\ncase "$PWD" in "${fs.realpathSync(repo)}"*|"${repo}"*) FAKE_CLAUDE_URL="${agent.url}" ;; *) FAKE_CLAUDE_URL="${overseer.url}" ;; esac\nexport FAKE_CLAUDE_URL\nexec "${path.join(repoRoot, 'fixtures/fake-anthropic/claude-wrapper.sh')}" "$@"\n`, { mode: 0o755 });
    const config = path.join(s.root, 'claude-config'); fs.mkdirSync(config, { recursive: true });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: wrapper, FAKE_CLAUDE_BIN: claude, FAKE_CLAUDE_CONFIG: config, OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system'), OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FAKE_CLAUDE_BIN,FAKE_CLAUDE_CONFIG',
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off' });
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
    const away = async () => { await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' }, cdp.workbench).catch(() => {}); await delay(700); };
    const theme = async (name, view) => {
      await s.colorTheme(cdp, name, name === 'Overseer Light' ? `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')` : `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await view.waitFor(name === 'Overseer Light' ? bright : `!${bright}`, 20000, `drawn in ${name}`);
    };

    // ---------- The agent's reply: the recorded view drawn natively, the invalid one kept as code.
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    const title = 'Session refresh status';
    const id = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', model: 'claude-haiku-4-5', title, prompt: 'Show me where the session refresh work stands.', workspace_mode: 'current' }).run.id;
    const done = await until(() => s.ctl('state').runs.find(r => r.id === id), r => r && !['queued', 'starting', 'running'].includes(r.status), 90000, 250);
    check('the agent (the real Claude Code CLI) finished its turn', done.status === 'completed', { status: done.status, reason: done.exit_reason });
    await s.selectRun(id);
    const chat = await s.agentView(id, { view: 'chat' });
    await chat.waitFor(`!!document.querySelector('#conv .genui .genui-diagram-svg')`, 30000);
    const drawn = await chat.eval(`(() => { const g = document.querySelector('#conv .genui');
      return { title: g.querySelector('.genui-title')?.textContent, blocks: [...g.querySelectorAll('.genui-block')].map(b => b.className.replace('genui-block ', '')),
        nodes: g.querySelectorAll('.genui-node').length, edges: g.querySelectorAll('.genui-edge').length, rows: g.querySelectorAll('.genui-table tbody tr').length, bars: g.querySelectorAll('[role=progressbar]').length,
        unsafe: document.querySelectorAll('#conv .genui script, #conv .genui iframe, #conv .genui a, #conv .genui img, #conv .genui [onclick]').length,
        invalid: document.querySelector('#conv .genui-invalid')?.textContent || '', invalidStaysCode: !!document.querySelector('#conv .genui-invalid')?.previousElementSibling?.classList.contains('codeblock') }; })()`);
    check('the view a real model wrote is drawn natively: its diagram, table and progress bars', drawn.title === 'Shared session refresh' && drawn.blocks.join() === 'genui-diagram,genui-table,genui-progress'
      && drawn.nodes === 6 && drawn.edges === 5 && drawn.rows === 2 && drawn.bars === 2 && drawn.unsafe === 0, drawn);
    check('a view that fails the check stays code, with its first problem in words at its path', drawn.invalidStaysCode && drawn.invalid === 'This view could not be drawn: .blocks[0].edges[0].to: No node "tabs".', drawn.invalid);
    await chat.eval(`document.querySelector('#conv .genui-host').scrollIntoView({ block: 'start' })`); await delay(400);
    await away(); await s.screenshot('agent-view-dark');
    await theme('Overseer Light', chat);
    await away(); await s.screenshot('agent-view-light');
    await chat.eval(`document.querySelector('#conv .genui-invalid').scrollIntoView({ block: 'center' })`); await delay(400);
    await away(); await s.screenshot('agent-invalid-light');

    // ---------- Overseer's own reply: the same drawing in the Overseer chat, every kind of block.
    s.ctl('overseer.send', { text: 'Where does the session refresh work stand?', surface: 'ctl', harness: 'claude' });
    await until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 90000, 250);
    const overseerChat = await s.editorView(`!!document.querySelector('#home-conv .genui .genui-chart-svg')`, 45000).catch(() => null);
    const kinds = overseerChat && await overseerChat.eval(`[...document.querySelectorAll('#home-conv .genui .genui-block')].map(b => b.className.replace('genui-block ', '')).join()`);
    check("Overseer's own reply draws its view in the Overseer chat: diagram, table, chart, progress and checklist", kinds === 'genui-diagram,genui-table,genui-chart,genui-progress,genui-checklist', kinds);
    if (overseerChat) {
      await overseerChat.eval(`document.querySelector('#home-conv .genui').scrollIntoView({ block: 'start' })`); await delay(400);
      await away(); await s.screenshot('overseer-chat-light');
      await theme('Overseer Dark', overseerChat);
      await away(); await s.screenshot('overseer-chat-dark');
    } else await theme('Overseer Dark', chat);

    // ---------- Edit: the view editor, holding this view's JSON, redraws as it changes.
    await chat.eval(`document.querySelector('#conv .genui-edit').click()`);
    const ed = await cdp.webview(`document.body.dataset.tool === 'genui' && document.getElementById('genui-preview')?.dataset.valid === 'true'`, 30000);
    const loaded = await ed.eval(`document.getElementById('genui-json').value.includes('Shared session refresh')`);
    await ed.eval(`(() => { const t = document.getElementById('genui-json'); const v = JSON.parse(t.value); v.title = 'Edited in the view editor'; v.blocks[2].items[0].value = 20; t.value = JSON.stringify(v, null, 2); t.dispatchEvent(new Event('input')); })()`);
    const redrawn = await ed.waitFor(`document.querySelector('#genui-preview .genui-title')?.textContent === 'Edited in the view editor' && document.querySelector('#genui-preview [role=progressbar]')?.getAttribute('aria-valuenow') === '20'`, 5000).catch(() => false);
    check('Edit opens the view editor holding this view; a change redraws the preview', loaded && redrawn, { loaded, redrawn });
    await s.inToolWindow(/View editor/, async () => { await away(); await s.screenshot('editor-dark'); });
    await ed.eval(`(() => { const t = document.getElementById('genui-json'); const v = JSON.parse(t.value); v.script = 'alert(1)'; v.blocks[0].nodes[0].tone = '#ff0000'; t.value = JSON.stringify(v, null, 2); t.dispatchEvent(new Event('input')); })()`);
    const problems = await ed.waitFor(`document.getElementById('genui-preview').dataset.valid === 'false' && [...document.querySelectorAll('#genui-problems li')].map(li => li.textContent)`, 5000).catch(() => []);
    const kept = await ed.eval(`document.querySelector('#genui-preview .genui-title')?.textContent`);
    check('each problem is listed by path, and the last valid view stays', problems.includes('.script Unknown field "script".') && problems.includes('.blocks[0].nodes[0].tone One of neutral, running, done, waiting, failed.') && kept === 'Edited in the view editor', { problems, kept });
    await theme('Overseer Light', ed);
    await s.inToolWindow(/View editor/, async () => { await away(); await s.screenshot('editor-problems-light'); });
  } catch (e) {
    check('no error', false, String(e && e.stack || e));
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    for (const api of apis) { try { api.kill(); } catch {} }
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    s.writeLog();
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? `standalone-views FAIL: ${failed.map(c => c.name).join('; ')}` : `standalone-views: ${result.checks.length} checks PASS`);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
