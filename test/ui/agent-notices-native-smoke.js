// Native embedding smoke retained for B01. The comparison payload is controlled,
// exactly as in scenario-agent-notices; it does not claim a real backend fault.
const { embedded } = require('./agent-notices-contract');
module.exports = async function agentNoticesNativeSmoke(grid,check) {
  // The button is in the page before the review script has wired it; wait for the script to finish.
  await grid.waitFor(`(()=>{const d=document.querySelector('iframe.agent-surface')?.contentDocument;return d?.body.dataset.rendererState==='ready'&&!!d.body.dataset.runId&&!!d.querySelector('#view-mode [data-view="audit"]')})()`,20000);
  // The existing journey restores this tile's prior Chat/Follow state. Select
  // its real Audit control before exercising the embedded notice boundary.
  await grid.eval(`document.querySelector('iframe.agent-surface').contentDocument.querySelector('#view-mode [data-view="audit"]').click()`);
  await grid.waitFor(`(()=>{const d=document.querySelector('iframe.agent-surface')?.contentDocument;return d?.body.dataset.view==='audit'&&d.querySelectorAll('#audit-list li').length>0})()`,20000);
  await grid.eval(`(()=>{const f=document.querySelector('iframe.agent-surface'),b=f.contentDocument.body;f.contentWindow.dispatchEvent(new f.contentWindow.MessageEvent('message',{data:{type:'snapshot',version:Number(b.dataset.version||0)+100,repository:b.dataset.repository,mode:b.dataset.mode,settings:{},overseer:{runId:b.dataset.runId,view:b.dataset.view},entries:[],error:'Comparison unavailable: no snapshot was taken when the agent started'}}));})()`);
  await grid.waitFor(`document.querySelector('iframe.agent-surface')?.contentDocument?.querySelector('#notice')?.textContent.includes('no snapshot')`,10000);
  const tile=await grid.eval(`(()=>{const d=document.querySelector('iframe.agent-surface').contentDocument,n=d.querySelector('#notice');return {mode:d.body.dataset.view,scope:n.dataset.scope,visible:!n.hidden&&d.defaultView.getComputedStyle(n).display!=='none'}})()`);
  check('B01 native Grid embeds the real Agent and hides the controlled comparison notice in Audit',embedded(tile),tile);
};
