// The extension action can launch only its installed private controller; the
// notification cannot supply an executable, flags, or a configuration path.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
let invoke;try{({invoke}=require('../../extension/src/update-action'));}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
(async()=>{
 assert.equal(typeof invoke,'function','extension rollback dispatch is implemented');
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-extension-rollback-')));
 try{
  const stateDir=path.join(root,'Library/Application Support/Overseer/deploys/auto'),runner=path.join(stateDir,'runner','a'.repeat(64));fs.mkdirSync(runner,{recursive:true});
  const token='a'.repeat(64),script=path.join(runner,'deploy-auto-action.js');
  fs.writeFileSync(script,`const a=process.argv.slice(2);if(a.length!==4||a[0]!=='--config'||a[2]!=='--rollback'||a[3]!==${JSON.stringify(token)})process.exit(2);console.log(JSON.stringify({status:'rolled_back',commit:'a'.repeat(40)}));`);
  const config=path.join(stateDir,'config.json');fs.writeFileSync(config,JSON.stringify({schema:1,home:root,stateDir,node:process.execPath,deployScript:path.join(runner,'deploy')}));
  assert.equal((await invoke(token,{home:root})).status,'rolled_back');
  for(const bad of ['../path',token+' --rollback'])await assert.rejects(invoke(bad,{home:root}),/invalid/i);
  const saved=fs.readFileSync(config);fs.rmSync(config);fs.writeFileSync(path.join(root,'other'),saved);fs.symlinkSync(path.join(root,'other'),config);await assert.rejects(invoke(token,{home:root}));
  fs.rmSync(config);fs.writeFileSync(config,JSON.stringify({schema:1,home:root,stateDir,node:process.execPath,deployScript:path.join(root,'deploy')}));await assert.rejects(invoke(token,{home:root}),/private.*controller/i);
  console.log('PASS extension invokes only the private rollback controller, refuses malformed actions and escaped or linked configuration');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
