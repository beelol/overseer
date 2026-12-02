// AC-72/73: explicit direct-agent launches keep the primary chat layout and first-edit
// behavior. Managed selection instead opens Chat beside the unchanged conversation.
// Fixture harnesses only; retain latency, editable-file, close, reload and settings checks.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const measurementOnly = process.env.OVERSEER_FIRST_EDIT_SAMPLE === '1';
  const glyphRequested = measurementOnly && process.env.OVERSEER_FIRST_EDIT_GLYPH === '1';
  // Additional native-input Verify observation, never inferred from hidden focus.
  // The original14 release assertions always run; unavailable real typing stays open.
  const typingCheck = process.env.OVERSEER_PRIMARY_TYPING_CHECK === '1';
  const s = new Session(measurementOnly ? 'first-edit-sample' : 'arrangement');
  const result = { checks: [], typingCheckRequested:typingCheck };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode');
  const writeBarrier = path.join(s.root, 'permission-write');
  try {
    const repo = makeRepo(path.join(s.root, 'arr-repo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'window.dialogStyle': 'custom', 'overseer.sideBar.openOnStartup': null, 'workbench.editor.showTabs': 'multiple' });
    const vsix=process.env.OVERSEER_FIRST_EDIT_VSIX || latestVsix();
    const vsixSha256=measurementOnly?crypto.createHash('sha256').update(fs.readFileSync(vsix)).digest('hex'):undefined;
    s.install(vsix); s.enableHostProbe();
    s.launch(repo, { OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: modeFile, ...(typingCheck ? {FIXTURE_PERMISSION_WRITE_BARRIER:writeBarrier,FIXTURE_PERMISSION_PRELUDE_LINES:'48'} : {}), OVERSEER_HARNESS_ENV_PASSTHROUGH: typingCheck ? 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_PERMISSION_WRITE_BARRIER,FIXTURE_PERMISSION_PRELUDE_LINES' : 'CLAUDE_FIXTURE_MODE_FILE' });
    let cdp = await s.connect();
    await s.waitOnline(60000);
    // Actual account/model state must finish initial primary restoration before
    // invoking the palette, which that restoration is otherwise allowed to focus.
    await s.editorView(`window.__overseer.state().loaded === true && window.__overseer.state().accounts.some(account => account.id === 'system-claude')`);
    // VS Code migrates some of its own settings on start (extensions.autoUpdate false → "off"); compare after that.
    const norm = text => { const o = JSON.parse(text); if (o['extensions.autoUpdate'] === false) o['extensions.autoUpdate'] = 'off'; return JSON.stringify(o); };
    const settingsBefore = norm(fs.readFileSync(settingsFile, 'utf8'));
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 200) { if (re.test(state(id)?.status || '')) return; await delay(200); } throw Error(`agent ${id} did not reach ${re}`); };
    const layout = () => cdp.evalWorkbench(`(() => {
      const groups = [...document.querySelectorAll('.editor-group-container')].filter(g => g.offsetParent);
      const total = groups.reduce((n, g) => n + g.getBoundingClientRect().width, 0);
      return groups.map(g => ({ share: Math.round(g.getBoundingClientRect().width / total * 100) / 100, active: g.querySelector('.tab.active')?.getAttribute('aria-label') || '', tabs: [...g.querySelectorAll('.tab')].map(t => t.getAttribute('aria-label')) }));
    })()`);
    const kind = l => l.map(g => /^Agent:/.test(g.active) ? 'review' : /^Agent inspection/.test(g.active) ? 'empty' : /^New agent\b/.test(g.active) ? 'new' : /^Overseer/.test(g.active) ? 'chat' : g.active).join('+');

    // Nothing selected: a useful inspection surface beside the independent composer.
    await cdp.command('Overseer: New Agent'); await delay(1500);
    let dash = await s.editorView(`document.body.dataset.ready === '1'`);
    let l0 = await layout();
    const composerShown = await dash.eval(`document.body.dataset.mode === 'composer' && !document.querySelector('.view-composer').hidden`);
    await dash.waitFor(`window.__overseer.state().overseerSelectedAccount === 'system-claude'`, 15000);
    // AC-66: New Agent opens an empty Agent view (no "Agent inspection" words) left of the composer.
    const emptyShown = await cdp.webview(`document.body.dataset.overseerInspectionNew === '1'`, 15000).then(() => true, () => false);
    check('no agent selected: New Agent opens an empty Agent view and the composer on the right', kind(l0) === 'new+chat' && composerShown && emptyShown, l0);
    await s.screenshot('composer-alone');

    // Starting directly is a deliberate primary-chat action, unlike managed selection.
    fs.writeFileSync(modeFile, 'permission');
    await dash.eval(`window.overseerApi.postMessage({type:'start',form:${JSON.stringify({ repo, harness: 'claude', account: 'system-claude', mode: 'worktree', prompt: 'Write perm.txt' })}})`);
    const direct = await until(() => s.ctl('state').runs.find(r => r.start?.summary === 'Write perm.txt' || r.title === 'Write perm.txt'), r => !!r, 20000, 100);
    if (!direct) throw Error('direct launch did not create the permission fixture');
    await waitStatus(direct.id, /waiting_for_user/);
    dash = await s.editorView(`window.__overseer.selected() === ${JSON.stringify(direct.id)} && window.__overseer.mode() === 'chat'`);
    const l1 = await until(layout, l => kind(l) === 'review+chat', 10000, 100);
    check('explicit direct agent with no changes: center inspection and right primary chat', kind(l1) === 'review+chat', l1);
    const primaryBefore = (await s.hostProbe.tabs()).find(t => /overseer\.center$/.test(t.viewType || ''));
    if (!primaryBefore) throw Error('Native primary tab identity unavailable');
    const follow = await s.agentView(direct.id);
    const followPoint = await s.webviewPoint(follow, '#view-mode [data-view="follow"]');
    await cdp.click(followPoint.x, followPoint.y); await follow.waitFor(`document.body.dataset.view === 'follow'`, 10000);
    result.followPreparation = await follow.eval(`({observedAt:Date.now(),monacoReadyAt:document.body.dataset.monacoReady ? performance.timeOrigin + Number(document.body.dataset.monacoReady) : null})`);
    await s.screenshot('chat-alone');

    // Deliberately selected Follow must display the real changed-file glyph within
    // the original 500ms bound. Measure in the actual renderer, not a CDP roundtrip
    // or an already-existing split. No model writes or fabricated timestamps.
    await follow.eval(`(() => {
      window.__reviewShownAt = 0;
      const shown = () => document.body.dataset.view === 'follow' && document.body.dataset.followPath === 'perm.txt' && [...document.querySelectorAll('#follow-editor .view-line')].some(line => {
        if (line.textContent.trim() !== 'allowed') return false;
        const box = document.getElementById('follow-editor').getBoundingClientRect(), rect = line.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.top >= box.top && rect.bottom <= box.bottom && rect.bottom <= innerHeight && line.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
      });
      const seen = new MutationObserver(() => { if (!window.__reviewShownAt && shown()) { window.__reviewShownAt = Date.now(); seen.disconnect(); } });
      seen.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      return true;
    })()`);
    await dash.waitFor(`Array.from(document.querySelectorAll('button[data-permission="allow"]'))
      .some(button => !button.disabled && button.getClientRects().length > 0)`, 15000);
    await cdp.focusWorkbench();
    await cdp.waitFor(`document.activeElement && !['BODY', 'IFRAME'].includes(document.activeElement.tagName)`,
      5000, 'workbench focus before approval shortcut');
    await cdp.key('y', { meta: true, alt: true });
    let readingBefore;
    if (typingCheck) {
      if (!await until(()=>fs.existsSync(writeBarrier+'.ready'),Boolean,15000,25)) throw Error('Approved fixture did not reach its write boundary');
      // Enter the actual right editor group before beginning the typing baseline.
      // Missing pre-edit keyboard focus is a setup failure, not an edit regression.
      await cdp.key('2',{meta:true});
      // A synthesized click does not always move keyboard focus into the webview (AC-73 driver gap):
      // after the click, focus the composer's frame and then its prompt, the way a real click lands.
      const focusPrompt=async()=>{const p=await s.webviewPoint(dash,'#prompt');await cdp.click(p.x,p.y);
        await cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].find(f=>f.src.startsWith(${JSON.stringify(dash.context.origin)}+'/'))?.focus()`);
        await dash.eval(`document.getElementById('prompt').focus()`);};
      await focusPrompt();await cdp.type('Before edit | ');
      result.typingBaseline=await dash.eval(`({focused:document.activeElement===document.getElementById('prompt'),documentFocused:document.hasFocus(),disabled:document.getElementById('prompt').disabled,draft:document.getElementById('prompt').value})`);
      if (!result.typingBaseline.focused || result.typingBaseline.draft !== 'Before edit | ') throw Error('Real primary typing baseline unavailable before the file write: '+JSON.stringify(result.typingBaseline));
      const scrollPoint=await s.webviewPoint(dash,'#scroll');
      await cdp.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:scrollPoint.x,y:scrollPoint.y,deltaX:0,deltaY:-300},cdp.workbench);
      await dash.waitFor(`(()=>{const s=document.getElementById('scroll');return s.scrollTop>0&&s.scrollHeight-s.clientHeight-s.scrollTop>40})()`,10000);
      readingBefore=await dash.eval(`({scrollTop:document.getElementById('scroll').scrollTop,draft:document.getElementById('prompt').value,selected:window.__overseer.selected()})`);
      await focusPrompt();
      fs.writeFileSync(writeBarrier,'release');
    }
    // This deliberately includes discovery/CDP/capture overhead. It is an upper
    // bound on glyph paint, never a timestamp claiming the precise first paint.
    let glyphBound;
    if(glyphRequested){
      try{
      const glyphDeadline=Date.now()+20000,remaining=()=>Math.max(1,glyphDeadline-Date.now());
      const actor=await s.agentView(direct.id,{ms:remaining()}); // observe only, no tab/view selection
      const probe=String.raw`(()=>{
        if(document.body.dataset.embedded==='true'||document.body.dataset.runId!==${JSON.stringify(direct.id)}||document.body.dataset.view!=='follow'||document.body.dataset.followPath!=='perm.txt')return null;
        const area=document.getElementById('follow-editor'),box=area?.getBoundingClientRect();
        if(!box||!area.checkVisibility())return null;
        const top=box.top;
        for(const line of area.querySelectorAll('.view-line')){
          const text=line.textContent.replaceAll(String.fromCharCode(160),' ');
          if(text!=='allowed'||!line.checkVisibility()||line.closest('.view-zones'))continue;
          const range=document.createRange();range.selectNodeContents(line);const r=range.getBoundingClientRect();
          const x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);
          if(r.width>0&&r.height>0&&r.left>=box.left&&r.right<=box.right&&r.top>=top&&r.bottom<=box.bottom&&r.bottom<=innerHeight&&line.contains(hit))return{runId:document.body.dataset.runId,path:'perm.txt',text,hitInside:true,rect:{left:r.left,top:r.top,width:r.width,height:r.height}};
        }
        return null;
      })()`;
      const before=await actor.waitFor(probe,remaining());
      const origin=actor.context.origin;
      const frameVisible=await cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].some(f=>f.src.startsWith(${JSON.stringify(origin||'no-agent-origin')})&&f.checkVisibility()&&f.getBoundingClientRect().width>0&&f.getBoundingClientRect().height>0)`);
      if(!frameVisible)throw Error('Changed glyph Agent frame is not visible in the workbench');
      const screenshot='first-edit-glyph-bound.png',captureStartedMs=Date.now();
      await cdp.screenshot(path.join(s.evidence,screenshot));
      const captureCompletedMs=Date.now()+1; // round up the wall-clock millisecond, never understate the bound
      const after=await actor.eval(probe);
      const frameVisibleAfter=await cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].some(f=>f.src.startsWith(${JSON.stringify(origin||'no-agent-origin')})&&f.checkVisibility()&&f.getBoundingClientRect().width>0&&f.getBoundingClientRect().height>0)`);
      if(!after||!frameVisibleAfter||Date.now()>glyphDeadline)throw Error('Changed glyph lost visibility or capture exceeded the glyph observation deadline');
      const png=fs.readFileSync(path.join(s.evidence,screenshot));
      glyphBound={kind:'screenshot_capture_complete_upper_bound',runId:direct.id,path:'perm.txt',text:'allowed',before,after,frameVisible,frameVisibleAfter,captureStartedMs,captureCompletedMs,screenshot:{path:screenshot,sha256:crypto.createHash('sha256').update(png).digest('hex'),bytes:png.length}};
      }catch(error){result.glyphDiagnosticError=error.message;s.note('optional glyph diagnostic unavailable',error.message);}
    }
    // The fixture names the file before it writes it. Wait for the actual
    // write after the real shortcut, keeping the independent review timestamp.
    const file = path.join(s.ctl('state').workspaces.find(w => w.id === direct.workspace_id).path, 'perm.txt');
    const written = await until(() => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs, Number.isFinite, 20000, 50);
    if (!Number.isFinite(written)) throw Error(`The approval shortcut did not produce perm.txt for ${direct.id}; run status: ${s.ctl('state').runs.find(r => r.id === direct.id)?.status}`);
    if (typingCheck) await cdp.type('while edit arrives | ');
    let switched, l2; const t0 = Date.now();
    for (let i = 0; i < 400; i++) { l2 = await layout(); if (kind(l2) === 'review+chat') { switched = Date.now(); break; } await delay(20); }
    await follow.waitFor(`window.__reviewShownAt > 0`, 20000);
    const shownAt = await follow.eval('window.__reviewShownAt');
    if (typingCheck) {
      await cdp.type('after render');
      const readingAfter=await dash.eval(`({scrollTop:document.getElementById('scroll').scrollTop,draft:document.getElementById('prompt').value,selected:window.__overseer.selected(),focused:document.activeElement===document.getElementById('prompt')})`);
      check('real typing before, during and after the file update retains exact primary draft and keyboard focus',readingAfter.draft==='Before edit | while edit arrives | after render'&&readingAfter.focused&&readingAfter.selected===direct.id,{before:readingBefore,after:readingAfter});
      check('real scrolled primary reading position is retained through the file update',readingBefore.scrollTop>0&&Math.abs(readingBefore.scrollTop-readingAfter.scrollTop)<=1,{before:readingBefore.scrollTop,after:readingAfter.scrollTop});
    }
    result.followPresentation = await follow.eval(`({observedAt:Date.now(),monacoReadyAt:document.body.dataset.monacoReady ? performance.timeOrigin + Number(document.body.dataset.monacoReady) : null,shownAt:window.__reviewShownAt})`);
    const lag = shownAt ? Math.round(shownAt - written) : undefined;
    // Where the time went: the write, the daemon's event for it, the review in the window.
    const events = s.ctl('events.list', { run_id: direct.id, limit: 2000 }).events;
    const timing = { polledLag: switched ? Math.round(switched - written) : null, events: events.filter(e => e.ts >= written - 100).map(e => `${e.kind}${e.payload?.status ? ':' + e.payload.status : ''}@${Math.round(e.ts - written)}`) };
    s.note('first edit → review', { lag, ...timing });
    await delay(1500); l2 = await layout();
    const reviewFrame = await cdp.webview(`document.body.dataset.embedded !== 'true' && document.body.dataset.runId === ${JSON.stringify(direct.id)} && !!document.getElementById('diffs')`, 20000).catch(() => null);
    const reviewFiles = reviewFrame ? await reviewFrame.waitFor(`document.body.dataset.followPath === 'perm.txt' && [document.body.dataset.followPath]`, 10000).catch(() => []) : [];
    if(glyphBound)glyphBound.upperBoundMs=glyphBound.captureCompletedMs-written;
    result.firstEdit = { writtenMs: written, shownMs: shownAt, lagMs: lag, runId: direct.id, vsixSha256, glyphRequested, glyphBound,
      root: s.root, targetBound: !!reviewFrame, fileHasExpectedContent: fs.readFileSync(path.join(s.ctl('state').workspaces.find(w => w.id === direct.workspace_id).path, 'perm.txt'), 'utf8') === 'allowed\n',
      layoutValid: kind(l2) === 'review+chat' && l2[0].share >= 0.6 && l2[0].share <= 0.72 && reviewFiles.some(f => /perm\.txt/.test(f)), prerequisites: result.checks.every(c => c.ok) };
    check('deliberate Follow shows the real first edit within 500 ms in center, primary remains right',
      kind(l2) === 'review+chat' && l2[0].share >= 0.6 && l2[0].share <= 0.72 && lag !== undefined && lag >= 0 && lag <= 500 && reviewFiles.some(f => /perm\.txt/.test(f)), { lag, ...timing, waitedMs: switched - t0, layout: l2, reviewFiles });
    await s.screenshot('review-and-chat');
    const primaryAfter = (await s.hostProbe.tabs()).find(t => /overseer\.center$/.test(t.viewType || ''));
    check('first edit retains native primary column, identity, pin and preview state', !!primaryAfter && ['uri','viewType','column','pinned','preview'].every(key => primaryAfter[key] === primaryBefore[key]), {before:primaryBefore,after:primaryAfter});
    if (measurementOnly) return; // finally still writes evidence and tears down the isolated profile.

    // Closing inspection must retain the center placeholder and right conversation.
    // No tab close button in the standalone app (STANDALONE-AC-03): the Agent editor is closed as its
    // close button would, through the host probe.
    await s.hostProbe.closeEditors('^Agent:', true);
    const l3 = await until(layout, l => kind(l) === 'chat', 30000, 200);
    const chatTab = await cdp.evalWorkbench(`(() => { const t = [...document.querySelectorAll('.tab')].find(t => /^Overseer/.test(t.getAttribute('aria-label') || '')); return t && { cls: t.className, italic: getComputedStyle(t.querySelector('.label-name') || t).fontStyle }; })()`);
    check('the chat is a normal tab after moving (not a preview another file would replace)', chatTab && !/\bpreview\b/.test(chatTab.cls) && chatTab.italic !== 'italic', chatTab);
    check('closing the Agent view gives Overseer chat its width (AC-66: no empty Agent view)', kind(l3) === 'chat', l3);
    // A subsequent explicit direct launch retains the deliberately closed inspection.
    fs.writeFileSync(modeFile, 'showcase');
    await dash.eval(`window.overseerApi.postMessage({type:'start',form:${JSON.stringify({ repo, harness: 'claude', account: 'system-claude', mode: 'worktree', prompt: 'Refresh sessions once' })}})`);
    const other = await until(() => s.ctl('state').runs.find(r => r.id !== direct.id), r => !!r, 20000, 100);
    if (!other) throw Error('second direct launch did not create an agent');
    await waitStatus(other.id, /completed/);
    dash = await s.editorView(`window.__overseer.selected() === ${JSON.stringify(other.id)} && window.__overseer.mode() === 'chat'`);
    const l4 = await layout();
    check('another direct launch with changes keeps the chosen chat-only layout (AC-66)', kind(l4) === 'chat', l4);

    // AC-72: the primary conversation's reading position and draft survive switching managed agents.
    // A short window, so the primary conversation scrolls in either host.
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 520, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
    await dash.waitFor(`(() => { const el = document.getElementById('scroll'); return el.scrollHeight - el.clientHeight > 20; })()`, 10000).catch(() => {});
    const managedPrimaryBefore = await dash.eval(`(() => { const el = document.getElementById('scroll'), p = document.getElementById('prompt');
      el.scrollTop = Math.max(1, Math.floor((el.scrollHeight - el.clientHeight) / 2)); p.value = 'Keep this primary draft'; p.dispatchEvent(new Event('input', { bubbles: true }));
      return { scrollTop: el.scrollTop, scrollable: el.scrollHeight - el.clientHeight, draft: p.value }; })()`);
    // A fresh managed agent opens Chat even when it has no file changes.
    const fresh = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/echo', args: ['audit only'], prompt: 'Inspect without edits', title: 'Inspect without edits' });
    await waitStatus(fresh.run.id, /completed/);
    await s.selectAgent('Inspect without edits', { settle: 500 });
    const freshAudit = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(fresh.run.id)} && !!document.getElementById('audit-view')`, 15000);
    await freshAudit.waitFor(`document.body.dataset.view === 'chat'`, 10000);
    check('managed agent without changes opens Chat beside the unchanged primary chat', kind(await layout()) === 'review+chat' && await dash.eval(`window.__overseer.selected() === ${JSON.stringify(other.id)} && window.__overseer.mode() === 'chat'`));

    // Inspecting a managed agent deliberately opens Chat without stealing that primary chat.
    await s.selectAgent('Write perm.txt', { settle: 500 });
    const audit = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(direct.id)} && !!document.getElementById('audit-view')`, 15000);
    await audit.waitFor(`document.body.dataset.view === 'chat'`, 10000);
    const managedLayout = await layout();
    check('switching managed agents retains the wide Agent column', kind(managedLayout) === 'review+chat' && managedLayout[0].share >= 0.6 && managedLayout[0].share <= 0.72, managedLayout);
    check('managed selection opens Chat beside the unchanged direct conversation', kind(managedLayout) === 'review+chat' && await dash.eval(`window.__overseer.selected() === ${JSON.stringify(other.id)} && window.__overseer.mode() === 'chat'`));
    const managedPrimaryAfter = await dash.eval(`({ scrollTop: document.getElementById('scroll').scrollTop, draft: document.getElementById('prompt').value })`);
    check('switching managed agents keeps the primary conversation\'s reading position and draft', managedPrimaryBefore.scrollTop > 0 && Math.abs(managedPrimaryAfter.scrollTop - managedPrimaryBefore.scrollTop) <= 1 && managedPrimaryAfter.draft === managedPrimaryBefore.draft, { managedPrimaryBefore, managedPrimaryAfter });
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);
    // Test a real closed-to-open transition, not an already visible Agent pane.
    await s.hostProbe.closeEditors('^Agent:', true);
    const closedAgain = await until(layout, l => kind(l) === 'chat', 10000, 100);
    check('Agent view is closed, Overseer chat the full width, before Open Review (AC-66)', kind(closedAgain) === 'chat', closedAgain);
    // Open Review brings the review back.
    await cdp.command('Overseer: Open Review');
    const l5 = await until(layout, l => kind(l) === 'review+chat', 30000, 200);
    check('Open Review brings the review back beside the chat', kind(l5) === 'review+chat', l5);

    // Survives a reload. Opening Overseer intentionally remembers its side bar for future windows;
    // no unrelated setting changes.
    cdp = await s.reload();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'after reload');
    const l6 = await until(layout, l => kind(l) === 'review+chat' && l[0].share >= 0.6, 30000, 200);
    check('the arrangement survives a window reload (review left, chat right)', kind(l6) === 'review+chat' && l6[0].share >= 0.6, l6);
    await s.screenshot('after-reload');
    // Narrow hosts honor their native minimum (AC-73): ask the real window for 640 px; it opens at
    // 640 or at its own declared minimum, the review stays left of the chat and both fit, then the
    // window returns to its size. Overseer may hide its side bar there (AC-305); it writes no setting.
    if (!s.quiet?.main) throw Error('the hidden window controller is required for the native narrow step');
    const native = await s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&w.webContents.getURL().includes('workbench'));const before=w.getContentBounds();const minimum=w.getMinimumSize();w.setContentBounds({x:before.x,y:before.y,width:640,height:before.height});return{before,minimum,applied:w.getContentBounds()};})()`);
    const groupsNow = () => cdp.evalWorkbench(`({width:innerWidth,groups:[...document.querySelectorAll('.editor-group-container')].filter(g=>g.offsetParent).map(g=>{const r=g.getBoundingClientRect();return{x:Math.round(r.x),right:Math.round(r.right),width:Math.round(r.width)};})})`);
    const narrowed = await until(groupsNow, v => Math.abs(v.width - native.applied.width) <= 2 && v.groups.length === 2 && v.groups.every(g => g.width > 0 && g.right <= v.width + 1), 10000, 100);
    const narrowKind = kind(await layout());
    check('a narrow window honors the native minimum: review left of chat, both inside the window',
      (native.applied.width === 640 || native.applied.width >= native.minimum[0]) && narrowed.groups.length === 2 && narrowed.groups[0].right <= narrowed.groups[1].x + 1
        && narrowed.groups.every(g => g.width > 0 && g.right <= narrowed.width + 1) && narrowKind === 'review+chat', { native, narrowed, narrowKind });
    await s.screenshot('narrow-' + narrowed.width);
    await s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&w.webContents.getURL().includes('workbench'));w.setContentBounds(${JSON.stringify(native.before)});return w.getContentBounds();})()`);
    const restored = await until(layout, l => kind(l) === 'review+chat' && l[0].share >= 0.6, 10000, 100);
    check('widening again restores the wide Agent column', kind(restored) === 'review+chat' && restored[0].share >= 0.6, restored);
    const readSettings = () => norm(fs.readFileSync(settingsFile, 'utf8'));
    const expectedSettingsWritten = text => {
      if (!text) return false;
      const value = JSON.parse(text);
      return value['overseer.sideBar.openOnStartup'] === true;
    };
    const settingsAfterText = await until(readSettings, expectedSettingsWritten, 15000);
    const withoutExpectedOverseerSettings = text => {
      const value = JSON.parse(text);
      delete value['overseer.sideBar.openOnStartup'];
      delete value['overseer.chat.account'];
      return JSON.stringify(value, Object.keys(value).sort());
    };
    dash = await s.editorView(`window.__overseer.selected() === ${JSON.stringify(other.id)} && window.__overseer.mode() === 'chat'`);
    const resolvedAccount = await dash.eval(`window.__overseer.state().overseerSelectedAccount`);
    check('intentional open remembers sidebar; shared authority retains exact resolved account without unrelated settings writes',
      expectedSettingsWritten(settingsAfterText)
        && resolvedAccount === 'system-claude'
        && withoutExpectedOverseerSettings(settingsAfterText) === withoutExpectedOverseerSettings(settingsBefore),
      { expectedSettingsWritten: expectedSettingsWritten(settingsAfterText), resolvedAccount,
        unrelatedSettingsUnchanged: !!settingsAfterText && withoutExpectedOverseerSettings(settingsAfterText) === withoutExpectedOverseerSettings(settingsBefore) });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
