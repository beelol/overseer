// Pinned stock Git methods + actual driver closure, inert cached model/UI boundary only.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),crypto=require('crypto');
const {strictUntil}=require('../standalone/scenario-editor'),{fixtureGitReady,inspectScmInput,inspectScmResource}=require('../standalone/editor-fields'),pin=require('../standalone/pinned-find-ui.json');
for(const key of ['gitStageAllMethod','gitUnstageAllMethod','gitRefreshMethod','gitWhenIdleMethod','gitUpdateWhenIdleMethod','gitSelectionThen'])assert.strictEqual(crypto.createHash('sha256').update(pin[key]).digest('hex'),pin[key+'Sha256']);
const d={workspace:{getConfiguration(){return{get:()=> 'mixed'};}},Uri:{file:fsPath=>({fsPath})}};
const method=(key,name,context={})=>vm.runInNewContext('({'+pin[key]+'})',{d,...context})[name];
const stage=method('gitStageAllMethod','stageAll'),unstage=method('gitUnstageAllMethod','unstageAll'),refresh=method('gitRefreshMethod','refresh');
function model(){let index='',adds=0,refreshes=0;const repository={root:'/private/tmp/inert/repo',workingTreeGroup:{resourceStates:[]},untrackedGroup:{resourceStates:[]},async add(values){adds++;assert.strictEqual(values.length,1);assert.strictEqual(values[0].fsPath,this.root+'/edit.txt');index='edit.txt';},async revert(values){assert.strictEqual(values.length,0);index='';},async refresh(){refreshes++;this.workingTreeGroup.resourceStates=index?[]:[{resourceUri:{fsPath:this.root+'/edit.txt'}}];}};return{repository,get index(){return index;},get adds(){return adds;},get refreshes(){return refreshes;}};}
async function pinnedDeferral(){
 const m=model(),native={focused:false},listeners=[];let status=0;
 const context={_:{window:{state:native,onDidChangeWindowState:listener=>listeners.push(listener)}},$e:(event,predicate)=>listener=>event(value=>{if(predicate(value))listener(value);}),Ki:event=>new Promise(resolve=>event(resolve)),$R:async()=>{}};
 const waiting={operations:{isIdle:()=>true},status:async()=>{status++;},whenIdleAndFocused:method('gitWhenIdleMethod','whenIdleAndFocused',context)};
 const pending=method('gitUpdateWhenIdleMethod','updateWhenIdleAndWait',context).call(waiting);await Promise.resolve();await stage(m.repository);assert.strictEqual(m.adds,0,'actual cached-empty stageAll performs no add');assert.strictEqual(status,0,'actual native-inactive refresh remains deferred despite any DOM emulation');
 const selection=vm.runInNewContext('('+pin.gitSelectionThen+')',{r:()=>stage(m.repository),s:[]});await selection(undefined);assert.strictEqual(m.adds,0,'actual cancelled picker dispatch performs no handler');
 await refresh(m.repository);await selection(m.repository);assert.strictEqual(m.refreshes,1);assert.strictEqual(m.index,'edit.txt','normal actual refresh command makes cached changes available for actual stageAll');native.focused=true;for(const listener of listeners)listener(native);await pending;assert.strictEqual(status,1);
}
async function driver(mode='normal',command='git.stageAll'){
 const source=fs.readFileSync(path.join(__dirname,'../standalone/scenario-editor.js'),'utf8'),start=source.indexOf('const gitUi=async'),end=source.indexOf("\n   await gitUi('git.stageAll'",start);assert(start>=0&&end>start);
 const m=model();if(command==='git.unstageAll'){await m.repository.refresh();await stage(m.repository);}let clock=0,last,events=[],rowReady=true;const result={};
 const empty=()=>({workingTree:[],index:[],untracked:[]});const packet=()=>({hostFocused:false,observerPid:1234,git:{configured:true,main:{workingTree:m.repository.workingTreeGroup.resourceStates.map(()=>({file:'edit.txt',status:5})),index:m.index?[{file:'edit.txt',status:0}]:[],untracked:[]},companion:{...empty(),untracked:[{file:'agent.txt',status:7}]}}});
 const choose=vm.runInNewContext('('+pin.gitSelectionThen+')',{r:repo=>last==='git.refresh'?refresh(repo):last==='git.unstageAll'?unstage(repo):stage(repo),s:[]});
 const gitUi=vm.runInNewContext('(()=>{'+source.slice(start,end)+';return gitUi;})()',{assert,path,fs:{realpathSync:p=>p},Date:{now:()=>clock},s:{root:'/private/tmp/inert'},created:{workspace:{path:'/private/tmp/inert/private/editor-companion'}},repo:'/private/tmp/inert/repo',requestedGitRoots:['file:///private/tmp/inert/repo','file:///private/tmp/inert/private/editor-companion'],observerReady:{observerPid:1234},result,fixtureGitReady,inspectScmInput,inspectScmResource,
  async post(command,args,ms){assert(ms<=30000);last=command;events.push(command);clock+=5;},
  cdp:{async waitFor(expression,ms,label){assert(ms<=30000);events.push(label);if(label.includes('resource')&&mode==='no-row')throw Error('actual resource missing');return true;}},
  async selectFixtureRepository(cdp,main,companion,budget){assert.strictEqual(main,'repo');assert.strictEqual(companion,'editor-companion');budget.remaining();await choose(mode==='cancel-refresh'&&last==='git.refresh'||mode==='cancel-stage'&&last==='git.stageAll'?undefined:m.repository);clock+=mode==='late'?30001:5;},
  async snapshot(predicate,ms){assert(ms<=30000);const value=packet();assert(predicate(value),'cached readiness refused');return value;},
  until:(...args)=>strictUntil(async get=>get(),...args),git(...args){assert.deepStrictEqual(args,['diff','--cached','--name-only']);return mode==='extra-index'?'edit.txt\nagent.txt':m.index;}
 });
 if(mode==='normal'){await gitUi(command,command==='git.stageAll'?'edit.txt':'');assert.strictEqual(m.refreshes,command==='git.unstageAll'?2:1);assert.strictEqual(result.gitRefreshes.length,1);assert(events.indexOf('git.refresh')<events.indexOf(command));}
 else{await assert.rejects(()=>gitUi(command,'edit.txt'),/cached readiness|resource missing|required native editor observation|shared30s/);if(['cancel-refresh','no-row','late'].includes(mode))assert(!events.includes('git.stageAll'),'unready model/rendering cannot trigger staging');}
}
(async()=>{await pinnedDeferral();await driver();await driver('normal','git.unstageAll');for(const mode of ['cancel-refresh','cancel-stage','no-row','extra-index','late'])await driver(mode);console.log('actual pinned cached/deferred/cancelled Git methods and real-UI refresh gate preserve exact index/shared30s: PASS');})().catch(error=>{console.error(error);process.exitCode=1;});
