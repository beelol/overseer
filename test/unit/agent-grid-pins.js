// Execute actual grid controls, with a fixture host acknowledging only the clicked actor.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main></main></body>',{runScripts:'outside-only'}),w=dom.window,posted=[];
for(const file of ['ui.js','agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
let state={runs:Array.from({length:12},(_,i)=>({id:'r'+i,title:'Agent '+i,status:'completed',created_ms:i})),tasks:[],workspaces:[],pinned:[]};
const grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),{post:m=>posted.push(m),open(){},getState:()=>state});
const pin=id=>w.document.querySelector('[data-run="'+id+'"] .agent-grid-pin');
try{
 grid.open();assert(pin('r3'),'each visible Agent has a real pin control');assert.equal(pin('r3').getAttribute('aria-pressed'),'false');
 pin('r3').click();assert.deepEqual(posted.filter(m=>m.type==='pin').at(-1),{type:'pin',runId:'r3',on:true});
 state={...state,pinned:['r3']};grid.open();assert.equal(pin('r3').getAttribute('aria-pressed'),'true');assert.equal(w.document.querySelector('[data-run="r3"]').style.order,'0');assert.match(pin('r3').getAttribute('aria-label'),/Agent 3/);
 pin('r3').click();assert.deepEqual(posted.filter(m=>m.type==='pin').at(-1),{type:'pin',runId:'r3',on:false});
 state={...state,pinned:['r0']};grid.open();assert(pin('r0'),'a host pin brings an older off-page agent into the first page');assert.equal(w.document.querySelectorAll('iframe.agent-surface').length,9);assert.equal(pin('r0').getAttribute('aria-pressed'),'true');
 console.log('Actual grid actor-bound pin/unpin, host acknowledgement and nine-view bound PASS');
}finally{grid.close();w.close();}
