// AC169: pending request targets survive Grid paging and hidden/reopened surfaces.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main></main></body>',{runScripts:'outside-only'}),w=dom.window;
for(const file of ['ui.js','agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
const state={runs:Array.from({length:12},(_,i)=>({id:'r'+i,title:'Agent '+i,status:'running',created_ms:i})),tasks:[],workspaces:[],pinned:[]};
const grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),{post(){},open(){},getState:()=>state});
const mark=id=>w.document.querySelector(`[data-run="${id}"] .tile-voice`);
try{
 grid.voiceTargets(['r11','r0']);grid.open();
 assert(!mark('r11').hidden,'initial target snapshot must reach first visible page');
 assert.equal(mark('r11').getAttribute('aria-label'),'Open voice request');
 assert(mark('r10').hidden,'unrelated agents remain unmarked');
 const frame=w.document.querySelector('[data-run="r11"] iframe');
 grid.voiceTargets(['r10']);assert(mark('r11').hidden);assert(!mark('r10').hidden);
 assert.strictEqual(w.document.querySelector('[data-run="r11"] iframe'),frame,'target update must preserve live Agent surface');
 grid.voiceTargets(['r0']);w.document.getElementById('grid-next').click();assert(!mark('r0').hidden,'off-page target appears when paged into view');
 grid.close();grid.voiceTargets([]);grid.open();assert(mark('r0').hidden,'closing a request while Grid is hidden leaves no stale mark');
 grid.close();grid.voiceTargets(['r0']);grid.open();assert(!mark('r0').hidden,'reopened Grid receives current pending targets');
 console.log('Grid pending targets: initial/live updates, identity, paging, hidden clear and reopen PASS');
}finally{grid.close();w.close();}
