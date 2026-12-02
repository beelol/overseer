// Catches unbound rollback targets, replay, command injection and polling that
// reverses a rollback. Real file/lock/controller code; installer and native post
// are explicit external boundaries. Full private-production proof is separate.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
let actions;try{actions=require('../../scripts/deploy-auto-action');}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;actions={};}
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-update-actions-')));
let failed=0;
async function test(name,fn){try{await fn();console.log('ok',name);}catch(e){failed++;console.error('FAIL',name,e.stack);}}
const A='a'.repeat(40),B='b'.repeat(40);
function fixture(name){
 const home=path.join(root,name),data=path.join(home,process.platform==='darwin'?'Library/Application Support/Overseer':'.local/share/overseer'),stateDir=path.join(data,'deploys/auto'),repo=path.join(stateDir,'repository'),runner=path.join(stateDir,'runner/version');
 fs.mkdirSync(repo,{recursive:true});fs.mkdirSync(runner,{recursive:true});
 const hist=[{commit:A,build:A.slice(0,12),time:'2026-10-28T00:00:00Z',previous:null,vsix:'deploys/a.vsix'},{commit:B,build:B.slice(0,12),time:'2026-10-29T00:00:00Z',previous:0,vsix:'deploys/b.vsix'}];
 const history=path.join(data,'deploys/history.json'),state=path.join(stateDir,'state.json'),calls=path.join(home,'calls.jsonl');
 fs.writeFileSync(history,JSON.stringify(hist));fs.writeFileSync(state,JSON.stringify({schema:1,notified:{},failed:{},notices:[{key:'updated:'+B,kind:'updated',commit:B,detail:{build:B.slice(0,12)},created_at:new Date().toISOString()}]}));
 const control=path.join(home,'control');fs.writeFileSync(control,'ready');
 const deployScript=path.join(runner,'deploy');fs.writeFileSync(deployScript,`const fs=require('fs'),args=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');if(fs.readFileSync(${JSON.stringify(control)},'utf8')==='busy')process.exit(3);if(fs.readFileSync(${JSON.stringify(control)},'utf8')==='lease-busy'){console.error(JSON.stringify({error:{code:'production_busy'}}));process.exit(1);}const h=JSON.parse(fs.readFileSync(${JSON.stringify(history)}));h.push({...h[0],rollback_of:h.at(-1).build,time:new Date().toISOString()});fs.writeFileSync(${JSON.stringify(history)},JSON.stringify(h));console.log(JSON.stringify({build:${JSON.stringify(A.slice(0,12))},commit:${JSON.stringify(A)}}));`);
 const config={schema:1,home,stateDir,repo,deployScript,node:process.execPath};fs.writeFileSync(path.join(stateDir,'config.json'),JSON.stringify(config));
 const deliveries=[];const post=async(c,n,action)=>{deliveries.push({notice:n,action});return {code:0};};
 return {config,hist,history,state,calls,control,post,deliveries,read:()=>JSON.parse(fs.readFileSync(state)),callList:()=>fs.existsSync(calls)?fs.readFileSync(calls,'utf8').trim().split('\n').map(JSON.parse):[]};
}
(async()=>{try{
 await test('notification API exists before the first rollback can be offered',()=>assert.equal(typeof actions.deliver,'function'));
 if(typeof actions.deliver!=='function')return;
 await test('update posts once with exact build and an opaque action; rollback holds that commit',async()=>{
  const f=fixture('success');await actions.deliver(f.config,f.post);await actions.deliver(f.config,f.post);
  assert.equal(f.deliveries.length,1);const token=f.deliveries[0].action;assert.match(token,/^[a-f0-9]{64}$/);assert.equal(f.deliveries[0].notice.commit,B);
  const result=await actions.rollback(f.config,token);assert.equal(result.status,'rolled_back');assert.equal(f.read().rollback_hold,B);
  const args=f.callList()[0];assert.deepEqual(args.slice(0,4),['--rollback','--yes','--no-wait','--json']);assert.equal(args[4],'--rollback-receipt');assert.match(args[5],/^[a-f0-9]{64}$/);
  assert.equal((await actions.rollback(f.config,token)).status,'already_used');assert.equal(f.callList().length,1);
 });
 await test('a manual VSIX baseline with no Git commit still has a bound rollback action',async()=>{
  const f=fixture('manual-vsix');f.hist[0].commit=null;fs.writeFileSync(f.history,JSON.stringify(f.hist));
  await actions.deliver(f.config,f.post);const token=f.deliveries[0].action;assert.match(token,/^[a-f0-9]{64}$/);
  const result=await actions.rollback(f.config,token);assert.equal(result.status,'rolled_back');assert.equal(result.commit,null);assert.equal(JSON.parse(fs.readFileSync(f.history)).at(-1).build,'aaaaaaaaaaaa');assert.equal(f.read().rollback_hold,B);
 });
 await test('busy rollback is deferred without consuming the button or starting a retry loop',async()=>{
  const f=fixture('busy');await actions.deliver(f.config,f.post);fs.writeFileSync(f.control,'busy');const token=f.deliveries[0].action;
  assert.equal((await actions.rollback(f.config,token)).status,'deferred');assert.equal(f.callList().length,1);assert.equal(f.read().rollback_hold,B);
  fs.writeFileSync(f.control,'ready');assert.equal((await actions.rollback(f.config,token)).status,'rolled_back');
 });
 await test('a busy lease race is deferred just like the initial active-run check',async()=>{
  const f=fixture('lease-busy');await actions.deliver(f.config,f.post);fs.writeFileSync(f.control,'lease-busy');
  assert.equal((await actions.rollback(f.config,f.deliveries[0].action)).status,'deferred');assert.equal(f.callList().length,1);
 });
 await test('a stale or edited deployment and untrusted token never reach the installer',async()=>{
  const f=fixture('stale');await actions.deliver(f.config,f.post);const token=f.deliveries[0].action;
  fs.writeFileSync(f.history,JSON.stringify([...f.hist,{...f.hist[1],time:'changed'}]));await assert.rejects(actions.rollback(f.config,token),/deployment.*changed/i);
  for(const bad of ['../config','$(touch x)',token+'x'])await assert.rejects(actions.rollback(f.config,bad),/invalid.*action/i);
  assert.equal(f.callList().length,0);
 });
 await test('expired and linked action records fail closed',async()=>{
  const f=fixture('expiry');await actions.deliver(f.config,f.post);const token=f.deliveries[0].action,file=path.join(f.config.stateDir,'actions',token+'.json');
  const record=JSON.parse(fs.readFileSync(file));record.expires_at=0;fs.writeFileSync(file,JSON.stringify(record));await assert.rejects(actions.rollback(f.config,token),/expired/i);
  fs.rmSync(file);fs.symlinkSync(f.history,file);await assert.rejects(actions.rollback(f.config,token));assert.equal(f.callList().length,0);
 });
 await test('failures post once without rollback; a denied post is recorded without repeated prompting',async()=>{
  const f=fixture('denied');const state=f.read();state.notices=[{key:'failed:'+B,kind:'failed',commit:B,detail:'verification_failure'}];fs.writeFileSync(f.state,JSON.stringify(state));
  const sent=[];const denied=async(c,n,a)=>{sent.push(a);return {code:3};};await actions.deliver(f.config,denied);await actions.deliver(f.config,denied);
  assert.deepEqual(sent,[undefined]);assert.equal(f.read().notices[0].delivery.code,3);assert.equal(f.callList().length,0);
 });
}finally{fs.rmSync(root,{recursive:true,force:true});console.log(failed+' failed');process.exitCode=failed?1:0;}})();
