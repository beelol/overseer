// Compare skills: drag a skill into the group, give it versions, and watch each use served the next
// version and saved under evals/skills/<skill>/<set>/. The REAL Claude Code CLI talks to the
// synthetic Messages API (fixtures/fake-anthropic) with a throwaway config folder and a fake key:
// no account, model, network or paid turn. Test skills only.
const fs = require('fs'), path = require('path'), { spawn, execFileSync } = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');

const skillText = (name, body) => `---\nname: ${name}\ndescription: Test skill ${name}.\n---\n${body}\n`;

/** A local mod with these skills, installed and turned on for all agents. */
function skillMod(s, id, name, skills) {
  const dir = path.join(s.root, 'skill-mods', id), sha = t => require('crypto').createHash('sha256').update(t).digest('hex');
  const files = [], entries = [];
  for (const skill of skills) {
    const text = skillText(skill, `${skill.toUpperCase()}-OWN`);
    fs.mkdirSync(path.join(dir, 'skills', skill), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', skill, 'SKILL.md'), text);
    files.push(`'skills/${skill}/SKILL.md'='${sha(text)}'`);
    entries.push(`[[skills.entries]]\nname='${skill}'\nentrypoint='skills/${skill}/SKILL.md'`);
  }
  fs.writeFileSync(path.join(dir, 'mod.toml'), `schema_version=1\nid='${id}'\nname='${name}'\nversion='1'\nsummary='Test skills'\nsource='fixture'\n[skills.files]\n${files.join('\n')}\n${entries.join('\n')}\n`);
  return installAndBind(s, dir);
}

/** Install a mod from this source and turn it on for all agents. */
function installAndBind(s, source) {
  const preview = s.ctl('mods.preview', { source, operation: 'install' });
  const version = s.ctl('mods.install', { preview_id: preview.id, fingerprint: preview.fingerprint, confirm: true }).version;
  const list = s.ctl('mods.list', {});
  s.ctl('mods.bind', { expected_revision: list.revision, binding: { mod_id: version.id, version: version.version, fingerprint: version.fingerprint, scope: { kind: 'all_agents' }, enabled: true } });
  return version;
}

/** The synthetic Messages API: each agent uses the skill once, then answers. */
function fakeApi(s, uses) {
  const script = [];
  for (let i = 0; i < uses; i++) script.push({ tool: { name: 'Skill', input: { skill: 'writing-aids:summarize' } } }, { text: `Summary ${i + 1}.` });
  const child = spawn('node', [path.join(repoRoot, 'fixtures/fake-anthropic/server.js'), '0'], { env: { ...process.env, FAKE_ANTHROPIC_SCRIPT: JSON.stringify(script), FAKE_ANTHROPIC_LOG: path.join(s.root, 'api.jsonl') }, stdio: ['ignore', 'pipe', 'ignore'] });
  return new Promise(resolve => child.stdout.once('data', d => resolve({ child, url: `http://127.0.0.1:${String(d).trim().split(' ')[1]}` })));
}

(async () => {
  const s = new Session('mods-compare-skills'); const result = { checks: [] }; let api;
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const claude = fs.realpathSync(execFileSync('sh', ['-c', 'command -v claude']).toString().trim());
    const repo = makeRepo(path.join(s.root, 'skills-repo'), { dirty: false });
    // This repository's own skill: listed, but a project skill cannot have versions.
    fs.mkdirSync(path.join(repo, '.claude/skills/lint-fix'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.claude/skills/lint-fix/SKILL.md'), skillText('lint-fix', 'LINT'));
    // The desktop Claude Code login's own folder (a test copy), with one skill of its own.
    const sys = path.join(s.root, 'sys');
    fs.mkdirSync(path.join(sys, '.claude/skills/release-notes'), { recursive: true });
    fs.writeFileSync(path.join(sys, '.claude/skills/release-notes/SKILL.md'), skillText('release-notes', 'NOTES-OWN'));
    api = await fakeApi(s, 3);
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-anthropic/claude-wrapper.sh'), OVERSEER_SYSTEM_HOME: sys,
      FAKE_CLAUDE_BIN: claude, FAKE_CLAUDE_URL: api.url, FAKE_CLAUDE_CONFIG: 'from-launch', FAKE_CLAUDE_ROOT: s.root,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG,FAKE_CLAUDE_ROOT', OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off' });
    const cdp = await s.connect(); await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 90000, 'extension activation');
    s.ctl('repo.add', { path: repo });
    skillMod(s, 'writing-aids', 'Writing aids', ['summarize', 'outline', 'proofread']);
    const none = installAndBind(s, 'bundled:clear-prose');
    const listed = s.ctl('mods.skills.list', { harness: 'claude', repo });
    check('a mod with three skills is three skills; a mod with none adds none', listed.pieces.filter(p => p.source.mod_id === 'writing-aids').length === 3 && !listed.pieces.some(p => p.source.mod_id === none.id), listed.pieces.map(p => p.name));

    await cdp.command('Overseer: Mods'); const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && [...document.querySelectorAll('#mod-menu button')].some(b => b.textContent === 'Compare skills')`, 20000, 'Mods menu');
    await view.eval(`[...document.querySelectorAll('#mod-menu button')].find(b => b.textContent === 'Compare skills').click()`);
    await view.waitFor(`document.querySelectorAll('#skill-group-palette .skg-chip').length >= 4`, 20000, 'Compare skills palette');
    const chips = await view.eval(`[...document.querySelectorAll('#skill-group-palette .skg-chip')].map(c => c.textContent)`);
    check('skills show by their name only', JSON.stringify(chips) === JSON.stringify(['outline', 'proofread', 'release-notes', 'summarize']), chips);

    // A real drag: the chip into the group.
    const drag = (from, to) => view.eval(`(() => {
      const src = ${from}, dst = ${to}; if (!src || !dst) return false;
      const dt = new DataTransfer(), r = dst.getBoundingClientRect(), at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 10, clientY: r.top + 10 };
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); dst.dispatchEvent(new DragEvent('dragover', at));
      dst.dispatchEvent(new DragEvent('drop', at)); src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })); return true; })()`);
    await drag(`document.querySelector('#skill-group-palette .skg-chip[data-name="summarize"]')`, `document.getElementById('skill-group-versions')`);
    await view.waitFor(`document.querySelector('#skill-groups h3:nth-of-type(2)')?.textContent === 'summarize' || [...document.querySelectorAll('#skill-groups h3')].some(h => h.textContent === 'summarize')`, 20000, 'group opened');
    check('dropping a skill opens its group with its own .md served next', await view.eval(`(() => { const rows=[...document.querySelectorAll('#skill-group-versions .skg-item')]; return rows.length===1 && rows[0].dataset.version==='own' && rows[0].textContent.includes('served next'); })()`));

    // Versions are .md files: two added (the Add versions… picker reads them the same way).
    for (const [label, body] of [['shorter', 'SUMMARIZE-SHORTER'], ['bullets', 'SUMMARIZE-BULLETS'], ['extra', 'SUMMARIZE-EXTRA']]) s.ctl('mods.skills.versions.add', { skill: 'summarize', text: skillText('summarize', body), label });
    await view.eval(`document.querySelector('#skill-group-palette .skg-chip[data-name="summarize"]').click()`);
    await view.waitFor(`document.querySelectorAll('#skill-group-versions .skg-item').length === 4`, 20000, 'versions listed');
    await view.eval(`document.querySelector('#skill-group-versions .skg-item[data-version="extra"] button').click()`);
    await view.waitFor(`document.querySelectorAll('#skill-group-versions .skg-item').length === 3`, 20000, 'version removed');
    const rows = await view.eval(`[...document.querySelectorAll('#skill-group-versions .skg-item')].map(r => r.dataset.version + ':' + r.querySelector('.skg-item-name').textContent)`);
    check('the group lists its own .md, then each version in serving order', JSON.stringify(rows) === JSON.stringify(['own:Its own .md', 'shorter:shorter', 'bullets:bullets']), rows);
    await view.eval(`document.getElementById('skill-groups').scrollIntoView({block:'start'})`); await delay(200);
    await modsScreenshot(s, 'compare-skills-group');

    // Three agents each use the skill once: own .md, shorter, bullets, in that order.
    for (const title of ['first', 'second', 'third']) {
      const run = s.ctl('task.create', { repo, harness: 'claude', model: 'claude-haiku-4-5', prompt: 'Summarize the README.', title, workspace_mode: 'worktree', permission_mode: 'acceptEdits' }).run_id
        || s.ctl('state', {}).runs.slice(-1)[0].id;
      await until(() => !['queued', 'starting', 'running'].includes(s.ctl('state', {}).runs.find(r => r.id === run)?.status), Boolean, 120000);
    }
    const bodies = fs.readFileSync(path.join(s.root, 'api.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l).body).filter(b => (b.tools || []).length).map(b => JSON.stringify(b.messages));
    const served = ['SUMMARIZE-OWN', 'SUMMARIZE-SHORTER', 'SUMMARIZE-BULLETS'].map(t => bodies.some(b => b.includes(t)));
    check('each use was served the next version under the one name', served.every(Boolean) && bodies.every(b => !b.includes('summarize-v')), served);
    await view.eval(`document.querySelector('#skill-group-palette .skg-chip[data-name="summarize"]').click()`);
    await view.waitFor(`document.querySelector('#skill-group-sets .skg-run')?.textContent.includes('complete')`, 20000, 'set listed');
    check('the finished set shows each version in the order served', await view.eval(`document.querySelector('#skill-group-sets .skg-run').textContent === 'set-01 · own .md → shorter → bullets · complete'`));
    await view.eval(`document.getElementById('skill-group-sets').scrollIntoView({block:'center'})`); await delay(300);
    await modsScreenshot(s, 'compare-skills-finished');

    // The results folder: evals/skills/<skill>/<set>/, one file per use.
    const root = path.join(s.home, 'evals', 'skills', 'summarize');
    const listing = [];
    const walk = (dir, depth = 0) => { for (const name of fs.readdirSync(dir).sort()) { const p = path.join(dir, name); const isDir = fs.statSync(p).isDirectory(); listing.push(`${'  '.repeat(depth)}${name}${isDir ? '/' : ''}`); if (isDir) walk(p, depth + 1); } };
    walk(root);
    const kept = fs.readdirSync(path.join(s.home, 'skill-versions', 'summarize')).sort();
    fs.writeFileSync(path.join(s.evidence, 'results-listing.txt'), `skill-versions/summarize/\n${kept.map(l => '  ' + l).join('\n')}\nevals/skills/summarize/\n${listing.map(l => '  ' + l).join('\n')}\n`);
    const files = fs.readdirSync(path.join(root, 'set-01')).sort();
    check('the set has one file per use and nothing else', JSON.stringify(files) === JSON.stringify(['1-own.json', '2-shorter.json', '3-bullets.json']), files);
    const use = JSON.parse(fs.readFileSync(path.join(root, 'set-01', '2-shorter.json'), 'utf8'));
    check('a use records its index of the count, the agent and the result its turn reported', use.index === 1 && use.count === 3 && use.version === 'shorter' && use.agent.tool === 'claude' && typeof use.agent.run_id === 'string'
      && use.result.outcome === 'finished' && Number.isInteger(use.result.duration_ms) && Array.isArray(use.result.usage) && !('summary' in use), use);
    const versions = JSON.parse(fs.readFileSync(path.join(s.home, 'skill-versions', 'summarize', 'versions.json'), 'utf8'));
    check('versions.json holds only the rotation: last index, count and the versions in order', JSON.stringify(Object.keys(versions)) === JSON.stringify(['last_index', 'count', 'versions']) && versions.count === 3 && versions.last_index === 2
      && JSON.stringify(versions.versions.map(v => v.file)) === JSON.stringify(['SKILL.md', 'shorter.md', 'bullets.md']), versions);
    fs.copyFileSync(path.join(s.home, 'skill-versions', 'summarize', 'versions.json'), path.join(s.evidence, 'versions.json'));
    fs.cpSync(root, path.join(s.evidence, 'results', 'summarize'), { recursive: true });

    const settingsFile = path.join(s.profile, 'User/settings.json');
    for (const theme of ['Overseer Dark', 'Overseer Light']) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); settings['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      await view.waitFor(`document.body.getAttribute('data-vscode-theme-name') === ${JSON.stringify(theme)}`, 20000);
      for (const width of [1440, 640]) {
        await setModsWidth(cdp, width); await delay(800);
        const audit = await view.eval(auditExpression()), overflow = await view.eval(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
        check(`${theme} at ${width}: Compare skills has no overflow or unnamed control`, !overflow && !audit.overflow?.length && !audit.unnamed?.length, { overflow, audit });
        await view.eval(`document.getElementById('skill-groups').scrollIntoView({block:'start'})`); await delay(200);
        await modsScreenshot(s, `compare-skills-${theme.toLowerCase().replace(/ /g, '-')}-${width}`);
      }
    }
    await clearModsWidth(cdp);
  } catch (e) { result.error = e.message; s.note('ERROR ' + e.stack); try { await s.screenshot('error'); } catch {} }
  finally { if (api) api.child.kill(); s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
