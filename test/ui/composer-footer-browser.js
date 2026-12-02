// Real shared dashboard renderer: direct-Agent account identity must not collapse
// in a narrow pane (Full form and the conversation's footer actions left the chat in fa1a933d9).
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
module.exports=async function composerFooter(browser,root){
 const context=await browser.newContext();
 try{
  const page=await context.newPage({viewport:{width:280,height:1000}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const media=name=>path.join(root,'extension/media',name);
  await page.setContent('<body class="vscode-dark"></body>');
  for(const name of ['tokens.css','base.css','chat.css','continuity.css','dashboard.css','voice.css'])await page.addStyleTag({path:media(name)});
  await require('./composer-assets-browser')(page,root);
  await page.evaluate(()=>{let state={};window.acquireVsCodeApi=()=>({getState:()=>state,setState:value=>(state=value),postMessage:message=>(window.footerPosts||=[]).push(message)});});
  for(const name of ['ui.js','logos.js','automatic-accounts.js','workspace-choice.js','vendor/marked.umd.js','vendor/purify.min.js','vendor/highlight.min.js','markdown.js','plain-words.js','goal-text.js','landing-text.js','continuity-text.js','continuity.js','pending-requests.js','conversation-text.js', 'conversation.js','prompt-tools.js','slash-menu.js','context-meter.js','chat.js','composer.js','voice-mark.js','voice.js','notice-model.js', 'notice-card.js', 'rollup.js','home.js','agent-grid-state.js','agent-grid.js','dashboard.js'])await page.addScriptTag({path:media(name)});
  await page.evaluate(()=>{
   const emit=data=>window.dispatchEvent(new MessageEvent('message',{data}));
   const account={id:'footer-claude',name:'Claude Fixture',label:'Claude Fixture · original@example.test',signedIn:true,harnesses:['claude'],modelCatalog:{models:[]}};
   emit({type:'composerData',data:{trusted:true,sendTo:'agent',repos:[{path:'/fixture',name:'fixture'}],harnesses:[{harness:'claude',installed:true}],accounts:[account],defaults:{harness:'claude',account:account.id},continuity:{settings:{enabled:true},connection:{state:'online'}}}});
   emit({type:'state',state:{loaded:true,tasks:[],runs:[],workspaces:[],profiles:[],accounts:[account],attention:[],pinned:[],overseerSelectedAccount:account.id,overseerAccounts:[account]}});
   emit({type:'overseer',session:{id:'footer-session',run_id:'footer-run',run_status:'completed',level:'ask_first',messages:[{id:'footer-message',ts:1,source:'owner',text:'Keep this independent conversation.'}]}});
  });
  const results=[];
  for(const font of [14,23])for(const width of [220,280,360,640]){
   await page.setViewportSize({width,height:1000});
   await page.evaluate(font=>document.documentElement.style.setProperty('--vscode-font-size',font+'px'),font);
   await page.evaluate(()=>document.fonts.ready);
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const measured=await page.evaluate(()=>{
    const foot=document.querySelector('.composer-foot'),account=document.getElementById('composer-account'),r=foot.getBoundingClientRect(),a=account.getBoundingClientRect();
    return{foot:{left:r.left,right:r.right,width:r.width},account:{text:account.textContent,width:a.width,height:a.height,font:parseFloat(getComputedStyle(account).fontSize)},actions:[...foot.querySelectorAll('button')].filter(e=>e.checkVisibility()).map(e=>{const b=e.getBoundingClientRect();return{text:e.textContent,left:b.left,right:b.right,width:b.width,height:b.height};}),overflow:document.documentElement.scrollWidth>innerWidth+1};
   });
   if(process.env.OVERSEER_COMPOSER_FOOTER_EVIDENCE){fs.mkdirSync(process.env.OVERSEER_COMPOSER_FOOTER_EVIDENCE,{recursive:true});await page.screenshot({path:path.join(process.env.OVERSEER_COMPOSER_FOOTER_EVIDENCE,`footer-${width}-${font}.png`)});}
   assert(measured.account.text.includes('original@example.test'),'actual selected account remains readable');
   assert(measured.account.width>=Math.min(120,measured.foot.width*.8)&&measured.account.height<=measured.account.font*8,JSON.stringify({width,font,measured}));
   // The chat's bottom row of actions is gone (owner's UI batch, fa1a933d9): whatever is left fits.
   assert(!measured.overflow&&measured.actions.every(e=>e.width>1&&e.height>1&&e.left>=measured.foot.left-1&&e.right<=measured.foot.right+1),JSON.stringify({width,font,measured}));
   results.push({width,font,...measured});
  }
  assert.deepEqual(errors,[],'shipped dashboard runs without renderer exceptions');
  if(process.env.OVERSEER_COMPOSER_FOOTER_EVIDENCE)fs.writeFileSync(path.join(process.env.OVERSEER_COMPOSER_FOOTER_EVIDENCE,'result.json'),JSON.stringify({passed:true,cases:results},null,2)+'\n');
  console.log('Direct Agent footer stays readable beside primary actions PASS (8 rendered sizes)');
 }finally{await context.close();}
};
