const assert=require('assert'),Module=require('module');
const { EventEmitter } = require('events');
const created=[],load=Module._load;let active=0,maxActive=0;
class Panel {constructor(parent,id){this.parent=parent;this.id=id;this.key=id+'key';this.disposed=false;this.ready=Promise.resolve(true);created.push(this);}dispose(){this.disposed=true;}async receive(v){if(v.key===this.key&&!this.disposed)this.last=v.message;}post(){}}
class Review {constructor(){this.viewAt=new Map();this.manager={sessions:new Map(),panelFor:()=>undefined,postOverseer(){},releaseSession(id){const session=this.sessions.get(id);session?.dispose();this.sessions.delete(id);}};}async open(id,{panel}){active++;maxActive=Math.max(maxActive,active);await new Promise(r=>setImmediate(r));active--;if(!panel.disposed)this.manager.sessions.set(id,{dispose(){this.disposed=true;}});}}
Module._load=function(name,...rest){if(name==='vscode')return{};if(name==='./review')return{Review};if(name==='./agent-surface-panel')return{SurfacePanel:Panel};if(name==='./output-panel')return{OutputPanels:class{}};return load.call(this,name,...rest);};
const{AgentGridSurfaces}=require('../../extension/src/agent-grid-surfaces');Module._load=load;
(async()=>{
 const state=new Map(),context={workspaceState:{get:(k,d)=>state.get(k)||d,update:(k,v)=>state.set(k,v)}};
 const model={run:id=>id==='missing'?undefined:{id},state:{overseer:{run_id:'own'}}};const client=new EventEmitter();client.connected=true;const grid=new AgentGridSurfaces(context,client,model,{},()=>{});const publications=[],parent={visible:true,webview:{postMessage:async message=>publications.push(message)}};
 await grid.show(parent,Array.from({length:12},(_,i)=>'r'+i));assert.equal(grid.resources().entries,9);assert.equal(grid.resources().sessions,9);assert.equal(created.length,9);assert(maxActive<=2,'mounting more than two actual Agent renderers at once overloads resource loading');
 const first=created[0];await grid.receive({runId:'r0',key:'bad',message:{type:'land'}});assert.equal(first.last,undefined);
 await grid.show(parent,['r10']);assert.equal(grid.entries.size,1);assert(first.disposed);assert.equal(grid.review.manager.sessions.size,1);
 // A page change can release the frame before the host receives setView.
 const saved={r0:{runId:'r0',gridView:{mode:'chat',at:20}}};
 await grid.show(parent,['r0'],saved);
 assert.equal(grid.review.head.modeFor('r0'),'chat');
 assert.equal(grid.review.viewAt.get('r0'),20);
 await grid.review.head.setMode('r0','diffs');grid.review.viewAt.set('r0',30);
 await grid.show(parent,[]);await grid.show(parent,['r0'],saved);
 assert.equal(grid.review.head.modeFor('r0'),'diffs','an older frame must not override a newer host choice');
 await grid.show(parent,[]);assert.equal(publications.at(-1).value.sessions,0,'empty visible pages publish their released resources');
 const pending=grid.show(parent,['r1','r2']);grid.hide();await pending;assert.equal(grid.entries.size,0);assert.equal(grid.review.manager.sessions.size,0,'late opens cannot leave off-page sessions');
 parent.visible=false;await grid.show(parent,['r1']);assert.equal(grid.entries.size,0);
 model.state.oversight={private:{role:'overseer'}};parent.visible=true;await grid.show(parent,['own','private','missing','r3','r3']);assert.equal(grid.entries.size,1);
 const original=grid.review.open;let failed=true;grid.review.open=async (...args)=>{if(failed){failed=false;throw Error('temporarily unavailable');}return original.apply(grid.review,args);};
 await grid.show(parent,['r4']);assert(grid.entries.get('r4').failed);const key=grid.entries.get('r4').panel.key;
 await grid.retry({runId:'r4',key:'wrong'});assert(grid.entries.get('r4').failed);
 await grid.retry({runId:'r4',key});assert(!grid.entries.get('r4').failed,'explicit retry remounts a failed visible Agent without an automatic retry loop');
 const disconnected = Object.assign(Error('Connection lost'), { code: 'DAEMON_DISCONNECTED' });
 grid.review.open = async (...args) => {
   if (!client.connected) throw disconnected;
   return original.apply(grid.review,args);
 };
 client.connected = false;
 await grid.show(parent,['r8']);
 assert(grid.entries.get('r8').failed);
 client.connected = true;
 client.emit('connected');
 await grid.show(parent,['r8']);
 assert.equal(grid.resources().sessions,1,'a visible tile interrupted by disconnect remounts after reconnect');
 assert.equal(grid.resources().failed,0);
 grid.review.open = async () => { throw Error('Repository unavailable'); };
 await grid.show(parent,['r9']);
 const unavailable = grid.entries.get('r9');
 client.emit('connected');
 assert.strictEqual(grid.entries.get('r9'),unavailable,'reconnect leaves unrelated mount failures for explicit retry');
 grid.review.open = original;
 const closing=grid.show(parent,['r5','r6']);
 Object.defineProperty(parent,'webview',{configurable:true,get(){throw Error('Webview is disposed')}});
 assert.doesNotThrow(()=>grid.hide(),'a disposed native parent must not abort grid cleanup');await closing;
 assert.equal(grid.entries.size,0);assert.equal(grid.review.manager.sessions.size,0);
 const replacement={visible:true,webview:{postMessage:async message=>publications.push(message)}};
 await grid.show(replacement,['r7']);assert.equal(grid.resources().sessions,1,'closing then reopening binds a new live parent');
 replacement.webview.postMessage=()=>{throw Error('Webview is disposed')};
 assert.doesNotThrow(()=>grid.dispose(),'synchronous post failure cannot prevent disposal');assert.equal(grid.entries.size,0);assert.equal(client.listenerCount('connected'),0);
 console.log('Visible-page bound, cross-frame guard, hide/dispose and late mounting cancellation PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
