// Executes the registered product handlers with deferred view operations, not a duplicate queue.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const text=fs.readFileSync(require('path').join(__dirname,'../../extension/src/extension.js'),'utf8');
const handler=id=>{const start=text.search(new RegExp(`vscode\\.commands\\.registerCommand\\('${id.replace(/\./g,'\\.')}', guard\\(async (\\(\\)|\\w+) => \\{`));assert(start>=0,id);const end=text.indexOf('\n    }))',start);assert(end>start,id);return text.slice(start,end+'\n    }))'.length)};
const queue=text.match(/  function queueViewChange\(operation\) \{[\s\S]*?\n  \}/)?.[0]||'';
const tick=()=>new Promise(r=>setImmediate(r));
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}};
function setup({talk,grid,prior=Promise.resolve()}){
 const callbacks={},events=[];let active;
 const context={standaloneWindows:{roles:new Set(),gridInMain:()=>false,gridClosed:()=>false},selectionOperation:prior,viewRequests:0,ownerMovedAt:0,holdFocus(){},say(){},vscode:{ViewColumn:{One:1,Beside:2},commands:{registerCommand:(id,fn)=>callbacks[id]=fn}},guard:fn=>fn,overseerWindow:{active:true},backToOverseer:async()=>{events.push('talk-start');await talk?.();active='primary';events.push('talk-done')},arrangement:{placeGrid:async()=>{events.push('grid-start');await grid?.();active='grid';events.push('grid-done');return{active:true,viewColumn:2,reveal(){}}}},center:{setMode(){},askOverseer:async()=>{},panel:{webview:{postMessage(){}}}},agentGrid:{panel:{viewColumn:2},setMode(){}}};
 vm.runInNewContext(queue+'\n'+handler('overseer.talk')+';\n'+handler('overseer.toggleGrid'),context);
 return{callbacks,events,active:()=>active};
}
(async()=>{
 let wait=gate(),s=setup({talk:()=>wait.promise}),first=s.callbacks['overseer.talk']();await tick();let last=s.callbacks['overseer.toggleGrid']();await tick();assert(!s.events.includes('grid-start'),'a later grid intent waits for the earlier Talk layout operation');wait.resolve();await Promise.all([first,last]);assert.equal(s.active(),'grid');
 wait=gate();s=setup({grid:()=>wait.promise});first=s.callbacks['overseer.toggleGrid']();await tick();last=s.callbacks['overseer.talk']();await tick();assert(!s.events.includes('talk-start'),'Talk also waits for an earlier grid opening');wait.resolve();await Promise.all([first,last]);assert.equal(s.active(),'primary');
 wait=gate();s=setup({prior:wait.promise});last=s.callbacks['overseer.toggleGrid']();await tick();assert.deepEqual(s.events,[],'pending Agent selection finishes before subsequent grid navigation');wait.resolve();await last;assert.equal(s.active(),'grid');
 s=setup({talk:async()=>{throw Error('earlier navigation failed')}});first=s.callbacks['overseer.talk']();const caught=first.catch(()=>{});last=s.callbacks['overseer.toggleGrid']();await Promise.all([caught,last]);assert.equal(s.active(),'grid','a failed earlier operation does not poison later navigation');
 console.log('Actual Talk/grid handlers preserve invocation order, prior Agent work and failure recovery PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
