// Exercise the actual move method across asynchronous native editor focus handoffs.
const assert = require('assert'), Module = require('module');
const tabGroups = { all: [], activeTabGroup: undefined };
let commands, scenario;
const vscode = { ViewColumn: { One: 1, Two: 2 }, window: { tabGroups }, commands: { executeCommand: async name => scenario.command(name) } };
const load = Module._load;
Module._load = function(name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { Arrangement } = require('../../extension/src/arrangement');
Module._load = load;
async function check({ initialChat = true, revealFails = false, switchDuringMove = false, replacePanel = false, alreadyRight = false } = {}) {
  commands = [];
  let chat = { input: { viewType: 'mainThreadWebview-overseer.center' } }, owner = { input: { uri: 'file:///private/dirty.txt' }, isDirty: true };
  const left = { viewColumn: 1, tabs: [chat, owner], activeTab: initialChat ? chat : owner }, right = { viewColumn: 2, tabs: [], activeTab: undefined };
  chat.group = left; owner.group = left; tabGroups.all = [left, right]; tabGroups.activeTabGroup = left;
  if (alreadyRight) {left.tabs=[owner];right.tabs=[chat];right.activeTab=chat;chat.group=right;if(initialChat)tabGroups.activeTabGroup=right;}
  const center = { focus: () => commands.push('chat-input') };
  const panel = { active: initialChat, viewColumn: alreadyRight ? 2 : 1, reveal(column,preserveFocus) {
    commands.push('reveal:' + column);
    assert.strictEqual(preserveFocus,true,'moving the exact panel must preserve native keyboard ownership');
    if(revealFails)return;
    assert.strictEqual(column,2);commands.push('owned-panel-move');
    const prior=chat;left.tabs=left.tabs.filter(t=>t!==prior);
    // The public reveal moves the exact panel and replaces its native Tab object.
    chat={input:prior.input,group:right};right.tabs.push(chat);right.activeTab=chat;panel.viewColumn=2;
    if(initialChat)tabGroups.activeTabGroup=right;
    if(switchDuringMove){panel.active=false;left.activeTab=owner;tabGroups.activeTabGroup=left;}
    if(replacePanel)center.panel={active:true,reveal(){commands.push('replacement-reveal');}};
  } };
  center.panel = panel;
  scenario = { async command(name) {
    commands.push(name);
    assert.notStrictEqual(name,'workbench.action.moveEditorToRightGroup','active-editor movement cannot target an owned panel safely');
  } };
  const arrangement = Object.assign(Object.create(Arrangement.prototype), { center, log() {} });
  const timer = global.setTimeout;
  global.setTimeout = fn => queueMicrotask(fn); // Poll scheduling only; no native timing assertion is changed.
  try { await arrangement.moveChatRight(); } finally { global.setTimeout = timer; }
  assert(owner.isDirty && left.tabs.includes(owner), 'unrelated dirty owner tab is retained');
  if(!initialChat)assert.strictEqual(tabGroups.activeTabGroup.activeTab,owner,'background panel movement keeps the selected owner editor');
  return [...commands];
}
(async () => {
  const cases = [
    ['already placed chat preserves native picker keyboard focus', {alreadyRight:true}, calls=>assert.deepStrictEqual(calls,[],'active chat tab with native QuickPick requires no reveal, move, or chat focus')],
    ['already placed chat preserves another owner editor', {alreadyRight:true,initialChat:false}, calls=>assert.deepStrictEqual(calls,[],'background no-op layout cannot refocus the first editor group')],
    ['failed native reveal', { initialChat: false, revealFails: true }, calls => assert(!calls.includes('workbench.action.moveEditorToRightGroup') && !calls.includes('workbench.action.focusFirstEditorGroup'), 'failed reveal must not move/focus the current owner editor')],
    ['owner focuses another editor during move', { switchDuringMove: true }, calls => assert(!calls.includes('chat-input') && !calls.includes('workbench.action.focusFirstEditorGroup'), 'lost operation focus must not restore the stale chat snapshot')],
    ['primary replaced during move', { replacePanel: true }, calls => assert(!calls.includes('replacement-reveal') && !calls.includes('chat-input'), 'replacement primary cannot inherit the old operation focus')],
    ['typing continues after owned move', {}, calls => assert(calls.includes('chat-input'))],
    ['owner editor retains focus during exact background move', { initialChat: false }, calls => assert(calls.includes('owned-panel-move') && !calls.includes('chat-input') && !calls.includes('workbench.action.focusFirstEditorGroup'))]
  ];
  // The complete first-edit split can blur the input AFTER moveChatRight restored it.
  for(const defaultWorkspace of [false,true])for (const change of ['none','owner','replacement']) {
    const events=[], panel={active:true}, center={panel,focus:(target,options)=>events.push({target,options})};
    const changed=()=>{if(change==='owner')panel.active=false;if(change==='replacement')center.panel={active:true};};
    const arrangement=Object.assign(Object.create(Arrangement.prototype),{
      center,defaultWorkspace,current:'chat',beside:()=>false,review:{open:async()=>events.push('review'),present:async()=>{events.push('review');return{loaded:Promise.resolve()};},manager:{shells:new Map(),closeShells(){}}},
      workspaceLayout:async()=>{events.push('columns');return{inspection:1,conversation:2};},
      closeReviews:async()=>{events.push('closed');if(defaultWorkspace)changed();},
      moveChatRight:async()=>events.push('move'),fitChat:async()=>{events.push('fit');changed();},persist(){}
    });
    scenario={command:async()=>events.push('layout')};
    await arrangement.split('direct');
    const restore=events.find(x=>x?.options?.restoreOnly);
    if(change==='none') {assert(restore,'restore typing after the FINAL layout change');assert(events.indexOf(restore)>events.indexOf(defaultWorkspace?'closed':'fit'));}
    else assert(!restore,'a later owner selection or replacement cancels the old focus snapshot');
  }
  const failures = [];
  for (const [name, options, verify] of cases) { try { verify(await check(options)); console.log('PASS ' + name); } catch (error) { failures.push(name + ': ' + error.message); } }
  assert.deepStrictEqual(failures, []);
})().catch(error => { console.error(error); process.exitCode = 1; });
