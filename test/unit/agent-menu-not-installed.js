// B9: in the composer's Agent menu a harness that is not installed cannot be chosen (its accounts,
// models and "Other model…"), and says "not installed" as the Accounts view does, never "offline".
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const media=name=>fs.readFileSync(path.join(__dirname,'../../extension/media',name),'utf8');
const dom=new JSDOM('<body><section id="host"></section></body>',{runScripts:'outside-only'}),w=dom.window;
try{
 w.requestAnimationFrame=fn=>fn();
 for(const name of ['ui.js','logos.js','account-groups-text.js','automatic-accounts.js','workspace-choice.js','prompt-tools.js'])w.eval(media(name));
 w.OverseerPromptTools.create=()=>({refresh(){},take(){return{prompt:''}}});
 w.eval(media('composer.js'));
 const api=w.OverseerComposer.create(w.document.querySelector('#host'),{post(){}});
 api.data({repos:[{path:'/private/fixture/my-app',name:'my-app'}],defaults:{},trusted:true,
  harnesses:[{harness:'claude',installed:true},{harness:'codex',installed:false},{harness:'opencode',installed:false}],
  accounts:[{id:'claude-mac',name:"Mac's default login",harnesses:['claude'],signedIn:true,plan:'Max'},
   {id:'codex-mac',name:"Mac's default login",harnesses:['codex'],signedIn:false},
   {id:'opencode-mac',name:"Mac's default login",harnesses:['opencode'],signedIn:false}]});
 w.document.querySelector('#target').click();
 const group=label=>[...w.document.querySelectorAll('.menu .menu-group')].find(g=>g.getAttribute('aria-label')===label);
 for(const label of ['Codex','OpenCode']){
  const items=[...group(label).querySelectorAll('.menu-item')];
  assert(items.length>=2,`${label} lists its account and models`);
  for(const item of items){
   assert(item.disabled,`${label}: "${item.textContent}" cannot be chosen while ${label} is not installed`);
   assert(!/offline/i.test(item.textContent),`${label}: "${item.textContent}" never says offline for a missing harness`);
  }
  assert(items.some(item=>/not installed/.test(item.textContent)),`${label} says "not installed"`);
  assert(items.every(item=>/^Not installed\. Install /.test(item.title)),`${label}: every choice explains why on hover`);
 }
 const claude=[...group('Claude Code').querySelectorAll('.menu-item')];
 assert(claude.some(item=>!item.disabled&&/Mac's default login/.test(item.textContent)),'an installed harness stays choosable');
 console.log('Agent menu: not-installed Codex and OpenCode cannot be chosen and say "not installed" PASS');
}finally{w.close();}
