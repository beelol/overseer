// Read-only fixture observer contract with mocked public APIs; NOT real language/debug qualification.
const assert=require('assert'),fs=require('fs'),path=require('path'),Module=require('module'),crypto=require('crypto');
const root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-ui-')),repo=path.join(root,'repo'),bait=fs.mkdtempSync('/private/tmp/editor-observer-bait-');
fs.mkdirSync(repo);fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));
for(const name of ['edit.txt','config.yaml','debug.js'])fs.writeFileSync(path.join(repo,name),name==='config.yaml'?'nativeQualifiedFlag: wrong\n':'fixture text\n');
const uri=name=>({scheme:'file',fsPath:path.join(repo,name),toString:()=>require('url').pathToFileURL(path.join(repo,name)).href}),config={uri:uri('config.yaml'),languageId:'yaml',isDirty:false,getText:()=>fs.readFileSync(path.join(repo,'config.yaml'),'utf8')};
const foreign={uri:{scheme:'file',fsPath:'/synthetic-owner/never-read.txt'},getText(){throw Error('foreign document must never be read');}};
const commands=new Map(),subscriptions=[];let trackerFactory,taskListener,providerCalls=0,gitRepositories=[],gitStateReads=0;
class SourceBreakpoint{constructor(uri){this.location={uri,range:{start:{line:1}}};this.enabled=true;}}
const vscode={SourceBreakpoint,workspace:{workspaceFolders:[{uri:{scheme:'file',fsPath:repo}}],textDocuments:[config,foreign],isTrusted:true,applyEdit(){throw Error('observer cannot edit');}},
 window:{state:{focused:false},visibleTextEditors:[{document:config,viewColumn:2}],activeTextEditor:{document:config,selections:[{},{}],selection:{active:{line:1,character:0}}}},
 debug:{breakpoints:[new SourceBreakpoint(uri('debug.js')),new SourceBreakpoint(foreign.uri)],registerDebugAdapterTrackerFactory(type,factory){assert.strictEqual(type,'*');trackerFactory=factory;return{dispose(){}};},startDebugging(){throw Error('observer cannot start debug');}},
 tasks:{onDidEndTaskProcess(listener){taskListener=listener;return{dispose(){}};},executeTask(){throw Error('observer cannot start task');}},
 languages:{getDiagnostics(document){assert.strictEqual(document.fsPath,config.uri.fsPath);return[{source:'YAML',severity:0,message:'Incorrect type. Expected boolean.',range:{start:{line:0}}}];}},
 extensions:{getExtension:id=>{if(id==='vscode.git')return{isActive:true,exports:{getAPI(version){assert.strictEqual(version,1);return{repositories:gitRepositories};}}};assert.strictEqual(id,'redhat.vscode-yaml');return{id,isActive:true,packageJSON:{version:'2.0.0'}};}},
 commands:{registerCommand(name,callback){commands.set(name,callback);return{dispose(){}};},async executeCommand(name,document){providerCalls++;assert.strictEqual(name,'vscode.executeCompletionItemProvider','only readonly public provider request permitted');assert.strictEqual(document.fsPath,config.uri.fsPath);return{items:[{label:'nativeSecondaryKey',kind:9},{label:{label:'x'.repeat(500)},kind:9}]};}}};
