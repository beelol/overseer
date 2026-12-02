// Real native/grid Agent modes with a controlled missing-snapshot diagnostic payload.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay}=require('./harness');
(async()=>{
 const s=new Session('agent-notices'),result={checks:[]};let run;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name);};
 try{
  const repo=makeRepo(path.join(s.root,'notice-repo'),{dirty:false});s.settings({'workbench.colorTheme':'Overseer Dark'});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  const cdp=await s.connect();await s.openOverseerView();
  run=s.ctl('task.create',{repo,harness:'generic',workspace_mode:'current',program:'/bin/sh',args:['-c','echo observing; sleep 120'],prompt:'',title:'Observe only'}).run;
  await s.selectAgent('Observe only');let agent=await s.agentView(run.id,{view:'audit'});
  await agent.waitFor(`document.querySelectorAll('#audit-list li').length>0`,15000);
  const comparisonFault=frame=>frame.eval(`(()=>{const b=document.body;window.dispatchEvent(new MessageEvent('message',{data:{type:'snapshot',version:Number(b.dataset.version||0)+100,repository:b.dataset.repository,mode:b.dataset.mode,settings:{},overseer:{runId:${JSON.stringify(run.id)},view:b.dataset.view},entries:[],error:'Comparison unavailable: no snapshot was taken when the agent started'}}));})()`);
  await comparisonFault(agent);await agent.waitFor(`/no snapshot/.test(document.querySelector('#notice').textContent)`,10000);
  const notice=()=>agent.eval(`(()=>{const n=document.querySelector('#notice');return {text:n.textContent,scope:n.dataset.scope,visible:!n.hidden&&getComputedStyle(n).display!=='none',view:document.body.dataset.view}})()`);
  for(const mode of ['audit','chat','diffs','follow']){
   agent=await s.agentView(run.id,{view:mode});const state=await notice();check(mode+' scopes comparison diagnostics to file views',state.scope==='comparison'&&state.visible===['diffs','follow'].includes(mode),state);
   if(mode==='audit'||mode==='diffs')await s.screenshot(mode+'-comparison');
  }
  agent=await s.agentView(run.id,{view:'audit'});
  await agent.eval(`window.dispatchEvent(new MessageEvent('message',{data:{type:'notice',message:'Fixture requested action could not finish'}}))`);
  let state=await notice();check('owner-action errors still appear in Audit',state.scope==='action'&&state.visible&&/requested action/.test(state.text),state);
  await comparisonFault(agent);await delay(300);state=await notice();check('a comparison snapshot retains the active owner-action error',state.scope==='action'&&state.visible&&/requested action/.test(state.text),state);
  await cdp.command('Overseer: Toggle Agent Grid');const grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`(()=>{const f=document.querySelector('.agent-grid-tile[data-run="${run.id}"] iframe'),d=f?.contentDocument;return d?.querySelectorAll('#audit-list li').length>0})()`,20000);
  await grid.eval(`(()=>{const f=document.querySelector('.agent-grid-tile[data-run="${run.id}"] iframe'),b=f.contentDocument.body;f.contentWindow.dispatchEvent(new f.contentWindow.MessageEvent('message',{data:{type:'snapshot',version:Number(b.dataset.version||0)+100,repository:b.dataset.repository,mode:b.dataset.mode,settings:{},overseer:{runId:${JSON.stringify(run.id)},view:b.dataset.view},entries:[],error:'Comparison unavailable: no snapshot was taken when the agent started'}}));})()`);
  await grid.waitFor(`/no snapshot/.test(document.querySelector('.agent-grid-tile[data-run="${run.id}"] iframe').contentDocument.querySelector('#notice').textContent)`,10000);
  const tile=await grid.eval(`(()=>{const f=document.querySelector('.agent-grid-tile[data-run="${run.id}"] iframe'),d=f.contentDocument,n=d.querySelector('#notice');return {mode:d.body.dataset.view,scope:n.dataset.scope,visible:!n.hidden&&f.contentWindow.getComputedStyle(n).display!=='none'}})()`);
  check('the shared grid Audit follows the same diagnostic boundary',tile.mode==='audit'&&tile.scope==='comparison'&&!tile.visible,tile);await s.screenshot('grid-audit');
 }catch(e){result.error=e.message;s.note('ERROR '+e.stack);try{await s.screenshot('error');}catch{}}
 finally{try{if(run)s.ctl('run.interrupt',{run_id:run.id});}catch{}s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));await s.quit();s.stopDaemon();const failed=result.error||result.checks.some(c=>!c.ok);console.log(failed?'SCENARIO FAILED':'SCENARIO PASSED',s.root);process.exit(failed?1:0);}
})();
