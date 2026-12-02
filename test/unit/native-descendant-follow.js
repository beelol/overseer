// Real host routing: a native descendant and its root both receive its observed activity.
const assert=require('assert'),Module=require('module'),fs=require('fs'),path=require('path');const load=Module._load;Module._load=function(n,...a){return n==='vscode'?{}:load.call(this,n,...a)};
const {Review}=require('../../extension/src/review');Module._load=load;
(async()=>{
 for(const embedded of [false,true]){
  const root={id:'root'},run={id:'grand',parent_run_id:'child',workspace_id:'w',title:'Native grandchild'},calls=[];
  const r=Object.assign(Object.create(Review.prototype),{embedded,model:{run:()=>run,rootRun:()=>root,workspace:()=>({path:'/fixture'})},followAgent:(id,value)=>calls.push({id,...value}),manager:{panelFor:()=>({})}});
  r.onRead({run_id:'grand',kind:'tool',payload:{name:'read',summary:JSON.stringify({filePath:'/fixture/a.txt',offset:88})}});
  assert.deepEqual(calls.map(x=>x.id),['root','grand'],'native and embedded Follow both receive exact descendant reads');assert(calls.every(x=>x.path==='a.txt'&&x.line===88));
  calls.length=0;r.onRead({run_id:'grand',payload:{name:'read',summary:JSON.stringify({filePath:'../escape'})}});assert.equal(calls.length,0,'outside-worktree reads never reveal');
  await r.onEvent({run_id:'grand',kind:'tool_result',payload:{id:'late-read',name:'read',status:'completed',input:{filePath:'/fixture/a.txt',offset:88}}});
  assert.deepEqual(calls.map(x=>x.id),['root','grand'],'completed read input arriving after tool start still reaches exact native actor');
  calls.length=0;await r.onEvent({run_id:'grand',kind:'tool_result',payload:{name:'read',status:'error',input:{filePath:'/fixture/a.txt'}}});assert.equal(calls.length,0,'failed read is not reported as a completed read');

  Object.assign(r,{observed:new Map([['/fixture/b.txt','old\n']]),observing:new Map(),lastReveal:new Map(),followNotes:new Map(),follow:new Map(),readText:async()=> 'new\n',remember:(f,t)=>r.observed.set(f,t)});
  await r.onEvent({run_id:'grand',kind:'file_activity',confidence:'reported',payload:{paths:['b.txt']}});
  assert.deepEqual(calls.map(x=>x.id),['root','grand'],'native and embedded Follow both receive exact descendant writes');assert(calls.every(x=>x.path==='b.txt'&&/native child Native grandchild/.test(x.attribution)));
 }
 const base=fs.mkdtempSync('/private/tmp/ovs-native-follow-path-');
 try{
  const work=path.join(base,'work');fs.mkdirSync(work);fs.writeFileSync(path.join(base,'outside'),'outside sentinel');fs.writeFileSync(path.join(work,'inside'),'inside sentinel');fs.symlinkSync('../outside',path.join(work,'escape'));fs.symlinkSync('inside',path.join(work,'safe-link'));
  const posts=[],session={repo:{rootUri:{fsPath:work}},display:{entries:[]}};
  const r=Object.assign(Object.create(Review.prototype),{followSeq:0,followLatest:new Map(),model:{run:()=>({})},manager:{panelFor:()=>({session}),postFollow:(_,v)=>posts.push(v)}});
  await r.showFollow('grand',{path:'escape'});assert.equal(posts.at(-1).text,undefined,'Follow must not read symlinks outside the worktree');assert.match(posts.at(-1).problem,/outside/);
  await r.showFollow('grand',{path:'safe-link'});assert.equal(posts.at(-1).text,'inside sentinel','inside-worktree symlinks keep working');
 }finally{fs.rmSync(base,{recursive:true})}
 console.log('Native/embedded exact descendant read+edit Follow, root attribution and path refusal PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
