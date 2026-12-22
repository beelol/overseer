// Adapts the real Agent renderer to one grid tile. Every message stays bound to this host-owned tile.
const { randomBytes } = require('crypto');
const { EventEmitter } = require('events');
const json = value => JSON.stringify(value).replace(/</g,'\\u003c');
function bridge(config) {
  let state = config.state || {};
  const send = value => parent.postMessage({agentSurface:config.id,key:config.key,...value},'*');
  window.__overseerSurfaceState = () => state;
  window.acquireVsCodeApi = () => ({getState:()=>state,setState:value=>{state=value;send({state:value});},postMessage:message=>{if(message?.type==='ready')ready();send({message});}});
  let hostClasses = new Set(), hostTokens = new Map();
  function theme() {
    const source=parent.document.body, styles=parent.getComputedStyle(source), tokens=new Map();
    // Finish computed-style reads before touching a child: interleaving them forces repeated
    // style resolution across the grid. Unchanged notifications must not restyle every Agent.
    for(let i=0;i<styles.length;i++){const key=styles[i];if(key.startsWith('--vscode-')||key.startsWith('--ov-')) tokens.set(key,styles.getPropertyValue(key));}
    const classes=new Set(source.classList), target=document.documentElement.style;
    for(const name of hostClasses) if(!classes.has(name)) document.body.classList.remove(name);
    for(const name of classes) if(!document.body.classList.contains(name)) document.body.classList.add(name);
    hostClasses=classes;
    for(const key of hostTokens.keys()) if(!tokens.has(key)) target.removeProperty(key);
    for(const [key,value] of tokens) if(hostTokens.get(key)!==value) target.setProperty(key,value);
    hostTokens=tokens;
    for(const key of ['vscodeThemeKind','vscodeThemeName','vscodeThemeId']) if(source.dataset[key]&&document.body.dataset[key]!==source.dataset[key]) document.body.dataset[key]=source.dataset[key];
  }
  let initialized=false;
  function ready(){if(initialized)return;initialized=true;theme();const observer=new MutationObserver(theme);observer.observe(parent.document.body,{attributes:true,attributeFilter:['class','style','data-vscode-theme-kind','data-vscode-theme-name','data-vscode-theme-id']});addEventListener('pagehide',()=>observer.disconnect(),{once:true});send({frameReady:true});}
  addEventListener('DOMContentLoaded',ready,{once:true});
  addEventListener('message',event=>{if(event.source!==parent||event.data?.key!==config.key)return;if(event.data.message)dispatchEvent(new MessageEvent('message',{data:event.data.message}));});
}
class SurfacePanel {
  constructor(parent,id,getState=()=>({}),mountId) {
    this.mountId=mountId;
    this.parent=parent;this.id=id;this.key=randomBytes(18).toString('hex');this.getState=getState;this.events=new EventEmitter();this.disposed=false;this.ready=new Promise(resolve=>{this.resolveReady=resolve;});
    this.webview={cspSource:parent.webview.cspSource,asWebviewUri:uri=>parent.webview.asWebviewUri(uri),postMessage:message=>this.post('agentSurfaceData',{message}),onDidReceiveMessage:listener=>this.listen('message',listener)};
    Object.defineProperty(this.webview,'html',{set:html=>{
      const nonce=/script-src 'nonce-([^']+)'/.exec(html)?.[1];
      const parentNonce=/script-src 'nonce-([^']+)'/.exec(parent.webview.html||'')?.[1] || nonce;
      if(!nonce)throw Error('Agent surface has no script nonce.');
      html=html.split(nonce).join(parentNonce);
      const script=`<script nonce="${parentNonce}">(${bridge.toString()})(${json({id:this.id,key:this.key,state:this.getState()})});</script>`;
      this.post('agentSurfaceHTML',{html:html.replace('<title>',script+'<title>').replace('<body ', '<body data-embedded="true" ')});
    }});
  }
  get visible(){return !this.disposed&&this.parent.visible;}
  get active(){return !this.disposed&&this.parent.active;}
  listen(name,listener){this.events.on(name,listener);return{dispose:()=>this.events.off(name,listener)};}
  onDidDispose(listener){return this.listen('dispose',listener);}
  onDidChangeViewState(listener){return this.listen('view',listener);}
  reveal(){} // Opening a full Agent pane is an explicit grid header action.
  post(type,values){if(this.disposed)return Promise.resolve(false);return Promise.resolve(this.parent.webview.postMessage({type,runId:this.id,mountId:this.mountId,key:this.key,...values}));}
  async receive(value){if(this.disposed||value?.key!==this.key)return;if(value.message?.type==='ready'){this.loaded=true;this.resolveReady(true);}for(const listener of this.events.listeners('message'))await listener(value.message);}
  dispose(){if(this.disposed)return;this.disposed=true;this.resolveReady(false);this.events.emit('dispose');this.events.removeAllListeners();}
}
module.exports={SurfacePanel};
