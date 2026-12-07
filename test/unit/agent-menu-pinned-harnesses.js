// Pinned agent tools: the composer's Agent menu names the version
// each pinned harness runs and offers it even while it installs (its agent waits for the install);
// no progress, error or Retry ever shows in the picker or the composer (notifications do that).
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const media=name=>fs.readFileSync(path.join(__dirname,'../../extension/media',name),'utf8');
const dom=new JSDOM('<body><section id="host"></section></body>',{runScripts:'outside-only'}),w=dom.window;
try{
 w.requestAnimationFrame=fn=>fn();
 for(const name of ['ui.js','logos.js','automatic-accounts.js','workspace-choice.js','prompt-tools.js'])w.eval(media(name));
 w.OverseerPromptTools.create=()=>({refresh(){},take(){return{prompt:''}}});
 w.eval(media('composer.js'));
 const posted=[];
 const api=w.OverseerComposer.create(w.document.querySelector('#host'),{post:m=>posted.push(m)});
 const pin=(tool,version,state,extra={})=>({tool,version,state,...extra});
 const data=(opencodePin)=>({repos:[{path:'/private/fixture/my-app',name:'my-app'}],defaults:{},sharedManual:{account:'opencode-mac',harness:'opencode',model:''},trusted:true,sendTo:'agent',
  harnesses:[{harness:'codex',installed:true,version:'codex-cli 0.165.0-alpha.1.2',pin:pin('codex','0.165.0-alpha.1.2','installed')},
   {harness:'claude',installed:false,pin:pin('claude','2.1.332','installing',{progress:{step:'downloading',bytes:40,total:100}})},
   {harness:'opencode',installed:opencodePin.state==='installed',pin:opencodePin}],
  accounts:[{id:'claude-mac',name:"Mac's default login",harnesses:['claude'],signedIn:true},
   {id:'codex-mac',name:"Mac's default login",harnesses:['codex'],signedIn:true},
   {id:'opencode-mac',name:"Mac's default login",harnesses:['opencode'],signedIn:true}]});
 api.data(data(pin('opencode','1.15.13','failed',{error:'the download does not match the pinned checksum'})));
 w.document.querySelector('#target').click();
 const hint=label=>[...w.document.querySelectorAll('.menu-group-toggle')].find(e=>e.querySelector('.menu-label')?.textContent===label)?.querySelector('.menu-hint')?.textContent;
 assert.equal(hint('Codex'),'0.165.0-alpha.1.2','an installed pinned harness names its version');
 assert.equal(hint('Claude Code'),'2.1.332','one still installing names the version it will run');
 assert.equal(hint('OpenCode'),'1.15.13','one whose install failed names its version too');
 const menuText=w.document.querySelector('.menu').textContent;
 assert(!/install|Retry|error|checksum|%/i.test(menuText),`the picker shows nothing about installs: ${menuText}`);
 const group=label=>[...w.document.querySelectorAll('.menu .menu-group')].find(g=>g.getAttribute('aria-label')===label);
 for(const label of ['Claude Code','OpenCode']){
  const items=[...group(label).querySelectorAll('.menu-item')];
  assert(items.some(item=>!item.disabled),`${label} can be chosen: its agent waits for the install`);
 }
 const note=w.document.querySelector('.composer-note');
 assert(!note.classList.contains('error')&&!/install|checksum|Retry/i.test(note.textContent)&&!note.querySelector('button.fix'),`no install text in the composer: ${note.textContent}`);
 assert(!posted.some(m=>/Harness|install/i.test(m.type)),'the composer never asks to install');
 console.log('Agent menu: every pinned harness names its version and can be chosen; nothing about installs shows PASS');
}finally{w.close();}
