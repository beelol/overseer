// AC-66: "Jump to" replaces the pin-triggered "Where am I". Exercise
// the actual closure from extension.js: every piece of Overseer with its icon, no editor groups and no
// full form, and each pick going to that piece (its own window when it is popped out).
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const text=fs.readFileSync(path.join(__dirname,'../../extension/src/extension.js'),'utf8');
const start=text.indexOf('  const JUMP = ['),end=text.indexOf('\n  };',text.indexOf('  const pickJump = async () => {'));assert(start>=0&&end>start);
const source='(() => {\n'+text.slice(start,end+5)+'\nreturn { jumpTo, pickJump };\n})()';
(async()=>{
 const calls=[],requests=[],reveals=[],selected=[];let captured=[],wanted;
 const panel=(title,viewColumn)=>({title,viewColumn,reveal:(...args)=>reveals.push({title,args})});
 const agentPanel=panel('Agent: Alpha',1),gridPanel=panel('Agent grid',2);
 const roles=new Set(),runs={alpha:{id:'alpha',title:'Alpha'},child:{id:'child',title:'Child',parent_run_id:'alpha'}};
 const ctx={
  vscode:{window:{showQuickPick:async(items,opts)=>{captured={items,opts};return wanted?.(items)}},commands:{executeCommand:async(...args)=>{calls.push(args)}}},
  model:{run:id=>runs[id],rootRun:run=>run.parent_run_id?runs[run.parent_run_id]:run},
  arrangement:{runId:'child',placeGrid:async()=>gridPanel},agentGrid:{setMode:()=>{}},
  review:{manager:{panelFor:id=>id==='alpha'?{panel:agentPanel}:undefined}},
  standaloneWindows:{roles,agentViewRun:'alpha',agentViewShows:id=>roles.has('agentview')&&id==='alpha',chatShows:id=>roles.has('agentchat')&&id==='alpha',gridInMain:()=>true,request:async(m,a)=>{requests.push([m,a])}},
  selectedRun:'child',selectRun:async id=>selected.push(id),showAgentChat:async id=>calls.push(['showAgentChat',id]),queueViewChange:op=>op(),say:()=>{},
 };
 const { jumpTo, pickJump } = vm.runInNewContext(source, ctx);
 await pickJump();
 assert.equal(captured.opts.title,'Jump To');assert.equal(captured.opts.placeHolder,'Jump to an Overseer window','plain words');
 assert.deepEqual(captured.items.map(i=>i.label),['$(type-hierarchy) Hierarchy','$(overseer-mark) Overseer Chat','$(list-tree) Agent View','$(comment-discussion) Agent Chat','$(layout) Agent Grid'],'each piece once, with its icon');
 assert(!captured.items.some(i=>/Full form|Editor group|piece/.test(i.label+i.description)),'no full form, no editor groups, no long prose');
 assert.equal(captured.items.find(i=>i.piece==='agentView').description,'Alpha','the Agent view names its root agent');
 assert.equal(captured.items.find(i=>i.piece==='chat').description,'⌥⌘O','the shortcut');
 wanted=items=>items.find(i=>i.piece==='grid');await pickJump();assert.deepEqual(reveals.pop(),{title:'Agent grid',args:[2,false]},'the grid comes forward in its slot');
 await jumpTo('chat');assert.deepEqual(calls.pop(),['overseer.talk']);
 await jumpTo('hierarchy');assert.deepEqual(calls.splice(-2),[['workbench.view.extension.overseer'],['overseer.agents.focus']]);
 await jumpTo('agentView');assert.deepEqual(reveals.pop(),{title:'Agent: Alpha',args:[1,false]},'the Agent view in main is revealed with focus');
 await jumpTo('agentChat');assert.deepEqual(calls.pop(),['showAgentChat','alpha']);
 roles.add('agentview');roles.add('agentchat');
 await jumpTo('agentView');await jumpTo('agentChat');assert.deepEqual(requests.splice(0),[['focus',{role:'agentview'}],['focus',{role:'agentchat'}]],'a popped-out piece: its own window comes forward');
 roles.clear();ctx.arrangement.runId=undefined;ctx.selectedRun=undefined;
 const fresh=vm.runInNewContext(source,ctx);
 await fresh.jumpTo('agentView');assert.deepEqual(calls.pop(),['overseer.newAgent'],'no agent yet: the Agent view opens empty for a new agent');
 await fresh.pickJump();assert.equal(captured.items.find(i=>i.piece==='agentView').description,'');
 console.log('Jump to lists every piece with its icon and shortcut, no full form, and goes to each piece wherever it is PASS');
 // Every Jump To target is a command of its own in the palette, and Jump To… lists them.
 const cmds=JSON.parse(fs.readFileSync(path.join(__dirname,'../../extension/package.json'),'utf8')).contributes.commands;
 const want={'overseer.jumpTo':'Jump To…','overseer.jumpTo.hierarchy':'Jump to Hierarchy','overseer.jumpTo.chat':'Jump to Overseer Chat','overseer.jumpTo.agentView':'Jump to Agent View','overseer.jumpTo.agentChat':'Jump to Agent Chat','overseer.jumpTo.grid':'Jump to Agent Grid'};
 for(const [id,title] of Object.entries(want))assert(cmds.some(c=>c.command===id&&c.title===title&&c.category==='Overseer'),id);
 assert(text.includes('registerCommand(`overseer.jumpTo.${j.piece}`'),'each target command is registered');
 console.log('Jump To targets are palette commands PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
