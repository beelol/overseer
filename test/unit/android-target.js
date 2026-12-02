// Actual private Android target/runner methods; fake SDK commands never reach ADB.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
(async()=>{
 const {androidTarget,privateAdbServerArgs,qualificationEnvironment}=await import('../../phone/scripts/lib/android-target.mjs');
 const root=fs.realpathSync(fs.mkdtempSync('/private/tmp/ovs-android-ac210-unit-'));
 try{
  for(const name of ['home','android','avd','gradle','m2','prefs','sdk/platform-tools','jdk/bin'])fs.mkdirSync(path.join(root,name),{recursive:true});
  fs.writeFileSync(path.join(root,'jdk/release'),'JAVA_VERSION="17.0.19"\n');fs.writeFileSync(path.join(root,'jdk/bin/java'),"#!/bin/sh\nprintf 'openjdk version \"17.0.19\"\\n' >&2\n",{mode:0o700});
  const env={PATH:process.env.PATH,OVERSEER_ANDROID_QUALIFICATION_ROOT:root,OVERSEER_ANDROID_AVD:'Overseer_AC210_deadbeef',OVERSEER_ANDROID_SERIAL:'emulator-5680',ANDROID_ADB_SERVER_PORT:'48051',ANDROID_ADB_SERVER_ADDRESS:'127.0.0.1',ADB_SERVER_SOCKET:'tcp:127.0.0.1:48051',ADB_USB:'0',ADB_MDNS:'0',ADB_MDNS_AUTO_CONNECT:'0',ADB_LOCAL_TRANSPORT_MAX_PORT:'0',HOME:path.join(root,'home'),ANDROID_USER_HOME:path.join(root,'android'),ANDROID_AVD_HOME:path.join(root,'avd'),GRADLE_USER_HOME:path.join(root,'gradle'),ANDROID_HOME:path.join(root,'sdk'),JAVA_HOME:path.join(root,'jdk')};
  env.ANDROID_SERIAL=env.OVERSEER_ANDROID_SERIAL;env.ANDROID_SDK_ROOT=env.ANDROID_HOME;env.ANDROID_EMULATOR_HOME=env.ANDROID_USER_HOME;
  env.JAVA_TOOL_OPTIONS=`-Duser.home=${env.HOME} -Dmaven.repo.local=${root}/m2 -Djava.util.prefs.userRoot=${root}/prefs`;
  env.PATH=path.join(root,'jdk/bin')+':/usr/bin:/bin';
  const descriptor={v:1,root,avd:env.OVERSEER_ANDROID_AVD,serial:env.OVERSEER_ANDROID_SERIAL,serverPort:48051};
  fs.writeFileSync(path.join(root,'android-target.json'),JSON.stringify(descriptor));
  const target=androidTarget(env);
  assert.deepEqual(target.args(['-s',target.serial,'shell','am','force-stop','fixture']),['-H','127.0.0.1','-P','48051','-s','emulator-5680','shell','am','force-stop','fixture']);
  for(const args of [['devices'],['-s','foreign','shell'],['shell','-P','5037'],['kill-server'],['connect','localhost']])assert.throws(()=>target.args(args));
  for(const mutate of [e=>delete e.JAVA_TOOL_OPTIONS,e=>e.JAVA_TOOL_OPTIONS='-Duser.home=/foreign',e=>delete e.OVERSEER_ANDROID_QUALIFICATION_ROOT,e=>delete e.OVERSEER_ANDROID_SERIAL,e=>e.ANDROID_ADB_SERVER_PORT='5037',e=>e.ANDROID_ADB_SERVER_ADDRESS='localhost',e=>e.ADB_SERVER_SOCKET='tcp:localhost:5037',e=>e.OVERSEER_ANDROID_AVD='Overseer_API_35',e=>e.GRADLE_USER_HOME=os.tmpdir(),e=>delete e.ANDROID_USER_HOME,e=>delete e.ADB_USB,e=>e.ADB_USB='1',e=>delete e.ADB_MDNS,e=>e.ADB_MDNS='1',e=>e.ADB_MDNS_AUTO_CONNECT='',e=>e.ADB_MDNS_AUTO_CONNECT='adb-tls-connect',e=>e.ADB_LOCAL_TRANSPORT_MAX_PORT='5585']){const changed={...env};mutate(changed);assert.throws(()=>androidTarget(changed));}
  const help='--one-device ADB_MDNS_AUTO_CONNECT ADB_LOCAL_TRANSPORT_MAX_PORT';
  assert.deepEqual(privateAdbServerArgs(target,help),['-L','tcp:localhost:48051','--one-device','emulator-5680','server','nodaemon']);
  assert.throws(()=>privateAdbServerArgs(target,'old help'));
  assert.deepEqual(androidTarget({}).args(['devices']),['devices'],'normal helper keeps legacy behavior');
  assert.equal(androidTarget({}).avd,'Overseer_API_35');
  // --stop executes the real runner's exact-device selection, without Gradle/boot.
  const log=path.join(root,'adb-argv.jsonl'),fake=path.join(root,'sdk/platform-tools/adb');
  fs.writeFileSync(fake,`#!${process.execPath}\nconst fs=require('fs');fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(process.argv.slice(2))+'\\n');if(process.argv.includes('name'))console.log(process.env.FAKE_AVD||'Overseer_AC210_deadbeef');\n`,{mode:0o700});
  const runner=path.resolve(__dirname,'../../phone/scripts/run-android.mjs');
  const stopped=cp.spawnSync(process.execPath,[runner,'--stop'],{env,encoding:'utf8'});assert.equal(stopped.status,0,stopped.stderr);
  const calls=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);assert.equal(calls.length,2);
  for(const args of calls){assert.deepEqual(args.slice(0,6),['-H','127.0.0.1','-P','48051','-s','emulator-5680']);assert(!args.includes('devices'));}
  fs.writeFileSync(log,'');const wrong=cp.spawnSync(process.execPath,[runner,'--stop'],{env:{...env,FAKE_AVD:'Owner_AVD'},encoding:'utf8'});assert.notEqual(wrong.status,0);assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,1,'wrong AVD cannot reach force-stop');
  for(const selector of [path.join(root,'missing-artifact.json'),path.join(root,'foreign-artifact.json')]){if(selector.includes('foreign'))fs.writeFileSync(selector,JSON.stringify({v:1,root:'/tmp/foreign'}));const denied=cp.spawnSync(process.execPath,[runner,'--stop'],{env:{...env,OVERSEER_ANDROID_PREBUILT_RECEIPT:selector},encoding:'utf8',timeout:5000});assert.notEqual(denied.status,0);assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,1,'strict stale/foreign artifact refuses before ADB');}
  env.OVERSEER_ANDROID_PREBUILT_RECEIPT=path.join(root,'selected-artifact.json');
  const source=fs.readFileSync(path.resolve(__dirname,'../../scripts/dev'),'utf8'),start=source.indexOf('function clientEnv('),end=source.indexOf('\n}',start)+2;assert(start>=0&&end>start);
  const preserve=process.env;process.env={...env,OVERSEER_HOME:'/foreign/home',OVERSEER_SOCKET:'/foreign/socket',OVERSEER_INSTANCE:'dev-foreign'};
  try{const selected=new Function(source.slice(start,end)+';return clientEnv({id:"dev-a",home:"/private/dev-a",socket:"/private/a.sock",daemon:"/private/a"});')();for(const key of ['OVERSEER_ANDROID_AVD','OVERSEER_ANDROID_SERIAL','OVERSEER_ANDROID_QUALIFICATION_ROOT','OVERSEER_ANDROID_PREBUILT_RECEIPT'])assert.equal(selected[key],env[key]);assert.equal(selected.OVERSEER_HOME,'/private/dev-a');assert.equal(selected.OVERSEER_INSTANCE,'dev-a');}finally{process.env=preserve;}
  const frozen=qualificationEnvironment(env);assert(Object.isFrozen(frozen));
  const methodStart=source.indexOf('async function stopPhoneUnlocked('),methodEnd=source.indexOf('\n}',methodStart)+2;assert(methodStart>=0&&methodEnd>methodStart);
  const metadata={phone:{platform:'android',repo:path.resolve(__dirname,'../..'),runner,pid:null,androidQualification:frozen}};let stopEnv;
  const invoke=new Function('require','path','real','die','readMeta','alive','commandOf','killPhoneProcessTree','killAll','cp','process','clientEnv','writeMeta','i','meta',source.slice(methodStart,methodEnd)+';return stopPhoneUnlocked(i,meta);');
  await invoke(require,path,fs.realpathSync,value=>{throw Error(value)},()=>metadata,()=>false,()=>'',async()=>{},async()=>{},{spawnSync:(program,args,options)=>{stopEnv=options.env;return {status:0}}},process,()=>({HOME:'/foreign',OVERSEER_ANDROID_SERIAL:'emulator-5554'}),()=>{}, {id:'dev-a'},metadata);
  assert.equal(stopEnv.OVERSEER_ANDROID_SERIAL,env.OVERSEER_ANDROID_SERIAL,'stop uses frozen launch serial, not another caller');
  assert.equal(stopEnv.OVERSEER_ANDROID_PREBUILT_RECEIPT,env.OVERSEER_ANDROID_PREBUILT_RECEIPT,'stop retains the exact selected artifact receipt');
  delete env.OVERSEER_ANDROID_PREBUILT_RECEIPT;
  assert.equal(stopEnv.ANDROID_ADB_SERVER_PORT,'48051');assert.equal(stopEnv.HOME,env.HOME);
  const originalEnv=process.env;process.env={...env};
  try{const module=await import('../../phone/e2e/device.mjs');const device=module.device('android');assert.equal(device.id,'emulator-5680');device.keys();device.installed();}finally{process.env=originalEnv;}
  const deviceCalls=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse).slice(1);
  assert(deviceCalls.length>=3);for(const args of deviceCalls)assert.deepEqual(args.slice(0,6),['-H','127.0.0.1','-P','48051','-s','emulator-5680']);
  const {nativeNodes,nodeForId,pointForNode,rebaseCloneLinks}=await import('../ui/phone-dev-android.mjs');
  const nodes=nativeNodes('<hierarchy><node resource-id="pair.code" enabled="true" bounds="[10,20][110,60]" text="A&amp;B"/><node resource-id="app:id/agents.row.run-a" bounds="[0,0][20,20]"/></hierarchy>');
  assert.equal(nodes[0].text,'A&B');assert.deepEqual(pointForNode(nodeForId(nodes,'pair.code')),{x:60,y:40});assert(nodeForId(nodes,'agents.row.run-a'));assert.throws(()=>pointForNode({enabled:'false',bounds:'[0,0][0,0]'}));
  const original=path.join(root,'source-cache'),copy=path.join(root,'copy-cache');fs.mkdirSync(original);fs.mkdirSync(copy);for(const dir of [original,copy])fs.writeFileSync(path.join(dir,'artifact'),'unchanged');fs.symlinkSync(path.join(original,'artifact'),path.join(original,'link'));fs.symlinkSync(path.join(original,'artifact'),path.join(copy,'link'));rebaseCloneLinks(original,copy);assert.equal(fs.realpathSync(path.join(copy,'link')),path.join(copy,'artifact'));assert.equal(fs.readFileSync(path.join(original,'artifact'),'utf8'),'unchanged');fs.symlinkSync('/private/tmp',path.join(original,'outside'));fs.symlinkSync('/private/tmp',path.join(copy,'outside'));assert.throws(()=>rebaseCloneLinks(original,copy),/External symlink/);
  const driver=fs.readFileSync(path.resolve(__dirname,'../ui/scenario-phone-dev-instance.js'),'utf8'),line=driver.split('\n').find(l=>l.includes('await waitForOutput(phone'));
  const regexExpression=line.slice(line.indexOf('new RegExp('),line.lastIndexOf(', 420000'));
  const outputMatcher=new Function('simulatorName','return '+regexExpression)('Overseer_AC210_deadbeef');assert(outputMatcher.test('fixture (debug) is open on Overseer_AC210_deadbeef'));
  const {createNativeProofCleanup}=require('../ui/phone-dev-instance-lifecycle');
  const retained=fs.mkdtempSync('/private/tmp/ovs-android-ac210-cleanup-unit-');fs.writeFileSync(path.join(retained,'owner-marker'),'owned');
  try{const cleanup=createNativeProofCleanup({cleanDev:async()=>{},children:()=>[],simulator:()=> 'fixture-owned',deleteSimulator:async()=>{throw Error('fixture cleanup uncertainty')},generatedPaths:[],writeLog:async()=>{},temp:retained,keepTempOnCleanupError:true,note:()=>{}});await assert.rejects(cleanup);assert(fs.existsSync(path.join(retained,'owner-marker')));}finally{fs.rmSync(retained,{recursive:true,force:true});}
  console.log('Actual Android strict target, private endpoint, runner stop identity and dev environment preservation PASS');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});
