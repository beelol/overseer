// A benchmark must use the same strict private launch authority as packaged qualification.
const assert=require('assert'),fs=require('fs'),path=require('path');
function environment(root,inherited={}){
 const real=fs.realpathSync(root);
 assert(real===path.resolve(root)&&path.dirname(real)===fs.realpathSync('/tmp')&&/^ovs-ui-[A-Za-z0-9-]+$/.test(path.basename(real)),'benchmark needs a canonical private UI fixture');
 assert(require('../processes').folderMark(real)?.pid===process.pid,'benchmark fixture must belong to this process');
 const home=path.join(real,'empty-system-home');fs.mkdirSync(home,{recursive:true});
 const env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:require('os').tmpdir(),HOME:home,ZDOTDIR:path.join(home,'zsh-empty'),XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),SHELL:'/bin/zsh',BASH_ENV:'',ENV:'',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_UI_FOREGROUND:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0',OVERSEER_CLAUDE_PATH:'/nonexistent/fixture-disabled',OVERSEER_CODEX_PATH:'/nonexistent/fixture-disabled',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-disabled',OVERSEER_GATEWAY_MDNS:'off',OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_OLLAMA_URL:'http://127.0.0.1:9'};
 for(const key of ['LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(typeof inherited[key]==='string')env[key]=inherited[key];
 for(const key of ['ZDOTDIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'])fs.mkdirSync(env[key],{recursive:true});
 return env;
}
// Same ready instant, two origins. The historical total remains the acceptance metric;
// app-open starts immediately before the real LaunchServices request, not a blank window.
function startupTiming({startedAt,interactiveAt,phases}){
 assert(Number.isSafeInteger(startedAt)&&Number.isSafeInteger(interactiveAt)&&interactiveAt>=startedAt,'valid historical total timing required');
 assert(Array.isArray(phases)&&phases.length>0&&phases.length<=64,'bounded actual launch phase events required');
 let previous=startedAt;for(const item of phases){assert(typeof item.event==='string'&&Number.isSafeInteger(item.at)&&item.at>=previous&&item.at<=interactiveAt,'launch phases must preserve observed chronological order');previous=item.at;}
 const one=event=>{const rows=phases.filter(p=>p.event===event);assert(rows.length===1,'exactly one actual '+event+' required');return rows[0].at;};
 const open=one('app-open-request'),returned=one('app-open-return'),rendezvous=one('inspector-rendezvous-start'),url=one('inspector-url-observed'),socket=one('inspector-socket-open'),paused=one('debugger-initial-pause'),patched=one('quiet-patch-installed'),resumed=one('main-resume-return');
 const spans=prefix=>phases.filter(p=>p.event===prefix+'-start').map(begin=>{const ends=phases.filter(p=>p.event===prefix+'-complete'&&p.entry===begin.entry);assert(ends.length===1&&ends[0].at>=begin.at,'complete observed '+prefix+' span required');return{entry:begin.entry,milliseconds:ends[0].at-begin.at};});
 return{historicalTotalMs:interactiveAt-startedAt,appOpenToInteractiveMs:interactiveAt-open,preOpenPreparationMs:open-startedAt,openCallMs:returned-open,inspectorRendezvousMs:url-rendezvous,inspectorSocketMs:socket-url,initialPauseSetupMs:paused-socket,quietPatchMs:patched-paused,resumeToInteractiveMs:interactiveAt-resumed,entrypointReads:spans('entrypoint-read'),entrypointRegex:spans('entrypoint-regex'),phases:phases.map(p=>({...p}))};
}
// STANDALONE-AC-10 rule: Overseer may not exceed the same-pin stock editor by more than 20% on
// startup median, startup p95 or idle-memory median. Only an explicitly named owner exception turns
// a regression into an accepted exception; it is never reported as a pass.
const REGRESSION_LIMIT=1.2;
function quantiles(values,label='measurement'){
 assert(Array.isArray(values)&&values.length>0&&values.every(v=>Number.isFinite(v)&&v>0),'complete positive '+label+' samples required');
 const s=[...values].sort((a,b)=>a-b),n=s.length;
 // Median of an even count is the mean of the two middle samples; p95 is nearest-rank.
 return{n,median:n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2,p95:s[Math.ceil(0.95*n)-1],min:s[0],max:s[n-1]};
}
function ownerException(value){
 if(value===undefined||value===null||value==='')return null;
 assert(typeof value==='string','owner exception must be text');
 const text=value.trim();assert(text.length>=8&&text.length<=500&&!/[\r\n\0]/.test(text),'owner exception must name the owner decision in one line (8-500 characters)');
 return text;
}
function regressionVerdict({overseer,stock,exception}){
 assert(Array.isArray(overseer)&&Array.isArray(stock)&&overseer.length>0&&overseer.length===stock.length,'paired complete Overseer and stock samples required');
 const side=rows=>({startupMs:quantiles(rows.map(r=>r?.startupMs),'startup'),idleRssBytes:quantiles(rows.map(r=>r?.idleRssBytes),'idle memory')});
 const o=side(overseer),s=side(stock),named=ownerException(exception);
 const comparisons=[['startupMedianMs',o.startupMs.median,s.startupMs.median],['startupP95Ms',o.startupMs.p95,s.startupMs.p95],['idleRssMedianBytes',o.idleRssBytes.median,s.idleRssBytes.median]]
  .map(([metric,ours,theirs])=>({metric,overseer:ours,stock:theirs,ratio:ours/theirs,limit:REGRESSION_LIMIT,exceeded:ours>theirs*REGRESSION_LIMIT}));
 const exceeded=comparisons.filter(c=>c.exceeded).map(c=>c.metric);
 const verdict=!exceeded.length?'pass':named?'exception':'regression';
 return{limitRatio:REGRESSION_LIMIT,overseer:o,stock:s,comparisons,exceeded,verdict,ownerException:named,ownerExceptionApplied:verdict==='exception'};
}
module.exports={environment,startupTiming,quantiles,ownerException,regressionVerdict,REGRESSION_LIMIT};
