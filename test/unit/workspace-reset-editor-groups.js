// Exercise real workspaceLayout with editor-group APIs as the host boundary.
const assert=require('assert'),Module=require('module');
let groups,layoutCalls,opened;
const tab=(viewType,label=viewType)=>({label,input:{viewType}});
const primary=()=>tab('overseer.center');
const inspection=()=>tab('overseer.inspection');
const source=()=>({label:'dirty.txt',isDirty:true,input:{uri:{scheme:'file',fsPath:'/fixture/dirty.txt'}}});
const vscode={ViewColumn:{One:1,Two:2},commands:{async executeCommand(command){if(command==='vscode.setEditorLayout'){layoutCalls++;groups=[{viewColumn:1,tabs:groups.flatMap(g=>g.tabs)},{viewColumn:2,tabs:[]}];}}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args)};
let Arrangement;try{({Arrangement}=require('../../extension/src/arrangement'))}finally{Module._load=load}
async function check(tabs,expected,{reset=true}={}){
 groups=tabs.map((tabs,i)=>({viewColumn:i+1,tabs}));layoutCalls=0;opened=[];
 const originals=groups.filter(g=>g.tabs.some(t=>!t.input.viewType)).map(g=>({group:g,tabs:g.tabs.filter(t=>!t.input.viewType)}));
 let center,empty;
 const move=(type,column)=>{
  const sources=groups.filter(group=>group.tabs.some(t=>t.input.viewType===type));
  for(const group of groups)group.tabs=group.tabs.filter(t=>t.input.viewType!==type);
  while(groups.length<column)groups.push({viewColumn:groups.length+1,tabs:[]});groups[column-1].tabs.push(tab(type));
  groups=groups.filter(group=>!sources.includes(group)||group.tabs.length);groups.forEach((group,i)=>{group.viewColumn=i+1});
  for(const [view,pane]of [['overseer.center',center],['overseer.inspection',empty]])if(pane?.panel){const actual=groups.find(group=>group.tabs.some(t=>t.input.viewType===view));if(actual)pane.panel.viewColumn=actual.viewColumn;}
  return groups.find(group=>group.tabs.some(t=>t.input.viewType===type)).viewColumn;
 };
 center={panel:groups.some(g=>g.tabs.some(t=>t.input.viewType==='overseer.center'))?{viewColumn:groups.find(g=>g.tabs.some(t=>t.input.viewType==='overseer.center')).viewColumn}:undefined,async open({column}){opened.push(column);this.panel ||= {};this.panel.viewColumn=move('overseer.center',column)}};
 empty={async open(column){this.panel ||= {};this.panel.viewColumn=move('overseer.inspection',column)}};
 const arrangement=Object.assign(Object.create(Arrangement.prototype),{center,grid:{},review:{manager:{panelFor(){}}},defaultWorkspace:true,mainGroups:()=>groups,empty});
 const result=await arrangement.workspaceLayout({reset});
 assert.deepEqual(result,expected);
 for(const original of originals){assert(groups.includes(original.group),'Reset retains each unrelated editor group');for(const t of original.tabs)assert(original.group.tabs.includes(t),'dirty editor identity and group remain intact')}
 assert.equal(layoutCalls,originals.length?0:reset||tabs.length<2?1:0,'only owned layout geometry may be reset');
}
(async()=>{
 await check([[source()],[primary()]],{inspection:2,conversation:3});
 await check([[source()],[source()],[inspection(),source()],[primary()]],{inspection:4,conversation:5});
 await check([[source()],[source()],[inspection()],[primary()]],{inspection:3,conversation:4});
 await check([[source()],[source()]],{inspection:3,conversation:4});
 await check([[source(),primary()],[source()]],{inspection:3,conversation:4});
 await check([[inspection()],[primary()]],{inspection:1,conversation:2});
 console.log('Actual workspace Reset preserves unrelated dirty editor groups and gathers owned panes: PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
