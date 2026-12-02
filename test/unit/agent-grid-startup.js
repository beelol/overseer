// The real dashboard and grid must not clamp a saved page against a startup placeholder.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body data-grid-only="1"></body>',{runScripts:'outside-only'}),w=dom.window;
let homeState;
let saved={gridQuery:{page:1,sort:'name',search:'Navigation',status:'all'}};
w.acquireVsCodeApi=()=>({getState:()=>saved,setState:value=>{saved={...value}},postMessage(){}});
w.OverseerChat=class{constructor(){this.prompt=w.document.createElement('textarea')}state(){return{}}};
w.OverseerComposer={create:()=>({open(){},onState(){},startWith(){}})};
w.OverseerHome={create:(_host,options)=>{homeState=options.getState;return{current:{},state(){assert(Array.isArray(homeState().attention),'Home receives a defined state while the grid waits')}}}};
for(const file of ['ui.js','agent-grid-state.js','agent-grid.js','dashboard.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
const send=state=>w.dispatchEvent(new w.MessageEvent('message',{data:{type:'state',state}}));
try{
 assert(homeState()&&Array.isArray(homeState().attention),'Home state getter stays defined during bootstrap');
 assert.equal(saved.gridQuery.page,1,'bootstrap placeholder must not overwrite the saved nonzero page');
 send({loaded:false,tasks:[],runs:[],attention:[]});
 assert.equal(saved.gridQuery.page,1,'a not-yet-loaded host roster cannot establish an empty page');
 assert.equal(w.document.querySelectorAll('.agent-surface').length,0,'no speculative hidden Agent mounts before the roster');
 send({loaded:true,tasks:[],runs:Array.from({length:10},(_,i)=>({id:'r'+i,title:'Navigation '+i,status:'completed',created_ms:i})),attention:[]});
 assert.match(w.document.querySelector('#grid-page').textContent,/Page 2 of 2/);
 assert(w.document.querySelector('[data-run="r9"] iframe'),'the actual saved second-page agent is restored');
 assert.equal(w.document.querySelectorAll('.agent-surface').length,1);
 send({loaded:true,tasks:[],runs:[],attention:[]});
 assert.equal(saved.gridQuery.page,0,'an authoritative empty roster still clamps a removed page');
 assert.equal(w.document.querySelectorAll('.agent-surface').length,0);
 console.log('Actual dashboard bootstrap preserves page2 through unloaded snapshots and clamps only authoritative data PASS');
}finally{w.close()}
