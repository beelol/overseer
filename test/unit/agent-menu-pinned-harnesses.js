// Pinned agent tools in the composer's Agent menu: each names the version it runs. One still
// installing can be chosen (its agent waits for the install). One that could not be installed
// cannot be chosen and says why in plain words, in the menu and under the composer; the daemon's
// own error text, a progress bar or a Retry never shows there (Try again is on its Accounts row).
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const ToolInstall=require('../../extension/src/harness-alerts.js');
const media=name=>fs.readFileSync(path.join(__dirname,'../../extension/media',name),'utf8');
const RAW='https://registry.example.invalid/opencode.tgz does not match its integrity in the lockfile; refused';
const WHY='OpenCode could not be installed: its download was not the file Overseer expects. Try again from its row in Accounts.';
const pin=(tool,name,version,state,extra={})=>({tool,name,version,state,...extra});
// The tools list as the window sends it (task-launcher.js): the typed state, worded by harness-alerts.js.
const entry=h=>({harness:h.harness,installed:h.installed,version:h.version,...ToolInstall.shown(h)});
const data=(opencodePin,chosen)=>({repos:[{path:'/private/fixture/my-app',name:'my-app'}],defaults:{},sharedManual:{account:`${chosen}-mac`,harness:chosen,model:''},trusted:true,sendTo:'agent',
 harnesses:[{harness:'codex',installed:true,version:'codex-cli 0.174.0',pin:pin('codex','Codex','0.174.0','installed')},
  {harness:'claude',installed:false,pin:pin('claude','Claude Code','2.1.332','installing')},
  {harness:'opencode',installed:opencodePin.state==='installed',pin:opencodePin}].map(entry),
 accounts:[{id:'claude-mac',name:"Mac's default login",harnesses:['claude'],signedIn:true},
  {id:'codex-mac',name:"Mac's default login",harnesses:['codex'],signedIn:true},
  {id:'opencode-mac',name:"Mac's default login",harnesses:['opencode'],signedIn:true}]});

function open(composerData){
 const dom=new JSDOM('<body><section id="host"></section></body>',{runScripts:'outside-only'}),w=dom.window;
 w.requestAnimationFrame=fn=>fn();
 for(const name of ['ui.js','logos.js','automatic-accounts.js','workspace-choice.js','prompt-tools.js'])w.eval(media(name));
 w.OverseerPromptTools.create=()=>({refresh(){},take(){return{prompt:''}}});
 w.eval(media('composer.js'));
 const posted=[];
 const api=w.OverseerComposer.create(w.document.querySelector('#host'),{post:m=>posted.push(m)});
 api.data(composerData);
 w.document.querySelector('#target').click();
 const toggle=label=>[...w.document.querySelectorAll('.menu-group-toggle')].find(e=>e.querySelector('.menu-label')?.textContent===label);
 const group=label=>[...w.document.querySelectorAll('.menu .menu-group')].find(g=>g.getAttribute('aria-label')===label);
 return{w,posted,hint:label=>toggle(label)?.querySelector('.menu-hint')?.textContent,items:label=>[...group(label).querySelectorAll('.menu-item')],
  menuText:()=>w.document.querySelector('.menu').textContent,note:()=>w.document.querySelector('.composer-note')};
}

// A tool that could not be installed, while another tool is the chosen one.
{
 const c=open(data(pin('opencode','OpenCode','1.19.6','failed',{reason:'checksum_mismatch',error:RAW}),'codex'));
 try{
  assert.equal(c.hint('Codex'),'0.174.0','an installed pinned tool names its version');
  assert.equal(c.hint('Claude Code'),'2.1.332','one still installing names the version it will run');
  assert.equal(c.hint('OpenCode'),'could not be installed','one whose install failed says so');
  assert(c.items('Claude Code').some(item=>!item.disabled),'Claude Code can be chosen: its agent waits for the install');
  assert(c.items('Codex').some(item=>!item.disabled),'an installed tool can be chosen');
  const failed=c.items('OpenCode');
  assert(failed.length>0&&failed.every(item=>item.disabled),'nothing of a tool that could not be installed can be chosen');
  assert(failed.every(item=>item.title===WHY),`each of its choices says why: ${failed.map(item=>item.title)}`);
  const text=c.menuText();
  assert(!/Retry|integrity|lockfile|registry\.example|checksum|%|harness/i.test(text),`no error text, progress or Retry in the picker: ${text}`);
  const note=c.note();
  assert(!/install/i.test(note.textContent)&&!note.querySelector('button.fix'),`nothing about installs under the composer while another tool is chosen: ${note.textContent}`);
  assert(!c.posted.some(m=>/Harness|install/i.test(m.type)),'the composer never asks to install');
 }finally{c.w.close();}
}

// The remembered tool is the one that could not be installed: the composer says why and starts nothing.
{
 const c=open(data(pin('opencode','OpenCode','1.19.6','failed',{reason:'checksum_mismatch',error:RAW}),'opencode'));
 try{
  const note=c.note();
  assert.equal(note.textContent.trim(),WHY,'the composer says why in plain words');
  assert(!note.querySelector('button.fix'),'Try again is on the Accounts row, not here');
  assert(!/integrity|lockfile|registry\.example/.test(c.w.document.body.textContent),'the daemon\'s own error text is nowhere');
 }finally{c.w.close();}
}

// With no remembered tool, the composer never lands on one that could not be installed.
{
 const d=data(pin('opencode','OpenCode','1.19.6','failed',{reason:'not_found'}),'opencode');
 d.sharedManual=undefined;
 d.harnesses=[d.harnesses[2],d.harnesses[0],d.harnesses[1]];
 const c=open(d);
 try{
  assert(!/could not be installed/.test(c.note().textContent),`the first usable tool is chosen instead: ${c.note().textContent}`);
 }finally{c.w.close();}
}
console.log('Agent menu: pinned tools name their version, an installing one can be chosen, one that could not be installed cannot and says why PASS');
