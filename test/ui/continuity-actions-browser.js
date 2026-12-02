// Shipped controls must survive a refresh between real pointer press/release.
const assert=require('node:assert/strict'),path=require('node:path');
module.exports=async function continuityActions(browser,root){
 const context=await browser.newContext();
 try{
  const page=await context.newPage();await page.setContent('<main id="conv"></main>');
  for(const file of ['ui.js','continuity-text.js','continuity.js'])await page.addScriptTag({path:path.join(root,'extension/media',file)});
  await page.evaluate(()=>{
   window.sent=[];const root=document.getElementById('conv');
   window.waitState={settings:{enabled:true},connection:{state:'offline'},waiting:[{run_id:'waiting-agent',kind:'connection',reason:'No connection',since_ms:Date.now()-2000,next_ms:Date.now()+16000,offers:[{to:'local',label:'qwen3-coder:30b',mode:'acceptEdits'}]}]};
   window.conversation={root,rootId:'waiting-agent',opts:{post:m=>sent.push(m)},turn:()=>({body:root}),updateWorking(){}};
   OverseerContinuity.set(waitState);OverseerContinuity.run(conversation,{run:{status:'waiting_for_connection'}});
  });
  const local=page.locator('[data-continuity="handoff:local"]');
  await local.hover();await page.mouse.down();
  await page.evaluate(()=>{waitState.waiting[0].next_ms+=1000;OverseerContinuity.set(waitState)});
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>sent),[{type:'continuity',action:'handoff',to:'local'}],'refresh between pointer press/release delivers one local handoff');
  assert(await local.isDisabled(),'refresh retains pending action');
  await page.evaluate(()=>OverseerContinuity.set(waitState));assert(await local.isDisabled(),'next refresh retains pending action');
  await page.evaluate(()=>{waitState.waiting[0].offers=[];OverseerContinuity.set(waitState)});
  assert.equal(await local.count(),0,'withdrawn route disappears');
  const retry=page.locator('[data-continuity="retry_now"]');await retry.focus();
  await page.evaluate(()=>{waitState.waiting[0].next_ms+=1000;OverseerContinuity.set(waitState)});
  assert(await retry.evaluate(b=>b===document.activeElement),'refresh retains keyboard focus');
  await page.keyboard.press('Enter');assert.deepEqual(await page.evaluate(()=>sent.map(m=>m.action)),['handoff','retry_now']);
  await page.evaluate(()=>OverseerContinuity.run(conversation,{run:{status:'completed'}}));
  assert.equal(await page.locator('[data-continuity-card="waiting"]').count(),0,'settled run removes recovery controls');
  console.log('Continuity pointer delivery, pending state, keyboard focus and withdrawn route PASS');
 }finally{await context.close()}
};
