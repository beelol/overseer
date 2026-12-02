// The actual helper samples fresh page coordinates across a real-frame paint boundary.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../ui/harness'),'utf8');const start=source.indexOf('  async webviewPoint(frame, selector'),end=source.indexOf('\n  async webviewPointOnce',start);
async function run(points,moving=false,options){let now=0,samples=0,frames=0;
 const method=vm.runInNewContext('({'+source.slice(start,end)+'}).webviewPoint',{Date:{now:()=>now},delay:()=>{throw Error('fixed delay is forbidden')}});
 const frame={eval:expression=>vm.runInNewContext(expression,{requestAnimationFrame:fn=>{frames++;now+=16;queueMicrotask(fn);}})};
 const fixture={webviewPointOnce:async(_frame,selector,once)=>{assert.equal(_frame,frame);assert.equal(selector,'#target');assert.equal(once.hit,!!options?.hit);const p=moving?{x:++samples*2,y:20}:points[Math.min(samples++,points.length-1)];if(p instanceof Error)throw p;return p;}};
 let result,error;try{result=await method.call(fixture,frame,'#target',...(options?[options]:[]));}catch(e){error=e;}
 return{result,error,samples,frames,now};
}
(async()=>{
 const stable=await run([{x:10,y:20},{x:10,y:20}]);assert(!stable.error);assert.equal(stable.frames,2);assert.equal(stable.samples,2);assert.equal(stable.now,32);
 const resized=await run([{x:10,y:20},{x:50,y:40},{x:50,y:40}]);assert.equal(resized.result.x,50);assert.equal(resized.frames,4);assert.equal(resized.samples,3,'moving targets require another fresh coordinate sample');
 const replaced=await run([{x:10,y:20},Error('element not found #target'),{x:50,y:40},{x:50,y:40}]);assert(!replaced.error);assert.equal(replaced.samples,4);assert.equal(replaced.result.x,50,'replacement must supply two fresh attached positions');
 const absent=await run([Error('element not found #target')]);assert.match(absent.error.message,/did not stop moving/);assert(absent.now>=1440&&absent.now<=1472,'permanent absence keeps original bound');assert(!absent.result);
 const broken=await run([Error('unrelated frame failure')]);assert.match(broken.error.message,/unrelated frame failure/);assert.equal(broken.samples,1);assert.equal(broken.frames,0,'unrelated failures are not swallowed');
 const unsettled=await run([],true);assert.match(unsettled.error.message,/did not stop moving/);assert(unsettled.now>=1440&&unsettled.now<=1472,'preserve original1440ms observation budget');assert(!unsettled.result,'never return the last unstable coordinate');
 // With hit, a point covered by something else is not ready (null), and the caller's longer budget applies.
 const covered=await run([null,null,{x:10,y:60},{x:10,y:60}],false,{hit:5000});assert(!covered.error);assert.equal(covered.result.y,60);assert.equal(covered.samples,4,'a covered point needs two fresh hit samples');
 const neverHit=await run([null],false,{hit:5000});assert.match(neverHit.error.message,/did not stop moving/);assert(neverHit.now>=5000&&neverHit.now<=5032,'hit waits its own budget');
 console.log('Actual webview pointer readiness waits for painted fresh geometry, preserves1440ms budget and fails closed while moving PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
