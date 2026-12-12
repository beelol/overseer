// Exercise actual workspace setup/Reset. Native column APIs are the only layout boundary.
const assert=require('assert'),Module=require('module');
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args);};
let OverseerWindow;
try{({OverseerWindow}=require('../../extension/src/overseer-window'));}finally{Module._load=load;}
async function check({reset=false,explicit=true}={}){
 const calls=[],center={mode:'composer',draft:'keep the draft',scroll:417,target:'agent',
  setMode(mode,options){calls.push(['mode',mode,options]);this.mode=mode;},
  composerTarget(target){this.target=target;calls.push(['target',target]);},setDashboard(){},
  async focus(target,options){calls.push(['focus',target,options]);}};
 const arrangement={center,setPreference:()=>calls.push(['preference']),
  workspaceLayout:async options=>{calls.push(['layout',options]);return{inspection:1,conversation:2};},
  review:{manager:{panelFor:()=>({panel:'existing-inspection'})}},showEmptyInspection(){throw Error('selected inspection is not empty');}};
 const window=Object.assign(Object.create(OverseerWindow.prototype),{center,arrangement,handlers:{focusedAgent:()=> 'managed-inspection',selectNow:async(id,options)=>{assert.equal(id,'managed-inspection');assert.deepEqual(options,{focusHead:false});calls.push(['select',id]);}}});
 await window.showDefault({reset,explicit});
 assert.equal(center.mode,'composer','Overseer chat is always Overseer\'s');
 assert.equal(center.draft,'keep the draft');assert.equal(center.scroll,417);assert.equal(center.target,'agent','revealing the workspace does not change a pending composer target');
 assert.equal(calls.filter(c=>c[0]==='select').length,reset?1:0,'Reset gathers the selected Agent view without taking the keyboard');
 assert.deepEqual(calls.find(c=>c[0]==='focus'),['focus','composer',{automatic:!explicit}]);
}
(async()=>{
 for(const reset of [false,true])for(const explicit of [false,true])await check({reset,explicit});
 console.log('actual workspace open/Reset/startup keeps Overseer chat, its draft, scroll and target: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
