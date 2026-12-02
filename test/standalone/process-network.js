// Lifetime TCP/UDP destinations of one fixture's process trees, Chromium and non-Chromium alike.
// The native recorder (process-network-recorder.m) follows fork/exec/exit events and the kernel's
// network-statistics channel, so short-lived helpers and sockets are recorded rather than sampled.
// Only processes descended from explicitly tracked roots are recorded; exported records drop
// local addresses. No packets, headers, bodies or URLs come from this layer.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),dns=require('dns').promises,net=require('net');
const SOURCE=path.join(__dirname,'process-network-recorder.m');
const LIMIT=64*1024*1024;

function compile(root){
 const binary=path.join(root,'process-network-recorder');
 const result=cp.spawnSync('/usr/bin/nice',['-n','10','/usr/bin/xcrun','clang','-fobjc-arc','-fblocks','-O2','-Wall','-Werror','-framework','Foundation','-F/System/Library/PrivateFrameworks','-framework','NetworkStatistics',SOURCE,'-o',binary],{cwd:root,env:{PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root+'/'},encoding:'utf8',timeout:180000});
 assert(result.status===0&&fs.existsSync(binary),'process network recorder must compile: '+(result.stderr||result.error?.message||'').slice(0,2000));
 return binary;
}

async function start(root){
 assert.equal(process.platform,'darwin','process network recorder requires macOS');
 root=fs.realpathSync(root);assert(path.dirname(root)==='/private/tmp'&&path.basename(root).startsWith('ovs-ui-'),'private marked fixture required');
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.ovs-test-run'))).pid,process.pid,'process network recorder requires its own fixture');
 const child=cp.spawn(compile(root),[],{cwd:root,env:{PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','pipe']});
 const events=[],waiters=new Set();let buffer='',stderr='',bytes=0,failure=null;
 const settle=()=>{for(const w of [...waiters]){const e=events.find(w.match);if(e){waiters.delete(w);clearTimeout(w.timer);w.resolve(e);}}};
 child.stdout.on('data',data=>{bytes+=data.length;if(bytes>LIMIT){failure='bounded recorder output exceeded';child.kill('SIGTERM');return;}buffer+=data.toString();
  for(let i;(i=buffer.indexOf('\n'))>=0;){const line=buffer.slice(0,i);buffer=buffer.slice(i+1);if(!line)continue;try{events.push({...JSON.parse(line),receivedAt:Date.now()});}catch{failure='unreadable recorder line';}}
  settle();});
 child.stderr.on('data',data=>{stderr=(stderr+data).slice(-4000);});
 const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 const waitFor=(match,timeout,what)=>new Promise((resolve,reject)=>{const w={match,resolve,timer:setTimeout(()=>{waiters.delete(w);reject(Error('process network recorder: no '+what+' '+stderr.slice(-500)));},timeout)};waiters.add(w);settle();});
 const kill=()=>{try{child.kill('SIGTERM');}catch{}};process.once('exit',kill);
 const ready=await waitFor(e=>e.event==='ready',10000,'ready').catch(e=>{kill();throw e;});
 let stopping;
 return {
  pid:ready.pid,events,
  // Writes at once (a synchronous phase callback may call it); the ack arrives asynchronously.
  track(pid){assert(Number.isInteger(pid)&&pid>1);child.stdin.write('track '+pid+'\n');return waitFor(e=>e.event==='tracked'&&e.pid===pid,10000,'ack for '+pid).then(e=>{assert(e.ok,'recorder could not track '+pid);return e;});},
  stop(){return stopping||=(async()=>{
   child.stdin.end();
   let timer;const status=await Promise.race([closed,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),20000);})]);clearTimeout(timer);
   if(!status)kill();
   process.removeListener('exit',kill);
   const stopped=events.find(e=>e.event==='stopped');
   fs.writeFileSync(path.join(root,'process-network.jsonl'),events.map(e=>JSON.stringify(e)).join('\n')+'\n',{mode:0o600});
   assert(status&&status.code===0&&stopped&&!failure,'process network recorder must stop normally: '+JSON.stringify({status,failure,stderr:stderr.slice(-500)}));
   return {events,stopped};
  })();},
 };
}

