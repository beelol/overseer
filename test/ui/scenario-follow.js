// Current AC74/149 Follow and manual Diffs: actual OpenCode with a loopback mock, no paid model.
// Preserve three-file/distant-line movement, manual viewport/selection during live edits,
// independent primary chat, Chat on explicit selection, and deliberate Follow resumption.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, startMock, openCodeConfig, latestVsix, delay, until, git } = require('./harness');
// The standalone fixture daemon disables OpenCode unless a scenario names it; this one runs a mock OpenCode profile.
const openCodeForStandalone = s => { if (!s.standalone) return {}; try { return { OVERSEER_OPENCODE_PATH: require('child_process').execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim() }; } catch { return {}; } };
(async () => {
  const s = new Session('follow'), result = { checks: [], samples: {} };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let followedRun, observedFrame;
  const gate = path.join(s.root, 'follow-step');
  const release = step => fs.writeFileSync(`${gate}.${step}`, 'open');
  const mock = startMock(s.root, { MOCK_STEP_DELAY_MS: '2000', MOCK_FOLLOW_STEP_GATE: gate });
  try {
    const repo = makeRepo(path.join(s.root, 'follow-repo'), { dirty: false });
    fs.writeFileSync(path.join(repo, 'c.txt'), fs.readFileSync(path.join(repo, 'a.txt')));
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'three files');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'window.dialogStyle': 'custom' });
    s.install(latestVsix()); s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', ...openCodeForStandalone(s) });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'extension');
    const profile = s.ctl('profile.create', { name: 'OpenCode mock', harness: 'opencode' });
    fs.mkdirSync(path.join(profile.home, 'config/opencode'), { recursive: true });
    fs.writeFileSync(path.join(profile.home, 'config/opencode/opencode.json'), openCodeConfig(await mock.port()));
    const other = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "sed -i '' 's/^L7: original$/L7: other agent/' a.txt"], prompt: '', title: 'Other agent' });
    const done = await until(() => s.ctl('state').runs.find(r => r.id === other.run.id)?.status, status => status === 'completed', 20000, 100);
    if (done !== 'completed') throw Error('Other fixture did not complete');
    const task = s.ctl('task.create', { repo, harness: 'opencode', profile_id: profile.id, model: 'mock/mock-coder', prompt: 'sequence3 14', title: 'Three files' });
    followedRun = task.run.id;
    const open = async run => { await s.selectRun(run.id); return s.agentView(run.id); };
    const toView = async (frame, view) => { const p = await s.webviewPoint(frame, `#view-mode [data-view="${view}"]`); await cdp.click(p.x, p.y); await frame.waitFor(`document.body.dataset.view === ${JSON.stringify(view)}`, 10000); };
    const activity = () => s.ctl('events.list', { run_id: task.run.id, limit: 2000 }).events.filter(e => e.kind === 'file_activity').length;
    let frame = await open(task.run); observedFrame = frame;
    check('explicit managed-agent selection opens Chat', await frame.eval(`document.body.dataset.view === 'chat'`));
    const primary = await s.editorView(`!!window.__overseer && window.__overseer.mode() === 'composer'`);
    await toView(frame, 'follow');
    const following = () => frame.eval(String.raw`(() => {
      const host = document.getElementById('follow-editor'), box = host.getBoundingClientRect();
      const visible = [...host.querySelectorAll('.view-line')].filter(e => { const r=e.getBoundingClientRect();return r.bottom>box.top && r.top<box.bottom; }).map(e => Number((e.textContent.replace(/\u00a0/g,' ').match(/^L(\d+):/)||[])[1])).filter(Number.isFinite);
      const target = document.body.dataset.followShown || '';
      return { view:document.body.dataset.view, path:document.body.dataset.followPath, source:document.body.dataset.followSource, line:Number(target.split(':')[1]), first:Math.min(...visible), last:Math.max(...visible) };
    })()`);
    const expected = [['a.txt', 20], ['b.txt', 280], ['c.txt', 60],
      ['a.txt', 240], ['b.txt', 150], ['c.txt', 200]];
    const seen = [];
    for (const [step, [file, line]] of expected.entries()) {
      release(step);
      const visible = value => value.view === 'follow' && value.source === 'agent' &&
        value.path === file && value.line === line && value.first <= line && line <= value.last;
      const sample = await until(following, visible, 15000, 100);
      seen.push({ ...sample, visible: visible(sample) });
    }
    result.samples.follow = seen;
    check('Follow actually reveals distant reported lines across all three files', seen.every(sample => sample.visible), seen);
    await s.screenshot('following');

    // Passive evidence retains the first native click and original deadline.
    await frame.eval(`(() => {
      window.__followPointerTrace = [];
      const ids = new WeakMap(); let sequence = 0;
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        document.addEventListener(type, event => {
          const target = event.target.closest?.('#tree .file');
          if (!target) return;
          if (!ids.has(target)) ids.set(target, ++sequence);
          window.__followPointerTrace.push({type, path:target.dataset.path, node:ids.get(target),
            connected:target.isConnected, view:document.body.dataset.view,
            selected:document.querySelector('#tree .file.active')?.dataset.path});
        }, {capture:true, passive:true});
      }
    })()`);
    await toView(frame, 'diffs');
    await frame.waitFor(`!!document.querySelector('#tree .file[data-path="b.txt"]')`, 10000);
    const selected = await s.webviewPoint(frame, '#tree .file[data-path="b.txt"]'); await cdp.click(selected.x, selected.y);
    // The navigator click chooses the file. Set the reader's position only
    // after its diff is rendered, so a loading placeholder cannot set the baseline.
    await frame.waitFor(`(() => {
      const row = [...document.querySelectorAll('#diffs .diff-file')].find(item => item.querySelector('.file-path')?.textContent.trim() === 'b.txt');
      return document.querySelector('#tree .file.active')?.dataset.path === 'b.txt' &&
        row?.dataset.loadState === 'rendered' && row.getAttribute('aria-busy') === 'false';
    })()`, 15000);
    await frame.eval(`(() => {
      const diffs = document.getElementById('diffs');
      const row = [...diffs.querySelectorAll('.diff-file')].find(item => item.querySelector('.file-path')?.textContent.trim() === 'b.txt');
      diffs.scrollTop = row.offsetTop;
    })()`);
    let readingLine;
    const manual = () => frame.eval(String.raw`(() => {
      const d=document.getElementById('diffs'), box=d.getBoundingClientRect();
      const row=[...d.querySelectorAll('.diff-file')].find(e=>e.getBoundingClientRect().bottom>box.top+1);
      const top=Math.max(box.top,row?.querySelector('.file-header').getBoundingClientRect().bottom || box.top);
      const visible=row?[...row.querySelectorAll('.editor.modified .view-line')].filter(e=>{const r=e.getBoundingClientRect();if(e.closest('.view-zones')||r.bottom<=top||r.top>=box.bottom||!/^L[0-9]+:/.test(e.textContent.replaceAll(String.fromCharCode(160),' ')))return false;const hit=document.elementFromPoint(Math.min(r.left+10,box.right-10),(Math.max(r.top,top)+Math.min(r.bottom,box.bottom))/2);return !!hit&&e.contains(hit);}):[];
      const number=e=>Number(e.textContent.replaceAll(String.fromCharCode(160),' ').match(/^L([0-9]+):/)[1]);
      const wanted=${Number.isFinite(readingLine)?readingLine:'null'};
      const line=wanted===null?visible[0]:visible.find(e=>number(e)===wanted);
      return { view:document.body.dataset.view, top:Math.round(d.scrollTop), path:row?.querySelector('.file-path')?.textContent, fileY:row?Math.round(row.getBoundingClientRect().top-box.top):null, line:line?number(line):null, lineY:line?Math.round(line.getBoundingClientRect().top-box.top):null, ready:row?.dataset.loadState==='rendered'&&row.getAttribute('aria-busy')==='false', firstVisible:visible[0]?number(visible[0]):null, selected:document.querySelector('#tree .file.active')?.dataset.path };
    })()`);
    // Monaco first renders the whole file, then folds unchanged regions. The
    // baseline must be the selected file's settled glyph, not that loading frame.
    let baseline, stableBaseline = 0;
    const m0 = await until(async () => {
      const value = await manual();
      const ready = value.ready && value.path === 'b.txt' && value.selected === 'b.txt' && value.top > 0 && value.line !== null;
      const key = ready ? JSON.stringify([value.top, value.line, value.lineY]) : undefined;
      stableBaseline = key ? (key === baseline ? stableBaseline + 1 : 1) : 0;
      baseline = key;
      return value;
    }, () => stableBaseline >= 3, 10000, 100);
    if (stableBaseline < 3) throw new Error(`No settled b.txt reading baseline: ${JSON.stringify(m0)}`);
    const edits0 = activity(), samples = []; readingLine = m0.line;
    // The 250 ms samples below land between tasks only by chance. Also read the reading line at
    // every task boundary in the page, where a scroll set ahead of Monaco's next drawn frame shows.
    await frame.eval(String.raw`(() => {
      const d=document.getElementById('diffs'), wanted='L${m0.line}:', lineY=${m0.lineY};
      const state=window.__readingTicks={ticks:0,moved:[],stop:false};
      const tick=()=>{ if(state.stop)return; state.ticks++;
        const line=[...d.querySelectorAll('.editor.modified .view-line')].find(e=>!e.closest('.view-zones')&&e.textContent.replaceAll(String.fromCharCode(160),' ').startsWith(wanted));
        const y=line?Math.round(line.getBoundingClientRect().top-d.getBoundingClientRect().top):null;
        if(y!==lineY&&state.moved.length<20)state.moved.push({ms:Math.round(performance.now()),lineY:y,top:Math.round(d.scrollTop)});
        setTimeout(tick,0); };
      tick();
    })()`);
    release(expected.length);
    for (let i=0;i<24;i++) { if (i === 8) { const file = path.join(task.workspace.path, 'b.txt'); fs.writeFileSync(file, 'Inserted above the reader\n' + fs.readFileSync(file, 'utf8')); } samples.push(await manual()); await delay(250); }
    const everyTask = await frame.eval(`(window.__readingTicks.stop=true, {ticks:window.__readingTicks.ticks, moved:window.__readingTicks.moved})`);
    const edits1 = activity(); result.samples.manual = { before:m0, samples, everyTask, editsBefore:edits0, editsAfter:edits1 };
    const sameReading = value => value.view === 'diffs' && value.path === m0.path && value.line === m0.line && value.lineY === m0.lineY && value.selected === m0.selected;
    check('manual Diffs keeps its nonzero viewport and selection during real agent edits', m0.top > 0 && m0.line !== null && edits1 > edits0 && samples.every(sameReading) && everyTask.ticks > 0 && everyTask.moved.length === 0, result.samples.manual);
    await s.screenshot('manual');

    const otherFrame = await open(other.run);
    check('another agent opens its own Chat', await otherFrame.eval(`document.body.dataset.view === 'chat'`));
    frame = await open(task.run);
    check('explicit return opens Chat without taking primary chat', await frame.eval(`document.body.dataset.view === 'chat'`) && await primary.eval(`window.__overseer.mode() === 'composer'`));
    await toView(frame, 'diffs');
    let stable = 0; const restoreStarted = Date.now();
    const back = await until(async () => { const value = await manual(); stable = sameReading(value) ? stable + 1 : 0; return { ...value, stable }; }, value => value.stable >= 3, 10000, 100);
    check('deliberate Diffs return restores its reading position', back.stable >= 3 && sameReading(back), { before:m0, after:back, settledMs:Date.now()-restoreStarted });
    const afterReturnFile = path.join(task.workspace.path, 'b.txt');
    fs.writeFileSync(afterReturnFile, 'Second insertion after reopening\n' + fs.readFileSync(afterReturnFile, 'utf8'));
    await delay(2500);
    const afterReturn = await manual();
    check('reopened Diffs tracks another insertion without reverting to an old line', sameReading(afterReturn), afterReturn);
    await toView(frame, 'follow');
    const resumedAt = activity();
    release(12);
    // The mock holds the next edit so even a slow host can sample this one.
    const resumedVisible = value => value.view === 'follow' && value.source === 'agent' &&
      value.path === 'a.txt' && value.line === 61 && value.first <= value.line && value.line <= value.last &&
      activity() > resumedAt;
    const resumed = await until(following, resumedVisible, 20000, 100);
    check('one explicit Follow click resumes actual reported activity', resumedVisible(resumed), resumed);
    release(13);
    const completed = await until(() => s.ctl('state').runs.find(run => run.id === followedRun)?.status,
      status => status === 'completed', 15000, 100);
    if (completed !== 'completed') throw Error(`Follow fixture did not finish after its final edit: ${completed}`);
  } catch (error) {
    if (observedFrame) result.failureState = await observedFrame.eval(`({pointerTrace:window.__followPointerTrace,view:document.body.dataset.view,selected:[...document.querySelectorAll('#tree .file.active')].map(e=>e.dataset.path),scroll:document.getElementById('diffs')?.scrollTop,restore:document.body.dataset.restore,files:[...document.querySelectorAll('.diff-file')].map(e=>({id:e.dataset.id,path:e.querySelector('.file-path')?.textContent,load:e.dataset.loadState,busy:e.getAttribute('aria-busy'),top:e.offsetTop,height:e.offsetHeight}))})`).catch(e=>({error:e.message}));
 result.error=error.message; s.note('ERROR '+error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try {
      if (followedRun && s.ctl('run.active', {}, { wait: false }).some(run => run.id === followedRun)) {
        s.ctl('run.interrupt', { run_id: followedRun }, { wait: false });
        const stopped = await until(() => !s.ctl('run.active', {}, { wait: false }).some(run => run.id === followedRun),
          Boolean, 10000, 100);
        if (!stopped) throw Error('Follow fixture run did not stop before daemon shutdown');
      }
    } catch (error) { result.error ||= error.message; s.note('cleanup: ' + error.message); }
    finally {
      try { await s.quit(); } finally { try { await s.stopDaemonAndWait(); } finally { mock.child.kill(); } }
    }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));
    const failed=result.error || result.checks.some(c=>!c.ok); console.log(failed?'SCENARIO FAILED':'SCENARIO PASSED',s.root); process.exit(failed?1:0);
  }
})();
