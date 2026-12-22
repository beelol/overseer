'use strict';
const assert=require('assert/strict'),fs=require('fs'),path=require('path');
const {install,client}=require('../ui/host-api'),{start}=require('../ui/host-probe/extension');
(async()=>{
 const root=fs.mkdtempSync('/private/tmp/ovs-ui-hostprobe'),run='ta-'+process.pid+'-hostprobeunit';fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({run,pid:process.pid}));let probe;
 try{
  assert.throws(()=>install({root,extensions:path.join(root,'extensions'),ownerDaemon:true}),/owner daemon/);
  assert.throws(()=>install({root,extensions:'/private/tmp/foreign-extensions'}),/escaped/);
  fs.symlinkSync('/private/tmp',path.join(root,'escape'));
  assert.throws(()=>install({root,extensions:path.join(root,'escape','extensions')}),/symlink/);
  const api=install({root,extensions:path.join(root,'extensions')}),config=JSON.parse(fs.readFileSync(api.fixture));assert(fs.statSync(api.vsix).size>0);
  let invoked=0,finishCommand;const pending=new Promise(resolve=>finishCommand=resolve);
  const extensions={all:[{id:'beelol.overseer',packageJSON:{contributes:{commands:[{command:'overseer.openCenter',title:'Open Overseer View',category:'Overseer'},{command:'overseer.hiddenOne',title:'Hidden'}],menus:{commandPalette:[{command:'overseer.hiddenOne',when:'false'}]}}}},{id:'vscode.loc',packageJSON:{contributes:{commands:{command:'workbench.x',title:{value:'Localized',original:'Localized'}}}}},{id:'none',packageJSON:{}}]};
  probe=start({extensions,commands:{getCommands:async filter=>{assert.equal(filter,true);return['overseer.openCenter','workbench.action.reloadWindow']},executeCommand(id,...args){invoked++;assert.equal(id,'overseer.agents.focus');assert.deepEqual(args,['sentinel']);return pending}},window:{tabGroups:{all:[{viewColumn:1,tabs:[{label:'Agent: exact actor',isActive:true,isDirty:false,isPinned:true,isPreview:false,input:{viewType:'overseer.review',uri:{toString:()=> 'overseer-agent:/exact-actor'}}}]}]}}},config);
  await probe.ready;assert.equal(fs.statSync(config.socket).mode&0o777,0o600);
  const denied=client({...config,auth:'0'.repeat(48)});await assert.rejects(denied.call('begin',{command:'overseer.agents.focus',args:[]}),/authorization refused/);assert.equal(invoked,0);
  await assert.rejects(api.begin('arbitrary.eval',['bad']),/Unsupported/);assert.equal(invoked,0);
  const ticket=await api.begin('overseer.agents.focus',['sentinel']);assert.equal(invoked,1);
  for(let i=0;i<3;i++)assert.equal((await api.call('result',{ticket})).state,'pending');assert.equal(invoked,1,'read-only completion polling never replays the actual command');
  const completing=api.finish(ticket);finishCommand();await completing;
  await assert.rejects(api.call('result',{ticket}),/Unknown/);assert.equal(invoked,1);
  assert.deepEqual(await api.tabs(),[{label:'Agent: exact actor',active:true,dirty:false,pinned:true,preview:false,column:1,uri:'overseer-agent:/exact-actor',viewType:'overseer.review'}]);
  await assert.rejects(api.call('eval',{source:'process.exit()'}),/Unsupported/);
  assert.deepEqual(await api.commands(),{contributed:[
   {id:'overseer.openCenter',title:'Open Overseer View',category:'Overseer',hidden:false,extension:'beelol.overseer'},
   {id:'overseer.hiddenOne',title:'Hidden',category:'',hidden:true,extension:'beelol.overseer'},
   {id:'workbench.x',title:'Localized',category:'',hidden:false,extension:'vscode.loc'}],registered:['overseer.openCenter','workbench.action.reloadWindow']},'palette titles come from every manifest, hidden ones marked');
  await assert.rejects(api.begin('vscode.executeCommand',[]),/Unsupported/,'only Overseer and workbench command ids, and the few named ones a test fires as an extension would, run');await assert.rejects(api.begin('git.push',[]),/Unsupported/);await assert.rejects(api.begin('vscode.openX',[]),/Unsupported/,'a named id matches whole, never as a prefix');
  // A second window of the same app starts its own probe on the same socket: it stays idle and
  // the first window keeps answering. A socket a dead host left behind is reclaimed.
  const second=start({extensions,commands:{executeCommand(){throw Error('second window must not run commands')}},window:{tabGroups:{all:[]}}},config);
  await second.ready;assert.equal((await api.tabs()).length,1,'the first window still answers');await second.dispose();
  assert.equal((await api.tabs()).length,1,'an idle probe leaves the owner socket alone when disposed');
  await probe.dispose();probe=undefined;fs.writeFileSync(config.socket,'');
  let reloads=0;
  probe=start({extensions,commands:{executeCommand(id){if(id==='workbench.action.reloadWindow')reloads++}},window:{tabGroups:{all:[]}}},config);
  await probe.ready;api.reset();
  assert.deepEqual(await api.tabs(),[],'a stale socket file is reclaimed by the next host');
  // Reload starts a replacement host before the old one has finished shutting down.
  const old=probe;
  await api.begin('workbench.action.reloadWindow');
  assert.equal(reloads,1);
  probe=start({extensions,window:{tabGroups:{all:[{tabs:[{label:'Agent grid'}]}]}}},config);
  try{
   await probe.ready;api.reset();
   assert.equal((await api.tabs())[0]?.label,'Agent grid','the reloaded window owns the probe immediately');
  }finally{await old.dispose()}
  assert.equal((await api.tabs())[0]?.label,'Agent grid','late shutdown leaves the new listener intact');
  console.log('Native host API: private install/auth, real completion, no replay, exact tab identity, palette command table and one owner per socket PASS');
 }finally{if(probe)await probe.dispose();fs.rmSync(root,{recursive:true,force:true})}
})().catch(error=>{console.error(error);process.exitCode=1});