const parseEndpoint=value=>{const m=/^\[?([^\]]*?)\]?:(\d+)$/.exec(value||'');return m?{ip:m[1],port:+m[2]}:null;};
const unspecified=ip=>ip==='0.0.0.0'||ip==='::';
const loopback=ip=>/^127\./.test(ip)||ip==='::1'||/^::ffff:127\./.test(ip);

/** Every IP a fixture should explain: allowed hostnames resolved now, by the system resolver. */
async function resolveHosts(hosts){
 const map=new Map();
 for(const host of hosts){try{for(const a of await dns.lookup(host,{all:true,verbatim:true}))(map.get(a.address)||map.set(a.address,new Set()).get(a.address)).add(host);}catch{}}
 return map;
}

/** The configured system DNS resolvers (scutil --dns); their addresses are never exported. */
function systemResolvers(){
 const r=cp.spawnSync('/usr/sbin/scutil',['--dns'],{encoding:'utf8',timeout:5000});
 assert(r.status===0,'system resolver configuration must be readable');
 return new Set([...r.stdout.matchAll(/nameserver\[[0-9]+\]\s*:\s*(\S+)/g)].map(m=>m[1].replace(/%.*$/,'')));
}

function role(proc,{driverUpid,app}){
 const argv=proc.argv||[],cmd=argv.join(' '),file=proc.path||'',base=path.basename(file);
 if(proc.upid===driverUpid)return 'test-driver';
 if(/^overseerd/.test(base))return 'daemon';
 if(app&&file.startsWith(app+'/')){
  if(cmd.includes('--type=renderer'))return 'renderer';
  if(cmd.includes('--type=gpu-process'))return 'gpu';
  if(cmd.includes('network.mojom.NetworkService'))return 'network-service';
  if(cmd.includes('node.mojom.NodeService'))return 'node-utility';
  if(cmd.includes('--type=utility'))return 'utility';
  if(/crashpad/i.test(file))return 'crashpad';
  if(file.includes('/extensions/')||cmd.includes('/extensions/'))return 'extension-process';
  if(file.startsWith(app+'/Contents/MacOS/'))return 'main';
  return 'app-helper';
 }
 if(cmd.includes('/extensions/'))return 'extension-process';
 return base||'unknown';
}

/**
 * Turns raw recorder events into an exportable record. `ipHosts` maps IP -> Set(hostnames)
 * (Chromium NetLog joins plus system resolution); `allowedHosts` are the documented
 * destinations. Every non-loopback flow must map to an allowed host; unconnected UDP that
 * sent bytes off-host cannot be explained and is reported.
 */
