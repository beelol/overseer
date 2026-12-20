const assert = require('assert');
const { ModelDiscovery, normalize, readCLI } = require('../../extension/src/model-discovery');
(async () => {
 const rows=normalize([{model:'model-b',is_default:false},{model:'model-a-sol',is_default:true}]);
 assert.deepEqual(rows.map(m=>m.id),['model-a-sol','model-b']);
 const claude=normalize([{value:'sonnet',displayName:'Sonnet',resolvedModel:'claude-sonnet-real'},{value:'default',resolvedModel:'claude-default-real'},{value:'haiku'}]);
 assert.equal(claude[0].id,''); assert.equal(claude[0].resolved,'claude-default-real');
 assert.equal(claude[1].id,'sonnet');
 assert.deepEqual(normalize([{model:'bad name'},{model:'valid'},{model:'valid'}]).map(m=>m.id),['valid']);
 // A model's efforts as the daemon's Codex catalogue reports them (model/list, per model).
 const codex=normalize([{model:'gpt-6-luna',efforts:['low','medium','high','xhigh','max'],default_effort:'medium',is_default:false},{model:'odd',efforts:['ok','Not Valid',7]}]);
 assert.deepEqual(codex[0].efforts,['low','medium','high','xhigh','max']);
 assert.equal(codex[0].defaultEffort,'medium');
 assert.deepEqual(codex[1].efforts,['ok']); assert.equal('efforts' in claude[0],false,'no efforts when none are reported');
 let reads=0, now=0;
 const client={request:async(method)=>{reads++;assert.equal(method,'auto.models.refresh');return {catalog:{models:[{model:'actual-sol',is_default:true}]}}}};
 const discovery=new ModelDiscovery(client,()=>now);
 const a={id:'personal',harnesses:['codex'],installed:true,signedIn:true};
 const [first,second]=await Promise.all([discovery.read(a),discovery.read(a)]);
 assert.equal(reads,1);assert.equal(first.models[0].id,'actual-sol');assert.deepEqual(first,second);
 await discovery.read(a);assert.equal(reads,1);
 now=300001; client.request=async()=>{reads++;throw Error('offline')};
 const old=await discovery.read(a);assert.equal(old.models[0].id,'actual-sol');assert.equal(old.stale,true);
 await discovery.read(a);assert.equal(reads,2,'no retry loop');
 const fs=require('fs'),os=require('os'),path=require('path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'overseer-model-fixture-'));
 try {
  const program=path.join(dir,'claude-fixture'),log=path.join(dir,'input.json');
  fs.writeFileSync(program, '#!/usr/bin/env node\n'+
   'const fs=require("fs");let text="";process.stdin.on("data",b=>{text+=b;if(text.includes("\\n")){const r=JSON.parse(text.trim());fs.writeFileSync(process.env.FIXTURE_INPUT,text);console.log(JSON.stringify({type:"control_response",response:{request_id:r.request_id,subtype:"success",response:{models:[{value:"default",resolvedModel:"real-default"},{value:"real-model"}]}}}));}});');
  fs.chmodSync(program,0o700);
  const models=await readCLI(program,'claude',{FIXTURE_INPUT:log},2000);
  assert.equal(models[1].value,'real-model');
  const request=JSON.parse(fs.readFileSync(log,'utf8'));
  assert.equal(request.type,'control_request');assert.equal(request.request.subtype,'initialize');
  assert(!request.message && !request.prompt,'discovery sends no user prompt');
 fs.writeFileSync(program,'#!/usr/bin/env node\nsetInterval(()=>{},1000);');
  await assert.rejects(readCLI(program,'claude',{},50),/timed out/);
 } finally {fs.rmSync(dir,{recursive:true,force:true})}
 // Antigravity: the daemon's catalog of what agy offered the account check's no-turn session
 // (recorded session/new): its model option with agy's name, and its thought levels as efforts.
 const opened=fs.readFileSync(path.join(__dirname,'../../fixtures/transcripts/antigravity-acp/session.jsonl'),'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l))
  .find(r=>r.dir==='in'&&r.msg.result&&r.msg.result.configOptions).msg.result;
 const option=id=>opened.configOptions.find(o=>o.id===id), values=o=>o.options.map(v=>({id:v.value,name:v.name}));
 const catalog={models:values(option('model')),model:option('model').currentValue,efforts:values(option('thought_level')),effort:option('thought_level').currentValue,tier:opened._meta.antigravity.tier.name};
 const agyAccount={id:'agy',installed:true,harnesses:['antigravity']};
 const asked=[];
 const agyModels=await new ModelDiscovery({request:async(method,params)=>{asked.push([method,params]);return {catalog};}}).collect(agyAccount);
 assert.deepEqual(agyModels,[{id:'gemini-4-hydrogen',label:'Gemini 4 Hydrogen',resolved:undefined,isDefault:false,efforts:['low','medium','high','xhigh']}]);
 assert.deepEqual(asked,[['antigravity.catalog',{profile_id:'agy'}]],'no agy process and no name parsing in the extension');
 await assert.rejects(new ModelDiscovery({request:async()=>({catalog:null})}).collect(agyAccount),/not reported its models yet/);
 // Read while agy had not answered yet (signed out): asked again a few seconds later, not after five minutes.
 let clock=1000,reported=null;
 const soon=new ModelDiscovery({request:async()=>({catalog:reported})},()=>clock);
 assert.deepEqual((await soon.read(agyAccount)).models,[]);
 reported=catalog; clock+=1000;
 assert.deepEqual((await soon.read(agyAccount)).models,[],'not asked again at once');
 clock+=5000;
 assert.deepEqual((await soon.read(agyAccount)).models.map(m=>m.id),['gemini-4-hydrogen'],'the list agy gave once signed in');
 const Module=require('module'),load=Module._load;
 Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args)};
 const {TaskLauncher}=require('../../extension/src/task-launcher');Module._load=load;
 const launcher=new TaskLauncher({},client,{accounts:[{id:'personal'}],profileStatus:new Map()},async()=>{});
 launcher.modelDiscovery.cache.set('personal',first);
 assert.strictEqual(launcher.accounts()[0].modelCatalog,first,'dashboard state refresh retains catalogs');
 // An account added after the composer loaded (STANDALONE-AC-13): one background read, then the views hear of it.
 let added=0,told=0,release;
 const gate=new Promise(r=>release=r);
 const later=new TaskLauncher({},{request:async()=>{added++;await gate;return {catalog:{models:[{model:'new-sol',is_default:true}]}}}},
  {accounts:[{id:'added',harnesses:['codex']},{id:'absent',harnesses:['codex']}],profileStatus:new Map([['added',{installed:true}],['absent',{installed:false}]])},async()=>{});
 const notify=()=>told++;
 assert.equal(later.accounts()[0].modelCatalog,undefined);later.discoverNewCatalogs(notify);later.discoverNewCatalogs(notify);later.accounts();
 assert.equal(added,1,'one read however often accounts refresh; none for an uninstalled harness');
 release();await later.modelDiscovery.pending.get('added');await new Promise(r=>setImmediate(r));
 assert.equal(told,1);assert.equal(later.accounts()[0].modelCatalog.models[0].id,'new-sol');
 const failing=new TaskLauncher({},{request:async()=>{added++;throw Error('offline')}},{accounts:[{id:'f',harnesses:['codex']}],profileStatus:new Map([['f',{installed:true}]])},async()=>{});
 failing.discoverNewCatalogs(()=>{});await failing.modelDiscovery.pending.get('f');await new Promise(r=>setImmediate(r));failing.discoverNewCatalogs(()=>{});failing.discoverNewCatalogs(()=>{});
 assert.equal(added,2,'a failed read is kept for its interval, never retried in a loop');
 console.log('model discovery: passed');
})().catch(e=>{console.error(e);process.exitCode=1});
