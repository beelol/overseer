// Actual Mods.open lifecycle; native column/HTML APIs are the fixture boundary.
const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const created=[],revealed=[];const vscode={ViewColumn:{Active:-1},Uri:{joinPath:()=>({})},workspace:{},window:{createWebviewPanel(type,title,column){const panel={viewColumn:column,webview:{onDidReceiveMessage(){}},onDidDispose(){},reveal(...args){revealed.push(args);}};created.push({type,title,column,panel});return panel;}}};
const load=Module._load;Module._load=function(name,parent,...args){if(name==='vscode')return vscode;if(parent?.filename.endsWith('/src/mods.js')&&name==='./webview-html')return{page:()=>'<main id="mods"></main>',localRoots:()=>[]};return load.call(this,name,parent,...args);};let ModsPanel;try{({ModsPanel}=require('../../extension/src/mods'));}finally{Module._load=load;}
function make(openColumn){const client=new EventEmitter();const h=new ModsPanel({context:{subscriptions:[],extensionUri:{}},client,model:{},openColumn});h.refresh=async()=>{};return h;}
(async()=>{
 const primary={actor:'independent-primary',draft:'keep primary',scroll:417,column:2},before={...primary};let calls=0;
 const h=make(async()=>{calls++;return 1;});await h.open();assert.equal(created[0].column,1,'Mods belongs in inspection, not the active primary column');assert.equal(calls,1);assert.deepStrictEqual(primary,before);
 h.panel.viewColumn=5;await h.open();assert.equal(calls,1,'existing detached Mods placement is retained');assert.equal(created.length,1);assert.deepStrictEqual(revealed.at(-1),[]);
 const standalone=make();await standalone.open();assert.equal(created.at(-1).column,-1,'callers without a workspace resolver retain existing placement behavior');
 const beforeFailure=created.length;for(const column of [undefined,0,-1])await assert.rejects(()=>make(async()=>column).open(),/inspection area is unavailable/);assert.equal(created.length,beforeFailure);
 const failed=make(async()=>{throw Error('layout unavailable');});await assert.rejects(()=>failed.open(),/layout unavailable/);assert.equal(created.length,beforeFailure,'layout failure must not open over primary');
 let finish;const gate=new Promise(resolve=>finish=resolve),concurrent=make(()=>gate),one=concurrent.open(),two=concurrent.open();finish(1);await Promise.all([one,two]);assert.equal(created.length,beforeFailure+1,'concurrent commands create only one Mods pane');assert.deepStrictEqual(primary,before);
 console.log('actual Mods.open uses inspection column and preserves existing/detached pane and primary state: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
