// The composer's Agent menu lists Codex once, as "Codex", with only Codex's own choices, from the
// harness list the daemon gives now (Codex's one harness named "codex"). A harness the menu has no
// group for (Gemini, not installed) is left out, never filed under Codex.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const media=name=>fs.readFileSync(path.join(__dirname,'../../extension/media',name),'utf8');
const dom=new JSDOM('<body><section id="host"></section></body>',{runScripts:'outside-only'}),w=dom.window;
try{
 w.requestAnimationFrame=fn=>fn();
 for(const name of ['ui.js','logos.js','automatic-accounts.js','workspace-choice.js','prompt-tools.js'])w.eval(media(name));
 w.OverseerPromptTools.create=()=>({refresh(){},take(){return{prompt:''}}});
 w.eval(media('composer.js'));
 const api=w.OverseerComposer.create(w.document.querySelector('#host'),{post(){}});
 api.data({repos:[{path:'/private/fixture/my-app',name:'my-app'}],defaults:{},trusted:true,
  harnesses:['codex','claude','opencode','opencode-serve','gemini','generic'].map(harness=>({harness,installed:['codex','claude','generic'].includes(harness)})),
  accounts:[{id:'codex-mac',name:'Personal ChatGPT',harnesses:['codex'],signedIn:true,plan:'Pro'},
   {id:'claude-mac',name:'Personal Claude',harnesses:['claude'],signedIn:true,plan:'Max'}]});
 w.document.querySelector('#target').click();
 const toggles=[...w.document.querySelectorAll('.menu .menu-group-toggle')].map(b=>b.querySelector('.menu-label').textContent);
 assert.deepStrictEqual(toggles.filter(t=>/codex/i.test(t)),['Codex'],`Codex is one group: ${toggles}`);
 assert(!toggles.some(t=>/gemini/i.test(t)),`no Gemini group: ${toggles}`);
 const codex=[...w.document.querySelectorAll('.menu .menu-group')].find(g=>g.getAttribute('aria-label')==='Codex');
 const heads=[...codex.querySelectorAll('.menu-head')].map(h=>h.textContent);
 assert.strictEqual(heads.filter(h=>/^Accounts/.test(h)).length,1,`one accounts list under Codex: ${heads}`);
 assert(!/not installed/.test(codex.textContent),`nothing under Codex says "not installed": ${codex.textContent}`);
 assert([...codex.querySelectorAll('.menu-item')].some(b=>!b.disabled&&/Personal ChatGPT/.test(b.textContent)),'the Codex account is choosable');
 console.log('Agent menu: Codex is listed once, with only its own choices PASS');
}finally{w.close();}
