// Exercise actual workspace setup/Reset. Native column APIs are the only layout boundary.
const assert=require('assert'),Module=require('module');
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args);};
let OverseerWindow,Arrangement;
try{({OverseerWindow}=require('../../extension/src/overseer-window'));({Arrangement}=require('../../extension/src/arrangement'));}finally{Module._load=load;}
async function check({direct=true,reset=false,explicit=true,changeDuringLayout=false}={}){
 const calls=[],center={mode:direct?'chat':'composer',primaryChatIntent:direct?'primary-actor':false,chatRun:direct?'primary-actor':undefined,
  draft:'keep the primary draft',scroll:417,target:'agent',
  setMode(mode){calls.push(['mode',mode]);this.mode=mode;if(mode==='composer')this.primaryChatIntent=false;},
  composerTarget(target){this.target=target;calls.push(['target',target]);},setDashboard(){},
  async focus(target,options){calls.push(['focus',target,options]);}};
 const arrangement={center,directPrimary:()=>Arrangement.prototype.directPrimary.call({center}),setPreference:()=>calls.push(['preference']),
  workspaceLayout:async options=>{calls.push(['layout',options]);if(changeDuringLayout){center.mode='chat';center.primaryChatIntent='new-owner-conversation';center.chatRun='new-owner-conversation';}return{inspection:1,conversation:2};},
  review:{manager:{panelFor:()=>({panel:'existing-inspection'})}},showEmptyInspection(){throw Error('selected inspection is not empty');}};
 const window=Object.assign(Object.create(OverseerWindow.prototype),{center,arrangement,handlers:{focusedAgent:()=> 'managed-inspection',selectNow:async(id,options)=>{assert.equal(id,'managed-inspection');assert.equal(options.keepConversation,true);calls.push(['select',id]);}}});
 await window.showDefault({reset,explicit});
 const expected=direct||changeDuringLayout;
 assert.equal(center.mode,expected?'chat':'composer','opening or gathering workspace must retain deliberate primary mode');
 assert.equal(center.primaryChatIntent,changeDuringLayout?'new-owner-conversation':direct?'primary-actor':false,'layout cannot rebind the independent primary actor');
 assert.equal(center.draft,'keep the primary draft');assert.equal(center.scroll,417);assert.equal(center.target,'agent','revealing workspace does not change a pending composer target');
 assert.equal(calls.filter(c=>c[0]==='select').length,reset?1:0,'Reset gathers the selected inspection without replacing primary');
 assert.deepEqual(calls.find(c=>c[0]==='focus'),['focus',expected?'chat':'composer',{automatic:!explicit}]);
}
(async()=>{
 for(const direct of [true,false])for(const reset of [false,true])for(const explicit of [false,true])await check({direct,reset,explicit});
 await check({direct:false,changeDuringLayout:true});
 console.log('actual workspace open/Reset/startup preserves primary actor/draft/scroll/target and newer intent: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
