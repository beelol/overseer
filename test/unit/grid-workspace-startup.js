const assert=require('assert'),Module=require('module');
const load=Module._load,commands=[],closed=[],vscode={commands:{executeCommand:async id=>commands.push(id)},window:{tabGroups:{all:[],close:async tabs=>closed.push(...tabs)}}};
Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args)};
const {OverseerWindow}=require('../../extension/src/overseer-window');Module._load=load;
const tab=kind=>({input:{viewType:'mainThreadWebview-overseer.'+kind},isActive:false});
(async()=>{
 const window=Object.create(OverseerWindow.prototype);Object.defineProperty(window,'active',{value:true});
 let dashboard,homes=0,defaults=0,inspections=0;Object.assign(window,{arrangement:{workspaceLayout:async options=>{defaults++;assert.deepEqual(options,{reset:false,preserveFocus:true});return{inspection:1,conversation:2};},showEmptyInspection:async columns=>{inspections++;assert.deepEqual(columns,{inspection:1,conversation:2});},directPrimary:()=>false},center:{setDashboard:value=>dashboard=value,setMode:(mode,options)=>{assert.equal(mode,'composer');assert.deepEqual(options,{explicit:false});},focus:async(target,options)=>{assert.equal(target,'composer');assert.deepEqual(options,{automatic:true});}},log(){},handlers:{focusedAgent:()=>undefined},home:async()=>{homes++;throw Error('workspace startup rebuilt a restored Agent/grid layout')}});
 const grid=tab('grid'),agent=tab('review'),primary=tab('center');
 vscode.window.tabGroups.all=[{viewColumn:1,isActive:true,tabs:[agent]},{viewColumn:2,isActive:false,tabs:[primary,grid]}];
 await window.startup();
 assert.equal(homes,0,'a restored grid need not be the active editor while serializers start');assert.deepEqual(closed,[],'native Agent and primary survive beside the grid');assert.equal(dashboard,true);assert.equal(window.arrangement.takeover,false,'the standalone app never takes the whole window');assert.equal(defaults,0,'restored layout never enters fresh workspace initialization');
 vscode.window.tabGroups.all=[];await window.startup();assert.equal(defaults,1,'a fresh workspace still initializes its layout');assert.equal(inspections,1,'fresh workspace gets its independent inspection');assert.equal(homes,0,'fresh default does not use the old destructive home route');
 // A palette opened while the layout is being restored keeps the keyboard.
 const focus = window.center.focus, layout = window.arrangement.workspaceLayout;
 let inputOpen = false, focuses = 0;
 const unless = async () => inputOpen;
 window.center.focus = async (...args) => { focuses++; await focus(...args); };
 await window.startup({ unless });
 assert.equal(focuses, 1, 'ordinary startup still focuses the composer');
 window.arrangement.workspaceLayout = async options => {
   const columns = await layout(options);
   inputOpen = true;
   return columns;
 };
 await window.startup({ unless });
 assert.equal(focuses, 1, 'startup must not reclaim focus from a newly opened palette');
 // A single restored primary is already in place. Reopening it during reload
 // can dismiss the palette before the final focus check runs.
 const sole = { ...primary, isActive: true };
 vscode.window.tabGroups.all = [{ viewColumn: 1, isActive: true, tabs: [sole] }];
 window.center.primaryEditor = { registered: true };
 window.center.isPrimaryTab = tab => tab === sole;
 let reopened = 0;
 window.center.showRestoredTab = async () => { reopened++; };
 const layouts = defaults;
 await window.startup({ unless });
 assert.equal(reopened, 0, 'leave the restored primary with its native editor');
 assert.equal(defaults, layouts, 'do not split and move an already restored chat');
 // A selected agent still needs its review beside the primary.
 window.handlers.focusedAgent = () => 'selected';
 window.arrangement.review = { manager: { panelFor: () => ({}) } };
 await window.startup({ unless });
 assert.equal(defaults, layouts + 1, 'keep arranging a selected agent');
 console.log('Actual workspace startup preserves inactive restored grid, Agent and primary; fresh layout still initializes PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
