// Paired single-client policy proof. Real packaged UI and private daemon, no model turns.
// The separate two-client automatic-accounts scenario retains its concurrency obligations.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,until}=require('./harness');
(async()=>{
 const s=new Session('automatic-policy',{privateRuntime:true}),result={checks:[],fullVerify:false};
 const check=(name,detail)=>{result.checks.push({name,ok:true,detail});s.note('PASS '+name,detail);};
 let failure;
 try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false}),codex=path.join(s.root,'metadata-only-codex');
  fs.writeFileSync(codex,'#!/bin/sh\nif [ "$1" = "--version" ]; then echo "codex-cli 0.0.0-fixture"; exit 0; fi\necho "Fixture refuses model execution" >&2\nexit 1\n',{mode:0o755});
  const env={OVERSEER_CODEX_PATH:codex,OVERSEER_CLAUDE_PATH:'/nonexistent/fixture-claude',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-opencode',OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_PUBLIC_STATUS:'off'};
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.sideBar.openOnStartup':true,'overseer.experimental.autoRouting':true});s.install(latestVsix());s.launch(repo,env);await s.connect();await s.waitOnline(60000);
  const connectHome=async()=>{await s.cdp.command('Overseer: Open Overseer View');return s.editorView("window.__overseer?.mode()==='composer'&&!!document.querySelector('#task')&&!!document.querySelector('[data-chip=auto]')");};
  let view=await connectHome();
  const ids=[s.ctl('profile.create',{name:'Same policy name',harness:'codex'}).id,s.ctl('profile.create',{name:'Same policy name',harness:'codex'}).id];assert(ids.every(Boolean)&&ids[0]!==ids[1]);
  const dialog=kind=>'[role="dialog"][aria-label="'+(kind==='auto'?'Auto routing':'Continuity')+' settings"]';
  const open=async kind=>{await view.eval("document.querySelectorAll('[popover]:popover-open').forEach(e=>e.hidePopover())");await view.eval(kind==='auto'?"document.querySelector('[data-chip=auto]').click()":"document.querySelector('.cont-notice .cont-head').click()");await view.waitFor(`document.querySelector(${JSON.stringify(dialog(kind))})?.matches(':popover-open')`);};
  let policyIds=ids;
  const waitPolicy=async excluded=>{const expected=[...excluded].sort();await view.waitFor(`['Auto routing settings','Continuity settings'].every(name=>${JSON.stringify(policyIds)}.every(id=>document.querySelector('[role="dialog"][aria-label="'+name+'"] [data-account-id="'+id+'"] input')?.checked===!${JSON.stringify(excluded)}.includes(id)))`,15000);const saved=s.ctl('settings.get').settings.excludedProfiles.slice().sort();assert.deepStrictEqual(saved,expected);};
  const setAccount=async(kind,id,allowed)=>{await open(kind);await view.eval(`(()=>{const e=document.querySelector(${JSON.stringify(dialog(kind)+' [data-account-id="'+id+'"] input')});if(!e||e.disabled)throw Error('Exact enabled account control required');if(e.checked!==${allowed})e.click();})()`);};
  for(const kind of ['auto','continuity'])await open(kind);await waitPolicy([]);check('same-name accounts retain distinct IDs and start allowed',ids);
  await view.eval("const e=document.querySelector('#task');e.value='Keep independent automatic policy draft';e.dispatchEvent(new Event('input',{bubbles:true}))");
  await setAccount('auto',ids[0],false);await waitPolicy([ids[0]]);check('Auto exclusion updates the same exact account in Continuity',ids[0]);
  await setAccount('continuity',ids[1],false);await waitPolicy(ids);check('both explicit exclusions persist without restoring an allowed default',ids);
  policyIds=await view.eval(`Array.from(document.querySelectorAll(${JSON.stringify(dialog('auto')+' [data-account-id]')}),e=>e.dataset.accountId)`);assert(policyIds.length>=ids.length&&ids.every(id=>policyIds.includes(id)));
  for(const id of policyIds.filter(id=>!ids.includes(id)))await setAccount('auto',id,false);await waitPolicy(policyIds);check('every listed account is explicitly excluded before the empty-allowance matrix',policyIds);
  for(const auto of [false,true])for(const continuity of [false,true]){
   for(const [kind,on] of [['auto',auto],['continuity',continuity]]){
    const current=()=>kind==='auto'?s.ctl('auto.mode.get').enabled:s.ctl('settings.get').settings.enabled;
    if(current()!==on){await open(kind);const label='Turn '+(kind==='auto'?'Auto routing':'Continuity')+' '+(on?'on':'off');await view.waitFor(`[...document.querySelector(${JSON.stringify(dialog(kind))}).querySelectorAll('button')].some(e=>e.textContent===${JSON.stringify(label)})`);await view.eval(`(()=>{const e=[...document.querySelector(${JSON.stringify(dialog(kind))}).querySelectorAll('button')].find(e=>e.textContent===${JSON.stringify(label)});if(!e)throw Error('Exact mode control required');e.click();})()`);const settled=await until(current,value=>value===on,15000);assert.strictEqual(settled,on);}
   }
   assert.strictEqual(s.ctl('auto.mode.get').enabled,auto);assert.strictEqual(s.ctl('settings.get').settings.enabled,continuity);await waitPolicy(policyIds);
   assert.strictEqual(await view.eval("document.querySelector('#task').value"),'Keep independent automatic policy draft');
   check('independent modes Auto='+auto+' Continuity='+continuity+' retain explicit empty allowance and draft');await s.screenshot('modes-'+Number(auto)+Number(continuity));
  }
  const remainingExcluded=policyIds.filter(id=>id!==ids[0]).sort();await setAccount('continuity',ids[0],true);await waitPolicy(remainingExcluded);check('reallowing one stable ID preserves the other exclusion');
  const daemon=s.ctl('hello').pid,runs=s.ctl('state').runs.map(r=>r.id).sort();assert.deepStrictEqual(runs,[]);
  await s.quit();s.launch(repo,env);await s.connect();await s.waitOnline(60000);view=await connectHome();for(const kind of ['auto','continuity'])await open(kind);await waitPolicy(remainingExcluded);
  assert.strictEqual(s.ctl('hello').pid,daemon);assert.strictEqual(s.ctl('auto.mode.get').enabled,true);assert.strictEqual(s.ctl('settings.get').settings.enabled,true);assert.strictEqual(await view.eval("document.querySelector('#task').value"),'Keep independent automatic policy draft');check('client restart retains policy, independent modes, draft and same daemon');
  s.ctl('account.remove',{id:ids[0]});await view.waitFor(`['Auto routing settings','Continuity settings'].every(name=>!document.querySelector('[role="dialog"][aria-label="'+name+'"] [data-account-id="'+${JSON.stringify(ids[0])}+'"]'))`,15000);assert.deepStrictEqual(s.ctl('settings.get').settings.excludedProfiles.slice().sort(),remainingExcluded);check('account removal does not broaden the remaining allowance');
  assert.deepStrictEqual(s.ctl('state').runs.map(r=>r.id).sort(),runs);check('policy controls and restart create no agent runs');await s.screenshot('restored-policy');
 }catch(error){failure=error;result.error=error.stack||error.message;s.note('ERROR '+result.error);try{await s.screenshot('error');}catch{}}
 finally{
  try{await s.quit();}catch(error){failure||=error;result.cleanupError=error.message;}
  try{s.stopDaemon();}catch(error){failure||=error;result.cleanupError=error.message;}
  s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(failure?'SCENARIO FAILED':'SCENARIO PASSED',s.root);process.exitCode=failure?1:0;
 }
})();
