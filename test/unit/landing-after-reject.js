// B6: a Reject in the review changes the files that would land while the agent's status does not.
// The chat's "N files to land" follows at once, and agrees with the merge dialog's plan.
const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{workspace:{isTrusted:true},window:{}}:load.call(this,name,...args);};
const {Landing}=require('../../extension/src/landing');Module._load=load;
const settle=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
 let files=['CHANGELOG.md','README.md','src/auth/session-refresh-coordinator.ts'],asked=0;
 const client=Object.assign(new EventEmitter(),{connected:true,request:async(method)=>{assert.equal(method,'workspace.merge_plan');asked++;return{ok:true,target:'main',files:[...files],remote:null};}});
 const run={id:'r-1',workspace_id:'w-1',status:'completed',ended_ms:5,task_id:'t-1'};
 const model={state:{turns:{},landings:{}},run:id=>id===run.id?run:undefined,rootRun:r=>r,workspace:id=>id==='w-1'?{id,kind:'worktree'}:undefined};
 const landing=new Landing(client,model,{log(){}});const changed=[];landing.onDidChange(id=>changed.push(id));
 landing.summary('r-1');await settle();
 assert.strictEqual(landing.summary('r-1').files,3,'three files to land before the Reject');
 // The owner rejects README.md's only hunk: the daemon restores it and says so.
 files=files.filter(f=>f!=='README.md');
 client.emit('event',{kind:'review_reject',run_id:'r-1',payload:{path:'README.md'}});await settle();
 assert.strictEqual(landing.summary('r-1').files,2,'the chat counts the files the merge dialog lists');
 assert(changed.includes('r-1'),'the chat and the review are told to redraw');
 assert.strictEqual(asked,2,'one fresh plan per Reject');
 client.emit('event',{kind:'review_mark',run_id:'r-1',payload:{reviewed:true}});await settle();
 assert.strictEqual(asked,2,'an Accept (a mark) changes no files and fetches nothing');
 // A newer read after a Reject can finish before an obsolete one for the very same run.
 const reads=[];
 client.request=()=>new Promise((resolve,reject)=>reads.push({resolve,reject}));
 const plan=paths=>({ok:true,target:'main',files:paths,remote:null});
 const beforeReject=landing.refresh(run.id,{force:true});
 client.emit('event',{kind:'review_reject',run_id:run.id});
 reads[1].resolve(plan(['contacts.js']));await settle();
 reads[0].resolve(plan(['contacts.js','obsolete.js']));await beforeReject;
 assert.equal(landing.summary(run.id).files,1,'a late response cannot put a rejected file back in the count');

 const beforeTurn=landing.refresh(run.id,{force:true});
 run.ended_ms++;
 assert.equal(landing.summary(run.id).canMerge,false,'the new turn never offers the old merge plan');
 assert.equal(reads.length,4,'a new completion starts its own read');
 reads[3].resolve(plan(['contacts.js','company.js']));await settle();
 reads[2].reject(new Error('old read failed'));await beforeTurn;
 assert.equal(landing.summary(run.id).files,2,'an obsolete error cannot roll back the latest result');
 assert.equal(landing.hasWork(run.id),true);
 model.workspace=id=>({id,kind:'worktree',removed_ms:9});
 assert.equal(landing.hasWork(run.id),false);
 assert.equal(landing.summary(run.id).canMerge,false,'a removed worktree offers no merge');
 console.log('Landing: the files to land follow a Reject at once PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
