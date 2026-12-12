// Execute the actual selection methods: native descendants keep their actor identity.
const assert=require('assert'),fs=require('fs'),Module=require('module');
const source=fs.readFileSync(require.resolve('../../extension/src/extension.js'),'utf8');
const start=source.indexOf('  async function selectRunNow('),end=source.indexOf('  // AC-257: Overseer',start);assert(start>=0&&end>start);
const select=source.slice(start,end);
const root={id:'root',workspace_id:'w',status:'completed'},child={id:'child',workspace_id:'w',parent_run_id:'root',status:'completed'},grand={id:'grand',workspace_id:'w',parent_run_id:'child',status:'completed'};
const ws={id:'w',path:'/fixture/shared-worktree'};const runs=[root,child,grand];const calls=[];
const model={run:id=>runs.find(r=>r.id===id),rootRun:()=>root,workspace:()=>ws,emitter:{fire(){}}};
const head={remember:(id,mode)=>calls.push(['remember',id,mode]),select:async id=>calls.push(['select',id]),focus:async id=>calls.push(['focus',id])};
const center={mode:'composer',headAgent:v=>calls.push(['card',v.runId,v.title]),open:async()=>{},focus(){},setMode(){}};
const invoke=new Function('model','head','arrangement','context','markReviewed','say','revealInTree','center','agentTitle',`let selectedRun;const ACTIVE=new Set(['queued','starting','running']);${select};return async id=>{await selectRunNow(id);return selectedRun}`)(model,head,{show:async id=>calls.push(['show',id])},{workspaceState:{update:(key,id)=>calls.push(['saved',id])}},id=>calls.push(['reviewed',id]),()=>{},()=>{},center,r=>r.id);
const load=Module._load;Module._load=function(n,...a){return n==='vscode'?{window:{},ViewColumn:{One:1,Two:2}}:load.call(this,n,...a)};
const {Arrangement}=require('../../extension/src/arrangement'),{AgentHead}=require('../../extension/src/agent-head');Module._load=load;
(async()=>{
 assert.equal(await invoke('grand'),'grand');
 for(const action of ['remember','select','focus','show','saved'])assert.equal(calls.find(c=>c[0]===action)[1],'grand',action+' must keep the selected native actor');
 // Opening a native descendant leaves its root's to-review mark: only the root, opened itself, is reviewed (#797).
 assert(!calls.some(c=>c[0]==='reviewed'),'opening a native descendant does not mark its root task reviewed');
 calls.length=0;await invoke('root');assert.equal(calls.find(c=>c[0]==='reviewed')?.[1],'root','opening the root task itself marks it reviewed');calls.length=0;await invoke('grand');
 const oa=source.slice(source.indexOf('  async function openAgent('),source.indexOf('  /** The finished work:'));
 const open=new Function('model','head','center','selectRun','agentTitle','say',`const ACTIVE=new Set();${oa};return openAgent`)(model,head,center,async id=>calls.push(['cardSelect',id]),r=>r.id,()=>{});
 await open('grand');assert.deepEqual(calls.find(c=>c[0]==='card'),['card','grand','grand'],'request cards keep the descendant title and identity');
 const back=source.slice(source.indexOf('  async function backToOverseer()'),source.indexOf('  // AC-252: the zero-friction loop.'));
 const navigate=new Function('model','head','center','selectRun','agentTitle','say','vscode','arrangement',`let leftAgent,selectedRun='grand';${back};return async()=>{await backToOverseer();await backToAgent()}`)(model,{...head,runId:'grand'},center,async id=>calls.push(['backSelect',id]),r=>r.id,()=>{},{ViewColumn:{One:1},window:{}},{defaultWorkspace:true,workspaceLayout:async options=>calls.push(['workspaceLayout',options]),chatOnly:async()=>calls.push(['chatOnly'])});
 await navigate();assert.deepEqual(calls.find(c=>c[0]==='chatOnly'),['chatOnly'],'a closed Overseer chat opens again in its own slot');assert(!calls.some(c=>c[0]==='workspaceLayout'),'going to Overseer chat never rebuilds the layout around the Agent view');assert.equal(calls.filter(c=>c[0]==='focus').at(-1)[1],'grand','return from Overseer keeps descendant focus');

 const arrangement=Object.assign(Object.create(Arrangement.prototype),{model,preference:'auto',changes:async()=>0,split:async id=>calls.push(['split',id]),chatOnly:async()=>{},defaultActive:()=>false,});
 await arrangement.show('grand',{force:true});assert.equal(arrangement.runId,'grand');assert.equal(calls.find(c=>c[0]==='split')[1],'grand');
 calls.length=0;arrangement.setPreference=()=>{};await arrangement.openReview('child');assert.equal(arrangement.runId,'child');assert.equal(calls.find(c=>c[0]==='split')[1],'child');
 const selected=[];const h=Object.assign(Object.create(AgentHead.prototype),{model,files:[],changed:new Map(),updateContext(){},refresh:async()=>{},refreshSoon(){selected.push('refresh')},onSelect:r=>selected.push(r.id)});
 await h.select('grand');assert.equal(h.runId,'grand');assert.equal(h.root,ws.path);assert.equal(h.workspaceId,'w');assert.equal(selected[0],'grand');
 h.onEvent({run_id:'child',kind:'file_activity'});assert(selected.includes('refresh'),'shared worktree updates still refresh file metadata');
 ws.removed_ms=1;await h.select('child');assert.equal(h.runId,'child');assert.equal(h.root,undefined,'removed worktree does not substitute another actor');
 console.log('Actual native actor selection, root review attribution, worktree sharing and removed-worktree identity PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
