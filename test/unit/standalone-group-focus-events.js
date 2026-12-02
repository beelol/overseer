// The actual TabGroups activation arrives AFTER executeCommand resolves, on another IPC turn.
const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const events=new EventEmitter(),all=[1,2,3].map(viewColumn=>({viewColumn,tabs:[]}));
const groups={all,activeTabGroup:all[0],onDidChangeTabGroups:fn=>{events.on('group',fn);return{dispose:()=>events.off('group',fn)};}};
let backend=0,calls=0;const commands=[];
const vscode={window:{tabGroups:groups},commands:{async executeCommand(command){
 calls++;commands.push(command);backend=command==='workbench.action.focusFirstEditorGroup'?0:(backend+1)%all.length;
 const selected=all[backend];setImmediate(()=>{groups.activeTabGroup=selected;events.emit('group');});
}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype);
 // Steps from the active group (focusGroup walks the active window first, then the main window's).
 await controller.focusGroup(all[2]);assert.strictEqual(groups.activeTabGroup,all[2]);
 assert.deepStrictEqual(commands,['workbench.action.focusNextGroup','workbench.action.focusNextGroup'],'two actual activation events; never wrap past the target');
 // A group before the active one: Next wraps once to it, and stops there.
 commands.length=0;await controller.focusGroup(all[1]);assert.strictEqual(groups.activeTabGroup,all[1]);
 assert.deepStrictEqual(commands,['workbench.action.focusNextGroup','workbench.action.focusNextGroup'],'wraps to the group once, never past it');
 commands.length=0;await controller.focusGroup(all[1]);assert.deepStrictEqual(commands,[],'the active group needs no command');
 assert.strictEqual(events.listenerCount('group'),0,'activation listeners are released');
 console.log('native group traversal awaits actual IPC activation before Next: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
