// Swarm summaries share the Agents tree without eagerly loading a large job backlog.
const assert = require('assert');
const path = require('path');
const Module = require('module');

class EventEmitter {
  constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return { dispose() {} }; }; }
  fire() { for (const fn of this.listeners) fn(); }
}
class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
class ThemeIcon { constructor(id) { this.id = id; } }
class ThemeColor { constructor(id) { this.id = id; } }
// Swarm is behind `overseer.experimental.swarm` (AC-204); these checks run with it on.
const settings = { 'experimental.swarm': true };
const vscode = { EventEmitter, TreeItem, ThemeIcon, ThemeColor,
  workspace: { getConfiguration: () => ({ get: (key, fallback) => key in settings ? settings[key] : fallback }) },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: value => value, joinPath: (...parts) => ({ parts }) },
  MarkdownString: class { constructor(value) { this.value = value; } } };
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { Model, AgentsProvider } = require(path.resolve(__dirname, '../../extension/src/views.js'));
Module._load = originalLoad;

(async () => {
  const root = { id: 'worker', task_id: 'work', title: 'Exact worker', status: 'running', harness: 'generic', created_ms: 1,
    swarm_membership: { role: 'worker', run_id: 'instance-b', job_id: 'j070' } };
  const state = { tasks: [{id:'work',repo_root:'/repo'}, {id:'plain-task',repo_root:'/repo'}],
    runs: [root, {id:'child',task_id:'work',parent_run_id:'worker',title:'Native child',status:'running'},
      {id:'grandchild',task_id:'work',parent_run_id:'child',title:'Native grandchild',status:'running'},
      {id:'director',task_id:'director-task',title:'Director',status:'running',swarm_membership:{role:'director',run_id:'instance-b'}},
      {id:'plain',task_id:'plain-task',title:'Ordinary',status:'running',created_ms:1}],
    profiles:[],workspaces:[],turns:{} };
  let instanceStatus='running', omitSelected=false;
  const instance = id => ({id,category:'Duplicate name',status:instanceStatus,director:{overseer_run_id:id==='instance-b'?'director':null}});
  let pending, stopPage, invalidCursor = false, exactFirst = false, stopDetail=false, detailStarted, detailRelease;
  const calls=[];
  const client = {request:async(method,p)=>{
    calls.push([method,p]);
    if(method==='state')return state;
    if(method==='swarm.list')return {runs:omitSelected?[instance('instance-a')]:[instance('instance-a'),instance('instance-b')]};
    if(method==='swarm.get'){assert.equal(p.id,'instance-b');if(stopDetail){detailStarted();await new Promise(resolve=>detailRelease=resolve);}return instance('instance-b');}
    assert.equal(method,'swarm.jobs','selection resolution may only read existing state/jobs');
    assert.equal(p.id,'instance-b','duplicate names never redirect the instance');
    if(stopPage)await new Promise(resolve=>{pending=resolve;});
    if(!p.cursor && exactFirst)return {jobs:[{id:'j070',run_id:'instance-b',title:'Exact job',status:'running',worker_runs:[{overseer_run_id:'worker',harness:'generic',status:'running'}]}],next_cursor:null};
    if(!p.cursor)return {jobs:Array.from({length:50},(_,i)=>({id:'j'+String(i).padStart(3,'0'),title:'Other job',status:'ready',worker_runs:[]})),next_cursor:'j049'};
    if(invalidCursor)return {jobs:[],next_cursor:p.cursor};
    return {jobs:[{id:'j070',run_id:'instance-b',title:'Exact job',status:'running',worker_runs:[{overseer_run_id:'worker',harness:'generic',status:'running'}]}],next_cursor:null};
  }};
  const model=new Model(client);await model.refresh(true);
  const provider=new AgentsProvider(model,{get:()=>[],update:()=>{}});
  const resolve = (...args) => provider.resolveNodeFor ? provider.resolveNodeFor(...args) : provider.nodeFor(...args);
  const chain=node=>{const ids=[];for(;node;node=provider.getParent(node))ids.unshift(node.item.id);return ids;};
  calls.length=0;
  const plain=await resolve('plain');assert.equal(plain.run.id,'plain');assert.equal(calls.length,0,'ordinary selection performs no Swarm reads');
  const node=await resolve('grandchild');
  assert.deepEqual(chain(node),['swarm:instance-b','swarm-page:instance-b:j049','swarm-job:instance-b:j070','swarm-worker:worker','run:child','run:grandchild#leaf']);
  assert.equal(node.item.command.arguments[0],'grandchild','exact native child inspection command retained');
  assert.deepEqual(calls.map(([,p])=>p.cursor),[undefined,'j049'],'only lazy pages needed for the selected job are read');
  calls.length=0;
  assert.deepEqual(chain(await resolve('director')),['swarm:instance-b','swarm-director:instance-b']);
  assert.equal(calls.length,1,'director selection reads only its real first page');
  provider.filter={query:'hidden',taskIds:new Set()};calls.length=0;
  assert.equal(await resolve('worker'),undefined);assert.equal(calls.length,0,'never reveal an instance hidden by search');provider.filter=undefined;
  let current=true;stopPage=true;calls.length=0;
  const canceled=resolve('grandchild',()=>current);
  await Promise.resolve();assert(pending,'page read is in flight');current=false;stopPage=false;pending();
  assert.equal(await canceled,undefined,'new selection cancels stale async reveal');assert.equal(calls.length,1);
  current=true;stopPage=true;
  const changed=resolve('grandchild');await Promise.resolve();
  root.swarm_membership={...root.swarm_membership,run_id:'instance-a'};model.all={...state,runs:[...state.runs]};stopPage=false;pending();
  assert.equal(await changed,undefined,'changed authoritative membership cancels in-flight path');
  root.swarm_membership={...root.swarm_membership,run_id:'instance-b'};model.all={...state,runs:[...state.runs]};
  invalidCursor=true;assert.equal(await resolve('worker'),undefined,'repeated paging cursor refuses without looping');invalidCursor=false;
  exactFirst=true;stopPage=true;
  const filteredWhileLoading=resolve('grandchild');await Promise.resolve();
  provider.swarmStatusFilter='accepted';stopPage=false;pending();
  assert.equal(await filteredWhileLoading,undefined,'changed job-status filter cancels a path read under the old filter');
  provider.swarmStatusFilter='all';
  stopPage=true;const unavailableWhileLoading=resolve('grandchild');await Promise.resolve();
  model.swarms=[{...instance('instance-b'),unavailable:true}];stopPage=false;pending();
  assert.equal(await unavailableWhileLoading,undefined,'metadata loss cancels stale job ancestry in favor of current fallback rows');
  exactFirst=false;
  model.swarms=[{...instance('instance-b'),unavailable:true}];calls.length=0;
  assert.deepEqual(chain(await resolve('grandchild')),['swarm:instance-b','swarm-worker:worker','run:child','run:grandchild#leaf']);
  assert.equal(calls.length,0,'unavailable metadata uses actual state-backed fallback rows');
  assert.equal(await resolve('missing'),undefined,'missing actor never creates a synthetic node');
  model.error='private daemon disconnected';calls.length=0;
  assert.equal(await resolve('worker'),undefined,'disconnected tree cannot reveal a stale hidden folder');assert.equal(calls.length,0);delete model.error;
  // All processes can end while a selected Swarm still needs attention. Its
  // persisted instance is older than the summary page, not completed history.
  for(const run of state.runs)if(run.id!=='plain')run.status='completed';
  omitSelected=true;instanceStatus='stalled';model.selectedSwarmId='instance-b';
  await model.refresh(true);
  assert(model.swarms.some(run=>run.id==='instance-b'&&run.status==='stalled'),'selected stalled instance survives its last active process');
  calls.length=0;model.selectedSwarmId=undefined;await model.refresh(true);
  assert(!model.swarms.some(run=>run.id==='instance-b'),'unselected inactive history is not eagerly fetched');
  calls.length=0;
  assert.deepEqual(chain(await resolve('grandchild')),['swarm:instance-b','swarm-page:instance-b:j049','swarm-job:instance-b:j070','swarm-worker:worker','run:child','run:grandchild#leaf'],'explicit cold restoration resolves its actual older instance');
  assert.equal(calls.filter(([method])=>method==='swarm.get').length,1,'one bounded exact-instance lookup, not all historical instances');
  assert(calls.filter(([method])=>method==='swarm.list').every(([,args])=>args.limit===20),'recent summary bound is unchanged');
  await resolve('plain');assert.equal(model.selectedSwarmId,undefined,'ordinary selection releases the retained instance context');
  await model.refresh(true);calls.length=0;stopDetail=true;
  const detailsEntered=new Promise(resolve=>detailStarted=resolve);
  const filteredDetail=resolve('grandchild');await detailsEntered;
  provider.swarmStatusFilter='accepted';detailRelease();await filteredDetail.then(node=>assert.equal(node,undefined,'filter change also cancels a cold metadata lookup'));
  assert.equal(calls.filter(([method])=>method==='swarm.jobs').length,0,'canceled metadata cannot start loading hidden jobs');
  provider.swarmStatusFilter='all';stopDetail=false;
  // The final actor event may arrive inside the1Hz metadata window. Observe the
  // trailing callback with a controlled clock instead of sleeping through it.
  const director=state.runs.find(run=>run.id==='director');director.status='running';instanceStatus='running';model.selectedSwarmId='instance-b';
  await model.refresh(true);director.status='interrupted';instanceStatus='stalled';
  const nativeTimeout=global.setTimeout,nativeClear=global.clearTimeout;let trailing;
  try {
    global.setTimeout=(fn,ms)=>{trailing={fn,ms};return{unref(){}};};global.clearTimeout=()=>{};
    calls.length=0;await model.refresh();
    assert(trailing&&trailing.ms>0&&trailing.ms<=1000,'final status transition gets one bounded trailing metadata refresh');
    assert.equal(calls.filter(([method])=>method==='swarm.get').length,0,'event burst does not bypass the metadata throttle');
    await trailing.fn();
    assert(model.swarms.some(run=>run.id==='instance-b'&&run.status==='stalled'),'trailing observation reflects actual new instance status');
    assert.equal(calls.filter(([method])=>method==='swarm.get').length,1);
  } finally {global.setTimeout=nativeTimeout;global.clearTimeout=nativeClear;}
  state.runs.find(run=>run.id==='child').parent_run_id='grandchild';model.all={...state,runs:[...state.runs]};
  assert.equal(await resolve('grandchild'),undefined,'cyclic ancestry refuses without fabricating a root');
  calls.length=0;assert.equal(await resolve('worker',()=>false),undefined);assert.equal(calls.length,0,'superseded selection performs no page reads');

  console.log('Exact Swarm selection resolves lazy jobs/native descendants; stale/filter/cycle guards PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
