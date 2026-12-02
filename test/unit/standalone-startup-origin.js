// Execute the driver's actual primary closure with real customscheme src/renderer-origin shapes.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const {primaryOrigins}=require('../standalone/startup-support');
const source=fs.readFileSync(process.env.OVERSEER_STARTUP_IMPLEMENTATION||path.join(__dirname,'../standalone/scenario-startup.js'),'utf8');
const start=source.indexOf(' const primary=async'),end=source.indexOf('\n const home=',start);assert(start>=0&&end>start);
const origin='vscode-webview://4d625e36-3ca6-407f-8aa6-0a7022fccf29';
let frames=[{src:origin+'/index.html?id=fixture',visible:true}];
const context=vm.createContext({URL,JSON,primaryOrigins,outer:async()=>frames,cdp:{webview:async expression=>expression}});
vm.runInContext(source.slice(start,end)+';globalThis.primary=primary;',context);
const evaluate=(expression,owner)=>vm.runInNewContext(expression,{document:{body:{dataset:{gridOnly:'',ready:'1',standaloneOwner:owner}}},location:{origin}});
(async()=>{
 assert.strictEqual(evaluate(await context.primary()),true,'actual visible editor webview origin must match instead of opaque Node null');
 const expectedOwner='a'.repeat(24),foreignOwner='b'.repeat(24);
 assert.strictEqual(evaluate(await context.primary(true,expectedOwner),foreignOwner),false,'a retained primary from another native owner cannot satisfy new-window home even at the same origin');
 assert.strictEqual(evaluate(await context.primary(true,expectedOwner),expectedOwner),true,'the observed new window owner can satisfy its home proof');
 frames=[{src:origin+'/index.html',visible:false}];assert.strictEqual(evaluate(await context.primary()),false,'a hidden retained primary cannot satisfy home');assert.strictEqual(evaluate(await context.primary(false)),true,'existing hidden owned primary remains a scoped command entrance');
 assert.deepStrictEqual(primaryOrigins([{src:'https://foreign.example/index.html',visible:true},{src:'not a url',visible:true},{src:'vscode-webview://user:password@fake/index.html',visible:true}]),[]);
 console.log('actual startup primary maps customscheme origin and refuses hidden/foreign frames: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
