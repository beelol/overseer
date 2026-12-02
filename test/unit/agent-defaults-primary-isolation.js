// Real launcher preference methods and ClientPreferences must not retarget primary chat.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const {ClientPreferences}=require('../../extension/src/client-preferences');
const source=fs.readFileSync(require.resolve('../../extension/src/task-launcher'),'utf8');
const begin=source.indexOf('  defaults()'),middle=source.indexOf('  async saveDefaults(',begin),end=source.indexOf('\n  /**',middle);
const defaults=vm.runInNewContext('({'+source.slice(begin,middle)+'}).defaults');
const saveDefaults=vm.runInNewContext('({'+source.slice(middle,end)+'}).saveDefaults');
const copy=value=>JSON.parse(JSON.stringify(value));
(async()=>{
 const primary={account:'primary-A',harness:'codex',model:'primary-model'};
 let stored={pins:[],manual:primary,agent_manual:{account:'agent-A',harness:'claude',model:'agent-model'}},local={repo:'/fixture/repo'};let writes=0;
 const context={globalState:{get:()=>copy(local),update:async(_key,value)=>{local=copy(value)}}};
 const model={state:{client_preferences:copy(stored)},all:{},emitter:{fire(){}}};
 const rpc={request:async(method,params)=>{assert.equal(method,'client.preferences.set');assert.deepEqual(Object.keys(params),['agent_manual'],'a direct Agent choice cannot publish a primary-route change');writes++;stored={...stored,...copy(params)};return copy(stored)}};
 model.clientPreferences=new ClientPreferences(rpc,model);const launcher={context,model,defaults,saveDefaults};
 assert.equal(defaults.call(launcher).account,'agent-A','primary account does not override direct-Agent defaults');
 await launcher.saveDefaults({routing:'manual',account:'agent-B',harness:'codex-app',model:'app-model'});
 assert.deepEqual(stored.manual,primary,'the independent primary route stays intact');assert.equal(stored.agent_manual.account,'agent-B');assert.equal(local.repo,'/fixture/repo');assert.equal(defaults.call(launcher).harness,'codex-app');
 const otherModel={state:{client_preferences:copy(stored)},all:{},emitter:{fire(){}}};otherModel.clientPreferences=new ClientPreferences(rpc,otherModel);
 assert.equal(defaults.call({...launcher,model:otherModel}).account,'agent-B','another client reads the shared Agent default rather than the primary route');
 const before=writes;await launcher.saveDefaults({routing:'auto',preferredHarness:'claude'});assert.equal(writes,before,'Auto choices do not broaden either manual route');
 console.log('Direct Agent defaults are shared independently of primary account/model and Auto choices PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
