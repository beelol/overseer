// Compare skills: drag skills into a sequence, start the group, watch its sets finish, and find
// each set in evals/skills/<group>/<set>/. Fake OpenCode host and test skills only: no account,
// model, network or paid turn.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const { setModsWidth, clearModsWidth, modsScreenshot } = require('./mods-window');

/** A local mod with one skill, previewed and installed (installation never turns it on). */
function skillMod(s, id, name, skill) {
  const dir = path.join(s.root, 'skill-mods', id);
  fs.mkdirSync(path.join(dir, 'skills', skill), { recursive: true });
  const text = `---\nname: ${skill}\ndescription: Test skill ${skill}\n---\nAnswer in one line.\n`;
  fs.writeFileSync(path.join(dir, 'skills', skill, 'SKILL.md'), text);
  const sha = require('crypto').createHash('sha256').update(text).digest('hex');
  fs.writeFileSync(path.join(dir, 'mod.toml'), `schema_version=1\nid='${id}'\nname='${name}'\nversion='1'\nsummary='Test skills'\nsource='fixture'\n[skills.files]\n'skills/${skill}/SKILL.md'='${sha}'\n[[skills.entries]]\nname='${skill}'\nentrypoint='skills/${skill}/SKILL.md'\n`);
  const preview = s.ctl('mods.preview', { source: dir, operation: 'install' });
  return s.ctl('mods.install', { preview_id: preview.id, fingerprint: preview.fingerprint, confirm: true }).version;
}

