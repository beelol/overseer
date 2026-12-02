const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const load=Module._load;Module._load=function(name,...rest){return name==='vscode'?{workspace:{getConfiguration:()=>({get:(_k,d)=>d}),onDidGrantWorkspaceTrust:()=>({dispose(){}})}}:load.call(this,name,...rest)};
const{CommandCenter}=require('../../extension/src/command-center');Module._load=load;
(async()=>{
 const worker={id:'worker',task_id:'worker-task',title:'Real Swarm worker',created_ms:1,swarm_membership:{role:'worker',job_id:'j1',run_id:'swarm'}};
 const privateRun={id:'private',task_id:'private-task',title:'Private orchestration',created_ms:1};
 const state={tasks:[],runs:[],profiles:[],workspaces:[],overseer:{},oversight:{}};
 const model={state,all:{...state,tasks:[{id:'worker-task'},{id:'private-task'}],runs:[worker,privateRun]},hidden:new Set(['private-task']),onDidChange(){},run:id=>[worker,privateRun].find(r=>r.id===id)};
 const messages=[],grid=new CommandCenter({subscriptions:[]},model,{gridOnly:true,client:new EventEmitter(),launcher:{accounts:()=>[]},attention:()=>[],selected:()=>undefined,pinned:()=>[],archived:()=>[]});
 grid.panel={webview:{postMessage:async value=>messages.push(value)}};
 await grid.push();const shown=messages.find(m=>m.type==='state').state;
 assert.deepEqual(shown.runs.map(r=>r.id),['worker'],'the independent grid includes actual Swarm agents hidden from ordinary sidebar lists, but never private orchestration');
 assert.equal(shown.runs[0].swarm_membership.job_id,'j1');
 model.loaded=false;await grid.push();assert.strictEqual(messages.at(-1).state.loaded,false,'host marks a placeholder roster as unloaded');
 model.loaded=true;await grid.push();assert.strictEqual(messages.at(-1).state.loaded,true,'successful snapshot readiness reaches the actual grid');
 console.log('Grid includes real Swarm members without exposing private orchestration PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
