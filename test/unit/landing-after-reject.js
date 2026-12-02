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
 console.log('Landing: the files to land follow a Reject at once PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