const load=Module._load,realpath=fs.realpathSync,savedRoot=process.env.OVERSEER_EDITOR03_FIXTURE,savedPid=process.env.OVERSEER_EDITOR03_DRIVER_PID;
Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const observer=require('../../fixtures/native-editor-proof/extension');Module._load=load;
(async()=>{try{
 process.env.OVERSEER_EDITOR03_FIXTURE='/synthetic-owner';process.env.OVERSEER_EDITOR03_DRIVER_PID=String(process.pid);let reads=0;fs.realpathSync=()=>{reads++;throw Error('must not touch owner paths');};observer.activate({subscriptions});assert.strictEqual(reads,0);assert.strictEqual(commands.size,0);fs.realpathSync=realpath;
 process.env.OVERSEER_EDITOR03_FIXTURE=root;observer.activate({subscriptions});assert.strictEqual(commands.size,1);
 const tracker=trackerFactory.createDebugAdapterTracker({name:'Native Editor Debug',workspaceFolder:{uri:{fsPath:repo}}});tracker.onDidSendMessage({type:'event',event:'stopped',body:{reason:'breakpoint'}});
 assert.strictEqual(trackerFactory.createDebugAdapterTracker({name:'unrelated',workspaceFolder:{uri:{fsPath:repo}}}),undefined);
 assert.strictEqual(trackerFactory.createDebugAdapterTracker({name:'Native Editor Debug',type:'node',workspaceFolder:{uri:{fsPath:'/synthetic-owner'}}}),undefined);
 const launch={name:'Native Editor Debug',workspaceFolder:{uri:{fsPath:repo}}};
 const child=trackerFactory.createDebugAdapterTracker({name:'child',type:'pwa-node',workspaceFolder:{uri:{fsPath:repo}},configuration:{program:path.join(repo,'debug.js')},parentSession:launch});
 child.onDidSendMessage({type:'event',event:'stopped',body:{reason:'breakpoint'}});
 assert(trackerFactory.createDebugAdapterTracker({name:'debug.js',parentSession:launch}),'js-debug child can inherit the owned launch workspace');
 assert.strictEqual(trackerFactory.createDebugAdapterTracker({name:'child',parentSession:{name:'Native Editor Debug',workspaceFolder:{uri:{fsPath:'/synthetic-owner'}}}}),undefined);
 assert.strictEqual(trackerFactory.createDebugAdapterTracker({name:'child',workspaceFolder:{uri:{fsPath:'/synthetic-owner'}},parentSession:launch}),undefined);
 taskListener({execution:{task:{name:'Native Editor Task',scope:{uri:{fsPath:repo}}}},exitCode:0});
 await commands.get('overseer.nativeEditor.snapshot')();const proof=JSON.parse(fs.readFileSync(path.join(root,'editor-proof.json')));
 assert.strictEqual(proof.debugSessions.length,3,'foreign sessions never enter fixture diagnostics');
 assert(proof.debugSessions[0].expectedName);
 assert(!proof.debugSessions[1].expectedName);
 assert.deepStrictEqual(proof.debugSessions[2],{expectedName:false,type:'pwa-node',parentExpectedName:true,parentOwnedWorkspace:true,fixtureProgram:true});
 assert(!JSON.stringify(proof.debugSessions).includes('/synthetic-owner'));
 assert.strictEqual(proof.observerPid,process.pid);assert.strictEqual(proof.seq,1);assert.strictEqual(proof.activeFile,'config.yaml');assert.strictEqual(proof.activeUri,require('url').pathToFileURL(path.join(repo,'config.yaml')).href);assert.strictEqual(proof.activeSelectionCount,2);assert.strictEqual(proof.docs.length,1);assert.strictEqual(proof.docs[0].sha256,crypto.createHash('sha256').update(config.getText()).digest('hex'));assert.strictEqual(proof.completion[1].label.length,200);assert.strictEqual(proof.breakpoints.length,1);assert.strictEqual(proof.debug[0].reason,'breakpoint');assert.strictEqual(proof.debug.length,2,'both launch and owned target events are observed');assert.strictEqual(proof.tasks[0].exitCode,0);assert.strictEqual(providerCalls,1);
 vscode.window.activeTextEditor={document:foreign,selections:[{}]};await commands.get('overseer.nativeEditor.snapshot')();const refused=JSON.parse(fs.readFileSync(path.join(root,'editor-proof.json')));assert.strictEqual(refused.activeUri,null);assert(!JSON.stringify(refused).includes('/synthetic-owner'));vscode.window.activeTextEditor={document:config,selections:[{},{}],selection:{active:{line:1,character:0}}};
 const companion=path.join(root,'companion');fs.mkdirSync(companion);const resource=(folder,name)=>({scheme:'file',fsPath:path.join(folder,name)}),empty=()=>({workingTreeChanges:[],indexChanges:[],untrackedChanges:[]});
 const mainState={...empty(),workingTreeChanges:[{uri:uri('edit.txt'),status:5}]},companionState={...empty(),untrackedChanges:[{uri:resource(companion,'agent.txt'),status:7}]};
 const repository=(folder,state)=>({rootUri:{scheme:'file',fsPath:folder},get state(){gitStateReads++;return state;}}),options={gitRoots:[repo,companion].map(folder=>require('url').pathToFileURL(folder).href)};
 gitRepositories=[repository(companion,companionState),repository(repo,mainState)];await commands.get('overseer.nativeEditor.snapshot')(options);let git=JSON.parse(fs.readFileSync(path.join(root,'editor-proof.json'))).git;assert.strictEqual(git.main.workingTree[0].file,'edit.txt');assert.strictEqual(git.companion.untracked[0].file,'agent.txt');assert.strictEqual(gitStateReads,2);
 gitStateReads=0;gitRepositories=[repository(repo,mainState),{rootUri:{scheme:'file',fsPath:'/synthetic-owner/never-read'},get state(){throw Error('foreign Git getter read');}}];await commands.get('overseer.nativeEditor.snapshot')();git=JSON.parse(fs.readFileSync(path.join(root,'editor-proof.json'))).git;assert.strictEqual(git.refusal,'Git repository roots do not match fixture');assert.strictEqual(gitStateReads,0,'validate ALL roots before ANY state getter');assert(!JSON.stringify(git).includes('synthetic-owner'));
 gitRepositories=[repository(repo,{...empty(),workingTreeChanges:[{uri:{scheme:'file',fsPath:'/synthetic-owner/file'},status:5}]}),repository(companion,companionState)];await commands.get('overseer.nativeEditor.snapshot')();git=JSON.parse(fs.readFileSync(path.join(root,'editor-proof.json'))).git;assert.strictEqual(git.refusal,'Unknown fixture Git resource');assert(!JSON.stringify(git).includes('synthetic-owner'));
 gitRepositories=[repository(repo,mainState),repository(companion,companionState)];fs.symlinkSync(bait,path.join(root,'redirected-repo'));await assert.rejects(()=>commands.get('overseer.nativeEditor.snapshot')({gitRoots:[options.gitRoots[0],require('url').pathToFileURL(path.join(root,'redirected-repo')).href]}),/cannot redirect/);
 const victim=path.join(bait,'unrelated');fs.writeFileSync(victim,'must remain unchanged');fs.symlinkSync(victim,path.join(root,'editor-proof.json.tmp'));
 await assert.rejects(()=>commands.get('overseer.nativeEditor.snapshot')(),/EEXIST/);assert.strictEqual(fs.readFileSync(victim,'utf8'),'must remain unchanged','exclusive temporary writer refuses redirected outputs');
 console.log('fixture observer reads only owned documents/APIs, bounds records and refuses redirected output: PASS');
}finally{Module._load=load;fs.realpathSync=realpath;if(savedRoot===undefined)delete process.env.OVERSEER_EDITOR03_FIXTURE;else process.env.OVERSEER_EDITOR03_FIXTURE=savedRoot;if(savedPid===undefined)delete process.env.OVERSEER_EDITOR03_DRIVER_PID;else process.env.OVERSEER_EDITOR03_DRIVER_PID=savedPid;fs.rmSync(root,{recursive:true,force:true});fs.rmSync(bait,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
