// Observe the existing New Agent command's final host messages. Palette closure
// proves invocation, not completion of its asynchronous native layout work.
module.exports=async function composerCommandReady(cdp){
 const probe="document.body.dataset.gridOnly!=='1' && !!window.__overseer && !!document.getElementById('task')";
 const before=await cdp.webviews(probe);
 if(before.length>1)throw Error('Multiple primary composer documents before New Agent');
 const token=String(cdp.composerAckSeq=(cdp.composerAckSeq||0)+1);
 for(const frame of before)await frame.eval(`(() => {
  window.__overseerComposerCommand?.stop();
  const state=window.__overseerComposerCommand={token:${JSON.stringify(token)},target:false,received:false,stop(){window.removeEventListener('message',receive)}};
  function receive(e){const m=e.data;if(m?.type==='composerTarget'&&m.target==='agent')state.target=true;if(state.target&&m?.type==='focus'&&m.target==='composer')state.received=true;}
  window.addEventListener('message',receive);
 })()`);
 return{
  async wait(){
   const deadline=Date.now()+15000;
   let frames=await cdp.webviews(probe);
   if(!frames.length){await cdp.webview(probe,Math.max(1,deadline-Date.now()));frames=await cdp.webviews(probe);}
   if(frames.length!==1)throw Error('Missing unique primary composer after New Agent');
   const frame=frames[0],same=before.some(f=>f.context?.sessionId===frame.context?.sessionId&&f.context?.id===frame.context?.id);
   if(same)await frame.waitFor(`window.__overseerComposerCommand?.token===${JSON.stringify(token)}&&window.__overseerComposerCommand.received`,Math.max(1,deadline-Date.now()));
   else await frame.waitFor(`document.body.dataset.ready==='1'&&document.body.dataset.mode==='composer'&&document.getElementById('task')?.checkVisibility()&&!!document.querySelector('[data-chip="repo"]')?.textContent.trim()&&!document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`,Math.max(1,deadline-Date.now()));
   // The product schedules input focus on the next paint after that message.
   await frame.eval('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
   // A first-ever background document has no older command whose focus can
   // race the next action. Preserve its existing loaded-composer precondition.
   if(same)await frame.waitFor(`document.body.dataset.mode==='composer'&&document.getElementById('task')?.checkVisibility()&&document.activeElement===document.getElementById('task')&&document.hasFocus()`,Math.max(1,deadline-Date.now()));
  },
  async stop(){for(const frame of before)await frame.eval(`if(window.__overseerComposerCommand?.token===${JSON.stringify(token)}){window.__overseerComposerCommand.stop();delete window.__overseerComposerCommand}`).catch(()=>{});}
 };
};
