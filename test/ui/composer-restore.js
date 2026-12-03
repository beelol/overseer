// Actual shipped composer plus actual dashboard persistence wiring, in an isolated browser only.
const fs=require('fs'),path=require('path'),assert=require('assert');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=process.env.OVERSEER_ROOT||path.resolve(__dirname,'../..');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1100,height:900}});await page.setContent('<main></main>');
  for(const file of ['tokens.css','base.css','dashboard.css','continuity.css'])await page.addStyleTag({content:fs.readFileSync(path.join(root,'extension/media',file),'utf8')});
  await require(path.join(root,'test/ui/composer-assets-browser'))(page,root);
  await page.addScriptTag({content:fs.readFileSync(path.join(root,'extension/media/ui.js'),'utf8')});
  await page.evaluate(()=>{window.messages=[];window.OverseerPromptTools={modelEntry: (catalog, id) => (catalog?.models || []).find(m => m.id === id), create:()=>({refresh(){},take(){return{prompt:document.getElementById('task').value,options:{}}}})};});
  for(const file of ['automatic-accounts.js','workspace-choice.js','continuity-text.js','continuity.js','composer.js'])await page.addScriptTag({content:fs.readFileSync(path.join(root,'extension/media',file),'utf8')});
  const wiring=fs.readFileSync(path.join(root,'extension/media/dashboard.js'),'utf8').split('\n').find(line=>line.includes('const composer = window.OverseerComposer.create('));assert(wiring,'actual dashboard composer wiring required');
  await page.evaluate(wiring=>{
   window.mount=state=>{
    if(state!==undefined)window.savedStore=structuredClone(state);
    document.querySelector('main').replaceChildren();
    const api={getState:()=>savedStore,setState:value=>{window.savedStore=value}};
    window.composer=new Function('saved','composerHost','post','agents','vscode','selectRun','mode',wiring+';return composer;')(savedStore,document.querySelector('main'),m=>messages.push(m),()=>[],api,()=>{throw Error('unexpected actor selection')},'composer');
   };
   window.dataFor=sendTo=>({trusted:true,sendTo,autoEnabled:false,autoRouting:false,repos:[{name:'Fixture repo',path:'/fixture'}],harnesses:[{harness:'claude',installed:true}],accounts:[{id:'personal',name:'Synthetic personal',signedIn:true,harnesses:['claude'],modelCatalog:{models:[]}}],defaults:{repo:'/fixture',harness:'claude',account:'personal',mode:'worktree'},continuity:{settings:{enabled:false},connection:{state:'online'},local:{ollama:{running:false},models:[]}}});
  },wiring);
  assert(await page.locator('[data-chip=target] .chip-label').count()===0,'controls render after mounting');
  const target=()=>page.locator('[data-chip=target]').getAttribute('data-target');
  await page.evaluate(()=>{mount({composerDraft:'legacy pending draft',unrelated:{kept:true}});composer.data(dataFor('agent'));});
  assert.equal(await target(),'agent','a restored legacy draft uses its configured destination, not the uninitialized fallback');
  assert.equal(await page.locator('#task').inputValue(),'legacy pending draft');
  await page.evaluate(()=>composer.setTarget('overseer'));
  await page.evaluate(()=>{mount();composer.data(dataFor('agent'));});
  assert.equal(await target(),'overseer','an explicit Overseer draft destination survives recreation despite agent default');
  await page.evaluate(()=>composer.setTarget('agent'));
  await page.evaluate(()=>{mount();composer.data(dataFor('overseer'));});
  assert.equal(await target(),'agent','one-off New Agent destination survives recreation despite Overseer default');
  assert(await page.locator('[data-chip=target] .chip-label').innerText().then(text=>text.includes('Claude Code')),'the actual attached combined picker names the hydrated harness');
  assert.equal(await page.locator('[data-chip=agent]').count(),0,'the internal legacy agent control is intentionally detached');
  assert.deepEqual(await page.evaluate(()=>savedStore.unrelated),{kept:true},'target persistence keeps other webview state');
  assert.equal(await page.locator('#task').inputValue(),'legacy pending draft');
  await page.evaluate(()=>{mount({composerDraft:''});});
  await page.locator('#task').fill('typed before defaults');await page.evaluate(()=>composer.data(dataFor('agent')));
  assert.equal(await target(),'overseer','late defaults never reroute words typed into the currently displayed destination');
  await page.evaluate(()=>{mount({composerDraft:'invalid old state',composerTarget:{target:'invalid',explicit:true}});composer.data(dataFor('agent'));});
  assert.equal(await target(),'agent','invalid serialized destination cannot override configured routing');
  await page.evaluate(()=>{mount({composerDraft:'',composerTarget:{target:'agent',explicit:true}});composer.data(dataFor('overseer'));});
  assert.equal(await target(),'agent','explicit blank New Agent intent survives too');
  await page.locator('#task').fill('direct restored words');await page.evaluate(()=>{mount();composer.data(dataFor('overseer'));messages=[];});
  await page.locator('#task').press('Enter');
  assert.equal(await page.evaluate(()=>messages.find(m=>m.type==='start')?.form.prompt),'direct restored words','Enter sends the exact restored draft to the intended agent path');
  assert.equal(await page.evaluate(()=>messages.filter(m=>m.type==='overseerSend').length),0);
  await page.evaluate(()=>{mount({composerDraft:'restored question',composerTarget:{target:'overseer',explicit:true}});composer.data(dataFor('agent'));messages=[];});
  await page.locator('#task').press('Enter');
  assert.deepEqual(await page.evaluate(()=>messages.find(m=>m.type==='overseerSend')),{type:'overseerSend',text:'restored question'});
  assert.equal(await page.evaluate(()=>messages.filter(m=>m.type==='composerSendTo').length),0,'local restoration never rewrites the global send preference');
  console.log('Actual composer/dashboard destination persistence, legacy drafts, delayed data and exact restored send paths PASS');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
