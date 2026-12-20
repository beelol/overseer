// Actual shared selection helper waits for both native activation and renderer readiness.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(require.resolve('../ui/harness'),'utf8'),start=source.indexOf('  async selectAgent('),end=source.indexOf('\n  /** Overseer chat\'s Agent grid button',start);
let tabProbe;
const method=vm.runInNewContext('({'+source.slice(start,end)+'}).selectAgent',{delay:async()=>{throw Error('positive readiness must not use a fixed settling delay')},until:async(get,ok,ms)=>{assert.equal(ms,30000);tabProbe={get,ok};return new Promise(resolve=>tabProbe.resolve=resolve)}});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
 let native,renderer,done=false,clicks=0,readyCalls=0,expectedRun;
 // The Hierarchy is Overseer's own list: its row's point and its rows come from the harness's list helpers.
 const fixture={openOverseerView:async()=>{},note(){},agentRowPoint:async(title,{ms})=>{assert.equal(title,'Fixture');assert.equal(ms,30000);return{x:10,y:20}},agentRows:async()=>[{label:'Fixture',selected:true}],cdp:{
  waitFor:async(expression,ms,label)=>{assert.equal(ms,30000);readyCalls++;assert(expression.includes('Agent: Fixture,'));assert(!expression.includes('.editor-group-container.active'),'primary focus cannot prevent observing the active Agent tab in its own inspection region');return new Promise(resolve=>native=resolve);},
  evalWorkbench:async()=>true,click:async()=>clicks++,webview:async expression=>{readyCalls++;assert(expression.includes("rendererState === 'ready'"));if(expectedRun){assert(expression.includes('document.body.dataset.runId === '+JSON.stringify(expectedRun)),'selection must bind the exact actor, even while its Git comparison is still loading');assert(!expression.includes('comparison'),'Audit selection does not wait for unrelated Git comparison metadata');}else assert(expression.includes('comparison'));return new Promise(resolve=>renderer=resolve);},
 }};
 const pending=method.call(fixture,'Fixture').then(()=>done=true);await flush();assert.equal(clicks,1);assert.equal(readyCalls,2);assert(!done);
 native(true);await flush();assert(!done,'native activation alone does not prove the requested renderer is ready');renderer({});await pending;assert(done);
 readyCalls=0;await method.call(fixture,'Fixture',{settle:0});assert.equal(readyCalls,0,'explicit zero retains the original first-click/timing observation path');
 done=false;fixture.hostProbe={tabs:async()=>[]};const fromHost=method.call(fixture,'Fixture').then(()=>done=true);await flush();assert(!done);assert.deepEqual(await tabProbe.get(),[]);assert(!tabProbe.ok([{label:'Agent: Fixture',active:true}]),'a similarly named file is not a native Agent');assert(!tabProbe.ok([{label:'Agent: Fixture',active:false,viewType:'overseer.review'}]),'an inactive retained Agent is not selected');const exact=[{label:'Agent: Fixture',active:true,viewType:'mainThreadWebview-overseer.review'}];assert(tabProbe.ok(exact));tabProbe.resolve(exact);await flush();assert(!done,'host tab identity still requires the real renderer');renderer({});await fromHost;assert(done);
 expectedRun='r-exact';done=false;const exactActor=method.call(fixture,'Fixture',{runId:expectedRun}).then(()=>done=true);await flush();tabProbe.resolve([{label:'Agent: Fixture',active:true,viewType:'overseer.review'}]);renderer({});await exactActor;assert(done);expectedRun=undefined;
 const refused=method.call(fixture,'Fixture').then(()=>{throw Error('unselected host tab was accepted')},error=>error);await flush();tabProbe.resolve([]);assert.match((await refused).message,/Native Agent did not become selected/);
 const runStart=source.indexOf('  async selectRun('),runEnd=source.indexOf('\n  /** The selected native Agent',runStart);
 const selectRun=vm.runInNewContext('({'+source.slice(runStart,runEnd)+'}).selectRun');let forwarded;
 const byId={ctl:()=>({runs:[{id:'r-exact',task_id:'t-exact'}],tasks:[{id:'t-exact',title:'Fixture'}]}),selectAgent:async(title,options)=>{forwarded={title,options}}};
 await selectRun.call(byId,'r-exact',{settle:0,runId:'wrong'});assert.equal(forwarded.title,'Fixture');assert.equal(forwarded.options.runId,'r-exact','caller options cannot replace the selected actor identity');assert.equal(forwarded.options.settle,0);await assert.rejects(()=>selectRun.call(byId,'missing'),/unknown run/);
 console.log('Actual Agent selection observes native and renderer completion without a settling timer PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
