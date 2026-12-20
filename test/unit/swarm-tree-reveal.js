// Exercise the shipped asynchronous sidebar callback without opening any editor or model turn.
const assert=require('assert'),fs=require('fs');
const source=fs.readFileSync(require.resolve('../../extension/src/extension.js'),'utf8');
const begin=source.indexOf('  function revealInTree('),end=source.indexOf('  /** The task an agent row (or run id) stands for. */',begin);
assert(begin>=0&&end>begin);
const pending=[],revealed=[],said=[],loadListeners=new Set();
// The list: resolves rows on request, holds a paced redraw until told, and announces the view's loads.
let drawnWaiters=[];
const agents={loads:0,due:false,
 resolveNodeFor:(id,current)=>new Promise((resolve,reject)=>pending.push({id,current,resolve,reject})),
 drawn:()=>agents.due?new Promise(resolve=>drawnWaiters.push(resolve)):Promise.resolve(),
 onDidLoad:fn=>{loadListeners.add(fn);return{dispose:()=>loadListeners.delete(fn)}}};
const send=()=>{agents.due=false;drawnWaiters.splice(0).forEach(resolve=>resolve());};
const load=()=>{agents.loads++;[...loadListeners].forEach(fn=>fn());};
// The view: like VS Code, a reveal only selects a row the view has loaded (`placeable`).
let placeable=new Set(['first','second']);
const view={visible:true,selection:[],reveal:async(node,options)=>{revealed.push({node,options});if(placeable.has(node.item.id))view.selection=[node];}};
const declaration=source.match(/  let selectedRun, treeRevealRevision = 0, treeRevealWait;/)?.[0];assert(declaration);
const driver=new Function('agents','agentsView','say',`${declaration}selectedRun='first';${source.slice(begin,end)};return {reveal:revealInTree,select:id=>{selectedRun=id}}`)(agents,view,line=>said.push(line));
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
(async()=>{
 driver.reveal('first');await settle();assert.equal(pending.length,1);assert(pending[0].current());
 driver.select('second');driver.reveal('second');await settle();assert(!pending[0].current());
 pending[0].resolve({item:{id:'first'}});await settle();assert.equal(revealed.length,0,'late first selection cannot steal sidebar selection');
 pending[1].resolve({item:{id:'second'}});await settle();assert.deepEqual(revealed,[{node:{item:{id:'second'}},options:{select:true,focus:false,expand:false}}],'only exact latest actor is selected without focus/recursive expansion');
 view.visible=false;driver.reveal('second');await settle();assert.equal(pending.length,2,'hidden sidebar makes no job requests');
 view.visible=true;driver.reveal('second');await settle();const before=pending[2];driver.reveal('second');await settle();assert(!before.current(),'a newer request invalidates even the same actor lookup');
 before.resolve({item:{id:'stale-second'}});pending[3].resolve(undefined);await settle();assert.equal(revealed.length,1,'missing or superseded paths do not create synthetic rows');
 driver.reveal('second');await settle();pending[4].reject(Error('private daemon disconnected'));await settle();assert.equal(revealed.length,1,'read failures leave selection alone');
 assert(said.some(line=>/second.*failed: private daemon disconnected/.test(line)),'a failed reveal is said in the log, not swallowed');
 driver.reveal('second');await settle();view.visible=false;pending[5].resolve({item:{id:'hidden'}});await settle();assert.equal(revealed.length,1,'visibility is rechecked after asynchronous work');
 view.visible=true;

 // Startup: the list's first-state redraw is still paced (or resolving read a Swarm folder cold),
 // so the view has only the rows from before. The reveal waits for that redraw.
 agents.due=true;view.selection=[];placeable=new Set();
 driver.select('restored');driver.reveal('restored');await settle();
 assert.equal(pending.length,7,'the row path is resolved at once');
 pending[6].resolve({item:{id:'restored'}});await settle();
 assert.equal(revealed.length,1,'no reveal while the list still waits to send its redraw');
 // VS Code cannot place the row yet: the reveal resolves without selecting it. It is not given up.
 send();await settle();
 assert.equal(revealed.length,2);assert.deepEqual(view.selection,[],'the row was not placed');
 assert(said.some(line=>/restored is not in the Agents view's rows yet/.test(line)),'the miss is said in the log');
 assert.equal(loadListeners.size,1,'it waits for the view to load rows, not for a timer');
 placeable.add('restored');load();await settle();
 assert.equal(loadListeners.size,0,'one wait per miss');
 pending[7].resolve({item:{id:'restored'}});await settle();
 assert.deepEqual(view.selection,[{item:{id:'restored'}}],'the next load selects the restored row');
 assert.equal(revealed.length,3);

 // Rows loaded while a reveal was in flight: try again at once instead of waiting for another load.
 placeable=new Set();view.selection=[];driver.select('busy');driver.reveal('busy');await settle();
 load();pending[8].resolve({item:{id:'busy'}});await settle();
 assert.equal(pending.length,10,'a load during the attempt starts the next one');assert.equal(loadListeners.size,0,'without waiting for another load');
 placeable.add('busy');
 pending[9].resolve({item:{id:'busy'}});await settle();
 assert.deepEqual(view.selection,[{item:{id:'busy'}}]);assert.equal(loadListeners.size,0);

 // A newer selection drops the older one's wait.
 placeable=new Set();view.selection=[];driver.select('older');driver.reveal('older');await settle();pending[10].resolve({item:{id:'older'}});await settle();
 assert.equal(loadListeners.size,1);
 driver.select('newer');driver.reveal('newer');await settle();assert.equal(loadListeners.size,0,'the older wait is dropped');
 placeable.add('newer');pending[11].resolve({item:{id:'newer'}});await settle();
 assert.deepEqual(view.selection,[{item:{id:'newer'}}]);

 // Bounded: a row the view never places is tried five times, then said in the log.
 placeable=new Set();view.selection=[];driver.select('never');driver.reveal('never');
 for(let n=0;n<5;n++){await settle();pending[pending.length-1].resolve({item:{id:'never'}});await settle();if(n<4){assert.equal(loadListeners.size,1);load();}}
 await settle();assert.equal(loadListeners.size,0,'no wait is left behind');
 assert(said.some(line=>/never is not shown in the Agents view after 5 tries/.test(line)),'giving up is said in the log');
 const lookups=pending.length;load();await settle();assert.equal(pending.length,lookups,'nothing runs after giving up');
 console.log('Actual sidebar callback preserves newest actor, visibility and non-focusing reveal; waits for the list and the view\'s loads PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