function analyze(events,{driverUpid,app,ipHosts,allowedHosts,resolvers=new Set()}){
 const procs=new Map();
 for(const e of events){
  if(e.event==='process'){const p={pid:e.pid,ppid:e.ppid,upid:e.upid,via:e.via,path:e.path,argv:e.argv,firstMs:e.ms,execs:[]};procs.set(e.upid,p);}
  else if(e.event==='exec'){const p=procs.get(e.upid);if(p){p.execs.push(path.basename(p.path||''));p.path=e.path;p.argv=e.argv;}}
  else if(e.event==='exit'){const p=procs.get(e.upid);if(p)p.exitMs=e.ms;}
 }
 for(const p of procs.values())p.role=role(p,{driverUpid,app});
 const allowed=new Set(allowedHosts),destinations=new Map(),unexpected=[],unconnectedUdp=[];let loopbackFlows=0,localOnly=0;const dnsQueries=new Map();
 const sources=new Map();
 for(const e of events)if(e.event==='socket')sources.set(e.source,{...(sources.get(e.source)||{}),...e,maxTx:Math.max(sources.get(e.source)?.maxTx||0,e.txBytes||0),maxRx:Math.max(sources.get(e.source)?.maxRx||0,e.rxBytes||0),remotes:new Set([...(sources.get(e.source)?.remotes||[]),e.remote])});
 for(const s of sources.values()){
  const owner=procs.get(s.upid)||procs.get(s.eupid),who=owner?{role:owner.role,executable:path.basename(owner.path||s.processName||'')}:{role:'delegated',executable:s.processName};
  if(s.eupid&&s.eupid!==s.upid&&procs.has(s.eupid)&&!procs.has(s.upid))who.delegatedBy=s.processName;
  const remotes=[...s.remotes].map(parseEndpoint).filter(r=>r&&!unspecified(r.ip));
  if(!remotes.length){
   const local=parseEndpoint(s.local);
   if(s.provider==='UDP'&&s.maxTx>0&&!(local&&loopback(local.ip))&&s.ifname!=='lo0')unconnectedUdp.push({...who,provider:'UDP',txBytes:s.maxTx,ifname:s.ifname||''});
   else localOnly++;
   continue;
  }
  for(const r of remotes){
   if(loopback(r.ip)){loopbackFlows++;continue;}
   if(r.port===53&&resolvers.has(r.ip)){const k=who.role+'|'+who.executable+'|'+s.provider,q=dnsQueries.get(k)||{...who,provider:s.provider,remote:'configured system DNS resolver:53',sockets:0,txBytes:0,rxBytes:0};q.sockets++;q.txBytes+=s.maxTx;q.rxBytes+=s.maxRx;dnsQueries.set(k,q);continue;}
   const hosts=[...(ipHosts.get(r.ip)||[])].sort(),ok=hosts.some(h=>allowed.has(h));
   const key=[who.role,who.executable,s.provider,r.ip,r.port].join('|');
   const d=destinations.get(key)||{...who,provider:s.provider,remote:r.ip+':'+r.port,hostnames:hosts,allowed:ok,sockets:0,txBytes:0,rxBytes:0};
   d.sockets++;d.txBytes+=s.maxTx;d.rxBytes+=s.maxRx;destinations.set(key,d);
   if(!ok)unexpected.push(d);
  }
 }
 const byPid=new Map([...procs.values()].map(p=>[p.pid,p]));
 const processes=[...procs.values()].map(p=>({pid:p.pid,ppid:p.ppid,parent:byPid.has(p.ppid)?byPid.get(p.ppid).role:(p.ppid===1?'launchd':'untracked'),role:p.role,executable:path.basename(p.path||''),execChain:p.execs,via:p.via,firstMs:p.firstMs,exitMs:p.exitMs??null})).sort((a,b)=>a.firstMs-b.firstMs);
 const stopped=events.find(e=>e.event==='stopped')||{};
 return {
  scope:'Every TCP/UDP socket (kernel network statistics, including sockets that close between samples) owned or delegated by any process descended from the tracked roots for the whole recorded lifetime; process lineage from kernel fork/exec/exit events. Local addresses are not exported.',
  observedMs:events.at(-1)?.ms??0,
  recorder:{sourcesSeenSystemWide:stopped.sourcesSeen,trackedSockets:sources.size,trackedProcesses:stopped.trackedProcesses,lineageErrors:stopped.lineageErrors},
  roles:[...new Set(processes.map(p=>p.role))].sort(),
  processes,
  destinations:[...destinations.values()].sort((a,b)=>(a.role+a.remote).localeCompare(b.role+b.remote)),
  dnsResolverQueries:[...dnsQueries.values()],loopbackFlows,localOnlySockets:localOnly,unconnectedUdp,
  unexpected:[...new Set(unexpected)],
  allowedHosts:[...allowed].sort(),
  limits:[
   'Unconnected UDP datagrams (sendto) carry no remote address in kernel statistics; any such socket that sent bytes off-host is reported as unexplained rather than assumed safe.',
   'Remote IPs are named through the Chromium NetLog joins and system resolution of the allowed hostnames during the run; a different hostname sharing an allowed CDN address would be indistinguishable at this layer (Chromium requests are separately checked at URL level).',
   'System daemons that act for the app without delegating the socket (for example DNS through mDNSResponder or certificate checks through trustd) are outside the tracked trees.',
   'Unix-domain sockets (the private daemon socket) are not network destinations and are not recorded.',
  ],
 };
}

/**
 * Wraps the harness's quiet launcher so the app main process, which `open` hands to launchd
 * (not this driver's child), is tracked while it waits on the inspector before its first line.
 * Optional extra arguments (a NetLog) apply only to this marked fixture.
 */
