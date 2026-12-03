// AC65: actual shared grid uses licensed provider marks and a neutral program fallback.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main></main></body>',{runScripts:'outside-only'}),w=dom.window;
for(const file of ['logos.js','ui.js','agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
let state={runs:['codex','claude','opencode','generic','opencode-serve'].map((h,i)=>({id:'r'+i,title:h,harness:h,status:'completed',created_ms:i})),tasks:[],workspaces:[],pinned:[]};
const grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),{post(){},open(){},getState:()=>state});
try{
 grid.open();
 for(const [id,name]of [['r0','codex'],['r1','claudecode'],['r2','opencode'],['r4','opencode']]){
  const svg=w.document.querySelector(`[data-run="${id}"] .agent-grid-tile-head svg.logo-${name}`);
  assert(svg,'grid header missing licensed '+name+' logo');const path0=svg.querySelector('path');assert.equal(path0.style.getPropertyValue('--logo-dark'),{codex:'#FFFFFF',claudecode:'#D97757',opencode:'#EEEEEE'}[name],name+' keeps its own colour');assert.equal(path0.style.getPropertyValue('--logo-light'),{codex:'#000000',claudecode:'#D97757',opencode:'#1F1F1F'}[name]);assert.equal(svg.getAttribute('aria-hidden'),'true');assert(svg.querySelector('path'));
 }
 assert(w.document.querySelector('[data-run="r3"] .agent-grid-tile-head .codicon-terminal'),'program uses neutral fallback');
 const frame=w.document.querySelector('[data-run="r0"] iframe');state={...state,runs:state.runs.map(r=>r.id==='r0'?{...r,harness:'claude'}:r)};grid.open();
 assert(w.document.querySelector('[data-run="r0"] .agent-grid-tile-head svg.logo-claudecode'),'updated actor metadata updates mark');assert.equal(w.document.querySelector('[data-run="r0"] iframe'),frame,'mark changes do not recreate live Agent surface');
 console.log('Actual grid licensed Codex/Claude/OpenCode marks, neutral program fallback and live metadata update PASS');
}finally{grid.close();w.close();}
