// Inspect the actual key method's CDP messages; no UI, DOM selection setter or process launch.
const assert=require('assert'),fs=require('fs'),vm=require('vm'),path=require('path');
const source=fs.readFileSync(path.join(__dirname,'../ui/cdp.js'),'utf8');
function driver(platform){
 const module={exports:{}};vm.runInNewContext(source,{require,module,process:{platform},setTimeout:fn=>{fn();return 0;},clearTimeout(){}},{filename:'actual-cdp.js'});
 const cdp=Object.create(module.exports.Cdp.prototype),events=[];cdp.workbench='actual-workbench';cdp.renderedInput=async()=>{};
 cdp.call=async(method,params,session)=>{events.push(JSON.parse(JSON.stringify({method,params,session})));};return{cdp,events};
}
(async()=>{
 for(const platform of ['darwin','win32','linux']){
  const {cdp,events}=driver(platform);await cdp.key('a',{meta:true});
  assert.equal(events.length,2,'shortcut dispatches one real keydown and keyup');
  assert.deepEqual(events.map(e=>e.params.type),['rawKeyDown','keyUp']);
  for(const event of events){assert.equal(event.method,'Input.dispatchKeyEvent');assert.equal(event.session,'actual-workbench');assert.equal(event.params.windowsVirtualKeyCode,65);assert.equal(event.params.key,'a');assert.equal(event.params.code,'KeyA');assert.equal(event.params.modifiers,4);assert(!('nativeVirtualKeyCode' in event.params),'no invented platform-native key code');}
  if(platform==='darwin')assert.deepEqual(events[0].params.commands,['selectAll'],'Mac trusted keydown carries Chromium editing action');else assert(!('commands' in events[0].params));
  assert(!('commands' in events[1].params),'editing action is not dispatched twice on keyup');
 }
 for(const [key,modifiers] of [['a',{}],['a',{ctrl:true}],['a',{meta:true,shift:true}],['a',{meta:true,ctrl:true}],['a',{meta:true,alt:true}],['p',{meta:true,shift:true}]]){
  const {cdp,events}=driver('darwin');await cdp.key(key,modifiers);assert(events.every(e=>!('commands' in e.params)),'only unmodified Meta+KeyA receives selectAll');assert(events.every(e=>!('nativeVirtualKeyCode' in e.params)));
 }
 console.log('PASS actual CDP key dispatch uses Mac selectAll exactly once and never invents native key codes');
})().catch(e=>{console.error(e);process.exitCode=1;});
