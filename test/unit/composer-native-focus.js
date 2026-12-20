// Actual composer: native pickers and newer input win over delayed autofocus.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
function fixture() {
 const dom=new JSDOM('<body><section id="host"></section></body>',{runScripts:'outside-only'}),w=dom.window,frames=[];let owns=false;
 w.document.hasFocus=()=>owns;
 w.requestAnimationFrame=fn=>frames.push(fn);w.setTimeout=fn=>frames.push(fn);
 for(const name of ['ui.js','logos.js','automatic-accounts.js','workspace-choice.js'])w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media',name),'utf8'));
 w.OverseerPromptTools={create:()=>({refresh(){},take(){return{prompt:''}}})};
 w.eval(fs.readFileSync(path.join(__dirname,'../../extension/media/composer.js'),'utf8'));
 const host=w.document.querySelector('#host'),api=w.OverseerComposer.create(host,{post(){}}),task=w.document.querySelector('#task');
 return {w,host,api,task,owns:v=>owns=v,flush(){let n=0;while(frames.length){assert(n++<30,'no focus polling loop');frames.shift()();}},focus(){owns=true;w.dispatchEvent(new w.Event('focus'));},close:()=>w.close()};
}
let p=fixture();try {
 p.api.open();p.flush();assert.notEqual(p.w.document.activeElement,p.task,'a native picker must retain keyboard ownership');
 p.focus();p.flush();assert.equal(p.w.document.activeElement,p.task,'open composer receives focus after actual native handoff');
}finally{p.close();}
// A layout refresh can repeat the open message between New Agent and native keyboard transfer.
for(const moveOn of [false,true]) {p=fixture();try {
 const voice=p.w.document.createElement('button');voice.id='voice-target';p.host.append(voice);voice.focus();
 p.api.open();p.api.setTarget('agent');p.api.focus();p.flush();
 p.api.open();
 if(moveOn)voice.dispatchEvent(new p.w.Event('pointerdown',{bubbles:true}));
 p.focus();p.flush();
 assert.equal(p.w.document.activeElement,moveOn?voice:p.task,moveOn?'new owner input still wins':'a passive open cannot erase New Agent focus');
}finally{p.close();}}
p=fixture();try {
 p.api.open();const other=p.w.document.createElement('input');p.w.document.body.append(other);other.focus();
 p.focus();p.flush();assert.equal(p.w.document.activeElement,other,'later field selection wins over pending passive focus');
 p.api.open();p.flush();assert.equal(p.w.document.activeElement,other,'a repeated passive open cannot override an active field');
 p.api.focus();p.flush();assert.equal(p.w.document.activeElement,p.task,'explicit New Agent focus moves from an unchanged previous field');
}finally{p.close();}
for(const event of ['pointerdown','keydown']) {p=fixture();try {
 p.api.open();p.w.document.dispatchEvent(new p.w.Event(event,{bubbles:true}));p.focus();p.flush();
 assert.notEqual(p.w.document.activeElement,p.task,event+' cancels old pending focus');
}finally{p.close();}}
p=fixture();try {
 p.api.open();p.host.hidden=true;p.focus();p.flush();assert.notEqual(p.w.document.activeElement,p.task,'hidden composer never takes keyboard input');
 p.host.hidden=false;p.focus();p.flush();assert.notEqual(p.w.document.activeElement,p.task,'a cancelled hidden request does not revive');
}finally{p.close();}
console.log('Actual composer waits for native focus and respects newer pointer, keyboard and field intent PASS');
