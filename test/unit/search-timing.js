const assert=require('assert'),vm=require('vm'),observe=require('../ui/search-timing');
function fixture(){let now=0,callback,input,removed=false,disconnected=false,rows=['Alpha refactor','Beta docs','Gamma tests'];
 const document={body:{},querySelectorAll:()=>[{querySelector:()=>({textContent:'Agents'}),querySelectorAll:()=>rows.map(label=>({offsetParent:{},querySelector:()=>({textContent:label})}))}],addEventListener:(name,fn,capture)=>{assert.equal(name,'input');assert(capture);input=fn},removeEventListener:(name,fn,capture)=>{assert.equal(fn,input);assert(capture);removed=true}};
 const window={};vm.runInNewContext('('+observe.toString()+')', {window,document,performance:{now:()=>now},MutationObserver:class{constructor(fn){callback=fn}observe(){}disconnect(){disconnected=true}}})('beta');
 return{window,tick:t=>now=t,rows:r=>rows=r,changed:()=>callback(),input:(value='beta',trusted=true)=>input({isTrusted:trusted,target:{value,matches:()=>true}}),clean:()=>removed&&disconnected};}
const f=fixture();f.rows(['Beta docs']);f.changed();assert.equal(f.window.__overseerSearchTiming.elapsedMs,null,'old rows cannot qualify before input');
f.rows(['Alpha refactor','Beta docs']);f.tick(100);f.input('other');f.input('beta',false);assert.equal(f.window.__overseerSearchTiming.inputSeen,false,'unrelated/synthetic input cannot start the observation');
f.input();f.tick(275);f.changed();assert.equal(f.window.__overseerSearchTiming.elapsedMs,null,'unfiltered rows cannot qualify');
f.rows(['Beta docs']);f.changed();assert.equal(f.window.__overseerSearchTiming.elapsedMs,175);f.tick(900);assert.equal(f.window.__overseerSearchTiming.elapsedMs,175,'later transport observation cannot change the actual render time');assert(f.clean());
const slow=fixture();slow.input();slow.tick(201);slow.rows(['Beta docs']);slow.changed();assert(slow.window.__overseerSearchTiming.elapsedMs>=200,'actual slow rendering remains a failure under original200ms bound');
const missing=fixture();missing.window.__overseerSearchTiming.stop();assert.equal(missing.window.__overseerSearchTiming.elapsedMs,null);assert(missing.clean(),'cancel/missing input leaves no observer/listener');
console.log('Native search timing observes trusted input and filtered rows, retains slow failures and cleans up PASS');