function trackQuietLaunch(quiet,recorder,{root,app,args=[]}){
 const original=quiet.launchQuiet,phases={},state={phases,mains:[]};
 const variants=[root,root.replace(/^\/private/,'')],executable=app+'/Contents/MacOS/';
 quiet.launchQuiet=options=>{
  assert(options.root===root,'process tracking belongs only to this exact marked fixture');
  return original({...options,args:[...options.args,...args],phase:(name,details)=>{phases[name]??=Date.now();options.phase?.(name,details);
   if(name==='app-open-return'){
    const known=new Set(state.mains.map(m=>m.pid)),mains=require('../processes').list().filter(p=>p.ppid===1&&p.cmd.startsWith(executable)&&variants.some(v=>p.cmd.includes(v+'/'))&&!known.has(p.pid));
    assert.equal(mains.length,1,'exactly one new private app main process');
    state.mains.push({pid:mains[0].pid,ack:recorder.track(mains[0].pid),inspectorOpen:()=>phases['inspector-socket-open']});
   }
  }});
 };
 state.restore=()=>{quiet.launchQuiet=original;};
 // The ack must arrive before the harness opens the inspector, which is what lets the app run.
 state.trackedBeforeResume=async()=>{const m=state.mains[0];assert(m,'no app launch was observed');const ack=await m.ack;return{pid:m.pid,ackAt:ack.receivedAt,inspectorOpenAt:phases['inspector-socket-open'],passed:ack.receivedAt<=phases['inspector-socket-open']};};
 return state;
}

/**
 * The raw event stream with local endpoints, resolver addresses, environment values and the
 * user's home directory removed, for public evidence. Remote endpoints, process lineage and argv otherwise stay.
 */
function sanitize(events,{resolvers=new Set(),home=require('os').userInfo().homedir}={}){
 // Environment assignments (for example `open --env NAME=value`) keep only their names.
 const scrub=value=>typeof value!=='string'?value:/^[A-Za-z_][A-Za-z0-9_]*=/.test(value)?value.replace(/=.*$/s,'=<redacted>'):home&&home!=='/'?value.split(home).join('~'):value;
 return events.map(e=>{
  const{receivedAt,...rest}=e;
  if(e.event==='socket'){const local=parseEndpoint(e.local),remote=parseEndpoint(e.remote);
   rest.local=!local?'':unspecified(local.ip)?'unspecified':loopback(local.ip)?'loopback:'+local.port:'local-address';
   if(remote&&resolvers.has(remote.ip))rest.remote='configured-system-resolver:'+remote.port;}
  if(rest.path)rest.path=scrub(rest.path);if(Array.isArray(rest.argv))rest.argv=rest.argv.map(scrub);
  return rest;
 });
}

/** Stops the recorder (after the fixture's processes exited) and returns the exportable record. */
async function record(recorder,{driverUpid,app,allowedHosts,netlog,evidence}){
 const {events}=await recorder.stop(),resolvers=systemResolvers();
 const ipHosts=new Map(),merge=map=>{for(const [ip,hosts]of map)for(const h of hosts)(ipHosts.get(ip)||ipHosts.set(ip,new Set()).get(ip)).add(h);};
 merge(await resolveHosts(allowedHosts));if(netlog)merge(netlog);
 if(evidence)fs.writeFileSync(path.join(evidence,'process-network-events.jsonl'),sanitize(events,{resolvers}).map(e=>JSON.stringify(e)).join('\n')+'\n');
 return analyze(events,{driverUpid,app,ipHosts,allowedHosts,resolvers});
}

/** The scenario checks every lifetime record must pass. */
function verdicts(r,requiredRoles){
 return[
  ['lifetime OS record covers '+requiredRoles.join(', ')+' processes',requiredRoles.every(role=>r.roles.includes(role))&&r.recorder.lineageErrors===0,{roles:r.roles,recorder:r.recorder}],
  ['every tracked process exited before the record closed',r.processes.every(p=>p.exitMs!==null||p.role==='test-driver'),r.processes.filter(p=>p.exitMs===null).map(p=>p.role+':'+p.executable)],
  ['every non-loopback TCP/UDP destination of every tracked process is a documented destination',r.unexpected.length===0&&r.unconnectedUdp.length===0,{unexpected:r.unexpected,unconnectedUdp:r.unconnectedUdp}],
 ];
}

module.exports={start,analyze,sanitize,resolveHosts,systemResolvers,role,parseEndpoint,trackQuietLaunch,record,verdicts};
