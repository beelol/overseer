const test=require('node:test'),assert=require('node:assert/strict'),path=require('path'),fs=require('fs'),os=require('os'),vm=require('vm');
const {agentShell,dashboardShell,observe}=require('../ui/presentation-fixture');
const root=path.resolve(__dirname,'../../extension');
test('actual shipped Agent and primary HTML retain constructor scripts and native identities',()=>{
 const attrs={runId:'real-fixture-run',repository:'file:///private/tmp/fixture',mode:'task_start',target:'main',view:'chat'};
 const agent=agentShell(root,attrs),primary=dashboardShell(root,{layers:'{}'});
 for(const html of [agent,primary]){
  for(const script of ['conversation.js','prompt-tools.js','chat.js','markdown.js','vendor/purify.min.js'])assert(html.includes(script),script);
  assert.match(html,/Content-Security-Policy/);assert.match(html,/nonce-/);
  assert(!html.includes('snapshot-clone'));
 }
 assert.match(agent,/data-run-id="real-fixture-run"/);assert.match(agent,/data-view="chat"/);assert.match(agent,/branch-diff\/dist\/review.js/);
 assert.match(primary,/dashboard.js/);
 assert(primary.includes('https://overseer-presentation.invalid/media/voice/overseer-logo-core.png'));
 assert(!primary.includes('vscode-cdn.net'));assert.match(primary,/data-grid-only=''/);
 assert.match(dashboardShell(root,{gridOnly:true}),/data-grid-only='1'/, 'Grid fixture must use the real grid-only constructor input');
});
test('shipped shell construction fails closed when its source boundary changes',()=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'ovs-presentation-source-'));
 try{
  fs.mkdirSync(path.join(temp,'src'),{recursive:true});fs.copyFileSync(path.join(root,'src/webview-html.js'),path.join(temp,'src/webview-html.js'));
  fs.writeFileSync(path.join(temp,'src/command-center.js'),'changed constructor');
  assert.throws(()=>dashboardShell(temp,{}),/Shipped dashboard HTML assignment unavailable/);
  fs.mkdirSync(path.join(temp,'branch-diff/review'),{recursive:true});fs.writeFileSync(path.join(temp,'branch-diff/review/panel.js'),'changed constructor');
  assert.throws(()=>agentShell(temp,{}),/Shipped Agent HTML block unavailable/);
 }finally{fs.rmSync(temp,{recursive:true,force:true})}
});
test('capture records real host message payloads rather than rendered DOM or computed responsive state',async()=>{
 let listener;const window={addEventListener:(type,callback)=>{assert.equal(type,'message');listener=callback}};
 await observe({eval:source=>vm.runInNewContext(source,{window})});
 const snapshot={type:'snapshot',version:7,entries:[{path:'file.txt'}]};listener({data:snapshot});
 listener({data:{type:'unrelated',private:'not retained'}});
 assert.equal(window.__presentationMessages.length,1);assert.strictEqual(window.__presentationMessages[0],snapshot);
});

test('candidate defaults use the qualified matrix and preserve explicit native diagnostic mode',()=>{
 const source=fs.readFileSync(path.resolve(__dirname,'../ui/scenario-audit.js'),'utf8');
 const declaration=source.match(/^const browserMatrix = (.+);$/m)?.[1];
 assert(declaration,'actual candidate option boundary must remain testable');
 for(const [value,want] of [[undefined,true],['1',true],['0',false]]){
  const env={};if(value!==undefined)env.OVERSEER_AUDIT_BROWSER_MATRIX=value;
  assert.equal(vm.runInNewContext(declaration,{process:{env}}),want,String(value));
 }
});
