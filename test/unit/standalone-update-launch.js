// Execute the actual one-shot host against synthetic dependencies; never spawn a real child.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const {argumentsFor}=require('../../standalone/native/update-launch.cjs');
assert.throws(()=>argumentsFor('relative','/private/tmp/extensions'),/absolute/);
assert.throws(()=>argumentsFor('/private/tmp/profile','relative'),/absolute/);
(async()=>{
 const root='/private/tmp/standalone-update-host-fixture',app=path.join(root,'Overseer.app'),profile=path.join(root,'private profile'),archive=path.join(root,'standalone-update-fixture','candidate.zip'),planFile=path.join(root,'standalone-update-fixture','plan.json');
 const release={overseerCommit:'a'.repeat(40),sha256:'digest'},plan={root,app,archive,staged:path.join(root,'staged.app'),envelope:{release}};
 const writes=[],spawns=[],fakeProcess={argv:['node','update-host','--plan',planFile,'--profile',profile,'--socket','/private/tmp/fixture.sock'],env:{PRIVATE_FIXTURE:'1'},pid:999999,exitCode:0};
 const files={realpathSync:x=>x,existsSync:()=>true,rmSync(){},writeFileSync:(file,value)=>writes.push({file,value}),readFileSync:file=>{
  if(file===planFile)return JSON.stringify(plan);
  if(file.endsWith('update-key.pem'))return 'fixture key';
  if(file.endsWith('update.json'))return JSON.stringify({bundleIdentifier:'fixture.overseer',platform:'darwin-arm64',dataMax:27});
  if(file.endsWith('product.json'))return JSON.stringify({nameLong:'Overseer'});
  if(file.endsWith('release.json'))return JSON.stringify(release);
  if(file.endsWith('standalone-update-ready.json'))return JSON.stringify({ready:true,overseerCommit:release.overseerCommit});
  throw Error('Unexpected file read '+file);
 }};
 const updater={verify:()=>release,digest:async()=>release.sha256,unpackVerified:()=>plan.staged,install:async(value,options)=>{await options.launch(value.app);return{status:'updated'};}};
 const cp={execFileSync:()=>'',spawn:(executable,args,options)=>{spawns.push({executable,args,options});return{pid:123456,on(event,handler){assert.equal(event,'error');assert.equal(typeof handler,'function');return this;},unref(){}};}};
 const requireFixture=name=>name==='fs'?files:name==='path'?path:name==='child_process'?cp:name==='./update.cjs'?updater:name==='./update-launch.cjs'?{argumentsFor}:(()=>{throw Error('Unexpected import '+name)})();
 await vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../standalone/native/update-host.cjs'),'utf8'),{require:requireFixture,__dirname:path.join(app,'Contents/Resources/app/overseer-native'),process:fakeProcess,setTimeout,console});
 assert.equal(fakeProcess.exitCode,0);assert.equal(spawns.length,1);assert.deepStrictEqual(spawns[0].args,[`--user-data-dir=${profile}`,`--shared-data-dir=${path.join(profile,'shared-data')}`,`--extensions-dir=${path.join(root,'extensions')}`]);
 assert(writes.some(x=>x.file.endsWith('update-result.json')&&JSON.parse(x.value).status==='updated'));
 console.log('Actual update host pins replacement user, shared-data and extension paths PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
