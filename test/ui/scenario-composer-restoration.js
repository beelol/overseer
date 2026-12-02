// Focused packaged restart verification for shared composer draft routing. No model turns.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix}=require('./harness');
(async()=>{
 const s=new Session('composer-restoration',{privateRuntime:true}),result={checks:[]};
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note(`${ok?'PASS':'FAIL'} ${name}`,detail);};
 const ready="document.querySelector('[data-chip=target]')?.dataset.target==='agent' && document.querySelector('[data-chip=target] .chip-label')?.textContent.includes('Claude Code') && document.querySelector('[data-chip=repo] .chip-label')?.textContent.includes('composer-repo')";
 try{
  const repo=makeRepo(path.join(s.root,'composer-repo'),{dirty:true});
  const fixtureHome=path.join(s.root,'fixture-home');fs.mkdirSync(path.join(fixtureHome,'.claude'),{recursive:true});
  fs.writeFileSync(path.join(fixtureHome,'.claude/fixture-account.json'),JSON.stringify({email:'owner@personal.example',plan:'pro'}));
  const env={OVERSEER_CLAUDE_PATH:path.join(__dirname,'../../fixtures/fake-harness/claude-fixture.js'),OVERSEER_CODEX_PATH:'/nonexistent/fixture-codex',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-opencode',OVERSEER_TEST_SYSTEM_HOME:fixtureHome,OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_PUBLIC_STATUS:'off'};
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.layout.mode':'composer','overseer.home.sendTo':'overseer','overseer.sideBar.openOnStartup':true});s.install(latestVsix());s.launch(repo,env);
  let cdp=await s.connect();await s.waitOnline(60000);await s.openOverseerView();await cdp.command('Overseer: New Agent');
  let primary=await s.editorView("document.body.dataset.gridOnly === '' && !!document.getElementById('task')");await primary.waitFor(ready,20000);
  await primary.eval("const task=document.getElementById('task');task.value='Keep my direct-agent draft after restart';task.dispatchEvent(new Event('input',{bubbles:true}));");
  check('explicit New Agent keeps the configured Overseer default unchanged',await primary.eval("window.overseerApi.getState().composerTarget.target==='agent' && window.overseerApi.getState().composerTarget.explicit===true"));
  const before=s.ctl('hello'),actors=s.ctl('state').runs.map(r=>r.id).sort();await s.screenshot('direct-draft-before-restart');
  await s.quit();s.launch(repo,env);cdp=await s.connect();await s.waitOnline(60000);
  primary=await s.editorView("document.body.dataset.gridOnly === '' && !!document.getElementById('task')");
  s.note('restored primary state',await primary.eval("({saved:window.overseerApi.getState(),target:document.querySelector('[data-chip=target]')?.dataset.target,label:document.querySelector('[data-chip=target] .chip-label')?.textContent,repo:document.querySelector('[data-chip=repo] .chip-label')?.textContent})"));
  await primary.waitFor(ready,20000);
  check('process restart preserves exact draft and one-off destination with hydrated controls',await primary.eval("document.getElementById('task').value==='Keep my direct-agent draft after restart' && window.overseerApi.getState().composerTarget.target==='agent' && window.overseerApi.getState().composerTarget.explicit===true"));
  check('restoration reconnects the same private daemon without starting agents',s.ctl('hello').pid===before.pid&&JSON.stringify(s.ctl('state').runs.map(r=>r.id).sort())===JSON.stringify(actors),{pid:before.pid,actors});
  check('one-off destination does not rewrite the persisted global default',JSON.parse(fs.readFileSync(path.join(s.profile,'User/settings.json'),'utf8'))['overseer.home.sendTo']==='overseer');
  await s.screenshot('direct-draft-after-restart');
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));await s.quit();s.stopDaemon();}
 const passed=!result.error&&result.checks.length===4&&result.checks.every(c=>c.ok);
 console.log((passed?'SCENARIO PASSED ':'SCENARIO FAILED ')+s.root);if(!passed)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1});
