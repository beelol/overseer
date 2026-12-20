// Handoff actors share a worktree, never the native Agent binding or its subscriptions.
const assert=require('assert'),Module=require('module');
let disposed=0,unsubscribed=0;
class Comparison {
 constructor(repo){this.repo=repo;this.disposed=0;}
 onDidChange(){return{dispose(){unsubscribed++;}};}onDidProgress(){return{dispose(){unsubscribed++;}};}
 configure(mode,target){this.mode=mode;this.target=target;}ready(){return new Promise(()=>{});}
 dispose(){this.disposed++;disposed++;}
}
const original=Module._load;
Module._load=function(name,parent,...rest){if(name==='vscode')return{Uri:{joinPath:(...parts)=>parts.join('/')}};if(name==='./comparison'&&parent.filename.endsWith('/review/panel.js'))return{Comparison,contains:()=>true};return original.call(this,name,parent,...rest);};
const {ReviewManager}=require('../../extension/branch-diff/review/panel');
const manager=Object.create(ReviewManager.prototype),received=[],channels=[];
Object.assign(manager,{context:{extensionUri:'/fixture'},host:{helpers:()=>({}),chat:(id,post)=>{const channel={id,dispose(){this.closed=true;},receive:async message=>received.push({id,message}),post};channels.push(channel);return channel;}},sessions:new Map(),sessionSubscriptions:new Map(),subscriptions:[],panels:new Map(),shells:new Map(),activities:new Map(),presentations:{get(){},dropRun(){}},editing:{receive:()=>false,close(){}}});
const repo={rootUri:{toString:()=>'/same-worktree'}},target=id=>({repo,runId:id,comparison:{base:'base'},runTitle:id});
function panel(){const value={onDidChangeViewState:()=>({dispose(){}}),onDidDispose:callback=>{value.closed=callback;},dispose(){if(!value.delayClose)value.closed();},webview:{asWebviewUri:x=>x,postMessage:async()=>true,onDidReceiveMessage:callback=>{value.receive=callback;return{dispose(){value.removed=true;}};}}};return value;}
(async()=>{
 const a=manager.sessionFor(target('predecessor')),b=manager.sessionFor(target('successor'));
 assert.notStrictEqual(a,b,'same-worktree actors need different native session identities');
 assert.equal(a.overseer.runId,'predecessor','selecting successor cannot mutate predecessor binding');
 assert.strictEqual(manager.sessionFor(target('predecessor')),a,'same actor still reuses its own comparison');
 const pa=panel(),pb=panel();await manager.attach(a,pa);await manager.attach(b,pb);
 await pa.receive({type:'agentChatAction',runId:'predecessor',message:{type:'ready'}});await pb.receive({type:'agentChatAction',runId:'successor',message:{type:'ready'}});
 for (const runId of [undefined, 'predecessor']) await pb.receive({type:'agentChatAction',runId,message:{type:'interrupt'}});
 const saved=[];
 manager.host.rememberChat=(id,state)=>saved.push([id,state.draft]);
 for (const [runId,from] of [['predecessor','predecessor'],['successor','predecessor'],['successor','successor']]) {
   await pb.receive({type:'agentChatState',runId,state:{runId:from,draft:from}});
 }
 assert.deepEqual(saved,[['successor','successor']]);
 assert.deepEqual(received.map(x=>x.id),['predecessor','successor']);
 const late=pa.receive;pa.closed();assert.equal(a.disposed,1,'closing a native Agent disposes its comparison watchers');assert.equal(manager.sessions.size,1);assert.equal(unsubscribed,2);
 await late({type:'agentChatAction',runId:'predecessor',message:{type:'interrupt'}});assert.equal(received.length,2,'disposed actor cannot receive a late command');
 assert(channels[0].closed);assert(!channels[1].closed);
 manager.releaseSession('predecessor');assert.equal(disposed,1,'repeat cleanup does not double-dispose');
 pb.closed();assert.equal(disposed,2);assert.equal(manager.sessions.size,0);assert.equal(manager.sessionSubscriptions.size,0);
 const prior=manager.sessionFor(target('restored')),old=panel();await manager.attach(prior,old);
 old.delayClose=true;manager.host.restore=async()=>target('restored');
 const replacement=panel();await manager.deserializeWebviewPanel(replacement,{repository:'/same-worktree',runId:'restored'});
 const live=manager.panelFor('restored');assert(live);assert.notStrictEqual(live.session,prior,'serializer must acquire a fresh comparison after closing the old native panel');assert.equal(prior.disposed,1);assert.equal(live.session.disposed,0);
 old.closed();assert.strictEqual(manager.panelFor('restored').panel,replacement,'delayed old disposal cannot detach the replacement');assert.equal(live.session.disposed,0);
 replacement.closed();assert.equal(manager.sessions.size,0);assert.equal(manager.sessionSubscriptions.size,0);
 console.log('Same-worktree Agent identity, command binding and bounded native comparison cleanup PASS');
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{Module._load=original;});
