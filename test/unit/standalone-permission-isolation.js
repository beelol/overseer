// Execute real entry routing and coordinate guards with all process/UI creation disabled.
const assert=require('assert'),Module=require('module'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const {permissionMode,permissionPoint}=require('../standalone/permission-support');
assert.throws(()=>permissionMode({},false),/Supply an isolated/);
assert.throws(()=>permissionMode({OVERSEER_STANDALONE_TEST_BUILD:'/private-fixture'},true),/Official/);
assert.throws(()=>permissionMode({OVERSEER_STANDALONE_TEST_BUILD:'/private-fixture',OVERSEER_UI_FOREGROUND:'1'},false),/hidden/);
assert.deepStrictEqual(permissionMode({OVERSEER_STANDALONE_ROOT:'/private-fixture'},false),{build:'/private-fixture'});
assert.throws(()=>permissionMode({},true),/explicit reference/);
assert.throws(()=>permissionMode({OVERSEER_STANDALONE_TEST_BUILD:'/private-fixture',OVERSEER_PERMISSION_VSIX:'/reference'},false),/official reference override/);
assert.throws(()=>permissionMode({OVERSEER_PERMISSION_VSIX:'/reference',OVERSEER_PERMISSION_VSIX_SHA256:'a'.repeat(64),OVERSEER_CODE:'/private/native/bin'},true),/actual official/);
const inner={x:20,y:30,w:400,h:500},frames=[{x:10,y:15,src:'vscode-webview://real-agent/index.html'},{x:900,y:0,src:'vscode-webview://real-agent-other/index.html'}];
assert.deepStrictEqual(permissionPoint(inner,frames,'vscode-webview://real-agent'),{x:30,y:45});
assert.throws(()=>permissionPoint(inner,frames,'vscode-webview://missing-agent'),/one exact/,'a missing native frame cannot fall back to the first different Agent');
assert.throws(()=>permissionPoint(inner,[...frames,frames[0]],'vscode-webview://real-agent'),/one exact/);
assert.throws(()=>permissionPoint(inner,frames,'https://foreign'),/actual webview/);
const saved=Object.fromEntries(['OVERSEER_STANDALONE_TEST_BUILD','OVERSEER_STANDALONE_ROOT','OVERSEER_UI_FOREGROUND','OVERSEER_CODE','OVERSEER_PERMISSION_VSIX','OVERSEER_PERMISSION_VSIX_SHA256'].map(key=>[key,process.env[key]]));
const names=[],stop=new Error('stop before any UI/process/path creation'),load=Module._load;
Module._load=function(name,parent,...args){
 if(parent?.filename.endsWith('/standalone/scenario-permission.js')&&name==='../../standalone/shell')return{manifest:()=>({connection:'isolated',distribution:'development'})};
 if(parent?.filename.endsWith('/standalone/scenario-permission.js')&&name==='./artifact-input')return{artifactInput:async()=>({artifact:{file:'/synthetic-vsix'}})};
 if(name==='../ui/harness'&&parent?.filename.endsWith('/standalone/scenario-permission.js'))return{Session:class{constructor(name){names.push(name);throw stop;}}};return load.call(this,name,parent,...args);};
const {run}=require('../standalone/scenario-permission');
(async()=>{
 let reference;
 try{
  for(const key of Object.keys(saved))delete process.env[key];
  await assert.rejects(()=>run(),/Supply an isolated/);assert.strictEqual(names.length,0,'missing explicit native build must not start official Code');
  process.env.OVERSEER_STANDALONE_TEST_BUILD='/private-fixture';
  await assert.rejects(()=>run(),error=>error===stop);assert.deepStrictEqual(names,['standalone-permissions']);
  await assert.rejects(()=>run({official:true}),/Official/);assert.strictEqual(names.length,1,'mixed modes refuse before profile creation');
  delete process.env.OVERSEER_STANDALONE_TEST_BUILD;
  reference=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'permission-entry-unit-')),'reference.vsix');fs.writeFileSync(reference,'routing-only synthetic archive bytes');
  process.env.OVERSEER_PERMISSION_VSIX=reference;process.env.OVERSEER_PERMISSION_VSIX_SHA256='0'.repeat(64);
  await assert.rejects(()=>run({official:true}),/artifact hash must match/);assert.strictEqual(names.length,1,'wrong artifact refuses before Session');
  process.env.OVERSEER_PERMISSION_VSIX_SHA256=crypto.createHash('sha256').update(fs.readFileSync(reference)).digest('hex');
  await assert.rejects(()=>run({official:true}),error=>error===stop);assert.deepStrictEqual(names,['standalone-permissions','official-permissions']);fs.rmSync(path.dirname(reference),{recursive:true,force:true});
  console.log('actual permission entry uses fresh explicit Sessions and exact rendered-frame authority: PASS');
 }finally{if(reference)fs.rmSync(path.dirname(reference),{recursive:true,force:true});Module._load=load;for(const [key,value]of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
})().catch(error=>{console.error(error);process.exitCode=1;});
