// Real editor qualification in a fresh marked Session; no owner file reads or broad process kills.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const shell=require('../../standalone/shell');
const {shellMode,readBaseline,presentationDefaults,visiblePrimary,assertSameLayout}=require('./shell-support');
async function run(){
 const mode=shellMode(process.env),built=shell.manifest(mode.build),before=readBaseline(mode.before);
 if(built.connection!=='isolated'||built.distribution==='release')throw Error('Shell qualification requires an isolated development candidate.');
 const {artifact}=await require('./artifact-input').artifactInput(built,process.env);
 const defaults=presentationDefaults(built,mode.build);process.env.OVERSEER_STANDALONE_TEST_BUILD=mode.build;
 const {Session,makeRepo,latestVsix,until}=require('../ui/harness');
 const s=new Session('standalone-shell12',{privateRuntime:true}),result={criterion:'STANDALONE-AC-12',artifactSource:built.overseerCommit,vsixSha256:built.vsixSha256,checks:[],ownerBaselineBefore:before,ownerBaselineAfter:'pending root metadata-only collection/comparison',fullVerify:false};
 const check=(name,value,detail)=>{result.checks.push({name,passed:!!value,detail});assert.ok(value,name);s.note('PASS '+name,detail);};
 const fixture=makeRepo(path.join(s.root,'repo'),{dirty:false}),file=path.join(fixture,'hello.txt');fs.writeFileSync(file,'original\n');
 const launchEnv={OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_CLAUDE_PATH:'/nonexistent/fixture-disabled',OVERSEER_CODEX_PATH:'/nonexistent/fixture-disabled',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-disabled',OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_OLLAMA_URL:'http://127.0.0.1:9'};
 let cdp;
 const home=async label=>{
  await cdp.waitFor(`document.querySelector('.part.sidebar')?.textContent.includes('Overseer')`,60000,'Overseer sidebar');
  const deadline=Date.now()+60000;
  const found=await until(async()=>{
   const frame=await cdp.webview(`!!document.querySelector('.view-composer') && document.body.dataset.gridOnly === ''`,Math.max(1,deadline-Date.now()));
   const frames=await cdp.evalWorkbench(`Array.from(document.querySelectorAll('iframe.webview'),frame=>{const r=frame.getBoundingClientRect(),style=getComputedStyle(frame);return{src:frame.src,visible:r.width>1&&r.height>1&&style.display!=='none'&&style.visibility!=='hidden'};})`);
   return{frame,visible:visiblePrimary(frames,frame.context.origin)};
  },value=>value.visible,Math.max(1,deadline-Date.now()));
  check(label,found?.visible===true);return found.frame;
 };
 const layout=()=>cdp.evalWorkbench(`Array.from(document.querySelectorAll('.editor-group-container'),e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};}).filter(r=>r.width>1&&r.height>1).sort((a,b)=>a.x-b.x||a.y-b.y)`);
 const code=()=>cdp.waitFor(`document.title.includes('hello.txt') && (()=>{const e=document.querySelector('.monaco-editor .view-lines');if(!e)return false;const r=e.getBoundingClientRect();return r.width>1&&r.height>1&&e.textContent.replace(/\\u00a0/g,' ').includes('edited by standalone');})()`,30000,'actual selected saved editor');
 const oneWindow=async()=>s.quiet.main('require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,opacity:w.getOpacity()}))');
 const openFixture=async label=>{
  const end=Date.now()+30000,remaining=()=>Math.max(1,end-Date.now());
  try{
   if(label==='existing saved editor Quick Open'){
    const entry=await cdp.waitFor(`(()=>{const button=document.querySelector('.part.titlebar .command-center-center .action-label')||document.querySelector('.part.titlebar .command-center-center');if(!button?.checkVisibility())return null;const r=button.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return button.contains(document.elementFromPoint(x,y))?{x,y}:null;})()`,remaining(),'actual titlebar file search control');
    await cdp.click(entry.x,entry.y);
   }else{await cdp.focusWorkbench();await cdp.key('p',{meta:true});}
   const point=await cdp.waitFor(`(()=>{const input=document.querySelector('.quick-input-widget input');if(!input?.checkVisibility()||input!==document.activeElement)return null;const r=input.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return document.elementFromPoint(x,y)===input?{x,y,value:input.value}:null;})()`,remaining(),'actual focused Quick Open before '+label);
   await cdp.click(point.x,point.y);
   if(point.value!==file){if(point.value)await cdp.key('a',{meta:true});await cdp.type(file);}
   await cdp.waitFor(`document.querySelector('.quick-input-widget input')?.value===${JSON.stringify(file)}&&[...document.querySelectorAll('.quick-input-list .monaco-list-row')].some(row=>row.textContent.includes('hello.txt'))`,remaining(),label);
   await cdp.key('Enter');
  }catch(error){result.quickOpenFailure={label,state:await cdp.quickInputState().catch(()=>null),focus:await cdp.evalWorkbench(`({tag:document.activeElement?.tagName,role:document.activeElement?.getAttribute('role'),focused:document.hasFocus()})`).catch(()=>null)};throw error;}
 };

 try{
  // Consume what the fresh candidate actually seeds, not a hardcoded expected chrome result.
  s.settings(defaults);s.install(artifact.file);s.launch(undefined,launchEnv);cdp=await s.connect();
  await home('first stable no-folder view is actual Overseer home');
  const chrome=await cdp.evalWorkbench(`(()=>{const visible=s=>{const e=document.querySelector(s);if(!e)return false;const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden';};return{title:document.title,welcome:visible('.gettingStartedContainer'),explorer:!!document.querySelector('.activitybar .action-item.checked [aria-label*="Explorer"]'),tabs:visible('.tabs-and-actions-container'),breadcrumbs:visible('.breadcrumbs-control'),activitybar:visible('.part.activitybar'),panel:visible('.part.panel')};})()`);
  check('product and package have their separate development identity',chrome.title==='Overseer'&&built.bundleIdentifier===shell.BUNDLE_ID&&built.applicationName===shell.APPLICATION&&built.urlScheme===shell.URL_SCHEME&&path.basename(built.app)===shell.APP+'.app',chrome);
  check('unrelated startup chrome is absent',!chrome.welcome&&!chrome.explorer&&!chrome.tabs&&!chrome.breadcrumbs&&!chrome.activitybar&&!chrome.panel,chrome);
  const hello=s.ctl('hello');check('one exact private dev daemon owns its home and socket',hello.instance===shell.INSTANCE&&hello.pid===s.fixtureDaemon.pid&&path.resolve(hello.data_dir)===path.resolve(s.home)&&path.resolve(hello.socket)===path.resolve(s.standalone.socket),{instance:hello.instance,pid:hello.pid});
  let windows=await oneWindow();check('single test window is hidden',windows.length===1&&windows.every(w=>w.opacity===0),windows);await s.screenshot('first-no-folder-home');
  // Every app start stays inside Session's quiet patched launcher; no CLI can open a fallback.
  await s.quit();s.launch(fixture,launchEnv);cdp=await s.connect();await home('opening the fixture repository returns to Overseer');
  const current=s.ctl('hello');check('repository navigation joins the same private daemon',current.pid===hello.pid&&path.resolve(current.data_dir)===path.resolve(s.home));
  windows=await oneWindow();check('repository opens in one hidden test window',windows.length===1&&windows.every(w=>w.opacity===0),windows);
  await openFixture('actual fixture Quick Open result');await cdp.waitFor(`document.querySelector('.monaco-editor .view-lines')?.textContent.includes('original')`,30000,'real Code OSS text editor');
  const point=await cdp.evalWorkbench(`(()=>{const e=document.querySelector('.monaco-editor textarea'),r=e.getBoundingClientRect();return{x:r.left+5,y:r.top+5};})()`);
  await cdp.click(point.x,point.y);await cdp.key('a',{meta:true});await cdp.type('edited by standalone');await cdp.key('s',{meta:true});
  const edited=await until(()=>fs.readFileSync(file,'utf8'),text=>text==='edited by standalone',30000);check('real mature editor edits and saves the actual file',edited==='edited by standalone',{bytes:Buffer.byteLength(edited),sha256:crypto.createHash('sha256').update(edited).digest('hex')});await s.screenshot('real-editor-saved');
  const beforeLayout=await layout();
  await s.quit();s.launch(fixture,launchEnv);cdp=await s.connect();await code();
  check('restart restores the actual selected saved file',fs.readFileSync(file,'utf8')==='edited by standalone');
  const restoredLayout=await layout();assertSameLayout(beforeLayout,restoredLayout);check('restart preserves the actual editor layout',true,{before:beforeLayout,after:restoredLayout});
  const resumed=s.ctl('hello');check('restart does not duplicate or replace the private daemon',resumed.pid===hello.pid);windows=await oneWindow();check('restart keeps one hidden native window',windows.length===1&&windows.every(w=>w.opacity===0),windows);await s.screenshot('restart-selected-editor');
  // Latest owner contract preserves selected editing state; reveal the existing home normally.
  await s.waitOnline();
  const statusHome=await cdp.waitFor(`(()=>{const item=[...document.querySelectorAll('.statusbar-item')].find(e=>/Overseer dev-standalone-shell12 \\d+ active/.test(e.textContent));if(!item)return null;const r=item.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return r.width>0&&item.contains(document.elementFromPoint(x,y))?{x,y}:null;})()`,15000,'actual Overseer home status button');
  await cdp.click(statusHome.x,statusHome.y);await home('normal Overseer navigation reveals the actual visible home');await s.screenshot('home-via-normal-command');
  await openFixture('existing saved editor Quick Open');await code();
  assertSameLayout(beforeLayout,await layout());check('home navigation retains the actual saved editor and layout',fs.readFileSync(file,'utf8')==='edited by standalone');
  result.fixturePhasePassed=true;
 }catch(error){result.failure={name:error.name,message:error.message};try{await s.screenshot('failure');}catch{}throw error;}finally{
  fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
  try{await s.quit();}finally{s.stopDaemon();s.writeLog();}
 }
 return result;
}
module.exports={run};
if(require.main===module)run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
