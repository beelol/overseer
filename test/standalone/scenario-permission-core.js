// Real shared host/client/daemon permission boundary. No editor or paid provider is launched.
// Native button interaction is separately qualified by scenario-permission.js.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),Module=require('module');
const shell=require('../../standalone/shell'),{artifactInput}=require('./artifact-input');
const {privateEnvironment}=require('./editor-support'),{countOwned}=require('./checked-processes');
async function run(){
 const input=process.env.OVERSEER_STANDALONE_TEST_BUILD;
 assert(input,'Supply an explicit isolated standalone build before creating a fixture.');
 const built=shell.manifest(input),qualified=await artifactInput(built,process.env);
 assert(built.connection==='isolated'&&built.distribution==='development','Permission core requires an isolated development artifact.');
 const sourceRoot=path.resolve(__dirname,'../..');
 const tree=revision=>cp.execFileSync('git',['rev-parse',revision+':daemon'],{cwd:sourceRoot,encoding:'utf8'}).trim();
 assert.strictEqual(tree(built.overseerCommit),tree('HEAD'),'Reused daemon source must exactly match current daemon tree.');
 process.env.OVERSEER_STANDALONE_TEST_BUILD=input;
 const {Session,until}=require('../ui/harness'),{DaemonClient}=require('../../extension/src/daemon-client');
 const load=Module._load;let handleRunMessage;
 try{Module._load=function(name,...args){return name==='vscode'?{workspace:{isTrusted:true}}:load.call(this,name,...args);};({handleRunMessage}=require('../../extension/src/run-actions'));}finally{Module._load=load;}
 const started=process.hrtime.bigint(),s=new Session('standalone-permission-core'),env=privateEnvironment(s,process.env);
 Object.assign(env,{PATH:path.dirname(process.execPath)+':/opt/homebrew/bin:/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
  OVERSEER_CLAUDE_PATH:path.join(sourceRoot,'fixtures/fake-harness/claude-fixture.js'),
  OVERSEER_HARNESS_ENV_PASSTHROUGH:'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_STDIN_LOG_DIR',
  CLAUDE_FIXTURE_MODE_FILE:path.join(s.root,'permission-mode'),FIXTURE_STDIN_LOG_DIR:path.join(s.root,'stdin')});
 for(const key of ['CODEX_HOME','CLAUDE_CONFIG_DIR','OPENCODE_CONFIG_DIR']){env[key]=path.join(env.HOME,key.toLowerCase());fs.mkdirSync(env[key],{recursive:true});}
 fs.mkdirSync(env.FIXTURE_STDIN_LOG_DIR);fs.mkdirSync(s.standalone.socketDir,{recursive:true,mode:0o700});s.baseEnv=()=>env;
 const result={criterion:'STANDALONE-AC-14',fullVerify:false,scope:'Actual two extension clients and shared permission handler against reused packaged daemon; native rendering untested',
  fixtureRoot:s.root,qualifiedArtifact:qualified.artifact,observedPayload:qualified.observedPayload,permissionCases:[],daemonTree:tree('HEAD'),driverSource:{root:sourceRoot,inputs:qualified.shared.fingerprintFiles(sourceRoot,['test/standalone/scenario-permission-core.js','test/standalone/artifact-input.js','test/standalone/editor-support.js','test/standalone/checked-processes.js','test/ui/harness.js','extension/src/run-actions.js','extension/src/daemon-client.js','fixtures/fake-harness/claude-fixture.js'])},checks:[],applicationLaunched:false};
 const check=(name,passed,detail)=>{result.checks.push({name,passed:!!passed,...(detail?{detail}:{})});assert(passed,name);s.note('PASS '+name,detail);};
 const clients=[],cleanupErrors=[];let error;
 try{
  s.install(qualified.artifact.file);
  const binary=s.daemonBinary();result.binarySha256=shell.sha256(binary);
  s.fixtureDaemon=cp.spawn(binary,['serve'],{cwd:s.root,env,stdio:['ignore',fs.openSync(path.join(s.evidence,'daemon.log'),'a'),fs.openSync(path.join(s.evidence,'daemon-error.log'),'a')]});
  const hello=await until(async()=>{try{return s.ctl('hello',{}, {wait:false});}catch{return null;}},Boolean,15000);
  check('exact private packaged daemon PID/home/socket',hello.pid===s.fixtureDaemon.pid&&hello.instance===shell.INSTANCE&&path.resolve(hello.data_dir)===path.resolve(s.home)&&hello.socket===s.standalone.socket);
  const repo=path.join(s.root,'repo');fs.mkdirSync(repo);fs.writeFileSync(path.join(repo,'README.md'),'permission fixture\n');
  const git=(...args)=>cp.execFileSync('git',args,{cwd:repo,env,stdio:'pipe'});
  git('init','-q','-b','main');git('config','user.name','Overseer Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('config','core.hooksPath','/dev/null');git('add','.');git('commit','-qm','fixture base');
  async function client(){const value=new DaemonClient(binary,m=>s.note(m),{env,pin:{socket:s.standalone.socket,instance:shell.INSTANCE}});clients.push(value);await value.start();return value;}
  const a=await client(),b=await client();
  check('both real extension clients join one private daemon',(await a.request('hello')).pid===hello.pid&&(await b.request('hello')).pid===hello.pid);
  const state=async()=>await a.request('state');
  const events=async id=>(await a.request('events.list',{run_id:id,limit:1000})).events;
  const retain=async(name,made)=>{const rows=await events(made.run.id);result.permissionCases.push({name,runId:made.run.id,initialRequestId:made.current.attention.request_id,events:rows.filter(e=>['permission','permission_answered'].includes(e.kind)).map(e=>({seq:e.seq,runId:e.run_id,kind:e.kind,requestId:e.payload.request_id,allow:e.payload.allow,always:e.payload.always,autoAllowed:e.payload.auto_allowed})),files:['perm.txt','one.txt','two.txt'].map(file=>{const at=path.join(made.workspace.path,file);return{file,present:fs.existsSync(at),...(fs.existsSync(at)?{sha256:shell.sha256(at)}:{})};})});};
  async function waiting(mode,title){
   fs.writeFileSync(env.CLAUDE_FIXTURE_MODE_FILE,mode);
   const made=await a.request('task.create',{repo,harness:'claude',prompt:'write the fixture file',title});
   const run=await until(async()=>{const run=(await state()).runs.find(r=>r.id===made.run.id);return run?.status==='waiting_for_user'?run:null;},Boolean,30000);
   assert(run.attention?.request_id&&!run.attention.typed_native,'this journey qualifies offered legacy Claude permission cards');
   return{...made,current:run};
  }
  const host=(connection,run)=>({client:connection,model:{run:id=>id===run.id?run:undefined,scheduleRefresh(){}}});
  const answer=(connection,run,fields)=>handleRunMessage(host(connection,run),run.id,{type:'permission',request_id:run.attention.request_id,...fields},()=>{});
  const finished=id=>until(async()=>{const run=(await state()).runs.find(r=>r.id===id);return run?.status==='completed'?run:null;},Boolean,30000);
  const once=await waiting('permission','Permission once');
  const race=await Promise.allSettled([answer(a,once.current,{allow:true}),answer(b,once.current,{allow:true})]);await finished(once.run.id);
  const onceEvents=(await events(once.run.id)).filter(e=>e.kind==='permission_answered');
  check('concurrent two-client Allow once claims exactly one decision',race.filter(r=>r.status==='fulfilled').length===1&&onceEvents.length===1&&onceEvents[0].payload.allow===true);
  check('Allow once performs the actual fixture write',fs.readFileSync(path.join(once.workspace.path,'perm.txt'),'utf8')==='allowed\n');
  await retain('once',once);
  const deny=await waiting('permission','Permission deny');await answer(b,deny.current,{allow:false});await finished(deny.run.id);
  check('Deny produces one durable denial and no file',(await events(deny.run.id)).filter(e=>e.kind==='permission_answered'&&e.payload.allow===false).length===1&&!fs.existsSync(path.join(deny.workspace.path,'perm.txt')));
  await retain('deny',deny);
  const session=await waiting('permission-twice','Permission session');assert(session.current.attention.always,'actual session rule must be offered');
  await answer(a,session.current,{allow:true,always:true});await finished(session.run.id);const sessionEvents=await events(session.run.id);
  check('session choice records owner decision and native session auto-allow',sessionEvents.some(e=>e.kind==='permission_answered'&&e.payload.always)&&sessionEvents.some(e=>e.kind==='permission'&&e.payload.auto_allowed==='allowed for this session'));
  check('session choice performs both fixture writes',['one.txt','two.txt'].every(file=>fs.existsSync(path.join(session.workspace.path,file))));
  await retain('session',session);
  const replacement=await waiting('permission-twice','Permission replacement');await answer(a,replacement.current,{allow:true});
  const next=await until(async()=>{const run=(await state()).runs.find(r=>r.id===replacement.run.id);return run?.attention?.request_id&&run.attention.request_id!==replacement.current.attention.request_id?run:null;},Boolean,20000);
  await assert.rejects(()=>answer(b,replacement.current,{allow:true}));
  check('stale first request cannot answer the replacement',(await events(next.id)).filter(e=>e.kind==='permission_answered').length===1&&!fs.existsSync(path.join(replacement.workspace.path,'two.txt')));
  b.dispose();await until(()=>!b.connected,Boolean,5000);await assert.rejects(()=>answer(b,next,{allow:true}),/not connected|connection lost/i);
  check('disconnected client cannot queue an approval',(await events(next.id)).filter(e=>e.kind==='permission_answered').length===1);
  const rejoined=await client();await answer(rejoined,next,{allow:false});await finished(next.id);
  check('reconnected client answers only the exact pending replacement',(await events(next.id)).filter(e=>e.kind==='permission_answered').length===2&&!fs.existsSync(path.join(replacement.workspace.path,'two.txt')));
  await retain('replacement-and-reconnect',replacement);
  result.fixtureScopePassed=true;
 }catch(e){error=e;result.failure={name:e.name,message:e.message};}finally{
  for(const client of clients)client.dispose();
  try{if(s.fixtureDaemon){s.stopDaemon();await until(()=>s.fixtureDaemon.exitCode!==null||s.fixtureDaemon.signalCode!==null,Boolean,10000);}}catch(e){cleanupErrors.push(e);}
  try{await until(()=>countOwned(s.root,env),n=>n===0,10000);check('all owned daemon/shim/harness processes stopped',countOwned(s.root,env)===0);}catch(e){cleanupErrors.push(e);}
  if(cleanupErrors.length)result.cleanupFailures=cleanupErrors.map(e=>({name:e.name,message:e.message}));
  result.secondsThroughCleanup=Number(process.hrtime.bigint()-started)/1e9;
  s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 }
 if(cleanupErrors.length)throw new AggregateError([...(error?[error]:[]),...cleanupErrors],'Permission workflow or checked cleanup failed');if(error)throw error;return result;
}
module.exports={run};if(require.main===module)run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
