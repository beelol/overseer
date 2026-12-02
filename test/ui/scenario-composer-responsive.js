// Packaged home smoke at native narrow/wide widths. No paid run or owner profile.
// automatic-accounts.js runs all five widths in each theme in pinned Chromium,
// with the same five-control, row, overflow, field separation and label budgets.
// Keep native theme switching and editor-to-webview resize here.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix}=require('./harness');
const {checkComposerResponsive}=require('./composer-responsive-check');
(async()=>{
 const s=new Session('composer-responsive'),result={checks:[]};
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);};
 try{
  const repo=makeRepo(path.join(s.root,'composer-repo'),{dirty:false});
  s.settings({'workbench.colorTheme':'Overseer Dark'});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  const cdp=await s.connect();
  await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(item=>/Overseer/.test(item.textContent))`,60000,'Overseer activation');
  await s.openOverseerView();
  await cdp.command('Overseer: New Agent');
  const view=await s.editorView(`!!document.querySelector('.composer-choices')`);
  await view.waitFor(`!!document.querySelector('[data-chip="repo"] .chip-label')`,20000);
  await cdp.command('View: Close Primary Side Bar');
  await checkComposerResponsive(s,cdp,view,check);
 }catch(e){result.error=e.message;s.note('ERROR '+e.stack);try{await s.screenshot('error');}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));try{await s.quit();}finally{await s.stopDaemonAndWait();}const failed=result.error||result.checks.some(c=>!c.ok);console.log(failed?'SCENARIO FAILED':'SCENARIO PASSED',s.root);process.exit(failed?1:0);}
})();
