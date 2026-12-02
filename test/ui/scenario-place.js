// Current AC80/49: independent primary + native Agent Diffs, optional Chat and Follow.
// Fixture-only; retain scope, file/scroll/draft, reload and quit/relaunch assertions.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay,until}=require('./harness');
(async()=>{
 const s=new Session('place'),result={checks:[]};let cdp,review,home,task;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note(`${ok?'PASS':'FAIL'} ${name}`,detail);};
 const env={OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'};
 const probe=()=>`document.body.dataset.runId === ${JSON.stringify(task.run.id)} && !!document.getElementById('view-mode')`;
 const bind=async()=>{review=await cdp.webview(probe(),30000);home=await s.editorView(`document.body.dataset.gridOnly!=='1' && window.__overseer?.mode()==='composer'`,30000);};
 const tab=async view=>{const point=await s.webviewPoint(review,`#view-mode [data-view="${view}"]`);await cdp.click(point.x,point.y);await review.waitFor(`document.body.dataset.view===${JSON.stringify(view)}`,10000);};
 const layout=()=>cdp.evalWorkbench(`(()=>{const groups=[...document.querySelectorAll('.editor-group-container')].filter(g=>g.offsetParent);const total=groups.reduce((n,g)=>n+g.getBoundingClientRect().width,0);return groups.map(g=>({share:Math.round(g.getBoundingClientRect().width/total*50)/50,active:/^Agent:/.test(g.querySelector('.tab.active')?.getAttribute('aria-label')||'')?'Agent':'Overseer'}));})()`);
 const snapshot=async()=>{
  await bind();const mode=await review.eval(`document.body.dataset.view`);
  await review.waitFor(`document.querySelectorAll('#tree .file').length>=2`,15000);await delay(600);
  const state=await review.eval(`({scope:document.getElementById('scope').value,top:Math.round(document.getElementById('diffs').scrollTop),selected:document.querySelector('#tree .file.active')?.dataset.path})`);
  await tab('chat');await review.waitFor(`document.querySelector('#agent-chat-view #scroll')?.scrollHeight>document.querySelector('#agent-chat-view #scroll')?.clientHeight+300`,10000);await delay(400);
  const chat=await review.eval(`({top:Math.round(document.querySelector('#agent-chat-view #scroll').scrollTop),draft:document.querySelector('#agent-chat-view #prompt').value})`);
  await tab(mode);
  return{mode,...state,chat,layout:await layout(),primary:await home.eval(`document.getElementById('task').value`)};
 };
 const reload=async restart=>{
  if(restart){await s.quit();await delay(500);s.launch(s.repo,env);}else await cdp.command('Developer: Reload Window');
  await delay(restart?1000:4000);cdp=await s.connect();s.cdp=cdp;await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');await bind();
 };
 try{
  s.repo=makeRepo(path.join(s.root,'place-repo'),{dirty:false});s.settings({'workbench.colorTheme':'Overseer Dark','window.dialogStyle':'custom'});s.install(latestVsix());s.launch(s.repo,env);cdp=await s.connect();
  await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  const lines=[10,40,70,100,130,160,190,220,250,280];
  const script=`sed -i '' ${lines.map(n=>`-e 's/^L${n}: original$/L${n}: agent edit/'`).join(' ')} a.txt b.txt; i=1; while [ $i -le 160 ]; do echo "progress line $i of the long conversation"; i=$((i+1)); done`;
  task=s.ctl('task.create',{repo:s.repo,harness:'generic',program:'/bin/sh',args:['-c',script],prompt:'',title:'Place demo'});
  const done=await until(()=>s.ctl('state').runs.find(r=>r.id===task.run.id)?.status,x=>x==='completed',15000,100);if(done!=='completed')throw Error('fixture did not complete');
  await s.selectRun(task.run.id);await bind();check('managed selection starts Chat beside independent primary',await review.eval(`document.body.dataset.view==='chat'`)&&await home.eval(`window.__overseer.mode()==='composer'`));
  await home.eval(`document.getElementById('task').value='Keep primary draft';document.getElementById('task').dispatchEvent(new Event('input',{bubbles:true}));`);
  await tab('diffs');await review.eval(`const scope=document.getElementById('scope');scope.value='unstaged';scope.dispatchEvent(new Event('change'));`);
  const fileButton='#tree .file[data-path="b.txt"]';
  await review.waitFor(`document.body.dataset.scope==='unstaged' &&
    !(document.getElementById('loading-stage')?.textContent || '').trim() &&
    document.querySelector(${JSON.stringify(fileButton)})?.checkVisibility()`,15000);
  // A navigator jump uses the preceding row's height. Wait for Monaco's
  // initial render and folding before capturing this deliberate position.
  let lastHeight, stableFrames=0;
  await until(async()=>{
   const height=await review.eval(`(() => { const row=document.querySelector('#diffs .diff-file');return row?.dataset.loadState==='rendered'&&row.getAttribute('aria-busy')==='false'?Math.round(row.getBoundingClientRect().height):0; })()`);
   stableFrames=height?(height===lastHeight?stableFrames+1:1):0;
   lastHeight=height;
   return stableFrames;
  },frames=>frames>=3,10000,100);
  if(stableFrames<3)throw Error('Initial Diffs layout did not settle before selecting b.txt');
  await review.eval(`document.querySelector(${JSON.stringify(fileButton)}).click()`);
  // Establish the reading position on the rendered b.txt row before checking
  // restoration. The separate navigator scenario checks the jump itself.
  await review.waitFor(`(() => {
    const row = [...document.querySelectorAll('#diffs .diff-file')].find(item => item.querySelector('.file-path')?.textContent.trim() === 'b.txt');
    return row?.dataset.loadState === 'rendered' && row.getAttribute('aria-busy') === 'false';
  })()`,15000);
  await review.eval(`(() => {
    const diffs = document.getElementById('diffs');
    const row = [...diffs.querySelectorAll('.diff-file')].find(item => item.querySelector('.file-path')?.textContent.trim() === 'b.txt');
    diffs.scrollTop = row.offsetTop;
  })()`);
  await review.waitFor(`document.querySelector('#tree .file.active')?.dataset.path === 'b.txt' &&
    document.getElementById('diffs').scrollTop > 0`,10000);
  await tab('chat');await review.waitFor(`document.querySelector('#agent-chat-view #scroll')?.scrollHeight>document.querySelector('#agent-chat-view #scroll')?.clientHeight+300`,10000);
  await review.eval(`const p=document.querySelector('#agent-chat-view #prompt');p.value='Keep agent draft';p.dispatchEvent(new Event('input',{bubbles:true}));const sc=document.querySelector('#agent-chat-view #scroll');sc.scrollTop=Math.round(sc.scrollHeight*.4);sc.dispatchEvent(new Event('scroll'));`);
  await tab('diffs');
  await review.waitFor(`document.querySelector('#tree .file.active')?.dataset.path === 'b.txt' &&
    document.getElementById('diffs').scrollTop > 0`,10000);
  const before=await snapshot();result.before=before;check('nonzero Diffs and optional Chat reading positions prepared',before.top>0&&before.chat.top>0&&before.selected==='b.txt',before);await s.screenshot('manual-before');
  for(const restart of [false,true]){
   await reload(restart);const after=await snapshot();const name=restart?'quit/relaunch':'reload';
   check(`${name}: same native Agent mode, scope, selection and arrangement`,after.mode===before.mode&&after.scope===before.scope&&after.selected===before.selected&&JSON.stringify(after.layout)===JSON.stringify(before.layout),after);
   check(`${name}: Diffs and optional Chat scroll/draft retained`,Math.abs(after.top-before.top)<=5&&Math.abs(after.chat.top-before.chat.top)<=5&&after.chat.draft==='Keep agent draft',after);
   check(`${name}: primary conversation draft remains independent`,after.primary==='Keep primary draft',after.primary);
  }
  await tab('follow');await review.waitFor(`document.body.dataset.followState==='shown' && !!document.querySelector('#tree .file[data-path="b.txt"]')`,10000);const pick=await s.webviewPoint(review,'#tree .file[data-path="b.txt"]');await cdp.click(pick.x,pick.y);
  await review.waitFor(`document.body.dataset.followPath==='b.txt'&&document.body.dataset.followState==='shown'`,10000);
  const editorPoint=await s.webviewPoint(review,'#follow-editor');const thumb=await s.webviewPoint(review,'#follow-editor .scrollbar.vertical .slider');await cdp.drag(thumb,{x:thumb.x,y:thumb.y+200});await delay(400);
  const following=()=>review.eval(String.raw`(()=>{const box=document.getElementById('follow-editor').getBoundingClientRect();const lines=[...document.querySelectorAll('#follow-editor .view-line')].filter(e=>{const r=e.getBoundingClientRect();return r.bottom>box.top&&r.top<box.bottom;}).map(e=>Number((e.textContent.replaceAll(String.fromCharCode(160),' ').match(/^L([0-9]+):/)||[])[1])).filter(Number.isFinite);return{mode:document.body.dataset.view,path:document.body.dataset.followPath,first:Math.min(...lines),last:Math.max(...lines),paused:/paused/i.test(document.getElementById('follow-why').textContent),resume:!document.getElementById('follow-again').hidden};})()`);
  const followBefore=await following();check('nonzero Follow file position prepared',followBefore.first>10&&followBefore.last<=300,followBefore);
  for(const restart of [false,true]){
   await reload(restart);await review.waitFor(`document.body.dataset.view==='follow'&&document.body.dataset.followPath==='b.txt'&&document.body.dataset.followState==='shown'`,15000);await delay(600);const after=await following();
   check(`${restart?'quit/relaunch':'reload'}: Follow file and reading position restored`,after.path===followBefore.path&&after.first===followBefore.first&&after.last===followBefore.last,after);
   check(`${restart?'quit/relaunch':'reload'}: restored Follow stays paused with an explicit resume`,after.paused&&after.resume,after);
  }
  await s.screenshot('follow-restored');
  const resumePoint=await s.webviewPoint(review,'#follow-again');await cdp.click(resumePoint.x,resumePoint.y);await review.waitFor(`!/paused/i.test(document.getElementById('follow-why').textContent)`,10000);
  check('explicit Resume control resumes without taking primary chat',!(await following()).paused&&await home.eval(`document.getElementById('task').value==='Keep primary draft'`));
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{await s.screenshot('error');}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));try { await s.quit(); } finally { await s.stopDaemonAndWait(); }const failed=result.error||result.checks.some(c=>!c.ok);console.log(failed?'SCENARIO FAILED':'SCENARIO PASSED',s.root);process.exit(failed?1:0);}
})();
