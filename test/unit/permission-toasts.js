// B4: after a restart the daemon replays past events; a permission in that replay is toasted only
// if it still waits once the replay ends. Live permissions are toasted at once, as before (AC-240).
const assert=require('assert');
const {PermissionToasts}=require('../../extension/src/permission-toasts');
(async()=>{
 let live=false,refreshed=0;const shown=[],attention=new Map([['r-waits','req-2']]);
 const toasts=new PermissionToasts({live:()=>live,refresh:async()=>{refreshed++;},show:event=>shown.push(event.payload.request_id),
  pending:(run,request)=>attention.get(run)===request});
 const permission=(run,request,extra={})=>({kind:'permission',run_id:run,payload:{kind:'permission',request_id:request,tool:'Write',...extra}});
 // The replay: an answered request (its answer replayed too), one whose agent finished without an
 // answer event, one still waiting, and one the daemon allowed itself.
 toasts.onEvent(permission('r-done','req-1'));toasts.onEvent({kind:'permission_answered',run_id:'r-done',payload:{request_id:'req-1',allow:true}});
 toasts.onEvent(permission('r-finished','req-9'));
 toasts.onEvent(permission('r-waits','req-2'));
 toasts.onEvent(permission('r-auto','req-3',{auto_allowed:"Overseer's own tool"}));
 assert.deepStrictEqual(shown,[],'nothing is toasted while history replays');
 live=true;await toasts.onReplayed();
 assert.strictEqual(refreshed,1,'the waiting state is read after the replay');
 assert.deepStrictEqual(shown,['req-2'],'only the request still waiting is toasted after a restart');
 toasts.onEvent(permission('r-new','req-4'));
 assert.deepStrictEqual(shown,['req-2','req-4'],'a live permission is news: toasted at once');
 await toasts.onReplayed();assert.strictEqual(refreshed,1,'an empty replay reads nothing');
 console.log('Permission toasts: replayed answered requests stay quiet, waiting and live ones are shown PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
