const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main></main></body>',{runScripts:'outside-only'}),w=dom.window,opened=[];
for(const file of ['ui.js','agent-grid-state.js','agent-grid.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',file),'utf8'));
let state={runs:Array.from({length:9},(_,i)=>({id:'r'+i,title:'Agent '+i,status:'running',created_ms:i})),tasks:[],workspaces:[]};
const grid=w.OverseerAgentGrid.create(w.document.querySelector('main'),{post(){},open:id=>opened.push(id),getState:()=>state});
grid.open();
const button=id=>w.document.querySelector('[data-run="'+id+'"] .agent-grid-tile-head button');
const key=(name)=>w.document.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}));
try{
 button('r8').focus();key('ArrowRight');assert.equal(w.document.activeElement,button('r7'),'Right follows displayed sort order, not insertion IDs');
 key('ArrowDown');assert.equal(w.document.activeElement,button('r4'),'Down moves one visual row');
 key('End');assert.equal(w.document.activeElement,button('r0'));
 key('ArrowRight');assert.equal(w.document.activeElement,button('r0'),'last tile is a boundary');
 key('Home');assert.equal(w.document.activeElement,button('r8'));
 w.matchMedia=query=>({matches:query==='(max-width: 680px)'});button('r8').focus();key('ArrowDown');assert.equal(w.document.activeElement,button('r6'),'narrow grid uses two columns');
 w.matchMedia=()=>({matches:true});button('r8').focus();key('ArrowDown');assert.equal(w.document.activeElement,button('r7'),'very narrow grid uses one column');
 const input=w.document.querySelector('input');input.focus();key('ArrowRight');assert.equal(w.document.activeElement,input,'filter cursor movement is not intercepted');
 button('r4').click();assert.deepEqual(opened,['r4']);
 console.log('Grid keyboard spatial navigation, sort order, boundaries and input isolation PASS');
}finally{grid.close();w.close();}
