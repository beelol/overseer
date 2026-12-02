// Real artifact validation/build-selection methods; synthetic private files only.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
(async()=>{
 const m=await import('../../phone/scripts/lib/android-artifact.mjs');
 const root=fs.realpathSync(fs.mkdtempSync('/private/tmp/ovs-android-ac210-artifact-unit-'));fs.chmodSync(root,0o700);
 const repo=path.join(root,'repo'),phone=path.join(repo,'phone'),hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 const write=(p,data)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,data);};
 const env={PATH:'/usr/bin:/bin',HOME:path.join(root,'home'),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@localhost',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@localhost'};
 const git=(...args)=>cp.execFileSync('/usr/bin/git',args,{cwd:repo,env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try{
  write(path.join(root,'OWNED-PREP'),'owned\n');write(path.join(repo,'.gitignore'),'phone/android/\n');write(path.join(phone,'package-lock.json'),'{}\n');write(path.join(phone,'src/app.ts'),'native input\n');write(path.join(phone,'scripts/lib/run-shared.mjs'),'launch helper\n');
  git('init','-q');git('add','.');git('-c','commit.gpgsign=false','commit','-qm','fixture');
  const nativeProject={'build.gradle':'generated native input\n'};for(const[k,v]of Object.entries(nativeProject))write(path.join(phone,'android',k),v);
  const files={apk:path.join(phone,'android/app/build/outputs/apk/debug/app-debug.apk'),daemon:path.join(root,'rust-target/debug/overseerd'),tui:path.join(root,'rust-target/debug/overseer-tui')};write(files.apk,'approved fixture APK');write(files.daemon,'approved fixture daemon');write(files.tui,Buffer.concat([Buffer.from('cffaedfe','hex'),Buffer.from('retained real-file type fixture')]));
  const policy={apk:hash(files.apk),daemon:hash(files.daemon),tui:hash(files.tui),nativeTree:m.nativeSourceTree(repo),lock:hash(path.join(phone,'package-lock.json')),launchHelper:hash(path.join(phone,'scripts/lib/run-shared.mjs')),buildSource:git('rev-parse','HEAD'),nativeProject:Object.fromEntries(Object.keys(nativeProject).map(k=>[k,hash(path.join(phone,'android',k))]))};
  const receipt={v:1,root,architecture:'arm64-v8a',buildSource:policy.buildSource,sourceHead:policy.buildSource,nativeTree:policy.nativeTree,apk:policy.apk,daemon:policy.daemon,tui:policy.tui};const selected=path.join(root,'artifact.json');const save=value=>fs.writeFileSync(selected,JSON.stringify(value));save(receipt);
  const fsMethods=['lstatSync','realpathSync','statSync','readFileSync'];
  for(const selector of ['/Users/example/owner-file.json',root+'/../../Users/example/owner-file.json','relative-artifact.json']){
   const originals=Object.fromEntries(fsMethods.map(k=>[k,fs[k]]));let accesses=0;
   try{for(const k of fsMethods)fs[k]=()=>{accesses++;throw Error('blocked unexpected filesystem access');};assert.throws(()=>m.verifyAndroidArtifact(selector,repo,policy));assert.equal(accesses,0,'foreign/traversal selectors must refuse before ANY filesystem access');}
   finally{for(const k of fsMethods)fs[k]=originals[k];}
  }
  const originals=Object.fromEntries(fsMethods.map(k=>[k,fs[k]]));let foreignAccesses=0;
  save({...receipt,root:'/Users/example/owner-state'});
  try{for(const k of fsMethods)fs[k]=(...args)=>{if(String(args[0]).startsWith('/Users/example/owner-state')){foreignAccesses++;throw Error('blocked owner root');}return originals[k](...args);};assert.throws(()=>m.verifyAndroidArtifact(selected,repo,policy));assert.equal(foreignAccesses,0,'parsed foreign root must be rejected before filesystem access');}
  finally{for(const k of fsMethods)fs[k]=originals[k];save(receipt);}
  const artifact=m.verifyAndroidArtifact(selected,repo,policy);assert.equal(artifact.apk,files.apk);assert.equal(artifact.tuiType,'Mach-O 64-bit little-endian');assert.equal(artifact.tuiQualification,'unqualified copy-only; never executed');
  let builds=0;await m.prepareAndroidBuild(artifact,()=>{throw Error('prebuild/Gradle must not run for qualified bytes');});await m.prepareAndroidBuild(null,()=>{builds++;});assert.equal(builds,1,'normal build path preserved');
  for(const mutate of [r=>r.v=2,r=>r.architecture='x86_64',r=>r.sourceHead='stale',r=>r.buildSource='stale',r=>r.nativeTree='stale',r=>r.apk='stale',r=>r.daemon='stale',r=>r.tui='stale',r=>r.root='/tmp/foreign']){const changed=structuredClone(receipt);mutate(changed);save(changed);assert.throws(()=>m.verifyAndroidArtifact(selected,repo,policy));}save(receipt);
  for(const file of [files.apk,files.daemon,files.tui,path.join(phone,'package-lock.json'),path.join(phone,'scripts/lib/run-shared.mjs'),path.join(phone,'android/build.gradle'),path.join(phone,'src/app.ts')]){const before=fs.readFileSync(file);fs.appendFileSync(file,'changed');assert.throws(()=>m.verifyAndroidArtifact(selected,repo,policy));fs.writeFileSync(file,before);}
  const untracked=path.join(phone,'src/new-native.ts');write(untracked,'new');assert.throws(()=>m.verifyAndroidArtifact(selected,repo,policy));fs.unlinkSync(untracked);
  const marker=path.join(root,'OWNED-PREP');fs.renameSync(marker,marker+'.held');assert.throws(()=>m.verifyAndroidArtifact(selected,repo,policy));fs.renameSync(marker+'.held',marker);
  const link=path.join(root,'link.json');fs.symlinkSync(selected,link);assert.throws(()=>m.verifyAndroidArtifact(link,repo,policy));fs.writeFileSync(selected,' '.repeat(16385));assert.throws(()=>m.verifyAndroidArtifact(selected,repo,policy));save(receipt);
  assert.throws(()=>m.qualifiedAndroidArtifact({strict:false},repo,{OVERSEER_ANDROID_PREBUILT_RECEIPT:selected}),/complete strict/);
  assert.throws(()=>m.qualifiedAndroidArtifact({strict:true},repo,{OVERSEER_ANDROID_PREBUILT_RECEIPT:selected}),/stale source/,'runtime has no fixture-policy override');
  const {androidLaunchArguments}=await import('../../phone/scripts/lib/run-shared.mjs');assert.deepEqual(androidLaunchArguments({instance:'dev-a',host:'10.0.2.2',port:47901,fingerprint:'a'.repeat(16)}),['--es','overseer.instance','dev-a','--es','overseer.host','10.0.2.2','--ei','overseer.port','47901','--es','overseer.fingerprint','a'.repeat(16)]);
  // Execute the real runner: a receipt outside complete strict qualification must
  // refuse before even Java/ADB/build callbacks. No SDK or native process exists.
  const result=cp.spawnSync(process.execPath,[path.resolve('phone/scripts/run-android.mjs'),'--stop'],{env:{PATH:'/usr/bin:/bin',HOME:env.HOME,OVERSEER_ANDROID_PREBUILT_RECEIPT:selected},encoding:'utf8',timeout:5000});assert.notEqual(result.status,0);assert.match(result.stderr,/complete strict private target/);assert(!/Gradle|Emulator:|open on/.test(result.stdout));
  console.log('Actual Android artifact validation, stale/foreign refusal, build bypass, native intent and runner-before-device guards PASS');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});