(async () => {
  const s = new Session('mods-compare-skills'); const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'skills-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' }); s.install(process.env.MODS_VSIX || latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude',
      OVERSEER_OPENCODE_PATH: path.join(repoRoot, 'fixtures/fake-harness/opencode-skills-fixture.mjs'),
      MOD_SKILL_CAPTURE: path.join(s.root, 'skill-capture.jsonl'), MOD_NATIVE_LOG: path.join(s.root, 'native-log.jsonl'),
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'MOD_SKILL_CAPTURE,MOD_NATIVE_LOG', OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off' });
    const cdp = await s.connect(); await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 90000, 'extension activation');
    s.ctl('repo.add', { path: repo });
    const terse = skillMod(s, 'terse-answers', 'Terse answers', 'be-terse');
    const plain = skillMod(s, 'plain-answers', 'Plain answers', 'be-plain');

    await cdp.command('Overseer: Mods'); const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
    if (!view) throw new Error('Mods webview did not open');
    await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && [...document.querySelectorAll('#mod-menu button')].some(b => b.textContent === 'Compare skills')`, 20000, 'Mods menu');
    await view.eval(`[...document.querySelectorAll('#mod-menu button')].find(b => b.textContent === 'Compare skills').click()`);
    await view.waitFor(`!!document.getElementById('skill-group-palette')`, 20000, 'Compare skills section');
    check('the palette offers each skill mod and the run without a skill', await view.eval(`(() => { const keys=[...document.querySelectorAll('#skill-group-palette .skg-chip')].map(c=>c.dataset.key); return keys.includes(${JSON.stringify(terse.fingerprint)}) && keys.includes(${JSON.stringify(plain.fingerprint)}) && keys.includes('none'); })()`));
    await view.eval(`document.getElementById('skill-groups').scrollIntoView({block:'start'})`); await delay(200);
    await modsScreenshot(s, 'compare-skills-empty');

    // Real drag events: chip -> sequence, then a reorder inside the sequence.
    const drag = (from, to, below = true) => view.eval(`(() => {
      const src = ${from}, dst = ${to}; if (!src || !dst) return false;
      const dt = new DataTransfer(), r = dst.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 10, clientY: ${below} ? r.bottom - 2 : r.top + 2 };
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', at));
      dst.dispatchEvent(new DragEvent('drop', at));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return true; })()`);
    const chip = key => `document.querySelector('#skill-group-palette .skg-chip[data-key=${JSON.stringify(key)}]')`;
    const list = `document.getElementById('skill-group-sequence')`;
    const sequence = () => view.eval(`[...document.querySelectorAll('#skill-group-sequence .skg-item')].map(i => i.dataset.key)`);
    await drag(chip(plain.fingerprint), list); await delay(150);
    await drag(chip('none'), list); await delay(150);
    await drag(chip(terse.fingerprint), list); await delay(150);
    check('dropping chips builds the sequence in drop order', JSON.stringify(await sequence()) === JSON.stringify([plain.fingerprint, 'none', terse.fingerprint]), await sequence());
    await drag(`document.querySelector('#skill-group-sequence .skg-item[data-key=${JSON.stringify(terse.fingerprint)}]')`, `document.querySelector('#skill-group-sequence .skg-item')`, false); await delay(150);
    check('dragging a row above the first moves it to the top', JSON.stringify(await sequence()) === JSON.stringify([terse.fingerprint, plain.fingerprint, 'none']), await sequence());
    await view.eval(`document.querySelector('#skill-group-sequence .skg-item[data-key="none"] button[aria-label^="Move up"]').click()`); await delay(150);
    await view.eval(`document.querySelector('#skill-group-sequence .skg-item[data-key="none"] button[aria-label^="Move down"]').click()`); await delay(150);
    check('the row buttons reorder without a mouse drag', JSON.stringify(await sequence()) === JSON.stringify([terse.fingerprint, plain.fingerprint, 'none']), await sequence());
    check('the set plan shows each set starting one skill later', await view.eval(`document.querySelector('.skg-plan')?.textContent.includes('1: A B C · 2: B C A · 3: C A B')`));

    const fill = (label, value) => view.eval(`(() => { const f=document.getElementById('skill-group-form'); const n=[...f.querySelectorAll('label')].find(l=>l.querySelector('span')?.textContent===${JSON.stringify(label)}).querySelector('input,select,textarea'); n.value=${JSON.stringify(value)}; n.dispatchEvent(new Event(n.tagName==='SELECT'?'change':'input',{bubbles:true})); })()`);
    // An unready form says what is missing and starts nothing.
    await view.eval(`document.getElementById('skill-group-start').click()`); await delay(300);
    check('a missing name is said in plain words', await view.eval(`document.querySelector('.skg-problem')?.textContent === 'Give the group a name.'`));
    await fill('Group name', 'Terse vs plain'); await fill('Repository', repo); await fill('Account and tool', 'system-opencode');
    await fill('Model', 'fixture/model'); await fill('Task every skill runs', 'Summarise the README in one line.');
    await view.eval(`document.getElementById('skill-groups').scrollIntoView({block:'start'})`); await delay(200);
    await modsScreenshot(s, 'compare-skills-sequence');

    await view.eval(`document.getElementById('skill-group-start').click()`);
    const made = await until(() => s.ctl('mods.compare_skills.list').groups.find(g => g.name === 'Terse vs plain'), Boolean, 20000);
    check('Start creates the group from the dragged sequence', made && made.variants.map(v => v.fingerprint ?? 'none').join() === [terse.fingerprint, plain.fingerprint, 'none'].join() && made.sets === 3, made && { variants: made.variants, sets: made.sets });
    const done = await until(() => { const g = s.ctl('mods.compare_skills.get', { group_id: made.id }); return ['completed', 'incomplete', 'cancelled'].includes(g.state) && g; }, Boolean, 120000);
    check('the daemon runs every set to the end with no window action', done?.state === 'completed' && done.runs.every(r => r.state === 'completed'), done && { state: done.state, runs: done.runs.map(r => `${r.set_name} ${r.variant} ${r.state} ${r.reason || ''}`) });
    await view.waitFor(`[...document.querySelectorAll('[data-skill-group]')].some(c => c.textContent.includes('Finished · 3 sets'))`, 20000, 'finished card');
    check('the card shows each set in its order', await view.eval(`(() => { const c=document.querySelector('[data-skill-group]'); const order=set=>[...c.querySelectorAll('.skg-set[data-set="'+set+'"] .skg-run .skg-letter')].map(n=>n.textContent).join(''); return order('set-01')==='ABC' && order('set-02')==='BCA' && order('set-03')==='CAB' && c.textContent.includes('By skill'); })()`));
    check('the prompt and account stay out of the window', !await view.eval(`document.body.textContent.includes('Summarise the README in one line.') || document.body.textContent.includes('system-opencode')`));
    await view.eval(`(() => { const c=document.querySelector('[data-skill-group]'); c.querySelector('details') && (c.querySelector('details').open = true); c.scrollIntoView({block:'start'}); })()`); await delay(300);
    await modsScreenshot(s, 'compare-skills-finished');

    // The results folder: evals/skills/<group>/<set>/, one file per run and a summary.
    const root = path.join(s.home, 'evals', 'skills', 'terse-vs-plain');
    const listing = [];
    const walk = (dir, depth = 0) => { for (const name of fs.readdirSync(dir).sort()) { const p = path.join(dir, name); const isDir = fs.statSync(p).isDirectory(); listing.push(`${'  '.repeat(depth)}${name}${isDir ? '/' : ''}`); if (isDir) walk(p, depth + 1); } };
    walk(root);
    fs.writeFileSync(path.join(s.evidence, 'results-listing.txt'), `evals/skills/terse-vs-plain/\n${listing.map(l => '  ' + l).join('\n')}\n`);
    const sets = ['set-01', 'set-02', 'set-03'].map(set => fs.readdirSync(path.join(root, set)).sort());
    check('each set has its own folder with one file per run and a summary', done?.folder === root && sets.every(files => files.length === 4 && files.includes('summary.json')), { folder: done?.folder, sets });
    const firsts = ['set-01', 'set-02', 'set-03'].map(set => JSON.parse(fs.readFileSync(path.join(root, set, 'summary.json'), 'utf8')).order[0]);
    check('every skill goes first once across the three sets', firsts.join('') === 'ABC', firsts);
    const sample = JSON.parse(fs.readFileSync(path.join(root, 'set-02', '1-B-plain-answers.json'), 'utf8'));
    check('a run file holds its skill, prompt, outcome, duration, tokens and answer', sample.variant.name === 'Plain answers' && sample.prompt === 'Summarise the README in one line.' && sample.outcome === 'completed' && Number.isInteger(sample.duration_ms) && sample.tokens && typeof sample.final_answer === 'string', { variant: sample.variant, outcome: sample.outcome });
    fs.cpSync(root, path.join(s.evidence, 'results', 'terse-vs-plain'), { recursive: true });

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
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); await s.quit(); s.stopDaemon(); const failed = result.error || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
