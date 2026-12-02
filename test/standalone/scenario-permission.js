// One shared focused permission journey, using only fresh marked Session profiles/local fixtures.
// The standalone entry requires an isolated dev artifact; official entry is separate and explicit.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {delay}=require('../ui/cdp');
const {permissionMode,permissionPoint,permissionEnvironment}=require('./permission-support');
const {countOwned}=require('./checked-processes');

async function webviewPoint(cdp,frame,selector){
 const inner=await frame.eval(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled||!e.checkVisibility())return null;const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(!hit||!e.contains(hit)||r.width<=0||r.height<=0)return null;return{x:r.left+r.width/2,y:r.top+r.height/2,w:innerWidth,h:innerHeight};})()`);
 const frames=await cdp.evalWorkbench('[...document.querySelectorAll("iframe.webview")].map(f=>{const r=f.getBoundingClientRect();return{x:r.left,y:r.top,w:r.width,h:r.height,src:f.src};}).filter(r=>r.w>0&&r.h>0)');
 return permissionPoint(inner,frames,frame.context.origin);
}
async function eventually(fn,timeout=30000){
 const end=Date.now()+timeout;let error;
 while(Date.now()<end){try{return await fn();}catch(e){error=e;await delay(150);}}
 throw error||Error('Permission fixture timed out');
}
async function run({official=false}={}){
 const mode=permissionMode(process.env,official);
 if(mode.build)process.env.OVERSEER_STANDALONE_TEST_BUILD=mode.build;
 let bound;
 if(mode.build){const built=require('../../standalone/shell').manifest(mode.build);bound=await require('./artifact-input').artifactInput(built,process.env);bound.built=built;}
 if(mode.vsix){assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(mode.vsix)).digest('hex'),mode.sha256,'official reference artifact hash must match before any profile/app creation');process.env.OVERSEER_CODE=mode.code;}
 const {Session,makeRepo,until}=require('../ui/harness');
 const s=new Session(official?'official-permissions':'standalone-permissions',{temporarySecrets:true});
 const env={...permissionEnvironment(s,process.env),OVERSEER_UI_REQUIRE_HIDDEN:'1'};s.baseEnv=()=>({...env});
 const result={criterion:'STANDALONE-AC-14',scope:'Exact native Agent Audit→Chat: once/session/deny/duplicate/reconnect/replaced requests',fullVerify:false,client:official?'official-vscode':'standalone',...(bound?{source:bound.built.overseerCommit,qualifiedArtifact:bound.artifact,observedPayload:bound.observedPayload}:{}),...(official?{officialReferenceVsixSha256:mode.sha256,officialCode:mode.code}:{}),checks:[]};
 const sourceRoot=path.resolve(__dirname,'../..');result.driverInputs=['test/standalone/scenario-permission.js','test/standalone/permission-support.js','test/standalone/artifact-input.js','test/standalone/editor-support.js','test/standalone/checked-processes.js','test/ui/harness.js','test/ui/cdp.js','test/ui/quiet-launch.js'].map(file=>({path:file,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceRoot,file))).digest('hex')}));
 const check=(name,passed,detail)=>{result.checks.push({name,passed:!!passed,detail});assert.ok(passed,name);s.note('PASS '+name,detail);};
 const fixture=makeRepo(path.join(s.root,'repo'),{dirty:false}),modeFile=path.join(s.root,'permission-mode');
 const rpc=async(method,params={})=>s.ctl(method,params);
 let cdp,error;const cleanupErrors=[];
 try{
  const empty=env.HOME;
  const codex=path.join(empty,'codex'),claude=path.join(empty,'claude'),opencode=path.join(empty,'opencode');
  for(const dir of [codex,claude,opencode])fs.mkdirSync(dir,{recursive:true});
  const stdin=path.join(s.root,'fixture-stdin');fs.mkdirSync(stdin,{recursive:true});
  Object.assign(env,{CODEX_HOME:codex,CLAUDE_CONFIG_DIR:claude,OPENCODE_CONFIG_DIR:opencode});
  s.settings({'overseer.agent.openIn':'audit','overseer.sideBar.openOnStartup':true});
  s.install(mode.vsix||bound.artifact.file);
  if(official){
   const api=require('../../standalone/shared-receipt-reader').load(process.env.OVERSEER_SHARED_SOURCE_ROOT).api;
   const artifact=await api.artifact(mode.vsix),folders=fs.readdirSync(s.extensions).filter(name=>name.startsWith('beelol.overseer-'));
   assert(folders.length===1,'one exact private reference extension required');
   const installed=path.join(s.extensions,folders[0]);result.installedRuntimeBindings=[];
   for(const file of ['src/run-actions.js','src/daemon-client.js','src/command-center.js','media/conversation.js','media/pending-requests.js','bin/overseerd-darwin-arm64']){
    const expected=artifact.members.find(member=>member.path==='extension/'+file),observed=crypto.createHash('sha256').update(fs.readFileSync(path.join(installed,file))).digest('hex');
    assert(expected&&observed===expected.sha256,'installed official reference runtime differs: '+file);result.installedRuntimeBindings.push({path:file,sha256:observed});
   }
  }
  s.launch(fixture,{...env,OVERSEER_TEST_SYSTEM_HOME:empty,
   OVERSEER_CLAUDE_PATH:path.resolve(__dirname,'../../fixtures/fake-harness/claude-fixture.js'),
   OVERSEER_CODEX_PATH:'/nonexistent/fixture-disabled',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-disabled',
   CODEX_HOME:codex,CLAUDE_CONFIG_DIR:claude,OPENCODE_CONFIG_DIR:opencode,
   OVERSEER_HARNESS_ENV_PASSTHROUGH:'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_MODE_FILE,FIXTURE_STDIN_LOG_DIR',
   CLAUDE_FIXTURE_MODE:'permission',CLAUDE_FIXTURE_MODE_FILE:modeFile,FIXTURE_STDIN_LOG_DIR:stdin,
   OVERSEER_GATEWAY_MDNS:'off',OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_OLLAMA_URL:'http://127.0.0.1:9'});
  cdp=await s.connect();
  const readinessEnd=Date.now()+60000;
  // Official Code starts the private daemon during extension activation.
  if(official)await s.waitOnline(60000);
  const hidden=await s.quiet.main("require('electron').BrowserWindow.getAllWindows().map(w=>({id:w.id,opacity:w.getOpacity()}))");
  check('exact private permission workbench remains hidden',hidden.length===1&&hidden[0].opacity===0,hidden);
  const hello=await rpc('hello');
  check('daemon home is the exact private fixture home',path.resolve(hello.data_dir)===path.resolve(s.home));
  if(s.standalone){
   check('standalone daemon identity and process are the exact private instance',hello.instance===require('../../standalone/shell').INSTANCE&&hello.pid===s.fixtureDaemon.pid&&path.resolve(hello.socket)===path.resolve(s.standalone.socket),{instance:hello.instance,pid:hello.pid});
  }
  await cdp.waitFor(`document.querySelector('.part.sidebar')?.textContent.includes('Overseer')`,Math.max(1,readinessEnd-Date.now()),'Overseer sidebar');
    async function permissionCase(mode, title) {
      fs.writeFileSync(modeFile, mode);
      const created = await rpc('task.create', { repo: fixture, harness: 'claude', prompt: 'write the fixture file', title });
      const id = created.run.id;
      await eventually(async () => { const state = await rpc('state'); assert.strictEqual(state.runs.find(r => r.id === id)?.status, 'waiting_for_user'); return true; }, 30000);
      await s.selectRun(id);
      const panel = await cdp.webview(`document.body.dataset.nativePresentation === '1' && document.body.dataset.runId === ${JSON.stringify(id)} && !!document.getElementById('view-mode')`, 30000);
      await panel.waitFor(`document.body.dataset.rendererState === 'ready'`, 30000);
      assert.strictEqual(await panel.eval('document.body.dataset.runId'),id,'permission actions must stay bound to the exact actual native Agent');
      await panel.waitFor(`document.body.dataset.view === 'chat'`,10000);
      await panel.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
      await panel.waitFor(`document.body.dataset.view === 'chat' && !!document.querySelector('.perm-card.pending')`, 20000);
      return { created, id, panel };
    }
    const eventsFor = async id => (await rpc('events.list', { run_id:id, limit:1000 })).events;
    const finished = id => eventually(async () => { const state=await rpc('state'); assert.strictEqual(state.runs.find(r=>r.id===id)?.status,'completed'); return true; },30000);
    const click = async (panel, kind) => { const at=await webviewPoint(cdp,panel,`.perm-card.pending button[data-permission="${kind}"]`); await cdp.click(at.x,at.y); };

    const once = await permissionCase('permission', 'Standalone Allow once');
    const offered=await once.panel.eval(`[...document.querySelectorAll('.perm-card.pending button')].map(b=>b.textContent)`);
    check('current bound Agent Chat offers actual permission controls',offered.includes('Allow once')&&offered.includes('Deny'),offered);
    await s.screenshot('permission-pending');
    const at=await webviewPoint(cdp,once.panel,'.perm-card.pending button[data-permission="allow"]');
    await cdp.click(at.x,at.y);await cdp.click(at.x,at.y);await finished(once.id);
    const onceDecisions=(await eventsFor(once.id)).filter(e=>e.kind==='permission_answered');
    check('rapid Allow once double click grants exactly one authority',onceDecisions.length===1&&onceDecisions[0].payload.allow===true,onceDecisions.map(e=>e.payload));
    check('Allow once performs the requested edit',fs.readFileSync(path.join(once.created.workspace.path,'perm.txt'),'utf8')==='allowed\n');
    await once.panel.waitFor(`[...document.querySelectorAll('.perm-head')].some(h=>h.textContent.includes('Allowed'))`,10000);
    await s.screenshot('permission-allowed');

    const deny = await permissionCase('permission', 'Standalone Deny');
    await click(deny.panel,'deny');await finished(deny.id);
    const denied=(await eventsFor(deny.id)).filter(e=>e.kind==='permission_answered');
    check('rendered Deny reaches its authoritative run once',denied.length===1&&denied[0].payload.allow===false,denied.map(e=>e.payload));
    check('Deny does not perform the edit',!fs.existsSync(path.join(deny.created.workspace.path,'perm.txt')));
    await deny.panel.waitFor(`[...document.querySelectorAll('.perm-head')].some(h=>h.textContent.includes('Denied'))`,10000);
    await s.screenshot('permission-denied');

    const session = await permissionCase('permission-twice', 'Standalone Session allowance');
    await session.panel.waitFor(`!!document.querySelector('.perm-card.pending button[data-permission="always"]')`,10000);
    await click(session.panel,'always');await finished(session.id);
    const sessionEvents=await eventsFor(session.id);
    check('session allowance records its owner decision and the harness rule',sessionEvents.some(e=>e.kind==='permission_answered'&&!!e.payload.always)&&sessionEvents.some(e=>e.kind==='permission'&&e.payload.auto_allowed==='allowed for this session'));
    check('session allowance lets both actual fixture writes finish',['one.txt','two.txt'].every(file=>fs.existsSync(path.join(session.created.workspace.path,file))));
    await s.screenshot('permission-session');

    const reconnect = await permissionCase('permission', 'Standalone Reconnected request');
    await cdp.command('Overseer: Reconnect to Daemon');
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer.*\\d+ active/.test(e.textContent))`,15000);
    await reconnect.panel.waitFor(`!!document.querySelector('.perm-card.pending button[data-permission="allow"]')`,15000);
    await click(reconnect.panel,'allow');await finished(reconnect.id);
    check('reconnected card answers the same request exactly once',(await eventsFor(reconnect.id)).filter(e=>e.kind==='permission_answered').length===1);

    const replaced = await permissionCase('permission-twice', 'Standalone Replaced request');
    await replaced.panel.eval(`window.__oldPermissionButton=document.querySelector('.perm-card.pending button[data-permission="allow"]')`);
    await click(replaced.panel,'allow');
    await eventually(async()=>{const events=await eventsFor(replaced.id);assert.strictEqual(events.filter(e=>e.kind==='permission'&&!e.payload.auto_allowed).length,2);return true;},20000);
    await replaced.panel.waitFor(`document.querySelectorAll('.perm-card').length >= 2 && !!document.querySelector('.perm-card.pending')`,15000);
    // This is the actual stale rendered control retained before replacement, not a synthetic grant.
    await replaced.panel.eval(`window.__oldPermissionButton.click()`);await delay(500);
    const heldState=(await rpc('state')).runs.find(r=>r.id===replaced.id);
    check('replaying the prior control cannot answer its replacement',heldState.status==='waiting_for_user'&&!fs.existsSync(path.join(replaced.created.workspace.path,'two.txt'))&&(await eventsFor(replaced.id)).filter(e=>e.kind==='permission_answered').length===1);
    await click(replaced.panel,'deny');await finished(replaced.id);
    check('the current replacement still accepts its own explicit answer',(await eventsFor(replaced.id)).filter(e=>e.kind==='permission_answered').length===2&&!fs.existsSync(path.join(replaced.created.workspace.path,'two.txt')));
    await s.screenshot('permission-replaced');

  result.fixtureScopePassed=true;
 }catch(e){error=e;result.failure={name:e.name,message:e.message};try{await s.screenshot('failure');}catch(capture){result.failureCaptureError=capture.message;}}finally{
  try{await s.quit();}catch(e){cleanupErrors.push(e);}
  try{s.stopDaemon();if(s.fixtureDaemon)await until(()=>s.fixtureDaemon.exitCode!==null||s.fixtureDaemon.signalCode!==null,Boolean,10000);}catch(e){cleanupErrors.push(e);}
  try{await until(()=>countOwned(s.root,env),n=>n===0,10000);check('all private permission app/daemon/harness processes stopped',countOwned(s.root,env)===0);}catch(e){cleanupErrors.push(e);}
  if(cleanupErrors.length)result.cleanupFailures=cleanupErrors.map(e=>({name:e.name,message:e.message}));s.writeLog();
  fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 }
 if(cleanupErrors.length)throw new AggregateError([...(error?[error]:[]),...cleanupErrors],'Permission workflow or checked cleanup failed');if(error)throw error;return result;
}
module.exports={run};
if(require.main===module)run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
