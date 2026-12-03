// AC65: the shared grid shows plain icons for tools, never a company logo, and a terminal for programs.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main></main></body>',{runScripts:'outside-only'}),w=dom.window;
for(const file of ['logos.js','ui.js','agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
let state={runs:['codex','claude','opencode','generic','opencode-serve'].map((h,i)=>({id:'r'+i,title:h,harness:h,status:'completed',created_ms:i})),tasks:[],workspaces:[],pinned:[]};
const grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),{post(){},open(){},getState:()=>state});
try{
 grid.open();
 for(const id of ['r0','r1','r2','r4']){
  const head=w.document.querySelector(`[data-run="${id}"] .agent-grid-tile-head`);
  assert(head.querySelector('.agent-grid-harness .codicon-hubot'),'a tool shows a plain icon');assert(!head.querySelector('svg.logo'),'and no company logo');
 }

 assert(w.document.querySelector('[data-run="r3"] .agent-grid-tile-head .codicon-terminal'),'program uses neutral fallback');
 const frame=w.document.querySelector('[data-run="r0"] iframe');state={...state,runs:state.runs.map(r=>r.id==='r0'?{...r,harness:'claude'}:r)};grid.open();
 assert(w.document.querySelector('[data-run="r0"] .agent-grid-tile-head .codicon-hubot'),'a changed tool keeps a mark');assert.equal(w.document.querySelector('[data-run="r0"] iframe'),frame,'mark changes do not recreate live Agent surface');
 console.log('Actual grid plain tool icons, program icon and live metadata update PASS');
}finally{grid.close();w.close();}
