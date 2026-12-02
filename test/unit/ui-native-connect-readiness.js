// Run the actual connection method with inert native/CDP boundaries. No app or daemon is started.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const source=fs.readFileSync(path.join(__dirname,'../ui/harness.js'),'utf8');
const begin=source.indexOf('  async connect() {'),end=source.indexOf('\n  }\n',begin)+5;assert(begin>=0&&end>begin);
const method=source.slice(begin,end);
async function run({privateRuntime=true,native=true,frames,failInspection=false}){
 const events=[];let index=0,attached=false;
 const context=vm.createContext({
  Cdp:{connect:async()=>{events.push('attach');attached=true;return{workbench:'actual-cdp-boundary'}}},
  delay:async ms=>assert.equal(ms,1500),
  until:async(get,predicate,ms,interval)=>{assert.equal(ms,30000);assert.equal(interval,200);let last;for(let i=0;i<4;i++){last=await get();if(predicate(last))return last;}return last;},
 });
 const connect=vm.runInContext('({'+method+'}).connect',context);
 const s={privateRuntime,...(native?{standalone:{}}:{}),nativeWindowFocus:false,profile:'/private/tmp/inert-private-profile',
  quiet:{ready:Promise.resolve(),main:async expression=>{
   assert(!attached,'main-frame readiness is observed before attachment');events.push('frame');
   if(failInspection)throw Error('private main inspector unavailable');
   const snapshot=frames[Math.min(index++,frames.length-1)];
   return vm.runInNewContext(expression,{require:()=>({BrowserWindow:{getAllWindows:()=>snapshot.map(frame=>({id:frame.id,isDestroyed:()=>false,webContents:{getURL:()=>frame.url||'file:///workbench.html',isLoadingMainFrame:()=>frame.loading}}))}})});
  }},note:()=>{},verifySharedStorage(){events.push('storage')},phoneAccess:async()=>events.push('phone')};
 try{return{result:await connect.call(s),events}}catch(error){return{error,events}};
}
(async()=>{
 let result=await run({frames:[[],[{id:1,loading:true}],[{id:1,loading:false}]]});
 assert(!result.error);assert.equal(result.result.workbench,'actual-cdp-boundary');assert.deepEqual(result.events,['frame','frame','frame','attach','storage','phone']);
 result=await run({frames:[[{id:1,loading:false},{id:2,loading:true}],[{id:1,loading:false},{id:2,loading:false}]]});assert(!result.error);assert.equal(result.events.filter(e=>e==='frame').length,2,'all restored workbench frames must load, not just the first');
 for(const options of [{privateRuntime:false,native:true},{privateRuntime:true,native:false}]){
  result=await run({...options,frames:[]});assert(!result.error);assert.deepEqual(result.events,['attach','storage','phone'],'other release/host paths keep their existing connection');
 }
 for(const frames of [[[{id:1,loading:true}]],[[{id:1,loading:false,url:'about:blank'}]], [[]]]){
  result=await run({frames});assert.match(result.error?.message||'',/did not finish loading/);assert(!result.events.includes('attach'),'missing/loading documents cannot silently qualify debugger readiness');
 }
 result=await run({frames:[[]],failInspection:true});assert.match(result.error?.message||'',/inspector unavailable/);assert(!result.events.includes('attach'),'inspection errors never become success');
 console.log('Actual private native connection waits for loaded documents, retaining DOM/CDP and other host boundaries: PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
