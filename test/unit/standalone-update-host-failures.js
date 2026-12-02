// Execute the shipped one-shot host and real install transaction without launching an app.
// Signatures and install are real; unpack, app validation and OS children are fixture boundaries.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm');
const {EventEmitter}=require('events');
const crypto=require('crypto'),keys=crypto.generateKeyPairSync('ed25519');
const updater=require('../../standalone/update.cjs');
const {argumentsFor}=require('../../standalone/native/update-launch.cjs');
const source=fs.readFileSync(path.join(__dirname,'../../standalone/native/update-host.cjs'),'utf8');
(async()=>{
 const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'standalone-update-host-failures-')));
 try{
  for(const mode of ['compatible-data','incompatible-data','spawn-error','early-exit','wrong-receipt','live-without-ready']){
   const root=path.join(top,mode),app=path.join(root,'Overseer.app'),staged=path.join(root,'staged.app'),previous=path.join(root,'previous.app');
   const profile=path.join(root,'profile'),folder=path.join(root,'standalone-update-fixture');
   fs.mkdirSync(folder,{recursive:true});fs.mkdirSync(profile);fs.writeFileSync(path.join(profile,'dirty-buffer'),'preserve');
   const release={version:'0.2.0',overseerCommit:'a'.repeat(40),codeOssCommit:'c'.repeat(40),dataMin:27,dataMax:27,sha256:'d'.repeat(64),bundleIdentifier:'fixture.overseer',platform:'darwin-arm64',artifactUrl:'https://fixture.invalid/app.zip'};
   const envelope={schema:1,release,signature:crypto.sign(null,Buffer.from(updater.canonical(release)),keys.privateKey).toString('base64')};
   function bundle(where,content){
    const native=path.join(where,'Contents/Resources/app/overseer-native');fs.mkdirSync(native,{recursive:true});
    fs.writeFileSync(path.join(where,'content'),content);
    fs.writeFileSync(path.join(native,'release.json'),JSON.stringify(release));
    fs.writeFileSync(path.join(native,'update.json'),JSON.stringify({bundleIdentifier:'fixture.overseer',platform:'darwin-arm64',dataMax:28}));
    fs.writeFileSync(path.join(native,'update-key.pem'),keys.publicKey.export({type:'spki',format:'pem'}));
    fs.writeFileSync(path.join(native,'deploy-lease.cjs'),`const fs=require('fs');exports.prepare=async()=>({hello:{data_schema_version:${mode==='incompatible-data'?28:27}},cancel:async()=>fs.appendFileSync(${JSON.stringify(path.join(root,'lease.log'))},'cancel\\n'),close:()=>fs.appendFileSync(${JSON.stringify(path.join(root,'lease.log'))},'close\\n')});`);
    fs.writeFileSync(path.join(where,'Contents/Resources/app/product.json'),JSON.stringify({nameLong:'Overseer'}));
   }
   bundle(app,'old');bundle(staged,'new');
   const planFile=path.join(folder,'plan.json');fs.writeFileSync(planFile,JSON.stringify({root,app,staged,archive:path.join(folder,'candidate.zip'),previous,envelope}));
   let clock=0,pid=100,live=false;const launched=[];
   const ready=path.join(root,'standalone-update-ready.json');
   const fakeProcess={argv:['node','update-host','--plan',planFile,'--profile',profile,'--socket',path.join(root,'fixture.sock')],env:{},pid:999999,exitCode:0,kill(){if(!live)throw Error('fixture ESRCH');}};
   const childProcess={execFileSync:()=>live?'101 '+app+'/Contents/MacOS/Overseer':'',spawn(executable,args){
    assert.deepStrictEqual(args,argumentsFor(profile,path.join(root,'extensions')));
    const content=fs.readFileSync(path.join(app,'content'),'utf8');launched.push(content);
    const child=new EventEmitter();child.pid=++pid;child.unref=()=>{};
    if(content==='old'){live=true;fs.writeFileSync(ready,JSON.stringify({ready:true,overseerCommit:release.overseerCommit}));}
    else if(mode==='spawn-error'){live=true;queueMicrotask(()=>{live=false;child.emit('error',Error('fixture EACCES'));});}
    else if(mode==='early-exit')live=false;
    else if(mode==='wrong-receipt'){live=false;fs.writeFileSync(ready,JSON.stringify({ready:true,overseerCommit:'b'.repeat(40)}));}
    else if(mode==='compatible-data'){live=true;fs.writeFileSync(ready,JSON.stringify({ready:true,overseerCommit:release.overseerCommit}));}
    else live=true;
    return child;
   }};
   const boundary={...updater,digest:async()=>release.sha256,unpackVerified:()=>staged,install:(plan,options)=>updater.install(plan,{...options,exchange:require('../standalone/fixture-exchange'),validate:()=>true})};
   class Clock extends Date{static now(){return clock;}}
   const imports={fs,path,child_process:childProcess,'./update.cjs':boundary,'./update-launch.cjs':{argumentsFor}};
   await vm.runInNewContext(source,{require:name=>{assert(Object.hasOwn(imports,name),'unexpected host import '+name);return imports[name];},__dirname:path.join(app,'Contents/Resources/app/overseer-native'),process:fakeProcess,Date:Clock,setTimeout:fn=>{clock+=1000;queueMicrotask(fn);},console});
   if(mode==='compatible-data')assert.strictEqual(fakeProcess.exitCode,0,fs.existsSync(path.join(root,'update-error.txt'))?fs.readFileSync(path.join(root,'update-error.txt'),'utf8'):'compatible host update failed');
   assert.strictEqual(fs.readFileSync(path.join(profile,'dirty-buffer'),'utf8'),'preserve');
   assert.strictEqual(fs.readFileSync(path.join(root,'lease.log'),'utf8'),'cancel\nclose\n','every failure releases lease exactly once');
   if(mode==='compatible-data'){
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root,'update-result.json'),'utf8')).status,'updated');assert.strictEqual(fs.readFileSync(path.join(app,'content'),'utf8'),'new');assert.strictEqual(fs.readFileSync(path.join(previous,'content'),'utf8'),'old');assert.deepStrictEqual(launched,['new']);
   }else if(mode==='incompatible-data'){
    assert.strictEqual(fakeProcess.exitCode,1);assert.match(fs.readFileSync(path.join(root,'update-error.txt'),'utf8'),/live daemon data.*incompatible/);assert.strictEqual(fs.readFileSync(path.join(app,'content'),'utf8'),'old');assert(!fs.existsSync(previous));assert.deepStrictEqual(launched,[]);
   }else if(mode==='live-without-ready'){
    assert.strictEqual(fakeProcess.exitCode,0);assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root,'update-result.json'),'utf8')).status,'needs_attention');
    assert.strictEqual(fs.readFileSync(path.join(app,'content'),'utf8'),'new');assert.strictEqual(fs.readFileSync(path.join(previous,'content'),'utf8'),'old');assert.deepStrictEqual(launched,['new']);
   }else{
    assert.strictEqual(fakeProcess.exitCode,1);assert.match(fs.readFileSync(path.join(root,'update-error.txt'),'utf8'),/previous application was restored/);
    if(mode==='spawn-error')assert.match(fs.readFileSync(path.join(root,'update-error.txt'),'utf8'),/fixture EACCES/);
    assert.strictEqual(fs.readFileSync(path.join(app,'content'),'utf8'),'old');assert.deepStrictEqual(launched,['new','old']);assert(!fs.existsSync(path.join(root,'update-result.json')));
   }
   console.log('actual update host/transaction '+mode+': PASS');
  }
 }finally{fs.rmSync(top,{recursive:true,force:true});}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
