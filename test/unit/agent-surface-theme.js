// Theme propagation reads the parent once before mutating a child, and leaves stable tokens alone.
const assert=require('assert');const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const {SurfacePanel}=require('../../extension/src/agent-surface-panel');
(async()=>{
 let html;const panel=new SurfacePanel({visible:true,webview:{postMessage:async m=>{html=m.html;}}},'a');
 panel.webview.html='<head><meta content="script-src \'nonce-N\'"><title>Agent</title></head><body></body>';
 const dom=new JSDOM('<body class="vscode-dark"><iframe></iframe></body>',{runScripts:'outside-only'}),frame=dom.window.document.querySelector('iframe');
 const tokens=new Map([['--vscode-foreground','#abc'],['--ov-accent','#def'],['--unrelated','ignored']]),ops=[];
 dom.window.getComputedStyle=()=>{const keys=[...tokens.keys()];return Object.assign({length:keys.length,getPropertyValue:key=>{ops.push(['read',key]);return tokens.get(key);}},keys);};
 dom.window.postMessage=()=>{};
 const style=frame.contentDocument.documentElement.style,set=style.setProperty.bind(style),remove=style.removeProperty.bind(style);
 style.setProperty=(key,value)=>{ops.push(['write',key]);return set(key,value);};style.removeProperty=key=>{ops.push(['remove',key]);return remove(key);};
 try{
  frame.contentWindow.eval(html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]);
  frame.contentWindow.acquireVsCodeApi().postMessage({type:'ready'});
  const lastRead=ops.map(v=>v[0]).lastIndexOf('read'),firstWrite=ops.findIndex(v=>v[0]==='write');
  assert(firstWrite>lastRead,'all parent computed values are read before child style mutation');
  assert.equal(style.getPropertyValue('--vscode-foreground'),'#abc');assert.equal(style.getPropertyValue('--ov-accent'),'#def');assert.equal(style.getPropertyValue('--unrelated'),'');
  ops.length=0;dom.window.document.body.dataset.vscodeThemeName='same values';await new Promise(r=>setImmediate(r));
  assert(!ops.some(v=>v[0]==='write'),'unchanged theme tokens do not invalidate child styles again');
  frame.contentDocument.body.classList.add('nav-collapsed');tokens.set('--ov-accent','#123');tokens.delete('--vscode-foreground');
  dom.window.document.body.className='vscode-light';await new Promise(r=>setImmediate(r));
  assert.equal(style.getPropertyValue('--ov-accent'),'#123');assert.equal(style.getPropertyValue('--vscode-foreground'),'','removed parent tokens cannot leak into the next theme');
  assert(frame.contentDocument.body.classList.contains('nav-collapsed'));assert(frame.contentDocument.body.classList.contains('vscode-light'));
  console.log('Agent theme batches reads, skips unchanged writes, removes stale tokens and preserves local classes PASS');
 }finally{dom.window.close();panel.dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
