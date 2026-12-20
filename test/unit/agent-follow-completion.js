const assert = require('assert/strict'), Module = require('module');
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { Review } = require('../../extension/src/review'); Module._load = load;
(async () => {
  const review = Object.create(Review.prototype), shown = [], published = [];
  const parent = {id:'parent', workspace_id:'w', title:'Parent'}, child = {id:'child', workspace_id:'w', title:'Child'};
  const sessions = new Map(['parent','child'].map(id => [id, {followShown:{runId:id,path:'before.txt',source:'agent'}}]));
  Object.assign(review, {followDwellMs:0, lastFile:new Map(), head:{modeFor:()=> 'follow'}, log(){},
    manager:{panelFor:id=>sessions.has(id)?{session:sessions.get(id)}:undefined,postOverseer(){},postFollow:(id,value)=>published.push({id,value})},
    model:{run:id=>id==='child'?child:id==='parent'?parent:undefined,rootRun:()=>parent,workspace:id=>id==='w'?{path:'/private/tmp/completion-fixture'}:undefined},
    showFollow:async(id,value)=>shown.push({id,value})});
  const completed = (overrides={}) => ({kind:'tool_result',run_id:'child',payload:{status:'completed',name:'Write',input:{file_path:'/private/tmp/completion-fixture/changed.txt'},...overrides}});
  await review.onEvent(completed());
  assert.deepEqual(shown.map(x=>[x.id,x.value.path]),[['parent','changed.txt'],['child','changed.txt']]);
  assert(shown.every(x=>x.value.attribution.includes('Child')),'native child identity stays explicit');
  const count=shown.length;
  for(const payload of [{status:'running'},{status:'failed'},{is_error:true},{name:'Bash'}, {input:{file_path:'/private/tmp/outside.txt'}},{input:{file_path:'../outside.txt'}},{input:{}}]) await review.onEvent(completed(payload));
  assert.equal(shown.length,count,'failed/unsupported/outside completions cannot change Follow');
  review.lastFile.set('child',{path:'changed.txt',line:280});
  await review.onEvent(completed({name:'Edit'}));assert.equal(shown.at(-1).value.line,280,'completion retains known reported line');
  sessions.get('child').followShown={runId:'child',path:'changed.txt',line:19,source:'user'};
  await review.onEvent(completed());assert.equal(shown.at(-1).value.source,'user');assert.equal(shown.at(-1).value.line,19);assert.equal(shown.at(-1).value.refresh,true,'manual reading does not jump');
  sessions.get('child').followShown={runId:'child',path:'before.txt',line:7,source:'agent',paused:true};
  await review.onEvent(completed());assert.equal(shown.at(-1).value.path,'before.txt');assert.equal(shown.at(-1).value.paused,true);
  review.head.modeFor=()=> 'audit';const before=shown.length;
  await review.onEvent(completed());assert.equal(shown.length,before,'Audit remains selected');
  review.head.modeFor=()=> 'diffs';await review.onEvent(completed());assert.equal(shown.length,before,'manual Diffs remains selected');
  review.head.modeFor=()=> 'follow';sessions.get('child').followShown=undefined;
  review.announcedFiles=new Map([['parent',{runId:'another-child',path:'new.txt'}],['child',{runId:'child',path:'changed.txt'}]]);
  await review.onEvent(completed());assert.equal(shown.length,before+1);assert.equal(shown.at(-1).id,'child','old child completion cannot replace newer sibling activity in the parent');
  review.announcedFiles.set('child',{runId:'child',path:'newer.txt'});await review.onEvent(completed());assert.equal(shown.length,before+1,'old-file completion cannot supersede a newer announced file');
  review.announcedFiles.clear();review.onRead=()=>{};
  // Actual saved Claude wire shape: only the announcement has name/summary,
  // started has input, and completion contains just ID/status/result.
  const actualComplete={kind:'tool_result',run_id:'child',payload:{id:'actual-write',status:'completed'}};
  await review.onEvent({kind:'tool',run_id:'child',payload:{id:'actual-write',name:'Write',summary:'truncated'}});
  await review.onEvent({kind:'tool_result',run_id:'child',payload:{id:'actual-write',status:'started',input:{file_path:'/private/tmp/completion-fixture/changed.txt'}}});
  const observed=shown.length;await review.onEvent({...actualComplete,run_id:'parent'});assert.equal(shown.length,observed,'another actor cannot consume the tool identity');
  await review.onEvent(actualComplete);assert.equal(shown.length,observed+2);assert.equal(review.followEditTools.size,0,'terminal completion consumes its bounded metadata');
  await review.onEvent(actualComplete);assert.equal(shown.length,observed+2,'duplicate metadata-free completion cannot refresh twice');
  for(let i=0;i<300;i++)await review.onEvent({kind:'tool',run_id:'child',payload:{id:'bounded-'+i,name:'Write',summary:'{"file_path":"changed.txt"}'}});
  assert.equal(review.followEditTools.size,256,'missing completions cannot accumulate unbounded tool state');
  // An edit announcement can arrive before approval. The first read sees
  // the old text, then the completed write must wake it without a timer tick.
  const file = 'changed.txt';
  const abs = require('node:path').join(review.model.workspace('w').path, file);
  const old = 'first\nsecond\n';
  let content = old, reads = 0;
  Object.assign(review, { observed: new Map([[abs, old]]), lastReveal: new Map(),
    followNotes: new Map(), follow: new Map(), readText: async () => { reads++; return content; } });
  const announced = review.onEvent({kind:'file_activity',run_id:'child',payload:{paths:[file]}});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  await review.onEvent(completed({is_error:true}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1, 'a failed tool did not wake the read');
  content = 'first\nchanged\n';
  const prior = shown.length;
  await review.onEvent(completed());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2, 'completed write wakes the pending read immediately');
  await announced;
  assert.deepEqual(shown.slice(prior).map(x => [x.id, x.value.line]), [['parent',2],['child',2]]);
  assert.equal(review.activityPending.size, 0);
  console.log('Successful exact-file completions refresh Follow without polling or changing authority/manual intent PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
