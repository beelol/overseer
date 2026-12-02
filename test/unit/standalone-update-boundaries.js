// Exercise real filesystem boundaries before app validation, lease or launch authority.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const update=require('../../standalone/update.cjs');
(async()=>{
 const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'standalone-update-boundaries-')));
 try{
  for(const name of ['arbitrary-backup','outside-stage','alias-app','alias-stage','alias-backup','stage-is-current','stage-is-backup','app-is-backup','stage-inside-current','stage-inside-backup']){
   const root=path.join(top,name);fs.mkdirSync(root);const app=path.join(root,'Overseer.app'),staged=path.join(root,'staged.app'),previous=path.join(root,'previous.app'),external=path.join(top,name+'-external.app');
   for(const dir of [app,staged,previous,external]){fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'keep'),dir);}
   const plan={root,app,staged,previous,release:{version:'0.2.0',dataMin:27,dataMax:27}};
   if(name==='arbitrary-backup')plan.previous=external;
   if(name==='outside-stage')plan.staged=external;
   if(name.startsWith('alias-')){const key={'alias-backup':'previous','alias-stage':'staged','alias-app':'app'}[name],target=plan[key];fs.rmSync(target,{recursive:true});fs.symlinkSync(external,target);}
   if(name==='stage-is-current')plan.staged=app;
   if(name==='stage-is-backup')plan.staged=previous;
   if(name==='app-is-backup')plan.app=previous;
   if(name.startsWith('stage-inside-')){plan.staged=path.join(name==='stage-inside-current'?app:previous,'nested.app');fs.mkdirSync(plan.staged);}
   const snapshot=()=>Object.fromEntries([app,staged,previous,external].map(dir=>[dir,{link:fs.lstatSync(dir).isSymbolicLink(),content:fs.readFileSync(path.join(dir,'keep'),'utf8')}]));
   const before=snapshot();let validated=false,launched=false;
   await assert.rejects(()=>update.install(plan,{validate:()=>{validated=true;},isRunning:()=>false,launch:async()=>{launched=true;},leaseModule:path.join(root,'must-not-load.cjs')}),/private standalone root/);
   assert(!validated&&!launched,name+' gained validation or launch authority');assert.deepStrictEqual(snapshot(),before,name+' changed app or backup bytes');
  }
  const raceRoot=path.join(top,'changed-while-waiting');fs.mkdirSync(raceRoot);
  const app=path.join(raceRoot,'Overseer.app'),staged=path.join(raceRoot,'staged.app'),previous=path.join(raceRoot,'previous.app'),outside=path.join(top,'race-outside.app');
  for(const dir of [app,staged,previous,outside]){fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'keep'),dir);}
  const leaseModule=path.join(raceRoot,'lease.cjs');fs.writeFileSync(leaseModule,'exports.prepare=async()=>({hello:{data_schema_version:27},cancel:async()=>{},close:()=>{}})');
  await assert.rejects(()=>update.install({root:raceRoot,app,staged,previous,release:{dataMin:27,dataMax:27}},{leaseModule,validate:()=>true,isRunning:async()=>{fs.rmSync(staged,{recursive:true});fs.symlinkSync(outside,staged);return false;},launch:async()=>{throw Error('must not launch');}}),/private standalone root/);
  for(const dir of [app,previous,outside])assert.strictEqual(fs.readFileSync(path.join(dir,'keep'),'utf8'),dir,'lease wait changed protected app bytes');
  console.log('standalone update rejects arbitrary backup, escaping/aliased stage and overlapping apps without mutation: all passed');
 }finally{fs.rmSync(top,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
