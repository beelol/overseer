// The registered shortcut and real AgentHead methods must edit the focused actor's worktree.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const extension=fs.readFileSync(require.resolve('../../extension/src/extension'),'utf8');
const headSource=fs.readFileSync(require.resolve('../../extension/src/agent-head'),'utf8');
const line=extension.split('\n').find(line=>line.includes("registerCommand('overseer.head.toggleManualEdit'"));assert(line);
async function exercise(native,focused){
 let manual=false,callback;const opened=[],followed=[];
 const vscode={commands:{registerCommand:(_id,fn)=>{callback=fn}},Uri:{file:file=>file},Range:class{constructor(line){this.line=line}},TextEditorRevealType:{InCenterIfOutsideViewport:1},window:{showInformationMessage:message=>{throw Error(message)},showTextDocument:async(uri,options)=>{manual=true;opened.push({uri,options});return{revealRange(){}}}}};
 const context={vscode,path};
 const method=(start,end,name)=>vm.runInNewContext('({'+headSource.slice(headSource.indexOf(start),headSource.indexOf(end,headSource.indexOf(start)))+'}).'+name,context);
 const head={runId:'B',root:'/fixture/worktrees/B',inManualEdit:()=>manual,files:{show:(file,{line})=>vscode.window.showTextDocument(vscode.Uri.file(file),{line})},review:{manager:{panelFor:id=>({session:{followShown:{runId:id,path:'owned.txt',line:7}},panel:{viewColumn:id==='A'?5:3}})}},select:async function(id){this.runId=id;this.root='/fixture/worktrees/'+id},log(){},updateStatus(){},follow:id=>{manual=false;followed.push(id)}};
 head.manualEdit=method('  async manualEdit(','\n  /** The Agent view\'s file view closed','manualEdit');head.toggleManualEdit=method('  toggleManualEdit(','\n  // ----','toggleManualEdit');
 vm.runInNewContext(line.trim().replace(/,$/,''),{vscode,guard:fn=>fn,head,selectedRun:'B',standaloneWindows:native?{commandAgent:async()=>focused}:undefined});
 await callback();const expected=focused||'B';assert.equal(opened.length,1);assert.equal(opened[0].uri,'/fixture/worktrees/'+expected+'/owned.txt','focused native actor owns the edited file');assert.equal(opened[0].options.line,7,'opened in the File window at the line Follow shows');
 await callback();assert.deepEqual(followed,[expected],'the same shortcut returns that actor to Follow');assert.equal(opened.length,1,'return to Follow must not open another actor file');
}
async function auxiliaryFileRoundTrip(codeSplit=false){
 const nativeSource=fs.readFileSync(require.resolve('../../extension/src/standalone-windows'),'utf8');
 const sessions=Object.fromEntries(['A','B'].map(id=>[id,{overseer:{runId:id},repo:{rootUri:{fsPath:'/fixture/worktrees/'+id}}}]));
 const panels=Object.fromEntries(['A','B'].map(id=>[id,{title:'Agent: '+id,viewColumn:undefined,active:id==='A'}]));
 const tabs=Object.fromEntries(['A','B'].map(id=>[id,{label:'Agent: '+id,input:{viewType:'mainThreadWebview-overseer.review'}}]));
 const groups=Object.fromEntries(['A','B'].map(id=>[id,{viewColumn:undefined,tabs:[tabs[id]],activeTab:tabs[id]}]));
 let callback;const opened=[],followed=[],vscode={ViewColumn:{Active:-1},Uri:{file:fsPath=>({scheme:'file',fsPath})},Range:class{},TextEditorRevealType:{InCenterIfOutsideViewport:1},commands:{registerCommand:(_id,fn)=>{callback=fn}},window:{tabGroups:{all:Object.values(groups),activeTabGroup:groups.A},showInformationMessage:m=>{throw Error(m)},showTextDocument:async uri=>{opened.push(uri.fsPath);vscode.window.activeTextEditor={document:{uri}};groups.A.activeTab={label:'owned.txt',input:{uri}};return{revealRange(){}}}}};
 const model={run:id=>id?{id,workspace_id:id}:undefined,workspace:id=>id?{path:'/fixture/worktrees/'+id}:undefined};
 const readMethod=(source,start,end,name,context)=>{const begin=source.indexOf(start);return vm.runInNewContext('({'+source.slice(begin,source.indexOf(end,begin))+'}).'+name,context)};
 let nativeRole='agent:A';
 const native={roles:new Set(['agent:A','agent:B']),request:async(method,args)=>{assert.equal(method,'current');return nativeRole},model,review:{manager:{panels:new Map(Object.keys(sessions).map(id=>[sessions[id],panels[id]]))}},panel:role=>panels[role.slice(6)]};
 if(nativeSource.includes('  async commandAgent('))native.commandAgent=readMethod(nativeSource,'  async commandAgent(','\n  async targetRole(','commandAgent',{vscode,VIEW:'agentview',CHAT:'agentchat'});
 native.roleGroup=readMethod(nativeSource,'  roleGroup(','\n  async restoreSelectedTab','roleGroup',{vscode});native.focusedAgent=readMethod(nativeSource,'  focusedAgent()','\n  async ensure(','focusedAgent',{vscode,require});
 const context={vscode,path,within:(root,file)=>{const relative=path.relative(root,file);return !!relative&&!relative.startsWith('..')&&!path.isAbsolute(relative)}};
 const head={model,runId:'B',root:'/fixture/worktrees/B',files:{show:file=>vscode.window.showTextDocument(vscode.Uri.file(file))},review:{manager:{panelFor:id=>({session:{followShown:{runId:id,path:'owned.txt'}},panel:panels[id]})}},select:async function(id){this.runId=id;this.root='/fixture/worktrees/'+id},log(){},updateStatus(){},follow:id=>followed.push(id)};
 head.manualEdit=readMethod(headSource,'  async manualEdit(','\n  /** The Agent view\'s file view closed','manualEdit',context);head.toggleManualEdit=readMethod(headSource,'  toggleManualEdit(','\n  // ----','toggleManualEdit',context);head.inManualEdit=readMethod(headSource,'  inManualEdit(','\n  /**\n   * Follow:','inManualEdit',context);
 vm.runInNewContext(line.trim().replace(/,$/,''),{vscode,guard:fn=>fn,head,selectedRun:'B',standaloneWindows:native});
 await callback();assert.deepEqual(opened,['/fixture/worktrees/A/owned.txt']);
 // Another window selected B, then focus returned to A's ordinary text editor.
 head.runId='B';head.root='/fixture/worktrees/B';panels.A.active=false;
 if(codeSplit){const file=groups.A.activeTab,split={viewColumn:undefined,tabs:[file],activeTab:file};vscode.window.tabGroups.all.push(split);vscode.window.tabGroups.activeTabGroup=split;}
 await callback();assert.deepEqual(followed,['A'],'the file in native group A returns to Follow A even after global selection changed');assert.equal(opened.length,1,'do not reopen B or the same A file');
 nativeRole='agent:foreign';await assert.rejects(()=>callback(),/confirmed its Agent identity/);assert.equal(opened.length,1,'an unrecognized window must not inherit global B');
}
async function allHeadCommands(){
 const nativeSource=fs.readFileSync(require.resolve('../../extension/src/standalone-windows'),'utf8'),begin=nativeSource.indexOf('  async commandAgent(');
 const commandAgent=vm.runInNewContext('({'+nativeSource.slice(begin,nativeSource.indexOf('\n  async targetRole(',begin))+'}).commandAgent',{VIEW:'agentview',CHAT:'agentchat'});
 for(const name of ['toggleMode','follow','diffsOnly','manualEdit','toggleManualEdit']){
  let callback;const calls=[],vscode={commands:{registerCommand:(_id,fn)=>{callback=fn}}},head={runId:'B',toggleMode:id=>calls.push(id),setMode:id=>calls.push(id),manualEdit:id=>calls.push(id),toggleManualEdit:id=>calls.push(id)};
  let role='agent:A';const native={commandAgent,roles:new Set(['agent:A']),focusedAgent:()=>undefined,request:async(method,args)=>{assert.equal(method,'current');return role}};
  const registered=extension.split('\n').find(line=>line.includes("registerCommand('overseer.head."+name+"'"));assert(registered);
  vm.runInNewContext(registered.trim().replace(/,$/,''),{vscode,guard:fn=>fn,head,selectedRun:'B',standaloneWindows:native});
  await callback();assert.deepEqual(calls,['A'],name+' must target the owning native Agent from a code-only split');
  role='agent:unknown';await assert.rejects(()=>callback(),/confirmed its Agent identity/);assert.equal(calls.length,1);
  role='main';await callback();assert.deepEqual(calls,['A','B'],name+' retains main-window selection fallback');
 }
}
(async()=>{await allHeadCommands();await auxiliaryFileRoundTrip(true);await auxiliaryFileRoundTrip();await exercise(true,'A');await exercise(true,undefined);await exercise(false,undefined);console.log('Actual manual-edit shortcut edits focused native actor and returns it to Follow; shared-host fallback preserved PASS')})().catch(e=>{console.error(e);process.exitCode=1});
