// One owned, read-only resource gives the primary a public exact-target pinned editor.
const vscode=require('vscode');
const {standaloneWindowOwner}=require('./standalone');
const SCHEME='overseer-primary',VIEW='overseer.center';
class PrimaryEditor {
 constructor(center){this.center=center;this.panels=new WeakSet();this.operation=Promise.resolve();this.attachments=new WeakMap();}
 get uri(){return this.resource ||= vscode.Uri.from({scheme:SCHEME,path:`/${standaloneWindowOwner(this.center.context)}/Overseer.overseer-primary`});}
 accepts(uri){return uri?.toString()===this.uri.toString();}
 requireOwned(uri){if(!this.accepts(uri))throw vscode.FileSystemError.NoPermissions('This primary belongs to a different Overseer window.');}
 isPrimaryTab(tab){return tab?.input?.viewType===VIEW&&this.accepts(tab.input.uri);}
 register(){
  // The read-only custom editor reads nothing from its resource, so the scheme has no file system
  // provider: without one VS Code shows no breadcrumbs (no hash path line) above the primary, while
  // the resource still carries the window owner for restore. The owner's own files keep theirs.
  this.center.context.subscriptions.push(vscode.window.registerCustomEditorProvider(VIEW,this,{webviewOptions:{retainContextWhenHidden:true},supportsMultipleEditorsPerDocument:false}));this.registered=true;
 }
 openCustomDocument(uri){this.requireOwned(uri);return{uri,dispose(){}};}
 async resolveCustomEditor(document,panel){
  this.requireOwned(document.uri);
  if(this.center.panel&&this.center.panel!==panel&&this.panels.has(this.center.panel)){panel.dispose();throw Error('A different primary panel already owns this resource.');}
  if(this.owns(panel)&&this.center.panel===panel){this.document=document;return;}
  const intent=this.center.context.workspaceState.get('overseer.primaryChatIntent',false);
  if(!(this.center.primaryIntentRevision>0))this.center.primaryChatIntent=typeof intent==='string'?intent:false;
  this.center.mode=this.center.primaryChatIntent?'chat':'composer';
  this.panels.add(panel);this.center.attach(panel);this.document=document;
 }
 owns(panel){return !!panel&&this.panels.has(panel);}
 attached(panel){if(this.owns(panel))this.attachments.set(panel,{revision:this.center.primaryIntentRevision||0,ownerIntent:this.center.primaryIntentRevision>0,ready:false});}
 beginDocument(){if(this.owns(this.center.panel)){this.attached(this.center.panel);this.center.identityReady=false;}}
 hostWinsRestore(){const state=this.attachments.get(this.center.panel);return !!state&&(state.ownerIntent||state.revision!==(this.center.primaryIntentRevision||0));}
 staleRestore(){return this.initialRestore()&&this.hostWinsRestore();}
 initialRestore(){return this.attachments.get(this.center.panel)?.ready===false;}
 enqueue(operation){const next=this.operation.catch(()=>undefined).then(operation);this.operation=next;return next;}
 open(options={}){return this.enqueue(()=>this.openNow(options));}
 hydrate(){return this.enqueue(()=>this.prepareExisting());}
 async prepareExisting(){
  if(this.owns(this.center.panel))return;
  const current=vscode.window.tabGroups.all.flatMap(group=>group.tabs).filter(tab=>this.isPrimaryTab(tab));
  if(current.length>1)throw Error('Multiple primary resource tabs were retained rather than replaced.');
  if(current.length){if(current[0].group.viewColumn===undefined)throw Error('The existing detached primary must be restored in its own window.');await this.openResource({column:current[0].group.viewColumn,preserveFocus:true});}
 }
 async openNow(options){await this.prepareExisting();return this.openResource(options);}
 async openResource({column,preserveFocus=false,reveal=true}={}){
  const previous=this.center.panel;if(previous&&!reveal)return previous;
  // Reopening an already placed custom editor can restore its old native focus
  // after a neighbouring Review closes. Placement-only requests need no reopen.
  if(preserveFocus&&column>0&&this.owns(previous)&&previous.visible===true&&previous.viewColumn===column){
   const native=vscode.window.tabGroups.all.flatMap(group=>group.tabs.filter(tab=>this.isPrimaryTab(tab)).map(tab=>({group,tab})));
   if(native.length===1&&native[0].group.viewColumn===column&&native[0].tab.isPreview===false)return previous;
  }
  await vscode.commands.executeCommand('vscode.openWith',this.uri,VIEW,{viewColumn:column,preview:false,preserveFocus});
  if(!this.center.panel||!this.owns(this.center.panel)||(previous&&previous!==this.center.panel&&this.owns(previous)))throw Error('The exact primary resource did not retain its panel.');
  // Renderer readiness remains event-driven under the existing UI-ready contract.
  return this.center.panel;
 }
 acceptReady(message){
  if(!this.owns(this.center.panel))return;
  const state=message.primaryState;if(!state||!['composer','chat'].includes(state.mode))throw Error('Missing actual primary restore state.');
  const attachment=this.attachments.get(this.center.panel),stale=this.hostWinsRestore();if(attachment)attachment.ready=true;
  if(stale){
   const id=this.center.primaryChatIntent;this.center.mode=typeof id==='string'?'chat':'composer';
   this.center.panel.webview.postMessage(typeof id==='string'?{type:'selected',runId:id,primaryChat:true}:{type:'mode',mode:'composer'});return;
  }
  const id=state.mode==='chat'&&typeof state.primaryChatRunId==='string'&&state.primaryChatRunId.length>0&&state.primaryChatRunId.length<=256?state.primaryChatRunId:false;
  this.center.rememberPrimaryIntent(id,{restored:true});this.center.mode=id?'chat':'composer';
 }
}
module.exports={PrimaryEditor,SCHEME,VIEW};
