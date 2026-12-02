// Transaction mechanics use synthetic apps and a fixture lease. Production validation stays default.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
const update=require('../../standalone/update.cjs'),exchange=require('../standalone/fixture-exchange');
(async()=>{
 const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'standalone-update-unit-')));
 function fixture(name,schema=27){
  const root=path.join(top,name);fs.mkdirSync(root);const app=path.join(root,'Overseer.app'),staged=path.join(root,'staged.app'),previous=path.join(root,'previous.app');
  fs.mkdirSync(app);fs.writeFileSync(path.join(app,'content'),'old');fs.mkdirSync(staged);fs.writeFileSync(path.join(staged,'content'),'new');
  fs.mkdirSync(path.join(root,'profile'));fs.writeFileSync(path.join(root,'profile','dirty-buffer'),'keep');
  const release={version:'0.2.0',dataMin:27,dataMax:27};
  const leaseModule=path.join(root,'lease.cjs'),log=path.join(root,'lease.log');
  fs.writeFileSync(leaseModule,`const fs=require('fs');exports.prepare=async()=>({hello:{data_schema_version:${schema}},cancel:async()=>fs.appendFileSync(${JSON.stringify(log)},'cancel\\n'),close:()=>fs.appendFileSync(${JSON.stringify(log)},'close\\n')});`);
  return {root,app,staged,previous,release,leaseModule,log};
 }
 const validate=()=>true;
 try{
  const busy=fixture('busy');const result=await update.install(busy,{leaseModule:busy.leaseModule,exchange,validate,isRunning:()=>true,launch:async()=>{throw Error('must not launch');}});
  assert.strictEqual(result.status,'deferred');assert.strictEqual(fs.readFileSync(path.join(busy.app,'content'),'utf8'),'old');assert.strictEqual(fs.readFileSync(busy.log,'utf8'),'cancel\nclose\n');
  const good=fixture('good');assert.strictEqual((await update.install(good,{leaseModule:good.leaseModule,exchange,validate,isRunning:()=>false,launch:async app=>assert.strictEqual(fs.readFileSync(path.join(app,'content'),'utf8'),'new')})).status,'updated');
  assert.strictEqual(fs.readFileSync(path.join(good.previous,'content'),'utf8'),'old');assert.strictEqual(fs.readFileSync(path.join(good.root,'profile','dirty-buffer'),'utf8'),'keep');
  const crash=fixture('crash');await assert.rejects(()=>update.install(crash,{leaseModule:crash.leaseModule,exchange,validate,isRunning:()=>false,launch:async app=>{if(fs.readFileSync(path.join(app,'content'),'utf8')==='new')throw Error('fixture startup failure');}}),/previous application was restored/);
  assert.strictEqual(fs.readFileSync(path.join(crash.app,'content'),'utf8'),'old');
  const uncertain=fixture('uncertain');let checks=0;
  const held=await update.install(uncertain,{leaseModule:uncertain.leaseModule,exchange,validate,isRunning:()=>++checks>1,launch:async()=>{throw Error('no readiness receipt');}});
  assert.strictEqual(held.status,'needs_attention');assert.ok(fs.existsSync(uncertain.previous)&&fs.existsSync(uncertain.app));
  const wrong=fixture('wrong-schema',28);await assert.rejects(()=>update.install(wrong,{leaseModule:wrong.leaseModule,exchange,validate,isRunning:()=>false,launch:async()=>{}}),/incompatible/);assert.strictEqual(fs.readFileSync(path.join(wrong.app,'content'),'utf8'),'old');
  for(const [name,schema,allowed]of[['rollback',27,true],['rollback-unsafe',28,false]]){
   const state=fixture(name,schema);fs.renameSync(state.staged,state.previous);
   const provenance=path.join(state.previous,'Contents/Resources/app/overseer-native');fs.mkdirSync(provenance,{recursive:true});fs.writeFileSync(path.join(provenance,'release.json'),JSON.stringify(state.release));
   const action=()=>update.rollback({...state,exchange,validate,isRunning:()=>false,launch:async()=>{}});
   if(allowed){assert.strictEqual((await action()).status,'rolled_back');assert.strictEqual(fs.readFileSync(path.join(state.app,'content'),'utf8'),'new');assert.strictEqual(fs.readFileSync(path.join(state.root,'failed-update.app','content'),'utf8'),'old');}
   else{await assert.rejects(action,/cannot read/);assert.strictEqual(fs.readFileSync(path.join(state.app,'content'),'utf8'),'old');assert.ok(fs.existsSync(state.previous));}
   assert.strictEqual(fs.readFileSync(path.join(state.root,'profile','dirty-buffer'),'utf8'),'keep');
  }
  console.log('standalone idle lease, update/crash/readiness and safe rollback transactions: all passed');
 }finally{fs.rmSync(top,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
