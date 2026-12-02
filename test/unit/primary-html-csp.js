// Render the actual primary Overseer HTML: every executable script carries the page's one nonce,
// and the Content-Security-Policy allows scripts by that nonce only.
const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const uri=value=>({toString:()=>value}),vscode={Uri:{joinPath:(base,...parts)=>uri(base.toString()+'/'+parts.join('/'))},commands:{executeCommand:async()=>{}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};const{CommandCenter}=require('../../extension/src/command-center');Module._load=load;
const center=Object.assign(Object.create(CommandCenter.prototype),{context:{extensionUri:uri('file:///fixture/extension'),workspaceState:{update(){}}},client:new EventEmitter(),model:{},handlers:{},gridOnly:false});
const panel={webview:{cspSource:'vscode-webview://owned',asWebviewUri:value=>value,onDidReceiveMessage(){},postMessage(){}},onDidDispose(){},onDidChangeViewState(){}};
center.attach(panel);assert.equal(panel.title,'Overseer');const dom=new JSDOM(panel.webview.html,{runScripts:'outside-only'});
try{const scripts=[...dom.window.document.scripts];assert(scripts.length>0);const nonce=scripts[0].getAttribute('nonce');assert(nonce&&scripts.every(s=>s.getAttribute('nonce')===nonce));const csp=dom.window.document.querySelector('meta[http-equiv="Content-Security-Policy"]').content;assert(csp.includes("script-src 'nonce-"+nonce+"'"));assert(!/script-src[^;]*'unsafe-inline'/.test(csp),'no inline script runs without the nonce');}finally{dom.window.close();center.chatFeed.dispose();center.gridFeed.dispose();}
console.log('PASS the primary Overseer page runs only scripts under its one nonce CSP');
