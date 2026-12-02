// Read-only public-API observer installed ONLY into a fresh qualification profile, never bundled.
// It cannot edit a document, execute a terminal/task/debug command, access an account or network.
const vscode=require('vscode'),fs=require('fs'),path=require('path'),crypto=require('crypto');
function fixture(){
 const input=process.env.OVERSEER_EDITOR03_FIXTURE,pid=Number(process.env.OVERSEER_EDITOR03_DRIVER_PID);
 if(typeof input!=='string'||!/^\/private\/tmp\/ovs-ui-[A-Za-z0-9-]+$/.test(input)||!Number.isSafeInteger(pid)||pid<2)return;
 const root=fs.realpathSync(input);if(root!==input)return;
 const marker=path.join(root,'.ovs-test-run'),stat=fs.lstatSync(marker);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>256)return;
 if(JSON.parse(fs.readFileSync(marker,'utf8')).pid!==pid)return;
 process.kill(pid,0);
 const repo=path.join(root,'repo');if(fs.realpathSync(repo)!==repo)return;
 const folders=vscode.workspace.workspaceFolders||[];if(folders.length!==1||folders[0].uri.scheme!=='file'||folders[0].uri.fsPath!==repo)return;
 return{root,repo};
}
function activate(context){
 let scope;try{scope=fixture();}catch{return;}if(!scope)return;
 const allowed=new Set(['edit.txt','config.yaml','debug.js']);
 const own=uri=>{if(uri?.scheme!=='file')return;const file=path.resolve(uri.fsPath);if(path.dirname(file)!==scope.repo||!allowed.has(path.basename(file)))return;try{return fs.realpathSync(file)===file?path.basename(file):undefined;}catch{return;}};
 const debug=[],tasks=[];let seq=0,gitRoots;
 function configureGit(options){
  if(options===undefined)return;if(!options||Object.keys(options).join(',')!=='gitRoots'||!Array.isArray(options.gitRoots)||options.gitRoots.length!==2)throw Error('Only exact fixture Git roots may be observed');
  const parsed=options.gitRoots.map(value=>{const uri=new URL(value);if(uri.protocol!=='file:'||uri.host||uri.search||uri.hash)throw Error('Fixture Git root URI refused');return require('url').fileURLToPath(uri);});
  if(parsed[0]!==scope.repo||!parsed[1].startsWith(scope.root+path.sep)||parsed[1]===scope.repo)throw Error('Fixture Git roots must remain private and distinct');
  for(const root of parsed){let current=scope.root;for(const segment of path.relative(scope.root,root).split(path.sep).filter(Boolean)){current=path.join(current,segment);const stat=fs.lstatSync(current);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Fixture Git root cannot redirect');}if(fs.realpathSync(root)!==root)throw Error('Fixture Git root cannot redirect');}
  if(gitRoots&&gitRoots.some((root,i)=>root!==parsed[i]))throw Error('Retained fixture Git roots changed');gitRoots=parsed;
 }
 function gitState(){
  if(!gitRoots)return{configured:false};const refuse=reason=>({configured:true,refusal:reason});
  try{const extension=vscode.extensions.getExtension('vscode.git');if(!extension?.isActive||typeof extension.exports?.getAPI!=='function')return refuse('Public Git API unavailable');
   const repositories=extension.exports.getAPI(1).repositories;if(!Array.isArray(repositories)||repositories.length!==2)return refuse('Git repository roots do not match fixture');
   // Validate ALL root identities before touching ANY repository state getter.
   const roots=repositories.map(repo=>repo.rootUri?.scheme==='file'?repo.rootUri.fsPath:null);if(roots.some(root=>!gitRoots.includes(root))||new Set(roots).size!==2)return refuse('Git repository roots do not match fixture');
   const result={configured:true};for(const[role,i]of [['main',0],['companion',1]]){const repository=repositories[roots.indexOf(gitRoots[i])],state=repository.state,summary={};
    for(const[key,property]of [['workingTree','workingTreeChanges'],['index','indexChanges'],['untracked','untrackedChanges']]){const changes=state[property];if(!Array.isArray(changes)||changes.length>8)return refuse('Git resource list refused');summary[key]=[];
     for(const change of changes){const file=change.uri?.scheme==='file'?change.uri.fsPath:null,status=change.status;if(typeof file!=='string'||path.dirname(file)!==gitRoots[i]||!['edit.txt','config.yaml','debug.js','agent.txt'].includes(path.basename(file))||!Number.isInteger(status)||status<0||status>20)return refuse('Unknown fixture Git resource');summary[key].push({file:path.basename(file),status});}
    }result[role]=summary;
   }return result;
  }catch{return refuse('Public Git observation failed');}
 }
 const debugSessions=[];
 context.subscriptions.push(vscode.debug.registerDebugAdapterTrackerFactory('*',{createDebugAdapterTracker(session){
  const ownedWorkspace=session.workspaceFolder?.uri.fsPath===scope.repo;
  if(ownedWorkspace&&debugSessions.length<16)debugSessions.push({
   expectedName:session.name==='Native Editor Debug',
   type:typeof session.type==='string'?session.type.slice(0,40):null,
   parentExpectedName:session.parentSession?.name==='Native Editor Debug',
   parentOwnedWorkspace:session.parentSession?.workspaceFolder?.uri.fsPath===scope.repo,
   fixtureProgram:own({scheme:'file',fsPath:session.configuration?.program||''})==='debug.js',
  });
  // js-debug emits target events from a child of the fixture launch session.
  // Resolve authority through that launch; never accept a foreign child workspace.
  const launch=session.parentSession??session;
  if(launch.name!=='Native Editor Debug'||launch.workspaceFolder?.uri.fsPath!==scope.repo)return;
  if(session.workspaceFolder&& !ownedWorkspace)return;
  try{if(fs.realpathSync(scope.repo)!==scope.repo)return;}catch{return;}
  return{onDidSendMessage(message){if(message.type==='event'&&['stopped','terminated','exited'].includes(message.event)&&debug.length<16)debug.push({event:message.event,reason:typeof message.body?.reason==='string'?message.body.reason.slice(0,60):undefined});}};
 }}));
 context.subscriptions.push(vscode.tasks.onDidEndTaskProcess(event=>{if(event.execution.task.name==='Native Editor Task'&&event.execution.task.scope?.uri?.fsPath===scope.repo&&tasks.length<16)tasks.push({name:event.execution.task.name,exitCode:event.exitCode});}));
 context.subscriptions.push(vscode.commands.registerCommand('overseer.nativeEditor.snapshot',async(options)=>{
  const current=fixture();if(!current||current.root!==scope.root||current.repo!==scope.repo)throw Error('Fixture snapshot authority changed');
  configureGit(options);
  const editors=vscode.window.visibleTextEditors.filter(editor=>own(editor.document.uri));
  const active=vscode.window.activeTextEditor,activeFile=own(active?.document.uri);
  const docs=vscode.workspace.textDocuments.filter(doc=>own(doc.uri));
  const diagnostics=docs.flatMap(doc=>vscode.languages.getDiagnostics(doc.uri).slice(0,20).map(item=>({file:own(doc.uri),source:item.source,severity:item.severity,message:item.message.slice(0,300),line:item.range.start.line})));
  let completion=[];
  if(activeFile==='config.yaml'){
   const provided=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',active.document.uri,active.selection.active);
   completion=(provided?.items||[]).slice(0,100).flatMap(item=>{const label=typeof item.label==='string'?item.label:item.label?.label;return typeof label==='string'?[{label:label.slice(0,200),kind:typeof item.kind==='number'?item.kind:undefined}]:[];});
  }
  const language=vscode.extensions.getExtension('redhat.vscode-yaml');
  const proof={seq:++seq,observerPid:process.pid,trusted:vscode.workspace.isTrusted,hostFocused:typeof vscode.window.state?.focused==='boolean'?vscode.window.state.focused:null,activeFile,activeUri:activeFile?active.document.uri.toString():null,activeSelectionCount:activeFile?active.selections.length:0,
   editors:editors.map(editor=>({file:own(editor.document.uri),column:editor.viewColumn})),
   docs:docs.map(doc=>({file:own(doc.uri),language:doc.languageId,dirty:doc.isDirty,sha256:crypto.createHash('sha256').update(doc.getText()).digest('hex')})),
   diagnostics,completion,git:gitState(),languageExtension:language?{id:language.id,version:language.packageJSON.version,active:language.isActive}:null,
   breakpoints:vscode.debug.breakpoints.filter(item=>item instanceof vscode.SourceBreakpoint&&own(item.location.uri)).map(item=>({file:own(item.location.uri),line:item.location.range.start.line,enabled:item.enabled})),
   debug:[...debug],debugSessions:[...debugSessions],tasks:[...tasks]};
  const file=path.join(scope.root,'editor-proof.json'),temp=file+'.tmp';
  try{const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('Fixture proof cannot redirect');}catch(error){if(error.code!=='ENOENT')throw error;}
  const text=JSON.stringify(proof,null,2)+'\n';if(Buffer.byteLength(text)>65536)throw Error('Fixture proof exceeded its bounded record');
  const fd=fs.openSync(temp,'wx',0o600);
  try{fs.writeFileSync(fd,text);}finally{fs.closeSync(fd);}
  fs.renameSync(temp,file);
 }));
}
module.exports={activate};
