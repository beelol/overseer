// Recovery authority and identity checks, without a native executable or app.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
const atomic=require('../../standalone/atomic-update.cjs'),exchange=require('../standalone/fixture-exchange');
const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-swap-authority-')));
function fixture(name){const root=path.join(top,name);fs.mkdirSync(root);const plan={root,app:path.join(root,'App.app'),incoming:path.join(root,'incoming.app'),backup:path.join(root,'previous.app'),kind:'install'};for(const file of [plan.app,plan.incoming,plan.backup]){fs.mkdirSync(file);fs.writeFileSync(path.join(file,'keep'),file);}return plan;}
try{
 const plan=fixture('complete');atomic.swap(plan,{exchange});assert.equal(atomic.recover(plan.root).status,'none');assert.equal(fs.readFileSync(path.join(plan.app,'keep'),'utf8'),plan.incoming);assert.equal(fs.readFileSync(path.join(plan.backup,'keep'),'utf8'),plan.app);
 for(const mode of ['outside','alias','identity','changed-backup','journal-alias']){
  const plan=fixture(mode),external=path.join(top,mode+'-outside.app');fs.mkdirSync(external);fs.writeFileSync(path.join(external,'keep'),'outside');
  if(mode==='outside'){assert.throws(()=>atomic.swap({...plan,backup:external},{exchange}),/Invalid atomic application path/);}
  else if(mode==='alias'){fs.rmSync(plan.incoming,{recursive:true});fs.symlinkSync(external,plan.incoming);assert.throws(()=>atomic.swap(plan,{exchange}),/aliases/);}
  else{
   assert.throws(()=>atomic.swap(plan,{exchange,checkpoint:stage=>{if(stage==='prepared')throw Error('stop at intent');}}),/stop at intent/);
   if(mode==='identity'){fs.renameSync(plan.app,plan.app+'.retained');fs.mkdirSync(plan.app);assert.throws(()=>atomic.recover(plan.root),/identity changed/);}
   if(mode==='changed-backup'){exchange(plan.app,plan.incoming);fs.renameSync(plan.backup,plan.backup+'.retained');fs.mkdirSync(plan.backup);const id=atomic.identity(plan.backup);assert.throws(()=>atomic.recover(plan.root),/Backup identity changed/);assert.equal(atomic.identity(plan.backup),id);assert(fs.existsSync(plan.incoming));}
   if(mode==='journal-alias'){const journal=path.join(plan.root,'.standalone-app-swap.json');fs.renameSync(journal,journal+'.retained');fs.symlinkSync(path.join(external,'keep'),journal);assert.throws(()=>atomic.recover(plan.root),/Unsafe application swap journal/);}
  }
  assert.equal(fs.readFileSync(path.join(external,'keep'),'utf8'),'outside');assert(fs.existsSync(plan.app));
 }
 console.log('Atomic update recovery refuses external/aliased/changed app and backup identities; completed recovery is idempotent PASS');
}finally{fs.rmSync(top,{recursive:true,force:true});}
