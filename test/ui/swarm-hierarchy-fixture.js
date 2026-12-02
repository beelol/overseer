// State-backed AC306 fixture. Only the nested stream uses the local fake harness.
// Completed summary history and name changes are explicit private-database fixtures,
// not evidence that a director completed those jobs or that a rename UI exists.
const fs=require('fs'),path=require('path'),cp=require('child_process'),assert=require('assert');
function privateDatabase(home){
 const real=fs.realpathSync(home);assert.equal(real,home,'fixture home cannot redirect');
 let root=home;while(root!==path.dirname(root)&&!fs.existsSync(path.join(root,'.ovs-test-run')))root=path.dirname(root);
 assert(/^\/private\/tmp\/ovs-ui-[A-Za-z0-9]+$/.test(root),'hierarchy writes require a marked private UI fixture');
 const marker=path.join(root,'.ovs-test-run'),mark=fs.lstatSync(marker);assert(mark.isFile()&&!mark.isSymbolicLink()&&mark.nlink===1,'fixture marker must be a private regular file');
 assert.equal(JSON.parse(fs.readFileSync(marker,'utf8')).pid,process.pid,'only the current fixture owner may seed data');
 const db=path.join(home,'overseer.sqlite');assert.equal(fs.realpathSync(db),db);const stat=fs.lstatSync(db);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1,'fixture database must be a private regular file');return db;
}
function fixtureWrite(home,request){
 const code=`import sqlite3,json,sys,hashlib,time
p=json.loads(sys.stdin.read()); db=sqlite3.connect(sys.argv[1],timeout=10); db.execute('PRAGMA foreign_keys=ON'); now=int(time.time()*1000)
with db:
 if p['kind']=='booking':
  profile=p['profile']; account='hierarchy-synthetic-identity'; fingerprint=hashlib.sha256(account.encode()).hexdigest()
  db.execute('INSERT INTO auto_account_identity(profile_id,fingerprint,generation,observed_ms) VALUES(?,?,1,?) ON CONFLICT(profile_id) DO UPDATE SET fingerprint=excluded.fingerprint',(profile,fingerprint,now))
  windows=[dict(pool_id=profile,bucket_id=name,window=name,model=None,model_family=None,plan_type='fixture',used_percent=0,reset_ms=now+mins*60000,duration_mins=mins,observed_ms=now,expires_ms=now+600000) for name,mins in [('five_hour',300),('weekly',10080)]]
  snapshot=dict(ordinary_usage_allowed=True,observed_ms=now,expires_ms=now+600000,windows=windows)
  cursor=db.execute("INSERT INTO events(ts,task_id,run_id,kind,source,confidence,payload) VALUES(?,NULL,NULL,'quota_observed','fixture','exact','{}')",(now,))
  seq=cursor.lastrowid
  db.execute("INSERT INTO auto_quota_observations(event_seq,pool_id,source,observed_ms,snapshot) VALUES(?,?,'fixture/structured',?,?)",(seq,profile,now,json.dumps(snapshot)))
  result=dict(account_generation=1,quota_event_seq=seq,upper_draw_milli=[1,1])
 elif p['kind']=='history':
  assert len(p['ids'])==21 and len(set(p['ids']))==21
  for index,id in enumerate(p['ids']):
   assert db.execute('SELECT status FROM swarm_runs WHERE id=?',(id,)).fetchone()[0] in ['planning','waiting']
   assert db.execute('SELECT COUNT(*) FROM swarm_worker_launches WHERE run_id=?',(id,)).fetchone()[0]==0
   assert db.execute('SELECT COUNT(*) FROM swarm_director_owners WHERE run_id=?',(id,)).fetchone()[0]==0
   db.execute("UPDATE swarm_runs SET status='completed',created_ms=?,updated_ms=? WHERE id=?",(now+index,now,id))
  db.execute('UPDATE swarm_runs SET created_ms=? WHERE id=?',(now-60000,p['active']))
  db.execute('UPDATE swarm_runs SET category=?,category_key=? WHERE id=?',(p['name'],p['name'].lower(),p['ids'][-1]))
  result=dict(completed=21,peer=p['ids'][-1])
 elif p['kind']=='rename':
  assert db.execute('SELECT COUNT(*) FROM swarm_runs WHERE id=?',(p['id'],)).fetchone()[0]==1
  db.execute('UPDATE swarm_runs SET category=?,category_key=?,updated_ms=? WHERE id=?',(p['name'],p['name'].lower(),now,p['id']))
  result=dict(id=p['id'],name=db.execute('SELECT category FROM swarm_runs WHERE id=?',(p['id'],)).fetchone()[0])
 else: raise AssertionError('unsupported hierarchy seed operation')
print(json.dumps(result))`;
 return JSON.parse(cp.execFileSync('python3',['-c',code,privateDatabase(home)],{input:JSON.stringify(request),encoding:'utf8',timeout:15000}));
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(read,predicate,description,ms=20000){const end=Date.now()+ms;while(true){const value=read();if(predicate(value))return value;if(Date.now()>=end)throw Error('Hierarchy fixture did not reach '+description);await delay(50)}}
async function create({ctl,home,repo}){
 const name='Legacy hierarchy audit',profile='system-claude';
 const booking=fixtureWrite(home,{kind:'booking',profile});
 const made=ctl('swarm.create',{category:name,objective:'Synthetic native hierarchy observation',repositories:[repo],source_change_permission:'isolated',allowed_targets:[profile]});
 const jobs=Array.from({length:51},(_,i)=>({id:'j'+String(i).padStart(3,'0'),title:i===0?'Native nested observation':'Unstarted fixture job '+i,acceptance:'Inspect actual recorded descendants',deps:[]}));
 ctl('swarm.plan',{id:made.id,generation:1,revision:0,jobs});
 const phase={elapsed_ms:1,usage_milli:{points:1}},cost={planning:phase,context:phase,integration:phase,review:phase,retries:phase,workers:[{id:'j000',elapsed_ms:100,usage_milli:{points:1}}]};
 ctl('swarm.benefit.commit',{run_id:made.id,generation:1,revision:1,estimate:{independent:true,max_workers:1,allocation_milli:{points:100000},finishing_reserve_milli:{points:20000},serial:cost,parallel:cost}});
 const at=Date.now(),snapshot={version:1,observed_ms:at-1000,expires_ms:at+240000,targets:[{id:profile,harness:'claude',profile_id:profile,model:'haiku',effort:'low',account_id:'hierarchy-synthetic-identity',pool_ids:['hierarchy-pool'],capabilities:['code'],health:'up',auth:'ok'}],pools:[{id:'hierarchy-pool',windows:[{id:'run',unit:'points',remaining_milli:1000000,protected_milli:0,reserved_milli:0,confidence:'exact',expires_ms:at+240000}]}]};
 const admitted=ctl('swarm.admit',{shared_booking:booking,run_id:made.id,generation:1,revision:1,job_id:'j000',target_id:profile,request_id:'hierarchy-native-worker',now_ms:at,snapshot,required_capabilities:['code'],estimate_milli:{points:1},purpose:'worker'});
 assert.equal(admitted.status,'admitted',JSON.stringify({status:admitted.status,reason:admitted.reason}));
 const launched=ctl('swarm.worker.launch',{run_id:made.id,job_id:'j000',attempt_id:admitted.attempt_id,token:admitted.token,repo,harness:'claude',args:[],prompt:'Emit the local nested transcript',title:'Hierarchy native worker'});
 assert.equal(launched.status,'launched','real fixture worker must launch');
 const state=await waitFor(()=>ctl('state'),state=>{
  const child=state.runs.find(r=>r.parent_run_id===launched.overseer_run_id);
  return child&&state.runs.some(r=>r.parent_run_id===child.id)&&state.runs.find(r=>r.id===launched.overseer_run_id)?.ended_ms;
 },'native child and grandchild plus worker exit');
 const child=state.runs.find(r=>r.parent_run_id===launched.overseer_run_id),grandchild=state.runs.find(r=>r.parent_run_id===child.id);
 const director=ctl('swarm.director.launch',{run_id:made.id,generation:1,repo,program:'/bin/sleep',args:['600'],prompt:'Hold the actual private Swarm open during observation',title:'Hierarchy fixture director'});
 assert.equal(director.status,'launched');
 await waitFor(()=>ctl('state'),s=>s.runs.some(r=>r.id===director.overseer_run_id&&r.status==='running'),'active real director');
 const history=Array.from({length:21},(_,i)=>ctl('swarm.create',{category:'Completed hierarchy fixture '+i,objective:'Synthetic terminal history summary',allowed_targets:[]}).id);
 const seeded=fixtureWrite(home,{kind:'history',ids:history,active:made.id,name});
 const recent=ctl('swarm.list',{limit:20});assert(!recent.runs.some(r=>r.id===made.id),'active instance must be beyond the actual recent page');assert.equal(recent.runs.length,20);
 assert.equal(ctl('swarm.get',{id:seeded.peer}).category,name,'distinct real peer has same persisted name');
 const ordinary=ctl('task.create',{repo,harness:'generic',program:'/bin/echo',args:['ordinary fixture'],prompt:'',title:'Ordinary hierarchy fixture'});
 await waitFor(()=>ctl('state'),s=>s.runs.some(r=>r.id===ordinary.run.id&&r.status==='completed'),'ordinary actor completion');
 return{ordinary:ordinary.run.id,instance:made.id,name,peer:seeded.peer,worker:launched.overseer_run_id,child:child.id,grandchild:grandchild.id,director:director.overseer_run_id,job:'j000',history,actors:ctl('state').runs.map(r=>r.id).sort()};
}
module.exports={create,rename:(home,id,name)=>fixtureWrite(home,{kind:'rename',id,name}),privateDatabase};
