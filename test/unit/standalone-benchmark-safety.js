const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),processes=require('../processes'),{environment,startupTiming}=require('../standalone/benchmark-support');
const root=fs.realpathSync(fs.mkdtempSync(path.join('/tmp','ovs-ui-benchmark-unit-')));processes.markFolder(root);
try{
 const inherited={HOME:'/owner',PATH:'/owner/bin',CODEX_HOME:'/owner/login',CLAUDE_CONFIG_DIR:'/owner/login',OPENAI_API_KEY:'secret',NODE_OPTIONS:'unsafe',VSCODE_IPC_HOOK:'owner',BASH_ENV:'/owner/rc',LANG:'en_US.UTF-8'};
 const env=environment(root,inherited);assert(env.HOME.startsWith(root+path.sep));assert.equal(env.LANG,inherited.LANG);assert.equal(env.PATH,'/usr/bin:/bin:/usr/sbin:/sbin');assert.equal(env.OVERSEER_UI_REQUIRE_HIDDEN,'1');assert.equal(env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS,'0');
 for(const key of ['CODEX_HOME','CLAUDE_CONFIG_DIR','OPENAI_API_KEY','NODE_OPTIONS','VSCODE_IPC_HOOK'])assert(!(key in env));assert.equal(env.BASH_ENV,'');assert(!JSON.stringify(env).includes('/owner'));
 assert.throws(()=>environment('/private/tmp',inherited),/canonical private/);
 const phases=[{event:'entrypoint-read-start',entry:'main.js',at:101},{event:'entrypoint-read-complete',entry:'main.js',at:104},{event:'entrypoint-regex-start',entry:'main.js',at:104},{event:'entrypoint-regex-complete',entry:'main.js',at:106},...['app-open-request','app-open-return','inspector-rendezvous-start','inspector-url-observed','inspector-socket-open','debugger-initial-pause','quiet-patch-installed','main-resume-return'].map((event,i)=>({event,at:110+i*10}))];
 const timing=startupTiming({startedAt:100,interactiveAt:300,phases});assert.strictEqual(timing.historicalTotalMs,200);assert.strictEqual(timing.appOpenToInteractiveMs,190);assert.strictEqual(timing.preOpenPreparationMs,10);assert.strictEqual(timing.entrypointReads[0].milliseconds,3);assert.strictEqual(timing.entrypointRegex[0].milliseconds,2);
 assert.throws(()=>startupTiming({startedAt:100,interactiveAt:300,phases:phases.filter(p=>p.event!=='app-open-request')}),/actual app-open-request/);
 assert.throws(()=>startupTiming({startedAt:100,interactiveAt:300,phases:[...phases,{event:'app-open-request',at:200}]}),/exactly one/);
 assert.throws(()=>startupTiming({startedAt:100,interactiveAt:120,phases}),/chronological/);
 console.log('Benchmark launch uses its own marked private HOME, strict hidden windows and allowlisted environment PASS');
}finally{fs.rmSync(root,{recursive:true,force:true});}
