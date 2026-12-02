// Unavailable worktrees keep exact command identity without exposing internal IDs.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
let received,options;const commands=[],panel={webview:{onDidReceiveMessage:fn=>received=fn},onDidDispose(){},reveal(){}};
const vscode={Uri:{joinPath:()=>'/fixture/mark'},window:{createWebviewPanel:()=>panel},commands:{executeCommand:(...args)=>commands.push(args)}};
const source=fs.readFileSync(require.resolve('../../extension/src/inspection-empty'),'utf8'),moduleValue={exports:{}};
vm.runInNewContext(source,{module:moduleValue,exports:moduleValue.exports,require:name=>name==='vscode'?vscode:name==='./webview-html'?{localRoots:()=>[],page:(_view,_root,value)=>{options=value;return value.body;}}:require(name)});
(async()=>{
 const view=new moduleValue.exports.InspectionEmpty({extensionUri:'/fixture'}),id='r-internal-fixture';
 await view.open(1,{id,title:'Removed worktree',status:'waiting_for_user'},'The worktree was removed.');
 assert(options.body.includes('Removed worktree'));assert(!options.body.includes(id),'visible explanation must not print internal actor IDs');assert(!options.body.includes('waiting_for_user'));
 assert(options.bodyAttrs.includes(id),'the native surface retains its exact actor identity');
 received({command:'overseer.showOutput'});assert.deepEqual(commands,[['overseer.showOutput',id]],'Recorded conversation keeps the exact original actor');
 await view.deserializeWebviewPanel(panel,{actor:{id,title:id,status:'completed'},reason:'The worktree was removed.'});
 assert.equal(panel.title,'Agent: Agent');assert(!options.body.includes(id),'legacy fallback titles cannot re-expose internal IDs');assert(options.bodyAttrs.includes(id));
 console.log('Unavailable inspection keeps actor-bound conversation and friendly visible identity PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
