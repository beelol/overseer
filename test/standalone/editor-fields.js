// Real DOM readiness and real keyboard input, never direct input.value or document/model writes.
const assert=require('assert');
function createFieldBudget(now=Date.now){const deadline=now()+20000;return{remaining(){const ms=deadline-now();assert(ms>0,'owned editor field exceeded shared20s deadline');return ms;}};}
function inspectEditorField(kind,expected={}){
 const roots={find:'.editor-group-container.active .find-widget',replace:'.editor-group-container.active .find-widget',search:'.part.sidebar .search-view'};
 if(!Object.hasOwn(roots,kind))return null;
 const root=document.querySelector(roots[kind]);if(!root)return null;
 if(kind!=='search'&&(!root.classList.contains('visible')||root.getAttribute('aria-hidden')!=='false'))return null;
 const label=kind==='find'?'Find':kind==='replace'?'Replace':'Search';
 const fields=[...root.querySelectorAll('input,textarea')].filter(node=>node.getAttribute('aria-label')?.startsWith(label)&&!['checkbox','radio','button','submit','hidden'].includes(node.type));
 if(fields.length!==1)return null;const field=fields[0];if(!field.isConnected||field.disabled||field.readOnly)return null;
 for(let current=field;current;current=current.parentElement){
  const style=getComputedStyle(current),opacity=parseFloat(style.opacity);if(style.display==='none'||['hidden','collapse'].includes(style.visibility)||Number.isFinite(opacity)&&opacity<=0)return null;
 }
 const r=field.getBoundingClientRect();if(r.width<4||r.height<4)return null;const x=r.x+r.width/2,y=r.y+r.height/2;
 if(x<0||y<0||x>=innerWidth||y>=innerHeight)return null;
 const hit=document.elementFromPoint(x,y);if(hit!==field&&!field.contains(hit))return null;
 if(expected.focused&&document.activeElement!==field)return null;
 if(expected.value!==undefined&&field.value!==expected.value)return null;
 return{x,y,tag:field.tagName,focused:document.activeElement===field};
}
const expression=(kind,expected)=>'('+inspectEditorField.toString()+')('+JSON.stringify(kind)+','+JSON.stringify(expected||{})+')';
async function typeEditorField(cdp,kind,text,{budget=createFieldBudget()}={}){
 assert(['find','replace','search'].includes(kind)&&typeof text==='string'&&text.length<=120,'only bounded controlled editor Find/Replace/Search input allowed');
 const point=await cdp.waitFor(expression(kind),budget.remaining(),'actual rendered clickable owned '+kind+' input');budget.remaining();
 await cdp.click(point.x,point.y);
 await cdp.waitFor(expression(kind,{focused:true}),budget.remaining(),'actual '+kind+' input focus before select-all');budget.remaining();
 await cdp.key('a',{meta:true});
 await cdp.waitFor(expression(kind,{focused:true}),budget.remaining(),'actual '+kind+' input focus before typing');budget.remaining();
 await cdp.type(text);
 await cdp.waitFor(expression(kind,{focused:true,value:text}),budget.remaining(),'actual '+kind+' value and focus after real typing');budget.remaining();
}
function inspectFindCounter(){
 const widget=document.querySelector('.editor-group-container.active .find-widget');if(!widget||!widget.classList.contains('visible')||widget.getAttribute('aria-hidden')!=='false')return null;
 const counter=widget.querySelector('.matchesCount'),r=counter?.getBoundingClientRect(),style=counter&&getComputedStyle(counter);
 if(!r||r.width<=1||r.height<=1||r.bottom<=0||r.right<=0||r.top>=innerHeight||r.left>=innerWidth||style.display==='none'||style.visibility==='hidden')return null;
 return{text:counter.textContent.trim().slice(0,80)};
}
// Monaco's native EditContext uses a focusable DIV; its readonly IME textarea is not an input target.
function inspectCodeInput(){
 const groups=[...document.querySelectorAll('.editor-group-container.active')];if(groups.length!==1||!document.hasFocus())return null;
 const group=groups[0],active=document.activeElement;if(!active||!active.isConnected||!group.contains(active)||active.closest('.find-widget,.suggest-widget'))return null;
 const editor=active.closest('.monaco-editor'),lines=editor?.querySelector('.view-lines'),r=lines?.getBoundingClientRect();if(!r||r.width<2||r.height<2)return null;
 const style=getComputedStyle(lines);if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse')return null;
 const legacy=active.tagName==='TEXTAREA'&&active.classList.contains('inputarea')&&!active.readOnly&&!active.disabled;
 const native=active.tagName==='DIV'&&active.classList.contains('native-edit-context')&&active.getAttribute('role')==='textbox'&&active.tabIndex>=0;
 if(!legacy&&!native)return null;return{kind:native?'native-edit-context':'textarea',focused:true};
}
// Stock Git presents this normal chooser when the real companion worktree is also open.
function inspectRepositoryPicker(main,companion){
 const widget=document.querySelector('.quick-input-widget'),input=widget?.querySelector('input');if(!widget||input?.getAttribute('aria-label')!=='Choose a repository')return null;
 const visible=node=>{const r=node.getBoundingClientRect(),c=getComputedStyle(node);return r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden';};if(!visible(widget)||!visible(input))return null;
 const rows=[...widget.querySelectorAll('.quick-input-list .monaco-list-row')].filter(visible);if(rows.length!==2)return null;
 const labels=rows.map(row=>row.querySelector('.label-name')?.textContent.trim());if(labels.filter(label=>label===main).length!==1||labels.filter(label=>label===companion).length!==1)return null;
 const row=rows.find(row=>row.querySelector('.label-name')?.textContent.trim()===main),other=rows.find(item=>item!==row);if(!row.querySelector('.codicon-repo')||!other.querySelector('.codicon-list-tree'))return null;
 const r=row.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;if(x<0||y<0||x>=innerWidth||y>=innerHeight)return null;const hit=document.elementFromPoint(x,y);if(hit!==row&&!row.contains(hit))return null;return{x,y};
}
async function selectFixtureRepository(cdp,main,companion,budget){
 assert([main,companion].every(label=>typeof label==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(label))&&main!==companion,'two distinct exact fixture repository labels required');
 const point=await cdp.waitFor('('+inspectRepositoryPicker.toString()+')('+JSON.stringify(main)+','+JSON.stringify(companion)+')',budget.remaining(),'exact main repository among the two known fixture repositories');budget.remaining();await cdp.click(point.x,point.y);
 await cdp.waitFor(`(()=>{const w=document.querySelector('.quick-input-widget'),i=w?.querySelector('input');if(!w||i?.getAttribute('aria-label')!=='Choose a repository')return true;const r=w.getBoundingClientRect(),c=getComputedStyle(w);return r.width<1||r.height<1||c.display==='none'||c.visibility==='hidden';})()`,budget.remaining(),'actual repository chooser closes after real main row click');budget.remaining();
}
// Monaco publishes the attached SCM model URI on its DOM; scope to the exact fixture repo.
function inspectScmInput(expectedRoot,phase,text){
 const editors=[...document.querySelectorAll('.part.sidebar .scm-input .monaco-editor[data-uri]')].filter(editor=>{try{const uri=new URL(editor.getAttribute('data-uri'));return uri.protocol==='vscode-scm:'&&!uri.host&&!uri.hash&&/^\/?git\/scm[0-9]+\/input$/.test(uri.pathname)&&[...new URLSearchParams(decodeURIComponent(uri.search.slice(1))).keys()].length===1&&new URLSearchParams(decodeURIComponent(uri.search.slice(1))).get('rootUri')===expectedRoot;}catch{return false;}});if(editors.length!==1)return null;
 const editor=editors[0],lines=editor.querySelector('.view-lines'),r=lines?.getBoundingClientRect(),c=lines&&getComputedStyle(lines);if(!r||r.width<2||r.height<2||c.display==='none'||c.visibility==='hidden')return null;
 const inputs=[...editor.querySelectorAll('.native-edit-context[role="textbox"],textarea.inputarea')].filter(input=>input.isConnected&&!input.disabled&&!input.readOnly&&input.getAttribute('aria-readonly')!=='true'&&(input.tagName==='TEXTAREA'||input.tabIndex>=0));if(inputs.length!==1)return null;const input=inputs[0];
 if(phase==='ready')return{repository:true};const rendered=lines.textContent.replace(/\u00a0/g,' ').trim();if(phase==='point'){if(rendered!=='')return null;const x=r.x+r.width/2,y=r.y+r.height/2;if(x<0||y<0||x>=innerWidth||y>=innerHeight)return null;const hit=document.elementFromPoint(x,y);return hit&&editor.contains(hit)?{x,y}:null;}
 if(!document.hasFocus()||document.activeElement!==input)return null;if(phase==='text'&&rendered!==text)return null;return{focused:true,kind:input.tagName==='DIV'?'native-edit-context':'textarea'};
}
async function typeScmMessage(cdp,root,message,budget=createFieldBudget()){
 const uri=new URL(root);assert(uri.protocol==='file:'&&!uri.host&&!uri.hash&&!uri.search&&typeof message==='string'&&message.length>0&&message.length<120,'exact private repository URI and bounded fixture message required');
 const expression=(phase,text)=>'('+inspectScmInput.toString()+')('+JSON.stringify(root)+','+JSON.stringify(phase)+','+JSON.stringify(text)+')';
 const point=await cdp.waitFor(expression('point'),budget.remaining(),'exact main repository SCM message editor');budget.remaining();await cdp.click(point.x,point.y);
 await cdp.waitFor(expression('focus'),budget.remaining(),'actual main SCM native or legacy input focus before typing');budget.remaining();await cdp.type(message);
 await cdp.waitFor(expression('text',message),budget.remaining(),'actual rendered main SCM message and focus before CmdEnter');budget.remaining();
}
function fixtureGitReady(git,command){
 if(!git?.configured||git.refusal||!['git.stageAll','git.unstageAll'].includes(command))return false;
 const names=(role,key)=>{const values=git[role]?.[key];return Array.isArray(values)?values.map(item=>item.file).sort().join(','):null;};
 if(['workingTree','index','untracked'].some(key=>names('companion',key)===null||git.companion[key].some(item=>item.file==='edit.txt')))return false;
 return names('main','untracked')===''&&(command==='git.stageAll'?names('main','workingTree')==='edit.txt'&&names('main','index')==='':names('main','workingTree')===''&&names('main','index')==='edit.txt');
}
function inspectScmResource(staged=false){
 const nodes=[...document.querySelectorAll('.part.sidebar .monaco-list-row .label-name')].filter(node=>{
  const r=node.getBoundingClientRect(),style=getComputedStyle(node);
  return node.textContent.trim()==='edit.txt'&&r.width>1&&r.height>1&&style.display!=='none'&&style.visibility!=='hidden';
 });
 if(nodes.length!==1)return false;
 const node=nodes[0],r=node.getBoundingClientRect();
 if(r.right<=0||r.bottom<=0||r.left>=innerWidth||r.top>=innerHeight)return false;
 if(!staged)return true;
 const row=node.closest('.monaco-list-row'),siblings=[...row.parentElement.querySelectorAll('.monaco-list-row')];
 const groups=siblings.slice(0,siblings.indexOf(row)).filter(item=>item.querySelector('.resource-group .name'));
 const group=groups.at(-1)?.querySelector('.resource-group .name');
 if(!group?.textContent.trim().includes('Staged Changes'))return false;
 const x=r.x+r.width/2,y=r.y+r.height/2;
 return row.contains(document.elementFromPoint(x,y))?{x,y}:false;
}
module.exports={createFieldBudget,inspectEditorField,typeEditorField,inspectFindCounter,inspectCodeInput,inspectRepositoryPicker,selectFixtureRepository,inspectScmInput,typeScmMessage,fixtureGitReady,inspectScmResource};
