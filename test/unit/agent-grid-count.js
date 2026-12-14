// Count changes reuse the grid query and preserve the Agent presentations they unmount.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main></main></body>',{runScripts:'outside-only'}),w=dom.window;
for(const file of ['ui.js','agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
const state={runs:Array.from({length:12},(_,i)=>({id:'r'+i,title:'Agent '+i,created_ms:i}))};
let saved={page:1},retained={},subscribed=[];
const options={getState:()=>state,post:message=>{if(message.type==='agentSurfaces')subscribed=message.runIds},open(){},loadQuery:()=>saved,saveQuery:query=>{saved={...query}},loadStates:()=>retained,saveStates:states=>{retained=states}};
let grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),options);
try{
 grid.open();
 const count=w.document.querySelector('#grid-tile-count');
 assert.equal(count.type,'range');assert.equal(count.min,'1');assert.equal(count.max,'9');assert.equal(count.step,'1');
 assert.equal(count.getAttribute('aria-label'),'Visible agent tile count');
 const frame=w.document.querySelector('[data-run="r2"] iframe');
 frame.contentWindow.__overseerSurfaceState=()=>({view:'chat',draft:'Keep this agent draft'});
 count.dispatchEvent(new w.Event('pointerdown'));
 for (const size of [8, 7, 6, 5, 4]) {
   count.value=String(size);count.dispatchEvent(new w.Event('input'));
   assert(subscribed.includes('r2'), 'the original leading agent stays visible throughout the drag');
 }
 count.dispatchEvent(new w.Event('change'));
 assert.equal(saved.size,4);assert.equal(saved.page,2,'the previous first visible agent stays on the selected page');
 assert(subscribed.includes('r2'));assert.equal(subscribed.length,4);
 count.value='1';count.dispatchEvent(new w.Event('input'));
 assert.equal(saved.page,8);assert.equal(subscribed.length,1);
 assert.equal(retained.r2.draft,'Keep this agent draft','hidden tiles retain their presentation through the existing state path');
 assert.equal(state.runs.length,12,'count changes never remove agents');
 grid.close();w.document.querySelector('main').replaceChildren();
 grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),options);grid.open();
 assert.equal(w.document.querySelector('#grid-tile-count').value,'1');
 assert.match(w.document.querySelector('#grid-page').textContent,/Page 9 of 12/);
 w.document.querySelector('#grid-next').click();assert.equal(saved.page,9,'existing navigation remains available');
 grid.reset();assert.equal(w.document.querySelector('#grid-tile-count').value,'9');
 console.log('Grid count persistence, page anchor, retained draft, subscriptions and reset PASS');
}finally{grid.close();w.close()}
