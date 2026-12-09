// The Agent inspection region before an Agent is picked: a plain read-only text tab. A web view
// there cost a whole renderer process (about 120 MiB) to show three lines (STANDALONE-AC-10).
// An Agent whose files are unavailable keeps the branded web view with its Recorded conversation
// action, with no invented actor or model work.
const vscode=require('vscode');
const {page,localRoots}=require('./webview-html');
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SCHEME='overseer-inspection',NAME='Agent inspection';
// No words (AC-66). With no Agent there is no Agent view:
// Overseer chat takes its width. The tab is only the layout's brief anchor while a split is made.
const EMPTY_TEXT='';
/** An Agent view before its files are read: the Agent's title, and that it is opening or why it could not. */
function openingPage(webview,extensionUri,{title,problem}){
 const line=problem?escape(problem):'Opening…';
 const body=`<main class="empty-state"><span class="overseer-mark xl" role="img" aria-label="Overseer"></span><h1>${escape(title)}</h1><p>${line}</p></main>`;
 return page(webview,extensionUri,{title:'Agent',css:['inspection-empty.css'],bodyAttrs:`data-overseer-agent-opening="${problem?'problem':'opening'}"`,body});
}
class InspectionEmpty {
 constructor(context){
  this.context=context;
  // A virtual (content-provider) document, not a file system: VS Code shows breadcrumbs only for a
  // resource with a file system provider, so this tab has no path line, and the document is
  // read-only by construction. The owner's own files keep their breadcrumbs.
  if(vscode.workspace?.registerTextDocumentContentProvider)
   context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(SCHEME,{provideTextDocumentContent:()=>EMPTY_TEXT}));
 }
 static uri(){return vscode.Uri.from({scheme:SCHEME,path:'/'+NAME});}
 /** Either form of the inspection region's own tab. */
 static isTab(tab){return tab?.input?.uri?.scheme===SCHEME||/overseer\.inspection$/.test(tab?.input?.viewType||'');}
 textTab(){
  for(const group of vscode.window.tabGroups?.all||[])for(const tab of group.tabs)if(tab.input?.uri?.scheme===SCHEME)return{group,tab};
  return undefined;
 }
 /** The open region: the unavailable-Agent web view, or the text tab's group column. */
 get panel(){
  if(this.web)return this.web;
  const found=this.textTab();
  return found?{viewColumn:found.group.viewColumn,text:true}:undefined;
 }
 async open(column,actor,reason){
  this.fresh=false;
  if(actor){
   await this.closeText();
   this.actor={id:actor.id,title:actor.title||'Agent',status:actor.status,...(actor.gone?{gone:true}:{})};this.reason=reason;
   if(this.web){this.render();this.web.reveal(column,true);return this.web;}
   const panel=vscode.window.createWebviewPanel('overseer.inspection','Agent',{viewColumn:column,preserveFocus:true},{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:localRoots(this.context.extensionUri)});
   this.attach(panel);return panel;
  }
  this.actor=undefined;this.reason=undefined;
  if(this.web){const web=this.web;this.web=undefined;web.dispose();}
  const found=this.textTab();
  if(found&&found.group.viewColumn!==column)await vscode.window.tabGroups.close(found.tab,true);
  await vscode.window.showTextDocument(InspectionEmpty.uri(),{viewColumn:column,preserveFocus:true,preview:false});
  return this.panel;
 }
 /**
  * Standalone New Agent (AC-66): an empty Agent view in the Agent
  * view's slot. It has the Agent view's head and tabs, nothing recorded yet, and says where the task
  * goes; Close gives its width back to Overseer chat.
  */
 async openNew(column){
  await this.closeText();
  this.actor=undefined;this.reason=undefined;this.fresh=true;
  if(this.web){this.render();this.web.reveal(column,true);return this.web;}
  const panel=vscode.window.createWebviewPanel('overseer.inspection','New agent',{viewColumn:column,preserveFocus:true},{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:localRoots(this.context.extensionUri)});
  this.attach(panel);return panel;
 }
 attach(panel){
  this.web=panel;panel.iconPath=vscode.Uri.joinPath(this.context.extensionUri,'media','overseer-logo.png');this.render();
  panel.webview.onDidReceiveMessage(message=>{
   if(['overseer.switchAgent','overseer.newAgent','overseer.closeAgentView','overseer.talk'].includes(message?.command))vscode.commands.executeCommand(message.command);
   else if(message?.command==='overseer.showOutput'&&this.actor?.id)vscode.commands.executeCommand('overseer.showOutput',this.actor.id);
  });
  panel.onDidDispose(()=>{if(this.web===panel)this.web=undefined;});
 }
 render(){
  if(!this.actor&&this.fresh)return this.renderNew();
  const actor=this.actor,title=actor?.title&&actor.title!==actor.id?actor.title:'Agent';this.web.title='Agent: '+title;
  const detail=`<h1>${escape(title)}</h1><p>${escape(String(actor?.status||'').replace(/_/g,' '))}</p><p>${escape(this.reason||'Files are not available for this Agent.')}</p>${actor?.gone?'':'<p>Its recorded conversation is still available.</p>'}`;
  this.web.webview.html=page(this.web.webview,this.context.extensionUri,{title:'Agent inspection unavailable',css:['inspection-empty.css'],bodyAttrs:`data-overseer-inspection-unavailable="1" data-run-id="${escape(actor?.id)}"`,body:`<main class="empty-state"><span class="overseer-mark xl" role="img" aria-label="Overseer"></span>${detail}<div class="inspection-actions">${actor?.gone?'':'<button data-command="overseer.showOutput">Recorded conversation</button>'}<button data-command="overseer.switchAgent">Choose Agent</button><button data-command="overseer.newAgent">New Agent</button></div></main>`,script:`const api=acquireVsCodeApi();api.setState(${JSON.stringify({actor,reason:this.reason}).replace(/</g,'\\u003c')});document.querySelectorAll('[data-command]').forEach(button=>button.addEventListener('click',()=>api.postMessage({command:button.dataset.command})));`});
 }
 renderNew(){
  this.web.title='New agent';
  const seg=(icon,label)=>`<button class="seg" disabled aria-label="${label}"><span class="codicon codicon-${icon}" aria-hidden="true"></span><span>${label}</span></button>`;
  const body=`<div class="new-agent" data-overseer-new-agent="1"><header class="new-agent-head"><strong class="new-agent-title">New agent</strong><span class="new-agent-spacer"></span><button class="btn ghost sm" id="new-agent-close" data-command="overseer.closeAgentView" title="Close the Agent view: Overseer chat takes its width"><span class="codicon codicon-close" aria-hidden="true"></span><span>Close</span></button></header>`+
   `<div class="new-agent-row"><span id="view-mode" role="group" aria-label="Agent view">${seg('comment-discussion','Chat')}${seg('code','Code')}${seg('diff-multiple','Diffs')}${seg('checklist','Audit')}</span></div>`+
   `<main class="empty-state new-agent-empty"><span class="overseer-mark xl" role="img" aria-label="Overseer"></span><h1>A new agent starts here</h1><p>Say what it should do in the box on the right. Its Chat, Code, Diffs and Audit fill this view as it works.</p></main></div>`;
  this.web.webview.html=page(this.web.webview,this.context.extensionUri,{title:'New agent',css:['inspection-empty.css'],bodyAttrs:'data-overseer-inspection-new="1"',body,script:`const api=acquireVsCodeApi();api.setState({fresh:true});document.querySelectorAll('[data-command]').forEach(button=>button.addEventListener('click',()=>api.postMessage({command:button.dataset.command})));`});
 }
 async deserializeWebviewPanel(panel,state){
  // An empty web view restored from an older session becomes the text tab in the same column.
  // A New agent view is not brought back: its slot goes and Overseer chat keeps the width (AC-66).
  if(state?.fresh){panel.dispose();return;}
  if(typeof state?.actor?.id!=='string'){const column=panel.viewColumn;panel.dispose();if(!this.web)await this.open(column);return;}
  if(this.web&&this.web!==panel){panel.dispose();return;}
  this.actor=state.actor;this.reason=typeof state?.reason==='string'?state.reason:undefined;this.attach(panel);
 }
 async closeText(){const found=this.textTab();if(found)await vscode.window.tabGroups.close(found.tab,true);}
 dispose(){if(this.web){const web=this.web;this.web=undefined;web.dispose();}return this.closeText();}
}
module.exports={InspectionEmpty,INSPECTION_SCHEME:SCHEME,openingPage};
