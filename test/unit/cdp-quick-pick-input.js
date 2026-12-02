// Exercise actual quick-pick native ownership and post-input list acknowledgement.
const assert = require('node:assert/strict'), vm = require('node:vm');
const {Cdp} = require('../ui/cdp');
async function run({loseFocus=false, neverFilters=false, noFilter=false}={}) {
  const events=[], body={}, input={value:'', getClientRects:()=>[{}],getBoundingClientRect:()=>({left:10,top:20,width:100,height:20})};
  const row={querySelector:()=>({})}; let listener, observer, native=false, opened=false, stopped=false;
  const widget={style:{},querySelector:s=>s==='input'?input:s==='.quick-input-title'?{textContent:'Auto usage'}:row,
    addEventListener:(_n,f)=>listener=f,removeEventListener:()=>{stopped=true;}};
  const document={activeElement:input,querySelector:s=>s==='.quick-input-widget'?widget:null,elementFromPoint:()=>input};
  const MutationObserver=class {constructor(f){observer=this;this.fn=f;}observe(){}takeRecords(){return [];}disconnect(){}};
  const cdp=Object.create(Cdp.prototype);cdp.waitQuickTitle=async title=>assert.equal(title,'Auto usage');
  cdp.evalWorkbench=async source=>vm.runInNewContext(source,{document,MutationObserver});
  cdp.click=async()=>{events.push('native click');native=true;};
  cdp.key=async key=>{events.push(key);if(key==='Enter')opened=native&&document.activeElement===input;};
  cdp.type=async value=>{events.push('type:'+value);if(native)input.value=value;listener?.();if(!neverFilters)observer?.fn([{target:{closest:()=>widget}}]);if(loseFocus)document.activeElement=body;};
  cdp.waitFor=async(source,_ms,label)=>{const value=await cdp.evalWorkbench(source);if(!value)throw Error('Not ready: '+label);return value;};
  cdp.quickInputState=async()=>({value:input.value,focused:document.activeElement===input});
  let error;try{await cdp.pick('Auto usage',noFilter?undefined:'gpt-6-astra');}catch(e){error=e;}
  return {events,opened,stopped,error};
}
(async()=>{
  const good=await run();assert(!good.error,good.error?.message);assert(good.opened);assert.equal(good.events.filter(x=>x==='native click').length,1);assert.equal(good.events.filter(x=>x==='Enter').length,1);assert(good.stopped);assert(good.events.indexOf('native click')<good.events.indexOf('type:gpt-6-astra'));
  for(const flags of [{loseFocus:true},{neverFilters:true}]){const bad=await run(flags);assert(bad.error);assert(!bad.opened);assert(!bad.events.includes('Enter'),'unowned or unfiltered picker never receives the action');assert(bad.stopped);}
  const defaults=await run({noFilter:true});assert(defaults.opened);assert(!defaults.events.some(x=>x.startsWith('type:')),'no-filter selection keeps the existing query');
  console.log('Actual quick pick hands native input off once, waits for filtered list, refuses lost focus and preserves default selection PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
