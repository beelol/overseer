// Actual reference entry refusal and installed-byte guards. No app/daemon/network launched.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {referenceInput,bindInstalled,diagnosticIdentity}=require('../standalone/editor-reference'),{installTarget}=require('../standalone/editor-support');
const {permissionEnvironment}=require('../standalone/permission-support');
(async()=>{
 await assert.rejects(()=>require('../standalone/scenario-editor').run({phase:'trust'}),/explicit official/);
 await assert.rejects(()=>require('../standalone/scenario-editor').run({official:true,phase:'unknown'}),/explicit official/);
 assert.deepStrictEqual(diagnosticIdentity('',12345,true),{owner:'',observerPid:12345,client:'official-vscode'});
 assert.throws(()=>diagnosticIdentity('',12345,false),/host-specific/);assert.throws(()=>diagnosticIdentity('a'.repeat(24),12345,true),/host-specific/);assert.throws(()=>diagnosticIdentity('',1,true),/observer PID/);
 await assert.rejects(()=>referenceInput({OVERSEER_STANDALONE_TEST_BUILD:'/candidate'}),/refuses/);
 await assert.rejects(()=>referenceInput({OVERSEER_UI_FOREGROUND:'1'}),/hidden/);
 await assert.rejects(()=>referenceInput({OVERSEER_CODE:'/not-official/code'}),/official Code/);
 await assert.rejects(()=>referenceInput({OVERSEER_EDITOR03_REFERENCE_VSIX:'/Users/synthetic-owner/private'}),/explicit private/);
 await assert.rejects(()=>referenceInput({}),/explicit private/);
 const root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-ui-editor-reference-unit-'));
 try{
  const s={root,home:path.join(root,'overseer-home'),profile:path.join(root,'profile'),extensions:path.join(root,'extensions')};
  fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));s.baseEnv=()=>permissionEnvironment(s,{PATH:'/usr/bin:/bin',OPENAI_API_KEY:'must-not-forward',VSCODE_IPC_HOOK_CLI:'/synthetic-hook'});
  const target=installTarget(s,{officialReference:true,app:'/Applications/Visual Studio Code.app'},{official:true});
  assert.strictEqual(target.cli,'/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code');assert(target.env.HOME.startsWith(root+'/'));assert(!target.env.OPENAI_API_KEY&&!target.env.VSCODE_IPC_HOOK_CLI);
  assert.throws(()=>installTarget(s,{officialReference:true,app:'/Applications/Other.app'},{official:true}),/actual official/);
  assert.throws(()=>installTarget({...s,standalone:{}},{officialReference:true,app:'/Applications/Visual Studio Code.app'},{official:true}),/refuses a native/);
  const names=['src/command-center.js','src/primary-editor.js','src/arrangement.js','src/review.js','src/daemon-client.js','media/conversation.js','media/run-panel.js','bin/overseerd-darwin-arm64'],folder=path.join(s.extensions,'beelol.overseer-0.1.0');
  const members=names.map(file=>{const dest=path.join(folder,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,'inert '+file);return{path:'extension/'+file,sha256:crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex')};});
  assert.strictEqual(bindInstalled(s,{members}).length,names.length);fs.appendFileSync(path.join(folder,names[0]),'changed');assert.throws(()=>bindInstalled(s,{members}),/reference differs/);
  fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid+1}));assert.throws(()=>installTarget(s,{officialReference:true,app:'/Applications/Visual Studio Code.app'},{official:true}),/own the permission fixture/);
  console.log('official editor entry, canonical private fixture and installed reference byte guards: PASS');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
